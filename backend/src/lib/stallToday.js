/**
 * แผงวันนี้: หน้าแรกของร้านอาหารสด (ไก่ หมู ปลา อาหารทะเล ผัก ผลไม้) — อ่านจากคำสั่งซื้อ สต๊อก และข้อเสนอเดิม ไม่มีตารางใหม่
 *   confirm   คำสั่งซื้อใหม่ที่ยังไม่ตอบ · pay = ยืนยันแล้วรอลูกค้าโอน · prepare = ต้องเตรียมวันนี้ · later = นัดส่งวันหลัง · moving = ออกไปแล้วรอลูกค้ารับ
 *   items     รวมของที่ต้องเตรียมวันนี้ตามชนิดสินค้า · orders = เรียงตามเวลาส่ง
 *   stock     ของที่ขายได้ตอนนี้ พร้อมจุดที่ต้องรีบขายหรือเติม
 * พนักงานเห็นเฉพาะสาขาของตน · คำสั่งซื้อจากตู้คอนเทนเนอร์อยู่ที่เมนูเปิดท้ายตู้
 */
const DAY = `(now() AT TIME ZONE 'Asia/Bangkok')::date`;
/** ยังไม่ส่งครบ */
const LEFT = '(l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty)';
/** สินค้าที่รับวันเชือดและโรงเชือด */
const { MEAT } = require('./marketShow');

/** ร้านอาหารสดหรือไม่: food = สมัครเป็นร้านอาหารสด หรือขายแต่อาหารสด · fresh = มีอาหารสดขาย · meat = ขายแต่เนื้อสัตว์ · start = หมวดที่เปิดไว้ให้ตอนเพิ่มสินค้าแรก */
async function kindOf(c, me) {
  const type = (await c.query('SELECT org_type FROM identity.organization WHERE org_id = $1', [me])).rows[0].org_type;
  const kinds = (await c.query(`SELECT DISTINCT k.category_code, k.group_code FROM market.product p JOIN market.category k USING (category_code) WHERE p.org_id = $1 AND p.status <> 'archived'`, [me])).rows; const fresh = kinds.filter((k) => k.group_code === 'fresh');
  return { food: ['MeatSupplier', 'SeafoodSupplier', 'ProduceSupplier'].includes(type) || (fresh.length > 0 && fresh.length === kinds.length), fresh: fresh.length > 0, meat: fresh.length > 0 && fresh.every((k) => MEAT.includes(k.category_code)), start: { MeatSupplier: 'fresh_chicken', SeafoodSupplier: 'fresh_seafood', ProduceSupplier: 'fresh_vegetable' }[type] || null };
}

async function today(c, me, x) {
  const kind = await kindOf(c, me); if (!kind.food && !kind.fresh) return { show: false, ...kind };
  const a = [me, x.branches]; const MINE = 's.seller_org_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[])) AND s.tail_id IS NULL';
  const stock = (await c.query(
    `SELECT p.product_id, b.branch_id, p.name, p.unit, p.photo_url, p.status, b.name AS branch_name, market.available(p.product_id, b.branch_id)::float8 AS available, pb.low_stock::float8 AS low_at, q.soon::float8 AS soon, q.expired::float8 AS expired, q.held::float8 AS held, to_char(q.first_exp, 'YYYY-MM-DD') AS expires_on,
            (SELECT COALESCE(sum(m.qty), 0)::float8 FROM market.stock_move m JOIN market.lot l USING (lot_id) WHERE l.product_id = p.product_id AND l.branch_id = b.branch_id AND l.tail_id IS NULL AND m.kind = 'receive' AND (m.created_at AT TIME ZONE 'Asia/Bangkok')::date = ${DAY}) AS came,
            (SELECT COALESCE(sum(l.qty - l.dropped_qty), 0)::float8 FROM market.sale_line l JOIN market.sale s USING (sale_id) WHERE l.product_id = p.product_id AND s.branch_id = b.branch_id AND s.tail_id IS NULL AND s.status NOT IN ('rejected', 'cancelled', 'expired') AND (s.created_at AT TIME ZONE 'Asia/Bangkok')::date = ${DAY}) AS ordered
       FROM market.product p JOIN market.category k USING (category_code) JOIN market.product_branch pb USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id
       CROSS JOIN LATERAL (SELECT COALESCE(sum(l.on_hand - l.reserved) FILTER (WHERE l.status = 'ok' AND l.expires_on BETWEEN ${DAY} AND ${DAY} + 1), 0) AS soon, COALESCE(sum(l.on_hand) FILTER (WHERE l.expires_on < ${DAY}), 0) AS expired, COALESCE(sum(l.on_hand) FILTER (WHERE l.status = 'hold'), 0) AS held, min(l.expires_on) FILTER (WHERE l.status = 'ok' AND l.on_hand > l.reserved AND l.expires_on >= ${DAY}) AS first_exp
                             FROM market.lot l WHERE l.product_id = p.product_id AND l.branch_id = b.branch_id AND l.tail_id IS NULL AND l.on_hand > 0) q
      WHERE p.org_id = $1 AND k.group_code = 'fresh' AND p.status IN ('active', 'paused') AND pb.selling AND b.kind = 'shop' AND b.status <> 'closed' AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) ORDER BY p.name, b.branch_code LIMIT 200`, a)).rows;
  const rows = (await c.query(
    `SELECT s.sale_id, s.sale_no, s.buyer_name, s.status, s.mode, s.slot_from, s.slot_to, s.created_at, b.name AS branch_name, m.total::float8 AS total, m.pending > 0 AS slip,
            CASE WHEN s.status = 'placed' THEN 'confirm' WHEN s.status = 'priced' THEN 'pay' WHEN NOT z.left_any THEN 'moving' WHEN s.pay_when <> 'after' AND m.balance > 0 THEN 'pay' WHEN COALESCE(s.deliver_date, (s.slot_from AT TIME ZONE 'Asia/Bangkok')::date) > ${DAY} THEN 'later' ELSE 'prepare' END AS step,
            z.items
       FROM market.sale s JOIN market.branch b USING (branch_id) JOIN market.v_sale_money m USING (sale_id)
       CROSS JOIN LATERAL (SELECT bool_or(${LEFT} > 0) AS left_any, json_agg(json_build_object('product_id', l.product_id, 'name', l.name, 'unit', l.unit, 'qty', GREATEST(${LEFT}, 0)) ORDER BY l.name) AS items FROM market.sale_line l WHERE l.sale_id = s.sale_id) z
      WHERE ${MINE} AND s.status IN ('placed', 'priced', 'confirmed') ORDER BY s.slot_from NULLS LAST, s.created_at LIMIT 500`, a)).rows;
  const n = (k) => rows.filter((r) => r.step === k).length; const items = new Map();
  for (const r of rows.filter((z) => z.step === 'prepare')) for (const i of r.items) if (i.qty > 0) { const o = items.get(i.product_id) || { ...i, qty: 0, orders: 0 }; o.qty = Math.round((o.qty + Number(i.qty)) * 1000) / 1000; o.orders += 1; items.set(i.product_id, o); }
  const sold = (await c.query(`SELECT count(*)::int AS orders, COALESCE(sum(m.goods), 0)::float8 AS amount FROM market.sale s JOIN market.v_sale_money m USING (sale_id) WHERE ${MINE} AND s.status NOT IN ('rejected', 'cancelled', 'expired') AND (s.created_at AT TIME ZONE 'Asia/Bangkok')::date = ${DAY}`, a)).rows[0];
  const offers = (await c.query(`SELECT count(*)::int AS n FROM market.deal WHERE seller_org_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[])) AND status = 'seller' AND expires_at > now()`, a)).rows[0].n;
  return { show: true, ...kind, name: x.orgName, day: (await c.query(`SELECT to_char(${DAY}, 'YYYY-MM-DD') AS d`)).rows[0].d, branches: new Set(stock.map((s) => s.branch_id)).size,
    counts: { confirm: n('confirm'), pay: n('pay'), prepare: n('prepare'), later: n('later'), moving: n('moving'), slip: rows.filter((r) => r.slip).length, offers }, sold,
    items: [...items.values()].sort((p, q) => q.qty - p.qty), orders: rows.filter((r) => ['confirm', 'prepare'].includes(r.step)).sort((p, q) => (p.step === q.step ? 0 : p.step === 'confirm' ? -1 : 1)).slice(0, 20),
    stock: stock.map((s) => ({ ...s, state: s.expired > 0 ? 'expired' : s.status === 'paused' ? 'paused' : s.available <= 0 ? 'out' : s.soon > 0 ? 'soon' : s.low_at !== null && s.available <= s.low_at ? 'low' : 'ok' })) };
}
module.exports = { today, kindOf };
