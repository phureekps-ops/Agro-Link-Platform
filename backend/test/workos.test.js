const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../src/lib/workos');

const D1 = 'd1'; const D2 = 'd2';
const ceo = { user_id: 'ceo', role: 'ceo', department_id: 'dc' };
const pmo = { user_id: 'pmo', role: 'pmo', department_id: 'dp' };
const board = { user_id: 'b', role: 'board' };
const dir1 = { user_id: 'dir1', role: 'director', department_id: D1 };
const emp1 = { user_id: 'e1', role: 'employee', department_id: D1 };
const emp2 = { user_id: 'e2', role: 'employee', department_id: D2 };
const asst = { user_id: 'as', role: 'ceo_assistant', department_id: 'dc' };

test('visibility follows Spec §10: executives see all, directors their department, employees their own work', () => {
  const t = { department_id: D1, assignee_id: 'e1', reviewer_id: 'dir1', created_by: 'dir1' };
  [ceo, pmo, board, asst].forEach((u) => assert.equal(W.canViewTask(u, t), true));
  assert.equal(W.canViewTask(dir1, t), true);
  assert.equal(W.canViewTask(emp1, t), true);
  assert.equal(W.canViewTask(emp2, t), false);
  assert.equal(W.canViewTask({ ...emp2, role: 'director' }, t), false);
  assert.equal(W.canViewTask({ ...emp2, role: 'director' }, t, D2), true); // งานในโครงการของฝ่ายตน
  assert.equal(W.canViewDepartment(dir1, D1), true);
  assert.equal(W.canViewDepartment(dir1, D2), false);
  assert.equal(W.canViewDepartment(emp1, D1), false);
  assert.equal(W.canViewDepartment({ ...emp1, is_admin: true }, D2), true);
});

test('who can create and edit tasks; board is read-only', () => {
  assert.equal(W.createTaskDenied(ceo, { department_id: D2, assignee_id: 'e2' }), null);
  assert.equal(W.createTaskDenied(asst, { department_id: D2, assignee_id: 'e2' }), null); // บันทึกข้อสั่งการ
  assert.equal(W.createTaskDenied(dir1, { department_id: D1, assignee_id: 'e1' }), null);
  assert.equal(W.createTaskDenied(dir1, { department_id: D2, assignee_id: 'e2' }), 'other_department');
  assert.equal(W.createTaskDenied(emp1, { department_id: D1, assignee_id: 'e1' }), null);
  assert.equal(W.createTaskDenied(emp1, { department_id: D1, assignee_id: 'x' }), 'can_only_assign_self');
  assert.equal(W.createTaskDenied(board, { department_id: D1 }), 'forbidden');
  const t = { department_id: D1, created_by: 'dir1', assignee_id: 'e1' };
  assert.equal(W.canEditTask(dir1, t), true);
  assert.equal(W.canEditTask(emp1, t), false);
  assert.equal(W.canEditTask(board, t), false);
  assert.equal(W.canEditTask({ ...board, is_admin: true }, t), false);
});

test('task workflow: assignee submits with evidence, reviewer approves, nobody approves own work', () => {
  const t = { status: 'in_progress', department_id: D1, assignee_id: 'e1', reviewer_id: 'dir1', created_by: 'dir1', evidence_required: true };
  assert.equal(W.statusChangeDenied(emp1, t, 'pending_review'), 'evidence_required');
  assert.equal(W.statusChangeDenied(emp1, t, 'pending_review', { evidenceCount: 1, openDependencies: 1 }), 'dependencies_open');
  assert.equal(W.statusChangeDenied(emp1, t, 'pending_review', { evidenceCount: 1 }), null);
  assert.equal(W.statusChangeDenied(emp1, t, 'completed', { evidenceCount: 1 }), 'use_review');
  assert.equal(W.statusChangeDenied(emp1, t, 'cancelled'), 'forbidden');
  assert.equal(W.statusChangeDenied(dir1, t, 'cancelled'), null);
  assert.equal(W.statusChangeDenied(emp2, t, 'on_hold'), 'forbidden');
  assert.equal(W.statusChangeDenied(emp1, { ...t, reviewer_id: null }, 'pending_review', { evidenceCount: 1 }), 'reviewer_required');
  assert.equal(W.statusChangeDenied(emp1, { ...t, evidence_required: false }, 'pending_review'), null);
  const pending = { ...t, status: 'pending_review' };
  assert.equal(W.reviewDenied(dir1, pending, 'approve'), null);
  assert.equal(W.reviewDenied(emp1, pending, 'approve'), 'cannot_review_own_task');
  assert.equal(W.reviewDenied(emp2, pending, 'approve'), 'not_reviewer');
  assert.equal(W.reviewDenied(dir1, pending, 'changes', ''), 'reason_required');
  assert.equal(W.reviewDenied(dir1, pending, 'changes', 'ขาดรูปถ่าย'), null);
  assert.equal(W.reviewDenied(dir1, t, 'approve'), 'not_pending_review');
  // ผู้อำนวยการที่เป็นผู้รับผิดชอบงานเอง ก็ตรวจรับงานตัวเองไม่ได้
  assert.equal(W.reviewDenied(dir1, { ...pending, assignee_id: 'dir1', reviewer_id: 'pmo' }, 'approve'), 'cannot_review_own_task');
  const done = { ...t, status: 'completed' };
  assert.equal(W.statusChangeDenied(emp1, done, 'in_progress'), 'task_closed');
  assert.equal(W.statusChangeDenied(dir1, done, 'in_progress'), null);
});

test('overdue is derived from due date (Bangkok time), never stored', () => {
  assert.equal(W.bangkokToday(new Date('2026-12-01T18:30:00Z')), '2026-12-02');
  assert.equal(W.isOverdue({ due_date: '2026-12-01', status: 'in_progress' }, '2026-12-02'), true);
  assert.equal(W.isOverdue({ due_date: '2026-12-02', status: 'in_progress' }, '2026-12-02'), false);
  assert.equal(W.isOverdue({ due_date: '2026-12-01', status: 'completed' }, '2026-12-02'), false);
  assert.equal(W.isOverdue({ due_date: null, status: 'in_progress' }, '2026-12-02'), false);
  assert.equal(W.daysBetween('2026-12-01', '2026-12-08'), 7);
});

test('KPI achievement follows Spec §7 (raw kept, display capped at 100)', () => {
  assert.deepEqual(W.achievement('higher', 10, 8), { raw: 80, display: 80 });
  assert.deepEqual(W.achievement('higher', 10, 12), { raw: 120, display: 100 });
  assert.deepEqual(W.achievement('lower', 4, 5), { raw: 80, display: 80 });
  assert.deepEqual(W.achievement('lower', 4, 0), { raw: 100, display: 100 });
  assert.deepEqual(W.achievement('higher', 0, 3), { raw: 100, display: 100 });
  assert.equal(W.achievement('higher', null, 3), null);
  assert.equal(W.achievement('higher', 'x', 3), null);
  assert.equal(W.weightedAchievement([{ achievement: 120, weight: 1 }, { achievement: 50, weight: 3 }]), 62.5);
  assert.equal(W.weightedAchievement([]), null);
});

test('KPI rights: define, submit, approve — no self-approval', () => {
  const deptKpi = { level: 'department', department_id: D1, owner_id: 'e1' };
  assert.equal(W.kpiDefineDenied(dir1, deptKpi), null);
  assert.equal(W.kpiDefineDenied(dir1, { level: 'company' }), 'forbidden');
  assert.equal(W.kpiDefineDenied(emp1, deptKpi), 'forbidden');
  assert.equal(W.kpiSubmitDenied(emp1, deptKpi), null);
  assert.equal(W.kpiSubmitDenied(emp2, deptKpi), 'forbidden');
  const sub = { status: 'submitted', submitted_by: 'e1' };
  assert.equal(W.kpiApproveDenied(pmo, deptKpi, sub), null);
  assert.equal(W.kpiApproveDenied(dir1, deptKpi, sub), 'not_approver'); // KPI ฝ่าย: PMO/CEO อนุมัติ
  assert.equal(W.kpiApproveDenied(pmo, deptKpi, { ...sub, submitted_by: 'pmo' }), 'cannot_approve_own_submission');
  assert.equal(W.kpiApproveDenied(dir1, { ...deptKpi, level: 'individual' }, sub), null);
  assert.equal(W.kpiApproveDenied(pmo, deptKpi, { status: 'draft' }), 'not_submitted');
  assert.equal(W.kpiApproveDenied(emp2, { ...deptKpi, approver_id: 'e2' }, sub), null);
  assert.equal(W.canViewKpi(emp2, deptKpi), false);
  assert.equal(W.canViewKpi(emp2, { level: 'company' }), true);
});

test('periods: month and quarter ranges', () => {
  assert.deepEqual(W.periodRange('2026-02'), { start: '2026-02-01', end: '2026-02-28' });
  assert.deepEqual(W.periodRange('2028-02'), { start: '2028-02-01', end: '2028-02-29' });
  assert.deepEqual(W.periodRange('2026-Q4'), { start: '2026-10-01', end: '2026-12-31' });
  assert.equal(W.periodRange('2026-13'), null);
  assert.equal(W.currentPeriod(new Date('2026-11-30T20:00:00Z')), '2026-12');
});

// ===========================================================================
// Phase 2
// ===========================================================================
const fin = { user_id: 'f1', role: 'employee', department_id: 'dfin', department_code: 'FIN' };
const fin2 = { user_id: 'f2', role: 'finance', department_id: 'dfin', department_code: 'FIN' };
const bd = { user_id: 'bd1', role: 'employee', department_id: 'dbd', department_code: 'BD' };

test('finance scope (Spec §10): finance/CEO/board/PMO see all; directors their department; employees their own requests', () => {
  assert.equal(W.isFinance(fin), true);
  assert.equal(W.isFinance(fin2), true);
  assert.equal(W.isFinance({ ...board, department_code: 'FIN' }), false);
  [fin, ceo, board, pmo].forEach((u) => assert.equal(W.financeSeesAll(u), true));
  assert.equal(W.financeSeesAll(asst), false);
  const e = { department_id: D1, requested_by: 'e1' };
  assert.equal(W.canViewExpense(emp1, e), true);
  assert.equal(W.canViewExpense(dir1, e), true);
  assert.equal(W.canViewExpense(emp2, e), false);
  assert.equal(W.expenseCreateDenied(emp1, D1), null);
  assert.equal(W.expenseCreateDenied(emp1, D2), 'other_department');
  assert.equal(W.expenseCreateDenied(fin, D2), null);
  assert.equal(W.expenseCreateDenied(board, D1), 'forbidden');
  assert.equal(W.budgetEditDenied(dir1, null), 'finance_only');
  assert.equal(W.budgetEditDenied(fin, { status: 'approved' }), 'budget_locked');
  assert.equal(W.budgetApproveDenied(ceo, { status: 'submitted', submitted_by: 'f1' }), null);
  assert.equal(W.budgetApproveDenied(ceo, { status: 'submitted', submitted_by: 'ceo' }), 'cannot_approve_own_submission');
  assert.equal(W.budgetApproveDenied(fin, { status: 'submitted', submitted_by: 'f2' }), 'ceo_only');
});

test('Delegation of Authority: no limits set → only the CEO approves; limits per role; over budget → CEO; never your own request', () => {
  const e = { status: 'submitted', department_id: D1, requested_by: 'e1', amount: 30000 };
  assert.equal(W.approvalLimit(ceo, {}), Infinity);
  assert.equal(W.approvalLimit(dir1, {}), 0);
  assert.equal(W.expenseApproveDenied(dir1, e, {}, { remaining: 100000 }), 'over_approval_limit');
  assert.equal(W.expenseApproveDenied(ceo, e, {}, { remaining: 100000 }), null);
  const lim = { director: 50000, finance: 20000, ceo: 1000000 };
  assert.equal(W.expenseApproveDenied(dir1, e, lim, { remaining: 100000 }), null);
  assert.equal(W.expenseApproveDenied({ ...dir1, department_id: D2 }, e, lim, { remaining: 100000 }), 'not_approver');
  assert.equal(W.expenseApproveDenied(fin, e, lim, { remaining: 100000 }), 'over_approval_limit');
  assert.equal(W.expenseApproveDenied(fin, { ...e, amount: 15000 }, lim, { remaining: 100000 }), null);
  assert.equal(W.expenseApproveDenied(pmo, e, lim, { remaining: 100000 }), 'not_approver'); // PMO ไม่แทนเจ้าของงบ
  assert.equal(W.expenseApproveDenied(dir1, e, lim, { remaining: 20000 }), 'over_budget_ceo_only');
  assert.equal(W.expenseApproveDenied(dir1, e, lim, { remaining: null }), 'over_budget_ceo_only');
  assert.equal(W.expenseApproveDenied(ceo, e, lim, { remaining: null }), null);
  assert.equal(W.expenseApproveDenied(ceo, { ...e, amount: 2000000 }, lim, { remaining: null }), 'over_approval_limit');
  assert.equal(W.expenseApproveDenied(ceo, { ...e, requested_by: 'ceo' }, lim, { remaining: 1e9 }), 'cannot_approve_own_request');
  assert.equal(W.expenseApproveDenied(ceo, { ...e, status: 'draft' }, lim, {}), 'not_submitted');
  assert.equal(W.expensePayDenied(fin, { status: 'approved', requested_by: 'e1' }), null);
  assert.equal(W.expensePayDenied(fin, { status: 'approved', requested_by: 'f1' }), 'cannot_pay_own_request');
  assert.equal(W.expensePayDenied(dir1, { status: 'approved', requested_by: 'e1' }), 'finance_only');
  assert.equal(W.certifyDenied(fin2, 'f1'), null);
  assert.equal(W.certifyDenied(fin, 'f1'), 'cannot_certify_own_entry');
  assert.equal(W.certifyDenied(ceo, 'f1'), null);
  assert.equal(W.certifyDenied(dir1, 'f1'), 'finance_only');
  assert.equal(W.budgetVariance(110, 100), 10);
  assert.equal(W.budgetVariance(80, 100), -20);
  assert.equal(W.budgetVariance(10, 0), null);
});

test('pipeline: BD sees all deals; stage gates need dates/reasons; weighted value uses stage probability', () => {
  assert.equal(W.dealSeesAll(bd), true);
  assert.equal(W.dealSeesAll(emp1), false);
  assert.equal(W.dealCreateDenied(bd), null);
  assert.equal(W.dealCreateDenied(emp1), 'forbidden');
  assert.equal(W.dealCreateDenied(board), 'forbidden');
  const d = { stage: 'proposal', owner_id: 'bd1', created_by: 'bd1', department_id: 'dbd', expected_value: 1000000, probability: null };
  assert.equal(W.canEditDeal(bd, d), true);
  assert.equal(W.canEditDeal(board, d), false);
  assert.equal(W.dealStageDenied(d, 'agreement'), 'agreement_date_required');
  assert.equal(W.dealStageDenied(d, 'agreement', { agreement_signed_on: '2026-12-01' }), null);
  assert.equal(W.dealStageDenied(d, 'activation', { agreement_signed_on: '2026-12-01' }), 'activation_date_required');
  assert.equal(W.dealStageDenied(d, 'lost'), 'lost_reason_required');
  assert.equal(W.dealStageDenied(d, 'proposal'), 'same_stage');
  assert.equal(W.dealStageDenied(d, 'won'), 'invalid_stage');
  assert.equal(W.dealWeightedValue(d), 400000);
  assert.equal(W.dealWeightedValue({ ...d, probability: 50 }), 500000);
  assert.equal(W.dealWeightedValue({ ...d, stage: 'lost' }), 0);
  assert.deepEqual(W.objectiveRange('2027'), { start: '2027-01-01', end: '2027-12-31' });
  assert.deepEqual(W.objectiveRange('2027-Q1'), { start: '2027-01-01', end: '2027-03-31' });
  assert.equal(W.objectiveRange('2027-01'), null);
});

test('notifications: reminder cadence and email digest (one email per person, marked as sent)', async () => {
  const N = require('../src/lib/workosNotify');
  assert.deepEqual([1, 2, 3, 4, 7, 10, 14, 21].map(N.remindDay), [true, false, true, false, true, false, true, true]);
  assert.equal(N.weekOf('2026-12-03'), '2026-11-30');
  const P = require('../src/routes/workosPhase2');
  assert.deepEqual(P.parseCsv('a,b\r\n"x, y","say ""hi"""\n\n1,2'), [['a', 'b'], ['x, y', 'say "hi"'], ['1', '2']]);
  const sent = [];
  N.setSender(async (m) => { sent.push(m); });
  const updates = [];
  const fake = {
    query: async (sql, params) => {
      if (/^\s*SELECT n.notification_id/.test(sql)) {
        return { rows: [
          { notification_id: 1, title: 'งานใหม่ T-1', body: null, link: '#task/1', user_id: 'u1', email: 'a@agrolinkthai.com', display_name: 'A' },
          { notification_id: 2, title: 'เกินกำหนด <T-2>', body: 'x', link: '#task/2', user_id: 'u1', email: 'a@agrolinkthai.com', display_name: 'A' },
          { notification_id: 3, title: 'รอตรวจรับ', body: null, link: null, user_id: 'u2', email: 'b@agrolinkthai.com', display_name: 'B' },
        ] };
      }
      updates.push(params[0]);
      return { rowCount: 1, rows: [] };
    },
  };
  assert.equal(await N.flushEmail(fake), 2);
  N.setSender(null);
  assert.equal(sent.length, 2);
  assert.match(sent[0].subject, /มี 2 รายการ/);
  assert.match(sent[0].html, /&lt;T-2&gt;/); // escape HTML
  assert.match(sent[1].subject, /รอตรวจรับ/);
  assert.deepEqual(updates, [[1, 2], [3]]);
});

// ===========================================================================
// Phase 3
// ===========================================================================
test('xlsx writer: valid zip (CRC-32), column names, Thai text survives', () => {
  const X = require('../src/lib/xlsx');
  assert.equal(X.crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.deepEqual([0, 25, 26, 27, 701, 702].map(X.colName), ['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
  const buf = X.buildXlsx([{ name: 'สรุป/ทดสอบ', title: ['รายงาน'], columns: [{ header: 'ชื่อ' }, { header: 'เงิน', type: 'money' }], rows: [['ภาษาไทย <&>', 1234.5]] }]);
  assert.equal(buf.subarray(0, 2).toString(), 'PK');
  const zlib = require('zlib');
  // อ่าน entry แรกกลับ: [Content_Types].xml
  const nameLen = buf.readUInt16LE(26); const compLen = buf.readUInt32LE(18);
  const first = zlib.inflateRawSync(buf.subarray(30 + nameLen, 30 + nameLen + compLen)).toString();
  assert.match(first, /spreadsheetml\.sheet\.main/);
  assert.ok(buf.includes(Buffer.from('xl/worksheets/sheet1.xml')));
});

test('management brief rules: KPI below target, overdue, budget, slipping milestones, platform change', () => {
  const I = require('../src/lib/workosInsights');
  const items = I.build({
    period: '2026-11', today: '2026-12-10', range: { start: '2026-11-01', end: '2026-11-30' },
    kpis: [
      { code: 'A', name: 'a', unit: 'แห่ง', status: 'approved', achievement: 40, actual: 4, target: 10, dept: 'COOP' },
      { code: 'B', name: 'b', unit: '%', status: 'approved', achievement: 120, dept: 'TECH' },
      { code: 'C', name: 'c', unit: '%', status: null, dept: 'BD' },
    ],
    overdue: [{ code: 'T-1', title: 'x', days: 20, dept: 'COOP', assignee: 'ก', assignee_id: 'u1' }, { code: 'T-2', title: 'y', days: 2, dept: 'COOP', assignee: 'ก', assignee_id: 'u1' }, { code: 'T-3', title: 'z', days: 1, dept: 'COOP', assignee: 'ก', assignee_id: 'u1' }],
    done: { n: 4, on_time: 2, with_due: 4 }, waitingReview: 0,
    milestones: [{ name: 'm', code: 'P', project_id: 'p', status: 'planned', slip: 40 }],
    risks: [{ title: 'r', severity: 'critical', status: 'open' }], decisionsLate: [],
    budgets: [{ dept: 'COOP', cost_category: 'travel', approved_amount: 100, used: 95 }, { dept: 'BD', cost_category: 'marketing', approved_amount: 100, used: 130 }],
    expensesWaiting: { n: 0 }, revenue: { now: 80, prev: 100 },
    platform: { 'platform.gmv': { now: 50, prev: 100, ok: true }, 'platform.coops_active': { now: 10, prev: 10, ok: true } },
    deals: { stale: 1, signed: 2, activated: 0 },
  });
  const t = items.map((x) => `${x.severity}:${x.area}`);
  assert.equal(items[0].severity, 'critical');
  assert.ok(t.includes('critical:KPI'));        // 40% ของเป้า
  assert.ok(t.includes('good:KPI'));            // ถึงเป้า
  assert.ok(t.includes('warning:KPI'));         // ยังไม่ส่งเกิน 5 วันหลังสิ้นรอบ
  assert.ok(t.includes('critical:งาน'));        // ค้าง ≥ 14 วัน
  assert.ok(t.includes('warning:ภาระงาน'));     // คนเดียวค้าง 3 งาน
  assert.ok(t.includes('warning:งาน'));         // ตรงเวลา 50% < 80%
  assert.ok(t.includes('critical:โครงการ'));    // เลื่อน > 30 วัน
  assert.ok(t.includes('warning:งบประมาณ') && t.includes('critical:งบประมาณ'));
  assert.ok(t.includes('warning:รายได้'));      // -20%
  assert.ok(t.includes('warning:แพลตฟอร์ม'));   // GMV -50%
  assert.ok(t.includes('good:Pipeline'));
  assert.match(I.headline(items), /เรื่องเร่งด่วน \d+ เรื่อง/);
  assert.equal(I.headline([]), 'ไม่มีประเด็นที่ต้องติดตามจากข้อมูลในระบบ');
});

test('auto KPI periods and weekly brief schedule helpers', () => {
  const M = require('../src/lib/workosMetrics');
  assert.deepEqual(M.periodsFor({ frequency: 'monthly' }, '2026-01-03'), ['2026-01', '2025-12']);
  assert.deepEqual(M.periodsFor({ frequency: 'quarterly' }, '2026-04-02'), ['2026-Q2', '2026-Q1']);
  assert.ok(M.catalog().every((m) => m.definition && m.unit && ['higher', 'lower'].includes(m.direction)));
  const P3 = require('../src/routes/workosPhase3');
  assert.equal(P3.mondayOf('2026-12-06'), '2026-11-30');
  assert.equal(P3.mondayOf('2026-11-30'), '2026-11-30');
  assert.deepEqual(P3.prevMonths('2026-02', 3), ['2025-12', '2026-01', '2026-02']);
});
