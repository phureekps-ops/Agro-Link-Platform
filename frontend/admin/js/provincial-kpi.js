// เทียบผลรายจังหวัด + ตั้งเป้า — ส่วนกลาง (backend /admin/provincial/kpi · /targets · grant_provincial_agent_p4.sql)
// ผลจริงคำนวณสดจากข้อมูลแพลตฟอร์ม (นิยาม GMV/Active เดียวกับ WorkOS) · เป้ารายเดือนต่อจังหวัด ตั้งได้หลายเดือนพร้อมกัน
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function provincialKpi() {
  const el = document.getElementById("provincialKpi");
  if (!el) return;
  const bkk = () => new Date(Date.now() + 7 * 3600e3);
  const thisMonth = () => bkk().toISOString().slice(0, 7);
  const ERR = { invalid_input: "ข้อมูลไม่ถูกต้อง" };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง ${b.metric || b.field}` : ERR[b.error || e.message] || e.message; };
  const SHOW = ["new_orgs", "new_farmers", "active_orgs", "gmv", "fee_revenue", "activations", "agent_share", "referrals"];
  let period = thisMonth();
  let onlyAgents = true;
  let editing = null;
  const fmt = (m, v) => (m.unit === "บาท" ? Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 0 }) : Number(v || 0).toLocaleString("th-TH"));
  const pctBadge = (p) => (p === null || p === undefined ? "" : `<div style="font-size:11.5px; font-weight:700; color:${p >= 100 ? "#15803d" : p >= 70 ? "#a16207" : "#b42318"};">${p}%</div>`);

  async function load() {
    try {
      const d = await AgroLinkAdminAPI.get(`/admin/provincial/kpi?period=${period}`);
      const M = Object.fromEntries(d.metrics.map((m) => [m.key, m]));
      const rows = d.rows.filter((r) => !onlyAgents || r.status || Object.keys(r.target).length);
      const cell = (r, k) => `<td style="text-align:right; padding:4px 6px;">${fmt(M[k], r.actual[k])}${r.target[k] !== undefined ? `<div class="muted" style="font-size:11.5px;">เป้า ${fmt(M[k], r.target[k])}</div>` : ""}${pctBadge(r.achievement[k])}</td>`;
      const form = (x, id) => `<tr><td colspan="${SHOW.length + 3}" style="padding:8px 6px 14px;"><div class="form-grid">
              ${d.metrics.filter((m) => m.target).map((m) => `<div class="field"><label>${escapeHtml(m.th)} (${escapeHtml(m.unit)})</label><input type="number" min="0" step="any" data-tg="${m.key}" value="${x.target[m.key] === undefined ? "" : x.target[m.key]}" placeholder="เว้นว่าง = ไม่ตั้ง"></div>`).join("")}
              <div class="field"><label>ใช้กับ</label><select id="pkMonths"><option value="1">เดือนนี้เดือนเดียว</option><option value="3">3 เดือน (เดือนนี้ + 2)</option><option value="6">6 เดือน</option><option value="12">12 เดือน</option></select></div>
              <div class="field"><label>หมายเหตุ</label><input id="pkNote" maxlength="300"></div></div>
              <button type="button" class="btn btn-primary btn-sm" data-save="${id}">บันทึกเป้า</button>
              <span class="detail-line muted"> ช่องว่าง = ลบเป้าของตัวชี้วัดนั้นในเดือนที่เลือก</span></td></tr>`;
      el.innerHTML = `
        <div class="section-title" style="font-size:16px; margin-top:18px;">📈 เทียบผลรายจังหวัด และเป้าหมาย</div>
        <div class="filter-bar"><div class="field"><label>เดือน</label><input type="month" id="pkPeriod" value="${period}" max="${thisMonth()}"></div>
          <div class="field" style="align-self:end;"><label style="display:flex; gap:6px; align-items:center;"><input type="checkbox" id="pkOnly" ${onlyAgents ? "checked" : ""}> เฉพาะจังหวัดที่มี CEO หรือมีเป้า</label></div></div>
        <div class="summary-grid" style="margin-bottom:10px;">
          <div class="stat-card"><div class="label">จังหวัดที่มี CEO</div><div class="value">${d.summary.provinces_with_agent}</div></div>
          <div class="stat-card"><div class="label">ตั้งเป้าแล้ว / ถึงเป้าทุกตัว</div><div class="value">${d.summary.provinces_targeted} / ${d.summary.provinces_on_target}</div></div>
          <div class="stat-card"><div class="label">GMV ทั้งประเทศ (เดือนนี้)</div><div class="value">${fmt(M.gmv, d.totals.gmv)}</div></div>
          <div class="stat-card"><div class="label">ค่าธรรมเนียมที่ได้รับ</div><div class="value">${fmt(M.fee_revenue, d.totals.fee_revenue)}</div><div class="sub">ส่วนแบ่ง CEO จังหวัด ${fmt(M.agent_share, d.totals.agent_share)} บาท</div></div>
        </div>
        <div class="panel" style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13px;" id="pkTable">
          <thead><tr style="text-align:left; color:var(--gray-500);"><th style="padding:5px 6px;">จังหวัด</th><th>CEO จังหวัด</th>${SHOW.map((k) => `<th style="text-align:right; padding:4px 6px;" title="${escapeHtml(M[k].def)}">${escapeHtml(M[k].th)}</th>`).join("")}<th></th></tr></thead>
          <tbody>${rows.map((r) => `<tr style="border-top:1px solid #eef0ee;" data-pk="${r.province_code}"><td style="padding:5px 6px;">${escapeHtml(r.province_name_th)}<div class="muted" style="font-size:11.5px;">${escapeHtml(r.region_th)}</div></td>
            <td>${r.agent_name ? escapeHtml(r.agent_name) : '<span class="muted">–</span>'}</td>${SHOW.map((k) => cell(r, k)).join("")}
            <td><button type="button" class="btn btn-ghost btn-sm" style="white-space:nowrap;" data-edit="${r.province_code}">ตั้งเป้า</button></td></tr>
            ${(r.ceos || []).map((x) => `<tr data-pk="${x.territory_id}" style="background:#fafcfa;"><td></td><td style="padding:4px 6px;">${escapeHtml(x.agent_name)}<div class="muted" style="font-size:11.5px;">${escapeHtml(x.ceo_code)}${x.scope_label ? ` · ${escapeHtml(x.scope_label)}` : ""}</div></td>${SHOW.map((k) => cell(x, k)).join("")}<td><button type="button" class="btn btn-ghost btn-sm" style="white-space:nowrap;" data-edit="${x.territory_id}">ตั้งเป้า</button></td></tr>${editing === x.territory_id ? form(x, x.territory_id) : ""}`).join("")}
            ${editing === r.province_code ? form(r, r.province_code) : ""}`).join("")
    || `<tr><td colspan="${SHOW.length + 3}" class="muted" style="padding:8px;">ยังไม่มีจังหวัดที่มี CEO หรือมีเป้า — เอาเครื่องหมายช่องด้านบนออกเพื่อดูทุกจังหวัด</td></tr>`}</tbody></table></div>
        <div class="detail-line muted">${d.metrics.map((m) => `<strong>${escapeHtml(m.th)}</strong>: ${escapeHtml(m.def)}`).join(" · ")}</div>`;
    } catch (err) { el.innerHTML = `<div class="empty-state">${escapeHtml(errText(err))}</div>`; }
  }

  el.addEventListener("change", (e) => {
    if (e.target.id === "pkPeriod" && e.target.value) { period = e.target.value; editing = null; load(); }
    if (e.target.id === "pkOnly") { onlyAgents = e.target.checked; load(); }
  });
  el.addEventListener("click", async (e) => {
    const t = e.target;
    if (t.dataset.edit) { editing = editing === t.dataset.edit ? null : t.dataset.edit; load(); return; }
    if (t.dataset.save) {
      const targets = Object.fromEntries([...el.querySelectorAll("[data-tg]")].map((i) => [i.dataset.tg, i.value.trim() === "" ? null : Number(i.value)]));
      try {
        const one = /^[0-9a-f-]{36}$/.test(t.dataset.save); // เป้าของ CEO รายเดียวในจังหวัดหลาย CEO
        const r = await AgroLinkAdminAPI.put(one ? "/admin/provincial/ceo-targets" : "/admin/provincial/targets", { [one ? "territory_id" : "province_code"]: t.dataset.save, period, months: Number(document.getElementById("pkMonths").value), targets, note: document.getElementById("pkNote").value.trim() });
        toast(`บันทึกเป้าแล้ว ${r.periods.length} เดือน`); editing = null; load();
      } catch (err) { toast(errText(err), true); }
    }
  });
  document.querySelectorAll('[data-page="provincial-agents"]').forEach((b) => b.addEventListener("click", load));
}());
