const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const objectStorage = require('../lib/storage');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const P = require('../lib/marketPlan');
const TK = require('../lib/marketTank');
const TR = require('../lib/marketTruck');
const { needOwner, db, read, write, branchOf } = require('../lib/marketSession');

/**
 * น้ำดื่มและน้ำแข็ง ช่วง 5 (grant_market_water_mk5.sql) · ฝั่งร้าน mount ที่ /market-seller ต่อจาก routes/marketTails.js (ผ่าน marketStaff.gate แล้ว)
 *   ช่วงเวลา  GET /slots · POST /slots { branch_id, time_from, time_to, days, cutoff_hours, capacity } · PUT /slots/:id · POST /days-off { branch_id, date, reason | open: true }
 *   ส่งประจำ  GET /plans · /plans/:id · POST /plans/:id/accept { shipping_fee } | pause | resume | end { reason }
 *   งานส่ง    GET /runs?date=&branch= · POST /runs/send { sale_ids, vehicle, driver, driver_phone } · /orders/:id/reslot { slot_id, date, reason }
 *   รถคันเดียวหลายบ้าน (lib/marketTruck.js)  GET /runs/truck?branch= · POST /runs/truck/quote { sale_ids, kg, district_code, kind, pickup_at, cold, help_load } · POST /runs/truck/book { quote_id, wheel_class, sale_ids, kg, payment_method, accept_terms }
 *   ถัง      GET /tanks · /tanks/:id · POST /tanks/:id/back { qty, bad, note, request_id } · /tanks/:id/claims { kind: lost } · /tanks/claims/:k/answer { ok_qty, answer }
 *   เจ้าของร้าน: GET/POST /tank-types · PUT /tank-types/:id · PUT /products/:id/tank · POST /tanks/open (ยอดยกมา) · /tanks/:id/refund | got · /tanks/pays/:p/confirm|reject · /orders/:id/tank-got
 *   admin (/admin/market/tanks): GET / · GET /:id · POST /claims/:k/decide { ok_qty, answer } · POST /events/:e/reverse { reason }
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);
const { fail, bad, str, num, text, isUuid } = M;

// ------------------------------------------------------------------ ช่วงเวลาส่ง
const slots = async (c, me, x) => ({
  slots: (await c.query(`${P.SLOT} JOIN market.branch b USING (branch_id) WHERE b.org_id = $1 AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) ORDER BY b.branch_code, s.active DESC, s.time_from`, [me, x.branches])).rows.map((s) => ({ ...s, cutoff_hours: s.cutoff_min / 60 })),
  off: (await c.query(`SELECT d.branch_id, to_char(d.off_date, 'YYYY-MM-DD') AS date, d.reason FROM market.day_off d JOIN market.branch b USING (branch_id) WHERE b.org_id = $1 AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) AND d.off_date >= (now() AT TIME ZONE 'Asia/Bangkok')::date ORDER BY d.off_date`, [me, x.branches])).rows,
});
router.get('/slots', read((c, me, x) => slots(c, me, x)));
router.post('/slots', write(async (c, me, x, req, b) => { await P.saveSlot(c, await branchOf(c, me, x, b.branch_id), null, b); return slots(c, me, x); }, 201));
router.put('/slots/:id', write(async (c, me, x, req, b) => { await P.saveSlot(c, await branchOf(c, me, x, b.branch_id), req.params.id, b); return slots(c, me, x); }));
router.post('/days-off', write(async (c, me, x, req, b) => { await P.dayOff(c, await branchOf(c, me, x, b.branch_id), b, x.actor); return slots(c, me, x); }));

// ------------------------------------------------------------------ แผนและงานส่ง
router.get('/plans', read(async (c, me, x) => ({ plans: await P.list(c, 'p.seller_org_id = $1 AND ($2::uuid[] IS NULL OR p.branch_id = ANY($2::uuid[]))', [me, x.branches]) })));
const planSee = async (c, me, x, id) => { if (!isUuid(id) || !(await c.query('SELECT 1 FROM market.plan WHERE plan_id = $1 AND seller_org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[]))', [id, me, x.branches])).rowCount) fail(404, 'plan_not_found'); return P.view(c, id, 'seller'); };
router.get('/plans/:id', read((c, me, x, req) => planSee(c, me, x, req.params.id)));
const plan = (path, fn) => router.post(`/plans/:id/${path}`, write(async (c, me, x, req, b) => { const p = await P.forSeller(c, req.params.id, me, x); await fn(c, p, b, x.actor); return P.view(c, p.plan_id, 'seller'); }));
plan('accept', (c, p, b, a) => P.accept(c, p, b, a));
plan('pause', (c, p, b, a) => P.pause(c, p, 'seller', b, a));
plan('resume', (c, p, b, a) => P.resume(c, p, 'seller', a));
plan('end', (c, p, b, a) => P.end(c, p, 'seller', b, a));
const branchArg = (v) => { const b = str(v) || null; if (b && !isUuid(b)) bad('branch'); return b; };
router.get('/runs', read((c, me, x, req) => P.runs(c, me, x, { date: str(req.query.date) || S.today(), branch: branchArg(req.query.branch) })));
router.post('/runs/send', write(async (c, me, x, req, b) => ({ sent: await P.sendMany(c, me, x, b) })));
router.get('/runs/truck', read(async (c, me, x, req) => TR.options(c, await branchOf(c, me, x, req.query.branch))));
router.post('/runs/truck/quote', write((c, me, x, req, b) => TR.quote(c, me, x, b)));
router.post('/runs/truck/book', write((c, me, x, req, b) => TR.book(c, me, x, b), 201));
const saleOf = async (c, me, x, id) => (isUuid(id) ? (await c.query('SELECT * FROM market.sale WHERE sale_id = $1 AND seller_org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) FOR UPDATE', [id, me, x.branches])).rows[0] : null) || fail(404, 'order_not_found');
const saleView = async (c, s, x) => { const v = await S.view(c, s, 'seller'); if (x.branches) { delete v.fee; v.lines.forEach((l) => { delete l.fee_percent; }); } return v; };
router.post('/orders/:id/reslot', write(async (c, me, x, req, b) => { const s = await saleOf(c, me, x, req.params.id); await P.reslot(c, s, b, x.actor); return saleView(c, s, x); }));
router.post('/orders/:id/tank-got', write(async (c, me, x, req, b) => { needOwner(req); const s = await saleOf(c, me, x, req.params.id); await TK.pay(c, await TK.accountsOf(c, s), 'seller', { ...b, kind: 'pay' }, x.actor, { saleId: s.sale_id }); return saleView(c, s, x); }));
router.get('/branches/:id/slots', read(async (c, me, x, req) => P.board(c, (await branchOf(c, me, x, req.params.id)).branch_id, 21)));

// ------------------------------------------------------------------ ชนิดถัง
const types = async (c, me) => ({ types: (await c.query(`SELECT t.type_id, t.name, t.use, t.rate::float8 AS rate, t.active, (SELECT count(*)::int FROM market.product p WHERE p.tank_type_id = t.type_id AND p.status <> 'archived') AS products, (SELECT COALESCE(sum(a.qty), 0)::int FROM market.tank_account a WHERE a.type_id = t.type_id) AS out FROM market.tank_type t WHERE t.org_id = $1 ORDER BY t.active DESC, t.name`, [me])).rows });
const dup = (e) => { if (e.code === '23505') fail(409, 'tank_name_used'); throw e; };
router.get('/tank-types', read((c, me, x, req) => { needOwner(req); return types(c, me); }));
router.post('/tank-types', write(async (c, me, x, req, b) => { needOwner(req); if ((await c.query('SELECT count(*)::int AS n FROM market.tank_type WHERE org_id = $1', [me])).rows[0].n >= 30) fail(409, 'tank_type_limit', { max: 30 }); const r = (await c.query('INSERT INTO market.tank_type (org_id, name, rate, use) VALUES ($1, $2, $3, $4) RETURNING type_id', [me, text(b.name, 'name', 2, 80), num(b.rate, 'rate', { dp: 2, max: 1e6 }), str(b.use) === 'gas' ? 'gas' : 'water']).catch(dup)).rows[0]; await M.log(c, { org: me, subject: 'tank_type', id: r.type_id, action: 'created', detail: { name: str(b.name), rate: Number(b.rate) }, actor: x.actor }); return types(c, me); }, 201));
const typeOf = async (c, me, id) => (isUuid(id) ? (await c.query('SELECT * FROM market.tank_type WHERE type_id = $1 AND org_id = $2 FOR UPDATE', [id, me])).rows[0] : null) || fail(404, 'tank_type_not_found');
router.put('/tank-types/:id', write(async (c, me, x, req, b) => { needOwner(req); const t = await typeOf(c, me, req.params.id); const rate = num(b.rate, 'rate', { dp: 2, max: 1e6 }); await c.query('UPDATE market.tank_type SET name = $2, rate = $3, active = $4, updated_at = now() WHERE type_id = $1', [t.type_id, text(b.name, 'name', 2, 80), rate, b.active !== false]).catch(dup); await M.log(c, { org: me, subject: 'tank_type', id: t.type_id, action: 'updated', detail: { name: str(b.name), from: Number(t.rate), rate }, actor: x.actor }); return types(c, me); }));
router.put('/products/:id/tank', write(async (c, me, x, req, b) => {
  needOwner(req); const p = isUuid(req.params.id) ? (await c.query('SELECT product_id, name, fuel_type FROM market.product WHERE product_id = $1 AND org_id = $2 FOR UPDATE', [req.params.id, me])).rows[0] : null; if (!p) fail(404, 'product_not_found'); const id = str(b.type_id) || null; if (id) { const t = await typeOf(c, me, id); if (!t.active) bad('type_id'); if ((t.use === 'gas') !== Boolean(p.fuel_type)) fail(409, 'tank_use_differs'); } // ถังน้ำกับถังก๊าซใช้แทนกันไม่ได้
  await c.query('UPDATE market.product SET tank_type_id = $2, tank_per_unit = $3, updated_at = now() WHERE product_id = $1', [p.product_id, id, id ? num(b.per_unit ?? 1, 'per_unit', { min: 1, max: 100, dp: 0 }) : 1]); await M.log(c, { org: me, subject: 'product', id: p.product_id, action: 'tank', detail: { name: p.name }, actor: x.actor }); return { ok: true };
}));

// ------------------------------------------------------------------ บัญชีถัง
/** พนักงานสาขาเห็นเฉพาะลูกค้าที่เคยส่งจากสาขาของตน และไม่เห็นยอดเงิน */
const SEE = `a.org_id = $1 AND ($2::uuid[] IS NULL OR EXISTS (SELECT 1 FROM market.tank_event e JOIN market.sale s USING (sale_id) WHERE e.account_id = a.account_id AND s.branch_id = ANY($2::uuid[])))`;
const hide = (x) => (a) => { if (!x.branches) return a; const { required: _r, held: _h, due: _d, wait_pay: _p, wait_refund: _f, rate: _t, layers: _l, pays: _y, ...o } = a; return { ...o, events: (a.events || []).map(({ amount: _a, ...e }) => e), claims_list: a.claims_list && a.claims_list.map(({ rate: _q, held: _e, ...k }) => k) }; };
router.get('/tanks', read(async (c, me, x, req) => { const q = str(req.query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'); const rows = (await c.query(`${TK.ACC} WHERE ${SEE} AND ($3 = '' OR a.buyer_name ILIKE '%' || $3 || '%' OR a.site_name ILIKE '%' || $3 || '%') ORDER BY (SELECT count(*) FROM market.tank_claim k WHERE k.account_id = a.account_id AND k.status = 'open') DESC, a.buyer_name, a.site_name LIMIT 300`, [me, x.branches, q])).rows; return { accounts: rows.map(hide(x)).map(({ events: _e, ...a }) => a), total: rows.reduce((n, r) => n + r.qty, 0) }; }));
const accOf = async (c, me, x, id, lock) => { const a = isUuid(id) ? (await c.query(`SELECT a.* FROM market.tank_account a WHERE a.account_id = $3 AND ${SEE} ${lock ? 'FOR UPDATE OF a' : ''}`, [me, x.branches, id])).rows[0] : null; return a || fail(404, 'tank_account_not_found'); };
const see = async (c, x, id) => hide(x)(await TK.detail(c, id));
/** ยอดยกมา: ร้านแจ้ง ผู้ซื้อต้องยืนยัน · จุดรับเดียวกับที่อยู่ส่งของคำสั่งซื้อหรือแผนที่มีอยู่ */
router.post('/tanks/open', write(async (c, me, x, req, b) => {
  needOwner(req); const t = await typeOf(c, me, b.type_id); const s = isUuid(str(b.sale_id)) ? (await c.query('SELECT * FROM market.sale WHERE sale_id = $1 AND seller_org_id = $2', [str(b.sale_id), me])).rows[0] : isUuid(str(b.plan_id)) ? (await c.query('SELECT *, seller_org_id FROM market.plan WHERE plan_id = $1 AND seller_org_id = $2', [str(b.plan_id), me])).rows[0] : null; if (!s) fail(404, 'order_not_found');
  const a = await TK.account(c, { org: me, buyer: { type: s.buyer_type, id: s.buyer_id, name: s.buyer_name }, site: TK.siteOf(s), type: t.type_id }); await TK.claim(c, a, 'seller', { kind: 'opening', qty: b.qty, rate: b.rate ?? Number(t.rate), held: b.held, note: b.note }, x.actor); return see(c, x, a.account_id);
}, 201));
router.get('/tanks/:id', read(async (c, me, x, req) => see(c, x, (await accOf(c, me, x, req.params.id)).account_id)));
router.post('/tanks/:id/back', write(async (c, me, x, req, b) => { const a = await accOf(c, me, x, req.params.id, true); await TK.back(c, a, b, x.actor); return see(c, x, a.account_id); }));
router.post('/tanks/:id/claims', write(async (c, me, x, req, b) => { const a = await accOf(c, me, x, req.params.id, true); await TK.claim(c, a, 'seller', { ...b, kind: 'lost' }, x.actor); return see(c, x, a.account_id); }, 201));
router.post('/tanks/claims/:k/answer', write(async (c, me, x, req, b) => { const k = isUuid(req.params.k) ? (await c.query('SELECT account_id FROM market.tank_claim WHERE claim_id = $1', [req.params.k])).rows[0] : null; if (!k) fail(404, 'claim_not_found'); await accOf(c, me, x, k.account_id); return see(c, x, (await TK.answer(c, req.params.k, 'seller', b, x.actor, (a) => a.org_id === me)).account_id); }));
for (const [path, kind] of [['refund', 'refund'], ['got', 'pay']]) router.post(`/tanks/:id/${path}`, write(async (c, me, x, req, b) => { needOwner(req); const a = await accOf(c, me, x, req.params.id, true); await TK.pay(c, [a], 'seller', { ...b, kind }, x.actor); return see(c, x, a.account_id); }));
for (const v of ['confirm', 'reject']) router.post(`/tanks/pays/:p/${v}`, write(async (c, me, x, req, b) => { needOwner(req); return see(c, x, (await TK.decidePay(c, req.params.p, 'seller', v === 'confirm', b, x.actor, (a) => a.org_id === me)).account_id); }));
const sendClaimFile = async (c, id, file) => { if (!isUuid(id) || !isUuid(file)) fail(404, 'file_not_found'); return (await c.query('SELECT o.original_filename, o.content_type, o.storage_path FROM market.tank_claim k JOIN storage.file_object o ON o.file_id = ANY(k.file_ids) WHERE k.claim_id = $1 AND o.file_id = $2', [id, file])).rows[0] || fail(404, 'file_not_found'); };
router.get('/tanks/:id/files/:claim/:file', async (req, res, next) => {
  try { const f = await db(req, async (c, me, x) => { const a = await accOf(c, me, x, req.params.id); if (!isUuid(req.params.claim) || !(await c.query('SELECT 1 FROM market.tank_claim WHERE claim_id = $1 AND account_id = $2', [req.params.claim, a.account_id])).rowCount) fail(404, 'file_not_found'); return sendClaimFile(c, req.params.claim, req.params.file); }); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});

// ------------------------------------------------------------------ ทีมงาน
const admin = express.Router(); admin.use(requireAuth, requirePlatform);
const by = (req) => (req.admin ? req.admin.displayName || req.admin.email : 'platform');
const team = (fn, tx) => wrap((req) => withSessionContext('platform', req.subject.subjectId, (c) => (tx ? txn(c, async () => { const r = await fn(c, req, req.body || {}); await logAccess(c, 'write', 'market', null); return r; }) : fn(c, req))));
admin.get('/', team(async (c, req) => ({
  claims: (await c.query(`SELECT k.claim_id, k.kind, k.side, k.qty, k.note, k.answer, k.status, k.file_ids, k.created_at, k.account_id, a.buyer_name, a.site_name, t.name AS type_name, o.org_name AS seller FROM market.tank_claim k JOIN market.tank_account a USING (account_id) JOIN market.tank_type t USING (type_id) JOIN identity.organization o ON o.org_id = a.org_id WHERE k.status = 'escalated' ORDER BY k.created_at LIMIT 200`)).rows,
  totals: (await c.query(`SELECT count(*)::int AS accounts, COALESCE(sum(qty), 0)::int AS tanks, COALESCE(sum(held), 0)::float8 AS held, COALESCE(sum(GREATEST(due, 0)), 0)::float8 AS buyers_owe, COALESCE(sum(GREATEST(-due, 0)), 0)::float8 AS sellers_owe FROM market.v_tank_money`)).rows[0], plans: (await c.query(`SELECT count(*) FILTER (WHERE status = 'active')::int AS active, count(*) FILTER (WHERE status IN ('asked', 'priced'))::int AS waiting, (SELECT count(*)::int FROM market.plan_round WHERE status = 'waiting') AS rounds_waiting, (SELECT count(*)::int FROM market.plan_round WHERE status = 'missed' AND round_date > current_date - 30) AS missed_30d FROM market.plan`)).rows[0],
  accounts: (await c.query(`${TK.ACC} WHERE ($1 = '' OR a.buyer_name ILIKE '%' || $1 || '%' OR o.org_name ILIKE '%' || $1 || '%') ORDER BY a.updated_at DESC LIMIT 100`, [str(req.query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&')])).rows,
})));
admin.get('/:id', team(async (c, req) => { if (!isUuid(req.params.id) || !(await c.query('SELECT 1 FROM market.tank_account WHERE account_id = $1', [req.params.id])).rowCount) fail(404, 'tank_account_not_found'); await logAccess(c, 'read', 'market.tank_account', req.params.id); return TK.detail(c, req.params.id); }));
admin.post('/claims/:k/decide', team(async (c, req, b) => { await TK.decide(c, req.params.k, b, by(req)); return { ok: true }; }, true));
admin.post('/events/:e/reverse', team(async (c, req, b) => TK.detail(c, await TK.reverse(c, req.params.e, b, by(req))), true));
module.exports = { router, admin };
