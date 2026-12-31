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

/** ธุรกรรมที่ฐานข้อมูลตัดทิ้งเพราะรอกันเอง (deadlock) ไม่มีผลใดค้าง ทำใหม่ได้ทันที · fn = ทั้งธุรกรรม */
async function again(fn) { for (let i = 0; ; i += 1) { try { return await fn(); } catch (e) { if (i >= 2 || !e || e.code !== '40P01') throw e; } } } // eslint-disable-line no-await-in-loop
/** เข้าคิวรถแล้วคนขับก่อนตรวจเวลาว่าง (กุญแจเดียวกับ logistics.lock_resource ใน grant_logistics_lock_lg11.sql) คนที่มาทีหลังจึงเห็นงานที่เพิ่งจอง */
async function lockKeys(c, vehicleId, driverId) {
  const q = (sql, id) => c.query(`SELECT pg_advisory_xact_lock(hashtextextended('booking:' || k.key, 0)) FROM (${sql}) k WHERE k.key IS NOT NULL`, [id]);
  if (vehicleId) await q('SELECT logistics.vehicle_key(license_plate, plate_province, carrier_vehicle_id) AS key FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', vehicleId);
  if (driverId) await q('SELECT logistics.driver_key(license_no, full_name, driver_id) AS key FROM logistics.carrier_driver WHERE driver_id = $1', driverId);
}

/** วันที่ + เวลาไทย → Date */
const bkk = (date, hhmm) => new Date(`${date}T${hhmm}:00+07:00`);
const ymd = (d) => new Date(new Date(d).getTime() + 7 * 3600e3).toISOString().slice(0, 10);

async function settings(c) {
  return (await c.query('SELECT load_minutes, unload_minutes, coop_default_hours, require_verified, require_doc_dates FROM logistics.transport_settings')).rows[0]
    || { load_minutes: 60, unload_minutes: 60, coop_default_hours: 4, require_verified: false, require_doc_dates: false };
}

/** สินค้าใส่รถคันนี้ไม่ได้เพราะอะไร (รอบ 1 สมาชิกรถขนส่ง) · เทียบเฉพาะค่าที่กรอกทั้งสองฝั่ง · รถระบุช่วงอุณหภูมิไว้ = ต้องทำได้ในช่วงที่งานต้องการ */
function unfit(j, v) {
  const has = (x) => x !== null && x !== undefined; const out = [];
  if (Number(v.capacity_ton) > 0 && Number(j.weight_tons) > Number(v.capacity_ton)) out.push({ code: 'over_capacity', capacity_ton: Number(v.capacity_ton), weight_tons: Number(j.weight_tons) });
  if (v.body_type === 'tractor') return out;   // หัวลาก: ปริมาตรและความเย็นอยู่ที่หาง/ตู้
  if (/_reefer$/.test(j.vehicle_class) && !v.is_refrigerated) out.push({ code: 'not_refrigerated' });
  if (Number(v.volume_cbm) > 0 && Number(j.volume_cbm) > Number(v.volume_cbm)) out.push({ code: 'over_volume', vehicle_cbm: Number(v.volume_cbm), volume_cbm: Number(j.volume_cbm) });
  if (has(j.temp_min_c) && has(j.temp_max_c) && has(v.temp_min_c) && has(v.temp_max_c) && (Number(v.temp_min_c) > Number(j.temp_max_c) || Number(v.temp_max_c) < Number(j.temp_min_c))) {
    out.push({ code: 'temp_not_supported', vehicle_min_c: Number(v.temp_min_c), vehicle_max_c: Number(v.temp_max_c), temp_min_c: Number(j.temp_min_c), temp_max_c: Number(j.temp_max_c) });
  }
  return out;
}
/** วันหมดอายุที่ยังไม่กรอก (ประกัน ภาษี) */
const missingDates = (v) => ['insurance_expires_on', 'registration_expires_on'].filter((k) => !v[k]);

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
async function conflicts(c, { me, vehicleId = null, driverId = null, start, end, kind = null, id = null, trip = null }) {
  const rows = (await c.query(
    `WITH k AS (
       SELECT 'vehicle' AS type, logistics.vehicle_key(license_plate, plate_province, carrier_vehicle_id) AS key FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1
       UNION ALL SELECT 'driver', logistics.driver_key(license_no, full_name, driver_id) FROM logistics.carrier_driver WHERE driver_id = $2)
     SELECT k.type, b.org_id, b.source_kind, b.source_id, b.label, lower(b.period) AS start_at, upper(b.period) AS end_at
       FROM k JOIN logistics.resource_booking b ON b.resource_key = k.key AND b.status <> 'cancelled' AND b.period && tstzrange($3::timestamptz, $4::timestamptz)
      WHERE NOT ($5::text IS NOT NULL AND b.source_kind = $5 AND b.source_id = $6::uuid) AND ($7::text IS NULL OR b.trip_key <> $7) ORDER BY lower(b.period) LIMIT 20`,
    [vehicleId, driverId, start.toISOString(), end.toISOString(), kind, id, trip],
  )).rows;
  return rows.map((r) => ({
    resource: r.type, start_at: r.start_at, end_at: r.end_at, own: r.org_id === me,
    ...(r.org_id === me ? { source_kind: r.source_kind, source_id: r.source_id, label: r.label } : {}),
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
    if (vehicle.permit_expires_on && day(vehicle.permit_expires_on) < last) soft.push({ code: 'vehicle_permit_expired', permit_expires_on: day(vehicle.permit_expires_on) });
    if (cfg.require_doc_dates && missingDates(vehicle).length) errors.push({ code: 'vehicle_dates_missing', missing: missingDates(vehicle) });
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
async function assertAssignable(c, { me, vehicle, driver, plan, kind, id, trip = null }) {
  const cfg = await settings(c);
  const r = readiness({ vehicle, driver, end: plan.end, cfg });
  if (r.errors.length) throw httpErr(409, r.errors[0].code, { ...r.errors[0], errors: r.errors });
  await lockKeys(c, vehicle.carrier_vehicle_id, driver && driver.driver_id);
  const find = () => conflicts(c, { me, vehicleId: vehicle.carrier_vehicle_id, driverId: driver && driver.driver_id, start: plan.start, end: plan.end, kind, id, trip });
  let list = await find();
  // การจองรอบเส้นทางประจำที่ถึงเวลาคืนรถแล้ว (ช่วง 3) — คืนก่อนตัดสิน
  if (list.length && (await c.query('SELECT logistics.release_due_reservations() AS k')).rows[0].k > 0) list = await find();
  if (list.length) throw httpErr(409, 'time_conflict', { conflicts: list, plan_start_at: plan.start, plan_end_at: plan.end });
  return r.warnings;
}

/**
 * ใช้รถที่จองไว้ในรอบเส้นทางประจำ (ช่วง 3) กับงานจริง — body.use_reservation_id · เรียกก่อน assertAssignable ในธุรกรรมเดียวกัน
 * ตรวจ: เป็นการจองของตน รถคันเดียวกัน ต้นทาง/ปลายทางอยู่ในเส้นทาง น้ำหนักรวมของรอบไม่เกินที่เส้นทางรับได้
 */
async function useReservation(c, { me, body, vehicleId, kind, id, actor }) {
  const rid = body && body.use_reservation_id;
  if (!rid) return null;
  if (!/^[0-9a-f-]{36}$/i.test(String(rid))) throw httpErr(404, 'reservation_not_found');
  const at = (await c.query('SELECT round_id FROM logistics.route_reservation WHERE reservation_id = $1 AND org_id = $2', [rid, me])).rows[0];
  if (!at) throw httpErr(404, 'reservation_not_found');
  const o = (await c.query(
    `SELECT o.round_id, r.route_id, r.route_no, r.max_tons, r.origin_province, r.dest_province, r.service_provinces, ARRAY(SELECT x->>'province' FROM jsonb_array_elements(r.stops) x) AS stop_provinces
       FROM logistics.route_round o JOIN logistics.transport_route r ON r.route_id = o.route_id WHERE o.round_id = $1 FOR UPDATE OF o`, [at.round_id],
  )).rows[0];
  const v = (await c.query('SELECT * FROM logistics.route_reservation WHERE reservation_id = $1 FOR UPDATE', [rid])).rows[0];
  if (v.status === 'used' && v.work_kind === kind && v.work_id === id) return v;
  if (!['reserved', 'confirmed'].includes(v.status)) throw httpErr(409, 'reservation_not_active', { status: v.status });
  if (v.carrier_vehicle_id !== vehicleId) throw httpErr(409, 'reservation_vehicle_mismatch');
  const w = (await c.query('SELECT origin_province, dest_province, tons FROM logistics.v_transport_work WHERE source_kind = $1 AND source_id = $2', [kind, id])).rows[0] || {};
  const dests = [o.dest_province, ...o.stop_provinces, ...o.service_provinces];
  if (w.origin_province !== o.origin_province || !dests.includes(w.dest_province)) throw httpErr(409, 'reservation_route_mismatch', { route_no: o.route_no });
  if (o.max_tons !== null) {
    const used = Number((await c.query(
      `SELECT COALESCE(sum(x.work_tons), 0) AS t FROM logistics.route_reservation x JOIN logistics.v_transport_work j ON j.source_kind = x.work_kind AND j.source_id = x.work_id AND j.std_status <> 'cancelled'
        WHERE x.round_id = $1 AND x.status = 'used'`, [o.round_id],
    )).rows[0].t);
    if (used + Number(w.tons || 0) > Number(o.max_tons) + 1e-9) throw httpErr(409, 'route_over_capacity', { max_tons: Number(o.max_tons), used_tons: used, tons: Number(w.tons || 0) });
  }
  await c.query(`UPDATE logistics.route_reservation SET status = 'used', work_kind = $2, work_id = $3, work_tons = $4, updated_at = now() WHERE reservation_id = $1`, [rid, kind, id, w.tons]);
  await c.query(`INSERT INTO logistics.transport_route_log (route_id, route_truck_id, round_id, action, detail, actor) VALUES ($1, $2, $3, 'reservation_used', $4, $5)`,
    [o.route_id, v.route_truck_id, o.round_id, JSON.stringify({ kind, id }), actor]);
  return v;
}

module.exports = { lockKeys, unfit, missingDates, again, useReservation, httpErr, isConflict, conflictBody, bkk, ymd, settings, readPlan, conflicts, readiness, assertAssignable };
