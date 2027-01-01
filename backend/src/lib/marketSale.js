/**
 * คำสั่งซื้อของตลาดหลายหมวด ช่วง 2 (grant_market_order_mk2.sql) — ใช้ร่วมกันทั้งฝั่งผู้ซื้อ ร้านค้า และทีมงาน
 *   quote()   ราคา ณ ตอนนี้ + เหตุผลที่ซื้อไม่ได้ทุกบรรทัด → ใบเสนอราคามีเวลาหมด
 *   place()   ใบเสนอราคา → คำสั่งซื้อแยกตามสาขา กันของทุกบรรทัดพร้อมกัน (ขาดบรรทัดเดียว = ไม่กันเลย) · เรียกซ้ำได้ผลเดิม
 *   confirm() → send() → arrive() → receive() · change() ขอไม่ส่ง/คืน/ยกเลิก → answer() หรือทีมงาน decide()
 *   pay() / decidePay()  บันทึกการโอนตรงระหว่างคู่ค้า ผู้รับเงินยืนยัน · settle() ปิดคำสั่งซื้อเมื่อของและเงินครบ แล้วคิดค่าธรรมเนียม
 * ลำดับการล็อก: คำสั่งซื้อ → ล็อต (เรียงตาม lot_id) · ทุกการเปลี่ยนสต๊อกผ่าน marketCore.move() ในธุรกรรมเดียวกัน
 * คำสั่งซื้อจากตู้ (s.tail_id · lib/marketTail.js): ราคาและของมาจากตู้ จ่ายก่อนรับ และผู้ซื้อต้องยืนยันยอดหลังเปิดตู้ก่อนจ่ายเงินและรับของ
 * วันและช่วงเวลาส่ง (s.slot_id) และรอบส่งประจำ (s.plan_id) อยู่ที่ lib/marketPlan.js · ถังหมุนเวียนและมัดจำอยู่ที่ lib/marketTank.js
 * ค่าส่งเหมาเที่ยว แบ่งเที่ยว ใบชั่ง ของขาด และค่าใช้จ่ายเพิ่มอยู่ที่ lib/marketLoad.js · ใบสั่งจากการขอราคาอยู่ที่ lib/marketRfq.js
 * เลขเครื่อง ประกัน และเคลมอยู่ที่ lib/marketUnit.js · งานช่างติดตั้งและซ่อมอยู่ที่ lib/marketJob.js (ค่าติดตั้งเข้ายอดเมื่อผู้ซื้อตรวจรับงาน)
 * เชื้อเพลิง (s.fuel): สิทธิ์รายสาขา อายุราคา และหลักฐานการจ่ายอยู่ที่ lib/marketFuel.js · รับที่จุดบริการเท่านั้น
 * s = แถว market.sale ที่ล็อกแล้ว · side = 'buyer' | 'seller' | 'team' · actor = ข้อความสำหรับบันทึก
 */
const M = require('./marketCore');
const OD = require('./orderDelivery');
const RD = require('./roadDistance');
const FP = require('./freightPricing');
const PP = require('./promptpay');
const WN = require('./workNotify');
const { txn } = require('./logisticsCommon');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, num, text, isUuid } = M;
const ISO = Object.fromEntries(Object.entries(TH_PROVINCE_NAME).map(([k, v]) => [v, k]));
const r3 = (n) => Math.round(n * 1000) / 1000; const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const setting = async (c) => (await c.query('SELECT * FROM market.setting WHERE id = 1')).rows[0];
const tails = () => require('./marketTail'); // eslint-disable-line global-require
const plans = () => require('./marketPlan'); // eslint-disable-line global-require
const tanks = () => require('./marketTank'); // eslint-disable-line global-require
const loads = () => require('./marketLoad'); // eslint-disable-line global-require
const units = () => require('./marketUnit'); // eslint-disable-line global-require
const jobs = () => require('./marketJob'); // eslint-disable-line global-require
const deals = () => require('./marketDeal'); // eslint-disable-line global-require
const fuels = () => require('./marketFuel'); // eslint-disable-line global-require
const family = () => require('./family'); // eslint-disable-line global-require
const gather = () => require('./marketGather'); // eslint-disable-line global-require
const trucks = () => require('./marketTruck'); // eslint-disable-line global-require
const DF = require('./districtFee');
const queues = () => require('./queueShip'); // eslint-disable-line global-require
const flash = () => require('./marketFlash'); // eslint-disable-line global-require
const promo = () => require('./stallPromo'); // eslint-disable-line global-require
const scale = () => require('./stallOrder'); // eslint-disable-line global-require
const buyerActor = (b) => `buyer:${b.type}:${b.id}`;

// ------------------------------------------------------------------ ใบเสนอราคา
function readLines(v) {
  if (!Array.isArray(v) || !v.length || v.length > 50) bad('lines');
  const seen = new Set();
  return v.map((x) => { const l = { product_id: str(x && x.product_id), branch_id: str(x && x.branch_id), qty: num(x && x.qty, 'qty', { above: true }), install: Boolean(x && x.install === true), fuel_type: str(x && x.fuel_type) || null, unit: str(x && x.unit) || null }; const k = `${l.product_id}|${l.branch_id}`; if (!isUuid(l.product_id) || !isUuid(l.branch_id) || seen.has(k)) bad('lines'); seen.add(k); return l; });
}
const LINE_SQL = `SELECT p.product_id, p.org_id, p.name, p.sku, p.unit, p.category_code, p.status, b.branch_id, b.name AS branch_name, b.province_code, b.service_provinces, b.lat::float8 AS lat, b.lng::float8 AS lng, b.pay_when, o.org_name, pb.min_qty::float8 AS min_qty, pb.step_qty::float8 AS step_qty, pb.max_qty::float8 AS max_qty,
    market.available(p.product_id, b.branch_id)::float8 AS available, market.fee_now(p.category_code)::float8 AS fee_percent, p.weight_kg::float8 AS kg, p.volume_m3::float8 AS m3, p.length_m::float8 AS len, p.service, k.serials, p.fuel_type, (SELECT f.max_qty FROM market.fuel_type f WHERE f.type_code = p.fuel_type)::float8 AS fuel_max, ${M.BLOCK_SQL} AS why
  FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = p.org_id WHERE pb.product_id = $1 AND pb.branch_id = $2`;
function qtyProblems(r, qty) {
  const w = []; if (qty < r.min_qty) w.push('below_min'); if (r.max_qty !== null && qty > r.max_qty) w.push('above_max'); const n = (qty - r.min_qty) / r.step_qty; if (qty >= r.min_qty && Math.abs(n - Math.round(n)) > 1e-6) w.push('bad_step'); if (r.serials && !Number.isInteger(qty) && !w.includes('bad_step')) w.push('bad_step');
  if (r.available > 0 && qty > r.available) w.push('not_enough'); return w;
}
async function quote(c, buyer, b, { plan = null } = {}) {
  const home = buyer.type === 'member'; if (home && b.tail_id) bad('tail_id'); const recipient = str(b.recipient_id) ? await family().recipientFor(c, buyer, b.recipient_id) : null; // สั่งให้คนในครอบครัว (lib/family.js)
  const lines = readLines(b.lines); const rows = []; const problems = []; const t = b.tail_id ? await tails().forSale(c, str(b.tail_id)) : null; if (t && lines.some((l) => l.branch_id !== t.branch_id || !t.lines.has(l.product_id))) bad('lines'); const deal = str(b.deal) || null; if (deal) { if (!t) bad('deal'); require('./marketContainer').deal(t, lines, deal); } // eslint-disable-line global-require
  // ร้านสมาชิก: ไม่มีสิทธิ์ = เหมือนไม่มีสินค้านี้ (lib/store.js)
  const gone = await require('./store').hidden(c, buyer, lines.map((l) => l.product_id)); // eslint-disable-line global-require
  const orgs = new Map();
  for (const l of lines) {
    /* eslint-disable no-await-in-loop */
    if (gone.includes(l.product_id)) { problems.push({ ...l, why: ['unavailable'] }); continue; } // eslint-disable-line no-continue
    const r = (await c.query(LINE_SQL, [l.product_id, l.branch_id])).rows[0]; if (r && t) fromTail(r, t); const local = r && !t ? await DF.forLine(c, r) : null; if (local) { r.fee_percent = local.fee_percent; r.district_fee_id = local.fee_id; }
    // สินค้าที่ยังไม่เปิดขายหรือไม่เปิดในพื้นที่ ตอบเหมือนไม่มี — ไม่บอกข้อมูลของร้านที่ยังไม่เปิด
    if (home && r && !(await family().mayBuy(c, buyer, l.product_id, l.branch_id))) { problems.push({ ...l, why: ['unavailable'] }); continue; } // eslint-disable-line no-continue
    if (!r || r.why.includes('category_closed') || r.why.some((w) => /^(product|branch|seller)_/.test(w)) || r.why.includes('not_sold_here')) { problems.push({ ...l, why: ['unavailable'] }); continue; } // eslint-disable-line no-continue
    if (r.why.includes('no_permit')) fuels().deny(r); if (r.fuel_type && (plan || t)) fail(409, 'fuel_pickup_only', { name: r.name });
    const why = [...new Set([...r.why.map((w) => (['docs_missing', 'fuel_type_closed', 'no_cylinder'].includes(w) ? 'unavailable' : w)), ...qtyProblems(r, l.qty), ...fuels().checkQuote(l, r)])]; if (buyer.type === 'organization' && r.org_id === buyer.id) why.push('own_product'); if (l.install && !r.service) why.push('no_install');
    const price = t ? { unit_price: t.lines.get(l.product_id).price, amount: Math.round((t.lines.get(l.product_id).price * l.qty + Number.EPSILON) * 100) / 100, price_set_id: null } : await M.priceFor(c, { productId: l.product_id, branchId: l.branch_id, qty: l.qty, buyer }); if (!price && !why.includes('no_price')) why.push('no_price'); let cut = plan ? price : await deals().priceWith(c, buyer, { ...l, tail_id: t && t.tail_id }, price); if (!plan && !t) { const m = str(b.modes && b.modes[l.branch_id]) || 'pickup'; cut = await flash().priceWith(c, buyer, l, cut, b.queues && b.queues[l.branch_id] ? 'queue' : m === 'pickup' ? m : 'truck'); cut = await promo().downWith(c, l, cut); }
    if (why.length) problems.push({ ...l, name: r.name, unit: r.unit, available: r.available, min_qty: r.min_qty, step_qty: r.step_qty, max_qty: r.max_qty, why }); else { rows.push({ ...r, ...l, unit: r.unit, fuel_type: r.fuel_type, price: cut }); orgs.set(l.branch_id, r); }
    /* eslint-enable no-await-in-loop */
  }
  if (recipient) for (const w of (await family().dietCheck(c, recipient.recipient_id, rows.map((r) => r.product_id))).filter((x) => x.state === 'no')) problems.push({ ...lines.find((l) => l.product_id === w.product_id), name: w.name, why: ['diet'], tags: w.hits }); // มีของที่ผู้รับแพ้หรือไม่กิน
  if (problems.length) fail(409, 'lines_unavailable', { problems });
  // ส่งเข้าคิวรถ (lib/queueShip.js): ผู้จ่ายค่าส่งเป็นตัวกำหนดวิธีส่งเดิมที่ใช้
  const queue1 = {}; for (const id of orgs.keys()) if (b.queues && b.queues[id]) queue1[id] = await queues().pick(c, id, b.queues[id], rows.filter((r) => r.branch_id === id), { closed: Boolean(home || recipient || t || plan) }); // eslint-disable-line no-await-in-loop
  // รวมหลายแผงส่งเที่ยวเดียว (lib/stallBundle.js): แผงที่ผู้รวบรวมไปรับ = ผู้ซื้อหารถเอง แต่ไม่ต้องเรียกรถแยกใบ
  const bun = b.bundle && !t && !plan && !recipient ? await bundles().take(c, b.bundle, (b.deliver_to || {}).province, rows) : null; const inBundle = (id) => Boolean(bun && bun.branches.includes(id)); if (bun && bun.branches.some((id) => queue1[id])) bad('queues');
  const modes = {}; for (const id of orgs.keys()) { const m = inBundle(id) ? 'buyer_arranges' : queue1[id] ? queue1[id].mode : str(b.modes && b.modes[id]) || 'pickup'; if (!OD.MODES.includes(m) || (home && m === 'buyer_arranges' && !inBundle(id)) || (recipient && m !== 'seller_delivers')) bad('modes'); if (m !== 'pickup' && rows.some((r) => r.fuel_type && r.branch_id === id)) fail(409, 'fuel_pickup_only', { branch_id: id }); modes[id] = m; }
  const slots = {}; if (!t) for (const id of orgs.keys()) { const v = !queue1[id] && !inBundle(id) && b.slots && b.slots[id]; if (v && str(v.slot_id)) { const x = await plans().slotFor(c, id, v, { plan: Boolean(plan) }); slots[id] = { slot_id: x.slot_id, date: x.date }; } } // eslint-disable-line no-await-in-loop
  let to = null;
  if (Object.values(modes).some((m) => m !== 'pickup')) {
    const at = recipient ? family().place(recipient) : b.deliver_to || {}; to = OD.cleanPlace(at); const iso = ISO[to.province]; if (!iso) fail(400, 'invalid_delivery', { field: 'province' }); to.province_code = iso; to.note = text(at.note, 'note', 0, 300); to.access = loads().readAccess(at.access);
    for (const [id, m] of Object.entries(modes)) { const r = orgs.get(id); if (m === 'seller_delivers' && !queue1[id] && !(b.trips && b.trips[id]) && !rows.some((x) => x.branch_id === id && x.price.flash_id) && r.province_code !== iso && !r.service_provinces.includes(iso)) fail(409, 'out_of_area', { branch_id: id, branch_name: r.branch_name, province: to.province }); }
  }
  const cutoffs = bun ? [bun.cutoff_at] : []; const tripOn = {}; if (!t && !plan && to && b.trips) for (const [id, m] of Object.entries(modes)) if (str(b.trips[id])) { if (m !== 'seller_delivers' || queue1[id] || slots[id]) bad('trips'); tripOn[id] = await rides().take(c, id, str(b.trips[id]), to.province_code, await rides().itemsOf(c, rows.filter((r) => r.branch_id === id))); cutoffs.push(tripOn[id].cutoff_at); } // รอบส่งที่ร้านเปิดให้จอง (lib/storeTrip.js) // eslint-disable-line no-await-in-loop
  for (const r of rows.filter((x) => x.install)) { if (modes[r.branch_id] === 'pickup') fail(409, 'install_needs_place', { name: r.name }); if (!await jobs().covers(c, r.org_id, r.service.skill, to.province_code)) fail(409, 'install_out_of_area', { name: r.name, province: to.province }); } // eslint-disable-line no-await-in-loop
  const ship = { ...tripOn }; for (const [id, p] of Object.entries(queue1)) ship[id] = await queues().shipOf(c, id, p, to.province); // eslint-disable-line no-await-in-loop
  if (!t && !plan && to) for (const [id, m] of Object.entries(modes)) if (m === 'seller_delivers' && !ship[id]) { const g = orgs.get(id); const x = await loads().shipQuote(c, id, { lat: g.lat, lng: g.lng }, to, rows.filter((r) => r.branch_id === id)); if (x) ship[id] = x; } // eslint-disable-line no-await-in-loop
  await c.query(`DELETE FROM market.quote WHERE buyer_type = $1 AND buyer_id = $2 AND used_at IS NULL AND expires_at < now() - interval '1 day'`, [buyer.type, buyer.id]);
  const q = (await c.query(`INSERT INTO market.quote (buyer_type, buyer_id, deliver_to, modes, tail_id, slots, ship, expires_at) SELECT $1, $2, $3, $4, $5, $6, $7, LEAST(now() + make_interval(mins => quote_minutes), $8) FROM market.setting WHERE id = 1 RETURNING quote_id`, [buyer.type, buyer.id, to, modes, t ? t.tail_id : null, JSON.stringify(slots), JSON.stringify(ship), rows.reduce((a, r) => { const u = r.price.flash_until || (r.fuel_type && r.price.until); return u && (!a || u < a) ? u : a; }, cutoffs.length ? new Date(Math.min(...cutoffs)) : null)])).rows[0];
  for (const r of rows) await c.query('INSERT INTO market.quote_line (quote_id, product_id, branch_id, qty, unit_price, amount, fee_percent, price_set_id, service, price_until) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [q.quote_id, r.product_id, r.branch_id, r.qty, r.price.unit_price, r.price.amount, r.fee_percent, r.price.price_set_id, r.install ? JSON.stringify(r.service) : null, r.fuel_type ? r.price.until : null]); // eslint-disable-line no-await-in-loop
  await DF.keepQuote(c, q.quote_id, rows);
  const st = !t && !plan ? await scale().forQuote(c, rows) : null; if (st) await c.query('UPDATE market.quote SET stall = $2 WHERE quote_id = $1', [q.quote_id, JSON.stringify(st)]);
  if (bun) await c.query('UPDATE market.quote SET bundle = $2 WHERE quote_id = $1', [q.quote_id, JSON.stringify(bun)]); if (deal) await c.query('UPDATE market.quote SET tail_deal = $2 WHERE quote_id = $1', [q.quote_id, deal]); if (recipient) await c.query('UPDATE market.quote SET recipient_id = $2 WHERE quote_id = $1', [q.quote_id, recipient.recipient_id]);
  for (const r of rows.filter((x) => x.price.flash_id)) await c.query('UPDATE market.quote_line SET flash_id = $4 WHERE quote_id = $1 AND product_id = $2 AND branch_id = $3', [q.quote_id, r.product_id, r.branch_id, r.price.flash_id]); // eslint-disable-line no-await-in-loop
  for (const r of rows.filter((x) => x.price.deal_id)) await c.query('UPDATE market.quote_line SET deal_id = $4 WHERE quote_id = $1 AND product_id = $2 AND branch_id = $3', [q.quote_id, r.product_id, r.branch_id, r.price.deal_id]); // eslint-disable-line no-await-in-loop
  for (const r of rows.filter((x) => x.price.markdown_id)) await c.query('UPDATE market.quote_line SET markdown_id = $4 WHERE quote_id = $1 AND product_id = $2 AND branch_id = $3', [q.quote_id, r.product_id, r.branch_id, r.price.markdown_id]); // eslint-disable-line no-await-in-loop
  if (!t && !plan) await promo().forQuote(c, buyer, q.quote_id); // คูปองและส่งฟรีของร้าน (lib/stallPromo.js)
  return quoteView(c, buyer, q.quote_id);
}
/** ของในตู้: จำนวน ราคา ขั้นต่ำ และจุดรับมาจากตู้ ไม่ใช่สต๊อกปกติของสาขา */
function fromTail(r, t) {
  const l = t.lines.get(r.product_id); Object.assign(r, { available: l.available, min_qty: l.min_qty, step_qty: 1, max_qty: null, province_code: t.place.province_code, lat: t.place.lat, lng: t.place.lng, why: r.why.filter((w) => !['out_of_stock', 'no_price', 'not_sold_here'].includes(w)) }); if (l.available <= 0) r.why.push('out_of_stock');
}
async function quoteView(c, buyer, id) {
  const q = isUuid(id) ? (await c.query('SELECT * FROM market.quote WHERE quote_id = $1 AND buyer_type = $2 AND buyer_id = $3', [id, buyer.type, buyer.id])).rows[0] : null; if (!q) fail(404, 'quote_not_found');
  const lines = (await c.query(`SELECT l.product_id, l.branch_id, l.qty::float8 AS qty, l.unit_price::float8 AS unit_price, l.amount::float8 AS amount, p.name, p.unit, p.photo_url, to_jsonb(l)->>'flash_id' AS flash_id, to_jsonb(l)->>'markdown_id' AS markdown_id, p.weight_kg::float8 AS weight_kg, p.temp_min_c IS NOT NULL AS cold, l.service, p.tank_per_unit, p.fuel_type, l.price_until, y.name AS tank_name, y.rate::float8 AS tank_rate, b.name AS branch_name, b.province_code, b.pay_when, b.lat::float8 AS lat, b.lng::float8 AS lng, o.org_name
     FROM market.quote_line l JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = l.branch_id JOIN identity.organization o ON o.org_id = b.org_id LEFT JOIN market.tank_type y ON y.type_id = p.tank_type_id WHERE l.quote_id = $1 ORDER BY o.org_name, b.name, p.name`, [id])).rows;
  const st = await setting(c); const groups = []; const pct = await gather().percent(c); const t = q.tail_id ? (await c.query('SELECT tail_id, tail_no, title, status, eta, deadline_at, place FROM market.tail WHERE tail_id = $1', [q.tail_id])).rows[0] : null; if (t) for (const l of lines) Object.assign(l, { province_code: t.place.province_code, lat: t.place.lat, lng: t.place.lng, pay_when: 'before', branch_name: t.place.name });
  for (const l of lines) {
    let g = groups.find((x) => x.branch_id === l.branch_id);
    if (!g) {
      g = { branch_id: l.branch_id, seller: l.org_name, branch_name: l.branch_name, province: TH_PROVINCE_NAME[l.province_code], mode: q.modes[l.branch_id], pay_when: l.pay_when, lines: [], goods: 0, freight: null, fuel_until: null, slot: (q.slots || {})[l.branch_id] || null, ship: (q.ship || {})[l.branch_id] || null, tanks: 0, tank_deposit: 0, install: 0 }; groups.push(g); if (g.slot) { const z = (await c.query(`${plans().SLOT} WHERE s.slot_id = $1`, [g.slot.slot_id])).rows[0]; g.slot = { ...g.slot, label: `วัน${plans().thDay(g.slot.date)} ${z.time_from}–${z.time_to} น.` }; } // eslint-disable-line no-await-in-loop
      if (q.bundle && q.bundle.branches.includes(l.branch_id)) g.bundle = true; g.gather_percent = g.mode === 'buyer_arranges' && !g.ship && !g.bundle ? pct : 0; if (g.mode !== 'pickup' && !g.ship && !g.bundle) { const w = lines.filter((x) => x.branch_id === l.branch_id); g.freight = await freight(c, l, q.deliver_to, w.reduce((a, x) => a + (x.weight_kg || 0) * x.qty, 0), w.some((x) => x.cold)); } // eslint-disable-line no-await-in-loop
    }
    g.lines.push({ product_id: l.product_id, name: l.name, unit: l.unit, photo_url: l.photo_url, qty: l.qty, unit_price: l.unit_price, amount: l.amount, flash: Boolean(l.flash_id), down: Boolean(l.markdown_id), install: l.service ? { fee: l.service.fee, amount: cents(l.service.fee * l.qty), incl: l.service.incl } : null }); if (l.service) g.install = cents(g.install + l.service.fee * l.qty); if (l.price_until && (!g.fuel_until || l.price_until < g.fuel_until)) g.fuel_until = l.price_until; g.goods = Math.round((g.goods + l.amount) * 100) / 100; if (l.tank_name) { const k = Math.round(l.qty * l.tank_per_unit); g.tanks += k; g.tank_deposit = Math.round((g.tank_deposit + k * l.tank_rate) * 100) / 100; }
  }
  await scale().onQuote(c, q, groups); const boxes = cents(groups.reduce((a, g) => a + (g.box || 0), 0));
  const off = await promo().onQuote(c, buyer, q, groups);
  for (const g of groups) g.gather = g.gather_percent ? { percent: pct, amount: gather().part(g.goods, pct) } : null;
  return { ...(q.bundle ? { bundle: bundles().forQuote(q) } : {}), quote_id: q.quote_id, expires_at: q.expires_at, expired: !q.used_at && q.expires_at <= new Date(), used: Boolean(q.used_at), tail: t && { ...t, place: { name: t.place.name, address: t.place.address, province: t.place.province } }, deliver_to: q.deliver_to, groups, goods: Math.round(groups.reduce((a, g) => a + g.goods, 0) * 100) / 100, shipping: Math.round(groups.reduce((a, g) => a + (g.ship ? g.ship.total : 0), 0) * 100) / 100, ...(boxes ? { boxes } : {}), discount: off, install: cents(groups.reduce((a, g) => a + g.install, 0)), confirm_hours: st.confirm_hours, ...(q.recipient_id || buyer.type === 'member' ? await family().check(c, buyer, q.recipient_id, cents(boxes - off + groups.reduce((a, g) => a + g.goods + (g.ship ? g.ship.total : 0), 0))) : {}), ...(q.recipient_id ? { diet: await family().dietCheck(c, q.recipient_id, lines.map((l) => l.product_id)) } : {}) };
}
/** ค่ารถเหมาคันโดยประมาณ ตามน้ำหนักจริงและของแช่เย็น — ร้านเป็นผู้แจ้งค่าส่งจริง · ไม่มีราคากลางของรถเย็นขนาดนั้น = ใช้รถธรรมดาและบอกไว้ */
const FITS = [[1500, 'pickup'], [6000, '6w'], [15000, '10w'], [30000, 'trailer']];
async function freight(c, from, to, kg = 0, cold = false) {
  const vc = (FITS.find(([max]) => kg <= max) || [])[1]; if (!vc) return null; let road; try { road = await RD.route(c, { lat: from.lat, lng: from.lng }, { lat: to.lat, lng: to.lng }); } catch (e) { if (e && e.status) return null; throw e; }
  for (const k of cold ? [`${vc}_reefer`, vc] : [vc]) if (FP.VEHICLE_CLASSES.includes(k)) try { const q = await FP.quote(c, { vehicle_class: k, distance_km: road.distance_km, job_type: 'direct' }); return { estimate: q.freight_price, distance_km: road.distance_km, vehicle: FP.VEHICLE_TH[k], cold, reefer: k !== vc }; } catch (e) { if (!(e && e.status)) throw e; } // eslint-disable-line no-await-in-loop
  return null;
}

// ------------------------------------------------------------------ สต๊อก
/** กันของตามวันหมดอายุก่อน · need = [{ line_id, product_id, branch_id, qty, until? = วันรับของ ห้ามใช้ล็อตที่หมดอายุก่อนวันนั้น }] · ไม่พอแม้บรรทัดเดียว = โยน error ทั้งธุรกรรม */
async function reserve(c, need, actor, ref, tail = null) {
  const lots = (await c.query(`SELECT l.lot_id, l.product_id, l.branch_id, (l.on_hand - l.reserved)::float8 AS free, l.expires_on, to_char(l.expires_on, 'YYYY-MM-DD') AS exp_day, l.created_at FROM market.lot l
     WHERE (l.product_id, l.branch_id) IN (SELECT * FROM unnest($1::uuid[], $2::uuid[])) AND l.tail_id IS NOT DISTINCT FROM $3::uuid AND (l.status = 'ok' OR l.hold_by = 'tail') AND (l.expires_on IS NULL OR l.expires_on >= (now() AT TIME ZONE 'Asia/Bangkok')::date) AND ${M.ON_SALE('l')} ORDER BY l.lot_id FOR UPDATE`, [need.map((n) => n.product_id), need.map((n) => n.branch_id), tail])).rows;
  const plan = []; const short = [];
  for (const n of need) {
    let left = n.qty; const mine = lots.filter((l) => l.product_id === n.product_id && l.branch_id === n.branch_id && l.free > 0 && !(n.until && l.exp_day && l.exp_day < n.until)).sort((a, b) => (a.expires_on || Infinity) - (b.expires_on || Infinity) || a.created_at - b.created_at);
    for (const l of mine) { if (left <= 0) break; const k = Math.min(left, l.free); l.free = r3(l.free - k); left = r3(left - k); plan.push({ line_id: n.line_id, lot_id: l.lot_id, qty: k }); }
    if (left > 0) short.push({ product_id: n.product_id, name: n.name, unit: n.unit, wanted: n.qty, available: r3(n.qty - left) });
  }
  if (short.length) fail(409, 'stock_changed', { short });
  for (const x of plan.sort((a, b) => (a.lot_id < b.lot_id ? -1 : 1))) {
    /* eslint-disable no-await-in-loop */
    await M.move(c, x.lot_id, { kind: 'reserve', res: x.qty, ref, actor });
    await c.query('INSERT INTO market.sale_alloc (line_id, lot_id, qty) VALUES ($1, $2, $3) ON CONFLICT (line_id, lot_id) DO UPDATE SET qty = market.sale_alloc.qty + EXCLUDED.qty', [x.line_id, x.lot_id, x.qty]);
    /* eslint-enable no-await-in-loop */
  }
}
/** คืนของที่กันไว้ · keep = จำนวนที่ยังต้องกันไว้ต่อบรรทัด (ไม่ระบุ = คืนทั้งหมด) */
async function release(c, s, actor, keep = null) {
  const rows = (await c.query('SELECT a.line_id, a.lot_id, a.qty::float8 AS qty FROM market.sale_alloc a JOIN market.sale_line l USING (line_id) WHERE l.sale_id = $1 AND a.qty > 0 ORDER BY a.lot_id FOR UPDATE OF a', [s.sale_id])).rows; const left = new Map(keep || []); const got = await picks().stagedOf(c, rows.map((a) => a.line_id)); if (got.size) rows.sort((a, b) => (got.get(`${b.line_id}|${b.lot_id}`) || 0) - (got.get(`${a.line_id}|${a.lot_id}`) || 0)); // ของที่หยิบมาแล้วเก็บไว้ใช้ก่อน
  for (const a of rows) {
    const k = keep ? Math.min(a.qty, left.get(a.line_id) || 0) : 0; if (keep) left.set(a.line_id, r3((left.get(a.line_id) || 0) - k)); const back = r3(a.qty - k); if (back <= 0) continue; // eslint-disable-line no-continue
    const out = r3(back - (got.size ? await picks().letGo(c, a.line_id, a.lot_id, k) : 0)); if (out > 0) await M.move(c, a.lot_id, { kind: 'unreserve', res: -out, ref: s.sale_no, actor }); await c.query('UPDATE market.sale_alloc SET qty = $3 WHERE line_id = $1 AND lot_id = $2', [a.line_id, a.lot_id, k]); // eslint-disable-line no-await-in-loop
  }
}

// ------------------------------------------------------------------ สร้างคำสั่งซื้อ
async function place(c, buyer, b, { plan = null, rfq = null, deal = false } = {}) {
  const id = str(b.quote_id); const q = isUuid(id) ? (await c.query('SELECT * FROM market.quote WHERE quote_id = $1 AND buyer_type = $2 AND buyer_id = $3 FOR UPDATE', [id, buyer.type, buyer.id])).rows[0] : null; if (!q) fail(404, 'quote_not_found');
  const existing = async (repeat) => ({ repeat, ...(q.bundle ? { bundle_id: ((await c.query('SELECT bundle_id FROM market.bundle WHERE quote_id = $1', [id])).rows[0] || {}).bundle_id } : {}), sales: (await c.query('SELECT sale_id, sale_no, status FROM market.sale WHERE quote_id = $1 ORDER BY sale_no', [id])).rows });
  if (q.used_at) return existing(true); if (q.expires_at <= new Date()) fail(409, 'quote_expired'); const t = q.tail_id ? await tails().forSale(c, q.tail_id, { lock: true }) : null;
  const lines = (await c.query(`SELECT l.*, l.qty::float8 AS qty, p.brand, p.model, p.warranty, k.serials, p.name, p.sku, p.unit, p.weight_kg, p.volume_m3, p.length_m, p.weigh_basis, p.weigh_tol, p.category_code, p.spec, p.tank_type_id, p.tank_per_unit, p.fuel_type, p.net_kg, y.rate AS tank_rate, s.fields, b.org_id, b.pay_when, ${M.BLOCK_SQL} AS why FROM market.quote_line l JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = l.branch_id
     JOIN market.product_branch pb ON pb.product_id = l.product_id AND pb.branch_id = l.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN market.category_schema s ON s.schema_id = p.schema_id LEFT JOIN market.tank_type y ON y.type_id = p.tank_type_id WHERE l.quote_id = $1 ORDER BY l.branch_id, p.name`, [id])).rows;
  const gone = await require('./store').hidden(c, buyer, lines.map((l) => l.product_id)); if (gone.length) fail(409, 'lines_unavailable', { reason: 'members_only', problems: lines.filter((l) => gone.includes(l.product_id)).map((l) => ({ product_id: l.product_id, branch_id: l.branch_id, why: ['unavailable'] })) }); // eslint-disable-line global-require
  const shut = lines.find((l) => l.why.includes('no_permit')); if (shut) fuels().deny(shut); const stop = lines.filter((l) => l.why.some((w) => w !== 'out_of_stock' && w !== 'no_price' && !(t && w === 'not_sold_here') && !(rfq && w === 'not_sold_here'))); if (stop.length) fail(409, 'lines_unavailable', { problems: stop.map((l) => ({ product_id: l.product_id, branch_id: l.branch_id, name: l.name, why: ['unavailable'] })) });
  if ((await c.query(`SELECT count(*)::int AS n FROM market.sale WHERE buyer_type = $1 AND buyer_id = $2 AND status IN ('placed', 'priced')`, [buyer.type, buyer.id])).rows[0].n >= 30) fail(409, 'too_many_waiting', { limit: 30 });
  const note = text(b.note, 'note', 0, 300); const actor = buyerActor(buyer); const need = []; const made = [];
  const recipient = q.recipient_id || buyer.type === 'member' ? await family().gate(c, buyer, q.recipient_id, cents(scale().mayAdd(q, b, lines) - promo().offOfQuote(q) + lines.reduce((a, l) => a + Number(l.amount), 0) + Object.values(q.ship || {}).reduce((a, x) => a + Number((x && x.total) || 0), 0) + (plan ? Number(plan.shipping_fee || 0) : 0)), { budgetOk: b.budget_ok === true }) : null; if (recipient) await family().dietGate(c, recipient.recipient_id, lines.map((l) => l.product_id), plan ? plan.diet_ok : b.diet_ok);
  // ที่ว่างของเที่ยวส่งตรวจอีกครั้งพร้อมล็อกเที่ยว ค่าส่งใช้ตามใบเสนอราคา
  for (const [br, z] of Object.entries(q.ship || {})) if (z && z.via === 'trip') { const k = await rides().take(c, br, z.round_id, q.deliver_to.province_code, await rides().itemsOf(c, lines.filter((l) => l.branch_id === br)), { lock: true }); q.ship[br] = { ...k, total: z.total }; } // eslint-disable-line no-await-in-loop
  for (const br of [...new Set(lines.map((l) => l.branch_id))]) {
    /* eslint-disable no-await-in-loop */
    const mine = lines.filter((l) => l.branch_id === br); const mode = q.modes[br]; const fuel = mine.some((l) => l.fuel_type); const until = mine.reduce((a, l) => (l.price_until && (!a || l.price_until < a) ? l.price_until : a), null); const v = q.slots && q.slots[br] ? await plans().slotFor(c, br, q.slots[br], { lock: true, plan: Boolean(plan) }) : null;
    const s = (await c.query(`INSERT INTO market.sale (quote_id, seller_org_id, branch_id, buyer_type, buyer_id, buyer_name, mode, deliver_to, pay_when, hold_until, note, tail_id, eta_ok, count_ok_at, plan_id, slot_id, deliver_date, slot_from, slot_to, ship_quote, rfq_id, bid_id, site_id, fuel, fuel_until) SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, LEAST(now() + make_interval(hours => confirm_hours), $17, $24), $10, $11, $12, CASE WHEN $13 THEN now() END, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24 FROM market.setting WHERE id = 1 RETURNING *`,
      [id, mine[0].org_id, br, buyer.type, buyer.id, buyer.name, mode, mode === 'pickup' ? null : q.deliver_to, t ? 'before' : rfq ? rfq.pay_when : mine[0].pay_when, note, t && t.tail_id, t && t.eta, Boolean(t && t.status === 'selling'), plan && plan.plan_id, v && v.slot_id, v && v.date, v && v.from, v && v.to, q.ship && q.ship[br] ? JSON.stringify(q.ship[br]) : null, rfq && rfq.rfq_id, rfq && rfq.bid_id, rfq && rfq.site_id, fuel, fuel ? until : null])).rows[0]; made.push(s);
    if (recipient) await family().mark(c, s, recipient); if (rides().isTrip(s)) { s.deliver_date = rides().dayOf(s.ship_quote.arrive_from); await c.query('UPDATE market.sale SET deliver_date = $2 WHERE sale_id = $1', [s.sale_id, s.deliver_date]); }
    for (const l of mine) {
      const SH = require('./marketShow'); const told = await SH.factsOf(c, l.product_id, br, t && t.tail_id); const spec = l.fields.filter((f) => !SH.hides(told)(f.key) && l.spec[f.key] !== undefined).map((f) => ({ label: f.label, unit: f.unit || null, value: l.spec[f.key] })); spec.push(...SH.asSpec(told, l.unit, l.category_code === 'fresh_fruit')); // eslint-disable-line global-require
      const lid = (await c.query('INSERT INTO market.sale_line (sale_id, product_id, category_code, sku, name, unit, weight_kg, spec, qty, unit_price, fee_percent, tank_type_id, tank_per_unit, tank_rate, volume_m3, length_m, weigh_basis, weigh_tol, rfq_line_id, serials, brand, model, service, warranty, fuel_type, net_kg) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26) RETURNING line_id', [s.sale_id, l.product_id, l.category_code, l.sku, l.name, l.unit, l.weight_kg, JSON.stringify(spec), l.qty, l.unit_price, l.fee_percent, l.tank_type_id, l.tank_type_id && l.tank_per_unit, l.tank_rate, l.volume_m3, l.length_m, l.weigh_basis, l.weigh_basis && l.weigh_tol, rfq ? rfq.lines.get(l.product_id) : null, l.serials, l.serials ? l.brand : null, l.serials ? l.model : null, l.service ? JSON.stringify(l.service) : null, l.serials && l.warranty ? JSON.stringify(l.warranty) : null, l.fuel_type, l.net_kg])).rows[0].line_id;
      need.push({ line_id: lid, product_id: l.product_id, branch_id: br, qty: l.qty, name: l.name, unit: l.unit, until: t ? v && v.date : await picks().untilOf(c, l.org_id, buyer.type, buyer.id, rides().isTrip(s) ? s.deliver_date : v && v.date) });
    }
    if (!t && !rfq) await DF.keepSale(c, id, s);
    if (!t && !plan && !rfq) { await scale().placed(c, s, q, b, lines); await promo().placed(c, q, s, lines); }
    /* eslint-enable no-await-in-loop */
  }
  if (q.tail_deal) await c.query('UPDATE market.sale SET tail_deal = $2 WHERE sale_id = ANY($1::uuid[])', [made.map((s) => s.sale_id), q.tail_deal]);
  await deals().use(c, lines, made); await flash().use(c, lines, made); await reserve(c, need, actor, made.map((s) => s.sale_no).join(' '), t && t.tail_id); await c.query('UPDATE market.quote SET used_at = now() WHERE quote_id = $1', [id]); if (q.bundle) await bundles().make(c, buyer, q, made); if (!plan && !rfq) await require('./storeDraft').used(c, id, made); // eslint-disable-line global-require
  // จองจากตู้: ของกันไว้แล้วและราคาประกาศไว้แล้ว จึงยืนยันทันที ยกเว้นร้านต้องแจ้งค่าส่งก่อน
  // รอบส่งประจำ: ร้านรับแผนและค่าส่งไว้แล้ว ยืนยันทันทีและไม่แจ้งเตือนทุกรอบ (ดูที่งานส่งของวัน)
  if (plan) { const [s] = made; if (plan.shipping_fee > 0) await c.query(`INSERT INTO market.sale_charge (sale_id, kind, label, amount) VALUES ($1, 'shipping', 'ค่าส่งตามรอบ', $2)`, [s.sale_id, plan.shipping_fee]); await say(c, s, 'placed', 'system'); await becomeConfirmed(c, s, 'system'); return existing(false); }
  // ผู้ชนะการขอราคายืนราคาไว้แล้ว: ยืนยันทันที ค่าส่งตามข้อเสนอ ไม่คิดซ้ำกับค่าวัสดุ
  if (rfq) { const [s] = made; if (rfq.freight > 0) await c.query(`INSERT INTO market.sale_charge (sale_id, kind, label, amount) VALUES ($1, 'shipping', 'ค่าส่งตามใบเสนอราคา', $2)`, [s.sale_id, rfq.freight]); await say(c, s, 'placed', actor); await becomeConfirmed(c, s, 'system'); await notify(c, s, 'seller', 'ผู้ซื้อออกใบสั่งซื้อจากข้อเสนอของคุณ', `${s.sale_no} จาก ${s.buyer_name} · ${rfq.rfq_no}`); return existing(false); }
  for (const s of made) { await say(c, s, 'placed', actor); if (t && s.mode !== 'seller_delivers') { await becomeConfirmed(c, s, 'system'); await notify(c, s, 'seller', 'มีผู้ซื้อจองของในตู้', `${s.sale_no} จาก ${s.buyer_name} · ${t.tail_no}`); } else if (!deal) await notify(c, s, 'seller', 'มีคำสั่งซื้อใหม่', `${s.sale_no} จาก ${s.buyer_name} — ตอบภายใน ${thaiTime(s.hold_until)}`); } // eslint-disable-line no-await-in-loop
  return existing(false);
}
const bundles = () => require('./stallBundle'); const picks = () => require('./storePick'); const rides = () => require('./storeTrip'); const cash = () => require('./storeMoney'); // eslint-disable-line global-require
const thaiTime = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const say = (c, s, action, actor, detail = {}) => M.log(c, { org: s.seller_org_id, branch: s.branch_id, subject: 'sale', id: s.sale_id, action, detail: { name: s.sale_no, ...detail }, actor });
const notify = (c, s, to, title, body) => WN.add(c, to === 'seller' ? { org: s.seller_org_id } : WN.who(s.buyer_type, s.buyer_id), { kind: 'market_sale', id: s.sale_id }, title, body, to === 'seller' ? `/inputsupplier/market.html#sale=${s.sale_id}` : `/market.html#sale=${s.sale_id}`);
const other = (side) => (side === 'buyer' ? 'seller' : 'buyer');
const bump = (c, s, set = '', args = []) => c.query(`UPDATE market.sale SET version = version + 1, updated_at = now()${set ? `, ${set}` : ''} WHERE sale_id = $1`, [s.sale_id, ...args]);
const linesOf = async (c, s) => (await c.query('SELECT line_id, product_id, name, unit, serials, qty::float8 AS qty, moving_qty::float8 AS moving, accepted_qty::float8 AS accepted, dropped_qty::float8 AS dropped, returned_qty::float8 AS returned FROM market.sale_line WHERE sale_id = $1 ORDER BY name FOR UPDATE', [s.sale_id])).rows.map((l) => ({ ...l, left: r3(l.qty - l.moving - l.accepted - l.dropped) }));
const money = async (c, s) => { const m = (await c.query('SELECT goods::float8 AS goods, charges::float8 AS charges, deposit::float8 AS deposit, total::float8 AS total, paid::float8 AS paid, pending::int AS pending, balance::float8 AS balance FROM market.v_sale_money WHERE sale_id = $1', [s.sale_id])).rows[0]; return m; };

/** ปิดก่อนยืนยัน: ร้านปฏิเสธ · ผู้ซื้อยกเลิก · หมดเวลา */
async function closeEarly(c, s, status, reason, actor) {
  await release(c, s, actor); await bump(c, s, 'status = $2, hold_until = NULL, closed_reason = $3', [status, reason]); await say(c, s, status, actor, { reason }); await bundles().lost(c, s);
}
/** คืนของของคำสั่งซื้อที่เลยเวลา ครั้งละหนึ่งรายการต่อธุรกรรม · คืน true เมื่อยังอาจมีต่อ */
async function expireOne(c) {
  const s = (await c.query('SELECT * FROM market.sale WHERE hold_until <= now() ORDER BY hold_until LIMIT 1 FOR UPDATE SKIP LOCKED')).rows[0]; if (!s) return false;
  await closeEarly(c, s, 'expired', s.status === 'placed' ? 'ร้านไม่ตอบภายในเวลา' : 'ผู้ซื้อไม่ยืนยันค่าส่งภายในเวลา', 'system'); await notify(c, s, 'buyer', 'คำสั่งซื้อหมดเวลา', `${s.sale_no} คืนของเข้าสต๊อกแล้ว สั่งใหม่ได้`); return true;
}
async function expireDue(c) { let n = 0; while (n < 200 && await txn(c, () => expireOne(c))) n += 1; return n; } // eslint-disable-line no-await-in-loop
const alive = (s) => { if (s.hold_until && s.hold_until <= new Date()) fail(409, 'sale_expired'); };
async function becomeConfirmed(c, s, actor) {
  if (s.tail_id) { const t = (await c.query('SELECT * FROM market.tail WHERE tail_id = $1', [s.tail_id])).rows[0]; await bump(c, s, `status = 'confirmed', hold_until = NULL, confirmed_at = now(), pay_by = CASE WHEN count_ok_at IS NOT NULL THEN ${tails().PAY_BY} END`); await say(c, s, 'confirmed', actor); await tails().askDue(c, t, { sale: s.sale_id }); return; }
  await bump(c, s, `status = 'confirmed', hold_until = NULL, confirmed_at = now(), pay_by = CASE WHEN pay_when = 'before' THEN now() + make_interval(hours => (SELECT pay_hours FROM market.setting WHERE id = 1)) END`); await jobs().make(c, s); await say(c, s, 'confirmed', actor); await scale().confirmed(c, s); if (rides().isTrip(s)) await rides().join(c, s);
}
async function confirm(c, s, side, b, actor) {
  alive(s);
  if (side === 'seller') {
    if (s.status !== 'placed') fail(409, 'wrong_status', { status: s.status });
    if (s.mode !== 'seller_delivers') { await becomeConfirmed(c, s, actor); await notify(c, s, 'buyer', 'ร้านรับคำสั่งซื้อแล้ว', s.sale_no); return; }
    const told = s.ship_quote ? s.ship_quote.total : null; const fee = told !== null && !str(b.shipping_fee) ? told : num(b.shipping_fee, 'shipping_fee', { dp: 2, max: 1e6 }); await c.query(`INSERT INTO market.sale_charge (sale_id, kind, label, amount) VALUES ($1, 'shipping', 'ค่าส่ง', $2)`, [s.sale_id, fee]);
    // ค่าส่งเท่าเดิมหรือต่ำกว่าที่ผู้ซื้อเห็นตอนสั่ง ไม่ต้องยืนยันซ้ำ
    const net = await promo().shipNet(c, s, fee); // หักส่วนที่ร้านออกค่าส่งให้
    if (!net || (told !== null && fee <= told)) { await becomeConfirmed(c, s, actor); await notify(c, s, 'buyer', 'ร้านรับคำสั่งซื้อแล้ว', `${s.sale_no} ${net ? `ค่าส่ง ${net.toLocaleString('th-TH')} บาท` : 'ส่งฟรี'}`); return; }
    await bump(c, s, `status = 'priced', hold_until = now() + make_interval(hours => (SELECT confirm_hours FROM market.setting WHERE id = 1))`); await say(c, s, 'priced', actor, { amount: net }); await notify(c, s, 'buyer', 'ร้านแจ้งค่าส่งแล้ว รอคุณยืนยัน', `${s.sale_no} ค่าส่ง ${net.toLocaleString('th-TH')} บาท${net < fee ? ` (ร้านออกให้แล้ว ${(fee - net).toLocaleString('th-TH')} บาท)` : ''}`);
  } else { if (s.status !== 'priced') fail(409, 'wrong_status', { status: s.status }); await becomeConfirmed(c, s, actor); await notify(c, s, 'seller', 'ผู้ซื้อยืนยันค่าส่งแล้ว', s.sale_no); }
}
async function stop(c, s, side, reason, actor) {
  if (!['placed', 'priced'].includes(s.status)) fail(409, 'wrong_status', { status: s.status });
  await closeEarly(c, s, side === 'seller' ? 'rejected' : 'cancelled', reason, actor); await notify(c, s, other(side), side === 'seller' ? 'ร้านไม่รับคำสั่งซื้อ' : 'ผู้ซื้อยกเลิกคำสั่งซื้อ', `${s.sale_no}${reason ? ` — ${reason}` : ''}`);
}

// ------------------------------------------------------------------ ส่งและรับของ
const needConfirmed = (s) => { if (s.status !== 'confirmed') fail(409, 'wrong_status', { status: s.status }); };
const requestId = (b) => { const r = str(b.request_id) || null; if (r && !/^[\w.-]{8,80}$/.test(r)) bad('request_id'); return r; };
/** เลือกล็อตให้จำนวนที่จะส่ง (หมดอายุก่อนออกก่อน) จากของที่กันไว้ · ล็อตที่ถูกกักหรือหมดอายุหลังสั่งซื้อปล่อยแล้วจัดล็อตอื่นแทน · want = [{ line, qty }] → [{ line_id, lot_id, qty }] */
async function allocate(c, s, want, actor) {
  const ids = want.map((w) => w.line.line_id);
  for (const a of (await c.query(`SELECT a.line_id, a.lot_id, a.qty::float8 AS qty FROM market.sale_alloc a JOIN market.lot l USING (lot_id) WHERE a.line_id = ANY($1::uuid[]) AND a.qty > 0 AND (l.status <> 'ok' OR l.expires_on < (now() AT TIME ZONE 'Asia/Bangkok')::date) ORDER BY a.lot_id`, [ids])).rows) { const out = r3(a.qty - await picks().letGo(c, a.line_id, a.lot_id)); if (out > 0) await M.move(c, a.lot_id, { kind: 'unreserve', res: -out, ref: s.sale_no, actor }); await c.query('UPDATE market.sale_alloc SET qty = 0 WHERE line_id = $1 AND lot_id = $2', [a.line_id, a.lot_id]); } // eslint-disable-line no-await-in-loop
  const has = new Map((await c.query('SELECT line_id, sum(qty)::float8 AS q FROM market.sale_alloc WHERE line_id = ANY($1::uuid[]) GROUP BY 1', [ids])).rows.map((x) => [x.line_id, x.q]));
  // ส่งแทนของที่ถูกปฏิเสธหรือขาด: ของที่กันไว้เดิมออกไปแล้ว ต้องกันเพิ่มก่อน
  const more = want.filter((w) => w.qty > (has.get(w.line.line_id) || 0)).map((w) => ({ line_id: w.line.line_id, product_id: w.line.product_id, branch_id: s.branch_id, qty: r3(w.qty - (has.get(w.line.line_id) || 0)), name: w.line.name, unit: w.line.unit })); if (more.length && !s.tail_id) { const until = await picks().untilOf(c, s.seller_org_id, s.buyer_type, s.buyer_id); if (until) more.forEach((m) => { m.until = until; }); } if (more.length) await reserve(c, more, actor, s.sale_no, s.tail_id);
  const alloc = (await c.query('SELECT a.line_id, a.lot_id, a.qty::float8 AS qty, l.expires_on FROM market.sale_alloc a JOIN market.lot l USING (lot_id) WHERE a.line_id = ANY($1::uuid[]) AND a.qty > 0 ORDER BY a.lot_id FOR UPDATE OF l', [ids])).rows; const out = []; const got = await picks().stagedOf(c, ids); const first = (a) => (got.get(`${a.line_id}|${a.lot_id}`) || 0);
  for (const w of want) {
    let left = w.qty; for (const a of alloc.filter((x) => x.line_id === w.line.line_id).flatMap((x) => { const g = Math.min(first(x), x.qty); return g > 0 && g < x.qty ? [{ ...x, qty: g, on: 1 }, { ...x, qty: r3(x.qty - g), on: 0 }] : [{ ...x, on: g > 0 ? 1 : 0 }]; }).sort((x, y) => y.on - x.on || (x.expires_on || Infinity) - (y.expires_on || Infinity))) { if (left <= 0) break; const k = Math.min(left, a.qty); const same = out.find((o) => o.line_id === a.line_id && o.lot_id === a.lot_id); if (same) { same.qty = r3(same.qty + k); left = r3(left - k); continue; } // eslint-disable-line no-continue
      left = r3(left - k); out.push({ line_id: w.line.line_id, lot_id: a.lot_id, qty: k }); }
    if (left > 0) fail(409, 'stock_changed');
  }
  return out;
}
/** ของออกจากร้านจริง: ตัดสต๊อกรายล็อตและเปิดเที่ยวส่ง · out = [{ line_id, lot_id, qty }] ที่กันไว้แล้ว */
async function ship(c, s, out, t, actor) {
  await picks().shipping(c, s, out); // ของที่หยิบมาจัดไว้แล้ว (lib/storePick.js)
  const d = (await c.query(`INSERT INTO market.delivery (sale_id, trip_no, vehicle, driver, driver_phone, note, request_id, sent_by, load_id, track_token, tank_back, sent_at) VALUES ($1, (SELECT count(*) + 1 FROM market.delivery WHERE sale_id = $1), $2, $3, $4, $5, $6, $7, $8, $9, $11, COALESCE($10, now())) RETURNING delivery_id, trip_no`,
    [s.sale_id, t.vehicle || null, t.driver || null, t.phone || null, t.note || null, t.request_id || null, actor, t.load_id || null, t.track_token || null, t.at || null, t.tank_back ? JSON.stringify(t.tank_back) : null])).rows[0]; const sum = new Map();
  for (const x of out.slice().sort((p, q) => (p.lot_id < q.lot_id ? -1 : 1))) {
    /* eslint-disable no-await-in-loop */
    await M.move(c, x.lot_id, { kind: 'sale', hand: -x.qty, res: -x.qty, ref: `${s.sale_no}/${d.trip_no}`, actor }); await c.query('UPDATE market.sale_alloc SET qty = qty - $3 WHERE line_id = $1 AND lot_id = $2', [x.line_id, x.lot_id, x.qty]);
    await c.query('INSERT INTO market.delivery_line (delivery_id, line_id, lot_id, qty_sent) VALUES ($1, $2, $3, $4)', [d.delivery_id, x.line_id, x.lot_id, x.qty]); sum.set(x.line_id, r3((sum.get(x.line_id) || 0) + x.qty));
    /* eslint-enable no-await-in-loop */
  }
  await units().load(c, s, d.delivery_id, out); for (const [id, q] of sum) await c.query('UPDATE market.sale_line SET moving_qty = moving_qty + $2 WHERE line_id = $1', [id, q]); // eslint-disable-line no-await-in-loop
  await require('./marketQuality').touch(c, out.map((x) => x.lot_id)); // eslint-disable-line global-require
  await bump(c, s); await say(c, s, 'sent', actor, { trip: d.trip_no }); await notify(c, s, 'buyer', s.mode === 'pickup' ? 'ร้านส่งมอบของแล้ว' : 'ของออกจากร้านแล้ว', `${s.sale_no} เที่ยวที่ ${d.trip_no} — ตรวจนับแล้วบันทึกรับ`); if (s.recipient_id && s.mode !== 'pickup') await family().onSent(c, s, d.delivery_id, t); return d.delivery_id;
}
/** เงื่อนไขก่อนส่งของหรือจัดขึ้นรถ · queue = เรียกจาก lib/queueShip.js เท่านั้น */
async function gate(c, s, { queue = false } = {}) {
  needConfirmed(s); if (!queue) queues().notQueue(s); if (s.tail_id) await tails().gate(c, s); await scale().guard(c, s); if (s.pay_when === 'before') { const m = await money(c, s); if (m.balance > 0) fail(409, 'not_paid_yet', { balance: m.balance, sale_no: s.sale_no }); }
  if ((await c.query(`SELECT 1 FROM market.sale_change WHERE sale_id = $1 AND status IN ('open', 'escalated')`, [s.sale_id])).rowCount) fail(409, 'change_open', { sale_no: s.sale_no });
}
const roundOf = async (c, s) => (await c.query(`SELECT r.round_id, r.round_no, r.name, r.window_from, l.load_id, l.seq, COALESCE(l.status, 'plan') AS status, g.ready_at FROM market.ship_sale g JOIN market.ship_round r USING (round_id) LEFT JOIN market.ship_load l ON l.load_id = g.load_id WHERE g.sale_id = $1 AND g.active`, [s.sale_id])).rows[0] || null;
async function send(c, s, b, actor, { truck = false, queue = false } = {}) {
  const rid = requestId(b); if (rid) { const d = (await c.query('SELECT delivery_id FROM market.delivery WHERE sale_id = $1 AND request_id = $2', [s.sale_id, rid])).rows[0]; if (d) return d.delivery_id; }
  const proof = s.fuel ? await fuels().proofOf(c, s, b) : null; if (proof && proof.done) return proof.done; // หลักฐานเดิมส่งซ้ำ ไม่เพิ่มยอด
  await gate(c, s, { queue }); const rd = await roundOf(c, s); if (rd) fail(409, 'in_round', { round_no: rd.round_no }); if (!truck) await trucks().free(c, s, { market: false }); // ของขึ้นรถที่เรียกไว้แล้ว บันทึกส่งเองซ้ำไม่ได้
  const all = await linesOf(c, s); const want = (Array.isArray(b.lines) ? b.lines : []).map((x) => ({ line: all.find((l) => l.line_id === str(x && x.line_id)) || bad('lines'), qty: num(x.qty, 'qty', { above: true }) })); if (!want.length || new Set(want.map((w) => w.line.line_id)).size !== want.length) bad('lines');
  // คิดตามน้ำหนัก: จำนวนที่ส่งมาจากใบชั่งต้นทาง ส่วนที่เกินยอดสั่งไปอยู่ที่ใบชั่ง
  const heavy = new Map((await loads().linesOf(c, s)).filter((l) => l.weigh_basis).map((l) => [l.line_id, l])); const papers = Array.isArray(b.weigh) ? b.weigh.map((x) => ({ ...x, point: 'origin' })) : [];
  for (const w of want) { const h = heavy.get(w.line.line_id); const p = h && papers.find((x) => str(x.line_id) === w.line.line_id); if (p) { const net = num(p.gross_kg, 'gross_kg', { above: true, dp: 2, max: 2e5 }) - num(p.tare_kg, 'tare_kg', { dp: 2, max: 2e5 }); if (net <= 0) bad('gross_kg'); if (w.line.left > 0) w.qty = Math.min(r3(net / h.kg), w.line.left); } else if (h && h.weigh_basis === 'origin') fail(400, 'weigh_required', { name: w.line.name }); }
  for (const w of want) if (w.qty > w.line.left) fail(409, 'more_than_left', { name: w.line.name, left: w.line.left });
  const code = s.mode === 'pickup' ? await scale().checkCode(c, s, b) : null; if (s.fuel) await fuels().checkSend(c, s, b, want); await units().prepSend(c, s, b, want, actor); const phone = str(b.driver_phone).replace(/[\s-]/g, '') || null; if (phone && !/^\+?[0-9]{9,12}$/.test(phone)) bad('driver_phone');
  const id = await ship(c, s, await allocate(c, s, want, actor), { vehicle: text(b.vehicle, 'vehicle', 0, 60), driver: text(b.driver, 'driver', 0, 120), phone, note: text(b.note, 'note', 0, 300), request_id: rid, tank_back: s.mode === 'pickup' ? await tanks().readBack(c, s, b.tanks) : null }, actor);
  await scale().handed(c, s, code, id); if (proof) await fuels().keepProof(c, s, id, proof.ref); if (papers.length) await loads().weigh(c, s, await tripOf(c, s, id), 'seller', papers, actor); return id;
}
const tripOf = async (c, s, id) => (isUuid(id) ? (await c.query('SELECT * FROM market.delivery WHERE delivery_id = $1 AND sale_id = $2 FOR UPDATE', [id, s.sale_id])).rows[0] : null) || fail(404, 'delivery_not_found');
async function arrive(c, s, id, b, actor) {
  const d = await tripOf(c, s, id); if (d.status !== 'sent') fail(409, 'wrong_status', { status: d.status });
  await c.query(`UPDATE market.delivery SET status = 'arrived', arrived_at = now(), receiver_name = $2, tank_back = COALESCE($3, tank_back) WHERE delivery_id = $1`, [d.delivery_id, text(b.receiver_name, 'receiver_name', 2, 120), await tanks().readBack(c, s, b.tanks)]); await loads().weigh(c, s, d, 'seller', (Array.isArray(b.weigh) ? b.weigh : []).map((x) => ({ ...x, point: 'destination' })), actor); await bump(c, s); if (queues().isQueue(s)) await queues().landed(c, d.delivery_id); await say(c, s, 'arrived', actor, { trip: d.trip_no }); await notify(c, s, 'buyer', 'ของส่งถึงแล้ว', `${s.sale_no} เที่ยวที่ ${d.trip_no} — ตรวจนับแล้วบันทึกรับ`); return d.delivery_id;
}
/** ผู้ซื้อบันทึกจำนวนจริง · ร้านปิดตามจำนวนที่ส่งได้เมื่อส่งถึงแล้วเกินเวลาที่กำหนด (ไม่ปิดเอง) */
async function receive(c, s, id, side, b, actor, { back = false } = {}) {
  const d = await tripOf(c, s, id); if (d.status === 'received') { if (side === 'buyer' && d.received_by === 'buyer') return d.delivery_id; fail(409, 'wrong_status', { status: d.status }); }
  if (back && !d.came_back) fail(409, 'not_came_back');
  if (side === 'seller' && !back) { const st = await setting(c); if (d.status !== 'arrived' || Date.now() - d.arrived_at < st.accept_days * 864e5) fail(409, 'too_early', { days: st.accept_days }); }
  const rows = (await c.query('SELECT delivery_id, line_id, lot_id, qty_sent::float8 AS sent FROM market.delivery_line WHERE delivery_id = $1 ORDER BY line_id, lot_id FOR UPDATE', [d.delivery_id])).rows; const got = new Map(); const more = [];
  if (side === 'buyer') await loads().weigh(c, s, d, 'buyer', (Array.isArray(b.weigh) ? b.weigh : []).map((x) => ({ ...x, point: 'destination' })), actor); const scale = back ? new Map() : await loads().weighed(c, d); const each = await units().tally(c, d, side, b, back);
  for (const line of new Set(rows.map((r) => r.line_id))) {
    /* eslint-disable no-await-in-loop */
    const total = r3(rows.filter((r) => r.line_id === line).reduce((a, r) => a + r.sent, 0)); const x = back ? { accepted: 0, rejected: total, reason: 'ส่งไม่ได้ ของตีกลับ' } : side === 'seller' ? { accepted: total } 
      : each && each.by.has(line) ? { ...each.by.get(line), reason: ((Array.isArray(b.lines) ? b.lines : []).find((l) => l && str(l.line_id) === line) || {}).reason } : (Array.isArray(b.lines) ? b.lines : []).find((l) => l && str(l.line_id) === line) || bad('lines');
    // คิดตามใบชั่ง: จำนวนรับมาจากน้ำหนักสุทธิของฐานที่ตกลง ผู้ซื้อกรอกเฉพาะส่วนที่ไม่รับ
    const w = scale.get(line); if (w && w.qty === null && side === 'buyer') fail(400, 'weigh_required', { line_id: line, basis: w.basis }); if (w && w.qty !== null) { const base = Math.min(w.qty, total); const no = side === 'seller' ? 0 : num(x.rejected ?? 0, 'rejected'); if (no > base) bad('rejected'); Object.assign(x, { accepted: r3(base - no), rejected: no, missing: r3(total - base), reason: str(x.reason) || (no ? '' : 'ตามใบชั่ง') }); if (w.qty > total && !no) more.push([line, r3(w.qty - total), total, w.tol]); }
    let rej = side === 'seller' && !back ? 0 : num(x.rejected ?? 0, 'rejected'); let miss = side === 'seller' && !w ? 0 : num(x.missing ?? 0, 'missing'); const ok = num(x.accepted, 'accepted'); if (r3(ok + rej + miss) !== total) fail(400, 'count_mismatch', { line_id: line, sent: total }); const why = text(x.reason, 'reason', rej + miss > 0 ? 3 : 0, 300);
    for (const r of rows.filter((z) => z.line_id === line)) { const j = Math.min(rej, r.sent); const m = Math.min(miss, r3(r.sent - j)); rej = r3(rej - j); miss = r3(miss - m); await c.query('UPDATE market.delivery_line SET qty_accepted = $4, qty_rejected = $5, qty_missing = $6, reason = $7 WHERE delivery_id = $1 AND line_id = $2 AND lot_id = $3', [r.delivery_id, line, r.lot_id, r3(r.sent - j - m), j, m, why]); }
    await c.query('UPDATE market.sale_line SET moving_qty = moving_qty - $2, accepted_qty = accepted_qty + $3 WHERE line_id = $1', [line, total, ok]); got.set(line, { ok, total });
    // น้ำหนักหายไม่เกินเกณฑ์ ถือว่าส่งครบตามน้ำหนักจริง ไม่ค้างส่ง
    const lack = w && w.qty !== null ? r3(total - Math.min(w.qty, total)) : 0; if (lack > 0 && lack <= total * (w.tol / 100) + 1e-9 && !s.plan_id) await c.query('UPDATE market.sale_line SET dropped_qty = dropped_qty + $2, short_closed = short_closed + $2 WHERE line_id = $1', [line, lack]);
    /* eslint-enable no-await-in-loop */
  }
  await c.query(`UPDATE market.delivery SET status = 'received', received_at = now(), received_by = $2, receiver_name = COALESCE($3, receiver_name) WHERE delivery_id = $1`, [d.delivery_id, side, side === 'buyer' ? text(b.receiver_name, 'receiver_name', 0, 120) : null]);
  await units().landed(c, s, d, each);
  // รอบส่งประจำ: ของที่ไม่รับหรือขาดไม่ทบไปรอบถัดไป คิดเงินเฉพาะที่รับจริง
  if (s.plan_id && !back) for (const [line, g] of got) if (g.ok < g.total) await c.query('UPDATE market.sale_line SET dropped_qty = dropped_qty + $2 WHERE line_id = $1', [line, r3(g.total - g.ok)]); // eslint-disable-line no-await-in-loop
  for (const [line, extra, sent, tol] of more) await loads().over(c, s, d, line, extra, sent, tol, actor); // eslint-disable-line no-await-in-loop
  if (!back) await tanks().onReceive(c, s, d, got, side === 'buyer' ? b.tanks : null, actor);
  const lost = [...got.values()].some((g) => g.ok < g.total); await bump(c, s); if (!back && queues().isQueue(s)) await queues().landed(c, d.delivery_id); await say(c, s, back ? 'came_back' : lost ? 'received_short' : 'received', actor, { trip: d.trip_no }); await notify(c, s, other(side), back ? 'ส่งไม่ได้ ร้านรับของกลับแล้ว' : lost ? 'ผู้ซื้อรับของไม่ครบ' : side === 'buyer' ? 'ผู้ซื้อรับของครบแล้ว' : 'ร้านปิดการส่งตามจำนวนที่ส่ง', `${s.sale_no} เที่ยวที่ ${d.trip_no}`); await settle(c, s, actor); return d.delivery_id;
}
/** ของที่ผู้ซื้อปฏิเสธ ร้านตรวจแล้วรับกลับเข้าล็อตเดิม */
async function restock(c, s, b, actor) {
  const r = isUuid(b.delivery_id) && isUuid(b.line_id) && isUuid(b.lot_id) ? (await c.query('SELECT x.*, (x.qty_rejected - x.qty_restocked)::float8 AS can FROM market.delivery_line x JOIN market.delivery d USING (delivery_id) WHERE d.sale_id = $1 AND x.delivery_id = $2 AND x.line_id = $3 AND x.lot_id = $4 FOR UPDATE OF x', [s.sale_id, b.delivery_id, b.line_id, b.lot_id])).rows[0] : null; if (!r) fail(404, 'delivery_not_found'); if ((await c.query('SELECT 1 FROM market.sale_line WHERE line_id = $1 AND serials', [r.line_id])).rowCount) fail(409, 'inspect_first');
  const qty = num(b.qty, 'qty', { above: true }); if (!(qty <= r.can)) fail(409, 'more_than_left', { left: r.can || 0 });
  await c.query('UPDATE market.delivery_line SET qty_restocked = qty_restocked + $4 WHERE delivery_id = $1 AND line_id = $2 AND lot_id = $3', [r.delivery_id, r.line_id, r.lot_id, qty]); await M.move(c, r.lot_id, { kind: 'return', hand: qty, reason: 'ผู้ซื้อปฏิเสธ ตรวจแล้วรับกลับ', ref: s.sale_no, actor });
}

// ------------------------------------------------------------------ คำขอเปลี่ยนแปลง
function readQty(all, v, limit) {
  const x = (Array.isArray(v) ? v : []).map((l) => ({ line: all.find((a) => a.line_id === str(l && l.line_id)) || bad('lines'), qty: num(l.qty, 'qty', { above: true }) })); if (!x.length || new Set(x.map((i) => i.line.line_id)).size !== x.length) bad('lines');
  for (const i of x) if (i.qty > limit(i.line)) fail(409, 'more_than_left', { name: i.line.name, left: limit(i.line) }); return x.map((i) => ({ line_id: i.line.line_id, qty: i.qty }));
}
async function change(c, s, side, b, actor) {
  const kind = str(b.kind); const reason = text(b.reason, 'reason', 3, 500); const all = await linesOf(c, s); let lines = [];
  if ((await c.query(`SELECT 1 FROM market.sale_change WHERE sale_id = $1 AND status IN ('open', 'escalated')`, [s.sale_id])).rowCount) fail(409, 'change_open');
  if (kind === 'drop') { needConfirmed(s); lines = readQty(all, b.lines, (l) => l.left); } else if (kind === 'cancel') { needConfirmed(s); if (all.some((l) => l.moving + l.accepted > 0)) fail(409, 'already_sent'); } else if (kind === 'return') {
    if (side !== 'buyer') fail(403, 'buyer_only'); if (!['confirmed', 'completed'].includes(s.status)) fail(409, 'wrong_status', { status: s.status }); lines = await units().forReturn(c, s, readQty(all, b.lines, (l) => r3(l.accepted - l.returned)), b.lines);
    const st = await setting(c); if ((await c.query(`SELECT 1 FROM unnest($2::uuid[]) x(line_id) WHERE NOT EXISTS (SELECT 1 FROM market.delivery d JOIN market.delivery_line l USING (delivery_id) WHERE d.sale_id = $1 AND l.line_id = x.line_id AND d.received_at > now() - make_interval(days => $3) AND l.qty_accepted > 0) AND NOT EXISTS (SELECT 1 FROM market.recall_item i JOIN market.recall k USING (recall_id) WHERE i.line_id = x.line_id AND k.status <> 'closed')`, [s.sale_id, lines.map((l) => l.line_id), st.return_days])).rowCount) fail(409, 'return_too_late', { days: st.return_days });
  } else bad('kind');
  const id = (await c.query('INSERT INTO market.sale_change (sale_id, kind, side, lines, reason, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING change_id', [s.sale_id, kind, side, JSON.stringify(lines), reason, actor])).rows[0].change_id;
  await bump(c, s); await say(c, s, `ask_${kind}`, actor, { reason });
  // เชื้อเพลิง: ผู้ซื้อไม่รับส่วนที่เหลือ หรือราคาหมดอายุก่อนรับของ ปิดได้เลย คิดเงินเฉพาะที่จ่ายจริง
  if (s.fuel && side === 'buyer' && (kind === 'drop' || (kind === 'cancel' && fuels().expired(s)))) { if (s.fuel_ask) await bump(c, s, 'fuel_ask = NULL'); await apply(c, s, id, { decidedBy: 'buyer', answer: null, actor }); await notify(c, s, 'seller', kind === 'drop' ? 'ผู้ซื้อปิดส่วนที่ไม่ได้รับ' : 'ผู้ซื้อยกเลิกเพราะราคาหมดอายุ', s.sale_no); return id; }
  // ร้านแบบจ่ายก่อนส่งยกเลิกได้เลยเมื่อผู้ซื้อไม่จ่ายตามเวลา
  const m = kind === 'cancel' && side === 'seller' && s.pay_by && s.pay_by < new Date() ? await money(c, s) : null; if (m && m.paid <= 0 && !m.pending) { await apply(c, s, id, { decidedBy: 'seller', answer: 'ผู้ซื้อไม่จ่ายภายในเวลา', actor }); return id; }
  await notify(c, s, other(side), { drop: 'ขอไม่ส่งส่วนที่เหลือ', return: 'ผู้ซื้อขอคืนสินค้า', cancel: 'ขอยกเลิกคำสั่งซื้อ' }[kind], `${s.sale_no} — ${reason}`); return id;
}
/** ใช้ผลที่ตกลงกันหรือที่ทีมงานตัดสิน */
async function apply(c, s, id, { decidedBy, answer = null, lines = null, waive = false, back = false, actor }) {
  const ch = (await c.query('SELECT * FROM market.sale_change WHERE change_id = $1 AND sale_id = $2', [id, s.sale_id])).rows[0]; const all = await linesOf(c, s); let agreed = ch.lines;
  if (lines && ch.kind !== 'cancel') { agreed = readQty(all, lines, (l) => { const a = ch.lines.find((x) => x.line_id === l.line_id); return a ? a.qty : 0; }); }
  if (ch.kind === 'return') { const asked = (id) => (ch.lines.find((x) => x.line_id === id) || {}).units; const k = (await c.query('SELECT claim_id FROM market.claim WHERE change_id = $1', [id])).rows[0]; await units().forReturn(c, s, agreed, agreed.map((l) => { const a = asked(l.line_id); const g = (Array.isArray(lines) ? lines : []).find((x) => str(x.line_id) === l.line_id); const pick = g && Array.isArray(g.units) ? g.units.map(str) : a; if (a && pick.some((u) => !a.includes(u))) bad('units'); return { line_id: l.line_id, units: pick }; }), { claimId: k && k.claim_id }); }
  /* eslint-disable no-await-in-loop */
  if (ch.kind === 'cancel') { agreed = all.filter((l) => l.left > 0).map((l) => ({ line_id: l.line_id, qty: l.left })); if (all.some((l) => l.moving + l.accepted > 0)) fail(409, 'already_sent'); await c.query('UPDATE market.sale_charge SET waived = true WHERE sale_id = $1', [s.sale_id]); }
  if (ch.kind !== 'return') {
    const rd = await roundOf(c, s); if (rd && rd.status === 'called') fail(409, 'in_round', { round_no: rd.round_no });
    for (const l of agreed) { const x = all.find((a) => a.line_id === l.line_id); if (l.qty > x.left) fail(409, 'more_than_left', { name: x.name, left: x.left }); await c.query('UPDATE market.sale_line SET dropped_qty = dropped_qty + $2 WHERE line_id = $1', [l.line_id, l.qty]); }
    const now = await linesOf(c, s); await release(c, s, actor, now.map((l) => [l.line_id, l.left])); if (rd && now.every((l) => l.left <= 0)) await c.query('DELETE FROM market.ship_sale WHERE sale_id = $1 AND active', [s.sale_id]);
  } else {
    for (const l of agreed) {
      const x = all.find((a) => a.line_id === l.line_id); if (l.qty > r3(x.accepted - x.returned)) fail(409, 'more_than_left', { name: x.name, left: r3(x.accepted - x.returned) }); await c.query('UPDATE market.sale_line SET returned_qty = returned_qty + $2 WHERE line_id = $1', [l.line_id, l.qty]);
      if (l.units) await units().returned(c, s, l, back);
      if (back && !l.units) { let left = l.qty; for (const r of (await c.query('SELECT x.delivery_id, x.lot_id, (x.qty_accepted - x.qty_back)::float8 AS can FROM market.delivery_line x JOIN market.delivery d USING (delivery_id) WHERE d.sale_id = $1 AND x.line_id = $2 AND x.qty_accepted > x.qty_back ORDER BY d.trip_no DESC, x.lot_id FOR UPDATE OF x', [s.sale_id, l.line_id])).rows) { if (left <= 0) break; const k = Math.min(left, r.can); left = r3(left - k); await c.query('UPDATE market.delivery_line SET qty_back = qty_back + $4 WHERE delivery_id = $1 AND line_id = $2 AND lot_id = $3', [r.delivery_id, l.line_id, r.lot_id, k]); await M.move(c, r.lot_id, { kind: 'return', hand: k, reason: 'ผู้ซื้อคืนสินค้า', ref: s.sale_no, actor }); } }
    }
    if (back) await tanks().onGoodsBack(c, s, id, agreed, actor);
    if (waive) await c.query(`UPDATE market.sale_charge SET waived = true WHERE sale_id = $1 AND kind = 'shipping'`, [s.sale_id]);
    await c.query(`UPDATE market.sale_charge SET waived = true WHERE sale_id = $1 AND kind = 'deposit' AND NOT EXISTS (SELECT 1 FROM market.sale_line WHERE sale_id = $1 AND accepted_qty > returned_qty)`, [s.sale_id]);   // คืนของครบ = คืนมัดจำ
  }
  /* eslint-enable no-await-in-loop */
  await c.query(`UPDATE market.sale_change SET status = 'accepted', agreed = $2, waive_shipping = $3, answer = $4, decided_by = $5, decided_at = now() WHERE change_id = $1`, [id, JSON.stringify(agreed), waive, answer, decidedBy]); await bump(c, s); await say(c, s, `ok_${ch.kind}`, actor); if (ch.kind !== 'return') await scale().changed(c, s, actor); await settle(c, s, actor);
}
const openChange = async (c, s, id) => (isUuid(id) ? (await c.query('SELECT * FROM market.sale_change WHERE change_id = $1 AND sale_id = $2 FOR UPDATE', [id, s.sale_id])).rows[0] : null) || fail(404, 'change_not_found');
async function answer(c, s, side, id, act, b, actor) {
  const ch = await openChange(c, s, id);
  if (act === 'escalate') {
    if (ch.status === 'declined' ? ch.side !== side : ch.status !== 'open') fail(409, 'change_closed', { status: ch.status }); const st = await setting(c); if (ch.status === 'open' && Date.now() - ch.created_at < st.answer_days * 864e5) fail(409, 'too_early', { days: st.answer_days });
    if (ch.status === 'declined' && (await c.query(`SELECT 1 FROM market.sale_change WHERE sale_id = $1 AND status IN ('open', 'escalated')`, [s.sale_id])).rowCount) fail(409, 'change_open');
    await c.query(`UPDATE market.sale_change SET status = 'escalated', escalated_at = now(), decided_at = NULL, decided_by = NULL WHERE change_id = $1`, [id]); await bump(c, s); await say(c, s, 'escalated', actor); await notify(c, s, other(side), 'ส่งเรื่องให้ทีมงาน AgroLink พิจารณา', s.sale_no); return;
  }
  if (ch.status !== 'open') fail(409, 'change_closed', { status: ch.status });
  if (act === 'withdraw') { if (ch.side !== side) fail(403, 'not_your_request'); await c.query(`UPDATE market.sale_change SET status = 'withdrawn', decided_by = $2, decided_at = now() WHERE change_id = $1`, [id, side]); await bump(c, s); await say(c, s, 'withdrawn', actor); await settle(c, s, actor); return; }
  if (ch.side === side) fail(403, 'not_your_request'); const note = text(b.answer, 'answer', act === 'decline' ? 3 : 0, 500);
  if (act === 'accept') { await apply(c, s, id, { decidedBy: side, answer: note, lines: Array.isArray(b.lines) ? b.lines : null, waive: side === 'seller' && b.waive_shipping === true, back: side === 'seller' && b.restock === true, actor }); await notify(c, s, ch.side, 'อีกฝ่ายตกลงตามคำขอแล้ว', s.sale_no); return; }
  await c.query(`UPDATE market.sale_change SET status = 'declined', answer = $2, decided_by = $3, decided_at = now() WHERE change_id = $1`, [id, note, side]); await bump(c, s); await say(c, s, 'declined', actor, { reason: note }); await notify(c, s, ch.side, 'อีกฝ่ายไม่ตกลงตามคำขอ', `${s.sale_no} — ${note}`);
}
/** ทีมงานชี้ขาดเรื่องที่ส่งมา */
async function decide(c, s, id, b, actor) {
  const ch = await openChange(c, s, id); if (ch.status !== 'escalated') fail(409, 'change_closed', { status: ch.status }); const note = text(b.answer, 'answer', 3, 500);
  if (b.approve === true) await apply(c, s, id, { decidedBy: actor, answer: note, lines: Array.isArray(b.lines) ? b.lines : null, waive: b.waive_shipping === true, actor });
  else { await c.query(`UPDATE market.sale_change SET status = 'declined', answer = $2, decided_by = $3, decided_at = now() WHERE change_id = $1`, [id, note, actor]); await bump(c, s); await say(c, s, 'declined', actor, { reason: note }); }
  for (const side of ['buyer', 'seller']) await notify(c, s, side, 'ทีมงาน AgroLink ตัดสินแล้ว', `${s.sale_no} — ${note}`); // eslint-disable-line no-await-in-loop
}

// ------------------------------------------------------------------ เงิน
async function pay(c, s, side, b, actor, { via = null } = {}) {
  const kind = str(b.kind) || 'pay'; if (!['pay', 'refund'].includes(kind)) bad('kind'); if (!['confirmed', 'completed', 'cancelled'].includes(s.status) || (s.status === 'cancelled' && kind === 'pay')) fail(409, 'wrong_status', { status: s.status }); if (kind === 'pay' && s.tail_id && !s.count_ok_at) fail(409, 'tail_not_counted', { sale_no: s.sale_no }); if (kind === 'pay') await scale().guard(c, s);
  const method = str(b.method) || 'transfer'; if (!['transfer', 'cash'].includes(method)) bad('method'); const ref = text(b.bank_ref, 'bank_ref', method === 'cash' ? 0 : 3, 80); const amount = num(b.amount, 'amount', { dp: 2, above: true }); const on = str(b.paid_on) || today(); if (!M.isDate(on) || on > today()) bad('paid_on');
  const extra = num(b.tank_amount ?? 0, 'tank_amount', { dp: 2 }); const m = await money(c, s); const wait = Number((await c.query(`SELECT COALESCE(sum(amount), 0) AS n FROM market.payment WHERE sale_id = $1 AND kind = $2 AND status = 'reported'`, [s.sale_id, kind])).rows[0].n); const max = Math.round(((kind === 'pay' ? m.balance : -m.balance) - wait) * 100) / 100;
  if (ref && (await c.query(`SELECT 1 FROM market.payment WHERE sale_id = $1 AND kind = $2 AND bank_ref = $3 AND status <> 'rejected'`, [s.sale_id, kind, ref])).rowCount) fail(409, 'payment_repeated');
  if (amount > max) fail(409, 'more_than_due', { due: Math.max(max, 0) });
  // ผู้รับเงินบันทึกเอง = ได้รับแล้ว · ผู้จ่ายแจ้ง = รอผู้รับยืนยัน
  const got = (kind === 'pay') === (side === 'seller'); const all = Math.round((amount + extra) * 100) / 100; if (got && kind === 'pay') await cash().guard(c, s, { ref, method, amount: all, via }); // เงินรายการเดียวใช้ซ้ำไม่ได้ (lib/storeMoney.js)
  const id = (await c.query(`INSERT INTO market.payment (sale_id, kind, amount, method, paid_on, bank_ref, status, created_by, decided_by, decided_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $7 = 'confirmed' THEN now() END) RETURNING payment_id`, [s.sale_id, kind, amount, method, on, ref, got ? 'confirmed' : 'reported', actor, got ? actor : null])).rows[0].payment_id;
  if (got && kind === 'pay' && !via) await cash().took(c, s, id, { ref, method, amount: all, actor }); if (extra > 0) { if (kind !== 'pay') bad('tank_amount'); await tanks().pay(c, await tanks().accountsOf(c, s), side, { kind, amount: extra, method, bank_ref: ref, paid_on: on }, actor, { saleId: s.sale_id, paymentId: id }); }
  await bump(c, s); await say(c, s, got ? 'money_in' : `${kind}_reported`, actor, { amount }); if (!got) await notify(c, s, other(side), kind === 'pay' ? 'ผู้ซื้อแจ้งโอนเงิน' : 'ร้านแจ้งคืนเงิน', `${s.sale_no} ${amount.toLocaleString('th-TH')} บาท — ตรวจบัญชีแล้วยืนยัน`); else await settle(c, s, actor); return id;
}
async function decidePay(c, s, side, id, ok, b, actor, { via = null } = {}) {
  const p = isUuid(id) ? (await c.query('SELECT * FROM market.payment WHERE payment_id = $1 AND sale_id = $2 FOR UPDATE', [id, s.sale_id])).rows[0] : null; if (!p) fail(404, 'payment_not_found'); if ((p.kind === 'pay') !== (side === 'seller')) fail(403, 'receiver_only');
  if (p.status !== 'reported') { if (ok && p.status === 'confirmed') return; fail(409, 'payment_decided', { status: p.status }); }
  if (ok && p.kind === 'pay') { const all = Number(p.amount) + Number((await c.query('SELECT COALESCE(sum(amount), 0) AS n FROM market.tank_pay WHERE payment_id = $1', [id])).rows[0].n); await cash().guard(c, s, { ref: p.bank_ref, method: p.method, amount: all, via }); if (!via) await cash().took(c, s, id, { ref: p.bank_ref, method: p.method, amount: all, actor }); }
  const reason = ok ? null : text(b.reason, 'reason', 3, 300); await c.query('UPDATE market.payment SET status = $2, reason = $3, decided_by = $4, decided_at = now() WHERE payment_id = $1', [id, ok ? 'confirmed' : 'rejected', reason, actor]); await tanks().follow(c, id, ok, reason, actor);
  await bump(c, s); await say(c, s, ok ? 'money_in' : 'money_not_found', actor, { amount: Number(p.amount), reason }); await notify(c, s, other(side), ok ? 'ผู้รับยืนยันว่าได้รับเงินแล้ว' : 'ผู้รับไม่พบยอดโอน', `${s.sale_no} ${Number(p.amount).toLocaleString('th-TH')} บาท${reason ? ` — ${reason}` : ''}`); if (ok) await settle(c, s, actor);
}

// ------------------------------------------------------------------ ปิดคำสั่งซื้อและค่าธรรมเนียม
async function settle(c, s, actor) {
  await jobs().fit(c, s);
  const now = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1', [s.sale_id])).rows[0];
  if (now.status === 'confirmed') {
    const t = (await c.query(`SELECT bool_and(moving_qty = 0 AND accepted_qty + dropped_qty = qty) AS done, sum(accepted_qty)::float8 AS got FROM market.sale_line WHERE sale_id = $1`, [s.sale_id])).rows[0]; const open = (await c.query(`SELECT 1 FROM market.sale_change WHERE sale_id = $1 AND status IN ('open', 'escalated') UNION ALL SELECT 1 FROM market.sale_extra WHERE sale_id = $1 AND status = 'open'`, [s.sale_id])).rowCount; const m = await money(c, s);
    if (t.done && !t.got) { await c.query(`UPDATE market.sale_charge SET waived = true WHERE sale_id = $1`, [s.sale_id]); await c.query(`UPDATE market.sale SET status = 'cancelled', closed_reason = 'ตกลงยกเลิก ไม่มีการส่งของ', updated_at = now() WHERE sale_id = $1`, [s.sale_id]); await say(c, s, 'cancelled', actor); await bundles().lost(c, s); } else if (t.done && !open && !await jobs().openJobs(c, s) && !m.pending && Math.abs(m.balance) < 0.005) { await c.query(`UPDATE market.sale SET status = 'completed', completed_at = now(), updated_at = now() WHERE sale_id = $1`, [s.sale_id]); await say(c, s, 'completed', 'system'); }
  }
  await feeSync(c, s); await units().startLeft(c, s); await units().onSettle(c, s, await money(c, s)); if (rides().isTrip(s)) await rides().join(c, s);
}
/** ค่าธรรมเนียม = ผลรวมรายบรรทัดของ (รับจริง − คืน) × ราคา หลังหักคูปองของร้าน × อัตราตอนเสนอราคา · เรียกกี่ครั้งก็ได้ผลเดิม */
async function feeSync(c, s) {
  const now = (await c.query('SELECT status FROM market.sale WHERE sale_id = $1', [s.sale_id])).rows[0].status; if (now !== 'completed') return;
  const f = (await c.query(`SELECT COALESCE(sum(net) FILTER (WHERE fee_percent > 0), 0)::float8 AS base, COALESCE(sum(round(net * fee_percent / 100, 2)), 0)::float8 AS fee FROM (SELECT round((accepted_qty - returned_qty) * unit_price * $2::numeric, 2) AS net, fee_percent FROM market.sale_line WHERE sale_id = $1) x`, [s.sale_id, await promo().netRate(c, s)])).rows[0];
  const x = (await c.query(`SELECT *, fee_amount::float8 AS fee FROM market.fee_charge WHERE sale_id = $1 AND status <> 'reversed' FOR UPDATE`, [s.sale_id])).rows[0]; if (x && x.fee === f.fee) return;
  const add = (status) => c.query(`INSERT INTO market.fee_charge (sale_id, seller_org_id, base_amount, fee_amount, status, due_date, decided_at, decided_by, decision_note) SELECT $1, $2, $3, $4, $5, (now() AT TIME ZONE 'Asia/Bangkok')::date + fee_due_days, CASE WHEN $5 = 'paid' THEN now() END, CASE WHEN $5 = 'paid' THEN 'system' END, CASE WHEN $5 = 'paid' THEN 'แทนใบเดิมหลังคืนสินค้า' END FROM market.setting WHERE id = 1`, [s.sale_id, s.seller_org_id, f.base, f.fee, status]);
  if (!x) { if (f.fee > 0) await add('due'); return; }
  const less = Math.round((x.fee - f.fee) * 100) / 100;
  // เก็บเงินไปแล้ว: กลับใบเดิมทั้งใบ บันทึกส่วนที่ต้องคืนร้าน แล้วออกใบใหม่เฉพาะส่วนที่เหลือ (ส่วนแบ่งพันธมิตรกลับรายการตามใบเดิม)
  if (x.status === 'paid') { await c.query(`UPDATE market.fee_charge SET status = 'reversed', credit_amount = $2, decision_note = 'กลับรายการเพราะคืนสินค้า' WHERE charge_id = $1`, [x.charge_id, less]); if (f.fee > 0) await add('paid'); return; }
  const told = x.status === 'reported';
  if (f.fee > 0) await c.query(`UPDATE market.fee_charge SET base_amount = $2, fee_amount = $3, decision_note = COALESCE($4, decision_note) WHERE charge_id = $1`, [x.charge_id, f.base, f.fee, told ? `ยอดลดจาก ${x.fee} บาทหลังร้านแจ้งโอน ตรวจยอดโอนจริง` : null]);
  else await c.query(`UPDATE market.fee_charge SET status = 'reversed', credit_amount = $2, decision_note = $3 WHERE charge_id = $1`, [x.charge_id, told ? x.fee : null, told ? 'คืนสินค้าหลังร้านแจ้งโอน ตรวจว่าได้รับเงินจริงก่อนคืน' : 'กลับรายการเพราะคืนสินค้า']);
}

// ------------------------------------------------------------------ แนบไฟล์
/** ผูกไฟล์ที่ผู้เรียกอัปโหลดเอง (/storage/upload) กับคำสั่งซื้อ */
async function attach(c, s, purpose, refId, ids, owners) {
  const list = Array.isArray(ids) ? [...new Set(ids.map(str))].filter(Boolean) : []; if (!list.length) return; if (list.length > 5 || list.some((i) => !isUuid(i))) bad('file_ids');
  const ok = (await c.query('SELECT file_id FROM storage.file_object WHERE file_id = ANY($1::uuid[]) AND (owner_subject_type, owner_subject_id) IN (SELECT * FROM unnest($2::text[], $3::uuid[]))', [list, owners.map((o) => o.type), owners.map((o) => o.id)])).rows; if (ok.length !== list.length) bad('file_ids');
  for (const i of list) await c.query('INSERT INTO market.sale_file (sale_id, file_id, purpose, ref_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [s.sale_id, i, purpose, refId]); // eslint-disable-line no-await-in-loop
}

// ------------------------------------------------------------------ มุมมอง
const LIST_COLS = `s.ship_quote->>'name' AS queue_name, s.fuel_until, s.sale_id, s.sale_no, s.status, s.mode, s.pay_when, to_jsonb(s)->>'weigh_state' AS weigh_state, s.buyer_name, s.buyer_type, s.branch_id, COALESCE((SELECT z.place->>'name' FROM market.tail z WHERE z.tail_id = s.tail_id), b.name) AS branch_name, s.ask, CASE WHEN s.tail_id IS NOT NULL THEN json_build_object('waiting_count', s.count_ok_at IS NULL) END AS tail, to_char(s.deliver_date, 'YYYY-MM-DD') AS deliver_date, s.slot_from, s.slot_to, b.province_code, o.org_name AS seller_name, s.hold_until, s.created_at, m.total::float8 AS total, m.paid::float8 AS paid, m.balance::float8 AS balance, m.pending::int AS pending,
  (SELECT string_agg(l.name || ' × ' || trim_scale(l.qty) || ' ' || l.unit, ', ' ORDER BY l.name) FROM market.sale_line l WHERE l.sale_id = s.sale_id) AS items, (SELECT bool_and(l.accepted_qty + l.dropped_qty = l.qty) FROM market.sale_line l WHERE l.sale_id = s.sale_id) AS goods_done, (SELECT count(*)::int FROM market.delivery d WHERE d.sale_id = s.sale_id AND d.status <> 'received') AS trips_open, (SELECT count(*)::int FROM market.job j WHERE j.sale_id = s.sale_id AND j.status NOT IN ('accepted', 'cancelled')) AS jobs_open,
  (SELECT json_build_object('kind', h.kind, 'side', h.side, 'status', h.status) FROM market.sale_change h WHERE h.sale_id = s.sale_id AND h.status IN ('open', 'escalated')) AS change`;
const LIST_FROM = 'market.sale s JOIN market.branch b USING (branch_id) JOIN identity.organization o ON o.org_id = s.seller_org_id JOIN market.v_sale_money m ON m.sale_id = s.sale_id';
/** รอฝ่ายนี้ทำอะไรอยู่หรือไม่ (ใช้เรียงและนับตัวเลขบนเมนู) */
const TODO = { seller: `(s.status = 'placed' OR EXISTS (SELECT 1 FROM market.claim k WHERE k.sale_id = s.sale_id AND (k.status IN ('open', 'review') OR (k.status = 'approved' AND k.remedy IN ('shop', 'replace')))) OR EXISTS (SELECT 1 FROM market.job j WHERE j.sale_id = s.sale_id AND j.status = 'hold' AND j.hold_why <> 'extra') OR EXISTS (SELECT 1 FROM market.delivery d WHERE d.sale_id = s.sale_id AND d.came_back AND d.status <> 'received') OR (s.status = 'confirmed' AND (s.slot_from IS NULL OR s.slot_from < now() + interval '12 hours') AND (EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.moving_qty + l.accepted_qty + l.dropped_qty < l.qty) AND ((COALESCE(to_jsonb(s)->>'weigh_state', 'done') = 'done' AND (s.pay_when = 'after' OR m.balance <= 0)) OR to_jsonb(s)->>'weigh_state' = 'waiting') AND NOT EXISTS (SELECT 1 FROM market.ship_sale g WHERE g.sale_id = s.sale_id AND g.active))) OR EXISTS (SELECT 1 FROM market.payment y WHERE y.sale_id = s.sale_id AND y.kind = 'pay' AND y.status = 'reported') OR EXISTS (SELECT 1 FROM market.sale_change h WHERE h.sale_id = s.sale_id AND h.status = 'open' AND h.side = 'buyer') OR (s.status IN ('completed', 'cancelled') AND m.balance < 0 AND m.pending = 0))`,
  buyer: `(s.status = 'priced' OR (s.status = 'confirmed' AND to_jsonb(s)->>'weigh_state' = 'review') OR (s.fuel_ask IS NOT NULL AND s.status = 'confirmed') OR (s.status IN ('confirmed', 'completed') AND EXISTS (SELECT 1 FROM market.sale_extra x WHERE x.sale_id = s.sale_id AND x.status = 'open')) OR EXISTS (SELECT 1 FROM market.job j WHERE j.sale_id = s.sale_id AND j.status IN ('waiting', 'rework', 'review')) OR EXISTS (SELECT 1 FROM market.claim k WHERE k.sale_id = s.sale_id AND k.status = 'fixed') OR (s.ask IS NOT NULL AND s.status IN ('placed', 'priced', 'confirmed')) OR EXISTS (SELECT 1 FROM market.recall_item i JOIN market.recall k USING (recall_id) WHERE i.sale_id = s.sale_id AND k.status <> 'closed' AND i.ack_at IS NULL) OR EXISTS (SELECT 1 FROM market.delivery d WHERE d.sale_id = s.sale_id AND d.status <> 'received') OR (s.status = 'confirmed' AND m.balance > 0 AND m.pending = 0 AND COALESCE(to_jsonb(s)->>'weigh_state', 'done') = 'done' AND ((s.pay_when = 'before' AND (s.tail_id IS NULL OR s.count_ok_at IS NOT NULL)) OR EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.accepted_qty > 0))) OR EXISTS (SELECT 1 FROM market.payment y WHERE y.sale_id = s.sale_id AND y.kind = 'refund' AND y.status = 'reported') OR EXISTS (SELECT 1 FROM market.sale_change h WHERE h.sale_id = s.sale_id AND h.status = 'open' AND h.side = 'seller'))` };
const clock = (d) => new Date(+new Date(d) + 7 * 3600e3).toISOString().slice(11, 16);
async function view(c, s0, side) {
  const s = (await c.query(`SELECT s.*, b.name AS branch_name, b.address AS branch_address, b.province_code AS branch_province, b.lat::float8 AS branch_lat, b.lng::float8 AS branch_lng, b.contact_name AS branch_contact, b.contact_phone AS branch_phone, o.org_name AS seller_name FROM market.sale s JOIN market.branch b USING (branch_id) JOIN identity.organization o ON o.org_id = s.seller_org_id WHERE s.sale_id = $1`, [s0.sale_id])).rows[0];
  const t = s.tail_id ? (await c.query('SELECT tail_id, tail_no, title, container_no, status, eta, deadline_at, paused_at, paused_reason, place, seal_ok, opened_at FROM market.tail WHERE tail_id = $1', [s.tail_id])).rows[0] : null;
  if (t) Object.assign(s, { branch_name: t.place.name || s.branch_name, branch_address: t.place.address, branch_province: t.place.province_code, branch_lat: t.place.lat, branch_lng: t.place.lng, branch_contact: t.place.contact_name, branch_phone: t.place.contact_phone });
  const st = await setting(c); const m = await money(c, s); const live = ['confirmed', 'completed'].includes(s.status);
  const lines = (await c.query(`SELECT line_id, product_id, sku, name, unit, fuel_type, net_kg::float8 AS net_kg, spec, serials, brand, model, service, warranty, weight_kg::float8 AS weight_kg, volume_m3::float8 AS volume_m3, length_m::float8 AS length_m, weigh_basis, weigh_tol::float8 AS weigh_tol, category_code, qty::float8 AS qty, unit_price::float8 AS unit_price, moving_qty::float8 AS moving, accepted_qty::float8 AS accepted, dropped_qty::float8 AS dropped, returned_qty::float8 AS returned, (qty - moving_qty - accepted_qty - dropped_qty)::float8 AS "left", round((qty - dropped_qty - returned_qty) * unit_price, 2)::float8 AS amount, fee_percent::float8 AS fee_percent FROM market.sale_line WHERE sale_id = $1 ORDER BY name`, [s.sale_id])).rows;
  const files = (await c.query('SELECT x.file_id, x.purpose, x.ref_id, o.original_filename AS name, o.content_type FROM market.sale_file x JOIN storage.file_object o USING (file_id) WHERE x.sale_id = $1 ORDER BY x.created_at', [s.sale_id])).rows; const of = (id) => files.filter((f) => f.ref_id === id);
  const trips = (await c.query(`SELECT d.delivery_id, d.trip_no, d.status, d.vehicle, d.driver, d.driver_phone, d.note, d.receiver_name, d.sent_at, d.arrived_at, d.received_at, d.received_by, d.load_id, d.track_token, d.driver_count, d.came_back, d.tank_back, d.proof_ref, (SELECT json_agg(json_build_object('line_id', x.line_id, 'lot_id', x.lot_id, 'lot_no', t.lot_no, 'name', l.name, 'unit', l.unit, 'sent', x.qty_sent, 'accepted', x.qty_accepted, 'rejected', x.qty_rejected, 'missing', x.qty_missing, 'restocked', x.qty_restocked, 'reason', x.reason) ORDER BY l.name, t.lot_no)
     FROM market.delivery_line x JOIN market.sale_line l USING (line_id) JOIN market.lot t ON t.lot_id = x.lot_id WHERE x.delivery_id = d.delivery_id) AS lines FROM market.delivery d WHERE d.sale_id = $1 ORDER BY d.trip_no`, [s.sale_id])).rows;
  const changes = (await c.query('SELECT change_id, kind, side, lines, agreed, waive_shipping, reason, status, answer, decided_by, created_at, escalated_at, decided_at FROM market.sale_change WHERE sale_id = $1 ORDER BY created_at DESC', [s.sale_id])).rows; const open = changes.find((h) => ['open', 'escalated'].includes(h.status));
  const pays = (await c.query(`SELECT p.payment_id, p.kind, p.amount::float8 AS amount, p.method, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on, p.bank_ref, p.status, p.created_at, p.decided_at, p.reason, (SELECT COALESCE(sum(y.amount), 0)::float8 FROM market.tank_pay y WHERE y.payment_id = p.payment_id) AS tank_amount, p.bank_ref IS NOT NULL AND EXISTS (SELECT 1 FROM market.payment z JOIN market.sale q USING (sale_id) WHERE z.bank_ref = p.bank_ref AND z.sale_id <> p.sale_id AND z.status <> 'rejected' AND q.seller_org_id = $2) AS ref_used_elsewhere FROM market.payment p WHERE p.sale_id = $1 ORDER BY p.created_at DESC`, [s.sale_id, s.seller_org_id])).rows;
  const trucks = (await c.query(`SELECT COALESCE(m.job_id, t.job_id) AS job_id, COALESCE(m.job_no, t.job_no) AS job_no, COALESCE(m.status, t.status) AS status, COALESCE(m.track_token, t.track_token) AS track_token, split_part(t.source_ref, ':', 2) AS ref, co.org_name AS carrier FROM procurement.transport_job t LEFT JOIN procurement.transport_job m ON m.job_id = t.merged_into LEFT JOIN identity.organization co ON co.org_id = COALESCE(m.carrier_org_id, t.carrier_org_id) WHERE t.source_type = 'market' AND t.source_ref LIKE $1 || ':%' ORDER BY t.created_at DESC`, [s.sale_id])).rows;
  const charges = (await c.query('SELECT kind, label, amount::float8 AS amount, waived FROM market.sale_charge WHERE sale_id = $1 ORDER BY created_at', [s.sale_id])).rows;
  const log = (await c.query(`SELECT l.action, l.detail, l.created_at, l.actor LIKE 'buyer:%' AS b, l.actor LIKE 'team:%' AS t, l.actor LIKE 'tech:%' AS h, l.actor = 'system' AS y, l.actor LIKE 'queue:%' AS q, e.full_name FROM market.log l LEFT JOIN identity.organization_member e ON l.actor = 'staff:' || e.member_id::text WHERE l.subject = 'sale' AND l.subject_id = $1 ORDER BY l.log_id`, [s.sale_id])).rows.map((l) => ({ action: l.action, amount: l.detail.amount, trip: l.detail.trip, reason: l.detail.reason, at: l.created_at, by: l.b ? 'ผู้ซื้อ' : l.t ? 'ทีมงาน AgroLink' : l.h ? 'ช่าง' : l.q ? 'คิวรถ' : l.y ? 'ระบบ' : side === 'buyer' || !l.full_name ? 'ร้าน' : l.full_name }));
  const tank = await tanks().ofSale(c, s); const owe = Math.round((Math.max(m.balance - pays.reduce((n, p) => n + (p.kind === 'pay' && p.status === 'reported' ? p.amount : 0), 0), 0) + (tank ? tank.due : 0)) * 100) / 100; let account = null;
  if (side === 'buyer' && live && owe > 0 && !['waiting', 'review'].includes(s.weigh_state)) { const a = (await c.query('SELECT promptpay_id, bank_name, account_no, account_name FROM market.seller_account WHERE org_id = $1', [s.seller_org_id])).rows[0]; if (a) account = { ...a, promptpay_id: a.promptpay_id && PP.mask(a.promptpay_id), qr: a.promptpay_id ? PP.svg(PP.payload(a.promptpay_id, owe)) : null, qr_amount: owe }; }
  const fee = side === 'buyer' ? null : (await c.query(`SELECT charge_no, base_amount::float8 AS base_amount, fee_amount::float8 AS fee_amount, status FROM market.fee_charge WHERE sale_id = $1 ORDER BY created_at DESC LIMIT 1`, [s.sale_id])).rows[0] || null;
  const returnable = new Set(['confirmed', 'completed'].includes(s.status) ? (await c.query(`SELECT DISTINCT x.line_id::text AS id FROM market.delivery d JOIN market.delivery_line x USING (delivery_id) WHERE d.sale_id = $1 AND x.qty_accepted > 0 AND (d.received_at > now() - make_interval(days => $2) OR EXISTS (SELECT 1 FROM market.recall_item i JOIN market.recall k USING (recall_id) WHERE i.line_id = x.line_id AND k.status <> 'closed'))`, [s.sale_id, st.return_days])).rows.map((r) => r.id) : []);
  const hs = changes.map((h, i) => ({ ...h, decided_by: String(h.decided_by || '').startsWith('team:') ? 'team' : h.decided_by, files: of(h.change_id), can_escalate: h.status === 'declined' ? i === 0 && h.side === side && !String(h.decided_by).startsWith('team:') : h.status === 'open' && side !== 'team' && Date.now() - h.created_at >= st.answer_days * 864e5 }));
  const wait = (k) => pays.filter((p) => p.status === 'reported' && p.kind === k).reduce((n, p) => n + p.amount, 0); const conf = s.status === 'confirmed'; const some = lines.some((l) => l.left > 0); const none = lines.every((l) => l.moving + l.accepted === 0);
  const due = r3(m.balance - wait('pay')); const back = r3(-m.balance - wait('refund')); const truck = conf && some && !trucks.some((j) => !['delivered', 'completed', 'cancelled'].includes(j.status));
  const can = side === 'team' ? {} : { cancel: conf && none && some && !open, drop: conf && !none && some && !open, ...(side === 'buyer' ? { accept: s.status === 'priced', withdraw_order: ['placed', 'priced'].includes(s.status), pay: ['confirmed', 'completed'].includes(s.status) && due > 0 ? due : 0, return: !open && lines.some((l) => returnable.has(l.line_id) && l.accepted > l.returned), truck: truck && s.mode === 'buyer_arranges' && !queues().isQueue(s) }
    : { confirm: s.status === 'placed', reject: ['placed', 'priced'].includes(s.status), send: conf && some && !open && (s.pay_when === 'after' || m.balance <= 0), got_money: ['confirmed', 'completed'].includes(s.status) && due > 0 ? due : 0, refund: back > 0 && ['confirmed', 'completed', 'cancelled'].includes(s.status) ? back : 0, truck: truck && s.mode === 'seller_delivers' && !queues().isQueue(s) }) };
  const fuel = await fuels().ofSale(c, s, lines); if (fuel && conf && fuel.expired && some) Object.assign(can, side === 'seller' ? { send: false, fuel_price: none && !open && fuel.permitted } : side === 'buyer' ? { pay: none ? 0 : can.pay } : {}); if (fuel && conf && fuel.ask && side === 'buyer') can.fuel_answer = !fuel.ask.passed; if (fuel && !fuel.permitted && side === 'seller') can.send = false;
  const slot = s.slot_id ? { date: new Date(+s.slot_from + 7 * 3600e3).toISOString().slice(0, 10), from: s.slot_from, to: s.slot_to, label: `วัน${plans().thDay(new Date(+s.slot_from + 7 * 3600e3).toISOString().slice(0, 10))} ${clock(s.slot_from)}–${clock(s.slot_to)} น.`, passed: conf && some && s.slot_to < new Date(), ask: s.ask === 'slot' ? { ...s.ask_slot, label: `วัน${plans().thDay(s.ask_slot.date)} ${clock(s.ask_slot.from)}–${clock(s.ask_slot.to)} น.` } : null } : s.ask === 'slot' ? { ask: { ...s.ask_slot, label: `วัน${plans().thDay(s.ask_slot.date)} ${clock(s.ask_slot.from)}–${clock(s.ask_slot.to)} น.` } } : null;
  if (side === 'buyer' && s.ask === 'slot') can.answer = 'slot'; if (side === 'seller') can.reslot = conf && some && !s.ask && !t && !open && (Boolean(s.slot_id) || (await c.query('SELECT 1 FROM market.slot WHERE branch_id = $1 AND active', [s.branch_id])).rowCount > 0);
  if (t && !(side === 'team')) { const wait = !s.count_ok_at || Boolean(s.ask); Object.assign(can, { answer: side === 'buyer' && s.ask && ['placed', 'priced', 'confirmed'].includes(s.status) ? s.ask : null }); if (wait) Object.assign(can, side === 'buyer' ? { pay: 0, truck: false, cancel: can.cancel && !s.ask } : { got_money: 0, send: false, truck: false }); if (t.paused_at) Object.assign(can, { send: false }); }
  const stall = await scale().ofSale(c, s, side, { can, m, files: of, open, some });
  if (tank && tank.due > 0 && ['confirmed', 'completed'].includes(s.status)) can[side === 'buyer' ? 'tank_pay' : side === 'seller' ? 'tank_got' : 'tank'] = tank.due;
  const rd = await roundOf(c, s); if (rd) Object.assign(can, { send: false, truck: false, add_round: false }); else if (side === 'seller') can.add_round = conf && some && !open && s.mode === 'seller_delivers' && !(t && (!s.count_ok_at || s.ask));
  const recalls = (await c.query('SELECT k.recall_id, k.recall_no, k.status, k.reason, k.advice, k.opened_at, i.line_id, i.qty::float8 AS qty, i.ack_at, i.left_qty::float8 AS left_qty, i.ack_note, l.name, l.unit FROM market.recall_item i JOIN market.recall k USING (recall_id) JOIN market.sale_line l ON l.line_id = i.line_id WHERE i.sale_id = $1 ORDER BY k.opened_at DESC', [s.sale_id])).rows;
  const appliance = await units().ofSale(c, s, side, st); const work = await jobs().ofSale(c, s, side, st);
  const load = await loads().ofSale(c, s, side, lines, trucks); if (rd) load.can.plan = false; const rfq = s.rfq_id ? (await c.query('SELECT rfq_id, rfq_no FROM market.rfq WHERE rfq_id = $1', [s.rfq_id])).rows[0] : null;
  const { quote_id: _q, buyer_id: _i, bid_id: _b, site_id: _s, ...pub } = s;
  const plan = s.plan_id ? (await c.query('SELECT plan_id, plan_no FROM market.plan WHERE plan_id = $1', [s.plan_id])).rows[0] : null; const hours = (await c.query('SELECT min(k.max_hours) AS h FROM market.sale_line l JOIN market.category k USING (category_code) WHERE l.sale_id = $1', [s.sale_id])).rows[0].h;
  const offer = side === 'team' ? null : await require('./ceoDispatch').forSale(c, s, side); // eslint-disable-line global-require
  const recipient = s.recipient_id && side === 'buyer' ? await family().recipientName(c, s.recipient_id) : null;
  const bundle = await bundles().ofSale(c, s, side, can); if (bundle && bundle.active) load.can.plan = false; const pick = side === 'seller' ? await picks().ofSale(c, s) : null; const trip = await rides().ofSale(c, s, side); const late = side === 'buyer' ? await cash().claimOf(c, s) : null; return { ...(bundle ? { bundle } : {}), ...(pick ? { pick } : {}), ...(trip ? { trip } : {}), ...(late ? { late } : {}), ...pub, recipient: recipient && recipient.name, truck_offer: offer, flash: await flash().usedIn(c, s.sale_id), queue_ship: await queues().ofSale(c, s, side, lines), gather: side === 'team' ? null : await gather().ofSale(c, s, side, lines), stall, self_drop_at: undefined, ask_slot: undefined, fuel_ask: undefined, fuel, slot, plan, rfq, load, appliance, work, max_hours: hours, tank, tail: t && { ...t, place: undefined, place_name: t.place.name, waiting_count: !s.count_ok_at }, side, can, recalls, round: side === 'buyer' ? (rd && { window_from: rd.window_from, status: rd.status }) : rd, branch_province: TH_PROVINCE_NAME[s.branch_province], money: m, charges, promos: await promo().ofSale(c, s), lines: lines.map(({ fee_percent: f, ...l }) => ({ ...l, can_return: returnable.has(l.line_id) ? r3(l.accepted - l.returned) : 0, ...(side === 'buyer' ? {} : { fee_percent: f }) })), changes: hs, open_change: open ? open.change_id : null,
    trips: trips.map((d) => ({ ...d, late: hours !== null && (d.arrived_at || d.received_at || new Date()) - d.sent_at > hours * 3600e3, files: of(d.delivery_id), can_close: side === 'seller' && d.status === 'arrived' && Date.now() - d.arrived_at >= st.accept_days * 864e5 })), payments: pays.map((p) => ({ ...p, files: of(p.payment_id), ref_used_elsewhere: side === 'buyer' ? undefined : p.ref_used_elsewhere })),
    jobs: trucks, account, fee, log, return_days: st.return_days, accept_days: st.accept_days, answer_days: st.answer_days };
}

/** เรียกรถจาก AgroLink สำหรับเที่ยวถัดไป: ร้านเรียกเมื่อร้านจัดส่ง · ผู้ซื้อเรียกเมื่อหารถเอง · me = ผู้เรียกรถ (transportJobs.requesterOf) */
async function truck(c, s, side, me, b, { trip: planned = null, agreed = null } = {}) {
  const TJ = require('../routes/transportJobs'); // eslint-disable-line global-require
  needConfirmed(s); queues().notQueue(s); await bundles().free(c, s); if (s.mode !== (side === 'seller' ? 'seller_delivers' : 'buyer_arranges')) fail(409, 'wrong_mode', { mode: s.mode }); const rd = await roundOf(c, s); if (rd) fail(409, 'in_round', { round_no: rd.round_no });
  const lines = (await c.query(`SELECT l.line_id, l.name, l.unit, (l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty)::float8 AS "left", l.weight_kg::float8 AS kg, l.volume_m3::float8 AS m3, k.cargo_type, l.category_code, (SELECT p.temp_min_c::float8 FROM market.product p WHERE p.product_id = l.product_id) AS lo, (SELECT p.temp_max_c::float8 FROM market.product p WHERE p.product_id = l.product_id) AS hi FROM market.sale_line l JOIN market.category k USING (category_code) WHERE l.sale_id = $1 AND l.qty > l.moving_qty + l.accepted_qty + l.dropped_qty ORDER BY l.name`, [s.sale_id])).rows.map((l) => ({ ...l, left: planned ? Number((planned.lines.find((x) => x.line_id === l.line_id) || {}).qty || 0) : l.left })).filter((l) => l.left > 0); if (!lines.length) fail(409, 'nothing_left');
  if (s.tail_id) await tails().gate(c, s); const f = s.tail_id ? (await c.query('SELECT place FROM market.tail WHERE tail_id = $1', [s.tail_id])).rows[0].place : (await c.query('SELECT name, address, province_code, lat::float8 AS lat, lng::float8 AS lng, contact_name, contact_phone FROM market.branch WHERE branch_id = $1', [s.branch_id])).rows[0]; const d = s.deliver_to; const kg = lines.every((l) => l.kg) ? lines.reduce((n, l) => n + l.kg * l.left, 0) : null;
  const trip = (await c.query('SELECT count(*)::int + 1 AS n FROM market.delivery WHERE sale_id = $1', [s.sale_id])).rows[0].n;
  const p = TJ.parseJob({ ...b, cargo_type: str(b.cargo_type) || lines[0].cargo_type, cargo_desc: str(b.cargo_desc) || lines.map((l) => `${l.name} ${l.left} ${l.unit}`).join(', ').slice(0, 300), weight_tons: b.weight_tons || (kg ? Math.max(Math.round(kg) / 1000, 0.001) : null), volume_cbm: b.volume_cbm || (lines.every((l) => l.m3 > 0) ? Math.max(Math.round(lines.reduce((n, l) => n + l.m3 * l.left, 0) * 100) / 100, 0.01) : null), quantity: null, payer: 'requester',
    origin: { name: `${f.name}`, address: f.address, province: TH_PROVINCE_NAME[f.province_code], lat: f.lat, lng: f.lng, contact_name: f.contact_name, contact_phone: f.contact_phone }, destination: { name: d.name, address: d.address, province: d.province, lat: d.lat, lng: d.lng, receiver_name: d.contact_name, receiver_phone: d.contact_phone }, requirements: [s.sale_no, str(b.requirements), d.note].filter(Boolean).join(' · ').slice(0, 500) });
  if (!planned && !agreed && !s.tail_id) { const DC = require('./districtCold'); const safe = DC.check(await DC.rule(c, s.branch_id, lines), { ...b, cold: /_reefer$/.test(p.vc) || p.tmin !== null }); p.cold = safe.cold; if (safe.cold && p.tmin === null) { p.tmin = safe.cold.lo; p.tmax = safe.cold.hi; } if (safe.notes.length) p.reqs = [...safe.notes, p.reqs].filter(Boolean).join(' · ').slice(0, 500); } // eslint-disable-line global-require
  if (side === 'buyer') p.gather = gather().agree(await gather().calc(c, lines.map((l) => ({ line_id: l.line_id, qty: l.left }))), b.gather);   // ค่ารวบรวมสินค้า (lib/marketGather.js)
  await c.query('SAVEPOINT job'); try { const j = await TJ.insertJob(c, me, agreed ? { ...p, agreed } : p, { type: 'market', ref: `${s.sale_id}:${planned ? `t${planned.trip_id}` : trip}` }); await say(c, s, 'truck', side === 'seller' ? `org:${s.seller_org_id}` : `buyer:${s.buyer_type}:${s.buyer_id}`, { trip: planned ? planned.seq : trip }); if (!agreed) await require('./ceoDispatch').selfCalled(c, s); return j; } catch (e) { if (e && e.code === '23505') { await c.query('ROLLBACK TO SAVEPOINT job'); fail(409, 'transport_job_exists'); } throw e; }
}
/** ไฟล์แนบของคำสั่งซื้อนี้ (ผู้เรียกตรวจสิทธิ์คำสั่งซื้อแล้ว) */
async function fileOf(c, s, id) {
  return (isUuid(id) ? (await c.query('SELECT o.original_filename, o.content_type, o.storage_path FROM market.sale_file x JOIN storage.file_object o USING (file_id) WHERE x.sale_id = $1 AND x.file_id = $2', [s.sale_id, id])).rows[0] : null) || fail(404, 'file_not_found');
}
const sendFile = (res, f, buf) => { res.setHeader('Content-Type', f.content_type); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(f.original_filename)}"`); return res.send(buf); };
/** สองคนล็อกล็อตสลับลำดับกัน (deadlock) ฐานข้อมูลยกเลิกฝ่ายหนึ่ง — ลองใหม่ได้เพราะยังไม่บันทึกอะไร */
async function again(fn) { for (let i = 0; ; i += 1) { try { return await fn(); } catch (e) { if (i >= 2 || !e || e.code !== '40P01') throw e; } } } // eslint-disable-line no-await-in-loop
let started = false;
function start() {
  if (started || process.env.NODE_ENV === 'test') return; started = true;
  const { withSessionContext } = require('../db/pool'); // eslint-disable-line global-require
  require('./jobs').schedule('market-sale-expiry', 60e3, () => withSessionContext('platform', null, async (c) => { if ((await c.query(`SELECT to_regclass('market.sale') IS NOT NULL AS ok`)).rows[0].ok) { await expireDue(c); let n = 0; while (n < 200 && await txn(c, () => scale().expireOne(c))) n += 1; } }), { firstDelayMs: 35e3 }); // eslint-disable-line global-require
}
module.exports = { apply, tripOf, release, reserve, closeEarly, bump, allocate, ship, gate, roundOf, linesOf, money, notify, needConfirmed, again, start, today, sendFile, ISO, r3, setting, buyerActor, quote, quoteView, place, expireDue, confirm, stop, send, arrive, receive, restock, change, answer, decide, pay, decidePay, settle, attach, view, say, truck, fileOf, LIST_COLS, LIST_FROM, TODO };
