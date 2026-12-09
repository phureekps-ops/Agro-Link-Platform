/**
 * ระบบรวบรวมข้าว ระยะ 3 (db/grant_rice_procurement_phase3.sql) — สินเชื่อเพื่อรับซื้อ · ใบแจ้งหนี้ค่าข้าว/ค่าขนส่งแยกบัญชี · การชำระเงิน
 *
 * AgroLink ไม่ถือเงินและไม่อนุมัติสินเชื่อแทน: ทุกยอดในไฟล์นี้คือ "บันทึก" ของธุรกรรมที่เกิดนอกระบบ
 *
 *   readApplication / readDecision / readDisbRequest / readDisbDecision / readRepayment / readInvoice / readPayment / readAck
 *                                    ตรวจข้อมูลเข้า → { value } | { error }
 *   financeTotals(c, appIds)         ยอดอนุมัติ / เบิกแล้ว / รอเบิก / ชำระคืน / คงค้าง ต่อคำขอ
 *   approvedFinanceFor(c, allocId)   สินเชื่อที่อนุมัติแล้วของใบสั่งซื้อ (ผู้ซื้อต้องจ่ายค่าข้าวเข้าบัญชีผู้ให้กู้)
 *   uninvoiced(c, allocId, kind)     เที่ยวที่ผู้ซื้อยืนยันรับแล้วแต่ยังไม่อยู่ในใบแจ้งหนี้ประเภทนี้
 *   invoicePaid(c, invoiceId)        ยอดที่ผู้รับเงินยืนยันแล้ว / ที่ผู้จ่ายบันทึกรอยืนยัน → ปรับสถานะใบแจ้งหนี้
 */
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const money = (v) => (v === undefined || v === null || v === '' ? NaN : r2(v));
const okMoney = (n) => n > 0 && n <= 1e11;
const ids = (v) => (Array.isArray(v) ? [...new Set(v.map(String))] : []);
const filesOk = (f) => f.length <= 8 && f.every((x) => UUID_RE.test(x));

class FinanceError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}

function readApplication(b) {
  const v = {
    allocationId: str(b.allocation_id), lenderId: str(b.lender_org_id), amount: money(b.requested_amount),
    purpose: str(b.purpose), plan: str(b.supply_plan) || null,
  };
  if (!UUID_RE.test(v.allocationId)) return { error: 'allocation_not_found' };
  if (!UUID_RE.test(v.lenderId)) return { error: 'lender_required' };
  if (!okMoney(v.amount)) return { error: 'invalid_amount' };
  if (v.purpose.length < 5 || v.purpose.length > 1000) return { error: 'purpose_required' };
  if (v.plan && v.plan.length > 2000) return { error: 'invalid_supply_plan' };
  return { value: v };
}

function readDecision(b) {
  const approve = b.approve === true;
  const v = {
    approve, amount: money(b.approved_amount), terms: str(b.terms) || null, due: str(b.repayment_due),
    account: str(b.repayment_account), note: str(b.note) || null,
  };
  if (!approve) {
    if (!v.note || v.note.length < 2) return { error: 'reason_required' };
    return { value: v };
  }
  if (!okMoney(v.amount)) return { error: 'invalid_amount' };
  if (!DATE_RE.test(v.due) || v.due < todayBkk()) return { error: 'invalid_repayment_due' };
  if (v.account.length < 5 || v.account.length > 300) return { error: 'repayment_account_required' };
  if (v.terms && v.terms.length > 2000) return { error: 'invalid_terms' };
  if (v.note && v.note.length > 1000) return { error: 'invalid_note' };
  return { value: v };
}

function readDisbRequest(b) {
  const v = { amount: money(b.amount), note: str(b.note), lots: ids(b.lot_ids), files: ids(b.file_ids) };
  if (!okMoney(v.amount)) return { error: 'invalid_amount' };
  if (v.note.length < 5 || v.note.length > 1000) return { error: 'request_note_required' };
  if (v.lots.length > 30 || !v.lots.every((x) => UUID_RE.test(x))) return { error: 'invalid_lots' };
  if (!filesOk(v.files)) return { error: 'invalid_files' };
  if (!v.lots.length && !v.files.length) return { error: 'evidence_required' };
  return { value: v };
}

function readDisbDecision(b) {
  const disburse = b.disburse === true;
  const v = { disburse, paidTo: str(b.paid_to), ref: str(b.transfer_ref), on: str(b.disbursed_on), note: str(b.note) || null };
  if (!disburse) {
    if (!v.note || v.note.length < 2) return { error: 'reason_required' };
    return { value: v };
  }
  if (v.paidTo.length < 2 || v.paidTo.length > 500) return { error: 'paid_to_required' };
  if (v.ref.length < 2 || v.ref.length > 200) return { error: 'transfer_ref_required' };
  if (!DATE_RE.test(v.on) || v.on > todayBkk()) return { error: 'invalid_disbursed_on' };
  return { value: v };
}

function readRepayment(b) {
  const v = { amount: money(b.amount), on: str(b.paid_on), source: str(b.source) || 'supplier', ref: str(b.ref) || null, note: str(b.note) || null };
  if (!okMoney(v.amount)) return { error: 'invalid_amount' };
  if (!DATE_RE.test(v.on) || v.on > todayBkk()) return { error: 'invalid_paid_on' };
  if (!['supplier', 'other'].includes(v.source)) return { error: 'invalid_source' };
  if (v.ref && v.ref.length > 200) return { error: 'invalid_ref' };
  if (v.note && v.note.length > 500) return { error: 'invalid_note' };
  return { value: v };
}

function readInvoice(b) {
  const v = {
    allocationId: str(b.allocation_id), kind: str(b.kind), due: str(b.due_date), account: str(b.pay_to_account),
    deduction: b.deduction_amount === undefined || b.deduction_amount === null || b.deduction_amount === '' ? 0 : r2(b.deduction_amount),
    deductionNote: str(b.deduction_note) || null, note: str(b.note) || null,
  };
  if (!UUID_RE.test(v.allocationId)) return { error: 'allocation_not_found' };
  if (!['rice', 'freight'].includes(v.kind)) return { error: 'invalid_kind' };
  if (!DATE_RE.test(v.due) || v.due < todayBkk()) return { error: 'invalid_due_date' };
  if (v.account && (v.account.length < 5 || v.account.length > 300)) return { error: 'invalid_pay_to_account' };
  if (!(v.deduction >= 0)) return { error: 'invalid_deduction' };
  if (v.deduction > 0 && (!v.deductionNote || v.deductionNote.length < 2)) return { error: 'deduction_note_required' };
  if (v.deductionNote && v.deductionNote.length > 500) return { error: 'invalid_deduction_note' };
  if (v.note && v.note.length > 500) return { error: 'invalid_note' };
  return { value: v };
}

function readPayment(b) {
  const v = {
    amount: money(b.amount), on: str(b.paid_on), method: str(b.method) || 'transfer', ref: str(b.ref), note: str(b.note) || null,
    files: ids(b.file_ids),
  };
  if (!okMoney(v.amount)) return { error: 'invalid_amount' };
  if (!DATE_RE.test(v.on) || v.on > todayBkk()) return { error: 'invalid_paid_on' };
  if (!['transfer', 'cheque', 'other'].includes(v.method)) return { error: 'invalid_method' };
  if (v.ref.length < 2 || v.ref.length > 200) return { error: 'payment_ref_required' };
  if (v.note && v.note.length > 500) return { error: 'invalid_note' };
  if (!filesOk(v.files)) return { error: 'invalid_files' };
  return { value: v };
}

function readAck(b) {
  const v = { received: b.received === true, note: str(b.note) || null };
  if (!v.received && (!v.note || v.note.length < 2)) return { error: 'reason_required' };
  if (v.note && v.note.length > 500) return { error: 'invalid_note' };
  return { value: v };
}

/** ยอดต่อคำขอ: { approved, disbursed, pending, repaid, outstanding, available } */
async function financeTotals(c, appIds) {
  if (!appIds.length) return new Map();
  const rows = (await c.query(
    `SELECT a.app_id, COALESCE(a.approved_amount, 0) AS approved,
            COALESCE((SELECT SUM(d.amount) FROM procurement.rice_finance_disbursement d WHERE d.app_id = a.app_id AND d.status = 'disbursed'), 0) AS disbursed,
            COALESCE((SELECT SUM(d.amount) FROM procurement.rice_finance_disbursement d WHERE d.app_id = a.app_id AND d.status = 'requested'), 0) AS pending,
            COALESCE((SELECT SUM(r.amount) FROM procurement.rice_finance_repayment r WHERE r.app_id = a.app_id), 0) AS repaid
       FROM procurement.rice_finance_application a WHERE a.app_id = ANY($1::uuid[])`, [appIds],
  )).rows;
  return new Map(rows.map((x) => {
    const t = { approved: Number(x.approved), disbursed: Number(x.disbursed), pending: Number(x.pending), repaid: Number(x.repaid) };
    t.outstanding = r2(t.disbursed - t.repaid);
    t.available = r2(t.approved - t.disbursed - t.pending);
    return [x.app_id, t];
  }));
}

async function approvedFinanceFor(c, allocationId) {
  return (await c.query(
    `SELECT app_id, lender_org_id, repayment_account FROM procurement.rice_finance_application
      WHERE allocation_id = $1 AND status = 'approved'`, [allocationId],
  )).rows[0] || null;
}

async function uninvoiced(c, allocationId, kind) {
  return (await c.query(
    `SELECT d.delivery_id, d.quantity, d.quality_deduction_percent, to_char(d.delivered_on, 'YYYY-MM-DD') AS delivered_on
       FROM procurement.sourcing_delivery d
      WHERE d.allocation_id = $1 AND d.status = 'confirmed'
        AND NOT EXISTS (SELECT 1 FROM procurement.rice_invoice_delivery x WHERE x.delivery_id = d.delivery_id AND x.kind = $2 AND x.active)
      ORDER BY d.delivered_on, d.recorded_at`, [allocationId, kind],
  )).rows.map((d) => ({ ...d, quantity: Number(d.quantity), quality_deduction_percent: Number(d.quality_deduction_percent || 0) }));
}

/** F3: ส่วนหักคุณภาพรายเที่ยว (รับแบบมีเงื่อนไข) ของค่าสินค้า = ปริมาณ × ราคา × % หัก — ค่าขนส่งไม่หัก */
function qualityDeductions(ds, unitPrice, kind) {
  const lines = ds.map((d) => ({ ...d, quality_deduction: kind === 'rice' ? r2((d.quantity * Number(unitPrice) * d.quality_deduction_percent) / 100) : 0 }));
  return { lines, total: r2(lines.reduce((x, d) => x + d.quality_deduction, 0)) };
}

/** ยอดชำระของใบแจ้งหนี้ + ปรับสถานะเป็น paid เมื่อผู้รับเงินยืนยันครบ */
async function invoicePaid(c, invoiceId) {
  const x = (await c.query(
    `SELECT i.net_amount, i.status,
            COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'received'), 0) AS received,
            COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'recorded'), 0) AS pending
       FROM procurement.rice_invoice i LEFT JOIN procurement.rice_payment p ON p.invoice_id = i.invoice_id
      WHERE i.invoice_id = $1 GROUP BY i.invoice_id`, [invoiceId],
  )).rows[0];
  const out = { net: Number(x.net_amount), received: Number(x.received), pending: Number(x.pending) };
  out.remaining = r2(out.net - out.received - out.pending);
  if (x.status === 'issued' && out.received + 1e-9 >= out.net) {
    await c.query(`UPDATE procurement.rice_invoice SET status = 'paid', paid_at = now() WHERE invoice_id = $1`, [invoiceId]);
    out.status = 'paid';
    // T3: สหกรณ์ขายข้าว → ค่าธรรมเนียมการขายตามแพ็กเกจ (อัตรา 0 = ไม่ออกยอด)
    out.sale_fee = await require('./coopFees').onInvoicePaid(c, invoiceId); // eslint-disable-line global-require
  } else out.status = x.status;
  return out;
}

module.exports = {
  FinanceError, readApplication, readDecision, readDisbRequest, readDisbDecision, readRepayment, readInvoice, readPayment, readAck,
  financeTotals, approvedFinanceFor, uninvoiced, qualityDeductions, invoicePaid, r2, todayBkk,
};
