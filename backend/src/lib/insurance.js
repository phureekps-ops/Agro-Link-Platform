/**
 * พอร์ทัลบริษัทประกันภัย ระยะ 1 — ส่วนกลาง (db/grant_insurance_i1.sql)
 *   ผู้ใช้ 3 ฝ่าย: บริษัทประกันภัย (/insurance) · ผู้ยื่นขอ = เกษตรกร หรือ สหกรณ์แทนสมาชิก (/insure) · ทีมงาน (/admin/insurance)
 *   เบี้ยประกันโอนให้บริษัทโดยตรง (นอกระบบ) · ค่าธรรมเนียม AgroLink = % ของเบี้ย สร้างเมื่อบริษัทยืนยันรับเบี้ย (ออกกรมธรรม์)
 *   ข้อมูลแปลง (พิกัด) + ผลประเมินดาวเทียม: บริษัทเห็นเฉพาะใบสมัครที่ผู้ยื่นยินยอม และยังไม่ถอน · บันทึกการเข้าถึง (audit.log_access)
 */
const { withSessionContext, logAccess } = require('../db/pool');

function httpErr(status, error, extra) {
  const e = new Error(error);
  e.status = status;
  e.body = { error, ...(extra || {}) };
  return e;
}
const fail = (status, error, extra) => { throw httpErr(status, error, extra); };
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v) => DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const bkkToday = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

const CATEGORY_TH = { crop: 'พืชไร่/นาข้าว', fruit: 'ไม้ผล', livestock: 'สัตว์บก', aquaculture: 'สัตว์น้ำ', structure: 'โรงเรือน/สิ่งปลูกสร้าง', other: 'อื่น ๆ' };
const LOSS_TH = { flood: 'น้ำท่วม', drought: 'ภัยแล้ง', storm: 'วาตภัย/ลูกเห็บ', pest: 'ศัตรูพืช', disease: 'โรคระบาด', fire: 'ไฟไหม้', death: 'สัตว์ตาย', theft: 'โจรกรรม', other: 'อื่น ๆ' };
const APP_TH = { submitted: 'รอพิจารณา', info_requested: 'ขอข้อมูลเพิ่ม', approved: 'อนุมัติ — รอชำระเบี้ย', rejected: 'ไม่อนุมัติ', cancelled: 'ยกเลิก', issued: 'ออกกรมธรรม์แล้ว' };
const CLAIM_TH = { submitted: 'รอพิจารณา', info_requested: 'ขอข้อมูลเพิ่ม', approved: 'อนุมัติ — รอจ่าย', rejected: 'ไม่อนุมัติ', paid: 'จ่ายสินไหมแล้ว', withdrawn: 'ถอนเรื่อง' };
const FEE_TH = { due: 'ค้างชำระ', reported: 'แจ้งโอนแล้ว — รอตรวจ', paid: 'ชำระแล้ว', waived: 'ยกเว้น' };
const OPEN_APP = ['submitted', 'info_requested', 'approved'];
const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const FILE_MAX = 5 * 1024 * 1024;
const CLAIM_FILES_MAX = 6;

/** session ของคำขอ */
const db = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, fn);
const route = (fn, code = 200) => async (req, res, next) => {
  try { res.status(code).json(await fn(req, res)); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
};

async function hasVerifiedRole(c, org, role) {
  if (org.org_type === role) return true;
  const r = (await c.query('SELECT status FROM identity.organization_role WHERE org_id = $1 AND role_type = $2', [org.org_id, role])).rows[0];
  return Boolean(r && r.status === 'Verified');
}

/** บริษัทประกันภัยที่ผ่าน KYB (บัญชีองค์กร) */
async function insurer(c, req) {
  if (req.subject.subjectType !== 'organization') fail(403, 'insurer_subject_required');
  const org = (await c.query('SELECT org_id, org_name, org_type, kyb_status, region_code FROM identity.organization WHERE org_id = $1', [req.subject.subjectId])).rows[0];
  if (!org) fail(403, 'insurer_subject_required');
  if (org.org_type !== 'InsuranceCompany') {
    const r = (await c.query(`SELECT status FROM identity.organization_role WHERE org_id = $1 AND role_type = 'InsuranceCompany'`, [org.org_id])).rows[0];
    if (!r) fail(403, 'insurer_subject_required');
    if (r.status !== 'Verified') fail(403, 'role_not_verified', { role_type: 'InsuranceCompany', role_status: r.status, org_name: org.org_name });
  }
  if (org.kyb_status !== 'Verified') fail(403, 'kyb_not_verified', { kyb_status: org.kyb_status, org_name: org.org_name });
  return org;
}

/** ผู้ยื่นขอ: เกษตรกร หรือ สหกรณ์ (บัญชีองค์กรที่ผ่าน KYB) */
async function applicant(c, req) {
  const { subjectType, subjectId } = req.subject;
  if (subjectType === 'farmer') {
    const f = (await c.query('SELECT farmer_id, full_name, phone, region_code, district_code, status FROM identity.farmer WHERE farmer_id = $1', [subjectId])).rows[0];
    if (!f) fail(403, 'applicant_not_allowed');
    return { type: 'farmer', kind: 'farmer', id: f.farmer_id, name: f.full_name, region_code: f.region_code, district_code: f.district_code };
  }
  if (subjectType === 'organization_member') fail(403, 'owner_only');
  if (subjectType !== 'organization') fail(403, 'applicant_not_allowed');
  const org = (await c.query('SELECT org_id, org_name, org_type, kyb_status, region_code, district_code FROM identity.organization WHERE org_id = $1', [subjectId])).rows[0];
  if (!org || !(await hasVerifiedRole(c, org, 'Cooperative'))) fail(403, 'applicant_not_allowed');
  if (org.kyb_status !== 'Verified') fail(403, 'kyb_not_verified', { kyb_status: org.kyb_status });
  return { type: 'organization', kind: 'coop', id: org.org_id, name: org.org_name, region_code: org.region_code, district_code: org.district_code };
}

async function nextNo(c, seq, prefix) {
  const n = (await c.query(`SELECT nextval('insurance.${seq}') AS n`)).rows[0].n;
  return `${prefix}-${bkkToday().slice(2, 7).replace('-', '')}-${String(n).padStart(5, '0')}`;
}
const event = (c, entity, id, action, actor, note = null) => c.query(
  'INSERT INTO insurance.event (entity, entity_id, action, actor, note) VALUES ($1, $2, $3, $4, $5)', [entity, id, action, actor, note ? String(note).slice(0, 1000) : null],
);
const events = async (c, entity, id) => (await c.query(
  'SELECT action, actor, note, created_at FROM insurance.event WHERE entity = $1 AND entity_id = $2 ORDER BY created_at, event_id', [entity, id],
)).rows;

/** ข้อความ: บังคับ/ไม่บังคับ + ความยาว */
function text(body, field, { min = 0, max, required = false } = {}) {
  const v = str(body && body[field]);
  if (!v) { if (required) fail(400, 'invalid_input', { field }); return null; }
  if (v.length < min || v.length > max) fail(400, 'invalid_input', { field });
  return v;
}
function money(body, field, { required = false, max = 1e11 } = {}) {
  const raw = body && body[field];
  if (raw === undefined || raw === null || raw === '') { if (required) fail(400, 'invalid_input', { field }); return null; }
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > max) fail(400, 'invalid_input', { field });
  return r2(n);
}
function date(body, field, required = true) {
  const v = str(body && body[field]);
  if (!v) { if (required) fail(400, 'invalid_input', { field }); return null; }
  if (!isDate(v)) fail(400, 'invalid_input', { field });
  return v;
}

/** แบบประกัน (บริษัทกรอก) */
async function cleanProduct(c, b) {
  const out = {
    name: text(b, 'name', { min: 2, max: 120, required: true }),
    category: str(b && b.category),
    commodity_note: text(b, 'commodity_note', { max: 200 }),
    perils: text(b, 'perils', { min: 5, max: 1000, required: true }),
    description: text(b, 'description', { max: 2000 }),
    premium_note: text(b, 'premium_note', { max: 300 }),
    sum_insured_min: money(b, 'sum_insured_min'),
    sum_insured_max: money(b, 'sum_insured_max'),
    term_months: Number(b && b.term_months === undefined ? 12 : b.term_months),
  };
  if (!CATEGORY_TH[out.category]) fail(400, 'invalid_input', { field: 'category' });
  if (!Number.isInteger(out.term_months) || out.term_months < 1 || out.term_months > 60) fail(400, 'invalid_input', { field: 'term_months' });
  if (out.sum_insured_min && out.sum_insured_max && out.sum_insured_max < out.sum_insured_min) fail(400, 'invalid_input', { field: 'sum_insured_max' });
  const at = Array.isArray(b && b.applicant_types) ? [...new Set(b.applicant_types.map(String))] : ['farmer', 'coop'];
  if (!at.length || at.some((x) => !['farmer', 'coop'].includes(x))) fail(400, 'invalid_input', { field: 'applicant_types' });
  out.applicant_types = at;
  const pv = Array.isArray(b && b.provinces) ? [...new Set(b.provinces.map(String))] : [];
  if (pv.length > 77) fail(400, 'invalid_input', { field: 'provinces' });
  if (pv.length) {
    const ok = (await c.query('SELECT count(*)::int AS n FROM registry.province WHERE province_code = ANY($1::text[])', [pv])).rows[0].n;
    if (ok !== pv.length) fail(400, 'invalid_input', { field: 'provinces' });
  }
  out.provinces = pv;
  return out;
}

const PRODUCT_COLS = `p.product_id, p.insurer_org_id, p.name, p.category, p.commodity_note, p.perils, p.description, p.premium_note,
  p.sum_insured_min::float AS sum_insured_min, p.sum_insured_max::float AS sum_insured_max, p.term_months, p.provinces, p.applicant_types,
  p.status, p.published_at, p.created_at, p.updated_at`;
const productOut = (p) => ({ ...p, category_th: CATEGORY_TH[p.category] });

/** ชื่อ/ที่อยู่ของผู้ยื่น (บริษัทใช้ติดต่อ) */
async function partyOf(c, type, id) {
  if (type === 'farmer') {
    const f = (await c.query(
      `SELECT f.full_name AS name, f.phone, f.region_code, f.district_code, p.province_name_th
         FROM identity.farmer f LEFT JOIN registry.province p ON p.iso_code = f.region_code WHERE f.farmer_id = $1`, [id],
    )).rows[0];
    return f ? { kind: 'farmer', kind_th: 'เกษตรกร', ...f } : null;
  }
  const o = (await c.query(
    `SELECT o.org_name AS name, o.region_code, o.district_code, p.province_name_th
       FROM identity.organization o LEFT JOIN registry.province p ON p.iso_code = o.region_code WHERE o.org_id = $1`, [id],
  )).rows[0];
  return o ? { kind: 'coop', kind_th: 'สหกรณ์ (แบบกลุ่ม)', ...o, phone: null } : null;
}

const consentActive = (a) => Boolean(a.consent_data && !a.consent_withdrawn_at);

/**
 * หน่วยผลิตในใบสมัคร · withData = พิกัดแปลง + ผลประเมินดาวเทียมล่าสุด (เฉพาะเมื่อผู้ยื่นยินยอม)
 */
async function unitsOf(c, applicationId, withData) {
  return (await c.query(
    `SELECT u.unit_id, u.owner_farmer_id, u.unit_type, u.area_rai::float AS area_rai, u.commodity_code, cr.name_th AS commodity_th, u.season_id
            ${withData ? `, ST_AsGeoJSON(u.gps_boundary)::json AS gps_boundary,
            (SELECT json_build_object('as_of', a.as_of, 'risk_level', a.risk_level, 'flags', a.flags, 'predicted_crop', a.predicted_crop,
                     'crop_confidence', a.crop_confidence, 'planting_date', a.planting_date, 'expected_harvest_date', a.expected_harvest_date,
                     'forecast_tons', a.forecast_tons, 'season_status', a.season_status)
               FROM ai.plot_assessment a WHERE a.unit_id = u.unit_id ORDER BY a.assessed_at DESC LIMIT 1) AS satellite` : ''}
       FROM insurance.application_unit au JOIN registry.production_unit u ON u.unit_id = au.unit_id
       LEFT JOIN registry.commodity_ref cr ON cr.commodity_code = u.commodity_code
      WHERE au.application_id = $1 ORDER BY u.created_at`, [applicationId],
  )).rows;
}

async function membersOf(c, applicationId) {
  return (await c.query(
    `SELECT m.farmer_id, f.full_name, m.sum_insured::float AS sum_insured, r.member_no
       FROM insurance.application_member m JOIN identity.farmer f ON f.farmer_id = m.farmer_id
       JOIN insurance.application a ON a.application_id = m.application_id
       LEFT JOIN identity.farmer_org_relationship r ON r.farmer_id = m.farmer_id AND r.org_id = a.applicant_id
      WHERE m.application_id = $1 ORDER BY f.full_name`, [applicationId],
  )).rows;
}

const APP_COLS = `a.application_id, a.application_no, a.product_id, a.insurer_org_id, a.applicant_type, a.applicant_id, a.region_code,
  a.sum_insured::float AS sum_insured, a.area_rai::float AS area_rai, to_char(a.desired_start, 'YYYY-MM-DD') AS desired_start, a.note,
  a.consent_data, a.consent_at, a.consent_withdrawn_at, a.status, a.info_request, a.applicant_reply, a.premium::float AS premium,
  a.offer_terms, a.decision_note, a.decided_at, a.created_at, a.updated_at`;
const appOut = (a) => ({ ...a, status_th: APP_TH[a.status], consent_active: consentActive(a) });

const POLICY_COLS = `pl.policy_id, pl.policy_no, pl.application_id, pl.product_id, pl.insurer_org_id, pl.holder_type, pl.holder_id, pl.region_code,
  pl.sum_insured::float AS sum_insured, pl.premium::float AS premium, to_char(pl.starts_on, 'YYYY-MM-DD') AS starts_on,
  to_char(pl.ends_on, 'YYYY-MM-DD') AS ends_on, to_char(pl.premium_paid_on, 'YYYY-MM-DD') AS premium_paid_on, pl.premium_ref,
  pl.status, pl.cancelled_at, pl.cancel_note, pl.created_at`;
/** สถานะที่แสดง: ใช้งาน / หมดอายุ (เลยวันสิ้นสุด) / ยังไม่เริ่ม / ยกเลิก */
function policyOut(p) {
  const today = bkkToday();
  let shown = p.status;
  if (p.status === 'active') shown = p.ends_on < today ? 'expired' : p.starts_on > today ? 'upcoming' : 'active';
  return { ...p, shown_status: shown, shown_status_th: { active: 'คุ้มครองอยู่', expired: 'หมดอายุ', upcoming: 'ยังไม่เริ่มคุ้มครอง', cancelled: 'ยกเลิก' }[shown] };
}

const CLAIM_COLS = `cl.claim_id, cl.claim_no, cl.policy_id, cl.insurer_org_id, cl.member_farmer_id, to_char(cl.loss_date, 'YYYY-MM-DD') AS loss_date,
  cl.loss_type, cl.description, cl.estimated_loss::float AS estimated_loss, cl.status, cl.info_request, cl.holder_reply,
  cl.approved_amount::float AS approved_amount, cl.decision_note, to_char(cl.paid_on, 'YYYY-MM-DD') AS paid_on, cl.payment_ref,
  cl.decided_at, cl.created_at, cl.updated_at`;
const claimOut = (x) => ({ ...x, status_th: CLAIM_TH[x.status], loss_type_th: LOSS_TH[x.loss_type] });

async function claimFiles(c, claimId) {
  return (await c.query(
    `SELECT f.file_id, f.original_filename, f.content_type, f.byte_size, cf.created_at
       FROM insurance.claim_file cf JOIN storage.file_object f ON f.file_id = cf.file_id WHERE cf.claim_id = $1 ORDER BY cf.created_at`, [claimId],
  )).rows;
}

/** บันทึกไฟล์หลักฐานเคลม (ภาพ/PDF ≤ 5 MB) */
async function saveClaimFile(c, subject, body) {
  // eslint-disable-next-line global-require
  const objectStorage = require('./storage');
  const ct = str(body && body.content_type);
  if (!FILE_TYPES.includes(ct)) fail(400, 'invalid_input', { field: 'content_type' });
  let buffer;
  try { buffer = objectStorage.decodeBase64Payload(str(body && body.file_base64), ct); } catch (e) { fail(400, 'invalid_input', { field: 'file', reason: e.message }); }
  if (buffer.length > FILE_MAX) fail(413, 'file_too_large', { max: FILE_MAX });
  const name = str(body && body.filename).slice(0, 120) || `evidence.${ct.split('/')[1]}`;
  const saved = await objectStorage.saveFile(buffer, { originalFilename: name, contentType: ct });
  return (await c.query(
    `INSERT INTO storage.file_object (owner_subject_type, owner_subject_id, purpose, original_filename, content_type, byte_size, sha256_hash, storage_path, uploaded_by)
     VALUES ($1, $2, 'insurance_claim', $3, $4, $5, $6, $7, $8) RETURNING file_id`,
    [subject.subjectType, subject.subjectId, name, ct, saved.byteSize, saved.sha256Hash, saved.storagePath, `${subject.subjectType}:${subject.subjectId}`],
  )).rows[0].file_id;
}
/** ส่งไฟล์หลักฐานของเคลม (ต้องเป็นไฟล์ของเคลมนั้น) */
async function sendClaimFile(c, res, claimId, fileId) {
  // eslint-disable-next-line global-require
  const objectStorage = require('./storage');
  if (!UUID_RE.test(str(fileId))) fail(404, 'file_not_found');
  const f = (await c.query(
    `SELECT f.content_type, f.storage_path, f.original_filename FROM insurance.claim_file cf JOIN storage.file_object f ON f.file_id = cf.file_id
      WHERE cf.claim_id = $1 AND cf.file_id = $2`, [claimId, fileId],
  )).rows[0];
  if (!f) fail(404, 'file_not_found');
  const buf = await objectStorage.readFile(f.storage_path);
  res.set('Content-Type', f.content_type);
  res.set('Cache-Control', 'private, max-age=60');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.original_filename || 'file')}`);
  return buf;
}
/** route ที่ส่งไฟล์แทน JSON */
const fileRoute = (fn) => async (req, res, next) => {
  try { res.send(await fn(req, res)); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
};

async function settings(c) {
  return (await c.query(`SELECT fee_percent::float AS fee_percent, due_days, payment_instructions, updated_by, updated_at FROM insurance.settings WHERE id = 1`)).rows[0];
}

module.exports = {
  httpErr, fail, str, r2, UUID_RE, isDate, bkkToday, CATEGORY_TH, LOSS_TH, APP_TH, CLAIM_TH, FEE_TH, OPEN_APP, CLAIM_FILES_MAX,
  db, route, fileRoute, logAccess, hasVerifiedRole, insurer, applicant, nextNo, event, events, text, money, date, cleanProduct,
  PRODUCT_COLS, productOut, partyOf, consentActive, unitsOf, membersOf, APP_COLS, appOut, POLICY_COLS, policyOut, CLAIM_COLS, claimOut,
  claimFiles, saveClaimFile, sendClaimFile, settings,
};
