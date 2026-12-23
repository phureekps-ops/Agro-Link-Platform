/**
 * Provincial Portal — ผู้ใช้พอร์ทัลตัวแทน (ระยะ 1 + ระยะ 3 ทีม)
 *   เจ้าของ = บัญชีองค์กรตัวแทน (subjectType organization) — ทำได้ทุกอย่าง
 *   ทีม = พนักงานรายคน (subjectType organization_member, db/grant_provincial_agent_p3.sql) ตามบทบาท
 *     agent.manager ผู้จัดการสำนักงาน · agent.sales ฝ่ายขายและดูแลสมาชิก · agent.finance ฝ่ายบัญชี (เห็นเฉพาะรายได้) · agent.dock ผู้ประสานงานตลาด (เห็นเฉพาะหน้าลงสินค้า) · agent.viewer ดูอย่างเดียว
 *   ทุกคนในทีมเห็นทุกจังหวัดในเขตของตัวแทน · ข้อมูลที่เห็นตามข้อตัดสินใจข้อ 7 เหมือนเจ้าของ
 */
const { withSessionContext } = require('../db/pool');
const PV = require('./provincial');

const ROLE_TH = { owner: 'CEO จังหวัด', 'agent.manager': 'ผู้จัดการสำนักงาน', 'agent.sales': 'ฝ่ายขายและดูแลสมาชิก', 'agent.finance': 'ฝ่ายบัญชี', 'agent.dock': 'ผู้ประสานงานตลาด', 'agent.viewer': 'ดูอย่างเดียว' };
const STAFF_ROLES = ['agent.manager', 'agent.sales', 'agent.finance', 'agent.dock', 'agent.viewer'];
/**
 * view       ภาพรวม สมาชิก สหกรณ์เป้าหมาย หน้าเว็บ (อ่าน)
 * invite     สร้าง/เปิดปิดลิงก์ชวนสมัครของตน
 * invite_all เห็น/จัดการลิงก์ของทุกคน
 * page       แก้หน้าเว็บจังหวัดและส่งตรวจ
 * revenue    ส่วนแบ่งรายได้และใบแจ้งยอด
 * team       จัดการทีม
 * lead_own   ดูแลผู้มุ่งหวังที่ตนรับผิดชอบ
 * lead_view  เห็น Pipeline ของทุกคน (อ่าน)
 * lead_all   แก้/มอบหมายผู้มุ่งหวังของทุกคน
 * advisor_view   ที่ปรึกษาธุรกิจจังหวัด: รายชื่อ สมาชิกที่แนะนำ และยอดเงิน (lib/provincialAdvisor.js)
 * advisor_manage แต่งตั้ง กำหนดอัตรา ระงับ ให้พ้นตำแหน่ง — เฉพาะเจ้าของบัญชี
 * advisor_pay    ตรวจเอกสารและบันทึกการจ่ายที่ปรึกษา
 * dock       หน้าลงสินค้า: รับรถ นับของ ส่งมอบ (ไม่เห็นราคา · lib/marketLanding.js) · dock_manage เปิด/แก้จุดลงสินค้า
 * contract   อ่าน กรอก และส่งสัญญาแต่งตั้งตัวแทนจังหวัด — เฉพาะเจ้าของบัญชี
 * export     ขอและดาวน์โหลดไฟล์รายชื่อสมาชิกที่ส่วนกลางอนุมัติ
 */
const PERMS = {
  owner: ['view', 'invite', 'invite_all', 'page', 'revenue', 'team', 'lead_own', 'lead_view', 'lead_all', 'export', 'advisor_view', 'advisor_manage', 'advisor_pay', 'contract', 'dock', 'dock_manage'],
  'agent.manager': ['view', 'invite', 'invite_all', 'page', 'revenue', 'team', 'lead_own', 'lead_view', 'lead_all', 'export', 'advisor_view', 'advisor_pay', 'dock', 'dock_manage'],
  'agent.sales': ['view', 'invite', 'lead_own'],
  'agent.finance': ['revenue', 'advisor_view', 'advisor_pay'],
  'agent.dock': ['dock'],
  'agent.viewer': ['view', 'lead_view'],
};
const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };

/** session ของคำขอ (เจ้าของหรือพนักงาน) */
const db = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, fn);

/**
 * องค์กรตัวแทนที่ผ่าน KYB + บทบาทอนุมัติแล้ว และผู้ใช้ (เจ้าของ/พนักงาน) · perm = สิทธิ์ที่ต้องมี
 * คืน org พร้อม org.me = { kind, role, role_th, member_id, name, label, perms }
 */
async function agent(c, req, perm = 'view') {
  let orgId = req.subject.subjectId;
  let me = { kind: 'owner', role: 'owner', member_id: null, name: null };
  if (req.subject.subjectType === 'organization_member') {
    const m = (await c.query(
      `SELECT m.member_id, m.org_id, m.full_name, m.status,
              (SELECT sr.role_code FROM identity.subject_role sr WHERE sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id
                  AND sr.role_code LIKE 'agent.%' ORDER BY sr.role_code LIMIT 1) AS role_code
         FROM identity.organization_member m WHERE m.member_id = $1`, [req.subject.subjectId],
    )).rows[0];
    if (!m) fail(403, 'staff_member_not_found');
    if (m.status !== 'Active') fail(403, 'staff_member_inactive');
    if (!m.role_code) fail(403, 'staff_member_no_operational_role');
    orgId = m.org_id;
    me = { kind: 'staff', role: m.role_code, member_id: m.member_id, name: m.full_name };
  } else if (req.subject.subjectType !== 'organization') {
    fail(403, 'agent_subject_required');
  }
  const org = (await c.query('SELECT org_id, org_name, org_type, kyb_status FROM identity.organization WHERE org_id = $1', [orgId])).rows[0];
  if (!org) fail(403, 'agent_subject_required');
  if (me.kind === 'staff' && org.org_type !== 'ProvincialAgent') fail(403, 'agent_subject_required');
  if (org.kyb_status !== 'Verified') fail(403, 'kyb_not_verified', { kyb_status: org.kyb_status, org_name: org.org_name });
  const role = (await c.query(`SELECT status FROM identity.organization_role WHERE org_id = $1 AND role_type = 'ProvincialAgent'`, [org.org_id])).rows[0];
  if (!role || role.status !== 'Verified') fail(403, 'role_not_verified', { role_type: 'ProvincialAgent', role_status: role ? role.status : null, org_name: org.org_name });
  me.perms = PERMS[me.role] || [];
  me.role_th = ROLE_TH[me.role] || me.role;
  me.label = me.kind === 'staff' ? `staff:${me.member_id}` : `org:${org.org_id}`;
  if (perm && !me.perms.includes(perm)) fail(403, 'agent_permission_denied', { perm });
  org.me = me;
  return org;
}

/** จังหวัดที่ขอ ต้องอยู่ในเขตที่ทำงานได้ (404 ไม่ใช่ 403 — 403 ทำให้พอร์ทัลออกจากระบบ) */
async function scope(c, req, perm = 'view') {
  const org = await agent(c, req, perm);
  const code = PV.str(req.query.province || (req.body && req.body.province));
  const t = (await PV.territories(c, org.org_id)).find((x) => x.province_code === code);
  if (!t) fail(404, 'province_not_assigned');
  if (!PV.LIVE.includes(t.status)) fail(409, 'territory_suspended');
  return { org, t };
}

const route = (fn, code = 200) => async (req, res, next) => {
  try { res.status(code).json(await fn(req)); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
};

module.exports = { ROLE_TH, STAFF_ROLES, PERMS, fail, db, agent, scope, route };
