const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const LS = require('../lib/logisticsStaff');
const RG = require('../lib/rig');
const WP = require('../lib/workProof');
const TJ = require('./transportJobs');
const { fail, str, needUuid, wrap, txn, ACTOR_NAME } = require('../lib/logisticsCommon');

/**
 * หางรถ ตู้สินค้า และภาระคืน (ระบบขนส่งรวม ช่วง 7 · lib/rig.js) · mount ที่ /transport-network
 *   GET  /equipment                    หาง/ตู้ขององค์กร: ว่าง/จอง/อยู่กับใคร · POST /equipment { kind, registry_no, … } · PUT /equipment/:id · POST /equipment/:id/status { status } · GET /equipment/:id/log
 *   POST /jobs/:id/rig                 ผู้เรียกรถ: หาง/ตู้ที่ตนจัดหา { trailer_id?, container_id? | container_no } · แก้เลขซีลหลังตรวจ { seal_no, reason }
 *   POST /carrier/jobs/:id/rig         ผู้ขนส่ง: หาง/ตู้ของตน (จัดพร้อมรถได้ที่ /carrier/jobs/:id/assign { …, rig })
 *   GET  /returns?scope=open|closed    ภาระคืนที่เกี่ยวข้องกับตน · GET /returns/:id
 *   POST /returns/:id/ready            ตู้ว่างแล้ว · PUT /returns/:id { due_at?, depot? } · POST /returns/:id/job เรียกรถไปคืน
 *   POST /returns/:id/close            { kind: returned|transferred, receipt_no, files, note? } — ไม่มีเลขใบรับและไฟล์ ปิดไม่ได้
 * ทีมงาน · mount ที่ /admin/returns   GET / ภาระคืนที่ค้างทั้งระบบ · POST /:id/close
 */
const router = express.Router(); const admin = express.Router();
const db = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, fn);
const who = (req) => ({ type: req.subject.subjectType, id: req.subject.subjectId });
const actorOf = (req) => (req.subject.subjectType === 'organization' ? LS.actor(req) : req.subject.subjectType === 'platform' ? 'platform' : `farmer:${req.subject.subjectId}`);
const org = (req) => (req.subject.subjectType === 'organization' ? req.subject.subjectId : fail(403, 'organization_required'));
const run = (fn, code) => wrap((req) => db(req, (c) => txn(c, () => fn(req, c))), code);

// ---------------------------------------------------------------- ทะเบียน
router.get('/equipment', requireAuth, wrap((req) => db(req, async (c) => ({ equipment: await RG.listEquipment(c, org(req)), trailer_types: RG.TRAILER, container_types: RG.CONTAINER, sizes: RG.SIZES }))));
router.post('/equipment', requireAuth, run(async (req, c) => {
  if ((await c.query('SELECT count(*)::int AS k FROM logistics.equipment WHERE org_id = $1', [org(req)])).rows[0].k >= 2000) fail(409, 'equipment_limit', { max: 2000 });
  const e = await RG.register(c, org(req), req.body, actorOf(req)); await logAccess(c, 'write', 'logistics.equipment', e.equipment_id); return { equipment_id: e.equipment_id };
}, 201));
const mine = async (c, req) => { needUuid(req.params.id, 'equipment_not_found'); const e = await RG.lockEquipment(c, req.params.id); if (e.org_id !== org(req)) fail(404, 'equipment_not_found'); return e; };
const inUse = async (c, e) => (await c.query(`SELECT 1 FROM logistics.custody WHERE resource_key = $1 AND end_at IS NULL UNION ALL SELECT 1 FROM logistics.return_task WHERE resource_key = $1 AND closed_at IS NULL UNION ALL SELECT 1 FROM logistics.resource_booking WHERE resource_key = $1 AND status = 'active' LIMIT 1`, [e.key])).rowCount > 0;
router.put('/equipment/:id', requireAuth, run(async (req, c) => {
  const e = await mine(c, req); const v = RG.readEquipment({ ...req.body, kind: e.kind }); const cols = Object.keys(v).filter((k) => k !== 'kind');
  // เลขและขนาดผูกกับการจองและการครอบครอง: เปลี่ยนได้เมื่อไม่มีงานค้าง
  if (['registry_no', 'plate_province', 'size', 'type'].some((k) => (e[k] || null) !== (v[k] || null)) && await inUse(c, e)) fail(409, 'equipment_in_use');
  try { await c.query(`UPDATE logistics.equipment SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE equipment_id = $1`, [e.equipment_id, ...cols.map((k) => v[k])]); } catch (err) { if (err.code === '23505') fail(409, 'equipment_exists', { registry_no: v.registry_no }); throw err; }
  await RG.log(c, e.equipment_id, 'updated', { actor: actorOf(req) }); return { ok: true };
}));
router.post('/equipment/:id/status', requireAuth, run(async (req, c) => {
  const e = await mine(c, req); const to = str(req.body && req.body.status); if (!['active', 'inactive'].includes(to)) fail(400, 'invalid_status'); if (to === 'inactive' && await inUse(c, e)) fail(409, 'equipment_in_use');
  await c.query('UPDATE logistics.equipment SET status = $2, updated_at = now() WHERE equipment_id = $1', [e.equipment_id, to]); await RG.log(c, e.equipment_id, to, { actor: actorOf(req) }); return { ok: true, status: to };
}));
router.get('/equipment/:id/log', requireAuth, wrap((req) => db(req, async (c) => {
  needUuid(req.params.id, 'equipment_not_found'); const e = (await RG.listEquipment(c, org(req), { id: req.params.id }))[0] || fail(404, 'equipment_not_found');
  return { equipment: e, log: (await c.query(`SELECT l.log_id, l.action, l.detail, l.created_at, j.job_no, ${ACTOR_NAME} AS actor_name FROM logistics.equipment_log l LEFT JOIN procurement.transport_job j ON j.job_id = l.job_id WHERE l.equipment_id = $1 ORDER BY l.log_id DESC LIMIT 200`, [req.params.id])).rows };
})));

// ---------------------------------------------------------------- ใส่หาง/ตู้ให้งาน
const jobFor = async (c, req, col, id) => { needUuid(req.params.id, 'job_not_found'); return (await c.query(`SELECT * FROM procurement.transport_job WHERE job_id = $1 AND ${col} = $2 FOR UPDATE`, [req.params.id, id])).rows[0] || fail(404, 'job_not_found'); };
const setOn = async (c, j, req, role) => { await RG.setRig(c, j, req.body || {}, { role, org: req.subject.subjectType === 'organization' ? req.subject.subjectId : null, actor: actorOf(req) }); return { ok: true, rig: (await RG.view(c, [j.job_id])).get(j.job_id) }; };
router.post('/jobs/:id/rig', requireAuth, run(async (req, c) => setOn(c, await jobFor(c, req, TJ.requesterOf(req).col, req.subject.subjectId), req, 'requester')));
router.post('/carrier/jobs/:id/rig', requireAuth, run(async (req, c) => setOn(c, await jobFor(c, req, 'carrier_org_id', org(req)), req, 'carrier')));

// ---------------------------------------------------------------- ภาระคืน
const RELATED = `($1::text = 'platform' OR ($1 = 'organization' AND $2::uuid IN (t.responsible_org_id, j.requester_org_id, e.org_id, k.carrier_org_id, u.holder_org_id)) OR ($1 = 'farmer' AND $2::uuid IN (t.responsible_farmer_id, j.requester_farmer_id)))`;
async function tasks(c, s, { closed = false, id = null, q = '', demo = false } = {}) {
  const rows = (await c.query(`${RG.TASK_SQL} WHERE ${RELATED} AND ($1 <> 'platform' OR $6 = procurement.is_demo_org(e.org_id)) AND ($3::uuid IS NULL OR t.task_id = $3) AND ($3::uuid IS NOT NULL OR (t.closed_at IS NOT NULL) = $4) AND ($5 = '' OR concat_ws(' ', t.task_no, e.registry_no, j.job_no, h.name, o.org_name) ILIKE '%' || replace(replace($5, '%', ''), '_', '\\_') || '%')
     ORDER BY t.closed_at DESC NULLS FIRST, t.due_at NULLS LAST, t.created_at LIMIT 300`, [s.type, s.id, id, closed, q, demo])).rows;
  const f = await WP.filesOf(c, 'return', rows.filter((t) => t.closed_at).map((t) => t.task_id)); const out = [];
  for (const t of rows) out.push({ ...RG.taskOut(t), my_role: await RG.taskRole(c, t, s), files: f(t.task_id) }); // eslint-disable-line no-await-in-loop
  return out;
}
router.get('/returns', requireAuth, wrap((req) => db(req, async (c) => ({ now: new Date(), returns: await tasks(c, who(req), { closed: req.query.scope === 'closed', q: str(req.query.q).slice(0, 80) }) }))));
router.get('/returns/:id', requireAuth, wrap((req) => db(req, async (c) => { needUuid(req.params.id, 'return_not_found'); return (await tasks(c, who(req), { id: req.params.id }))[0] || fail(404, 'return_not_found'); })));
/** ภาระที่ล็อกแล้ว + ฝ่ายของผู้เรียก — ไม่เกี่ยวข้อง = 404 */
const own = async (c, req, roles) => { const t = await RG.lockTask(c, req.params.id); const role = await RG.taskRole(c, t, who(req)); if (!role) fail(404, 'return_not_found'); if (role !== 'platform' && !roles.includes(role)) fail(403, 'return_role_denied', { role }); return { t, role }; };
router.post('/returns/:id/ready', requireAuth, run(async (req, c) => {
  const { t } = await own(c, req, ['responsible', 'requester', 'holder']); if (t.closed_at) fail(409, 'return_closed'); if (t.state !== 'in_use') return { ok: true, ready: 0 };
  const u = (await c.query(`SELECT u.*, j.status AS job_status FROM logistics.custody u JOIN procurement.transport_job j ON j.job_id = u.job_id WHERE u.resource_key = $1 AND u.end_at IS NULL`, [t.resource_key])).rows[0]; if (!u) fail(409, 'custody_closed'); if (u.holder_kind === 'carrier' && !['delivered', 'completed'].includes(u.job_status)) fail(409, 'still_loaded');
  return RG.emptied(c, u, actorOf(req));
}));
router.put('/returns/:id', requireAuth, run(async (req, c) => {
  const { t, role } = await own(c, req, ['responsible', 'requester']); if (t.closed_at) fail(409, 'return_closed'); const b = req.body || {}; const set = {};
  // เงื่อนไขที่ตกลงไว้แล้ว: แก้ได้เฉพาะผู้เรียกรถ (ผู้ให้ตู้) · ผู้รับผิดชอบเติมช่องที่ยังว่างได้
  if (b.due_at !== undefined) { if (t.due_at && role === 'responsible' && t.responsible_org_id !== (await c.query('SELECT requester_org_id FROM procurement.transport_job WHERE job_id = $1', [t.job_id])).rows[0].requester_org_id) fail(403, 'requester_only'); const d = new Date(b.due_at); if (Number.isNaN(d.getTime()) || d <= new Date()) fail(400, 'invalid_input', { field: 'due_at' }); set.due_at = d; set.alerted = []; }
  if (b.depot !== undefined) { if (t.depot && role === 'responsible') fail(403, 'requester_only'); set.depot = JSON.stringify(await RG.readDepot(c, b.depot, req.subject.subjectType === 'organization' ? req.subject.subjectId : null)); }
  const cols = Object.keys(set); if (!cols.length) fail(400, 'invalid_input', { field: 'due_at' });
  await c.query(`UPDATE logistics.return_task SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE task_id = $1`, [t.task_id, ...cols.map((k) => set[k])]);
  await RG.log(c, t.equipment_id, 'return_terms', { jobId: t.job_id, detail: { task_no: t.task_no, due_at: set.due_at }, actor: actorOf(req) }); return { ok: true };
}));
router.post('/returns/:id/job', requireAuth, run(async (req, c) => {
  const { t } = await own(c, req, ['responsible']); const me = TJ.requesterOf(req); const x = await RG.returnBody(c, t, req.body || {}, me.type === 'organization' ? me.id : null);
  const j = await TJ.insertJob(c, me, { ...TJ.parseJob(x.body), rig: { row: x.rig }, returnTasks: [t.task_id, x.mate && x.mate.key].filter(Boolean) });
  return j;
}, 201));
const close = async (req, c, roles) => { const { t } = await own(c, req, roles); const r = await RG.closeReturn(c, t, req.body || {}, { actor: actorOf(req) }); await logAccess(c, 'write', 'logistics.return_task', t.task_id); return r; };
router.post('/returns/:id/close', requireAuth, run((req, c) => close(req, c, ['responsible', 'holder', 'owner'])));

admin.use(requireAuth, requirePlatform);
admin.get('/', wrap((req) => db(req, async (c) => ({ now: new Date(), returns: await tasks(c, { type: 'platform', id: null }, { closed: req.query.scope === 'closed', q: str(req.query.q).slice(0, 80), demo: req.query.demo === '1' }), settings: (await c.query('SELECT return_alert_hours, sell_window_hours FROM logistics.transport_settings')).rows[0] }))));
admin.put('/settings', run(async (req, c) => {
  const b = req.body || {}; const h = Array.isArray(b.return_alert_hours) ? [...new Set(b.return_alert_hours.map(Number))].sort((x, y) => y - x) : []; const s = Number(b.sell_window_hours);
  if (!h.length || h.length > 5 || h.some((x) => !Number.isInteger(x) || x < 1 || x > 240)) fail(400, 'invalid_input', { field: 'return_alert_hours' }); if (!Number.isInteger(s) || s < 1 || s > 720) fail(400, 'invalid_input', { field: 'sell_window_hours' });
  await c.query(`UPDATE logistics.transport_settings SET return_alert_hours = $1, sell_window_hours = $2, updated_by = 'platform', updated_at = now()`, [h, s]); return { ok: true };
}));
admin.post('/:id/close', run((req, c) => close(req, c, [])));

module.exports = router; module.exports.admin = admin;
