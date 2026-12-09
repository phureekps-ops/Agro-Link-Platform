// แพ็กเกจพอร์ทัลสหกรณ์ T1 — ทีมงาน (GET/PUT /admin/coop-plans · /admin/coop-plans/settings · /admin/coop-plan-requests)
// กำหนดแพ็กเกจ/วันหมดอายุ/โมดูลเห็ดฟางรายสหกรณ์ · อนุมัติ/ปฏิเสธคำขอ · ประวัติ · ราคา/โควตา/ทดลองใช้
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function coopPlans() {
  const el = document.getElementById("coopPlanAdmin");
  if (!el) return;
  const T = { free: "ฟรี", pro: "Pro", max: "Max" };
  const COLOR = { free: ["#eef1ee", "#33413a"], pro: ["#e3f0fd", "#1a5fb4"], max: ["#f3e8fd", "#6b2fa3"] };
  const pill = (t) => `<span style="display:inline-block; padding:2px 9px; border-radius:99px; font-size:12px; font-weight:700; background:${COLOR[t][0]}; color:${COLOR[t][1]};">${T[t]}</span>`;
  const d = (v) => (v ? new Date(v).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "numeric" }) : "-");
  const ymd = (v) => (v ? new Date(new Date(v).getTime() + 7 * 3600e3).toISOString().slice(0, 10) : "");
  const n = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  let DATA = null; let SET = null; let OPEN = null;

  let SEQ = 0; // คำค้นใหม่ระหว่างที่ผลเก่ายังไม่กลับ — ใช้เฉพาะผลล่าสุด
  async function load() {
    const q = document.getElementById("cpaSearch") ? document.getElementById("cpaSearch").value.trim() : "";
    const tier = document.getElementById("cpaTier") ? document.getElementById("cpaTier").value : "";
    const my = ++SEQ;
    if (!DATA) el.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
    try {
      const [d, st] = await Promise.all([AgroLinkAdminAPI.get(`/admin/coop-plans?q=${encodeURIComponent(q)}&tier=${tier}`), AgroLinkAdminAPI.get("/admin/coop-plans/settings")]);
      if (my !== SEQ) return;
      DATA = d; SET = st;
      render(q, tier);
    } catch (err) { el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`; }
  }
  const card = (label, value, sub, warn) => `<div class="stat-card"><div class="label">${label}</div><div class="value" style="font-size:20px;${warn ? " color:#b42318;" : ""}">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`;
  function render(q = "", tier = "") {
    const c = DATA.counts;
    el.innerHTML = `
      <div class="summary-grid">
        ${card("ฟรี / Pro / Max", `${c.free} / ${c.pro} / ${c.max}`, "สหกรณ์ตามแพ็กเกจที่มีผล")}
        ${card("ทดลองใช้อยู่", DATA.trials, `${T[SET.trial_tier]} ${SET.trial_days} วันสำหรับสหกรณ์ใหม่`)}
        ${card("หมดอายุใน 14 วัน", DATA.expiring_14d, "ติดต่อเรื่องต่ออายุ", DATA.expiring_14d > 0)}
        ${card("คำขอรอดำเนินการ", DATA.pending_requests, "อยู่บนสุดของตาราง", DATA.pending_requests > 0)}
      </div>
      <div class="action-row" style="margin:12px 0; gap:8px; flex-wrap:wrap;">
        <input type="search" id="cpaSearch" placeholder="ค้นหาชื่อสหกรณ์" value="${escapeHtml(q)}" style="max-width:260px;">
        <select id="cpaTier" style="max-width:150px;"><option value="">ทุกแพ็กเกจ</option>${["free", "pro", "max"].map((t) => `<option value="${t}"${tier === t ? " selected" : ""}>${T[t]}</option>`).join("")}</select>
        <button type="button" class="btn btn-ghost btn-sm" id="cpaGo">ค้นหา</button>
        <button type="button" class="btn btn-ghost btn-sm" id="cpaSettingsBtn">⚙️ ราคา · โควตา · ทดลองใช้</button>
      </div>
      <div id="cpaSettings" hidden></div>
      <div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13px;"><thead><tr>
        ${["สหกรณ์", "แพ็กเกจที่มีผล", "หมดอายุ", "เห็ดฟาง", "โคนม", "เจ้าหน้าที่", "ล็อตเดือนนี้", "คำขอ", ""].map((h) => `<th style="text-align:left; padding:6px; border-bottom:1px solid var(--gray-300); white-space:nowrap;">${h}</th>`).join("")}
      </tr></thead><tbody>${DATA.coops.map(rowHtml).join("") || '<tr><td colspan="9" class="empty-state">ไม่พบสหกรณ์</td></tr>'}</tbody></table></div>`;
  }
  function rowHtml(r) {
    const td = (x) => `<td style="padding:6px; border-bottom:1px solid var(--gray-200); vertical-align:top;">${x}</td>`;
    const pr = r.pending_request;
    return `<tr>${[
      `<strong>${escapeHtml(r.org_name)}</strong>${r.note ? `<br><span style="font-size:12px; color:var(--gray-500);">${escapeHtml(r.note)}</span>` : ""}`,
      `${pill(r.effective_tier)}${r.is_trial && r.active ? ' <span style="font-size:12px; color:#8a5a00;">ทดลอง</span>' : ""}${!r.active ? `<br><span style="font-size:12px; color:#b42318;">${T[r.tier]} หมดอายุ</span>` : ""}`,
      r.expires_at ? `${d(r.expires_at)}${r.active && r.days_left != null ? `<br><span style="font-size:12px; color:${r.days_left <= 14 ? "#b42318" : "var(--gray-500)"};">เหลือ ${r.days_left} วัน</span>` : ""}` : "ไม่มี",
      r.mushroom_active ? `✓${r.mushroom_expires_at ? ` ถึง ${d(r.mushroom_expires_at)}` : ""}` : "–",
      r.dairy_enabled ? "🐄 ✓" : "–",
      `${r.staff_used}/${r.staff_limit}`, r.lot_limit != null ? `${r.lots_month}/${r.lot_limit}` : `${r.lots_month}`,
      pr ? `<span class="badge status-pending">${T[pr.requested_tier]} ${pr.months} เดือน${pr.mushroom_addon ? " + เห็ดฟาง" : ""}</span><br><span style="font-size:12px;">${escapeHtml(pr.contact_name)} ${escapeHtml(pr.contact_phone)}${pr.note ? ` · ${escapeHtml(pr.note)}` : ""}</span>` : "–",
      `<button type="button" class="btn btn-ghost btn-sm" data-cpa-edit="${r.org_id}">ตั้งแพ็กเกจ</button>`,
    ].map(td).join("")}</tr>${OPEN === r.org_id ? `<tr><td colspan="9" style="padding:6px 6px 14px; border-bottom:1px solid var(--gray-300);">${editHtml(r)}</td></tr>` : ""}`;
  }
  function editHtml(r) {
    const pr = r.pending_request;
    const tier = pr ? pr.requested_tier : r.tier;
    return `<div class="panel" style="background:#fbfcfa;">
      ${pr ? `<div class="detail-line" style="margin-bottom:6px;">📝 คำขอ: ${pill(pr.requested_tier)} ${pr.months} เดือน${pr.mushroom_addon ? " + เห็ดฟาง" : ""} — ตรวจรับเงินแล้วจึงอนุมัติ (ค่าในฟอร์มตั้งตามคำขอให้แล้ว)</div>` : ""}
      <div class="form-grid">
        <div class="field"><label>แพ็กเกจ</label><select data-cpa="tier">${["free", "pro", "max"].map((t) => `<option value="${t}"${t === tier ? " selected" : ""}>${T[t]}</option>`).join("")}</select></div>
        <div class="field"><label>ต่ออายุกี่เดือน (นับต่อจากวันหมดอายุเดิม)</label><input type="number" min="1" max="36" data-cpa="months" value="${pr ? pr.months : ""}"></div>
        <div class="field"><label>หรือกำหนดวันหมดอายุ</label><input type="date" data-cpa="expires" value="${pr ? "" : ymd(r.expires_at)}"></div>
        <div class="field"><label style="display:inline-flex; gap:6px; align-items:center;"><input type="checkbox" data-cpa="mushroom" style="width:auto;"${(pr ? pr.mushroom_addon : r.mushroom_addon) ? " checked" : ""}> โมดูลเห็ดฟาง</label></div>
        <div class="field"><label>เห็ดฟาง: ต่ออายุกี่เดือน</label><input type="number" min="1" max="36" data-cpa="mmonths" value="${pr && pr.mushroom_addon ? pr.months : ""}"></div>
        <div class="field"><label>หรือวันหมดอายุเห็ดฟาง</label><input type="date" data-cpa="mexpires" value="${pr ? "" : ymd(r.mushroom_expires_at)}"></div>
        <div class="field full"><label>หมายเหตุ (เช่น เลขอ้างอิงการโอน)</label><input type="text" maxlength="500" data-cpa="note"></div>
      </div>
      <div style="font-size:12px; color:var(--gray-500);">เว้นว่างทั้งจำนวนเดือนและวันหมดอายุ = ไม่มีวันหมดอายุ · แพ็กเกจฟรีไม่มีวันหมดอายุ · ลดแพ็กเกจแล้วสหกรณ์ยังดูข้อมูลเดิมของเมนูที่หลุดได้ (อ่านอย่างเดียว)</div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-cpa-save="${r.org_id}" data-req="${pr ? pr.request_id : ""}">${pr ? "อนุมัติคำขอ + บันทึกแพ็กเกจ" : "บันทึกแพ็กเกจ"}</button>
        ${pr ? `<button type="button" class="btn btn-decline btn-sm" data-cpa-reject="${pr.request_id}">ปฏิเสธคำขอ</button>` : ""}
        <button type="button" class="btn btn-ghost btn-sm" data-cpa-hist="${r.org_id}">ประวัติ</button>
        <button type="button" class="btn btn-ghost btn-sm" data-cpa-dairy="${r.org_id}" data-on="${r.dairy_enabled ? "1" : ""}">${r.dairy_enabled ? "🐄 ปิดเมนูโคนม" : "🐄 เปิดเมนูโคนม (สหกรณ์โคนม)"}</button></div>
      <div style="font-size:12px; color:var(--gray-500);">เมนู "แพลตฟอร์มบริหารโคนมแห่งชาติ" แสดงเฉพาะสหกรณ์โคนมที่ทีมงานเปิดให้ · ปิดแล้วข้อมูลโคนมเดิมไม่หาย</div>
      <div data-cpa-histbox="${r.org_id}"></div></div>`;
  }
  function settingsHtml() {
    const s = SET;
    return `<div class="panel" style="margin-bottom:12px;"><div class="form-grid">
      <div class="field"><label>ราคา Pro (บาท/เดือน)</label><input type="number" min="0" step="1" id="cpsPro" value="${Number(s.price_monthly.pro)}"></div>
      <div class="field"><label>ราคา Max (บาท/เดือน)</label><input type="number" min="0" step="1" id="cpsMax" value="${Number(s.price_monthly.max)}"></div>
      <div class="field"><label>โมดูลเห็ดฟาง (บาท/เดือน)</label><input type="number" min="0" step="1" id="cpsMush" value="${Number(s.mushroom_price_monthly)}"></div>
      <div class="field"><label>เจ้าหน้าที่ ฟรี / Pro / Max (คน)</label><div style="display:flex; gap:4px;">${["free", "pro", "max"].map((t) => `<input type="number" min="1" max="1000" id="cpsStaff_${t}" value="${s.staff_limit[t]}" style="width:70px;">`).join("")}</div></div>
      <div class="field"><label>ล็อตรับซื้อ/เดือน (แพ็กเกจฟรี)</label><input type="number" min="0" id="cpsLots" value="${s.free_lot_quota}"></div>
      <div class="field"><label>ทดลองใช้สำหรับสหกรณ์ใหม่</label><div style="display:flex; gap:4px;"><select id="cpsTrialTier">${["pro", "max", "free"].map((t) => `<option value="${t}"${s.trial_tier === t ? " selected" : ""}>${T[t]}</option>`).join("")}</select><input type="number" min="0" max="365" id="cpsTrialDays" value="${s.trial_days}" style="width:80px;"> วัน</div></div>
      <div class="field full"><label>ช่องทางชำระที่แสดงให้สหกรณ์ (เช่น บัญชีธนาคารของบริษัท)</label><input type="text" maxlength="1000" id="cpsPay" value="${escapeHtml(s.payment_note || "")}"></div>
    </div><div class="action-row"><button type="button" class="btn btn-primary btn-sm" id="cpsSave">บันทึกค่าตั้ง</button>
      <span style="font-size:12px; color:var(--gray-500);">ใช้กับสหกรณ์ใหม่/การต่ออายุครั้งถัดไป · ราคา 0 = แสดง "ติดต่อทีมงาน"</span></div></div>`;
  }

  el.addEventListener("click", async (e) => {
    const g = (s) => e.target.closest(s);
    let b;
    if (g("#cpaGo")) { load(); return; }
    if (g("#cpaSettingsBtn")) { const box = document.getElementById("cpaSettings"); box.hidden = !box.hidden; if (!box.hidden) box.innerHTML = settingsHtml(); return; }
    if ((b = g("[data-cpa-edit]"))) { OPEN = OPEN === b.dataset.cpaEdit ? null : b.dataset.cpaEdit; render(document.getElementById("cpaSearch").value, document.getElementById("cpaTier").value); return; }
    if ((b = g("[data-cpa-save]"))) {
      const box = b.closest(".panel");
      const v = (k) => box.querySelector(`[data-cpa="${k}"]`);
      b.disabled = true;
      try {
        const r = await AgroLinkAdminAPI.put(`/admin/coop-plans/${b.dataset.cpaSave}`, {
          tier: v("tier").value, months: v("months").value ? Number(v("months").value) : undefined, expires_at: v("expires").value || undefined,
          mushroom_addon: v("mushroom").checked, mushroom_months: v("mmonths").value ? Number(v("mmonths").value) : undefined, mushroom_expires_at: v("mexpires").value || undefined,
          note: v("note").value.trim(), request_id: b.dataset.req || undefined,
        });
        toast(`บันทึกแล้ว — แพ็กเกจ ${T[r.effective.tier]}${r.expires_at ? ` ถึง ${d(r.expires_at)}` : ""}`);
        OPEN = null; await load();
      } catch (err) { toast(err.message, true); b.disabled = false; }
      return;
    }
    if ((b = g("[data-cpa-dairy]"))) {
      const on = !b.dataset.on;
      if (!confirm(on ? "เปิดเมนูแพลตฟอร์มบริหารโคนมให้สหกรณ์นี้ (เฉพาะสหกรณ์โคนม)?" : "ปิดเมนูแพลตฟอร์มบริหารโคนมของสหกรณ์นี้? (ข้อมูลเดิมไม่หาย เปิดกลับได้)")) return;
      b.disabled = true;
      try { await AgroLinkAdminAPI.put(`/admin/coop-plans/${b.dataset.cpaDairy}/dairy`, { enabled: on }); toast(on ? "เปิดเมนูโคนมแล้ว" : "ปิดเมนูโคนมแล้ว"); await load(); } catch (err) { toast(err.message, true); b.disabled = false; }
      return;
    }
    if ((b = g("[data-cpa-reject]"))) {
      const note = prompt("เหตุผลที่ปฏิเสธ (สหกรณ์จะเห็น)");
      if (!note || !note.trim()) return;
      try { await AgroLinkAdminAPI.post(`/admin/coop-plan-requests/${b.dataset.cpaReject}/reject`, { admin_note: note.trim() }); toast("ปฏิเสธคำขอแล้ว"); OPEN = null; await load(); } catch (err) { toast(err.message, true); }
      return;
    }
    if ((b = g("[data-cpa-hist]"))) {
      const box = el.querySelector(`[data-cpa-histbox="${b.dataset.cpaHist}"]`);
      try {
        const h = await AgroLinkAdminAPI.get(`/admin/coop-plans/${b.dataset.cpaHist}/history`);
        box.innerHTML = h.length ? `<div style="margin-top:8px; font-size:12.5px;">${h.map((x) => `<div>${d(x.changed_at)} · ${x.from_tier ? `${T[x.from_tier]} → ` : ""}${T[x.to_tier]}${x.is_trial ? " (ทดลอง)" : ""}${x.expires_at ? ` ถึง ${d(x.expires_at)}` : ""}${x.mushroom_addon ? " · เห็ดฟาง" : ""} · ${escapeHtml(x.changed_by)}${x.reason ? ` · ${escapeHtml(x.reason)}` : ""}</div>`).join("")}</div>` : "ไม่มีประวัติ";
      } catch (err) { box.textContent = err.message; }
      return;
    }
    if (g("#cpsSave")) {
      const val = (id) => document.getElementById(id).value;
      try {
        SET = await AgroLinkAdminAPI.put("/admin/coop-plans/settings", {
          price_monthly: { pro: Number(val("cpsPro")), max: Number(val("cpsMax")) }, mushroom_price_monthly: Number(val("cpsMush")),
          staff_limit: { free: Number(val("cpsStaff_free")), pro: Number(val("cpsStaff_pro")), max: Number(val("cpsStaff_max")) },
          free_lot_quota: Number(val("cpsLots")), trial_tier: val("cpsTrialTier"), trial_days: Number(val("cpsTrialDays")), payment_note: val("cpsPay"),
        });
        toast("บันทึกค่าตั้งแพ็กเกจแล้ว");
        await load();
      } catch (err) { toast(err.message, true); }
    }
  });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.id === "cpaSearch") load(); });
  document.querySelectorAll('[data-page="coop-plans"]').forEach((b) => b.addEventListener("click", load));
}());
