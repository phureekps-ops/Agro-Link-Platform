const express = require('express');

const { withSessionContext, withServiceRole, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const Q = require('../lib/marketQuality');

/**
 * ทีมงาน: เกณฑ์ตรวจคุณภาพ ล็อตที่รออนุมัติแบบมีเงื่อนไข และเรียกคืนสินค้า ช่วง 3 (grant_market_fresh_mk3.sql) · mount ที่ /admin/market/quality · หน้าที่ market
 *   GET / · PUT /profiles/:category { checks, before_sale, note } = เกณฑ์รุ่นใหม่ · GET /lots?q= · POST /lots/:id/approve { note } · GET /lots/:id/trace
 *   POST /recalls { lot_id, reason, advice } · GET /recalls/:id · POST /recalls/:id/close { note, release } · /recalls/:id/items/:line/follow { note }
 * publicLot: GET /market-lot/:token — หน้าที่เปิดจาก QR บนกล่อง ไม่ต้องเข้าสู่ระบบ ไม่มีผู้ซื้อหรือราคา
 */
const router = express.Router(); router.use(requireAuth, requirePlatform);
const { fail, str, isUuid } = M;
const by = (req) => `team:${req.admin ? req.admin.displayName || req.admin.email : 'platform'}`;
const db = (req, fn, tx) => withSessionContext('platform', req.subject.subjectId, (c) => (tx ? txn(c, () => fn(c)) : fn(c)));
const read = (fn) => wrap((req) => db(req, (c) => fn(c, req)));
const save = (fn, code = 200) => wrap((req) => S.again(() => db(req, async (c) => { const r = await fn(c, req, req.body || {}); await logAccess(c, 'write', 'market', null); return r; }, true)), code);
const lotOf = async (c, id) => (isUuid(id) ? (await c.query('SELECT l.*, p.org_id, p.category_code, p.temp_min_c, p.temp_max_c FROM market.lot l JOIN market.product p USING (product_id) WHERE l.lot_id = $1 FOR UPDATE OF l', [id])).rows[0] : null) || fail(404, 'lot_not_found');
const LOTS = `SELECT l.lot_id, l.lot_no, p.name AS product, p.unit, o.org_name AS seller, b.name AS branch, l.on_hand::float8 AS on_hand, l.status, l.hold_by, l.hold_reason, l.updated_at FROM market.lot l JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = l.branch_id JOIN identity.organization o ON o.org_id = p.org_id`;
const overview = async (c) => ({
  categories: (await c.query(`SELECT k.category_code, k.name_th, q.revision, q.checks, COALESCE(q.before_sale, false) AS before_sale, q.note, q.created_by, q.created_at FROM market.category k LEFT JOIN market.qc_profile q ON q.category_code = k.category_code AND q.active ORDER BY (q.profile_id IS NULL), k.sort_order, k.name_th`)).rows,
  waiting: await Promise.all((await c.query(`${LOTS} WHERE l.status = 'hold' AND l.hold_by = 'qc' AND l.on_hand > 0 AND EXISTS (SELECT 1 FROM market.qc_result r WHERE r.lot_id = l.lot_id) ORDER BY l.updated_at DESC LIMIT 100`)).rows.map(async (l) => ({ ...l, results: (await Q.results(c, l.lot_id)).slice(0, 5) }))),
  recalls: await Q.recallList(c),
});
router.get('/', read(overview));
router.put('/profiles/:category', save(async (c, req, b) => { await Q.saveProfile(c, req.params.category, b, by(req)); return overview(c); }));
router.get('/lots', read(async (c, req) => { const q = str(req.query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'); return { lots: q.length < 2 ? [] : (await c.query(`${LOTS} WHERE l.lot_no ILIKE '%' || $1 || '%' OR p.name ILIKE '%' || $1 || '%' OR o.org_name ILIKE '%' || $1 || '%' ORDER BY l.updated_at DESC LIMIT 30`, [q])).rows }; }));
router.get('/lots/:id/trace', read(async (c, req) => { if (!isUuid(req.params.id)) fail(404, 'lot_not_found'); const t = await Q.trace(c, req.params.id); if (!t.lot) fail(404, 'lot_not_found'); await logAccess(c, 'read', 'market.lot', req.params.id); return { ...t, buyers: t.buyers.map(({ buyer_id: _b, ...z }) => z) }; }));
router.post('/lots/:id/approve', save(async (c, req, b) => { await Q.approve(c, await lotOf(c, req.params.id), b, by(req)); return overview(c); }));
router.post('/recalls', save(async (c, req, b) => Q.recallView(c, await Q.openRecall(c, await lotOf(c, b.lot_id), b, by(req))), 201));
router.get('/recalls/:id', read(async (c, req) => { const v = await Q.recallView(c, req.params.id); await logAccess(c, 'read', 'market.recall', v.recall_id); return v; }));
router.post('/recalls/:id/close', save(async (c, req, b) => { await Q.close(c, await Q.lockRecall(c, req.params.id), b, by(req)); return Q.recallView(c, req.params.id); }));
router.post('/recalls/:id/items/:line/follow', save(async (c, req, b) => { await Q.follow(c, await Q.lockRecall(c, req.params.id), req.params.line, b); return Q.recallView(c, req.params.id); }));

const publicLot = express.Router(); publicLot.get('/:token', wrap((req) => withServiceRole((c) => Q.publicLot(c, req.params.token))));
module.exports = { router, publicLot };
