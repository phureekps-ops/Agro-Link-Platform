/**
 * รับงานตามเส้นทาง (Universal Transport SDS V2.0 ช่วง 3 — db/grant_transport_route_ut3.sql)
 *   insert(x)      ฟังก์ชันล้วน: แทรกจุดรับและจุดส่งของงานใหม่ลงในลำดับแวะเดิมให้อ้อมน้อยที่สุด
 *                  ไม่สลับลำดับงานเดิม · ตัดเมื่ออ้อมเกิน บรรทุกเกิน งานเดิมช้าเกิน ถึงปลายทางไม่ทัน หรือไปรับไม่ทัน
 *   fit(c, …)      รถที่บอกเส้นทางไว้และรับงานนี้ได้ (หนึ่งคันหรือทุกคัน)
 *   order(c, …)    ลำดับแวะของคนขับที่มีหลายงานในเที่ยว
 * คนขับกดรับเองทุกงาน ระบบไม่เพิ่มจุดให้เอง
 */
const RD = require('./roadDistance');
const FB = require('./fleetBooking');
const { fail, str } = require('./logisticsCommon');

const MIN = 60e3;
const r1 = (x) => Math.round(x * 10) / 10;
const bad = (field) => fail(400, 'invalid_input', { field });
const TRIP_KEY = (id) => `transport_job:${id}`;

/**
 * x = { nodes: [{ kg, drop, at? }] จุดเดิมตามลำดับ (kg + = ขึ้น, − = ลง), pick, drop: { kg }, km/min: (i, j) ตามดัชนีจุด, idx: { cur, nodes: [], pick, drop, dest },
 *       start: Date, onboard, capacity, maxDetour, maxDelay (นาที), handling (นาที), arriveBy, pickBy, pickFrom }
 * → { ok, extra_km, pick_at, finish_at, late: [นาทีที่จุดเดิมแต่ละจุดช้าลง], seq: [ดัชนีใน nodes | 'pick' | 'drop'] } หรือ { ok: false, why }
 */
function insert(x) {
  const n = x.nodes.length;
  const run = (seq) => {
    let at = x.idx.cur; let t = x.start.getTime(); let km = 0; let kg = x.onboard; let over = kg > x.capacity; const when = {};
    for (const s of seq) {
      const to = s === 'pick' ? x.idx.pick : s === 'drop' ? x.idx.drop : x.idx.nodes[s]; km += x.km(at, to); t += x.min(at, to) * MIN;
      if (s === 'pick' && x.pickFrom && t < x.pickFrom.getTime()) t = x.pickFrom.getTime();
      const node=s==='drop'?x.drop:s==='pick'?null:x.nodes[s];
      if(node?.earliest)t=Math.max(t,node.earliest);
      when[s] = t; t += x.handling * MIN; at = to; kg += s === 'pick' ? x.drop.kg : s === 'drop' ? -x.drop.kg : x.nodes[s].kg; if (kg > x.capacity + 1e-6) over = true;
    }
    if (x.idx.dest !== null) { km += x.km(at, x.idx.dest); t += x.min(at, x.idx.dest) * MIN; }
    return { km, end: t, when, over };
  };
  const base = [...Array(n).keys()]; const was = run(base); let best = null; const why = {};
  for (let i = 0; i <= n; i += 1) {
    for (let k = i; k <= n; k += 1) {
      const seq = [...base.slice(0, i), 'pick', ...base.slice(i, k), 'drop', ...base.slice(k)]; const r = run(seq); const extra = r.km - was.km;
      const outside=seq.some(key=>{
        const node=key==='drop'?x.drop:key==='pick'?null:x.nodes[key];
        return node?.latest && r.when[key]>node.latest;
      });
      const no = outside ? 'delivery_window' : r.over ? 'over_capacity' : extra > x.maxDetour ? 'over_detour' : x.pickBy && r.when.pick > x.pickBy.getTime() ? 'late_pickup'
        : base.some((b) => x.nodes[b].drop && r.when[b] - was.when[b] > x.maxDelay * MIN) ? 'delays_job' : x.arriveBy && r.end > x.arriveBy.getTime() ? 'late_arrival' : null;
      if (no) { why[no] = (why[no] || 0) + 1; continue; } // eslint-disable-line no-continue
      if (!best || extra < best.extra - 1e-6) best = { extra, seq, late: base.map((b) => Math.round((r.when[b] - was.when[b]) / MIN)), pick_at: new Date(r.when.pick), finish_at: new Date(Math.max(...seq.map((s) => r.when[s])) + x.handling * MIN) };
    }
  }
  if (!best) return { ok: false, why: Object.entries(why).sort((a, b) => b[1] - a[1])[0][0] };
  return { ok: true, extra_km: r1(Math.max(0, best.extra)), pick_at: best.pick_at, finish_at: best.finish_at, seq: best.seq, late: best.late };
}

// ---------------------------------------------------------------- เส้นทางที่คนขับบอกไว้
const active = async (c, driverId) => (await c.query('SELECT * FROM logistics.driver_route WHERE driver_id = $1 AND active', [driverId])).rows[0] || null;
const end = (c, driverId) => c.query('UPDATE logistics.driver_route SET active = false, ended_at = now() WHERE driver_id = $1 AND active', [driverId]);
/** { label, lat, lng, depart_at?, arrive_by?, max_detour_km } · ต้องเปิดรับงานอยู่ */
async function save(c, s, org, driverId, b) {
  if (!s.along_open) fail(409, 'route_closed'); const p = (await c.query('SELECT carrier_vehicle_id FROM logistics.driver_presence WHERE driver_id = $1 AND org_id = $2 AND online', [driverId, org])).rows[0]; if (!p) fail(409, 'offline');
  const label = str(b.label); if (label.length < 1 || label.length > 80) bad('label'); const pt = RD.cleanPoint(b); if (!pt || pt.lat < 5 || pt.lat > 21 || pt.lng < 97 || pt.lng > 106) bad('lat');
  const time = (k) => { if (!b[k]) return null; const d = new Date(b[k]); if (Number.isNaN(d.getTime())) bad(k); return d; }; const dep = time('depart_at') || new Date(); if (dep.getTime() < Date.now() - 10 * MIN || dep.getTime() > Date.now() + 24 * 60 * MIN) bad('depart_at');
  const by = time('arrive_by'); if (by && (by.getTime() <= Math.max(dep.getTime(), Date.now()) || by.getTime() > dep.getTime() + 48 * 60 * MIN)) bad('arrive_by'); const km = Number(b.max_detour_km); if (!Number.isInteger(km) || km < 1 || km > 100) bad('max_detour_km');
  await end(c, driverId); await c.query('UPDATE logistics.driver_route SET active = false, ended_at = now() WHERE carrier_vehicle_id = $1 AND active', [p.carrier_vehicle_id]);
  await c.query('INSERT INTO logistics.driver_route (driver_id, carrier_vehicle_id, org_id, label, dest_lat, dest_lng, depart_at, arrive_by, max_detour_km) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [driverId, p.carrier_vehicle_id, org, label, pt.lat, pt.lng, dep, by, km]);
  return { ok: true };
}
/** หมดเวลา: เลยเวลาถึง หรือเกิน 12 ชั่วโมงหลังออก · ปิดรับงานแล้ว · ลบที่จบเกิน 30 วัน */
async function sweep(c) {
  await c.query(`UPDATE logistics.driver_route r SET active = false, ended_at = now() WHERE active AND (COALESCE(arrive_by, depart_at + interval '12 hours') < now() OR NOT EXISTS (SELECT 1 FROM logistics.driver_presence p WHERE p.driver_id = r.driver_id AND p.carrier_vehicle_id = r.carrier_vehicle_id AND p.online))`);
  await c.query(`DELETE FROM logistics.driver_route WHERE NOT active AND ended_at < now() - interval '30 days'`);
}

// ---------------------------------------------------------------- งานในมือและลำดับแวะ
/** จุดที่ยังเหลือของงานที่คนขับทำอยู่ → { nodes: [{ id, job_id, job_no, kind, name, province, lat, lng, kg, drop }], onboard, jobs, trip, shared } */
const bounds=w=>w?{earliest:Date.parse(w.from),latest:Date.parse(w.to)}:{};
async function load(c, driverId) {
  const jobs = (await c.query(`SELECT j.job_id, j.job_no, j.status, j.quote->'delivery_window' AS delivery_window, j.temp_min_c, j.origin_name, j.origin_address, j.origin_province, j.origin_lat::float8 AS olat, j.origin_lng::float8 AS olng, j.dest_name, j.dest_address, j.dest_province, j.dest_lat::float8 AS dlat, j.dest_lng::float8 AS dlng, l.weight_kg::float8 AS kg, l.trip_id, l.share_ok, l.kind, l.pickup_at, j.pickup_override IS NOT NULL AS moved,
        (SELECT json_agg(json_build_object('id', s.stop_id, 'kind', s.kind, 'status', s.status, 'address', s.address, 'province', s.province, 'lat', s.lat::float8, 'lng', s.lng::float8, 'kg', (SELECT sum(x.qty_planned * w.weight_tons / w.quantity) * 1000 FROM logistics.work_stop_lot x JOIN logistics.work_lot w USING (lot_id) WHERE x.stop_id = s.stop_id)) ORDER BY s.seq) FROM logistics.work_stop s WHERE s.job_id = j.job_id) AS stops
      FROM procurement.transport_job j JOIN logistics.local_job l ON l.job_id = j.job_id WHERE j.driver_id = $1 AND j.source_type = 'local' AND j.status IN ('assigned', 'picked_up', 'in_transit') ORDER BY j.assigned_at`, [driverId])).rows;
  const other = (await c.query(`SELECT 1 FROM procurement.transport_job WHERE driver_id = $1 AND source_type <> 'local' AND status IN ('assigned', 'picked_up', 'in_transit') AND (plan_start_at IS NULL OR plan_start_at < now() + interval '2 hours') LIMIT 1`, [driverId])).rowCount > 0;
  let onboard = 0; const nodes = [];
  // งานจองที่ยังไม่ถึงเวลาไม่นับเป็นเที่ยวนี้ (ปฏิทินรถกันเวลาชนให้อยู่แล้ว)
  const now = jobs.filter((j) => j.status !== 'assigned' || j.kind === 'now' || j.pickup_at.getTime() < Date.now() + 60 * MIN);
  for (const j of now) {
    const at = { job_id: j.job_id, job_no: j.job_no }; const up = j.status !== 'assigned';
    if (!up) nodes.push({ ...at, id: `${j.job_id}:p`, kind: 'pickup', ...(j.delivery_window && j.kind==='scheduled'?{earliest:+j.pickup_at}:{}), address: j.origin_address, province: j.origin_province, lat: j.olat, lng: j.olng, kg: j.kg, drop: false }); else onboard += j.kg;
    const list = j.stops ? j.stops.filter((s) => s.kind === 'delivery').map((s) => ({ ...at, id: `${j.job_id}:${s.id}`, done: ['delivered', 'returned'].includes(s.status), kind: 'delivery', address: s.address, province: s.province, lat: s.lat, lng: s.lng, kg: -Number(s.kg || 0), drop: true })) : [{ ...at, id: `${j.job_id}:d`, kind: 'delivery', address: j.dest_address, province: j.dest_province, lat: j.dlat, lng: j.dlng, kg: -j.kg, drop: true, ...bounds(j.delivery_window) }];
    for (const s of list) { if (s.done) onboard += s.kg; else nodes.push(s); }
  }
  const trip = (now.map((j) => j.trip_id).find(Boolean)) || (now[0] && now[0].job_id) || null; let list = nodes;
  if (trip) {
    const o = (await c.query('SELECT stop_order FROM logistics.local_trip WHERE trip_id = $1', [trip])).rows[0];
    if (o) { const pos = new Map(o.stop_order.map((id, i) => [id, i])); list = nodes.map((x, i) => ({ x, k: pos.has(x.id) ? pos.get(x.id) : 1000 + i })).sort((a, b) => a.k - b.k).map((y) => y.x); }
  }
  return { nodes: list, onboard: Math.max(0, r1(onboard)), jobs: now, trip, other, cold: now.some((j) => j.temp_min_c !== null), shared: now.every((j) => j.share_ok), moved: now.some((j) => j.moved) };
}
/** ลำดับแวะที่แสดงให้คนขับ (มีตั้งแต่ 2 งานขึ้นไป) */
async function order(c, driverId) {
  const m = await load(c, driverId); if (new Set(m.nodes.map((x) => x.job_id)).size < 2) return null;
  return m.nodes.map((x) => ({ job_id: x.job_id, job_no: x.job_no, kind: x.kind, address: x.address, province: x.province, lat: x.lat, lng: x.lng }));
}

const est = (pts) => { const memo = new Map(); const get = (i, j) => { const k = i * 100 + j; if (!memo.has(k)) memo.set(k, RD.estimate(pts[i], pts[j])); return memo.get(k); }; return { km: (i, j) => (i === j ? 0 : get(i, j).distance_km), min: (i, j) => (i === j ? 0 : get(i, j).duration_min) }; };
async function real(pts) { const t = await RD.table(pts); const e = est(pts); return { km: (i, j) => (i === j ? 0 : t.km[i][j] ?? e.km(i, j)), min: (i, j) => (i === j ? 0 : t.min[i][j] ?? e.min(i, j)) }; }
/**
 * ประเมินหนึ่งงานกับหนึ่งเส้นทาง · x = แถวของ rows() · j, l = งาน · quick = ใช้ระยะโดยประมาณ (แสดงรายการ)
 * → { extra_km, eta, pickup_km, finish_at, trip, order } หรือ { why }
 */
async function assess(c, s, x, j, l, { quick = false } = {}) {
  if (l.drops > 1) return { why: 'multi_drop' }; const m = await load(c, x.driver_id);
  if (m.other || m.moved) return { why: 'busy' }; if (m.jobs.length >= s.along_max_jobs) return { why: 'too_many_jobs' };
  if (m.jobs.length && (!l.share_ok || !m.shared)) return { why: 'no_sharing' }; if (m.jobs.length && (m.cold || j.temp_min_c !== null)) return { why: 'cold_alone' };
  const pick = { lat: Number(j.origin_lat), lng: Number(j.origin_lng) }; const drop = { lat: Number(j.dest_lat), lng: Number(j.dest_lng) }; const pts = [{ lat: x.lat, lng: x.lng }, ...m.nodes, pick, drop, { lat: x.dest_lat, lng: x.dest_lng }]; const n = m.nodes.length;
  const now = l.kind === 'now' || Boolean(j.backup); const at = j.backup ? new Date(j.backup.pickup_at) : l.pickup_at;
  const input = { nodes: m.nodes, drop: { kg: Number(l.weight_kg), ...bounds(j.quote?.delivery_window) }, idx: { cur: 0, nodes: m.nodes.map((_, i) => i + 1), pick: n + 1, drop: n + 2, dest: n + 3 }, start: new Date(Math.max(Date.now(), x.depart_at.getTime())), onboard: m.onboard, capacity: x.capacity_kg, maxDetour: x.max_detour_km, maxDelay: s.along_max_delay_min, handling: s.handling_minutes,
    arriveBy: x.arrive_by, pickBy: new Date(now ? Date.now() + s.along_max_eta_min * MIN : at.getTime() + 15 * MIN), pickFrom: now ? null : at };
  const rough = insert({ ...input, ...est(pts), maxDetour: quick ? input.maxDetour : input.maxDetour * 1.6 }); if (!rough.ok) return { why: rough.why };
  const d = quick ? est(pts) : await real(pts); const r = quick ? rough : insert({ ...input, ...d }); if (!r.ok) return { why: r.why };
  const late = {}; m.nodes.forEach((x0, i) => { late[x0.job_id] = Math.max(late[x0.job_id] || 0, r.late[i]); });
  return { late, extra_km: r.extra_km, eta: Math.max(1, Math.round((r.pick_at.getTime() - Date.now()) / MIN)), pickup_km: d.km(0, n + 1), finish_at: r.finish_at, trip: m.trip, order: r.seq.map((k) => (k === 'pick' ? `${j.job_id}:p` : k === 'drop' ? `${j.job_id}:d` : m.nodes[k].id)) };
}
/** รถที่บอกเส้นทางไว้ เปิดรับงาน ตำแหน่งยังใหม่ และมีสิทธิรับงานแบบนี้ */
const rows = async (c, s, { cls, service, cold, longest, vehicleId = null, driverId = null, district = null }) => (await c.query(
  `SELECT r.*, p.lat, p.lng, p.radius_km, v.wheel_class, v.capacity_ton::float8 * 1000 AS capacity_kg, r.carrier_vehicle_id AS vehicle_id FROM logistics.driver_route r JOIN logistics.driver_presence p ON p.driver_id = r.driver_id AND p.carrier_vehicle_id = r.carrier_vehicle_id JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = r.carrier_vehicle_id JOIN logistics.hire_check h ON h.carrier_vehicle_id = r.carrier_vehicle_id
    WHERE r.active AND p.online AND ($8::text IS NULL OR $8=ANY(p.pickup_districts)) AND p.located_at > now() - make_interval(mins => $1::int) AND COALESCE(r.arrive_by, r.depart_at + interval '12 hours') > now() AND v.wheel_class = $2 AND $3 = ANY (h.services) AND (NOT $4 OR v.is_refrigerated) AND ($5::int IS NULL OR v.cargo_length_m IS NULL OR v.cargo_length_m * 100 >= $5)
      AND ($6::uuid IS NULL OR r.carrier_vehicle_id = $6) AND ($7::uuid IS NULL OR r.driver_id = $7) AND logistics.hire_block(r.carrier_vehicle_id, r.driver_id) IS NULL LIMIT 200`, [s.stale_minutes, cls, service, cold, longest, vehicleId, driverId, district])).rows;
async function fit(c, s, j, l, { vehicleId = null, limit = 6 } = {}) {
  if (!s.along_open) return []; if (!j.quote.pickup_district) return []; const list = await rows(c, s, { district: j.quote.pickup_district, cls: j.vehicle_class, service: l.service_type, cold: l.service_type === 'cold', longest: l.longest_cm, vehicleId }); const out = [];
  // คัดด้วยระยะประมาณก่อน แล้ววัดระยะถนนเฉพาะคันที่อ้อมน้อย
  const first = []; for (const x of list) { const q = await assess(c, { ...s }, { ...x, max_detour_km: x.max_detour_km * 1.6 }, j, l, { quick: true }); if (!q.why) first.push({ x, q }); } // eslint-disable-line no-await-in-loop
  for (const { x } of first.sort((a, b) => a.q.extra_km - b.q.extra_km).slice(0, limit)) { const r = await assess(c, s, x, j, l); if (!r.why) out.push({ vehicle_id: x.vehicle_id, driver_id: x.driver_id, org_id: x.org_id, lat: x.lat, lng: x.lng, along: r }); } // eslint-disable-line no-await-in-loop
  return out;
}
/** ปฏิทินรถและคนขับว่าง ไม่นับงานในเที่ยวเดียวกัน */
const free = async (c, x, jobId, start) => !(await FB.conflicts(c, { me: x.org_id, vehicleId: x.vehicle_id, driverId: x.driver_id, start, end: x.along.finish_at, kind: 'transport_job', id: jobId, trip: x.along.trip ? TRIP_KEY(x.along.trip) : null })).length;
/** ก่อนล็อกรถ: ผูกงานเข้ากับเที่ยวและเก็บลำดับแวะ */
async function join(c, jobId, b) {
  await c.query('UPDATE logistics.local_job SET trip_id = $2, extra_km = $3, updated_at = now() WHERE job_id = $1', [jobId, b.trip || null, b.extra_km ?? null]);
  if (b.trip) await c.query('UPDATE logistics.local_job SET trip_id = job_id, updated_at = now() WHERE job_id = $1 AND trip_id IS NULL', [b.trip]);   // งานแรกของเที่ยว: ลูกค้าเห็นว่ามีของรายอื่นร่วมรถ
  if (b.trip) await c.query('INSERT INTO logistics.local_trip (trip_id, stop_order) VALUES ($1, $2) ON CONFLICT (trip_id) DO UPDATE SET stop_order = EXCLUDED.stop_order, updated_at = now()', [b.trip, JSON.stringify(b.order)]);
}

/** เวลาถึงของทุกงานในเที่ยวตามลำดับแวะจริง จากตำแหน่งล่าสุด (งานเดียว = ใช้การคำนวณเดิมของงานนั้น) */
async function updateEta(c, s, driverId, pt) {
  const m = await load(c, driverId); if (new Set(m.nodes.map((x) => x.job_id)).size < 2) return; let min = 0; let at = pt; const last = {};
  for (const [i, x] of m.nodes.entries()) {
    min += Number(RD.estimate(at, x).duration_min) + (i ? s.handling_minutes : 0); if(x.earliest) min=Math.max(min,(x.earliest-Date.now())/MIN); at = x; const id = x.id.slice(37);
    if (x.kind === 'pickup') await c.query('UPDATE logistics.local_job SET pickup_eta_at = now() + make_interval(mins => $2::int) WHERE job_id = $1', [x.job_id, Math.round(min)]); // eslint-disable-line no-await-in-loop
    else { last[x.job_id] = Math.round(min); if (id !== 'd') await c.query('UPDATE logistics.work_stop SET eta_at = now() + make_interval(mins => $2::int) WHERE stop_id = $1', [id, Math.round(min)]); } // eslint-disable-line no-await-in-loop
  }
  for (const [id, k] of Object.entries(last)) await c.query(`UPDATE procurement.transport_job SET eta_at = now() + make_interval(mins => $2::int) WHERE job_id = $1 AND status = 'in_transit'`, [id, k]); // eslint-disable-line no-await-in-loop
}

module.exports = { updateEta, TRIP_KEY, insert, active, end, save, sweep, load, order, assess, rows, fit, free, join };
