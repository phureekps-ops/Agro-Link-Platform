const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const MF = require('../lib/machineryFee');
const MP = require('../lib/machineryPick');

/**
 * แพ็กเกจพอร์ทัลสหกรณ์ T2 — ทีมงาน · mount ที่ /admin
 *   GET  /admin/machinery-fees/charges?status=                 ค่าธรรมเนียมการใช้บริการเครื่องจักรกล (ผู้ให้บริการจ่าย)
 *   POST /admin/machinery-fees/charges/:id/confirm | reject { note } | waive { note }   (ลำดับเดียวกับค่าธรรมเนียมขนส่ง)
 *   GET  /admin/machinery-fees/settings · PUT { fee_percent, coop_share_percent, due_days, payment_instructions }
 *   GET  /admin/coop-fee-shares                                ส่วนแบ่งสหกรณ์ที่รอโอน (ผู้ให้บริการจ่ายแล้ว) รายสหกรณ์ + ยอดสะสม
 *   POST /admin/coop-fee-payouts                               { coop_org_id, paid_on, bank_ref, note? } — โอนส่วนแบ่งที่รอโอนทั้งหมดของสหกรณ์
 *   GET  /admin/coop-fee-payouts?coop_org_id=
 */
const router = express.Router();
router.use(['/machinery-fees', '/coop-fee-shares', '/coop-fee-payouts'], requireAuth, requirePlatform);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
const send = (res, next, err) => (err && err.body && Number.isInteger(err.status) ? res.status(err.status).json(err.body) : next(err));

router.get('/machinery-fees/charges', async (req, res, next) => {
  const status = str(req.query.status);
  try {
    if (status && !['due', 'reported', 'paid', 'waived'].includes(status)) throw MF.httpErr(400, 'invalid_status');
    const rows = await db(req, async (c) => (await c.query(
      `SELECT c.charge_id, c.charge_no, c.booking_id, c.provider_org_id, o.org_name AS provider_name, b.label_th, f.full_name AS farmer_name,
              to_char(b.completed_on, 'YYYY-MM-DD') AS completed_on, c.base_amount, c.fee_percent, c.fee_amount, c.status, c.settled_via,
              to_char(c.due_date, 'YYYY-MM-DD') AS due_date, to_char(c.paid_on, 'YYYY-MM-DD') AS paid_on, c.bank_ref, c.evidence_url, c.report_note,
              c.reported_at, c.decided_at, c.decision_note, c.created_at, c.coop_org_id, co.org_name AS coop_name, c.coop_share_percent,
              c.coop_share_amount, c.coop_payout_id
         FROM procurement.machinery_fee_charge c
         JOIN marketplace.machinery_booking b ON b.booking_id = c.booking_id
         JOIN identity.farmer f ON f.farmer_id = b.farmer_id
         JOIN identity.organization o ON o.org_id = c.provider_org_id
         LEFT JOIN identity.organization co ON co.org_id = c.coop_org_id
        WHERE ($1 = '' OR c.status = $1)
        ORDER BY CASE c.status WHEN 'reported' THEN 0 WHEN 'due' THEN 1 ELSE 2 END, c.due_date, c.created_at DESC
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
    if (!UUID_RE.test(str(req.params.id))) throw MF.httpErr(404, 'charge_not_found');
    if ((action === 'waive' || action === 'reject') && !note) throw MF.httpErr(400, 'note_required');
    const out = await db(req, async (c) => {
      const cur = (await c.query('SELECT status FROM procurement.machinery_fee_charge WHERE charge_id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!cur) throw MF.httpErr(404, 'charge_not_found');
      if (!from.includes(cur.status)) throw MF.httpErr(409, 'charge_status_conflict', { current_status: cur.status });
      const r = (await c.query(
        `UPDATE procurement.machinery_fee_charge
            SET status = $2, decided_at = now(), decided_by_subject_id = $3, decision_note = $4,
                settled_via = CASE WHEN $2 = 'paid' THEN 'transfer' ELSE settled_via END,
                paid_on = CASE WHEN $2 = 'paid' THEN COALESCE(paid_on, (now() AT TIME ZONE 'Asia/Bangkok')::date) WHEN $2 = 'due' THEN NULL ELSE paid_on END,
                bank_ref = CASE WHEN $2 = 'due' THEN NULL ELSE bank_ref END
          WHERE charge_id = $1 RETURNING charge_id, charge_no, status, coop_org_id, coop_share_amount, coop_payout_id`,
        [req.params.id, to, req.subject.subjectId || null, note],
      )).rows[0];
      await logAccess(c, 'write', 'procurement.machinery_fee_charge', r.charge_id);
      return { ...r, share_status: MF.shareStatus(r) };
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
}
router.post('/machinery-fees/charges/:id/confirm', (req, res, next) => decide(req, res, next, 'confirm'));
router.post('/machinery-fees/charges/:id/reject', (req, res, next) => decide(req, res, next, 'reject'));
router.post('/machinery-fees/charges/:id/waive', (req, res, next) => decide(req, res, next, 'waive'));

router.get('/machinery-fees/settings', async (req, res, next) => {
  try { res.json(await db(req, (c) => MF.settings(c))); } catch (err) { send(res, next, err); }
});

/** AI คัดรถให้เกษตรกรพิจารณา (lib/machineryPick.js): สวิตช์ โควตา งบ และผลการใช้เดือนนี้ */
router.get('/machinery-fees/ai', async (req, res, next) => {
  try { res.json(await db(req, (c) => MP.report(c))); } catch (err) { send(res, next, err); }
});
router.put('/machinery-fees/ai', async (req, res, next) => {
  try { res.json(await db(req, async (c) => { const r = await MP.saveSetting(c, req.body || {}, by(req)); await logAccess(c, 'write', 'procurement.machinery_fee_setting', null); return r; })); } catch (err) { send(res, next, err); }
});

router.put('/machinery-fees/settings', async (req, res, next) => {
  const b = req.body || {};
  const fee = Number(b.fee_percent);
  const share = Number(b.coop_share_percent);
  const days = Number(b.due_days);
  const pay = str(b.payment_instructions) || null;
  try {
    if (!(Number.isFinite(fee) && fee >= 0 && fee <= 20)) throw MF.httpErr(400, 'invalid_fee_percent');
    if (!(Number.isFinite(share) && share >= 0 && share <= 100)) throw MF.httpErr(400, 'invalid_coop_share_percent');
    if (!(Number.isInteger(days) && days >= 1 && days <= 90)) throw MF.httpErr(400, 'invalid_due_days');
    if (pay && pay.length > 1000) throw MF.httpErr(400, 'invalid_payment_instructions');
    const out = await db(req, async (c) => {
      const r = (await c.query(
        `UPDATE procurement.machinery_fee_setting SET fee_percent = $1, coop_share_percent = $2, due_days = $3, payment_instructions = $4,
                updated_by = $5, updated_at = now() WHERE id = 1 RETURNING *`, [MF.r2(fee), MF.r2(share), days, pay, by(req)],
      )).rows[0];
      await logAccess(c, 'write', 'procurement.machinery_fee_setting', null);
      return r;
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

router.get('/coop-fee-shares', async (req, res, next) => {
  try {
    const rows = await db(req, async (c) => (await c.query(
      `SELECT c.coop_org_id, o.org_name AS coop_name,
              COALESCE(sum(c.coop_share_amount) FILTER (WHERE c.status = 'paid' AND c.coop_payout_id IS NULL), 0) AS payable,
              count(*) FILTER (WHERE c.status = 'paid' AND c.coop_payout_id IS NULL)::int AS payable_charges,
              COALESCE(sum(c.coop_share_amount) FILTER (WHERE c.status IN ('due', 'reported')), 0) AS accrued,
              COALESCE(sum(c.coop_share_amount) FILTER (WHERE c.coop_payout_id IS NOT NULL), 0) AS paid
         FROM procurement.machinery_fee_charge c JOIN identity.organization o ON o.org_id = c.coop_org_id
        WHERE c.coop_org_id IS NOT NULL AND c.status <> 'waived'
        GROUP BY c.coop_org_id, o.org_name
        ORDER BY payable DESC, accrued DESC, o.org_name LIMIT 500`,
    )).rows.map((r) => ({ ...r, payable: Number(r.payable), accrued: Number(r.accrued), paid: Number(r.paid) })));
    res.json(rows);
  } catch (err) { send(res, next, err); }
});

router.post('/coop-fee-payouts', async (req, res, next) => {
  const b = req.body || {};
  const coopId = str(b.coop_org_id);
  const paidOn = str(b.paid_on);
  const ref = str(b.bank_ref);
  const note = str(b.note) || null;
  try {
    if (!UUID_RE.test(coopId)) throw MF.httpErr(404, 'coop_not_found');
    if (!DATE_RE.test(paidOn) || paidOn > MF.todayBkk()) throw MF.httpErr(400, 'invalid_paid_on');
    if (ref.length < 2 || ref.length > 120) throw MF.httpErr(400, 'invalid_bank_ref');
    if (note && note.length > 500) throw MF.httpErr(400, 'invalid_note');
    const out = await db(req, async (c) => {
      await c.query('BEGIN');
      try {
        const due = (await c.query(
          `SELECT charge_id, coop_share_amount FROM procurement.machinery_fee_charge
            WHERE coop_org_id = $1 AND status = 'paid' AND coop_payout_id IS NULL AND coop_share_amount > 0 FOR UPDATE`, [coopId],
        )).rows;
        if (!due.length) throw MF.httpErr(409, 'nothing_payable');
        const amount = MF.r2(due.reduce((x, r) => x + Number(r.coop_share_amount), 0));
        const p = (await c.query(
          `INSERT INTO procurement.coop_fee_payout (payout_no, coop_org_id, amount, charges, paid_on, bank_ref, note, created_by)
           VALUES ('AGL-CPO-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYY') || '-' || lpad(nextval('procurement.coop_fee_payout_seq')::text, 5, '0'),
                   $1, $2, $3, $4, $5, $6, $7)
           RETURNING payout_id, payout_no, coop_org_id, amount, charges, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, bank_ref, note, created_at`,
          [coopId, amount, due.length, paidOn, ref, note, by(req)],
        )).rows[0];
        await c.query('UPDATE procurement.machinery_fee_charge SET coop_payout_id = $1 WHERE charge_id = ANY($2::uuid[])', [p.payout_id, due.map((r) => r.charge_id)]);
        await logAccess(c, 'write', 'procurement.coop_fee_payout', p.payout_id);
        await c.query('COMMIT');
        return p;
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
    });
    res.status(201).json(out);
  } catch (err) { send(res, next, err); }
});

router.get('/coop-fee-payouts', async (req, res, next) => {
  const coopId = str(req.query.coop_org_id);
  try {
    if (coopId && !UUID_RE.test(coopId)) throw MF.httpErr(400, 'invalid_coop_org_id');
    const rows = await db(req, async (c) => (await c.query(
      `SELECT p.payout_id, p.payout_no, p.coop_org_id, o.org_name AS coop_name, p.amount, p.charges, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on,
              p.bank_ref, p.note, p.created_by, p.created_at
         FROM procurement.coop_fee_payout p JOIN identity.organization o ON o.org_id = p.coop_org_id
        WHERE ($1::text = '' OR p.coop_org_id::text = $1) ORDER BY p.created_at DESC LIMIT 300`, [coopId],
    )).rows);
    res.json(rows);
  } catch (err) { send(res, next, err); }
});

module.exports = router;
