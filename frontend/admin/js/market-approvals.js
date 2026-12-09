// ทีมงานอนุมัติการเปิดตลาดประมูลของสหกรณ์รายเดียว (backend/src/routes/adminMarketApproval.js · grant_market_open_approval.sql)
// คำขอจาก RFQ e-Auction (พอร์ทัลสหกรณ์) และความต้องการซื้อ (พอร์ทัลตลาดข้าว/วัตถุดิบ/ปุ๋ย) · อนุมัติ / ไม่อนุมัติพร้อมเหตุผล · ตัวเลขรออนุมัติบนเมนู
// ทีมงานผู้ตั้งตลาดกำหนดวัน-เวลาเปิด/ปิด + เลือกผู้ขายที่เข้าร่วม (grant_market_open_schedule.sql) → ระบบอีเมลแจ้งผู้ซื้อ + ผู้ขายทุกราย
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
  const ERR = { note_required: "ต้องระบุเหตุผลที่ไม่อนุมัติ", invalid_starts_at: "วัน-เวลาเปิดต้องไม่ย้อนหลัง และไม่เกิน 90 วันข้างหน้า", invalid_closes_at: "วัน-เวลาปิดต้องหลังเวลาเปิดอย่างน้อย 5 นาที และเปิดไม่เกิน 30 วัน",
    invalid_invite_org_ids: "เลือกผู้ขายได้ 1–100 ราย", invalid_invited_seller: "มีผู้ขายที่ยังไม่ยืนยันตัวตนหรือบทบาทไม่ตรงกับตลาดนี้", cannot_invite_requester: "เชิญสหกรณ์ผู้ขอเป็นผู้ขายไม่ได้", invite_choose: "เลือกผู้ขายอย่างน้อย 1 ราย หรือเลือก \"ผู้ขายที่มีคุณสมบัติทุกราย\"", request_not_pending: "คำขอนี้ถูกดำเนินการไปแล้ว — โหลดใหม่", rfq_not_open: "ประกาศ RFQ ปิดไปแล้ว อนุมัติไม่ได้", auction_already_exists: "ประกาศนี้มีประมูลอยู่แล้ว", round_not_pending_approval: "รอบนี้ไม่ได้รออนุมัติแล้ว" };
  const ROLE = { InputSupplier: "ผู้ขายปัจจัยการผลิต", FeedSupplier: "ผู้ขายวัตถุดิบอาหารสัตว์", Mill: "โรงสี", Cooperative: "สหกรณ์", RiceCollector: "ผู้รวบรวม/ลาน", AgriCommunityEnterprise: "วิสาหกิจชุมชน", MachineryService: "บริการเครื่องจักร", DryingYardService: "ลานตาก", Logistics: "ขนส่ง", Buyer: "ผู้ซื้อ" };
  let SEQ = 0;
  const pad = (n) => String(n).padStart(2, "0");
  /** ค่าสำหรับ input datetime-local (เวลาเครื่องผู้ใช้ = เวลาไทยของทีมงาน) */
  const local = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const picked = new Map(); // request_id → Set(org_id)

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
        <div class="detail-line">สหกรณ์ขอเปิดตลาด <strong>${dur(q.duration_minutes)}</strong> · ${q.bid_visibility === "sealed" ? "ปิดราคาจนปิดประมูล" : "เห็นราคาต่ำสุดแบบเรียลไทม์"} · ใบเสนอราคาที่ได้รับแล้ว ${q.quote_count} ใบ${q.rfq_status !== "open" ? ` · <span style="color:#b42318;">ประกาศสถานะ ${escapeHtml(q.rfq_status)}</span>` : ""}</div>`;
    }
    return `
      <div class="detail-line"><strong>${escapeHtml(q.round_no)} — ${escapeHtml(q.product_description)}</strong>${q.commodity_domain ? ` · ${escapeHtml(DOMAIN[q.commodity_domain] || q.commodity_domain)}` : ""}</div>
      <div class="detail-line">ปริมาณ <strong>${q.original_quantity && q.original_unit && q.original_unit !== "ton" ? `${money(q.original_quantity)} ${escapeHtml(UNIT[q.original_unit] || q.original_unit)} (${money(q.round_tons)} ตัน)` : `${money(q.round_tons)} ตัน`}</strong>${q.round_target_price ? ` · ราคาเป้าหมาย ${money(q.round_target_price)} บาท/ตัน` : ""}</div>
      <div class="detail-line muted">ส่งมอบ ${escapeHtml(q.delivery_from || "-")} – ${escapeHtml(q.delivery_to || "-")}${q.delivery_province ? ` · จ.${escapeHtml(q.delivery_province)}` : ""}${q.payment_terms ? ` · ชำระเงิน: ${escapeHtml(q.payment_terms)}` : ""}</div>
      <div class="detail-line">วิธีจัดซื้อ: ${escapeHtml(METHOD[q.procurement_method] || q.procurement_method || "-")}${q.invited_count ? ` · เชิญ ${q.invited_count} ราย` : ""} · จัดสรรด้วย${q.allocation_method === "score" ? "คะแนนจับคู่" : "ต้นทุนถึงจุดรับต่ำสุด"} · สหกรณ์ขอเปิดตลาด <strong>${dur(q.duration_minutes)}</strong>${q.requested_starts_at ? ` (ขอเริ่ม ${dt(q.requested_starts_at)})` : ""}</div>`;
  }

  function card(q) {
    const [label, cls] = ST[q.status] || [q.status, "status-pending"];
    return `
      <div class="item-card" data-ma="${escapeHtml(q.request_id)}" style="grid-column:1/-1;">
        <div class="row"><span class="title">${q.kind === "rfq_auction" ? "🏆 ประมูล e-Auction จาก RFQ" : "🌾 ความต้องการซื้อ (ตลาดข้าว/วัตถุดิบ/ปุ๋ย)"} — ${escapeHtml(q.org_name)}</span><span class="badge ${cls}">${label}</span></div>
        <div class="detail-line muted">สหกรณ์${q.plan_tier ? ` · แพ็กเกจ ${escapeHtml(TIER[q.plan_tier] || q.plan_tier)}` : ""} · ขอเมื่อ ${dt(q.created_at)}</div>
        ${detail(q)}
        ${q.status === "approved" ? `<div class="detail-line" style="color:#1f7a3a;">เปิดตลาด ${dt(q.opened_starts_at)} – ${dt(q.opened_closes_at)} · ${q.admin_invited_count ? `เฉพาะผู้ขายที่เลือก ${q.admin_invited_count} ราย` : "ผู้ขายที่มีคุณสมบัติทุกราย"}${q.decision_note ? ` · ${escapeHtml(q.decision_note)}` : ""}</div>
          ${noticeLine(q.notices)}` : ""}
        ${q.status === "rejected" ? `<div class="detail-line" style="color:#b42318;">เหตุผล: ${escapeHtml(q.decision_note || "")}</div>` : ""}
        ${q.decided_by && q.status !== "pending" ? `<div class="detail-line muted">${escapeHtml(q.decided_by)} · ${dt(q.decided_at)}</div>` : ""}
        ${q.status === "pending" ? setupForm(q) : ""}
      </div>`;
  }

  function noticeLine(n) {
    if (!n || !n.total) return "";
    const parts = [`ส่งแล้ว ${n.sent}`, n.pending ? `รอส่ง ${n.pending}` : "", n.no_email ? `ไม่มีอีเมล ${n.no_email}` : "", n.failed ? `ส่งไม่สำเร็จ ${n.failed}` : "", n.expired ? `หมดอายุ ${n.expired}` : ""].filter(Boolean);
    return `<div class="detail-line muted" data-ma-notices>📧 อีเมลแจ้งผู้ซื้อ + ผู้ขาย ${n.total} ราย: ${parts.join(" · ")}</div>`;
  }

  /** ฟอร์มตั้งตลาด: วัน-เวลาเปิด/ปิด + ผู้ขายที่เข้าร่วม */
  function setupForm(q) {
    const now = new Date(Date.now() + 60e3);
    const start = q.requested_starts_at && new Date(q.requested_starts_at) > now ? new Date(q.requested_starts_at) : now;
    const close = new Date(start.getTime() + q.duration_minutes * 60e3);
    const preInvited = q.kind === "sourcing_round" && q.invited_count > 0;
    return `
      <div class="ma-setup" style="border:1px solid #d0d7de; border-radius:10px; padding:10px 12px; margin-top:8px; background:#f8faf9;">
        <div class="detail-line"><strong>ตั้งตลาด</strong> <span class="muted">(เวลาตามเครื่องของท่าน · ค่าเริ่มต้นตามที่สหกรณ์ขอ)</span></div>
        <div class="action-row" style="flex-wrap:wrap; gap:10px;">
          <label>เปิดรับราคา <input type="datetime-local" data-ma-start value="${local(start)}" min="${local(new Date())}"></label>
          <label>ปิดรับราคา <input type="datetime-local" data-ma-close value="${local(close)}"></label>
          <span class="muted" data-ma-dur></span>
        </div>
        <div class="detail-line" style="margin-top:6px;"><strong>ผู้ขายที่เข้าร่วม</strong></div>
        <div class="action-row" style="flex-wrap:wrap; gap:14px;">
          <label><input type="radio" name="ma-who-${escapeHtml(q.request_id)}" value="all" data-ma-who ${preInvited ? "" : "checked"}> ${preInvited ? "ตามรายชื่อที่สหกรณ์เชิญไว้" : "ผู้ขายที่มีคุณสมบัติทุกราย"}</label>
          <label><input type="radio" name="ma-who-${escapeHtml(q.request_id)}" value="pick" data-ma-who ${preInvited ? "" : ""}> เลือกเฉพาะราย (ผู้อื่นไม่เห็นตลาดนี้)</label>
        </div>
        <div data-ma-pick style="display:none; margin-top:6px;">
          <div class="action-row" style="flex-wrap:wrap; gap:8px;">
            <input type="search" data-ma-q placeholder="ค้นชื่อผู้ขาย" style="max-width:240px;">
            ${q.kind === "rfq_auction" ? `<label class="muted"><input type="checkbox" data-ma-all> แสดงทุกประเภทองค์กร</label>` : ""}
            <span class="muted" data-ma-picked>เลือกแล้ว 0 ราย</span>
          </div>
          <div data-ma-list style="max-height:260px; overflow:auto; border:1px solid #e5e7eb; border-radius:8px; background:#fff; margin-top:6px;"></div>
        </div>
        <div class="detail-line muted" style="margin-top:6px;">อนุมัติแล้วระบบส่งอีเมลแจ้งสหกรณ์ผู้ซื้อ และผู้ขายทุกรายที่เข้าร่วมตลาดนี้ (องค์กรที่ตั้งอีเมลรับแจ้งเตือนไว้ · ตั้งได้ที่หน้า "จัดการบทบาทธุรกิจ")</div>
        <div class="action-row" style="flex-wrap:wrap; margin-top:6px;">
          <input type="text" data-ma-note maxlength="500" placeholder="หมายเหตุ / เหตุผล (บังคับเมื่อไม่อนุมัติ)" style="min-width:260px; flex:1;">
          <button type="button" class="btn btn-approve btn-sm" data-ma-act="approve">อนุมัติ — ตั้งตลาด</button>
          <button type="button" class="btn btn-decline btn-sm" data-ma-act="reject">ไม่อนุมัติ</button>
        </div>
      </div>`;
  }

  function durText(box) {
    const s = new Date(box.querySelector("[data-ma-start]").value);
    const c = new Date(box.querySelector("[data-ma-close]").value);
    const m = Math.round((c - s) / 60e3);
    const out = box.querySelector("[data-ma-dur]");
    if (!out) return;
    if (!(m > 0)) { out.textContent = "เวลาปิดต้องหลังเวลาเปิด"; out.style.color = "#b42318"; return; }
    out.style.color = "";
    const d = Math.floor(m / 1440); const h = Math.floor((m % 1440) / 60); const mm = m % 60;
    out.textContent = `เปิด ${[d ? `${d} วัน` : "", h ? `${h} ชม.` : "", mm ? `${mm} นาที` : ""].filter(Boolean).join(" ")}`;
  }

  function sellerRow(x, set) {
    const flags = [
      x.has_email ? "📧 มีอีเมลรับแจ้งเตือน" : `<span style="color:#9a5b00;">ยังไม่ตั้งอีเมล (ไม่ได้รับอีเมลแจ้ง)</span>`,
      x.listed_tons > 0 ? `ประกาศขาย ${money(x.listed_tons)} ตัน` : "",
      x.has_license ? "✅ ใบอนุญาตขาย" : "",
    ].filter(Boolean).join(" · ");
    return `<label style="display:flex; gap:8px; padding:6px 10px; border-bottom:1px solid #f1f1f1; align-items:flex-start;">
      <input type="checkbox" data-ma-seller="${escapeHtml(x.org_id)}" ${set.has(x.org_id) ? "checked" : ""}>
      <span><strong>${escapeHtml(x.org_name)}</strong> <span class="muted">· ${(x.roles || []).map((r) => escapeHtml(ROLE[r] || r)).join(", ")}${x.region_code ? ` · ${escapeHtml(x.region_code)}` : ""}</span><br><span class="muted" style="font-size:12px;">${flags}</span></span></label>`;
  }

  async function loadSellers(box) {
    const id = box.dataset.ma;
    const set = picked.get(id) || new Set();
    picked.set(id, set);
    const list = box.querySelector("[data-ma-list]");
    const q = box.querySelector("[data-ma-q]").value.trim();
    const all = box.querySelector("[data-ma-all]") && box.querySelector("[data-ma-all]").checked ? "&all=1" : "";
    list.innerHTML = `<div class="muted" style="padding:8px;">กำลังโหลด…</div>`;
    try {
      const d = await AgroLinkAdminAPI.get(`/admin/market-open-requests/${id}/sellers?q=${encodeURIComponent(q)}${all}`);
      if (!box.dataset.maInit) { d.sellers.filter((x) => x.invited).forEach((x) => set.add(x.org_id)); box.dataset.maInit = "1"; }
      list.innerHTML = d.sellers.length ? d.sellers.map((x) => sellerRow(x, set)).join("") : `<div class="muted" style="padding:8px;">ไม่พบผู้ขายที่ยืนยันตัวตนแล้ว${d.roles ? ` ในบทบาท ${d.roles.map((r) => ROLE[r] || r).join(", ")}` : ""}</div>`;
      box.querySelector("[data-ma-picked]").textContent = `เลือกแล้ว ${set.size} ราย`;
    } catch (err) { list.innerHTML = `<div class="muted" style="padding:8px;">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`; }
  }

  function render(d, status) {
    el.innerHTML = `
      <div class="action-row" style="margin-bottom:10px;">
        <select id="maFilter" style="max-width:220px;">${[["pending", `รออนุมัติ (${d.pending})`], ["approved", "อนุมัติแล้ว"], ["rejected", "ไม่อนุมัติ"], ["withdrawn", "สหกรณ์ถอนคำขอ"], ["", "ทั้งหมด"]]
          .map(([v, l]) => `<option value="${v}"${v === status ? " selected" : ""}>${l}</option>`).join("")}</select>
      </div>
      <div class="card-list">${d.requests.length ? d.requests.map(card).join("") : `<div class="empty-state">${status === "pending" ? "ไม่มีคำขอรออนุมัติ" : "ไม่มีรายการ"}</div>`}</div>`;
    el.querySelectorAll(".ma-setup").forEach((x) => durText(x.closest("[data-ma]")));
  }

  let searchT = null;
  el.addEventListener("change", (e) => {
    if (e.target.id === "maFilter") { load(); return; }
    const box = e.target.closest("[data-ma]");
    if (!box) return;
    if (e.target.matches("[data-ma-start], [data-ma-close]")) durText(box);
    if (e.target.matches("[data-ma-who]")) {
      const pick = e.target.value === "pick";
      box.querySelector("[data-ma-pick]").style.display = pick ? "" : "none";
      if (pick && !box.dataset.maLoaded) { box.dataset.maLoaded = "1"; loadSellers(box); }
    }
    if (e.target.matches("[data-ma-all]")) loadSellers(box);
    if (e.target.matches("[data-ma-seller]")) {
      const set = picked.get(box.dataset.ma) || new Set();
      picked.set(box.dataset.ma, set);
      if (e.target.checked) set.add(e.target.dataset.maSeller); else set.delete(e.target.dataset.maSeller);
      box.querySelector("[data-ma-picked]").textContent = `เลือกแล้ว ${set.size} ราย`;
    }
  });
  el.addEventListener("input", (e) => {
    if (!e.target.matches("[data-ma-q]")) return;
    const box = e.target.closest("[data-ma]");
    clearTimeout(searchT);
    searchT = setTimeout(() => loadSellers(box), 300);
  });
  el.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-ma-act]");
    if (!b) return;
    const box = b.closest("[data-ma]");
    const act = b.dataset.maAct;
    const note = box.querySelector("[data-ma-note]").value.trim();
    if (act === "reject" && !note) { toast(ERR.note_required, true); return; }
    const body = { note: note || undefined };
    if (act === "approve") {
      const s = new Date(box.querySelector("[data-ma-start]").value);
      const c = new Date(box.querySelector("[data-ma-close]").value);
      if (Number.isNaN(s.getTime())) { toast(ERR.invalid_starts_at, true); return; }
      if (Number.isNaN(c.getTime()) || c <= s) { toast(ERR.invalid_closes_at, true); return; }
      body.starts_at = s.toISOString();
      body.closes_at = c.toISOString();
      const pick = box.querySelector("[data-ma-who]:checked").value === "pick";
      const set = picked.get(box.dataset.ma) || new Set();
      if (pick && !set.size) { toast(ERR.invite_choose, true); return; }
      if (pick) body.invite_org_ids = [...set];
      const who = pick ? `ผู้ขายที่เลือก ${set.size} ราย` : "ผู้ขายที่มีคุณสมบัติทุกราย";
      if (!confirm(`ตั้งตลาด ${dt(s)} – ${dt(c)}\nผู้เข้าร่วม: ${who}\nระบบจะส่งอีเมลแจ้งผู้ซื้อและผู้ขาย — ยืนยัน?`)) return;
    }
    b.disabled = true;
    try {
      const r = await AgroLinkAdminAPI.post(`/admin/market-open-requests/${box.dataset.ma}/${act}`, body);
      const n = r.notices;
      toast(act === "approve"
        ? `ตั้งตลาดแล้ว ${dt(r.opened_starts_at)} – ${dt(r.opened_closes_at)}${n ? ` · อีเมลแจ้ง ${n.with_email} ราย${n.no_email ? ` (ไม่มีอีเมล ${n.no_email})` : ""}` : ""}`
        : "ไม่อนุมัติแล้ว — สหกรณ์เห็นเหตุผล");
      await load();
    } catch (err) { toast(ERR[err.message] || err.message, true); b.disabled = false; }
  });
  document.querySelectorAll('[data-page="market-approvals"]').forEach((x) => x.addEventListener("click", load));
  load();
  setInterval(() => { if (document.visibilityState === "visible") AgroLinkAdminAPI.get("/admin/market-open-requests?status=pending").then((d) => badgeCount(d.pending)).catch(() => {}); }, 120000);
}());
