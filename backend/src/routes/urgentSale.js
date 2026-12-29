const express=require('express');
const {withServiceRole,withSessionContext}=require('../db/pool');
const {requireAuth,requirePlatform}=require('../middleware/auth');
const M=require('../lib/nationalMember');
const AC=require('../lib/provincialAccess');
const PP=require('../lib/promptpay');
const publicApi=express.Router(), admin=express.Router();
const fail=(status,error)=>{throw Object.assign(new Error(error),{status,body:{error}})};
const clean=(v,max,min=1)=>{
 const s=typeof v==='string'?v.trim():'';
 if(s.length<min||s.length>max)fail(400,'invalid_input');
 return s;
};
const number=v=>{
 if(!/^\d{1,10}(\.\d{1,2})?$/.test(String(v))||Number(v)<=0)fail(400,'invalid_amount');
 return Number(v);
};
const id=v=>{if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v))fail(400,'invalid_id');return v};
const ref=v=>{
 const x=clean(v,80,6).replace(/[ -]/g,'').toUpperCase();
 if(!/^[A-Z0-9]{6,80}$/.test(x))fail(400,'invalid_reference');
 return x;
};
const recipient=(amount=100)=>{
 const account=process.env.URGENT_PROMPTPAY_ID||'', name=(process.env.URGENT_PROMPTPAY_NAME||'').trim();
 if(!name||! /^(0\d{9}|\d{13})$/.test(account))return null;
 return {name,mask:PP.mask(account),svg:PP.svg(PP.payload(account,amount))};
};
async function setup(pool){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout='5s'");
  await c.query("SELECT pg_advisory_xact_lock(hashtext('provincial.urgent_sale'))");
  const r=(await c.query("SELECT to_regclass('provincial.urgent_sale') present,to_regclass('membership.member') members")).rows[0];
  if(!r.present&&r.members)await c.query(require('fs').readFileSync(require('path').join(__dirname,'../../db/urgent_sale.sql'),'utf8'));
  if(r.members&&!(await c.query("SELECT to_regclass('provincial.urgent_commission') present")).rows[0].present){
   await c.query(`CREATE TABLE provincial.urgent_commission(
    sale uuid PRIMARY KEY REFERENCES provincial.urgent_sale(id), buyer uuid NOT NULL,
    goods numeric(14,2) NOT NULL CHECK(goods>0),
    commission numeric(14,2) GENERATED ALWAYS AS (round(goods*0.02,2)) STORED,
    agreed_at timestamptz NOT NULL DEFAULT now(), due_at timestamptz,
    reported_ref text, settled_ref text UNIQUE, settled_at timestamptz, verifier text, reason text,
    CHECK(settled_at IS NULL OR (due_at IS NOT NULL AND settled_ref IS NOT NULL AND verifier IS NOT NULL))
   );
   GRANT SELECT,INSERT,UPDATE ON provincial.urgent_commission TO agrolink_app;
   CREATE VIEW provincial.urgent_receipts AS
   SELECT id,seller_org,buyer_org,fee,held,buyer_amount,seller_amount,hq,reward,marketing FROM provincial.urgent_ledger
   UNION ALL
   SELECT id,seller_org,buyer_org,commission,0,b,s,commission-b-s-p-p,p,p FROM (
    SELECT a.id,a.seller_org,a.buyer_org,f.commission,
     CASE WHEN a.buyer_org IS NULL THEN 0 ELSE trunc(f.commission*0.35,2) END b,
     CASE WHEN a.seller_org IS NULL THEN 0 ELSE trunc(f.commission*0.20,2) END s,
     trunc(f.commission*0.05,2) p
    FROM provincial.urgent_commission f JOIN provincial.urgent_sale a ON a.id=f.sale
    WHERE f.settled_at IS NOT NULL AND a.state='sold'
   ) paid;
   GRANT SELECT ON provincial.urgent_receipts TO agrolink_app`);
  }
  await c.query('COMMIT');
 }catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
}
const route=fn=>async(req,res,next)=>{
 res.set('Cache-Control','no-store');
 try{const result=await fn(req,res);if(!res.headersSent)res.json(result)}
 catch(e){if(e.body&&e.status)return res.status(e.status).json(e.body);
 if(e.code==='23505')return res.status(409).json({error:'duplicate'});
 if(e.code==='23503')return res.status(400).json({error:'invalid_input'});
 return next(e)}
};
const tx=async(c,f)=>{
 await c.query('BEGIN');
 try{const out=await f();await c.query('COMMIT');return out}
 catch(e){await c.query('ROLLBACK');throw e}
};
const member=fn=>route(req=>{
 const {subjectType:type,subjectId:sid}=req.subject;
 if(!['organization','farmer','member'].includes(type))fail(403,'member_only');
 const run=async c=>{
  const m=await M.memberOf(c,{type,id:sid});
  if(!m||m.status!=='active'||m.demo===true)fail(403,'member_only');
  return fn(c,m.member_id,req);
 };
 return type==='member'?withServiceRole(run):withSessionContext(type,sid,run);
});
const manage=fn=>route(req=>withSessionContext('platform',req.subject.subjectId,c=>fn(c,req)));
const fields='a.id,a.title,a.spec,a.price,a.qty,a.unit,a.pickup,a.province,p.province_name_th,a.paid_at,a.expires_at';
const source=' FROM provincial.urgent_sale a JOIN registry.province p ON p.province_code=a.province ';
const fees=' LEFT JOIN provincial.urgent_commission f ON f.sale=a.id AND f.buyer=a.buyer ';
const bill='f.goods,f.commission,f.due_at,f.reported_ref,f.settled_at,f.reason';
const live="a.state='live' AND a.expires_at>now()";
publicApi.get('/',route(()=>withServiceRole(async c=>({
 provinces:(await c.query('SELECT province_code,province_name_th,slug FROM registry.province ORDER BY province_name_th')).rows,
 items:(await c.query(`SELECT ${fields} ${source} WHERE ${live} ORDER BY a.paid_at DESC`)).rows,
 enabled:!!recipient()
}))));
async function photo(c,req,res,internal){
 const r=(await c.query(`SELECT photo FROM provincial.urgent_sale a WHERE id=$1 ${internal?'':'AND '+live}`,[id(req.params.id)])).rows[0];
 if(!r)fail(404,'not_found');
 res.set({'Content-Type':'image/jpeg','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"}).send(r.photo);
}
publicApi.get('/:id/photo',route((req,res)=>withServiceRole(c=>photo(c,req,res,false))));
publicApi.get('/mine',requireAuth,member(async(c,mid,req)=>{
 const rows=(await c.query(`SELECT ${fields},a.state,a.note,a.created_at,a.buyer,a.transfer_ref,${bill},
 COALESCE((SELECT json_agg(json_build_object('buyer',o.buyer,'terms',o.terms,'contact',o.contact) ORDER BY o.created_at DESC)
 FROM provincial.urgent_offer o WHERE o.sale=a.id AND (a.state='live' OR o.buyer=a.buyer)), '[]') AS offers
 ${source} ${fees} WHERE a.seller=$1 ORDER BY a.created_at DESC`,[mid])).rows;
 const bids=(await c.query(`SELECT ${fields},a.state,o.terms,(a.buyer=o.buyer) selected,CASE WHEN a.buyer=o.buyer THEN f.goods END goods
 ${source} ${fees} JOIN provincial.urgent_offer o ON a.id=o.sale WHERE o.buyer=$1 ORDER BY o.created_at DESC`,[mid])).rows;
 const parties=[...rows,...bids.filter(a=>a.selected)].filter(a=>a.state==='sold');
 if(parties.length){
  const {subjectType,subjectId}=req.subject;
  const jobs=(await c.query(`SELECT source_ref,job_id,job_no,status,track_token,
    (requester_type=$2 AND COALESCE(requester_org_id,requester_farmer_id)=$3) AS mine
    FROM procurement.transport_job WHERE source_type='direct' AND status<>'cancelled'
    AND source_ref=ANY($1::text[])`,[parties.map(a=>'urgent:'+a.id),subjectType,subjectId])).rows;
  for(const a of parties){
   const j=jobs.find(x=>x.source_ref==='urgent:'+a.id);
   a.can_book=['farmer','organization'].includes(subjectType);
   if(j)a.shipment={no:j.job_no,status:j.status,manage:j.mine?j.job_id:null,track:a.selected?j.track_token:null};
  }
 }
 for(const a of rows)if(a.due_at&&!a.reported_ref&&!a.settled_at&&Number(a.commission)>0)a.payment=recipient(Number(a.commission));
 return {rows,bids,pay:rows.some(r=>r.state==='approved')?recipient():null};
}));
publicApi.post('/',requireAuth,member(async(c,mid,req)=>tx(c,async()=>{
 const b=req.body||{}, image=Buffer.from(clean(b.photo,1070000),'base64');
 if(image.length<100||image.length>800000||image.readUIntBE(0,3)!==0xffd8ff||image.readUInt16BE(image.length-2)!==0xffd9)fail(400,'invalid_image');
 await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',[mid]);
 if((await c.query("SELECT count(*)::int n FROM provincial.urgent_sale WHERE seller=$1 AND created_at>now()-interval '24 hours'",[mid])).rows[0].n>=20)fail(429,'limit');
 return (await c.query(`INSERT INTO provincial.urgent_sale(seller,title,spec,qty,unit,price,province,pickup,photo)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[mid,clean(b.title,90,2),clean(b.spec,800),number(b.qty),clean(b.unit,24),number(b.price),clean(b.province,60),clean(b.pickup,140),image])).rows[0];
})));
async function owner(c,mid){
 const r=await c.query(`SELECT x.agent_org_id FROM membership.v_member m CROSS JOIN LATERAL
 provincial.ceo_on(COALESCE(m.primary_type,'member'),COALESCE(m.primary_id,m.member_id),m.region_code,now()) x
 WHERE m.member_id=$1 AND m.status='active' AND x.reason='ok'`,[mid]);
 return r.rows[0]?.agent_org_id||null;
}
async function lock(c,req){
 const row=(await c.query('SELECT id,state,seller,buyer,transfer_ref,expires_at>clock_timestamp() valid FROM provincial.urgent_sale WHERE id=$1 FOR UPDATE',[id(req.params.id)])).rows[0];
 if(!row)fail(404,'not_found');return row;
}
publicApi.post('/:id/:action',requireAuth,member(async(c,mid,req)=>tx(c,async()=>{
 const a=await lock(c,req),action=req.params.action,b=req.body||{};
 const mine=a.seller===mid;
 if(action==='report-fee'&&mine&&a.state==='sold'&&recipient()){
  const r=await c.query(`UPDATE provincial.urgent_commission SET reported_ref=$2,reason=NULL
   WHERE sale=$1 AND due_at IS NOT NULL AND commission>0 AND settled_at IS NULL AND reported_ref IS NULL`,[a.id,ref(b.ref)]);
  if(!r.rowCount)fail(409,'unavailable');
 }else if(action==='notify'&&mine&&a.state==='approved'&&recipient()){
  await c.query("UPDATE provincial.urgent_sale SET state='checking',transfer_ref=$2,note=NULL WHERE id=$1",[a.id,ref(b.ref)]);
 }else if(a.state==='live'&&a.valid){
  if(action==='offer'&&!mine){
   await c.query('INSERT INTO provincial.urgent_offer(sale,buyer,contact,terms) VALUES($1,$2,$3,$4)',[a.id,mid,clean(b.contact,100,5),clean(b.terms,300,2)]);
  }else if(action==='select'&&mine&&!a.buyer){
   const goods=number(b.goods);
   if(b.acceptRate!==2)fail(400,'accept_rate');
   const r=await c.query('UPDATE provincial.urgent_sale SET buyer=$2 WHERE id=$1 AND EXISTS(SELECT 1 FROM provincial.urgent_offer WHERE sale=$1 AND buyer=$2)',[a.id,id(b.buyer)]);
   if(!r.rowCount)fail(409,'invalid_offer');
   const draft=await c.query(`INSERT INTO provincial.urgent_commission(sale,buyer,goods) VALUES($1,$2,$3)
    ON CONFLICT(sale) DO UPDATE SET buyer=excluded.buyer,goods=excluded.goods,agreed_at=now()
    WHERE urgent_commission.due_at IS NULL`,[a.id,b.buyer,goods]);
   if(!draft.rowCount)fail(409,'unavailable');
  }else if(action==='confirm'&&!mine&&a.buyer===mid){
   const due=await c.query(`UPDATE provincial.urgent_commission SET due_at=now()
    WHERE sale=$1 AND buyer=$2 AND goods=$3 AND due_at IS NULL`,[a.id,mid,number(b.goods)]);
   if(!due.rowCount)fail(409,'amount_changed');
   await c.query("UPDATE provincial.urgent_sale SET state='sold',buyer_org=$2,closed_at=now() WHERE id=$1",[a.id,await owner(c,mid)]);
  }else if(action==='reset'&&mine){
   await c.query("UPDATE provincial.urgent_sale SET buyer=NULL WHERE id=$1",[a.id]);
  }else if(action==='close'&&mine&&!a.buyer){
   await c.query("UPDATE provincial.urgent_sale SET state='closed',closed_at=now() WHERE id=$1",[a.id]);
  }else fail(409,'unavailable');
 }else fail(409,'unavailable');
 return {ok:true};
})));
admin.use(requireAuth,requirePlatform);
admin.get('/',manage(async c=>({
 rows:(await c.query(`SELECT ${fields},a.state,a.transfer_ref,a.created_at,a.bank_ref,${bill},l.held,l.buyer_amount,l.seller_amount,l.hq,l.reward,l.marketing,l.fee,
 s.org_name seller_name,b.org_name buyer_name ${source} ${fees} LEFT JOIN (SELECT id,sum(fee) fee,sum(held) held,sum(buyer_amount) buyer_amount,sum(seller_amount) seller_amount,
 sum(hq) hq,sum(reward) reward,sum(marketing) marketing FROM provincial.urgent_receipts GROUP BY id) l ON l.id=a.id
 LEFT JOIN identity.organization s ON s.org_id=a.seller_org LEFT JOIN identity.organization b ON b.org_id=a.buyer_org
 ORDER BY (a.state IN ('checking','review')) DESC,a.created_at DESC`)).rows,
 enabled:!!recipient()
})));
admin.get('/:id/photo',route((req,res)=>withServiceRole(c=>photo(c,req,res,true))));
admin.post('/:id/:action',manage(async(c,req)=>tx(c,async()=>{
 const a=await lock(c,req),action=req.params.action,b=req.body||{};
 const actor=req.subject.adminId;
 if(!actor)fail(403,'named_admin_required');
 if(a.state==='sold'&&['verify-fee','retry-fee'].includes(action)){
  const f=(await c.query('SELECT * FROM provincial.urgent_commission WHERE sale=$1 FOR UPDATE',[a.id])).rows[0];
  if(!f?.reported_ref||!f.due_at||f.settled_at)fail(409,'unavailable');
  if(action==='retry-fee'){
   await c.query('UPDATE provincial.urgent_commission SET reported_ref=NULL,reason=$2 WHERE sale=$1',[a.id,clean(b.note,240)]);
  }else{
   if(!recipient()||!b.received||ref(b.ref)!==f.reported_ref||b.amount!==Number(f.commission))fail(400,'verify_payment');
   await require('../lib/qcDispatch').checkRef(c,f.reported_ref,'commission');
   await c.query('UPDATE provincial.urgent_commission SET settled_ref=reported_ref,settled_at=now(),verifier=$2 WHERE sale=$1',[a.id,actor]);
  }
 }else if(a.state==='review'&&['approve','reject'].includes(action)){
  await c.query('UPDATE provincial.urgent_sale SET state=$2,reviewed_by=$3,note=$4 WHERE id=$1',[a.id,action==='approve'?'approved':'rejected',actor,action==='approve'?null:clean(b.note,240)]);
 }else if(a.state==='checking'&&action==='retry'){
  await c.query("UPDATE provincial.urgent_sale SET state='approved',note=$2 WHERE id=$1",[a.id,clean(b.note,240)]);
 }else if(a.state==='checking'&&action==='publish'&&recipient()){
  if(ref(b.ref)!==a.transfer_ref||b.amount!==100||b.received!==true)fail(400,'verify_payment');
  await require('../lib/qcDispatch').checkRef(c,a.transfer_ref,'urgent');
  await c.query(`UPDATE provincial.urgent_sale SET state='live',verified_by=$2,bank_ref=transfer_ref,paid_at=now(),
  expires_at=now()+interval '168 hours',seller_org=$3 WHERE id=$1`,[a.id,actor,await owner(c,a.seller)]);
 }else if(a.state==='live'&&a.valid&&action==='withdraw'){
  await c.query("UPDATE provincial.urgent_sale SET state='closed',closed_at=now(),note=$2 WHERE id=$1",[a.id,clean(b.note,240)]);
 }else fail(409,'unavailable');
 return {ok:true};
})));
const revenue=route(req=>AC.db(req,async c=>{
 const org=await AC.agent(c,req,'revenue');
 return (await c.query(`SELECT COALESCE(sum(seller_amount) FILTER(WHERE seller_org=$1),0)::float8 seller,
 COALESCE(sum(buyer_amount) FILTER(WHERE buyer_org=$1),0)::float8 buyer FROM provincial.urgent_receipts
 WHERE seller_org=$1 OR buyer_org=$1`,[org.org_id])).rows[0];
}));
module.exports={publicApi,admin,setup,revenue};
