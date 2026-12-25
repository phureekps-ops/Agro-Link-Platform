/**
 * เรียกรถในพื้นที่ (Universal Transport SDS V2.0 ช่วง 2 — db/grant_transport_local_ut2.sql)
 *   quote / book      ราคา = ค่าเริ่มต้น + max(0, ระยะถนน − กม.ที่รวมแล้ว) × ต่อ กม. + บริการเสริม · ล็อกราคาในใบเสนอ อัตราใหม่ไม่กระทบ
 *   start / step      หารถที่เปิดรับงานใกล้จุดรับ ขยายรัศมีทีละขั้น · เรียกจาก lib/dispatch.js (ข้อเสนอ การตอบรับ และการล็อกรถใช้ของเดิม)
 *   offers / take     สิ่งที่คนขับเห็นและกดรับ · checkDelivery = รหัสรับของ 4 หลัก หรือรูป/ลายเซ็น
 * งานอยู่ใน procurement.transport_job (source_type = 'local') — ปฏิทินรถ ค่าธรรมเนียม ส่วนแบ่ง เหตุขัดข้อง และการเงินใช้ของเดิม
 * AgroLink ไม่ถือเงิน: ลูกค้าจ่ายตรงให้ผู้ขนส่ง
 */
const crypto = require('crypto');
const RD = require('./roadDistance');
const OD = require('./onDemand');
const FB = require('./fleetBooking');
const FP = require('./freightPricing');
const NT = require('./workNotify');
const { TH_PROVINCE_NAME } = require('./thProvinces');
const { UUID_RE, fail, str, isDate } = require('./logisticsCommon');

const KIND_TH = { document: 'เอกสาร', parcel: 'พัสดุ', food: 'อาหาร', farm: 'ผลผลิตเกษตร', goods: 'สินค้าทั่วไป' };
const CARGO_OF = { farm: 'rice_produce', document: 'other', parcel: 'other', food: 'other', goods: 'other' };
const BIG = ['6w', '10w', 'trailer'];
const CODE_OF = Object.fromEntries(Object.entries(TH_PROVINCE_NAME).map(([k, v]) => [v, k]));
const MAX_OPEN = 10; const LEAD_MIN = 10;
const n = (v) => (v === null || v === undefined ? null : Number(v));
const baht = (s) => Math.round(s) / 100;
const bad = (field, extra) => fail(400, 'invalid_input', { field, ...extra });
const isLocal = (j) => Boolean(j) && j.source_type === 'local';
const kmAir = (a, b) => { const r = Math.PI / 180; const h = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };
const reqOf = (j) => ({ org: j.requester_org_id, farmer: j.requester_farmer_id });
const PATH = '/local-delivery.html'; const DRIVER = '/driver-work.html';
const DP = () => require('./dispatch'); // eslint-disable-line global-require

let has = false;
/** ตารางของช่วงนี้มีแล้วหรือยัง (push ก่อนรัน SQL = ส่วนเดิมทำงานปกติ) */
async function ready(c) { if (!has) has = (await c.query(`SELECT to_regclass('logistics.local_job') IS NOT NULL AS ok`)).rows[0].ok; return has; }
const needReady = async (c) => { if (!(await ready(c))) fail(409, 'booking_closed'); };
const row = async (c, id, lock) => (await c.query(`SELECT * FROM logistics.local_job WHERE job_id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
const log = (c, id, action, detail = {}, actor = 'system') => c.query(`INSERT INTO logistics.dispatch_log (job_id, action, tier, detail, actor) VALUES ($1, $2, 'nearby', $3, $4)`, [id, action, JSON.stringify(detail), actor]);

// ---------------------------------------------------------------- ราคา
/** บริการของรถแต่ละประเภทในงานนี้ — ระบบเลือกให้ ลูกค้าไม่ต้องรู้จักชื่อบริการ */
const serviceOf = (cls, x) => (x.temp_min_c !== null ? 'cold' : x.origin.province !== x.destination.province ? 'interprovincial' : BIG.includes(cls) ? 'heavy' : ['document', 'parcel', 'food'].includes(x.cargo_kind) ? 'express' : 'local');
/** อัตราที่เฉพาะที่สุด: จังหวัดนี้ก่อนทุกจังหวัด · บริการนี้ก่อนทุกบริการ · ช่วงเวลานี้ก่อนทั้งวัน · ของเย็นต้องมีอัตราของตัวเอง */
const findRate = async (c, { province, cls, service, at }) => (await c.query(
  `SELECT * FROM logistics.local_rate WHERE active AND wheel_class = $1 AND effective_from <= ${OD.TODAY} AND (province_code IS NULL OR province_code = $2) AND (service_type = $3 OR (service_type IS NULL AND $3 <> 'cold'))
      AND (time_from IS NULL OR CASE WHEN time_from < time_to THEN $4::time >= time_from AND $4::time < time_to ELSE $4::time >= time_from OR $4::time < time_to END)
    ORDER BY (province_code IS NOT NULL) DESC, (service_type IS NOT NULL) DESC, (time_from IS NOT NULL) DESC, effective_from DESC, created_at DESC LIMIT 1`,
  [cls, province, service, new Date(at.getTime() + 7 * 3600e3).toISOString().slice(11, 16)],
)).rows[0] || null;
/** คิดเป็นสตางค์จำนวนเต็ม แล้วปัดยอดรวมเป็นบาท (จ่ายเงินสดได้) */
function price(r, km, { help = false } = {}) {
  const extraKm = Math.max(0, Math.round(km * 100) - Math.round(Number(r.included_km) * 100)); const dist = Math.round(extraKm * r.per_km_satang / 100); const add = help ? r.help_satang || 0 : 0;
  const raw = r.base_satang + dist + add; const total = Math.max(100, Math.round(raw / 100) * 100);
  return { rate_id: r.rate_id, base_price: baht(r.base_satang), included_km: Number(r.included_km), per_km: baht(r.per_km_satang), distance_charge: baht(dist), surcharges: help ? [{ code: 'help_load', name_th: 'คนขับช่วยยกของ', unit: 'per_trip', rate: baht(add), qty: 1, amount: baht(add) }] : [],
    surcharge_total: baht(add), rounding: baht(total - raw), freight_price: baht(total), wait_free_min: r.wait_free_min, wait_per_15: r.wait_satang === null ? null : baht(r.wait_satang) };
}
function readTrip(b, s) {
  const place = (p, k) => { const pt = RD.cleanPoint(p); if (!pt) bad(`${k}.lat`); const province = str(p.province); if (!CODE_OF[province]) bad(`${k}.province`); return { ...pt, province }; };
  const origin = place(b.origin || {}, 'origin'); const destination = place(b.destination || {}, 'destination');
  const num = (k, lo, hi, need) => { const v = str(b[k]); if (v === '') { if (need) bad(k); return null; } const x = Number(v); if (!(x >= lo && x <= hi)) bad(k); return x; };
  const cargo_kind = str(b.cargo_kind); if (!KIND_TH[cargo_kind]) bad('cargo_kind');
  const temp_min_c = num('temp_min_c', -40, 40); const temp_max_c = num('temp_max_c', -40, 40); if ((temp_min_c === null) !== (temp_max_c === null) || temp_min_c > temp_max_c) bad('temp_min_c');
  const kind = str(b.kind); if (!['now', 'scheduled'].includes(kind)) bad('kind');
  return { origin, destination, cargo_kind, kind, pickup_at: readTime(kind, b.pickup_at, s).toISOString(), weight_kg: Math.round(num('weight_kg', 0.01, 60000, true) * 100) / 100, pieces: num('pieces', 1, 1e5), longest_cm: num('longest_cm', 1, 3000), volume_cbm: num('volume_cbm', 0.01, 200), temp_min_c, temp_max_c, help_load: b.help_load === true };
}
function readTime(kind, v, s) {
  if (kind === 'now') return new Date();
  const at = new Date(v); if (Number.isNaN(at.getTime()) || at.getTime() < Date.now() + 30 * 60e3 || at.getTime() > Date.now() + s.schedule_max_days * 864e5) bad('pickup_at', { min_minutes: 30, max_days: s.schedule_max_days }); return at;
}
async function assertOpen(c, province) {
  await needReady(c); const s = await OD.setting(c); if (!s.booking_open) fail(409, 'booking_closed');
  if (province && !(await OD.provinces(c)).includes(CODE_OF[province])) fail(409, 'province_closed'); return s;
}
/** รถที่เปิดรับงานและมีสิทธิรับงานนี้รอบจุดรับ · x = { origin, longest_cm, cold } */
async function around(c, s, { origin: o, cls, service, longest_cm = null, cold = false, km }) {
  const dLat = km / 110.5; const dLng = km / (111 * Math.cos(o.lat * Math.PI / 180));
  return (await c.query(
    `WITH p AS MATERIALIZED (SELECT p.*, v.wheel_class FROM logistics.driver_presence p JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = p.carrier_vehicle_id JOIN logistics.hire_check h ON h.carrier_vehicle_id = p.carrier_vehicle_id
        WHERE p.online AND p.located_at > now() - make_interval(mins => $1::int) AND p.lat BETWEEN $2 AND $3 AND p.lng BETWEEN $4 AND $5 AND v.wheel_class = ANY($6::text[]) AND ($7::text IS NULL OR $7 = ANY (h.services))
          AND (NOT $8 OR v.is_refrigerated) AND ($9::int IS NULL OR v.cargo_length_m IS NULL OR v.cargo_length_m * 100 >= $9))
     SELECT carrier_vehicle_id AS vehicle_id, driver_id, org_id, lat, lng, radius_km, wheel_class FROM p WHERE logistics.hire_block(carrier_vehicle_id, driver_id) IS NULL LIMIT 300`,
    [s.stale_minutes, o.lat - dLat, o.lat + dLat, o.lng - dLng, o.lng + dLng, cls, service, cold, longest_cm],
  )).rows.map((x) => ({ ...x, km: kmAir(x, o) })).filter((x) => x.km <= Math.min(km, x.radius_km)).sort((a, b) => a.km - b.km);
}
async function quote(c, me, b) {
  const s = await assertOpen(c, str(b.origin && b.origin.province)); const x = readTrip(b, s);
  const road = await RD.route(c, x.origin, x.destination); if (!(road.distance_km > 0)) fail(409, 'same_place'); if (road.source === 'estimate' && s.require_road) fail(409, 'road_distance_unavailable');
  const at = new Date(x.pickup_at); const classes = []; const near = await around(c, s, { origin: x.origin, cls: OD.CLASSES, service: null, km: Math.max(...s.search_steps) });
  for (const r of (await OD.rules(c)).filter((k) => k.open)) {
    const cls = r.wheel_class; const service = serviceOf(cls, x); const rate = await findRate(c, { province: CODE_OF[x.origin.province], cls, service, at }); // eslint-disable-line no-await-in-loop
    if (!rate) continue; // eslint-disable-line no-continue
    const why = x.weight_kg > Number(rate.max_kg) ? 'too_heavy' : rate.max_long_cm && x.longest_cm > rate.max_long_cm ? 'too_long' : rate.max_cbm && x.volume_cbm > Number(rate.max_cbm) ? 'too_big' : x.help_load && rate.help_satang === null ? 'no_help' : null;
    const cars = near.filter((k) => k.wheel_class === cls); const eta = cars.length ? Math.max(1, Math.round(RD.estimate(cars[0], x.origin).duration_min)) : null;
    classes.push({ code: cls, name: OD.CLASS_TH[cls], service_type: service, service_th: OD.SERVICES[service], why, max_kg: Number(rate.max_kg), nearby: x.kind === 'now' ? cars.length : null, eta_min: x.kind === 'now' ? eta : null, ...(why ? {} : price(rate, road.distance_km, { help: x.help_load })) });
  }
  const ok = classes.filter((k) => !k.why).sort((a, z) => a.freight_price - z.freight_price); const pick = ok.find((k) => k.nearby) || ok[0] || null;
  if (!ok.length) return { quote_id: null, route: road, classes, recommended: null };
  await c.query(`DELETE FROM logistics.local_quote WHERE requester_type = $1 AND requester_id = $2 AND job_id IS NULL AND expires_at < now() - interval '1 day'`, [me.type, me.id]);
  const q = (await c.query('INSERT INTO logistics.local_quote (requester_type, requester_id, data, expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4::int)) RETURNING quote_id, expires_at', [me.type, me.id, JSON.stringify({ trip: x, route: road, classes: ok }), s.quote_minutes])).rows[0];
  return { ...q, route: road, classes, recommended: pick.code, kind: x.kind, pickup_at: x.pickup_at };
}
/** ยืนยันเรียกรถจากใบเสนอราคา · TJ = { parseJob, insertJob } ของ routes/transportJobs.js · กดซ้ำด้วยใบเดิม = งานเดิม */
async function book(c, me, b, { parseJob, insertJob, saveFiles, files }) {
  await needReady(c); if (!UUID_RE.test(str(b.quote_id))) fail(404, 'quote_not_found');
  const q = (await c.query('SELECT * FROM logistics.local_quote WHERE quote_id = $1 AND requester_type = $2 AND requester_id = $3 FOR UPDATE', [b.quote_id, me.type, me.id])).rows[0] || fail(404, 'quote_not_found');
  if (q.job_id) return { ...(await c.query('SELECT job_id, job_no, track_token FROM procurement.transport_job WHERE job_id = $1', [q.job_id])).rows[0], already: true };
  if (q.expires_at.getTime() <= Date.now()) fail(409, 'quote_expired');
  const { trip: x, route: road, classes } = q.data; const s = await assertOpen(c, x.origin.province); const k = classes.find((y) => y.code === str(b.wheel_class)) || bad('wheel_class');
  if (!(await OD.rules(c)).some((r) => r.wheel_class === k.code && r.open)) fail(409, 'class_not_open');
  if (b.accept_terms !== true) fail(400, 'terms_required');
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('local:' || $1, 0))`, [me.id]);
  if ((await c.query(`SELECT count(*)::int AS k FROM procurement.transport_job WHERE source_type = 'local' AND status = 'open' AND ${me.col} = $1`, [me.id])).rows[0].k >= MAX_OPEN) fail(409, 'too_many_open', { max: MAX_OPEN });
  const at = x.kind === 'now' ? new Date() : new Date(x.pickup_at); if (x.kind === 'scheduled' && at.getTime() < Date.now() + LEAD_MIN * 60e3) fail(409, 'quote_expired');
  const p = parseJob({ cargo_type: CARGO_OF[x.cargo_kind], cargo_desc: b.cargo_desc, weight_tons: Math.max(0.001, x.weight_kg / 1000), volume_cbm: x.volume_cbm, quantity: x.pieces, quantity_unit: x.pieces ? 'ชิ้น' : null, temp_min_c: x.temp_min_c, temp_max_c: x.temp_max_c, vehicle_class: 'pickup',
    origin: { ...(b.origin || {}), ...x.origin }, destination: { ...(b.destination || {}), ...x.destination }, pickup_date: FB.ymd(at), pickup_time_from: new Date(at.getTime() + 7 * 3600e3).toISOString().slice(11, 16), requirements: b.requirements, payer: b.payer, payment_method: b.payment_method, pricing_mode: 'fixed' });
  const until = x.kind === 'now' ? new Date(Date.now() + s.search_minutes * 60e3) : at;
  const r = await insertJob(c, me, { ...p, weight: Math.max(0.001, x.weight_kg / 1000), vc: k.code, road, local: {
    quote: { ...k, vehicle_class: k.code, vehicle_name: k.name, distance_km: road.distance_km },
    row: { kind: x.kind, service_type: k.service_type, cargo_kind: x.cargo_kind, weight_kg: x.weight_kg, pieces: x.pieces, longest_cm: x.longest_cm, help_load: x.help_load, rate_id: k.rate_id, pickup_at: at, search_at: x.kind === 'now' ? new Date() : new Date(at.getTime() - s.schedule_lead_minutes * 60e3), search_until: until } } }, { type: 'local', ref: null });
  await c.query('UPDATE logistics.local_quote SET job_id = $2 WHERE quote_id = $1', [q.quote_id, r.job_id]); if (files.length) await saveFiles(c, 'local_job', r.job_id, files, me.actor);
  return r;
}
async function save(c, jobId, r) {
  await c.query(`INSERT INTO logistics.local_job (job_id, kind, service_type, cargo_kind, weight_kg, pieces, longest_cm, help_load, rate_id, pickup_at, search_at, search_until, delivery_pin) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [jobId, r.kind, r.service_type, r.cargo_kind, r.weight_kg, r.pieces, r.longest_cm, r.help_load, r.rate_id, r.pickup_at, r.search_at, r.search_until, String(crypto.randomInt(10000)).padStart(4, '0')]);
}

// ---------------------------------------------------------------- หารถใกล้จุดรับ
/** ช่วงเวลาที่จองรถ: ไปรับ + ขึ้นของ + ขับ + ลงของ */
function planFor(j, l, s, etaMin) {
  const start = j.backup ? new Date(j.backup.pickup_at) : l.kind === 'now' ? new Date() : l.pickup_at;
  return { start, end: new Date(start.getTime() + ((l.kind === 'now' && !j.backup ? etaMin : 0) + 2 * s.handling_minutes + Math.max(5, Number(j.duration_min) || 60)) * 60e3) };
}
/** เริ่มหารถ (งานล็อกแล้ว) · จองล่วงหน้ายังไม่ถึงเวลา = รอ แต่คนขับในพื้นที่กดรับจากรายการได้ */
async function start(c, j, { actor = 'system' } = {}) {
  const l = await row(c, j.job_id, true); if (!l) return null;
  if (!j.backup && l.kind === 'scheduled' && l.search_at.getTime() > Date.now()) { await c.query(`UPDATE logistics.local_job SET state = 'waiting', updated_at = now() WHERE job_id = $1`, [j.job_id]); return null; }
  const s = await OD.setting(c);
  await openRun(c, j, planFor(j, l, s, 30));
  await c.query(`UPDATE logistics.local_job SET state = 'searching', radius_km = $2, search_until = CASE WHEN $3::boolean OR kind = 'now' THEN now() + make_interval(mins => $4::int) ELSE GREATEST(pickup_at, now() + interval '5 minutes') END, updated_at = now() WHERE job_id = $1`, [j.job_id, s.search_steps[0], Boolean(j.backup), s.search_minutes]);
  await log(c, j.job_id, 'started', { backup_no: j.backup ? j.backup.backup_no : undefined }, actor);
  return DP().step(c, j);
}
const openRun = (c, j, plan) => c.query(
  `INSERT INTO logistics.dispatch_run (job_id, tier, plan_start_at, plan_end_at, backup_id) VALUES ($1, 'nearby', $2, $3, $4)
   ON CONFLICT (job_id) DO UPDATE SET status = 'offering', backup_id = EXCLUDED.backup_id, tier = 'nearby', round = 0, resume_tier = NULL, profile_id = NULL, plan_start_at = EXCLUDED.plan_start_at, plan_end_at = EXCLUDED.plan_end_at, started_at = clock_timestamp(), board_at = NULL, closed_at = NULL, closed_reason = NULL, updated_at = now()`,
  [j.job_id, plan.start.toISOString(), plan.end.toISOString(), j.backup ? j.backup.backup_id : null]);
/** รถที่เสนอได้ เรียงแล้ว · why = เหตุผลที่เสนอไม่ได้ */
async function candidates(c, j, l, s, run, vehicleId = null) {
  const origin = { lat: Number(j.origin_lat), lng: Number(j.origin_lng) }; const plan = planFor(j, l, s, 30); const D = DP();
  const list = (await around(c, s, { origin, cls: [j.vehicle_class], service: l.service_type, longest_cm: l.longest_cm, cold: l.service_type === 'cold', km: Math.max(...s.search_steps) })).filter((x) => !vehicleId || x.vehicle_id === vehicleId);
  if (!list.length) return { plan, ok: [] };
  const F = await D.facts(c, j, plan, list); const P = await D.profileFor(c, j.cargo_type);
  // ปฏิเสธแล้ว = ไม่ถามซ้ำ · ไม่ทันตอบ = ถามซ้ำได้อีกครั้งหลังเว้น 2 นาที
  const past = new Map((await c.query(`SELECT resource_key, bool_or(status = 'declined') AS no, count(*) FILTER (WHERE status = 'expired')::int AS missed, max(responded_at) > now() - interval '2 minutes' AS recent FROM logistics.dispatch_offer WHERE job_id = $1 AND offered_at >= $2 GROUP BY 1`, [j.job_id, run ? run.started_at : new Date()])).rows.map((r) => [r.resource_key, r]));
  const ok = [];
  for (const x of list) {
    const v = F.get(x.vehicle_id); const h = v && past.get(v.key); if (D.blocked(j, x, v) || (h && (h.no || h.missed > 1 || h.recent))) continue; // eslint-disable-line no-continue
    ok.push({ ...x, v, history: D.score(j, { route: 1 }, v, P.weights).parts.history, key: v.key, license_plate: v.license_plate });
  }
  return { plan, ok };
}
/** หนึ่งรอบ: วงในสุดที่มีรถก่อน → เรียงตามเวลาถึงจริงและประวัติ → เสนอพร้อมกันตามจำนวนที่ตั้ง · ครบเวลาแล้วไม่มีรถ = แจ้งลูกค้า */
async function step(c, j, run, { makeOffer, toBoard }) {
  const l = await row(c, j.job_id, true); const s = await OD.setting(c); if (!l) return run;
  if (l.search_until.getTime() <= Date.now()) {
    if (j.backup) { await toBoard(c, j, { detail: { why: 'no_nearby' } }); return { ...run, status: 'board' }; }
    await c.query(`UPDATE logistics.dispatch_run SET status = 'closed', closed_at = now(), closed_reason = 'no_driver', updated_at = now() WHERE job_id = $1`, [j.job_id]);
    await c.query(`UPDATE logistics.local_job SET state = 'no_driver', updated_at = now() WHERE job_id = $1`, [j.job_id]); await log(c, j.job_id, 'no_driver', { radius_km: l.radius_km });
    await NT.add(c, reqOf(j), { kind: 'transport_job', id: j.job_id }, `${j.job_no}: ยังไม่มีรถว่างใกล้จุดรับ`, 'หาใหม่ เปลี่ยนเวลา หรือยกเลิกได้ ไม่มีค่าใช้จ่าย', PATH);
    return { ...run, status: 'closed' };
  }
  const { ok } = await candidates(c, j, l, s, run); const steps = [...s.search_steps].sort((a, b) => a - b); const near = steps.find((km) => ok.some((x) => x.km <= km)) || null;
  // ไม่มีรถในวงนี้: ขยายวงให้ลูกค้าเห็นว่าหาไกลแค่ไหนแล้ว และรอรถที่เพิ่งเปิดรับงาน
  if (!near) { await c.query('UPDATE logistics.dispatch_run SET updated_at = now() WHERE job_id = $1', [j.job_id]); await c.query('UPDATE logistics.local_job SET radius_km = $2, updated_at = now() WHERE job_id = $1 AND radius_km IS DISTINCT FROM $2', [j.job_id, steps[steps.length - 1]]); return run; }
  const origin = { lat: Number(j.origin_lat), lng: Number(j.origin_lng) }; const picks = [];
  for (const x of ok.filter((k) => k.km <= near).slice(0, Math.max(6, s.offer_batch))) { const r = await RD.route(c, x, origin); picks.push({ ...x, road_km: r.distance_km, eta: Math.max(1, Math.round(r.duration_min)) }); } // eslint-disable-line no-await-in-loop
  const total = (x) => Math.round((75 * Math.max(0, 1 - x.eta / 60) + 0.25 * x.history) * 10) / 10; picks.sort((a, b) => total(b) - total(a) || a.km - b.km);
  const go = []; for (const x of picks) { if (go.length >= s.offer_batch) break; const plan = planFor(j, l, s, x.eta); if (!(await FB.conflicts(c, { me: x.org_id, vehicleId: x.vehicle_id, driverId: x.driver_id, start: plan.start, end: plan.end, kind: 'transport_job', id: j.job_id })).length) go.push(x); } // eslint-disable-line no-await-in-loop
  if (!go.length) { await c.query('UPDATE logistics.dispatch_run SET updated_at = now() WHERE job_id = $1', [j.job_id]); return run; }
  const plan = planFor(j, l, s, Math.max(...go.map((x) => x.eta))); const round = Math.min(run.round + 1, 30000);
  await c.query(`UPDATE logistics.dispatch_run SET tier = 'nearby', round = $2, plan_start_at = $3, plan_end_at = $4, updated_at = now() WHERE job_id = $1`, [j.job_id, round, plan.start.toISOString(), plan.end.toISOString()]);
  await c.query(`UPDATE logistics.local_job SET state = 'searching', radius_km = $2, updated_at = now() WHERE job_id = $1`, [j.job_id, near]);
  for (const x of go) await makeOffer(c, j, offerRow(x, round, s.offer_seconds, total(x))); // eslint-disable-line no-await-in-loop
  return { ...run, round };
}
const offerRow = (x, round, seconds, score) => ({ tier: 'nearby', round, seconds, x: { ...x, score, parts: { eta_min: x.eta, pickup_km: x.road_km, history: x.history }, why: `ห่างจุดรับ ${x.road_km.toLocaleString('th-TH')} กม. ประมาณ ${x.eta} นาที` } });
/** ก่อนตอบรับ: ต้องระบุคนขับที่ยังมีสิทธิรับจ้าง */
async function beforeAccept(c, o, driverId) {
  const d = driverId || o.driver_id; if (!d) fail(400, 'driver_required');
  const why = (await c.query('SELECT logistics.hire_block($1, $2) AS w', [o.carrier_vehicle_id, d])).rows[0].w; if (why) fail(409, 'not_ready', { reason: why });
}
async function accepted(c, j, o, { plate, driver }) {
  const eta = Number(o.breakdown && o.breakdown.eta_min) || null;
  await c.query(`UPDATE logistics.local_job SET state = 'found', pickup_eta_at = CASE WHEN kind = 'now' OR $3 THEN CASE WHEN $2::int IS NULL THEN NULL ELSE now() + make_interval(mins => $2::int) END ELSE pickup_at END, updated_at = now() WHERE job_id = $1`, [j.job_id, eta, Boolean(j.backup)]);
  if (!j.backup) await NT.add(c, reqOf(j), { kind: 'transport_job', id: j.job_id }, `${j.job_no}: ได้รถแล้ว ${plate}`, `คนขับ ${driver ? driver.full_name.split(/\s+/)[0] : ''}${eta ? ` · ถึงจุดรับประมาณ ${eta} นาที` : ''}`, PATH);
}
/** งานจองล่วงหน้าที่ถึงเวลาหารถ + งานที่ไม่มีรถนานเกิน 1 วัน = ปิดให้ (เปิดธุรกรรมเอง) */
async function tick(c) {
  if (!(await ready(c))) return 0; const D = DP();
  const due = (await c.query(`SELECT l.job_id, l.state FROM logistics.local_job l JOIN procurement.transport_job j ON j.job_id = l.job_id WHERE j.status = 'open' AND ((l.state = 'waiting' AND l.search_at <= now()) OR (l.state = 'no_driver' AND l.updated_at < now() - interval '1 day')) ORDER BY l.search_at LIMIT 100`)).rows;
  for (const x of due) {
    await c.query('BEGIN'); // eslint-disable-line no-await-in-loop
    try {
      if (x.state === 'waiting') await D.start(c, x.job_id); // eslint-disable-line no-await-in-loop
      else if ((await c.query(`UPDATE procurement.transport_job SET status = 'cancelled', cancel_reason = 'ไม่มีรถว่างใกล้จุดรับ', cancelled_at = now(), cancelled_by = 'system', updated_at = now() WHERE job_id = $1 AND status = 'open'`, [x.job_id])).rowCount) await c.query(`INSERT INTO procurement.transport_job_event (job_id, status, note, actor) VALUES ($1, 'cancelled', 'ไม่มีรถว่างใกล้จุดรับ', 'system')`, [x.job_id]); // eslint-disable-line no-await-in-loop
      await c.query('COMMIT'); // eslint-disable-line no-await-in-loop
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); console.error('[local] tick failed', x.job_id, e.message); } // eslint-disable-line no-await-in-loop
  }
  await c.query(`DELETE FROM logistics.local_quote WHERE job_id IS NULL AND created_at < now() - interval '7 days'`);
  return due.length;
}
/** ลูกค้าหารถใหม่ (หลังไม่มีรถ หรือเปลี่ยนเวลางานจองที่ยังไม่มีผู้รับ) · ราคาตามใบเดิม */
async function retry(c, j, b, actor) {
  if (!isLocal(j)) fail(404, 'job_not_found'); if (j.status !== 'open') fail(409, 'job_not_open'); const l = await row(c, j.job_id, true); const s = await assertOpen(c, j.origin_province);
  if (l.state === 'searching') fail(409, 'still_searching'); const kind = str(b.kind); if (!['now', 'scheduled'].includes(kind)) bad('kind'); const at = readTime(kind, b.pickup_at, s);
  await c.query('UPDATE procurement.transport_job SET pickup_date = $2, pickup_time_from = $3, pickup_time_to = NULL, updated_at = now() WHERE job_id = $1', [j.job_id, FB.ymd(at), new Date(at.getTime() + 7 * 3600e3).toISOString().slice(11, 16)]);
  await c.query(`UPDATE logistics.local_job SET kind = $2, pickup_at = $3, search_at = $4, search_until = $5, state = 'waiting', radius_km = NULL, updated_at = now() WHERE job_id = $1`, [j.job_id, kind, at, kind === 'now' ? new Date() : new Date(at.getTime() - s.schedule_lead_minutes * 60e3), kind === 'now' ? new Date(Date.now() + s.search_minutes * 60e3) : at]);
  await DP().start(c, j.job_id, { actor }); return { ok: true };
}

// ---------------------------------------------------------------- คนขับ
/** ก่อนรับงานเห็นแค่บริเวณ (พิกัดปัด ~1 กม.) · ที่อยู่ ชื่อ เบอร์ เห็นหลังรับ */
const rough = (lat, lng) => ({ lat: Math.round(Number(lat) * 100) / 100, lng: Math.round(Number(lng) * 100) / 100 });
const card = (j, l) => ({ job_id: j.job_id, job_no: j.job_no, kind: l.kind, service_th: OD.SERVICES[l.service_type], cargo: `${KIND_TH[l.cargo_kind]} · ${j.cargo_desc}`, weight_kg: Number(l.weight_kg), pieces: l.pieces, longest_cm: l.longest_cm, help_load: l.help_load, temp_min_c: n(j.temp_min_c), temp_max_c: n(j.temp_max_c), pickup_at: l.pickup_at,
  trip_km: Number(j.distance_km), trip_min: Math.round(Number(j.duration_min) || 0), origin: { province: j.origin_province, ...rough(j.origin_lat, j.origin_lng) }, destination: { province: j.dest_province, ...rough(j.dest_lat, j.dest_lng) }, requirements: j.requirements, payer: j.payer, payment_method: j.payment_method,
  wait_free_min: j.quote.wait_free_min, wait_per_15: j.quote.wait_per_15 });
async function money(c, j, amount, org, vehicleId) {
  const tier = (await c.query('SELECT logistics.truck_tier($1) AS t', [vehicleId])).rows[0].t; const f = await FP.feeOfJob(c, j, amount, org, tier); return { price: amount, fee_percent: f.fee_percent, fee_amount: f.fee_amount, net: Math.round((amount - f.fee_amount) * 100) / 100 };
}
async function driverView(c, org, driverId) {
  if (!(await ready(c))) return null; const s = await OD.setting(c);
  const rows = (await c.query(`SELECT f.offer_id, f.expires_at, f.price AS offer_price, f.breakdown, f.carrier_vehicle_id AS offer_vehicle, row_to_json(l) AS l, j.* FROM logistics.dispatch_offer f JOIN logistics.local_job l ON l.job_id = f.job_id JOIN procurement.transport_job j ON j.job_id = f.job_id
      WHERE f.driver_id = $1 AND f.org_id = $2 AND f.status = 'offered' AND f.tier = 'nearby' AND f.expires_at > now() ORDER BY f.expires_at`, [driverId, org])).rows;
  const offers = []; for (const r of rows) offers.push({ offer_id: r.offer_id, seconds_left: Math.max(0, Math.round((r.expires_at.getTime() - Date.now()) / 1000)), pickup_km: r.breakdown.pickup_km, eta_min: r.breakdown.eta_min, ...card(r, r.l), ...(await money(c, r, Number(r.offer_price), org, r.offer_vehicle)) }); // eslint-disable-line no-await-in-loop
  const p = (await c.query('SELECT p.*, v.wheel_class, v.is_refrigerated FROM logistics.driver_presence p JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = p.carrier_vehicle_id WHERE p.driver_id = $1 AND p.online AND p.lat IS NOT NULL', [driverId])).rows[0]; const upcoming = [];
  if (p && s.booking_open) {
    for (const r of (await c.query(
      `SELECT row_to_json(l) AS l, j.* FROM logistics.local_job l JOIN procurement.transport_job j ON j.job_id = l.job_id JOIN logistics.hire_check h ON h.carrier_vehicle_id = $1 WHERE j.status = 'open' AND l.kind = 'scheduled' AND l.state IN ('waiting', 'searching') AND l.pickup_at > now() + interval '10 minutes' AND j.vehicle_class = $2 AND l.service_type = ANY (h.services)
          AND procurement.is_demo_org(j.requester_org_id) = procurement.is_demo_org($3) AND NOT EXISTS (SELECT 1 FROM logistics.dispatch_offer f WHERE f.job_id = j.job_id AND f.driver_id = $4 AND f.status IN ('offered', 'declined')) ORDER BY l.pickup_at LIMIT 200`, [p.carrier_vehicle_id, p.wheel_class, org, driverId])).rows) {
      const km = kmAir(p, { lat: Number(r.origin_lat), lng: Number(r.origin_lng) }); if (km > p.radius_km || upcoming.length >= 20) continue; // eslint-disable-line no-continue
      upcoming.push({ pickup_km: Math.round(km * 10) / 10, ...card(r, r.l), ...(await money(c, r, Number(r.system_price), org, p.carrier_vehicle_id)) }); // eslint-disable-line no-await-in-loop
    }
  }
  const e = (await c.query(`SELECT count(*) FILTER (WHERE d)::int AS today_jobs, COALESCE(sum(net) FILTER (WHERE d), 0)::float8 AS today_net, count(*)::int AS month_jobs, COALESCE(sum(gross), 0)::float8 AS month_gross, COALESCE(sum(fee), 0)::float8 AS month_fee, COALESCE(sum(net), 0)::float8 AS month_net
      FROM (SELECT (delivered_at AT TIME ZONE 'Asia/Bangkok')::date = ${OD.TODAY} AS d, agreed_price AS gross, fee_amount AS fee, agreed_price - fee_amount AS net FROM procurement.transport_job WHERE driver_id = $1 AND source_type = 'local' AND status IN ('delivered', 'completed') AND delivered_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok') x`, [driverId])).rows[0];
  return { offers, upcoming, income: e };
}
/** คนขับกดรับงานจองล่วงหน้าจากรายการ = ข้อเสนอที่ตอบรับทันที ใช้การตรวจและการล็อกเดียวกัน */
async function take(c, { jobId, org, driverId, actor, deps }) {
  const D = DP(); const j = await D.lockJob(c, jobId); if (!isLocal(j)) fail(404, 'job_not_found'); const l = await row(c, jobId, true); if (j.status !== 'open' || l.kind !== 'scheduled' || l.state === 'no_driver') fail(409, 'job_taken');
  const s = await assertOpen(c, j.origin_province); const p = (await c.query('SELECT carrier_vehicle_id FROM logistics.driver_presence WHERE driver_id = $1 AND org_id = $2 AND online', [driverId, org])).rows[0]; if (!p) fail(409, 'offline');
  let run = (await c.query('SELECT * FROM logistics.dispatch_run WHERE job_id = $1 FOR UPDATE', [jobId])).rows[0];
  if (!run || run.status !== 'offering') { await openRun(c, j, planFor(j, l, s, 0)); run = (await c.query('SELECT * FROM logistics.dispatch_run WHERE job_id = $1', [jobId])).rows[0]; }
  let id = ((await c.query(`SELECT offer_id FROM logistics.dispatch_offer WHERE job_id = $1 AND driver_id = $2 AND status = 'offered' AND expires_at > now()`, [jobId, driverId])).rows[0] || {}).offer_id;
  if (!id) { const x = (await candidates(c, j, l, s, null, p.carrier_vehicle_id)).ok[0]; if (!x) fail(409, 'vehicle_not_eligible'); const r = RD.estimate(x, { lat: Number(j.origin_lat), lng: Number(j.origin_lng) }); id = (await D.makeOffer(c, j, offerRow({ ...x, road_km: r.distance_km, eta: Math.max(1, Math.round(r.duration_min)) }, Math.max(1, run.round), 60, 0))).offer_id; }
  return D.accept(c, { offerId: id, me: org, driverId, actor, ...deps });
}

// ---------------------------------------------------------------- รหัสรับของ
/** ส่งถึงได้เมื่อรหัสตรง หรือมีรูป/ลายเซ็นตอนส่ง · ผิดครบ 5 ครั้งต้องใช้รูป */
async function checkDelivery(c, j, body) {
  const l = await row(c, j.job_id, true); const pin = str(body && body.pin);
  if (pin) { if (l.pin_tries >= 5) fail(409, 'pin_locked'); if (pin !== l.delivery_pin) fail(409, 'pin_wrong', { left: Math.max(0, 4 - l.pin_tries) }); await c.query(`UPDATE logistics.local_job SET pod = 'pin', updated_at = now() WHERE job_id = $1`, [j.job_id]); return; }
  if (!(await c.query(`SELECT 1 FROM logistics.work_proof WHERE work_kind = 'transport_job' AND work_id = $1 AND stage = 'delivery'`, [j.job_id])).rowCount) fail(409, 'pin_or_photo_required');
  await c.query(`UPDATE logistics.local_job SET pod = 'proof', updated_at = now() WHERE job_id = $1`, [j.job_id]);
}
/** นับรหัสผิด (ธุรกรรมใหม่ เพราะรายการที่ผิดถูกย้อนแล้ว) */
const pinMiss = async (c, jobId, e) => { if (e && e.body && e.body.error === 'pin_wrong') await c.query('UPDATE logistics.local_job SET pin_tries = pin_tries + 1, updated_at = now() WHERE job_id = $1', [jobId]); };

// ---------------------------------------------------------------- ลูกค้าและทีมงาน
const PIN_SHOW = ['assigned', 'picked_up', 'in_transit'];
const extra = (j, l) => ({ kind: l.kind, service_th: OD.SERVICES[l.service_type], cargo_kind: l.cargo_kind, cargo_kind_th: KIND_TH[l.cargo_kind], weight_kg: Number(l.weight_kg), pieces: l.pieces, help_load: l.help_load, state: l.state, pickup_at: l.pickup_at, search_at: l.search_at, search_until: l.search_until, radius_km: l.radius_km,
  pickup_eta_at: j.status === 'assigned' ? l.pickup_eta_at : null, pin: PIN_SHOW.includes(j.status) ? l.delivery_pin : null, pod: l.pod });
const pinFor = async (c, j) => (isLocal(j) && ['picked_up', 'in_transit'].includes(j.status) ? (await row(c, j.job_id)).delivery_pin : null);

module.exports = { KIND_TH, CODE_OF, kmAir, isLocal, ready, row, quote, book, save, price, serviceOf, findRate, start, step, beforeAccept, accepted, tick, retry, driverView, take, checkDelivery, pinMiss, extra, pinFor, assertOpen, isDate };
