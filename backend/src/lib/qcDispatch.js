const pp=require('./promptpay');
const config=()=>{
 const account=(process.env.QC_PROMPTPAY_ID||'').trim(),payee=(process.env.QC_PROMPTPAY_NAME||'').trim();
 return /^(0\d{9}|\d{13})$/.test(account)&&payee?{account,payee}:null;
};
const error=(error,status=409)=>{throw Object.assign(new Error(error),{status,body:{error}})};
async function fee(c,job,amount,consent){
 const recipient=config();
 if(!recipient)return;
 if(consent!==amount)error('confirm_price');
 await c.query('INSERT INTO provincial.qc_fee(job,amount,account,payee) VALUES($1,$2,$3,$4)',[job,amount,recipient.account,recipient.payee]);
}
async function mine(c,member){
 const result=await c.query(`SELECT f.* FROM provincial.qc_fee f JOIN provincial.qc_job j ON j.id=f.job WHERE j.requester=$1 AND j.completed IS NOT NULL`,[member]);
 return result.rows.map(({job,amount,account,payee,paid_at,note,reference})=>({
  job,amount,payee,paid_at,note,reference,mask:pp.mask(account),
  qr:!paid_at&&!reference&&config()?.account===account&&config()?.payee===payee?pp.svg(pp.payload(account,amount)):null
 }));
}
const cleanRef=s=>{
 const x=String(s||'').replace(/[ -]/g,'').toUpperCase();
 if(!/^[A-Z0-9]{6,80}$/.test(x))error('bank_ref',400);
 return x;
};
async function notify(c,member,b){
 const ref=cleanRef(b.ref);
 const r=await c.query(`UPDATE provincial.qc_fee f SET reference=$3,note=NULL FROM provincial.qc_job j
 WHERE j.id=$1 AND j.requester=$2 AND j.completed IS NOT NULL AND f.job=j.id AND f.paid_at IS NULL AND f.reference IS NULL`,[b.job,member,ref]);
 if(!r.rowCount)error('changed');
}
async function verify(c,actor,b){
 const f=(await c.query('SELECT * FROM provincial.qc_fee WHERE job=$1 FOR UPDATE',[b.job])).rows[0];
 if(!f||!f.reference||f.paid_at)error('changed');
 if(b.reject){
  if(typeof b.reason!=='string'||b.reason.trim().length<3)error('invalid',400);
  await c.query('UPDATE provincial.qc_fee SET reference=NULL,note=$2,verified_by=$3 WHERE job=$1',[b.job,b.reason.trim().slice(0,240),actor]);
  return;
 }
 if(!config()||b.received!==true||b.amount!==f.amount||cleanRef(b.ref)!==f.reference)error('bank_ref',400);
 await checkRef(c,f.reference,'qc');
 await c.query('UPDATE provincial.qc_fee SET paid_at=now(),verified_by=$2 WHERE job=$1',[b.job,actor]);
}
async function checkRef(c,ref,source){
 await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['payment:'+ref]);
 const checks=[
  ['qc','provincial.qc_fee','reference=$1 AND paid_at IS NOT NULL'],
  ['urgent','provincial.urgent_sale','bank_ref=$1'],
  ['commission','provincial.urgent_commission','settled_ref=$1']
 ];
 for(const [kind,table,condition] of checks){
  if(kind===source)continue;
  if(!(await c.query('SELECT to_regclass($1) AS available',[table])).rows[0].available)continue;
  if((await c.query(`SELECT 1 FROM ${table} WHERE ${condition}`,[ref])).rowCount)error('duplicate');
 }
}
const norm=s=>String(s).normalize('NFC').toLowerCase().replace(/\s+/g,'');
const words=s=>[...new Set(String(s||'').split(/[,，\n]/).map(norm).filter(t=>t.length>=2))].slice(0,60);
async function roster(c,aid,b){
 const markets=words(b.markets),skills=words(b.skills);
 if(!markets.length||!skills.length)error('keywords',400);
 await c.query(`INSERT INTO provincial.qc_roster(member,markets,skills,changed_by) VALUES($1,$2,$3,$4)
 ON CONFLICT(member) DO UPDATE SET markets=excluded.markets,skills=excluded.skills,changed_by=excluded.changed_by,ready_until=NULL`,[b.member,markets,skills,aid]);
}
async function ready(c,mid,on){
 const r=await c.query(`UPDATE provincial.qc_roster SET ready_until=CASE WHEN $2 THEN now()+interval '8 hours' ELSE NULL END WHERE member=$1`,[mid,on===true]);
 if(!r.rowCount)error('denied',403);
}
async function dispatch(c,job=null){
 await c.query("SELECT pg_advisory_xact_lock(hashtext('inspection-matching'))");
 const pool=(await c.query(`SELECT r.*, (SELECT max(created) FROM provincial.qc_job WHERE inspector=r.member) AS last_job
 FROM provincial.qc_roster r JOIN provincial.qc_inspector i USING(member) JOIN membership.v_member m ON m.member_id=r.member
 WHERE i.active AND m.status='active' AND NOT m.demo AND r.ready_until>now()
 AND NOT EXISTS(SELECT 1 FROM provincial.qc_job j WHERE j.inspector=r.member AND j.completed IS NULL)
 ORDER BY last_job NULLS FIRST,random()`)).rows;
 if(!pool.length)return;
 const pending=(await c.query(`SELECT j.*,b.items,b.loading_at,ARRAY(SELECT p.member FROM provincial.qc_pass p WHERE p.job=j.id) skips
 FROM provincial.qc_job j LEFT JOIN provincial.qc_bundle b ON b.job=j.id
 WHERE j.inspector IS NULL AND j.completed IS NULL AND (b.job IS NULL OR (b.decision='accepted' AND b.loading_at>now()))
 AND ($1::uuid IS NULL OR j.id=$1) ORDER BY j.created`,[job])).rows;
 for(const j of pending){
  const items=j.items?j.items.map(x=>norm(x.name)):[norm(j.item.split(' · ')[0])];
  const index=pool.findIndex(p=>p.member!==j.requester&&!j.skips.includes(p.member)&&
   (!j.loading_at||new Date(j.loading_at)<=new Date(p.ready_until))&&
   p.markets.some(m=>norm(j.place).includes(m))&&items.every(s=>p.skills.some(w=>s.includes(w))));
  if(index<0)continue;
  const [p]=pool.splice(index,1);
  await c.query('UPDATE provincial.qc_job SET inspector=$2,assigned_by=NULL WHERE id=$1 AND inspector IS NULL AND completed IS NULL',[j.id,p.member]);
  if(!pool.length)break;
 }
}
async function pass(c,j,mid){
 if(j.source!=='market'||j.completed||j.inspector!==mid)error('denied',403);
 await c.query('INSERT INTO provincial.qc_pass(job,member) VALUES($1,$2) ON CONFLICT DO NOTHING',[j.id,mid]);
 await c.query('UPDATE provincial.qc_job SET inspector=NULL,assigned_by=NULL WHERE id=$1',[j.id]);
 await dispatch(c,j.id);
}
module.exports={fee,config,mine,verify,checkRef,notify,roster,ready,dispatch,pass};