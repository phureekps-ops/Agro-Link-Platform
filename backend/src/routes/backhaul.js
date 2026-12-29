const express = require('express');

const { requireAuth, requireOrganization } = require('../middleware/auth');
const LS = require('../lib/logisticsStaff');
const BH = require('../lib/backhaul');
const BD = require('../lib/border');
const TJ = require('./transportJobs').carrierApi;
const { fail, str, needUuid, wrap, txn, carrierDb } = require('../lib/logisticsCommon');

/**
 * งานเที่ยวกลับ (ระบบขนส่งรวม ช่วง 8 · lib/backhaul.js) · mount ที่ /logistics/backhaul · ผู้ขนส่งที่ยืนยันแล้ว
 *   GET  /options?vehicle_id    รถว่างที่ไหนเมื่อไร นัดที่พลาดไม่ได้ ด่าน และต้นทุนที่ใช้คิด
 *   POST /search                { vehicle_id, lat, lng, free_at, max_detour_km?, trailer_id?, days?, deadline?: { kind: border|return|other, border_id | lat+lng, at, label? } }
 *   POST /accept                ข้อมูลเดียวกับ /search + { job_id, driver_id, container_id? } — ตรวจนัดซ้ำแล้วรับงานและจองรถในธุรกรรมเดียว (งานราคาระบบ)
 *   PUT  /costs                 { cost_per_km, wait_cost_per_hour, swap_cost } ต้นทุนของบริษัท (บัญชีองค์กร)
 */
const router = express.Router(); router.use(requireAuth, requireOrganization);
router.get('/options', wrap((req) => carrierDb(req, async (c, me) => {
  const v = await BH.vehicleOf(c, me, req.query.vehicle_id); const free = await BH.freeAt(c, v);
  return { vehicle: { carrier_vehicle_id: v.carrier_vehicle_id, license_plate: v.license_plate, body_type: v.body_type }, free, deadlines: (await BH.deadlines(c, me, v, free ? free.at : new Date())).map((d) => ({ ...d, kind_th: BH.KIND_TH[d.kind] })), borders: await BD.points(c), cost: await BH.costOf(c, me) };
})));
router.post('/search', wrap((req) => carrierDb(req, (c, me) => BH.search(c, me, req.body || {}))));
router.post('/accept', wrap((req) => carrierDb(req, (c) => txn(c, async () => {
  const b = req.body || {}; const me = await TJ.carrier(c, req); needUuid(b.job_id, 'job_not_found'); needUuid(b.driver_id, 'driver_not_found'); const actor = LS.actor(req);
  const j = (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1 FOR UPDATE', [b.job_id])).rows[0] || fail(404, 'job_not_found'); if (j.pricing_mode !== 'fixed') fail(409, 'bidding_job'); if (j.status !== 'open') fail(409, 'job_taken'); await TJ.sameWorld(c, j, me); if ((await c.query(`SELECT 1 FROM logistics.dispatch_run WHERE job_id = $1 AND status = 'offering'`, [j.job_id])).rowCount) fail(409, 'job_reserved');
  const x = await BH.verify(c, me, b, j.job_id);
  const d = (await c.query(`SELECT * FROM logistics.carrier_driver WHERE driver_id = $1 AND org_id = $2 AND status = 'active'`, [b.driver_id, me])).rows[0] || fail(404, 'driver_not_found');
  await TJ.award(c, { ...j, returnTrip:true }, me, Number(j.system_price), null, actor); const rig = (await c.query('SELECT need FROM logistics.work_rig WHERE job_id = $1', [j.job_id])).rows[0]; const pieces = {}; if (rig && rig.need !== 'tractor' && x.trailer) pieces.trailer_id = x.trailer.equipment_id; if (rig && rig.need === 'full' && str(b.container_id)) pieces.container_id = b.container_id;
  const r = await TJ.assignVehicle(c, { j: { ...j, carrier_org_id: me, status: 'assigned' }, me, vehicle: x.vehicle, driver: d, plan: x.plan, body: Object.keys(pieces).length ? { rig: pieces } : {}, actor });
  return { ...r, job_no: j.job_no, agreed_price: Number(j.system_price), gain: x.result.gain, checks: x.result.checks };
}))));
router.put('/costs', wrap((req) => carrierDb(req, async (c, me) => {
  if (req.actingStaff) fail(403, 'staff_permission_denied'); const b = req.body || {}; const n = (k, max) => { const x = Number(b[k]); if (b[k] === '' || b[k] === null || b[k] === undefined || !(x >= 0 && x <= max)) fail(400, 'invalid_input', { field: k }); return x; };
  await c.query('INSERT INTO logistics.carrier_cost (org_id, cost_per_km, wait_cost_per_hour, swap_cost, updated_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (org_id) DO UPDATE SET cost_per_km = EXCLUDED.cost_per_km, wait_cost_per_hour = EXCLUDED.wait_cost_per_hour, swap_cost = EXCLUDED.swap_cost, updated_by = EXCLUDED.updated_by, updated_at = now()', [me, n('cost_per_km', 1000), n('wait_cost_per_hour', 10000), n('swap_cost', 100000), LS.actor(req)]); return { ok: true, cost: await BH.costOf(c, me) };
})));
module.exports = router;
