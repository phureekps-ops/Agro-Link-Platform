/**
 * ของหนักและวัสดุก่อสร้าง ช่วง 6 (grant_market_build_mk6.sql) — ใช้กับคำสั่งซื้อทุกหมวด
 *   shipQuote()   ค่าส่งเหมาเที่ยวจากตารางของสาขา: น้ำหนัก ปริมาตร ความยาว ทางเข้า และเครน ตรวจพร้อมกัน → จำนวนเที่ยว × ราคาต่อเที่ยว
 *   split()       แบ่งของลงรถตามความจุ (ถุง เส้น ก้อน ไม่ตัดครึ่ง) · plan() บันทึกแผนเที่ยว · sendTrip() ส่งตามแผนทีละเที่ยว
 *   weigh()       ใบชั่งต้นทาง/ปลายทาง: สุทธิ = น้ำหนักรวม − รถเปล่า · weighed() จำนวนที่คิดเงินได้จากใบชั่งตามฐานที่ตกลง
 *   over()        น้ำหนักเกินที่ส่ง: ในเกณฑ์คิดตามจริง เกินเกณฑ์รอผู้ซื้อยืนยัน · ask()/decide() ค่าใช้จ่ายเพิ่ม ไม่อยู่ในยอดจนกว่าผู้ซื้อตกลง
 *   shortage()    ของขาดหรือถูกปฏิเสธ: ผู้ซื้อเลือกให้ส่งชดเชย หรือปิดส่วนขาดแล้วปรับยอด — ไม่คิดค่ารถเที่ยวชดเชยเอง
 */
const M = require('./marketCore');
const RD = require('./roadDistance');
const { CLASS_TONS } = require('./multiStop');
const { VEHICLE_TH } = require('./freightPricing');

const { fail, bad, str, num, text, isUuid } = M;
const sale = () => require('./marketSale'); // eslint-disable-line global-require
const r3 = (n) => Math.round((n + Number.EPSILON) * 1000) / 1000; const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const CLASSES = ['pickup', '6w', '10w', 'trailer']; const rank = (v) => CLASSES.indexOf(v);
const LOOSE = ['ตัน', 'กก.', 'กิโลกรัม', 'ลบ.ม.', 'คิว', 'ลิตร', 'เมตร', 'ตร.ม.'];   // หน่วยที่แบ่งย่อยได้
const FACT = { ตัน: { kg: 1000 }, 'กก.': { kg: 1 }, กิโลกรัม: { kg: 1 }, 'ลบ.ม.': { m3: 1 }, คิว: { m3: 1 } };

/** ทางเข้าพื้นที่ส่ง: รถใหญ่สุดที่เข้าได้ และต้องมีเครนหรือไม่ · ไม่กรอก = ไม่ทราบ */
function readAccess(v) {
  const o = v && typeof v === 'object' ? v : {}; const max = str(o.max_vehicle) || null; if (max && !CLASSES.includes(max)) bad('max_vehicle'); return { max_vehicle: max, crane: o.crane === true, note: text(o.note, 'access_note', 0, 300) };
}
const accessOk = (a, v) => !a || ((!a.max_vehicle || rank(v.vehicle_class) <= rank(a.max_vehicle)) && (!a.crane || v.crane));

/** แบ่งของลงรถ · lines = [{ line_id, name, qty, unit, kg, m3, len }] ต่อหน่วย · cap = { tons, m3, len } → { trips, missing, problems } */
function split(lines, cap) {
  const missing = []; const problems = [];
  for (const l of lines) { if (!l.kg) missing.push({ name: l.name, what: 'weight' }); if (cap.m3 && !l.m3) missing.push({ name: l.name, what: 'volume' }); if (cap.len && l.len && l.len > cap.len) problems.push({ name: l.name, what: 'too_long', limit: cap.len, value: l.len }); if (l.kg && !LOOSE.includes(l.unit) && l.kg > cap.tons * 1000) problems.push({ name: l.name, what: 'too_heavy', limit: cap.tons, value: l.kg / 1000 }); if (cap.m3 && l.m3 && !LOOSE.includes(l.unit) && l.m3 > cap.m3) problems.push({ name: l.name, what: 'too_big', limit: cap.m3, value: l.m3 }); }
  if (problems.length || lines.some((l) => !l.kg)) return { trips: [], missing, problems };
  const trips = []; let t = null; const open = () => { t = { kg: 0, m3: 0, lines: [] }; trips.push(t); };
  for (const l of lines) {
    let left = l.qty; const loose = LOOSE.includes(l.unit) || !Number.isInteger(l.qty);
    while (left > 1e-9) {
      if (!t) open(); let n = Math.min(left, (cap.tons * 1000 - t.kg) / l.kg); if (cap.m3 && l.m3) n = Math.min(n, (cap.m3 - t.m3) / l.m3); n = loose ? Math.floor(n * 1000 + 1e-6) / 1000 : Math.floor(n + 1e-9);
      if (n <= 0) { if (!t.lines.length) return { trips: [], missing, problems: [{ name: l.name, what: 'too_heavy', limit: cap.tons, value: l.kg / 1000 }] }; open(); } else { t.lines.push({ line_id: l.line_id, qty: r3(n) }); t.kg += n * l.kg; t.m3 += n * (l.m3 || 0); left = r3(left - n); }
      if (trips.length > 500) return { trips: [], missing, problems: [{ name: l.name, what: 'too_many_trips' }] };
    }
  }
  return { trips: trips.map((x) => ({ lines: x.lines, tons: r3(x.kg / 1000), m3: r3(x.m3) })), missing, problems };
}
const RATE = `SELECT rate_id, branch_id, vehicle_class, crane, max_tons::float8 AS max_tons, max_m3::float8 AS max_m3, max_len_m::float8 AS max_len_m, base_price::float8 AS base_price, incl_km::float8 AS incl_km, per_km::float8 AS per_km, max_km::float8 AS max_km, active FROM market.ship_rate`;
const rates = async (c, branch, all) => (await c.query(`${RATE} WHERE branch_id = $1 ${all ? '' : 'AND active'} ORDER BY array_position(ARRAY['pickup', '6w', '10w', 'trailer'], vehicle_class), crane`, [branch])).rows;
/** ราคาส่งถึงที่จากตารางเหมาเที่ยว · from/to = พิกัด · ไม่มีตารางหรือข้อมูลไม่พอ = null (ร้านแจ้งค่าส่งเองตามเดิม) */
async function shipQuote(c, branch, from, to, lines) {
  const list = await rates(c, branch); if (!list.length || lines.some((l) => !l.kg)) return null; let km; try { km = (await RD.route(c, from, { lat: to.lat, lng: to.lng })).distance_km; } catch (e) { if (e && e.status) return null; throw e; }
  let best = null;
  for (const r of list) {
    if (!accessOk(to.access, r) || (r.max_km !== null && km > r.max_km) || (r.max_m3 && lines.some((l) => !l.m3)) || (r.max_len_m && lines.some((l) => l.len && l.len > r.max_len_m))) continue; // eslint-disable-line no-continue
    const s = split(lines, { tons: r.max_tons, m3: r.max_m3, len: r.max_len_m }); if (!s.trips.length) continue; // eslint-disable-line no-continue
    const per = cents(r.base_price + Math.max(km - r.incl_km, 0) * r.per_km); const total = cents(per * s.trips.length); if (!best || total < best.total || (total === best.total && s.trips.length < best.trips)) best = { vehicle_class: r.vehicle_class, vehicle: VEHICLE_TH[r.vehicle_class], crane: r.crane, max_tons: r.max_tons, trips: s.trips.length, per_trip: per, total, km };
  }
  return best;
}
async function saveRate(c, branch, b) {
  const vc = str(b.vehicle_class); if (!CLASSES.includes(vc)) bad('vehicle_class'); const o = { required: false, above: true }; const max = num(b.max_tons, 'max_tons', { above: true, max: 60, dp: 2 }); const v = [branch, vc, b.crane === true, max, num(b.max_m3, 'max_m3', { ...o, max: 200, dp: 2 }), num(b.max_len_m, 'max_len_m', { ...o, max: 30, dp: 2 }), num(b.base_price, 'base_price', { dp: 2, max: 1e6 }), num(b.incl_km ?? 0, 'incl_km', { dp: 1, max: 2000 }), num(b.per_km ?? 0, 'per_km', { dp: 2, max: 1e4 }), num(b.max_km, 'max_km', { ...o, max: 2000, dp: 1 }), b.active !== false];
  await c.query(`INSERT INTO market.ship_rate (branch_id, vehicle_class, crane, max_tons, max_m3, max_len_m, base_price, incl_km, per_km, max_km, active) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (branch_id, vehicle_class, crane) DO UPDATE SET max_tons = $4, max_m3 = $5, max_len_m = $6, base_price = $7, incl_km = $8, per_km = $9, max_km = $10, active = $11, updated_at = now()`, v);
}

// ------------------------------------------------------------------ แผนเที่ยว
const LINES = `SELECT line_id, name, unit, weight_kg::float8 AS kg, volume_m3::float8 AS m3, length_m::float8 AS len, unit_price::float8 AS price, weigh_basis, weigh_tol::float8 AS tol, (qty - moving_qty - accepted_qty - dropped_qty)::float8 AS "left" FROM market.sale_line WHERE sale_id = $1 ORDER BY name`;
const linesOf = async (c, s) => (await c.query(LINES, [s.sale_id])).rows;
const LIVE_JOB = `EXISTS (SELECT 1 FROM procurement.transport_job j WHERE j.source_type = 'market' AND j.source_ref = t.sale_id || ':t' || t.trip_id AND j.status NOT IN ('delivered', 'completed', 'cancelled'))`;
const TRIP = `SELECT t.trip_id, t.seq, t.vehicle_class, t.crane, t.max_tons::float8 AS max_tons, t.lines, to_char(t.plan_date, 'YYYY-MM-DD') AS plan_date, t.note, t.status, t.delivery_id, t.acked, ${LIVE_JOB} AS called FROM market.sale_trip t`;
const planner = (s) => (s.mode === 'buyer_arranges' ? 'buyer' : 'seller');
/** เสนอการแบ่งเที่ยวจากของที่ยังไม่ส่งและยังไม่อยู่ในแผน */
async function suggest(c, s, b) {
  const vc = str(b.vehicle_class) || (s.ship_quote || {}).vehicle_class || '10w'; if (!CLASSES.includes(vc)) bad('vehicle_class'); const crane = b.crane === true || Boolean(!b.vehicle_class && (s.ship_quote || {}).crane); const rate = (await rates(c, s.branch_id)).find((r) => r.vehicle_class === vc && (!crane || r.crane)); const tons = num(b.max_tons, 'max_tons', { above: true, max: 60, dp: 2, required: false }) || (rate ? rate.max_tons : CLASS_TONS[vc]);
  const busy = (await c.query(`${TRIP} WHERE t.sale_id = $1 AND t.status = 'plan' AND ${LIVE_JOB}`, [s.sale_id])).rows; const need = (await linesOf(c, s)).map((l) => ({ ...l, qty: r3(l.left - busy.reduce((n, t) => n + t.lines.filter((x) => x.line_id === l.line_id).reduce((q, x) => q + Number(x.qty), 0), 0)) })).filter((l) => l.qty > 0); if (!need.length) fail(409, 'nothing_left');
  const r = split(need, { tons, m3: rate && rate.max_m3, len: rate && rate.max_len_m }); return { vehicle_class: vc, crane, max_tons: tons, ...r };
}
/** บันทึกแผนทั้งชุด แทนแผนเดิมที่ยังไม่ได้ส่งและยังไม่เรียกรถ */
async function plan(c, s, side, b, actor) {
  const S = sale(); S.needConfirmed(s); if (side !== planner(s)) fail(403, 'not_your_request'); if (await S.roundOf(c, s)) fail(409, 'in_round'); const all = await linesOf(c, s); const list = Array.isArray(b.trips) ? b.trips : []; if (list.length > 200) bad('trips');
  const keep = (await c.query(`${TRIP} WHERE t.sale_id = $1 AND t.status = 'plan' AND ${LIVE_JOB}`, [s.sale_id])).rows; const used = new Map(); const add = (id, q) => used.set(id, r3((used.get(id) || 0) + q)); keep.forEach((t) => t.lines.forEach((x) => add(x.line_id, Number(x.qty)))); const rs = await rates(c, s.branch_id); const unknown = new Map(); const access = (s.deliver_to || {}).access || null; const rows = [];
  list.forEach((t, i) => {
    const at = { trip: i + 1 }; const vc = str(t.vehicle_class); if (!CLASSES.includes(vc)) bad('vehicle_class', at); const crane = t.crane === true; const rate = rs.find((r) => r.vehicle_class === vc && (!crane || r.crane)); const tons = num(t.max_tons, 'max_tons', { above: true, max: 60, dp: 2, required: false }) || (rate ? rate.max_tons : CLASS_TONS[vc]); const seen = new Set();
    const ls = (Array.isArray(t.lines) ? t.lines : []).map((x) => { const l = all.find((z) => z.line_id === str(x && x.line_id)) || bad('lines', at); if (seen.has(l.line_id)) bad('lines', at); seen.add(l.line_id); return { l, qty: num(x.qty, 'qty', { above: true }) }; }); if (!ls.length) bad('lines', at);
    // ตรวจทุกข้อพร้อมกัน: น้ำหนัก ปริมาตร ความยาว ชนิดรถ ทางเข้า และเครน
    if (!accessOk(access, { vehicle_class: vc, crane })) fail(409, access.crane && !crane ? 'crane_needed' : 'vehicle_too_big', { ...at, max_vehicle: access.max_vehicle });
    const kg = ls.reduce((n, x) => n + (x.l.kg || 0) * x.qty, 0); if (kg > tons * 1000 + 0.5) fail(409, 'too_heavy', { ...at, tons: r3(kg / 1000), limit: tons }); const m3 = ls.reduce((n, x) => n + (x.l.m3 || 0) * x.qty, 0); if (rate && rate.max_m3 && m3 > rate.max_m3 + 1e-6) fail(409, 'too_big', { ...at, m3: r3(m3), limit: rate.max_m3 }); const long = rate && rate.max_len_m && ls.find((x) => x.l.len > rate.max_len_m); if (long) fail(409, 'too_long', { ...at, name: long.l.name, limit: rate.max_len_m });
    for (const x of ls) { add(x.l.line_id, x.qty); if (!x.l.kg) unknown.set(`w${x.l.line_id}`, { name: x.l.name, what: 'weight' }); if (rate && rate.max_m3 && !x.l.m3) unknown.set(`v${x.l.line_id}`, { name: x.l.name, what: 'volume' }); } if (s.mode !== 'pickup' && !(access && access.max_vehicle)) unknown.set('a', { what: 'access' });
    const day = str(t.plan_date) || null; if (day && (!M.isDate(day) || day < S.today())) bad('plan_date', at); rows.push([vc, crane, tons, JSON.stringify(ls.map((x) => ({ line_id: x.l.line_id, qty: x.qty }))), day, text(t.note, 'note', 0, 300)]);
  });
  for (const [id, q] of used) { const l = all.find((z) => z.line_id === id); if (q > l.left + 1e-9) fail(409, 'more_than_left', { name: l.name, left: l.left }); } if (unknown.size && b.ack !== true) fail(409, 'confirm_needed', { missing: [...unknown.values()] });
  await c.query(`DELETE FROM market.sale_trip t WHERE t.sale_id = $1 AND t.status = 'plan' AND NOT ${LIVE_JOB}`, [s.sale_id]); let seq = (await c.query('SELECT COALESCE(max(seq), 0)::int AS n FROM market.sale_trip WHERE sale_id = $1', [s.sale_id])).rows[0].n;
  for (const r of rows) { seq += 1; await c.query('INSERT INTO market.sale_trip (sale_id, seq, vehicle_class, crane, max_tons, lines, plan_date, note, acked, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [s.sale_id, seq, ...r, unknown.size ? JSON.stringify([...unknown.values()]) : null, actor]); } // eslint-disable-line no-await-in-loop
  await S.bump(c, s); await S.say(c, s, 'trips_planned', actor, { reason: `${rows.length} เที่ยว` });
}
const tripOf = async (c, s, id, lock = true) => (isUuid(id) ? (await c.query(`${TRIP} WHERE t.trip_id = $1 AND t.sale_id = $2 ${lock ? 'FOR UPDATE OF t' : ''}`, [id, s.sale_id])).rows[0] : null) || fail(404, 'trip_not_found');
/** ส่งตามแผน: จำนวนตั้งต้นจากแผน แก้ได้ตามของที่ขึ้นรถจริง */
async function sendTrip(c, s, id, b, actor) {
  const S = sale(); const t = await tripOf(c, s, id); if (t.status !== 'plan') return t.delivery_id; const d = await S.send(c, s, { ...b, request_id: `trip:${t.trip_id}`.slice(0, 80).replace(':', '-'), lines: Array.isArray(b.lines) && b.lines.length ? b.lines : t.lines }, actor); await c.query(`UPDATE market.sale_trip SET status = 'sent', delivery_id = $2 WHERE trip_id = $1`, [t.trip_id, d]); return d;
}

// ------------------------------------------------------------------ ใบชั่ง
const readTicket = (v) => { const gross = num(v.gross_kg, 'gross_kg', { above: true, dp: 2, max: 2e5 }); const tare = num(v.tare_kg, 'tare_kg', { dp: 2, max: 2e5 }); if (gross <= tare) bad('gross_kg'); return { gross, tare, no: text(v.ticket_no, 'ticket_no', 0, 60) }; };
/** บันทึกใบชั่งของเที่ยว · ต้นทางร้านเป็นผู้บันทึก · แก้ได้จนกว่าผู้ซื้อบันทึกรับ ใบเดิมเก็บไว้ */
async function weigh(c, s, d, side, list, actor) {
  const v = Array.isArray(list) ? list : []; if (!v.length) return; if (v.length > 50) bad('weigh'); const ok = new Map((await c.query('SELECT DISTINCT l.line_id, l.weigh_basis FROM market.delivery_line x JOIN market.sale_line l USING (line_id) WHERE x.delivery_id = $1', [d.delivery_id])).rows.map((r) => [r.line_id, r.weigh_basis])); if (d.status === 'received') fail(409, 'wrong_status', { status: d.status });
  for (const x of v) {
    /* eslint-disable no-await-in-loop */
    const id = str(x && x.line_id); if (!ok.get(id)) bad('weigh'); const point = str(x.point) || (side === 'seller' && d.status === 'sent' ? 'origin' : 'destination'); if (!['origin', 'destination'].includes(point)) bad('point'); if (point === 'origin' && side !== 'seller') fail(403, 'not_your_request'); const t = readTicket(x);
    const old = (await c.query('SELECT * FROM market.weigh_ticket WHERE delivery_id = $1 AND line_id = $2 AND point = $3 AND replaced_at IS NULL FOR UPDATE', [d.delivery_id, id, point])).rows[0]; if (old && Number(old.gross_kg) === t.gross && Number(old.tare_kg) === t.tare && (old.ticket_no || null) === t.no) continue; // eslint-disable-line no-continue
    if (old) await c.query('UPDATE market.weigh_ticket SET replaced_at = now() WHERE ticket_id = $1', [old.ticket_id]);
    await c.query('INSERT INTO market.weigh_ticket (delivery_id, line_id, point, gross_kg, tare_kg, ticket_no, side, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [d.delivery_id, id, point, t.gross, t.tare, t.no, side, actor]); await sale().say(c, s, 'weighed', actor, { trip: d.trip_no, amount: undefined, reason: `${point === 'origin' ? 'ต้นทาง' : 'ปลายทาง'} สุทธิ ${(t.gross - t.tare).toLocaleString('th-TH')} กก.${old ? ' (แก้ใบเดิม)' : ''}` });
    /* eslint-enable no-await-in-loop */
  }
}
/** จำนวนตามใบชั่งของฐานที่ตกลง ต่อบรรทัดที่คิดตามน้ำหนัก → Map(line_id → { qty | null, tol }) */
async function weighed(c, d) {
  return new Map((await c.query(`SELECT l.line_id, l.weigh_basis AS basis, l.weigh_tol::float8 AS tol, round(w.net_kg / l.weight_kg, 3)::float8 AS qty FROM (SELECT DISTINCT line_id FROM market.delivery_line WHERE delivery_id = $1) x JOIN market.sale_line l USING (line_id) LEFT JOIN market.weigh_ticket w ON w.delivery_id = $1 AND w.line_id = l.line_id AND w.point = l.weigh_basis AND w.replaced_at IS NULL WHERE l.weigh_basis IS NOT NULL`, [d.delivery_id])).rows.map((r) => [r.line_id, r]));
}
/** น้ำหนักจริงมากกว่าที่ส่ง: คิดเพิ่มเองเฉพาะที่อยู่ในเกณฑ์ */
async function over(c, s, d, lineId, extra, sent, tol, actor) {
  const l = (await c.query('SELECT name, unit, unit_price::float8 AS price FROM market.sale_line WHERE line_id = $1', [lineId])).rows[0]; const amount = cents(extra * l.price); if (amount <= 0) return; const label = `น้ำหนักเกิน ${l.name} ${extra.toLocaleString('th-TH', { maximumFractionDigits: 3 })} ${l.unit} เที่ยวที่ ${d.trip_no}`.slice(0, 120); const fine = extra <= sent * (tol / 100) + 1e-9;
  await c.query(`INSERT INTO market.sale_extra (sale_id, kind, label, reason, amount, delivery_id, line_id, qty, status, created_by, decided_by, decided_at) VALUES ($1, 'overweight', $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $8 = 'accepted' THEN now() END) ON CONFLICT DO NOTHING`, [s.sale_id, label, fine ? `ไม่เกินเกณฑ์ ${tol}%` : `เกินเกณฑ์ ${tol}% ต้องให้ผู้ซื้อยืนยัน`, amount, d.delivery_id, lineId, extra, fine ? 'accepted' : 'open', actor, fine ? 'system' : null]);
  if (fine) await bill(c, s, { kind: 'overweight', label, amount, line_id: lineId, qty: extra }, actor); else await sale().notify(c, s, 'buyer', 'น้ำหนักเกินเกณฑ์ รอคุณยืนยัน', `${s.sale_no} ${label} ${amount.toLocaleString('th-TH')} บาท`);
}
/** ลงยอดค่าใช้จ่ายที่ตกลงแล้ว และตัดสต๊อกส่วนที่เกินเท่าที่มี */
async function bill(c, s, x, actor) {
  await c.query('INSERT INTO market.sale_charge (sale_id, kind, label, amount) VALUES ($1, $2, $3, $4)', [s.sale_id, x.kind, x.label, x.amount]); if (x.kind !== 'overweight' || s.tail_id) return; let left = Number(x.qty);
  for (const l of (await c.query('SELECT l.lot_id, (l.on_hand - l.reserved)::float8 AS free FROM market.lot l JOIN market.sale_line n ON n.product_id = l.product_id WHERE n.line_id = $1 AND l.branch_id = $2 AND l.tail_id IS NULL AND l.on_hand > l.reserved ORDER BY l.lot_id FOR UPDATE OF l', [x.line_id, s.branch_id])).rows) { if (left <= 0) break; const k = r3(Math.min(left, l.free)); left = r3(left - k); await M.move(c, l.lot_id, { kind: 'adjust', hand: -k, reason: 'น้ำหนักที่ส่งจริงมากกว่าที่ตัดไว้', ref: s.sale_no, actor }); } // eslint-disable-line no-await-in-loop
}

// ------------------------------------------------------------------ ค่าใช้จ่ายเพิ่ม
async function ask(c, s, b, actor) {
  const S = sale(); S.needConfirmed(s); if ((await c.query(`SELECT count(*)::int AS n FROM market.sale_extra WHERE sale_id = $1 AND status = 'open'`, [s.sale_id])).rows[0].n >= 5) fail(409, 'extra_limit', { max: 5 }); const label = text(b.label, 'label', 2, 120); const amount = num(b.amount, 'amount', { above: true, dp: 2, max: 1e8 }); const reason = text(b.reason, 'reason', 3, 500);
  const id = (await c.query(`INSERT INTO market.sale_extra (sale_id, kind, label, reason, amount, created_by) VALUES ($1, 'extra', $2, $3, $4, $5) RETURNING extra_id`, [s.sale_id, label, reason, amount, actor])).rows[0].extra_id; await S.bump(c, s); await S.say(c, s, 'extra_asked', actor, { amount, reason: label }); await S.notify(c, s, 'buyer', 'ร้านขอเก็บค่าใช้จ่ายเพิ่ม รอคุณยืนยัน', `${s.sale_no} ${label} ${amount.toLocaleString('th-TH')} บาท — ${reason}`); return id;
}
async function decide(c, s, side, id, act, b, actor) {
  const S = sale(); const x = isUuid(id) ? (await c.query('SELECT * FROM market.sale_extra WHERE extra_id = $1 AND sale_id = $2 FOR UPDATE', [id, s.sale_id])).rows[0] : null; if (!x) fail(404, 'extra_not_found'); if ((act === 'withdraw') !== (side === 'seller')) fail(403, 'not_your_request'); const to = { accept: 'accepted', decline: 'declined', withdraw: 'withdrawn' }[act];
  if (x.status !== 'open') { if (x.status === to) return; fail(409, 'extra_decided', { status: x.status }); } if (!x.job_id) S.needConfirmed(s); const why = text(b.answer, 'answer', act === 'decline' ? 3 : 0, 500); await c.query('UPDATE market.sale_extra SET status = $2, answer = $3, decided_by = $4, decided_at = now() WHERE extra_id = $1', [id, to, why, actor]); if (x.job_id) await require('./marketJob').extraDone(c, x, to); else if (act === 'accept') await bill(c, s, x, actor); // eslint-disable-line global-require
 
  await S.bump(c, s); await S.say(c, s, `extra_${to}`, actor, { amount: Number(x.amount), reason: x.label }); await S.notify(c, s, side === 'buyer' ? 'seller' : 'buyer', { accept: 'ผู้ซื้อตกลงค่าใช้จ่ายเพิ่ม', decline: 'ผู้ซื้อไม่ตกลงค่าใช้จ่ายเพิ่ม', withdraw: 'ร้านถอนค่าใช้จ่ายเพิ่ม' }[act], `${s.sale_no} ${x.label}${why ? ` — ${why}` : ''}`); await S.settle(c, s, actor);
}

// ------------------------------------------------------------------ ของขาด
const SHORT = `SELECT l.line_id, l.name, l.unit, LEAST(l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty, COALESCE((SELECT sum(x.qty_rejected + x.qty_missing) FROM market.delivery_line x JOIN market.delivery d USING (delivery_id) WHERE x.line_id = l.line_id AND d.status = 'received' AND NOT d.came_back), 0) - l.short_closed)::float8 AS short FROM market.sale_line l WHERE l.sale_id = $1 ORDER BY l.name`;
const shorts = async (c, s) => (await c.query(SHORT, [s.sale_id])).rows.filter((l) => l.short > 0);
async function shortage(c, s, b, actor) {
  const S = sale(); S.needConfirmed(s); await S.linesOf(c, s); const list = await shorts(c, s); if (!list.length) fail(409, 'nothing_short'); const act = str(b.action); if (!['resend', 'close'].includes(act)) bad('action'); const what = list.map((l) => `${l.name} ${l.short.toLocaleString('th-TH')} ${l.unit}`).join(', ');
  if (act === 'resend') { await S.say(c, s, 'resend_asked', actor, { reason: what.slice(0, 300) }); await S.bump(c, s); await S.notify(c, s, 'seller', 'ผู้ซื้อขอให้ส่งของที่ขาด', `${s.sale_no} ${what} — ค่ารถเพิ่มต้องให้ผู้ซื้อยืนยันก่อน`); return; }
  if ((await c.query(`SELECT 1 FROM market.sale_change WHERE sale_id = $1 AND status IN ('open', 'escalated')`, [s.sale_id])).rowCount) fail(409, 'change_open'); const rd = await S.roundOf(c, s); if (rd && rd.status === 'called') fail(409, 'in_round', { round_no: rd.round_no });
  for (const l of list) await c.query('UPDATE market.sale_line SET dropped_qty = dropped_qty + $2, short_closed = short_closed + $2 WHERE line_id = $1', [l.line_id, l.short]); // eslint-disable-line no-await-in-loop
  await S.release(c, s, actor, (await S.linesOf(c, s)).map((l) => [l.line_id, l.left])); await S.bump(c, s); await S.say(c, s, 'short_closed', actor, { reason: what.slice(0, 300) }); await S.notify(c, s, 'seller', 'ผู้ซื้อปิดส่วนที่ขาดแล้ว', `${s.sale_no} ${what} ปรับยอดให้แล้ว`); await S.settle(c, s, actor);
}

// ------------------------------------------------------------------ ส่วนในหน้าคำสั่งซื้อ
async function ofSale(c, s, side, lines, jobs) {
  const trips = (await c.query(`${TRIP} WHERE t.sale_id = $1 ORDER BY t.seq`, [s.sale_id])).rows.map((t) => { const g = t.lines.map((x) => { const l = lines.find((z) => z.line_id === x.line_id) || {}; return { ...x, qty: Number(x.qty), name: l.name, unit: l.unit, kg: l.weight_kg }; }); return { ...t, vehicle: VEHICLE_TH[t.vehicle_class], lines: g, tons: g.every((x) => x.kg) ? r3(g.reduce((n, x) => n + x.kg * x.qty, 0) / 1000) : null, job: jobs.find((j) => j.ref === `t${t.trip_id}` && j.status !== 'cancelled') || null }; });
  const tickets = (await c.query('SELECT w.ticket_id, w.delivery_id, w.line_id, w.point, w.gross_kg::float8 AS gross_kg, w.tare_kg::float8 AS tare_kg, w.net_kg::float8 AS net_kg, w.ticket_no, w.side, w.created_at, w.replaced_at IS NOT NULL AS replaced, round(w.net_kg / l.weight_kg, 3)::float8 AS qty, l.unit FROM market.weigh_ticket w JOIN market.delivery d USING (delivery_id) JOIN market.sale_line l ON l.line_id = w.line_id WHERE d.sale_id = $1 ORDER BY w.created_at', [s.sale_id])).rows;
  const extras = (await c.query('SELECT extra_id, job_id, kind, label, reason, amount::float8 AS amount, qty::float8 AS qty, status, answer, created_at, decided_at FROM market.sale_extra WHERE sale_id = $1 ORDER BY created_at DESC', [s.sale_id])).rows; const short = s.status === 'confirmed' ? await shorts(c, s) : []; const left = lines.some((l) => l.left > 0); const conf = s.status === 'confirmed';
  return { plan_trips: trips, tickets, extras, short, can: side === 'team' ? {} : { plan: conf && left && side === planner(s) && s.mode !== 'pickup' && !s.tail_id, short: side === 'buyer' && short.length > 0, extra: side === 'seller' && conf, decide_extra: side === 'buyer' && conf } };
}
module.exports = { CLASSES, LOOSE, FACT, readAccess, accessOk, split, rates, saveRate, shipQuote, suggest, plan, tripOf, sendTrip, weigh, weighed, over, ask, decide, shorts, shortage, ofSale, linesOf, r3, cents };
