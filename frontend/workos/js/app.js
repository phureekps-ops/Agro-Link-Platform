/**
 * AgroLink WorkOS — หน้าเว็บ (ตาม AgroLink_WorkOS_Dashboard_Wireframes + Developer Specification v1.0)
 *
 *   #overview     Executive Overview (CEO/Board/PMO/ผู้ช่วย CEO)
 *   #pmo          PMO Control Tower
 *   #dept/<id>    Department Performance
 *   #me           My Workspace (ทุกคน)
 *   #work         Projects & Tasks · #kpi  KPI & OKR · #admin  Administration
 *   #pipeline / #finance  Phase 2 (แสดงสิ่งที่ต้องเตรียม)
 *
 * ไม่มีตัวเลขสมมติ: ข้อมูลที่ยังไม่เชื่อม (รายได้ GMV) แสดงสถานะ "ยังไม่เชื่อมข้อมูล" ตาม Spec §12 Data freshness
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
      <div class="wo-who"><b>${new Date().toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}</b><br>${esc(u.display_name)} · ${esc(ROLE_TH[u.role] || u.role)}</div></div>${extra}`;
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
      `<div class="wo-filters">${periodSelect()}</div>`) + `
      <div class="wo-grid wo-cards">
        ${stat("Revenue MTD", "฿—", fresh(c.revenue.status, c.revenue.note))}
        ${stat("สหกรณ์ในแพลตฟอร์ม (ผ่าน KYB)", num(c.cooperatives.value), fresh(c.cooperatives.status, "นิยาม Active ต้องยืนยัน"))}
        ${stat("เกษตรกรที่ลงทะเบียน", num(c.farmers.value), fresh(c.farmers.status, "นิยาม Active ต้องยืนยัน"))}
        ${stat("GMV MTD", "฿—", fresh(c.gmv.status, "ต้องยืนยันนิยาม GMV"))}
        ${stat("Projects On Track", `${num(c.projects.on_track)} / ${num(c.projects.active)}`, fresh("live", "จากทะเบียนโครงการ"))}
      </div>
      <div class="wo-grid wo-two">
        <div class="wo-card"><h2>Revenue Trend by Source <small>${fresh("not_connected", "ยังไม่เชื่อมข้อมูลบัญชี")}</small></h2>
          <div class="wo-note">กราฟรายได้รายเดือนแยก 8 แหล่ง (Transaction Fee, Membership, SaaS, Advertising, Data &amp; AI Analytics, Carbon Credit, Value-Added Services, International Services)
          จะแสดงเมื่อเชื่อมระบบบัญชีใน Phase 2 — ไม่แสดงตัวเลขสมมติ</div></div>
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
        <button class="wo-btn ghost" id="exportCsv">ส่งออกงานทั้งหมด (Excel/CSV)</button></div>`) + `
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
       <button class="wo-btn ghost" id="askHelp">ขอการสนับสนุน / เสนอเรื่อง</button></div>`) + `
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
      </div>`;
    $("#fDept").addEventListener("change", (e) => { location.hash = `#dept/${e.target.value}`; });
    bindPeriod(() => viewDept(deptId));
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
      `<div class="wo-filters">${periodSelect()}${canDefine ? '<button class="wo-btn" id="newKpi">+ กำหนด KPI</button>' : ""}</div>`) + `
      <div class="wo-note" style="margin-bottom:14px">Achievement: มากยิ่งดี = จริง ÷ เป้า × 100 · น้อยยิ่งดี = เป้า ÷ จริง × 100 (จริง = 0 ถือว่า 100%) · แสดงไม่เกิน 100% แต่เก็บค่าจริงไว้ ·
        ผลที่ส่งแล้วต้องได้รับอนุมัติก่อนนับในภาพรวม (KPI ฝ่าย: PMO/CEO อนุมัติ · KPI รายบุคคล: ผอ.ฝ่าย) · ห้ามอนุมัติผลที่ตนเองส่ง</div>
      <div class="wo-card"><div class="wo-scroll"><table class="wo-table"><thead><tr><th>KPI</th><th>ระดับ / ฝ่าย</th><th>เจ้าของ</th><th class="num">เป้า</th><th class="num">จริง</th><th class="num">Achievement</th><th>สถานะ</th><th></th></tr></thead><tbody>
      ${d.kpis.map((k) => `<tr><td><b>${esc(k.code)}</b> ${esc(k.name)}<div style="font-size:11.5px;color:var(--wo-ink-3)" title="${esc(k.formula)}">${esc(k.unit)} · ${k.direction === "lower" ? "น้อยยิ่งดี" : "มากยิ่งดี"} · ${k.frequency === "quarterly" ? "รายไตรมาส" : "รายเดือน"} · v${k.version}${k.source ? ` · ${esc(k.source)}` : ""}</div></td>
        <td>${esc({ company: "องค์กร", department: "ฝ่าย", individual: "รายบุคคล" }[k.level])}<div style="font-size:11.5px;color:var(--wo-ink-3)">${esc(k.department_name || "")}</div></td>
        <td>${esc(k.owner_name || "—")}</td><td class="num">${num(k.target, 2)}</td><td class="num">${num(k.actual, 2)}</td>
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

  function kpiForm(k, after) {
    const editing = Boolean(k.kpi_id);
    const m = modal(`<h3>${editing ? "นิยาม KPI" : "กำหนด KPI ใหม่"}</h3><div class="sub">ทุก KPI ต้องมี สูตร หน่วย ทิศทาง แหล่งข้อมูล ความถี่ และผู้อนุมัติ (Spec §7) · แก้สูตร/หน่วย/ทิศทาง = version ใหม่</div>
      <form class="wo-form" id="kf">
        <div><label>รหัส *</label><input class="wo-in" name="code" required pattern="[A-Za-z0-9-]{2,24}" value="${esc(k.code || "")}" ${editing ? "readonly" : ""}></div>
        <div><label>ระดับ</label><select class="wo-in" name="level">${opt([["department", "ฝ่าย"], ["individual", "รายบุคคล"], ...(st.me.can.manage_all ? [["company", "องค์กร"]] : [])], k.level || "department", { blank: null })}</select></div>
        <div class="full"><label>ชื่อ KPI *</label><input class="wo-in" name="name" required minlength="2" maxlength="200" value="${esc(k.name || "")}"></div>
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
        <div><label>ผลจริง</label><input class="wo-in" type="number" step="any" name="actual" value="${k.actual == null ? "" : esc(k.actual)}"></div>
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
  // Phase 2 (ยังไม่เปิด) — บอกตรง ๆ ว่าต้องเตรียมอะไร
  // ===========================================================================
  function viewSoon(kind) {
    const info = {
      pipeline: ["Business Pipeline", "Lead → Meeting → Proposal → Agreement → Activation → Revenue (ฝ่าย 1)",
        ["นิยาม Qualified lead และขั้นตอน pipeline ที่ใช้จริง", "ระบบ CRM ที่ใช้อยู่ (หรือใช้โมดูลนี้เป็น CRM)", "ทะเบียน MOU และพันธมิตรที่เริ่มทำธุรกรรม"]],
      finance: ["Finance & Budget", "Budget vs Actual • Cash flow • Purchase request • เอกสารเบิกจ่าย (ฝ่าย 4)",
        ["ผังบัญชี (chart of accounts) และ mapping กับโครงการ", "ระบบบัญชีที่ใช้และวิธีส่งข้อมูล (API หรือไฟล์นำเข้าที่มีผู้รับรอง)", "อำนาจอนุมัติวงเงิน (Delegation of Authority) และสิทธิ์ดูข้อมูลเงินเดือน"]],
    }[kind];
    view.innerHTML = `${head(info[0], info[1])}<div class="wo-card"><h2>อยู่ใน Phase 2 (เดือน 3–4)</h2>
      <p>ส่วนนี้ยังไม่เปิดใช้ เพื่อไม่แสดงตัวเลขที่ยังไม่ผ่านการรับรอง ต้องยืนยันข้อมูลต่อไปนี้ก่อนพัฒนา:</p>
      <ul>${info[2].map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`;
  }

  // ===========================================================================
  // Administration
  // ===========================================================================
  async function viewAdmin(tab) {
    const t = tab || "users";
    const tabs = `<div class="wo-tabs"><a href="#admin/users" class="${t === "users" ? "on" : ""}">บุคลากรและสิทธิ์</a><a href="#admin/depts" class="${t === "depts" ? "on" : ""}">โครงสร้างองค์กร</a><a href="#admin/audit" class="${t === "audit" ? "on" : ""}">Audit Log</a></div>`;
    view.innerHTML = head("Administration", "ผู้ใช้ บทบาท สิทธิ์ โครงสร้างองค์กร และประวัติการแก้ไข", tabs) + '<div id="admBody"><div class="wo-empty">กำลังโหลด…</div></div>';
    const body = $("#admBody");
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
  // เมนูและการนำทาง
  // ===========================================================================
  function nav() {
    const c = st.me.can; const u = st.me.user;
    const items = [
      c.see_all && ["overview", "Overview"],
      c.see_all && ["pmo", "PMO Control"],
      (c.see_all || u.role === "director") && ["dept", "Departments"],
      ["me", "My Workspace"],
      ["work", "Projects & Tasks"],
      ["kpi", "KPI & OKR"],
      ["pipeline", "Business Pipeline", true],
      ["finance", "Finance", true],
      (u.is_admin || c.audit) && ["admin", "Administration"],
    ].filter(Boolean);
    const cur = (location.hash.slice(1).split(/[/?]/)[0]) || "";
    $("#nav").innerHTML = items.map(([k, l, soon]) => `<a href="#${k}" class="${cur === k ? "on" : ""}">${esc(l)}${soon ? '<span class="soon">Phase 2</span>' : ""}</a>`).join("");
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
      else if (page === "pmo" && c.see_all) await viewPmo();
      else if (page === "dept") await viewDept(parts[1]);
      else if (page === "work") await viewWork(parts[1]);
      else if (page === "kpi") await viewKpi();
      else if (page === "pipeline" || page === "finance") viewSoon(page);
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
    window.addEventListener("hashchange", route);
    route();
  }
  init();
})();
