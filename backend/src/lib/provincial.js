/**
 * Provincial Portal ระยะ 1 — ส่วนกลางของพันธมิตรจังหวัด (db/grant_provincial_agent_p1.sql)
 *   registry.province.province_code (KHON_KAEN) = รหัสเขตของตัวแทน · iso_code (TH-40) = region_code ใน identity.organization / identity.farmer
 *   ใช้ร่วมกันใน routes/provincialAgent.js (พอร์ทัลตัวแทน) · adminProvincial.js (ส่วนกลาง) · publicProvince.js (หน้าเว็บจังหวัด) · auth.js (บันทึกผู้ชวน)
 */
const crypto = require('crypto');

const ORG_TYPE_TH = {
  Cooperative: 'สหกรณ์การเกษตร', AgriCommunityEnterprise: 'วิสาหกิจชุมชนด้านการเกษตร', Bank: 'ธนาคาร', Lender: 'ผู้ปล่อยกู้',
  SavingsCooperative: 'สหกรณ์ออมทรัพย์', CreditUnion: 'สหกรณ์เครดิตยูเนี่ยน', VillageFund: 'กองทุนหมู่บ้าน', FarmerAidFund: 'กองทุนสงเคราะห์เกษตรกร',
  InputSupplier: 'ร้านปัจจัยการผลิตและปุ๋ย', FertilizerMixingService: 'ผสมปุ๋ยสั่งตัด', FeedSupplier: 'ผู้ขายวัตถุดิบอาหารสัตว์', QualityInspector: 'ผู้ตรวจคุณภาพภายนอก',
  Mill: 'โรงสี', RiceBroker: 'หยง/นายหน้าข้าวสาร', RiceCollector: 'ผู้รวบรวมข้าว/ลานรับซื้อ', Buyer: 'ผู้รับซื้อ โรงงาน ร้านอาหาร',
  MarketVenue: 'ตลาดค้าส่ง/ตลาดสด', MachineryService: 'เครื่องจักรกลการเกษตร', TractorService: 'บริการรถไถ', DroneService: 'บริการโดรน',
  HarvesterService: 'บริการรถเกี่ยว', TruckService: 'บริการรถบรรทุก', DryingYardService: 'ลานตาก/โกดัง/ไซโล', Logistics: 'ขนส่งและรถห้องเย็น',
  ProvincialAgent: 'CEO จังหวัด AgroLink',
  // ระยะ 4 (grant_provincial_agent_p7.sql)
  SeafoodSupplier: 'ผู้จำหน่ายอาหารทะเล/สัตว์น้ำ', MeatSupplier: 'ผู้จำหน่ายเนื้อสัตว์ (ไก่/หมู)', ProduceSupplier: 'ผู้จำหน่ายผักผลไม้', InsuranceCompany: 'บริษัทประกันภัย', BookingProvider: 'ผู้ให้บริการที่พักและรถเช่า',
};
const LIVE = ['pilot', 'active'];            // เห็นข้อมูลและทำงานได้
const HOLDING = ['pilot', 'active', 'suspended'];
const STATUS_TH = { pilot: 'นำร่อง', active: 'ใช้งาน', suspended: 'ระงับชั่วคราว', ended: 'สิ้นสุด' };
const PAGE_FIELDS = { headline: 120, about: 2000, office_address: 300, phone: 20, email: 120, line_id: 60, facebook_url: 200 };

function httpErr(status, error, extra) {
  const e = new Error(error);
  e.status = status;
  e.body = { error, ...(extra || {}) };
  return e;
}
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());

async function province(c, code) {
  return (await c.query('SELECT province_code, province_name_th, region_th, iso_code, slug FROM registry.province WHERE province_code = $1', [code])).rows[0] || null;
}
async function provinceBySlug(c, slug) {
  return (await c.query('SELECT province_code, province_name_th, region_th, iso_code, slug FROM registry.province WHERE slug = $1', [slug])).rows[0] || null;
}
async function provinceByIso(c, iso) {
  if (!iso) return null;
  return (await c.query('SELECT province_code FROM registry.province WHERE iso_code = $1', [iso])).rows[0] || null;
}

/** เขตของตัวแทน (ยังไม่สิ้นสุด) */
/** จังหวัดที่เปิดโดเมนย่อย (ระยะ 4 · grant_provincial_agent_p8.sql) — ยังไม่รัน p8 = ว่าง */
async function subdomains(c) {
  if (!(await c.query(`SELECT to_regclass('provincial.subdomain') IS NOT NULL AS ok`)).rows[0].ok) return new Set();
  return new Set((await c.query('SELECT province_code FROM provincial.subdomain WHERE enabled')).rows.map((r) => r.province_code));
}
const subdomainUrl = (slug) => require('./provinceSubdomain').url(slug); // eslint-disable-line global-require

async function territories(c, orgId) {
  const sub = await subdomains(c); const mc = await require('./provincialCeo').ready(c); // eslint-disable-line global-require
  return (await c.query(
    `SELECT t.territory_id, t.province_code, t.status, t.contract_no, to_char(t.starts_on, 'YYYY-MM-DD') AS starts_on,
            to_char(t.ends_on, 'YYYY-MM-DD') AS ends_on, p.province_name_th, p.region_th, p.iso_code, p.slug${mc ? ', t.ceo_code, t.scope_label, t.shared_from IS NOT NULL AS shared' : ''}
       FROM provincial.territory t JOIN registry.province p ON p.province_code = t.province_code
      WHERE t.agent_org_id = $1 AND t.status <> 'ended' ORDER BY p.province_name_th`, [orgId],
  )).rows.map((t) => ({ ...t, subdomain_url: sub.has(t.province_code) ? subdomainUrl(t.slug) : null }));
}

/** ตัวเลขรวมของจังหวัด — ใช้ทั้งพอร์ทัลตัวแทน หน้าเว็บสาธารณะ และส่วนกลาง (ไม่มีข้อมูลรายบุคคล) · ceo = เลขเขต นับเฉพาะสมาชิกของ CEO รายนั้น (จังหวัดหลาย CEO) */
async function stats(c, p, ceo = null) {
  const iso = p.iso_code; const args = ceo ? [iso, ceo] : [iso];
  const own = (type, id) => (ceo ? require('./provincialCeo').inTerritory(type, id, '$2') : 'true'); // eslint-disable-line global-require
  const orgs = (await c.query(
    `SELECT org_type, count(*)::int AS total, count(*) FILTER (WHERE kyb_status = 'Verified')::int AS verified,
            count(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS new_30d
       FROM identity.organization WHERE region_code = $1 AND org_type <> 'ProvincialAgent' AND ${own('organization', 'org_id')} GROUP BY org_type ORDER BY 2 DESC`, args,
  )).rows.map((r) => ({ ...r, label: ORG_TYPE_TH[r.org_type] || r.org_type }));
  const farmers = (await c.query(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS new_30d
       FROM identity.farmer WHERE region_code = $1 AND ${own('farmer', 'farmer_id')}`, args,
  )).rows[0];
  const coops = (await c.query(
    `SELECT count(*) FILTER (WHERE status = 'active')::int AS official, count(*) FILTER (WHERE status = 'active' AND org_id IS NOT NULL)::int AS joined
       FROM registry.coop_directory WHERE province_code = $1`, [p.province_code],
  )).rows[0];
  // คำสั่งซื้อในตลาดสินค้าที่ส่งมอบแล้ว ที่ผู้ขายหรือผู้ซื้ออยู่ในจังหวัด
  const orders = (await c.query(
    `SELECT count(*)::int AS orders, COALESCE(sum(o.total_price), 0)::float AS value,
            count(*) FILTER (WHERE o.fulfilled_at >= now() - interval '30 days')::int AS orders_30d,
            COALESCE(sum(o.total_price) FILTER (WHERE o.fulfilled_at >= now() - interval '30 days'), 0)::float AS value_30d
       FROM marketplace.product_order o
       JOIN identity.organization s ON s.org_id = o.org_id
       LEFT JOIN identity.organization b ON b.org_id = o.buyer_org_id
       LEFT JOIN identity.farmer f ON f.farmer_id = o.farmer_id
      WHERE o.status = 'fulfilled' AND ((s.region_code = $1 AND ${own('organization', 's.org_id')}) OR (b.region_code = $1 AND ${own('organization', 'b.org_id')}) OR (f.region_code = $1 AND ${own('farmer', 'f.farmer_id')}))`, args,
  )).rows[0];
  const sum = (k) => orgs.reduce((t, r) => t + r[k], 0);
  return {
    organizations: { total: sum('total'), verified: sum('verified'), new_30d: sum('new_30d'), by_type: orgs },
    farmers, coops, marketplace: orders,
  };
}

/** รหัสลิงก์ชวน 8 ตัว (ไม่มี 0 O 1 I ให้อ่านง่าย) */
function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.randomBytes(8);
  return Array.from(b, (x) => A[x % A.length]).join('');
}
/** memberId = ลิงก์ของพนักงานรายคน (ระยะ 3 · grant_provincial_agent_p3.sql) */
async function createInvite(c, { agentOrgId, provinceCode, label, isDefault = false, by, memberId = null, kind = null, goal = null }) {
  // ช่วง 5 (grant_national_member_m5.sql): ระบุกลุ่มเป้าหมาย = รหัสอ่านออก เช่น MSK-COOP-001 · ยังไม่รัน m5 = รหัสสุ่มแบบเดิม
  const R = require('./referral'); // eslint-disable-line global-require
  if (kind && await R.ready(c)) {
    for (let i = 0; i < 5; i += 1) {
      const code = await R.nextCode(c, provinceCode, kind); if (!code) break; // eslint-disable-line no-await-in-loop
      // eslint-disable-next-line no-await-in-loop
      const r = await c.query(`INSERT INTO provincial.invite (code, agent_org_id, province_code, label, is_default, created_by, member_id, kind, goal) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (code) DO NOTHING RETURNING *`, [code, agentOrgId, provinceCode, label, isDefault, by, memberId, kind, goal]);
      if (r.rows[0]) return r.rows[0];
    }
  }
  for (let i = 0; i < 5; i += 1) {
    const code = newCode();
    const args = [code, agentOrgId, provinceCode, label, isDefault, by];
    if (memberId) args.push(memberId);
    // eslint-disable-next-line no-await-in-loop
    const r = await c.query(
      `INSERT INTO provincial.invite (code, agent_org_id, province_code, label, is_default, created_by${memberId ? ', member_id' : ''})
       VALUES ($1, $2, $3, $4, $5, $6${memberId ? ', $7' : ''})
       ON CONFLICT (code) DO NOTHING RETURNING *`, args,
    );
    if (r.rows[0]) return r.rows[0];
  }
  throw httpErr(500, 'invite_code_failed');
}
/** ลิงก์ของหน้าเว็บจังหวัด (สร้างเมื่อยังไม่มี) */
async function defaultInvite(c, agentOrgId, provinceCode, by) {
  const cur = (await c.query('SELECT * FROM provincial.invite WHERE agent_org_id = $1 AND province_code = $2 AND is_default', [agentOrgId, provinceCode])).rows[0];
  if (cur) return cur;
  return createInvite(c, { agentOrgId, provinceCode, label: 'หน้าเว็บจังหวัด', isDefault: true, by, kind: 'PARTNER' });
}

/**
 * บันทึกผู้ชวนตอนสมัคร (เรียกจาก routes/auth.js ในธุรกรรมของการสมัคร)
 * รหัสไม่ถูกต้อง / ลิงก์ปิดแล้ว / ยังไม่ได้รัน SQL = ข้ามเงียบ ๆ (ไม่ให้การสมัครล้ม)
 */
async function recordReferral(c, subjectType, subjectId, code, regionIso) {
  const k = require('./referral').normalize(code); // eslint-disable-line global-require
  if (!k) return null;
  if (!(await c.query("SELECT to_regclass('provincial.invite') IS NOT NULL AS ok")).rows[0].ok) return null;
  const inv = (await c.query(
    `SELECT i.invite_id, i.agent_org_id FROM provincial.invite i
      WHERE i.code = $1 AND ${require('./referral').USABLE}`, [k], // eslint-disable-line global-require
  )).rows[0];
  if (!inv) return null;
  const p = await provinceByIso(c, regionIso);
  return (await c.query(
    `INSERT INTO provincial.referral (subject_type, subject_id, invite_id, agent_org_id, province_code) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (subject_type, subject_id) DO NOTHING RETURNING referral_id`,
    [subjectType, subjectId, inv.invite_id, inv.agent_org_id, p ? p.province_code : null],
  )).rows[0] || null;
}

/** เนื้อหาหน้าเว็บจังหวัด: ตัดช่องว่าง จำกัดความยาว ตรวจอีเมล/ลิงก์ */
/**
 * เนื้อหาหน้าเว็บจังหวัด (ร่าง) · prev = ร่างเดิม (เก็บภาพปกไว้ — ภาพปกเปลี่ยนผ่าน POST /agent/page/cover เท่านั้น)
 * ระยะ 3 ส่วนที่ 2: ข่าว/กิจกรรม news[] สูงสุด 10 รายการ { date, title, body?, url? }
 */
const NEWS_MAX = 10;

function visiblePosts(list, now = Date.now()) {
  const today = new Date(now + 7 * 3600000).toISOString().slice(0, 10);
  return (list || []).filter(n => (!n.until || n.until >= today)
    && (n.kind !== 'urgent' || Boolean(n.until))
    && (n.kind !== 'event' || (n.until || n.date) >= today));
}

function cleanNews(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > NEWS_MAX) throw httpErr(400, 'invalid_input', { field: 'news', max: NEWS_MAX });
  return list.map((n, i) => {
    const item = { date: str(n && n.date), title: str(n && n.title), body: str(n && n.body), url: str(n && n.url) };
    const kind = str(n.kind) || 'news';
    const until = str(n.until);
    const validDay = (day) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
    if (!validDay(item.date)) throw httpErr(400, 'invalid_input', { field: 'news', index: i, part: 'date' });
    if (!['news', 'product', 'urgent', 'transport', 'event'].includes(kind)) throw httpErr(400, 'invalid_input', { field: 'news', index: i, part: 'kind' });
    if (kind !== 'news') item.kind = kind;
    if ((kind === 'urgent' && !until) || (until && (!validDay(until) || until < item.date))) {
      throw httpErr(400, 'invalid_input', { field: 'news', index: i, part: 'until' });
    }
    if (until) item.until = until;
    if (item.title.length < 2 || item.title.length > 120) throw httpErr(400, 'invalid_input', { field: 'news', index: i, part: 'title' });
    if (item.body.length > 1000) throw httpErr(400, 'invalid_input', { field: 'news', index: i, part: 'body' });
    if (item.url && (item.url.length > 300 || !/^https:\/\/[^\s]+$/.test(item.url))) throw httpErr(400, 'invalid_input', { field: 'news', index: i, part: 'url' });
    if (!item.body) delete item.body;
    if (!item.url) delete item.url;
    return item;
  }).sort((a, b) => b.date.localeCompare(a.date));
}
const COVER_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const FEATURED_MAX = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** สมาชิกเด่น: รายการ org_id ไม่ซ้ำ ≤ 12 (ตรวจความยินยอม/จังหวัดใน route) */
function cleanFeatured(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > FEATURED_MAX || !list.every((x) => UUID.test(String(x)))) throw httpErr(400, 'invalid_input', { field: 'featured', max: FEATURED_MAX });
  return [...new Set(list.map((x) => String(x).toLowerCase()))];
}
/**
 * องค์กรในจังหวัดที่ยินยอมแสดงชื่อบนหน้าเว็บจังหวัด (ระยะ 4 · grant_provincial_agent_p6.sql) — ผ่าน KYB · ไม่รวมตัวแทน
 * ids = เฉพาะรายการนี้ (คงลำดับ) · ยังไม่รัน p6 = []
 */
async function consenting(c, iso, { ids = null, limit = 200, territoryId = null } = {}) {
  if (!(await c.query(`SELECT to_regclass('provincial.listing_consent') IS NOT NULL AS ok`)).rows[0].ok) return [];
  const rows = (await c.query(
    `SELECT o.org_id, o.org_name, o.org_type, o.district_code, lc.tagline
       FROM provincial.listing_consent lc JOIN identity.organization o ON o.org_id = lc.org_id
      WHERE lc.consented AND o.region_code = $1 AND o.kyb_status = 'Verified' AND o.org_type <> 'ProvincialAgent'
        AND ($2::uuid[] IS NULL OR o.org_id = ANY($2::uuid[]))
      ${territoryId ? 'AND ' + require('./provincialCeo').inTerritory('organization','o.org_id','$4') : ''}
      ORDER BY o.org_name LIMIT $3`, territoryId ? [iso, ids, limit, territoryId] : [iso, ids, limit],
  )).rows.map((r) => ({ ...r, org_type_th: ORG_TYPE_TH[r.org_type] || r.org_type }));
  if (!ids) return rows;
  const by = new Map(rows.map((r) => [r.org_id, r]));
  return ids.map((x) => by.get(x)).filter(Boolean);
}
const COVER_MAX = 3 * 1024 * 1024;

function cleanPage(b, prev = {}) {
  const out = {};
  for (const [k, max] of Object.entries(PAGE_FIELDS)) {
    const v = str(b && b[k]);
    if (v.length > max) throw httpErr(400, 'invalid_input', { field: k, max });
    if (v) out[k] = v;
  }
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw httpErr(400, 'invalid_input', { field: 'email' });
  if (out.phone && !/^\+?[0-9\s-]{9,20}$/.test(out.phone)) throw httpErr(400, 'invalid_input', { field: 'phone' });
  if (out.facebook_url && !/^https:\/\/[^\s]+$/.test(out.facebook_url)) throw httpErr(400, 'invalid_input', { field: 'facebook_url' });
  const news = cleanNews(b && b.news);
  if (news.length) out.news = news;
  const featured = cleanFeatured(b && b.featured);
  if (featured.length) out.featured = featured;
  if (prev?.logo_file_id && !b?.remove_logo) out.logo_file_id = prev.logo_file_id;
  if (prev && prev.cover_file_id && !(b && b.remove_cover)) out.cover_file_id = prev.cover_file_id;
  return out;
}

/** บันทึกภาพปกหน้าเว็บจังหวัดลง storage.file_object (เจ้าของไฟล์ = ผู้ใช้ที่อัปโหลด) · คืน file_id */
async function saveCover(c, subject, body) {
  // eslint-disable-next-line global-require
  const objectStorage = require('./storage');
  const ct = str(body && body.content_type);
  if (!COVER_TYPES.includes(ct)) throw httpErr(400, 'invalid_input', { field: 'content_type' });
  let buffer;
  try { buffer = objectStorage.decodeBase64Payload(str(body && body.file_base64), ct); } catch (e) { throw httpErr(400, 'invalid_input', { field: 'file', reason: e.message }); }
  if (buffer.length > COVER_MAX) throw httpErr(413, 'file_too_large', { max: COVER_MAX });
  const name = str(body && body.filename).slice(0, 120) || `cover.${ct.split('/')[1]}`;
  const saved = await objectStorage.saveFile(buffer, { originalFilename: name, contentType: ct });
  return (await c.query(
    `INSERT INTO storage.file_object (owner_subject_type, owner_subject_id, purpose, original_filename, content_type, byte_size, sha256_hash, storage_path, uploaded_by)
     VALUES ($1, $2, 'province_cover', $3, $4, $5, $6, $7, $8) RETURNING file_id`,
    [subject.subjectType, subject.subjectId, name, ct, saved.byteSize, saved.sha256Hash, saved.storagePath, `${subject.subjectType}:${subject.subjectId}`],
  )).rows[0].file_id;
}
/** ส่งไฟล์ภาพ (ใช้เฉพาะภาพปกที่อ้างจากหน้าเว็บจังหวัด) */
async function sendImage(c, res, fileId, cache = 'private, max-age=60') {
  // eslint-disable-next-line global-require
  const objectStorage = require('./storage');
  const f = /^[0-9a-f-]{36}$/i.test(String(fileId || '')) ? (await c.query('SELECT content_type, storage_path FROM storage.file_object WHERE file_id = $1', [fileId])).rows[0] : null;
  if (!f || !COVER_TYPES.includes(f.content_type)) throw httpErr(404, 'cover_not_found');
  const buf = await objectStorage.readFile(f.storage_path);
  res.set('Content-Type', f.content_type);
  res.set('Cache-Control', cache);
  res.set('X-Content-Type-Options', 'nosniff');
  return buf;
}

module.exports = {
  saveCover, sendImage, subdomains, subdomainUrl,
  ORG_TYPE_TH, LIVE, HOLDING, STATUS_TH, PAGE_FIELDS, httpErr, str,
  province, provinceBySlug, provinceByIso, territories, stats, newCode, createInvite, defaultInvite, recordReferral, cleanPage, cleanNews, visiblePosts,
  NEWS_MAX, COVER_TYPES, COVER_MAX, FEATURED_MAX, cleanFeatured, consenting,
};
