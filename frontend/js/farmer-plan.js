// แพ็กเกจพอร์ทัลเกษตรกร ฟรี / Pro / Max (backend /farmer/plan · grant_farmer_plans.sql)
// - จัดเมนูด้านข้างเป็นกลุ่มตามแพ็กเกจ (ทีมงานย้ายเมนูข้ามแพ็กเกจได้ — อ่านจาก /farmer/plan ทุกครั้ง)
// - เมนูที่แพ็กเกจปัจจุบันใช้ไม่ได้: กดแล้วไปหน้า "แพ็กเกจของฉัน" พร้อมบอกว่าต้องใช้แพ็กเกจใด
// - หน้า "แพ็กเกจของฉัน": แพ็กเกจปัจจุบัน · เปรียบเทียบ ฟรี/Pro/Max · ขออัปเกรด/ต่ออายุ · ประวัติคำขอ
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAPI, showFarmerPage, toast, escapeHtml) · โหลดแพ็กเกจไม่สำเร็จ = เมนูคงเดิม
(function farmerPlan() {
  const nav = document.querySelector(".farmer-nav");
  const box = document.getElementById("farmerPlanSection");
  if (!nav || !box || typeof AgroLinkAPI === "undefined") return;
  const TIER_TH = { free: "ฟรี", pro: "Pro", max: "Max" };
  const RANK = { free: 0, pro: 1, max: 2 };
  const ST = { pending: ["รอทีมงานตรวจ", "status-pending"], approved: ["อนุมัติแล้ว", "status-approved"], rejected: ["ไม่อนุมัติ", "status-declined"], cancelled: ["ยกเลิก", "status-declined"] };
  const ERR = { request_pending: "มีคำขอที่รอทีมงานตรวจอยู่แล้ว — ยกเลิกคำขอเดิมก่อนถ้าต้องการแก้", invalid_input: "ข้อมูลไม่ถูกต้อง", request_not_pending: "คำขอนี้ตัดสินแล้ว" };
  const FIELD = { tier: "แพ็กเกจ", months: "จำนวนเดือน", paid_on: "วันที่โอน (ไม่เกินวันนี้)", bank_ref: "เลขอ้างอิงการโอน (3–80 ตัวอักษร)" };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error] || e.message; };
  const money = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const day = (v) => (v ? new Date(v).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" }) : "–");
  const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  let data = null;
  let lockedNote = "";

  /** ปุ่ม/ลิงก์ของเมนูในแถบข้าง */
  const navEl = (f) => (f.key === "insurance" ? nav.querySelector('a[href^="account-insurance.html"]') : nav.querySelector(`[data-page="${f.page}"]`));

  function regroup() {
    const overview = nav.querySelector('[data-page="overview"]').closest(".farmer-nav-group");
    const oldGroups = Array.from(nav.querySelectorAll(".farmer-nav-group")).filter((g) => g !== overview);
    let after = overview;
    ["free", "pro", "max"].forEach((tier) => {
      const feats = data.features.filter((f) => f.tier === tier && navEl(f));
      if (!feats.length) return;
      const g = document.createElement("div");
      g.className = "farmer-nav-group";
      g.dataset.fpTier = tier;
      const open = RANK[data.plan.tier] >= RANK[tier];
      g.innerHTML = `<div class="farmer-nav-group-title fp-${tier}">แพ็กเกจ ${TIER_TH[tier]}${open ? "" : " 🔒"}</div>`;
      feats.forEach((f) => {
        const el = navEl(f);
        el.dataset.fpFeature = f.key;
        el.classList.toggle("fp-locked", f.access === "none");
        el.querySelectorAll(".fp-lock").forEach((x) => x.remove());
        if (f.access !== "full") el.insertAdjacentHTML("beforeend", `<span class="fp-lock fp-tag ${tier}">${f.access === "read" ? "ดูอย่างเดียว" : `🔒 ${TIER_TH[tier]}`}</span>`);
        g.appendChild(el);
      });
      after.after(g);
      after = g;
    });
    // กลุ่มเดิม (และกลุ่มแพ็กเกจรอบก่อน) ที่เมนูถูกย้ายออกหมดแล้ว
    oldGroups.forEach((g) => { if (!g.querySelector(".farmer-nav-item")) g.remove(); });
    const badge = document.getElementById("farmerPlanBadge");
    if (badge) { badge.textContent = TIER_TH[data.plan.tier]; badge.className = `fp-tag ${data.plan.tier}`; }
  }

  // เมนูที่ใช้ไม่ได้ → หน้าแพ็กเกจ (capture ก่อนตัวจัดการเดิมของ dashboard.js)
  nav.addEventListener("click", (e) => {
    const el = e.target.closest("[data-fp-feature]");
    if (!el || !data) return;
    const f = data.features.find((x) => x.key === el.dataset.fpFeature);
    if (!f || f.access !== "none") return;
    e.preventDefault();
    e.stopPropagation();
    lockedNote = `"${f.label}" ใช้ได้ในแพ็กเกจ ${TIER_TH[f.tier]} ขึ้นไป — ขออัปเกรดได้ด้านล่าง`;
    render();
    showFarmerPage("plan");
  }, true);
  nav.addEventListener("click", (e) => { if (e.target.closest('[data-page="plan"]')) { lockedNote = ""; render(); } });

  function render() {
    if (!data) return;
    const p = data.plan;
    const price = (t) => data.tiers.find((x) => x.tier === t).price_monthly;
    const pending = data.requests.find((r) => r.status === "pending");
    const cards = data.tiers.map((t) => {
      const own = data.features.filter((f) => f.tier === t.tier);
      return `<div class="fp-card${p.tier === t.tier ? " on" : ""}"><h3>${TIER_TH[t.tier]}${p.tier === t.tier ? ' <span class="badge status-approved" style="font-size:11px;">แพ็กเกจปัจจุบัน</span>' : ""}</h3>
        <div class="price">${t.tier === "free" ? "ไม่มีค่าใช้จ่าย" : `${money(t.price_monthly)} บาท/เดือน`}</div>
        ${t.tier !== "free" ? `<div class="inc">รวมทุกเมนูของแพ็กเกจ${t.tier === "max" ? "ฟรีและ Pro" : "ฟรี"} และ</div>` : ""}
        <ul>${own.map((f) => `<li>${escapeHtml(f.label)}</li>`).join("") || "<li>—</li>"}</ul></div>`;
    }).join("");
    const can = ["pro", "max"].filter((t) => RANK[t] >= RANK[p.tier]);
    box.innerHTML = `${lockedNote ? `<div class="fp-note">🔒 ${escapeHtml(lockedNote)}</div>` : ""}
      <div class="fp-cur"><div><div class="muted" style="font-size:12.5px;">แพ็กเกจปัจจุบัน</div><div class="t">${TIER_TH[p.tier]}</div></div>
        <div style="font-size:14px;">${p.tier === "free" ? (p.readonly_tier !== "free" ? `แพ็กเกจ ${TIER_TH[p.plan_tier]} หมดอายุแล้ว — เมนูของแพ็กเกจเดิมยังดูข้อมูลได้ แต่ยื่น/บันทึกใหม่ไม่ได้` : "ใช้เมนูแพ็กเกจฟรีได้ทุกเมนู")
          : `ใช้ได้ถึง <b>${p.expires_at ? day(p.expires_at) : "ไม่มีวันหมดอายุ"}</b>${p.days_left !== null ? ` (อีก ${p.days_left} วัน)` : ""}`}</div></div>
      <div class="fp-grid">${cards}</div>
      ${pending ? `<div class="fp-note">มีคำขอ <b>${TIER_TH[pending.requested_tier]} ${pending.months} เดือน (${money(pending.amount)} บาท)</b> รอทีมงานตรวจรับเงิน — ยื่นเมื่อ ${day(pending.created_at)}
          <button type="button" class="btn btn-ghost btn-sm" id="fpCancel" style="margin-left:8px;">ยกเลิกคำขอ</button></div>`
    : can.length ? `<div class="panel"><div class="section-title" style="font-size:16px;">ขออัปเกรด / ต่ออายุแพ็กเกจ</div>
          ${data.payment_note ? `<p style="font-size:13.5px; margin:-4px 0 10px;"><b>วิธีชำระ:</b> ${escapeHtml(data.payment_note)}</p>` : ""}
          <div class="form-grid">
            <div class="field"><label>แพ็กเกจ</label><select id="fpTier">${can.map((t) => `<option value="${t}">${TIER_TH[t]} — ${money(price(t))} บาท/เดือน</option>`).join("")}</select></div>
            <div class="field"><label>จำนวนเดือน</label><select id="fpMonths">${[1, 3, 6, 12].map((m) => `<option value="${m}">${m} เดือน</option>`).join("")}</select></div>
            <div class="field"><label>วันที่โอน (ถ้าโอนแล้ว)</label><input type="date" id="fpPaid" max="${today()}"></div>
            <div class="field"><label>เลขอ้างอิงการโอน (ถ้าโอนแล้ว)</label><input id="fpRef" maxlength="80"></div>
            <div class="field" style="grid-column:1/-1;"><label>หมายเหตุถึงทีมงาน (ไม่บังคับ)</label><input id="fpNote" maxlength="500"></div>
          </div>
          <div class="detail-line">ยอดชำระ: <b id="fpAmount"></b></div>
          <div class="action-row"><button type="button" class="btn btn-primary" id="fpSend">ส่งคำขอ</button></div>
          <p class="muted" style="font-size:12.5px;">ทีมงาน AgroLink ตรวจรับเงินแล้วเปิดแพ็กเกจให้ — ต่ออายุแพ็กเกจเดิมก่อนหมดอายุ ระบบนับต่อจากวันหมดอายุเดิม</p></div>` : ""}
      ${data.requests.length ? `<div class="section-title" style="font-size:16px; margin-top:16px;">คำขอที่ผ่านมา</div>${data.requests.map((r) => `<div class="item-card"><div class="row">
          <span class="title">${TIER_TH[r.requested_tier]} ${r.months} เดือน · ${money(r.amount)} บาท</span><span class="badge ${ST[r.status][1]}">${ST[r.status][0]}</span></div>
          <div class="detail-line muted">ยื่นเมื่อ ${day(r.created_at)}${r.bank_ref ? ` · อ้างอิง ${escapeHtml(r.bank_ref)}` : ""}${r.admin_note ? ` · ทีมงาน: ${escapeHtml(r.admin_note)}` : ""}</div></div>`).join("")}` : ""}`;
    const amt = () => { const t = document.getElementById("fpTier"); const m = document.getElementById("fpMonths"); if (t) document.getElementById("fpAmount").textContent = `${money(price(t.value) * Number(m.value))} บาท`; };
    if (document.getElementById("fpTier")) {
      ["fpTier", "fpMonths"].forEach((id) => document.getElementById(id).addEventListener("change", amt));
      amt();
      document.getElementById("fpSend").addEventListener("click", async () => {
        const v = (id) => document.getElementById(id).value.trim();
        try {
          await AgroLinkAPI.post("/farmer/plan/requests", { tier: v("fpTier"), months: Number(v("fpMonths")), paid_on: v("fpPaid") || null, bank_ref: v("fpRef") || null, note: v("fpNote") || null });
          toast("ส่งคำขอแล้ว — รอทีมงานตรวจรับเงิน");
          lockedNote = "";
          load();
        } catch (err) { toast(errText(err), true); }
      });
    }
    if (document.getElementById("fpCancel")) {
      document.getElementById("fpCancel").addEventListener("click", async () => {
        try { await AgroLinkAPI.post(`/farmer/plan/requests/${pending.request_id}/cancel`, {}); toast("ยกเลิกคำขอแล้ว"); load(); } catch (err) { toast(errText(err), true); }
      });
    }
  }

  async function load() {
    try { data = await AgroLinkAPI.get("/farmer/plan"); } catch (err) {
      box.innerHTML = `<div class="empty-state">โหลดแพ็กเกจไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
      return;
    }
    regroup();
    render();
  }
  window.AgroLinkFarmerPlan = { reload: load, access: (key) => (data ? (data.features.find((f) => f.key === key) || {}).access : "full") };
  load();
}());
