/**
 * งานเรียกรถหลายจุดรับ-ส่ง และการรวมออเดอร์ (ระบบขนส่งรวม ช่วง 6 — db/grant_logistics_hub_lg6.sql)
 *   read(c, body)         ตรวจจุดและล็อต · ยอดส่งรวมของล็อตไม่เท่ายอดต้นทาง = 400 lot_balance พร้อมรายการที่ไม่ตรง
 *   preview(c, plan, o)   ลำดับจุด ระยะทาง เวลาถึง ยอดคงเหลือบนรถหลังทุกจุด ราคา และผลตรวจเงื่อนไข (checks)
 *   save(c, jobId, plan)  บันทึกจุด ล็อต และยอดรายจุด (เรียกจาก insertJob ในธุรกรรมเดียวกัน)
 *   view(c, ids)          จุด+ล็อต+ยอดจริง ของหลายงาน · board() = ฉบับก่อนรับงาน (ไม่มีชื่อ ที่อยู่ เบอร์)
 *   finishStop(c, …)      ถึงจุด / ขึ้นของ / ส่งแล้ว / ส่งไม่ได้ พร้อมยอดจริงรายล็อต · ลงที่ศูนย์ = เปิดล็อตรอตรวจรับในศูนย์
 *   mergePlan(c, jobs)    งานเดิมหลายงานของผู้เรียกรถคนเดียว → แผนเที่ยวเดียว
 *   compare(c, plan, o)   ส่งตรงแยกคัน · คันเดียวลงหลายจุด · ลงศูนย์แล้วถ่ายขึ้นรถต่อ
 * งานจุดเดียวไม่มีแถวใน logistics.work_stop และทำงานตามเดิม
 */
const crypto = require('crypto');
const FB = require('./fleetBooking');
const FP = require('./freightPricing');
const RD = require('./roadDistance');

const { httpErr } = FB;
const CARGO_TH = { chicken: 'ไก่สด', pork: 'เนื้อหมู', seafood: 'อาหารทะเล', vegetable_fruit: 'ผักผลไม้', frozen: 'แช่แข็ง', rice_produce: 'ข้าว/สินค้าเกษตร', fertilizer_input: 'ปุ๋ย/วัสดุเกษตร', drinking_water: 'น้ำดื่ม', ice: 'น้ำแข็ง', building: 'วัสดุก่อสร้าง', other: 'อื่น ๆ' };
const CLASS_TONS = { pickup: 3.5, '6w': 8, '10w': 16, trailer: 32 };   // เกณฑ์วางแผน — ตอนจัดรถใช้ความจุจริงของคันนั้น
const CLASSES = Object.keys(CLASS_TONS);
const DONE = ['loaded', 'delivered', 'returned'];
const PHONE_RE = /^\+?[0-9]{9,12}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v) => String(v ?? '').trim();
const n = (v) => (v === null || v === undefined ? null : Number(v));
const r3 = (x) => Math.round(Number(x) * 1000) / 1000;
const r2 = (x) => Math.round(Number(x) * 100) / 100;
const token = () => crypto.randomBytes(24).toString('base64url');
const bad = (field, extra) => { throw httpErr(400, 'invalid_input', { field, ...extra }); };
const baseClass = (vc) => String(vc).replace(/_reefer$/, '');
const settings = async (c) => ({ ...(await FB.settings(c)), ...(await c.query('SELECT stop_minutes, max_stops, max_detour_percent FROM logistics.transport_settings')).rows[0] });

// ---------------------------------------------------------------- อ่านแผน
function text(v, field, min, max) { const t = str(v); if (t.length < min || t.length > max) bad(field); return t || null; }
function when(v, field) { if (v === undefined || v === null || v === '') return null; const d = new Date(v); if (Number.isNaN(d.getTime())) bad(field); return d; }
const hubPlace = (h) => ({ hub_id: h.hub_id, name: h.name, address: h.address, province: h.province, lat: Number(h.lat), lng: Number(h.lng), contact_name: h.contact_name, contact_phone: h.contact_phone });
/** ศูนย์ที่ใช้เป็นจุดรับ-ส่งได้: เปิดอยู่ และเป็นของตน หรือเปิดรับผู้อื่น (โลก [DEMO] แยกจากของจริง) */
async function hubFor(c, id, org) {
  const h = UUID_RE.test(str(id)) ? (await c.query('SELECT h.*, procurement.is_demo_org(h.owner_org_id) = procurement.is_demo_org($2) AS same FROM logistics.hub h WHERE h.hub_id = $1', [id, org])).rows[0] : null;
  if (!h || !h.same || (!h.accept_public && h.owner_org_id !== org)) throw httpErr(404, 'hub_not_found');
  if (h.status !== 'active') throw httpErr(409, 'hub_not_active', { hub: h.name });
  return h;
}
async function readPlace(c, x, field, org) {
  if (x && x.hub_id) return hubPlace(await hubFor(c, x.hub_id, org));
  const s = x || {}; const pt = RD.cleanPoint(s); if (!pt) bad(`${field}.lat`);
  const phone = str(s.contact_phone).replace(/[\s-]/g, ''); if (!PHONE_RE.test(phone)) bad(`${field}.contact_phone`);
  return { hub_id: null, name: text(s.name, `${field}.name`, 0, 150), address: text(s.address, `${field}.address`, 2, 500), province: text(s.province, `${field}.province`, 2, 100), ...pt, contact_name: text(s.contact_name, `${field}.contact_name`, 2, 120), contact_phone: phone };
}
function readLot(x, i, dflt) {
  const f = `lots[${i}]`; const s = x || {};
  const quantity = Number(s.quantity); if (!(quantity > 0 && quantity < 1e8)) bad(`${f}.quantity`);
  const weight = Number(s.weight_tons); if (!(weight > 0 && weight <= 60)) bad(`${f}.weight_tons`);
  const cargo = str(s.cargo_type) || dflt; if (!Object.hasOwn(CARGO_TH, cargo)) bad(`${f}.cargo_type`);
  const t = (v) => (v === undefined || v === null || v === '' ? null : Number(v)); const lo = t(s.temp_min_c); const hi = t(s.temp_max_c);
  if ((lo === null) !== (hi === null) || (lo !== null && !(lo <= hi && lo >= -40 && hi <= 40))) bad(`${f}.temp_min_c`);
  return { lot_no: text(s.lot_no || `L${i + 1}`, `${f}.lot_no`, 1, 60), product: text(s.product, `${f}.product`, 1, 200), cargo_type: cargo, grade: text(s.grade, `${f}.grade`, 0, 60), package: text(s.package, `${f}.package`, 0, 60), quantity: r3(quantity), unit: text(s.unit, `${f}.unit`, 1, 30),
    weight_tons: r3(weight), temp_min_c: lo, temp_max_c: hi, owner_name: text(s.owner_name, `${f}.owner_name`, 0, 150), onward: s.onward || null, source_job_id: s.source_job_id || null, hub_lot_id: s.hub_lot_id || null };
}
/** ยอดรายล็อต: [{ lot_no, quantity, picked, delivered, over }] ที่ไม่ตรง */
function unbalanced(plan) {
  return plan.lots.map((l) => {
    const sum = (kind) => r3(plan.stops.filter((s) => s.kind === kind).reduce((a, s) => a + (s.lots[l.lot_no] || 0), 0));
    return { lot_no: l.lot_no, product: l.product, unit: l.unit, quantity: l.quantity, picked: sum('pickup'), delivered: sum('delivery') };
  }).map((x) => ({ ...x, over: x.delivered > x.quantity || x.picked > x.quantity })).filter((x) => x.picked !== x.quantity || x.delivered !== x.quantity);
}
/** { stops: [{ kind, hub_id | ที่อยู่…, due_from?, due_to?, lots: [{ lot_no, quantity }] }], lots: [...] } · จุดรับจุดเดียวไม่ต้องระบุยอด = รับทุกล็อต */
async function read(c, body, { org = null, dfltCargo = 'other' } = {}) {
  const b = body || {}; const cfg = await settings(c);
  if (!Array.isArray(b.lots) || !b.lots.length || b.lots.length > 60) bad('lots');
  if (!Array.isArray(b.stops) || b.stops.length < 2) bad('stops');
  if (b.stops.length > cfg.max_stops) throw httpErr(400, 'too_many_stops', { max: cfg.max_stops });
  const lots = b.lots.map((l, i) => readLot(l, i, dfltCargo));
  const seen = new Set(); for (const l of lots) { if (seen.has(l.lot_no)) throw httpErr(400, 'duplicate_lot_no', { lot_no: l.lot_no }); seen.add(l.lot_no); }
  const stops = [];
  for (const [i, s] of b.stops.entries()) {
    const kind = str(s && s.kind) || (i === 0 ? 'pickup' : 'delivery'); if (!['pickup', 'delivery'].includes(kind)) bad(`stops[${i}].kind`);
    const place = await readPlace(c, s, `stops[${i}]`, org); // eslint-disable-line no-await-in-loop
    const q = {};
    for (const x of Array.isArray(s.lots) ? s.lots : []) {
      const no = str(x && x.lot_no); const v = Number(x && x.quantity); if (!seen.has(no)) throw httpErr(400, 'unknown_lot', { lot_no: no });
      if (!(v >= 0 && v < 1e8)) bad(`stops[${i}].lots`); if (v > 0) q[no] = r3((q[no] || 0) + v);
    }
    const from = when(s.due_from, `stops[${i}].due_from`); const to = when(s.due_to, `stops[${i}].due_to`); if (from && to && to < from) bad(`stops[${i}].due_to`);
    stops.push({ kind, ...place, due_from: from, due_to: to, lots: q });
  }
  if (stops[0].kind !== 'pickup') bad('stops[0].kind');
  const picks = stops.filter((s) => s.kind === 'pickup'); if (picks.length === stops.length) bad('stops');
  if (picks.length === 1 && !Object.keys(picks[0].lots).length) for (const l of lots) picks[0].lots[l.lot_no] = l.quantity;
  const empty = stops.findIndex((s) => !Object.keys(s.lots).length); if (empty >= 0) throw httpErr(400, 'stop_without_lot', { stop: empty + 1 });
  const plan = { stops, lots }; const off = unbalanced(plan);
  if (off.length) throw httpErr(400, 'lot_balance', { lots: off });
  return plan;
}

// ---------------------------------------------------------------- ลำดับจุด
/** km[i][j] · before = [[i, j]] i ต้องมาก่อน j → ลำดับที่สั้น (greedy จากทุกจุดเริ่มที่เป็นไปได้ + ย้าย/กลับช่วง) */
function shortest(km, before, first = null) {
  const N = km.length; const pre = Array.from({ length: N }, () => []); for (const [a, b] of before) pre[b].push(a);
  const cost = (o) => o.reduce((a, x, i) => a + (i ? km[o[i - 1]][x] : 0), 0);
  const ok = (o) => { const at = []; o.forEach((x, i) => { at[x] = i; }); return (first === null || o[0] === first) && before.every(([a, b]) => at[a] < at[b]); };
  let best = null; let bestCost = Infinity;
  for (const s of first === null ? km.map((_, i) => i).filter((i) => !pre[i].length) : [first]) {
    const o = [s]; const used = new Set(o);
    while (o.length < N) {
      let pick = -1;
      for (let i = 0; i < N; i += 1) if (!used.has(i) && pre[i].every((p) => used.has(p)) && (pick < 0 || km[o[o.length - 1]][i] < km[o[o.length - 1]][pick])) pick = i;
      o.push(pick); used.add(pick);
    }
    let cur = o; let cc = cost(o);
    for (let again = true, k = 0; again && k < 60; k += 1) {
      again = false;
      for (let i = 0; i < N && !again; i += 1) for (let j = 0; j < N && !again; j += 1) {
        if (i === j) continue; // eslint-disable-line no-continue
        const moved = cur.slice(); moved.splice(j, 0, ...moved.splice(i, 1));
        const flip = i < j ? [...cur.slice(0, i), ...cur.slice(i, j + 1).reverse(), ...cur.slice(j + 1)] : null;
        for (const t of [moved, flip]) if (t && ok(t) && cost(t) < cc - 0.01) { cur = t; cc = cost(t); again = true; break; }
      }
    }
    if (cc < bestCost) { best = cur; bestCost = cc; }
  }
  return best;
}
const precedence = (stops) => stops.flatMap((a, i) => (a.kind !== 'pickup' ? [] : stops.map((b, j) => [b, j]).filter(([b]) => b.kind === 'delivery' && Object.keys(b.lots).some((k) => a.lots[k])).map(([, j]) => [i, j])));
async function arrange(plan, { keepFirst = true } = {}) {
  if (plan.stops.length < 3) return plan;
  const t = await RD.table(plan.stops); const km = t.km.map((row, i) => row.map((x, j) => x ?? RD.estimate(plan.stops[i], plan.stops[j]).distance_km));
  return { ...plan, stops: shortest(km, precedence(plan.stops), keepFirst ? 0 : null).map((i) => plan.stops[i]) };
}

// ---------------------------------------------------------------- ตรวจแผนและราคา
/** น้ำหนักและยอดบนรถหลังออกจากแต่ละจุด */
function loads(plan) {
  const on = Object.fromEntries(plan.lots.map((l) => [l.lot_no, 0])); const per = Object.fromEntries(plan.lots.map((l) => [l.lot_no, l.weight_tons / l.quantity]));
  return plan.stops.map((s) => {
    for (const [k, q] of Object.entries(s.lots)) on[k] = r3(on[k] + (s.kind === 'pickup' ? q : -q));
    return { left: { ...on }, tons: r3(Object.entries(on).reduce((a, [k, q]) => a + q * per[k], 0)), total: r3(Object.values(on).reduce((a, q) => a + q, 0)) };
  });
}
async function legs(c, stops) {
  const out = [{ km: 0, min: 0 }]; let source = 'osrm';
  for (let i = 1; i < stops.length; i += 1) { const r = await RD.route(c, stops[i - 1], stops[i]); out.push({ km: r.distance_km, min: Number(r.duration_min) || 0 }); if (r.source === 'estimate') source = 'estimate'; } // eslint-disable-line no-await-in-loop
  return { legs: out, km: r2(out.reduce((a, x) => a + x.km, 0)), min: Math.round(out.reduce((a, x) => a + x.min, 0) * 10) / 10, source };
}
const conflicts = async (c) => (await c.query('SELECT cargo_a, cargo_b, reason FROM logistics.cargo_conflict WHERE active')).rows;
const hm = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** เงื่อนไขขึ้นรถคันเดียวกัน (M10): ความจุ · สินค้าเข้ากันได้ · อุณหภูมิ · เวลา · เส้นทาง (เมื่อรวมงาน) · แยกล็อตตามผู้ซื้อ */
async function checks(c, plan, { vehicleClass, start, cfg, road, detour, cold: coldRig }) {
  const L = loads(plan); const max = Math.max(...L.map((x) => x.tons)); const cap = CLASS_TONS[baseClass(vehicleClass)]; const out = [];
  out.push({ code: 'capacity', ok: max <= cap, detail: `น้ำหนักบนรถสูงสุด ${max.toLocaleString('th-TH')} ตัน (${FP.VEHICLE_TH[vehicleClass]} วางแผนได้ ${cap} ตัน)`, max_tons: max, limit_tons: cap });
  const types = [...new Set(plan.lots.map((l) => l.cargo_type))]; const hit = (await conflicts(c)).filter((x) => types.includes(x.cargo_a) && types.includes(x.cargo_b));
  out.push({ code: 'cargo', ok: !hit.length, detail: hit.length ? hit.map((x) => `${CARGO_TH[x.cargo_a]} + ${CARGO_TH[x.cargo_b]}: ${x.reason}`).join(' · ') : types.length > 1 ? 'สินค้าขนร่วมกันได้' : 'สินค้าประเภทเดียวกัน' });
  const cold = plan.lots.filter((l) => l.temp_min_c !== null); const lo = Math.max(...cold.map((l) => l.temp_min_c)); const hi = Math.min(...cold.map((l) => l.temp_max_c)); let temp = 'ไม่ต้องควบคุมอุณหภูมิ'; let tempOk = true;
  if (cold.length) {
    temp = `ช่วงร่วม ${lo} ถึง ${hi} °C`;
    if (lo > hi) { tempOk = false; temp = `ช่วงอุณหภูมิไม่ตรงกัน: ${cold.map((l) => `${l.product} ${l.temp_min_c}–${l.temp_max_c} °C`).join(' · ')}`; } else if (!coldRig && !/_reefer$/.test(vehicleClass)) { tempOk = false; temp += ' — ต้องใช้รถตู้เย็น'; } else if (hi < 0 && plan.lots.some((l) => l.temp_min_c === null && l.cargo_type !== 'frozen')) { tempOk = false; temp += ' — มีสินค้าที่ไม่แช่แข็งปนอยู่'; }
  }
  out.push({ code: 'temperature', ok: tempOk, detail: temp, min_c: cold.length && lo <= hi ? lo : null, max_c: cold.length && lo <= hi ? hi : null });
  let t = start.getTime(); const at = [];
  plan.stops.forEach((s, i) => { t += road.legs[i].min * 60e3; if (s.due_from && t < s.due_from.getTime()) t = s.due_from.getTime(); at.push(new Date(t)); t += (i === 0 ? cfg.load_minutes : i === plan.stops.length - 1 ? cfg.unload_minutes : cfg.stop_minutes) * 60e3; });
  const late = plan.stops.map((s, i) => [s, i]).filter(([s, i]) => s.due_to && at[i] > s.due_to);
  out.push({ code: 'time', ok: !late.length, detail: late.length ? late.map(([s, i]) => `จุดที่ ${i + 1} ${s.name || s.province}: ถึง ${hm(at[i])} หลังกำหนด ${hm(s.due_to)}`).join(' · ') : plan.stops.some((s) => s.due_to) ? 'ถึงทันกำหนดทุกจุด' : 'ไม่ได้กำหนดเวลารับของ' });
  if (detour) { const lim = r2(Math.min(detour.longest * (1 + cfg.max_detour_percent / 100), detour.sum)); out.push({ code: 'route', ok: road.km <= lim, detail: `ระยะรวม ${road.km} กม. · แยกส่งรวม ${r2(detour.sum)} กม. งานไกลสุด ${detour.longest} กม. (รวมได้ไม่เกิน ${lim} กม.)` }); }
  const dest = plan.stops.filter((s) => s.kind === 'delivery').length;
  out.push({ code: 'separated', ok: true, detail: `แยก ${plan.lots.length} ล็อต ${dest} จุดส่ง ตามผู้รับ` });
  return { checks: out, at, loads: L, max, temp: cold.length && lo <= hi ? [lo, hi] : null };
}
async function price(c, { vehicleClass, km, tons, stops, surcharges = [] }) {
  const extra = Math.max(0, stops - 2); const own = (Array.isArray(surcharges) ? surcharges : []).filter((s) => str(s && s.code) !== 'extra_stop');
  const has = extra && (await c.query(`SELECT 1 FROM procurement.freight_surcharge WHERE active AND code = 'extra_stop' AND (vehicle_class IS NULL OR vehicle_class = $1)`, [vehicleClass])).rowCount;
  const lines = [...own, ...(has ? [{ code: 'extra_stop', qty: extra }] : [])];
  return { lines, q: await FP.quote(c, { vehicle_class: vehicleClass, distance_km: km, surcharges: lines, tons, job_type: 'direct' }) };
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/; const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
/** o = { vehicle_class, pickup_date, pickup_time_from, surcharges, optimize, detour, keepFirst } */
/** o.gathered = ผู้ซื้อจ่ายค่ารวบรวมสินค้าอยู่แล้ว (lib/marketGather.js) จุดรับที่เพิ่มจึงไม่คิดค่าจุดซ้ำ */
async function preview(c, plan0, o) {
  if (!FP.VEHICLE_CLASSES.includes(str(o.vehicle_class))) bad('vehicle_class');
  if (!DATE_RE.test(str(o.pickup_date))) bad('pickup_date'); const tf = str(o.pickup_time_from) || '08:00'; if (!TIME_RE.test(tf)) bad('pickup_time_from');
  const cfg = await settings(c); const plan = o.optimize ? await arrange(plan0, { keepFirst: o.keepFirst !== false }) : plan0;
  const road = await legs(c, plan.stops); const x = await checks(c, plan, { vehicleClass: o.vehicle_class, start: FB.bkk(o.pickup_date, tf), cfg, road, detour: o.detour, cold: Boolean(o.rig && o.rig.reefer === true) });
  const { lines, q } = await price(c, { vehicleClass: o.vehicle_class, km: road.km, tons: x.max, stops: o.gathered ? plan.stops.filter((s) => s.kind === 'delivery').length + 1 : plan.stops.length, surcharges: o.surcharges });
  plan.stops.forEach((s, i) => { Object.assign(s, { leg_km: road.legs[i].km, leg_min: road.legs[i].min, planned_at: x.at[i] }); });
  return { plan, checks: x.checks, ok: x.checks.every((k) => k.ok), distance_km: road.km, duration_min: Math.round((road.min + Math.max(0, plan.stops.length - 2) * cfg.stop_minutes) * 10) / 10, drive_min: road.min, source: road.source, max_tons: x.max, temp: x.temp, surcharges: lines, quote: q,
    stops: plan.stops.map((s, i) => ({ seq: i + 1, kind: s.kind, hub_id: s.hub_id, name: s.name, province: s.province, leg_km: road.legs[i].km, planned_at: x.at[i], due_from: s.due_from, due_to: s.due_to, lots: Object.entries(s.lots).map(([lot_no, quantity]) => ({ lot_no, quantity })), left_total: x.loads[i].total, left_tons: x.loads[i].tons, left: Object.entries(x.loads[i].left).map(([lot_no, quantity]) => ({ lot_no, quantity })) })) };
}
const sameUnit = (lots) => (new Set(lots.map((l) => l.unit)).size === 1 ? lots[0].unit : null);
/** ข้อมูลที่ parseJob ของงานเรียกรถต้องใช้ จากแผนที่ตรวจแล้ว */
function jobBody(pv, b) {
  const { stops, lots } = pv.plan; const a = stops[0]; const z = stops[stops.length - 1]; const heavy = lots.slice().sort((x, y) => y.weight_tons - x.weight_tons)[0]; const unit = sameUnit(lots);
  const names = [...new Set(lots.map((l) => l.product))].join(', ');
  return { ...b, cargo_type: heavy.cargo_type, cargo_desc: (str(b.cargo_desc) || (names.length < 2 ? `สินค้า ${names}` : names)).slice(0, 300), quantity: unit ? r3(lots.reduce((s, l) => s + l.quantity, 0)) : null, quantity_unit: unit, weight_tons: pv.max_tons, temp_min_c: pv.temp ? pv.temp[0] : null, temp_max_c: pv.temp ? pv.temp[1] : null, surcharges: pv.surcharges,
    origin: { ...a }, destination: { ...z, receiver_name: z.contact_name, receiver_phone: z.contact_phone } };
}
/** ใช้กับ insertJob: ระยะทางรวมของแผน + ที่จะบันทึก */
const attach = (p, pv) => ({ ...p, road: { distance_km: pv.distance_km, duration_min: pv.duration_min, source: pv.source }, multi: pv.plan });
const need = (pv) => { if (!pv.ok) throw httpErr(409, 'plan_conflict', { checks: pv.checks.filter((k) => !k.ok) }); return pv; };

async function save(c, jobId, plan) {
  const ids = {};
  for (const l of plan.lots) {
    // eslint-disable-next-line no-await-in-loop
    ids[l.lot_no] = (await c.query(`INSERT INTO logistics.work_lot (job_id, lot_no, product, cargo_type, grade, package, quantity, unit, weight_tons, temp_min_c, temp_max_c, owner_name, onward, source_job_id, hub_lot_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING lot_id`,
      [jobId, l.lot_no, l.product, l.cargo_type, l.grade, l.package, l.quantity, l.unit, l.weight_tons, l.temp_min_c, l.temp_max_c, l.owner_name, l.onward ? JSON.stringify(l.onward) : null, l.source_job_id, l.hub_lot_id])).rows[0].lot_id;
  }
  for (const [i, s] of plan.stops.entries()) {
    // eslint-disable-next-line no-await-in-loop
    const id = (await c.query(`INSERT INTO logistics.work_stop (job_id, seq, kind, hub_id, name, address, province, lat, lng, contact_name, contact_phone, due_from, due_to, leg_km, leg_min, planned_at, track_token) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING stop_id`,
      [jobId, i + 1, s.kind, s.hub_id, s.name, s.address, s.province, s.lat, s.lng, s.contact_name, s.contact_phone, s.due_from, s.due_to, s.leg_km, s.leg_min, s.planned_at, token()])).rows[0].stop_id;
    for (const [no, q] of Object.entries(s.lots)) await c.query('INSERT INTO logistics.work_stop_lot (stop_id, lot_id, qty_planned) VALUES ($1, $2, $3)', [id, ids[no], q]); // eslint-disable-line no-await-in-loop
  }
}

// ---------------------------------------------------------------- อ่านงานที่บันทึกแล้ว
/** Map(job_id → { stops, lots, on_board, tons }) เฉพาะงานที่มีหลายจุด */
async function view(c, ids) {
  if (!ids.length) return new Map();
  const S = (await c.query('SELECT s.*, h.name AS hub_name FROM logistics.work_stop s LEFT JOIN logistics.hub h ON h.hub_id = s.hub_id WHERE s.job_id = ANY($1::uuid[]) ORDER BY s.job_id, s.seq', [ids])).rows; const out = new Map();
  if (!S.length) return out;
  const L = (await c.query('SELECT * FROM logistics.work_lot WHERE job_id = ANY($1::uuid[]) ORDER BY created_at, lot_no', [ids])).rows;
  const Q = (await c.query('SELECT x.* FROM logistics.work_stop_lot x JOIN logistics.work_stop s ON s.stop_id = x.stop_id WHERE s.job_id = ANY($1::uuid[])', [ids])).rows;
  for (const id of new Set(S.map((s) => s.job_id))) {
    const lots = L.filter((l) => l.job_id === id); const plan = {}; const real = {}; for (const l of lots) { plan[l.lot_id] = 0; real[l.lot_id] = 0; }
    const stops = S.filter((s) => s.job_id === id).map((s) => {
      const q = Q.filter((x) => x.stop_id === s.stop_id);
      for (const x of q) {
        const k = x.lot_id; plan[k] = r3(plan[k] + (s.kind === 'pickup' ? 1 : -1) * Number(x.qty_planned));
        if (x.qty_good !== null) real[k] = r3(real[k] + (s.kind === 'pickup' ? Number(x.qty_good) : -(Number(x.qty_good) + Number(x.qty_damaged || 0) + Number(x.qty_missing || 0))));
      }
      return { stop_id: s.stop_id, seq: s.seq, kind: s.kind, hub_id: s.hub_id, hub_name: s.hub_name, name: s.name, address: s.address, province: s.province, lat: n(s.lat), lng: n(s.lng), contact_name: s.contact_name, contact_phone: s.contact_phone, due_from: s.due_from, due_to: s.due_to, leg_km: n(s.leg_km), planned_at: s.planned_at, eta_at: s.eta_at, status: s.status,
        arrived_at: s.arrived_at, done_at: s.done_at, received_by: s.received_by, note: s.note, seal_open: s.seal_open, seal_close: s.seal_close, confirmed_at: s.confirmed_at, track_token: s.track_token, left_plan: r3(Object.values(plan).reduce((a, b) => a + b, 0)),
        lots: q.map((x) => { const l = lots.find((y) => y.lot_id === x.lot_id); return { lot_id: x.lot_id, lot_no: l.lot_no, product: l.product, unit: l.unit, owner_name: l.owner_name, planned: Number(x.qty_planned), good: n(x.qty_good), damaged: n(x.qty_damaged), rejected: n(x.qty_rejected), missing: n(x.qty_missing) }; }).sort((a, b) => (a.lot_no < b.lot_no ? -1 : 1)) };
    });
    const moving = stops.some((s) => s.status === 'loaded');
    out.set(id, { stops, moving, lots: lots.map((l) => ({ lot_id: l.lot_id, lot_no: l.lot_no, product: l.product, cargo_type: l.cargo_type, cargo_th: CARGO_TH[l.cargo_type], grade: l.grade, package: l.package, quantity: Number(l.quantity), unit: l.unit, weight_tons: Number(l.weight_tons), temp_min_c: n(l.temp_min_c), temp_max_c: n(l.temp_max_c), owner_name: l.owner_name, source_job_id: l.source_job_id, hub_lot_id: l.hub_lot_id, onward: l.onward, on_board: real[l.lot_id] })),
      on_board: r3(Object.values(real).reduce((a, b) => a + b, 0)), on_board_tons: r3(lots.reduce((a, l) => a + real[l.lot_id] * Number(l.weight_tons) / Number(l.quantity), 0)), unit: sameUnit(lots) });
  }
  return out;
}
/** ก่อนรับงาน: ผู้ขนส่งเห็นออเดอร์ทุกรายการ จังหวัด และน้ำหนัก — ไม่เห็นชื่อผู้รับ ที่อยู่ เบอร์ */
const board = (v) => (v ? { stops: v.stops.map((s) => ({ seq: s.seq, kind: s.kind, province: s.province, hub: Boolean(s.hub_id), leg_km: s.leg_km, planned_at: s.planned_at, due_to: s.due_to, lots: s.lots.map((l) => ({ lot_no: l.lot_no, product: l.product, quantity: l.planned, unit: l.unit })) })), lots: v.lots.map((l) => ({ lot_no: l.lot_no, product: l.product, cargo_th: l.cargo_th, quantity: l.quantity, unit: l.unit, weight_tons: l.weight_tons, temp_min_c: l.temp_min_c, temp_max_c: l.temp_max_c })) } : null);
const one = async (c, id) => (await view(c, [id])).get(id) || null;
const openStops = (v) => v.stops.filter((s) => !DONE.includes(s.status));

// ---------------------------------------------------------------- ทำงานรายจุด
const qn = (v, no) => { if (v === undefined || v === null || v === '') return 0; const x = Number(v); if (!(x >= 0 && x < 1e8)) throw httpErr(400, 'invalid_quantity', { lot_no: no }); return r3(x); };
/** ยอดจริงรายล็อต · ไม่ส่งมา = ครบตามแผน */
function actuals(stop, v, given) {
  const list = Array.isArray(given) ? given : [];
  const stray = list.find((g) => !stop.lots.some((l) => l.lot_id === str(g && g.lot_id))); if (stray) throw httpErr(400, 'unknown_lot', { lot_id: str(stray.lot_id) });
  return stop.lots.map((l) => {
    const g = list.find((x) => str(x.lot_id) === l.lot_id); const at = { lot_no: l.lot_no, product: l.product, unit: l.unit, planned: l.planned };
    if (stop.kind === 'pickup') {
      const good = g ? qn(g.good, l.lot_no) : l.planned; if (good > l.planned) throw httpErr(409, 'over_lot_quantity', { ...at, got: good });
      return { ...l, good, damaged: 0, rejected: 0, missing: r3(l.planned - good) };
    }
    const on = v.lots.find((x) => x.lot_id === l.lot_id).on_board;
    if (!g) { if (on < l.planned) throw httpErr(409, 'over_on_board', { ...at, on_board: on }); return { ...l, good: l.planned, damaged: 0, rejected: 0, missing: 0 }; }
    const x = { good: qn(g.good, l.lot_no), damaged: qn(g.damaged, l.lot_no), rejected: qn(g.rejected, l.lot_no), missing: qn(g.missing, l.lot_no) }; const sum = r3(x.good + x.damaged + x.rejected + x.missing);
    if (sum > l.planned) throw httpErr(409, 'over_lot_quantity', { ...at, got: sum });
    if (sum < l.planned) throw httpErr(400, 'lot_quantity_mismatch', { ...at, got: sum });
    if (r3(x.good + x.damaged + x.rejected) > on) throw httpErr(409, 'over_on_board', { ...at, on_board: on });
    return { ...l, ...x };
  });
}
const saveActuals = async (c, stop, rows) => { for (const x of rows) await c.query('UPDATE logistics.work_stop_lot SET qty_good = $3, qty_damaged = $4, qty_rejected = $5, qty_missing = $6 WHERE stop_id = $1 AND lot_id = $2', [stop.stop_id, x.lot_id, x.good, x.damaged, x.rejected, x.missing]); }; // eslint-disable-line no-await-in-loop
/** รถรับสินค้าที่จุดแรก (งานเปลี่ยนเป็น "รับสินค้าแล้ว") — รถสำรองรับช่วงต่อ = ยอดเดิมที่ขึ้นไว้แล้ว */
async function loadFirst(c, jobId, d, at) {
  const v = await one(c, jobId); if (!v) return null; const s = v.stops[0]; if (s.status === 'loaded') return null;
  const rows = actuals(s, v, d && d.lots); if (!rows.some((x) => x.good > 0)) throw httpErr(400, 'nothing_loaded');
  await saveActuals(c, s, rows);
  await c.query(`UPDATE logistics.work_stop SET status = 'loaded', arrived_at = COALESCE(arrived_at, $2), done_at = $2, seal_close = $3, updated_at = now() WHERE stop_id = $1`, [s.stop_id, at || new Date(), str(d && d.seal_close).slice(0, 60) || null]);
  return { stop: s, rows };
}
/** job ต้องล็อกแล้ว · คืน { stop, rows, problem, left } — left = จำนวนจุดที่ยังไม่จบ */
async function finishStop(c, j, stopId, d, at = new Date()) {
  const v = await one(c, j.job_id); const s = v && v.stops.find((x) => x.stop_id === str(stopId)); if (!s) throw httpErr(404, 'stop_not_found');
  const to = str(d && d.status); const left = () => openStops(v).filter((x) => x.stop_id !== s.stop_id).length;
  if (s.status === to || (DONE.includes(s.status) && to === 'arrived')) return { stop: s, already: true, left: openStops(v).length };
  const allowed = s.kind === 'pickup' ? ['arrived', 'loaded'] : ['arrived', 'delivered', 'failed'];
  if (!allowed.includes(to)) throw httpErr(400, 'invalid_status', { valid: allowed });
  if (DONE.includes(s.status) || (s.status === 'failed' && to !== 'delivered')) throw httpErr(409, 'invalid_transition', { from: s.status, to });
  const first = s.seq === 1;
  if (first && to === 'loaded') throw httpErr(409, 'use_job_status', { status: 'picked_up' });
  if (!(first && to === 'arrived' ? ['assigned'] : ['in_transit']).includes(j.status)) throw httpErr(409, j.status === 'picked_up' ? 'depart_first' : 'job_not_active', { status: j.status });
  const note = str(d.note).slice(0, 500) || null;
  if (to === 'arrived') { await c.query(`UPDATE logistics.work_stop SET status = 'arrived', arrived_at = $2, updated_at = now() WHERE stop_id = $1`, [s.stop_id, at]); return { stop: s, left: openStops(v).length }; }
  if (to === 'failed') {
    if (!note || note.length < 3) throw httpErr(400, 'note_required');
    await c.query(`UPDATE logistics.work_stop SET status = 'failed', arrived_at = COALESCE(arrived_at, $2), done_at = $2, note = $3, updated_at = now() WHERE stop_id = $1`, [s.stop_id, at, note]);
    return { stop: s, failed: true, left: openStops(v).length };
  }
  const rows = actuals(s, v, d.lots); await saveActuals(c, s, rows);
  await c.query(`UPDATE logistics.work_stop SET status = $2, arrived_at = COALESCE(arrived_at, $3), done_at = $3, received_by = $4, note = COALESCE($5, note), seal_open = $6, seal_close = $7, eta_at = NULL, updated_at = now() WHERE stop_id = $1`,
    [s.stop_id, to, at, to === 'delivered' ? str(d.received_by).slice(0, 120) || s.contact_name : null, note, str(d.seal_open).slice(0, 60) || null, str(d.seal_close).slice(0, 60) || null]);
  if (to === 'delivered' && s.hub_id) await require('./hub').arrive(c, j, s, rows, v); // eslint-disable-line global-require
  const problem = rows.filter((x) => x.damaged || x.rejected || x.missing).map((x) => `${x.product} (${x.lot_no}): ${[['damaged', 'เสียหาย'], ['rejected', 'ปฏิเสธรับ'], ['missing', 'ขาด']].filter(([k]) => x[k]).map(([k, l]) => `${l} ${x[k]} ${x.unit}`).join(' ')}`).join(' · ');
  return { stop: s, rows, problem: problem || null, left: left() };
}
/** จุดที่ส่งไม่ได้: ส่งใหม่อีกครั้ง หรือปิดจุดเป็นสินค้าตีกลับ (ผู้เรียกรถตัดสิน) */
async function settleFailed(c, j, stopId, action, note) {
  const v = await one(c, j.job_id); const s = v && v.stops.find((x) => x.stop_id === str(stopId)); if (!s) throw httpErr(404, 'stop_not_found');
  if (s.status !== 'failed') throw httpErr(409, 'stop_not_failed'); if (j.status !== 'in_transit') throw httpErr(409, 'job_not_active');
  const to = action === 'retry' ? 'pending' : 'returned';
  await c.query('UPDATE logistics.work_stop SET status = $2, note = $3, done_at = CASE WHEN $2 = \'pending\' THEN NULL ELSE done_at END, arrived_at = CASE WHEN $2 = \'pending\' THEN NULL ELSE arrived_at END, updated_at = now() WHERE stop_id = $1', [s.stop_id, to, [s.note, str(note).slice(0, 300)].filter(Boolean).join(' · ').slice(0, 500) || null]);
  return { stop: s, status: to, left: openStops(v).length - (to === 'returned' ? 1 : 0) };
}
/** เวลาถึงของจุดที่เหลือ จากตำแหน่งรถล่าสุด · คืนนาทีถึงจุดสุดท้าย */
async function updateEta(c, j, pt, cfgMin = null) {
  const v = await one(c, j.job_id); if (!v) return null; const left = openStops(v).filter((s) => s.status !== 'failed'); if (!left.length) return null;
  const pace = Number(j.distance_km) > 0 && Number(j.duration_min) > 0 ? Math.min(6, Number(j.duration_min) / Number(j.distance_km)) : 1.2; const wait = cfgMin ?? (await settings(c)).stop_minutes; let min = 0; let at = pt;
  for (const [i, s] of left.entries()) { min += (i ? (s.leg_km || RD.estimate(at, s).distance_km) : RD.estimate(at, s).distance_km) * pace + (i ? wait : 0); at = s; await c.query('UPDATE logistics.work_stop SET eta_at = now() + make_interval(mins => $2::int) WHERE stop_id = $1', [s.stop_id, Math.round(min)]); } // eslint-disable-line no-await-in-loop
  return Math.round(min);
}
/** รถสำรองหลังรับสินค้าแล้ว: ระยะจากจุดนัดผ่านจุดที่เหลือ และน้ำหนักที่ยังอยู่บนรถ */
async function remaining(c, jobId, from) {
  const v = await one(c, jobId); if (!v) return null; const left = openStops(v); const cfg = await settings(c); const road = await legs(c, [from, ...left]);
  return { stops: left.length, distance_km: road.km, duration_min: Math.round(road.min + Math.max(0, left.length - 1) * cfg.stop_minutes), tons: v.on_board_tons };
}

// ---------------------------------------------------------------- รวมงาน
const keyOf = (p) => `${Number(p.lat).toFixed(4)},${Number(p.lng).toFixed(4)},${str(p.contact_phone)}`;
/** งานเรียกรถที่ยังไม่มีผู้รับของผู้เรียกรถคนเดียวกัน → แผนเที่ยวเดียว (จุดเดียวกันรวมเป็นจุดเดียว) */
function mergePlan(jobs) {
  const stops = new Map(); const lots = [];
  const put = (kind, p, no, q, due) => { const k = `${kind}:${keyOf(p)}`; if (!stops.has(k)) stops.set(k, { kind, hub_id: null, ...p, due_from: null, due_to: due, lots: {} }); const s = stops.get(k); s.lots[no] = q; if (due && (!s.due_to || due < s.due_to)) s.due_to = due; };
  for (const j of jobs) {
    const q = j.quantity === null ? 1 : Number(j.quantity); const unit = j.quantity === null ? 'งาน' : j.quantity_unit || 'หน่วย';
    lots.push({ lot_no: j.job_no, product: String(j.cargo_desc).slice(0, 200), cargo_type: j.cargo_type, grade: null, package: null, quantity: q, unit, weight_tons: Number(j.weight_tons), temp_min_c: n(j.temp_min_c), temp_max_c: n(j.temp_max_c), owner_name: (j.dest_name || j.receiver_name).slice(0, 150), onward: null, source_job_id: j.job_id, hub_lot_id: null });
    put('pickup', { name: j.origin_name, address: j.origin_address, province: j.origin_province, lat: Number(j.origin_lat), lng: Number(j.origin_lng), contact_name: j.origin_contact_name, contact_phone: j.origin_contact_phone }, j.job_no, q, null);
    put('delivery', { name: j.dest_name, address: j.dest_address, province: j.dest_province, lat: Number(j.dest_lat), lng: Number(j.dest_lng), contact_name: j.receiver_name, contact_phone: j.receiver_phone }, j.job_no, q, null);
  }
  const all = [...stops.values()]; return { stops: [...all.filter((s) => s.kind === 'pickup'), ...all.filter((s) => s.kind === 'delivery')], lots };
}

// ---------------------------------------------------------------- เปรียบเทียบวิธีกระจายสินค้า
const smallest = (tons, reefer) => { const k = CLASSES.find((x) => CLASS_TONS[x] >= tons); return !k ? null : reefer && k !== 'trailer' ? `${k}_reefer` : reefer ? null : k; };
async function compare(c, plan, { vehicle_class: vc, pickup_date: day, pickup_time_from: tf, hub = null, no_open: noOpen = false }) {
  const reefer = /_reefer$/.test(vc) || plan.lots.some((l) => l.temp_min_c !== null); const per = Object.fromEntries(plan.lots.map((l) => [l.lot_no, l.weight_tons / l.quantity])); const a = plan.stops[0]; const drops = plan.stops.filter((s) => s.kind === 'delivery');
  if (plan.stops.filter((s) => s.kind === 'pickup').length > 1) throw httpErr(400, 'single_pickup_only');
  const trips = async (from, list) => {
    let total = 0; let km = 0; let min = 0; const trucks = [];
    for (const s of list) {
      const tons = r3(Object.entries(s.lots).reduce((x, [k, q]) => x + q * per[k], 0)); const cls = smallest(tons, reefer); if (!cls) return { why: `${s.name || s.province}: ไม่มีรถขนาดที่รับ ${tons} ตันได้ในคันเดียว` };
      const r = await RD.route(c, from, s); const q = await FP.quote(c, { vehicle_class: cls, distance_km: r.distance_km, tons, job_type: 'direct' }); // eslint-disable-line no-await-in-loop
      total += q.freight_price; km += r.distance_km; min = Math.max(min, Number(r.duration_min) || 0); trucks.push({ vehicle_class: cls, vehicle_name: q.vehicle_name, to: s.name || s.province, tons, distance_km: r.distance_km, price: q.freight_price });
    }
    return { price: r2(total), distance_km: r2(km), minutes: Math.round(min), trucks };
  };
  const opt = async (key, title, fn) => { try { const x = await fn(); return x.why ? { key, title, ok: false, why: x.why } : { key, title, ok: true, ...x }; } catch (e) { if (!e.body) throw e; return { key, title, ok: false, why: e.body.error === 'no_pricing_rule' ? 'ยังไม่มีตารางราคาของรถขนาดนี้' : e.body.error }; } };
  const cfg = await settings(c); const out = [];
  out.push(await opt('direct', 'ส่งตรง แยกรถตามปลายทาง', () => trips(a, drops)));
  out.push(await opt('multi', 'รถคันเดียว ลงหลายจุด', async () => {
    if (noOpen && drops.length > 1) return { why: 'ห้ามเปิดซีลระหว่างทาง — ลงหลายจุดไม่ได้' };
    const pv = await preview(c, { stops: plan.stops.map((s) => ({ ...s })), lots: plan.lots }, { vehicle_class: vc, pickup_date: day, pickup_time_from: tf, optimize: true });
    if (!pv.ok) return { why: pv.checks.filter((k) => !k.ok).map((k) => k.detail).join(' · ') };
    return { price: pv.quote.freight_price, distance_km: pv.distance_km, minutes: Math.round(pv.duration_min), trucks: [{ vehicle_class: vc, vehicle_name: pv.quote.vehicle_name, to: `${drops.length} จุด`, tons: pv.max_tons, distance_km: pv.distance_km, price: pv.quote.freight_price }] };
  }));
  out.push(await opt('hub', hub ? `ลงที่ศูนย์ ${hub.name} แล้วถ่ายขึ้นรถต่อ` : 'ลงที่ศูนย์แล้วถ่ายขึ้นรถต่อ', async () => {
    if (!hub) return { why: 'เลือกศูนย์รับส่งสินค้าก่อน' };
    const h = hubPlace(hub); const tons = r3(plan.lots.reduce((x, l) => x + l.weight_tons, 0)); if (tons > CLASS_TONS[baseClass(vc)]) return { why: `น้ำหนักรวม ${tons} ตัน เกินรถที่เลือก` };
    if (reefer && !hub.cold_storage) return { why: 'ศูนย์นี้ไม่มีห้องเย็น' };
    const r = await RD.route(c, a, h); const q = await FP.quote(c, { vehicle_class: vc, distance_km: r.distance_km, tons, job_type: 'direct' }); const far = drops.filter((s) => RD.estimate(h, s).distance_km > 2); const on = await trips(h, far); if (on.why) return on;
    return { price: r2(q.freight_price + on.price), distance_km: r2(r.distance_km + on.distance_km), minutes: Math.round((Number(r.duration_min) || 0) + cfg.unload_minutes + cfg.load_minutes + on.minutes), trucks: [{ vehicle_class: vc, vehicle_name: q.vehicle_name, to: hub.name, tons, distance_km: r.distance_km, price: q.freight_price }, ...on.trucks] };
  }));
  const can = out.filter((x) => x.ok); const cheap = can.length ? Math.min(...can.map((x) => x.price)) : null; const fast = can.length ? Math.min(...can.map((x) => x.minutes)) : null;
  return out.map((x) => (x.ok ? { ...x, cheapest: x.price === cheap, fastest: x.minutes === fast } : x));
}

module.exports = { CARGO_TH, CLASS_TONS, DONE, settings, hubFor, hubPlace, read, readPlace, unbalanced, shortest, arrange, loads, preview, need, jobBody, attach, save, view, board, one, openStops, actuals, loadFirst, finishStop, settleFailed, updateEta, remaining, mergePlan, compare, conflicts };
