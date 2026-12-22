/**
 * คำขอไฟล์รายชื่อสมาชิก (ระบบสมาชิกระดับประเทศ ช่วง 8 · security.data_export · grant_national_member_m8.sql)
 *   ขอ (วัตถุประสงค์ + เหตุผล + ข้อมูลที่ต้องใช้) → ผู้ดูแลหน้าที่ privacy/owner ที่ไม่ใช่ผู้ขออนุมัติ → ผู้ขอดาวน์โหลดได้จำกัดครั้งและเวลา
 *   ไฟล์สร้างใหม่ทุกครั้งที่ดาวน์โหลด: ผู้ที่ถอนความยินยอมหรือย้ายจังหวัดแล้วหลุดออกเอง · ไม่เก็บไฟล์ไว้ในระบบ
 *   พันธมิตร: เฉพาะจังหวัดในเขตที่ยังทำงานได้ และเฉพาะผู้ที่ยินยอม partner_contact · ไม่มีเลขบัตร ข้อมูลการเงิน หรือข้อมูลแปลงในทุกกรณี
 */
const crypto = require('crypto');
const PV = require('./provincial');
const M = require('./nationalMember');
const C = require('./memberCatalog');
const { noJit } = require('./memberTxn');
const { buildXlsx } = require('./xlsx');

const { fail } = M;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ROWS = 20000;
/** consent = ความยินยอมที่สมาชิกต้องให้ไว้ (ส่วนกลาง) · พันธมิตรต้องมี partner_contact เสมอ */
const PURPOSES = {
  service: { th: 'แนะนำบริการและติดตามสมาชิกใหม่', consent: [] },
  training: { th: 'จัดอบรมหรือกิจกรรมในพื้นที่', consent: [] },
  news: { th: 'ส่งข่าวสารและโปรโมชัน', consent: ['news'] },
  authority: { th: 'หน่วยงานรัฐขอตามกฎหมาย', consent: [], hq: true },
};
const FIELDS = {
  code: { th: 'เลขสมาชิก', width: 20 }, name: { th: 'ชื่อ', width: 30 }, type: { th: 'ประเภท', width: 14 }, business: { th: 'อาชีพ/ธุรกิจ', width: 34 }, province: { th: 'จังหวัด', width: 16 }, district: { th: 'รหัสอำเภอ', width: 12 }, joined: { th: 'วันที่สมัคร', width: 14 },
  contact: { th: 'ผู้ติดต่อ', width: 24, sensitive: true }, phone: { th: 'เบอร์โทร', width: 16, sensitive: true }, email: { th: 'อีเมล', width: 28, sensitive: true },
};
const STATUS_TH = { pending: 'รออนุมัติ', approved: 'อนุมัติแล้ว', rejected: 'ไม่อนุมัติ', cancelled: 'ยกเลิก', expired: 'หมดอายุ', used: 'ดาวน์โหลดครบแล้ว' };
const ready = async (c) => { if (!(await c.query(`SELECT to_regclass('security.data_export') IS NOT NULL AS ok`)).rows[0].ok) fail(503, 'export_not_ready'); };
const options = (hq) => ({ purposes: Object.entries(PURPOSES).filter(([, p]) => hq || !p.hq).map(([key, p]) => ({ key, th: p.th })), fields: Object.entries(FIELDS).map(([key, f]) => ({ key, th: f.th, sensitive: Boolean(f.sensitive) })) });

/** สมาชิกที่อยู่ในคำขอนี้ ณ ตอนนี้ · regions ว่าง = ทุกจังหวัด (ส่วนกลาง) */
function rowsSql(x, { count = false } = {}) {
  const need = [...(x.office === 'hq' ? [] : ['partner_contact']), ...PURPOSES[x.purpose].consent];
  const args = [x.regions.length ? x.regions : null, need];
  const base = `FROM membership.v_member v WHERE v.status = 'active' AND NOT v.demo AND NOT v.is_agent AND (v.open_accounts > 0 OR v.accounts = 0) AND ($1::text[] IS NULL OR v.region_code = ANY($1::text[]))
      AND NOT EXISTS (SELECT 1 FROM unnest($2::text[]) n(p) WHERE NOT COALESCE((SELECT k.granted AND k.version = cp.version FROM membership.consent k JOIN membership.consent_purpose cp ON cp.purpose = k.purpose WHERE k.member_id = v.member_id AND k.purpose = n.p ORDER BY k.consent_id DESC LIMIT 1), false))`;
  if (count) return { sql: `SELECT count(*)::int AS n ${base}`, args };
  return { sql: `SELECT v.member_code, v.display_name, v.member_type, v.province_name_th, v.district_code, v.created_at, v.contact_name, v.email, v.has_farmer, v.org_types, ${x.fields.includes('phone') ? 'membership.contact_phone(v.member_id)' : 'NULL'} AS phone,
      (SELECT array_agg(b.code ORDER BY b.code) FROM membership.member_business b WHERE b.member_id = v.member_id AND b.removed_at IS NULL) AS codes ${base} ORDER BY v.region_code, v.member_code LIMIT ${MAX_ROWS + 1}`, args };
}
const estimate = async (c, x) => { const q = rowsSql(x, { count: true }); return (await noJit(c, () => c.query(q.sql, q.args))).rows[0].n; };

/** ctx = { office, orgId, isos, actor, name } · พันธมิตร isos = จังหวัดในเขตที่ทำงานได้ */
function read(ctx, b) {
  const hq = ctx.office === 'hq'; const p = PURPOSES[PV.str(b.purpose)]; if (!p || (p.hq && !hq)) fail(400, 'invalid_input', { field: 'purpose' });
  const regions = [...new Set((Array.isArray(b.regions) ? b.regions : []).map((r) => PV.str(r).toUpperCase()))].sort();
  if (regions.some((r) => !/^TH-\d{2}$/.test(r)) || (!hq && !regions.length)) fail(400, 'invalid_input', { field: 'regions' });
  if (!hq && regions.some((r) => !ctx.isos.includes(r))) fail(404, 'province_not_assigned');
  const fields = Object.keys(FIELDS).filter((f) => Array.isArray(b.fields) && b.fields.includes(f)); if (!fields.length) fail(400, 'invalid_input', { field: 'fields' });
  const detail = PV.str(b.detail); if (detail.length < 10 || detail.length > 500) fail(400, 'invalid_input', { field: 'detail' });
  return { office: ctx.office, regions, purpose: PV.str(b.purpose), fields, detail };
}
async function preview(c, ctx, b) { const x = read(ctx, { ...b, detail: 'ประมาณจำนวนก่อนส่งคำขอ' }); return { rows: await estimate(c, x), max_rows: MAX_ROWS }; }
async function request(c, ctx, b) {
  await ready(c); const x = read(ctx, b); const n = await estimate(c, x);
  if (!n) fail(409, 'export_empty'); if (n > MAX_ROWS) fail(409, 'export_too_large', { rows: n, max: MAX_ROWS });
  const r = (await c.query(`INSERT INTO security.data_export (office, agent_org_id, regions, purpose, detail, fields, requested_by, requested_name, estimate) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING export_id`,
    [x.office, ctx.orgId, x.regions, x.purpose, x.detail, x.fields, ctx.actor, ctx.name, n])).rows[0];
  if (!r) fail(409, 'export_duplicate');
  return one(c, r.export_id, ctx);
}

const SEL = `SELECT e.*, o.org_name AS agent_name, (SELECT count(*)::int FROM security.data_export_download d WHERE d.export_id = e.export_id) AS downloads, (SELECT max(d.at) FROM security.data_export_download d WHERE d.export_id = e.export_id) AS last_download_at,
    (SELECT array_agg(p.province_name_th ORDER BY p.province_name_th) FROM registry.province p WHERE p.iso_code = ANY(e.regions)) AS provinces, now() AS now
  FROM security.data_export e LEFT JOIN identity.organization o ON o.org_id = e.agent_org_id`;
function view(r, ctx = {}) {
  const status = r.status !== 'approved' ? r.status : r.downloads >= r.max_downloads ? 'used' : r.expires_at <= r.now ? 'expired' : 'approved'; const mine = r.requested_by === ctx.actor;
  return { export_id: r.export_id, export_no: r.export_no, from: r.office === 'hq' ? 'ส่วนกลาง' : r.agent_name, provinces: r.provinces || [], all_provinces: !r.regions.length, purpose: r.purpose, purpose_th: (PURPOSES[r.purpose] || {}).th || r.purpose, detail: r.detail,
    fields: r.fields.map((k) => ({ key: k, th: (FIELDS[k] || {}).th || k, sensitive: Boolean((FIELDS[k] || {}).sensitive) })), status, status_th: STATUS_TH[status], requested_name: r.requested_name, created_at: r.created_at, estimate: r.estimate,
    decided_name: r.decided_name, decided_at: r.decided_at, decision_note: r.decision_note, expires_at: r.expires_at, max_downloads: r.max_downloads, downloads: r.downloads, last_download_at: r.last_download_at,
    mine, can_download: mine && status === 'approved', can_cancel: mine && r.status === 'pending', can_decide: r.status === 'pending' && Boolean(ctx.approver) && !mine };
}
async function one(c, id, ctx) {
  if (!UUID_RE.test(String(id))) fail(404, 'export_not_found');
  const r = (await c.query(`${SEL} WHERE e.export_id = $1 AND ($2::text IS NULL OR e.office = $2)`, [id, ctx.approver ? null : ctx.office])).rows[0]; if (!r) fail(404, 'export_not_found');
  return view(r, ctx);
}
/** ผู้อนุมัติเห็นทุกคำขอ · คนอื่นเห็นของหน่วยงานตน */
async function list(c, ctx) {
  await ready(c);
  const rows = (await c.query(`${SEL} WHERE ($1::text IS NULL OR e.office = $1) ORDER BY (e.status = 'pending') DESC, e.created_at DESC LIMIT 100`, [ctx.approver ? null : ctx.office])).rows.map((r) => view(r, ctx));
  return { exports: rows, pending: rows.filter((r) => r.can_decide).length, ...options(ctx.office === 'hq') };
}
const lock = async (c, id) => { if (!UUID_RE.test(String(id))) fail(404, 'export_not_found'); const r = (await c.query('SELECT * FROM security.data_export WHERE export_id = $1 FOR UPDATE', [id])).rows[0]; if (!r) fail(404, 'export_not_found'); return r; };
async function decide(c, ctx, id, b) {
  const r = await lock(c, id); if (r.status !== 'pending') fail(409, 'export_decided'); if (r.requested_by === ctx.actor) fail(409, 'export_same_person');
  const note = PV.str(b.note); if (note.length > 300 || (!b.approve && note.length < 3)) fail(400, 'invalid_input', { field: 'note' });
  const int = (v, d, max, field) => { const n = v === undefined || v === '' ? d : Number(v); if (!Number.isInteger(n) || n < 1 || n > max) fail(400, 'invalid_input', { field }); return n; };
  const days = int(b.days, 7, 14, 'days'); const times = int(b.max_downloads, 3, 5, 'max_downloads');
  await c.query(`UPDATE security.data_export SET status = $2, decided_by = $3, decided_name = $4, decided_at = now(), decision_note = $5, expires_at = CASE WHEN $2 = 'approved' THEN now() + make_interval(days => $6) END, max_downloads = $7 WHERE export_id = $1`,
    [id, b.approve ? 'approved' : 'rejected', ctx.actor, ctx.name, note || null, days, times]);
  return one(c, id, ctx);
}
async function cancel(c, ctx, id) {
  const r = await lock(c, id); if (r.office !== ctx.office || r.requested_by !== ctx.actor) fail(404, 'export_not_found'); if (r.status !== 'pending') fail(409, 'export_decided');
  await c.query(`UPDATE security.data_export SET status = 'cancelled' WHERE export_id = $1`, [id]); return one(c, id, ctx);
}
const th = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short' });
/** สร้างไฟล์ · นับและบันทึกในธุรกรรมเดียวกับการสร้าง */
async function download(c, ctx, id, ipHash = null) {
  const r = await lock(c, id); if (r.office !== ctx.office || r.requested_by !== ctx.actor) fail(404, 'export_not_found');
  const v = await one(c, id, ctx); if (!v.can_download) fail(409, v.status === 'expired' ? 'export_expired' : v.status === 'used' ? 'export_used' : 'export_not_approved');
  if (r.office !== 'hq' && r.regions.some((x) => !ctx.isos.includes(x))) fail(409, 'territory_changed'); // เขตสิ้นสุดหรือถูกระงับหลังอนุมัติ
  const q = rowsSql(r); const rows = (await noJit(c, () => c.query(q.sql, q.args))).rows; if (rows.length > MAX_ROWS) fail(409, 'export_too_large', { max: MAX_ROWS });
  const cell = { code: (m) => m.member_code, name: (m) => m.display_name, type: (m) => (m.member_type === 'organization' ? 'องค์กร' : 'บุคคล'), province: (m) => m.province_name_th, district: (m) => m.district_code,
    business: (m) => ((m.codes || []).length ? m.codes.map((k) => (C.BY_CODE.get(k) || { th: k }).th) : [...(m.has_farmer ? ['เกษตรกร'] : []), ...(m.org_types || []).map(M.orgTh)]).join(', '),
    joined: (m) => new Date(new Date(m.created_at).getTime() + 7 * 3600e3).toISOString().slice(0, 10), contact: (m) => m.contact_name, phone: (m) => (/^\+66\d{8,9}$/.test(m.phone || '') ? `0${m.phone.slice(3)}` : m.phone), email: (m) => m.email };
  const buf = buildXlsx([
    { name: 'รายชื่อ', columns: r.fields.map((k) => ({ header: FIELDS[k].th, width: FIELDS[k].width, type: 'text' })), rows: rows.map((m) => r.fields.map((k) => cell[k](m) || '')) },
    { name: 'เงื่อนไขการใช้', columns: [{ header: 'เรื่อง', width: 24 }, { header: 'รายละเอียด', width: 80 }], rows: [['เลขที่คำขอ', r.export_no], ['ผู้ขอ', r.requested_name === v.from ? v.from : `${r.requested_name} (${v.from})`], ['ผู้อนุมัติ', r.decided_name], ['วัตถุประสงค์', v.purpose_th], ['รายละเอียด', r.detail],
      ['พื้นที่', v.all_provinces ? 'ทุกจังหวัด' : v.provinces.join(', ')], ['ดาวน์โหลดเมื่อ', th(new Date())], ['จำนวน', String(rows.length)], ['ข้อกำหนด', 'ใช้ตามวัตถุประสงค์นี้เท่านั้น ห้ามส่งต่อหรือเผยแพร่ และให้ลบไฟล์เมื่อใช้งานเสร็จ การดาวน์โหลดทุกครั้งถูกบันทึกชื่อผู้ดาวน์โหลด']] },
  ]);
  await c.query('INSERT INTO security.data_export_download (export_id, actor, actor_name, rows, sha256, ip_hash) VALUES ($1, $2, $3, $4, $5, $6)', [id, ctx.actor, ctx.name, rows.length, crypto.createHash('sha256').update(buf).digest('hex'), ipHash]);
  return { buf, name: `agrolink-${r.export_no}.xlsx`, rows: rows.length };
}
module.exports = { PURPOSES, FIELDS, ready, preview, request, list, one, decide, cancel, download };
