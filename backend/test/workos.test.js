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
