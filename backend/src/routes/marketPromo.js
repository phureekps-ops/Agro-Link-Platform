const express = require('express');

const { requireAuth, requireOrganization } = require('../middleware/auth');
const { needOwner, read, write, branchOf } = require('../lib/marketSession');
const P = require('../lib/stallPromo');

/**
 * ร้านค้า: คูปอง ส่งฟรีเมื่อซื้อครบ และลดราคาตามเวลา (lib/stallPromo.js · grant_market_smart_stall_ss4.sql) · mount ที่ /market-seller (ผ่าน marketStaff.gate แล้ว)
 *   GET  /promo (พนักงานดูได้)
 *   เจ้าของร้านเท่านั้น  POST /promo/coupons { code, name, kind: amount | percent, value, max_off?, min_goods, audience: all | follow | past | code, quota, per_buyer, starts_on?, ends_on, branch_id? } · /promo/coupons/:id/close
 *                      PUT /promo/free { branch_id, min_goods, max_ship, provinces } หรือ { branch_id, active: false }
 *                      POST /promo/downs { product_id, branch_id, steps: [{ at: 'HH:MM', price }], floor_price, starts_on?, ends_on?, show_next?, sure: true } · /promo/downs/:id/close
 * ส่วนลดทุกบาทเป็นของร้าน AgroLink ไม่ออกเงินแทนและไม่ถือเงิน
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);
const own = (fn) => write(async (c, me, x, req, b) => { needOwner(req); await fn(c, me, x, b, req); return P.board(c, me, x); });

router.get('/promo', read((c, me, x) => P.board(c, me, x)));
router.post('/promo/coupons', own(async (c, me, x, b) => P.addCoupon(c, me, x, b, b.branch_id ? await branchOf(c, me, x, b.branch_id) : null)));
router.post('/promo/coupons/:id/close', own((c, me, x, b, req) => P.closeCoupon(c, me, x, req.params.id)));
router.put('/promo/free', own(async (c, me, x, b) => P.saveFree(c, me, x, b, await branchOf(c, me, x, b.branch_id))));
router.post('/promo/downs', own(async (c, me, x, b) => P.addDown(c, me, x, b, await branchOf(c, me, x, b.branch_id))));
router.post('/promo/downs/:id/close', own((c, me, x, b, req) => P.closeDown(c, me, x, req.params.id)));

module.exports = router;
