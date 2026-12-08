const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const RF = require('../lib/riceFinance');
const FL = require('../lib/freightL3');
const RO = require('../lib/riceOps');
const { loadMe, need } = require('./ricetrade');

const router = express.Router();

/**
 * ระบบรวบรวมข้าว ระยะ 3 — สินเชื่อเพื่อรับซื้อ · ใบแจ้งหนี้ค่าข้าว/ค่าขนส่งแยกบัญชี · การชำระเงิน · สรุปตามบทบาท
 * (db/grant_rice_procurement_phase3.sql) — mount ที่ /ricetrade ต่อจาก routes/ricetrade.js
 *
 * AgroLink ไม่ถือเงิน ไม่อนุมัติสินเชื่อแทน: ระบบบันทึกคำขอ การอนุมัติ การเบิกจ่าย การชำระ และหลักฐาน — เงินโอนนอกระบบ
 *
 *   GET  /lenders                                         ผู้ขาย: ผู้ให้กู้ (บทบาท Lender ที่ผ่าน KYB)
 *   GET  /finance/applications · GET /finance/applications/:id    ผู้ขาย (ของตน) / ผู้ให้กู้ (ที่ยื่นถึงตน)
 *   POST /finance/applications                            ผู้ขาย: ยื่นขอสินเชื่อของใบสั่งซื้อ (ไม่เกินมูลค่าใบสั่งซื้อ)
 *   POST /finance/applications/:id/cancel                 ผู้ขาย: ถอนคำขอที่ยังไม่พิจารณา
 *   POST /finance/applications/:id/decision               ผู้ให้กู้: อนุมัติ (วงเงิน เงื่อนไข ครบกำหนด บัญชีรับชำระ) / ไม่อนุมัติ
 *   POST /finance/applications/:id/disbursements          ผู้ขาย: ขอเบิกงวด + หลักฐาน (ล็อต/ไฟล์) — รวมไม่เกินวงเงิน
 *   POST /finance/disbursements/:id/decision              ผู้ให้กู้: บันทึกการโอน (จ่ายให้ใคร เลขอ้างอิง วันที่) / ไม่อนุมัติงวดนี้
 *   POST /finance/applications/:id/repayments             ผู้ให้กู้: บันทึกการชำระคืนที่ผู้ขายจ่ายเอง
 *   POST /finance/applications/:id/close                  ผู้ให้กู้: ปิดสินเชื่อ (ไม่มียอดค้างและไม่มีงวดรอเบิก)
 *   GET  /invoices/billable                               ผู้ขาย/ผู้ขนส่ง: ใบสั่งซื้อที่มีเที่ยวรับแล้วแต่ยังไม่ออกใบแจ้งหนี้
 *   POST /invoices · POST /invoices/:id/cancel            ผู้ขาย (ค่าข้าว) / ผู้ขนส่ง (ค่าขนส่ง) — ผู้ซื้อเป็นผู้จ่าย
 *                                                         L3: ค่าขนส่งราคาส่งถึง = ผู้ขาย (ผู้จ่ายค่าขนส่ง) จ่าย · รายเที่ยวที่ถึงปลายทาง · บวกค่ารอลงสินค้าอัตโนมัติ
 *   GET  /invoices                                        ที่ออก / ที่ต้องจ่าย / ที่จ่ายเข้าบัญชีผู้ให้กู้
 *   POST /invoices/:id/payments                           ผู้ซื้อ: บันทึกการจ่าย (+ สลิป)
 *   POST /payments/:id/acknowledge                        ผู้รับเงิน: ได้รับ / ไม่ได้รับ (ผู้ให้กู้ได้รับ = หักชำระหนี้อัตโนมัติ)
 *   POST /payments/:id/surplus-returned                   ผู้ให้กู้: บันทึกการคืนส่วนเกินให้ผู้ขาย
 *   GET  /summary                                         ตัวเลขสรุปตามบทบาท (ผู้ขาย ผู้ซื้อ ผู้ให้กู้ ผู้ขนส่ง)
 */
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class HttpError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new HttpError(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    // HttpError ของไฟล์นี้ และของ routes/ricetrade.js (need/loadMe) · RO.OpsError (attachFiles)
    if (err instanceof HttpError || err instanceof RF.FinanceError || err instanceof RO.OpsError
      || (err && err.name === 'Error' && Number.isInteger(err.status) && err.body && err.body.error)) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const needUuid = (v, error) => { if (!UUID_RE.test(String(v || ''))) fail(404, error); };
const parsed = (p) => { if (p.error) fail(400, p.error); return p.value; };
const tx = async (c, fn) => {
  await c.query('BEGIN');
  try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
};
const isLender = async (c, orgId) => !!(await c.query(
  `SELECT 1 FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id
    WHERE o.org_id = $1 AND o.kyb_status = 'Verified' AND r.role_type = 'Lender' AND r.status = 'Verified'`, [orgId],
)).rows[0];

// ---------------------------------------------------------------- สินเชื่อเพื่อรับซื้อ

router.get('/lenders', wrap(async (req, res) => {
  const out = await db(req, async (c) => {
    need(await loadMe(c, req.subject.subjectId), 'supplier');
    return (await c.query(
      `SELECT o.org_id, o.org_name FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id
        WHERE o.kyb_status = 'Verified' AND r.role_type = 'Lender' AND r.status = 'Verified' AND o.org_id <> $1
        ORDER BY o.org_name LIMIT 200`, [req.subject.subjectId],
    )).rows;
  });
  res.json(out);
}));

const APP_COLS = `f.app_id, f.app_no, f.allocation_id, f.supplier_org_id, f.lender_org_id, f.requested_amount, f.purpose, f.supply_plan,
  f.status, f.approved_amount, f.terms, to_char(f.repayment_due, 'YYYY-MM-DD') AS repayment_due, f.repayment_account, f.decision_note,
  f.decided_at, f.closed_at, f.created_at, s.org_name AS supplier_name, l.org_name AS lender_name,
  a.quantity AS po_quantity, a.unit_price AS po_unit_price, (a.quantity * a.unit_price) AS po_value, po.po_number,
  r.round_no, r.product_description, r.product_form, r.rice_type, e.org_name AS buyer_name,
  to_char(r.delivery_from, 'YYYY-MM-DD') AS delivery_from, to_char(r.delivery_to, 'YYYY-MM-DD') AS delivery_to,
  (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed') AS delivered_confirmed`;
const APP_FROM = `procurement.rice_finance_application f
  JOIN procurement.sourcing_allocation a ON a.allocation_id = f.allocation_id
  JOIN procurement.sourcing_round r ON r.round_id = a.round_id
  JOIN identity.organization s ON s.org_id = f.supplier_org_id
  JOIN identity.organization l ON l.org_id = f.lender_org_id
  JOIN identity.organization e ON e.org_id = r.exporter_org_id
  LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id`;
async function withTotals(c, rows) {
  const t = await RF.financeTotals(c, rows.map((x) => x.app_id));
  return rows.map((x) => ({ ...x, totals: t.get(x.app_id) }));
}
/** คำขอที่ผู้เรียกเกี่ยวข้อง: role = supplier | lender */
async function loadApp(c, me, id, lock = false) {
  needUuid(id, 'application_not_found');
  const f = (await c.query(`SELECT * FROM procurement.rice_finance_application WHERE app_id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
  if (!f) fail(404, 'application_not_found');
  const role = f.supplier_org_id === me ? 'supplier' : (f.lender_org_id === me ? 'lender' : null);
  if (!role) fail(404, 'application_not_found');
  return { f, role };
}

router.get('/finance/applications', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const m = await loadMe(c, me);
    if (!m.kyb_verified) fail(403, 'kyb_not_verified');
    const list = (await c.query(`SELECT ${APP_COLS} FROM ${APP_FROM} WHERE f.supplier_org_id = $1 OR f.lender_org_id = $1 ORDER BY f.created_at DESC LIMIT 300`, [me])).rows;
    const rows = await withTotals(c, list);
    return { as_supplier: rows.filter((x) => x.supplier_org_id === me), as_lender: rows.filter((x) => x.lender_org_id === me) };
  });
  res.json(out);
}));

router.get('/finance/applications/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const { f, role } = await loadApp(c, me, req.params.id);
    const app = (await withTotals(c, (await c.query(`SELECT ${APP_COLS} FROM ${APP_FROM} WHERE f.app_id = $1`, [f.app_id])).rows))[0];
    const disbursements = (await c.query(
      `SELECT d.disb_id, d.amount, d.request_note, d.status, d.paid_to, d.transfer_ref, to_char(d.disbursed_on, 'YYYY-MM-DD') AS disbursed_on,
              d.decision_note, d.requested_at, d.decided_at,
              (SELECT COALESCE(json_agg(json_build_object('lot_id', l.lot_id, 'lot_no', l.lot_no, 'product_form', l.product_form, 'rice_type', l.rice_type,
                       'on_hand', l.on_hand, 'quality_status', l.quality_status, 'verification', l.verification, 'province', l.province)), '[]'::json)
                 FROM procurement.rice_lot l WHERE l.lot_id = ANY(d.lot_ids)) AS lots,
              (SELECT COALESCE(json_agg(json_build_object('file_id', x.file_id, 'kind', 'disbursement_evidence')), '[]'::json)
                 FROM procurement.rice_disbursement_file x WHERE x.disb_id = d.disb_id) AS files
         FROM procurement.rice_finance_disbursement d WHERE d.app_id = $1 ORDER BY d.requested_at`, [f.app_id],
    )).rows;
    const repayments = (await c.query(
      `SELECT r.repayment_id, r.amount, to_char(r.paid_on, 'YYYY-MM-DD') AS paid_on, r.source, r.ref, r.note, i.invoice_no
         FROM procurement.rice_finance_repayment r LEFT JOIN procurement.rice_payment p ON p.payment_id = r.payment_id
         LEFT JOIN procurement.rice_invoice i ON i.invoice_id = p.invoice_id WHERE r.app_id = $1 ORDER BY r.paid_on, r.recorded_at`, [f.app_id],
    )).rows;
    const invoices = (await c.query(
      `SELECT i.invoice_id, i.invoice_no, i.quantity, i.net_amount, i.status, to_char(i.due_date, 'YYYY-MM-DD') AS due_date, i.issued_at
         FROM procurement.rice_invoice i WHERE i.finance_app_id = $1 AND i.status <> 'cancelled' ORDER BY i.issued_at`, [f.app_id],
    )).rows;
    await logAccess(c, 'read', 'procurement.rice_finance_application', f.app_id);
    return { ...app, my_role: role, disbursements, repayments, invoices };
  });
  res.json(out);
}));

router.post('/finance/applications', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const v = parsed(RF.readApplication(req.body || {}));
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    if (v.lenderId === me) fail(400, 'lender_must_be_another_org');
    if (!(await isLender(c, v.lenderId))) fail(400, 'lender_not_verified');
    const a = (await c.query(
      `SELECT allocation_id, state, po_id, quantity * unit_price AS po_value FROM procurement.sourcing_allocation
        WHERE allocation_id = $1 AND mill_org_id = $2`, [v.allocationId, me],
    )).rows[0];
    if (!a) fail(404, 'allocation_not_found');
    if (a.state !== 'accepted' || !a.po_id) fail(409, 'allocation_not_ordered');
    if (v.amount > Number(a.po_value) + 1e-9) fail(409, 'amount_exceeds_po_value', { po_value: Number(a.po_value) });
    const dup = (await c.query(`SELECT app_no FROM procurement.rice_finance_application WHERE allocation_id = $1 AND status IN ('submitted', 'approved')`, [a.allocation_id])).rows[0];
    if (dup) fail(409, 'finance_already_active', { app_no: dup.app_no });
    const row = (await c.query(
      `INSERT INTO procurement.rice_finance_application (app_no, allocation_id, supplier_org_id, lender_org_id, requested_amount, purpose, supply_plan)
       VALUES ('AGL-RF-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYY') || '-' || lpad(nextval('procurement.rice_finance_seq')::text, 6, '0'),
               $1, $2, $3, $4, $5, $6) RETURNING app_id, app_no, status`,
      [a.allocation_id, me, v.lenderId, v.amount, v.purpose, v.plan],
    )).rows[0];
    await logAccess(c, 'write', 'procurement.rice_finance_application', row.app_id);
    return row;
  });
  res.status(201).json(out);
}));

router.post('/finance/applications/:id/cancel', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  await db(req, async (c) => {
    const { f, role } = await loadApp(c, me, req.params.id, true);
    if (role !== 'supplier') fail(403, 'supplier_only');
    if (f.status !== 'submitted') fail(409, 'application_not_submitted', { status: f.status });
    await c.query(`UPDATE procurement.rice_finance_application SET status = 'cancelled', updated_at = now() WHERE app_id = $1`, [f.app_id]);
    await logAccess(c, 'write', 'procurement.rice_finance_application', f.app_id);
  });
  res.json({ status: 'cancelled' });
}));

router.post('/finance/applications/:id/decision', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'lender');
    const v = parsed(RF.readDecision(req.body || {}));
    const { f, role } = await loadApp(c, me, req.params.id, true);
    if (role !== 'lender') fail(403, 'lender_only');
    if (f.status !== 'submitted') fail(409, 'application_not_submitted', { status: f.status });
    if (v.approve) {
      const po = (await c.query('SELECT quantity * unit_price AS v FROM procurement.sourcing_allocation WHERE allocation_id = $1', [f.allocation_id])).rows[0];
      if (v.amount > Number(po.v) + 1e-9) fail(409, 'amount_exceeds_po_value', { po_value: Number(po.v) });
    }
    await c.query(
      `UPDATE procurement.rice_finance_application SET status = $2, approved_amount = $3, terms = $4, repayment_due = $5, repayment_account = $6,
              decision_note = $7, decided_at = now(), updated_at = now() WHERE app_id = $1`,
      [f.app_id, v.approve ? 'approved' : 'rejected', v.approve ? v.amount : null, v.approve ? v.terms : null,
        v.approve ? v.due : null, v.approve ? v.account : null, v.note],
    );
    await logAccess(c, 'write', 'procurement.rice_finance_application', f.app_id);
    return { status: v.approve ? 'approved' : 'rejected' };
  });
  res.json(out);
}));

router.post('/finance/applications/:id/disbursements', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const v = parsed(RF.readDisbRequest(req.body || {}));
  const out = await db(req, async (c) => tx(c, async () => {
    need(await loadMe(c, me), 'supplier');
    const { f, role } = await loadApp(c, me, req.params.id, true);
    if (role !== 'supplier') fail(403, 'supplier_only');
    if (f.status !== 'approved') fail(409, 'application_not_approved', { status: f.status });
    const t = (await RF.financeTotals(c, [f.app_id])).get(f.app_id);
    if (v.amount > t.available + 1e-9) fail(409, 'exceeds_approved_limit', { available: t.available });
    if (v.lots.length) {
      const n = (await c.query('SELECT count(*)::int AS n FROM procurement.rice_lot WHERE lot_id = ANY($1::uuid[]) AND supplier_org_id = $2', [v.lots, me])).rows[0].n;
      if (n !== v.lots.length) fail(400, 'lot_not_found');
    }
    const roundId = (await c.query('SELECT round_id FROM procurement.sourcing_allocation WHERE allocation_id = $1', [f.allocation_id])).rows[0].round_id;
    const d = (await c.query(
      `INSERT INTO procurement.rice_finance_disbursement (app_id, amount, request_note, lot_ids) VALUES ($1, $2, $3, $4) RETURNING disb_id, status`,
      [f.app_id, v.amount, v.note, v.lots],
    )).rows[0];
    await RO.attachFiles(c, me, v.files, { roundId, kind: 'disbursement_evidence' });
    for (const fid of v.files) {
      // eslint-disable-next-line no-await-in-loop
      await c.query('INSERT INTO procurement.rice_disbursement_file (disb_id, file_id) VALUES ($1, $2)', [d.disb_id, fid]);
    }
    await logAccess(c, 'write', 'procurement.rice_finance_disbursement', d.disb_id);
    return d;
  }));
  res.status(201).json(out);
}));

router.post('/finance/disbursements/:id/decision', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'disbursement_not_found');
  const out = await db(req, async (c) => tx(c, async () => {
    need(await loadMe(c, me), 'lender');
    const v = parsed(RF.readDisbDecision(req.body || {}));
    const d = (await c.query(
      `SELECT d.* FROM procurement.rice_finance_disbursement d JOIN procurement.rice_finance_application f ON f.app_id = d.app_id
        WHERE d.disb_id = $1 AND f.lender_org_id = $2 FOR UPDATE OF d`, [req.params.id, me],
    )).rows[0];
    if (!d) fail(404, 'disbursement_not_found');
    const f = (await c.query('SELECT * FROM procurement.rice_finance_application WHERE app_id = $1 FOR UPDATE', [d.app_id])).rows[0];
    if (d.status !== 'requested') fail(409, 'disbursement_already_decided', { status: d.status });
    if (v.disburse && f.status !== 'approved') fail(409, 'application_not_approved', { status: f.status });
    if (v.disburse) {
      const t = (await RF.financeTotals(c, [f.app_id])).get(f.app_id);
      if (t.disbursed + Number(d.amount) > t.approved + 1e-9) fail(409, 'exceeds_approved_limit', { available: RF.r2(t.approved - t.disbursed) });
    }
    await c.query(
      `UPDATE procurement.rice_finance_disbursement SET status = $2, paid_to = $3, transfer_ref = $4, disbursed_on = $5, decision_note = $6, decided_at = now()
        WHERE disb_id = $1`,
      [d.disb_id, v.disburse ? 'disbursed' : 'rejected', v.disburse ? v.paidTo : null, v.disburse ? v.ref : null, v.disburse ? v.on : null, v.note],
    );
    await logAccess(c, 'write', 'procurement.rice_finance_disbursement', d.disb_id);
    return { status: v.disburse ? 'disbursed' : 'rejected' };
  }));
  res.json(out);
}));

router.post('/finance/applications/:id/repayments', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => tx(c, async () => {
    need(await loadMe(c, me), 'lender');
    const v = parsed(RF.readRepayment(req.body || {}));
    const { f, role } = await loadApp(c, me, req.params.id, true);
    if (role !== 'lender') fail(403, 'lender_only');
    if (f.status !== 'approved') fail(409, 'application_not_approved', { status: f.status });
    const t = (await RF.financeTotals(c, [f.app_id])).get(f.app_id);
    if (v.amount > t.outstanding + 1e-9) fail(409, 'exceeds_outstanding', { outstanding: t.outstanding });
    const r = (await c.query(
      `INSERT INTO procurement.rice_finance_repayment (app_id, amount, paid_on, source, ref, note) VALUES ($1, $2, $3, $4, $5, $6) RETURNING repayment_id`,
      [f.app_id, v.amount, v.on, v.source, v.ref, v.note],
    )).rows[0];
    await logAccess(c, 'write', 'procurement.rice_finance_repayment', r.repayment_id);
    return { ...r, outstanding: RF.r2(t.outstanding - v.amount) };
  }));
  res.status(201).json(out);
}));

router.post('/finance/applications/:id/close', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  await db(req, async (c) => {
    need(await loadMe(c, me), 'lender');
    const { f, role } = await loadApp(c, me, req.params.id, true);
    if (role !== 'lender') fail(403, 'lender_only');
    if (f.status !== 'approved') fail(409, 'application_not_approved', { status: f.status });
    const t = (await RF.financeTotals(c, [f.app_id])).get(f.app_id);
    if (t.outstanding > 0.004) fail(409, 'finance_outstanding', { outstanding: t.outstanding });
    if (t.pending > 0) fail(409, 'disbursement_pending', { pending: t.pending });
    await c.query(`UPDATE procurement.rice_finance_application SET status = 'closed', closed_at = now(), updated_at = now() WHERE app_id = $1`, [f.app_id]);
    await logAccess(c, 'write', 'procurement.rice_finance_application', f.app_id);
  });
  res.json({ status: 'closed' });
}));

// ---------------------------------------------------------------- ใบแจ้งหนี้ค่าข้าว / ค่าขนส่ง

/** ใบสั่งซื้อที่ผู้เรียกออกใบแจ้งหนี้ได้: ค่าข้าว (ผู้ขายของใบสั่งซื้อ) · ค่าขนส่ง (ผู้ขนส่งที่ชนะค่าขนส่งของต้นทางนั้น) */
const BILLABLE_SQL = `
  SELECT a.allocation_id, a.round_id, $2::text AS kind, a.quantity, r.round_no, r.product_description, po.po_number,
         e.org_name AS payer_name, s.org_name AS supplier_name, o.origin_province,
         CASE WHEN $2 = 'rice' THEN a.unit_price ELSE a.transport_per_unit END AS unit_price,
         (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed') AS confirmed_qty,
         (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed'
             AND NOT EXISTS (SELECT 1 FROM procurement.rice_invoice_delivery x WHERE x.delivery_id = d.delivery_id AND x.kind = $2 AND x.active)) AS uninvoiced_qty,
         -- F3: ส่วนหักคุณภาพของเที่ยวที่ยังไม่ออกใบแจ้งหนี้ (ค่าสินค้าเท่านั้น)
         CASE WHEN $2 = 'rice' THEN (SELECT COALESCE(SUM(round(d.quantity * a.unit_price * d.quality_deduction_percent / 100, 2)), 0)
            FROM procurement.sourcing_delivery d WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed'
             AND NOT EXISTS (SELECT 1 FROM procurement.rice_invoice_delivery x WHERE x.delivery_id = d.delivery_id AND x.kind = $2 AND x.active)) ELSE 0 END
           AS uninvoiced_quality_deduction
    FROM procurement.sourcing_allocation a
    JOIN procurement.sourcing_round r ON r.round_id = a.round_id
    JOIN procurement.sourcing_offer o ON o.offer_id = a.offer_id
    JOIN identity.organization e ON e.org_id = r.exporter_org_id
    JOIN identity.organization s ON s.org_id = a.mill_org_id
    LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
    LEFT JOIN procurement.sourcing_transport_quote q ON q.quote_id = a.transport_quote_id
   WHERE a.state = 'accepted' AND a.po_id IS NOT NULL
     AND (($2 = 'rice' AND a.mill_org_id = $1) OR ($2 = 'freight' AND a.price_basis = 'ex_mill' AND q.carrier_org_id = $1 AND a.transport_per_unit > 0))`;

router.get('/invoices/billable', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const m = await loadMe(c, me);
    if (!m.kyb_verified) fail(403, 'kyb_not_verified');
    const rows = [];
    if (m.roles.supplier) rows.push(...(await c.query(`${BILLABLE_SQL} ORDER BY a.created_at DESC LIMIT 200`, [me, 'rice'])).rows);
    if (m.roles.carrier) {
      rows.push(...(await c.query(`${BILLABLE_SQL} ORDER BY a.created_at DESC LIMIT 200`, [me, 'freight'])).rows);
      // L3: ราคาส่งถึง — ค่าขนส่งรายเที่ยวที่ถึงปลายทางแล้ว ผู้ขาย (ผู้จ่ายค่าขนส่ง) เป็นผู้จ่าย
      rows.push(...(await c.query(`${FL.TRIP_BILLABLE_SQL} ORDER BY t.awarded_at DESC LIMIT 200`, [me, null])).rows);
      // L3: ค่ารอลงสินค้าของเที่ยวที่ยังไม่ออกใบแจ้งหนี้
      for (const x of rows.filter((y) => y.kind === 'freight')) {
        // eslint-disable-next-line no-await-in-loop
        const ds = x.basis === 'trips' ? await FL.tripUninvoiced(c, x.transport_order_id) : await RF.uninvoiced(c, x.allocation_id, 'freight');
        // eslint-disable-next-line no-await-in-loop
        const det = await FL.detentionFor(c, ds.map((d) => d.delivery_id));
        x.uninvoiced_detention = FL.r2([...det.values()].reduce((sum, d) => sum + d.amount, 0));
        x.uninvoiced_detention_minutes = [...det.values()].reduce((sum, d) => sum + d.billed_minutes, 0);
      }
    }
    const fin = new Map();
    for (const x of rows.filter((y) => y.kind === 'rice')) {
      // eslint-disable-next-line no-await-in-loop
      const f = await RF.approvedFinanceFor(c, x.allocation_id);
      if (f) fin.set(x.allocation_id, f);
    }
    return rows.map((x) => {
      const f = fin.get(x.allocation_id);
      return { ...x, pay_to_lender: f ? { app_id: f.app_id, repayment_account: f.repayment_account } : null };
    });
  });
  res.json(out);
}));

router.post('/invoices', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const v = parsed(RF.readInvoice(req.body || {}));
  const out = await db(req, async (c) => tx(c, async () => {
    const m = await loadMe(c, me);
    need(m, v.kind === 'rice' ? 'supplier' : 'carrier');
    // L3: ราคาส่งถึง (ผู้ขายจ่ายค่าขนส่ง) → คิดจากเที่ยวที่ถึงปลายทางของคำสั่งขนส่ง · ราคาหน้าคลัง → เที่ยวที่ผู้ซื้อรับแล้ว (เดิม)
    const trip = v.kind === 'freight'
      ? (await c.query(`${FL.TRIP_BILLABLE_SQL} FOR UPDATE OF t`, [me, v.allocationId])).rows[0] : null;
    const a = trip || (await c.query(`${BILLABLE_SQL} AND a.allocation_id = $3 FOR UPDATE OF a`, [me, v.kind, v.allocationId])).rows[0];
    if (!a) fail(404, 'allocation_not_found');
    const ds = trip ? await FL.tripUninvoiced(c, trip.transport_order_id) : await RF.uninvoiced(c, a.allocation_id, v.kind);
    const qty = RF.r2(ds.reduce((s, d) => s + d.quantity, 0));
    if (!(qty > 0)) fail(409, 'nothing_to_invoice');
    const gross = RF.r2(qty * Number(a.unit_price));
    // L3: ค่ารอลงสินค้า (ค่าขนส่งเท่านั้น) ตามเงื่อนไขของคำสั่งขนส่งและเวลาจากคิวลงสินค้า
    const det = v.kind === 'freight' ? await FL.detentionFor(c, ds.map((d) => d.delivery_id)) : new Map();
    const surcharge = FL.r2([...det.values()].reduce((sum, d) => sum + d.amount, 0));
    const surchargeNote = surcharge > 0 ? `ค่ารอลงสินค้า ${ds.filter((d) => det.has(d.delivery_id))
      .map((d) => `${d.delivered_on} ${det.get(d.delivery_id).billed_minutes} นาที = ${det.get(d.delivery_id).amount.toFixed(2)} บาท`).join(' · ')}`.slice(0, 500) : null;
    // F3: หักคุณภาพรายเที่ยวอัตโนมัติ (รับแบบมีเงื่อนไขที่ผู้ขายยอมรับแล้ว) + ส่วนหักอื่นที่ผู้ออกใบระบุเอง
    const qd = RF.qualityDeductions(ds, a.unit_price, v.kind);
    const deduction = RF.r2(v.deduction + qd.total);
    if (deduction >= gross + surcharge) fail(400, 'invalid_deduction', { gross, quality_deduction: qd.total });
    const qNote = qd.total > 0 ? `หักคุณภาพ ${qd.lines.filter((d) => d.quality_deduction > 0)
      .map((d) => `${d.delivered_on} ${d.quality_deduction_percent}% = ${d.quality_deduction.toFixed(2)} บาท`).join(' · ')}` : null;
    const deductionNote = [qNote, v.deductionNote].filter(Boolean).join(' | ').slice(0, 500) || null;
    let account = v.account;
    let lender = null;
    if (v.kind === 'rice') lender = await RF.approvedFinanceFor(c, a.allocation_id);
    if (lender) account = lender.repayment_account; // ผู้ซื้อจ่ายเข้าบัญชีที่ผู้ให้กู้กำหนด
    else if (!account) fail(400, 'pay_to_account_required');
    const payer = trip ? trip.payer_org_id
      : (await c.query('SELECT exporter_org_id FROM procurement.sourcing_round WHERE round_id = $1', [a.round_id])).rows[0].exporter_org_id;
    const orderId = trip ? trip.transport_order_id : (v.kind === 'freight' ? ((await c.query(
      `SELECT order_id FROM procurement.transport_order WHERE allocation_id = $1 AND status = 'awarded' AND carrier_org_id = $2`, [a.allocation_id, me],
    )).rows[0] || {}).order_id || null : null);
    const inv = (await c.query(
      `INSERT INTO procurement.rice_invoice (invoice_no, kind, round_id, allocation_id, issuer_org_id, payer_org_id, quantity, unit_price, gross_amount,
         deduction_amount, deduction_note, net_amount, due_date, pay_to_account, pay_to_lender_org_id, finance_app_id, note, quality_deduction_amount,
         transport_order_id, surcharge_amount, surcharge_note)
       VALUES ((CASE WHEN $1 = 'rice' THEN 'AGL-INV-' ELSE 'AGL-FRT-' END) || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYY') || '-'
                 || lpad(nextval('procurement.rice_invoice_seq')::text, 6, '0'),
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
       RETURNING invoice_id, invoice_no, kind, quantity, gross_amount, deduction_amount, quality_deduction_amount, surcharge_amount, net_amount, pay_to_account, pay_to_lender_org_id`,
      [v.kind, a.round_id, a.allocation_id, me, payer, qty, a.unit_price, gross, deduction, deductionNote, RF.r2(gross + surcharge - deduction), v.due, account,
        lender ? (await c.query('SELECT lender_org_id FROM procurement.rice_finance_application WHERE app_id = $1', [lender.app_id])).rows[0].lender_org_id : null,
        lender ? lender.app_id : null, v.note, qd.total, orderId, surcharge, surchargeNote],
    )).rows[0];
    for (const d of qd.lines) {
      // eslint-disable-next-line no-await-in-loop
      const dd = det.get(d.delivery_id);
      // eslint-disable-next-line no-await-in-loop
      await c.query(`INSERT INTO procurement.rice_invoice_delivery (invoice_id, delivery_id, kind, quantity, quality_deduction, detention_minutes, detention_amount)
                     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [inv.invoice_id, d.delivery_id, v.kind, d.quantity, d.quality_deduction, dd ? dd.billed_minutes : null, dd ? dd.amount : 0]);
    }
    await logAccess(c, 'write', 'procurement.rice_invoice', inv.invoice_id);
    return { ...inv, deliveries: ds.length };
  }));
  res.status(201).json(out);
}));

router.post('/invoices/:id/cancel', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'invoice_not_found');
  const reason = String((req.body && req.body.reason) || '').trim();
  if (reason.length < 2 || reason.length > 500) fail(400, 'reason_required');
  await db(req, async (c) => tx(c, async () => {
    const i = (await c.query('SELECT * FROM procurement.rice_invoice WHERE invoice_id = $1 AND issuer_org_id = $2 FOR UPDATE', [req.params.id, me])).rows[0];
    if (!i) fail(404, 'invoice_not_found');
    if (i.status !== 'issued') fail(409, 'invoice_not_open', { status: i.status });
    const paid = (await c.query(`SELECT 1 FROM procurement.rice_payment WHERE invoice_id = $1 AND status IN ('recorded', 'received')`, [i.invoice_id])).rows[0];
    if (paid) fail(409, 'invoice_has_payments');
    await c.query(`UPDATE procurement.rice_invoice SET status = 'cancelled', cancel_reason = $2 WHERE invoice_id = $1`, [i.invoice_id, reason]);
    await c.query('UPDATE procurement.rice_invoice_delivery SET active = false WHERE invoice_id = $1', [i.invoice_id]);
    await logAccess(c, 'write', 'procurement.rice_invoice', i.invoice_id);
  }));
  res.json({ status: 'cancelled' });
}));

const INVOICE_COLS = `i.invoice_id, i.invoice_no, i.kind, i.round_id, i.allocation_id, i.issuer_org_id, i.payer_org_id, i.quantity, i.unit_price,
  i.gross_amount, i.deduction_amount, i.quality_deduction_amount, i.deduction_note, i.surcharge_amount, i.surcharge_note, i.transport_order_id,
  (SELECT t.order_no FROM procurement.transport_order t WHERE t.order_id = i.transport_order_id) AS transport_order_no, i.net_amount, to_char(i.due_date, 'YYYY-MM-DD') AS due_date, i.pay_to_account,
  i.pay_to_lender_org_id, i.finance_app_id, i.status, i.note, i.cancel_reason, i.issued_at, i.paid_at, r.round_no, r.product_description,
  po.po_number, iss.org_name AS issuer_name, pay.org_name AS payer_name, ln.org_name AS lender_name, sup.org_name AS supplier_name,
  (i.status = 'issued' AND i.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS overdue,
  (SELECT COALESCE(json_agg(json_build_object('payment_id', p.payment_id, 'amount', p.amount, 'paid_on', to_char(p.paid_on, 'YYYY-MM-DD'),
           'method', p.method, 'ref', p.ref, 'note', p.note, 'status', p.status, 'ack_note', p.ack_note, 'ack_at', p.ack_at,
           'payee_org_id', p.payee_org_id, 'applied_to_loan', p.applied_to_loan, 'surplus_to_supplier', p.surplus_to_supplier,
           'surplus_ref', p.surplus_ref, 'surplus_returned_at', p.surplus_returned_at,
           'files', (SELECT COALESCE(json_agg(json_build_object('file_id', pf.file_id, 'kind', 'payment_slip')), '[]'::json)
                       FROM procurement.rice_payment_file pf WHERE pf.payment_id = p.payment_id)) ORDER BY p.recorded_at), '[]'::json)
     FROM procurement.rice_payment p WHERE p.invoice_id = i.invoice_id) AS payments`;
const INVOICE_FROM = `procurement.rice_invoice i
  JOIN procurement.sourcing_round r ON r.round_id = i.round_id
  JOIN procurement.sourcing_allocation a ON a.allocation_id = i.allocation_id
  JOIN identity.organization sup ON sup.org_id = a.mill_org_id
  JOIN identity.organization iss ON iss.org_id = i.issuer_org_id
  JOIN identity.organization pay ON pay.org_id = i.payer_org_id
  LEFT JOIN identity.organization ln ON ln.org_id = i.pay_to_lender_org_id
  LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id`;
const invoiceOut = (i) => {
  const received = i.payments.filter((p) => p.status === 'received').reduce((s, p) => s + Number(p.amount), 0);
  const pending = i.payments.filter((p) => p.status === 'recorded').reduce((s, p) => s + Number(p.amount), 0);
  return { ...i, received: RF.r2(received), pending: RF.r2(pending), remaining: RF.r2(Number(i.net_amount) - received - pending) };
};

router.get('/invoices', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const m = await loadMe(c, me);
    if (!m.kyb_verified) fail(403, 'kyb_not_verified');
    const list = (await c.query(
      `SELECT ${INVOICE_COLS} FROM ${INVOICE_FROM}
        WHERE i.issuer_org_id = $1 OR i.payer_org_id = $1 OR i.pay_to_lender_org_id = $1
           OR EXISTS (SELECT 1 FROM procurement.rice_finance_application f WHERE f.app_id = i.finance_app_id AND f.supplier_org_id = $1)
        ORDER BY i.issued_at DESC LIMIT 500`, [me],
    )).rows.map(invoiceOut);
    return {
      issued: list.filter((i) => i.issuer_org_id === me),
      payable: list.filter((i) => i.payer_org_id === me),
      lender: list.filter((i) => i.pay_to_lender_org_id === me),
    };
  });
  res.json(out);
}));

router.post('/invoices/:id/payments', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'invoice_not_found');
  const v = parsed(RF.readPayment(req.body || {}));
  const out = await db(req, async (c) => tx(c, async () => {
    // ผู้จ่ายของใบแจ้งหนี้: ผู้ซื้อ (ค่าสินค้า/ค่าขนส่งราคาหน้าคลัง) หรือผู้ขาย (L3: ค่าขนส่งราคาส่งถึง)
    if (!(await loadMe(c, me)).kyb_verified) fail(403, 'kyb_not_verified');
    const i = (await c.query('SELECT * FROM procurement.rice_invoice WHERE invoice_id = $1 AND payer_org_id = $2 FOR UPDATE', [req.params.id, me])).rows[0];
    if (!i) fail(404, 'invoice_not_found');
    if (i.status !== 'issued') fail(409, 'invoice_not_open', { status: i.status });
    const s = await RF.invoicePaid(c, i.invoice_id);
    if (v.amount > s.remaining + 1e-9) fail(409, 'exceeds_invoice_remaining', { remaining: s.remaining });
    const p = (await c.query(
      `INSERT INTO procurement.rice_payment (invoice_id, amount, paid_on, method, ref, note, recorded_by, payee_org_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING payment_id, status, payee_org_id`,
      [i.invoice_id, v.amount, v.on, v.method, v.ref, v.note, me, i.pay_to_lender_org_id || i.issuer_org_id],
    )).rows[0];
    await RO.attachFiles(c, me, v.files, { roundId: i.round_id, kind: 'payment_slip' });
    for (const fid of v.files) {
      // eslint-disable-next-line no-await-in-loop
      await c.query('INSERT INTO procurement.rice_payment_file (payment_id, file_id) VALUES ($1, $2)', [p.payment_id, fid]);
    }
    await logAccess(c, 'write', 'procurement.rice_payment', p.payment_id);
    return p;
  }));
  res.status(201).json(out);
}));

router.post('/payments/:id/acknowledge', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'payment_not_found');
  const v = parsed(RF.readAck(req.body || {}));
  const out = await db(req, async (c) => tx(c, async () => {
    const p = (await c.query('SELECT * FROM procurement.rice_payment WHERE payment_id = $1 AND payee_org_id = $2 FOR UPDATE', [req.params.id, me])).rows[0];
    if (!p) fail(404, 'payment_not_found');
    if (p.status !== 'recorded') fail(409, 'payment_already_acknowledged', { status: p.status });
    const i = (await c.query('SELECT * FROM procurement.rice_invoice WHERE invoice_id = $1 FOR UPDATE', [p.invoice_id])).rows[0];
    let applied = 0;
    let surplus = 0;
    if (v.received && i.finance_app_id && i.pay_to_lender_org_id === me) {
      // เงินค่าข้าวเข้าบัญชีผู้ให้กู้: หักชำระหนี้คงค้างก่อน ส่วนที่เหลือต้องคืนผู้ขาย
      await c.query('SELECT 1 FROM procurement.rice_finance_application WHERE app_id = $1 FOR UPDATE', [i.finance_app_id]);
      const t = (await RF.financeTotals(c, [i.finance_app_id])).get(i.finance_app_id);
      applied = RF.r2(Math.max(0, Math.min(Number(p.amount), t.outstanding)));
      surplus = RF.r2(Number(p.amount) - applied);
      if (applied > 0) {
        await c.query(
          `INSERT INTO procurement.rice_finance_repayment (app_id, amount, paid_on, source, payment_id, ref, note)
           VALUES ($1, $2, $3, 'buyer_payment', $4, $5, $6)`,
          [i.finance_app_id, applied, p.paid_on, p.payment_id, p.ref, `จากใบแจ้งหนี้ ${i.invoice_no}`],
        );
      }
    }
    await c.query(
      `UPDATE procurement.rice_payment SET status = $2, ack_note = $3, ack_at = now(), applied_to_loan = $4, surplus_to_supplier = $5 WHERE payment_id = $1`,
      [p.payment_id, v.received ? 'received' : 'not_received', v.note, applied, surplus],
    );
    const s = await RF.invoicePaid(c, i.invoice_id);
    await logAccess(c, 'write', 'procurement.rice_payment', p.payment_id);
    return { status: v.received ? 'received' : 'not_received', applied_to_loan: applied, surplus_to_supplier: surplus, invoice_status: s.status };
  }));
  res.json(out);
}));

router.post('/payments/:id/surplus-returned', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'payment_not_found');
  const ref = String((req.body && req.body.ref) || '').trim();
  if (ref.length < 2 || ref.length > 200) fail(400, 'transfer_ref_required');
  await db(req, async (c) => {
    need(await loadMe(c, me), 'lender');
    const x = await c.query(
      `UPDATE procurement.rice_payment SET surplus_ref = $3, surplus_returned_at = now()
        WHERE payment_id = $1 AND payee_org_id = $2 AND status = 'received' AND surplus_to_supplier > 0 AND surplus_returned_at IS NULL`,
      [req.params.id, me, ref],
    );
    if (!x.rowCount) fail(409, 'no_surplus_to_return');
    await logAccess(c, 'write', 'procurement.rice_payment', req.params.id);
  });
  res.json({ returned: true });
}));

// ---------------------------------------------------------------- สรุปตามบทบาท (Dashboard ของแต่ละฝ่าย)

router.get('/summary', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const m = await loadMe(c, me);
    if (!m.kyb_verified) fail(403, 'kyb_not_verified');
    const one = async (sql, p = [me]) => (await c.query(sql, p)).rows[0];
    const n = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === null ? 0 : Number(v)]));
    const sum = {};
    if (m.roles.supplier) {
      sum.supplier = {
        stock: n(await one(`SELECT COALESCE(SUM(on_hand) FILTER (WHERE product_form = 'paddy'), 0) AS paddy_on_hand,
                                   COALESCE(SUM(on_hand) FILTER (WHERE product_form = 'milled'), 0) AS milled_on_hand,
                                   COALESCE(SUM(on_hand - reserved - blocked), 0) AS free_stock, COALESCE(SUM(reserved), 0) AS reserved
                              FROM procurement.rice_lot WHERE supplier_org_id = $1 AND status = 'active'`)),
        orders: n(await one(`SELECT COALESCE(SUM(a.quantity), 0) AS ordered, COALESCE(SUM(a.quantity * a.unit_price), 0) AS order_value,
                                    COALESCE(SUM((SELECT SUM(d.quantity) FROM procurement.sourcing_delivery d WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed')), 0) AS delivered
                               FROM procurement.sourcing_allocation a WHERE a.mill_org_id = $1 AND a.state = 'accepted'`)),
        receivable: n(await one(`SELECT COALESCE(SUM(i.net_amount - COALESCE((SELECT SUM(p.amount) FROM procurement.rice_payment p WHERE p.invoice_id = i.invoice_id AND p.status = 'received'), 0)), 0) AS outstanding,
                                        count(*) FILTER (WHERE i.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS overdue
                                   FROM procurement.rice_invoice i WHERE i.issuer_org_id = $1 AND i.kind = 'rice' AND i.status = 'issued'`)),
      };
      const apps = (await c.query(`SELECT app_id, status FROM procurement.rice_finance_application WHERE supplier_org_id = $1 AND status IN ('submitted', 'approved')`, [me])).rows;
      const t = await RF.financeTotals(c, apps.map((a) => a.app_id));
      sum.supplier.finance = [...t.values()].reduce((s, x) => ({
        ...s, approved: s.approved + x.approved, disbursed: s.disbursed + x.disbursed, outstanding: s.outstanding + x.outstanding, available: s.available + x.available,
      }), { approved: 0, disbursed: 0, outstanding: 0, available: 0, submitted: apps.filter((a) => a.status === 'submitted').length });
    }
    if (m.roles.exporter) {
      sum.buyer = {
        contracts: n(await one(`SELECT COALESCE(SUM(a.quantity), 0) AS contracted, COALESCE(SUM(a.quantity * a.landed_per_unit) / NULLIF(SUM(a.quantity), 0), 0) AS avg_landed,
                                       COALESCE(SUM((SELECT SUM(d.quantity) FROM procurement.sourcing_delivery d WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed')), 0) AS received
                                  FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id
                                 WHERE r.exporter_org_id = $1 AND a.state = 'accepted'`)),
        demand_open: n(await one(`SELECT COALESCE(SUM(quantity), 0) AS open_qty FROM procurement.sourcing_round
                                   WHERE exporter_org_id = $1 AND status IN ('open', 'allocating', 'awaiting_mills')`)),
        payable: n(await one(`SELECT COALESCE(SUM(i.net_amount - COALESCE((SELECT SUM(p.amount) FROM procurement.rice_payment p WHERE p.invoice_id = i.invoice_id AND p.status = 'received'), 0)) FILTER (WHERE i.kind = 'rice'), 0) AS rice,
                                     COALESCE(SUM(i.net_amount - COALESCE((SELECT SUM(p.amount) FROM procurement.rice_payment p WHERE p.invoice_id = i.invoice_id AND p.status = 'received'), 0)) FILTER (WHERE i.kind = 'freight'), 0) AS freight,
                                     count(*) FILTER (WHERE i.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS overdue
                                FROM procurement.rice_invoice i WHERE i.payer_org_id = $1 AND i.status = 'issued'`)),
      };
    }
    if (m.roles.lender) {
      const apps = (await c.query(`SELECT app_id, status FROM procurement.rice_finance_application WHERE lender_org_id = $1 AND status IN ('submitted', 'approved', 'closed')`, [me])).rows;
      const t = await RF.financeTotals(c, apps.filter((a) => a.status !== 'submitted').map((a) => a.app_id));
      sum.lender = [...t.values()].reduce((s, x) => ({
        ...s, approved: s.approved + x.approved, disbursed: s.disbursed + x.disbursed, repaid: s.repaid + x.repaid, outstanding: s.outstanding + x.outstanding,
        pending_disbursement: s.pending_disbursement + x.pending,
      }), { submitted: apps.filter((a) => a.status === 'submitted').length, approved: 0, disbursed: 0, repaid: 0, outstanding: 0, pending_disbursement: 0 });
      sum.lender.payments_to_confirm = Number((await one(`SELECT count(*) AS n FROM procurement.rice_payment WHERE payee_org_id = $1 AND status = 'recorded'`)).n);
    }
    if (m.roles.carrier) {
      sum.carrier = n(await one(`SELECT COALESCE(SUM(i.net_amount - COALESCE((SELECT SUM(p.amount) FROM procurement.rice_payment p WHERE p.invoice_id = i.invoice_id AND p.status = 'received'), 0)), 0) AS receivable,
                                        count(*) AS open_invoices FROM procurement.rice_invoice i WHERE i.issuer_org_id = $1 AND i.kind = 'freight' AND i.status = 'issued'`));
    }
    return sum;
  });
  res.json(out);
}));

module.exports = router;
