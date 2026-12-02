/**
 * AgroLink WorkOS Phase 3 — Management Brief แบบกฎตายตัว (ไม่ใช้ AI · ไม่ส่งข้อมูลออกนอกระบบ)
 *
 *   gather(c, { period, departmentId }) ดึงข้อมูลที่ต้องใช้ (ทั้งบริษัท หรือฝ่ายเดียว)
 *   build(data) → [{ severity: critical | warning | info | good, area, text, link }] เรียงตามความสำคัญ
 *     ทุกข้อความมาจากตัวเลขในระบบตรง ๆ และบอกที่มาได้ — ไม่คาดเดา ไม่สร้างตัวเลขเอง
 *   ใช้ในภาพรวมผู้บริหาร · Dashboard ฝ่าย · CEO Weekly Brief
 */
const W = require('./workos');
const M = require('./workosMetrics');

const COST_TH = {
  personnel: 'บุคลากร', operations: 'ดำเนินงาน', technology: 'เทคโนโลยี/ระบบ', marketing: 'การตลาด', travel: 'เดินทาง',
  training: 'ฝึกอบรม', equipment: 'อุปกรณ์', professional_fees: 'ค่าบริการวิชาชีพ', field_operations: 'งานภาคสนาม', other: 'อื่น ๆ',
};
const SEV_ORDER = { critical: 0, warning: 1, info: 2, good: 3 };
const fmtN = (v, d = 0) => Number(v).toLocaleString('en-US', { maximumFractionDigits: d });
const pctChange = (now, prev) => (prev ? Math.round(((now - prev) / Math.abs(prev)) * 1000) / 10 : null);
const prevPeriod = (p) => { const d = new Date(`${p}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };

async function gather(c, { period, departmentId = null, today = W.bangkokToday() }) {
  const r = W.periodRange(period);
  const dep = departmentId;
  const q = async (sql, params) => (await c.query(sql, params)).rows;
  const data = { period, today, range: r, department_id: dep, company: !dep };
  data.kpis = await q(
    `SELECT k.kpi_id, k.code, k.name, k.unit, k.direction, d.code AS dept, r.status, r.target, r.actual, r.achievement
       FROM workos.kpi k LEFT JOIN workos.department d ON d.department_id = k.department_id
       LEFT JOIN workos.kpi_result r ON r.kpi_id = k.kpi_id AND r.period = (CASE WHEN k.frequency = 'monthly' THEN $1 ELSE $3 END)
      WHERE k.active AND k.level <> 'individual' AND ($2::uuid IS NULL OR k.department_id = $2)`,
    [period, dep, `${period.slice(0, 4)}-Q${Math.floor((Number(period.slice(5, 7)) - 1) / 3) + 1}`],
  );
  data.overdue = await q(
    `SELECT t.task_id, t.code, t.title, t.due_date, d.code AS dept, a.display_name AS assignee, t.assignee_id, ($1::date - t.due_date) AS days
       FROM workos.task t JOIN workos.department d ON d.department_id = t.department_id LEFT JOIN workos.app_user a ON a.user_id = t.assignee_id
      WHERE t.status NOT IN ('completed', 'cancelled') AND t.due_date < $1::date AND ($2::uuid IS NULL OR t.department_id = $2) ORDER BY t.due_date`, [today, dep],
  );
  data.done = (await q(
    `SELECT count(*)::int AS n, count(*) FILTER (WHERE (completed_at AT TIME ZONE 'Asia/Bangkok')::date <= due_date)::int AS on_time,
            count(*) FILTER (WHERE due_date IS NOT NULL)::int AS with_due
       FROM workos.task WHERE status = 'completed' AND (completed_at AT TIME ZONE 'Asia/Bangkok')::date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR department_id = $3)`,
    [r.start, r.end, dep],
  ))[0];
  data.waitingReview = (await q(
    `SELECT count(*)::int AS n FROM workos.task t WHERE t.status = 'pending_review' AND ($1::uuid IS NULL OR t.department_id = $1)
        AND t.updated_at < now() - interval '3 days'`, [dep],
  ))[0].n;
  data.milestones = await q(
    `SELECT x.name, p.code, p.project_id, x.planned_date, x.forecast_date, x.status, x.actual_date,
            (coalesce(x.forecast_date, CASE WHEN x.planned_date < $1::date THEN $1::date END, x.planned_date) - x.planned_date) AS slip
       FROM workos.milestone x JOIN workos.project p ON p.project_id = x.project_id
      WHERE p.status NOT IN ('completed', 'cancelled') AND ($2::uuid IS NULL OR p.department_id = $2)
        AND (x.status NOT IN ('done', 'cancelled') OR x.actual_date BETWEEN $3 AND $4)`, [today, dep, r.start, r.end],
  );
  data.risks = await q(
    `SELECT record_id, title, severity, status FROM workos.risk WHERE status <> 'closed' AND severity IN ('critical', 'high') AND ($1::uuid IS NULL OR department_id = $1)`, [dep],
  );
  data.decisionsLate = await q(
    `SELECT title, due_date FROM workos.decision WHERE status = 'pending' AND due_date < $1::date AND ($2::uuid IS NULL OR department_id = $2)`, [today, dep],
  );
  try {
    data.budgets = await q(
      `SELECT b.budget_id, d.code AS dept, b.cost_category, b.approved_amount,
              coalesce((SELECT sum(e.amount) FROM workos.expense e WHERE e.budget_id = b.budget_id AND e.status IN ('approved', 'paid')), 0) AS used
         FROM workos.budget b JOIN workos.department d ON d.department_id = b.department_id
        WHERE b.status = 'approved' AND b.fiscal_year = $1 AND ($2::uuid IS NULL OR b.department_id = $2)`, [Number(period.slice(0, 4)), dep],
    );
    data.expensesWaiting = (await q(
      `SELECT count(*)::int AS n, coalesce(sum(amount), 0) AS amount FROM workos.expense WHERE status = 'submitted' AND submitted_at < now() - interval '3 days'
          AND ($1::uuid IS NULL OR department_id = $1)`, [dep],
    ))[0];
    if (!dep) {
      const rev = await q(`SELECT period, sum(amount) AS v FROM workos.revenue_entry WHERE status = 'certified' AND period IN ($1, $2) GROUP BY period`, [period, prevPeriod(period)]);
      data.revenue = { now: Number((rev.find((x) => x.period === period) || {}).v || 0), prev: Number((rev.find((x) => x.period === prevPeriod(period)) || {}).v || 0) };
      data.deals = (await q(
        `SELECT count(*) FILTER (WHERE stage NOT IN ('revenue', 'lost') AND last_activity_at < now() - make_interval(days => $3::int))::int AS stale,
                count(*) FILTER (WHERE agreement_signed_on BETWEEN $1 AND $2)::int AS signed,
                count(*) FILTER (WHERE activated_on BETWEEN $1 AND $2)::int AS activated
           FROM workos.deal`, [r.start, r.end, 14],
      ))[0];
    }
  } catch (e) { if (e.code !== '42P01') throw e; }
  if (!dep) {
    const cfg = await M.metricConfig(c);
    data.platform = {};
    for (const key of ['platform.gmv', 'platform.coops_active']) {
      const now = await M.computeMetric(c, key, period, null, cfg);
      const prev = await M.computeMetric(c, key, prevPeriod(period), null, cfg);
      data.platform[key] = { now: now.value, prev: prev.value, ok: now.status === 'ok' && prev.status === 'ok' };
    }
  }
  return data;
}

function build(d) {
  const out = [];
  const add = (severity, area, text, link) => out.push({ severity, area, text, link });
  const periodEnded = d.today > d.range.end;
  const lateForKpi = periodEnded && W.daysBetween(d.range.end, d.today) > 5;

  // KPI
  d.kpis.filter((k) => k.status === 'approved' && k.achievement != null).forEach((k) => {
    const a = Number(k.achievement);
    if (a < 50) add('critical', 'KPI', `${k.code} ${k.name} ทำได้ ${fmtN(a, 1)}% ของเป้า (${fmtN(k.actual, 2)} จากเป้า ${fmtN(k.target, 2)} ${k.unit})`, '#kpi');
    else if (a < 80) add('warning', 'KPI', `${k.code} ${k.name} ทำได้ ${fmtN(a, 1)}% ของเป้า`, '#kpi');
    else if (a >= 100) add('good', 'KPI', `${k.code} ${k.name} ถึงเป้า (${fmtN(a, 1)}%)`, '#kpi');
  });
  const missing = d.kpis.filter((k) => !k.status || ['draft', 'rejected'].includes(k.status));
  if (missing.length && lateForKpi) add('warning', 'KPI', `ยังไม่ส่งผล KPI ${missing.length} ตัวของรอบ ${d.period} (${[...new Set(missing.map((k) => k.dept || 'องค์กร'))].join(', ')}) ทั้งที่สิ้นรอบเกิน 5 วันแล้ว`, '#kpi');
  const waitingKpi = d.kpis.filter((k) => k.status === 'submitted').length;
  if (waitingKpi) add('info', 'KPI', `ผล KPI รออนุมัติ ${waitingKpi} ตัว`, '#kpi');

  // งาน
  if (d.overdue.length) {
    const byDept = {};
    d.overdue.forEach((t) => { byDept[t.dept] = (byDept[t.dept] || 0) + 1; });
    const oldest = d.overdue[0];
    add(d.overdue.some((t) => Number(t.days) >= 14) ? 'critical' : 'warning', 'งาน',
      `งานเกินกำหนด ${d.overdue.length} งาน (${Object.entries(byDept).map(([k, v]) => `${k} ${v}`).join(', ')}) · ค้างนานสุด ${oldest.code} ${oldest.title} ${oldest.days} วัน`, '#work?overdue=1');
    const byPerson = {};
    d.overdue.forEach((t) => { if (t.assignee_id) byPerson[t.assignee] = (byPerson[t.assignee] || 0) + 1; });
    Object.entries(byPerson).filter(([, n]) => n >= 3).forEach(([who, n]) => add('warning', 'ภาระงาน', `${who} มีงานเกินกำหนด ${n} งาน — ควรทบทวนการกระจายงานหรือกำหนดส่ง`, '#work?overdue=1'));
  }
  if (d.waitingReview) add('warning', 'งาน', `งานรอตรวจรับเกิน 3 วัน ${d.waitingReview} งาน`, '#work?status=pending_review');
  if (d.done && d.done.n) {
    const rate = d.done.with_due ? Math.round((d.done.on_time / d.done.with_due) * 100) : null;
    add(rate != null && rate < 80 ? 'warning' : 'good', 'งาน', `ปิดงานผ่านการตรวจรับ ${d.done.n} งานในรอบ${rate != null ? ` · ตรงเวลา ${rate}%` : ''}`, '#work?status=completed');
  }

  // โครงการ
  d.milestones.filter((m) => !['done', 'cancelled'].includes(m.status) && Number(m.slip) > 7)
    .forEach((m) => add(Number(m.slip) > 30 ? 'critical' : 'warning', 'โครงการ', `Milestone "${m.name}" (${m.code}) เลื่อน ${m.slip} วันจากแผน`, `#project/${m.project_id}`));
  const doneMs = d.milestones.filter((m) => m.status === 'done');
  if (doneMs.length) add('good', 'โครงการ', `Milestone สำเร็จในรอบ ${doneMs.length} รายการ: ${doneMs.slice(0, 3).map((m) => m.name).join(', ')}`, '#pmo');

  // ความเสี่ยง / การตัดสินใจ
  const crit = d.risks.filter((x) => x.severity === 'critical');
  if (crit.length) add('critical', 'ความเสี่ยง', `Critical Risk ที่ยังเปิด ${crit.length} รายการ: ${crit.slice(0, 3).map((x) => x.title).join(', ')}`, '#pmo');
  const esc = d.risks.filter((x) => x.status === 'escalated' && x.severity !== 'critical');
  if (esc.length) add('warning', 'ความเสี่ยง', `ประเด็นที่ยกระดับขอความช่วยเหลือ ${esc.length} รายการ`, '#pmo');
  if (d.decisionsLate.length) add('critical', 'การตัดสินใจ', `เรื่องรอตัดสินใจเลยกำหนด ${d.decisionsLate.length} เรื่อง: ${d.decisionsLate.slice(0, 2).map((x) => x.title).join(', ')}`, '#overview');

  // การเงิน
  (d.budgets || []).forEach((b) => {
    const used = Number(b.used); const bud = Number(b.approved_amount);
    if (!bud) return;
    const p = (used / bud) * 100;
    if (p > 100) add('critical', 'งบประมาณ', `งบ ${b.dept} หมวด${COST_TH[b.cost_category] || b.cost_category} ใช้แล้ว ${fmtN(p, 0)}% (เกินงบ ${fmtN(used - bud)} บาท)`, '#finance/budgets');
    else if (p >= 90) add('warning', 'งบประมาณ', `งบ ${b.dept} หมวด${COST_TH[b.cost_category] || b.cost_category} ใช้แล้ว ${fmtN(p, 0)}% เหลือ ${fmtN(bud - used)} บาท`, '#finance/budgets');
  });
  if (d.expensesWaiting && d.expensesWaiting.n) add('warning', 'การเงิน', `คำขอเบิกรออนุมัติเกิน 3 วัน ${d.expensesWaiting.n} รายการ รวม ${fmtN(d.expensesWaiting.amount)} บาท`, '#finance/expenses?status=submitted');
  if (d.revenue) {
    const ch = pctChange(d.revenue.now, d.revenue.prev);
    if (d.revenue.now && ch != null && Math.abs(ch) >= 15) add(ch < 0 ? 'warning' : 'good', 'รายได้', `รายได้ที่รับรองเดือนนี้ ${fmtN(d.revenue.now)} บาท ${ch < 0 ? 'ลดลง' : 'เพิ่มขึ้น'} ${fmtN(Math.abs(ch), 1)}% จากเดือนก่อน`, '#analytics');
    if (!d.revenue.prev && periodEnded === false && Number(d.today.slice(8, 10)) > 10) add('info', 'รายได้', 'รายได้เดือนก่อนยังไม่มีรายการที่รับรอง', '#finance/revenue');
  }

  // แพลตฟอร์ม / ธุรกิจ
  if (d.platform) {
    const g = d.platform['platform.gmv'];
    const co = d.platform['platform.coops_active'];
    const partial = !periodEnded && d.period === d.today.slice(0, 7);
    if (g && g.ok && g.prev && !partial) {
      const ch = pctChange(g.now, g.prev);
      if (Math.abs(ch) >= 15) add(ch < 0 ? 'warning' : 'good', 'แพลตฟอร์ม', `GMV ${fmtN(g.now)} บาท ${ch < 0 ? 'ลดลง' : 'เพิ่มขึ้น'} ${fmtN(Math.abs(ch), 1)}% จากเดือนก่อน (นิยามตั้งต้น)`, '#analytics');
    }
    if (co && co.ok && co.prev && !partial) {
      const ch = pctChange(co.now, co.prev);
      if (Math.abs(ch) >= 10) add(ch < 0 ? 'warning' : 'good', 'แพลตฟอร์ม', `สหกรณ์ที่ใช้งานจริง ${fmtN(co.now)} แห่ง ${ch < 0 ? 'ลดลง' : 'เพิ่มขึ้น'} ${fmtN(Math.abs(ch), 1)}%`, '#analytics');
    }
  }
  if (d.deals) {
    if (d.deals.signed) add('good', 'Pipeline', `ลงนามข้อตกลงใหม่ ${d.deals.signed} ราย${d.deals.activated ? ` · เริ่มใช้งานจริง ${d.deals.activated} ราย` : ''}`, '#pipeline');
    if (d.deals.stale) add('info', 'Pipeline', `ดีลไม่มีความเคลื่อนไหวเกิน 14 วัน ${d.deals.stale} ดีล`, '#pipeline');
  }
  return out.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]);
}

/** ประโยคสรุปสั้น ๆ สำหรับหัวรายงาน */
function headline(items) {
  const n = (s) => items.filter((x) => x.severity === s).length;
  const parts = [];
  if (n('critical')) parts.push(`เรื่องเร่งด่วน ${n('critical')} เรื่อง`);
  if (n('warning')) parts.push(`ต้องติดตาม ${n('warning')} เรื่อง`);
  if (n('good')) parts.push(`ผลงานเด่น ${n('good')} เรื่อง`);
  return parts.length ? parts.join(' · ') : 'ไม่มีประเด็นที่ต้องติดตามจากข้อมูลในระบบ';
}

module.exports = { gather, build, headline, prevPeriod, pctChange, COST_TH };
