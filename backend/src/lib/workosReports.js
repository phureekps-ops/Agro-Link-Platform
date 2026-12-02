/**
 * AgroLink WorkOS Phase 3 — รายงานมาตรฐาน 5 ฉบับ (Spec §14) เป็น PDF และ Excel
 *
 *   ceo-weekly            CEO Weekly Brief: ผลงานเด่น, KPI ต่ำกว่าเป้า, งานล่าช้า, ความเสี่ยง, เรื่องรอตัดสินใจ
 *   department-monthly    Department Monthly Report: KPI, deliverables, task completion, issues, next-month plan
 *   project-status        Project Status Report: schedule, budget, scope, risk, milestone, evidence
 *   employee-performance  Employee Performance Summary: KPI ที่ได้รับมอบหมาย, ผลจริง, feedback, หลักฐาน
 *   finance-monthly       Finance Monthly Report: budget vs actual, cash position, expense status, เอกสารค้าง
 *
 * ทุกฉบับระบุ ช่วงเวลา · ตัวกรอง · วันที่สร้าง · ผู้สร้าง · แหล่งข้อมูล (AC-09)
 * โครงรายงาน { title, subtitle, meta, summary: [[k, v]], brief: [insight], sections: [{ heading, columns, rows, note }] }
 */
const W = require('./workos');
const I = require('./workosInsights');
const M = require('./workosMetrics');
const { buildXlsx } = require('./xlsx');

const TYPES = ['ceo-weekly', 'department-monthly', 'project-status', 'employee-performance', 'finance-monthly'];
const TITLE = {
  'ceo-weekly': 'CEO Weekly Brief', 'department-monthly': 'Department Monthly Report', 'project-status': 'Project Status Report',
  'employee-performance': 'Employee Performance Summary', 'finance-monthly': 'Finance Monthly Report',
};
const STATUS_TH = { not_started: 'ยังไม่เริ่ม', in_progress: 'กำลังทำ', pending_review: 'รอตรวจรับ', changes_requested: 'ให้แก้ไข', completed: 'เสร็จแล้ว', on_hold: 'พักไว้', cancelled: 'ยกเลิก' };
const PROJ_TH = { planning: 'วางแผน', on_track: 'ตามแผน', at_risk: 'มีความเสี่ยง', delayed: 'ล่าช้า', on_hold: 'พักไว้', completed: 'เสร็จแล้ว', cancelled: 'ยกเลิก' };
const KPI_TH = { draft: 'ร่าง', submitted: 'รออนุมัติ', approved: 'อนุมัติแล้ว', rejected: 'ตีกลับ' };
const SEV_TH = { critical: 'วิกฤต', high: 'สูง', medium: 'ปานกลาง', low: 'ต่ำ' };
const EXP_TH = { draft: 'ร่าง', submitted: 'รออนุมัติ', approved: 'อนุมัติแล้ว รอจ่าย', rejected: 'ไม่อนุมัติ', paid: 'จ่ายแล้ว', cancelled: 'ยกเลิก', pending_import: 'รอรับรองไฟล์' };
const REV_TH = { transaction_fee: 'Transaction Fee', membership: 'Membership', saas: 'SaaS', advertising: 'Advertising', data_ai: 'Data & AI Analytics', carbon_credit: 'Carbon Credit', value_added: 'Value-Added Services', international: 'International Services' };
const { COST_TH } = I;
const THAI_MONTH = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const dstr = (d) => {
  if (!d) return '';
  if (d instanceof Date) return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return String(d).slice(0, 10);
};
const thDate = (d) => { const s = dstr(d); if (!s) return '—'; const [y, m, dd] = s.split('-').map(Number); return `${dd} ${THAI_MONTH[m - 1]} ${y + 543}`; };
const periodLabel = (p) => {
  if (/^\d{4}-\d{2}$/.test(p)) return `${THAI_MONTH[Number(p.slice(5)) - 1]} ${Number(p.slice(0, 4)) + 543}`;
  if (/^\d{4}-Q\d$/.test(p)) return `ไตรมาส ${p.slice(6)}/${Number(p.slice(0, 4)) + 543}`;
  return p;
};
const n2 = (v) => (v == null ? null : Math.round(Number(v) * 100) / 100);
const addDays = (s, k) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
const nextPeriod = (p) => { const d = new Date(`${p}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); };
const q = async (c, sql, params) => (await c.query(sql, params)).rows;

const COL = {
  task: [{ header: 'รหัส', width: 10 }, { header: 'งาน', width: 44 }, { header: 'ฝ่าย', width: 8 }, { header: 'ผู้รับผิดชอบ', width: 22 }, { header: 'กำหนดส่ง', width: 13 }, { header: 'สถานะ', width: 14 }],
  kpi: [{ header: 'KPI', width: 12 }, { header: 'ชื่อ', width: 38 }, { header: 'หน่วย', width: 9 }, { header: 'เป้า', width: 12, type: 'number' }, { header: 'จริง', width: 12, type: 'number' }, { header: 'Achievement %', width: 13, type: 'number' }, { header: 'สถานะ', width: 12 }, { header: 'แหล่งผลจริง', width: 12 }],
};
const kpiRow = (k) => [k.code, k.name, k.unit, n2(k.target), n2(k.actual), n2(k.achievement), KPI_TH[k.status] || 'ยังไม่ส่ง', k.actual_source === 'auto' ? 'ระบบคำนวณ' : (k.status ? 'กรอกเอง' : '')];
const taskRow = (t) => [t.code, t.title, t.dept, t.assignee || '—', thDate(t.due_date), `${STATUS_TH[t.status] || t.status}${t.overdue ? ' (เกินกำหนด)' : ''}`];
const TASK_SQL = `SELECT t.*, d.code AS dept, a.display_name AS assignee, r.display_name AS reviewer,
    (t.due_date IS NOT NULL AND t.status NOT IN ('completed', 'cancelled') AND t.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS overdue
  FROM workos.task t JOIN workos.department d ON d.department_id = t.department_id
  LEFT JOIN workos.app_user a ON a.user_id = t.assignee_id LEFT JOIN workos.app_user r ON r.user_id = t.reviewer_id`;

// ===========================================================================
// ตัวสร้างข้อมูลรายงาน
// ===========================================================================
async function ceoWeekly(c, { date }) {
  const end = date || W.bangkokToday();
  const start = addDays(end, -6);
  const period = end.slice(0, 7);
  const data = await I.gather(c, { period });
  const brief = I.build(data);
  const done = await q(c, `${TASK_SQL} WHERE t.status = 'completed' AND (t.completed_at AT TIME ZONE 'Asia/Bangkok')::date BETWEEN $1 AND $2 ORDER BY t.completed_at DESC LIMIT 50`, [start, end]);
  const kpis = await q(c, `SELECT k.code, k.name, k.unit, d.code AS dept, r.target, r.actual, r.achievement, r.status, r.actual_source FROM workos.kpi k
      LEFT JOIN workos.department d ON d.department_id = k.department_id LEFT JOIN workos.kpi_result r ON r.kpi_id = k.kpi_id AND r.period = $1
     WHERE k.active AND k.level <> 'individual' ORDER BY (r.status = 'approved' AND r.achievement < 100) DESC NULLS LAST, r.achievement NULLS LAST, k.code`, [period]);
  const overdue = await q(c, `${TASK_SQL} WHERE t.status NOT IN ('completed', 'cancelled') AND t.due_date < $1 ORDER BY t.due_date LIMIT 40`, [end]);
  const risks = await q(c, `SELECT r.*, o.display_name AS owner FROM workos.risk r LEFT JOIN workos.app_user o ON o.user_id = r.owner_id
     WHERE r.status <> 'closed' AND r.severity IN ('critical', 'high') ORDER BY CASE r.severity WHEN 'critical' THEN 0 ELSE 1 END, r.created_at`);
  const decisions = await q(c, `SELECT x.*, p.display_name AS proposer FROM workos.decision x JOIN workos.app_user p ON p.user_id = x.proposed_by WHERE x.status = 'pending' ORDER BY x.due_date NULLS LAST`);
  const cfg = await M.metricConfig(c);
  const gmv = await M.computeMetric(c, 'platform.gmv', period, null, cfg);
  const coops = await M.computeMetric(c, 'platform.coops_active', period, null, cfg);
  let revenue = null;
  try { revenue = Number((await q(c, `SELECT coalesce(sum(amount), 0) AS v FROM workos.revenue_entry WHERE status = 'certified' AND period = $1`, [period]))[0].v); } catch (e) { revenue = null; }
  return {
    title: TITLE['ceo-weekly'], subtitle: `สัปดาห์ ${thDate(start)} – ${thDate(end)}`,
    meta: { period: `${start} ถึง ${end} (KPI รอบ ${periodLabel(period)})`, filters: 'ทั้งบริษัท' },
    summary: [
      ['สรุป', I.headline(brief)],
      ['งานที่ปิดผ่านการตรวจรับในสัปดาห์', `${done.length} งาน`],
      ['งานเกินกำหนด ณ วันนี้', `${overdue.length} งาน`],
      ['ความเสี่ยงระดับสูง/วิกฤตที่เปิด', `${risks.length} รายการ`],
      ['เรื่องรอตัดสินใจ', `${decisions.length} เรื่อง`],
      ['รายได้ที่รับรอง (เดือนนี้)', revenue == null ? '—' : `${revenue.toLocaleString('en-US')} บาท`],
      ['GMV เดือนนี้ (นิยามตั้งต้น)', gmv.status === 'ok' ? `${Number(gmv.value).toLocaleString('en-US')} บาท` : 'คำนวณไม่ได้'],
      ['สหกรณ์ที่ใช้งานจริง (นิยามตั้งต้น)', coops.status === 'ok' ? `${coops.value} แห่ง` : 'คำนวณไม่ได้'],
    ],
    brief,
    sections: [
      { heading: 'ผลงานเด่น: งานที่ปิดในสัปดาห์', columns: [...COL.task.slice(0, 4), { header: 'ปิดเมื่อ', width: 13 }, { header: 'ผู้ตรวจรับ', width: 20 }], rows: done.map((t) => [t.code, t.title, t.dept, t.assignee, thDate(t.completed_at), t.reviewer]) },
      { heading: `KPI รอบ ${periodLabel(period)} (เรียงจากต่ำกว่าเป้า)`, columns: [{ header: 'ฝ่าย', width: 8 }, ...COL.kpi], rows: kpis.map((k) => [k.dept || 'องค์กร', ...kpiRow(k)]) },
      { heading: 'งานล่าช้า', columns: COL.task, rows: overdue.map(taskRow) },
      { heading: 'ความเสี่ยงระดับสูง/วิกฤต', columns: [{ header: 'เรื่อง', width: 40 }, { header: 'ระดับ', width: 9 }, { header: 'เจ้าของ', width: 20 }, { header: 'ผลกระทบ', width: 34 }, { header: 'แผนรับมือ', width: 34 }], rows: risks.map((r) => [r.title, SEV_TH[r.severity], r.owner, r.impact, r.mitigation]) },
      { heading: 'เรื่องรอตัดสินใจ', columns: [{ header: 'เรื่อง', width: 44 }, { header: 'เสนอโดย', width: 20 }, { header: 'ต้องการภายใน', width: 14 }, { header: 'ผลกระทบ', width: 40 }], rows: decisions.map((x) => [x.title, x.proposer, thDate(x.due_date), x.impact]) },
    ],
  };
}

async function departmentMonthly(c, { department_id: deptId, period }) {
  const r = W.periodRange(period);
  const d = (await q(c, `SELECT d.*, u.display_name AS director FROM workos.department d LEFT JOIN workos.app_user u ON u.user_id = d.director_user_id WHERE d.department_id = $1`, [deptId]))[0];
  const data = await I.gather(c, { period, departmentId: deptId });
  const brief = I.build(data);
  const kpis = await q(c, `SELECT k.code, k.name, k.unit, k.weight, r.target, r.actual, r.achievement, r.status, r.actual_source,
      (SELECT count(*)::int FROM workos.evidence e WHERE e.entity_type = 'kpi_result' AND e.entity_id = r.result_id) AS evidence
      FROM workos.kpi k LEFT JOIN workos.kpi_result r ON r.kpi_id = k.kpi_id AND r.period = $2 WHERE k.active AND k.department_id = $1 ORDER BY k.level, k.code`, [deptId, period]);
  const done = await q(c, `${TASK_SQL} WHERE t.department_id = $1 AND t.status = 'completed' AND (t.completed_at AT TIME ZONE 'Asia/Bangkok')::date BETWEEN $2 AND $3 ORDER BY t.completed_at`, [deptId, r.start, r.end]);
  const open = await q(c, `${TASK_SQL} WHERE t.department_id = $1 AND t.status NOT IN ('completed', 'cancelled') ORDER BY t.due_date NULLS LAST`, [deptId]);
  const nxt = W.periodRange(nextPeriod(period));
  const plan = open.filter((t) => t.due_date && dstr(t.due_date) >= nxt.start && dstr(t.due_date) <= nxt.end);
  const issues = await q(c, `SELECT r.*, o.display_name AS owner FROM workos.risk r LEFT JOIN workos.app_user o ON o.user_id = r.owner_id WHERE r.department_id = $1 AND r.status <> 'closed'`, [deptId]);
  const due = await q(c, `SELECT count(*)::int AS due, count(*) FILTER (WHERE status = 'completed' AND (completed_at AT TIME ZONE 'Asia/Bangkok')::date <= due_date)::int AS on_time
      FROM workos.task WHERE department_id = $1 AND status <> 'cancelled' AND due_date BETWEEN $2 AND $3`, [deptId, r.start, r.end]);
  let budgets = [];
  try {
    budgets = await q(c, `SELECT b.cost_category, b.approved_amount, p.code AS project,
        coalesce((SELECT sum(e.amount) FROM workos.expense e WHERE e.budget_id = b.budget_id AND e.status = 'paid'), 0) AS actual,
        coalesce((SELECT sum(e.amount) FROM workos.expense e WHERE e.budget_id = b.budget_id AND e.status = 'approved'), 0) AS committed
        FROM workos.budget b LEFT JOIN workos.project p ON p.project_id = b.project_id WHERE b.department_id = $1 AND b.fiscal_year = $2 AND b.status = 'approved'`, [deptId, Number(period.slice(0, 4))]);
  } catch (e) { budgets = []; }
  const approved = kpis.filter((k) => k.status === 'approved');
  const ach = W.weightedAchievement(approved.map((k) => ({ achievement: k.achievement, weight: k.weight })));
  const onTime = due[0].due ? Math.round((due[0].on_time / due[0].due) * 1000) / 10 : null;
  return {
    title: TITLE['department-monthly'], subtitle: `${d.name} · ${periodLabel(period)}`,
    meta: { period: `${r.start} ถึง ${r.end}`, filters: `ฝ่าย ${d.code}` },
    summary: [
      ['ผู้อำนวยการฝ่าย', d.director || '—'],
      ['KPI Achievement (ถ่วงน้ำหนัก ผลที่อนุมัติ)', ach == null ? '—' : `${ach}% (อนุมัติ ${approved.length}/${kpis.length} KPI)`],
      ['งานที่ส่งมอบผ่านการตรวจรับในเดือน', `${done.length} งาน`],
      ['งานเสร็จตรงเวลา (งานที่ครบกำหนดในเดือน)', onTime == null ? '—' : `${onTime}% (${due[0].on_time}/${due[0].due})`],
      ['งานค้าง / เกินกำหนด', `${open.length} / ${open.filter((t) => t.overdue).length} งาน`],
      ['ประเด็น/ความเสี่ยงที่เปิด', `${issues.length} รายการ`],
      ['สรุป', I.headline(brief)],
    ],
    brief,
    sections: [
      { heading: 'KPI ของฝ่าย', columns: [...COL.kpi, { header: 'หลักฐาน', width: 9, type: 'number' }], rows: kpis.map((k) => [...kpiRow(k), k.evidence]) },
      { heading: 'งานที่ส่งมอบในเดือน (Deliverables)', columns: [...COL.task.slice(0, 4), { header: 'ปิดเมื่อ', width: 13 }, { header: 'ตรงเวลา', width: 10 }], rows: done.map((t) => [t.code, t.title, t.dept, t.assignee, thDate(t.completed_at), t.due_date ? (dstr(new Date(new Date(t.completed_at).getTime() + 7 * 3600e3).toISOString()) <= dstr(t.due_date) ? 'ตรงเวลา' : 'ล่าช้า') : '—']) },
      { heading: 'งานค้างทั้งหมด', columns: COL.task, rows: open.map(taskRow) },
      { heading: 'ประเด็นปัญหา / ความเสี่ยง', columns: [{ header: 'เรื่อง', width: 40 }, { header: 'ประเภท', width: 10 }, { header: 'ระดับ', width: 9 }, { header: 'เจ้าของ', width: 20 }, { header: 'แผน', width: 40 }], rows: issues.map((x) => [x.title, x.type === 'issue' ? 'ประเด็น' : 'ความเสี่ยง', SEV_TH[x.severity], x.owner, x.mitigation]) },
      { heading: `แผนเดือนถัดไป (${periodLabel(nextPeriod(period))})`, columns: COL.task, rows: plan.map(taskRow), note: plan.length ? null : 'ยังไม่มีงานที่กำหนดส่งเดือนถัดไป' },
      ...(budgets.length ? [{ heading: `งบประมาณของฝ่าย ${Number(period.slice(0, 4)) + 543}`, columns: [{ header: 'หมวด', width: 18 }, { header: 'โครงการ', width: 12 }, { header: 'งบ', width: 15, type: 'money' }, { header: 'จ่ายจริง', width: 15, type: 'money' }, { header: 'รอจ่าย', width: 15, type: 'money' }, { header: 'ใช้ไป %', width: 10, type: 'number' }],
        rows: budgets.map((b) => [COST_TH[b.cost_category], b.project || '', n2(b.approved_amount), n2(b.actual), n2(b.committed), Number(b.approved_amount) ? n2(((Number(b.actual) + Number(b.committed)) / Number(b.approved_amount)) * 100) : null]) }] : []),
    ],
  };
}

async function projectStatus(c, { project_id: id }) {
  const p = (await q(c, `SELECT p.*, d.name AS dept, m.display_name AS manager, s.display_name AS sponsor FROM workos.project p
      LEFT JOIN workos.department d ON d.department_id = p.department_id LEFT JOIN workos.app_user m ON m.user_id = p.manager_id
      LEFT JOIN workos.app_user s ON s.user_id = p.sponsor_id WHERE p.project_id = $1`, [id]))[0];
  const ms = await q(c, `SELECT x.*, o.display_name AS owner FROM workos.milestone x LEFT JOIN workos.app_user o ON o.user_id = x.owner_id WHERE x.project_id = $1 ORDER BY x.planned_date`, [id]);
  const tasks = await q(c, `${TASK_SQL} WHERE t.project_id = $1 ORDER BY t.status = 'completed', t.due_date NULLS LAST`, [id]);
  const risks = await q(c, `SELECT r.*, o.display_name AS owner FROM workos.risk r LEFT JOIN workos.app_user o ON o.user_id = r.owner_id WHERE r.project_id = $1 ORDER BY r.status = 'closed', r.created_at`, [id]);
  const evidence = await q(c, `SELECT t.code, e.kind, coalesce(e.file_name, e.url) AS item, e.description, u.display_name AS who, e.created_at FROM workos.evidence e
      JOIN workos.task t ON e.entity_type = 'task' AND e.entity_id = t.task_id JOIN workos.app_user u ON u.user_id = e.uploaded_by WHERE t.project_id = $1 ORDER BY e.created_at`, [id]);
  let budget = { lines: [], expenses: [] };
  try {
    budget = {
      lines: await q(c, `SELECT b.fiscal_year, b.cost_category, b.approved_amount, b.status FROM workos.budget b WHERE b.project_id = $1 AND b.status IN ('approved', 'submitted')`, [id]),
      expenses: await q(c, `SELECT code, title, cost_category, amount, status, paid_on FROM workos.expense WHERE project_id = $1 AND status IN ('approved', 'paid', 'submitted') ORDER BY created_at`, [id]),
    };
  } catch (e) { /* phase 2 not applied */ }
  const today = W.bangkokToday();
  const bud = budget.lines.filter((b) => b.status === 'approved').reduce((a, b) => a + Number(b.approved_amount), 0);
  const spent = budget.expenses.filter((e) => e.status === 'paid').reduce((a, e) => a + Number(e.amount), 0);
  const committed = budget.expenses.filter((e) => e.status === 'approved').reduce((a, e) => a + Number(e.amount), 0);
  const doneT = tasks.filter((t) => t.status === 'completed').length;
  const live = tasks.filter((t) => t.status !== 'cancelled').length;
  return {
    title: TITLE['project-status'], subtitle: `${p.code} ${p.name}`,
    meta: { period: `${thDate(p.start_date)} – ${thDate(p.end_date)}`, filters: `โครงการ ${p.code}` },
    summary: [
      ['สถานะ', `${PROJ_TH[p.status]}${p.status_note ? ` — ${p.status_note}` : ''}`],
      ['ฝ่าย / ผู้จัดการ / ผู้สนับสนุน', `${p.dept || '—'} / ${p.manager || '—'} / ${p.sponsor || '—'}`],
      ['Schedule', `Milestone สำเร็จ ${ms.filter((m) => m.status === 'done').length}/${ms.filter((m) => m.status !== 'cancelled').length} · เลื่อนจากแผน ${ms.filter((m) => m.status !== 'done' && ((m.forecast_date && dstr(m.forecast_date) > dstr(m.planned_date)) || dstr(m.planned_date) < today)).length} รายการ`],
      ['Scope (งาน)', `เสร็จ ${doneT}/${live} งาน (${live ? Math.round((doneT / live) * 100) : 0}%) · เกินกำหนด ${tasks.filter((t) => t.overdue).length}`],
      ['Budget', bud ? `งบ ${bud.toLocaleString('en-US')} · จ่ายแล้ว ${spent.toLocaleString('en-US')} · รอจ่าย ${committed.toLocaleString('en-US')} บาท (ใช้ ${Math.round(((spent + committed) / bud) * 100)}%)` : `ไม่มีงบโครงการที่อนุมัติ · จ่ายแล้ว ${spent.toLocaleString('en-US')} บาท`],
      ['Risk', `เปิดอยู่ ${risks.filter((r) => r.status !== 'closed').length} รายการ (วิกฤต ${risks.filter((r) => r.status !== 'closed' && r.severity === 'critical').length})`],
    ],
    brief: [],
    sections: [
      { heading: 'Milestones', columns: [{ header: 'หลักไมล์', width: 34 }, { header: 'ผู้รับผิดชอบ', width: 20 }, { header: 'แผน', width: 13 }, { header: 'คาดการณ์', width: 13 }, { header: 'จริง', width: 13 }, { header: 'คลาดเคลื่อน (วัน)', width: 12, type: 'number' }, { header: 'สถานะ', width: 12 }],
        rows: ms.map((m) => [m.name, m.owner, thDate(m.planned_date), thDate(m.forecast_date), thDate(m.actual_date), W.daysBetween(dstr(m.planned_date), dstr(m.actual_date || m.forecast_date || m.planned_date)), { planned: 'ตามแผน', in_progress: 'กำลังทำ', done: 'สำเร็จ', cancelled: 'ยกเลิก' }[m.status]]) },
      { heading: 'งานในโครงการ', columns: [...COL.task, { header: 'ความคืบหน้า %', width: 12, type: 'number' }], rows: tasks.map((t) => [...taskRow(t), t.progress_pct]) },
      { heading: 'ความเสี่ยง / ประเด็น', columns: [{ header: 'เรื่อง', width: 40 }, { header: 'ระดับ', width: 9 }, { header: 'สถานะ', width: 11 }, { header: 'เจ้าของ', width: 20 }, { header: 'แผนรับมือ', width: 40 }], rows: risks.map((r) => [r.title, SEV_TH[r.severity], { open: 'เปิด', mitigating: 'กำลังแก้', escalated: 'ยกระดับ', closed: 'ปิด' }[r.status], r.owner, r.mitigation]) },
      { heading: 'ค่าใช้จ่ายของโครงการ', columns: [{ header: 'รหัส', width: 10 }, { header: 'รายการ', width: 40 }, { header: 'หมวด', width: 16 }, { header: 'จำนวนเงิน', width: 15, type: 'money' }, { header: 'สถานะ', width: 16 }, { header: 'จ่ายเมื่อ', width: 13 }], rows: budget.expenses.map((e) => [e.code, e.title, COST_TH[e.cost_category], n2(e.amount), EXP_TH[e.status], thDate(e.paid_on)]) },
      { heading: 'หลักฐานผลงาน', columns: [{ header: 'งาน', width: 10 }, { header: 'ประเภท', width: 8 }, { header: 'ไฟล์ / ลิงก์', width: 50 }, { header: 'คำอธิบาย', width: 30 }, { header: 'ผู้แนบ', width: 20 }, { header: 'วันที่', width: 13 }], rows: evidence.map((e) => [e.code, e.kind === 'file' ? 'ไฟล์' : 'ลิงก์', e.item, e.description, e.who, thDate(e.created_at)]) },
    ],
  };
}

async function employeePerformance(c, { user_id: uid, period }) {
  const r = W.periodRange(period);
  const u = (await q(c, `SELECT u.*, d.name AS dept FROM workos.app_user u LEFT JOIN workos.department d ON d.department_id = u.department_id WHERE u.user_id = $1`, [uid]))[0];
  const kpis = await q(c, `SELECT k.code, k.name, k.unit, x.period, x.target, x.actual, x.achievement, x.status, x.actual_source, x.review_note FROM workos.kpi k
      JOIN workos.kpi_result x ON x.kpi_id = k.kpi_id WHERE k.owner_id = $1 ORDER BY k.code, x.period`, [uid]);
  const inRange = kpis.filter((k) => { const pr = W.periodRange(k.period); return pr && pr.start >= r.start && pr.end <= r.end; });
  const tasks = await q(c, `${TASK_SQL} WHERE t.assignee_id = $1 AND (t.due_date BETWEEN $2 AND $3 OR (t.completed_at AT TIME ZONE 'Asia/Bangkok')::date BETWEEN $2 AND $3
      OR (t.status NOT IN ('completed', 'cancelled'))) ORDER BY t.due_date NULLS LAST`, [uid, r.start, r.end]);
  const feedback = await q(c, `SELECT t.code, t.title, x.review_result, x.note, a.display_name AS reviewer, x.created_at FROM workos.task_update x
      JOIN workos.task t ON t.task_id = x.task_id JOIN workos.app_user a ON a.user_id = x.author_id
     WHERE t.assignee_id = $1 AND x.kind = 'review' AND (x.created_at AT TIME ZONE 'Asia/Bangkok')::date BETWEEN $2 AND $3 ORDER BY x.created_at`, [uid, r.start, r.end]);
  const ev = (await q(c, `SELECT count(*)::int AS n FROM workos.evidence WHERE uploaded_by = $1 AND (created_at AT TIME ZONE 'Asia/Bangkok')::date BETWEEN $2 AND $3`, [uid, r.start, r.end]))[0].n;
  const due = tasks.filter((t) => t.status !== 'cancelled' && t.due_date && dstr(t.due_date) >= r.start && dstr(t.due_date) <= r.end);
  const onTime = due.filter((t) => t.status === 'completed' && t.completed_at && dstr(new Date(new Date(t.completed_at).getTime() + 7 * 3600e3).toISOString()) <= dstr(t.due_date)).length;
  const approved = inRange.filter((k) => k.status === 'approved');
  return {
    title: TITLE['employee-performance'], subtitle: `${u.display_name} · ${periodLabel(period)}`,
    meta: { period: `${r.start} ถึง ${r.end}`, filters: `บุคลากร ${u.display_name}` },
    summary: [
      ['ตำแหน่ง / ฝ่าย', `${u.position || '—'} / ${u.dept || '—'}`],
      ['KPI ที่รับผิดชอบ (ผลที่อนุมัติในช่วง)', `${approved.length} ผล · เฉลี่ย ${W.weightedAchievement(approved.map((k) => ({ achievement: k.achievement, weight: 1 }))) ?? '—'}%`],
      ['งานที่ครบกำหนดในช่วง', `${due.length} งาน · เสร็จตรงเวลา ${onTime} (${due.length ? Math.round((onTime / due.length) * 100) : 0}%)`],
      ['งานค้าง / เกินกำหนด ณ วันออกรายงาน', `${tasks.filter((t) => !['completed', 'cancelled'].includes(t.status)).length} / ${tasks.filter((t) => t.overdue).length}`],
      ['ผลตรวจรับ', `ผ่าน ${feedback.filter((f) => f.review_result === 'approved').length} · ให้แก้ไข ${feedback.filter((f) => f.review_result === 'changes_requested').length} · ไม่รับ ${feedback.filter((f) => f.review_result === 'rejected').length}`],
      ['หลักฐานที่แนบในช่วง', `${ev} รายการ`],
      ['หมายเหตุ', 'ใช้ประกอบการพูดคุยระหว่างหัวหน้ากับพนักงาน — ไม่ควรใช้ตัวเลขชุดนี้เป็นคะแนนประเมินเพียงอย่างเดียว'],
    ],
    brief: [],
    sections: [
      { heading: 'KPI ที่ได้รับมอบหมาย', columns: [{ header: 'รอบ', width: 10 }, ...COL.kpi, { header: 'ความเห็นผู้อนุมัติ', width: 30 }], rows: inRange.map((k) => [k.period, ...kpiRow(k), k.review_note]) },
      { heading: 'งาน', columns: [...COL.task, { header: 'ปิดเมื่อ', width: 13 }], rows: tasks.map((t) => [...taskRow(t), thDate(t.completed_at)]) },
      { heading: 'Feedback จากผู้ตรวจรับ', columns: [{ header: 'งาน', width: 10 }, { header: 'ชื่องาน', width: 36 }, { header: 'ผล', width: 12 }, { header: 'ความเห็น', width: 40 }, { header: 'ผู้ตรวจรับ', width: 20 }, { header: 'วันที่', width: 13 }],
        rows: feedback.map((f) => [f.code, f.title, { approved: 'ผ่าน', changes_requested: 'ให้แก้ไข', rejected: 'ไม่รับงาน' }[f.review_result], f.note, f.reviewer, thDate(f.created_at)]) },
    ],
  };
}

async function financeMonthly(c, { period }) {
  const r = W.periodRange(period);
  const y = Number(period.slice(0, 4));
  const lines = await q(c, `SELECT d.code AS dept, p.code AS project, b.cost_category, b.approved_amount,
      coalesce((SELECT sum(e.amount) FROM workos.expense e WHERE e.budget_id = b.budget_id AND e.status = 'paid' AND e.paid_on <= $2), 0) AS actual,
      coalesce((SELECT sum(e.amount) FROM workos.expense e WHERE e.budget_id = b.budget_id AND e.status = 'approved'), 0) AS committed
      FROM workos.budget b JOIN workos.department d ON d.department_id = b.department_id LEFT JOIN workos.project p ON p.project_id = b.project_id
     WHERE b.status = 'approved' AND b.fiscal_year = $1 ORDER BY d.sort_order, b.cost_category`, [y, r.end]);
  const paid = await q(c, `SELECT e.*, d.code AS dept, (SELECT count(*)::int FROM workos.evidence x WHERE x.entity_type = 'expense' AND x.entity_id = e.expense_id) AS docs
      FROM workos.expense e JOIN workos.department d ON d.department_id = e.department_id WHERE e.status = 'paid' AND e.paid_on BETWEEN $1 AND $2 ORDER BY e.paid_on`, [r.start, r.end]);
  const pending = await q(c, `SELECT e.*, d.code AS dept, u.display_name AS requester FROM workos.expense e JOIN workos.department d ON d.department_id = e.department_id
      JOIN workos.app_user u ON u.user_id = e.requested_by WHERE e.status IN ('submitted', 'approved', 'pending_import') ORDER BY e.created_at`);
  const missingDocs = paid.filter((e) => e.source === 'request' && !e.docs);
  const rev = await q(c, `SELECT source, sum(amount) FILTER (WHERE status = 'certified') AS certified, sum(amount) FILTER (WHERE status = 'recorded') AS pending
      FROM workos.revenue_entry WHERE period = $1 GROUP BY source`, [period]);
  const cash = await q(c, `SELECT DISTINCT ON (account) account, as_of, amount, status FROM workos.cash_position WHERE status = 'verified' AND as_of <= $1 ORDER BY account, as_of DESC`, [r.end]);
  const bud = lines.reduce((a, l) => a + Number(l.approved_amount), 0);
  const act = lines.reduce((a, l) => a + Number(l.actual), 0);
  const monthPaid = paid.reduce((a, e) => a + Number(e.amount), 0);
  const reqPaid = paid.filter((e) => e.source === 'request');
  return {
    title: TITLE['finance-monthly'], subtitle: periodLabel(period),
    meta: { period: `${r.start} ถึง ${r.end} (งบสะสมปี ${y + 543})`, filters: 'ทั้งบริษัท' },
    summary: [
      ['งบที่อนุมัติทั้งปี', `${bud.toLocaleString('en-US')} บาท`],
      ['จ่ายจริงสะสมถึงสิ้นเดือน (ในบรรทัดงบ)', `${act.toLocaleString('en-US')} บาท · Budget variance ${W.budgetVariance(act, bud) ?? '—'}%`],
      ['จ่ายจริงในเดือน (รวมนอกงบ)', `${monthPaid.toLocaleString('en-US')} บาท (${paid.length} รายการ)`],
      ['อนุมัติแล้วรอจ่าย', `${pending.filter((e) => e.status === 'approved').reduce((a, e) => a + Number(e.amount), 0).toLocaleString('en-US')} บาท`],
      ['Cash position (ตรวจแล้ว)', cash.length ? `${cash.reduce((a, x) => a + Number(x.amount), 0).toLocaleString('en-US')} บาท` : 'ยังไม่มียอดที่ตรวจแล้ว'],
      ['รายได้ที่รับรองในเดือน', `${rev.reduce((a, x) => a + Number(x.certified || 0), 0).toLocaleString('en-US')} บาท${rev.some((x) => x.pending) ? ' (มีรายการรอรับรอง)' : ''}`],
      ['เอกสารเบิกจ่ายครบ', reqPaid.length ? `${Math.round(((reqPaid.length - missingDocs.length) / reqPaid.length) * 1000) / 10}% (ค้าง ${missingDocs.length} รายการ)` : '—'],
    ],
    brief: [],
    sections: [
      { heading: 'Budget vs Actual', columns: [{ header: 'ฝ่าย', width: 8 }, { header: 'โครงการ', width: 12 }, { header: 'หมวด', width: 18 }, { header: 'งบ', width: 15, type: 'money' }, { header: 'จ่ายจริงสะสม', width: 15, type: 'money' }, { header: 'รอจ่าย', width: 15, type: 'money' }, { header: 'คงเหลือ', width: 15, type: 'money' }, { header: 'Variance %', width: 11, type: 'number' }],
        rows: lines.map((l) => [l.dept, l.project || '', COST_TH[l.cost_category], n2(l.approved_amount), n2(l.actual), n2(l.committed), n2(Number(l.approved_amount) - Number(l.actual) - Number(l.committed)), W.budgetVariance(l.actual, l.approved_amount)]) },
      { heading: 'รายการจ่ายในเดือน', columns: [{ header: 'รหัส', width: 10 }, { header: 'รายการ', width: 38 }, { header: 'ฝ่าย', width: 8 }, { header: 'หมวด', width: 16 }, { header: 'จำนวนเงิน', width: 15, type: 'money' }, { header: 'วันที่จ่าย', width: 13 }, { header: 'อ้างอิง', width: 16 }, { header: 'หลักฐาน', width: 9, type: 'number' }],
        rows: paid.map((e) => [e.code, e.title, e.dept, COST_TH[e.cost_category], n2(e.amount), thDate(e.paid_on), e.transaction_ref, e.docs]) },
      { heading: 'คำขอที่ค้างอยู่', columns: [{ header: 'รหัส', width: 10 }, { header: 'รายการ', width: 38 }, { header: 'ฝ่าย', width: 8 }, { header: 'ผู้ขอ', width: 20 }, { header: 'จำนวนเงิน', width: 15, type: 'money' }, { header: 'สถานะ', width: 18 }],
        rows: pending.map((e) => [e.code, e.title, e.dept, e.requester, n2(e.amount), EXP_TH[e.status]]) },
      { heading: 'เอกสารค้าง (จ่ายแล้วแต่ยังไม่มีหลักฐาน)', columns: [{ header: 'รหัส', width: 10 }, { header: 'รายการ', width: 44 }, { header: 'ฝ่าย', width: 8 }, { header: 'จำนวนเงิน', width: 15, type: 'money' }, { header: 'วันที่จ่าย', width: 13 }],
        rows: missingDocs.map((e) => [e.code, e.title, e.dept, n2(e.amount), thDate(e.paid_on)]), note: missingDocs.length ? null : 'ไม่มีเอกสารค้าง' },
      { heading: 'รายได้ตามแหล่ง', columns: [{ header: 'แหล่งรายได้', width: 26 }, { header: 'รับรองแล้ว', width: 16, type: 'money' }, { header: 'รอรับรอง', width: 16, type: 'money' }], rows: rev.map((x) => [REV_TH[x.source], n2(x.certified), n2(x.pending)]) },
      { heading: 'Cash position', columns: [{ header: 'บัญชี', width: 36 }, { header: 'ณ วันที่', width: 13 }, { header: 'ยอด', width: 18, type: 'money' }], rows: cash.map((x) => [x.account, thDate(x.as_of), n2(x.amount)]) },
    ],
  };
}

const BUILDERS = { 'ceo-weekly': ceoWeekly, 'department-monthly': departmentMonthly, 'project-status': projectStatus, 'employee-performance': employeePerformance, 'finance-monthly': financeMonthly };

async function build(c, type, params, by) {
  const rep = await BUILDERS[type](c, params);
  rep.type = type;
  rep.meta = { ...rep.meta, generated_at: new Date().toISOString(), generated_by: by || 'ระบบ (อัตโนมัติ)', source: 'AgroLink WorkOS + ฐานข้อมูลแพลตฟอร์ม AgroLink' };
  return rep;
}

// ===========================================================================
// PDF (pdfkit + ฟอนต์ Sarabun) · แนวนอน A4
// ===========================================================================
const SEV_MARK = { critical: '[เร่งด่วน]', warning: '[ติดตาม]', info: '[ข้อมูล]', good: '[ผลงานเด่น]' };
const SEV_COLOR = { critical: '#a1261d', warning: '#8a5a00', info: '#33433a', good: '#1f6b38' };

function renderPdf(rep) {
  const PDFDocument = require('pdfkit'); // eslint-disable-line global-require
  const font = (n) => require.resolve(`@fontsource/sarabun/files/sarabun-${n}-normal.woff`);
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, bufferPages: true, info: { Title: `${rep.title} ${rep.subtitle}`, Author: 'AgroLink WorkOS' } });
  doc.registerFont('th', font('thai-400')); doc.registerFont('la', font('latin-400'));
  doc.registerFont('thb', font('thai-700')); doc.registerFont('lab', font('latin-700'));
  const chunks = [];
  doc.on('data', (b) => chunks.push(b));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const L = 36; const Wd = doc.page.width - 72; const bottom = doc.page.height - 48;
  const segs = (s) => String(s == null ? '' : s).match(/[฀-๿]+|[^฀-๿]+/g) || [''];
  const text = (s, { bold = false, size = 10, color = '#1d2a20', x = null, y = null, width = Wd, align = 'left' } = {}) => {
    doc.fontSize(size).fillColor(color);
    if (x != null) { doc.x = x; doc.y = y; }
    const parts = segs(s);
    parts.forEach((p, i) => { doc.font(/[฀-๿]/.test(p) ? (bold ? 'thb' : 'th') : (bold ? 'lab' : 'la')); doc.text(p, { width, align, continued: i < parts.length - 1, lineGap: 1 }); });
  };
  const height = (s, w, size = 9) => { doc.fontSize(size).font('th'); return doc.heightOfString(String(s == null ? '' : s) || ' ', { width: w, lineGap: 1 }); };
  const ensure = (h) => { if (doc.y + h > bottom) { doc.addPage(); doc.y = 40; } };

  // หัวรายงาน
  doc.rect(L, 28, Wd, 5).fill('#2e7d4f');
  doc.y = 40;
  text(rep.title, { bold: true, size: 20, color: '#173f2d' });
  text(rep.subtitle, { size: 13, color: '#245a41' });
  doc.moveDown(0.2);
  text(`ช่วงเวลา: ${rep.meta.period} · ตัวกรอง: ${rep.meta.filters} · สร้างเมื่อ ${new Date(rep.meta.generated_at).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' })} โดย ${rep.meta.generated_by} · แหล่งข้อมูล: ${rep.meta.source}`, { size: 8.5, color: '#55605a' });
  doc.moveDown(0.6);

  // สรุป (คีย์-ค่า)
  rep.summary.forEach(([k, v]) => {
    const h = Math.max(height(k, 220, 10), height(v, Wd - 230, 10)) + 3;
    ensure(h);
    const y = doc.y;
    text(k, { size: 10, color: '#55605a', x: L, y, width: 220 });
    text(v, { size: 10, bold: true, x: L + 230, y, width: Wd - 230 });
    doc.x = L; doc.y = y + h;
  });

  // Management Brief
  if (rep.brief && rep.brief.length) {
    doc.moveDown(0.6); ensure(40);
    text('Management Brief — สิ่งที่ต้องดู (สรุปจากกฎในระบบ ไม่ใช้ AI)', { bold: true, size: 13, color: '#173f2d', x: L, y: doc.y });
    rep.brief.slice(0, 20).forEach((b) => {
      const line = `${SEV_MARK[b.severity]} ${b.area}: ${b.text}`;
      ensure(height(line, Wd - 10, 9.5) + 2);
      text(line, { size: 9.5, color: SEV_COLOR[b.severity], x: L + 6, y: doc.y, width: Wd - 10 });
    });
  }

  // ตาราง
  rep.sections.forEach((s) => {
    doc.moveDown(0.8); ensure(60);
    text(s.heading, { bold: true, size: 12.5, color: '#173f2d', x: L, y: doc.y });
    doc.moveDown(0.2);
    if (!s.rows.length) { text(s.note || 'ไม่มีรายการ', { size: 9.5, color: '#7a887f', x: L, y: doc.y }); return; }
    const total = s.columns.reduce((a, c) => a + (c.width || 16), 0);
    const ws = s.columns.map((c) => ((c.width || 16) / total) * Wd);
    const xs = ws.map((_, i) => L + ws.slice(0, i).reduce((a, v) => a + v, 0));
    const fmtCell = (v, col) => {
      if (v == null || v === '') return '';
      if (['money', 'number'].includes(col.type) && Number.isFinite(Number(v))) return Number(v).toLocaleString('en-US', { maximumFractionDigits: col.type === 'money' ? 2 : 1, minimumFractionDigits: col.type === 'money' ? 2 : 0 });
      return String(v);
    };
    const drawHead = () => {
      const h = Math.max(...s.columns.map((c, i) => height(c.header, ws[i] - 6, 8.5))) + 6;
      ensure(h + 14);
      const y = doc.y;
      doc.rect(L, y, Wd, h).fill('#e6f1ea');
      s.columns.forEach((c, i) => text(c.header, { bold: true, size: 8.5, color: '#173f2d', x: xs[i] + 3, y: y + 3, width: ws[i] - 6, align: ['money', 'number'].includes(c.type) ? 'right' : 'left' }));
      doc.y = y + h;
    };
    drawHead();
    s.rows.forEach((row, ri) => {
      const cells = s.columns.map((c, i) => fmtCell(row[i], c));
      const h = Math.max(...cells.map((v, i) => height(v, ws[i] - 6, 8.5))) + 5;
      if (doc.y + h > bottom) { doc.addPage(); doc.y = 40; drawHead(); }
      const y = doc.y;
      if (ri % 2) doc.rect(L, y, Wd, h).fill('#f6f8f6');
      cells.forEach((v, i) => text(v, { size: 8.5, x: xs[i] + 3, y: y + 2.5, width: ws[i] - 6, align: ['money', 'number'].includes(s.columns[i].type) ? 'right' : 'left' }));
      doc.y = y + h;
    });
    doc.x = L;
  });

  // ท้ายกระดาษทุกหน้า
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // เขียนท้ายกระดาษโดยไม่ให้ขึ้นหน้าใหม่
    const y = doc.page.height - 30;
    doc.fontSize(7.5).fillColor('#7a887f');
    text(`AgroLink WorkOS · ${rep.title} · ${rep.subtitle}`, { size: 7.5, color: '#7a887f', x: L, y, width: Wd / 2 });
    doc.font('la').fontSize(7.5).text(`${i + 1} / ${range.count}`, L + Wd / 2, y, { width: Wd / 2, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}

// ===========================================================================
// Excel
// ===========================================================================
function renderXlsx(rep) {
  const head = [`${rep.title} — ${rep.subtitle}`, `ช่วงเวลา: ${rep.meta.period}`, `ตัวกรอง: ${rep.meta.filters}`,
    `สร้างเมื่อ: ${new Date(rep.meta.generated_at).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' })} โดย ${rep.meta.generated_by}`, `แหล่งข้อมูล: ${rep.meta.source}`];
  const sheets = [{
    name: 'สรุป', title: head, columns: [{ header: 'หัวข้อ', width: 42 }, { header: 'ค่า', width: 90 }],
    rows: [...rep.summary, ...(rep.brief || []).map((b) => [`Brief · ${b.area} (${{ critical: 'เร่งด่วน', warning: 'ติดตาม', info: 'ข้อมูล', good: 'ผลงานเด่น' }[b.severity]})`, b.text])],
  }];
  rep.sections.forEach((s) => sheets.push({ name: s.heading.replace(/\s*\(.*$/, '').slice(0, 31), title: [s.heading], columns: s.columns, rows: s.rows }));
  return buildXlsx(sheets);
}

module.exports = { TYPES, TITLE, build, renderPdf, renderXlsx, periodLabel, thDate };
