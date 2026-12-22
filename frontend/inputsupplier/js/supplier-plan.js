// แพ็กเกจพอร์ทัลผู้จำหน่ายสินค้า/ปัจจัยการผลิต ฟรี / Pro / Max (backend /supplier-plan · grant_supplier_plans.sql)
// - แบ่งหน้าเป็นเมนู จัดกลุ่มตามแพ็กเกจ (ทีมงานย้ายเมนูข้ามแพ็กเกจได้ — อ่านจาก /supplier-plan ทุกครั้ง)
// - เมนูที่แพ็กเกจปัจจุบันใช้ไม่ได้: กดแล้วไปหน้า "แพ็กเกจของฉัน" พร้อมบอกแพ็กเกจที่ต้องใช้
// - องค์กรที่ไม่อยู่ใต้แพ็กเกจ (กองทุน/วิสาหกิจชุมชนที่เปิดหน้านี้ใน iframe ฯลฯ) เห็นทุกเมนูโดยไม่มีหน้าแพ็กเกจ
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkInputSupplierAPI, toast, escapeHtml)
(function supplierPlan() {
  const nav = document.getElementById("spNav");
  const box = document.getElementById("supplierPlanSection");
  if (!nav || !box || typeof AgroLinkInputSupplierAPI === "undefined") return;
  const API = AgroLinkInputSupplierAPI;
  const TIER_TH = { free: "ฟรี", pro: "Pro", max: "Max" };
  const RANK = { free: 0, pro: 1, max: 2 };
  const ST = { pending: ["รอทีมงานตรวจ", "status-pending"], approved: ["อนุมัติแล้ว", "status-approved"], rejected: ["ไม่อนุมัติ", "status-declined"], cancelled: ["ยกเลิก", "status-declined"] };
  const ERR = { request_pending: "มีคำขอที่รอทีมงานตรวจอยู่แล้ว — ยกเลิกคำขอเดิมก่อนถ้าต้องการแก้", owner_only: "บัญชีเจ้าหน้าที่ยื่นคำขอแทนองค์กรไม่ได้ — ให้ผู้ดูแลบัญชีองค์กรเข้าสู่ระบบ",
    invalid_input: "ข้อมูลไม่ถูกต้อง", request_not_pending: "คำขอนี้ตัดสินแล้ว" };
  const FIELD = { tier: "แพ็กเกจ", months: "จำนวนเดือน", paid_on: "วันที่โอน (ไม่เกินวันนี้)", bank_ref: "เลขอ้างอิงการโอน (3–80 ตัวอักษร)" };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error] || e.message; };
  const esc = typeof escapeHtml === "function" ? escapeHtml : (v) => String(v == null ? "" : v);
  const money = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const day = (v) => (v ? new Date(v).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" }) : "–");
  const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  // หน้าที่ใช้ได้ทุกแพ็กเกจ (ไม่อยู่ในรายการเมนูของแพ็กเกจ)
  const FIXED = [["overview", "📊 ภาพรวม & พื้นที่ให้บริการ"], ["fees", "💳 ค่าธรรมเนียมการขาย"]];
  const ICON = { catalog: "📦", orders: "🧾", rfq: "📢", auction: "🏆", contracts: "📄", group_buy: "🚚" };
  let data = null;
  let page = "overview";
  let lockedNote = "";

  function show(key) {
    page = key;
    document.querySelectorAll("[data-sp-page]").forEach((el) => { el.style.display = el.dataset.spPage === key ? "" : "none"; });
    nav.querySelectorAll("[data-go]").forEach((b) => b.classList.toggle("active", b.dataset.go === key));
    window.scrollTo(0, 0);
  }

  function renderNav() {
    const feats = data ? data.features : [];
    const tab = (key, label, f) => {
      const lock = f && f.access !== "full";
      const tag = lock ? `<span class="sp-tag ${f.tier}">${f.access === "read" ? "ดูอย่างเดียว" : `🔒 ${TIER_TH[f.tier]}`}</span>` : "";
      return `<button type="button" class="sp-tab${lock && f.access === "none" ? " locked" : ""}" data-go="${key}"${f ? ` data-feat="${f.key}"` : ""}>${esc(label)}${tag}</button>`;
    };
    let html = `<div class="sp-grp"><small>ทั่วไป</small><div>${FIXED.map(([k, l]) => tab(k, l)).join("")}<a class="sp-tab" href="market.html" style="text-decoration:none; color:inherit;">🏪 สาขา สินค้า และสต๊อก<span class="sp-tag">ใหม่</span></a>${data && data.applies
      ? tab("plan", `⭐ แพ็กเกจของฉัน`).replace("</button>", `<span class="sp-tag ${data.plan.tier}">${TIER_TH[data.plan.tier]}${data.plan.is_trial ? " ทดลอง" : ""}</span></button>`) : ""}</div></div>`;
    ["free", "pro", "max"].forEach((tier) => {
      const list = feats.filter((f) => f.tier === tier);
      if (!list.length) return;
      const open = !data.applies || RANK[data.plan.tier] >= RANK[tier];
      html += `<div class="sp-grp"><small class="${tier}">${data.applies ? `แพ็กเกจ ${TIER_TH[tier]}${open ? "" : " 🔒"}` : "&nbsp;"}</small><div>${list.map((f) => tab(f.page, `${ICON[f.key] || ""} ${f.label}`, f)).join("")}</div></div>`;
    });
    nav.innerHTML = html;
    nav.querySelectorAll("[data-go]").forEach((b) => b.classList.toggle("active", b.dataset.go === page));
  }

  nav.addEventListener("click", (e) => {
    const b = e.target.closest("[data-go]");
    if (!b) return;
    const f = data && b.dataset.feat ? data.features.find((x) => x.key === b.dataset.feat) : null;
    if (f && f.access === "none") {
      lockedNote = `"${f.label}" ใช้ได้ในแพ็กเกจ ${TIER_TH[f.tier]} ขึ้นไป — ขออัปเกรดได้ด้านล่าง`;
      renderPlan();
      show("plan");
      load(); // ดึงจำนวนสินค้า/สถานะล่าสุด
      return;
    }
    if (b.dataset.go === "plan") { lockedNote = ""; renderPlan(); show("plan"); load(); return; }
    show(b.dataset.go);
  });

  function renderPlan() {
    if (!data || !data.applies) return;
    const p = data.plan;
    const price = (t) => data.tiers.find((x) => x.tier === t).price_monthly;
    const pending = data.requests.find((r) => r.status === "pending");
    const lim = (v) => (v === null ? "ไม่จำกัดจำนวนสินค้า" : `เปิดขายสินค้าได้ ${money(v)} รายการ`);
    const cards = data.tiers.map((t) => {
      const own = data.features.filter((f) => f.tier === t.tier);
      return `<div class="sp-card${p.tier === t.tier ? " on" : ""}"><h3>${TIER_TH[t.tier]}${p.tier === t.tier ? ' <span class="badge status-approved" style="font-size:11px;">แพ็กเกจปัจจุบัน</span>' : ""}</h3>
        <div class="price">${t.tier === "free" ? "ไม่มีค่าใช้จ่าย" : `${money(t.price_monthly)} บาท/เดือน`}</div><div class="inc">${lim(t.product_limit)}</div>
        ${t.tier !== "free" ? `<div class="inc">รวมทุกเมนูของแพ็กเกจ${t.tier === "max" ? "ฟรีและ Pro" : "ฟรี"} และ</div>` : ""}
        <ul>${own.map((f) => `<li>${esc(f.label)}</li>`).join("") || "<li>—</li>"}</ul></div>`;
    }).join("");
    const can = ["pro", "max"].filter((t) => RANK[t] >= RANK[p.tier]);
    box.innerHTML = `${lockedNote ? `<div class="sp-note">🔒 ${esc(lockedNote)}</div>` : ""}
      <div class="sp-cur"><div><div class="muted" style="font-size:12.5px;">แพ็กเกจปัจจุบัน</div><div class="t">${TIER_TH[p.tier]}${p.is_trial ? ' <span class="badge status-pending" style="font-size:12px;">ทดลองใช้</span>' : ""}</div></div>
        <div style="font-size:14px;">${p.tier === "free" ? (p.readonly_tier !== "free" ? `แพ็กเกจ ${TIER_TH[p.plan_tier]} หมดอายุแล้ว — เมนูของแพ็กเกจเดิมยังดูข้อมูลได้ แต่ประกาศ/เสนอราคาใหม่ไม่ได้` : "ใช้เมนูแพ็กเกจฟรีได้ทุกเมนู")
          : `ใช้ได้ถึง <b>${p.expires_at ? day(p.expires_at) : "ไม่มีวันหมดอายุ"}</b>${p.days_left !== null ? ` (อีก ${p.days_left} วัน)` : ""}`}
          <br>สินค้าที่เปิดขาย: <b>${money(data.products.active)}</b>${data.products.limit === null ? " (ไม่จำกัด)" : ` จาก ${money(data.products.limit)} รายการ`}</div></div>
      <div class="sp-grid">${cards}</div>
      ${pending ? `<div class="sp-note">มีคำขอ <b>${TIER_TH[pending.requested_tier]} ${pending.months} เดือน (${money(pending.amount)} บาท)</b> รอทีมงานตรวจรับเงิน — ยื่นเมื่อ ${day(pending.created_at)}
          ${data.can_request ? '<button type="button" class="btn btn-ghost btn-sm" id="spCancel" style="margin-left:8px;">ยกเลิกคำขอ</button>' : ""}</div>`
    : can.length && data.can_request ? `<div class="panel"><div class="section-title" style="font-size:16px;">ขออัปเกรด / ต่ออายุแพ็กเกจ</div>
          ${data.payment_note ? `<p style="font-size:13.5px; margin:-4px 0 10px;"><b>วิธีชำระ:</b> ${esc(data.payment_note)}</p>` : ""}
          <div class="form-grid">
            <div class="field"><label>แพ็กเกจ</label><select id="spTier">${can.map((t) => `<option value="${t}">${TIER_TH[t]} — ${money(price(t))} บาท/เดือน</option>`).join("")}</select></div>
            <div class="field"><label>จำนวนเดือน</label><select id="spMonths">${[1, 3, 6, 12].map((m) => `<option value="${m}">${m} เดือน</option>`).join("")}</select></div>
            <div class="field"><label>วันที่โอน (ถ้าโอนแล้ว)</label><input type="date" id="spPaid" max="${today()}"></div>
            <div class="field"><label>เลขอ้างอิงการโอน (ถ้าโอนแล้ว)</label><input id="spRef" maxlength="80"></div>
            <div class="field" style="grid-column:1/-1;"><label>หมายเหตุถึงทีมงาน (ไม่บังคับ)</label><input id="spNote" maxlength="500"></div>
          </div>
          <div class="detail-line">ยอดชำระ: <b id="spAmount"></b></div>
          <div class="action-row"><button type="button" class="btn btn-primary" id="spSend">ส่งคำขอ</button></div>
          <p class="muted" style="font-size:12.5px;">ทีมงาน AgroLink ตรวจรับเงินแล้วเปิดแพ็กเกจให้ — ต่ออายุแพ็กเกจเดิมก่อนหมดอายุ ระบบนับต่อจากวันหมดอายุเดิม</p></div>`
      : !data.can_request ? '<p class="muted">ผู้ดูแลบัญชีองค์กรเป็นผู้ยื่นขออัปเกรดแพ็กเกจ</p>' : ""}
      ${data.requests.length ? `<div class="section-title" style="font-size:16px; margin-top:16px;">คำขอที่ผ่านมา</div>${data.requests.map((r) => `<div class="item-card"><div class="row">
          <span class="title">${TIER_TH[r.requested_tier]} ${r.months} เดือน · ${money(r.amount)} บาท</span><span class="badge ${ST[r.status][1]}">${ST[r.status][0]}</span></div>
          <div class="detail-line muted">ยื่นเมื่อ ${day(r.created_at)}${r.bank_ref ? ` · อ้างอิง ${esc(r.bank_ref)}` : ""}${r.admin_note ? ` · ทีมงาน: ${esc(r.admin_note)}` : ""}</div></div>`).join("")}` : ""}`;
    const amt = () => { const t = document.getElementById("spTier"); if (t) document.getElementById("spAmount").textContent = `${money(price(t.value) * Number(document.getElementById("spMonths").value))} บาท`; };
    if (document.getElementById("spTier")) {
      ["spTier", "spMonths"].forEach((id) => document.getElementById(id).addEventListener("change", amt));
      amt();
      document.getElementById("spSend").addEventListener("click", async () => {
        const v = (id) => document.getElementById(id).value.trim();
        try {
          await API.post("/supplier-plan/requests", { tier: v("spTier"), months: Number(v("spMonths")), paid_on: v("spPaid") || null, bank_ref: v("spRef") || null, note: v("spNote") || null });
          toast("ส่งคำขอแล้ว — รอทีมงานตรวจรับเงิน");
          lockedNote = "";
          load();
        } catch (err) { toast(errText(err), true); }
      });
    }
    if (document.getElementById("spCancel")) {
      document.getElementById("spCancel").addEventListener("click", async () => {
        try { await API.post(`/supplier-plan/requests/${pending.request_id}/cancel`, {}); toast("ยกเลิกคำขอแล้ว"); load(); } catch (err) { toast(errText(err), true); }
      });
    }
  }

  async function load() {
    try { data = await API.get("/supplier-plan"); } catch (err) { data = null; }
    // โหลดแพ็กเกจไม่สำเร็จ (เช่น ยังไม่ได้รัน SQL) = แสดงทุกเมนูโดยไม่ล็อก
    if (!data) {
      data = { applies: false, features: ["catalog", "orders", "rfq", "auction", "contracts", "group_buy"].map((k) => ({ key: k, page: k, tier: "free", access: "full",
        label: { catalog: "แค็ตตาล็อกสินค้า", orders: "คำสั่งซื้อจากเกษตรกร/สหกรณ์", rfq: "ตลาดขอใบเสนอราคา (RFQ)", auction: "e-Auction (ประมูลราคา)", contracts: "สัญญาและใบสั่งซื้อ", group_buy: "ประมูลรวมออเดอร์" }[k] })) };
    }
    renderNav();
    renderPlan();
    show(page);
  }
  window.AgroLinkSupplierPlan = { reload: load, show };
  show("overview");
  load();
}());
