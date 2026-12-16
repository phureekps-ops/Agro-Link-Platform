/**
 * ใบสรุปยอดชำระ + ค่าธรรมเนียมระบบจัดซื้อ — Rice Procurement SDS R3 (db/grant_rice_settlement_r3.sql)
 *
 *   readAdjustments(list)                รายการปรับอื่น [{ label, amount (บวก = เพิ่มให้ผู้ขาย · ลบ = หัก), reason }] ≤ 10 รายการ
 *   totals({ deliveries, unitPrice, adjustments, vat, wht })   ตัวเลขทั้งใบ (ฟังก์ชันล้วน)
 *   pickAgreement(list, ctx, payer)      ข้อตกลงที่เจาะจงที่สุดของผู้จ่ายฝั่งนั้น (ฟังก์ชันล้วน)
 *   feeOf(agreement, basis, qty)         ค่าธรรมเนียมตามข้อตกลง (ฟังก์ชันล้วน)
 *   unsettledDeliveries(c, allocationId, settlementId?)   เที่ยวที่ผู้ซื้อรับแล้ว (รวมรับแบบหัก %) ที่ยังไม่อยู่ในใบที่มีผล
 *   context(c, allocationId)             ผลจัดสรร + ใบสั่งซื้อ + รอบ + ใบหลัก + ข้อมูลค่าขนส่ง/ผู้ให้กู้
 *   feesPreview(c, ctx, t, onDate)       ค่าธรรมเนียมที่จะเกิด (ผู้ซื้อ/ผู้ขาย) ตามข้อตกลงที่มีผล
 *   paidViaInvoices(c, deliveryIds)      เงินที่ผู้รับยืนยันได้รับแล้วผ่านใบแจ้งหนี้ค่าสินค้าของเที่ยวเหล่านี้
 */
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const VAT = [0, 7];
const WHT = [0, 1, 2, 3, 5];
const FEE_DUE_DAYS = 15;

class SettlementError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new SettlementError(status, error, extra); };

function readAdjustments(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > 10) fail(400, 'invalid_adjustments');
  return list.map((x, i) => {
    const label = String((x && x.label) || '').trim();
    const reason = String((x && x.reason) || '').trim();
    const amount = Number(x && x.amount);
    if (label.length < 2 || label.length > 120) fail(400, 'invalid_adjustment_label', { index: i });
    if (reason.length < 5 || reason.length > 500) fail(400, 'adjustment_reason_required', { index: i });
    if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1e10) fail(400, 'invalid_adjustment_amount', { index: i });
    return { label, amount: r2(amount), reason };
  });
}

function totals({ deliveries, unitPrice, adjustments = [], vat = 0, wht = 0 }) {
  const price = Number(unitPrice);
  const accepted = r2(deliveries.reduce((s, d) => s + Number(d.quantity), 0));
  const gross = r2(deliveries.reduce((s, d) => s + Number(d.quantity) * price, 0));
  const quality = r2(deliveries.reduce((s, d) => s + (Number(d.quantity) * price * Number(d.deduction_percent || 0)) / 100, 0));
  const adj = r2(adjustments.reduce((s, a) => s + Number(a.amount), 0));
  const taxable = r2(gross - quality + adj);
  const vatAmt = r2((taxable * Number(vat)) / 100);
  const whtAmt = r2((taxable * Number(wht)) / 100);
  return {
    accepted_qty: accepted, gross_amount: gross, quality_adjustment: quality, adjustment_total: adj,
    taxable_amount: taxable, vat_amount: vatAmt, wht_amount: whtAmt, net_payable: r2(taxable + vatAmt - whtAmt),
  };
}

const ymd = (d) => {
  if (!d) return null;
  if (d instanceof Date) return new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 10);
  return String(d).slice(0, 10);
};
const ts = (d) => (d ? new Date(d).getTime() : 0);
/** คะแนนความเจาะจง: ใบสั่งซื้อหลัก 4 · ผู้ขาย 2 · ผู้ซื้อ 1 — ข้อตกลงที่ระบุค่าแล้วต้องตรงทุกค่า */
const specificity = (a) => (a.master_id ? 4 : 0) + (a.supplier_org_id ? 2 : 0) + (a.buyer_org_id ? 1 : 0);
function pickAgreement(list, ctx, payer) {
  const ok = list.filter((a) => a.active && a.payer === payer
    && (!a.buyer_org_id || a.buyer_org_id === ctx.buyerOrgId)
    && (!a.supplier_org_id || a.supplier_org_id === ctx.supplierOrgId)
    && (!a.master_id || a.master_id === ctx.masterId)
    && ymd(a.valid_from) <= ctx.onDate && (!a.valid_to || ymd(a.valid_to) >= ctx.onDate));
  ok.sort((x, y) => specificity(y) - specificity(x) || ymd(y.valid_from).localeCompare(ymd(x.valid_from)) || ts(y.created_at) - ts(x.created_at));
  return ok[0] || null;
}

function feeOf(a, basis, qty) {
  const rate = Number(a.rate);
  if (a.fee_type === 'percent') return r2((Number(basis) * rate) / 100);
  if (a.fee_type === 'per_unit') return r2(Number(qty) * rate);
  return r2(rate);
}

async function unsettledDeliveries(c, allocationId, settlementId = null) {
  return (await c.query(
    `SELECT d.delivery_id, d.delivered_on, d.quantity, d.quality_deduction_percent AS deduction_percent, d.acceptance, d.ticket_ref, d.vehicle_plate
       FROM procurement.sourcing_delivery d
      WHERE d.allocation_id = $1 AND d.status = 'confirmed'
        AND NOT EXISTS (SELECT 1 FROM procurement.settlement_delivery sd WHERE sd.delivery_id = d.delivery_id AND sd.active
                         AND ($2::uuid IS NULL OR sd.settlement_id <> $2))
      ORDER BY d.delivered_on, d.recorded_at`, [allocationId, settlementId],
  )).rows;
}

async function context(c, allocationId) {
  const a = (await c.query(
    `SELECT a.allocation_id, a.round_id, a.mill_org_id AS supplier_org_id, a.unit_price, a.price_basis, a.quantity, a.po_id,
            po.po_number, po.status AS po_status, r.exporter_org_id AS buyer_org_id, r.broker_org_id, r.round_no, r.quantity_unit,
            m.master_id, m.master_no, s.org_name AS supplier_name, b.org_name AS buyer_name
       FROM procurement.sourcing_allocation a
       JOIN procurement.sourcing_round r ON r.round_id = a.round_id
       JOIN identity.organization s ON s.org_id = a.mill_org_id
       JOIN identity.organization b ON b.org_id = r.exporter_org_id
       LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
       LEFT JOIN procurement.master_po m ON m.round_id = a.round_id
      WHERE a.allocation_id = $1`, [allocationId],
  )).rows[0];
  if (!a) return null;
  const rejected = (await c.query(
    `SELECT COALESCE(SUM(quantity), 0) AS q FROM procurement.sourcing_delivery WHERE allocation_id = $1 AND status = 'rejected'`, [allocationId],
  )).rows[0].q;
  const freight = (await c.query(
    `SELECT COALESCE(SUM(i.net_amount), 0) AS amount, COALESCE(json_agg(DISTINCT o.org_name) FILTER (WHERE o.org_name IS NOT NULL), '[]') AS carriers
       FROM procurement.rice_invoice i JOIN identity.organization o ON o.org_id = i.issuer_org_id
      WHERE i.allocation_id = $1 AND i.kind = 'freight' AND i.status <> 'cancelled'`, [allocationId],
  )).rows[0];
  const lender = (await c.query(
    `SELECT f.app_no, f.approved_amount, f.repayment_account, l.org_name AS lender_name
       FROM procurement.rice_finance_application f JOIN identity.organization l ON l.org_id = f.lender_org_id
      WHERE f.allocation_id = $1 AND f.status = 'approved' ORDER BY f.created_at DESC LIMIT 1`, [allocationId],
  )).rows[0] || null;
  return {
    ...a,
    rejected_qty: r2(rejected),
    freight_info: {
      // ราคาหน้าคลัง = ผู้ซื้อจ่ายผู้ขนส่ง · ราคาส่งถึง = ผู้ขายจ่าย (รวมในราคาแล้ว) — แสดงเพื่อกระทบยอด ไม่หักจากยอดสินค้า
      payer: a.price_basis === 'delivered' ? 'supplier' : 'buyer', invoiced_amount: r2(freight.amount), carriers: freight.carriers,
    },
    lender_info: lender,
  };
}

async function feesPreview(c, ctx, t, onDate) {
  const list = (await c.query('SELECT * FROM procurement.fee_agreement WHERE active')).rows;
  const k = { buyerOrgId: ctx.buyer_org_id, supplierOrgId: ctx.supplier_org_id, masterId: ctx.master_id, onDate };
  return ['buyer', 'supplier'].map((payer) => {
    const a = pickAgreement(list, k, payer);
    if (!a) return null;
    return {
      payer, agreement_id: a.agreement_id, agreement_name: a.name, fee_type: a.fee_type, rate: Number(a.rate),
      basis_amount: t.taxable_amount, basis_qty: t.accepted_qty, fee_amount: feeOf(a, t.taxable_amount, t.accepted_qty),
    };
  }).filter(Boolean);
}

async function paidViaInvoices(c, deliveryIds) {
  if (!deliveryIds.length) return 0;
  return r2((await c.query(
    `SELECT COALESCE(SUM(p.amount), 0) AS v FROM procurement.rice_payment p
      WHERE p.status = 'received' AND p.invoice_id IN (
        SELECT DISTINCT x.invoice_id FROM procurement.rice_invoice_delivery x JOIN procurement.rice_invoice i ON i.invoice_id = x.invoice_id
         WHERE x.delivery_id = ANY($1::uuid[]) AND x.active AND x.kind = 'rice' AND i.status <> 'cancelled')`, [deliveryIds],
  )).rows[0].v);
}

module.exports = {
  VAT, WHT, FEE_DUE_DAYS, SettlementError, readAdjustments, totals, specificity, pickAgreement, feeOf, unsettledDeliveries, context, feesPreview, paidViaInvoices, r2,
};
