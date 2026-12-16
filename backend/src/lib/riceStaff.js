/**
 * ทีมพนักงานในระบบจัดซื้อ (Rice Procurement SDS R4 — db/grant_rice_roles_r4.sql)
 *   บทบาท: rice.warehouse (ผู้ดูแลคลัง) · rice.viewer (ดูอย่างเดียว)
 *
 *   gate(req, res, next)   ต่อหน้าเส้นทาง /ricetrade และ /storage/upload — ใช้เฉพาะ token ของพนักงาน (organization_member)
 *                          ตรวจ token + พนักงานยังทำงาน + บทบาท rice.* + เส้นทางที่บทบาทนั้นทำได้ แล้ววาง req.resolvedStaff
 *                          ให้ requireAuth แปลงเป็นองค์กรต้นสังกัด (req.subject = organization · req.actingStaff = พนักงาน)
 *                          token อื่น ๆ ผ่านไปตามเดิม (ไม่เปลี่ยนพฤติกรรมเดิม)
 *   allowed(role, method, path)   ฟังก์ชันล้วน — path เป็นส่วนหลัง /ricetrade
 */
const jwt = require('jsonwebtoken');

const ROLES = ['rice.warehouse', 'rice.viewer'];
const ROLE_TH = { 'rice.warehouse': 'ผู้ดูแลคลัง', 'rice.viewer': 'ดูอย่างเดียว' };

// งานคลัง: สต็อกรายล็อต จุดรวบรวม ผลตรวจล็อต การขึ้นของ/ใบชั่งต้นทาง — ไม่รวมงานการค้าและการเงิน
const WAREHOUSE_GET = [
  /^\/me$/, /^\/lots$/, /^\/lots\/[^/]+\/(movements|trace|passport)$/, /^\/centers$/, /^\/allocations\/mine$/, /^\/files\/[^/]+$/,
  /^\/stock-status$/, /^\/commodities$/, /^\/inspection-requests$/,
];
const WAREHOUSE_WRITE = [
  ['POST', /^\/lots$/], ['PUT', /^\/lots\/[^/]+$/], ['POST', /^\/lots\/[^/]+\/(adjust|block|unblock)$/], ['POST', /^\/lots\/process$/],
  ['POST', /^\/lots\/[^/]+\/quality-tests$/], ['POST', /^\/centers$/], ['PUT', /^\/centers\/[^/]+$/],
  ['POST', /^\/allocations\/[^/]+\/deliveries$/], ['POST', /^\/deliveries\/[^/]+\/tickets$/],
];
// งานที่พนักงานทุกบทบาททำไม่ได้แม้เป็นการอ่าน (จัดการทีมเป็นของบัญชีองค์กรเท่านั้น)
const OWNER_ONLY = [/^\/team(\/|$)/];

function allowed(role, method, path) {
  const p = path.replace(/\/+$/, '') || '/';
  if (OWNER_ONLY.some((re) => re.test(p))) return false;
  if (role === 'rice.viewer') return method === 'GET';
  if (role === 'rice.warehouse') {
    if (method === 'GET') return WAREHOUSE_GET.some((re) => re.test(p));
    return WAREHOUSE_WRITE.some(([m, re]) => m === method && re.test(p));
  }
  return false;
}

function gate({ prefix = '/ricetrade', uploadOnly = false } = {}) {
  return async (req, res, next) => {
    const header = req.get('authorization') || '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) return next();
    let payload;
    try { payload = jwt.verify(token, process.env.JWT_SECRET); } catch (e) { return next(); }
    if (!payload || payload.subjectType !== 'organization_member' || !payload.subjectId || (payload.typ && payload.typ !== 'access')) return next();
    try {
      // eslint-disable-next-line global-require
      const { withSessionContext, logAccess } = require('../db/pool');
      const m = await withSessionContext('organization_member', payload.subjectId, async (c) => {
        const row = (await c.query(
          `SELECT m.member_id, m.org_id, m.full_name, m.status, sr.role_code
             FROM identity.organization_member m
             LEFT JOIN identity.subject_role sr ON sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code LIKE 'rice.%'
            WHERE m.member_id = $1`, [payload.subjectId],
        )).rows[0];
        if (row) await logAccess(c, 'read', 'identity.organization_member', row.member_id);
        return row;
      });
      // อัปโหลดไฟล์: เฉพาะผู้ดูแลคลังของระบบจัดซื้อที่แปลงเป็นองค์กร — พนักงานโมดูลอื่นผ่านไปตามเดิม
      // อัปโหลดไฟล์: เฉพาะพนักงานระบบจัดซื้อที่ถูกตรวจ — พนักงานของโมดูลอื่นผ่านไปตามเดิม
      if (uploadOnly && (!m || !m.role_code)) return next();
      // พนักงานของโมดูลอื่น (เช่น สหกรณ์ ตัวแทน) ไม่ได้รับสิทธิ์ระบบจัดซื้อ
      if (!m || !m.role_code) return res.status(403).json({ error: 'staff_role_not_allowed' });
      if (m.status !== 'Active') return res.status(403).json({ error: 'staff_member_inactive' });
      const path = uploadOnly ? '/storage-upload' : req.originalUrl.split('?')[0].slice(prefix.length);
      const ok = uploadOnly ? (req.method === 'POST' && m.role_code === 'rice.warehouse') : allowed(m.role_code, req.method, path);
      if (!ok) return res.status(403).json({ error: 'staff_permission_denied', role_code: m.role_code });
      req.resolvedStaff = { memberId: m.member_id, orgId: m.org_id, roleCode: m.role_code, name: m.full_name };
      return next();
    } catch (err) { return next(err); }
  };
}

module.exports = { ROLES, ROLE_TH, allowed, gate };
