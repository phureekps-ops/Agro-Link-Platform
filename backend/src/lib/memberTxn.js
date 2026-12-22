/**
 * ธุรกรรมสำเร็จของสมาชิก รวมทุกบริการ (ระบบสมาชิกระดับประเทศ ช่วง 5 ใช้กับผลของลิงก์แนะนำ · ช่วง 6 ใช้กับกรวยจังหวัด)
 *   หนึ่งรายการ = หนึ่งแถว มีทั้งฝั่งผู้ซื้อ/ผู้ใช้บริการ และฝั่งผู้ขาย/ผู้ให้บริการ — นับมูลค่าครั้งเดียวแม้สองฝั่งอยู่ในกลุ่มเดียวกัน
 *   นับเฉพาะรายการที่จบจริง (ส่งมอบ ตรวจรับ หรือชำระแล้ว) · ไม่นับสินเชื่อ ค่าธรรมเนียม และค่าแพ็กเกจของ AgroLink
 *   ไม่รวมองค์กรตัวอย่าง [DEMO] และองค์กรทดสอบที่ตั้งไว้ใน WorkOS
 *   คอลัมน์: flow, ref, at, amount, buyer_type, buyer_id, seller_type, seller_id (type = farmer | organization)
 */
const MET = require('./workosMetrics');

const who = (farmer, org) => `CASE WHEN ${farmer} IS NOT NULL THEN 'farmer' ELSE 'organization' END, COALESCE(${farmer}, ${org})`;
const FLOWS = {
  marketplace: { th: 'ตลาดสินค้า', table: 'marketplace.product_order', sql: `SELECT order_id::text, fulfilled_at, total_price, ${who('farmer_id', 'buyer_org_id')}, 'organization', org_id FROM marketplace.product_order WHERE status = 'fulfilled'` },
  market: { th: 'ตลาดหลายหมวด', table: 'market.sale', sql: `SELECT s.sale_id::text, s.completed_at, m.goods, s.buyer_type, s.buyer_id, 'organization', s.seller_org_id FROM market.sale s JOIN market.v_sale_money m USING (sale_id) WHERE s.status = 'completed'` },
  dairy_milk: { th: 'รับซื้อน้ำนมดิบ', table: 'dairy.milk_intake', sql: `SELECT i.intake_id::text, i.recorded_at, i.amount, 'organization', i.coop_org_id, 'farmer', m.farmer_id FROM dairy.milk_intake i LEFT JOIN dairy.member m ON m.member_id = i.member_id WHERE i.status = 'Accepted'` },
  dairy_product: { th: 'ขายผลิตภัณฑ์นม', table: 'dairy.product_sale', sql: `SELECT s.sale_id::text, s.created_at, s.amount, 'organization', p.linked_org_id, 'organization', s.coop_org_id FROM dairy.product_sale s LEFT JOIN dairy.partner p ON p.partner_id = s.partner_id` },
  produce: { th: 'ผลผลิตตามสัญญา', table: 'produce.delivery', sql: `SELECT d.delivery_id::text, d.delivered_at, d.total_amount, 'organization', d.buyer_org_id, 'farmer', u.owner_farmer_id FROM produce.delivery d LEFT JOIN registry.production_unit u ON u.unit_id = d.unit_id WHERE d.status IN ('accepted', 'settled')` },
  mushroom: { th: 'ขายเห็ด', table: 'mushroom.sales_order', sql: `SELECT o.order_id::text, COALESCE(o.delivered_at, o.paid_at, o.created_at), o.amount, 'organization', p.linked_org_id, 'organization', o.coop_org_id FROM mushroom.sales_order o LEFT JOIN mushroom.partner p ON p.partner_id = o.partner_id WHERE o.status IN ('Delivered', 'Paid')` },
  aquaculture: { th: 'ประมูลสัตว์น้ำ', table: 'aquaculture.harvest_settlement', sql: `SELECT s.settlement_id::text, s.paid_confirmed_at, s.final_amount, 'organization', b.bidder_org_id, 'farmer', a.farmer_id FROM aquaculture.harvest_settlement s JOIN aquaculture.shrimp_auction a ON a.auction_id = s.auction_id JOIN procurement.auction x ON x.auction_id = s.auction_id LEFT JOIN procurement.auction_bid b ON b.bid_id = x.winning_bid_id WHERE s.payment_status = 'paid'` },
  transport: { th: 'ขนส่ง', table: 'procurement.transport_job', sql: `SELECT job_id::text, COALESCE(completed_at, delivered_at), agreed_price, ${who('requester_farmer_id', 'requester_org_id')}, 'organization', carrier_org_id FROM procurement.transport_job WHERE status IN ('delivered', 'completed')` },
  machinery: { th: 'เครื่องจักรกลและโดรน', table: 'marketplace.machinery_booking', sql: `SELECT booking_id::text, completed_at, completed_amount, ${who('farmer_id', 'coop_org_id')}, 'organization', org_id FROM marketplace.machinery_booking WHERE status = 'Completed'` },
  fertilizer_mixing: { th: 'ผสมปุ๋ยสั่งตัด', table: 'marketplace.fertilizer_mixing_order', sql: `SELECT order_id::text, completed_at, NULL::numeric, 'farmer', farmer_id, 'organization', org_id FROM marketplace.fertilizer_mixing_order WHERE status = 'Completed'` },
  group_buy: { th: 'รวมออเดอร์ซื้อสินค้า', table: 'procurement.group_buy_settlement_line', sql: `SELECT l.line_id::text, l.paid_at, l.amount, 'organization', l.participant_org_id, i.issued_by_subject_type, i.issued_by_subject_id FROM procurement.group_buy_settlement_line l JOIN procurement.group_buy_settlement_plan p ON p.plan_id = l.plan_id LEFT JOIN procurement.invoice i ON i.invoice_id = p.invoice_id WHERE l.status = 'paid'` },
  contract_po: { th: 'ใบสั่งซื้อตามสัญญา', table: 'procurement.group_buy_settlement_plan', sql: `SELECT i.invoice_id::text, i.paid_at, i.amount, o.issued_by_subject_type, o.issued_by_subject_id, i.issued_by_subject_type, i.issued_by_subject_id FROM procurement.invoice i JOIN procurement.purchase_order o ON o.po_id = i.po_id WHERE i.status = 'paid' AND NOT EXISTS (SELECT 1 FROM procurement.group_buy_settlement_plan p WHERE p.invoice_id = i.invoice_id)` },
  rice_procurement: { th: 'จัดซื้อข้าวและวัตถุดิบ', table: 'procurement.settlement_statement', sql: `SELECT settlement_id::text, settled_at, gross_amount, 'organization', buyer_org_id, 'organization', supplier_org_id FROM procurement.settlement_statement WHERE status = 'settled'` },
  carbon: { th: 'คาร์บอนเครดิต', table: 'carbon.marketplace_order', sql: `SELECT o.order_id::text, o.updated_at, o.matched_credit_tco2e * o.matched_price_per_tco2e, 'organization', o.buyer_org_id, 'organization', l.org_id FROM carbon.marketplace_order o JOIN carbon.marketplace_listing l ON l.listing_id = o.listing_id WHERE o.status = 'completed'` },
  insurance: { th: 'ประกันภัย (เบี้ยที่ชำระแล้ว)', table: 'insurance.policy', sql: `SELECT policy_id::text, premium_paid_on::timestamp AT TIME ZONE 'Asia/Bangkok', premium, holder_type, holder_id, 'organization', insurer_org_id FROM insurance.policy WHERE premium_paid_on IS NOT NULL AND status = 'active'` },
};

/** CTE "txn" ของบริการที่ติดตั้งแล้ว · คืน { sql, exclude } ให้ผู้เรียกต่อเข้ากับ WITH และส่ง exclude เป็นพารามิเตอร์ที่ $n */
async function source(c, param) {
  const keys = Object.keys(FLOWS);
  const have = (await c.query('SELECT k FROM unnest($1::text[], $2::text[]) x(k, t) WHERE to_regclass(t) IS NOT NULL', [keys, keys.map((k) => FLOWS[k].table)])).rows.map((r) => r.k);
  const parts = have.map((k) => `SELECT '${k}'::text AS flow, s.* FROM (${FLOWS[k].sql}) s(ref, at, amount, buyer_type, buyer_id, seller_type, seller_id)`);
  if (!parts.length) parts.push(`SELECT NULL::text AS flow, NULL::text AS ref, NULL::timestamptz AS at, NULL::numeric AS amount, NULL::text AS buyer_type, NULL::uuid AS buyer_id, NULL::text AS seller_type, NULL::uuid AS seller_id WHERE false`);
  const skip = (col) => `(${col} IS NULL OR (${col} <> ALL($${param}::uuid[]) AND NOT EXISTS (SELECT 1 FROM procurement.demo_organization d WHERE d.org_id = ${col})))`;
  return { sql: `txn AS (SELECT u.* FROM (${parts.join('\n UNION ALL ')}) u WHERE u.at IS NOT NULL AND ${skip('u.buyer_id')} AND ${skip('u.seller_id')})`, exclude: (await MET.metricConfig(c)).metric_exclude_orgs };
}
/** คำสั่งรวมยอดมีหลายสิบส่วน: JIT ของ PostgreSQL ใช้เวลาคอมไพล์นานกว่าเวลาคำนวณ (หลายวินาที) → ปิดเฉพาะคำสั่งนี้แล้วคืนค่าเดิม */
async function noJit(c, fn) {
  const was = (await c.query(`SELECT current_setting('jit') AS v`)).rows[0].v; await c.query(`SELECT set_config('jit', 'off', false)`);
  try { return await fn(); } finally { await c.query(`SELECT set_config('jit', $1, false)`, [was]).catch(() => {}); }
}
module.exports = { FLOWS, source, noJit };
