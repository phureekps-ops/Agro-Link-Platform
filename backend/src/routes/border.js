const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const LS = require('../lib/logisticsStaff');
const BD = require('../lib/border');
const RD = require('../lib/roadDistance');
const WP = require('../lib/workProof');
const NT = require('../lib/workNotify');
const TJ = require('./transportJobs');
const { fail, str, needUuid, isDate, wrap, txn, PROVINCES, ACTOR_NAME } = require('../lib/logisticsCommon');

/**
 * งานข้ามแดน (ระบบขนส่งรวม ช่วง 8 · lib/border.js) · mount ที่ /transport-network
 *   GET  /borders                          ด่านที่เปิดใช้ + ข้ามแดนด้วยรถไทยเปิดหรือยัง
 *   GET  /border-jobs/:id                  ข้อมูลข้ามแดน ประวัติ หลักฐานปล่อย ลายเซ็นส่งมอบ (ผู้เรียกรถ ผู้ขนส่งของงาน ทีมงาน)
 *   PUT  /jobs/:id/border                  ผู้เรียกรถแก้เลขเอกสาร ซีล (ต้องมีเหตุผล) เวลา ข้อมูลช่วงลาว ก่อนรับสินค้า
 *   POST /jobs/:id/border/release          { status: released|held|pending, released_by_name, release_ref, released_at?, files?, reason?, expected_at? }
 *   GET/POST /border-permits               สิทธิ์ข้ามแดนของรถ/คนขับ { vehicle_id | driver_id, border_id, doc_ref, valid_from?, valid_until, files } · POST /border-permits/:id/withdraw
 * ทีมงาน · mount ที่ /admin/borders
 *   GET / · POST /points · PUT /points/:id · PUT /settings · POST /permits/:id/decision { action: verify|reject|revoke, note? } · POST /jobs/:id/release
 */
const router = express.Router(); const admin = express.Router();
const db = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, fn); const run = (fn, code) => wrap((req) => db(req, (c) => txn(c, () => fn(req, c))), code);
const actorOf = (req) => (req.subject.subjectType === 'organization' ? LS.actor(req) : req.subject.subjectType === 'platform' ? 'platform' : `farmer:${req.subject.subjectId}`);

router.get('/borders', requireAuth, wrap((req) => db(req, async (c) => ({ borders: await BD.points(c), cross_border_enabled: (await BD.settings(c)).cross_border_enabled }))));
router.get('/border-jobs/:id', requireAuth, wrap((req) => db(req, async (c) => {
  needUuid(req.params.id, 'job_not_found'); const s = req.subject; const j = (await c.query('SELECT job_id, job_no, requester_org_id, requester_farmer_id, carrier_org_id FROM procurement.transport_job WHERE job_id = $1', [req.params.id])).rows[0];
  if (!j || !(s.subjectType === 'platform' || (s.subjectType === 'farmer' ? j.requester_farmer_id === s.subjectId : [j.requester_org_id, j.carrier_org_id].includes(s.subjectId)))) fail(404, 'job_not_found'); const v = (await BD.view(c, [j.job_id])).get(j.job_id) || fail(404, 'not_a_border_job');
  const f = async (k, id) => (id ? (await WP.filesOf(c, k, [id]))(id) : []); await logAccess(c, 'read', 'logistics.work_border', j.job_id);
  return { job_no: j.job_no, ...v, release_files: await f('border_release', j.job_id), sign_from: await f('border_from', v.handover && v.handover.handover_id), sign_to: await f('border_to', v.handover && v.handover.handover_id), log: (await c.query(`SELECT l.log_id, l.action, l.detail, l.created_at, ${ACTOR_NAME} AS actor_name FROM logistics.border_log l WHERE l.job_id = $1 ORDER BY l.log_id`, [j.job_id])).rows };
})));
const myJob = async (c, req) => { needUuid(req.params.id, 'job_not_found'); const me = TJ.requesterOf(req); return (await c.query(`SELECT * FROM procurement.transport_job WHERE job_id = $1 AND ${me.col} = $2 FOR UPDATE`, [req.params.id, me.id])).rows[0] || fail(404, 'job_not_found'); };
router.put('/jobs/:id/border', requireAuth, run(async (req, c) => BD.update(c, await myJob(c, req), req.body || {}, { actor: actorOf(req) })));
router.post('/jobs/:id/border/release', requireAuth, run(async (req, c) => BD.release(c, await myJob(c, req), req.body || {}, { actor: actorOf(req) })));

// ---------------------------------------------------------------- สิทธิ์ข้ามแดน
const PERMIT = `SELECT m.permit_id, m.org_id, o.org_name, m.subject_kind, m.carrier_vehicle_id, m.driver_id, COALESCE(v.license_plate, d.full_name) AS subject, m.border_id, p.code AS border_code, p.name AS border_name, m.doc_ref, to_char(m.valid_from, 'YYYY-MM-DD') AS valid_from, to_char(m.valid_until, 'YYYY-MM-DD') AS valid_until, m.status, m.review_note, m.verified_at, m.created_at,
    (m.valid_until < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS expired FROM logistics.border_permit m JOIN identity.organization o ON o.org_id = m.org_id JOIN logistics.border_point p ON p.border_id = m.border_id LEFT JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = m.carrier_vehicle_id LEFT JOIN logistics.carrier_driver d ON d.driver_id = m.driver_id`;
const withFiles = async (c, rows) => { const f = await WP.filesOf(c, 'border_permit', rows.map((r) => r.permit_id)); return rows.map((r) => ({ ...r, files: f(r.permit_id) })); };
const org = (req) => (req.subject.subjectType === 'organization' ? req.subject.subjectId : fail(403, 'organization_required'));
router.get('/border-permits', requireAuth, wrap((req) => db(req, async (c) => ({ permits: await withFiles(c, (await c.query(`${PERMIT} WHERE m.org_id = $1 ORDER BY m.created_at DESC LIMIT 300`, [org(req)])).rows), borders: await BD.points(c), cross_border_enabled: (await BD.settings(c)).cross_border_enabled }))));
router.post('/border-permits', requireAuth, run(async (req, c) => {
  const b = req.body || {}; const me = org(req); const kind = b.vehicle_id ? 'vehicle' : 'driver'; const id = str(b.vehicle_id || b.driver_id); if (Boolean(b.vehicle_id) === Boolean(b.driver_id)) fail(400, 'vehicle_or_driver_required'); needUuid(id, `${kind}_not_found`); needUuid(b.border_id, 'border_not_found');
  const [t, k] = kind === 'vehicle' ? ['logistics.carrier_vehicle', 'carrier_vehicle_id'] : ['logistics.carrier_driver', 'driver_id']; if (!(await c.query(`SELECT 1 FROM ${t} WHERE ${k} = $1 AND org_id = $2`, [id, me])).rowCount) fail(404, `${kind}_not_found`); if (!(await c.query('SELECT 1 FROM logistics.border_point WHERE border_id = $1', [b.border_id])).rowCount) fail(404, 'border_not_found');
  const ref = str(b.doc_ref); if (ref.length < 2 || ref.length > 100) fail(400, 'invalid_input', { field: 'doc_ref' }); const until = str(b.valid_until); const from = str(b.valid_from) || null; if (!isDate(until) || (from && (!isDate(from) || from > until))) fail(400, 'invalid_input', { field: 'valid_until' }); const files = WP.readFiles(b.files, { pdf: true }); if (!files.length) fail(400, 'permit_file_required');
  const r = (await c.query(`INSERT INTO logistics.border_permit (org_id, subject_kind, ${k}, border_id, doc_ref, valid_from, valid_until, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING permit_id, status`, [me, kind, id, b.border_id, ref, from, until, actorOf(req)])).rows[0];
  await WP.saveFiles(c, 'border_permit', r.permit_id, files, actorOf(req)); await BD.log(c, 'permit_submitted', { permitId: r.permit_id, borderId: b.border_id, detail: { kind, doc_ref: ref }, actor: actorOf(req) }); return r;
}, 201));
router.post('/border-permits/:id/withdraw', requireAuth, run(async (req, c) => {
  needUuid(req.params.id, 'permit_not_found'); const r = await c.query(`UPDATE logistics.border_permit SET status = 'revoked', review_note = 'ผู้ขนส่งยกเลิก', updated_at = now() WHERE permit_id = $1 AND org_id = $2 AND status IN ('pending', 'verified', 'rejected')`, [req.params.id, org(req)]); if (!r.rowCount) fail(404, 'permit_not_found'); await BD.log(c, 'permit_withdrawn', { permitId: req.params.id, actor: actorOf(req) }); return { ok: true };
}));

// ---------------------------------------------------------------- ทีมงาน
admin.use(requireAuth, requirePlatform);
admin.get('/', wrap((req) => db(req, async (c) => {
  const demo = req.query.demo === '1'; const jobs = (await c.query(
    `SELECT b.job_id, j.job_no, j.cargo_desc, j.status, j.pickup_date, b.direction, b.release_status, b.expected_at, b.cutoff_at, b.hold_reason, b.doc_ref, p.name AS border_name, ca.org_name AS carrier_name, ro.org_name AS requester_name, j.vehicle_snapshot->>'license_plate' AS plate FROM logistics.work_border b JOIN procurement.transport_job j ON j.job_id = b.job_id JOIN logistics.border_point p ON p.border_id = b.border_id
       LEFT JOIN identity.organization ca ON ca.org_id = j.carrier_org_id LEFT JOIN identity.organization ro ON ro.org_id = j.requester_org_id WHERE j.status IN ('open', 'assigned', 'picked_up', 'in_transit') AND procurement.is_demo_org(j.requester_org_id) = $1 ORDER BY (b.release_status = 'released'), COALESCE(b.expected_at, b.cutoff_at, j.pickup_date) LIMIT 200`, [demo])).rows;
  return { now: new Date(), points: await BD.points(c, { all: true }), settings: await BD.settings(c), jobs, permits: await withFiles(c, (await c.query(`${PERMIT} WHERE procurement.is_demo_org(m.org_id) = $1 ORDER BY (m.status = 'pending') DESC, m.created_at DESC LIMIT 300`, [demo])).rows) };
})));
function readPoint(b, old = {}) {
  const v = {}; const t = (k, lo, hi) => { if (b[k] === undefined && old[k] !== undefined) return; const x = str(b[k]); if (x.length < lo || x.length > hi) fail(400, 'invalid_input', { field: k }); v[k] = x || null; }; t('name', 2, 150); t('foreign_name', 2, 150); t('handover_name', 2, 150); t('hours_note', 0, 300);
  if (old.code === undefined) { v.code = str(b.code).toUpperCase(); if (!/^[A-Z]{2,6}$/.test(v.code)) fail(400, 'invalid_input', { field: 'code' }); } if (b.province !== undefined || old.province === undefined) { v.province = str(b.province); if (!PROVINCES.includes(v.province)) fail(400, 'invalid_input', { field: 'province' }); } if (b.country !== undefined) { v.country = str(b.country).toUpperCase(); if (!/^[A-Z]{2}$/.test(v.country)) fail(400, 'invalid_input', { field: 'country' }); }
  if (b.lat !== undefined || old.lat === undefined) { const p = RD.cleanPoint(b); if (!p) fail(400, 'invalid_input', { field: 'lat' }); v.lat = p.lat; v.lng = p.lng; } if (b.status !== undefined) { if (!['active', 'inactive'].includes(b.status)) fail(400, 'invalid_status'); v.status = b.status; } return v;
}
admin.post('/points', run(async (req, c) => { const v = readPoint(req.body || {}); const k = Object.keys(v); try { const r = (await c.query(`INSERT INTO logistics.border_point (${k.join(', ')}, updated_by) VALUES (${k.map((_, i) => `$${i + 1}`).join(', ')}, 'platform') RETURNING border_id`, k.map((x) => v[x]))).rows[0]; await BD.log(c, 'point_created', { borderId: r.border_id, actor: 'platform' }); return r; } catch (e) { if (e.code === '23505') fail(409, 'border_exists', { code: v.code }); throw e; } }, 201));
admin.put('/points/:id', run(async (req, c) => {
  needUuid(req.params.id, 'border_not_found'); const old = (await c.query('SELECT * FROM logistics.border_point WHERE border_id = $1 FOR UPDATE', [req.params.id])).rows[0] || fail(404, 'border_not_found'); const v = readPoint(req.body || {}, old); const k = Object.keys(v); if (!k.length) return { ok: true };
  await c.query(`UPDATE logistics.border_point SET ${k.map((x, i) => `${x} = $${i + 2}`).join(', ')}, updated_by = 'platform', updated_at = now() WHERE border_id = $1`, [old.border_id, ...k.map((x) => v[x])]); await BD.log(c, 'point_updated', { borderId: old.border_id, detail: { fields: k }, actor: 'platform' }); return { ok: true };
}));
admin.put('/settings', run(async (req, c) => {
  const b = req.body || {}; const n = (k, max) => { const x = Number(b[k]); if (!(x >= 0 && x <= max) || b[k] === '' || b[k] === null) fail(400, 'invalid_input', { field: k }); return x; }; if (typeof b.cross_border_enabled !== 'boolean') fail(400, 'invalid_input', { field: 'cross_border_enabled' });
  await c.query(`UPDATE logistics.transport_settings SET cross_border_enabled = $1, cost_per_km = $2, wait_cost_per_hour = $3, swap_cost = $4, updated_by = 'platform', updated_at = now()`, [b.cross_border_enabled, n('cost_per_km', 1000), n('wait_cost_per_hour', 10000), n('swap_cost', 100000)]); await BD.log(c, 'settings', { detail: b, actor: 'platform' }); return { ok: true };
}));
admin.post('/permits/:id/decision', run(async (req, c) => {
  needUuid(req.params.id, 'permit_not_found'); const b = req.body || {}; const m = (await c.query('SELECT *, to_char(valid_until, \'YYYY-MM-DD\') AS until FROM logistics.border_permit WHERE permit_id = $1 FOR UPDATE', [req.params.id])).rows[0] || fail(404, 'permit_not_found'); const to = { verify: ['verified', ['pending', 'rejected']], reject: ['rejected', ['pending']], revoke: ['revoked', ['verified']] }[str(b.action)] || fail(400, 'invalid_action'); if (!to[1].includes(m.status)) fail(409, 'invalid_transition', { status: m.status });
  const note = str(b.note).slice(0, 300) || null; if (to[0] !== 'verified' && !note) fail(400, 'note_required'); if (to[0] === 'verified' && m.until < new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)) fail(409, 'permit_expired');
  await c.query(`UPDATE logistics.border_permit SET status = $2, review_note = $3, verified_by = CASE WHEN $2 = 'verified' THEN 'platform' ELSE verified_by END, verified_at = CASE WHEN $2 = 'verified' THEN now() ELSE verified_at END, updated_at = now() WHERE permit_id = $1`, [m.permit_id, to[0], note]); await BD.log(c, `permit_${to[0]}`, { permitId: m.permit_id, borderId: m.border_id, detail: { note }, actor: 'platform' }); return { ok: true, status: to[0] };
}));
admin.post('/jobs/:id/release', run(async (req, c) => { needUuid(req.params.id, 'job_not_found'); const j = (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1 FOR UPDATE', [req.params.id])).rows[0] || fail(404, 'job_not_found'); const r = await BD.release(c, j, req.body || {}, { actor: 'platform' }); await NT.add(c, { org: j.requester_org_id, farmer: j.requester_farmer_id }, { kind: 'transport_job', id: j.job_id }, `${j.job_no}: ทีมงานบันทึกสถานะปล่อยสินค้า`, r.release_status, '/transport-request.html'); return r; }));

module.exports = router; module.exports.admin = admin;
