const express = require('express');

const { withServiceRole } = require('../db/pool');
const { wrap } = require('../lib/logisticsCommon');
const ST = require('../lib/store');

/** ลิงก์ร้านสมาชิกและห้องเย็นที่ร้านโพสต์ในกลุ่ม LINE (lib/store.js) · mount ที่ /store · GET /:slug?i=<ลิงก์เชิญ> เปิดดูได้ทุกคน ไม่มีราคาหรือสินค้าของร้านส่วนตัว */
const router = express.Router();
router.get('/:slug', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, wrap((req) => withServiceRole((c) => ST.page(c, req.params.slug, req.query.i))));
require('./liveShow').viewer(router);
module.exports = router;
