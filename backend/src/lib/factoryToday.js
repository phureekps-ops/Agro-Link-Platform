/**
 * โรงงานวันนี้ (ricetrade/feed-mill.html) — งานที่รอโรงงานอาหารสัตว์ทำ รถเข้า บิล และวัตถุดิบเดือนนี้
 *   อ่านจากข้อมูลเดิมทั้งหมด ไม่มีตารางใหม่ · เฉพาะรอบที่องค์กรนี้เป็นผู้ซื้อและเป็นวัตถุดิบอาหารสัตว์
 *   ไม่ส่งราคาของรอบที่ยังปิดราคา (ส่งเฉพาะจำนวนข้อเสนอ) · ราคาต่ำสุดส่งเฉพาะประมูลลดราคา ซึ่งผู้ซื้อเห็นสดอยู่แล้ว
 */
const RS = require('./riceSourcing');

const DAYS_DUE = 7;
const FEED = `r.exporter_org_id = $1 AND EXISTS (SELECT 1 FROM procurement.commodity fc WHERE fc.commodity_id = r.commodity_id AND fc.domain = 'feed')`;
const n = (v) => Number(v || 0);

async function today(c, me, date) {
  const month = `${date.slice(0, 7)}-01`;
  const mine = (await c.query(`SELECT r.round_id FROM procurement.sourcing_round r WHERE ${FEED} AND r.status IN ('open', 'awaiting_mills')`, [me])).rows.map((x) => x.round_id);
  if (mine.length) await RS.sweep(c, { roundIds: mine }); // ปิดรอบที่หมดเวลาก่อนนับงาน

  const rounds = (await c.query(
    `SELECT r.round_id, r.round_no, r.status, r.quantity, r.procurement_method, r.closes_at, r.starts_at, r.starts_at > now() AS scheduled, r.technical_eval, cm.name_th AS name, r.grade,
            (SELECT count(*)::int FROM procurement.sourcing_offer o WHERE o.round_id = r.round_id AND o.status = 'active') AS offers,
            (SELECT count(*)::int FROM procurement.sourcing_offer o WHERE o.round_id = r.round_id AND o.status = 'active' AND COALESCE(o.technical_status, 'pending') = 'pending') AS untested,
            CASE WHEN r.procurement_method = 'reverse_auction' THEN (SELECT min(o.unit_price) FROM procurement.sourcing_offer o WHERE o.round_id = r.round_id AND o.status = 'active') END AS best
       FROM procurement.sourcing_round r JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id
      WHERE ${FEED} AND r.status IN ('pending_approval', 'pending_exporter', 'open', 'allocating', 'awaiting_mills')
      ORDER BY r.closes_at NULLS LAST, r.created_at LIMIT 100`, [me],
  )).rows.map((x) => ({ ...x, quantity: n(x.quantity), best: x.best == null ? null : n(x.best) }));

  const receive = (await c.query(
    `SELECT d.delivery_id, d.round_id, r.round_no, cm.name_th AS name, s.org_name AS supplier, d.quantity, d.vehicle_plate AS plate, to_char(d.delivered_on, 'YYYY-MM-DD') AS delivered_on,
            d.conditional_percent IS NOT NULL AS waiting_seller, i.suggestion, i.deduction_percent
       FROM procurement.sourcing_delivery d JOIN procurement.sourcing_round r ON r.round_id = d.round_id JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id
       JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id JOIN identity.organization s ON s.org_id = a.mill_org_id
       LEFT JOIN LATERAL (SELECT x.suggestion, x.deduction_percent FROM procurement.delivery_inspection x WHERE x.delivery_id = d.delivery_id AND x.side = 'destination' ORDER BY x.created_at DESC LIMIT 1) i ON true
      WHERE ${FEED} AND d.status = 'recorded' ORDER BY d.delivered_on, d.recorded_at LIMIT 100`, [me],
  )).rows.map((x) => ({ ...x, quantity: n(x.quantity), deduction_percent: x.deduction_percent == null ? null : n(x.deduction_percent) }));

  // คิวลงสินค้าของทุกจุดรับ (รวมสินค้าอื่น เพราะใช้ประตูเดียวกัน)
  const trucks = (await c.query(
    `SELECT b.booking_id, b.point_id, p.name AS point, b.slot_start, b.slot_end, b.status, b.checked_in_at, x.planned_tons AS tons, x.vehicle_snapshot ->> 'plate' AS plate, cm.name_th AS name, s.org_name AS supplier
       FROM procurement.dock_booking b JOIN procurement.receiving_point p ON p.point_id = b.point_id JOIN procurement.transport_trip x ON x.trip_id = b.trip_id
       JOIN procurement.transport_order t ON t.order_id = x.order_id JOIN procurement.sourcing_allocation a ON a.allocation_id = t.allocation_id
       LEFT JOIN identity.organization s ON s.org_id = a.mill_org_id LEFT JOIN procurement.commodity cm ON cm.commodity_id = t.commodity_id
      WHERE p.org_id = $1 AND b.status IN ('booked', 'checked_in', 'completed') AND b.slot_start >= ($2 || 'T00:00:00+07:00')::timestamptz AND b.slot_start < ($2 || 'T00:00:00+07:00')::timestamptz + interval '1 day'
      ORDER BY b.slot_start LIMIT 200`, [me, date],
  )).rows.map((x) => ({ ...x, tons: n(x.tons) }));

  const bills = (await c.query(
    `SELECT i.invoice_id, i.invoice_no, i.kind, to_char(i.due_date, 'YYYY-MM-DD') AS due_date, i.due_date < $2::date AS overdue, o.org_name AS payee,
            i.net_amount - COALESCE((SELECT sum(p.amount) FROM procurement.rice_payment p WHERE p.invoice_id = i.invoice_id AND p.status IN ('recorded', 'received')), 0) AS remaining
       FROM procurement.rice_invoice i JOIN procurement.sourcing_round r ON r.round_id = i.round_id JOIN identity.organization o ON o.org_id = i.issuer_org_id
      WHERE ${FEED} AND i.payer_org_id = $1 AND i.status = 'issued' ORDER BY i.due_date NULLS LAST, i.issued_at LIMIT 300`, [me, date],
  )).rows.map((x) => ({ ...x, remaining: n(x.remaining) })).filter((x) => x.remaining > 0.004);
  const limit = new Date(Date.parse(`${date}T00:00:00Z`) + DAYS_DUE * 864e5).toISOString().slice(0, 10);
  const due = bills.filter((x) => x.due_date && x.due_date <= limit);

  const talks = (await c.query(
    `SELECT (SELECT count(DISTINCT g.offer_id)::int FROM procurement.offer_negotiation g JOIN procurement.sourcing_round r ON r.round_id = g.round_id WHERE ${FEED} AND g.kind = 'proposal' AND g.status = 'pending' AND g.author_side <> 'buyer') AS nego,
            (SELECT count(*)::int FROM procurement.po_amendment x JOIN procurement.sourcing_allocation a ON a.allocation_id = x.allocation_id JOIN procurement.sourcing_round r ON r.round_id = a.round_id WHERE ${FEED} AND x.status = 'pending' AND x.proposer_side <> 'buyer') AS amend,
            (SELECT count(*)::int FROM procurement.settlement_statement x JOIN procurement.sourcing_round r ON r.round_id = x.round_id WHERE ${FEED} AND ((x.status = 'submitted' AND x.prepared_side <> 'buyer') OR x.status = 'approved')) AS settle,
            (SELECT count(*)::int FROM procurement.demand_forecast f JOIN procurement.commodity cm ON cm.commodity_id = f.commodity_id WHERE f.buyer_org_id = $1 AND cm.domain = 'feed' AND f.status = 'draft' AND f.forecast_month BETWEEN $2::date AND $2::date + interval '1 month') AS plan_drafts,
            (SELECT count(*)::int FROM procurement.receiving_point p JOIN procurement.buyer_factory fp ON fp.point_id = p.point_id WHERE p.org_id = $1 AND p.active AND fp.factory_type = 'feed_mill') AS factories`, [me, month],
  )).rows[0];

  // วัตถุดิบเดือนนี้: แผนที่อนุมัติแล้ว · รับเข้าแล้ว · สั่งแล้วรอส่ง
  const materials = (await c.query(
    `WITH plan AS (SELECT f.commodity_id, sum(f.est_tons) AS t FROM procurement.demand_forecast f WHERE f.buyer_org_id = $1 AND f.forecast_month = $2::date AND f.status IN ('approved', 'published') GROUP BY 1),
          got AS (SELECT r.commodity_id, sum(d.quantity) AS t FROM procurement.sourcing_delivery d JOIN procurement.sourcing_round r ON r.round_id = d.round_id
                   WHERE r.exporter_org_id = $1 AND d.status = 'confirmed' AND d.delivered_on >= $2::date AND d.delivered_on < $2::date + interval '1 month' GROUP BY 1),
          left_ AS (SELECT r.commodity_id, sum(GREATEST(a.quantity - COALESCE((SELECT sum(d.quantity) FROM procurement.sourcing_delivery d WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed'), 0), 0)) AS t
                      FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id
                     WHERE r.exporter_org_id = $1 AND a.state = 'accepted' AND r.status <> 'cancelled' GROUP BY 1)
     SELECT cm.commodity_id, cm.name_th AS name, plan.t AS plan, got.t AS received, left_.t AS coming
       FROM procurement.commodity cm LEFT JOIN plan USING (commodity_id) LEFT JOIN got USING (commodity_id) LEFT JOIN left_ USING (commodity_id)
      WHERE cm.domain = 'feed' AND (plan.t > 0 OR got.t > 0 OR left_.t > 0) ORDER BY cm.sort_order, cm.name_th`, [me, month],
  )).rows.map((x) => ({ ...x, plan: n(x.plan), received: n(x.received), coming: n(x.coming) }));

  return {
    date, rounds, receive, trucks, bills: { due, open: bills.length, amount: Math.round(bills.reduce((s, x) => s + x.remaining, 0) * 100) / 100, days: DAYS_DUE }, ...talks, materials,
  };
}

module.exports = { today };
