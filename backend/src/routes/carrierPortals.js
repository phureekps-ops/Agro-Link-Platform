'use strict';
const express = require('express');
const {pool, withSessionContext,logAccess} = require('../db/pool');
const {requireAuth,requirePlatform} = require('../middleware/auth');
const {txn} = require('../lib/logisticsCommon');
const units = {rail:['ton','wagon','20ft','40ft'], ocean:['20ft','40ft','ton'], air:['kg']};
let installed;
async function install() {
  if (installed) return installed;
  installed = (async () => {
    const c = await pool.connect();
    try {
      await txn(c,async () => {
        await c.query("SET LOCAL lock_timeout = '5s'");
        await c.query("SELECT pg_advisory_xact_lock(hashtext('agrolink.carrier.portal.v1'))");
        if (!(await c.query("SELECT to_regclass('multimodal.carrier_request') AS installed")).rows[0].installed) {
          const sql = require('fs').readFileSync(require('path').join(__dirname,'../../db/carrier_portals.sql'),'utf8');
          await c.query(sql);
        }
      });
    } finally { c.release(); }
  })().catch(e=>{ installed=null; throw e; });
  return installed;
}
function check(ok,code='invalid',status=422) {
  if (!ok) throw Object.assign(new Error(code),{carrierError:code,status});
}
function str(t,max,min=1) {
  check(typeof t==='string' && t.trim().length>=min && t.trim().length<=max && !/[\x00-\x1f]/.test(t));
  return t.trim();
}
function qty(n) { check(Number.isSafeInteger(n) && n>0 && n<=10000000); return n; }
function uuid(x){check(typeof x==='string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x));return x;}
function trip(b,m) {
  const start=Date.parse(b.departure), end=Date.parse(b.arrival);
  check(start>Date.now() && end>start && end<Date.now()+5*366*86400000,'dates');
  check(units[m].includes(b.unit) && typeof b.price==='string' && /^\d{1,9}(\.\d{1,2})?$/.test(b.price) && Number(b.price)>0);
  const origin=str(b.origin,100),dest=str(b.destination,100);
  check(origin!==dest);
  const mm=require('../lib/multimodal');
  check(typeof b.origin_country==='string' && typeof b.dest_country==='string' && mm.isCountry(b.origin_country) && mm.isCountry(b.dest_country));
  return [b.origin_country,b.dest_country,str(b.code,60),origin,dest,new Date(start),new Date(end),b.unit,b.price,qty(b.capacity)];
}
const member=express.Router(),admin=express.Router();
member.use(requireAuth,(req,res,next)=>req.subject.subjectType==='organization' && req.subject.subjectId && !req.demoToken && !req.actingStaff && !req.apiCall ? next():res.status(403).json({error:'owner'}));
admin.use(requireAuth,requirePlatform);
const one=async(c,q,a)=>(await c.query(q,a)).rows[0];
const route=(fn,hq=false)=>async(req,res,next)=>{
  res.set('Cache-Control','private, no-store');
  try {
    const m=req.params.mode, id=hq?null:req.subject.subjectId;
    if(!hq) check(Object.hasOwn(units,m),'mode',404);
    await install();
    const result=await withSessionContext(hq?'platform':'organization',id, c=>txn(c,async()=>{
      if(!hq){
        const org=await one(c,"SELECT org_name,kyb_status FROM identity.organization WHERE org_id=$1 AND NOT procurement.is_demo_org(org_id)",[id]);
        check(org && org.kyb_status==='Verified','kyb',403);
        req.carrierName=org.org_name;
      }
      const data=await fn(c,m,id,req.body||{},req);
      if(hq)await logAccess(c,req.method==='GET'?'read':'write','multimodal.carrier',null);
      return data||{ok:true};
    }));
    res.json(result);
  } catch(e) {
    if(e.carrierError) return res.status(e.status).json({error:e.carrierError});
    if(e.code==='23505') return res.status(409).json({error:'duplicate'});
    next(e);
  }
};
admin.get('/',route(async c=>({items:(await c.query(`SELECT p.*,o.org_name FROM multimodal.carrier_profile p JOIN identity.organization o USING(org_id) ORDER BY p.updated_at DESC`)).rows}),true));
admin.post('/review',route(async(c,m,id,b,req)=>{
  check(Object.hasOwn(units,b.mode) && ['approved','suspended'].includes(b.state));
  const r=await one(c,`UPDATE multimodal.carrier_profile SET state=$3,reviewed_by=$4,updated_at=now()
    WHERE org_id=$1 AND mode=$2 AND state=$5 AND EXISTS(SELECT 1 FROM identity.organization WHERE org_id=$1 AND kyb_status='Verified') RETURNING state`,
    [uuid(b.org_id),b.mode,b.state,req.admin?.adminId||'platform',b.previous]);
  check(r,'changed',409);
},true));
member.post('/:mode/apply',route(async(c,m,id,b)=>{
  await c.query('INSERT INTO multimodal.carrier_profile(org_id,mode,reference) VALUES($1,$2,$3)',[id,m,str(b.reference,140,3)]);
}));
// Only approved forwarders on an active lane for this mode and country pair.
const agentsSQL = `SELECT DISTINCT f.org_id,o.org_name,l.origin_country,l.dest_country
  FROM multimodal.forwarder f JOIN identity.organization o USING(org_id)
  JOIN multimodal.lane l ON l.lane_id=ANY(f.lanes)
  WHERE f.status='approved' AND o.kyb_status='Verified' AND NOT procurement.is_demo_org(f.org_id)
  AND (f.valid_until IS NULL OR f.valid_until>=(now() AT TIME ZONE 'Asia/Bangkok')::date)
  AND $1=ANY(f.modes) AND l.active AND $1=ANY(l.modes)`;
async function agents(c,m,id) {
  const mm=require('../lib/multimodal');
  if(!await mm.canAsk(c,{type:'organization',id}))return [];
  return (await c.query(agentsSQL,[m])).rows.filter(a=>a.org_id!==id);
}
async function checkAgent(c,m,id,t,agent) {
  check(agent!==t.org_id && (await agents(c,m,id)).some(a=>a.org_id===agent && a.origin_country===t.origin_country && a.dest_country===t.dest_country),'agent',409);
}
const balance=`t.capacity-COALESCE((SELECT sum(qty) FROM multimodal.carrier_request WHERE trip_id=t.id AND state='confirmed'),0)::int`;
member.get('/:mode',route(async(c,m,id,b,req)=>{
  const profile=await one(c,'SELECT state,reference FROM multimodal.carrier_profile WHERE org_id=$1 AND mode=$2',[id,m]);
  const trips=(await c.query(`SELECT t.*,o.org_name, t.org_id=$2 AS mine, ${balance} AS available
    FROM multimodal.carrier_trip t JOIN multimodal.carrier_profile p USING(org_id,mode) JOIN identity.organization o USING(org_id)
    WHERE t.mode=$1 AND (t.org_id=$2 OR (p.state='approved' AND o.kyb_status='Verified' AND NOT t.closed AND t.departure>now()))
    ORDER BY t.departure DESC`,[m,id])).rows;
  const requests=(await c.query(`SELECT r.id,r.trip_id,r.agent=$2 AS assigned,broker.org_name AS broker,r.qty,r.cargo,r.state,r.created_at,carrier.org_name AS carrier,t.code,t.origin,t.destination,t.departure,t.unit,t.price,t.org_id=$2 AS incoming,
    o.org_name,t.closed,p.state='approved' AND carrier.kyb_status='Verified' AND customer.kyb_status='Verified' AS active
    FROM multimodal.carrier_request r JOIN multimodal.carrier_trip t ON t.id=r.trip_id
    JOIN multimodal.carrier_profile p ON p.org_id=t.org_id AND p.mode=t.mode
    LEFT JOIN identity.organization broker ON broker.org_id=r.agent JOIN identity.organization carrier ON carrier.org_id=t.org_id JOIN identity.organization customer ON customer.org_id=r.customer
    JOIN identity.organization o ON o.org_id=CASE WHEN t.org_id=$2 OR r.agent=$2 THEN r.customer ELSE t.org_id END
    WHERE t.mode=$1 AND (r.customer=$2 OR (t.org_id=$2 AND (r.agent IS NULL OR r.submitted_at IS NOT NULL)) OR (r.agent=$2 AND EXISTS(SELECT 1 FROM multimodal.forwarder f WHERE f.org_id=$2 AND f.status='approved' AND t.mode=ANY(f.modes) AND (f.valid_until IS NULL OR f.valid_until>=(now() AT TIME ZONE 'Asia/Bangkok')::date)))) ORDER BY r.created_at DESC`,[m,id])).rows;
  return {name:req.carrierName,profile,trips,requests,agents:await agents(c,m,id)};
}));
member.post('/:mode/trips',route(async(c,m,id,b)=>{
  const fields=trip(b,m);
  check(await one(c,"SELECT 1 FROM multimodal.carrier_profile WHERE org_id=$1 AND mode=$2 AND state='approved' FOR SHARE",[id,m]),'approval',403);
  await c.query('INSERT INTO multimodal.carrier_trip(org_id,mode,origin_country,dest_country,code,origin,destination,departure,arrival,unit,price,capacity) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[id,m,...fields]);
}));
async function locked(c,m,tripId) {
  const t=await one(c,`SELECT t.*,p.state='approved' AND o.kyb_status='Verified' AS active, t.departure>now() AS future
    FROM multimodal.carrier_trip t JOIN multimodal.carrier_profile p USING(org_id,mode) JOIN identity.organization o USING(org_id)
    WHERE t.id=$1 AND t.mode=$2 FOR UPDATE OF t FOR SHARE OF p`,[tripId,m]);
  check(t,'missing',404);
  return t;
}
async function space(c,t,n){
  check(t.active && t.future && !t.closed,'closed',409);
  const row=await one(c,`SELECT ${balance} AS available FROM multimodal.carrier_trip t WHERE t.id=$1`,[t.id]);
  check(row.available>=n,'full',409);
}
member.post('/:mode/close',route(async(c,m,id,b)=>{
  const t=await locked(c,m,uuid(b.trip));
  check(t.org_id===id,'owner',403);
  await c.query('UPDATE multimodal.carrier_trip SET closed=true WHERE id=$1',[t.id]);
  await c.query("UPDATE multimodal.carrier_request SET state='declined',updated_at=now() WHERE trip_id=$1 AND state IN ('pending','delegated')",[t.id]);
}));
member.post('/:mode/request',route(async(c,m,id,b)=>{
  const t=await locked(c,m,uuid(b.trip));
  check(t.org_id!==id,'self',403);
  await space(c,t,qty(b.qty));
  const agent=b.agent ? uuid(b.agent):null;
  if(agent)await checkAgent(c,m,id,t,agent);
  await c.query('INSERT INTO multimodal.carrier_request(trip_id,customer,qty,cargo,agent,state) VALUES($1,$2,$3,$4,$5,$6)',[t.id,id,b.qty,str(b.cargo,160),agent,agent?'delegated':'pending']);
}));
member.post('/:mode/decision',route(async(c,m,id,b)=>{
  const r=await one(c,`SELECT r.* FROM multimodal.carrier_request r JOIN multimodal.carrier_trip t ON t.id=r.trip_id
    WHERE r.id=$1 AND t.mode=$2 AND (t.org_id=$3 OR r.customer=$3 OR r.agent=$3)`,[uuid(b.id),m,id]);
  check(r,'missing',404);
  const t=await locked(c,m,r.trip_id);
  const submit=b.state==='pending';
  if(b.state==='cancelled')check(r.customer===id && ['delegated','pending'].includes(r.state),'owner',403);
  else if(r.state==='delegated'){
    check(r.agent===id && (submit||b.state==='declined'),'owner',403);
    await checkAgent(c,m,r.customer,t,id);
    if(submit)await space(c,t,r.qty);
  } else check(r.state==='pending' && t.org_id===id && ['confirmed','declined'].includes(b.state),'owner',403);
  if(b.state==='confirmed'){
    check(await one(c,"SELECT 1 FROM identity.organization WHERE org_id=$1 AND kyb_status='Verified'",[r.customer]),'kyb',403);
    await space(c,t,r.qty);
  }
  const done=await one(c,"UPDATE multimodal.carrier_request SET state=$2,submitted_at=CASE WHEN $2='pending' THEN now() ELSE submitted_at END,updated_at=now() WHERE id=$1 AND state=$3 RETURNING id",[r.id,b.state,r.state]);
  check(done,'changed',409);
}));
module.exports={member,admin,install};
