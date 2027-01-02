/**
 * ฝากส่งรายกล่องของเจ้าของคิวรถ (db/grant_market_queue_ship_qs1.sql) — คู่กับ lib/queueShip.js ฝั่งร้านและผู้ซื้อ
 *   setup    จุดรับฝาก เวลาปิดรับ รถเย็น วิธีจ่ายค่าส่ง และราคาต่อกล่องตามจังหวัดและน้ำหนัก (เจ้าของคิวตั้งเอง)
 *   work     coming = ออเดอร์ที่ร้านจะนำมา · drops = ของที่ร้านส่งมาแล้ว: รอรับ → อยู่ที่คิว → ขึ้นรถ → ถึงผู้รับ
 *   act      receive นับกล่อง · refuse ไม่รับ · load ขึ้นรถ (หลายรายการพร้อมกัน) · arrive ถึงผู้รับ · back ส่งไม่ได้ คืนร้าน · money ได้รับค่าส่งแล้ว
 * คิวเห็นเฉพาะออเดอร์ที่เลือกคิวของตน ไม่เห็นราคาสินค้า · ที่อยู่ผู้รับเห็นเมื่อร้านนำของออกมาแล้ว
 */
const M = require('./marketCore');
const S = require('./marketSale');
const QS = require('./queueShip');
const { PROVINCES, TIME_RE } = require('./logisticsCommon');
const { fail, bad, str, isUuid, text, num } = M;

const need = async (c) => { if (!(await QS.ready(c))) fail(503, 'queue_ship_not_ready'); };
const mine = async (c, me, id, lock) => (isUuid(id) ? (await c.query(`SELECT * FROM logistics.truck_queue WHERE queue_id = $1 AND owner_org_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [id, me])).rows[0] : null) || fail(404, 'queue_not_found');

// ------------------------------------------------------------------ ตั้งค่า
async function setup(c, me, id) {
  await need(c); const q = await mine(c, me, id);
  const p = (await c.query(`SELECT left(to_jsonb(queue_parcel)->>'mahachai_depart',5) AS mahachai_depart, active, address, lat::float8 AS lat, lng::float8 AS lng, to_char(drop_from, 'HH24:MI') AS drop_from, to_char(cutoff, 'HH24:MI') AS cutoff, cold, min_charge::float8 AS min_charge, pay_how, note, updated_at FROM logistics.queue_parcel WHERE queue_id = $1`, [q.queue_id])).rows[0] || null;
  const rates = (await c.query('SELECT provinces, deliver, point_note, max_kg::float8 AS max_kg, price::float8 AS price, hours FROM logistics.queue_parcel_rate WHERE queue_id = $1 AND active ORDER BY created_at, provinces[1], max_kg', [q.queue_id])).rows;
  const fee = (await c.query(`SELECT fee_percent::float8 AS p FROM procurement.transport_service_fee WHERE service_key = 'queue_parcel' AND active`)).rows[0];
  return { queue: { queue_id: q.queue_id, name: q.name, hub_name: q.hub_name, province: q.province, status: q.status, dest_provinces: q.dest_provinces }, parcel: p, rates, fee_percent: fee ? fee.p : 0, regions: Object.fromEntries((await c.query('SELECT region_th AS r, array_agg(province_name_th ORDER BY province_name_th) AS p FROM registry.province GROUP BY 1 ORDER BY 1')).rows.map((r) => [r.r, r.p])) };
}
function readRates(v, dest) {
  if (!Array.isArray(v) || v.length > 200) bad('rates'); const seen = new Set();
  return v.map((r, i) => {
    const at = { row: i + 1 }; const provinces = [...new Set((Array.isArray(r && r.provinces) ? r.provinces : []).map(str))]; if (!provinces.length || provinces.some((p) => !PROVINCES.includes(p))) bad('provinces', at); const out = provinces.filter((p) => dest.length && !dest.includes(p)); if (out.length) fail(400, 'province_not_served', { provinces: out, ...at });
    const deliver = str(r.deliver); if (!['door', 'point'].includes(deliver)) bad('deliver', at); const get = (k, o) => { try { return num(r[k], k, o); } catch (e) { return bad(k, at); } };
    const x = { provinces, deliver, point_note: deliver === 'point' ? text(r.point_note, 'point_note', 3, 200) : null, max_kg: get('max_kg', { above: true, dp: 2, max: 1e4 }), price: get('price', { above: true, dp: 2, max: 1e6 }), hours: get('hours', { min: 1, max: 240, dp: 0 }) };
    for (const p of provinces) { const k = `${p}|${deliver}|${x.max_kg}`; if (seen.has(k)) fail(400, 'rate_twice', { province: p, max_kg: x.max_kg, ...at }); seen.add(k); } return x;
  });
}
async function save(c, me, id, b, actor) {
  await need(c); const q = await mine(c, me, id, true); const time = (k, must) => { const v = str(b[k]); if ((v || must) && !TIME_RE.test(v)) bad(k); return v || null; }; const active = b.active === true; const rates = readRates(b.rates, q.dest_provinces); if (active && !rates.length) fail(409, 'rate_needed');
  const departure = time('mahachai_depart');
  const lat = num(b.lat, 'lat', { min: 5, max: 21, dp: 30, required: false }); const lng = num(b.lng, 'lng', { min: 97, max: 106, dp: 30, required: false }); if ((lat === null) !== (lng === null)) bad('lat'); const from = time('drop_from'); const cutoff = time('cutoff', true); if (from && from >= cutoff) bad('cutoff');
  await c.query(`INSERT INTO logistics.queue_parcel (queue_id, active, address, lat, lng, drop_from, cutoff, cold, min_charge, pay_how, note, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (queue_id) DO UPDATE SET active = EXCLUDED.active, address = EXCLUDED.address, lat = EXCLUDED.lat, lng = EXCLUDED.lng, drop_from = EXCLUDED.drop_from, cutoff = EXCLUDED.cutoff, cold = EXCLUDED.cold, min_charge = EXCLUDED.min_charge, pay_how = EXCLUDED.pay_how, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [q.queue_id, active, text(b.address, 'address', 5, 300), lat, lng, from, cutoff, b.cold === true, num(b.min_charge || 0, 'min_charge', { dp: 2, max: 1e6 }), text(b.pay_how, 'pay_how', 0, 300), text(b.note, 'note', 0, 300), actor]);
  if (Object.hasOwn(b, 'mahachai_depart')) {
    if (departure && (q.province !== 'สมุทรสาคร' || departure < cutoff)) bad('mahachai_depart');
    const ready = (await c.query("SELECT 1 FROM information_schema.columns WHERE table_schema='logistics' AND table_name='queue_parcel' AND column_name='mahachai_depart'")).rows.length;
    if (ready) await c.query('UPDATE logistics.queue_parcel SET mahachai_depart=$2 WHERE queue_id=$1', [q.queue_id, departure]);
    else if (departure) fail(503, 'queue_ship_not_ready');
  }
  const key = (r) => JSON.stringify([[...r.provinces].sort(), r.deliver, r.point_note, r.max_kg, r.price, r.hours]); const old = (await setup(c, me, id)).rates.map(key).sort().join(); if (old !== rates.map(key).sort().join()) {
    await c.query('UPDATE logistics.queue_parcel_rate SET active = false, closed_at = now() WHERE queue_id = $1 AND active', [q.queue_id]);
    for (const r of rates) await c.query('INSERT INTO logistics.queue_parcel_rate (queue_id, provinces, deliver, point_note, max_kg, price, hours, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp())', [q.queue_id, r.provinces, r.deliver, r.point_note, r.max_kg, r.price, r.hours, actor]); // eslint-disable-line no-await-in-loop
  }
  await c.query('INSERT INTO logistics.truck_queue_log (queue_id, action, detail, actor) VALUES ($1, $2, $3, $4)', [q.queue_id, 'parcel_edited', JSON.stringify({ active, rates: rates.length }), actor]); return setup(c, me, id);
}

// ------------------------------------------------------------------ งานของวัน
const COMING = `SELECT s.sale_id, s.sale_no, s.ship_quote AS x, o.org_name AS seller, b.name AS branch_name, b.contact_phone AS seller_phone, s.confirmed_at, s.pay_when = 'before' AND m.balance > 0 AS unpaid
   FROM market.sale s JOIN market.branch b USING (branch_id) JOIN identity.organization o ON o.org_id = s.seller_org_id JOIN market.v_sale_money m USING (sale_id)
  WHERE s.ship_quote->>'via' = 'queue' AND s.ship_quote->>'queue_id' = ANY($1::text[]) AND s.status = 'confirmed' AND EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.qty > l.moving_qty + l.accepted_qty + l.dropped_qty) ORDER BY s.confirmed_at LIMIT 300`;
const DROPS = `SELECT d.delivery_id, d.queue_id, d.payer, d.freight::float8 AS freight, d.boxes, d.kg::float8 AS kg, d.status, d.boxes_got, d.plate, d.driver_phone, d.reason, d.freight_got::float8 AS freight_got, d.freight_got_at, d.received_at, d.loaded_at, d.arrived_at, d.created_at,
    s.sale_no, s.buyer_name, s.ship_quote->>'deliver' AS deliver, s.ship_quote->>'point_note' AS point_note, s.deliver_to AS dest, o.org_name AS seller, b.name AS branch_name, b.contact_phone AS seller_phone
   FROM market.queue_drop d JOIN market.sale s USING (sale_id) JOIN market.branch b ON b.branch_id = s.branch_id JOIN identity.organization o ON o.org_id = s.seller_org_id
  WHERE d.queue_id = ANY($1::uuid[]) AND (d.status IN ('sent', 'received', 'loaded') OR d.updated_at > now() - interval '2 days' OR (d.status = 'arrived' AND d.freight_got_at IS NULL AND d.updated_at > now() - interval '60 days')) ORDER BY d.created_at LIMIT 500`;
const queuesOf = async (c, me) => (await c.query(`SELECT q.queue_id, q.name, q.hub_name, q.province, q.status, p.active AS taking, to_char(p.cutoff, 'HH24:MI') AS cutoff FROM logistics.truck_queue q LEFT JOIN logistics.queue_parcel p USING (queue_id) WHERE q.owner_org_id = $1 AND q.status IN ('active', 'paused') ORDER BY q.name`, [me])).rows;
async function work(c, me) {
  if (!(await QS.ready(c))) return { ready: false, queues: [], coming: [], drops: [] }; const queues = await queuesOf(c, me); const ids = queues.map((q) => q.queue_id);
  const coming = ids.length ? (await c.query(COMING, [ids])).rows.map(({ x, ...s }) => ({ ...s, queue_id: x.queue_id, province: x.province, deliver: x.deliver, n: x.n, kg: x.kg, freight: x.freight, payer: x.pay === 'buyer' ? 'buyer' : 'shop' })) : [];
  const drops = ids.length ? (await c.query(DROPS, [ids])).rows.map(({ dest: t, ...d }) => ({ ...d, province: t.province, to: { name: t.contact_name, phone: t.contact_phone, address: t.address, lat: t.lat, lng: t.lng, note: t.note } })) : [];
  return { ready: true, queues, coming, drops };
}
/** ตัวเลขสำหรับหน้าคิววันนี้ · ไม่มีคิวที่เปิดรับฝาก = null */
async function counts(c, me) { const w = await work(c, me); if (!w.ready || !(w.queues.some((q) => q.taking) || w.drops.length)) return null; const n = (s) => w.drops.filter((d) => d.status === s); const boxes = (l) => l.reduce((a, d) => a + (d.boxes_got || d.boxes || d.n || 0), 0); return Object.fromEntries([['coming', w.coming], ['sent', n('sent')], ['received', n('received')], ['loaded', n('loaded')]].map(([k, l]) => [k, { orders: l.length, boxes: boxes(l) }])); }

async function lock(c, me, id) {
  const d = isUuid(id) ? (await c.query(`SELECT d.*, d.freight::float8 AS freight FROM market.queue_drop d JOIN logistics.truck_queue q USING (queue_id) WHERE d.delivery_id = $1 AND q.owner_org_id = $2`, [id, me])).rows[0] : null; if (!d) fail(404, 'drop_not_found');
  const s = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1 FOR UPDATE', [d.sale_id])).rows[0]; const now = (await c.query('SELECT d.*, d.freight::float8 AS freight FROM market.queue_drop d WHERE delivery_id = $1 FOR UPDATE', [id])).rows[0]; return { d: now, s };
}
const FROM = { receive: ['sent'], refuse: ['sent', 'received'], load: ['received'], arrive: ['received', 'loaded'], back: ['received', 'loaded'] };
const set = (c, id, sql, args = []) => c.query(`UPDATE market.queue_drop SET ${sql}, updated_at = now() WHERE delivery_id = $1`, [id, ...args]);
async function act(c, me, id, what, b, actor) {
  await need(c); const { d, s } = await lock(c, me, id); const who = `queue:${me}`; const from = FROM[what];
  if (what === 'money') {
    if (['refused', 'returned'].includes(d.status)) fail(409, 'wrong_status', { status: d.status }); if (d.freight_got_at) return; const got = num(str(b.amount) || d.freight, 'amount', { dp: 2, max: 1e6 }); if (got > d.freight) fail(409, 'freight_over', { freight: d.freight });
    if (got !== d.freight && (await c.query('SELECT 1 FROM procurement.transport_fee_charge WHERE queue_drop_id = $1', [id])).rowCount) fail(409, 'freight_locked', { freight: d.freight }); await set(c, id, 'freight_got = $2, freight_got_at = now()', [got]); await S.say(c, s, 'q_money', who, { amount: got }); return;
  }
  if (!from) fail(404, 'action_not_found'); if (!from.includes(d.status)) fail(409, 'wrong_status', { status: d.status });
  if (what === 'receive') { const n = num(b.boxes ?? d.boxes, 'boxes', { min: 1, max: 1e4, dp: 0 }); await set(c, id, `status = 'received', boxes_got = $2, received_at = now()`, [n]); await S.bump(c, s); await S.say(c, s, 'q_received', who, { reason: `${n} กล่อง` }); await S.notify(c, s, 'seller', n === d.boxes ? 'คิวรถรับกล่องแล้ว' : 'คิวรถนับกล่องได้ไม่ตรง', `${s.sale_no} รับ ${n} จาก ${d.boxes} กล่อง`); if (n !== d.boxes) await S.notify(c, s, 'buyer', 'คิวรถนับกล่องได้ไม่ตรงกับที่ร้านแจ้ง', `${s.sale_no} รับ ${n} จาก ${d.boxes} กล่อง`); }
  if (what === 'load') { const plate = text(b.plate, 'plate', 2, 60); const phone = str(b.driver_phone).replace(/[\s-]/g, '') || null; if (phone && !/^\+?[0-9]{9,12}$/.test(phone)) bad('driver_phone'); await set(c, id, `status = 'loaded', plate = $2, driver_phone = $3, loaded_at = now()`, [plate, phone]); await S.bump(c, s); await S.say(c, s, 'q_loaded', who, { reason: plate }); await S.notify(c, s, 'buyer', 'ของขึ้นรถแล้ว', `${s.sale_no} รถ ${plate}${phone ? ` โทร ${phone}` : ''}`); }
  if (what === 'arrive') await S.arrive(c, s, id, { receiver_name: b.receiver_name }, who);   // lib/marketSale.js ปิดรายการของคิวและคิดค่าธรรมเนียมให้
  if (what === 'refuse' || what === 'back') {
    const why = text(b.reason, 'reason', 3, 300); const t = (await c.query('SELECT status FROM market.delivery WHERE delivery_id = $1 FOR UPDATE', [id])).rows[0]; if (t.status !== 'sent') fail(409, 'wrong_status', { status: t.status });
    await set(c, id, 'status = $2, reason = $3', [what === 'refuse' ? 'refused' : 'returned', why]); await c.query('UPDATE market.delivery SET came_back = true WHERE delivery_id = $1', [id]); await S.bump(c, s); await S.say(c, s, what === 'refuse' ? 'q_refused' : 'q_back', who, { reason: why });
    for (const x of ['seller', 'buyer']) await S.notify(c, s, x, what === 'refuse' ? 'คิวรถไม่รับกล่อง' : 'คิวรถส่งไม่ได้ ของกลับมาที่คิว', `${s.sale_no} — ${why}`); // eslint-disable-line no-await-in-loop
  }
  await c.query('INSERT INTO logistics.truck_queue_log (queue_id, action, detail, actor) VALUES ($1, $2, $3, $4)', [d.queue_id, `parcel_${what}`, JSON.stringify({ sale_no: s.sale_no }), actor]);
}
/** ขึ้นรถพร้อมกันหลายรายการ */
async function load(c, me, b, actor) { const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(str))].sort() : []; if (!ids.length || ids.length > 200) bad('ids'); for (const id of ids) await act(c, me, id, 'load', b, actor); } // eslint-disable-line no-await-in-loop
module.exports = { setup, save, work, counts, act, load };
