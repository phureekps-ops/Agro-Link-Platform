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
const TJ = require('./transportJobs');

/**
 * ผู้ซื้อในตลาดหลายหมวด ช่วง 2 (grant_market_order_mk2.sql) · mount ที่ /market
 *   ผู้เรียก: เกษตรกร หรือองค์กรที่ยืนยันแล้ว (บัญชีพนักงานสั่งซื้อไม่ได้)
 *   GET  /status · GET /catalog?q=&category=&province=&page= · GET /catalog/:product/:branch
 *   POST /quotes { lines: [{ product_id, branch_id, qty }], modes: { branch_id: mode }, deliver_to } · GET /quotes/:id
 *   POST /orders { quote_id, note } · GET /orders?tab= · GET /orders/:id · GET /orders/:id/files/:file
 *   POST /orders/:id/accept|withdraw · /deliveries/:d/receive · /changes · /changes/:h/accept|decline|withdraw|escalate
 *        /payments · /payments/:p/confirm|reject (เงินคืน) · /transport-job · /recalls/:k/:line { left_qty, note } ตอบเรียกคืน
 *   เปิดท้ายตู้ (lib/marketTail.js): GET /tails?province= · /tails/:id · /tails/:id/files/:file · POST /quotes { tail_id, … } · /orders/:id/tail-answer { ok }
 * คำสั่งซื้อของคนอื่นตอบ 404 เหมือนไม่มี
 */
const router = express.Router();
router.use(requireAuth);
const { fail, bad, str, isUuid } = M;

const db = (req, fn, tx) => {
  const { subjectType: type, subjectId: id } = req.subject || {}; if (req.actingStaff || !['farmer', 'organization'].includes(type)) fail(403, 'buyer_account_required');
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
router.get('/status', read(async (c, me) => {
  const cats = (await c.query(`SELECT k.category_code, k.name_th, k.group_code, array_agg(DISTINCT b.province_code) AS provinces FROM market.category k JOIN market.branch b ON b.status = 'active' AND market.is_open(k.category_code, b.branch_id) GROUP BY 1, 2, 3, k.sort_order ORDER BY k.sort_order, k.name_th`)).rows;
  const n = (await c.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE ${S.TODO.buyer})::int AS todo FROM ${S.LIST_FROM} WHERE s.buyer_type = $1 AND s.buyer_id = $2`, [me.type, me.id])).rows[0];
  const last = (await c.query(`SELECT deliver_to FROM market.sale WHERE buyer_type = $1 AND buyer_id = $2 AND deliver_to IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [me.type, me.id])).rows[0];
  return { open: cats.length > 0, buyer: { type: me.type, name: me.name }, categories: cats.map((k) => ({ ...k, group: (M.GROUPS.find(([g]) => g === k.group_code) || [])[1] || null })), provinces: [...new Set(cats.flatMap((k) => k.provinces))].map((p) => [p, TH_PROVINCE_NAME[p]]).sort((a, b) => a[1].localeCompare(b[1], 'th')), orders: n.n, todo: n.todo, tails: (await T.shelf(c)).length, last_deliver_to: last ? last.deliver_to : null };
}));
const FROM = `market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = p.org_id`;
const COLS = `p.product_id, b.branch_id, p.name, p.sku, p.unit, p.photo_url, p.category_code, k.name_th AS category_name, o.org_name AS seller, b.name AS branch_name, b.province_code, b.service_provinces, b.pay_when, pb.min_qty::float8 AS min_qty, pb.step_qty::float8 AS step_qty, pb.max_qty::float8 AS max_qty, market.available(p.product_id, b.branch_id)::float8 AS available`;
const SHOWN = `p.status = 'active' AND b.status = 'active' AND pb.selling AND (SELECT count(*) FROM unnest(${M.BLOCK_SQL}) w WHERE w <> 'out_of_stock') = 0`;
const card = async (c, me, r) => { const price = await M.priceFor(c, { productId: r.product_id, branchId: r.branch_id, qty: r.min_qty, buyer: me }); return { ...r, province: TH_PROVINCE_NAME[r.province_code], service_provinces: r.service_provinces.map((p) => TH_PROVINCE_NAME[p]), unit_price: price ? price.unit_price : null, next_tier_min_qty: price ? price.next_tier_min_qty : null }; };
router.get('/catalog', read(async (c, me, req) => {
  const q = str(req.query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'); const cat = str(req.query.category) || null; const prov = str(req.query.province) || null; if (prov && !TH_PROVINCE_NAME[prov]) bad('province'); const page = Math.min(Math.max(Number.parseInt(req.query.page, 10) || 1, 1), 500); const size = 24;
  const rows = (await c.query(`SELECT ${COLS}, count(*) OVER ()::int AS total FROM ${FROM} WHERE ${SHOWN} AND ($1 = '' OR p.name ILIKE '%' || $1 || '%' OR p.sku ILIKE '%' || $1 || '%' OR o.org_name ILIKE '%' || $1 || '%') AND ($2::text IS NULL OR p.category_code = $2) AND ($3::text IS NULL OR b.province_code = $3 OR $3 = ANY(b.service_provinces))
     ORDER BY (market.available(p.product_id, b.branch_id) <= 0), ($3::text IS NOT NULL AND b.province_code <> $3), p.name, b.name, p.product_id, b.branch_id LIMIT ${size} OFFSET $4`, [q, cat, prov, (page - 1) * size])).rows;
  const items = []; for (const { total, ...r } of rows) items.push(await card(c, me, r)); // eslint-disable-line no-await-in-loop, no-unused-vars
  return { items: items.filter((i) => i.unit_price !== null), total: rows.length ? rows[0].total : 0, page, size };
}));
router.get('/catalog/:product/:branch', read(async (c, me, req) => {
  const { product, branch } = req.params; const r = isUuid(product) && isUuid(branch) ? (await c.query(`SELECT ${COLS}, p.description, p.spec, p.weight_kg::float8 AS weight_kg, s.fields, b.address, to_char(b.open_from, 'HH24:MI') AS open_from, to_char(b.open_to, 'HH24:MI') AS open_to, to_char(b.cutoff_time, 'HH24:MI') AS cutoff_time, b.open_days FROM ${FROM} JOIN market.category_schema s ON s.schema_id = p.schema_id WHERE ${SHOWN} AND p.product_id = $1 AND b.branch_id = $2`, [product, branch])).rows[0] : null; if (!r) fail(404, 'product_not_found');
  const { fields, spec, ...x } = await card(c, me, r); const groups = await M.buyerGroups(c, me); const tiers = [];
  // ขั้นราคาที่ผู้ซื้อรายนี้ได้จริง: ลองที่จำนวนเริ่มต้นและที่จุดเปลี่ยนราคา
  let at = r.min_qty; for (let i = 0; i < 12 && at; i += 1) { const p = await M.priceFor(c, { productId: product, branchId: branch, qty: at, buyer: me, groups }); if (!p) break; if (!tiers.length || tiers[tiers.length - 1].unit_price !== p.unit_price) tiers.push({ min_qty: at, unit_price: p.unit_price }); at = p.next_tier_min_qty && p.next_tier_min_qty > at ? p.next_tier_min_qty : null; } // eslint-disable-line no-await-in-loop
  return { ...x, tiers, spec: fields.filter((f) => spec[f.key] !== undefined && spec[f.key] !== null && spec[f.key] !== '').map((f) => ({ label: f.label, unit: f.unit || null, value: spec[f.key] })) };
}));

// ------------------------------------------------------------------ เปิดท้ายตู้
router.get('/tails', read(async (c, me, req) => { const p = str(req.query.province) || null; if (p && !TH_PROVINCE_NAME[p]) bad('province'); return { tails: await T.shelf(c, { province: p }) }; }));
router.get('/tails/:id', read((c, me, req) => T.pub(c, me, req.params.id)));
router.get('/tails/:id/files/:file', async (req, res, next) => {
  try { const f = await db(req, async (c, me) => { await T.pub(c, me, req.params.id); return T.fileOf(c, req.params.id, req.params.file, ['open', 'recount']); }); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});

// ------------------------------------------------------------------ ใบเสนอราคาและคำสั่งซื้อ
router.post('/quotes', write((c, me, req, b) => S.quote(c, me, b), 201));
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
act('/deliveries/:d/receive', async (c, s, req, b, a, me) => { const id = await S.receive(c, s, req.params.d, 'buyer', b, a); await S.attach(c, s, 'receive', id, b.file_ids, [me]); });
act('/changes', async (c, s, req, b, a, me) => { const id = await S.change(c, s, 'buyer', b, a); await S.attach(c, s, 'change', id, b.file_ids, [me]); });
for (const v of ['accept', 'decline', 'withdraw', 'escalate']) act(`/changes/:h/${v}`, (c, s, req, b, a) => S.answer(c, s, 'buyer', req.params.h, v, b, a));
act('/payments', async (c, s, req, b, a, me) => { const id = await S.pay(c, s, 'buyer', { ...b, kind: 'pay' }, a); await S.attach(c, s, 'payment', id, b.file_ids, [me]); });
for (const v of ['confirm', 'reject']) act(`/payments/:p/${v}`, (c, s, req, b, a) => S.decidePay(c, s, 'buyer', req.params.p, v === 'confirm', b, a));
act('/recalls/:k/:line', (c, s, req, b, a, me) => Q.ack(c, me, req.params.k, req.params.line, b));
act('/tail-answer', (c, s, req, b, a) => T.answer(c, s, b, a));
act('/transport-job', (c, s, req, b) => S.truck(c, s, 'buyer', TJ.requesterOf(req), b));
router.get('/orders/:id/files/:file', async (req, res, next) => {
  try { const f = await db(req, async (c, me) => S.fileOf(c, await saleOf(c, me, req.params.id), req.params.file)); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});
module.exports = router;
