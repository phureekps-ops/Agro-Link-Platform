const express = require('express');

const { withServiceRole } = require('../db/pool');
const { wrap } = require('../lib/logisticsCommon');
const SS = require('../lib/smartStall');

/** หน้าร้านจาก QR ที่ติดแผง (lib/smartStall.js) · mount ที่ /stall · GET /:slug เปิดดูได้ทุกคน ราคาทั่วไปเท่านั้น */
const router = express.Router();
router.get('/:slug', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, wrap((req) => withServiceRole((c) => SS.page(c, req.params.slug))));
module.exports = router;
