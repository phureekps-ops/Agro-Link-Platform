const express = require('express');

const { logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const objectStorage = require('../lib/storage');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const L = require('../lib/marketLoad');
const { needOwner, db, read, write } = require('../lib/marketSession');
const TJ = require('./transportJobs');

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
act('/reject', (c, s, req, b, a) => S.stop(c, s, 'seller', text(b.reason, 'reason', 3, 300), a));
act('/send', async (c, s, req, b, a, f) => { const id = await S.send(c, s, b, a); await S.attach(c, s, 'delivery', id, b.file_ids, f); });
act('/restock', (c, s, req, b, a) => S.restock(c, s, b, a));
act('/deliveries/:d/arrive', async (c, s, req, b, a, f) => { const id = await S.arrive(c, s, req.params.d, b, a); await S.attach(c, s, 'delivery', id, b.file_ids, f); });
act('/deliveries/:d/close', (c, s, req, b, a) => S.receive(c, s, req.params.d, 'seller', {}, a));
act('/deliveries/:d/takeback', (c, s, req, b, a) => S.receive(c, s, req.params.d, 'seller', {}, a, { back: true }));
act('/changes', async (c, s, req, b, a, f) => { const id = await S.change(c, s, 'seller', b, a); await S.attach(c, s, 'change', id, b.file_ids, f); });
for (const v of ['accept', 'decline', 'withdraw', 'escalate']) act(`/changes/:h/${v}`, (c, s, req, b, a) => S.answer(c, s, 'seller', req.params.h, v, b, a));
act('/transport-job', (c, s, req, b) => S.truck(c, s, 'seller', TJ.requesterOf(req), b));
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
router.get('/orders/:id/files/:file', async (req, res, next) => {
  try { const f = await db(req, async (c, me, x) => S.fileOf(c, await saleOf(c, me, x, req.params.id), req.params.file)); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});

// ------------------------------------------------------------------ บัญชีรับเงินและค่าธรรมเนียม (เจ้าของร้าน)
const account = async (c, me) => ({ account: (await c.query('SELECT promptpay_id, bank_name, account_no, account_name, updated_at FROM market.seller_account WHERE org_id = $1', [me])).rows[0] || null });
router.get('/account', read((c, me, x, req) => { needOwner(req); return account(c, me); }));
router.put('/account', write(async (c, me, x, req, b) => {
  needOwner(req); const pp = str(b.promptpay_id).replace(/[\s-]/g, '') || null; if (pp && !/^(0\d{9}|\d{13})$/.test(pp)) bad('promptpay_id'); const bank = text(b.bank_name, 'bank_name', 0, 80); const no = str(b.account_no).replace(/\s/g, '') || null; if (no && !/^[0-9-]{8,20}$/.test(no)) bad('account_no');
  if (Boolean(bank) !== Boolean(no)) bad(bank ? 'account_no' : 'bank_name'); if (!pp && !no) bad('promptpay_id');
  await c.query(`INSERT INTO market.seller_account (org_id, promptpay_id, bank_name, account_no, account_name) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (org_id) DO UPDATE SET promptpay_id = $2, bank_name = $3, account_no = $4, account_name = $5, updated_at = now()`, [me, pp, bank, no, text(b.account_name, 'account_name', 2, 120)]);
  await M.log(c, { org: me, subject: 'account', id: me, action: 'updated', detail: { name: 'บัญชีรับเงิน' }, actor: x.actor }); return account(c, me);
}));
const fees = async (c, me) => ({
  rates: (await c.query(`SELECT k.category_code, k.name_th, market.fee_now(k.category_code)::float8 AS fee_percent FROM market.category k WHERE EXISTS (SELECT 1 FROM market.product p WHERE p.org_id = $1 AND p.category_code = k.category_code) ORDER BY k.sort_order`, [me])).rows,
  charges: (await c.query(`SELECT f.charge_id, f.charge_no, s.sale_no, f.sale_id, f.base_amount::float8 AS base_amount, f.fee_amount::float8 AS fee_amount, f.status, to_char(f.due_date, 'YYYY-MM-DD') AS due_date, f.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date AND f.status = 'due' AS overdue, f.bank_ref, f.decision_note, f.credit_amount::float8 AS credit_amount, f.credited_at, f.created_at FROM market.fee_charge f JOIN market.sale s USING (sale_id) WHERE f.seller_org_id = $1 ORDER BY f.created_at DESC LIMIT 300`, [me])).rows,
  due: (await c.query(`SELECT COALESCE(sum(fee_amount) FILTER (WHERE status = 'due'), 0)::float8 AS due, COALESCE(sum(fee_amount) FILTER (WHERE status = 'reported'), 0)::float8 AS reported, COALESCE(sum(credit_amount) FILTER (WHERE credited_at IS NULL), 0)::float8 AS credit FROM market.fee_charge WHERE seller_org_id = $1`, [me])).rows[0],
  payment_instructions: ((await c.query('SELECT payment_instructions FROM procurement.seller_fee_config WHERE id')).rows[0] || {}).payment_instructions || null,
});
router.get('/fees', read((c, me, x, req) => { needOwner(req); return fees(c, me); }));
router.post('/fees/:id/report', write(async (c, me, x, req, b) => {
  needOwner(req); const f = isUuid(req.params.id) ? (await c.query('SELECT * FROM market.fee_charge WHERE charge_id = $1 AND seller_org_id = $2 FOR UPDATE', [req.params.id, me])).rows[0] : null; if (!f) fail(404, 'charge_not_found'); if (!['due', 'reported'].includes(f.status)) fail(409, 'wrong_status', { status: f.status });
  const on = str(b.paid_on); if (!M.isDate(on) || on > S.today()) bad('paid_on');
  await c.query(`UPDATE market.fee_charge SET status = 'reported', bank_ref = $2, paid_on = $3, reported_at = now(), decision_note = NULL WHERE charge_id = $1`, [f.charge_id, text(b.bank_ref, 'bank_ref', 3, 80), on]);
  await M.log(c, { org: me, subject: 'fee', id: f.charge_id, action: 'fee_reported', detail: { name: f.charge_no, amount: Number(f.fee_amount) }, actor: x.actor }); return fees(c, me);
}));
module.exports = router;
