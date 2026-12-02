/**
 * AgroLink WorkOS — กติกาที่ไม่แตะฐานข้อมูล (ทดสอบได้ใน test/workos.test.js)
 *
 *   สิทธิ์ตามบทบาท (Spec §10): ใครเห็นอะไร สร้าง/แก้อะไร อนุมัติอะไร
 *   สถานะงาน (Spec §8): Not Started → In Progress → Pending Review → Completed / Changes Requested …
 *     "Overdue" ไม่ใช่สถานะที่เก็บ — คำนวณจาก due_date ที่ผ่านไปแล้วและงานยังไม่ปิด
 *   สูตร KPI (Spec §7): Higher is better = Actual ÷ Target × 100 · Lower is better = Target ÷ Actual × 100
 */
const ROLES = ['board', 'ceo', 'ceo_assistant', 'pmo', 'director', 'employee', 'finance'];
const ROLE_TH = {
  board: 'คณะกรรมการบริษัท', ceo: 'กรรมการผู้จัดการ', ceo_assistant: 'ผู้ช่วยกรรมการผู้จัดการ', pmo: 'PMO',
  director: 'ผู้อำนวยการฝ่าย', employee: 'พนักงาน', finance: 'การเงิน',
};
const TASK_STATUSES = ['not_started', 'in_progress', 'pending_review', 'changes_requested', 'completed', 'on_hold', 'cancelled'];
const CLOSED = new Set(['completed', 'cancelled']);
const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const PROJECT_STATUSES = ['planning', 'on_track', 'at_risk', 'delayed', 'on_hold', 'completed', 'cancelled'];

/** เห็นข้อมูลทุกฝ่าย (อ่าน) */
function seesAll(u) {
  return Boolean(u && (u.is_admin || ['board', 'ceo', 'ceo_assistant', 'pmo'].includes(u.role)));
}
/** สร้าง/แก้แผนงานได้ทุกฝ่าย (คณะกรรมการดูอย่างเดียว) */
function managesAll(u) {
  return Boolean(u && (u.is_admin || ['ceo', 'pmo'].includes(u.role)));
}
function isDirectorOf(u, deptId) {
  return Boolean(u && u.role === 'director' && deptId && u.department_id === deptId);
}

function canViewDepartment(u, deptId) {
  return seesAll(u) || isDirectorOf(u, deptId);
}

/** มองเห็นงานนี้ไหม */
function canViewTask(u, t, projectDeptId = null) {
  if (seesAll(u)) return true;
  if ([t.assignee_id, t.reviewer_id, t.created_by].includes(u.user_id)) return true;
  return isDirectorOf(u, t.department_id) || isDirectorOf(u, projectDeptId);
}

/**
 * สร้างงานได้ไหม · คืน null = ได้ หรือรหัสข้อผิดพลาด
 * CEO/PMO/admin ทุกฝ่าย · ผู้ช่วย CEO บันทึกข้อสั่งการได้ทุกฝ่าย · ผอ.ฝ่าย ในฝ่ายตน · พนักงาน/การเงิน เฉพาะงานของตัวเองในฝ่ายตน
 */
function createTaskDenied(u, { department_id: deptId, assignee_id: assigneeId }) {
  if (!u || u.role === 'board') return 'forbidden';
  if (managesAll(u) || u.role === 'ceo_assistant') return null;
  if (isDirectorOf(u, deptId)) return null;
  if (['employee', 'finance', 'director'].includes(u.role)) {
    if (deptId !== u.department_id) return 'other_department';
    if (assigneeId && assigneeId !== u.user_id) return 'can_only_assign_self';
    return null;
  }
  return 'forbidden';
}

/** แก้รายละเอียดงาน (ชื่อ กำหนดส่ง ผู้รับผิดชอบ ผู้ตรวจรับ ลำดับความสำคัญ) */
function canEditTask(u, t) {
  if (!u || u.role === 'board') return false;
  return managesAll(u) || isDirectorOf(u, t.department_id) || t.created_by === u.user_id;
}

/**
 * เปลี่ยนสถานะ · คืน null = ได้ หรือรหัสข้อผิดพลาด
 * ผู้รับผิดชอบ: เริ่ม/พัก/ส่งตรวจ · ผู้ตรวจรับ: ใช้ review() เท่านั้น · ผู้จัดการงาน: พัก/ยกเลิก/เปิดงานที่ปิดแล้วใหม่
 */
const ASSIGNEE_MOVES = {
  not_started: ['in_progress', 'on_hold'],
  in_progress: ['pending_review', 'on_hold'],
  changes_requested: ['in_progress', 'pending_review'],
  pending_review: ['in_progress'],
  on_hold: ['in_progress'],
};
function statusChangeDenied(u, t, to, { evidenceCount = 0, openDependencies = 0 } = {}) {
  if (!TASK_STATUSES.includes(to)) return 'invalid_status';
  if (to === t.status) return 'same_status';
  if (to === 'completed') return 'use_review'; // ต้องผ่านผู้ตรวจรับ (Spec §8)
  const manager = canEditTask(u, t);
  const assignee = t.assignee_id === u.user_id;
  if (CLOSED.has(t.status)) {
    if (!manager || to !== 'in_progress') return 'task_closed';
    return null;
  }
  if (to === 'cancelled') return manager ? null : 'forbidden';
  if (to === 'pending_review') {
    if (!assignee) return 'only_assignee_submits';
    if (!t.reviewer_id) return 'reviewer_required';
    if (t.evidence_required && evidenceCount < 1) return 'evidence_required';
    if (openDependencies > 0) return 'dependencies_open';
    return null;
  }
  if (assignee && (ASSIGNEE_MOVES[t.status] || []).includes(to)) return null;
  if (manager && ['on_hold', 'in_progress', 'not_started'].includes(to)) return null;
  return 'forbidden';
}

/** ตรวจรับ: approve → completed · changes → changes_requested · reject → cancelled · ห้ามตรวจรับงานตนเอง */
const REVIEW_RESULT = { approve: ['completed', 'approved'], changes: ['changes_requested', 'changes_requested'], reject: ['cancelled', 'rejected'] };
function reviewDenied(u, t, decision, note) {
  if (!REVIEW_RESULT[decision]) return 'invalid_decision';
  if (t.status !== 'pending_review') return 'not_pending_review';
  if (t.assignee_id === u.user_id) return 'cannot_review_own_task';
  const allowed = t.reviewer_id === u.user_id || managesAll(u) || isDirectorOf(u, t.department_id);
  if (!allowed) return 'not_reviewer';
  if (decision !== 'approve' && (!note || String(note).trim().length < 3)) return 'reason_required';
  return null;
}

function bangkokToday(now = new Date()) {
  return new Date(now.getTime() + 7 * 3600e3).toISOString().slice(0, 10);
}
function isOverdue(t, today = bangkokToday()) {
  return Boolean(t.due_date && !CLOSED.has(t.status) && String(t.due_date).slice(0, 10) < today);
}
function daysBetween(a, b) {
  return Math.round((Date.parse(`${String(b).slice(0, 10)}T00:00:00Z`) - Date.parse(`${String(a).slice(0, 10)}T00:00:00Z`)) / 86400e3);
}

/** รอบเวลา 'YYYY-MM' หรือ 'YYYY-Qn' → { start, end } (end = วันสุดท้าย) */
function periodRange(period) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period || '');
  if (m) {
    const y = Number(m[1]); const mo = Number(m[2]);
    const end = new Date(Date.UTC(y, mo, 0));
    return { start: `${m[1]}-${m[2]}-01`, end: end.toISOString().slice(0, 10) };
  }
  const q = /^(\d{4})-Q([1-4])$/.exec(period || '');
  if (q) {
    const y = Number(q[1]); const s = (Number(q[2]) - 1) * 3 + 1;
    return { start: `${q[1]}-${String(s).padStart(2, '0')}-01`, end: new Date(Date.UTC(y, s + 2, 0)).toISOString().slice(0, 10) };
  }
  return null;
}
function currentPeriod(now = new Date()) {
  return bangkokToday(now).slice(0, 7);
}

/**
 * Achievement % ตาม Spec §7 · คืน { raw, display } (display จำกัดที่ 100) หรือ null ถ้าคำนวณไม่ได้
 * Lower is better และ Actual = 0: ถือว่าทำได้ดีที่สุด (100%) — นิยามนี้ต้องให้เจ้าของ KPI ยืนยันเป็นราย KPI
 */
function achievement(direction, target, actual) {
  const t = target == null || target === '' ? null : Number(target);
  const a = actual == null || actual === '' ? null : Number(actual);
  if (t == null || a == null || !Number.isFinite(t) || !Number.isFinite(a)) return null;
  let raw;
  if (direction === 'lower') raw = a === 0 ? 100 : (t / a) * 100;
  else raw = t === 0 ? (a >= 0 ? 100 : 0) : (a / t) * 100;
  raw = Math.round(raw * 100) / 100;
  return { raw, display: Math.max(0, Math.min(100, raw)) };
}

/** ผลรวมแบบถ่วงน้ำหนักของ KPI (ใช้ค่า display ที่จำกัด 100 ต่อ KPI) */
function weightedAchievement(rows) {
  let w = 0; let s = 0;
  rows.forEach((r) => {
    if (r.achievement == null) return;
    const weight = Number(r.weight || 1);
    w += weight;
    s += weight * Math.max(0, Math.min(100, Number(r.achievement)));
  });
  return w ? Math.round((s / w) * 10) / 10 : null;
}

/** ใครอนุมัติผล KPI ได้ (ห้ามอนุมัติผลที่ตนเองส่ง) */
function kpiApproveDenied(u, kpi, result) {
  if (!result || result.status !== 'submitted') return 'not_submitted';
  if (result.submitted_by === u.user_id) return 'cannot_approve_own_submission';
  if (kpi.approver_id) return kpi.approver_id === u.user_id || u.role === 'ceo' ? null : 'not_approver';
  if (kpi.level === 'individual') return isDirectorOf(u, kpi.department_id) || managesAll(u) ? null : 'not_approver';
  if (kpi.level === 'department') return managesAll(u) ? null : 'not_approver';
  return u.role === 'ceo' || u.is_admin ? null : 'not_approver';
}
/** ใครกรอก/ส่งผล KPI ได้ */
function kpiSubmitDenied(u, kpi) {
  if (u.role === 'board') return 'forbidden';
  if (kpi.owner_id === u.user_id || managesAll(u) || isDirectorOf(u, kpi.department_id)) return null;
  return 'forbidden';
}
/** ใครกำหนด/แก้นิยาม KPI ได้ */
function kpiDefineDenied(u, { level, department_id: deptId }) {
  if (managesAll(u)) return null;
  if (level !== 'company' && isDirectorOf(u, deptId)) return null;
  return 'forbidden';
}
function canViewKpi(u, kpi) {
  if (seesAll(u)) return true;
  if (kpi.owner_id === u.user_id) return true;
  return isDirectorOf(u, kpi.department_id) || kpi.level === 'company';
}

module.exports = {
  ROLES, ROLE_TH, TASK_STATUSES, CLOSED, PRIORITIES, PROJECT_STATUSES, REVIEW_RESULT,
  seesAll, managesAll, isDirectorOf, canViewDepartment, canViewTask, createTaskDenied, canEditTask,
  statusChangeDenied, reviewDenied, bangkokToday, isOverdue, daysBetween, periodRange, currentPeriod,
  achievement, weightedAchievement, kpiApproveDenied, kpiSubmitDenied, kpiDefineDenied, canViewKpi,
};
