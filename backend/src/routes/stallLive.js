const express = require('express');

const { withServiceRole } = require('../db/pool');
const { wrap } = require('../lib/logisticsCommon');
const LV = require('../lib/stallLive');

/** AgroLink Live (lib/stallLive.js) · mount ที่ /stall-live · เปิดดูได้ทุกคน · GET / แผงที่กำลัง Live และรอบถัดไป · GET /:slug Live ของแผงหนึ่ง */
const router = express.Router();
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.get('/', wrap(() => withServiceRole((c) => LV.list(c))));
router.get('/:slug', wrap((req) => withServiceRole((c) => LV.ofSlug(c, req.params.slug))));
module.exports = router;
