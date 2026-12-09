/**
 * แพ็กเกจพอร์ทัลสหกรณ์ T2 — เมนู "🚜 เรียกใช้เครื่องจักรกลเกษตร" (ใช้ได้ทุกแพ็กเกจ · backend/src/routes/coopMachinery.js)
 *   ส่วนแบ่งค่าธรรมเนียม (สะสม · รอโอน · โอนแล้ว) · จองแทนสมาชิก · งานเครื่องจักรของสมาชิก · ประวัติการโอนส่วนแบ่ง
 *   สมาชิกจ่ายค่าบริการตามราคาที่ผู้ให้บริการประกาศ ไม่มีบวกเพิ่ม — ค่าธรรมเนียมเก็บจากผู้ให้บริการเมื่องานเสร็จ
 * โหลดหลัง js/api.js · โหลดข้อมูลเมื่อกดเมนู (data-page="machinery")
 */
window.CoopMachinery = (() => {
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const baht = (v) => Number(v || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dDate = (v) => (v ? new Date(String(v).length === 10 ? `${v}T00:00:00+07:00` : v).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "numeric" }) : "-");
  const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const $ = (id) => document.getElementById(id);
  const TYPE_TH = { land_preparation: "เตรียมดิน", harvesting: "เก็บเกี่ยว", pest_control: "ฉีดพ่น", transport: "ขนส่ง", drying_storage: "ลานตาก/อบ", straw_processing: "อัดฟาง", other: "อื่น ๆ" };
  const STATUS = { Requested: ["รอผู้ให้บริการตอบ", "#fff4e0", "#9a5b00"], Accepted: ["รับงานแล้ว", "#e3f0fd", "#1a5fb4"], Declined: ["ผู้ให้บริการปฏิเสธ", "#fde8e8", "#a12a2a"],
    Cancelled: ["ยกเลิก", "#eef1ee", "#55615a"], Completed: ["งานเสร็จ", "#e6f6ea", "#1f7a3a"] };
  const SHARE = { accrued: ["สะสม · รอผู้ให้บริการจ่าย", "#9a5b00"], payable: ["รอทีมงานโอนให้สหกรณ์", "#1a5fb4"], paid: ["โอนให้สหกรณ์แล้ว", "#1f7a3a"], void: ["ยกเว้นค่าธรรมเนียม (ไม่มีส่วนแบ่ง)", "#55615a"] };
  const ERR = {
    not_coop_member: "เกษตรกรรายนี้ไม่ใช่สมาชิกที่ยังใช้งานของสหกรณ์", machinery_listing_not_found: "ไม่พบบริการนี้ (ผู้ให้บริการอาจปิดรายการแล้ว)",
    invalid_preferred_date: "วันที่ต้องการใช้บริการต้องเป็นวันนี้หรือหลังจากนี้", invalid_note: "หมายเหตุยาวเกินไป",
    booking_not_cancellable: "ยกเลิกได้เฉพาะงานที่ยังรอผู้ให้บริการตอบ", booked_by_member: "สมาชิกจองเอง — ให้สมาชิกยกเลิกจากแอปของตน",
    booking_not_found: "ไม่พบงานนี้",
  };
  const msg = (e) => ERR[e && e.message] || (e && e.message) || "เกิดข้อผิดพลาด";
  const pill = (txt, bg, fg) => `<span style="display:inline-block;padding:2px 9px;border-radius:99px;font-size:12px;font-weight:700;background:${bg};color:${fg};">${esc(txt)}</span>`;
  let S = { providers: [], fee: 5, share: 50, member: null, filter: "" };
  let wired = false;

  function shell() {
    $("coopMachineryPage").innerHTML = `
      <p style="font-size:13px;color:var(--gray-500);margin:-10px 0 16px;">
        เรียกรถไถ รถเกี่ยว โดรนฉีดพ่น รถบรรทุก ลานตาก ให้สมาชิกจากผู้ให้บริการที่ยืนยันตัวตนแล้ว — <strong>ใช้ได้ทุกแพ็กเกจ</strong> ·
        สมาชิกจ่ายค่าบริการตามราคาที่ผู้ให้บริการประกาศ ไม่มีบวกเพิ่ม · ผู้ให้บริการจ่ายค่าธรรมเนียมการใช้แพลตฟอร์ม <span id="cmFeePct">-</span>% ของค่าบริการจริงเมื่องานเสร็จ
        และสหกรณ์ได้ส่วนแบ่ง <span id="cmSharePct">-</span>% ของค่าธรรมเนียมนั้น (รวมงานที่สมาชิกจองเองโดยเลือกสหกรณ์)
      </p>
      <div id="cmRevenue" class="summary-grid"><div class="loading-line">กำลังโหลด…</div></div>

      <div class="section-title" style="margin-top:22px;font-size:16px;">📝 จองแทนสมาชิก</div>
      <div class="panel">
        <form id="cmBookForm" class="form-grid">
          <div class="field"><label>ค้นหาสมาชิก (ชื่อ/เบอร์โทร)</label><input id="cmMemberQ" type="search" placeholder="พิมพ์อย่างน้อย 1 ตัวอักษร" autocomplete="off" /></div>
          <div class="field"><label>สมาชิกที่เลือก</label><select id="cmMember" required><option value="">— ค้นหาแล้วเลือกสมาชิก —</option></select></div>
          <div class="field"><label>ประเภทบริการ</label><select id="cmType"><option value="">ทุกประเภท</option>${Object.entries(TYPE_TH).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
          <div class="field"><label>ผู้ให้บริการ / ราคา</label><select id="cmListing" required><option value="">กำลังโหลด…</option></select></div>
          <div class="field"><label>วันที่ต้องการ</label><input id="cmDate" type="date" required /></div>
          <div class="field"><label>ปริมาณงาน</label><input id="cmQty" maxlength="200" placeholder="เช่น 20 ไร่" /></div>
          <div class="field"><label>ผู้จอง (เจ้าหน้าที่)</label><input id="cmStaff" maxlength="120" placeholder="ชื่อเจ้าหน้าที่" /></div>
          <div class="field full"><label>หมายเหตุถึงผู้ให้บริการ</label><input id="cmNote" maxlength="500" placeholder="ตำแหน่งแปลง เวลาที่สะดวก ฯลฯ" /></div>
          <div class="field full"><div id="cmPrice" class="hint" style="font-size:13px;color:var(--gray-500);"></div></div>
          <div class="field full"><button type="submit" class="btn btn-primary" id="cmBookBtn">ส่งคำขอจองให้ผู้ให้บริการ</button></div>
        </form>
      </div>

      <div class="section-title" style="margin-top:22px;font-size:16px;">🚜 งานเครื่องจักรของสมาชิก</div>
      <div class="filter-bar" style="margin-bottom:10px;">
        <select id="cmStatus" style="max-width:220px;"><option value="">ทุกสถานะ</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join("")}</select>
      </div>
      <div id="cmBookings" class="card-list"><div class="loading-line">กำลังโหลด…</div></div>

      <div class="section-title" style="margin-top:22px;font-size:16px;">🏦 ประวัติการโอนส่วนแบ่งให้สหกรณ์</div>
      <div id="cmPayouts" class="card-list"><div class="loading-line">กำลังโหลด…</div></div>`;
    $("cmDate").min = today();
    $("cmDate").value = today();
  }

  async function loadRevenue() {
    const r = await AgroLinkCoopAPI.get("/coop-machinery/revenue");
    S.fee = r.fee_percent; S.share = r.coop_share_percent;
    $("cmFeePct").textContent = r.fee_percent; $("cmSharePct").textContent = r.coop_share_percent;
    $("cmRevenue").innerHTML = `
      <div class="stat-card"><div class="label">ส่วนแบ่งสะสม (รอผู้ให้บริการจ่าย)</div><div class="value" style="font-size:18px;">${baht(r.accrued)}</div></div>
      <div class="stat-card"><div class="label">รอทีมงานโอนให้สหกรณ์</div><div class="value" style="font-size:18px;color:#1a5fb4;">${baht(r.payable)}</div></div>
      <div class="stat-card"><div class="label">โอนให้สหกรณ์แล้ว</div><div class="value" style="font-size:18px;color:#1f7a3a;">${baht(r.paid)}</div></div>
      <div class="stat-card"><div class="label">งานที่มีค่าธรรมเนียม · ค่าบริการรวม</div><div class="value" style="font-size:16px;">${r.jobs} งาน · ${baht(r.service_total)}</div></div>`;
    $("cmPayouts").innerHTML = r.payouts.length ? r.payouts.map((p) => `
      <div class="item-card" data-cm-payout="${esc(p.payout_no)}">
        <div class="row"><span class="title">${esc(p.payout_no)}</span>${pill(`${baht(p.amount)} บาท`, "#e6f6ea", "#1f7a3a")}</div>
        <div class="detail-line">โอนเมื่อ ${dDate(p.paid_on)} · ${p.charges} งาน · เลขอ้างอิง ${esc(p.bank_ref)}</div>
        ${p.note ? `<div class="detail-line muted">${esc(p.note)}</div>` : ""}
      </div>`).join("") : `<div class="empty-state">ยังไม่มีการโอนส่วนแบ่ง — ทีมงานโอนให้หลังผู้ให้บริการชำระค่าธรรมเนียมแล้ว</div>`;
  }

  async function loadProviders() {
    const type = $("cmType").value;
    const r = await AgroLinkCoopAPI.get(`/coop-machinery/providers${type ? `?service_type=${type}` : ""}`);
    S.providers = r.providers;
    $("cmListing").innerHTML = r.providers.length
      ? `<option value="">— เลือกบริการ (${r.providers.length} รายการ) —</option>${r.providers.map((p) => `<option value="${p.listing_id}">${p.featured ? "⭐ " : ""}${esc(p.org_name)} · ${esc(p.label_th)} · ${baht(p.unit_price)} ${esc(p.price_unit)}</option>`).join("")}`
      : `<option value="">ไม่มีผู้ให้บริการประเภทนี้</option>`;
    showPrice();
  }
  function showPrice() {
    const p = S.providers.find((x) => x.listing_id === $("cmListing").value);
    $("cmPrice").innerHTML = p
      ? `สมาชิกจ่าย <strong>${baht(p.unit_price)} ${esc(p.price_unit)}</strong> ตามราคาประกาศของ ${esc(p.org_name)} (ไม่มีบวกเพิ่ม) · ค่าบริการจริงสรุปโดยผู้ให้บริการเมื่องานเสร็จ`
      : "";
  }

  let qTimer = null;
  async function searchMembers() {
    const q = $("cmMemberQ").value.trim();
    const rows = await AgroLinkCoopAPI.get(`/coop-machinery/members?q=${encodeURIComponent(q)}`);
    $("cmMember").innerHTML = rows.length
      ? `<option value="">— เลือกสมาชิก (${rows.length}) —</option>${rows.map((m) => `<option value="${m.farmer_id}">${esc(m.full_name)}${m.phone ? ` · ${esc(m.phone)}` : ""}</option>`).join("")}`
      : `<option value="">ไม่พบสมาชิก</option>`;
    if (rows.length === 1) $("cmMember").value = rows[0].farmer_id;
  }

  function card(b) {
    const st = STATUS[b.status] || [b.status, "#eee", "#333"];
    const sh = b.share_status && SHARE[b.share_status];
    return `
      <div class="item-card" data-cm-booking="${b.booking_id}">
        <div class="row"><span class="title">${esc(b.label_th)}</span>${pill(st[0], st[1], st[2])}</div>
        <div class="detail-line">สมาชิก: <strong>${esc(b.farmer_name)}</strong>${b.farmer_phone ? ` · ${esc(b.farmer_phone)}` : ""}</div>
        <div class="detail-line">ผู้ให้บริการ: ${esc(b.provider_name)} · ${baht(b.unit_price)} ${esc(b.price_unit)}</div>
        <div class="detail-line">วันที่ต้องการ ${dDate(b.preferred_date)}${b.quantity_note ? ` · ${esc(b.quantity_note)}` : ""}</div>
        <div class="detail-line muted">${b.booked_by === "coop" ? `สหกรณ์จองให้${b.coop_booked_by ? ` (${esc(b.coop_booked_by)})` : ""}` : "สมาชิกจองเอง (เลือกสหกรณ์)"} · ${dDate(b.requested_at)}</div>
        ${b.status === "Declined" && b.decided_reason ? `<div class="detail-line muted">เหตุผล: ${esc(b.decided_reason)}</div>` : ""}
        ${b.status === "Completed" ? `<div class="detail-line">ค่าบริการจริง <strong>${baht(b.completed_amount)}</strong> บาท · เสร็จ ${dDate(b.completed_on)}</div>` : ""}
        ${b.charge_no ? `<div class="detail-line">ค่าธรรมเนียม ${Number(b.fee_percent)}% = ${baht(b.fee_amount)} · ส่วนแบ่งสหกรณ์ <strong>${baht(b.coop_share_amount)}</strong> บาท</div>
          <div class="detail-line" style="color:${sh ? sh[1] : "inherit"};font-weight:600;">${sh ? sh[0] : ""}${b.payout_no ? ` · ${esc(b.payout_no)} (${dDate(b.payout_paid_on)})` : ""}</div>` : ""}
        ${b.booked_by === "coop" && b.status === "Requested" ? `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-cm-cancel="${b.booking_id}">ยกเลิกคำขอ</button></div>` : ""}
      </div>`;
  }
  async function loadBookings() {
    const s = $("cmStatus").value;
    const rows = await AgroLinkCoopAPI.get(`/coop-machinery/bookings${s ? `?status=${s}` : ""}`);
    $("cmBookings").innerHTML = rows.length ? rows.map(card).join("") : `<div class="empty-state">ยังไม่มีงานเครื่องจักรของสมาชิก${s ? "ในสถานะนี้" : ""}</div>`;
  }

  function wire() {
    if (wired) return;
    wired = true;
    $("cmType").addEventListener("change", () => loadProviders().catch((e) => toast(msg(e), true)));
    $("cmListing").addEventListener("change", showPrice);
    $("cmStatus").addEventListener("change", () => loadBookings().catch((e) => toast(msg(e), true)));
    $("cmMemberQ").addEventListener("input", () => {
      clearTimeout(qTimer);
      qTimer = setTimeout(() => searchMembers().catch((e) => toast(msg(e), true)), 250);
    });
    $("cmBookForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("cmBookBtn");
      btn.disabled = true;
      try {
        await AgroLinkCoopAPI.post("/coop-machinery/bookings", {
          farmer_id: $("cmMember").value, listing_id: $("cmListing").value, preferred_date: $("cmDate").value,
          quantity_note: $("cmQty").value.trim(), note: $("cmNote").value.trim(), staff_name: $("cmStaff").value.trim(),
        });
        toast("ส่งคำขอจองแล้ว — รอผู้ให้บริการตอบรับ");
        $("cmQty").value = ""; $("cmNote").value = "";
        await loadBookings();
      } catch (err) { toast(msg(err), true); } finally { btn.disabled = false; }
    });
    $("cmBookings").addEventListener("click", async (e) => {
      const b = e.target.closest("[data-cm-cancel]");
      if (!b) return;
      b.disabled = true;
      try {
        await AgroLinkCoopAPI.post(`/coop-machinery/bookings/${b.dataset.cmCancel}/cancel`, {});
        toast("ยกเลิกคำขอแล้ว");
        await loadBookings();
      } catch (err) { toast(msg(err), true); b.disabled = false; }
    });
  }

  async function load() {
    if (!$("cmBookForm")) shell();
    wire();
    try {
      await Promise.all([loadRevenue(), loadProviders(), searchMembers(), loadBookings()]);
    } catch (e) {
      $("cmRevenue").innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ: ${esc(msg(e))}</div>`;
    }
  }

  document.querySelectorAll('[data-page="machinery"]').forEach((btn) => btn.addEventListener("click", () => load()));
  return { load };
})();
