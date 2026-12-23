const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const objectStorage = require('../lib/storage');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const Y = require('../lib/stay');
const K = require('../lib/booking');
const R = require('../lib/rental');

/**
 * ผู้จองที่พัก ช่วง 8 (grant_market_stay_mk8.sql) · mount ที่ /stays
 *   ผู้เรียก: เกษตรกร หรือองค์กรที่ยืนยันแล้ว (บัญชีพนักงานจองไม่ได้) เหมือน /market
 *   GET /status · GET /search?province=&from=&to=&rooms=&guests=&q=&category= · GET /places/:id?from=&to=&rooms=&guests=
 *   POST /quotes { place_id, room_type_id, from, to, rooms, guests, extras } · GET /quotes/:id
 *   POST /bookings { quote_id, guest_name, guest_phone, note } · GET /bookings?tab= · GET /bookings/:id · /bookings/:id/files/:file
 *   POST /bookings/:id/cancel { expected_refund, reason } · /changes/plan · /changes { from, to, expected_total, reason } · /changes/:h/accept|decline|withdraw
 *        /payments · /payments/:p/confirm|reject (เงินคืน) · /cases (ขอเงินคืน) · /cases/:k/accept|decline|withdraw|escalate
 * การจองของคนอื่นตอบ 404 เหมือนไม่มี
 */
const router = express.Router();
router.use(requireAuth);
const { fail, str, isUuid } = M;

const db = (req, fn, tx) => {
  const { subjectType: type, subjectId: id } = req.subject || {}; if (req.actingStaff || !['farmer', 'organization'].includes(type)) fail(403, 'buyer_account_required');
  return withSessionContext(type, id, async (c) => {
    const w = type === 'farmer' ? (await c.query('SELECT full_name AS name, phone, status FROM identity.farmer WHERE farmer_id = $1', [id])).rows[0] : (await c.query('SELECT org_name AS name, kyb_status FROM identity.organization WHERE org_id = $1', [id])).rows[0];
    if (!w) fail(403, 'buyer_account_required'); if (['suspended', 'closed'].includes(w.status)) fail(403, 'account_not_active'); if (type === 'organization' && w.kyb_status !== 'Verified') fail(403, 'kyb_not_verified', { kyb_status: w.kyb_status, org_name: w.name });
    const me = { type, id, name: w.name, phone: w.phone || null }; const run = () => fn(c, me); return tx ? txn(c, run) : run();
  });
};
const read = (fn) => wrap((req) => db(req, (c, me) => fn(c, me, req)));
const write = (fn, code = 200) => wrap((req) => S.again(() => db(req, async (c, me) => { const r = await fn(c, me, req, req.body || {}); await logAccess(c, 'write', 'market', null); return r; }, true)), code);
const actor = (me) => `buyer:${me.type}:${me.id}`;
const bookingOf = async (c, me, id, lock) => (isUuid(id) ? (await c.query(`SELECT * FROM market.booking WHERE booking_id = $1 AND buyer_type = $2 AND buyer_id = $3 ${lock ? 'FOR UPDATE' : ''}`, [id, me.type, me.id])).rows[0] : null) || fail(404, 'booking_not_found');

router.get('/status', read(async (c, me) => {
  const pv = (await c.query(`SELECT DISTINCT b.province_code AS p FROM ${Y.FROM} WHERE cardinality(${Y.WHY_SQL}) = 0`)).rows.map((r) => r.p); const cats = (await c.query(`SELECT DISTINCT k.category_code, k.name_th, k.sort_order FROM ${Y.FROM} WHERE cardinality(${Y.WHY_SQL}) = 0 ORDER BY k.sort_order`)).rows;
  const n = (await c.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE ${K.TODO.buyer})::int AS todo FROM ${K.LIST_FROM} WHERE b.kind = 'stay' AND b.buyer_type = $1 AND b.buyer_id = $2`, [me.type, me.id])).rows[0];
  const last = (await c.query('SELECT guest_name, guest_phone FROM market.booking WHERE buyer_type = $1 AND buyer_id = $2 ORDER BY created_at DESC LIMIT 1', [me.type, me.id])).rows[0];
  return { open: pv.length > 0, buyer: { type: me.type, name: me.name }, guest: last || { guest_name: me.type === 'farmer' ? me.name : '', guest_phone: me.phone || '' }, provinces: pv.map((p) => [p, TH_PROVINCE_NAME[p]]).sort((a, b) => a[1].localeCompare(b[1], 'th')), categories: cats, bookings: n.n, todo: n.todo, max_nights: Y.MAX_NIGHTS };
}));
router.get('/search', read((c, me, req) => Y.search(c, me, req.query)));
router.get('/places/:id', read((c, me, req) => Y.place(c, me, req.params.id, req.query)));
router.post('/quotes', write((c, me, req, b) => Y.quote(c, me, b), 201));
router.get('/quotes/:id', read((c, me, req) => Y.quoteView(c, me, req.params.id)));

router.post('/bookings', write(async (c, me, req, b) => K.view(c, await K.create(c, me, b), 'buyer'), 201));
router.get('/bookings', read(async (c, me, req) => {
  const tabs = K.TABS('buyer'); const tab = tabs[str(req.query.tab)]; const kind = ['stay', 'rental'].includes(str(req.query.kind)) ? str(req.query.kind) : null; const page = Math.min(Math.max(Number.parseInt(req.query.page, 10) || 1, 1), 1000);
  const rows = (await c.query(`SELECT ${K.LIST_COLS}, ${K.TODO.buyer} AS todo, count(*) OVER ()::int AS n FROM ${K.LIST_FROM} WHERE b.buyer_type = $1 AND b.buyer_id = $2 AND ($4::text IS NULL OR b.kind = $4) ${tab ? `AND ${tab}` : ''} ORDER BY ${K.TODO.buyer} DESC, b.created_at DESC, b.booking_no DESC LIMIT 30 OFFSET $3`, [me.type, me.id, (page - 1) * 30, kind])).rows;
  return { bookings: rows.map(({ n: _n, ...r }) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] })), total: rows.length ? rows[0].n : 0, page, size: 30 };
}));
router.get('/bookings/:id', read(async (c, me, req) => { const b = await bookingOf(c, me, req.params.id); await logAccess(c, 'read', 'market.booking', b.booking_id); return K.view(c, b, 'buyer'); }));
router.post('/bookings/:id/changes/plan', read(async (c, me, req) => K.plan(c, await bookingOf(c, me, req.params.id), 'buyer', req.body || {})));
const act = (path, fn) => router.post(`/bookings/:id${path}`, write(async (c, me, req, b) => { const k = await bookingOf(c, me, req.params.id, true); await fn(c, k, req, b, actor(me), [me]); return K.view(c, k, 'buyer'); }));
act('/cancel', (c, k, req, b, a) => K.cancel(c, k, 'buyer', b, a));
act('/changes', (c, k, req, b, a) => K.ask(c, k, 'buyer', b, a));
for (const v of ['accept', 'decline', 'withdraw']) act(`/changes/:h/${v}`, (c, k, req, b, a) => K.answer(c, k, 'buyer', req.params.h, v, b, a));
act('/agree', (c, k, req, b, a) => { if (k.kind !== 'rental') fail(404, 'booking_not_found'); return R.agree(c, k, b, a); }); // ผู้เช่ายืนยันสภาพรถตอนรับหรือคืน
act('/payments', async (c, k, req, b, a, me) => { const id = await K.pay(c, k, 'buyer', { ...b, kind: 'pay' }, a); await K.attach(c, k, 'payment', id, b.file_ids, me); });
for (const v of ['confirm', 'reject']) act(`/payments/:p/${v}`, (c, k, req, b, a) => K.decide(c, k, 'buyer', req.params.p, v === 'confirm', b, a));
act('/cases', async (c, k, req, b, a, me) => { const id = await K.openCase(c, k, 'buyer', b, a); await K.attach(c, k, 'case', id, b.file_ids, me); });
for (const v of ['accept', 'decline', 'withdraw', 'escalate']) act(`/cases/:k/${v}`, (c, k, req, b, a) => K.answerCase(c, k, 'buyer', req.params.k, v, b, a));
router.get('/bookings/:id/files/:file', async (req, res, next) => {
  try { const f = await db(req, async (c, me) => K.fileOf(c, await bookingOf(c, me, req.params.id), req.params.file)); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});
module.exports = Object.assign(router, { guest: { read, write } });
