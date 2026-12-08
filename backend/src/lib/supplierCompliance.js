/**
 * เอกสารกำกับของผู้ขาย (ปุ๋ย P2 — db/grant_fertilizer_procurement_p2.sql)
 *
 * สินค้าที่ commodity.compliance_required = true: ผู้ขายต้องมี
 *   (ก) ใบอนุญาต (ขาย / ผลิต / นำเข้า) ที่ทีมงานตรวจแล้วและยังไม่หมดอายุ อย่างน้อย 1 ใบ
 *   (ข) ทะเบียนผลิตภัณฑ์ของสินค้านั้นที่ตรวจแล้วและยังไม่หมดอายุ — ข้อเสนออ้างทะเบียน (registration_doc_id)
 * "ใช้ได้" = status verified และ (ไม่มีวันหมดอายุ หรือ วันหมดอายุ >= วันนี้ตามเวลาไทย)
 * ระบบไม่ตัดสินแทนหน่วยงานรัฐ — ทีมงานตรวจเอกสารกับต้นฉบับ/หน่วยงานที่ออกก่อนกดยืนยัน
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const KINDS = ['product_registration', 'sales_license', 'production_license', 'import_license'];
const LICENSE_KINDS = ['sales_license', 'production_license', 'import_license'];
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
/** เงื่อนไข SQL ของเอกสารที่ใช้ได้ (alias d) */
const VALID_SQL = `d.status = 'verified' AND (d.expires_on IS NULL OR d.expires_on >= (now() AT TIME ZONE 'Asia/Bangkok')::date)`;

class ComplianceError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new ComplianceError(status, error, extra); };

/** เอกสาร { kind, doc_no, commodity_id?, product_name?, issuer?, issued_on?, expires_on?, note?, file_ids[] } */
function readDoc(b, { requireFiles = true } = {}) {
  const v = {
    kind: str(b.kind), docNo: str(b.doc_no), commodityId: str(b.commodity_id) || null, productName: str(b.product_name) || null,
    issuer: str(b.issuer) || null, issuedOn: str(b.issued_on) || null, expiresOn: str(b.expires_on) || null, note: str(b.note) || null,
    files: Array.isArray(b.file_ids) ? [...new Set(b.file_ids.map(String))] : [],
  };
  if (!KINDS.includes(v.kind)) fail(400, 'invalid_doc_kind', { valid: KINDS });
  if (v.docNo.length < 2 || v.docNo.length > 60) fail(400, 'invalid_doc_no');
  if (v.kind === 'product_registration' && !UUID_RE.test(v.commodityId || '')) fail(400, 'registration_commodity_required');
  if (v.kind !== 'product_registration') v.commodityId = null;
  if (v.productName && v.productName.length > 200) fail(400, 'invalid_product_name');
  if (v.issuer && v.issuer.length > 200) fail(400, 'invalid_issuer');
  if (v.note && v.note.length > 500) fail(400, 'invalid_note');
  if (v.issuedOn && (!DATE_RE.test(v.issuedOn) || v.issuedOn > todayBkk())) fail(400, 'invalid_issued_on');
  if (v.expiresOn && !DATE_RE.test(v.expiresOn)) fail(400, 'invalid_expires_on');
  if (v.issuedOn && v.expiresOn && v.expiresOn < v.issuedOn) fail(400, 'invalid_expires_on');
  if (v.files.length > 5 || !v.files.every((f) => UUID_RE.test(f))) fail(400, 'invalid_files');
  if (requireFiles && !v.files.length) fail(400, 'doc_file_required');
  return v;
}

async function validLicense(c, orgId) {
  return (await c.query(
    `SELECT d.doc_id, d.kind, d.doc_no, d.issuer, to_char(d.expires_on, 'YYYY-MM-DD') AS expires_on
       FROM procurement.supplier_compliance_doc d
      WHERE d.org_id = $1 AND d.kind = ANY($2::text[]) AND ${VALID_SQL}
      ORDER BY d.expires_on DESC NULLS FIRST LIMIT 1`, [orgId, LICENSE_KINDS],
  )).rows[0] || null;
}
async function validRegistrations(c, orgId, commodityId) {
  return (await c.query(
    `SELECT d.doc_id, d.doc_no, d.product_name, d.issuer, to_char(d.expires_on, 'YYYY-MM-DD') AS expires_on
       FROM procurement.supplier_compliance_doc d
      WHERE d.org_id = $1 AND d.kind = 'product_registration' AND d.commodity_id = $2 AND ${VALID_SQL}
      ORDER BY d.expires_on DESC NULLS FIRST`, [orgId, commodityId],
  )).rows;
}

/** ตรวจเอกสารของผู้ขายสำหรับสินค้าที่ต้องมีเอกสารกำกับ — คืนทะเบียนที่ใช้ (regDocId ว่าง + pickAny = เลือกทะเบียนที่ใช้ได้ให้) */
async function checkSupplier(c, orgId, commodityId, regDocId, { pickAny = false } = {}) {
  const license = await validLicense(c, orgId);
  if (!license) fail(409, 'license_required');
  if (!regDocId) {
    if (!pickAny) fail(400, 'registration_required');
    const regs = await validRegistrations(c, orgId, commodityId);
    if (!regs.length) fail(409, 'registration_invalid', { reason: 'none' });
    return { license, registration: regs[0] };
  }
  if (!UUID_RE.test(regDocId)) fail(409, 'registration_invalid', { reason: 'not_found' });
  const d = (await c.query(
    `SELECT d.*, to_char(d.expires_on, 'YYYY-MM-DD') AS expires_text, (${VALID_SQL}) AS valid
       FROM procurement.supplier_compliance_doc d WHERE d.doc_id = $1 AND d.org_id = $2`, [regDocId, orgId],
  )).rows[0];
  if (!d || d.kind !== 'product_registration') fail(409, 'registration_invalid', { reason: 'not_found' });
  if (d.commodity_id !== commodityId) fail(409, 'registration_invalid', { reason: 'commodity_mismatch' });
  if (d.status !== 'verified') fail(409, 'registration_invalid', { reason: 'not_verified', status: d.status });
  if (!d.valid) fail(409, 'registration_invalid', { reason: 'expired', expires_on: d.expires_text });
  return { license, registration: { doc_id: d.doc_id, doc_no: d.doc_no, product_name: d.product_name, issuer: d.issuer, expires_on: d.expires_text } };
}

/** ไฟล์ที่ผู้เรียกอัปโหลดเองและยังไม่ผูกกับเอกสารอื่น */
async function attachFiles(c, orgId, docId, files) {
  for (const f of files) {
    // eslint-disable-next-line no-await-in-loop
    const ok = (await c.query(
      `SELECT 1 FROM storage.file_object o WHERE o.file_id = $1 AND o.owner_subject_type = 'organization' AND o.owner_subject_id = $2::uuid
          AND NOT EXISTS (SELECT 1 FROM procurement.supplier_compliance_file x WHERE x.file_id = o.file_id AND x.doc_id <> $3)`, [f, orgId, docId],
    )).rows[0];
    if (!ok) fail(400, 'file_not_found', { file_id: f });
    // eslint-disable-next-line no-await-in-loop
    await c.query('INSERT INTO procurement.supplier_compliance_file (doc_id, file_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [docId, f]);
  }
}

const DOC_COLS = `d.doc_id, d.org_id, d.kind, d.doc_no, d.commodity_id, cm.name_th AS commodity_name, d.product_name, d.issuer,
  to_char(d.issued_on, 'YYYY-MM-DD') AS issued_on, to_char(d.expires_on, 'YYYY-MM-DD') AS expires_on, d.note, d.status, d.review_note,
  d.reviewed_at, d.created_at, d.updated_at, (${VALID_SQL}) AS valid,
  (d.expires_on - (now() AT TIME ZONE 'Asia/Bangkok')::date) AS days_to_expiry,
  (SELECT COALESCE(json_agg(json_build_object('file_id', f.file_id, 'name', o.original_filename)), '[]'::json)
     FROM procurement.supplier_compliance_file f JOIN storage.file_object o ON o.file_id = f.file_id WHERE f.doc_id = d.doc_id) AS files`;
const DOC_FROM = `procurement.supplier_compliance_doc d LEFT JOIN procurement.commodity cm ON cm.commodity_id = d.commodity_id`;

module.exports = {
  KINDS, LICENSE_KINDS, VALID_SQL, DOC_COLS, DOC_FROM, ComplianceError, readDoc, validLicense, validRegistrations, checkSupplier, attachFiles, todayBkk,
};
