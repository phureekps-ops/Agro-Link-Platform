/**
 * สั่งซื้อกับร้านประจำ — ร้านประจำของฉัน ช่วง 2 (db/grant_market_my_shop_ms2.sql · Mahachai SDS V1.1 ข้อ 20-21) · คู่กับ lib/myShop.js และ lib/shopShip.js
 *   ผู้ซื้อเลือกราคารุ่นล่าสุดที่ยังไม่หมดอายุ → placed → ร้านยืนยันด้วยรหัส SMS ที่ส่งเบอร์ร้านในสมุด หรือบัญชี AgroLink ที่ผูกเบอร์เดียวกัน → confirmed → ผู้ซื้อรับของ → done
 *   ลิงก์อย่างเดียวผูกพันร้านไม่ได้ · ราคา จำนวน และค่าส่งคัดลอกจากราคารุ่นนั้น · หนึ่งร้านหนึ่งใบ ร้านอื่นไม่เห็น
 *   ร้านส่งไม่ครบหรือเลื่อน = ขอแก้ ผู้ซื้อเลือกรับตามที่แก้ ให้ส่งตามเดิม หรือยกเลิก · จัดรถกับคิวแล้วแก้ในระบบไม่ได้
 * AgroLink ไม่ถือเงิน · ร้านประจำเดิมไม่เก็บค่าธรรมเนียมซื้อขายช่วงนำร่อง (fee_percent = 0 ทุกใบ) เก็บไว้เฉพาะว่าตอนยืนยันเป็นร้านเดิมหรือร้านใหม่
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const A = require('./authn');
const M = require('./marketCore');
const SMS = require('./sms');
const WN = require('./workNotify');

const { fail, bad, str, num, text, isUuid } = M;
const TERMS = 'ms2-1'; const PHONE_RE = /^\+?[0-9]{9,12}$/; const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/; const TEMPS = ['normal', 'chilled', 'frozen']; const CODE_MIN = 10; const TRIES = 5; const LINK_DAYS = 30; const MAX_LINKS = 20;
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex'); const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
let on = false;
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('market.shop_ship_order') IS NOT NULL AS ok`)).rows[0].ok; return on; };
const need = async (c) => { if (!(await ready(c))) fail(503, 'shop_order_not_ready'); };
const isOpen = async (c) => (await c.query('SELECT my_shop_open AS ok FROM market.setting WHERE id = 1')).rows[0].ok;
const phone = (v, f) => { const p = str(v).replace(/[\s-]/g, ''); if (!PHONE_RE.test(p)) bad(f); return p; };
const when = (v, f) => { const m = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(str(v)); const d = m ? new Date(`${m[0]}:00+07:00`) : null; if (!d || Number.isNaN(d.getTime())) bad(f); return d; };
const say = (c, id, kind, actor, note = null) => c.query('INSERT INTO market.shop_order_event (order_id, kind, note, actor) VALUES ($1, $2, $3, $4)', [id, kind, note ? String(note).slice(0, 500) : null, actor]);
const tell = (c, o, title, body) => WN.add(c, WN.who(o.buyer_type, o.buyer_id), { kind: 'shop_order', id: o.order_id }, title, body, `/market.html#porder=${o.order_id}`);
const put = async (c, o, sql, args = []) => { Object.assign(o, (await c.query(`UPDATE market.shop_order SET ${sql}, version = version + 1, updated_at = now() WHERE order_id = $1 RETURNING version, status`, [o.order_id, ...args])).rows[0]); };
/** ใบส่งของของคิวที่ยังใช้อยู่ (ยกเลิกหรือคืนแล้วจัดรถใหม่ได้) */
const LIVE_BILL = `EXISTS (SELECT 1 FROM market.shop_ship_order x JOIN logistics.queue_bill b USING (bill_id) WHERE x.order_id = o.order_id AND b.status NOT IN ('cancelled', 'returned'))`;
const booked = async (c, id) => (await c.query(`SELECT ${LIVE_BILL} AS ok FROM market.shop_order o WHERE o.order_id = $1`, [id])).rows[0].ok;
const OVER = `o.status = 'placed' AND o.confirm_by <= now()`;

// ------------------------------------------------------------------ ผู้ซื้อ
async function place(c, me, askId, b) {
  await need(c); if (!(await isOpen(c))) fail(409, 'my_shop_closed'); const key = str(b.request_id); if (key.length < 8 || key.length > 80) bad('request_id');
  const same = (await c.query('SELECT order_id FROM market.shop_order WHERE buyer_type = $1 AND buyer_id = $2 AND request_id = $3', [me.type, me.id, key])).rows[0]; if (same) return same.order_id; // กดซ้ำได้ใบเดิม
  const t = isUuid(askId) && isUuid(str(b.to_id)) ? (await c.query(`SELECT t.to_id, t.shop_id, a.province, a.need_by, s.name, s.phone, s.relation FROM market.shop_ask_to t JOIN market.shop_ask a USING (ask_id) JOIN market.my_shop s USING (shop_id) WHERE t.to_id = $1 AND a.ask_id = $2 AND a.buyer_type = $3 AND a.buyer_id = $4 AND a.status IN ('open', 'closed') FOR UPDATE OF t`, [str(b.to_id), askId, me.type, me.id])).rows[0] : null; if (!t) fail(404, 'shop_not_found');
  if (!t.phone) fail(409, 'shop_phone_needed', { name: t.name });
  await c.query(`UPDATE market.shop_order o SET status = 'cancelled', reason = 'ร้านไม่ยืนยันในเวลา', version = version + 1, updated_at = now() WHERE o.to_id = $1 AND ${OVER}`, [t.to_id]); if ((await c.query(`SELECT 1 FROM market.shop_order WHERE to_id = $1 AND status IN ('placed', 'confirmed', 'done')`, [t.to_id])).rowCount) fail(409, 'already_ordered');
  const q = (await c.query('SELECT *, freight::float8 AS freight FROM market.shop_quote WHERE to_id = $1 ORDER BY rev DESC LIMIT 1', [t.to_id])).rows[0]; if (!q || q.kind !== 'quote') fail(409, 'no_quote'); if (Number(b.rev) !== q.rev) fail(409, 'price_changed'); if (q.valid_until <= new Date()) fail(409, 'price_over');
  const have = (await c.query('SELECT q.line_id, q.unit_price::float8 AS unit_price, q.qty::float8 AS qty, q.sub_name, l.seq, l.name, l.spec, l.unit, l.qty::float8 AS want FROM market.shop_quote_line q JOIN market.shop_ask_line l USING (line_id) WHERE q.quote_id = $1 ORDER BY l.seq', [q.quote_id])).rows;
  const rows = Array.isArray(b.lines) ? b.lines : have.map((l) => ({ line_id: l.line_id, qty: Math.min(l.qty, l.want) })); if (!rows.length || new Set(rows.map((x) => (x || {}).line_id)).size !== rows.length) bad('lines');
  const lines = rows.map((x) => { const l = have.find((y) => y.line_id === (x || {}).line_id); if (!l) bad('lines'); const n = num(x.qty, 'qty', { above: true, dp: 3, max: 1e7 }); if (n > l.qty) fail(409, 'more_than_offered', { name: l.name, qty: l.qty, unit: l.unit }); return { ...l, n }; }).sort((x, y) => x.seq - y.seq);
  const carry = q.deliver === 'pickup' ? 'buyer' : str(b.carry); if (!['buyer', 'shop'].includes(carry)) bad('carry'); const address = text(b.address, 'address', carry === 'shop' ? 2 : 0, 300) || null; const until = new Date(Math.max(new Date(q.valid_until).getTime(), Date.now() + 2 * 3600e3));
  const o = (await c.query(`INSERT INTO market.shop_order (to_id, shop_id, buyer_type, buyer_id, buyer_name, contact_name, contact_phone, request_id, quote_rev, shop_name, shop_phone, carry, deliver, place, province, address, need_by, freight, vat_extra, relation, note, confirm_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22) RETURNING order_id, order_no`,
    [t.to_id, t.shop_id, me.type, me.id, me.name, text(b.contact_name, 'contact_name', 2, 120), phone(b.contact_phone, 'contact_phone'), key, q.rev, t.name, t.phone, carry, q.deliver, q.place, t.province, address, t.need_by, carry === 'shop' ? q.freight : null, q.vat_extra, t.relation, text(b.note, 'note', 0, 300), until])).rows[0];
  for (const l of lines) await c.query('INSERT INTO market.shop_order_line (order_id, line_id, seq, name, spec, unit, unit_price, qty_first, qty) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)', [o.order_id, l.line_id, l.seq, l.sub_name || l.name, l.sub_name ? `แทน ${l.name}` : l.spec, l.unit, l.unit_price, l.n]); // eslint-disable-line no-await-in-loop
  await say(c, o.order_id, 'placed', 'buyer'); return o.order_id;
}
const HEAD = `SELECT o.order_id, o.order_no, o.to_id, o.shop_id, o.buyer_name, o.contact_name, o.contact_phone, o.quote_rev, o.shop_name, o.shop_phone, CASE WHEN ${OVER} THEN 'expired' ELSE o.status END AS status, o.carry, o.deliver, o.place, o.province, o.address, to_char(o.need_by, 'YYYY-MM-DD') AS need_by, o.freight::float8 AS freight, o.vat_extra, o.relation, o.note, o.confirm_by, o.confirmed_at, o.confirmed_how, o.confirmed_name, o.ready_at, o.boxes, o.kg::float8 AS kg, o.temp, o.change, o.reason, o.done_at, o.problem, o.version, o.created_at, o.updated_at, t.ask_id,
    b.bill_id, b.bill_no, b.status AS bill_status, b.boxes AS bill_boxes, b.boxes_delivered, b.delivered_at, b.freight::float8 AS bill_freight, q.name AS queue_name, q.hub_name AS queue_hub, q.contact_phone AS queue_phone, y.pickup, y.ship_no
  FROM market.shop_order o JOIN market.shop_ask_to t USING (to_id) LEFT JOIN LATERAL (SELECT x.bill_id, p.pickup, p.ship_no FROM market.shop_ship_order x JOIN market.shop_ship p USING (ship_id) JOIN logistics.queue_bill z USING (bill_id) WHERE x.order_id = o.order_id ORDER BY z.status IN ('cancelled', 'returned'), z.created_at DESC LIMIT 1) y ON true LEFT JOIN logistics.queue_bill b ON b.bill_id = y.bill_id LEFT JOIN logistics.truck_queue q ON q.queue_id = b.queue_id`;
async function dress(c, rows) {
  const ids = rows.map((o) => o.order_id); const all = ids.length ? (await c.query('SELECT order_id, line_id, name, spec, unit, unit_price::float8 AS unit_price, qty_first::float8 AS qty_first, qty::float8 AS qty FROM market.shop_order_line WHERE order_id = ANY($1::uuid[]) ORDER BY seq', [ids])).rows : [];
  return rows.map((o) => { const lines = all.filter((l) => l.order_id === o.order_id).map(({ order_id: _o, ...l }) => ({ ...l, amount: cents(l.unit_price * l.qty) })); const goods = cents(lines.reduce((n, l) => n + l.amount, 0)); const { bill_id: billId, bill_no: no, bill_status: st, bill_boxes: bx, boxes_delivered: got, delivered_at: at, bill_freight: fee, queue_name: qn, queue_hub: qh, queue_phone: qp, pickup, ship_no: sn, ...x } = o; const live = Boolean(billId) && !['cancelled', 'returned'].includes(st);
    return { ...x, lines, goods, total: cents(goods + (o.carry === 'shop' ? o.freight || 0 : 0)), bill: billId ? { bill_no: no, ship_no: sn, status: st, boxes: bx, boxes_delivered: got, delivered_at: at, freight: fee, queue: qn, hub: qh, phone: qp, pickup, live } : null, can_ship: o.status === 'confirmed' && o.carry === 'buyer' && !o.change && !live }; });
}
async function orderOf(c, me, id, lock = false) { await need(c); const o = isUuid(id) ? (await c.query(`SELECT * FROM market.shop_order WHERE order_id = $1 AND buyer_type = $2 AND buyer_id = $3${lock ? ' FOR UPDATE' : ''}`, [id, me.type, me.id])).rows[0] : null; if (!o) fail(404, 'order_not_found'); return o; }
const list = async (c, me) => { await need(c); return { open: await isOpen(c), orders: await dress(c, (await c.query(`${HEAD} WHERE o.buyer_type = $1 AND o.buyer_id = $2 ORDER BY o.status IN ('placed', 'confirmed') DESC, o.created_at DESC LIMIT 100`, [me.type, me.id])).rows) }; };
async function view(c, me, id) { await orderOf(c, me, id); const o = (await dress(c, (await c.query(`${HEAD} WHERE o.order_id = $1`, [id])).rows))[0]; return { ...o, open: await isOpen(c), events: (await c.query('SELECT kind, note, actor, created_at FROM market.shop_order_event WHERE order_id = $1 ORDER BY event_id', [id])).rows }; }
/** ใบล่าสุดของแต่ละร้านในคำขอราคา */
const forAsk = async (c, askId) => (await ready(c) ? new Map((await dress(c, (await c.query(`SELECT DISTINCT ON (w.to_id) w.* FROM (${HEAD} WHERE t.ask_id = $1) w ORDER BY w.to_id, w.created_at DESC`, [askId])).rows)).map((o) => [o.to_id, { order_id: o.order_id, order_no: o.order_no, status: o.status, total: o.total, change: Boolean(o.change) }])) : null);
async function share(c, me, id, b) {
  const o = await orderOf(c, me, id, true); const via = str(b.via); if (!['line', 'sms', 'copy'].includes(via)) bad('via'); if (!['placed', 'confirmed'].includes(o.status) || (o.status === 'placed' && o.confirm_by <= new Date())) fail(409, 'order_closed'); if ((await c.query('SELECT count(*)::int AS n FROM market.shop_order_link WHERE order_id = $1', [id])).rows[0].n >= MAX_LINKS) fail(409, 'too_many_links', { max: MAX_LINKS });
  const token = crypto.randomBytes(24).toString('base64url'); await c.query('INSERT INTO market.shop_order_link (order_id, token_hash, via, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))', [id, hash(token), via, LINK_DAYS]); return { token, phone: o.shop_phone, confirm_by: o.confirm_by };
}
const ships = () => require('./shopShip'); // eslint-disable-line global-require
/** ลำดับการล็อก: ผู้ซื้อ → คำขอค่าส่ง หรือคำสั่งซื้อ จึงไม่ค้างกันกับการตกลงค่าส่ง (lib/shopShip.js) */
const lockBuyer = (c, type, id) => c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`shopship:${type}:${id}`]);
async function act(c, me, id, what, b) {
  await lockBuyer(c, me.type, me.id); const o = await orderOf(c, me, id, true); if (Number(b.version) !== o.version) fail(409, 'changed_by_other');
  if (what === 'cancel') { if (!['placed', 'confirmed'].includes(o.status)) fail(409, 'order_closed'); if (await booked(c, id)) fail(409, 'order_booked'); const why = text(b.reason, 'reason', 3, 300); await put(c, o, `status = 'cancelled', reason = $2, change = NULL, code_hash = NULL`, [why]); await say(c, id, 'cancelled', 'buyer', why); await ships().dropOrder(c, id); return; }
  if (what === 'answer') {
    if (o.status !== 'confirmed' || !o.change) fail(409, 'no_change'); const yes = b.accept === true; if (!yes) { await put(c, o, 'change = NULL'); await say(c, id, 'change_kept', 'buyer'); return; } const x = o.change;
    for (const l of x.lines) await c.query('UPDATE market.shop_order_line SET qty = $3 WHERE order_id = $1 AND line_id = $2', [id, l.line_id, l.qty]); // eslint-disable-line no-await-in-loop
    await put(c, o, 'change = NULL, ready_at = $2, boxes = $3, kg = $4', [x.ready_at, x.boxes, x.kg]); await say(c, id, 'change_accepted', 'buyer'); await ships().goodsChanged(c, id); return;
  }
  if (what === 'done') { if (o.status !== 'confirmed') fail(409, 'order_closed'); if ((await c.query(`SELECT 1 FROM market.shop_ship_order x JOIN logistics.queue_bill b USING (bill_id) WHERE x.order_id = $1 AND b.status IN ('draft', 'confirmed', 'assigned', 'out')`, [id])).rowCount) fail(409, 'still_moving'); const why = text(b.problem, 'problem', 0, 300) || null; if (why && why.length < 3) bad('problem'); await put(c, o, `status = 'done', done_at = now(), problem = $2, change = NULL`, [why]); await say(c, id, 'done', 'buyer', why); await ships().dropOrder(c, id); return; }
  fail(404, 'action_not_found');
}

// ------------------------------------------------------------------ ร้าน (เปิดจากลิงก์คำสั่งซื้อ หรือลิงก์ขอราคาเดิมของร้านเดียวกัน)
async function linked(c, token, lock = false) {
  await need(c); const h = TOKEN_RE.test(str(token)) ? hash(str(token)) : null; if (!h) fail(404, 'link_not_found');
  const id = ((await c.query('SELECT order_id FROM market.shop_order_link WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()', [h])).rows[0] || (await c.query(`SELECT o.order_id FROM market.shop_ask_link k JOIN market.shop_order o USING (to_id) WHERE k.token_hash = $1 AND k.revoked_at IS NULL AND k.created_at > now() - make_interval(days => $2) ORDER BY o.created_at DESC LIMIT 1`, [h, LINK_DAYS])).rows[0] || {}).order_id; if (!id) fail(404, 'link_not_found');
  return (await c.query(`SELECT * FROM market.shop_order WHERE order_id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
}
const over = (o) => o.status === 'placed' && o.confirm_by <= new Date();
async function guest(c, token) {
  const l = await linked(c, token); const o = (await dress(c, (await c.query(`${HEAD} WHERE o.order_id = $1`, [l.order_id])).rows))[0];
  return { order_no: o.order_no, status: o.status, version: o.version, buyer: o.buyer_name, contact_name: o.contact_name, contact_phone: o.contact_phone, shop: o.shop_name, phone: A.maskPhone(A.normalizePhone(l.shop_phone) || l.shop_phone), province: o.province, address: o.carry === 'shop' ? o.address : null, need_by: o.need_by, carry: o.carry, deliver: o.deliver, place: o.place, freight: o.freight, vat_extra: o.vat_extra, note: o.note, confirm_by: o.confirm_by, confirmed_at: o.confirmed_at, ready_at: o.ready_at, boxes: o.boxes, kg: o.kg, temp: o.temp, change: o.change, reason: o.reason, lines: o.lines, goods: o.goods, total: o.total, terms: TERMS, sms: SMS.configured(),
    bill: o.bill && o.bill.live ? { bill_no: o.bill.bill_no, status: o.bill.status, queue: o.bill.queue, hub: o.bill.hub, phone: o.bill.phone, pickup: o.bill.pickup } : null };
}
/** ส่งรหัสไปเบอร์ร้านในสมุดเท่านั้น · ส่งหลังบันทึกแล้ว */
async function askCode(c, token) {
  const o = await linked(c, token, true); if (over(o)) fail(409, 'order_over'); if (o.status !== 'placed') fail(409, 'order_closed'); if (!SMS.configured()) fail(503, 'sms_off'); const to = A.normalizePhone(o.shop_phone); if (!to) fail(409, 'bad_shop_phone'); const key = A.hmacHex('shop-order-phone', to);
  const n = (await c.query(`SELECT count(*) FILTER (WHERE created_at > now() - interval '1 minute')::int AS now, count(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS hour, count(*)::int AS day FROM market.shop_order_sms WHERE phone_key = $1 AND NOT failed AND created_at > now() - interval '1 day'`, [key])).rows[0]; if (n.now) fail(429, 'wait_a_minute'); if (n.hour >= 5 || n.day >= 15) fail(429, 'sms_limit');
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0'); await c.query('UPDATE market.shop_order SET code_hash = $2, code_until = now() + make_interval(mins => $3), code_tries = 0 WHERE order_id = $1', [o.order_id, A.hmacHex('shop-order', `${o.order_id}:${code}`), CODE_MIN]); const id = (await c.query('INSERT INTO market.shop_order_sms (order_id, phone_key) VALUES ($1, $2) RETURNING sms_id', [o.order_id, key])).rows[0].sms_id;
  return { after: { phone: to, sms_id: id, body: `รหัส ${code} ใช้ยืนยันรับคำสั่งซื้อ ${o.order_no} จาก ${o.buyer_name.slice(0, 40)} ใน AgroLink ภายใน ${CODE_MIN} นาที ถ้าไม่ได้ขอ ไม่ต้องทำอะไร` }, minutes: CODE_MIN };
}
const smsFailed = (c, id) => c.query('UPDATE market.shop_order_sms SET failed = true WHERE sms_id = $1', [id]);
/** บัญชีที่เข้าสู่ระบบอยู่ ใช้แทนรหัสได้เมื่อผูกเบอร์เดียวกับร้านแล้ว หรือเป็นองค์กรของร้านที่ผู้ซื้อเคยซื้อในตลาด */
async function accountOk(c, o, bearer) {
  let p = null; try { p = jwt.verify(String(bearer || '').replace(/^Bearer\s+/i, ''), process.env.JWT_SECRET); } catch (e) { fail(401, 'login_needed'); } if ((p.typ && p.typ !== 'access') || !['farmer', 'organization', 'member'].includes(p.subjectType) || !isUuid(p.subjectId)) fail(401, 'login_needed');
  const same = (await c.query(`SELECT 1 FROM authn.login_identity WHERE subject_type = $1 AND subject_id = $2 AND kind = 'phone' AND value = $3 AND revoked_at IS NULL`, [p.subjectType, p.subjectId, A.normalizePhone(o.shop_phone)])).rowCount > 0 || (p.subjectType === 'organization' && (await c.query(`SELECT 1 FROM market.my_shop s JOIN identity.organization g ON g.org_id = s.seller_org_id WHERE s.shop_id = $1 AND s.seller_org_id = $2 AND g.kyb_status = 'Verified'`, [o.shop_id, p.subjectId])).rowCount > 0); if (!same) fail(403, 'account_mismatch');
}
const readGoods = (b) => { const at = when(b.ready_at, 'ready_at'); if (at < Date.now() - 36e5 || at > Date.now() + 60 * 864e5) bad('ready_at'); return { ready_at: at, boxes: num(b.boxes, 'boxes', { min: 1, max: 1e4, dp: 0 }), kg: num(b.kg, 'kg', { above: true, dp: 2, max: 6e4 }) }; };
/** ผลรหัสผิดต้องบันทึกจำนวนครั้ง จึงคืนค่าแทนการโยน error ในธุรกรรม */
async function confirm(c, token, b, bearer) {
  const o = await linked(c, token, true); if (['confirmed', 'done'].includes(o.status)) return {}; if (over(o)) fail(409, 'order_over'); if (o.status !== 'placed') fail(409, 'order_closed'); if (Number(b.version) !== o.version) fail(409, 'changed_by_other'); if (b.terms !== TERMS) bad('terms');
  const g = readGoods(b); const temp = str(b.temp); if (!TEMPS.includes(temp)) bad('temp'); const name = text(b.name, 'name', 2, 120); const byAccount = b.account === true;
  if (byAccount) await accountOk(c, o, bearer); else {
    if (!o.code_hash || o.code_until <= new Date()) fail(409, 'code_expired'); if (o.code_tries >= TRIES) fail(409, 'code_locked');
    if (!A.safeEqualHex(o.code_hash, A.hmacHex('shop-order', `${o.order_id}:${str(b.code)}`))) { await c.query('UPDATE market.shop_order SET code_tries = code_tries + 1 WHERE order_id = $1', [o.order_id]); return { wrong: true, left: TRIES - o.code_tries - 1 }; }
  }
  await put(c, o, `status = 'confirmed', confirmed_at = now(), confirmed_how = $2, confirmed_name = $3, terms_version = $4, ready_at = $5, boxes = $6, kg = $7, temp = $8, code_hash = NULL, code_until = NULL`, [byAccount ? 'account' : 'sms', name, TERMS, g.ready_at, g.boxes, g.kg, temp]); await say(c, o.order_id, 'confirmed', 'shop', name); await tell(c, o, 'ร้านยืนยันคำสั่งซื้อแล้ว', `${o.shop_name} ยืนยัน ${o.order_no} ${g.boxes} กล่อง`); return {};
}
async function decline(c, token, b) {
  const p = await linked(c, token); await lockBuyer(c, p.buyer_type, p.buyer_id); const o = await linked(c, token, true); if (o.status === 'declined') return; if (!['placed', 'confirmed'].includes(o.status)) fail(409, 'order_closed'); const why = text(b.reason, 'reason', 3, 300);
  if (o.status === 'placed') { await put(c, o, `status = 'declined', reason = $2, code_hash = NULL`, [why]); await say(c, o.order_id, 'declined', 'shop', why); await tell(c, o, 'ร้านไม่รับคำสั่งซื้อ', `${o.shop_name} ไม่รับ ${o.order_no}: ${why}`); return; }
  if (Number(b.version) !== o.version) fail(409, 'changed_by_other'); if (await booked(c, o.order_id)) fail(409, 'order_booked'); await put(c, o, `status = 'cancelled', reason = $2, change = NULL`, [why]); await say(c, o.order_id, 'cancelled', 'shop', why); await ships().dropOrder(c, o.order_id); await tell(c, o, 'ร้านยกเลิกคำสั่งซื้อ', `${o.shop_name} ยกเลิก ${o.order_no}: ${why}`);
}
/** ของไม่ครบหรือเลื่อนเวลา · รอผู้ซื้อตอบ ระหว่างนี้รวมขนส่งไม่ได้ */
async function change(c, token, b) {
  const o = await linked(c, token, true); if (o.status !== 'confirmed') fail(409, 'order_closed'); if (Number(b.version) !== o.version) fail(409, 'changed_by_other'); if (await booked(c, o.order_id)) fail(409, 'order_booked'); const g = readGoods(b); const have = (await c.query('SELECT line_id, name, unit, qty::float8 AS qty, qty_first::float8 AS first FROM market.shop_order_line WHERE order_id = $1 ORDER BY seq', [o.order_id])).rows;
  const lines = have.map((l) => { const x = (Array.isArray(b.lines) ? b.lines : []).find((y) => y && y.line_id === l.line_id); const n = x ? num(x.qty, 'qty', { min: 0, dp: 3, max: 1e7 }) : l.qty; if (n > l.first) fail(409, 'more_than_offered', { name: l.name, qty: l.first, unit: l.unit }); return { line_id: l.line_id, name: l.name, unit: l.unit, was: l.qty, qty: n }; }); if (!lines.some((l) => l.qty > 0)) bad('lines');
  const x = { ...g, ready_at: g.ready_at.toISOString(), lines, reason: text(b.reason, 'reason', 3, 300) }; await put(c, o, 'change = $2', [JSON.stringify(x)]); await say(c, o.order_id, 'change', 'shop', x.reason); await tell(c, o, 'ร้านขอแก้คำสั่งซื้อ', `${o.shop_name} ${o.order_no}: ${x.reason} เปิดดูแล้วเลือกว่าจะรับหรือไม่`);
}
module.exports = { TERMS, ready, need, isOpen, orderOf, LIVE_BILL, say, tell, dress, HEAD, place, list, view, forAsk, share, act, guest, askCode, smsFailed, confirm, decline, change };
