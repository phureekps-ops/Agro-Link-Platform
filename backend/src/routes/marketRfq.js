const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const objectStorage = require('../lib/storage');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const L = require('../lib/marketLoad');
const R = require('../lib/marketRfq');
const BU = require('./marketBuyer');
const { needOwner, db, read, write, branchOf } = require('../lib/marketSession');

/**
 * ขอราคา รวมซื้อ และค่าส่งเหมาเที่ยว ช่วง 6 (grant_market_build_mk6.sql · lib/marketRfq.js · lib/marketLoad.js)
 *   ผู้ซื้อ (/market): GET /rfqs · /rfqs/:id · POST /rfqs { kind, title, category_code, sites, lines, close_at, collect_until, need_by, pay_when, note, file_ids }
 *        POST /rfqs/:id/extend { close_at } | cancel { reason } | award { lines: [{ line_id, bid_id }], reason } | orders (ออกใบสั่ง กดซ้ำได้)
 *        รวมซื้อ: /rfqs/:id/join { site_id, lines } (สมาชิก) · /share { site_id, name, lines } · /lock · /shares/:a { paid, given_qty } (สหกรณ์)
 *   ร้าน (/market-seller): GET /rfqs?tab=open|mine · /rfqs/:id · POST /rfqs/:id/bid · /rfqs/:id/withdraw (เจ้าของร้านและผู้จัดการสาขา)
 *        ค่าส่งเหมาเที่ยว: GET /ship-rates · PUT /ship-rates { branch_id, vehicle_class, crane, max_tons, base_price, incl_km, per_km, max_km, active }
 *   ทีมงาน (/admin/market/rfqs): GET / · GET /:id (ข้อเสนอเห็นหลังปิดรับ) · POST /:id/cancel { reason }
 */
const { fail, str, text, isUuid } = M;
const sendTo = (res, next, run) => run().then(async (f) => S.sendFile(res, f, await objectStorage.readFile(f.storage_path))).catch((e) => (e && e.body ? res.status(e.status).json(e.body) : next(e)));

// ------------------------------------------------------------------ ผู้ซื้อ
const buyer = express.Router(); buyer.use(requireAuth);
buyer.get('/rfqs', BU.read(async (c, me) => ({ rfqs: await R.listBuyer(c, me), can_pool: await R.poolable(c, me), pools: me.type === 'farmer' ? (await c.query(`SELECT count(*)::int AS n FROM market.rfq q WHERE q.status = 'collecting' AND q.collect_until > now() AND ${R.MEMBER.replace(/\$2/g, '$1')}`, [me.id])).rows[0].n : 0 })));
buyer.get('/rfqs/:id', BU.read((c, me, req) => R.buyerView(c, me, req.params.id)));
buyer.post('/rfqs', BU.write(async (c, me, req, b) => R.buyerView(c, me, await R.create(c, me, b)), 201));
buyer.post('/rfqs/:id/join', BU.write(async (c, me, req, b) => { await R.join(c, me, req.params.id, b); return R.buyerView(c, me, req.params.id); }));
const act = (path, fn) => buyer.post(`/rfqs/:id${path}`, BU.write(async (c, me, req, b) => { const q = await R.forBuyer(c, req.params.id, me); const x = await fn(c, q, b, S.buyerActor(me), me, req); return { ...(await R.buyerView(c, me, q.rfq_id)), ...(x || {}) }; }));
act('/share', (c, q, b, a) => R.putShare(c, q, b, a));
act('/lock', async (c, q, b, a) => { if (R.stage(q) !== 'collecting') fail(409, 'collect_closed'); await R.lockPool(c, q, a); });
act('/extend', (c, q, b, a) => R.extend(c, q, b, a));
act('/cancel', (c, q, b, a) => R.cancel(c, q, text(b.reason, 'reason', 3, 300), a));
act('/award', (c, q, b, a) => R.award(c, q, b, a));
act('/orders', async (c, q, b, a, me) => { const r = await R.issue(c, q, me, a); return { made: r.made, waiting: r.waiting }; });
act('/shares/:a', (c, q, b, a, me, req) => R.settleShare(c, q, req.params.a, b, a));
buyer.get('/rfqs/:id/files/:file', (req, res, next) => sendTo(res, next, () => BU.db(req, async (c, me) => { const v = await R.buyerView(c, me, req.params.id); return R.fileOf(c, [...v.file_ids, ...(v.bids || []).flatMap((z) => z.file_ids)], req.params.file); })));

// ------------------------------------------------------------------ ร้าน
const seller = express.Router(); seller.use(requireAuth, requireOrganization);
const see = (req, x) => ({ ...x, canPrice: Boolean(req.resolvedStaff && req.resolvedStaff.roleCode === 'market.manager') });
seller.get('/rfqs', read(async (c, me, x, req) => ({ rfqs: await R.listSeller(c, me, x, str(req.query.tab)) })));
seller.get('/rfqs/:id', read(async (c, me, x, req) => R.sellerView(c, await R.forSeller(c, req.params.id, me, x), me, see(req, x))));
seller.post('/rfqs/:id/bid', write(async (c, me, x, req, b) => { const q = await R.forSeller(c, req.params.id, me, x, true); const own = req.actingStaff ? { type: 'organization_member', id: req.actingStaff.memberId } : { type: 'organization', id: me }; await R.bid(c, q, me, x, b, await R.readFiles(c, b.file_ids, own)); return R.sellerView(c, q, me, see(req, x)); }));
seller.post('/rfqs/:id/withdraw', write(async (c, me, x, req) => { const q = await R.forSeller(c, req.params.id, me, x, true); await R.withdraw(c, q, me, x); return R.sellerView(c, q, me, see(req, x)); }));
seller.get('/rfqs/:id/files/:file', (req, res, next) => sendTo(res, next, () => db(req, async (c, me, x) => { const q = await R.forSeller(c, req.params.id, me, x); return R.fileOf(c, [...q.file_ids, ...(await R.bidsOf(c, q.rfq_id, 'z.org_id = $2', [me])).flatMap((z) => z.file_ids)], req.params.file); })));
const rateList = async (c, me, x) => { const out = []; for (const b of (await c.query(`SELECT branch_id, name FROM market.branch WHERE org_id = $1 AND status <> 'closed' AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[])) ORDER BY branch_code`, [me, x.branches])).rows) out.push({ ...b, rates: await L.rates(c, b.branch_id, true) }); return { branches: out }; }; // eslint-disable-line no-await-in-loop
seller.get('/ship-rates', read((c, me, x) => rateList(c, me, x)));
seller.put('/ship-rates', write(async (c, me, x, req, b) => { needOwner(req); const br = await branchOf(c, me, x, b.branch_id); await L.saveRate(c, br.branch_id, b); await M.log(c, { org: me, branch: br.branch_id, subject: 'branch', id: br.branch_id, action: 'ship_rate', detail: { name: br.name }, actor: x.actor }); return rateList(c, me, x); }));

// ------------------------------------------------------------------ ทีมงาน
const admin = express.Router(); admin.use(requireAuth, requirePlatform);
const by = (req) => `team:${req.admin ? req.admin.displayName || req.admin.email : 'platform'}`;
const team = (fn, tx) => wrap((req) => withSessionContext('platform', req.subject.subjectId, (c) => (tx ? txn(c, () => fn(c, req, req.body || {})) : fn(c, req))));
const ST = { live: `q.status IN ('collecting', 'open', 'closed', 'awarded')`, done: `q.status IN ('ordered', 'cancelled')` };
admin.get('/', team(async (c, req) => ({ rfqs: (await c.query(`SELECT ${R.HEAD}, ${R.DIGEST}, (SELECT count(*)::int FROM market.rfq_bid z WHERE z.rfq_id = q.rfq_id AND z.status = 'active') AS bids, (SELECT count(*)::int FROM market.sale s WHERE s.rfq_id = q.rfq_id) AS orders FROM market.rfq q JOIN market.category k USING (category_code) WHERE ${ST[str(req.query.state)] || ST.live} ORDER BY q.created_at DESC LIMIT 200`)).rows.map(R.outRow) })));
const one = async (c, id) => { const q = isUuid(id) ? (await c.query('SELECT * FROM market.rfq WHERE rfq_id = $1', [id])).rows[0] : null; if (!q) fail(404, 'rfq_not_found'); await logAccess(c, 'read', 'market.rfq', id); return R.buyerView(c, { type: q.buyer_type, id: q.buyer_id }, id); };
admin.get('/:id', team(async (c, req) => { const v = await one(c, req.params.id); const open = ['closed', 'awarded', 'ordered'].includes(v.stage); return { ...v, can: { cancel: v.can.cancel }, allocs: undefined, history: open ? (await R.bidsOf(c, v.rfq_id, 'true')).map((z) => ({ seller: z.seller, version: z.version, status: z.status, created_at: z.created_at, total: L.cents(z.lines.reduce((n, l) => n + l.amount, 0) + Object.values(z.ship).reduce((n, f) => n + f, 0)) })) : [] }; }));
admin.post('/:id/cancel', team(async (c, req, b) => { const q = isUuid(req.params.id) ? (await c.query('SELECT * FROM market.rfq WHERE rfq_id = $1 FOR UPDATE', [req.params.id])).rows[0] : null; if (!q) fail(404, 'rfq_not_found'); await R.cancel(c, q, text(b.reason, 'reason', 5, 300), by(req)); await logAccess(c, 'write', 'market.rfq', q.rfq_id); return { ok: true }; }, true));
module.exports = { buyer, seller, admin };
