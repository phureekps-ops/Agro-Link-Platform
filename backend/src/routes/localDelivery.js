const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const LD = require('../lib/localDelivery');
const OD = require('../lib/onDemand');
const DP = require('../lib/dispatch');
const RD = require('../lib/roadDistance');
const FP = require('../lib/freightPricing');
const WP = require('../lib/workProof');
const TJ = require('./transportJobs');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const { UUID_RE, TIME_RE, fail, str, isDate, wrap, txn } = require('../lib/logisticsCommon');

/**
 * เรียกรถในพื้นที่ (Universal Transport SDS V2.0 ช่วง 2 — db/grant_transport_local_ut2.sql)
 * สมาชิกทุกประเภท · mount ที่ /local-delivery
 *   GET  /options               เปิดบริการไหม จังหวัดที่เปิด ประเภทของ
 *   POST /quote                 { origin: { lat, lng, province }, destination, cargo_kind, weight_kg, pieces?, longest_cm?, volume_cbm?, temp_min_c?, temp_max_c?, help_load?, kind: now|scheduled, pickup_at? }
 *                               → ราคารายประเภทรถ รถใกล้จุดรับ คันที่แนะนำ ใบเสนอราคาล็อกราคาไว้ชั่วคราว
 *   POST /jobs                  { quote_id, wheel_class, cargo_desc, origin: { address, contact_name, contact_phone, name? }, destination: { address, receiver_name, receiver_phone, name? }, payer, payment_method, requirements?, files?, accept_terms }
 *   GET  /jobs · GET /jobs/:id  งานของตน สถานะหารถ รถ คนขับ ตำแหน่งล่าสุด รหัสรับของ · POST /jobs/:id/retry { kind, pickup_at? }
 *   ยกเลิก: POST /transport-network/jobs/:id/cancel · ค่าใช้จ่ายเพิ่ม: หน้าการเงินขนส่งเดิม
 * ทีมงาน · mount ที่ /admin
 *   GET /on-demand/rates · POST /on-demand/rates { …, replaces? } · POST /on-demand/rates/:id/close · PUT /on-demand/booking (สวิตช์และค่าหารถ) · GET /on-demand/jobs?state=
 */
const router = express.Router(); const admin = express.Router();
const db = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, fn);
const bad = (field) => fail(400, 'invalid_input', { field });
const { JOB_COLS, JOB_FROM, events } = TJ.driverApi;
router.use(requireAuth);

router.get('/options', wrap((req) => { TJ.requesterOf(req); return db(req, async (c) => {
  if (!(await LD.ready(c))) return { open: false, provinces: [], all: [], kinds: LD.KIND_TH };
  const s = await OD.setting(c); const cls = (await OD.rules(c)).filter((r) => r.open).map((r) => ({ code: r.wheel_class, name: OD.CLASS_TH[r.wheel_class] })); const provinces = (await OD.provinces(c)).map((k) => TH_PROVINCE_NAME[k]);
  return { pickup_districts: require("../lib/pickupAreas").options(await OD.provinces(c)), open: s.booking_open && provinces.length > 0 && cls.length > 0, provinces, all: Object.values(TH_PROVINCE_NAME), kinds: LD.KIND_TH, classes: cls, schedule_max_days: s.schedule_max_days, search_minutes: s.search_minutes, max_drops: s.max_drops || 1, along: s.along_open === true && s.along_max_jobs >= 2, max_shared:s.along_max_jobs, urgent_percent:20 };
}); }));
router.post('/quote', wrap((req) => { const me = TJ.requesterOf(req); return db(req, (c) => txn(c, () => LD.quote(c, me, req.body || {}))); }));
router.post('/jobs', wrap((req) => { const me = TJ.requesterOf(req); const files = WP.readFiles((req.body || {}).files); return db(req, (c) => txn(c, async () => {
  const r = await LD.book(c, me, req.body || {}, { parseJob: TJ.parseJob, insertJob: TJ.insertJob, saveFiles: WP.saveFiles, files }); return { job_id: r.job_id, job_no: r.job_no, track_token: r.track_token, already: Boolean(r.already) };
})); }, 201));

async function views(c, rows, { detail = false } = {}) {
  const L = new Map((await c.query('SELECT * FROM logistics.local_job WHERE job_id = ANY($1::uuid[])', [rows.map((j) => j.job_id)])).rows.map((l) => [l.job_id, l])); const F = await WP.filesOf(c, 'local_job', rows.map((j) => j.job_id)); const out = [];
  for (const j of rows) {
    const l = L.get(j.job_id); const x = { ...TJ.apiView.full(j), fee_percent: undefined, fee_amount: undefined, track_token: j.track_token, trip: LD.extra(j, l), files: F(j.job_id) };
    if (j.status === 'open') x.asking = (await c.query(`SELECT count(*)::int AS k FROM logistics.dispatch_offer WHERE job_id = $1 AND status = 'offered' AND expires_at > now()`, [j.job_id])).rows[0].k; // eslint-disable-line no-await-in-loop
    const w = (await c.query(`SELECT count(*)::int AS k FROM logistics.work_extra WHERE job_id = $1 AND status = 'proposed'`, [j.job_id])).rows[0].k; x.extra_waiting = w; // eslint-disable-line no-await-in-loop
    if (l.drops > 1) x.stops = await LD.stopsView(c, j); // eslint-disable-line no-await-in-loop
    if (detail) { x.events = await events(c, j.job_id); x.proofs = (await WP.proofs(c, 'transport_job', j.job_id)).map((p) => ({ stage: p.stage, person_name: p.person_name, recorded_at: p.recorded_at, files: p.files })); } // eslint-disable-line no-await-in-loop
    out.push(x);
  }
  return out;
}
const mine = async (c, me, id) => (UUID_RE.test(str(id)) && (await c.query(`SELECT ${JOB_COLS} FROM ${JOB_FROM} WHERE j.job_id = $1 AND j.${me.col} = $2 AND j.source_type = 'local'`, [id, me.id])).rows[0]) || fail(404, 'job_not_found');
router.get('/jobs', wrap((req) => { const me = TJ.requesterOf(req); return db(req, async (c) => { if (!(await LD.ready(c))) return { jobs: [] }; return { now: new Date(), jobs: await views(c, (await c.query(`SELECT ${JOB_COLS} FROM ${JOB_FROM} WHERE j.${me.col} = $1 AND j.source_type = 'local' ORDER BY (j.status IN ('completed', 'cancelled')), j.created_at DESC LIMIT 50`, [me.id])).rows) }; }); }));
router.get('/jobs/:id', wrap((req) => { const me = TJ.requesterOf(req); return db(req, async (c) => {
  if (!(await LD.ready(c))) fail(404, 'job_not_found'); let j = await mine(c, me, req.params.id);
  // ข้อเสนอหมดเวลาแล้ว: เดินรอบถัดไปทันที ไม่รองานตั้งเวลา
  if (j.status === 'open' && (await c.query(`SELECT 1 FROM logistics.dispatch_run r WHERE r.job_id = $1 AND r.status = 'offering' AND r.updated_at < now() - interval '3 seconds' AND NOT EXISTS (SELECT 1 FROM logistics.dispatch_offer o WHERE o.job_id = r.job_id AND o.status = 'offered' AND o.expires_at > now())`, [j.job_id])).rowCount) { await DP.advance(c, j.job_id); j = await mine(c, me, req.params.id); }
  return { now: new Date(), job: (await views(c, [j], { detail: true }))[0] };
}); }));
router.post('/jobs/:id/retry', wrap((req) => { const me = TJ.requesterOf(req); return db(req, (c) => txn(c, async () => {
  if (!(await LD.ready(c))) fail(404, 'job_not_found'); await mine(c, me, req.params.id); return LD.retry(c, await DP.lockJob(c, req.params.id), req.body || {}, me.actor);
})); }));

// ---------------------------------------------------------------- ทีมงาน
const adb = (req, fn) => withSessionContext('platform', req.subject.subjectId, async (c) => { if (!(await LD.ready(c))) fail(409, 'sql_required', { file: 'grant_transport_local_ut2.sql' }); return fn(c); }); const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
admin.use(['/on-demand/rates', '/on-demand/booking', '/on-demand/jobs'], requireAuth, requirePlatform);
const RATE = `rate_id, province_code, wheel_class, service_type, to_char(time_from, 'HH24:MI') AS time_from, to_char(time_to, 'HH24:MI') AS time_to, base_satang / 100.0::float8 AS base, included_km::float8 AS included_km, per_km_satang / 100.0::float8 AS per_km, help_satang / 100.0::float8 AS help, wait_free_min, wait_satang / 100.0::float8 AS wait, (to_jsonb(local_rate)->>'stop_satang')::float8 / 100 AS stop,
  max_kg::float8 AS max_kg, max_cbm::float8 AS max_cbm, max_long_cm, to_char(effective_from, 'YYYY-MM-DD') AS effective_from, active, created_at, closed_at`;
const rates = async (c) => ({ rates: (await c.query(`SELECT ${RATE} FROM logistics.local_rate WHERE active ORDER BY array_position($1::text[], wheel_class), province_code NULLS FIRST, service_type NULLS FIRST, time_from NULLS FIRST, effective_from`, [OD.CLASSES])).rows,
  history: (await c.query(`SELECT ${RATE} FROM logistics.local_rate WHERE NOT active ORDER BY closed_at DESC NULLS LAST LIMIT 30`)).rows, settings: await OD.setting(c), road: RD.enabled(), classes: OD.CLASS_TH, services: OD.SERVICES, provinces: await OD.provinces(c),
  service_fees: await FP.serviceFees(c),
  fee: (await FP.hasServiceFees(c)) ? (await c.query(`SELECT job_type, fee_percent::float8 AS fee_percent, truck_tier FROM procurement.transport_fee_rule WHERE active AND before_service AND carrier_org_id IS NULL AND job_type IN ('all', 'direct', 'local') AND effective_from <= ${OD.TODAY} AND (effective_to IS NULL OR effective_to >= ${OD.TODAY}) ORDER BY array_position(ARRAY['local', 'direct', 'all'], job_type), truck_tier`)).rows : [] });
admin.get('/on-demand/rates', wrap((req) => adb(req, rates)));
admin.post('/on-demand/rates', wrap((req) => adb(req, (c) => txn(c, async () => {
  const b = req.body || {}; const num = (k, lo, hi, need) => { const v = str(b[k]); if (v === '') { if (need) bad(k); return null; } const x = Number(v); if (!(x >= lo && x <= hi)) bad(k); return x; }; const st = (k, lo, hi, need) => { const x = num(k, lo, hi, need); return x === null ? null : Math.round(x * 100); };
  const cls = str(b.wheel_class); if (!OD.CLASSES.includes(cls)) bad('wheel_class'); const prov = str(b.province_code) || null; if (prov && !TH_PROVINCE_NAME[prov]) bad('province_code'); const svc = str(b.service_type) || null; if (svc && !OD.SERVICES[svc]) bad('service_type');
  const tf = str(b.time_from) || null; const tt = str(b.time_to) || null; if (Boolean(tf) !== Boolean(tt) || (tf && (!TIME_RE.test(tf) || !TIME_RE.test(tt) || tf === tt))) bad('time_from'); const from = str(b.effective_from) || null; if (from && !isDate(from)) bad('effective_from');
  if (b.replaces) { if (!UUID_RE.test(str(b.replaces)) || !(await c.query('UPDATE logistics.local_rate SET active = false, closed_by = $2, closed_at = now() WHERE rate_id = $1 AND active', [b.replaces, by(req)])).rowCount) fail(409, 'rate_closed'); }
  const longCm = num('max_long_cm', 1, 3000); const freeMin = num('wait_free_min', 0, 600);
  const id = (await c.query(`INSERT INTO logistics.local_rate (province_code, wheel_class, service_type, time_from, time_to, base_satang, included_km, per_km_satang, help_satang, wait_free_min, wait_satang, max_kg, max_cbm, max_long_cm, effective_from, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, COALESCE($15::date, ${OD.TODAY}), $16) RETURNING rate_id`,
  [prov, cls, svc, tf, tt, st('base', 1, 100000, true), num('included_km', 0, 500, true), st('per_km', 0, 1000, true), st('help', 0, 100000), freeMin === null ? 15 : Math.round(freeMin), st('wait', 0, 10000), num('max_kg', 0.1, 60000, true), num('max_cbm', 0.01, 200), longCm === null ? null : Math.round(longCm), from, by(req)])).rows[0].rate_id;
  if (str(b.stop) !== '') { if (!(await LD.routeReady(c))) fail(409, 'sql_required', { file: 'grant_transport_route_ut3.sql' }); await c.query('UPDATE logistics.local_rate SET stop_satang = $2 WHERE rate_id = $1', [id, st('stop', 0, 100000)]); }
  await logAccess(c, 'write', 'logistics.local_rate', id); return rates(c);
}))));
admin.post('/on-demand/rates/:id/close', wrap((req) => adb(req, (c) => txn(c, async () => {
  if (!UUID_RE.test(req.params.id) || !(await c.query('UPDATE logistics.local_rate SET active = false, closed_by = $2, closed_at = now() WHERE rate_id = $1 AND active', [req.params.id, by(req)])).rowCount) fail(404, 'rate_not_found'); await logAccess(c, 'write', 'logistics.local_rate', req.params.id); return rates(c);
}))));
const INT = { offer_seconds: [20, 600], offer_batch: [1, 20], search_minutes: [2, 180], schedule_lead_minutes: [15, 1440], schedule_max_days: [1, 60], handling_minutes: [1, 180], quote_minutes: [2, 120] };
const INT3 = { max_drops: [1, 10], along_max_jobs: [1, 6], along_max_delay_min: [0, 120], along_max_eta_min: [5, 360] };
admin.put('/on-demand/booking', wrap((req) => adb(req, (c) => txn(c, async () => {
  const b = req.body || {}; const s = await OD.setting(c); const v = Object.entries(INT).map(([k, [lo, hi]]) => { if (b[k] === undefined) return s[k]; const x = Number(b[k]); if (str(b[k]) === '' || !Number.isInteger(x) || x < lo || x > hi) bad(k); return x; });
  const steps = b.search_steps === undefined ? s.search_steps : b.search_steps; if (!Array.isArray(steps) || !steps.length || steps.length > 6 || steps.some((x) => !Number.isInteger(x) || x < 1 || x > 200)) bad('search_steps');
  const open = typeof b.booking_open === 'boolean' ? b.booking_open : s.booking_open; const road = typeof b.require_road === 'boolean' ? b.require_road : s.require_road;
  // เปิดได้เมื่อพร้อมใช้จริง
  if (open && !s.booking_open) { const x = (await c.query(`SELECT (SELECT count(*) FROM logistics.on_demand_province WHERE enabled)::int AS p, (SELECT count(*) FROM logistics.hire_rule r WHERE r.open AND EXISTS (SELECT 1 FROM logistics.local_rate k WHERE k.active AND k.wheel_class = r.wheel_class))::int AS r`)).rows[0]; if (!x.p) fail(409, 'no_province_open'); if (!x.r) fail(409, 'no_rate_for_open_class'); }
  if (open && road && !RD.enabled() && (!s.booking_open || !s.require_road)) fail(409, 'road_server_missing');
  await c.query(`UPDATE logistics.on_demand_setting SET booking_open = $1, require_road = $2, search_steps = $3, ${Object.keys(INT).map((k, i) => `${k} = $${i + 5}`).join(', ')}, updated_by = $4, updated_at = now() WHERE id`, [open, road, [...new Set(steps)].sort((x, y) => x - y), by(req), ...v]);
  if (typeof b.along_open === 'boolean' || Object.keys(INT3).some((k) => b[k] !== undefined)) {
    if (!(await LD.routeReady(c))) fail(409, 'sql_required', { file: 'grant_transport_route_ut3.sql' });
    const w = Object.entries(INT3).map(([k, [lo, hi]]) => { if (b[k] === undefined) return s[k]; const x = Number(b[k]); if (str(b[k]) === '' || !Number.isInteger(x) || x < lo || x > hi) bad(k); return x; }); const on = typeof b.along_open === 'boolean' ? b.along_open : s.along_open;
    await c.query(`UPDATE logistics.on_demand_setting SET along_open = $1, ${Object.keys(INT3).map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id`, [on, ...w]); if (!on) await c.query('UPDATE logistics.driver_route SET active = false, ended_at = now() WHERE active');
  }
  await logAccess(c, 'write', 'logistics.on_demand_setting', null); return rates(c);
}))));
admin.get('/on-demand/jobs', wrap((req) => adb(req, async (c) => {
  const st = str(req.query.state) || 'live'; const W = { live: `j.status IN ('open', 'assigned', 'picked_up', 'in_transit')`, no_driver: `j.status = 'open' AND l.state = 'no_driver'`, done: `j.status IN ('delivered', 'completed')`, cancelled: `j.status = 'cancelled'` }[st]; if (!W) fail(400, 'invalid_state');
  const rows = (await c.query(`SELECT j.job_id, j.job_no, j.status, j.cargo_desc, j.vehicle_class, j.origin_province, j.dest_province, j.distance_km::float8 AS distance_km, COALESCE(j.agreed_price, j.system_price)::float8 AS price, j.fee_amount::float8 AS fee_amount, j.created_at, j.delivered_at, j.cancel_reason, j.vehicle_snapshot->>'license_plate' AS plate, j.driver_snapshot->>'name' AS driver_name,
      COALESCE(ro.org_name, rf.full_name) AS requester_name, ca.org_name AS carrier_name, l.kind, l.state, l.service_type, l.weight_kg::float8 AS weight_kg, l.pickup_at, l.radius_km, l.pod, (SELECT count(*)::int FROM logistics.dispatch_offer o WHERE o.job_id = j.job_id) AS offers FROM ${JOB_FROM} JOIN logistics.local_job l ON l.job_id = j.job_id WHERE ${W} ORDER BY j.created_at DESC LIMIT 100`)).rows;
  const k = (await c.query(`SELECT count(*) FILTER (WHERE j.status = 'open')::int AS open, count(*) FILTER (WHERE j.status = 'open' AND l.state = 'no_driver')::int AS no_driver, count(*) FILTER (WHERE j.status IN ('assigned', 'picked_up', 'in_transit'))::int AS running,
      count(*) FILTER (WHERE j.status IN ('delivered', 'completed') AND j.delivered_at > now() - interval '30 days')::int AS done30, COALESCE(sum(j.agreed_price) FILTER (WHERE j.status IN ('delivered', 'completed') AND j.delivered_at > now() - interval '30 days'), 0)::float8 AS gross30, COALESCE(sum(j.fee_amount) FILTER (WHERE j.status IN ('delivered', 'completed') AND j.delivered_at > now() - interval '30 days'), 0)::float8 AS fee30
      FROM logistics.local_job l JOIN procurement.transport_job j ON j.job_id = l.job_id`)).rows[0];
  await logAccess(c, 'read', 'logistics.local_job', null); return { state: st, counts: k, classes: OD.CLASS_TH, services: OD.SERVICES, rows };
})));

module.exports = { router, admin };
