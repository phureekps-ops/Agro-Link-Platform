// ทีมงานอนุมัติการเปิดตลาดประมูลของสหกรณ์รายเดียว (backend/src/routes/adminMarketApproval.js · grant_market_open_approval.sql)
// คำขอจาก RFQ e-Auction (พอร์ทัลสหกรณ์) และความต้องการซื้อ (พอร์ทัลตลาดข้าว/วัตถุดิบ/ปุ๋ย) · อนุมัติ / ไม่อนุมัติพร้อมเหตุผล · ตัวเลขรออนุมัติบนเมนู
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function marketApprovals() {
  const el = document.getElementById("marketApprovalAdmin");
  if (!el) return;
  const money = (n) => Number(n || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const dt = (v) => (v ? new Date(v).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "-");
  const dur = (m) => (m % 1440 === 0 ? `${m / 1440} วัน` : m % 60 === 0 ? `${m / 60} ชั่วโมง` : `${m} นาที`);
  const ST = { pending: ["รออนุมัติ", "status-pending"], approved: ["อนุมัติแล้ว", "status-approved"], rejected: ["ไม่อนุมัติ", "status-declined"], withdrawn: ["สหกรณ์ถอนคำขอ", "status-declined"] };
  const TIER = { free: "ฟรี", pro: "Pro", max: "Max" };
  const RFQ_CAT = { input_product: "ปัจจัยการผลิต", produce: "ผลผลิตทางการเกษตร", processed_good: "สินค้าแปรรูป", machinery_service: "บริการเครื่องจักรกล", logistics_transport: "ขนส่ง", other: "อื่น ๆ" };
  const DOMAIN = { rice: "ข้าว", feed: "วัตถุดิบอาหารสัตว์", fertilizer: "ปุ๋ย" };
  const METHOD = { open: "เปิดรับข้อเสนอ (ราคาปิด)", reverse_auction: "ประมูลลดราคา (เห็นอันดับ)", invited: "เชิญเฉพาะราย", direct: "ซื้อตรง", framework: "สัญญาระยะยาว" };
  const UNIT = { bag50: "กระสอบ 50 กก.", bag25: "กระสอบ 25 กก.", bigbag: "ถุงจัมโบ้ 1 ตัน", ton: "ตัน", kg: "กก." };
  const ERR = { note_required: "ต้องระบุเหตุผลที่ไม่อนุมัติ", request_not_pending: "คำขอนี้ถูกดำเนินการไปแล้ว — โหลดใหม่", rfq_not_open: "ประกาศ RFQ ปิดไปแล้ว อนุมัติไม่ได้", auction_already_exists: "ประกาศนี้มีประมูลอยู่แล้ว", round_not_pending_approval: "รอบนี้ไม่ได้รออนุมัติแล้ว" };
  let SEQ = 0;

  function badgeCount(n) {
    const b = document.getElementById("marketApprovalCount");
    if (!b) return;
    b.textContent = n; b.style.display = n > 0 ? "" : "none";
  }

  async function load() {
    const my = ++SEQ;
    const status = document.getElementById("maFilter") ? document.getElementById("maFilter").value : "pending";
    try {
      const d = await AgroLinkAdminAPI.get(`/admin/market-open-requests?status=${status}`);
      if (my !== SEQ) return;
      badgeCount(d.pending);
      render(d, status);
    } catch (err) { el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`; }
  }

  function detail(q) {
    if (q.kind === "rfq_auction") {
      return `
        <div class="detail-line"><strong>${escapeHtml(q.title)}</strong> · ${escapeHtml(RFQ_CAT[q.category] || q.category)}</div>
        <div class="detail-line">ปริมาณ <strong>${q.rfq_quantity != null ? `${money(q.rfq_quantity)} ${escapeHtml(q.quantity_unit || "")}` : "-"}</strong>${q.rfq_target_price ? ` · ราคาเป้าหมาย ${money(q.rfq_target_price)} บาท` : ""}${q.needed_by_date ? ` · ต้องการภายใน ${escapeHtml(q.needed_by_date)}` : ""}</div>
        ${q.delivery_location ? `<div class="detail-line muted">📍 ส่งที่ ${escapeHtml(q.delivery_location)}</div>` : ""}
        ${q.description ? `<div class="detail-line muted">${escapeHtml(q.description)}</div>` : ""}
        <div class="detail-line">ขอเปิดตลาด <strong>${dur(q.duration_minutes)}</strong> นับจากอนุมัติ · ${q.bid_visibility === "sealed" ? "ปิดราคาจนปิดประมูล" : "เห็นราคาต่ำสุดแบบเรียลไทม์"} · ใบเสนอราคาที่ได้รับแล้ว ${q.quote_count} ใบ${q.rfq_status !== "open" ? ` · <span style="color:#b42318;">ประกาศสถานะ ${escapeHtml(q.rfq_status)}</span>` : ""}</div>`;
    }
    return `
      <div class="detail-line"><strong>${escapeHtml(q.round_no)} — ${escapeHtml(q.product_description)}</strong>${q.commodity_domain ? ` · ${escapeHtml(DOMAIN[q.commodity_domain] || q.commodity_domain)}` : ""}</div>
      <div class="detail-line">ปริมาณ <strong>${q.original_quantity && q.original_unit && q.original_unit !== "ton" ? `${money(q.original_quantity)} ${escapeHtml(UNIT[q.original_unit] || q.original_unit)} (${money(q.round_tons)} ตัน)` : `${money(q.round_tons)} ตัน`}</strong>${q.round_target_price ? ` · ราคาเป้าหมาย ${money(q.round_target_price)} บาท/ตัน` : ""}</div>
      <div class="detail-line muted">ส่งมอบ ${escapeHtml(q.delivery_from || "-")} – ${escapeHtml(q.delivery_to || "-")}${q.delivery_province ? ` · จ.${escapeHtml(q.delivery_province)}` : ""}${q.payment_terms ? ` · ชำระเงิน: ${escapeHtml(q.payment_terms)}` : ""}</div>
      <div class="detail-line">วิธีจัดซื้อ: ${escapeHtml(METHOD[q.procurement_method] || q.procurement_method || "-")}${q.invited_count ? ` · เชิญ ${q.invited_count} ราย` : ""} · จัดสรรด้วย${q.allocation_method === "score" ? "คะแนนจับคู่" : "ต้นทุนถึงจุดรับต่ำสุด"} · ขอเปิดตลาด <strong>${dur(q.duration_minutes)}</strong>${q.requested_starts_at ? ` (ขอเริ่ม ${dt(q.requested_starts_at)})` : " นับจากอนุมัติ"}</div>`;
  }

  function card(q) {
    const [label, cls] = ST[q.status] || [q.status, "status-pending"];
    return `
      <div class="item-card" data-ma="${escapeHtml(q.request_id)}" style="grid-column:1/-1;">
        <div class="row"><span class="title">${q.kind === "rfq_auction" ? "🏆 ประมูล e-Auction จาก RFQ" : "🌾 ความต้องการซื้อ (ตลาดข้าว/วัตถุดิบ/ปุ๋ย)"} — ${escapeHtml(q.org_name)}</span><span class="badge ${cls}">${label}</span></div>
        <div class="detail-line muted">สหกรณ์${q.plan_tier ? ` · แพ็กเกจ ${escapeHtml(TIER[q.plan_tier] || q.plan_tier)}` : ""} · ขอเมื่อ ${dt(q.created_at)}</div>
        ${detail(q)}
        ${q.status === "approved" ? `<div class="detail-line" style="color:#1f7a3a;">เปิดตลาด ${dt(q.opened_starts_at)} – ${dt(q.opened_closes_at)}${q.decision_note ? ` · ${escapeHtml(q.decision_note)}` : ""}</div>` : ""}
        ${q.status === "rejected" ? `<div class="detail-line" style="color:#b42318;">เหตุผล: ${escapeHtml(q.decision_note || "")}</div>` : ""}
        ${q.decided_by && q.status !== "pending" ? `<div class="detail-line muted">${escapeHtml(q.decided_by)} · ${dt(q.decided_at)}</div>` : ""}
        ${q.status === "pending" ? `<div class="action-row" style="flex-wrap:wrap;">
          <input type="text" data-ma-note maxlength="500" placeholder="หมายเหตุ / เหตุผล (บังคับเมื่อไม่อนุมัติ)" style="min-width:260px; flex:1;">
          <button type="button" class="btn btn-approve btn-sm" data-ma-act="approve">อนุมัติ — เปิดตลาด</button>
          <button type="button" class="btn btn-decline btn-sm" data-ma-act="reject">ไม่อนุมัติ</button></div>` : ""}
      </div>`;
  }

  function render(d, status) {
    el.innerHTML = `
      <div class="action-row" style="margin-bottom:10px;">
        <select id="maFilter" style="max-width:220px;">${[["pending", `รออนุมัติ (${d.pending})`], ["approved", "อนุมัติแล้ว"], ["rejected", "ไม่อนุมัติ"], ["withdrawn", "สหกรณ์ถอนคำขอ"], ["", "ทั้งหมด"]]
          .map(([v, l]) => `<option value="${v}"${v === status ? " selected" : ""}>${l}</option>`).join("")}</select>
      </div>
      <div class="card-list">${d.requests.length ? d.requests.map(card).join("") : `<div class="empty-state">${status === "pending" ? "ไม่มีคำขอรออนุมัติ" : "ไม่มีรายการ"}</div>`}</div>`;
  }

  el.addEventListener("change", (e) => { if (e.target.id === "maFilter") load(); });
  el.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-ma-act]");
    if (!b) return;
    const box = b.closest("[data-ma]");
    const act = b.dataset.maAct;
    const note = box.querySelector("[data-ma-note]").value.trim();
    if (act === "reject" && !note) { toast(ERR.note_required, true); return; }
    if (act === "approve" && !confirm("อนุมัติและเปิดตลาดให้ผู้ขายเสนอราคาทันที?")) return;
    b.disabled = true;
    try {
      const r = await AgroLinkAdminAPI.post(`/admin/market-open-requests/${box.dataset.ma}/${act}`, { note: note || undefined });
      toast(act === "approve" ? `อนุมัติแล้ว — เปิดตลาดถึง ${dt(r.opened_closes_at)}` : "ไม่อนุมัติแล้ว — สหกรณ์เห็นเหตุผล");
      await load();
    } catch (err) { toast(ERR[err.message] || err.message, true); b.disabled = false; }
  });
  document.querySelectorAll('[data-page="market-approvals"]').forEach((x) => x.addEventListener("click", load));
  load();
  setInterval(() => { if (document.visibilityState === "visible") AgroLinkAdminAPI.get("/admin/market-open-requests?status=pending").then((d) => badgeCount(d.pending)).catch(() => {}); }, 120000);
}());
