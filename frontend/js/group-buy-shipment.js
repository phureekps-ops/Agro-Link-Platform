/**
 * แผนเที่ยวรถ — งานขนส่งประมูลรวมออเดอร์ (backend/src/routes/groupBuyShipment.js) ใช้ในพอร์ทัลผู้ขนส่ง
 *
 *   AgroLinkShipmentUI.setFleet(vehicles, drivers)   ทะเบียนรถ/คนขับของผู้ขนส่ง (/logistics/vehicles, /logistics/drivers)
 *   AgroLinkShipmentUI.bookingTripsHtml(booking)     เที่ยวรถของงาน + ฟอร์มวางแผนเที่ยวใหม่ (เรียกจาก carrierBookingsHtml)
 *   AgroLinkShipmentUI.bind(container, { api, toast, reload })
 *   AgroLinkShipmentUI.warningText(w)                ข้อความเตือน/ข้อห้ามจากการตรวจแผน
 */
window.AgroLinkShipmentUI = (() => {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const qty = (n) => Number(n || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const dt = (d) => (d ? new Date(d).toLocaleString("th-TH", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");
  const WHEEL = { motorcycle: "มอเตอร์ไซค์", car: "รถเก๋ง", suv: "SUV/MPV", pickup: "รถกระบะ", "6w": "รถ 6 ล้อ", "10w": "รถ 10 ล้อ", trailer: "รถพ่วง/เทรลเลอร์", any: "ไม่จำกัด" };
  const fleet = { vehicles: [], drivers: [] };
  const bookings = new Map();
  const TRIP_STATUS = {
    planned: ["วางแผนแล้ว", "status-pending"], loading: ["กำลังขึ้นของ", "status-active"], in_transit: ["กำลังเดินทาง", "status-active"],
    completed: ["จบเที่ยว", "status-approved"], cancelled: ["ยกเลิก", "status-declined"],
  };
  const STOP_STATUS = {
    pending: ["รอส่ง", "status-pending"], arrived: ["ถึงแล้ว", "status-active"], delivered: ["ส่งมอบแล้ว", "status-approved"],
    failed: ["ส่งไม่สำเร็จ", "status-declined"], cancelled: ["ยกเลิก", "status-declined"],
  };
  const badge = (map, s) => { const [l, c] = map[s] || [s, "status-pending"]; return `<span class="badge ${c}">${esc(l)}</span>`; };
  const who = (w) => (w.buyer_name ? ` (${w.buyer_name}${w.delivery_note_no ? ` · ${w.delivery_note_no}` : ""})` : "");
  const MSG = {
    vehicle_exceeds_receiving_limit: (w) => `รถใหญ่เกินที่จุดรับของรับได้ — รับได้ไม่เกิน ${WHEEL[w.max_vehicle] || w.max_vehicle}${who(w)}`,
    vehicle_over_gross_limit: (w) => `น้ำหนักรวมของรถ ${qty(w.gvw_tons)} ตัน เกินที่จุดรับของรับได้ ${qty(w.max_gross_tons)} ตัน${who(w)}`,
    over_vehicle_capacity: (w) => `บรรทุก ${qty(w.load_tons)} ตัน เกินน้ำหนักบรรทุกของรถ ${qty(w.capacity_ton)} ตัน`,
    driver_license_expired: (w) => `ใบขับขี่ของคนขับหมดอายุ ${w.license_expires_on}`,
    vehicle_inactive: () => "รถคันนี้ปิดใช้งานอยู่", driver_inactive: () => "คนขับคนนี้ปิดใช้งานอยู่",
    arrival_before_departure: (w) => `เวลาถึงก่อนเวลาออกรถ${who(w)}`,
    outside_receiving_hours: (w) => `ถึงนอกวัน-เวลารับของ (${w.window})${who(w)}`,
    over_unload_capacity: (w) => `ปริมาณเกินที่ลงของได้ต่อวัน ${qty(w.unload_tons_per_day)} ตัน${who(w)}`,
    vehicle_insurance_expired: (w) => `ประกันภัยรถหมดอายุ ${w.insurance_expires_on}`,
    vehicle_membership_unpaid: () => "รถคันนี้ยังไม่ได้ชำระค่าสมาชิกรายคัน (หรือหมดอายุ) — งานนี้ทำต่อได้ แต่ควรชำระก่อนรับงานใหม่",
    vehicle_class_unknown: () => "ยังไม่ได้ระบุขนาดรถ — ระบบตรวจกับข้อจำกัดของจุดรับของไม่ได้ (แก้ที่ทะเบียนรถ)",
    vehicle_gvw_unknown: () => "ยังไม่ได้ระบุน้ำหนักรวมของรถ — ระบบตรวจกับน้ำหนักที่จุดรับของรับได้ไม่ได้",
    vehicle_time_conflict: (w) => window.AgroLinkFleet.conflictLine(w), driver_time_conflict: (w) => window.AgroLinkFleet.conflictLine(w),
    vehicle_has_other_trip: () => "รถคันนี้มีเที่ยวอื่นในวันเดียวกัน", driver_has_other_trip: () => "คนขับคนนี้มีเที่ยวอื่นในวันเดียวกัน",
  };
  const warningText = (w) => (MSG[w.code] ? MSG[w.code](w) : (window.AgroLinkFleet && AgroLinkFleet.warningText(w)) || w.code);
  const ERR = {
    over_planned_quantity: (b) => `ปริมาณเกินที่เหลือให้วางแผน ${b.delivery_note_no || ""} (เหลือ ${qty(b.remaining_qty)})`,
    booking_not_accepted: () => "ต้องรับงานก่อนจึงวางแผนเที่ยวรถได้",
    delivery_note_closed: (b) => `ใบส่งสินค้า ${b.delivery_note_no || ""} ปิดแล้ว`,
    invalid_planned_departure_at: () => "เลือกวัน-เวลาออกรถ", invalid_planned_arrival_at: () => "ใส่เวลาถึงของทุกจุดส่ง",
    stops_required: () => "เลือกจุดส่งอย่างน้อย 1 จุด", invalid_stop_quantity: () => "ปริมาณต้องมากกว่า 0",
    vehicle_not_found: () => "เลือกรถ", driver_not_found: () => "เลือกคนขับ", trip_not_in_transit: () => "เที่ยวนี้ยังไม่ออกเดินทาง",
    received_by_required: () => "กรอกชื่อผู้รับของ", invalid_delivered_qty: (b) => `ปริมาณส่งมอบต้องไม่เกิน ${qty(b.max)}`,
    reason_required: () => "กรอกเหตุผล", invalid_status_transition: () => "สถานะเปลี่ยนไปแล้ว — โหลดหน้าใหม่",
    booking_managed_by_trips: () => "งานนี้มีแผนเที่ยวรถแล้ว — บันทึกออกเดินทาง/ส่งมอบที่เที่ยวรถแต่ละเที่ยว",
  };
  const errText = (err) => {
    const b = (err && err.body) || {};
    if (b.error === "trip_check_failed") return `แผนนี้ใช้ไม่ได้: ${(b.errors || []).map(warningText).join(" · ")}`;
    const fe = window.AgroLinkFleet && AgroLinkFleet.errorText(b);
    if (fe) return fe;
    return ERR[b.error] ? ERR[b.error](b) : (b.error || (err && err.message) || "เกิดข้อผิดพลาด");
  };
  const localInput = (d) => { const x = new Date(new Date(d).getTime() - new Date(d).getTimezoneOffset() * 60e3); return x.toISOString().slice(0, 16); };
  const tomorrowAt = (h) => { const d = new Date(Date.now() + 864e5); d.setHours(h, 0, 0, 0); return d; };

  function setFleet(vehicles, drivers) {
    fleet.vehicles = (vehicles || []).filter((v) => v.status === "active");
    fleet.drivers = (drivers || []).filter((d) => d.status === "active");
  }

  function tripHtml(b, t) {
    const v = t.vehicle_snapshot || {};
    const d = t.driver_snapshot || {};
    const live = t.status === "in_transit";
    const warn = (t.warnings || []).length && ["planned", "loading"].includes(t.status)
      ? `<div class="detail-line" style="color:#b54708;">⚠ ${(t.warnings || []).map((w) => esc(warningText(w))).join("<br>⚠ ")}</div>` : "";
    const rows = (t.stops || []).map((s) => `
      <tr>
        <td style="padding:6px; border-bottom:1px solid var(--gray-200);">${s.seq}</td>
        <td style="padding:6px; border-bottom:1px solid var(--gray-200);"><strong>${esc(s.buyer_name)}</strong><br><span class="muted">${esc(s.delivery_note_no)} · ${esc(s.delivery_address)} จ.${esc(s.delivery_province)}<br>ผู้ติดต่อ ${esc(s.contact_name || "-")} ${esc(s.contact_phone || "")}</span></td>
        <td style="padding:6px; border-bottom:1px solid var(--gray-200); white-space:nowrap;">${qty(s.quantity)} ${esc(s.quantity_unit || "")}${s.status === "delivered" && Number(s.delivered_qty) !== Number(s.quantity) ? `<br><span class="muted">ส่งจริง ${qty(s.delivered_qty)}</span>` : ""}</td>
        <td style="padding:6px; border-bottom:1px solid var(--gray-200); white-space:nowrap;">${dt(s.planned_arrival_at)}</td>
        <td style="padding:6px; border-bottom:1px solid var(--gray-200);">${badge(STOP_STATUS, s.status)}${s.received_by ? `<br><span class="muted">ผู้รับ ${esc(s.received_by)}</span>` : ""}${s.note ? `<br><span class="muted">${esc(s.note)}</span>` : ""}</td>
        <td style="padding:6px; border-bottom:1px solid var(--gray-200); white-space:nowrap;">${live && s.status === "pending" ? `<button type="button" class="btn btn-ghost btn-sm" data-sh-stop="${esc(s.stop_id)}" data-status="arrived">ถึงแล้ว</button>` : ""}
          ${live && ["pending", "arrived"].includes(s.status) ? `<button type="button" class="btn btn-approve btn-sm" data-sh-stop="${esc(s.stop_id)}" data-status="delivered" data-qty="${esc(s.quantity)}">ส่งมอบแล้ว</button>
          <button type="button" class="btn btn-decline btn-sm" data-sh-stop="${esc(s.stop_id)}" data-status="failed">ส่งไม่สำเร็จ</button>` : ""}</td>
      </tr>`).join("");
    const acts = {
      planned: [["loading", "เริ่มขึ้นของ", "btn-ghost"], ["in_transit", "ออกเดินทาง", "btn-primary"], ["cancelled", "ยกเลิกเที่ยว", "btn-decline"]],
      loading: [["in_transit", "ออกเดินทาง", "btn-primary"], ["cancelled", "ยกเลิกเที่ยว", "btn-decline"]],
    }[t.status] || [];
    return `
      <div style="border:1px solid var(--gray-200); border-radius:8px; padding:8px 10px; margin-top:8px;${t.status === "cancelled" ? " opacity:.6;" : ""}">
        <div class="detail-line"><strong>${esc(t.trip_no)}</strong> ${badge(TRIP_STATUS, t.status)}
          · 🚛 ${esc(v.license_plate)}${v.plate_province ? ` ${esc(v.plate_province)}` : ""}${v.wheel_class ? ` (${esc(WHEEL[v.wheel_class])})` : ""}
          · 🧑‍✈️ ${esc(d.full_name)} ${esc(d.phone)}</div>
        <div class="detail-line muted">ออกรถ ${dt(t.planned_departure_at)}${t.departed_at ? ` · ออกจริง ${dt(t.departed_at)}` : ""}${t.completed_at ? ` · จบเที่ยว ${dt(t.completed_at)}` : ""}${t.cancel_reason ? ` · ${esc(t.cancel_reason)}` : ""}</div>
        ${warn}
        ${t.status !== "cancelled" ? `<div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13px; margin-top:4px;">
          <thead><tr>${["#", "ผู้รับ", "ปริมาณ", "ถึงโดยประมาณ", "สถานะ", ""].map((h) => `<th style="text-align:left; padding:6px; border-bottom:1px solid var(--gray-300);">${h}</th>`).join("")}</tr></thead>
          <tbody>${rows}</tbody></table></div>` : ""}
        <div class="action-row">
          ${acts.map(([st, label, cls]) => `<button type="button" class="btn ${cls} btn-sm" data-sh-trip="${esc(t.trip_id)}" data-status="${st}">${label}</button>`).join("")}
          ${t.status !== "cancelled" ? `<button type="button" class="btn btn-ghost btn-sm" data-sh-print="${esc(t.trip_id)}" data-booking="${esc(b.booking_id)}">พิมพ์ใบคุมรถ</button>${window.AgroLinkWorkFile ? `<button type="button" class="btn btn-ghost btn-sm" data-sh-file="${esc(t.trip_id)}">📁 หลักฐาน / แจ้งเหตุ</button>` : ""}` : ""}
        </div>
      </div>`;
  }

  function plannerHtml(b) {
    const open = (b.stops || []).filter((s) => ["issued", "dispatched"].includes(s.status) && Number(s.quantity) - Number(s.planned_qty || 0) > 0.0001);
    if (!open.length) return "";
    const key = esc(b.booking_id);
    if (!fleet.vehicles.length || !fleet.drivers.length) {
      return `<div class="detail-line muted" style="margin-top:8px;">วางแผนเที่ยวรถได้หลังบันทึกรถและคนขับในเมนู "🚛 ทะเบียนรถบรรทุก/รถพ่วง"</div>`;
    }
    const dep = localInput(tomorrowAt(6));
    const arr = localInput(tomorrowAt(10));
    return `
      <details style="margin-top:10px;" data-sh-planner="${key}">
        <summary style="cursor:pointer; font-weight:700;">➕ วางแผนเที่ยวรถ</summary>
        <div class="form-grid" style="margin-top:8px;">
          <div class="field"><label>รถ</label><select data-sh-vehicle="${key}">${fleet.vehicles.map((v) => `<option value="${esc(v.carrier_vehicle_id)}">${esc(v.license_plate)}${v.wheel_class ? ` — ${esc(WHEEL[v.wheel_class])}` : " — ยังไม่ระบุขนาด"}${v.capacity_ton ? ` · ${qty(v.capacity_ton)} ตัน` : ""}</option>`).join("")}</select></div>
          <div class="field"><label>คนขับ</label><select data-sh-driver="${key}">${fleet.drivers.map((d) => `<option value="${esc(d.driver_id)}">${esc(d.full_name)} · ${esc(d.phone)}</option>`).join("")}</select></div>
          <div class="field"><label>วัน-เวลาออกรถ</label><input type="datetime-local" data-sh-dep="${key}" value="${dep}"></div>
        </div>
        <div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13px;">
          <thead><tr>${["ส่ง", "ผู้รับ / เงื่อนไขรับของ", "ปริมาณเที่ยวนี้", "ถึงโดยประมาณ"].map((h) => `<th style="text-align:left; padding:6px; border-bottom:1px solid var(--gray-300);">${h}</th>`).join("")}</tr></thead>
          <tbody>${open.map((s) => {
            const rem = Math.round((Number(s.quantity) - Number(s.planned_qty || 0)) * 100) / 100;
            const recv = s.receiving_snapshot && window.AgroLinkGroupBuyUI ? AgroLinkGroupBuyUI.receivingText(s.receiving_snapshot) : "";
            return `<tr data-sh-row="${key}" data-note="${esc(s.delivery_note_id)}">
              <td style="padding:6px; border-bottom:1px solid var(--gray-200);"><input type="checkbox" data-sh-pick checked></td>
              <td style="padding:6px; border-bottom:1px solid var(--gray-200);"><strong>${esc(s.buyer_name)}</strong> <span class="muted">${esc(s.delivery_note_no)} · เหลือ ${qty(rem)} ${esc(s.quantity_unit || "")}</span>${recv ? `<br><span class="muted">⏰ ${esc(recv)}</span>` : ""}</td>
              <td style="padding:6px; border-bottom:1px solid var(--gray-200);"><input type="number" min="0.01" step="0.01" max="${rem}" value="${rem}" data-sh-qty style="max-width:110px;"></td>
              <td style="padding:6px; border-bottom:1px solid var(--gray-200);"><input type="datetime-local" value="${arr}" data-sh-arr></td>
            </tr>`;
          }).join("")}</tbody></table></div>
        <div data-sh-check="${key}"></div>
        <div class="action-row">
          <button type="button" class="btn btn-ghost btn-sm" data-sh-plan="${key}" data-dry="1">ตรวจแผนกับจุดรับของ</button>
          <button type="button" class="btn btn-primary btn-sm" data-sh-plan="${key}">บันทึกเที่ยวรถ</button>
        </div>
      </details>`;
  }

  function bookingTripsHtml(b) {
    bookings.set(b.booking_id, b);
    if (!["accepted", "in_transit", "delivered"].includes(b.status) && !(b.trips || []).length) return "";
    const trips = b.trips || [];
    return `
      <div style="margin-top:10px; padding-top:8px; border-top:1px dashed var(--gray-300);">
        <div class="detail-line" style="font-weight:700;">🗓️ แผนเที่ยวรถ ${trips.filter((t) => t.status !== "cancelled").length ? `(${trips.filter((t) => t.status !== "cancelled").length} เที่ยว)` : ""}</div>
        ${trips.length ? trips.map((t) => tripHtml(b, t)).join("") : '<div class="detail-line muted">ยังไม่มีเที่ยวรถ — วางแผนเพื่อแจ้งผู้ขายและผู้ซื้อว่าจะใช้รถคันไหน คนขับใคร ถึงเมื่อไร</div>'}
        ${["accepted", "in_transit"].includes(b.status) ? plannerHtml(b) : ""}
      </div>`;
  }

  function printTripSheet(b, t) {
    const w = window.open("", "_blank");
    if (!w) return;
    const v = t.vehicle_snapshot || {};
    const d = t.driver_snapshot || {};
    const recv = (s) => (s.receiving_snapshot && window.AgroLinkGroupBuyUI ? AgroLinkGroupBuyUI.receivingText(s.receiving_snapshot) : "-");
    w.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>${esc(t.trip_no)}</title>
      <style>body{font-family:Sarabun,Tahoma,sans-serif;margin:28px;color:#222}h1{font-size:22px;margin:0 0 4px}
      table{width:100%;border-collapse:collapse;margin-top:14px}td,th{border:1px solid #999;padding:7px;text-align:left;vertical-align:top}
      .muted{color:#666;font-size:13px}@media print{button{display:none}}</style></head><body>
      <button onclick="window.print()" style="float:right">พิมพ์</button>
      <h1>ใบคุมรถ / แผนเที่ยวรถ</h1>
      <div>เลขที่ <strong>${esc(t.trip_no)}</strong> · ${esc(b.product_description)} · ผู้ว่าจ้าง ${esc(b.seller_name)} · ต้นทาง ${esc(b.origin_province)}</div>
      <div>รถ <strong>${esc(v.license_plate)} ${esc(v.plate_province || "")}</strong>${v.wheel_class ? ` (${esc(WHEEL[v.wheel_class])})` : ""}${v.capacity_ton ? ` · บรรทุก ${qty(v.capacity_ton)} ตัน` : ""}
        · คนขับ <strong>${esc(d.full_name)}</strong> โทร ${esc(d.phone)}${d.license_class ? ` · ใบขับขี่ ${esc(d.license_class)}` : ""}</div>
      <div>ออกรถ ${dt(t.planned_departure_at)}</div>
      <table><thead><tr><th>#</th><th>ผู้รับ / ที่อยู่ / ผู้ติดต่อ</th><th>ใบส่งสินค้า</th><th>ปริมาณ</th><th>ถึงโดยประมาณ</th><th>เงื่อนไขรับของ</th><th>ผู้รับ ลงชื่อ / เวลา</th></tr></thead>
      <tbody>${(t.stops || []).map((s) => `<tr><td>${s.seq}</td><td><strong>${esc(s.buyer_name)}</strong><br>${esc(s.delivery_address)} จ.${esc(s.delivery_province)}<br><span class="muted">${esc(s.contact_name || "")} ${esc(s.contact_phone || "")}</span></td>
        <td>${esc(s.delivery_note_no)}</td><td>${qty(s.quantity)} ${esc(s.quantity_unit || "")}</td><td>${dt(s.planned_arrival_at)}</td><td class="muted">${esc(recv(s))}</td><td style="min-width:140px;"></td></tr>`).join("")}</tbody></table>
      <p class="muted">ออกโดยระบบ AgroLink — งานขนส่งประมูลรวมออเดอร์</p></body></html>`);
    w.document.close();
  }

  function bind(container, { api, toast, reload }) {
    if (!container || container.dataset.shBound) return;
    container.dataset.shBound = "1";
    const say = (m, e) => (toast ? toast(m, e) : alert(m));
    const readPlan = (key) => {
      const q = (attr) => container.querySelector(`[${attr}="${CSS.escape(key)}"]`);
      const stops = Array.from(container.querySelectorAll(`[data-sh-row="${CSS.escape(key)}"]`))
        .filter((r) => r.querySelector("[data-sh-pick]").checked)
        .map((r) => ({
          delivery_note_id: r.dataset.note, quantity: Number(r.querySelector("[data-sh-qty]").value),
          planned_arrival_at: r.querySelector("[data-sh-arr]").value ? new Date(r.querySelector("[data-sh-arr]").value).toISOString() : null,
        }));
      const depV = q("data-sh-dep").value;
      return {
        vehicle_id: q("data-sh-vehicle").value, driver_id: q("data-sh-driver").value,
        planned_departure_at: depV ? new Date(depV).toISOString() : null, stops,
      };
    };
    container.addEventListener("click", async (e) => {
      const t = (sel) => e.target.closest(sel);
      let b;
      if ((b = t("[data-sh-plan]"))) {
        const key = b.dataset.shPlan;
        const dry = b.dataset.dry === "1";
        const box = container.querySelector(`[data-sh-check="${CSS.escape(key)}"]`);
        const body = { ...readPlan(key), dry_run: dry || undefined };
        if (!body.stops.length) { say("เลือกจุดส่งอย่างน้อย 1 จุด", true); return; }
        b.disabled = true;
        try {
          const r = await api.post(`/procurement/transport/bookings/${key}/trips`, body);
          const warns = r.warnings || [];
          if (dry) {
            box.innerHTML = warns.length
              ? `<div class="detail-line" style="color:#b54708;">ใช้ได้ แต่มีข้อควรระวัง:<br>⚠ ${warns.map((w) => esc(warningText(w))).join("<br>⚠ ")}</div>`
              : '<div class="detail-line" style="color:var(--green-900);">✓ แผนนี้ผ่านเงื่อนไขจุดรับของทุกจุด</div>';
            b.disabled = false;
          } else {
            say(`บันทึกเที่ยวรถ ${r.trip_no} แล้ว${warns.length ? ` (มีข้อควรระวัง ${warns.length} ข้อ)` : ""}`);
            if (reload) await reload();
          }
        } catch (err) {
          const bd = (err && err.body) || {};
          if (bd.error === "trip_check_failed") {
            box.innerHTML = `<div class="detail-line" style="color:#b42318;">✕ ${(bd.errors || []).map((w) => esc(warningText(w))).join("<br>✕ ")}</div>${(bd.warnings || []).length ? `<div class="detail-line" style="color:#b54708;">⚠ ${bd.warnings.map((w) => esc(warningText(w))).join("<br>⚠ ")}</div>` : ""}`;
          }
          say(errText(err), true);
          b.disabled = false;
        }
      } else if ((b = t("[data-sh-file]"))) {
        window.AgroLinkWorkFile.open({ api, kind: "group_buy_trip", id: b.dataset.shFile, toast: say });
      } else if ((b = t("[data-sh-trip]"))) {
        const st = b.dataset.status;
        let note;
        if (st === "cancelled") { note = prompt("เหตุผลที่ยกเลิกเที่ยวนี้"); if (note === null) return; }
        if (st === "in_transit" && !confirm("ยืนยันออกเดินทาง? ใบส่งสินค้าในเที่ยวนี้จะเปลี่ยนเป็น \"กำลังจัดส่ง\" และผู้ซื้อเห็นทะเบียนรถ/คนขับ")) return;
        b.disabled = true;
        try { await api.post(`/procurement/shipment-trips/${b.dataset.shTrip}/status`, { status: st, note: note || undefined }); say("บันทึกแล้ว"); if (reload) await reload(); } catch (err) { say(errText(err), true); b.disabled = false; }
      } else if ((b = t("[data-sh-stop]"))) {
        const st = b.dataset.status;
        const body = { status: st };
        if (st === "delivered") {
          const by = prompt("ชื่อผู้รับของ ณ ปลายทาง");
          if (!by || !by.trim()) return;
          const dq = prompt("ปริมาณที่ส่งมอบจริง", b.dataset.qty);
          if (dq === null) return;
          body.received_by = by.trim();
          body.delivered_qty = Number(dq);
        } else if (st === "failed") {
          const note = prompt("เหตุที่ส่งไม่สำเร็จ (ผู้ขายและผู้ซื้อจะเห็น)");
          if (!note || !note.trim()) return;
          body.note = note.trim();
        }
        b.disabled = true;
        try {
          const r = await api.post(`/procurement/shipment-stops/${b.dataset.shStop}/status`, body);
          say(r.booking_delivered ? "ส่งมอบครบทุกปลายทางแล้ว — งานนี้เสร็จสิ้น" : (r.trip_completed ? "บันทึกแล้ว — จบเที่ยวนี้" : "บันทึกแล้ว"));
          if (reload) await reload();
        } catch (err) { say(errText(err), true); b.disabled = false; }
      } else if ((b = t("[data-sh-print]"))) {
        const bk = bookings.get(b.dataset.booking);
        const trip = bk && (bk.trips || []).find((x) => x.trip_id === b.dataset.shPrint);
        if (trip) printTripSheet(bk, trip);
      }
    });
  }

  return { setFleet, bookingTripsHtml, bind, warningText, errText };
})();
