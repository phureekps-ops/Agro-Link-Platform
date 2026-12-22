const express = require('express');
const crypto = require('crypto');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const nationalIdLib = require('../lib/nationalId');
const LS = require('../lib/logisticsStaff');
const { httpErr } = require('../lib/fleetBooking');

/**
 * ทีมพนักงานของบริษัทขนส่ง (ระบบขนส่งรวม ช่วง 2 · db/grant_logistics_queue_lg2.sql) · mount ที่ /logistics
 *   GET  /whoami                ชื่อองค์กร + พนักงานที่เข้าระบบ (null = บัญชีองค์กร)
 *   GET  /team · POST /team { full_name, national_id, role_code } → login_code (แสดงครั้งเดียว)
 *   POST /team/:id/role { role_code } · POST /team/:id/deactivate      — บัญชีองค์กรเท่านั้น
 */
const router = express.Router();
router.use(['/whoami', '/team'], requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_STAFF = 30;
const fail = (status, error, extra) => { throw httpErr(status, error, extra); };
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const wrap = (fn, code = 200) => async (req, res, next) => {
  try { res.status(code).json(await fn(req)); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
async function txn(c, fn) {
  await c.query('BEGIN');
  try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
}
/** บัญชีองค์กรของผู้ขนส่งที่ยืนยันแล้วเท่านั้น */
const owner = (req, fn) => {
  if (req.actingStaff) fail(403, 'staff_permission_denied');
  const me = req.subject.subjectId;
  return withSessionContext('organization', me, async (c) => {
    // สหกรณ์ที่ยืนยันแล้วเพิ่มเจ้าหน้าที่ศูนย์/ผู้ดูแลคิวได้ (ช่วง 6) แม้ไม่ใช่ผู้ขนส่ง
    if (!(await c.query(`SELECT procurement.is_transport_provider($1) OR EXISTS (SELECT 1 FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id WHERE o.org_id = $1 AND o.kyb_status = 'Verified' AND r.role_type = 'Cooperative' AND r.status = 'Verified') AS ok`, [me])).rows[0].ok) fail(403, 'not_transport_member');
    return fn(c, me);
  });
};
async function staffOf(c, me, id, lock = '') {
  if (!UUID_RE.test(str(id))) fail(404, 'staff_not_found');
  const r = (await c.query(
    `SELECT m.member_id, m.status, sr.role_code FROM identity.organization_member m
       JOIN identity.subject_role sr ON sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code LIKE 'logistics.%'
      WHERE m.member_id = $1 AND m.org_id = $2 AND m.auth_subject_id IS NOT NULL ${lock}`, [id, me],
  )).rows[0];
  return r || fail(404, 'staff_not_found');
}

router.get('/whoami', wrap((req) => withSessionContext('organization', req.subject.subjectId, async (c) => {
  const o = (await c.query('SELECT org_id, org_name FROM identity.organization WHERE org_id = $1', [req.subject.subjectId])).rows[0] || {};
  const s = req.actingStaff;
  return { ...o, staff: s ? { member_id: s.memberId, name: s.name, role_code: s.roleCode, role_th: LS.ROLE_TH[s.roleCode] || s.roleCode } : null };
})));

router.get('/team', wrap((req) => owner(req, async (c, me) => {
  const team = (await c.query(
    `SELECT m.member_id, m.full_name, m.status, m.created_at, sr.role_code FROM identity.organization_member m
       JOIN identity.subject_role sr ON sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code LIKE 'logistics.%'
      WHERE m.org_id = $1 AND m.auth_subject_id IS NOT NULL ORDER BY (m.status = 'Active') DESC, m.created_at`, [me],
  )).rows.map((r) => ({ ...r, role_th: LS.ROLE_TH[r.role_code] || r.role_code }));
  await logAccess(c, 'read', 'identity.organization_member', null);
  return { team, roles: LS.ROLES.map((r) => ({ role_code: r, role_th: LS.ROLE_TH[r] })), max: MAX_STAFF };
})));

router.post('/team', wrap((req) => owner(req, (c, me) => txn(c, async () => {
  const b = req.body || {};
  const name = str(b.full_name);
  if (name.length < 3 || name.length > 120) fail(400, 'invalid_full_name');
  const nid = str(b.national_id).replace(/\D/g, '');
  if (nid.length !== 13) fail(400, 'invalid_national_id');
  const role = str(b.role_code);
  if (!LS.ROLES.includes(role)) fail(400, 'invalid_role_code');
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('logistics_team:' || $1::text))`, [me]);
  const k = (await c.query(
    `SELECT count(*)::int AS k FROM identity.organization_member m JOIN identity.subject_role sr ON sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code LIKE 'logistics.%'
      WHERE m.org_id = $1 AND m.status = 'Active'`, [me],
  )).rows[0].k;
  if (k >= MAX_STAFF) fail(409, 'team_limit', { max: MAX_STAFF });
  const dup = (await c.query(
    `SELECT 1 FROM identity.organization_member WHERE org_id = $1 AND national_id_hash = ANY($2::text[]) AND status = 'Active' AND auth_subject_id IS NOT NULL`,
    [me, nationalIdLib.candidates(nid)],
  )).rowCount;
  if (dup) fail(409, 'staff_exists');
  const h = nationalIdLib.hash(nid);
  const login = `oidc|staff-${crypto.randomUUID()}`;
  const m = (await c.query(
    `INSERT INTO identity.organization_member (org_id, full_name, national_id_hash, role_in_org, auth_subject_id, status)
     VALUES ($1, $2, $3, 'Staff', $4, 'Active') RETURNING member_id`, [me, name, h.hash, login],
  )).rows[0];
  await nationalIdLib.markVersion(c, 'identity.organization_member', m.member_id, h.v);
  await c.query('SELECT identity.set_logistics_staff_role($1, $2)', [m.member_id, role]);
  await logAccess(c, 'write', 'identity.organization_member', m.member_id);
  return { member_id: m.member_id, login_code: login, role_code: role };
})), 201));

router.post('/team/:id/role', wrap((req) => owner(req, (c, me) => txn(c, async () => {
  const role = str(req.body && req.body.role_code);
  if (!LS.ROLES.includes(role)) fail(400, 'invalid_role_code');
  const s = await staffOf(c, me, req.params.id, 'FOR UPDATE OF m');
  if (s.status !== 'Active') fail(409, 'staff_inactive');
  await c.query('SELECT identity.set_logistics_staff_role($1, $2)', [s.member_id, role]);
  await logAccess(c, 'write', 'identity.organization_member', s.member_id);
  return { ok: true, role_code: role };
}))));

router.post('/team/:id/deactivate', wrap((req) => owner(req, (c, me) => txn(c, async () => {
  const s = await staffOf(c, me, req.params.id);
  await c.query('SELECT identity.deactivate_staff_member($1)', [s.member_id]);
  await logAccess(c, 'write', 'identity.organization_member', s.member_id);
  return { ok: true, status: 'Inactive' };
}))));

module.exports = router;
