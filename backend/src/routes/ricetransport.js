const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const { loadMe, need, txn } = require('./ricetrade');
const TT = require('../lib/tripTracking');
const FL = require('../lib/freightL3');
const CS = require('../lib/carrierScore');
const FB = require('../lib/fleetBooking');

const router = express.Router();

/**
 * ระบบขนส่งกลาง L1 (db/grant_logistics_l1.sql) — คำสั่งขนส่งจากใบสั่งซื้อ · ประกวดราคาค่าขนส่ง · เที่ยวรถ · mount ที่ /ricetrade
 *
 * ผู้จ่ายค่าขนส่ง (ราคาหน้าคลัง = ผู้ซื้อ · ราคาส่งถึง = ผู้ขาย)
 *   GET  /transport/eligible                    ใบสั่งซื้อที่เปิดคำสั่งขนส่งได้ (ยังไม่มีคำสั่งที่ใช้งาน · ยังเหลือปริมาณที่ต้องส่ง)
 *   GET  /transport/carriers?q=                 ผู้ขนส่งสมาชิก (สำหรับเชิญ · ค้นหาชื่อ) + จำนวนรถที่ใช้งานตามประเภท
 *   POST /transport/orders                      { allocation_id, truck_capacity_tons?, pickup_from, pickup_to, vehicle_class?, cargo_form?, requirements?,
 *                                                 method: open|invited|agreed, invited_carrier_ids?, tender_hours? }
 *   GET  /transport/orders/mine                 คำสั่งของตน + ข้อเสนอค่าขนส่ง (เห็นราคาทุกราย) + เที่ยวรถ
 *   POST /transport/orders/:id/award            { bid_id } — เลือกผู้ขนส่ง (ไม่จำเป็นต้องต่ำสุด)
 *   POST /transport/orders/:id/cancel           { reason } — ยกเลิกได้เมื่อยังไม่มีเที่ยวที่ออกเดินทาง
 * ผู้ขนส่งสมาชิก
 *   GET  /transport/market                      งานที่เปิดรับข้อเสนอ (เปิดทั่วไป/ที่เชิญตน) + ข้อเสนอของตน · งานที่ได้รับ + เที่ยวรถ
 *   GET  /transport/fleet                       รถ/คนขับของตน (ทะเบียนเดิมจากพอร์ทัลโลจิสติกส์)
 *   GET  /transport/backhaul                    L3: งานเที่ยวกลับ — งานเปิดรับข้อเสนอที่ต้นทางตรงกับจังหวัด/ภาคที่รถของตนจะว่าง (ปลายทางเที่ยวเดิม · รถเที่ยวเปล่าที่ประกาศ)
 *   PUT  /transport/orders/:id/bid              { price_per_ton, vehicle_class, trucks_per_day?, available_from?, note? } · POST .../bid/withdraw
 *   POST /transport/trips/:id/assign            { carrier_vehicle_id, driver_id, planned_date, plan_start_at?, plan_end_at? } — เวลาทับกับงานอื่น = 409 time_conflict · เตือนเมื่อบรรทุกเกินความจุ/ค่าสมาชิกรถยังไม่ชำระ
 *   POST /transport/trips/:id/depart · /arrive  สถานะเที่ยว
 *   POST /transport/orders/:id/trips            { planned_tons } — เพิ่มเที่ยว (ผู้ขนส่งที่ได้งาน/ผู้จ่าย) ไม่เกินปริมาณที่ยังไม่ได้จัดเที่ยว
 * การส่งมอบ: ผู้ขายอ้าง trip_id ตอนบันทึกเที่ยวส่งมอบ (POST /allocations/:id/deliveries ใน routes/ricetrade.js)
 */
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
class HttpError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new HttpError(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) {
    if (err && Number.isInteger(err.status) && err.body && err.body.error) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const needUuid = (v, error) => { if (!UUID_RE.test(String(v || ''))) fail(404, error); };
const VCLASS = ['any', '6w', '10w', 'trailer'];
const CARGO = ['bulk', 'bag', 'bigbag', 'tank', 'other'];

/** ปริมาณที่ยังต้องส่งของใบสั่งซื้อ (ไม่นับเที่ยวที่ถูกโต้แย้ง/ปฏิเสธ — ต้องส่งทดแทน) */
const REMAINING = `(a.quantity - COALESCE((SELECT SUM(d.quantity) FROM procurement.sourcing_delivery d
   WHERE d.allocation_id = a.allocation_id AND d.status NOT IN ('disputed', 'rejected')), 0))`;
const ELIGIBLE_SQL = `
  SELECT a.allocation_id, a.round_id, a.quantity, a.price_basis, a.unit_price, a.transport_quote_id, a.transport_per_unit, ${REMAINING} AS remaining_tons,
         r.round_no, r.product_description, r.commodity_id, r.delivery_address, r.delivery_province, to_char(r.delivery_from, 'YYYY-MM-DD') AS delivery_from,
         to_char(r.delivery_to, 'YYYY-MM-DD') AS delivery_to, r.exporter_org_id, a.mill_org_id, o.origin_address, o.origin_province, po.po_number,
         s.org_name AS supplier_name, e.org_name AS buyer_name, tq.carrier_org_id AS agreed_carrier_id, tc.org_name AS agreed_carrier_name,
         CASE WHEN a.price_basis = 'ex_mill' THEN 'buyer' ELSE 'supplier' END AS shipper_role
    FROM procurement.sourcing_allocation a
    JOIN procurement.sourcing_round r ON r.round_id = a.round_id
    JOIN procurement.sourcing_offer o ON o.offer_id = a.offer_id
    JOIN identity.organization s ON s.org_id = a.mill_org_id
    JOIN identity.organization e ON e.org_id = r.exporter_org_id
    LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
    LEFT JOIN procurement.sourcing_transport_quote tq ON tq.quote_id = a.transport_quote_id
    LEFT JOIN identity.organization tc ON tc.org_id = tq.carrier_org_id
   WHERE a.state = 'accepted' AND a.po_id IS NOT NULL
     AND ((a.price_basis = 'ex_mill' AND r.exporter_org_id = $1) OR (a.price_basis = 'delivered' AND a.mill_org_id = $1))`;

const ORDER_COLS = `t.order_id, t.order_no, t.allocation_id, t.round_id, t.shipper_org_id, sh.org_name AS shipper_name, t.shipper_role, t.commodity_id,
  cm.name_th AS commodity_name, t.origin_address, t.origin_province, t.destination_address, t.destination_province, t.total_tons, t.truck_capacity_tons,
  to_char(t.pickup_from, 'YYYY-MM-DD') AS pickup_from, to_char(t.pickup_to, 'YYYY-MM-DD') AS pickup_to, t.vehicle_class, t.cargo_form, t.requirements,
  t.method, t.closes_at, t.status, t.awarded_bid_id, t.carrier_org_id, ca.org_name AS carrier_name, t.price_per_ton, t.awarded_at, t.cancel_reason,
  t.detention_free_minutes, t.detention_per_hour,
  t.created_at, po.po_number, r.round_no, r.product_description,
  (SELECT count(*)::int FROM procurement.transport_bid b WHERE b.order_id = t.order_id AND b.status = 'active') AS bid_count,
  (SELECT COALESCE(json_agg(json_build_object('trip_id', x.trip_id, 'trip_seq', x.trip_seq, 'planned_tons', x.planned_tons,
     'planned_date', to_char(x.planned_date, 'YYYY-MM-DD'), 'plan_start_at', x.plan_start_at, 'plan_end_at', x.plan_end_at, 'status', x.status, 'vehicle', x.vehicle_snapshot, 'driver', x.driver_snapshot,
     'warnings', x.warnings, 'departed_at', x.departed_at, 'arrived_at', x.arrived_at, 'delivery_id', x.delivery_id,
     'delivery_status', d.status, 'delivered_tons', d.quantity, 'carrier_vehicle_id', x.carrier_vehicle_id, 'driver_id', x.driver_id,
     -- L2: คิวลงสินค้า · ตำแหน่งล่าสุด · ลิงก์คนขับ · ที่มาของการถึงปลายทาง
     'booking', (SELECT json_build_object('booking_id', bk.booking_id, 'slot_start', bk.slot_start, 'slot_end', bk.slot_end, 'status', bk.status)
                   FROM procurement.dock_booking bk WHERE bk.trip_id = x.trip_id AND bk.status IN ('booked', 'checked_in', 'completed') LIMIT 1),
     'last_position_at', (SELECT max(tp.recorded_at) FROM procurement.trip_position tp WHERE tp.trip_id = x.trip_id),
     'driver_link', x.driver_token_hash IS NOT NULL, 'arrival_source', x.arrival_source)
     ORDER BY x.trip_seq), '[]'::json)
     FROM procurement.transport_trip x LEFT JOIN procurement.sourcing_delivery d ON d.delivery_id = x.delivery_id
    WHERE x.order_id = t.order_id AND x.status <> 'cancelled') AS trips`;
const ORDER_FROM = `procurement.transport_order t
  JOIN identity.organization sh ON sh.org_id = t.shipper_org_id
  LEFT JOIN identity.organization ca ON ca.org_id = t.carrier_org_id
  LEFT JOIN procurement.commodity cm ON cm.commodity_id = t.commodity_id
  JOIN procurement.sourcing_allocation a ON a.allocation_id = t.allocation_id
  JOIN procurement.sourcing_round r ON r.round_id = t.round_id
  LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id`;
const loadOrder = async (c, id) => (await c.query(`SELECT ${ORDER_COLS} FROM ${ORDER_FROM} WHERE t.order_id = $1`, [id])).rows[0];
const isOpen = (t) => t.status === 'open' && (!t.closes_at || new Date(t.closes_at).getTime() > Date.now());

/** แบ่งเที่ยวตามความจุรถ: เต็มคันก่อน เที่ยวสุดท้ายเป็นเศษ */
function splitTrips(total, capacity) {
  const out = [];
  let left = r3(total);
  while (left > 1e-9 && out.length < 500) {
    const q = r3(Math.min(capacity, left));
    out.push(q);
    left = r3(left - q);
  }
  return out;
}
async function insertTrips(c, orderId, tons, startSeq = 1) {
  for (const [i, q] of tons.entries()) {
    // eslint-disable-next-line no-await-in-loop
    await c.query('INSERT INTO procurement.transport_trip (order_id, trip_seq, planned_tons) VALUES ($1, $2, $3)', [orderId, startSeq + i, q]);
  }
}
/** มอบงาน: ราคาหน้าคลังที่ยังไม่มีค่าขนส่งตกลง → บันทึกเป็นค่าขนส่งของผลจัดสรร (ใบแจ้งหนี้ค่าขนส่งของระบบเดิมใช้ต่อได้) */
async function award(c, order, carrierId, price, bidId) {
  await c.query(
    `UPDATE procurement.transport_order SET status = 'awarded', carrier_org_id = $2, price_per_ton = $3, awarded_bid_id = $4, awarded_at = now(), updated_at = now()
      WHERE order_id = $1`, [order.order_id, carrierId, price, bidId],
  );
  const a = (await c.query('SELECT allocation_id, offer_id, price_basis, transport_quote_id, unit_price FROM procurement.sourcing_allocation WHERE allocation_id = $1 FOR UPDATE',
    [order.allocation_id])).rows[0];
  if (a.price_basis === 'ex_mill' && !a.transport_quote_id) {
    const q = (await c.query(
      `INSERT INTO procurement.sourcing_transport_quote (offer_id, carrier_org_id, price_per_unit, note) VALUES ($1, $2, $3, $4)
       ON CONFLICT (offer_id, carrier_org_id) DO UPDATE SET price_per_unit = EXCLUDED.price_per_unit, status = 'active', updated_at = now()
       RETURNING quote_id`, [a.offer_id, carrierId, price, `คำสั่งขนส่ง ${order.order_no}`],
    )).rows[0];
    await c.query(
      `UPDATE procurement.sourcing_allocation SET transport_quote_id = $2, transport_per_unit = $3, landed_per_unit = unit_price + $3 WHERE allocation_id = $1`,
      [a.allocation_id, q.quote_id, price],
    );
  }
}

// ---------------------------------------------------------------- ผู้จ่ายค่าขนส่ง
router.get('/transport/eligible', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => (await c.query(
    `${ELIGIBLE_SQL} AND NOT EXISTS (SELECT 1 FROM procurement.transport_order t WHERE t.allocation_id = a.allocation_id AND t.status <> 'cancelled')
       AND ${REMAINING} > 0 ORDER BY a.created_at DESC LIMIT 200`, [me],
  )).rows);
  res.json(out);
}));

router.get('/transport/carriers', wrap(async (req, res) => {
  // q: ค้นหาชื่อ (รายชื่อเริ่มต้นจำกัด 300 ราย เรียงตามจำนวนรถ)
  const q = str(req.query.q).slice(0, 100).replace(/[\\%_]/g, (m) => `\\${m}`);
  // L3: ระบุต้นทาง + ช่วงรับสินค้า → นับรถเที่ยวกลับ (เที่ยวที่จบที่จังหวัดต้นทางในช่วงนั้น) และเรียงขึ้นก่อน
  const op = str(req.query.origin_province).slice(0, 100);
  const of = DATE_RE.test(str(req.query.from)) ? str(req.query.from) : todayBkk();
  const ot = DATE_RE.test(str(req.query.to)) ? str(req.query.to) : of;
  const out = await db(req, async (c) => {
    const rows = (await c.query(
    `SELECT o.org_id, o.org_name, CASE WHEN $2 = '' THEN 0 ELSE ${FL.backhaulTripsSql('o.org_id', '$2', '$3', '$4')} END AS backhaul_trips,
            count(v.*) FILTER (WHERE v.status = 'active')::int AS vehicles,
            count(v.*) FILTER (WHERE v.status = 'active' AND v.wheel_class = '10w')::int AS ten_wheel,
            count(v.*) FILTER (WHERE v.status = 'active' AND v.wheel_class = 'trailer')::int AS trailers
       FROM identity.organization o LEFT JOIN logistics.carrier_vehicle v ON v.org_id = o.org_id
      WHERE o.kyb_status = 'Verified' AND procurement.is_transport_member(o.org_id) AND ($1 = '' OR o.org_name ILIKE '%' || $1 || '%')
      GROUP BY o.org_id ORDER BY 3 DESC, count(v.*) FILTER (WHERE v.status = 'active') DESC, o.org_name LIMIT 300`, [q, op, of, ot],
    )).rows;
    // L4: คะแนนผู้ขนส่ง (แบบย่อ)
    const sc = await CS.scorecards(c, rows.map((x) => x.org_id));
    return rows.map((x) => ({ ...x, score: CS.brief(sc.get(x.org_id)) }));
  });
  res.json(out);
}));

router.post('/transport/orders', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  needUuid(b.allocation_id, 'allocation_not_found');
  const v = {
    cap: b.truck_capacity_tons === undefined || b.truck_capacity_tons === null || b.truck_capacity_tons === '' ? 21 : Number(b.truck_capacity_tons),
    from: str(b.pickup_from), to: str(b.pickup_to), vclass: str(b.vehicle_class) || 'any', cargo: str(b.cargo_form) || 'bulk',
    reqs: str(b.requirements) || null, method: str(b.method) || 'open', hours: b.tender_hours === undefined ? 24 : Number(b.tender_hours),
    invited: Array.isArray(b.invited_carrier_ids) ? [...new Set(b.invited_carrier_ids.map(String))] : [],
    // L3: ค่ารอลงสินค้า (ฟรีกี่นาที · บาท/ชั่วโมงหลังจากนั้น · 0 = ไม่คิด)
    free: b.detention_free_minutes === undefined || b.detention_free_minutes === null || b.detention_free_minutes === '' ? 120 : Number(b.detention_free_minutes),
    rate: b.detention_per_hour === undefined || b.detention_per_hour === null || b.detention_per_hour === '' ? 0 : Number(b.detention_per_hour),
  };
  if (!(Number.isInteger(v.free) && v.free >= 0 && v.free <= 1440)) fail(400, 'invalid_detention_free_minutes');
  if (!(v.rate >= 0 && v.rate <= 100000)) fail(400, 'invalid_detention_rate');
  if (!(v.cap >= 1 && v.cap <= 60)) fail(400, 'invalid_truck_capacity');
  if (!DATE_RE.test(v.from) || !DATE_RE.test(v.to) || v.from > v.to || v.from < todayBkk()) fail(400, 'invalid_pickup_window');
  if (!VCLASS.includes(v.vclass)) fail(400, 'invalid_vehicle_class');
  if (!CARGO.includes(v.cargo)) fail(400, 'invalid_cargo_form');
  if (v.reqs && v.reqs.length > 500) fail(400, 'invalid_requirements');
  if (!['open', 'invited', 'agreed'].includes(v.method)) fail(400, 'invalid_method');
  if (v.method !== 'agreed' && !(Number.isInteger(v.hours) && v.hours >= 1 && v.hours <= 168)) fail(400, 'invalid_tender_hours');
  const out = await db(req, async (c) => txn(c, async () => {
    await loadMe(c, me);
    const a = (await c.query(`${ELIGIBLE_SQL} AND a.allocation_id = $2 FOR UPDATE OF a`, [me, b.allocation_id])).rows[0];
    if (!a) fail(404, 'allocation_not_found');
    const remaining = r3(a.remaining_tons);
    if (!(remaining > 0)) fail(409, 'nothing_to_ship');
    const dup = (await c.query(`SELECT order_no FROM procurement.transport_order WHERE allocation_id = $1 AND status <> 'cancelled'`, [a.allocation_id])).rows[0];
    if (dup) fail(409, 'transport_order_exists', { order_no: dup.order_no });
    // มีค่าขนส่งที่ตกลงไว้ตอนจัดหาแล้ว = ใช้ผู้ขนส่งรายนั้น (ไม่ประกวดซ้ำ)
    if (a.transport_quote_id && v.method !== 'agreed') fail(409, 'freight_already_agreed', { carrier: a.agreed_carrier_name });
    if (v.method === 'agreed' && !a.transport_quote_id) fail(400, 'no_agreed_carrier');
    if (v.method === 'invited') {
      if (!v.invited.length || v.invited.length > 30 || !v.invited.every((x) => UUID_RE.test(x))) fail(400, 'invited_carriers_required');
      const ok = (await c.query(
        `SELECT count(*)::int AS n FROM identity.organization o WHERE o.org_id = ANY($1::uuid[]) AND o.kyb_status = 'Verified'
            AND procurement.is_transport_member(o.org_id) AND o.org_id <> $2`, [v.invited, me],
      )).rows[0].n;
      if (ok !== v.invited.length) fail(400, 'invalid_invited_carrier');
    }
    const t = (await c.query(
      `INSERT INTO procurement.transport_order (order_no, allocation_id, round_id, shipper_org_id, shipper_role, commodity_id, origin_address, origin_province,
         destination_address, destination_province, total_tons, truck_capacity_tons, pickup_from, pickup_to, vehicle_class, cargo_form, requirements, method, closes_at,
         detention_free_minutes, detention_per_hour)
       VALUES ('TO-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYY') || '-' || lpad(nextval('procurement.transport_order_seq')::text, 6, '0'),
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) RETURNING order_id, order_no`,
      [a.allocation_id, a.round_id, me, a.shipper_role, a.commodity_id, a.origin_address, a.origin_province, a.delivery_address || a.delivery_province,
        a.delivery_province, remaining, v.cap, v.from, v.to, v.vclass, v.cargo, v.reqs, v.method,
        v.method === 'agreed' ? null : new Date(Date.now() + v.hours * 3600e3).toISOString(), v.free, v.rate],
    )).rows[0];
    await insertTrips(c, t.order_id, splitTrips(remaining, v.cap));
    for (const x of v.invited) {
      // eslint-disable-next-line no-await-in-loop
      await c.query('INSERT INTO procurement.transport_order_invite (order_id, carrier_org_id) VALUES ($1, $2)', [t.order_id, x]);
    }
    if (v.method === 'agreed') await award(c, { ...t, allocation_id: a.allocation_id }, a.agreed_carrier_id, Number(a.transport_per_unit), null);
    await logAccess(c, 'write', 'procurement.transport_order', t.order_id);
    return loadOrder(c, t.order_id);
  }));
  res.status(201).json(out);
}));

router.get('/transport/orders/mine', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const rows = (await c.query(`SELECT ${ORDER_COLS} FROM ${ORDER_FROM} WHERE t.shipper_org_id = $1 ORDER BY t.created_at DESC LIMIT 200`, [me])).rows;
    for (const t of rows) {
      // ผู้จ่ายเห็นข้อเสนอทุกรายพร้อมราคา (ผู้ขนส่งไม่เห็นของกันและกัน)
      // eslint-disable-next-line no-await-in-loop
      t.bids = (await c.query(
        `SELECT b.bid_id, b.carrier_org_id, o.org_name AS carrier_name, b.price_per_ton, b.vehicle_class, b.trucks_per_day,
                to_char(b.available_from, 'YYYY-MM-DD') AS available_from, b.note, b.updated_at,
                (SELECT count(*)::int FROM logistics.carrier_vehicle v WHERE v.org_id = b.carrier_org_id AND v.status = 'active') AS vehicles,
                ${FL.backhaulTripsSql('b.carrier_org_id', '$2', '$3', '$4')} AS backhaul_trips
           FROM procurement.transport_bid b JOIN identity.organization o ON o.org_id = b.carrier_org_id
          WHERE b.order_id = $1 AND b.status = 'active' ORDER BY b.price_per_ton, b.updated_at`, [t.order_id, t.origin_province, t.pickup_from, t.pickup_to],
      )).rows;
      // L4: คะแนนผู้ขนส่งของผู้เสนอแต่ละราย (แบบย่อ — ไม่มีความเห็นรายเที่ยว)
      // eslint-disable-next-line no-await-in-loop
      const sc = await CS.scorecards(c, [...t.bids.map((b) => b.carrier_org_id), t.carrier_org_id]);
      t.bids.forEach((b) => { b.score = CS.brief(sc.get(b.carrier_org_id)); });
      t.carrier_score = t.carrier_org_id ? CS.brief(sc.get(t.carrier_org_id)) : null;
      t.invited = (await c.query(  // eslint-disable-line no-await-in-loop
        `SELECT i.carrier_org_id, o.org_name FROM procurement.transport_order_invite i JOIN identity.organization o ON o.org_id = i.carrier_org_id WHERE i.order_id = $1`,
        [t.order_id],
      )).rows;
    }
    return rows;
  });
  res.json(out);
}));

async function lockShipperOrder(c, me, id) {
  needUuid(id, 'transport_order_not_found');
  const t = (await c.query('SELECT * FROM procurement.transport_order WHERE order_id = $1 AND shipper_org_id = $2 FOR UPDATE', [id, me])).rows[0];
  if (!t) fail(404, 'transport_order_not_found');
  return t;
}

router.post('/transport/orders/:id/award', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const bidId = str(req.body && req.body.bid_id);
  needUuid(bidId, 'bid_not_found');
  const out = await db(req, async (c) => txn(c, async () => {
    const t = await lockShipperOrder(c, me, req.params.id);
    if (t.status !== 'open') fail(409, 'transport_order_not_open', { status: t.status });
    const b = (await c.query(`SELECT * FROM procurement.transport_bid WHERE bid_id = $1 AND order_id = $2 AND status = 'active'`, [bidId, t.order_id])).rows[0];
    if (!b) fail(404, 'bid_not_found');
    if (!(await c.query('SELECT procurement.is_transport_member($1) AS ok', [b.carrier_org_id])).rows[0].ok) fail(409, 'carrier_not_member');
    await award(c, t, b.carrier_org_id, Number(b.price_per_ton), b.bid_id);
    await logAccess(c, 'write', 'procurement.transport_order', t.order_id);
    return loadOrder(c, t.order_id);
  }));
  res.json(out);
}));

router.post('/transport/orders/:id/cancel', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const reason = str(req.body && req.body.reason);
  if (reason.length < 2 || reason.length > 500) fail(400, 'reason_required');
  const out = await db(req, async (c) => txn(c, async () => {
    const t = await lockShipperOrder(c, me, req.params.id);
    if (t.status === 'cancelled') fail(409, 'transport_order_cancelled');
    const moving = (await c.query(
      `SELECT count(*)::int AS n FROM procurement.transport_trip WHERE order_id = $1 AND (status IN ('in_transit', 'arrived') OR delivery_id IS NOT NULL)`, [t.order_id],
    )).rows[0].n;
    if (moving) fail(409, 'trips_in_progress', { trips: moving });
    await c.query(`UPDATE procurement.transport_order SET status = 'cancelled', cancel_reason = $2, cancelled_at = now(), updated_at = now() WHERE order_id = $1`, [t.order_id, reason]);
    await c.query(`UPDATE procurement.transport_trip SET status = 'cancelled', driver_token_hash = NULL, updated_at = now() WHERE order_id = $1`, [t.order_id]);
    // L2: คิวลงสินค้าที่จองไว้ + กล่อง GPS ที่ผูกไว้ของเที่ยวในคำสั่งนี้
    await c.query(`UPDATE procurement.dock_booking SET status = 'cancelled', cancel_reason = 'ยกเลิกคำสั่งขนส่ง', cancelled_at = now(), updated_at = now()
                    WHERE status = 'booked' AND trip_id IN (SELECT trip_id FROM procurement.transport_trip WHERE order_id = $1)`, [t.order_id]);
    await c.query(`UPDATE procurement.trip_device SET detached_at = now()
                    WHERE detached_at IS NULL AND trip_id IN (SELECT trip_id FROM procurement.transport_trip WHERE order_id = $1)`, [t.order_id]);
    await logAccess(c, 'write', 'procurement.transport_order', t.order_id);
    return { status: 'cancelled' };
  }));
  res.json(out);
}));

// ---------------------------------------------------------------- ผู้ขนส่ง
router.get('/transport/market', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'carrier');
    const open = (await c.query(
      `SELECT ${ORDER_COLS}, mb.price_per_ton AS my_price, mb.vehicle_class AS my_vehicle_class, mb.trucks_per_day AS my_trucks_per_day,
              to_char(mb.available_from, 'YYYY-MM-DD') AS my_available_from, mb.note AS my_note, mb.status AS my_bid_status
         FROM ${ORDER_FROM}
         LEFT JOIN procurement.transport_bid mb ON mb.order_id = t.order_id AND mb.carrier_org_id = $1
        WHERE t.status = 'open' AND t.closes_at > now() AND t.shipper_org_id <> $1
          AND (t.method = 'open' OR EXISTS (SELECT 1 FROM procurement.transport_order_invite i WHERE i.order_id = t.order_id AND i.carrier_org_id = $1))
        ORDER BY t.closes_at LIMIT 200`, [me],
    )).rows.map((t) => { const x = { ...t }; delete x.trips; x.trip_count = t.trips.length; return x; });
    const mine = (await c.query(`SELECT ${ORDER_COLS} FROM ${ORDER_FROM} WHERE t.carrier_org_id = $1 AND t.status = 'awarded' ORDER BY t.awarded_at DESC LIMIT 200`, [me])).rows;
    return { open, mine };
  });
  res.json(out);
}));

/** L3: งานเที่ยวกลับ — งานที่เปิดรับข้อเสนอ (ที่ท่านเสนอได้) ซึ่งต้นทางอยู่ใกล้ปลายทางของเที่ยวเดิม/รถเที่ยวเปล่าที่ท่านประกาศ */
router.get('/transport/backhaul', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'carrier');
    const orders = (await c.query(
      `SELECT t.order_id, t.order_no, t.origin_address, t.origin_province, t.destination_address, t.destination_province, t.total_tons, t.vehicle_class,
              to_char(t.pickup_from, 'YYYY-MM-DD') AS pickup_from, to_char(t.pickup_to, 'YYYY-MM-DD') AS pickup_to, t.closes_at, t.method,
              sh.org_name AS shipper_name, cm.name_th AS commodity_name,
              (SELECT count(*)::int FROM procurement.transport_trip x WHERE x.order_id = t.order_id AND x.status <> 'cancelled') AS trip_count,
              (SELECT b.price_per_ton FROM procurement.transport_bid b WHERE b.order_id = t.order_id AND b.carrier_org_id = $1 AND b.status = 'active') AS my_price
         FROM procurement.transport_order t JOIN identity.organization sh ON sh.org_id = t.shipper_org_id
         LEFT JOIN procurement.commodity cm ON cm.commodity_id = t.commodity_id
        WHERE t.status = 'open' AND t.closes_at > now() AND t.shipper_org_id <> $1
          AND (t.method = 'open' OR EXISTS (SELECT 1 FROM procurement.transport_order_invite i WHERE i.order_id = t.order_id AND i.carrier_org_id = $1))
        ORDER BY t.pickup_from LIMIT 300`, [me],
    )).rows;
    const trucks = await FL.freeTrucks(c, me);
    const legs = await FL.emptyLegs(c, me);
    return { matches: FL.matchBackhaul(orders, trucks, legs), free_trucks: trucks.length, empty_legs: legs.length };
  });
  res.json(out);
}));

router.get('/transport/fleet', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'carrier');
    const vehicles = (await c.query(
      `SELECT carrier_vehicle_id, license_plate, plate_province, vehicle_type, wheel_class, capacity_ton, gvw_tons, status,
              procurement.vehicle_membership_ok(carrier_vehicle_id) AS membership_ok
         FROM logistics.carrier_vehicle WHERE org_id = $1 AND status = 'active' ORDER BY license_plate`, [me],
    )).rows;
    const drivers = (await c.query(
      `SELECT driver_id, full_name, phone, license_no, license_class, to_char(license_expires_on, 'YYYY-MM-DD') AS license_expires_on,
              (license_expires_on >= (now() AT TIME ZONE 'Asia/Bangkok')::date) AS license_valid
         FROM logistics.carrier_driver WHERE org_id = $1 AND status = 'active' ORDER BY full_name`, [me],
    )).rows;
    return { vehicles, drivers };
  });
  res.json(out);
}));

router.put('/transport/orders/:id/bid', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'transport_order_not_found');
  const b = req.body || {};
  const v = {
    price: Number(b.price_per_ton), vclass: str(b.vehicle_class) || '10w', trucks: b.trucks_per_day === undefined || b.trucks_per_day === null || b.trucks_per_day === '' ? null : Number(b.trucks_per_day),
    from: str(b.available_from) || null, note: str(b.note) || null,
  };
  if (!(v.price > 0 && v.price < 1e6)) fail(400, 'invalid_price_per_ton');
  if (!['6w', '10w', 'trailer'].includes(v.vclass)) fail(400, 'invalid_vehicle_class');
  if (v.trucks !== null && !(Number.isInteger(v.trucks) && v.trucks >= 1 && v.trucks <= 200)) fail(400, 'invalid_trucks_per_day');
  if (v.from && !DATE_RE.test(v.from)) fail(400, 'invalid_available_from');
  if (v.note && v.note.length > 500) fail(400, 'invalid_note');
  const out = await db(req, async (c) => txn(c, async () => {
    need(await loadMe(c, me), 'carrier');
    const t = (await c.query('SELECT * FROM procurement.transport_order WHERE order_id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!t) fail(404, 'transport_order_not_found');
    if (t.shipper_org_id === me) fail(409, 'cannot_bid_own_order');
    if (!isOpen(t)) fail(409, 'transport_order_not_open');
    if (t.method === 'invited') {
      const inv = (await c.query('SELECT 1 FROM procurement.transport_order_invite WHERE order_id = $1 AND carrier_org_id = $2', [t.order_id, me])).rows[0];
      if (!inv) fail(403, 'not_invited');
    }
    if (t.vehicle_class !== 'any' && t.vehicle_class !== v.vclass) fail(409, 'vehicle_class_mismatch', { required: t.vehicle_class });
    const row = (await c.query(
      `INSERT INTO procurement.transport_bid (order_id, carrier_org_id, price_per_ton, vehicle_class, trucks_per_day, available_from, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (order_id, carrier_org_id) DO UPDATE SET price_per_ton = EXCLUDED.price_per_ton, vehicle_class = EXCLUDED.vehicle_class,
         trucks_per_day = EXCLUDED.trucks_per_day, available_from = EXCLUDED.available_from, note = EXCLUDED.note, status = 'active', updated_at = now()
       RETURNING bid_id, price_per_ton, status`, [t.order_id, me, v.price, v.vclass, v.trucks, v.from, v.note],
    )).rows[0];
    await logAccess(c, 'write', 'procurement.transport_bid', row.bid_id);
    return row;
  }));
  res.json(out);
}));

router.post('/transport/orders/:id/bid/withdraw', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'transport_order_not_found');
  await db(req, async (c) => {
    const x = await c.query(
      `UPDATE procurement.transport_bid b SET status = 'withdrawn', updated_at = now() FROM procurement.transport_order t
        WHERE b.order_id = t.order_id AND t.order_id = $1 AND b.carrier_org_id = $2 AND b.status = 'active' AND t.status = 'open'`, [req.params.id, me],
    );
    if (!x.rowCount) fail(404, 'bid_not_found');
  });
  res.json({ status: 'withdrawn' });
}));

/** เที่ยวรถของงานที่ตนได้รับ (ผู้ขนส่ง) */
async function lockCarrierTrip(c, me, id) {
  needUuid(id, 'trip_not_found');
  const x = (await c.query(
    `SELECT x.*, t.carrier_org_id, t.status AS order_status, t.order_no, to_char(t.pickup_to, 'YYYY-MM-DD') AS pickup_to_text
       FROM procurement.transport_trip x JOIN procurement.transport_order t ON t.order_id = x.order_id
      WHERE x.trip_id = $1 FOR UPDATE OF x`, [id],
  )).rows[0];
  if (!x || x.carrier_org_id !== me) fail(404, 'trip_not_found');
  if (x.order_status !== 'awarded') fail(409, 'transport_order_not_awarded');
  return x;
}

router.post('/transport/trips/:id/assign', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const vid = str(b.carrier_vehicle_id);
  const did = str(b.driver_id);
  const date = str(b.planned_date);
  needUuid(vid, 'vehicle_not_found');
  needUuid(did, 'driver_not_found');
  if (!DATE_RE.test(date)) fail(400, 'invalid_planned_date');
  const out = await db(req, (c) => FB.again(() => txn(c, async () => {
    need(await loadMe(c, me), 'carrier');
    const x = await lockCarrierTrip(c, me, req.params.id);
    if (!['planned', 'assigned'].includes(x.status)) fail(409, 'trip_already_started', { status: x.status });
    const v = (await c.query(`SELECT *, procurement.vehicle_membership_ok(carrier_vehicle_id) AS membership_ok FROM logistics.carrier_vehicle
                                WHERE carrier_vehicle_id = $1 AND org_id = $2 AND status = 'active'`, [vid, me])).rows[0];
    if (!v) fail(404, 'vehicle_not_found');
    const d = (await c.query(`SELECT *, to_char(license_expires_on, 'YYYY-MM-DD') AS exp FROM logistics.carrier_driver WHERE driver_id = $1 AND org_id = $2 AND status = 'active'`, [did, me])).rows[0];
    if (!d) fail(404, 'driver_not_found');
    if (d.exp < date) fail(409, 'driver_license_expired', { license_expires_on: d.exp });
    // ช่วงเวลาที่ใช้รถ (LG1): ไม่ระบุ = 08:00–17:00 ของวันที่วิ่ง · วิ่งได้หลายเที่ยวต่อวันถ้าเวลาไม่ทับ · ทับกับงานอื่นทุกระบบ = จัดไม่ได้
    const plan = FB.readPlan(b, { start: FB.bkk(date, '08:00'), end: FB.bkk(date, '17:00') });
    if (FB.ymd(plan.start) !== date) fail(400, 'plan_date_mismatch', { planned_date: date });
    await FB.useReservation(c, { me, body: b, vehicleId: vid, kind: 'procurement_trip', id: x.trip_id, actor: `org:${me}` });
    const warnings = await FB.assertAssignable(c, { me, vehicle: v, driver: d, plan, kind: 'procurement_trip', id: x.trip_id });
    const cap = Number(v.capacity_ton || v.gvw_tons || 0);
    if (v.capacity_ton && Number(x.planned_tons) > Number(v.capacity_ton) + 1e-9) warnings.push({ code: 'over_capacity', capacity_ton: Number(v.capacity_ton), planned_tons: Number(x.planned_tons) });
    if (!cap) warnings.push({ code: 'capacity_unknown' });
    if (!v.membership_ok) warnings.push({ code: 'vehicle_membership_unpaid' });
    if (x.pickup_to_text < date) warnings.push({ code: 'after_pickup_window', pickup_to: x.pickup_to_text });
    await c.query(
      `UPDATE procurement.transport_trip SET carrier_vehicle_id = $2, driver_id = $3, planned_date = $4, status = 'assigned', warnings = $5, updated_at = now(),
              vehicle_snapshot = $6, driver_snapshot = $7, plan_start_at = $8, plan_end_at = $9 WHERE trip_id = $1`,
      [x.trip_id, vid, did, date, JSON.stringify(warnings),
        JSON.stringify({ plate: v.license_plate, province: v.plate_province, wheel_class: v.wheel_class, capacity_ton: v.capacity_ton === null ? null : Number(v.capacity_ton) }),
        JSON.stringify({ name: d.full_name, phone: d.phone, license_no: d.license_no, license_class: d.license_class, license_expires_on: d.exp }), plan.start.toISOString(), plan.end.toISOString()],
    );
    await logAccess(c, 'write', 'procurement.transport_trip', x.trip_id);
    return { trip_id: x.trip_id, status: 'assigned', warnings, plan_start_at: plan.start, plan_end_at: plan.end };
  })));
  res.json(out);
}));

const tripMove = (from, to, col) => wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => txn(c, async () => {
    const x = await lockCarrierTrip(c, me, req.params.id);
    if (x.status !== from) fail(409, 'trip_status_conflict', { status: x.status });
    // L2: จุดรับที่บังคับจองคิว ต้องจองก่อนออกเดินทาง · ถึงปลายทางจากผู้ขนส่ง = arrival_source 'carrier'
    if (to === 'in_transit') await TT.assertCanDepart(c, await TT.loadTrip(c, x.trip_id));
    await c.query(`UPDATE procurement.transport_trip SET status = $2, ${col} = now(), updated_at = now()${to === 'arrived' ? ", arrival_source = 'carrier'" : ''} WHERE trip_id = $1`,
      [x.trip_id, to]);
    await logAccess(c, 'write', 'procurement.transport_trip', x.trip_id);
    return { trip_id: x.trip_id, status: to };
  }));
  res.json(out);
});
router.post('/transport/trips/:id/depart', tripMove('assigned', 'in_transit', 'departed_at'));
router.post('/transport/trips/:id/arrive', tripMove('in_transit', 'arrived', 'arrived_at'));

router.post('/transport/orders/:id/trips', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'transport_order_not_found');
  const tons = Number(req.body && req.body.planned_tons);
  if (!(tons > 0 && tons <= 60)) fail(400, 'invalid_planned_tons');
  const out = await db(req, async (c) => txn(c, async () => {
    const t = (await c.query('SELECT * FROM procurement.transport_order WHERE order_id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!t || (t.shipper_org_id !== me && t.carrier_org_id !== me)) fail(404, 'transport_order_not_found');
    if (t.status === 'cancelled') fail(409, 'transport_order_cancelled');
    // เพิ่มเที่ยวได้ไม่เกินปริมาณที่ยังต้องส่ง (เผื่อเที่ยวที่บรรทุกได้น้อยกว่าแผน/ส่งทดแทน)
    const s = (await c.query(
      `SELECT ${REMAINING} AS remaining, (SELECT COALESCE(SUM(x.planned_tons), 0) FROM procurement.transport_trip x
          WHERE x.order_id = $1 AND x.status <> 'cancelled' AND x.delivery_id IS NULL) AS unshipped_planned,
              (SELECT COALESCE(max(trip_seq), 0) FROM procurement.transport_trip WHERE order_id = $1) AS seq
         FROM procurement.sourcing_allocation a WHERE a.allocation_id = $2`, [t.order_id, t.allocation_id],
    )).rows[0];
    const room = r3(Number(s.remaining) - Number(s.unshipped_planned));
    if (tons > room + 1e-9) fail(409, 'exceeds_remaining', { room: Math.max(0, room) });
    await insertTrips(c, t.order_id, [r3(tons)], Number(s.seq) + 1);
    await logAccess(c, 'write', 'procurement.transport_order', t.order_id);
    return loadOrder(c, t.order_id);
  }));
  res.status(201).json(out);
}));

module.exports = router;
