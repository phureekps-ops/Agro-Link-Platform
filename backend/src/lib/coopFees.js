/**
 * แพ็กเกจพอร์ทัลสหกรณ์ T3 (db/grant_coop_fees_t3.sql)
 *   ค่าธรรมเนียมการขายข้าว: ใบแจ้งหนี้ค่าข้าวสาร/ข้าวเปลือกที่สหกรณ์เป็นผู้ขาย "ชำระครบ" → ยอด = net_amount × อัตราตามแพ็กเกจที่มีผล
 *   ส่วนแบ่งรายได้คาร์บอนเครดิต: สหกรณ์ต้องอยู่แพ็กเกจ Max · อัตรา = saas.plan_setting.carbon_share_percent (ทีมงานตั้ง)
 */
const CP = require('./coopPlan');

const r2 = (n) => Math.round(Number(n) * 100) / 100;
const httpErr = (status, error, extra = {}) => Object.assign(new Error(error), { status, body: { error, ...extra } });
const rates = (s) => {
  const x = (s && s.rice_sale_fee_percent) || {};
  return Object.fromEntries(CP.TIERS.map((t) => [t, Number(x[t] || 0)]));
};

/** เรียกจาก lib/riceFinance.invoicePaid เมื่อใบแจ้งหนี้เปลี่ยนเป็น paid — ไม่สร้างซ้ำ (invoice_id unique) */
async function onInvoicePaid(c, invoiceId) {
  const i = (await c.query(
    `SELECT i.invoice_id, i.kind, i.issuer_org_id, i.net_amount, r.product_form
       FROM procurement.rice_invoice i JOIN procurement.sourcing_round r ON r.round_id = i.round_id
      WHERE i.invoice_id = $1`, [invoiceId],
  )).rows[0];
  if (!i || i.kind !== 'rice' || !['milled', 'paddy'].includes(i.product_form)) return null;
  if (!(await CP.isCooperative(c, i.issuer_org_id))) return null;
  const p = await CP.loadPlan(c, i.issuer_org_id);
  if (!p) return null;
  const tier = CP.effective(p).tier;
  const s = await CP.settings(c);
  const pct = rates(s)[tier];
  if (!(pct > 0)) return null;
  return (await c.query(
    `INSERT INTO procurement.coop_sale_fee_charge (charge_no, invoice_id, coop_org_id, tier, base_amount, fee_percent, fee_amount, due_date)
     VALUES ('AGL-RSF-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYY') || '-' || lpad(nextval('procurement.coop_sale_fee_seq')::text, 6, '0'),
             $1, $2, $3, $4, $5, $6, (now() AT TIME ZONE 'Asia/Bangkok')::date + $7::int)
     ON CONFLICT (invoice_id) DO NOTHING RETURNING *`,
    [i.invoice_id, i.issuer_org_id, tier, Number(i.net_amount), pct, r2((Number(i.net_amount) * pct) / 100), s.sale_fee_due_days],
  )).rows[0] || null;
}

/** อัตราส่วนแบ่งคาร์บอนของสหกรณ์ · access = สิทธิ์เมนูคาร์บอนตามแพ็กเกจ ('full' = Max) */
async function carbonTerms(c, orgId) {
  const s = await CP.settings(c);
  const p = await CP.loadPlan(c, orgId);
  return { pct: Number(s.carbon_share_percent), access: p ? CP.accessFor(CP.effective(p), 'carbon') : 'none' };
}

module.exports = { rates, onInvoicePaid, carbonTerms, r2, httpErr };
