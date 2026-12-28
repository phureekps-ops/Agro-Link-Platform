/**
 * AgroLink WorkOS — หน้าเว็บ (ตาม AgroLink_WorkOS_Dashboard_Wireframes + Developer Specification v1.0)
 *
 *   #overview     Executive Overview (CEO/Board/PMO/ผู้ช่วย CEO)
 *   #pmo          PMO Control Tower
 *   #dept/<id>    Department Performance
 *   #me           My Workspace (ทุกคน)
 *   #work         Projects & Tasks · #kpi (+/okr) KPI & OKR · #admin  Administration
 *   #finance/<tab>  Finance & Budget · #pipeline  Business Pipeline (Phase 2)
 *   #analytics  Business & Revenue Analytics · #reports  รายงานมาตรฐาน PDF/Excel · #admin/metrics นิยามตัวชี้วัด (Phase 3)
 *   ลิงก์ตรงจากแจ้งเตือน: #task/<id> · #project/<id> · #expense/<id> · #deal/<id>
 *
 * ไม่มีตัวเลขสมมติ: รายได้/เงินสดแสดงเฉพาะที่ผู้รับรองคนที่สองรับรองแล้ว · GMV ยังรอนิยาม (Spec §12 Data freshness)
 */
(function () {
  "use strict";

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const view = $("#view");

  const STATUS_TH = {
    not_started: "ยังไม่เริ่ม", in_progress: "กำลังทำ", pending_review: "รอตรวจรับ", changes_requested: "ให้แก้ไข",
    completed: "เสร็จแล้ว", on_hold: "พักไว้", cancelled: "ยกเลิก", overdue: "เกินกำหนด",
  };
  const PROJ_TH = { planning: "วางแผน", on_track: "ตามแผน", at_risk: "มีความเสี่ยง", delayed: "ล่าช้า", on_hold: "พักไว้", completed: "เสร็จแล้ว", cancelled: "ยกเลิก" };
  const PRIO_TH = { low: "ต่ำ", medium: "ปานกลาง", high: "สูง", critical: "เร่งด่วน" };
  const SEV_TH = { critical: "วิกฤต", high: "สูง", medium: "ปานกลาง", low: "ต่ำ" };
  const RISK_ST_TH = { open: "เปิด", mitigating: "กำลังแก้ไข", escalated: "ยกระดับ", closed: "ปิดแล้ว" };
  const KPI_ST_TH = { draft: "ร่าง", submitted: "รออนุมัติ", approved: "อนุมัติแล้ว", rejected: "ตีกลับ" };
  const ROLE_TH = { board: "คณะกรรมการ", ceo: "กรรมการผู้จัดการ", ceo_assistant: "ผู้ช่วย CEO", pmo: "PMO", director: "ผู้อำนวยการฝ่าย", employee: "พนักงาน", finance: "การเงิน" };
  const ERR = {
    forbidden: "ไม่มีสิทธิ์ทำรายการนี้", evidence_required: "ต้องแนบหลักฐานก่อนส่งตรวจ", reviewer_required: "งานนี้ยังไม่มีผู้ตรวจรับ",
    dependencies_open: "ยังมีงานที่ต้องเสร็จก่อน (dependency) ค้างอยู่", cannot_review_own_task: "ตรวจรับงานของตนเองไม่ได้",
    not_reviewer: "ท่านไม่ใช่ผู้ตรวจรับงานนี้", reason_required: "กรุณาระบุเหตุผล", task_closed: "งานนี้ปิดแล้ว",
    use_review: "งานจะเสร็จได้เมื่อผู้ตรวจรับอนุมัติ", only_assignee_submits: "ผู้รับผิดชอบงานเป็นผู้ส่งตรวจ",
    can_only_assign_self: "พนักงานสร้างงานให้ตนเองได้เท่านั้น", other_department: "สร้างงานได้เฉพาะในฝ่ายของตน",
    reviewer_cannot_be_assignee: "ผู้ตรวจรับต้องไม่ใช่คนเดียวกับผู้รับผิดชอบ", code_already_exists: "รหัสนี้มีอยู่แล้ว",
    not_approver: "ท่านไม่ใช่ผู้อนุมัติ KPI นี้", cannot_approve_own_submission: "อนุมัติผลที่ตนเองส่งไม่ได้",
    result_already_approved: "ผลนี้อนุมัติแล้ว", target_and_actual_required: "กรุณากรอกเป้าหมายและผลจริง",
    ceo_only: "เฉพาะกรรมการผู้จัดการ", already_decided: "ตัดสินใจไปแล้ว", dependency_cycle: "เชื่อมแล้วจะวนกลับมาที่งานเดิม",
    last_admin: "ต้องเหลือผู้ดูแลระบบอย่างน้อย 1 คน", email_already_exists: "อีเมลนี้มีอยู่แล้ว",
    domain_not_allowed: "ใช้ได้เฉพาะอีเมลของบริษัท", file_too_large: "ไฟล์ใหญ่เกิน 5 MB", unsupported_content_type: "รองรับเฉพาะ PDF, JPG, PNG, WEBP — ไฟล์อื่นให้แนบลิงก์ Google Drive",
    invalid_field: "ข้อมูลไม่ถูกต้อง", missing_field: "กรุณากรอกข้อมูลให้ครบ", network: "เชื่อมต่อระบบไม่ได้",
    workos_migration_not_applied: "ฐานข้อมูลยังไม่ได้รัน grant_workos.sql", not_submitted: "ยังไม่ได้ส่งผล",
  };
  const errText = (e) => {
    const b = (e && e.body) || {};
    const t = ERR[b.error] || ERR[e && e.message] || `ทำรายการไม่สำเร็จ (${b.error || (e && e.message) || "error"})`;
    return b.field ? `${t}: ${b.field}` : t;
  };
  function toast(msg, isErr) {
    const el = $("#woToast");
    el.textContent = msg; el.className = isErr ? "err" : ""; el.style.display = "block";
    clearTimeout(toast.t); toast.t = setTimeout(() => { el.style.display = "none"; }, 3800);
  }
  const ds = (d) => (d ? String(d).slice(0, 10) : "");
  const fmtD = (d) => (d ? new Date(`${ds(d)}T00:00:00`).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit" }) : "—");
  const fmtDT = (d) => (d ? new Date(d).toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
  const num = (v, dec = 0) => (v == null || v === "" ? "—" : Number(v).toLocaleString("th-TH", { maximumFractionDigits: dec }));
  const pct = (v) => (v == null ? "—" : `${num(Math.min(100, Number(v)), 1)}%`);
  const chip = (cls, label) => `<span class="chip ${esc(cls)}">${esc(label)}</span>`;
  const taskChip = (t) => (t.overdue ? `${chip(t.status, STATUS_TH[t.status])} ${chip("overdue", "เกินกำหนด")}` : chip(t.status, STATUS_TH[t.status]));
  const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

  const st = { me: null, period: null };
  const person = (id) => (st.me.people.find((p) => p.user_id === id) || {}).display_name || "—";
  const deptName = (id) => (st.me.departments.find((d) => d.department_id === id) || {}).name || "—";

  function periods() {
    const out = []; const now = new Date(Date.now() + 7 * 3600e3);
    for (let i = -12; i <= 2; i += 1) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
      const v = d.toISOString().slice(0, 7);
      out.push({ v, l: d.toLocaleDateString("th-TH", { month: "long", year: "numeric", timeZone: "UTC" }) });
    }
    return out.reverse();
  }
  const periodSelect = () => `<label>รอบเวลา <select id="fPeriod">${periods().map((p) => `<option value="${p.v}"${p.v === st.period ? " selected" : ""}>${esc(p.l)}</option>`).join("")}</select></label>`;
  function bindPeriod(rerender) {
    const el = $("#fPeriod");
    if (el) el.addEventListener("change", () => { st.period = el.value; rerender(); });
  }

  function head(title, sub, extra = "") {
    const u = st.me.user;
    return `<div class="wo-head"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div>
      <div class="wo-who"><b>${new Date().toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}</b><br>${esc(u.display_name)} · ${esc(ROLE_TH[u.role] || u.role)}</div></div>
      <div class="print-meta">AgroLink WorkOS · ${esc(title)} · รอบ ${esc(st.period)} · ตัวกรอง ${esc(decodeURIComponent(location.hash || "—"))} · สร้างรายงานเมื่อ ${esc(new Date().toLocaleString("th-TH"))} โดย ${esc(u.display_name)} · ข้อมูลจากระบบ WorkOS</div>${extra}`;
  }
  const stat = (k, v, n, alert) => `<div class="wo-card wo-stat${alert ? " alert" : ""}"><div class="k">${esc(k)}</div><div class="v">${v}</div><div class="n">${n}</div></div>`;
  const fresh = (status, label) => `<span class="wo-fresh ${esc(status)}">${esc(label)}</span>`;

  /** แท่งผลลัพธ์ KPI (ค่าที่แสดงจำกัด 100%) */
  function barRows(items, emptyText) {
    if (!items.length) return `<div class="wo-empty">${esc(emptyText)}</div>`;
    return items.map((it) => {
      const v = it.value == null ? null : Math.max(0, Math.min(100, Number(it.value)));
      const tip = it.value == null ? it.na || "ยังไม่มีผล" : `${num(it.value, 1)}%${Number(it.value) > 100 ? " (เกินเป้า)" : ""}`;
      return `<div class="bar-row" title="${esc(`${it.label}: ${tip}`)}"><div class="lbl">${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ""}</div>
        <div class="bar-track">${v == null ? "" : `<div class="bar-fill" style="width:${v}%"></div>`}</div>
        <div class="bar-val${v == null ? " na" : ""}">${v == null ? esc(it.na || "—") : `${num(v, 0)}%`}</div></div>`;
    }).join("");
  }

  // ---------------------------------------------------------------------------
  // หน้าต่างรายละเอียด/ฟอร์ม
  // ---------------------------------------------------------------------------
  function modal(html, { center = false } = {}) {
    const ov = document.createElement("div");
    ov.className = `wo-overlay${center ? " center" : ""}`;
    ov.innerHTML = `<div class="wo-drawer" role="dialog" aria-modal="true"><button class="wo-close" aria-label="ปิด">×</button>${html}</div>`;
    const close = () => { ov.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    ov.addEventListener("click", (e) => { if (e.target === ov || e.target.classList.contains("wo-close")) close(); });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(ov);
    const first = ov.querySelector("input, select, textarea");
    if (first) setTimeout(() => first.focus(), 0);
    return { el: ov.firstChild, close };
  }
  const opt = (list, val, { blank = "— ไม่ระบุ —" } = {}) => (blank !== null ? `<option value="">${esc(blank)}</option>` : "")
    + list.map(([v, l]) => `<option value="${esc(v)}"${v === val ? " selected" : ""}>${esc(l)}</option>`).join("");
  const peopleOpts = (val, filter) => opt(st.me.people.filter(filter || (() => true)).map((p) => [p.user_id, `${p.display_name}${p.position ? ` · ${p.position}` : ""}`]), val);
  const deptOpts = (val, blank) => opt(st.me.departments.map((d) => [d.department_id, d.name]), val, { blank: blank === undefined ? "— เลือกฝ่าย —" : blank });
  const formData = (form) => {
    const out = {};
    $$("[name]", form).forEach((el) => {
      if (el.type === "checkbox") out[el.name] = el.checked;
      else if (el.type !== "file") out[el.name] = el.value.trim() === "" ? null : el.value.trim();
    });
    return out;
  };
  async function submitForm(form, fn, okMsg) {
    const btn = $("button[type=submit]", form);
    if (btn) btn.disabled = true;
    try { const r = await fn(formData(form)); if (okMsg) toast(okMsg); return r; } catch (e) { toast(errText(e), true); return null; } finally { if (btn) btn.disabled = false; }
  }
  const fileToBase64 = (file) => new Promise((resolve, reject) => {
    const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = reject; r.readAsDataURL(file);
  });

  // ===========================================================================
  // Executive Overview
  // ===========================================================================
  async function viewOverview() {
    const d = await WO.get(`/workos/dashboard/executive?period=${st.period}`);
    const c = d.cards;
    const port = Object.fromEntries(d.portfolio.map((p) => [p.status, p.n]));
    view.innerHTML = head("Executive Overview", "ภาพรวมองค์กร • รายได้ • การใช้งบประมาณ • โครงการ • ประเด็นรอตัดสินใจ",
      `<div class="wo-filters">${periodSelect()}<button class="wo-btn ghost" data-print>พิมพ์ / PDF</button></div>`) + `
      <div class="wo-grid wo-cards">
        ${stat("Revenue MTD", c.revenue.value == null ? "฿—" : baht(c.revenue.value), fresh(c.revenue.status === "certified" ? "live" : c.revenue.status, c.revenue.note))}
        ${stat("ใช้งบประมาณสะสม", c.expense.value == null ? "฿—" : baht(c.expense.value), fresh(c.expense.status === "certified" ? "live" : c.expense.status, c.expense.budget ? `${num(c.expense.used_pct, 1)}% ของงบ ${baht(c.expense.budget)}` : c.expense.note))}
        ${c.coops_active ? stat("สหกรณ์ที่ใช้งานจริง", num(c.coops_active.value), `${fresh(c.coops_active.status, "นิยามตั้งต้น")} ผ่าน KYB สะสม ${num(c.cooperatives.value)}`) : stat("สหกรณ์ (ผ่าน KYB)", num(c.cooperatives.value), fresh(c.cooperatives.status, c.cooperatives.note))}
        ${c.farmers_active ? stat("เกษตรกรที่ใช้งานจริง", num(c.farmers_active.value), `${fresh(c.farmers_active.status, "นิยามตั้งต้น")} ลงทะเบียน ${num(c.farmers.value)}`) : stat("เกษตรกรที่ลงทะเบียน", num(c.farmers.value), fresh(c.farmers.status, c.farmers.note))}
        ${stat("GMV MTD", c.gmv.value == null ? "฿—" : baht(c.gmv.value), `${fresh(c.gmv.status, c.gmv.status === "definition_default" ? "นิยามตั้งต้น" : c.gmv.note)} <a href="#analytics">แนวโน้ม</a>`)}
        ${stat("Projects On Track", `${num(c.projects.on_track)} / ${num(c.projects.active)}`, fresh("live", "จากทะเบียนโครงการ"))}
      </div>
      <div class="wo-card" id="briefCard" style="margin-bottom:16px"><h2>Management Brief</h2><div class="wo-empty">กำลังวิเคราะห์…</div></div>
      <div class="wo-grid wo-two">
        <div class="wo-card"><h2>Revenue Trend by Source <small>รับรองแล้ว · 12 เดือน · พันบาท</small></h2>
          ${d.revenue_trend && d.revenue_trend.length ? revenueChart(d.revenue_trend, st.period) : `<div class="wo-note">ยังไม่มีรายได้ที่รับรองในช่วง 12 เดือนนี้ — ฝ่ายการเงินบันทึกรายได้รายเดือนแยก 8 แหล่ง (Transaction Fee, Membership, SaaS, Advertising, Data &amp; AI Analytics, Carbon Credit, Value-Added Services, International Services) ที่เมนู <a href="#finance/revenue">Finance → รายได้</a> แล้วผู้รับรองคนที่สองรับรอง · ไม่แสดงตัวเลขสมมติ</div>`}</div>
        <div class="wo-card"><h2>Department KPI Scorecard <small>ผลที่อนุมัติแล้ว · ${esc(st.period)}</small></h2>
          ${barRows(d.departments.filter((x) => !["CEO"].includes(x.code)).map((x) => ({
            label: x.name, sub: `KPI ${x.kpis} · อนุมัติ ${x.approved_count} · รออนุมัติ ${x.submitted} · ยังไม่ส่ง ${x.missing + x.draft}`,
            value: x.achievement, na: x.kpis ? "รอผล" : "ยังไม่มี KPI",
          })), "ยังไม่มีฝ่าย")}</div>
        <div class="wo-card"><h2>Project Portfolio Health</h2>
          <div class="status-tiles">
            ${["on_track", "at_risk", "delayed", "on_hold", "planning"].map((s) => `<div>${chip(s, PROJ_TH[s])}<b>${num(port[s] || 0)}</b></div>`).join("")}
          </div>
          ${d.slipping_milestones.length ? `<h4 style="margin:14px 0 6px;font-size:13px">หลักไมล์ที่เลื่อน/เลยกำหนด</h4><ul class="wo-list">${d.slipping_milestones.map((m) => `<li><div><div class="t">${esc(m.name)}</div><div class="s">${esc(m.project_name)} · แผน ${fmtD(m.planned_date)}${m.forecast_date ? ` → คาดการณ์ ${fmtD(m.forecast_date)}` : ""}</div></div></li>`).join("")}</ul>` : ""}
        </div>
        <div class="wo-card"><h2>Decision Queue &amp; Critical Risks <small><a href="#pmo">ทะเบียนทั้งหมด</a></small></h2>
          ${decisionList(d.decisions)}
          <h4 style="margin:14px 0 6px;font-size:13px">ความเสี่ยงระดับวิกฤต/สูง</h4>${riskList(d.risks)}
          <h4 style="margin:14px 0 6px;font-size:13px">งานเกินกำหนดรายฝ่าย</h4>
          <div class="wo-actions">${d.overdue_by_department.map((x) => `<span class="chip${x.overdue ? " overdue" : ""}">${esc(x.code)} ${num(x.overdue)}</span>`).join("")}</div>
        </div>
      </div>`;
    bindPeriod(viewOverview);
    bindDecisionButtons(viewOverview);
    bindPrint();
    loadBrief($("#briefCard"), `period=${st.period}`);
  }

  function decisionList(list) {
    if (!list.length) return '<div class="wo-empty">ไม่มีเรื่องรอตัดสินใจ</div>';
    return `<ul class="wo-list">${list.map((x) => `<li><div><div class="t">${esc(x.title)}</div>
      <div class="s">เสนอโดย ${esc(x.proposed_by_name)}${x.department_name ? ` · ${esc(x.department_name)}` : ""} · กำหนด ${fmtD(x.due_date)}${x.due_date && ds(x.due_date) < today() ? " (เกินกำหนด)" : ""}${x.impact ? `<br>ผลกระทบ: ${esc(x.impact)}` : ""}</div></div>
      ${st.me.can.decide && x.status === "pending" ? `<button class="wo-btn sm" data-decide="${x.decision_id}">ตัดสินใจ</button>` : chip(x.status === "pending" ? "submitted" : "approved", x.status === "pending" ? "รอตัดสินใจ" : "ตัดสินใจแล้ว")}</li>`).join("")}</ul>`;
  }
  function riskList(list) {
    if (!list.length) return '<div class="wo-empty">ไม่มีรายการ</div>';
    return `<ul class="wo-list">${list.map((r) => `<li${r.record_id ? ` class="click" data-risk="${r.record_id}"` : ""}><div><div class="t">${esc(r.title)}</div>
      <div class="s">${r.type === "issue" ? "ประเด็นปัญหา" : "ความเสี่ยง"} · ${esc(r.owner_name || "ยังไม่มีเจ้าของ")} · ทบทวน ${fmtD(r.due_date)}${r.mitigation ? `<br>แผน: ${esc(r.mitigation)}` : ""}</div></div>
      <div>${chip(r.severity, SEV_TH[r.severity])} ${chip("", RISK_ST_TH[r.status])}</div></li>`).join("")}</ul>`;
  }
  function bindDecisionButtons(rerender) {
    $$("[data-decide]").forEach((b) => b.addEventListener("click", () => decideForm(b.dataset.decide, rerender)));
    $$("[data-risk]").forEach((b) => b.addEventListener("click", () => riskForm(b.dataset.risk, rerender)));
  }

  // ===========================================================================
  // PMO Control Tower
  // ===========================================================================
  async function viewPmo() {
    const d = await WO.get(`/workos/dashboard/pmo?period=${st.period}`);
    const c = d.cards;
    view.innerHTML = head("PMO Control Tower", "ควบคุม Roadmap, Milestone, งานข้ามฝ่าย, KPI submission และความเสี่ยง",
      `<div class="wo-filters">${periodSelect()}
        <button class="wo-btn ghost" id="addRisk">+ บันทึกความเสี่ยง/ประเด็น</button>
        <button class="wo-btn ghost" id="addDecision">+ เสนอเรื่องให้ตัดสินใจ</button>
        <button class="wo-btn ghost" id="exportCsv">ส่งออกงานทั้งหมด (Excel/CSV)</button><button class="wo-btn ghost" data-print>พิมพ์ / PDF</button></div>`) + `
      <div class="wo-grid wo-cards">
        ${stat("Active Projects", num(c.active_projects), "ทะเบียนโครงการ")}
        ${stat("Milestones Due", num(c.milestones_due), "ในรอบที่เลือก")}
        ${stat("Overdue Tasks", num(c.overdue_tasks), "ต้องติดตาม", c.overdue_tasks > 0)}
        ${stat("รอตรวจรับ", num(c.pending_review), "งานที่ส่งแล้วรอผู้ตรวจรับ")}
        ${stat("ยังไม่มีผู้รับผิดชอบ", num(c.unassigned), "งานที่ต้องมอบหมาย", c.unassigned > 0)}
        ${stat("Open Risks", num(c.open_risks), "ตาม severity")}
      </div>
      <div class="wo-grid wo-two-wide">
        <div class="wo-card"><h2>Milestone Timeline <small>○ แผน · ● คาดการณ์/จริง · เส้นประแดง = วันนี้</small></h2>${milestoneTimeline(d.milestones)}</div>
        <div class="wo-card"><h2>KPI Submission Status <small>${esc(st.period)}</small></h2>
          <div class="wo-scroll"><table class="wo-table"><thead><tr><th>ฝ่าย</th><th class="num">KPI</th><th class="num">อนุมัติ</th><th class="num">รออนุมัติ</th><th class="num">ยังไม่ส่ง</th></tr></thead><tbody>
          ${d.kpi_submission.filter((x) => x.code !== "CEO").map((x) => `<tr><td>${esc(x.name)}</td><td class="num">${num(x.kpis)}</td><td class="num">${num(x.approved_count)}</td><td class="num">${num(x.submitted)}</td><td class="num">${x.missing + x.draft ? `<span class="chip overdue">${num(x.missing + x.draft)}</span>` : "0"}</td></tr>`).join("")}
          </tbody></table></div></div>
        <div class="wo-card"><h2>Overdue &amp; Blocked Work</h2>${taskTable(d.attention, { cols: ["task", "owner", "due", "blocker"], empty: "ไม่มีงานเกินกำหนดหรือติดขัด" })}</div>
        <div class="wo-card"><h2>Risk &amp; Issue Register</h2>${riskList(d.risks)}</div>
        <div class="wo-card" style="grid-column:1/-1"><h2>Portfolio <small><a href="#work/projects">จัดการโครงการ</a></small></h2>${projectTable(d.projects)}</div>
      </div>`;
    bindPeriod(viewPmo);
    bindPrint();
    bindTaskRows(viewPmo);
    bindDecisionButtons(viewPmo);
    bindProjectRows(viewPmo);
    $("#addRisk").addEventListener("click", () => riskForm(null, viewPmo));
    $("#addDecision").addEventListener("click", () => decisionForm(viewPmo));
    $("#exportCsv").addEventListener("click", () => WO.download("/workos/tasks.csv", `workos-tasks-${today()}.csv`).catch((e) => toast(errText(e), true)));
  }

  /** ไทม์ไลน์หลักไมล์: แผน (วงกลมโปร่ง) → คาดการณ์/จริง (วงกลมทึบ) เส้นเชื่อม = ระยะที่เลื่อน */
  function milestoneTimeline(list) {
    const ms = list.filter((m) => m.status !== "cancelled");
    if (!ms.length) return '<div class="wo-empty">ยังไม่มีหลักไมล์ — เพิ่มได้ในหน้าโครงการ</div>';
    const t0 = today();
    const dates = ms.flatMap((m) => [m.planned_date, m.forecast_date, m.actual_date].filter(Boolean).map(ds)).concat([t0]);
    const toMs = (s) => Date.parse(`${s}T00:00:00Z`);
    const min = Math.min(...dates.map(toMs)) - 7 * 864e5; const max = Math.max(...dates.map(toMs)) + 7 * 864e5;
    const W = 720; const L = 210; const R = 16; const rowH = 26; const top = 24; const H = top + ms.length * rowH + 8;
    const x = (s) => L + ((toMs(s) - min) / (max - min)) * (W - L - R);
    const ticks = [];
    const d0 = new Date(min); let m = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() + 1, 1));
    while (m.getTime() < max) { ticks.push(m.toISOString().slice(0, 10)); m = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1)); }
    const rows = ms.map((mm, i) => {
      const y = top + i * rowH + rowH / 2;
      const p = ds(mm.planned_date); const f = ds(mm.actual_date || mm.forecast_date || mm.planned_date);
      const late = mm.variance_days > 0 || (mm.status !== "done" && p < t0 && !mm.actual_date);
      const col = mm.status === "done" ? "var(--wo-good)" : late ? "var(--wo-crit)" : "var(--wo-green-600)";
      const tip = `${mm.project_code} · ${mm.name}\nแผน ${fmtD(p)}${mm.forecast_date ? ` · คาดการณ์ ${fmtD(mm.forecast_date)}` : ""}${mm.actual_date ? ` · จริง ${fmtD(mm.actual_date)}` : ""}${mm.variance_days ? ` · คลาด ${mm.variance_days} วัน` : ""}`;
      return `<g><title>${esc(tip)}</title>
        <text class="name" x="0" y="${y + 4}">${esc(`${mm.project_code} · ${mm.name}`.slice(0, 32))}</text>
        ${f !== p ? `<line x1="${x(p)}" x2="${x(f)}" y1="${y}" y2="${y}" stroke="${col}" stroke-width="2"/>` : ""}
        <circle cx="${x(p)}" cy="${y}" r="5" fill="#fff" stroke="${col}" stroke-width="2"/>
        ${f !== p || mm.actual_date ? `<circle cx="${x(f)}" cy="${y}" r="5" fill="${col}" stroke="#fff" stroke-width="2"/>` : ""}
        ${mm.variance_days ? `<text x="${Math.max(x(p), x(f)) + 9}" y="${y + 4}">${mm.variance_days > 0 ? "+" : ""}${mm.variance_days} วัน</text>` : ""}</g>`;
    }).join("");
    return `<div class="wo-scroll"><svg class="tl" viewBox="0 0 ${W} ${H}" role="img" aria-label="ไทม์ไลน์หลักไมล์ ${ms.length} รายการ">
      ${ticks.map((tk) => `<line class="grid" x1="${x(tk)}" x2="${x(tk)}" y1="14" y2="${H}"/><text x="${x(tk) + 3}" y="12">${esc(new Date(`${tk}T00:00:00Z`).toLocaleDateString("th-TH", { month: "short", year: "2-digit", timeZone: "UTC" }))}</text>`).join("")}
      <line class="today" x1="${x(t0)}" x2="${x(t0)}" y1="14" y2="${H}"/>
      ${rows}</svg></div>`;
  }

  function taskTable(list, { cols = ["task", "dept", "owner", "due", "status"], empty = "ไม่มีงาน" } = {}) {
    if (!list.length) return `<div class="wo-empty">${esc(empty)}</div>`;
    const H = { task: "งาน", dept: "ฝ่าย", owner: "ผู้รับผิดชอบ", due: "กำหนดส่ง", status: "สถานะ", blocker: "สิ่งที่ติดขัด / ต่อไป", reviewer: "ผู้ตรวจรับ", evidence: "หลักฐาน", project: "โครงการ" };
    const cell = {
      task: (t) => `<b>${esc(t.title)}</b><div class="s" style="font-size:11.5px;color:var(--wo-ink-3)">${esc(t.code)}${t.priority === "high" || t.priority === "critical" ? ` · ${chip(`prio-${t.priority}`, PRIO_TH[t.priority])}` : ""}</div>`,
      dept: (t) => esc(t.department_code), owner: (t) => esc(t.assignee_name || "ยังไม่มอบหมาย"), reviewer: (t) => esc(t.reviewer_name || "—"),
      project: (t) => esc(t.project_code || "—"),
      due: (t) => `${fmtD(t.due_date)}${t.overdue ? `<div style="color:var(--wo-crit);font-size:11.5px">เกิน ${Math.round((Date.parse(today()) - Date.parse(ds(t.due_date))) / 864e5)} วัน</div>` : ""}`,
      status: (t) => taskChip(t), evidence: (t) => `${num(t.evidence_count)} รายการ`,
      blocker: (t) => esc(t.blocked_reason || (t.open_dependencies ? `รองาน dependency ${t.open_dependencies} งาน` : t.overdue ? "เกินกำหนด — ติดตามผู้รับผิดชอบ" : "")),
    };
    return `<div class="wo-scroll"><table class="wo-table"><thead><tr>${cols.map((c) => `<th>${H[c]}</th>`).join("")}</tr></thead><tbody>
      ${list.map((t) => `<tr class="click" data-task="${t.task_id}">${cols.map((c) => `<td>${cell[c](t)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }
  function bindTaskRows(rerender) {
    $$("[data-task]").forEach((r) => r.addEventListener("click", () => openTask(r.dataset.task, rerender)));
  }

  function projectTable(list) {
    if (!list.length) return '<div class="wo-empty">ยังไม่มีโครงการ</div>';
    return `<div class="wo-scroll"><table class="wo-table"><thead><tr><th>โครงการ</th><th>ฝ่าย</th><th>ผู้จัดการ</th><th>สถานะ</th><th class="num">งานค้าง</th><th class="num">เกินกำหนด</th><th>หลักไมล์ถัดไป</th><th>สิ้นสุด</th></tr></thead><tbody>
      ${list.map((p) => `<tr class="click" data-project="${p.project_id}"><td><b>${esc(p.name)}</b><div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(p.code)}</div></td>
        <td>${esc(p.department_name || "—")}</td><td>${esc(p.manager_name || "—")}</td><td>${chip(p.status, PROJ_TH[p.status])}${p.slipping_milestones ? `<div style="font-size:11.5px;color:var(--wo-crit)">หลักไมล์เลื่อน ${p.slipping_milestones}</div>` : ""}</td>
        <td class="num">${num(p.open_tasks)}</td><td class="num">${p.overdue_tasks ? `<span class="chip overdue">${num(p.overdue_tasks)}</span>` : "0"}</td><td>${fmtD(p.next_milestone_date)}</td><td>${fmtD(p.end_date)}</td></tr>`).join("")}
      </tbody></table></div>`;
  }
  function bindProjectRows(rerender) {
    $$("[data-project]").forEach((r) => r.addEventListener("click", () => openProject(r.dataset.project, rerender)));
  }

  // ===========================================================================
  // Department Performance
  // ===========================================================================
  async function viewDept(id) {
    const me = st.me;
    const allowed = me.can.see_all ? me.departments : me.departments.filter((d) => d.department_id === me.user.department_id);
    const deptId = id || (allowed.find((d) => d.department_id === me.user.department_id) || allowed.find((d) => !["CEO", "PMO"].includes(d.code)) || allowed[0] || {}).department_id;
    if (!deptId) { view.innerHTML = head("Department Performance", "") + '<div class="wo-card wo-empty">ท่านไม่มีสิทธิ์ดูภาพรวมฝ่าย</div>'; return; }
    const d = await WO.get(`/workos/dashboard/department/${deptId}?period=${st.period}`);
    const c = d.cards;
    const maxLoad = Math.max(1, ...d.workload.map((w) => w.active + w.in_review + w.overdue));
    view.innerHTML = head("Department Performance", "ผลลัพธ์รายฝ่าย • ภาระงาน • งานส่งมอบ • ประเด็นที่ต้องขอการสนับสนุน",
      `<div class="wo-filters"><label>ฝ่าย <select id="fDept">${opt(allowed.map((x) => [x.department_id, x.name]), deptId, { blank: null })}</select></label>${periodSelect()}
       <button class="wo-btn" id="addTask">+ มอบหมายงาน</button>
       <button class="wo-btn ghost" id="askHelp">ขอการสนับสนุน / เสนอเรื่อง</button><button class="wo-btn ghost" data-print>พิมพ์ / PDF</button></div>`) + `
      <div class="wo-grid wo-cards">
        ${stat("KPI Achievement", c.kpi_achievement == null ? "—" : pct(c.kpi_achievement), `ถ่วงน้ำหนัก · อนุมัติ ${c.kpis_approved}/${c.kpis_total} KPI`)}
        ${stat("Tasks Completed", num(c.tasks_completed), "ผ่านการตรวจรับในรอบนี้")}
        ${stat("Overdue", num(c.overdue), "เลยกำหนดส่ง", c.overdue > 0)}
        ${stat("Open Issues", num(c.open_issues), "ความเสี่ยง/ประเด็นที่ยังเปิด")}
      </div>
      <div class="wo-grid wo-two">
        <div class="wo-card"><h2>Department KPI Progress <small>ผู้อำนวยการ: ${esc(d.department.director_name || "ยังไม่กำหนด")}</small></h2>
          ${barRows(d.kpis.map((k) => ({ label: `${k.code} ${k.name}`, sub: `${k.level === "individual" ? `รายบุคคล · ${k.owner_name || ""}` : "ระดับฝ่าย"} · เป้า ${num(k.target, 2)} ${k.unit} · จริง ${num(k.actual, 2)}`, value: k.result_status === "approved" ? k.achievement : null, na: k.result_status ? KPI_ST_TH[k.result_status] : "ยังไม่ส่ง" })), "ยังไม่มี KPI ของฝ่าย — กำหนดได้ที่เมนู KPI & OKR")}</div>
        <div class="wo-card"><h2>Team Workload</h2>
          <div class="legend"><span><i style="background:var(--wo-green-600)"></i>กำลังทำ</span><span><i style="background:var(--wo-blue)"></i>รอตรวจรับ</span><span><i style="background:var(--wo-crit)"></i>เกินกำหนด</span></div><div class="wo-note" style="margin:0 0 10px">นับจำนวนงานค้างต่อคน (งานเกินกำหนดแยกเป็นสีแดง ไม่นับซ้ำ)</div>
          ${d.workload.length ? d.workload.map((w) => {
            const seg = (n, col, lbl) => (n ? `<span style="width:${(n / maxLoad) * 100}%;background:${col}" title="${esc(`${lbl} ${n} งาน`)}"></span>` : "");
            return `<div class="bar-row"><div class="lbl">${esc(w.display_name)}<small>${esc(w.position || "")} · เสร็จในรอบ ${w.completed}</small></div>
              <div class="stack" style="background:transparent">${seg(w.active, "var(--wo-green-600)", "กำลังทำ")}${seg(w.in_review, "var(--wo-blue)", "รอตรวจรับ")}${seg(w.overdue, "var(--wo-crit)", "เกินกำหนด")}</div>
              <div class="bar-val">${w.active + w.in_review + w.overdue}</div></div>`;
          }).join("") : '<div class="wo-empty">ยังไม่มีบุคลากรในฝ่าย</div>'}</div>
        <div class="wo-card"><h2>Tasks &amp; Deliverables</h2>${taskTable(d.tasks, { cols: ["task", "owner", "due", "status", "evidence"], empty: "ยังไม่มีงานในรอบนี้" })}</div>
        <div class="wo-card"><h2>Escalations &amp; Support Needed</h2>${riskList(d.issues)}<h4 style="margin:14px 0 6px;font-size:13px">เรื่องที่เสนอผู้บริหาร</h4>${decisionList(d.decisions)}</div>
        <div class="wo-card" id="deptBrief"><h2>Management Brief</h2><div class="wo-empty">กำลังวิเคราะห์…</div></div>
      </div>`;
    $("#fDept").addEventListener("change", (e) => { location.hash = `#dept/${e.target.value}`; });
    bindPeriod(() => viewDept(deptId));
    bindPrint();
    loadBrief($("#deptBrief"), `period=${st.period}&department_id=${deptId}`);
    bindTaskRows(() => viewDept(deptId));
    bindDecisionButtons(() => viewDept(deptId));
    $("#addTask").addEventListener("click", () => taskForm({ department_id: deptId }, () => viewDept(deptId)));
    $("#askHelp").addEventListener("click", () => decisionForm(() => viewDept(deptId), { department_id: deptId }));
  }

  // ===========================================================================
  // My Workspace
  // ===========================================================================
  async function viewMe() {
    const d = await WO.get(`/workos/dashboard/me?period=${st.period}`);
    const c = d.cards;
    const t0 = today(); const wk = new Date(Date.parse(t0) + 7 * 864e5).toISOString().slice(0, 10);
    const open = d.tasks.filter((t) => !["completed", "cancelled"].includes(t.status));
    const week = open.filter((t) => t.due_date && ds(t.due_date) <= wk).sort((a, b) => ds(a.due_date).localeCompare(ds(b.due_date)));
    view.innerHTML = head("My Workspace", "พื้นที่ทำงานส่วนบุคคล • งานที่ได้รับมอบหมาย • KPI • หลักฐานผลงาน",
      `<div class="wo-filters">${periodSelect()}<button class="wo-btn" id="addMine">+ เพิ่มงานของฉัน</button></div>`) + `
      <div class="wo-grid wo-cards">
        ${stat("My KPI Progress", c.kpi_progress == null ? "—" : pct(c.kpi_progress), "ผล KPI ที่อนุมัติแล้ว")}
        ${stat("Assigned Tasks", num(c.assigned), "งานที่ยังไม่ปิด")}
        ${stat("Due This Week", num(c.due_this_week), "ครบกำหนดภายใน 7 วัน")}
        ${stat("Overdue Tasks", num(c.overdue), "ต้องดำเนินการ", c.overdue > 0)}
        ${c.to_review ? stat("รอฉันตรวจรับ", num(c.to_review), "งานที่ส่งมาให้ตรวจ", true) : ""}
      </div>
      <div class="wo-grid wo-two-wide">
        <div class="wo-card"><h2>My Tasks <small>คลิกเพื่ออัปเดตความคืบหน้า แนบหลักฐาน และส่งตรวจ</small></h2>${taskTable(d.tasks, { cols: ["task", "project", "due", "status", "evidence"], empty: "ยังไม่มีงานที่ได้รับมอบหมาย" })}</div>
        <div class="wo-card"><h2>My KPI <small><a href="#kpi">กรอกผล</a></small></h2>
          ${barRows(d.kpis.map((k) => ({ label: `${k.code} ${k.name}`, sub: `เป้า ${num(k.target, 2)} · จริง ${num(k.actual, 2)} ${k.unit}${k.review_note ? ` · ${k.review_note}` : ""}`, value: k.result_status === "approved" ? k.achievement : null, na: k.result_status ? KPI_ST_TH[k.result_status] : "ยังไม่ส่ง" })), "ยังไม่มี KPI รายบุคคล")}</div>
        ${d.to_review.length ? `<div class="wo-card"><h2>รอฉันตรวจรับ</h2>${taskTable(d.to_review, { cols: ["task", "owner", "due", "evidence"] })}</div>` : ""}
        <div class="wo-card"><h2>Weekly Plan <small>ครบกำหนดภายใน 7 วัน + เกินกำหนด</small></h2>
          ${week.length ? `<ul class="wo-list">${week.map((t) => `<li class="click" data-task="${t.task_id}"><div><div class="t">${esc(t.title)}</div><div class="s">${fmtD(t.due_date)}</div></div>${taskChip(t)}</li>`).join("")}</ul>` : '<div class="wo-empty">ไม่มีงานครบกำหนดในสัปดาห์นี้</div>'}</div>
        <div class="wo-card"><h2>Feedback</h2>
          ${d.feedback.length ? `<ul class="wo-timeline">${d.feedback.map((f) => `<li><b>${esc(f.author_name)}</b> ${f.review_result ? chip(f.review_result === "approved" ? "approved" : "changes_requested", f.review_result === "approved" ? "อนุมัติ" : f.review_result === "rejected" ? "ไม่รับงาน" : "ให้แก้ไข") : ""}
            <div>${esc(f.note || "")}</div><div class="s">${esc(f.code)} ${esc(f.title)} · ${fmtDT(f.created_at)}</div></li>`).join("")}</ul>` : '<div class="wo-empty">ยังไม่มีความเห็นจากหัวหน้างาน</div>'}</div>
      </div>`;
    bindPeriod(viewMe);
    bindTaskRows(viewMe);
    $("#addMine").addEventListener("click", () => taskForm({ department_id: st.me.user.department_id, assignee_id: st.me.user.user_id }, viewMe));
  }

  // ===========================================================================
  // รายละเอียดงาน: สถานะ ความคืบหน้า หลักฐาน dependency การตรวจรับ ประวัติ
  // ===========================================================================
  async function openTask(id, after) {
    let t;
    try { t = await WO.get(`/workos/tasks/${id}`); } catch (e) { toast(errText(e), true); return; }
    const u = st.me.user;
    const moves = [];
    if (t.can.assignee) {
      if (["not_started", "on_hold", "changes_requested"].includes(t.status)) moves.push(["in_progress", "เริ่มทำ / ทำต่อ"]);
      if (["in_progress", "changes_requested"].includes(t.status)) moves.push(["pending_review", "ส่งตรวจรับ"]);
      if (["not_started", "in_progress"].includes(t.status)) moves.push(["on_hold", "พักงาน"]);
    }
    if (t.can.edit && !["completed", "cancelled"].includes(t.status)) moves.push(["cancelled", "ยกเลิกงาน"]);
    if (t.can.edit && ["completed", "cancelled"].includes(t.status)) moves.push(["in_progress", "เปิดงานใหม่"]);
    const closed = ["completed", "cancelled"].includes(t.status);
    const canEvidence = !closed && (t.can.assignee || t.can.edit);
    const m = modal(`
      <h3>${esc(t.title)}</h3>
      <div class="sub">${esc(t.code)} · ${esc(t.department_name)}${t.project_name ? ` · ${esc(t.project_name)}` : ""} · ${t.source === "directive" ? "ข้อสั่งการ" : t.source === "self" ? "งานที่สร้างเอง" : "งานที่ได้รับมอบหมาย"}</div>
      <div class="wo-actions" style="margin-bottom:12px">${taskChip(t)} ${chip(`prio-${t.priority}`, `ความสำคัญ: ${PRIO_TH[t.priority]}`)} <span class="chip">ความคืบหน้า ${t.progress_pct}%</span></div>
      <dl class="wo-kv">
        <dt>ผู้รับผิดชอบ</dt><dd>${esc(t.assignee_name || "ยังไม่มอบหมาย")}</dd>
        <dt>ผู้ตรวจรับ</dt><dd>${esc(t.reviewer_name || "ยังไม่กำหนด")}</dd>
        <dt>มอบหมายโดย</dt><dd>${esc(t.created_by_name)}</dd>
        <dt>กำหนดส่ง</dt><dd>${fmtD(t.due_date)}${t.start_date ? ` (เริ่ม ${fmtD(t.start_date)})` : ""}</dd>
        ${t.acceptance_criteria ? `<dt>เกณฑ์ตรวจรับ</dt><dd>${esc(t.acceptance_criteria)}</dd>` : ""}
        ${t.description ? `<dt>รายละเอียด</dt><dd style="white-space:pre-wrap">${esc(t.description)}</dd>` : ""}
        ${t.blocked_reason ? `<dt>สิ่งที่ติดขัด</dt><dd>${esc(t.blocked_reason)}</dd>` : ""}
      </dl>
      ${t.evidence_required && !t.evidence.length && !closed ? '<div class="wo-note warn" style="margin-top:12px">งานนี้ต้องแนบหลักฐานอย่างน้อย 1 รายการก่อนส่งตรวจรับ</div>' : ""}
      <div class="wo-actions" style="margin-top:14px">
        ${moves.map(([to, l]) => `<button class="wo-btn${to === "cancelled" ? " danger" : to === "pending_review" ? "" : " ghost"}" data-move="${to}">${esc(l)}</button>`).join("")}
        ${t.can.edit && !closed ? '<button class="wo-btn ghost" id="editTask">แก้ไขงาน</button>' : ""}
      </div>
      ${t.can.review ? `<h4>ตรวจรับงาน</h4><textarea class="wo-in" id="revNote" placeholder="ความเห็น / เหตุผล (จำเป็นเมื่อให้แก้ไขหรือไม่รับงาน)"></textarea>
        <div class="wo-actions" style="margin-top:8px"><button class="wo-btn" data-review="approve">อนุมัติ — งานเสร็จ</button>
        <button class="wo-btn ghost" data-review="changes">ให้แก้ไข</button><button class="wo-btn danger" data-review="reject">ไม่รับงาน</button></div>` : ""}
      <h4>หลักฐานผลงาน (${t.evidence.length})</h4>
      ${t.evidence.length ? `<ul class="wo-list">${t.evidence.map((e) => `<li><div><div class="t">${e.kind === "link" ? `<a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer">${esc(e.description || e.url)}</a>` : `<a href="#" data-file="${e.evidence_id}" data-name="${esc(e.file_name)}">${esc(e.file_name)}</a>`}</div>
        <div class="s">${e.kind === "link" ? "ลิงก์" : `ไฟล์ ${num(Math.max(1, Math.ceil((e.byte_size || 0) / 1024)))} KB`} · ${esc(e.uploaded_by_name)} · ${fmtDT(e.created_at)}${e.kind === "file" && e.description ? ` · ${esc(e.description)}` : ""}</div></div></li>`).join("")}</ul>` : '<div class="wo-empty">ยังไม่มีหลักฐาน</div>'}
      ${canEvidence ? `<form id="evForm" class="wo-form" style="margin-top:8px">
        <div class="full"><label>ลิงก์ (เช่น Google Drive)</label><input class="wo-in" name="url" placeholder="https://drive.google.com/..."></div>
        <div><label>หรือแนบไฟล์ (PDF/JPG/PNG ≤ 5 MB)</label><input class="wo-in" type="file" id="evFile" accept=".pdf,image/jpeg,image/png,image/webp"></div>
        <div><label>คำอธิบาย</label><input class="wo-in" name="description" maxlength="1000"></div>
        <div class="full"><button class="wo-btn ghost" type="submit">แนบหลักฐาน</button></div></form>` : ""}
      ${!closed && (t.can.assignee || t.can.edit || t.reviewer_id === u.user_id) ? `<h4>อัปเดตความคืบหน้า / ความเห็น</h4>
        <form id="upForm" class="wo-form"><div class="full"><textarea class="wo-in" name="note" required placeholder="ทำอะไรไปแล้ว ติดอะไร ต่อไปจะทำอะไร"></textarea></div>
        ${t.can.assignee || t.can.edit ? `<div><label>ความคืบหน้า (%) — 100% เมื่อตรวจรับผ่าน</label><input class="wo-in" name="progress_pct" type="number" min="0" max="99" value="${Math.min(99, t.progress_pct)}"></div><div><label>ชั่วโมงที่ใช้ (ถ้าบริษัทกำหนด)</label><input class="wo-in" name="hours" type="number" min="0" step="0.5"></div>` : ""}
        <div class="full"><button class="wo-btn ghost" type="submit">บันทึก</button></div></form>` : ""}
      <h4>งานที่ต้องเสร็จก่อน (dependency)</h4>
      ${t.dependencies.length ? `<ul class="wo-list">${t.dependencies.map((x) => `<li><div><div class="t">${esc(x.code)} ${esc(x.title)}</div><div class="s">กำหนด ${fmtD(x.due_date)}</div></div><div>${chip(x.status, STATUS_TH[x.status])}${t.can.edit ? ` <button class="wo-btn sm ghost" data-undep="${x.task_id}">เอาออก</button>` : ""}</div></li>`).join("")}</ul>` : '<div class="wo-empty">ไม่มี</div>'}
      ${t.can.edit && !closed ? '<div class="wo-actions"><input class="wo-in" id="depSearch" placeholder="ค้นหารหัส/ชื่องาน เพื่อเพิ่ม dependency" style="flex:1"><button class="wo-btn sm ghost" id="depFind">ค้นหา</button></div><div id="depResults"></div>' : ""}
      <h4>ประวัติ</h4>
      <ul class="wo-timeline">${t.updates.map((x) => `<li><b>${esc(x.author_name)}</b> ${x.kind === "status" ? `เปลี่ยนสถานะ ${esc(STATUS_TH[x.status_from] || "")} → ${esc(STATUS_TH[x.status_to] || "")}` : x.kind === "review" ? `ตรวจรับ: ${esc({ approved: "อนุมัติ", changes_requested: "ให้แก้ไข", rejected: "ไม่รับงาน" }[x.review_result])}` : x.kind === "progress" ? `อัปเดตความคืบหน้า${x.progress_pct != null ? ` ${x.progress_pct}%` : ""}${x.hours != null ? ` · ${num(x.hours, 1)} ชม.` : ""}` : "ความเห็น"}
        ${x.note ? `<div>${esc(x.note)}</div>` : ""}<div class="s">${fmtDT(x.created_at)}</div></li>`).join("") || '<li class="s">ยังไม่มี</li>'}
        <li><b>${esc(t.created_by_name)}</b> สร้างงาน<div class="s">${fmtDT(t.created_at)}</div></li></ul>`);
    const refresh = async () => { m.close(); if (after) await after(); openTask(id, after); };
    $$("[data-move]", m.el).forEach((b) => b.addEventListener("click", async () => {
      const to = b.dataset.move;
      let note = null;
      if (to === "cancelled") { note = window.prompt("เหตุผลที่ยกเลิกงาน"); if (note == null) return; }
      try { await WO.post(`/workos/tasks/${id}/status`, { to, note }); toast("บันทึกแล้ว"); refresh(); } catch (e) { toast(errText(e), true); }
    }));
    $$("[data-review]", m.el).forEach((b) => b.addEventListener("click", async () => {
      try { await WO.post(`/workos/tasks/${id}/review`, { decision: b.dataset.review, note: $("#revNote", m.el).value.trim() || null }); toast("บันทึกผลการตรวจรับแล้ว"); refresh(); } catch (e) { toast(errText(e), true); }
    }));
    $$("[data-file]", m.el).forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); WO.download(`/workos/evidence/${a.dataset.file}/file`).catch((x) => toast(errText(x), true)); }));
    const ev = $("#evForm", m.el);
    if (ev) ev.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = formData(ev); const file = $("#evFile", m.el).files[0];
      const body = { description: f.description };
      if (file) {
        if (file.size > 5 * 1024 * 1024) { toast(ERR.file_too_large, true); return; }
        Object.assign(body, { file_base64: await fileToBase64(file), filename: file.name, content_type: file.type });
      } else if (f.url) body.url = f.url;
      else { toast("กรุณาใส่ลิงก์หรือเลือกไฟล์", true); return; }
      if (await submitForm(ev, () => WO.post(`/workos/tasks/${id}/evidence`, body), "แนบหลักฐานแล้ว")) refresh();
    });
    const up = $("#upForm", m.el);
    if (up) up.addEventListener("submit", async (e) => { e.preventDefault(); if (await submitForm(up, (f) => WO.post(`/workos/tasks/${id}/updates`, f), "บันทึกแล้ว")) refresh(); });
    const ed = $("#editTask", m.el);
    if (ed) ed.addEventListener("click", () => { m.close(); taskForm(t, after); });
    $$("[data-undep]", m.el).forEach((b) => b.addEventListener("click", async () => {
      try { await WO.del(`/workos/tasks/${id}/dependencies/${b.dataset.undep}`); refresh(); } catch (e) { toast(errText(e), true); }
    }));
    const df = $("#depFind", m.el);
    if (df) df.addEventListener("click", async () => {
      const q = $("#depSearch", m.el).value.trim();
      const list = (await WO.get(`/workos/tasks?open=1&q=${encodeURIComponent(q)}`)).filter((x) => x.task_id !== id).slice(0, 8);
      $("#depResults", m.el).innerHTML = list.length ? `<ul class="wo-list">${list.map((x) => `<li><div><div class="t">${esc(x.code)} ${esc(x.title)}</div><div class="s">${esc(x.department_code)} · ${fmtD(x.due_date)}</div></div><button class="wo-btn sm" data-adddep="${x.task_id}">เพิ่ม</button></li>`).join("")}</ul>` : '<div class="wo-empty">ไม่พบงาน</div>';
      $$("[data-adddep]", m.el).forEach((b) => b.addEventListener("click", async () => {
        try { await WO.post(`/workos/tasks/${id}/dependencies`, { depends_on_id: b.dataset.adddep }); refresh(); } catch (e) { toast(errText(e), true); }
      }));
    });
  }

  function taskForm(t, after) {
    const editing = Boolean(t && t.task_id);
    const me = st.me;
    const selfOnly = !me.can.manage_all && !["director", "ceo_assistant"].includes(me.user.role);
    const m = modal(`<h3>${editing ? "แก้ไขงาน" : "สร้างงาน / มอบหมายงาน"}</h3><div class="sub">${editing ? esc(t.code) : "ผู้ตรวจรับเริ่มต้น = ผู้อำนวยการฝ่าย (เปลี่ยนได้) · ผู้รับผิดชอบตรวจรับงานตนเองไม่ได้"}</div>
      <form class="wo-form" id="tf">
        <div class="full"><label>ชื่องาน *</label><input class="wo-in" name="title" required minlength="2" maxlength="300" value="${esc(t.title || "")}"></div>
        <div><label>ฝ่าย *</label><select class="wo-in" name="department_id" ${editing && !me.can.manage_all ? "disabled" : ""}>${deptOpts(t.department_id || me.user.department_id)}</select></div>
        <div><label>โครงการ</label><select class="wo-in" name="project_id" id="tfProject"><option value="">— ไม่ผูกโครงการ —</option></select></div>
        <div><label>ผู้รับผิดชอบ</label><select class="wo-in" name="assignee_id" ${selfOnly ? "disabled" : ""}>${peopleOpts(t.assignee_id || (selfOnly ? me.user.user_id : ""))}</select></div>
        <div><label>ผู้ตรวจรับ</label><select class="wo-in" name="reviewer_id">${peopleOpts(t.reviewer_id, (p) => p.user_id !== (t.assignee_id || ""))}</select></div>
        <div><label>วันเริ่ม</label><input class="wo-in" type="date" name="start_date" value="${ds(t.start_date)}"></div>
        <div><label>กำหนดส่ง</label><input class="wo-in" type="date" name="due_date" value="${ds(t.due_date)}"></div>
        <div><label>ความสำคัญ</label><select class="wo-in" name="priority">${opt(Object.entries(PRIO_TH), t.priority || "medium", { blank: null })}</select></div>
        <div><label style="margin-top:22px"><input type="checkbox" name="evidence_required" ${t.evidence_required === false ? "" : "checked"}> ต้องแนบหลักฐานก่อนส่งตรวจ</label></div>
        <div class="full"><label>เกณฑ์ตรวจรับ (acceptance criteria)</label><textarea class="wo-in" name="acceptance_criteria" maxlength="4000">${esc(t.acceptance_criteria || "")}</textarea></div>
        <div class="full"><label>รายละเอียด</label><textarea class="wo-in" name="description" maxlength="8000">${esc(t.description || "")}</textarea></div>
        ${editing ? `<div class="full"><label>สิ่งที่ติดขัด (ถ้ามี — แสดงใน PMO)</label><input class="wo-in" name="blocked_reason" maxlength="1000" value="${esc(t.blocked_reason || "")}"></div>` : ""}
        <div class="full"><button class="wo-btn" type="submit">${editing ? "บันทึก" : "สร้างงาน"}</button></div></form>`, { center: true });
    WO.get("/workos/projects").then((ps) => {
      $("#tfProject", m.el).innerHTML = `<option value="">— ไม่ผูกโครงการ —</option>${ps.filter((p) => !["completed", "cancelled"].includes(p.status)).map((p) => `<option value="${p.project_id}"${p.project_id === t.project_id ? " selected" : ""}>${esc(p.code)} ${esc(p.name)}</option>`).join("")}`;
    }).catch(() => {});
    const form = $("#tf", m.el);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await submitForm(form, (f) => {
        if (selfOnly) f.assignee_id = me.user.user_id;
        if (editing && !me.can.manage_all) delete f.department_id;
        return editing ? WO.patch(`/workos/tasks/${t.task_id}`, f) : WO.post("/workos/tasks", f);
      }, editing ? "บันทึกแล้ว" : "สร้างงานแล้ว");
      if (r) { m.close(); if (after) await after(); openTask(r.task_id, after); }
    });
  }

  // ===========================================================================
  // โครงการ
  // ===========================================================================
  async function openProject(id, after) {
    let p;
    try { p = await WO.get(`/workos/projects/${id}`); } catch (e) { toast(errText(e), true); return; }
    const tasks = await WO.get(`/workos/tasks?project_id=${id}`);
    const m = modal(`<h3>${esc(p.name)}</h3><div class="sub">${esc(p.code)} · ${esc(p.department_name || "—")} · ผู้จัดการ ${esc(p.manager_name || "—")} · ${fmtD(p.start_date)} – ${fmtD(p.end_date)}</div>
      <div class="wo-actions" style="margin-bottom:10px">${chip(p.status, PROJ_TH[p.status])} <span class="chip">งานค้าง ${p.open_tasks}</span> <span class="chip${p.overdue_tasks ? " overdue" : ""}">เกินกำหนด ${p.overdue_tasks}</span></div>
      ${p.status_note ? `<div class="wo-note">${esc(p.status_note)}</div>` : ""}
      ${p.description ? `<p style="white-space:pre-wrap">${esc(p.description)}</p>` : ""}
      ${p.can.edit ? '<div class="wo-actions"><button class="wo-btn ghost" id="pEdit">แก้ไข / อัปเดตสถานะ</button><button class="wo-btn ghost" id="pTask">+ เพิ่มงานในโครงการ</button></div>' : ""}
      <h4>หลักไมล์</h4>
      <div class="wo-scroll"><table class="wo-table"><thead><tr><th>หลักไมล์</th><th>แผน</th><th>คาดการณ์</th><th>จริง</th><th>สถานะ</th></tr></thead><tbody>
      ${p.milestones.map((x) => `<tr${p.can.edit ? ` class="click" data-ms="${x.milestone_id}"` : ""}><td>${esc(x.name)}<div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(x.owner_name || "")}</div></td><td>${fmtD(x.planned_date)}</td><td>${fmtD(x.forecast_date)}</td><td>${fmtD(x.actual_date)}</td>
        <td>${chip({ done: "completed", cancelled: "cancelled", in_progress: "in_progress" }[x.status] || "not_started", { planned: "ตามแผน", in_progress: "กำลังทำ", done: "สำเร็จ", cancelled: "ยกเลิก" }[x.status])}</td></tr>`).join("") || '<tr><td colspan="5" class="wo-empty">ยังไม่มีหลักไมล์</td></tr>'}
      </tbody></table></div>
      ${p.can.edit ? '<button class="wo-btn sm ghost" id="msAdd" style="margin-top:8px">+ เพิ่มหลักไมล์</button>' : ""}
      <h4>งานในโครงการ (${tasks.length})</h4>${taskTable(tasks, { cols: ["task", "owner", "due", "status"] })}
      <h4>ความเสี่ยงที่เปิดอยู่</h4>${riskList(p.risks)}`);
    const refresh = async () => { m.close(); if (after) await after(); openProject(id, after); };
    $$("[data-task]", m.el).forEach((r) => r.addEventListener("click", () => { m.close(); openTask(r.dataset.task, after); }));
    $$("[data-risk]", m.el).forEach((r) => r.addEventListener("click", () => riskForm(r.dataset.risk, refresh)));
    if (p.can.edit) {
      $("#pEdit", m.el).addEventListener("click", () => { m.close(); projectForm(p, after); });
      $("#pTask", m.el).addEventListener("click", () => { m.close(); taskForm({ project_id: p.project_id, department_id: p.department_id }, after); });
      $("#msAdd", m.el).addEventListener("click", () => milestoneForm(p.project_id, null, refresh));
      $$("[data-ms]", m.el).forEach((r) => r.addEventListener("click", () => milestoneForm(p.project_id, p.milestones.find((x) => x.milestone_id === r.dataset.ms), refresh)));
    }
  }

  function projectForm(p, after) {
    const editing = Boolean(p && p.project_id);
    const m = modal(`<h3>${editing ? "แก้ไขโครงการ" : "สร้างโครงการ"}</h3><div class="sub">สถานะโครงการ (On Track / At Risk / Delayed / On Hold) แสดงในภาพรวมผู้บริหาร</div>
      <form class="wo-form" id="pf">
        <div><label>รหัสโครงการ *</label><input class="wo-in" name="code" required pattern="[A-Za-z0-9-]{2,24}" value="${esc(p.code || "")}" placeholder="PILOT-10"></div>
        <div><label>สถานะ</label><select class="wo-in" name="status">${opt(Object.entries(PROJ_TH), p.status || "planning", { blank: null })}</select></div>
        <div class="full"><label>ชื่อโครงการ *</label><input class="wo-in" name="name" required minlength="2" maxlength="200" value="${esc(p.name || "")}"></div>
        <div><label>ฝ่ายที่รับผิดชอบ</label><select class="wo-in" name="department_id">${deptOpts(p.department_id || st.me.user.department_id)}</select></div>
        <div><label>ผู้จัดการโครงการ</label><select class="wo-in" name="manager_id">${peopleOpts(p.manager_id)}</select></div>
        <div><label>ผู้สนับสนุน (sponsor)</label><select class="wo-in" name="sponsor_id">${peopleOpts(p.sponsor_id)}</select></div>
        <div></div>
        <div><label>เริ่ม</label><input class="wo-in" type="date" name="start_date" value="${ds(p.start_date)}"></div>
        <div><label>สิ้นสุด</label><input class="wo-in" type="date" name="end_date" value="${ds(p.end_date)}"></div>
        <div class="full"><label>หมายเหตุสถานะ (เหตุที่เสี่ยง/ล่าช้า)</label><input class="wo-in" name="status_note" maxlength="1000" value="${esc(p.status_note || "")}"></div>
        <div class="full"><label>รายละเอียด</label><textarea class="wo-in" name="description" maxlength="4000">${esc(p.description || "")}</textarea></div>
        <div class="full"><button class="wo-btn" type="submit">บันทึก</button></div></form>`, { center: true });
    const form = $("#pf", m.el);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await submitForm(form, (f) => (editing ? WO.patch(`/workos/projects/${p.project_id}`, f) : WO.post("/workos/projects", f)), "บันทึกโครงการแล้ว");
      if (r) { m.close(); if (after) await after(); openProject(r.project_id, after); }
    });
  }

  function milestoneForm(projectId, ms, after) {
    const x = ms || {};
    const m = modal(`<h3>${ms ? "แก้ไขหลักไมล์" : "เพิ่มหลักไมล์"}</h3><div class="sub">Planned = แผนที่อนุมัติ · Forecast = คาดการณ์ล่าสุด · Actual = วันที่ทำได้จริง</div>
      <form class="wo-form" id="mf">
        <div class="full"><label>ชื่อหลักไมล์ *</label><input class="wo-in" name="name" required minlength="2" maxlength="200" value="${esc(x.name || "")}"></div>
        <div><label>วันตามแผน *</label><input class="wo-in" type="date" name="planned_date" required value="${ds(x.planned_date)}"></div>
        <div><label>คาดการณ์</label><input class="wo-in" type="date" name="forecast_date" value="${ds(x.forecast_date)}"></div>
        <div><label>วันที่สำเร็จจริง</label><input class="wo-in" type="date" name="actual_date" value="${ds(x.actual_date)}"></div>
        <div><label>สถานะ</label><select class="wo-in" name="status">${opt([["planned", "ตามแผน"], ["in_progress", "กำลังทำ"], ["done", "สำเร็จ"], ["cancelled", "ยกเลิก"]], x.status || "planned", { blank: null })}</select></div>
        <div class="full"><label>ผู้รับผิดชอบ</label><select class="wo-in" name="owner_id">${peopleOpts(x.owner_id)}</select></div>
        <div class="full"><button class="wo-btn" type="submit">บันทึก</button></div></form>`, { center: true });
    const form = $("#mf", m.el);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await submitForm(form, (f) => (ms ? WO.patch(`/workos/milestones/${ms.milestone_id}`, f) : WO.post(`/workos/projects/${projectId}/milestones`, f)), "บันทึกแล้ว");
      if (r) { m.close(); if (after) after(); }
    });
  }

  // ===========================================================================
  // ความเสี่ยง และ เรื่องรอตัดสินใจ
  // ===========================================================================
  async function riskForm(id, after) {
    let r = {};
    if (id) { const all = await WO.get("/workos/risks?all=1"); r = all.find((x) => x.record_id === id) || {}; }
    const projects = await WO.get("/workos/projects").catch(() => []);
    const m = modal(`<h3>${id ? "ความเสี่ยง / ประเด็น" : "บันทึกความเสี่ยงหรือประเด็นปัญหา"}</h3><div class="sub">ระดับวิกฤตแสดงในภาพรวมผู้บริหาร · ตั้งสถานะ "ยกระดับ" เมื่อต้องให้ผู้บริหารช่วย</div>
      <form class="wo-form" id="rf">
        <div><label>ประเภท</label><select class="wo-in" name="type">${opt([["risk", "ความเสี่ยง (อาจเกิด)"], ["issue", "ประเด็นปัญหา (เกิดแล้ว)"]], r.type || "risk", { blank: null })}</select></div>
        <div><label>ความรุนแรง</label><select class="wo-in" name="severity">${opt(Object.entries(SEV_TH), r.severity || "medium", { blank: null })}</select></div>
        <div class="full"><label>เรื่อง *</label><input class="wo-in" name="title" required minlength="2" maxlength="300" value="${esc(r.title || "")}"></div>
        <div><label>ฝ่าย</label><select class="wo-in" name="department_id">${deptOpts(r.department_id || st.me.user.department_id)}</select></div>
        <div><label>โครงการ</label><select class="wo-in" name="project_id">${opt(projects.map((p) => [p.project_id, `${p.code} ${p.name}`]), r.project_id)}</select></div>
        <div><label>เจ้าของความเสี่ยง</label><select class="wo-in" name="owner_id">${peopleOpts(r.owner_id)}</select></div>
        <div><label>วันทบทวน</label><input class="wo-in" type="date" name="due_date" value="${ds(r.due_date)}"></div>
        ${id ? `<div class="full"><label>สถานะ</label><select class="wo-in" name="status">${opt(Object.entries(RISK_ST_TH), r.status, { blank: null })}</select></div>` : ""}
        <div class="full"><label>ผลกระทบ</label><textarea class="wo-in" name="impact" maxlength="2000">${esc(r.impact || "")}</textarea></div>
        <div class="full"><label>แผนลดความเสี่ยง / แก้ไข</label><textarea class="wo-in" name="mitigation" maxlength="2000">${esc(r.mitigation || "")}</textarea></div>
        <div class="full"><button class="wo-btn" type="submit">บันทึก</button></div></form>`, { center: true });
    const form = $("#rf", m.el);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const ok = await submitForm(form, (f) => (id ? WO.patch(`/workos/risks/${id}`, f) : WO.post("/workos/risks", f)), "บันทึกแล้ว");
      if (ok) { m.close(); if (after) after(); }
    });
  }

  async function decisionForm(after, preset = {}) {
    const projects = await WO.get("/workos/projects").catch(() => []);
    const m = modal(`<h3>เสนอเรื่องให้ผู้บริหารตัดสินใจ</h3><div class="sub">แสดงใน Decision Queue ของกรรมการผู้จัดการ พร้อมผู้เสนอ ผลกระทบ และกำหนดเวลา</div>
      <form class="wo-form" id="df">
        <div class="full"><label>เรื่อง *</label><input class="wo-in" name="title" required minlength="2" maxlength="300"></div>
        <div><label>ฝ่าย</label><select class="wo-in" name="department_id">${deptOpts(preset.department_id || st.me.user.department_id)}</select></div>
        <div><label>โครงการ</label><select class="wo-in" name="project_id">${opt(projects.map((p) => [p.project_id, `${p.code} ${p.name}`]), null)}</select></div>
        <div><label>ต้องการคำตอบภายใน</label><input class="wo-in" type="date" name="due_date"></div><div></div>
        <div class="full"><label>ที่มา / ข้อเท็จจริง</label><textarea class="wo-in" name="context" maxlength="4000"></textarea></div>
        <div class="full"><label>ทางเลือก</label><textarea class="wo-in" name="options" maxlength="4000" placeholder="ทางเลือก ก / ข พร้อมค่าใช้จ่าย"></textarea></div>
        <div class="full"><label>ผลกระทบถ้าไม่ตัดสินใจ</label><textarea class="wo-in" name="impact" maxlength="2000"></textarea></div>
        <div class="full"><button class="wo-btn" type="submit">ส่งเรื่อง</button></div></form>`, { center: true });
    const form = $("#df", m.el);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (await submitForm(form, (f) => WO.post("/workos/decisions", f), "ส่งเรื่องแล้ว")) { m.close(); if (after) after(); }
    });
  }

  async function decideForm(id, after) {
    const all = await WO.get("/workos/decisions");
    const x = all.find((d) => d.decision_id === id) || {};
    const m = modal(`<h3>${esc(x.title || "ตัดสินใจ")}</h3><div class="sub">เสนอโดย ${esc(x.proposed_by_name || "")} · กำหนด ${fmtD(x.due_date)}</div>
      ${x.context ? `<h4>ที่มา</h4><p style="white-space:pre-wrap">${esc(x.context)}</p>` : ""}${x.options ? `<h4>ทางเลือก</h4><p style="white-space:pre-wrap">${esc(x.options)}</p>` : ""}${x.impact ? `<h4>ผลกระทบ</h4><p>${esc(x.impact)}</p>` : ""}
      <form class="wo-form" id="xf">
        <div class="full"><label>ผลการตัดสินใจ</label><select class="wo-in" name="status">${opt([["decided", "ตัดสินใจแล้ว"], ["deferred", "เลื่อนไปก่อน"], ["cancelled", "ไม่ดำเนินการ"]], "decided", { blank: null })}</select></div>
        <div class="full"><label>ข้อสั่งการ / เหตุผล *</label><textarea class="wo-in" name="decision_note" required minlength="2" maxlength="4000"></textarea></div>
        <div><label>ผู้รับผิดชอบดำเนินการ</label><select class="wo-in" name="action_owner_id">${peopleOpts(null)}</select></div>
        <div><label>กำหนดเสร็จ</label><input class="wo-in" type="date" name="action_due"></div>
        <div class="full wo-note">ถ้าเลือกผู้รับผิดชอบ ระบบจะสร้างงาน "ข้อสั่งการ" ให้อัตโนมัติ และท่านเป็นผู้ตรวจรับ</div>
        <div class="full"><button class="wo-btn" type="submit">บันทึกการตัดสินใจ</button></div></form>`, { center: true });
    const form = $("#xf", m.el);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await submitForm(form, (f) => WO.post(`/workos/decisions/${id}/decide`, f), "บันทึกการตัดสินใจแล้ว");
      if (r) { m.close(); if (after) after(); }
    });
  }

  // ===========================================================================
  // Projects & Tasks
  // ===========================================================================
  async function viewWork(tab) {
    const projectsTab = tab === "projects";
    view.innerHTML = head("Projects & Tasks", "สร้างโครงการ/งาน • มอบหมาย • ตรวจรับ • แนบหลักฐาน • ประวัติการแก้ไข",
      `<div class="wo-tabs"><a href="#work" class="${projectsTab ? "" : "on"}">งาน</a><a href="#work/projects" class="${projectsTab ? "on" : ""}">โครงการ</a></div>`) + '<div id="workBody"><div class="wo-empty">กำลังโหลด…</div></div>';
    const body = $("#workBody");
    if (projectsTab) {
      const ps = await WO.get("/workos/projects");
      const canCreate = st.me.can.manage_all || st.me.user.role === "director";
      body.innerHTML = `${canCreate ? '<div class="wo-filters"><button class="wo-btn" id="newProject">+ สร้างโครงการ</button></div>' : ""}<div class="wo-card">${projectTable(ps)}</div>`;
      bindProjectRows(() => viewWork("projects"));
      if (canCreate) $("#newProject").addEventListener("click", () => projectForm({}, () => viewWork("projects")));
      return;
    }
    const q = new URLSearchParams(location.hash.split("?")[1] || "");
    const f = { view: q.get("view") || "", department_id: q.get("department_id") || "", status: q.get("status") || "", overdue: q.get("overdue") || "", q: q.get("q") || "" };
    body.innerHTML = `<div class="wo-filters">
      <label>แสดง <select id="fView">${opt([["", "ทั้งหมดที่ฉันเห็น"], ["mine", "งานของฉัน"], ["review", "รอฉันตรวจรับ"]], f.view, { blank: null })}</select></label>
      <label>ฝ่าย <select id="fDep">${deptOpts(f.department_id, "ทุกฝ่าย")}</select></label>
      <label>สถานะ <select id="fSt">${opt(Object.entries(STATUS_TH).filter(([k]) => k !== "overdue"), f.status, { blank: "ทุกสถานะ" })}</select></label>
      <label><input type="checkbox" id="fOd" ${f.overdue ? "checked" : ""}> เฉพาะเกินกำหนด</label>
      <input id="fQ" placeholder="ค้นหา รหัส/ชื่องาน" value="${esc(f.q)}">
      <button class="wo-btn" id="newTask">+ สร้างงาน</button>
      <button class="wo-btn ghost" id="exp">ส่งออก CSV</button></div><div class="wo-card" id="taskList"><div class="wo-empty">กำลังโหลด…</div></div>`;
    const load = async () => {
      const p = new URLSearchParams();
      const v = { view: $("#fView").value, department_id: $("#fDep").value, status: $("#fSt").value, q: $("#fQ").value.trim() };
      Object.entries(v).forEach(([k, val]) => { if (val) p.set(k, val); });
      if ($("#fOd").checked) p.set("overdue", "1");
      history.replaceState(null, "", `#work?${p}`);
      const list = await WO.get(`/workos/tasks?${p}`);
      $("#taskList").innerHTML = `<h2>งาน <small>${list.length} รายการ${list.length >= 500 ? " (แสดง 500 รายการแรก)" : ""}</small></h2>${taskTable(list, { cols: ["task", "dept", "project", "owner", "reviewer", "due", "status"] })}`;
      bindTaskRows(load);
    };
    ["fView", "fDep", "fSt", "fOd"].forEach((i) => $(`#${i}`).addEventListener("change", load));
    let tq; $("#fQ").addEventListener("input", () => { clearTimeout(tq); tq = setTimeout(load, 350); });
    $("#newTask").addEventListener("click", () => taskForm({ department_id: st.me.user.department_id }, load));
    $("#exp").addEventListener("click", () => WO.download("/workos/tasks.csv", `workos-tasks-${today()}.csv`).catch((e) => toast(errText(e), true)));
    load();
  }

  // ===========================================================================
  // KPI & OKR
  // ===========================================================================
  async function viewKpi() {
    const d = await WO.get(`/workos/kpis?period=${st.period}`);
    const canDefine = st.me.can.manage_all || st.me.user.role === "director";
    view.innerHTML = head("KPI & OKR", "นิยาม KPI (สูตร หน่วย ทิศทาง แหล่งข้อมูล) • ผลรายรอบ • หลักฐาน • การอนุมัติ",
      `<div class="wo-tabs"><a href="#kpi" class="on">KPI</a><a href="#kpi/okr">OKR</a></div><div class="wo-filters">${periodSelect()}${canDefine ? '<button class="wo-btn" id="newKpi">+ กำหนด KPI</button>' : ""}</div>`) + `
      <div class="wo-note" style="margin-bottom:14px">Achievement: มากยิ่งดี = จริง ÷ เป้า × 100 · น้อยยิ่งดี = เป้า ÷ จริง × 100 (จริง = 0 ถือว่า 100%) · แสดงไม่เกิน 100% แต่เก็บค่าจริงไว้ ·
        ผลที่ส่งแล้วต้องได้รับอนุมัติก่อนนับในภาพรวม (KPI ฝ่าย: PMO/CEO อนุมัติ · KPI รายบุคคล: ผอ.ฝ่าย) · ห้ามอนุมัติผลที่ตนเองส่ง</div>
      <div class="wo-card"><div class="wo-scroll"><table class="wo-table"><thead><tr><th>KPI</th><th>ระดับ / ฝ่าย</th><th>เจ้าของ</th><th class="num">เป้า</th><th class="num">จริง</th><th class="num">Achievement</th><th>สถานะ</th><th></th></tr></thead><tbody>
      ${d.kpis.map((k) => `<tr><td><b>${esc(k.code)}</b> ${esc(k.name)}<div style="font-size:11.5px;color:var(--wo-ink-3)" title="${esc(k.formula)}">${esc(k.unit)} · ${k.direction === "lower" ? "น้อยยิ่งดี" : "มากยิ่งดี"} · ${k.frequency === "quarterly" ? "รายไตรมาส" : "รายเดือน"} · v${k.version}${k.source ? ` · ${esc(k.source)}` : ""}</div></td>
        <td>${esc({ company: "องค์กร", department: "ฝ่าย", individual: "รายบุคคล" }[k.level])}<div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(k.department_name || "")}</div></td>
        <td>${esc(k.owner_name || "—")}</td><td class="num">${num(k.target, 2)}</td><td class="num">${num(k.actual, 2)}${k.auto_metric ? '<div style="font-size:10.5px;color:var(--wo-ink-3)" title="ระบบคำนวณจากข้อมูลจริง แก้เองไม่ได้">⟳ ระบบคำนวณ</div>' : ""}</td>
        <td class="num">${k.achievement == null ? "—" : `${num(Math.min(100, k.achievement), 1)}%${Number(k.achievement) > 100 ? `<div style="font-size:11px;color:var(--wo-ink-3)">จริง ${num(k.achievement, 1)}%</div>` : ""}`}</td>
        <td>${k.result_status ? chip(k.result_status, KPI_ST_TH[k.result_status]) : chip("", "ยังไม่ส่ง")}${k.evidence_count ? `<div style="font-size:11px;color:var(--wo-ink-3)">หลักฐาน ${k.evidence_count}</div>` : ""}${k.review_note ? `<div style="font-size:11px;color:var(--wo-ink-3)">${esc(k.review_note)}</div>` : ""}</td>
        <td><div class="wo-actions">${k.can.submit ? `<button class="wo-btn sm ghost" data-kres="${k.kpi_id}">กรอกผล</button>` : ""}
          ${k.can.approve && k.result_status === "submitted" ? `<button class="wo-btn sm" data-kapp="${k.kpi_id}">พิจารณา</button>` : ""}
          ${k.can.define ? `<button class="wo-btn sm ghost" data-kdef="${k.kpi_id}">นิยาม</button>` : ""}</div></td></tr>`).join("") || '<tr><td colspan="8" class="wo-empty">ยังไม่มี KPI — ค่าเป้าหมายต้องได้รับอนุมัติจาก CEO/PMO ก่อนเริ่มรอบวัดผล (Spec §6)</td></tr>'}
      </tbody></table></div></div>`;
    bindPeriod(viewKpi);
    const byId = (id) => d.kpis.find((k) => k.kpi_id === id);
    if (canDefine) $("#newKpi").addEventListener("click", () => kpiForm({}, viewKpi));
    $$("[data-kdef]").forEach((b) => b.addEventListener("click", () => kpiForm(byId(b.dataset.kdef), viewKpi)));
    $$("[data-kres]").forEach((b) => b.addEventListener("click", () => kpiResultForm(byId(b.dataset.kres), viewKpi)));
    $$("[data-kapp]").forEach((b) => b.addEventListener("click", () => kpiReviewForm(byId(b.dataset.kapp), viewKpi)));
  }

  async function kpiForm(k, after) {
    const editing = Boolean(k.kpi_id);
    const cat = await WO.get("/workos/metrics/catalog").catch(() => ({ metrics: [] }));
    const GROUP = { platform: "ข้อมูลแพลตฟอร์ม AgroLink", workos: "ข้อมูลงานใน WorkOS", finance: "ข้อมูลการเงินใน WorkOS" };
    const m = modal(`<h3>${editing ? "นิยาม KPI" : "กำหนด KPI ใหม่"}</h3><div class="sub">ทุก KPI ต้องมี สูตร หน่วย ทิศทาง แหล่งข้อมูล ความถี่ และผู้อนุมัติ (Spec §7) · แก้สูตร/หน่วย/ทิศทาง = version ใหม่</div>
      <form class="wo-form" id="kf">
        <div><label>รหัส *</label><input class="wo-in" name="code" required pattern="[A-Za-z0-9-]{2,24}" value="${esc(k.code || "")}" ${editing ? "readonly" : ""}></div>
        <div><label>ระดับ</label><select class="wo-in" name="level">${opt([["department", "ฝ่าย"], ["individual", "รายบุคคล"], ...(st.me.can.manage_all ? [["company", "องค์กร"]] : [])], k.level || "department", { blank: null })}</select></div>
        <div class="full"><label>ชื่อ KPI *</label><input class="wo-in" name="name" required minlength="2" maxlength="200" value="${esc(k.name || "")}"></div>
        <div class="full"><label>ผลจริงมาจาก</label><select class="wo-in" name="auto_metric" id="kfAuto"><option value="">กรอกเอง (พร้อมหลักฐาน)</option>
          ${Object.entries(GROUP).map(([g, gl]) => `<optgroup label="ระบบคำนวณ — ${esc(gl)}">${cat.metrics.filter((x) => x.group === g).map((x) => `<option value="${esc(x.key)}"${x.key === k.auto_metric ? " selected" : ""}>${esc(x.label)} (${esc(x.unit)})</option>`).join("")}</optgroup>`).join("")}</select>
          <div class="s" id="kfAutoDef" style="font-size:12px;color:var(--wo-ink-3);margin-top:4px"></div></div>
        <div><label>ฝ่าย</label><select class="wo-in" name="department_id">${deptOpts(k.department_id || st.me.user.department_id, "— ระดับองค์กร —")}</select></div>
        <div><label>เจ้าของ KPI</label><select class="wo-in" name="owner_id">${peopleOpts(k.owner_id)}</select></div>
        <div><label>หน่วย *</label><input class="wo-in" name="unit" required maxlength="40" value="${esc(k.unit || "")}" placeholder="แห่ง, คน, %, บาท"></div>
        <div><label>ทิศทาง</label><select class="wo-in" name="direction">${opt([["higher", "มากยิ่งดี"], ["lower", "น้อยยิ่งดี"]], k.direction || "higher", { blank: null })}</select></div>
        <div><label>ความถี่</label><select class="wo-in" name="frequency">${opt([["monthly", "รายเดือน"], ["quarterly", "รายไตรมาส"]], k.frequency || "monthly", { blank: null })}</select></div>
        <div><label>น้ำหนัก</label><input class="wo-in" type="number" name="weight" min="0.1" max="100" step="0.1" value="${esc(k.weight || 1)}"></div>
        <div class="full"><label>สูตร / วิธีวัด *</label><textarea class="wo-in" name="formula" required minlength="2" maxlength="1000">${esc(k.formula || "")}</textarea></div>
        <div><label>แหล่งข้อมูล / หลักฐาน</label><input class="wo-in" name="source" maxlength="300" value="${esc(k.source || "")}"></div>
        <div><label>ผู้อนุมัติ (ถ้าไม่ระบุใช้ตามบทบาท)</label><select class="wo-in" name="approver_id">${peopleOpts(k.approver_id)}</select></div>
        <div class="full"><label><input type="checkbox" name="evidence_required" ${k.evidence_required === false ? "" : "checked"}> ต้องแนบหลักฐานก่อนส่งผล</label></div>
        <div class="full"><label>คำอธิบาย</label><textarea class="wo-in" name="description" maxlength="2000">${esc(k.description || "")}</textarea></div>
        <div class="full"><button class="wo-btn" type="submit">บันทึก</button></div></form>`, { center: true });
    const form = $("#kf", m.el);
    const autoSel = $("#kfAuto", m.el);
    const showDef = (fill) => {
      const x = cat.metrics.find((mm) => mm.key === autoSel.value);
      $("#kfAutoDef", m.el).textContent = x ? `นิยาม: ${x.definition}${x.group === "platform" ? " · นิยามตั้งต้น ต้องให้ผู้บริหารยืนยัน" : ""} · ผลจริงเติมให้อัตโนมัติ เจ้าของ KPI ใส่เป้าและส่งให้อนุมัติ` : "";
      if (x && fill) {
        const set = (n, v) => { const el = $(`[name="${n}"]`, form); if (el && !el.value) el.value = v; };
        set("unit", x.unit); set("formula", x.definition); set("source", "คำนวณอัตโนมัติจากระบบ");
        $('[name="direction"]', form).value = x.direction;
        $('[name="evidence_required"]', form).checked = false; // ผลจริงมาจากระบบ ไม่ต้องแนบหลักฐานเอง
        if (!$('[name="name"]', form).value) $('[name="name"]', form).value = x.label;
      }
    };
    autoSel.addEventListener("change", () => showDef(true)); showDef(false);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await submitForm(form, (f) => { if (editing) delete f.code; return editing ? WO.patch(`/workos/kpis/${k.kpi_id}`, f) : WO.post("/workos/kpis", f); }, "บันทึก KPI แล้ว");
      if (r) { m.close(); if (after) after(); }
    });
  }

  function kpiResultForm(k, after) {
    const m = modal(`<h3>${esc(k.code)} ${esc(k.name)}</h3><div class="sub">รอบ ${esc(st.period)} · ${esc(k.unit)} · ${k.direction === "lower" ? "น้อยยิ่งดี" : "มากยิ่งดี"}</div>
      <div class="wo-note" style="margin-bottom:10px">สูตร: ${esc(k.formula)}${k.source ? `<br>แหล่งข้อมูล: ${esc(k.source)}` : ""}</div>
      <form class="wo-form" id="rf2">
        <div><label>เป้าหมาย</label><input class="wo-in" type="number" step="any" name="target" value="${k.target == null ? "" : esc(k.target)}"></div>
        <div><label>ผลจริง${k.auto_metric ? " (ระบบคำนวณ — แก้ไม่ได้)" : ""}</label><input class="wo-in" type="number" step="any" name="actual" value="${k.actual == null ? "" : esc(k.actual)}" ${k.auto_metric ? "readonly" : ""}>
          ${k.auto_metric && k.computed_at ? `<div class="s" style="font-size:11px;color:var(--wo-ink-3)">คำนวณล่าสุด ${fmtDT(k.computed_at)} · ระบบคำนวณใหม่อีกครั้งตอนส่ง</div>` : ""}</div>
        <div class="full"><label>หมายเหตุ</label><textarea class="wo-in" name="note" maxlength="2000">${esc(k.note || "")}</textarea></div>
        <div class="full"><label>ลิงก์หลักฐาน${k.evidence_required ? " (ต้องมีอย่างน้อย 1 รายการก่อนส่ง)" : ""}</label><input class="wo-in" name="url" placeholder="https://drive.google.com/..."></div>
        <div class="full wo-actions"><button class="wo-btn ghost" type="submit" data-submit="0">บันทึกร่าง</button><button class="wo-btn" type="submit" data-submit="1">ส่งให้อนุมัติ</button></div></form>`, { center: true });
    const form = $("#rf2", m.el);
    let submit = false;
    $$("[data-submit]", form).forEach((b) => b.addEventListener("click", () => { submit = b.dataset.submit === "1"; }));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await submitForm(form, (f) => WO.put(`/workos/kpis/${k.kpi_id}/results/${st.period}`, { ...f, submit }), submit ? "ส่งผลให้อนุมัติแล้ว" : "บันทึกร่างแล้ว");
      if (r) { m.close(); if (after) after(); }
    });
  }

  function kpiReviewForm(k, after) {
    const m = modal(`<h3>พิจารณาผล ${esc(k.code)}</h3><div class="sub">${esc(k.name)} · รอบ ${esc(st.period)}</div>
      <dl class="wo-kv"><dt>เป้าหมาย</dt><dd>${num(k.target, 2)} ${esc(k.unit)}</dd><dt>ผลจริง</dt><dd>${num(k.actual, 2)} ${esc(k.unit)}</dd>
        <dt>Achievement</dt><dd>${k.achievement == null ? "—" : `${num(k.achievement, 1)}%`}</dd><dt>สูตร</dt><dd>${esc(k.formula)}</dd><dt>หลักฐาน</dt><dd>${num(k.evidence_count)} รายการ</dd>
        ${k.note ? `<dt>หมายเหตุ</dt><dd>${esc(k.note)}</dd>` : ""}</dl>
      <form class="wo-form" id="kr" style="margin-top:12px"><div class="full"><label>ความเห็น (จำเป็นเมื่อตีกลับ)</label><textarea class="wo-in" name="note" maxlength="2000"></textarea></div>
        <div class="full wo-actions"><button class="wo-btn" type="submit" data-d="approve">อนุมัติ</button><button class="wo-btn danger" type="submit" data-d="reject">ตีกลับ</button></div></form>`, { center: true });
    const form = $("#kr", m.el);
    let decision = "approve";
    $$("[data-d]", form).forEach((b) => b.addEventListener("click", () => { decision = b.dataset.d; }));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await submitForm(form, (f) => WO.post(`/workos/kpis/${k.kpi_id}/results/${st.period}/review`, { ...f, decision }), "บันทึกแล้ว");
      if (r) { m.close(); if (after) after(); }
    });
  }

  // ===========================================================================
  // Administration
  // ===========================================================================
  async function viewAdmin(tab) {
    const t = tab || "users";
    const tabs = `<div class="wo-tabs"><a href="#admin/users" class="${t === "users" ? "on" : ""}">บุคลากรและสิทธิ์</a><a href="#admin/depts" class="${t === "depts" ? "on" : ""}">โครงสร้างองค์กร</a><a href="#admin/audit" class="${t === "audit" ? "on" : ""}">Audit Log</a>${st.me.user.is_admin ? `<a href="#admin/notify" class="${t === "notify" ? "on" : ""}">การแจ้งเตือน</a><a href="#admin/metrics" class="${t === "metrics" ? "on" : ""}">นิยามตัวชี้วัด</a>` : ""}</div>`;
    view.innerHTML = head("Administration", "ผู้ใช้ บทบาท สิทธิ์ โครงสร้างองค์กร และประวัติการแก้ไข", tabs) + '<div id="admBody"><div class="wo-empty">กำลังโหลด…</div></div>';
    const body = $("#admBody");
    if (t === "notify" && st.me.user.is_admin) { await adminNotifications(body); return; }
    if (t === "metrics" && st.me.user.is_admin) { await adminMetrics(body); return; }
    if (t === "audit") {
      const rows = await WO.get("/workos/audit?limit=300");
      body.innerHTML = `<div class="wo-card"><h2>Audit Log <small>300 รายการล่าสุด · แก้ไขย้อนหลังไม่ได้</small></h2><div class="wo-scroll"><table class="wo-table"><thead><tr><th>เวลา</th><th>ผู้ทำ</th><th>การกระทำ</th><th>รายการ</th><th>รายละเอียด</th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td style="white-space:nowrap">${fmtDT(r.at)}</td><td>${esc(r.actor_name || "—")}</td><td>${esc(r.action)}</td><td>${esc(r.entity_type)}</td><td style="font-size:12px;color:var(--wo-ink-2);max-width:420px;word-break:break-word">${esc(JSON.stringify(r.after_value || r.before_value || {}).slice(0, 220))}</td></tr>`).join("")}
        </tbody></table></div></div>`;
      return;
    }
    if (!st.me.user.is_admin) { body.innerHTML = '<div class="wo-card wo-empty">เฉพาะผู้ดูแลระบบ</div>'; return; }
    if (t === "depts") {
      body.innerHTML = `<div class="wo-card"><h2>โครงสร้างองค์กร <small>ผู้อำนวยการฝ่ายเป็นผู้ตรวจรับงานเริ่มต้นของฝ่าย</small></h2><div class="wo-scroll"><table class="wo-table"><thead><tr><th>รหัส</th><th>ฝ่าย</th><th>ผู้อำนวยการ / หัวหน้า</th></tr></thead><tbody>
        ${st.me.departments.map((dd) => `<tr><td>${esc(dd.code)}</td><td>${esc(dd.name)}<div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(dd.name_en || "")}</div></td>
          <td><select class="wo-in" data-dir="${dd.department_id}">${peopleOpts(dd.director_user_id)}</select></td></tr>`).join("")}</tbody></table></div></div>`;
      $$("[data-dir]").forEach((s) => s.addEventListener("change", async () => {
        try { await WO.patch(`/workos/admin/departments/${s.dataset.dir}`, { director_user_id: s.value || null }); toast("บันทึกแล้ว"); st.me = await WO.get("/workos/me"); } catch (e) { toast(errText(e), true); }
      }));
      return;
    }
    const users = await WO.get("/workos/admin/users");
    body.innerHTML = `<div class="wo-filters"><button class="wo-btn" id="newUser">+ เพิ่มบุคลากร</button></div>
      <div class="wo-note" style="margin-bottom:12px">เพิ่มชื่อด้วยอีเมล @agrolinkthai.com ก่อน แล้วพนักงานเข้าสู่ระบบด้วย Google ได้ทันที · ปิดใช้งาน = เข้าระบบไม่ได้ทันที (ไม่ลบประวัติงาน)</div>
      <div class="wo-card"><div class="wo-scroll"><table class="wo-table"><thead><tr><th>ชื่อ</th><th>อีเมล</th><th>ฝ่าย</th><th>บทบาท</th><th>สถานะ</th><th>เข้าล่าสุด</th></tr></thead><tbody>
      ${users.map((x) => `<tr class="click" data-user="${x.user_id}"><td><b>${esc(x.display_name)}</b><div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(x.position || "")}${x.employee_id ? ` · ${esc(x.employee_id)}` : ""}</div></td>
        <td>${esc(x.email)}</td><td>${esc(x.department_name || "—")}</td><td>${esc(ROLE_TH[x.role])}${x.is_admin ? ` ${chip("approved", "ผู้ดูแลระบบ")}` : ""}</td>
        <td>${x.active ? chip("completed", "ใช้งาน") : chip("cancelled", "ปิดใช้งาน")}${x.google_linked ? "" : '<div style="font-size:11px;color:var(--wo-ink-3)">ยังไม่เคยเข้าระบบ</div>'}</td><td>${fmtDT(x.last_login_at)}</td></tr>`).join("")}
      </tbody></table></div></div>`;
    $("#newUser").addEventListener("click", () => userForm({}, () => viewAdmin("users")));
    $$("[data-user]").forEach((r) => r.addEventListener("click", () => userForm(users.find((x) => x.user_id === r.dataset.user), () => viewAdmin("users"))));
  }

  function userForm(u, after) {
    const editing = Boolean(u.user_id);
    const m = modal(`<h3>${editing ? "แก้ไขบุคลากร" : "เพิ่มบุคลากร"}</h3><div class="sub">บทบาทกำหนดสิ่งที่เห็นและทำได้ (Spec §10) — ยืนยันตำแหน่งจริงก่อนเปิดใช้</div>
      <form class="wo-form" id="uf">
        <div class="full"><label>อีเมลบริษัท *</label><input class="wo-in" type="email" name="email" required value="${esc(u.email || "")}" placeholder="name@agrolinkthai.com"></div>
        <div class="full"><label>ชื่อ-นามสกุล *</label><input class="wo-in" name="display_name" required minlength="2" maxlength="160" value="${esc(u.display_name || "")}"></div>
        <div><label>ตำแหน่ง</label><input class="wo-in" name="position" maxlength="200" value="${esc(u.position || "")}"></div>
        <div><label>รหัสพนักงาน</label><input class="wo-in" name="employee_id" maxlength="40" value="${esc(u.employee_id || "")}"></div>
        <div><label>ฝ่าย</label><select class="wo-in" name="department_id">${deptOpts(u.department_id)}</select></div>
        <div><label>บทบาท</label><select class="wo-in" name="role">${opt(Object.entries(ROLE_TH), u.role || "employee", { blank: null })}</select></div>
        <div><label><input type="checkbox" name="is_admin" ${u.is_admin ? "checked" : ""}> ผู้ดูแลระบบ WorkOS</label></div>
        ${editing ? `<div><label><input type="checkbox" name="active" ${u.active ? "checked" : ""}> ใช้งานอยู่</label></div>` : ""}
        <div class="full"><button class="wo-btn" type="submit">บันทึก</button></div></form>`, { center: true });
    const form = $("#uf", m.el);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await submitForm(form, (f) => (editing ? WO.patch(`/workos/admin/users/${u.user_id}`, f) : WO.post("/workos/admin/users", f)), "บันทึกแล้ว");
      if (r) { m.close(); st.me = await WO.get("/workos/me"); if (after) after(); }
    });
  }

  // ===========================================================================
  // Phase 2 — ค่าคงที่และตัวช่วย
  // ===========================================================================
  const COST_TH = {
    personnel: "บุคลากร", operations: "ดำเนินงาน", technology: "เทคโนโลยี/ระบบ", marketing: "การตลาด", travel: "เดินทาง",
    training: "ฝึกอบรม", equipment: "อุปกรณ์", professional_fees: "ค่าบริการวิชาชีพ", field_operations: "งานภาคสนาม", other: "อื่น ๆ",
  };
  const REV_TH = {
    transaction_fee: "Transaction Fee", membership: "Membership", saas: "SaaS", advertising: "Advertising", data_ai: "Data & AI Analytics",
    carbon_credit: "Carbon Credit", value_added: "Value-Added Services", international: "International Services",
  };
  // ลำดับสีหมวดหมู่ 8 สี (ตรวจ CVD ระหว่างสีที่ติดกันผ่านแล้ว) — ใช้ตามแหล่งรายได้คงที่ ไม่เปลี่ยนตามอันดับ
  const REV_COLOR = { transaction_fee: "#257de0", membership: "#f47230", saas: "#00b894", advertising: "#f2a600", data_ai: "#ee7fac", carbon_credit: "#008a17", value_added: "#6a4ce2", international: "#ec4647" };
  const EXP_TH = { draft: "ร่าง", submitted: "รออนุมัติ", approved: "อนุมัติแล้ว รอจ่าย", rejected: "ไม่อนุมัติ", paid: "จ่ายแล้ว", cancelled: "ยกเลิก", pending_import: "รอรับรองไฟล์" };
  const EXP_CHIP = { draft: "draft", submitted: "submitted", approved: "in_progress", rejected: "rejected", paid: "completed", cancelled: "cancelled", pending_import: "submitted" };
  const BUD_TH = { draft: "ร่าง", submitted: "รอ CEO อนุมัติ", approved: "อนุมัติแล้ว", rejected: "ไม่อนุมัติ", closed: "ปิด" };
  const CERT_TH = { recorded: "รอรับรอง", certified: "รับรองแล้ว", verified: "ตรวจแล้ว", rejected: "ไม่รับรอง", pending: "รอรับรอง" };
  const STAGE_TH = { lead: "Lead", meeting: "Meeting", proposal: "Proposal", agreement: "Agreement", activation: "Activation", revenue: "Revenue", lost: "Lost" };
  const STAGE_DESC = { lead: "รายชื่อเป้าหมาย", meeting: "นัดประชุมแล้ว", proposal: "ส่งข้อเสนอ", agreement: "ลงนาม MOU/สัญญา", activation: "เริ่มใช้งานจริง", revenue: "เกิดรายได้", lost: "ไม่สำเร็จ" };
  const PARTNER_TH = { cooperative: "สหกรณ์", farmer_group: "กลุ่มเกษตรกร", buyer: "ผู้รับซื้อ", financial: "สถาบันการเงิน", technology: "พันธมิตรเทคโนโลยี", government: "หน่วยงานรัฐ", insurer: "ประกันภัย", logistics: "ขนส่ง", other: "อื่น ๆ" };
  Object.assign(ERR, {
    finance_only: "เฉพาะฝ่ายการเงิน", budget_locked: "งบที่ส่ง/อนุมัติแล้วแก้ไม่ได้ (ใช้ \"ขอปรับงบ\")", budget_line_exists: "มีบรรทัดงบนี้อยู่แล้ว",
    over_approval_limit: "ยอดเกินวงเงินอนุมัติของท่าน", over_budget_ceo_only: "เกินงบหรือไม่มีงบ — ต้องให้กรรมการผู้จัดการอนุมัติ",
    cannot_approve_own_request: "อนุมัติคำขอของตนเองไม่ได้", cannot_pay_own_request: "บันทึกจ่ายคำขอของตนเองไม่ได้", not_approved: "ยังไม่ได้อนุมัติ",
    cannot_certify_own_entry: "รับรองรายการที่ตนเองบันทึกไม่ได้", already_reviewed: "รายการนี้พิจารณาแล้ว", duplicate_transaction_ref: "เลขอ้างอิงนี้ถูกใช้แล้ว",
    already_recorded: "มีรายการนี้แล้ว", already_recorded_use_adjustment: "เดือนนี้บันทึกแล้ว — ใช้ \"รายการปรับปรุง\"", account_number_not_allowed: "ใส่ชื่อบัญชีเท่านั้น ไม่ต้องใส่เลขบัญชี",
    csv_invalid: "ไฟล์มีข้อมูลไม่ถูกต้อง", csv_missing_columns: "ไฟล์ขาดคอลัมน์", csv_row_count: "จำนวนแถวต้องอยู่ระหว่าง 1–2,000",
    expense_locked: "คำขอที่ส่งแล้วแก้ไม่ได้", already_paid: "จ่ายแล้ว ยกเลิกไม่ได้", agreement_date_required: "ต้องระบุวันที่ลงนาม",
    activation_date_required: "ต้องระบุวันที่เริ่มใช้งานจริง", lost_reason_required: "ต้องระบุเหตุผลที่ไม่สำเร็จ", same_stage: "อยู่ขั้นนี้แล้ว",
    ceo_or_admin_only: "เฉพาะกรรมการผู้จัดการหรือผู้ดูแลระบบ", admin_required: "เฉพาะผู้ดูแลระบบ", duplicate: "มีรายการนี้อยู่แล้ว",
  });
  const baht = (v) => (v == null ? "—" : `฿${num(v, 0)}`);
  const bahtFull = (v) => (v == null ? "—" : Number(v).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const yearOpts = (y) => { const now = Number(today().slice(0, 4)); return [now + 1, now, now - 1, now - 2].map((x) => `<option value="${x}"${x === y ? " selected" : ""}>${x + 543} (${x})</option>`).join(""); };
  function evidenceBlock(list, canAdd) {
    return `<h4>หลักฐาน / เอกสาร (${list.length})</h4>
      ${list.length ? `<ul class="wo-list">${list.map((e) => `<li><div><div class="t">${e.kind === "link" ? `<a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer">${esc(e.description || e.url)}</a>` : `<a href="#" data-file="${e.evidence_id}">${esc(e.file_name)}</a>`}</div>
        <div class="s">${esc(e.uploaded_by_name)} · ${fmtDT(e.created_at)}${e.kind === "file" && e.description ? ` · ${esc(e.description)}` : ""}</div></div></li>`).join("")}</ul>` : '<div class="wo-empty">ยังไม่มี</div>'}
      ${canAdd ? `<form id="evForm" class="wo-form" style="margin-top:8px">
        <div class="full"><label>ลิงก์ (เช่น Google Drive)</label><input class="wo-in" name="url" placeholder="https://drive.google.com/..."></div>
        <div><label>หรือแนบไฟล์ (PDF/JPG/PNG ≤ 5 MB)</label><input class="wo-in" type="file" id="evFile" accept=".pdf,image/jpeg,image/png,image/webp"></div>
        <div><label>คำอธิบาย</label><input class="wo-in" name="description" maxlength="1000" placeholder="ใบเสร็จ / ใบกำกับภาษี / MOU"></div>
        <div class="full"><button class="wo-btn ghost" type="submit">แนบ</button></div></form>` : ""}`;
  }
  function bindEvidence(m, postPath, refresh) {
    $$("[data-file]", m.el).forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); WO.download(`/workos/evidence/${a.dataset.file}/file`).catch((x) => toast(errText(x), true)); }));
    const ev = $("#evForm", m.el);
    if (!ev) return;
    ev.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = formData(ev); const file = $("#evFile", m.el).files[0];
      const body = { description: f.description };
      if (file) {
        if (file.size > 5 * 1024 * 1024) { toast(ERR.file_too_large, true); return; }
        Object.assign(body, { file_base64: await fileToBase64(file), filename: file.name, content_type: file.type });
      } else if (f.url) body.url = f.url;
      else { toast("กรุณาใส่ลิงก์หรือเลือกไฟล์", true); return; }
      if (await submitForm(ev, () => WO.post(postPath, body), "แนบแล้ว")) refresh();
    });
  }
  const historyList = (h) => `<h4>ประวัติ</h4><ul class="wo-timeline">${h.map((x) => `<li><b>${esc(x.actor_name || "—")}</b> ${esc(x.action)}${x.after_value && x.after_value.note ? `<div>${esc(x.after_value.note)}</div>` : ""}<div class="s">${fmtDT(x.at)}</div></li>`).join("") || '<li class="s">ยังไม่มี</li>'}</ul>`;
  /** แท่งเทียบงบ: เติมสีตาม % ที่ใช้ (เกิน 100% แสดงไอคอน+ข้อความ ไม่ใช้สีอย่างเดียว) */
  function useBar(label, sub, used, budget) {
    const p = budget > 0 ? (used / budget) * 100 : null;
    const over = p != null && p > 100;
    return `<div class="bar-row" title="${esc(`${label}: ใช้ ${bahtFull(used)} จากงบ ${bahtFull(budget)}`)}"><div class="lbl">${esc(label)}<small>${esc(sub)}</small></div>
      <div class="bar-track">${p == null ? "" : `<div class="bar-fill${over ? " over" : ""}" style="width:${Math.min(100, p)}%"></div>`}</div>
      <div class="bar-val${p == null ? " na" : ""}">${p == null ? "ไม่มีงบ" : `${over ? "▲ " : ""}${num(p, 0)}%`}</div></div>`;
  }

  // ===========================================================================
  // แจ้งเตือน (กระดิ่ง)
  // ===========================================================================
  async function refreshBell() {
    try {
      const d = await WO.get("/workos/notifications?limit=1");
      const el = $("#bellCount");
      el.textContent = d.unread ? (d.unread > 99 ? "99+" : String(d.unread)) : "";
      el.hidden = !d.unread;
      $("#bellBtn").setAttribute("aria-label", `แจ้งเตือน${d.unread ? ` ${d.unread} รายการที่ยังไม่อ่าน` : ""}`);
    } catch (e) { /* เงียบไว้ */ }
  }
  async function openBell() {
    const d = await WO.get("/workos/notifications?limit=50");
    const m = modal(`<h3>แจ้งเตือน</h3><div class="sub">${d.unread} รายการที่ยังไม่อ่าน · แจ้งตามเวลาทุกชั่วโมง (ใกล้/เกินกำหนด, รอตรวจรับ, milestone ล่าช้า, รอบส่ง KPI)</div>
      <div class="wo-actions" style="margin-bottom:10px">${d.unread ? '<button class="wo-btn sm ghost" id="nAll">อ่านทั้งหมด</button>' : ""}
        <label style="font-size:12.5px;display:flex;gap:6px;align-items:center"><input type="checkbox" id="nMail" ${d.email.enabled ? "checked" : ""}> รับสรุปทางอีเมล${d.email.configured ? "" : " (ระบบยังไม่ได้ตั้งค่าอีเมล)"}</label></div>
      <ul class="wo-list wo-notes">${d.items.map((n) => `<li class="click${n.read_at ? "" : " unread"}" data-n="${n.notification_id}" data-link="${esc(n.link || "")}">
        <div><div class="t">${n.severity === "critical" ? "‼ " : n.severity === "warning" ? "! " : ""}${esc(n.title)}</div>${n.body ? `<div class="s">${esc(n.body)}</div>` : ""}<div class="s">${fmtDT(n.created_at)}</div></div>
        ${n.read_at ? "" : '<span class="dot" aria-label="ยังไม่อ่าน"></span>'}</li>`).join("") || '<li class="wo-empty">ยังไม่มีแจ้งเตือน</li>'}</ul>`);
    const all = $("#nAll", m.el);
    if (all) all.addEventListener("click", async () => { await WO.post("/workos/notifications/read", { all: true }); m.close(); refreshBell(); });
    $("#nMail", m.el).addEventListener("change", async (e) => {
      try { await WO.patch("/workos/me/preferences", { email_notifications: e.target.checked }); toast(e.target.checked ? "เปิดรับอีเมลแล้ว" : "ปิดรับอีเมลแล้ว"); } catch (x) { toast(errText(x), true); }
    });
    $$("[data-n]", m.el).forEach((li) => li.addEventListener("click", async () => {
      await WO.post("/workos/notifications/read", { ids: [Number(li.dataset.n)] }).catch(() => {});
      m.close(); refreshBell();
      if (li.dataset.link) { if (location.hash === li.dataset.link) route(); else location.hash = li.dataset.link; }
    }));
  }

  // ===========================================================================
  // Finance & Budget
  // ===========================================================================
  async function viewFinance(tab) {
    const c = st.me.can;
    const all = c.finance_all;
    const tabs = [
      c.finance_view && ["overview", "ภาพรวม"], ["expenses", "คำขอเบิกจ่าย"], c.finance_view && ["budgets", "งบประมาณ"],
      all && ["revenue", "รายได้"], all && ["cash", "เงินสด"], all && ["imports", "นำเข้าจากระบบบัญชี"], c.finance_view && ["doa", "วงเงินอนุมัติ"],
    ].filter(Boolean);
    const t = tabs.some(([k]) => k === tab) ? tab : tabs[0][0];
    st.finYear = st.finYear || Number(today().slice(0, 4));
    view.innerHTML = head("Finance & Budget", "งบประมาณ • Budget vs Actual • คำขอเบิกจ่าย • เงินสด • รายได้ที่รับรองแล้ว",
      `<div class="wo-tabs">${tabs.map(([k, l]) => `<a href="#finance/${k}" class="${k === t ? "on" : ""}">${esc(l)}</a>`).join("")}</div>`) + '<div id="finBody"><div class="wo-empty">กำลังโหลด…</div></div>';
    const body = $("#finBody");
    const rerender = () => viewFinance(t);
    const yearSel = `<label>ปีงบประมาณ <select id="fYear">${yearOpts(st.finYear)}</select></label>`;
    const bindYear = () => { const y = $("#fYear"); if (y) y.addEventListener("change", () => { st.finYear = Number(y.value); rerender(); }); };

    if (t === "overview") {
      const d = await WO.get(`/workos/finance/summary?year=${st.finYear}`);
      const k = d.kpis;
      const byDept = {};
      d.lines.forEach((l) => { const x = byDept[l.department_code] || (byDept[l.department_code] = { name: l.department_name, budget: 0, actual: 0, committed: 0 }); x.budget += l.approved_amount; x.actual += l.actual; x.committed += l.committed; });
      const unbudgeted = d.actual_by_category.reduce((a, r) => a + r.unbudgeted, 0);
      body.innerHTML = `<div class="wo-filters">${yearSel}<button class="wo-btn ghost" data-print>พิมพ์ / PDF</button></div>
        ${d.todo.approve + d.todo.pay + d.todo.budgets + d.todo.imports ? `<div class="wo-note warn" style="margin-bottom:14px">รอท่านดำเนินการ:
          ${d.todo.approve ? `<a href="#finance/expenses?todo=approve">อนุมัติคำขอเบิก ${d.todo.approve}</a> · ` : ""}${d.todo.pay ? `<a href="#finance/expenses?todo=pay">บันทึกจ่าย ${d.todo.pay}</a> · ` : ""}
          ${d.todo.budgets ? `<a href="#finance/budgets">อนุมัติงบ ${d.todo.budgets}</a> · ` : ""}${d.todo.imports ? `<a href="#finance/imports">รับรองไฟล์ ${d.todo.imports}</a>` : ""}</div>` : ""}
        <div class="wo-grid wo-cards">
          ${stat("งบที่อนุมัติ", baht(d.totals.budget), d.scope === "all" ? `ทุกฝ่าย ปี ${d.year + 543}` : "เฉพาะฝ่ายของท่าน")}
          ${stat("จ่ายจริงสะสม", baht(d.totals.actual), k.budget_used_pct == null ? "ยังไม่มีงบที่อนุมัติ" : `ใช้ไป ${num(k.budget_used_pct, 1)}% ของงบ`)}
          ${stat("อนุมัติแล้วรอจ่าย", baht(d.totals.committed), "ผูกพันงบแล้ว")}
          ${stat("คงเหลือ", baht(d.totals.remaining), "งบ − จ่ายจริง − รอจ่าย", d.totals.remaining < 0)}
          ${d.cash ? stat("Cash Position", d.cash.total == null ? "—" : baht(d.cash.total), d.cash.total == null ? "ยังไม่มียอดที่ตรวจแล้ว" : `ณ ${fmtD(d.cash.as_of)} · ตรวจแล้ว${d.cash.pending ? ` · รอตรวจ ${d.cash.pending}` : ""}`) : ""}
        </div>
        <div class="wo-grid wo-two">
          <div class="wo-card"><h2>Budget vs Actual รายฝ่าย <small>รวมรอจ่าย · ${d.year + 543}</small></h2>
            ${Object.keys(byDept).length ? Object.entries(byDept).map(([code, x]) => useBar(x.name, `งบ ${baht(x.budget)} · จ่าย ${baht(x.actual)} · รอจ่าย ${baht(x.committed)}`, x.actual + x.committed, x.budget)).join("") : '<div class="wo-empty">ยังไม่มีงบที่อนุมัติ</div>'}
            ${unbudgeted ? `<div class="wo-note warn" style="margin-top:10px">มีรายการจ่าย ${unbudgeted} รายการที่ไม่มีบรรทัดงบรองรับ</div>` : ""}</div>
          <div class="wo-card"><h2>KPI ฝ่าย 4 <small>สูตรตาม Spec §6–7</small></h2>
            <dl class="wo-kv">
              <dt>Budget variance</dt><dd><b>${k.budget_variance == null ? "—" : `${k.budget_variance > 0 ? "+" : ""}${num(k.budget_variance, 1)}%`}</b><br><small>(จ่ายจริงในบรรทัดงบ − งบ) ÷ งบ × 100</small></dd>
              <dt>เอกสารเบิกจ่ายครบ</dt><dd><b>${k.doc_completeness == null ? "—" : `${num(k.doc_completeness, 1)}%`}</b><br><small>${num(k.doc_with)} จาก ${num(k.doc_paid)} รายการที่จ่ายแล้วมีหลักฐานแนบ</small></dd>
              <dt>Cash position</dt><dd><b>${d.cash && d.cash.total != null ? baht(d.cash.total) : "—"}</b><br><small>${d.cash ? (d.cash.accounts.map((a) => `${esc(a.account)} ${baht(a.amount)} (${fmtD(a.as_of)})`).join(" · ") || "ยังไม่มียอดที่ตรวจแล้ว") : "เฉพาะการเงิน/ผู้บริหาร"}</small></dd>
              <dt>วงเงินอนุมัติของท่าน</dt><dd>${d.my_unlimited ? "ไม่จำกัด (ยังไม่ได้ตั้งวงเงิน CEO)" : d.my_limit ? baht(d.my_limit) : "ไม่มีสิทธิ์อนุมัติค่าใช้จ่าย"}</dd>
            </dl></div>
          <div class="wo-card"><h2>จ่ายจริงรายเดือน <small>${d.year + 543}</small></h2>
            ${d.monthly.length ? (() => { const max = Math.max(...d.monthly.map((x) => x.amount)); return d.monthly.map((x) => `<div class="bar-row" title="${esc(`${x.period}: ${bahtFull(x.amount)} บาท`)}"><div class="lbl">${esc(x.period)}</div><div class="bar-track"><div class="bar-fill" style="width:${(x.amount / max) * 100}%"></div></div><div class="bar-val">${baht(x.amount)}</div></div>`).join(""); })() : '<div class="wo-empty">ยังไม่มีรายการจ่าย</div>'}</div>
          <div class="wo-card"><h2>รายได้ที่รับรองแล้ว <small>${d.revenue ? `รวม ${baht(d.revenue.total)}${d.revenue.pending ? ` · รอรับรอง ${d.revenue.pending}` : ""}` : ""}</small></h2>
            ${d.revenue ? revenueBySource(d.revenue.by_month) : '<div class="wo-empty">เฉพาะการเงินและผู้บริหาร</div>'}</div>
        </div>`;
      bindYear();
    } else if (t === "expenses") {
      const q = new URLSearchParams(location.hash.split("?")[1] || "");
      const f = { status: q.get("status") || "", todo: q.get("todo") || "", mine: q.get("mine") || (c.finance_view ? "" : "1") };
      body.innerHTML = `<div class="wo-filters">
        <label>แสดง <select id="xTodo">${opt([["", "ทั้งหมดที่ฉันเห็น"], ["approve", "รอฉันอนุมัติ"], ...(c.finance ? [["pay", "รอบันทึกจ่าย"]] : [])], f.todo, { blank: null })}</select></label>
        <label>สถานะ <select id="xSt">${opt(Object.entries(EXP_TH), f.status, { blank: "ทุกสถานะ" })}</select></label>
        <label><input type="checkbox" id="xMine" ${f.mine ? "checked" : ""}> เฉพาะคำขอของฉัน</label>
        <button class="wo-btn" id="xNew">+ ขอเบิกจ่าย</button>${c.finance_view ? '<button class="wo-btn ghost" id="xCsv">ส่งออก CSV</button>' : ""}</div>
        <div class="wo-note" style="margin-bottom:12px">ขั้นตอน: ผู้ขอส่งคำขอ → ผู้อนุมัติตามวงเงิน (ผอ.ฝ่าย / การเงิน / กรรมการผู้จัดการ) → ฝ่ายการเงินบันทึกจ่ายพร้อมเลขอ้างอิงและหลักฐาน · เกินงบหรือไม่มีงบต้องให้กรรมการผู้จัดการอนุมัติ · ผู้ขออนุมัติหรือจ่ายคำขอของตนเองไม่ได้</div>
        <div class="wo-card" id="xList"><div class="wo-empty">กำลังโหลด…</div></div>`;
      const load = async () => {
        const p = new URLSearchParams();
        if ($("#xTodo").value) p.set("todo", $("#xTodo").value);
        if ($("#xSt").value) p.set("status", $("#xSt").value);
        if ($("#xMine").checked) p.set("mine", "1");
        history.replaceState(null, "", `#finance/expenses?${p}`);
        const list = await WO.get(`/workos/finance/expenses?${p}`);
        $("#xList").innerHTML = `<h2>คำขอเบิกจ่าย <small>${list.length} รายการ</small></h2>${expenseTable(list)}`;
        $$("[data-exp]").forEach((r) => r.addEventListener("click", () => openExpense(r.dataset.exp, load)));
      };
      ["xTodo", "xSt", "xMine"].forEach((i) => $(`#${i}`).addEventListener("change", load));
      $("#xNew").addEventListener("click", () => expenseForm({}, load));
      const csv = $("#xCsv");
      if (csv) csv.addEventListener("click", () => WO.download(`/workos/finance/expenses.csv?year=${st.finYear}`, `workos-expenses-${today()}.csv`).catch((e) => toast(errText(e), true)));
      await load();
    } else if (t === "budgets") {
      const list = await WO.get(`/workos/finance/budgets?year=${st.finYear}`);
      const tot = list.filter((b) => b.status === "approved").reduce((a, b) => a + b.approved_amount, 0);
      body.innerHTML = `<div class="wo-filters">${yearSel}${c.finance ? '<button class="wo-btn" id="bNew">+ ตั้งงบประมาณ</button>' : ""}</div>
        <div class="wo-note" style="margin-bottom:12px">ฝ่ายการเงินตั้งงบรายฝ่าย/โครงการ/หมวด → กรรมการผู้จัดการอนุมัติ · งบที่อนุมัติแล้วแก้ตรงไม่ได้ ต้อง "ขอปรับงบ" ซึ่งต้องอนุมัติใหม่ · หมวดค่าใช้จ่ายต้อง map กับผังบัญชีจริงก่อนนำเข้าข้อมูล</div>
        <div class="wo-card"><h2>บรรทัดงบประมาณ ${st.finYear + 543} <small>อนุมัติแล้วรวม ${baht(tot)}</small></h2><div class="wo-scroll"><table class="wo-table"><thead><tr><th>ฝ่าย / โครงการ</th><th>หมวด</th><th class="num">งบ</th><th class="num">จ่ายจริง</th><th class="num">รอจ่าย</th><th class="num">คงเหลือ</th><th class="num">Variance</th><th>สถานะ</th><th></th></tr></thead><tbody>
        ${list.map((b) => `<tr><td>${esc(b.department_code)}${b.project_code ? ` · ${esc(b.project_code)}` : ""}<div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(b.note || "")}</div></td><td>${esc(b.category_th)}</td>
          <td class="num">${bahtFull(b.approved_amount)}</td><td class="num">${bahtFull(b.actual)}</td><td class="num">${bahtFull(b.committed)}</td>
          <td class="num">${b.remaining == null ? "—" : `${b.remaining < 0 ? "▲ " : ""}${bahtFull(b.remaining)}`}</td><td class="num">${b.variance_pct == null ? "—" : `${num(b.variance_pct, 1)}%`}</td>
          <td>${chip({ approved: "approved", submitted: "submitted", rejected: "rejected" }[b.status] || "draft", BUD_TH[b.status])}${b.review_note ? `<div style="font-size:11px;color:var(--wo-ink-3)">${esc(b.review_note)}</div>` : ""}</td>
          <td><div class="wo-actions">${b.can.edit ? `<button class="wo-btn sm ghost" data-bsub="${b.budget_id}">ส่งอนุมัติ</button>` : ""}
            ${b.can.approve ? `<button class="wo-btn sm" data-bapp="${b.budget_id}">อนุมัติ</button><button class="wo-btn sm danger" data-brej="${b.budget_id}">ไม่อนุมัติ</button>` : ""}
            ${b.can.revise ? `<button class="wo-btn sm ghost" data-brev="${b.budget_id}">ขอปรับงบ</button>` : ""}</div></td></tr>`).join("") || '<tr><td colspan="9" class="wo-empty">ยังไม่มีงบประมาณของปีนี้</td></tr>'}
        </tbody></table></div></div>`;
      bindYear();
      const nb = $("#bNew");
      if (nb) nb.addEventListener("click", () => budgetForm(rerender));
      const act = async (fn, okMsg) => { try { await fn(); toast(okMsg); rerender(); } catch (e) { toast(errText(e), true); } };
      $$("[data-bsub]").forEach((x) => x.addEventListener("click", () => act(() => WO.post(`/workos/finance/budgets/${x.dataset.bsub}/submit`, {}), "ส่งให้กรรมการผู้จัดการแล้ว")));
      $$("[data-bapp]").forEach((x) => x.addEventListener("click", () => act(() => WO.post(`/workos/finance/budgets/${x.dataset.bapp}/review`, { decision: "approve" }), "อนุมัติงบแล้ว")));
      $$("[data-brej]").forEach((x) => x.addEventListener("click", () => { const note = window.prompt("เหตุผลที่ไม่อนุมัติ"); if (note) act(() => WO.post(`/workos/finance/budgets/${x.dataset.brej}/review`, { decision: "reject", note }), "บันทึกแล้ว"); }));
      $$("[data-brev]").forEach((x) => x.addEventListener("click", () => {
        const amt = window.prompt("งบใหม่ (บาท)"); if (!amt) return;
        const note = window.prompt("เหตุผลที่ขอปรับ"); if (!note) return;
        act(() => WO.post(`/workos/finance/budgets/${x.dataset.brev}/revise`, { approved_amount: Number(amt.replace(/,/g, "")), note }), "ส่งขอปรับงบแล้ว");
      }));
    } else if (t === "revenue") {
      const list = await WO.get(`/workos/finance/revenue?year=${st.finYear}`);
      body.innerHTML = `<div class="wo-filters">${yearSel}${c.finance ? '<button class="wo-btn" id="rNew">+ บันทึกรายได้</button>' : ""}</div>
        <div class="wo-note" style="margin-bottom:12px">รายได้แสดงในภาพรวมผู้บริหารเมื่อ<b>ผู้รับรองคนที่สอง</b> (การเงินอีกคนหรือกรรมการผู้จัดการ) รับรองแล้วเท่านั้น · แก้ตัวเลขที่รับรองแล้วด้วย "รายการปรับปรุง" พร้อมเหตุผล ไม่แก้ทับ (Spec §13)</div>
        <div class="wo-card"><div class="wo-scroll"><table class="wo-table"><thead><tr><th>เดือน</th><th>แหล่งรายได้</th><th>ประเภท</th><th class="num">จำนวนเงิน</th><th>ผู้บันทึก</th><th>สถานะ</th><th></th></tr></thead><tbody>
        ${list.map((r) => `<tr><td>${esc(r.period)}</td><td><i class="sw" style="background:${REV_COLOR[r.source]}"></i> ${esc(r.source_th)}</td><td>${r.kind === "adjustment" ? "ปรับปรุง" : "รายการปกติ"}${r.note ? `<div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(r.note)}</div>` : ""}</td>
          <td class="num">${bahtFull(r.amount)}</td><td>${esc(r.recorded_by_name)}<div style="font-size:11px;color:var(--wo-ink-3)">หลักฐาน ${r.evidence_count}</div></td>
          <td>${chip(r.status === "certified" ? "approved" : r.status === "rejected" ? "rejected" : "submitted", CERT_TH[r.status])}${r.certified_by_name ? `<div style="font-size:11px;color:var(--wo-ink-3)">${esc(r.certified_by_name)}</div>` : ""}</td>
          <td>${r.can.review ? `<div class="wo-actions"><button class="wo-btn sm" data-cert="revenue/${r.revenue_id}">รับรอง</button><button class="wo-btn sm danger" data-rej="revenue/${r.revenue_id}">ไม่รับรอง</button></div>` : ""}</td></tr>`).join("") || '<tr><td colspan="7" class="wo-empty">ยังไม่มีรายได้ของปีนี้</td></tr>'}
        </tbody></table></div></div>`;
      bindYear(); bindCert(rerender);
      const rn = $("#rNew");
      if (rn) rn.addEventListener("click", () => revenueForm(rerender));
    } else if (t === "cash") {
      const list = await WO.get("/workos/finance/cash");
      body.innerHTML = `<div class="wo-filters">${c.finance ? '<button class="wo-btn" id="cNew">+ บันทึกยอดเงินสด</button>' : ""}</div>
        <div class="wo-note" style="margin-bottom:12px">บันทึกยอดตาม bank statement / การกระทบยอด ณ วันตัดยอด แยกตามบัญชี (ใส่ชื่อบัญชี ไม่ใส่เลขบัญชี) → ผู้ตรวจคนที่สองยืนยัน</div>
        <div class="wo-card"><div class="wo-scroll"><table class="wo-table"><thead><tr><th>ณ วันที่</th><th>บัญชี</th><th class="num">ยอด</th><th>ผู้บันทึก</th><th>สถานะ</th><th></th></tr></thead><tbody>
        ${list.map((x) => `<tr><td>${fmtD(x.as_of)}</td><td>${esc(x.account)}${x.note ? `<div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(x.note)}</div>` : ""}</td><td class="num">${bahtFull(x.amount)}</td>
          <td>${esc(x.recorded_by_name)}<div style="font-size:11px;color:var(--wo-ink-3)">หลักฐาน ${x.evidence_count}</div></td>
          <td>${chip(x.status === "verified" ? "approved" : x.status === "rejected" ? "rejected" : "submitted", CERT_TH[x.status])}</td>
          <td>${x.can.review ? `<div class="wo-actions"><button class="wo-btn sm" data-cert="cash/${x.cash_id}">ยืนยัน</button><button class="wo-btn sm danger" data-rej="cash/${x.cash_id}">ไม่ถูกต้อง</button></div>` : ""}</td></tr>`).join("") || '<tr><td colspan="6" class="wo-empty">ยังไม่มีข้อมูล</td></tr>'}
        </tbody></table></div></div>`;
      bindCert(rerender);
      const cn = $("#cNew");
      if (cn) cn.addEventListener("click", () => cashForm(rerender));
    } else if (t === "imports") {
      const list = await WO.get("/workos/finance/imports");
      const template = "date,department_code,category,amount,transaction_ref,description,project_code,vendor\n2026-12-01,COOP,travel,1500.00,JV-2026-0001,ค่าน้ำมันลงพื้นที่,PILOT-10,ปั๊มตัวอย่าง\n";
      body.innerHTML = `${c.finance ? `<div class="wo-card" style="margin-bottom:16px"><h2>นำเข้ารายการจ่ายจากระบบบัญชี <small>CSV · สูงสุด 2,000 แถว</small></h2>
          <div class="wo-note" style="margin-bottom:10px">คอลัมน์: <code>date, department_code, category, amount, transaction_ref</code> (บังคับ) + <code>description, project_code, vendor</code>
          · category: ${Object.keys(COST_TH).map((k) => `<code>${k}</code>`).join(" ")} · เลขอ้างอิงห้ามซ้ำ · ทั้งไฟล์ต้องถูกต้องจึงนำเข้า · <b>นับเป็นยอดจ่ายจริงเมื่อผู้รับรองคนที่สองรับรองแล้ว</b>
          · <a href="#" id="iTpl">ดาวน์โหลดแม่แบบ</a></div>
          <form id="iForm" class="wo-form"><div><label>ไฟล์ CSV (UTF-8)</label><input class="wo-in" type="file" id="iFile" accept=".csv,text/csv"></div>
          <div><label>หมายเหตุ</label><input class="wo-in" name="note" maxlength="2000" placeholder="เช่น ยอดจ่าย พ.ย. 2569 จาก GL"></div>
          <div class="full"><button class="wo-btn" type="submit">ตรวจและนำเข้า</button></div></form><div id="iErr"></div></div>` : ""}
        <div class="wo-card"><h2>ไฟล์ที่นำเข้า</h2><div class="wo-scroll"><table class="wo-table"><thead><tr><th>วันที่</th><th>ไฟล์</th><th class="num">แถว</th><th class="num">ยอดรวม</th><th>ผู้นำเข้า</th><th>สถานะ</th><th></th></tr></thead><tbody>
        ${list.map((b) => `<tr><td>${fmtDT(b.created_at)}</td><td>${esc(b.file_name || "—")}${b.note ? `<div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(b.note)}</div>` : ""}</td><td class="num">${num(b.row_count)}</td><td class="num">${bahtFull(b.total_amount)}</td>
          <td>${esc(b.uploaded_by_name)}</td><td>${chip(b.status === "certified" ? "approved" : b.status === "rejected" ? "rejected" : "submitted", CERT_TH[b.status])}${b.certified_by_name ? `<div style="font-size:11px;color:var(--wo-ink-3)">${esc(b.certified_by_name)}</div>` : ""}</td>
          <td>${b.can.review ? `<div class="wo-actions"><button class="wo-btn sm" data-cert="imports/${b.batch_id}">รับรอง</button><button class="wo-btn sm danger" data-rej="imports/${b.batch_id}">ไม่รับรอง</button></div>` : ""}</td></tr>`).join("") || '<tr><td colspan="7" class="wo-empty">ยังไม่มี</td></tr>'}
        </tbody></table></div></div>`;
      bindCert(rerender);
      const tpl = $("#iTpl");
      if (tpl) tpl.addEventListener("click", (e) => {
        e.preventDefault();
        const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([`﻿${template}`], { type: "text/csv" })); a.download = "workos-expense-import-template.csv"; a.click();
      });
      const form = $("#iForm");
      if (form) form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const file = $("#iFile").files[0];
        if (!file) { toast("กรุณาเลือกไฟล์", true); return; }
        $("#iErr").innerHTML = "";
        try {
          const r = await WO.post("/workos/finance/imports", { csv_text: await file.text(), file_name: file.name, note: formData(form).note });
          toast(`นำเข้า ${r.row_count} แถว · รอผู้รับรอง`); rerender();
        } catch (x) {
          const b = x.body || {};
          $("#iErr").innerHTML = `<div class="wo-note warn" style="margin-top:10px">${esc(errText(x))}${b.columns ? `: ${esc(b.columns.join(", "))}` : ""}
            ${b.errors ? `<ul>${b.errors.slice(0, 20).map((r) => `<li>แถว ${r.line}: ${esc(r.field)}${r.error === "already_recorded" ? " (เลขอ้างอิงนี้มีแล้ว)" : ""}</li>`).join("")}</ul>${b.error_count > 20 ? `และอีก ${b.error_count - 20} จุด` : ""}` : ""}</div>`;
        }
      });
    } else if (t === "doa") {
      const d = await WO.get("/workos/finance/approval-limits");
      const val = (r) => { const x = d.limits.find((l) => l.role === r); return x ? x.max_amount : ""; };
      body.innerHTML = `<div class="wo-card"><h2>วงเงินอนุมัติค่าใช้จ่าย (Delegation of Authority)</h2>
        <div class="wo-note" style="margin-bottom:12px">ยังไม่ตั้ง = ผอ.ฝ่าย/การเงินอนุมัติไม่ได้ และกรรมการผู้จัดการอนุมัติได้ไม่จำกัด · ผอ.ฝ่ายอนุมัติเฉพาะฝ่ายตน · คำขอที่เกินงบคงเหลือหรือไม่มีงบ ต้องให้กรรมการผู้จัดการอนุมัติเสมอ · PMO ไม่อนุมัติค่าใช้จ่าย (Spec §10)
          · วงเงินควรตรงกับระเบียบอำนาจอนุมัติที่คณะกรรมการรับรอง</div>
        <form id="doa" class="wo-form">
          <div><label>ผู้อำนวยการฝ่าย (บาท/รายการ)</label><input class="wo-in" type="number" min="0" step="1" name="director" value="${esc(val("director"))}" ${d.can_edit ? "" : "disabled"}></div>
          <div><label>ฝ่ายการเงิน (บาท/รายการ)</label><input class="wo-in" type="number" min="0" step="1" name="finance" value="${esc(val("finance"))}" ${d.can_edit ? "" : "disabled"}></div>
          <div><label>กรรมการผู้จัดการ (บาท/รายการ · ว่าง = ไม่จำกัด)</label><input class="wo-in" type="number" min="0" step="1" name="ceo" value="${esc(val("ceo"))}" ${d.can_edit ? "" : "disabled"}></div>
          <div><label>วงเงินของท่าน</label><div style="padding:8px 0">${d.my_unlimited ? "ไม่จำกัด" : d.my_limit ? baht(d.my_limit) : "ไม่มีสิทธิ์อนุมัติ"}</div></div>
          ${d.can_edit ? '<div class="full"><button class="wo-btn" type="submit">บันทึก</button></div>' : ""}</form>
        ${d.limits.length ? `<div class="s" style="font-size:12px;color:var(--wo-ink-3);margin-top:8px">แก้ล่าสุด: ${d.limits.map((l) => `${esc(ROLE_TH[l.role] || l.role)} โดย ${esc(l.updated_by_name || "—")} ${fmtDT(l.updated_at)}`).join(" · ")}</div>` : ""}</div>`;
      const form = $("#doa");
      if (d.can_edit) form.addEventListener("submit", async (e) => { e.preventDefault(); if (await submitForm(form, (f) => WO.put("/workos/finance/approval-limits", f), "บันทึกวงเงินแล้ว")) rerender(); });
    }
    bindPrint();
  }
  function revenueTable(rows) {
    if (!rows.length) return '<div class="wo-empty">ยังไม่มีรายได้ที่รับรอง</div>';
    const months = [...new Set(rows.map((r) => r.period))].sort();
    const sources = Object.keys(REV_TH).filter((s) => rows.some((r) => r.source === s));
    const v = (p, s) => rows.filter((r) => r.period === p && r.source === s).reduce((a, r) => a + r.amount, 0);
    return `<div class="wo-scroll"><table class="wo-table"><thead><tr><th>เดือน</th>${sources.map((s) => `<th class="num"><i class="sw" style="background:${REV_COLOR[s]}"></i> ${esc(REV_TH[s])}</th>`).join("")}<th class="num">รวม</th></tr></thead><tbody>
      ${months.map((p) => `<tr><td style="white-space:nowrap">${esc(p)}</td>${sources.map((s) => `<td class="num">${baht(v(p, s))}</td>`).join("")}<td class="num"><b>${baht(sources.reduce((a, s) => a + v(p, s), 0))}</b></td></tr>`).join("")}</tbody></table></div>`;
  }
  /** สรุปรายได้ตามแหล่ง: สะสมทั้งปี · เดือนล่าสุด · สัดส่วน */
  function revenueBySource(rows) {
    if (!rows.length) return '<div class="wo-empty">ยังไม่มีรายได้ที่รับรอง</div>';
    const last = rows.map((r) => r.period).sort().pop();
    const total = rows.reduce((a, r) => a + r.amount, 0);
    const list = Object.keys(REV_TH).map((s) => ({ s, ytd: rows.filter((r) => r.source === s).reduce((a, r) => a + r.amount, 0), lm: rows.filter((r) => r.source === s && r.period === last).reduce((a, r) => a + r.amount, 0) })).filter((x) => x.ytd);
    return `<div class="wo-scroll"><table class="wo-table"><thead><tr><th>แหล่งรายได้</th><th class="num">สะสมทั้งปี</th><th class="num">${esc(last)}</th><th class="num">สัดส่วน</th></tr></thead><tbody>
      ${list.map((x) => `<tr><td><i class="sw" style="background:${REV_COLOR[x.s]}"></i> ${esc(REV_TH[x.s])}</td><td class="num">${baht(x.ytd)}</td><td class="num">${baht(x.lm)}</td><td class="num">${total ? `${num((x.ytd / total) * 100, 1)}%` : "—"}</td></tr>`).join("")}
      <tr><td><b>รวม</b></td><td class="num"><b>${baht(total)}</b></td><td class="num"><b>${baht(list.reduce((a, x) => a + x.lm, 0))}</b></td><td class="num">100%</td></tr></tbody></table></div>`;
  }
  /** กราฟแท่งซ้อนรายได้รายเดือนตามแหล่ง (สีคงที่ต่อแหล่ง + คำอธิบาย + ตาราง) */
  function revenueChart(rows, endPeriod) {
    const months = [];
    const [y, m] = endPeriod.split("-").map(Number);
    for (let i = 11; i >= 0; i -= 1) { const d = new Date(Date.UTC(y, m - 1 - i, 1)); months.push(d.toISOString().slice(0, 7)); }
    const sources = Object.keys(REV_TH).filter((s) => rows.some((r) => r.source === s));
    const v = (p, s) => rows.filter((r) => r.period === p && r.source === s).reduce((a, r) => a + r.amount, 0);
    const totals = months.map((p) => sources.reduce((a, s) => a + Math.max(0, v(p, s)), 0));
    const max = Math.max(1, ...totals);
    const W0 = 640; const H0 = 220; const pad = 28; const bw = (W0 - pad) / months.length;
    const bars = months.map((p, i) => {
      let yy = H0 - 22;
      const segs = sources.map((s) => {
        const val = Math.max(0, v(p, s)); if (!val) return "";
        const h = Math.max(2, ((val / max) * (H0 - 40)) - 2); yy -= h + 2;
        return `<rect x="${pad + i * bw + 4}" y="${yy + 2}" width="${bw - 8}" height="${h}" fill="${REV_COLOR[s]}"><title>${esc(`${p} · ${REV_TH[s]}: ${bahtFull(val)} บาท`)}</title></rect>`;
      }).join("");
      return `${segs}<text x="${pad + i * bw + bw / 2}" y="${H0 - 6}" text-anchor="middle">${esc(p.slice(5))}</text>${totals[i] ? `<text x="${pad + i * bw + bw / 2}" y="${yy - 2}" text-anchor="middle" class="tot">${esc(num(totals[i] / 1000, 0))}k</text>` : ""}`;
    }).join("");
    return `<div class="legend">${sources.map((s) => `<span><i style="background:${REV_COLOR[s]}"></i>${esc(REV_TH[s])}</span>`).join("")}</div>
      <svg class="tl rev" viewBox="0 0 ${W0} ${H0}" role="img" aria-label="รายได้รายเดือนที่รับรองแล้ว แยกตามแหล่งรายได้ 12 เดือนล่าสุด"><line class="grid" x1="${pad}" x2="${W0}" y1="${H0 - 22}" y2="${H0 - 22}"/>${bars}</svg>
      <details><summary style="font-size:12px;cursor:pointer;color:var(--wo-ink-2)">ดูเป็นตาราง</summary>${revenueTable(rows)}</details>`;
  }
  function bindCert(rerender) {
    const go = async (path, decision, note) => { try { await WO.post(`/workos/finance/${path}/review`, { decision, note }); toast("บันทึกแล้ว"); rerender(); } catch (e) { toast(errText(e), true); } };
    $$("[data-cert]").forEach((b) => b.addEventListener("click", () => go(b.dataset.cert, "certify")));
    $$("[data-rej]").forEach((b) => b.addEventListener("click", () => { const n = window.prompt("เหตุผล"); if (n) go(b.dataset.rej, "reject", n); }));
  }
  function expenseTable(list) {
    if (!list.length) return '<div class="wo-empty">ไม่มีรายการ</div>';
    return `<div class="wo-scroll"><table class="wo-table"><thead><tr><th>รายการ</th><th>ฝ่าย</th><th>หมวด</th><th class="num">จำนวนเงิน</th><th>ผู้ขอ</th><th>สถานะ</th><th class="num">หลักฐาน</th></tr></thead><tbody>
      ${list.map((e) => `<tr class="click" data-exp="${e.expense_id}"><td><b>${esc(e.title)}</b><div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(e.code)}${e.project_code ? ` · ${esc(e.project_code)}` : ""}${e.source === "import" ? " · นำเข้าจากระบบบัญชี" : ""}</div></td>
        <td>${esc(e.department_code)}</td><td>${esc(e.category_th)}</td><td class="num">${bahtFull(e.amount)}${e.status === "submitted" && e.would_exceed_budget ? '<div style="font-size:11px;color:#9d1f20">▲ เกินงบ/ไม่มีงบ</div>' : ""}</td>
        <td>${esc(e.requested_by_name)}</td><td>${chip(EXP_CHIP[e.status], EXP_TH[e.status])}</td><td class="num">${e.evidence_count}</td></tr>`).join("")}</tbody></table></div>`;
  }
  async function openExpense(id, after) {
    let e;
    try { e = await WO.get(`/workos/finance/expenses/${id}`); } catch (x) { toast(errText(x), true); return; }
    const m = modal(`<h3>${esc(e.title)}</h3><div class="sub">${esc(e.code)} · ${esc(e.department_name)}${e.project_name ? ` · ${esc(e.project_name)}` : ""} · ${esc(e.category_th)}</div>
      <div class="wo-actions" style="margin-bottom:12px">${chip(EXP_CHIP[e.status], EXP_TH[e.status])}${e.over_budget ? ` ${chip("overdue", "อนุมัติเกินงบ")}` : ""}</div>
      <dl class="wo-kv"><dt>จำนวนเงิน</dt><dd><b>${bahtFull(e.amount)} บาท</b></dd>
        <dt>งบคงเหลือ</dt><dd>${e.budget_id ? (e.budget_remaining == null ? "งบยังไม่อนุมัติ" : `${bahtFull(e.budget_remaining)} บาท${e.would_exceed_budget && ["draft", "submitted"].includes(e.status) ? " — ▲ ไม่พอ ต้องให้กรรมการผู้จัดการอนุมัติ" : ""}`) : "ไม่มีบรรทัดงบรองรับ — ต้องให้กรรมการผู้จัดการอนุมัติ"}</dd>
        <dt>ผู้ขอ</dt><dd>${esc(e.requested_by_name)}</dd>${e.vendor ? `<dt>ผู้ขาย/ผู้รับเงิน</dt><dd>${esc(e.vendor)}</dd>` : ""}${e.needed_by ? `<dt>ต้องการภายใน</dt><dd>${fmtD(e.needed_by)}</dd>` : ""}
        ${e.approved_by_name ? `<dt>${e.source === "import" ? "ผู้รับรอง" : "ผู้อนุมัติ"}</dt><dd>${esc(e.approved_by_name)} · ${fmtDT(e.approved_at)}</dd>` : ""}
        ${e.status === "paid" ? `<dt>จ่ายเมื่อ</dt><dd>${fmtD(e.paid_on)} · อ้างอิง ${esc(e.transaction_ref)}${e.paid_by_name ? ` · ${esc(e.paid_by_name)}` : ""}</dd>` : ""}
        ${e.review_note ? `<dt>ความเห็น</dt><dd>${esc(e.review_note)}</dd>` : ""}${e.description ? `<dt>รายละเอียด</dt><dd style="white-space:pre-wrap">${esc(e.description)}</dd>` : ""}</dl>
      <div class="wo-actions" style="margin-top:14px">
        ${e.can.submit ? '<button class="wo-btn" id="eSub">ส่งขออนุมัติ</button>' : ""}${e.can.edit ? '<button class="wo-btn ghost" id="eEdit">แก้ไข</button>' : ""}
        ${e.can.cancel ? '<button class="wo-btn danger" id="eCancel">ยกเลิกคำขอ</button>' : ""}</div>
      ${e.can.approve ? `<h4>พิจารณาอนุมัติ</h4><textarea class="wo-in" id="eNote" placeholder="ความเห็น (จำเป็นเมื่อไม่อนุมัติ)"></textarea>
        <div class="wo-actions" style="margin-top:8px"><button class="wo-btn" data-rv="approve">อนุมัติ</button><button class="wo-btn danger" data-rv="reject">ไม่อนุมัติ</button></div>` : ""}
      ${e.can.pay ? `<h4>บันทึกการจ่าย</h4><form id="payForm" class="wo-form"><div><label>วันที่จ่าย</label><input class="wo-in" type="date" name="paid_on" value="${today()}" required></div>
        <div><label>เลขอ้างอิง (เลขที่เอกสาร/รายการโอน) *</label><input class="wo-in" name="transaction_ref" required minlength="2" maxlength="120"></div>
        <div class="full"><label>ลิงก์หลักฐานการจ่าย</label><input class="wo-in" name="url" placeholder="https://drive.google.com/..."></div>
        <div class="full"><button class="wo-btn" type="submit">บันทึกว่าจ่ายแล้ว</button></div></form>` : ""}
      ${evidenceBlock(e.evidence, e.can.evidence)}${historyList(e.history)}`);
    const refresh = async () => { m.close(); if (after) await after(); openExpense(id, after); };
    const act = async (fn, okMsg) => { try { await fn(); toast(okMsg); refresh(); } catch (x) { toast(errText(x), true); } };
    const sub = $("#eSub", m.el); if (sub) sub.addEventListener("click", () => act(() => WO.post(`/workos/finance/expenses/${id}/submit`, {}), "ส่งขออนุมัติแล้ว"));
    const ed = $("#eEdit", m.el); if (ed) ed.addEventListener("click", () => { m.close(); expenseForm(e, after); });
    const ca = $("#eCancel", m.el); if (ca) ca.addEventListener("click", () => { const n = window.prompt("เหตุผลที่ยกเลิก"); if (n) act(() => WO.post(`/workos/finance/expenses/${id}/cancel`, { note: n }), "ยกเลิกแล้ว"); });
    $$("[data-rv]", m.el).forEach((b) => b.addEventListener("click", () => act(() => WO.post(`/workos/finance/expenses/${id}/review`, { decision: b.dataset.rv, note: $("#eNote", m.el).value.trim() || null }), "บันทึกแล้ว")));
    const pay = $("#payForm", m.el);
    if (pay) pay.addEventListener("submit", async (ev) => { ev.preventDefault(); if (await submitForm(pay, (f) => WO.post(`/workos/finance/expenses/${id}/pay`, f), "บันทึกการจ่ายแล้ว")) refresh(); });
    bindEvidence(m, `/workos/finance/expenses/${id}/evidence`, refresh);
  }
  async function expenseForm(e, after) {
    const editing = Boolean(e.expense_id);
    const projects = await WO.get("/workos/projects").catch(() => []);
    const m = modal(`<h3>${editing ? "แก้ไขคำขอเบิก" : "ขอเบิกจ่าย / ขออนุมัติซื้อ"}</h3><div class="sub">ระบบจับคู่กับบรรทัดงบของฝ่าย/โครงการ/หมวดให้อัตโนมัติ</div>
      <form class="wo-form" id="xf">
        <div class="full"><label>รายการ *</label><input class="wo-in" name="title" required minlength="2" maxlength="300" value="${esc(e.title || "")}"></div>
        <div><label>ฝ่าย</label><select class="wo-in" name="department_id">${deptOpts(e.department_id || st.me.user.department_id)}</select></div>
        <div><label>โครงการ</label><select class="wo-in" name="project_id">${opt(projects.map((p) => [p.project_id, `${p.code} ${p.name}`]), e.project_id)}</select></div>
        <div><label>หมวดค่าใช้จ่าย</label><select class="wo-in" name="cost_category">${opt(Object.entries(COST_TH), e.cost_category || "operations", { blank: null })}</select></div>
        <div><label>จำนวนเงิน (บาท) *</label><input class="wo-in" type="number" step="0.01" min="0.01" name="amount" required value="${e.amount == null ? "" : esc(e.amount)}"></div>
        <div><label>ผู้ขาย / ผู้รับเงิน</label><input class="wo-in" name="vendor" maxlength="200" value="${esc(e.vendor || "")}"></div>
        <div><label>ต้องการภายใน</label><input class="wo-in" type="date" name="needed_by" value="${ds(e.needed_by)}"></div>
        <div class="full"><label>รายละเอียด / เหตุผล</label><textarea class="wo-in" name="description" maxlength="4000">${esc(e.description || "")}</textarea></div>
        ${editing ? "" : '<div class="full"><label>ลิงก์ใบเสนอราคา/เอกสาร (ถ้ามี)</label><input class="wo-in" name="url" placeholder="https://drive.google.com/..."></div>'}
        <div class="full wo-actions"><button class="wo-btn ghost" type="submit" data-s="0">บันทึกร่าง</button>${editing ? "" : '<button class="wo-btn" type="submit" data-s="1">ส่งขออนุมัติ</button>'}</div></form>`, { center: true });
    const form = $("#xf", m.el);
    let submit = false;
    $$("[data-s]", form).forEach((b) => b.addEventListener("click", () => { submit = b.dataset.s === "1"; }));
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const r = await submitForm(form, (f) => (editing ? WO.patch(`/workos/finance/expenses/${e.expense_id}`, f) : WO.post("/workos/finance/expenses", { ...f, submit })), submit ? "ส่งขออนุมัติแล้ว" : "บันทึกแล้ว");
      if (r) { m.close(); if (after) await after(); openExpense(r.expense_id, after); }
    });
  }
  async function budgetForm(after) {
    const projects = await WO.get("/workos/projects").catch(() => []);
    const m = modal(`<h3>ตั้งงบประมาณ</h3><div class="sub">1 บรรทัด = ปี × ฝ่าย × (โครงการ) × หมวด · ส่งให้กรรมการผู้จัดการอนุมัติ</div>
      <form class="wo-form" id="bf">
        <div><label>ปีงบประมาณ</label><select class="wo-in" name="fiscal_year">${yearOpts(st.finYear)}</select></div>
        <div><label>ฝ่าย *</label><select class="wo-in" name="department_id" required>${deptOpts(null)}</select></div>
        <div><label>โครงการ (ถ้าเป็นงบโครงการ)</label><select class="wo-in" name="project_id">${opt(projects.map((p) => [p.project_id, `${p.code} ${p.name}`]), null)}</select></div>
        <div><label>หมวด</label><select class="wo-in" name="cost_category">${opt(Object.entries(COST_TH), "operations", { blank: null })}</select></div>
        <div><label>วงเงิน (บาท) *</label><input class="wo-in" type="number" min="0" step="0.01" name="approved_amount" required></div><div></div>
        <div class="full"><label>หมายเหตุ / ที่มา</label><textarea class="wo-in" name="note" maxlength="2000"></textarea></div>
        <div class="full wo-actions"><button class="wo-btn ghost" type="submit" data-s="0">บันทึกร่าง</button><button class="wo-btn" type="submit" data-s="1">ส่งให้ CEO อนุมัติ</button></div></form>`, { center: true });
    const form = $("#bf", m.el);
    let submit = false;
    $$("[data-s]", form).forEach((b) => b.addEventListener("click", () => { submit = b.dataset.s === "1"; }));
    form.addEventListener("submit", async (ev) => { ev.preventDefault(); if (await submitForm(form, (f) => WO.post("/workos/finance/budgets", { ...f, submit }), "บันทึกแล้ว")) { m.close(); after(); } });
  }
  function revenueForm(after) {
    const m = modal(`<h3>บันทึกรายได้</h3><div class="sub">1 รายการปกติต่อเดือนต่อแหล่ง · แก้ภายหลังด้วยรายการปรับปรุง (บวก/ลบ) พร้อมเหตุผล</div>
      <form class="wo-form" id="rvf">
        <div><label>เดือน</label><select class="wo-in" name="period">${periods().map((p) => `<option value="${p.v}"${p.v === st.period ? " selected" : ""}>${esc(p.l)}</option>`).join("")}</select></div>
        <div><label>แหล่งรายได้</label><select class="wo-in" name="source">${opt(Object.entries(REV_TH), "transaction_fee", { blank: null })}</select></div>
        <div><label>ประเภท</label><select class="wo-in" name="kind">${opt([["entry", "รายการปกติ"], ["adjustment", "รายการปรับปรุง"]], "entry", { blank: null })}</select></div>
        <div><label>จำนวนเงิน (บาท)</label><input class="wo-in" type="number" step="0.01" name="amount" required></div>
        <div class="full"><label>หมายเหตุ (จำเป็นสำหรับรายการปรับปรุง)</label><input class="wo-in" name="note" maxlength="2000"></div>
        <div class="full"><label>ลิงก์เอกสารประกอบ (รายงานรายได้/ใบแจ้งหนี้)</label><input class="wo-in" name="url" placeholder="https://drive.google.com/..."></div>
        <div class="full"><button class="wo-btn" type="submit">บันทึก (ส่งให้ผู้รับรอง)</button></div></form>`, { center: true });
    const form = $("#rvf", m.el);
    form.addEventListener("submit", async (ev) => { ev.preventDefault(); if (await submitForm(form, (f) => WO.post("/workos/finance/revenue", f), "บันทึกแล้ว รอผู้รับรอง")) { m.close(); after(); } });
  }
  function cashForm(after) {
    const m = modal(`<h3>บันทึกยอดเงินสด</h3><div class="sub">ตาม bank statement / การกระทบยอด ณ วันตัดยอด</div>
      <form class="wo-form" id="cf"><div><label>ณ วันที่</label><input class="wo-in" type="date" name="as_of" required value="${today()}"></div>
        <div><label>ชื่อบัญชี (ไม่ใส่เลขบัญชี)</label><input class="wo-in" name="account" required maxlength="120" placeholder="บัญชีกระแสรายวันหลัก"></div>
        <div><label>ยอด (บาท)</label><input class="wo-in" type="number" step="0.01" name="amount" required></div><div></div>
        <div class="full"><label>ลิงก์ statement / reconciliation</label><input class="wo-in" name="url" placeholder="https://drive.google.com/..."></div>
        <div class="full"><label>หมายเหตุ</label><input class="wo-in" name="note" maxlength="2000"></div>
        <div class="full"><button class="wo-btn" type="submit">บันทึก (ส่งให้ผู้ตรวจ)</button></div></form>`, { center: true });
    const form = $("#cf", m.el);
    form.addEventListener("submit", async (ev) => { ev.preventDefault(); if (await submitForm(form, (f) => WO.post("/workos/finance/cash", f), "บันทึกแล้ว")) { m.close(); after(); } });
  }

  // ===========================================================================
  // Business Pipeline
  // ===========================================================================
  async function viewGroups(){
    view.innerHTML=head('กลุ่มสมาชิก','ข้อมูลปัจจุบันจากทะเบียนสมาชิกและบทบาทที่เชื่อมกับบัญชี',
      `<div class="wo-filters"><label>จังหวัดหลัก <select id="groupArea">${opt([...TH_PROVINCES,['none','ยังไม่ระบุจังหวัด']], '', {blank:'ทั่วประเทศ'})}</select></label>
      <label>ค้นหากลุ่ม <input type="search" id="groupQuery" placeholder="เช่น ร้านค้า หรือ โดรน"></label>
      <label><input type="checkbox" id="withMembers"> เฉพาะกลุ่มที่มีสมาชิก</label>
      <button class="wo-btn ghost" data-print>พิมพ์</button></div>`)+
      '<div id="groupTotals" class="wo-grid wo-cards"></div><div class="wo-card"><h2>จำนวนสมาชิกแยกตามกลุ่ม</h2><p>หนึ่งเลขสมาชิกอาจอยู่หลายกลุ่ม ยอดรวมด้านบนนับแต่ละเลขเพียงครั้งเดียว ไม่รวมบัญชีทดลองและบัญชีที่ปิดแล้ว</p><div id="groupRows"></div></div>';
    const box=$('#groupRows'), totals=$('#groupTotals');
    let dataset,revision=0;
    function paint(){
      if(!dataset||!box.isConnected)return;
      const q=$('#groupQuery').value.trim().toLowerCase();
      const rows=Object.entries(dataset.counts).filter(([code,x])=>
        (!$('#withMembers').checked||x.total>0)&&(dataset.labels[code]+' '+code).toLowerCase().includes(q));
      rows.sort(([a,x],[b,y])=>y.total-x.total||dataset.labels[a].localeCompare(dataset.labels[b],'th'));
      box.innerHTML=`<small>แสดง ${rows.length} จาก ${Object.keys(dataset.labels).length} กลุ่ม</small>
        <div class="wo-scroll"><table class="wo-table"><thead><tr><th>กลุ่มสมาชิก</th><th class="num">รวม</th><th class="num">บุคคล</th><th class="num">องค์กร</th><th class="num">ยืนยันแล้ว</th></tr></thead>
        <tbody>${rows.map(([code,x])=>`<tr><td>${esc(dataset.labels[code])}</td><td class="num"><b>${num(x.total)}</b></td><td class="num">${num(x.individual)}</td><td class="num">${num(x.organization)}</td><td class="num">${num(x.verified)}</td></tr>`).join('')}</tbody></table></div>`;
    }
    async function load(){
      const id=++revision;
      dataset=null;box.textContent='กำลังโหลด…';totals.textContent='';
      try{
        const d=await WO.get('/workos/member-groups?region='+encodeURIComponent($('#groupArea').value));
        if(id!==revision||!box.isConnected)return;
        dataset=d;
        totals.innerHTML=stat('รวมไม่ซ้ำ',num(d.total),'สมาชิกและบัญชี CEO')+stat('สมาชิก',num(d.members),'ไม่รวมบัญชี CEO')+
          stat('CEO จังหวัด',num(d.agents),'นับบัญชีตามทะเบียน')+stat('หลายกลุ่ม',num(d.multi),'อยู่ตั้งแต่ 2 กลุ่มขึ้นไป');
        paint();
      }catch(e){if(id===revision)box.textContent=errText(e);}
    }
    $('#groupArea').onchange=load;$('#groupQuery').oninput=paint;$('#withMembers').onchange=paint;
    await load();
  }

  async function viewPipeline() {
    const d = await WO.get("/workos/dashboard/pipeline");
    const c = d.cards;
    const maxN = Math.max(1, ...d.funnel.filter((f) => f.stage !== "lost").map((f) => f.count));
    view.innerHTML = head("Business Pipeline", "Lead → Meeting → Proposal → Agreement → Activation → Revenue (ฝ่าย 1)",
      `<div class="wo-filters">${d.can_create ? '<button class="wo-btn" id="dNew">+ เพิ่มดีล / Lead</button>' : ""}<button class="wo-btn ghost" data-print>พิมพ์ / PDF</button></div>`) + `
      <div class="wo-grid wo-cards">
        ${stat("ดีลที่เปิดอยู่", num(c.open), `สร้างปีนี้ ${num(c.created_this_year)}`)}
        ${stat("มูลค่าคาดการณ์ (ถ่วงน้ำหนัก)", baht(c.weighted_value), `มูลค่ารวม ${baht(c.pipeline_value)} × โอกาสตามขั้น`)}
        ${stat("ลงนาม MOU/สัญญาปีนี้", num(c.agreements_this_year), `เริ่มใช้งานจริง ${num(c.activated)}`)}
        ${stat("Win rate", c.win_rate == null ? "—" : `${num(c.win_rate, 1)}%`, "ลงนามแล้ว ÷ (ลงนาม + ไม่สำเร็จ)")}
        ${stat("ดีลไม่ขยับ", num(c.stale), `ไม่มีความเคลื่อนไหว > ${d.stale_days} วัน`, c.stale > 0)}
      </div>
      <div class="wo-grid wo-two">
        <div class="wo-card"><h2>Funnel <small>จำนวนดีล · มูลค่าถ่วงน้ำหนัก</small></h2>
          ${d.funnel.map((f) => `<div class="bar-row" title="${esc(`${STAGE_TH[f.stage]}: ${f.count} ดีล · มูลค่า ${bahtFull(f.value)} · ถ่วงน้ำหนัก ${bahtFull(f.weighted)}`)}"><div class="lbl">${esc(STAGE_TH[f.stage])}<small>${esc(STAGE_DESC[f.stage])}</small></div>
            <div class="bar-track">${f.count ? `<div class="bar-fill${f.stage === "lost" ? " muted" : ""}" style="width:${Math.min(100, (f.count / maxN) * 100)}%"></div>` : ""}</div><div class="bar-val">${num(f.count)}<small style="display:block;font-weight:400;font-size:11px;color:var(--wo-ink-3)">${baht(f.weighted)}</small></div></div>`).join("")}</div>
        <div class="wo-card"><h2>นัดถัดไป <small>เรียงตามวันที่</small></h2>
          ${d.upcoming.length ? `<ul class="wo-list">${d.upcoming.map((x) => `<li class="click" data-deal="${x.deal_id}"><div><div class="t">${esc(x.next_step || "—")}</div><div class="s">${esc(x.code)} ${esc(x.partner_name)} · ${esc(x.owner_name || "")}</div></div>
            <span class="chip${x.next_overdue ? " overdue" : ""}">${fmtD(x.next_step_date)}</span></li>`).join("")}</ul>` : '<div class="wo-empty">ยังไม่มีนัด</div>'}
          ${d.stale.length ? `<h4 style="margin:14px 0 6px;font-size:13px">ดีลที่ไม่ขยับ</h4><ul class="wo-list">${d.stale.map((x) => `<li class="click" data-deal="${x.deal_id}"><div><div class="t">${esc(x.code)} ${esc(x.name)}</div><div class="s">${esc(x.partner_name)} · ${esc(STAGE_TH[x.stage])} · เคลื่อนไหวล่าสุด ${fmtD(x.last_activity_at)}</div></div></li>`).join("")}</ul>` : ""}</div>
      </div>
      <div class="wo-card" style="margin-top:16px"><div class="wo-filters" style="margin-bottom:8px"><h2 style="margin:0;flex:1">ดีลทั้งหมด</h2>
        <label>กลุ่มสมาชิก / พันธมิตร <select id="dPartner">${opt(Object.entries(PARTNER_TH), "", {blank:"ทุกกลุ่ม"})}</select></label>
        <label>ขั้น <select id="dStage">${opt(Object.entries(STAGE_TH), "", { blank: "ทุกขั้น" })}</select></label><label><input type="checkbox" id="dMine"> เฉพาะของฉัน</label><input id="dQ" placeholder="ค้นหาชื่อ/พันธมิตร"></div><div id="dList"></div></div>`;
    const load = async () => {
      const p = new URLSearchParams();
      if($('#dPartner').value)p.set('partner_type',$('#dPartner').value);
      if ($("#dStage").value) p.set("stage", $("#dStage").value);
      if ($("#dMine").checked) p.set("mine", "1");
      if ($("#dQ").value.trim()) p.set("q", $("#dQ").value.trim());
      const list = await WO.get(`/workos/deals?${p}`);
      $("#dList").innerHTML = list.length ? `<div class="wo-scroll"><table class="wo-table"><thead><tr><th>ดีล</th><th>พันธมิตร</th><th>ขั้น</th><th class="num">มูลค่า/ปี</th><th class="num">ถ่วงน้ำหนัก</th><th>เจ้าของ</th><th>นัดถัดไป</th></tr></thead><tbody>
        ${list.map((x) => `<tr class="click" data-deal="${x.deal_id}"><td><b>${esc(x.name)}</b><div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(x.code)}${x.revenue_source_th ? ` · ${esc(x.revenue_source_th)}` : ""}</div></td>
          <td>${esc(x.partner_name)}<div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(PARTNER_TH[x.partner_type])}</div></td>
          <td>${chip(x.stage === "lost" ? "cancelled" : ["agreement", "activation", "revenue"].includes(x.stage) ? "completed" : "in_progress", STAGE_TH[x.stage])}${x.stale ? ` ${chip("overdue", "ไม่ขยับ")}` : ""}</td>
          <td class="num">${baht(x.expected_value)}</td><td class="num">${baht(x.weighted_value)}<div style="font-size:11px;color:var(--wo-ink-3)">${x.probability_effective}%</div></td>
          <td>${esc(x.owner_name || "—")}</td><td>${x.next_step_date ? fmtD(x.next_step_date) : "—"}</td></tr>`).join("")}</tbody></table></div>` : '<div class="wo-empty">ยังไม่มีดีล</div>';
      $$("#dList [data-deal]").forEach((r) => r.addEventListener("click", () => openDeal(r.dataset.deal, viewPipeline)));
    };
    ["dStage", "dMine", "dPartner"].forEach((i) => $(`#${i}`).addEventListener("change", load));
    let tq; $("#dQ").addEventListener("input", () => { clearTimeout(tq); tq = setTimeout(load, 350); });
    $$(".wo-two [data-deal]").forEach((r) => r.addEventListener("click", () => openDeal(r.dataset.deal, viewPipeline)));
    const dn = $("#dNew"); if (dn) dn.addEventListener("click", () => dealForm({}, viewPipeline));
    bindPrint();
    await load();
  }
  async function openDeal(id, after) {
    let d;
    try { d = await WO.get(`/workos/deals/${id}`); } catch (x) { toast(errText(x), true); return; }
    const order = ["lead", "meeting", "proposal", "agreement", "activation", "revenue"];
    const next = order[order.indexOf(d.stage) + 1];
    const m = modal(`<h3>${esc(d.name)}</h3><div class="sub">${esc(d.code)} · ${esc(d.partner_name)} (${esc(PARTNER_TH[d.partner_type])})${d.contact_name ? ` · ผู้ติดต่อ ${esc(d.contact_name)}` : ""}</div>
      <div class="pipe-steps">${order.map((s) => `<span class="${s === d.stage ? "on" : order.indexOf(s) < order.indexOf(d.stage) ? "done" : ""}">${esc(STAGE_TH[s])}</span>`).join("")}${d.stage === "lost" ? '<span class="lost">✕ Lost</span>' : ""}</div>
      <dl class="wo-kv"><dt>เจ้าของดีล</dt><dd>${esc(d.owner_name || "—")}</dd><dt>มูลค่า/ปี</dt><dd>${baht(d.expected_value)} · โอกาส ${d.probability_effective}% → ${baht(d.weighted_value)}</dd>
        ${d.revenue_source_th ? `<dt>แหล่งรายได้</dt><dd>${esc(d.revenue_source_th)}</dd>` : ""}${d.expected_close ? `<dt>คาดว่าจะปิด</dt><dd>${fmtD(d.expected_close)}</dd>` : ""}
        <dt>นัดถัดไป</dt><dd>${esc(d.next_step || "—")}${d.next_step_date ? ` · ${fmtD(d.next_step_date)}` : ""}</dd>
        ${d.agreement_signed_on ? `<dt>ลงนาม</dt><dd>${fmtD(d.agreement_signed_on)}</dd>` : ""}${d.activated_on ? `<dt>เริ่มใช้งาน</dt><dd>${fmtD(d.activated_on)}</dd>` : ""}
        ${d.lost_reason ? `<dt>เหตุผลที่ไม่สำเร็จ</dt><dd>${esc(d.lost_reason)}</dd>` : ""}</dl>
      ${d.can.edit ? `<div class="wo-actions" style="margin-top:14px">${next && d.stage !== "lost" ? `<button class="wo-btn" data-to="${next}">ไปขั้น ${esc(STAGE_TH[next])} →</button>` : ""}
        ${d.stage !== "lost" && d.stage !== "revenue" ? '<button class="wo-btn danger" data-to="lost">ไม่สำเร็จ</button>' : ""}${d.stage === "lost" ? '<button class="wo-btn ghost" data-to="lead">เปิดใหม่</button>' : ""}
        <button class="wo-btn ghost" id="dEdit">แก้ไข</button></div>
      <div id="stageExtra"></div>
      <h4>บันทึกการติดต่อ</h4><form id="actForm" class="wo-form"><div><label>ประเภท</label><select class="wo-in" name="kind">${opt([["meeting", "ประชุม"], ["call", "โทร"], ["email", "อีเมล"], ["visit", "ลงพื้นที่"], ["note", "บันทึก"]], "meeting", { blank: null })}</select></div>
        <div><label>วันที่</label><input class="wo-in" type="date" name="occurred_on" value="${today()}"></div>
        <div class="full"><textarea class="wo-in" name="note" required minlength="2" placeholder="คุยอะไร ผลเป็นอย่างไร"></textarea></div>
        <div><label>นัดถัดไป</label><input class="wo-in" name="next_step" maxlength="500" value="${esc(d.next_step || "")}"></div><div><label>วันที่นัด</label><input class="wo-in" type="date" name="next_step_date" value="${ds(d.next_step_date)}"></div>
        <div class="full"><button class="wo-btn ghost" type="submit">บันทึก</button></div></form>` : ""}
      ${evidenceBlock(d.evidence, d.can.edit)}
      <h4>ประวัติ</h4><ul class="wo-timeline">${d.activities.map((a) => `<li><b>${esc(a.author_name)}</b> ${a.kind === "stage" ? `${a.stage_from ? `${esc(STAGE_TH[a.stage_from])} → ` : ""}${esc(STAGE_TH[a.stage_to])}` : esc({ meeting: "ประชุม", call: "โทร", email: "อีเมล", visit: "ลงพื้นที่", note: "บันทึก" }[a.kind])}${a.occurred_on ? ` · ${fmtD(a.occurred_on)}` : ""}${a.note ? `<div>${esc(a.note)}</div>` : ""}<div class="s">${fmtDT(a.created_at)}</div></li>`).join("")}</ul>`);
    const refresh = async () => { m.close(); if (after) await after(); openDeal(id, after); };
    $$("[data-to]", m.el).forEach((b) => b.addEventListener("click", () => {
      const to = b.dataset.to;
      const need = [];
      if (["agreement", "activation", "revenue"].includes(to) && !d.agreement_signed_on) need.push(["agreement_signed_on", "วันที่ลงนาม MOU/สัญญา", "date"]);
      if (["activation", "revenue"].includes(to) && !d.activated_on) need.push(["activated_on", "วันที่เริ่มใช้งานจริง", "date"]);
      if (to === "lost") need.push(["lost_reason", "เหตุผลที่ไม่สำเร็จ", "text"]);
      const box = $("#stageExtra", m.el);
      box.innerHTML = `<form id="stf" class="wo-form" style="margin-top:10px">${need.map(([k, l, ty]) => `<div class="${ty === "text" ? "full" : ""}"><label>${esc(l)} *</label><input class="wo-in" type="${ty}" name="${k}" required ${ty === "text" ? 'minlength="3"' : `value="${today()}"`}></div>`).join("")}
        <div class="full"><label>หมายเหตุ</label><input class="wo-in" name="note" maxlength="4000"></div><div class="full"><button class="wo-btn" type="submit">ยืนยันเปลี่ยนเป็น ${esc(STAGE_TH[to])}</button></div></form>`;
      const f = $("#stf", m.el);
      f.addEventListener("submit", async (ev) => { ev.preventDefault(); if (await submitForm(f, (x) => WO.post(`/workos/deals/${id}/stage`, { ...x, to }), "เปลี่ยนขั้นแล้ว")) refresh(); });
    }));
    const ed = $("#dEdit", m.el); if (ed) ed.addEventListener("click", () => { m.close(); dealForm(d, after); });
    const af = $("#actForm", m.el);
    if (af) af.addEventListener("submit", async (ev) => { ev.preventDefault(); if (await submitForm(af, (f) => WO.post(`/workos/deals/${id}/activities`, f), "บันทึกแล้ว")) refresh(); });
    bindEvidence(m, `/workos/deals/${id}/evidence`, refresh);
  }
  async function dealForm(d, after) {
    const editing = Boolean(d.deal_id);
    const projects = await WO.get("/workos/projects").catch(() => []);
    const m = modal(`<h3>${editing ? "แก้ไขดีล" : "เพิ่มดีล / Lead"}</h3><div class="sub">มูลค่าคาดการณ์ต่อปี × โอกาสตามขั้น (Lead 10% · Meeting 20% · Proposal 40% · Agreement 70% · Activation 90%) — ปรับเองได้</div>
      <form class="wo-form" id="df2">
        <div class="full"><label>ชื่อดีล / โอกาส *</label><input class="wo-in" name="name" required minlength="2" maxlength="300" value="${esc(d.name || "")}"></div>
        <div><label>พันธมิตร / ลูกค้า *</label><input class="wo-in" name="partner_name" required minlength="2" maxlength="200" value="${esc(d.partner_name || "")}"></div>
        <div><label>กลุ่มสมาชิก / พันธมิตร</label><select class="wo-in" name="partner_type">${opt(Object.entries(PARTNER_TH), d.partner_type || "cooperative", { blank: null })}</select></div>
        <div><label>ผู้ติดต่อ</label><input class="wo-in" name="contact_name" maxlength="200" value="${esc(d.contact_name || "")}"></div>
        <div><label>เจ้าของดีล</label><select class="wo-in" name="owner_id">${peopleOpts(d.owner_id || st.me.user.user_id)}</select></div>
        <div><label>มูลค่าคาดการณ์/ปี (บาท)</label><input class="wo-in" type="number" min="0" step="1" name="expected_value" value="${d.expected_value == null ? "" : esc(d.expected_value)}"></div>
        <div><label>โอกาส (%) — ว่าง = ตามขั้น</label><input class="wo-in" type="number" min="0" max="100" name="probability" value="${d.probability == null ? "" : esc(d.probability)}"></div>
        <div><label>แหล่งรายได้</label><select class="wo-in" name="revenue_source">${opt(Object.entries(REV_TH), d.revenue_source)}</select></div>
        <div><label>โครงการที่เกี่ยวข้อง</label><select class="wo-in" name="project_id">${opt(projects.map((p) => [p.project_id, `${p.code} ${p.name}`]), d.project_id)}</select></div>
        <div><label>คาดว่าจะปิด</label><input class="wo-in" type="date" name="expected_close" value="${ds(d.expected_close)}"></div><div></div>
        <div><label>นัดถัดไป</label><input class="wo-in" name="next_step" maxlength="500" value="${esc(d.next_step || "")}"></div><div><label>วันที่นัด</label><input class="wo-in" type="date" name="next_step_date" value="${ds(d.next_step_date)}"></div>
        <div class="full"><button class="wo-btn" type="submit">บันทึก</button></div></form>`, { center: true });
    const form = $("#df2", m.el);
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const r = await submitForm(form, (f) => (editing ? WO.patch(`/workos/deals/${d.deal_id}`, f) : WO.post("/workos/deals", f)), "บันทึกแล้ว");
      if (r) { m.close(); if (after) await after(); openDeal(r.deal_id, after); }
    });
  }

  // ===========================================================================
  // OKR
  // ===========================================================================
  async function viewOkr() {
    const year = st.period.slice(0, 4);
    const q = `${year}-Q${Math.floor((Number(st.period.slice(5, 7)) - 1) / 3) + 1}`;
    st.okrPeriod = st.okrPeriod || q;
    const list = await WO.get(`/workos/objectives?period=${st.okrPeriod}`);
    const canDefine = st.me.can.manage_all || st.me.user.role === "director";
    const pOpts = [`${year}`, `${year}-Q1`, `${year}-Q2`, `${year}-Q3`, `${year}-Q4`, `${Number(year) + 1}`, `${Number(year) + 1}-Q1`];
    view.innerHTML = head("KPI & OKR", "Objective (เป้าหมายเชิงคุณภาพ) → Key Results (KPI ที่วัดได้และมีผู้อนุมัติ)",
      `<div class="wo-tabs"><a href="#kpi">KPI</a><a href="#kpi/okr" class="on">OKR</a></div>
       <div class="wo-filters"><label>รอบ <select id="oPer">${pOpts.map((p) => `<option${p === st.okrPeriod ? " selected" : ""}>${p}</option>`).join("")}</select></label>${canDefine ? '<button class="wo-btn" id="oNew">+ ตั้ง Objective</button>' : ""}</div>`) + `
      <div class="wo-note" style="margin-bottom:14px">ความคืบหน้า Objective = ค่าเฉลี่ยถ่วงน้ำหนักของ Key Results จากผล KPI ที่<b>อนุมัติแล้ว</b>ล่าสุดในรอบ (แต่ละ KR แสดงไม่เกิน 100%) · ใช้ติดตามทิศทาง ไม่ใช่คะแนนประเมินบุคคลเพียงอย่างเดียว</div>
      ${list.map((o) => `<div class="wo-card" style="margin-bottom:14px"><h2>${esc(o.title)} <small>${esc({ company: "องค์กร", department: o.department_name || "ฝ่าย", individual: o.owner_name || "รายบุคคล" }[o.level])} · ${esc(o.period)} · ${esc({ active: "กำลังดำเนินการ", achieved: "สำเร็จ", missed: "ไม่ถึงเป้า", dropped: "ยกเลิก" }[o.status])}</small></h2>
        ${barRows([{ label: "ความคืบหน้ารวม", sub: o.owner_name ? `เจ้าของ ${o.owner_name}` : "", value: o.progress, na: o.key_results.length ? "ยังไม่มีผลที่อนุมัติ" : "ยังไม่มี Key Result" }], "")}
        ${o.description ? `<p style="color:var(--wo-ink-2);font-size:13px">${esc(o.description)}</p>` : ""}
        <div class="wo-scroll"><table class="wo-table"><thead><tr><th>Key Result (KPI)</th><th>เจ้าของ</th><th class="num">เป้า</th><th class="num">จริง</th><th class="num">Achievement</th><th>รอบล่าสุด</th><th></th></tr></thead><tbody>
          ${o.key_results.map((k) => `<tr><td><b>${esc(k.code)}</b> ${esc(k.name)}<div style="font-size:11px;color:var(--wo-ink-3)">${esc(k.unit)} · น้ำหนัก ${num(k.weight, 1)}</div></td><td>${esc(k.owner_name || "—")}</td>
            <td class="num">${num(k.target, 2)}</td><td class="num">${num(k.actual, 2)}</td><td class="num">${k.achievement == null ? "—" : pct(k.achievement)}</td><td>${esc(k.latest_period || "—")}</td>
            <td>${o.can.edit ? `<button class="wo-btn sm ghost" data-krdel="${o.objective_id}|${k.kpi_id}">เอาออก</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="7" class="wo-empty">ยังไม่มี Key Result — เพิ่ม KPI ที่วัดผลของ Objective นี้</td></tr>'}
        </tbody></table></div>
        ${o.can.edit ? `<div class="wo-actions" style="margin-top:8px"><button class="wo-btn sm ghost" data-kradd="${o.objective_id}">+ เพิ่ม Key Result</button><button class="wo-btn sm ghost" data-oedit="${o.objective_id}">แก้ไข/อัปเดตสถานะ</button></div>` : ""}</div>`).join("") || '<div class="wo-card wo-empty">ยังไม่มี Objective ในรอบนี้</div>'}`;
    $("#oPer").addEventListener("change", (e) => { st.okrPeriod = e.target.value; viewOkr(); });
    const on = $("#oNew"); if (on) on.addEventListener("click", () => objectiveForm({ period: st.okrPeriod }, viewOkr));
    $$("[data-oedit]").forEach((b) => b.addEventListener("click", () => objectiveForm(list.find((o) => o.objective_id === b.dataset.oedit), viewOkr)));
    $$("[data-krdel]").forEach((b) => b.addEventListener("click", async () => {
      const [oid, kid] = b.dataset.krdel.split("|");
      try { await WO.del(`/workos/objectives/${oid}/key-results/${kid}`); viewOkr(); } catch (e) { toast(errText(e), true); }
    }));
    $$("[data-kradd]").forEach((b) => b.addEventListener("click", async () => {
      const kp = await WO.get(`/workos/kpis?period=${st.period}`);
      const m = modal(`<h3>เพิ่ม Key Result</h3><div class="sub">เลือก KPI ที่มีอยู่ (ต้องกำหนด KPI ก่อนในแท็บ KPI)</div>
        <form class="wo-form" id="krf"><div class="full"><select class="wo-in" name="kpi_id" required>${opt(kp.kpis.filter((k) => k.can.define).map((k) => [k.kpi_id, `${k.code} ${k.name}`]), null, { blank: "— เลือก KPI —" })}</select></div>
        <div class="full"><button class="wo-btn" type="submit">เพิ่ม</button></div></form>`, { center: true });
      const f = $("#krf", m.el);
      f.addEventListener("submit", async (ev) => { ev.preventDefault(); if (await submitForm(f, (x) => WO.post(`/workos/objectives/${b.dataset.kradd}/key-results`, x), "เพิ่มแล้ว")) { m.close(); viewOkr(); } });
    }));
    bindPrint();
  }
  function objectiveForm(o, after) {
    const editing = Boolean(o.objective_id);
    const year = (o.period || st.period).slice(0, 4);
    const m = modal(`<h3>${editing ? "แก้ไข Objective" : "ตั้ง Objective"}</h3><div class="sub">Objective = สิ่งที่อยากให้เกิด · วัดผลด้วย KPI ที่ผูกเป็น Key Results</div>
      <form class="wo-form" id="of"><div class="full"><label>Objective *</label><input class="wo-in" name="title" required minlength="2" maxlength="300" value="${esc(o.title || "")}"></div>
        <div><label>ระดับ</label><select class="wo-in" name="level">${opt([["department", "ฝ่าย"], ["individual", "รายบุคคล"], ...(st.me.can.manage_all ? [["company", "องค์กร"]] : [])], o.level || "department", { blank: null })}</select></div>
        <div><label>รอบ</label><select class="wo-in" name="period">${[`${year}`, `${year}-Q1`, `${year}-Q2`, `${year}-Q3`, `${year}-Q4`, `${Number(year) + 1}`].map((p) => `<option${p === o.period ? " selected" : ""}>${p}</option>`).join("")}</select></div>
        <div><label>ฝ่าย</label><select class="wo-in" name="department_id">${deptOpts(o.department_id || st.me.user.department_id, "— ระดับองค์กร —")}</select></div>
        <div><label>เจ้าของ</label><select class="wo-in" name="owner_id">${peopleOpts(o.owner_id)}</select></div>
        ${editing ? `<div class="full"><label>สถานะ</label><select class="wo-in" name="status">${opt([["active", "กำลังดำเนินการ"], ["achieved", "สำเร็จ"], ["missed", "ไม่ถึงเป้า"], ["dropped", "ยกเลิก"]], o.status, { blank: null })}</select></div>` : ""}
        <div class="full"><label>คำอธิบาย</label><textarea class="wo-in" name="description" maxlength="2000">${esc(o.description || "")}</textarea></div>
        <div class="full"><button class="wo-btn" type="submit">บันทึก</button></div></form>`, { center: true });
    const f = $("#of", m.el);
    f.addEventListener("submit", async (ev) => { ev.preventDefault(); if (await submitForm(f, (x) => (editing ? WO.patch(`/workos/objectives/${o.objective_id}`, x) : WO.post("/workos/objectives", x)), "บันทึกแล้ว")) { m.close(); after(); } });
  }

  // ===========================================================================
  // ตั้งค่าแจ้งเตือน (Administration)
  // ===========================================================================
  async function adminNotifications(body) {
    const d = await WO.get("/workos/admin/settings");
    const s = d.settings;
    body.innerHTML = `<div class="wo-card"><h2>การแจ้งเตือน <small>Spec §11</small></h2>
      <div class="wo-note${d.email_configured ? "" : " warn"}" style="margin-bottom:12px">${d.email_configured ? "ส่งอีเมลสรุปทุก 5 นาทีแล้ว (ผู้ใช้ปิดรับของตนเองได้)" : "ยังไม่ได้ตั้งค่าอีเมล (SMTP_HOST ฯลฯ ใน Render) — ตอนนี้แจ้งเตือนเฉพาะในระบบ (กระดิ่ง)"}</div>
      <form id="sf" class="wo-form">
        <div><label>แจ้งใกล้ครบกำหนดล่วงหน้า (วัน)</label><input class="wo-in" type="number" min="0" max="30" name="due_soon_days" value="${esc(s.due_soon_days)}"></div>
        <div><label>เตือนผู้ตรวจรับเมื่อค้างเกิน (วัน)</label><input class="wo-in" type="number" min="1" max="30" name="review_reminder_days" value="${esc(s.review_reminder_days)}"></div>
        <div><label>เรื่องรอตัดสินใจที่ไม่มีกำหนด เตือน CEO เมื่อค้างเกิน (วัน)</label><input class="wo-in" type="number" min="1" max="90" name="decision_sla_days" value="${esc(s.decision_sla_days)}"></div>
        <div><label>ดีลไม่ขยับเกิน (วัน)</label><input class="wo-in" type="number" min="3" max="180" name="deal_stale_days" value="${esc(s.deal_stale_days)}"></div>
        <div class="full wo-actions"><button class="wo-btn" type="submit">บันทึก</button><button class="wo-btn ghost" type="button" id="runNow">ตรวจและส่งแจ้งเตือนตอนนี้</button></div></form>
      <h4>งานตั้งเวลา</h4><ul class="wo-list">${d.jobs.map((j) => `<li><div><div class="t">${esc(j.name)}</div><div class="s">ทุก ${num(j.every_seconds / 60)} นาที · สำเร็จล่าสุด ${fmtDT(j.last_ok_at)}${j.last_error ? ` · ผิดพลาด: ${esc(j.last_error.message)}` : ""}</div></div></li>`).join("") || '<li class="wo-empty">งานตั้งเวลาไม่ได้เปิดบนเครื่องนี้ (RUN_SCHEDULED_JOBS)</li>'}</ul></div>`;
    const f = $("#sf");
    f.addEventListener("submit", async (e) => { e.preventDefault(); await submitForm(f, (x) => WO.put("/workos/admin/settings", x), "บันทึกแล้ว"); });
    $("#runNow").addEventListener("click", async () => {
      try {
        const r = await WO.post("/workos/admin/notifications/run", {});
        const n = r.created ? Object.values(r.created).reduce((a, x) => a + x, 0) : 0;
        toast(r.status === "ran" ? `สร้างแจ้งเตือนใหม่ ${n} รายการ · ส่งอีเมล ${r.emails_sent}` : "มีอีกเครื่องกำลังตรวจอยู่ ลองใหม่ภายหลัง"); refreshBell();
      } catch (e) { toast(errText(e), true); }
    });
  }

  function bindPrint() {
    $$("[data-print]").forEach((b) => b.addEventListener("click", () => window.print()));
  }

  // ===========================================================================
  // Phase 3 — Management Brief · Business Analytics · รายงานมาตรฐาน · นิยามตัวชี้วัด
  // ===========================================================================
  const SEV_LABEL = { critical: "เร่งด่วน", warning: "ติดตาม", info: "ข้อมูล", good: "ผลงานเด่น" };
  Object.assign(ERR, { metric_unavailable: "คำนวณตัวชี้วัดจากระบบไม่ได้ในขณะนี้", unknown_organization: "ไม่พบองค์กรรหัสนี้ในแพลตฟอร์ม", invalid_period: "รอบเวลาไม่ถูกต้อง" });
  /** รายการ Brief (สีสถานะ + ไอคอน + คำ ไม่ใช้สีอย่างเดียว) */
  function briefList(items, limit = 8) {
    if (!items.length) return '<div class="wo-empty">ไม่มีประเด็นที่ต้องติดตามจากข้อมูลในระบบ</div>';
    return `<ul class="wo-list wo-brief">${items.slice(0, limit).map((b) => `<li${b.link ? ` class="click" data-go="${esc(b.link)}"` : ""}><div><span class="chip sev-${esc(b.severity)}">${esc(SEV_LABEL[b.severity])}</span>
      <span class="s">${esc(b.area)}</span><div class="t" style="font-weight:500">${esc(b.text)}</div></div></li>`).join("")}</ul>
      ${items.length > limit ? `<div class="s" style="font-size:12px;color:var(--wo-ink-3);margin-top:6px">และอีก ${items.length - limit} รายการ — ดูทั้งหมดใน CEO Weekly Brief (เมนูรายงาน)</div>` : ""}`;
  }
  function bindBrief() { $$("[data-go]").forEach((li) => li.addEventListener("click", () => { location.hash = li.dataset.go; })); }
  async function loadBrief(el, q) {
    try {
      const d = await WO.get(`/workos/dashboard/brief?${q}`);
      el.innerHTML = `<h2>Management Brief <small>${esc(d.headline)} · สรุปจากกฎในระบบ ไม่ใช้ AI</small></h2>${briefList(d.items)}`;
      bindBrief();
    } catch (e) { el.innerHTML = `<h2>Management Brief</h2><div class="wo-empty">${esc(errText(e))}</div>`; }
  }

  /** กราฟแท่งชุดเดียว (สีเดียว) + ป้ายค่าเฉพาะแท่งล่าสุด + tooltip ทุกแท่ง */
  function barChart(points, { unit = "", fmt = (v) => num(v, 0), forecast = [], label = "" } = {}) {
    const all = [...points, ...forecast.map((f) => ({ ...f, fc: true }))];
    const max = Math.max(1, ...all.map((p) => Number(p.value) || 0));
    const W0 = 560; const H0 = 170; const pad = 6; const bw = (W0 - pad) / all.length;
    const bars = all.map((p, i) => {
      const v = Number(p.value) || 0; const h = p.value == null ? 0 : Math.max(2, (v / max) * (H0 - 40));
      const x = pad + i * bw + 3; const y = H0 - 20 - h;
      return `${p.value == null ? `<text x="${x + (bw - 6) / 2}" y="${H0 - 24}" text-anchor="middle" class="na">–</text>` : `<rect x="${x}" y="${y}" width="${bw - 6}" height="${h}" rx="3" class="${p.fc ? "fc" : "bar"}"><title>${esc(`${p.period}: ${fmt(p.value)} ${unit}${p.fc ? " (คาดการณ์ถ่วงน้ำหนัก)" : ""}`)}</title></rect>`}
        <text x="${x + (bw - 6) / 2}" y="${H0 - 6}" text-anchor="middle">${esc(p.period.slice(5))}</text>
        ${i === points.length - 1 && p.value != null ? `<text x="${x + (bw - 6) / 2}" y="${y - 4}" text-anchor="middle" class="tot">${esc(fmt(p.value))}</text>` : ""}`;
    }).join("");
    return `<svg class="tl chart" viewBox="0 0 ${W0} ${H0}" role="img" aria-label="${esc(label)}"><line class="grid" x1="0" x2="${W0}" y1="${H0 - 20}" y2="${H0 - 20}"/>${bars}</svg>`;
  }
  const growth = (v) => (v == null ? "—" : `${v > 0 ? "▲ +" : v < 0 ? "▼ " : ""}${num(v, 1)}%`);

  async function viewAnalytics() {
    const d = await WO.get(`/workos/dashboard/analytics?period=${st.period}`);
    const s = d.series;
    const pts = (k) => s[k].map((x) => ({ period: x.period, value: x.value }));
    const last = (k) => s[k][s[k].length - 1].value;
    const k1000 = (v) => (v == null ? "—" : Number(v) >= 1e6 ? `${num(v / 1e6, 2)}M` : `${num(v / 1000, 0)}k`);
    const gr = d.growth;
    const cmp = (v) => `${esc(gr.basis)} เทียบ ${esc(gr.against)} ${growth(v)}`;
    const partialNote = gr.partial ? ` · เดือนนี้ข้อมูลถึง ${fmtD(gr.as_of)}` : "";
    const noForecast = d.pipeline_forecast.every((x) => !x.weighted);
    view.innerHTML = head("Business & Revenue Analytics", "แนวโน้ม 12 เดือนจากข้อมูลจริงของแพลตฟอร์มและรายได้ที่รับรองแล้ว",
      `<div class="wo-filters">${periodSelect()}<button class="wo-btn ghost" data-print>พิมพ์ / PDF</button></div>`) + `
      <div class="wo-note warn" style="margin-bottom:14px">GMV และ Active ใช้<b>นิยามตั้งต้น</b>: ${esc(d.definitions.filter((x) => ["platform.gmv", "platform.coops_active"].includes(x.key)).map((x) => `${x.label} = ${x.definition}`).join(" · "))}
        · นับธุรกรรม: ${esc(d.config.metric_gmv_flows.map((f) => d.flows[f]).join(", "))}${d.config.metric_exclude_orgs.length ? ` · ตัดองค์กรทดสอบ ${d.config.metric_exclude_orgs.length} แห่ง` : " · ยังไม่ได้ตัดองค์กรทดสอบ"}
        ${st.me.user.is_admin ? ' · <a href="#admin/metrics">ปรับนิยาม</a>' : ""}</div>
      <div class="wo-grid wo-cards">
        ${stat("GMV เดือนนี้", baht(last("platform.gmv")), `${cmp(gr.gmv_mom)}${partialNote}`)}
        ${stat("สหกรณ์ที่ใช้งานจริง", num(last("platform.coops_active")), `${cmp(gr.coops_mom)}${partialNote}`)}
        ${stat("เกษตรกรที่ใช้งานจริง", num(last("platform.farmers_active")), `มีธุรกรรมสำเร็จในเดือน${partialNote}`)}
        ${stat("รายได้ที่รับรอง (เดือนนี้)", baht(d.revenue_by_month[11].amount), cmp(gr.revenue_mom))}
        ${stat("รายได้ต่อสหกรณ์ Active", baht(d.unit_economics[11].revenue_per_active_coop), "รายได้รับรอง ÷ สหกรณ์ที่ใช้งานจริง")}
      </div>
      <div class="wo-grid wo-two">
        <div class="wo-card"><h2>GMV รายเดือน <small>บาท · นิยามตั้งต้น</small></h2>${barChart(pts("platform.gmv"), { unit: "บาท", fmt: k1000, label: "GMV รายเดือน 12 เดือน" })}
          <details><summary class="s" style="font-size:12px;cursor:pointer">ส่วนประกอบ GMV ตามประเภทธุรกรรม</summary><div class="wo-scroll"><table class="wo-table"><thead><tr><th>เดือน</th>${d.config.metric_gmv_flows.map((f) => `<th class="num">${esc(d.flows[f])}</th>`).join("")}</tr></thead><tbody>
            ${s["platform.gmv"].map((x) => `<tr><td>${esc(x.period)}</td>${d.config.metric_gmv_flows.map((f) => `<td class="num">${x.detail ? baht(x.detail[f]) : "—"}</td>`).join("")}</tr>`).join("")}</tbody></table></div></details></div>
        <div class="wo-card"><h2>รายได้ที่รับรอง + คาดการณ์จาก Pipeline <small>แท่งจาง = มูลค่าดีลถ่วงน้ำหนักตามวันคาดว่าจะปิด (6 เดือนหน้า)</small></h2>
          <div class="legend"><span><i style="background:#257de0"></i>รายได้รับรองแล้ว</span><span><i class="fc-sw"></i>คาดการณ์จาก Pipeline (ไม่ใช่รายได้)</span></div>
          ${barChart(d.revenue_by_month.map((x) => ({ period: x.period, value: x.amount })), { unit: "บาท", fmt: k1000, forecast: d.pipeline_forecast.map((x) => ({ period: x.period, value: x.weighted })), label: "รายได้ที่รับรอง 12 เดือนและคาดการณ์จาก pipeline 6 เดือน" })}
          ${noForecast ? '<div class="wo-note" style="margin-top:8px">ยังไม่มีคาดการณ์ — ใส่ "คาดว่าจะปิด" และมูลค่าในดีลที่เมนู Business Pipeline</div>' : ""}</div>
        <div class="wo-card"><h2>สหกรณ์ที่ใช้งานจริง <small>แห่ง/เดือน</small></h2>${barChart(pts("platform.coops_active"), { unit: "แห่ง", label: "สหกรณ์ที่ใช้งานจริงรายเดือน" })}</div>
        <div class="wo-card"><h2>เกษตรกรที่ใช้งานจริง <small>คน/เดือน</small></h2>${barChart(pts("platform.farmers_active"), { unit: "คน", label: "เกษตรกรที่ใช้งานจริงรายเดือน" })}</div>
        <div class="wo-card"><h2>น้ำนมดิบที่รับซื้อ <small>กก./เดือน</small></h2>${barChart(pts("platform.milk_kg"), { unit: "กก.", fmt: k1000, label: "น้ำนมดิบรายเดือน" })}</div>
        <div class="wo-card"><h2>ตารางข้อมูล <small>ใช้ตรวจสอบตัวเลขในกราฟ</small></h2><div class="wo-scroll"><table class="wo-table"><thead><tr><th>เดือน</th><th class="num">GMV</th><th class="num">สหกรณ์ Active</th><th class="num">เกษตรกร Active</th><th class="num">สหกรณ์ใหม่</th><th class="num">รายได้รับรอง</th><th class="num">MOU ลงนาม</th></tr></thead><tbody>
          ${d.months.map((p, i) => `<tr><td style="white-space:nowrap">${esc(p)}</td><td class="num">${baht(s["platform.gmv"][i].value)}</td><td class="num">${num(s["platform.coops_active"][i].value)}</td><td class="num">${num(s["platform.farmers_active"][i].value)}</td>
            <td class="num">${num(s["platform.coops_new"][i].value)}</td><td class="num">${baht(d.revenue_by_month[i].amount)}</td><td class="num">${num((d.agreements[i] || {}).agreements)}</td></tr>`).join("")}</tbody></table></div></div>
      </div>`;
    bindPeriod(viewAnalytics); bindPrint();
  }

  async function viewReports() {
    const o = await WO.get("/workos/reports/options");
    const TYPE_DESC = {
      "ceo-weekly": "ผลงานเด่น KPI ต่ำกว่าเป้า งานล่าช้า ความเสี่ยง เรื่องรอตัดสินใจ + Management Brief (ส่งอีเมลอัตโนมัติเช้าวันจันทร์ถ้าตั้งค่าอีเมล)",
      "department-monthly": "KPI ฝ่าย งานส่งมอบ อัตราเสร็จตรงเวลา ประเด็นปัญหา แผนเดือนถัดไป งบของฝ่าย",
      "project-status": "Schedule (milestone) งบ/ค่าใช้จ่าย ขอบเขตงาน ความเสี่ยง และหลักฐาน",
      "employee-performance": "KPI ที่รับผิดชอบ ผลจริง งาน feedback จากผู้ตรวจรับ — เปิดได้เฉพาะเจ้าตัว ผอ.ฝ่าย และกรรมการผู้จัดการ",
      "finance-monthly": "Budget vs Actual เงินสด สถานะเบิกจ่าย เอกสารค้าง รายได้ตามแหล่ง",
    };
    const field = (t) => ({
      "ceo-weekly": `<div><label>สัปดาห์ที่สิ้นสุดวันที่</label><input class="wo-in" type="date" name="date" value="${today()}"></div>`,
      "department-monthly": `<div><label>ฝ่าย</label><select class="wo-in" name="department_id">${opt(o.departments.map((d) => [d.department_id, d.name]), (o.departments.find((d) => d.department_id === st.me.user.department_id) || o.departments[0] || {}).department_id, { blank: null })}</select></div>
        <div><label>เดือน</label><select class="wo-in" name="period">${periods().map((p) => `<option value="${p.v}"${p.v === st.period ? " selected" : ""}>${esc(p.l)}</option>`).join("")}</select></div>`,
      "project-status": `<div class="full"><label>โครงการ</label><select class="wo-in" name="project_id">${opt(o.projects.map((p) => [p.project_id, `${p.code} ${p.name}`]), (o.projects[0] || {}).project_id, { blank: null })}</select></div>`,
      "employee-performance": `<div><label>บุคลากร</label><select class="wo-in" name="user_id">${opt(o.people.map((p) => [p.user_id, p.display_name]), st.me.user.user_id, { blank: null })}</select></div>
        <div><label>ช่วง</label><select class="wo-in" name="period">${(() => { const y = st.period.slice(0, 4); return [st.period, `${y}-Q1`, `${y}-Q2`, `${y}-Q3`, `${y}-Q4`].map((p) => `<option${p === st.period ? " selected" : ""}>${p}</option>`).join(""); })()}</select></div>`,
      "finance-monthly": `<div><label>เดือน</label><select class="wo-in" name="period">${periods().map((p) => `<option value="${p.v}"${p.v === st.period ? " selected" : ""}>${esc(p.l)}</option>`).join("")}</select></div>`,
    })[t];
    view.innerHTML = head("รายงานมาตรฐาน", "PDF สำหรับอ่าน/ส่งต่อ · Excel สำหรับวิเคราะห์ต่อ · ทุกฉบับระบุช่วงเวลา ตัวกรอง วันที่สร้าง และผู้สร้าง (Spec §14, AC-09)") + `
      <div class="wo-grid wo-two">${o.types.map((t) => `<div class="wo-card"><h2>${esc(t.title)}</h2><p style="color:var(--wo-ink-2);font-size:13px;margin-top:-6px">${esc(TYPE_DESC[t.type])}</p>
        <form class="wo-form" data-rep="${t.type}">${field(t.type)}<div class="full wo-actions"><button class="wo-btn" type="submit" data-fmt="pdf">ดาวน์โหลด PDF</button><button class="wo-btn ghost" type="submit" data-fmt="xlsx">ดาวน์โหลด Excel</button></div></form></div>`).join("")}</div>
      ${o.recent.length ? `<div class="wo-card" style="margin-top:16px"><h2>ประวัติการออกรายงาน</h2><ul class="wo-list">${o.recent.map((r) => `<li><div><div class="t">${esc(r.report_type)} · ${esc(r.format.toUpperCase())}</div><div class="s">${esc(r.generated_by || "ระบบ (อัตโนมัติ)")} · ${fmtDT(r.generated_at)} · ${esc(JSON.stringify(r.params || {}))}</div></div></li>`).join("")}</ul></div>` : ""}`;
    $$("[data-rep]").forEach((form) => {
      let fmt = "pdf";
      $$("[data-fmt]", form).forEach((b) => b.addEventListener("click", () => { fmt = b.dataset.fmt; }));
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const p = new URLSearchParams(Object.entries(formData(form)).filter(([, v]) => v));
        const btns = $$("button", form); btns.forEach((b) => { b.disabled = true; });
        try { await WO.download(`/workos/reports/${form.dataset.rep}/${fmt}?${p}`, `agrolink-${form.dataset.rep}-${today()}.${fmt}`); toast("สร้างรายงานแล้ว"); } catch (x) { toast(errText(x), true); } finally { btns.forEach((b) => { b.disabled = false; }); }
      });
    });
  }

  async function adminMetrics(body) {
    const d = await WO.get("/workos/admin/metric-settings");
    const c = d.config;
    const box = (name, f, list) => `<label style="display:flex;gap:6px;align-items:center;font-size:13px;color:var(--wo-ink)"><input type="checkbox" name="${name}" value="${f}" ${list.includes(f) ? "checked" : ""}> ${esc(d.flows[f])}</label>`;
    body.innerHTML = `<div class="wo-card"><h2>นิยามตัวชี้วัดจากแพลตฟอร์ม <small>Spec §7 — ต้องให้ผู้บริหารยืนยัน</small></h2>
      <div class="wo-note warn" style="margin-bottom:12px">ค่าที่ตั้งไว้เป็นนิยามตั้งต้น ทุกหน้าจะแสดงป้าย "นิยามตั้งต้น" กำกับ · การเปลี่ยนนิยามบันทึกใน Audit Log และคำนวณ KPI อัตโนมัติที่ยังไม่ส่ง/อนุมัติใหม่ทันที (ผลที่อนุมัติแล้วไม่เปลี่ยน)</div>
      <form id="mf" class="wo-form">
        <div><label>GMV นับธุรกรรมสำเร็จประเภท</label>${Object.keys(d.flows).map((f) => box("gmv", f, c.metric_gmv_flows)).join("")}</div>
        <div><label>"ใช้งานจริง (Active)" นับเมื่อมีธุรกรรม</label>${Object.keys(d.flows).filter((f) => f !== "produce").map((f) => box("act", f, c.metric_active_flows)).join("")}</div>
        <div class="full"><label>องค์กรทดสอบ/สาธิตที่ต้องตัดออก (รหัส org_id คั่นด้วยบรรทัดใหม่)</label><textarea class="wo-in" name="exclude" rows="4" placeholder="ไม่มี">${esc(c.metric_exclude_orgs.join("\n"))}</textarea>
          ${d.excluded.length ? `<div class="s" style="font-size:12px;color:var(--wo-ink-3)">${d.excluded.map((o) => `${esc(o.org_name)} (${esc(o.org_type)})`).join(" · ")}</div>` : ""}</div>
        <div class="full"><label style="display:flex;gap:6px;align-items:center;font-size:13px;color:var(--wo-ink)"><input type="checkbox" name="weekly" ${d.weekly_brief_enabled ? "checked" : ""}> ส่ง CEO Weekly Brief (PDF) ทางอีเมลทุกเช้าวันจันทร์ ${d.email_configured ? "" : "— ยังไม่ได้ตั้งค่าอีเมล (SMTP)"}${d.weekly_brief_last ? ` · ส่งล่าสุดสัปดาห์ ${esc(d.weekly_brief_last)}` : ""}</label></div>
        <div class="full wo-actions"><button class="wo-btn" type="submit">บันทึกนิยาม</button><button class="wo-btn ghost" type="button" id="mRefresh">คำนวณ KPI อัตโนมัติตอนนี้</button></div></form></div>`;
    const f = $("#mf");
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const body2 = {
        metric_gmv_flows: $$('[name="gmv"]:checked', f).map((x) => x.value), metric_active_flows: $$('[name="act"]:checked', f).map((x) => x.value),
        metric_exclude_orgs: $('[name="exclude"]', f).value.split(/[\s,]+/).filter(Boolean), weekly_brief_enabled: $('[name="weekly"]', f).checked,
      };
      try { const r = await WO.put("/workos/admin/metric-settings", body2); toast(`บันทึกแล้ว · คำนวณ KPI ใหม่ ${r.refreshed} รายการ`); adminMetrics(body); } catch (x) {
        const b = x.body || {}; toast(`${errText(x)}${b.org_ids ? `: ${b.org_ids.join(", ")}` : ""}`, true);
      }
    });
    $("#mRefresh").addEventListener("click", async () => { try { const r = await WO.post("/workos/admin/metrics/refresh", {}); toast(r.status === "ran" ? `คำนวณแล้ว ${r.refreshed} รายการ` : "มีอีกเครื่องกำลังคำนวณอยู่"); } catch (x) { toast(errText(x), true); } });
  }

  // ===========================================================================
  // ผลรายจังหวัด (Provincial Portal ระยะ 3) — ตัวแทน KPI เป้า · อ่านอย่างเดียว
  // ===========================================================================
  let provOnly = true;
  async function viewProvinces() {
    const nowP = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 7);
    const per = st.period > nowP ? nowP : st.period;
    const d = await WO.get(`/workos/dashboard/provinces?period=${per}`);
    if (d.status !== "live") { view.innerHTML = head("Provinces", "ผลรายจังหวัดของตัวแทน AgroLink") + '<div class="wo-empty">ยังไม่ได้รัน grant_provincial_agent_p4.sql</div>'; return; }
    const M = Object.fromEntries(d.metrics.map((m) => [m.key, m]));
    const keys = ["new_orgs", "new_farmers", "active_orgs", "gmv", "fee_revenue", "activations", "agent_share"];
    const rows = d.rows.filter((r) => !provOnly || r.status || Object.keys(r.target).length);
    const val = (k, v) => (M[k].unit === "บาท" ? baht(v) : num(v));
    const pct = (p) => (p == null ? "" : `<div class="s" style="font-weight:700;color:${p >= 100 ? "#15803d" : p >= 70 ? "#a16207" : "#b42318"}">${num(p, 1)}%</div>`);
    view.innerHTML = head("Provinces", `ผลรายจังหวัดของตัวแทน AgroLink · รอบ ${per}${per !== st.period ? " (เดือนอนาคตแสดงเดือนปัจจุบัน)" : ""}`,
      `<div class="wo-filters">${periodSelect()}<label><input type="checkbox" id="provOnly"${provOnly ? " checked" : ""}> เฉพาะจังหวัดที่มีตัวแทน/มีเป้า</label><button class="wo-btn ghost" data-print>พิมพ์ / PDF</button></div>`) + `
      <div class="wo-grid wo-cards">
        ${stat("จังหวัดที่มีตัวแทน", `${num(d.summary.provinces_with_agent)} / 77`, "นำร่อง ใช้งาน หรือระงับชั่วคราว")}
        ${stat("ถึงเป้าทุกตัวชี้วัด", `${num(d.summary.provinces_on_target)} / ${num(d.summary.provinces_targeted)}`, "จากจังหวัดที่ส่วนกลางตั้งเป้า")}
        ${stat("GMV ทุกจังหวัด", baht(d.totals.gmv), "นับที่จังหวัดของผู้ขาย · นิยามเดียวกับ Analytics")}
        ${stat("ค่าธรรมเนียมที่ได้รับ", baht(d.totals.fee_revenue), `ส่วนแบ่งตัวแทน ${baht(d.totals.agent_share)}`)}
      </div>
      <div class="wo-card"><h2>เทียบผลรายจังหวัด <small>ผลจริง · เป้า · % ความสำเร็จ</small></h2><div class="wo-scroll"><table class="wo-table" id="provTable">
        <thead><tr><th>จังหวัด</th><th>ตัวแทน</th>${keys.map((k) => `<th class="num" title="${esc(M[k].def)}">${esc(M[k].th)}</th>`).join("")}</tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${esc(r.province_name_th)}<div class="s">${esc(r.region_th)}</div></td><td>${r.agent_name ? esc(r.agent_name) : "—"}</td>
          ${keys.map((k) => `<td class="num">${val(k, r.actual[k])}${r.target[k] != null ? `<div class="s">เป้า ${val(k, r.target[k])}</div>` : ""}${pct(r.achievement[k])}</td>`).join("")}</tr>`).join("")
          || `<tr><td colspan="${keys.length + 2}" class="wo-empty">ยังไม่มีจังหวัดที่มีตัวแทนหรือมีเป้า</td></tr>`}</tbody></table></div>
        <p class="s" style="margin-top:8px">${d.metrics.map((m) => `<b>${esc(m.th)}</b>: ${esc(m.def)}`).join(" · ")} · ตั้งเป้าที่พอร์ทัลผู้ดูแลระบบ → ตัวแทนจังหวัด</p></div>`;
    bindPeriod(viewProvinces);
    $("#provOnly").addEventListener("change", (e) => { provOnly = e.target.checked; viewProvinces(); });
  }

  // ===========================================================================
  // เมนูและการนำทาง
  // ===========================================================================
  function nav() {
    const c = st.me.can; const u = st.me.user;
    const items = [
      c.see_all && ["overview", "Overview"],
      c.see_all && ["pmo", "PMO Control"],
      (c.see_all || u.role === "director") && ["dept", "Departments"],
      (u.is_admin || ['ceo','pmo'].includes(u.role)) && ['feedback','เสียงสมาชิกและ CEO จังหวัด'],
      (u.is_admin || ['ceo','pmo','finance'].includes(u.role)) && ['cost','ต้นทุนจังหวัดและภาษี'],
      ["me", "My Workspace"],
      ["work", "Projects & Tasks"],
      ["kpi", "KPI & OKR"],
      c.see_all && ["analytics", "Business Analytics"],
      c.see_all && ["provinces", "Provinces"],
      c.see_all && ["members","กลุ่มสมาชิก"],
      c.pipeline && ["pipeline", "Business Pipeline"],
      ["finance", c.finance_view ? "Finance & Budget" : "เบิกจ่าย"],
      ["reports", "รายงาน"],
      (u.is_admin || c.audit) && ["admin", "Administration"],
    ].filter(Boolean);
    const cur = (location.hash.slice(1).split(/[/?]/)[0]) || "";
    const alias = { task: "work", project: "work", expense: "finance", deal: "pipeline" };
    const on = alias[cur] || cur;
    $("#nav").innerHTML = items.map(([k, l]) => `<a href="#${k}" class="${on === k ? "on" : ""}">${esc(l)}</a>`).join("");
    $("#sideUser").textContent = `${u.display_name} · ${u.department_name || ROLE_TH[u.role]}`;
  }

  async function route() {
    const h = location.hash.slice(1);
    const [path] = h.split("?");
    const parts = path.split("/");
    const c = st.me.can; const u = st.me.user;
    const home = c.see_all ? "overview" : u.role === "director" ? "dept" : "me";
    const page = parts[0] || home;
    if (!parts[0]) { history.replaceState(null, "", `#${home}`); }
    nav();
    view.innerHTML = '<div class="wo-empty">กำลังโหลด…</div>';
    try {
      if (page === "overview" && c.see_all) await viewOverview();
      else if (page==='members'&&c.see_all) await viewGroups();
      else if (page === "pmo"  && c.see_all) await viewPmo();
      else if (page === "dept") await viewDept(parts[1]);
      else if (page === "work") await viewWork(parts[1]);
      else if (page === "kpi") await (parts[1] === "okr" ? viewOkr() : viewKpi());
      else if (page === "finance") await viewFinance(parts[1]);
      else if (page === "analytics" && c.see_all) await viewAnalytics();
      else if (page === "provinces" && c.see_all) await viewProvinces();
      else if (page === "reports") await viewReports();
      else if (page === "pipeline" && c.pipeline) await viewPipeline();
      else if (page === "task" && parts[1]) { await viewWork(); history.replaceState(null, "", "#work"); openTask(parts[1], () => viewWork()); }
      else if (page === "project" && parts[1]) { await viewWork("projects"); history.replaceState(null, "", "#work/projects"); openProject(parts[1], () => viewWork("projects")); }
      else if (page === "expense" && parts[1]) { await viewFinance("expenses"); openExpense(parts[1], () => viewFinance("expenses")); }
      else if (page === "deal" && parts[1]) { await viewPipeline(); history.replaceState(null, "", "#pipeline"); openDeal(parts[1], viewPipeline); }
      else if (page==='cost' && (u.is_admin || ['ceo','pmo','finance'].includes(u.role))) {
        const panel=document.createElement('div');view.replaceChildren(panel);
        await window.AgroCost(panel,true,WO);
      }
      else if (page==='feedback' && (u.is_admin || ['ceo','pmo'].includes(u.role))) {
        const panel=document.createElement('div');view.replaceChildren(panel);
        await window.AgroFeedback(panel,'hq',WO);
      }
      else if (page === "admin" && (u.is_admin || c.audit)) await viewAdmin(parts[1] || (u.is_admin ? "users" : "audit"));
      else await viewMe();
    } catch (e) {
      view.innerHTML = `<div class="wo-card"><h2>โหลดข้อมูลไม่สำเร็จ</h2><p>${esc(errText(e))}</p></div>`;
    }
  }

  async function init() {
    if (!WO.session()) { window.location.href = "index.html"; return; }
    $("#logoutBtn").addEventListener("click", WO.logout);
    try { st.me = await WO.get("/workos/me"); } catch (e) { view.innerHTML = `<div class="wo-card"><h2>เข้าสู่ระบบไม่สำเร็จ</h2><p>${esc(errText(e))}</p><p><a href="index.html">กลับไปหน้าเข้าสู่ระบบ</a></p></div>`; return; }
    st.period = st.me.period;
    Object.assign(PARTNER_TH,st.me.member_groups||{});
    $("#bellBtn").addEventListener("click", () => openBell().catch((e) => toast(errText(e), true)));
    refreshBell();
    setInterval(() => { if (document.visibilityState === "visible") refreshBell(); }, 60000);
    window.addEventListener("hashchange", route);
    route();
  }
  init();
})();
