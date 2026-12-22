/**
 * ผู้เรียกฝั่งร้านค้าในตลาดหลายหมวด (routes/marketSeller.js · routes/marketSales.js)
 *   เจ้าของร้าน = token องค์กรที่ยืนยันแล้วและมีบทบาท InputSupplier · พนักงานสาขา = ผ่าน lib/marketStaff.js มาแล้ว
 *   fn(c, me, x, req, body): me = org_id ของร้าน · x.branches = null (ทุกสาขา) หรือสาขาที่พนักงานดูแล · x.actor ใช้ลงบันทึก
 */
const { withSessionContext, logAccess } = require('../db/pool');
const { wrap, txn } = require('./logisticsCommon');
const SP = require('./supplierPlan');
const { fail, str, isUuid } = require('./marketCore');
const { again } = require('./marketSale');

const who = (req) => (req.actingStaff ? `staff:${req.actingStaff.memberId}` : `org:${req.subject.subjectId}`);
const needOwner = (req) => { if (req.actingStaff) fail(403, 'staff_permission_denied'); };
const db = (req, fn, { tx = false } = {}) => withSessionContext('organization', req.subject.subjectId, async (c) => {
  const me = req.subject.subjectId;
  const o = (await c.query(`SELECT o.org_name, o.kyb_status, (SELECT r.status FROM identity.organization_role r WHERE r.org_id = o.org_id AND r.role_type = 'InputSupplier') AS role FROM identity.organization o WHERE o.org_id = $1`, [me])).rows[0];
  if (!o) fail(403, 'input_supplier_subject_required');
  if (o.kyb_status !== 'Verified') fail(403, 'kyb_not_verified', { kyb_status: o.kyb_status, org_name: o.org_name });
  if (o.role !== 'Verified') fail(403, 'role_not_verified', { role_type: 'InputSupplier', role_status: o.role, org_name: o.org_name });
  const ctx = { orgName: o.org_name, branches: req.actingStaff ? req.marketBranches || [] : null, actor: who(req) };
  try { return tx ? await txn(c, () => fn(c, me, ctx)) : await fn(c, me, ctx); } catch (e) { if (e instanceof SP.PlanError) fail(e.status, e.body.error, e.body); throw e; }
});
const read = (fn) => wrap((req) => db(req, (c, me, x) => fn(c, me, x, req)));
const write = (fn, code = 200) => wrap((req) => again(() => db(req, async (c, me, x) => { const r = await fn(c, me, x, req, req.body || {}); await logAccess(c, 'write', 'market', me); return r; }, { tx: true })), code);
async function branchOf(c, me, x, id, { lock = '' } = {}) {
  const b = isUuid(id) && (!x.branches || x.branches.includes(str(id))) ? (await c.query(`SELECT * FROM market.branch WHERE branch_id = $1 AND org_id = $2 ${lock}`, [str(id), me])).rows[0] : null;
  return b || fail(404, 'branch_not_found');
}
module.exports = { who, needOwner, db, read, write, branchOf };
