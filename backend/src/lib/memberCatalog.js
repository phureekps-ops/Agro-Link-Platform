/**
 * ระบบสมาชิกระดับประเทศ ช่วง 2 — ประเภทสมาชิก M01–M18 (SDS ข้อ 4 และ 9) + M19 ผู้ให้บริการที่พัก (ตลาดหลายหมวด ช่วง 8) + M20 ลานรับซื้อพืชผล และ M21–M24 รถไฟ เรือ อากาศ ชิปปิ้ง M25 ขนส่งอิสระ M26 รถเช่า และ M27 ปัจจัยการผลิต (grant_member_carrier_types_by2.sql)
 *   org      = ประเภทบัญชีองค์กรที่เปิดให้ (พอร์ทัลเดิม) · 'farmer' = บัญชีเกษตรกร · null = ยังไม่มีพอร์ทัล ทีมงานติดต่อกลับ
 *   who      = ผู้ที่เลือกได้: individual บุคคลธรรมดา · organization นิติบุคคล/สหกรณ์
 *   pick     = ฟอร์มสมัครองค์กรเดิมส่งรหัสนี้มาได้ (POST /auth/org-register business_code) และใช้เป็นชื่อบทบาทแทน "ผู้ให้บริการขนส่งทางบก"
 *   portal   = พอร์ทัลของประเภทนี้เมื่อไม่ใช่พอร์ทัลหลักของ org (M21–M24 ใช้บทบาท Logistics แต่ทำงานในพอร์ทัลของตน routes/carrierPortals.js · shipping.html)
 *   solo     = เป็นได้เฉพาะประเภทหลักของบัญชีองค์กร ขอเพิ่มภายหลังไม่ได้ (ต้องให้ทีมงานช่วย)
 */
const BOTH = ['individual', 'organization']; const ORG = ['organization'];
const BUSINESS = [
  { code: 'M01', th: 'เกษตรกร', org: 'farmer', who: ['individual'] },
  { code: 'M02', th: 'สหกรณ์การเกษตร', org: 'Cooperative', who: ORG, solo: true },
  { code: 'M03', th: 'วิสาหกิจชุมชน', org: 'AgriCommunityEnterprise', who: ORG, solo: true },
  { code: 'M04', th: 'ผู้ซื้อสินค้า', org: 'Buyer', who: BOTH },
  { code: 'M20', th: 'ลานรับซื้อพืชผล', org: 'Buyer', who: BOTH }, // ซื้อและขาย: ขอสิทธิ์ขายในพอร์ทัล (buyer/js/sell.js)
  { code: 'M05', th: 'ร้านค้าส่ง / ค้าปลีก สินค้าเกษตรและอาหารสด', org: 'InputSupplier', who: BOTH, pick: true, mode: 'merchant', portal: { storage_key: 'agrolink_inputsupplier_session', url: 'inputsupplier/merchant.html' } },
  { code: 'M27', th: 'ผู้จำหน่ายปัจจัยการผลิต', org: 'InputSupplier', who: BOTH, pick: true, mode: 'inputsupplier' }, // เมล็ดพันธุ์ ปุ๋ย ยา — พอร์ทัลแยกจากร้านค้า ใช้บทบาทเดียวกัน
  { code: 'M06', th: 'โรงสีข้าว', org: 'Mill', who: BOTH },
  { code: 'M07', th: 'โรงงานอุตสาหกรรมอาหาร', org: 'Buyer', who: ORG },
  { code: 'M28', th: 'โรงงานอาหารสัตว์', org: 'Buyer', who: BOTH, pick: true, mode: 'feedmill', portal: { storage_key: 'agrolink_ricetrade_session', url: 'ricetrade/feed-mill.html' } }, // บทบาทผู้ซื้อ ทำงานในพอร์ทัลโรงงานอาหารสัตว์
  { code: 'M29', th: 'โรงงานแป้งมัน', org: 'Buyer', who: BOTH, pick: true, mode: 'starchmill', portal: { storage_key: 'agrolink_ricetrade_session', url: 'ricetrade/starch-mill.html' } },
  { code: 'M31', th: 'โรงงานสกัดน้ำมันปาล์ม', org: 'Buyer', who: BOTH, pick: true, mode: 'palmmill', portal: { storage_key: 'agrolink_ricetrade_session', url: 'ricetrade/palm-mill.html' } },
  { code: 'M30', th: 'โรงงานแปรรูปผักผลไม้', org: 'Buyer', who: BOTH, pick: true, mode: 'produceplant', portal: { storage_key: 'agrolink_ricetrade_session', url: 'ricetrade/produce-plant.html' } }, // ต้องรัน grant_member_factory_types_by3.sql
  { code: 'M08', th: 'ผู้ส่งออก', org: 'Buyer', who: BOTH },
  { code: 'M09', th: 'ผู้นำเข้า', org: 'InputSupplier', who: BOTH, pick: true, mode: 'merchant', portal: { storage_key: 'agrolink_inputsupplier_session', url: 'inputsupplier/merchant.html' } }, // ร้านค้าเดียวกับ M05 เลือกกิจการ "ผู้นำเข้า ขายท้ายตู้" ในพอร์ทัล
  { code: 'M10', th: 'ผู้ให้บริการขนส่งทางบก', org: 'Logistics', who: BOTH },
  { code: 'M25', th: 'ผู้ให้บริการขนส่งอิสระ', org: 'Logistics', who: ['individual'], pick: true, mode: 'independent', portal: { storage_key: 'agrolink_logistics_session', url: 'independent-driver.html' } }, // เจ้าของรถรายบุคคล · ใบสมัครพร้อมเอกสารรถ driver-join.html
  { code: 'M11', th: 'เจ้าของคิวรถขนส่ง', org: 'Logistics', who: BOTH },
  { code: 'M21', th: 'ผู้ให้บริการรถไฟ', org: 'Logistics', who: ORG, pick: true, mode: 'rail', portal: { storage_key: 'agrolink_carrier_session', url: 'rail.html' } },
  { code: 'M22', th: 'สายการเดินเรือ', org: 'Logistics', who: ORG, pick: true, mode: 'ocean', portal: { storage_key: 'agrolink_carrier_session', url: 'ocean.html' } },
  { code: 'M23', th: 'สายการบิน', org: 'Logistics', who: ORG, pick: true, mode: 'air', portal: { storage_key: 'agrolink_carrier_session', url: 'air.html' } },
  { code: 'M24', th: 'ชิปปิ้ง/บริการนำเข้าส่งออก', org: 'Logistics', who: ORG, pick: true, mode: 'shipping', portal: { storage_key: 'agrolink_shipping_session', url: 'shipping.html' } },
  { code: 'M12', th: 'ผู้ให้บริการเครื่องจักรกลการเกษตร', org: 'MachineryService', who: BOTH },
  { code: 'M13', th: 'ผู้ให้บริการโดรน', org: 'MachineryService', who: BOTH },
  { code: 'M14', th: 'สถาบันการเงิน', org: 'Lender', who: ORG },
  { code: 'M15', th: 'บริษัทประกันภัย', org: 'InsuranceCompany', who: ORG, solo: true },
  { code: 'M16', th: 'ศูนย์รวบรวมน้ำนมดิบ', org: null, who: BOTH },
  { code: 'M17', th: 'ผู้ให้บริการคลังสินค้าและห้องเย็น', org: 'DryingYardService', who: BOTH },
  { code: 'M19', th: 'ผู้ให้บริการที่พัก', org: 'BookingProvider', who: BOTH, pick: true, mode: 'booking' },
  { code: 'M26', th: 'ผู้ให้บริการรถเช่า', org: 'BookingProvider', who: BOTH, pick: true, mode: 'rental', portal: { storage_key: 'agrolink_booking_session', url: 'rental/dashboard.html' } },
  { code: 'M18', th: 'ผู้ให้บริการอื่น ๆ', org: null, who: BOTH, note: true },
];
const BY_CODE = new Map(BUSINESS.map((b) => [b.code, b]));
/** บริการที่สนใจ · m = ประเภทสมาชิกที่ระบบแนะนำไว้ก่อน */
const INTERESTS = [
  { code: 'MARKETPLACE', th: 'ตลาดซื้อขายสินค้าเกษตร', m: ['M01', 'M03', 'M04', 'M05', 'M07', 'M09', 'M20', 'M27', 'M28', 'M29', 'M30', 'M31'] },
  { code: 'RICE_PROCUREMENT', th: 'รวบรวมและจัดซื้อข้าว', m: ['M02', 'M06', 'M08', 'M20'] },
  { code: 'FERTILIZER', th: 'ซื้อปุ๋ยและปัจจัยการผลิตร่วมกัน', m: ['M01', 'M02', 'M03', 'M27'] },
  { code: 'TRANSPORT_NETWORK', th: 'ขนส่งและคิวรถ', m: ['M02', 'M05', 'M08', 'M10', 'M11', 'M17', 'M20', 'M21', 'M22', 'M23', 'M24', 'M25', 'M28', 'M29', 'M30', 'M31'] },
  { code: 'MACHINERY', th: 'เครื่องจักรกลและโดรน', m: ['M01', 'M12', 'M13'] },
  { code: 'CREDIT', th: 'สินเชื่อ', m: ['M01', 'M06', 'M14'] },
  { code: 'INSURANCE', th: 'ประกันภัย', m: ['M01', 'M15'] },
  { code: 'CARBON', th: 'คาร์บอนเครดิต', m: ['M01'] },
  { code: 'DAIRY', th: 'โคนม', m: ['M16'] },
  { code: 'TRACEABILITY', th: 'ตรวจสอบย้อนกลับ', m: ['M07', 'M08', 'M28', 'M29', 'M30', 'M31'] },
];
const INTEREST_CODES = new Set(INTERESTS.map((x) => x.code));
/** พอร์ทัลของบัญชีองค์กร (คีย์ session เดียวกับหน้าเข้าสู่ระบบเดิม) */
const PORTAL = {
  farmer: { storage_key: 'agrolink_farmer_session', url: 'dashboard.html' }, Cooperative: { storage_key: 'agrolink_coop_session', url: 'coop/dashboard.html' },
  AgriCommunityEnterprise: { storage_key: 'agrolink_communityenterprise_session', url: 'communityenterprise/dashboard.html' }, Buyer: { storage_key: 'agrolink_buyer_session', url: 'buyer/dashboard.html' },
  InputSupplier: { storage_key: 'agrolink_inputsupplier_session', url: 'inputsupplier/dashboard.html' }, Mill: { storage_key: 'agrolink_ricetrade_session', url: 'ricetrade/mill.html' },
  Logistics: { storage_key: 'agrolink_logistics_session', url: 'logistics/dashboard.html' }, MachineryService: { storage_key: 'agrolink_machinery_session', url: 'machinery/dashboard.html' },
  Lender: { storage_key: 'agrolink_lender_session', url: 'lender/dashboard.html' }, InsuranceCompany: { storage_key: 'agrolink_insurance_session', url: 'insurance/dashboard.html' },
  DryingYardService: { storage_key: 'agrolink_dryingyard_session', url: 'dryingyard/dashboard.html' }, BookingProvider: { storage_key: 'agrolink_booking_session', url: 'booking/dashboard.html' },
};
/** ประเภทองค์กรที่เปิดจากรหัสที่เลือก: ตัวแรก = ประเภทหลัก (solo มาก่อน) */
function orgTypes(codes) {
  const bs = codes.map((c) => BY_CODE.get(c)).filter((b) => b && b.org && b.org !== 'farmer');
  return [...new Set([...bs.filter((b) => b.solo), ...bs.filter((b) => !b.solo)].map((b) => b.org))];
}
/** เลข 13 หลักถูกต้องตามหลักตรวจ (เลขบัตรประชาชนและเลขผู้เสียภาษีใช้สูตรเดียวกัน) */
function validId13(v) {
  if (!/^\d{13}$/.test(v)) return false;
  const s = [...v.slice(0, 12)].reduce((a, d, i) => a + Number(d) * (13 - i), 0);
  return (11 - (s % 11)) % 10 === Number(v[12]);
}

/**
 * ช่วง 4: บริการแนะนำของสมาชิก = บริการที่ตรงกับประเภทธุรกิจ + ที่สมาชิกเลือกไว้เอง · การอบรมไม่เกี่ยวกับสถานะ
 *   status: ready ใช้ได้แล้ว · review รอทีมงานตรวจสอบ · not_activated ยังไม่เปิดบริการของธุรกิจนั้น · contact ทีมงานติดต่อกลับ · rejected
 * @param list ผลจาก memberSignup.businesses() · @param chosen รหัสบริการที่สมาชิกสนใจ
 */
const FARMER_PAGE = { MARKETPLACE: 'marketplace.html', RICE_PROCUREMENT: 'rice-prices.html', FERTILIZER: 'fertilizer-mixing-group.html', TRANSPORT_NETWORK: 'transport-request.html', MACHINERY: 'machinery-marketplace.html',
  INSURANCE: 'account-insurance.html?k=agrolink_farmer_session', CARBON: 'carbon-credit.html', DAIRY: 'dairy-member.html' };
const RANK = ['ready', 'review', 'not_activated', 'contact', 'rejected'];
function recommend(list, chosen = []) {
  const want = new Set(chosen);
  const st = (b) => (b.status === 'active' || (b.code === 'M01' && b.status === 'review') ? 'ready' : b.status); // บัญชีเกษตรกรใช้ได้ทันทีระหว่างรอตรวจ
  return INTERESTS.map((s) => {
    const fit = list.filter((b) => s.m.includes(b.code)); if (!fit.length && !want.has(s.code)) return null;
    const via = [...(fit.length ? fit : list)].sort((a, b) => RANK.indexOf(st(a)) - RANK.indexOf(st(b)))[0]; if (!via) return null;
    const portal = via.portal ? { ...via.portal, url: via.code === 'M01' && FARMER_PAGE[s.code] ? FARMER_PAGE[s.code] : via.portal.url } : null;
    return { code: s.code, th: s.th, status: st(via), via: via.th, chosen: want.has(s.code), portal };
  }).filter(Boolean).sort((a, b) => Number(b.chosen) - Number(a.chosen) || RANK.indexOf(a.status) - RANK.indexOf(b.status));
}

/** รหัสที่ฐานข้อมูลรับได้แล้ว (M20 ขึ้นไปต้องรัน by1/by2 ก่อน) — ยังไม่รัน = ไม่แสดงในหน้าสมัคร */
async function allowed(c) {
  const r = (await c.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = to_regclass('membership.member_business') AND conname = 'member_business_code_check'`)).rows[0];
  const m = r && /'(\^M[^']+\$)'/.exec(r.d); const re = m ? new RegExp(m[1]) : null; return (code) => Boolean(re && re.test(code));
}
/** บันทึกประเภทที่เลือกให้สมาชิกเจ้าของบัญชีองค์กร (ฐานข้อมูลยังไม่รับรหัสนี้ = ข้าม) */
const tag = async (c, orgId, code) => { if ((await allowed(c))(code)) await c.query(`INSERT INTO membership.member_business (member_id, code) SELECT member_id, $2 FROM membership.member_account WHERE subject_type = 'organization' AND subject_id = $1 AND relation = 'self' AND ended_at IS NULL ON CONFLICT (member_id, code) DO NOTHING`, [orgId, code]); };
/** ประเภทเฉพาะที่องค์กรเลือกตอนสมัคร (pick) ตามลำดับในรายการ */
async function picked(c, orgId) {
  if (!(await c.query(`SELECT to_regclass('membership.member_business') IS NOT NULL AS ok`)).rows[0].ok) return [];
  const has = new Set((await c.query(`SELECT b.code FROM membership.member_business b JOIN membership.member_account a USING (member_id) WHERE a.subject_type = 'organization' AND a.subject_id = $1 AND a.relation = 'self' AND a.ended_at IS NULL AND b.removed_at IS NULL`, [orgId])).rows.map((r) => r.code));
  return BUSINESS.filter((b) => b.pick && has.has(b.code));
}
/** พอร์ทัลของประเภทที่สมาชิกเลือกไว้ → ['rail', …] */
const carrierModes = async (c, orgId) => (await picked(c, orgId)).filter((b) => b.mode).map((b) => b.mode);
/** สมัครเป็นผู้นำเข้า (M09) */
const isImporter = async (c, orgId) => (await picked(c, orgId)).some((b) => b.code === 'M09');
/** ชื่อบทบาท Logistics ตามประเภทที่เลือก (null = ขนส่งทางบก) */
const carrierLabel = async (c, orgId) => (await picked(c, orgId)).filter((b) => b.org === 'Logistics').map((b) => b.th).join(' / ') || null;

module.exports = { allowed, tag, isImporter, carrierModes, carrierLabel, recommend, BUSINESS, BY_CODE, INTERESTS, INTEREST_CODES, PORTAL, orgTypes, validId13 };
