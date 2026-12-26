const express=require('express');
const {withSessionContext,withServiceRole}=require('../db/pool');
const {requireAuth,requirePlatform}=require('../middleware/auth');
const M=require('../lib/nationalMember');
const Q=require('../lib/qcDispatch');
const app=express.Router(),admin=express.Router();
const fail=(error='invalid',status=400)=>{throw Object.assign(new Error(error),{body:{error},status})};
const str=(x,max=600,min=1)=>{
 if(typeof x!=='string'||x.trim().length<min||x.trim().length>max)fail();
 return x.trim();
};
const uuid=x=>{if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x))fail();return x};
const star=x=>{if(!Number.isInteger(x)||x<1||x>5)fail();return x};
const rows=async(c,q,args=[])=>(await c.query(q,args)).rows;
const one=async(...args)=>(await rows(...args))[0];
async function tx(c,fn){
 await c.query('BEGIN');
 try{const r=await fn();await c.query('COMMIT');return r}
 catch(e){await c.query('ROLLBACK');throw e}
}
async function setup(pool){
 const c=await pool.connect();
 try{await tx(c,async()=>{
  await c.query("SET LOCAL lock_timeout='5s'");
  await c.query("SELECT pg_advisory_xact_lock(hashtext('provincial.qc_review'))");
  const r=await one(c,"SELECT to_regclass('provincial.qc_review') installed,to_regclass('procurement.inspection_request') rice");
  if(!r.installed&&r.rice)await c.query(require('fs').readFileSync(require('path').join(__dirname,'../../db/inspection_feedback.sql'),'utf8'));
  if(r.rice&&!(await one(c,"SELECT to_regclass('provincial.qc_bundle') ready")).ready)
   await c.query(require('fs').readFileSync(require('path').join(__dirname,'../../db/inspection_bundle.sql'),'utf8'));
  if(r.rice&&!(await one(c,"SELECT to_regclass('provincial.qc_roster') ready")).ready)
   await c.query(require('fs').readFileSync(require('path').join(__dirname,'../../db/qc_dispatch.sql'),'utf8'));
 })}finally{c.release()}
}
function route(fn,ops=false){
 return async(req,res,next)=>{
  res.set('Cache-Control','no-store');
  try{
   const {subjectType:type,subjectId:id,adminId}=req.subject;
   if(ops?!adminId:!['member','organization','farmer'].includes(type))fail('denied',403);
   const run=async c=>{
    const m=ops?null:await M.memberOf(c,{type,id});
    if(!ops&&(!m||m.demo||m.status!=='active'))fail('denied',403);
    const invoke=()=>fn(c,ops?adminId:m.member_id,req.body||{},req,res);
    return req.method==='POST'?tx(c,invoke):invoke();
   };
   const result=type==='member'?await withServiceRole(run):await withSessionContext(type,id,run);
   if(!res.headersSent)res.json(result||{ok:true});
  }catch(e){
   if(e.body&&e.status)return res.status(e.status).json(e.body);
   if(e.code==='23505')return res.status(409).json({error:'duplicate'});
   next(e);
  }
 };
}
const account=async(c,code)=>{
 const row=await one(c,"SELECT member_id FROM membership.v_member WHERE member_code=$1 AND status='active' AND NOT demo",[str(code,64)]);
 if(!row)fail('unknown_member');
 return row.member_id;
};
const jobs=`SELECT t.*,i.label,to_jsonb(b)-'quoted_by' AS bundle FROM provincial.qc_tasks t LEFT JOIN provincial.qc_bundle b ON b.job=t.id LEFT JOIN provincial.qc_inspector i ON i.member=t.inspector`;
async function task(c,key){
 const id=uuid(key);
 await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",[id]);
 const t=await one(c,jobs+' WHERE t.id=$1',[id]);
 if(!t)fail('no_job',404);
 return t;
}
const reviewCols=`r.id,r.job,r.service,r.accuracy,r.comment,r.followup,r.transit,r.state,r.reply,r.appeal,r.decision,r.updated,
 ARRAY(SELECT stage FROM provincial.qc_media f WHERE f.review=r.id) media`;
const audit=(c,r,who,event,note=null)=>c.query('INSERT INTO provincial.qc_history(review,actor,event,note) VALUES($1,$2,$3,$4)',[r,who,event,note]);
function profile(list){
 let points=0,weight=0,accuracy=0,receipts=0;
 for(const r of list){
  if(r.service){points+=r.service.fair*25+r.service.detail*15+r.service.time*10+r.service.communication*10;weight+=60}
  if(r.accuracy!=null){points+=r.accuracy*40;weight+=40;receipts++;accuracy+=r.accuracy}
 }
 const count=new Set(list.map(x=>x.job)).size;
 const avg=weight?Math.round(100*points/weight)/100:null;
 const rated=count>=10&&receipts>=3;
 const level=!rated?'กำลังสะสมผลประเมิน':avg>=4.8?'ดีเด่น':avg>=4.5?'ดีมาก':avg>=4?'ผ่านมาตรฐาน':avg>=3.5?'ควรอบรมเพิ่มเติม':'ควรตรวจสอบผลงาน';
 return {count,avg,receipts,accuracy:receipts?Math.round(accuracy*100/receipts)/100:null,level,rated};
}
async function profiles(c){
 const people=await rows(c,`SELECT i.member,i.label,i.specialty,i.active FROM provincial.qc_inspector i
 JOIN membership.v_member m ON m.member_id=i.member WHERE m.status='active' AND NOT m.demo`);
 const all=await rows(c,`SELECT r.job,r.service,r.accuracy,t.inspector FROM provincial.qc_review r JOIN provincial.qc_tasks t ON t.id=r.job WHERE r.state='approved'`);
 return people.map(i=>({...i,...profile(all.filter(r=>r.inspector===i.member))})).sort((a,b)=>(b.rated?b.avg:4)-(a.rated?a.avg:4));
}
app.get('/profiles',async(req,res,next)=>{
 try{
  const list=await withServiceRole(profiles);
  res.set('Cache-Control','no-store').json(list.filter(i=>i.active).map(({member,...p})=>p));
 }catch(e){next(e)}
});
app.get('/pricing',(req,res)=>res.set('Cache-Control','no-store').json({enabled:!!Q.config()}));
app.use(requireAuth);
admin.use(requireAuth,requirePlatform);
app.get('/me',route(async(c,mid)=>{
 const tasks=await rows(c,`SELECT t.id,t.item,t.place,t.role,t.source,t.report,t.result,t.completed,i.label,to_jsonb(b)-'quoted_by' AS bundle,
 t.requester=$1 AS requester,t.inspector IS NOT DISTINCT FROM $1 AS worker,d.buyer IS NOT NULL AS received
 FROM provincial.qc_tasks t LEFT JOIN provincial.qc_bundle b ON b.job=t.id LEFT JOIN provincial.qc_inspector i ON i.member=t.inspector
 LEFT JOIN provincial.qc_receipt d ON d.job=t.id AND d.buyer=$1
 WHERE t.requester=$1 OR t.inspector=$1 OR d.buyer IS NOT NULL ORDER BY t.created DESC`,[mid]);
 const reviews=await rows(c,`SELECT ${reviewCols},r.reviewer=$1 AS mine FROM provincial.qc_review r
 JOIN provincial.qc_tasks t ON t.id=r.job WHERE r.reviewer=$1 OR t.inspector=$1 ORDER BY r.updated DESC`,[mid]);
 const own=await rows(c,`SELECT r.job,r.service,r.accuracy FROM provincial.qc_review r JOIN provincial.qc_tasks t ON t.id=r.job WHERE t.inspector=$1 AND r.state='approved'`,[mid]);
 return {tasks,reviews,profile:profile(own),fees:await Q.mine(c,mid),
 roster:await one(c,'SELECT markets,skills,ready_until FROM provincial.qc_roster WHERE member=$1',[mid])};
}));
app.post('/availability',route(async(c,mid,b)=>{
 await Q.ready(c,mid,b.on);
 if(b.on===true)await Q.dispatch(c);
}));
app.post('/pass',route(async(c,mid,b)=>Q.pass(c,await task(c,b.job),mid)));
app.post('/notify',route(async(c,mid,b)=>Q.notify(c,mid,{...b,job:uuid(b.job)})));
admin.get('/fees',route(async c=>rows(c,`SELECT j.id,j.item,f.amount,f.payee,f.reference,f.paid_at,f.note
 FROM provincial.qc_job j JOIN provincial.qc_fee f ON j.id=f.job WHERE j.completed IS NOT NULL ORDER BY f.paid_at NULLS FIRST,j.completed DESC`),true));
admin.post('/fees',route(async(c,aid,b)=>Q.verify(c,aid,{...b,job:uuid(b.job)}),true));
admin.post('/roster',route(async(c,aid,b)=>Q.roster(c,aid,{...b,member:uuid(b.member)}),true));
app.post('/bundle',route(async(c,mid,b)=>{
 if(!Array.isArray(b.items)||b.items.length<2||b.items.length>100)fail('items');
 const items=b.items.map(x=>({name:str(x?.name,90),quantity:str(x?.quantity,60),shop:str(x?.shop,100),criteria:str(x?.criteria,240)}));
 const at=Date.parse(b.loading);
 if(!Number.isFinite(at)||at<=Date.now())fail('loading');
 const j=await one(c,`INSERT INTO provincial.qc_job(requester,role,item,place) VALUES($1,'buyer',$2,$3) RETURNING id`,
 [mid,'ตรวจรวมก่อนขึ้นรถ · '+items.length+' รายการ · '+items[0].name,str(b.place,180)]);
 await c.query('INSERT INTO provincial.qc_bundle(job,items,loading_at) VALUES($1,$2,$3)',[j.id,JSON.stringify(items),new Date(at)]);
}));
admin.post('/quote',route(async(c,aid,b)=>{
 const j=await task(c,b.job);
 if(!j.bundle||j.inspector||j.bundle.decision||j.bundle.quote||![200,300].includes(b.quote))fail('quote',409);
 if(Date.parse(j.bundle.loading_at)<=Date.now())fail('loading');
 await c.query('UPDATE provincial.qc_bundle SET quote=$2,quoted_by=$3 WHERE job=$1',[j.id,b.quote,aid]);
},true));
app.post('/accept',route(async(c,mid,b)=>{
 const j=await task(c,b.job);
 if(!j.bundle||j.requester!==mid||j.bundle.decision||!j.bundle.quote||b.quote!==j.bundle.quote||!['accepted','declined'].includes(b.choice))fail('quote',409);
 if(b.choice==='accepted'&&Date.parse(j.bundle.loading_at)<=Date.now())fail('loading');
 await c.query('UPDATE provincial.qc_bundle SET decision=$2,decided_at=now() WHERE job=$1',[j.id,b.choice]);
 if(b.choice==='accepted'){
  await Q.fee(c,j.id,j.bundle.quote,b.consent);
  await Q.dispatch(c,j.id);
 }
}));
app.post('/request',route(async(c,mid,b)=>{
 if(!['buyer','seller','stall'].includes(b.role))fail();
 const j=await one(c,'INSERT INTO provincial.qc_job(requester,role,item,place) VALUES($1,$2,$3,$4) RETURNING id',[mid,b.role,str(b.item,160),str(b.place,180)]);
 await Q.fee(c,j.id,100,b.consent);
 await Q.dispatch(c,j.id);
}));
app.post('/report',route(async(c,mid,b)=>{
 const j=await task(c,b.job);
 if(j.bundle){
  if(j.bundle.decision!=='accepted'||j.inspector!==mid||j.completed)fail('denied',403);
  if(!Array.isArray(b.findings)||b.findings.length!==j.bundle.items.length)fail('incomplete');
  const findings=b.findings.map((f,i)=>{
   if(f?.index!==i||!['pass','note','fail'].includes(f?.result))fail('incomplete');
   return {index:i,result:f.result,note:str(f.note,400,2)};
  });
  b.result=findings.some(x=>x.result==='fail')?'fail':findings.some(x=>x.result==='note')?'note':'pass';
  const counts=['pass','note','fail'].map(k=>findings.filter(x=>x.result===k).length);
  b.report='ผ่าน '+counts[0]+' · มีข้อสังเกต '+counts[1]+' · ไม่ผ่าน '+counts[2]+' รายการ';
  await c.query('UPDATE provincial.qc_bundle SET findings=$2 WHERE job=$1',[j.id,JSON.stringify(findings)]);
 }
 if(j.source!=='market'||j.inspector!==mid||j.completed||!['pass','note','fail'].includes(b.result))fail('denied',403);
 if(!await one(c,'SELECT 1 FROM provincial.qc_inspector WHERE member=$1 AND active',[mid]))fail('denied',403);
 await c.query('UPDATE provincial.qc_job SET report=$2,result=$3,completed=now() WHERE id=$1',[j.id,str(b.report,1800,10),b.result]);
 await Q.dispatch(c);
}));
async function media(c,id,stage,f){
 if(!f)return;
 const bytes=Buffer.from(str(f.data,4300000),'base64');
 const mime=bytes.length<50?null:bytes.readUIntBE(0,3)===0xffd8ff?'image/jpeg':bytes.toString('ascii',4,8)==='ftyp'?'video/mp4':null;
 if(!mime||mime!==f.mime||bytes.length>3200000)fail('file');
 await c.query('INSERT INTO provincial.qc_media(review,stage,mime,content) VALUES($1,$2,$3,$4)',[id,stage,mime,bytes]);
}
app.post('/review',route(async(c,mid,b)=>{
 const t=await task(c,b.job),receipt=b.stage==='receipt';
 if(!t.completed||!t.inspector||t.inspector===mid||!['service','receipt'].includes(b.stage))fail('denied',403);
 if(receipt?!await one(c,'SELECT buyer FROM provincial.qc_receipt WHERE job=$1 AND buyer=$2',[t.id,mid]):t.requester!==mid)fail('denied',403);
 const prev=await one(c,'SELECT * FROM provincial.qc_review WHERE job=$1 AND reviewer=$2 FOR UPDATE',[t.id,mid]);
 if(prev&&(receipt?prev.accuracy:prev.service))fail('duplicate',409);
 if(prev&&['disputed','excluded'].includes(prev.state))fail('under_review',409);
 const service=receipt?prev?.service:{fair:star(b.fair),detail:star(b.detail),time:star(b.time),communication:star(b.communication)};
 const accuracy=receipt?star(b.accuracy):prev?.accuracy;
 const note=str(b.comment||'',800,0);
 const flags=new Set(prev?.flags||[]);
 if(receipt&&b.transit===true)flags.add('transport');
 if([accuracy,...Object.values(service||{})].some(v=>v<=2))flags.add('low');
 if(t.role!=='buyer'&&['fail','failed','reject'].includes(String(t.result).toLowerCase()))flags.add('conflict');
 if(await one(c,`SELECT 1 FROM provincial.qc_review r JOIN provincial.qc_tasks t ON t.id=r.job
 WHERE r.reviewer=$1 AND t.inspector=$2 AND r.job<>$3 AND r.created>now()-interval '7 days' GROUP BY r.reviewer HAVING count(*)>=2`,[mid,t.inspector,t.id]))flags.add('repeat');
 const row=await one(c,`INSERT INTO provincial.qc_review(job,reviewer,service,accuracy,comment,followup,transit,flags)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)
 ON CONFLICT(job,reviewer) DO UPDATE SET service=excluded.service,accuracy=excluded.accuracy,comment=excluded.comment,
 followup=excluded.followup,transit=excluded.transit,flags=excluded.flags,state='pending',decision=NULL,updated=now() RETURNING id`,
 [t.id,mid,service||null,accuracy||null,receipt?prev?.comment:note,receipt?note:prev?.followup,receipt?b.transit===true:!!prev?.transit,[...flags]]);
 await media(c,row.id,b.stage,b.file);
 await audit(c,row.id,mid,b.stage);
}));
app.post('/response',route(async(c,mid,b)=>{
 const r=await one(c,`SELECT r.* FROM provincial.qc_review r JOIN provincial.qc_tasks t ON t.id=r.job
 WHERE r.id=$1 AND t.inspector=$2 FOR UPDATE OF r`,[uuid(b.id),mid]);
 if(!r)fail('denied',403);
 const note=str(b.note,800,3);
 if(b.appeal===true&&!r.appeal&&r.state!=='excluded'){
  await c.query("UPDATE provincial.qc_review SET appeal=$2,state='disputed',updated=now() WHERE id=$1",[r.id,note]);
  await media(c,r.id,'appeal',b.file);
 }else if(!b.appeal&&!r.reply)await c.query('UPDATE provincial.qc_review SET reply=$2,updated=now() WHERE id=$1',[r.id,note]);
 else fail('duplicate',409);
 await audit(c,r.id,mid,b.appeal?'appeal':'reply',note);
}));
admin.get('/',route(async c=>({
 jobs:await rows(c,jobs+' ORDER BY t.created DESC'),
 people:await profiles(c),
 roster:await rows(c,'SELECT * FROM provincial.qc_roster'),
 reviews:await rows(c,`SELECT ${reviewCols},r.flags,t.item,t.result,t.report,i.label,
 (SELECT json_agg(json_build_object('event',event,'at',at,'note',note) ORDER BY at) FROM provincial.qc_history h WHERE h.review=r.id) history
 FROM provincial.qc_review r JOIN provincial.qc_tasks t ON t.id=r.job LEFT JOIN provincial.qc_inspector i ON i.member=t.inspector
 ORDER BY (r.state IN ('pending','disputed')) DESC,r.updated DESC`)
}),true));
admin.post('/inspector',route(async(c,aid,b)=>{
 const mid=await account(c,b.code);
 await c.query(`INSERT INTO provincial.qc_inspector(member,label,specialty,approved_by) VALUES($1,$2,$3,$4)
 ON CONFLICT(member) DO UPDATE SET label=excluded.label,specialty=excluded.specialty,approved_by=excluded.approved_by,active=true`,
 [mid,str(b.label,90),str(b.specialty,150),aid]);
},true));
admin.post('/assign',route(async(c,aid,b)=>{
 const j=await task(c,b.job),person=uuid(b.inspector);
 if(j.bundle&&(j.bundle.decision!=='accepted'||Date.parse(j.bundle.loading_at)<=Date.now()))fail('quote',409);
 if(j.source!=='market'||j.inspector||j.requester===person||!await one(c,'SELECT 1 FROM provincial.qc_inspector WHERE member=$1 AND active',[person]))fail('assignment',409);
 await c.query("SELECT pg_advisory_xact_lock(hashtext('inspection-matching'))");
 if(await one(c,'SELECT 1 FROM provincial.qc_pass WHERE job=$1 AND member=$2',[j.id,person]))fail('assignment',409);
 const updated=await c.query('UPDATE provincial.qc_job SET inspector=$2,assigned_by=$3 WHERE id=$1 AND inspector IS NULL',[j.id,person,aid]);
 if(!updated.rowCount)fail('assignment',409);
},true));
admin.post('/receipt',route(async(c,aid,b)=>{
 const j=await task(c,b.job),mid=await account(c,b.code);
 if(!j.completed||j.inspector===mid||(j.requester===mid&&j.role!=='buyer'))fail('denied',403);
 await c.query('INSERT INTO provincial.qc_receipt(job,buyer,verified_by,proof_ref) VALUES($1,$2,$3,$4)',[j.id,mid,aid,str(b.ref,120,4)]);
},true));
admin.post('/decision',route(async(c,aid,b)=>{
 const note=str(b.note,600,3);
 if(!Number.isFinite(Date.parse(b.updated))||!['approved','excluded'].includes(b.state))fail();
 const r=await one(c,`UPDATE provincial.qc_review SET state=$2,decision=$3,updated=now()
 WHERE id=$1 AND state IN ('pending','disputed') AND date_trunc('milliseconds',updated)=$4::timestamptz RETURNING id`,[uuid(b.id),b.state,note,new Date(b.updated).toISOString()]);
 if(!r)fail('changed',409);
 await audit(c,r.id,aid,b.state,note);
},true));
admin.get('/file/:id/:stage',route(async(c,aid,b,req,res)=>{
 const r=await one(c,'SELECT mime,content FROM provincial.qc_media WHERE review=$1 AND stage=$2',[uuid(req.params.id),req.params.stage]);
 if(!r)fail('missing',404);
 res.set({'Content-Type':r.mime,'Content-Security-Policy':"default-src 'none'; sandbox",'X-Content-Type-Options':'nosniff'}).send(r.content);
},true));
module.exports={app,admin,setup,profile};
