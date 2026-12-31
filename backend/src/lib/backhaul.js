/**
 * เปรียบเทียบงานเที่ยวกลับ (ระบบขนส่งรวม ช่วง 8): วิ่งเปล่าไปนัดถัดไป เทียบกับแวะรับงาน
 *   plan(x)      ฟังก์ชันล้วน — เวลา ระยะเพิ่ม ต้นทุน กำไรเพิ่ม และเหตุผลที่ใช้ไม่ได้ของงานหนึ่งงาน
 *   deadlines    นัดที่พลาดไม่ได้ของรถ: งานถัดไปในปฏิทิน · ตู้/หางที่ต้องคืน · นัดที่ผู้จัดรถระบุ
 *   search       งานที่เปิดรับทั้งหมด → ใช้ได้ (เรียงตามกำไรเพิ่ม) และตัดออก (พร้อมเหตุผล แม้ราคาสูงกว่า)
 * ระยะรถเปล่าและต้นทุนเป็นค่าประมาณ — ระบุไว้ในผลทุกครั้ง
 */
const IR = require('./insuredReturn');
const FB = require('./fleetBooking');
const FP = require('./freightPricing');
const RD = require('./roadDistance');
const DP = require('./dispatch');
const BD = require('./border');
const RG = require('./rig');
const MS = require('./multiStop');

const { httpErr } = FB;
const MIN = 60e3; const HOUR = 36e5;
const r2 = (x) => Math.round(Number(x) * 100) / 100;
const str = (v) => String(v ?? '').trim();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KIND_TH = { border: 'นัดด่าน', return: 'กำหนดคืนตู้/หาง', next_job: 'งานถัดไป', other: 'นัดที่ระบุ' };
const WHY = { border: 'miss_border', return: 'miss_return', next_job: 'miss_next_job', other: 'miss_deadline' };

/**
 * x = { free: { lat, lng, at }, deadlines: [{ kind, label, lat, lng, at }], job: { origin, dest, km, min, from, to, release_at, cutoff_at, price, fee },
 *       cost: { cost_per_km, wait_cost_per_hour, swap_cost }, swap: bool, maxDetour, load, unload, booked: [{ start, end, label }] }
 */
function plan(x) {
  const leg = (a, b) => RD.estimate(a, b); const go = leg(x.free, x.job.origin); const why = []; const arrive = new Date(x.free.at.getTime() + go.duration_min * MIN);
  const ready = new Date(Math.max(arrive.getTime(), x.job.from.getTime(), x.job.release_at ? x.job.release_at.getTime() : 0)); if (arrive > x.job.to) why.push({ code: 'late_pickup', at: arrive, limit: x.job.to });
  const depart = new Date(ready.getTime() + x.load * MIN); const reach = new Date(depart.getTime() + x.job.min * MIN); const end = new Date(reach.getTime() + x.unload * MIN); if (x.job.cutoff_at && reach > x.job.cutoff_at) why.push({ code: 'miss_cutoff', at: reach, limit: x.job.cutoff_at });
  const checks = x.deadlines.map((d) => { const t = leg(x.job.dest, d); const at = new Date(end.getTime() + t.duration_min * MIN); const ok = at <= d.at; if (!ok) why.push({ code: WHY[d.kind], label: d.label, at, limit: d.at }); return { kind: d.kind, label: d.label, limit: d.at, arrive_at: at, slack_min: Math.round((d.at - at) / MIN), km: t.distance_km, ok }; });
  // เทียบกับวิ่งเปล่าไปนัดที่ถึงก่อน · ไม่มีนัด = ถ้าไม่รับงานนี้รถไม่ต้องวิ่ง
  const next = x.deadlines.length ? x.deadlines.reduce((a, b) => (a.at <= b.at ? a : b)) : null; const empty = next ? leg(x.free, next).distance_km : 0; const after = next ? checks[x.deadlines.indexOf(next)].km : 0; const total = go.distance_km + x.job.km + after; const added = r2(total - empty); const detour = r2(go.distance_km + after - Math.max(0, empty - x.job.km));
  if (x.maxDetour !== null && x.maxDetour !== undefined && detour > x.maxDetour) why.push({ code: 'over_detour', detour_km: detour, limit_km: x.maxDetour });
  for (const b of x.booked || []) if (b.start < end && b.end > ready) why.push({ code: 'busy', label: b.label, at: b.start, limit: b.end });
  const wait = r2(Math.max(0, (ready - arrive) / HOUR)); const cost = { distance: r2(added * x.cost.cost_per_km), wait: r2(wait * x.cost.wait_cost_per_hour), swap: x.swap ? r2(x.cost.swap_cost) : 0 };
  const net = r2(x.job.price - x.job.fee); return { ok: !why.length, why, arrive_at: arrive, start_at: ready, pickup_by: x.job.to, finish_at: end, wait_hours: wait, to_pickup_km: go.distance_km, job_km: x.job.km, to_next_km: after, empty_run_km: empty, added_km: added, detour_km: Math.max(0, detour), checks, cost, revenue: x.job.price, fee: x.job.fee, net, gain: r2(net - cost.distance - cost.wait - cost.swap) };
}

const costOf = async (c, org) => (await c.query('SELECT cost_per_km::float8 AS cost_per_km, wait_cost_per_hour::float8 AS wait_cost_per_hour, swap_cost::float8 AS swap_cost, true AS own FROM logistics.carrier_cost WHERE org_id = $1', [org])).rows[0] || { ...(await BD.settings(c)), own: false };
async function vehicleOf(c, org, id) { const v = UUID_RE.test(str(id)) ? (await c.query('SELECT *, logistics.vehicle_key(license_plate, plate_province, carrier_vehicle_id) AS key FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2', [id, org])).rows[0] : null; if (!v) throw httpErr(404, 'vehicle_not_found'); return v; }

/** รถคันนี้ว่างที่ไหนเมื่อไร: จบงานปัจจุบัน/งานล่าสุดที่จัดไว้ก่อนช่วงว่างถัดไป */
async function freeAt(c, v) {
  const j = (await c.query(`SELECT j.job_no, j.dest_name, j.dest_province, j.dest_lat::float8 AS lat, j.dest_lng::float8 AS lng, GREATEST(j.plan_end_at, j.eta_at, now()) AS at FROM procurement.transport_job j JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = j.carrier_vehicle_id WHERE logistics.vehicle_key(v.license_plate, v.plate_province, v.carrier_vehicle_id) = $1 AND j.status IN ('assigned', 'picked_up', 'in_transit') AND j.plan_start_at < now() + interval '7 days' ORDER BY (j.status = 'assigned'), j.plan_start_at LIMIT 1`, [v.key])).rows[0];
  return j ? { ...j, name: j.dest_name || j.dest_province, province: j.dest_province } : null;
}
/** นัดที่พลาดไม่ได้หลังเวลาว่าง */
async function deadlines(c, org, v, from) {
  const next = (await c.query(`SELECT j.job_id, j.job_no, j.origin_province, j.origin_lat::float8 AS lat, j.origin_lng::float8 AS lng, lower(b.period) AS at FROM logistics.resource_booking b JOIN procurement.transport_job j ON j.job_id = b.source_id WHERE b.resource_key = $1 AND b.status = 'active' AND b.source_kind = 'transport_job' AND b.resource_type = 'vehicle' AND lower(b.period) >= $2 ORDER BY lower(b.period) LIMIT 1`, [v.key, from])).rows.map((r) => ({ kind: 'next_job', label: `${r.job_no} รับที่ ${r.origin_province}`, lat: r.lat, lng: r.lng, at: r.at }));
  const back = (await c.query(`SELECT t.task_no, e.kind, e.registry_no, t.depot, t.due_at FROM logistics.return_task t JOIN logistics.equipment e ON e.equipment_id = t.equipment_id JOIN logistics.custody u ON u.resource_key = t.resource_key AND u.end_at IS NULL WHERE t.closed_at IS NULL AND t.responsible_org_id = $1 AND u.holder_kind = 'carrier' AND u.holder_org_id = $1 AND u.plate = $2 AND t.depot IS NOT NULL AND t.due_at IS NOT NULL ORDER BY t.due_at LIMIT 5`, [org, v.license_plate])).rows
    .map((r) => ({ kind: 'return', label: `คืน${r.kind === 'container' ? 'ตู้' : 'หาง'} ${r.registry_no} ที่ ${r.depot.name}`, lat: Number(r.depot.lat), lng: Number(r.depot.lng), at: r.due_at }));
  return [...next, ...back].sort((a, b) => a.at - b.at);
}
/** ข้อมูลที่ผู้จัดรถกรอก: { vehicle_id, free_at, lat, lng, max_detour_km?, trailer_id?, deadline?: { kind, border_id | lat+lng, at, label? }, days? } */
async function readInput(c, org, b) {
  const v = await vehicleOf(c, org, b.vehicle_id); const p = RD.cleanPoint(b); if (!p) throw httpErr(400, 'invalid_input', { field: 'lat' }); const at = new Date(b.free_at); if (!b.free_at || Number.isNaN(at.getTime()) || at.getTime() > Date.now() + 30 * 864e5) throw httpErr(400, 'invalid_input', { field: 'free_at' });
  const free = { ...p, at: new Date(Math.max(at.getTime(), Date.now())) }; const max = b.max_detour_km === undefined || b.max_detour_km === null || b.max_detour_km === '' ? null : Number(b.max_detour_km); if (max !== null && !(max >= 0 && max <= 5000)) throw httpErr(400, 'invalid_input', { field: 'max_detour_km' });
  const days = b.days === undefined || b.days === null || b.days === '' ? 3 : Number(b.days); if (!Number.isInteger(days) || days < 0 || days > 14) throw httpErr(400, 'invalid_input', { field: 'days' });
  const list = await deadlines(c, org, v, free.at); const d = b.deadline;
  if (d && (d.at || d.border_id || d.lat)) {
    const kind = ['border', 'return', 'other'].includes(str(d.kind)) ? str(d.kind) : 'other'; const when = new Date(d.at); if (!d.at || Number.isNaN(when.getTime()) || when <= free.at) throw httpErr(400, 'invalid_input', { field: 'deadline.at' });
    const bp = d.border_id ? (await BD.points(c)).find((x) => x.border_id === d.border_id) : null; if (d.border_id && !bp) throw httpErr(404, 'border_not_found'); const q = bp || RD.cleanPoint(d); if (!q) throw httpErr(400, 'invalid_input', { field: 'deadline.lat' });
    list.push({ kind, label: str(d.label).slice(0, 120) || (bp ? bp.name : KIND_TH[kind]), lat: q.lat, lng: q.lng, at: when });
  }
  let trailer = null; if (b.trailer_id) { trailer = await RG.lockEquipment(c, b.trailer_id); if (trailer.org_id !== org || trailer.kind !== 'trailer') throw httpErr(404, 'equipment_not_found'); }
  return { passing: b, vehicle: v, free, max, days, trailer, deadlines: list.sort((a, z) => a.at - z.at) };
}
const JOBS = `SELECT j.*, to_char(j.pickup_date, 'YYYY-MM-DD') AS pickup_day, to_char(j.pickup_time_from, 'HH24:MI') AS time_from, to_char(j.pickup_time_to, 'HH24:MI') AS time_to, ${DP.RIG.replaceAll('transport_job.job_id', 'j.job_id')} FROM procurement.transport_job j`;
/** ประเมินหนึ่งงานกับรถ — f = ผล DP.facts ของรถ (ใช้เงื่อนไขเดียวกับการจัดสรรงาน) */
async function assess(c, org, x, j, ctx) {
  const from = FB.bkk(j.pickup_day, j.time_from || '08:00'); const to = j.time_to ? FB.bkk(j.pickup_day, j.time_to) : new Date(from.getTime() + 2 * HOUR); const w = ctx.border.get(j.job_id) || null; const rig = ctx.rig.get(j.job_id) || null;
  if (!ctx.truckTier) ctx.truckTier = (await c.query('SELECT logistics.truck_tier($1) AS t', [x.vehicle.carrier_vehicle_id])).rows[0].t;   // ค่าบริหารตามแบบของรถคันนี้
  const fee = await FP.feeOfJob(c, { ...j, returnTrip:true }, Number(j.system_price), org, ctx.truckTier);
  const p = plan({ free: x.free, deadlines: x.deadlines, booked: ctx.booked, maxDetour: IR.read(j) ? null : x.max, cost: ctx.cost, load: ctx.cfg.load_minutes, unload: ctx.cfg.unload_minutes, swap: Boolean(x.trailer && rig && rig.trailer_by === 'requester'),
    job: { origin: { lat: Number(j.origin_lat), lng: Number(j.origin_lng) }, dest: { lat: Number(j.dest_lat), lng: Number(j.dest_lng) }, km: Number(j.distance_km), min: Number(j.duration_min) || 0, from, to, release_at: w && w.direction === 'import' && w.release_status !== 'released' && w.expected_at ? new Date(w.expected_at) : null, cutoff_at: w && w.cutoff_at ? new Date(w.cutoff_at) : null, price: Number(j.system_price), fee: Number(fee.fee_amount) } });
  const block = DP.blocked(j, {}, { ...ctx.facts, busy: false, permit_ok: !w || w.scope !== 'cross' || ctx.permits.includes(w.border_id) }); if (block) p.why.unshift({ code: block });
  if (w && w.direction === 'import' && w.release_status === 'held') p.why.push({ code: 'held_at_border', label: w.name });
  if (x.trailer && rig && rig.trailer_by === 'carrier') { const m = RG.misfit({ ...j, plan_end_at: p.finish_at }, { container_size: rig.container_size, reefer: rig.reefer, uses_container: rig.uses_container }, { tractor: x.vehicle, trailer: x.trailer, container: rig.uses_container ? { size: rig.container_size, tare_tons: 0, is_reefer: true } : null }); if (m.length) p.why.push({ code: 'rig_incompatible', label: m.map((k) => k.detail).join(' · ') }); }
  if (IR.read(j) && !IR.fits(x.passing,j,x.vehicle,p,RD.estimate)) p.why.push({code:'route_mismatch'});
  p.ok = !p.why.length; return { p, from, fee };
}
async function context(c, org, x, jobs) {
  const ids = jobs.map((j) => j.job_id); const day = new Date(x.free.at.getTime() + 2 * 864e5); const demo = jobs[0] ? jobs[0].requester_org_id : org;
  return { cfg: await FB.settings(c), cost: await costOf(c, org), border: await BD.view(c, ids), rig: await RG.view(c, ids), multi: await MS.view(c, ids), facts: (await DP.facts(c, { requester_org_id: demo }, { start: x.free.at, end: day }, [{ vehicle_id: x.vehicle.carrier_vehicle_id }])).get(x.vehicle.carrier_vehicle_id),
    permits: (await c.query(`SELECT border_id FROM logistics.border_permit WHERE carrier_vehicle_id = $1 AND status = 'verified' AND valid_until >= $2::date`, [x.vehicle.carrier_vehicle_id, FB.ymd(day)])).rows.map((r) => r.border_id),
    booked: (await c.query(`SELECT source_id, lower(period) AS start, upper(period) AS end, CASE WHEN org_id = $2 THEN label ELSE 'งานของผู้ขนส่งรายอื่น' END AS label FROM logistics.resource_booking WHERE resource_key = $1 AND status = 'active' AND upper(period) > $3`, [x.vehicle.key, org, x.free.at])).rows };
}
async function search(c, org, b) {
  const x = await readInput(c, org, b); const last = FB.ymd(new Date(x.free.at.getTime() + x.days * 864e5));
  const jobs = (await c.query(`${JOBS} WHERE j.status = 'open' AND
    (CASE WHEN $4::boolean THEN j.quote->'insuredReturn'->>'status'='verified' AND j.pricing_mode='bidding'
      AND j.requester_org_id IS DISTINCT FROM $1 AND j.quote->'insuredReturn'->>'insurer' <> $1::uuid::text
      ELSE NOT (j.quote ? 'insuredReturn') END)
    AND (j.contract_id IS NULL OR EXISTS (SELECT 1 FROM logistics.rate_contract r WHERE r.contract_id = j.contract_id AND r.carrier_org_id = $1)) AND j.pickup_date BETWEEN $2::date AND $3::date AND NOT EXISTS (SELECT 1 FROM logistics.dispatch_run r WHERE r.job_id = j.job_id AND r.status = 'offering') AND procurement.is_demo_org(j.requester_org_id) = procurement.is_demo_org($1) AND (j.pricing_mode = 'fixed' OR j.bid_closes_at IS NULL OR j.bid_closes_at > now()) ORDER BY j.pickup_date, j.created_at LIMIT 200`, [org, FB.ymd(x.free.at), last, Boolean(b.trip_mode)])).rows;
  const ctx = await context(c, org, x, jobs); const out = [];
  for (const j of jobs) {
    const { p } = await assess(c, org, x, j, ctx); // eslint-disable-line no-await-in-loop
    out.push({ insured: Boolean(IR.read(j)), job_id: j.job_id, job_no: j.job_no, cargo_desc: j.cargo_desc, weight_tons: Number(j.weight_tons), origin_province: j.origin_province, dest_province: j.dest_province, pickup_date: j.pickup_day, pickup_time_from: j.time_from, pickup_time_to: j.time_to, pricing_mode: j.pricing_mode, border: BD.board(ctx.border.get(j.job_id)), rig: RG.board(ctx.rig.get(j.job_id)), multi: MS.board(ctx.multi.get(j.job_id)), ...p });
  }
  if (b.trip_mode && jobs.length) {
    const bids=await c.query("SELECT job_id,price FROM procurement.transport_job_bid WHERE carrier_org_id=$1 AND job_id=ANY($2::uuid[]) AND status='active'",[org,jobs.map(j=>j.job_id)]);
    const mine=new Map(bids.rows.map(r=>[r.job_id,Number(r.price)]));
    for (const row of out) row.bid_price=mine.get(row.job_id)||null;
  }
  const active=[];
  if (b.trip_mode) {
    // Keep withdrawal available when a carrier has moved past an open offer.
    const mine=await c.query(`SELECT j.job_id,j.job_no,j.quote,j.status,b.note,b.price
      FROM procurement.transport_job_bid b JOIN procurement.transport_job j ON j.job_id=b.job_id
      WHERE b.carrier_org_id=$1 AND b.status IN ('active','awarded') AND j.quote ? 'insuredReturn'
        AND j.status IN ('open','assigned') ORDER BY b.updated_at DESC LIMIT 100`,[org]);
    for(const r of mine.rows){
      const offer=IR.offer(r,r);
      if (r.status==='assigned' || offer) active.push({job_id:r.job_id,job_no:r.job_no,price:Number(r.price),status:r.status,expires:offer?.expires});
    }
  }
  const sum = (a, z) => z.gain - a.gain || a.finish_at - z.finish_at; const next = x.deadlines[0] || null; const run = next ? RD.estimate(x.free, next) : null;
  return { active, passing: Boolean(b.trip_mode), now: new Date(), vehicle: { license_plate: x.vehicle.license_plate, body_type: x.vehicle.body_type }, free_at: x.free.at, deadlines: x.deadlines.map((d) => ({ ...d, kind_th: KIND_TH[d.kind] })), empty: { km: run ? run.distance_km : 0, cost: run ? r2(run.distance_km * ctx.cost.cost_per_km) : 0, to: next && next.label }, cost: ctx.cost, estimated: ['ระยะรถเปล่า', 'เวลาเดินทาง', 'ต้นทุน'], fit: out.filter((j) => j.ok).sort(sum), rejected: out.filter((j) => !j.ok).sort((a, z) => z.revenue - a.revenue) };
}
/** ตรวจซ้ำก่อนรับงาน (งานล็อกแล้ว) → ช่วงเวลาใช้รถ · แผนที่พลาดนัดถูกปฏิเสธแม้กำไรสูง */
async function verify(c, org, b, jobId) {
  const x = await readInput(c, org, b); const j = (await c.query(`${JOBS} WHERE j.job_id = $1`, [jobId])).rows[0]; const { p } = await assess(c, org, x, j, await context(c, org, x, [j])); if (!p.ok) throw httpErr(409, 'backhaul_rejected', { why: p.why });
  return { vehicle: x.vehicle, trailer: x.trailer, plan: { start: p.start_at, end: p.finish_at }, result: p };
}

module.exports = { JOBS, context, assess, KIND_TH, plan, costOf, vehicleOf, freeAt, deadlines, search, verify };
