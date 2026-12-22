/**
 * งานข้ามแดน (ระบบขนส่งรวม ช่วง 8 — db/grant_logistics_border_lg8.sql)
 * ระบบจัดรถเฉพาะช่วงไทย: นำเข้า = เริ่มที่จุดส่งมอบฝั่งไทย · ส่งออก = จบที่จุดส่งมอบฝั่งไทย · ช่วงลาวเก็บเป็นข้อมูลอ้างอิง
 *   read / save        ข้อมูลข้ามแดนตอนเรียกรถ (body.border)
 *   release            สถานะปล่อยสินค้า: pending ↔ held → released (ผู้ยืนยัน เลขอ้างอิง เวลา)
 *   beforePickup       นำเข้ายังไม่ปล่อย = 422 not_released (ฐานข้อมูลตรวจซ้ำ)
 *   handover           ส่งมอบระหว่างรถสองฝั่ง: เทียบซีลกับเอกสาร + ลายเซ็นสองฝ่าย
 *   permitted          สิทธิ์ข้ามแดนที่ทีมงานตรวจแล้วและไม่หมดอายุก่อนจบงาน (เฉพาะงาน scope = cross)
 */
const FB = require('./fleetBooking');
const WP = require('./workProof');
const NT = require('./workNotify');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { httpErr } = FB;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v) => String(v ?? '').trim();
const bad = (field) => { throw httpErr(400, 'invalid_input', { field }); };
const norm = (v) => str(v).toUpperCase().replace(/[^0-9A-Zก-๙]/g, '');
const th = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const DIR_TH = { import: 'นำเข้า', export: 'ส่งออก' };
const PROVINCES = new Set(Object.values(TH_PROVINCE_NAME));
const log = (c, action, { jobId = null, permitId = null, borderId = null, detail = {}, actor }) => c.query('INSERT INTO logistics.border_log (job_id, permit_id, border_id, action, detail, actor) VALUES ($1, $2, $3, $4, $5, $6)', [jobId, permitId, borderId, action, JSON.stringify(detail), actor]);
const text = (v, field, max) => { const t = str(v); if (t.length > max) bad(`border.${field}`); return t || null; };
const time = (v, field) => { if (v === undefined || v === null || v === '') return null; const d = new Date(v); if (Number.isNaN(d.getTime())) bad(`border.${field}`); return d; };
const settings = async (c) => (await c.query('SELECT cross_border_enabled, cost_per_km::float8 AS cost_per_km, wait_cost_per_hour::float8 AS wait_cost_per_hour, swap_cost::float8 AS swap_cost FROM logistics.transport_settings')).rows[0];
const points = async (c, { all = false } = {}) => (await c.query('SELECT border_id, code, name, foreign_name, country, province, handover_name, lat::float8 AS lat, lng::float8 AS lng, hours_note, status FROM logistics.border_point WHERE $1 OR status = \'active\' ORDER BY status, code DESC', [all])).rows;

const LEG = { carrier_name: 150, plate: 40, driver_name: 120, phone: 30, container_no: 20, from: 200 };
/** body.border → แถวของ work_border (ยังไม่มี job_id) */
async function read(c, b) {
  if (!b || typeof b !== 'object') return null; const p = UUID_RE.test(str(b.border_id)) ? (await c.query('SELECT * FROM logistics.border_point WHERE border_id = $1', [b.border_id])).rows[0] : null; if (!p) throw httpErr(404, 'border_not_found'); if (p.status !== 'active') throw httpErr(409, 'border_not_active', { border: p.name });
  const direction = str(b.direction); if (!DIR_TH[direction]) bad('border.direction'); const scope = str(b.scope) || 'th_only'; if (!['th_only', 'cross'].includes(scope)) bad('border.scope'); if (scope === 'cross' && !(await settings(c)).cross_border_enabled) throw httpErr(422, 'cross_border_disabled');
  const cutoff = time(b.cutoff_at, 'cutoff_at'); if (direction === 'export' && !cutoff) bad('border.cutoff_at');
  const f = b.foreign_leg && typeof b.foreign_leg === 'object' ? b.foreign_leg : {}; const leg = {}; for (const [k, max] of Object.entries(LEG)) { const t = text(f[k], `foreign_leg.${k}`, max); if (t) leg[k] = t; }
  return { point: p, row: { border_id: p.border_id, direction, scope, doc_ref: text(b.doc_ref, 'doc_ref', 200), seal_no: text(b.seal_no, 'seal_no', 60), cutoff_at: direction === 'export' ? cutoff : null, expected_at: direction === 'import' ? time(b.expected_at, 'expected_at') : null, foreign_leg: Object.keys(leg).length ? JSON.stringify(leg) : null } };
}
/** ปลายที่ระบบจัดรถต้องอยู่ในไทย · ส่งออกต้องถึงด่านทันตามเวลาที่วางไว้ — x = { origin, dest (จังหวัด), start, minutes (ถึงด่าน) } */
function assertPlan({ row, point }, x) {
  if (row.scope === 'th_only' && !PROVINCES.has(str(row.direction === 'import' ? x.origin : x.dest))) throw httpErr(422, 'thai_handover_required', { direction: row.direction, border: point.name });
  if (row.direction === 'export') { const at = new Date(x.start.getTime() + x.minutes * 60e3); if (at > row.cutoff_at) throw httpErr(422, 'border_cutoff_missed', { border: point.name, arrive_at: at, cutoff_at: row.cutoff_at }); }
}
async function save(c, jobId, b, actor) {
  const cols = Object.keys(b.row); await c.query(`INSERT INTO logistics.work_border (job_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')})`, [jobId, ...cols.map((k) => b.row[k])]);
  if (b.row.direction === 'import' && b.row.seal_no) await c.query('UPDATE logistics.work_rig SET seal_no = $2 WHERE job_id = $1 AND uses_container', [jobId, b.row.seal_no]);
  await log(c, 'created', { jobId, borderId: b.row.border_id, detail: { direction: b.row.direction, doc_ref: b.row.doc_ref }, actor });
}
const borderOf = async (c, jobId, lock = false) => (await c.query(`SELECT b.*, p.name AS border_name, p.code FROM logistics.work_border b JOIN logistics.border_point p ON p.border_id = b.border_id WHERE b.job_id = $1${lock ? ' FOR UPDATE OF b' : ''}`, [jobId])).rows[0] || null;

// ---------------------------------------------------------------- สถานะปล่อยสินค้า
/** body: { status: released|held|pending, released_by_name, release_ref, released_at?, files?, reason?, expected_at? } — ผู้เรียกรถหรือทีมงาน */
async function release(c, j, b, { actor }) {
  const w = await borderOf(c, j.job_id, true); if (!w) throw httpErr(409, 'not_a_border_job'); if (!['open', 'assigned'].includes(j.status)) throw httpErr(409, 'job_already_moving', { status: j.status }); const to = str(b.status); if (!['released', 'held', 'pending'].includes(to)) bad('status');
  const set = { release_status: to, hold_reason: null, released_at: null, released_by_name: null, release_ref: null, released_actor: null };
  if (to === 'released') {
    const who = str(b.released_by_name); const ref = str(b.release_ref); if (who.length < 2 || who.length > 120) bad('released_by_name'); if (ref.length < 2 || ref.length > 100) bad('release_ref'); const at = b.released_at ? new Date(b.released_at) : new Date(); if (Number.isNaN(at.getTime()) || at.getTime() > Date.now() + 5 * 60e3) bad('released_at');
    Object.assign(set, { released_at: at, released_by_name: who, release_ref: ref, released_actor: actor }); await WP.saveFiles(c, 'border_release', j.job_id, WP.readFiles(b.files, { pdf: true }), actor);
  } else if (to === 'held') { const why = str(b.reason); if (why.length < 3 || why.length > 300) throw httpErr(400, 'reason_required'); set.hold_reason = why; }
  if (to !== 'released' && b.expected_at !== undefined) set.expected_at = time(b.expected_at, 'expected_at');
  const cols = Object.keys(set); await c.query(`UPDATE logistics.work_border SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE job_id = $1`, [j.job_id, ...cols.map((k) => set[k])]);
  await log(c, `release_${to}`, { jobId: j.job_id, borderId: w.border_id, detail: { ref: set.release_ref, by: set.released_by_name, reason: set.hold_reason, expected_at: set.expected_at }, actor });
  if (j.carrier_org_id && (to !== w.release_status || set.expected_at)) await NT.add(c, { org: j.carrier_org_id }, { kind: 'transport_job', id: j.job_id }, to === 'released' ? `🟢 ${j.job_no}: ด่านปล่อยสินค้าแล้ว` : to === 'held' ? `⛔ ${j.job_no}: สินค้าถูกกักที่ด่าน` : `🕒 ${j.job_no}: รอปล่อยสินค้า`, to === 'released' ? `${w.border_name} · เลขอ้างอิง ${set.release_ref} · เข้ารับสินค้าได้` : `${w.border_name}${set.hold_reason ? ` · ${set.hold_reason}` : ''}${set.expected_at ? ` · คาดว่าปล่อย ${th(set.expected_at)}` : ''}`, '/logistics/dashboard.html?page=transport-jobs');
  return { ok: true, release_status: to };
}
/** แก้เลขเอกสาร ซีล เวลา หรือข้อมูลช่วงลาว ก่อนรับสินค้า · เปลี่ยนซีลต้องมีเหตุผล */
async function update(c, j, b, { actor }) {
  const w = await borderOf(c, j.job_id, true); if (!w) throw httpErr(409, 'not_a_border_job'); if (!['open', 'assigned'].includes(j.status)) throw httpErr(409, 'job_already_moving', { status: j.status }); const set = {};
  if (b.doc_ref !== undefined) set.doc_ref = text(b.doc_ref, 'doc_ref', 200); if (b.expected_at !== undefined && w.direction === 'import') set.expected_at = time(b.expected_at, 'expected_at');
  if (b.seal_no !== undefined && norm(b.seal_no) !== norm(w.seal_no)) { const why = str(b.reason); if (w.seal_no && why.length < 3) throw httpErr(400, 'reason_required'); set.seal_no = text(b.seal_no, 'seal_no', 60); if (w.direction === 'import') await c.query('UPDATE logistics.work_rig SET seal_no = $2 WHERE job_id = $1 AND uses_container AND hooked_at IS NULL', [j.job_id, set.seal_no]); }
  if (b.foreign_leg !== undefined) { const leg = {}; for (const [k, max] of Object.entries(LEG)) { const t = text((b.foreign_leg || {})[k], `foreign_leg.${k}`, max); if (t) leg[k] = t; } set.foreign_leg = Object.keys(leg).length ? JSON.stringify(leg) : null; }
  const cols = Object.keys(set); if (!cols.length) return { ok: true }; await c.query(`UPDATE logistics.work_border SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE job_id = $1`, [j.job_id, ...cols.map((k) => set[k])]);
  await log(c, 'updated', { jobId: j.job_id, borderId: w.border_id, detail: { fields: cols, ...(set.seal_no !== undefined ? { seal_from: w.seal_no, seal_to: set.seal_no, reason: str(b.reason) } : {}) }, actor }); return { ok: true };
}

// ---------------------------------------------------------------- รับ/ส่งสินค้า
async function beforePickup(c, jobId) {
  const w = await borderOf(c, jobId); if (!w) return null; if (w.direction === 'import' && w.release_status !== 'released') throw httpErr(422, 'not_released', { border: w.border_name, release_status: w.release_status, expected_at: w.expected_at, reason: w.hold_reason }); return w;
}
/** d.handover = { seal_no, name (คู่ส่งมอบฝั่งลาว), plate?, note?, sign_from, sign_to } · ลงนามครบสองฝ่ายก่อนเปลี่ยนผู้ครอบครอง */
async function handover(c, j, w, d, { actor, at = null }) {
  if (!w || w.scope === 'cross' || (await c.query('SELECT 1 FROM logistics.border_handover WHERE job_id = $1', [j.job_id])).rowCount) return null;   // รถสำรองที่รับช่วงต่อ: ส่งมอบที่ด่านไปแล้ว
  const h = (d && d.handover) || {}; const other = str(h.name); const mine = (j.driver_snapshot && j.driver_snapshot.name) || 'คนขับ'; const plate = (j.vehicle_snapshot && j.vehicle_snapshot.license_plate) || null; if (other.length < 2 || other.length > 120) throw httpErr(400, 'handover_name_required');
  const rig = (await c.query('SELECT seal_no FROM logistics.work_rig WHERE job_id = $1', [j.job_id])).rows[0]; const want = w.direction === 'import' ? w.seal_no : (rig && rig.seal_no) || w.seal_no; const seen = str(h.seal_no).slice(0, 60) || (w.direction === 'import' && d && d.rig && str(d.rig.seal_no).slice(0, 60)) || null;
  if (want && !seen) throw httpErr(400, 'seal_required'); if (want && norm(want) !== norm(seen)) throw httpErr(409, 'seal_mismatch', { expected: want, got: seen });
  const one = (v) => WP.readFiles(v ? [{ kind: 'signature', data: v }] : []); const from = one(h.sign_from); const to = one(h.sign_to); if (!from.length || !to.length) throw httpErr(400, 'both_signatures_required', { missing: [!from.length && 'from', !to.length && 'to'].filter(Boolean) });
  const imp = w.direction === 'import'; const plate2 = str(h.plate).slice(0, 40) || (w.foreign_leg && w.foreign_leg.plate) || null;
  const r = (await c.query('INSERT INTO logistics.border_handover (job_id, direction, seal_doc, seal_seen, from_name, from_plate, to_name, to_plate, note, handed_at, actor) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10, now()), $11) RETURNING handover_id', [j.job_id, w.direction, want || null, seen, imp ? other : mine, imp ? plate2 : plate, imp ? mine : other, imp ? plate : plate2, str(h.note).slice(0, 300) || null, at, actor])).rows[0];
  await WP.saveFiles(c, 'border_from', r.handover_id, from, actor); await WP.saveFiles(c, 'border_to', r.handover_id, to, actor); await log(c, 'handover', { jobId: j.job_id, borderId: w.border_id, detail: { from: imp ? other : mine, to: imp ? mine : other, seal: seen }, actor }); return r;
}

// ---------------------------------------------------------------- สิทธิ์ข้ามแดน
const PERMIT_OK = (kind, id, border, day) => `EXISTS (SELECT 1 FROM logistics.border_permit m WHERE m.status = 'verified' AND m.${kind} = ${id} AND m.border_id = ${border} AND m.valid_until >= ${day}::date AND (m.valid_from IS NULL OR m.valid_from <= ${day}::date))`;
/** งานที่รถไทยข้ามไปเอง: รถและคนขับต้องมีสิทธิ์ด่านนั้นถึงวันจบงาน */
async function assertPermitted(c, jobId, { vehicle, driver, plan }) {
  const w = await borderOf(c, jobId); if (!w || w.scope !== 'cross') return w; const day = FB.ymd(plan.end);
  const r = (await c.query(`SELECT ${PERMIT_OK('carrier_vehicle_id', '$1::uuid', '$3::uuid', '$4')} AS v, ${PERMIT_OK('driver_id', '$2::uuid', '$3::uuid', '$4')} AS d`, [vehicle.carrier_vehicle_id, driver ? driver.driver_id : null, w.border_id, day])).rows[0];
  const missing = [!r.v && 'vehicle', driver && !r.d && 'driver'].filter(Boolean); if (missing.length) throw httpErr(422, 'no_border_permit', { border: w.border_name, missing }); return w;
}
/** ส่งออก: แผนเวลาใหม่ยังถึงด่านทันไหม */
function assertCutoff(w, j, plan, loadMinutes) {
  if (!w || w.direction !== 'export') return; const at = new Date(plan.start.getTime() + (loadMinutes + (Number(j.duration_min) || 0)) * 60e3); if (at > new Date(w.cutoff_at)) throw httpErr(422, 'border_cutoff_missed', { border: w.border_name, arrive_at: at, cutoff_at: w.cutoff_at });
}

// ---------------------------------------------------------------- แสดงผล
/** Map(job_id → ข้อมูลข้ามแดนเต็ม) */
async function view(c, ids) {
  if (!ids.length) return new Map(); const rows = (await c.query(`SELECT b.*, p.name AS border_name, p.foreign_name, p.code, p.hours_note, h.handover_id, h.seal_seen, h.from_name, h.from_plate, h.to_name, h.to_plate, h.handed_at FROM logistics.work_border b JOIN logistics.border_point p ON p.border_id = b.border_id LEFT JOIN logistics.border_handover h ON h.job_id = b.job_id WHERE b.job_id = ANY($1::uuid[])`, [ids])).rows;
  return new Map(rows.map((r) => [r.job_id, { border_id: r.border_id, code: r.code, name: r.border_name, foreign_name: r.foreign_name, hours_note: r.hours_note, direction: r.direction, direction_th: DIR_TH[r.direction], scope: r.scope, doc_ref: r.doc_ref, seal_no: r.seal_no, cutoff_at: r.cutoff_at, release_status: r.release_status, expected_at: r.expected_at, hold_reason: r.hold_reason, released_at: r.released_at, released_by_name: r.released_by_name, release_ref: r.release_ref, foreign_leg: r.foreign_leg,
    handover: r.handover_id ? { handover_id: r.handover_id, seal_seen: r.seal_seen, from_name: r.from_name, from_plate: r.from_plate, to_name: r.to_name, to_plate: r.to_plate, at: r.handed_at } : null }]));
}
/** ก่อนรับงาน: ด่าน สถานะ และเวลา — ไม่เห็นเลขเอกสาร ซีล หรือคู่ส่งมอบ */
const board = (v) => (v ? { code: v.code, name: v.name, direction: v.direction, direction_th: v.direction_th, scope: v.scope, cutoff_at: v.cutoff_at, release_status: v.release_status, expected_at: v.expected_at, hours_note: v.hours_note } : null);

module.exports = { DIR_TH, settings, points, read, assertPlan, save, borderOf, release, update, beforePickup, handover, assertPermitted, assertCutoff, PERMIT_OK, view, board, log };
