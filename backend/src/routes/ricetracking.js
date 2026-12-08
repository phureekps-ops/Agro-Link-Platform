const express = require('express');

const { withSessionContext, withServiceRole, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const { loadMe, need, txn } = require('./ricetrade');
const TT = require('../lib/tripTracking');

/**
 * ระบบขนส่งกลาง L2 (db/grant_logistics_l2.sql) — ติดตามรถรายเที่ยว + คิวลงสินค้า · mount ที่ /ricetrade (ต้องเข้าสู่ระบบ)
 *
 * ติดตาม (ผู้ขนส่ง · ผู้จ่ายค่าขนส่ง · ผู้ซื้อ · ผู้ขาย ของใบสั่งซื้อนั้น)
 *   GET  /transport/trips/:id/tracking               เส้นทาง · ตำแหน่งล่าสุด · ระยะ/ETA ถึงปลายทาง · ข้อเตือน · คิว · (ผู้ขนส่ง: ลิงก์คนขับ/อุปกรณ์)
 * ผู้ขนส่งที่ได้งาน
 *   POST /transport/trips/:id/positions              ส่งตำแหน่งจากแอป/มือถือที่เข้าสู่ระบบ { positions: [...] } ≤ 200
 *   POST /transport/trips/:id/driver-link            ออกลิงก์คนขับใหม่ (ลิงก์เดิมใช้ไม่ได้ทันที) → { token } (แสดงครั้งเดียว)
 *   POST /transport/trips/:id/driver-link/revoke
 *   POST /transport/trips/:id/devices { device_id } · POST /transport/trips/:id/devices/:did/detach   กล่อง GPS ของตน
 * คิวลงสินค้า
 *   GET  /transport/trips/:id/dock-slots?date=       ช่วงเวลาว่างของจุดรับปลายทาง (ผู้ขนส่ง/ผู้จ่ายค่าขนส่ง)
 *   POST /transport/trips/:id/dock-booking { slot_start }   จอง/เลื่อนคิว
 *   POST /dock/bookings/:id/cancel { reason }         ผู้จองหรือเจ้าของจุดรับ
 *   GET  /dock/points · PUT /dock/points/:id/config  เจ้าของจุดรับ (ผู้ซื้อ) ตั้งค่าคิว + พิกัดจุดรับ (lat/lng)
 *   GET  /dock/board?point_id=&date=                 ตารางคิวรายวัน + รถที่กำลังมาโดยไม่มีคิว + สถิติ
 *   POST /dock/bookings/:id/check-in · /complete · /no-show   เจ้าของจุดรับบันทึกที่ประตู
 *
 * driver — mount ที่ /ricetrade-driver (ไม่ต้องเข้าสู่ระบบ · header X-Trip-Token)
 *   GET /trip · POST /positions · POST /depart · POST /arrive
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const fail = (status, error, extra) => { throw TT.httpErr(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) {
    if (err && Number.isInteger(err.status) && err.body && err.body.error) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

async function tripFor(c, me, id, { lock = false, as = null } = {}) {
  if (!UUID_RE.test(String(id || ''))) fail(404, 'trip_not_found');
  const x = await TT.loadTrip(c, id, { lock });
  if (!x || x.status === 'cancelled') fail(404, 'trip_not_found');
  const r = TT.rolesOf(x, me);
  const ok = as ? as.some((k) => r[k]) : (r.carrier || r.shipper || r.buyer || r.supplier || r.dock);
  if (!ok) fail(404, 'trip_not_found');
  return { x, r };
}

// ---------------------------------------------------------------- ติดตาม
router.get('/transport/trips/:id/tracking', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const { x, r } = await tripFor(c, me, req.params.id);
    const s = await TT.summary(c, x);
    const trip = {
      trip_id: x.trip_id, trip_seq: x.trip_seq, order_no: x.order_no, status: x.status, planned_tons: x.planned_tons,
      planned_date: x.planned_date, vehicle: x.vehicle_snapshot, driver: x.driver_snapshot, departed_at: x.departed_at, arrived_at: x.arrived_at,
      arrival_source: x.arrival_source, carrier_name: x.carrier_name, commodity_name: x.commodity_name,
      origin: `${x.origin_address} จ.${x.origin_province}`,
    };
    let carrier = null;
    if (r.carrier) {
      const devices = (await c.query(
        `SELECT d.device_id, d.name, d.device_kind, d.last_seen_at, td.trip_id AS attached_trip,
                (SELECT 1 FROM logistics.shipment_device sd WHERE sd.device_id = d.device_id AND sd.detached_at IS NULL) IS NOT NULL AS on_shipment
           FROM logistics.tracking_device d
           LEFT JOIN procurement.trip_device td ON td.device_id = d.device_id AND td.detached_at IS NULL
          WHERE d.owner_org_id = $1 AND d.active AND d.device_kind <> 'temperature' ORDER BY d.name`, [me],
      )).rows;
      carrier = {
        driver_link_active: !!x.driver_token_hash, driver_link_created_at: x.driver_token_created_at,
        attached: devices.filter((d) => d.attached_trip === x.trip_id),
        available: devices.filter((d) => !d.attached_trip && !d.on_shipment),
      };
    }
    await logAccess(c, 'read', 'procurement.transport_trip', x.trip_id);
    return { trip, roles: r, ...s, carrier };
  });
  res.json(out);
}));

router.post('/transport/trips/:id/positions', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const out = await db(req, async (c) => txn(c, async () => {
    const { x } = await tripFor(c, me, req.params.id, { lock: true, as: ['carrier'] });
    return TT.insertPositions(c, x, Array.isArray(b.positions) ? b.positions : b, { source: 'carrier_app' });
  }));
  res.json(out);
}));

router.post('/transport/trips/:id/driver-link', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => txn(c, async () => {
    need(await loadMe(c, me), 'carrier');
    const { x } = await tripFor(c, me, req.params.id, { lock: true, as: ['carrier'] });
    if (!['assigned', 'in_transit'].includes(x.status)) fail(409, 'trip_not_active', { status: x.status });
    const token = TT.newToken();
    await c.query('UPDATE procurement.transport_trip SET driver_token_hash = $2, driver_token_created_at = now(), updated_at = now() WHERE trip_id = $1',
      [x.trip_id, TT.hashToken(token)]);
    await logAccess(c, 'write', 'procurement.transport_trip', x.trip_id);
    return { token };
  }));
  res.status(201).json(out);
}));
router.post('/transport/trips/:id/driver-link/revoke', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => txn(c, async () => {
    const { x } = await tripFor(c, me, req.params.id, { lock: true, as: ['carrier'] });
    await c.query('UPDATE procurement.transport_trip SET driver_token_hash = NULL, updated_at = now() WHERE trip_id = $1', [x.trip_id]);
    return { trip_id: x.trip_id, driver_link_active: false };
  }));
  res.json(out);
}));

router.post('/transport/trips/:id/devices', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const did = str(req.body && req.body.device_id);
  if (!UUID_RE.test(did)) fail(404, 'device_not_found');
  const out = await db(req, async (c) => txn(c, async () => {
    const { x } = await tripFor(c, me, req.params.id, { lock: true, as: ['carrier'] });
    if (!['assigned', 'in_transit'].includes(x.status)) fail(409, 'trip_not_active', { status: x.status });
    const d = (await c.query(`SELECT * FROM logistics.tracking_device WHERE device_id = $1 AND owner_org_id = $2 AND active AND device_kind <> 'temperature' FOR UPDATE`,
      [did, me])).rows[0];
    if (!d) fail(404, 'device_not_found');
    const busy = (await c.query(
      `SELECT (SELECT trip_id FROM procurement.trip_device WHERE device_id = $1 AND detached_at IS NULL) AS trip_id,
              (SELECT shipment_id FROM logistics.shipment_device WHERE device_id = $1 AND detached_at IS NULL) AS shipment_id`, [did],
    )).rows[0];
    if (busy.trip_id === x.trip_id) fail(409, 'device_already_attached');
    if (busy.trip_id || busy.shipment_id) fail(409, 'device_in_use');
    await c.query(`INSERT INTO procurement.trip_device (trip_id, device_id) VALUES ($1, $2)
                   ON CONFLICT (trip_id, device_id) DO UPDATE SET detached_at = NULL, attached_at = now()`, [x.trip_id, did]);
    await logAccess(c, 'write', 'procurement.trip_device', x.trip_id);
    return { trip_id: x.trip_id, device_id: did };
  }));
  res.status(201).json(out);
}));
router.post('/transport/trips/:id/devices/:did/detach', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => txn(c, async () => {
    const { x } = await tripFor(c, me, req.params.id, { lock: true, as: ['carrier'] });
    const r = await c.query('UPDATE procurement.trip_device SET detached_at = now() WHERE trip_id = $1 AND device_id::text = $2 AND detached_at IS NULL', [x.trip_id, str(req.params.did)]);
    if (!r.rowCount) fail(404, 'device_not_found');
    return { trip_id: x.trip_id, detached: true };
  }));
  res.json(out);
}));

// ---------------------------------------------------------------- คิวลงสินค้า: ผู้ขนส่ง / ผู้จ่ายค่าขนส่ง
router.get('/transport/trips/:id/dock-slots', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const date = str(req.query.date) || todayBkk();
  if (!DATE_RE.test(date)) fail(400, 'invalid_date');
  const out = await db(req, async (c) => {
    const { x } = await tripFor(c, me, req.params.id, { as: ['carrier', 'shipper'] });
    if (!x.point_id) fail(409, 'no_receiving_point');
    const cfg = await TT.dockConfig(c, x.point_id);
    const slots = TT.slotsOf(x, cfg, date);
    const used = slots.length ? await TT.slotUsage(c, x.point_id, slots[0].start, slots[slots.length - 1].end) : new Map();
    const mine = await TT.activeBooking(c, x.trip_id);
    const earliest = Date.now() + cfg.lead_hours * 3600e3;
    return {
      date, point: { name: x.point_name, address: x.point_address, open_time: x.open_time, close_time: x.close_time, receiving_days: x.receiving_days },
      config: { slot_minutes: cfg.slot_minutes, trucks_per_slot: cfg.trucks_per_slot, lead_hours: cfg.lead_hours, booking_required: cfg.booking_required },
      my_booking: mine,
      slots: slots.map((s) => {
        const n = used.get(s.start) || 0;
        const isMine = mine && new Date(mine.slot_start).toISOString() === s.start;
        return { ...s, booked: n, capacity: cfg.trucks_per_slot, mine: !!isMine,
          available: !isMine && n < cfg.trucks_per_slot && new Date(s.start).getTime() >= earliest };
      }),
    };
  });
  res.json(out);
}));

router.post('/transport/trips/:id/dock-booking', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const start = str(req.body && req.body.slot_start);
  const t0 = Date.parse(start);
  if (!Number.isFinite(t0)) fail(400, 'invalid_slot');
  const out = await db(req, async (c) => txn(c, async () => {
    const { x } = await tripFor(c, me, req.params.id, { lock: true, as: ['carrier', 'shipper'] });
    if (!['planned', 'assigned', 'in_transit'].includes(x.status)) fail(409, 'trip_not_active', { status: x.status });
    if (!x.point_id) fail(409, 'no_receiving_point');
    const cfg = await TT.dockConfig(c, x.point_id, { lock: true }); // ล็อกต่อจุดรับ กันจองชนกัน
    const date = new Date(t0 + 7 * 3600e3).toISOString().slice(0, 10);
    const slot = TT.slotsOf(x, cfg, date).find((s) => Date.parse(s.start) === t0);
    if (!slot) fail(400, 'invalid_slot');
    if (t0 < Date.now() + cfg.lead_hours * 3600e3) fail(409, 'slot_too_soon', { lead_hours: cfg.lead_hours });
    const old = await TT.activeBooking(c, x.trip_id);
    if (old && old.status !== 'booked') fail(409, 'booking_locked', { status: old.status });
    if (old && Date.parse(old.slot_start) === t0) return { ...old, unchanged: true };
    const n = (await c.query(`SELECT count(*)::int AS n FROM procurement.dock_booking WHERE point_id = $1 AND slot_start = $2 AND status = ANY($3)`,
      [x.point_id, slot.start, TT.ACTIVE_BOOKING])).rows[0].n;
    if (n >= cfg.trucks_per_slot) fail(409, 'slot_full');
    if (old) {
      await c.query(`UPDATE procurement.dock_booking SET status = 'cancelled', cancel_reason = 'เลื่อนคิว', cancelled_at = now(), updated_at = now() WHERE booking_id = $1`,
        [old.booking_id]);
    }
    const b = (await c.query(
      `INSERT INTO procurement.dock_booking (point_id, trip_id, slot_start, slot_end, booked_by_org) VALUES ($1, $2, $3, $4, $5)
       RETURNING booking_id, point_id, slot_start, slot_end, status`, [x.point_id, x.trip_id, slot.start, slot.end, me],
    )).rows[0];
    await logAccess(c, 'write', 'procurement.dock_booking', b.booking_id);
    return { ...b, rescheduled: !!old };
  }));
  res.status(201).json(out);
}));

async function lockBooking(c, id) {
  if (!UUID_RE.test(String(id || ''))) fail(404, 'booking_not_found');
  const b = (await c.query(
    `SELECT b.*, p.org_id AS point_org_id FROM procurement.dock_booking b JOIN procurement.receiving_point p ON p.point_id = b.point_id
      WHERE b.booking_id = $1 FOR UPDATE OF b`, [id],
  )).rows[0];
  if (!b) fail(404, 'booking_not_found');
  return b;
}

router.post('/dock/bookings/:id/cancel', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const reason = str(req.body && req.body.reason);
  if (!reason || reason.length > 300) fail(400, 'reason_required');
  const out = await db(req, async (c) => txn(c, async () => {
    const b = await lockBooking(c, req.params.id);
    const x = await TT.loadTrip(c, b.trip_id);
    const r = TT.rolesOf(x, me);
    if (!(r.carrier || r.shipper || b.point_org_id === me)) fail(404, 'booking_not_found');
    if (b.status !== 'booked') fail(409, 'booking_locked', { status: b.status });
    await c.query(`UPDATE procurement.dock_booking SET status = 'cancelled', cancel_reason = $2, cancelled_at = now(), updated_at = now() WHERE booking_id = $1`,
      [b.booking_id, reason]);
    await logAccess(c, 'write', 'procurement.dock_booking', b.booking_id);
    return { booking_id: b.booking_id, status: 'cancelled' };
  }));
  res.json(out);
}));

// ---------------------------------------------------------------- คิวลงสินค้า: เจ้าของจุดรับ (ผู้ซื้อ)
router.get('/dock/points', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => (await c.query(
    `SELECT p.point_id, p.name, p.province, p.lat, p.lng, p.receiving_days, to_char(p.open_time, 'HH24:MI') AS open_time, to_char(p.close_time, 'HH24:MI') AS close_time,
            COALESCE(d.slot_minutes, $2) AS slot_minutes, COALESCE(d.trucks_per_slot, $3) AS trucks_per_slot, COALESCE(d.lead_hours, $4) AS lead_hours,
            COALESCE(d.booking_required, $5) AS booking_required, COALESCE(d.geofence_m, $6) AS geofence_m
       FROM procurement.receiving_point p LEFT JOIN procurement.dock_config d ON d.point_id = p.point_id
      WHERE p.org_id = $1 AND p.active ORDER BY p.is_default DESC, p.name`,
    [me, TT.DOCK_DEFAULT.slot_minutes, TT.DOCK_DEFAULT.trucks_per_slot, TT.DOCK_DEFAULT.lead_hours, TT.DOCK_DEFAULT.booking_required, TT.DOCK_DEFAULT.geofence_m],
  )).rows);
  res.json(out);
}));

router.put('/dock/points/:id/config', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const v = {
    slot: Number(b.slot_minutes), trucks: Number(b.trucks_per_slot), lead: Number(b.lead_hours), req: b.booking_required === true, geo: Number(b.geofence_m),
  };
  if (![15, 30, 45, 60, 90, 120, 180, 240].includes(v.slot)) fail(400, 'invalid_slot_minutes');
  if (!(Number.isInteger(v.trucks) && v.trucks >= 1 && v.trucks <= 30)) fail(400, 'invalid_trucks_per_slot');
  if (!(Number.isInteger(v.lead) && v.lead >= 0 && v.lead <= 72)) fail(400, 'invalid_lead_hours');
  if (!(Number.isInteger(v.geo) && v.geo >= 100 && v.geo <= 5000)) fail(400, 'invalid_geofence');
  // พิกัดจุดรับ (ใช้คำนวณ ETA และถึงปลายทางอัตโนมัติ) — ส่งมาคู่กันหรือไม่ส่งเลย
  const hasLat = b.lat !== undefined && b.lat !== null && b.lat !== '';
  const hasLng = b.lng !== undefined && b.lng !== null && b.lng !== '';
  if (hasLat !== hasLng) fail(400, 'invalid_coordinates');
  const lat = hasLat ? Number(b.lat) : null; const lng = hasLng ? Number(b.lng) : null;
  if (hasLat && !(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0))) fail(400, 'invalid_coordinates');
  if (!UUID_RE.test(str(req.params.id))) fail(404, 'point_not_found');
  const out = await db(req, async (c) => txn(c, async () => {
    const p = (await c.query('SELECT point_id FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2 AND active', [req.params.id, me])).rows[0];
    if (!p) fail(404, 'point_not_found');
    const row = (await c.query(
      `INSERT INTO procurement.dock_config (point_id, slot_minutes, trucks_per_slot, lead_hours, booking_required, geofence_m) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (point_id) DO UPDATE SET slot_minutes = $2, trucks_per_slot = $3, lead_hours = $4, booking_required = $5, geofence_m = $6, updated_at = now()
       RETURNING *`, [p.point_id, v.slot, v.trucks, v.lead, v.req, v.geo],
    )).rows[0];
    if (hasLat) {
      await c.query('UPDATE procurement.receiving_point SET lat = $2, lng = $3, updated_at = now() WHERE point_id = $1',
        [p.point_id, Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6]);
    }
    await logAccess(c, 'write', 'procurement.dock_config', p.point_id);
    return { ...row, lat: hasLat ? lat : undefined, lng: hasLng ? lng : undefined };
  }));
  res.json(out);
}));

const BOARD_TRIP = `x.trip_id, x.trip_seq, x.status AS trip_status, x.planned_tons, to_char(x.planned_date, 'YYYY-MM-DD') AS planned_date, x.vehicle_snapshot AS vehicle,
  x.driver_snapshot AS driver, x.departed_at, x.arrived_at, x.arrival_source, t.order_no, t.shipper_role, ca.org_name AS carrier_name, cm.name_th AS commodity_name,
  s.org_name AS supplier_name, po.po_number`;
const BOARD_FROM = `procurement.transport_trip x JOIN procurement.transport_order t ON t.order_id = x.order_id
  JOIN procurement.sourcing_allocation a ON a.allocation_id = t.allocation_id
  JOIN procurement.sourcing_round r ON r.round_id = t.round_id
  LEFT JOIN identity.organization ca ON ca.org_id = t.carrier_org_id
  LEFT JOIN identity.organization s ON s.org_id = a.mill_org_id
  LEFT JOIN procurement.commodity cm ON cm.commodity_id = t.commodity_id
  LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id`;

router.get('/dock/board', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const pid = str(req.query.point_id);
  const date = str(req.query.date) || todayBkk();
  if (!UUID_RE.test(pid)) fail(404, 'point_not_found');
  if (!DATE_RE.test(date)) fail(400, 'invalid_date');
  const out = await db(req, async (c) => {
    const p = (await c.query(
      `SELECT point_id, name, address, province, lat, lng, receiving_days, to_char(open_time, 'HH24:MI') AS open_time, to_char(close_time, 'HH24:MI') AS close_time
         FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2`, [pid, me],
    )).rows[0];
    if (!p) fail(404, 'point_not_found');
    const cfg = await TT.dockConfig(c, pid);
    const from = `${date}T00:00:00+07:00`; const to = new Date(Date.parse(from) + 864e5).toISOString();
    const bookings = (await c.query(
      `SELECT b.booking_id, b.slot_start, b.slot_end, b.status, b.checked_in_at, b.completed_at, b.gate_note, b.cancel_reason, ${BOARD_TRIP},
              (SELECT max(recorded_at) FROM procurement.trip_position tp WHERE tp.trip_id = x.trip_id) AS last_position_at
         FROM procurement.dock_booking b JOIN ${BOARD_FROM} ON x.trip_id = b.trip_id
        WHERE b.point_id = $1 AND b.slot_start >= $2 AND b.slot_start < $3 AND b.status <> 'cancelled' ORDER BY b.slot_start, b.created_at`, [pid, from, to],
    )).rows;
    // รถที่กำลังมาจุดนี้ (วันวิ่งวันนี้ หรือกำลังขนส่ง/ถึงแล้ว) แต่ยังไม่มีคิว
    const unbooked = (await c.query(
      `SELECT ${BOARD_TRIP} FROM ${BOARD_FROM}
        WHERE r.receiving_point_id = $1 AND t.status = 'awarded' AND x.delivery_id IS NULL
          AND (x.planned_date = $2::date OR x.status IN ('in_transit', 'arrived')) AND x.status IN ('assigned', 'in_transit', 'arrived')
          AND NOT EXISTS (SELECT 1 FROM procurement.dock_booking b WHERE b.trip_id = x.trip_id AND b.status = ANY($3))
        ORDER BY x.status DESC, x.departed_at NULLS LAST LIMIT 100`, [pid, date, TT.ACTIVE_BOOKING],
    )).rows;
    const done = bookings.filter((b) => b.checked_in_at);
    const turn = bookings.filter((b) => b.completed_at && b.checked_in_at).map((b) => (new Date(b.completed_at) - new Date(b.checked_in_at)) / 60000);
    const stats = {
      booked: bookings.length, checked_in: done.length, completed: bookings.filter((b) => b.status === 'completed').length,
      no_show: bookings.filter((b) => b.status === 'no_show').length,
      on_time: done.filter((b) => new Date(b.checked_in_at) <= new Date(b.slot_end)).length,
      avg_turnaround_min: turn.length ? Math.round(turn.reduce((s, m) => s + m, 0) / turn.length) : null,
      tons: bookings.reduce((s, b) => s + Number(b.planned_tons), 0),
    };
    const slots = TT.slotsOf(p, cfg, date).map((s) => ({ ...s, capacity: cfg.trucks_per_slot, bookings: bookings.filter((b) => new Date(b.slot_start).toISOString() === s.start) }));
    // คิวที่ไม่ตรงช่วงปัจจุบัน (ตั้งค่าเปลี่ยนภายหลัง) ยังต้องแสดง
    const orphan = bookings.filter((b) => !slots.some((s) => s.start === new Date(b.slot_start).toISOString()));
    return { date, point: p, config: cfg, slots, orphan, unbooked, stats };
  });
  res.json(out);
}));

function gate(action) {
  return wrap(async (req, res) => {
    const me = req.subject.subjectId;
    const note = str(req.body && req.body.note) || null;
    if (note && note.length > 300) fail(400, 'invalid_note');
    const out = await db(req, async (c) => txn(c, async () => {
      const b = await lockBooking(c, req.params.id);
      if (b.point_org_id !== me) fail(404, 'booking_not_found');
      if (action === 'check-in') {
        if (b.status !== 'booked') fail(409, 'booking_status_conflict', { status: b.status });
        await c.query(`UPDATE procurement.dock_booking SET status = 'checked_in', checked_in_at = now(), gate_note = COALESCE($2, gate_note), updated_at = now() WHERE booking_id = $1`,
          [b.booking_id, note]);
        // รถเข้าประตูแล้ว = ถึงปลายทาง (ถ้าผู้ขนส่ง/คนขับยังไม่ได้กด)
        await c.query(
          `UPDATE procurement.transport_trip SET status = 'arrived', departed_at = COALESCE(departed_at, now()), arrived_at = now(), arrival_source = 'dock', updated_at = now()
            WHERE trip_id = $1 AND status IN ('assigned', 'in_transit')`, [b.trip_id],
        );
      } else if (action === 'complete') {
        if (b.status !== 'checked_in') fail(409, 'booking_status_conflict', { status: b.status });
        await c.query(`UPDATE procurement.dock_booking SET status = 'completed', completed_at = now(), gate_note = COALESCE($2, gate_note), updated_at = now() WHERE booking_id = $1`,
          [b.booking_id, note]);
      } else {
        if (b.status !== 'booked') fail(409, 'booking_status_conflict', { status: b.status });
        if (new Date(b.slot_end).getTime() > Date.now()) fail(409, 'slot_not_passed');
        await c.query(`UPDATE procurement.dock_booking SET status = 'no_show', gate_note = COALESCE($2, gate_note), updated_at = now() WHERE booking_id = $1`, [b.booking_id, note]);
      }
      await logAccess(c, 'write', 'procurement.dock_booking', b.booking_id);
      return (await c.query('SELECT booking_id, status, checked_in_at, completed_at FROM procurement.dock_booking WHERE booking_id = $1', [b.booking_id])).rows[0];
    }));
    res.json(out);
  });
}
router.post('/dock/bookings/:id/check-in', gate('check-in'));
router.post('/dock/bookings/:id/complete', gate('complete'));
router.post('/dock/bookings/:id/no-show', gate('no-show'));

// ================================================================ ลิงก์คนขับ (ไม่ต้องเข้าสู่ระบบ)
const driver = express.Router();
async function tokenTrip(c, req, { lock = false } = {}) {
  const token = req.get('x-trip-token') || '';
  if (!TT.isToken(token)) fail(401, 'invalid_trip_token');
  const id = (await c.query('SELECT trip_id FROM procurement.transport_trip WHERE driver_token_hash = $1', [TT.hashToken(token)])).rows[0];
  if (!id) fail(401, 'invalid_trip_token');
  const x = await TT.loadTrip(c, id.trip_id, { lock });
  // ลิงก์ใช้ได้ระหว่างงาน และดูได้ต่ออีก 12 ชั่วโมงหลังถึงปลายทาง
  const expired = x.status === 'cancelled' || x.status === 'planned' || x.order_status !== 'awarded'
    || (x.status === 'arrived' && x.arrived_at && Date.now() - new Date(x.arrived_at).getTime() > 12 * 3600e3);
  if (expired) fail(401, 'invalid_trip_token');
  return x;
}
const dwrap = (fn) => wrap(async (req, res) => { res.json(await withServiceRole(async (c) => fn(c, req))); });

driver.get('/trip', dwrap(async (c, req) => {
  const x = await tokenTrip(c, req);
  const s = await TT.summary(c, x);
  return {
    trip_seq: x.trip_seq, order_no: x.order_no, status: x.status, planned_tons: x.planned_tons, planned_date: x.planned_date,
    commodity_name: x.commodity_name, carrier_name: x.carrier_name, vehicle: x.vehicle_snapshot, driver: x.driver_snapshot && { name: x.driver_snapshot.name },
    origin: `${x.origin_address} จ.${x.origin_province}`, departed_at: x.departed_at, arrived_at: x.arrived_at,
    destination: s.destination, booking: s.booking && { slot_start: s.booking.slot_start, slot_end: s.booking.slot_end, status: s.booking.status },
    last: s.last, eta: s.eta, to_destination_km: s.to_destination_km, points: s.points, booking_required: !!(s.dock && s.dock.booking_required),
  };
}));
driver.post('/positions', dwrap(async (c, req) => {
  const b = req.body || {};
  return txn(c, async () => {
    const x = await tokenTrip(c, req, { lock: true });
    return TT.insertPositions(c, x, Array.isArray(b.positions) ? b.positions : b, { source: 'driver_link' });
  });
}));
driver.post('/depart', dwrap(async (c, req) => txn(c, async () => {
  const x = await tokenTrip(c, req, { lock: true });
  if (x.status !== 'assigned') fail(409, 'trip_status_conflict', { status: x.status });
  await TT.assertCanDepart(c, x);
  await c.query(`UPDATE procurement.transport_trip SET status = 'in_transit', departed_at = now(), updated_at = now() WHERE trip_id = $1`, [x.trip_id]);
  return { status: 'in_transit' };
})));
driver.post('/arrive', dwrap(async (c, req) => txn(c, async () => {
  const x = await tokenTrip(c, req, { lock: true });
  if (x.status !== 'in_transit') fail(409, 'trip_status_conflict', { status: x.status });
  await TT.markArrived(c, x.trip_id, new Date(), 'driver');
  return { status: 'arrived' };
})));

module.exports = router;
module.exports.driver = driver;
