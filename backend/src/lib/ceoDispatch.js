/**
 * บริหารธุรกิจจังหวัดในพอร์ทัล CEO ช่วง 2 (grant_ceo_dispatch_cb2.sql · CEO Business Portal SDS v1.0 · T07–T10)
 *   1. ผูกคิวรถกับจุดลงสินค้า   คิวของตนใช้ได้ทันที · คิวคนอื่นต้องผ่านเจ้าของคิวและส่วนกลาง · การผูกไม่ให้สิทธิ์จัดการคิวหรือเห็นรถในคิว
 *   2. เสนอเที่ยวรถ            ทีม CEO เลือกคิว เวลา และขนาดรถ → ผู้จ่ายค่ารถ (ผู้ซื้อเมื่อหารถเอง · ผู้ขายเมื่อร้านจัดส่ง) กดยืนยัน → สร้างงานรถครั้งเดียวในระบบเดิม
 *   ราคา = ราคาที่เจ้าของคิวตั้งไว้ หรือราคากลาง ทีม CEO แก้ไม่ได้ · ผู้จ่ายค่ารถจ่ายผู้ขนส่งโดยตรง
 *   งานเสนอรถประจำที่พร้อมก่อน แล้วรถสำรองในคิวเดียวกัน (dispatch.startQueue) · ออกนอกคิวเมื่อผู้จ่ายค่ารถกดเปิดเท่านั้น
 *   ตรวจของ การยืนยันยอด การพัก และคิวซ้ำทั้งตอนเสนอและตอนยืนยัน โดยล็อกคำสั่งซื้อก่อน จึงกดพร้อมกันสองเครื่องได้งานเดียว
 */
const crypto = require('crypto');
const M = require('./marketCore');
const FB = require('./fleetBooking');
const FP = require('./freightPricing');
const RD = require('./roadDistance');
const WN = require('./workNotify');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, text, isUuid } = M; const MIN = 60e3; const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const B = () => require('./ceoBusiness'); const S = () => require('./marketSale'); const DP = () => require('./dispatch'); const FA = () => require('./freightAsk'); const PS = () => require('./marketSourcing'); // eslint-disable-line global-require
let on = false;
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('provincial.biz_truck_offer') IS NOT NULL AS ok`)).rows[0].ok; return on; };
const need = async (c) => { if (!(await ready(c))) fail(503, 'business_not_ready'); };
const when = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const baht = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const HOME = '/agent/dashboard.html?tab=';
const tellAgent = (c, org, w, title, body, tab) => WN.add(c, { org }, w, title, body.slice(0, 500), HOME + tab);
const tellOwner = async (c, org, w, title, body) => { if (org) await WN.add(c, { org }, w, title, body.slice(0, 500), (await c.query(`SELECT 1 FROM identity.organization_role WHERE org_id = $1 AND role_type = 'Logistics' AND status = 'Verified'`, [org])).rowCount ? '/logistics/dashboard.html?page=queue-owner' : '/coop/dashboard.html'); };

// ------------------------------------------------------------------ ผูกคิวกับจุดลงสินค้า
const LINK_COLS = `k.link_id, k.link_no, k.site_id, s.name AS site, s.province_code, k.queue_id, q.queue_no, q.name AS queue, q.status AS queue_status, k.agent_org_id, ag.org_name AS agent, k.owner_org_id, COALESCE(w.org_name, 'AgroLink') AS owner, k.owner_org_id IS NOT DISTINCT FROM k.agent_org_id AS own, k.reason, k.status,
  k.owner_ok_at, k.hq_ok_at, k.note, k.created_at, k.closed_at, (k.status = 'active' AND q.status = 'active' AND s.status = 'open' AND q.owner_org_id IS NOT DISTINCT FROM k.owner_org_id) AS usable`;
const LINK_FROM = `provincial.biz_queue_link k JOIN market.landing_site s USING (site_id) JOIN logistics.truck_queue q USING (queue_id) JOIN identity.organization ag ON ag.org_id = k.agent_org_id LEFT JOIN identity.organization w ON w.org_id = k.owner_org_id`;
const LIVE_FIRST = `ORDER BY (k.status = 'pending') DESC, (k.status = 'active') DESC, k.created_at DESC`;
const linkRow = async (c, id, lock = false) => { const k = isUuid(id) ? (await c.query(`SELECT ${LINK_COLS} FROM ${LINK_FROM} WHERE k.link_id = $1 ${lock ? 'FOR UPDATE OF k' : ''}`, [id])).rows[0] : null; return k || fail(404, 'link_not_found'); };
const w = (k) => ({ kind: 'site_queue', id: k.link_id });
/** คิวที่ผูกกับจุดในขอบเขตที่ผู้ใช้เห็น (a = ceoBusiness.area) */
const links = async (c, org, a) => (await ready(c) && (a.sites || []).length ? (await c.query(`SELECT ${LINK_COLS} FROM ${LINK_FROM} WHERE k.agent_org_id = $1 AND k.site_id = ANY($2::uuid[]) AND (k.status IN ('pending', 'active') OR k.closed_at > now() - interval '30 days') ${LIVE_FIRST} LIMIT 100`, [org.org_id, a.sites.map((s) => s.site_id)])).rows.map(({ agent_org_id: _a, owner_org_id: _o, ...k }) => k) : []);

async function linkAsk(c, org, b) {
  await need(c); const a = await B().area(c, org, { site_id: b.site_id }); if (!a.site) bad('site_id'); const site = a.sites.find((s) => s.site_id === a.site); if (site.status !== 'open') fail(409, 'site_closed');
  const q = isUuid(b.queue_id) ? (await c.query(`SELECT q.*, procurement.is_demo_org(q.owner_org_id) = procurement.is_demo_org($2) AS same_world FROM logistics.truck_queue q WHERE q.queue_id = $1 AND q.province = $3 AND (q.status IN ('active', 'paused') OR (q.owner_org_id = $2 AND q.status = 'pending'))`, [b.queue_id, org.org_id, site.province_name_th])).rows[0] : null;
  if (!q || !q.same_world) fail(404, 'queue_not_found'); const own = q.owner_org_id === org.org_id; const why = text(b.reason, 'reason', own ? 0 : 3, 500);
  await c.query('SELECT 1 FROM market.landing_site WHERE site_id = $1 FOR UPDATE', [a.site]);   // กดพร้อมกันสองเครื่อง
  const old = (await c.query(`SELECT link_id FROM provincial.biz_queue_link WHERE site_id = $1 AND queue_id = $2 AND agent_org_id = $3 AND status IN ('pending', 'active')`, [a.site, q.queue_id, org.org_id])).rows[0]; if (old) return { repeated: true, link: await linkRow(c, old.link_id) };
  const id = (await c.query(`INSERT INTO provincial.biz_queue_link (site_id, queue_id, agent_org_id, owner_org_id, reason, status, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING link_id`, [a.site, q.queue_id, org.org_id, q.owner_org_id, why, own ? 'active' : 'pending', org.me.label])).rows[0].link_id; const k = await linkRow(c, id);
  if (!own) await tellOwner(c, q.owner_org_id, w(k), 'CEO จังหวัดขอใช้คิวของท่าน', `${k.link_no} ${k.agent} ขอเสนองานจาก${k.site}ให้ ${k.queue} — ${why}`);
  return { repeated: false, link: k };
}
/** by = { org } เจ้าของคิว · { hq } ส่วนกลาง · { agent } ทีม CEO */
async function mayTouch(c, by, id) { await need(c); const k = await linkRow(c, id, true); if ((by.org && k.owner_org_id !== by.org) || (by.agent && k.agent_org_id !== by.agent)) fail(404, 'link_not_found'); return k; }
async function linkDecide(c, by, id, b, actor) {
  if (typeof b.ok !== 'boolean') bad('ok'); const k = await mayTouch(c, by, id); if (k.status !== 'pending') fail(409, 'link_closed', { status: k.status }); const note = text(b.note, 'note', b.ok ? 0 : 3, 500);
  if (!b.ok) { await c.query(`UPDATE provincial.biz_queue_link SET status = 'rejected', note = $2, closed_by = $3, closed_at = now() WHERE link_id = $1`, [id, note, actor]); await tellAgent(c, k.agent_org_id, w(k), 'คำขอใช้คิวไม่ผ่าน', `${k.link_no} ${k.queue} กับ${k.site} — ${note}`, 'biz-queue'); return; }
  if (by.hq ? k.hq_ok_at : k.owner_ok_at) return; const done = by.hq ? !k.owner_org_id || k.owner_ok_at : k.hq_ok_at;
  await c.query(`UPDATE provincial.biz_queue_link SET ${by.hq ? 'hq' : 'owner'}_ok_by = $2, ${by.hq ? 'hq' : 'owner'}_ok_at = now(), note = COALESCE($3, note), status = $4 WHERE link_id = $1`, [id, actor, note, done ? 'active' : 'pending']);
  if (done) await tellAgent(c, k.agent_org_id, w(k), 'ใช้คิวรถกับจุดลงสินค้าได้แล้ว', `${k.link_no} ${k.queue} กับ${k.site}`, 'biz-queue');
}
async function linkEnd(c, by, id, b, actor) {
  const k = await mayTouch(c, by, id); if (!['pending', 'active'].includes(k.status)) fail(409, 'link_closed', { status: k.status }); const note = text(b.note, 'note', by.agent ? 0 : 3, 500);
  await c.query(`UPDATE provincial.biz_queue_link SET status = $2, note = COALESCE($3, note), closed_by = $4, closed_at = now() WHERE link_id = $1`, [id, k.status === 'pending' ? 'cancelled' : 'ended', note, actor]);
  for (const o of (await c.query(`${OFFER} WHERE f.link_id = $1 AND f.status = 'sent' FOR UPDATE OF f`, [id])).rows) { await shut(c, o, 'withdrawn', actor, 'เลิกใช้คิวนี้กับจุดลงสินค้า'); await tellPayer(c, o, 'ทีมจุดลงสินค้าถอนเที่ยวรถ', `${o.sale_no}: คิวที่เสนอใช้ไม่ได้แล้ว รอเที่ยวใหม่หรือเรียกรถเอง`); } // eslint-disable-line no-await-in-loop
  if (!by.agent) await tellAgent(c, k.agent_org_id, w(k), 'เลิกใช้คิวกับจุดลงสินค้าแล้ว', `${k.link_no} ${k.queue} กับ${k.site} — ${note} งานรถที่ยืนยันแล้วยังทำต่อ`, 'biz-queue'); else if (!k.own) await tellOwner(c, k.owner_org_id, w(k), 'CEO จังหวัดเลิกใช้คิวของท่าน', `${k.link_no} ${k.agent} · ${k.site}`);
}
const forOwner = async (c, org) => (await ready(c) ? (await c.query(`SELECT ${LINK_COLS} FROM ${LINK_FROM} WHERE k.owner_org_id = $1 AND k.agent_org_id <> $1 AND k.status IN ('pending', 'active') ${LIVE_FIRST} LIMIT 100`, [org])).rows : []).map(({ agent_org_id: _a, owner_org_id: _o, ...k }) => k);
const forAdmin = async (c) => (await ready(c) ? (await c.query(`SELECT ${LINK_COLS} FROM ${LINK_FROM} WHERE k.status IN ('pending', 'active') ${LIVE_FIRST} LIMIT 200`)).rows : null);

// ------------------------------------------------------------------ เที่ยวรถที่เสนอ
const OFFER = `SELECT f.*, f.freight::float8 AS freight, f.km::float8 AS km, k.site_id, k.queue_id, k.owner_org_id, q.name AS queue, q.queue_no, st.name AS site, ag.org_name AS agent, x.sale_no, x.seller_org_id, x.buyer_name FROM provincial.biz_truck_offer f JOIN provincial.biz_queue_link k USING (link_id) JOIN logistics.truck_queue q USING (queue_id) JOIN market.landing_site st USING (site_id) JOIN identity.organization ag ON ag.org_id = f.agent_org_id JOIN market.sale x USING (sale_id)`;
const tellPayer = (c, o, title, body) => WN.add(c, { [o.payer_type === 'farmer' ? 'farmer' : 'org']: o.payer_id }, { kind: 'truck_offer', id: o.offer_id }, title, body.slice(0, 500), `${o.payer_side === 'seller' ? '/inputsupplier/market.html' : '/market.html'}#sale=${o.sale_id}`);
const shut = (c, o, status, by, answer = null) => c.query(`UPDATE provincial.biz_truck_offer SET status = $2, answered_by = $3, answered_at = now(), answer = $4 WHERE offer_id = $1`, [o.offer_id, status, by, answer]);
const wk = (o) => ({ kind: 'truck_offer', id: o.offer_id });
const payerOf = (s) => (s.mode === 'buyer_arranges' ? { side: 'buyer', type: s.buyer_type, id: s.buyer_id, name: s.buyer_name } : s.mode === 'seller_delivers' ? { side: 'seller', type: 'organization', id: s.seller_org_id } : null);
const goodsOf = (lines) => Object.fromEntries(lines.filter((l) => l.left > 0).map((l) => [l.line_id, Number(l.left)]).sort(([x], [y]) => (x < y ? -1 : 1)));
const same = (x, y) => { const k = Object.keys(x); return k.length === Object.keys(y).length && k.every((i) => Number(x[i]) === Number(y[i])); };

/** ออเดอร์พร้อมจัดรถไหม ใช้กติกาเดียวกับหน้าออเดอร์ · ไม่พร้อม = 409 พร้อมเหตุและรายการที่ขาด */
async function orderOf(c, org, a, saleId) { const o = isUuid(saleId) ? (await B().all(c, org, a, null, saleId))[0] : null; return o || fail(404, 'order_not_found'); }
function mustReady(o) {
  if (o.state === 'dispatch' || o.state === 'asked') return; const lack = o.lines.filter((l) => l.short > 0).map((l) => ({ name: l.name, required: l.booked, ready: l.ready, unit: l.unit }));
  fail(409, lack.length ? 'stock_short' : o.state === 'truck' ? 'truck_exists' : o.mode === 'pickup' ? 'buyer_picks_up' : 'order_not_ready', { sale_no: o.sale_no, state: o.state, blockers: o.blockers, ...(lack.length ? { items: lack } : {}) });
}
/** น้ำหนัก ความเย็น ระยะทาง และชนิดรถที่ขึ้นของได้ ของคำสั่งซื้อนี้ */
async function loadOf(c, s) {
  const l = (await c.query(`SELECT n.line_id, (n.qty - n.moving_qty - n.accepted_qty - n.dropped_qty)::float8 AS "left", n.weight_kg::float8 AS kg, n.volume_m3::float8 AS m3, k.cargo_type, p.temp_min_c::float8 AS lo, p.temp_max_c::float8 AS hi FROM market.sale_line n JOIN market.product p USING (product_id) JOIN market.category k ON k.category_code = n.category_code WHERE n.sale_id = $1 AND n.qty > n.moving_qty + n.accepted_qty + n.dropped_qty`, [s.sale_id])).rows;
  if (!l.length) fail(409, 'nothing_left'); if (l.some((x) => !x.kg)) fail(409, 'weight_missing'); if (!s.deliver_to) fail(409, 'no_destination'); const from = (await c.query('SELECT place FROM market.tail WHERE tail_id = $1', [s.tail_id])).rows[0].place; const cold = l.filter((x) => x.lo !== null);
  const kg = Math.round(l.reduce((n, x) => n + x.kg * x.left, 0) * 1000) / 1000; const lo = cold.length ? Math.max(...cold.map((x) => x.lo)) : null; const hi = cold.length ? Math.min(...cold.map((x) => x.hi)) : null; if (lo !== null && lo > hi) fail(409, 'temp_conflict');
  const classes = PS().classesFor(kg, cold.length > 0, s.deliver_to.access); if (!classes.length) fail(409, 'too_heavy', { kg }); const at = (p, province) => ({ province, lat: Number(p.lat), lng: Number(p.lng) }); const o = at(from, TH_PROVINCE_NAME[from.province_code] || from.province); const d = at(s.deliver_to, s.deliver_to.province); const road = await RD.route(c, o, d);
  return { kg, m3: l.every((x) => x.m3 > 0) ? Math.round(l.reduce((n, x) => n + x.m3 * x.left, 0) * 100) / 100 : null, lo, hi, cargo_types: [...new Set(l.map((x) => x.cargo_type))], classes, km: Math.round(Number(road.distance_km) * 10) / 10, minutes: Number(road.duration_min) || 120, estimate: road.source === 'estimate', stops: [{ kind: 'pickup', ...o }, { kind: 'drop', ...d }] };
}
/** ราคาที่เจ้าของคิวตั้งไว้สำหรับรถขนาดนี้ก่อน ไม่มีจึงใช้ราคากลาง · null = ยังไม่มีราคา */
async function priceOf(c, queueId, vc, L) {
  const t = (await c.query('SELECT start_price::float8 AS s, per_km::float8 AS k FROM logistics.queue_tariff WHERE queue_id = $1 AND vehicle_class = $2 AND active', [queueId, vc])).rows[0]; if (t) return { freight: cents(t.s + t.k * L.km), basis: 'queue' };
  try { const q = await FP.quote(c, { vehicle_class: vc, distance_km: L.km, tons: L.kg / 1000, job_type: 'direct' }); return { freight: Number(q.freight_price), basis: 'system' }; } catch (e) { if (e && e.body && e.body.error === 'no_pricing_rule') return null; throw e; }
}
/** จำนวนรถในคิวที่ผ่านเงื่อนไขและว่างช่วงนั้น */
async function freeTrucks(c, payer, queueId, vc, L, at) {
  const cfg = await FB.settings(c); return (await FA().trucks(c, { ask_id: null, buyer_type: payer.type, buyer_id: payer.id, pickup_at: at, arrive_at: new Date(+new Date(at) + (cfg.load_minutes + L.minutes) * MIN), load: { ...L, vehicle_class: vc } }, { queue: queueId })).list.length;
}
/** เวลาเข้ารับของ: วันเดียวกัน ล่วงหน้าอย่างน้อย 45 นาที ไม่เกิน 14 วัน */
function windowOf(b) {
  const d = str(b.date); const f = str(b.from); const t = str(b.to) || f; const T = /^([01]\d|2[0-3]):[0-5]\d$/; if (!M.isDate(d)) bad('date'); if (!T.test(f)) bad('from'); if (!T.test(t) || t < f) bad('to'); const at = new Date(`${d}T${f}:00+07:00`);
  if (at - Date.now() < 45 * MIN) fail(409, 'too_soon'); if (at - Date.now() > 14 * 24 * 60 * MIN) bad('date'); return { d, f, t, at, to: new Date(`${d}T${t}:00+07:00`) };
}
const saleRow = async (c, id, lock) => (isUuid(id) ? (await c.query(`SELECT * FROM market.sale WHERE sale_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0] : null) || fail(404, 'order_not_found');

/** หน้าจัดรถ: คิวที่ผูกไว้ ราคาแต่ละขนาดรถ และจำนวนรถว่างในช่วงที่เลือก */
async function options(c, org, q) {
  await need(c); const a = await B().area(c, org, {}); const o = await orderOf(c, org, a, str(q.sale_id)); mustReady(o); const s = await saleRow(c, o.sale_id); const L = await loadOf(c, s); const payer = payerOf(s); const at = str(q.date) ? windowOf(q).at : null; const out = [];
  for (const k of (await links(c, org, { sites: [{ site_id: o.site_id }] })).filter((x) => x.usable)) {
    /* eslint-disable no-await-in-loop */
    const classes = []; for (const vc of L.classes) { const p = await priceOf(c, k.queue_id, vc, L); classes.push({ vehicle_class: vc, name: FP.VEHICLE_TH[vc], freight: p && p.freight, basis: p && p.basis, trucks: at ? await freeTrucks(c, payer, k.queue_id, vc, L, at) : null }); }
    out.push({ link_id: k.link_id, queue: k.queue, queue_no: k.queue_no, owner: k.owner, classes }); /* eslint-enable no-await-in-loop */
  }
  return { now: new Date(), order: { sale_id: o.sale_id, sale_no: o.sale_no, version: o.version, buyer_name: o.buyer_name, to_province: o.to_province, seller: o.seller, site: o.site, spot: o.spot, paid: o.paid, lines: o.lines.map((l) => ({ name: l.name, qty: l.left, unit: l.unit })) }, payer: payer.side, kg: L.kg, km: L.km, estimate: L.estimate, temp: L.lo === null ? null : [L.lo, L.hi], links: out };
}
/** เสนอเที่ยวรถ · key เดิม + ข้อมูลเดิม = คืนใบเดิม ไม่แจ้งซ้ำ */
async function send(c, org, b, rawKey) {
  await need(c); const key = str(rawKey || b.request_key); if (!/^[\w.:-]{8,80}$/.test(key)) bad('request_key'); const t = { link: str(b.link_id), sale: str(b.sale_id), vc: str(b.vehicle_class), date: str(b.date), from: str(b.from), to: str(b.to), note: str(b.note) }; const hash = crypto.createHash('sha256').update(JSON.stringify(t)).digest('hex');
  const s = await saleRow(c, t.sale, true); const old = (await c.query('SELECT offer_id, request_hash FROM provincial.biz_truck_offer WHERE agent_org_id = $1 AND request_key = $2', [org.org_id, key])).rows[0]; if (old) { if (old.request_hash !== hash) fail(409, 'key_reused'); return { repeated: true, offer: agentView(await offerRow(c, old.offer_id)) }; }
  const a = await B().area(c, org, {}); const o = await orderOf(c, org, a, t.sale); await expire(c, s.sale_id); const open = (await c.query(`${OFFER} WHERE f.sale_id = $1 AND f.status = 'sent'`, [s.sale_id])).rows[0]; if (open) fail(409, 'offer_waiting', { offer_no: open.offer_no });
  mustReady(o); if (b.version !== undefined && Number(b.version) !== o.version) fail(409, 'order_changed'); const k = await linkRow(c, t.link); if (k.agent_org_id !== org.org_id || k.site_id !== o.site_id) fail(404, 'link_not_found'); if (!k.usable) fail(409, 'queue_not_ready', { link: k.status, queue: k.queue_status });
  const z = windowOf(t); const L = await loadOf(c, s); if (!L.classes.includes(t.vc)) bad('vehicle_class'); const p = await priceOf(c, k.queue_id, t.vc, L); if (!p) fail(409, 'no_pricing_rule'); if (b.freight !== undefined && b.freight !== null && Math.abs(Number(b.freight) - p.freight) > 0.005) fail(409, 'freight_changed', { freight: p.freight });
  const payer = payerOf(s); if (!(await freeTrucks(c, payer, k.queue_id, t.vc, L, z.at))) fail(409, 'queue_no_truck'); const until = new Date(Math.min(Date.now() + 120 * MIN, +z.at - 20 * MIN));
  const id = (await c.query(`INSERT INTO provincial.biz_truck_offer (link_id, sale_id, agent_org_id, payer_type, payer_id, payer_side, vehicle_class, pickup_at, pickup_to, km, estimate, freight, basis, goods, note, valid_until, request_key, request_hash, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING offer_id`,
    [k.link_id, s.sale_id, org.org_id, payer.type, payer.id, payer.side, t.vc, z.at, z.to, L.km, L.estimate, p.freight, p.basis, JSON.stringify(goodsOf(o.lines)), text(t.note, 'note', 0, 300), until, key, hash, org.me.label])).rows[0].offer_id; const f = await offerRow(c, id);
  await tellPayer(c, f, 'มีเที่ยวรถให้ยืนยัน', `${s.sale_no}: ${FP.VEHICLE_TH[t.vc]} จาก ${k.queue} รับของ ${when(z.at)} ค่ารถ ${baht(p.freight)} บาท — ยืนยันภายใน ${when(until)}`); return { repeated: false, offer: agentView(f) };
}
const offerRow = async (c, id, lock = false) => (isUuid(id) ? (await c.query(`${OFFER} WHERE f.offer_id = $1 ${lock ? 'FOR UPDATE OF f' : ''}`, [id])).rows[0] : null) || fail(404, 'offer_not_found');
const JOB = `SELECT j.job_id, j.job_no, j.status, co.org_name AS carrier, j.vehicle_snapshot->>'license_plate' AS plate, r.queue_id IS NOT NULL AS in_queue, r.queue_empty_at IS NOT NULL AS queue_empty FROM procurement.transport_job j LEFT JOIN identity.organization co ON co.org_id = j.carrier_org_id LEFT JOIN logistics.dispatch_run r ON r.job_id = j.job_id`;
const stateNow = (f) => (f.status === 'sent' && f.valid_until <= new Date() ? 'expired' : f.status);
const agentView = (f, job = null) => ({ offer_id: f.offer_id, offer_no: f.offer_no, status: stateNow(f), queue: f.queue, vehicle: FP.VEHICLE_TH[f.vehicle_class], pickup_at: f.pickup_at, pickup_to: f.pickup_to, freight: f.freight, payer: f.payer_side, valid_until: f.valid_until, answer: f.answer, opened: Boolean(f.opened_at), waiting_truck: Boolean(job && job.status === 'open'), queue_empty: Boolean(job && job.status === 'open' && job.in_queue && job.queue_empty), plate: job && job.plate });
/** ใบล่าสุดของแต่ละคำสั่งซื้อ ให้หน้าออเดอร์ของทีม CEO */
async function latest(c, saleIds, agentOrg) {
  const out = new Map(); if (!saleIds.length || !(await ready(c))) return out; const rows = (await c.query(`${OFFER} WHERE f.offer_id IN (SELECT DISTINCT ON (z.sale_id) z.offer_id FROM provincial.biz_truck_offer z WHERE z.sale_id = ANY($1::uuid[]) AND z.agent_org_id = $2 ORDER BY z.sale_id, z.created_at DESC)`, [saleIds, agentOrg])).rows; const jobs = new Map((await c.query(`${JOB} WHERE j.job_id = ANY($1::uuid[])`, [rows.map((r) => r.job_id).filter(Boolean)])).rows.map((j) => [j.job_id, j]));
  for (const f of rows) out.set(f.sale_id, agentView(f, jobs.get(f.job_id))); return out;
}
/** ถอนก่อนผู้จ่ายค่ารถตอบ (เฉพาะออเดอร์ที่ทีมนี้ดูแล) */
async function withdraw(c, org, id) {
  await need(c); const at = await offerRow(c, id); if (at.agent_org_id !== org.org_id) fail(404, 'offer_not_found'); await orderOf(c, org, await B().area(c, org, {}), at.sale_id); await saleRow(c, at.sale_id, true); const f = await offerRow(c, id, true); if (f.status === 'withdrawn') return { ok: true }; if (stateNow(f) !== 'sent') fail(409, 'offer_closed', { status: stateNow(f) });
  await shut(c, f, 'withdrawn', org.me.label, 'ทีมจุดลงสินค้าถอน'); await tellPayer(c, f, 'ทีมจุดลงสินค้าถอนเที่ยวรถ', `${f.sale_no}: ไม่ต้องยืนยันเที่ยวนี้ รอเที่ยวใหม่หรือเรียกรถเอง`); return { ok: true };
}

// ------------------------------------------------------------------ ผู้จ่ายค่ารถ (เรียกจากหน้าคำสั่งซื้อ · s ล็อกแล้ว)
/** ผู้จ่ายค่ารถเรียกรถเองแล้ว: ใบที่รอตอบใช้ต่อไม่ได้ */
async function selfCalled(c, s) { if (!(await ready(c))) return; for (const f of (await c.query(`${OFFER} WHERE f.sale_id = $1 AND f.status = 'sent' FOR UPDATE OF f`, [s.sale_id])).rows) { await shut(c, f, 'withdrawn', 'system', 'ผู้จ่ายค่ารถเรียกรถเอง'); await tellAgent(c, f.agent_org_id, wk(f), 'ผู้จ่ายค่ารถเรียกรถเองแล้ว', `${f.sale_no} ${f.buyer_name}`, 'biz-orders'); } } // eslint-disable-line no-await-in-loop
async function forSale(c, s, side) {
  const p = payerOf(s); if (!p || p.side !== side || !s.tail_id || !(await ready(c))) return null; const f = (await c.query(`${OFFER} WHERE f.sale_id = $1 ORDER BY f.created_at DESC LIMIT 1`, [s.sale_id])).rows[0]; if (!f) return null; const st = stateNow(f); if (!['sent', 'accepted'].includes(st)) return null; const j = f.job_id ? (await c.query(`${JOB} WHERE j.job_id = $1`, [f.job_id])).rows[0] : null; if (j && !['open', 'assigned'].includes(j.status)) return null;
  return { offer_id: f.offer_id, offer_no: f.offer_no, status: st, team: f.agent, site: f.site, queue: f.queue, queue_no: f.queue_no, vehicle: FP.VEHICLE_TH[f.vehicle_class], pickup_at: f.pickup_at, pickup_to: f.pickup_to, km: f.km, estimate: f.estimate, freight: f.freight, basis: f.basis, note: f.note, valid_until: f.valid_until, job_no: j && j.job_no, carrier: j && j.carrier, plate: j && j.plate, waiting_truck: Boolean(j && j.status === 'open'), queue_empty: Boolean(j && j.status === 'open' && j.in_queue && j.queue_empty), opened: Boolean(f.opened_at) };
}
const mine = async (c, s, side, id) => { await need(c); const p = payerOf(s); const f = await offerRow(c, id, true); if (f.sale_id !== s.sale_id || !p || p.side !== side || f.payer_type !== p.type || f.payer_id !== p.id) fail(404, 'offer_not_found'); return f; };
/** ยืนยัน: ตรวจทุกเงื่อนไขซ้ำ แล้วสร้างงานรถในธุรกรรมเดียว · กดซ้ำ = งานเดิม · me = ผู้เรียกรถ (transportJobs.requesterOf) */
async function accept(c, s, side, me, id, b) {
  const f = await mine(c, s, side, id); if (f.status === 'accepted') return; if (stateNow(f) !== 'sent') fail(409, stateNow(f) === 'expired' ? 'offer_expired' : 'offer_closed', { status: stateNow(f) }); const pay = str(b.payment_method) || 'transfer'; if (!['transfer', 'cash'].includes(pay)) bad('payment_method');
  const o = (await B().all(c, { org_id: f.agent_org_id, me: { role: 'owner' } }, { province: null, site: f.site_id }, null, s.sale_id))[0]; if (!o) fail(409, 'order_not_ready', { sale_no: s.sale_no, blockers: ['landing_not_accepted'] }); mustReady(o); if (!same(f.goods, goodsOf(o.lines))) fail(409, 'order_changed');
  const k = await linkRow(c, f.link_id); if (!k.usable) fail(409, 'queue_not_ready', { link: k.status, queue: k.queue_status }); const L = await loadOf(c, s); if (!(await freeTrucks(c, { type: f.payer_type, id: f.payer_id }, f.queue_id, f.vehicle_class, L, f.pickup_at))) fail(409, 'queue_no_truck');
  const [d, from] = FB_TIME(f.pickup_at); const [, to] = FB_TIME(f.pickup_to);
  await S().truck(c, s, side, me, { vehicle_class: f.vehicle_class, pickup_date: d, pickup_time_from: from, pickup_time_to: to, pricing_mode: 'fixed', payment_method: pay, temp_min_c: L.lo, temp_max_c: L.hi, requirements: f.note, gather: b.gather }, { agreed: { ref: f.offer_no, price: f.freight, start: async (jobId) => {
    await c.query(`UPDATE provincial.biz_truck_offer SET status = 'accepted', job_id = $2, answered_by = $3, answered_at = now() WHERE offer_id = $1`, [f.offer_id, jobId, me.actor]); await DP().startQueue(c, jobId, { queueId: f.queue_id, holdId: null, actor: me.actor });
  } } });
  await tellAgent(c, f.agent_org_id, wk(f), 'ผู้จ่ายค่ารถยืนยันเที่ยวรถแล้ว', `${f.sale_no} ${f.buyer_name} รับของ ${when(f.pickup_at)} — ระบบเสนองานให้รถใน ${f.queue} ตามลำดับ`, 'biz-orders'); if (f.owner_org_id !== f.agent_org_id) await tellOwner(c, f.owner_org_id, wk(f), 'มีงานใหม่เข้าคิวของท่าน', `${f.queue} · ${f.site} → ${s.deliver_to.province} รับของ ${when(f.pickup_at)}`);
}
const FB_TIME = (v) => { const x = new Date(+new Date(v) + 7 * 3600e3).toISOString(); return [x.slice(0, 10), x.slice(11, 16)]; };
async function decline(c, s, side, id, b, actor) {
  const f = await mine(c, s, side, id); if (f.status === 'declined') return; if (stateNow(f) !== 'sent') fail(409, 'offer_closed', { status: stateNow(f) }); const why = text(b.reason, 'reason', 0, 300); await shut(c, f, 'declined', actor, why); await tellAgent(c, f.agent_org_id, wk(f), 'ผู้จ่ายค่ารถไม่รับเที่ยวนี้', `${f.sale_no} ${f.buyer_name}${why ? ` — ${why}` : ''}`, 'biz-orders');
}
/** คิวยังไม่มีรถรับ: ผู้จ่ายค่ารถเปิดงานเดิมให้รถนอกคิว ราคาเดิม */
async function openAll(c, s, side, id, actor) {
  const f = await mine(c, s, side, id); if (f.status !== 'accepted') fail(409, 'offer_closed', { status: stateNow(f) }); if (f.opened_at) return; await DP().leaveQueue(c, f.job_id, actor); await c.query('UPDATE provincial.biz_truck_offer SET opened_at = now() WHERE offer_id = $1', [f.offer_id]); await tellAgent(c, f.agent_org_id, wk(f), 'ผู้จ่ายค่ารถเปิดให้รถนอกคิวรับงานแล้ว', `${f.sale_no} ${f.buyer_name}`, 'biz-orders');
}

// ------------------------------------------------------------------ เหตุการณ์จากระบบเดิม
/** dispatch: รถในคิวไม่ว่างหรือไม่รับทั้งหมด (แจ้งครั้งเดียวต่อรอบ) */
async function queueEmpty(c, j) {
  if (!(await ready(c))) return; const f = (await c.query(`${OFFER} WHERE f.job_id = $1`, [j.job_id])).rows[0]; if (!f) return; await tellPayer(c, f, 'คิวยังไม่มีรถรับงาน', `${j.job_no}: ${f.queue} ยังไม่มีรถรับ รอต่อ หรือเปิดให้รถอื่นรับในราคาเดิม`);
  await tellAgent(c, f.agent_org_id, wk(f), 'คิวยังไม่มีรถรับงาน', `${f.sale_no} ${f.buyer_name} · ${f.queue}`, 'biz-orders'); if (f.owner_org_id !== f.agent_org_id) await tellOwner(c, f.owner_org_id, wk(f), 'งานในคิวยังไม่มีรถรับ', `${j.job_no} ${f.queue}`);
}
async function expire(c, saleId = null) {
  const rows = (await c.query(`UPDATE provincial.biz_truck_offer SET status = 'expired', answered_by = 'system', answered_at = now() WHERE status = 'sent' AND valid_until <= now() AND ($1::uuid IS NULL OR sale_id = $1) RETURNING offer_id`, [saleId])).rows;
  for (const r of rows) { const f = await offerRow(c, r.offer_id); await tellAgent(c, f.agent_org_id, wk(f), 'เที่ยวรถหมดเวลายืนยัน', `${f.sale_no} ${f.buyer_name} — เสนอใหม่ได้ที่ออเดอร์สินค้า`, 'biz-orders'); } return rows.length; // eslint-disable-line no-await-in-loop
}
const tick = async (c) => ((await ready(c)) ? expire(c) : 0);
let started = false;
function start() {
  if (started || process.env.NODE_ENV === 'test') return; started = true; const { withSessionContext } = require('../db/pool'); const { txn } = require('./logisticsCommon'); // eslint-disable-line global-require
  require('./jobs').schedule('ceo-truck-offers', 60e3, () => withSessionContext('platform', null, (c) => txn(c, () => tick(c))), { firstDelayMs: 95e3 }); // eslint-disable-line global-require
}
module.exports = { ready, links, linkAsk, linkDecide, linkEnd, forOwner, forAdmin, options, send, latest, withdraw, selfCalled, forSale, accept, decline, openAll, queueEmpty, tick, start };
