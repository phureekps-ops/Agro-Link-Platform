const express = require('express');

const { logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const FB = require('../lib/fleetBooking');
const LS = require('../lib/logisticsStaff');
const RP = require('../lib/routePlan');
const DP = require('../lib/dispatch');
const { UUID_RE, TIME_RE, CARGO, CLASSES, PROVINCES, DAYS, fail, str, n, needUuid, isDate, list, phone, period, wrap, txn, carrierDb, ownerDb, ownerOrg, findOwners, ACTOR_NAME, changedFields } = require('../lib/logisticsCommon');

/**
 * ระบบขนส่งรวม ช่วง 3 — เส้นทางประจำ (db/grant_logistics_route_lg3.sql)
 *
 * ผู้ขนส่ง · mount ที่ /logistics/routes
 *   GET  /?province&q                 เส้นทางที่เปิดรับรถประจำ + ตาราง ราคา SLA · GET /mine รถของตนในทุกเส้นทาง
 *   GET  /schedule?from&days          ตารางรอบล่วงหน้าของเส้นทางที่ตนมีรถประจำ + คำขอจองที่ต้องตอบ
 *   POST /:id/apply                   { vehicle_ids[], role, days?, offer_price?, contact_phone?, note? } → ผลรายคัน · POST /trucks/:tid/leave
 *   POST /reservations/respond        { ids[], accept, driver_id?, note? } → ผลรายรอบ (ตอบรับ = ล็อกเวลารถในปฏิทิน) · POST /reservations/:id/cancel { note }
 * ผู้ดูแลเส้นทาง (ผู้ขนส่ง/สหกรณ์ที่ยืนยันแล้ว) · mount ที่ /route-owner — ทีมงานใช้ชุดเดียวกันที่ /admin/transport-routes (ทุกเส้นทาง)
 *   GET/POST /routes · PUT /routes/:id · POST /routes/:id/pause | resume | close   (ทีมงานเพิ่ม approve | reject | reopen · GET /owners)
 *   GET/POST /routes/:id/schedules · POST /schedules/:sid/end
 *   GET  /routes/:id/trucks · POST /trucks/:tid/decision { action: approve|reject|suspend|restore|remove, role?, rank?, note? } · PUT /trucks/:tid { role, rank, days, effective_from, effective_until }
 *   GET  /routes/:id/rounds?from&days · POST /routes/:id/rounds (รอบพิเศษ) · PUT /rounds/:rid { trucks, forecast_tons, note } · POST /rounds/:rid/cancel { note }
 *   GET  /rounds/:rid/candidates · POST /rounds/:rid/request { route_truck_ids[], respond_hours? } · POST /routes/:id/request-upcoming { days, respond_hours? }
 *   POST /reservations/:id/confirm (มีงานแล้ว ไม่คืนรถอัตโนมัติ) · POST /reservations/:id/cancel { note } · GET /routes/:id/log
 */
const TYPES = ['fixed', 'corridor', 'regional', 'scheduled', 'on_demand'];
const ROLES = ['primary', 'secondary', 'backup'];
const LIVE = "('requested', 'reserved', 'confirmed', 'used')";
const log = (c, routeId, { truck = null, round = null } = {}, action, detail, actor) => c.query(
  'INSERT INTO logistics.transport_route_log (route_id, route_truck_id, round_id, action, detail, actor) VALUES ($1, $2, $3, $4, $5, $6)', [routeId, truck, round, action, JSON.stringify(detail || {}), actor],
);
const release = (c) => c.query('SELECT logistics.release_due_reservations()');
const ids = (v, error, max) => { const x = [...new Set(Array.isArray(v) ? v.map(str) : [])]; if (!x.length || x.length > max || x.some((i) => !UUID_RE.test(i))) fail(400, error); return x; };

const R_COLS = `r.route_id, r.route_no, r.owner_org_id, COALESCE(ow.org_name, 'AgroLink') AS owner_name, r.name, r.route_type, r.origin_name, r.origin_province, r.dest_name, r.dest_province, r.stops, r.service_provinces,
  r.distance_km, r.cargo_types, r.vehicle_classes, r.cutoff_minutes, r.max_trips_per_day, r.max_tons, r.max_cbm, r.max_stops, r.price_type, r.price_amount, r.offer_minutes, r.sla, r.rules, r.contact_name, r.contact_phone, r.status, r.status_note, r.created_at, r.updated_at`;
const R_FROM = 'logistics.transport_route r LEFT JOIN identity.organization ow ON ow.org_id = r.owner_org_id';
const routeOut = (r) => ({ ...r, distance_km: n(r.distance_km), max_tons: n(r.max_tons), max_cbm: n(r.max_cbm), price_amount: n(r.price_amount) });
const withSchedules = async (c, routes) => { const s = await RP.schedulesOf(c, routes.map((r) => r.route_id)); return routes.map((r) => ({ ...routeOut(r), schedules: s.filter((x) => x.route_id === r.route_id) })); };
const LIKE = (p) => `(${p} = '' OR concat_ws(' ', r.route_no, r.name, r.origin_name, r.origin_province, r.dest_name, r.dest_province, ow.org_name) ILIKE '%' || replace(replace(${p}, '%', ''), '_', '\\_') || '%')`;

const O_COLS = `o.round_id, o.route_id, o.schedule_id, to_char(o.service_date, 'YYYY-MM-DD') AS service_day, o.pickup_at, o.depart_at, o.arrive_at, o.cutoff_at, o.trucks, o.forecast_tons, o.note, o.status, (o.cutoff_at <= now()) AS past_cutoff`;
/** ช่วงวันที่จาก query: from (ค่าเริ่มต้นวันนี้) + days 1–31 */
function range(q, def) {
  const from = str(q.from) || FB.ymd(new Date()); const days = Number(q.days || def);
  if (!isDate(from) || from > FB.ymd(new Date(Date.now() + 60 * 864e5))) fail(400, 'invalid_from');
  if (!Number.isInteger(days) || days < 1 || days > 31) fail(400, 'invalid_days');
  const to = new Date(new Date(`${from}T00:00:00Z`).getTime() + (days - 1) * 864e5).toISOString().slice(0, 10);
  return { from, to, days };
}
/** ยกเลิกคำขอ/การจองที่ยังไม่ถึงเวลาวิ่ง (รอบ/รถ/เส้นทางถูกปิด) · คืนจำนวน */
async function dropFuture(c, where, params, reason) {
  return (await c.query(
    `UPDATE logistics.route_reservation v SET status = 'cancelled', reason = $1, updated_at = now() FROM logistics.route_round o
      WHERE o.round_id = v.round_id AND v.status IN ('requested', 'reserved', 'confirmed') AND v.plan_start_at > now() AND ${where}`, [reason, ...params],
  )).rowCount;
}

// ================================================================ ผู้ขนส่ง
const carrier = express.Router();
carrier.use(requireAuth, requireOrganization);

carrier.get('/', wrap((req) => carrierDb(req, async (c, me) => {
  const rows = (await c.query(
    `SELECT ${R_COLS}, (SELECT count(*)::int FROM logistics.route_truck t WHERE t.route_id = r.route_id AND t.org_id = $1 AND t.status IN ('pending', 'active', 'suspended')) AS mine,
            (SELECT count(*)::int FROM logistics.route_truck t WHERE t.route_id = r.route_id AND t.status = 'active' AND t.role = 'primary') AS primaries,
            (SELECT count(*)::int FROM logistics.route_truck t WHERE t.route_id = r.route_id AND t.status = 'active' AND t.role <> 'primary') AS others
       FROM ${R_FROM} WHERE r.status = 'active' AND (r.owner_org_id IS NULL OR ow.kyb_status = 'Verified') AND procurement.is_demo_org(r.owner_org_id) = procurement.is_demo_org($1)
        AND ($2 = '' OR $2 IN (r.origin_province, r.dest_province) OR $2 = ANY (r.service_provinces) OR EXISTS (SELECT 1 FROM jsonb_array_elements(r.stops) x WHERE x->>'province' = $2)) AND ${LIKE('$3')}
      ORDER BY r.origin_province, r.name LIMIT 200`, [me, str(req.query.province), str(req.query.q).slice(0, 80)],
  )).rows;
  return { routes: await withSchedules(c, rows) };
})));

carrier.get('/mine', wrap((req) => carrierDb(req, async (c, me) => {
  const vehicles = (await c.query(`SELECT carrier_vehicle_id, license_plate, plate_province, wheel_class, capacity_ton, status, review_status FROM logistics.carrier_vehicle WHERE org_id = $1 ORDER BY status, license_plate`, [me])).rows
    .map((v) => ({ ...v, capacity_ton: n(v.capacity_ton) }));
  const trucks = (await c.query(
    `SELECT t.route_truck_id, t.route_id, t.carrier_vehicle_id, v.license_plate, t.requested_role, t.role, t.rank, t.days, t.offer_price, to_char(t.effective_from, 'YYYY-MM-DD') AS effective_from, to_char(t.effective_until, 'YYYY-MM-DD') AS effective_until,
            t.status, t.decision_note, t.created_at FROM logistics.route_truck t JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = t.carrier_vehicle_id
      WHERE t.org_id = $1 AND (t.status IN ('pending', 'active', 'suspended') OR (t.status IN ('rejected', 'removed') AND t.updated_at > now() - interval '30 days'
            AND NOT EXISTS (SELECT 1 FROM logistics.route_truck y WHERE y.route_id = t.route_id AND y.carrier_vehicle_id = t.carrier_vehicle_id AND y.created_at > t.created_at))) ORDER BY t.created_at`, [me],
  )).rows.map((t) => ({ ...t, offer_price: n(t.offer_price) }));
  const routes = (await c.query(`SELECT ${R_COLS} FROM ${R_FROM} WHERE r.route_id = ANY($1::uuid[]) ORDER BY r.name`, [[...new Set(trucks.map((t) => t.route_id))]])).rows;
  return { vehicles, trucks, routes: await withSchedules(c, routes) };
})));

carrier.get('/schedule', wrap((req) => carrierDb(req, async (c, me) => {
  const { from, to, days } = range(req.query, 14);
  await release(c);
  await c.query('SELECT logistics.ensure_route_rounds($1, $2, t.route_id) FROM (SELECT DISTINCT route_id FROM logistics.route_truck WHERE org_id = $3 AND status = \'active\') t', [from, to, me]);
  const rounds = (await c.query(
    `SELECT ${O_COLS}, r.route_no, r.name AS route_name, r.origin_name, r.origin_province, r.dest_name, r.dest_province, COALESCE(ow.org_name, 'AgroLink') AS owner_name,
            (SELECT count(*)::int FROM logistics.route_reservation v WHERE v.round_id = o.round_id AND v.status IN ('reserved', 'confirmed', 'used')) AS booked
       FROM logistics.route_round o JOIN ${R_FROM.replace('logistics.transport_route r', 'logistics.transport_route r ON r.route_id = o.route_id')}
      WHERE o.service_date BETWEEN $2::date AND $3::date
        AND ((o.status = 'open' AND r.status = 'active' AND EXISTS (SELECT 1 FROM logistics.route_truck t WHERE t.route_id = o.route_id AND t.org_id = $1 AND t.status = 'active'))
          OR EXISTS (SELECT 1 FROM logistics.route_reservation v WHERE v.round_id = o.round_id AND v.org_id = $1 AND v.status IN ${LIVE}))
      ORDER BY o.pickup_at, r.name LIMIT 1000`, [me, from, to],
  )).rows.map((o) => ({ ...o, forecast_tons: n(o.forecast_tons) }));
  const reservations = (await c.query(
    `SELECT v.reservation_id, v.round_id, v.route_truck_id, v.carrier_vehicle_id, cv.license_plate, t.role, v.driver_id, d.full_name AS driver_name, v.status, v.price_type, v.price_amount, v.plan_start_at, v.plan_end_at,
            v.respond_by, v.release_at, v.reason, w.ref_no AS work_no
       FROM logistics.route_reservation v JOIN logistics.route_truck t ON t.route_truck_id = v.route_truck_id JOIN logistics.carrier_vehicle cv ON cv.carrier_vehicle_id = v.carrier_vehicle_id
       LEFT JOIN logistics.carrier_driver d ON d.driver_id = v.driver_id LEFT JOIN logistics.v_transport_work w ON w.source_kind = v.work_kind AND w.source_id = v.work_id
      WHERE v.org_id = $1 AND v.round_id = ANY($2::uuid[]) ORDER BY v.plan_start_at, ${RP.ORDER}, v.created_at`, [me, rounds.map((o) => o.round_id)],
  )).rows.map((v) => ({ ...v, price_amount: n(v.price_amount) }));
  const drivers = (await c.query(`SELECT driver_id, full_name FROM logistics.carrier_driver WHERE org_id = $1 AND status = 'active' ORDER BY full_name`, [me])).rows;
  return { from, to, days, rounds, reservations, drivers };
})));

carrier.post('/:id/apply', wrap((req) => carrierDb(req, (c, me) => txn(c, async () => {
  needUuid(req.params.id, 'route_not_found');
  const b = req.body || {};
  const vids = ids(b.vehicle_ids, 'vehicle_required', 50);
  const role = str(b.role) || 'secondary';
  if (!ROLES.includes(role)) fail(400, 'invalid_role');
  const days = b.days === undefined ? DAYS : list(b.days, DAYS, 'invalid_days').sort();
  if (!days.length) fail(400, 'invalid_days');
  const price = str(b.offer_price) ? Number(b.offer_price) : null;
  if (price !== null && !(price > 0 && price <= 1e7)) fail(400, 'invalid_price');
  const tel = phone(b.contact_phone); const note = str(b.note) || null;
  if (note && note.length > 300) fail(400, 'text_too_long');
  const r = (await c.query('SELECT * FROM logistics.transport_route WHERE route_id = $1 FOR UPDATE', [req.params.id])).rows[0];
  if (!r || !['active', 'paused'].includes(r.status)) fail(404, 'route_not_found');
  if (r.status !== 'active') fail(409, 'route_paused');
  const actor = LS.actor(req); const own = r.owner_org_id === me; const cfg = await FB.settings(c);
  const schedules = await RP.schedulesOf(c, [r.route_id]);
  const results = [];
  for (const id of vids) {
    // eslint-disable-next-line no-await-in-loop
    const v = (await c.query('SELECT *, logistics.vehicle_key(license_plate, plate_province, carrier_vehicle_id) AS key FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2', [id, me])).rows[0];
    let error = null;
    if (!v || v.status !== 'active') error = 'vehicle_not_found';
    else if (v.review_status === 'suspended') error = 'vehicle_suspended';
    else if (cfg.require_verified && v.review_status !== 'verified') error = 'vehicle_not_verified';
    else if (r.vehicle_classes.length && !r.vehicle_classes.includes(v.wheel_class)) error = v.wheel_class ? 'vehicle_class_not_allowed' : 'vehicle_class_required';
    // eslint-disable-next-line no-await-in-loop
    else if ((await c.query(`SELECT 1 FROM logistics.route_truck WHERE route_id = $1 AND resource_key = $2 AND status IN ('pending', 'active', 'suspended')`, [r.route_id, v.key])).rowCount) error = 'already_in_route';
    // eslint-disable-next-line no-await-in-loop
    else if (role !== 'backup' && (await lockKey(c, v.key), await RP.truckClashes(c, { routeId: r.route_id, key: v.key, days, schedules })).length) error = 'schedule_conflict';
    if (error) { results.push({ vehicle_id: id, license_plate: v ? v.license_plate : null, ok: false, error }); continue; }
    // eslint-disable-next-line no-await-in-loop
    const rank = own ? await nextRank(c, r.route_id, role) : 1;
    // eslint-disable-next-line no-await-in-loop
    const t = (await c.query(
      `INSERT INTO logistics.route_truck (route_id, org_id, carrier_vehicle_id, resource_key, requested_role, role, rank, days, offer_price, contact_phone, note, status, decided_by, decided_at)
       VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9, $10, $11, $12, CASE WHEN $12::text IS NULL THEN NULL ELSE now() END) RETURNING route_truck_id, status`,
      [r.route_id, me, id, v.key, role, rank, days, price, tel, note, own ? 'active' : 'pending', own ? actor : null],
    )).rows[0];
    // eslint-disable-next-line no-await-in-loop
    await log(c, r.route_id, { truck: t.route_truck_id }, own ? 'truck_added' : 'truck_applied', { role, plate: v.license_plate }, actor);
    results.push({ vehicle_id: id, license_plate: v.license_plate, ok: true, route_truck_id: t.route_truck_id, status: t.status });
  }
  await logAccess(c, 'write', 'logistics.route_truck', r.route_id);
  return { applied: results.filter((x) => x.ok).length, results };
})), 201));
/** กันอนุมัติรถคันเดียวกันพร้อมกันในสองเส้นทาง */
const lockKey = (c, key) => c.query(`SELECT pg_advisory_xact_lock(hashtext('route_truck:' || $1::text))`, [key]);
const nextRank = async (c, routeId, role) => Math.min(99, (await c.query(`SELECT COALESCE(max(rank), 0)::int + 1 AS k FROM logistics.route_truck WHERE route_id = $1 AND role = $2 AND status IN ('active', 'suspended')`, [routeId, role])).rows[0].k);

carrier.post('/trucks/:tid/leave', wrap((req) => carrierDb(req, (c, me) => txn(c, async () => {
  needUuid(req.params.tid, 'truck_not_found');
  const t = (await c.query('SELECT * FROM logistics.route_truck WHERE route_truck_id = $1 AND org_id = $2 FOR UPDATE', [req.params.tid, me])).rows[0] || fail(404, 'truck_not_found');
  if (!['pending', 'active'].includes(t.status)) fail(409, 'truck_not_active', { status: t.status });
  await c.query(`UPDATE logistics.route_truck SET status = 'left', updated_at = now() WHERE route_truck_id = $1`, [t.route_truck_id]);
  const dropped = await dropFuture(c, 'v.route_truck_id = $2', [t.route_truck_id], 'ผู้ขนส่งออกจากเส้นทาง');
  await log(c, t.route_id, { truck: t.route_truck_id }, 'truck_left', { dropped }, LS.actor(req));
  return { ok: true, cancelled_reservations: dropped };
}))));

carrier.post('/reservations/respond', wrap((req) => carrierDb(req, async (c, me) => {
  const b = req.body || {};
  const list1 = ids(b.ids, 'reservation_required', 100);
  if (typeof b.accept !== 'boolean') fail(400, 'accept_required');
  const note = str(b.note).slice(0, 300) || null;
  const did = str(b.driver_id);
  if (did && !UUID_RE.test(did)) fail(404, 'driver_not_found');
  await release(c);
  const results = [];
  for (const id of list1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const x = await txn(c, async () => {
        const v = (await c.query('SELECT * FROM logistics.route_reservation WHERE reservation_id = $1 AND org_id = $2 FOR UPDATE', [id, me])).rows[0] || fail(404, 'reservation_not_found');
        if (v.status !== 'requested') fail(409, 'reservation_not_open', { status: v.status });
        const o = (await c.query('SELECT o.round_id, o.route_id, o.status, r.status AS route_status FROM logistics.route_round o JOIN logistics.transport_route r ON r.route_id = o.route_id WHERE o.round_id = $1', [v.round_id])).rows[0];
        if (b.accept) {
          if (o.status !== 'open' || o.route_status !== 'active') fail(409, 'round_closed');
          const vehicle = (await c.query('SELECT * FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [v.carrier_vehicle_id])).rows[0];
          if (vehicle.status !== 'active') fail(409, 'vehicle_inactive');
          const driver = did ? (await c.query(`SELECT * FROM logistics.carrier_driver WHERE driver_id = $1 AND org_id = $2 AND status = 'active'`, [did, me])).rows[0] || fail(404, 'driver_not_found') : null;
          await FB.assertAssignable(c, { me, vehicle, driver, plan: { start: v.plan_start_at, end: v.plan_end_at }, kind: 'route_reservation', id });
        }
        await c.query(`UPDATE logistics.route_reservation SET status = $2, driver_id = $3, reason = $4, responded_at = now(), updated_at = now() WHERE reservation_id = $1`, [id, b.accept ? 'reserved' : 'declined', b.accept && did ? did : null, note]);
        await log(c, o.route_id, { truck: v.route_truck_id, round: v.round_id }, b.accept ? 'reservation_accepted' : 'reservation_declined', { note }, LS.actor(req));
        return { reservation_id: id, ok: true, status: b.accept ? 'reserved' : 'declined' };
      });
      results.push(x);
    } catch (e) {
      if (FB.isConflict(e)) results.push({ reservation_id: id, ok: false, ...FB.conflictBody(e) });
      else if (e && e.body && Number.isInteger(e.status)) results.push({ reservation_id: id, ok: false, ...e.body });
      else throw e;
    }
  }
  return { done: results.filter((r) => r.ok).length, results };
})));
carrier.post('/reservations/:id/cancel', wrap((req) => carrierDb(req, (c, me) => txn(c, async () => {
  needUuid(req.params.id, 'reservation_not_found');
  const note = str(req.body && req.body.note).slice(0, 300);
  if (!note) fail(400, 'reason_required');
  const v = (await c.query('SELECT v.*, o.route_id FROM logistics.route_reservation v JOIN logistics.route_round o ON o.round_id = v.round_id WHERE v.reservation_id = $1 AND v.org_id = $2 FOR UPDATE OF v', [req.params.id, me])).rows[0] || fail(404, 'reservation_not_found');
  if (!['reserved', 'confirmed'].includes(v.status)) fail(409, 'reservation_not_active', { status: v.status });
  await c.query(`UPDATE logistics.route_reservation SET status = 'cancelled', reason = $2, updated_at = now() WHERE reservation_id = $1`, [v.reservation_id, note]);
  await log(c, v.route_id, { truck: v.route_truck_id, round: v.round_id }, 'reservation_cancelled_by_carrier', { note, was: v.status }, LS.actor(req));
  return { ok: true };
}))));

// ================================================================ ผู้ดูแลเส้นทาง + ทีมงาน
function readRoute(b) {
  const text = (v, max) => { const s = str(v) || null; if (s && s.length > max) fail(400, 'text_too_long'); return s; };
  const name = str(b.name);
  if (name.length < 3 || name.length > 120) fail(400, 'invalid_name');
  if (!TYPES.includes(b.route_type)) fail(400, 'invalid_route_type', { valid: TYPES });
  const place = (v, error) => { const s = str(v); if (s.length < 2 || s.length > 200) fail(400, error); return s; };
  const prov = (v) => { if (!PROVINCES.includes(str(v))) fail(400, 'invalid_province'); return str(v); };
  const num = (v, max, error, int = false) => { if (!str(v)) return null; const x = Number(v); if (!(x > 0 && x <= max) || (int && !Number.isInteger(x))) fail(400, error); return x; };
  if (b.stops !== undefined && (!Array.isArray(b.stops) || b.stops.length > 30)) fail(400, 'invalid_stops');
  const stops = (b.stops || []).map((s) => ({ name: place(s && s.name, 'invalid_stops'), province: prov(s && s.province) }));
  if (b.route_type === 'corridor' && !stops.length) fail(400, 'stops_required');
  const area = list(b.service_provinces, PROVINCES, 'invalid_province');
  if (b.route_type === 'regional' && !area.length) fail(400, 'service_area_required');
  const maxStops = num(b.max_stops, 30, 'invalid_capacity', true);
  if (maxStops !== null && stops.length > maxStops) fail(400, 'too_many_stops', { max: maxStops });
  const cutoff = b.cutoff_minutes === undefined || b.cutoff_minutes === '' ? 720 : Number(b.cutoff_minutes);
  if (!Number.isInteger(cutoff) || cutoff < 0 || cutoff > 10080) fail(400, 'invalid_cutoff');
  const priceType = str(b.price_type) || 'system';
  if (!['system', 'per_trip', 'per_ton'].includes(priceType)) fail(400, 'invalid_price');
  const price = priceType === 'system' ? null : num(b.price_amount, 1e7, 'invalid_price');
  if (priceType !== 'system' && price === null) fail(400, 'invalid_price');
  return {
    name, route_type: b.route_type, origin_name: place(b.origin_name, 'invalid_place'), origin_province: prov(b.origin_province), dest_name: place(b.dest_name, 'invalid_place'), dest_province: prov(b.dest_province),
    stops: JSON.stringify(stops), service_provinces: area, distance_km: num(b.distance_km, 5000, 'invalid_distance'), cargo_types: list(b.cargo_types, CARGO, 'invalid_cargo_type'),
    vehicle_classes: list(b.vehicle_classes, CLASSES, 'invalid_vehicle_class'), cutoff_minutes: cutoff, max_trips_per_day: num(b.max_trips_per_day, 500, 'invalid_capacity', true), max_tons: num(b.max_tons, 99999, 'invalid_capacity'),
    max_cbm: num(b.max_cbm, 99999, 'invalid_capacity'), max_stops: maxStops, price_type: priceType, price_amount: price, offer_minutes: num(b.offer_minutes, 1440, 'invalid_offer_minutes', true), sla: text(b.sla, 1000), rules: text(b.rules, 2000), contact_name: text(b.contact_name, 120), contact_phone: phone(b.contact_phone),
  };
}
function readTimes(b) {
  const t = {};
  for (const k of ['pickup_time', 'depart_time', 'arrive_time']) { t[k] = str(b[k]); if (!TIME_RE.test(t[k])) fail(400, 'invalid_times'); }
  t.arrive_day = Number(b.arrive_day || 0); t.trucks = Number(b.trucks || 1);
  if (!Number.isInteger(t.arrive_day) || t.arrive_day < 0 || t.arrive_day > 3 || t.depart_time < t.pickup_time || (t.arrive_day === 0 && t.arrive_time <= t.depart_time)) fail(400, 'invalid_times');
  if (!Number.isInteger(t.trucks) || t.trucks < 1 || t.trucks > 100) fail(400, 'invalid_trucks');
  return t;
}

function manage(isAdmin) {
  const r = express.Router();
  if (!isAdmin) r.use(requireAuth, requireOrganization);
  const actorOf = (req) => (isAdmin ? (req.subject.adminId ? `admin:${req.subject.adminId}` : 'platform') : LS.actor(req));
  const db = ownerDb(isAdmin);
  const routeOf = async (c, me, id, lock = '') => {
    needUuid(id, 'route_not_found');
    return (await c.query(`SELECT * FROM logistics.transport_route WHERE route_id = $1 AND ($2::uuid IS NULL OR owner_org_id = $2) ${lock}`, [id, me])).rows[0] || fail(404, 'route_not_found');
  };
  /** ล็อกเส้นทางก่อนรายการย่อยเสมอ (ลำดับล็อกเดียวกันทุกเส้นทางโค้ด) */
  const via = async (c, me, table, pk, id, error) => {
    needUuid(id, error);
    const x = (await c.query(`SELECT route_id FROM logistics.${table} WHERE ${pk} = $1`, [id])).rows[0] || fail(404, error);
    const route = (await c.query('SELECT * FROM logistics.transport_route WHERE route_id = $1 AND ($2::uuid IS NULL OR owner_org_id = $2) FOR UPDATE', [x.route_id, me])).rows[0] || fail(404, error);
    return { route, row: (await c.query(`SELECT * FROM logistics.${table} WHERE ${pk} = $1 FOR UPDATE`, [id])).rows[0] };
  };

  r.get('/routes', wrap((req) => db(req, async (c, me) => {
    await release(c);
    const today = FB.ymd(new Date()); const to = FB.ymd(new Date(Date.now() + 6 * 864e5));
    if (me) await c.query('SELECT logistics.ensure_route_rounds($1, $2, route_id) FROM logistics.transport_route WHERE owner_org_id = $3 AND status = \'active\'', [today, to, me]);
    else await c.query('SELECT logistics.ensure_route_rounds($1, $2)', [today, to]);
    const rows = (await c.query(
      `SELECT ${R_COLS}, (SELECT count(*)::int FROM logistics.route_truck t WHERE t.route_id = r.route_id AND t.status = 'active' AND t.role = 'primary') AS primaries,
              (SELECT count(*)::int FROM logistics.route_truck t WHERE t.route_id = r.route_id AND t.status = 'active' AND t.role = 'secondary') AS secondaries,
              (SELECT count(*)::int FROM logistics.route_truck t WHERE t.route_id = r.route_id AND t.status = 'active' AND t.role = 'backup') AS backups,
              (SELECT count(*)::int FROM logistics.route_truck t WHERE t.route_id = r.route_id AND t.status = 'pending') AS pending,
              w.rounds, w.need, w.booked
         FROM ${R_FROM} LEFT JOIN LATERAL (
              SELECT count(*)::int AS rounds, COALESCE(sum(o.trucks), 0)::int AS need, COALESCE(sum(LEAST(o.trucks, (SELECT count(*) FROM logistics.route_reservation v WHERE v.round_id = o.round_id AND v.status IN ('reserved', 'confirmed', 'used')))), 0)::int AS booked
                FROM logistics.route_round o WHERE o.route_id = r.route_id AND o.status = 'open' AND o.pickup_at > now() AND o.service_date <= $4::date) w ON true
        WHERE ($1::uuid IS NULL OR r.owner_org_id = $1) AND ($2 = '' OR r.status = $2) AND ${LIKE('$3')}
        ORDER BY (r.status = 'pending') DESC, (r.status = 'closed'), r.name LIMIT 300`, [me, str(req.query.status), str(req.query.q).slice(0, 80), to],
    )).rows;
    return { routes: await withSchedules(c, rows), can_create: isAdmin || !req.actingStaff };
  })));

  r.post('/routes', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const b = req.body || {}; const v = readRoute(b);
    const owner = isAdmin ? (str(b.owner_org_id) ? await ownerOrg(c, str(b.owner_org_id)) : null) : me;
    if (!isAdmin) {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('transport_route:' || $1::text))`, [me]);
      if ((await c.query(`SELECT count(*)::int AS k FROM logistics.transport_route WHERE owner_org_id = $1 AND status = 'pending'`, [me])).rows[0].k >= 10) fail(409, 'too_many_pending_routes', { max: 10 });
    }
    const keys = Object.keys(v);
    const row = (await c.query(
      `INSERT INTO logistics.transport_route (route_no, owner_org_id, status, reviewed_by, reviewed_at, ${keys.join(', ')})
       VALUES ('R-' || lpad(nextval('logistics.transport_route_seq')::text, 4, '0'), $1, $2, $3, CASE WHEN $3::text IS NULL THEN NULL ELSE now() END, ${keys.map((_, i) => `$${i + 4}`).join(', ')}) RETURNING route_id, route_no, status`,
      [owner, isAdmin ? 'active' : 'pending', isAdmin ? actorOf(req) : null, ...keys.map((k) => v[k])],
    )).rows[0];
    await log(c, row.route_id, {}, 'created', { name: v.name }, actorOf(req));
    await logAccess(c, 'write', 'logistics.transport_route', row.route_id);
    return row;
  })), 201));

  r.put('/routes/:id', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const q = await routeOf(c, me, req.params.id, 'FOR UPDATE');
    if (q.status === 'closed') fail(409, 'route_closed');
    const v = readRoute(req.body || {});
    if (isAdmin && req.body.owner_org_id !== undefined) { const o = str(req.body.owner_org_id) || null; v.owner_org_id = o === null || o === q.owner_org_id ? o : await ownerOrg(c, o); }
    if (v.route_type === 'on_demand' && (await RP.schedulesOf(c, [q.route_id])).length) fail(409, 'on_demand_has_schedule');
    const status = q.status === 'rejected' && !isAdmin ? 'pending' : q.status;
    const changed = changedFields({ ...q, stops: JSON.stringify(q.stops.map((s) => ({ name: s.name, province: s.province }))) }, v);
    const keys = Object.keys(v);
    await c.query(`UPDATE logistics.transport_route SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, status = $2, updated_at = now() WHERE route_id = $1`, [q.route_id, status, ...keys.map((k) => v[k])]);
    // เวลาตัดรอบใหม่มีผลกับรอบที่ยังไม่ถึงเวลาตัด
    if (changed.includes('cutoff_minutes')) {
      await c.query(`UPDATE logistics.route_round SET cutoff_at = pickup_at - make_interval(mins => $2), updated_at = now() WHERE route_id = $1 AND status = 'open' AND cutoff_at > now()`, [q.route_id, v.cutoff_minutes]);
      await c.query(`UPDATE logistics.route_reservation x SET release_at = o.cutoff_at, respond_by = LEAST(x.respond_by, o.cutoff_at), updated_at = now() FROM logistics.route_round o WHERE o.round_id = x.round_id AND o.route_id = $1 AND x.status IN ('requested', 'reserved')`, [q.route_id]);
    }
    await log(c, q.route_id, {}, status !== q.status ? 'resubmitted' : 'edited', { fields: changed }, actorOf(req));
    await logAccess(c, 'write', 'logistics.transport_route', q.route_id);
    return { ok: true, status, changed };
  }))));

  const STEPS = {
    pause: { to: 'paused', from: ['active'], drop: true }, resume: { to: 'active', from: ['paused'] }, close: { to: 'closed', from: ['pending', 'active', 'paused', 'rejected'], drop: true },
    ...(isAdmin ? { approve: { to: 'active', from: ['pending', 'rejected'], review: true }, reject: { to: 'rejected', from: ['pending'], review: true, note: true }, reopen: { to: 'active', from: ['closed'], review: true } } : {}),
  };
  r.post('/routes/:id/schedules', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const q = await routeOf(c, me, req.params.id, 'FOR UPDATE');
    if (q.status === 'closed') fail(409, 'route_closed');
    if (q.route_type === 'on_demand') fail(409, 'on_demand_no_schedule');
    const b = req.body || {}; const t = readTimes(b);
    const days = list(b.days, DAYS, 'invalid_days').sort(); if (!days.length) fail(400, 'invalid_days');
    const p = period(b); const today = FB.ymd(new Date()); const from = p.from || today;
    if (from < today || (p.until && p.until < from)) fail(400, 'invalid_period');
    const all = await RP.schedulesOf(c, [q.route_id]);
    if (all.length >= 50) fail(409, 'too_many_schedules', { max: 50 });
    const s = { days, ...t, effective_from: from, effective_until: p.until };
    if (q.max_trips_per_day) {
      for (const d of days) { const k = all.filter((x) => x.days.includes(d)).reduce((a, x) => a + x.trucks, 0) + t.trucks; if (k > q.max_trips_per_day) fail(409, 'route_daily_limit', { max: q.max_trips_per_day, day: d }); }
    }
    // รถหลัก/รถประจำเพิ่มที่ประจำเส้นทางอื่นในเวลาเดียวกัน
    const trucks = (await c.query(
      `SELECT t.resource_key, t.days, to_char(t.effective_from, 'YYYY-MM-DD') AS f, to_char(t.effective_until, 'YYYY-MM-DD') AS u, v.license_plate FROM logistics.route_truck t JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = t.carrier_vehicle_id
        WHERE t.route_id = $1 AND t.status = 'active' AND t.role IN ('primary', 'secondary') ORDER BY t.resource_key`, [q.route_id],
    )).rows;
    const bad = [];
    for (const x of trucks) {
      // eslint-disable-next-line no-await-in-loop
      await lockKey(c, x.resource_key);
      // eslint-disable-next-line no-await-in-loop
      if ((await RP.truckClashes(c, { routeId: q.route_id, key: x.resource_key, days: x.days, from: x.f, until: x.u, schedules: [s] })).length) bad.push(x.license_plate);
    }
    if (bad.length) fail(409, 'trucks_schedule_conflict', { plates: bad });
    const row = (await c.query(
      `INSERT INTO logistics.route_schedule (route_id, days, pickup_time, depart_time, arrive_time, arrive_day, trucks, effective_from, effective_until) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING schedule_id`,
      [q.route_id, days, t.pickup_time, t.depart_time, t.arrive_time, t.arrive_day, t.trucks, from, p.until],
    )).rows[0];
    await log(c, q.route_id, {}, 'schedule_added', { days, pickup: t.pickup_time, trucks: t.trucks }, actorOf(req));
    return row;
  })), 201));
  r.post('/schedules/:sid/end', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const { route, row: s } = await via(c, me, 'route_schedule', 'schedule_id', req.params.sid, 'schedule_not_found');
    if (s.ended_at) fail(409, 'schedule_ended');
    await c.query('UPDATE logistics.route_schedule SET ended_at = now() WHERE schedule_id = $1', [s.schedule_id]);
    const dropped = await dropFuture(c, 'o.schedule_id = $2', [s.schedule_id], 'ผู้ดูแลยกเลิกตารางนี้');
    await c.query('DELETE FROM logistics.route_round o WHERE o.schedule_id = $1 AND o.pickup_at > now() AND NOT EXISTS (SELECT 1 FROM logistics.route_reservation v WHERE v.round_id = o.round_id) AND NOT EXISTS (SELECT 1 FROM logistics.transport_route_log l WHERE l.round_id = o.round_id)', [s.schedule_id]);
    await c.query(`UPDATE logistics.route_round o SET status = 'cancelled', updated_at = now() WHERE o.schedule_id = $1 AND o.pickup_at > now() AND NOT EXISTS (SELECT 1 FROM logistics.route_reservation v WHERE v.round_id = o.round_id AND v.status = 'used')`, [s.schedule_id]);
    await log(c, route.route_id, {}, 'schedule_ended', { days: s.days, pickup: String(s.pickup_time).slice(0, 5), dropped }, actorOf(req));
    return { ok: true, cancelled_reservations: dropped };
  }))));

  // ---------------------------------------------------------------- รอบรถ
  r.get('/routes/:id/rounds', wrap((req) => db(req, async (c, me) => {
    const q = await routeOf(c, me, req.params.id);
    const { from, to, days } = range(req.query, 7);
    await release(c);
    await c.query('SELECT logistics.ensure_route_rounds($1, $2, $3)', [from, to, q.route_id]);
    const rounds = (await c.query(`SELECT ${O_COLS} FROM logistics.route_round o WHERE o.route_id = $1 AND o.service_date BETWEEN $2::date AND $3::date ORDER BY o.pickup_at LIMIT 1000`, [q.route_id, from, to])).rows;
    const res = (await c.query(
      `SELECT v.reservation_id, v.round_id, v.status, v.respond_by, v.release_at, v.reason, t.role, t.rank, cv.license_plate, og.org_name AS carrier_name, d.full_name AS driver_name, d.phone AS driver_phone, w.ref_no AS work_no, v.work_tons
         FROM logistics.route_reservation v JOIN logistics.route_truck t ON t.route_truck_id = v.route_truck_id JOIN logistics.carrier_vehicle cv ON cv.carrier_vehicle_id = v.carrier_vehicle_id JOIN identity.organization og ON og.org_id = v.org_id
         LEFT JOIN logistics.carrier_driver d ON d.driver_id = v.driver_id LEFT JOIN logistics.v_transport_work w ON w.source_kind = v.work_kind AND w.source_id = v.work_id
        WHERE v.round_id = ANY($1::uuid[]) ORDER BY ${RP.ORDER}, v.created_at`, [rounds.map((o) => o.round_id)],
    )).rows.map((v) => ({ ...v, work_tons: n(v.work_tons) }));
    return { from, to, days, status: q.status, rounds: rounds.map((o) => ({ ...o, forecast_tons: n(o.forecast_tons), reservations: res.filter((v) => v.round_id === o.round_id) })) };
  })));
  r.post('/routes/:id/rounds', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const q = await routeOf(c, me, req.params.id, 'FOR UPDATE');
    if (q.status !== 'active') fail(409, 'route_not_active', { status: q.status });
    const b = req.body || {}; const t = readTimes(b); const date = str(b.service_date);
    if (!isDate(date) || date > FB.ymd(new Date(Date.now() + 60 * 864e5))) fail(400, 'invalid_date');
    const at = (time, add = 0) => new Date(FB.bkk(date, time).getTime() + add * 864e5);
    const pickup = at(t.pickup_time);
    if (pickup.getTime() <= Date.now()) fail(400, 'invalid_date');
    if (q.max_trips_per_day) {
      await c.query('SELECT logistics.ensure_route_rounds($1, $1, $2)', [date, q.route_id]);
      const k = (await c.query(`SELECT COALESCE(sum(trucks), 0)::int AS k FROM logistics.route_round WHERE route_id = $1 AND service_date = $2 AND status = 'open'`, [q.route_id, date])).rows[0].k;
      if (k + t.trucks > q.max_trips_per_day) fail(409, 'route_daily_limit', { max: q.max_trips_per_day });
    }
    // รอบเร่งด่วนกว่าเวลาตัดรอบ: ตัดรอบที่เวลารับสินค้า
    const cut = new Date(pickup.getTime() - q.cutoff_minutes * 60e3);
    const row = (await c.query(
      `INSERT INTO logistics.route_round (route_id, service_date, pickup_at, depart_at, arrive_at, cutoff_at, trucks, forecast_tons, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING round_id`,
      [q.route_id, date, pickup.toISOString(), at(t.depart_time).toISOString(), at(t.arrive_time, t.arrive_day).toISOString(), (cut.getTime() > Date.now() ? cut : pickup).toISOString(), t.trucks, ...readRound(b, q)],
    )).rows[0];
    await log(c, q.route_id, { round: row.round_id }, 'round_added', { date, pickup: t.pickup_time, trucks: t.trucks }, actorOf(req));
    return row;
  })), 201));
  function readRound(b, q) {
    const f = str(b.forecast_tons) ? Number(b.forecast_tons) : null;
    if (f !== null && !(f >= 0 && f <= 99999)) fail(400, 'invalid_forecast');
    if (f !== null && q.max_tons !== null && f > Number(q.max_tons)) fail(409, 'route_over_capacity', { max_tons: Number(q.max_tons), tons: f });
    return [f, str(b.note).slice(0, 300) || null];
  }
  r.put('/rounds/:rid', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const { route, row: o } = await via(c, me, 'route_round', 'round_id', req.params.rid, 'round_not_found');
    if (o.status !== 'open' || new Date(o.pickup_at).getTime() <= Date.now()) fail(409, 'round_closed');
    const trucks = Number(req.body && req.body.trucks);
    if (!Number.isInteger(trucks) || trucks < 1 || trucks > 100) fail(400, 'invalid_trucks');
    const live = (await c.query(`SELECT count(*)::int AS k FROM logistics.route_reservation WHERE round_id = $1 AND status IN ${LIVE}`, [o.round_id])).rows[0].k;
    if (trucks < live) fail(409, 'trucks_below_reserved', { reserved: live });
    if (route.max_trips_per_day) {
      const k = (await c.query(`SELECT COALESCE(sum(trucks), 0)::int AS k FROM logistics.route_round WHERE route_id = $1 AND service_date = $2 AND status = 'open' AND round_id <> $3`, [route.route_id, o.service_date, o.round_id])).rows[0].k;
      if (k + trucks > route.max_trips_per_day) fail(409, 'route_daily_limit', { max: route.max_trips_per_day });
    }
    const [f, note] = readRound(req.body, route);
    await c.query('UPDATE logistics.route_round SET trucks = $2, forecast_tons = $3, note = $4, updated_at = now() WHERE round_id = $1', [o.round_id, trucks, f, note]);
    await log(c, route.route_id, { round: o.round_id }, 'round_edited', { trucks, forecast_tons: f }, actorOf(req));
    return { ok: true };
  }))));
  r.post('/rounds/:rid/cancel', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const { route, row: o } = await via(c, me, 'route_round', 'round_id', req.params.rid, 'round_not_found');
    const note = str(req.body && req.body.note).slice(0, 300);
    if (!note) fail(400, 'reason_required');
    if (o.status !== 'open' || new Date(o.pickup_at).getTime() <= Date.now()) fail(409, 'round_closed');
    if ((await c.query(`SELECT 1 FROM logistics.route_reservation WHERE round_id = $1 AND status = 'used'`, [o.round_id])).rowCount) fail(409, 'round_has_work');
    await c.query(`UPDATE logistics.route_round SET status = 'cancelled', note = $2, updated_at = now() WHERE round_id = $1`, [o.round_id, note]);
    const dropped = await dropFuture(c, 'v.round_id = $2', [o.round_id], `ยกเลิกรอบ: ${note}`.slice(0, 300));
    await log(c, route.route_id, { round: o.round_id }, 'round_cancelled', { note, dropped }, actorOf(req));
    return { ok: true, cancelled_reservations: dropped };
  }))));

  // ---------------------------------------------------------------- จองกำลังรถ
  const hours = (v) => { const h = v === undefined || v === '' ? 24 : Number(v); if (!Number.isInteger(h) || h < 1 || h > 168) fail(400, 'invalid_respond_hours'); return h; };
  const roundRow = async (c, id, lock = '') => (await c.query(`SELECT ${O_COLS} FROM logistics.route_round o WHERE o.round_id = $1 ${lock}`, [id])).rows[0];
  /** ขอรถเข้ารอบ — ต้องล็อกเส้นทาง/รอบไว้แล้ว */
  async function ask(c, route, o, trucks, end, h, actor) {
    const by = new Date(Math.min(Date.now() + h * 3600e3, new Date(o.cutoff_at).getTime()));
    for (const t of trucks) {
      // eslint-disable-next-line no-await-in-loop
      const v = (await c.query(
        `INSERT INTO logistics.route_reservation (round_id, route_truck_id, org_id, carrier_vehicle_id, resource_key, label, plan_start_at, plan_end_at, price_type, price_amount, respond_by, release_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING reservation_id`,
        [o.round_id, t.route_truck_id, t.org_id, t.carrier_vehicle_id, t.resource_key, `${route.route_no} ${route.name}`, new Date(o.pickup_at).toISOString(), end.toISOString(), route.price_type, route.price_amount, by.toISOString(), new Date(o.cutoff_at).toISOString()],
      )).rows[0];
      // eslint-disable-next-line no-await-in-loop
      await log(c, route.route_id, { truck: t.route_truck_id, round: o.round_id }, 'reservation_requested', { reservation_id: v.reservation_id, role: t.role }, actor);
    }
  }
  const missing = async (c, o) => o.trucks - (await c.query(`SELECT count(*)::int AS k FROM logistics.route_reservation WHERE round_id = $1 AND status IN ${LIVE}`, [o.round_id])).rows[0].k;

  r.get('/rounds/:rid/candidates', wrap((req) => db(req, async (c, me) => {
    needUuid(req.params.rid, 'round_not_found');
    const o = await roundRow(c, req.params.rid) || fail(404, 'round_not_found');
    await routeOf(c, me, o.route_id).catch(() => fail(404, 'round_not_found'));
    const { unload_minutes: u } = await FB.settings(c);
    const x = await RP.candidates(c, o, u);
    return { missing: await missing(c, o), past_cutoff: o.past_cutoff, trucks: x.rows.map(({ org_id: _a, resource_key: _b, driver_id: _c, carrier_vehicle_id: _d, ...t }) => t) };
  })));
  r.post('/rounds/:rid/request', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const want = ids(req.body && req.body.route_truck_ids, 'truck_required', 100); const h = hours(req.body.respond_hours);
    const { route } = await via(c, me, 'route_round', 'round_id', req.params.rid, 'round_not_found');
    await release(c);
    const o = await roundRow(c, req.params.rid);
    if (route.status !== 'active') fail(409, 'route_not_active', { status: route.status });
    if (o.status !== 'open') fail(409, 'round_closed');
    if (o.past_cutoff) fail(409, 'round_past_cutoff');
    const x = await RP.candidates(c, o, (await FB.settings(c)).unload_minutes);
    const pick = want.map((id) => x.rows.find((t) => t.route_truck_id === id) || fail(404, 'truck_not_found'));
    const no = pick.find((t) => t.reason);
    if (no) fail(409, 'truck_not_available', { reason: no.reason, license_plate: no.license_plate });
    const left = await missing(c, o);
    if (pick.length > left) fail(409, 'round_full', { missing: Math.max(0, left) });
    await ask(c, route, o, pick, x.end, h, actorOf(req));
    return { requested: pick.length };
  })), 201));
  /** ขอรถให้ทุกรอบล่วงหน้าตามลำดับสิทธิ์: รถหลัก → รถประจำเพิ่ม → รถสำรอง · ข้ามคันที่ไม่ว่าง/หยุดวันนั้น/เคยไม่รับรอบนี้ */
  r.post('/routes/:id/request-upcoming', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const b = req.body || {}; const { from, to } = range({ days: b.days || 7 }, 7); const h = hours(b.respond_hours);
    const route = await routeOf(c, me, req.params.id, 'FOR UPDATE');
    if (route.status !== 'active') fail(409, 'route_not_active', { status: route.status });
    await release(c);
    await c.query('SELECT logistics.ensure_route_rounds($1, $2, $3)', [from, to, route.route_id]);
    const rounds = (await c.query(`SELECT ${O_COLS} FROM logistics.route_round o WHERE o.route_id = $1 AND o.service_date BETWEEN $2::date AND $3::date AND o.status = 'open' AND o.cutoff_at > now() ORDER BY o.pickup_at FOR UPDATE`, [route.route_id, from, to])).rows;
    const { unload_minutes: u } = await FB.settings(c);
    let requested = 0; const short = [];
    for (const o of rounds) {
      // eslint-disable-next-line no-await-in-loop
      const left = await missing(c, o); if (left <= 0) continue;
      // eslint-disable-next-line no-await-in-loop
      const x = await RP.candidates(c, o, u);
      const pick = x.rows.filter((t) => !t.reason && !['declined', 'expired', 'cancelled'].includes(t.asked)).slice(0, left);
      // eslint-disable-next-line no-await-in-loop
      await ask(c, route, o, pick, x.end, h, actorOf(req));
      requested += pick.length;
      if (pick.length < left) short.push({ round_id: o.round_id, pickup_at: o.pickup_at, missing: left - pick.length });
    }
    return { rounds: rounds.length, requested, short };
  })), 201));
  const reservationOf = async (c, me, id) => {
    needUuid(id, 'reservation_not_found');
    const x = (await c.query('SELECT o.route_id FROM logistics.route_reservation v JOIN logistics.route_round o ON o.round_id = v.round_id WHERE v.reservation_id = $1', [id])).rows[0] || fail(404, 'reservation_not_found');
    await routeOf(c, me, x.route_id, 'FOR UPDATE').catch((e) => { if (e.status === 404) fail(404, 'reservation_not_found'); throw e; });
    await release(c);
    return { route_id: x.route_id, v: (await c.query('SELECT * FROM logistics.route_reservation WHERE reservation_id = $1 FOR UPDATE', [id])).rows[0] };
  };
  r.post('/reservations/:id/confirm', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const { route_id: rid, v } = await reservationOf(c, me, req.params.id);
    if (v.status !== 'reserved') fail(409, 'reservation_not_active', { status: v.status });
    await c.query(`UPDATE logistics.route_reservation SET status = 'confirmed', updated_at = now() WHERE reservation_id = $1`, [v.reservation_id]);
    await log(c, rid, { truck: v.route_truck_id, round: v.round_id }, 'reservation_confirmed', {}, actorOf(req));
    return { ok: true, status: 'confirmed' };
  }))));
  r.post('/reservations/:id/cancel', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const note = str(req.body && req.body.note).slice(0, 300);
    if (!note) fail(400, 'reason_required');
    const { route_id: rid, v } = await reservationOf(c, me, req.params.id);
    if (!['requested', 'reserved', 'confirmed'].includes(v.status)) fail(409, 'reservation_not_active', { status: v.status });
    await c.query(`UPDATE logistics.route_reservation SET status = 'cancelled', reason = $2, updated_at = now() WHERE reservation_id = $1`, [v.reservation_id, note]);
    await log(c, rid, { truck: v.route_truck_id, round: v.round_id }, 'reservation_cancelled', { note }, actorOf(req));
    return { ok: true };
  }))));

  // ---------------------------------------------------------------- รถประจำ
  r.get('/routes/:id/trucks', wrap((req) => db(req, async (c, me) => {
    const q = await routeOf(c, me, req.params.id);
    const rows = (await c.query(
      `SELECT t.route_truck_id, t.requested_role, t.role, t.rank, t.days, t.offer_price, to_char(t.effective_from, 'YYYY-MM-DD') AS effective_from, to_char(t.effective_until, 'YYYY-MM-DD') AS effective_until, t.contact_phone, t.note, t.status, t.decision_note, t.created_at,
              o.org_name AS carrier_name, v.license_plate, v.plate_province, v.wheel_class, v.capacity_ton, v.volume_cbm, v.is_refrigerated, v.status AS vehicle_status, v.review_status,
              (v.insurance_expires_on < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS insurance_expired, (v.registration_expires_on < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS registration_expired,
              (SELECT count(*)::int FROM logistics.route_reservation x WHERE x.route_truck_id = t.route_truck_id AND x.status IN ('confirmed', 'used', 'released', 'reserved')) AS accepted,
              (SELECT count(*)::int FROM logistics.route_reservation x WHERE x.route_truck_id = t.route_truck_id AND x.status IN ('declined', 'expired')) AS not_accepted
         FROM logistics.route_truck t JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = t.carrier_vehicle_id JOIN identity.organization o ON o.org_id = t.org_id
        WHERE t.route_id = $1 AND (t.status IN ('pending', 'active', 'suspended') OR $2 = 'all') ORDER BY (t.status = 'pending') DESC, (t.status NOT IN ('pending', 'active', 'suspended')), ${RP.ORDER} LIMIT 500`, [q.route_id, str(req.query.status)],
    )).rows;
    return { route_id: q.route_id, trucks: rows.map((t) => ({ ...t, offer_price: n(t.offer_price), capacity_ton: n(t.capacity_ton), volume_cbm: n(t.volume_cbm) })) };
  })));
  const checkClash = async (c, route, t, role, p) => {
    if (role === 'backup') return;
    await lockKey(c, t.resource_key);
    const bad = await RP.truckClashes(c, { routeId: route.route_id, key: t.resource_key, days: p.days, from: p.from, until: p.until, schedules: await RP.schedulesOf(c, [route.route_id]) });
    // เส้นทางของผู้ดูแลรายอื่น: ไม่บอกชื่อเส้นทาง
    if (bad.length) fail(409, 'schedule_conflict', { routes: bad.filter((x) => isAdmin || (x.owner_org_id && x.owner_org_id === route.owner_org_id)).map((x) => `${x.route_no} ${x.name}`) });
  };
  const DECISIONS = {
    approve: { to: 'active', from: ['pending'] }, reject: { to: 'rejected', from: ['pending'], note: true }, suspend: { to: 'suspended', from: ['active'], note: true, drop: true },
    restore: { to: 'active', from: ['suspended'] }, remove: { to: 'removed', from: ['active', 'suspended'], note: true, drop: true },
  };
  const dstr = (d) => (d ? new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 10) : null);
  r.post('/trucks/:tid/decision', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const b = req.body || {}; const act = str(b.action);
    const d = Object.hasOwn(DECISIONS, act) ? DECISIONS[act] : fail(400, 'invalid_action', { valid: Object.keys(DECISIONS) });
    const { route, row: t } = await via(c, me, 'route_truck', 'route_truck_id', req.params.tid, 'truck_not_found');
    if (!d.from.includes(t.status)) fail(409, 'invalid_transition', { status: t.status });
    const note = str(b.note).slice(0, 300) || null;
    if (d.note && !note) fail(400, 'reason_required');
    let { role, rank } = t;
    if (d.to === 'active') {
      if (!['active', 'paused'].includes(route.status)) fail(409, 'route_not_active', { status: route.status });
      if (act === 'approve') {
        role = str(b.role) || t.requested_role;
        if (!ROLES.includes(role)) fail(400, 'invalid_role');
        rank = b.rank === undefined || b.rank === '' ? await nextRank(c, route.route_id, role) : Number(b.rank);
        if (!Number.isInteger(rank) || rank < 1 || rank > 99) fail(400, 'invalid_rank');
      }
      const v = (await c.query('SELECT status, review_status, wheel_class FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [t.carrier_vehicle_id])).rows[0];
      if (v.status !== 'active') fail(409, 'vehicle_inactive');
      if (v.review_status === 'suspended') fail(409, 'vehicle_suspended');
      if ((await FB.settings(c)).require_verified && v.review_status !== 'verified') fail(409, 'vehicle_not_verified');
      if (route.vehicle_classes.length && !route.vehicle_classes.includes(v.wheel_class)) fail(409, 'vehicle_class_not_allowed');
      await checkClash(c, route, t, role, { days: t.days, from: dstr(t.effective_from), until: dstr(t.effective_until) });
    }
    await c.query('UPDATE logistics.route_truck SET status = $2, role = $3, rank = $4, decision_note = $5, decided_by = $6, decided_at = now(), updated_at = now() WHERE route_truck_id = $1', [t.route_truck_id, d.to, role, rank, note, actorOf(req)]);
    const dropped = d.drop ? await dropFuture(c, 'v.route_truck_id = $2', [t.route_truck_id], `ผู้ดูแลเส้นทาง${act === 'suspend' ? 'ระงับรถ' : 'นำรถออก'}`) : 0;
    await log(c, route.route_id, { truck: t.route_truck_id }, `truck_${act}`, { note, role, rank, dropped }, actorOf(req));
    await logAccess(c, 'write', 'logistics.route_truck', t.route_truck_id);
    return { ok: true, status: d.to, role, rank, cancelled_reservations: dropped };
  }))));
  r.put('/trucks/:tid', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const b = req.body || {};
    const { route, row: t } = await via(c, me, 'route_truck', 'route_truck_id', req.params.tid, 'truck_not_found');
    if (!['pending', 'active', 'suspended'].includes(t.status)) fail(409, 'truck_not_active', { status: t.status });
    if (!ROLES.includes(b.role)) fail(400, 'invalid_role');
    const rank = Number(b.rank); if (!Number.isInteger(rank) || rank < 1 || rank > 99) fail(400, 'invalid_rank');
    const days = b.days === undefined ? t.days : list(b.days, DAYS, 'invalid_days').sort(); if (!days.length) fail(400, 'invalid_days');
    const p = period(b);
    if (t.status === 'active') await checkClash(c, route, t, b.role, { days, ...p });
    await c.query('UPDATE logistics.route_truck SET role = $2, rank = $3, days = $4, effective_from = $5, effective_until = $6, updated_at = now() WHERE route_truck_id = $1', [t.route_truck_id, b.role, rank, days, p.from, p.until]);
    await log(c, route.route_id, { truck: t.route_truck_id }, 'truck_edited', { role: b.role, rank, days, ...p }, actorOf(req));
    return { ok: true };
  }))));

  // งานที่เสนอถึงรถประจำของเส้นทาง (ช่วง 4)
  r.get('/routes/:id/offers', wrap((req) => db(req, async (c, me) => {
    const q = await routeOf(c, me, req.params.id);
    await DP.tick(c);
    return { now: new Date(), offers: (await c.query(
      `SELECT f.offer_id, f.status, f.tier, f.offered_at, f.expires_at, f.decline_reason, v.license_plate, g.org_name AS carrier_name, t.role, j.job_no, j.cargo_desc, j.weight_tons::float8 AS weight_tons, j.origin_province, j.dest_province, r2.plan_start_at, r2.plan_end_at
         FROM logistics.dispatch_offer f JOIN logistics.route_truck t ON t.route_truck_id = f.route_truck_id JOIN procurement.transport_job j ON j.job_id = f.job_id JOIN logistics.dispatch_run r2 ON r2.job_id = f.job_id
         JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = f.carrier_vehicle_id JOIN identity.organization g ON g.org_id = f.org_id
        WHERE t.route_id = $1 AND f.offered_at > now() - interval '30 days' ORDER BY (f.status = 'offered') DESC, f.offered_at DESC LIMIT 200`, [q.route_id],
    )).rows };
  })));

  r.get('/routes/:id/log', wrap((req) => db(req, async (c, me) => {
    const q = await routeOf(c, me, req.params.id);
    return { log: (await c.query(
      `SELECT l.action, l.detail, l.created_at, v.license_plate, o.pickup_at, ${ACTOR_NAME} AS actor_name FROM logistics.transport_route_log l
         LEFT JOIN logistics.route_truck t ON t.route_truck_id = l.route_truck_id LEFT JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = t.carrier_vehicle_id LEFT JOIN logistics.route_round o ON o.round_id = l.round_id
        WHERE l.route_id = $1 ORDER BY l.log_id DESC LIMIT 200`, [q.route_id],
    )).rows };
  })));
  if (isAdmin) r.get('/owners', wrap((req) => db(req, async (c) => ({ owners: await findOwners(c, req.query.q) }))));

  r.post('/routes/:id/:step', wrap((req) => db(req, (c, me) => txn(c, async () => {
    const s = Object.hasOwn(STEPS, req.params.step) ? STEPS[req.params.step] : fail(404, 'not_found');
    const q = await routeOf(c, me, req.params.id, 'FOR UPDATE');
    if (!s.from.includes(q.status)) fail(409, 'invalid_transition', { status: q.status });
    const note = str(req.body && req.body.note).slice(0, 300) || null;
    if (s.note && !note) fail(400, 'reason_required');
    if (!isAdmin && req.params.step === 'resume') {
      const last = (await c.query(`SELECT actor FROM logistics.transport_route_log WHERE route_id = $1 AND action = 'route_pause' ORDER BY log_id DESC LIMIT 1`, [q.route_id])).rows[0];
      if (last && !/^(org|staff):/.test(last.actor)) fail(409, 'paused_by_platform', { note: q.status_note });
    }
    await c.query(`UPDATE logistics.transport_route SET status = $2, status_note = $3, reviewed_by = CASE WHEN $4 THEN $5 ELSE reviewed_by END, reviewed_at = CASE WHEN $4 THEN now() ELSE reviewed_at END, updated_at = now() WHERE route_id = $1`,
      [q.route_id, s.to, note, Boolean(s.review), actorOf(req)]);
    // พัก/ปิดเส้นทาง: คืนรถทุกคันที่จองไว้ล่วงหน้า
    const dropped = s.drop ? await dropFuture(c, 'o.route_id = $2', [q.route_id], s.to === 'paused' ? 'เส้นทางพักชั่วคราว' : 'เส้นทางปิดแล้ว') : 0;
    await log(c, q.route_id, {}, `route_${req.params.step}`, { note, dropped }, actorOf(req));
    await logAccess(c, 'write', 'logistics.transport_route', q.route_id);
    return { ok: true, status: s.to, cancelled_reservations: dropped };
  }))));
  return r;
}

const admin = express.Router();
admin.use('/transport-routes', requireAuth, requirePlatform, manage(true));

module.exports = { carrier, owner: manage(false), admin };
