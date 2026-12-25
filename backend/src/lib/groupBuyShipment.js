/**
 * แผนเที่ยวรถของงานขนส่งประมูลรวมออเดอร์ (backend/db/grant_group_buy_shipment.sql)
 *
 *   checkTrip(...)            ตรวจรถ/คนขับ/จุดส่งกับเงื่อนไขจุดรับของ → { errors, warnings } (ฟังก์ชันล้วน ทดสอบได้ไม่ต้องมีฐานข้อมูล)
 *   loadTripsByBooking(...)   เที่ยวรถ + จุดส่ง ของงานขนส่ง (ผู้ขนส่ง)
 *   loadShipmentsByNote(...)  การจัดส่งของใบส่งสินค้า (ผู้ขาย/ผู้ซื้อ — สถานะ เวลาถึงโดยประมาณ ทะเบียนรถ คนขับ)
 *   settleTrip(...)           ปิดเที่ยวเมื่อทุกจุดส่งจบ + ปิดงานขนส่งเมื่อส่งครบทุกใบ
 *
 * เวลาในประเทศไทย (UTC+7 ไม่มีเวลาออมแสง) ใช้เทียบวัน/เวลารับของของจุดรับของ
 */
const WHEEL_RANK = { motorcycle: 0.1, car: 0.4, suv: 0.6, pickup: 1, '6w': 2, '10w': 3, trailer: 4 };
const WHEEL_TH = { motorcycle: 'มอเตอร์ไซค์', car: 'รถเก๋ง', suv: 'รถ SUV/MPV', pickup: 'รถกระบะ', '6w': 'รถ 6 ล้อ', '10w': 'รถ 10 ล้อ', trailer: 'รถพ่วง/เทรลเลอร์' };
const DAY_TH = ['', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.', 'อา.'];
const ACTIVE_TRIP = ['planned', 'loading', 'in_transit'];
const TON_UNITS = new Set(['ตัน', 'ton', 'tons', 't']);

/** ขนาดรถที่ใช้เทียบ: wheel_class ที่ระบุ หรือเดาจาก vehicle_type เดิม (Pickup/Trailer) · ไม่ทราบ = null */
function effectiveClass(v) {
  if (!v) return null;
  if (v.wheel_class) return v.wheel_class;
  if (v.vehicle_type === 'Pickup') return 'pickup';
  if (v.vehicle_type === 'Trailer') return 'trailer';
  return null;
}

/** วันในสัปดาห์ ISO (จ.=1 … อา.=7) และ HH:MM ตามเวลาไทย */
function bangkokParts(d) {
  const t = new Date(new Date(d).getTime() + 7 * 3600e3);
  const dow = t.getUTCDay() === 0 ? 7 : t.getUTCDay();
  const hhmm = `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
  return { dow, hhmm, date: t.toISOString().slice(0, 10) };
}

/** คอลัมน์ date จาก pg เป็น Date เวลาเที่ยงคืนท้องถิ่น → YYYY-MM-DD */
function ymd(v) {
  if (v == null) return null;
  if (v instanceof Date) {
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  }
  return String(v).slice(0, 10);
}

const isTon = (unit) => TON_UNITS.has(String(unit || '').trim().toLowerCase());

/**
 * vehicle: แถว carrier_vehicle (+status) · driver: แถว carrier_driver · departure: Date
 * stops: [{ note: { delivery_note_no, buyer_name, quantity_unit, receiving_snapshot }, quantity, plannedArrival: Date }]
 * busy: { vehicle: bool, driver: bool } (มีเที่ยวอื่นที่ยังไม่จบในวันเดียวกัน)
 * ห้าม (errors): รถ/คนขับปิดใช้งาน · ใบขับขี่หมดอายุ · รถใหญ่เกินที่จุดรับของรับได้ · น้ำหนักรวมเกิน · บรรทุกเกิน · ถึงก่อนออก
 * เตือน (warnings): ไม่ทราบขนาดรถ/น้ำหนักรวม · นอกวัน-เวลารับของ · เกินปริมาณลงของต่อวัน · ประกันหมดอายุ · รถ/คนขับมีเที่ยวอื่น
 */
function checkTrip({ vehicle, driver, departure, stops, busy = {} }) {
  const errors = [];
  const warnings = [];
  const depDate = bangkokParts(departure).date;
  if (vehicle.status !== 'active') errors.push({ code: 'vehicle_inactive' });
  if (driver.status !== 'active') errors.push({ code: 'driver_inactive' });
  if (ymd(driver.license_expires_on) < depDate) {
    errors.push({ code: 'driver_license_expired', license_expires_on: ymd(driver.license_expires_on) });
  }
  if (vehicle.insurance_expires_on && ymd(vehicle.insurance_expires_on) < depDate) {
    warnings.push({ code: 'vehicle_insurance_expired', insurance_expires_on: ymd(vehicle.insurance_expires_on) });
  }
  if (busy.vehicle) warnings.push({ code: 'vehicle_has_other_trip' });
  if (busy.driver) warnings.push({ code: 'driver_has_other_trip' });

  const cls = effectiveClass(vehicle);
  const gvw = vehicle.gvw_tons == null ? null : Number(vehicle.gvw_tons);
  let tons = 0;
  let unknownClassWarned = false;
  let unknownGvwWarned = false;
  stops.forEach((s) => {
    const r = s.note.receiving_snapshot;
    const who = { delivery_note_no: s.note.delivery_note_no, buyer_name: s.note.buyer_name };
    if (isTon(s.note.quantity_unit)) tons += Number(s.quantity);
    if (s.plannedArrival.getTime() < departure.getTime()) errors.push({ code: 'arrival_before_departure', ...who });
    if (!r) return;
    if (r.max_vehicle && r.max_vehicle !== 'any') {
      if (!cls) {
        if (!unknownClassWarned) warnings.push({ code: 'vehicle_class_unknown', ...who });
        unknownClassWarned = true;
      } else if (WHEEL_RANK[cls] > WHEEL_RANK[r.max_vehicle]) {
        errors.push({ code: 'vehicle_exceeds_receiving_limit', ...who, max_vehicle: r.max_vehicle, vehicle_class: cls });
      }
    }
    if (r.max_gross_tons != null) {
      if (gvw == null) {
        if (!unknownGvwWarned) warnings.push({ code: 'vehicle_gvw_unknown', ...who });
        unknownGvwWarned = true;
      } else if (gvw > Number(r.max_gross_tons)) {
        errors.push({ code: 'vehicle_over_gross_limit', ...who, max_gross_tons: Number(r.max_gross_tons), gvw_tons: gvw });
      }
    }
    const at = bangkokParts(s.plannedArrival);
    const days = r.receiving_days || [];
    if ((days.length && !days.includes(at.dow)) || (r.open_time && at.hhmm < r.open_time) || (r.close_time && at.hhmm > r.close_time)) {
      warnings.push({
        code: 'outside_receiving_hours', ...who,
        window: `${days.map((d) => DAY_TH[d]).join(' ')} ${r.open_time || ''}–${r.close_time || ''}`.trim(),
      });
    }
    if (r.unload_tons_per_day != null && isTon(s.note.quantity_unit) && Number(s.quantity) > Number(r.unload_tons_per_day)) {
      warnings.push({ code: 'over_unload_capacity', ...who, unload_tons_per_day: Number(r.unload_tons_per_day) });
    }
  });
  if (vehicle.capacity_ton != null && tons > Number(vehicle.capacity_ton) + 1e-9) {
    errors.push({ code: 'over_vehicle_capacity', capacity_ton: Number(vehicle.capacity_ton), load_tons: Math.round(tons * 100) / 100 });
  }
  return { errors, warnings };
}

const vehicleSnapshot = (v) => ({
  license_plate: v.license_plate, plate_province: v.plate_province || null, vehicle_type: v.vehicle_type,
  wheel_class: effectiveClass(v), capacity_ton: v.capacity_ton == null ? null : Number(v.capacity_ton),
  gvw_tons: v.gvw_tons == null ? null : Number(v.gvw_tons),
});
const driverSnapshot = (d) => ({
  full_name: d.full_name, phone: d.phone, license_class: d.license_class || null,
});

const STOP_SELECT = `
  SELECT s.stop_id, s.trip_id, s.delivery_note_id, s.seq, s.quantity, s.planned_arrival_at, s.status, s.arrived_at,
         s.delivered_at, s.delivered_qty, s.received_by, s.note,
         dn.delivery_note_no, dn.quantity AS note_quantity, dn.quantity_unit, dn.delivery_address, dn.delivery_province,
         dn.contact_name, dn.contact_phone, dn.receiving_snapshot, o.org_name AS buyer_name
    FROM procurement.shipment_stop s
    JOIN procurement.group_buy_delivery_note dn ON dn.delivery_note_id = s.delivery_note_id
    JOIN identity.organization o ON o.org_id = dn.buyer_org_id`;

/** Map booking_id → [trip + stops] */
async function loadTripsByBooking(client, bookingIds) {
  const out = new Map();
  if (!bookingIds.length) return out;
  const trips = (await client.query(
    `SELECT t.trip_id, t.trip_no, t.booking_id, t.status, t.planned_departure_at, t.departed_at, t.completed_at,
            t.cancelled_at, t.cancel_reason, t.vehicle_snapshot, t.driver_snapshot, t.warnings, t.created_at
       FROM procurement.shipment_trip t WHERE t.booking_id = ANY($1::uuid[]) ORDER BY t.planned_departure_at, t.created_at`,
    [bookingIds],
  )).rows;
  const stops = trips.length ? (await client.query(
    `${STOP_SELECT} WHERE s.trip_id = ANY($1::uuid[]) ORDER BY s.seq`, [trips.map((t) => t.trip_id)],
  )).rows : [];
  trips.forEach((t) => {
    t.stops = stops.filter((s) => s.trip_id === t.trip_id);
    if (!out.has(t.booking_id)) out.set(t.booking_id, []);
    out.get(t.booking_id).push(t);
  });
  return out;
}

/** Map delivery_note_id → [{ stop + trip/vehicle/driver }] (ไม่รวมจุดส่งที่ยกเลิก) */
async function loadShipmentsByNote(client, noteIds) {
  const out = new Map();
  if (!noteIds.length) return out;
  const rows = (await client.query(
    `SELECT s.delivery_note_id, s.stop_id, s.quantity, s.planned_arrival_at, s.status AS stop_status, s.arrived_at,
            s.delivered_at, s.delivered_qty, s.received_by, s.note,
            t.trip_no, t.status AS trip_status, t.planned_departure_at, t.departed_at,
            t.vehicle_snapshot, t.driver_snapshot, c.org_name AS carrier_name
       FROM procurement.shipment_stop s
       JOIN procurement.shipment_trip t ON t.trip_id = s.trip_id
       JOIN identity.organization c ON c.org_id = t.carrier_org_id
      WHERE s.delivery_note_id = ANY($1::uuid[]) AND s.status <> 'cancelled'
      ORDER BY s.planned_arrival_at`, [noteIds],
  )).rows;
  rows.forEach((r) => {
    if (!out.has(r.delivery_note_id)) out.set(r.delivery_note_id, []);
    out.get(r.delivery_note_id).push(r);
  });
  return out;
}

/**
 * หลังเปลี่ยนสถานะจุดส่ง: ทุกจุดจบ (delivered/failed) → เที่ยว completed
 * งานขนส่ง in_transit และไม่มีเที่ยวค้าง และทุกใบส่งสินค้าในงานส่งมอบครบปริมาณแล้ว → งานขนส่ง delivered
 */
async function settleTrip(client, tripId) {
  const t = (await client.query(
    `SELECT t.trip_id, t.booking_id, t.status,
            bool_and(s.status IN ('delivered', 'failed')) AS all_done
       FROM procurement.shipment_trip t JOIN procurement.shipment_stop s ON s.trip_id = t.trip_id
      WHERE t.trip_id = $1 AND s.status <> 'cancelled' GROUP BY t.trip_id`, [tripId],
  )).rows[0];
  if (!t || t.status !== 'in_transit' || !t.all_done) return { tripCompleted: false, bookingDelivered: false };
  await client.query(
    `UPDATE procurement.shipment_trip SET status = 'completed', completed_at = now(), updated_at = now() WHERE trip_id = $1`, [tripId],
  );
  const open = (await client.query(
    `SELECT count(*)::int AS n FROM procurement.shipment_trip WHERE booking_id = $1 AND status = ANY($2)`, [t.booking_id, ACTIVE_TRIP],
  )).rows[0].n;
  const short = (await client.query(
    `SELECT count(*)::int AS n FROM procurement.group_buy_delivery_note dn
      WHERE dn.booking_id = $1 AND dn.status <> 'cancelled'
        AND COALESCE((SELECT SUM(COALESCE(s.delivered_qty, s.quantity)) FROM procurement.shipment_stop s
                       WHERE s.delivery_note_id = dn.delivery_note_id AND s.status = 'delivered'), 0) < dn.quantity`,
    [t.booking_id],
  )).rows[0].n;
  let bookingDelivered = false;
  if (!open && !short) {
    const r = await client.query(
      `UPDATE procurement.transport_booking SET status = 'delivered', updated_at = now()
        WHERE booking_id = $1 AND status = 'in_transit' RETURNING booking_id`, [t.booking_id],
    );
    bookingDelivered = r.rowCount > 0;
  }
  return { tripCompleted: true, bookingDelivered };
}

module.exports = {
  WHEEL_RANK, WHEEL_TH, ACTIVE_TRIP, effectiveClass, bangkokParts, checkTrip, vehicleSnapshot, driverSnapshot,
  loadTripsByBooking, loadShipmentsByNote, settleTrip, isTon, ymd,
};
