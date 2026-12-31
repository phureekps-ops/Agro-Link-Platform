/**
 * ใบส่งของของคิวรถ — มหาชัย ช่วง 1 (db/grant_queue_bills_mh1.sql)
 *   ลูกค้าเดิมของคิวไม่ต้องมีบัญชี: คิวเขียนใบส่งของเอง → รวมหลายใบขึ้นรถหนึ่งคัน → คนขับใช้ลิงก์ → ผู้รับดูรถจากลิงก์โดยไม่ต้องสมัคร
 *   ใบ     draft → confirmed → assigned (อยู่ในเที่ยว) → out (รถออกแล้ว) → delivered → closed · failed → ส่งใหม่หรือ returned · cancelled
 *   เที่ยว   planned → out → done · รถที่อยู่ในคิวใช้ปฏิทินรถเดิม จึงไม่ซ้อนกับงานอื่น · น้ำหนักเกินที่รถรับได้ = ใส่ไม่ได้
 *   ส่งไม่ครบหรือส่งไม่ได้ ต้องบอกเหตุผล และปิดได้เมื่อบันทึกว่าตกลงกันอย่างไร
 * ไม่มีค่าธรรมเนียม AgroLink · AgroLink ไม่ถือเงินค่าส่ง · ทุกคำสั่งกรองด้วยเจ้าของคิว จึงไม่เห็นงานหรือลูกค้าของคิวอื่น
 */
const crypto = require('crypto');
const FB = require('./fleetBooking');
const RD = require('./roadDistance');
const SMS = require('./sms');
const WP = require('./workProof');
const M = require('./marketCore');
const NT = require('./queueNotice');
const QR = require('./queueReturn');
const PG = require('./queueProgram');
const QL = require('./queueSlip');
const { PROVINCES } = require('./logisticsCommon');

const { fail, bad, str, isUuid, text, num } = M;
const DAY = 864e5; const LINK_DAYS = 30; const AFTER_DAYS = 7; const MAX_LINKS = 20; const LOC_MIN_SEC = 15; const LOC_MAX_ACC = 2000; const STALE_MS = 5 * 60e3;
const PHONE_RE = /^\+?[0-9]{9,12}$/; const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/; const TEMPS = ['normal', 'chilled', 'frozen'];
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex'); const newToken = () => crypto.randomBytes(24).toString('base64url');
const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
let on = false;
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('logistics.queue_bill') IS NOT NULL AS ok`)).rows[0].ok; return on; };
const need = async (c) => { if (!(await ready(c))) fail(503, 'queue_bill_not_ready'); };

// ------------------------------------------------------------------ คิวและสิทธิ์
const QUEUES = `SELECT q.queue_id, q.name, q.hub_name, q.province, q.dest_provinces, q.contact_name, q.contact_phone, q.status, COALESCE(a.open, false) AS open
   FROM logistics.truck_queue q LEFT JOIN logistics.queue_bill_access a USING (queue_id) WHERE q.owner_org_id = $1 AND q.status IN ('active', 'paused')`;
async function queueOf(c, me, id) {
  const q = isUuid(id) ? (await c.query(`${QUEUES} AND q.queue_id = $2`, [me, id])).rows[0] : null; if (!q) fail(404, 'queue_not_found'); if (!q.open) fail(403, 'queue_bill_closed'); return q;
}
const BILL = `SELECT b.*, b.kg::float8 AS kg, b.freight::float8 AS freight FROM logistics.queue_bill b JOIN logistics.truck_queue q USING (queue_id)`;
async function billOf(c, me, id, lock = true) {
  const b = isUuid(id) ? (await c.query(`${BILL} WHERE b.bill_id = $1 AND q.owner_org_id = $2${lock ? ' FOR UPDATE OF b' : ''}`, [id, me])).rows[0] : null; if (!b) fail(404, 'bill_not_found'); if (lock) await queueOf(c, me, b.queue_id); return b;
}
const TRIP = `SELECT t.*, t.capacity_kg::float8 AS capacity_kg FROM logistics.queue_trip t JOIN logistics.truck_queue q USING (queue_id)`;
async function tripOf(c, me, id, lock = true) {
  const t = isUuid(id) ? (await c.query(`${TRIP} WHERE t.trip_id = $1 AND q.owner_org_id = $2${lock ? ' FOR UPDATE OF t' : ''}`, [id, me])).rows[0] : null; if (!t) fail(404, 'trip_not_found'); if (lock) await queueOf(c, me, t.queue_id); return t;
}
const say = (c, id, kind, actor, note = null) => c.query('INSERT INTO logistics.queue_bill_event (bill_id, kind, note, actor) VALUES ($1, $2, $3, $4)', [id, kind, note ? String(note).slice(0, 500) : null, actor]);
const put = async (c, b, sql, args = []) => { const r = (await c.query(`UPDATE logistics.queue_bill SET ${sql}, version = version + 1, updated_at = now() WHERE bill_id = $1 RETURNING *, kg::float8 AS kg, freight::float8 AS freight`, [b.bill_id, ...args])).rows[0]; Object.assign(b, r); return b; };
const from = (b, list) => { if (!list.includes(b.status)) fail(409, 'wrong_status', { status: b.status }); };
const fresh = (b, v) => { if (v !== undefined && v !== null && v !== '' && Number(v) !== b.version) fail(409, 'changed_by_other', { version: b.version }); };
const phone = (v, f) => { const p = str(v).replace(/[\s-]/g, ''); if (!PHONE_RE.test(p)) bad(f); return p; };
const when = (v, f) => { if (v === undefined || v === null || v === '') return null; const m = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(str(v)); const d = m ? new Date(`${m[0]}:00+07:00`) : null; if (!d || Number.isNaN(d.getTime())) bad(f); return d; };

// ------------------------------------------------------------------ เขียนใบ
function readBill(b, q) {
  const who = { sender_phone: phone(b.sender_phone, 'sender_phone'), sender_name: text(b.sender_name, 'sender_name', 2, 120), receiver_phone: phone(b.receiver_phone, 'receiver_phone'), receiver_name: text(b.receiver_name, 'receiver_name', 2, 120), receiver_address: text(b.receiver_address, 'receiver_address', 2, 300) }; const province = str(b.province); if (!PROVINCES.includes(province)) bad('province'); if (q.dest_provinces.length && !q.dest_provinces.includes(province)) fail(400, 'province_not_served', { province });
  const pt = str(b.lat) || str(b.lng) ? RD.cleanPoint(b) : null; if ((str(b.lat) || str(b.lng)) && !pt) bad('lat'); const temp = str(b.temp) || 'chilled'; if (!TEMPS.includes(temp)) bad('temp'); const payer = str(b.payer) || 'receiver'; if (!['sender', 'receiver'].includes(payer)) bad('payer');
  const a = when(b.due_from, 'due_from'); const z = when(b.due_to, 'due_to'); if (a && z && z < a) bad('due_to');
  return { ...who, province, lat: pt ? pt.lat : null, lng: pt ? pt.lng : null,
    goods: text(b.goods, 'goods', 2, 300), boxes: num(b.boxes, 'boxes', { min: 1, max: 1e4, dp: 0 }), kg: num(b.kg, 'kg', { above: true, dp: 2, max: 6e4 }), temp, due_from: a, due_to: z, freight: num(b.freight, 'freight', { min: 0, dp: 2, max: 1e7, required: false }), payer, note: text(b.note, 'note', 0, 300) };
}
const COLS = ['sender_name', 'sender_phone', 'receiver_name', 'receiver_phone', 'receiver_address', 'province', 'lat', 'lng', 'goods', 'boxes', 'kg', 'temp', 'due_from', 'due_to', 'freight', 'payer', 'note'];
/** เพิ่มใบหนึ่งใบ · คืน undefined เมื่อ request_id นี้มีใบแล้ว */
async function insertBill(c, queueId, rid, go, v, actor) {
  const no = `QB-${new Date(Date.now() + 7 * 3600e3).toISOString().slice(2, 7).replace('-', '')}-`;
  return (await c.query(`INSERT INTO logistics.queue_bill (bill_no, queue_id, request_id, status, confirmed_at, created_by, ${COLS.join(', ')}) VALUES ($1 || lpad(nextval('logistics.queue_bill_seq')::text, 6, '0'), $2, $3, $4, CASE WHEN $4 = 'confirmed' THEN now() END, $5, ${COLS.map((_, i) => `$${i + 6}`).join(', ')}) ON CONFLICT (queue_id, request_id) DO NOTHING RETURNING bill_id, bill_no`,
    [no, queueId, rid, go ? 'confirmed' : 'draft', actor, ...COLS.map((k) => v[k] ?? null)])).rows[0];
}
async function create(c, me, b, actor) {
  await need(c); const q = await queueOf(c, me, b.queue_id); if (q.status !== 'active') fail(409, 'queue_paused'); const rid = str(b.request_id); if (rid.length < 8 || rid.length > 80) bad('request_id'); const v = readBill(b, q); const go = b.confirm === true; if (go && v.freight === null) bad('freight');
  const r = await insertBill(c, q.queue_id, rid, go, v, actor);
  if (!r) return (await c.query('SELECT bill_id FROM logistics.queue_bill WHERE queue_id = $1 AND request_id = $2', [q.queue_id, rid])).rows[0].bill_id; // กดซ้ำได้ใบเดิม
  if (str(b.slip_id)) { const s = await QL.claim(c, q.queue_id, str(b.slip_id), r.bill_id); await say(c, r.bill_id, 'slip', actor, `รหัส ${s.code}${s.boxes !== v.boxes ? ` · ผู้ขายแจ้ง ${s.boxes} กล่อง คิวนับได้ ${v.boxes}` : ''}`); } // ใบแปะกล่องของผู้ขาย (lib/queueSlip.js)
  await say(c, r.bill_id, go ? 'confirmed' : 'draft', actor, go ? `ค่าส่ง ${v.freight} บาท` : null); return r.bill_id;
}
async function edit(c, me, id, b, actor) {
  await need(c); const x = await billOf(c, me, id); from(x, ['draft', 'confirmed']); fresh(x, b.version); const v = readBill(b, await queueOf(c, me, x.queue_id)); if (x.status === 'confirmed' && v.freight === null) bad('freight'); if (x.freight_got_at && v.freight !== x.freight) fail(409, 'freight_locked');
  const same = (k) => (v[k] instanceof Date || x[k] instanceof Date ? new Date(v[k] || 0).getTime() === new Date(x[k] || 0).getTime() : v[k] === x[k]); const diff = COLS.filter((k) => !same(k)); if (!diff.length) return;
  await put(c, x, COLS.map((k, i) => `${k} = $${i + 2}`).join(', '), COLS.map((k) => v[k])); await say(c, x.bill_id, 'edited', actor, diff.includes('freight') ? `แก้ ${diff.join(', ')} · ค่าส่งเป็น ${v.freight} บาท` : `แก้ ${diff.join(', ')}`);
}

// ------------------------------------------------------------------ ปิดงาน
/** ส่งถึงแล้ว ไม่มีเรื่องค้าง และได้ค่าส่งแล้ว = ปิดเอง */
async function closeIf(c, b, actor) { if (b.status === 'delivered' && (!b.problem || b.resolution) && (b.freight === 0 || b.freight_got_at)) { await put(c, b, `status = 'closed', closed_at = now()`); await say(c, b.bill_id, 'closed', actor); } }
const shorten = (c, id) => c.query(`UPDATE logistics.queue_bill_link SET expires_at = LEAST(expires_at, now() + make_interval(days => ${AFTER_DAYS})) WHERE bill_id = $1 AND revoked_at IS NULL`, [id]);
async function tripDone(c, id) { if (id) await c.query(`UPDATE logistics.queue_trip SET status = 'done', done_at = now(), updated_at = now() WHERE trip_id = $1 AND status = 'out' AND NOT EXISTS (SELECT 1 FROM logistics.queue_bill WHERE trip_id = $1 AND status = 'out')`, [id]); }
/** ส่งถึงหรือส่งไม่ได้ — คนขับกดจากลิงก์ หรือคิวบันทึกแทน */
async function deliver(c, b, x, actor) {
  if (['delivered', 'closed'].includes(b.status) && b.delivered_at) return; // กดซ้ำเพราะสัญญาณหลุด
  from(b, ['out']); const n = num(x.boxes ?? b.boxes, 'boxes', { min: 0, max: b.boxes, dp: 0 }); if (!n) bad('boxes'); const who = text(x.received_by, 'received_by', 2, 120); const why = text(x.problem, 'problem', 0, 300) || null; if (why && why.length < 3) bad('problem'); if (n < b.boxes && !why) bad('problem'); const files = WP.readFiles(x.files);
  await put(c, b, `status = 'delivered', boxes_delivered = $2, delivered_to = $3, delivered_at = now(), problem = $4`, [n, who, why]); if (files.length) await WP.saveFiles(c, 'queue_bill', b.bill_id, files, actor);
  await say(c, b.bill_id, 'delivered', actor, `${n} จาก ${b.boxes} กล่อง ผู้รับ ${who}${why ? ` · ${why}` : ''}`); await NT.note(c, b, 'delivered'); if (x.money === true && !b.freight_got_at && b.payer === 'receiver') await gotMoney(c, b, actor); await shorten(c, b.bill_id); await tripDone(c, b.trip_id); await NT.next(c, b.trip_id); await closeIf(c, b, actor);
}
async function failed(c, b, x, actor) {
  if (b.status === 'failed') return; from(b, ['out']); const why = text(x.reason, 'reason', 3, 300); const files = WP.readFiles(x.files); await put(c, b, `status = 'failed', problem = $2`, [why]); if (files.length) await WP.saveFiles(c, 'queue_bill', b.bill_id, files, actor); await say(c, b.bill_id, 'failed', actor, why); await NT.note(c, b, 'failed'); await tripDone(c, b.trip_id); await NT.next(c, b.trip_id);
}
const gotMoney = async (c, b, actor) => { await put(c, b, 'freight_got_at = now()'); await say(c, b.bill_id, 'money', actor, `${b.freight} บาท`); };
async function act(c, me, id, what, x, actor) {
  await need(c); const b = await billOf(c, me, id); if (!['deliver', 'fail', 'money'].includes(what)) fresh(b, x.version);
  if (what === 'confirm') { if (b.status === 'confirmed') return; from(b, ['draft']); if (b.freight === null) bad('freight'); await put(c, b, `status = 'confirmed', confirmed_at = now()`); await say(c, id, 'confirmed', actor, `ค่าส่ง ${b.freight} บาท`); return; }
  if (what === 'cancel') { from(b, ['draft', 'confirmed']); const why = text(x.reason, 'reason', 3, 300); await put(c, b, `status = 'cancelled'`); await say(c, id, 'cancelled', actor, why); await shorten(c, id); await require('./shopShip').billCancelled(c, b, why); return; } // eslint-disable-line global-require
  if (what === 'money') { if (['draft', 'cancelled', 'returned'].includes(b.status)) fail(409, 'wrong_status', { status: b.status }); if (b.freight_got_at) return; await gotMoney(c, b, actor); await closeIf(c, b, actor); return; }
  if (what === 'deliver') { await deliver(c, b, x, actor); return; } if (what === 'fail') { await failed(c, b, x, actor); return; }
  if (what === 'resolve') { from(b, ['delivered']); if (!b.problem) fail(409, 'no_problem'); const r = text(x.resolution, 'resolution', 3, 300); const f = num(x.freight, 'freight', { min: 0, dp: 2, max: 1e7, required: false }); if (f !== null && f !== b.freight && b.freight_got_at) fail(409, 'freight_locked');
    await put(c, b, 'resolution = $2, freight = COALESCE($3, freight)', [r, f]); await say(c, id, 'resolved', actor, `${r}${f !== null ? ` · ค่าส่ง ${f} บาท` : ''}`); await closeIf(c, b, actor); return; }
  if (what === 'again') { from(b, ['failed']); await put(c, b, `status = 'confirmed', trip_id = NULL, seq = NULL, problem = NULL`); await say(c, id, 'again', actor); return; }
  if (what === 'back') { from(b, ['failed']); const r = text(x.resolution, 'resolution', 3, 300); await put(c, b, `status = 'returned', resolution = $2`, [r]); await say(c, id, 'returned', actor, r); await shorten(c, id); return; }
  if (what === 'revoke') { await NT.stopBill(c, id); const r = await c.query('UPDATE logistics.queue_bill_link SET revoked_at = now() WHERE bill_id = $1 AND revoked_at IS NULL', [id]); if (r.rowCount) await say(c, id, 'link_revoked', actor, `${r.rowCount} ลิงก์`); return; }
  fail(404, 'action_not_found');
}
/** ออกลิงก์ติดตามใหม่ · ค่าจริงคืนครั้งเดียว ฐานข้อมูลเก็บเฉพาะค่าแฮช */
async function link(c, me, id, x, actor) {
  await need(c); const b = await billOf(c, me, id); if (['draft', 'cancelled', 'returned'].includes(b.status)) fail(409, 'wrong_status', { status: b.status }); const via = str(x.via); if (!['line', 'sms', 'copy'].includes(via)) bad('via');
  if ((await c.query('SELECT count(*)::int AS n FROM logistics.queue_bill_link WHERE bill_id = $1 AND created_by <> \'system\' AND revoked_at IS NULL AND expires_at > now()', [id])).rows[0].n >= MAX_LINKS) fail(409, 'too_many_links', { max: MAX_LINKS });
  const token = newToken(); const end = Math.min(Date.now() + LINK_DAYS * DAY, b.delivered_at ? new Date(b.delivered_at).getTime() + AFTER_DAYS * DAY : Infinity); if (end <= Date.now()) fail(409, 'link_over');
  await c.query('INSERT INTO logistics.queue_bill_link (bill_id, token_hash, via, expires_at, created_by) VALUES ($1, $2, $3, $4, $5)', [id, hash(token), via, new Date(end), actor]); await say(c, id, 'link', actor, via); return { token, expires_at: new Date(end), bill_no: b.bill_no, receiver_phone: b.receiver_phone };
}

// ------------------------------------------------------------------ เที่ยวรถ
const kgOf = async (c, tripId) => (await c.query(`SELECT COALESCE(sum(kg), 0)::float8 AS kg FROM logistics.queue_bill WHERE trip_id = $1`, [tripId])).rows[0].kg;
/** ใส่ใบขึ้นรถ: ล็อกเที่ยวก่อนใบเสมอ · เกินน้ำหนัก = ไม่ใส่เลยสักใบ */
async function add(c, me, t, ids, actor) {
  if (t.status !== 'planned') fail(409, 'trip_left', { status: t.status }); const list = Array.isArray(ids) ? [...new Set(ids.map(str))].sort() : []; if (!list.length || list.length > 200 || !list.every(isUuid)) bad('bill_ids');
  const rows = (await c.query(`${BILL} WHERE b.bill_id = ANY($1::uuid[]) AND b.queue_id = $2 AND q.owner_org_id = $3 ORDER BY b.bill_id FOR UPDATE OF b`, [list, t.queue_id, me])).rows; if (rows.length !== list.length) fail(404, 'bill_not_found');
  const wrong = rows.find((b) => b.status !== 'confirmed'); if (wrong) fail(409, 'wrong_status', { status: wrong.status, bill_no: wrong.bill_no }); const now = await kgOf(c, t.trip_id); const more = rows.reduce((n, b) => n + b.kg, 0);
  if (t.capacity_kg !== null && now + more > t.capacity_kg) fail(409, 'over_capacity', { capacity_kg: t.capacity_kg, kg: cents(now + more) }); let seq = (await c.query('SELECT COALESCE(max(seq), 0)::int AS n FROM logistics.queue_bill WHERE trip_id = $1', [t.trip_id])).rows[0].n;
  for (const id of list.map((k) => rows.find((b) => b.bill_id === k)).sort((a, b) => a.province.localeCompare(b.province, 'th') || a.created_at - b.created_at)) { seq += 1; await put(c, id, `status = 'assigned', trip_id = $2, seq = $3`, [t.trip_id, seq]); await say(c, id.bill_id, 'assigned', actor, `${t.trip_no} รถ ${t.plate}`); } // eslint-disable-line no-await-in-loop
}
async function newTrip(c, me, b, actor) {
  await need(c); const q = await queueOf(c, me, b.queue_id); const start = when(b.start_at, 'start_at'); const end = when(b.end_at, 'end_at'); if (!start) bad('start_at'); if (!end || end <= start) bad('end_at'); if (end - start > 7 * DAY) bad('end_at'); if (start < Date.now() - DAY) bad('start_at');
  let v = { member_id: null, org_id: null, carrier_vehicle_id: null, plate: null, driver: null, phone: null, cap: null };
  if (str(b.member_id)) {
    const m = isUuid(b.member_id) ? (await c.query(`SELECT m.member_id, m.org_id, m.carrier_vehicle_id, m.contact_phone, m.status, v.license_plate, v.plate_province, v.status AS vehicle_status, v.review_status, v.capacity_ton::float8 AS ton, d.full_name, d.phone FROM logistics.truck_queue_member m JOIN logistics.carrier_vehicle v USING (carrier_vehicle_id) LEFT JOIN logistics.carrier_driver d ON d.driver_id = m.driver_id WHERE m.member_id = $1 AND m.queue_id = $2`, [b.member_id, q.queue_id])).rows[0] : null;
    if (!m) fail(404, 'truck_not_found'); if (m.status !== 'active' || m.vehicle_status !== 'active' || m.review_status === 'suspended') fail(409, 'truck_not_active'); await FB.lockKeys(c, m.carrier_vehicle_id, null);
    v = { member_id: m.member_id, org_id: m.org_id, carrier_vehicle_id: m.carrier_vehicle_id, plate: [m.license_plate, m.plate_province].filter(Boolean).join(' '), driver: m.full_name, phone: m.phone || m.contact_phone, cap: m.ton > 0 ? m.ton * 1000 : null };
  } else v.plate = text(b.plate, 'plate', 2, 60);
  const name = text(b.driver_name, 'driver_name', 0, 120) || v.driver; if (name && name.length < 2) bad('driver_name'); const tel = str(b.driver_phone) ? phone(b.driver_phone, 'driver_phone') : v.phone; const cap = num(b.capacity_kg, 'capacity_kg', { above: true, dp: 2, max: 6e4, required: false }) ?? v.cap;
  if (!v.member_id && (await c.query(`SELECT 1 FROM logistics.queue_trip WHERE queue_id = $1 AND replace(plate, ' ', '') = replace($2, ' ', '') AND status IN ('planned', 'out') AND plan_start_at < $4 AND plan_end_at > $3`, [q.queue_id, v.plate, start, end])).rowCount) fail(409, 'time_conflict', { detail: 'รถทะเบียนนี้มีเที่ยวอื่นของคิวในช่วงเวลาเดียวกัน' });
  const no = `QT-${new Date(Date.now() + 7 * 3600e3).toISOString().slice(2, 7).replace('-', '')}-`;
  const t = (await c.query(`INSERT INTO logistics.queue_trip (trip_no, queue_id, member_id, org_id, carrier_vehicle_id, plate, driver_name, driver_phone, capacity_kg, plan_start_at, plan_end_at, note, created_by) VALUES ($1 || lpad(nextval('logistics.queue_trip_seq')::text, 5, '0'), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *, capacity_kg::float8 AS capacity_kg`,
    [no, q.queue_id, v.member_id, v.org_id, v.carrier_vehicle_id, v.plate, name || null, tel || null, cap, start, end, text(b.note, 'note', 0, 300) || null, actor])).rows[0];
  await add(c, me, t, b.bill_ids, actor); return t.trip_id;
}
/** ออกรถ: loaded = ใบที่ขึ้นรถจริง · ใบที่ไม่ได้ขึ้นกลับไปรอจัดรถ */
async function depart(c, t, loaded, actor) {
  if (t.status === 'out') return; if (t.status !== 'planned') fail(409, 'trip_left', { status: t.status }); const rows = (await c.query(`${BILL} WHERE b.trip_id = $1 AND b.status = 'assigned' ORDER BY b.bill_id FOR UPDATE OF b`, [t.trip_id])).rows; const go = Array.isArray(loaded) ? rows.filter((b) => loaded.includes(b.bill_id)) : rows; if (!go.length) fail(409, 'nothing_loaded');
  await c.query(`UPDATE logistics.queue_trip SET status = 'out', departed_at = now(), updated_at = now() WHERE trip_id = $1`, [t.trip_id]);
  for (const b of rows) { if (go.includes(b)) { await put(c, b, `status = 'out'`); await say(c, b.bill_id, 'out', actor, `รถ ${t.plate}`); await NT.note(c, b, 'out'); } else { await put(c, b, `status = 'confirmed', trip_id = NULL, seq = NULL`); await say(c, b.bill_id, 'left_behind', actor, `ไม่ได้ขึ้นรถ ${t.plate}`); } } // eslint-disable-line no-await-in-loop
}
async function tripAct(c, me, id, what, x, actor) {
  await need(c); const t = await tripOf(c, me, id);
  if (what === 'add') { await add(c, me, t, x.bill_ids, actor); return null; }
  if (what === 'remove') { if (t.status !== 'planned') fail(409, 'trip_left', { status: t.status }); const b = await billOf(c, me, x.bill_id); if (b.trip_id !== t.trip_id) fail(404, 'bill_not_found'); from(b, ['assigned']); await put(c, b, `status = 'confirmed', trip_id = NULL, seq = NULL`); await say(c, b.bill_id, 'removed', actor, t.trip_no); return null; }
  if (what === 'depart') { await depart(c, t, x.bill_ids, actor); return null; }
  if (what === 'cancel') { if (t.status !== 'planned') fail(409, 'trip_left', { status: t.status }); const rows = (await c.query(`${BILL} WHERE b.trip_id = $1 ORDER BY b.bill_id FOR UPDATE OF b`, [t.trip_id])).rows; for (const b of rows) { await put(c, b, `status = 'confirmed', trip_id = NULL, seq = NULL`); await say(c, b.bill_id, 'removed', actor, `ยกเลิกเที่ยว ${t.trip_no}`); } await c.query(`UPDATE logistics.queue_trip SET status = 'cancelled', driver_hash = NULL, updated_at = now() WHERE trip_id = $1`, [id]); return null; } // eslint-disable-line no-await-in-loop
  if (what === 'driver-link') { if (!['planned', 'out'].includes(t.status)) fail(409, 'trip_left', { status: t.status }); const token = newToken(); await c.query('UPDATE logistics.queue_trip SET driver_hash = $2, driver_opened_at = NULL, updated_at = now() WHERE trip_id = $1', [id, hash(token)]); return { token, driver_phone: t.driver_phone }; }
  return fail(404, 'action_not_found');
}

// ------------------------------------------------------------------ หน้าคิว
const list = (two) => `SELECT b.bill_id, b.bill_no, b.queue_id, b.status, b.sender_name, b.sender_phone, b.receiver_name, b.receiver_phone, b.receiver_address, b.province, b.lat, b.lng, b.goods, b.boxes, b.kg::float8 AS kg, b.temp, b.due_from, b.due_to, b.freight::float8 AS freight, b.payer, b.freight_got_at, b.note, b.trip_id, b.seq, b.boxes_delivered, b.delivered_to, b.delivered_at, b.problem, b.resolution, b.version, b.created_at, b.updated_at,
    (SELECT count(*)::int FROM logistics.queue_bill_link l WHERE l.bill_id = b.bill_id AND l.revoked_at IS NULL AND l.expires_at > now()) AS links, (SELECT max(l.opened_at) FROM logistics.queue_bill_link l WHERE l.bill_id = b.bill_id) AS link_opened_at${two ? `,
    EXISTS (SELECT 1 FROM logistics.queue_bill_watch w WHERE w.bill_id = b.bill_id AND w.stopped_at IS NULL) AS watched, (SELECT n.channel FROM logistics.queue_bill_notice n WHERE n.bill_id = b.bill_id AND n.trip_id = b.trip_id AND n.side = 'receiver' AND n.state = 'sent' ORDER BY n.done_at DESC LIMIT 1) AS told, EXISTS (SELECT 1 FROM logistics.queue_bill_notice n WHERE n.bill_id = b.bill_id AND n.trip_id = b.trip_id AND n.side = 'receiver' AND n.state = 'failed') AS tell_failed` : ''}
   FROM logistics.queue_bill b JOIN logistics.truck_queue q USING (queue_id) WHERE q.owner_org_id = $1`;
const hide = (rows, money) => (money ? rows : rows.map((b) => ({ ...b, freight: null })));
const where = (t) => (t.status === 'out' && t.last_located_at ? { lat: t.last_lat, lng: t.last_lng, at: t.last_located_at, stale: Date.now() - new Date(t.last_located_at).getTime() > STALE_MS } : null);
async function work(c, me, { money = true } = {}) {
  if (!(await ready(c))) return { ready: false, queues: [] }; const all = (await c.query(`${QUEUES} ORDER BY q.name`, [me])).rows; const queues = all.filter((q) => q.open); if (!queues.length) return { ready: true, queues: [], closed: all.map((q) => q.name) }; const ids = queues.map((q) => q.queue_id); if (await QR.ready(c)) { const back = (await c.query('SELECT queue_id FROM logistics.queue_bill_access WHERE returns AND queue_id = ANY($1::uuid[])', [ids])).rows.map((r) => r.queue_id); queues.forEach((q) => { q.returns = back.includes(q.queue_id); }); }
  const bills = hide((await c.query(`${list(await NT.ready(c))} AND b.queue_id = ANY($2::uuid[]) AND (b.status IN ('draft', 'confirmed', 'assigned', 'out', 'delivered', 'failed') OR (b.status = 'closed' AND b.updated_at > now() - interval '1 day')) ORDER BY b.province, b.created_at LIMIT 1000`, [me, ids])).rows, money);
  const trips = (await c.query(`SELECT t.trip_id, t.trip_no, t.queue_id, t.member_id, t.plate, t.driver_name, t.driver_phone, t.capacity_kg::float8 AS capacity_kg, t.plan_start_at, t.plan_end_at, t.status, t.departed_at, t.done_at, t.driver_hash IS NOT NULL AS has_driver_link, t.driver_opened_at, t.last_lat, t.last_lng, t.last_located_at, t.note FROM logistics.queue_trip t WHERE t.queue_id = ANY($1::uuid[]) AND (t.status IN ('planned', 'out') OR (t.status = 'done' AND t.done_at > now() - interval '1 day')) ORDER BY t.plan_start_at LIMIT 200`, [ids])).rows.map(({ last_lat: lat, last_lng: lng, ...t }) => ({ ...t, location: where({ ...t, last_lat: lat, last_lng: lng }) }));
  const trucks = (await c.query(`SELECT m.member_id, m.queue_id, m.state, m.busy_now, v.license_plate, v.plate_province, v.capacity_ton::float8 AS ton, v.is_refrigerated AS cold, d.full_name AS driver_name, COALESCE(d.phone, m.contact_phone) AS driver_phone FROM logistics.v_truck_queue_member m JOIN logistics.carrier_vehicle v USING (carrier_vehicle_id) LEFT JOIN logistics.carrier_driver d ON d.driver_id = m.driver_id WHERE m.queue_id = ANY($1::uuid[]) AND m.state IN ('active', 'unavailable') ORDER BY m.busy_now, v.license_plate LIMIT 1000`, [ids])).rows;
  return { ready: true, now: new Date(), slips: await QL.waiting(c, queues), ships: await require('./shopShip').forQueue(c, ids, money), queues, bills, trips, trucks, money };
}
async function one(c, me, id, { money = true } = {}) {
  await need(c); const b = isUuid(id) ? hide((await c.query(`${list(await NT.ready(c))} AND b.bill_id = $2`, [me, id])).rows, money)[0] : null; if (!b) fail(404, 'bill_not_found'); const files = await WP.filesOf(c, 'queue_bill', [id]);
  const events = (await c.query('SELECT kind, note, actor, created_at FROM logistics.queue_bill_event WHERE bill_id = $1 ORDER BY event_id', [id])).rows.map((e) => ({ ...e, note: money || !['confirmed', 'money', 'edited', 'resolved'].includes(e.kind) ? e.note : null, actor: undefined, by: e.actor === 'driver_link' ? 'คนขับ' : e.actor === 'system' ? 'ระบบ' : 'คิว' })); return { ...b, files: files(id), events };
}
const like = (v) => `%${str(v).slice(0, 60).replace(/[\\%_]/g, '\\$&')}%`;
async function search(c, me, q, { money = true } = {}) { await need(c); if (str(q).length < 3) bad('q'); return { bills: hide((await c.query(`${list(false)} AND (b.bill_no ILIKE $2 OR b.receiver_phone LIKE $2 OR b.sender_phone LIKE $2 OR b.receiver_name ILIKE $2 OR b.sender_name ILIKE $2) ORDER BY b.created_at DESC LIMIT 50`, [me, like(q)])).rows, money) }; }
/** รายชื่อที่คิวเคยเขียนใบไว้ — เฉพาะคิวนี้ */
async function contacts(c, me, queueId, side, q) {
  await need(c); const x = await queueOf(c, me, queueId); if (!['sender', 'receiver'].includes(side)) bad('side'); if (str(q).length < 3) return { contacts: [] }; const r = side === 'receiver';
  return { contacts: (await c.query(`SELECT * FROM (SELECT DISTINCT ON (${side}_phone${r ? ', receiver_address' : ''}) ${side}_name AS name, ${side}_phone AS phone${r ? ', receiver_address AS address, province, lat, lng' : ''}, created_at FROM logistics.queue_bill WHERE queue_id = $1 AND (${side}_phone LIKE $2 OR ${side}_name ILIKE $2) ORDER BY ${side}_phone${r ? ', receiver_address' : ''}, created_at DESC) z ORDER BY created_at DESC LIMIT 8`, [x.queue_id, like(q)])).rows.map(({ created_at: _d, ...k }) => k) };
}

// ------------------------------------------------------------------ รายงานของคิว
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
async function report(c, me, x) {
  await need(c); const f = str(x.from); const z = str(x.to); if (!M.isDate(f)) bad('from'); if (!M.isDate(z) || z < f || new Date(z) - new Date(f) > 366 * DAY) bad('to'); const qid = str(x.queue_id) ? (await queueOf(c, me, x.queue_id)).queue_id : null;
  const rows = (await c.query(`${list(false)} AND b.status <> 'draft' AND ($4::uuid IS NULL OR b.queue_id = $4) AND (b.created_at AT TIME ZONE 'Asia/Bangkok')::date BETWEEN $2::date AND $3::date ORDER BY b.created_at LIMIT 20000`, [me, f, z, qid])).rows;
  const live = rows.filter((b) => b.status !== 'cancelled'); const done = live.filter((b) => b.delivered_at); const full = done.filter((b) => b.boxes_delivered === b.boxes); const timed = done.filter((b) => b.due_to); const sum = (l) => cents(l.reduce((n, b) => n + (b.freight || 0), 0)); const by = new Map(); live.forEach((b) => { const p = by.get(b.province) || { province: b.province, bills: 0, boxes: 0, kg: 0, freight: 0 }; p.bills += 1; p.boxes += b.boxes; p.kg = cents(p.kg + b.kg); p.freight = cents(p.freight + (b.freight || 0)); by.set(b.province, p); });
  const linked = rows.length ? (await c.query('SELECT count(DISTINCT bill_id)::int AS sent, count(DISTINCT bill_id) FILTER (WHERE opened_at IS NOT NULL)::int AS opened FROM logistics.queue_bill_link WHERE bill_id = ANY($1::uuid[])', [live.map((b) => b.bill_id)])).rows[0] : { sent: 0, opened: 0 };
  const tell = await NT.ready(c) && rows.length ? (await c.query(`SELECT count(DISTINCT bill_id) FILTER (WHERE state = 'sent')::int AS sent, count(DISTINCT bill_id) FILTER (WHERE state = 'failed')::int AS failed, count(*) FILTER (WHERE state = 'sent' AND channel = 'sms')::int AS sms FROM logistics.queue_bill_notice WHERE side = 'receiver' AND bill_id = ANY($1::uuid[])`, [live.map((b) => b.bill_id)])).rows[0] : null;
  const back = [...(await QR.stats(c, qid ? [qid] : (await c.query('SELECT queue_id FROM logistics.truck_queue WHERE owner_org_id = $1', [me])).rows.map((q) => q.queue_id), new Date(`${f}T00:00:00+07:00`), new Date(new Date(`${z}T00:00:00+07:00`).getTime() + DAY))).values()].reduce((a, r) => ({ trips: a.trips + r.trips, looked: a.looked + r.looked, filled: a.filled + r.filled, done: a.done + r.done, kg: cents(a.kg + r.kg) }), { trips: 0, looked: 0, filled: 0, done: 0, kg: 0 });
  const more = await PG.ofReport(c, qid ? [qid] : (await c.query('SELECT queue_id FROM logistics.truck_queue WHERE owner_org_id = $1', [me])).rows.map((q) => q.queue_id), f, z);
  return { ...more, notices: tell, returns: back.looked ? back : null, from: f, to: z, bills: live.length, cancelled: rows.length - live.length, delivered: done.length, full: full.length, short: done.length - full.length, failed: live.filter((b) => ['failed', 'returned'].includes(b.status)).length, on_time: { n: timed.filter((b) => new Date(b.delivered_at) <= new Date(b.due_to)).length, of: timed.length, percent: pct(timed.filter((b) => new Date(b.delivered_at) <= new Date(b.due_to)).length, timed.length) }, links: linked, freight: sum(live), freight_got: sum(live.filter((b) => b.freight_got_at)), provinces: [...by.values()].sort((a, b) => b.bills - a.bills), rows };
}

// ------------------------------------------------------------------ ผู้รับ: ลิงก์ติดตาม ไม่ต้องสมัคร
const clean = (t, error = 'link_not_found') => { if (!TOKEN_RE.test(str(t))) fail(404, error); return hash(str(t)); };
async function track(c, token) {
  await need(c); const h = clean(token); const l = (await c.query(`SELECT l.link_id, b.*, b.kg::float8 AS kg, b.freight::float8 AS freight, q.queue_no, q.name AS queue_name, q.contact_phone AS queue_phone, q.hub_name, t.status AS trip_status, t.plate, t.driver_phone, t.departed_at, t.last_lat, t.last_lng, t.last_located_at FROM logistics.queue_bill_link l JOIN logistics.queue_bill b USING (bill_id) JOIN logistics.truck_queue q ON q.queue_id = b.queue_id LEFT JOIN logistics.queue_trip t ON t.trip_id = b.trip_id WHERE l.token_hash = $1 AND l.revoked_at IS NULL AND l.expires_at > now()`, [h])).rows[0]; if (!l) fail(404, 'link_not_found');
  await c.query('UPDATE logistics.queue_bill_link SET opens = opens + 1, opened_at = COALESCE(opened_at, now()) WHERE link_id = $1', [l.link_id]); const out = l.status === 'out' && l.trip_status === 'out'; const seen = out && l.last_located_at ? { at: l.last_located_at, stale: Date.now() - new Date(l.last_located_at).getTime() > STALE_MS } : null; const live = seen && !seen.stale; let eta = null;
  if (live && l.lat !== null) { const e = RD.estimate({ lat: l.last_lat, lng: l.last_lng }, { lat: l.lat, lng: l.lng }); if (e && e.distance_km >= 0) eta = new Date(Date.now() + Math.max(5, (e.distance_km / 50) * 60) * 60e3); }
  const before = out ? (await c.query(`SELECT count(*)::int AS n FROM logistics.queue_bill WHERE trip_id = $1 AND status = 'out' AND seq < $2`, [l.trip_id, l.seq])).rows[0].n : null; const files = l.delivered_at ? await WP.filesOf(c, 'queue_bill', [l.bill_id]) : () => [];
  const state = { confirmed: 'waiting', assigned: 'waiting', out: 'out', delivered: 'delivered', closed: 'delivered', failed: 'failed', returned: 'returned', cancelled: 'cancelled' }[l.status];
  return { bill_no: l.bill_no, state, queue: { no: await NT.ready(c) ? l.queue_no : null, name: l.queue_name, phone: l.queue_phone, hub: l.hub_name }, can_line: ['waiting', 'out', 'failed'].includes(state) && await NT.canWatch(c), sender: l.sender_name, receiver: l.receiver_name, province: l.province, goods: l.goods, boxes: l.boxes, temp: l.temp, due_from: l.due_from, due_to: l.due_to,
    freight: l.payer === 'receiver' ? { payer: 'receiver', amount: l.freight, paid: Boolean(l.freight_got_at) } : { payer: 'sender' }, plate: out ? l.plate : null, driver_phone: out ? l.driver_phone : null, departed_at: ['out', 'delivered', 'closed', 'failed'].includes(l.status) ? l.departed_at : null, stops_before: before,
    location: live ? { lat: l.last_lat, lng: l.last_lng, at: l.last_located_at } : null, last_seen_at: seen ? seen.at : null, eta_at: eta, delivered: l.delivered_at ? { at: l.delivered_at, to: l.delivered_to, boxes: l.boxes_delivered, files: files(l.bill_id) } : null, rate: l.delivered_at ? await PG.rateOf(c, l.bill_id) : null, updated_at: l.updated_at };
}
/** ผู้รับให้คะแนนจากลิงก์ที่ยังใช้ได้ */
async function rate(c, token, x) {
  await need(c); const b = (await c.query('SELECT b.* FROM logistics.queue_bill_link l JOIN logistics.queue_bill b USING (bill_id) WHERE l.token_hash = $1 AND l.revoked_at IS NULL AND l.expires_at > now()', [clean(token)])).rows[0]; if (!b) fail(404, 'link_not_found'); return PG.rate(c, b, x);
}
const calls = async (c, me, b, actor) => { await need(c); return PG.saveCalls(c, await queueOf(c, me, b.queue_id), b, actor); };

// ------------------------------------------------------------------ คนขับ: ลิงก์รายเที่ยว
async function driverTrip(c, token, lock = false) {
  await need(c); const h = clean(token); const t = (await c.query(`SELECT t.*, t.capacity_kg::float8 AS capacity_kg, q.name AS queue_name, q.contact_phone AS queue_phone FROM logistics.queue_trip t JOIN logistics.truck_queue q USING (queue_id) WHERE t.driver_hash = $1 AND (t.status IN ('planned', 'out') OR t.done_at > now() - interval '1 day'${await QR.ready(c) ? ` OR (t.status = 'done' AND EXISTS (SELECT 1 FROM logistics.queue_return_leg g WHERE g.trip_id = t.trip_id AND g.status = 'open' AND g.back_by > now() - interval '1 day'))` : ''})${lock ? ' FOR UPDATE OF t' : ''}`, [h])).rows[0]; if (!t) fail(404, 'link_not_found'); return t;
}
async function driverView(c, token) {
  const t = await driverTrip(c, token); if (!t.driver_opened_at) await c.query('UPDATE logistics.queue_trip SET driver_opened_at = now() WHERE trip_id = $1', [t.trip_id]);
  const bills = (await c.query(`SELECT bill_id, bill_no, seq, status, sender_name, receiver_name, receiver_phone, receiver_address, province, lat, lng, goods, boxes, kg::float8 AS kg, temp, due_from, due_to, note, problem, boxes_delivered, delivered_to, delivered_at, CASE WHEN payer = 'receiver' AND freight_got_at IS NULL THEN freight::float8 ELSE 0 END AS collect FROM logistics.queue_bill WHERE trip_id = $1 ORDER BY seq`, [t.trip_id])).rows;
  return { trip_no: t.trip_no, status: t.status, plate: t.plate, driver_name: t.driver_name, queue: { name: t.queue_name, phone: t.queue_phone }, plan_start_at: t.plan_start_at, departed_at: t.departed_at, last_located_at: t.last_located_at, bills, back: await QR.driverCard(c, t.trip_id) };
}
async function driverAct(c, token, x) {
  const t = await driverTrip(c, token, true); const actor = 'driver_link'; const what = str(x.action); if (what === 'depart') { if (!Array.isArray(x.bill_ids)) bad('bill_ids'); await depart(c, t, x.bill_ids.map(str), actor); return; }
  const b = isUuid(x.bill_id) ? (await c.query(`${BILL} WHERE b.bill_id = $1 AND b.trip_id = $2 FOR UPDATE OF b`, [x.bill_id, t.trip_id])).rows[0] : null; if (!b) fail(404, 'bill_not_found'); if (what === 'deliver') await deliver(c, b, x, actor); else if (what === 'fail') await failed(c, b, x, actor); else fail(404, 'action_not_found');
}
/** งานเที่ยวกลับจากลิงก์เดิมของคนขับ: ล้างรถ ตรวจของก่อนขึ้นรถ บอกจุดที่รถอยู่ */
const driverReturn = async (c, token, x) => QR.driverAct(c, await driverTrip(c, token), x);
async function driverPoint(c, token, x) {
  const t = await driverTrip(c, token, true); if (t.status !== 'out') fail(409, 'not_tracking'); const p = RD.cleanPoint(x); if (!p) bad('lat'); const acc = x.accuracy_m === undefined || x.accuracy_m === null ? null : Number(x.accuracy_m); if (acc !== null && !(acc >= 0)) bad('accuracy_m');
  if (acc !== null && acc > LOC_MAX_ACC) return { stored: false, reason: 'inaccurate' }; if (t.last_located_at && Date.now() - new Date(t.last_located_at).getTime() < LOC_MIN_SEC * 1000) return { stored: false, reason: 'too_soon' }; const a = acc === null ? null : Math.round(acc * 10) / 10;
  await c.query('UPDATE logistics.queue_trip SET last_lat = $2, last_lng = $3, last_accuracy_m = $4, last_located_at = now() WHERE trip_id = $1', [t.trip_id, p.lat, p.lng, a]); await c.query('INSERT INTO logistics.queue_trip_position (trip_id, lat, lng, accuracy_m) VALUES ($1, $2, $3, $4)', [t.trip_id, p.lat, p.lng, a]); return { stored: true };
}

// ------------------------------------------------------------------ ส่วนกลาง: เปิดทีละคิว เห็นเฉพาะตัวเลขรวม
async function access(c) {
  if (!(await ready(c))) return { ready: false, queues: [] }; const two = await NT.ready(c); const three = await QR.ready(c); const five = await QL.ready(c);
  const out = { ready: true, ...(two ? { can_sms: SMS.configured() } : {}), can_return: three, queues: (await c.query(`SELECT q.queue_id, q.queue_no, q.name, q.province, q.status, o.org_name AS owner, COALESCE(a.open, false) AS open${three ? ', COALESCE(a.returns, false) AS returns' : ''}${five ? ', COALESCE(a.slips, false) AS slips' : ''}${two ? ', COALESCE(a.sms, false) AS sms, (SELECT count(*)::int FROM logistics.queue_bill_notice n JOIN logistics.queue_bill y USING (bill_id) WHERE y.queue_id = q.queue_id AND n.channel = \'sms\' AND n.state = \'sent\' AND n.created_at > now() - interval \'30 days\') AS sms_sent' : ''}, a.note, a.updated_at, z.bills, z.delivered, z.timed, z.on_time, z.linked, z.opened, z.delivered >= 5 AS active
     FROM logistics.truck_queue q JOIN identity.organization o ON o.org_id = q.owner_org_id LEFT JOIN logistics.queue_bill_access a USING (queue_id)
     CROSS JOIN LATERAL (SELECT count(*)::int AS bills, count(*) FILTER (WHERE b.delivered_at IS NOT NULL)::int AS delivered, count(*) FILTER (WHERE b.delivered_at IS NOT NULL AND b.due_to IS NOT NULL)::int AS timed, count(*) FILTER (WHERE b.delivered_at <= b.due_to)::int AS on_time,
         count(*) FILTER (WHERE EXISTS (SELECT 1 FROM logistics.queue_bill_link l WHERE l.bill_id = b.bill_id))::int AS linked, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM logistics.queue_bill_link l WHERE l.bill_id = b.bill_id AND l.opened_at IS NOT NULL))::int AS opened
        FROM logistics.queue_bill b WHERE b.queue_id = q.queue_id AND b.status NOT IN ('draft', 'cancelled') AND b.created_at > now() - interval '30 days') z
    WHERE q.status IN ('active', 'paused') ORDER BY COALESCE(a.open, false) DESC, q.name LIMIT 500`)).rows };
  const back = await QR.stats(c, out.queues.map((q) => q.queue_id), new Date(Date.now() - 30 * DAY), new Date(Date.now() + DAY)); out.queues.forEach((q) => { if (q.returns !== undefined) q.back = back.get(q.queue_id) || null; }); return out;
}
async function setAccess(c, id, b, actor) {
  await need(c); if (typeof b.open !== 'boolean') bad('open'); const q = isUuid(id) ? (await c.query(`SELECT queue_id FROM logistics.truck_queue WHERE queue_id = $1 AND owner_org_id IS NOT NULL AND status IN ('active', 'paused')`, [id])).rows[0] : null; if (!q) fail(404, 'queue_not_found');
  await c.query('INSERT INTO logistics.queue_bill_access (queue_id, open, note, updated_by) VALUES ($1, $2, $3, $4) ON CONFLICT (queue_id) DO UPDATE SET open = EXCLUDED.open, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()', [id, b.open, text(b.note, 'note', 0, 200) || null, actor]);
  if (typeof b.sms === 'boolean') { if (!(await NT.ready(c))) fail(503, 'queue_notice_not_ready'); if (b.sms && !SMS.configured()) fail(409, 'sms_not_configured'); await c.query('UPDATE logistics.queue_bill_access SET sms = $2 WHERE queue_id = $1', [id, b.sms]); }
  if (typeof b.returns === 'boolean') await QR.open(c, id, b.returns); if (typeof b.slips === 'boolean') await QL.setOpen(c, id, b.slips);
  await c.query('INSERT INTO logistics.truck_queue_log (queue_id, action, detail, actor) VALUES ($1, $2, $3, $4)', [id, b.open ? 'bills_opened' : 'bills_closed', '{}', actor]); return access(c);
}
/** ลบตำแหน่งรถเมื่อจบเที่ยวครบ 30 วัน */
async function purge(c) { if (!(await ready(c))) return 0; await QL.purge(c); return (await c.query(`DELETE FROM logistics.queue_trip_position p USING logistics.queue_trip t WHERE t.trip_id = p.trip_id AND t.status IN ('done', 'cancelled') AND t.updated_at < now() - interval '30 days'`)).rowCount; }
let started = false;
function start() { if (started || process.env.NODE_ENV === 'test') return; started = true; const { withServiceRole } = require('../db/pool'); require('./jobs').schedule('queue-bill-purge', 6 * 3600e3, () => withServiceRole((c) => purge(c))); } // eslint-disable-line global-require
/** หน้าติดตามขอรับแจ้งเตือนทาง LINE: ต้องถือลิงก์ที่ยังใช้ได้ */
async function watch(c, token) { await need(c); const l = (await c.query('SELECT bill_id FROM logistics.queue_bill_link WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()', [clean(token)])).rows[0]; if (!l) fail(404, 'link_not_found'); return NT.watchCode(c, l.bill_id); }
const customers = async (c, me, id) => { await need(c); const q = await queueOf(c, me, id); return { ...await NT.customers(c, q), slip: await QL.link(c, q.queue_id) }; };
module.exports = { say, insertBill, readBill, rate, calls, watch, customers, ready, create, edit, act, link, newTrip, tripAct, work, one, search, contacts, report, track, driverView, driverAct, driverReturn, driverPoint, access, setAccess, purge, start };
