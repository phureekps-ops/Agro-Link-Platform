const express=require('express');
const {requireAuth,requirePlatform}=require('../middleware/auth');
const {withSessionContext}=require('../db/pool');
const {txn,fail,wrap,needUuid}=require('../lib/logisticsCommon');
const PA=require('../lib/provincialAccess');
const T=require('../lib/localTariff');
const FP=require('../lib/freightPricing');
const agent=express.Router(),admin=express.Router();
agent.use(requireAuth);
admin.use(requireAuth,requirePlatform);
const run=(ops,fn)=>wrap(req=>{
  const work=c=>txn(c,async()=>{
    const body=req.body||{};
    const province=req.query.province;
    if(!Object.hasOwn(T.districts,province))fail(400,'invalid_province');
    const region=(await c.query('SELECT province_code FROM registry.province WHERE iso_code=$1',[province])).rows[0];
    if(!region)fail(400,'invalid_province');
    let actor=req.subject.adminId;
    if(!ops){
      const {org}=await PA.scope(c,{subject:req.subject,query:{province:region.province_code}},'contract');
      actor=org.org_id;
    }
    if(!actor && req.method!=='GET')fail(403,'named_admin_required');
    return fn(c,province,body,actor);
  });
  return ops?withSessionContext('platform',req.subject.subjectId,work):PA.db(req,work);
});
agent.get('/regions',wrap(req=>PA.db(req,async c=>{
 const org=await PA.agent(c,req,'contract');
 const list=await require('../lib/provincial').territories(c,org.org_id);
 const codes=list.filter(t=>['pilot','active'].includes(t.status)).map(t=>t.province_code);
 return (await c.query('SELECT iso_code FROM registry.province WHERE province_code=ANY($1::text[])',[codes])).rows.map(r=>r.iso_code);
})));
admin.get('/regions',wrap(async()=>Object.keys(T.districts)));
async function summary(c,p){
 const requests=(await c.query(`SELECT id,district,vehicle,config,state,created_at FROM logistics.local_tariff_request
   WHERE province=$1 AND state IN ('approved','pending') ORDER BY created_at DESC`,[p])).rows;
 const bounds=Object.fromEntries((await c.query('SELECT * FROM logistics.local_tariff_limits')).rows.map(r=>[r.vehicle,r.limits]));
 const stats=(await c.query(`SELECT count(*)::int AS jobs,coalesce(sum(j.agreed_price),0) AS gross,
  coalesce(sum(j.fee_amount),0) AS fees FROM procurement.transport_job j WHERE source_type='local' AND j.status='completed'
  AND j.origin_province=$1 AND (j.completed_at AT TIME ZONE 'Asia/Bangkok')::date=(now() AT TIME ZONE 'Asia/Bangkok')::date`,[T.TH_PROVINCE_NAME[p]])).rows[0];
 const vehicles=(await c.query(`SELECT count(*)::int AS n FROM logistics.driver_presence WHERE online AND EXISTS
 (SELECT 1 FROM unnest(pickup_districts) zone WHERE left(zone,5)=$1)`,[p])).rows[0].n;
 const enabled=(await c.query(`SELECT 1 FROM logistics.on_demand_province WHERE province_code=$1 AND enabled AND EXISTS(SELECT 1 FROM logistics.on_demand_setting WHERE booking_open)`,[p])).rowCount>0;
 const f=await FP.serviceFees(c);const fees={motorcycle:f.small_vehicle,car:f.small_vehicle,suv:f.small_vehicle,pickup:f.pickup,farm_cage:f.farm_cage};
 return {service_fees:fees,requests,bounds,limits:T.limits,defaults:T.defaults,stats,vehicles,enabled};
}
agent.get('/',run(false,summary));admin.get('/',run(true,summary));
async function validate(c,v,cfg){
 if(!Object.hasOwn(T.defaults,v))fail(400,'invalid_tariff');
 await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['local-limits:'+v]);
 const row=(await c.query('SELECT limits FROM logistics.local_tariff_limits WHERE vehicle=$1',[v])).rows[0];
 T.validate(v,cfg,row?.limits);
}
agent.post('/',run(false,async(c,p,b,actor)=>{
 if(b.district!==''&&!Object.hasOwn(T.districts[p],b.district))fail(400,'invalid_district');
 await validate(c,b.vehicle,b.config);
 const {enabled,base,km,stop,wait,help,start,end}=b.config;
 await c.query(`INSERT INTO logistics.local_tariff_request(province,district,vehicle,config,org_id)
   VALUES($1,$2,$3,$4,$5)`,[p,b.district,b.vehicle,{enabled,base,km,stop,wait,help,start,end},actor]);
 return {ok:true};
}));
admin.post('/limits',run(true,async(c,p,b,actor)=>{
 const {vehicle:v,minBase,maxBase,minKm,maxKm}=b;
 if(!Object.hasOwn(T.defaults,v)||![minBase,maxBase,minKm,maxKm].every(Number.isInteger)||
  minBase<1||maxBase>100000||minBase>maxBase||minKm<0||maxKm>1000||minKm>maxKm)fail(400,'invalid_tariff');
 await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['local-limits:'+v]);
 await c.query(`INSERT INTO logistics.local_tariff_limits VALUES($1,$2,$3) ON CONFLICT(vehicle) DO UPDATE SET limits=excluded.limits,changed_by=excluded.changed_by`,[v,{minBase,maxBase,minKm,maxKm},actor]);
 return {ok:true};
}));
admin.post('/review',run(true,async(c,p,b,actor)=>{
 needUuid(b.id,'invalid_request');
 if(typeof b.approve!=='boolean')fail(400,'invalid_request');
 const r=(await c.query("SELECT * FROM logistics.local_tariff_request WHERE id=$1 AND province=$2 AND state='pending' FOR UPDATE",[b.id,p])).rows[0];
 if(!r)fail(409,'already_reviewed');
 if(b.approve){
  await validate(c,r.vehicle,r.config);
  await c.query("UPDATE logistics.local_tariff_request SET state='replaced' WHERE province=$1 AND district=$2 AND vehicle=$3 AND state='approved'",[p,r.district,r.vehicle]);
 }
 await c.query("UPDATE logistics.local_tariff_request SET state=$2,reviewed_by=$3,reviewed_at=now() WHERE id=$1",[b.id,b.approve?'approved':'rejected',actor]);
 return {ok:true};
}));
module.exports={agent,admin};
