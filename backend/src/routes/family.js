const express = require('express');

const { withSessionContext, withServiceRole, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const sms = require('../lib/sms');
const F = require('../lib/family');
const { fail } = require('../lib/marketCore');
const { db } = require('./marketBuyer');

/**
 * ดูแลคนที่บ้าน (AgroLink Longevity ช่วง 1 · lib/family.js)
 *   ผู้ซื้อ · mount ที่ /family   GET / · POST /recipients · PUT|DELETE /recipients/:id · POST /recipients/:id/ask ส่งรหัสให้ผู้รับ · POST /recipients/:id/code { code } · GET /recipients/:id/orders
 *                              POST /recipients/:id/diet { tags, agree } อาหารที่แพ้หรือไม่กิน (เพิ่ม = ส่งรหัสให้ผู้รับก่อน) · POST /recipients/:id/diet/code { tags, code }
 *   ผู้รับ · ไม่ต้องเข้าสู่ระบบ     GET /family/link/:token · POST /family/link/:token { answer: accept | decline | stop } · POST /family/link/:token/diet { tags, agree }
 *   ส่วนกลาง · mount ที่ /admin/family   GET / · PUT / { open, order_max, month_max, groups, sms_recipient }
 */
const router = express.Router();
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.get('/link/:token', wrap((req) => withServiceRole((c) => F.publicView(c, req.params.token))));
router.post('/link/:token', wrap((req) => withServiceRole((c) => txn(c, () => F.publicAnswer(c, req.params.token, String((req.body || {}).answer || ''))))));
router.post('/link/:token/diet', wrap((req) => withServiceRole((c) => txn(c, () => F.publicDiet(c, req.params.token, req.body || {})))));

router.use(requireAuth);
/** ใช้ตัวตรวจผู้ซื้อเดียวกับตลาด (เกษตรกร องค์กรที่ยืนยันแล้ว หรือสมาชิกที่ยืนยันเบอร์) */
const as = (req, fn, tx) => db(Object.create(req, { path: { value: '/status' } }), fn, tx);
const write = (fn, code = 200) => wrap((req) => as(req, async (c, me) => { const r = await fn(c, me, req.params.id, req.body || {}); await logAccess(c, 'write', 'family.recipient', null); return r; }, true), code);
router.get('/', wrap((req) => as(req, async (c, me) => { const r = await F.list(c, me); await logAccess(c, 'read', 'family.recipient', null); return r; })));
router.get('/recipients/:id/orders', wrap((req) => as(req, (c, me) => F.history(c, me, req.params.id))));
router.post('/recipients', write((c, me, id, b) => F.add(c, me, b), 201));
router.put('/recipients/:id', write(F.edit));
router.delete('/recipients/:id', write((c, me, id) => F.remove(c, me, id)));
/** บันทึกในธุรกรรมก่อน แล้วจึงส่ง SMS */
const withSms = (fn) => wrap(async (req) => {
  const { after, ...out } = await as(req, (c, me) => fn(c, me, req.params.id, req.body || {}), true); if (!after) return out;
  try { await sms.send(after.phone, after.body); } catch (e) {
    console.error('[family-sms]', e.message); await withServiceRole((c) => c.query('UPDATE family.sms SET failed = $2, sent_at = NULL WHERE sms_id = $1', [after.sms_id, String(e.message).slice(0, 200)])); fail(502, 'sms_send_failed');
  }
  return out;
});
router.post('/recipients/:id/ask', withSms((c, me, id) => F.askConsent(c, me, id)));
router.post('/recipients/:id/diet', withSms(F.setDiet));
router.post('/recipients/:id/diet/code', wrap(async (req) => { const r = await as(req, async (c, me) => { const x = await F.useDietCode(c, me, req.params.id, req.body || {}); await logAccess(c, 'write', 'family.diet', null); return x; }, true); if (r.wrong) fail(400, 'wrong_code', { left: r.left }); return r; }));
router.post('/recipients/:id/code', wrap(async (req) => { const r = await as(req, (c, me) => F.useCode(c, me, req.params.id, (req.body || {}).code), true); if (r.wrong) fail(400, 'wrong_code', { left: r.left }); return r; }));

const admin = express.Router();
admin.use(requireAuth, requirePlatform);
const team = (req, fn) => withSessionContext('platform', req.subject.subjectId, (c) => txn(c, () => fn(c)));
admin.get('/', wrap((req) => team(req, (c) => F.overview(c))));
admin.put('/', wrap((req) => team(req, async (c) => { const r = await F.save(c, req.body || {}, req.admin ? req.admin.displayName || req.admin.email : 'platform'); await logAccess(c, 'write', 'family.setting', null); return r; })));

module.exports = { router, admin };
