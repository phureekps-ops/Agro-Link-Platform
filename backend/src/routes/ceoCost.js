'use strict';
const express=require('express');
const {requireAuth}=require('../middleware/auth');
const {withSessionContext,withServiceRole}=require('../db/pool');
const PA=require('../lib/provincialAccess');
const {wrap,txn,fail,UUID_RE}=require('../lib/logisticsCommon');
const C=require('../lib/ceoCost');
const {number,string,check,compute}=C;
const hq=express.Router(),ceo=express.Router();
ceo.use(requireAuth);
const schema=`
CREATE TABLE IF NOT EXISTS provincial.cost_dry_run(
 period text NOT NULL,owner_id uuid NOT NULL,revision int NOT NULL,net_satang bigint NOT NULL CHECK(net_satang>=0),
 due_satang bigint NOT NULL CHECK(due_satang>=0),summary jsonb NOT NULL,PRIMARY KEY(period,owner_id));
GRANT INSERT,SELECT ON provincial.cost_dry_run TO agrolink_app;
CREATE TABLE IF NOT EXISTS provincial.cost_simulation(
 period text PRIMARY KEY, revision int NOT NULL, data jsonb NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS provincial.cost_journal(
 period text NOT NULL, revision int NOT NULL, actor text NOT NULL, request_key text NOT NULL,
 action text NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(period,revision), UNIQUE(actor,request_key));
CREATE TABLE IF NOT EXISTS provincial.cost_reference(
 ref text PRIMARY KEY, period text NOT NULL, revision int NOT NULL);
GRANT SELECT,INSERT,UPDATE ON provincial.cost_simulation TO agrolink_app;
GRANT SELECT,INSERT ON provincial.cost_reference,provincial.cost_journal TO agrolink_app;`;
async function setup(pool){
 const c=await pool.connect();
 try{await txn(c,async()=>{await c.query("SELECT pg_advisory_xact_lock(hashtext('provincial.cost.v1'))");await c.query(schema);});}
 finally{c.release();}
}
// Only accept confirmed share lines unambiguously mapped to an agreement.
// No recomputation of buyer/seller shares. Ambiguous or reversed lines go to review.
async function sources(c,period){
 const {rows}=await c.query(`SELECT t.territory_id AS id,t.agent_org_id AS org,p.province_name_th AS province,
   o.org_name AS name, t.contract_no, to_jsonb(t)->>'ceo_code' AS code,to_char(t.starts_on,'YYYY-MM') AS start,
   t.province_code, s.statement_id, s.statement_no, l.line_id::text, l.kind,l.province_code AS region,
   (l.share_amount*100)::bigint::text AS amount, l.revenue_type,l.source_no
   FROM provincial.territory t JOIN registry.province p USING(province_code)
   JOIN identity.organization o ON o.org_id=t.agent_org_id
   LEFT JOIN provincial.statement s ON s.agent_org_id=t.agent_org_id AND s.period=$1 AND s.status IN ('approved','paid')
   LEFT JOIN provincial.statement_line l ON l.statement_id=s.statement_id AND NOT l.voided
   WHERE t.starts_on < ($1||'-01')::date+interval '1 month' AND (t.ends_on IS NULL OR t.ends_on>=($1||'-01')::date)
   AND t.status IN ('pilot','active','ended') ORDER BY t.territory_id,l.line_id`,[period]);
 const all=new Map();
 for(const {line_id,kind,region,amount,revenue_type,source_no,...r} of rows){
  if(!all.has(r.id))all.set(r.id,{...r,lines:[],issues:[],income:0});
 }
 const seen=new Set();
 for(const r of rows){
  if(!r.line_id||seen.has(r.line_id))continue;
  seen.add(r.line_id);
  const group=[...all.values()].filter(x=>x.org===r.org);
  const targets=group.filter(x=>!r.region||x.province_code===r.region);
  if(targets.length!==1||r.kind==='reversal'||Number(r.amount)<0){
   for(const x of targets.length?targets:group)x.issues.push(r.line_id);
   continue;
  }
  targets[0].lines.push({id:r.line_id,service:r.revenue_type,amount:Number(r.amount),source:r.source_no});
  targets[0].income+=Number(r.amount);
 }
 return [...all.values()];
}
const taxProfile=(t,period)=>{
 if(!t||t.pending)return null;
 check(t.period===period,'stale_cost');
 return {period,vat:number(t.vat,10000),wht:number(t.wht,10000),evidence:string(t.evidence,180)};
};
const find=(a,id)=>a.find(x=>x.id===id)||fail(404,'cost_not_found');
function example(period){
 const tax={vat:700,wht:300};
 const one=[{id:'A',weight:1}],pair=[{id:'A',weight:1},{id:'B',weight:1}];
 const sat={scene:'DEMO',criteria:'demo',scope:'demo',license:'demo',rights:true,unit:'rai',items:[],
   fragments:[{key:'A',area:550,users:one},{key:'B',area:250,users:[pair[1]]},{key:'AB',area:100,users:pair},{key:'C',area:300,users:[{id:'C',weight:1}]}]};
 const bills=[['image',1200000],['analysis',300000],['ai',500000],['sms',150000],['maps',250000],['storage',100000],['local',11000000]].map(([service,gross],i)=>({
  ...C.bill({ref:service,service,gross,discount:0,vat:0,detail:'demo',unit:'unit',items:one,...(i<2?sat:{})},['A','B','C']),accepted:true}));
 const start=period.slice(5)>='07'?period.slice(0,4)+'-01':String(Number(period.slice(0,4))-1)+'-01';
 return compute({id:'A',income:50000000,start,inTax:tax,outTax:tax,credits:{image:100000},budget:1000000},bills,period);
}
const result=(m,o)=>compute(o,m.bills,m.period);
function project(m,org){
 const owners=m.owners.filter(o=>!org||o.org===org).map(o=>{
  const calc=result(m,o);
  if(!org)return {...o,calc};
  const {lines,issues,inTax,outTax,statement_id,...visible}=o;
  return {...visible,calc: m.state==='draft'?{reserved:calc.reserved,used:calc.used,warning:calc.warning}:calc,
   income:m.state==='draft'?undefined:o.income};
 });
 const bills=org?m.bills.filter(b=>b.satellite&&!b.void).flatMap(b=>{
  const shares=b.shares.filter(s=>owners.some(o=>o.id===s.id));
  return shares.length?[{ref:b.ref,service:b.service,scene:b.scene,criteria:b.criteria,license:b.license,
   unit:b.unit,accepted:b.accepted,approvals:b.approvals.filter(id=>shares.some(s=>s.id===id)),shares}]:[];
 }):m.bills;
 return {period:m.period,state:m.state,revision:m.revision,simulation:true,owners,bills};
}
function change(m,actor,b,available){
 const admin=!actor.org;
 const o=m.owners.find(x=>x.id===b.id);
 const line=m.bills.find(x=>x.ref===b.ref&&!x.void);
 const guard=ok=>{if(!ok)fail(409,'cost_state');};
 guard(m.state!=='closed');
 if(!admin){
  if(!o||o.org!==actor.org)fail(403,'forbidden');
  if(b.op==='consent'){
   guard(m.state==='draft'&&line?.satellite&&!line.accepted&&line.shares.some(x=>x.id===o.id));
   guard(!line.approvals.includes(o.id)&&result(m,o).warning!=='over');
   line.approvals.push(o.id);
  }else{
   guard(m.state==='published'&&!o.confirmed);
   if(b.op==='confirm'){
    guard(!Object.keys(o.holds).length);o.confirmed=true;
   }else if(b.op==='dispute'){
    guard(result(m,o).lines.some(x=>x.ref===b.ref&&x.net>0)&&!Object.hasOwn(o.holds,b.ref));
    o.holds[b.ref]=string(b.reason,360);
   }else fail(403,'forbidden');
  }
  return;
 }
 if(b.op==='publish'||b.op==='close'){
  guard(m.state===(b.op==='publish'?'draft':'published')&&m.owners.length&&!m.editors.includes(actor.id));
  for(const x of m.owners){
   const fresh=find(available,x.id);
   guard(!fresh.issues.length&&fresh.org===x.org&&fresh.start===x.start&&fresh.contract_no===x.contract_no&&fresh.statement_id===x.statement_id&&JSON.stringify(fresh.lines.map(y=>[y.id,y.amount]))===JSON.stringify(x.lines.map(y=>[y.id,y.amount])));
  }
 }
 if(b.op==='publish'){
  guard(m.state==='draft'&&m.owners.length&&!m.editors.includes(actor.id));
  guard(!m.bills.some(x=>!x.void&&!x.accepted));
  m.state='published';return;
 }
 if(b.op==='reopen'){
  guard(m.state==='published');m.reason=string(b.reason,300);
  for(const x of m.owners){x.confirmed=false;if(Object.keys(x.holds).length)x.decision=m.reason;
   x.holds={};}
  m.state='draft';
 }else if(b.op==='close'){
  guard(m.state==='published'&&!m.editors.includes(actor.id)&&m.owners.every(x=>x.confirmed&&result(m,x).transfer!==null));
  m.state='closed';return;
 }else{
  guard(m.state==='draft');
  if(b.op==='remove'){
   guard(o&&!m.bills.some(x=>!x.void&&x.shares.some(s=>s.id===o.id)));
   m.owners=m.owners.filter(x=>x.id!==o.id);
  }else if(b.op==='profile'){
   const src=find(available,b.id);
   check(!src.issues.length&&src.contract_no&&Number.isSafeInteger(src.income)&&src.income>=0&&src.income<=100000000000000,'review_source');
   const credits={};
   for(const [k,v] of Object.entries(b.credits||{})){
    check(C.services.includes(k)&&!['local','marketing','staff'].includes(k));credits[k]=number(v);
   }
   const obj={...src,credits,budget:number(b.budget),inTax:taxProfile(b.inTax,m.period),outTax:taxProfile(b.outTax,m.period),holds:{},confirmed:false,decision:o?.decision};
   if(o){
    guard(o.org===obj.org&&o.contract_no===obj.contract_no);
    if(o.decision)obj.decision=o.decision;
    Object.assign(o,obj);
   }
   else m.owners.push(obj);
   guard(result(m,obj).warning!=='over');
  }else if(b.op==='import'){
   check(Array.isArray(b.rows)&&b.rows.length>0&&b.rows.length<=250&&m.bills.length+b.rows.length<=3000);
   for(const entry of b.rows){
    check(entry&&typeof entry==='object'&&Array.isArray(entry.items)&&entry.items.every(x=>x&&typeof x.id==='string'));
    const bill=C.bill(entry,m.owners.map(x=>x.id));
    check(/^[a-zA-Z0-9ก-๙][a-zA-Z0-9ก-๙./:_-]*$/.test(bill.ref),'invalid_ref');
    guard(!m.bills.some(x=>x.ref===bill.ref));
    if(bill.service==='image'&&bill.total>0)check(!m.bills.some(x=>!x.void&&x.service==='image'&&x.total>0&&x.scene===bill.scene&&x.license===bill.license),'duplicate_scene');
    m.bills.push({...bill,creator:actor.id});
   }
   guard(m.owners.every(x=>result(m,x).warning!=='over'));
  }else if(b.op==='accept'){
   guard(line?.satellite&&!line.accepted&&line.creator!==actor.id&&line.shares.every(x=>line.approvals.includes(x.id)));
   line.proof=string(b.proof,220);line.accepted=true;
  }else if(b.op==='void'){
   guard(line);line.reason=string(b.reason,300);line.void=true;
  }else fail(422,'invalid_cost');
 }
 if(b.op!=='accept'&&!m.editors.includes(actor.id))m.editors.push(actor.id);
}
async function handle(c,req,actor,write){
 const period=req.params.period;
 check(/^20\d\d-(0[1-9]|1[0-2])$/.test(period));
 if(write)await c.query("SELECT pg_advisory_xact_lock(hashtext('cost:'||$1))",[period]);
 const row=(await c.query('SELECT data,revision FROM provincial.cost_simulation WHERE period=$1',[period])).rows[0];
 const m=row?.data||{period,revision:0,state:'draft',owners:[],bills:[],editors:[]};
 const b=req.body||{};
 if(write)check(JSON.stringify(b).length<=500000);
 if(write&&actor.org&&b.op==='dispute')check(typeof b.ref==='string','invalid_ref');
 const available=!actor.org&&(!write||['profile','publish','close'].includes(b.op))?await sources(c,period):[];
 if(!write){
  const out=project(m,actor.org);
  if(!actor.org){
   out.example=example(period);out.available=available;out.canReview=!m.editors.includes(actor.id);out.actor=actor.id;
   out.audit=(await c.query('SELECT revision,action,actor,created_at FROM provincial.cost_journal WHERE period=$1 ORDER BY revision DESC LIMIT 100',[period])).rows;
  }
  return out;
 }
 const key=req.get('Idempotency-Key')||b.key;
 check(typeof key==='string'&&UUID_RE.test(key));
 const old=(await c.query('SELECT period,revision,payload=$3::jsonb AS same FROM provincial.cost_journal WHERE actor=$1 AND request_key=$2',[actor.id,key,JSON.stringify(b)])).rows[0];
 if(old){if(!old.same||old.period!==period)fail(409,'duplicate_key');return {revision:old.revision,replay:true};}
 if(b.revision!==m.revision)fail(409,'stale_cost');
 change(m,actor,b,available);
 m.revision++;
 if(m.state==='closed'){
  for(const x of m.owners){
   const calc=result(m,x);
   await c.query('INSERT INTO provincial.cost_dry_run VALUES($1,$2,$3,$4,$5,$6)',[period,x.id,m.revision,calc.transfer,calc.due,JSON.stringify({simulation:true,incoming:calc.incoming,outgoing:calc.outgoing})]);
  }
 }
 if(b.op==='import')for(const x of b.rows){
  if(!(await c.query('INSERT INTO provincial.cost_reference VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[x.ref.trim().toLowerCase(),period,m.revision])).rowCount)fail(409,'duplicate_cost');
 }
 await c.query('INSERT INTO provincial.cost_journal(period,revision,actor,request_key,action,payload) VALUES($1,$2,$3,$4,$5,$6)',[period,m.revision,actor.id,key,b.op,JSON.stringify(b)]);
 await c.query('INSERT INTO provincial.cost_simulation(period,revision,data) VALUES($1,$2,$3) ON CONFLICT(period) DO UPDATE SET revision=excluded.revision,data=excluded.data,updated_at=now()',[period,m.revision,JSON.stringify(m)]);
 return {revision:m.revision,simulation:true};
}
for(const r of [hq,ceo]){
 for(const method of ['get','post'])r[method]('/:period',wrap(req=>{
  const call=(c,a)=>txn(c,()=>handle(c,req,a,method==='post'));
  if(r===hq){
   if(!req.wu||!(req.wu.role==='finance'||require('../lib/workos').managesAll(req.wu)))fail(403,'forbidden');
   return withServiceRole(c=>call(c,{id:'workos:'+req.wu.user_id}));
  }
  if(req.apiCall||req.actingStaff||req.subject.subjectType!=='organization')fail(403,'forbidden');
  return withSessionContext('organization',req.subject.subjectId,async c=>{
   const org=await PA.agent(c,req,'contract');return call(c,{id:'org:'+org.org_id,org:org.org_id});
  });
 }));
}
module.exports={hq,ceo,setup,project,change,sources};
