'use strict';
const {pool,withSessionContext,withServiceRole} = require('../db/pool');
const {requireAuth,requireOrganization} = require('../middleware/auth');
const router = require('express').Router();
const day = () => new Date(Date.now()+7*3600000).toISOString().slice(0,10);
async function setup(){
  const {rows}=await pool.query("SELECT to_regclass('procurement.receiving_point') AS points");
  if (!rows[0].points) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS procurement.fresh_cassava_quote (
      trade_date date NOT NULL, point_id uuid NOT NULL, org_id uuid NOT NULL,
      price25 numeric(8,2) CHECK(price25>0), price30 numeric(8,2) CHECK(price30>0),
      terms varchar(300) NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true,
      revision integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(trade_date,point_id), CHECK(price25 IS NOT NULL OR price30 IS NOT NULL)
    );
    GRANT SELECT, INSERT, UPDATE ON procurement.fresh_cassava_quote TO agrolink_app`);
}
const eligible = `FROM procurement.receiving_point p
  JOIN procurement.buyer_factory f ON f.point_id=p.point_id AND f.factory_type='processing_plant'
  JOIN identity.organization o ON o.org_id=p.org_id AND o.kyb_status='Verified'
  WHERE p.active AND EXISTS (SELECT 1 FROM identity.organization_role r
    WHERE r.org_id=p.org_id AND r.role_type='Buyer' AND r.status='Verified')`;
const fields='q.price25,q.price30,q.terms,q.updated_at,q.revision';
const wrap=fn=>async(req,res,next)=>{
  res.set('Cache-Control','no-store');
  try { await fn(req,res); } catch(err){next(err);}
};
const board=wrap(async(req,res)=>{
  const date=day();
  const result=await withServiceRole(c=>c.query(`SELECT t.org_name,t.name,t.province,${fields}
    FROM (SELECT p.org_id,p.point_id,o.org_name,p.name,p.province ${eligible}) t
    JOIN procurement.fresh_cassava_quote q USING(org_id,point_id)
    WHERE q.active AND q.trade_date=$1 ORDER BY t.province,q.updated_at DESC`,[date]));
  res.json({date,quotes:result.rows});
});
router.use(requireAuth,requireOrganization,(req,res,next)=>{
  if(req.actingStaff || req.resolvedStaff)return res.sendStatus(403);
  next();
});
router.get('/',wrap(async(req,res)=>{
  const org=req.subject.subjectId,date=day();
  const result=await withSessionContext('organization',org,c=>c.query(`
    SELECT t.point_id,t.name,t.province,q.active,${fields}
    FROM (SELECT p.org_id,p.point_id,p.name,p.province ${eligible} AND p.org_id=$1) t
    LEFT JOIN procurement.fresh_cassava_quote q ON q.org_id=t.org_id AND q.point_id=t.point_id AND q.trade_date=$2
    ORDER BY t.province,t.name`,[org,date]));
  res.json({date,points:result.rows});
}));
function valid(b){
  const price=x=>x===null || (typeof x==='number' && x>0 && /^\d{1,6}(\.\d{1,2})?$/.test(String(x)));
  return !!b && typeof b.point_id==='string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(b.point_id)
    && Number.isSafeInteger(b.revision) && b.revision>=0 &&
    (b.action==='withdraw' ? b.revision>0 : b.action==='publish' && price(b.price25) && price(b.price30)
      && (b.price25!==null || b.price30!==null) && typeof b.terms==='string' && b.terms.length<=300 && !b.terms.includes('\0'));
}
router.put('/',wrap(async(req,res)=>{
  const b=req.body,org=req.subject.subjectId,date=day();
  if(!valid(b))return res.status(400).json({error:'invalid_quote'});
  if(b.date!==date)return res.status(409).json({error:'day_changed'});
  const result=await withSessionContext('organization',org,c=>{
    const args=[org,b.point_id,date];
    if(b.action==='withdraw')return c.query(`UPDATE procurement.fresh_cassava_quote q
      SET active=false,revision=revision+1,updated_at=now()
      WHERE org_id=$1 AND point_id=$2 AND trade_date=$3 AND revision=$4 AND active
        AND EXISTS(SELECT 1 ${eligible} AND p.org_id=$1 AND p.point_id=$2)`,[...args,b.revision]);
    args.push(b.price25,b.price30,b.terms.trim());
    if(b.revision===0)return c.query(`INSERT INTO procurement.fresh_cassava_quote(org_id,point_id,trade_date,price25,price30,terms)
      SELECT p.org_id,p.point_id,$3,$4,$5,$6 ${eligible} AND p.org_id=$1 AND p.point_id=$2
      ON CONFLICT DO NOTHING`,args);
    return c.query(`UPDATE procurement.fresh_cassava_quote q
      SET price25=$4,price30=$5,terms=$6,active=true,revision=revision+1,updated_at=now()
      WHERE org_id=$1 AND point_id=$2 AND trade_date=$3 AND revision=$7
        AND EXISTS(SELECT 1 ${eligible} AND p.org_id=$1 AND p.point_id=$2)`,[...args,b.revision]);
  });
  if(!result.rowCount)return res.status(409).json({error:'refresh_point'});
  res.json({date,ok:true});
}));
module.exports={board,router,setup};
