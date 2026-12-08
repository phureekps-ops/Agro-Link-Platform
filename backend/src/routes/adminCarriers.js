const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const CS = require('../lib/carrierScore');

/**
 * ระบบขนส่งกลาง L4 — คะแนนผู้ขนส่ง (ทีมงาน) · mount ที่ /admin
 *   GET /admin/carrier-scorecards?days=180     ผู้ขนส่งที่ได้งานในช่วงนั้น: คะแนน/เกรด/องค์ประกอบ + ความเห็นคะแนนต่ำล่าสุด (≤ 2 ดาว)
 */
const router = express.Router();
router.use('/carrier-scorecards', requireAuth, requirePlatform);
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const intIn = (v, d, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : d; };

router.get('/carrier-scorecards', async (req, res, next) => {
  const days = intIn(req.query.days, CS.DAYS, 30, 730);
  try {
    const out = await db(req, async (c) => {
      const orgs = (await c.query(
        `SELECT o.org_id, o.org_name, count(DISTINCT t.order_id)::int AS orders, COALESCE(SUM(t.total_tons), 0) AS tons
           FROM procurement.transport_order t JOIN identity.organization o ON o.org_id = t.carrier_org_id
          WHERE t.status = 'awarded' AND t.awarded_at >= now() - make_interval(days => $1)
          GROUP BY o.org_id ORDER BY count(DISTINCT t.order_id) DESC LIMIT 300`, [days],
      )).rows;
      const cards = await CS.scorecards(c, orgs.map((o) => o.org_id), days);
      const low = (await c.query(
        `SELECT r.carrier_org_id, r.stars, r.tags, r.comment, r.carrier_reply, r.rater_role, r.created_at, t.order_no, x.trip_seq
           FROM procurement.transport_trip_rating r JOIN procurement.transport_trip x ON x.trip_id = r.trip_id
           JOIN procurement.transport_order t ON t.order_id = x.order_id
          WHERE r.stars <= 2 AND r.created_at >= now() - make_interval(days => $1) ORDER BY r.created_at DESC LIMIT 100`, [days],
      )).rows;
      await logAccess(c, 'read', 'procurement.transport_trip_rating', null);
      return { days, carriers: orgs.map((o) => ({ ...o, ...cards.get(o.org_id) })), low_ratings: low };
    });
    res.json(out);
  } catch (err) { next(err); }
});

module.exports = router;
