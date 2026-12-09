const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const CP = require('../lib/coopPlan');
const CF = require('../lib/coopFees');

/**
 * แพ็กเกจพอร์ทัลสหกรณ์ T3 (db/grant_coop_fees_t3.sql) — ฝั่งสหกรณ์ · mount ที่ /coop-fees (ใช้ได้ทั้งพอร์ทัลสหกรณ์และพอร์ทัลตลาดข้าว)
 *   GET  /coop-fees                         อัตราค่าธรรมเนียมการขายข้าวตามแพ็กเกจ · อัตราของสหกรณ์ตอนนี้ · ส่วนแบ่งคาร์บอน · ยอดค่าธรรมเนียม
 *   POST /coop-fees/charges/:id/report      { paid_on, bank_ref, note? } — แจ้งโอน → ทีมงานยืนยัน
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const send = (res, next, err) => (err && err.body && Number.isInteger(err.status) ? res.status(err.status).json(err.body) : next(err));
const coop = (req, fn) => withSessionContext('organization', req.subject.subjectId, async (c) => {
  const p = await CP.loadPlan(c, req.subject.subjectId);
  if (!p) throw CF.httpErr(404, 'cooperative_subject_required');
  return fn(c, req.subject.subjectId, CP.effective(p));
});

router.get('/', async (req, res, next) => {
  try {
    const out = await coop(req, async (c, me, eff) => {
      const s = await CP.settings(c);
      const rates = CF.rates(s);
      const charges = (await c.query(
        `SELECT f.charge_id, f.charge_no, f.tier, f.base_amount, f.fee_percent, f.fee_amount, f.status, to_char(f.due_date, 'YYYY-MM-DD') AS due_date,
                to_char(f.paid_on, 'YYYY-MM-DD') AS paid_on, f.bank_ref, f.report_note, f.reported_at, f.decision_note, f.created_at,
                i.invoice_no, i.paid_at, r.product_form, r.round_no, o.org_name AS buyer_name
           FROM procurement.coop_sale_fee_charge f
           JOIN procurement.rice_invoice i ON i.invoice_id = f.invoice_id
           JOIN procurement.sourcing_round r ON r.round_id = i.round_id
           JOIN identity.organization o ON o.org_id = i.payer_org_id
          WHERE f.coop_org_id = $1 ORDER BY f.created_at DESC LIMIT 300`, [me],
      )).rows;
      await logAccess(c, 'read', 'procurement.coop_sale_fee_charge', me);
      return {
        tier: eff.tier, rates, my_rate: rates[eff.tier], carbon_share_percent: Number(s.carbon_share_percent), carbon_access: CP.accessFor(eff, 'carbon'),
        due_days: s.sale_fee_due_days, payment_note: s.payment_note,
        outstanding: CF.r2(charges.filter((x) => ['due', 'reported'].includes(x.status)).reduce((a, x) => a + Number(x.fee_amount), 0)),
        charges,
      };
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

router.post('/charges/:id/report', async (req, res, next) => {
  const b = req.body || {};
  const paidOn = str(b.paid_on);
  const ref = str(b.bank_ref);
  const note = str(b.note) || null;
  try {
    if (!UUID_RE.test(str(req.params.id))) throw CF.httpErr(404, 'charge_not_found');
    if (!DATE_RE.test(paidOn) || paidOn > todayBkk()) throw CF.httpErr(400, 'invalid_paid_on');
    if (ref.length < 2 || ref.length > 120) throw CF.httpErr(400, 'invalid_bank_ref');
    if (note && note.length > 500) throw CF.httpErr(400, 'invalid_note');
    const out = await coop(req, async (c, me) => {
      const r = (await c.query(
        `UPDATE procurement.coop_sale_fee_charge SET status = 'reported', paid_on = $3, bank_ref = $4, report_note = $5, reported_at = now()
          WHERE charge_id = $1 AND coop_org_id = $2 AND status = 'due' RETURNING charge_id, charge_no, status`, [req.params.id, me, paidOn, ref, note],
      )).rows[0];
      if (!r) throw CF.httpErr(409, 'charge_not_due');
      await logAccess(c, 'write', 'procurement.coop_sale_fee_charge', r.charge_id);
      return r;
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

module.exports = router;
