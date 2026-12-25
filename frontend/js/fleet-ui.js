/**
 * ระบบขนส่งรวม ช่วง 1 — ข้อความและเวลาที่ใช้ร่วมกันของปฏิทินจองรถ/คนขับ (backend/src/lib/fleetBooking.js)
 *   AgroLinkFleet.errorText(body)   ข้อความเมื่อจัดรถไม่ได้ (เวลาชน/รถถูกระงับ/เอกสาร) · null = ไม่ใช่ error ของปฏิทินจอง
 *   AgroLinkFleet.withReservation(send)   send(extra) จัดรถให้งาน — ถ้าชนเฉพาะรอบเส้นทางประจำที่ตนจองไว้ (ช่วง 3) ถามแล้วใช้รถที่จองไว้กับงานนี้
 *   AgroLinkFleet.toInput(date) / fromInput(value)   เวลาไทยของช่อง datetime-local ↔ ISO (ไม่ขึ้นกับเขตเวลาของเครื่อง)
 */
window.AgroLinkFleet = (() => {
  const toInput = (d) => (d ? new Date(new Date(d).getTime() + 7 * 3600e3).toISOString().slice(0, 16) : "");
  const fromInput = (v) => (v ? `${v}:00+07:00` : null);
  const dt = (d) => new Date(d).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const tm = (d) => new Date(d).toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" });
  const range = (a, b) => (toInput(a).slice(0, 10) === toInput(b).slice(0, 10) ? `${dt(a)}–${tm(b)}` : `${dt(a)} – ${dt(b)}`);
  const RES = { vehicle: "รถ", driver: "คนขับ", trailer: "หาง", container: "ตู้" };
  const conflictLine = (c) => `${RES[c.resource] || "รถ"}ไม่ว่าง ${range(c.start_at, c.end_at)}${c.own ? ` (${c.label})` : " (งานของผู้ขนส่งรายอื่นที่ใช้รถ/คนขับคนเดียวกัน)"}`;
  const MSG = {
    vehicle_suspended: () => "รถคันนี้ถูกทีมงานระงับ — ติดต่อ AgroLink", driver_suspended: () => "คนขับคนนี้ถูกทีมงานระงับ — ติดต่อ AgroLink",
    vehicle_not_verified: () => "รถคันนี้ยังไม่ผ่านการตรวจเอกสาร — ส่งตรวจที่หน้าปฏิทินรถ", driver_not_verified: () => "คนขับคนนี้ยังไม่ผ่านการตรวจเอกสาร — ส่งตรวจที่หน้าปฏิทินรถ",
    vehicle_insurance_expired: (e) => `ประกันภัยรถหมดอายุ ${e.insurance_expires_on || ""}`, vehicle_registration_expired: (e) => `ภาษี/ทะเบียนรถหมดอายุ ${e.registration_expires_on || ""}`,
    vehicle_permit_expired: (e) => `ใบอนุญาตขนส่งหมดอายุ ${e.permit_expires_on || ""}`, vehicle_dates_missing: (e) => `รถคันนี้ยังไม่กรอก${(e.missing || []).map((k) => ({ insurance_expires_on: "วันหมดประกัน", registration_expires_on: "วันหมดภาษี/ทะเบียน" }[k] || k)).join(" และ ")} — แก้ที่ทะเบียนรถ`,
    over_capacity: (e) => `สินค้าหนัก ${e.weight_tons} ตัน เกินความจุรถ ${e.capacity_ton} ตัน`, not_refrigerated: () => "งานนี้ต้องใช้รถตู้เย็น แต่รถที่เลือกไม่ใช่รถตู้เย็น",
    over_volume: (e) => `สินค้า ${e.volume_cbm} ลบ.ม. เกินพื้นที่รถ ${e.vehicle_cbm} ลบ.ม.`, temp_not_supported: (e) => `งานนี้ต้องรักษา ${e.temp_min_c} ถึง ${e.temp_max_c}°C แต่รถทำได้ ${e.vehicle_min_c} ถึง ${e.vehicle_max_c}°C`,
    plan_time_required: () => "กรอกเวลาเริ่มและเวลาจบของงาน", plan_end_before_start: () => "เวลาจบต้องหลังเวลาเริ่ม", plan_too_long: () => "ช่วงเวลาหนึ่งงานต้องไม่เกิน 14 วัน",
    reservation_route_mismatch: (b) => `ต้นทางหรือปลายทางของงานไม่อยู่ในเส้นทาง ${b.route_no || ""} ที่จองรถไว้`, reservation_vehicle_mismatch: () => "งานนี้ไม่ได้ใช้รถคันที่จองไว้", reservation_not_active: () => "การจองรอบนี้จบหรือยกเลิกแล้ว — โหลดหน้าใหม่",
    route_over_capacity: (b) => `น้ำหนักรวมเกินที่รอบนี้รับได้ (${b.max_tons} ตัน)`,
    plan_out_of_range: () => "วันที่ไกลเกินไป (ย้อนหลังได้ 7 วัน ล่วงหน้าได้ 180 วัน)", plan_date_mismatch: () => "เวลาเริ่มต้องอยู่ในวันที่วิ่ง",
  };
  function warningText(w) { return MSG[w.code] ? MSG[w.code](w) : null; }
  function errorText(body) {
    const b = body || {};
    if (b.error === "time_conflict") return (b.conflicts || []).length ? `จัดไม่ได้ — ${b.conflicts.slice(0, 3).map(conflictLine).join(" · ")}` : (b.detail || "รถหรือคนขับติดงานอื่นในช่วงเวลานี้");
    if ((b.errors || []).length && MSG[b.errors[0].code]) return b.errors.map((e) => warningText(e) || e.code).join(" · ");
    return MSG[b.error] ? MSG[b.error](b) : null;
  }
  async function withReservation(send) {
    try { return await send({}); } catch (e) {
      const c = (e && e.body && e.body.error === "time_conflict" && e.body.conflicts) || []; const id = c.length && c[0].own && c[0].source_kind === "route_reservation" ? c[0].source_id : null;
      if (!id || c.some((x) => x.source_id !== id) || !window.confirm(`รถคันนี้จองไว้ให้เส้นทางประจำ ${c[0].label} ${range(c[0].start_at, c[0].end_at)} — ใช้รถที่จองไว้กับงานนี้?`)) throw e;
      return send({ use_reservation_id: id });
    }
  }
  return { withReservation, toInput, fromInput, dt, tm, range, conflictLine, warningText, errorText };
})();
