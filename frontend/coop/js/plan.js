/**
 * แพ็กเกจพอร์ทัลสหกรณ์ T1 (GET/POST /coop-plan — backend/src/routes/coopPlan.js · lib/coopPlan.js)
 *   ล็อกเมนูในแถบข้างตามแพ็กเกจ (🔒 Pro / Max / โมดูลเสริม) · หน้า "📦 แพ็กเกจของสหกรณ์" (แพ็กเกจปัจจุบัน · โควตา · เทียบแพ็กเกจ · ขออัปเกรด)
 *   ป้ายแพ็กเกจที่หัวหน้า · แถบ "อ่านอย่างเดียว" บนเมนูที่หมดอายุ · โควตาบนหน้าเจ้าหน้าที่/รับซื้อ
 *   หลังบ้านล็อกจริงด้วยรหัส 402 (api.js แปลงเป็นข้อความไทย) — ไฟล์นี้ช่วยให้ผู้ใช้เห็นก่อนกด
 * โหลดหลัง js/api.js ก่อน js/dashboard.js — dashboard.js เรียก CoopPlan.load() ใน init() และ CoopPlan.can(feature) ก่อนโหลดข้อมูลของแต่ละเมนู
 */
window.CoopPlan = (() => {
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const baht = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const dDate = (v) => (v ? new Date(v).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "numeric" }) : "-");
  const TIER_TH = { free: "ฟรี", pro: "Pro", max: "Max" };
  const TIER_COLOR = { free: ["#eef1ee", "#33413a"], pro: ["#e3f0fd", "#1a5fb4"], max: ["#f3e8fd", "#6b2fa3"] };
  // เมนูในแถบข้าง → สิทธิ์ (หน้าในแดชบอร์ดใช้ data-page · หน้าแยกใช้ href)
  const PAGE_FEATURE = { warehouse: "warehouse", processing: "processing", logistics: "logistics", finance: "finance", members: "farmer360", carbon: "carbon" };
  const LINK_FEATURE = { "trace.html": "trace", "satellite.html": "satellite", "plot-ai.html": "plot_ai", "mushroom.html": "mushroom" };
  // ตารางเทียบแพ็กเกจ (เมนูที่ใช้ได้ทุกแพ็กเกจ)
  const FREE_MENUS = ["ภาพรวมสหกรณ์", "การรับซื้อ & ล็อต", "แค็ตตาล็อก & คำสั่งซื้อ", "จัดซื้อ & ประมูล", "รวมออเดอร์ซื้อสินค้าเกษตร", "ประตูเชื่อมต่อภาครัฐ",
    "ข้อมูลเศรษฐกิจการเกษตร (สศก.)", "สินเชื่อจากสหกรณ์ออมทรัพย์", "เรียกใช้เครื่องจักรกลเกษตร", "องค์กร & เจ้าหน้าที่"];
  let P = null;
  let focusFeature = null;

  const can = (f) => !P || !P.features || (P.features[f] || "full") !== "none";
  const access = (f) => (!P || !P.features ? "full" : (P.features[f] || "full"));
  const tierBadge = (t, extra = "") => `<span style="display:inline-block; padding:2px 10px; border-radius:99px; font-size:12px; font-weight:700; background:${TIER_COLOR[t][0]}; color:${TIER_COLOR[t][1]};">${TIER_TH[t]}${extra}</span>`;
  const lockLabel = (f) => {
    const need = P.catalog[f].tier;
    return need === "addon" ? "โมดูลเสริม" : TIER_TH[need];
  };

  if (!document.getElementById("coopPlanStyle")) {
    const st = document.createElement("style"); st.id = "coopPlanStyle";
    st.textContent = ".coop-plan-walled > :not(.coop-plan-wall){display:none !important}.coop-nav-item.coop-plan-locked{opacity:.78}";
    document.head.appendChild(st);
  }
  async function load() {
    try { P = await AgroLinkCoopAPI.get("/coop-plan"); } catch (e) { P = null; return null; }
    paintNav();
    paintHeader();
    paintPages();
    paintQuotas();
    renderPlanPage();
    return P;
  }

  function paintNav() {
    document.querySelectorAll(".coop-nav-item").forEach((el) => {
      const f = el.dataset.page ? PAGE_FEATURE[el.dataset.page] : LINK_FEATURE[(el.getAttribute("href") || "").split("?")[0]];
      if (!f) return;
      el.querySelectorAll(".coop-plan-lock").forEach((x) => x.remove());
      const a = access(f);
      if (a === "full") { el.classList.remove("coop-plan-locked"); return; }
      el.classList.add("coop-plan-locked");
      el.insertAdjacentHTML("beforeend", ` <span class="coop-plan-lock" style="font-size:11px; padding:1px 6px; border-radius:99px; background:rgba(255,255,255,0.18);" title="${a === "read" ? "อ่านอย่างเดียว — แพ็กเกจหมดอายุ" : `ต้องใช้แพ็กเกจ ${esc(lockLabel(f))}`}">${a === "read" ? "👁 อ่าน" : `🔒 ${esc(lockLabel(f))}`}</span>`);
      if (a === "none" && el.tagName === "A" && !el.dataset.planBound) {
        el.dataset.planBound = "1";
        el.addEventListener("click", (e) => { if (access(f) === "none") { e.preventDefault(); openPlan(f); } });
      }
    });
  }

  function paintHeader() {
    let host = document.getElementById("coopPlanBadge");
    if (!host) {
      const who = document.querySelector(".app-header .who") || document.querySelector(".app-header");
      if (!who) return;
      who.insertAdjacentHTML("afterbegin", '<button type="button" id="coopPlanBadge" style="border:0; background:none; cursor:pointer; margin-right:10px; font:inherit;"></button>');
      host = document.getElementById("coopPlanBadge");
      host.addEventListener("click", () => openPlan(null));
    }
    const extra = P.is_trial ? ` · ทดลอง เหลือ ${P.days_left} วัน` : (P.days_left != null && P.days_left <= 14 ? ` · เหลือ ${P.days_left} วัน` : "");
    host.innerHTML = `📦 ${tierBadge(P.tier, extra)}`;
    host.title = "แพ็กเกจของสหกรณ์ — กดเพื่อดูรายละเอียด/อัปเกรด";
  }

  /** เมนูที่ล็อก: แทนเนื้อหาด้วยการ์ดอัปเกรด · อ่านอย่างเดียว: แถบเตือนบนหน้า */
  function paintPages() {
    Object.entries(PAGE_FEATURE).forEach(([page, f]) => {
      const el = document.querySelector(`[data-page-content="${page}"]`);
      if (!el) return;
      el.querySelectorAll(":scope > .coop-plan-banner, :scope > .coop-plan-wall").forEach((x) => x.remove());
      const a = access(f);
      el.classList.toggle("coop-plan-walled", a === "none"); // ซ่อนเนื้อหาเดิมด้วย CSS (ไม่แตะ display ที่หน้าเดิมตั้งไว้)
      if (a === "none") el.insertAdjacentHTML("afterbegin", wallHtml(f));
      else if (a === "read") el.insertAdjacentHTML("afterbegin", `<div class="coop-plan-banner" style="background:#fff4d6; color:#8a5a00; border-radius:10px; padding:10px 14px; margin-bottom:12px; font-size:13.5px;">
        👁 <strong>อ่านอย่างเดียว</strong> — แพ็กเกจที่ใช้เมนูนี้หมดอายุหรือถูกลดลง ข้อมูลเดิมยังดูได้ แต่เพิ่ม/แก้ไม่ได้จนกว่าจะต่ออายุแพ็กเกจ ${esc(lockLabel(f))}
        <button type="button" class="btn btn-ghost btn-sm" data-plan-open="${esc(f)}" style="margin-left:6px;">ต่ออายุ / อัปเกรด</button></div>`);
    });
  }
  /** โควตาบนหน้าเจ้าหน้าที่และหน้ารับซื้อ */
  function paintQuotas() {
    [["org-staff", "staff", "บัญชีเจ้าหน้าที่ตามแพ็กเกจ"], ["collection", "lots", "ล็อตรับซื้อเดือนนี้ (แพ็กเกจฟรี)"]].forEach(([page, k, label]) => {
      const el = document.querySelector(`[data-page-content="${page}"]`);
      if (!el) return;
      el.querySelectorAll(":scope > .coop-plan-quota").forEach((x) => x.remove());
      const q = P.quotas[k];
      if (q.limit == null) return;
      const full = q.used >= q.limit;
      el.insertAdjacentHTML("afterbegin", `<div class="coop-plan-quota" style="font-size:13px; margin-bottom:10px; color:${full ? "#b42318" : "var(--gray-500)"};">
        📦 ${label}: <strong>${q.used}/${q.limit}</strong> (แพ็กเกจ ${TIER_TH[P.tier]})${full ? ` — ครบแล้ว <button type="button" class="btn btn-ghost btn-sm" data-plan-open="">อัปเกรด</button>` : ""}</div>`);
    });
  }
  function wallHtml(f) {
    const need = P.catalog[f].tier;
    const price = need === "addon" ? P.pricing.mushroom_monthly : P.pricing.monthly[need];
    return `<div class="coop-plan-wall empty-state" style="padding:42px 24px;">
      <div style="font-size:38px; margin-bottom:10px;">🔒</div>
      <div style="font-size:17px; font-weight:700; color:var(--green-900); margin-bottom:6px;">${esc(P.catalog[f].label)} อยู่ใน${need === "addon" ? "โมดูลเสริม" : `แพ็กเกจ ${TIER_TH[need]}`}</div>
      <div style="font-size:14px; color:var(--gray-500); margin-bottom:14px;">แพ็กเกจปัจจุบันของสหกรณ์: ${TIER_TH[P.tier]}${Number(price) > 0 ? ` · ${need === "addon" ? "โมดูลนี้" : `แพ็กเกจ ${TIER_TH[need]}`} ${baht(price)} บาท/เดือน` : ""}</div>
      <button type="button" class="btn btn-primary" data-plan-open="${esc(f)}">ดูแพ็กเกจ / ขออัปเกรด</button></div>`;
  }

  function openPlan(f) {
    focusFeature = f;
    renderPlanPage();
    if (typeof showCoopPage === "function") showCoopPage("plan");
  }

  function compareTable() {
    const row = (label, cells) => `<tr><td style="padding:6px; border-bottom:1px solid var(--gray-200);">${label}</td>${cells.map((c) => `<td style="padding:6px; border-bottom:1px solid var(--gray-200); text-align:center;">${c}</td>`).join("")}</tr>`;
    const tierCells = (need) => ["free", "pro", "max"].map((t) => ({ free: 0, pro: 1, max: 2 }[t] >= { free: 0, pro: 1, max: 2 }[need] ? "✓" : "–"));
    const pr = P.pricing;
    const feats = Object.entries(P.catalog).filter(([, x]) => x.tier !== "addon");
    return `<div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13.5px;">
      <thead><tr><th style="text-align:left; padding:6px; border-bottom:1px solid var(--gray-300);">เมนู</th>
        ${["free", "pro", "max"].map((t) => `<th style="padding:6px; border-bottom:1px solid var(--gray-300);">${tierBadge(t)}${P.tier === t ? '<div style="font-size:11px; color:var(--green-700);">แพ็กเกจปัจจุบัน</div>' : ""}</th>`).join("")}</tr></thead>
      <tbody>
        ${row("<strong>ราคา/เดือน</strong>", ["free", "pro", "max"].map((t) => (Number(pr.monthly[t]) > 0 ? `<strong>${baht(pr.monthly[t])}</strong> บาท` : (t === "free" ? "ฟรี" : '<span style="color:var(--gray-500);">ติดต่อทีมงาน</span>'))))}
        ${row(FREE_MENUS.join(" · "), ["✓", "✓", "✓"])}
        ${row("บัญชีเจ้าหน้าที่", ["free", "pro", "max"].map((t) => `${pr.staff_limit[t]} คน`))}
        ${row("การรับซื้อ (ล็อต/เดือน)", [`${pr.free_lot_quota} ล็อต`, "ไม่จำกัด", "ไม่จำกัด"])}
        ${pr.rice_sale_fee_percent ? row("ค่าธรรมเนียมการขายในตลาดข้าวสาร/ข้าวเปลือก<div style=\"font-size:11.5px; color:var(--gray-500);\">% ของยอดใบแจ้งหนี้ที่ชำระครบ · เสนอขายได้ทุกแพ็กเกจ</div>", ["free", "pro", "max"].map((t) => (Number(pr.rice_sale_fee_percent[t]) > 0 ? `${Number(pr.rice_sale_fee_percent[t])}%` : "ไม่มี"))) : ""}
        ${pr.carbon_share_percent != null ? row("ส่วนแบ่งรายได้คาร์บอนเครดิตให้ AgroLink<div style=\"font-size:11.5px; color:var(--gray-500);\">% ของยอดขายเครดิต</div>", ["–", "–", `${Number(pr.carbon_share_percent)}%`]) : ""}
        ${feats.map(([k, x]) => row(`${esc(x.label)}${focusFeature === k ? ' <span style="color:#b54708;">← เมนูที่ท่านเลือก</span>' : ""}`, tierCells(x.tier))).join("")}
        ${row(`${esc(P.catalog.mushroom.label)}${focusFeature === "mushroom" ? ' <span style="color:#b54708;">← เมนูที่ท่านเลือก</span>' : ""}`, Array(3).fill(Number(pr.mushroom_monthly) > 0 ? `+${baht(pr.mushroom_monthly)} บาท/เดือน` : "เปิดแยก"))}
      </tbody></table></div>`;
  }

  function renderPlanPage() {
    const el = document.getElementById("coopPlanPage");
    if (!el || !P) return;
    const q = P.quotas;
    const r = P.request;
    const pending = r && r.status === "pending";
    const meter = (used, limit) => {
      if (limit == null) return `${used} (ไม่จำกัด)`;
      const pct = Math.min(100, (used / Math.max(limit, 1)) * 100);
      return `<div style="display:flex; align-items:center; gap:8px;"><div style="flex:1; max-width:220px; height:8px; background:var(--gray-200); border-radius:4px; overflow:hidden;">
        <span style="display:block; height:100%; width:${pct}%; background:${used >= limit ? "#b42318" : "var(--green-700)"};"></span></div><strong>${used}/${limit}</strong></div>`;
    };
    el.innerHTML = `
      <div class="stat-grid" style="display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:10px; margin-bottom:14px;">
        <div class="stat-card"><div class="label">แพ็กเกจปัจจุบัน</div><div class="value" style="font-size:20px;">${tierBadge(P.tier)}${P.is_trial ? ' <span style="font-size:13px; color:#8a5a00;">ทดลองใช้</span>' : ""}</div>
          <div class="sub">${P.expires_at ? `${P.active ? "ใช้ได้ถึง" : "หมดอายุเมื่อ"} ${dDate(P.expires_at)}${P.days_left != null ? ` (เหลือ ${P.days_left} วัน)` : ""}` : (P.tier === "free" ? "ไม่มีวันหมดอายุ" : "ไม่มีวันหมดอายุ")}
          ${!P.active ? `<br><span style="color:#b42318;">แพ็กเกจ ${TIER_TH[P.plan_tier]} หมดอายุแล้ว — ข้อมูลเดิมยังดูได้</span>` : ""}
          ${P.mushroom.active ? `<br>🍄 โมดูลเห็ดฟาง${P.mushroom.expires_at ? ` ถึง ${dDate(P.mushroom.expires_at)}` : ""}` : ""}</div></div>
        <div class="stat-card"><div class="label">บัญชีเจ้าหน้าที่</div><div class="value" style="font-size:16px;">${meter(q.staff.used, q.staff.limit)}</div><div class="sub">บัญชีที่ใช้งานอยู่</div></div>
        <div class="stat-card"><div class="label">ล็อตรับซื้อเดือนนี้</div><div class="value" style="font-size:16px;">${meter(q.lots.used, q.lots.limit)}</div><div class="sub">${q.lots.limit == null ? "แพ็กเกจ Pro/Max ไม่จำกัด" : "แพ็กเกจฟรี — เริ่มนับใหม่ทุกต้นเดือน"}</div></div>
      </div>
      ${compareTable()}
      <div class="section-title" style="margin-top:18px;">📝 ขออัปเกรด / ต่ออายุ</div>
      ${pending ? `<div class="item-card"><div class="row"><span class="title">คำขอ ${tierBadge(r.requested_tier)} ${r.months} เดือน${r.mushroom_addon ? " + เห็ดฟาง" : ""}</span><span class="badge status-pending">รอทีมงาน</span></div>
          <div class="detail-line">ติดต่อ ${esc(r.contact_name)} ${esc(r.contact_phone)} · ส่งเมื่อ ${dDate(r.created_at)}${r.note ? ` · ${esc(r.note)}` : ""}</div>
          <div class="detail-line muted">ทีมงานจะติดต่อกลับเรื่องการชำระเงิน แล้วเปิดแพ็กเกจให้หลังได้รับเงิน</div>
          <div class="action-row"><button type="button" class="btn btn-decline btn-sm" data-plan-cancel="${esc(r.request_id)}">ยกเลิกคำขอ</button></div></div>`
    : `${r && r.status === "rejected" ? `<div class="detail-line" style="color:#b42318;">คำขอล่าสุดไม่ผ่าน: ${esc(r.admin_note || "")}</div>` : ""}
        <form id="coopPlanForm" class="panel"><div class="form-grid">
          <div class="field"><label>แพ็กเกจ</label><select id="cpTier">${["pro", "max", "free"].map((t) => `<option value="${t}"${(focusFeature && P.catalog[focusFeature] && P.catalog[focusFeature].tier === t) || (!focusFeature && t === (P.tier === "free" ? "pro" : P.tier)) ? " selected" : ""}>${TIER_TH[t]}${Number(P.pricing.monthly[t]) > 0 ? ` — ${baht(P.pricing.monthly[t])} บาท/เดือน` : ""}</option>`).join("")}</select></div>
          <div class="field"><label>จำนวนเดือน</label><select id="cpMonths">${[1, 3, 6, 12].map((m) => `<option value="${m}"${m === 12 ? " selected" : ""}>${m} เดือน</option>`).join("")}</select></div>
          <div class="field"><label style="display:inline-flex; gap:6px; align-items:center;"><input type="checkbox" id="cpMushroom" style="width:auto;"${focusFeature === "mushroom" ? " checked" : ""}> เพิ่มโมดูลเห็ดฟาง${Number(P.pricing.mushroom_monthly) > 0 ? ` (+${baht(P.pricing.mushroom_monthly)} บาท/เดือน)` : ""}</label></div>
          <div class="field"><label>ผู้ติดต่อ</label><input type="text" id="cpName" maxlength="120" required></div>
          <div class="field"><label>เบอร์โทร</label><input type="tel" id="cpPhone" maxlength="20" required></div>
          <div class="field full"><label>หมายเหตุ</label><input type="text" id="cpNote" maxlength="500"></div>
        </div>
        <div class="action-row"><button type="submit" class="btn btn-primary btn-sm">ส่งคำขอถึงทีมงาน</button><span id="cpTotal" class="muted" style="font-size:13px;"></span></div>
        <div class="muted" style="font-size:12.5px;">${P.pricing.payment_note ? esc(P.pricing.payment_note) : "ชำระค่าแพ็กเกจนอกระบบตามที่ทีมงานแจ้ง — ทีมงานเปิดแพ็กเกจให้หลังได้รับเงิน"}</div></form>`}`;
    const form = document.getElementById("coopPlanForm");
    if (form) {
      const total = () => {
        const t = document.getElementById("cpTier").value; const m = Number(document.getElementById("cpMonths").value);
        const sum = (Number(P.pricing.monthly[t]) + (document.getElementById("cpMushroom").checked ? Number(P.pricing.mushroom_monthly) : 0)) * m;
        document.getElementById("cpTotal").textContent = sum > 0 ? `รวมประมาณ ${baht(sum)} บาท` : "";
      };
      form.addEventListener("change", total); total();
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = form.querySelector("button[type=submit]");
        btn.disabled = true;
        try {
          await AgroLinkCoopAPI.post("/coop-plan/requests", {
            tier: document.getElementById("cpTier").value, months: Number(document.getElementById("cpMonths").value), mushroom_addon: document.getElementById("cpMushroom").checked,
            contact_name: document.getElementById("cpName").value.trim(), contact_phone: document.getElementById("cpPhone").value.trim(), note: document.getElementById("cpNote").value.trim(),
          });
          if (typeof toast === "function") toast("ส่งคำขอแล้ว — ทีมงานจะติดต่อกลับเรื่องการชำระเงิน");
          await load();
        } catch (err) { if (typeof toast === "function") toast(err.message, true); btn.disabled = false; }
      });
    }
  }

  document.addEventListener("click", async (e) => {
    const o = e.target.closest("[data-plan-open]");
    if (o) { openPlan(o.dataset.planOpen); return; }
    const c = e.target.closest("[data-plan-cancel]");
    if (c && confirm("ยกเลิกคำขอนี้?")) {
      try { await AgroLinkCoopAPI.post(`/coop-plan/requests/${c.dataset.planCancel}/cancel`, {}); await load(); } catch (err) { if (typeof toast === "function") toast(err.message, true); }
    }
    const nav = e.target.closest('[data-page="plan"], [data-page="org-staff"], [data-page="collection"]');
    if (nav && P) load(); // ตัวเลขโควตาเปลี่ยนจากการเพิ่มเจ้าหน้าที่/ล็อต
  });
  return { load, can, access, get: () => P, open: openPlan };
})();
