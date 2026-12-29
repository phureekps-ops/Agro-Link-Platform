// ทีมงานอนุมัติการเปิดตลาดประมูลของสหกรณ์รายเดียว (backend/src/routes/adminMarketApproval.js · grant_market_open_approval.sql)
// คำขอจาก RFQ e-Auction (พอร์ทัลสหกรณ์) และความต้องการซื้อ (พอร์ทัลตลาดข้าว/วัตถุดิบ/ปุ๋ย) · อนุมัติ / ไม่อนุมัติพร้อมเหตุผล · ตัวเลขรออนุมัติบนเมนู
// ทีมงานผู้ตั้งตลาดกำหนดวัน-เวลาเปิด/ปิด + เลือกผู้ขายที่เข้าร่วม (grant_market_open_schedule.sql) → ระบบอีเมลแจ้งผู้ซื้อ + ผู้ขายทุกราย
// ต้องใส่ข้อมูลครบก่อนเปิดตลาด (grant_market_terms.sql): สเปค · มาตรฐานสินค้า · เงื่อนไขเพิ่มเติมของผู้ซื้อ · ภาพสินค้า · รายชื่อผู้ขายที่เชิญ
//   ตารางผู้ขายที่มีสินค้าที่จะประมูล (ประกาศขาย/แค็ตตาล็อก/ทะเบียนสินค้า) ให้เลือกเชิญ · คลังมาตรฐานสินค้า (มอก./มกษ./กฎหมาย) แนบไฟล์ได้
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast) และ ../js/market-terms.js (หน้าต่างสเปค/มาตรฐาน/เงื่อนไข/ภาพ)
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
    invalid_invite_org_ids: "เลือกผู้ขายได้ 1–100 ราย", invalid_invited_seller: "มีผู้ขายที่ยังไม่ยืนยันตัวตนหรือบทบาทไม่ตรงกับตลาดนี้", cannot_invite_requester: "เชิญสหกรณ์ผู้ขอเป็นผู้ขายไม่ได้", invite_choose: "เลือกผู้ขายที่จะเชิญอย่างน้อย 1 รายจากตาราง",
    market_setup_incomplete: "ข้อมูลยังไม่ครบ", standard_code_taken: "รหัสมาตรฐานนี้มีอยู่แล้ว", invalid_standard: "ข้อมูลมาตรฐานไม่ถูกต้อง (รหัส/ชื่อ · ลิงก์ต้องขึ้นต้น https://)", request_not_pending: "คำขอนี้ถูกดำเนินการไปแล้ว — โหลดใหม่", rfq_not_open: "ประกาศ RFQ ปิดไปแล้ว อนุมัติไม่ได้", auction_already_exists: "ประกาศนี้มีประมูลอยู่แล้ว", round_not_pending_approval: "รอบนี้ไม่ได้รออนุมัติแล้ว" };
  const ROLE = { InputSupplier: "ผู้ขายปัจจัยการผลิต", FeedSupplier: "ผู้ขายวัตถุดิบอาหารสัตว์", Mill: "โรงสี", Cooperative: "สหกรณ์", RiceCollector: "ลานรับซื้อพืชผล", AgriCommunityEnterprise: "วิสาหกิจชุมชน", MachineryService: "บริการเครื่องจักร", DryingYardService: "ลานตาก", Logistics: "ขนส่ง", Buyer: "ผู้ซื้อ",
    SeafoodSupplier: "ผู้จำหน่ายอาหารทะเล", MeatSupplier: "ผู้จำหน่ายเนื้อสัตว์", ProduceSupplier: "ผู้จำหน่ายผักผลไม้" };
  let SEQ = 0;
  const pad = (n) => String(n).padStart(2, "0");
  /** ค่าสำหรับ input datetime-local (เวลาเครื่องผู้ใช้ = เวลาไทยของทีมงาน) */
  const local = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const picked = new Map(); // request_id → Set(org_id)
  const MISSING = { spec: "สเปคสินค้า", standards: "มาตรฐานสินค้า", conditions: "เงื่อนไขเพิ่มเติมของผู้ซื้อ", product_image: "ภาพสินค้า", invited_sellers: "รายชื่อผู้ขายที่เชิญ" };
  const checks = new Map(); // request_id → checklist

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
          ${noticeLine(q.notices)}
          <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-mt-open="${escapeHtml(q.request_id)}">📋 สเปค มาตรฐาน เงื่อนไข & ภาพสินค้าที่ประกาศ</button></div>` : ""}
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

  /** ฟอร์มตั้งตลาด: ข้อมูลที่ต้องครบ + วัน-เวลาเปิด/ปิด + ตารางผู้ขายที่มีสินค้าให้เลือกเชิญ */
  function setupForm(q) {
    const now = new Date(Date.now() + 60e3);
    const start = q.requested_starts_at && new Date(q.requested_starts_at) > now ? new Date(q.requested_starts_at) : now;
    const close = new Date(start.getTime() + q.duration_minutes * 60e3);
    return `
      <div class="ma-setup" style="border:1px solid #d0d7de; border-radius:10px; padding:10px 12px; margin-top:8px; background:#f8faf9;">
        <div class="detail-line"><strong>ตั้งตลาด</strong> <span class="muted">— ต้องใส่ข้อมูลให้ครบก่อนจึงจะเปิดตลาดได้</span></div>
        <div class="detail-line"><strong>1) ข้อมูลสินค้า</strong> <span data-ma-ck class="muted">กำลังตรวจ…</span></div>
        <div class="action-row" style="margin:4px 0 8px;"><button type="button" class="btn btn-ghost btn-sm" data-mt-open="${escapeHtml(q.request_id)}">📋 สเปค มาตรฐานสินค้า เงื่อนไขผู้ซื้อ & ภาพสินค้า</button></div>
        <div class="detail-line"><strong>2) วัน-เวลา</strong> <span class="muted">(เวลาตามเครื่องของท่าน · ค่าเริ่มต้นตามที่สหกรณ์ขอ)</span></div>
        <div class="action-row" style="flex-wrap:wrap; gap:10px;">
          <label>เปิดรับราคา <input type="datetime-local" data-ma-start value="${local(start)}" min="${local(new Date())}"></label>
          <label>ปิดรับราคา <input type="datetime-local" data-ma-close value="${local(close)}"></label>
          <span class="muted" data-ma-dur></span>
        </div>
        <div class="detail-line" style="margin-top:8px;"><strong>3) ผู้ขายที่เชิญเข้าร่วมประมูล</strong> <span class="muted">(บังคับ · ผู้ที่ไม่ได้เชิญจะไม่เห็นตลาดนี้)</span></div>
        <div class="action-row" style="flex-wrap:wrap; gap:8px;">
          <input type="search" data-ma-q placeholder="ค้นชื่อผู้ขาย" style="max-width:220px;">
          <label class="muted"><input type="checkbox" data-ma-only checked> เฉพาะผู้ที่มีสินค้านี้</label>
          ${q.kind === "rfq_auction" ? `<label class="muted"><input type="checkbox" data-ma-all> ทุกประเภทองค์กร</label>` : ""}
          <button type="button" class="btn btn-ghost btn-sm" data-ma-pickall>เลือกทุกรายที่มีสินค้า</button>
          <strong data-ma-picked>เลือกแล้ว 0 ราย</strong>
        </div>
        <div data-ma-list style="max-height:340px; overflow:auto; border:1px solid #e5e7eb; border-radius:8px; background:#fff; margin-top:6px;"></div>
        <div class="detail-line muted" style="margin-top:6px;">อนุมัติแล้วระบบส่งอีเมลถึงสหกรณ์ผู้ซื้อและผู้ขายที่เชิญ พร้อมแนบ PDF สเปค/มาตรฐาน/เงื่อนไข ไฟล์มาตรฐาน และภาพสินค้า · ผู้ขายเห็นเอกสารเดียวกันในพอร์ทัล</div>
        <div class="action-row" style="flex-wrap:wrap; margin-top:6px;">
          <input type="text" data-ma-note maxlength="500" placeholder="หมายเหตุ / เหตุผล (บังคับเมื่อไม่อนุมัติ)" style="min-width:260px; flex:1;">
          <button type="button" class="btn btn-approve btn-sm" data-ma-act="approve">อนุมัติ — ตั้งตลาด</button>
          <button type="button" class="btn btn-decline btn-sm" data-ma-act="reject">ไม่อนุมัติ</button>
        </div>
      </div>`;
  }

  async function loadCheck(box) {
    const out = box.querySelector("[data-ma-ck]");
    try {
      const v = await AgroLinkAdminAPI.get(`/market-terms/${box.dataset.ma}`);
      checks.set(box.dataset.ma, v.checklist);
      out.innerHTML = Object.keys(v.checklist).map((k) => `<span class="badge ${v.checklist[k] ? "status-approved" : "status-pending"}" style="margin-right:4px;">${v.checklist[k] ? "✓" : "✗"} ${MISSING[k]}</span>`).join("")
        + `<span class="muted"> · มาตรฐาน ${v.standards.length} · เงื่อนไข ${v.conditions.length} ข้อ · ภาพ ${v.attachments.filter((a) => a.is_image).length}</span>`;
    } catch (err) { out.textContent = `ตรวจไม่ได้: ${err.message}`; }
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
    const prod = [];
    if (x.listing_count) prod.push(`ประกาศขาย ${money(x.listed_tons)} ตัน${x.listing_grades.length ? ` (${x.listing_grades.map(escapeHtml).join(", ")})` : ""}${x.listing_min_price ? ` · ~${money(x.listing_min_price)} บาท/ตัน` : ""}${x.listing_provinces.length ? ` · ${x.listing_provinces.map(escapeHtml).join(", ")}` : ""}`);
    if (x.catalog_count) prod.push(`แค็ตตาล็อก ${x.catalog_count} รายการ: ${x.catalog_names.map(escapeHtml).join(" / ")}${x.catalog_min_price ? ` · เริ่ม ${money(x.catalog_min_price)} ${escapeHtml(x.catalog_price_unit || "")}` : ""}`);
    if (x.has_registration) prod.push("ทะเบียนสินค้าตรวจแล้ว");
    return `<tr style="${x.has_product ? "" : "opacity:.7;"}">
      <td><input type="checkbox" data-ma-seller="${escapeHtml(x.org_id)}" ${set.has(x.org_id) ? "checked" : ""}></td>
      <td><strong>${escapeHtml(x.org_name)}</strong><div class="muted" style="font-size:12px;">${(x.roles || []).map((r) => escapeHtml(ROLE[r] || r)).join(", ")}${x.region_code ? ` · ${escapeHtml(x.region_code)}` : ""}</div></td>
      <td style="font-size:12.5px;">${prod.length ? prod.join("<br>") : '<span class="muted">ไม่พบสินค้านี้ในระบบ</span>'}</td>
      <td style="font-size:12.5px;">${x.has_license ? "✅ ใบอนุญาตขาย" : '<span class="muted">—</span>'}</td>
      <td style="font-size:12.5px;">${x.has_email ? "📧 มี" : '<span style="color:#9a5b00;">ไม่มีอีเมล</span>'}</td></tr>`;
  }

  const lastSellers = new Map(); // request_id → sellers
  async function loadSellers(box) {
    const id = box.dataset.ma;
    const set = picked.get(id) || new Set();
    picked.set(id, set);
    const list = box.querySelector("[data-ma-list]");
    const q = box.querySelector("[data-ma-q]").value.trim();
    const all = box.querySelector("[data-ma-all]") && box.querySelector("[data-ma-all]").checked ? "&all=1" : "";
    const only = box.querySelector("[data-ma-only]").checked ? "&only_product=1" : "";
    list.innerHTML = `<div class="muted" style="padding:8px;">กำลังโหลด…</div>`;
    try {
      const d = await AgroLinkAdminAPI.get(`/admin/market-open-requests/${id}/sellers?q=${encodeURIComponent(q)}${all}${only}`);
      if (!box.dataset.maInit) { d.sellers.filter((x) => x.invited).forEach((x) => set.add(x.org_id)); box.dataset.maInit = "1"; }
      lastSellers.set(id, d.sellers);
      const term = d.product_terms && (d.product_terms.npk || (d.product_terms.words || []).join(", "));
      list.innerHTML = d.sellers.length ? `
        <div class="muted" style="padding:6px 8px; font-size:12.5px;">ผู้ขายที่มีสินค้านี้ ${d.with_product} ราย${term ? ` · ค้นจาก "${escapeHtml(term)}"` : ""}${d.roles ? ` · บทบาท ${d.roles.map((r) => escapeHtml(ROLE[r] || r)).join(", ")}` : ""}</div>
        <table style="width:100%; border-collapse:collapse; font-size:13px;" class="ma-sellers">
          <thead><tr style="text-align:left; background:#f3f6f4;"><th style="padding:6px;"></th><th style="padding:6px;">ผู้ขาย</th><th style="padding:6px;">สินค้าที่มี</th><th style="padding:6px;">เอกสาร</th><th style="padding:6px;">อีเมล</th></tr></thead>
          <tbody>${d.sellers.map((x) => sellerRow(x, set)).join("")}</tbody></table>`
        : `<div class="muted" style="padding:8px;">${only ? "ยังไม่พบผู้ขายที่มีสินค้านี้ในระบบ — ยกเลิก \"เฉพาะผู้ที่มีสินค้านี้\" เพื่อดูผู้ขายทุกรายในบทบาทที่ตรงกัน" : "ไม่พบผู้ขายที่ยืนยันตัวตนแล้ว"}</div>`;
      list.querySelectorAll("td").forEach((td) => { td.style.padding = "6px"; td.style.borderBottom = "1px solid #f1f1f1"; td.style.verticalAlign = "top"; });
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
    el.querySelectorAll(".ma-setup").forEach((x) => { const box = x.closest("[data-ma]"); durText(box); loadCheck(box); loadSellers(box); });
  }

  let searchT = null;
  el.addEventListener("change", (e) => {
    if (e.target.id === "maFilter") { load(); return; }
    const box = e.target.closest("[data-ma]");
    if (!box) return;
    if (e.target.matches("[data-ma-start], [data-ma-close]")) durText(box);
    if (e.target.matches("[data-ma-all], [data-ma-only]")) loadSellers(box);
    if (e.target.matches("[data-ma-seller]")) {
      const set = picked.get(box.dataset.ma) || new Set();
      picked.set(box.dataset.ma, set);
      if (e.target.checked) set.add(e.target.dataset.maSeller); else set.delete(e.target.dataset.maSeller);
      box.querySelector("[data-ma-picked]").textContent = `เลือกแล้ว ${set.size} ราย`;
    }
  });
  // หน้าต่างสเปค/มาตรฐาน/เงื่อนไข/ภาพปิดแล้ว → ตรวจรายการที่ต้องครบใหม่
  el.addEventListener("mt-changed", (e) => { const box = e.target.closest("[data-ma]"); if (box && box.querySelector("[data-ma-ck]")) loadCheck(box); });
  el.addEventListener("input", (e) => {
    if (!e.target.matches("[data-ma-q]")) return;
    const box = e.target.closest("[data-ma]");
    clearTimeout(searchT);
    searchT = setTimeout(() => loadSellers(box), 300);
  });
  el.addEventListener("click", async (e) => {
    const pa = e.target.closest("[data-ma-pickall]");
    if (pa) {
      const box = pa.closest("[data-ma]");
      const set = picked.get(box.dataset.ma) || new Set(); picked.set(box.dataset.ma, set);
      (lastSellers.get(box.dataset.ma) || []).filter((x) => x.has_product).forEach((x) => set.add(x.org_id));
      box.querySelectorAll("[data-ma-seller]").forEach((c) => { c.checked = set.has(c.dataset.maSeller); });
      box.querySelector("[data-ma-picked]").textContent = `เลือกแล้ว ${set.size} ราย`;
      return;
    }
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
      const ck = checks.get(box.dataset.ma) || {};
      const miss = Object.keys(MISSING).filter((k) => k !== "invited_sellers" && ck[k] === false);
      if (miss.length) { toast(`ข้อมูลยังไม่ครบ: ${miss.map((k) => MISSING[k]).join(", ")} — กดปุ่ม "📋 สเปค มาตรฐานสินค้า…" เพื่อเพิ่ม`, true); return; }
      const set = picked.get(box.dataset.ma) || new Set();
      if (!set.size) { toast(ERR.invite_choose, true); return; }
      body.invite_org_ids = [...set];
      const who = `ผู้ขายที่เชิญ ${set.size} ราย`;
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
    } catch (err) {
      const miss = err.body && err.body.missing ? `: ${err.body.missing.map((k) => MISSING[k] || k).join(", ")}` : "";
      toast(`${ERR[err.message] || err.message}${miss}`, true); b.disabled = false;
    }
  });
  document.querySelectorAll('[data-page="market-approvals"]').forEach((x) => x.addEventListener("click", load));
  load();
  setInterval(() => { if (document.visibilityState === "visible") AgroLinkAdminAPI.get("/admin/market-open-requests?status=pending").then((d) => badgeCount(d.pending)).catch(() => {}); }, 120000);
}());
