/**
 * รถคันเดียวส่งหลายบ้าน (AgroLink Longevity ช่วง 1 · db/grant_longevity_food_lv2.sql)
 *   ร้านเลือกคำสั่งซื้อที่พร้อมส่งจากสาขาเดียวกัน → งานเรียกรถในพื้นที่หนึ่งงาน หนึ่งบ้านต่อหนึ่งจุดส่ง (lib/localDelivery.js ราคา จัดลำดับจุด หารถ ของเดิมทั้งหมด)
 *   ร้านจ่ายค่ารถให้ผู้ขนส่งโดยตรง ตามอัตราของงานเรียกรถ · ค่าส่งที่ลูกค้าจ่ายเป็นไปตามคำสั่งซื้อเดิม
 *   รถรับของแล้ว → บันทึกส่งของทุกใบ · ส่งถึงบ้านไหน → ใบนั้นเป็นส่งถึงแล้ว · ยกเลิกรถก่อนรับของ → คำสั่งซื้อกลับมารอส่ง
 */
const M = require('./marketCore');
const S = require('./marketSale');
const OD = require('./onDemand');
const LD = require('./localDelivery');
const DC = require('./districtCold');
const MS = require('./multiStop');
const WP = require('./workProof');
const Areas = require('./pickupAreas');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, num, isUuid } = M;
const FOOD = ['fresh', 'water', 'ice'];
let there = false;
async function ready(c) { if (!there) there = (await c.query(`SELECT to_regclass('market.truck_sale') IS NOT NULL AS ok`)).rows[0].ok; return there; }
const need = async (c) => { if (!(await ready(c))) fail(503, 'not_ready'); };
const caller = (me, x) => ({ type: 'organization', col: 'requester_org_id', id: me, actor: x.actor });
const stall = async (c, branch) => ((await c.query(`SELECT to_regclass('provincial.wholesale_stall') IS NOT NULL AS ok`)).rows[0].ok ? (await c.query('SELECT district_code FROM provincial.wholesale_stall WHERE branch_id = $1', [branch])).rows[0] : null);

/** เรียกรถได้ไหมที่สาขานี้ และอำเภอที่ไปรับของ */
async function options(c, b) {
  if (!(await ready(c)) || !(await LD.ready(c))) return { open: false }; const s = await OD.setting(c); const max = s.max_drops || 1; const st = await stall(c, b.branch_id); const own = st && Areas.valid(b.province_code, st.district_code) ? st.district_code : null;
  return { open: s.booking_open === true && max > 1 && (await OD.provinces(c)).includes(b.province_code), max_drops: max, district_code: own, districts: Object.entries(Areas.districts[b.province_code] || {}), schedule_max_days: s.schedule_max_days };
}
/** คำสั่งซื้อที่เลือก: ตรวจเงื่อนไขทุกใบ และรวมน้ำหนัก อุณหภูมิ */
async function pick(c, me, x, v, kg = {}) {
  const ids = Array.isArray(v) ? [...new Set(v.map(str))] : []; if (ids.length < 2 || ids.length > 30 || ids.some((i) => !isUuid(i))) bad('sale_ids');
  const rows = (await c.query('SELECT * FROM market.sale WHERE sale_id = ANY($1::uuid[]) AND seller_org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) ORDER BY sale_id FOR UPDATE', [ids, me, x.branches])).rows; if (rows.length !== ids.length) fail(404, 'order_not_found'); if (new Set(rows.map((r) => r.branch_id)).size > 1) fail(409, 'truck_one_branch');
  const homes = []; const blank = [];
  for (const id of ids) {
    /* eslint-disable no-await-in-loop */
    const s = rows.find((r) => r.sale_id === id); if (s.mode !== 'seller_delivers' || s.tail_id || s.fuel) fail(409, 'wrong_mode', { sale_no: s.sale_no }); await S.gate(c, s); if (await S.roundOf(c, s)) fail(409, 'in_round', { sale_no: s.sale_no }); await free(c, s);
    const lines = (await c.query(`SELECT l.name, l.unit, l.category_code, (l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty)::float8 AS left, l.weight_kg::float8 AS kg, l.weigh_basis, k.group_code, p.temp_min_c::float8 AS lo, p.temp_max_c::float8 AS hi FROM market.sale_line l JOIN market.product p USING (product_id) JOIN market.category k ON k.category_code = l.category_code WHERE l.sale_id = $1 AND l.qty > l.moving_qty + l.accepted_qty + l.dropped_qty ORDER BY l.name`, [id])).rows;
    if (!lines.length) fail(409, 'nothing_left', { sale_no: s.sale_no }); if (lines.some((l) => l.weigh_basis === 'origin')) fail(409, 'truck_weigh', { sale_no: s.sale_no });
    const given = kg && str(kg[id]) !== '' ? num(kg[id], 'kg', { above: true, dp: 2, max: 20000 }) : null; const sum = lines.every((l) => l.kg) ? Math.max(0.01, Math.round(lines.reduce((a, l) => a + l.left * l.kg, 0) * 100) / 100) : null; const w = given ?? sum; if (w === null) blank.push({ sale_id: id, sale_no: s.sale_no, name: s.deliver_to.contact_name });
    homes.push({ s, lines, kg: w });
    /* eslint-enable no-await-in-loop */
  }
  if (blank.length) fail(409, 'truck_weight_needed', { sales: blank }); return homes;
}
/** market = ตรวจงานเรียกรถรายคำสั่งซื้อแบบเดิมด้วย */
async function free(c, s, { market = true } = {}) {
  await require('./stallBundle').free(c, s); // eslint-disable-line global-require
  if (!(await ready(c))) return; const t = (await c.query(`SELECT j.job_no FROM market.truck_sale t JOIN procurement.transport_job j USING (job_id) WHERE t.sale_id = $1 AND t.status = 'waiting'`, [s.sale_id])).rows[0]; if (t) fail(409, 'on_truck', { sale_no: s.sale_no, job_no: t.job_no });
  if (market && (await c.query(`SELECT 1 FROM procurement.transport_job WHERE source_type = 'market' AND source_ref LIKE $1 || ':%' AND status IN ('open', 'assigned')`, [s.sale_id])).rowCount) fail(409, 'transport_job_exists', { sale_no: s.sale_no });
}
/** ช่วงอุณหภูมิที่ทุกอย่างบนรถอยู่ด้วยกันได้ */
function tempOf(homes) { const T = homes.flatMap((h) => h.lines).filter((l) => l.lo !== null && l.hi !== null); if (!T.length) return null; const lo = Math.max(...T.map((l) => l.lo)); const hi = Math.min(...T.map((l) => l.hi)); return lo > hi ? { clash: true } : { lo, hi }; }
/** ข้อความถึงคนส่งอยู่กับที่อยู่ของบ้านนั้น คนขับเห็นหลังรับงานเท่านั้น */
const destOf = (h) => ({ lat: Number(h.s.deliver_to.lat), lng: Number(h.s.deliver_to.lng), province: h.s.deliver_to.province, weight_kg: h.kg, address: [h.s.deliver_to.address, h.s.deliver_to.note].filter(Boolean).join(' · ').slice(0, 500), name: h.s.deliver_to.name || null, receiver_name: h.s.deliver_to.contact_name, receiver_phone: h.s.deliver_to.contact_phone, cargo_desc: `${h.s.sale_no} ${h.lines.map((l) => `${l.name} ${l.left} ${l.unit}`).join(', ')}`.slice(0, 200) });

async function quote(c, me, x, b) {
  await need(c); const homes = await pick(c, me, x, b.sale_ids, b.kg); const br = (await c.query('SELECT * FROM market.branch WHERE branch_id = $1', [homes[0].s.branch_id])).rows[0]; const o = await options(c, br); if (!o.open) fail(409, 'booking_closed'); if (homes.length > o.max_drops) fail(400, 'too_many_drops', { max: o.max_drops });
  const d = str(b.district_code) || o.district_code; if (!Areas.valid(br.province_code, d)) bad('district_code'); const t = tempOf(homes); if (b.cold === true && (!t || t.clash)) fail(409, 'truck_temp_clash'); DC.check(await DC.rule(c, br.branch_id, homes.flatMap((h) => h.lines)), b); // ตลาดสดอำเภอ: ของเย็นต้องรถเย็น แยกของดิบ
  const q = await LD.quote(c, caller(me, x), { origin: { lat: Number(br.lat), lng: Number(br.lng), province: TH_PROVINCE_NAME[br.province_code], district_code: d }, destinations: homes.map(destOf), cargo_kind: homes.every((h) => h.lines.every((l) => FOOD.includes(l.group_code))) ? 'food' : 'goods', kind: b.kind, pickup_at: b.pickup_at, help_load: b.help_load === true, ...(b.cold === true ? { temp_min_c: t.lo, temp_max_c: t.hi } : {}) });
  return { ...q, temp: t, homes: q.drops.map((i) => ({ sale_id: homes[i].s.sale_id, sale_no: homes[i].s.sale_no, name: homes[i].s.deliver_to.contact_name, address: homes[i].s.deliver_to.address, kg: homes[i].kg })) };
}
/** ยืนยันจากใบราคา · ที่อยู่และน้ำหนักต้องตรงกับตอนคิดราคา */
async function book(c, me, x, b) {
  await need(c); const row = isUuid(b.quote_id) ? (await c.query('SELECT * FROM logistics.local_quote WHERE quote_id = $1 AND requester_type = $2 AND requester_id = $3 FOR UPDATE', [str(b.quote_id), 'organization', me])).rows[0] : null; if (!row) fail(404, 'quote_not_found');
  if (row.job_id) return { ...(await c.query('SELECT job_id, job_no FROM procurement.transport_job WHERE job_id = $1', [row.job_id])).rows[0], already: true };
  const homes = await pick(c, me, x, b.sale_ids, b.kg); const D = row.data.trip.drops; const same = D.length === homes.length && D.every((d) => { const h = homes[d.at]; const g = h && destOf(h); return g && Math.abs(g.lat - d.lat) < 1e-5 && Math.abs(g.lng - d.lng) < 1e-5 && Math.abs(g.weight_kg - d.weight_kg) < 0.02; }); if (!same) fail(409, 'truck_changed');
  const br = (await c.query('SELECT b.*, o.org_name FROM market.branch b JOIN identity.organization o USING (org_id) WHERE b.branch_id = $1', [homes[0].s.branch_id])).rows[0]; const TJ = require('../routes/transportJobs'); // eslint-disable-line global-require
  const safe = DC.check(await DC.rule(c, br.branch_id, homes.flatMap((h) => h.lines)), { ...b, cold: row.data.trip.temp_min_c !== null && row.data.trip.temp_min_c !== undefined });
  const r = await LD.book(c, caller(me, x), { quote_id: b.quote_id, wheel_class: b.wheel_class, cargo_desc: `ส่งของ ${homes.length} บ้าน จาก${br.name}`.slice(0, 300), origin: { address: br.address, name: br.org_name, contact_name: br.contact_name, contact_phone: br.contact_phone }, destinations: homes.map(destOf), payer: 'requester', payment_method: b.payment_method, requirements: [...safe.notes, str(b.requirements)].filter(Boolean).join(' · ').slice(0, 500), accept_terms: b.accept_terms }, { parseJob: TJ.parseJob, insertJob: TJ.insertJob, saveFiles: WP.saveFiles, files: [], cold: safe.cold });
  const stops = (await c.query(`SELECT stop_id FROM logistics.work_stop WHERE job_id = $1 AND kind = 'delivery' ORDER BY seq`, [r.job_id])).rows;
  for (const [i, d] of D.entries()) { const h = homes[d.at]; await c.query('INSERT INTO market.truck_sale (job_id, sale_id, stop_id, org_id, created_by) VALUES ($1, $2, $3, $4, $5)', [r.job_id, h.s.sale_id, stops[i].stop_id, me, x.actor]); await S.say(c, h.s, 'truck_shared', x.actor, { reason: r.job_no }); } // eslint-disable-line no-await-in-loop
  return { job_id: r.job_id, job_no: r.job_no };
}

// ---------------------------------------------------------------- ตามงานเรียกรถ
const mark = (c, t, status, extra = {}) => { Object.assign(t, { status }, extra); return c.query('UPDATE market.truck_sale SET status = $3, delivery_id = COALESCE($4, delivery_id), why = $5, updated_at = now() WHERE job_id = $1 AND sale_id = $2', [t.job_id, t.sale_id, status, extra.delivery_id || null, extra.why || null]); };
async function one(c, fn) { await c.query('SAVEPOINT truck'); try { await fn(); await c.query('RELEASE SAVEPOINT truck'); return null; } catch (e) { await c.query('ROLLBACK TO SAVEPOINT truck'); if (!e || !e.body) console.error('[market-truck]', e.message); return String((e.body && e.body.error) || e.message).slice(0, 300); } }
async function syncJob(c, j) {
  const T = (await c.query(`SELECT * FROM market.truck_sale WHERE job_id = $1 AND status IN ('waiting', 'sent') ORDER BY sale_id FOR UPDATE`, [j.job_id])).rows; if (!T.length) return; const saleOf = async (t) => (await c.query('SELECT * FROM market.sale WHERE sale_id = $1 FOR UPDATE', [t.sale_id])).rows[0];
  /* eslint-disable no-await-in-loop, no-continue */
  if (j.status === 'cancelled') { for (const t of T.filter((z) => z.status === 'waiting')) { await mark(c, t, 'cancelled'); await S.notify(c, await saleOf(t), 'seller', 'ไม่มีรถไปส่งแล้ว', `งานเรียกรถ ${j.job_no} ถูกยกเลิก คำสั่งซื้อกลับมารอส่ง`); } return; }
  const v = await MS.one(c, j.job_id); if (!v) return; const loaded = v.stops[0].status === 'loaded'; const truck = { vehicle: (j.vehicle_snapshot || {}).license_plate || null, driver: (j.driver_snapshot || {}).name || null, driver_phone: str((j.driver_snapshot || {}).phone).replace(/[^\d+]/g, '') || null };
  for (const t of T) {
    const st = v.stops.find((z) => z.stop_id === t.stop_id); const s = await saleOf(t);
    if (t.status === 'waiting') {
      if (!loaded) continue; const lot = v.stops[0].lots.find((q) => st.lots.some((z) => z.lot_id === q.lot_id));
      if (lot && lot.good === 0) { await mark(c, t, 'problem', { why: 'not_loaded' }); await S.notify(c, s, 'seller', 'ของไม่ได้ขึ้นรถ', `${s.sale_no} คนขับบันทึกว่าไม่ได้รับของ คำสั่งซื้อยังรอส่ง`); continue; }
      let did = null; const why = await one(c, async () => { const lines = (await S.linesOf(c, s)).filter((l) => l.left > 0).map((l) => ({ line_id: l.line_id, qty: l.left })); if (!lines.length) fail(409, 'nothing_left'); did = await S.send(c, s, { lines, ...truck, note: `งานเรียกรถ ${j.job_no}` }, 'system', { truck: true }); await c.query('UPDATE market.delivery SET track_token = $2 WHERE delivery_id = $1', [did, st.track_token]); });
      if (why) { await mark(c, t, 'problem', { why }); await S.notify(c, s, 'seller', 'บันทึกส่งของไม่ได้', `${s.sale_no} ขึ้นรถ ${j.job_no} แล้ว แต่คำสั่งซื้อเปลี่ยนไป เปิดคำสั่งซื้อเพื่อตรวจสอบ`); continue; } await mark(c, t, 'sent', { delivery_id: did });
    }
    if (!['delivered', 'returned'].includes(st.status)) continue; const d = (await c.query('SELECT * FROM market.delivery WHERE delivery_id = $1 FOR UPDATE', [t.delivery_id])).rows[0];
    if (st.status === 'returned') { await c.query('UPDATE market.delivery SET came_back = true WHERE delivery_id = $1', [t.delivery_id]); if (d.status !== 'received') await S.notify(c, s, 'seller', 'ส่งไม่ได้ ของตีกลับ', `${s.sale_no} เที่ยวที่ ${d.trip_no} — ตรวจของแล้วบันทึกรับกลับ`); await mark(c, t, 'returned'); continue; }
    const why = d.status === 'sent' ? await one(c, () => S.arrive(c, s, t.delivery_id, { receiver_name: str(st.received_by).length >= 2 ? st.received_by.slice(0, 120) : 'คนขับยืนยันว่าส่งถึงแล้ว' }, 'system')) : null; await mark(c, t, why ? 'problem' : 'arrived', { why });
  }
  /* eslint-enable no-await-in-loop, no-continue */
}
/** เรียกในธุรกรรมของงานเรียกรถ · ผิดพลาดไม่ทำให้คนขับทำงานไม่ได้ งานเบื้องหลังลองใหม่ */
async function hook(c, job) {
  if (!job || job.source_type !== 'local' || !(await ready(c)) || !(await c.query('SELECT 1 FROM market.truck_sale WHERE job_id = $1 LIMIT 1', [job.job_id])).rowCount) return;
  await c.query('SAVEPOINT trucks'); try { await syncJob(c, (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1', [job.job_id])).rows[0]); await c.query('RELEASE SAVEPOINT trucks'); } catch (e) { await c.query('ROLLBACK TO SAVEPOINT trucks'); console.error('[market-truck] sync failed', job.job_id, e.message); }
}
/** งานที่ถูกยกเลิกเพราะไม่มีรถ หรือซิงก์พลาด */
async function tick(c) {
  if (!(await ready(c))) return 0; const { txn } = require('./logisticsCommon'); // eslint-disable-line global-require
  const rows = (await c.query(`SELECT DISTINCT t.job_id FROM market.truck_sale t JOIN procurement.transport_job j USING (job_id) WHERE t.status IN ('waiting', 'sent') AND (j.status IN ('cancelled', 'delivered', 'completed') OR EXISTS (SELECT 1 FROM logistics.work_stop w WHERE w.stop_id = t.stop_id AND w.status IN ('delivered', 'returned')) OR (t.status = 'waiting' AND EXISTS (SELECT 1 FROM logistics.work_stop w WHERE w.job_id = t.job_id AND w.seq = 1 AND w.status = 'loaded'))) LIMIT 50`)).rows;
  for (const r of rows) await txn(c, async () => { const j = (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1 FOR UPDATE', [r.job_id])).rows[0]; await hook(c, j); }); // eslint-disable-line no-await-in-loop
  return rows.length;
}
/** รถของคำสั่งซื้อแต่ละใบ (ล่าสุด) สำหรับหน้างานส่ง */
async function of(c, ids) {
  if (!ids.length || !(await ready(c))) return new Map();
  return new Map((await c.query(`SELECT DISTINCT ON (t.sale_id) t.sale_id, t.status, j.job_id, j.job_no, j.status AS job_status, l.state, j.track_token, j.vehicle_snapshot->>'license_plate' AS plate, j.driver_snapshot->>'name' AS driver, j.driver_snapshot->>'phone' AS driver_phone, w.seq - 1 AS seq, w.eta_at, COALESCE(j.agreed_price, j.system_price)::float8 AS price, (SELECT count(*)::int FROM market.truck_sale z WHERE z.job_id = t.job_id) AS homes
    FROM market.truck_sale t JOIN procurement.transport_job j USING (job_id) JOIN logistics.local_job l USING (job_id) JOIN logistics.work_stop w ON w.stop_id = t.stop_id WHERE t.sale_id = ANY($1::uuid[]) AND t.status <> 'cancelled' ORDER BY t.sale_id, t.created_at DESC`, [ids])).rows.map(({ sale_id: id, ...r }) => [id, r]));
}
let started = false;
function start() { if (started || process.env.NODE_ENV === 'test') return; started = true; const { withSessionContext } = require('../db/pool'); require('./jobs').schedule('market-truck', 60e3, () => withSessionContext('platform', null, tick), { firstDelayMs: 55e3 }); } // eslint-disable-line global-require

module.exports = { ready, options, quote, book, free, hook, tick, of, start };
