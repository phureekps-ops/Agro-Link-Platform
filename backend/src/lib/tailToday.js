/**
 * ตู้วันนี้: ตู้ที่ยังไม่จบของร้าน (กำลังมา ถึงแล้ว กำลังขาย รอคืนตู้) พร้อมออเดอร์ที่ต้องทำ — ส่วนหนึ่งของ GET /market-seller/today (lib/stallToday.js)
 *   booked = จำนวนที่จองหรือขายไปแล้ว · left = เหลือขาย · ready = ลูกค้ายืนยันยอดและจ่ายแล้ว รอส่งมอบ
 * อ่านอย่างเดียว · พนักงานเห็นเฉพาะตู้ของสาขาตน
 */
const TL = require('./marketTail');

const r3 = (v) => Math.round(v * 1000) / 1000;
async function tails(c, me, x) {
  if (!(await c.query(`SELECT to_regclass('market.tail') IS NOT NULL AS ok`)).rows[0].ok) return { tails: [], sold: { orders: 0, amount: 0 } };
  const list = await TL.list(c, me, x, 'live'); const ids = list.map((t) => t.tail_id);
  const by = new Map((ids.length ? (await c.query(
    `SELECT s.tail_id, count(*) FILTER (WHERE s.status = 'placed')::int AS placed, count(*) FILTER (WHERE m.pending > 0)::int AS slips, count(*) FILTER (WHERE s.status = 'confirmed' AND s.ask IS NOT NULL)::int AS waiting,
            count(*) FILTER (WHERE s.status = 'confirmed' AND s.ask IS NULL AND s.count_ok_at IS NOT NULL AND (s.pay_when = 'after' OR m.balance <= 0) AND EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty > 0))::int AS ready,
            COALESCE(sum(m.goods), 0)::float8 AS amount
       FROM market.sale s JOIN market.v_sale_money m USING (sale_id) WHERE s.tail_id = ANY($1::uuid[]) AND s.status IN ('placed', 'priced', 'confirmed', 'completed') GROUP BY 1`, [ids])).rows : []).map((r) => [r.tail_id, r]));
  const due = new Map((ids.length ? (await c.query(`SELECT tail_id, to_char(return_due, 'YYYY-MM-DD') AS return_due, return_place FROM market.tail WHERE tail_id = ANY($1::uuid[])`, [ids])).rows : []).map((r) => [r.tail_id, r]));
  const sold = (await c.query(
    `SELECT count(*)::int AS orders, COALESCE(sum(m.goods), 0)::float8 AS amount FROM market.sale s JOIN market.v_sale_money m USING (sale_id)
      WHERE s.seller_org_id = $1 AND s.tail_id IS NOT NULL AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[])) AND s.status NOT IN ('rejected', 'cancelled', 'expired') AND (s.created_at AT TIME ZONE 'Asia/Bangkok')::date = (now() AT TIME ZONE 'Asia/Bangkok')::date`, [me, x.branches])).rows[0];
  return {
    sold, tails: list.map((t) => {
      const o = by.get(t.tail_id) || { placed: 0, slips: 0, waiting: 0, ready: 0, amount: 0 };
      return { ...t, seller: undefined, items: t.items.map((i) => ({ name: i.name, unit: i.unit, total: Number(i.total), left: Math.max(0, Number(i.left || 0)), booked: r3(Math.max(0, Number(i.total) - Number(i.left || 0))) })),
        placed: o.placed, slips: o.slips, waiting: o.waiting, ready: t.status === 'selling' ? o.ready : 0, amount: o.amount, ...due.get(t.tail_id), tail_id: t.tail_id };
    }),
  };
}
module.exports = { tails };
