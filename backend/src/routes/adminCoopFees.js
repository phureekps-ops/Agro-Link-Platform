const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const CP = require('../lib/coopPlan');
const CF = require('../lib/coopFees');

/**
 * แพ็กเกจพอร์ทัลสหกรณ์ T3 — ทีมงาน · mount ที่ /admin
 *   GET  /admin/coop-fees/settings · PUT { rice_sale_fee_percent: { free, pro, max }, sale_fee_due_days, carbon_share_percent }
 *        บันทึกแล้วปรับอัตราส่วนแบ่งของโครงการคาร์บอนของสหกรณ์ทุกโครงการให้ตรง (คำสั่งซื้อที่จับคู่แล้วคงอัตราเดิม)
 *   GET  /admin/coop-fees/charges?status=           ค่าธรรมเนียมการขายข้าวของสหกรณ์
 *   POST /admin/coop-fees/charges/:id/confirm | reject { note } | waive { note }
 */
const router = express.Router();
router.use('/coop-fees', requireAuth, requirePlatform);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
const send = (res, next, err) => (err && err.body && Number.isInteger(err.status) ? res.status(err.status).json(err.body) : next(err));
const pick = (s) => ({
  rice_sale_fee_percent: CF.rates(s), sale_fee_due_days: s.sale_fee_due_days, carbon_share_percent: Number(s.carbon_share_percent),
  updated_by: s.updated_by, updated_at: s.updated_at,
});

router.get('/coop-fees/settings', async (req, res, next) => {
  try { res.json(await db(req, async (c) => pick(await CP.settings(c)))); } catch (err) { send(res, next, err); }
});

router.put('/coop-fees/settings', async (req, res, next) => {
  const b = req.body || {};
  const r = b.rice_sale_fee_percent || {};
  try {
    const rates = {};
    CP.TIERS.forEach((t) => {
      const n = Number(r[t]);
      if (!(Number.isFinite(n) && n >= 0 && n <= 20)) throw CF.httpErr(400, 'invalid_rice_sale_fee_percent', { tier: t });
      rates[t] = CF.r2(n);
    });
    const days = Number(b.sale_fee_due_days);
    const carbon = Number(b.carbon_share_percent);
    if (!(Number.isInteger(days) && days >= 1 && days <= 90)) throw CF.httpErr(400, 'invalid_due_days');
    if (!(Number.isFinite(carbon) && carbon >= 0 && carbon <= 50)) throw CF.httpErr(400, 'invalid_carbon_share_percent');
    const out = await db(req, async (c) => {
      await c.query('BEGIN');
      try {
        const s = (await c.query(
          `UPDATE saas.plan_setting SET rice_sale_fee_percent = $1, sale_fee_due_days = $2, carbon_share_percent = $3, updated_by = $4, updated_at = now()
            WHERE id = 1 RETURNING *`, [JSON.stringify(rates), days, CF.r2(carbon), by(req)],
        )).rows[0];
        const synced = (await c.query(
          `UPDATE carbon.carbon_project SET platform_fee_pct = $1, updated_at = now()
            WHERE org_role_type = 'Cooperative' AND platform_fee_pct IS DISTINCT FROM $1::numeric`, [CF.r2(carbon)],
        )).rowCount;
        await logAccess(c, 'write', 'saas.plan_setting', null);
        await c.query('COMMIT');
        return { ...pick(s), carbon_projects_synced: synced };
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

router.get('/coop-fees/charges', async (req, res, next) => {
  const status = str(req.query.status);
  try {
    if (status && !['due', 'reported', 'paid', 'waived'].includes(status)) throw CF.httpErr(400, 'invalid_status');
    const rows = await db(req, async (c) => (await c.query(
      `SELECT f.charge_id, f.charge_no, f.coop_org_id, co.org_name AS coop_name, f.tier, f.base_amount, f.fee_percent, f.fee_amount, f.status, f.settled_via,
              to_char(f.due_date, 'YYYY-MM-DD') AS due_date, to_char(f.paid_on, 'YYYY-MM-DD') AS paid_on, f.bank_ref, f.report_note, f.reported_at,
              f.decided_at, f.decision_note, f.created_at, i.invoice_no, r.product_form, r.round_no, b.org_name AS buyer_name
         FROM procurement.coop_sale_fee_charge f
         JOIN identity.organization co ON co.org_id = f.coop_org_id
         JOIN procurement.rice_invoice i ON i.invoice_id = f.invoice_id
         JOIN procurement.sourcing_round r ON r.round_id = i.round_id
         JOIN identity.organization b ON b.org_id = i.payer_org_id
        WHERE ($1 = '' OR f.status = $1)
        ORDER BY CASE f.status WHEN 'reported' THEN 0 WHEN 'due' THEN 1 ELSE 2 END, f.due_date, f.created_at DESC
        LIMIT 500`, [status],
    )).rows);
    res.json(rows);
  } catch (err) { send(res, next, err); }
});

async function decide(req, res, next, action) {
  const note = str(req.body && req.body.note).slice(0, 500) || null;
  const from = { confirm: ['reported', 'due'], reject: ['reported'], waive: ['due', 'reported'] }[action];
  const to = { confirm: 'paid', reject: 'due', waive: 'waived' }[action];
  try {
    if (!UUID_RE.test(str(req.params.id))) throw CF.httpErr(404, 'charge_not_found');
    if ((action === 'waive' || action === 'reject') && !note) throw CF.httpErr(400, 'note_required');
    const out = await db(req, async (c) => {
      const cur = (await c.query('SELECT status FROM procurement.coop_sale_fee_charge WHERE charge_id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!cur) throw CF.httpErr(404, 'charge_not_found');
      if (!from.includes(cur.status)) throw CF.httpErr(409, 'charge_status_conflict', { current_status: cur.status });
      const r = (await c.query(
        `UPDATE procurement.coop_sale_fee_charge
            SET status = $2, decided_at = now(), decided_by_subject_id = $3, decision_note = $4,
                settled_via = CASE WHEN $2 = 'paid' THEN 'transfer' ELSE settled_via END,
                paid_on = CASE WHEN $2 = 'paid' THEN COALESCE(paid_on, (now() AT TIME ZONE 'Asia/Bangkok')::date) WHEN $2 = 'due' THEN NULL ELSE paid_on END,
                bank_ref = CASE WHEN $2 = 'due' THEN NULL ELSE bank_ref END
          WHERE charge_id = $1 RETURNING charge_id, charge_no, status`, [req.params.id, to, req.subject.subjectId || null, note],
      )).rows[0];
      await logAccess(c, 'write', 'procurement.coop_sale_fee_charge', r.charge_id);
      return r;
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
}
router.post('/coop-fees/charges/:id/confirm', (req, res, next) => decide(req, res, next, 'confirm'));
router.post('/coop-fees/charges/:id/reject', (req, res, next) => decide(req, res, next, 'reject'));
router.post('/coop-fees/charges/:id/waive', (req, res, next) => decide(req, res, next, 'waive'));

module.exports = router;
