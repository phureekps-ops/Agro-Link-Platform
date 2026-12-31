const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const FB = require('../lib/fleetBooking');
const BD = require('../lib/border');

/**
 * ระบบขนส่งรวม ช่วง 1 (db/grant_logistics_core_lg1.sql)
 *
 * ผู้ขนส่ง (องค์กรบทบาท Logistics ที่ผ่านการยืนยัน) · mount ที่ /logistics/fleet
 *   GET  /calendar?from=YYYY-MM-DD&days=7     รถ คนขับ และการจองของตนทุกระบบ + งานที่ยังไม่มีช่วงเวลา/เวลาชน
 *   GET  /check?vehicle_id&driver_id&start&end&kind&id   ว่างไหม — ติดงานไหน
 *   POST /works/:kind/:id/plan                { plan_start_at, plan_end_at }  กำหนด/เลื่อนเวลาของงานที่จัดรถแล้ว
 *   POST /blocks                              { vehicle_id | driver_id, start_at, end_at, reason }  ซ่อมบำรุง/ลางาน · POST /blocks/:id/cancel
 *   GET  /documents/:type/:id · POST /documents { resource_type, resource_id, doc_type, file_id } · POST /documents/:id/remove
 *   POST /:type/:id/submit                    ส่งรถ/คนขับให้ทีมงานตรวจ (type = vehicles | drivers)
 * ทีมงาน · mount ที่ /admin
 *   GET  /transport-network/overview?from&to&kind&status&q     จำนวนตามสถานะกลาง + รายการงานทุกระบบ
 *   GET  /transport-network/fleet?status&type&q                รถ/คนขับ + เอกสาร · POST /transport-network/fleet/:type/:id/decision { action, note? }
 *   GET/PUT /transport-network/settings                        เวลาขึ้น/ลงสินค้า · บังคับตรวจรถก่อนรับงาน
 */
const router = express.Router();
const admin = express.Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DOC_TYPES = ['registration', 'tax', 'insurance', 'transport_permit', 'driver_license', 'photo', 'other'];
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
const db = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, async (c) => {
  if (req.subject.subjectType === 'organization') {
    const ok = (await c.query('SELECT procurement.is_transport_provider($1) AS ok', [req.subject.subjectId])).rows[0].ok;
    if (!ok) fail(403, 'not_transport_member');
  }
  return fn(c, req.subject.subjectId);
});
router.use(requireAuth, requireOrganization);

/** งานของแต่ละระบบ: ตาราง · เงื่อนไขเจ้าของ · สถานะที่ยังเลื่อนเวลาได้ */
const WORKS = {
  transport_job: { table: 'procurement.transport_job', pk: 'job_id', own: 'w.carrier_org_id = $2', open: ['assigned', 'picked_up', 'in_transit'] },
  procurement_trip: { table: 'procurement.transport_trip', pk: 'trip_id', own: '(SELECT o.carrier_org_id FROM procurement.transport_order o WHERE o.order_id = w.order_id) = $2', open: ['assigned', 'in_transit'] },
  group_buy_trip: { table: 'procurement.shipment_trip', pk: 'trip_id', own: 'w.carrier_org_id = $2', open: ['planned', 'loading', 'in_transit'] },
};
const TABLES = {
  vehicle: { table: 'logistics.carrier_vehicle', pk: 'carrier_vehicle_id', missing: 'vehicle_not_found' },
  driver: { table: 'logistics.carrier_driver', pk: 'driver_id', missing: 'driver_not_found' },
};
const typeOf = (v) => ({ vehicles: 'vehicle', drivers: 'driver', vehicle: 'vehicle', driver: 'driver' }[str(v)] || fail(404, 'not_found'));

// ---------------------------------------------------------------- ปฏิทิน
router.get('/calendar', wrap((req) => db(req, async (c, me) => {
  const from = str(req.query.from) || FB.ymd(new Date());
  const days = Number(req.query.days || 7);
  if (!isDate(from)) fail(400, 'invalid_from');
  if (!Number.isInteger(days) || days < 1 || days > 31) fail(400, 'invalid_days');
  const start = FB.bkk(from, '00:00');
  const end = new Date(start.getTime() + days * 864e5);
  const vehicles = (await c.query(
    `SELECT carrier_vehicle_id, license_plate, plate_province, wheel_class, body_type, capacity_ton, volume_cbm, is_refrigerated, status, review_status,
            to_char(insurance_expires_on, 'YYYY-MM-DD') AS insurance_expires_on, to_char(registration_expires_on, 'YYYY-MM-DD') AS registration_expires_on
       FROM logistics.carrier_vehicle WHERE org_id = $1 ORDER BY status, license_plate`, [me],
  )).rows.map((v) => ({ ...v, capacity_ton: n(v.capacity_ton), volume_cbm: n(v.volume_cbm) }));
  const drivers = (await c.query(
    `SELECT driver_id, full_name, phone, license_class, to_char(license_expires_on, 'YYYY-MM-DD') AS license_expires_on, status, review_status
       FROM logistics.carrier_driver WHERE org_id = $1 ORDER BY status, full_name`, [me],
  )).rows;
  // หางและตู้ (ช่วง 7): จองพร้อมหัวลากและคนขับ
  const equipment = (await c.query(`SELECT equipment_id, kind, registry_no, plate_province, type, size, is_reefer, status FROM logistics.equipment WHERE org_id = $1 ORDER BY status, kind DESC, registry_no`, [me])).rows;
  // การจองตามกุญแจกลาง: งานของบริษัทอื่น (รถ/คนขับคนเดียวกัน) เห็นเฉพาะช่วงเวลาที่ไม่ว่าง
  const bookings = (await c.query(
    `WITH k AS (
       SELECT 'vehicle' AS type, carrier_vehicle_id AS id, logistics.vehicle_key(license_plate, plate_province, carrier_vehicle_id) AS key FROM logistics.carrier_vehicle WHERE org_id = $1
       UNION ALL SELECT 'driver', driver_id, logistics.driver_key(license_no, full_name, driver_id) FROM logistics.carrier_driver WHERE org_id = $1
       UNION ALL SELECT kind, equipment_id, logistics.equipment_key(kind, registry_no, plate_province, equipment_id) FROM logistics.equipment WHERE org_id = $1)
     SELECT k.type AS resource, k.id AS resource_id, (b.org_id = $1) AS own, b.booking_id, b.source_kind, b.source_id, b.label, b.status, lower(b.period) AS start_at, upper(b.period) AS end_at,
            w.std_status, w.shipper_name, w.cargo, w.tons, w.origin_province, w.dest_province, w.plate, w.driver_name, w.departed_at, w.arrived_at
       FROM k JOIN logistics.resource_booking b ON b.resource_key = k.key AND b.status <> 'cancelled' AND b.period && tstzrange($2::timestamptz, $3::timestamptz)
       LEFT JOIN logistics.v_transport_work w ON b.org_id = $1 AND w.source_kind = b.source_kind AND w.source_id = b.source_id
      ORDER BY lower(b.period)`, [me, start.toISOString(), end.toISOString()],
  )).rows.map((b) => (b.own
    ? { ...b, tons: n(b.tons), overdue: b.status === 'active' && !['fleet_block', 'route_reservation', 'freight_hold', 'queue_trip'].includes(b.source_kind) && new Date(b.end_at).getTime() < Date.now() }
    : { resource: b.resource, resource_id: b.resource_id, own: false, booking_id: b.booking_id, start_at: b.start_at, end_at: b.end_at, status: b.status }));
  // งานที่ต้องจัดการ: ยังไม่จัดรถ หรือจัดรถแล้วแต่ยังไม่ได้จองเวลา (งานเดิมที่เวลาชนกัน)
  const todo = (await c.query(
    `SELECT w.source_kind, w.source_id, w.ref_no, w.std_status, w.shipper_name, w.cargo, w.tons, w.origin_province, w.dest_province, w.plate, w.driver_name,
            to_char(w.work_date, 'YYYY-MM-DD') AS work_date, w.plan_start_at, w.plan_end_at, (w.std_status <> 'awarded') AS needs_time
       FROM logistics.v_transport_work w
      WHERE w.carrier_org_id = $1 AND (w.std_status = 'awarded' OR (w.std_status IN ('assigned', 'loading', 'in_transit') AND w.source_kind <> 'coop_shipment'
            AND NOT EXISTS (SELECT 1 FROM logistics.resource_booking b WHERE b.source_kind = w.source_kind AND b.source_id = w.source_id AND b.status = 'active')))
      ORDER BY w.work_date NULLS LAST LIMIT 100`, [me],
  )).rows.map((w) => ({ ...w, tons: n(w.tons) }));
  return { from, days, vehicles, drivers, equipment, bookings, todo, settings: await FB.settings(c) };
})));

router.get('/check', wrap((req) => db(req, async (c, me) => {
  const q = req.query;
  if (!q.vehicle_id && !q.driver_id) fail(400, 'vehicle_or_driver_required');
  if (q.vehicle_id) needUuid(q.vehicle_id, 'vehicle_not_found');
  if (q.driver_id) needUuid(q.driver_id, 'driver_not_found');
  if (q.id) needUuid(q.id, 'work_not_found');
  const plan = FB.readPlan({ plan_start_at: q.start, plan_end_at: q.end });
  const vehicle = q.vehicle_id ? (await c.query('SELECT * FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2', [q.vehicle_id, me])).rows[0] : null;
  const driver = q.driver_id ? (await c.query('SELECT * FROM logistics.carrier_driver WHERE driver_id = $1 AND org_id = $2', [q.driver_id, me])).rows[0] : null;
  if (q.vehicle_id && !vehicle) fail(404, 'vehicle_not_found');
  if (q.driver_id && !driver) fail(404, 'driver_not_found');
  const list = await FB.conflicts(c, { me, vehicleId: q.vehicle_id || null, driverId: q.driver_id || null, start: plan.start, end: plan.end, kind: str(q.kind) || null, id: q.id || null });
  const r = FB.readiness({ vehicle, driver, end: plan.end, cfg: await FB.settings(c) });
  return { available: !list.length && !r.errors.length, conflicts: list, errors: r.errors, warnings: r.warnings };
})));

router.post('/works/:kind/:id/plan', wrap((req) => db(req, (c, me) => FB.again(() => txn(c, async () => {
  const w = WORKS[req.params.kind] || fail(404, 'work_not_found');
  needUuid(req.params.id, 'work_not_found');
  const plan = FB.readPlan(req.body);
  const row = (await c.query(`SELECT w.* FROM ${w.table} w WHERE w.${w.pk} = $1 AND ${w.own} FOR UPDATE OF w`, [req.params.id, me])).rows[0];
  if (!row) fail(404, 'work_not_found');
  if (!w.open.includes(row.status)) fail(409, 'work_closed', { status: row.status });
  if (!row.carrier_vehicle_id || !row.driver_id) fail(409, 'vehicle_not_assigned');
  const vehicle = (await c.query('SELECT * FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [row.carrier_vehicle_id])).rows[0];
  const driver = (await c.query('SELECT * FROM logistics.carrier_driver WHERE driver_id = $1', [row.driver_id])).rows[0];
  const warnings = await FB.assertAssignable(c, { me, vehicle, driver, plan, kind: req.params.kind, id: req.params.id });
  if (req.params.kind === 'transport_job') BD.assertCutoff(await BD.assertPermitted(c, row.job_id, { vehicle, driver, plan }), row, plan, (await FB.settings(c)).load_minutes);   // ข้ามแดน (ช่วง 8)
  await c.query(
    `UPDATE ${w.table} SET plan_start_at = $2, plan_end_at = $3, updated_at = now()${req.params.kind === 'procurement_trip' ? ", planned_date = ($2::timestamptz AT TIME ZONE 'Asia/Bangkok')::date" : ''} WHERE ${w.pk} = $1`,
    [req.params.id, plan.start.toISOString(), plan.end.toISOString()],
  );
  await logAccess(c, 'write', w.table, req.params.id);
  return { ok: true, plan_start_at: plan.start, plan_end_at: plan.end, warnings };
})))));

// ---------------------------------------------------------------- ช่วงไม่ว่าง (ซ่อมบำรุง · ลางาน)
router.post('/blocks', wrap((req) => db(req, (c, me) => FB.again(() => txn(c, async () => {
  const b = req.body || {};
  const type = b.vehicle_id ? 'vehicle' : 'driver';
  const id = str(b.vehicle_id || b.driver_id);
  if (b.vehicle_id && b.driver_id) fail(400, 'vehicle_or_driver_required');
  needUuid(id, TABLES[type].missing);
  const plan = FB.readPlan({ plan_start_at: b.start_at, plan_end_at: b.end_at });
  const reason = str(b.reason);
  if (reason.length < 2 || reason.length > 200) fail(400, 'reason_required');
  if (!(await c.query(`SELECT 1 FROM ${TABLES[type].table} WHERE ${TABLES[type].pk} = $1 AND org_id = $2`, [id, me])).rowCount) fail(404, TABLES[type].missing);
  const list = await FB.conflicts(c, { me, vehicleId: type === 'vehicle' ? id : null, driverId: type === 'driver' ? id : null, start: plan.start, end: plan.end });
  if (list.length) fail(409, 'time_conflict', { conflicts: list });
  const r = (await c.query(
    `INSERT INTO logistics.fleet_block (org_id, carrier_vehicle_id, driver_id, start_at, end_at, reason) VALUES ($1, $2, $3, $4, $5, $6) RETURNING block_id`,
    [me, type === 'vehicle' ? id : null, type === 'driver' ? id : null, plan.start.toISOString(), plan.end.toISOString(), reason],
  )).rows[0];
  await logAccess(c, 'write', 'logistics.fleet_block', r.block_id);
  return { ok: true, block_id: r.block_id };
}))), 201));
router.post('/blocks/:id/cancel', wrap((req) => db(req, async (c, me) => {
  needUuid(req.params.id, 'block_not_found');
  const r = await c.query(`UPDATE logistics.fleet_block SET status = 'cancelled', cancelled_at = now() WHERE block_id = $1 AND org_id = $2 AND status = 'active'`, [req.params.id, me]);
  if (!r.rowCount) fail(404, 'block_not_found');
  await logAccess(c, 'write', 'logistics.fleet_block', req.params.id);
  return { ok: true };
})));

// ---------------------------------------------------------------- เอกสาร + ส่งตรวจ
const documents = async (c, type, ids) => (ids.length ? (await c.query(
  `SELECT d.document_id, d.resource_id, d.doc_type, d.file_id, d.created_at, f.original_filename, f.content_type
     FROM logistics.fleet_document d JOIN storage.file_object f ON f.file_id = d.file_id
    WHERE d.resource_type = $1 AND d.resource_id = ANY($2::uuid[]) AND d.removed_at IS NULL ORDER BY d.created_at`, [type, ids],
)).rows : []);
async function ownResource(c, me, type, id, lock = false) {
  needUuid(id, TABLES[type].missing);
  const r = (await c.query(`SELECT * FROM ${TABLES[type].table} WHERE ${TABLES[type].pk} = $1 AND org_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, me])).rows[0];
  return r || fail(404, TABLES[type].missing);
}
router.get('/documents/:type/:id', wrap((req) => db(req, async (c, me) => {
  const type = typeOf(req.params.type);
  const r = await ownResource(c, me, type, str(req.params.id));
  return { review_status: r.review_status, review_note: r.review_note, reviewed_at: r.reviewed_at, documents: await documents(c, type, [req.params.id]) };
})));
router.post('/documents', wrap((req) => db(req, (c, me) => txn(c, async () => {
  const b = req.body || {};
  const type = typeOf(b.resource_type);
  await ownResource(c, me, type, str(b.resource_id));
  if (!DOC_TYPES.includes(b.doc_type)) fail(400, 'invalid_doc_type', { valid: DOC_TYPES });
  needUuid(b.file_id, 'file_not_found');
  const f = (await c.query(`SELECT 1 FROM storage.file_object WHERE file_id = $1 AND owner_subject_type = 'organization' AND owner_subject_id = $2`, [b.file_id, me])).rowCount;
  if (!f) fail(404, 'file_not_found');
  const have = (await c.query('SELECT count(*)::int AS k FROM logistics.fleet_document WHERE resource_type = $1 AND resource_id = $2 AND removed_at IS NULL', [type, b.resource_id])).rows[0].k;
  if (have >= 15) fail(409, 'too_many_documents', { max: 15 });
  const r = (await c.query('INSERT INTO logistics.fleet_document (org_id, resource_type, resource_id, doc_type, file_id) VALUES ($1, $2, $3, $4, $5) RETURNING document_id', [me, type, b.resource_id, b.doc_type, b.file_id])).rows[0];
  await logAccess(c, 'write', 'logistics.fleet_document', r.document_id);
  return { ok: true, document_id: r.document_id };
})), 201));
router.post('/documents/:id/remove', wrap((req) => db(req, async (c, me) => {
  needUuid(req.params.id, 'document_not_found');
  const r = await c.query('UPDATE logistics.fleet_document SET removed_at = now() WHERE document_id = $1 AND org_id = $2 AND removed_at IS NULL', [req.params.id, me]);
  if (!r.rowCount) fail(404, 'document_not_found');
  return { ok: true };
})));
async function setReview(c, type, row, to, note, actor) {
  const t = TABLES[type];
  await c.query(`UPDATE ${t.table} SET review_status = $2, review_note = $3, reviewed_at = CASE WHEN $4 THEN now() ELSE reviewed_at END, reviewed_by = CASE WHEN $4 THEN $5 ELSE reviewed_by END, updated_at = now() WHERE ${t.pk} = $1`,
    [row[t.pk], to, note, /^admin|^platform/.test(actor), actor]);
  await c.query('INSERT INTO logistics.fleet_review_log (resource_type, resource_id, from_status, to_status, note, actor) VALUES ($1, $2, $3, $4, $5, $6)', [type, row[t.pk], row.review_status, to, note, actor]);
}
router.post('/:type/:id/submit', wrap((req) => db(req, (c, me) => txn(c, async () => {
  const type = typeOf(req.params.type);
  const r = await ownResource(c, me, type, str(req.params.id), true);
  if (r.review_status === 'suspended') fail(409, 'resource_suspended', { note: r.review_note });
  if (['pending', 'verified'].includes(r.review_status)) fail(409, 'already_submitted', { review_status: r.review_status });
  const need = type === 'vehicle' ? 'registration' : 'driver_license';
  const docs = await documents(c, type, [req.params.id]);
  if (!docs.some((d) => d.doc_type === need)) fail(409, 'document_required', { doc_type: need });
  await setReview(c, type, r, 'pending', null, `org:${me}`);
  return { ok: true, review_status: 'pending' };
}))));

// ================================================================ ทีมงาน
admin.use('/transport-network', requireAuth, requirePlatform);
const KINDS = ['transport_job', 'procurement_trip', 'group_buy_trip', 'coop_shipment'];
const STD = ['open', 'awarded', 'assigned', 'loading', 'in_transit', 'delivered', 'completed', 'cancelled'];
const LATE = `((w.std_status IN ('assigned', 'loading') AND w.plan_start_at < now() - interval '30 minutes' AND w.departed_at IS NULL) OR (w.std_status = 'in_transit' AND w.plan_end_at < now()))`;

admin.get('/transport-network/overview', wrap((req) => db(req, async (c) => {
  const q = req.query;
  const to = str(q.to) || FB.ymd(new Date(Date.now() + 14 * 864e5));
  const from = str(q.from) || FB.ymd(new Date(Date.now() - 14 * 864e5));
  if (!isDate(from) || !isDate(to) || from > to) fail(400, 'invalid_period');
  const kind = str(q.kind); const status = str(q.status);
  if (kind && !KINDS.includes(kind)) fail(400, 'invalid_kind');
  if (status && status !== 'late' && !STD.includes(status)) fail(400, 'invalid_status');
  const base = `logistics.v_transport_work w WHERE NOT procurement.is_demo_org(w.shipper_org_id) AND w.work_date BETWEEN $1::date AND $2::date AND ($3 = '' OR w.source_kind = $3)`;
  const counts = (await c.query(`SELECT w.source_kind, w.std_status, count(*)::int AS jobs, COALESCE(sum(w.tons), 0)::float8 AS tons, count(*) FILTER (WHERE ${LATE})::int AS late FROM ${base} GROUP BY 1, 2`, [from, to, kind])).rows;
  const text = str(q.q).slice(0, 80);
  const rows = (await c.query(
    `SELECT w.source_kind, w.source_id, w.ref_no, w.std_status, w.shipper_name, ca.org_name AS carrier_name, w.cargo, w.tons, w.origin_province, w.dest_province, w.plate, w.driver_name,
            to_char(w.work_date, 'YYYY-MM-DD') AS work_date, w.plan_start_at, w.plan_end_at, w.departed_at, w.arrived_at, ${LATE} AS late
       FROM ${base.replace(' w WHERE', ' w LEFT JOIN identity.organization ca ON ca.org_id = w.carrier_org_id WHERE')}
        AND ($4 = '' OR ($4 = 'late' AND ${LATE}) OR w.std_status = $4)
        AND ($5 = '' OR concat_ws(' ', w.ref_no, w.shipper_name, ca.org_name, w.plate, w.driver_name, w.cargo) ILIKE '%' || replace(replace($5, '%', ''), '_', '\\_') || '%')
      ORDER BY w.work_date DESC, w.created_at DESC LIMIT 300`, [from, to, kind, status, text],
  )).rows.map((r) => ({ ...r, tons: n(r.tons) }));
  const fleet = (await c.query(
    `SELECT count(*) FILTER (WHERE status = 'active')::int AS vehicles, count(DISTINCT org_id) FILTER (WHERE status = 'active')::int AS carriers,
            count(*) FILTER (WHERE review_status = 'pending')::int AS vehicles_pending, count(*) FILTER (WHERE status = 'active' AND review_status = 'verified')::int AS vehicles_verified,
            (SELECT count(*)::int FROM logistics.carrier_driver WHERE status = 'active') AS drivers, (SELECT count(*)::int FROM logistics.carrier_driver WHERE review_status = 'pending') AS drivers_pending,
            (SELECT count(DISTINCT resource_key)::int FROM logistics.resource_booking WHERE resource_type = 'vehicle' AND status = 'active' AND period @> now()) AS vehicles_busy
       FROM logistics.carrier_vehicle`,
  )).rows[0];
  return { from, to, counts, rows, fleet };
})));

admin.get('/transport-network/fleet', wrap((req) => db(req, async (c) => {
  const type = req.query.type ? typeOf(req.query.type) : 'vehicle';
  const status = str(req.query.status) || 'pending';
  if (!['all', 'unverified', 'pending', 'verified', 'rejected', 'suspended', 'duplicate'].includes(status)) fail(400, 'invalid_status');
  const text = str(req.query.q).slice(0, 80);
  const key = type === 'vehicle' ? 'logistics.vehicle_key(r.license_plate, r.plate_province, r.carrier_vehicle_id)' : 'logistics.driver_key(r.license_no, r.full_name, r.driver_id)';
  const cols = type === 'vehicle'
    ? `r.carrier_vehicle_id AS id, r.license_plate, r.plate_province, r.vehicle_type, r.wheel_class, r.body_type, r.capacity_ton, r.gvw_tons, r.volume_cbm, r.is_refrigerated,
       to_char(r.insurance_expires_on, 'YYYY-MM-DD') AS insurance_expires_on, to_char(r.registration_expires_on, 'YYYY-MM-DD') AS registration_expires_on, to_char(r.permit_expires_on, 'YYYY-MM-DD') AS permit_expires_on,
       r.temp_min_c::float8 AS temp_min_c, r.temp_max_c::float8 AS temp_max_c`
    : `r.driver_id AS id, r.full_name, r.phone, r.license_no, r.license_class, to_char(r.license_expires_on, 'YYYY-MM-DD') AS license_expires_on`;
  const rows = (await c.query(
    `WITH r AS (SELECT ${cols}, r.org_id, o.org_name, r.status, r.review_status, r.review_note, r.reviewed_at, r.updated_at, ${key} AS key
                  FROM ${TABLES[type].table} r JOIN identity.organization o ON o.org_id = r.org_id)
     SELECT r.*, (SELECT array_agg(DISTINCT x.org_name) FROM r x WHERE x.key = r.key AND x.org_id <> r.org_id AND x.status = 'active') AS also_in,
            (SELECT count(*)::int FROM r x WHERE x.key = r.key AND x.org_id = r.org_id AND x.id <> r.id AND x.status = 'active' AND r.status = 'active') AS same_org
       FROM r WHERE ($1 = 'all' OR r.review_status = $1 OR ($1 = 'duplicate' AND r.status = 'active' AND EXISTS (SELECT 1 FROM r x WHERE x.key = r.key AND x.id <> r.id AND x.status = 'active')))
        AND ($2 = '' OR concat_ws(' ', r.org_name, ${type === 'vehicle' ? 'r.license_plate, r.plate_province' : 'r.full_name, r.phone'}) ILIKE '%' || replace(replace($2, '%', ''), '_', '\\_') || '%')
      ORDER BY (r.review_status = 'pending') DESC, r.updated_at DESC LIMIT 200`, [status, text],
  )).rows;
  const docs = await documents(c, type, rows.map((r) => r.id));
  return { type, status, rows: rows.map(({ key: _k, ...r }) => ({ ...r, capacity_ton: n(r.capacity_ton), gvw_tons: n(r.gvw_tons), volume_cbm: n(r.volume_cbm), documents: docs.filter((d) => d.resource_id === r.id) })) };
})));

const ACTIONS = { approve: ['verified', ['pending', 'unverified', 'rejected']], reject: ['rejected', ['pending']], suspend: ['suspended', ['unverified', 'pending', 'verified', 'rejected']], restore: ['unverified', ['suspended']] };
admin.post('/transport-network/fleet/:type/:id/decision', wrap((req) => db(req, (c) => txn(c, async () => {
  const type = typeOf(req.params.type);
  needUuid(req.params.id, TABLES[type].missing);
  const a = ACTIONS[str(req.body && req.body.action)] || fail(400, 'invalid_action', { valid: Object.keys(ACTIONS) });
  const note = str(req.body && req.body.note).slice(0, 300) || null;
  if (['rejected', 'suspended'].includes(a[0]) && !note) fail(400, 'reason_required');
  const row = (await c.query(`SELECT * FROM ${TABLES[type].table} WHERE ${TABLES[type].pk} = $1 FOR UPDATE`, [req.params.id])).rows[0] || fail(404, TABLES[type].missing);
  if (!a[1].includes(row.review_status)) fail(409, 'invalid_transition', { review_status: row.review_status });
  // ทะเบียนนี้ผ่านตรวจกับบริษัทอื่นแล้ว: ผ่านซ้ำได้เมื่อทีมงานใส่เหตุผล (เช่น รถร่วมบริการ)
  if (a[0] === 'verified' && type === 'vehicle' && (note || '').length < 3) {
    const other = (await c.query(`SELECT o.org_name FROM logistics.carrier_vehicle x JOIN identity.organization o ON o.org_id = x.org_id WHERE x.carrier_vehicle_id <> $1 AND x.org_id <> $4 AND x.status = 'active' AND x.review_status = 'verified'
        AND logistics.vehicle_key(x.license_plate, x.plate_province, x.carrier_vehicle_id) = logistics.vehicle_key($2, $3, $1) LIMIT 1`, [row.carrier_vehicle_id, row.license_plate, row.plate_province, row.org_id])).rows[0];
    if (other) fail(409, 'plate_verified_elsewhere', { org_name: other.org_name });
  }
  await setReview(c, type, row, a[0], note, req.subject.adminId ? `admin:${req.subject.adminId}` : 'platform');
  await logAccess(c, 'write', TABLES[type].table, req.params.id);
  return { ok: true, review_status: a[0] };
}))));

/** รถใช้งานที่ยังไม่กรอกวันหมดประกัน/ภาษี = จะรับงานไม่ได้ถ้าเปิดบังคับ */
const undated = async (c) => (await c.query(`SELECT count(*)::int AS trucks, count(*) FILTER (WHERE insurance_expires_on IS NULL OR registration_expires_on IS NULL)::int AS undated FROM logistics.carrier_vehicle WHERE status = 'active' AND NOT procurement.is_demo_org(org_id)`)).rows[0];
admin.get('/transport-network/settings', wrap((req) => db(req, async (c) => ({ ...(await FB.settings(c)),
  ...(await c.query('SELECT updated_by, updated_at FROM logistics.transport_settings')).rows[0], ...(await undated(c)) }))));
admin.put('/transport-network/settings', wrap((req) => db(req, async (c) => {
  const b = req.body || {};
  const int = (v, lo, hi, f) => { const x = Number(v); if (v === '' || v === null || v === undefined || !Number.isInteger(x) || x < lo || x > hi) fail(400, `invalid_${f}`); return x; };
  const r = (await c.query(
    `UPDATE logistics.transport_settings SET load_minutes = $1, unload_minutes = $2, coop_default_hours = $3, require_verified = $4, updated_by = $5, updated_at = now(), require_doc_dates = COALESCE($6, require_doc_dates)
     RETURNING load_minutes, unload_minutes, coop_default_hours, require_verified, require_doc_dates, updated_by, updated_at`,
    [int(b.load_minutes, 0, 720, 'load_minutes'), int(b.unload_minutes, 0, 720, 'unload_minutes'), int(b.coop_default_hours, 1, 72, 'coop_default_hours'), b.require_verified === true,
      req.subject.adminId ? `admin:${req.subject.adminId}` : 'platform', typeof b.require_doc_dates === 'boolean' ? b.require_doc_dates : null],
  )).rows[0];
  await logAccess(c, 'write', 'logistics.transport_settings', null);
  return r;
})));

module.exports = router;
module.exports.admin = admin;
