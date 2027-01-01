// District networks curate existing shops and independent drivers. No extra inventory or dispatch privileges.
const express=require('express');
const {withServiceRole,withSessionContext,logAccess}=require('../db/pool');
const {requireAuth,requireOrganizationOrStaff}=require('../middleware/auth');
const {wrap,txn,fail,UUID_RE}=require('../lib/logisticsCommon');
const AC=require('../lib/provincialAccess');
const Areas=require('../lib/pickupAreas');
const M=require('../lib/marketCore');
const PF=require('../lib/productProof');
const DF=require('../lib/districtFee');
const AK=require('../lib/districtAsk');
const HB=require('../lib/healthyBasket');
const router=express.Router();
async function setup(pool){
  const c=await pool.connect();
  try{
    await txn(c,async()=>{
      await c.query("SET LOCAL lock_timeout='5s'");
      await c.query("SELECT pg_advisory_xact_lock(hashtext('provincial.district_market'))");
      await c.query(require('fs').readFileSync(require('path').join(__dirname,'../../db/district_market.sql'),'utf8'));
    });
  }finally{c.release()}
}
function area(d,iso){
  if(typeof d!=='string'||!Areas.valid(iso||d.slice(0,5),d))fail(400,'invalid_district');
  return d;
}
function uuid(id){
  if(typeof id!=='string'||!UUID_RE.test(id))fail(400,'invalid_id');
  return id;
}
const network=`provincial.district_market n
 JOIN provincial.territory t ON t.territory_id=n.territory_id AND t.agent_org_id=n.owner_id AND t.status IN ('pilot','active')
 JOIN registry.province z ON z.province_code=t.province_code AND z.iso_code=left(n.district,5)
 JOIN identity.organization ce ON ce.org_id=n.owner_id AND ce.kyb_status='Verified'
 JOIN identity.organization_role cr ON cr.org_id=ce.org_id AND cr.role_type='ProvincialAgent' AND cr.status='Verified'`;
const shops=`market.branch b JOIN provincial.wholesale_stall s USING(branch_id)
 JOIN identity.organization o ON o.org_id=b.org_id AND o.kyb_status='Verified'
 JOIN identity.organization_role vr ON vr.org_id=o.org_id AND vr.role_type='InputSupplier' AND vr.status='Verified'`;
const shopOk=`b.status='active' AND b.kind='shop' AND s.listed AND s.trade_mode IN ('ค้าปลีก','ค้าส่งและค้าปลีก') AND b.province_code=left(s.district_code,5)`;
const drivers=`logistics.join_application a JOIN logistics.carrier_vehicle v ON v.org_id=a.org_id AND v.carrier_vehicle_id=a.vehicle_id AND v.status='active'
 JOIN identity.organization o ON o.org_id=a.org_id AND o.kyb_status='Verified'
 JOIN identity.organization_role vr ON vr.org_id=o.org_id AND vr.role_type='Logistics' AND vr.status='Verified'`;
const driverOk=`a.person_type='individual' AND a.status='approved'`;
const TODAY=`(now() AT TIME ZONE 'Asia/Bangkok')::date`;
// f = { healthy, std[], max, slots, sort } เงื่อนไขเพิ่มจากตัวกรองของผู้ซื้อ (ค่าที่ตรวจแล้วเท่านั้น)
const catalog=(f)=>`SELECT DISTINCT b.branch_id,b.name AS branch,s.market_name,s.stall_no,p.product_id,p.name,p.unit,p.photo_url,k.name_th AS category,
  p.category_code,pb.min_qty::float8 AS minimum,price.unit_price::float8 AS price,market.available(p.product_id,b.branch_id)::float8 AS available,to_char(b.cutoff_time,'HH24:MI') AS cutoff,
  EXISTS(SELECT 1 FROM market.slot z WHERE z.branch_id=b.branch_id AND z.active) AS slots,
  (SELECT to_char(min(l.expires_on),'YYYY-MM-DD') FROM market.lot l WHERE l.product_id=p.product_id AND l.branch_id=b.branch_id AND l.status='ok' AND l.on_hand>l.reserved AND l.expires_on>=${TODAY} AND ${M.ON_SALE('l')}) AS expires_on
 FROM ${shops}
 JOIN market.product_branch pb ON pb.branch_id=b.branch_id JOIN market.product p ON p.product_id=pb.product_id AND p.org_id=b.org_id
 JOIN market.category k ON k.category_code=p.category_code
 JOIN LATERAL (SELECT pt.unit_price FROM market.price_set ps JOIN market.price_tier pt USING(price_set_id)
   WHERE ps.product_id=p.product_id AND (ps.branch_id=b.branch_id OR ps.branch_id IS NULL) AND ps.status='active'
    AND ps.audience='general' AND ps.valid @> now() AND pt.min_qty<=pb.min_qty
   ORDER BY (ps.branch_id IS NULL),pt.unit_price,pt.min_qty DESC LIMIT 1) price ON true
 WHERE ${shopOk} AND s.district_code=$1 AND k.group_code='fresh'
 AND EXISTS(SELECT 1 FROM ${network} JOIN provincial.district_participant x ON x.market_id=n.id
   WHERE n.state='live' AND n.district=$1 AND x.kind='shop' AND x.state='approved' AND x.resource=b.branch_id AND x.org_id=b.org_id)
 AND cardinality(${M.BLOCK_SQL})=0 AND market.available(p.product_id,b.branch_id)>=pb.min_qty
 AND ($2='' OR strpos(lower(concat_ws(' ',p.name,b.name,s.market_name)),lower($2))>0)
 AND ($3='' OR p.category_code=$3)
 ${f.healthy?`AND ${PF.HEALTHY('p','b.branch_id')}`:''} ${f.std.map(k=>`AND ${PF.FILTER('p','b.branch_id',k)}`).join(' ')}
 ${f.max?`AND price.unit_price<=${Number(f.max)}`:''} ${f.slots?'AND EXISTS(SELECT 1 FROM market.slot z WHERE z.branch_id=b.branch_id AND z.active)':''}
 ORDER BY ${f.sort==='price'?'price,':''}p.name,b.name,b.branch_id,p.product_id LIMIT ${f.all?400:25} OFFSET $4`;
router.use((req,res,next)=>{res.set('Cache-Control','no-store');next()});
router.get('/',wrap(req=>withServiceRole(async c=>{
  const d=area(req.query.district);
  const q=String(req.query.q||'').trim().slice(0,80);
  const category=String(req.query.category||'').slice(0,60);
  const offset=Math.max(0,Math.min(100000,parseInt(req.query.offset,10)||0));
  const markets=(await c.query(`SELECT n.id,n.state,ce.org_name AS name FROM ${network}
    WHERE n.district=$1 AND n.state<>'paused' ORDER BY ce.org_name`,[d])).rows;
  // สินค้าเพื่อสุขภาพและของดีประจำถิ่น: เปิดทีละอำเภอโดยส่วนกลาง ยังไม่เปิด = ไม่รับตัวกรองและไม่แสดงตรา
  const healthy=await PF.areaOpen(c,d),on=v=>String(v||'')==='1';
  const std=healthy?[...new Set(String(req.query.std||'').split(',').filter(Boolean))].slice(0,5):[];
  if(std.some(k=>!PF.FILTERS.some(([x])=>x===k)))fail(400,'invalid_input',{field:'std'});
  const max=String(req.query.max||'').trim();
  if(max&&!(/^\d{1,7}(\.\d{1,2})?$/.test(max)&&Number(max)>0))fail(400,'invalid_input',{field:'max'});
  const f={healthy:healthy&&on(req.query.healthy),std,max,slots:on(req.query.slots),sort:req.query.sort==='price'?'price':''};
  const rows=markets.some(m=>m.state==='live')?(await c.query(catalog(f),[d,q,category,offset])).rows:[];
  const tags=healthy?await PF.shown(c,rows):new Map();
  const items=rows.map(r=>({...r,...(tags.get(r.product_id+'|'+r.branch_id)||{proofs:[],origin:null,warn:[]})}));
  const delivery=(await c.query(`SELECT r.wheel_class FROM logistics.hire_rule r,logistics.on_demand_setting g
    WHERE g.id AND g.booking_open AND r.open AND r.wheel_class IN ('car','motorcycle')
    AND EXISTS(SELECT 1 FROM logistics.on_demand_province WHERE province_code=$1 AND enabled)`,[d.slice(0,5)])).rows.map(x=>x.wheel_class);
  return {markets,delivery,items:items.slice(0,24),more:items.length>24,healthy:healthy?{filters:PF.FILTERS,on:f.healthy}:null,rates:await DF.both(c,d)};
})));
// บอกสิ่งที่อยากซื้อเป็นประโยค (lib/districtAsk.js) ตอบสินค้าจริงของอำเภอนั้น ไม่สั่งซื้อและไม่เก็บข้อความ
// POST /ask { district, text, healthy?, lat?, lng? } ทุกคนใช้ได้ แยกด้วยกติกา · POST /ask/ai สมาชิกที่ล็อกอิน ใช้ AI ตามงบของผู้ช่วยผู้ซื้อ ไม่พร้อม = ใช้กติกา
const goods=async(c,d,healthy,only=false)=>{ // ของที่ขายอยู่ทั้งหมดของอำเภอ พร้อมตราที่ตรวจแล้ว
  const rows=(await c.query(catalog({healthy:only,std:[],max:'',slots:false,sort:'',all:true}),[d,'','',0])).rows;
  const tags=healthy?await PF.shown(c,rows):new Map();
  return rows.map(r=>({...r,...(tags.get(r.product_id+'|'+r.branch_id)||{proofs:[],origin:null})}));
};
// GET /sets?district= ชุดตะกร้าที่ CEO จังหวัดจัดไว้ (lib/healthyBasket.js) เฉพาะอำเภอที่เปิดสินค้าเพื่อสุขภาพ
router.get('/sets',wrap(req=>withServiceRole(async c=>{
  const d=area(req.query.district);
  if(!await HB.ready(c)||!await PF.areaOpen(c,d)||!(await c.query(`SELECT 1 FROM ${network} WHERE n.district=$1 AND n.state='live' LIMIT 1`,[d])).rowCount)return {sets:[]};
  return {sets:await HB.sets(c,d,await goods(c,d,true))};
})));
const answer=(d,b,need)=>withServiceRole(async c=>{
  const live=(await c.query(`SELECT 1 FROM ${network} WHERE n.district=$1 AND n.state='live' LIMIT 1`,[d])).rowCount>0;
  if(!live)fail(409,'market_closed');
  const healthy=await PF.areaOpen(c,d);
  const rows=await goods(c,d,healthy,healthy&&b.healthy===true);
  return {...await AK.match(c,need,rows,{point:AK.readPoint(b)}),healthy};
});
router.post('/ask',wrap(async req=>{const b=req.body||{},d=area(b.district);return answer(d,b,AK.read(AK.readText(b)))}));
router.post('/ask/ai',requireAuth,wrap(async req=>{
  const b=req.body||{},d=area(b.district),raw=AK.readText(b);
  const who=req.subject.subjectType;
  const need=!req.demoToken&&!req.actingStaff&&['farmer','organization'].includes(who)?await AK.readAI(fn=>require('./marketBuyer').db(req,fn,true),raw):AK.read(raw);
  return answer(d,b,need);
}));
router.use(requireAuth,(req,res,next)=>{
  if(req.demoToken||req.apiCall||req.actingStaff)return res.status(403).json({error:'owner_only'});
  return next();
});
const own=fn=>wrap(req=>{
  const {subjectId:id,subjectType:type}=req.subject;
  if(type!=='organization'||!id)fail(403,'owner_only');
  return withSessionContext(type,id,c=>txn(c,()=>fn(c,id,req)));
});
async function assets(c,id,d,kind){
  if(kind==='shop')return (await c.query(`SELECT b.branch_id AS id,b.name FROM ${shops} WHERE ${shopOk} AND b.org_id=$1 AND s.district_code=$2`,[id,d])).rows;
  if(kind==='driver')return (await c.query(`SELECT v.carrier_vehicle_id AS id,v.license_plate AS name FROM ${drivers}
    WHERE ${driverOk} AND a.org_id=$1 AND (o.region_code=left($2,5) OR EXISTS(SELECT 1 FROM logistics.driver_presence dp
     WHERE dp.org_id=a.org_id AND dp.carrier_vehicle_id=v.carrier_vehicle_id AND $2=ANY(dp.pickup_districts)))`,[id,d])).rows;
  fail(400,'invalid_role');
}
router.get('/mine',own(async(c,id,req)=>{
  const d=area(req.query.district),kind=req.query.kind;
  const options=await assets(c,id,d,kind);
  const entries=(await c.query(`SELECT x.id,x.resource,x.state,x.market_id,ce.org_name AS name FROM ${network}
    JOIN provincial.district_participant x ON x.market_id=n.id WHERE x.org_id=$1 AND x.kind=$2 AND n.district=$3`,[id,kind,d])).rows;
  return {options,entries};
}));
router.post('/join',own(async(c,id,req)=>{
  const {market,resource,kind,consent}=req.body||{};
  if(consent!==true)fail(400,'consent_required');
  const n=(await c.query(`SELECT n.district FROM ${network} WHERE n.id=$1 AND n.state<>'paused' FOR SHARE OF n,t`,[uuid(market)])).rows[0];
  if(!n||!(await assets(c,id,n.district,kind)).some(a=>a.id===resource))fail(403,'not_eligible');
  const result=await c.query(`INSERT INTO provincial.district_participant AS x(market_id,org_id,kind,resource,state) VALUES($1,$2,$3,$4,'pending')
    ON CONFLICT(market_id,org_id,kind,resource) DO UPDATE SET state='pending',updated_at=now() WHERE x.state IN ('withdrawn','declined') RETURNING id`,[market,id,kind,resource]);
  if(!result.rowCount)fail(409,'already_joined');
  await logAccess(c,'write','provincial.district_participant',result.rows[0].id);
  return {ok:true};
}));
router.post('/leave',own(async(c,id,req)=>{
  const key=uuid(req.body?.id);
  const r=await c.query("UPDATE provincial.district_participant SET state='withdrawn',updated_at=now() WHERE id=$1 AND org_id=$2",[key,id]);
  if(!r.rowCount)fail(404,'not_found');
  await logAccess(c,'write','provincial.district_participant',key);
  return {ok:true};
}));
// ภาพรวมการซื้อของครัวเรือนในเขต (lib/family.js) มีแต่ยอดรวม ไม่มีข้อมูลรายคน
router.get('/homes',requireOrganizationOrStaff,AC.route(req=>AC.db(req,async c=>{
  const {t}=await AC.scope(c,req);
  return require('../lib/family').ceo(c,t);
})));
// ยอดขายรายอำเภอของตลาดที่ CEO ดูแล (lib/districtStats.js) ยอดรวมเท่านั้น
router.get('/metrics',requireOrganizationOrStaff,AC.route(req=>AC.db(req,async c=>{
  const {t,org}=await AC.scope(c,req);
  return {districts:await require('../lib/districtStats').byDistrict(c,t,org.org_id)};
})));
router.use('/manage',requireOrganizationOrStaff);
const manage=fn=>AC.route(req=>AC.db(req,c=>txn(c,async()=>{
  const {t,org}=await AC.scope(c,req,'dock_manage');
  if(org.me.kind!=='owner')AC.fail(403,'owner_only');
  const d=area(req.query.district||req.body?.district,t.iso_code);
  const keys=[t.territory_id,org.org_id,d];
  if(!(await c.query("SELECT 1 FROM provincial.territory WHERE territory_id=$1 AND agent_org_id=$2 AND status IN ('pilot','active') FOR SHARE",keys.slice(0,2))).rowCount)AC.fail(403,'not_eligible');
  return fn(c,keys,req);
})));
router.get('/manage',manage(async(c,keys)=>{
  const n=(await c.query('SELECT id,state FROM provincial.district_market WHERE territory_id=$1 AND owner_id=$2 AND district=$3',keys)).rows[0];
  if(!n)return {state:'new',entries:[]};
  const entries=(await c.query(`SELECT x.id,x.kind,x.state,o.org_name AS name,b.name AS branch,s.market_name,s.stall_no,v.wheel_class,
    CASE WHEN x.kind='driver' THEN EXISTS(SELECT 1 FROM logistics.driver_presence dp WHERE dp.org_id=x.org_id AND dp.carrier_vehicle_id=x.resource
    AND $2=ANY(dp.pickup_districts) AND dp.online AND dp.located_at>now()-make_interval(mins=>(SELECT stale_minutes FROM logistics.on_demand_setting WHERE id)) AND logistics.hire_block(dp.carrier_vehicle_id,dp.driver_id) IS NULL) END AS online
    FROM provincial.district_participant x JOIN identity.organization o ON o.org_id=x.org_id
    LEFT JOIN market.branch b ON x.kind='shop' AND b.branch_id=x.resource AND b.org_id=x.org_id
    LEFT JOIN provincial.wholesale_stall s ON s.branch_id=b.branch_id AND s.district_code=$2 AND s.listed
    LEFT JOIN logistics.carrier_vehicle v ON x.kind='driver' AND v.carrier_vehicle_id=x.resource AND v.org_id=x.org_id
    WHERE x.market_id=$1 AND x.state<>'withdrawn' ORDER BY x.updated_at DESC`,[n.id,keys[2]])).rows;
  return {...n,entries};
}));
router.post('/manage',manage(async(c,keys,req)=>{
  const {state,id}=req.body||{};
  if(id!==undefined){
    if(!['approved','declined'].includes(state))AC.fail(400,'invalid_state');
    const x=(await c.query(`SELECT x.* FROM provincial.district_participant x JOIN provincial.district_market n ON n.id=x.market_id
      WHERE n.territory_id=$1 AND n.owner_id=$2 AND n.district=$3 AND x.id=$4 AND x.state<>'withdrawn' FOR UPDATE OF x`,[...keys,uuid(id)])).rows[0];
    if(!x)AC.fail(404,'not_found');
    if(state==='approved' && !(await assets(c,x.org_id,keys[2],x.kind)).some(r=>r.id===x.resource))AC.fail(409,'not_eligible');
    await c.query('UPDATE provincial.district_participant SET state=$2,updated_at=now() WHERE id=$1',[id,state]);
    await logAccess(c,'write','provincial.district_participant',id);
  }else{
    if(!['recruiting','live','paused'].includes(state))AC.fail(400,'invalid_state');
    const r=await c.query(`INSERT INTO provincial.district_market(territory_id,owner_id,district,state) VALUES($1,$2,$3,$4)
      ON CONFLICT(territory_id,owner_id,district) DO UPDATE SET state=excluded.state,updated_at=now() RETURNING id`,[...keys,state]);
    await logAccess(c,'write','provincial.district_market',r.rows[0].id);
  }
  return {ok:true};
}));
// ชุดตะกร้าของ CEO: รายการแนะนำจากร้านที่อนุมัติในตลาดของตัวเอง
const pack=async(c,[,owner,d])=>{const open=await PF.areaOpen(c,d),items=await goods(c,d,open);return {ready:await HB.ready(c),open,sets:await HB.sets(c,d,items,{owner}),items:items.map(({product_id,branch_id,name,branch,unit,price,available,minimum,proofs,origin})=>({product_id,branch_id,name,branch,unit,price,available,minimum,proofs:proofs.map(z=>z.label),local:Boolean(origin?.local)}))}};
router.get('/manage/sets',manage((c,keys)=>pack(c,keys)));
router.post('/manage/sets',manage(async(c,keys,req)=>{
  await HB.saveSet(c,{district:keys[2],owner:keys[1],actor:'org:'+keys[1]},req.body||{},await goods(c,keys[2],true));
  return pack(c,keys);
}));
module.exports={router,setup};
