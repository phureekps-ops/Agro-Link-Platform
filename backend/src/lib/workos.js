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

// ===========================================================================
// Phase 2 — OKR · Finance basic · Business Pipeline (Spec §4 โมดูล 06–08, §7, §10)
// ===========================================================================
const COST_CATEGORIES = ['personnel', 'operations', 'technology', 'marketing', 'travel', 'training', 'equipment', 'professional_fees', 'field_operations', 'other'];
const REVENUE_SOURCES = ['transaction_fee', 'membership', 'saas', 'advertising', 'data_ai', 'carbon_credit', 'value_added', 'international'];
const DEAL_STAGES = ['lead', 'meeting', 'proposal', 'agreement', 'activation', 'revenue', 'lost'];
/** ความน่าจะเป็นตั้งต้นตามขั้น (ใช้เมื่อเจ้าของดีลไม่กรอกเอง) — ปรับได้ต่อดีล */
const STAGE_PROBABILITY = { lead: 10, meeting: 20, proposal: 40, agreement: 70, activation: 90, revenue: 100, lost: 0 };

/** ผู้ใช้ฝ่ายการเงิน (บทบาท finance หรือสังกัดฝ่าย FIN) */
function isFinance(u) {
  return Boolean(u && u.role !== 'board' && (u.role === 'finance' || u.department_code === 'FIN'));
}
/** เห็นข้อมูลการเงินทุกฝ่าย: การเงิน · CEO · คณะกรรมการ (อ่าน) · PMO (ติดตามงบโครงการ ไม่อนุมัติแทนเจ้าของงบ) */
function financeSeesAll(u) {
  return Boolean(u && (isFinance(u) || ['ceo', 'board', 'pmo'].includes(u.role)));
}
function canViewExpense(u, e) {
  return financeSeesAll(u) || e.requested_by === u.user_id || isDirectorOf(u, e.department_id);
}
function canViewBudget(u, b) {
  return financeSeesAll(u) || isDirectorOf(u, b.department_id);
}
/** การเงินตั้ง/แก้งบประมาณ (เฉพาะร่าง) · CEO อนุมัติ (ไม่ใช่คนเดียวกับผู้ส่ง) */
function budgetEditDenied(u, b) {
  if (!isFinance(u)) return 'finance_only';
  if (b && !['draft'].includes(b.status)) return 'budget_locked';
  return null;
}
function budgetApproveDenied(u, b) {
  if (u.role !== 'ceo') return 'ceo_only';
  if (b.status !== 'submitted') return 'not_submitted';
  if (b.submitted_by === u.user_id) return 'cannot_approve_own_submission';
  return null;
}
/** ขอเบิกได้: ทุกคนยกเว้นคณะกรรมการ · ในฝ่ายตน (CEO/PMO/การเงิน ทุกฝ่าย) */
function expenseCreateDenied(u, deptId) {
  if (!u || u.role === 'board') return 'forbidden';
  if (managesAll(u) || isFinance(u)) return null;
  return deptId === u.department_id ? null : 'other_department';
}
/**
 * วงเงินอนุมัติของผู้ใช้ (Delegation of Authority) จากตาราง approval_limit { role: max_amount }
 * CEO: ตามที่ตั้ง หรือไม่จำกัดถ้ายังไม่ตั้ง · ผอ.ฝ่าย/การเงิน: ตามที่ตั้ง หรือ 0 (อนุมัติไม่ได้) ถ้ายังไม่ตั้ง
 * PMO ไม่อนุมัติค่าใช้จ่าย (Spec §10: "ไม่แทนเจ้าของงบ")
 */
function approvalLimit(u, limits = {}) {
  const lim = (k) => (limits[k] == null ? null : Number(limits[k]));
  let best = 0;
  if (u.role === 'ceo') best = lim('ceo') == null ? Infinity : lim('ceo');
  if (u.role === 'director' && lim('director') != null) best = Math.max(best, lim('director'));
  if (isFinance(u) && lim('finance') != null) best = Math.max(best, lim('finance'));
  return best;
}
/**
 * อนุมัติคำขอเบิก · ctx.remaining = งบคงเหลือของบรรทัดงบ (null = ไม่มีงบที่อนุมัติ)
 * ผู้ขออนุมัติเองไม่ได้ · ผอ.ฝ่าย เฉพาะฝ่ายตน · เกินงบ/ไม่มีงบ → CEO เท่านั้น
 */
function expenseApproveDenied(u, e, limits = {}, { remaining = null } = {}) {
  if (e.status !== 'submitted') return 'not_submitted';
  if (e.requested_by === u.user_id) return 'cannot_approve_own_request';
  const inScope = u.role === 'ceo' || isFinance(u) || isDirectorOf(u, e.department_id);
  if (!inScope) return 'not_approver';
  if (approvalLimit(u, limits) < Number(e.amount)) return 'over_approval_limit';
  const overBudget = remaining == null || Number(e.amount) > Number(remaining);
  if (overBudget && u.role !== 'ceo') return 'over_budget_ceo_only';
  return null;
}
/** การเงินบันทึกการจ่าย (คนจ่ายไม่ใช่ผู้ขอ) */
function expensePayDenied(u, e) {
  if (!isFinance(u)) return 'finance_only';
  if (e.status !== 'approved') return 'not_approved';
  if (e.requested_by === u.user_id) return 'cannot_pay_own_request';
  return null;
}
/** รับรองตัวเลข (รายได้ เงินสด ไฟล์นำเข้า) — การเงินหรือ CEO และต้องไม่ใช่ผู้บันทึก */
function certifyDenied(u, recordedBy) {
  if (!(isFinance(u) || u.role === 'ceo')) return 'finance_only';
  if (recordedBy === u.user_id) return 'cannot_certify_own_entry';
  return null;
}
/** Budget variance (Spec §7) = (Actual − Approved budget) ÷ Approved budget × 100 */
function budgetVariance(actual, budget) {
  const b = Number(budget); const a = Number(actual || 0);
  if (!Number.isFinite(b) || b <= 0) return null;
  return Math.round(((a - b) / b) * 1000) / 10;
}

/** Pipeline: ฝ่าย 1 + ผู้เห็นทุกฝ่าย เห็นทุกดีล · คนอื่นเห็นดีลที่ตนเป็นเจ้าของ */
function dealSeesAll(u) {
  return seesAll(u) || Boolean(u && u.department_code === 'BD');
}
function dealCreateDenied(u) {
  if (!u || u.role === 'board') return 'forbidden';
  return managesAll(u) || u.department_code === 'BD' || u.role === 'ceo_assistant' ? null : 'forbidden';
}
function canEditDeal(u, d) {
  if (!u || u.role === 'board') return false;
  return managesAll(u) || d.owner_id === u.user_id || d.created_by === u.user_id || isDirectorOf(u, d.department_id);
}
/** เงื่อนไขเปลี่ยนขั้น: Agreement ต้องมีวันลงนาม · Activation ต้องมีวันเริ่มใช้งาน · Lost ต้องมีเหตุผล */
function dealStageDenied(d, to, f = {}) {
  if (!DEAL_STAGES.includes(to)) return 'invalid_stage';
  if (to === d.stage) return 'same_stage';
  if (to === 'lost' && !(f.lost_reason || d.lost_reason)) return 'lost_reason_required';
  if (['agreement', 'activation', 'revenue'].includes(to) && !(f.agreement_signed_on || d.agreement_signed_on)) return 'agreement_date_required';
  if (['activation', 'revenue'].includes(to) && !(f.activated_on || d.activated_on)) return 'activation_date_required';
  return null;
}
function dealWeightedValue(d) {
  if (d.expected_value == null || d.stage === 'lost') return 0;
  const p = d.probability == null ? STAGE_PROBABILITY[d.stage] : Number(d.probability);
  return Math.round(Number(d.expected_value) * p) / 100;
}

/** รอบ OKR 'YYYY' หรือ 'YYYY-Qn' → { start, end } */
function objectiveRange(period) {
  const y = /^(\d{4})$/.exec(period || '');
  if (y) return { start: `${y[1]}-01-01`, end: `${y[1]}-12-31` };
  return /^\d{4}-Q[1-4]$/.test(period || '') ? periodRange(period) : null;
}
function objectiveDefineDenied(u, o) {
  return kpiDefineDenied(u, o);
}

module.exports = {
  ROLES, ROLE_TH, TASK_STATUSES, CLOSED, PRIORITIES, PROJECT_STATUSES, REVIEW_RESULT,
  seesAll, managesAll, isDirectorOf, canViewDepartment, canViewTask, createTaskDenied, canEditTask,
  statusChangeDenied, reviewDenied, bangkokToday, isOverdue, daysBetween, periodRange, currentPeriod,
  achievement, weightedAchievement, kpiApproveDenied, kpiSubmitDenied, kpiDefineDenied, canViewKpi,
  COST_CATEGORIES, REVENUE_SOURCES, DEAL_STAGES, STAGE_PROBABILITY, isFinance, financeSeesAll, canViewExpense, canViewBudget,
  budgetEditDenied, budgetApproveDenied, expenseCreateDenied, approvalLimit, expenseApproveDenied, expensePayDenied, certifyDenied,
  budgetVariance, dealSeesAll, dealCreateDenied, canEditDeal, dealStageDenied, dealWeightedValue, objectiveRange, objectiveDefineDenied,
};
