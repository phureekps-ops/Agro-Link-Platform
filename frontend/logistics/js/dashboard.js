// ============================================================
// การนำทางแบบแถบข้าง (Sidebar) — UI-only, ไม่แตะตรรกะโหลดข้อมูลเดิมด้านล่าง
// นี้เลย เหมือนกับ admin/js/dashboard.js, coop/js/dashboard.js และ
// buyer/js/dashboard.js ทุกประการ: ทุก section เดิมยังคงถูกโหลดข้อมูลตามปกติ
// ตอนเปิดหน้าเหมือนเดิมทั้งหมด ปุ่มด้านข้างแค่ show/hide ว่าจะให้ page ไหน
// แสดงอยู่บนจอเท่านั้น
// ============================================================
const LOGISTICS_PAGE_BREADCRUMB_TH = {
  overview: "ภาพรวม",
  shipments: "งานขนส่งที่ได้รับมอบหมาย",
  "fleet-calendar": "ปฏิทินรถและคนขับ",
  "job-offers": "งานที่เสนอถึงฉัน",
  performance: "ผลงานแยกเส้นทาง",
  "truck-queues": "คิวรถของฉัน",
  "queue-today": "คิววันนี้",
  "queue-bills": "ใบส่งของของคิว",
  "queue-parcels": "ฝากส่งรายกล่อง",
  "queue-owner": "คิวที่ฉันดูแล",
  "freight-asks": "คำขอราคาขนส่ง",
  hub: "ศูนย์รับส่งสินค้า",
  "transport-routes": "เส้นทางประจำของฉัน",
  "route-owner": "เส้นทางที่ฉันดูแล",
  team: "ทีมพนักงาน",
  fleet: "ทะเบียนรถบรรทุก/รถพ่วง",
  equipment: "หาง ตู้ และการคืน",
  "service-area": "พื้นที่ให้บริการ",
  rfq: "ประกาศงานขนส่ง / เสนอราคา",
  backhaul: "หางานเที่ยวกลับ",
  finance: "การเงินขนส่ง",
  "partner-api": "เชื่อมระบบ (API)",
  "empty-legs": "รถเที่ยวเปล่า",
  "transport-jobs": "งานเรียกรถ (Transport Network)",
};

function showLogisticsPage(pageKey) {
  document.querySelectorAll("[data-page-content]").forEach((el) => {
    el.style.display = el.dataset.pageContent === pageKey ? "" : "none";
  });
  document.querySelectorAll("[data-page]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.page === pageKey);
  });
  const crumb = document.getElementById("logisticsBreadcrumbCurrent");
  if (crumb) crumb.textContent = LOGISTICS_PAGE_BREADCRUMB_TH[pageKey] || pageKey;
  const mainEl = document.querySelector(".logistics-main");
  if (mainEl) mainEl.scrollTop = 0;
  window.scrollTo(0, 0);
}

document.querySelectorAll("[data-page]").forEach((btn) => {
  btn.addEventListener("click", () => showLogisticsPage(btn.dataset.page));
});

const toastEl = document.getElementById("toast");
function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.className = "toast show" + (isError ? " error" : "");
  setTimeout(() => { toastEl.className = "toast"; }, 3200);
}

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function thaiDate(iso) {
  if (!iso) return "-";
  return new Date(iso).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

// Same label/badge maps as ../../coop/js/dashboard.js's own — this portal
// shows the SAME shipment records (via logistics.v_shipment_summary), just
// scoped to carrier.linked_org_id instead of shipment.org_id, so the
// vocabulary must match exactly.
const SHIPMENT_STATUS_LABEL_TH = { Pending: "รอดำเนินการ", InTransit: "กำลังเดินทาง", Delivered: "ส่งมอบแล้ว", Cancelled: "ยกเลิกแล้ว" };
const SHIPMENT_STATUS_BADGE_CLASS = { Pending: "status-pending", InTransit: "status-active", Delivered: "status-completed", Cancelled: "status-declined" };
const EXCEPTION_TYPE_LABEL_TH = { Damage: "สินค้าเสียหาย", Shortage: "ขาดหาย", Delay: "ล่าช้า", Rejected: "ถูกปฏิเสธรับสินค้า", Temperature: "อุณหภูมิผิดเกณฑ์", Other: "อื่นๆ" };

/**
 * Replaces the whole dashboard body with a "your KYB application is under
 * review" notice — same shape/reasoning as every other portal's own copy
 * (see lender/js/dashboard.js's showKybPendingNotice doc comment).
 */
function showKybPendingNotice(orgName, kybStatus) {
  document.getElementById("orgName").textContent = orgName || "-";
  const statusLabel = kybStatus === "Rejected" ? "ถูกปฏิเสธ" : "รอตรวจสอบ (KYB)";
  document.getElementById("mainContainer").innerHTML = `
    <div class="empty-state" style="padding:60px 24px;">
      <div style="font-size:40px; margin-bottom:14px;">⏳</div>
      <div style="font-size:17px; font-weight:700; color:var(--green-900); margin-bottom:8px;">
        ใบสมัครขององค์กรของท่านอยู่ในสถานะ: ${escapeHtml(statusLabel)}
      </div>
      <div style="font-size:14px;">
        เจ้าหน้าที่ผู้ดูแลระบบ (Platform Ops) กำลังตรวจสอบข้อมูลธุรกิจ (KYB) ของท่าน
        เมื่อได้รับการอนุมัติแล้ว ท่านจะสามารถใช้งานพอร์ทัลนี้ได้เต็มรูปแบบ —
        ลองเข้าสู่ระบบใหม่อีกครั้งในภายหลัง หรือรีเฟรชหน้านี้
      </div>
      ${kybStatus === "Rejected" ? "" : '<a class="btn btn-primary" href="../driver-join.html" style="display:inline-block; margin-top:16px; width:auto;">กรอกหรือดูใบสมัครรถ</a>'}
    </div>
  `;
}

/**
 * Same shape as villagefund/js/dashboard.js's showRolePendingNotice — the
 * org has cleared entity KYB but doesn't (yet) hold a Verified 'Logistics'
 * role.
 */
function showRolePendingNotice(orgName, roleStatus) {
  document.getElementById("orgName").textContent = orgName || "-";
  const body = !roleStatus
    ? {
        title: "องค์กรของท่านยังไม่มีบทบาทผู้ให้บริการขนส่งทางบก",
        detail: "หากต้องการเปิดใช้งานพอร์ทัลนี้ ท่านสามารถส่งคำขอเพิ่มบทบาทได้จากหน้า \"จัดการบทบาทธุรกิจ\"",
      }
    : roleStatus === "Rejected"
    ? { title: "คำขอบทบาทผู้ให้บริการขนส่งทางบกของท่านถูกปฏิเสธ", detail: "กรุณาติดต่อเจ้าหน้าที่ผู้ดูแลระบบสำหรับข้อมูลเพิ่มเติม" }
    : { title: "คำขอบทบาทผู้ให้บริการขนส่งทางบกของท่านอยู่ระหว่างการตรวจสอบ", detail: "เจ้าหน้าที่ผู้ดูแลระบบ (Platform Ops) กำลังตรวจสอบคำขอนี้ — ลองรีเฟรชหน้านี้อีกครั้งภายหลัง" };

  document.getElementById("mainContainer").innerHTML = `
    <div class="empty-state" style="padding:60px 24px;">
      <div style="font-size:40px; margin-bottom:14px;">🧩</div>
      <div style="font-size:17px; font-weight:700; color:var(--green-900); margin-bottom:8px;">${escapeHtml(body.title)}</div>
      <div style="font-size:14px; margin-bottom:20px;">${escapeHtml(body.detail)}</div>
      <a href="../manage-roles.html" class="btn btn-primary" style="max-width:260px; margin:0 auto; display:block;">ไปที่หน้าจัดการบทบาทธุรกิจ</a>
    </div>
  `;
}

// ---------- ภาพรวม ----------
function renderSummary(d) {
  document.getElementById("orgName").textContent = d.org_name || "-";
  document.getElementById("summarySection").innerHTML = `
    <div class="stat-card"><div class="label">สถานะ KYB</div><div class="value" style="font-size:16px;">${escapeHtml(d.kyb_status)}</div></div>
    <div class="stat-card"><div class="label">รอดำเนินการ</div><div class="value">${d.shipments_by_status.Pending}</div></div>
    <div class="stat-card"><div class="label">กำลังเดินทาง</div><div class="value">${d.shipments_by_status.InTransit}</div></div>
    <div class="stat-card"><div class="label">ส่งมอบแล้ว</div><div class="value">${d.shipments_by_status.Delivered}</div></div>
    <div class="stat-card"><div class="label">ข้อยกเว้นที่ยังไม่แก้ไข</div><div class="value">${d.open_exception_count}</div></div>
    <div class="stat-card"><div class="label">รถในทะเบียน (ใช้งานอยู่)</div><div class="value">${d.active_vehicle_count || 0}</div></div>
    <div class="stat-card"><div class="label">รถเที่ยวเปล่าที่เปิดอยู่</div><div class="value">${d.open_empty_leg_count || 0}</div></div>
  `;
}

// ---------- งานขนส่งที่ได้รับมอบหมาย ----------
function exceptionRow(exc) {
  return `
    <div class="detail-line">
      ⚠️ ${escapeHtml(EXCEPTION_TYPE_LABEL_TH[exc.exception_type] || exc.exception_type)}: ${escapeHtml(exc.description)}
      ${exc.resolved ? `<span class="badge status-active" style="margin-left:6px;">แก้ไขแล้ว</span>` : `<span class="badge status-pending" style="margin-left:6px;">ยังไม่แก้ไข</span>`}
      <span class="muted"> — โดย ${escapeHtml(exc.reported_by)} เมื่อ ${thaiDate(exc.reported_at)}</span>
      ${exc.resolved ? ` — <span class="muted">แก้ไข: ${escapeHtml(exc.resolution_note || "-")}</span>` : ""}
    </div>
  `;
}

/** d is { shipment, items, proof_of_delivery, exceptions } from GET /logistics/shipments/:id. */
function shipmentCard(d) {
  const s = d.shipment;
  const badge = `<span class="badge ${SHIPMENT_STATUS_BADGE_CLASS[s.status] || "status-pending"}">${escapeHtml(SHIPMENT_STATUS_LABEL_TH[s.status] || s.status)}</span>`;

  const itemsHtml = d.items.length === 0
    ? `<div class="detail-line muted">ยังไม่มีสินค้าในรถ</div>`
    : d.items.map((i) => i.item_type === "Lot"
        ? `<div class="detail-line">📦 ล็อต: ${escapeHtml(i.lot_note || "-")} (${escapeHtml(i.lot_commodity_code)}) — ${Number(i.quantity_ton).toLocaleString("th-TH")} ตัน</div>`
        : `<div class="detail-line">🏭 ${escapeHtml(i.finished_good_product_name || "-")} — ${Number(i.quantity_ton).toLocaleString("th-TH")} ตัน</div>`
      ).join("");

  const podHtml = d.proof_of_delivery
    ? `<div class="detail-line">✅ หลักฐานการส่งมอบ: รับโดย ${escapeHtml(d.proof_of_delivery.received_by)} — ได้รับจริง ${Number(d.proof_of_delivery.received_quantity_ton).toLocaleString("th-TH")} ตัน${d.proof_of_delivery.note ? " (" + escapeHtml(d.proof_of_delivery.note) + ")" : ""}</div>`
    : "";

  const exceptionsHtml = d.exceptions.length === 0 ? "" : d.exceptions.map(exceptionRow).join("");

  let actions = "";
  if (s.status === "Pending") {
    // A Pending shipment with zero items is still just the cooperative's
    // plan — nothing for the carrier to do yet except wait for cargo to be
    // loaded, so "ออกเดินทาง" only makes sense once item_count > 0.
    actions = s.item_count > 0
      ? `
      <div class="action-row">
        <input type="text" class="reject-reason-input" data-dispatch-by-for="${s.shipment_id}" placeholder="ชื่อผู้ให้ออกเดินทาง (เช่น คนขับ)" />
        <button type="button" class="btn btn-approve btn-sm" data-dispatch-shipment="${s.shipment_id}">ออกเดินทาง</button>
      </div>
    `
      : `<div class="detail-line muted">รอสหกรณ์เพิ่มสินค้าเข้ารถก่อนจึงจะออกเดินทางได้</div>`;
  } else if (s.status === "InTransit" || s.status === "Delivered") {
    if (s.status === "InTransit") {
      actions += `
        <div class="action-row">
          <input type="text" class="reject-reason-input" data-pod-received-by-for="${s.shipment_id}" placeholder="ชื่อผู้รับสินค้าปลายทาง" />
          <input type="number" min="0" step="0.001" class="reject-reason-input" data-pod-qty-for="${s.shipment_id}" placeholder="ปริมาณที่ส่งมอบจริง (ตัน)" />
          <input type="text" class="reject-reason-input" data-pod-recorded-by-for="${s.shipment_id}" placeholder="ชื่อผู้บันทึก (เช่น คนขับ)" />
          <button type="button" class="btn btn-approve btn-sm" data-record-pod="${s.shipment_id}">บันทึกหลักฐานการส่งมอบ</button>
        </div>
      `;
    }
    actions += `
      <div class="action-row">
        <select class="reject-reason-input" data-exc-type-for="${s.shipment_id}">
          <option value="Damage">สินค้าเสียหาย</option>
          <option value="Shortage">ขาดหาย</option>
          <option value="Delay">ล่าช้า</option>
          <option value="Rejected">ถูกปฏิเสธรับสินค้า</option>
          <option value="Temperature">อุณหภูมิผิดเกณฑ์</option>
          <option value="Other">อื่นๆ</option>
        </select>
        <input type="text" class="reject-reason-input" data-exc-desc-for="${s.shipment_id}" placeholder="รายละเอียด" />
        <input type="text" class="reject-reason-input" data-exc-by-for="${s.shipment_id}" placeholder="ชื่อผู้รายงาน" />
        <button type="button" class="btn btn-ghost btn-sm" data-report-exception="${s.shipment_id}">รายงานข้อยกเว้น</button>
      </div>
    `;
  } else if (s.status === "Cancelled") {
    actions = `<div class="detail-line muted">เหตุผลที่ยกเลิก: ${escapeHtml(s.cancel_reason || "-")} · โดย ${escapeHtml(s.cancelled_by || "-")}</div>`;
  }

  return `
    <div class="item-card" data-shipment-id="${s.shipment_id}">
      <div class="row"><span class="title">${escapeHtml(s.destination_name)}</span>${badge}</div>
      ${s.status !== "Cancelled" ? `<div class="detail-line"><a href="track.html?s=${encodeURIComponent(s.shipment_id)}" style="font-weight:600">📍 ติดตาม GPS และอุณหภูมิ →</a></div>` : ""}
      <div class="detail-line muted">มอบหมายโดย: ${escapeHtml(s.coop_org_name || "-")} — ผ่านผู้ขนส่ง ${escapeHtml(s.carrier_name || "-")}${s.license_plate ? " · ทะเบียน " + escapeHtml(s.license_plate) : ""}${s.driver_name ? " · คนขับ " + escapeHtml(s.driver_name) : ""}</div>
      <div class="detail-line">สินค้ารวม ${s.item_count} รายการ — ${Number(s.total_quantity_ton).toLocaleString("th-TH")} ตัน</div>
      ${itemsHtml}
      ${podHtml}
      ${exceptionsHtml}
      <div class="detail-line muted">วางแผนโดย ${escapeHtml(s.created_by)} เมื่อ ${thaiDate(s.created_at)}${s.dispatched_at ? " · ออกเดินทางเมื่อ " + thaiDate(s.dispatched_at) : ""}${s.delivered_at ? " · ส่งมอบเมื่อ " + thaiDate(s.delivered_at) : ""}</div>
      ${actions}
    </div>
  `;
}

async function loadShipments() {
  const el = document.getElementById("shipmentsSection");
  const status = document.getElementById("statusFilterSelect").value;
  el.innerHTML = `<div class="loading-line">กำลังโหลดรายการจัดส่ง…</div>`;
  try {
    const path = status ? `/logistics/shipments?status=${encodeURIComponent(status)}` : "/logistics/shipments";
    const shipments = await AgroLinkLogisticsAPI.get(path);
    if (shipments.length === 0) {
      el.innerHTML = `<div class="empty-state">ยังไม่มีงานขนส่งที่ได้รับมอบหมาย — เมื่อสหกรณ์ผูกบัญชีของท่านเป็นผู้ขนส่งและวางแผนจัดส่ง รายการจะปรากฏที่นี่</div>`;
      return;
    }
    const details = await Promise.all(shipments.map((s) => AgroLinkLogisticsAPI.get(`/logistics/shipments/${s.shipment_id}`)));
    el.innerHTML = details.map(shipmentCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดรายการจัดส่งไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("statusFilterSelect").addEventListener("change", loadShipments);

document.getElementById("shipmentsSection").addEventListener("click", async (e) => {
  const dispatchBtn = e.target.closest("[data-dispatch-shipment]");
  const podBtn = e.target.closest("[data-record-pod]");
  const excBtn = e.target.closest("[data-report-exception]");

  if (dispatchBtn) {
    const shipmentId = dispatchBtn.dataset.dispatchShipment;
    const dispatchedBy = document.querySelector(`[data-dispatch-by-for="${shipmentId}"]`).value.trim();
    if (!dispatchedBy) {
      toast("กรุณากรอกชื่อผู้ให้ออกเดินทาง", true);
      return;
    }
    dispatchBtn.disabled = true;
    try {
      await AgroLinkLogisticsAPI.post(`/logistics/shipments/${shipmentId}/dispatch`, { dispatched_by: dispatchedBy });
      toast("บันทึกออกเดินทางเรียบร้อยแล้ว");
      await loadShipments();
    } catch (err) {
      toast("บันทึกออกเดินทางไม่สำเร็จ: " + (err.body && err.body.detail ? err.body.detail : err.message), true);
      dispatchBtn.disabled = false;
    }
    return;
  }

  if (podBtn) {
    const shipmentId = podBtn.dataset.recordPod;
    const receivedBy = document.querySelector(`[data-pod-received-by-for="${shipmentId}"]`).value.trim();
    const qty = document.querySelector(`[data-pod-qty-for="${shipmentId}"]`).value;
    const recordedBy = document.querySelector(`[data-pod-recorded-by-for="${shipmentId}"]`).value.trim();
    if (!receivedBy || qty === "" || !recordedBy) {
      toast("กรุณากรอกชื่อผู้รับสินค้า ปริมาณที่ส่งมอบจริง และชื่อผู้บันทึก", true);
      return;
    }
    podBtn.disabled = true;
    try {
      await AgroLinkLogisticsAPI.post(`/logistics/shipments/${shipmentId}/pod`, {
        received_by: receivedBy, received_quantity_ton: Number(qty), recorded_by: recordedBy,
      });
      toast("บันทึกหลักฐานการส่งมอบเรียบร้อยแล้ว");
      await loadShipments();
    } catch (err) {
      toast("บันทึกหลักฐานการส่งมอบไม่สำเร็จ: " + (err.body && err.body.detail ? err.body.detail : err.message), true);
      podBtn.disabled = false;
    }
    return;
  }

  if (excBtn) {
    const shipmentId = excBtn.dataset.reportException;
    const excType = document.querySelector(`[data-exc-type-for="${shipmentId}"]`).value;
    const desc = document.querySelector(`[data-exc-desc-for="${shipmentId}"]`).value.trim();
    const reportedBy = document.querySelector(`[data-exc-by-for="${shipmentId}"]`).value.trim();
    if (!desc || !reportedBy) {
      toast("กรุณากรอกรายละเอียดและชื่อผู้รายงาน", true);
      return;
    }
    excBtn.disabled = true;
    try {
      await AgroLinkLogisticsAPI.post(`/logistics/shipments/${shipmentId}/exceptions`, {
        exception_type: excType, description: desc, reported_by: reportedBy,
      });
      toast("รายงานข้อยกเว้นเรียบร้อยแล้ว");
      await loadShipments();
    } catch (err) {
      toast("รายงานข้อยกเว้นไม่สำเร็จ: " + (err.body && err.body.detail ? err.body.detail : err.message), true);
      excBtn.disabled = false;
    }
  }
});

// =============================================================================
// ทะเบียนรถบรรทุก/รถพ่วง (grant_logistics_marketplace.sql's logistics.
// carrier_vehicle — this org's OWN self-declared fleet, separate from the
// cooperative-side logistics.vehicle used for the assigned-shipments
// section above).
// =============================================================================
const VEHICLE_TYPE_LABEL_TH = { Truck: "รถบรรทุก", Trailer: "รถพ่วง", Pickup: "รถกระบะ", Other: "อื่นๆ" };
const WHEEL_CLASS_LABEL_TH = { motorcycle: "มอเตอร์ไซค์", car: "รถเก๋ง", suv: "รถ SUV/MPV", pickup: "รถกระบะ", "6w": "รถ 6 ล้อ", "10w": "รถ 10 ล้อ", trailer: "รถพ่วง/เทรลเลอร์" };
const todayYmd = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const thaiDateOnly = (ymd) => new Date(`${ymd}T00:00:00`).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
const FLEET_ERR_TH = {
  invalid_wheel_class: "ขนาดรถไม่ถูกต้อง", invalid_gvw_tons: "น้ำหนักรวมไม่ถูกต้อง", invalid_capacity_ton: "น้ำหนักบรรทุกไม่ถูกต้อง",
  invalid_full_name: "กรอกชื่อ-นามสกุลคนขับ", invalid_phone: "เบอร์โทรไม่ถูกต้อง (9–12 หลัก)", invalid_license_no: "เลขใบขับขี่ไม่ถูกต้อง",
  invalid_license_expires_on: "เลือกวันหมดอายุใบขับขี่", missing_required_fields: "กรอกประเภทรถและทะเบียนรถ",
  plate_exists: "มีทะเบียนนี้ในรายการรถที่ใช้งานอยู่แล้ว แก้คันเดิม หรือปิดใช้งานคันเดิมก่อน", invalid_vehicle_temp: "กรอกอุณหภูมิต่ำสุดและสูงสุดให้ครบ (-40 ถึง 40 ต่ำสุดไม่เกินสูงสุด)", invalid_permit_expires_on: "วันหมดอายุใบอนุญาตไม่ถูกต้อง",
  invalid_volume_cbm: "ปริมาตรบรรทุกไม่ถูกต้อง", invalid_cargo_length_m: "ความยาวพื้นที่บรรทุกไม่ถูกต้อง (ไม่เกิน 30 เมตร)",
};
const fleetErr = (err) => { const c = (err.body && err.body.error) || err.message; return (err.body && err.body.detail) || FLEET_ERR_TH[c] || c; };

let vehicleCache = [];

function vehicleCard(v) {
  const isActive = v.status === "active";
  return `
    <div class="item-card" data-vehicle-id="${v.carrier_vehicle_id}">
      <div class="row">
        <span class="title">${escapeHtml(VEHICLE_TYPE_LABEL_TH[v.vehicle_type] || v.vehicle_type)} — ${escapeHtml(v.license_plate)}</span>
        <span class="badge ${isActive ? "status-active" : "status-declined"}">${isActive ? "ใช้งานอยู่" : "ปิดใช้งาน"}</span>
      </div>
      ${v.capacity_ton ? `<div class="detail-line">น้ำหนักบรรทุก ${Number(v.capacity_ton).toLocaleString("th-TH")} ตัน</div>` : ""}
      <div class="detail-line muted">${v.wheel_class ? escapeHtml(WHEEL_CLASS_LABEL_TH[v.wheel_class] || v.wheel_class) : "ยังไม่ระบุขนาดรถ"}${v.body_type === "tractor" ? ` · 🚛 หัวลาก${v.coupling ? ` สลัก ${v.coupling} นิ้ว` : ""}` : ""}${v.gvw_tons ? ` · น้ำหนักรวมสูงสุด ${Number(v.gvw_tons).toLocaleString("th-TH")} ตัน` : ""}${v.plate_province ? ` · ทะเบียน ${escapeHtml(v.plate_province)}` : ""}${v.is_refrigerated ? ` · ❄️ รถตู้เย็น${v.temp_min_c != null ? ` ${Number(v.temp_min_c)} ถึง ${Number(v.temp_max_c)}°C` : ""}` : ""}${v.volume_cbm ? ` · ${Number(v.volume_cbm).toLocaleString("th-TH")} ลบ.ม.` : ""}${v.permit_expires_on ? ` · ใบอนุญาตถึง ${thaiDateOnly(v.permit_expires_on)}${v.permit_expires_on < todayYmd() ? ' <strong style="color:#b42318;">(หมดอายุ)</strong>' : ""}` : ""}${v.insurance_expires_on ? ` · ประกันถึง ${thaiDateOnly(v.insurance_expires_on)}${v.insurance_expires_on < todayYmd() ? ' <strong style="color:#b42318;">(หมดอายุ)</strong>' : ""}` : ""}${v.registration_expires_on ? ` · ภาษีถึง ${thaiDateOnly(v.registration_expires_on)}${v.registration_expires_on < todayYmd() ? ' <strong style="color:#b42318;">(หมดอายุ)</strong>' : ""}` : ""}</div>
      <div class="detail-line muted">การตรวจเอกสาร: ${{ unverified: "ยังไม่ส่งตรวจ", pending: "รอทีมงานตรวจ", verified: "✔ ผ่านแล้ว", rejected: "ไม่ผ่าน", suspended: "ถูกระงับ" }[v.review_status] || "-"} — แนบเอกสารได้ที่ปฏิทินรถและคนขับ</div>
      <div class="action-row">
        <button type="button" class="btn btn-ghost btn-sm" data-vehicle-edit="${v.carrier_vehicle_id}">แก้ไข</button>
        <button type="button" class="btn btn-ghost btn-sm" data-vehicle-toggle-status="${v.carrier_vehicle_id}" data-current-status="${v.status}">
          ${isActive ? "ปิดใช้งานรถคันนี้" : "เปิดใช้งานอีกครั้ง"}
        </button>
      </div>
    </div>
  `;
}

function vehicleSelectOptionsHtml(vehicles) {
  return `<option value="">-- ไม่ระบุ --</option>` + vehicles
    .filter((v) => v.status === "active")
    .map((v) => `<option value="${v.carrier_vehicle_id}">${escapeHtml(VEHICLE_TYPE_LABEL_TH[v.vehicle_type] || v.vehicle_type)} — ${escapeHtml(v.license_plate)}</option>`)
    .join("");
}

/** เอกสารที่หมดแล้วหรือจะหมดใน 30 วัน และรถที่ยังไม่กรอกวัน (รถที่ใช้งานอยู่) */
function renderExpiryNotice(vehicles) {
  const el = document.getElementById("vehicleExpiryNotice"); if (!el) return;
  const soon = new Date(Date.now() + 7 * 3600e3 + 30 * 864e5).toISOString().slice(0, 10); const today = todayYmd(); const live = vehicles.filter((v) => v.status === "active");
  const due = live.flatMap((v) => [["ประกันภัย", v.insurance_expires_on], ["ภาษี/ทะเบียน", v.registration_expires_on], ["ใบอนุญาตขนส่ง", v.permit_expires_on]].filter(([, d]) => d && d <= soon).map(([l, d]) => ({ plate: v.license_plate, l, d }))).sort((a, b) => (a.d < b.d ? -1 : 1));
  const none = live.filter((v) => !v.insurance_expires_on || !v.registration_expires_on);
  el.innerHTML = !due.length && !none.length ? "" : `<div class="item-card" style="border-left:4px solid ${due.some((x) => x.d < today) ? "#b42318" : "#b54708"}; margin-bottom:12px;"><div class="row"><span class="title">เอกสารรถที่ต้องดู</span></div>
    ${due.slice(0, 10).map((x) => `<div class="detail-line">${escapeHtml(x.plate)}: ${x.l} ${x.d < today ? `<strong style="color:#b42318;">หมดอายุแล้ว ${thaiDateOnly(x.d)}</strong>` : `จะหมด ${thaiDateOnly(x.d)}`}</div>`).join("")}${due.length > 10 ? `<div class="detail-line muted">และอีก ${due.length - 10} รายการ</div>` : ""}
    ${none.length ? `<div class="detail-line muted">ยังไม่กรอกวันหมดประกันหรือภาษี ${none.length} คัน: ${none.slice(0, 6).map((v) => escapeHtml(v.license_plate)).join(", ")}${none.length > 6 ? " …" : ""}</div>` : ""}</div>`;
}

async function loadVehicles() {
  const el = document.getElementById("vehicleListSection");
  try {
    const vehicles = await AgroLinkLogisticsAPI.get("/logistics/vehicles");
    vehicleCache = vehicles;
    el.innerHTML = vehicles.length === 0
      ? `<div class="empty-state">ยังไม่มีรถในทะเบียน — เพิ่มคันแรกได้ด้านบน</div>`
      : vehicles.map(vehicleCard).join("");
    renderExpiryNotice(vehicles);
    const select = document.getElementById("emptyLegVehicleSelect");
    if (select) select.innerHTML = vehicleSelectOptionsHtml(vehicles);
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดทะเบียนรถไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

function setVehicleForm(v) {
  const x = v || {};
  const set = (id, val) => { document.getElementById(id).value = val == null ? "" : val; };
  set("vehicleEditId", x.carrier_vehicle_id || "");
  set("vehicleTypeSelect", x.vehicle_type || "Truck");
  set("vehiclePlateInput", x.license_plate); set("vehicleCapacityInput", x.capacity_ton == null ? "" : Number(x.capacity_ton));
  set("vehicleWheelSelect", x.wheel_class || ""); set("vehicleGvwInput", x.gvw_tons == null ? "" : Number(x.gvw_tons));
  set("vehicleProvinceInput", x.plate_province); set("vehicleInsuranceInput", x.insurance_expires_on);
  document.getElementById("vehicleReeferInput").checked = Boolean(x.is_refrigerated);
  set("vehicleTempMinInput", x.temp_min_c == null ? "" : Number(x.temp_min_c)); set("vehicleTempMaxInput", x.temp_max_c == null ? "" : Number(x.temp_max_c)); set("vehiclePermitInput", x.permit_expires_on);
  set("vehicleRegExpInput", x.registration_expires_on); set("vehicleBodySelect", x.body_type || ""); set("vehicleCouplingSelect", x.coupling || ""); syncCoupling();
  set("vehicleVolumeInput", x.volume_cbm == null ? "" : Number(x.volume_cbm)); set("vehicleLengthInput", x.cargo_length_m == null ? "" : Number(x.cargo_length_m));
  document.getElementById("vehicleAddBtn").textContent = x.carrier_vehicle_id ? "บันทึกการแก้ไขรถ" : "เพิ่มรถ";
  document.getElementById("vehicleCancelEditBtn").style.display = x.carrier_vehicle_id ? "" : "none"; // .btn ตั้ง display เอง ใช้ hidden ไม่ได้
}
function syncCoupling() { document.getElementById("vehicleTempField").style.display = document.getElementById("vehicleReeferInput").checked ? "" : "none"; const on = document.getElementById("vehicleBodySelect").value === "tractor"; document.getElementById("vehicleCouplingField").style.display = on ? "" : "none"; if (on && !document.getElementById("vehicleWheelSelect").value) document.getElementById("vehicleWheelSelect").value = "trailer"; }
document.getElementById("vehicleBodySelect").addEventListener("change", syncCoupling);
document.getElementById("vehicleReeferInput").addEventListener("change", syncCoupling);
document.getElementById("vehicleCancelEditBtn").addEventListener("click", () => setVehicleForm(null));

document.getElementById("vehicleAddBtn").addEventListener("click", async () => {
  const plate = document.getElementById("vehiclePlateInput").value.trim();
  if (!plate) {
    toast("กรุณากรอกทะเบียนรถ", true);
    return;
  }
  const num = (id) => { const v = document.getElementById(id).value; return v ? Number(v) : null; };
  const editId = document.getElementById("vehicleEditId").value;
  const body = {
    vehicle_type: document.getElementById("vehicleTypeSelect").value,
    license_plate: plate,
    capacity_ton: num("vehicleCapacityInput"),
    wheel_class: document.getElementById("vehicleWheelSelect").value || null,
    gvw_tons: num("vehicleGvwInput"),
    plate_province: document.getElementById("vehicleProvinceInput").value.trim() || null,
    insurance_expires_on: document.getElementById("vehicleInsuranceInput").value || null,
    is_refrigerated: document.getElementById("vehicleReeferInput").checked,
    registration_expires_on: document.getElementById("vehicleRegExpInput").value || null, body_type: document.getElementById("vehicleBodySelect").value || null, coupling: document.getElementById("vehicleCouplingSelect").value || null,
    volume_cbm: num("vehicleVolumeInput"), cargo_length_m: num("vehicleLengthInput"),
    temp_min_c: document.getElementById("vehicleReeferInput").checked ? num("vehicleTempMinInput") : null, temp_max_c: document.getElementById("vehicleReeferInput").checked ? num("vehicleTempMaxInput") : null, permit_expires_on: document.getElementById("vehiclePermitInput").value || null,
  };
  const btn = document.getElementById("vehicleAddBtn");
  btn.disabled = true;
  try {
    if (editId) await AgroLinkLogisticsAPI.put(`/logistics/vehicles/${editId}`, body);
    else await AgroLinkLogisticsAPI.post("/logistics/vehicles", body);
    toast(editId ? "บันทึกข้อมูลรถแล้ว" : "เพิ่มรถในทะเบียนเรียบร้อยแล้ว");
    setVehicleForm(null);
    // ฟอร์มวางแผนเที่ยวรถของงานประมูลรวมออเดอร์ใช้ทะเบียนรถนี้
    await Promise.all([loadVehicles(), refreshLogisticsSummary(), loadGroupBuyTransport()]);
  } catch (err) {
    toast("บันทึกรถไม่สำเร็จ: " + fleetErr(err), true);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("vehicleListSection").addEventListener("click", async (e) => {
  const edit = e.target.closest("[data-vehicle-edit]");
  if (edit) {
    setVehicleForm(vehicleCache.find((v) => v.carrier_vehicle_id === edit.dataset.vehicleEdit));
    document.getElementById("vehicleForm").scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  const btn = e.target.closest("[data-vehicle-toggle-status]");
  if (!btn) return;
  const vehicleId = btn.dataset.vehicleToggleStatus;
  const newStatus = btn.dataset.currentStatus === "active" ? "inactive" : "active";
  btn.disabled = true;
  try {
    await AgroLinkLogisticsAPI.post(`/logistics/vehicles/${vehicleId}/status`, { status: newStatus });
    toast("อัปเดตสถานะรถเรียบร้อยแล้ว");
    await Promise.all([loadVehicles(), refreshLogisticsSummary()]);
  } catch (err) {
    toast("อัปเดตสถานะไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------- ทะเบียนคนขับ (/logistics/drivers)
let driverCache = [];
function driverCard(d) {
  const active = d.status === "active";
  const expired = d.license_expires_on < todayYmd();
  return `
    <div class="item-card">
      <div class="row"><span class="title">${escapeHtml(d.full_name)}</span>
        <span class="badge ${active ? "status-active" : "status-declined"}">${active ? "ใช้งานอยู่" : "ปิดใช้งาน"}</span></div>
      <div class="detail-line">โทร ${escapeHtml(d.phone)} · ใบขับขี่ ${escapeHtml(d.license_no)}${d.license_class ? ` (${escapeHtml(d.license_class)})` : ""}</div>
      <div class="detail-line ${expired ? "" : "muted"}">หมดอายุ ${thaiDateOnly(d.license_expires_on)}${expired ? ' <strong style="color:#b42318;">— หมดอายุแล้ว วางแผนเที่ยวรถไม่ได้</strong>' : ""}</div>
      <div class="action-row">
        <button type="button" class="btn btn-ghost btn-sm" data-driver-edit="${d.driver_id}">แก้ไข</button>
        ${active ? `<button type="button" class="btn btn-ghost btn-sm" data-driver-link="${d.driver_id}">📱 ลิงก์คนขับ (ทุกงาน)</button>` : ""}
        <button type="button" class="btn btn-ghost btn-sm" data-driver-toggle="${d.driver_id}" data-current-status="${d.status}">${active ? "ปิดใช้งาน" : "เปิดใช้งานอีกครั้ง"}</button>
      </div>
    </div>`;
}
async function loadDrivers() {
  const el = document.getElementById("driverListSection");
  try {
    driverCache = await AgroLinkLogisticsAPI.get("/logistics/drivers");
    el.innerHTML = driverCache.length ? driverCache.map(driverCard).join("") : `<div class="empty-state">ยังไม่มีคนขับในทะเบียน</div>`;
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดทะเบียนคนขับไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}
function setDriverForm(d) {
  const x = d || {};
  const set = (id, val) => { document.getElementById(id).value = val == null ? "" : val; };
  set("driverEditId", x.driver_id || ""); set("driverNameInput", x.full_name); set("driverPhoneInput", x.phone);
  set("driverLicenseInput", x.license_no); set("driverLicenseClassInput", x.license_class); set("driverLicenseExpiryInput", x.license_expires_on);
  document.getElementById("driverSaveBtn").textContent = x.driver_id ? "บันทึกการแก้ไขคนขับ" : "เพิ่มคนขับ";
  document.getElementById("driverCancelEditBtn").style.display = x.driver_id ? "" : "none";
}
document.getElementById("driverCancelEditBtn").addEventListener("click", () => setDriverForm(null));
document.getElementById("driverSaveBtn").addEventListener("click", async () => {
  const val = (id) => document.getElementById(id).value.trim();
  const editId = val("driverEditId");
  const body = {
    full_name: val("driverNameInput"), phone: val("driverPhoneInput"), license_no: val("driverLicenseInput"),
    license_class: val("driverLicenseClassInput") || null, license_expires_on: val("driverLicenseExpiryInput"),
  };
  const btn = document.getElementById("driverSaveBtn");
  btn.disabled = true;
  try {
    if (editId) await AgroLinkLogisticsAPI.put(`/logistics/drivers/${editId}`, body);
    else await AgroLinkLogisticsAPI.post("/logistics/drivers", body);
    toast(editId ? "บันทึกข้อมูลคนขับแล้ว" : "เพิ่มคนขับแล้ว");
    setDriverForm(null);
    await Promise.all([loadDrivers(), loadGroupBuyTransport()]);
  } catch (err) {
    toast("บันทึกคนขับไม่สำเร็จ: " + fleetErr(err), true);
  } finally {
    btn.disabled = false;
  }
});
document.getElementById("driverListSection").addEventListener("click", async (e) => {
  // ช่วง 5: ลิงก์เดียวเห็นทุกงานของคนขับ (ออกใหม่ = ลิงก์เดิมใช้ไม่ได้) — แสดงครั้งเดียว
  const lk = e.target.closest("[data-driver-link]");
  if (lk) {
    if (!window.confirm("ออกลิงก์คนขับ ใช้ได้ 30 วัน เห็นทุกงานที่จัดให้คนขับคนนี้ — ถ้าเคยออกไว้ ลิงก์เดิมจะใช้ไม่ได้ทันที")) return;
    try {
      const r = await AgroLinkLogisticsAPI.post(`/logistics/drivers/${lk.dataset.driverLink}/work-link`, {}); const url = new URL(`../driver-work.html#t=${r.token}`, window.location.href).href; const msg = `งานขนส่งของคุณ${r.driver_name} — เปิดลิงก์นี้เพื่อดูงาน นำทาง ถ่ายรูปหลักฐาน และแจ้งเหตุ: ${url}`;
      const box = document.createElement("div"); box.className = "detail-line"; box.style.cssText = "background:#fffbea; border:1px solid #f2c94c; border-radius:8px; padding:10px; margin-top:8px; overflow-wrap:anywhere;";
      box.innerHTML = `<strong>ลิงก์ของ ${escapeHtml(r.driver_name)}</strong> (แสดงครั้งเดียว)<br><code style="user-select:all;">${escapeHtml(url)}</code><div class="action-row"><a class="btn btn-ghost btn-sm" href="https://line.me/R/msg/text/?${encodeURIComponent(msg)}" target="_blank" rel="noopener">ส่งทาง LINE</a><a class="btn btn-ghost btn-sm" href="sms:${escapeHtml(r.phone)}?body=${encodeURIComponent(msg)}">SMS</a></div>`;
      lk.closest(".item-card").appendChild(box); toast("ออกลิงก์แล้ว");
    } catch (err) { toast((err.body && err.body.error === "staff_permission_denied") ? "บทบาทของท่านออกลิงก์ไม่ได้" : "ออกลิงก์ไม่สำเร็จ", true); }
    return;
  }
  const edit = e.target.closest("[data-driver-edit]");
  const tog = e.target.closest("[data-driver-toggle]");
  if (edit) { setDriverForm(driverCache.find((d) => d.driver_id === edit.dataset.driverEdit)); return; }
  if (!tog) return;
  tog.disabled = true;
  try {
    await AgroLinkLogisticsAPI.post(`/logistics/drivers/${tog.dataset.driverToggle}/status`, { status: tog.dataset.currentStatus === "active" ? "inactive" : "active" });
    await Promise.all([loadDrivers(), loadGroupBuyTransport()]);
  } catch (err) {
    toast("ไม่สำเร็จ: " + fleetErr(err), true);
    tog.disabled = false;
  }
});

async function refreshLogisticsSummary() {
  try {
    const d = await AgroLinkLogisticsAPI.get("/logistics/dashboard");
    renderSummary(d);
  } catch (err) {
    // ภาพรวมโหลดสำเร็จมาแล้วอย่างน้อยหนึ่งครั้งกว่าจะมาถึงจุดนี้ได้ — ความล้มเหลว
    // ชั่วคราวตอนรีเฟรชไม่คุ้มที่จะไปรบกวนผู้ใช้
  }
}

// =============================================================================
// พื้นที่ให้บริการ (จังหวัด/อำเภอ) — เหมือนกับ frontend/machinery/js/dashboard.js
// ทุกประการ เพียงแค่เปลี่ยนไปเรียก /logistics/service-area (ดูคอมเมนต์ของ route
// นั้นใน backend/src/routes/logistics.js — partner.vendor_profile.
// service_regions เป็นคอลัมน์กลางที่ทุกองค์กรมีอยู่แล้ว ไม่ใช่คอลัมน์เฉพาะพอร์ทัลเครื่องจักรกล)
// =============================================================================
function serviceRegionsCheckboxesHtml(selected) {
  const selectedSet = new Set(selected || []);
  const districtsByProvince = {};
  TH_DISTRICTS.forEach(([code, name, provinceCode]) => {
    if (!districtsByProvince[provinceCode]) districtsByProvince[provinceCode] = [];
    districtsByProvince[provinceCode].push([code, name]);
  });
  return TH_PROVINCES.map(([provinceCode, provinceName]) => {
    const districts = districtsByProvince[provinceCode] || [];
    const districtCheckboxesHtml = districts.map(([code, name]) => `
      <label style="display:inline-flex; align-items:center; gap:6px; width:45%; min-width:130px; margin:0 0 6px; font-size:12px; font-weight:400; vertical-align:top;">
        <input type="checkbox" value="${code}" ${selectedSet.has(code) ? "checked" : ""} />
        ${escapeHtml(name)}
      </label>
    `).join("");
    return `
      <details style="margin-bottom:4px; border-bottom:1px solid #eee; padding-bottom:4px;">
        <summary style="cursor:pointer; display:flex; align-items:center; gap:6px; font-size:13px; font-weight:600; padding:4px 0;">
          <input type="checkbox" value="${provinceCode}" ${selectedSet.has(provinceCode) ? "checked" : ""} onclick="event.stopPropagation()" />
          <span>${escapeHtml(provinceName)}</span>
          ${districts.length ? `<span style="font-weight:400; color:#888; font-size:11px;">(${districts.length} อำเภอ)</span>` : ""}
        </summary>
        ${districts.length ? `<div style="padding:4px 0 4px 24px;">${districtCheckboxesHtml}</div>` : ""}
      </details>
    `;
  }).join("");
}

async function loadServiceRegions() {
  const el = document.getElementById("serviceRegionsCheckboxes");
  try {
    const { service_regions: regions } = await AgroLinkLogisticsAPI.get("/logistics/service-area");
    el.innerHTML = serviceRegionsCheckboxesHtml(regions);
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดพื้นที่ให้บริการไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("serviceRegionsSaveBtn").addEventListener("click", async () => {
  const checked = Array.from(
    document.querySelectorAll('#serviceRegionsCheckboxes input[type="checkbox"]:checked'),
  ).map((cb) => cb.value);
  const btn = document.getElementById("serviceRegionsSaveBtn");
  btn.disabled = true;
  try {
    await AgroLinkLogisticsAPI.put("/logistics/service-area", { service_regions: checked });
    toast("บันทึกพื้นที่ให้บริการเรียบร้อยแล้ว");
  } catch (err) {
    toast("บันทึกไม่สำเร็จ: " + err.message, true);
  } finally {
    btn.disabled = false;
  }
});

// =============================================================================
// ประกาศงานขนส่ง / เสนอราคา — ใช้ตลาดกลาง RFQ ที่มีอยู่แล้วร่วมกับพอร์ทัลอื่น
// (backend/src/routes/procurement.js, หมวดหมู่ใหม่ 'logistics_transport' —
// ดู grant_logistics_marketplace.sql). ไม่มี origin/destination เป็นคอลัมน์
// แยกใน procurement.rfq จึงรวมไว้ในหัวข้อประกาศ (title) แทน เพื่อไม่ต้องแก้ไข
// schema ของตลาดกลางที่ใช้ร่วมกับพอร์ทัลอื่นๆ
// =============================================================================
const RFQ_STATUS_LABEL_TH = { open: "เปิดรับใบเสนอราคา", awarded: "ตกลงแล้ว (จองแล้ว)", cancelled: "ยกเลิกแล้ว", closed: "ปิดแล้ว" };
const RFQ_STATUS_BADGE_CLASS = { open: "status-active", awarded: "status-approved", cancelled: "status-declined", closed: "status-pending" };
const RFQ_QUOTE_STATUS_LABEL_TH = { submitted: "รอผลพิจารณา", accepted: "ได้รับเลือก (จองแล้ว)", rejected: "ไม่ได้รับเลือก", withdrawn: "ถอนแล้ว" };
const RFQ_QUOTE_STATUS_BADGE_CLASS = { submitted: "status-pending", accepted: "status-approved", rejected: "status-declined", withdrawn: "status-declined" };

function rfqMoney(n) { return Number(n).toLocaleString("th-TH", { minimumFractionDigits: 2 }); }
function rfqDateOnly(iso) {
  if (!iso) return "-";
  return new Date(iso).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" });
}
function rfqMetaLine(r) {
  const parts = [];
  if (r.quantity) parts.push(`น้ำหนัก ${rfqMoney(r.quantity)} ${escapeHtml(r.quantity_unit || "ตัน")}`);
  if (r.target_price) parts.push(`ราคาเป้าหมาย ${rfqMoney(r.target_price)} บาท`);
  if (r.delivery_location) parts.push(`ปลายทาง ${escapeHtml(r.delivery_location)}`);
  if (r.needed_by_date) parts.push(`ต้องการภายใน ${rfqDateOnly(r.needed_by_date)}`);
  return parts.join(" · ");
}

let rfqMineCache = [];

function rfqQuoteRow(q, rfqId, rfqStatus) {
  const badgeClass = RFQ_QUOTE_STATUS_BADGE_CLASS[q.status] || "status-pending";
  const canAccept = q.status === "submitted" && rfqStatus === "open";
  return `
    <div class="item-card" style="margin-top:8px;" data-quote-id="${q.quote_id}">
      <div class="row">
        <span class="title">${escapeHtml(q.responder_org_name)}</span>
        <span class="badge ${badgeClass}">${escapeHtml(RFQ_QUOTE_STATUS_LABEL_TH[q.status] || q.status)}</span>
      </div>
      <div class="detail-line" style="font-weight:700; color:var(--green-900);">
        ${rfqMoney(q.quoted_price)} ${escapeHtml(q.price_unit)}${q.quoted_quantity ? ` · น้ำหนัก ${rfqMoney(q.quoted_quantity)} ตัน` : ""}
      </div>
      ${q.message ? `<div class="detail-line muted">${escapeHtml(q.message)}</div>` : ""}
      <div class="detail-line muted">เสนอเมื่อ ${thaiDate(q.submitted_at)}</div>
      ${canAccept ? `
        <div class="action-row">
          <button type="button" class="btn btn-approve btn-sm" data-rfq-accept-quote="${q.quote_id}" data-rfq-accept-rfq="${rfqId}">ยอมรับ (ยืนยันการจอง)</button>
        </div>
      ` : ""}
    </div>
  `;
}

function rfqMineCard(r) {
  const badgeClass = RFQ_STATUS_BADGE_CLASS[r.status] || "status-pending";
  return `
    <div class="item-card" data-rfq-id="${r.rfq_id}">
      <div class="row"><span class="title">${escapeHtml(r.title)}</span><span class="badge ${badgeClass}">${escapeHtml(RFQ_STATUS_LABEL_TH[r.status] || r.status)}</span></div>
      ${r.description ? `<div class="detail-line muted">${escapeHtml(r.description)}</div>` : ""}
      <div class="detail-line muted">${rfqMetaLine(r)}</div>
      <div class="detail-line muted">ประกาศเมื่อ ${thaiDate(r.created_at)}</div>
      <div class="action-row">
        <button type="button" class="btn btn-ghost btn-sm" data-rfq-toggle-quotes="${r.rfq_id}">ดูใบเสนอราคา</button>
        ${r.status === "open" ? `<button type="button" class="btn btn-decline btn-sm" data-rfq-cancel="${r.rfq_id}">ยกเลิกประกาศ</button>` : ""}
      </div>
      <div data-rfq-quotes-container="${r.rfq_id}" style="display:none;"></div>
    </div>
  `;
}

async function loadRfqMine() {
  const el = document.getElementById("rfqMineSection");
  try {
    const list = await AgroLinkLogisticsAPI.get("/procurement/rfqs/mine?category=logistics_transport");
    // /rfqs/mine ไม่รองรับ query filter บนฝั่ง backend จึงกรองซ้ำฝั่งหน้าเว็บ
    // เผื่อองค์กรนี้เคยประกาศ RFQ หมวดอื่นผ่านหน้าอื่นมาก่อน
    const filtered = list.filter((r) => r.category === "logistics_transport");
    rfqMineCache = filtered;
    el.innerHTML = filtered.length === 0
      ? `<div class="empty-state">ยังไม่มีประกาศของท่าน — ประกาศงานขนส่งแรกได้ด้านบน</div>`
      : filtered.map(rfqMineCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดประกาศของฉันไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("rfqMineSection").addEventListener("click", async (e) => {
  const toggleBtn = e.target.closest("[data-rfq-toggle-quotes]");
  const cancelBtn = e.target.closest("[data-rfq-cancel]");
  const acceptBtn = e.target.closest("[data-rfq-accept-quote]");

  if (toggleBtn) {
    const rfqId = toggleBtn.dataset.rfqToggleQuotes;
    const container = document.querySelector(`[data-rfq-quotes-container="${rfqId}"]`);
    if (!container) return;
    const isHidden = container.style.display === "none";
    if (!isHidden) {
      container.style.display = "none";
      toggleBtn.textContent = "ดูใบเสนอราคา";
      return;
    }
    container.style.display = "block";
    toggleBtn.textContent = "ซ่อนใบเสนอราคา";
    container.innerHTML = `<div class="loading-line">กำลังโหลด…</div>`;
    try {
      const quotes = await AgroLinkLogisticsAPI.get(`/procurement/rfqs/${rfqId}/quotes`);
      const rfq = rfqMineCache.find((r) => r.rfq_id === rfqId);
      const rfqStatus = rfq ? rfq.status : "open";
      container.innerHTML = quotes.length === 0
        ? `<div class="muted" style="font-size:12px; padding:8px 0;">ยังไม่มีใบเสนอราคา</div>`
        : quotes.map((q) => rfqQuoteRow(q, rfqId, rfqStatus)).join("");
    } catch (err) {
      container.innerHTML = `<div class="muted" style="font-size:12px;">โหลดใบเสนอราคาไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
    }
    return;
  }

  if (cancelBtn) {
    const rfqId = cancelBtn.dataset.rfqCancel;
    if (!confirm("ยืนยันยกเลิกประกาศนี้?")) return;
    cancelBtn.disabled = true;
    try {
      await AgroLinkLogisticsAPI.post(`/procurement/rfqs/${rfqId}/cancel`, {});
      toast("ยกเลิกประกาศเรียบร้อยแล้ว");
      await loadRfqMine();
    } catch (err) {
      toast("ยกเลิกไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
      cancelBtn.disabled = false;
    }
    return;
  }

  if (acceptBtn) {
    const quoteId = acceptBtn.dataset.rfqAcceptQuote;
    const rfqId = acceptBtn.dataset.rfqAcceptRfq;
    if (!confirm("ยืนยันยอมรับใบเสนอราคานี้? ถือเป็นการยืนยันการจองงานขนส่งนี้ ใบเสนอราคาอื่นจะถูกปฏิเสธโดยอัตโนมัติ")) return;
    acceptBtn.disabled = true;
    try {
      await AgroLinkLogisticsAPI.post(`/procurement/rfqs/${rfqId}/quotes/${quoteId}/accept`, {});
      toast("ยืนยันการจองเรียบร้อยแล้ว");
      await loadRfqMine();
    } catch (err) {
      toast("ยืนยันไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
      acceptBtn.disabled = false;
    }
  }
});

document.getElementById("rfqPostSubmitBtn").addEventListener("click", async () => {
  const origin = document.getElementById("rfqOriginInput").value.trim();
  const destination = document.getElementById("rfqDestinationInput").value.trim();
  if (!origin || !destination) {
    toast("กรุณากรอกต้นทางและปลายทาง", true);
    return;
  }
  const cargoType = document.getElementById("rfqCargoTypeSelect").value;
  const payload = {
    category: "logistics_transport",
    title: `ขนส่ง${cargoType} จาก ${origin} ไป ${destination}`,
    description: document.getElementById("rfqDescriptionInput").value.trim() || null,
    quantity: document.getElementById("rfqQuantityInput").value ? Number(document.getElementById("rfqQuantityInput").value) : null,
    quantity_unit: "ตัน",
    target_price: document.getElementById("rfqTargetPriceInput").value ? Number(document.getElementById("rfqTargetPriceInput").value) : null,
    delivery_location: destination,
    needed_by_date: document.getElementById("rfqNeededByInput").value || null,
  };
  const btn = document.getElementById("rfqPostSubmitBtn");
  btn.disabled = true;
  try {
    await AgroLinkLogisticsAPI.post("/procurement/rfqs", payload);
    toast("ประกาศงานขนส่งเรียบร้อยแล้ว");
    document.getElementById("rfqOriginInput").value = "";
    document.getElementById("rfqDestinationInput").value = "";
    document.getElementById("rfqQuantityInput").value = "";
    document.getElementById("rfqTargetPriceInput").value = "";
    document.getElementById("rfqNeededByInput").value = "";
    document.getElementById("rfqDescriptionInput").value = "";
    await loadRfqMine();
  } catch (err) {
    toast("ประกาศไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
  } finally {
    btn.disabled = false;
  }
});

function rfqBrowseCard(r) {
  const badgeClass = RFQ_STATUS_BADGE_CLASS[r.status] || "status-pending";
  const showQuoteForm = r.status === "open";
  return `
    <div class="item-card" data-rfq-id="${r.rfq_id}">
      <div class="row"><span class="title">${escapeHtml(r.title)}</span><span class="badge ${badgeClass}">${escapeHtml(RFQ_STATUS_LABEL_TH[r.status] || r.status)}</span></div>
      <div class="detail-line muted">ประกาศโดย ${escapeHtml(r.requester_name || "-")}</div>
      ${r.description ? `<div class="detail-line muted">${escapeHtml(r.description)}</div>` : ""}
      <div class="detail-line muted">${rfqMetaLine(r)}</div>
      ${showQuoteForm ? `
        <div class="action-row">
          <button type="button" class="btn btn-ghost btn-sm" data-rfq-toggle-quote-form="${r.rfq_id}">เสนอราคา</button>
        </div>
        <div data-rfq-quote-form-container="${r.rfq_id}" style="display:none; margin-top:8px;">
          <div class="form-grid">
            <div class="field"><label>ราคาที่เสนอ (บาท)</label><input type="number" min="0.01" step="0.01" data-rfq-quote-price="${r.rfq_id}" /></div>
            <div class="field"><label>หน่วยราคา</label><input type="text" data-rfq-quote-unit="${r.rfq_id}" value="บาท/เที่ยว" /></div>
            <div class="field"><label>น้ำหนักที่รับได้ (ตัน, ถ้ามี)</label><input type="number" min="0.01" step="0.01" data-rfq-quote-qty="${r.rfq_id}" /></div>
            <div class="field full"><label>ข้อความเพิ่มเติม</label><input type="text" data-rfq-quote-message="${r.rfq_id}" /></div>
          </div>
          <div class="action-row">
            <button type="button" class="btn btn-primary btn-sm" data-rfq-submit-quote="${r.rfq_id}">ส่งใบเสนอราคา</button>
          </div>
        </div>
      ` : ""}
    </div>
  `;
}

async function loadRfqBrowse() {
  const el = document.getElementById("rfqBrowseSection");
  el.innerHTML = `<div class="loading-line">กำลังโหลด…</div>`;
  try {
    const list = await AgroLinkLogisticsAPI.get("/procurement/rfqs?category=logistics_transport");
    el.innerHTML = list.length === 0
      ? `<div class="empty-state">ไม่มีงานขนส่งที่เปิดรับเสนอราคาในขณะนี้</div>`
      : list.map(rfqBrowseCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดประกาศไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("rfqBrowseSection").addEventListener("click", async (e) => {
  const toggleBtn = e.target.closest("[data-rfq-toggle-quote-form]");
  const submitBtn = e.target.closest("[data-rfq-submit-quote]");

  if (toggleBtn) {
    const rfqId = toggleBtn.dataset.rfqToggleQuoteForm;
    const container = document.querySelector(`[data-rfq-quote-form-container="${rfqId}"]`);
    if (!container) return;
    const isHidden = container.style.display === "none";
    container.style.display = isHidden ? "block" : "none";
    toggleBtn.textContent = isHidden ? "ยกเลิก" : "เสนอราคา";
    return;
  }

  if (submitBtn) {
    const rfqId = submitBtn.dataset.rfqSubmitQuote;
    const priceInput = document.querySelector(`[data-rfq-quote-price="${rfqId}"]`);
    const unitInput = document.querySelector(`[data-rfq-quote-unit="${rfqId}"]`);
    const qtyInput = document.querySelector(`[data-rfq-quote-qty="${rfqId}"]`);
    const messageInput = document.querySelector(`[data-rfq-quote-message="${rfqId}"]`);
    const price = priceInput ? Number(priceInput.value) : NaN;
    if (!Number.isFinite(price) || price <= 0) {
      toast("กรุณากรอกราคาที่เสนอให้ถูกต้อง", true);
      return;
    }
    submitBtn.disabled = true;
    try {
      await AgroLinkLogisticsAPI.post(`/procurement/rfqs/${rfqId}/quotes`, {
        quoted_price: price,
        price_unit: (unitInput && unitInput.value.trim()) || "บาท/เที่ยว",
        quoted_quantity: qtyInput && qtyInput.value ? Number(qtyInput.value) : null,
        message: messageInput && messageInput.value.trim() ? messageInput.value.trim() : null,
      });
      toast("ส่งใบเสนอราคาเรียบร้อยแล้ว");
      await loadRfqBrowse();
      await loadRfqMyQuotes();
    } catch (err) {
      toast("ส่งใบเสนอราคาไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
      submitBtn.disabled = false;
    }
  }
});

function rfqMyQuoteCard(q) {
  const badgeClass = RFQ_QUOTE_STATUS_BADGE_CLASS[q.status] || "status-pending";
  return `
    <div class="item-card" data-quote-id="${q.quote_id}">
      <div class="row"><span class="title">${escapeHtml(q.rfq_title)}</span><span class="badge ${badgeClass}">${escapeHtml(RFQ_QUOTE_STATUS_LABEL_TH[q.status] || q.status)}</span></div>
      <div class="detail-line muted">ผู้ประกาศ ${escapeHtml(q.rfq_requester_name || "-")}</div>
      <div class="detail-line" style="font-weight:700; color:var(--green-900);">
        เสนอ ${rfqMoney(q.quoted_price)} ${escapeHtml(q.price_unit)}${q.quoted_quantity ? ` · น้ำหนัก ${rfqMoney(q.quoted_quantity)} ตัน` : ""}
      </div>
      ${q.message ? `<div class="detail-line muted">${escapeHtml(q.message)}</div>` : ""}
      <div class="detail-line muted">เสนอเมื่อ ${thaiDate(q.submitted_at)}</div>
      ${q.status === "submitted" ? `
        <div class="action-row">
          <button type="button" class="btn btn-decline btn-sm" data-rfq-withdraw-quote="${q.quote_id}">ถอนใบเสนอราคา</button>
        </div>
      ` : ""}
    </div>
  `;
}

async function loadRfqMyQuotes() {
  const el = document.getElementById("rfqMyQuotesSection");
  const status = document.getElementById("rfqMyQuotesStatusFilter").value;
  try {
    const query = status ? `?status=${encodeURIComponent(status)}` : "";
    const list = await AgroLinkLogisticsAPI.get(`/procurement/quotes/mine${query}`);
    const filtered = list.filter((q) => q.rfq_category === "logistics_transport");
    el.innerHTML = filtered.length === 0
      ? `<div class="empty-state">ท่านยังไม่เคยเสนอราคางานขนส่ง</div>`
      : filtered.map(rfqMyQuoteCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดใบเสนอราคาไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("rfqMyQuotesStatusFilter").addEventListener("change", () => loadRfqMyQuotes());

document.getElementById("rfqMyQuotesSection").addEventListener("click", async (e) => {
  const withdrawBtn = e.target.closest("[data-rfq-withdraw-quote]");
  if (!withdrawBtn) return;
  const quoteId = withdrawBtn.dataset.rfqWithdrawQuote;
  if (!confirm("ยืนยันถอนใบเสนอราคานี้?")) return;
  withdrawBtn.disabled = true;
  try {
    await AgroLinkLogisticsAPI.post(`/procurement/quotes/${quoteId}/withdraw`, {});
    toast("ถอนใบเสนอราคาเรียบร้อยแล้ว");
    await loadRfqMyQuotes();
  } catch (err) {
    toast("ถอนไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
    withdrawBtn.disabled = false;
  }
});

// =============================================================================
// รถเที่ยวเปล่า (logistics.empty_leg) — ประกาศฝั่งท่านเอง + กระดานรวมของทุก
// ผู้ให้บริการ (ดู GET /logistics/empty-legs's own doc comment ใน
// backend/src/routes/logistics.js ว่าทำไม endpoint นี้เปิดให้ทุกองค์กรเรียกดูได้)
// =============================================================================
const EMPTY_LEG_STATUS_LABEL_TH = { Open: "เปิดอยู่", Booked: "จองแล้ว", Cancelled: "ยกเลิกแล้ว", Expired: "หมดอายุ" };
const EMPTY_LEG_STATUS_BADGE_CLASS = { Open: "status-active", Booked: "status-approved", Cancelled: "status-declined", Expired: "status-declined" };

function emptyLegMineCard(el) {
  const badgeClass = EMPTY_LEG_STATUS_BADGE_CLASS[el.status] || "status-pending";
  return `
    <div class="item-card" data-empty-leg-id="${el.empty_leg_id}">
      <div class="row"><span class="title">${escapeHtml(el.origin)} → ${escapeHtml(el.destination)}</span><span class="badge ${badgeClass}">${escapeHtml(EMPTY_LEG_STATUS_LABEL_TH[el.status] || el.status)}</span></div>
      <div class="detail-line">วันที่รถว่าง: ${rfqDateOnly(el.available_date)}${el.capacity_ton ? ` · รับได้ ${Number(el.capacity_ton).toLocaleString("th-TH")} ตัน` : ""}</div>
      ${el.note ? `<div class="detail-line muted">${escapeHtml(el.note)}</div>` : ""}
      ${el.status === "Open" ? `
        <div class="action-row">
          <button type="button" class="btn btn-approve btn-sm" data-empty-leg-status="${el.empty_leg_id}" data-set-status="Booked">มีผู้จองแล้ว</button>
          <button type="button" class="btn btn-decline btn-sm" data-empty-leg-status="${el.empty_leg_id}" data-set-status="Cancelled">ยกเลิกประกาศ</button>
        </div>
      ` : ""}
    </div>
  `;
}

async function loadEmptyLegMine() {
  const el = document.getElementById("emptyLegMineSection");
  try {
    const list = await AgroLinkLogisticsAPI.get("/logistics/empty-legs/mine");
    el.innerHTML = list.length === 0
      ? `<div class="empty-state">ยังไม่มีประกาศรถเที่ยวเปล่าของท่าน</div>`
      : list.map(emptyLegMineCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดรายการไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("emptyLegMineSection").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-empty-leg-status]");
  if (!btn) return;
  const emptyLegId = btn.dataset.emptyLegStatus;
  const newStatus = btn.dataset.setStatus;
  btn.disabled = true;
  try {
    await AgroLinkLogisticsAPI.post(`/logistics/empty-legs/${emptyLegId}/status`, { status: newStatus });
    toast("อัปเดตสถานะเรียบร้อยแล้ว");
    await Promise.all([loadEmptyLegMine(), loadEmptyLegBoard(), refreshLogisticsSummary()]);
  } catch (err) {
    toast("อัปเดตไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
    btn.disabled = false;
  }
});

function emptyLegBoardCard(el) {
  return `
    <div class="item-card" data-empty-leg-id="${el.empty_leg_id}">
      <div class="row"><span class="title">${escapeHtml(el.origin)} → ${escapeHtml(el.destination)}</span></div>
      <div class="detail-line muted">ผู้ให้บริการ: ${escapeHtml(el.carrier_org_name || "-")}${el.license_plate ? " · ทะเบียน " + escapeHtml(el.license_plate) : ""}</div>
      <div class="detail-line">วันที่รถว่าง: ${rfqDateOnly(el.available_date)}${el.capacity_ton ? ` · รับได้ ${Number(el.capacity_ton).toLocaleString("th-TH")} ตัน` : ""}</div>
      ${el.note ? `<div class="detail-line muted">${escapeHtml(el.note)}</div>` : ""}
      ${el.contact_phone ? `<div class="detail-line muted">ติดต่อ: ${escapeHtml(el.contact_phone)}</div>` : `<div class="detail-line muted">ติดต่อผู้ให้บริการโดยตรงนอกระบบเพื่อจอง</div>`}
    </div>
  `;
}

async function loadEmptyLegBoard() {
  const el = document.getElementById("emptyLegBoardSection");
  try {
    const list = await AgroLinkLogisticsAPI.get("/logistics/empty-legs");
    el.innerHTML = list.length === 0
      ? `<div class="empty-state">ยังไม่มีรถเที่ยวเปล่าที่เปิดอยู่ในขณะนี้</div>`
      : list.map(emptyLegBoardCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดกระดานไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("emptyLegAddBtn").addEventListener("click", async () => {
  const origin = document.getElementById("emptyLegOriginInput").value.trim();
  const destination = document.getElementById("emptyLegDestinationInput").value.trim();
  const availableDate = document.getElementById("emptyLegDateInput").value;
  if (!origin || !destination || !availableDate) {
    toast("กรุณากรอกต้นทาง ปลายทาง และวันที่รถว่าง", true);
    return;
  }
  const capacityRaw = document.getElementById("emptyLegCapacityInput").value;
  const btn = document.getElementById("emptyLegAddBtn");
  btn.disabled = true;
  try {
    await AgroLinkLogisticsAPI.post("/logistics/empty-legs", {
      carrier_vehicle_id: document.getElementById("emptyLegVehicleSelect").value || null,
      origin, destination, available_date: availableDate,
      capacity_ton: capacityRaw ? Number(capacityRaw) : null,
      note: document.getElementById("emptyLegNoteInput").value.trim() || null,
      contact_phone: document.getElementById("emptyLegPhoneInput").value.trim() || null,
    });
    toast("ประกาศรถเที่ยวเปล่าเรียบร้อยแล้ว");
    document.getElementById("emptyLegOriginInput").value = "";
    document.getElementById("emptyLegDestinationInput").value = "";
    document.getElementById("emptyLegDateInput").value = "";
    document.getElementById("emptyLegCapacityInput").value = "";
    document.getElementById("emptyLegNoteInput").value = "";
    document.getElementById("emptyLegPhoneInput").value = "";
    await Promise.all([loadEmptyLegMine(), loadEmptyLegBoard(), refreshLogisticsSummary()]);
  } catch (err) {
    toast("ประกาศไม่สำเร็จ: " + ((err.body && err.body.error) || err.message), true);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("logoutBtn").addEventListener("click", () => AgroLinkLogisticsAPI.logout());

/**
 * GET /logistics/dashboard doubles as the KYB/role gate check here — same
 * pattern as every other portal's init().
 */
async function init() {
  const session = AgroLinkLogisticsAPI.requireSessionOrRedirect();
  if (!session) return;

  try {
    const d = await AgroLinkLogisticsAPI.get("/logistics/dashboard");
    renderSummary(d);
  } catch (err) {
    if (err.message === "kyb_not_verified") {
      showKybPendingNotice(err.body.org_name, err.body.kyb_status);
      return;
    }
    if (err.message === "role_not_verified") {
      // พนักงานของสหกรณ์ (เจ้าหน้าที่ศูนย์/ผู้ดูแลคิว) ใช้พอร์ทัลนี้ได้แม้องค์กรไม่ใช่ผู้ขนส่ง
      const who = await AgroLinkLogisticsAPI.get("/logistics/whoami").catch(() => null);
      if (who && who.staff) { document.getElementById("orgName").textContent = who.org_name || "-"; document.getElementById("summarySection").innerHTML = '<div class="empty-state">เลือกเมนูด้านซ้ายเพื่อเริ่มงาน</div>'; return; }
      showRolePendingNotice(err.body.org_name, err.body.role_status);
      return;
    }
    document.getElementById("summarySection").innerHTML = `<div class="empty-state">โหลดข้อมูลภาพรวมไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
    return;
  }

  loadShipments();
  loadVehicles();
  loadDrivers();
  loadServiceRegions();
  loadRfqMine();
  loadRfqBrowse();
  loadRfqMyQuotes();
  loadEmptyLegMine();
  loadEmptyLegBoard();
  loadGroupBuyTransport();
}

// ประมูลรวมออเดอร์: ประกาศที่รับข้อเสนอค่าขนส่ง + งานที่ถูกเรียกใช้ (../js/group-buy-delivery.js)
async function loadGroupBuyTransport() {
  const annEl = document.getElementById("gbTransportAnnouncementsSection");
  const bkEl = document.getElementById("gbTransportBookingsSection");
  const feeEl = document.getElementById("gbTransportFeesSection");
  const memEl = document.getElementById("gbCarrierMembershipSection");
  // สถานะสมาชิก/ค่าสมาชิก (grant_carrier_membership.sql) — โหลดแยก เพื่อให้เห็นแม้ยังไม่ใช่สมาชิก
  AgroLinkLogisticsAPI.get("/procurement/carrier-membership/mine")
    .then((m) => {
      if (!memEl) return;
      memEl.innerHTML = AgroLinkGroupBuyUI.carrierMembershipHtml(m);
      memEl.querySelectorAll("[data-mp-card]").forEach((c) => AgroLinkGroupBuyUI.refreshMembershipTotal(c));
    })
    .catch(() => { if (memEl) memEl.innerHTML = ""; });
  const badge = document.getElementById("gbTransportBadge");
  try {
    const [list, bookings, vehicles, drivers] = await Promise.all([
      // พนักงาน (ช่วง 2) เห็นเฉพาะงานที่ได้รับแล้ว — ประกาศ/เสนอราคาเป็นของบัญชีองค์กร
      AgroLinkLogisticsAPI.get("/procurement/transport/announcements").catch((e) => { if (e.message === "staff_permission_denied") return []; throw e; }),
      AgroLinkLogisticsAPI.get("/procurement/transport/bookings"),
      AgroLinkLogisticsAPI.get("/logistics/vehicles").catch(() => []),
      AgroLinkLogisticsAPI.get("/logistics/drivers").catch(() => []),
    ]);
    // แผนเที่ยวรถใช้ทะเบียนรถ/คนขับ (../js/group-buy-shipment.js)
    if (window.AgroLinkShipmentUI) AgroLinkShipmentUI.setFleet(vehicles, drivers);
    annEl.innerHTML = AgroLinkGroupBuyUI.carrierAnnouncementsHtml(list);
    bkEl.innerHTML = AgroLinkGroupBuyUI.carrierBookingsHtml(bookings);
    // ค่าธรรมเนียมขนส่ง (grant_platform_fee_auto.sql) — ยังไม่ได้รัน migration = ซ่อน
    AgroLinkLogisticsAPI.get("/procurement/transport-fees/mine")
      .then((fees) => { if (feeEl) feeEl.innerHTML = AgroLinkGroupBuyUI.transportFeesHtml(fees); })
      .catch(() => { if (feeEl) feeEl.innerHTML = ""; });
    const pending = list.filter((a) => !a.my_offer || a.my_offer.status !== "active").length
      + bookings.filter((b) => b.status === "requested").length;
    badge.textContent = pending ? `${pending} ใหม่` : "";
    badge.style.display = pending ? "" : "none";
  } catch (err) {
    const msg = err.message === "not_transport_member"
      ? "ส่วนนี้สำหรับผู้ให้บริการขนส่งที่เป็นสมาชิก (ผ่าน KYB และได้รับการยืนยันบทบาทผู้ให้บริการขนส่งทางบก) — ติดต่อทีม AgroLink"
      : err.message === "transport_membership_required"
        ? "สมาชิกภาพยังไม่เปิดใช้/หมดอายุ — แจ้งโอนค่าสมาชิกด้านบน เพื่อเห็นประกาศและเสนอค่าขนส่งงานใหม่ · งานที่ได้รับแล้วยังทำต่อได้"
        : `โหลดไม่สำเร็จ: ${escapeHtml(err.message)}`;
    annEl.innerHTML = `<div class="empty-state">${msg}</div>`;
    bkEl.innerHTML = "";
    if (feeEl) feeEl.innerHTML = "";
  }
}
AgroLinkGroupBuyUI.bind(document.querySelector('[data-page-content="gb-transport"]'), {
  api: AgroLinkLogisticsAPI, toast, reload: loadGroupBuyTransport,
});
if (window.AgroLinkShipmentUI) {
  AgroLinkShipmentUI.bind(document.getElementById("gbTransportBookingsSection"), {
    api: AgroLinkLogisticsAPI, toast, reload: loadGroupBuyTransport,
  });
}

init();
