/**
 * ระบบขนส่งรวม ช่วง 1 (db/grant_logistics_core_lg1.sql) — ปฏิทินจองรถ/คนขับกลาง ใช้ร่วมกันทุกระบบงานขนส่ง
 *
 * การจอง/คืนเวลาทำโดย trigger ของตารางงาน และฐานข้อมูลปฏิเสธช่วงเวลาที่ทับกันเอง (constraint resource_booking_no_overlap)
 * ไฟล์นี้: อ่านช่วงเวลาตามแผน · ตรวจล่วงหน้าเพื่อบอกว่าติดงานไหน · ตรวจความพร้อมของรถ/คนขับ · แปลง error ของฐานข้อมูล
 * งานของบริษัทอื่น (รถ/คนขับที่ขึ้นทะเบียนไว้หลายบริษัท) บอกเฉพาะช่วงเวลาที่ไม่ว่าง ไม่บอกรายละเอียดงาน
 */
const httpErr = (status, error, extra = {}) => Object.assign(new Error(error), { status, body: { error, ...extra } });
const DAY = 864e5;
const isConflict = (err) => Boolean(err && err.code === '23P01' && err.constraint === 'resource_booking_no_overlap');
/** error ของฐานข้อมูล (จองพร้อมกันพอดี) → 409 แบบเดียวกับการตรวจล่วงหน้า */
const conflictBody = (err) => ({ error: 'time_conflict', detail: err.message, conflicts: [] });

/** วันที่ + เวลาไทย → Date */
const bkk = (date, hhmm) => new Date(`${date}T${hhmm}:00+07:00`);
const ymd = (d) => new Date(new Date(d).getTime() + 7 * 3600e3).toISOString().slice(0, 10);

async function settings(c) {
  return (await c.query('SELECT load_minutes, unload_minutes, coop_default_hours, require_verified FROM logistics.transport_settings')).rows[0]
    || { load_minutes: 60, unload_minutes: 60, coop_default_hours: 4, require_verified: false };
}

/** plan_start_at / plan_end_at จากผู้ขนส่ง — ไม่ส่งมา = ใช้ค่าประมาณของงานนั้น */
function readPlan(body, estimate) {
  const b = body || {};
  const has = (v) => v !== undefined && v !== null && v !== '';
  if (!has(b.plan_start_at) && !has(b.plan_end_at)) {
    if (!estimate) throw httpErr(400, 'plan_time_required');
    return { ...estimate, estimated: true };
  }
  const start = new Date(b.plan_start_at);
  const end = new Date(b.plan_end_at);
  if (!has(b.plan_start_at) || !has(b.plan_end_at) || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw httpErr(400, 'plan_time_required');
  if (end <= start) throw httpErr(400, 'plan_end_before_start');
  if (end - start > 14 * DAY) throw httpErr(400, 'plan_too_long');
  if (start.getTime() < Date.now() - 7 * DAY || start.getTime() > Date.now() + 180 * DAY) throw httpErr(400, 'plan_out_of_range');
  return { start, end, estimated: false };
}

/** งานที่ทับช่วงเวลานี้ของรถ/คนขับ (ยกเว้นงานของตัวเอง) */
async function conflicts(c, { me, vehicleId = null, driverId = null, start, end, kind = null, id = null }) {
  const rows = (await c.query(
    `WITH k AS (
       SELECT 'vehicle' AS type, logistics.vehicle_key(license_plate, plate_province, carrier_vehicle_id) AS key FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1
       UNION ALL SELECT 'driver', logistics.driver_key(license_no, full_name, driver_id) FROM logistics.carrier_driver WHERE driver_id = $2)
     SELECT k.type, b.org_id, b.source_kind, b.label, lower(b.period) AS start_at, upper(b.period) AS end_at
       FROM k JOIN logistics.resource_booking b ON b.resource_key = k.key AND b.status <> 'cancelled' AND b.period && tstzrange($3::timestamptz, $4::timestamptz)
      WHERE NOT ($5::text IS NOT NULL AND b.source_kind = $5 AND b.source_id = $6::uuid) ORDER BY lower(b.period) LIMIT 20`,
    [vehicleId, driverId, start.toISOString(), end.toISOString(), kind, id],
  )).rows;
  return rows.map((r) => ({
    resource: r.type, start_at: r.start_at, end_at: r.end_at, own: r.org_id === me,
    ...(r.org_id === me ? { source_kind: r.source_kind, label: r.label } : {}),
  }));
}

/** ความพร้อมของรถ/คนขับ ณ ช่วงเวลางาน: ระงับ = ห้ามเสมอ · ยังไม่ผ่านตรวจ/เอกสารหมดอายุ = เตือน (หรือห้าม ถ้าทีมงานเปิดบังคับ) */
function readiness({ vehicle, driver, end, cfg }) {
  const last = ymd(end);
  const day = (v) => (v ? (typeof v === 'string' ? v.slice(0, 10) : new Date(v.getTime() - v.getTimezoneOffset() * 60e3).toISOString().slice(0, 10)) : null);
  const errors = [];
  const soft = [];
  if (vehicle) {
    if (vehicle.review_status === 'suspended') errors.push({ code: 'vehicle_suspended', note: vehicle.review_note || null });
    else if (vehicle.review_status !== 'verified') soft.push({ code: 'vehicle_not_verified' });
    if (vehicle.insurance_expires_on && day(vehicle.insurance_expires_on) < last) soft.push({ code: 'vehicle_insurance_expired', insurance_expires_on: day(vehicle.insurance_expires_on) });
    if (vehicle.registration_expires_on && day(vehicle.registration_expires_on) < last) soft.push({ code: 'vehicle_registration_expired', registration_expires_on: day(vehicle.registration_expires_on) });
  }
  if (driver) {
    if (driver.review_status === 'suspended') errors.push({ code: 'driver_suspended', note: driver.review_note || null });
    else if (driver.review_status !== 'verified') soft.push({ code: 'driver_not_verified' });
    if (driver.license_expires_on && day(driver.license_expires_on) < last) errors.push({ code: 'driver_license_expired', license_expires_on: day(driver.license_expires_on) });
  }
  // ยังไม่บังคับตรวจ: ไม่เตือนเรื่อง "ยังไม่ผ่านตรวจ" ทุกงาน (รถเดิมทุกคันยังไม่เคยตรวจ) เตือนเฉพาะเอกสารหมดอายุ
  return cfg.require_verified ? { errors: [...errors, ...soft], warnings: [] } : { errors, warnings: soft.filter((w) => !/_not_verified$/.test(w.code)) };
}

/** ตรวจครบก่อนจัดรถ — โยน 409 เมื่อห้าม · คืนคำเตือน */
async function assertAssignable(c, { me, vehicle, driver, plan, kind, id }) {
  const cfg = await settings(c);
  const r = readiness({ vehicle, driver, end: plan.end, cfg });
  if (r.errors.length) throw httpErr(409, r.errors[0].code, { ...r.errors[0], errors: r.errors });
  const list = await conflicts(c, { me, vehicleId: vehicle.carrier_vehicle_id, driverId: driver.driver_id, start: plan.start, end: plan.end, kind, id });
  if (list.length) throw httpErr(409, 'time_conflict', { conflicts: list, plan_start_at: plan.start, plan_end_at: plan.end });
  return r.warnings;
}

module.exports = { httpErr, isConflict, conflictBody, bkk, ymd, settings, readPlan, conflicts, readiness, assertAssignable };
