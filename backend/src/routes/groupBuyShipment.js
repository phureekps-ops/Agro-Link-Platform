const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const S = require('../lib/groupBuyShipment');
const FB = require('../lib/fleetBooking');

const router = express.Router();

/**
 * แผนเที่ยวรถ — งานขนส่งประมูลรวมออเดอร์ (backend/db/grant_group_buy_shipment.sql)
 * mounted at '/procurement' ก่อน groupbuy.js (groupbuy.js กันทุกคำขอที่ผ่านให้เป็นสหกรณ์เท่านั้น)
 *
 *   POST /transport/bookings/:id/trips      ผู้ขนส่ง: วางแผนเที่ยว { vehicle_id, driver_id, planned_departure_at,
 *                                           stops: [{ delivery_note_id, quantity, planned_arrival_at }], dry_run? }
 *                                           dry_run = ตรวจอย่างเดียว คืน { errors, warnings } ไม่บันทึก
 *   POST /shipment-trips/:id/status         ผู้ขนส่ง: loading | in_transit (ออกเดินทาง) | cancelled { note? }
 *   POST /shipment-stops/:id/status         ผู้ขนส่ง: arrived | delivered { received_by, delivered_qty? } | failed { note }
 *
 * ตรวจกับเงื่อนไขจุดรับของ (lib/groupBuyShipment.js checkTrip): รถใหญ่เกิน/น้ำหนักรวมเกิน/บรรทุกเกิน/ใบขับขี่หมดอายุ = ห้าม
 * เวลาทับกับงานอื่นของรถ/คนขับ (ทุกระบบ — LG1) = ห้าม
 * นอกวัน-เวลารับของ/เกินปริมาณลงของต่อวัน/ประกันหมดอายุ = เตือน (บันทึกไว้ในเที่ยว)
 * ส่งมอบครบ = ผู้ขนส่งบันทึกผู้รับ · ผู้ซื้อยืนยันรับของด้วย GRN ตามเดิม (ใบส่งสินค้า → delivered)
 */
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class HttpError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new HttpError(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err instanceof HttpError) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const needUuid = (v, error) => { if (!UUID_RE.test(String(v || ''))) fail(404, error); };
const toDate = (v) => { const d = new Date(v); return v && !Number.isNaN(d.getTime()) ? d : null; };

// งานที่ได้รับแล้ว → ตรวจแค่เป็นผู้ให้บริการขนส่ง (สมาชิกภาพหมดอายุไม่ตัดงานที่กำลังทำ — grant_carrier_membership.sql)
async function requireCarrier(client, orgId) {
  const ok = (await client.query('SELECT procurement.is_transport_provider($1) AS ok', [orgId])).rows[0].ok;
  if (!ok) fail(403, 'not_transport_member');
}

function readTrip(body) {
  const b = body || {};
  needUuid(b.vehicle_id, 'vehicle_not_found');
  needUuid(b.driver_id, 'driver_not_found');
  const departure = toDate(b.planned_departure_at);
  if (!departure || departure.getTime() > Date.now() + 90 * 864e5 || departure.getTime() < Date.now() - 7 * 864e5) {
    fail(400, 'invalid_planned_departure_at');
  }
  if (!Array.isArray(b.stops) || !b.stops.length || b.stops.length > 30) fail(400, 'stops_required');
  const seen = new Set();
  const stops = b.stops.map((s) => {
    if (!s || !UUID_RE.test(String(s.delivery_note_id))) fail(400, 'invalid_stop');
    if (seen.has(s.delivery_note_id)) fail(400, 'duplicate_stop');
    seen.add(s.delivery_note_id);
    const quantity = Math.round(Number(s.quantity) * 100) / 100;
    const plannedArrival = toDate(s.planned_arrival_at);
    if (!(quantity > 0)) fail(400, 'invalid_stop_quantity');
    if (!plannedArrival) fail(400, 'invalid_planned_arrival_at');
    return { deliveryNoteId: String(s.delivery_note_id), quantity, plannedArrival };
  });
  return { vehicleId: b.vehicle_id, driverId: b.driver_id, departure, stops, dryRun: b.dry_run === true };
}

router.post('/transport/bookings/:id/trips', wrap(async (req, res) => {
  needUuid(req.params.id, 'transport_booking_not_found');
  const me = req.subject.subjectId;
  const t = readTrip(req.body);
  const out = await db(req, async (client) => {
    await requireCarrier(client, me);
    const bk = (await client.query(
      `SELECT booking_id, group_buy_id, status FROM procurement.transport_booking
        WHERE booking_id = $1 AND carrier_org_id = $2 FOR UPDATE`, [req.params.id, me],
    )).rows[0];
    if (!bk) fail(404, 'transport_booking_not_found');
    if (!['accepted', 'in_transit'].includes(bk.status)) fail(409, 'booking_not_accepted', { current_status: bk.status });
    const vehicle = (await client.query(
      'SELECT * FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2', [t.vehicleId, me],
    )).rows[0];
    if (!vehicle) fail(404, 'vehicle_not_found');
    const driver = (await client.query(
      'SELECT * FROM logistics.carrier_driver WHERE driver_id = $1 AND org_id = $2', [t.driverId, me],
    )).rows[0];
    if (!driver) fail(404, 'driver_not_found');

    const ids = t.stops.map((s) => s.deliveryNoteId);
    const notes = new Map((await client.query(
      `SELECT dn.delivery_note_id, dn.delivery_note_no, dn.quantity, dn.quantity_unit, dn.status, dn.receiving_snapshot,
              o.org_name AS buyer_name,
              COALESCE((SELECT SUM(s.quantity) FROM procurement.shipment_stop s
                         WHERE s.delivery_note_id = dn.delivery_note_id AND s.status NOT IN ('cancelled', 'failed')), 0) AS planned_qty
         FROM procurement.group_buy_delivery_note dn JOIN identity.organization o ON o.org_id = dn.buyer_org_id
        WHERE dn.delivery_note_id = ANY($1::uuid[]) AND dn.booking_id = $2
        FOR UPDATE OF dn`, [ids, bk.booking_id],
    )).rows.map((n) => [n.delivery_note_id, n]));
    const stops = t.stops.map((s) => {
      const note = notes.get(s.deliveryNoteId);
      if (!note) fail(409, 'delivery_note_not_in_booking');
      if (['delivered', 'cancelled'].includes(note.status)) fail(409, 'delivery_note_closed', { delivery_note_no: note.delivery_note_no });
      const remaining = Math.round((Number(note.quantity) - Number(note.planned_qty)) * 100) / 100;
      if (s.quantity > remaining + 1e-9) {
        fail(409, 'over_planned_quantity', { delivery_note_no: note.delivery_note_no, remaining_qty: Math.max(remaining, 0) });
      }
      return { ...s, note };
    });

    const check = S.checkTrip({ vehicle, driver, departure: t.departure, stops });
    // ช่วงเวลาที่ใช้รถ (LG1): ก่อนออกรถ (ขึ้นของ) ถึงหลังจุดส่งสุดท้าย (ลงของ) · ทับกับงานอื่นทุกระบบ = วางแผนไม่ได้
    const cfg = await FB.settings(client);
    const lastArrival = Math.max(t.departure.getTime(), ...t.stops.map((s) => s.plannedArrival.getTime()));
    let plan;
    try {
      plan = FB.readPlan(req.body, { start: new Date(t.departure.getTime() - cfg.load_minutes * 60e3), end: new Date(lastArrival + Math.max(1, cfg.unload_minutes) * 60e3) });
    } catch (e) { if (e.body) fail(e.status, e.body.error); throw e; }
    const ready = FB.readiness({ vehicle, driver, end: plan.end, cfg });
    const seenCodes = new Set([...check.errors, ...check.warnings].map((x) => x.code));
    check.errors.push(...ready.errors.filter((x) => !seenCodes.has(x.code)));
    check.warnings.push(...ready.warnings.filter((x) => !seenCodes.has(x.code)));
    (await FB.conflicts(client, { me, vehicleId: vehicle.carrier_vehicle_id, driverId: driver.driver_id, start: plan.start, end: plan.end }))
      .forEach((x) => check.errors.push({ code: `${x.resource}_time_conflict`, ...x }));
    // ค่าสมาชิกรายคัน (grant_carrier_membership.sql): รถยังไม่ชำระ → เตือน ไม่บล็อกงานที่ได้รับแล้ว
    if (!(await client.query('SELECT procurement.vehicle_membership_ok($1) AS ok', [vehicle.carrier_vehicle_id])).rows[0].ok) {
      check.warnings.push({ code: 'vehicle_membership_unpaid' });
    }
    if (check.errors.length) fail(409, 'trip_check_failed', check);
    if (t.dryRun) return { dry_run: true, ...check, plan_start_at: plan.start, plan_end_at: plan.end };

    const trip = (await client.query(
      `INSERT INTO procurement.shipment_trip
         (trip_no, booking_id, group_buy_id, carrier_org_id, carrier_vehicle_id, driver_id, vehicle_snapshot, driver_snapshot,
          planned_departure_at, warnings, plan_start_at, plan_end_at)
       VALUES ('TRIP-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6)),
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING trip_id, trip_no, status, planned_departure_at, plan_start_at, plan_end_at`,
      [bk.booking_id, bk.group_buy_id, me, vehicle.carrier_vehicle_id, driver.driver_id,
        JSON.stringify(S.vehicleSnapshot(vehicle)), JSON.stringify(S.driverSnapshot(driver)), t.departure.toISOString(),
        JSON.stringify(check.warnings), plan.start.toISOString(), plan.end.toISOString()],
    )).rows[0];
    for (let i = 0; i < stops.length; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await client.query(
        `INSERT INTO procurement.shipment_stop (trip_id, delivery_note_id, seq, quantity, planned_arrival_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [trip.trip_id, stops[i].deliveryNoteId, i + 1, stops[i].quantity, stops[i].plannedArrival.toISOString()],
      );
    }
    await logAccess(client, 'write', 'procurement.shipment_trip', trip.trip_id);
    return { ...trip, warnings: check.warnings };
  });
  res.status(out.dry_run ? 200 : 201).json(out);
}));

const TRIP_NEXT = { planned: ['loading', 'in_transit', 'cancelled'], loading: ['in_transit', 'cancelled'] };

/** เปลี่ยนสถานะเที่ยว — ใช้ทั้งพอร์ทัลผู้ขนส่งและหน้าคนขับ (routes/driverWork.js) */
async function tripStatus(client, me, id, body) {
    needUuid(id, 'trip_not_found');
    const next = String((body && body.status) || '');
    const note = body && body.note ? String(body.note).trim().slice(0, 500) : null;
    await requireCarrier(client, me);
    const trip = (await client.query(
      `SELECT t.trip_id, t.status, t.booking_id, b.status AS booking_status
         FROM procurement.shipment_trip t JOIN procurement.transport_booking b ON b.booking_id = t.booking_id
        WHERE t.trip_id = $1 AND t.carrier_org_id = $2 FOR UPDATE OF t, b`, [id, me],
    )).rows[0];
    if (!trip) fail(404, 'trip_not_found');
    if (!(TRIP_NEXT[trip.status] || []).includes(next)) fail(409, 'invalid_status_transition', { current_status: trip.status });
    if (next === 'cancelled') {
      await client.query(
        `UPDATE procurement.shipment_trip SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, updated_at = now()
          WHERE trip_id = $1`, [trip.trip_id, note],
      );
      await client.query(`UPDATE procurement.shipment_stop SET status = 'cancelled' WHERE trip_id = $1`, [trip.trip_id]);
    } else if (next === 'loading') {
      await client.query(`UPDATE procurement.shipment_trip SET status = 'loading', updated_at = now() WHERE trip_id = $1`, [trip.trip_id]);
    } else {
      if (!['accepted', 'in_transit'].includes(trip.booking_status)) fail(409, 'booking_not_accepted', { current_status: trip.booking_status });
      await client.query(
        `UPDATE procurement.shipment_trip SET status = 'in_transit', departed_at = now(), updated_at = now() WHERE trip_id = $1`,
        [trip.trip_id],
      );
      // ออกเดินทาง = ผู้ขายส่งของออกแล้ว (ใบส่งสินค้าในเที่ยวนี้ → dispatched) · งานขนส่ง → in_transit
      await client.query(
        `UPDATE procurement.group_buy_delivery_note SET status = 'dispatched', dispatched_at = COALESCE(dispatched_at, now())
          WHERE status = 'issued' AND delivery_note_id IN (SELECT delivery_note_id FROM procurement.shipment_stop WHERE trip_id = $1)`,
        [trip.trip_id],
      );
      await client.query(
        `UPDATE procurement.transport_booking SET status = 'in_transit', updated_at = now() WHERE booking_id = $1 AND status = 'accepted'`,
        [trip.booking_id],
      );
    }
    await logAccess(client, 'write', 'procurement.shipment_trip', trip.trip_id);
    return { status: next };
}
router.post('/shipment-trips/:id/status', wrap(async (req, res) => {
  res.json(await db(req, (client) => tripStatus(client, req.subject.subjectId, req.params.id, req.body)));
}));

/** บันทึกผลที่จุดส่ง — ใช้ทั้งพอร์ทัลผู้ขนส่งและหน้าคนขับ */
async function stopStatus(client, me, id, body) {
    needUuid(id, 'stop_not_found');
    const b = body || {};
    const next = String(b.status || '');
    const note = b.note ? String(b.note).trim().slice(0, 500) : null;
    await requireCarrier(client, me);
    const st = (await client.query(
      `SELECT s.stop_id, s.trip_id, s.status, s.quantity, t.status AS trip_status
         FROM procurement.shipment_stop s JOIN procurement.shipment_trip t ON t.trip_id = s.trip_id
        WHERE s.stop_id = $1 AND t.carrier_org_id = $2 FOR UPDATE OF s, t`, [id, me],
    )).rows[0];
    if (!st) fail(404, 'stop_not_found');
    if (st.trip_status !== 'in_transit') fail(409, 'trip_not_in_transit', { trip_status: st.trip_status });
    const allowed = { arrived: ['pending'], delivered: ['pending', 'arrived'], failed: ['pending', 'arrived'] };
    if (!(allowed[next] || []).includes(st.status)) fail(409, 'invalid_status_transition', { current_status: st.status });
    if (next === 'arrived') {
      await client.query(`UPDATE procurement.shipment_stop SET status = 'arrived', arrived_at = now() WHERE stop_id = $1`, [st.stop_id]);
    } else if (next === 'delivered') {
      const receivedBy = String(b.received_by || '').trim();
      if (receivedBy.length < 2 || receivedBy.length > 120) fail(400, 'received_by_required');
      const qty = b.delivered_qty === undefined || b.delivered_qty === null || b.delivered_qty === ''
        ? Number(st.quantity) : Math.round(Number(b.delivered_qty) * 100) / 100;
      if (!(qty >= 0) || qty > Number(st.quantity) + 1e-9) fail(400, 'invalid_delivered_qty', { max: Number(st.quantity) });
      await client.query(
        `UPDATE procurement.shipment_stop SET status = 'delivered', delivered_at = now(), arrived_at = COALESCE(arrived_at, now()),
                delivered_qty = $2, received_by = $3, note = COALESCE($4, note)
          WHERE stop_id = $1`, [st.stop_id, qty, receivedBy, note],
      );
    } else {
      if (!note) fail(400, 'reason_required');
      await client.query(`UPDATE procurement.shipment_stop SET status = 'failed', note = $2 WHERE stop_id = $1`, [st.stop_id, note]);
    }
    const settled = await S.settleTrip(client, st.trip_id);
    await logAccess(client, 'write', 'procurement.shipment_stop', st.stop_id);
    return { status: next, trip_completed: settled.tripCompleted, booking_delivered: settled.bookingDelivered };
}
router.post('/shipment-stops/:id/status', wrap(async (req, res) => {
  res.json(await db(req, (client) => stopStatus(client, req.subject.subjectId, req.params.id, req.body)));
}));

module.exports = router;
module.exports.driverApi = { tripStatus, stopStatus };
