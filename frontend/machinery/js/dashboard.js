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

// ---------- พื้นที่ให้บริการ (จังหวัด/อำเภอ) ----------
// See GET/PUT /machinery/service-regions (backend/src/routes/
// machinery.js, added 2026-08-29) — same shape as GET/PUT /inputsupplier/
// service-regions, which this section directly mirrors. service_regions
// is partner.vendor_profile's text[] holding a free mix of two kinds of
// entries: a bare ISO 3166-2:TH province code (frontend/js/provinces.js's
// TH_PROVINCES, e.g. "TH-50" — serves the WHOLE province) or a
// province-qualified district code (frontend/js/districts.js's
// TH_DISTRICTS, e.g. "TH-50-01" — serves only that ONE district; see
// that file's doc comment for the important caveat that the district
// list/code scheme was compiled from general knowledge, not a
// live-verified government source). An empty array means "no
// restriction declared" — GET /farmer/machinery-providers treats that as
// "serves every province" (see that route's own doc comment), so an org
// that never touches this section keeps working exactly as before.
// Checking a province and checking one of its districts are independent
// — neither implies nor requires the other.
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
    const { service_regions: regions } = await AgroLinkMachineryAPI.get("/machinery/service-regions");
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
    await AgroLinkMachineryAPI.put("/machinery/service-regions", { service_regions: checked });
    toast("บันทึกพื้นที่ให้บริการเรียบร้อยแล้ว");
  } catch (err) {
    toast("บันทึกไม่สำเร็จ: " + err.message, true);
  } finally {
    btn.disabled = false;
  }
});

// node-pg returns a plain `date` column (preferred_date has no time
// component) as a full ISO timestamp string once JSON-serialized (e.g.
// "2026-09-01T00:00:00.000Z") — this trims it back to just the date so the
// card doesn't show a confusing midnight-UTC timestamp for a date-only field.
function dateOnly(value) {
  if (!value) return "-";
  return String(value).slice(0, 10);
}

// Kept covering the four legacy machine-type values even though new orgs
// only ever get 'MachineryService' now (2026-08-17 consolidation, see
// src/routes/machinery.js's MACHINERY_ORG_TYPES comment) — d.service_types
// (below) reflects whichever role_type row(s) THIS org actually holds, and
// an org that requested one of the four before the consolidation still has
// that exact row, unmigrated by design.
const SERVICE_TYPE_LABEL_TH = {
  MachineryService: "ผู้ให้บริการเครื่องจักรกล",
  TractorService: "บริการรถไถ",
  DroneService: "บริการโดรน/ฉีดพ่นสารเคมี",
  HarvesterService: "บริการรถเกี่ยวข้าว",
  TruckService: "บริการรถบรรทุก",
  DryingYardService: "บริการลานตากข้าว",
};

/**
 * Replaces the whole dashboard body with a "your KYB application is under
 * review" notice — same shape/reasoning as every other portal's own copy
 * (see inputsupplier/js/dashboard.js's showKybPendingNotice doc comment).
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
        เมื่อได้รับการอนุมัติแล้ว ท่านจะสามารถตั้งราคาค่าบริการและลงรูปภาพได้เต็มรูปแบบ —
        ลองเข้าสู่ระบบใหม่อีกครั้งในภายหลัง หรือรีเฟรชหน้านี้
      </div>
    </div>
  `;
}

/**
 * Same shape as inputsupplier/js/dashboard.js's showRolePendingNotice — the
 * org has cleared entity KYB but doesn't (yet) hold a Verified role from any
 * of the five machinery/drying-yard org_types this portal unifies. The
 * backend reports role_type as the generic 'machinery' here (not a specific
 * org_type), since holding ANY ONE of the five is enough — see
 * requireMachineryOrg's doc comment in src/routes/machinery.js.
 */
function showRolePendingNotice(orgName, roleStatus) {
  document.getElementById("orgName").textContent = orgName || "-";
  const body = !roleStatus
    ? {
        title: "องค์กรของท่านยังไม่มีบทบาทผู้ให้บริการเครื่องจักรกล",
        detail: "หากต้องการเปิดใช้งานพอร์ทัลนี้ ท่านสามารถส่งคำขอเพิ่มบทบาทได้จากหน้า \"จัดการบทบาทธุรกิจ\" (เลือกได้จากบริการรถไถ โดรน/ฉีดพ่นสารเคมี รถเกี่ยวข้าว หรือรถบรรทุก — บริการลานตากข้าวแยกไปที่พอร์ทัลผู้ให้บริการลานตาก/โกดังและไซโลแล้ว)",
      }
    : roleStatus === "Rejected"
    ? { title: "คำขอบทบาทผู้ให้บริการเครื่องจักรกลของท่านถูกปฏิเสธ", detail: "กรุณาติดต่อเจ้าหน้าที่ผู้ดูแลระบบสำหรับข้อมูลเพิ่มเติม" }
    : { title: "คำขอบทบาทผู้ให้บริการเครื่องจักรกลของท่านอยู่ระหว่างการตรวจสอบ", detail: "เจ้าหน้าที่ผู้ดูแลระบบ (Platform Ops) กำลังตรวจสอบคำขอนี้ — ลองรีเฟรชหน้านี้อีกครั้งภายหลัง" };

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
  savedPhone = d.farmer_phone || savedPhone;
  document.getElementById("orgName").textContent = d.org_name || "-";
  const serviceTypesLabel = (d.service_types || []).map((t) => SERVICE_TYPE_LABEL_TH[t] || t).join(", ") || "-";
  document.getElementById("summarySection").innerHTML = `
    <div class="stat-card"><div class="label">สถานะ KYB</div><div class="value" style="font-size:16px;">${escapeHtml(d.kyb_status)}</div></div>
    <div class="stat-card"><div class="label">บทบาทที่ผ่านการตรวจสอบ</div><div class="value" style="font-size:14px;">${escapeHtml(serviceTypesLabel)}</div></div>
    <div class="stat-card"><div class="label">รายการที่ตั้งราคาแล้ว</div><div class="value">${d.priced_items_count} / ${d.total_rate_card_items}</div></div>
    <div class="stat-card"><div class="label">รูปภาพที่อัปโหลด</div><div class="value">${d.photo_count}</div></div>
    <div class="stat-card"><div class="label">คำขอจองที่รอดำเนินการ</div><div class="value">${d.pending_bookings_count || 0}</div></div>
  `;
}

// ---------- คำขอจองบริการ ----------
const BOOKING_STATUS_LABEL_TH = {
  Requested: "รอการยืนยัน",
  Accepted: "รับจองแล้ว",
  Declined: "ปฏิเสธแล้ว",
  Cancelled: "ยกเลิกแล้ว",
  Completed: "งานเสร็จแล้ว",
};
const BOOKING_STATUS_BADGE_CLASS = {
  Requested: "status-pending",
  Accepted: "status-active",
  Declined: "status-declined",
  Cancelled: "status-declined",
  Completed: "status-active",
};

const thDay = (v) => new Date(`${String(v).slice(0, 10)}T12:00:00Z`).toLocaleDateString("th-TH", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
let savedPhone = "";   // เบอร์ที่ให้เกษตรกรโทร ใช้ครั้งล่าสุด (GET /machinery/dashboard)
function bookingCard(b) {
  const badgeClass = BOOKING_STATUS_BADGE_CLASS[b.status] || "status-pending";
  const badge = `<span class="badge ${badgeClass}">${escapeHtml(BOOKING_STATUS_LABEL_TH[b.status] || b.status)}</span>`;

  let actions = "";
  if (b.status === "Requested") {
    actions = `
      ${b.provider_phone !== undefined ? `<label class="detail-line" style="display:block; margin-top:8px; font-weight:600;">เบอร์ที่ให้เกษตรกรโทร
        <input type="tel" inputmode="tel" maxlength="16" class="reject-reason-input" style="display:block; width:100%; max-width:240px; min-height:44px; padding:8px 12px; margin-top:4px; font:inherit; border:1px solid var(--gray-300); border-radius:10px;" data-accept-phone-for="${b.booking_id}" value="${escapeHtml(savedPhone).replace(/"/g, "&quot;")}" placeholder="เช่น 0812345678" /></label>` : ""}
      <div class="action-row">
        <button type="button" class="btn btn-approve btn-sm" data-accept-booking="${b.booking_id}">รับจอง</button>
      </div>
      <div class="action-row">
        <input type="text" class="reject-reason-input" data-decline-reason-for="${b.booking_id}" placeholder="เหตุผลการปฏิเสธ (ไม่บังคับ)" />
        <button type="button" class="btn btn-decline btn-sm" data-decline-booking="${b.booking_id}">ปฏิเสธ</button>
      </div>
    `;
  }
  // T2: รับจองแล้ว → บันทึกงานเสร็จ + ค่าบริการที่เก็บจริง (ออกยอดค่าธรรมเนียมการใช้แพลตฟอร์ม)
  if (b.status === "Accepted") {
    actions = `
      <div class="action-row" style="flex-wrap:wrap;">
        <input type="number" min="1" step="0.01" class="reject-reason-input" style="max-width:150px;" data-complete-amount-for="${b.booking_id}" placeholder="ค่าบริการจริง (บาท)" />
        <input type="date" class="reject-reason-input" style="max-width:160px;" data-complete-date-for="${b.booking_id}" value="${todayBkk()}" max="${todayBkk()}" />
        <input type="text" class="reject-reason-input" data-complete-note-for="${b.booking_id}" maxlength="500" placeholder="หมายเหตุ (ไม่บังคับ)" />
        <button type="button" class="btn btn-approve btn-sm" data-complete-booking="${b.booking_id}">บันทึกงานเสร็จ</button>
      </div>
    `;
  }
  const money = (v) => Number(v || 0).toLocaleString("th-TH", { minimumFractionDigits: 2 });
  const coopLine = b.coop_name ? `<div class="detail-line">🤝 ${b.booked_by === "coop" ? "สหกรณ์จองให้สมาชิก" : "สมาชิกของ"}: ${escapeHtml(b.coop_name)}</div>` : "";
  const doneLine = b.status === "Completed"
    ? `<div class="detail-line">ค่าบริการที่เก็บจริง <strong>${money(b.completed_amount)}</strong> บาท · เสร็จ ${escapeHtml(dateOnly(b.completed_on))}${b.fee_charge_no ? ` · ค่าธรรมเนียม ${Number(b.fee_percent)}% = ${money(b.fee_amount)} บาท (${escapeHtml(FEE_STATUS_TH[b.fee_status] || b.fee_status)})` : ""}</div>`
    : "";

  return `
    <div class="item-card" data-booking-id="${b.booking_id}">
      <div class="row"><span class="title">${escapeHtml(b.farmer_name)} — ${escapeHtml(b.label_th)}</span>${badge}</div>
      <div class="detail-line">วันที่ต้องการใช้บริการ: <strong>${escapeHtml(thDay(b.preferred_date))}</strong>${b.quantity_note ? " · ปริมาณโดยประมาณ: " + escapeHtml(b.quantity_note) : ""}</div>
      <div class="detail-line muted">ราคา: ${Number(b.unit_price).toLocaleString("th-TH", { minimumFractionDigits: 2 })} ${escapeHtml(b.price_unit || "")}${b.est_total ? ` · <strong>ประมาณ ${Number(b.est_total).toLocaleString("th-TH", { maximumFractionDigits: 2 })} บาท</strong>` : ""}</div>
      ${b.place_note ? `<div class="detail-line">จุดสังเกต: ${escapeHtml(b.place_note)}</div>` : ""}
      ${b.place_lat ? `<div class="detail-line"><a href="https://www.google.com/maps/dir/?api=1&amp;destination=${Number(b.place_lat)},${Number(b.place_lng)}" target="_blank" rel="noopener" style="color:var(--green-700); font-weight:600;">📍 เปิดแผนที่ไปแปลง</a></div>` : ""}
      ${b.farmer_note ? `<div class="detail-line muted">หมายเหตุจากเกษตรกร: ${escapeHtml(b.farmer_note)}</div>` : ""}
      <div class="detail-line muted">โทร: ${b.farmer_phone ? `<a href="tel:${escapeHtml(b.farmer_phone)}">${escapeHtml(b.farmer_phone)}</a>` : "-"}</div>
      ${b.decided_reason ? `<div class="detail-line muted">เหตุผล: ${escapeHtml(b.decided_reason)}</div>` : ""}
      <div class="detail-line muted">ขอจองเมื่อ ${thaiDate(b.requested_at)}</div>
      ${coopLine}${doneLine}
      ${actions}
    </div>
  `;
}

const FEE_STATUS_TH = { due: "รอชำระ", reported: "แจ้งโอนแล้ว รอทีมงานยืนยัน", paid: "ชำระแล้ว", waived: "ยกเว้น" };
const FEE_ERR_TH = {
  invalid_amount: "กรอกค่าบริการที่เก็บจริง (มากกว่า 0)", invalid_completed_on: "วันที่ทำงานเสร็จต้องไม่เกินวันนี้", booking_not_accepted: "งานนี้ไม่ได้อยู่ในสถานะรับจองแล้ว",
  invalid_paid_on: "วันที่โอนต้องไม่เกินวันนี้", invalid_bank_ref: "กรอกเลขอ้างอิงการโอน", charge_not_due: "ยอดนี้แจ้งโอนไปแล้ว",
};
function todayBkk() { return new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10); }

async function loadFees() {
  const el = document.getElementById("machineryFeeSection");
  if (!el) return;
  const money = (v) => Number(v || 0).toLocaleString("th-TH", { minimumFractionDigits: 2 });
  try {
    const f = await AgroLinkMachineryAPI.get("/machinery/fees");
    const rows = f.charges.map((c) => `
      <div class="item-card" data-fee-charge="${c.charge_id}">
        <div class="row"><span class="title">${escapeHtml(c.charge_no)}</span><span class="badge ${c.status === "paid" || c.status === "waived" ? "status-active" : "status-pending"}">${escapeHtml(FEE_STATUS_TH[c.status] || c.status)}</span></div>
        <div class="detail-line">${escapeHtml(c.label_th)} · ${escapeHtml(c.farmer_name)}${c.coop_name ? ` · ผ่าน ${escapeHtml(c.coop_name)}` : ""}</div>
        <div class="detail-line">ค่าบริการ ${money(c.base_amount)} × ${Number(c.fee_percent)}% = <strong>${money(c.fee_amount)} บาท</strong> · ครบกำหนด ${escapeHtml(dateOnly(c.due_date))}</div>
        ${c.bank_ref ? `<div class="detail-line muted">แจ้งโอน ${escapeHtml(dateOnly(c.paid_on))} · อ้างอิง ${escapeHtml(c.bank_ref)}</div>` : ""}
        ${c.decision_note ? `<div class="detail-line muted">หมายเหตุทีมงาน: ${escapeHtml(c.decision_note)}</div>` : ""}
        ${c.status === "due" ? `
        <div class="action-row" style="flex-wrap:wrap;">
          <input type="date" class="reject-reason-input" style="max-width:160px;" data-fee-paid-on="${c.charge_id}" value="${todayBkk()}" max="${todayBkk()}" />
          <input type="text" class="reject-reason-input" data-fee-ref="${c.charge_id}" maxlength="120" placeholder="เลขอ้างอิงการโอน" />
          <button type="button" class="btn btn-approve btn-sm" data-fee-report="${c.charge_id}">แจ้งโอน</button>
        </div>` : ""}
      </div>`).join("");
    el.innerHTML = `
      <div class="panel" style="margin-bottom:12px;">
        <div><strong>ยอดค้างชำระ: ${money(f.outstanding)} บาท</strong> · อัตราปัจจุบัน ${Number(f.fee_percent)}% ของค่าบริการจริง · ชำระภายใน ${f.due_days} วันหลังงานเสร็จ</div>
        <div style="font-size:13px; color:var(--gray-500); margin-top:6px; white-space:pre-line;">${f.payment_instructions ? escapeHtml(f.payment_instructions) : "ช่องทางชำระ: ติดต่อทีมงาน AgroLink"}</div>
      </div>
      <div class="card-list">${rows || `<div class="empty-state">ยังไม่มียอดค่าธรรมเนียม</div>`}</div>`;
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดค่าธรรมเนียมไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}
document.getElementById("machineryFeeSection") && document.getElementById("machineryFeeSection").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-fee-report]");
  if (!btn) return;
  const id = btn.dataset.feeReport;
  btn.disabled = true;
  try {
    await AgroLinkMachineryAPI.post(`/machinery/fees/${id}/report`, {
      paid_on: document.querySelector(`[data-fee-paid-on="${id}"]`).value,
      bank_ref: document.querySelector(`[data-fee-ref="${id}"]`).value.trim(),
    });
    toast("แจ้งโอนแล้ว — รอทีมงานยืนยัน");
    await loadFees();
  } catch (err) {
    toast(FEE_ERR_TH[err.message] || err.message, true);
    btn.disabled = false;
  }
});

async function loadBookingReviewQueue() {
  const el = document.getElementById("bookingReviewQueueSection");
  try {
    const bookings = await AgroLinkMachineryAPI.get("/machinery/bookings?status=action_needed");
    if (bookings.length === 0) {
      el.innerHTML = `<div class="empty-state">ไม่มีคำขอจองที่ต้องดำเนินการในขณะนี้</div>`;
      return;
    }
    el.innerHTML = bookings.map(bookingCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดคำขอจองไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

async function loadBookingHistory() {
  const el = document.getElementById("bookingHistorySection");
  const status = document.getElementById("bookingStatusFilter").value;
  try {
    const query = status ? `?status=${encodeURIComponent(status)}` : "";
    const bookings = await AgroLinkMachineryAPI.get(`/machinery/bookings${query}`);
    if (bookings.length === 0) {
      el.innerHTML = `<div class="empty-state">ยังไม่มีคำขอจอง</div>`;
      return;
    }
    el.innerHTML = bookings.map(bookingCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดประวัติคำขอจองไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

async function refreshBookingsAndSummary() {
  await Promise.all([loadBookingReviewQueue(), loadBookingHistory(), refreshSummary(), loadFees()]);
}

document.getElementById("bookingStatusFilter").addEventListener("change", () => loadBookingHistory());

function handleBookingActionClick(container) {
  container.addEventListener("click", async (e) => {
    const acceptBtn = e.target.closest("[data-accept-booking]");
    const declineBtn = e.target.closest("[data-decline-booking]");
    const completeBtn = e.target.closest("[data-complete-booking]");

    if (completeBtn) {
      const id = completeBtn.dataset.completeBooking;
      completeBtn.disabled = true;
      try {
        const r = await AgroLinkMachineryAPI.post(`/machinery/bookings/${id}/complete`, {
          amount: Number(container.querySelector(`[data-complete-amount-for="${id}"]`).value),
          completed_on: container.querySelector(`[data-complete-date-for="${id}"]`).value,
          note: container.querySelector(`[data-complete-note-for="${id}"]`).value.trim(),
        });
        toast(r.fee_charge ? `บันทึกงานเสร็จแล้ว — ค่าธรรมเนียม ${Number(r.fee_charge.fee_amount).toLocaleString("th-TH", { minimumFractionDigits: 2 })} บาท` : "บันทึกงานเสร็จแล้ว");
        await refreshBookingsAndSummary();
      } catch (err) {
        toast("บันทึกงานเสร็จไม่สำเร็จ: " + (FEE_ERR_TH[err.message] || err.message), true);
        completeBtn.disabled = false;
      }
      return;
    }

    if (acceptBtn) {
      const bookingId = acceptBtn.dataset.acceptBooking;
      const phoneEl = container.querySelector(`[data-accept-phone-for="${bookingId}"]`);
      const phone = phoneEl ? phoneEl.value.replace(/[\s-]/g, "") : "";
      if (phoneEl && !/^\+?[0-9]{9,12}$/.test(phone)) { toast("กรอกเบอร์ที่ให้เกษตรกรโทรก่อนรับจอง", true); phoneEl.focus(); return; }
      acceptBtn.disabled = true;
      try {
        await AgroLinkMachineryAPI.post(`/machinery/bookings/${bookingId}/accept`, phone ? { phone } : {});
        if (phone) savedPhone = phone;
        toast("รับจองเรียบร้อยแล้ว");
        await refreshBookingsAndSummary();
      } catch (err) {
        toast("รับจองไม่สำเร็จ: " + err.message, true);
        acceptBtn.disabled = false;
      }
      return;
    }

    if (declineBtn) {
      const bookingId = declineBtn.dataset.declineBooking;
      const reasonInput = container.querySelector(`[data-decline-reason-for="${bookingId}"]`);
      declineBtn.disabled = true;
      try {
        await AgroLinkMachineryAPI.post(`/machinery/bookings/${bookingId}/decline`, {
          reason: (reasonInput && reasonInput.value.trim()) || null,
        });
        toast("ปฏิเสธคำขอจองเรียบร้อยแล้ว");
        await refreshBookingsAndSummary();
      } catch (err) {
        toast("ปฏิเสธคำขอจองไม่สำเร็จ: " + err.message, true);
        declineBtn.disabled = false;
      }
    }
  });
}

handleBookingActionClick(document.getElementById("bookingReviewQueueSection"));
handleBookingActionClick(document.getElementById("bookingHistorySection"));

async function refreshSummary() {
  try {
    const d = await AgroLinkMachineryAPI.get("/machinery/dashboard");
    renderSummary(d);
  } catch (err) {
    // Dashboard already loaded once successfully to get this far — a
    // transient failure on refresh isn't worth interrupting the user.
  }
}

// ---------- ตารางราคาค่าบริการ ----------
// 'drying' (ลานตากข้าว/ตากผลผลิต) moved to its own portal on 2026-09-12
// (see frontend/dryingyard/) — excluded here so this portal only ever
// shows/edits the 8 remaining machinery rate-card keys.
const EXCLUDED_RATE_CARD_KEYS = ["drying"];

async function loadRateCard() {
  const el = document.getElementById("rateCardFormSection");
  try {
    const d = await AgroLinkMachineryAPI.get("/machinery/rate-card");
    el.innerHTML = d.items.filter((item) => !EXCLUDED_RATE_CARD_KEYS.includes(item.service_key)).map((item) => `
      <div class="field">
        <label for="rate-${escapeHtml(item.service_key)}">${escapeHtml(item.label_th)} (${escapeHtml(item.price_unit)})</label>
        <input type="number" min="0" step="0.01" id="rate-${escapeHtml(item.service_key)}" data-service-key="${escapeHtml(item.service_key)}" value="${item.unit_price !== null ? item.unit_price : ""}" placeholder="ยังไม่ตั้งราคา" />
      </div>
    `).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดตารางราคาไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("rateCardSubmitBtn").addEventListener("click", async () => {
  const inputs = document.querySelectorAll("#rateCardFormSection [data-service-key]");
  const prices = {};
  inputs.forEach((input) => {
    const raw = input.value.trim();
    prices[input.dataset.serviceKey] = raw === "" ? null : Number(raw);
  });

  const btn = document.getElementById("rateCardSubmitBtn");
  btn.disabled = true;
  try {
    await AgroLinkMachineryAPI.put("/machinery/rate-card", { prices });
    toast("บันทึกตารางราคาเรียบร้อยแล้ว");
    await Promise.all([loadRateCard(), refreshSummary()]);
  } catch (err) {
    toast("บันทึกไม่สำเร็จ: " + (err.body && err.body.error ? err.body.error : err.message), true);
  } finally {
    btn.disabled = false;
  }
});

// ---------- รูปภาพ ----------
function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error("file_read_failed"));
    reader.readAsDataURL(file);
  });
}

function photoCard(photo) {
  return `
    <div class="photo-card" data-photo-id="${photo.photo_id}">
      <img src="${photo.photo_data_url}" alt="${escapeHtml(photo.caption || "")}" />
      <button type="button" class="photo-remove" title="ลบรูปภาพ" data-photo-id="${photo.photo_id}">✕</button>
      <div class="photo-meta">
        ${photo.caption ? `<div class="photo-caption">${escapeHtml(photo.caption)}</div>` : ""}
        <div class="detail-line muted">${photo.photo_type === "machinery" ? "เครื่องจักร/อุปกรณ์" : "การให้บริการ"} · ${thaiDate(photo.created_at)}</div>
      </div>
    </div>
  `;
}

async function loadPhotos() {
  const el = document.getElementById("photoGallerySection");
  try {
    const photos = await AgroLinkMachineryAPI.get("/machinery/photos");
    if (photos.length === 0) {
      el.innerHTML = `<div class="empty-state">ยังไม่มีรูปภาพ — เพิ่มรูปแรกของท่านได้ด้านบน</div>`;
      return;
    }
    el.innerHTML = photos.map(photoCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดรูปภาพไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("photoUploadBtn").addEventListener("click", async () => {
  const fileInput = document.getElementById("photoFileInput");
  const file = fileInput.files && fileInput.files[0];
  if (!file) {
    toast("กรุณาเลือกไฟล์รูปภาพ", true);
    return;
  }
  if (!file.type.startsWith("image/")) {
    toast("กรุณาเลือกไฟล์รูปภาพเท่านั้น", true);
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    toast("ไฟล์รูปภาพใหญ่เกินไป (สูงสุด 2MB)", true);
    return;
  }

  const btn = document.getElementById("photoUploadBtn");
  btn.disabled = true;
  try {
    const dataUrl = await readFileAsDataUrl(file);
    await AgroLinkMachineryAPI.post("/machinery/photos", {
      photo_type: document.getElementById("photoTypeSelect").value,
      photo_data_url: dataUrl,
      caption: document.getElementById("photoCaptionInput").value.trim() || null,
    });
    toast("อัปโหลดรูปภาพเรียบร้อยแล้ว");
    fileInput.value = "";
    document.getElementById("photoCaptionInput").value = "";
    await Promise.all([loadPhotos(), refreshSummary()]);
  } catch (err) {
    toast("อัปโหลดรูปภาพไม่สำเร็จ: " + (err.body && err.body.error ? err.body.error : err.message), true);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("photoGallerySection").addEventListener("click", async (e) => {
  const removeBtn = e.target.closest(".photo-remove");
  if (!removeBtn) return;
  const photoId = removeBtn.dataset.photoId;
  removeBtn.disabled = true;
  try {
    await AgroLinkMachineryAPI.del(`/machinery/photos/${photoId}`);
    toast("ลบรูปภาพเรียบร้อยแล้ว");
    await Promise.all([loadPhotos(), refreshSummary()]);
  } catch (err) {
    toast("ลบรูปภาพไม่สำเร็จ: " + err.message, true);
    removeBtn.disabled = false;
  }
});

document.getElementById("logoutBtn").addEventListener("click", () => AgroLinkMachineryAPI.logout());

/**
 * GET /machinery/dashboard doubles as the KYB/role gate check here — same
 * pattern as every other portal's init().
 */
async function init() {
  const session = AgroLinkMachineryAPI.requireSessionOrRedirect();
  if (!session) return;

  try {
    const d = await AgroLinkMachineryAPI.get("/machinery/dashboard");
    renderSummary(d);
  } catch (err) {
    if (err.message === "kyb_not_verified") {
      showKybPendingNotice(err.body.org_name, err.body.kyb_status);
      return;
    }
    if (err.message === "role_not_verified") {
      showRolePendingNotice(err.body.org_name, err.body.role_status);
      return;
    }
    document.getElementById("summarySection").innerHTML = `<div class="empty-state">โหลดข้อมูลภาพรวมไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
    return;
  }

  loadServiceRegions();
  loadBookingReviewQueue();
  // คำขอใหม่ขึ้นเองทุก 30 วินาที · ไม่วาดทับขณะกำลังพิมพ์ในคิว
  setInterval(() => {
    const q = document.getElementById("bookingReviewQueueSection");
    if (!document.hidden && q && !q.contains(document.activeElement)) loadBookingReviewQueue();
  }, 30000);
  loadBookingHistory();
  loadFees();
  loadRateCard();
  loadPhotos();
}

init();
