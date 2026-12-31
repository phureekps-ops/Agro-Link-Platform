const express = require('express');

const { logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const objectStorage = require('../lib/storage');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const QS = require('../lib/queueShip');
const QL = require('../lib/queueSlip');
const L = require('../lib/marketLoad');
const SO = require('../lib/stallOrder');
const { needOwner, db, read, write } = require('../lib/marketSession');
const TJ = require('./transportJobs');
const CD = require('../lib/ceoDispatch');

/**
 * คำสั่งซื้อฝั่งร้านค้า ช่วง 2 (grant_market_order_mk2.sql) · mount ที่ /market-seller ต่อจาก routes/marketSeller.js (ผ่าน marketStaff.gate แล้ว)
 *   GET  /orders?tab=&branch=&q= · GET /orders/:id · GET /orders/:id/files/:file
 *   POST /orders/:id/confirm { shipping_fee? } | reject { reason } | send { lines, vehicle, driver, driver_phone } | restock
 *        /deliveries/:d/arrive|close · /changes · /changes/:h/accept|decline|withdraw|escalate · /transport-job
 *   เฉพาะเจ้าของร้าน: /payments { kind: pay | refund } · /payments/:p/confirm|reject · GET/PUT /account · GET /fees · POST /fees/:id/report
 * สิทธิ์พนักงานตามบทบาทอยู่ที่ lib/marketStaff.js · เห็นเฉพาะคำสั่งซื้อของสาขาที่ดูแล
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);
const { fail, bad, str, text, isUuid } = M;

const saleOf = async (c, me, x, id, lock) => (isUuid(id) ? (await c.query(`SELECT * FROM market.sale WHERE sale_id = $1 AND seller_org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) ${lock ? 'FOR UPDATE' : ''}`, [str(id), me, x.branches])).rows[0] : null) || fail(404, 'order_not_found');
/** พนักงานไม่เห็นค่าธรรมเนียม */
const out = async (c, s, x) => { const v = await S.view(c, s, 'seller'); if (x.branches) { delete v.fee; v.lines.forEach((l) => { delete l.fee_percent; }); } return v; };
const TABS = { todo: S.TODO.seller, open: `s.status IN ('placed', 'priced', 'confirmed')`, done: `s.status IN ('completed', 'rejected', 'cancelled', 'expired')` };
/** เรียกรถของเที่ยวที่วางแผนไว้: ชนิดรถ วัน และน้ำหนักมาจากแผน */
const tripTruck = (t, b) => ({ vehicle_class: t.vehicle_class, pickup_date: t.plan_date || undefined, ...b, requirements: [t.crane ? 'ต้องมีเครนหรืออุปกรณ์ยกลง' : '', b.requirements].filter(Boolean).join(' · ') });
router.get('/orders', read(async (c, me, x, req) => {
  const tab = str(req.query.tab); const branch = str(req.query.branch) || null; if (branch && !isUuid(branch)) bad('branch'); const q = str(req.query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'); const page = Math.min(Math.max(Number.parseInt(req.query.page, 10) || 1, 1), 1000);
  const where = 's.seller_org_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[]))';
  const rows = (await c.query(`SELECT ${S.LIST_COLS}, ${S.TODO.seller} AS todo, count(*) OVER ()::int AS n FROM ${S.LIST_FROM} WHERE ${where} AND ($3::uuid IS NULL OR s.branch_id = $3) AND ($4 = '' OR s.sale_no ILIKE '%' || $4 || '%' OR s.buyer_name ILIKE '%' || $4 || '%') ${TABS[tab] ? `AND ${TABS[tab]}` : ''} ORDER BY ${S.TODO.seller} DESC, s.created_at DESC, s.sale_no DESC LIMIT 30 OFFSET $5`, [me, x.branches, branch, q, (page - 1) * 30])).rows;
  const n = (await c.query(`SELECT count(*) FILTER (WHERE ${TABS.todo})::int AS todo, count(*) FILTER (WHERE ${TABS.open})::int AS open, count(*) FILTER (WHERE ${TABS.done})::int AS done FROM ${S.LIST_FROM} WHERE ${where}`, [me, x.branches])).rows[0];
  return { orders: rows.map(({ n: _n, ...r }) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] })), total: rows.length ? rows[0].n : 0, page, size: 30, counts: n, has_account: (await c.query('SELECT 1 FROM market.seller_account WHERE org_id = $1', [me])).rowCount > 0 };
}));
router.get('/orders/:id', read(async (c, me, x, req) => { const s = await saleOf(c, me, x, req.params.id); await logAccess(c, 'read', 'market.sale', s.sale_id); return out(c, s, x); }));
const act = (path, fn, { owner = false } = {}) => router.post(`/orders/:id${path}`, write(async (c, me, x, req, b) => {
  if (owner) needOwner(req); const s = await saleOf(c, me, x, req.params.id, true);
  const files = [{ type: 'organization', id: me }, ...(req.actingStaff ? [{ type: 'organization_member', id: req.actingStaff.memberId }] : [])];
  await fn(c, s, req, b, x.actor, files); return out(c, s, x);
}));
act('/confirm', (c, s, req, b, a) => S.confirm(c, s, 'seller', b, a));
act('/self-drop', (c, s, req, b, a) => require('../lib/marketGather').setSelf(c, s, b, a)); // eslint-disable-line global-require
act('/reject', (c, s, req, b, a) => S.stop(c, s, 'seller', text(b.reason, 'reason', 3, 300), a));
/** รหัสรับของผิด: นับครั้งก่อนเปิดธุรกรรมส่งของ (lib/stallOrder.js) */
router.post('/orders/:id/send', async (req, res, next) => {
  try { const p = await db(req, async (c, me, x) => SO.tryCode(c, await saleOf(c, me, x, req.params.id, true), req.body || {}), { tx: true }); return p ? res.status(409).json(p) : next(); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});
act('/weigh', async (c, s, req, b, a, f) => { const id = await SO.weigh(c, s, b, a); await S.attach(c, s, 'weigh', id, b.file_ids, f); });   // ชั่งจริงก่อนคิดเงิน { lines: [{ line_id, gross, tare }], file_ids }
act('/send', async (c, s, req, b, a, f) => { const id = await (QS.isQueue(s) ? QS : S).send(c, s, b, a); await S.attach(c, s, 'delivery', id, b.file_ids, f); });
act('/fuel-price', (c, s, req, b, a) => require('../lib/marketFuel').reprice(c, s, a)); // eslint-disable-line global-require
act('/restock', (c, s, req, b, a) => S.restock(c, s, b, a));
act('/deliveries/:d/arrive', async (c, s, req, b, a, f) => { const id = await S.arrive(c, s, req.params.d, b, a); await S.attach(c, s, 'delivery', id, b.file_ids, f); });
act('/deliveries/:d/close', (c, s, req, b, a) => S.receive(c, s, req.params.d, 'seller', {}, a));
act('/deliveries/:d/takeback', (c, s, req, b, a) => S.receive(c, s, req.params.d, 'seller', {}, a, { back: true }));
act('/queue', (c, s, req, b, a) => QS.change(c, s, 'seller', b, a));   // เปลี่ยนคิวรถที่ร้านจ่ายค่าส่ง (lib/queueShip.js)
act('/changes', async (c, s, req, b, a, f) => { const id = await S.change(c, s, 'seller', b, a); await S.attach(c, s, 'change', id, b.file_ids, f); });
for (const v of ['accept', 'decline', 'withdraw', 'escalate']) act(`/changes/:h/${v}`, (c, s, req, b, a) => S.answer(c, s, 'seller', req.params.h, v, b, a));
act('/transport-job', (c, s, req, b) => S.truck(c, s, 'seller', TJ.requesterOf(req), b));
// เที่ยวรถที่ทีมจุดลงสินค้าเสนอ (lib/ceoDispatch.js)
act('/truck-offer/:o/accept', (c, s, req, b) => CD.accept(c, s, 'seller', TJ.requesterOf(req), req.params.o, b));
act('/truck-offer/:o/decline', (c, s, req, b, a) => CD.decline(c, s, 'seller', req.params.o, b, a));
act('/truck-offer/:o/open', (c, s, req, b, a) => CD.openAll(c, s, 'seller', req.params.o, a));
// แบ่งเที่ยว ใบชั่ง ค่าใช้จ่ายเพิ่ม (lib/marketLoad.js)
router.post('/orders/:id/trips/suggest', read(async (c, me, x, req) => L.suggest(c, await saleOf(c, me, x, req.params.id), req.body || {})));
act('/trips', (c, s, req, b, a) => L.plan(c, s, 'seller', b, a));
act('/trips/:t/send', async (c, s, req, b, a, f) => { const id = await L.sendTrip(c, s, req.params.t, b, a); await S.attach(c, s, 'delivery', id, b.file_ids, f); });
act('/trips/:t/truck', async (c, s, req, b) => S.truck(c, s, 'seller', TJ.requesterOf(req), tripTruck(await L.tripOf(c, s, req.params.t), b), { trip: await L.tripOf(c, s, req.params.t) }));
act('/deliveries/:d/weigh', async (c, s, req, b, a, f) => { const d = await S.tripOf(c, s, req.params.d); await L.weigh(c, s, d, 'seller', b.weigh, a); await S.attach(c, s, 'weigh', d.delivery_id, b.file_ids, f); });
act('/extras', async (c, s, req, b, a, f) => { const id = await L.ask(c, s, b, a); await S.attach(c, s, 'extra', id, b.file_ids, f); });
act('/extras/:e/withdraw', (c, s, req, b, a) => L.decide(c, s, 'seller', req.params.e, 'withdraw', b, a));
act('/payments', async (c, s, req, b, a, f) => { const id = await S.pay(c, s, 'seller', b, a); await S.attach(c, s, 'payment', id, b.file_ids, f); }, { owner: true });
for (const v of ['confirm', 'reject']) act(`/payments/:p/${v}`, (c, s, req, b, a) => S.decidePay(c, s, 'seller', req.params.p, v === 'confirm', b, a), { owner: true });
router.get('/orders/:id/queue-options', read(async (c, me, x, req) => QS.forSale(c, await saleOf(c, me, x, req.params.id), 'seller')));
router.get('/orders/:id/box-label', read(async (c, me, x, req) => QL.saleLabel(await saleOf(c, me, x, req.params.id)))); // ป้ายแปะกล่องของออเดอร์ที่ส่งเข้าคิวรถ
router.get('/orders/:id/files/:file', async (req, res, next) => {
  try { const f = await db(req, async (c, me, x) => S.fileOf(c, await saleOf(c, me, x, req.params.id), req.params.file)); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});

// ------------------------------------------------------------------ บัญชีรับเงินและค่าธรรมเนียม (เจ้าของร้าน)
require('../lib/marketMoney').mount(router, { needOwner, read, write });
module.exports = router;
