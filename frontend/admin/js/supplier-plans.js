// แพ็กเกจพอร์ทัลผู้จำหน่ายปัจจัยการผลิต — ทีมงาน (backend /admin/supplier-plans · grant_supplier_plans.sql)
// ราคา/โควตาสินค้า/ช่วงทดลอง/วิธีชำระ · จัดเมนูเข้าแพ็กเกจ · คำขออัปเกรด (อนุมัติ/ไม่อนุมัติ) · ค้นผู้จำหน่ายและตั้งแพ็กเกจตรง
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function supplierPlans() {
  const el = document.getElementById("supplierPlansAdmin");
  if (!el) return;
  const TIER_TH = { free: "ฟรี", pro: "Pro", max: "Max" };
  const ST = { pending: ["รอตรวจ", "status-pending"], approved: ["อนุมัติแล้ว", "status-approved"], rejected: ["ไม่อนุมัติ", "status-declined"], cancelled: ["ยกเลิก", "status-declined"] };
  const ERR = { note_required: "กรอกเหตุผลที่ไม่อนุมัติ", request_not_pending: "คำขอนี้ตัดสินแล้ว", invalid_input: "ข้อมูลไม่ถูกต้อง", supplier_not_found: "ไม่พบผู้จำหน่าย" };
  const FIELD = { "price_monthly.pro": "ราคา Pro", "price_monthly.max": "ราคา Max", "product_limit.free": "โควตาสินค้าฟรี", "product_limit.pro": "โควตาสินค้า Pro", "product_limit.max": "โควตาสินค้า Max", trial_days: "จำนวนวันทดลอง (0–365)", note: "เหตุผล (อย่างน้อย 3 ตัวอักษร)", months: "จำนวนเดือน", tier: "แพ็กเกจ" };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง ${FIELD[b.field] || b.field}` : ERR[b.error || e.message] || e.message; };
  const money = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const day = (v) => (v ? new Date(v).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" }) : "–");
  let status = "pending";
  let q = "";

  async function load() {
    let s; let rq; let fm;
    try {
      [s, rq, fm] = await Promise.all([AgroLinkAdminAPI.get("/admin/supplier-plans/settings"), AgroLinkAdminAPI.get(`/admin/supplier-plans/requests?status=${status}`),
        AgroLinkAdminAPI.get(`/admin/supplier-plans/orgs${q ? `?q=${encodeURIComponent(q)}` : ""}`)]);
    } catch (err) {
      el.innerHTML = `<div class="detail-line muted">${err.status === 500 ? "ยังไม่ได้รัน grant_supplier_plans.sql บนฐานข้อมูล" : escapeHtml(errText(err))}</div>`;
      return;
    }
    const pendingCount = status === "pending" ? rq.requests.length : null;
    const badge = document.getElementById("supplierPlanReqCount");
    if (badge && pendingCount !== null) { badge.textContent = pendingCount; badge.style.display = pendingCount ? "" : "none"; }
    el.innerHTML = `
      <div class="panel"><div class="section-title" style="font-size:16px;">ราคาและการจัดเมนูเข้าแพ็กเกจ</div>
        <div class="form-grid">
          <div class="field"><label>ราคา Pro (บาท/เดือน)</label><input type="number" id="spaPro" min="0" step="0.01" value="${s.price_monthly.pro || 0}"></div>
          <div class="field"><label>ราคา Max (บาท/เดือน)</label><input type="number" id="spaMax" min="0" step="0.01" value="${s.price_monthly.max || 0}"></div>
          <div class="field"><label>โควตาสินค้า ฟรี (รายการ · ว่าง = ไม่จำกัด)</label><input type="number" id="spaLimFree" min="0" value="${s.product_limit.free ?? ""}"></div>
          <div class="field"><label>โควตาสินค้า Pro</label><input type="number" id="spaLimPro" min="0" value="${s.product_limit.pro ?? ""}"></div>
          <div class="field"><label>โควตาสินค้า Max</label><input type="number" id="spaLimMax" min="0" value="${s.product_limit.max ?? ""}"></div>
          <div class="field"><label>ทดลองใช้สำหรับผู้จำหน่ายใหม่</label><div style="display:flex; gap:6px;"><select id="spaTrialTier">${["pro", "max"].map((t) => `<option value="${t}"${t === s.trial_tier ? " selected" : ""}>${TIER_TH[t]}</option>`).join("")}</select>
            <input type="number" id="spaTrialDays" min="0" max="365" value="${s.trial_days}" style="width:90px;"> <span class="muted" style="align-self:center;">วัน (0 = ไม่มี)</span></div></div>
          <div class="field" style="grid-column:1/-1;"><label>วิธีชำระ (แสดงในพอร์ทัลผู้จำหน่ายปัจจัยการผลิต)</label><input id="spaNote" maxlength="1000" value="${escapeHtml(s.payment_note || "")}" placeholder="เช่น โอนเข้าบัญชี บจ. … ธ.… เลขที่ … แล้วแจ้งเลขอ้างอิง"></div>
        </div>
        <table class="data-table" style="width:100%; margin-top:8px;"><thead><tr><th>เมนูในพอร์ทัลผู้จำหน่ายปัจจัยการผลิต</th><th>แพ็กเกจ</th><th>ค่าเริ่มต้น</th></tr></thead><tbody>
          ${s.features.map((f) => `<tr><td>${escapeHtml(f.label)}</td><td><select data-ft="${f.key}">${["free", "pro", "max"].map((t) => `<option value="${t}"${t === f.tier ? " selected" : ""}>${TIER_TH[t]}</option>`).join("")}</select></td>
            <td class="muted">${TIER_TH[f.default_tier]}</td></tr>`).join("")}</tbody></table>
        <div class="action-row"><button type="button" class="btn btn-approve btn-sm" id="spaSave">บันทึก</button>
          <span class="muted" style="font-size:12.5px;">ภาพรวม พื้นที่ให้บริการ ค่าธรรมเนียม และแพ็กเกจของฉันใช้ได้ทุกแพ็กเกจ · โควตา/ช่วงทดลองมีผลกับการเพิ่มสินค้าและผู้จำหน่ายใหม่หลังบันทึก · แก้ล่าสุด ${day(s.updated_at)}${s.updated_by ? ` โดย ${escapeHtml(s.updated_by)}` : ""}</span></div></div>

      <div class="section-title" style="font-size:16px; margin-top:16px;">คำขออัปเกรด / ต่ออายุ</div>
      <div class="filter-bar"><div class="field"><label>สถานะ</label><select id="spaSt">${["pending", "approved", "rejected", "cancelled", "all"].map((k) => `<option value="${k}"${k === status ? " selected" : ""}>${k === "all" ? "ทั้งหมด" : ST[k][0]}</option>`).join("")}</select></div></div>
      ${rq.requests.map((r) => `<div class="item-card"><div class="row"><span class="title">${escapeHtml(r.org_name)} <span class="muted">(${escapeHtml(r.province_name_th || "–")})</span></span>
          <span class="badge ${ST[r.status][1]}">${ST[r.status][0]}</span></div>
        <div class="detail-line"><strong>${TIER_TH[r.requested_tier]} ${r.months} เดือน · ${money(r.amount)} บาท</strong> · ปัจจุบัน ${TIER_TH[r.current_tier || "free"]}${r.current_expires_at ? ` ถึง ${day(r.current_expires_at)}` : ""}</div>
        <div class="detail-line">${r.paid_on ? `โอน ${day(r.paid_on)}` : "ยังไม่ระบุวันที่โอน"}${r.bank_ref ? ` · อ้างอิง ${escapeHtml(r.bank_ref)}` : ""}${r.note ? ` · ${escapeHtml(r.note)}` : ""}</div>
        <div class="detail-line muted">ยื่นเมื่อ ${day(r.created_at)}${r.decided_at ? ` · ตัดสินเมื่อ ${day(r.decided_at)}` : ""}${r.admin_note ? ` · ${escapeHtml(r.admin_note)}` : ""}</div>
        ${r.status === "pending" ? `<div class="action-row"><input data-note="${r.request_id}" maxlength="500" placeholder="หมายเหตุ (จำเป็นเมื่อไม่อนุมัติ)" style="max-width:280px;">
          <button type="button" class="btn btn-approve btn-sm" data-act="approve" data-id="${r.request_id}">ยืนยันรับเงิน → เปิดแพ็กเกจ</button>
          <button type="button" class="btn btn-decline btn-sm" data-act="reject" data-id="${r.request_id}">ไม่อนุมัติ</button></div>` : ""}</div>`).join("") || '<div class="detail-line muted">ไม่มีคำขอ</div>'}

      <div class="section-title" style="font-size:16px; margin-top:16px;">แพ็กเกจรายผู้จำหน่าย</div>
      <div class="filter-bar"><div class="field"><label>ค้นหา (ชื่อองค์กร / เลขผู้เสียภาษี) — ว่าง = แสดงผู้ใช้แพ็กเกจที่ไม่ใช่ฟรี</label><input id="spaQ" value="${escapeHtml(q)}" maxlength="60"></div>
        <div class="field" style="align-self:end;"><button type="button" class="btn btn-ghost btn-sm" id="spaFind">ค้นหา</button></div></div>
      <table class="data-table" style="width:100%;"><thead><tr><th>ผู้จำหน่าย</th><th>แพ็กเกจที่มีผล</th><th>หมดอายุ</th><th>สินค้าเปิดขาย</th><th>ตั้งแพ็กเกจ</th></tr></thead><tbody>
        ${fm.orgs.map((f) => `<tr><td>${escapeHtml(f.org_name)}<div class="muted" style="font-size:12px;">${escapeHtml(f.tax_id || "")} · ${escapeHtml(f.province_name_th || "–")}</div></td>
          <td>${TIER_TH[f.effective]}${f.tier && f.tier !== f.effective ? ` <span class="muted">(${TIER_TH[f.tier]} หมดอายุ)</span>` : ""}</td><td>${f.tier && f.tier !== "free" ? (f.expires_at ? day(f.expires_at) : "ไม่มีวันหมดอายุ") : "–"}</td><td>${f.active_products}${f.product_limit === null ? "" : ` / ${f.product_limit}`}</td>
          <td><div style="display:flex; gap:6px; flex-wrap:wrap;"><select data-st-tier="${f.org_id}">${["free", "pro", "max"].map((t) => `<option value="${t}"${t === f.effective ? " selected" : ""}>${TIER_TH[t]}</option>`).join("")}</select>
            <input data-st-months="${f.org_id}" type="number" min="1" max="60" placeholder="เดือน (ว่าง=ไม่หมดอายุ)" style="width:150px;">
            <input data-st-note="${f.org_id}" maxlength="500" placeholder="เหตุผล" style="width:160px;">
            <button type="button" class="btn btn-approve btn-sm" data-st-save="${f.org_id}">ตั้ง</button></div></td></tr>`).join("")
      || '<tr><td colspan="5" class="muted">ไม่พบผู้จำหน่าย</td></tr>'}</tbody></table>`;

    document.getElementById("spaSave").addEventListener("click", async () => {
      const ft = {};
      el.querySelectorAll("[data-ft]").forEach((x) => { ft[x.dataset.ft] = x.value; });
      try {
        const lim = (id) => { const v = document.getElementById(id).value.trim(); return v === "" ? null : Number(v); };
        await AgroLinkAdminAPI.put("/admin/supplier-plans/settings", { price_monthly: { pro: Number(document.getElementById("spaPro").value), max: Number(document.getElementById("spaMax").value) },
          product_limit: { free: lim("spaLimFree"), pro: lim("spaLimPro"), max: lim("spaLimMax") }, trial_tier: document.getElementById("spaTrialTier").value,
          trial_days: Number(document.getElementById("spaTrialDays").value), feature_tiers: ft, payment_note: document.getElementById("spaNote").value.trim() || null });
        toast("บันทึกแล้ว — มีผลกับผู้จำหน่ายทุกรายทันที"); load();
      } catch (err) { toast(errText(err), true); }
    });
    document.getElementById("spaSt").addEventListener("change", (e) => { status = e.target.value; load(); });
    const find = () => { q = document.getElementById("spaQ").value.trim(); load(); };
    document.getElementById("spaFind").addEventListener("click", find);
    document.getElementById("spaQ").addEventListener("keydown", (e) => { if (e.key === "Enter") find(); });
    el.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
      const note = (el.querySelector(`[data-note="${b.dataset.id}"]`) || {}).value || "";
      try { await AgroLinkAdminAPI.post(`/admin/supplier-plans/requests/${b.dataset.id}/${b.dataset.act}`, { note: note.trim() || null }); toast(b.dataset.act === "approve" ? "เปิดแพ็กเกจแล้ว" : "บันทึกแล้ว"); load(); } catch (err) { toast(errText(err), true); }
    }));
    el.querySelectorAll("[data-st-save]").forEach((b) => b.addEventListener("click", async () => {
      const id = b.dataset.stSave;
      const v = (k) => el.querySelector(`[data-st-${k}="${id}"]`).value.trim();
      try { await AgroLinkAdminAPI.put(`/admin/supplier-plans/orgs/${id}`, { tier: v("tier"), months: v("months") ? Number(v("months")) : null, note: v("note") }); toast("ตั้งแพ็กเกจแล้ว"); load(); } catch (err) { toast(errText(err), true); }
    }));
  }
  document.querySelectorAll('[data-page="supplier-plans"]').forEach((b) => b.addEventListener("click", load));
  load();
}());
