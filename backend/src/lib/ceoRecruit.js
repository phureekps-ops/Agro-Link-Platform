/**
 * คัดเลือก CEO จังหวัด ช่วง 1 (db/grant_ceo_recruitment_rc1.sql · SDS CEO Recruitment & Appointment v1.0)
 *   ใบประกาศ Academy = ผ่านหลักสูตรเท่านั้น ไม่ให้สิทธิ์ใด · สถานะใบสมัครแยกจากการมอบเขต (provincial.territory)
 *   draft → submitted → in_review → needs_info ↩ | interview → decision_pending → approved | waitlisted | rejected · ผู้สมัครถอนเอง = withdrawn
 *   ทุกคำสั่งตรวจผู้ทำ สถานะเดิม และ version · บันทึกประวัติในธุรกรรมเดียวกัน · บันทึกภายในไม่ส่งให้ผู้สมัคร
 *   ลงมติทีละใบต่อจังหวัด: ทุกจังหวัดมี CEO ได้หลายราย รายแรกดูแลทั้งจังหวัด รายต่อไปต้องมีขอบเขตที่ไม่ซ้อน
 */
const PV = require('./provincial');
const CEO = require('./provincialCeo');
const CAT = require('./memberCatalog');
const WN = require('./workNotify');

const A2 = () => require('./ceoAppointment'); // ช่วง 2: สัญญา คำสั่งแต่งตั้ง และแผน 90 วัน // eslint-disable-line global-require
const { str } = PV; const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); }; const bad = (field, extra = {}) => fail(400, 'invalid_input', { field, ...extra });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; const DATE_RE = /^\d{4}-\d{2}-\d{2}$/; const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/; const PHONE_RE = /^\+?[0-9\s-]{9,20}$/;
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const STATUS_TH = { draft: 'ฉบับร่าง', submitted: 'ยื่นแล้ว รอรับเรื่อง', in_review: 'กำลังตรวจ', needs_info: 'รอผู้สมัครแก้ข้อมูล', interview: 'นัดสัมภาษณ์', decision_pending: 'รอมติ', approved: 'ผ่านการคัดเลือก', waitlisted: 'บัญชีสำรอง', rejected: 'ไม่ผ่านการคัดเลือก', withdrawn: 'ถอนใบสมัคร', contract_pending: 'รอลงนามสัญญา', signed: 'ลงนามครบ', appointed: 'แต่งตั้งแล้ว' };
/** สถานะที่กันพื้นที่ไว้แล้ว */
const HOLDS = ['approved', 'contract_pending', 'signed'];
const EDITABLE = ['draft', 'needs_info']; const SECTIONS = ['profile', 'scope', 'experience', 'plan', 'files'];
/** ประกาศการใช้ข้อมูลที่ผู้สมัครต้องรับทราบ — แก้ข้อความแล้วต้องเปลี่ยนรุ่น */
const NOTICE = { version: 'ceo-2026-12', lines: ['AgroLink ใช้ข้อมูลและเอกสารในใบสมัครนี้เพื่อตรวจคุณสมบัติ สัมภาษณ์ และพิจารณาแต่งตั้ง CEO จังหวัดเท่านั้น', 'ผู้เห็นข้อมูลคือเจ้าหน้าที่ที่รับผิดชอบใบสมัครและผู้มีอำนาจลงมติ ระบบบันทึกทุกครั้งที่มีผู้เปิดเอกสาร', 'เมื่อใบสมัครปิดโดยไม่ได้รับแต่งตั้ง ระบบลบไฟล์เอกสารตามระยะเก็บที่แจ้งไว้ในหน้านี้', 'ใบประกาศและการยื่นใบสมัครไม่ใช่การรับรองว่าจะได้รับแต่งตั้ง'] };
const DOCS = { id_doc: { th: 'หลักฐานยืนยันตัวตนของผู้สมัคร', max: 1 }, company_cert: { th: 'หนังสือรับรองนิติบุคคลหรือองค์กร', max: 1 }, signer_doc: { th: 'หลักฐานอำนาจของผู้แทน', max: 1 }, proof: { th: 'หลักฐานประสบการณ์หรือเครือข่าย (ไม่บังคับ)', max: 5 } };
const NEED_DOCS = { person: ['id_doc'], juristic: ['company_cert', 'signer_doc'] };
const METRICS = { coops: ['สหกรณ์เริ่มใช้งาน', 'แห่ง'], buyers: ['ร้านค้าที่สั่งซื้อสำเร็จ', 'ร้าน'], trucks: ['รถที่วิ่งงานสำเร็จ', 'คัน'], members: ['สมาชิกใหม่ที่ทำรายการแรก', 'ราย'], other: ['อื่น ๆ', ''] };
const SERVICES = [['fresh', 'ตลาดอาหารสดและผลไม้'], ['input', 'ปุ๋ยและปัจจัยการผลิต'], ['transport', 'ขนส่งและคิวรถ'], ['machinery', 'เครื่องจักรและโดรน'], ['rice', 'รวบรวมข้าวและพืชไร่'], ['container', 'เปิดท้ายตู้และจัดซื้อรวม']];
const SERVICE_KEYS = SERVICES.map(([k]) => k);

const isReady = async (c) => (await c.query(`SELECT to_regclass('provincial.ceo_application') IS NOT NULL AS ok`)).rows[0].ok;
const need = async (c) => { if (!(await isReady(c))) fail(503, 'recruit_not_ready'); };
const setting = async (c) => (await c.query('SELECT keep_days, contact, updated_by, updated_at FROM provincial.ceo_setting WHERE id = 1')).rows[0];

// ------------------------------------------------------------------ ผู้สมัครและใบประกาศ
const WHO = {
  farmer: 'SELECT full_name AS name, phone, NULL::text AS email FROM identity.farmer WHERE farmer_id = $1', organization: 'SELECT org_name AS name, tax_id, notify_email AS email, NULL::text AS phone FROM identity.organization WHERE org_id = $1',
  organization_member: `SELECT full_name AS name, NULL::text AS phone, NULL::text AS email FROM identity.organization_member WHERE member_id = $1 AND status = 'Active'`,
};
async function who(c, me) {
  if (!WHO[me.type]) fail(403, 'applicant_account_required'); const w = (await c.query(WHO[me.type], [me.id])).rows[0]; if (!w) fail(403, 'applicant_account_required');
  for (const r of (await c.query(`SELECT kind, value FROM authn.login_identity WHERE subject_type = $1 AND subject_id = $2 AND revoked_at IS NULL AND kind IN ('phone', 'email') ORDER BY last_used_at DESC NULLS LAST`, [me.type, me.id])).rows) if (!w[r.kind]) w[r.kind] = r.value;
  return w;
}
/** ใบประกาศของบัญชีนี้ · session ผู้สมัครเห็นเฉพาะแถวของตน (RLS) · null = ยังไม่ผ่าน */
async function certificate(c, me) {
  if (!(await c.query(`SELECT to_regclass('public.nextgen77_learning') IS NOT NULL AS ok`)).rows[0].ok) return { academy: false, done: 0, certificate: null };
  const r = (await c.query('SELECT done, score, certificate, issued, learner FROM public.nextgen77_learning WHERE kind = $1 AND owner_id = $2', [me.type, me.id])).rows[0]; return { academy: true, done: r ? r.done : 0, certificate: r && r.certificate ? { id: r.certificate, issued: r.issued, score: r.score, learner: r.learner } : null };
}
const needCert = async (c, me) => { const s = await certificate(c, me); if (!s.academy) fail(503, 'academy_unavailable'); if (!s.certificate) fail(409, 'certificate_required', { done: s.done }); return s.certificate; };

// ------------------------------------------------------------------ รอบรับสมัคร
const ROUND = `r.round_id, r.name, r.provinces, to_char(r.closes_on, 'YYYY-MM-DD') AS closes_on, r.status, r.note`; const LIVE_ROUND = `r.status = 'open' AND (r.closes_on IS NULL OR r.closes_on >= (now() AT TIME ZONE 'Asia/Bangkok')::date)`;
const openRounds = async (c) => (await c.query(`SELECT ${ROUND} FROM provincial.ceo_round r WHERE ${LIVE_ROUND} ORDER BY r.created_at`)).rows;
/** จังหวัดที่เปิดรับ พร้อมผู้ดูแลปัจจุบัน — ทุกจังหวัดมี CEO ได้หลายราย จังหวัดที่มีแล้วสมัครเพิ่มได้ */
async function options(c) {
  const rounds = await openRounds(c); const provinces = (await c.query('SELECT province_code, iso_code, province_name_th AS name, region_th AS region FROM registry.province ORDER BY province_name_th')).rows; const many = await CEO.multiSet(c); const all = await CEO.ceos(c);
  return { rounds: rounds.map(({ provinces: only, ...r }) => ({ ...r, provinces: provinces.filter((p) => !only.length || only.includes(p.province_code)).map((p) => { const now = all.filter((t) => t.province_code === p.province_code); const multi = now.length > 0 || many.has(p.province_code); return { ...p, multi, taken: false, ceos: now.length, areas: multi ? now.map((t) => t.scope_label || t.scopes.map((s) => s.label).join(' ')).filter(Boolean) : [] }; }) })),
    businesses: CAT.BUSINESS.map((b) => ({ code: b.code, th: b.th })), services: SERVICES, metrics: METRICS, docs: DOCS, need_docs: NEED_DOCS, notice: { ...NOTICE, keep_days: (await setting(c)).keep_days } };
}

// ------------------------------------------------------------------ ใบสมัคร
const COLS = `a.*, p.province_name_th AS province, p.iso_code, r.name AS round_name`; const FROM = 'FROM provincial.ceo_application a JOIN registry.province p USING (province_code) JOIN provincial.ceo_round r USING (round_id)';
async function find(c, id, { me = null, lock = false } = {}) {
  if (!UUID_RE.test(str(id))) fail(404, 'application_not_found'); if (lock) await c.query('SELECT 1 FROM provincial.ceo_application WHERE app_id = $1 FOR UPDATE', [id]);
  const a = (await c.query(`SELECT ${COLS} ${FROM} WHERE a.app_id = $1 AND ($2::text IS NULL OR (a.subject_type = $2 AND a.subject_id = $3))`, [id, me && me.type, me && me.id])).rows[0]; if (!a) fail(404, 'application_not_found'); return a;
}
const sameVersion = (a, b) => { if (!Number.isInteger(Number(b.version)) || Number(b.version) !== a.version) fail(409, 'version_conflict', { version: a.version }); };
const log = (c, a, e) => c.query('INSERT INTO provincial.ceo_app_event (app_id, action, from_status, to_status, message, internal, actor, by_hq) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [a.app_id, e.action, a.status, e.to || a.status, e.message || null, e.internal || null, e.actor, Boolean(e.hq)]);
/** เปลี่ยนสถานะหรือค่าของใบสมัครพร้อมประวัติ · set = { คอลัมน์: ค่า } */
async function move(c, a, e, set = {}) {
  const v = { ...set, ...(e.to ? { status: e.to } : {}) }; const keys = Object.keys(v);
  await c.query(`UPDATE provincial.ceo_application SET ${keys.map((k, i) => `${k} = $${i + 2}, `).join('')}${e.to && e.to !== a.status ? 'status_since = now(), ' : ''}version = version + 1, updated_at = now() WHERE app_id = $1`, [a.app_id, ...keys.map((k) => v[k])]); if (e.action) await log(c, a, e);
}
/** แจ้งผู้สมัคร (LINE/อีเมลที่ผูกไว้) · หน้าใบสมัครแสดงข้อความเดียวกันเสมอ */
const tell = (c, a, title, body) => WN.add(c, { org: a.subject_type === 'organization' ? a.subject_id : null, farmer: a.subject_type === 'farmer' ? a.subject_id : null }, { kind: 'ceo_application', id: a.app_id }, title, body, `/nextgen77/apply/?id=${a.app_id}`);

async function create(c, me, b) {
  const cert = await needCert(c, me); const w = await who(c, me); const kind = str(b.kind); if (!NEED_DOCS[kind]) bad('kind'); const p = await PV.province(c, str(b.province_code)); if (!p) bad('province_code');
  const had = (await c.query(`SELECT app_id FROM provincial.ceo_application WHERE subject_type = $1 AND subject_id = $2 AND province_code = $3 AND status NOT IN ('rejected', 'withdrawn', 'appointed')`, [me.type, me.id, p.province_code])).rows[0]; if (had) return { id: had.app_id, existing: true };
  const r = (await openRounds(c)).find((x) => x.round_id === str(b.round_id)); if (!r) fail(409, 'round_closed'); if (r.provinces.length && !r.provinces.includes(p.province_code)) bad('province_code');
  if ((await c.query(`SELECT 1 FROM provincial.territory WHERE province_code = $1 AND status <> 'ended' AND ($2 = 'organization' AND agent_org_id = $3)`, [p.province_code, me.type, me.id])).rows[0]) fail(409, 'already_ceo');
  const last = (await c.query('SELECT app_id FROM provincial.ceo_application WHERE subject_type = $1 AND subject_id = $2 AND province_code = $3 ORDER BY created_at DESC LIMIT 1', [me.type, me.id, p.province_code])).rows[0];
  const data = { profile: { ...(w.phone ? { phone: w.phone } : {}), ...(w.email ? { email: w.email } : {}), ...(kind === 'juristic' && me.type === 'organization' ? { org_name: w.name, reg_no: w.tax_id || '' } : {}) }, scope: {}, experience: {}, plan: { services: [], items: [] } };
  const row = (await c.query(`INSERT INTO provincial.ceo_application (round_id, province_code, subject_type, subject_id, applicant_name, kind, certificate, previous_id, data) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING app_id`, [r.round_id, p.province_code, me.type, me.id, w.name, kind, cert.id, last ? last.app_id : null, data])).rows[0];
  if (!row) return { id: (await c.query(`SELECT app_id FROM provincial.ceo_application WHERE subject_type = $1 AND subject_id = $2 AND province_code = $3 AND status NOT IN ('rejected', 'withdrawn', 'appointed')`, [me.type, me.id, p.province_code])).rows[0].app_id, existing: true };
  await log(c, { app_id: row.app_id, status: 'draft' }, { action: 'created', actor: actorOf(me) }); return { id: row.app_id, existing: false };
}
const actorOf = (me) => `${me.type}:${me.id}`;

const line = (v, max, field) => { const s = str(v).replace(/\s+/g, ' '); if (s.length > max) bad(field, { max }); return s; }; const para = (v, max, field) => { const s = str(v); if (s.length > max) bad(field, { max }); return s; };
const count = (v, field, max = 1e6) => { if (v === undefined || v === null || str(v) === '') return null; const n = Number(str(v).replace(/,/g, '')); if (!Number.isInteger(n) || n < 0 || n > max) bad(field); return n; }; const pickList = (v, field, max, ok) => { if (v === undefined || v === null) return []; if (!Array.isArray(v)) bad(field); const l = [...new Set(v.map((x) => str(x).replace(/\s+/g, ' ')).filter(Boolean))]; if (l.length > max || l.some((x) => !ok(x))) bad(field); return l; };
/** ฉบับร่าง: รับข้อมูลไม่ครบได้ ตรวจเฉพาะชนิดและความยาว */
const CLEAN = {
  profile: (b) => { const o = {}; for (const [k, max] of [['phone', 20], ['email', 120], ['org_name', 200], ['reg_no', 30], ['signer', 120], ['signer_position', 80]]) if (str(b[k])) o[k] = line(b[k], max, k); if (o.phone && !PHONE_RE.test(o.phone)) bad('phone'); if (o.email && !EMAIL_RE.test(o.email)) bad('email'); return o; },
  scope: (b, a) => ({ districts: pickList(b.districts, 'districts', 60, (x) => /^TH-\d{2}-\d{2}$/.test(x) && x.startsWith(`${a.iso_code}-`)), markets: pickList(b.markets, 'markets', 20, (x) => x.length >= 2 && x.length <= 120), businesses: pickList(b.businesses, 'businesses', 20, (x) => CAT.BY_CODE.has(x)), customers: para(b.customers, 500, 'customers'), standby: b.standby === true }),
  experience: (b) => ({ business: line(b.business, 200, 'business'), position: line(b.position, 120, 'position'), years: count(b.years, 'years', 80), team: count(b.team, 'team', 1e5), coops: count(b.coops, 'coops'), shops: count(b.shops, 'shops'), factories: count(b.factories, 'factories'), trucks: count(b.trucks, 'trucks'), story: para(b.story, 2000, 'story') }),
  plan: (b) => { const items = b.items === undefined ? [] : b.items; if (!Array.isArray(items) || items.length > 10) bad('items'); return { services: pickList(b.services, 'services', SERVICE_KEYS.length, (x) => SERVICE_KEYS.includes(x)), items: items.map((x, i) => { const at = (f) => `items.${i}.${f}`; const metric = str(x && x.metric); if (!METRICS[metric]) bad(at('metric')); return { metric, label: metric === 'other' ? line(x.label, 120, at('label')) : METRICS[metric][0], unit: metric === 'other' ? line(x.unit, 30, at('unit')) : METRICS[metric][1], base: count(x.base, at('base')) ?? 0, d30: count(x.d30, at('d30')), d60: count(x.d60, at('d60')), d90: count(x.d90, at('d90')), how: para(x.how, 500, at('how')), owner: line(x.owner, 120, at('owner')) }; }) }; },
};
/** ช่องที่ยังขาดก่อนยื่น [{ section, field }] เรียงตามลำดับหน้าจอ */
function missing(a, files) {
  const d = a.data; const out = []; const miss = (section, field) => out.push({ section, field }); const p = d.profile || {}; const s = d.scope || {}; const e = d.experience || {}; const pl = d.plan || {};
  for (const k of ['phone', 'email', ...(a.kind === 'juristic' ? ['org_name', 'reg_no', 'signer'] : [])]) if (!p[k]) miss('profile', k); if (!(s.districts || []).length && !(s.markets || []).length && !(s.businesses || []).length && !s.customers) miss('scope', 'scope');
  if (!e.business) miss('experience', 'business'); if (!e.position) miss('experience', 'position'); if (e.years === null || e.years === undefined) miss('experience', 'years'); if (e.team === null || e.team === undefined) miss('experience', 'team'); if (!e.story || e.story.length < 20) miss('experience', 'story');
  for (const k of NEED_DOCS[a.kind]) if (!files.some((f) => f.kind === k && ['new', 'ok'].includes(f.state))) miss('files', k); if (files.some((f) => f.kind === 'proof' && f.state === 'returned')) miss('files', 'proof');
  if (!(pl.services || []).length) miss('plan', 'services'); if (!(pl.items || []).length) miss('plan', 'items');
  (pl.items || []).forEach((x, i) => { for (const k of ['label', 'unit', 'd30', 'd60', 'd90', 'how', 'owner']) if (x[k] === null || x[k] === undefined || x[k] === '') miss('plan', `items.${i}.${k}`); if (x.d30 !== null && x.d60 !== null && x.d90 !== null && !(x.base <= x.d30 && x.d30 <= x.d60 && x.d60 <= x.d90)) miss('plan', `items.${i}.order`); }); return out;
}
const canEdit = (a, section) => { if (!EDITABLE.includes(a.status)) fail(409, 'application_locked', { status: a.status }); if (a.status === 'needs_info' && !a.ask.sections.includes(section)) fail(409, 'section_locked', { sections: a.ask.sections }); };
async function save(c, me, id, b) {
  const a = await find(c, id, { me, lock: true }); sameVersion(a, b); const src = b.data || {}; const keys = Object.keys(CLEAN).filter((k) => src[k] !== undefined); if (!keys.length) bad('data'); const data = { ...a.data };
  for (const k of keys) { canEdit(a, k); if (!src[k] || typeof src[k] !== 'object') bad(k); data[k] = CLEAN[k](src[k], a); }
  await move(c, a, {}, { data }); return view(c, id, { me });
}
async function submit(c, me, id, b) {
  const a = await find(c, id, { me, lock: true }); if (a.status === 'submitted') return view(c, id, { me }); // กดซ้ำหรือเน็ตหลุด: คืนใบรับเดิม
  if (!EDITABLE.includes(a.status)) fail(409, 'application_locked', { status: a.status }); sameVersion(a, b); if (b.ack !== true) bad('ack'); if (str(b.notice_version) !== NOTICE.version) fail(409, 'notice_changed', { version: NOTICE.version });
  const cert = await needCert(c, me); if (a.status === 'draft' && !(await openRounds(c)).some((r) => r.round_id === a.round_id)) fail(409, 'round_closed'); const m = missing(a, await files(c, id)); if (m.length) fail(422, 'incomplete', { missing: m });
  const rev = a.revision + 1; await c.query('INSERT INTO provincial.ceo_app_revision (app_id, revision, data, notice_version, submitted_by) VALUES ($1, $2, $3, $4, $5)', [id, rev, a.data, NOTICE.version, actorOf(me)]);
  await move(c, a, { action: rev === 1 ? 'submitted' : 'resubmitted', to: 'submitted', actor: actorOf(me) }, { revision: rev, submitted_at: a.submitted_at || new Date(), ask: null, certificate: cert.id }); if (rev === 1) await tell(c, a, 'รับใบสมัคร CEO จังหวัดแล้ว', `เลขรับ ${a.ref} จังหวัด${a.province} ติดตามสถานะได้ในระบบ`); return view(c, id, { me });
}
async function withdraw(c, me, id, b) {
  const a = await find(c, id, { me, lock: true }); if (a.status === 'withdrawn') return view(c, id, { me }); if (['rejected', 'signed', 'appointed'].includes(a.status)) fail(409, 'application_locked', { status: a.status }); sameVersion(a, b); const reason = line(b.reason, 500, 'reason');
  await c.query(`UPDATE provincial.ceo_app_meeting SET status = 'cancelled', updated_at = now() WHERE app_id = $1 AND status IN ('offered', 'confirmed', 'change_asked')`, [id]); await move(c, a, { action: 'withdrawn', to: 'withdrawn', message: reason || null, actor: actorOf(me) }, { ask: null }); await A2().dropContract(c, a, actorOf(me)); return view(c, id, { me });
}

// ------------------------------------------------------------------ เอกสาร
const FILE_COLS = `f.doc_id, f.kind, f.state, f.reason, f.reviewed_at, f.purged_at IS NOT NULL AS purged, f.created_at, o.original_filename AS name, o.content_type, o.byte_size::int AS bytes`;
const files = async (c, id, all = false) => (await c.query(`SELECT ${FILE_COLS}${all ? ', f.reviewed_by' : ''} FROM provincial.ceo_app_file f JOIN storage.file_object o USING (file_id) WHERE f.app_id = $1 AND ($2 OR f.state NOT IN ('replaced', 'removed')) ORDER BY f.created_at`, [id, all])).rows;
const MAGIC = { 'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, 'image/png': (b) => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', 'application/pdf': (b) => b.subarray(0, 5).toString() === '%PDF-' }; const MAX_FILE = 3.5 * 1024 * 1024;
/** ตรวจชนิดจากเนื้อไฟล์จริง และไม่รับ PDF ที่มีสคริปต์ เปิดโปรแกรม ไฟล์แนบ หรือล็อกรหัส */
function checkFile(buf, ct) { if (!MAGIC[ct] || !MAGIC[ct](buf)) fail(400, 'invalid_file'); if (buf.length > MAX_FILE) fail(413, 'file_too_large'); if (ct === 'application/pdf' && /\/(JavaScript|JS|Launch|EmbeddedFile|RichMedia|Encrypt)\b/.test(buf.toString('latin1'))) fail(400, 'unsafe_file'); }
async function addFile(c, me, id, b) {
  const S = require('./storage'); const a = await find(c, id, { me, lock: true }); canEdit(a, 'files'); const kind = str(b.kind); if (!DOCS[kind] || (kind !== 'proof' && !NEED_DOCS[a.kind].includes(kind))) bad('kind'); // eslint-disable-line global-require
  const ct = str(b.content_type); let buf; try { buf = S.decodeBase64Payload(str(b.file_base64), ct); } catch (e) { fail(e.message === 'file_too_large' ? 413 : 400, e.message === 'file_too_large' ? 'file_too_large' : 'invalid_file'); } checkFile(buf, ct); const live = (await files(c, id)).filter((f) => f.kind === kind); if (DOCS[kind].max > 1 && live.length >= DOCS[kind].max) fail(409, 'too_many_files', { max: DOCS[kind].max });
  if ((await c.query('SELECT count(*)::int AS n FROM provincial.ceo_app_file WHERE app_id = $1', [id])).rows[0].n >= 40) fail(409, 'too_many_files', { max: 40 });
  const name = str(b.filename).replace(/[\\/\r\n]/g, '_').slice(0, 120) || kind; const s = await S.saveFile(buf, { originalFilename: name, contentType: ct });
  const f = (await c.query(`INSERT INTO storage.file_object (owner_subject_type, owner_subject_id, purpose, original_filename, content_type, byte_size, sha256_hash, storage_path, uploaded_by) VALUES ($1, $2, 'ceo_application', $3, $4, $5, $6, $7, $8) RETURNING file_id`, [me.type, me.id, name, ct, s.byteSize, s.sha256Hash, s.storagePath, actorOf(me)])).rows[0].file_id;
  if (DOCS[kind].max === 1) await c.query(`UPDATE provincial.ceo_app_file SET state = 'replaced' WHERE app_id = $1 AND kind = $2 AND state IN ('new', 'ok', 'returned')`, [id, kind]); await c.query('INSERT INTO provincial.ceo_app_file (app_id, kind, file_id) VALUES ($1, $2, $3)', [id, kind, f]); await move(c, a, {}); return view(c, id, { me });
}
async function dropFile(c, me, id, doc) { const a = await find(c, id, { me, lock: true }); canEdit(a, 'files'); if (!UUID_RE.test(str(doc)) || !(await c.query(`UPDATE provincial.ceo_app_file SET state = 'removed' WHERE app_id = $1 AND doc_id = $2 AND state IN ('new', 'ok', 'returned')`, [id, doc])).rowCount) fail(404, 'file_not_found'); await move(c, a, {}); return view(c, id, { me }); }
async function readFile(c, id, doc, opt = {}) {
  await find(c, id, opt); const f = UUID_RE.test(str(doc)) ? (await c.query('SELECT f.purged_at, o.content_type, o.storage_path FROM provincial.ceo_app_file f JOIN storage.file_object o USING (file_id) WHERE f.app_id = $1 AND f.doc_id = $2', [id, doc])).rows[0] : null; if (!f) fail(404, 'file_not_found'); if (f.purged_at) fail(410, 'file_purged');
  return { type: f.content_type, buf: await require('./storage').readFile(f.storage_path) }; // eslint-disable-line global-require
}

// ------------------------------------------------------------------ นัดสัมภาษณ์ (ผู้สมัคร)
const MEET = `meeting_id, slots, minutes, place, starts_at, status, change_note`;
const liveMeeting = async (c, id) => (await c.query(`SELECT ${MEET} FROM provincial.ceo_app_meeting WHERE app_id = $1 AND status IN ('offered', 'confirmed', 'change_asked')`, [id])).rows[0] || null;
async function answer(c, me, id, b) {
  const a = await find(c, id, { me, lock: true }); const m = await liveMeeting(c, id); if (a.status !== 'interview' || !m) fail(409, 'no_meeting'); sameVersion(a, b);
  if (str(b.action) === 'ask') { const note = line(b.note, 500, 'note'); if (note.length < 5) bad('note'); await c.query(`UPDATE provincial.ceo_app_meeting SET status = 'change_asked', change_note = $2, starts_at = NULL, updated_at = now() WHERE meeting_id = $1`, [m.meeting_id, note]); await move(c, a, { action: 'meeting_change', message: note, actor: actorOf(me) }); return view(c, id, { me }); }
  if (str(b.action) !== 'confirm') bad('action'); const at = m.slots.find((s) => +s === +new Date(b.at)); if (!at || m.status !== 'offered') fail(409, 'slot_gone'); if (+at < Date.now()) fail(409, 'slot_gone');
  await c.query(`UPDATE provincial.ceo_app_meeting SET status = 'confirmed', starts_at = $2, updated_at = now() WHERE meeting_id = $1`, [m.meeting_id, at]); await move(c, a, { action: 'meeting_confirmed', message: thTime(at), actor: actorOf(me) }); return view(c, id, { me });
}
const thTime = (v) => new Date(v).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short' });

// ------------------------------------------------------------------ ส่วนกลาง
/** who = { id, name, owner, email } · ไม่มีบัญชีรายบุคคล (รหัสกลางเดิม) = owner */
const PENDING = ['submitted', 'in_review', 'needs_info', 'interview', 'decision_pending', 'waitlisted'];
const mineOnly = (a, x) => { if (!x.owner && a.reviewer_id !== x.id) fail(403, 'not_assigned'); };
/** กรรมการหรือเจ้าหน้าที่พิจารณาใบสมัครของตนเองไม่ได้ */
const notSelf = (a, x) => { const e = str((a.data.profile || {}).email).toLowerCase(); if (x.email && e && e === x.email.toLowerCase()) fail(403, 'own_application'); };
const at = (a, ...s) => { if (!s.includes(a.status)) fail(409, 'status_conflict', { status: a.status }); if (a.hold_reason) fail(409, 'on_hold', { reason: a.hold_reason }); };
async function hq(c, id, x, b) { const a = await find(c, id, { lock: true }); sameVersion(a, b); notSelf(a, x); return a; }
const say = (v, field, min, max = 1000) => { const s = para(v, max, field); if (s.length < min) bad(field, { min }); return s || null; };

async function take(c, id, x, b, admins) {
  const a = await hq(c, id, x, b); let to = x; if (str(b.reviewer_id) && str(b.reviewer_id) !== x.id) { if (!x.owner) fail(403, 'not_assigned'); to = admins.find((d) => d.id === str(b.reviewer_id)) || bad('reviewer_id'); }
  if (a.hold_reason || !PENDING.includes(a.status)) at(a, ...PENDING); if (!x.owner && a.reviewer_id && a.reviewer_id !== x.id) fail(403, 'not_assigned'); notSelf(a, to);
  await move(c, a, { action: 'assigned', to: a.status === 'submitted' ? 'in_review' : a.status, internal: `ผู้ตรวจ ${to.name}`, actor: x.actor, hq: true }, { reviewer_id: to.id, reviewer_name: to.name });
}
async function reviewFile(c, id, x, b) {
  const a = await hq(c, id, x, b); mineOnly(a, x); at(a, 'in_review'); const state = str(b.state); if (!['ok', 'returned'].includes(state)) bad('state'); const reason = state === 'returned' ? say(b.reason, 'reason', 5, 500) : null;
  if (!UUID_RE.test(str(b.doc_id)) || !(await c.query(`UPDATE provincial.ceo_app_file SET state = $3, reason = $4, reviewed_by = $5, reviewed_at = now() WHERE app_id = $1 AND doc_id = $2 AND state IN ('new', 'ok', 'returned')`, [id, b.doc_id, state, reason, x.actor])).rowCount) fail(404, 'file_not_found');
  await move(c, a, { action: state === 'ok' ? 'file_ok' : 'file_returned', internal: reason, actor: x.actor, hq: true });
}
async function askInfo(c, id, x, b) {
  const a = await hq(c, id, x, b); mineOnly(a, x); at(a, 'in_review'); const message = say(b.message, 'message', 10); const due = str(b.due); if (!DATE_RE.test(due) || due <= today()) bad('due'); const back = (await files(c, id)).some((f) => f.state === 'returned');
  const sections = [...new Set([...pickList(b.sections, 'sections', 5, (s) => SECTIONS.includes(s)), ...(back ? ['files'] : [])])]; if (!sections.length) bad('sections');
  await move(c, a, { action: 'info_asked', to: 'needs_info', message, actor: x.actor, hq: true }, { ask: { sections, message, due } }); await tell(c, a, 'ขอข้อมูลใบสมัคร CEO เพิ่ม', `${a.ref} แก้ไขภายใน ${thDay(due)}`);
}
const thDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('th-TH', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
async function invite(c, id, x, b) {
  const a = await hq(c, id, x, b); mineOnly(a, x); at(a, 'in_review', 'interview'); if (a.status === 'in_review') { const f = await files(c, id); if (NEED_DOCS[a.kind].some((k) => !f.some((z) => z.kind === k && z.state === 'ok'))) fail(409, 'files_not_checked'); }
  if (!Array.isArray(b.slots) || !b.slots.length || b.slots.length > 5) bad('slots'); const slots = b.slots.map((s) => { const v = str(s); const d = new Date(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) ? `${v}:00+07:00` : 'x'); if (Number.isNaN(+d) || +d < Date.now() + 3600e3 || +d > Date.now() + 180 * 864e5) bad('slots'); return d; }).sort((p, q) => p - q); if (new Set(slots.map(Number)).size !== slots.length) bad('slots');
  const minutes = Number(b.minutes || 60); if (!Number.isInteger(minutes) || minutes < 15 || minutes > 240) bad('minutes'); const place = say(b.place, 'place', 3, 300);
  const again = (await c.query(`UPDATE provincial.ceo_app_meeting SET status = 'cancelled', updated_at = now() WHERE app_id = $1 AND status IN ('offered', 'confirmed', 'change_asked')`, [id])).rowCount > 0; await c.query('INSERT INTO provincial.ceo_app_meeting (app_id, slots, minutes, place, created_by) VALUES ($1, $2, $3, $4, $5)', [id, slots, minutes, place, x.actor]);
  await move(c, a, { action: again ? 'meeting_moved' : 'meeting_offered', to: 'interview', message: `${slots.map(thTime).join(' หรือ ')}`, actor: x.actor, hq: true }); await tell(c, a, again ? 'เปลี่ยนนัดสัมภาษณ์ CEO จังหวัด' : 'นัดสัมภาษณ์ CEO จังหวัด', `${a.ref} เลือกเวลาในระบบ`);
}
/** ผลสัมภาษณ์: มา → รอมติ · ไม่มา → นัดใหม่ หรือเสนอผลพร้อมเหตุผล */
async function meetingResult(c, id, x, b) {
  const a = await hq(c, id, x, b); mineOnly(a, x); at(a, 'interview'); const m = await liveMeeting(c, id); if (!m) fail(409, 'no_meeting'); const came = b.attended === true; const notes = say(b.notes, 'notes', 10, 2000); const propose = str(b.proposal);
  if (came && m.status !== 'confirmed') fail(409, 'meeting_not_confirmed'); if (came || propose) { if (!['approved', 'waitlisted', 'rejected'].includes(propose)) bad('proposal'); } const marks = {}; if (came) for (const k of ['team', 'network', 'plan']) { const v = Number((b.marks || {})[k]); if (!Number.isInteger(v) || v < 1 || v > 5) bad(`marks.${k}`); marks[k] = v; }
  await c.query('UPDATE provincial.ceo_app_meeting SET status = $2, result = $3, updated_at = now() WHERE meeting_id = $1', [m.meeting_id, came ? 'done' : 'missed', { attended: came, ...marks, notes, proposal: propose || null, by: x.name }]);
  if (came || propose) await move(c, a, { action: came ? 'interviewed' : 'missed_proposed', to: 'decision_pending', internal: notes, actor: x.actor, hq: true }); else await move(c, a, { action: 'meeting_missed', internal: notes, actor: x.actor, hq: true });
}
/** ผู้ดูแลอื่นในจังหวัด: เขตที่มอบแล้ว และใบสมัครอื่นที่อนุมัติไว้ · crowded = ต้องกำหนดขอบเขตให้รายใหม่ */
async function neighbours(c, a) {
  const now = await CEO.ceos(c, a.province_code); const others = (await c.query(`SELECT x.app_id, x.ref, x.applicant_name, d.scope FROM provincial.ceo_application x JOIN LATERAL (SELECT scope FROM provincial.ceo_app_decision d WHERE d.app_id = x.app_id AND d.outcome = 'approved' ORDER BY decided_at DESC LIMIT 1) d ON true WHERE x.province_code = $1 AND x.app_id <> $2 AND x.status = ANY($3::text[])`, [a.province_code, a.app_id, HOLDS])).rows;
  return { now, others, crowded: now.length > 0 || others.length > 0 || await CEO.multi(c, a.province_code) };
}
/** พื้นที่ที่ชนกัน: ตลาดหรืออำเภอเดียวกันมอบซ้ำไม่ได้ · คืนรายการแรกที่ชน หรือ null */
async function clash(c, a, scope) {
  const { now, others } = await neighbours(c, a);
  const low = (l) => (l || []).map((v) => v.toLowerCase()); for (const kind of ['markets', 'districts']) for (const v of scope[kind] || []) { const t = now.find((z) => z.scopes.some((s) => `${s.kind}s` === kind && s.value.toLowerCase() === v.toLowerCase())); const o = others.find((z) => low(z.scope && z.scope[kind]).includes(v.toLowerCase())); if (t || o) return { error: 'scope_taken', kind, value: v, by: t ? t.agent_name : o.ref }; } return null;
}
async function decide(c, id, x, b) {
  if (!x.owner) fail(403, 'duty_required'); const pre = await find(c, id); await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`ceo-scope:${pre.province_code}`]); const a = await hq(c, id, x, b); at(a, 'decision_pending', 'approved');
  const outcome = str(b.outcome); if (!['approved', 'waitlisted', 'rejected'].includes(outcome) || outcome === a.status) bad('outcome'); const reason = say(b.reason, 'reason', 5, 2000); const message = say(b.message, 'message', 0); let scope = null;
  if (outcome === 'approved') {
    const me = { type: a.subject_type, id: a.subject_id }; const cert = await certificate(c, me); if (!cert.certificate) fail(409, 'certificate_required'); const multi = (await neighbours(c, a)).crowded; const s = b.scope || {};
    scope = multi ? { label: say(s.label, 'scope.label', 2, 200), markets: pickList(s.markets, 'scope.markets', 20, (v) => v.length >= 2 && v.length <= 120), districts: pickList(s.districts, 'scope.districts', 60, (v) => v.startsWith(`${a.iso_code}-`)), businesses: pickList(s.businesses, 'scope.businesses', 20, (v) => CAT.BY_CODE.has(v)) } : { label: null, whole: true };
    const z = await clash(c, a, scope); if (z) { const { error, ...extra } = z; fail(409, error, extra); }
  }
  await c.query('INSERT INTO provincial.ceo_app_decision (app_id, outcome, reason, scope, revision, actor) VALUES ($1, $2, $3, $4, $5, $6)', [id, outcome, reason, scope, a.revision, x.actor]); await move(c, a, { action: a.status === 'approved' ? 'decision_changed' : 'decided', to: outcome, message, internal: reason, actor: x.actor, hq: true });
  await tell(c, a, 'แจ้งผลพิจารณา CEO จังหวัด', `${a.ref} ${STATUS_TH[outcome]} ดูรายละเอียดในระบบ`);
}
const reopen = async (c, id, x, b) => { const a = await hq(c, id, x, b); at(a, 'waitlisted'); await move(c, a, { action: 'reopened', to: 'in_review', internal: say(b.reason, 'reason', 5), message: 'เปิดพิจารณาใหม่ ส่วนกลางอาจขอให้ปรับข้อมูลให้เป็นปัจจุบัน', actor: x.actor, hq: true }); await c.query(`UPDATE provincial.ceo_app_file SET state = 'new' WHERE app_id = $1 AND state = 'ok'`, [id]); await tell(c, a, 'เปิดพิจารณาใบสมัคร CEO อีกครั้ง', a.ref); };
const hold = async (c, id, x, b) => { const a = await hq(c, id, x, b); mineOnly(a, x); if (['draft', 'rejected', 'withdrawn', 'appointed'].includes(a.status)) fail(409, 'status_conflict', { status: a.status }); const off = b.release === true; if (off === !a.hold_reason) fail(409, 'status_conflict', { status: a.status }); const reason = say(b.reason, 'reason', 5, 500); await move(c, a, { action: off ? 'released' : 'held', internal: reason, actor: x.actor, hq: true }, { hold_reason: off ? null : reason }); };
const note = async (c, id, x, b) => { const a = await hq(c, id, x, b); mineOnly(a, x); await move(c, a, { action: 'note', internal: say(b.note, 'note', 3, 2000), actor: x.actor, hq: true }); };

// ------------------------------------------------------------------ มุมมอง
/** ปุ่มที่ผู้สมัครทำได้ตอนนี้ */
const applicantActions = (a, m) => [...(EDITABLE.includes(a.status) ? ['edit', 'submit'] : []), ...(a.status === 'interview' && m && m.status === 'offered' ? ['pick_time'] : []), ...(a.status === 'interview' && m && m.status !== 'change_asked' ? ['ask_change'] : []), ...(!['rejected', 'withdrawn', 'signed', 'appointed'].includes(a.status) ? ['withdraw'] : [])];
async function view(c, id, { me = null, x = null } = {}) {
  const a = await find(c, id, { me }); const m = await liveMeeting(c, id); const out = { id: a.app_id, ref: a.ref, status: a.status, status_th: STATUS_TH[a.status], version: a.version, revision: a.revision, round_id: a.round_id, round_name: a.round_name, province_code: a.province_code, iso_code: a.iso_code, province: a.province, applicant_name: a.applicant_name, kind: a.kind, data: a.data, submitted_at: a.submitted_at, status_since: a.status_since, updated_at: a.updated_at, meeting: m };
  if (me) {
    const events = (await c.query(`SELECT action, to_status AS status, message, by_hq, created_at FROM provincial.ceo_app_event WHERE app_id = $1 AND action NOT IN ('assigned', 'file_ok', 'file_returned', 'note', 'held', 'released', 'interviewed', 'missed_proposed', 'meeting_missed', 'activate_failed', 'review_proposed', 'change_set', 'change_cancelled') ORDER BY event_id`, [id])).rows; const f = await files(c, id); const s = await setting(c); const d = (await c.query(`SELECT scope FROM provincial.ceo_app_decision WHERE app_id = $1 AND outcome = 'approved' ORDER BY decided_at DESC LIMIT 1`, [id])).rows[0];
    // eslint-disable-next-line no-unused-vars -- เวลาตรวจเป็นข้อมูลภายใน · ผลตรวจเอกสารทีละใบเห็นเมื่อส่วนกลางส่งกลับมาแล้วเท่านั้น
    return { ...out, ask: a.ask, files: f.map(({ reason, state, reviewed_at: seen, ...z }) => ({ ...z, state: a.status === 'needs_info' || state === 'new' ? state : 'new', reason: a.status === 'needs_info' ? reason : null })), missing: EDITABLE.includes(a.status) ? missing(a, f) : [], timeline: events, actions: applicantActions(a, m), on_hold: Boolean(a.hold_reason), approved_scope: HOLDS.includes(a.status) && d ? d.scope : null, appointment: await A2().forApplicant(c, a), contact: s.contact };
  }
  const full = x.owner || a.reviewer_id === x.id; const base = { ...out, reviewer_id: a.reviewer_id, reviewer_name: a.reviewer_name, hold_reason: a.hold_reason, ask: a.ask, certificate: a.certificate, subject_type: a.subject_type, previous_id: a.previous_id, full, me: { id: x.id, owner: x.owner } }; if (!full) return { ...base, data: { scope: a.data.scope }, meeting: null }; // ยังไม่ได้รับมอบหมาย = เห็นเฉพาะหัวเรื่อง
  const revisions = (await c.query('SELECT revision, data, notice_version, submitted_at FROM provincial.ceo_app_revision WHERE app_id = $1 ORDER BY revision', [id])).rows; const cert = await certificate(c, { type: a.subject_type, id: a.subject_id }); const multi = (await neighbours(c, a)).crowded;
  const rivals = (await c.query(`SELECT x.app_id, x.ref, x.applicant_name, x.status, x.data->'scope' AS scope, x.submitted_at FROM provincial.ceo_application x WHERE x.province_code = $1 AND x.app_id <> $2 AND x.status <> ALL('{draft,rejected,withdrawn}'::text[]) ORDER BY x.submitted_at`, [a.province_code, id])).rows.map((r) => ({ ...r, status_th: STATUS_TH[r.status] }));
  return { ...base, files: await files(c, id, true), docs: DOCS, need_docs: NEED_DOCS[a.kind], revisions: revisions.map((r, i) => ({ ...r, changed: i ? Object.keys(CLEAN).filter((k) => JSON.stringify(r.data[k]) !== JSON.stringify(revisions[i - 1].data[k])) : [] })), certificate_now: cert.certificate, multi, ceos: (await CEO.ceos(c, a.province_code)).map((t) => ({ name: t.agent_name, status_th: t.status_th, scope_label: t.scope_label, scopes: t.scopes })), rivals, ...(await A2().forHq(c, a)),
    meetings: (await c.query(`SELECT ${MEET}, result, created_at FROM provincial.ceo_app_meeting WHERE app_id = $1 ORDER BY created_at DESC`, [id])).rows, decisions: (await c.query('SELECT outcome, reason, scope, revision, actor, decided_at FROM provincial.ceo_app_decision WHERE app_id = $1 ORDER BY decided_at DESC', [id])).rows, events: (await c.query('SELECT action, from_status, to_status, message, internal, actor, by_hq, created_at FROM provincial.ceo_app_event WHERE app_id = $1 ORDER BY event_id DESC LIMIT 200', [id])).rows, labels: { services: SERVICES, businesses: CAT.BUSINESS.map((z) => ({ code: z.code, th: z.th })) } };
}
async function mine(c, me) {
  await who(c, me); const cert = await certificate(c, me); const s = await setting(c); const list = (await c.query(`SELECT ${COLS} ${FROM} WHERE a.subject_type = $1 AND a.subject_id = $2 ORDER BY a.created_at DESC`, [me.type, me.id])).rows;
  return { ready: true, open: (await openRounds(c)).length > 0, ...cert, contact: s.contact, applications: list.map((a) => ({ id: a.app_id, ref: a.ref, status: a.status, status_th: STATUS_TH[a.status], province: a.province, submitted_at: a.submitted_at, updated_at: a.updated_at, todo: EDITABLE.includes(a.status) || a.status === 'interview' })) };
}
async function list(c, x, q) {
  const args = []; const w = [`a.status <> 'draft'`]; const add = (s, v) => { args.push(v); w.push(s.replace(/\?/g, `$${args.length}`)); }; if (str(q.province)) add('a.province_code = ?', str(q.province)); if (STATUS_TH[str(q.status)]) add('a.status = ?', str(q.status)); if (str(q.mine) === '1') add('a.reviewer_id = ?', x.id); const word = str(q.q).slice(0, 80); if (word) add(`(a.ref ILIKE ? OR a.applicant_name ILIKE ?)`, `%${word.replace(/[\\%_]/g, '\\$&')}%`);
  const n = Math.min(Math.max(Number.parseInt(q.page, 10) || 1, 1), 1000); const rows = (await c.query(`SELECT a.app_id AS id, a.ref, a.applicant_name, a.kind, a.status, p.province_name_th AS province, a.reviewer_name, a.reviewer_id, a.hold_reason IS NOT NULL AS on_hold, a.submitted_at, floor(extract(epoch FROM now() - a.status_since) / 86400)::int AS days, a.data->'scope' AS scope, count(*) OVER ()::int AS total ${FROM} WHERE ${w.join(' AND ')} ORDER BY a.status IN ('rejected', 'withdrawn', 'appointed'), a.status_since, a.app_id LIMIT 50 OFFSET ${(n - 1) * 50}`, args)).rows;
  return { items: rows.map(({ total, ...r }) => ({ ...r, status_th: STATUS_TH[r.status] })), total: rows.length ? rows[0].total : 0, page: n }; // eslint-disable-line no-unused-vars
}
async function overview(c) {
  const counts = Object.fromEntries((await c.query('SELECT status, count(*)::int AS n FROM provincial.ceo_application GROUP BY 1')).rows.map((r) => [r.status, r.n])); const has = (await c.query(`SELECT to_regclass('public.nextgen77_learning') IS NOT NULL AS ok`)).rows[0].ok;
  return { counts, todo: await A2().todo(c), passed: has ? (await c.query('SELECT count(certificate)::int AS n FROM public.nextgen77_learning')).rows[0].n : 0, working: (await c.query(`SELECT count(*)::int AS n FROM provincial.territory WHERE status IN ('pilot', 'active')`)).rows[0].n, status_th: STATUS_TH, setting: await setting(c), provinces: (await c.query('SELECT province_code AS code, province_name_th AS name FROM registry.province ORDER BY province_name_th')).rows, rounds: (await c.query(`SELECT ${ROUND}, (SELECT count(*)::int FROM provincial.ceo_application a WHERE a.round_id = r.round_id AND a.status <> 'draft') AS applications FROM provincial.ceo_round r ORDER BY r.status = 'closed', r.created_at DESC LIMIT 50`)).rows };
}

// ------------------------------------------------------------------ รอบและการตั้งค่า
async function saveSetting(c, b, x) { const days = count(b.keep_days, 'keep_days', 3650); if (days === null || days < 30) bad('keep_days'); await c.query('UPDATE provincial.ceo_setting SET keep_days = $1, contact = $2, updated_by = $3, updated_at = now() WHERE id = 1', [days, line(b.contact, 300, 'contact') || null, x.actor]); }
async function saveRound(c, id, b, x) {
  const name = line(b.name, 120, 'name'); if (name.length < 2) bad('name'); const codes = new Set((await c.query('SELECT province_code FROM registry.province')).rows.map((r) => r.province_code)); const provinces = pickList(b.provinces, 'provinces', 77, (v) => codes.has(v)); const closes = str(b.closes_on) || null; if (closes && (!DATE_RE.test(closes) || closes < today())) bad('closes_on'); const v = [name, provinces, closes, para(b.note, 500, 'note') || null];
  if (!id) { await c.query('INSERT INTO provincial.ceo_round (name, provinces, closes_on, note, created_by) VALUES ($1, $2, $3, $4, $5)', [...v, x.actor]); return; } if (!UUID_RE.test(str(id)) || !(await c.query(`UPDATE provincial.ceo_round SET name = $1, provinces = $2, closes_on = $3, note = $4, updated_at = now() WHERE round_id = $5 AND status <> 'closed'`, [...v, id])).rowCount) fail(404, 'round_not_found');
}
async function stepRound(c, id, act) { const to = { open: 'open', close: 'closed' }[act]; const r = UUID_RE.test(str(id)) ? (await c.query('SELECT * FROM provincial.ceo_round WHERE round_id = $1 FOR UPDATE', [id])).rows[0] : null; if (!r) fail(404, 'round_not_found'); if (r.status === 'closed' || r.status === to) fail(409, 'status_conflict', { status: r.status }); if (to === 'open' && !(await setting(c)).keep_days) fail(409, 'keep_days_required'); await c.query('UPDATE provincial.ceo_round SET status = $2, updated_at = now() WHERE round_id = $1', [id, to]); }

/** ลบตัวไฟล์ของใบสมัครที่ปิดแล้วเกินระยะเก็บ (ประวัติและผลยังอยู่) · ฉบับร่างที่ทิ้งไว้นับจากแก้ครั้งสุดท้าย */
async function purge(c) {
  if (!(await isReady(c))) return 0; const { keep_days: days } = await setting(c); if (!days) return 0; const S = require('./storage'); let n = 0; // eslint-disable-line global-require
  const rows = (await c.query(`SELECT f.doc_id, o.storage_path FROM provincial.ceo_app_file f JOIN provincial.ceo_application a USING (app_id) JOIN storage.file_object o USING (file_id) WHERE f.purged_at IS NULL AND ((a.status IN ('rejected', 'withdrawn') AND a.status_since < now() - make_interval(days => $1)) OR (a.status = 'draft' AND a.updated_at < now() - make_interval(days => $1)) OR (f.state IN ('replaced', 'removed') AND f.created_at < now() - make_interval(days => $1))) LIMIT 100`, [days])).rows;
  for (const f of rows) { await S.deleteFile(f.storage_path); await c.query('UPDATE provincial.ceo_app_file SET purged_at = now() WHERE doc_id = $1', [f.doc_id]); n += 1; } return n; // eslint-disable-line no-await-in-loop
}
function start() { const { withSessionContext } = require('../db/pool'); require('./jobs').schedule('ceo-recruit-purge', 6 * 3600e3, () => withSessionContext('platform', null, purge), { firstDelayMs: 300e3 }); } // eslint-disable-line global-require

module.exports = { NOTICE, STATUS_TH, isReady, need, certificate, options, mine, create, save, submit, withdraw, addFile, dropFile, readFile, answer, view, find, take, reviewFile, askInfo, invite, meetingResult, decide, reopen, hold, note, list, overview, saveSetting, saveRound, stepRound, purge, start, missing, clash, mineOnly, hq, at, say, move, tell };
