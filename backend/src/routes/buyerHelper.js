const express = require('express');

const { requireAuth } = require('../middleware/auth');
const { wrap } = require('../lib/logisticsCommon');
const BU = require('./marketBuyer');
const H = require('../lib/buyerHelper');

/**
 * ผู้ช่วยหาของ (lib/buyerHelper.js · grant_queue_program_mh4.sql) · mount ที่ /market
 *   POST /helper/read { text } → { by: ai|rule, need } ไม่บันทึกข้อความ ผู้ซื้อตรวจก่อน
 *   POST /helper/compare { name, spec, qty, unit, province, need_by, cold, pickup, lat?, lng? } → ไม่เกิน 3 ทางเลือก และรายการที่ยังจัดอันดับไม่ได้พร้อมเหตุผล
 */
const router = express.Router(); router.use('/helper', requireAuth);
router.post('/helper/read', wrap((req) => H.understand((fn) => BU.db(req, fn, true), req.body || {})));
router.post('/helper/compare', BU.write((c, me, req, b) => H.compare(c, me, b)));
module.exports = router;
