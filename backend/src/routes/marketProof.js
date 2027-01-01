const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const M = require('../lib/marketCore');
const PF = require('../lib/productProof');
const { needOwner, read, write } = require('../lib/marketSession');

/**
 * ตรารับรองและที่มาของสินค้า (lib/productProof.js · db/grant_market_healthy_hp1.sql) · ฝั่งร้าน mount ที่ /market-seller (ผ่าน marketStaff.gate แล้ว) เจ้าของร้านเท่านั้น
 *   GET /proofs                          ชนิดหลักฐาน รายการที่ส่ง และสินค้าอาหารสดของร้านพร้อมคำที่ยังไม่มีหลักฐานรองรับ
 *   POST /proofs { kind, product_ids, issuer, doc_no, scope, tested_on?, valid_until?, lot_id?, file_ids } · POST /proofs/:id/withdraw
 *   PUT /products/:id/origin { maker, subdistrict, district, local, story }   maker ว่าง = ลบ
 * admin (/admin/market/proofs): GET /?tab=pending|live|soon|other&q= · POST /:id/approve|reject|revoke { note } · PUT /setting { open } · PUT /areas { district, open }
 *   ไฟล์หลักฐานเปิดผ่าน GET /storage/:id (เจ้าของไฟล์และทีมงานที่มีหน้าที่เท่านั้น)
 */
const router = express.Router(); router.use(requireAuth, requireOrganization);
router.get('/proofs', read(async (c, me, x, req) => { needOwner(req); return PF.forSeller(c, me); }));
router.post('/proofs', write(async (c, me, x, req, b) => { needOwner(req); await PF.submit(c, me, b, x.actor); return PF.forSeller(c, me); }, 201));
router.post('/proofs/:id/withdraw', write(async (c, me, x, req) => { needOwner(req); await PF.withdraw(c, me, req.params.id, x.actor); return PF.forSeller(c, me); }));
router.put('/products/:id/origin', write(async (c, me, x, req, b) => { needOwner(req); await PF.saveOrigin(c, me, req.params.id, b, x.actor); return PF.forSeller(c, me); }));

const admin = express.Router(); admin.use(requireAuth, requirePlatform); const { str } = M;
const by = (req) => (req.admin ? req.admin.displayName || req.admin.email : 'platform');
const list = (c, req) => PF.teamView(c, str(req.query.tab) || 'pending', str(req.query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'));
const save = (fn) => wrap((req) => withSessionContext('platform', req.subject.subjectId, (c) => txn(c, async () => { await fn(c, req, req.body || {}); await logAccess(c, 'write', 'market.proof', null); return list(c, req); })));
admin.get('/', wrap((req) => withSessionContext('platform', req.subject.subjectId, (c) => list(c, req))));
admin.put('/setting', save((c, req, b) => PF.setOpen(c, b.open, by(req))));
admin.put('/areas', save((c, req, b) => PF.setArea(c, b.district, b.open, by(req))));
for (const act of Object.keys(PF.MOVE)) admin.post(`/:id/${act}`, save((c, req, b) => PF.decide(c, req.params.id, act, b, by(req))));
module.exports = { router, admin };
