/**
 * สเปค มาตรฐานสินค้า และเงื่อนไขเพิ่มเติมของผู้ซื้อ ประกอบการตั้งตลาดประมูล (db/grant_market_terms.sql)
 *   init(c, q, {conditions})   สร้างเอกสารประกอบตลาดตอนสหกรณ์ขอเปิดตลาด — เติมสเปคจากความต้องการซื้อ/แม่แบบคุณภาพ ·
 *                              เงื่อนไขจากข้อมูลที่กรอกไว้ · มาตรฐานที่ตรงกับสินค้าจากคลัง · ขอใหม่หลังไม่อนุมัติ = คัดลอกชุดเดิม
 *   access(c, requestId, subject)  ผู้ซื้อ (เจ้าของคำขอ) · ทีมงาน · ผู้ขายที่เห็นตลาดนั้น (หลังตั้งตลาดแล้ว)
 *   update / addFile / removeFile  ผู้ซื้อหรือทีมงานแก้ได้จนกว่าจะตั้งตลาด
 *   finalize(c, q, by)          ตอนตั้งตลาด: ตรวจว่ามีสเปค + บันทึกภาพนิ่งมาตรฐาน (ทุกฝ่ายเห็นชุดเดียวกัน)
 *   view(c, q, role)            ข้อมูลสำหรับแสดงผล/PDF/อีเมล
 */
const crypto = require('crypto');

const httpErr = (status, error, extra = {}) => Object.assign(new Error(error), { status, body: { error, ...extra } });
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TOPICS = {
  quality: 'คุณภาพและการตรวจรับ',
  packaging: 'บรรจุภัณฑ์และฉลาก',
  delivery: 'การส่งมอบ',
  payment: 'การชำระเงิน',
  documents: 'เอกสารที่ผู้ขายต้องแนบ',
  penalty: 'การหักเงิน/ค่าปรับ',
  warranty: 'การรับประกันและการเปลี่ยนคืน',
  other: 'อื่น ๆ',
};
const KIND_TH = { industrial: 'มาตรฐานอุตสาหกรรม (มอก.)', agricultural: 'มาตรฐานสินค้าเกษตร (มกษ.)', commercial: 'มาตรฐานสินค้า (กระทรวงพาณิชย์)', legal: 'กฎหมาย/ประกาศที่เกี่ยวข้อง', other: 'มาตรฐานอื่น' };
const MAX_FILES = 10;
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/** ตรวจ/ทำความสะอาดสเปค */
function cleanSpec(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw httpErr(400, 'invalid_spec');
  const name = str(s.name);
  if (name.length < 2 || name.length > 200) throw httpErr(400, 'invalid_spec', { field: 'name' });
  const text = (k, n) => { const v = str(s[k]); if (v.length > n) throw httpErr(400, 'invalid_spec', { field: k }); return v || null; };
  const params = Array.isArray(s.parameters) ? s.parameters : [];
  if (params.length > 40) throw httpErr(400, 'invalid_spec', { field: 'parameters', max: 40 });
  const parameters = params.map((p, i) => {
    const pn = str(p && p.name);
    if (!pn || pn.length > 120) throw httpErr(400, 'invalid_spec', { field: `parameters[${i}].name` });
    const out = { name: pn, unit: str(p.unit).slice(0, 30) || null, min: num(p.min), max: num(p.max), target: num(p.target), method: str(p.method).slice(0, 200) || null, required: p.required !== false };
    ['min', 'max', 'target'].forEach((k) => { if (out[k] !== null && !Number.isFinite(out[k])) throw httpErr(400, 'invalid_spec', { field: `parameters[${i}].${k}` }); });
    if (out.min !== null && out.max !== null && out.min > out.max) throw httpErr(400, 'invalid_spec', { field: `parameters[${i}]`, reason: 'min_gt_max' });
    return out;
  });
  return {
    name, spec_code: text('spec_code', 60), version: s.version ? Number(s.version) || null : null, grade: text('grade', 100),
    standard_reference: text('standard_reference', 300), packaging: text('packaging', 300), description: text('description', 4000), parameters,
  };
}
function cleanConditions(list) {
  if (!Array.isArray(list)) throw httpErr(400, 'invalid_conditions');
  if (list.length > 20) throw httpErr(400, 'invalid_conditions', { max: 20 });
  return list.map((x, i) => {
    const topic = TOPICS[x && x.topic] ? x.topic : 'other';
    const text = str(x && x.text);
    if (!text || text.length > 2000) throw httpErr(400, 'invalid_conditions', { index: i });
    return { topic, text };
  });
}
const specComplete = (s) => !!(s && s.name && ((s.parameters && s.parameters.length) || s.description || s.standard_reference));
const isImage = (a) => /^image\//.test(a.content_type || '') && a.kind !== 'standard';
const isStdDoc = (a) => a.kind === 'standard';
const FILE_KINDS = ['image', 'standard', 'other'];
/** รายการที่ต้องครบก่อนทีมงานตั้งตลาด (นอกจากรายชื่อผู้ขายที่เชิญ — ตรวจใน marketApproval.approve) */
function checklist(t) {
  return {
    spec: specComplete(t.spec),
    // มาตรฐานจากคลัง หรือไฟล์มาตรฐานสินค้าที่ผู้ซื้อแนบเอง (เช่น มอก./สเปคโรงงาน)
    standards: (t.standard_ids || []).length > 0 || (t.attachments || []).some(isStdDoc),
    conditions: (t.conditions || []).length > 0,
    product_image: (t.attachments || []).some(isImage),
  };
}

/** ข้อมูลสินค้าของคำขอ (ชื่อ ประเภท ข้อความค้นหามาตรฐาน) */
async function subjectOf(c, q) {
  if (q.kind === 'rfq_auction') {
    // สินค้าที่ผู้ซื้อเลือกจากรายการ (rfq_product) → กลุ่มสินค้า/รหัสสินค้า ใช้จับคู่มาตรฐานและแม่แบบสเปค
    const f = (await c.query(
      `SELECT f.rfq_id, f.title, f.category, f.description, f.quantity, f.quantity_unit, f.delivery_location, to_char(f.needed_by_date, 'YYYY-MM-DD') AS needed_by_date,
              p.product_code, p.name_th AS product_name, p.domain, p.npk_grade, p.commodity_code, p.keywords
         FROM procurement.rfq f LEFT JOIN procurement.rfq_product p ON p.product_code = f.product_code WHERE f.rfq_id = $1`, [q.rfq_id],
    )).rows[0];
    return {
      kind: q.kind, rfq: f, title: f.title, category: f.category, domain: f.domain || null, commodity_code: f.commodity_code || null,
      hay: `${f.title} ${f.product_name || ''} ${(f.keywords || []).join(' ')} ${f.description || ''}`,
    };
  }
  const r = (await c.query(
    `SELECT r.*, to_char(r.delivery_from, 'YYYY-MM-DD') AS d_from, to_char(r.delivery_to, 'YYYY-MM-DD') AS d_to,
            cm.code AS commodity_code, cm.name_th AS commodity_name, cm.domain AS commodity_domain, cm.standard_packaging, cm.spec_id AS commodity_spec_id
       FROM procurement.sourcing_round r LEFT JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id WHERE r.round_id = $1`, [q.round_id],
  )).rows[0];
  return {
    kind: q.kind, round: r, title: r.product_description, category: null, domain: r.commodity_domain || 'rice', commodity_code: r.commodity_code,
    hay: `${r.product_description} ${r.commodity_name || ''} ${r.variety || ''} ${r.rice_type || ''}${r.buyer_type === 'export' ? ' ส่งออก export' : ''}`,
  };
}

/** มาตรฐานในคลังที่ตรงกับสินค้า */
async function matchStandards(c, sub) {
  return (await c.query(
    `SELECT standard_id FROM procurement.market_standard s
      WHERE s.active AND (
        ($1::text IS NOT NULL AND $1 = ANY (s.commodity_codes))
        OR (($2::text IS NOT NULL AND $2 = ANY (s.domains)) OR ($3::text IS NOT NULL AND $3 = ANY (s.rfq_categories)))
           AND (cardinality(s.keywords) = 0 OR EXISTS (SELECT 1 FROM unnest(s.keywords) k WHERE $4 ILIKE '%' || k || '%')))
      ORDER BY s.kind, s.code`, [sub.commodity_code, sub.domain, sub.category, sub.hay],
  )).rows.map((x) => x.standard_id);
}

async function initialContent(c, q, sub) {
  if (sub.kind === 'rfq_auction') {
    const f = sub.rfq;
    const conditions = [];
    if (f.delivery_location || f.needed_by_date) conditions.push({ topic: 'delivery', text: [f.delivery_location ? `ส่งที่ ${f.delivery_location}` : '', f.needed_by_date ? `ภายใน ${f.needed_by_date}` : ''].filter(Boolean).join(' · ') });
    // สินค้าในรายการที่ผูกแม่แบบคุณภาพ (เช่น ปุ๋ยยูเรีย 46-0-0) → เติมค่าคุณภาพให้
    let ps = null;
    if (f.commodity_code) {
      ps = (await c.query(
        `SELECT p.spec_code, p.version, p.standard_reference, p.pack_size, p.parameters FROM procurement.commodity cm
           JOIN procurement.product_spec p ON p.spec_id = cm.spec_id WHERE cm.code = $1`, [f.commodity_code],
      )).rows[0] || null;
    }
    return {
      spec: {
        name: f.title, grade: f.npk_grade || null, description: f.description || null, spec_code: ps ? ps.spec_code : null, version: ps ? ps.version : null,
        standard_reference: ps ? ps.standard_reference : null, packaging: ps ? ps.pack_size : null,
        parameters: ((ps && ps.parameters) || []).filter((p) => p && p.name).map((p) => ({ name: p.name, unit: p.unit || null, min: num(p.min), max: num(p.max), target: num(p.target), method: p.method || null, required: p.required !== false })),
      },
      conditions,
    };
  }
  const r = sub.round;
  const specId = r.spec_id || r.commodity_spec_id;
  const ps = specId ? (await c.query('SELECT spec_code, version, name, standard_reference, description, pack_size, parameters FROM procurement.product_spec WHERE spec_id = $1', [specId])).rows[0] : null;
  const qr = Array.isArray(r.quality_requirements) ? r.quality_requirements : [];
  const params = (qr.length ? qr : (ps ? ps.parameters : [])) || [];
  const spec = {
    name: r.product_description,
    spec_code: ps ? ps.spec_code : null, version: ps ? ps.version : null, grade: r.grade || null,
    standard_reference: ps ? ps.standard_reference : null,
    packaging: r.packaging || (ps && ps.pack_size) || r.standard_packaging || null,
    description: ps && ps.description && !/^แม่แบบเริ่มต้น/.test(ps.description) ? ps.description : null,
    parameters: params.filter((p) => p && p.name).map((p) => ({ name: p.name, unit: p.unit || null, min: num(p.min), max: num(p.max), target: num(p.target), method: p.method || null, required: p.required !== false })),
  };
  const conditions = [];
  conditions.push({ topic: 'delivery', text: `ส่งมอบ ${r.d_from} ถึง ${r.d_to}${r.delivery_province ? ` · จ.${r.delivery_province}` : ''}${r.delivery_address ? ` · ${r.delivery_address}` : ''}` });
  if (r.packaging) conditions.push({ topic: 'packaging', text: r.packaging });
  if (r.payment_terms) conditions.push({ topic: 'payment', text: r.payment_terms });
  if (r.deduction_terms) conditions.push({ topic: 'penalty', text: r.deduction_terms });
  if (r.weight_tolerance_percent !== null && r.weight_tolerance_percent !== undefined) conditions.push({ topic: 'quality', text: `น้ำหนักต้นทาง-ปลายทางคลาดเคลื่อนได้ไม่เกิน ${Number(r.weight_tolerance_percent)}%` });
  if (r.notes) conditions.push({ topic: 'other', text: r.notes });
  return { spec, conditions: conditions.filter((x) => x.text && x.text.length <= 2000) };
}

/** สร้างเอกสารประกอบตลาดตอนขอเปิดตลาด (ธุรกรรมเดียวกัน) */
async function validIds(c, list) {
  if (!Array.isArray(list) || list.length > 20 || !list.every((x) => UUID_RE.test(str(x)))) throw httpErr(400, 'invalid_standard_ids');
  const ids = [...new Set(list.map(String))];
  const n = ids.length ? (await c.query('SELECT count(*)::int AS n FROM procurement.market_standard WHERE standard_id = ANY ($1::uuid[]) AND active', [ids])).rows[0].n : 0;
  if (n !== ids.length) throw httpErr(400, 'invalid_standard_ids');
  return ids;
}
function decodeFiles(files) {
  // eslint-disable-next-line global-require
  const storage = require('./storage');
  if (files === undefined || files === null) return [];
  if (!Array.isArray(files) || files.length > 3) throw httpErr(400, 'invalid_standard_files', { max: 3 });
  return files.map((f) => {
    const name = str(f && f.filename).slice(0, 200);
    const contentType = str(f && f.content_type);
    if (!name) throw httpErr(400, 'missing_filename');
    let buf;
    try { buf = storage.decodeBase64Payload(String((f && f.file_base64) || ''), contentType); } catch (e) { throw httpErr(400, e.message); }
    return { name, contentType, buf, label: str(f.label).slice(0, 200) || `มาตรฐานสินค้า: ${name}` };
  });
}

/**
 * ผู้ซื้อต้องแนบมาตรฐานสินค้าตอนขอเปิดตลาด — ตรวจก่อนบันทึกคำขอ
 *   standardIds = มาตรฐานจากคลังที่ผู้ซื้อเลือก (ไม่ส่ง = ใช้ที่ระบบแนะนำตามสินค้า) · standardFiles = ไฟล์มาตรฐานที่ผู้ซื้อแนบเอง (≤ 3)
 *   ไม่มีทั้งสองอย่าง (และไม่มีชุดเดิมจากคำขอก่อนหน้า) = 400 market_standard_required
 */
async function checkRequestStandards(c, q, { standardIds, standardFiles } = {}) {
  const files = decodeFiles(standardFiles);
  let ids;
  if (standardIds !== undefined && standardIds !== null) ids = await validIds(c, standardIds);
  else ids = await matchStandards(c, await subjectOf(c, q));
  if (!ids.length && !files.length) {
    const key = q.kind === 'rfq_auction' ? 'rfq_id' : 'round_id';
    const prev = (await c.query(
      `SELECT 1 FROM procurement.market_terms t JOIN procurement.market_open_request r ON r.request_id = t.request_id
        WHERE r.${key} = $1 AND (cardinality(t.standard_ids) > 0 OR t.attachments @> '[{"kind":"standard"}]') LIMIT 1`, [q[key]],
    )).rows[0];
    if (!prev) throw httpErr(400, 'market_standard_required');
  }
  return { ids: standardIds !== undefined && standardIds !== null ? ids : null, files };
}

async function saveFiles(c, files, { subjectType, subjectId, by, kind }) {
  // eslint-disable-next-line global-require
  const storage = require('./storage');
  const out = [];
  for (const f of files) {
    // eslint-disable-next-line no-await-in-loop
    const saved = await storage.saveFile(f.buf, { originalFilename: f.name, contentType: f.contentType });
    // eslint-disable-next-line no-await-in-loop
    const row = (await c.query(
      `INSERT INTO storage.file_object (owner_subject_type, owner_subject_id, purpose, original_filename, content_type, byte_size, sha256_hash, storage_path, uploaded_by)
       VALUES ($1, $2, 'market_terms', $3, $4, $5, $6, $7, $8) RETURNING file_id`,
      [subjectType, subjectId || null, f.name, f.contentType, saved.byteSize, saved.sha256Hash, saved.storagePath, by],
    )).rows[0];
    out.push({ file_id: row.file_id, name: f.name, label: f.label, content_type: f.contentType, byte_size: saved.byteSize, added_by: subjectType === 'platform' ? 'admin' : 'buyer', kind });
  }
  return out;
}

async function init(c, q, { conditions, standards } = {}) {
  const extra = conditions ? cleanConditions(conditions) : [];
  const key = q.kind === 'rfq_auction' ? 'rfq_id' : 'round_id';
  const prev = (await c.query(
    `SELECT t.* FROM procurement.market_terms t JOIN procurement.market_open_request q ON q.request_id = t.request_id
      WHERE q.${key} = $1 AND q.request_id <> $2 ORDER BY q.created_at DESC LIMIT 1`, [q[key], q.request_id],
  )).rows[0];
  let spec; let conds; let stdIds; let atts = [];
  if (prev) {
    ({ spec } = prev); conds = prev.conditions; stdIds = prev.standard_ids; atts = prev.attachments || [];
  } else {
    const sub = await subjectOf(c, q);
    const ini = await initialContent(c, q, sub);
    spec = ini.spec; conds = ini.conditions; stdIds = await matchStandards(c, sub);
  }
  // มาตรฐานที่ผู้ซื้อเลือก/แนบมากับคำขอ (checkRequestStandards)
  if (standards && standards.ids) stdIds = standards.ids;
  if (standards && standards.files && standards.files.length) {
    atts = [...atts, ...await saveFiles(c, standards.files, { subjectType: 'organization', subjectId: q.org_id, by: `org:${q.org_id}`, kind: 'standard' })].slice(0, MAX_FILES);
  }
  await c.query(
    `INSERT INTO procurement.market_terms (request_id, spec, conditions, standard_ids, attachments, updated_by)
     VALUES ($1, $2, $3, $4, $5, 'system') ON CONFLICT (request_id) DO NOTHING`,
    [q.request_id, JSON.stringify(spec), JSON.stringify([...conds, ...extra].slice(0, 20)), stdIds, JSON.stringify(atts)],
  );
}

async function loadTerms(c, q, lock = false) {
  let t = (await c.query(`SELECT * FROM procurement.market_terms WHERE request_id = $1${lock ? ' FOR UPDATE' : ''}`, [q.request_id])).rows[0];
  if (!t) { await init(c, q); t = (await c.query(`SELECT * FROM procurement.market_terms WHERE request_id = $1${lock ? ' FOR UPDATE' : ''}`, [q.request_id])).rows[0]; }
  return t;
}

/** ใครเปิดดูได้ · role = buyer | admin | seller */
async function access(c, requestId, subject) {
  if (!UUID_RE.test(str(requestId))) throw httpErr(404, 'request_not_found');
  const q = (await c.query('SELECT * FROM procurement.market_open_request WHERE request_id = $1', [requestId])).rows[0];
  if (!q) throw httpErr(404, 'request_not_found');
  if (subject.subjectType === 'platform') return { q, role: 'admin', editable: q.status === 'pending' };
  if (subject.subjectType !== 'organization') throw httpErr(404, 'request_not_found');
  const me = subject.subjectId;
  if (q.org_id === me) return { q, role: 'buyer', editable: q.status === 'pending' };
  // ความต้องการซื้อที่หยงเปิดให้ผู้ส่งออก: ผู้ส่งออก (ผู้ซื้อ) และหยงเห็นแบบผู้ซื้อ
  if (q.kind === 'sourcing_round') {
    const own = (await c.query('SELECT 1 FROM procurement.sourcing_round WHERE round_id = $1 AND (exporter_org_id = $2 OR broker_org_id = $2)', [q.round_id, me])).rows[0];
    if (own) return { q, role: 'buyer', editable: false };
  }
  if (q.status !== 'approved') throw httpErr(404, 'request_not_found');
  const ok = (await c.query(
    `SELECT $2::uuid = ANY (q.invited_org_ids)
         OR EXISTS (SELECT 1 FROM procurement.market_notice n WHERE n.request_id = q.request_id AND n.org_id = $2)
         OR EXISTS (SELECT 1 FROM procurement.auction_invite ai WHERE ai.auction_id = q.auction_id AND ai.org_id = $2)
         OR EXISTS (SELECT 1 FROM procurement.sourcing_round_invite si WHERE si.round_id = q.round_id AND si.supplier_org_id = $2) AS ok
       FROM procurement.market_open_request q WHERE q.request_id = $1`, [q.request_id, me],
  )).rows[0].ok;
  if (ok) return { q, role: 'seller', editable: false };
  // ตลาดเปิดทั่วไป: ผู้ขายที่ยืนยันแล้วและบทบาทตรงกับตลาด (รายใหม่หลังตั้งตลาด)
  const closed = q.invited_org_ids.length > 0 || (q.kind === 'rfq_auction'
    ? (await c.query('SELECT invite_only FROM procurement.auction WHERE auction_id = $1', [q.auction_id])).rows[0]?.invite_only
    : (await c.query(`SELECT invite_only OR procurement_method NOT IN ('open', 'reverse_auction') AS x FROM procurement.sourcing_round WHERE round_id = $1`, [q.round_id])).rows[0]?.x);
  if (!closed) {
    // eslint-disable-next-line global-require
    const roles = await require('./marketApproval').sellerRolesOf(c, q);
    const v = (await c.query(
      `SELECT 1 FROM identity.organization o JOIN identity.organization_role x ON x.org_id = o.org_id AND x.status = 'Verified'
        WHERE o.org_id = $1 AND o.kyb_status = 'Verified' AND ($2::text[] IS NULL OR x.role_type = ANY ($2::text[])) LIMIT 1`, [me, roles],
    )).rows[0];
    if (v) return { q, role: 'seller', editable: false };
  }
  throw httpErr(404, 'request_not_found');
}

async function update(c, q, body, by) {
  if (q.status !== 'pending') throw httpErr(409, 'market_terms_locked');
  const t = await loadTerms(c, q, true);
  const spec = body.spec !== undefined ? cleanSpec(body.spec) : t.spec;
  const conditions = body.conditions !== undefined ? cleanConditions(body.conditions) : t.conditions;
  let ids = t.standard_ids;
  if (body.standard_ids !== undefined) {
    ids = await validIds(c, body.standard_ids);
  }
  await c.query(
    'UPDATE procurement.market_terms SET spec = $2, conditions = $3, standard_ids = $4, updated_by = $5, updated_at = now() WHERE request_id = $1',
    [q.request_id, JSON.stringify(spec), JSON.stringify(conditions), ids, by],
  );
}

async function addFile(c, q, body, { subjectType, subjectId, by }) {
  if (q.status !== 'pending') throw httpErr(409, 'market_terms_locked');
  // eslint-disable-next-line global-require
  const storage = require('./storage');
  const t = await loadTerms(c, q, true);
  if ((t.attachments || []).length >= MAX_FILES) throw httpErr(409, 'too_many_files', { max: MAX_FILES });
  const contentType = str(body.content_type);
  const name = str(body.filename).slice(0, 200);
  if (!name) throw httpErr(400, 'missing_filename');
  let buf;
  try { buf = storage.decodeBase64Payload(String(body.file_base64 || ''), contentType); } catch (e) { throw httpErr(400, e.message); }
  const saved = await storage.saveFile(buf, { originalFilename: name, contentType });
  const f = (await c.query(
    `INSERT INTO storage.file_object (owner_subject_type, owner_subject_id, purpose, original_filename, content_type, byte_size, sha256_hash, storage_path, uploaded_by)
     VALUES ($1, $2, 'market_terms', $3, $4, $5, $6, $7, $8) RETURNING file_id`,
    [subjectType, subjectId || null, name, contentType, saved.byteSize, saved.sha256Hash, saved.storagePath, by],
  )).rows[0];
  const label = str(body.label).slice(0, 200) || name;
  // kind: image = ภาพสินค้า · standard = เอกสารมาตรฐานสินค้า · other = เอกสารอื่น (ไม่ระบุ = ตามชนิดไฟล์)
  const kind = FILE_KINDS.includes(body.kind) ? body.kind : (/^image\//.test(contentType) ? 'image' : 'other');
  const att = { file_id: f.file_id, name, label, content_type: contentType, byte_size: saved.byteSize, added_by: subjectType === 'platform' ? 'admin' : 'buyer', kind };
  await c.query(
    'UPDATE procurement.market_terms SET attachments = attachments || $2::jsonb, updated_by = $3, updated_at = now() WHERE request_id = $1',
    [q.request_id, JSON.stringify([att]), by],
  );
  return att;
}

async function removeFile(c, q, fileId, by) {
  if (q.status !== 'pending') throw httpErr(409, 'market_terms_locked');
  const t = await loadTerms(c, q, true);
  const list = (t.attachments || []).filter((a) => a.file_id !== fileId);
  if (list.length === (t.attachments || []).length) throw httpErr(404, 'file_not_found');
  await c.query('UPDATE procurement.market_terms SET attachments = $2, updated_by = $3, updated_at = now() WHERE request_id = $1', [q.request_id, JSON.stringify(list), by]);
}

const STD_COLS = 's.standard_id, s.code, s.title, s.issuer, s.kind, s.summary, s.url, s.file_id, f.original_filename AS file_name, f.byte_size AS file_size';
async function liveStandards(c, ids) {
  if (!ids || !ids.length) return [];
  const rows = (await c.query(
    `SELECT ${STD_COLS} FROM procurement.market_standard s LEFT JOIN storage.file_object f ON f.file_id = s.file_id WHERE s.standard_id = ANY ($1::uuid[])`, [ids],
  )).rows;
  return ids.map((id) => rows.find((r) => r.standard_id === id)).filter(Boolean);
}

const fingerprint = (spec, conditions, standards, attachments) => crypto.createHash('sha256')
  .update(JSON.stringify({ spec, conditions, standards: standards.map((s) => [s.code, s.title, s.file_id]), attachments: attachments.map((a) => a.file_id) })).digest('hex');

/**
 * ตอนตั้งตลาด: ต้องครบ — สเปค · มาตรฐานสินค้าอย่างน้อย 1 รายการ · เงื่อนไขเพิ่มเติมของผู้ซื้อ · ภาพสินค้า (+ รายชื่อผู้ขายที่เชิญ: extraMissing)
 * ไม่ครบ = 409 market_setup_incomplete { missing } · ครบแล้วบันทึกภาพนิ่งมาตรฐาน
 */
async function finalize(c, q, by, { extraMissing = [] } = {}) {
  const t = await loadTerms(c, q, true);
  const ck = checklist(t);
  const missing = [...Object.keys(ck).filter((k) => !ck[k]), ...extraMissing];
  if (missing.length) throw httpErr(409, 'market_setup_incomplete', { missing });
  const standards = await liveStandards(c, t.standard_ids);
  await c.query(
    `UPDATE procurement.market_terms SET standards_snapshot = $2, content_sha256 = $3, finalized_at = now(), finalized_by = $4 WHERE request_id = $1`,
    [q.request_id, JSON.stringify(standards), fingerprint(t.spec, t.conditions, standards, t.attachments || []), by],
  );
}

/** ตลาดที่ผู้ซื้อเปิดเอง (ไม่ผ่านทีมงาน): ตรวจแล้วว่ามีมาตรฐาน (checkRequestStandards) · บันทึกภาพนิ่งทันที */
async function finalizeDirect(c, q, by) {
  const t = await loadTerms(c, q, true);
  const standards = await liveStandards(c, t.standard_ids);
  await c.query(
    `UPDATE procurement.market_terms SET standards_snapshot = $2, content_sha256 = $3, finalized_at = now(), finalized_by = $4 WHERE request_id = $1`,
    [q.request_id, JSON.stringify(standards), fingerprint(t.spec, t.conditions, standards, t.attachments || []), by],
  );
}

/** ข้อมูลตลาดสำหรับหัวเอกสาร */
async function marketHeader(c, q) {
  const row = (await c.query(
    `SELECT q.kind, q.status, q.opened_starts_at, q.opened_closes_at, cardinality(q.invited_org_ids) AS invited_count, o.org_name AS buyer_name,
            f.title, f.quantity AS rfq_quantity, f.quantity_unit, f.category,
            r.round_no, r.product_description, r.quantity AS round_tons, r.original_unit, r.original_quantity, r.procurement_method,
            COALESCE(a.invite_only, r.invite_only, false) AS invite_only
       FROM procurement.market_open_request q JOIN identity.organization o ON o.org_id = q.org_id
       LEFT JOIN procurement.rfq f ON f.rfq_id = q.rfq_id LEFT JOIN procurement.auction a ON a.auction_id = q.auction_id
       LEFT JOIN procurement.sourcing_round r ON r.round_id = q.round_id WHERE q.request_id = $1`, [q.request_id],
  )).rows[0];
  return row;
}

/** ข้อมูลแสดงผล · ผู้ขายในตลาดข้าว/วัตถุดิบ/ปุ๋ยไม่เห็นชื่อผู้ซื้อ (เหมือนหน้าเว็บ) */
async function view(c, q, role) {
  const t = await loadTerms(c, q);
  const standards = t.standards_snapshot || await liveStandards(c, t.standard_ids);
  const market = await marketHeader(c, q);
  if (role === 'seller' && q.kind === 'sourcing_round') market.buyer_name = null;
  return {
    request_id: q.request_id, role, editable: role !== 'seller' && q.status === 'pending', status: q.status, kind: q.kind, market,
    spec: t.spec, conditions: t.conditions.map((x) => ({ ...x, topic_th: TOPICS[x.topic] || TOPICS.other })), standards: standards.map((s) => ({ ...s, kind_th: KIND_TH[s.kind] || s.kind })),
    attachments: (t.attachments || []).map((a) => ({ ...a, is_image: isImage(a), is_standard: isStdDoc(a) })), finalized_at: t.finalized_at, content_sha256: t.content_sha256, updated_at: t.updated_at,
    checklist: checklist(t),
  };
}

/** ไฟล์ที่ผู้มีสิทธิ์ดาวน์โหลดได้: ไฟล์แนบของผู้ซื้อ/ทีมงาน + ไฟล์มาตรฐานที่ใช้ */
async function fileOf(c, q, fileId) {
  if (!UUID_RE.test(str(fileId))) throw httpErr(404, 'file_not_found');
  const v = await view(c, q, 'admin');
  const ok = v.attachments.some((a) => a.file_id === fileId) || v.standards.some((s) => s.file_id === fileId);
  if (!ok) throw httpErr(404, 'file_not_found');
  const f = (await c.query('SELECT original_filename, content_type, storage_path FROM storage.file_object WHERE file_id = $1', [fileId])).rows[0];
  if (!f) throw httpErr(404, 'file_not_found');
  return f;
}

/** คลังมาตรฐาน (ทุกบทบาทอ่านได้) · suggested = ตรงกับสินค้าของคำขอ */
async function listStandards(c, { q = '', requestId = null, all = false, rfqId = null, commodityId = null, text = '', buyerType = '', domain = '', category = '' } = {}) {
  let suggested = [];
  if (requestId && UUID_RE.test(requestId)) {
    const req = (await c.query('SELECT * FROM procurement.market_open_request WHERE request_id = $1', [requestId])).rows[0];
    if (req) suggested = await matchStandards(c, await subjectOf(c, req));
  } else if (rfqId && UUID_RE.test(rfqId)) {
    // ก่อนขอเปิดประมูล: แนะนำตามประกาศ RFQ
    if ((await c.query('SELECT 1 FROM procurement.rfq WHERE rfq_id = $1', [rfqId])).rows[0]) suggested = await matchStandards(c, await subjectOf(c, { kind: 'rfq_auction', rfq_id: rfqId }));
  } else if (commodityId && UUID_RE.test(commodityId)) {
    // ก่อนเปิดความต้องการซื้อ: แนะนำตามสินค้าในตลาดข้าว/วัตถุดิบ/ปุ๋ย
    const cm = (await c.query('SELECT code, name_th, domain FROM procurement.commodity WHERE commodity_id = $1', [commodityId])).rows[0];
    if (cm) {
      suggested = await matchStandards(c, {
        commodity_code: cm.code, domain: cm.domain || 'rice', category: null,
        hay: `${str(text).slice(0, 300)} ${cm.name_th}${buyerType === 'export' ? ' ส่งออก export' : ''}`,
      });
    }
  } else if (category) {
    // ก่อนแปลงรอบรวมออเดอร์เป็นประมูล: แนะนำตามหมวด + ชื่อสินค้า
    suggested = await matchStandards(c, { commodity_code: null, domain: /ปุ๋ย/.test(text) ? 'fertilizer' : null, category, hay: str(text).slice(0, 300) });
    } else if (['rice', 'feed', 'fertilizer'].includes(domain)) {
    // ความต้องการซื้อข้าวที่ไม่ได้เลือกรหัสสินค้า (ข้าวเป็นค่าเริ่มต้นของตลาด)
    suggested = await matchStandards(c, { commodity_code: null, domain, category: null, hay: `${str(text).slice(0, 300)} ข้าว${buyerType === 'export' ? ' ส่งออก export' : ''}` });
  }
  const rows = (await c.query(
    `SELECT ${STD_COLS}, s.commodity_codes, s.domains, s.rfq_categories, s.keywords, s.active, s.updated_at
       FROM procurement.market_standard s LEFT JOIN storage.file_object f ON f.file_id = s.file_id
      WHERE ($2 OR s.active) AND ($1 = '' OR s.code ILIKE '%' || $1 || '%' OR s.title ILIKE '%' || $1 || '%' OR s.summary ILIKE '%' || $1 || '%')
      ORDER BY s.active DESC, s.kind, s.code LIMIT 300`, [str(q).slice(0, 80), !!all],
  )).rows;
  return rows.map((r) => ({ ...r, kind_th: KIND_TH[r.kind] || r.kind, suggested: suggested.includes(r.standard_id) }));
}

const arr = (v, re, n = 30) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > n) throw httpErr(400, 'invalid_standard');
  return [...new Set(v.map((x) => str(x)).filter(Boolean))].map((x) => { if (re && !re.test(x)) throw httpErr(400, 'invalid_standard'); return x.slice(0, 60); });
};
function cleanStandard(b) {
  const code = str(b.code); const title = str(b.title);
  if (code.length < 2 || code.length > 80) throw httpErr(400, 'invalid_standard', { field: 'code' });
  if (title.length < 2 || title.length > 300) throw httpErr(400, 'invalid_standard', { field: 'title' });
  const url = str(b.url) || null;
  if (url && (!/^https:\/\/\S+$/.test(url) || url.length > 1000)) throw httpErr(400, 'invalid_standard', { field: 'url' });
  const kind = KIND_TH[b.kind] ? b.kind : 'industrial';
  return {
    code, title, issuer: str(b.issuer).slice(0, 200) || null, kind, summary: str(b.summary).slice(0, 4000) || null, url,
    commodity_codes: arr(b.commodity_codes, /^[A-Z0-9][A-Z0-9-]{1,39}$/), domains: arr(b.domains, /^(rice|feed|fertilizer|other)$/),
    rfq_categories: arr(b.rfq_categories, /^(input_product|produce|processed_good|machinery_service|logistics_transport|other)$/), keywords: arr(b.keywords, null),
    active: b.active !== false,
  };
}
async function saveStandard(c, id, b, by) {
  const s = cleanStandard(b || {});
  const vals = [s.code, s.title, s.issuer, s.kind, s.summary, s.url, s.commodity_codes, s.domains, s.rfq_categories, s.keywords, s.active];
  try {
    if (!id) {
      return (await c.query(
        `INSERT INTO procurement.market_standard (code, title, issuer, kind, summary, url, commodity_codes, domains, rfq_categories, keywords, active, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING standard_id`, [...vals, by],
      )).rows[0];
    }
    const r = (await c.query(
      `UPDATE procurement.market_standard SET code = $1, title = $2, issuer = $3, kind = $4, summary = $5, url = $6, commodity_codes = $7, domains = $8,
              rfq_categories = $9, keywords = $10, active = $11, updated_at = now() WHERE standard_id = $12 RETURNING standard_id`, [...vals, id],
    )).rows[0];
    if (!r) throw httpErr(404, 'standard_not_found');
    return r;
  } catch (e) {
    if (e.code === '23505') throw httpErr(409, 'standard_code_taken');
    throw e;
  }
}
async function setStandardFile(c, id, body, by) {
  // eslint-disable-next-line global-require
  const storage = require('./storage');
  if (!UUID_RE.test(str(id))) throw httpErr(404, 'standard_not_found');
  if (body && body.remove) {
    const r = (await c.query('UPDATE procurement.market_standard SET file_id = NULL, updated_at = now() WHERE standard_id = $1 RETURNING standard_id', [id])).rows[0];
    if (!r) throw httpErr(404, 'standard_not_found');
    return null;
  }
  const contentType = str(body.content_type);
  const name = str(body.filename).slice(0, 200);
  if (!name) throw httpErr(400, 'missing_filename');
  let buf;
  try { buf = storage.decodeBase64Payload(String(body.file_base64 || ''), contentType); } catch (e) { throw httpErr(400, e.message); }
  if ((await c.query('SELECT 1 FROM procurement.market_standard WHERE standard_id = $1', [id])).rows.length === 0) throw httpErr(404, 'standard_not_found');
  const saved = await storage.saveFile(buf, { originalFilename: name, contentType });
  const f = (await c.query(
    `INSERT INTO storage.file_object (owner_subject_type, owner_subject_id, purpose, original_filename, content_type, byte_size, sha256_hash, storage_path, uploaded_by)
     VALUES ('platform', NULL, 'market_standard', $1, $2, $3, $4, $5, $6) RETURNING file_id`,
    [name, contentType, saved.byteSize, saved.sha256Hash, saved.storagePath, by],
  )).rows[0];
  await c.query('UPDATE procurement.market_standard SET file_id = $2, updated_at = now() WHERE standard_id = $1', [id, f.file_id]);
  return f.file_id;
}

module.exports = {
  TOPICS, KIND_TH, checklist, cleanConditions, checkRequestStandards, finalizeDirect, init, access, update, addFile, removeFile, finalize, view, fileOf, listStandards, saveStandard, setStandardFile, httpErr, specComplete,
};
