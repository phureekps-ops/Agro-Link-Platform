const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const objectStorage = require('../lib/storage');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const Q = require('../lib/marketQuality');
const T = require('../lib/marketTail');
const CT = require('../lib/marketContainer');
const P = require('../lib/marketPlan');
const TK = require('../lib/marketTank');
const L = require('../lib/marketLoad');
const PL = require('../lib/marketSourcing');
const PP = require('../lib/promptpay');
const Y = require('../lib/stay');
const CR = require('../lib/rental');
const TJ = require('./transportJobs');
const CD = require('../lib/ceoDispatch');
const FM = require('../lib/family');
const FI = require('../lib/foodInfo');
const PF = require('../lib/productProof');
const SH = require('../lib/marketShow');
const DL = require('../lib/marketDeal');
const QS = require('../lib/queueShip');
const QN = require('../lib/queueNotice');
const FL = require('../lib/marketFlash');
const SS = require('../lib/smartStall');
const SO = require('../lib/stallOrder');
const ST = require('../lib/store');
const SD = require('../lib/storeDraft');
const TP = require('../lib/storeTrip');
const SM = require('../lib/storeMoney');
const BD = require('../lib/stallBundle');
const PR = require('../lib/stallPromo');
const MP = require('../lib/stallMap');

/**
 * ผู้ซื้อในตลาดหลายหมวด ช่วง 2 (grant_market_order_mk2.sql) · mount ที่ /market
 *   ผู้เรียก: เกษตรกร หรือองค์กรที่ยืนยันแล้ว (บัญชีพนักงานสั่งซื้อไม่ได้)
 *   GET  /status · GET /catalog?q=&category=&province=&page= · GET /catalog/:product/:branch
 *   POST /quotes { lines: [{ product_id, branch_id, qty }], modes: { branch_id: mode }, queues?: { branch_id: { queue_id, deliver, pay } หรือ { other: { name, phone }, pay } }, deliver_to } · GET /quotes/:id
 *   POST /orders { quote_id, note } · GET /orders?tab= · GET /orders/:id · GET /orders/:id/files/:file
 *   POST /orders/:id/accept|withdraw · /deliveries/:d/receive · /changes · /changes/:h/accept|decline|withdraw|escalate
 *        /payments · /payments/:p/confirm|reject (เงินคืน) · /transport-job · /recalls/:k/:line { left_qty, note } ตอบเรียกคืน
 *   เปิดท้ายตู้ (lib/marketTail.js): GET /tails?province= · /tails/:id · /tails/:id/files/:file · POST /quotes { tail_id, … } · /orders/:id/tail-answer { ok }
 *   ช่วงเวลาส่งและรอบประจำ (lib/marketPlan.js): GET /branches/:id/slots · /plans · /plans/:id · POST /plans/preview · /plans · PUT /plans/:id
 *        POST /plans/:id/agree | skip { date, undo } | qty { date, lines } | pause { from, until } | resume | end | price { date, ok } · /orders/:id/slot-answer { ok }
 *   ถังและมัดจำ (lib/marketTank.js): GET /tanks · /tanks/:id · POST /tanks/:id/claims · /tanks/pay { seller_org_id, amount, … } · /tanks/claims/:k/answer · /tanks/pays/:p/confirm|reject · /orders/:id/tank-pay
 * คำสั่งซื้อของคนอื่นตอบ 404 เหมือนไม่มี
 */
const router = express.Router();
router.use(requireAuth);
const HB = require('../lib/healthyBasket');

const { fail, bad, str, isUuid } = M;

/** สมาชิกที่ยืนยันแค่เบอร์ใช้ได้เฉพาะการซื้อของเข้าบ้าน (lib/family.js) */
const HOME = /^\/(status|my-shops(\/.*)?|shop-asks(\/.*)?|shop-orders(\/.*)?|shop-ships(\/.*)?|stores(\/.*)?|drafts(\/.*)?|trip-options|bundle-options|bundles(\/.*)?|consumer\/compare|flash|stalls(\/.*)?|catalog(\/[^/]+\/[^/]+)?|quotes(\/[^/]+(\/coupon)?)?|promos|usual|pickups|branches\/[^/]+\/slots|plans(\/.*)?|baskets(\/.*)?|basket-sets\/[^/]+|orders(\/[^/]+(\/(again|accept|withdraw|slot-answer|late-money|trip|files\/[^/]+|deliveries\/[^/]+\/receive|changes(\/.*)?|payments(\/.*)?|recalls\/.*))?)?)\/?$/;
const db = (req, fn, tx) => {
  const { subjectType: type, subjectId: id } = req.subject || {}; const home = type === 'member' && !req.actingStaff; if (!home && (req.actingStaff || !['farmer', 'organization'].includes(type))) fail(403, 'buyer_account_required'); if (home && !HOME.test(req.path)) fail(403, 'service_not_activated');
  if (home) return withSessionContext(type, id, async (c) => { const buyer = await FM.memberBuyer(c, id, /^\/(my-shops|shop-asks|shop-orders|shop-ships|stalls|stores)(\/|$)/.test(req.path)); const run = () => fn(c, buyer); return tx ? txn(c, run) : run(); });
  return withSessionContext(type, id, async (c) => {
    const w = type === 'farmer' ? (await c.query('SELECT full_name AS name, status FROM identity.farmer WHERE farmer_id = $1', [id])).rows[0] : (await c.query('SELECT org_name AS name, kyb_status FROM identity.organization WHERE org_id = $1', [id])).rows[0];
    if (!w) fail(403, 'buyer_account_required'); if (['suspended', 'closed'].includes(w.status)) fail(403, 'account_not_active'); if (type === 'organization' && w.kyb_status !== 'Verified') fail(403, 'kyb_not_verified', { kyb_status: w.kyb_status, org_name: w.name });
    const buyer = { type, id, name: w.name }; const run = () => fn(c, buyer); return tx ? txn(c, run) : run();
  });
};
const read = (fn) => wrap(async (req) => db(req, (c, me) => fn(c, me, req)));
const write = (fn, code = 200) => wrap((req) => S.again(() => db(req, async (c, me) => { const r = await fn(c, me, req, req.body || {}); await logAccess(c, 'write', 'market', null); return r; }, true)), code);
const saleOf = async (c, me, id, lock) => (isUuid(id) ? (await c.query(`SELECT * FROM market.sale WHERE sale_id = $1 AND buyer_type = $2 AND buyer_id = $3 ${lock ? 'FOR UPDATE' : ''}`, [str(id), me.type, me.id])).rows[0] : null) || fail(404, 'order_not_found');

// ------------------------------------------------------------------ เลือกสินค้า
router.get('/consumer/compare', read(require('../lib/compareOffers')));
router.get('/status', read(async (c, me) => {
  const cats = (await c.query(`SELECT k.category_code, k.name_th, k.group_code, array_agg(DISTINCT b.province_code) AS provinces FROM market.category k JOIN market.branch b ON b.status = 'active' AND b.kind = 'shop' AND market.is_open(k.category_code, b.branch_id) WHERE k.group_code NOT IN ('stay', 'rental') ${me.type === 'member' ? `AND EXISTS (SELECT 1 FROM market.product p JOIN market.product_branch pb USING (product_id) WHERE p.category_code = k.category_code AND pb.branch_id = b.branch_id AND ${await FM.shown(c, me)})` : ''} GROUP BY 1, 2, 3, k.sort_order ORDER BY k.sort_order, k.name_th`)).rows;
  const n = (await c.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE ${S.TODO.buyer})::int AS todo FROM ${S.LIST_FROM} WHERE s.buyer_type = $1 AND s.buyer_id = $2`, [me.type, me.id])).rows[0];
  const last = (await c.query(`SELECT deliver_to FROM market.sale WHERE buyer_type = $1 AND buyer_id = $2 AND deliver_to IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [me.type, me.id])).rows[0];
  return { basket_open: await HB.ready(c), store_open: await ST.isOpen(c), stall_open: await SS.isOpen(c), map_open: await MP.on(c), bundle_open: await BD.isOpen(c), promo_open: await PR.isOpen(c), ...(me.type === 'member' ? {} : await DL.counts(c, me)), helper: await require('../lib/buyerHelper').status(c, me), my_shop: await require('../lib/myShop').status(c, me), rentals: (await c.query(`SELECT 1 FROM ${CR.FROM} WHERE cardinality(${CR.WHY_SQL}) = 0 LIMIT 1`)).rowCount > 0, stays: (await c.query(`SELECT 1 FROM ${Y.FROM} WHERE cardinality(${Y.WHY_SQL}) = 0 LIMIT 1`)).rowCount > 0, open: cats.length > 0, buyer: { type: me.type, name: me.name }, categories: cats.map((k) => ({ ...k, group: (M.GROUPS.find(([g]) => g === k.group_code) || [])[1] || null })), provinces: [...new Set(cats.flatMap((k) => k.provinces))].map((p) => [p, TH_PROVINCE_NAME[p]]).sort((a, b) => a[1].localeCompare(b[1], 'th')), orders: n.n, todo: n.todo, plans: (await c.query(`SELECT count(*)::int AS n FROM market.plan p WHERE p.buyer_type = $1 AND p.buyer_id = $2`, [me.type, me.id])).rows[0].n, plans_todo: (await c.query(`SELECT count(*)::int AS n FROM market.plan p WHERE p.buyer_type = $1 AND p.buyer_id = $2 AND (p.status = 'priced' OR EXISTS (SELECT 1 FROM market.plan_round r WHERE r.plan_id = p.plan_id AND r.status = 'waiting' AND r.why IN ('price', 'budget', 'diet')))`, [me.type, me.id])).rows[0].n, tanks: (await c.query('SELECT count(*)::int AS n FROM market.tank_account WHERE buyer_type = $1 AND buyer_id = $2', [me.type, me.id])).rows[0].n, tails: (await T.shelf(c)).length, units: (await c.query(`SELECT count(*)::int AS n FROM market.unit u JOIN market.sale s USING (sale_id) WHERE s.buyer_type = $1 AND s.buyer_id = $2 AND u.status = 'owned'`, [me.type, me.id])).rows[0].n, rfq_open: cats.some((k) => ['build', 'appliance'].includes(k.group_code)), rfqs: (await c.query(`SELECT count(*)::int AS n FROM market.rfq q WHERE (q.buyer_type = $1 AND q.buyer_id = $2)${me.type === 'farmer' ? ` OR (q.kind = 'pool' AND EXISTS (SELECT 1 FROM identity.farmer_org_relationship r WHERE r.org_id = q.buyer_id AND r.farmer_id = $2 AND r.status = 'active'))` : ''}`, [me.type, me.id])).rows[0].n, rfqs_todo: (await c.query(`SELECT count(*)::int AS n FROM market.rfq q WHERE q.buyer_type = $1 AND q.buyer_id = $2 AND (q.status = 'awarded' OR ((q.status = 'closed' OR (q.status = 'open' AND q.close_at <= now())) AND EXISTS (SELECT 1 FROM market.rfq_bid z WHERE z.rfq_id = q.rfq_id AND z.status = 'active' AND z.valid_until >= (now() AT TIME ZONE 'Asia/Bangkok')::date)))`, [me.type, me.id])).rows[0].n, ...(await PL.status(c, me)), last_deliver_to: last ? last.deliver_to : null, ...(me.type === 'member' ? { rentals: false, stays: false, tails: 0, tanks: 0, rfq_open: false, lists_open: false } : {}) };
}));
const FROM = `market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = p.org_id`;
const COLS = `p.product_id, b.branch_id, p.name, p.sku, p.unit, p.photo_url, p.category_code, k.group_code, k.name_th AS category_name, o.org_name AS seller, b.name AS branch_name, b.province_code, b.service_provinces, b.pay_when, pb.min_qty::float8 AS min_qty, pb.step_qty::float8 AS step_qty, pb.max_qty::float8 AS max_qty, p.base_unit, p.pack_factor::float8 AS pack_factor, p.weight_kg::float8 AS weight_kg, p.volume_m3::float8 AS volume_m3, p.length_m::float8 AS length_m, p.weigh_basis, p.weigh_tol::float8 AS weigh_tol, p.fuel_type, (SELECT f.name_th FROM market.fuel_type f WHERE f.type_code = p.fuel_type) AS fuel_name, p.net_kg::float8 AS net_kg, p.temp_min_c::float8 AS temp_min_c, p.temp_max_c::float8 AS temp_max_c, p.brand, p.model, p.service, p.warranty, market.available(p.product_id, b.branch_id)::float8 AS available`;
const SHOWN = `p.status = 'active' AND b.status = 'active' AND pb.selling AND (SELECT count(*) FROM unnest(${M.BLOCK_SQL}) w WHERE w <> 'out_of_stock') = 0`;
/** ราคาเทียบต่อหน่วยกลาง ให้สินค้าต่างขนาดบรรจุเทียบกันได้ */
const perUnit = (r, p) => (r.model ? [] : [r.base_unit && [r.base_unit, p / r.pack_factor], r.weight_kg && !['ตัน'].includes(r.unit) && (r.group_code === 'build' ? ['ตัน', (p / r.weight_kg) * 1000] : r.unit !== 'กก.' && ['กก.', p / r.weight_kg]), r.volume_m3 && r.unit !== 'ลบ.ม.' && r.group_code === 'build' && ['ลบ.ม.', p / r.volume_m3]]).filter(Boolean).map(([unit, v]) => ({ unit, price: Math.round(v * 100) / 100 }));
/** ส่วนประกอบที่ร้านแจ้ง และผลเทียบกับผู้รับที่เลือกไว้ (?for=) */
const foodOf = async (c, me, ids, dest) => { const F = await FI.of(c, ids); const tags = dest ? await FM.dietOf(c, me, dest) : []; return (id) => ({ food: FI.view(F.get(id)), diet: tags.length ? FI.judge(F.get(id), tags) : null }); };
const card = async (c, me, r) => { const price = await M.priceFor(c, { productId: r.product_id, branchId: r.branch_id, qty: r.min_qty, buyer: me }); return { ...r, province: TH_PROVINCE_NAME[r.province_code], service_provinces: r.service_provinces.map((p) => TH_PROVINCE_NAME[p]), unit_price: price ? price.unit_price : null, price_until: price && r.fuel_type ? price.until : null, next_tier_min_qty: price ? price.next_tier_min_qty : null, compare: price ? perUnit(r, price.unit_price) : [] }; };
/** แผงที่ติดตาม และการติดตามจากหน้าร้าน QR (lib/smartStall.js) */
/** ร้านสมาชิก (lib/store.js): ร้านของฉัน · สถานะของฉันในร้าน · ขอเข้าร่วม { token?, customer_code?, note?, want? } */
router.get('/stores', read(async (c, me) => ({ stores: await ST.myStores(c, me) })));
router.get('/stores/:slug', read(async (c, me, req) => { const r = await ST.state(c, me, req.params.slug); return r.inside ? { ...r, trips: await TP.ofShop(c, await ST.orgOf(c, req.params.slug)) } : r; }));
router.post('/stores/:slug/join', write((c, me, req, b) => ST.join(c, me, req.params.slug, b)));
router.get('/stalls', read(async (c, me) => ({ open: await SS.isOpen(c), stalls: await SS.following(c, me) })));
router.get('/stalls/:slug', read((c, me, req) => SS.state(c, me, req.params.slug)));
router.put('/stalls/:slug', write((c, me, req, b) => SS.follow(c, me, req.params.slug, b)));
router.get('/catalog', read(async (c, me, req) => {
  const T = await SS.badge(c); const fresh = Boolean(T) && str(req.query.new) === '1';
  const q = str(req.query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'); const cat = str(req.query.category) || null; const prov = str(req.query.province) || null; if (prov && !TH_PROVINCE_NAME[prov]) bad('province'); const page = Math.min(Math.max(Number.parseInt(req.query.page, 10) || 1, 1), 500); const size = 24; const branch = str(req.query.branch) || null; if (branch && !isUuid(branch)) bad('branch'); const store = str(req.query.store) ? await ST.orgOf(c, req.query.store) : null;
  const rows = (await c.query(`SELECT ${COLS}, ${T ? `CASE WHEN market.available(p.product_id, b.branch_id) > 0 AND ${T.first} THEN 'first' WHEN ${T.sql} THEN 'new' END` : 'NULL::text'} AS tag, ${await SO.stopCol(c)} AS sell_until, count(*) OVER ()::int AS total FROM ${FROM} WHERE ${fresh ? `${T.sql} AND ` : ''}${SHOWN} AND ${await FM.shown(c, me)} AND ($1 = '' OR p.name ILIKE '%' || $1 || '%' OR p.sku ILIKE '%' || $1 || '%' OR o.org_name ILIKE '%' || $1 || '%') AND ($2::text IS NULL OR p.category_code = $2) AND ($3::text IS NULL OR b.province_code = $3 OR $3 = ANY(b.service_provinces)) AND ($5::uuid IS NULL OR b.branch_id = $5) AND ($6::uuid IS NULL OR p.org_id = $6)
     ORDER BY (market.available(p.product_id, b.branch_id) <= 0), ($3::text IS NOT NULL AND b.province_code <> $3), p.name, b.name, p.product_id, b.branch_id LIMIT ${size} OFFSET $4`, [q, cat, prov, (page - 1) * size, branch, store])).rows;
  const food = await foodOf(c, me, rows.map((r) => r.product_id), str(req.query.for)); const items = []; const proof = await PF.shown(c, rows); const cut = await PR.downs(c, rows); for (const { total, ...r } of rows) { const k = await card(c, me, r); items.push({ ...k, badges: ((proof.get(`${r.product_id}|${r.branch_id}`) || {}).proofs || []).map((z) => z.label), diet: food(r.product_id).diet, down: PR.view(cut.get(`${r.product_id}|${r.branch_id}`), k.unit_price) }); } // eslint-disable-line no-await-in-loop, no-unused-vars
  return { items: items.filter((i) => i.unit_price !== null), total: rows.length ? rows[0].total : 0, page, size };
}));
router.get('/catalog/:product/:branch', read(async (c, me, req) => {
  const { product, branch } = req.params; const r = isUuid(product) && isUuid(branch) ? (await c.query(`SELECT ${COLS}, p.description, p.spec, EXISTS (SELECT 1 FROM market.ship_rate r WHERE r.branch_id = b.branch_id AND r.active) AS has_rates, s.fields, b.address, to_char(b.open_from, 'HH24:MI') AS open_from, to_char(b.open_to, 'HH24:MI') AS open_to, to_char(b.cutoff_time, 'HH24:MI') AS cutoff_time, b.open_days, y.name AS tank_name, y.rate::float8 AS tank_rate, p.tank_per_unit, EXISTS (SELECT 1 FROM market.slot z WHERE z.branch_id = b.branch_id AND z.active) AS has_slots FROM ${FROM} JOIN market.category_schema s ON s.schema_id = p.schema_id LEFT JOIN market.tank_type y ON y.type_id = p.tank_type_id WHERE ${SHOWN} AND p.product_id = $1 AND b.branch_id = $2`, [product, branch])).rows[0] : null; if (!r || !(await FM.mayBuy(c, me, product, branch))) fail(404, 'product_not_found');
  const { fields, spec, ...x } = await card(c, me, r); const groups = await M.buyerGroups(c, me); const tiers = [];
  // ขั้นราคาที่ผู้ซื้อรายนี้ได้จริง: ลองที่จำนวนเริ่มต้นและที่จุดเปลี่ยนราคา
  let at = r.min_qty; for (let i = 0; i < 12 && at; i += 1) { const p = await M.priceFor(c, { productId: product, branchId: branch, qty: at, buyer: me, groups }); if (!p) break; if (!tiers.length || tiers[tiers.length - 1].unit_price !== p.unit_price) tiers.push({ min_qty: at, unit_price: p.unit_price }); at = p.next_tier_min_qty && p.next_tier_min_qty > at ? p.next_tier_min_qty : null; } // eslint-disable-line no-await-in-loop
  const shown = await SH.factsOf(c, product, branch); return { ...x, ...shown, proof: (await PF.shown(c, [{ product_id: product, branch_id: branch }])).get(`${product}|${branch}`) || null, flash: (await FL.forBuyer(c, me, { product, branch }))[0] || null, down: PR.view((await PR.downs(c, [{ product_id: product, branch_id: branch }])).get(`${product}|${branch}`), x.unit_price), queue_ship: me.type !== 'member' && !r.fuel_type && (await QS.ruleOf(c, branch)).active, media: (await SH.list(c, [product])).get(product), ...(await foodOf(c, me, [product], str(req.query.for)))(product), tiers, spec: fields.filter((f) => !SH.hides(shown)(f.key) && spec[f.key] !== undefined && spec[f.key] !== null && spec[f.key] !== '').map((f) => ({ label: f.label, unit: f.unit || null, value: spec[f.key] })) };
}));

/** ซื้อซ้ำ: ของที่ยังซื้อได้พร้อมราคาและจำนวนตอนนี้ ไม่สั่งให้เอง · was = [{ product_id, branch_id, name, qty, price }] */
async function repeat(c, me, was) {
  const items = []; const gone = [];
  for (const w of was) {
    /* eslint-disable no-await-in-loop */
    const r = (await c.query(`SELECT ${COLS} FROM ${FROM} WHERE ${SHOWN} AND p.product_id = $1 AND b.branch_id = $2`, [w.product_id, w.branch_id])).rows[0]; const k = r && (me.type !== 'organization' || (await c.query('SELECT 1 FROM market.branch WHERE branch_id = $1 AND org_id = $2', [w.branch_id, me.id])).rowCount === 0) && (await FM.mayBuy(c, me, w.product_id, w.branch_id)) ? await card(c, me, r) : null; const top = k ? Math.min(k.available, k.max_qty === null ? Infinity : k.max_qty) : 0;
    if (!k || k.unit_price === null || top < k.min_qty) { gone.push({ name: w.name || (k && k.name) || 'สินค้า', why: k && k.unit_price !== null ? 'out_of_stock' : 'unavailable' }); continue; } // eslint-disable-line no-continue
    const qty = Math.round((k.min_qty + Math.floor((Math.min(Math.max(w.qty, k.min_qty), top) - k.min_qty) / k.step_qty + 1e-6) * k.step_qty) * 1000) / 1000; const p = await M.priceFor(c, { productId: w.product_id, branchId: w.branch_id, qty, buyer: me }); const d = PR.view((await PR.downs(c, [w])).get(`${w.product_id}|${w.branch_id}`), p.unit_price);
    items.push({ product_id: k.product_id, branch_id: k.branch_id, name: k.name, unit: k.unit, photo_url: k.photo_url, seller: k.seller, branch_name: k.branch_name, province: k.province, available: k.available, qty, last_qty: w.qty, unit_price: d && d.price !== null ? d.price : p.unit_price, last_price: w.price });
    /* eslint-enable no-await-in-loop */
  }
  return { items, gone };
}
/** ซื้อบ่อย: คิดจากคำสั่งซื้อของบัญชีนี้เองเท่านั้น */
router.get('/usual', read(async (c, me) => { const l = await PR.often(c, me); const r = await repeat(c, me, l.map((x) => ({ product_id: x.product_id, branch_id: x.branch_id, qty: x.last_qty, price: x.last_price }))); return { items: r.items.slice(0, 12).map((i) => ({ ...i, times: l.find((x) => x.product_id === i.product_id && x.branch_id === i.branch_id).times })) }; }));
router.get('/orders/:id/again', read(async (c, me, req) => { const s = await saleOf(c, me, req.params.id); return { mode: s.mode, ...(await repeat(c, me, (await c.query('SELECT product_id, name, qty::float8 AS qty, unit_price::float8 AS price FROM market.sale_line WHERE sale_id = $1 ORDER BY name', [s.sale_id])).rows.map((l) => ({ ...l, branch_id: s.branch_id })))) }; }));
/** ของที่ต้องไปรับเองที่แผง สำหรับแผนที่ตลาด (lib/stallMap.js) */
router.get('/pickups', read(async (c, me) => ({ pickups: await MP.pickups(c, me) })));
/** ส่งฟรีและคูปองของร้านในตะกร้า { branch_ids, province } (lib/stallPromo.js) · เปลี่ยนคูปองของใบเสนอราคา { branch_id, code } ว่าง = ไม่ใช้ */
router.post('/promos', read((c, me, req) => PR.forCart(c, me, req.body || {})));
router.post('/quotes/:id/coupon', write(async (c, me, req, b) => { await PR.setCoupon(c, me, req.params.id, b); return S.quoteView(c, me, req.params.id); }));

/** ขายด่วนที่ผู้ซื้อรายนี้เห็น (lib/marketFlash.js) */
router.get('/flash', read(async (c, me) => ({ now: new Date(), items: await FL.forBuyer(c, me) })));

// ------------------------------------------------------------------ เปิดท้ายตู้
router.get('/tails', read(async (c, me, req) => { const p = str(req.query.province) || null; if (p && !TH_PROVINCE_NAME[p]) bad('province'); return { tails: await T.shelf(c, { province: p }) }; }));
router.get('/tails/:id', read((c, me, req) => T.pub(c, me, req.params.id)));
router.post('/tails/:id/groups/:g/join', write((c, me, req, b) => CT.join(c, me, req.params.id, req.params.g, b), 201)); // รวมซื้อตามตู้ (lib/marketContainer.js)
router.get('/tails/:id/files/:file', async (req, res, next) => {
  try { const f = await db(req, async (c, me) => { await T.pub(c, me, req.params.id); return T.fileOf(c, req.params.id, req.params.file, ['open', 'recount']); }); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});

// ------------------------------------------------------------------ เสนอซื้อ: ร้านตกลงแล้วกันของและเปิดคำสั่งซื้อทันที (lib/marketDeal.js)
//   GET /offers · POST /offers { product_id, branch_id, tail_id?, qty, price, mode, deliver_to?, note? } · POST /offers/:id { action: accept | offer { price } | cancel }
router.get('/offers', read(async (c, me) => ({ offers: await DL.offersOf(c, me) })));
router.post('/offers', write(async (c, me, req, b) => { const id = await DL.offer(c, me, b, S.buyerActor(me)); return { deal_id: id, offers: await DL.offersOf(c, me) }; }, 201));
router.post('/offers/:id', write(async (c, me, req, b) => { await DL.byBuyer(c, me, req.params.id, b, S.buyerActor(me)); return { offers: await DL.offersOf(c, me) }; }));

// ------------------------------------------------------------------ ใบเสนอราคาและคำสั่งซื้อ
router.post('/quotes', write(async (c, me, req, b) => { const q = await S.quote(c, me, b); if (b.draft_id) await SD.link(c, me, str(b.draft_id), q.quote_id); return q; }, 201));
// รายการที่ร้านทำให้จากแชต (lib/storeDraft.js): ดู · ไม่ยืนยัน · ยืนยัน = POST /quotes { …, draft_id } แล้ว POST /orders ตามปกติ
router.get('/drafts', read(async (c, me) => ({ drafts: await SD.waiting(c, me) })));
router.get('/drafts/:id', read((c, me, req) => SD.view(c, me, req.params.id)));
router.post('/drafts/:id/decline', write(async (c, me, req) => { await SD.decline(c, me, req.params.id); return { ok: true }; }));
/** รอบส่งที่ร้านเปิดให้จอง พร้อมค่าส่งของตะกร้านี้ { branch_id, province, lines } (lib/storeTrip.js) · เลือกแล้วส่ง trips: { branch_id: round_id } ใน POST /quotes */
router.post('/trip-options', read((c, me, req) => TP.options(c, req.body || {})));
/** ซื้อหลายแผงส่งเที่ยวเดียว (lib/stallBundle.js): ผู้รวบรวมที่ใช้ได้กับตะกร้านี้ { province, lines } · เลือกแล้วส่ง bundle: { org_id, short: ask | go } ใน POST /quotes
 *  GET /bundles · /bundles/:id · POST /bundles/:id/short | time { ok } | issue { sale_id, answer } | cancel { orders } | receive · /payments · /payments/:p/confirm|reject */
router.post('/bundle-options', read((c, me, req) => BD.options(c, req.body || {})));
router.get('/bundles', read(async (c, me) => ({ bundles: await BD.ofBuyer(c, me) })));
router.get('/bundles/:id', read(async (c, me, req) => BD.view(c, await BD.mine(c, me, req.params.id), 'buyer')));
router.get('/bundles/:id/files/:file', async (req, res, next) => { try { const f = await db(req, async (c, me) => BD.fileOf(c, await BD.mine(c, me, req.params.id), req.params.file)); return S.sendFile(res, f, f.buffer); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); } });
const bundle = (path, fn) => router.post(`/bundles/:id${path}`, write(async (c, me, req, b) => { const z = await BD.mine(c, me, req.params.id); await fn(c, me, z, req, b, S.buyerActor(me)); return BD.view(c, z, 'buyer'); }));
bundle('/payments', (c, me, z, req, b, a) => BD.pay(c, z, 'buyer', b, a));
for (const v of ['confirm', 'reject']) bundle(`/payments/:p/${v}`, (c, me, z, req, b, a) => BD.decidePay(c, z, 'buyer', req.params.p, v === 'confirm', b, a));
for (const v of ['short', 'time', 'issue', 'cancel', 'receive']) bundle(`/${v}`, (c, me, z, req, b, a) => BD.byBuyer(c, me, z.bundle_id, v, b, a));
/** คิวรถที่ส่งถึงจังหวัดปลายทาง พร้อมค่าส่งของตะกร้านี้ */
router.post('/queue-options', read(async (c, me, req) => QN.mark(c, me, await QS.forBuyer(c, me, req.body || {}))));
/** คิวประจำของฉัน { queue_id | null } (lib/queueNotice.js) */
router.put('/preferred-queue', write((c, me, req, b) => QN.choose(c, me, b.queue_id ?? null)));
router.get('/quotes/:id', read((c, me, req) => S.quoteView(c, me, req.params.id)));
router.post('/orders', write((c, me, req, b) => S.place(c, me, b), 201));
const TABS = { todo: S.TODO.buyer, open: `s.status IN ('placed', 'priced', 'confirmed')`, done: `s.status IN ('completed', 'rejected', 'cancelled', 'expired')` };
router.get('/orders', read(async (c, me, req) => {
  const tab = str(req.query.tab); const page = Math.min(Math.max(Number.parseInt(req.query.page, 10) || 1, 1), 1000);
  const rows = (await c.query(`SELECT ${S.LIST_COLS}, ${S.TODO.buyer} AS todo, count(*) OVER ()::int AS n FROM ${S.LIST_FROM} WHERE s.buyer_type = $1 AND s.buyer_id = $2 ${TABS[tab] ? `AND ${TABS[tab]}` : ''} ORDER BY s.created_at DESC, s.sale_no DESC LIMIT 30 OFFSET $3`, [me.type, me.id, (page - 1) * 30])).rows;
  return { orders: rows.map(({ n: _n, ...r }) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] })), total: rows.length ? rows[0].n : 0, page, size: 30 };
}));
router.get('/orders/:id', read(async (c, me, req) => { const s = await saleOf(c, me, req.params.id); await logAccess(c, 'read', 'market.sale', s.sale_id); return S.view(c, s, 'buyer'); }));
/** ทำกับคำสั่งซื้อที่ล็อกไว้ แล้วคืนมุมมองล่าสุด */
const act = (path, fn) => router.post(`/orders/:id${path}`, write(async (c, me, req, b) => { const s = await saleOf(c, me, req.params.id, true); await fn(c, s, req, b, S.buyerActor(me), me); return S.view(c, s, 'buyer'); }));
act('/accept', (c, s, req, b, a) => S.confirm(c, s, 'buyer', b, a));
act('/withdraw', (c, s, req, b, a) => S.stop(c, s, 'buyer', M.text(b.reason, 'reason', 0, 300), a));
act('/deliveries/:d/receive', async (c, s, req, b, a, me) => { const id = await S.receive(c, s, req.params.d, 'buyer', b, a); await S.attach(c, s, 'receive', id, b.file_ids, [me]); if (b.close_rest === true) await require('../lib/marketFuel').closeRest(c, s, a); }); // eslint-disable-line global-require
act('/queue', (c, s, req, b, a) => QS.change(c, s, 'buyer', b, a));   // แจ้งหรือเปลี่ยนคิวรถที่จะให้ร้านไปส่ง (lib/queueShip.js)
act('/changes', async (c, s, req, b, a, me) => { const id = await S.change(c, s, 'buyer', b, a); await S.attach(c, s, 'change', id, b.file_ids, [me]); });
for (const v of ['accept', 'decline', 'withdraw', 'escalate']) act(`/changes/:h/${v}`, (c, s, req, b, a) => S.answer(c, s, 'buyer', req.params.h, v, b, a));
act('/payments', async (c, s, req, b, a, me) => { const id = await S.pay(c, s, 'buyer', { ...b, kind: 'pay' }, a); await S.attach(c, s, 'payment', id, b.file_ids, [me]); });
for (const v of ['confirm', 'reject']) act(`/payments/:p/${v}`, (c, s, req, b, a) => S.decidePay(c, s, 'buyer', req.params.p, v === 'confirm', b, a));
act('/recalls/:k/:line', (c, s, req, b, a, me) => Q.ack(c, me, req.params.k, req.params.line, b));
act('/fuel-answer', (c, s, req, b, a) => require('../lib/marketFuel').answerPrice(c, s, b, a)); // eslint-disable-line global-require
act('/weigh', (c, s, req, b, a) => SO.decide(c, s, b, a));   // ตอบน้ำหนักจริง { action: accept | redo | cancel, tries } (lib/stallOrder.js)
act('/slot-answer', (c, s, req, b, a) => P.answerSlot(c, s, b, a));
act('/late-money', async (c, s, req, b, a, me) => { const id = await SM.claim(c, s, b); await S.attach(c, s, 'payment', id, b.file_ids, [me]); });   // โอนแล้วแต่คำสั่งซื้อปิดไปก่อน (lib/storeMoney.js)
act('/trip', (c, s, req, b, a) => TP.change(c, s, b, a));   // เปลี่ยนเที่ยวส่ง { round_id, fee }
router.get('/orders/:id/trip', read(async (c, me, req) => { const s = await saleOf(c, me, req.params.id); return TP.isTrip(s) ? TP.choices(c, s) : { trips: [] }; }));
act('/tank-pay', async (c, s, req, b, a) => { await TK.pay(c, await TK.accountsOf(c, s), 'buyer', { ...b, kind: 'pay' }, a, { saleId: s.sale_id }); });
act('/leave-group', (c, s, req, b, a) => CT.leave(c, s, a));
act('/tail-answer', (c, s, req, b, a) => T.answer(c, s, b, a));
act('/transport-job', (c, s, req, b) => S.truck(c, s, 'buyer', TJ.requesterOf(req), b));
// เที่ยวรถที่ทีมจุดลงสินค้าเสนอ (lib/ceoDispatch.js)
act('/truck-offer/:o/accept', (c, s, req, b) => CD.accept(c, s, 'buyer', TJ.requesterOf(req), req.params.o, b));
act('/truck-offer/:o/decline', (c, s, req, b, a) => CD.decline(c, s, 'buyer', req.params.o, b, a));
act('/truck-offer/:o/open', (c, s, req, b, a) => CD.openAll(c, s, 'buyer', req.params.o, a));
// แบ่งเที่ยว ใบชั่ง ของขาด ค่าใช้จ่ายเพิ่ม (lib/marketLoad.js)
router.post('/orders/:id/trips/suggest', read(async (c, me, req) => L.suggest(c, await saleOf(c, me, req.params.id), req.body || {})));
act('/trips', (c, s, req, b, a) => L.plan(c, s, 'buyer', b, a));
act('/trips/:t/truck', async (c, s, req, b) => { const t = await L.tripOf(c, s, req.params.t); return S.truck(c, s, 'buyer', TJ.requesterOf(req), { vehicle_class: t.vehicle_class, pickup_date: t.plan_date || undefined, ...b, requirements: [t.crane ? 'ต้องมีเครนหรืออุปกรณ์ยกลง' : '', b.requirements].filter(Boolean).join(' · ') }, { trip: t }); });
act('/deliveries/:d/weigh', async (c, s, req, b, a, me) => { const d = await S.tripOf(c, s, req.params.d); await L.weigh(c, s, d, 'buyer', (Array.isArray(b.weigh) ? b.weigh : []).map((x) => ({ ...x, point: 'destination' })), a); await S.attach(c, s, 'weigh', d.delivery_id, b.file_ids, [me]); });
act('/shortage', (c, s, req, b, a) => L.shortage(c, s, b, a));
for (const v of ['accept', 'decline']) act(`/extras/:e/${v}`, (c, s, req, b, a) => L.decide(c, s, 'buyer', req.params.e, v, b, a));
router.get('/orders/:id/queue-options', read(async (c, me, req) => QN.mark(c, me, await QS.forSale(c, await saleOf(c, me, req.params.id), 'buyer'))));
router.get('/orders/:id/files/:file', async (req, res, next) => {
  try { const f = await db(req, async (c, me) => S.fileOf(c, await saleOf(c, me, req.params.id), req.params.file)); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});

// ------------------------------------------------------------------ รอบส่งประจำ
router.get('/branches/:id/slots', read(async (c, me, req) => { const b = isUuid(req.params.id) ? (await c.query(`SELECT 1 FROM market.branch b WHERE b.branch_id = $1 AND b.status = 'active' AND EXISTS (SELECT 1 FROM market.product p JOIN market.product_branch pb USING (product_id) WHERE pb.branch_id = b.branch_id AND market.is_open(p.category_code, b.branch_id))`, [req.params.id])).rowCount : 0; if (!b) fail(404, 'branch_not_found'); return P.board(c, req.params.id); }));
// ตะกร้าประจำหลายร้าน (lib/healthyBasket.js) GET /baskets · /baskets/:id · /basket-sets/:id · POST /baskets/preview · /baskets · /baskets/:id/agree|pause|resume|end|skip|short · GET /baskets/:id/choices?plan_id=&date= · POST /baskets/:id/fix
router.get('/basket-sets/:id', read((c, me, req) => HB.setLines(c, req.params.id)));
router.get('/baskets', read(async (c, me) => ({ ready: await HB.ready(c), baskets: await HB.list(c, me) })));
router.post('/baskets/preview', write((c, me, req, b) => HB.preview(c, me, b)));
router.post('/baskets', write(async (c, me, req, b) => HB.view(c, me, await HB.create(c, me, b)), 201));
router.get('/baskets/:id', read((c, me, req) => HB.view(c, me, req.params.id)));
router.get('/baskets/:id/choices', write((c, me, req) => HB.choices(c, me, req.params.id, req.query)));
router.post('/baskets/:id/fix', write(async (c, me, req, b) => { const r = await HB.fix(c, me, req.params.id, b, S.buyerActor(me)); return { ...(await HB.view(c, me, req.params.id)), result: r.status }; }));
for (const act of ['agree', 'pause', 'resume', 'end', 'skip', 'short']) router.post(`/baskets/:id/${act}`, write(async (c, me, req, b) => { await HB.all(c, me, req.params.id, act, b, S.buyerActor(me)); return HB.view(c, me, req.params.id); }));
router.get('/plans', read(async (c, me) => ({ plans: await P.list(c, 'p.buyer_type = $1 AND p.buyer_id = $2', [me.type, me.id]) })));
router.post('/plans/preview', write((c, me, req, b) => P.preview(c, me, b)));
router.post('/plans', write(async (c, me, req, b) => P.view(c, await P.create(c, me, b), 'buyer'), 201));
const planSee = async (c, me, id) => { if (!isUuid(id) || !(await c.query('SELECT 1 FROM market.plan WHERE plan_id = $1 AND buyer_type = $2 AND buyer_id = $3', [id, me.type, me.id])).rowCount) fail(404, 'plan_not_found'); return P.view(c, id, 'buyer'); };
router.get('/plans/:id', read((c, me, req) => planSee(c, me, req.params.id)));
const plan = (method, path, fn) => router[method](`/plans/:id${path}`, write(async (c, me, req, b) => { const p = await P.forBuyer(c, req.params.id, me); const x = await fn(c, p, me, b, S.buyerActor(me)); return { ...(await P.view(c, p.plan_id, 'buyer')), first_effect: typeof x === 'string' ? x : x && x.first ? x.first : undefined, still: x && x.still }; }));
plan('put', '', (c, p, me, b, a) => P.edit(c, p, me, b, a));
plan('post', '/agree', (c, p, me, b, a) => P.agree(c, p, a));
plan('post', '/skip', (c, p, me, b, a) => P.skip(c, p, b, a));
plan('post', '/qty', (c, p, me, b, a) => P.onlyOnce(c, p, me, b, a));
plan('post', '/pause', (c, p, me, b, a) => P.pause(c, p, 'buyer', b, a));
plan('post', '/resume', (c, p, me, b, a) => P.resume(c, p, 'buyer', a));
plan('post', '/end', (c, p, me, b, a) => P.end(c, p, 'buyer', b, a));
plan('post', '/price', (c, p, me, b, a) => P.okPrice(c, p, b, a));

// ------------------------------------------------------------------ ถังและมัดจำ
const mine = (me) => (a) => a.buyer_type === me.type && a.buyer_id === me.id;
const accOf = async (c, me, id, lock) => { const a = isUuid(id) ? (await c.query(`SELECT * FROM market.tank_account WHERE account_id = $1 AND buyer_type = $2 AND buyer_id = $3 ${lock ? 'FOR UPDATE' : ''}`, [id, me.type, me.id])).rows[0] : null; return a || fail(404, 'tank_account_not_found'); };
const tankList = async (c, me) => { const rows = (await c.query(`${TK.ACC} WHERE a.buyer_type = $1 AND a.buyer_id = $2 ORDER BY o.org_name, a.site_name, t.name`, [me.type, me.id])).rows; const pay = []; for (const r of rows) { let g = pay.find((x) => x.org_id === r.org_id); if (!g) { g = { org_id: r.org_id, seller: r.seller, due: 0, account: (await c.query('SELECT promptpay_id, bank_name, account_no, account_name FROM market.seller_account WHERE org_id = $1', [r.org_id])).rows[0] || null }; pay.push(g); } g.due = Math.round((g.due + Math.max(r.due - r.wait_pay, 0)) * 100) / 100; } for (const g of pay) if (g.account) { const id = g.account.promptpay_id; g.account.qr = id && g.due > 0 ? PP.svg(PP.payload(id, g.due)) : null; g.account.promptpay_id = id && PP.mask(id); } return { accounts: rows, pay: pay.filter((g) => g.due > 0) }; }; // eslint-disable-line no-await-in-loop
const checkFiles = async (c, me, ids) => { const l = Array.isArray(ids) ? [...new Set(ids.map(str))].filter(Boolean) : []; if (!l.length) return []; if (l.length > 5 || l.some((i) => !isUuid(i)) || (await c.query('SELECT 1 FROM storage.file_object WHERE file_id = ANY($1::uuid[]) AND owner_subject_type = $2 AND owner_subject_id = $3', [l, me.type, me.id])).rowCount !== l.length) bad('file_ids'); return l; };
router.get('/tanks', read(tankList));
router.get('/tanks/:id', read(async (c, me, req) => TK.detail(c, (await accOf(c, me, req.params.id)).account_id)));
router.post('/tanks/pay', write(async (c, me, req, b) => { const org = str(b.seller_org_id); if (!isUuid(org)) bad('seller_org_id'); const accs = (await c.query('SELECT * FROM market.tank_account WHERE org_id = $1 AND buyer_type = $2 AND buyer_id = $3 ORDER BY account_id FOR UPDATE', [org, me.type, me.id])).rows; if (!accs.length) fail(404, 'tank_account_not_found'); await TK.pay(c, accs, 'buyer', { ...b, kind: 'pay' }, S.buyerActor(me)); return tankList(c, me); }));
router.post('/tanks/:id/claims', write(async (c, me, req, b) => { const a = await accOf(c, me, req.params.id, true); await TK.claim(c, a, 'buyer', b, S.buyerActor(me), await checkFiles(c, me, b.file_ids)); return TK.detail(c, a.account_id); }, 201));
router.post('/tanks/claims/:k/answer', write(async (c, me, req, b) => TK.detail(c, (await TK.answer(c, req.params.k, 'buyer', b, S.buyerActor(me), mine(me))).account_id)));
for (const v of ['confirm', 'reject']) router.post(`/tanks/pays/:p/${v}`, write(async (c, me, req, b) => TK.detail(c, (await TK.decidePay(c, req.params.p, 'buyer', v === 'confirm', b, S.buyerActor(me), mine(me))).account_id)));
module.exports = Object.assign(router, { read, write, db });
