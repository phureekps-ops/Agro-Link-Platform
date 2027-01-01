const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const DF = require('../lib/districtFee');

/**
 * ทีมงาน: คำสั่งซื้อ เรื่องที่ส่งให้ชี้ขาด และค่าธรรมเนียมของตลาดหลายหมวด ช่วง 2 (grant_market_order_mk2.sql)
 *   orders (/admin/market/orders · หน้าที่ market)
 *     GET / ?tab=cases|open|done&q= · GET /:id · POST /:id/changes/:h/decide { approve, lines?, waive_shipping?, answer } · GET|PUT /settings
 *   fees (/admin/market-fees · หน้าที่ finance) · POST /district { district?, sale?, freight?, note } อัตราเฉพาะตลาดสดอำเภอ · PUT /district/box { box_ok } (lib/districtFee.js)
 *     GET / ?status=&q= · POST /rates { category_code, fee_percent, note } · POST /:id/confirm|reject|waive { note } · POST /:id/credit { ref }
 */
const { fail, bad, str, num, text, isUuid } = M;
const by = (req) => (req.admin ? req.admin.displayName || req.admin.email : 'platform');
const db = (req, fn, tx) => withSessionContext('platform', req.subject.subjectId, (c) => (tx ? txn(c, () => fn(c)) : fn(c)));
const read = (fn) => wrap((req) => db(req, (c) => fn(c, req)));
const save = (fn) => wrap((req) => S.again(() => db(req, async (c) => { const r = await fn(c, req, req.body || {}); await logAccess(c, 'write', 'market', null); return r; }, true)));
const pageOf = (req) => Math.min(Math.max(Number.parseInt(req.query.page, 10) || 1, 1), 1000);
const like = (req) => str(req.query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&');

const orders = express.Router(); orders.use(requireAuth, requirePlatform);
const CASES = `EXISTS (SELECT 1 FROM market.sale_change h WHERE h.sale_id = s.sale_id AND h.status = 'escalated')`;
const TABS = { cases: CASES, open: `s.status IN ('placed', 'priced', 'confirmed')`, done: `s.status IN ('completed', 'rejected', 'cancelled', 'expired')` };
const SETTINGS = [['quote_minutes', 5, 1440], ['confirm_hours', 1, 168], ['pay_hours', 1, 336], ['accept_days', 1, 30], ['return_days', 0, 60], ['answer_days', 1, 30], ['fee_due_days', 1, 90], ['tail_answer_hours', 1, 72], ['tail_eta_hours', 1, 168], ['deposit_days', 1, 30], ['dispute_days', 1, 60]];
orders.get('/', read(async (c, req) => {
  const page = pageOf(req); const tab = str(req.query.tab);
  const rows = (await c.query(`SELECT ${S.LIST_COLS}, count(*) OVER ()::int AS n FROM ${S.LIST_FROM} WHERE ($1 = '' OR s.sale_no ILIKE '%' || $1 || '%' OR s.buyer_name ILIKE '%' || $1 || '%' OR o.org_name ILIKE '%' || $1 || '%') ${TABS[tab] ? `AND ${TABS[tab]}` : ''} ORDER BY s.created_at DESC, s.sale_no DESC LIMIT 30 OFFSET $2`, [like(req), (page - 1) * 30])).rows;
  const n = (await c.query(`SELECT count(*)::int AS all, count(*) FILTER (WHERE ${CASES})::int AS cases, count(*) FILTER (WHERE ${TABS.open})::int AS open, count(*) FILTER (WHERE s.status = 'completed')::int AS completed, COALESCE(sum(m.goods) FILTER (WHERE s.status = 'completed'), 0)::float8 AS goods FROM market.sale s JOIN market.v_sale_money m USING (sale_id)`)).rows[0];
  return { orders: rows.map(({ n: _n, ...r }) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] })), total: rows.length ? rows[0].n : 0, page, size: 30, counts: n, settings: await S.setting(c) };
}));
orders.get('/settings', read((c) => S.setting(c)));
orders.put('/settings', save(async (c, req, b) => {
  const v = SETTINGS.map(([k, min, max]) => { const n = num(b[k], k, { dp: 0, max }); if (n < min) bad(k); return n; });
  await c.query(`UPDATE market.setting SET ${SETTINGS.map(([k], i) => `${k} = $${i + 1}`).join(', ')}, updated_by = $${v.length + 1}, updated_at = now() WHERE id = 1`, [...v, by(req)]); await M.log(c, { subject: 'setting', id: 'orders', action: 'updated', detail: { name: 'เวลาของขั้นตอนสั่งซื้อ' }, actor: by(req) }); return S.setting(c);
}));
const saleOf = async (c, id, lock) => (isUuid(id) ? (await c.query(`SELECT * FROM market.sale WHERE sale_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0] : null) || fail(404, 'order_not_found');
orders.get('/:id', read(async (c, req) => { const s = await saleOf(c, req.params.id); await logAccess(c, 'read', 'market.sale', s.sale_id); return S.view(c, s, 'team'); }));
orders.post('/:id/changes/:h/decide', save(async (c, req, b) => { const s = await saleOf(c, req.params.id, true); await S.decide(c, s, req.params.h, b, `team:${by(req)}`); return S.view(c, s, 'team'); }));

const fees = express.Router(); fees.use(requireAuth, requirePlatform);
async function list(c, req) {
  const page = pageOf(req); const st = str(req.query.status); const cond = { due: `f.status = 'due'`, reported: `f.status = 'reported'`, paid: `f.status = 'paid'`, credit: 'f.credit_amount IS NOT NULL AND f.credited_at IS NULL', closed: `f.status IN ('waived', 'reversed')` }[st];
  const rows = (await c.query(`SELECT f.charge_id, f.charge_no, COALESCE(s.sale_no, k.booking_no) AS sale_no, f.sale_id, f.booking_id, o.org_name AS seller, f.base_amount::float8 AS base_amount, f.fee_amount::float8 AS fee_amount, f.status, to_char(f.due_date, 'YYYY-MM-DD') AS due_date, f.status = 'due' AND f.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date AS overdue, to_char(f.paid_on, 'YYYY-MM-DD') AS paid_on, f.bank_ref, f.decision_note, f.decided_by, f.credit_amount::float8 AS credit_amount, f.credit_ref, f.credited_at, f.created_at, count(*) OVER ()::int AS n
     FROM market.fee_charge f LEFT JOIN market.sale s USING (sale_id) LEFT JOIN market.booking k USING (booking_id) JOIN identity.organization o ON o.org_id = f.seller_org_id WHERE ($1 = '' OR f.charge_no ILIKE '%' || $1 || '%' OR COALESCE(s.sale_no, k.booking_no) ILIKE '%' || $1 || '%' OR o.org_name ILIKE '%' || $1 || '%') ${cond ? `AND ${cond}` : ''} ORDER BY (f.status = 'reported') DESC, f.created_at DESC LIMIT 50 OFFSET $2`, [like(req), (page - 1) * 50])).rows;
  const t = (await c.query(`SELECT COALESCE(sum(fee_amount) FILTER (WHERE status = 'due'), 0)::float8 AS due, COALESCE(sum(fee_amount) FILTER (WHERE status = 'reported'), 0)::float8 AS reported, count(*) FILTER (WHERE status = 'reported')::int AS reported_count, COALESCE(sum(fee_amount) FILTER (WHERE status = 'paid'), 0)::float8 AS paid, COALESCE(sum(credit_amount) FILTER (WHERE credited_at IS NULL), 0)::float8 AS credit FROM market.fee_charge`)).rows[0];
  const rates = (await c.query(`SELECT k.category_code, k.name_th, market.fee_now(k.category_code)::float8 AS fee_percent, (SELECT json_agg(json_build_object('fee_percent', r.fee_percent, 'from', r.effective_from, 'by', r.created_by, 'note', r.note) ORDER BY r.effective_from DESC) FROM market.fee_rate r WHERE r.category_code = k.category_code) AS history FROM market.category k ORDER BY k.sort_order, k.name_th`)).rows;
  return { rates: rates.map((r) => ({ ...r, history: r.history || [] })), district: await DF.view(c), charges: rows.map(({ n: _n, ...r }) => r), total: rows.length ? rows[0].n : 0, page, size: 50, totals: t };
}
fees.get('/', read(list));
fees.post('/rates', save(async (c, req, b) => {
  const code = str(b.category_code); if (!(await c.query('SELECT 1 FROM market.category WHERE category_code = $1', [code])).rowCount) fail(404, 'category_not_found'); const pct = num(b.fee_percent, 'fee_percent', { dp: 2, max: 20 });
  await c.query('INSERT INTO market.fee_rate (category_code, fee_percent, note, created_by) VALUES ($1, $2, $3, $4)', [code, pct, text(b.note, 'note', 0, 300), by(req)]); await M.log(c, { subject: 'category', id: code, action: 'fee_rate', detail: { fee_percent: pct }, actor: by(req) }); return list(c, req);
}));
fees.post('/district', save(async (c, req, b) => { await DF.save(c, b, by(req)); return list(c, req); }));
fees.put('/district/box', save(async (c, req, b) => { await DF.setBox(c, b.box_ok, by(req)); return list(c, req); }));
const chargeOf = async (c, id) => (isUuid(id) ? (await c.query('SELECT * FROM market.fee_charge WHERE charge_id = $1 FOR UPDATE', [id])).rows[0] : null) || fail(404, 'charge_not_found');
const NEXT = { confirm: ['paid', ['due', 'reported']], reject: ['due', ['reported']], waive: ['waived', ['due', 'reported']] };
for (const [act, [status, from]] of Object.entries(NEXT)) fees.post(`/:id/${act}`, save(async (c, req, b) => {
  const f = await chargeOf(c, req.params.id); if (!from.includes(f.status)) fail(409, 'wrong_status', { status: f.status }); const note = text(b.note, 'note', act === 'confirm' && f.status === 'reported' ? 0 : 3, 500);
  await c.query(`UPDATE market.fee_charge SET status = $2, decided_by = $3, decided_at = CASE WHEN $2 = 'due' THEN NULL ELSE now() END, decision_note = $4 WHERE charge_id = $1`, [f.charge_id, status, by(req), note]);
  await M.log(c, { org: f.seller_org_id, subject: 'fee', id: f.charge_id, action: `fee_${act}`, detail: { name: f.charge_no, amount: Number(f.fee_amount), reason: note }, actor: `team:${by(req)}` }); return list(c, req);
}));
fees.post('/:id/credit', save(async (c, req, b) => {
  const f = await chargeOf(c, req.params.id); if (!f.credit_amount || f.credited_at) fail(409, 'no_credit'); await c.query('UPDATE market.fee_charge SET credit_ref = $2, credited_at = now(), decided_by = $3 WHERE charge_id = $1', [f.charge_id, text(b.ref, 'ref', 3, 80), by(req)]);
  await M.log(c, { org: f.seller_org_id, subject: 'fee', id: f.charge_id, action: 'fee_credited', detail: { name: f.charge_no, amount: Number(f.credit_amount) }, actor: `team:${by(req)}` }); return list(c, req);
}));
module.exports = { orders, fees };
