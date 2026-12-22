const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const FB = require('../lib/fleetBooking');
const LS = require('../lib/logisticsStaff');

/**
 * ระบบขนส่งรวม ช่วง 2 — คิวรถหลายคิว (db/grant_logistics_queue_lg2.sql)
 *
 * ผู้ขนส่ง · mount ที่ /logistics/queues
 *   GET  /?province&q                       คิวที่เปิดรับสมัคร + รถของตนที่อยู่ในคิวนั้น
 *   GET  /mine                              รถทุกคันของตน × ทุกคิว (สถานะแยกคิว ลำดับในคิว)
 *   POST /:id/apply                         { vehicle_ids[], driver_id?, member_type?, contact_phone?, note? } → ผลรายคัน
 *   POST /members/:mid/availability         { accepting, until?, reason? } เปิด/ปิดรับงานเฉพาะคิวนี้
 *   POST /vehicles/:vid/availability        { accepting, until?, reason? } ทุกคิวของรถคันนี้
 *   POST /members/:mid/leave
 * เจ้าของคิว (ผู้ขนส่ง/สหกรณ์ที่ยืนยันแล้ว) · mount ที่ /queue-owner — ทีมงานใช้ชุดเดียวกันที่ /admin/truck-queues (ทุกคิว)
 *   GET  /queues · POST /queues (รอทีมงานอนุมัติ) · PUT /queues/:id · POST /queues/:id/pause | resume | close { note? }
 *   GET  /queues/:id/members?state&start&end  รถในคิว + ว่างในช่วงเวลาที่ระบุไหม · GET /queues/:id/log
 *   POST /members/:mid/decision             { action: approve|reject|suspend|restore|remove, note? } · PUT /members/:mid { priority, member_type, effective_from, effective_until }
 * ทีมงานเพิ่ม: POST /queues/:id/approve | reject | reopen · POST/PUT รับ owner_org_id และ priority_level · GET /owners?q
 *
 * เจ้าของคิวเห็นข้อมูลรถ บริษัท คนขับที่ผู้สมัครระบุ และ "ว่าง/ไม่ว่าง" — ไม่เห็นรายละเอียดงานของผู้ขนส่ง
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const TYPES = ['market', 'agri', 'general', 'coop', 'cold'];
const CARGO = ['chicken', 'pork', 'seafood', 'vegetable_fruit', 'frozen', 'rice_produce', 'fertilizer_input', 'other'];
const CLASSES = ['pickup', '6w', '10w', 'trailer'];
const MEMBER_TYPES = ['general', 'backup', 'temporary'];
const PROVINCES = Object.values(TH_PROVINCE_NAME);
const OWNER_ROLES = ['Logistics', 'Cooperative'];

const fail = (status, error, extra) => { throw FB.httpErr(status, error, extra); };
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const n = (v) => (v === null || v === undefined ? null : Number(v));
const needUuid = (v, error) => { if (!UUID_RE.test(str(v))) fail(404, error); };
const isDate = (v) => DATE_RE.test(v) && !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime()) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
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
const log = (c, queueId, memberId, action, detail, actor) => c.query(
  'INSERT INTO logistics.truck_queue_log (queue_id, member_id, action, detail, actor) VALUES ($1, $2, $3, $4, $5)', [queueId, memberId, action, JSON.stringify(detail || {}), actor],
);

const Q_COLS = `q.queue_id, q.queue_no, q.owner_org_id, COALESCE(ow.org_name, 'AgroLink') AS owner_name, q.name, q.queue_type, q.hub_name, q.province, q.dest_provinces, q.cargo_types, q.vehicle_classes,
  q.open_days, to_char(q.open_from, 'HH24:MI') AS open_from, to_char(q.open_to, 'HH24:MI') AS open_to, q.member_limit, q.require_verified, q.priority_level, q.rules,
  q.contact_name, q.contact_phone, q.status, q.status_note, q.created_at, q.updated_at`;
const Q_FROM = 'logistics.truck_queue q LEFT JOIN identity.organization ow ON ow.org_id = q.owner_org_id';
const Q_COUNTS = `(SELECT count(*)::int FROM logistics.v_truck_queue_member m WHERE m.queue_id = q.queue_id AND m.status = 'active' AND m.state <> 'expired') AS members,
  (SELECT count(*)::int FROM logistics.v_truck_queue_member m WHERE m.queue_id = q.queue_id AND m.ready_now) AS ready,
  (SELECT count(*)::int FROM logistics.truck_queue_member m WHERE m.queue_id = q.queue_id AND m.status = 'pending') AS pending`;
/** ลำดับในคิว: รถที่กำลังรับงาน เรียงตามสิทธิ์ที่เจ้าของคิวตั้ง แล้วตามเวลาเข้าแถว */
const RANKED = `SELECT member_id, (row_number() OVER (PARTITION BY queue_id ORDER BY (member_type = 'backup'), priority, accepting_since, member_id))::int AS position
  FROM logistics.v_truck_queue_member WHERE state = 'active'`;

// ================================================================ ผู้ขนส่ง
const carrier = express.Router();
carrier.use(requireAuth, requireOrganization);
const cdb = (req, fn) => withSessionContext('organization', req.subject.subjectId, async (c) => {
  if (!(await c.query('SELECT procurement.is_transport_provider($1) AS ok', [req.subject.subjectId])).rows[0].ok) fail(403, 'not_transport_member');
  return fn(c, req.subject.subjectId);
});

carrier.get('/', wrap((req) => cdb(req, async (c, me) => {
  const province = str(req.query.province);
  const text = str(req.query.q).slice(0, 80);
  const queues = (await c.query(
    `SELECT ${Q_COLS}, ${Q_COUNTS}, (SELECT count(*)::int FROM logistics.truck_queue_member m WHERE m.queue_id = q.queue_id AND m.org_id = $1 AND m.status IN ('pending', 'active', 'suspended')) AS mine
       FROM ${Q_FROM} WHERE q.status = 'active' AND (q.owner_org_id IS NULL OR ow.kyb_status = 'Verified')
        AND ($2 = '' OR q.province = $2 OR $2 = ANY(q.dest_provinces))
        AND ($3 = '' OR concat_ws(' ', q.queue_no, q.name, q.hub_name, q.province, ow.org_name) ILIKE '%' || replace(replace($3, '%', ''), '_', '\\_') || '%')
      ORDER BY q.province, q.name LIMIT 200`, [me, province, text],
  )).rows.map(({ pending: _p, ...q }) => q);
  return { queues };
})));

carrier.get('/mine', wrap((req) => cdb(req, async (c, me) => {
  const vehicles = (await c.query(
    `SELECT carrier_vehicle_id, license_plate, plate_province, wheel_class, body_type, capacity_ton, is_refrigerated, status, review_status FROM logistics.carrier_vehicle
      WHERE org_id = $1 ORDER BY status, license_plate`, [me],
  )).rows.map((v) => ({ ...v, capacity_ton: n(v.capacity_ton) }));
  const members = (await c.query(
    `WITH r AS (${RANKED})
     SELECT m.member_id, m.queue_id, m.carrier_vehicle_id, m.driver_id, d.full_name AS driver_name, m.member_type, m.priority, m.state, m.accepting, m.paused_until, m.pause_reason, m.busy_now, m.ready_now,
            to_char(m.effective_from, 'YYYY-MM-DD') AS effective_from, to_char(m.effective_until, 'YYYY-MM-DD') AS effective_until, m.decision_note, m.accepting_since, m.created_at,
            r.position, q.queue_no, q.name AS queue_name, q.province, q.hub_name, q.status AS queue_status, q.status_note AS queue_note, COALESCE(ow.org_name, 'AgroLink') AS owner_name, q.contact_phone AS queue_phone
       FROM logistics.v_truck_queue_member m JOIN ${Q_FROM.replace('logistics.truck_queue q', 'logistics.truck_queue q ON q.queue_id = m.queue_id')}
       LEFT JOIN r ON r.member_id = m.member_id LEFT JOIN logistics.carrier_driver d ON d.driver_id = m.driver_id
      WHERE m.org_id = $1 AND (m.status IN ('pending', 'active', 'suspended') OR (m.status IN ('rejected', 'removed') AND m.updated_at > now() - interval '30 days'
            AND NOT EXISTS (SELECT 1 FROM logistics.truck_queue_member y WHERE y.queue_id = m.queue_id AND y.carrier_vehicle_id = m.carrier_vehicle_id AND y.created_at > m.created_at)))
      ORDER BY q.name, m.created_at`, [me],
  )).rows;
  return { vehicles, members };
})));

carrier.post('/:id/apply', wrap((req) => cdb(req, (c, me) => txn(c, async () => {
  needUuid(req.params.id, 'queue_not_found');
  const b = req.body || {};
  const ids = [...new Set(Array.isArray(b.vehicle_ids) ? b.vehicle_ids.map(str) : [])];
  if (!ids.length) fail(400, 'vehicle_required');
  if (ids.length > 50) fail(400, 'too_many_vehicles', { max: 50 });
  const type = str(b.member_type) || 'general';
  if (!MEMBER_TYPES.includes(type)) fail(400, 'invalid_member_type');
  const phone = str(b.contact_phone).replace(/[\s-]/g, '');
  if (phone && !/^\+?[0-9]{9,12}$/.test(phone)) fail(400, 'invalid_phone');
  const note = str(b.note);
  if (note.length > 300) fail(400, 'note_too_long');
  const driver = str(b.driver_id);
  if (driver && ids.length > 1) fail(400, 'driver_single_vehicle');
  if (driver && (!UUID_RE.test(driver) || !(await c.query(`SELECT 1 FROM logistics.carrier_driver WHERE driver_id = $1 AND org_id = $2 AND status = 'active'`, [driver, me])).rowCount)) fail(404, 'driver_not_found');
  const q = (await c.query('SELECT * FROM logistics.truck_queue WHERE queue_id = $1 FOR UPDATE', [req.params.id])).rows[0];
  if (!q || !['active', 'paused'].includes(q.status)) fail(404, 'queue_not_found');
  if (q.status !== 'active') fail(409, 'queue_paused');
  const must = q.require_verified || (await FB.settings(c)).require_verified;
  const own = q.owner_org_id === me; // รถของเจ้าของคิวเอง — ไม่ต้องรอตนเองอนุมัติ
  const actor = LS.actor(req);
  const results = [];
  for (const id of ids) {
    // eslint-disable-next-line no-await-in-loop
    const v = UUID_RE.test(id) ? (await c.query('SELECT *, logistics.vehicle_key(license_plate, plate_province, carrier_vehicle_id) AS key FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2', [id, me])).rows[0] : null;
    let error = null;
    if (!v || v.status !== 'active') error = 'vehicle_not_found';
    else if (v.review_status === 'suspended') error = 'vehicle_suspended';
    else if (must && v.review_status !== 'verified') error = 'vehicle_not_verified';
    else if (q.vehicle_classes.length && !q.vehicle_classes.includes(v.wheel_class)) error = v.wheel_class ? 'vehicle_class_not_allowed' : 'vehicle_class_required';
    // eslint-disable-next-line no-await-in-loop
    else if ((await c.query(`SELECT 1 FROM logistics.truck_queue_member WHERE queue_id = $1 AND resource_key = $2 AND status IN ('pending', 'active', 'suspended')`, [q.queue_id, v.key])).rowCount) error = 'already_in_queue';
    // eslint-disable-next-line no-await-in-loop
    else if (own && await full(c, q)) error = 'queue_full';
    if (error) { results.push({ vehicle_id: id, license_plate: v ? v.license_plate : null, ok: false, error }); continue; }
    // eslint-disable-next-line no-await-in-loop
    const m = (await c.query(
      `INSERT INTO logistics.truck_queue_member (queue_id, org_id, carrier_vehicle_id, driver_id, resource_key, member_type, contact_phone, note, status, decided_by, decided_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $10::text IS NULL THEN NULL ELSE now() END) RETURNING member_id, status`,
      [q.queue_id, me, id, driver || null, v.key, type, phone || null, note || null, own ? 'active' : 'pending', own ? actor : null],
    )).rows[0];
    // eslint-disable-next-line no-await-in-loop
    await log(c, q.queue_id, m.member_id, own ? 'joined_own_queue' : 'applied', { plate: v.license_plate }, actor);
    results.push({ vehicle_id: id, license_plate: v.license_plate, ok: true, member_id: m.member_id, status: m.status });
  }
  await logAccess(c, 'write', 'logistics.truck_queue_member', q.queue_id);
  return { applied: results.filter((r) => r.ok).length, results };
})), 201));

async function full(c, q, excludeMember = null) {
  if (!q.member_limit) return false;
  const k = (await c.query(`SELECT count(*)::int AS k FROM logistics.v_truck_queue_member WHERE queue_id = $1 AND status = 'active' AND state <> 'expired' AND ($2::uuid IS NULL OR member_id <> $2)`, [q.queue_id, excludeMember])).rows[0].k;
  return k >= q.member_limit;
}

function readAvailability(b) {
  if (typeof (b && b.accepting) !== 'boolean') fail(400, 'accepting_required');
  const reason = str(b.reason).slice(0, 200) || null;
  let until = null;
  if (!b.accepting && str(b.until)) {
    until = new Date(b.until);
    if (Number.isNaN(until.getTime()) || until.getTime() <= Date.now() || until.getTime() > Date.now() + 180 * 864e5) fail(400, 'invalid_until');
  }
  return { on: b.accepting, reason: b.accepting ? null : reason, until };
}
/** เปิดใหม่ = ไปต่อท้ายแถว (accepting_since = ตอนนี้) · กดเปิดซ้ำทั้งที่เปิดอยู่ ลำดับไม่เปลี่ยน */
async function setAvailability(c, rows, a, actor) {
  for (const m of rows) {
    const cur = m.accepting || (m.paused_until && new Date(m.paused_until).getTime() <= Date.now());
    // eslint-disable-next-line no-await-in-loop
    await c.query(
      `UPDATE logistics.truck_queue_member SET accepting = $2, paused_until = $3, pause_reason = $4, updated_at = now(),
              accepting_since = CASE WHEN $2 AND NOT $5 THEN now() WHEN $2 AND NOT accepting AND paused_until IS NOT NULL THEN paused_until ELSE accepting_since END WHERE member_id = $1`,
      [m.member_id, a.on, a.until ? a.until.toISOString() : null, a.reason, Boolean(cur)],
    );
    // eslint-disable-next-line no-await-in-loop
    if (Boolean(cur) !== a.on || !a.on) await log(c, m.queue_id, m.member_id, a.on ? 'accepting_on' : 'accepting_off', { until: a.until, reason: a.reason }, actor);
  }
}
carrier.post('/members/:mid/availability', wrap((req) => cdb(req, (c, me) => txn(c, async () => {
  needUuid(req.params.mid, 'member_not_found');
  const a = readAvailability(req.body);
  const m = (await c.query('SELECT * FROM logistics.truck_queue_member WHERE member_id = $1 AND org_id = $2 FOR UPDATE', [req.params.mid, me])).rows[0];
  if (!m) fail(404, 'member_not_found');
  if (m.status !== 'active') fail(409, 'member_not_active', { status: m.status });
  await setAvailability(c, [m], a, LS.actor(req));
  return { ok: true, accepting: a.on, paused_until: a.until, updated: 1 };
}))));
carrier.post('/vehicles/:vid/availability', wrap((req) => cdb(req, (c, me) => txn(c, async () => {
  needUuid(req.params.vid, 'vehicle_not_found');
  const a = readAvailability(req.body);
  if (!(await c.query('SELECT 1 FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2', [req.params.vid, me])).rowCount) fail(404, 'vehicle_not_found');
  const rows = (await c.query(`SELECT * FROM logistics.truck_queue_member WHERE carrier_vehicle_id = $1 AND org_id = $2 AND status = 'active' ORDER BY member_id FOR UPDATE`, [req.params.vid, me])).rows;
  await setAvailability(c, rows, a, LS.actor(req));
  return { ok: true, accepting: a.on, paused_until: a.until, updated: rows.length };
}))));
carrier.post('/members/:mid/leave', wrap((req) => cdb(req, (c, me) => txn(c, async () => {
  needUuid(req.params.mid, 'member_not_found');
  const m = (await c.query('SELECT * FROM logistics.truck_queue_member WHERE member_id = $1 AND org_id = $2 FOR UPDATE', [req.params.mid, me])).rows[0];
  if (!m) fail(404, 'member_not_found');
  // ถูกระงับ: ออกแล้วสมัครใหม่เพื่อล้างการระงับไม่ได้
  if (!['pending', 'active'].includes(m.status)) fail(409, 'member_not_active', { status: m.status });
  await c.query(`UPDATE logistics.truck_queue_member SET status = 'left', updated_at = now() WHERE member_id = $1`, [m.member_id]);
  await log(c, m.queue_id, m.member_id, 'left', {}, LS.actor(req));
  return { ok: true };
}))));

// ================================================================ เจ้าของคิว + ทีมงาน
function readQueue(b, isAdmin) {
  const name = str(b.name);
  if (name.length < 3 || name.length > 120) fail(400, 'invalid_name');
  if (!TYPES.includes(b.queue_type)) fail(400, 'invalid_queue_type', { valid: TYPES });
  if (!PROVINCES.includes(str(b.province))) fail(400, 'invalid_province');
  const list = (v, valid, error) => { const x = v === undefined || v === null ? [] : v; if (!Array.isArray(x) || x.some((i) => !valid.includes(i))) fail(400, error); return [...new Set(x)]; };
  const days = b.open_days === undefined ? [0, 1, 2, 3, 4, 5, 6] : list(b.open_days, [0, 1, 2, 3, 4, 5, 6], 'invalid_open_days').sort();
  if (!days.length) fail(400, 'invalid_open_days');
  const from = str(b.open_from) || null; const to = str(b.open_to) || null;
  if (Boolean(from) !== Boolean(to) || (from && (!TIME_RE.test(from) || !TIME_RE.test(to) || from === to))) fail(400, 'invalid_open_hours');
  const limit = str(b.member_limit) ? Number(b.member_limit) : null;
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 5000)) fail(400, 'invalid_member_limit');
  const phone = str(b.contact_phone).replace(/[\s-]/g, '') || null;
  if (phone && !/^\+?[0-9]{9,12}$/.test(phone)) fail(400, 'invalid_phone');
  const rules = str(b.rules) || null; const hub = str(b.hub_name) || null; const contact = str(b.contact_name) || null;
  if ((rules && rules.length > 2000) || (hub && hub.length > 200) || (contact && contact.length > 120)) fail(400, 'text_too_long');
  const v = {
    name, queue_type: b.queue_type, hub_name: hub, province: str(b.province), dest_provinces: list(b.dest_provinces, PROVINCES, 'invalid_province'),
    cargo_types: list(b.cargo_types, CARGO, 'invalid_cargo_type'), vehicle_classes: list(b.vehicle_classes, CLASSES, 'invalid_vehicle_class'), open_days: days, open_from: from, open_to: to,
    member_limit: limit, require_verified: b.require_verified === true, rules, contact_name: contact, contact_phone: phone,
  };
  if (isAdmin && b.priority_level !== undefined) {
    if (!['contract', 'general'].includes(b.priority_level)) fail(400, 'invalid_priority_level');
    v.priority_level = b.priority_level;
  }
  return v;
}

function manage(isAdmin) {
  const r = express.Router();
  // ทีมงาน: ตรวจสิทธิ์ที่ admin.use ด้านล่าง · เจ้าของคิว: บัญชีองค์กรหรือพนักงานผู้ดูแลคิว (lib/logisticsStaff.js)
  if (!isAdmin) r.use(requireAuth, requireOrganization);
  const actorOf = (req) => (isAdmin ? (req.subject.adminId ? `admin:${req.subject.adminId}` : 'platform') : LS.actor(req));
  const db = (req, fn) => withSessionContext(isAdmin ? 'platform' : 'organization', req.subject.subjectId, async (c) => {
    if (isAdmin) return fn(c, null);
    const me = req.subject.subjectId;
    const o = (await c.query('SELECT org_name, kyb_status FROM identity.organization WHERE org_id = $1', [me])).rows[0];
    if (!o || o.kyb_status !== 'Verified') fail(403, 'kyb_not_verified', { org_name: o && o.org_name, kyb_status: o && o.kyb_status });
    const ok = (await c.query(`SELECT 1 FROM identity.organization_role WHERE org_id = $1 AND role_type = ANY($2::text[]) AND status = 'Verified'`, [me, OWNER_ROLES])).rowCount;
    if (!ok) fail(403, 'role_not_verified', { org_name: o.org_name, role_type: 'Logistics' });
    return fn(c, me);
  });
  const queueOf = async (c, me, id, lock = '') => {
    needUuid(id, 'queue_not_found');
    return (await c.query(`SELECT * FROM logistics.truck_queue WHERE queue_id = $1 AND ($2::uuid IS NULL OR owner_org_id = $2) ${lock}`, [id, me])).rows[0] || fail(404, 'queue_not_found');
  };
  const memberOf = async (c, me, id) => {
    needUuid(id, 'member_not_found');
    const x = (await c.query('SELECT queue_id FROM logistics.truck_queue_member WHERE member_id = $1', [id])).rows[0] || fail(404, 'member_not_found');
    const q = (await c.query('SELECT * FROM logistics.truck_queue WHERE queue_id = $1 AND ($2::uuid IS NULL OR owner_org_id = $2) FOR UPDATE', [x.queue_id, me])).rows[0] || fail(404, 'member_not_found');
    const m = (await c.query('SELECT * FROM logistics.truck_queue_member WHERE member_id = $1 FOR UPDATE', [id])).rows[0];
    return { q, m };
  };
  const ownerOrg = async (c, id) => {
    needUuid(id, 'owner_not_found');
    const ok = (await c.query(
      `SELECT 1 FROM identity.organization o WHERE o.org_id = $1 AND o.kyb_status = 'Verified'
          AND EXISTS (SELECT 1 FROM identity.organization_role x WHERE x.org_id = o.org_id AND x.role_type = ANY($2::text[]) AND x.status = 'Verified')`, [id, OWNER_ROLES],
    )).rowCount;
    if (!ok) fail(409, 'owner_not_eligible');
    return id;
  };

  r.get('/queues', wrap((req) => db(req, async (c, me) => {
    const status = str(req.query.status); const text = str(req.query.q).slice(0, 80);
    const queues = (await c.query(
      `SELECT ${Q_COLS}, ${Q_COUNTS} FROM ${Q_FROM} WHERE ($1::uuid IS NULL OR q.owner_org_id = $1) AND ($2 = '' OR q.status = $2)
          AND ($3 = '' OR concat_ws(' ', q.queue_no, q.name, q.hub_name, q.province, ow.org_name) ILIKE '%' || replace(replace($3, '%', ''), '_', '\\_') || '%')
        ORDER BY (q.status = 'pending') DESC, (q.status = 'closed'), q.name LIMIT 300`, [me, status, text],
    )).rows;
    return { queues, can_create: isAdmin || !req.actingStaff };
  })));

  r.post('/queues', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const b = req.body || {};
    const v = readQueue(b, isAdmin);
    const owner = isAdmin ? (str(b.owner_org_id) ? await ownerOrg(c, str(b.owner_org_id)) : null) : me;
    if (!isAdmin) {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('truck_queue:' || $1::text))`, [me]);
      if ((await c.query(`SELECT count(*)::int AS k FROM logistics.truck_queue WHERE owner_org_id = $1 AND status = 'pending'`, [me])).rows[0].k >= 5) fail(409, 'too_many_pending_queues', { max: 5 });
    }
    const keys = Object.keys(v);
    const row = (await c.query(
      `INSERT INTO logistics.truck_queue (queue_no, owner_org_id, status, reviewed_by, reviewed_at, ${keys.join(', ')})
       VALUES ('Q-' || lpad(nextval('logistics.truck_queue_seq')::text, 4, '0'), $1, $2, $3, CASE WHEN $3::text IS NULL THEN NULL ELSE now() END, ${keys.map((_, i) => `$${i + 4}`).join(', ')}) RETURNING queue_id, queue_no, status`,
      [owner, isAdmin ? 'active' : 'pending', isAdmin ? actorOf(req) : null, ...keys.map((k) => v[k])],
    )).rows[0];
    await log(c, row.queue_id, null, 'created', { name: v.name }, actorOf(req));
    await logAccess(c, 'write', 'logistics.truck_queue', row.queue_id);
    return row;
  })), 201));

  r.put('/queues/:id', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const q = await queueOf(c, me, req.params.id, 'FOR UPDATE');
    if (q.status === 'closed') fail(409, 'queue_closed');
    const v = readQueue(req.body || {}, isAdmin);
    if (isAdmin && req.body.owner_org_id !== undefined) v.owner_org_id = str(req.body.owner_org_id) ? (str(req.body.owner_org_id) === q.owner_org_id ? q.owner_org_id : await ownerOrg(c, str(req.body.owner_org_id))) : null;
    const old = (x) => (x instanceof Date ? x.toISOString() : typeof x === 'string' && /^\d{2}:\d{2}:\d{2}$/.test(x) ? x.slice(0, 5) : x);
    const changed = Object.keys(v).filter((k) => JSON.stringify(old(q[k])) !== JSON.stringify(v[k]));
    // คำขอที่ไม่ผ่าน แก้แล้วส่งใหม่ได้
    const status = q.status === 'rejected' && !isAdmin ? 'pending' : q.status;
    const keys = Object.keys(v);
    await c.query(`UPDATE logistics.truck_queue SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, status = $2, updated_at = now() WHERE queue_id = $1`, [q.queue_id, status, ...keys.map((k) => v[k])]);
    await log(c, q.queue_id, null, status !== q.status ? 'resubmitted' : 'edited', { fields: changed }, actorOf(req));
    await logAccess(c, 'write', 'logistics.truck_queue', q.queue_id);
    return { ok: true, status, changed };
  }))));

  const STEPS = {
    pause: { to: 'paused', from: ['active'] }, resume: { to: 'active', from: ['paused'] }, close: { to: 'closed', from: ['pending', 'active', 'paused', 'rejected'] },
    ...(isAdmin ? { approve: { to: 'active', from: ['pending', 'rejected'], review: true }, reject: { to: 'rejected', from: ['pending'], review: true, note: true }, reopen: { to: 'active', from: ['closed'], review: true } } : {}),
  };
  r.post('/queues/:id/:step', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const s = Object.hasOwn(STEPS, req.params.step) ? STEPS[req.params.step] : fail(404, 'not_found');
    const q = await queueOf(c, me, req.params.id, 'FOR UPDATE');
    if (!s.from.includes(q.status)) fail(409, 'invalid_transition', { status: q.status });
    const note = str(req.body && req.body.note).slice(0, 300) || null;
    if (s.note && !note) fail(400, 'reason_required');
    // คิวที่ทีมงานพัก เจ้าของคิวเปิดเองไม่ได้
    if (!isAdmin && req.params.step === 'resume') {
      const last = (await c.query(`SELECT actor FROM logistics.truck_queue_log WHERE queue_id = $1 AND action = 'queue_pause' ORDER BY log_id DESC LIMIT 1`, [q.queue_id])).rows[0];
      if (last && !/^(org|staff):/.test(last.actor)) fail(409, 'paused_by_platform', { note: q.status_note });
    }
    await c.query(`UPDATE logistics.truck_queue SET status = $2, status_note = $3, reviewed_by = CASE WHEN $4 THEN $5 ELSE reviewed_by END, reviewed_at = CASE WHEN $4 THEN now() ELSE reviewed_at END, updated_at = now() WHERE queue_id = $1`,
      [q.queue_id, s.to, note, Boolean(s.review), actorOf(req)]);
    await log(c, q.queue_id, null, `queue_${req.params.step}`, { note }, actorOf(req));
    await logAccess(c, 'write', 'logistics.truck_queue', q.queue_id);
    return { ok: true, status: s.to };
  }))));

  const STATES = ['pending', 'active', 'unavailable', 'expired', 'suspended', 'rejected', 'left', 'removed'];
  r.get('/queues/:id/members', wrap((req) => db(req, async (c, me) => {
    const q = await queueOf(c, me, req.params.id);
    const state = str(req.query.state);
    if (state && !STATES.includes(state)) fail(400, 'invalid_state', { valid: STATES });
    const plan = req.query.start || req.query.end ? FB.readPlan({ plan_start_at: req.query.start, plan_end_at: req.query.end }) : null;
    const rows = (await c.query(
      `WITH r AS (${RANKED} AND queue_id = $1)
       SELECT m.member_id, m.state, m.accepting, m.accepting_since, m.paused_until, m.pause_reason, m.busy_now, m.ready_now, m.member_type, m.priority, r.position, m.contact_phone, m.note, m.decision_note, m.created_at,
              to_char(m.effective_from, 'YYYY-MM-DD') AS effective_from, to_char(m.effective_until, 'YYYY-MM-DD') AS effective_until, o.org_name AS carrier_name,
              v.license_plate, v.plate_province, v.wheel_class, v.body_type, v.capacity_ton, v.volume_cbm, v.is_refrigerated, v.status AS vehicle_status, v.review_status,
              (v.insurance_expires_on < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS insurance_expired, (v.registration_expires_on < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS registration_expired,
              d.full_name AS driver_name, d.phone AS driver_phone,
              CASE WHEN $3::timestamptz IS NULL THEN NULL ELSE NOT EXISTS (SELECT 1 FROM logistics.resource_booking b WHERE b.resource_key = m.resource_key AND b.status <> 'cancelled' AND b.period && tstzrange($3::timestamptz, $4::timestamptz)) END AS free_in_period
         FROM logistics.v_truck_queue_member m JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = m.carrier_vehicle_id JOIN identity.organization o ON o.org_id = m.org_id
         LEFT JOIN logistics.carrier_driver d ON d.driver_id = m.driver_id LEFT JOIN r ON r.member_id = m.member_id
        WHERE m.queue_id = $1 AND (($2 = '' AND m.status IN ('pending', 'active', 'suspended')) OR m.state = $2)
        ORDER BY (m.state = 'pending') DESC, r.position NULLS LAST, m.updated_at DESC LIMIT 1000`,
      [q.queue_id, state, plan ? plan.start.toISOString() : null, plan ? plan.end.toISOString() : null],
    )).rows.map((x) => ({ ...x, capacity_ton: n(x.capacity_ton), volume_cbm: n(x.volume_cbm) }));
    return { queue_id: q.queue_id, status: q.status, members: rows };
  })));

  r.get('/queues/:id/log', wrap((req) => db(req, async (c, me) => {
    const q = await queueOf(c, me, req.params.id);
    const rows = (await c.query(
      `SELECT l.action, l.detail, l.created_at, v.license_plate,
              CASE WHEN l.actor LIKE 'org:%' THEN (SELECT org_name FROM identity.organization WHERE org_id::text = substr(l.actor, 5))
                   WHEN l.actor LIKE 'staff:%' THEN (SELECT s.full_name || ' (' || o.org_name || ')' FROM identity.organization_member s JOIN identity.organization o ON o.org_id = s.org_id WHERE s.member_id::text = substr(l.actor, 7))
                   WHEN l.actor = 'system' THEN 'ระบบ' ELSE 'ทีมงาน AgroLink' END AS actor_name
         FROM logistics.truck_queue_log l LEFT JOIN logistics.truck_queue_member m ON m.member_id = l.member_id LEFT JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = m.carrier_vehicle_id
        WHERE l.queue_id = $1 ORDER BY l.log_id DESC LIMIT 200`, [q.queue_id],
    )).rows;
    return { log: rows };
  })));

  const DECISIONS = {
    approve: { to: 'active', from: ['pending'] }, reject: { to: 'rejected', from: ['pending'], note: true }, suspend: { to: 'suspended', from: ['active'], note: true },
    restore: { to: 'active', from: ['suspended'] }, remove: { to: 'removed', from: ['active', 'suspended'], note: true },
  };
  r.post('/members/:mid/decision', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const act = str(req.body && req.body.action);
    const d = Object.hasOwn(DECISIONS, act) ? DECISIONS[act] : fail(400, 'invalid_action', { valid: Object.keys(DECISIONS) });
    const { q, m } = await memberOf(c, me, req.params.mid);
    if (!d.from.includes(m.status)) fail(409, 'invalid_transition', { status: m.status });
    const note = str(req.body.note).slice(0, 300) || null;
    if (d.note && !note) fail(400, 'reason_required');
    if (d.to === 'active') {
      if (!['active', 'paused'].includes(q.status)) fail(409, 'queue_not_active', { status: q.status });
      const v = (await c.query('SELECT status, review_status, wheel_class FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [m.carrier_vehicle_id])).rows[0];
      if (v.status !== 'active') fail(409, 'vehicle_inactive');
      if (v.review_status === 'suspended') fail(409, 'vehicle_suspended');
      if ((q.require_verified || (await FB.settings(c)).require_verified) && v.review_status !== 'verified') fail(409, 'vehicle_not_verified');
      if (q.vehicle_classes.length && !q.vehicle_classes.includes(v.wheel_class)) fail(409, 'vehicle_class_not_allowed');
      if (await full(c, q, m.member_id)) fail(409, 'queue_full', { max: q.member_limit });
    }
    await c.query(
      `UPDATE logistics.truck_queue_member SET status = $2, decision_note = $3, decided_by = $4, decided_at = now(), updated_at = now(), accepting_since = CASE WHEN $2 = 'active' THEN now() ELSE accepting_since END WHERE member_id = $1`,
      [m.member_id, d.to, note, actorOf(req)],
    );
    await log(c, q.queue_id, m.member_id, `member_${act}`, { note }, actorOf(req));
    await logAccess(c, 'write', 'logistics.truck_queue_member', m.member_id);
    return { ok: true, status: d.to };
  }))));

  r.put('/members/:mid', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const b = req.body || {};
    const { q, m } = await memberOf(c, me, req.params.mid);
    if (!['pending', 'active', 'suspended'].includes(m.status)) fail(409, 'member_not_active', { status: m.status });
    const priority = Number(b.priority);
    if (!Number.isInteger(priority) || priority < 1 || priority > 9) fail(400, 'invalid_priority');
    if (!MEMBER_TYPES.includes(b.member_type)) fail(400, 'invalid_member_type');
    const from = str(b.effective_from) || null; const until = str(b.effective_until) || null;
    if ((from && !isDate(from)) || (until && !isDate(until)) || (from && until && until < from)) fail(400, 'invalid_period');
    if (b.member_type === 'temporary' && !until) fail(400, 'temporary_needs_until');
    await c.query('UPDATE logistics.truck_queue_member SET priority = $2, member_type = $3, effective_from = $4, effective_until = $5, updated_at = now() WHERE member_id = $1', [m.member_id, priority, b.member_type, from, until]);
    await log(c, q.queue_id, m.member_id, 'member_edited', { priority, member_type: b.member_type, effective_from: from, effective_until: until }, actorOf(req));
    return { ok: true };
  }))));

  if (isAdmin) {
    r.get('/owners', wrap((req) => db(req, async (c) => ({
      owners: (await c.query(
        `SELECT o.org_id, o.org_name, o.org_type FROM identity.organization o WHERE o.kyb_status = 'Verified'
            AND EXISTS (SELECT 1 FROM identity.organization_role x WHERE x.org_id = o.org_id AND x.role_type = ANY($1::text[]) AND x.status = 'Verified')
            AND ($2 = '' OR o.org_name ILIKE '%' || replace(replace($2, '%', ''), '_', '\\_') || '%') ORDER BY o.org_name LIMIT 50`, [OWNER_ROLES, str(req.query.q).slice(0, 80)],
      )).rows,
    }))));
  }
  return r;
}

const admin = express.Router();
admin.use('/truck-queues', requireAuth, requirePlatform, manage(true));

module.exports = { carrier, owner: manage(false), admin };
