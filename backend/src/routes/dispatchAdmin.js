const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const DP = require('../lib/dispatch');
const TD = require('../lib/transportDemo');
const { DemoError } = require('../lib/riceDemo');
const { UUID_RE, CARGO, fail, str, needUuid, list, wrap, txn } = require('../lib/logisticsCommon');

/**
 * ศูนย์ควบคุมการจ่ายงาน (ระบบขนส่งรวม ช่วง 4 · lib/dispatch.js) · mount ที่ /admin
 *   GET  /dispatch/overview?demo=1            งานที่กำลังเสนอ/อยู่บนกระดาน + ผลรายระดับ 30 วัน
 *   GET  /dispatch/jobs/:id                   ประวัติการจัดสรร + รถทุกระดับ คะแนน และเหตุผลที่เสนอไม่ได้
 *   POST /dispatch/jobs/:id/override          { action: offer|next_tier|open_board|restart, vehicle_id?, reason_code, reason, minutes? } บันทึกผู้ทำและเหตุผลเสมอ
 *   GET/PUT /dispatch/settings                { enabled, tiers: [{ tier, enabled, timeout_minutes, batch_size, rounds }] (เรียงตามลำดับ), profiles: [...] }
 *   GET  /transport-demo · POST /transport-demo/setup · POST /transport-demo/scenarios/:key   ข้อมูลตัวอย่าง [DEMO] (lib/transportDemo.js)
 */
const admin = express.Router();
admin.use(['/dispatch', '/transport-demo'], requireAuth, requirePlatform);
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const actor = (req) => (req.subject.adminId ? `admin:${req.subject.adminId}` : 'platform');

const JOB = `j.job_id, j.job_no, j.cargo_type, j.cargo_desc, j.weight_tons::float8 AS weight_tons, j.vehicle_class, j.origin_province, j.dest_province, COALESCE((SELECT b.backup_price FROM logistics.backup_request b WHERE b.job_id = j.job_id AND b.status = 'offering'), j.system_price)::float8 AS price, (SELECT b.backup_no FROM logistics.backup_request b WHERE b.job_id = j.job_id AND b.status = 'offering') AS backup_no, j.pricing_mode, j.status AS job_status, j.created_at,
  COALESCE(ro.org_name, rf.full_name) AS requester_name, ca.org_name AS carrier_name, j.vehicle_snapshot->>'license_plate' AS plate, procurement.is_demo_org(j.requester_org_id) AS demo`;
const FROM = `procurement.transport_job j LEFT JOIN identity.organization ro ON ro.org_id = j.requester_org_id LEFT JOIN identity.farmer rf ON rf.farmer_id = j.requester_farmer_id LEFT JOIN identity.organization ca ON ca.org_id = j.carrier_org_id`;

admin.get('/dispatch/overview', wrap((req) => db(req, async (c) => {
  await DP.tick(c);
  const demo = req.query.demo === '1';
  const jobs = (await c.query(
    `SELECT ${JOB}, r.status, r.tier, r.round, r.plan_start_at, r.started_at, r.board_at, r.closed_at,
            (SELECT COALESCE(json_agg(json_build_object('plate', v.license_plate, 'carrier', g.org_name, 'score', o.score, 'expires_at', o.expires_at, 'reason', o.reason) ORDER BY o.score DESC), '[]') FROM logistics.dispatch_offer o
               JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = o.carrier_vehicle_id JOIN identity.organization g ON g.org_id = o.org_id WHERE o.job_id = j.job_id AND o.status = 'offered') AS offers,
            (SELECT count(*)::int FROM logistics.dispatch_offer o WHERE o.job_id = j.job_id) AS offered_total
       FROM logistics.dispatch_run r JOIN ${FROM.replace('procurement.transport_job j', 'procurement.transport_job j ON j.job_id = r.job_id')}
      WHERE (r.status <> 'closed' OR r.closed_at > now() - interval '24 hours') AND ($1 OR NOT procurement.is_demo_org(j.requester_org_id))
      ORDER BY array_position(ARRAY['offering', 'board', 'closed'], r.status), r.plan_start_at LIMIT 300`, [demo],
  )).rows;
  const stats = (await c.query(
    `SELECT o.tier, count(*)::int AS offers, (count(*) FILTER (WHERE o.status = 'accepted'))::int AS accepted, (count(*) FILTER (WHERE o.status = 'declined'))::int AS declined, (count(*) FILTER (WHERE o.status = 'expired'))::int AS expired,
            round(avg(EXTRACT(epoch FROM o.responded_at - o.offered_at)) FILTER (WHERE o.status IN ('accepted', 'declined')) / 60, 1)::float8 AS avg_minutes
       FROM logistics.dispatch_offer o JOIN procurement.transport_job j ON j.job_id = o.job_id WHERE o.offered_at > now() - interval '30 days' AND ($1 OR NOT procurement.is_demo_org(j.requester_org_id)) GROUP BY 1`, [demo],
  )).rows;
  const total = (await c.query(
    `SELECT (count(*) FILTER (WHERE r.closed_reason = 'assigned'))::int AS assigned, (count(*) FILTER (WHERE r.closed_reason = 'assigned' AND r.board_at IS NOT NULL))::int AS via_board,
            round(avg(EXTRACT(epoch FROM r.closed_at - r.started_at)) FILTER (WHERE r.closed_reason = 'assigned') / 60, 1)::float8 AS avg_minutes
       FROM logistics.dispatch_run r JOIN procurement.transport_job j ON j.job_id = r.job_id WHERE r.started_at > now() - interval '30 days' AND ($1 OR NOT procurement.is_demo_org(j.requester_org_id))`, [demo],
  )).rows[0];
  return { now: new Date(), jobs, stats, total, tier_th: DP.TIER_TH, reasons: DP.REASONS };
})));

admin.get('/dispatch/jobs/:id', wrap((req) => db(req, async (c) => {
  needUuid(req.params.id, 'job_not_found');
  await DP.tick(c);
  const job = (await c.query(`SELECT ${JOB} FROM ${FROM} WHERE j.job_id = $1`, [req.params.id])).rows[0] || fail(404, 'job_not_found');
  const h = await DP.history(c, req.params.id);
  let candidates = null;
  if (job.job_status === 'open' || job.backup_no) {
    const j = await DP.withBackup(c, (await c.query(`SELECT *, to_char(pickup_date, 'YYYY-MM-DD') AS pickup_day, ${DP.RIG} FROM procurement.transport_job WHERE job_id = $1`, [req.params.id])).rows[0]);
    const plan = h.run ? { start: h.run.plan_start_at, end: h.run.plan_end_at } : await DP.planOf(c, j);
    const profile = await DP.profileFor(c, j.cargo_type, h.run && h.run.profile_id);
    candidates = [];
    for (const t of (await DP.tiersOf(c)).filter((x) => x.tier !== 'national')) {
      // eslint-disable-next-line no-await-in-loop
      const rows = await DP.evaluate(c, j, t.tier, plan, profile);
      candidates.push({ tier: t.tier, tier_th: DP.TIER_TH[t.tier], enabled: t.enabled, trucks: rows.slice(0, 60).map((x) => ({ vehicle_id: x.vehicle_id, license_plate: x.license_plate, carrier_name: x.carrier_name, capacity_ton: x.capacity_ton, score: x.score, parts: x.parts, why: x.why, block: x.block })) });
    }
  }
  await logAccess(c, 'read', 'procurement.transport_job', req.params.id);
  return { now: new Date(), job, ...h, candidates, tier_th: DP.TIER_TH, reasons: DP.REASONS };
})));

admin.post('/dispatch/jobs/:id/override', wrap((req) => db(req, (c) => txn(c, async () => {
  needUuid(req.params.id, 'job_not_found');
  const b = req.body || {};
  if (!['offer', 'next_tier', 'open_board', 'restart'].includes(b.action)) fail(400, 'invalid_action');
  if (!Object.hasOwn(DP.REASONS, str(b.reason_code))) fail(400, 'invalid_reason_code', { valid: Object.keys(DP.REASONS) });
  const reason = str(b.reason);
  if (reason.length < 3 || reason.length > 300) fail(400, 'reason_required');
  if (b.action === 'offer') needUuid(b.vehicle_id, 'vehicle_not_found');
  const minutes = b.minutes === undefined || b.minutes === '' ? 15 : Number(b.minutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) fail(400, 'invalid_minutes');
  const run = await DP.override(c, { jobId: req.params.id, action: b.action, vehicleId: b.vehicle_id, code: b.reason_code, reason, minutes, actor: actor(req) });
  await logAccess(c, 'write', 'logistics.dispatch_run', req.params.id);
  return { ok: true, status: run.status, tier: run.tier };
}))));

const readSettings = async (c) => ({
  enabled: (await c.query('SELECT dispatch_enabled AS e FROM logistics.transport_settings')).rows[0].e, tiers: (await DP.tiersOf(c)).map((t) => ({ ...t, tier_th: DP.TIER_TH[t.tier] })),
  profiles: (await c.query('SELECT profile_id, name, cargo_types, weights, timeouts, is_default, active FROM logistics.dispatch_profile ORDER BY is_default DESC, name')).rows, factors: DP.FACTORS,
});
admin.get('/dispatch/settings', wrap((req) => db(req, readSettings)));
admin.put('/dispatch/settings', wrap((req) => db(req, (c) => txn(c, async () => {
  const b = req.body || {}; const by = actor(req);
  const int = (v, lo, hi, f) => { const x = Number(v); if (str(v) === '' || !Number.isInteger(x) || x < lo || x > hi) fail(400, `invalid_${f}`); return x; };
  if (typeof b.enabled !== 'boolean') fail(400, 'invalid_enabled');
  const keys = ['own', 'route_primary', 'route_support', 'queue', 'regional'];
  if (!Array.isArray(b.tiers) || b.tiers.length !== keys.length || new Set(b.tiers.map((t) => t && t.tier)).size !== keys.length || b.tiers.some((t) => !t || !keys.includes(t.tier))) fail(400, 'invalid_tiers', { valid: keys });
  // รถประจำต้องได้รับข้อเสนอก่อนรถคิวและรถทั่วไป (เกณฑ์ M5) และรถหลักก่อนรถเพิ่ม
  const at = (k) => b.tiers.findIndex((t) => t.tier === k);
  if (at('route_primary') > at('route_support') || Math.max(at('route_primary'), at('route_support')) > Math.min(at('queue'), at('regional'))) fail(409, 'dedicated_must_be_first');
  await c.query('SET CONSTRAINTS logistics.dispatch_tier_seq DEFERRED');
  for (const [i, t] of b.tiers.entries()) {
    // eslint-disable-next-line no-await-in-loop
    await c.query('UPDATE logistics.dispatch_tier SET seq = $2, enabled = $3, timeout_minutes = $4, batch_size = $5, rounds = $6, updated_by = $7, updated_at = now() WHERE tier = $1',
      [t.tier, i + 1, t.enabled !== false, int(t.timeout_minutes, 1, 1440, 'timeout_minutes'), int(t.batch_size, 1, 50, 'batch_size'), int(t.rounds, 1, 10, 'rounds'), by]);
  }
  if (!Array.isArray(b.profiles) || !b.profiles.length || b.profiles.length > 20 || b.profiles.filter((p) => p && p.is_default).length !== 1) fail(400, 'invalid_profiles');
  const used = new Set();
  for (const p of b.profiles) {
    const name = str(p.name); if (name.length < 2 || name.length > 80) fail(400, 'invalid_profile_name');
    const w = Object.fromEntries(DP.FACTORS.map((k) => [k, int((p.weights || {})[k], 0, 100, 'weights')]));
    if (Object.values(w).reduce((x, y) => x + y, 0) !== 100) fail(400, 'weights_must_be_100', { name });
    const cargo = p.is_default ? [] : list(p.cargo_types, CARGO, 'invalid_cargo_type');
    if (!p.is_default && p.active !== false) { if (!cargo.length) fail(400, 'cargo_types_required', { name }); cargo.forEach((x) => { if (used.has(x)) fail(409, 'cargo_type_in_two_profiles', { cargo_type: x }); used.add(x); }); }
    const tm = Object.fromEntries(Object.entries(p.timeouts || {}).filter(([k, v]) => keys.includes(k) && str(v)).map(([k, v]) => [k, int(v, 1, 1440, 'timeout_minutes')]));
    if (p.profile_id && !UUID_RE.test(p.profile_id)) fail(404, 'profile_not_found');
    // eslint-disable-next-line no-await-in-loop
    const n = p.profile_id ? (await c.query('UPDATE logistics.dispatch_profile SET name = $2, cargo_types = $3, weights = $4, timeouts = $5, active = $6, updated_by = $7, updated_at = now() WHERE profile_id = $1 AND is_default = $8', [p.profile_id, name, cargo, JSON.stringify(w), JSON.stringify(tm), p.is_default ? true : p.active !== false, by, Boolean(p.is_default)])).rowCount
      // eslint-disable-next-line no-await-in-loop
      : p.is_default ? 0 : (await c.query('INSERT INTO logistics.dispatch_profile (name, cargo_types, weights, timeouts, active, updated_by) VALUES ($1, $2, $3, $4, $5, $6)', [name, cargo, JSON.stringify(w), JSON.stringify(tm), p.active !== false, by])).rowCount;
    if (!n) fail(404, 'profile_not_found');
  }
  await c.query('UPDATE logistics.transport_settings SET dispatch_enabled = $1, updated_by = $2, updated_at = now()', [b.enabled, by]);
  await logAccess(c, 'write', 'logistics.dispatch_tier', null);
  return readSettings(c);
}))));

// ---------------------------------------------------------------- ข้อมูลตัวอย่าง
admin.get('/transport-demo', wrap((req) => db(req, (c) => TD.view(c))));
/** คำสั่งย่อยที่เรียก API จริงแล้วไม่ผ่าน → 409 พร้อมเหตุผลจริง (เช่น ยังไม่ตั้งเรตค่าขนส่ง) */
const demo = (fn) => wrap(async (req) => {
  try { return await fn({ db: (f) => db(req, f), adminAuth: req.get('authorization'), key: req.params.key }); } catch (e) {
    if (e instanceof DemoError) fail(409, 'demo_step_failed', { step: e.message.slice(0, 300), cause: (e.detail && e.detail.error) || null });
    throw e;
  }
}, 201);
admin.post('/transport-demo/setup', demo(TD.setup));
admin.post('/transport-demo/scenarios/:key', demo(TD.runScenario));

module.exports = { admin };
