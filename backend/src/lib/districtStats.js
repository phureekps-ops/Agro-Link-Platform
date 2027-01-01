/**
 * ภาพรวมตลาดสดรายอำเภอของ CEO จังหวัด (District Fresh Market SDS v1.0 · FR-11) เดือนนี้เทียบเดือนก่อน
 * นับคำสั่งซื้อของร้านที่ CEO อนุมัติเข้าตลาดของอำเภอนั้น ตั้งแต่ร้านเข้าร่วม · แสดงยอดรวมรายอำเภอเท่านั้น ไม่มีชื่อร้าน ผู้ซื้อ หรือที่อยู่
 *   goods  มูลค่าสินค้าหลังส่วนลดของคำสั่งซื้อที่ไม่ถูกยกเลิก (ไม่รวมค่าส่ง) · fee ค่าธรรมเนียม AgroLink ที่เกิดขึ้นจริง ไม่ใช่ประมาณการ
 */
const PF = require('./productProof');
const DF = require('./districtFee');

const MONTH = `date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok'`;
const ZERO = { orders: 0, done: 0, dropped: 0, goods: 0, healthy: 0, ship: 0, fee: 0, arrived: 0, late: 0, issues: 0 };
/** t = เขตของ CEO ที่ตรวจสิทธิ์แล้ว owner = องค์กรของ CEO (provincialAccess.scope) */
async function byDistrict(c, t, owner) {
  const hp = await PF.ready(c);
  const markets = (await c.query(`SELECT n.id, n.district, n.state, count(x.id) FILTER (WHERE x.kind = 'shop' AND x.state = 'approved')::int AS shops, count(x.id) FILTER (WHERE x.kind = 'driver' AND x.state = 'approved')::int AS drivers, ${hp ? 'EXISTS (SELECT 1 FROM market.healthy_area a WHERE a.district = n.district AND a.open)' : 'false'} AS healthy_open,
      ${hp ? `(SELECT count(DISTINCT p.product_id)::int FROM provincial.district_participant y JOIN market.branch b ON b.branch_id = y.resource AND b.status = 'active' JOIN market.product_branch pb ON pb.branch_id = b.branch_id AND pb.selling JOIN market.product p ON p.product_id = pb.product_id AND p.status = 'active' JOIN market.category k ON k.category_code = p.category_code AND k.group_code = 'fresh' WHERE y.market_id = n.id AND y.kind = 'shop' AND y.state = 'approved' AND ${PF.HEALTHY('p', 'b.branch_id')})` : '0'} AS healthy_items
    FROM provincial.district_market n LEFT JOIN provincial.district_participant x ON x.market_id = n.id WHERE n.territory_id = $1 AND n.owner_id = $2 GROUP BY n.id ORDER BY n.district`, [t.territory_id, owner])).rows;
  if (!markets.length) return [];
  const rows = (await c.query(`WITH s AS (
      SELECT n.id, s.sale_id, s.status, s.slot_to, s.created_at >= ${MONTH} AS now_on, s.status NOT IN ('rejected', 'cancelled', 'expired') AS live, m.goods - COALESCE(m.discount, 0) AS goods,
        COALESCE((SELECT sum(x.amount) FROM market.sale_charge x WHERE x.sale_id = s.sale_id AND x.kind = 'shipping' AND NOT x.waived), 0) AS ship,
        COALESCE((SELECT sum(f.fee_amount - COALESCE(f.credit_amount, 0)) FROM market.fee_charge f WHERE f.sale_id = s.sale_id AND f.status NOT IN ('waived', 'reversed')), 0) AS fee,
        ${hp ? `COALESCE((SELECT sum(l.unit_price * GREATEST(l.qty - l.dropped_qty - l.returned_qty, 0)) FROM market.sale_line l JOIN market.product p USING (product_id) WHERE l.sale_id = s.sale_id AND ${PF.HEALTHY('p', 's.branch_id')}), 0)` : '0'} AS healthy,
        (SELECT min(d.arrived_at) FROM market.delivery d WHERE d.sale_id = s.sale_id AND d.arrived_at IS NOT NULL) AS came,
        EXISTS (SELECT 1 FROM market.sale_change h WHERE h.sale_id = s.sale_id AND h.side = 'buyer' AND h.kind = 'return' AND h.status <> 'withdrawn') AS issue
      FROM provincial.district_market n JOIN provincial.district_participant x ON x.market_id = n.id AND x.kind = 'shop' AND x.state = 'approved' JOIN market.sale s ON s.branch_id = x.resource AND s.seller_org_id = x.org_id JOIN market.v_sale_money m USING (sale_id)
      WHERE n.territory_id = $1 AND n.owner_id = $2 AND s.created_at >= GREATEST(${MONTH} - interval '1 month', x.updated_at))
    SELECT id, now_on, count(*) FILTER (WHERE live)::int AS orders, count(*) FILTER (WHERE status = 'completed')::int AS done, count(*) FILTER (WHERE NOT live)::int AS dropped, COALESCE(sum(goods) FILTER (WHERE live), 0)::float8 AS goods, COALESCE(sum(healthy) FILTER (WHERE live), 0)::float8 AS healthy, COALESCE(sum(ship) FILTER (WHERE live), 0)::float8 AS ship, COALESCE(sum(fee) FILTER (WHERE live), 0)::float8 AS fee,
      count(*) FILTER (WHERE live AND came IS NOT NULL)::int AS arrived, count(*) FILTER (WHERE live AND slot_to IS NOT NULL AND (came > slot_to OR (came IS NULL AND slot_to < now() AND status = 'confirmed')))::int AS late, count(*) FILTER (WHERE live AND issue)::int AS issues FROM s GROUP BY 1, 2`, [t.territory_id, owner])).rows;
  const of = (id, on) => { const { id: _i, now_on: _n, ...r } = rows.find((z) => z.id === id && z.now_on === on) || {}; return { ...ZERO, ...r }; };
  const out = []; for (const { id, ...m } of markets) out.push({ ...m, name: PF.placeOf(m.district), rates: await DF.both(c, m.district), now: of(id, true), before: of(id, false) }); // eslint-disable-line no-await-in-loop
  return out;
}
module.exports = { byDistrict };
