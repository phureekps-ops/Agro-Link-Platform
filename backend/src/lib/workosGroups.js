// Shared directory for membership counts, feedback filters and WorkOS pipeline choices.
const { BUSINESS }=require('./memberCatalog');
const { txn }=require('./logisticsCommon');
const aliases={M01:'farmer',M02:'cooperative',M04:'buyer',M10:'logistics',M14:'financial',M15:'insurer',M18:'other'};
const labels=Object.fromEntries(BUSINESS.map(b=>[aliases[b.code]||b.code,b.th]));
Object.assign(labels,{
 M05:'ร้านค้าและผู้จำหน่ายสินค้าเกษตร อาหารสด',M07:'โรงงานแปรรูปและอุตสาหกรรมอาหาร',M17:'ผู้ให้บริการลานตาก คลังสินค้า ไซโล และห้องเย็น',
 logistics:'ผู้ให้บริการโลจิสติกส์และขนส่ง',consumer:'สมาชิกทั่วไป',farmer_group:'กลุ่มเกษตรกร',merchant:'ร้านค้าส่งและค้าปลีก',stall:'แผงค้าในตลาด',
 MarketVenue:'ผู้บริหารตลาดค้าส่ง',SeafoodSupplier:'ผู้จำหน่ายอาหารทะเล',MeatSupplier:'ผู้จำหน่ายเนื้อสัตว์',
 ProduceSupplier:'ผู้จำหน่ายผักและผลไม้',FeedSupplier:'ผู้ขายวัตถุดิบอาหารสัตว์',
 RiceBroker:'หยงหรือนายหน้าข้าวสาร',RiceCollector:'ลานรับซื้อพืชผล (ข้อมูลเดิม)',QualityInspector:'ผู้ตรวจสอบคุณภาพสินค้า',
 FertilizerMixingService:'ผู้ให้บริการผสมปุ๋ย',TractorService:'ผู้ให้บริการรถไถ',HarvesterService:'ผู้ให้บริการรถเกี่ยว',
 TruckService:'ผู้ให้บริการรถบรรทุก',motorcycle:'มอเตอร์ไซค์รับ–ส่งของ',car:'รถยนต์รับ–ส่งของ',
 Bank:'ธนาคาร',VillageFund:'กองทุนหมู่บ้าน',FarmerAidFund:'กองทุนสงเคราะห์เกษตรกร',
 SavingsCooperative:'สหกรณ์ออมทรัพย์',CreditUnion:'สหกรณ์เครดิตยูเนี่ยน',
 BiomassProducer:'ผู้ผลิตชีวมวล',BiomassBuyer:'ผู้ซื้อชีวมวล',dairy:'คู่ค้าโคนม',
 government:'หน่วยงานภาครัฐ',oae:'สำนักงานเศรษฐกิจการเกษตร',technology:'พันธมิตรเทคโนโลยี',
 ProvincialAgent:'CEO จังหวัด',unclassified:'ยังไม่ระบุกลุ่ม'
});
const roles={Cooperative:'cooperative',AgriCommunityEnterprise:'M03',Buyer:'buyer',InputSupplier:'M05',Mill:'M06',
 Logistics:'logistics',MachineryService:'M12',DroneService:'M13',Lender:'financial',InsuranceCompany:'insurer',
 RiceCollector:'M20',DryingYardService:'M17',BookingProvider:'M19',Government:'government',GovernmentAgency:'government',OAE:'oae'};
function classify(row){
 const set=new Set();
 for(const b of row.businesses||[])if(Object.hasOwn(labels,aliases[b]||b))set.add(aliases[b]||b);
 if(row.has_farmer)set.add('farmer');
 if(row.is_agent)set.add('ProvincialAgent');
 for(const r of [...(row.org_types||[]),...(row.roles||[])]){
  const k=roles[r]||r;
  if(Object.hasOwn(labels,k))set.add(k);
 }
 if(['M20','M28','M29','M30','M31'].some(k=>set.has(k))&&!(row.businesses||[]).includes('M04'))set.delete('buyer'); // ลานรับซื้อและโรงงานแปรรูปใช้บทบาท Buyer แต่นับเป็นกลุ่มของตัวเอง
 if(['M21','M22','M23','M24','M25'].some(k=>set.has(k))&&!(row.businesses||[]).some(b=>b==='M10'||b==='M11'))set.delete('logistics'); // รถไฟ เรือ อากาศ ใช้บทบาท Logistics แต่นับแยก
 for(const [own,base] of [['M27','M05'],['M26','M19']])if(set.has(own)&&!(row.businesses||[]).includes(base))set.delete(base); // บทบาทเดียวกันแต่คนละพอร์ทัล
 if(row.member_type==='individual'&&set.delete('buyer'))set.add('consumer');
 if(!set.size)set.add('unclassified');
 return [...set];
}
const directory=`WITH links AS (
 SELECT member_id,subject_type,subject_id FROM membership.member_account WHERE ended_at IS NULL AND relation='self'
), org AS (SELECT member_id,subject_id AS id FROM links WHERE subject_type='organization'),
 tags AS (
 SELECT o.member_id,r.role_type AS tag FROM org o JOIN identity.organization_role r ON r.org_id=o.id WHERE r.status='Verified'
 UNION ALL SELECT o.member_id,'merchant' FROM org o JOIN market.branch b ON b.org_id=o.id WHERE b.status='active' AND b.kind='shop'
 UNION ALL SELECT o.member_id,'stall' FROM org o JOIN market.branch b ON b.org_id=o.id JOIN provincial.wholesale_stall w USING(branch_id) WHERE b.status='active'
 UNION ALL SELECT o.member_id,'M11' FROM org o JOIN logistics.truck_queue q ON q.owner_org_id=o.id WHERE q.status='active'
 UNION ALL SELECT o.member_id,'M16' FROM org o JOIN dairy.collection_center d ON d.coop_org_id=o.id WHERE d.active
 UNION ALL SELECT o.member_id,'dairy' FROM org o JOIN dairy.partner d ON d.linked_org_id=o.id WHERE d.active
 UNION ALL SELECT o.member_id,'dairy' FROM org o JOIN dairy.processor_profile d ON d.org_id=o.id
 UNION ALL SELECT o.member_id,CASE WHEN v.wheel_class='motorcycle' THEN 'motorcycle' ELSE 'car' END FROM org o
 JOIN logistics.carrier_vehicle v ON v.org_id=o.id AND v.status='active' AND v.wheel_class IN ('motorcycle','car','suv','pickup')
 JOIN logistics.hire_check h ON h.carrier_vehicle_id=v.carrier_vehicle_id AND h.allowed
)
SELECT v.member_id,v.member_type,v.region_code,v.verification,v.has_farmer,v.is_agent,v.org_types,v.demo,v.accounts,v.open_accounts,
 ARRAY(SELECT DISTINCT tag FROM tags WHERE member_id=v.member_id) AS roles,
 ARRAY(SELECT code FROM membership.member_business WHERE member_id=v.member_id AND removed_at IS NULL) AS businesses,
 ARRAY(SELECT subject_type||':'||subject_id FROM links WHERE member_id=v.member_id) AS accounts_list
 FROM membership.v_member v WHERE v.status='active'`;
async function summary(c,region){
 const all=(await c.query(directory)).rows;
 const rows=all.filter(r=>!r.demo&&(r.open_accounts>0||Number(r.accounts)===0)&&(!region||(r.region_code||'none')===region));
 const counts=Object.fromEntries(Object.keys(labels).map(k=>[k,{total:0,individual:0,organization:0,verified:0}]));
 let multi=0;
 for(const r of rows){
  const keys=classify(r);
  if(keys.length>1)multi++;
  for(const k of keys){
   const g=counts[k];g.total++;g[r.member_type]++;if(r.verification==='verified')g.verified++;
  }
 }
 const agents=rows.filter(r=>r.is_agent).length;
 return {labels,counts,members:rows.length-agents,agents,multi,total:rows.length};
}
async function attach(c,threads){
 if(!threads.length)return;
 const bySubject=new Map();
 for(const r of (await c.query(directory)).rows){
  const keys=classify(r);
  bySubject.set('member:'+r.member_id,keys);
  for(const id of r.accounts_list)bySubject.set(id,keys);
 }
 for(const t of threads){
  t.groups=t.channel==='consult'?['ProvincialAgent']:bySubject.get(t.subject_key)||['unclassified'];
  delete t.subject_key;
 }
}
// Retain the original partner codes and all previously stored values.
async function setup(pool){
 const c=await pool.connect();
 try{await txn(c,async()=>{
  await c.query("SELECT pg_advisory_xact_lock(hashtext('workos.member_groups'))");
  const known=Object.keys(labels);
  if(!known.every(k=>/^[A-Za-z0-9_]+$/.test(k)))throw Error('Invalid group code');
  const check=(await c.query("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='workos.deal'::regclass AND conname='deal_partner_type_check'")).rows[0];
  if(!check)throw Error('Missing deal type check');
  const old=[...check.def.matchAll(/'([a-zA-Z0-9_]+)'/g)].map(m=>m[1]);
  if(known.every(k=>old.includes(k)))return;
  const codes=[...new Set([...old,...known])].map(k=>"'"+k+"'").join(',');
  await c.query("SET LOCAL lock_timeout='4s'");
  await c.query(`ALTER TABLE workos.deal DROP CONSTRAINT deal_partner_type_check,
    ADD CONSTRAINT deal_partner_type_check CHECK (partner_type IN (${codes}))`);
 });}finally{c.release()}
}
module.exports={labels,classify,summary,attach,setup,directory};
