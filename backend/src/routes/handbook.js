'use strict';
// Only editorial changes live here. Base lessons come from the portals.
const { pool } = require('../db/pool');
const fail = (status,error) => { throw Object.assign(new Error(error),{status,body:{error}}); };
let initialized;
async function ready(){
  if(!initialized) initialized = pool.query(`CREATE TABLE IF NOT EXISTS public.member_handbook_edits (
    lesson varchar(96) PRIMARY KEY, revision integer NOT NULL DEFAULT 0,
    draft jsonb, published jsonb, changed_by text, published_at timestamptz
  )`).catch(e=>{initialized=null;throw e;});
  await initialized;
}
async function read(admin){
  await ready();
  const result=await pool.query(admin ?
    'SELECT lesson,revision,draft,published,published_at FROM public.member_handbook_edits' :
    'SELECT lesson,published,published_at FROM public.member_handbook_edits WHERE published IS NOT NULL');
  return result.rows;
}
async function save(req){
  const {lesson,revision,action,title,body,group}=req.body||{};
  const valid=(v,n)=>typeof v==='string' && v.trim() && v.length<=n;
  if(!valid(lesson,96)||!/^([a-z0-9]+-)+[a-z0-9]+$/.test(lesson)||!Number.isSafeInteger(revision)||revision<0||
     !['draft','publish','reset'].includes(action)) fail(400,'invalid_edit');
  const reset=action==="reset";
  if(!reset && (!valid(title,160)||!valid(body,6000)||!valid(group,100))) fail(400,'invalid_lesson');
  const data=reset?null:JSON.stringify({title:title.trim(),body:body.trim(),group:group.trim()});
  await ready();
  const c=await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('INSERT INTO public.member_handbook_edits (lesson) VALUES ($1) ON CONFLICT DO NOTHING',[lesson]);
    const result=await c.query(`UPDATE public.member_handbook_edits SET revision=revision+1,
      draft=CASE WHEN $3='draft' THEN $4::jsonb ELSE NULL END,
      published=CASE WHEN $3='draft' THEN published ELSE $4::jsonb END,
      published_at=CASE WHEN $3='draft' THEN published_at WHEN $3='publish' THEN now() ELSE NULL END,
      changed_by=$5 WHERE lesson=$1 AND revision=$2
      RETURNING lesson,revision,draft,published,published_at`,[lesson,revision,action,data,String(req.subject.subjectId)]);
    if(!result.rowCount) fail(409,'edit_conflict');
    await c.query('COMMIT');
    return result.rows[0];
  } catch(e){await c.query('ROLLBACK');throw e;} finally {c.release();}
}
module.exports={read,save};
