/**
 * บัญชีรับเงินและค่าธรรมเนียมของผู้ขาย ใช้ร่วมกันระหว่างพอร์ทัลร้านค้าและพอร์ทัลที่พัก (เดิมอยู่ใน routes/marketSales.js)
 *   GET|PUT /account · GET /fees · POST /fees/:id/report { bank_ref, paid_on } — เฉพาะเจ้าของร้าน
 * ยอดค่าธรรมเนียมหนึ่งใบมาจากคำสั่งซื้อหรือการจอง (ref_no) องค์กรที่มีทั้งสองอย่างเห็นรวมในหน้าเดียว
 */
const M = require('./marketCore');
const S = require('./marketSale');

const { fail, bad, str, text, isUuid } = M;
const account = async (c, me) => ({ account: (await c.query('SELECT promptpay_id, bank_name, account_no, account_name, updated_at FROM market.seller_account WHERE org_id = $1', [me])).rows[0] || null });
async function saveAccount(c, me, x, b) {
  const pp = str(b.promptpay_id).replace(/[\s-]/g, '') || null; if (pp && !/^(0\d{9}|\d{13})$/.test(pp)) bad('promptpay_id'); const bank = text(b.bank_name, 'bank_name', 0, 80); const no = str(b.account_no).replace(/\s/g, '') || null; if (no && !/^[0-9-]{8,20}$/.test(no)) bad('account_no');
  if (Boolean(bank) !== Boolean(no)) bad(bank ? 'account_no' : 'bank_name'); if (!pp && !no) bad('promptpay_id');
  await c.query(`INSERT INTO market.seller_account (org_id, promptpay_id, bank_name, account_no, account_name) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (org_id) DO UPDATE SET promptpay_id = $2, bank_name = $3, account_no = $4, account_name = $5, updated_at = now()`, [me, pp, bank, no, text(b.account_name, 'account_name', 2, 120)]);
  await M.log(c, { org: me, subject: 'account', id: me, action: 'updated', detail: { name: 'บัญชีรับเงิน' }, actor: x.actor }); return account(c, me);
}
const fees = async (c, me) => ({
  rates: (await c.query(`SELECT k.category_code, k.name_th, market.fee_now(k.category_code)::float8 AS fee_percent FROM market.category k WHERE EXISTS (SELECT 1 FROM market.product p WHERE p.org_id = $1 AND p.category_code = k.category_code) OR EXISTS (SELECT 1 FROM market.stay_place p WHERE p.org_id = $1 AND p.category_code = k.category_code) OR EXISTS (SELECT 1 FROM market.car_type p WHERE p.org_id = $1 AND p.category_code = k.category_code) ORDER BY k.sort_order`, [me])).rows,
  district: await require('./districtFee').ofSeller(c, me), // eslint-disable-line global-require
  charges: (await c.query(`SELECT f.charge_id, f.charge_no, COALESCE(s.sale_no, k.booking_no) AS sale_no, f.sale_id, f.booking_id, f.base_amount::float8 AS base_amount, f.fee_amount::float8 AS fee_amount, f.status, to_char(f.due_date, 'YYYY-MM-DD') AS due_date, f.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date AND f.status = 'due' AS overdue, f.bank_ref, f.decision_note, f.credit_amount::float8 AS credit_amount, f.credited_at, f.created_at FROM market.fee_charge f LEFT JOIN market.sale s USING (sale_id) LEFT JOIN market.booking k USING (booking_id) WHERE f.seller_org_id = $1 ORDER BY f.created_at DESC LIMIT 300`, [me])).rows,
  due: (await c.query(`SELECT COALESCE(sum(fee_amount) FILTER (WHERE status = 'due'), 0)::float8 AS due, COALESCE(sum(fee_amount) FILTER (WHERE status = 'reported'), 0)::float8 AS reported, COALESCE(sum(credit_amount) FILTER (WHERE credited_at IS NULL), 0)::float8 AS credit FROM market.fee_charge WHERE seller_org_id = $1`, [me])).rows[0],
  payment_instructions: ((await c.query('SELECT payment_instructions FROM procurement.seller_fee_config WHERE id')).rows[0] || {}).payment_instructions || null,
});
async function reportFee(c, me, x, id, b) {
  const f = isUuid(id) ? (await c.query('SELECT * FROM market.fee_charge WHERE charge_id = $1 AND seller_org_id = $2 FOR UPDATE', [id, me])).rows[0] : null; if (!f) fail(404, 'charge_not_found'); if (!['due', 'reported'].includes(f.status)) fail(409, 'wrong_status', { status: f.status });
  const on = str(b.paid_on); if (!M.isDate(on) || on > S.today()) bad('paid_on');
  await c.query(`UPDATE market.fee_charge SET status = 'reported', bank_ref = $2, paid_on = $3, reported_at = now(), decision_note = NULL WHERE charge_id = $1`, [f.charge_id, text(b.bank_ref, 'bank_ref', 3, 80), on]);
  await M.log(c, { org: me, subject: 'fee', id: f.charge_id, action: 'fee_reported', detail: { name: f.charge_no, amount: Number(f.fee_amount) }, actor: x.actor }); return fees(c, me);
}
function mount(router, { needOwner, read, write }) {
  router.get('/account', read((c, me, x, req) => { needOwner(req); return account(c, me); }));
  router.put('/account', write((c, me, x, req, b) => { needOwner(req); return saveAccount(c, me, x, b); }));
  router.get('/fees', read((c, me, x, req) => { needOwner(req); return fees(c, me); }));
  router.post('/fees/:id/report', write((c, me, x, req, b) => { needOwner(req); return reportFee(c, me, x, req.params.id, b); }));
}
module.exports = { mount };
