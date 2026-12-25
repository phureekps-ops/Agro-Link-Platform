const express = require('express');

const { withServiceRole, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const FB = require('../lib/fleetBooking');
const LS = require('../lib/logisticsStaff');
const MS = require('../lib/multiStop');
const HB = require('../lib/hub');
const WP = require('../lib/workProof');
const PP = require('../lib/promptpay');
const TJ = require('./transportJobs');
const RD = require('../lib/roadDistance');
const { UUID_RE, TIME_RE, CARGO, DAYS, fail, str, n, needUuid, list, wrap, txn, ownerDb, ownerOrg, findOwners, ACTOR_NAME, changedFields } = require('../lib/logisticsCommon');

/**
 * ศูนย์รับส่งสินค้า (ระบบขนส่งรวม ช่วง 6)
 * เจ้าของศูนย์ (สหกรณ์/ผู้ขนส่งที่ยืนยันแล้ว) และเจ้าหน้าที่ศูนย์ · mount ที่ /hub — ทีมงานใช้ชุดเดียวกันที่ /admin/hubs (ทุกศูนย์)
 *   GET  /hubs · POST /hubs (รอทีมงานอนุมัติ) · PUT /hubs/:id · POST /hubs/:id/pause | resume | close { note? } · GET /hubs/:id/log
 *   GET  /hubs/:id/overview                 ยอดในศูนย์ · รถที่กำลังมา · ยอดแยกปลายทาง
 *   GET  /hubs/:id/lots?status&q            ล็อตในศูนย์ · GET /lots/:id (ความเคลื่อนไหว เส้นทาง รูป) · GET /scan?code= (เลขล็อต หรือลิงก์จาก QR)
 *   POST /hubs/:id/receipts                 { sender_name, sender_phone?, lots: [...], files? } รับเข้าที่ศูนย์
 *   POST /stops/:id/receive                 { lots?: [{ lot_id, good, damaged, rejected, missing }] } รับของจากรถ (คนขับยังไม่กดก็ได้)
 *   POST /lots/:id/check | adjust | collect · PUT /lots/:id { zone, note, dest }
 *   GET  /labels?ids=…&site=                ป้าย QR
 *   POST /hubs/:id/dispatch/preview | dispatch   { lines: [{ hub_lot_id, quantity?, dest? }], vehicle_class, pickup_date, pickup_time_from?, pricing_mode, payment_method, optimize? } → งานเรียกรถหลายจุดส่ง
 * ลานจอดหาง/ตู้ (ช่วง 7): routes/yard.js
 * ทีมงานเพิ่ม: POST /hubs/:id/approve | reject | reopen · GET /owners?q · GET/PUT /cargo-conflicts · GET/PUT /settings
 * สาธารณะ: GET /transport-network/lot/:token (สแกน QR — ไม่มีข้อมูลบุคคล)
 */
const H_COLS = `h.hub_id, h.hub_no, h.owner_org_id, o.org_name AS owner_name, h.name, h.address, h.province, h.lat::float8 AS lat, h.lng::float8 AS lng, h.contact_name, h.contact_phone, to_char(h.open_from, 'HH24:MI') AS open_from, to_char(h.open_to, 'HH24:MI') AS open_to, h.open_days, h.cargo_types,
  h.capacity_tons::float8 AS capacity_tons, h.cold_storage, h.is_yard, h.accept_public, h.rules, h.status, h.status_note, h.created_at`;
const H_SUM = `(SELECT COALESCE(sum(l.on_hand * l.unit_tons), 0)::float8 FROM logistics.hub_lot l WHERE l.hub_id = h.hub_id AND l.status = 'stored') AS tons, (SELECT count(*)::int FROM logistics.hub_lot l WHERE l.hub_id = h.hub_id AND l.status = 'stored') AS stored,
  (SELECT count(*)::int FROM logistics.hub_lot l WHERE l.hub_id = h.hub_id AND l.status = 'expected') AS waiting,
  (SELECT count(DISTINCT s.job_id)::int FROM logistics.work_stop s JOIN procurement.transport_job j ON j.job_id = s.job_id WHERE s.hub_id = h.hub_id AND s.kind = 'delivery' AND s.status IN ('pending', 'arrived') AND j.status IN ('assigned', 'picked_up', 'in_transit')) AS inbound`;
const FROM = 'logistics.hub h JOIN identity.organization o ON o.org_id = h.owner_org_id';
async function hubRow(c, id, me, lock = false) {
  needUuid(id, 'hub_not_found');
  const h = (await c.query(`SELECT * FROM logistics.hub WHERE hub_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
  if (!h || (me && h.owner_org_id !== me)) fail(404, 'hub_not_found');
  return h;
}
function readHub(b, old = {}) {
  const has = (k) => b[k] !== undefined; const v = {};
  const t = (k, min, max) => { if (!has(k) && old[k] !== undefined) return; const x = str(b[k]); if (x.length < min || x.length > max) fail(400, 'invalid_input', { field: k }); v[k] = x || null; };
  t('name', 2, 150); t('address', 2, 500); t('province', 2, 100); t('contact_name', 2, 120); t('rules', 0, 1000);
  if (has('contact_phone') || old.contact_phone === undefined) { v.contact_phone = str(b.contact_phone).replace(/[\s-]/g, ''); if (!/^\+?[0-9]{9,12}$/.test(v.contact_phone)) fail(400, 'invalid_input', { field: 'contact_phone' }); }
  if (has('lat') || old.lat === undefined) { const p = RD.cleanPoint(b); if (!p) fail(400, 'invalid_input', { field: 'lat' }); v.lat = p.lat; v.lng = p.lng; }
  for (const k of ['open_from', 'open_to']) if (has(k)) { const x = str(b[k]) || null; if (x && !TIME_RE.test(x)) fail(400, 'invalid_input', { field: k }); v[k] = x; }
  if (has('open_days')) v.open_days = list(b.open_days, DAYS, 'invalid_open_days').sort();
  if (has('cargo_types')) v.cargo_types = list(b.cargo_types, CARGO, 'invalid_cargo_types');
  if (has('capacity_tons')) { const x = b.capacity_tons === null || b.capacity_tons === '' ? null : Number(b.capacity_tons); if (x !== null && !(x > 0 && x < 1e7)) fail(400, 'invalid_input', { field: 'capacity_tons' }); v.capacity_tons = x; }
  for (const k of ['cold_storage', 'accept_public', 'is_yard']) if (has(k)) v[k] = b[k] === true;
  return v;
}

function build(isAdmin) {
  const r = express.Router(); const db = ownerDb(isAdmin); const guard = isAdmin ? [requireAuth, requirePlatform] : [requireAuth, requireOrganization];
  r.use(...guard);
  const actor = (req) => (isAdmin ? 'platform' : LS.actor(req));
  const run = (fn, code) => wrap((req) => db(req, (c, me) => txn(c, () => fn(req, c, me))), code);

  r.get('/hubs', wrap((req) => db(req, async (c, me) => ({ hubs: (await c.query(`SELECT ${H_COLS}, ${H_SUM} FROM ${FROM} WHERE $1::uuid IS NULL OR h.owner_org_id = $1 ORDER BY (h.status = 'pending') DESC, (h.status = 'closed'), h.created_at DESC LIMIT 500`, [me])).rows }))));
  r.post('/hubs', run(async (req, c, me) => {
    if (req.actingStaff) fail(403, 'staff_permission_denied');
    const b = req.body || {}; const org = me || await ownerOrg(c, b.owner_org_id); const v = readHub(b); const cols = Object.keys(v);
    if ((await c.query(`SELECT count(*)::int AS k FROM logistics.hub WHERE owner_org_id = $1 AND status <> 'closed'`, [org])).rows[0].k >= 50) fail(409, 'hub_limit', { max: 50 });
    const h = (await c.query(`INSERT INTO logistics.hub (owner_org_id, status, created_by, ${cols.join(', ')}) VALUES ($1, $2, $3, ${cols.map((_, i) => `$${i + 4}`).join(', ')}) RETURNING hub_id, hub_no, status`, [org, isAdmin ? 'active' : 'pending', actor(req), ...cols.map((k) => v[k])])).rows[0];
    await HB.log(c, h.hub_id, 'created', { name: v.name }, actor(req)); await logAccess(c, 'write', 'logistics.hub', h.hub_id);
    return h;
  }, 201));
  r.put('/hubs/:id', run(async (req, c, me) => {
    const h = await hubRow(c, req.params.id, me, true); if (h.status === 'closed') fail(409, 'hub_closed'); const v = readHub(req.body || {}, h);
    for (const k of ['lat', 'lng', 'capacity_tons']) if (h[k] !== null) h[k] = Number(h[k]);
    const ch = changedFields(h, v); const back = h.status === 'rejected' && !isAdmin;
    if (ch.length || back) { await c.query(`UPDATE logistics.hub SET ${[...ch.map((k, i) => `${k} = $${i + 2}`), ...(back ? [`status = 'pending'`] : []), 'updated_at = now()'].join(', ')} WHERE hub_id = $1`, [h.hub_id, ...ch.map((k) => v[k])]); await HB.log(c, h.hub_id, back ? 'resubmitted' : 'updated', { fields: ch }, actor(req)); }
    return { ok: true, status: back ? 'pending' : h.status };
  }));
  const ACT = { pause: [['active'], 'paused'], resume: [['paused'], 'active'], close: [['pending', 'active', 'paused', 'rejected'], 'closed'], ...(isAdmin ? { approve: [['pending', 'rejected'], 'active'], reject: [['pending'], 'rejected'], reopen: [['closed'], 'active'] } : {}) };
  for (const [action, a] of Object.entries(ACT)) r.post(`/hubs/:id/${action}`, run(async (req, c, me) => {
    if (action === 'close' && req.actingStaff) fail(403, 'staff_permission_denied');
    const h = await hubRow(c, req.params.id, me, true); const note = str(req.body && req.body.note).slice(0, 300) || null;
    if (!a[0].includes(h.status)) fail(409, 'invalid_transition', { status: h.status });
    if (action === 'resume' && !isAdmin && h.paused_by === 'platform') fail(403, 'paused_by_platform');
    if (action === 'reject' && !note) fail(400, 'note_required');
    if (action === 'close' && (await c.query(`SELECT 1 FROM logistics.hub_lot WHERE hub_id = $1 AND status <> 'closed' LIMIT 1`, [h.hub_id])).rowCount) fail(409, 'hub_has_stock');
    if (action === 'close' && (await c.query('SELECT 1 FROM logistics.custody WHERE hub_id = $1 AND end_at IS NULL LIMIT 1', [h.hub_id])).rowCount) fail(409, 'hub_has_equipment');
    await c.query('UPDATE logistics.hub SET status = $2, status_note = $3, paused_by = $4, updated_at = now() WHERE hub_id = $1', [h.hub_id, a[1], note, action === 'pause' ? (isAdmin ? 'platform' : 'owner') : null]);
    await HB.log(c, h.hub_id, action, { note }, actor(req)); return { ok: true, status: a[1] };
  }));
  // ค่าใช้ลานจอดตู้ ใช้เทียบจุดเปิดท้าย (grant_market_sourcing_sp3.sql)
  r.get('/hubs/:id/rates', wrap((req) => db(req, async (c, me) => ({ rates: await require('../lib/marketSite').rates(c, (await hubRow(c, req.params.id, me)).hub_id) })))); // eslint-disable-line global-require
  r.put('/hubs/:id/rates', run(async (req, c, me) => { if (req.actingStaff) fail(403, 'staff_permission_denied'); const h = await hubRow(c, req.params.id, me, true); if (!h.is_yard) fail(409, 'not_a_yard', { hub: h.name }); await require('../lib/marketSite').saveRates(c, h.hub_id, req.body || {}, actor(req)); await HB.log(c, h.hub_id, 'rates', {}, actor(req)); return { ok: true }; })); // eslint-disable-line global-require
  r.get('/hubs/:id/log', wrap((req) => db(req, async (c, me) => { const h = await hubRow(c, req.params.id, me); return { log: (await c.query(`SELECT l.log_id, l.action, l.detail, l.created_at, ${ACTOR_NAME} AS actor_name FROM logistics.hub_log l WHERE l.hub_id = $1 ORDER BY l.log_id DESC LIMIT 200`, [h.hub_id])).rows }; })));

  // ---------------------------------------------------------------- ภาพรวมและล็อต
  r.get('/hubs/:id/overview', wrap((req) => db(req, async (c, me) => {
    const h = await hubRow(c, req.params.id, me); const hub = (await c.query(`SELECT ${H_COLS}, ${H_SUM} FROM ${FROM} WHERE h.hub_id = $1`, [h.hub_id])).rows[0];
    const jobs = (await c.query(
      `SELECT s.stop_id, s.job_id, s.kind, s.status, s.planned_at, s.eta_at, EXISTS (SELECT 1 FROM logistics.work_rig w WHERE w.job_id = s.job_id AND w.drop_hub_id = s.hub_id AND w.dropped_at IS NULL) AS drop_yard, j.job_no, j.status AS job_status, j.vehicle_snapshot->>'license_plate' AS plate, ca.org_name AS carrier_name, j.driver_snapshot->>'name' AS driver_name, j.driver_snapshot->>'phone' AS driver_phone, j.pickup_date
         FROM logistics.work_stop s JOIN procurement.transport_job j ON j.job_id = s.job_id LEFT JOIN identity.organization ca ON ca.org_id = j.carrier_org_id
        WHERE s.hub_id = $1 AND ((s.kind = 'delivery' AND s.status IN ('pending', 'arrived') AND j.status IN ('open', 'assigned', 'picked_up', 'in_transit')) OR (s.kind = 'pickup' AND s.status IN ('pending', 'arrived') AND j.status IN ('open', 'assigned', 'in_transit'))) ORDER BY COALESCE(s.eta_at, s.planned_at) LIMIT 200`, [h.hub_id],
    )).rows; const V = await MS.view(c, [...new Set(jobs.map((j) => j.job_id))]);
    const rows = jobs.map((j) => { const v = V.get(j.job_id); const s = v.stops.find((x) => x.stop_id === j.stop_id); return { ...j, lots: s.lots, drops: j.kind === 'pickup' ? v.stops.filter((x) => x.kind === 'delivery').map((x) => ({ name: x.name, province: x.province })) : undefined }; });
    const byDest = (await c.query(`SELECT COALESCE(l.dest->>'name', l.dest->>'province', 'ยังไม่ระบุปลายทาง') AS dest, l.dest->>'province' AS province, count(*)::int AS lots, sum((l.on_hand - l.allocated) * l.unit_tons)::float8 AS tons FROM logistics.hub_lot l WHERE l.hub_id = $1 AND l.status = 'stored' AND l.on_hand > l.allocated GROUP BY 1, 2 ORDER BY 4 DESC LIMIT 50`, [h.hub_id])).rows;
    return { hub, inbound: rows.filter((x) => x.kind === 'delivery'), outbound: rows.filter((x) => x.kind === 'pickup'), by_dest: byDest };
  })));
  r.get('/hubs/:id/lots', wrap((req) => db(req, async (c, me) => {
    const h = await hubRow(c, req.params.id, me); const st = ['expected', 'stored', 'closed'].includes(req.query.status) ? req.query.status : ''; const q = str(req.query.q).slice(0, 80);
    const rows = (await c.query(
      `SELECT l.*, j.job_no FROM logistics.hub_lot l LEFT JOIN logistics.work_stop s ON s.stop_id = l.source_stop_id LEFT JOIN procurement.transport_job j ON j.job_id = s.job_id
        WHERE l.hub_id = $1 AND (($2 = '' AND l.status <> 'closed') OR l.status = $2) AND ($3 = '' OR concat_ws(' ', l.lot_no, l.receipt_no, l.origin_lot_no, l.product, l.sender_name, l.zone, l.order_ref, l.dest->>'name', l.dest->>'province', j.job_no) ILIKE '%' || replace(replace($3, '%', ''), '_', '\\_') || '%')
        ORDER BY (l.status = 'expected') DESC, l.created_at DESC LIMIT 500`, [h.hub_id, st, q],
    )).rows; return { lots: rows.map(HB.out) };
  })));
  r.get('/scan', wrap((req) => db(req, async (c, me) => {
    const code = str(req.query.code).slice(0, 300); const t = (/[?&#]t=([A-Za-z0-9_-]{20,64})/.exec(code) || [null, code])[1];
    const l = (await c.query('SELECT l.hub_lot_id, l.hub_id FROM logistics.hub_lot l JOIN logistics.hub h ON h.hub_id = l.hub_id WHERE (l.qr_token = $1 OR upper(l.lot_no) = upper($1)) AND ($2::uuid IS NULL OR h.owner_org_id = $2)', [t, me])).rows[0];
    return l || fail(404, 'lot_not_found');
  })));
  r.get('/lots/:id', wrap((req) => db(req, async (c, me) => {
    needUuid(req.params.id, 'lot_not_found'); const l = (await c.query(`${HB.LOT} WHERE l.hub_lot_id = $1`, [req.params.id])).rows[0]; if (!l || (me && l.owner_org_id !== me)) fail(404, 'lot_not_found');
    const moves = (await c.query(`SELECT l.movement_id, l.kind, l.quantity::float8 AS quantity, l.person_name, l.detail, l.created_at, j.job_no, ${ACTOR_NAME} AS actor_name FROM logistics.hub_movement l LEFT JOIN procurement.transport_job j ON j.job_id = l.job_id WHERE l.hub_lot_id = $1 ORDER BY l.movement_id`, [l.hub_lot_id])).rows;
    return { lot: { ...HB.out(l), hub_name: l.hub_name }, moves, trace: await HB.trace(c, l), files: (await WP.filesOf(c, 'hub_lot', [l.hub_lot_id]))(l.hub_lot_id) };
  })));
  r.get('/labels', wrap((req) => db(req, async (c, me) => {
    const ids = [...new Set(str(req.query.ids).split(',').filter((x) => UUID_RE.test(x)))].slice(0, 100); const site = str(req.query.site); if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._/-]*)?$/.test(site)) fail(400, 'invalid_site');
    const rows = (await c.query(`${HB.LOT} WHERE l.hub_lot_id = ANY($1::uuid[]) AND ($2::uuid IS NULL OR h.owner_org_id = $2) ORDER BY l.lot_no`, [ids, me])).rows;
    return { labels: rows.map((l) => ({ ...HB.out(l), hub_name: l.hub_name, svg: PP.svg(`${site.replace(/\/+$/, '')}/lot.html?t=${l.qr_token}`) })) };
  })));

  // ---------------------------------------------------------------- รับเข้า จัดเก็บ
  r.post('/hubs/:id/receipts', run(async (req, c, me) => { const h = await hubRow(c, req.params.id, me); const x = await HB.receive(c, h, req.body, { actor: actor(req), org: h.owner_org_id }); await logAccess(c, 'write', 'logistics.hub_lot', h.hub_id); return x; }, 201));
  r.post('/stops/:id/receive', run(async (req, c, me) => {
    needUuid(req.params.id, 'stop_not_found'); const b = req.body || {};
    const s = (await c.query('SELECT s.stop_id, s.job_id, s.status, s.hub_id, h.owner_org_id FROM logistics.work_stop s JOIN logistics.hub h ON h.hub_id = s.hub_id WHERE s.stop_id = $1 AND s.kind = \'delivery\'', [req.params.id])).rows[0]; if (!s || (me && s.owner_org_id !== me)) fail(404, 'stop_not_found');
    const j = (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1 FOR UPDATE', [s.job_id])).rows[0];
    if (['pending', 'arrived', 'failed'].includes((await c.query('SELECT status FROM logistics.work_stop WHERE stop_id = $1', [s.stop_id])).rows[0].status)) await TJ.stopStatus(c, j, s.stop_id, { status: 'delivered', lots: b.lots, received_by: str(b.received_by) || (req.actingStaff ? req.actingStaff.name : null), note: b.note }, actor(req), null, { hub: true });
    const lots = [];
    for (const l of (await c.query(`SELECT l.*, h.name AS hub_name FROM logistics.hub_lot l JOIN logistics.hub h ON h.hub_id = l.hub_id WHERE l.source_stop_id = $1 AND l.status = 'expected' ORDER BY l.lot_no FOR UPDATE OF l`, [s.stop_id])).rows) lots.push(await HB.check(c, l, { zone: b.zone }, { actor: actor(req) })); // eslint-disable-line no-await-in-loop
    if (!lots.length) fail(409, 'lot_already_received');
    return { lots };
  }));
  const lotRoute = (path, fn) => r.post(`/lots/:id/${path}`, run(async (req, c, me) => fn(c, await HB.lockLot(c, req.params.id, me), req.body || {}, { actor: actor(req), org: me })));
  lotRoute('check', HB.check); lotRoute('adjust', HB.adjust); lotRoute('collect', HB.collect);
  r.put('/lots/:id', run(async (req, c, me) => { const l = await HB.lockLot(c, req.params.id, me); return HB.update(c, l, req.body || {}, { actor: actor(req), org: l.owner_org_id }); }));

  // ---------------------------------------------------------------- จัดรถออก (เรียกรถในนามเจ้าของศูนย์)
  const plan = async (req, c, me) => {
    const h = await hubRow(c, req.params.id, me); if (!['active', 'paused'].includes(h.status)) fail(409, 'hub_not_active', { hub: h.name });
    const b = req.body || {}; return { h, b, pv: await MS.preview(c, await HB.outPlan(c, h, b.lines, { org: h.owner_org_id }), { ...b, optimize: b.optimize !== false }) };
  };
  const show = (pv) => { const { plan: p, temp, ...x } = pv; return { ...x, lots: p.lots.map((l) => ({ lot_no: l.lot_no, product: l.product, quantity: l.quantity, unit: l.unit, weight_tons: l.weight_tons })) }; };
  r.post('/hubs/:id/dispatch/preview', run(async (req, c, me) => show((await plan(req, c, me)).pv)));
  r.post('/hubs/:id/dispatch', run(async (req, c, me) => {
    const { h, b, pv } = await plan(req, c, me); MS.need(pv);
    const p = MS.attach(TJ.parseJob(MS.jobBody(pv, { ...b, payer: 'requester' })), pv); const j = await TJ.insertJob(c, { type: 'organization', col: 'requester_org_id', id: h.owner_org_id, actor: actor(req) }, p);
    await HB.allocate(c, pv.plan, j.job_id, actor(req)); await HB.log(c, h.hub_id, 'dispatched', { job_no: j.job_no, lots: pv.plan.lots.length, stops: pv.plan.stops.length - 1 }, actor(req));
    return j;
  }, 201));

  require('./yard')(r, { run, db, hubRow, actor }); // eslint-disable-line global-require

  if (isAdmin) {
    r.get('/owners', wrap((req) => db(req, async (c) => ({ owners: await findOwners(c, req.query.q) }))));
    r.get('/settings', wrap((req) => db(req, async (c) => ({ settings: (await c.query('SELECT stop_minutes, max_stops, max_detour_percent FROM logistics.transport_settings')).rows[0], conflicts: (await c.query('SELECT cargo_a, cargo_b, reason, active FROM logistics.cargo_conflict ORDER BY cargo_a, cargo_b')).rows, cargo: MS.CARGO_TH, class_tons: MS.CLASS_TONS }))));
    r.put('/settings', run(async (req, c) => {
      const b = req.body || {}; const int = (k, lo, hi) => { const x = Number(b[k]); if (!Number.isInteger(x) || x < lo || x > hi) fail(400, 'invalid_input', { field: k }); return x; };
      await c.query('UPDATE logistics.transport_settings SET stop_minutes = $1, max_stops = $2, max_detour_percent = $3, updated_by = $4, updated_at = now()', [int('stop_minutes', 0, 480), int('max_stops', 2, 40), int('max_detour_percent', 0, 500), 'platform']);
      for (const x of Array.isArray(b.conflicts) ? b.conflicts.slice(0, 100) : []) {
        const [p, q] = [str(x.cargo_a), str(x.cargo_b)].sort(); if (!CARGO.includes(p) || !CARGO.includes(q) || p === q) fail(400, 'invalid_cargo_types'); const why = str(x.reason); if (why.length < 2 || why.length > 200) fail(400, 'invalid_input', { field: 'reason' });
        // eslint-disable-next-line no-await-in-loop
        await c.query(`INSERT INTO logistics.cargo_conflict (cargo_a, cargo_b, reason, active, updated_by) VALUES ($1, $2, $3, $4, 'platform') ON CONFLICT (cargo_a, cargo_b) DO UPDATE SET reason = EXCLUDED.reason, active = EXCLUDED.active, updated_by = 'platform', updated_at = now()`, [p, q, why, x.active !== false]);
      }
      return { ok: true };
    }));
  }
  return r;
}

// ---------------------------------------------------------------- สาธารณะ + ผู้เรียกรถ (mount ที่ /transport-network)
const open = express.Router();
open.get('/lot/:token', wrap((req) => withServiceRole(async (c) => {
  const l = await HB.byToken(c, req.params.token) || fail(404, 'lot_not_found');
  return { lot_no: l.lot_no, origin_lot_no: l.origin_lot_no, product: l.product, grade: l.grade, package: l.package, unit: l.unit, quantity: n(l.status === 'expected' ? l.qty_expected : l.qty_received), temp_min_c: n(l.temp_min_c), temp_max_c: n(l.temp_max_c), status: l.status, hub_name: l.hub_name, hub_province: l.hub_province, dest_province: l.dest ? l.dest.province : null, received_at: l.received_at, trace: await HB.trace(c, l) };
})));
open.hubs = async (c, req) => {
  const org = req.subject.subjectType === 'organization' ? req.subject.subjectId : null;
  return { hubs: (await c.query(`SELECT ${H_COLS}, (h.owner_org_id = $1) IS TRUE AS mine FROM ${FROM} WHERE h.status = 'active' AND (h.accept_public OR h.owner_org_id = $1) AND procurement.is_demo_org(h.owner_org_id) = procurement.is_demo_org($1) AND ($2 = '' OR h.province = $2) ORDER BY (h.owner_org_id = $1) IS TRUE DESC, h.province, h.name LIMIT 300`, [org, str(req.query.province)])).rows.map(({ status_note: _n, ...h }) => h) };
};

module.exports = { owner: build(false), admin: build(true), open };
