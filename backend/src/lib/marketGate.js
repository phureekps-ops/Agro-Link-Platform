/**
 * ขายหน้าโรงงานหรือหน้าแผง (db/grant_market_plant_pl1.sql): ลูกค้าเดินเข้ามาซื้อ — ตัดสต๊อกเดียวกับที่ขายผ่านตลาด ของที่กันไว้ให้คำสั่งซื้อขายซ้ำไม่ได้
 *   sheet()  สินค้าที่ขายได้พร้อมราคา รายการวันนี้ ยอดรวม และลูกค้าที่สั่งไว้แล้วจะมารับ
 *   sell()   ตัดล็อตที่หมดอายุก่อนก่อน · กดซ้ำด้วย request_id เดิมไม่ตัดซ้ำ · พนักงานสต๊อกขายได้ตามราคาระบบ เจ้าของและผู้จัดการแก้ราคาได้
 *   undo()   ยกเลิกรายการของวันนี้: ของกลับเข้าล็อตเดิม · paid() รับเงินของรายการที่ค้างจ่าย
 * เป็นการขายตรงของร้าน ไม่ใช่คำสั่งซื้อผ่านตลาด จึงไม่มีค่าธรรมเนียม AgroLink · ย้อนกลับจากล็อตถึงผู้ซื้อได้ (lib/marketQuality.js)
 */
const M = require('./marketCore');
const PR = require('./stallPromo');

const { fail, bad, str, isUuid, text, num } = M;

const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100; const r3 = (n) => Math.round(n * 1000) / 1000; const TODAY = `(now() AT TIME ZONE 'Asia/Bangkok')::date`;
let on = false;
async function ready(c) { if (!on) on = (await c.query(`SELECT to_regclass('market.counter_line') IS NOT NULL AS ok`)).rows[0].ok; return on; }
const LIST = `SELECT s.counter_id, s.counter_no, s.buyer_name, s.buyer_phone, s.pay, s.total::float8 AS total, s.status, s.void_reason, s.paid_at, s.created_at, (s.created_at AT TIME ZONE 'Asia/Bangkok')::date = ${TODAY} AS today, b.name AS branch_name, (SELECT json_agg(json_build_object('name', l.name, 'unit', l.unit, 'qty', l.qty, 'unit_price', l.unit_price, 'amount', l.amount) ORDER BY l.seq) FROM market.counter_line l WHERE l.counter_id = s.counter_id) AS lines
   FROM market.counter_sale s JOIN market.branch b USING (branch_id) WHERE s.org_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[]))`;
async function totals(c, me, branches) {
  if (!(await ready(c))) return null; return (await c.query(`SELECT count(*)::int AS orders, COALESCE(sum(total), 0)::float8 AS amount, COALESCE(sum(total) FILTER (WHERE pay = 'cash'), 0)::float8 AS cash, COALESCE(sum(total) FILTER (WHERE pay = 'transfer'), 0)::float8 AS transfer, COALESCE(sum(total) FILTER (WHERE pay = 'later'), 0)::float8 AS later
     FROM market.counter_sale s WHERE s.org_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[])) AND s.status = 'ok' AND (s.created_at AT TIME ZONE 'Asia/Bangkok')::date = ${TODAY}`, [me, branches])).rows[0];
}
/** ลูกค้าที่สั่งผ่านระบบแล้วเลือกมารับเอง ยังรับไม่ครบ */
const pickups = async (c, me, branches) => (await c.query(`SELECT s.sale_id, s.sale_no, s.buyer_name, s.slot_from, s.slot_to, b.name AS branch_name, m.total::float8 AS total, s.pay_when = 'before' AND m.balance > 0 AS unpaid, to_jsonb(s)->>'weigh_state' AS weigh_state, m.balance::float8 AS balance, (SELECT json_agg(json_build_object('name', l.name, 'unit', l.unit, 'qty', l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty) ORDER BY l.name) FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.qty > l.moving_qty + l.accepted_qty + l.dropped_qty) AS lines
   FROM market.sale s JOIN market.branch b USING (branch_id) JOIN market.v_sale_money m USING (sale_id) WHERE s.seller_org_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[])) AND s.status = 'confirmed' AND s.mode = 'pickup' AND s.tail_id IS NULL AND NOT s.fuel AND EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.qty > l.moving_qty + l.accepted_qty + l.dropped_qty) ORDER BY s.slot_from NULLS LAST, s.confirmed_at LIMIT 100`, [me, branches])).rows;
async function sheet(c, me, x, branch) {
  if (!(await ready(c))) return { ready: false, products: [], sales: [], totals: null, pickups: await pickups(c, me, x.branches) };
  const products = branch ? (await c.query(`SELECT p.product_id, p.name, p.unit, p.photo_url, p.weight_kg::float8 AS weight_kg, market.available(p.product_id, pb.branch_id)::float8 AS available FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.category k USING (category_code) WHERE pb.branch_id = $1 AND p.org_id = $2 AND p.status = 'active' AND p.fuel_type IS NULL AND NOT k.serials ORDER BY (market.available(p.product_id, pb.branch_id) <= 0), p.name LIMIT 300`, [branch.branch_id, me])).rows : [];
  for (const p of products) { p.tiers = []; let at = 1; for (let i = 0; i < 10 && at; i += 1) { const n = await M.priceFor(c, { productId: p.product_id, branchId: branch.branch_id, qty: at }); if (!n) { at = i || at > 1 ? null : (await c.query(`SELECT min(t.min_qty)::float8 AS n FROM market.price_tier t JOIN market.price_set s USING (price_set_id) WHERE s.product_id = $1 AND s.status = 'active' AND s.audience = 'general'`, [p.product_id])).rows[0].n; continue; } if (!p.tiers.length || p.tiers[p.tiers.length - 1].unit_price !== n.unit_price) p.tiers.push({ min_qty: at, unit_price: n.unit_price }); at = n.next_tier_min_qty && n.next_tier_min_qty > at ? n.next_tier_min_qty : null; } } // eslint-disable-line no-await-in-loop, no-continue
  const cut = branch ? await PR.downs(c, products.map((p) => ({ product_id: p.product_id, branch_id: branch.branch_id }))) : new Map(); for (const p of products) { const d = cut.get(`${p.product_id}|${branch.branch_id}`); if (d && d.price !== null) { p.down = d.price; p.tiers = p.tiers.map((t) => ({ ...t, unit_price: Math.min(t.unit_price, d.price) })).filter((t, i, a) => !i || a[i - 1].unit_price !== t.unit_price); } } // ลดราคาตามเวลา (lib/stallPromo.js)
  return { ready: true, branch_id: branch && branch.branch_id, products, totals: await totals(c, me, x.branches), pickups: await pickups(c, me, x.branches), sales: (await c.query(`${LIST} AND ((s.created_at AT TIME ZONE 'Asia/Bangkok')::date = ${TODAY} OR (s.pay = 'later' AND s.status = 'ok')) ORDER BY s.created_at DESC LIMIT 200`, [me, x.branches])).rows };
}
/** ตัดล็อตที่ขายได้ หมดอายุก่อนออกก่อน */
async function take(c, p, branch, qty, ref, actor) {
  const lots = (await c.query(`SELECT lot_id, (on_hand - reserved)::float8 AS free FROM market.lot WHERE product_id = $1 AND branch_id = $2 AND tail_id IS NULL AND status = 'ok' AND on_hand > reserved AND (expires_on IS NULL OR expires_on >= ${TODAY}) AND ${M.ON_SALE('lot')} ORDER BY expires_on NULLS LAST, created_at FOR UPDATE`, [p.product_id, branch])).rows; let left = qty; const used = [];
  for (const l of lots) { if (left <= 0) break; const k = Math.min(left, l.free); left = r3(left - k); await M.move(c, l.lot_id, { kind: 'sale', hand: -k, ref, actor }); used.push({ lot_id: l.lot_id, qty: k }); } // eslint-disable-line no-await-in-loop
  if (left > 0) fail(409, 'not_enough', { name: p.name, unit: p.unit, available: r3(qty - left) }); return used;
}
async function sell(c, me, x, b, { branch, mayPrice }) {
  if (!(await ready(c))) fail(503, 'gate_not_ready'); const rid = str(b.request_id); if (!/^[\w.-]{8,80}$/.test(rid)) bad('request_id'); await c.query(`SELECT pg_advisory_xact_lock(hashtext('market_gate:' || $1::text))`, [me]);
  const again = (await c.query('SELECT counter_id FROM market.counter_sale WHERE org_id = $1 AND request_id = $2', [me, rid])).rows[0]; if (again) return again.counter_id; const list = Array.isArray(b.lines) ? b.lines : []; if (!list.length || list.length > 50 || new Set(list.map((l) => str(l && l.product_id))).size !== list.length) bad('lines');
  const pay = str(b.pay) || 'cash'; if (!['cash', 'transfer', 'later'].includes(pay)) bad('pay'); const name = text(b.buyer_name, 'buyer_name', 0, 120); const phone = str(b.buyer_phone).replace(/[\s-]/g, '') || null; if (name && name.length < 2) bad('buyer_name'); if (phone && !/^\+?[0-9]{9,12}$/.test(phone)) bad('buyer_phone'); if (pay === 'later' && !name) bad('buyer_name');
  const s = (await c.query('INSERT INTO market.counter_sale (org_id, branch_id, buyer_name, buyer_phone, pay, total, request_id, paid_at, created_by) VALUES ($1, $2, $3, $4, $5, 0, $6, $7, $8) RETURNING counter_id, counter_no', [me, branch.branch_id, name, phone, pay, rid, pay === 'later' ? null : new Date(), x.actor])).rows[0]; let total = 0; let seq = 0;
  for (const l of [...list].sort((p, q) => (str(p.product_id) < str(q.product_id) ? -1 : 1))) {
    /* eslint-disable no-await-in-loop */
    const p = isUuid(str(l.product_id)) ? (await c.query(`SELECT p.product_id, p.name, p.unit FROM market.product p JOIN market.product_branch pb USING (product_id) JOIN market.category k USING (category_code) WHERE p.product_id = $1 AND p.org_id = $2 AND pb.branch_id = $3 AND p.status = 'active' AND p.fuel_type IS NULL AND NOT k.serials`, [l.product_id, me, branch.branch_id])).rows[0] : null; if (!p) fail(404, 'product_not_found'); const qty = num(l.qty, 'qty', { above: true });
    const n = await PR.downWith(c, { product_id: p.product_id, branch_id: branch.branch_id, qty }, await M.priceFor(c, { productId: p.product_id, branchId: branch.branch_id, qty })); const own = str(l.unit_price) !== '' ? num(l.unit_price, 'unit_price', { dp: 2, max: 1e9 }) : null; if (own !== null && !mayPrice && !(n && own === n.unit_price)) fail(403, 'price_not_allowed', { name: p.name }); const price = own !== null ? own : n ? n.unit_price : fail(409, 'no_price', { name: p.name });
    const lots = await take(c, p, branch.branch_id, qty, s.counter_no, x.actor); const amount = cents(price * qty); total = cents(total + amount); seq += 1; await c.query('INSERT INTO market.counter_line (counter_id, seq, product_id, name, unit, qty, unit_price, amount, lots) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [s.counter_id, seq, p.product_id, p.name, p.unit, qty, price, amount, JSON.stringify(lots)]);
    /* eslint-enable no-await-in-loop */
  }
  await c.query('UPDATE market.counter_sale SET total = $2 WHERE counter_id = $1', [s.counter_id, total]); await M.log(c, { org: me, branch: branch.branch_id, subject: 'counter', id: s.counter_id, action: 'counter_sold', detail: { name: s.counter_no, amount: total }, actor: x.actor }); return s.counter_id;
}
const mine = async (c, me, x, id) => (isUuid(str(id)) && await ready(c) ? (await c.query(`SELECT s.*, (s.created_at AT TIME ZONE 'Asia/Bangkok')::date = ${TODAY} AS today FROM market.counter_sale s WHERE counter_id = $1 AND org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) FOR UPDATE`, [id, me, x.branches])).rows[0] : null) || fail(404, 'counter_not_found');
async function undo(c, me, x, id, b) {
  const s = await mine(c, me, x, id); if (s.status === 'void') return; if (!s.today) fail(409, 'counter_too_old'); const why = text(b.reason, 'reason', 3, 300);
  for (const l of (await c.query('SELECT lots FROM market.counter_line WHERE counter_id = $1 ORDER BY seq', [s.counter_id])).rows) for (const k of l.lots) await M.move(c, k.lot_id, { kind: 'return', hand: Number(k.qty), reason: why, ref: s.counter_no, actor: x.actor }); // eslint-disable-line no-await-in-loop
  await c.query(`UPDATE market.counter_sale SET status = 'void', void_reason = $2, voided_by = $3, voided_at = now() WHERE counter_id = $1`, [s.counter_id, why, x.actor]); await M.log(c, { org: me, branch: s.branch_id, subject: 'counter', id: s.counter_id, action: 'counter_void', detail: { name: s.counter_no, reason: why }, actor: x.actor });
}
async function paid(c, me, x, id, b) {
  const s = await mine(c, me, x, id); if (s.status !== 'ok' || s.pay !== 'later') fail(409, 'wrong_status'); const pay = str(b.pay); if (!['cash', 'transfer'].includes(pay)) bad('pay'); await c.query('UPDATE market.counter_sale SET pay = $2, paid_at = now() WHERE counter_id = $1', [s.counter_id, pay]); await M.log(c, { org: me, branch: s.branch_id, subject: 'counter', id: s.counter_id, action: 'counter_paid', detail: { name: s.counter_no, amount: Number(s.total) }, actor: x.actor });
}
/** ผู้ซื้อหน้าโรงงานที่ได้ของจากล็อตเหล่านี้ */
const buyersOf = async (c, lots) => ((await ready(c)) ? (await c.query(`SELECT s.counter_no, s.buyer_name, s.buyer_phone, s.created_at, l.name, l.unit, sum((k->>'qty')::numeric)::float8 AS qty FROM market.counter_line l CROSS JOIN LATERAL jsonb_array_elements(l.lots) k JOIN market.counter_sale s USING (counter_id) WHERE s.status = 'ok' AND k->>'lot_id' = ANY($1::text[]) GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY s.created_at DESC LIMIT 500`, [lots])).rows : []);
module.exports = { ready, sheet, sell, undo, paid, totals, pickups, buyersOf };
