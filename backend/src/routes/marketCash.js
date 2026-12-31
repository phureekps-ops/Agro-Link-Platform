const express = require('express');

const { requireAuth, requireOrganization } = require('../middleware/auth');
const M = require('../lib/marketCore');
const C = require('../lib/storeMoney');
const objectStorage = require('../lib/storage');
const S = require('../lib/marketSale');
const { needOwner, db, read, write } = require('../lib/marketSession');

/**
 * ร้านค้า: ตรวจเงินเข้า (lib/storeMoney.js · grant_market_store_cs4.sql) · mount ที่ /market-seller (ผ่าน marketStaff.gate แล้ว)
 *   เจ้าของร้าน     GET /cash · /cash/days?from=&to= · /cash/days.xlsx · /cash/template.xlsx · /cash/files/:sale/:file · PUT /cash/rule { match_only }
 *                  POST /cash/receipts { received_on, received_at?, amount, bank_ref, payer?, account? } · /cash/import { file_base64, account? }
 *                  POST /cash/match { payment_id, receipt_id, sure? } · /cash/receipts/:id/sale { sale_no } · /void { reason } · /cash/claims/:id { found, receipt_id | reason }
 *   เจ้าของร้านและผู้จัดการสาขา  GET /cash/outs · POST /cash/outs { receipt_id, amount, pay_to, reason, request_id } · /cash/outs/:id/decide { ok, reason? } · /cash/outs/:id/paid { out_ref, out_on }
 * เงินโอนออกจากบัญชีของร้านเองทุกครั้ง ระบบบันทึกเท่านั้น
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);
const { fail, isUuid } = M; const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const oops = (e, res, next) => (e && e.body && Number.isInteger(e.status) ? res.status(e.status).json(e.body) : next(e));
const own = (fn) => write(async (c, me, x, req, b) => { needOwner(req); const r = await fn(c, me, x, req, b); return { ...(await C.board(c, me, x)), done: r === undefined ? null : r }; });
const boss = (req) => { if (req.actingStaff && req.actingStaff.roleCode !== 'market.manager') fail(403, 'staff_permission_denied'); };

router.get('/cash', read((c, me, x, req) => { needOwner(req); return C.board(c, me, x); }));
router.get('/cash/days', read((c, me, x, req) => { needOwner(req); return C.days(c, me, req.query); }));
router.get('/cash/days.xlsx', async (req, res, next) => { try { needOwner(req); const f = await db(req, (c, me) => C.daysFile(c, me, req.query)); return res.set({ 'Content-Type': XLSX, 'Content-Disposition': 'attachment; filename="agrolink-cash.xlsx"' }).send(f); } catch (e) { return oops(e, res, next); } });
router.get('/cash/template.xlsx', (req, res, next) => { try { needOwner(req); return res.set({ 'Content-Type': XLSX, 'Content-Disposition': 'attachment; filename="agrolink-money-in.xlsx"' }).send(C.template()); } catch (e) { return oops(e, res, next); } });
router.put('/cash/rule', own((c, me, x, req, b) => C.setRule(c, me, x, b)));
router.post('/cash/receipts', own((c, me, x, req, b) => C.addReceipt(c, me, x, b)));
router.post('/cash/import', own((c, me, x, req, b) => C.importFile(c, me, x, b)));
router.post('/cash/match', own((c, me, x, req, b) => C.match(c, me, x, b)));
router.post('/cash/receipts/:id/sale', own((c, me, x, req, b) => C.toSale(c, me, x, req.params.id, b)));
router.post('/cash/receipts/:id/void', own((c, me, x, req, b) => C.voidReceipt(c, me, x, req.params.id, b)));
router.post('/cash/claims/:id', own((c, me, x, req, b) => C.answerClaim(c, me, x, req.params.id, b)));
router.get('/cash/files/:sale/:file', async (req, res, next) => {
  try { needOwner(req); const f = await db(req, async (c, me) => { const s = isUuid(req.params.sale) ? (await c.query('SELECT * FROM market.sale WHERE sale_id = $1 AND seller_org_id = $2', [req.params.sale, me])).rows[0] : null; if (!s) fail(404, 'order_not_found'); return S.fileOf(c, s, req.params.file); }); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return oops(e, res, next); }
});
router.get('/cash/outs', read((c, me, x, req) => { boss(req); return C.outs(c, me, x); }));
const out = (path, fn) => router.post(`/cash/outs${path}`, write(async (c, me, x, req, b) => { boss(req); await fn(c, me, x, req, b); return C.outs(c, me, x); }));
out('', (c, me, x, req, b) => C.askOut(c, me, x, b.receipt_id, b));
out('/:id/decide', (c, me, x, req, b) => C.decideOut(c, me, x, req.params.id, b));
out('/:id/paid', (c, me, x, req, b) => C.paidOut(c, me, x, req.params.id, b));

module.exports = router;
