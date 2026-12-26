'use strict';
const router=require('express').Router();
const {pool,withSessionContext}=require('../db/pool');
const {requireAuth,requirePlatform}=require('../middleware/auth');
const {keys,grade,pack}=require('../lib/nextgen77Course');
const {randomUUID}=require('node:crypto');
// One isolated course table. No changes to existing member records.
let init;
async function install(){
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(77001277)');
  if (!(await db.query("SELECT to_regclass('public.nextgen77_learning') AS t")).rows[0].t){
   await db.query(`CREATE TABLE public.nextgen77_learning(
    kind text NOT NULL, owner_id uuid NOT NULL, learner text NOT NULL,
    done int NOT NULL DEFAULT 0 CHECK(done BETWEEN 0 AND 12),
    attempts int NOT NULL DEFAULT 0, score int CHECK(score BETWEEN 0 AND 12),
    certificate uuid UNIQUE, issued timestamptz, updated timestamptz DEFAULT now(),
    PRIMARY KEY(kind,owner_id));
    ALTER TABLE public.nextgen77_learning ENABLE ROW LEVEL SECURITY;
    CREATE POLICY ng77_self ON public.nextgen77_learning TO agrolink_app
      USING(kind=current_setting('app.subject_type',true) AND owner_id::text=current_setting('app.subject_id',true));
    CREATE POLICY ng77_monitor ON public.nextgen77_learning FOR SELECT TO agrolink_app
      USING(current_setting('app.subject_type',true)='platform');
    REVOKE ALL ON public.nextgen77_learning FROM PUBLIC;
    GRANT SELECT,INSERT,UPDATE ON public.nextgen77_learning TO agrolink_app`);
  }
  await db.query('COMMIT');
 }catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
}
async function ready(){if(!init)init=install().catch(e=>{init=null;throw e});await init}
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next()});
router.get('/ready',async(req,res)=>{await ready();res.json({course:'NextGen77',lessons:keys.length})});
// ตรวจใบประกาศจาก QR: บอกเฉพาะชื่อผู้เรียน หลักสูตร และวันที่ออก · ไม่บอกข้อมูลติดต่อหรือผลคัดเลือก CEO
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
router.get('/verify/:id',async(req,res)=>{
 if(!UUID.test(req.params.id))return res.status(404).json({valid:false});
 await ready();
 const row=await withSessionContext('platform',null,async db=>(await db.query('SELECT learner,issued FROM public.nextgen77_learning WHERE certificate=$1',[req.params.id])).rows[0]);
 if(!row)return res.status(404).json({valid:false});
 res.json({valid:true,learner:row.learner,issued:row.issued,course:'AgroLink NextGen Thailand Partner Academy'});
});
router.use(requireAuth,(req,res,next)=>req.demoToken||req.apiCall?res.sendStatus(403):next());
router.get('/report',requirePlatform,async(req,res)=>{
 await ready();
 const page=Math.max(0,Math.min(100000,parseInt(req.query.page,10)||0));
 const result=await withSessionContext('platform',null,async db=>{
  const stats=(await db.query('SELECT count(*) AS total,count(*) FILTER(WHERE done=12) AS finished,count(certificate) AS passed FROM public.nextgen77_learning')).rows[0];
  const rows=(await db.query('SELECT learner,kind,done,attempts,score,certificate,updated FROM public.nextgen77_learning ORDER BY updated DESC,owner_id,kind LIMIT 50 OFFSET $1',[page*50])).rows;
  return {stats,rows};
 });
 res.json(result);
});
const sources={
 farmer:'SELECT full_name AS name FROM identity.farmer WHERE farmer_id=$1',
 organization:'SELECT org_name AS name FROM identity.organization WHERE org_id=$1',
 organization_member:"SELECT full_name AS name FROM identity.organization_member WHERE member_id=$1 AND status='Active'",
 government_officer:"SELECT full_name AS name FROM identity.government_officer WHERE officer_id=$1 AND status='Active'"
};
router.get('/certificate.pdf',async(req,res)=>{
 const {subjectType:k,subjectId:id}=req.subject;
 if(!Object.hasOwn(sources,k)||!id)return res.sendStatus(403);
 await ready();
 const row=await withSessionContext(k,id,async db=>(await db.query('SELECT learner,score,certificate,issued FROM public.nextgen77_learning WHERE kind=$1 AND owner_id=$2 AND certificate IS NOT NULL',[k,id])).rows[0]);
 if(!row)return res.status(404).json({error:'certificate_required'});
 const pdf=await require('../lib/nextgen77Certificate')(row);
 res.set({'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="nextgen-thailand-certificate.pdf"'});
 res.send(pdf);
});
const cols='learner,done,attempts,score,certificate,issued';
router.post('/study',async(req,res)=>{
 const {subjectType:k,subjectId:id}=req.subject;
 if(!Object.hasOwn(sources,k)||!id)return res.sendStatus(403);
 const {action,lesson,answer,answers}=req.body||{};
 if(!['open','quiz','exam'].includes(action))return res.sendStatus(400);
 await ready();
 const out=await withSessionContext(k,id,async db=>{
  const name=(await db.query(sources[k],[id])).rows[0]?.name;
  if(!name)return {status:403};
  const select=async()=> (await db.query('SELECT '+cols+' FROM public.nextgen77_learning WHERE kind=$1 AND owner_id=$2',[k,id])).rows[0];
  if(action==='open'){
   await db.query('INSERT INTO public.nextgen77_learning(kind,owner_id,learner) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[k,id,name]);
  }
  let state=await select();
  if(!state)return {status:409};
  let correct;
  if(action==='quiz'){
   if(!Number.isInteger(lesson)||lesson<0||lesson>=keys.length||lesson>state.done||
      !Number.isInteger(answer)||answer<0||answer>2)return {status:400};
   correct=answer===keys[lesson];
   if(correct&&lesson===state.done){
    await db.query('UPDATE public.nextgen77_learning SET done=done+1,updated=now() WHERE kind=$1 AND owner_id=$2 AND done=$3',[k,id,lesson]);
    state=await select();
   }
  }
  if(action==='exam'){
   const g=grade(answers,state.done);
   if(!g||state.certificate)return {status:409};
   await db.query('UPDATE public.nextgen77_learning SET score=$3,attempts=attempts+1,certificate=$4,issued=CASE WHEN $5 THEN now() END,updated=now() WHERE kind=$1 AND owner_id=$2 AND certificate IS NULL AND done=12',[k,id,g.score,g.pass?randomUUID():null,g.pass]);
   state=await select();
  }
  return {state,correct,...pack(state.done)};
 });
 if(out.status)return res.sendStatus(out.status);
 res.json(out);
});
router.use((err,req,res,next)=>{console.error('NextGen77 Academy',err.code||err.name);res.status(503).json({error:'academy_unavailable'})});
module.exports=router;
