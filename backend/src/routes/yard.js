const RG = require('../lib/rig');
const MS = require('../lib/multiStop');
const HB = require('../lib/hub');
const WP = require('../lib/workProof');
const BK = require('../lib/backup');
const TJ = require('./transportJobs');
const { fail, str, n, needUuid, wrap } = require('../lib/logisticsCommon');

/**
 * ลานจอดหาง/ตู้ของศูนย์ (ระบบขนส่งรวม ช่วง 7) — ต่อเข้ากับ routes/hub.js จึงใช้ได้ทั้ง /hub (เจ้าของและเจ้าหน้าที่ศูนย์) และ /admin/hubs
 *   GET  /hubs/:id/yard                     ช่องจอด ของที่จอดอยู่ รถที่กำลังมาฝาก ใบรอยืนยัน งานที่มารับออก
 *   POST /hubs/:id/slots { codes[], has_power, max_size? } · PUT /slots/:id { has_power?, power_ok?, max_size?, status? }
 *   POST /slots/:id/reserve { job_id }      จองช่องล่วงหน้าให้รถที่กำลังมา
 *   GET  /transfers/:id · POST /transfers/:id/confirm { slot_id, power_ok?, condition?, files?, lots? } · /refuse { reason }
 *   POST /custody/:id/emptied               ลงสินค้าครบ ตู้ว่าง → เริ่มรอคืน
 *   POST /hubs/:id/release { job_id, seal_no?, temp_c?, condition?, files? }   ตรวจปล่อยให้รถที่มารับ
 */
module.exports = function attach(r, { run, db, hubRow, actor }) {
  const yard = async (c, id, me) => { const h = await hubRow(c, id, me); if (!h.is_yard) fail(409, 'not_a_yard', { hub: h.name }); return h; };
  const slotRow = async (c, id, me) => { needUuid(id, 'slot_not_found'); const s = (await c.query('SELECT s.*, h.owner_org_id FROM logistics.yard_slot s JOIN logistics.hub h ON h.hub_id = s.hub_id WHERE s.slot_id = $1 FOR UPDATE OF s', [id])).rows[0]; if (!s || (me && s.owner_org_id !== me)) fail(404, 'slot_not_found'); return s; };
  const JOB = `j.job_id, j.job_no, j.status, j.cargo_desc, j.weight_tons::float8 AS weight_tons, j.vehicle_snapshot->>'license_plate' AS plate, j.driver_snapshot->>'name' AS driver_name, j.driver_snapshot->>'phone' AS driver_phone, ca.org_name AS carrier_name, j.eta_at, j.plan_start_at, j.plan_end_at`;

  r.get('/hubs/:id/yard', wrap((req) => db(req, async (c, me) => {
    const h = await yard(c, req.params.id, me);
    const parked = (await c.query(
      `SELECT u.custody_id, u.slot_id, u.kind, u.loaded, u.start_at, u.sell_by_at, u.job_id, e.equipment_id, e.registry_no, e.size, e.type, e.owner_name, j.job_no, j.cargo_desc, ro.org_name AS requester_name, t.task_no, t.state AS return_state, t.due_at, t.depot->>'name' AS depot, x.seal_no, x.temp_c::float8 AS temp_c, x.transfer_no, x.transfer_id
         FROM logistics.custody u JOIN logistics.equipment e ON e.equipment_id = u.equipment_id LEFT JOIN procurement.transport_job j ON j.job_id = u.job_id LEFT JOIN identity.organization ro ON ro.org_id = j.requester_org_id LEFT JOIN logistics.custody_transfer x ON x.transfer_id = u.transfer_id
         LEFT JOIN logistics.return_task t ON t.resource_key = u.resource_key AND t.closed_at IS NULL WHERE u.hub_id = $1 AND u.end_at IS NULL ORDER BY u.start_at`, [h.hub_id],
    )).rows.map((p) => ({ ...p, type_th: (p.kind === 'trailer' ? RG.TRAILER : RG.CONTAINER)[p.type] }));
    const slots = (await c.query(
      `SELECT s.slot_id, s.code, s.has_power, s.power_ok_at, s.max_size, s.status, (SELECT jsonb_build_object('job_no', b.label, 'job_id', b.source_id, 'end_at', upper(b.period)) FROM logistics.resource_booking b WHERE b.resource_type = 'slot' AND b.resource_id = s.slot_id AND b.status = 'active' ORDER BY lower(b.period) LIMIT 1) AS booking
         FROM logistics.yard_slot s WHERE s.hub_id = $1 ORDER BY s.status, length(s.code), s.code`, [h.hub_id],
    )).rows.map((s) => ({ ...s, parked: parked.filter((p) => p.slot_id === s.slot_id).map((p) => p.registry_no) }));
    const inbound = (await c.query(`SELECT ${JOB}, s.code AS slot_code, x.transfer_id, x.transfer_no, x.driver_at, x.scanned, x.seal_no, x.temp_c::float8 AS temp_c, x.condition, xs.slot_id AS asked_slot_id, xs.code AS asked_slot FROM logistics.work_rig w JOIN procurement.transport_job j ON j.job_id = w.job_id LEFT JOIN identity.organization ca ON ca.org_id = j.carrier_org_id
         LEFT JOIN logistics.resource_booking b ON b.source_kind = 'transport_job' AND b.source_id = j.job_id AND b.resource_type = 'slot' AND b.status = 'active' LEFT JOIN logistics.yard_slot s ON s.slot_id = b.resource_id
         LEFT JOIN logistics.custody_transfer x ON x.job_id = j.job_id AND x.kind = 'drop' AND x.status = 'pending' LEFT JOIN logistics.yard_slot xs ON xs.slot_id = x.slot_id
        WHERE w.drop_hub_id = $1 AND w.mode = 'drop' AND w.dropped_at IS NULL AND j.status IN ('assigned', 'picked_up', 'in_transit') ORDER BY (x.transfer_id IS NULL), COALESCE(j.eta_at, j.plan_end_at) LIMIT 100`, [h.hub_id])).rows;
    const outbound = (await c.query(`SELECT ${JOB}, x.transfer_no AS release_no, x.keeper_at AS released_at, array_agg(DISTINCT e.registry_no) AS items, bool_or(u.loaded) AS loaded FROM logistics.custody u JOIN logistics.equipment e ON e.equipment_id = u.equipment_id
         JOIN logistics.work_rig w ON w.job_id <> u.job_id AND EXISTS (SELECT 1 FROM logistics.equipment e WHERE e.equipment_id IN (w.trailer_id, w.container_id) AND ${RG.KEY} = u.resource_key) JOIN procurement.transport_job j ON j.job_id = w.job_id AND j.status IN ('open', 'assigned') LEFT JOIN identity.organization ca ON ca.org_id = j.carrier_org_id
         LEFT JOIN logistics.custody_transfer x ON x.job_id = j.job_id AND x.kind = 'release' AND x.status = 'pending' WHERE u.hub_id = $1 AND u.end_at IS NULL GROUP BY j.job_id, ca.org_name, x.transfer_no, x.keeper_at ORDER BY j.plan_start_at NULLS LAST`, [h.hub_id])).rows;
    const V = await RG.view(c, [...inbound, ...outbound].map((j) => j.job_id)); const F = await WP.filesOf(c, 'transfer', inbound.map((j) => j.transfer_id).filter(Boolean));
    const rig = (j) => { const v = V.get(j.job_id); return { ...j, rig: v && { trailer: v.trailer, container: v.container, reefer: v.reefer, container_size: v.container_size, seal_no: v.seal_no, sell_hours: v.drop && v.drop.sell_hours } }; };
    return { now: new Date(), slots, parked, inbound: inbound.map((j) => ({ ...rig(j), files: j.transfer_id ? F(j.transfer_id) : [] })), outbound: outbound.map(rig) };
  })));
  r.post('/hubs/:id/slots', run(async (req, c, me) => {
    const h = await yard(c, req.params.id, me); const b = req.body || {}; const codes = [...new Set((Array.isArray(b.codes) ? b.codes : [b.code]).map((x) => str(x).toUpperCase()).filter(Boolean))]; if (!codes.length || codes.length > 200 || codes.some((x) => x.length > 20)) fail(400, 'invalid_input', { field: 'codes' });
    const size = str(b.max_size) || null; if (size && !RG.SIZES.includes(size)) fail(400, 'invalid_input', { field: 'max_size' });
    const r2 = await c.query(`INSERT INTO logistics.yard_slot (hub_id, code, has_power, max_size) SELECT $1, x, $3, $4 FROM unnest($2::text[]) x ON CONFLICT (hub_id, code) DO NOTHING RETURNING slot_id`, [h.hub_id, codes, b.has_power === true, size]); if (!r2.rowCount) fail(409, 'slot_exists');
    await HB.log(c, h.hub_id, 'slots_added', { codes: codes.slice(0, 20), power: b.has_power === true }, actor(req)); return { ok: true, added: r2.rowCount };
  }, 201));
  r.put('/slots/:id', run(async (req, c, me) => {
    const s = await slotRow(c, req.params.id, me); const b = req.body || {}; const set = {};
    if (b.has_power !== undefined) { set.has_power = b.has_power === true; if (!set.has_power) set.power_ok_at = null; } if (b.power_ok !== undefined) { if (b.power_ok === true && !(set.has_power ?? s.has_power)) fail(409, 'slot_no_power'); set.power_ok_at = b.power_ok === true ? new Date() : null; }
    if (b.max_size !== undefined) { set.max_size = str(b.max_size) || null; if (set.max_size && !RG.SIZES.includes(set.max_size)) fail(400, 'invalid_input', { field: 'max_size' }); }
    if (b.status !== undefined) { if (!['active', 'inactive'].includes(b.status)) fail(400, 'invalid_status'); if (b.status === 'inactive' && (await c.query(`SELECT 1 FROM logistics.custody WHERE slot_id = $1 AND end_at IS NULL UNION ALL SELECT 1 FROM logistics.resource_booking WHERE resource_type = 'slot' AND resource_id = $1 AND status = 'active' LIMIT 1`, [s.slot_id])).rowCount) fail(409, 'slot_occupied', { slot: s.code }); set.status = b.status; }
    const cols = Object.keys(set); if (cols.length) { await c.query(`UPDATE logistics.yard_slot SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE slot_id = $1`, [s.slot_id, ...cols.map((k) => set[k])]); await HB.log(c, s.hub_id, 'slot_updated', { code: s.code, fields: cols }, actor(req)); }
    return { ok: true };
  }));
  r.post('/slots/:id/reserve', run(async (req, c, me) => {
    const s = await slotRow(c, req.params.id, me); if (s.status !== 'active') fail(409, 'slot_inactive'); const id = str(req.body && req.body.job_id); needUuid(id, 'job_not_found');
    const j = (await c.query(`SELECT j.job_id, j.job_no, j.status, j.plan_end_at, w.drop_hub_id, w.reefer, w.sell_hours, w.return_due_at, w.dropped_at FROM procurement.transport_job j JOIN logistics.work_rig w ON w.job_id = j.job_id WHERE j.job_id = $1 FOR UPDATE OF j`, [id])).rows[0]; if (!j || j.drop_hub_id !== s.hub_id) fail(404, 'job_not_found'); if (j.dropped_at || !['assigned', 'picked_up', 'in_transit'].includes(j.status)) fail(409, 'job_not_active');
    if (j.reefer && !s.has_power) fail(409, 'power_not_ready', { slot: s.code }); if ((await c.query('SELECT 1 FROM logistics.custody WHERE slot_id = $1 AND end_at IS NULL LIMIT 1', [s.slot_id])).rowCount) fail(409, 'slot_occupied', { slot: s.code });
    const from = new Date(); const until = new Date(Math.max(new Date(j.plan_end_at || from).getTime(), from.getTime()) + (j.sell_hours || 48) * 3600e3);
    await c.query('SELECT logistics.book_slot($1, $2, $3, $4)', [j.job_id, s.slot_id, from, until]); await c.query('UPDATE logistics.work_rig SET slot_id = $2, updated_at = now() WHERE job_id = $1', [j.job_id, s.slot_id]);
    await HB.log(c, s.hub_id, 'slot_reserved', { code: s.code, job_no: j.job_no }, actor(req)); return { ok: true, slot: s.code, until };
  }));

  // ---------------------------------------------------------------- รับฝาก
  r.get('/transfers/:id', wrap((req) => db(req, async (c, me) => { const t = await RG.lockTransfer(c, req.params.id, me); return { ...t, temp_c: n(t.temp_c), files: (await WP.filesOf(c, 'transfer', [t.transfer_id]))(t.transfer_id) }; })));
  r.post('/transfers/:id/confirm', run(async (req, c, me) => {
    const t = await RG.lockTransfer(c, req.params.id, me); const b = req.body || {};
    // ยืนยันครบสองฝ่าย → งานส่งถึงแล้ว: การจองหัวลากและคนขับคืนในธุรกรรมเดียวกัน
    const finish = async (j) => {
      const m = await MS.one(c, j.job_id); if (!m) return TJ.driverApi.applyStatus(c, j, { status: 'delivered', note: `ลานรับฝาก ${t.transfer_no}` }, actor(req), null, { custody: true });
      const left = MS.openStops(m); if (left.length !== 1) fail(409, 'stops_remaining', { stops: left.map((s) => s.seq) });
      return TJ.stopStatus(c, j, left[0].stop_id, { status: 'delivered', lots: b.lots, received_by: str(b.received_by) || (req.actingStaff ? req.actingStaff.name : null), seal_open: t.seal_no }, actor(req), null, { hub: true, custody: true });
    };
    const x = await RG.confirm(c, t, b, { actor: actor(req), finish }); await HB.log(c, t.hub_id, 'equipment_in', { transfer_no: t.transfer_no, slot: x.slot }, actor(req)); return { ok: true, ...x };
  }));
  r.post('/transfers/:id/refuse', run(async (req, c, me) => {
    const t = await RG.lockTransfer(c, req.params.id, me); const x = await RG.refuse(c, t, req.body && req.body.reason, { actor: actor(req), report: async (detail) => BK.report(c, await BK.work(c, 'transport_job', t.job_id), { code: 'custody_refused', detail, source: 'system', actor: actor(req) }) });
    await HB.log(c, t.hub_id, 'equipment_refused', { transfer_no: t.transfer_no, reason: str(req.body.reason) }, actor(req)); return x;
  }));
  r.post('/custody/:id/emptied', run(async (req, c, me) => {
    needUuid(req.params.id, 'custody_not_found'); const u = (await c.query('SELECT * FROM logistics.custody WHERE custody_id = $1 AND hub_id IS NOT NULL FOR UPDATE', [req.params.id])).rows[0]; if (!u || (me && u.holder_org_id !== me)) fail(404, 'custody_not_found'); return RG.emptied(c, u, actor(req));
  }));
  r.post('/hubs/:id/release', run(async (req, c, me) => { const h = await yard(c, req.params.id, me); const b = req.body || {}; const t = await RG.release(c, h, b.job_id, b, { actor: actor(req) }); await HB.log(c, h.hub_id, 'equipment_released', { transfer_no: t.transfer_no }, actor(req)); return { ok: true, ...t }; }));
};
