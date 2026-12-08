/**
 * ระบบขนส่งกลาง L2 (db/grant_logistics_l2.sql) — ตำแหน่งรถรายเที่ยว · ถึงปลายทางอัตโนมัติ · ETA · คิวลงสินค้า
 * ฟังก์ชันที่รับ client ต้องถูกเรียกหลังจากผู้เรียกตรวจสิทธิ์ต่อเที่ยวแล้ว (route layer คือขอบเขตความปลอดภัย)
 */
const crypto = require('crypto');
const T = require('./logisticsTracking');

const TOKEN_RE = /^dt_[0-9a-f]{64}$/;
const newToken = () => `dt_${crypto.randomBytes(32).toString('hex')}`;
const hashToken = (k) => crypto.createHash('sha256').update(k).digest('hex');
const isToken = (k) => typeof k === 'string' && TOKEN_RE.test(k);

const DOCK_DEFAULT = { slot_minutes: 60, trucks_per_slot: 2, lead_hours: 2, booking_required: false, geofence_m: 500 };
const ROAD_FACTOR = 1.3;     // ระยะถนนโดยประมาณ = ระยะเส้นตรง × 1.3
const AVG_KMH = 50;          // ความเร็วเฉลี่ยรถบรรทุกสำหรับ ETA
const NO_SIGNAL_MIN = 45;    // กำลังขนส่งแต่ไม่มีตำแหน่งใหม่เกินนี้ = สัญญาณหาย
const MAX_BACK_MS = 24 * 3600e3;
const ACTIVE_BOOKING = ['booked', 'checked_in', 'completed'];

const httpErr = (status, error, extra = {}) => Object.assign(new Error(error), { status, body: { error, ...extra } });

/** เที่ยว + คำสั่งขนส่ง + คู่สัญญาของใบสั่งซื้อ + จุดรับปลายทาง (ใช้ตรวจสิทธิ์และคำนวณ) */
const TRIP_SQL = `
  SELECT x.*, t.order_no, t.status AS order_status, t.carrier_org_id, t.shipper_org_id, t.shipper_role, t.allocation_id,
         t.origin_address, t.origin_province, t.destination_address, t.destination_province, t.pickup_from, t.pickup_to,
         to_char(t.pickup_to, 'YYYY-MM-DD') AS pickup_to_text, t.truck_capacity_tons,
         r.exporter_org_id AS buyer_org_id, a.mill_org_id AS supplier_org_id, r.receiving_point_id AS point_id,
         p.name AS point_name, p.address AS point_address, p.province AS point_province, p.lat AS point_lat, p.lng AS point_lng,
         p.org_id AS point_org_id, p.receiving_days, to_char(p.open_time, 'HH24:MI') AS open_time, to_char(p.close_time, 'HH24:MI') AS close_time,
         p.contact_name AS point_contact, p.contact_phone AS point_phone,
         ca.org_name AS carrier_name, cm.name_th AS commodity_name
    FROM procurement.transport_trip x
    JOIN procurement.transport_order t ON t.order_id = x.order_id
    JOIN procurement.sourcing_allocation a ON a.allocation_id = t.allocation_id
    JOIN procurement.sourcing_round r ON r.round_id = t.round_id
    LEFT JOIN procurement.receiving_point p ON p.point_id = r.receiving_point_id
    LEFT JOIN identity.organization ca ON ca.org_id = t.carrier_org_id
    LEFT JOIN procurement.commodity cm ON cm.commodity_id = t.commodity_id`;

async function loadTrip(c, tripId, { lock = false } = {}) {
  return (await c.query(`${TRIP_SQL} WHERE x.trip_id = $1${lock ? ' FOR UPDATE OF x' : ''}`, [tripId])).rows[0] || null;
}
/** บทบาทขององค์กรต่อเที่ยว: carrier · shipper · buyer · supplier · dock (เจ้าของจุดรับ) */
function rolesOf(x, me) {
  return {
    carrier: x.carrier_org_id === me && x.order_status === 'awarded',
    shipper: x.shipper_org_id === me,
    buyer: x.buyer_org_id === me,
    supplier: x.supplier_org_id === me,
    dock: !!x.point_org_id && x.point_org_id === me,
  };
}

async function dockConfig(c, pointId, { lock = false } = {}) {
  if (!pointId) return null;
  if (lock) {
    await c.query('INSERT INTO procurement.dock_config (point_id) VALUES ($1) ON CONFLICT (point_id) DO NOTHING', [pointId]);
    return (await c.query('SELECT * FROM procurement.dock_config WHERE point_id = $1 FOR UPDATE', [pointId])).rows[0];
  }
  const row = (await c.query('SELECT * FROM procurement.dock_config WHERE point_id = $1', [pointId])).rows[0];
  return row || { point_id: pointId, ...DOCK_DEFAULT };
}

async function activeBooking(c, tripId) {
  return (await c.query(
    `SELECT booking_id, point_id, slot_start, slot_end, status, checked_in_at, completed_at, gate_note, booked_by_org
       FROM procurement.dock_booking WHERE trip_id = $1 AND status = ANY($2) LIMIT 1`, [tripId, ACTIVE_BOOKING],
  )).rows[0] || null;
}

/** ออกเดินทางได้หรือไม่ (จุดรับที่บังคับจองคิว ต้องมีคิวก่อน) */
async function assertCanDepart(c, x) {
  if (!x.point_id) return;
  const cfg = await dockConfig(c, x.point_id);
  if (cfg.booking_required && !(await activeBooking(c, x.trip_id))) throw httpErr(409, 'dock_booking_required');
}

async function markArrived(c, tripId, at, source) {
  await c.query(
    `UPDATE procurement.transport_trip SET status = 'arrived', arrived_at = $2, arrival_source = $3, updated_at = now()
      WHERE trip_id = $1 AND status = 'in_transit'`, [tripId, at, source],
  );
}

/**
 * บันทึกตำแหน่ง (ตรวจแล้วด้วย T.cleanPosition) — รับได้เมื่อเที่ยวกำหนดรถแล้วหรือกำลังขนส่ง
 * กำลังขนส่ง + มีพิกัดปลายทาง: จุดแรกที่เข้าในรัศมี geofence = ถึงปลายทางอัตโนมัติ
 */
async function insertPositions(c, x, raw, { source, deviceId = null }) {
  if (!['assigned', 'in_transit'].includes(x.status)) throw httpErr(409, 'trip_not_active', { status: x.status });
  const list = Array.isArray(raw) ? raw : [raw];
  if (!list.length || list.length > 200) throw httpErr(400, 'invalid_positions_count', { max: 200 });
  const now = Date.now();
  const clean = [];
  let skipped = 0;
  for (const p of list) {
    let v;
    try { v = T.cleanPosition(p, now); } catch (e) { throw httpErr(400, e.code || 'invalid_position'); }
    if (v.at.getTime() < now - MAX_BACK_MS) skipped += 1; else clean.push(v);
  }
  clean.sort((a, b) => a.at - b.at);
  let inserted = 0;
  for (const p of clean) {
    // eslint-disable-next-line no-await-in-loop
    const r = await c.query(
      `INSERT INTO procurement.trip_position (trip_id, recorded_at, lat, lng, accuracy_m, speed_kmh, source, device_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
      [x.trip_id, p.at, p.lat, p.lng, p.accuracy_m, p.speed_kmh, source, deviceId],
    );
    inserted += r.rowCount;
  }
  let arrived = false;
  if (x.status === 'in_transit' && x.point_lat != null && x.point_lng != null) {
    const cfg = await dockConfig(c, x.point_id);
    const dest = { lat: Number(x.point_lat), lng: Number(x.point_lng) };
    const departed = x.departed_at ? new Date(x.departed_at).getTime() : 0;
    const hit = clean.find((p) => p.at.getTime() >= departed && T.haversineKm(p, dest) * 1000 <= cfg.geofence_m
      && (p.accuracy_m == null || p.accuracy_m <= Math.max(cfg.geofence_m, 1000)));
    if (hit) { await markArrived(c, x.trip_id, hit.at, 'geofence'); arrived = true; }
  }
  return { inserted, skipped, arrived };
}

/** สรุปการติดตาม: เส้นทาง · ตำแหน่งล่าสุด · ระยะถึงปลายทาง · ETA · ข้อเตือน */
async function summary(c, x) {
  const rows = (await c.query(
    `SELECT recorded_at, lat::float8 AS lat, lng::float8 AS lng, accuracy_m::float8 AS accuracy_m, speed_kmh::float8 AS speed_kmh, source
       FROM procurement.trip_position WHERE trip_id = $1 ORDER BY recorded_at`, [x.trip_id],
  )).rows;
  let km = 0;
  for (let i = 1; i < rows.length; i += 1) km += T.haversineKm(rows[i - 1], rows[i]);
  const last = rows.length ? rows[rows.length - 1] : null;
  const dest = x.point_lat != null && x.point_lng != null ? { lat: Number(x.point_lat), lng: Number(x.point_lng) } : null;
  const booking = await activeBooking(c, x.trip_id);
  const cfg = x.point_id ? await dockConfig(c, x.point_id) : null;
  const now = Date.now();
  let toDestKm = null; let eta = null;
  if (dest && last) toDestKm = Math.round(T.haversineKm(last, dest) * ROAD_FACTOR * 10) / 10;
  if (x.status === 'in_transit' && toDestKm != null) {
    const base = Math.max(now, new Date(last.recorded_at).getTime());
    eta = new Date(base + (toDestKm / AVG_KMH) * 3600e3).toISOString();
  }
  const flags = [];
  if (x.status === 'in_transit') {
    const ref = last ? new Date(last.recorded_at).getTime() : (x.departed_at ? new Date(x.departed_at).getTime() : now);
    const mins = Math.floor((now - ref) / 60000);
    if (mins >= NO_SIGNAL_MIN) flags.push({ code: 'no_signal', minutes: mins });
  }
  if (booking && booking.status === 'booked' && !['arrived'].includes(x.status)) {
    const end = new Date(booking.slot_end).getTime();
    if (now > end) flags.push({ code: 'late_for_slot', slot_end: booking.slot_end });
    else if (eta && new Date(eta).getTime() > end) flags.push({ code: 'eta_after_slot', eta, slot_end: booking.slot_end });
  }
  if (cfg && cfg.booking_required && !booking && ['planned', 'assigned', 'in_transit'].includes(x.status)) flags.push({ code: 'booking_required' });
  if (!dest) flags.push({ code: 'no_destination_coords' });
  return {
    track: T.downsample(rows, 400), points: rows.length, distance_km: Math.round(km * 10) / 10, last,
    destination: { point_id: x.point_id, name: x.point_name, address: x.point_address || x.destination_address, province: x.point_province || x.destination_province,
      lat: dest && dest.lat, lng: dest && dest.lng, contact: x.point_contact, phone: x.point_phone },
    to_destination_km: toDestKm, eta, flags, booking, dock: cfg && { slot_minutes: cfg.slot_minutes, trucks_per_slot: cfg.trucks_per_slot, lead_hours: cfg.lead_hours,
      booking_required: cfg.booking_required, geofence_m: cfg.geofence_m },
  };
}

/** ช่วงเวลาคิวของวันหนึ่ง (เวลาไทย) ตามวัน/เวลารับของของจุดรับ */
function slotsOf(point, cfg, date) {
  const noon = new Date(`${date}T12:00:00+07:00`); // เที่ยงวันไทยอยู่ในวันเดียวกันทั้งเวลาไทยและ UTC
  const dow = ((noon.getUTCDay() + 6) % 7) + 1;     // ISO: 1 = จันทร์ … 7 = อาทิตย์
  const days = (point.receiving_days || []).map(Number);
  if (!days.includes(dow)) return [];
  const [oh, om] = String(point.open_time).split(':').map(Number);
  const [chh, cmm] = String(point.close_time).split(':').map(Number);
  const out = [];
  for (let m = oh * 60 + om; m + cfg.slot_minutes <= chh * 60 + cmm; m += cfg.slot_minutes) {
    const hh = String(Math.floor(m / 60)).padStart(2, '0'); const mm = String(m % 60).padStart(2, '0');
    const start = new Date(`${date}T${hh}:${mm}:00+07:00`);
    out.push({ start: start.toISOString(), end: new Date(start.getTime() + cfg.slot_minutes * 60000).toISOString(), label: `${hh}:${mm}` });
  }
  return out;
}

async function slotUsage(c, pointId, fromIso, toIso) {
  const rows = (await c.query(
    `SELECT slot_start, count(*)::int AS n FROM procurement.dock_booking
      WHERE point_id = $1 AND status = ANY($4) AND slot_start >= $2 AND slot_start < $3 GROUP BY slot_start`, [pointId, fromIso, toIso, ACTIVE_BOOKING],
  )).rows;
  return new Map(rows.map((r) => [new Date(r.slot_start).toISOString(), r.n]));
}

module.exports = {
  newToken, hashToken, isToken, loadTrip, rolesOf, dockConfig, activeBooking, assertCanDepart, markArrived, insertPositions, summary,
  slotsOf, slotUsage, httpErr, DOCK_DEFAULT, ACTIVE_BOOKING,
};
