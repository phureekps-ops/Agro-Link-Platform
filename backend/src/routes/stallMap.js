const express = require('express');

const { withServiceRole } = require('../db/pool');
const { wrap } = require('../lib/logisticsCommon');
const MP = require('../lib/stallMap');

/** แผนที่ตลาด (lib/stallMap.js) · mount ที่ /stall-map · เปิดดูได้ทุกคน ราคาทั่วไปเท่านั้น · GET / ตลาดทั้งหมด · GET /market?p=จังหวัด&m=ชื่อตลาด&q=ของที่หา */
const router = express.Router();
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.get('/', wrap(() => withServiceRole((c) => MP.markets(c))));
router.get('/market', wrap((req) => withServiceRole((c) => MP.market(c, req.query))));
module.exports = router;
