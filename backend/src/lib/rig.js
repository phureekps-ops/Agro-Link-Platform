/**
 * รถหัวลาก หางรถ และตู้สินค้า (ระบบขนส่งรวม ช่วง 7 — db/grant_logistics_heavy_lg7.sql)
 *   read()       เงื่อนไขชุดรถตอนเรียกรถ: ใครจัดหาอะไร รอลงของหรือปลดหัวฝากลาน คืนตู้ที่ไหนเมื่อไร ใครรับผิดชอบ
 *   setRig()     ใส่หาง/ตู้ให้งาน — จองเวลาพร้อมหัวลากและคนขับ (ชิ้นใดชน = ไม่จองสักชิ้น) · ชิ้นที่ยังค้างกับลาน/มีภาระคืน ใช้กับงานอื่นไม่ได้
 *   hook()       คนขับรับชุดรถ: เทียบเลขหัว/หาง/ตู้ ซีล อุณหภูมิ → ผู้ขนส่งเป็นผู้ครอบครอง เปิดภาระคืน
 *   drop()       คนขับขอฝากที่ลาน → confirm() ผู้ดูแลลานยืนยัน (ตู้เย็นมีของต้องมีไฟพร้อม) → งานจบ หัวลากและคนขับว่าง หางกับตู้ยังไม่ว่าง
 *   emptied()    ตู้ว่างแล้ว → ภาระคืนเปลี่ยนเป็น "รอคืน" · release()  ลานปล่อยให้รถที่มารับ · closeReturn()  ปิดภาระด้วยใบรับคืน/หลักฐานโอน
 *   scan()       เตือนก่อนครบกำหนดคืนและกรอบจอดขาย ตามกำหนดที่มาถึงก่อน
 */
const FB = require('./fleetBooking');
const RD = require('./roadDistance');
const WP = require('./workProof');
const NT = require('./workNotify');

const { httpErr } = FB;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v) => String(v ?? '').trim();
const n = (v) => (v === null || v === undefined ? null : Number(v));
const bad = (field) => { throw httpErr(400, 'invalid_input', { field }); };
const SIZES = ['20', '40', '40hc', '45']; const RANK = { 20: 1, 40: 2, '40hc': 3, 45: 4 };
const TRAILER = { skeleton: 'หางก้างปลา (รับตู้)', flatbed: 'หางพื้นเรียบ', lowbed: 'หางต่ำ', curtain: 'หางม่าน', box: 'หางตู้ทึบ', reefer: 'หางตู้เย็น', cage: 'หางคอก', tank: 'หางถัง' };
const CONTAINER = { dry: 'ตู้แห้ง', reefer: 'ตู้เย็น', open_top: 'ตู้เปิดบน', flat_rack: 'ตู้แฟลตแรค', tank: 'ตู้ถัง' };
const NEED_TH = { full: 'ผู้ขนส่งจัดครบชุด (หัวลาก หาง ตู้)', tractor_trailer: 'ผู้ขนส่งจัดหัวลากและหาง', tractor: 'ผู้ขนส่งจัดหัวลากอย่างเดียว' };
const th = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const norm = (v) => str(v).toUpperCase().replace(/[^0-9A-Zก-๙]/g, '');
const plateCore = (v) => norm(v).replace(/^(.*[0-9])[ก-๙]+$/, '$1');
const KEY = `logistics.equipment_key(e.kind, e.registry_no, e.plate_province, e.equipment_id)`;
const log = (c, id, action, { jobId = null, detail = {}, actor }) => c.query('INSERT INTO logistics.equipment_log (equipment_id, action, job_id, detail, actor) VALUES ($1, $2, $3, $4, $5)', [id, action, jobId, JSON.stringify(detail), actor]);

/** เลขตู้ ISO 6346: 4 ตัวอักษร + 6 ตัวเลข + เลขตรวจสอบ */
function containerCheck(no) {
  const s = norm(no); if (!/^[A-Z]{3}[UJZ]\d{7}$/.test(s)) return false;
  const val = (ch) => { if (/\d/.test(ch)) return Number(ch); let v = 10; for (let k = 65; k < ch.charCodeAt(0); k += 1) { v += 1; if (v % 11 === 0) v += 1; } return v; };
  return ([...s.slice(0, 10)].reduce((a, ch, i) => a + val(ch) * 2 ** i, 0) % 11) % 10 === Number(s[10]);
}

// ---------------------------------------------------------------- ทะเบียนหางและตู้
function readEquipment(b) {
  const x = b || {}; const kind = str(x.kind); if (!['trailer', 'container'].includes(kind)) bad('kind'); let no = str(x.registry_no);
  if (kind === 'container') { no = norm(no); if (!containerCheck(no)) throw httpErr(400, 'invalid_container_no'); } else if (norm(no).length < 2 || no.length > 30) bad('registry_no');
  const prov = kind === 'trailer' ? str(x.plate_province) : ''; if (kind === 'trailer' && (prov.length < 2 || prov.length > 100)) bad('plate_province');
  const types = kind === 'trailer' ? TRAILER : CONTAINER; if (!Object.hasOwn(types, str(x.type))) bad('type'); const size = str(x.size) || null; if (size && !SIZES.includes(size)) bad('size'); if (kind === 'container' && !size) bad('size');
  const num = (k, max, zero = false) => { if (x[k] === undefined || x[k] === null || x[k] === '') return null; const v = Number(x[k]); if (!((zero ? v >= 0 : v > 0) && v <= max)) bad(k); return v; };
  const coupling = str(x.coupling) || null; if (coupling && !['2', '3.5'].includes(coupling)) bad('coupling'); const exp = str(x.expires_on) || null; if (exp && !/^\d{4}-\d{2}-\d{2}$/.test(exp)) bad('expires_on');
  const owner = str(x.owner_name); if (owner.length > 150) bad('owner_name'); const note = str(x.note); if (note.length > 500) bad('note');
  return { kind, registry_no: no, plate_province: prov || null, owner_name: owner || null, type: str(x.type), size, coupling: kind === 'trailer' ? coupling : null, max_load_tons: num('max_load_tons', 100), tare_tons: num('tare_tons', 60, true), is_reefer: x.type === 'reefer', expires_on: exp, note: note || null };
}
async function register(c, org, b, actor) {
  const v = readEquipment(b); const cols = Object.keys(v);
  try {
    const e = (await c.query(`INSERT INTO logistics.equipment (org_id, created_by, ${cols.join(', ')}) VALUES ($1, $2, ${cols.map((_, i) => `$${i + 3}`).join(', ')}) RETURNING *`, [org, actor, ...cols.map((k) => v[k])])).rows[0];
    await log(c, e.equipment_id, 'registered', { actor }); return e;
  } catch (err) { if (err.code === '23505') throw httpErr(409, 'equipment_exists', { registry_no: v.registry_no }); throw err; }
}
/** ทะเบียนขององค์กร + อยู่กับใคร ภาระคืน และงานถัดไป */
async function listEquipment(c, org, { id = null } = {}) {
  return (await c.query(
    `SELECT e.equipment_id, e.kind, e.registry_no, e.plate_province, e.owner_name, e.type, e.size, e.coupling, e.max_load_tons::float8 AS max_load_tons, e.tare_tons::float8 AS tare_tons, e.is_reefer, to_char(e.expires_on, 'YYYY-MM-DD') AS expires_on, e.note, e.status, (e.expires_on < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS expired, (e.org_id = $1) AS own,
            CASE WHEN u.custody_id IS NOT NULL THEN jsonb_build_object('holder_kind', u.holder_kind, 'holder_name', o.org_name, 'hub_name', h.name, 'slot', s.code, 'plate', u.plate, 'loaded', u.loaded, 'since', u.start_at, 'sell_by_at', u.sell_by_at, 'job_no', uj.job_no) END AS custody,
            CASE WHEN t.task_id IS NOT NULL THEN jsonb_build_object('task_id', t.task_id, 'task_no', t.task_no, 'state', t.state, 'due_at', t.due_at, 'depot', t.depot->>'name') END AS return_task,
            (SELECT jsonb_build_object('label', b.label, 'start_at', lower(b.period), 'end_at', upper(b.period)) FROM logistics.resource_booking b WHERE b.resource_key = ${KEY} AND b.status = 'active' AND upper(b.period) > now() ORDER BY lower(b.period) LIMIT 1) AS booking
       FROM logistics.equipment e LEFT JOIN logistics.custody u ON u.resource_key = ${KEY} AND u.end_at IS NULL LEFT JOIN identity.organization o ON o.org_id = u.holder_org_id LEFT JOIN logistics.hub h ON h.hub_id = u.hub_id LEFT JOIN logistics.yard_slot s ON s.slot_id = u.slot_id
       LEFT JOIN procurement.transport_job uj ON uj.job_id = u.job_id LEFT JOIN logistics.return_task t ON t.resource_key = ${KEY} AND t.closed_at IS NULL
      WHERE ($1::uuid IS NULL OR e.org_id = $1) AND ($2::uuid IS NULL OR e.equipment_id = $2) ORDER BY e.status, e.kind DESC, e.registry_no LIMIT 500`, [org, id],
  )).rows.map((e) => ({ ...e, type_th: (e.kind === 'trailer' ? TRAILER : CONTAINER)[e.type], state: e.status !== 'active' ? 'inactive' : e.custody ? (e.custody.holder_kind === 'yard' ? 'parked' : 'hooked') : e.return_task ? 'returning' : e.booking ? 'booked' : 'free' }));
}
const lockEquipment = async (c, id) => (UUID_RE.test(str(id)) ? (await c.query(`SELECT e.*, ${KEY} AS key FROM logistics.equipment e WHERE e.equipment_id = $1 FOR UPDATE`, [id])).rows[0] : null) || (() => { throw httpErr(404, 'equipment_not_found'); })();

// ---------------------------------------------------------------- เงื่อนไขตอนเรียกรถ
const yardFor = async (c, id, org) => { const h = await require('./multiStop').hubFor(c, id, org); if (!h.is_yard) throw httpErr(409, 'not_a_yard', { hub: h.name }); return h; }; // eslint-disable-line global-require
async function readDepot(c, d, org) {
  if (d && d.hub_id) { const h = await require('./multiStop').hubFor(c, d.hub_id, org); return { ...require('./multiStop').hubPlace(h) }; } // eslint-disable-line global-require
  const x = d || {}; const p = RD.cleanPoint(x); if (!p) bad('rig.return.depot.lat'); const t = (k, lo, hi) => { const v = str(x[k]); if (v.length < lo || v.length > hi) bad(`rig.return.depot.${k}`); return v; };
  const phone = str(x.contact_phone).replace(/[\s-]/g, ''); if (!/^\+?[0-9]{9,12}$/.test(phone)) bad('rig.return.depot.contact_phone');
  return { name: t('name', 2, 150), address: t('address', 2, 500), province: t('province', 2, 100), lat: p.lat, lng: p.lng, contact_name: t('contact_name', 2, 120), contact_phone: phone };
}
/** b = body.rig · me = ผู้เรียกรถ → แถวของ work_rig (ยังไม่มี job_id) */
async function read(c, b, me, { pickupAt }) {
  if (!b || typeof b !== 'object') return null; const org = me.type === 'organization' ? me.id : null; const need = str(b.need); if (!Object.hasOwn(NEED_TH, need)) bad('rig.need'); const mode = str(b.mode) || 'live'; if (!['live', 'drop'].includes(mode)) bad('rig.mode');
  const uses = b.uses_container !== false; const size = str(b.container_size) || null; if (uses && !SIZES.includes(size)) bad('rig.container_size'); if (!uses && need === 'full') bad('rig.uses_container');
  const r = { need, mode, uses_container: uses, container_size: uses ? size : null, reefer: b.reefer === true, no_open: b.no_open === true, trailer_id: null, container_id: null, drop_hub_id: null, sell_hours: null, return_required: false, return_by: null, return_depot: null, return_due_at: null, late_fee_per_day: null, return_docs: null };
  if (mode === 'drop') { r.drop_hub_id = (await yardFor(c, b.drop_hub_id, org)).hub_id; const s = b.sell_hours === undefined || b.sell_hours === null || b.sell_hours === '' ? (await c.query('SELECT sell_window_hours AS h FROM logistics.transport_settings')).rows[0].h : Number(b.sell_hours); if (!(Number.isInteger(s) && s >= 1 && s <= 720)) bad('rig.sell_hours'); r.sell_hours = s; }
  if (uses && b.return) {
    const x = b.return; if (!['carrier', 'requester'].includes(str(x.by))) bad('rig.return.by'); const due = new Date(x.due_at); if (Number.isNaN(due.getTime()) || due <= pickupAt) bad('rig.return.due_at');
    const fee = x.late_fee_per_day === undefined || x.late_fee_per_day === null || x.late_fee_per_day === '' ? null : Number(x.late_fee_per_day); if (fee !== null && !(fee >= 0 && fee <= 1e7)) bad('rig.return.late_fee_per_day'); const docs = str(x.docs); if (docs.length > 500) bad('rig.return.docs');
    Object.assign(r, { return_required: true, return_by: str(x.by), return_depot: await readDepot(c, x.depot, org), return_due_at: due, late_fee_per_day: fee, return_docs: docs || null });
  } else if (uses && need !== 'full' && b.no_return !== true) throw httpErr(400, 'return_terms_required');   // ตู้ของผู้อื่นต้องบอกก่อนว่าคืนที่ไหน เมื่อไร ใครคืน
  return r;
}
async function save(c, jobId, r, b, me, actor) {
  const cols = Object.keys(r); await c.query(`INSERT INTO logistics.work_rig (job_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')})`, [jobId, ...cols.map((k) => (k === 'return_depot' && r[k] ? JSON.stringify(r[k]) : r[k]))]);
  if (b && (b.trailer_id || b.container_id || b.container_no)) await setRig(c, (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1', [jobId])).rows[0], b, { role: 'requester', org: me.type === 'organization' ? me.id : null, actor });
}
const rigOf = async (c, jobId, lock = false) => (await c.query(`SELECT * FROM logistics.work_rig WHERE job_id = $1${lock ? ' FOR UPDATE' : ''}`, [jobId])).rows[0] || null;
const equipmentOf = async (c, r) => { const rows = r && (r.trailer_id || r.container_id) ? (await c.query(`SELECT e.*, ${KEY} AS key FROM logistics.equipment e WHERE e.equipment_id = ANY($1::uuid[])`, [[r.trailer_id, r.container_id].filter(Boolean)])).rows : []; return { trailer: rows.find((e) => e.equipment_id === (r && r.trailer_id)) || null, container: rows.find((e) => e.equipment_id === (r && r.container_id)) || null }; };

// ---------------------------------------------------------------- ใส่หาง/ตู้ให้งาน
const supplies = (need, kind) => (kind === 'trailer' ? (need === 'tractor' ? 'requester' : 'carrier') : need === 'full' ? 'carrier' : 'requester');
/** ใช้ชิ้นนี้กับงาน j ได้ไหม: ยังไม่ค้างกับลาน/ผู้อื่น · ไม่มีภาระคืนจากงานอื่น · ว่างในปฏิทิน */
async function assertFree(c, j, e) {
  if (e.status !== 'active') throw httpErr(409, 'equipment_inactive', { registry_no: e.registry_no });
  const t = (await c.query('SELECT task_no, job_id, return_job_id, state, responsible_org_id, responsible_farmer_id FROM logistics.return_task WHERE resource_key = $1 AND closed_at IS NULL', [e.key])).rows[0];
  // ใช้ต่อได้: งานเดิม · งานคืน · เที่ยวต่อของผู้รับผิดชอบคนเดิมขณะยังมีสินค้า (ภาระคืนตามไปด้วย)
  const mine = t && (t.return_job_id === j.job_id || t.job_id === j.job_id || (t.state === 'in_use' && (t.responsible_org_id ? t.responsible_org_id === j.requester_org_id : t.responsible_farmer_id === j.requester_farmer_id)));
  if (t && !mine) throw httpErr(409, 'return_pending', { registry_no: e.registry_no, task_no: t.task_no });
  const u = (await c.query('SELECT u.holder_kind, u.job_id, o.org_name, h.name AS hub FROM logistics.custody u JOIN identity.organization o ON o.org_id = u.holder_org_id LEFT JOIN logistics.hub h ON h.hub_id = u.hub_id WHERE u.resource_key = $1 AND u.end_at IS NULL', [e.key])).rows[0];
  if (u && !mine && u.job_id !== j.job_id) throw httpErr(409, 'equipment_in_custody', { registry_no: e.registry_no, holder: u.hub || u.org_name });
  if (!j.plan_start_at || !j.plan_end_at) return;
  const b = (await c.query(`SELECT b.org_id, b.label, lower(b.period) AS start_at, upper(b.period) AS end_at FROM logistics.resource_booking b WHERE b.resource_key = $1 AND b.status <> 'cancelled' AND b.trip_key <> 'transport_job:' || $2::text AND b.period && tstzrange($3::timestamptz, $4::timestamptz) ORDER BY 3 LIMIT 5`, [e.key, j.job_id, j.plan_start_at, j.plan_end_at])).rows;
  if (b.length) throw httpErr(409, 'time_conflict', { resource: e.kind, registry_no: e.registry_no, conflicts: b.map((x) => ({ resource: e.kind, start_at: x.start_at, end_at: x.end_at, own: x.org_id === j.carrier_org_id, ...(x.org_id === j.carrier_org_id ? { label: x.label } : {}) })) });
}
/** หัวลาก + หาง + ตู้ เข้ากันได้ไหม → [{ code, detail }] */
function misfit(j, r, { tractor, trailer, container }) {
  const out = []; const cargo = Number(j.weight_tons);
  if (tractor && trailer && tractor.coupling && trailer.coupling && tractor.coupling !== trailer.coupling) out.push({ code: 'coupling', detail: `สลักพ่วงไม่ตรง: หัวลาก ${tractor.coupling} นิ้ว หาง ${trailer.coupling} นิ้ว` });
  if (container && trailer) {
    if (!['skeleton', 'flatbed', 'lowbed'].includes(trailer.type)) out.push({ code: 'trailer_type', detail: `${TRAILER[trailer.type]} วางตู้ไม่ได้` });
    if (trailer.size && RANK[container.size] > RANK[trailer.size]) out.push({ code: 'size', detail: `ตู้ ${container.size} ฟุต ใหญ่กว่าที่หางรับได้ (${trailer.size})` });
  }
  if (container && r.container_size && container.size !== r.container_size) out.push({ code: 'container_size', detail: `งานต้องการตู้ ${r.container_size} แต่ตู้นี้ขนาด ${container.size}` });
  if (r.reefer && container && !container.is_reefer) out.push({ code: 'reefer', detail: 'งานต้องการตู้เย็น' }); if (r.reefer && !r.uses_container && trailer && !trailer.is_reefer) out.push({ code: 'reefer', detail: 'งานต้องการหางตู้เย็น' });
  if (container && container.max_load_tons && cargo > Number(container.max_load_tons)) out.push({ code: 'container_load', detail: `สินค้า ${cargo} ตัน เกินที่ตู้รับได้ ${Number(container.max_load_tons)} ตัน` });
  const onTrailer = cargo + (container ? Number(container.tare_tons || 0) : 0); if (trailer && trailer.max_load_tons && onTrailer > Number(trailer.max_load_tons)) out.push({ code: 'trailer_load', detail: `น้ำหนักบนหาง ${onTrailer} ตัน เกินที่หางรับได้ ${Number(trailer.max_load_tons)} ตัน` });
  const end = j.plan_end_at && FB.ymd(j.plan_end_at); for (const e of [trailer, container]) if (e && e.expires_on && end && FB.ymd(new Date(e.expires_on.getTime() - e.expires_on.getTimezoneOffset() * 60e3)) < end) out.push({ code: 'expired', detail: `เอกสาร/รอบตรวจของ ${e.registry_no} หมดอายุก่อนจบงาน` });
  return out;
}
const needFit = (list) => { if (list.length) throw httpErr(409, 'rig_incompatible', { problems: list }); };
/** who = { role: carrier|requester|platform, org, actor } · body: trailer_id, container_id | container_no (+ชนิด), seal_no+reason (แก้ซีลหลังตรวจแล้ว) */
async function setRig(c, j, b, who) {
  const r = await rigOf(c, j.job_id, true); if (!r) throw httpErr(409, 'not_a_rig_job'); const set = {}; const moving = ['picked_up', 'in_transit'].includes(j.status);
  if (!['open', 'assigned', 'picked_up', 'in_transit'].includes(j.status)) throw httpErr(409, 'job_not_active', { status: j.status });
  for (const kind of ['trailer', 'container']) {
    const id = b[`${kind}_id`]; const no = kind === 'container' ? str(b.container_no) : ''; if (id === undefined && !no) continue; // eslint-disable-line no-continue
    if (kind === 'container' && !r.uses_container) bad('rig.container_id'); if (who.role !== 'platform' && supplies(r.need, kind) !== who.role) throw httpErr(403, 'not_your_equipment', { kind, supplied_by: supplies(r.need, kind) }); if (r.hooked_at) throw httpErr(409, 'already_hooked');
    if (id === null || (id === '' && !no)) { set[`${kind}_id`] = null; continue; } // eslint-disable-line no-continue
    let e;
    if (id) { e = await lockEquipment(c, id); if (who.role !== 'platform' && e.org_id !== who.org) throw httpErr(404, 'equipment_not_found'); if (e.kind !== kind) bad(`rig.${kind}_id`); } else { // eslint-disable-line no-await-in-loop
      if (!who.org) throw httpErr(403, 'organization_required'); const old = (await c.query(`SELECT e.equipment_id FROM logistics.equipment e WHERE e.org_id = $1 AND ${KEY} = logistics.equipment_key('container', $2, NULL, e.equipment_id)`, [who.org, no])).rows[0]; // eslint-disable-line no-await-in-loop
      const id2 = old ? old.equipment_id : (await register(c, who.org, { kind: 'container', registry_no: no, size: r.container_size, type: r.reefer ? 'reefer' : 'dry', owner_name: b.container_owner, tare_tons: b.container_tare }, who.actor)).equipment_id; e = await lockEquipment(c, id2); // eslint-disable-line no-await-in-loop
    }
    await assertFree(c, j, e); set[`${kind}_id`] = e.equipment_id; // eslint-disable-line no-await-in-loop
  }
  if (b.seal_no !== undefined && moving) { const why = str(b.reason); if (who.role === 'carrier') throw httpErr(403, 'requester_only'); if (why.length < 3) throw httpErr(400, 'reason_required'); const s = str(b.seal_no).slice(0, 60); if (!s) bad('rig.seal_no'); set.seal_no = s; if (r.container_id) await log(c, r.container_id, 'seal_changed', { jobId: j.job_id, detail: { from: r.seal_no, to: s, reason: why }, actor: who.actor }); }
  const cols = Object.keys(set); if (!cols.length) return r;
  const next = { ...r, ...set }; const eq = await equipmentOf(c, next); const tractor = j.carrier_vehicle_id ? (await c.query('SELECT * FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [j.carrier_vehicle_id])).rows[0] : null; needFit(misfit(j, next, { tractor, ...eq }));
  await c.query(`UPDATE logistics.work_rig SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE job_id = $1`, [j.job_id, ...cols.map((k) => set[k])]);
  for (const k of cols.filter((x) => x.endsWith('_id') && set[x] && set[x] !== r[x])) await log(c, set[k], 'planned', { jobId: j.job_id, detail: { job_no: j.job_no }, actor: who.actor }); // eslint-disable-line no-await-in-loop
  return next;
}
/** ก่อนจัดรถ (ในธุรกรรมเดียวกัน): งานหัวลากต้องใช้หัวลาก งานทั่วไปใช้หัวลากเปล่าไม่ได้ · ชิ้นที่ใส่ไว้แล้วต้องว่างตามเวลาใหม่ → คืนฟังก์ชันใส่หาง/ตู้หลังบันทึกเวลา */
async function beforeAssign(c, j, vehicle, plan, body, who) {
  const r = await rigOf(c, j.job_id, true); const tractor = vehicle.body_type === 'tractor'; if (!r) { if (tractor) throw httpErr(409, 'tractor_needs_trailer'); return async () => {}; } if (!tractor) throw httpErr(409, 'tractor_required');
  // ส่งมอบเที่ยวก่อนไม่เสร็จ (ลานยังไม่รับฝาก) แม้เลยเวลาตามแผน = หัวลากยังไม่ว่าง
  const busy = (await c.query(`SELECT k.job_no FROM procurement.transport_job k JOIN logistics.work_rig w ON w.job_id = k.job_id JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = k.carrier_vehicle_id
     WHERE logistics.vehicle_key(v.license_plate, v.plate_province, v.carrier_vehicle_id) = logistics.vehicle_key($1, $2, $3) AND k.job_id <> $4 AND k.status IN ('picked_up', 'in_transit') AND k.plan_end_at < now() LIMIT 1`, [vehicle.license_plate, vehicle.plate_province, vehicle.carrier_vehicle_id, j.job_id])).rows[0]; if (busy) throw httpErr(409, 'tractor_not_released', { job_no: busy.job_no });
  const k = { ...j, plan_start_at: plan.start, plan_end_at: plan.end, carrier_vehicle_id: vehicle.carrier_vehicle_id, carrier_org_id: who.org }; const given = (body && body.rig) || {}; const old = await equipmentOf(c, r); const drop = {};
  if (!r.hooked_at) for (const kind of ['trailer', 'container']) {   // ชิ้นที่จะเปลี่ยน หรือเป็นของผู้ขนส่งรายเดิม: ถอดก่อน
    const e = old[kind]; if (e && (given[`${kind}_id`] !== undefined || (kind === 'container' && given.container_no) || (supplies(r.need, kind) === 'carrier' && e.org_id !== who.org))) drop[`${kind}_id`] = null;
  }
  if (Object.keys(drop).length) await c.query(`UPDATE logistics.work_rig SET ${Object.keys(drop).map((x) => `${x} = NULL`).join(', ')}, updated_at = now() WHERE job_id = $1`, [j.job_id]);
  const kept = { ...r, ...drop }; const eq = await equipmentOf(c, kept); for (const e of [eq.trailer, eq.container]) if (e) await assertFree(c, k, e); // eslint-disable-line no-await-in-loop
  needFit(misfit(k, kept, { tractor: vehicle, ...eq }));
  return async () => { if (Object.keys(given).length) await setRig(c, k, given, who); if (r.hooked_at) await c.query(`UPDATE logistics.custody SET plate = $2 WHERE job_id = $1 AND end_at IS NULL AND holder_kind = 'carrier'`, [j.job_id, vehicle.license_plate]); };
}

// ---------------------------------------------------------------- รับชุดรถ
/** เทียบเลขที่คนขับสแกน/กรอกกับใบงาน — ไม่ตรง = หยุด (ผู้เรียกเปิดเหตุให้) */
function compare(j, r, eq, s, { strict }) {
  const plate = j.vehicle_snapshot && j.vehicle_snapshot.license_plate; const pairs = [['tractor', plate, plateCore], ['trailer', eq.trailer && eq.trailer.registry_no, plateCore], ['container', eq.container && eq.container.registry_no, norm]];
  for (const [k, want, f] of pairs) {
    const got = str(s[k]); if (!want) continue; // eslint-disable-line no-continue
    if (!got) { if (strict && k !== 'tractor') throw httpErr(400, 'scan_required', { item: k }); continue; } // eslint-disable-line no-continue
    if (f(got) !== f(want)) throw httpErr(409, 'equipment_mismatch', { item: k, expected: want, got: got.slice(0, 40) });
  }
}
const tempOf = (v, need) => { if (v === undefined || v === null || v === '') { if (need) throw httpErr(400, 'temp_required'); return null; } const x = Number(v); if (!Number.isFinite(x) || x < -40 || x > 60) bad('rig.temp_c'); return Math.round(x * 10) / 10; };
async function hold(c, e, x) {
  await c.query('UPDATE logistics.custody SET end_at = GREATEST(start_at, $2::timestamptz), end_reason = $3 WHERE resource_key = $1 AND end_at IS NULL', [e.key, x.at, x.reason]);
  await c.query(`INSERT INTO logistics.custody (equipment_id, resource_key, kind, holder_kind, holder_org_id, job_id, hub_id, slot_id, plate, loaded, start_at, transfer_id, sell_by_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, GREATEST($11::timestamptz, COALESCE((SELECT max(end_at) FROM logistics.custody WHERE resource_key = $2), $11::timestamptz)), $12, $13)`,
    [e.equipment_id, e.key, e.kind, x.holderKind, x.org, x.jobId, x.hubId || null, x.slotId || null, x.plate || null, x.loaded, x.at, x.transferId || null, x.sellBy || null]);
}
const freeSlot = (c, jobId) => c.query('SELECT logistics.book_slot($1, NULL, NULL, NULL)', [jobId]);
async function openTask(c, e, j, t) {
  const old = (await c.query('SELECT task_id, job_id, state FROM logistics.return_task WHERE resource_key = $1 AND closed_at IS NULL', [e.key])).rows[0];
  // เปลี่ยนผู้ขนส่งกลางทาง (รถสำรอง): ภาระของผู้ขนส่งย้ายไปรายที่รับช่วงต่อ
  if (old) { if (old.job_id === j.job_id && old.state === 'in_use' && t.org) await c.query('UPDATE logistics.return_task SET responsible_org_id = $2, responsible_farmer_id = NULL, updated_at = now() WHERE task_id = $1 AND responsible_org_id IS DISTINCT FROM $2', [old.task_id, t.org]); return; }
  await c.query('INSERT INTO logistics.return_task (equipment_id, resource_key, job_id, responsible_org_id, responsible_farmer_id, depot, due_at, late_fee_per_day, docs, state) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [e.equipment_id, e.key, j.job_id, t.org || null, t.org ? null : t.farmer, t.depot ? JSON.stringify(t.depot) : null, t.due || null, t.fee ?? null, t.docs || null, t.state || 'in_use']);
}
/** เรียกก่อนเปลี่ยนงานเป็น "รับสินค้าแล้ว" · d.rig = { tractor, trailer, container, seal_no, temp_c } */
async function hook(c, j, d, { actor, at, strict }) {
  const r = await rigOf(c, j.job_id, true); if (!r) return null; const eq = await equipmentOf(c, r); const missing = [!eq.trailer && 'trailer', r.uses_container && !eq.container && 'container'].filter(Boolean); if (missing.length) throw httpErr(409, 'rig_not_ready', { missing });
  const s = (d && d.rig) || {}; const when = at || new Date(); compare(j, r, eq, s, { strict }); const back = (await c.query('SELECT 1 FROM logistics.return_task WHERE return_job_id = $1 LIMIT 1', [j.job_id])).rowCount > 0; const seal = str(s.seal_no).slice(0, 60) || null;
  if (eq.container && !back) { if (!seal) throw httpErr(400, 'seal_required'); if (r.seal_no && norm(r.seal_no) !== norm(seal)) throw httpErr(409, 'seal_mismatch', { expected: r.seal_no, got: seal }); }
  const temp = tempOf(s.temp_c, r.reefer && !back);
  // ชิ้นที่ฝากอยู่ลาน: ผู้ดูแลลานต้องตรวจปล่อยให้งานนี้ก่อน
  const items = [eq.trailer, eq.container].filter(Boolean); const parked = (await c.query(`SELECT u.*, h.name AS hub FROM logistics.custody u JOIN logistics.hub h ON h.hub_id = u.hub_id WHERE u.resource_key = ANY($1::text[]) AND u.end_at IS NULL AND u.holder_kind = 'yard'`, [items.map((e) => e.key)])).rows; let tr = null;
  if (parked.length) {
    tr = (await c.query(`SELECT * FROM logistics.custody_transfer WHERE job_id = $1 AND kind = 'release' AND status = 'pending' AND keeper_at IS NOT NULL FOR UPDATE`, [j.job_id])).rows[0]; if (!tr) throw httpErr(409, 'release_required', { hub: parked[0].hub });
    await c.query(`UPDATE logistics.custody_transfer SET status = 'confirmed', driver_by = $2, driver_at = $3, scanned = $4, seal_no = COALESCE($5, seal_no), temp_c = COALESCE($6, temp_c), updated_at = now() WHERE transfer_id = $1`, [tr.transfer_id, actor, when, JSON.stringify(s), seal, temp]);
  }
  for (const e of items) {
    // eslint-disable-next-line no-await-in-loop
    await hold(c, e, { holderKind: 'carrier', org: j.carrier_org_id, jobId: j.job_id, plate: j.vehicle_snapshot && j.vehicle_snapshot.license_plate, loaded: !back, at: when, reason: parked.length ? 'released' : 'hooked', transferId: tr && tr.transfer_id });
    await log(c, e.equipment_id, 'hooked', { jobId: j.job_id, detail: { plate: j.vehicle_snapshot && j.vehicle_snapshot.license_plate, seal_no: seal, temp_c: temp }, actor }); // eslint-disable-line no-await-in-loop
  }
  for (const p of parked) if (p.slot_id && !(await c.query('SELECT 1 FROM logistics.custody WHERE slot_id = $1 AND end_at IS NULL', [p.slot_id])).rowCount) await freeSlot(c, p.job_id); // eslint-disable-line no-await-in-loop
  // เจ้าของมารับของตนจากลานเอง และไม่มีจุดคืนที่ตกลงไว้: ใบปล่อย (ยืนยันสองฝ่าย) ปิดภาระได้เลย
  if (tr) for (const e of items) if (e.org_id === j.carrier_org_id) {
    const t = (await c.query(`UPDATE logistics.return_task SET state = 'returned', receipt_no = $2, proof_transfer_id = $3, closed_note = 'เจ้าของรับคืนจากลาน', closed_at = now(), closed_by = $4, updated_at = now() WHERE resource_key = $1 AND closed_at IS NULL AND state <> 'in_use' AND responsible_org_id = $5 AND depot IS NULL RETURNING task_no`, [e.key, tr.transfer_no, tr.transfer_id, actor, j.carrier_org_id])).rows[0]; // eslint-disable-line no-await-in-loop
    if (t) await log(c, e.equipment_id, 'returned', { jobId: j.job_id, detail: { receipt_no: tr.transfer_no, task_no: t.task_no }, actor }); // eslint-disable-line no-await-in-loop
  }
  const req = { org: j.requester_org_id, farmer: j.requester_farmer_id };
  if (eq.container && r.return_required) await openTask(c, eq.container, j, { ...(r.return_by === 'carrier' ? { org: j.carrier_org_id } : req), depot: r.return_depot, due: r.return_due_at, fee: r.late_fee_per_day, docs: r.return_docs });
  if (eq.trailer && !back && eq.trailer.org_id !== j.carrier_org_id) await openTask(c, eq.trailer, j, r.need === 'tractor' ? req : { org: j.carrier_org_id });
  await c.query('UPDATE logistics.work_rig SET hooked_at = $2, seal_no = COALESCE($3, seal_no), updated_at = now() WHERE job_id = $1', [j.job_id, when, seal]);
  return { seal, temp, release: tr && tr.transfer_no };
}
/** งานจบแบบรอลงของ: ตู้ว่างแล้ว ภาระคืนเริ่ม "รอคืน" — ผู้ขนส่งยังครอบครองตู้จนกว่าปิดภาระ */
async function afterDelivered(c, j) {
  const r = await rigOf(c, j.job_id); if (!r || r.dropped_at) return; const eq = await equipmentOf(c, r);
  for (const e of [eq.trailer, eq.container].filter(Boolean)) {
    const open = (await c.query(`UPDATE logistics.return_task SET state = CASE WHEN state = 'in_use' THEN 'ready' ELSE state END, updated_at = now() WHERE resource_key = $1 AND closed_at IS NULL RETURNING task_id`, [e.key])).rowCount; // eslint-disable-line no-await-in-loop
    // หางของผู้ขนส่งเองที่ไม่มีภาระคืน = ว่างทันที
    await c.query(open ? 'UPDATE logistics.custody SET loaded = false WHERE resource_key = $1 AND end_at IS NULL' : `UPDATE logistics.custody SET end_at = GREATEST(now(), start_at), end_reason = 'job_done', loaded = false WHERE resource_key = $1 AND end_at IS NULL`, [e.key]); // eslint-disable-line no-await-in-loop
  }
}

// ---------------------------------------------------------------- ฝากที่ลาน (ปลดหัว)
const slotOf = async (c, hubId, { id, code }) => { if (!id && !str(code)) return null; const s = (await c.query('SELECT * FROM logistics.yard_slot WHERE hub_id = $1 AND (slot_id = $2 OR ($2::uuid IS NULL AND upper(code) = upper($3))) AND status = \'active\' FOR UPDATE', [hubId, UUID_RE.test(str(id)) ? id : null, str(code)])).rows[0]; if (!s) throw httpErr(404, 'slot_not_found', { slot: str(code) || id }); return s; };
/** d = { trailer, container, tractor?, slot?, seal_no, temp_c, condition, files } */
async function drop(c, j, d, { actor, at, eventId = null }) {
  const r = await rigOf(c, j.job_id, true); if (!r || r.mode !== 'drop') throw httpErr(409, 'not_a_drop_job'); if (j.status !== 'in_transit') throw httpErr(409, j.status === 'picked_up' ? 'depart_first' : 'job_not_active', { status: j.status });
  if (eventId) { const old = (await c.query('SELECT * FROM logistics.custody_transfer WHERE event_id = $1', [eventId])).rows[0]; if (old) return { ...old, duplicate: true }; }
  if ((await c.query(`SELECT 1 FROM logistics.custody_transfer WHERE job_id = $1 AND status = 'pending'`, [j.job_id])).rowCount) throw httpErr(409, 'transfer_pending');
  const left = (await c.query(`SELECT count(*)::int AS k FROM logistics.work_stop WHERE job_id = $1 AND status IN ('pending', 'arrived', 'failed') AND seq < (SELECT max(seq) FROM logistics.work_stop WHERE job_id = $1)`, [j.job_id])).rows[0].k; if (left) throw httpErr(409, 'stops_remaining', { left });
  const eq = await equipmentOf(c, r); compare(j, r, eq, d, { strict: true }); const seal = str(d.seal_no).slice(0, 60) || null; if (eq.container) { if (!seal) throw httpErr(400, 'seal_required'); if (r.seal_no && norm(seal) !== norm(r.seal_no)) throw httpErr(409, 'seal_mismatch', { expected: r.seal_no, got: seal }); }
  const temp = tempOf(d.temp_c, r.reefer); const files = WP.readFiles(d.files); if (!files.length) throw httpErr(400, 'photo_or_signature_required'); const slot = await slotOf(c, r.drop_hub_id, { code: d.slot });
  const t = (await c.query(
    `INSERT INTO logistics.custody_transfer (event_id, kind, job_id, hub_id, slot_id, trailer_id, container_id, carrier_org_id, tractor_plate, driver_name, scanned, seal_no, temp_c, condition, driver_by, driver_at) VALUES ($1, 'drop', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
    [eventId, j.job_id, r.drop_hub_id, slot && slot.slot_id, r.trailer_id, r.container_id, j.carrier_org_id, j.vehicle_snapshot && j.vehicle_snapshot.license_plate, j.driver_snapshot && j.driver_snapshot.name, JSON.stringify({ tractor: d.tractor, trailer: d.trailer, container: d.container, slot: d.slot }), seal, temp, str(d.condition).slice(0, 500) || null, actor, at || new Date()],
  )).rows[0];
  await WP.saveFiles(c, 'transfer', t.transfer_id, files, actor);
  const h = (await c.query('SELECT owner_org_id, name FROM logistics.hub WHERE hub_id = $1', [r.drop_hub_id])).rows[0]; await NT.add(c, { org: h.owner_org_id }, { kind: 'transport_job', id: j.job_id }, `🅿️ ${h.name}: รอยืนยันรับฝาก`, `${j.job_no} · ${[eq.trailer && `หาง ${eq.trailer.registry_no}`, eq.container && `ตู้ ${eq.container.registry_no}`].filter(Boolean).join(' · ')} — หัวลากยังรับผิดชอบจนกว่าลานยืนยัน`, null);
  return t;
}
const lockTransfer = async (c, id, org) => { const t = UUID_RE.test(str(id)) ? (await c.query('SELECT t.*, h.owner_org_id, h.name AS hub_name FROM logistics.custody_transfer t JOIN logistics.hub h ON h.hub_id = t.hub_id WHERE t.transfer_id = $1', [id])).rows[0] : null; if (!t || (org && t.owner_org_id !== org)) throw httpErr(404, 'transfer_not_found'); return t; };
/** ผู้ดูแลลานยืนยัน · finish(j) = ปิดงานส่ง (routes/transportJobs.js) */
async function confirm(c, t0, b, { actor, finish }) {
  const j = (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1 FOR UPDATE', [t0.job_id])).rows[0]; const t = (await c.query('SELECT * FROM logistics.custody_transfer WHERE transfer_id = $1 FOR UPDATE', [t0.transfer_id])).rows[0]; if (t.status !== 'pending' || t.kind !== 'drop') throw httpErr(409, 'transfer_closed', { status: t.status });
  const r = await rigOf(c, j.job_id, true); const eq = await equipmentOf(c, r); const slot = await slotOf(c, t.hub_id, { id: b.slot_id || t.slot_id || r.slot_id }); if (!slot && (await c.query(`SELECT 1 FROM logistics.yard_slot WHERE hub_id = $1 AND status = 'active' LIMIT 1`, [t.hub_id])).rowCount) throw httpErr(400, 'slot_required');
  // ตู้เย็นมีสินค้า: ไม่มีจุดจ่ายไฟที่ยืนยันพร้อม = ความรับผิดชอบอยู่กับรถเดิม
  const cold = r.reefer; if (cold && !(slot && slot.has_power && b.power_ok === true)) throw httpErr(409, 'power_not_ready', { slot: slot && slot.code });
  if (slot && slot.max_size && eq.container && RANK[eq.container.size] > RANK[slot.max_size]) throw httpErr(409, 'slot_too_small', { slot: slot.code });
  const now = new Date(); const until = b.until ? new Date(b.until) : new Date(Math.max(now.getTime() + (r.sell_hours || 48) * 3600e3, r.return_due_at ? new Date(r.return_due_at).getTime() : 0)); if (Number.isNaN(until.getTime()) || until <= now) bad('until');
  if (slot) {
    const busy = (await c.query('SELECT 1 FROM logistics.custody WHERE slot_id = $1 AND end_at IS NULL LIMIT 1', [slot.slot_id])).rowCount; if (busy) throw httpErr(409, 'slot_occupied', { slot: slot.code });
    await c.query('SELECT logistics.book_slot($1, $2, $3, $4)', [j.job_id, slot.slot_id, now, until]); if (cold) await c.query('UPDATE logistics.yard_slot SET power_ok_at = now(), updated_at = now() WHERE slot_id = $1', [slot.slot_id]);
  }
  await c.query(`UPDATE logistics.custody_transfer SET status = 'confirmed', keeper_by = $2, keeper_at = now(), keeper_note = $3, power_ok = $4, slot_id = $5, condition = COALESCE($6, condition), updated_at = now() WHERE transfer_id = $1`, [t.transfer_id, actor, str(b.note).slice(0, 500) || null, cold ? true : null, slot && slot.slot_id, str(b.condition).slice(0, 500) || null]);
  await WP.saveFiles(c, 'transfer', t.transfer_id, WP.readFiles(b.files), actor); const sellBy = new Date(now.getTime() + (r.sell_hours || 48) * 3600e3);
  for (const e of [eq.trailer, eq.container].filter(Boolean)) { await hold(c, e, { holderKind: 'yard', org: t0.owner_org_id, jobId: j.job_id, hubId: t.hub_id, slotId: slot && slot.slot_id, loaded: true, at: now, reason: 'dropped', transferId: t.transfer_id, sellBy: e.kind === 'container' || !eq.container ? sellBy : null }); await log(c, e.equipment_id, 'parked', { jobId: j.job_id, detail: { hub: t0.hub_name, slot: slot && slot.code, seal_no: t.seal_no, temp_c: n(t.temp_c) }, actor }); } // eslint-disable-line no-await-in-loop
  await c.query('UPDATE logistics.work_rig SET dropped_at = now(), slot_id = $2, updated_at = now() WHERE job_id = $1', [j.job_id, slot && slot.slot_id]);
  const req = { org: j.requester_org_id, farmer: j.requester_farmer_id }; if (eq.trailer) await openTask(c, eq.trailer, j, r.need === 'tractor' ? req : { org: eq.trailer.org_id }); if (eq.container && !r.return_required && r.need === 'full') await openTask(c, eq.container, j, { org: eq.container.org_id });
  await finish(j);
  const w = { kind: 'transport_job', id: j.job_id }; const what = `${t.transfer_no} · ${[eq.trailer && `หาง ${eq.trailer.registry_no}`, eq.container && `ตู้ ${eq.container.registry_no}`].filter(Boolean).join(' · ')}${slot ? ` · ช่อง ${slot.code}` : ''}`;
  await NT.add(c, { org: j.carrier_org_id }, w, `✅ ${j.job_no}: ลานรับฝากแล้ว`, `${what}\nหัวลากและคนขับว่างรับงานใหม่ได้`, '/logistics/dashboard.html?page=transport-jobs'); await NT.add(c, req, w, `🅿️ ${j.job_no}: ตู้ถึงลานแล้ว`, `${what} · ${t0.hub_name}`, '/transport-request.html');
  return { transfer_no: t.transfer_no, slot: slot && slot.code, until };
}
async function refuse(c, t0, reason, { actor, report }) {
  const why = str(reason); if (why.length < 3) throw httpErr(400, 'reason_required'); const r = await c.query(`UPDATE logistics.custody_transfer SET status = 'cancelled', closed_reason = $2, updated_at = now() WHERE transfer_id = $1 AND status = 'pending'`, [t0.transfer_id, why.slice(0, 500)]); if (!r.rowCount) throw httpErr(409, 'transfer_closed');
  await report(`${t0.hub_name} ไม่รับฝาก: ${why}`, actor); return { ok: true };
}
/** ลงสินค้าครบแล้ว ตู้ว่าง (ผู้ดูแลลานหรือผู้ครอบครอง) */
async function emptied(c, u, actor) {
  if (u.end_at) throw httpErr(409, 'custody_closed'); await c.query('UPDATE logistics.custody SET loaded = false, sell_by_at = NULL WHERE job_id = $1 AND hub_id IS NOT DISTINCT FROM $2 AND end_at IS NULL', [u.job_id, u.hub_id]);
  const keys = (await c.query('SELECT resource_key, equipment_id FROM logistics.custody WHERE job_id = $1 AND hub_id IS NOT DISTINCT FROM $2 AND end_at IS NULL', [u.job_id, u.hub_id])).rows;
  const tasks = (await c.query(`UPDATE logistics.return_task SET state = 'ready', updated_at = now() WHERE resource_key = ANY($1::text[]) AND closed_at IS NULL AND state = 'in_use' RETURNING *`, [keys.map((k) => k.resource_key)])).rows; for (const k of keys) await log(c, k.equipment_id, 'emptied', { jobId: u.job_id, actor }); // eslint-disable-line no-await-in-loop
  for (const t of tasks) await NT.add(c, { org: t.responsible_org_id, farmer: t.responsible_farmer_id }, { kind: 'transport_job', id: t.job_id }, `📦 ${t.task_no}: ว่างแล้ว รอคืน`, `${t.due_at ? `คืนภายใน ${th(t.due_at)}` : 'ยังไม่กำหนดเวลาคืน'}${t.depot ? ` ที่ ${t.depot.name}` : ''}`, '/transport-request.html'); // eslint-disable-line no-await-in-loop
  return { ok: true, ready: tasks.length };
}
/** ลานตรวจปล่อยให้งานที่มารับ — คนขับยืนยันตอนกด "รับสินค้าแล้ว" */
async function release(c, hub, jobId, b, { actor }) {
  const j = UUID_RE.test(str(jobId)) ? (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1 FOR UPDATE', [jobId])).rows[0] : null; const r = j && await rigOf(c, j.job_id); if (!r) throw httpErr(404, 'job_not_found'); if (j.status !== 'assigned' || !j.carrier_vehicle_id) throw httpErr(409, 'vehicle_not_assigned');
  const eq = await equipmentOf(c, r); const here = (await c.query(`SELECT * FROM logistics.custody WHERE hub_id = $1 AND end_at IS NULL AND resource_key = ANY($2::text[])`, [hub.hub_id, [eq.trailer, eq.container].filter(Boolean).map((e) => e.key)])).rows; if (!here.length) throw httpErr(409, 'nothing_parked');
  if ((await c.query(`SELECT 1 FROM logistics.custody_transfer WHERE job_id = $1 AND status = 'pending'`, [j.job_id])).rowCount) throw httpErr(409, 'transfer_pending');
  const t = (await c.query(`INSERT INTO logistics.custody_transfer (kind, job_id, hub_id, slot_id, trailer_id, container_id, carrier_org_id, tractor_plate, driver_name, seal_no, temp_c, condition, loaded, keeper_by, keeper_at) VALUES ('release', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now()) RETURNING transfer_id, transfer_no`,
    [j.job_id, hub.hub_id, here[0].slot_id, here.some((u) => u.kind === 'trailer') ? r.trailer_id : null, here.some((u) => u.kind === 'container') ? r.container_id : null, j.carrier_org_id, j.vehicle_snapshot && j.vehicle_snapshot.license_plate, j.driver_snapshot && j.driver_snapshot.name, str(b.seal_no).slice(0, 60) || null, tempOf(b.temp_c, false), str(b.condition).slice(0, 500) || null, here.some((u) => u.loaded), actor])).rows[0];
  await WP.saveFiles(c, 'transfer', t.transfer_id, WP.readFiles(b.files), actor); return t;
}

// ---------------------------------------------------------------- ภาระคืน
const lockTask = async (c, id) => (UUID_RE.test(str(id)) ? (await c.query('SELECT * FROM logistics.return_task WHERE task_id = $1 FOR UPDATE', [id])).rows[0] : null) || (() => { throw httpErr(404, 'return_not_found'); })();
/** ฝ่ายของภาระ: responsible · requester (เจ้าของงานเดิม) · holder (ผู้ครอบครองขณะนี้/ผู้ขนส่งที่ไปคืน) · owner (ผู้ลงทะเบียนชิ้นนี้) */
async function taskRole(c, t, s) {
  if (s.type === 'platform') return 'platform'; if ((s.type === 'organization' && t.responsible_org_id === s.id) || (s.type === 'farmer' && t.responsible_farmer_id === s.id)) return 'responsible';
  const x = (await c.query('SELECT j.requester_org_id, j.requester_farmer_id, k.carrier_org_id AS back_org, (SELECT holder_org_id FROM logistics.custody WHERE resource_key = $2 AND end_at IS NULL) AS holder, e.org_id AS owner FROM procurement.transport_job j JOIN logistics.equipment e ON e.equipment_id = $3 LEFT JOIN procurement.transport_job k ON k.job_id = $4 WHERE j.job_id = $1', [t.job_id, t.resource_key, t.equipment_id, t.return_job_id])).rows[0];
  if ((s.type === 'organization' && x.requester_org_id === s.id) || (s.type === 'farmer' && x.requester_farmer_id === s.id)) return 'requester'; if (s.type === 'organization' && [x.holder, x.back_org].includes(s.id)) return 'holder'; return s.type === 'organization' && x.owner === s.id ? 'owner' : null;
}
async function closeReturn(c, t, b, { actor }) {
  if (t.closed_at) throw httpErr(409, 'return_closed'); const kind = str(b.kind) || 'returned'; if (!['returned', 'transferred'].includes(kind)) bad('kind'); const no = str(b.receipt_no); if (no.length < 2 || no.length > 80) throw httpErr(400, 'receipt_required'); const files = WP.readFiles(b.files, { pdf: true }); if (!files.length) throw httpErr(400, 'return_proof_required');
  if (t.state === 'in_use') throw httpErr(409, 'still_loaded'); if (kind === 'transferred' && str(b.note).length < 3) throw httpErr(400, 'note_required');
  await WP.saveFiles(c, 'return', t.task_id, files, actor); await c.query(`UPDATE logistics.return_task SET state = $2, receipt_no = $3, closed_note = $4, closed_at = now(), closed_by = $5, updated_at = now() WHERE task_id = $1`, [t.task_id, kind, no, str(b.note).slice(0, 500) || null, actor]);
  // คืนแล้ว = ไม่มีผู้ครอบครองในระบบ · โอนภาระ = ของยังอยู่ที่เดิม
  if (kind === 'returned') { const u = (await c.query(`UPDATE logistics.custody SET end_at = GREATEST(now(), start_at), end_reason = 'returned' WHERE resource_key = $1 AND end_at IS NULL RETURNING job_id, slot_id`, [t.resource_key])).rows[0]; if (u && u.slot_id && !(await c.query('SELECT 1 FROM logistics.custody WHERE slot_id = $1 AND end_at IS NULL', [u.slot_id])).rowCount) await freeSlot(c, u.job_id); }
  await log(c, t.equipment_id, kind, { jobId: t.job_id, detail: { receipt_no: no, task_no: t.task_no }, actor }); return { ok: true, state: kind };
}
/** ข้อมูลเรียกรถไปคืน: ต้นทาง = ลานที่ฝาก (หรือจุดที่ระบุ) ปลายทาง = จุดคืนที่ตกลงไว้ */
async function returnBody(c, t, b, org) {
  if (t.closed_at) throw httpErr(409, 'return_closed'); if (t.state === 'in_use') throw httpErr(409, 'still_loaded'); if (t.state === 'assigned') throw httpErr(409, 'return_job_exists');
  const e = (await c.query(`SELECT e.*, ${KEY} AS key FROM logistics.equipment e WHERE equipment_id = $1`, [t.equipment_id])).rows[0]; const u = (await c.query('SELECT u.*, h.name, h.address, h.province, h.lat, h.lng, h.contact_name, h.contact_phone FROM logistics.custody u LEFT JOIN logistics.hub h ON h.hub_id = u.hub_id WHERE u.resource_key = $1 AND u.end_at IS NULL', [t.resource_key])).rows[0];
  const depot = b.depot ? await readDepot(c, b.depot, org) : t.depot; if (!depot) throw httpErr(400, 'depot_required'); const from = u && u.hub_id ? { name: u.name, address: u.address, province: u.province, lat: Number(u.lat), lng: Number(u.lng), contact_name: u.contact_name, contact_phone: u.contact_phone } : b.origin; if (!from) throw httpErr(400, 'origin_required');
  // ตู้ที่ยังวางบนหางในช่องเดียวกัน: ลากไปพร้อมหาง (ภาระหางยังแยกปิดเอง)
  const mate = e.kind === 'container' && u ? (await c.query(`SELECT e.*, ${KEY} AS key FROM logistics.custody x JOIN logistics.equipment e ON e.equipment_id = x.equipment_id WHERE x.kind = 'trailer' AND x.job_id = $1 AND x.end_at IS NULL AND x.slot_id IS NOT DISTINCT FROM $2`, [u.job_id, u.slot_id])).rows[0] : null; const trailer = e.kind === 'trailer' ? e : mate;
  if (depot !== t.depot) await c.query('UPDATE logistics.return_task SET depot = $2, updated_at = now() WHERE task_id = $1', [t.task_id, JSON.stringify(depot)]);
  const tare = Number(e.tare_tons || 0) || (e.kind === 'container' ? 4 : 6);
  return { body: { cargo_type: 'other', cargo_desc: `คืน${e.kind === 'container' ? 'ตู้เปล่า' : 'หาง'} ${e.registry_no}`, quantity: 1, quantity_unit: e.kind === 'container' ? 'ตู้' : 'หาง', weight_tons: tare, vehicle_class: 'trailer', pickup_date: b.pickup_date, pickup_time_from: b.pickup_time_from, payer: 'requester', payment_method: str(b.payment_method) || 'transfer', pricing_mode: str(b.pricing_mode) || 'fixed', bid_hours: b.bid_hours, requirements: t.docs ? `เอกสารคืน: ${t.docs}`.slice(0, 500) : '', origin: from, destination: { ...depot, receiver_name: depot.contact_name, receiver_phone: depot.contact_phone } },
    rig: { need: trailer ? 'tractor' : 'tractor_trailer', mode: 'live', uses_container: e.kind === 'container', container_size: e.kind === 'container' ? e.size : null, reefer: false, no_open: false, trailer_id: trailer ? trailer.equipment_id : null, container_id: e.kind === 'container' ? e.equipment_id : null, drop_hub_id: null, sell_hours: null, return_required: false, return_by: null, return_depot: null, return_due_at: null, late_fee_per_day: null, return_docs: null }, mate };
}

// ---------------------------------------------------------------- แสดงผล
/** Map(job_id → ชุดรถ) */
async function view(c, ids) {
  if (!ids.length) return new Map();
  const rows = (await c.query(
    `SELECT r.*, h.name AS hub_name, h.province AS hub_province, s.code AS slot_code, t.registry_no AS trailer_no, t.plate_province AS trailer_province, t.type AS trailer_type, k.registry_no AS container_no, k.type AS container_type, k.owner_name AS container_owner,
            (SELECT jsonb_build_object('transfer_id', x.transfer_id, 'transfer_no', x.transfer_no, 'kind', x.kind, 'status', x.status, 'driver_at', x.driver_at, 'keeper_at', x.keeper_at, 'closed_reason', x.closed_reason, 'seal_no', x.seal_no, 'temp_c', x.temp_c) FROM logistics.custody_transfer x WHERE x.job_id = r.job_id ORDER BY x.created_at DESC LIMIT 1) AS transfer,
            (SELECT jsonb_agg(jsonb_build_object('task_id', a.task_id, 'task_no', a.task_no, 'kind', e.kind, 'registry_no', e.registry_no, 'state', a.state, 'due_at', a.due_at, 'responsible', COALESCE(o.org_name, 'ผู้เรียกรถ')) ORDER BY e.kind) FROM logistics.return_task a JOIN logistics.equipment e ON e.equipment_id = a.equipment_id LEFT JOIN identity.organization o ON o.org_id = a.responsible_org_id WHERE a.job_id = r.job_id) AS tasks
       FROM logistics.work_rig r LEFT JOIN logistics.hub h ON h.hub_id = r.drop_hub_id LEFT JOIN logistics.yard_slot s ON s.slot_id = r.slot_id LEFT JOIN logistics.equipment t ON t.equipment_id = r.trailer_id LEFT JOIN logistics.equipment k ON k.equipment_id = r.container_id WHERE r.job_id = ANY($1::uuid[])`, [ids],
  )).rows;
  return new Map(rows.map((r) => [r.job_id, { need: r.need, need_th: NEED_TH[r.need], mode: r.mode, uses_container: r.uses_container, container_size: r.container_size, reefer: r.reefer, no_open: r.no_open, trailer_by: supplies(r.need, 'trailer'), container_by: r.uses_container ? supplies(r.need, 'container') : null, trailer: r.trailer_id ? { equipment_id: r.trailer_id, no: r.trailer_no, province: r.trailer_province, type_th: TRAILER[r.trailer_type] } : null, container: r.container_id ? { equipment_id: r.container_id, no: r.container_no, type_th: CONTAINER[r.container_type], owner_name: r.container_owner } : null,
    drop: r.drop_hub_id ? { hub_id: r.drop_hub_id, name: r.hub_name, province: r.hub_province, slot: r.slot_code, sell_hours: r.sell_hours } : null, seal_no: r.seal_no, return: r.return_required ? { by: r.return_by, depot: r.return_depot, due_at: r.return_due_at, late_fee_per_day: n(r.late_fee_per_day), docs: r.return_docs } : null, hooked_at: r.hooked_at, dropped_at: r.dropped_at, transfer: r.transfer, tasks: r.tasks || [] }]));
}
/** ก่อนรับงาน: เห็นเงื่อนไขทั้งหมด (รวมภาระคืนตู้) แต่ไม่เห็นเลขตู้ ซีล หรือผู้ติดต่อ */
const board = (v) => (v ? { need: v.need, need_th: v.need_th, mode: v.mode, uses_container: v.uses_container, container_size: v.container_size, reefer: v.reefer, no_open: v.no_open, trailer_by: v.trailer_by, container_by: v.container_by, drop: v.drop ? { province: v.drop.province, name: v.drop.name } : null, return: v.return ? { by: v.return.by, province: v.return.depot.province, due_at: v.return.due_at, late_fee_per_day: v.return.late_fee_per_day } : null } : null);

const TASK_SQL = `SELECT t.*, e.kind, e.registry_no, e.size, e.type, e.owner_name, j.job_no, j.requester_org_id, j.requester_farmer_id, o.org_name AS responsible_name, k.job_no AS return_job_no, k.status AS return_job_status, k.carrier_org_id AS back_org,
    u.holder_kind, u.holder_org_id, ho.org_name AS holder_name, h.name AS hub_name, h.province AS hub_province, s.code AS slot_code, u.plate, u.loaded, u.start_at AS held_since, u.sell_by_at
  FROM logistics.return_task t JOIN logistics.equipment e ON e.equipment_id = t.equipment_id JOIN procurement.transport_job j ON j.job_id = t.job_id LEFT JOIN identity.organization o ON o.org_id = t.responsible_org_id LEFT JOIN procurement.transport_job k ON k.job_id = t.return_job_id
  LEFT JOIN logistics.custody u ON u.resource_key = t.resource_key AND u.end_at IS NULL LEFT JOIN identity.organization ho ON ho.org_id = u.holder_org_id LEFT JOIN logistics.hub h ON h.hub_id = u.hub_id LEFT JOIN logistics.yard_slot s ON s.slot_id = u.slot_id`;
const taskOut = (t) => { const due = t.due_at && new Date(t.due_at).getTime(); const late = !t.closed_at && due && due < Date.now(); return { task_id: t.task_id, task_no: t.task_no, kind: t.kind, registry_no: t.registry_no, size: t.size, type_th: (t.kind === 'trailer' ? TRAILER : CONTAINER)[t.type], owner_name: t.owner_name, job_no: t.job_no, responsible_name: t.responsible_name || 'ผู้เรียกรถ', depot: t.depot, due_at: t.due_at, late, late_days: late ? Math.ceil((Date.now() - due) / 864e5) : 0, late_fee_per_day: n(t.late_fee_per_day), docs: t.docs, state: t.state, return_job_no: t.return_job_no, return_job_status: t.return_job_status, receipt_no: t.receipt_no, closed_note: t.closed_note, closed_at: t.closed_at,
  holder: t.holder_kind ? { kind: t.holder_kind, name: t.hub_name || t.holder_name, province: t.hub_province, slot: t.slot_code, plate: t.plate, loaded: t.loaded, since: t.held_since, sell_by_at: t.sell_by_at } : null }; };

// ---------------------------------------------------------------- เตือนก่อนครบกำหนด
/** รหัสที่เตือนแล้ว: ชั่วโมงก่อนคืน · 0 = เกินกำหนดคืน · 1000+ชั่วโมง = กรอบจอดขาย · 1000 = หมดกรอบจอดขาย */
function alertDue(t, hours, now = Date.now()) {
  const due = t.due_at ? new Date(t.due_at).getTime() : null; const sell = t.sell_by_at && t.loaded ? new Date(t.sell_by_at).getTime() : null; const has = (k) => (t.alerted || []).includes(k);
  if (due !== null && due <= now) return has(0) ? null : { code: 0, kind: 'due', at: due };
  if (sell !== null && sell <= now && !has(1000)) return { code: 1000, kind: 'sell', at: sell };
  const next = [due !== null ? ['due', due, 0] : null, sell !== null && sell > now ? ['sell', sell, 1000] : null].filter(Boolean).sort((a, b) => a[1] - b[1])[0]; if (!next) return null;   // กำหนดที่มาถึงก่อน
  const h = [...hours].sort((a, b) => a - b).find((x) => next[1] - x * 3600e3 <= now); return h === undefined || has(next[2] + h) ? null : { code: next[2] + h, kind: next[0], at: next[1], hours: h };
}
async function scan(c) {
  const hours = (await c.query('SELECT return_alert_hours AS h FROM logistics.transport_settings')).rows[0].h.map(Number); const rows = (await c.query(`${TASK_SQL} WHERE t.closed_at IS NULL AND LEAST(COALESCE(t.due_at, 'infinity'), COALESCE(u.sell_by_at, 'infinity')) < now() + make_interval(hours => $1::int) AND NOT procurement.is_demo_org(COALESCE(t.responsible_org_id, j.requester_org_id)) LIMIT 200`, [Math.max(...hours)])).rows; let sent = 0;
  for (const t of rows) {
    const a = alertDue(t, hours); if (!a) continue; // eslint-disable-line no-continue
    const what = `${t.kind === 'container' ? 'ตู้' : 'หาง'} ${t.registry_no}`; const where = t.holder_kind ? `อยู่ที่ ${t.hub_name || t.holder_name}${t.slot_code ? ` ช่อง ${t.slot_code}` : ''}` : 'ไม่ทราบผู้ครอบครอง'; const title = a.kind === 'sell' ? (a.code === 1000 ? `⏰ ${what}: หมดกรอบจอดขายแล้ว` : `⏰ ${what}: เหลือไม่ถึง ${a.hours} ชั่วโมงของกรอบจอดขาย`) : a.code === 0 ? `🔴 ${what}: เลยกำหนดคืนแล้ว` : `⏰ ${what}: ต้องคืนภายใน ${a.hours} ชั่วโมง`;
    const r = await c.query('UPDATE logistics.return_task SET alerted = array_append(alerted, $2::smallint), updated_at = now() WHERE task_id = $1 AND closed_at IS NULL AND NOT ($2::smallint = ANY (alerted))', [t.task_id, a.code]); if (!r.rowCount) continue; // eslint-disable-line no-await-in-loop, no-continue
    const w = { kind: 'transport_job', id: t.job_id }; const body = `${t.task_no} · กำหนด ${th(a.at)} · ${where}${t.depot ? `\nคืนที่ ${t.depot.name}` : ''}`; sent += 1; await NT.add(c, { org: t.responsible_org_id, farmer: t.responsible_farmer_id }, w, title, body, '/transport-request.html'); // eslint-disable-line no-await-in-loop
    if (t.holder_org_id && t.holder_org_id !== t.responsible_org_id) await NT.add(c, { org: t.holder_org_id }, w, title, body, null); // eslint-disable-line no-await-in-loop
  }
  return sent;
}

/** เลขไม่ตรง: งานหยุด และเปิดเหตุให้ผู้เรียกรถเห็น (ธุรกรรมแยก เพราะรายการเดิมถูกยกเลิก) */
const ITEM_TH = { tractor: 'หัวลาก', trailer: 'หาง', container: 'ตู้' };
async function reportMismatch(c, jobId, err, { actor, source = 'driver', at = new Date() }) {
  const e = err && err.body; if (!e || !['equipment_mismatch', 'seal_mismatch'].includes(e.error)) return null; const BK = require('./backup'); // eslint-disable-line global-require
  const detail = e.error === 'seal_mismatch' ? `ซีลไม่ตรง: ใบงาน ${e.expected} พบ ${e.got}` : `เลข${ITEM_TH[e.item]}ไม่ตรง: ใบงาน ${e.expected} พบ ${e.got}`;
  if ((await c.query(`SELECT 1 FROM logistics.work_incident WHERE work_kind = 'transport_job' AND work_id = $1 AND status = 'open' AND detail = $2`, [jobId, detail])).rowCount) return null;
  return BK.report(c, await BK.work(c, 'transport_job', jobId), { code: e.error === 'seal_mismatch' ? 'seal' : 'equipment_mismatch', detail, source, actor, at });
}

module.exports = { reportMismatch, supplies, slotOf, freeSlot, TRAILER, CONTAINER, NEED_TH, SIZES, containerCheck, readEquipment, register, listEquipment, lockEquipment, read, save, rigOf, equipmentOf, setRig, beforeAssign, misfit, hook, afterDelivered, drop, lockTransfer, confirm, refuse, emptied, release, readDepot, lockTask, taskRole, closeReturn, returnBody, view, board, TASK_SQL, taskOut, alertDue, scan, log, KEY };
