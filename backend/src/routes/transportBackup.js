const express = require('express');

const { withServiceRole, withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const WP = require('../lib/workProof');
const BK = require('../lib/backup');
const CP = require('../lib/compensation');
const WS = require('../lib/workScore');
const DW = require('./driverWork');
const LS = require('../lib/logisticsStaff');
const { UUID_RE, CARGO, fail, str, needUuid, list, wrap, txn, carrierDb } = require('../lib/logisticsCommon');

/**
 * เหตุขัดข้อง รถสำรอง หลักฐาน ค่าชดเชย (ระบบขนส่งรวม ช่วง 5)
 * mount ที่ /transport-network ก่อน transportJobs
 *   GET  /files/:id?e&s                      ไฟล์หลักฐาน (ลิงก์มีลายเซ็น หมดอายุ 15 นาที)
 *   GET  /work/:kind/:id                     แฟ้มงาน: ช่วงรับผิดชอบ เหตุ รถสำรอง หลักฐาน ค่าชดเชย — ผู้ไม่เกี่ยวข้อง 403
 *   POST /work/:kind/:id/incidents           { code, detail?, files? } ผู้ว่าจ้าง/ผู้ขนส่งของงาน · POST /incidents/:id/resolve { resolution }
 *   POST /jobs/:id/backup/quote              { handover? } ยอดตั้งต้น
 *   POST /jobs/:id/backup                    ผู้เรียกรถขอรถสำรอง { incident_id | code, detail, pickup_at?, backup_price?, prior_amount?, handover? }
 *   POST /carrier/jobs/:id/backup            ผู้ขนส่งแจ้งไปต่อไม่ได้ (body เดียวกัน)
 *   POST /backups/:id/approve { backup_price?, prior_amount? } · /reject { reason } (ผู้เรียกรถ) · /cancel { reason } (ผู้ขอหรือผู้เรียกรถ)
 *   POST /incidents/:id/cases                { kind: penalty|backup_pay, rule_id?, items?, reason, files? } · /cases/:id/respond { accept, statement?, files? } · /cases/:id/withdraw
 *   GET  /compensation-rules                 กติกาค่าปรับที่เปิดใช้ (ให้คู่สัญญาเห็นก่อน)
 */
const router = express.Router();
const db = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, fn);
const actorOf = (req) => (req.subject.subjectType === 'farmer' ? `farmer:${req.subject.subjectId}` : LS.actor(req));
const meOf = (req) => ({ type: req.subject.subjectType, id: req.subject.subjectId, actor: actorOf(req) });

router.get('/files/:id', async (req, res, next) => {
  try {
    if (!UUID_RE.test(req.params.id) || !WP.checkLink(req.params.id, req.query.e, req.query.s)) return res.status(403).json({ error: 'link_expired' });
    const f = await withServiceRole((c) => WP.readFile(c, req.params.id));
    res.set({ 'Content-Type': f.contentType, 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Content-Disposition': 'inline' });
    return res.send(f.buffer);
  } catch (e) { return e.body ? res.status(e.status).json(e.body) : next(e); }
});

const A = requireAuth;
async function party(c, req, kind, id) { return await WP.party(c, kind, id, req.subject) || fail(403, 'not_a_party'); }
router.get('/work/:kind/:id', A, wrap((req) => db(req, async (c) => {
  const who = await party(c, req, req.params.kind, req.params.id);
  await logAccess(c, 'read', 'logistics.work_proof', req.params.id);
  return BK.dossier(c, req.params.kind, req.params.id, who);
})));
router.post('/work/:kind/:id/incidents', A, wrap((req) => db(req, (c) => txn(c, async () => {
  const who = await party(c, req, req.params.kind, req.params.id); const b = req.body || {};
  if (!['requester', 'carrier'].includes(who.role)) fail(403, 'not_a_party');
  const i = await BK.report(c, await BK.work(c, req.params.kind, req.params.id), { code: b.code, detail: b.detail, source: who.role, actor: actorOf(req), files: WP.readFiles(b.files), point: WP.readPoint(b) });
  return { incident_id: i.incident_id, incident_no: i.incident_no };
})), 201));
async function incident(c, id) { needUuid(id, 'incident_not_found'); return (await c.query('SELECT * FROM logistics.work_incident WHERE incident_id = $1', [id])).rows[0] || fail(404, 'incident_not_found'); }
router.post('/incidents/:id/resolve', A, wrap((req) => db(req, (c) => txn(c, async () => {
  const i = await incident(c, req.params.id); const who = await party(c, req, i.work_kind, i.work_id);
  if (who.role !== 'requester') fail(403, 'requester_only');   // ผู้ว่าจ้างเป็นผู้ปิดเหตุ (หรือทีมงาน)
  return BK.resolve(c, i.incident_id, { resolution: req.body && req.body.resolution, actor: actorOf(req) });
}))));

// ---------------------------------------------------------------- รถสำรอง
const jobParty = async (c, req, id, role) => { needUuid(id, 'job_not_found'); const w = await WP.party(c, 'transport_job', id, req.subject); if (!w || w.role !== role) fail(404, 'job_not_found'); };
async function openBackup(c, req, role) {
  await jobParty(c, req, req.params.id, role);
  const b = req.body || {}; const j = await BK.lockJob(c, req.params.id); const actor = actorOf(req);
  if (!BK.ACTIVE.includes(j.status)) fail(409, 'job_not_active', { status: j.status });
  let i;
  if (b.incident_id) { i = await incident(c, b.incident_id); if (i.work_id !== j.job_id || i.status !== 'open') fail(409, 'incident_closed'); } else i = await BK.report(c, await BK.work(c, 'transport_job', j.job_id), { code: b.code, detail: b.detail, source: role, actor, files: WP.readFiles(b.files), quiet: role === 'requester' });
  const r = await BK.request(c, j, { incident: i, role, actor, body: b });
  return { backup_id: r.backup_id, backup_no: r.backup_no, status: r.status, backup_price: Number(r.backup_price), prior_amount: Number(r.prior_amount), extra: r.extra };
}
router.post('/jobs/:id/backup', A, wrap((req) => db(req, (c) => txn(c, () => openBackup(c, req, 'requester'))), 201));
router.post('/carrier/jobs/:id/backup', A, wrap((req) => db(req, (c) => txn(c, () => openBackup(c, req, 'carrier'))), 201));
router.post('/jobs/:id/backup/quote', A, wrap((req) => db(req, (c) => txn(c, async () => {
  needUuid(req.params.id, 'job_not_found');
  const w = await WP.party(c, 'transport_job', req.params.id, req.subject); if (!w || !['requester', 'carrier'].includes(w.role)) fail(404, 'job_not_found');
  const j = await BK.lockJob(c, req.params.id); const h = j.status === 'assigned' ? null : BK.readHandover(req.body && req.body.handover);
  const s = await BK.suggest(c, j, h); return { ...s, original_price: Number(j.agreed_price) };
}))));
const backupStep = (step) => wrap((req) => db(req, (c) => txn(c, async () => {
  needUuid(req.params.id, 'backup_not_found');
  const x = await BK.lockBackup(c, req.params.id); const who = await WP.party(c, 'transport_job', x.j.job_id, req.subject);
  if (!who || !['requester', 'carrier'].includes(who.role)) fail(404, 'backup_not_found');
  const b = req.body || {}; const actor = actorOf(req);
  if (step === 'cancel') {
    if (who.role === 'carrier' && x.b.requested_role !== 'carrier') fail(403, 'requester_only');
    return BK.close(c, x, { status: 'cancelled', actor, reason: b.reason });
  }
  if (who.role !== 'requester') fail(403, 'requester_only');
  if (step === 'approve') return BK.approve(c, x, { role: 'requester', actor, body: b });
  if (str(b.reason).length < 3) fail(400, 'reason_required');
  if (x.b.status !== 'pending') fail(409, 'backup_not_pending');
  return BK.close(c, x, { status: 'rejected', actor, reason: b.reason });
})));
['approve', 'reject', 'cancel'].forEach((s) => router.post(`/backups/:id/${s}`, A, backupStep(s)));

// ---------------------------------------------------------------- ค่าปรับ/ค่าชดเชย
const RULE = `rule_id, name, contract_ref, requester_org_id, cargo_types, incident_codes, penalty_amount::float8 AS penalty_amount, backup_share_percent::float8 AS backup_share_percent, active`;
router.get('/compensation-rules', A, wrap((req) => db(req, async (c) => ({ codes: BK.CODE_TH, items: CP.ITEMS, rules: (await c.query(`SELECT ${RULE} FROM logistics.compensation_rule WHERE active AND (requester_org_id IS NULL OR requester_org_id = $1 OR EXISTS (SELECT 1 FROM procurement.transport_job j WHERE j.requester_org_id = compensation_rule.requester_org_id AND j.carrier_org_id = $1)) ORDER BY name`, [req.subject.subjectType === 'organization' ? req.subject.subjectId : null])).rows }))));
router.post('/incidents/:id/cases', A, wrap((req) => db(req, (c) => txn(c, async () => {
  const i = await incident(c, req.params.id);
  if (i.work_kind !== 'transport_job') fail(409, 'work_not_supported');
  await party(c, req, i.work_kind, i.work_id);
  return CP.propose(c, { incident: i, job: await BK.lockJob(c, i.work_id), me: meOf(req), body: req.body || {} });
})), 201));
router.post('/cases/:id/respond', A, wrap((req) => db(req, (c) => txn(c, async () => { needUuid(req.params.id, 'case_not_found'); return CP.respond(c, req.params.id, meOf(req), req.body || {}); }))));
router.post('/cases/:id/withdraw', A, wrap((req) => db(req, (c) => txn(c, async () => { needUuid(req.params.id, 'case_not_found'); return CP.withdraw(c, req.params.id, meOf(req)); }))));

// ---------------------------------------------------------------- ผู้ขนส่ง (mount ที่ /logistics): ลิงก์คนขับ + ผลงาน
const carrier = express.Router();
carrier.post('/drivers/:id/work-link', A, wrap((req) => carrierDb(req, (c, me) => txn(c, async () => {
  needUuid(req.params.id, 'driver_not_found');
  const d = (await c.query(`SELECT driver_id, full_name, phone FROM logistics.carrier_driver WHERE driver_id = $1 AND org_id = $2 AND status = 'active' FOR UPDATE`, [req.params.id, me])).rows[0] || fail(404, 'driver_not_found');
  const days = req.body && req.body.days !== undefined ? Number(req.body.days) : 30; if (!Number.isInteger(days) || days < 1 || days > 90) fail(400, 'invalid_days');
  await c.query('UPDATE logistics.driver_link SET revoked_at = now() WHERE driver_id = $1 AND revoked_at IS NULL', [d.driver_id]);
  const token = DW.newToken();
  const l = (await c.query(`INSERT INTO logistics.driver_link (driver_id, org_id, token_hash, expires_at, created_by) VALUES ($1, $2, $3, now() + make_interval(days => $4), $5) RETURNING expires_at`, [d.driver_id, me, DW.hash(token), days, LS.actor(req)])).rows[0];
  await logAccess(c, 'write', 'logistics.driver_link', d.driver_id);
  return { token, expires_at: l.expires_at, driver_name: d.full_name, phone: d.phone };   // แสดงครั้งเดียว
})), 201));
carrier.post('/drivers/:id/work-link/revoke', A, wrap((req) => carrierDb(req, async (c, me) => {
  needUuid(req.params.id, 'driver_not_found');
  return { revoked: (await c.query('UPDATE logistics.driver_link SET revoked_at = now() WHERE driver_id = $1 AND org_id = $2 AND revoked_at IS NULL', [req.params.id, me])).rowCount };
})));
carrier.get('/driver-links', A, wrap((req) => carrierDb(req, async (c, me) => ({ links: (await c.query('SELECT driver_id, expires_at, opened_at, created_at FROM logistics.driver_link WHERE org_id = $1 AND revoked_at IS NULL AND expires_at > now()', [me])).rows }))));
carrier.get('/performance', A, wrap((req) => carrierDb(req, (c, me) => WS.scorecard(c, me))));

// ---------------------------------------------------------------- ทีมงาน (mount ที่ /admin)
const admin = express.Router();
admin.use('/work-control', requireAuth, requirePlatform);
const adb = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const aactor = (req) => (req.subject.adminId ? `admin:${req.subject.adminId}` : 'platform');
const W = '/work-control';
admin.get(W, wrap((req) => adb(req, async (c) => {
  const demo = req.query.demo === '1';
  const incidents = (await c.query(
    `SELECT i.incident_id, i.incident_no, i.work_kind, i.work_id, i.code, i.detail, i.source, i.after_pickup, i.license_plate, i.occurred_at, i.status, i.resolution, w.ref_no, w.cargo, w.shipper_name, w.std_status, w.origin_province, w.dest_province, o.org_name AS carrier_name
       FROM logistics.work_incident i JOIN logistics.v_transport_work w ON w.source_kind = i.work_kind AND w.source_id = i.work_id LEFT JOIN identity.organization o ON o.org_id = i.carrier_org_id
      WHERE (i.status = 'open' OR i.created_at > now() - interval '7 days') AND ($1 OR NOT procurement.is_demo_org(w.shipper_org_id)) ORDER BY (i.status = 'open') DESC, i.created_at DESC LIMIT 200`, [demo],
  )).rows.map((i) => ({ ...i, code_th: BK.CODE_TH[i.code] }));
  const backups = (await c.query(
    `SELECT b.backup_id, b.backup_no, b.job_id, b.status, b.after_pickup, b.original_price::float8 AS original_price, b.backup_price::float8 AS backup_price, b.prior_amount::float8 AS prior_amount, b.pickup_at, b.prior_plate, b.new_plate, b.requested_role, b.approved_role, b.closed_reason, b.created_at, b.confirmed_at,
            j.job_no, j.cargo_desc, i.code, po.org_name AS prior_name, no.org_name AS new_name, r.status AS run_status, r.tier FROM logistics.backup_request b JOIN procurement.transport_job j ON j.job_id = b.job_id JOIN logistics.work_incident i ON i.incident_id = b.incident_id
       LEFT JOIN identity.organization po ON po.org_id = b.prior_org_id LEFT JOIN identity.organization no ON no.org_id = b.new_org_id LEFT JOIN logistics.dispatch_run r ON r.job_id = b.job_id AND r.backup_id = b.backup_id
      WHERE (b.status IN ('pending', 'offering') OR b.created_at > now() - interval '30 days') AND ($1 OR NOT procurement.is_demo_org(j.requester_org_id)) ORDER BY array_position(ARRAY['pending', 'offering'], b.status), b.created_at DESC LIMIT 200`, [demo],
  )).rows.map((b) => ({ ...b, code_th: BK.CODE_TH[b.code] }));
  const cases = (await CP.list(c, {})).filter((x) => demo || !/^\[DEMO\]/.test(`${x.payer_name}`));
  const settings = (await c.query('SELECT late_pickup_minutes, require_delivery_proof, response_hours FROM logistics.transport_settings')).rows[0];
  return { incidents, backups, cases, settings, codes: BK.CODE_TH, cargo: CARGO, rules: (await c.query(`SELECT ${RULE}, (SELECT org_name FROM identity.organization WHERE org_id = requester_org_id) AS requester_name FROM logistics.compensation_rule ORDER BY active DESC, name`)).rows };
})));
admin.get(`${W}/work/:kind/:id`, wrap((req) => adb(req, async (c) => { const who = await party(c, req, req.params.kind, req.params.id); await logAccess(c, 'read', 'logistics.work_proof', req.params.id); return BK.dossier(c, req.params.kind, req.params.id, who); })));
admin.post(`${W}/incidents/:id/resolve`, wrap((req) => adb(req, (c) => txn(c, async () => { needUuid(req.params.id, 'incident_not_found'); return BK.resolve(c, req.params.id, { resolution: req.body && req.body.resolution, actor: aactor(req) }); }))));
admin.post(`${W}/jobs/:id/backup`, wrap((req) => adb(req, (c) => txn(c, async () => {
  needUuid(req.params.id, 'job_not_found'); const b = req.body || {}; const j = await BK.lockJob(c, req.params.id);
  if (!BK.ACTIVE.includes(j.status)) fail(409, 'job_not_active', { status: j.status });
  const i = b.incident_id ? await incident(c, b.incident_id) : await BK.report(c, await BK.work(c, 'transport_job', j.job_id), { code: b.code, detail: b.detail, source: 'platform', actor: aactor(req) });
  if (i.work_id !== j.job_id || i.status !== 'open') fail(409, 'incident_closed');
  const r = await BK.request(c, j, { incident: i, role: 'platform', actor: aactor(req), body: b });
  return { backup_id: r.backup_id, backup_no: r.backup_no, status: r.status };
})), 201));
admin.post(`${W}/backups/:id/:step`, wrap((req) => adb(req, (c) => txn(c, async () => {
  needUuid(req.params.id, 'backup_not_found'); const x = await BK.lockBackup(c, req.params.id);
  if (req.params.step === 'approve') return BK.approve(c, x, { role: 'platform', actor: aactor(req), body: req.body || {} });
  if (req.params.step !== 'cancel') fail(404, 'not_found');
  if (str(req.body && req.body.reason).length < 3) fail(400, 'reason_required');
  return BK.close(c, x, { status: 'cancelled', actor: aactor(req), reason: req.body.reason });
}))));
admin.post(`${W}/cases/:id/decide`, wrap((req) => adb(req, (c) => txn(c, async () => { needUuid(req.params.id, 'case_not_found'); await logAccess(c, 'write', 'logistics.compensation_case', req.params.id); return CP.decide(c, req.params.id, aactor(req), req.body || {}); }))));
admin.post(`${W}/incidents/:id/cases`, wrap((req) => adb(req, (c) => txn(c, async () => {
  const i = await incident(c, req.params.id); if (i.work_kind !== 'transport_job') fail(409, 'work_not_supported');
  return CP.propose(c, { incident: i, job: await BK.lockJob(c, i.work_id), me: { type: 'platform', id: null, actor: aactor(req) }, body: req.body || {} });
})), 201));
admin.put(`${W}/settings`, wrap((req) => adb(req, async (c) => {
  const b = req.body || {}; const int = (v, lo, hi, f) => { const x = Number(v); if (str(v) === '' || !Number.isInteger(x) || x < lo || x > hi) fail(400, `invalid_${f}`); return x; };
  if (typeof b.require_delivery_proof !== 'boolean') fail(400, 'invalid_require_delivery_proof');
  await c.query('UPDATE logistics.transport_settings SET late_pickup_minutes = $1, response_hours = $2, require_delivery_proof = $3, updated_by = $4, updated_at = now()', [int(b.late_pickup_minutes, 0, 1440, 'late_pickup_minutes'), int(b.response_hours, 1, 720, 'response_hours'), b.require_delivery_proof, aactor(req)]);
  return { ok: true };
})));
admin.put(`${W}/rules`, wrap((req) => adb(req, async (c) => {
  const b = req.body || {}; const name = str(b.name); if (name.length < 2 || name.length > 150) fail(400, 'invalid_name');
  const ref = str(b.contract_ref).slice(0, 300) || null; if (b.active === true && (!ref || ref.length < 3)) fail(400, 'contract_ref_required');
  const amt = Number(b.penalty_amount); if (!(amt > 0 && amt <= 1e6)) fail(400, 'invalid_amount');
  const share = Number(b.backup_share_percent || 0); if (!(share >= 0 && share <= 100)) fail(400, 'invalid_share');
  const codes = list(b.incident_codes, Object.keys(BK.CODE_TH), 'invalid_incident_code'); if (!codes.length) fail(400, 'invalid_incident_code');
  const org = str(b.requester_org_id) || null; if (org) needUuid(org, 'organization_not_found');
  if (org && !(await c.query('SELECT 1 FROM identity.organization WHERE org_id = $1', [org])).rowCount) fail(404, 'organization_not_found');
  const v = [name, ref, org, list(b.cargo_types, CARGO, 'invalid_cargo_type'), codes, amt, share, b.active === true, aactor(req)];
  if (b.rule_id) needUuid(b.rule_id, 'rule_not_found');
  const r = b.rule_id ? await c.query(`UPDATE logistics.compensation_rule SET name = $1, contract_ref = $2, requester_org_id = $3, cargo_types = $4, incident_codes = $5, penalty_amount = $6, backup_share_percent = $7, active = $8, updated_by = $9, updated_at = now() WHERE rule_id = $10 RETURNING rule_id`, [...v, b.rule_id])
    : await c.query('INSERT INTO logistics.compensation_rule (name, contract_ref, requester_org_id, cargo_types, incident_codes, penalty_amount, backup_share_percent, active, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING rule_id', v);
  if (!r.rowCount) fail(404, 'rule_not_found');
  return r.rows[0];
})));
admin.get(`${W}/performance`, wrap((req) => adb(req, (c) => WS.ranking(c, { demo: req.query.demo === '1' }))));

module.exports = router;
module.exports.carrier = carrier;
module.exports.admin = admin;
