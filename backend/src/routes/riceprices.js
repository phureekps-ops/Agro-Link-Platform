const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const PI = require('../lib/priceIntel');
const { loadMe } = require('./ricetrade');

const router = express.Router();

/**
 * ระบบจัดซื้อ F4 (db/grant_price_intelligence_f4.sql) — ข้อมูลราคาตลาดสำหรับสมาชิกที่ผ่าน KYB · mount ที่ /ricetrade
 *
 *   GET /prices?commodity_id=&province=&grade=&days=90&months=12   ค่าสรุปรายชนิดราคา (ส่งถึง / หน้าแหล่ง) + แนวโน้มรายเดือน + ราคาอ้างอิงภายนอก
 *   GET /prices/overview?days=90                                  ทุกสินค้า: ช่วงล่าสุดเทียบช่วงก่อนหน้า
 * ค่าที่มีแหล่งข้อมูลไม่ถึง 3 องค์กรจะถูกซ่อน (suppressed) — ดูกติกาใน lib/priceIntel.js
 */
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const intIn = (v, d, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : d; };
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());

async function gate(c, me) {
  const m = await loadMe(c, me);
  if (!m.kyb_verified) { const e = new Error('kyb_not_verified'); e.status = 403; e.body = { error: 'kyb_not_verified' }; throw e; }
}
const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) {
    if (err && Number.isInteger(err.status) && err.body && err.body.error) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};

router.get('/prices', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const cid = str(req.query.commodity_id);
  if (!UUID_RE.test(cid)) return res.status(400).json({ error: 'commodity_not_found' });
  const province = str(req.query.province) || null;
  const grade = str(req.query.grade) || null;
  if ((province && province.length > 100) || (grade && grade.length > 80)) return res.status(400).json({ error: 'invalid_filter' });
  const out = await db(req, async (c) => {
    await gate(c, me);
    const com = (await c.query('SELECT commodity_id, code, name_th, domain FROM procurement.commodity WHERE commodity_id = $1', [cid])).rows[0];
    if (!com) { const e = new Error('x'); e.status = 400; e.body = { error: 'commodity_not_found' }; throw e; }
    const s = await PI.summary(c, {
      commodityId: cid, province, grade, days: intIn(req.query.days, 90, 7, 730), months: intIn(req.query.months, 12, 3, 36),
    });
    await logAccess(c, 'read', 'procurement.price_intelligence', cid);
    return { commodity: com, province, grade, ...s };
  });
  return res.json(out);
}));

router.get('/prices/overview', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    await gate(c, me);
    return PI.overview(c, { days: intIn(req.query.days, 90, 7, 365) });
  });
  return res.json(out);
}));

module.exports = router;
