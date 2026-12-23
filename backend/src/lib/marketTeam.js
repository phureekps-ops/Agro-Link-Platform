/**
 * ทีมประจำสาขา ใช้ร่วมกันระหว่างพอร์ทัลร้านค้าและพอร์ทัลที่พัก (เดิมอยู่ใน routes/marketSeller.js)
 *   GET/POST /team · PUT /team/:id · POST /team/:id/deactivate — เฉพาะเจ้าของร้าน · พนักงานหนึ่งคนอยู่ได้พอร์ทัลเดียว (ตามชนิดของสาขาที่ดูแล)
 */
const crypto = require('crypto');

const { logAccess } = require('../db/pool');
const nationalIdLib = require('./nationalId');
const MS = require('./marketStaff');
const M = require('./marketCore');

const { fail, bad, str, text } = M;
const MAX_STAFF = 60;
function mount(router, { kind, roles, needOwner, read, write }) {
  const kinds = [].concat(kind);
  async function readTeam(c, me, b) {
    const role = str(b.role_code); if (!roles.includes(role)) bad('role_code');
    const ids = Array.isArray(b.branch_ids) ? [...new Set(b.branch_ids.map(str))] : []; if (!ids.length || ids.some((i) => !M.isUuid(i))) bad('branch_ids');
    if ((await c.query('SELECT count(*)::int AS n FROM market.branch WHERE org_id = $1 AND kind = ANY($3::text[]) AND branch_id = ANY($2::uuid[])', [me, ids, kinds])).rows[0].n !== ids.length) bad('branch_ids');
    return { role, ids };
  }
  async function setTeam(c, id, { role, ids }) {
    await c.query('SELECT identity.set_market_staff_role($1, $2)', [id, role]); await c.query('DELETE FROM market.branch_staff WHERE member_id = $1', [id]);
    await c.query('INSERT INTO market.branch_staff (member_id, branch_id) SELECT $1, unnest($2::uuid[])', [id, ids]);
  }
  const staffOf = async (c, me, id) => (M.isUuid(id) ? (await c.query(`SELECT m.member_id, m.full_name, m.status FROM identity.organization_member m WHERE m.member_id = $1 AND m.org_id = $2
     AND EXISTS (SELECT 1 FROM identity.subject_role r WHERE r.subject_type = 'organization_member' AND r.subject_id = m.member_id AND r.role_code LIKE 'market.%')
     AND EXISTS (SELECT 1 FROM market.branch_staff s JOIN market.branch b USING (branch_id) WHERE s.member_id = m.member_id AND b.kind = ANY($3::text[])) FOR UPDATE`, [id, me, kinds])).rows[0] : null) || fail(404, 'staff_not_found');
  router.get('/team', read(async (c, me, x, req) => {
    needOwner(req);
    const team = (await c.query(`SELECT m.member_id, m.full_name, m.status, r.role_code, ARRAY(SELECT s.branch_id FROM market.branch_staff s WHERE s.member_id = m.member_id) AS branch_ids FROM identity.organization_member m
       JOIN identity.subject_role r ON r.subject_type = 'organization_member' AND r.subject_id = m.member_id AND r.role_code LIKE 'market.%' WHERE m.org_id = $1 AND EXISTS (SELECT 1 FROM market.branch_staff s JOIN market.branch b USING (branch_id) WHERE s.member_id = m.member_id AND b.kind = ANY($2::text[])) ORDER BY (m.status = 'Active') DESC, m.created_at`, [me, kinds])).rows;
    await logAccess(c, 'read', 'identity.organization_member', null);
    return { team: team.map((t) => ({ ...t, role_th: MS.ROLE_TH[t.role_code] })), roles: roles.map((r) => ({ role_code: r, role_th: MS.ROLE_TH[r] })), max: MAX_STAFF };
  }));
  router.post('/team', write(async (c, me, x, req, b) => {
    needOwner(req); const name = text(b.full_name, 'full_name', 3, 120); const nid = str(b.national_id).replace(/\D/g, ''); if (nid.length !== 13) bad('national_id'); const t = await readTeam(c, me, b);
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('market_team:' || $1::text))`, [me]);
    if ((await c.query(`SELECT count(DISTINCT s.member_id)::int AS n FROM market.branch_staff s JOIN identity.organization_member m USING (member_id) WHERE m.org_id = $1 AND m.status = 'Active'`, [me])).rows[0].n >= MAX_STAFF) fail(409, 'team_limit', { max: MAX_STAFF });
    if ((await c.query(`SELECT 1 FROM identity.organization_member WHERE org_id = $1 AND national_id_hash = ANY($2::text[]) AND status = 'Active' AND auth_subject_id IS NOT NULL`, [me, nationalIdLib.candidates(nid)])).rowCount) fail(409, 'staff_exists');
    const h = nationalIdLib.hash(nid); const login = `oidc|staff-${crypto.randomUUID()}`;
    const id = (await c.query(`INSERT INTO identity.organization_member (org_id, full_name, national_id_hash, role_in_org, auth_subject_id, status) VALUES ($1, $2, $3, 'Staff', $4, 'Active') RETURNING member_id`, [me, name, h.hash, login])).rows[0].member_id;
    await nationalIdLib.markVersion(c, 'identity.organization_member', id, h.v); await setTeam(c, id, t);
    await M.log(c, { org: me, subject: 'staff', id, action: 'added', detail: { name, role: t.role }, actor: x.actor });
    return { member_id: id, login_code: login, role_code: t.role };
  }, 201));
  router.put('/team/:id', write(async (c, me, x, req, b) => {
    needOwner(req); const s = await staffOf(c, me, req.params.id); if (s.status !== 'Active') fail(409, 'staff_inactive'); const t = await readTeam(c, me, b); await setTeam(c, s.member_id, t);
    await M.log(c, { org: me, subject: 'staff', id: s.member_id, action: 'updated', detail: { name: s.full_name, role: t.role }, actor: x.actor }); return { ok: true };
  }));
  router.post('/team/:id/deactivate', write(async (c, me, x, req) => {
    needOwner(req); const s = await staffOf(c, me, req.params.id); await c.query('SELECT identity.deactivate_staff_member($1)', [s.member_id]);
    await M.log(c, { org: me, subject: 'staff', id: s.member_id, action: 'deactivated', detail: { name: s.full_name }, actor: x.actor }); return { ok: true };
  }));
}
module.exports = { mount };
