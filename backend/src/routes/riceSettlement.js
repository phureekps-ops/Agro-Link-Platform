const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { txn } = require('./ricetrade');
const ST = require('../lib/riceSettlement');

/**
 * ใบสรุปยอดชำระ + ค่าธรรมเนียมระบบจัดซื้อ (Rice Procurement SDS R3 — db/grant_rice_settlement_r3.sql)
 *
 * ระบบจัดซื้อ (mount /ricetrade) — คู่สัญญาของรายการใบสั่งซื้อ (ผู้ซื้อ/หยง · ผู้ขายรายนั้น)
 *   GET  /settlements?master_id=              ใบสรุปยอดของฉัน + รายการที่มีเที่ยวรับแล้วรอสรุปยอด
 *   GET  /settlements/:id                      รายละเอียด + เที่ยวส่งมอบ + ค่าธรรมเนียม
 *   POST /settlements                          จัดทำ { allocation_id, vat_percent, wht_percent, adjustments[], note } — รวมเที่ยวที่รับแล้วที่ยังไม่สรุป
 *   PUT  /settlements/:id                      ผู้จัดทำแก้ (ร่าง/ถูกตีกลับ) + ดึงเที่ยวที่รับเพิ่ม
 *   POST /settlements/:id/submit               ผู้จัดทำส่งให้อีกฝ่าย
 *   POST /settlements/:id/decision             อีกฝ่าย { action: approve|return, note } — อนุมัติ = ล็อกยอด + ค่าธรรมเนียม AgroLink
 *   POST /settlements/:id/payment              ผู้ซื้อบันทึกการจ่าย { paid_on, ref, amount } (= ยอดค้าง)
 *   POST /settlements/:id/acknowledge          ผู้ขาย { received, note } — ได้รับ = ปิดใบ · ไม่ได้รับ = กลับไปรอจ่าย
 *   POST /settlements/:id/cancel               ผู้จัดทำยกเลิก (ก่อนอนุมัติ) — คืนเที่ยวให้สรุปใบใหม่ได้
 *   GET  /procurement-fees · POST /procurement-fees/:id/report { paid_on, bank_ref, note }   ผู้จ่ายค่าธรรมเนียม
 *
 * ทีมงาน (mount /admin)
 *   GET/POST /admin/procurement-fees/agreements · PUT /admin/procurement-fees/agreements/:id
 *   GET  /admin/procurement-fees/charges?status= · POST /admin/procurement-fees/charges/:id/decision { action: paid|reject|waive, note }
 *   GET  /admin/procurement-fees/settlements?status=   ใบสรุปยอดทั้งหมด (ดูอย่างเดียว)
 */
const router = express.Router();
router.use(['/settlements', '/procurement-fees'], requireAuth, requireOrganization);
const admin = express.Router();
admin.use('/procurement-fees', requireAuth, requirePlatform);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const fail = (status, error, extra) => { throw new ST.SettlementError(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (err) {
    if (err && Number.isInteger(err.status) && err.body && err.body.error) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const adb = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const needUuid = (v, error) => { if (!UUID_RE.test(String(v || ''))) fail(404, error); };
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const orgName = async (c, id) => ((await c.query('SELECT org_name FROM identity.organization WHERE org_id = $1', [id])).rows[0] || {}).org_name || null;
const sideOf = (ctx, me) => {
  if (ctx.buyer_org_id === me || (ctx.broker_org_id && ctx.broker_org_id === me)) return 'buyer';
  if (ctx.supplier_org_id === me) return 'supplier';
  return null;
};

function readTax(b) {
  const vat = b.vat_percent === undefined || b.vat_percent === '' ? 0 : Number(b.vat_percent);
  const wht = b.wht_percent === undefined || b.wht_percent === '' ? 0 : Number(b.wht_percent);
  if (!ST.VAT.includes(vat)) fail(400, 'invalid_vat_percent', { allowed: ST.VAT });
  if (!ST.WHT.includes(wht)) fail(400, 'invalid_wht_percent', { allowed: ST.WHT });
  const note = str(b.note);
  if (note.length > 1000) fail(400, 'invalid_note');
  return { vat, wht, adjustments: ST.readAdjustments(b.adjustments), note: note || null };
}

/** ดึงเที่ยวที่รับแล้วเพิ่ม (ถ้ามี) แล้วคำนวณทั้งใบใหม่ */
async function recompute(c, st, ctx, v) {
  const fresh = await ST.unsettledDeliveries(c, st.allocation_id, st.settlement_id);
  for (const d of fresh) {
    // eslint-disable-next-line no-await-in-loop
    await c.query(
      `INSERT INTO procurement.settlement_delivery (settlement_id, delivery_id, quantity, deduction_percent) VALUES ($1, $2, $3, $4)
       ON CONFLICT (settlement_id, delivery_id) DO UPDATE SET active = true`,
      [st.settlement_id, d.delivery_id, d.quantity, d.deduction_percent],
    );
  }
  const linked = (await c.query(
    'SELECT delivery_id, quantity, deduction_percent FROM procurement.settlement_delivery WHERE settlement_id = $1 AND active', [st.settlement_id],
  )).rows;
  if (!linked.length) fail(409, 'nothing_to_settle');
  const t = ST.totals({ deliveries: linked, unitPrice: ctx.unit_price, adjustments: v.adjustments, vat: v.vat, wht: v.wht });
  const paid = await ST.paidViaInvoices(c, linked.map((d) => d.delivery_id));
  const fees = await ST.feesPreview(c, ctx, t, todayBkk());
  return (await c.query(
    `UPDATE procurement.settlement_statement
        SET unit_price = $2, accepted_qty = $3, rejected_qty = $4, gross_amount = $5, quality_adjustment = $6, adjustments = $7, adjustment_total = $8,
            taxable_amount = $9, vat_percent = $10, vat_amount = $11, wht_percent = $12, wht_amount = $13, net_payable = $14,
            paid_via_invoices = $15, outstanding = GREATEST($14::numeric - $15::numeric, 0), freight_info = $16, lender_info = $17, fees = $18, note = $19, updated_at = now()
      WHERE settlement_id = $1 RETURNING *`,
    [st.settlement_id, ctx.unit_price, t.accepted_qty, ctx.rejected_qty, t.gross_amount, t.quality_adjustment, JSON.stringify(v.adjustments), t.adjustment_total,
      t.taxable_amount, v.vat, t.vat_amount, v.wht, t.wht_amount, t.net_payable, paid, JSON.stringify(ctx.freight_info),
      ctx.lender_info ? JSON.stringify(ctx.lender_info) : null, JSON.stringify(fees), v.note],
  )).rows[0];
}

async function stCtx(c, id, me, { lock = false } = {}) {
  needUuid(id, 'settlement_not_found');
  const st = (await c.query(`SELECT * FROM procurement.settlement_statement WHERE settlement_id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
  if (!st) fail(404, 'settlement_not_found');
  const ctx = await ST.context(c, st.allocation_id);
  const side = sideOf(ctx, me);
  if (!side) fail(404, 'settlement_not_found');
  return { st, ctx, side };
}
const mineToEdit = (st, side) => {
  if (st.prepared_side !== side) fail(403, 'only_preparer');
  if (!['draft', 'returned'].includes(st.status)) fail(409, 'settlement_locked', { status: st.status });
};

// ---------------------------------------------------------------- อ่าน

router.get('/settlements', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const masterId = str(req.query.master_id);
  if (masterId && !UUID_RE.test(masterId)) fail(400, 'invalid_master_id');
  const out = await db(req, async (c) => {
    const scope = `(r.exporter_org_id = $1 OR r.broker_org_id = $1 OR a.mill_org_id = $1) AND ($2::uuid IS NULL OR m.master_id = $2)`;
    const statements = (await c.query(
      `SELECT s.settlement_id, s.settlement_no, s.status, s.prepared_side, s.accepted_qty, s.net_payable, s.outstanding, s.created_at, s.updated_at,
              po.po_number, m.master_no, r.round_no, r.quantity_unit, sp.org_name AS supplier_name, b.org_name AS buyer_name,
              CASE WHEN r.exporter_org_id = $1 OR r.broker_org_id = $1 THEN 'buyer' ELSE 'supplier' END AS my_side
         FROM procurement.settlement_statement s
         JOIN procurement.sourcing_allocation a ON a.allocation_id = s.allocation_id
         JOIN procurement.sourcing_round r ON r.round_id = a.round_id
         LEFT JOIN procurement.master_po m ON m.master_id = s.master_id
         LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
         JOIN identity.organization sp ON sp.org_id = a.mill_org_id
         JOIN identity.organization b ON b.org_id = r.exporter_org_id
        WHERE ${scope} ORDER BY s.created_at DESC LIMIT 300`, [me, masterId || null],
    )).rows.map((x) => ({
      ...x,
      awaiting_me: (x.status === 'submitted' && x.prepared_side !== x.my_side) || (x.status === 'approved' && x.my_side === 'buyer')
        || (x.status === 'payment_recorded' && x.my_side === 'supplier') || (x.status === 'returned' && x.prepared_side === x.my_side),
    }));
    const billable = (await c.query(
      `SELECT a.allocation_id, po.po_number, m.master_no, m.master_id, r.round_no, r.quantity_unit, sp.org_name AS supplier_name, a.unit_price,
              CASE WHEN r.exporter_org_id = $1 OR r.broker_org_id = $1 THEN 'buyer' ELSE 'supplier' END AS my_side,
              count(d.delivery_id)::int AS deliveries, COALESCE(SUM(d.quantity), 0) AS qty,
              EXISTS (SELECT 1 FROM procurement.settlement_statement x WHERE x.allocation_id = a.allocation_id AND x.status IN ('draft', 'submitted', 'returned')) AS has_open
         FROM procurement.sourcing_allocation a
         JOIN procurement.sourcing_round r ON r.round_id = a.round_id
         JOIN procurement.purchase_order po ON po.po_id = a.po_id
         LEFT JOIN procurement.master_po m ON m.round_id = a.round_id
         JOIN identity.organization sp ON sp.org_id = a.mill_org_id
         JOIN procurement.sourcing_delivery d ON d.allocation_id = a.allocation_id AND d.status = 'confirmed'
        WHERE ${scope}
          AND NOT EXISTS (SELECT 1 FROM procurement.settlement_delivery sd WHERE sd.delivery_id = d.delivery_id AND sd.active)
        GROUP BY a.allocation_id, po.po_number, m.master_no, m.master_id, r.round_no, r.quantity_unit, sp.org_name, a.unit_price, r.exporter_org_id, r.broker_org_id
        ORDER BY r.round_no, po.po_number`, [me, masterId || null],
    )).rows;
    return { statements, billable };
  });
  res.json(out);
}));

async function detail(c, st, ctx, side) {
  const deliveries = (await c.query(
    `SELECT d.delivery_id, to_char(d.delivered_on, 'YYYY-MM-DD') AS delivered_on, sd.quantity, sd.deduction_percent, d.acceptance, d.ticket_ref, d.vehicle_plate,
            (SELECT t.net_kg FROM procurement.rice_weigh_ticket t WHERE t.delivery_id = d.delivery_id AND t.side = 'destination' LIMIT 1) AS destination_net_kg
       FROM procurement.settlement_delivery sd JOIN procurement.sourcing_delivery d ON d.delivery_id = sd.delivery_id
      WHERE sd.settlement_id = $1 AND sd.active ORDER BY d.delivered_on, d.recorded_at`, [st.settlement_id],
  )).rows;
  const charges = (await c.query(
    `SELECT charge_id, charge_no, payer_side, fee_type, rate, basis_amount, basis_qty, fee_amount, status, to_char(due_date, 'YYYY-MM-DD') AS due_date
       FROM procurement.procurement_fee_charge WHERE settlement_id = $1 AND (payer_side = $2 OR $3) ORDER BY payer_side`,
    [st.settlement_id, side, false],
  )).rows;
  // ค่าธรรมเนียมของอีกฝ่ายเป็นข้อมูลของอีกฝ่าย — แต่ละฝ่ายเห็นเฉพาะของตน
  const fees = (st.fees || []).filter((f) => f.payer === side);
  return {
    ...st, fees, my_side: side, po_number: ctx.po_number, master_no: ctx.master_no, master_id: ctx.master_id, round_no: ctx.round_no,
    quantity_unit: ctx.quantity_unit, supplier_name: ctx.supplier_name, buyer_name: ctx.buyer_name, price_basis: ctx.price_basis,
    deliveries, fee_charges: charges,
    can_edit: st.prepared_side === side && ['draft', 'returned'].includes(st.status),
    can_decide: st.status === 'submitted' && st.prepared_side !== side,
    can_pay: st.status === 'approved' && side === 'buyer',
    can_ack: st.status === 'payment_recorded' && side === 'supplier',
  };
}

router.get('/settlements/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    const { st, ctx, side } = await stCtx(c, req.params.id, me);
    await logAccess(c, 'read', 'procurement.settlement_statement', st.settlement_id);
    return detail(c, st, ctx, side);
  });
  res.json(out);
}));

// ---------------------------------------------------------------- จัดทำ / แก้ / ส่ง

router.post('/settlements', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const allocationId = str(b.allocation_id);
  if (!UUID_RE.test(allocationId)) fail(400, 'allocation_required');
  const v = readTax(b);
  const out = await db(req, async (c) => txn(c, async () => {
    await c.query('SELECT 1 FROM procurement.sourcing_allocation WHERE allocation_id = $1 FOR UPDATE', [allocationId]);
    const ctx = await ST.context(c, allocationId);
    if (!ctx) fail(404, 'allocation_not_found');
    const side = sideOf(ctx, me);
    if (!side) fail(404, 'allocation_not_found');
    if (!ctx.po_id) fail(409, 'allocation_not_ordered');
    const open = (await c.query(`SELECT settlement_id FROM procurement.settlement_statement WHERE allocation_id = $1 AND status IN ('draft', 'submitted', 'returned')`, [allocationId])).rows[0];
    if (open) fail(409, 'settlement_open_exists', { settlement_id: open.settlement_id });
    if (!(await ST.unsettledDeliveries(c, allocationId)).length) fail(409, 'nothing_to_settle');
    const st = (await c.query(
      `INSERT INTO procurement.settlement_statement
         (settlement_no, master_id, allocation_id, round_id, buyer_org_id, supplier_org_id, prepared_side, prepared_label, unit_price)
       VALUES ('STL-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYYMMDD') || '-' || lpad(nextval('procurement.settlement_seq')::text, 5, '0'),
               $1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [ctx.master_id, allocationId, ctx.round_id, ctx.buyer_org_id, ctx.supplier_org_id, side, await orgName(c, me), ctx.unit_price],
    )).rows[0];
    const row = await recompute(c, st, ctx, v);
    await logAccess(c, 'write', 'procurement.settlement_statement', st.settlement_id);
    return detail(c, row, ctx, side);
  }));
  res.status(201).json(out);
}));

router.put('/settlements/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const v = readTax(req.body || {});
  const out = await db(req, async (c) => txn(c, async () => {
    const { st, ctx, side } = await stCtx(c, req.params.id, me, { lock: true });
    mineToEdit(st, side);
    const row = await recompute(c, st, ctx, v);
    return detail(c, row, ctx, side);
  }));
  res.json(out);
}));

router.post('/settlements/:id/submit', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => txn(c, async () => {
    const { st, ctx, side } = await stCtx(c, req.params.id, me, { lock: true });
    mineToEdit(st, side);
    // คำนวณใหม่ก่อนส่ง (ราคา/ยอดรับเงินผ่านใบแจ้งหนี้อาจเปลี่ยน)
    const row = await recompute(c, st, ctx, { vat: Number(st.vat_percent), wht: Number(st.wht_percent), adjustments: st.adjustments, note: st.note });
    await c.query(`UPDATE procurement.settlement_statement SET status = 'submitted', submitted_at = now(), updated_at = now() WHERE settlement_id = $1`, [st.settlement_id]);
    await logAccess(c, 'write', 'procurement.settlement_statement', st.settlement_id);
    return { status: 'submitted', net_payable: row.net_payable, outstanding: row.outstanding };
  }));
  res.json(out);
}));

router.post('/settlements/:id/decision', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const action = str(b.action);
  if (!['approve', 'return'].includes(action)) fail(400, 'invalid_action');
  const note = str(b.note);
  if (note.length > 1000) fail(400, 'invalid_note');
  if (action === 'return' && note.length < 2) fail(400, 'return_reason_required');
  const out = await db(req, async (c) => txn(c, async () => {
    const { st, ctx, side } = await stCtx(c, req.params.id, me, { lock: true });
    if (st.status !== 'submitted') fail(409, 'settlement_not_submitted', { status: st.status });
    if (st.prepared_side === side) fail(403, 'cannot_decide_own_settlement');
    const label = await orgName(c, me);
    if (action === 'return') {
      await c.query(
        `UPDATE procurement.settlement_statement SET status = 'returned', decided_label = $2, decided_at = now(), decision_note = $3, updated_at = now() WHERE settlement_id = $1`,
        [st.settlement_id, label, note],
      );
      return { status: 'returned' };
    }
    // อนุมัติ: ค่าธรรมเนียมตามข้อตกลงที่มีผลวันนี้ (คิดจากยอดที่ล็อกแล้ว)
    const t = { taxable_amount: Number(st.taxable_amount), accepted_qty: Number(st.accepted_qty) };
    const fees = await ST.feesPreview(c, ctx, t, todayBkk());
    // SDS R7: รายการของธุรกรรมตัวอย่าง (DEMO) — คำนวณค่าธรรมเนียมให้เห็น แต่บันทึกเป็น "ยกเว้น" (ไม่เรียกเก็บ ไม่นับรายได้/ส่วนแบ่ง)
    const demo = (await c.query(
      `SELECT to_regprocedure('procurement.is_demo_org(uuid)') IS NOT NULL AND (procurement.is_demo_org($1) OR procurement.is_demo_org($2)) AS d`,
      [ctx.buyer_org_id, ctx.supplier_org_id],
    ).catch(() => ({ rows: [{ d: false }] }))).rows[0].d;
    for (const f of fees) {
      // eslint-disable-next-line no-await-in-loop
      await c.query(
        `INSERT INTO procurement.procurement_fee_charge
           (charge_no, settlement_id, agreement_id, payer_side, payer_org_id, fee_type, rate, basis_amount, basis_qty, fee_amount, status, due_date)
         VALUES ('AGL-PFC-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYY') || '-' || lpad(nextval('procurement.procurement_fee_seq')::text, 6, '0'),
                 $1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $9::numeric > 0 AND NOT $11 THEN 'due' ELSE 'waived' END, (now() AT TIME ZONE 'Asia/Bangkok')::date + $10::int)`,
        [st.settlement_id, f.agreement_id, f.payer, f.payer === 'buyer' ? ctx.buyer_org_id : ctx.supplier_org_id, f.fee_type, f.rate,
          f.basis_amount, f.basis_qty, f.fee_amount, ST.FEE_DUE_DAYS, demo],
      );
    }
    await c.query(
      `UPDATE procurement.settlement_statement SET status = 'approved', fees = $4, decided_label = $2, decided_at = now(), decision_note = $3, updated_at = now()
        WHERE settlement_id = $1`, [st.settlement_id, label, note || null, JSON.stringify(fees)],
    );
    await logAccess(c, 'write', 'procurement.settlement_statement', st.settlement_id);
    return { status: 'approved', fees: fees.filter((f) => f.payer === side) };
  }));
  res.json(out);
}));

router.post('/settlements/:id/payment', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const paidOn = str(b.paid_on);
  const ref = str(b.ref);
  const amount = Number(b.amount);
  if (!DATE_RE.test(paidOn) || paidOn > todayBkk()) fail(400, 'invalid_paid_on');
  if (ref.length < 2 || ref.length > 200) fail(400, 'invalid_ref');
  const out = await db(req, async (c) => txn(c, async () => {
    const { st, side } = await stCtx(c, req.params.id, me, { lock: true });
    if (side !== 'buyer') fail(403, 'only_buyer_records_payment');
    if (st.status !== 'approved') fail(409, 'settlement_not_approved', { status: st.status });
    if (!Number.isFinite(amount) || Math.abs(amount - Number(st.outstanding)) > 0.005) fail(400, 'amount_must_equal_outstanding', { outstanding: Number(st.outstanding) });
    await c.query(
      `UPDATE procurement.settlement_statement SET status = 'payment_recorded', payment_amount = $2, payment_paid_on = $3, payment_ref = $4,
              payment_recorded_at = now(), ack_note = NULL, updated_at = now() WHERE settlement_id = $1`, [st.settlement_id, ST.r2(amount), paidOn, ref],
    );
    await logAccess(c, 'write', 'procurement.settlement_statement', st.settlement_id);
    return { status: 'payment_recorded' };
  }));
  res.json(out);
}));

router.post('/settlements/:id/acknowledge', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const received = b.received === true;
  const note = str(b.note);
  if (note.length > 500) fail(400, 'invalid_note');
  if (!received && note.length < 2) fail(400, 'reason_required');
  const out = await db(req, async (c) => txn(c, async () => {
    const { st, side } = await stCtx(c, req.params.id, me, { lock: true });
    if (side !== 'supplier') fail(403, 'only_supplier_acknowledges');
    if (st.status !== 'payment_recorded') fail(409, 'payment_not_recorded', { status: st.status });
    await c.query(
      `UPDATE procurement.settlement_statement SET status = $2, settled_at = CASE WHEN $2 = 'settled' THEN now() END, ack_note = $3, updated_at = now()
        WHERE settlement_id = $1`, [st.settlement_id, received ? 'settled' : 'approved', note || null],
    );
    await logAccess(c, 'write', 'procurement.settlement_statement', st.settlement_id);
    return { status: received ? 'settled' : 'approved' };
  }));
  res.json(out);
}));

router.post('/settlements/:id/cancel', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => txn(c, async () => {
    const { st, side } = await stCtx(c, req.params.id, me, { lock: true });
    if (st.prepared_side !== side) fail(403, 'only_preparer');
    if (!['draft', 'returned', 'submitted'].includes(st.status)) fail(409, 'settlement_locked', { status: st.status });
    await c.query(`UPDATE procurement.settlement_delivery SET active = false WHERE settlement_id = $1`, [st.settlement_id]);
    await c.query(`UPDATE procurement.settlement_statement SET status = 'cancelled', cancelled_at = now(), updated_at = now() WHERE settlement_id = $1`, [st.settlement_id]);
    return { status: 'cancelled' };
  }));
  res.json(out);
}));

// ---------------------------------------------------------------- ค่าธรรมเนียม (ผู้จ่าย)

router.get('/procurement-fees', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => (await c.query(
    `SELECT f.charge_id, f.charge_no, f.payer_side, f.fee_type, f.rate, f.basis_amount, f.basis_qty, f.fee_amount, f.status,
            to_char(f.due_date, 'YYYY-MM-DD') AS due_date, to_char(f.paid_on, 'YYYY-MM-DD') AS paid_on, f.bank_ref, f.decision_note, f.created_at,
            s.settlement_no, po.po_number, r.round_no
       FROM procurement.procurement_fee_charge f
       JOIN procurement.settlement_statement s ON s.settlement_id = f.settlement_id
       JOIN procurement.sourcing_allocation a ON a.allocation_id = s.allocation_id
       JOIN procurement.sourcing_round r ON r.round_id = a.round_id
       LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
      WHERE f.payer_org_id = $1 ORDER BY f.created_at DESC LIMIT 300`, [me],
  )).rows);
  res.json(out);
}));

router.post('/procurement-fees/:id/report', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const paidOn = str(b.paid_on);
  const ref = str(b.bank_ref);
  const note = str(b.note);
  if (!DATE_RE.test(paidOn) || paidOn > todayBkk()) fail(400, 'invalid_paid_on');
  if (ref.length < 2 || ref.length > 120) fail(400, 'invalid_bank_ref');
  if (note.length > 500) fail(400, 'invalid_note');
  needUuid(req.params.id, 'charge_not_found');
  const out = await db(req, async (c) => {
    const r = (await c.query(
      `UPDATE procurement.procurement_fee_charge SET status = 'reported', paid_on = $3, bank_ref = $4, report_note = $5, reported_at = now()
        WHERE charge_id = $1 AND payer_org_id = $2 AND status = 'due' RETURNING charge_id, charge_no, status`, [req.params.id, me, paidOn, ref, note || null],
    )).rows[0];
    if (!r) {
      const x = (await c.query('SELECT status FROM procurement.procurement_fee_charge WHERE charge_id = $1 AND payer_org_id = $2', [req.params.id, me])).rows[0];
      if (!x) fail(404, 'charge_not_found');
      fail(409, 'charge_status_conflict', { current_status: x.status });
    }
    await logAccess(c, 'write', 'procurement.procurement_fee_charge', r.charge_id);
    return r;
  });
  res.json(out);
}));

// ---------------------------------------------------------------- ทีมงาน

function readAgreement(b, partial = false) {
  const v = {};
  const has = (k) => b[k] !== undefined;
  if (!partial || has('name')) { v.name = str(b.name); if (v.name.length < 2 || v.name.length > 200) fail(400, 'invalid_name'); }
  ['buyer_org_id', 'supplier_org_id', 'master_id'].forEach((k) => {
    if (partial) return;
    const x = str(b[k]);
    if (x && !UUID_RE.test(x)) fail(400, `invalid_${k}`);
    v[k] = x || null;
  });
  if (!partial) {
    v.fee_type = str(b.fee_type);
    if (!['percent', 'per_unit', 'fixed'].includes(v.fee_type)) fail(400, 'invalid_fee_type');
    v.payer = str(b.payer);
    if (!['buyer', 'supplier'].includes(v.payer)) fail(400, 'invalid_payer');
    v.valid_from = str(b.valid_from) || todayBkk();
    if (!DATE_RE.test(v.valid_from)) fail(400, 'invalid_valid_from');
  }
  if (!partial || has('rate')) {
    v.rate = Number(b.rate);
    if (!Number.isFinite(v.rate) || v.rate < 0 || v.rate > 1e9) fail(400, 'invalid_rate');
  }
  if (!partial || has('valid_to')) {
    v.valid_to = str(b.valid_to) || null;
    if (v.valid_to && !DATE_RE.test(v.valid_to)) fail(400, 'invalid_valid_to');
  }
  if (has('active')) v.active = b.active === true;
  if (!partial || has('note')) { v.note = str(b.note) || null; if (v.note && v.note.length > 1000) fail(400, 'invalid_note'); }
  return v;
}
const AG_COLS = `g.*, bo.org_name AS buyer_name, so.org_name AS supplier_name, m.master_no,
  (SELECT count(*)::int FROM procurement.procurement_fee_charge f WHERE f.agreement_id = g.agreement_id) AS charge_count`;
const AG_FROM = `procurement.fee_agreement g LEFT JOIN identity.organization bo ON bo.org_id = g.buyer_org_id
  LEFT JOIN identity.organization so ON so.org_id = g.supplier_org_id LEFT JOIN procurement.master_po m ON m.master_id = g.master_id`;
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
const pgFail = (e) => {
  if (e && e.code === '23514' && /percent_cap/.test(e.constraint || '')) fail(400, 'percent_over_cap', { max: 20 });
  if (e && e.code === '23514' && /window/.test(e.constraint || '')) fail(400, 'invalid_valid_to');
  if (e && e.code === '23503') fail(400, 'reference_not_found');
  throw e;
};

admin.get('/procurement-fees/agreements', wrap(async (req, res) => {
  res.json(await adb(req, async (c) => (await c.query(`SELECT ${AG_COLS} FROM ${AG_FROM} ORDER BY g.active DESC, g.created_at DESC`)).rows));
}));

admin.post('/procurement-fees/agreements', wrap(async (req, res) => {
  const v = readAgreement(req.body || {});
  const out = await adb(req, async (c) => {
    const id = (await c.query(
      `INSERT INTO procurement.fee_agreement (name, buyer_org_id, supplier_org_id, master_id, fee_type, rate, payer, valid_from, valid_to, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING agreement_id`,
      [v.name, v.buyer_org_id, v.supplier_org_id, v.master_id, v.fee_type, v.rate, v.payer, v.valid_from, v.valid_to, v.note, by(req)],
    ).catch(pgFail)).rows[0].agreement_id;
    await logAccess(c, 'write', 'procurement.fee_agreement', id);
    return (await c.query(`SELECT ${AG_COLS} FROM ${AG_FROM} WHERE g.agreement_id = $1`, [id])).rows[0];
  });
  res.status(201).json(out);
}));

admin.put('/procurement-fees/agreements/:id', wrap(async (req, res) => {
  needUuid(req.params.id, 'agreement_not_found');
  const v = readAgreement(req.body || {}, true);
  const keys = Object.keys(v);
  if (!keys.length) fail(400, 'nothing_to_update');
  const out = await adb(req, async (c) => {
    const r = (await c.query(
      `UPDATE procurement.fee_agreement SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE agreement_id = $1 RETURNING agreement_id`,
      [req.params.id, ...keys.map((k) => v[k])],
    ).catch(pgFail)).rows[0];
    if (!r) fail(404, 'agreement_not_found');
    await logAccess(c, 'write', 'procurement.fee_agreement', r.agreement_id);
    return (await c.query(`SELECT ${AG_COLS} FROM ${AG_FROM} WHERE g.agreement_id = $1`, [r.agreement_id])).rows[0];
  });
  res.json(out);
}));

// ค้นผู้ซื้อ/ผู้ขาย และใบสั่งซื้อหลัก สำหรับกำหนดขอบเขตข้อตกลง
admin.get('/procurement-fees/parties', wrap(async (req, res) => {
  const q = str(req.query.q).slice(0, 80);
  if (q.length < 2) fail(400, 'query_too_short');
  const out = await adb(req, async (c) => ({
    orgs: (await c.query(
      `SELECT o.org_id, o.org_name, array_agg(DISTINCT r.role_type ORDER BY r.role_type) AS roles
         FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id AND r.status = 'Verified'
        WHERE o.org_name ILIKE '%' || $1 || '%' AND r.role_type IN ('Buyer', 'Mill', 'Cooperative', 'RiceCollector', 'FeedSupplier', 'InputSupplier', 'RiceBroker')
        GROUP BY o.org_id, o.org_name ORDER BY o.org_name LIMIT 20`, [q],
    )).rows,
    masters: (await c.query(
      `SELECT m.master_id, m.master_no, r.round_no, r.product_description, b.org_name AS buyer_name
         FROM procurement.master_po m JOIN procurement.sourcing_round r ON r.round_id = m.round_id JOIN identity.organization b ON b.org_id = m.buyer_org_id
        WHERE m.master_no ILIKE '%' || $1 || '%' OR r.round_no ILIKE '%' || $1 || '%' ORDER BY m.created_at DESC LIMIT 20`, [q],
    )).rows,
  }));
  res.json(out);
}));

admin.get('/procurement-fees/charges', wrap(async (req, res) => {
  const status = str(req.query.status);
  const out = await adb(req, async (c) => (await c.query(
    `SELECT f.*, to_char(f.due_date, 'YYYY-MM-DD') AS due_date, to_char(f.paid_on, 'YYYY-MM-DD') AS paid_on, p.org_name AS payer_name,
            g.name AS agreement_name, s.settlement_no, s.taxable_amount, po.po_number, r.round_no
       FROM procurement.procurement_fee_charge f
       JOIN identity.organization p ON p.org_id = f.payer_org_id
       JOIN procurement.fee_agreement g ON g.agreement_id = f.agreement_id
       JOIN procurement.settlement_statement s ON s.settlement_id = f.settlement_id
       JOIN procurement.sourcing_allocation a ON a.allocation_id = s.allocation_id
       JOIN procurement.sourcing_round r ON r.round_id = a.round_id
       LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
      WHERE ($1 = '' OR f.status = $1) ORDER BY (f.status = 'reported') DESC, f.created_at DESC LIMIT 500`, [status],
  )).rows);
  res.json(out);
}));

admin.post('/procurement-fees/charges/:id/decision', wrap(async (req, res) => {
  needUuid(req.params.id, 'charge_not_found');
  const action = str(req.body && req.body.action);
  const note = str(req.body && req.body.note).slice(0, 500) || null;
  const plan = { paid: [['due', 'reported'], 'paid'], reject: [['reported'], 'due'], waive: [['due', 'reported'], 'waived'] }[action];
  if (!plan) fail(400, 'invalid_action');
  if (action !== 'paid' && !note) fail(400, 'note_required');
  const out = await adb(req, async (c) => {
    const cur = (await c.query('SELECT status FROM procurement.procurement_fee_charge WHERE charge_id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!cur) fail(404, 'charge_not_found');
    if (!plan[0].includes(cur.status)) fail(409, 'charge_status_conflict', { current_status: cur.status });
    const r = (await c.query(
      `UPDATE procurement.procurement_fee_charge
          SET status = $2, decided_at = now(), decided_by_subject_id = $3, decision_note = $4,
              paid_on = CASE WHEN $2 = 'paid' THEN COALESCE(paid_on, (now() AT TIME ZONE 'Asia/Bangkok')::date) WHEN $2 = 'due' THEN NULL ELSE paid_on END,
              bank_ref = CASE WHEN $2 = 'due' THEN NULL ELSE bank_ref END
        WHERE charge_id = $1 RETURNING charge_id, charge_no, status`, [req.params.id, plan[1], req.subject.subjectId || null, note],
    )).rows[0];
    await logAccess(c, 'write', 'procurement.procurement_fee_charge', r.charge_id);
    return r;
  });
  res.json(out);
}));

admin.get('/procurement-fees/settlements', wrap(async (req, res) => {
  const status = str(req.query.status);
  const out = await adb(req, async (c) => (await c.query(
    `SELECT s.settlement_id, s.settlement_no, s.status, s.accepted_qty, s.taxable_amount, s.net_payable, s.outstanding, s.created_at,
            po.po_number, r.round_no, b.org_name AS buyer_name, sp.org_name AS supplier_name
       FROM procurement.settlement_statement s
       JOIN procurement.sourcing_allocation a ON a.allocation_id = s.allocation_id
       JOIN procurement.sourcing_round r ON r.round_id = a.round_id
       LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
       JOIN identity.organization b ON b.org_id = s.buyer_org_id
       JOIN identity.organization sp ON sp.org_id = s.supplier_org_id
      WHERE ($1 = '' OR s.status = $1) ORDER BY s.created_at DESC LIMIT 500`, [status],
  )).rows);
  res.json(out);
}));

module.exports = router;
module.exports.admin = admin;
