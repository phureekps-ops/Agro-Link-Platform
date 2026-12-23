const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const M = require('../lib/marketCore');
const F = require('../lib/marketFuel');
const { needOwner, read, write, branchOf } = require('../lib/marketSession');

/**
 * เชื้อเพลิง ช่วง 10 (grant_market_fuel_mk10.sql) · ฝั่งร้าน mount ที่ /market-seller (ผ่าน marketStaff.gate แล้ว)
 *   GET /fuel                                 ชนิด เอกสาร และป้ายราคาทุกสาขา
 *   POST /fuel/permits { branch_id, type_codes, doc_kind, doc_no, issuer, scope, valid_until, file_id } · POST /fuel/permits/:id/withdraw   (เจ้าของร้าน)
 *   POST /fuel/prices { branch_id, ends_at, prices: [{ product_id, unit_price }] }   เจ้าของใช้ทันที ผู้จัดการรออนุมัติ
 *   การจ่ายจริงใช้ POST /orders/:id/send และขอราคาใหม่ใช้ POST /orders/:id/fuel-price (routes/marketSales.js)
 * admin (/admin/market/fuel): GET /?tab=asked|approved|expiring|other&q= · POST /permits/:id/approve { type_codes?, note } | reject | suspend | resume · PUT /types/:code { active, price_hours, max_qty }
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);
const { str } = M;
const board = async (c, me, x) => { const r = await F.board(c, me, x); return { ...r, permits: r.permits.map((p) => ({ ...p, province: TH_PROVINCE_NAME[p.province_code] })) }; };
router.get('/fuel', read((c, me, x) => board(c, me, x)));
router.post('/fuel/permits', write(async (c, me, x, req, b) => { needOwner(req); await F.askPermit(c, me, await branchOf(c, me, x, b.branch_id), b, x.actor); return board(c, me, x); }, 201));
router.post('/fuel/permits/:id/withdraw', write(async (c, me, x, req) => { needOwner(req); await F.withdrawPermit(c, me, req.params.id, x.actor); return board(c, me, x); }));
router.post('/fuel/prices', write(async (c, me, x, req, b) => { await F.setPrices(c, me, await branchOf(c, me, x, b.branch_id), b, x, Boolean(req.actingStaff)); return board(c, me, x); }));

const admin = express.Router(); admin.use(requireAuth, requirePlatform);
const by = (req) => (req.admin ? req.admin.displayName || req.admin.email : 'platform');
const list = async (c, req) => { const r = await F.teamList(c, str(req.query.tab) || 'asked', str(req.query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'), Math.min(Math.max(Number.parseInt(req.query.page, 10) || 1, 1), 1000)); return { ...r, permits: r.permits.map((p) => ({ ...p, province: TH_PROVINCE_NAME[p.province_code] })) }; };
const save = (fn) => wrap((req) => withSessionContext('platform', req.subject.subjectId, (c) => txn(c, async () => { await fn(c, req, req.body || {}); await logAccess(c, 'write', 'market', null); return list(c, req); })));
admin.get('/', wrap((req) => withSessionContext('platform', req.subject.subjectId, (c) => list(c, req))));
for (const act of Object.keys(F.MOVE)) admin.post(`/permits/:id/${act}`, save((c, req, b) => F.decidePermit(c, req.params.id, act, b, by(req))));
admin.put('/types/:code', save((c, req, b) => F.saveType(c, req.params.code, b, by(req))));
module.exports = { router, admin };
