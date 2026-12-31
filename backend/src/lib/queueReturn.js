/**
 * มหาชัย ช่วง 3 (db/grant_queue_return_mh3.sql) — เที่ยวกลับของคิวรถ ใช้คู่กับ lib/queueBill.js
 *   รถที่ส่งใบของคิวครบแล้ว (queue_trip จบ) หางานหมู/ไก่ที่ยืนยันคำสั่งซื้อแล้วกลับมาทางเดิม · ใช้การคำนวณของงานเที่ยวกลับเดิม (lib/backhaul.js) และการรับงานเดิม (routes/transportJobs.js)
 *   เงื่อนไขบังคับก่อนเสมอ: ระยะอ้อม · รับและกลับถึงทันเวลา · น้ำหนักและชนิดรถ · ช่วงอุณหภูมิ · เอกสารของรถ · ล้างรถหลังส่งใบสุดท้าย · รถไม่ติดงาน → ผ่านแล้วจึงเรียงตามคะแนน
 *   รถของคิวเอง หรือเจ้าของรถอนุญาตไว้ = คิวรับงานได้เลย · นอกนั้นส่งข้อเสนอให้เจ้าของรถตอบภายในเวลาที่กำหนด ไม่ตอบ = ปล่อยงาน
 *   ก่อนกดรับของที่ต้นทาง (transport_job → picked_up) ต้องล้างรถยังไม่หมดอายุ และตรวจเอกสารกับอุณหภูมิของสินค้าแล้ว
 * รายการเอกสาร ระยะอ้อม อายุการล้าง เวลาตอบ และน้ำหนักคะแนน มาจากส่วนกลาง · ระบบบันทึกหลักฐานและผู้ตรวจ ไม่ได้รับรองว่าอาหารปลอดภัย
 */
const M = require('./marketCore');
const RD = require('./roadDistance');
const WP = require('./workProof');
const WN = require('./workNotify');

const { fail, bad, str, isUuid, text, num, isDate } = M; const HOUR = 3600e3; const DAY = 864e5; const KEEP_DAYS = 3; const WORK = { kind: 'queue_return' }; const HOME = 'กลับถึงคิว';
const PAGE = '/logistics/dashboard.html?page=queue-bills'; const OFFERS = '/logistics/dashboard.html?page=job-offers'; const TYPES = ['pork', 'chicken', 'seafood', 'frozen'];
const lazy = () => ({ BH: require('./backhaul'), FB: require('./fleetBooking'), TJ: require('../routes/transportJobs').carrierApi }); // eslint-disable-line global-require
let on = false;
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('logistics.queue_return_match') IS NOT NULL AS ok`)).rows[0].ok; return on; };
const need = async (c) => { if (!(await ready(c))) fail(503, 'queue_return_not_ready'); };
const log = (c, leg, action, detail, actor) => c.query('INSERT INTO logistics.truck_queue_log (queue_id, member_id, action, detail, actor) VALUES ($1, $2, $3, $4, $5)', [leg.queue_id, leg.member_id, action, JSON.stringify(detail), actor]);
const when = (v, f) => { const m = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(str(v)); const d = m ? new Date(`${m[0]}:00+07:00`) : null; if (!d || Number.isNaN(d.getTime())) bad(f); return d; };
const photos = (list, o) => { const f = WP.readFiles(list, o); if (!f.length) bad('files'); return f; };
const ymd = (d) => new Date(new Date(d).getTime() + 7 * HOUR).toISOString().slice(0, 10);

// ------------------------------------------------------------------ เงื่อนไขของส่วนกลาง
async function settings(c) {
  const s = (await c.query('SELECT *, max_detour_km::float8 AS max_detour_km FROM logistics.queue_return_setting')).rows[0]; const docs = (await c.query('SELECT doc_id, cargo_type, holder, name FROM logistics.queue_return_doc WHERE active ORDER BY cargo_type, holder, created_at')).rows;
  const missing = ['max_detour_km', 'clean_hours', 'answer_minutes'].filter((k) => s[k] === null); s.cargo_types.forEach((k) => { if (!docs.some((d) => d.cargo_type === k)) missing.push(`docs_${k}`); });
  return { ...s, docs, missing };
}
const pub = (s) => ({ cargo_types: s.cargo_types, allow_direct: s.allow_direct, max_detour_km: s.max_detour_km, clean_hours: s.clean_hours, answer_minutes: s.answer_minutes, docs: s.docs.filter((d) => s.cargo_types.includes(d.cargo_type)), missing: s.missing });
const setOf = async (c) => { const s = await settings(c); if (s.missing.length) fail(409, 'return_not_set', { missing: s.missing }); return s; };

// ------------------------------------------------------------------ เที่ยวกลับ
const LEG = `SELECT g.*, g.detour_km::float8 AS detour_km, q.name AS queue_name, q.owner_org_id, q.contact_phone AS queue_phone, m.owner_can_accept, m.driver_id AS member_driver, m.status AS member_status, t.trip_no, t.status AS trip_status, t.done_at, t.plate, t.driver_phone
   FROM logistics.queue_return_leg g JOIN logistics.truck_queue q USING (queue_id) JOIN logistics.truck_queue_member m ON m.member_id = g.member_id JOIN logistics.queue_trip t USING (trip_id)`;
const opened = async (c, queueId) => { if (!(await c.query('SELECT 1 FROM logistics.queue_bill_access WHERE queue_id = $1 AND open AND returns', [queueId])).rowCount) fail(403, 'queue_return_closed'); };
async function legOf(c, me, id) {
  const g = isUuid(id) ? (await c.query(`${LEG} WHERE g.leg_id = $1 AND q.owner_org_id = $2 FOR UPDATE OF g`, [id, me])).rows[0] : null; if (!g) fail(404, 'return_not_found'); await opened(c, g.queue_id); await settle(c, g.leg_id); return g;
}
/** ข้อเสนอหมดเวลา และงานที่ผู้เรียกยกเลิก ปล่อยรถให้หางานใหม่ได้ */
const settle = (c, legId = null) => c.query(`UPDATE logistics.queue_return_match x SET state = CASE WHEN x.state = 'offered' AND j.status <> 'cancelled' THEN 'expired' ELSE 'cancelled' END, answered_at = COALESCE(x.answered_at, now()) FROM procurement.transport_job j
   WHERE j.job_id = x.job_id AND ($1::uuid IS NULL OR x.leg_id = $1) AND ((x.state = 'offered' AND (x.expires_at <= now() OR j.status = 'cancelled')) OR (x.state = 'taken' AND j.status = 'cancelled'))`, [legId]);
const MATCH = `SELECT x.match_id, x.leg_id, x.job_id, x.org_id, x.state, x.price::float8 AS price, x.score::float8 AS score, x.plan, x.expires_at, x.reason, x.check_docs, x.check_temp_c::float8 AS check_temp_c, x.check_person, x.checked_at, x.created_at,
    j.job_no, j.status AS job_status, j.cargo_type, j.cargo_desc, (j.weight_tons * 1000)::float8 AS kg, j.temp_min_c::float8 AS temp_min_c, j.temp_max_c::float8 AS temp_max_c, j.origin_province, j.dest_province, j.origin_name, j.origin_address, j.origin_contact_name, j.origin_contact_phone, j.dest_name, j.dest_address, j.driver_id, j.driver_token, j.carrier_vehicle_id AS job_vehicle_id, j.plan_start_at, j.plan_end_at, j.delivered_at
   FROM logistics.queue_return_match x JOIN procurement.transport_job j USING (job_id)`;
const live = async (c, legId) => (await c.query(`${MATCH} WHERE x.leg_id = $1 AND x.state IN ('offered', 'taken')`, [legId])).rows[0] || null;
const failedBills = async (c, tripId) => (await c.query(`SELECT count(*)::int AS n FROM logistics.queue_bill WHERE trip_id = $1 AND status = 'failed'`, [tripId])).rows[0].n;

async function save(c, me, b, actor) {
  await need(c); const st = await setOf(c); const t = isUuid(b.trip_id) ? (await c.query('SELECT t.* FROM logistics.queue_trip t JOIN logistics.truck_queue q USING (queue_id) WHERE t.trip_id = $1 AND q.owner_org_id = $2 FOR UPDATE OF t', [b.trip_id, me])).rows[0] : null; if (!t) fail(404, 'trip_not_found'); await opened(c, t.queue_id);
  if (!t.member_id) fail(409, 'truck_not_in_system'); if (!['out', 'done'].includes(t.status) || (t.done_at && Date.now() - t.done_at.getTime() > KEEP_DAYS * DAY)) fail(409, 'wrong_status', { status: t.status });
  const p = (x, f) => RD.cleanPoint({ lat: b[`${x}_lat`], lng: b[`${x}_lng`] }) || bad(f); const a = p('from', 'from_lat'); const z = p('to', 'to_lat'); const free = when(b.free_at, 'free_at'); const back = when(b.back_by, 'back_by'); if (free < Date.now() - DAY) bad('free_at'); if (back <= Math.max(free.getTime(), Date.now()) || back - free > 7 * DAY) bad('back_by');
  const km = num(b.detour_km, 'detour_km', { min: 0, max: 1000, dp: 1 }); if (km > st.max_detour_km) fail(409, 'detour_too_far', { max: st.max_detour_km });
  const old = (await c.query('SELECT leg_id FROM logistics.queue_return_leg WHERE trip_id = $1 FOR UPDATE', [t.trip_id])).rows[0]; if (old) { await settle(c, old.leg_id); if (await live(c, old.leg_id)) fail(409, 'return_has_job'); }
  const r = (await c.query(`INSERT INTO logistics.queue_return_leg (trip_id, queue_id, member_id, org_id, carrier_vehicle_id, from_lat, from_lng, to_lat, to_lng, free_at, back_by, detour_km, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     ON CONFLICT (trip_id) DO UPDATE SET status = 'open', from_lat = EXCLUDED.from_lat, from_lng = EXCLUDED.from_lng, to_lat = EXCLUDED.to_lat, to_lng = EXCLUDED.to_lng, free_at = EXCLUDED.free_at, back_by = EXCLUDED.back_by, detour_km = EXCLUDED.detour_km, updated_at = now() RETURNING *`,
  [t.trip_id, t.queue_id, t.member_id, t.org_id, t.carrier_vehicle_id, a.lat, a.lng, z.lat, z.lng, free, back, km, actor])).rows[0]; if (!old) await log(c, r, 'return_opened', { trip_no: t.trip_no }, actor); return { leg_id: r.leg_id };
}

// ------------------------------------------------------------------ เอกสารของรถและการล้างรถ
const TDOC = `SELECT truck_doc_id, carrier_vehicle_id, name, number, to_char(valid_until, 'YYYY-MM-DD') AS valid_until, status, reason, created_at FROM logistics.queue_return_truck_doc`;
/** เอกสารรถแต่ละรายการของรถคันนี้ · state: none | waiting | ok | expired | rejected */
async function truckDocs(c, ids, st) {
  const names = [...new Map(st.docs.filter((d) => d.holder === 'truck' && st.cargo_types.includes(d.cargo_type)).map((d) => [d.name.toLowerCase(), d.name])).values()]; const rows = names.length && ids.length ? (await c.query(`${TDOC} WHERE carrier_vehicle_id = ANY($1::uuid[]) AND status <> 'replaced' ORDER BY created_at DESC`, [ids])).rows : [];
  return (vid) => names.map((name) => { const l = rows.filter((r) => r.carrier_vehicle_id === vid && r.name.toLowerCase() === name.toLowerCase()); const ok = l.find((r) => r.status === 'ok'); const wait = l.find((r) => r.status === 'waiting'); const no = l[0] && l[0].status === 'rejected' ? l[0] : null;
    return { name, cargo_types: st.docs.filter((d) => d.holder === 'truck' && d.name.toLowerCase() === name.toLowerCase()).map((d) => d.cargo_type), state: ok ? (ok.valid_until < ymd(Date.now()) ? 'expired' : 'ok') : wait ? 'waiting' : no ? 'rejected' : 'none', valid_until: ok ? ok.valid_until : null, renewing: Boolean(ok && wait), reason: no ? no.reason : null }; });
}
async function sendDoc(c, me, b, actor) {
  await need(c); const st = await settings(c); const m = isUuid(b.member_id) ? (await c.query(`SELECT m.queue_id, m.member_id, m.carrier_vehicle_id FROM logistics.truck_queue_member m JOIN logistics.truck_queue q USING (queue_id) WHERE m.member_id = $1 AND q.owner_org_id = $2 AND m.status = 'active'`, [b.member_id, me])).rows[0] : null; if (!m) fail(404, 'truck_not_found'); await opened(c, m.queue_id);
  const d = st.docs.find((x) => x.holder === 'truck' && x.name.toLowerCase() === str(b.name).toLowerCase()); if (!d) bad('name'); const no = text(b.number, 'number', 0, 60) || null; if (no && no.length < 2) bad('number'); if (!isDate(b.valid_until) || b.valid_until < ymd(Date.now())) bad('valid_until'); const files = photos(b.files, { pdf: true });
  await c.query('SELECT 1 FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 FOR SHARE', [m.carrier_vehicle_id]); await c.query(`UPDATE logistics.queue_return_truck_doc SET status = 'replaced' WHERE carrier_vehicle_id = $1 AND lower(name) = lower($2) AND status = 'waiting'`, [m.carrier_vehicle_id, d.name]);
  const r = (await c.query('INSERT INTO logistics.queue_return_truck_doc (carrier_vehicle_id, name, number, valid_until, sent_by) VALUES ($1, $2, $3, $4, $5) RETURNING truck_doc_id', [m.carrier_vehicle_id, d.name, no, b.valid_until, actor])).rows[0]; await WP.saveFiles(c, 'return_doc', r.truck_doc_id, files, actor); await log(c, m, 'return_doc_sent', { name: d.name }, actor); return { ok: true };
}
/** ล่าสุดที่ตัดสินแล้ว (ok/again) ใช้ตรวจเงื่อนไข · waiting = คนขับส่งมา รอคิวดูรูป */
async function cleans(c, ids) {
  const rows = ids.length ? (await c.query('SELECT clean_id, leg_id, cleaned_at, method, place, inspector, status, reason, created_at FROM logistics.queue_return_clean WHERE leg_id = ANY($1::uuid[]) ORDER BY created_at DESC', [ids])).rows : []; const f = await WP.filesOf(c, 'return_clean', rows.map((r) => r.clean_id));
  return (id) => { const l = rows.filter((r) => r.leg_id === id).map((r) => ({ ...r, files: f(r.clean_id) })); return { done: l.find((r) => r.status !== 'waiting') || null, waiting: l[0] && l[0].status === 'waiting' ? l[0] : null }; };
}
const cleanUntil = (k, st) => (k && k.status === 'ok' ? new Date(new Date(k.cleaned_at).getTime() + st.clean_hours * HOUR) : null);
async function clean(c, g, b, actor, status) {
  if (g.status !== 'open') fail(409, 'return_closed'); if (g.trip_status !== 'done') fail(409, 'trip_not_done'); if (await failedBills(c, g.trip_id)) fail(409, 'goods_on_board'); const at = str(b.cleaned_at) ? when(b.cleaned_at, 'cleaned_at') : new Date(); if (at > Date.now() + 60e3 || at.getTime() < new Date(g.done_at).getTime() - 60e3) bad('cleaned_at'); // ต้องล้างหลังส่งใบสุดท้าย
  if (!['wash', 'wash_disinfect'].includes(str(b.method))) bad('method'); const who = text(b.inspector, 'inspector', 2, 120); const place = text(b.place, 'place', 0, 150) || null; if (place && place.length < 2) bad('place'); const files = photos(b.files);
  const r = (await c.query(`INSERT INTO logistics.queue_return_clean (leg_id, cleaned_at, method, place, inspector, status, created_by, decided_by, decided_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING clean_id`, [g.leg_id, at, str(b.method), place, who, status, actor, status === 'ok' ? actor : null, status === 'ok' ? new Date() : null])).rows[0]; await WP.saveFiles(c, 'return_clean', r.clean_id, files, actor);
  await log(c, g, 'return_clean', { trip_no: g.trip_no, status }, actor); if (status === 'waiting') await WN.add(c, { org: g.owner_org_id }, { ...WORK, id: g.leg_id }, `รถ ${g.plate} ล้างรถแล้ว รอคิวดูรูป`, `ผู้ตรวจ ${who} ดูรูปแล้วกดผ่านหรือให้ล้างใหม่`, PAGE);
}

// ------------------------------------------------------------------ หางาน
/** งานของสินค้าที่เปิดไว้ และยืนยันคำสั่งซื้อแล้ว · งานที่กำลังเสนอตามลำดับสิทธิ์รถประจำไม่อยู่ในนี้ */
const OPEN = `j.cargo_type = ANY($1::text[]) AND (j.source_type IN ('market', 'marketplace') OR ($2 AND j.source_type = 'direct')) AND NOT (j.quote ? 'insuredReturn') AND procurement.is_demo_org(j.requester_org_id) = procurement.is_demo_org($3)
   AND NOT EXISTS (SELECT 1 FROM logistics.queue_return_match k WHERE k.job_id = j.job_id AND k.state = 'taken') AND ((j.status = 'open' AND (j.pricing_mode = 'fixed' OR j.bid_closes_at IS NULL OR j.bid_closes_at > now()) AND (j.contract_id IS NULL OR EXISTS (SELECT 1 FROM logistics.rate_contract r WHERE r.contract_id = j.contract_id AND r.carrier_org_id = $3))) OR (j.status = 'assigned' AND j.carrier_org_id = $3 AND j.carrier_vehicle_id IS NULL))`;
const RUN = `EXISTS (SELECT 1 FROM logistics.dispatch_run r WHERE r.job_id = j.job_id AND r.status = 'offering')`;
async function look(c, g, st, jobId = null) {
  const { BH } = lazy(); const v = await BH.vehicleOf(c, g.org_id, g.carrier_vehicle_id); const free = { lat: g.from_lat, lng: g.from_lng, at: new Date(Math.max(new Date(g.free_at).getTime(), Date.now())) }; const back = { kind: 'other', label: HOME, lat: g.to_lat, lng: g.to_lng, at: new Date(g.back_by) };
  const x = { passing: {}, vehicle: v, free, max: Math.min(g.detour_km, st.max_detour_km), trailer: null, deadlines: [...await BH.deadlines(c, g.org_id, v, free.at), back].sort((a, z) => a.at - z.at) }; const args = [st.cargo_types, st.allow_direct, g.org_id];
  const jobs = (await c.query(`${BH.JOBS} WHERE ${OPEN} AND NOT ${RUN} AND ${jobId ? 'j.job_id = $4' : 'j.pickup_date BETWEEN $4::date AND $5::date'} ORDER BY j.pickup_date, j.created_at LIMIT 300`, jobId ? [...args, jobId] : [...args, ymd(free.at), ymd(back.at)])).rows.map((j) => (j.status === 'assigned' ? { ...j, system_price: j.agreed_price } : j)); const out = [];
  const waiting = jobId ? 0 : (await c.query(`SELECT count(*)::int AS n FROM procurement.transport_job j WHERE ${OPEN} AND ${RUN} AND j.pickup_date BETWEEN $4::date AND $5::date`, [...args, ymd(free.at), ymd(back.at)])).rows[0].n; if (!jobs.length) return { jobs: out, waiting };
  const ctx = await BH.context(c, g.org_id, x, jobs); ctx.booked = ctx.booked.filter((k) => k.source_id !== g.trip_id); const docs = (await truckDocs(c, [g.carrier_vehicle_id], st))(g.carrier_vehicle_id); const k = (await cleans(c, [g.leg_id]))(g.leg_id).done; const until = cleanUntil(k, st); const stuck = await failedBills(c, g.trip_id); const trust = await trustOf(c, jobs);
  for (const j of jobs) {
    const { p } = await BH.assess(c, g.org_id, x, j, ctx); const why = p.why; // eslint-disable-line no-await-in-loop
    if (g.member_status !== 'active') why.push({ code: 'truck_not_active' }); if (j.temp_min_c === null) why.push({ code: 'temp_unknown' }); else if (v.temp_min_c === null) why.push({ code: 'truck_temp_unknown' });
    docs.filter((d) => d.cargo_types.includes(j.cargo_type)).forEach((d) => { if (d.state !== 'ok') why.push({ code: `doc_${d.state}`, label: d.name }); else if (d.valid_until < ymd(p.finish_at)) why.push({ code: 'doc_expired', label: d.name }); });
    if (g.trip_status !== 'done') why.push({ code: 'trip_not_done' }); else if (stuck) why.push({ code: 'goods_on_board' }); else if (!until) why.push({ code: 'clean_required' }); else if (until < p.start_at) why.push({ code: 'clean_expires', at: until });
    out.push({ j, p, ok: !why.length, trust: trust(j) });
  }
  return { jobs: rank(out, x.max, st), waiting };
}
/** ผู้เรียกรถที่ไม่ค่อยยกเลิกหลังได้รถแล้วมาก่อน · ยังไม่มีประวัติ = กลาง ๆ */
async function trustOf(c, jobs) {
  const ids = [...new Set(jobs.map((j) => j.requester_org_id || j.requester_farmer_id))]; const m = new Map((await c.query(`SELECT COALESCE(requester_org_id, requester_farmer_id) AS id, count(*) FILTER (WHERE status IN ('delivered', 'completed'))::int AS good, count(*) FILTER (WHERE status = 'cancelled' AND assigned_at IS NOT NULL AND merged_into IS NULL)::int AS bad FROM procurement.transport_job WHERE COALESCE(requester_org_id, requester_farmer_id) = ANY($1::uuid[]) AND created_at > now() - interval '180 days' GROUP BY 1`, [ids])).rows.map((r) => [r.id, r]));
  return (j) => { const r = m.get(j.requester_org_id || j.requester_farmer_id); return r && r.good + r.bad ? r.good / (r.good + r.bad) : 0.5; };
}
function rank(list, maxKm, st) {
  const ok = list.filter((r) => r.ok); const near = (get) => { const v = ok.map(get); const lo = Math.min(...v); const hi = Math.max(...v); return (r) => (hi > lo ? 1 - (get(r) - lo) / (hi - lo) : 1); }; const cost = near((r) => r.p.cost.distance + r.p.cost.wait); const time = near((r) => r.p.finish_at.getTime());
  ok.forEach((r) => { r.score = Math.round((st.w_route * (maxKm > 0 ? Math.max(0, 1 - r.p.detour_km / maxKm) : 1) + st.w_cost * cost(r) + st.w_time * time(r) + st.w_trust * r.trust) * 10) / 10; }); return [...ok.sort((a, b) => b.score - a.score || a.p.finish_at - b.p.finish_at), ...list.filter((r) => !r.ok)];
}
const modeOf = (j) => (j.status === 'assigned' ? 'assign' : j.pricing_mode === 'fixed' ? 'take' : 'bid');
const view = ({ j, p, ok, score }, money) => ({ job_id: j.job_id, job_no: j.job_no, mode: modeOf(j), ok, score: score ?? null, why: p.why, cargo_type: j.cargo_type, cargo_desc: j.cargo_desc, kg: Number(j.weight_tons) * 1000, temp_min_c: j.temp_min_c === null ? null : Number(j.temp_min_c), temp_max_c: j.temp_max_c === null ? null : Number(j.temp_max_c), origin_province: j.origin_province, dest_province: j.dest_province, start_at: p.start_at, finish_at: p.finish_at, back_at: (p.checks.find((k) => k.label === HOME) || {}).arrive_at || null, to_pickup_km: p.to_pickup_km, job_km: p.job_km, detour_km: p.detour_km, ...(money ? { price: p.revenue, fee: p.fee, net: p.net, gain: p.gain } : {}) });
async function jobs(c, me, id, { money = true } = {}) {
  await need(c); const st = await setOf(c); const g = await legOf(c, me, id); if (g.status !== 'open') fail(409, 'return_closed'); const r = await look(c, g, st); const far = r.jobs.filter((x) => x.p.why.some((w) => w.code === 'over_detour'));
  return { fit: r.jobs.filter((x) => x.ok).slice(0, 50).map((x) => view(x, money)), rejected: r.jobs.filter((x) => !x.ok && !far.includes(x)).slice(0, 30).map((x) => view(x, money)), far: far.length, waiting: r.waiting };
}

// ------------------------------------------------------------------ รับงาน
async function book(c, g, st, jobId, { actor, driverId = null, matchId = null }) {
  const { FB, TJ } = lazy(); const j = (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1 FOR UPDATE', [jobId])).rows[0]; if (!j) fail(404, 'job_not_found'); const r = (await look(c, g, st, jobId)).jobs[0]; if (!r) fail(409, 'job_taken'); if (!r.ok) fail(409, 'return_rejected', { why: r.p.why }); const mode = modeOf(r.j); if (mode === 'bid') fail(409, 'bidding_job');
  const v = (await c.query('SELECT * FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [g.carrier_vehicle_id])).rows[0]; const plan = { start: r.p.start_at, end: r.p.finish_at }; const want = driverId || g.member_driver; let d = null;
  if (driverId && !isUuid(driverId)) fail(404, 'driver_not_found'); if (want) d = (await c.query(`SELECT * FROM logistics.carrier_driver WHERE driver_id = $1 AND org_id = $2 AND status = 'active'`, [want, g.org_id])).rows[0] || null; if (!d && driverId) fail(404, 'driver_not_found');
  if (d && !driverId && (FB.readiness({ driver: d, end: plan.end, cfg: await FB.settings(c) }).errors.length || (await FB.conflicts(c, { me: g.org_id, driverId: d.driver_id, start: plan.start, end: plan.end })).length)) d = null; // คนขับประจำไม่พร้อม: กำหนดทีหลังก่อนรับของ
  const price = mode === 'assign' ? Number(j.agreed_price) : Number(j.system_price); if (mode === 'take') await TJ.award(c, { ...j, returnTrip: true }, g.org_id, price, null, actor); const x = await TJ.assignVehicle(c, { j: { ...j, carrier_org_id: g.org_id, status: 'assigned' }, me: g.org_id, vehicle: v, driver: d, plan, body: {}, actor });
  const keep = JSON.stringify({ start_at: plan.start, finish_at: plan.end, detour_km: r.p.detour_km, net: r.p.net }); const args = [price, r.score, keep, actor];
  if (matchId) await c.query(`UPDATE logistics.queue_return_match SET state = 'taken', price = $2, score = $3, plan = $4, answered_by = $5, answered_at = now() WHERE match_id = $1`, [matchId, ...args]); else await c.query(`INSERT INTO logistics.queue_return_match (leg_id, job_id, org_id, state, price, score, plan, created_by, answered_by, answered_at) VALUES ($5, $6, $7, 'taken', $1, $2, $3, $4, $4, now())`, [...args, g.leg_id, jobId, g.org_id]);
  await log(c, g, 'return_taken', { trip_no: g.trip_no, job_no: j.job_no }, actor); return { ok: true, state: 'taken', job_no: j.job_no, needs_driver: !d, warnings: x.warnings };
}
async function take(c, me, id, b, actor) {
  await need(c); const st = await setOf(c); const g = await legOf(c, me, id); if (g.status !== 'open') fail(409, 'return_closed'); if (!isUuid(b.job_id)) fail(404, 'job_not_found'); const old = await live(c, g.leg_id); if (old) { if (old.job_id === b.job_id) return { ok: true, state: old.state, job_no: old.job_no, needs_driver: !old.driver_id }; fail(409, 'return_has_job'); }
  if (g.org_id === me || g.owner_can_accept) { const r = await book(c, g, st, b.job_id, { actor }); if (g.org_id !== me) await WN.add(c, { org: g.org_id }, { ...WORK, id: g.leg_id }, `คิวรับงานเที่ยวกลับให้รถ ${g.plate} แล้ว`, `${r.job_no} กำหนดคนขับและดูรายละเอียดที่งานเรียกรถ`, '/logistics/dashboard.html?page=transport-jobs'); return r; }
  const r = (await look(c, g, st, b.job_id)).jobs[0]; if (!r) fail(409, 'job_taken'); if (!r.ok) fail(409, 'return_rejected', { why: r.p.why }); const mode = modeOf(r.j); if (mode === 'bid') fail(409, 'bidding_job'); const end = new Date(Math.min(Date.now() + st.answer_minutes * 60e3, r.p.pickup_by.getTime())); const price = r.p.revenue;
  await c.query(`INSERT INTO logistics.queue_return_match (leg_id, job_id, org_id, state, price, score, plan, expires_at, created_by) VALUES ($1, $2, $3, 'offered', $4, $5, $6, $7, $8)`, [g.leg_id, b.job_id, g.org_id, price, r.score, JSON.stringify({ start_at: r.p.start_at, finish_at: r.p.finish_at, detour_km: r.p.detour_km, net: r.p.net }), end, actor]);
  await log(c, g, 'return_offered', { trip_no: g.trip_no, job_no: r.j.job_no }, actor); await WN.add(c, { org: g.org_id }, { ...WORK, id: g.leg_id }, `${g.queue_name} เสนองานเที่ยวกลับให้รถ ${g.plate}`, `${r.j.cargo_desc} ${r.j.origin_province} ไป ${r.j.dest_province} ค่าขนส่ง ${price.toLocaleString('th-TH')} บาท ตอบภายใน ${new Date(end).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' })} น. ไม่รับก็ได้`, OFFERS);
  return { ok: true, state: 'offered', job_no: r.j.job_no, expires_at: end };
}
/** เจ้าของรถตอบข้อเสนอของคิว */
async function offers(c, org) { if (!(await ready(c))) return { offers: [] }; await settle(c); return { now: new Date(), offers: (await c.query(`${MATCH.replace('FROM logistics.queue_return_match x', ', g.back_by, q.name AS queue_name, q.contact_phone AS queue_phone, t.plate, t.trip_no FROM logistics.queue_return_match x')} JOIN logistics.queue_return_leg g USING (leg_id) JOIN logistics.truck_queue q ON q.queue_id = g.queue_id JOIN logistics.queue_trip t ON t.trip_id = g.trip_id WHERE x.org_id = $1 AND x.state = 'offered' ORDER BY x.expires_at`, [org])).rows.map(({ driver_token: _t, origin_contact_name: _a, origin_contact_phone: _b, origin_address: _c, origin_name: _d, dest_address: _e, dest_name: _f, ...r }) => r) }; }
async function answer(c, org, id, yes, b, actor) {
  await need(c); const at = isUuid(id) ? (await c.query('SELECT leg_id FROM logistics.queue_return_match WHERE match_id = $1 AND org_id = $2', [id, org])).rows[0] : null; if (!at) fail(404, 'offer_not_found'); const g = (await c.query(`${LEG} WHERE g.leg_id = $1 FOR UPDATE OF g`, [at.leg_id])).rows[0];
  const m = (await c.query('SELECT *, expires_at <= now() AS late FROM logistics.queue_return_match WHERE match_id = $1 FOR UPDATE', [id])).rows[0]; if (m.state === 'taken' && yes) return { ok: true, state: 'taken' }; if (m.state !== 'offered') fail(409, m.state === 'expired' ? 'offer_expired' : 'offer_closed'); if (m.late) fail(409, 'offer_expired');
  if (yes) { await opened(c, g.queue_id); const r = await book(c, g, await setOf(c), m.job_id, { actor, driverId: str(b.driver_id) || null, matchId: id }); await WN.add(c, { org: g.owner_org_id }, { ...WORK, id: g.leg_id }, `รถ ${g.plate} รับงานเที่ยวกลับแล้ว`, r.job_no, PAGE); return r; }
  const why = text(b.reason, 'reason', 0, 300) || null; await c.query(`UPDATE logistics.queue_return_match SET state = 'declined', reason = $2, answered_by = $3, answered_at = now() WHERE match_id = $1`, [id, why && why.length > 1 ? why : null, actor]); await log(c, g, 'return_declined', { trip_no: g.trip_no }, actor); await WN.add(c, { org: g.owner_org_id }, { ...WORK, id: g.leg_id }, `รถ ${g.plate} ไม่รับงานเที่ยวกลับ`, why || 'หางานอื่นให้ได้ที่หน้าเที่ยวกลับ', PAGE); return { ok: true, state: 'declined' };
}

// ------------------------------------------------------------------ ตรวจก่อนรับของ
/** อุณหภูมินอกช่วงที่ผู้ขายกำหนด = ไม่ผ่าน บันทึกและแจ้งคิว ให้คนตัดสินต่อ */
async function check(c, g, b, actor) {
  const m = await live(c, g.leg_id); if (!m || m.state !== 'taken') fail(409, 'no_return_job'); if (m.job_status !== 'assigned') fail(409, 'wrong_status', { status: m.job_status }); const st = await settings(c); const want = st.docs.filter((d) => d.holder === 'cargo' && d.cargo_type === m.cargo_type); const got = Array.isArray(b.docs) ? b.docs : [];
  const docs = want.map((d) => { const x = got.find((k) => k && k.doc_id === d.doc_id); const no = text(x && x.number, 'docs', 0, 60); if (!no || no.length < 2) fail(400, 'invalid_input', { field: 'docs', name: d.name }); return { doc_id: d.doc_id, name: d.name, number: no }; }); const t = Number(b.temp_c); if (str(b.temp_c) === '' || !Number.isFinite(t) || t < -40 || t > 60) bad('temp_c'); const who = text(b.person, 'person', 2, 120); const files = photos(b.files);
  const pass = t >= m.temp_min_c && t <= m.temp_max_c; await c.query('UPDATE logistics.queue_return_match SET check_docs = $2, check_temp_c = $3, check_person = $4, checked_by = $5, checked_at = CASE WHEN $6 THEN now() END WHERE match_id = $1', [m.match_id, JSON.stringify(docs), Math.round(t * 10) / 10, who, actor, pass]); await WP.saveFiles(c, 'return_check', m.match_id, files, actor); await log(c, g, pass ? 'return_checked' : 'return_temp_out', { job_no: m.job_no, temp_c: t }, actor);
  if (!pass) for (const org of new Set([g.owner_org_id, g.org_id])) await WN.add(c, { org }, { ...WORK, id: g.leg_id }, `รถ ${g.plate} ยังไม่รับของ อุณหภูมิไม่อยู่ในช่วง`, `${m.job_no} วัดได้ ${t}°C ผู้ขายกำหนด ${m.temp_min_c} ถึง ${m.temp_max_c}°C โทรคุยกับผู้ขายก่อน`, PAGE); // eslint-disable-line no-await-in-loop
  return { passed: pass, temp_min_c: m.temp_min_c, temp_max_c: m.temp_max_c };
}
/** เรียกจากการกดรับสินค้าของงานขนส่งทุกช่องทาง · งานที่ไม่ใช่เที่ยวกลับของคิวไม่ถูกแตะ · รถสำรองที่ไปแทนใช้กติกาของรถสำรองเดิม */
async function beforePickup(c, j) {
  if (!(await ready(c))) return; const m = (await c.query(`SELECT x.*, g.carrier_vehicle_id FROM logistics.queue_return_match x JOIN logistics.queue_return_leg g USING (leg_id) WHERE x.job_id = $1 AND x.state = 'taken'`, [j.job_id])).rows[0]; if (!m || m.carrier_vehicle_id !== j.carrier_vehicle_id) return; const st = await settings(c); const k = (await cleans(c, [m.leg_id]))(m.leg_id).done;
  if (st.clean_hours) { const until = cleanUntil(k, st); if (!until || until < new Date()) fail(409, 'return_clean_required', { clean_hours: st.clean_hours }); } const have = new Set((m.check_docs || []).map((d) => d.doc_id)); if (!m.checked_at || st.docs.some((d) => d.holder === 'cargo' && d.cargo_type === j.cargo_type && !have.has(d.doc_id))) fail(409, 'return_check_required');
}
/** เงื่อนไขผ่านกับรถคันเดียว จึงสลับคันเองก่อนรับของไม่ได้ (รถเสียใช้ทางรถสำรองเดิม) */
async function beforeAssign(c, j, vehicleId) {
  if (j.status !== 'assigned' || j.backup || !(await ready(c))) return; if ((await c.query(`SELECT 1 FROM logistics.queue_return_match x JOIN logistics.queue_return_leg g USING (leg_id) WHERE x.job_id = $1 AND x.state = 'taken' AND g.carrier_vehicle_id <> $2`, [j.job_id, vehicleId])).rowCount) fail(409, 'return_truck_locked');
}
async function act(c, me, id, what, b, actor) {
  await need(c); const g = await legOf(c, me, id);
  if (what === 'close') { const m = await live(c, g.leg_id); if (m && m.state === 'taken' && !['delivered', 'completed'].includes(m.job_status)) fail(409, 'return_has_job'); if (m && m.state === 'offered') await c.query(`UPDATE logistics.queue_return_match SET state = 'withdrawn', answered_at = now() WHERE match_id = $1`, [m.match_id]); await c.query(`UPDATE logistics.queue_return_leg SET status = 'closed', updated_at = now() WHERE leg_id = $1`, [id]); await log(c, g, 'return_closed', { trip_no: g.trip_no }, actor); return { ok: true }; }
  if (what === 'withdraw') { const r = await c.query(`UPDATE logistics.queue_return_match SET state = 'withdrawn', answered_at = now() WHERE leg_id = $1 AND state = 'offered'`, [id]); if (!r.rowCount) fail(409, 'offer_closed'); await log(c, g, 'return_withdrawn', { trip_no: g.trip_no }, actor); return { ok: true }; }
  if (what === 'clean') { await clean(c, g, b, actor, 'ok'); return { ok: true }; }
  if (what === 'clean-ok' || what === 'clean-again') { const no = what === 'clean-again'; const why = no ? text(b.reason, 'reason', 3, 300) : null; const r = (await c.query(`UPDATE logistics.queue_return_clean SET status = $2, reason = $3, decided_by = $4, decided_at = now() WHERE clean_id = (SELECT clean_id FROM logistics.queue_return_clean WHERE leg_id = $1 ORDER BY created_at DESC LIMIT 1) AND status = ANY($5::text[]) RETURNING clean_id`, [id, no ? 'again' : 'ok', why, actor, no ? ['waiting', 'ok'] : ['waiting']])).rowCount; if (!r) fail(409, 'wrong_status'); await log(c, g, no ? 'return_clean_again' : 'return_clean_ok', { trip_no: g.trip_no }, actor); return { ok: true }; }
  if (what === 'check') return check(c, g, b, actor); return fail(404, 'action_not_found');
}

// ------------------------------------------------------------------ หน้าคิว
const jobView = (m, st, money, files) => (m ? { match_id: m.match_id, job_id: m.job_id, state: m.state, job_no: m.job_no, job_status: m.job_status, cargo_type: m.cargo_type, cargo_desc: m.cargo_desc, kg: m.kg, temp_min_c: m.temp_min_c, temp_max_c: m.temp_max_c, origin_province: m.origin_province, dest_province: m.dest_province, start_at: m.plan_start_at || m.plan.start_at, finish_at: m.plan_end_at || m.plan.finish_at, expires_at: m.expires_at, needs_driver: m.state === 'taken' && !m.driver_id, checked_at: m.checked_at, check_temp_c: m.check_temp_c, check_docs: m.check_docs, check_files: files ? files(m.match_id) : [], price: money ? m.price : null, cargo_docs: st.docs.filter((d) => d.holder === 'cargo' && d.cargo_type === m.cargo_type).map(({ doc_id, name }) => ({ doc_id, name })),
  ...(m.state === 'taken' ? { origin: { name: m.origin_name, address: m.origin_address, contact: m.origin_contact_name, phone: m.origin_contact_phone }, dest: { name: m.dest_name, address: m.dest_address } } : {}) } : null);
async function board(c, me, { money = true } = {}) {
  if (!(await ready(c))) return { ready: false, trips: [] }; const queues = (await c.query('SELECT q.queue_id, q.name FROM logistics.truck_queue q JOIN logistics.queue_bill_access a USING (queue_id) WHERE q.owner_org_id = $1 AND a.open AND a.returns ORDER BY q.name', [me])).rows; const st = await settings(c); if (!queues.length) return { ready: true, queues, trips: [] }; await settle(c); const ids = queues.map((q) => q.queue_id);
  const trips = (await c.query(`SELECT t.trip_id, t.trip_no, t.queue_id, t.member_id, t.carrier_vehicle_id, t.plate, t.driver_name, t.status, t.done_at, t.plan_end_at, t.driver_hash IS NOT NULL AS has_driver_link, m.owner_can_accept, t.org_id = $2 AS own, v.temp_min_c::float8 AS temp_min_c, v.temp_max_c::float8 AS temp_max_c, v.capacity_ton::float8 * 1000 AS capacity_kg, (SELECT count(*)::int FROM logistics.queue_bill b WHERE b.trip_id = t.trip_id AND b.status = 'out') AS left, (SELECT count(*)::int FROM logistics.queue_bill b WHERE b.trip_id = t.trip_id AND b.status = 'failed') AS failed,
       CASE WHEN t.last_located_at > COALESCE(t.done_at, now()) - interval '3 hours' THEN json_build_object('lat', t.last_lat, 'lng', t.last_lng, 'by', 'gps') ELSE (SELECT json_build_object('lat', b.lat, 'lng', b.lng, 'by', 'bill') FROM logistics.queue_bill b WHERE b.trip_id = t.trip_id AND b.lat IS NOT NULL ORDER BY b.seq DESC LIMIT 1) END AS guess_from, (SELECT json_build_object('lat', z.to_lat, 'lng', z.to_lng) FROM logistics.queue_return_leg z WHERE z.queue_id = t.queue_id ORDER BY z.updated_at DESC LIMIT 1) AS guess_to
     FROM logistics.queue_trip t JOIN logistics.truck_queue_member m USING (member_id) JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = t.carrier_vehicle_id LEFT JOIN logistics.queue_return_leg g USING (trip_id) WHERE t.queue_id = ANY($1::uuid[]) AND (t.status = 'out' OR (t.status = 'done' AND (t.done_at > now() - interval '${KEEP_DAYS} days' OR EXISTS (SELECT 1 FROM logistics.queue_return_match x JOIN procurement.transport_job j USING (job_id) WHERE x.leg_id = g.leg_id AND x.state = 'taken' AND j.status IN ('assigned', 'picked_up', 'in_transit'))))) ORDER BY t.done_at DESC NULLS FIRST, t.plan_start_at DESC LIMIT 200`, [ids, me])).rows;
  const legs = (await c.query('SELECT leg_id, trip_id, status, from_lat, from_lng, to_lat, to_lng, free_at, back_by, detour_km::float8 AS detour_km FROM logistics.queue_return_leg WHERE trip_id = ANY($1::uuid[])', [trips.map((t) => t.trip_id)])).rows; const lids = legs.map((g) => g.leg_id); const k = await cleans(c, lids); const docs = await truckDocs(c, [...new Set(trips.map((t) => t.carrier_vehicle_id))], st); const ms = lids.length ? (await c.query(`${MATCH} WHERE x.leg_id = ANY($1::uuid[]) ORDER BY x.created_at DESC`, [lids])).rows : []; const files = await WP.filesOf(c, 'return_check', ms.map((m) => m.match_id));
  return { ready: true, now: new Date(), queues, setting: pub(st), money, trips: trips.map((t) => { const g = legs.find((x) => x.trip_id === t.trip_id) || null; const l = g ? ms.filter((m) => m.leg_id === g.leg_id) : []; const cl = g ? k(g.leg_id) : null; const past = l.find((m) => !['offered', 'taken'].includes(m.state)); return { ...t, leg: g, docs: docs(t.carrier_vehicle_id), clean: cl ? { ...cl, until: cleanUntil(cl.done, st) } : null, job: jobView(l.find((m) => ['offered', 'taken'].includes(m.state)), st, money, files), last: past ? { job_no: past.job_no, state: past.state, reason: past.reason } : null }; }) };
}
/** จำนวนเที่ยวที่จบ เที่ยวที่หางานกลับ และเที่ยวที่ได้งาน — ใช้ในรายงานของคิวและหน้าส่วนกลาง */
async function stats(c, ids, from, to) {
  if (!(await ready(c)) || !ids.length) return new Map(); return new Map((await c.query(`SELECT t.queue_id, count(*)::int AS trips, count(g.leg_id)::int AS looked, count(x.match_id)::int AS filled, count(x.match_id) FILTER (WHERE j.status IN ('delivered', 'completed'))::int AS done, COALESCE(sum(j.weight_tons * 1000) FILTER (WHERE j.status IN ('delivered', 'completed')), 0)::float8 AS kg
     FROM logistics.queue_trip t LEFT JOIN logistics.queue_return_leg g USING (trip_id) LEFT JOIN logistics.queue_return_match x ON x.leg_id = g.leg_id AND x.state = 'taken' LEFT JOIN procurement.transport_job j ON j.job_id = x.job_id AND j.status <> 'cancelled' WHERE t.queue_id = ANY($1::uuid[]) AND t.status = 'done' AND t.member_id IS NOT NULL AND t.done_at >= $2 AND t.done_at < $3 GROUP BY 1`, [ids, from, to])).rows.map((r) => [r.queue_id, r]));
}

// ------------------------------------------------------------------ คนขับ (ลิงก์เดิมของเที่ยว)
const legOfTrip = async (c, tripId) => (await c.query(`${LEG} WHERE g.trip_id = $1 AND g.status = 'open' FOR UPDATE OF g`, [tripId])).rows[0] || null;
async function driverCard(c, tripId) {
  if (!(await ready(c))) return null; const g = (await c.query(`${LEG} WHERE g.trip_id = $1 AND g.status = 'open'`, [tripId])).rows[0]; if (!g) return null; const st = await settings(c); const k = (await cleans(c, [g.leg_id]))(g.leg_id); await settle(c, g.leg_id); const m = await live(c, g.leg_id); const j = m && m.state === 'taken' ? jobView(m, st, false) : null;
  return { trip_done: g.trip_status === 'done', failed: await failedBills(c, g.trip_id), clean_hours: st.clean_hours, clean: { state: k.waiting ? 'waiting' : k.done ? k.done.status : 'none', at: (k.waiting || k.done || {}).cleaned_at || null, until: cleanUntil(k.done, st), reason: k.done ? k.done.reason : null }, job: j ? { ...j, token: m.driver_token } : null };
}
async function driverAct(c, t, b) {
  await need(c); const g = await legOfTrip(c, t.trip_id); if (!g) fail(404, 'return_not_found'); const what = str(b.action); if (what === 'clean') { await clean(c, g, b, 'driver_link', 'waiting'); return null; } if (what === 'check') return check(c, g, b, 'driver_link');
  if (what === 'here') { const p = RD.cleanPoint(b); if (!p) bad('lat'); await settle(c, g.leg_id); if (await live(c, g.leg_id)) fail(409, 'return_has_job'); await c.query('UPDATE logistics.queue_return_leg SET from_lat = $2, from_lng = $3, free_at = CASE WHEN $4 THEN LEAST(free_at, now()) ELSE free_at END, updated_at = now() WHERE leg_id = $1', [g.leg_id, p.lat, p.lng, g.trip_status === 'done']); return null; } return fail(404, 'action_not_found');
}

// ------------------------------------------------------------------ ส่วนกลาง
async function admin(c) {
  if (!(await ready(c))) return { ready: false }; const s = await settings(c); const wait = (await c.query(`SELECT d.*, v.license_plate, v.plate_province, o.org_name AS owner FROM (${TDOC} WHERE status = 'waiting' ORDER BY created_at LIMIT 100) d JOIN logistics.carrier_vehicle v USING (carrier_vehicle_id) JOIN identity.organization o ON o.org_id = v.org_id ORDER BY d.created_at`)).rows; const f = await WP.filesOf(c, 'return_doc', wait.map((d) => d.truck_doc_id));
  return { ready: true, setting: { ...pub(s), w_route: s.w_route, w_cost: s.w_cost, w_time: s.w_time, w_trust: s.w_trust, docs: s.docs }, waiting: wait.map((d) => ({ ...d, files: f(d.truck_doc_id) })) };
}
async function setRules(c, b, actor) {
  await need(c); const kinds = Array.isArray(b.cargo_types) ? [...new Set(b.cargo_types.map(str))] : []; if (!kinds.length || !kinds.every((k) => TYPES.includes(k))) bad('cargo_types'); const o = (k, max, min = 1) => num(b[k], k, { min, max, dp: k === 'max_detour_km' ? 1 : 0, required: false }); const w = ['w_route', 'w_cost', 'w_time', 'w_trust'].map((k) => num(b[k], k, { min: 0, max: 100, dp: 0 })); if (w.reduce((a, z) => a + z, 0) !== 100) bad('w_route');
  await c.query('UPDATE logistics.queue_return_setting SET cargo_types = $1, allow_direct = $2, max_detour_km = $3, clean_hours = $4, answer_minutes = $5, w_route = $6, w_cost = $7, w_time = $8, w_trust = $9, updated_by = $10, updated_at = now()', [kinds, b.allow_direct === true, o('max_detour_km', 1000, 0), o('clean_hours', 168), o('answer_minutes', 1440, 5), ...w, actor]); return admin(c);
}
async function addDoc(c, b, actor) {
  await need(c); if (!TYPES.includes(str(b.cargo_type))) bad('cargo_type'); if (!['truck', 'cargo'].includes(str(b.holder))) bad('holder'); const r = await c.query('INSERT INTO logistics.queue_return_doc (cargo_type, holder, name, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [str(b.cargo_type), str(b.holder), text(b.name, 'name', 2, 150), actor]); if (!r.rowCount) fail(409, 'doc_exists'); return admin(c);
}
async function dropDoc(c, id) { await need(c); if (!isUuid(id) || !(await c.query('UPDATE logistics.queue_return_doc SET active = false WHERE doc_id = $1 AND active', [id])).rowCount) fail(404, 'doc_not_found'); return admin(c); }
async function decideDoc(c, id, b, actor) {
  await need(c); const d = isUuid(id) ? (await c.query('SELECT * FROM logistics.queue_return_truck_doc WHERE truck_doc_id = $1 FOR UPDATE', [id])).rows[0] : null; if (!d) fail(404, 'doc_not_found'); if (d.status !== 'waiting') fail(409, 'wrong_status', { status: d.status }); if (typeof b.ok !== 'boolean') bad('ok'); const why = b.ok ? null : text(b.reason, 'reason', 3, 300);
  if (b.ok) await c.query(`UPDATE logistics.queue_return_truck_doc SET status = 'replaced' WHERE carrier_vehicle_id = $1 AND lower(name) = lower($2) AND status = 'ok'`, [d.carrier_vehicle_id, d.name]); await c.query('UPDATE logistics.queue_return_truck_doc SET status = $2, reason = $3, decided_by = $4, decided_at = now() WHERE truck_doc_id = $1', [id, b.ok ? 'ok' : 'rejected', why, actor]);
  const v = (await c.query('SELECT org_id, license_plate FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [d.carrier_vehicle_id])).rows[0]; if (!b.ok) await WN.add(c, { org: v.org_id }, { ...WORK, id }, `เอกสารรถ ${v.license_plate} ยังไม่ผ่าน`, `${d.name}: ${why}`, '/logistics/dashboard.html?page=fleet'); return admin(c);
}
async function open(c, queueId, yes) { if (!(await ready(c))) fail(503, 'queue_return_not_ready'); if (yes) await setOf(c); await c.query('UPDATE logistics.queue_bill_access SET returns = $2 WHERE queue_id = $1', [queueId, yes]); }

module.exports = { ready, save, jobs, take, act, sendDoc, board, stats, offers, answer, beforePickup, beforeAssign, driverCard, driverAct, admin, setRules, addDoc, dropDoc, decideDoc, open, rank };
