// แพ็กเกจพอร์ทัลเกษตรกร — ทีมงาน (backend /admin/farmer-plans · grant_farmer_plans.sql)
// ราคา/วิธีชำระ · จัดเมนูเข้าแพ็กเกจ · คำขออัปเกรด (อนุมัติ/ไม่อนุมัติ) · ค้นเกษตรกรและตั้งแพ็กเกจตรง
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function farmerPlans() {
  const el = document.getElementById("farmerPlansAdmin");
  if (!el) return;
  const TIER_TH = { free: "ฟรี", pro: "Pro", max: "Max" };
  const ST = { pending: ["รอตรวจ", "status-pending"], approved: ["อนุมัติแล้ว", "status-approved"], rejected: ["ไม่อนุมัติ", "status-declined"], cancelled: ["ยกเลิก", "status-declined"] };
  const ERR = { note_required: "กรอกเหตุผลที่ไม่อนุมัติ", request_not_pending: "คำขอนี้ตัดสินแล้ว", invalid_input: "ข้อมูลไม่ถูกต้อง", farmer_not_found: "ไม่พบเกษตรกร" };
  const FIELD = { "price_monthly.pro": "ราคา Pro", "price_monthly.max": "ราคา Max", note: "เหตุผล (อย่างน้อย 3 ตัวอักษร)", months: "จำนวนเดือน", tier: "แพ็กเกจ" };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง ${FIELD[b.field] || b.field}` : ERR[b.error || e.message] || e.message; };
  const money = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const day = (v) => (v ? new Date(v).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" }) : "–");
  let status = "pending";
  let q = "";

  async function load() {
    let s; let rq; let fm;
    try {
      [s, rq, fm] = await Promise.all([AgroLinkAdminAPI.get("/admin/farmer-plans/settings"), AgroLinkAdminAPI.get(`/admin/farmer-plans/requests?status=${status}`),
        AgroLinkAdminAPI.get(`/admin/farmer-plans/farmers${q ? `?q=${encodeURIComponent(q)}` : ""}`)]);
    } catch (err) {
      el.innerHTML = `<div class="detail-line muted">${err.status === 500 ? "ยังไม่ได้รัน grant_farmer_plans.sql บนฐานข้อมูล" : escapeHtml(errText(err))}</div>`;
      return;
    }
    const pendingCount = status === "pending" ? rq.requests.length : null;
    const badge = document.getElementById("farmerPlanReqCount");
    if (badge && pendingCount !== null) { badge.textContent = pendingCount; badge.style.display = pendingCount ? "" : "none"; }
    el.innerHTML = `
      <div class="panel"><div class="section-title" style="font-size:16px;">ราคาและการจัดเมนูเข้าแพ็กเกจ</div>
        <div class="form-grid">
          <div class="field"><label>ราคา Pro (บาท/เดือน)</label><input type="number" id="fpaPro" min="0" step="0.01" value="${s.price_monthly.pro || 0}"></div>
          <div class="field"><label>ราคา Max (บาท/เดือน)</label><input type="number" id="fpaMax" min="0" step="0.01" value="${s.price_monthly.max || 0}"></div>
          <div class="field" style="grid-column:1/-1;"><label>วิธีชำระ (แสดงในพอร์ทัลเกษตรกร)</label><input id="fpaNote" maxlength="1000" value="${escapeHtml(s.payment_note || "")}" placeholder="เช่น โอนเข้าบัญชี บจ. … ธ.… เลขที่ … แล้วแจ้งเลขอ้างอิง"></div>
        </div>
        <table class="data-table" style="width:100%; margin-top:8px;"><thead><tr><th>เมนูในพอร์ทัลเกษตรกร</th><th>แพ็กเกจ</th><th>ค่าเริ่มต้น</th></tr></thead><tbody>
          ${s.features.map((f) => `<tr><td>${escapeHtml(f.label)}</td><td><select data-ft="${f.key}">${["free", "pro", "max"].map((t) => `<option value="${t}"${t === f.tier ? " selected" : ""}>${TIER_TH[t]}</option>`).join("")}</select></td>
            <td class="muted">${TIER_TH[f.default_tier]}</td></tr>`).join("")}</tbody></table>
        <div class="action-row"><button type="button" class="btn btn-approve btn-sm" id="fpaSave">บันทึก</button>
          <span class="muted" style="font-size:12.5px;">ภาพรวมบัญชีและแพ็กเกจของฉันใช้ได้ทุกแพ็กเกจ · แก้ล่าสุด ${day(s.updated_at)}${s.updated_by ? ` โดย ${escapeHtml(s.updated_by)}` : ""}</span></div></div>

      <div class="section-title" style="font-size:16px; margin-top:16px;">คำขออัปเกรด / ต่ออายุ</div>
      <div class="filter-bar"><div class="field"><label>สถานะ</label><select id="fpaSt">${["pending", "approved", "rejected", "cancelled", "all"].map((k) => `<option value="${k}"${k === status ? " selected" : ""}>${k === "all" ? "ทั้งหมด" : ST[k][0]}</option>`).join("")}</select></div></div>
      ${rq.requests.map((r) => `<div class="item-card"><div class="row"><span class="title">${escapeHtml(r.full_name)} <span class="muted">(${escapeHtml(r.phone)} · ${escapeHtml(r.province_name_th || "–")})</span></span>
          <span class="badge ${ST[r.status][1]}">${ST[r.status][0]}</span></div>
        <div class="detail-line"><strong>${TIER_TH[r.requested_tier]} ${r.months} เดือน · ${money(r.amount)} บาท</strong> · ปัจจุบัน ${TIER_TH[r.current_tier || "free"]}${r.current_expires_at ? ` ถึง ${day(r.current_expires_at)}` : ""}</div>
        <div class="detail-line">${r.paid_on ? `โอน ${day(r.paid_on)}` : "ยังไม่ระบุวันที่โอน"}${r.bank_ref ? ` · อ้างอิง ${escapeHtml(r.bank_ref)}` : ""}${r.note ? ` · ${escapeHtml(r.note)}` : ""}</div>
        <div class="detail-line muted">ยื่นเมื่อ ${day(r.created_at)}${r.decided_at ? ` · ตัดสินเมื่อ ${day(r.decided_at)}` : ""}${r.admin_note ? ` · ${escapeHtml(r.admin_note)}` : ""}</div>
        ${r.status === "pending" ? `<div class="action-row"><input data-note="${r.request_id}" maxlength="500" placeholder="หมายเหตุ (จำเป็นเมื่อไม่อนุมัติ)" style="max-width:280px;">
          <button type="button" class="btn btn-approve btn-sm" data-act="approve" data-id="${r.request_id}">ยืนยันรับเงิน → เปิดแพ็กเกจ</button>
          <button type="button" class="btn btn-decline btn-sm" data-act="reject" data-id="${r.request_id}">ไม่อนุมัติ</button></div>` : ""}</div>`).join("") || '<div class="detail-line muted">ไม่มีคำขอ</div>'}

      <div class="section-title" style="font-size:16px; margin-top:16px;">แพ็กเกจรายเกษตรกร</div>
      <div class="filter-bar"><div class="field"><label>ค้นหา (ชื่อ / เบอร์โทร / รหัสเกษตรกร) — ว่าง = แสดงผู้ใช้แพ็กเกจที่ไม่ใช่ฟรี</label><input id="fpaQ" value="${escapeHtml(q)}" maxlength="60"></div>
        <div class="field" style="align-self:end;"><button type="button" class="btn btn-ghost btn-sm" id="fpaFind">ค้นหา</button></div></div>
      <table class="data-table" style="width:100%;"><thead><tr><th>เกษตรกร</th><th>แพ็กเกจที่มีผล</th><th>หมดอายุ</th><th>ตั้งแพ็กเกจ</th></tr></thead><tbody>
        ${fm.farmers.map((f) => `<tr><td>${escapeHtml(f.full_name)}<div class="muted" style="font-size:12px;">${escapeHtml(f.phone)} · ${escapeHtml(f.farmer_code)} · ${escapeHtml(f.province_name_th || "–")}</div></td>
          <td>${TIER_TH[f.effective]}${f.tier && f.tier !== f.effective ? ` <span class="muted">(${TIER_TH[f.tier]} หมดอายุ)</span>` : ""}</td><td>${f.tier && f.tier !== "free" ? (f.expires_at ? day(f.expires_at) : "ไม่มีวันหมดอายุ") : "–"}</td>
          <td><div style="display:flex; gap:6px; flex-wrap:wrap;"><select data-st-tier="${f.farmer_id}">${["free", "pro", "max"].map((t) => `<option value="${t}"${t === f.effective ? " selected" : ""}>${TIER_TH[t]}</option>`).join("")}</select>
            <input data-st-months="${f.farmer_id}" type="number" min="1" max="60" placeholder="เดือน (ว่าง=ไม่หมดอายุ)" style="width:150px;">
            <input data-st-note="${f.farmer_id}" maxlength="500" placeholder="เหตุผล" style="width:160px;">
            <button type="button" class="btn btn-approve btn-sm" data-st-save="${f.farmer_id}">ตั้ง</button></div></td></tr>`).join("")
      || '<tr><td colspan="4" class="muted">ไม่พบเกษตรกร</td></tr>'}</tbody></table>`;

    document.getElementById("fpaSave").addEventListener("click", async () => {
      const ft = {};
      el.querySelectorAll("[data-ft]").forEach((x) => { ft[x.dataset.ft] = x.value; });
      try {
        await AgroLinkAdminAPI.put("/admin/farmer-plans/settings", { price_monthly: { pro: Number(document.getElementById("fpaPro").value), max: Number(document.getElementById("fpaMax").value) },
          feature_tiers: ft, payment_note: document.getElementById("fpaNote").value.trim() || null });
        toast("บันทึกแล้ว — มีผลกับเกษตรกรทุกคนทันที"); load();
      } catch (err) { toast(errText(err), true); }
    });
    document.getElementById("fpaSt").addEventListener("change", (e) => { status = e.target.value; load(); });
    const find = () => { q = document.getElementById("fpaQ").value.trim(); load(); };
    document.getElementById("fpaFind").addEventListener("click", find);
    document.getElementById("fpaQ").addEventListener("keydown", (e) => { if (e.key === "Enter") find(); });
    el.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
      const note = (el.querySelector(`[data-note="${b.dataset.id}"]`) || {}).value || "";
      try { await AgroLinkAdminAPI.post(`/admin/farmer-plans/requests/${b.dataset.id}/${b.dataset.act}`, { note: note.trim() || null }); toast(b.dataset.act === "approve" ? "เปิดแพ็กเกจแล้ว" : "บันทึกแล้ว"); load(); } catch (err) { toast(errText(err), true); }
    }));
    el.querySelectorAll("[data-st-save]").forEach((b) => b.addEventListener("click", async () => {
      const id = b.dataset.stSave;
      const v = (k) => el.querySelector(`[data-st-${k}="${id}"]`).value.trim();
      try { await AgroLinkAdminAPI.put(`/admin/farmer-plans/farmers/${id}`, { tier: v("tier"), months: v("months") ? Number(v("months")) : null, note: v("note") }); toast("ตั้งแพ็กเกจแล้ว"); load(); } catch (err) { toast(errText(err), true); }
    }));
  }
  document.querySelectorAll('[data-page="farmer-plans"]').forEach((b) => b.addEventListener("click", load));
  load();
}());
