/**
 * ส่งเข้าคิวรถ (db/grant_market_queue_ship_qs1.sql) — ร้านนำกล่องไปส่งที่คิวรถ คิวส่งต่อถึงจังหวัดปลายทาง
 *   ราคา     ต่อกล่องตามจังหวัดและน้ำหนักที่เจ้าของคิวตั้งเอง (lib/queueParcel.js) · ผู้ซื้อเห็นก่อนสั่ง และเก็บไว้ในคำสั่งซื้อ (sale.ship_quote ที่ via = queue)
 *   ใครจ่าย  buyer = ผู้ซื้อจ่ายให้คิวเอง (วิธีส่งเดิม buyer_arranges) · shop = รวมในบิลร้าน (seller_delivers มีค่าส่ง) · free = ครบจำนวนที่ร้านออกให้ (seller_delivers ค่าส่ง 0)
 *            เงินจ่ายตรงทุกแบบ AgroLink ไม่ถือเงิน
 *   คิวไหน   ผู้ซื้อเลือกจากคิวในระบบ หรือระบุคิวนอกระบบ (ชื่อ เบอร์) ซึ่งไม่มีราคาให้ดู · ฝ่ายที่จ่ายค่าส่งเป็นผู้เปลี่ยนคิวได้ก่อนของออกจากร้าน
 *   ยังไม่ได้รัน SQL = ไม่มีตัวเลือกนี้ อย่างอื่นทำงานเหมือนเดิม
 */
const M = require('./marketCore');
const WN = require('./workNotify');
const { haversineKm } = require('./logisticsTracking');
const { TH_PROVINCE_NAME } = require('./thProvinces');
const { fail, bad, str, isUuid, text, num } = M;

const sales = () => require('./marketSale'); // eslint-disable-line global-require
const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const PAGE = '/logistics/dashboard.html?page=queue-parcels';
/** หน่วยขายที่เป็นกล่องอยู่แล้ว ใช้น้ำหนักต่อหน่วยของสินค้าได้เลย */
const BOX_UNITS = ['กล่อง', 'ลัง', 'กระสอบ', 'เข่ง'];
let on = false;
async function ready(c) { if (!on) on = (await c.query(`SELECT to_regclass('market.queue_drop') IS NOT NULL AS ok`)).rows[0].ok; return on; }
const isQueue = (s) => Boolean(s && s.ship_quote && s.ship_quote.via === 'queue');
/** ตัดคำสั่งซื้อที่ส่งเข้าคิวออกจากงานจัดรถและรอบส่ง */
const NOT_QUEUE = (s = 's') => `COALESCE(${s}.ship_quote->>'via', '') <> 'queue'`;
const notQueue = (s) => { if (isQueue(s)) fail(409, 'queue_ship', { sale_no: s.sale_no, queue: s.ship_quote.name }); };

// ------------------------------------------------------------------ กล่องและราคา
const PACK = 'units_per_box::float8 AS units_per_box, box_kg::float8 AS box_kg, kind, ice, cold_hours';
async function packOf(c, id) { return (await ready(c)) ? (await c.query(`SELECT ${PACK} FROM market.product_pack WHERE product_id = $1`, [id])).rows[0] || null : null; }
/** items = [{ product_id, qty }] → จำนวนกล่องและน้ำหนัก · missing = สินค้าที่ร้านยังไม่บอกการแพ็ก */
async function boxesOf(c, items) {
  const rows = new Map((await c.query(`SELECT p.product_id, p.name, p.unit, p.weight_kg::float8 AS kg, p.temp_min_c IS NOT NULL AS cold, p.temp_max_c::float8 AS hi, k.cargo_type, x.units_per_box::float8 AS units_per_box, x.box_kg::float8 AS box_kg, x.kind, x.ice, x.cold_hours FROM market.product p JOIN market.category k USING (category_code) LEFT JOIN market.product_pack x USING (product_id) WHERE p.product_id = ANY($1::uuid[])`, [items.map((i) => i.product_id)])).rows.map((r) => [r.product_id, r]));
  const out = { boxes: [], n: 0, kg: 0, missing: [], cargo: [], cold: false, cold_hours: null };
  for (const i of items) {
    const p = rows.get(i.product_id); const per = p.box_kg ? p.units_per_box : BOX_UNITS.includes(p.unit) && p.kg ? 1 : null; const kg = p.box_kg || p.kg;
    if (!out.cargo.includes(p.cargo_type)) out.cargo.push(p.cargo_type); if (!per) { out.missing.push(p.name); continue; } // eslint-disable-line no-continue
    const n = Math.ceil(i.qty / per - 1e-9); out.boxes.push({ name: p.name, n, kg, kind: p.kind || null, ice: Boolean(p.ice) }); out.n += n; out.kg = cents(out.kg + n * kg);
    if (p.cold) { out.cold = true; const h = p.cold_hours || 0; out.cold_hours = out.cold_hours === null ? h : Math.min(out.cold_hours, h); }
  }
  return out;
}
/** ค่าส่งของกล่องทั้งหมดไปจังหวัดเดียว ตามแบบส่ง · กล่องหนักเกินทุกแถว = ส่งไม่ได้ (null) */
function priceOf(rates, min, boxes) {
  let sum = 0; let hours = 0; let note = null;
  for (const b of boxes) { const r = rates.filter((x) => x.max_kg >= b.kg).sort((x, y) => x.max_kg - y.max_kg || x.price - y.price)[0]; if (!r) return null; sum += r.price * b.n; hours = Math.max(hours, r.hours); note = r.point_note || note; }
  return boxes.length ? { freight: cents(Math.max(sum, min)), hours, point_note: note, min_used: sum < min } : null;
}
const QUEUES = `SELECT CASE WHEN q.province='สมุทรสาคร' AND (to_jsonb(p)->>'mahachai_depart')::time>=p.cutoff THEN left(to_jsonb(p)->>'mahachai_depart',5) END AS mahachai_depart, q.queue_id, q.owner_org_id, q.name, q.hub_name, q.province, q.contact_phone AS phone, q.cargo_types, q.open_days, p.address, p.lat::float8 AS lat, p.lng::float8 AS lng, to_char(p.drop_from, 'HH24:MI') AS drop_from, to_char(p.cutoff, 'HH24:MI') AS cutoff, p.cold, p.min_charge::float8 AS min_charge, p.pay_how, p.note,
    (SELECT json_agg(json_build_object('deliver', r.deliver, 'point_note', r.point_note, 'max_kg', r.max_kg, 'price', r.price, 'hours', r.hours)) FROM logistics.queue_parcel_rate r WHERE r.queue_id = q.queue_id AND r.active AND $1 = ANY(r.provinces)) AS rates
   FROM logistics.truck_queue q JOIN logistics.queue_parcel p USING (queue_id) JOIN identity.organization o ON o.org_id = q.owner_org_id
  WHERE q.status = 'active' AND p.active AND o.kyb_status = 'Verified' AND procurement.is_demo_org(q.owner_org_id) = procurement.is_demo_org($2)`;
/** คิวที่ส่งถึงจังหวัดนี้ได้ ใกล้ร้านก่อน · from = { org_id, province_code, lat, lng, radius_km } */
async function options(c, from, province, b) {
  const rows = (await c.query(QUEUES, [province, from.org_id])).rows; const out = []; const at = from.lat === null ? null : { lat: from.lat, lng: from.lng };
  for (const { rates, min_charge: min, cargo_types: cargo, owner_org_id: _o, ...q } of rows) {
    const km = at && q.lat !== null ? Math.round(haversineKm(at, q) * 10) / 10 : null; if (!rates || (cargo.length && b.cargo.some((k) => !cargo.includes(k))) || !(q.province === TH_PROVINCE_NAME[from.province_code] || (km !== null && km <= from.radius_km))) continue; // eslint-disable-line no-continue
    for (const deliver of ['door', 'point']) { const p = priceOf(rates.filter((r) => r.deliver === deliver), min, b.boxes); if (p) out.push({ ...q, km, deliver, ...p, warn_cold: b.cold && !q.cold && (b.cold_hours || 0) < p.hours }); }
  }
  return out.sort((x, y) => (x.warn_cold - y.warn_cold) || x.freight - y.freight || x.hours - y.hours);
}

// ------------------------------------------------------------------ เงื่อนไขของร้าน
const RULE = 'active, buyer_pays, in_bill, other_queue, free_boxes, radius_km';
const OFF = { active: false, buyer_pays: true, in_bill: true, other_queue: true, free_boxes: null, radius_km: 60 };
const ruleOf = async (c, branch) => ((await ready(c)) ? (await c.query(`SELECT ${RULE} FROM market.branch_queue WHERE branch_id = $1`, [branch])).rows[0] || OFF : OFF);
async function saveRule(c, branch, b, actor) {
  if (!(await ready(c))) fail(503, 'queue_ship_not_ready'); const v = { active: b.active === true, buyer_pays: b.buyer_pays !== false, in_bill: b.in_bill !== false, other_queue: b.other_queue !== false, free_boxes: num(b.free_boxes, 'free_boxes', { min: 1, max: 1e4, dp: 0, required: false }), radius_km: num(b.radius_km ?? 60, 'radius_km', { min: 1, max: 500, dp: 0 }) };
  if (v.active && !v.buyer_pays && !v.in_bill) bad('pay');
  await c.query(`INSERT INTO market.branch_queue (branch_id, ${RULE}, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (branch_id) DO UPDATE SET active = EXCLUDED.active, buyer_pays = EXCLUDED.buyer_pays, in_bill = EXCLUDED.in_bill, other_queue = EXCLUDED.other_queue, free_boxes = EXCLUDED.free_boxes, radius_km = EXCLUDED.radius_km, updated_by = EXCLUDED.updated_by, updated_at = now()`, [branch, v.active, v.buyer_pays, v.in_bill, v.other_queue, v.free_boxes, v.radius_km, actor]);
  return v;
}
/** คิวรับฝากกล่องใกล้สาขา ให้ร้านเห็นก่อนเปิดใช้ */
async function near(c, br, radius) {
  if (!(await ready(c))) return []; const at = { lat: Number(br.lat), lng: Number(br.lng) };
  return (await c.query(`SELECT q.queue_id, q.name, q.hub_name, q.province, q.contact_phone AS phone, p.address, p.lat::float8 AS lat, p.lng::float8 AS lng, p.cold, to_char(p.cutoff, 'HH24:MI') AS cutoff, (SELECT count(DISTINCT v)::int FROM logistics.queue_parcel_rate r CROSS JOIN LATERAL unnest(r.provinces) v WHERE r.queue_id = q.queue_id AND r.active) AS provinces
     FROM logistics.truck_queue q JOIN logistics.queue_parcel p USING (queue_id) JOIN identity.organization o ON o.org_id = q.owner_org_id WHERE q.status = 'active' AND p.active AND o.kyb_status = 'Verified' AND procurement.is_demo_org(q.owner_org_id) = procurement.is_demo_org($1) LIMIT 500`, [br.org_id])).rows
    .map((q) => ({ ...q, km: q.lat === null || br.lat === null ? null : Math.round(haversineKm(at, q) * 10) / 10 })).filter((q) => q.province === TH_PROVINCE_NAME[br.province_code] || (q.km !== null && q.km <= radius)).sort((a, b) => (a.km ?? 1e4) - (b.km ?? 1e4)).slice(0, 30);
}
async function savePack(c, id, b, actor) {
  if (!(await ready(c))) fail(503, 'queue_ship_not_ready'); if (b.none === true) { await c.query('DELETE FROM market.product_pack WHERE product_id = $1', [id]); return; }
  const kind = str(b.kind) || 'foam'; if (!['foam', 'carton', 'crate', 'bag'].includes(kind)) bad('kind');
  await c.query(`INSERT INTO market.product_pack (product_id, units_per_box, box_kg, kind, ice, cold_hours, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (product_id) DO UPDATE SET units_per_box = EXCLUDED.units_per_box, box_kg = EXCLUDED.box_kg, kind = EXCLUDED.kind, ice = EXCLUDED.ice, cold_hours = EXCLUDED.cold_hours, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [id, num(b.units_per_box, 'units_per_box', { above: true, max: 1e5 }), num(b.box_kg, 'box_kg', { above: true, dp: 2, max: 1e4 }), kind, b.ice === true, num(b.cold_hours, 'cold_hours', { min: 1, max: 240, dp: 0, required: false }), actor]);
}

// ------------------------------------------------------------------ ผู้ซื้อเลือกก่อนสั่ง
const BRANCH = 'SELECT b.branch_id, b.org_id, b.name, b.province_code, b.lat::float8 AS lat, b.lng::float8 AS lng FROM market.branch b WHERE b.branch_id = $1';
/** POST /market/queue-options { branch_id, province, lines: [{ product_id, qty }] } */
async function forBuyer(c, buyer, b) {
  const id = str(b.branch_id); const br = isUuid(id) ? (await c.query(`${BRANCH} AND b.status = 'active'`, [id])).rows[0] : null; if (!br) fail(404, 'branch_not_found');
  const rule = await ruleOf(c, id); const closed = { on: false, queues: [] }; if (!rule.active || buyer.type === 'member') return closed; const { radius_km: radius, active: _a, ...pay } = rule;
  const items = (Array.isArray(b.lines) ? b.lines : []).map((l) => ({ product_id: str(l && l.product_id), qty: num(l && l.qty, 'qty', { above: true }) })); if (!items.length || items.length > 50 || items.some((i) => !isUuid(i.product_id))) bad('lines');
  const own = new Set((await c.query(`SELECT p.product_id FROM market.product_branch pb JOIN market.product p USING (product_id) WHERE pb.branch_id = $1 AND pb.selling AND p.status = 'active' AND p.product_id = ANY($2::uuid[])`, [id, items.map((i) => i.product_id)])).rows.map((r) => r.product_id)); if (items.some((i) => !own.has(i.product_id))) bad('lines');
  const box = await boxesOf(c, items); const province = str(b.province); const known = Object.values(TH_PROVINCE_NAME).includes(province);
  return { on: true, ...pay, boxes: box.boxes, n: box.n, kg: box.kg, missing: box.missing, free: Boolean(rule.free_boxes && !box.missing.length && box.n >= rule.free_boxes), province: known ? province : null, queues: known && !box.missing.length ? await options(c, { ...br, radius_km: radius }, province, box) : [] };
}
function readOther(v) {
  const phone = str(v.phone).replace(/[\s-]/g, ''); if (!/^\+?[0-9]{9,12}$/.test(phone)) bad('queue_phone'); return { name: text(v.name, 'queue_name', 3, 120), phone, address: text(v.address, 'queue_address', 0, 200) };
}
/** ขั้นแรกของใบเสนอราคา: ตรวจสิทธิ์และเลือกวิธีส่งเดิมที่ตรงกัน · rows = [{ product_id, qty }] ของสาขานี้ */
async function pick(c, branch, v, rows, { closed = false } = {}) {
  if (!(await ready(c))) fail(503, 'queue_ship_not_ready'); if (closed) fail(409, 'queue_shop_only'); const rule = await ruleOf(c, branch); if (!rule.active) fail(409, 'queue_off'); const pay = str(v.pay); if (!['buyer', 'shop'].includes(pay)) bad('pay');
  const box = await boxesOf(c, rows); const other = v.other ? readOther(v.other) : null; if (other && !rule.other_queue) fail(409, 'queue_off'); if (!other && !isUuid(str(v.queue_id))) bad('queue_id');
  const free = !other && Boolean(rule.free_boxes) && !box.missing.length && box.n >= rule.free_boxes; if (!free && !(pay === 'buyer' ? rule.buyer_pays : rule.in_bill)) fail(409, 'queue_pay_closed', { pay });
  return { rule, box, other, queue_id: other ? null : str(v.queue_id), deliver: str(v.deliver) === 'point' ? 'point' : 'door', pay: free ? 'free' : pay, mode: free || pay === 'shop' ? 'seller_delivers' : 'buyer_arranges' };
}
/** ขั้นที่สอง: ราคาจริงของคิวที่เลือก → เก็บใน ship_quote */
async function shipOf(c, branch, p, province) {
  const base = { via: 'queue', pay: p.pay, boxes: p.box.boxes, n: p.box.n, kg: p.box.kg, province };
  if (p.other) return { ...base, queue_id: null, ...p.other, freight: null, total: p.pay === 'shop' ? null : 0 };
  if (p.box.missing.length) fail(409, 'pack_missing', { names: p.box.missing }); const br = (await c.query(BRANCH, [branch])).rows[0];
  const q = (await options(c, { ...br, radius_km: p.rule.radius_km }, province, p.box)).find((x) => x.queue_id === p.queue_id && x.deliver === p.deliver); if (!q) fail(409, 'queue_not_available', { province });
  return { ...q, queue_province: q.province, ...base, total: p.pay === 'shop' ? q.freight : 0 };
}

// ------------------------------------------------------------------ คำสั่งซื้อ
const moving = async (c, s) => (await c.query(`SELECT 1 FROM market.delivery WHERE sale_id = $1 AND status <> 'received' LIMIT 1`, [s.sale_id])).rowCount > 0;
const payerSide = (s) => (isQueue(s) ? (s.ship_quote.pay === 'buyer' ? 'buyer' : 'seller') : s.mode === 'buyer_arranges' ? 'buyer' : null);
async function mayChange(c, s, side, left) { return ['placed', 'confirmed'].includes(s.status) && !s.tail_id && !s.recipient_id && left && payerSide(s) === side && !(side === 'seller' && s.status !== 'confirmed') && await ready(c) && (await ruleOf(c, s.branch_id)).active && !(await moving(c, s)); }
const leftOf = async (c, s) => (await c.query('SELECT product_id, (qty - moving_qty - accepted_qty - dropped_qty)::float8 AS qty FROM market.sale_line WHERE sale_id = $1 AND qty > moving_qty + accepted_qty + dropped_qty', [s.sale_id])).rows;
/** ฝ่ายที่จ่ายค่าส่งเปลี่ยนคิว · ยอดที่ผู้ซื้อจ่ายร้านไม่เปลี่ยน */
async function change(c, s, side, b, actor) {
  const S = sales(); const items = await leftOf(c, s); if (!(await mayChange(c, s, side, items.length > 0))) fail(409, 'queue_locked'); await require('./marketTruck').free(c, s); // eslint-disable-line global-require
  const rule = await ruleOf(c, s.branch_id); const pay = isQueue(s) ? s.ship_quote.pay : 'buyer'; if (!isQueue(s) && !rule.buyer_pays) fail(409, 'queue_pay_closed', { pay });
  const box = await boxesOf(c, items); const other = b.other ? readOther(b.other) : null; if (other && side === 'buyer' && !rule.other_queue) fail(409, 'queue_off'); if (!other && !isUuid(str(b.queue_id))) bad('queue_id');
  const x = await shipOf(c, s.branch_id, { rule, box, other, queue_id: other ? null : str(b.queue_id), deliver: str(b.deliver) === 'point' ? 'point' : 'door', pay }, s.deliver_to.province); const total = isQueue(s) ? s.ship_quote.total : 0;
  await S.bump(c, s, 'ship_quote = $2', [JSON.stringify({ ...x, total })]); await S.say(c, s, 'queue_set', actor, { reason: x.name }); await S.notify(c, s, side === 'buyer' ? 'seller' : 'buyer', 'เปลี่ยนคิวรถที่ส่งของ', `${s.sale_no} ส่งที่ ${x.name}`);
}
/** คิวที่เลือกเปลี่ยนได้ของคำสั่งซื้อนี้ */
async function forSale(c, s, side) {
  const items = await leftOf(c, s); if (!(await mayChange(c, s, side, items.length > 0))) fail(409, 'queue_locked'); const rule = await ruleOf(c, s.branch_id); const box = await boxesOf(c, items); const br = (await c.query(BRANCH, [s.branch_id])).rows[0];
  return { on: true, other_queue: side === 'seller' || rule.other_queue, boxes: box.boxes, n: box.n, kg: box.kg, missing: box.missing, free: false, province: s.deliver_to.province, queues: box.missing.length ? [] : await options(c, { ...br, radius_km: rule.radius_km }, s.deliver_to.province, box) };
}
const tellOwner = async (c, queueId, id, title, body) => { const o = (await c.query('SELECT owner_org_id AS org FROM logistics.truck_queue WHERE queue_id = $1', [queueId])).rows[0]; if (o && o.org) await WN.add(c, { org: o.org }, { kind: 'queue_drop', id }, title, body, PAGE); };
/** ร้านนำของไปส่งที่คิว: ส่งของที่เหลือทั้งหมดครั้งเดียว */
async function send(c, s, b, actor) {
  const S = sales(); const x = s.ship_quote; const rid = str(b.request_id); if (rid) { const d = (await c.query('SELECT delivery_id FROM market.delivery WHERE sale_id = $1 AND request_id = $2', [s.sale_id, rid])).rows[0]; if (d) return d.delivery_id; }
  const items = (await S.linesOf(c, s)).filter((l) => l.left > 0); if (!items.length) fail(409, 'nothing_left'); const box = await boxesOf(c, items.map((l) => ({ product_id: l.product_id, qty: l.left }))); const n = num(b.boxes ?? (box.n || undefined), 'boxes', { min: 1, max: 1e4, dp: 0 });
  // ส่งซ้ำแทนของที่ขาดหรือไม่รับ เป็นค่าใช้จ่ายของร้าน ผู้ซื้อไม่จ่ายซ้ำ
  const first = !(await c.query(`SELECT 1 FROM market.queue_drop WHERE sale_id = $1 AND status NOT IN ('refused', 'returned') LIMIT 1`, [s.sale_id])).rowCount; let freight = x.freight; let fee = 0; let cold = null;
  if (x.queue_id) {
    const br = (await c.query(BRANCH, [s.branch_id])).rows[0]; const q = (await options(c, { ...br, radius_km: 1e5 }, x.province, box.missing.length ? { ...box, boxes: x.boxes } : box)).find((o) => o.queue_id === x.queue_id && o.deliver === x.deliver); if (!q) fail(409, 'queue_closed', { queue: x.name }); if (!first) freight = q.freight; cold = q.warn_cold;
    fee = Number(((await c.query(`SELECT fee_percent FROM procurement.transport_service_fee WHERE service_key = 'queue_parcel' AND active`)).rows[0] || { fee_percent: 0 }).fee_percent);
  }
  const phone = str(x.phone).replace(/[\s-]/g, ''); const id = await S.send(c, s, { ...b, lines: items.map((l) => ({ line_id: l.line_id, qty: l.left })), vehicle: (/^คิว/.test(x.name) ? x.name : `คิวรถ ${x.name}`).slice(0, 60), driver: '', driver_phone: /^\+?[0-9]{9,12}$/.test(phone) ? phone : '' }, actor, { queue: true });
  await c.query(`INSERT INTO market.queue_drop (delivery_id, sale_id, queue_id, queue_name, payer, freight, fee_percent, boxes, kg) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [id, s.sale_id, x.queue_id, x.name, first && x.pay === 'buyer' ? 'buyer' : 'shop', freight, fee, n, box.kg || null]);
  if (x.queue_id) await tellOwner(c, x.queue_id, id, 'ร้านกำลังนำกล่องมาส่งที่คิว', `${s.sale_no} ${n} กล่อง ไป${x.province}${cold ? ' · ของต้องแช่เย็น' : ''}`); return id;
}
/** ของถึงผู้รับหรือผู้รับตรวจนับแล้ว: ปิดรายการของคิวและคิดค่าธรรมเนียม */
async function landed(c, id) {
  if (!(await ready(c))) return; await c.query(`UPDATE market.queue_drop SET status = 'arrived', arrived_at = now(), updated_at = now() WHERE delivery_id = $1 AND status IN ('sent', 'received', 'loaded')`, [id]); await c.query('SELECT logistics.charge_queue_drop($1)', [id]);
}
const DROP = `SELECT delivery_id, queue_id, queue_name, payer, freight::float8 AS freight, boxes, kg::float8 AS kg, status, boxes_got, plate, driver_phone, reason, freight_got::float8 AS freight_got, freight_got_at, received_at, loaded_at, arrived_at FROM market.queue_drop WHERE sale_id = $1 ORDER BY created_at DESC`;
/** สำหรับหน้าคำสั่งซื้อ · ship = ที่เลือกไว้ พร้อมข้อมูลคิวล่าสุด */
async function ofSale(c, s, side, lines) {
  const can = side !== 'team' && await mayChange(c, s, side, lines.some((l) => l.left > 0)); if (!isQueue(s)) return can ? { ship: null, can_change: true } : null; const x = s.ship_quote;
  const now = x.queue_id ? (await c.query(`SELECT q.contact_phone AS phone, p.address, p.lat::float8 AS lat, p.lng::float8 AS lng, to_char(p.drop_from, 'HH24:MI') AS drop_from, to_char(p.cutoff, 'HH24:MI') AS cutoff, p.pay_how, p.note, q.open_days, q.status = 'active' AND p.active AS open FROM logistics.truck_queue q JOIN logistics.queue_parcel p USING (queue_id) WHERE q.queue_id = $1`, [x.queue_id])).rows[0] : null;
  const left = lines.filter((l) => l.left > 0); const box = left.length ? await boxesOf(c, left.map((l) => ({ product_id: l.product_id, qty: l.left }))) : null;
  return { ship: { ...x, ...(now || {}) }, drops: (await c.query(DROP, [s.sale_id])).rows, next: box && { n: box.n, kg: box.kg, boxes: box.boxes }, can_change: can };
}
module.exports = { ready, isQueue, NOT_QUEUE, notQueue, packOf, boxesOf, priceOf, options, ruleOf, saveRule, near, savePack, forBuyer, pick, shipOf, forSale, change, send, landed, ofSale, cents };
