const crypto = require('crypto');
const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const P = require('../lib/partnerApi');
const DP = require('../lib/dispatch');
const NT = require('../lib/workNotify');
const { UUID_RE, fail, needUuid, str, wrap, txn } = require('../lib/logisticsCommon');

/**
 * หน้าเชื่อมระบบ (ระบบขนส่งรวม ช่วง 10 · db/grant_logistics_partner_lg10.sql) · mount ที่ /partner-api — บัญชีองค์กรที่ยืนยันแล้วเท่านั้น (พนักงานออกกุญแจไม่ได้)
 *   GET  /                      สถานะ กุญแจ webhook ตารางเทียบสถานะ รายการส่งล่าสุด · POST /register { system_name, contact_* } · POST /request-live
 *   POST /keys { name, livemode, scopes[], ip_allow[], expires_in_days?, require_signature? } → กุญแจแสดงครั้งเดียว · PUT /keys/:id { name, ip_allow } · POST /keys/:id/revoke
 *   POST /webhooks { url, events[], livemode } · POST /webhooks/:id/:action (test | pause | resume | rotate | remove)
 *   PUT  /status-map { items: [{ partner_code, status, outbound }] } · GET /deliveries?status= · GET /deliveries/:id · POST /deliveries/:id/retry · GET /logs?errors=1
 *   POST /sandbox/shipments     สร้างงานตัวอย่าง [DEMO] เสนอถึงรถทดสอบของท่าน
 * ทีมงาน · mount ที่ /admin/partner-api
 *   GET / · POST /partners/:org/decision { action: approve | reject | suspend | resume, note?, rate_per_min? } · POST /applications/:id/close { note } · GET /deliveries · POST /deliveries/:id/retry · GET /logs?org=
 */
const router = express.Router(); const admin = express.Router();
const plat = (fn) => withSessionContext('platform', null, fn);
const own = (req) => (req.subject.subjectType === 'organization' && !req.actingStaff ? req.subject.subjectId : fail(403, 'org_account_required'));
const db = (req, fn) => { const org = own(req); return withSessionContext('organization', org, (c) => fn(c, org)); };
const read = (fn) => wrap((req) => db(req, (c, org) => fn(req, c, org))); const run = (fn, code) => wrap((req) => db(req, (c, org) => txn(c, () => fn(req, c, org))), code);
router.use(requireAuth);

async function partner(c, org, lock = false) {
  const o = (await c.query('SELECT org_name, kyb_status FROM identity.organization WHERE org_id = $1', [org])).rows[0]; if (!o || o.kyb_status !== 'Verified') fail(403, 'kyb_not_verified', { org_name: o && o.org_name, kyb_status: o && o.kyb_status });
  const p = (await c.query(`SELECT * FROM logistics.api_partner WHERE org_id = $1${lock ? ' FOR UPDATE' : ''}`, [org])).rows[0]; return { ...o, p };
}
const need = async (c, org, lock) => { const { p } = await partner(c, org, lock); if (!p) fail(409, 'not_registered'); if (p.status === 'suspended') fail(403, 'partner_suspended'); return p; };
const keyView = (k) => ({ key_id: k.key_id, name: k.name, prefix: k.prefix, livemode: k.livemode, scopes: k.scopes, ip_allow: k.ip_allow, signed: Boolean(k.signing_secret_enc), expires_at: k.expires_at, expired: Boolean(k.expires_at && new Date(k.expires_at) < new Date()), created_at: k.created_at, last_used_at: k.last_used_at, last_ip: k.last_ip, revoked_at: k.revoked_at });
const KEYS = `SELECT key_id, name, prefix, livemode, scopes, ip_allow::text[] AS ip_allow, signing_secret_enc, expires_at, created_at, last_used_at, last_ip, revoked_at FROM logistics.api_key`;
const DELIVERY = `SELECT d.delivery_id, d.status, d.attempts, d.next_at, d.last_code, d.last_error, d.last_at, d.created_at, e.type, e.seq::float8 AS sequence, e.data->>'ref_no' AS ref_no, p.endpoint_id, p.url, p.livemode, p.status AS webhook_status, p.org_id FROM logistics.webhook_delivery d JOIN logistics.webhook_event e ON e.event_id = d.event_id JOIN logistics.webhook_endpoint p ON p.endpoint_id = d.endpoint_id`;
const deliveries = async (c, org, status, limit = 100) => (await c.query(`${DELIVERY} WHERE ($1::uuid IS NULL OR p.org_id = $1) AND ($2 = '' OR d.status = $2) AND p.status <> 'removed' ORDER BY d.created_at DESC LIMIT $3`, [org, ['pending', 'delivered', 'dead'].includes(status) ? status : '', limit])).rows;
const usage = async (c, org) => (await c.query(`SELECT count(*)::int AS calls, count(*) FILTER (WHERE status_code >= 400)::int AS errors, COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY ms), 0)::float8 AS p95_ms, max(created_at) AS last_at FROM logistics.api_log WHERE ($1::uuid IS NULL OR org_id = $1) AND created_at > now() - interval '24 hours'`, [org])).rows[0];
const logs = async (c, org, errors) => (await c.query(`SELECT l.log_id::float8 AS log_id, l.method, l.path, l.status_code, l.error_code, l.ms, l.ip, l.trace_id, l.livemode, l.created_at, k.name AS key_name, o.org_name FROM logistics.api_log l LEFT JOIN logistics.api_key k ON k.key_id = l.key_id LEFT JOIN identity.organization o ON o.org_id = l.org_id WHERE ($1::uuid IS NULL OR l.org_id = $1) AND (NOT $2::boolean OR l.status_code >= 400) ORDER BY l.log_id DESC LIMIT 100`, [org, errors])).rows;

router.get('/', read(async (req, c, org) => {
  const o = await partner(c, org); const p = o.p; const base = `${require('../lib/media').publicBase(req)}/api/v1/logistics`; // eslint-disable-line global-require
 
  const meta = { org_name: o.org_name, scopes: P.SCOPES, events: P.EVENTS, statuses: P.STATUS, base_url: base }; if (!p) return { ...meta, partner: null };
  const { sandbox_org_id: sb, created_by: _c, decided_by: _d, ...view } = p;
  return { ...meta, partner: { ...view, carrier: (await c.query('SELECT procurement.is_transport_provider($1) AS ok', [org])).rows[0].ok }, keys: (await c.query(`${KEYS} WHERE org_id = $1 AND (revoked_at IS NULL OR revoked_at > now() - interval '30 days') ORDER BY revoked_at IS NOT NULL, created_at DESC`, [org])).rows.map(keyView),
    webhooks: (await c.query(`SELECT * FROM logistics.webhook_endpoint WHERE org_id = $1 AND status <> 'removed' ORDER BY created_at`, [org])).rows.map(P.epView), status_map: (await P.statusMap(c, org)).rows, deliveries: await deliveries(c, org, '', 20), dead: (await c.query(`SELECT count(*)::int AS n FROM logistics.webhook_delivery d JOIN logistics.webhook_endpoint e ON e.endpoint_id = d.endpoint_id WHERE e.org_id = $1 AND e.status <> 'removed' AND d.status = 'dead'`, [org])).rows[0].n,
    usage: await usage(c, org), sandbox: { org_name: (await c.query('SELECT org_name FROM identity.organization WHERE org_id = $1', [sb])).rows[0].org_name, license_plate: (await c.query('SELECT license_plate FROM logistics.carrier_vehicle WHERE org_id = $1 ORDER BY created_at LIMIT 1', [sb])).rows[0].license_plate, driver_phone: SANDBOX.phone } };
}));

// ---------------------------------------------------------------- ข้อมูลตัวอย่างของคู่ค้า (แยกจากงานจริงด้วย procurement.demo_organization)
const SANDBOX = { phone: '0800000000' }; const letters = () => Array.from({ length: 16 }, () => String.fromCharCode(97 + crypto.randomInt(26))).join('');
async function demoOrg(c, { key, type, name }) {
  const id = (await c.query(`INSERT INTO identity.organization (org_type, org_name, tax_id, kyb_status, auth_subject_id) VALUES ($1, $2, $3, 'Verified', $4) RETURNING org_id`, [type, name, `DEMO${crypto.randomBytes(6).toString('hex').toUpperCase()}`, `oidc|demo-api-${crypto.randomBytes(12).toString('hex')}`])).rows[0].org_id;
  await c.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]); await c.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
  await c.query('INSERT INTO procurement.demo_organization (org_id, demo_key) VALUES ($1, $2)', [id, key]); return id;
}
const shipperOrg = (c) => txn(c, async () => { await c.query(`SELECT pg_advisory_xact_lock(hashtext('api_sandbox_shipper'))`); const r = (await c.query(`SELECT org_id FROM procurement.demo_organization WHERE demo_key = 'api_shipper'`)).rows[0]; return r ? r.org_id : demoOrg(c, { key: 'api_shipper', type: 'Buyer', name: '[DEMO] ผู้เรียกรถทดสอบ API' }); });
router.post('/register', wrap(async (req) => {
  const org = own(req); const b = req.body || {}; const get = (k, re, v = str(b[k])) => { if (!re.test(v)) fail(400, 'invalid_input', { field: k }); return v; };
  const v = [get('system_name', /^.{2,120}$/), get('contact_name', /^.{2,120}$/), get('contact_email', /^[^@\s]{1,80}@[^@\s]+\.[^@\s]{2,40}$/), get('contact_phone', /^\+?\d{9,12}$/, str(b.contact_phone).replace(/[\s-]/g, ''))]; const name = await db(req, async (c) => { const o = await partner(c, org); return o.org_name; });
  const r = await plat((c) => txn(c, async () => {
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 10))', [org]); const old = (await c.query('SELECT 1 FROM logistics.api_partner WHERE org_id = $1', [org])).rowCount;
    if (old) { await c.query('UPDATE logistics.api_partner SET system_name = $2, contact_name = $3, contact_email = $4, contact_phone = $5 WHERE org_id = $1', [org, ...v]); return { sandbox: null }; }
    const sb = await demoOrg(c, { key: `api_${letters()}`, type: 'Logistics', name: `[DEMO] ทดสอบ API ${name}`.slice(0, 150) });
    await c.query(`INSERT INTO logistics.carrier_vehicle (org_id, vehicle_type, license_plate, plate_province, wheel_class, body_type, capacity_ton) VALUES ($1, 'Truck', $2, 'นครปฐม', '10w', 'cage', 15)`, [sb, `ทส-${crypto.randomInt(1e5, 1e6)}`]);   // ทะเบียนไม่ซ้ำกัน: ปฏิทินกลางนับทะเบียนเดียวกันเป็นรถคันเดียว
    await c.query(`INSERT INTO logistics.carrier_driver (org_id, full_name, phone, license_no, license_expires_on) VALUES ($1, 'คนขับทดสอบ', $2, $3, current_date + 3650)`, [sb, SANDBOX.phone, `DEMO${crypto.randomInt(1e8)}`]);
    await c.query('INSERT INTO logistics.api_partner (org_id, sandbox_org_id, system_name, contact_name, contact_email, contact_phone, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [org, sb, ...v, `org:${org}`]); return { sandbox: sb };
  })); return { ok: true, created: Boolean(r.sandbox) };
}));
router.post('/sandbox/shipments', wrap(async (req) => {
  const { p, org } = await db(req, async (c, o) => ({ p: await need(c, o), org: o })); const shipper = await plat(shipperOrg);
  const v = await plat(async (c) => { const x = (await c.query('SELECT carrier_vehicle_id FROM logistics.carrier_vehicle WHERE org_id = $1 ORDER BY created_at LIMIT 1', [p.sandbox_org_id])).rows[0]; const busy = (await c.query(`SELECT to_char(GREATEST((now() AT TIME ZONE 'Asia/Bangkok')::date + 2, max((plan_end_at AT TIME ZONE 'Asia/Bangkok')::date) + 1), 'YYYY-MM-DD') AS d FROM procurement.transport_job WHERE carrier_org_id = $1 AND status IN ('assigned', 'picked_up', 'in_transit')`, [p.sandbox_org_id])).rows[0]; return { id: x.carrier_vehicle_id, day: busy.d }; });
  const place = (name, province, lat, lng) => ({ name, address: `${name} (ตัวอย่าง)`, province, lat, lng });
  const j = await P.call(req, require('./transportJobs'), 'POST', '/jobs', { // eslint-disable-line global-require
    cargo_type: 'vegetable_fruit', cargo_desc: '[DEMO] ผักผลไม้ทดสอบ API', weight_tons: 8, vehicle_class: '10w', pickup_date: v.day, pickup_time_from: '08:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'fixed',
    origin: { ...place('ตลาดปฐมมงคล', 'นครปฐม', 13.8199, 100.0621), contact_name: 'ผู้ส่งตัวอย่าง', contact_phone: '0800000000' }, destination: { ...place('ตลาดศรีเมือง', 'ราชบุรี', 13.5501, 99.8199), receiver_name: 'ผู้รับตัวอย่าง', receiver_phone: '0800000000' },
  }, { org: shipper });
  await plat((c) => txn(c, () => DP.override(c, { jobId: j.job_id, action: 'offer', vehicleId: v.id, code: 'other', reason: 'งานทดสอบ API', minutes: 60, actor: `org:${org}` })));
  await P.flush({ only: org, rounds: 1, limit: 20 }).catch((e) => console.error('[partner-api] sandbox flush', e.message)); return { shipment_id: j.job_id, ref_no: j.job_no, price: j.freight_price, expires_in_minutes: 60 };
}, 201));
router.post('/request-live', run(async (req, c, org) => {
  const p = await need(c, org, true); if (p.status === 'live') fail(409, 'already_live'); if (p.status === 'requested') return { ok: true, status: 'requested' };
  // ต้องทดสอบผ่านจริงก่อน: มีคำสั่งเขียนสำเร็จด้วยกุญแจทดสอบอย่างน้อยหนึ่งครั้ง
  if (!(await c.query(`SELECT 1 FROM logistics.api_log WHERE org_id = $1 AND NOT livemode AND method = 'POST' AND status_code < 300 LIMIT 1`, [org])).rowCount) fail(409, 'sandbox_test_required');
  await c.query(`UPDATE logistics.api_partner SET status = 'requested', requested_at = now(), decision_note = NULL WHERE org_id = $1`, [org]); return { ok: true, status: 'requested' };
}));

// ---------------------------------------------------------------- กุญแจ
function readIps(v) {
  const l = v === undefined || v === null ? [] : v; if (!Array.isArray(l) || l.length > 30) fail(400, 'invalid_ip', { field: 'ip_allow' }); const net = require('net'); // eslint-disable-line global-require
  return l.map(str).filter(Boolean).map((x) => { const [ip, bits, more] = x.split('/'); const f = net.isIP(ip); const n = bits === undefined ? (f === 6 ? 128 : 32) : Number(bits); if (!f || more !== undefined || !/^\d{0,3}$/.test(bits || '') || bits === '' || !(n >= (f === 6 ? 32 : 8) && n <= (f === 6 ? 128 : 32))) fail(400, 'invalid_ip', { field: 'ip_allow', value: x }); return { ip, n, x }; });
}
const saveIps = async (c, l) => { const out = []; for (const { ip, n } of l) out.push((await c.query('SELECT network(set_masklen($1::inet, $2))::text AS v', [ip, n])).rows[0].v); return [...new Set(out)]; }; // eslint-disable-line no-await-in-loop
router.post('/keys', run(async (req, c, org) => {
  const p = await need(c, org, true); const b = req.body || {}; const live = b.livemode === true; if (live && p.status !== 'live') fail(403, 'partner_not_live'); const name = str(b.name); if (name.length < 2 || name.length > 80) fail(400, 'invalid_input', { field: 'name' });
  const scopes = [...new Set(Array.isArray(b.scopes) ? b.scopes.map(str) : [])]; if (!scopes.length || scopes.some((s) => !Object.hasOwn(P.SCOPES, s))) fail(400, 'invalid_scopes', { field: 'scopes' }); const ips = await saveIps(c, readIps(b.ip_allow)); const days = b.expires_in_days === undefined || b.expires_in_days === null || b.expires_in_days === '' ? null : Number(b.expires_in_days); if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= 1095)) fail(400, 'invalid_input', { field: 'expires_in_days' });
  if ((await c.query('SELECT count(*)::int AS n FROM logistics.api_key WHERE org_id = $1 AND revoked_at IS NULL', [org])).rows[0].n >= 20) fail(409, 'too_many_keys', { max: 20 });
  const k = P.newKey(live); const secret = b.require_signature === true ? P.newSecret() : null;
  const r = (await c.query('INSERT INTO logistics.api_key (org_id, act_org_id, livemode, name, prefix, key_hash, scopes, ip_allow, signing_secret_enc, expires_at, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::cidr[], $9, now() + make_interval(days => $10::int), $11) RETURNING key_id', [org, live ? org : p.sandbox_org_id, live, name, k.prefix, k.hash, scopes, ips, secret && P.encryptSecret(secret), days, `org:${org}`])).rows[0];
  await logAccess(c, 'write', 'logistics.api_key', r.key_id); return { ...keyView((await c.query(`${KEYS} WHERE key_id = $1`, [r.key_id])).rows[0]), key: k.key, ...(secret ? { signing_secret: secret } : {}) };
}, 201));
const keyOf = async (c, org, id) => { needUuid(id, 'key_not_found'); return (await c.query(`${KEYS} WHERE key_id = $1 AND org_id = $2 FOR UPDATE`, [id, org])).rows[0] || fail(404, 'key_not_found'); };
router.put('/keys/:id', run(async (req, c, org) => { const k = await keyOf(c, org, req.params.id); if (k.revoked_at) fail(409, 'key_revoked'); const name = str(req.body && req.body.name) || k.name; if (name.length < 2 || name.length > 80) fail(400, 'invalid_input', { field: 'name' }); const ips = req.body && req.body.ip_allow !== undefined ? await saveIps(c, readIps(req.body.ip_allow)) : k.ip_allow; await c.query('UPDATE logistics.api_key SET name = $2, ip_allow = $3::cidr[] WHERE key_id = $1', [k.key_id, name, ips]); await logAccess(c, 'write', 'logistics.api_key', k.key_id); return keyView({ ...k, name, ip_allow: ips }); }));
router.post('/keys/:id/revoke', run(async (req, c, org) => { const k = await keyOf(c, org, req.params.id); await c.query('UPDATE logistics.api_key SET revoked_at = COALESCE(revoked_at, now()), revoked_by = COALESCE(revoked_by, $2) WHERE key_id = $1', [k.key_id, `org:${org}`]); await logAccess(c, 'write', 'logistics.api_key', k.key_id); return { ok: true }; }));

// ---------------------------------------------------------------- webhook และตารางเทียบสถานะ
/** ส่งรายการทดสอบทันทีหลังบันทึก ไม่ต้องรอรอบถัดไป */
const soon = (fn) => async (req, res, next) => { try { const r = await fn(req); await P.flush({ only: own(req), rounds: 1, limit: 20 }).catch((e) => console.error('[partner-api] flush', e.message)); res.json(r); } catch (e) { if (e.body) res.status(e.status).json(e.body); else next(e); } };
router.post('/webhooks', soon((req) => db(req, (c, org) => txn(c, async () => { const p = await need(c, org, true); const live = req.body && req.body.livemode === true; if (live && p.status !== 'live') fail(403, 'partner_not_live'); return P.addEndpoint(c, { org, act: live ? org : p.sandbox_org_id, live, actor: `org:${org}` }, req.body || {}); }))));
router.post('/webhooks/:id/:action', soon((req) => db(req, (c, org) => txn(c, async () => { await need(c, org); return P.changeEndpoint(c, await P.endpointOf(c, org, req.params.id), req.params.action); }))));
router.put('/status-map', run(async (req, c, org) => { await need(c, org, true); return P.saveStatusMap(c, org, req.body && req.body.items); }));
router.get('/deliveries', read(async (req, c, org) => ({ deliveries: await deliveries(c, org, str(req.query.status)) })));
async function oneDelivery(c, id, org) {
  needUuid(id, 'delivery_not_found'); const d = (await c.query(`${DELIVERY} WHERE d.delivery_id = $1 AND ($2::uuid IS NULL OR p.org_id = $2)`, [id, org])).rows[0] || fail(404, 'delivery_not_found');
  const e = (await c.query('SELECT e.*, x.external_ref FROM logistics.webhook_delivery d JOIN logistics.webhook_event e ON e.event_id = d.event_id LEFT JOIN logistics.api_ref x ON x.org_id = e.org_id AND x.work_id = e.work_id WHERE d.delivery_id = $1', [id])).rows[0]; return { ...d, body: P.eventBody(e, await P.statusMap(c, d.org_id), d.livemode) };
}
router.get('/deliveries/:id', read((req, c, org) => oneDelivery(c, req.params.id, org)));
router.post('/deliveries/:id/retry', soon((req) => db(req, (c, org) => txn(c, () => P.retry(c, req.params.id, org)))));
router.get('/logs', read(async (req, c, org) => ({ logs: await logs(c, org, str(req.query.errors) === '1') })));

// ---------------------------------------------------------------- ทีมงาน
admin.use(requireAuth, requirePlatform);
const aread = (fn) => wrap((req) => plat((c) => fn(req, c))); const arun = (fn) => wrap((req) => plat((c) => txn(c, () => fn(req, c, `admin:${req.subject.adminId || 'platform'}`))));
admin.get('/', aread(async (req, c) => ({
  partners: (await c.query(`SELECT p.org_id, o.org_name, p.system_name, p.contact_name, p.contact_email, p.contact_phone, p.status, p.rate_per_min, p.requested_at, p.decided_at, p.decision_note, p.created_at, procurement.is_transport_provider(p.org_id) AS carrier,
      (SELECT count(*)::int FROM logistics.api_key k WHERE k.org_id = p.org_id AND k.livemode AND k.revoked_at IS NULL) AS live_keys, (SELECT count(*)::int FROM logistics.api_key k WHERE k.org_id = p.org_id AND NOT k.livemode AND k.revoked_at IS NULL) AS test_keys,
      l.calls, l.errors, l.test_ok, l.last_at, (SELECT count(*)::int FROM logistics.webhook_delivery d JOIN logistics.webhook_endpoint e ON e.endpoint_id = d.endpoint_id WHERE e.org_id = p.org_id AND e.status <> 'removed' AND d.status = 'dead') AS dead
    FROM logistics.api_partner p JOIN identity.organization o ON o.org_id = p.org_id CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE x.created_at > now() - interval '24 hours')::int AS calls, count(*) FILTER (WHERE x.created_at > now() - interval '24 hours' AND x.status_code >= 400)::int AS errors, count(*) FILTER (WHERE NOT x.livemode AND x.method = 'POST' AND x.status_code < 300)::int AS test_ok, max(x.created_at) AS last_at FROM logistics.api_log x WHERE x.org_id = p.org_id) l
    ORDER BY (p.status = 'requested') DESC, p.created_at DESC LIMIT 500`)).rows,
  applications: (await c.query(`SELECT * FROM logistics.api_application ORDER BY (status = 'new') DESC, created_at DESC LIMIT 100`)).rows, dead: await deliveries(c, null, 'dead', 50), usage: await usage(c, null),
})));
admin.post('/partners/:org/decision', arun(async (req, c, actor) => {
  needUuid(req.params.org, 'partner_not_found'); const b = req.body || {}; const p = (await c.query('SELECT p.*, o.org_name FROM logistics.api_partner p JOIN identity.organization o ON o.org_id = p.org_id WHERE p.org_id = $1 FOR UPDATE OF p', [req.params.org])).rows[0] || fail(404, 'partner_not_found');
  const rule = { approve: [['requested'], 'live'], reject: [['requested'], 'testing'], suspend: [['testing', 'requested', 'live'], 'suspended'], resume: [['suspended'], 'testing'], rate: [['testing', 'requested', 'live'], p.status] }[str(b.action)]; if (!rule) fail(400, 'invalid_action'); if (!rule[0].includes(p.status)) fail(409, 'invalid_partner_status', { status: p.status });
  const note = str(b.note).slice(0, 500) || null; if (['reject', 'suspend'].includes(b.action) && (!note || note.length < 3)) fail(400, 'reason_required'); const r = b.rate_per_min === undefined || b.rate_per_min === '' || b.rate_per_min === null ? p.rate_per_min : Number(b.rate_per_min); if (!(Number.isInteger(r) && r >= 60 && r <= 12000)) fail(400, 'invalid_input', { field: 'rate_per_min' });
  await c.query(`UPDATE logistics.api_partner SET status = $2, rate_per_min = $3, decided_by = $4, decided_at = now(), decision_note = CASE WHEN $6 THEN decision_note ELSE $5 END WHERE org_id = $1`, [p.org_id, rule[1], r, actor, note, b.action === 'rate']); await logAccess(c, 'write', 'logistics.api_partner', p.org_id);
  const say = { approve: ['อนุมัติให้เชื่อมระบบจริงแล้ว', 'ออกกุญแจจริงได้ในหน้าเชื่อมระบบ'], reject: ['ยังไม่อนุมัติการเชื่อมระบบจริง', note], suspend: ['ระงับการเชื่อมระบบ', `${note} — กุญแจทุกดอกหยุดทำงานทันที`], resume: ['เปิดการเชื่อมระบบอีกครั้ง (โหมดทดสอบ)', 'ขอใช้งานจริงใหม่ได้'] }[b.action];
  if (say) await NT.add(c, { org: p.org_id }, { kind: 'transport_job', id: p.org_id }, say[0], say[1], await P.portalPath(c, p.org_id)); return { ok: true, status: rule[1], rate_per_min: r };
}));
admin.post('/applications/:id/close', arun(async (req, c, actor) => { needUuid(req.params.id, 'application_not_found'); const note = str(req.body && req.body.note).slice(0, 500); if (note.length < 3) fail(400, 'reason_required'); if (!(await c.query(`UPDATE logistics.api_application SET status = 'closed', closed_by = $2, closed_at = now(), close_note = $3 WHERE application_id = $1 AND status = 'new'`, [req.params.id, actor, note])).rowCount) fail(404, 'application_not_found'); return { ok: true }; }));
admin.get('/deliveries/:id', aread((req, c) => oneDelivery(c, req.params.id, null)));
admin.post('/deliveries/:id/retry', arun((req, c) => P.retry(c, req.params.id)));
admin.get('/logs', aread(async (req, c) => ({ logs: await logs(c, UUID_RE.test(str(req.query.org)) ? req.query.org : null, str(req.query.errors) === '1') })));

module.exports = router;
module.exports.admin = admin;
