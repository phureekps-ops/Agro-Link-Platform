/**
 * สิทธิ์ผู้ดูแลระบบตามหน้าที่ (ระบบสมาชิกระดับประเทศ ช่วง 8 · authn.platform_admin.duties · grant_national_member_m8.sql)
 *   ตรวจที่จุดเดียวใน middleware (requireAuth เรียก requirePlatform ให้ทุกคำขอของผู้ดูแล): เส้นทาง + วิธีเรียก → หน้าที่ที่ทำได้
 *   owner ทำได้ทุกอย่าง · หน้าที่อื่นทำได้เฉพาะพื้นที่ของตน · viewer อ่านได้ทุกพื้นที่ที่ไม่ใช่ข้อมูลส่วนบุคคล
 *   เส้นทางที่ไม่อยู่ในตาราง = owner เท่านั้น (ปิดไว้ก่อน) — test/adminDuty.test.js ตรวจว่าทุกเส้นทาง /admin อยู่ในตาราง
 *   รหัสกลางเดิม (ยังไม่มีผู้ดูแลรายบุคคล) และฐานข้อมูลที่ยังไม่รัน m8 = สิทธิ์เต็มเหมือนเดิม
 */
const DUTIES = [
  { key: 'owner', th: 'เจ้าของระบบ', does: 'ทำได้ทุกอย่าง รวมถึงเพิ่มผู้ดูแลและกำหนดหน้าที่' },
  { key: 'members', th: 'สมาชิกและ CEO จังหวัด', does: 'ยืนยันตัวตน สมาชิก ติดตาม อบรม แคมเปญ CEO จังหวัด สหกรณ์ ตอบข้อความ และกู้บัญชีผู้ใช้' },
  { key: 'market', th: 'ตลาดและจัดซื้อ', does: 'ตลาดประมูล สินค้า คุณภาพ ข้อพิพาท ข้าวและวัตถุดิบ ตลาดน้ำนม' },
  { key: 'transport', th: 'ขนส่ง', does: 'จ่ายงาน คิวรถ เส้นทาง ศูนย์รับส่ง ด่าน ราคาค่าขนส่ง คู่ค้า API' },
  { key: 'finance', th: 'การเงิน', does: 'ค่าธรรมเนียม แพ็กเกจ ส่วนแบ่ง CEO จังหวัด การเงินขนส่ง สินเชื่อ และประกัน' },
  { key: 'field', th: 'แปลงและภาคสนาม', does: 'ดาวเทียม แปลงเกษตร ดิน น้ำ แบบสำรวจ และคาร์บอน' },
  { key: 'privacy', th: 'ข้อมูลส่วนบุคคล', does: 'อนุมัติการส่งออกรายชื่อ อายุการเก็บข้อมูล ดูบันทึกการเข้าถึง ซ้อมกู้คืน และผลตรวจรับ' },
  { key: 'viewer', th: 'ดูอย่างเดียว', does: 'อ่านตัวเลขและรายการงานทุกพื้นที่ แต่ไม่เห็นรายชื่อสมาชิก และแก้ไขอะไรไม่ได้' },
];
const KEYS = DUTIES.map((d) => d.key);
const ANY = '*';
/** [เส้นทาง, หน้าที่ที่อ่านได้, หน้าที่ที่แก้ได้] เรียงจากเจาะจงไปกว้าง · อ่านไม่ระบุ = เท่ากับแก้ · P = ข้อมูลส่วนบุคคล (viewer ไม่เห็น และบันทึกทุกครั้งที่เปิดดู) */
const R = (paths, write, { read = write, personal = false } = {}) => paths.map((p) => ({ p, write, read, personal }));
const RULES = [
  ...R(['/admin/inspections/fees'], ['finance'], { personal: true }),
  ...R(['/admin/inspections'], ['market'], { personal: true }),
  ...R(['/admin/urgent-sales'], ['finance'], { personal: true }),
  // บัญชีผู้ดูแล
  ...R(['/auth/admin/me', '/auth/admin/password'], ANY),
  ...R(['/auth/admin/accounts'], ['owner'], { personal: true }), ...R(['/auth/admin/actions'], ['privacy'], { personal: true }),
  ...R(['/auth/admin/subjects', '/auth/admin/recovery-codes'], ['members'], { personal: true }),
  // ความปลอดภัยข้อมูล
  ...R(['/admin/account-deletions'], ['privacy'], { read: ['privacy', 'members'], personal: true }), // ลบบัญชีผู้ใช้ (lib/accountDelete.js)
  ...R(['/admin/data-exports/requests'], ['privacy'], { read: ['privacy', 'members'], personal: true }), ...R(['/admin/data-exports'], ['members', 'privacy'], { personal: true }),
  ...R(['/admin/retention', '/admin/access-review', '/admin/restore-drills', '/admin/acceptance'], ['privacy'], { personal: true }),
  // ส่วนแบ่งพันธมิตร = การเงิน (อยู่ใต้ /admin/provincial)
  ...R(['/admin/provincial/share-rules', '/admin/provincial/share-policies', '/admin/provincial/share-simulate', '/admin/provincial/statements', '/admin/provincial/fee-splits', '/admin/provincial/pools'], ['finance']),
  ...R(['/admin/provincial/member-ceo'], ['members'], { personal: true }),
  // ขอบเขต CEO ตามหมวดและฝั่ง (lib/ceoRight.js): อนุมัติและเปิดใช้ = เจ้าของระบบ · ตัดสินข้อขัดแย้งที่กระทบเงิน = การเงิน
  ...R(['/admin/provincial/origin-setting'], ['owner'], { personal: true }), ...R(['/admin/provincial/origin'], ['members'], { personal: true }), // ชวนผู้ขายต้นทาง (lib/originSeller.js)
  ...R(['/admin/provincial/right-decisions', '/admin/provincial/right-setting'], ['owner'], { personal: true }), ...R(['/admin/provincial/right-verdicts'], ['finance'], { personal: true }), ...R(['/admin/provincial/right-claims'], ['members'], { read: ['members', 'finance'], personal: true }), ...R(['/admin/provincial/rights'], ['members'], { read: ['members', 'finance'], personal: true }),
  ...R(['/admin/provincial/contract-form'], ['owner'], { read: ['members'] }), ...R(['/admin/provincial/contracts'], ['members'], { personal: true }),
  // คัดเลือก CEO จังหวัด: ลงมติและตั้งระยะเก็บเอกสารเฉพาะเจ้าของระบบ
  ...R(['/admin/provincial/ceo-decisions', '/admin/provincial/ceo-orders', '/admin/provincial/ceo-setting'], ['owner'], { personal: true }), ...R(['/admin/provincial/ceo-applications', '/admin/provincial/ceo-rounds'], ['members'], { personal: true }),
  ...R(['/admin/provincial/advisor-cap'], ['finance'], { read: ['finance', 'members'] }), ...R(['/admin/provincial/advisors'], ['members'], { read: ['members', 'finance'], personal: true }),
  ...R(['/admin/provincial/agents', '/admin/provincial/provinces', '/admin/provincial/kpi'], ['members'], { read: ANY }), ...R(['/admin/provincial'], ['members']),
  // สมาชิก
  ...R(['/admin/national-command', '/admin/member-dashboard', '/admin/campaigns'], ['members'], { read: ANY }),
  ...R(['/admin/members', '/admin/member-links', '/admin/member-queue', '/admin/trainings', '/admin/region-changes', '/admin/region-direct', '/admin/region-history', '/admin/government-officers', '/admin/support'], ['members'], { personal: true }),
  ...R(['/admin/farmers'], ['members'], { read: ['members', 'finance', 'field'], personal: true }),
  ...R(['/admin/organizations', '/admin/cooperatives'], ['members'], { read: ANY }), ...R(['/admin/role-requests', '/admin/productive-alliances'], ['members']),
  // ภาพรวม (รวมทุกพื้นที่ ไม่มีข้อมูลรายบุคคล)
  ...R(['/admin/dashboard', '/admin/system-health', '/admin/traffic-summary', '/admin/provinces', '/admin/roles', '/admin/departments', '/admin/fairness'], ['owner'], { read: ANY }),
  // การเงิน
  ...R(['/admin/farmer-plans/farmers'], ['finance'], { personal: true }), ...R(['/admin/farmer-plans'], ['finance']),
  ...R(['/admin/seller-fees', '/admin/market-fees', '/admin/coop-fees', '/admin/coop-fee-shares', '/admin/coop-fee-payouts', '/admin/coop-plans', '/admin/coop-plan-requests', '/admin/supplier-plans', '/admin/machinery-fees', '/admin/carrier-membership',
    '/admin/transport-fee-config', '/admin/transport-fee-rules', '/admin/transport-service-fees', '/admin/transport-gather-rate', '/admin/transport-fees', '/admin/transport-finance', '/admin/procurement-fees', '/admin/capital-topup', '/admin/credit-model', '/admin/coop-lending', '/admin/insurance'], ['finance']),
  // ขนส่ง
  ...R(['/admin/transport-join', '/admin/on-demand/vehicles', '/admin/on-demand/jobs'], ['transport'], { personal: true }), ...R(['/admin/on-demand'], ['transport']),
  ...R(['/admin/truck-tiers/settings'], ['finance'], { read: ['transport', 'finance'] }), ...R(['/admin/truck-tiers'], ['transport', 'finance']),
  ...R(['/admin/multimodal'], ['transport'], { personal: true }), ...R(['/admin/multimodal-fees'], ['finance'], { read: ['finance', 'transport'] }),
  ...R(['/admin/transport-pricing', '/admin/freight-pricing-rules', '/admin/freight-surcharges'], ['transport', 'finance']),
  ...R(['/admin/dispatch', '/admin/transport-demo', '/admin/work-control', '/admin/truck-queues', '/admin/transport-routes', '/admin/transport-network', '/admin/transport-carriers', '/admin/hubs', '/admin/borders', '/admin/returns', '/admin/partner-api', '/admin/carrier-scorecards'], ['transport']),
  // ตลาดและจัดซื้อ
  ...R(['/admin/family'], ['market']), // ครัวเรือนและดูแลคนที่บ้าน (lib/family.js)
  ...R(['/admin/market/orders', '/admin/market/quality', '/admin/market/tails', '/admin/market/tanks', '/admin/market/rfqs', '/admin/market/sourcing', '/admin/market/service', '/admin/market/stays', '/admin/market/fuel', '/admin/market/proofs', '/admin/market/ai'], ['market'], { personal: true }), ...R(['/admin/market'], ['market']), ...R(['/admin/market-open-requests', '/admin/market-standards', '/market-terms', '/admin/group-buys', '/admin/product-listings', '/admin/product-specs', '/admin/service-listings', '/admin/quality-disputes', '/admin/quality-claims', '/admin/dairy-directory', '/admin/dairy-import-quota',
    '/admin/price-intelligence', '/admin/price-references', '/admin/commodity-tower', '/admin/commodities', '/admin/feed-demand', '/admin/rice-brokers', '/admin/rice-control-tower', '/admin/rice-deliveries', '/admin/rice-lots', '/admin/rice-rounds', '/admin/procurement-demo',
    '/admin/procurement-desk', '/admin/procurement-reports', '/admin/supplier-compliance', '/admin/delivery-lots'], ['market']),
  // แปลงและภาคสนาม
  ...R(['/admin/production-units', '/admin/field-survey'], ['field'], { personal: true }),
  ...R(['/admin/carbon', '/admin/satellite-observations', '/admin/agrimap-observations', '/admin/plot-ai', '/admin/ldd'], ['field']),
  ...R(['/nextgen77/report'], ['members'], { read: ANY }), ...R(['/transport-network'], ['transport', 'finance']),
  // ไฟล์แนบ (เอกสารยืนยันตัวตน สลิป รูปงาน) — ผู้ดูแลทุกหน้าที่ยกเว้นดูอย่างเดียว
  ...R(['/storage'], ['members', 'market', 'transport', 'finance', 'field'], { personal: true }),
];
const READ = ['GET', 'HEAD', 'OPTIONS'];
const clean = (path) => String(path || '').split('?')[0].replace(/\/{2,}/g, '/').replace(/\/+$/, '').toLowerCase();
const ruleOf = (path) => { const x = clean(path); return RULES.find((r) => x === r.p || x.startsWith(`${r.p}/`)) || null; };

/** หน้าที่ชุดนี้เรียกเส้นทางนี้ได้หรือไม่ */
function allowed(duties, method, path) {
  if (!Array.isArray(duties) || duties.includes('owner')) return Array.isArray(duties);
  const r = ruleOf(path); if (!r) return !/^\/(admin|auth\/admin)(\/|$)/.test(clean(path)); // นอก /admin: เส้นทางนั้นตรวจประเภทผู้ใช้เอง
  const read = READ.includes(method); const who = read ? r.read : r.write;
  if (who === ANY) return true;
  return who.some((d) => duties.includes(d)) || (read && !r.personal && duties.includes('viewer'));
}
/** การเปิดดูที่ต้องบันทึกว่าใครดู */
const personalRead = (method, path) => method === 'GET' && Boolean((ruleOf(path) || {}).personal) && !clean(path).startsWith('/auth/admin/') && !/\/summary$|\/data-exports|\/retention|\/acceptance|\/restore-drills/.test(clean(path));
/** ตรวจค่าที่รับจากฟอร์ม → เรียงตามลำดับมาตรฐาน หรือ null */
function parse(v) {
  if (!Array.isArray(v) || !v.length || v.some((x) => !KEYS.includes(x))) return null;
  return v.includes('owner') ? ['owner'] : KEYS.filter((k) => v.includes(k));
}
module.exports = { DUTIES, KEYS, RULES, ruleOf, allowed, personalRead, parse };
