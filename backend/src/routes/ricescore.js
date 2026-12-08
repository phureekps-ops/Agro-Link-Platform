const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const { loadMe, need, txn } = require('./ricetrade');
const CS = require('../lib/carrierScore');
const TT = require('../lib/tripTracking');

/**
 * ระบบขนส่งกลาง L4 (db/grant_logistics_l4.sql) — คะแนนผู้ขนส่ง · mount ที่ /ricetrade
 *
 *   GET  /transport/trips/:id/rating            คะแนนที่ท่านให้เที่ยวนี้ + ให้คะแนนได้หรือไม่ (ผู้จ่ายค่าขนส่ง / ผู้รับสินค้า)
 *   POST /transport/trips/:id/rating            { stars 1–5, tags[], comment? } — เที่ยวที่ถึงปลายทางแล้ว · แก้ได้ภายใน 30 วัน
 *   GET  /transport/scorecard/me                ผู้ขนส่ง: คะแนนของตน + องค์ประกอบ + ความเห็นล่าสุด + เที่ยวที่มีปัญหา
 *   POST /transport/ratings/:id/reply           ผู้ขนส่ง: ตอบความเห็น { reply }
 * คะแนนรวม/เกรดของผู้ขนส่งแสดงในตารางข้อเสนอและรายชื่อเชิญ (routes/ricetransport.js) · ทีมงาน: /admin/carrier-scorecards
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (status, error, extra) => { throw TT.httpErr(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) {
    if (err && Number.isInteger(err.status) && err.body && err.body.error) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const EDIT_DAYS = 30;

/** ผู้ให้คะแนน: ผู้จ่ายค่าขนส่ง (shipper) หรือผู้รับสินค้า (เจ้าของจุดรับ/ผู้ซื้อของใบสั่งซื้อ ที่ไม่ใช่ผู้จ่าย) */
function raterRole(x, me) {
  const r = TT.rolesOf(x, me);
  if (r.shipper) return 'shipper';
  if (r.dock || r.buyer) return 'receiver';
  return null;
}
async function tripFor(c, me, id) {
  if (!UUID_RE.test(String(id || ''))) fail(404, 'trip_not_found');
  const x = await TT.loadTrip(c, id);
  if (!x || x.status === 'cancelled' || x.order_status !== 'awarded') fail(404, 'trip_not_found');
  const role = raterRole(x, me);
  if (!role) fail(404, 'trip_not_found');
  return { x, role };
}
const RATING_COLS = 'rating_id, trip_id, rater_role, stars, tags, comment, carrier_reply, replied_at, created_at, updated_at';

router.get('/transport/trips/:id/rating', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const { x, role } = await tripFor(c, me, req.params.id);
    const mine = (await c.query(`SELECT ${RATING_COLS} FROM procurement.transport_trip_rating WHERE trip_id = $1 AND rater_org_id = $2`, [x.trip_id, me])).rows[0] || null;
    const editable = !mine || Date.now() - new Date(mine.created_at).getTime() <= EDIT_DAYS * 864e5;
    return { trip_id: x.trip_id, order_no: x.order_no, trip_seq: x.trip_seq, carrier_name: x.carrier_name, role, can_rate: x.status === 'arrived' && editable,
      status: x.status, mine, tags: CS.TAGS };
  });
  res.json(out);
}));

router.post('/transport/trips/:id/rating', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const stars = Number(b.stars);
  const tags = Array.isArray(b.tags) ? [...new Set(b.tags.map(String))] : [];
  const comment = str(b.comment) || null;
  if (!(Number.isInteger(stars) && stars >= 1 && stars <= 5)) fail(400, 'invalid_stars');
  if (!tags.every((t) => CS.TAGS.includes(t))) fail(400, 'invalid_tags');
  if (comment && comment.length > 500) fail(400, 'invalid_comment');
  if (stars <= 2 && !comment && !tags.length) fail(400, 'rating_reason_required'); // คะแนนต่ำต้องบอกเหตุผล (ผู้ขนส่งจะได้ปรับปรุง/ตอบกลับได้)
  const out = await db(req, async (c) => txn(c, async () => {
    const { x, role } = await tripFor(c, me, req.params.id);
    if (x.status !== 'arrived') fail(409, 'trip_not_arrived', { status: x.status });
    const old = (await c.query('SELECT rating_id, created_at FROM procurement.transport_trip_rating WHERE trip_id = $1 AND rater_org_id = $2 FOR UPDATE', [x.trip_id, me])).rows[0];
    if (old && Date.now() - new Date(old.created_at).getTime() > EDIT_DAYS * 864e5) fail(409, 'rating_locked', { days: EDIT_DAYS });
    const row = old
      ? (await c.query(`UPDATE procurement.transport_trip_rating SET stars = $2, tags = $3, comment = $4, updated_at = now() WHERE rating_id = $1 RETURNING ${RATING_COLS}`,
        [old.rating_id, stars, tags, comment])).rows[0]
      : (await c.query(
        `INSERT INTO procurement.transport_trip_rating (trip_id, carrier_org_id, rater_org_id, rater_role, stars, tags, comment)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${RATING_COLS}`, [x.trip_id, x.carrier_org_id, me, role, stars, tags, comment],
      )).rows[0];
    await logAccess(c, 'write', 'procurement.transport_trip_rating', row.rating_id);
    return { ...row, updated: !!old };
  }));
  res.status(out.updated ? 200 : 201).json(out);
}));

router.get('/transport/scorecard/me', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'carrier');
    const card = (await CS.scorecards(c, [me])).get(me);
    const ratings = (await c.query(
      `SELECT r.rating_id, r.rater_role, r.stars, r.tags, r.comment, r.carrier_reply, r.replied_at, r.created_at, t.order_no, x.trip_seq
         FROM procurement.transport_trip_rating r JOIN procurement.transport_trip x ON x.trip_id = r.trip_id
         JOIN procurement.transport_order t ON t.order_id = x.order_id
        WHERE r.carrier_org_id = $1 ORDER BY r.created_at DESC LIMIT 50`, [me],
    )).rows;
    // เที่ยวที่ทำให้คะแนนลด (ย้อนหลังตามช่วงคะแนน)
    const issues = (await c.query(
      `SELECT * FROM (
         SELECT 'no_show' AS kind, t.order_no, x.trip_seq, b.slot_start AS at, NULL::numeric AS value FROM procurement.dock_booking b
           JOIN procurement.transport_trip x ON x.trip_id = b.trip_id JOIN procurement.transport_order t ON t.order_id = x.order_id
          WHERE t.carrier_org_id = $1 AND b.status = 'no_show' AND t.awarded_at >= now() - make_interval(days => $2)
         UNION ALL
         SELECT 'late_dock', t.order_no, x.trip_seq, b.checked_in_at, round(extract(epoch FROM (b.checked_in_at - b.slot_end)) / 60) FROM procurement.dock_booking b
           JOIN procurement.transport_trip x ON x.trip_id = b.trip_id JOIN procurement.transport_order t ON t.order_id = x.order_id
          WHERE t.carrier_org_id = $1 AND b.status IN ('checked_in', 'completed') AND b.checked_in_at > b.slot_end AND t.awarded_at >= now() - make_interval(days => $2)
         UNION ALL
         SELECT 'late_pickup', t.order_no, x.trip_seq, x.departed_at, (x.departed_at AT TIME ZONE 'Asia/Bangkok')::date - t.pickup_to
           FROM procurement.transport_trip x JOIN procurement.transport_order t ON t.order_id = x.order_id
          WHERE t.carrier_org_id = $1 AND t.status = 'awarded' AND x.departed_at IS NOT NULL AND (x.departed_at AT TIME ZONE 'Asia/Bangkok')::date > t.pickup_to
            AND t.awarded_at >= now() - make_interval(days => $2)
         UNION ALL
         SELECT 'unassigned', t.order_no, x.trip_seq, t.pickup_to::timestamptz, NULL FROM procurement.transport_trip x JOIN procurement.transport_order t ON t.order_id = x.order_id
          WHERE t.carrier_org_id = $1 AND t.status = 'awarded' AND x.status = 'planned' AND t.pickup_to < (now() AT TIME ZONE 'Asia/Bangkok')::date
            AND t.awarded_at >= now() - make_interval(days => $2)
         UNION ALL
         SELECT 'shortage', t.order_no, x.trip_seq, d.delivered_on::timestamptz, d.weight_diff_percent FROM procurement.transport_trip x
           JOIN procurement.transport_order t ON t.order_id = x.order_id JOIN procurement.sourcing_delivery d ON d.delivery_id = x.delivery_id
          WHERE t.carrier_org_id = $1 AND d.weight_flag AND t.awarded_at >= now() - make_interval(days => $2)
            AND (SELECT net_kg FROM procurement.rice_weigh_ticket w WHERE w.delivery_id = d.delivery_id AND w.side = 'destination')
              < (SELECT net_kg FROM procurement.rice_weigh_ticket w WHERE w.delivery_id = d.delivery_id AND w.side = 'origin')
       ) i ORDER BY at DESC NULLS LAST LIMIT 50`, [me, CS.DAYS],
    )).rows;
    return { card, ratings, issues, weights: CS.WEIGHTS };
  });
  res.json(out);
}));

router.post('/transport/ratings/:id/reply', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const reply = str(req.body && req.body.reply);
  if (reply.length < 2 || reply.length > 500) fail(400, 'invalid_reply');
  if (!UUID_RE.test(str(req.params.id))) fail(404, 'rating_not_found');
  const out = await db(req, async (c) => txn(c, async () => {
    const r = (await c.query(
      `UPDATE procurement.transport_trip_rating SET carrier_reply = $3, replied_at = now() WHERE rating_id = $1 AND carrier_org_id = $2
       RETURNING rating_id, carrier_reply, replied_at`, [req.params.id, me, reply],
    )).rows[0];
    if (!r) fail(404, 'rating_not_found');
    await logAccess(c, 'write', 'procurement.transport_trip_rating', r.rating_id);
    return r;
  }));
  res.json(out);
}));

module.exports = router;
