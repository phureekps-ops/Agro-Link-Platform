/**
 * รวมของหลายร้านขึ้นคิวรถเดียว — ร้านประจำของฉัน ช่วง 2 (db/grant_market_my_shop_ms2.sql · Mahachai SDS V1.1 ข้อ 21) · คู่กับ lib/shopOrder.js
 *   ผู้ซื้อเลือกคำสั่งซื้อที่ร้านยืนยันแล้ว → ขอราคาได้หลายคิว → คิวเสนอค่าส่งรวม → ผู้ซื้อตกลง → เกิดใบส่งของของคิว ใบละหนึ่งร้าน (lib/queueBill.js) จึงแยกหลักฐานการส่ง จำนวน และค่าส่งต่อร้าน
 *   ค่าส่งรวมแบ่งตามน้ำหนัก เศษสตางค์อยู่ใบสุดท้าย · ของแช่แข็งไม่รวมกับของแช่เย็นหรือของปกติ ให้แยกคำขอ · ร้านแก้จำนวนหลังคิวเสนอราคา = คิวต้องเสนอใหม่
 * คิวไม่เห็นราคาสินค้า · ร้านไม่เห็นร้านอื่น · ไม่มีค่าธรรมเนียม AgroLink · AgroLink ไม่ถือเงิน
 */
const crypto = require('crypto');
const M = require('./marketCore');
const NT = require('./queueNotice');
const SO = require('./shopOrder');
const WN = require('./workNotify');

const { fail, bad, str, num, text, isUuid } = M; const QB = () => require('./queueBill'); // eslint-disable-line global-require
const PHONE_RE = /^\+?[0-9]{9,12}$/; const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100; const MAX_Q = 5; const MAX_O = 20;
const when = (v, f) => { if (v === undefined || v === null || v === '') return null; const m = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(str(v)); const d = m ? new Date(`${m[0]}:00+07:00`) : null; if (!d || Number.isNaN(d.getTime())) bad(f); return d; };
const QUEUE = `FROM logistics.truck_queue q JOIN identity.organization g ON g.org_id = q.owner_org_id JOIN logistics.queue_bill_access a ON a.queue_id = q.queue_id AND a.open WHERE q.status = 'active' AND g.kyb_status = 'Verified'`;
const tellQueue = async (c, s, title, body) => { const o = (await c.query('SELECT owner_org_id FROM logistics.truck_queue WHERE queue_id = $1', [s.queue_id])).rows[0]; await WN.add(c, { org: o.owner_org_id }, { kind: 'queue_ship', id: s.ship_id }, title, body, '/logistics/dashboard.html?page=queue-bills'); };
const tellBuyer = (c, s, title, body) => WN.add(c, WN.who(s.buyer_type, s.buyer_id), { kind: 'shop_ship', id: s.ship_id }, title, body, '/market.html#pships');
const put = async (c, s, sql, args = []) => { Object.assign(s, (await c.query(`UPDATE market.shop_ship SET ${sql}, version = version + 1, updated_at = now() WHERE ship_id = $1 RETURNING version, status`, [s.ship_id, ...args])).rows[0]); };
const lockBuyer = (c, me) => c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`shopship:${me.type}:${me.id}`]);

// ------------------------------------------------------------------ ผู้ซื้อ
async function queues(c, me, province) {
  await SO.need(c); const rows = (await c.query(`SELECT q.queue_id, q.name, q.hub_name AS hub, q.province, q.contact_phone AS phone, q.queue_type = 'cold' AS cold ${QUEUE} AND (cardinality(q.dest_provinces) = 0 OR $1 = ANY(q.dest_provinces)) ORDER BY q.name LIMIT 100`, [str(province)])).rows; const p = await NT.preferOf(c, me).catch(() => null); return { queues: [...rows.filter((q) => q.queue_id === p).map((q) => ({ ...q, prefer: true })), ...rows.filter((q) => q.queue_id !== p)] };
}
/** ตรวจว่าทุกใบรวมส่งได้ · เรียกหลังล็อกผู้ซื้อแล้ว */
async function usable(c, me, ids) {
  const rows = (await c.query(`SELECT o.*, o.kg::float8 AS kg, ${SO.LIVE_BILL} AS booked FROM market.shop_order o WHERE o.order_id = ANY($1::uuid[]) AND o.buyer_type = $2 AND o.buyer_id = $3 ORDER BY o.order_id FOR UPDATE OF o`, [ids, me.type, me.id])).rows; if (rows.length !== ids.length) fail(404, 'order_not_found');
  for (const o of rows) { const at = { order_no: o.order_no, name: o.shop_name }; if (o.status !== 'confirmed') fail(409, 'order_not_confirmed', at); if (o.carry !== 'buyer') fail(409, 'shop_carries', at); if (o.change) fail(409, 'change_waiting', at); if (o.booked) fail(409, 'order_booked', at); }
  if (rows.some((o) => o.temp === 'frozen') && rows.some((o) => o.temp !== 'frozen')) fail(409, 'temp_mix'); return rows;
}
async function ask(c, me, b) {
  await SO.need(c); if (!(await SO.isOpen(c))) fail(409, 'my_shop_closed'); const key = str(b.request_id); if (key.length < 8 || key.length > 70) bad('request_id'); await lockBuyer(c, me); if ((await c.query(`SELECT 1 FROM market.shop_ship WHERE buyer_type = $1 AND buyer_id = $2 AND request_id = $3`, [me.type, me.id, `${key}:0`])).rowCount) return; // กดซ้ำ
  const pick = (v, f, max) => { const l = Array.isArray(v) ? [...new Set(v.map(str))] : []; if (!l.length || l.length > max || !l.every(isUuid)) bad(f); return l; }; const qs = pick(b.queue_ids, 'queue_ids', MAX_Q); const ids = pick(b.order_ids, 'order_ids', MAX_O).sort(); const rows = await usable(c, me, ids);
  const pickup = str(b.pickup); if (!['drop', 'collect'].includes(pickup)) bad('pickup'); const province = str(b.province); const phone = str(b.receiver_phone).replace(/[\s-]/g, ''); if (!PHONE_RE.test(phone)) bad('receiver_phone'); const from = when(b.due_from, 'due_from'); const to = when(b.due_to, 'due_to'); if (from && to && to < from) bad('due_to'); if (to && to < new Date()) bad('due_to');
  const v = [pickup, text(b.receiver_name, 'receiver_name', 2, 120), phone, text(b.receiver_address, 'receiver_address', 2, 300), province, from, to, text(b.note, 'note', 0, 200)]; const ok = (await queues(c, me, province)).queues; if (qs.some((q) => !ok.some((x) => x.queue_id === q))) fail(409, 'queue_not_available');
  if ((await c.query(`SELECT count(*)::int AS n FROM market.shop_ship WHERE buyer_type = $1 AND buyer_id = $2 AND created_at > now() - interval '1 day'`, [me.type, me.id])).rows[0].n >= 60) fail(409, 'ask_limit');
  const boxes = rows.reduce((n, o) => n + o.boxes, 0); const kg = cents(rows.reduce((n, o) => n + o.kg, 0));
  for (const [i, q] of qs.entries()) { // eslint-disable-next-line no-await-in-loop
    const s = (await c.query('INSERT INTO market.shop_ship (buyer_type, buyer_id, buyer_name, request_id, queue_id, pickup, receiver_name, receiver_phone, receiver_address, province, due_from, due_to, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING ship_id, ship_no, queue_id', [me.type, me.id, me.name, `${key}:${i}`, q, ...v])).rows[0];
    await c.query('INSERT INTO market.shop_ship_order (ship_id, order_id) SELECT $1, unnest($2::uuid[])', [s.ship_id, ids]); await tellQueue(c, s, 'มีผู้ซื้อขอราคาค่าส่ง', `${s.ship_no} ${rows.length} ร้าน ${boxes} กล่อง ${kg} กก. ไป${province}`); // eslint-disable-line no-await-in-loop
  }
}
const SHIP = `SELECT s.ship_id, s.ship_no, s.queue_id, s.pickup, s.receiver_name, s.receiver_phone, s.receiver_address, s.province, s.due_from, s.due_to, s.note, s.status, s.freight::float8 AS freight, s.quote_note, s.quote_until, s.quote_until <= now() AS over, s.reason, s.booked_at, s.version, s.created_at, s.buyer_name, q.name AS queue, q.hub_name AS hub, q.contact_phone AS queue_phone FROM market.shop_ship s JOIN logistics.truck_queue q USING (queue_id)`;
async function dress(c, rows, forBuyer) {
  const l = rows.length ? (await c.query(`SELECT x.ship_id, o.order_id, o.order_no, o.shop_name, o.shop_phone, o.place, o.boxes, o.kg::float8 AS kg, o.temp, o.ready_at, b.bill_no, b.status AS bill_status, (SELECT string_agg(z.name || ' ' || trim(to_char(z.qty, 'FM999999990.###'), '.') || ' ' || z.unit, ' ' ORDER BY z.seq) FROM market.shop_order_line z WHERE z.order_id = o.order_id AND z.qty > 0) AS goods FROM market.shop_ship_order x JOIN market.shop_order o USING (order_id) LEFT JOIN logistics.queue_bill b USING (bill_id) WHERE x.ship_id = ANY($1::uuid[]) ORDER BY o.shop_name`, [rows.map((s) => s.ship_id)])).rows : [];
  return rows.map((s) => { const orders = l.filter((o) => o.ship_id === s.ship_id).map(({ ship_id: _s, order_id: id, ...o }) => (forBuyer ? { order_id: id, ...o } : o)); return { ...s, orders, boxes: orders.reduce((n, o) => n + o.boxes, 0), kg: cents(orders.reduce((n, o) => n + o.kg, 0)), temp: (orders[0] || {}).temp }; });
}
const list = async (c, me) => { await SO.need(c); return { ships: await dress(c, (await c.query(`${SHIP} WHERE s.buyer_type = $1 AND s.buyer_id = $2 AND (s.status IN ('asked', 'quoted') OR s.updated_at > now() - interval '30 days') ORDER BY s.status IN ('asked', 'quoted') DESC, s.created_at DESC LIMIT 60`, [me.type, me.id])).rows, true) }; };
async function mine(c, me, id) { const s = isUuid(id) ? (await c.query('SELECT *, freight::float8 AS freight FROM market.shop_ship WHERE ship_id = $1 AND buyer_type = $2 AND buyer_id = $3 FOR UPDATE', [id, me.type, me.id])).rows[0] : null; if (!s) fail(404, 'ship_not_found'); return s; }
async function cancel(c, me, id) { await SO.need(c); await lockBuyer(c, me); const s = await mine(c, me, id); if (s.status === 'cancelled') return; if (!['asked', 'quoted'].includes(s.status)) fail(409, 'ship_closed', { status: s.status }); await put(c, s, `status = 'cancelled'`); await tellQueue(c, s, 'ผู้ซื้อยกเลิกคำขอค่าส่ง', s.ship_no); }
/** ตกลงราคา: ตรวจของอีกครั้งแล้วสร้างใบส่งของทุกร้านในธุรกรรมเดียว ขาดร้านเดียว = ไม่สร้างเลย */
async function book(c, me, id, b) {
  await SO.need(c); await lockBuyer(c, me); const s = await mine(c, me, id); if (s.status === 'booked') return; if (s.status !== 'quoted') fail(409, 'ship_closed', { status: s.status }); if (Number(b.version) !== s.version) fail(409, 'price_changed'); if (s.quote_until <= new Date()) fail(409, 'price_over');
  const q = (await c.query(`SELECT q.queue_id, q.dest_provinces ${QUEUE} AND q.queue_id = $1`, [s.queue_id])).rows[0]; if (!q) fail(409, 'queue_not_available'); const ids = (await c.query('SELECT order_id FROM market.shop_ship_order WHERE ship_id = $1 ORDER BY order_id', [id])).rows.map((r) => r.order_id); const rows = await usable(c, me, ids);
  const goods = new Map((await c.query(`SELECT order_id, string_agg(name || ' ' || trim(to_char(qty, 'FM999999990.###'), '.') || ' ' || unit, ' ' ORDER BY seq) AS t FROM market.shop_order_line WHERE order_id = ANY($1::uuid[]) AND qty > 0 GROUP BY 1`, [ids])).rows.map((r) => [r.order_id, r.t])); const kg = rows.reduce((n, o) => n + o.kg, 0); let left = s.freight;
  for (const [i, o] of rows.entries()) {
    const fee = i === rows.length - 1 ? cents(left) : cents(Math.floor((s.freight * o.kg * 100) / kg) / 100); left = cents(left - fee); const note = [`${s.ship_no} รวม ${rows.length} ร้าน`, s.pickup === 'collect' ? `รับที่ร้าน${o.place ? ` ${o.place}` : ''}` : 'ร้านนำมาส่งที่คิว', s.note].filter(Boolean).join(' · ').slice(0, 300);
    const v = { sender_name: o.shop_name, sender_phone: o.shop_phone, receiver_name: s.receiver_name, receiver_phone: s.receiver_phone, receiver_address: s.receiver_address, province: s.province, goods: goods.get(o.order_id).slice(0, 300), boxes: o.boxes, kg: o.kg, temp: o.temp, due_from: s.due_from, due_to: s.due_to, freight: fee, payer: 'receiver', note };
    const r = await QB().insertBill(c, q.queue_id, `ship-${id}-${o.order_id}`.slice(0, 80), true, v, `${me.type}:${me.id}`); if (!r) fail(409, 'ship_closed'); await QB().say(c, r.bill_id, 'confirmed', `${me.type}:${me.id}`, `ผู้ซื้อตกลงค่าส่งรวม ${s.ship_no} ส่วนของใบนี้ ${fee} บาท`); await c.query('UPDATE market.shop_ship_order SET bill_id = $3 WHERE ship_id = $1 AND order_id = $2', [id, o.order_id, r.bill_id]); await SO.say(c, o.order_id, 'booked', 'buyer', r.bill_no); // eslint-disable-line no-await-in-loop
  }
  await put(c, s, `status = 'booked', booked_at = now()`); await tellQueue(c, s, 'ผู้ซื้อตกลงราคาแล้ว', `${s.ship_no} ${rows.length} ใบ อยู่ในรอจัดรถแล้ว`);
  for (const x of (await c.query(`SELECT * FROM market.shop_ship z WHERE z.status IN ('asked', 'quoted') AND EXISTS (SELECT 1 FROM market.shop_ship_order y WHERE y.ship_id = z.ship_id AND y.order_id = ANY($1::uuid[])) FOR UPDATE`, [ids])).rows) { await put(c, x, `status = 'cancelled', reason = 'ผู้ซื้อเลือกคิวอื่นแล้ว'`); await tellQueue(c, x, 'ผู้ซื้อเลือกคิวอื่นแล้ว', x.ship_no); } // eslint-disable-line no-await-in-loop
}
/** ลิงก์ติดตามใบเดียวกับที่ผู้รับเห็น */
async function track(c, me, orderId) {
  await SO.orderOf(c, me, orderId); const b = (await c.query(`SELECT b.bill_id, b.delivered_at FROM market.shop_ship_order x JOIN logistics.queue_bill b USING (bill_id) WHERE x.order_id = $1 AND b.status NOT IN ('draft', 'cancelled', 'returned') ORDER BY b.created_at DESC LIMIT 1`, [orderId])).rows[0]; if (!b) fail(404, 'bill_not_found'); const end = new Date(Math.min(Date.now() + 30 * 864e5, b.delivered_at ? new Date(b.delivered_at).getTime() + 7 * 864e5 : Infinity)); if (end <= new Date()) fail(409, 'link_over');
  const token = crypto.randomBytes(24).toString('base64url'); await c.query(`INSERT INTO logistics.queue_bill_link (bill_id, token_hash, via, expires_at, created_by) VALUES ($1, $2, 'copy', $3, 'system')`, [b.bill_id, crypto.createHash('sha256').update(token).digest('hex'), end]); return { token };
}

// ------------------------------------------------------------------ เรียกจากคำสั่งซื้อและใบส่งของ
const waitingOf = async (c, orderId) => (await c.query(`SELECT s.* FROM market.shop_ship s JOIN market.shop_ship_order x USING (ship_id) WHERE x.order_id = $1 AND s.status IN ('asked', 'quoted') ORDER BY s.ship_id FOR UPDATE OF s`, [orderId])).rows;
const again = `status = 'asked', freight = NULL, quote_until = NULL, quote_note = NULL`;
async function goodsChanged(c, orderId) { for (const s of await waitingOf(c, orderId)) { await put(c, s, again); await tellQueue(c, s, 'ของในคำขอเปลี่ยน เสนอค่าส่งใหม่', s.ship_no); } } // eslint-disable-line no-await-in-loop
async function dropOrder(c, orderId) {
  for (const s of await waitingOf(c, orderId)) { // eslint-disable-next-line no-await-in-loop
    await c.query('DELETE FROM market.shop_ship_order WHERE ship_id = $1 AND order_id = $2', [s.ship_id, orderId]); const n = (await c.query('SELECT count(*)::int AS n FROM market.shop_ship_order WHERE ship_id = $1', [s.ship_id])).rows[0].n; await put(c, s, n ? again : `status = 'cancelled', reason = 'คำสั่งซื้อถูกยกเลิก'`); await tellQueue(c, s, n ? 'ของในคำขอเปลี่ยน เสนอค่าส่งใหม่' : 'ผู้ซื้อยกเลิกคำขอค่าส่ง', s.ship_no); // eslint-disable-line no-await-in-loop
  }
}
async function billCancelled(c, b, why) { if (!(await SO.ready(c))) return; const o = (await c.query('SELECT o.* FROM market.shop_ship_order x JOIN market.shop_order o USING (order_id) WHERE x.bill_id = $1', [b.bill_id])).rows[0]; if (!o) return; await SO.say(c, o.order_id, 'bill_cancelled', 'queue', why); await SO.tell(c, o, 'คิวยกเลิกใบส่งของ', `${o.shop_name} ${o.order_no}: ${why} เลือกคิวใหม่ได้`); }

// ------------------------------------------------------------------ เจ้าของคิว
const forQueue = async (c, ids, money) => ((await SO.ready(c)) ? (await dress(c, (await c.query(`${SHIP} WHERE s.queue_id = ANY($1::uuid[]) AND s.status IN ('asked', 'quoted') AND s.updated_at > now() - interval '14 days' ORDER BY s.status, s.created_at LIMIT 100`, [ids])).rows, false)).map((s) => (money ? s : { ...s, freight: null })) : []);
async function reply(c, me, id, what, b) {
  await SO.need(c); const s = isUuid(id) ? (await c.query(`SELECT s.* FROM market.shop_ship s JOIN logistics.truck_queue q USING (queue_id) JOIN logistics.queue_bill_access a ON a.queue_id = q.queue_id AND a.open WHERE s.ship_id = $1 AND q.owner_org_id = $2 FOR UPDATE OF s`, [id, me])).rows[0] : null; if (!s) fail(404, 'ship_not_found'); if (!['asked', 'quoted'].includes(s.status)) fail(409, 'ship_closed', { status: s.status }); if (Number(b.version) !== s.version) fail(409, 'changed_by_other');
  const name = (await c.query('SELECT name FROM logistics.truck_queue WHERE queue_id = $1', [s.queue_id])).rows[0].name;
  if (what === 'quote') { const f = num(b.freight, 'freight', { min: 0, dp: 2, max: 1e7 }); const h = num(b.valid_hours ?? 12, 'valid_hours', { min: 1, max: 168, dp: 0 }); await put(c, s, `status = 'quoted', freight = $2, quote_until = now() + make_interval(hours => $3), quote_note = $4`, [f, h, text(b.note, 'note', 0, 300)]); await tellBuyer(c, s, 'คิวเสนอค่าส่งแล้ว', `${name} เสนอ ${f.toLocaleString('th-TH')} บาท สำหรับ ${s.ship_no}`); return { ok: true }; }
  if (what === 'decline') { const why = text(b.reason, 'reason', 3, 300); await put(c, s, `status = 'declined', reason = $2`, [why]); await tellBuyer(c, s, 'คิวไม่รับงานนี้', `${name} ${s.ship_no}: ${why}`); return { ok: true }; }
  return fail(404, 'action_not_found');
}
module.exports = { queues, ask, list, cancel, book, track, goodsChanged, dropOrder, billCancelled, forQueue, reply };
