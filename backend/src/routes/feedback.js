// Member ↔ provincial CEO and CEO ↔ headquarters are separate conversations.
const express=require('express');
const {requireAuth}=require('../middleware/auth');
const {withSessionContext,withServiceRole}=require('../db/pool');
const PA=require('../lib/provincialAccess');
const {txn,wrap,fail,UUID_RE}=require('../lib/logisticsCommon');
const {TH_PROVINCE_NAME}=require('../lib/thProvinces');
const categories=['issue','service','suggestion','praise','rating','other'];
const states=['new','working','answered','closed'];
const publicRouter=express.Router(), central=express.Router();
publicRouter.use(requireAuth);
async function setup(pool){
 const c=await pool.connect();
 try{await txn(c,async()=>{
  await c.query("SELECT pg_advisory_xact_lock(hashtext('provincial.feedback_thread'))");
  await c.query(`CREATE TABLE IF NOT EXISTS provincial.feedback_thread(
   id uuid PRIMARY KEY DEFAULT gen_random_uuid(), channel text NOT NULL CHECK(channel IN ('member','consult')),
   sender_type text NOT NULL, sender_id uuid NOT NULL, sender_name text NOT NULL,
   territory_id uuid REFERENCES provincial.territory(territory_id), agent_id uuid,
   province text NOT NULL, category text NOT NULL, title text NOT NULL, stars smallint CHECK(stars BETWEEN 1 AND 5),
   state text NOT NULL DEFAULT 'new' CHECK(state IN ('new','working','answered','closed')),
   created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
   revision integer NOT NULL DEFAULT 1, CHECK(channel='member' OR (agent_id IS NOT NULL AND stars IS NULL)))`);
  await c.query(`CREATE TABLE IF NOT EXISTS provincial.feedback_message(
   id uuid PRIMARY KEY DEFAULT gen_random_uuid(), thread_id uuid NOT NULL REFERENCES provincial.feedback_thread(id),
   revision integer NOT NULL, actor text NOT NULL, actor_id uuid NOT NULL, body text NOT NULL,
   state text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(thread_id,revision))`);
  await c.query('CREATE INDEX IF NOT EXISTS feedback_inbox ON provincial.feedback_thread(agent_id,updated_at DESC)');
  await c.query('CREATE INDEX IF NOT EXISTS feedback_sent ON provincial.feedback_thread(sender_type,sender_id,updated_at DESC)');
  await c.query('GRANT SELECT,INSERT,UPDATE ON provincial.feedback_thread TO agrolink_app');
  await c.query('GRANT SELECT,INSERT ON provincial.feedback_message TO agrolink_app');
 });}finally{c.release();}
}
const live=`t.status IN ('pilot','active') AND (now() AT TIME ZONE 'Asia/Bangkok')::date BETWEEN t.starts_on AND COALESCE(t.ends_on,'infinity'::date)`;
async function context(c,req,mode){
 if(mode==='hq'){
  if(!req.wu || !require('../lib/workos').managesAll(req.wu))fail(403,'forbidden');
  return {mode,id:req.wu.user_id,type:'workos',name:req.wu.display_name};
 }
 const {subjectType:type,subjectId:id}=req.subject;
 if(req.apiCall||req.actingStaff)fail(403,'forbidden');
 if(mode==='ceo'){
  const org=await PA.agent(c,req,'contract');
  return {mode,type,id:org.org_id,name:org.org_name};
 }
 const query={
  member:"SELECT display_name AS name,region_code FROM membership.v_member WHERE member_id=$1 AND status='active'",
  farmer:"SELECT full_name AS name,region_code FROM identity.farmer WHERE farmer_id=$1 AND status<>'closed'",
  organization:"SELECT org_name AS name,region_code FROM identity.organization WHERE org_id=$1 AND kyb_status<>'Suspended'",
  organization_member:"SELECT m.full_name AS name,o.region_code FROM identity.organization_member m JOIN identity.organization o USING(org_id) WHERE m.member_id=$1 AND m.status='Active' AND o.kyb_status<>'Suspended'"
 };
 if(!Object.hasOwn(query,type))fail(403,'forbidden');
 const profile=(await c.query(query[type],[id])).rows[0];
 if(!profile)fail(403,'forbidden');
 return {mode,type,id,...profile};
}
async function targets(c,a){
 if(a.mode==='hq')return [];
 return (await c.query(`SELECT t.territory_id AS id,t.ceo_code AS code,p.iso_code AS province,
  t.agent_org_id AS agent,t.scope_label AS scope,o.org_name AS name
  FROM provincial.territory t JOIN registry.province p USING(province_code)
  JOIN identity.organization o ON o.org_id=t.agent_org_id
  WHERE ${live} AND o.kyb_status='Verified' AND ($1::uuid IS NULL OR t.agent_org_id=$1)
  ORDER BY p.province_name_th,t.ceo_code`,[a.mode==='ceo'?a.id:null])).rows;
}
function scope(a){
 if(a.mode==='hq')return ['TRUE',[]];
 if(a.mode==='ceo')return [`f.agent_id=$1 AND EXISTS(SELECT 1 FROM provincial.territory t WHERE t.territory_id=f.territory_id AND t.agent_org_id=$1 AND ${live})`,[a.id]];
 return ["f.channel='member' AND f.sender_type=$1 AND f.sender_id=$2",[a.type,a.id]];
}
function checked(v,n){
 if(typeof v!=='string'||!v.trim()||v.trim().length>n||v.includes(String.fromCharCode(0)))fail(400,'invalid_input');
 return v.trim();
}
const cols=`f.id,f.channel,f.sender_name,f.province,f.category,f.title,f.stars,f.state,f.created_at,f.updated_at,f.revision,
 coalesce((SELECT o.org_name FROM identity.organization o WHERE o.org_id=f.agent_id),'ส่วนกลาง') AS destination`;
async function listing(c,a){
 const [where,args]=scope(a);
 const threads=(await c.query(`SELECT ${cols} ${a.mode==='hq'?`, CASE WHEN f.sender_type='organization_member' THEN 'organization:'||(SELECT org_id FROM identity.organization_member WHERE member_id=f.sender_id) ELSE f.sender_type||':'||f.sender_id END AS subject_key`:''} FROM provincial.feedback_thread f WHERE ${where} ORDER BY f.updated_at DESC`,args)).rows;
 const areas=(await targets(c,a)).map(({agent,...rest})=>rest);
 if(a.mode==='hq'){
  const groups=require('../lib/workosGroups');
  await groups.attach(c,threads);
  return {name:a.name,areas,threads,labels:groups.labels};
 }
 return {name:a.name,province:a.region_code,areas,threads};
}
async function append(c,a,id,revision,state,body){
 await c.query('INSERT INTO provincial.feedback_message(thread_id,revision,actor,actor_id,state,body) VALUES($1,$2,$3,$4,$5,$6)',[id,revision,a.mode,a.id,state,body]);
 return {id};
}
async function create(c,a,req){
 const b=req.body||{},consult=a.mode==='ceo';
 if(!Object.hasOwn(TH_PROVINCE_NAME,b.province)||!(consult?['suggestion','consult','meeting','issue','other']:categories).includes(b.category))fail(400,'invalid_input');
 const stars=b.stars??null;
 if(stars!==null&&(consult||!Number.isInteger(stars)||stars<1||stars>5))fail(400,'invalid_rating');
 if(b.category==='rating'&&!stars)fail(400,'invalid_rating');
 const title=checked(b.title,140),body=checked(b.body,3000);
 const choices=(await targets(c,a)).filter(x=>x.province===b.province);
 const area=choices.find(t=>t.id===b.target);
 if(!area&&(consult||choices.length||b.target!=='hq'))fail(409,'recipient_changed');
 const r=await c.query(`INSERT INTO provincial.feedback_thread(channel,sender_type,sender_id,sender_name,province,category,title,stars,territory_id,agent_id)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,[consult?'consult':'member',a.type,a.id,a.name,b.province,b.category,title,stars,area?.id,area?.agent]);
 return append(c,a,r.rows[0].id,1,'new',body);
}
async function thread(c,a,req){
 const [where,args]=scope(a),write=req.method==='POST',id=req.params.id;
 if(!UUID_RE.test(id))fail(404,'not_found');
 const r=(await c.query(`SELECT ${cols} FROM provincial.feedback_thread f WHERE ${where} AND f.id=$${args.length+1} ${write?'FOR UPDATE OF f':''}`,[...args,id])).rows[0];
 if(!r)fail(404,'not_found');
 if(!write)return {...r,messages:(await c.query('SELECT actor,body,created_at,state FROM provincial.feedback_message WHERE thread_id=$1 ORDER BY revision',[id])).rows};
 const b=req.body||{};
 if(b.revision!==r.revision)fail(409,'stale');
 const manager=a.mode==='hq'||(a.mode==='ceo'&&r.channel==='member');
 const state=manager?b.state:'new';
 if(!states.includes(state)||state==='new'&&manager)fail(400,'invalid_state');
 const body=checked(b.body,3000);
 await c.query('UPDATE provincial.feedback_thread SET revision=revision+1,state=$2,updated_at=clock_timestamp() WHERE id=$1',[id,state]);
 return append(c,a,id,r.revision+1,state,body);
}
function register(router,prefix,mode){
 const run=fn=>wrap(req=>{
  const cb=async c=>txn(c,async()=>fn(c,await context(c,req,mode),req));
  return mode==='hq'||req.subject.subjectType==='member'?withServiceRole(cb):withSessionContext(req.subject.subjectType,req.subject.subjectId,cb);
 });
 router.get(prefix+'/',run(listing));
 if(mode!=='hq')router.post(prefix+'/',run(create));
 router.get(prefix+'/:id',run(thread));
 router.post(prefix+'/:id',run(thread));
}
register(publicRouter,'/member','member');
register(publicRouter,'/ceo','ceo');
register(central,'','hq');
module.exports={publicRouter,central,setup};
