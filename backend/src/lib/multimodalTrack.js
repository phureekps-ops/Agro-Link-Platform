/**
 * ขนส่งหลายรูปแบบ ช่วง 3: ติดตามทุกช่วงและอุณหภูมิ (db/grant_multimodal_close_mm3.sql · ต่อจาก lib/multimodalWork.js)
 *   ingest()    รับเหตุการณ์หนึ่งรายการจากการกรอก ไฟล์ CSV หรือ API · รหัสเดิมจากแหล่งเดิมรับครั้งเดียว · มาช้าหรือผิดลำดับเก็บไว้ แต่สถานะไม่ถอยหลัง (AT05)
 *               เดินสถานะได้ถึง "กำลังขนส่ง" เท่านั้น และต้องผ่านเงื่อนไขเดิม (พิธีการ ตู้ ซีล VGM) · การส่งมอบยังต้องมีผู้รับและหลักฐาน
 *   addTemps()  ค่าอุณหภูมิของตู้หรือของงาน · นอกเกณฑ์แจ้งทั้งสองฝ่าย · ไม่มีค่านานเกินกำหนดบันทึกเป็นข้อมูลขาด (AT07)
 * ทุกรายการบอกแหล่งที่มา เวลาเกิดเหตุ และเวลาที่ระบบได้รับ
 */
const crypto = require('crypto');
const M = require('./marketCore');
const MM = require('./multimodal');
const MW = require('./multimodalWork');
const LT = require('./logisticsTracking');

const { fail, bad, str, num, text, isUuid } = M; const { party, legsOf, trucksOf, bookingOf, tell, other, canStart, setLeg, roll, when, WORKING, RANK, MOVES, LEG_TH, CUSTOMS } = MW.inner; const HOUR = 3600e3;
const CODES = { empty_out: 'รับตู้เปล่า', gate_in: 'เข้าท่าต้นทาง', loaded: 'ขึ้นเรือ รถไฟ หรือเครื่องบิน', departed: 'ออกเดินทาง', transship_in: 'ถึงจุดเปลี่ยนเที่ยว', transship_out: 'ออกจากจุดเปลี่ยนเที่ยว', arrived: 'ถึงท่าหรือสถานีปลายทาง', discharged: 'ลงที่ปลายทาง', gate_out: 'ออกจากท่าปลายทาง', eta: 'แจ้งเวลาถึงใหม่', delayed: 'ล่าช้า', position: 'แจ้งตำแหน่ง', note: 'บันทึกอื่น' };
const BOX = { empty_out: 'empty_out_at', gate_in: 'port_in_at', loaded: 'loaded_at', discharged: 'discharged_at', gate_out: 'port_out_at' }; const LEG = { loaded: 'PICKED_UP', departed: 'IN_TRANSIT' }; const LOUD = ['departed', 'transship_in', 'arrived', 'discharged', 'delayed'];
const EFFECT_TH = { applied: 'ปรับสถานะแล้ว', recorded: 'บันทึกแล้ว', late: 'มาช้ากว่าสถานะปัจจุบัน', blocked: 'ยังไม่ครบเงื่อนไข สถานะไม่เปลี่ยน' }; const SRC_TH = { manual: 'กรอกเอง', csv: 'ไฟล์ CSV', api: 'ระบบที่เชื่อมต่อ', truck: 'งานรถในระบบ', system: 'ระบบ' }; const WATCH_TH = { temp_out: 'อุณหภูมินอกเกณฑ์', temp_gap: 'ข้อมูลอุณหภูมิขาด', late: 'ช้ากว่าแผน' };
let on = false; const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('multimodal.fee_charge') IS NOT NULL AS ok`)).rows[0].ok; return on; }; const need = async (c) => { if (!(await ready(c))) fail(503, 'multimodal_close_not_ready'); };
const isoNo = (v) => str(v).toUpperCase().replace(/[^A-Z0-9]/g, ''); const ZERO = '00000000-0000-0000-0000-000000000000';

// ================================================================= เหตุการณ์
function clean(b, f = (k) => k) {
  const o = b && typeof b === 'object' ? b : {}; const code = str(o.code).toLowerCase().replace(/[\s-]+/g, '_'); const temp = num(o.temp_c, f('temp_c'), { min: -60, max: 80, dp: 2, required: false }); if (!Object.hasOwn(CODES, code) && !(code === '' && temp !== null)) bad(f('code'));
  const e = { code: code || null, at: when(o.event_time, f('event_time'), { past: true }), eta: when(o.eta, f('eta'), { must: code === 'eta' }), place: text(o.place, f('place'), code === 'position' ? 2 : 0, 160), note: text(o.note, f('note'), ['delayed', 'note'].includes(code) ? 3 : 0, 300), temp_c: temp, box: isoNo(o.container_no), external_id: text(o.event_id, f('event_id'), 0, 160) };
  if (!e.external_id) e.external_id = `h:${crypto.createHash('sha256').update(JSON.stringify([e.code, e.at, e.place, e.eta, e.note, e.temp_c, e.box])).digest('hex').slice(0, 40)}`; return e;
}
async function toBox(c, s, x, time) {
  const col = x.col; const i = MOVES.findIndex(([k]) => k === col); if (x.box[col]) return ['late', 'already_recorded']; const before = MOVES.slice(0, i).map(([k]) => x.box[k]).filter(Boolean); const after = MOVES.slice(i + 1).map(([k]) => x.box[k]).filter(Boolean); if (before.some((d) => new Date(d) > time) || after.some((d) => new Date(d) < time)) return ['late', 'out_of_order'];
  await c.query(`UPDATE multimodal.container SET ${col} = $2, version = version + 1, updated_at = now() WHERE container_id = $1`, [x.box.container_id, time]); x.box[col] = time; return ['applied', null];
}
async function toLeg(c, s, l, target, time, actor) {
  if (!l) return ['recorded', 'plan_first']; if (l.status === 'FAILED') return ['blocked', 'leg_failed']; if (RANK[l.status] >= RANK[target]) return ['late', 'already_recorded']; if ((await trucksOf(c, [l.leg_id])).some((t) => t.status !== 'cancelled')) return ['recorded', 'use_truck_status'];
  const legs = await legsOf(c, s.shipment_id, true); if (legs.some((x) => x.seq < l.seq && x.actual_end && new Date(x.actual_end) > time) || (l.actual_start && new Date(l.actual_start) > time)) return ['blocked', 'before_previous'];
  await c.query('SAVEPOINT track'); try {
    let now = l; const go = async (to) => { await setLeg(c, s, now, to, actor, { time, source: 'track' }); now = { ...now, status: to }; }; if (now.status === 'PLANNED') { const b = await bookingOf(c, s.shipment_id); const who = l.carrier_name || (b && b.carrier_name); if (!who) return ['blocked', 'carrier_missing']; await c.query('UPDATE multimodal.leg SET carrier_name = $2 WHERE leg_id = $1', [l.leg_id, who]); await go('ASSIGNED'); }
    if (now.status === 'ASSIGNED') { await canStart(c, s, legs, l); await go('PICKED_UP'); } if (target === 'IN_TRANSIT') await go('IN_TRANSIT'); await c.query('RELEASE SAVEPOINT track'); await roll(c, s.shipment_id, actor); return ['applied', null];
  } catch (e) { if (!e.body) throw e; await c.query('ROLLBACK TO SAVEPOINT track'); return ['blocked', e.body.error]; }
}
/** side = ฝั่งที่ส่ง (null = ไม่ปรับสถานะ) · src = { kind, name, actor } */
async function ingest(c, s, e, src, side, { leg = null } = {}) {
  if (['CANCELLED', 'CLOSED'].includes(s.status)) fail(422, 'invalid_transition', { status: s.status }); if (!e.code) return { temp_only: true };
  if ((await c.query('SELECT 1 FROM multimodal.track_event WHERE shipment_id = $1 AND source = $2 AND external_id = $3', [s.shipment_id, src.name, e.external_id])).rowCount) return { duplicate: true };
  const legs = await legsOf(c, s.shipment_id, true); const boxes = (await c.query('SELECT * FROM multimodal.container WHERE shipment_id = $1 AND live FOR UPDATE', [s.shipment_id])).rows; const box = e.box ? boxes.find((x) => x.iso_number === e.box) || fail(404, 'container_not_found') : boxes.length === 1 ? boxes[0] : null; const l = leg || legs.find((x) => x.mode !== 'road') || null; const may = side === 'forwarder' || (l && l.responsible === side);
  const hits = []; if (may && BOX[e.code] && box && [...WORKING, 'DELIVERED'].includes(s.status)) hits.push(await toBox(c, s, { box, col: BOX[e.code] }, e.at)); if (may && LEG[e.code] && WORKING.includes(s.status)) hits.push(await toLeg(c, s, l, LEG[e.code], e.at, src.actor));
  const pick = ['blocked', 'applied', 'late', 'recorded'].map((k) => hits.find((h) => h[0] === k)).find(Boolean) || ['recorded', null];
  if (e.eta) { if (s.eta_told_at && new Date(s.eta_told_at) > e.at) { if (e.code === 'eta') { pick[0] = 'late'; pick[1] = 'newer_eta'; } } else { const b = await bookingOf(c, s.shipment_id); const was = s.eta || (b && b.eta); await c.query('UPDATE multimodal.shipment SET eta = $2, eta_told_at = $3, updated_at = now() WHERE shipment_id = $1', [s.shipment_id, e.eta, e.at]); s.eta = e.eta; s.eta_told_at = e.at; if (e.code === 'eta') pick[0] = 'applied'; if (was && Math.abs(new Date(was) - e.eta) >= 6 * HOUR) await tell(c, s, 'requester', new Date(was) < e.eta ? 'เวลาถึงเลื่อนออกไป' : 'เวลาถึงเร็วขึ้น', thTime(e.eta)); } }
  await c.query(`INSERT INTO multimodal.track_event (shipment_id, leg_id, container_id, code, source_kind, source, external_id, event_time, place, eta, note, effect, effect_note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`, [s.shipment_id, l && l.leg_id, box && (e.box || BOX[e.code]) ? box.container_id : null, e.code, src.kind, src.name, e.external_id, e.at, e.place, e.eta, e.note, pick[0], pick[1], src.actor]);
  if (LOUD.includes(e.code) && pick[0] !== 'late' && Date.now() - e.at < 72 * HOUR) await tell(c, s, side === 'requester' ? 'forwarder' : 'requester', CODES[e.code], [e.place, e.note].filter(Boolean).join(' · ')); return { effect: pick[0], reason: pick[1], leg_id: l && l.leg_id };
}
const thTime = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const reload = async (c, s) => { const n = (await c.query('SELECT status, eta, eta_told_at, customs_export, customs_import FROM multimodal.shipment WHERE shipment_id = $1', [s.shipment_id])).rows[0]; Object.assign(s, n); };
async function add(c, me, id, b) {
  await need(c); const { s, side } = await party(c, me, id, { lock: true }); if (![...WORKING, 'DELIVERED'].includes(s.status)) fail(422, 'invalid_transition', { status: s.status }); const e = clean({ ...b, event_id: b.event_id || crypto.randomUUID() }); if (!e.code) bad('code'); const legs = await legsOf(c, id); const leg = b.leg_id ? legs.find((l) => l.leg_id === str(b.leg_id)) || fail(404, 'leg_not_found') : null;
  const r = await ingest(c, s, e, { kind: 'manual', name: 'manual', actor: me.actor }, side, { leg }); return { ...(await MW.work(c, me, id)), effect: r.effect || 'duplicate', reason: r.reason || null };
}

// ================================================================= หลายงานในครั้งเดียว: CSV และ API ของ Forwarder
/** หางานด้วยเลขงาน เลขจอง หรือเลขตู้ เฉพาะงานที่องค์กรนี้เป็น Forwarder ที่ถูกเลือก */
async function find(c, org, o) {
  const no = str(o.shipment_no).toUpperCase(); const ref = str(o.booking_ref).toUpperCase().replace(/\s/g, ''); const box = isoNo(o.container_no); if (!no && !ref && !box) bad('shipment_no');
  const rows = (await c.query(`SELECT s.shipment_id FROM multimodal.shipment s JOIN multimodal.quote q ON q.quote_id = s.chosen_quote_id AND q.status = 'chosen' WHERE q.org_id = $1 AND s.status NOT IN ('CANCELLED', 'CLOSED', 'BOOKING_PENDING') AND ($2 = '' OR s.shipment_no = $2)
      AND ($3 = '' OR EXISTS (SELECT 1 FROM multimodal.booking b WHERE b.shipment_id = s.shipment_id AND b.status = 'confirmed' AND b.booking_ref = $3)) AND ($4 = '' OR EXISTS (SELECT 1 FROM multimodal.container x WHERE x.shipment_id = s.shipment_id AND x.live AND x.iso_number = $4)) LIMIT 2`, [org, no, ref, box])).rows; if (!rows.length) fail(404, 'shipment_not_found'); if (rows.length > 1) fail(409, 'shipment_ambiguous'); return rows[0].shipment_id;
}
/** รายการที่ผิดไม่กระทบรายการอื่น */
async function batch(c, me, list, src) {
  await need(c); const out = []; const rows = list.map((o, i) => ({ o: o && typeof o === 'object' ? o : {}, i })); // ตามเวลาเกิดเหตุ เพื่อให้ไฟล์ที่เรียงใหม่ไปเก่าเดินสถานะได้ถูกลำดับ
  rows.sort((a, z) => (new Date(a.o.event_time) - new Date(z.o.event_time)) || a.i - z.i);
  for (const { o, i } of rows) {
    /* eslint-disable no-await-in-loop */
    await c.query('SAVEPOINT item'); try { const e = clean(o); const id = await find(c, me.id, o); const { s } = await party(c, me, id, { lock: true }); const r = await ingest(c, s, e, src, 'forwarder'); if (e.temp_c !== null) { const t = await addTemps(c, s, [{ at: e.at, temp_c: e.temp_c }], e.box, src); if (r.temp_only) { r.effect = t.stored ? 'recorded' : null; r.duplicate = !t.stored; } } await c.query('RELEASE SAVEPOINT item'); out.push({ i, row: i + 1, ok: true, event_id: str(o.event_id) || null, shipment_no: s.shipment_no, effect: r.duplicate ? 'duplicate' : r.effect, ...(r.reason ? { reason: r.reason } : {}) }); } catch (err) { if (!err.body) throw err; await c.query('ROLLBACK TO SAVEPOINT item'); out.push({ i, row: i + 1, ok: false, event_id: str(o.event_id) || null, error: err.body.error, ...(err.body.field ? { field: err.body.field } : {}) }); }
    /* eslint-enable no-await-in-loop */
  }
  out.sort((a, z) => a.i - z.i); return { total: out.length, accepted: out.filter((r) => r.ok && r.effect !== 'duplicate').length, duplicate: out.filter((r) => r.effect === 'duplicate').length, rejected: out.filter((r) => !r.ok).length, results: out.map(({ i: _i, ...r }) => r) };
}
const HEAD = { event_id: ['event_id', 'id', 'รหัส', 'รหัสเหตุการณ์'], event_time: ['event_time', 'time', 'datetime', 'เวลา', 'เวลาเกิดเหตุ'], code: ['code', 'event', 'status', 'เหตุการณ์', 'สถานะ'], shipment_no: ['shipment_no', 'shipment', 'เลขงาน'], booking_ref: ['booking_ref', 'booking', 'booking_no', 'เลขจอง'], container_no: ['container_no', 'container', 'เลขตู้'], place: ['place', 'location', 'port', 'สถานที่'], eta: ['eta', 'เวลาถึง'], temp_c: ['temp_c', 'temperature', 'temp', 'อุณหภูมิ'], note: ['note', 'remark', 'หมายเหตุ'] };
const CODE_IN = Object.fromEntries(Object.entries(CODES).flatMap(([k, th]) => [[k, k], [th, k]]));
function readCsv(csv) {
  const lines = String(csv || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim()); if (lines.length < 2) fail(400, 'empty_file'); if (lines.length > 1001) fail(400, 'too_many_rows', { max: 1000 }); const sep = [',', ';', '\t'].sort((a, z) => lines[0].split(z).length - lines[0].split(a).length)[0];
  const head = LT.splitCsvLine(lines[0], sep).map((h) => h.toLowerCase().replace(/[\s-]+/g, '_')); const col = Object.fromEntries(Object.entries(HEAD).map(([k, names]) => [k, head.findIndex((h) => names.includes(h))])); const lack = ['event_time'].filter((k) => col[k] < 0); if (col.code < 0 && col.temp_c < 0) lack.push('code'); if (['shipment_no', 'booking_ref', 'container_no'].every((k) => col[k] < 0)) lack.push('shipment_no'); if (lack.length) fail(400, 'csv_columns_not_found', { columns: lack });
  const time = (v) => { const d = LT.parseLoggerTime(v); return d ? d.toISOString() : str(v) && 'x'; }; return lines.slice(1).map((l) => { const x = LT.splitCsvLine(l, sep); const g = (k) => (col[k] < 0 ? '' : str(x[col[k]])); const code = g('code'); return { ...Object.fromEntries(Object.keys(HEAD).map((k) => [k, g(k)])), code: CODE_IN[code] || code, event_time: time(g('event_time')), eta: time(g('eta')), temp_c: g('temp_c').replace(',', '.') }; });
}
/** commit = false: ทดลองอ่านให้ดูผลก่อน ไม่บันทึก */
async function csvEvents(c, me, b) {
  await need(c); const rows = readCsv(b.csv); const name = text(b.source, 'source', 2, 100); const src = { kind: 'csv', name: `csv:${name}`, actor: me.actor }; await c.query('SAVEPOINT csv'); const r = await batch(c, me, rows, src); if (b.commit !== true) await c.query('ROLLBACK TO SAVEPOINT csv'); return { ...r, committed: b.commit === true };
}
const apiEvents = async (c, org, list, actor) => { if (!Array.isArray(list) || !list.length || list.length > 500) bad('events'); return batch(c, { type: 'organization', id: org, actor }, list, { kind: 'api', name: 'api', actor }); };

// ================================================================= อุณหภูมิ
/** เกณฑ์ของงาน: ช่วงที่สินค้าทุกรายการใช้ร่วมกันได้ · ใช้ร่วมกันไม่ได้ = ช่วงกว้างสุด (mixed) · ไม่มีสินค้าคุมอุณหภูมิ = null */
function rangeOf(items) { const x = items.filter((i) => i.temp_min !== null); if (!x.length) return null; const lo = Math.max(...x.map((i) => i.temp_min)); const hi = Math.min(...x.map((i) => i.temp_max)); return lo <= hi ? { min: lo, max: hi, mixed: false } : { min: Math.min(...x.map((i) => i.temp_min)), max: Math.max(...x.map((i) => i.temp_max)), mixed: true }; }
const outOf = (r, v) => Boolean(r) && (v < r.min || v > r.max); const gapHours = async (c) => (await c.query('SELECT temp_gap_hours AS n FROM multimodal.setting WHERE id = 1')).rows[0].n;
async function openWatch(c, s, kind, { box = null, leg = null, at = new Date(), detail = {} }) { return (await c.query(`INSERT INTO multimodal.watch (shipment_id, container_id, leg_id, kind, opened_at, detail) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING watch_id`, [s.shipment_id, box, leg, kind, at, JSON.stringify(detail)])).rows[0]; }
const closeWatch = (c, id, kind, key, at) => c.query(`UPDATE multimodal.watch SET closed_at = GREATEST(opened_at, $4::timestamptz) WHERE shipment_id = $1 AND kind = $2 AND COALESCE(container_id, leg_id, $5::uuid) = COALESCE($3::uuid, $5::uuid) AND closed_at IS NULL`, [id, kind, key, at, ZERO]);
const both = async (c, s, title, body) => { for (const x of ['requester', 'forwarder']) await tell(c, s, x, title, body); }; // eslint-disable-line no-await-in-loop
async function addTemps(c, s, rows, boxNo, src) {
  const box = boxNo ? (await c.query('SELECT container_id, iso_number FROM multimodal.container WHERE shipment_id = $1 AND live AND iso_number = $2', [s.shipment_id, boxNo])).rows[0] || fail(404, 'container_not_found') : null; const id = box && box.container_id;
  const got = (await c.query(`INSERT INTO multimodal.temp_reading (shipment_id, container_id, at, temp_c, source_kind, source, created_by) SELECT $1, $2, x.at, x.t, $5, $6, $7 FROM unnest($3::timestamptz[], $4::numeric[]) x(at, t) ON CONFLICT DO NOTHING RETURNING at, temp_c::float8 AS t`, [s.shipment_id, id, rows.map((r) => r.at), rows.map((r) => r.temp_c), src.kind, src.name, src.actor])).rows; if (!got.length) return { stored: 0, out: 0 };
  const range = rangeOf(await MM.itemsOf(c, s.shipment_id)); const worst = got.filter((r) => outOf(range, r.t)).sort((a, z) => Math.max(z.t - range.max, range.min - z.t) - Math.max(a.t - range.max, range.min - a.t))[0]; const last = (await c.query('SELECT at, temp_c::float8 AS t FROM multimodal.temp_reading WHERE shipment_id = $1 AND container_id IS NOT DISTINCT FROM $2 ORDER BY at DESC LIMIT 1', [s.shipment_id, id])).rows[0];
  if (worst) { const w = await openWatch(c, s, 'temp_out', { box: id, at: worst.at, detail: { temp_c: worst.t, min: range.min, max: range.max, container: box && box.iso_number } }); if (w && Date.now() - new Date(worst.at) < 72 * HOUR) await both(c, s, 'อุณหภูมินอกเกณฑ์', `${box ? `ตู้ ${box.iso_number} ` : ''}${worst.t}°C (กำหนด ${range.min} ถึง ${range.max}°C) ${thTime(worst.at)}`); }
  if (!outOf(range, last.t)) await closeWatch(c, s.shipment_id, 'temp_out', id, last.at); if (Date.now() - new Date(last.at) < (await gapHours(c)) * HOUR) await closeWatch(c, s.shipment_id, 'temp_gap', id, last.at); return { stored: got.length, out: got.filter((r) => outOf(range, r.t)).length };
}
/** ค่าเดียว หรือไฟล์จากเครื่องบันทึก (เวลา, °C) */
async function temps(c, me, id, b) {
  await need(c); const { s } = await party(c, me, id, { lock: true }); if (![...WORKING, 'DELIVERED', 'DISPUTED'].includes(s.status)) fail(422, 'invalid_transition', { status: s.status }); if (!rangeOf(await MM.itemsOf(c, id))) fail(409, 'no_temperature_rule'); const file = str(b.csv); let rows; let skipped = 0;
  if (file) { let p; try { p = LT.parseLoggerCsv(b.csv, { maxRows: 5000 }); } catch (e) { fail(400, e.code || 'invalid_file'); } rows = p.rows.filter((r) => r.at <= new Date(Date.now() + 5 * 60e3) && r.at > new Date(Date.now() - 400 * 24 * HOUR)); skipped = p.total - rows.length; if (!rows.length) fail(400, 'no_valid_rows'); } else rows = [{ at: when(b.at, 'at', { past: true }), temp_c: num(b.temp_c, 'temp_c', { min: -60, max: 80, dp: 2 }) }];
  const r = await addTemps(c, s, rows, isoNo(b.container_no), { kind: file ? 'csv' : 'manual', name: file ? `logger:${text(b.source, 'source', 0, 100) || 'ไม่ระบุ'}` : 'manual', actor: me.actor }); await MM.evt(c, s, 'temps_added', me.actor, { detail: { count: r.stored, out: r.out } }); return { ...(await MW.work(c, me, id)), stored: r.stored, out: r.out, skipped };
}
const thin = (a, n) => (a.length <= n ? a : a.filter((_, i) => i % Math.ceil(a.length / n) === 0 || i === a.length - 1));
/** สรุปหนึ่งชุด: ช่วงที่นอกเกณฑ์ และช่วงที่ข้อมูลขาดภายในเวลาขนส่ง */
function summary(points, range, from, to, gapH) {
  const p = [...points].sort((a, z) => new Date(a.at) - new Date(z.at)); const outs = []; for (const x of p) { const bad1 = outOf(range, x.t); const o = outs[outs.length - 1]; if (bad1 && (!o || o.done)) outs.push({ from: x.at, to: x.at, worst: x.t }); else if (bad1) { o.to = x.at; if (Math.max(x.t - range.max, range.min - x.t) > Math.max(o.worst - range.max, range.min - o.worst)) o.worst = x.t; } else if (o) o.done = true; }
  const gaps = []; let gapMs = 0; if (from) { const marks = [new Date(from), ...p.map((x) => new Date(x.at)).filter((d) => d > new Date(from) && d < new Date(to)), new Date(to)]; for (let i = 1; i < marks.length; i += 1) if (marks[i] - marks[i - 1] > gapH * HOUR) { gaps.push({ from: marks[i - 1], to: marks[i], hours: Math.round((marks[i] - marks[i - 1]) / 36e4) / 10 }); gapMs += marks[i] - marks[i - 1]; } }
  const span = from ? new Date(to) - new Date(from) : 0; return { count: p.length, min: p.length ? Math.min(...p.map((x) => x.t)) : null, max: p.length ? Math.max(...p.map((x) => x.t)) : null, last: p[p.length - 1] || null, outs: outs.map(({ done: _d, ...o }) => o), gaps, covered: span > 0 ? Math.max(0, Math.round(100 * (1 - gapMs / span))) : null, points: thin(p, 160).map((x) => [x.at, x.t]) };
}
async function tempView(c, s, items, legs, boxes) {
  const range = rangeOf(items); if (!range) return null; const rows = (await c.query('SELECT container_id, at, temp_c::float8 AS t FROM multimodal.temp_reading WHERE shipment_id = $1 ORDER BY at', [s.shipment_id])).rows;
  const road = (await c.query(`SELECT t.container_id, e.created_at AS at, e.temp_c::float8 AS t FROM multimodal.leg_truck t JOIN multimodal.leg l USING (leg_id) JOIN procurement.transport_job_event e USING (job_id) WHERE l.shipment_id = $1 AND l.live AND e.temp_c IS NOT NULL`, [s.shipment_id])).rows; const all = [...rows, ...road];
  const starts = legs.map((l) => l.actual_start).filter(Boolean); const from = starts.length ? new Date(Math.min(...starts.map((d) => new Date(d)))) : null; const last = legs.length && legs.every((l) => l.actual_end) ? new Date(Math.max(...legs.map((l) => new Date(l.actual_end)))) : new Date(); const gapH = await gapHours(c); const keys = boxes.length ? boxes.map((b) => [b.container_id, b.iso_number]) : []; if (!boxes.length || all.some((r) => !r.container_id)) keys.push([null, null]);
  return { range, gap_hours: gapH, series: keys.map(([k, no]) => ({ container_id: k, container_no: no, ...summary(all.filter((r) => (r.container_id || null) === k), range, k === null && boxes.length ? null : from, last, gapH) })) };
}

// ================================================================= เส้นเวลา
async function timeline(c, s, legs) {
  const by = new Map(legs.map((l) => [l.leg_id, l])); const out = []; const box = new Map((await c.query('SELECT container_id, iso_number FROM multimodal.container WHERE shipment_id = $1', [s.shipment_id])).rows.map((x) => [x.container_id, x.iso_number]));
  for (const e of (await c.query('SELECT * FROM multimodal.track_event WHERE shipment_id = $1 ORDER BY event_time DESC, event_id DESC LIMIT 400', [s.shipment_id])).rows) out.push({ at: e.event_time, received_at: e.received_at, title: CODES[e.code] || e.code, leg_seq: by.has(e.leg_id) ? by.get(e.leg_id).seq : null, container_no: box.get(e.container_id) || null, place: e.place, eta: e.eta, note: e.note, source: e.source_kind, source_th: SRC_TH[e.source_kind] + (e.source_kind === 'csv' ? ` ${e.source.slice(4)}` : ''), effect: e.effect, effect_th: EFFECT_TH[e.effect], reason: e.effect_note });
  for (const e of (await c.query(`SELECT action, detail, actor, created_at FROM multimodal.shipment_event WHERE shipment_id = $1 AND action IN ('booking_confirmed', 'leg_status', 'container_moved', 'customs_export', 'customs_import', 'received') ORDER BY event_id DESC LIMIT 400`, [s.shipment_id])).rows) {
    const d = e.detail || {}; if (e.action === 'leg_status' && (d.source === 'track' || !['PICKED_UP', 'IN_TRANSIT', 'HANDED_OVER', 'FAILED'].includes(d.to))) continue; // eslint-disable-line no-continue
    const src = d.source === 'truck' ? 'truck' : e.actor === 'system' ? 'system' : 'manual'; out.push({ at: d.at || e.created_at, received_at: e.created_at, leg_seq: e.action === 'leg_status' ? d.seq : null, container_no: e.action === 'container_moved' ? d.iso_number : null, place: null, eta: null, note: e.action === 'booking_confirmed' ? `${d.carrier} ${d.ref}` : d.receiver ? `ผู้รับมอบ ${d.receiver}` : d.reason || null, source: src, source_th: SRC_TH[src], effect: null, effect_th: null, reason: null, title: { booking_confirmed: 'ยืนยันระวาง', leg_status: `ช่วงที่ ${d.seq} ${LEG_TH[d.to]}`, container_moved: (MOVES.find(([k]) => k === d.event) || [])[1], customs_export: `พิธีการขาออก: ${CUSTOMS[d.status]}`, customs_import: `พิธีการขาเข้า: ${CUSTOMS[d.status]}`, received: 'ผู้ว่าจ้างยืนยันรับสินค้า' }[e.action] });
  }
  out.sort((a, z) => new Date(z.at) - new Date(a.at) || new Date(z.received_at) - new Date(a.received_at)); const newest = [...out].sort((a, z) => new Date(z.received_at) - new Date(a.received_at))[0]; return { rows: out, last_update: newest ? { at: newest.received_at, source_th: newest.source_th } : null };
}
const watches = async (c, id) => (await c.query(`SELECT w.kind, w.opened_at, w.closed_at, w.detail, x.iso_number AS container_no, l.seq AS leg_seq FROM multimodal.watch w LEFT JOIN multimodal.container x USING (container_id) LEFT JOIN multimodal.leg l ON l.leg_id = w.leg_id WHERE w.shipment_id = $1 ORDER BY w.closed_at IS NOT NULL, w.opened_at DESC LIMIT 60`, [id])).rows.map((w) => ({ ...w, kind_th: WATCH_TH[w.kind] }));

/** งานเบื้องหลัง: ช่วงที่ช้ากว่าแผน และตู้ที่ไม่มีค่าอุณหภูมิ */
async function tick(c) {
  if (!(await ready(c))) return 0; let n = 0; const S = 'SELECT s.*, q.org_id AS forwarder_id FROM multimodal.shipment s JOIN multimodal.quote q ON q.quote_id = s.chosen_quote_id WHERE s.shipment_id = $1 FOR UPDATE OF s SKIP LOCKED';
  await c.query(`UPDATE multimodal.watch w SET closed_at = GREATEST(w.opened_at, now()) FROM multimodal.leg l, multimodal.shipment s WHERE w.kind = 'late' AND w.closed_at IS NULL AND l.leg_id = w.leg_id AND s.shipment_id = w.shipment_id AND (NOT l.live OR l.status = 'HANDED_OVER' OR l.planned_end > now() OR s.status IN ('CANCELLED', 'CLOSED'))`);
  await c.query(`UPDATE multimodal.watch w SET closed_at = GREATEST(w.opened_at, now()) FROM multimodal.shipment s WHERE s.shipment_id = w.shipment_id AND w.closed_at IS NULL AND s.status IN ('CANCELLED', 'CLOSED')`);
  await c.query(`UPDATE multimodal.watch w SET closed_at = GREATEST(w.opened_at, now()) WHERE w.kind = 'temp_gap' AND w.closed_at IS NULL AND EXISTS (SELECT 1 FROM multimodal.leg_truck t JOIN multimodal.leg l USING (leg_id) JOIN procurement.transport_job_event e USING (job_id) WHERE l.shipment_id = w.shipment_id AND e.temp_c IS NOT NULL AND e.created_at > w.opened_at AND e.created_at > now() - interval '1 hour' AND (w.container_id IS NULL OR t.container_id = w.container_id))`);
  /* eslint-disable no-await-in-loop, no-continue */
  for (const l of (await c.query(`SELECT l.* FROM multimodal.leg l JOIN multimodal.shipment s USING (shipment_id) WHERE l.live AND l.status <> 'HANDED_OVER' AND l.planned_end < now() AND s.status = ANY ($1) AND NOT EXISTS (SELECT 1 FROM multimodal.watch w WHERE w.leg_id = l.leg_id AND w.kind = 'late' AND w.closed_at IS NULL) LIMIT 200`, [WORKING])).rows) {
    const s = (await c.query(S, [l.shipment_id])).rows[0]; if (!s) continue; if (await openWatch(c, s, 'late', { leg: l.leg_id, at: l.planned_end, detail: { seq: l.seq } })) { await both(c, s, `ช่วงที่ ${l.seq} ช้ากว่าแผน`, `${l.origin.place} → ${l.destination.place} แผนถึง ${thTime(l.planned_end)}`); n += 1; }
  }
  const gap = await gapHours(c); // ของคุมอุณหภูมิที่กำลังเดินทาง: เวลาล่าสุดที่มีค่า (รวมค่าจากงานรถ) หรือเวลาเริ่มช่วง
  const rows = (await c.query(`SELECT s.shipment_id, x.container_id, x.iso_number, GREATEST((SELECT max(r.at) FROM multimodal.temp_reading r WHERE r.shipment_id = s.shipment_id AND (r.container_id = x.container_id OR x.container_id IS NULL)), (SELECT max(e.created_at) FROM multimodal.leg_truck t JOIN multimodal.leg k USING (leg_id) JOIN procurement.transport_job_event e USING (job_id) WHERE k.shipment_id = s.shipment_id AND e.temp_c IS NOT NULL AND (t.container_id = x.container_id OR x.container_id IS NULL)), (SELECT min(k.actual_start) FROM multimodal.leg k WHERE k.shipment_id = s.shipment_id AND k.live)) AS last
      FROM multimodal.shipment s LEFT JOIN multimodal.container x ON x.shipment_id = s.shipment_id AND x.live WHERE s.status IN ('IN_TRANSIT', 'EXCEPTION') AND EXISTS (SELECT 1 FROM multimodal.cargo_item i WHERE i.shipment_id = s.shipment_id AND i.temp_min IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM multimodal.watch w WHERE w.shipment_id = s.shipment_id AND w.kind = 'temp_gap' AND w.closed_at IS NULL AND w.container_id IS NOT DISTINCT FROM x.container_id) LIMIT 500`)).rows;
  for (const r of rows.filter((x) => x.last && Date.now() - new Date(x.last) > gap * HOUR)) { const s = (await c.query(S, [r.shipment_id])).rows[0]; if (!s) continue; if (await openWatch(c, s, 'temp_gap', { box: r.container_id, at: r.last, detail: { container: r.iso_number, hours: gap } })) { await both(c, s, 'ไม่ได้รับค่าอุณหภูมิ', `${r.iso_number ? `ตู้ ${r.iso_number} ` : ''}ไม่มีข้อมูลตั้งแต่ ${thTime(r.last)}`); n += 1; } }
  /* eslint-enable no-await-in-loop, no-continue */
  return n;
}
module.exports = { CODES, SRC_TH, WATCH_TH, ready, need, clean, readCsv, ingest, add, find, batch, csvEvents, apiEvents, rangeOf, addTemps, temps, summary, tempView, timeline, watches, tick, reload, other, isUuid };
