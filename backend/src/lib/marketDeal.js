/**
 * ต่อรองราคาสินค้ากับร้าน (จัดซื้ออัจฉริยะ ช่วง 2 · grant_market_sourcing_sp2.sql · FR-04)
 *   open()       ผู้ซื้อเสนอราคาต่อหน่วยของสินค้า ร้าน และจำนวนที่แน่นอน → ร้านตกลง เสนอกลับ หรือไม่ตกลง · เก็บทุกครั้งใน market.deal_step
 *   priceWith()  ราคาที่ตกลงแล้ว ใช้เฉพาะผู้ซื้อรายนั้น จำนวนเท่านั้น จนหมดเวลา · ถูกกว่าราคาปกติเท่านั้นจึงใช้
 *   use()        สั่งซื้อแล้ว = ใช้ราคานั้นหมดสิทธิ์ (ครั้งเดียว)
 *   offer()      ผู้ซื้อเสนอซื้อจากหน้าสินค้าหรือหน้าตู้ พร้อมวิธีรับของ (deal.ship · grant_market_offer_media_om1.sql) → ฝ่ายใดกดตกลง settle() เปิดคำสั่งซื้อและกันของในธุรกรรมเดียว
 *                ของไม่พอตอนกดตกลง = ไม่ตกลงและไม่ตัดอะไร · รับเองยืนยันทันที · ให้ร้านส่ง ร้านแจ้งค่าส่งแล้วผู้ซื้อยืนยัน
 * ร้านอื่นและผู้ซื้ออื่นไม่เห็นการต่อรอง · ระบบไม่เสนอหรือตกลงราคาแทนใคร
 */
const M = require('./marketCore');
const WN = require('./workNotify');

const { fail, bad, str, num, text, isUuid } = M;
const HOUR = 3600e3; const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100; const baht = (n) => Number(n).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let on = false; let ships = false;
const sale = () => require('./marketSale'); // eslint-disable-line global-require
/** รัน SQL ข้อเสนอซื้อแล้วหรือยัง */
const offerReady = async (c) => { if (!ships) ships = (await c.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'market' AND table_name = 'deal' AND column_name = 'ship'`)).rowCount > 0; return ships; };
/** ยังไม่รัน SQL ช่วง 2 = ไม่มีการต่อรอง ระบบราคาเดิมทำงานตามปกติ */
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('market.deal') IS NOT NULL AS ok`)).rows[0].ok; return on; };
const DEAL = `SELECT d.*, d.qty::float8 AS qty, d.list_price::float8 AS list_price, d.price::float8 AS price, (d.status IN ('seller', 'buyer', 'agreed') AND d.expires_at <= now()) AS late, p.name AS product, p.unit, b.name AS branch_name, o.org_name AS seller, t.tail_no
  FROM market.deal d JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = d.branch_id JOIN identity.organization o ON o.org_id = d.seller_org_id LEFT JOIN market.tail t ON t.tail_id = d.tail_id`;
const step = (c, id, side, action, price, note, actor) => c.query('INSERT INTO market.deal_step (deal_id, side, action, price, note, actor) VALUES ($1, $2, $3, $4, $5, $6)', [id, side, action, price, note, actor]);
const buyerTo = (d) => (WN.who(d.buyer_type, d.buyer_id));
const tellSeller = (c, d, title, body) => WN.add(c, { org: d.seller_org_id }, { kind: 'market_deal', id: d.deal_id }, title, body, '/inputsupplier/market.html#deals');
const tellBuyer = (c, d, title, body) => WN.add(c, buyerTo(d), { kind: 'market_deal', id: d.deal_id }, title, body, d.ship ? '/market.html#offers' : '/market.html#lists');
const what = (d) => `${d.product} ${d.qty.toLocaleString('th-TH')} ${d.unit} หน่วยละ ${baht(d.price)} บาท`;
const out = (d, steps) => ({ deal_id: d.deal_id, deal_no: d.deal_no, product: d.product, unit: d.unit, branch_name: d.branch_name, tail_no: d.tail_no, seller: d.seller, buyer: d.buyer_name, qty: d.qty, list_price: d.list_price, price: d.price, ...(d.ship ? { mode: d.ship.mode, deliver_to: d.ship.deliver_to ? { address: d.ship.deliver_to.address, province: d.ship.deliver_to.province } : null, sale_id: d.sale_id } : {}), status: d.late ? 'expired' : d.status, expires_at: d.expires_at, updated_at: d.updated_at, steps: steps.filter((s) => s.deal_id === d.deal_id).map((s) => ({ side: s.side, action: s.action, price: s.price, note: s.note, at: s.created_at })) });
const withSteps = async (c, rows) => { const steps = rows.length ? (await c.query('SELECT deal_id, side, action, price::float8 AS price, note, created_at FROM market.deal_step WHERE deal_id = ANY($1::uuid[]) ORDER BY step_id', [rows.map((r) => r.deal_id)])).rows : []; return rows.map((r) => out(r, steps)); };

async function priceWith(c, me, x, normal) {
  if (!normal || !me || !(await ready(c))) return normal;
  const d = (await c.query(`SELECT deal_id, price::float8 AS price FROM market.deal WHERE buyer_type = $1 AND buyer_id = $2 AND product_id = $3 AND branch_id = $4 AND tail_id IS NOT DISTINCT FROM $5::uuid AND qty = $6 AND status = 'agreed' AND expires_at > now()`, [me.type, me.id, x.product_id, x.branch_id, x.tail_id || null, x.qty])).rows[0];
  return d && d.price < normal.unit_price ? { ...normal, unit_price: d.price, amount: cents(d.price * x.qty), price_set_id: null, deal_id: d.deal_id } : normal;
}
/** หลังสร้างคำสั่งซื้อ: แถวใบเสนอราคาที่ใช้ราคาตกลง · ใช้ไปแล้วในคำสั่งซื้ออื่น = ยกเลิกทั้งธุรกรรม */
async function use(c, lines, sales) {
  for (const l of lines.filter((x) => x.deal_id)) { const s = sales.find((y) => y.branch_id === l.branch_id); const r = await c.query(`UPDATE market.deal SET status = 'used', sale_id = $2, updated_at = now() WHERE deal_id = $1 AND status = 'agreed'`, [l.deal_id, s.sale_id]); if (!r.rowCount) fail(409, 'deal_used', { name: l.name }); } // eslint-disable-line no-await-in-loop
}
/** ตกลงแล้ว: เปิดคำสั่งซื้อแทนผู้ซื้อตามที่เสนอไว้ และกันของทันที · ราคาหน้าร้านลดลงต่ำกว่าแล้ว ผู้ซื้อได้ราคาที่ต่ำกว่า */
async function settle(c, d, side, b, actor) {
  const S = sale(); const buyer = { type: d.buyer_type, id: d.buyer_id, name: d.buyer_name }; const { mode, deliver_to: to } = d.ship;
  const k = await S.quote(c, buyer, { tail_id: d.tail_id || undefined, lines: [{ product_id: d.product_id, branch_id: d.branch_id, qty: d.qty }], modes: { [d.branch_id]: mode }, ...(to ? { deliver_to: to } : {}) });
  const id = (await S.place(c, buyer, { quote_id: k.quote_id }, { deal: true })).sales[0].sale_id; await c.query(`UPDATE market.deal SET status = 'used', sale_id = $2, updated_at = now() WHERE deal_id = $1`, [d.deal_id, id]);
  const row = async () => (await c.query('SELECT * FROM market.sale WHERE sale_id = $1 FOR UPDATE', [id])).rows[0]; let s = await row();
  if (s.status === 'placed' && (side === 'seller' || mode !== 'seller_delivers')) { await S.confirm(c, s, 'seller', { shipping_fee: b.shipping_fee }, side === 'seller' ? actor : 'system'); s = await row(); }
  return s;
}
/** เสนอซื้อจากหน้าสินค้าหรือหน้าตู้ · ตรวจจำนวน ของที่เหลือ และพื้นที่ส่งด้วยใบเสนอราคาเดียวกับการสั่งซื้อปกติ */
async function offer(c, me, b, actor) {
  if (!(await ready(c)) || !(await offerReady(c))) fail(409, 'deal_closed'); const mode = str(b.mode) || 'pickup'; const branch = str(b.branch_id); const tail = str(b.tail_id) || null;
  if (tail && isUuid(tail) && (await c.query(`SELECT 1 FROM market.tail WHERE tail_id = $1 AND NOT nego`, [tail])).rowCount) fail(409, 'price_fixed');
  const k = await sale().quote(c, me, { tail_id: tail || undefined, lines: [{ product_id: b.product_id, branch_id: branch, qty: b.qty }], modes: { [branch]: mode }, ...(mode === 'pickup' ? {} : { deliver_to: b.deliver_to }) }); const l = k.groups[0].lines[0];
  await c.query('DELETE FROM market.quote WHERE quote_id = $1', [k.quote_id]); if ((await c.query('SELECT fuel_type FROM market.product WHERE product_id = $1', [l.product_id])).rows[0].fuel_type) fail(409, 'deal_closed');
  const id = await open(c, me, { product_id: l.product_id, branch_id: branch, tail_id: tail, qty: l.qty }, l.unit_price, b, actor, { mode, deliver_to: mode === 'pickup' ? null : k.deliver_to }); return id;
}
const LATE = `status IN ('seller', 'buyer', 'agreed') AND expires_at <= now()`;
/** o = ตัวเลือกจาก marketSourcing (จำนวนผ่านขั้นต่ำและของพอแล้ว) · now = ราคาปกติ ณ จำนวนนั้น */
async function open(c, me, o, now, b, actor, ship = null) {
  if (!(await ready(c))) fail(409, 'deal_closed'); const price = num(b.price, 'price', { above: true, dp: 2, max: 1e9 }); if (price >= now) fail(409, 'not_lower', { price: now });
  await c.query(`UPDATE market.deal SET status = 'expired', updated_at = now() WHERE ${LATE} AND buyer_type = $1 AND buyer_id = $2`, [me.type, me.id]);
  if ((await c.query(`SELECT 1 FROM market.deal WHERE buyer_type = $1 AND buyer_id = $2 AND product_id = $3 AND branch_id = $4 AND tail_id IS NOT DISTINCT FROM $5::uuid AND status IN ('seller', 'buyer', 'agreed')`, [me.type, me.id, o.product_id, o.branch_id, o.tail_id || null])).rowCount) fail(409, 'deal_open');
  if ((await c.query(`SELECT count(*)::int AS n FROM market.deal WHERE buyer_type = $1 AND buyer_id = $2 AND status = 'seller'`, [me.type, me.id])).rows[0].n >= 30) fail(409, 'too_many_waiting', { limit: 30 });
  const id = (await c.query(`INSERT INTO market.deal (buyer_type, buyer_id, buyer_name, seller_org_id, branch_id, product_id, tail_id, qty, list_price, price, expires_at) SELECT $1, $2, $3, b.org_id, b.branch_id, $5, $6, $7, $8, $9, now() + interval '24 hours' FROM market.branch b WHERE b.branch_id = $4 RETURNING deal_id`, [me.type, me.id, me.name, o.branch_id, o.product_id, o.tail_id || null, o.qty, now, price])).rows[0].deal_id;
  if (ship) await c.query('UPDATE market.deal SET ship = $2 WHERE deal_id = $1', [id, JSON.stringify(ship)]); await step(c, id, 'buyer', 'offer', price, text(b.note, 'note', 0, 300), actor); const d = (await c.query(`${DEAL} WHERE d.deal_id = $1`, [id])).rows[0]; await tellSeller(c, d, ship ? 'มีลูกค้าเสนอซื้อ' : 'ผู้ซื้อขอต่อราคา', `${d.buyer_name}: ${what(d)} (ราคาปกติ ${baht(d.list_price)})`); return id;
}
/** ตอบ: side = ฝ่ายที่กด · action = accept | offer { price } | reject (ร้าน) | cancel (ผู้ซื้อ) */
async function answer(c, where, args, id, side, b, actor) {
  const d = isUuid(id) && (await ready(c)) ? (await c.query(`${DEAL} WHERE d.deal_id = $1 AND ${where} FOR UPDATE OF d`, [id, ...args])).rows[0] : null; if (!d) fail(404, 'deal_not_found'); const act = str(b.action); const note = text(b.note, 'note', 0, 300);
  if (d.late) fail(409, 'deal_expired'); const mine = d.status === side; const set = (st, price, hours) => c.query(`UPDATE market.deal SET status = $2, price = $3, expires_at = CASE WHEN $4::int IS NULL THEN expires_at ELSE now() + make_interval(hours => $4::int) END, updated_at = now() WHERE deal_id = $1`, [id, st, price, hours]);
  if (act === 'cancel' && side === 'buyer') { if (!['seller', 'buyer', 'agreed'].includes(d.status)) fail(409, 'deal_done'); await set('cancelled', d.price, null); await step(c, id, side, 'cancel', null, note, actor); if (d.status !== 'buyer') await tellSeller(c, d, 'ผู้ซื้อยกเลิกการต่อราคา', what(d)); return; }
  if (!mine) fail(409, ['seller', 'buyer'].includes(d.status) ? 'not_your_turn' : 'deal_done'); const hours = side === 'seller' ? num(b.hours ?? 24, 'hours', { min: 1, max: 168, dp: 0 }) : null; const tell = side === 'seller' ? tellBuyer : tellSeller;
  if (act === 'accept' && d.ship) {
    await set('agreed', d.price, 24); await step(c, id, side, 'accept', d.price, note, actor); const s = await settle(c, d, side, b, actor);
    const next = { priced: 'ร้านแจ้งค่าส่งแล้ว รอคุณยืนยัน', placed: 'รอร้านแจ้งค่าส่ง' }[s.status] || 'กันของให้แล้ว'; if (side === 'seller') await tellBuyer(c, d, 'ร้านตกลงขายตามที่คุณเสนอ', `${what(d)} · ${s.sale_no} ${next}`); else await tellSeller(c, d, 'ผู้ซื้อตกลงราคาที่คุณเสนอ', `${what(d)} · ${s.sale_no} ${s.status === 'placed' ? 'กันของแล้ว แจ้งค่าส่งให้ผู้ซื้อยืนยัน' : 'กันของให้แล้ว'}`); return;
  }
  if (act === 'accept') { await set('agreed', d.price, hours); await step(c, id, side, 'accept', d.price, note, actor); await tell(c, d, side === 'seller' ? 'ร้านตกลงราคาที่คุณต่อ' : 'ผู้ซื้อตกลงราคาที่คุณเสนอ', what(d)); return; }
  if (act === 'reject' && side === 'seller') { await set('rejected', d.price, null); await step(c, id, side, 'reject', null, note, actor); await tell(c, d, 'ร้านไม่ลดราคาตามที่ต่อ', `${what(d)}${note ? ` — ${note}` : ''}`); return; }
  if (act !== 'offer') bad('action'); const price = num(b.price, 'price', { above: true, dp: 2, max: 1e9 }); if (price >= d.list_price) fail(409, 'not_lower', { price: d.list_price }); if (price === d.price) bad('price');
  await set(side === 'seller' ? 'buyer' : 'seller', price, side === 'seller' ? hours : 24); await step(c, id, side, 'offer', price, note, actor); await tell(c, d, side === 'seller' ? 'ร้านเสนอราคากลับ' : 'ผู้ซื้อต่อราคาอีกครั้ง', what({ ...d, price }));
}
const byBuyer = (c, me, id, b, actor) => answer(c, 'd.buyer_type = $2 AND d.buyer_id = $3', [me.type, me.id], id, 'buyer', b, actor);
const bySeller = (c, org, branches, id, b, actor) => answer(c, 'd.seller_org_id = $2 AND ($3::uuid[] IS NULL OR d.branch_id = ANY($3::uuid[]))', [org, branches], id, 'seller', b, actor);
/** การต่อรองล่าสุดของผู้ซื้อ แยกตามสินค้า|สาขา|ตู้ */
async function forBuyer(c, me) {
  if (!(await ready(c))) return new Map(); const rows = (await c.query(`${DEAL} WHERE d.buyer_type = $1 AND d.buyer_id = $2 AND (d.status IN ('seller', 'buyer', 'agreed') OR (d.status = 'rejected' AND d.updated_at > now() - interval '3 days')) ORDER BY d.created_at LIMIT 300`, [me.type, me.id])).rows; const list = await withSteps(c, rows); const m = new Map();
  rows.forEach((r, i) => { if (list[i].status !== 'expired') m.set(`${r.product_id}|${r.branch_id}|${r.tail_id || ''}`, list[i]); }); return m;
}
/** ข้อเสนอซื้อของผู้ซื้อ (หน้า #offers) */
const offersOf = async (c, me) => ((await ready(c)) && (await offerReady(c)) ? withSteps(c, (await c.query(`${DEAL} WHERE d.buyer_type = $1 AND d.buyer_id = $2 AND d.ship IS NOT NULL AND d.updated_at > now() - interval '60 days' ORDER BY (d.status = 'buyer' AND d.expires_at > now()) DESC, d.updated_at DESC LIMIT 100`, [me.type, me.id])).rows) : []);
const counts = async (c, me) => ((await ready(c)) && (await offerReady(c)) ? { offers_open: true, ...(await c.query(`SELECT count(*)::int AS offers, count(*) FILTER (WHERE status = 'buyer' AND expires_at > now())::int AS offers_todo FROM market.deal WHERE buyer_type = $1 AND buyer_id = $2 AND ship IS NOT NULL AND updated_at > now() - interval '60 days'`, [me.type, me.id])).rows[0] } : {});
/** ของที่เหลือตอนนี้ของแต่ละข้อเสนอ ให้ร้านเห็นก่อนกดตกลง */
const leftOf = async (c, rows) => new Map((rows.length ? (await c.query(`SELECT d.deal_id, CASE WHEN d.tail_id IS NULL THEN market.available(d.product_id, d.branch_id) ELSE COALESCE((SELECT sum(l.on_hand - l.reserved) FROM market.lot l WHERE l.tail_id = d.tail_id AND l.product_id = d.product_id AND (l.status = 'ok' OR l.hold_by = 'tail')), 0) END::float8 AS n FROM market.deal d WHERE d.deal_id = ANY($1::uuid[])`, [rows.map((r) => r.deal_id)])).rows : []).map((r) => [r.deal_id, r.n]));
const forSeller = async (c, org, branches) => { const rows = await sellerRows(c, org, branches); const left = await leftOf(c, rows.filter((r) => ['seller', 'buyer'].includes(r.status))); return rows.map((r) => ({ ...r, left: left.has(r.deal_id) ? left.get(r.deal_id) : null })); };
const sellerRows = async (c, org, branches) => ((await ready(c)) ? withSteps(c, (await c.query(`${DEAL} WHERE d.seller_org_id = $1 AND ($2::uuid[] IS NULL OR d.branch_id = ANY($2::uuid[])) AND d.updated_at > now() - interval '60 days' ORDER BY (d.status = 'seller' AND d.expires_at > now()) DESC, d.updated_at DESC LIMIT 200`, [org, branches])).rows) : []);
const todo = async (c, org, branches) => ((await ready(c)) ? (await c.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE status = 'seller' AND expires_at > now())::int AS todo FROM market.deal WHERE seller_org_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[]))`, [org, branches])).rows[0] : { n: 0, todo: 0 });
const tick = async (c) => ((await ready(c)) ? (await c.query(`UPDATE market.deal SET status = 'expired', updated_at = now() WHERE ${LATE}`)).rowCount : 0);
module.exports = { offer, offersOf, counts, ready, priceWith, use, open, byBuyer, bySeller, forBuyer, forSeller, todo, tick };
