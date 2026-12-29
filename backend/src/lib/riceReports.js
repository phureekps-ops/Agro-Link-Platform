/**
 * รายงานระบบจัดซื้อ (Rice Procurement SDS R5) — KPI 17 ตัว + รายงาน 10 ชุด + ส่งออก CSV/Excel
 *
 *   ขอบเขตผู้ดู (f.side):  'buyer'    ผู้ซื้อ/หยง — รอบที่ตนเป็นผู้ซื้อหรือหยง
 *                         'supplier' ผู้ขาย — เฉพาะข้อเสนอ/ผลจัดสรร/เที่ยว/ล็อตของตน
 *                         'admin'    ทีมงาน — ทุกองค์กร
 *   ตัวกรอง:  from/to (YYYY-MM-DD, เวลาไทย) · rice_type · province (จังหวัดต้นทางของสินค้า) · buyer_id · supplier_id
 *            excludeDemo (ทีมงาน): ไม่นับธุรกรรมตัวอย่าง (DEMO, SDS R7) — ค่าเริ่มต้น เว้นแต่ include_demo=1 หรือกรองคู่ค้าที่เป็นองค์กรตัวอย่าง
 *
 *   ปริมาณแต่ละขั้นแยกกันเสมอ (SDS Part 10): ความต้องการ → เสนอขาย → จับคู่ → ทำสัญญา (ผู้ขายยืนยัน/ออก PO) →
 *   ตรวจคุณภาพ → ส่งออกจากต้นทาง → ถึงปลายทาง → รับ / ปฏิเสธ — ไม่มีช่องปริมาณช่องเดียวแทนทุกขั้น
 *   KPI และรายงานระดับรอบ (procurement · suppliers · regional) ใช้ "วันที่ประกาศความต้องการ" เป็นช่วงวันที่
 *   รายงานระดับเหตุการณ์ใช้วันที่ของเหตุการณ์นั้น (วันส่ง · วันออก PO · วันจัดทำใบสรุปยอด ฯลฯ) · สต็อกเป็นยอด ณ ปัจจุบัน
 */
const RL = require('./riceLots');

const MAX_ROWS = 5000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class ReportError extends Error { constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; } }
const fail = (status, error, extra) => { throw new ReportError(status, error, extra); };

const RICE_TYPE_TH = RL.RICE_TYPE_TH || {};
const FORM_TH = { paddy: 'ข้าวเปลือก', milled: 'ข้าวสาร', brown: 'ข้าวกล้อง', broken: 'ปลายข้าว' };
const ROUND_ST = {
  pending_exporter: 'รอผู้ซื้อตอบรับ', pending_approval: 'รอทีมงานเปิดตลาด', open: 'เปิดรับข้อเสนอ', allocating: 'กำลังจัดสรร',
  awaiting_mills: 'รอผู้ขายยืนยัน', completed: 'ออกใบสั่งซื้อแล้ว', cancelled: 'ยกเลิก',
};
const DLV_ST = { recorded: 'ส่งแล้ว รอผู้ซื้อรับ', confirmed: 'ผู้ซื้อรับแล้ว', disputed: 'โต้แย้ง', rejected: 'ปฏิเสธ' };
const ACC_TH = { full: 'รับเต็ม', conditional: 'รับแบบหักราคา' };
const PO_ST = { acknowledged: 'ผู้ขายรับทราบ', in_fulfillment: 'กำลังส่งมอบ', completed: 'ส่งครบ', cancelled: 'ยกเลิก', issued: 'ออกแล้ว' };
const ST_ST = { draft: 'ร่าง', submitted: 'รออนุมัติ', returned: 'ตีกลับ', approved: 'อนุมัติ รอจ่าย', payment_recorded: 'จ่ายแล้ว รอยืนยัน', settled: 'ปิดยอด', cancelled: 'ยกเลิก' };
const FEE_ST = { due: 'รอชำระ', reported: 'แจ้งโอนแล้ว', paid: 'ชำระแล้ว', waived: 'ยกเว้น' };
const FEE_TYPE = { percent: '% ของมูลค่า', per_unit: 'บาท/หน่วย', fixed: 'คงที่' };
const INSP_ROLE = { mill: 'ผู้ขาย', buyer: 'ผู้ซื้อ', agrolink: 'ทีมงาน AgroLink', inspector: 'ผู้ตรวจภายนอก', lab: 'ห้องปฏิบัติการ', origin: 'ต้นทาง (ผู้ขาย)', destination: 'ปลายทาง (ผู้ซื้อ)' };
const PARAM_TH = { moisture: 'ความชื้น', foreign_matter: 'สิ่งเจือปน', whole_kernel: 'ต้นข้าว', broken: 'ข้าวหัก', yellow: 'เมล็ดเหลือง', damaged: 'เมล็ดเสีย', chalky: 'ท้องไข่', red: 'ข้าวแดง', whiteness: 'ความขาว', purity: 'ความบริสุทธิ์' };

const n = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const r2 = (v) => (v === null ? null : Math.round(v * 100) / 100);
const productOf = (row) => (row.rice_type ? `${RICE_TYPE_TH[row.rice_type] || row.rice_type}${row.variety ? ` (${row.variety})` : ''}` : (row.commodity_name || row.product_description || ''));
const measuredText = (m) => Object.entries(m || {}).map(([k, v]) => `${PARAM_TH[k] || k} ${v}`).join(' · ');

/** อ่านตัวกรองจาก query */
function readFilters(q) {
  const s = (v) => (v === undefined || v === null ? '' : String(v).trim());
  const f = { from: s(q.from) || null, to: s(q.to) || null, riceType: s(q.rice_type) || null, province: s(q.province) || null, buyerId: s(q.buyer_id) || null, supplierId: s(q.supplier_id) || null };
  const okDate = (d) => { if (!DATE_RE.test(d)) return false; const t = new Date(`${d}T00:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; };
  if ((f.from && !okDate(f.from)) || (f.to && !okDate(f.to))) fail(400, 'invalid_date');
  if (f.from && f.to && f.from > f.to) fail(400, 'invalid_date_range');
  if (f.riceType && !RICE_TYPE_TH[f.riceType]) fail(400, 'invalid_rice_type');
  if (f.province && f.province.length > 60) fail(400, 'invalid_province');
  if ((f.buyerId && !UUID_RE.test(f.buyerId)) || (f.supplierId && !UUID_RE.test(f.supplierId))) fail(400, 'invalid_party');
  return f;
}

/** ตัวช่วยสร้างเงื่อนไข SQL แบบมีพารามิเตอร์ */
function sqlCtx(f) {
  const params = [];
  const P = (v) => { params.push(v); return `$${params.length}`; };
  const date = (col, isDate = false) => {
    const d = isDate ? col : `(${col} AT TIME ZONE 'Asia/Bangkok')::date`;
    const c = [];
    if (f.from) c.push(`${d} >= ${P(f.from)}::date`);
    if (f.to) c.push(`${d} <= ${P(f.to)}::date`);
    return c;
  };
  /** ขอบเขตรอบ: ผู้ซื้อ/หยงของรอบ · ผู้ขายที่เสนอในรอบ · ตัวกรองผู้ซื้อ/ชนิดข้าว */
  const round = (r = 'r') => {
    const c = [];
    if (f.side === 'buyer') { const me = P(f.me); c.push(`(${r}.exporter_org_id = ${me} OR ${r}.broker_org_id = ${me})`); }
    if (f.side === 'supplier') c.push(`EXISTS (SELECT 1 FROM procurement.sourcing_offer xo WHERE xo.round_id = ${r}.round_id AND xo.mill_org_id = ${P(f.me)})`);
    if (f.buyerId) c.push(`${r}.exporter_org_id = ${P(f.buyerId)}`);
    if (f.riceType) c.push(`${r}.rice_type = ${P(f.riceType)}`);
    if (f.excludeDemo) c.push(`NOT procurement.is_demo_org(${r}.exporter_org_id)`);
    return c;
  };
  /** ขอบเขตผู้ขาย: ผู้ขายเห็นเฉพาะของตน · ตัวกรองผู้ขาย · จังหวัดต้นทาง */
  const mill = (col, provExpr) => {
    const c = [];
    if (f.side === 'supplier') c.push(`${col} = ${P(f.me)}`);
    if (f.supplierId) c.push(`${col} = ${P(f.supplierId)}`);
    if (f.province && provExpr) c.push(`${provExpr} = ${P(f.province)}`);
    if (f.excludeDemo) c.push(`NOT procurement.is_demo_org(${col})`);
    return c;
  };
  const where = (conds) => (conds.length ? conds.join(' AND ') : 'TRUE');
  return { params, P, date, round, mill, where };
}
const PROV = 'COALESCE(lt.province, so.origin_province)';
const ALLOC_JOIN = `JOIN procurement.sourcing_offer so ON so.offer_id = a.offer_id LEFT JOIN procurement.rice_lot lt ON lt.lot_id = a.lot_id`;

// ------------------------------------------------------------------ KPI
async function kpi(c, f) {
  const x = sqlCtx(f);
  const rr = [...x.round('r'), ...x.date('r.created_at')];
  if (f.province) rr.push(`EXISTS (SELECT 1 FROM procurement.sourcing_offer po_ LEFT JOIN procurement.rice_lot pl_ ON pl_.lot_id = po_.lot_id
     WHERE po_.round_id = r.round_id AND COALESCE(pl_.province, po_.origin_province) = ${x.P(f.province)})`);
  const aa = x.mill('a.mill_org_id', PROV);
  const oo = x.mill('o.mill_org_id', 'COALESCE(ol.province, o.origin_province)');
  // สต็อก: ผู้ขาย = ของตน · ทีมงาน = ทั้งหมด (กรองผู้ซื้อ = ล็อตที่จัดสรรให้ผู้ซื้อนั้น) · ผู้ซื้อ = ไม่แสดง (ไม่ใช่สต็อกของผู้ซื้อ)
  const ll = [`l.status = 'active'`];
  if (f.side === 'supplier') ll.push(`l.supplier_org_id = ${x.P(f.me)}`);
  if (f.excludeDemo) ll.push('NOT procurement.is_demo_org(l.supplier_org_id)');
  if (f.supplierId) ll.push(`l.supplier_org_id = ${x.P(f.supplierId)}`);
  if (f.buyerId) ll.push(`EXISTS (SELECT 1 FROM procurement.sourcing_allocation ba JOIN procurement.sourcing_round br ON br.round_id = ba.round_id
    WHERE ba.lot_id = l.lot_id AND ba.state IN ('proposed', 'pending_mill', 'accepted') AND br.exporter_org_id = ${x.P(f.buyerId)})`);
  if (f.riceType) ll.push(`l.rice_type = ${x.P(f.riceType)}`);
  if (f.province) ll.push(`l.province = ${x.P(f.province)}`);
  const feeScope = f.side === 'admin' ? 'TRUE' : `fc.payer_org_id = ${x.P(f.me)}`;
  const inspScope = f.side === 'admin' ? 'TRUE' : (() => { const me = x.P(f.me); return `(q.requester_org_id = ${me} OR q.inspector_org_id = ${me} OR q.delivery_id IN (SELECT delivery_id FROM dd) OR q.lot_id IN (SELECT lot_id FROM ll))`; })();
  const sql = `
    WITH rr AS (SELECT r.* FROM procurement.sourcing_round r WHERE ${x.where(rr)}),
    aa AS (SELECT a.* FROM procurement.sourcing_allocation a JOIN rr ON rr.round_id = a.round_id ${ALLOC_JOIN} WHERE ${x.where(aa)}),
    oo AS (SELECT o.* FROM procurement.sourcing_offer o JOIN rr ON rr.round_id = o.round_id LEFT JOIN procurement.rice_lot ol ON ol.lot_id = o.lot_id
            WHERE o.status <> 'withdrawn' AND ${x.where(oo)}),
    dd AS (SELECT d.* FROM procurement.sourcing_delivery d WHERE d.allocation_id IN (SELECT allocation_id FROM aa)),
    dq AS (SELECT d.delivery_id, d.quantity,
              (SELECT i.quality_class FROM procurement.delivery_inspection i WHERE i.delivery_id = d.delivery_id ORDER BY (i.side = 'destination') DESC, i.created_at DESC LIMIT 1) AS cls,
              (SELECT q.result FROM procurement.inspection_request q WHERE q.delivery_id = d.delivery_id AND q.status = 'completed' ORDER BY q.completed_at DESC LIMIT 1) AS tp
            FROM dd d),
    ss AS (SELECT s.* FROM procurement.settlement_statement s WHERE s.allocation_id IN (SELECT allocation_id FROM aa)),
    ll AS (SELECT l.* FROM procurement.rice_lot l WHERE ${x.where(ll)})
    SELECT
      (SELECT count(*) FROM rr)::int AS requirements,
      (SELECT COALESCE(sum(quantity), 0) FROM rr) AS required_qty,
      (SELECT count(*) FROM oo)::int AS quotations,
      (SELECT COALESCE(sum(max_qty), 0) FROM oo) AS quoted_qty,
      (SELECT COALESCE(sum(quantity), 0) FROM aa WHERE state IN ('pending_mill', 'accepted')) AS matched_qty,
      (SELECT COALESCE(sum(quantity), 0) FROM aa WHERE state = 'accepted') AS contracted_qty,
      (SELECT COALESCE(sum(GREATEST(r.quantity - COALESCE((SELECT sum(a.quantity) FROM aa a WHERE a.round_id = r.round_id AND a.state = 'accepted'), 0), 0)), 0)
         FROM rr r WHERE r.status IN ('awaiting_mills', 'completed')) AS shortage_qty,
      (SELECT COALESCE(sum(po.total_amount), 0) FROM aa JOIN procurement.purchase_order po ON po.po_id = aa.po_id WHERE po.status <> 'cancelled') AS po_value,
      (SELECT count(*) FROM aa JOIN procurement.purchase_order po ON po.po_id = aa.po_id WHERE po.status NOT IN ('completed', 'cancelled'))::int AS active_pos,
      (SELECT COALESCE(sum(l.on_hand - l.reserved - l.blocked), 0) FROM ll l) AS available_qty,
      (SELECT COALESCE(sum(l.reserved), 0) FROM ll l) AS reserved_qty,
      (SELECT COALESCE(sum(quantity), 0) FROM dq WHERE cls IS NOT NULL OR tp IS NOT NULL) AS inspected_qty,
      (SELECT COALESCE(sum(quantity), 0) FROM dq WHERE (cls IN ('A', 'B', 'C') OR (cls IS NULL AND tp IN ('PASS', 'CONDITIONAL_PASS')))
          AND COALESCE(tp, 'PASS') NOT IN ('FAIL', 'RETEST_REQUIRED')) AS quality_approved_qty,
      (SELECT COALESCE(sum(quantity), 0) FROM dd) AS dispatched_qty,
      (SELECT COALESCE(sum(d.quantity), 0) FROM dd d WHERE d.status <> 'recorded' OR d.received_at IS NOT NULL
          OR EXISTS (SELECT 1 FROM procurement.transport_trip t WHERE t.delivery_id = d.delivery_id AND t.status = 'arrived')) AS delivered_qty,
      (SELECT COALESCE(sum(quantity), 0) FROM dd WHERE status = 'confirmed') AS accepted_qty,
      (SELECT COALESCE(sum(quantity), 0) FROM dd WHERE status = 'rejected') AS rejected_qty,
      (SELECT count(*) FROM dd WHERE status = 'recorded')::int AS pending_deliveries,
      (SELECT COALESCE(sum(outstanding), 0) FROM ss WHERE status IN ('draft', 'submitted', 'returned', 'approved')) AS outstanding_settlement,
      (SELECT count(*) FROM ss WHERE status IN ('submitted', 'approved', 'payment_recorded'))::int AS pending_settlements,
      (SELECT COALESCE(sum(net_payable), 0) FROM ss WHERE status = 'settled') AS completed_value,
      (SELECT COALESCE(sum(fc.fee_amount) FILTER (WHERE fc.status <> 'waived'), 0) FROM procurement.procurement_fee_charge fc
         WHERE fc.settlement_id IN (SELECT settlement_id FROM ss) AND ${feeScope}) AS agrolink_fees,
      (SELECT COALESCE(sum(fc.fee_amount) FILTER (WHERE fc.status = 'paid'), 0) FROM procurement.procurement_fee_charge fc
         WHERE fc.settlement_id IN (SELECT settlement_id FROM ss) AND ${feeScope}) AS agrolink_fees_paid,
      (SELECT count(*) FROM procurement.inspection_request q WHERE q.status IN ('requested', 'accepted') AND ${inspScope})::int AS pending_inspections`;
  const k = (await c.query(sql, x.params)).rows[0];
  const out = {};
  Object.entries(k).forEach(([key, v]) => { out[key] = typeof v === 'number' ? v : r2(n(v)); });
  if (f.side === 'buyer') { out.available_qty = null; out.reserved_qty = null; }
  if (f.side === 'supplier') out.shortage_qty = null;

  // กราฟ: ปริมาณตามชนิดสินค้า (ต้องการ · ทำสัญญา · รับแล้ว)
  const y = sqlCtx(f);
  const r3 = [...y.round('r'), ...y.date('r.created_at')];
  if (f.province) r3.push(`EXISTS (SELECT 1 FROM procurement.sourcing_offer po_ LEFT JOIN procurement.rice_lot pl_ ON pl_.lot_id = po_.lot_id
     WHERE po_.round_id = r.round_id AND COALESCE(pl_.province, po_.origin_province) = ${y.P(f.province)})`);
  const a3 = y.mill('a.mill_org_id', PROV);
  const byType = (await c.query(`
    WITH rr AS (SELECT r.* FROM procurement.sourcing_round r WHERE ${y.where(r3)}),
    aa AS (SELECT a.*, rr.rice_type, rr.commodity_id FROM procurement.sourcing_allocation a JOIN rr ON rr.round_id = a.round_id ${ALLOC_JOIN} WHERE ${y.where(a3)})
    SELECT g.rice_type, cm.name_th AS commodity_name, sum(g.required) AS required, sum(g.contracted) AS contracted, sum(g.accepted) AS accepted FROM (
      SELECT rice_type, commodity_id, quantity AS required, 0 AS contracted, 0 AS accepted FROM rr WHERE ${f.side === 'supplier' ? 'FALSE' : 'TRUE'}
      UNION ALL SELECT rice_type, commodity_id, 0, quantity, 0 FROM aa WHERE state = 'accepted'
      UNION ALL SELECT aa.rice_type, aa.commodity_id, 0, 0, d.quantity FROM procurement.sourcing_delivery d JOIN aa ON aa.allocation_id = d.allocation_id WHERE d.status = 'confirmed'
    ) g LEFT JOIN procurement.commodity cm ON cm.commodity_id = g.commodity_id
    GROUP BY 1, 2 ORDER BY sum(g.required) + sum(g.contracted) DESC LIMIT 12`, y.params)).rows
    .map((g) => ({ label: g.rice_type ? (RICE_TYPE_TH[g.rice_type] || g.rice_type) : (g.commodity_name || 'อื่น ๆ'), required: r2(n(g.required)), contracted: r2(n(g.contracted)), accepted: r2(n(g.accepted)) }));
  return { side: f.side, kpi: out, by_product: byType };
}

// ------------------------------------------------------------------ รายงาน 10 ชุด
const col = (key, header, type = 'text', width) => ({ key, header, type, width });
const REPORTS = {
  procurement: {
    title: 'รายงานการจัดซื้อของผู้ซื้อ (รายความต้องการ)', dateBasis: 'วันที่ประกาศความต้องการ',
    columns: [col('round_no', 'เลขที่', 'text', 20), col('created_on', 'วันที่ประกาศ', 'text', 12), col('buyer_name', 'ผู้ซื้อ', 'text', 28), col('product', 'สินค้า', 'text', 26),
      col('required_qty', 'ต้องการ (ตัน)', 'number'), col('offers', 'จำนวนข้อเสนอ', 'number', 10), col('quoted_qty', 'เสนอขายรวม (ตัน)', 'number'), col('contracted_qty', 'ทำสัญญา (ตัน)', 'number'),
      col('shortage_qty', 'ขาด (ตัน)', 'number'), col('contract_value', 'มูลค่าสัญญา (บาท)', 'money', 18), col('dispatched_qty', 'ส่งออกจากต้นทาง (ตัน)', 'number'),
      col('accepted_qty', 'รับแล้ว (ตัน)', 'number'), col('rejected_qty', 'ปฏิเสธ (ตัน)', 'number'), col('status_th', 'สถานะ', 'text', 18)],
    async run(c, f) {
      const x = sqlCtx(f);
      const conds = [...x.round('r'), ...x.date('r.created_at')];
      if (f.province) conds.push(`EXISTS (SELECT 1 FROM procurement.sourcing_offer po_ LEFT JOIN procurement.rice_lot pl_ ON pl_.lot_id = po_.lot_id
         WHERE po_.round_id = r.round_id AND COALESCE(pl_.province, po_.origin_province) = ${x.P(f.province)})`);
      const mo = x.where(x.mill('o.mill_org_id'));
      const ma = x.where(x.mill('a.mill_org_id'));
      const rows = (await c.query(`
        SELECT r.round_no, to_char(r.created_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') AS created_on, b.org_name AS buyer_name, r.rice_type, r.variety, r.product_description,
               cm.name_th AS commodity_name, r.quantity AS required_qty, r.status,
               (SELECT count(*) FROM procurement.sourcing_offer o WHERE o.round_id = r.round_id AND o.status <> 'withdrawn' AND ${mo})::int AS offers,
               (SELECT COALESCE(sum(o.max_qty), 0) FROM procurement.sourcing_offer o WHERE o.round_id = r.round_id AND o.status <> 'withdrawn' AND ${mo}) AS quoted_qty,
               (SELECT COALESCE(sum(a.quantity), 0) FROM procurement.sourcing_allocation a WHERE a.round_id = r.round_id AND a.state = 'accepted' AND ${ma}) AS contracted_qty,
               (SELECT COALESCE(sum(a.quantity * a.unit_price), 0) FROM procurement.sourcing_allocation a WHERE a.round_id = r.round_id AND a.state = 'accepted' AND ${ma}) AS contract_value,
               (SELECT COALESCE(sum(d.quantity), 0) FROM procurement.sourcing_delivery d JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id WHERE d.round_id = r.round_id AND ${ma}) AS dispatched_qty,
               (SELECT COALESCE(sum(d.quantity), 0) FROM procurement.sourcing_delivery d JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id WHERE d.round_id = r.round_id AND d.status = 'confirmed' AND ${ma}) AS accepted_qty,
               (SELECT COALESCE(sum(d.quantity), 0) FROM procurement.sourcing_delivery d JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id WHERE d.round_id = r.round_id AND d.status = 'rejected' AND ${ma}) AS rejected_qty
          FROM procurement.sourcing_round r JOIN identity.organization b ON b.org_id = r.exporter_org_id LEFT JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id
         WHERE ${x.where(conds)} ORDER BY r.created_at DESC LIMIT ${MAX_ROWS + 1}`, x.params)).rows;
      return rows.map((r) => ({
        ...r, product: productOf(r), status_th: ROUND_ST[r.status] || r.status,
        shortage_qty: f.side !== 'supplier' && ['awaiting_mills', 'completed'].includes(r.status) ? r2(Math.max(n(r.required_qty) - n(r.contracted_qty), 0)) : null,
      }));
    },
  },
  suppliers: {
    title: 'รายงานผลการดำเนินงานของผู้ขาย', dateBasis: 'วันที่ประกาศความต้องการ',
    columns: [col('supplier_name', 'ผู้ขาย', 'text', 30), col('supplier_type', 'ประเภท', 'text', 14), col('offers', 'ข้อเสนอ', 'number', 9), col('quoted_qty', 'เสนอขาย (ตัน)', 'number'),
      col('won', 'ได้รับจัดสรร (รายการ)', 'number', 12), col('contracted_qty', 'ทำสัญญา (ตัน)', 'number'), col('declined', 'ไม่รับ/หมดเวลา', 'number', 12), col('contract_value', 'มูลค่าสัญญา (บาท)', 'money', 18),
      col('dispatched_qty', 'ส่งแล้ว (ตัน)', 'number'), col('accepted_qty', 'รับแล้ว (ตัน)', 'number'), col('rejected_qty', 'ปฏิเสธ (ตัน)', 'number'),
      col('acceptance_rate', 'อัตรารับ %', 'number', 10), col('avg_deduction', 'หักคุณภาพเฉลี่ย %', 'number', 12), col('on_time_rate', 'ส่งตรงเวลา %', 'number', 11)],
    async run(c, f) {
      const x = sqlCtx(f);
      const rs = x.where([...x.round('r'), ...x.date('r.created_at')]);
      const ms = x.where(x.mill('a.mill_org_id', PROV));
      const os = x.where(x.mill('o.mill_org_id', 'COALESCE(ol.province, o.origin_province)'));
      const rows = (await c.query(`
        WITH rr AS (SELECT r.* FROM procurement.sourcing_round r WHERE ${rs}),
        al AS (SELECT a.*, rr.delivery_from, rr.delivery_to FROM procurement.sourcing_allocation a JOIN rr ON rr.round_id = a.round_id ${ALLOC_JOIN} WHERE ${ms}),
        ofs AS (SELECT o.mill_org_id, count(*)::int AS offers, sum(o.max_qty) AS quoted_qty FROM procurement.sourcing_offer o JOIN rr ON rr.round_id = o.round_id
                  LEFT JOIN procurement.rice_lot ol ON ol.lot_id = o.lot_id WHERE o.status <> 'withdrawn' AND ${os} GROUP BY 1),
        ag AS (SELECT mill_org_id, count(*) FILTER (WHERE state = 'accepted')::int AS won, sum(quantity) FILTER (WHERE state = 'accepted') AS contracted_qty,
                      sum(quantity * unit_price) FILTER (WHERE state = 'accepted') AS contract_value, count(*) FILTER (WHERE state IN ('declined', 'expired'))::int AS declined
                 FROM al GROUP BY 1),
        dg AS (SELECT al.mill_org_id, sum(d.quantity) AS dispatched_qty, sum(d.quantity) FILTER (WHERE d.status = 'confirmed') AS accepted_qty,
                      sum(d.quantity) FILTER (WHERE d.status = 'rejected') AS rejected_qty, count(*) FILTER (WHERE d.status IN ('confirmed', 'rejected'))::int AS decided,
                      count(*) FILTER (WHERE d.status = 'confirmed')::int AS confirmed, avg(COALESCE(d.quality_deduction_percent, 0)) FILTER (WHERE d.status = 'confirmed') AS avg_deduction,
                      count(*) FILTER (WHERE d.delivered_on <= al.delivery_to)::int AS on_time, count(*)::int AS trips
                 FROM procurement.sourcing_delivery d JOIN al ON al.allocation_id = d.allocation_id GROUP BY 1),
        ids AS (SELECT mill_org_id FROM ofs UNION SELECT mill_org_id FROM ag)
        SELECT m.org_name AS supplier_name, m.org_type, ofs.offers, ofs.quoted_qty, ag.won, ag.contracted_qty, ag.declined, ag.contract_value,
               dg.dispatched_qty, dg.accepted_qty, dg.rejected_qty, dg.decided, dg.confirmed, dg.avg_deduction, dg.on_time, dg.trips
          FROM ids JOIN identity.organization m ON m.org_id = ids.mill_org_id LEFT JOIN ofs ON ofs.mill_org_id = ids.mill_org_id
          LEFT JOIN ag ON ag.mill_org_id = ids.mill_org_id LEFT JOIN dg ON dg.mill_org_id = ids.mill_org_id
         ORDER BY ag.contracted_qty DESC NULLS LAST, m.org_name LIMIT ${MAX_ROWS + 1}`, x.params)).rows;
      const TYPE_TH = { Mill: 'โรงสี', Cooperative: 'สหกรณ์', RiceCollector: 'ลานรับซื้อพืชผล', FeedSupplier: 'ผู้ขายวัตถุดิบ', InputSupplier: 'ผู้จำหน่ายปัจจัย' };
      return rows.map((r) => ({
        ...r, supplier_type: TYPE_TH[r.org_type] || r.org_type,
        acceptance_rate: r.decided ? r2((r.confirmed / r.decided) * 100) : null, avg_deduction: r.avg_deduction === null ? null : r2(n(r.avg_deduction)),
        on_time_rate: r.trips ? r2((r.on_time / r.trips) * 100) : null,
      }));
    },
  },
  inventory: {
    title: 'รายงานสต็อกข้าวรายล็อต (ยอด ณ ปัจจุบัน)', dateBasis: 'ยอด ณ ปัจจุบัน (ไม่ใช้ช่วงวันที่)',
    columns: [col('lot_no', 'เลขล็อต', 'text', 22), col('supplier_name', 'ผู้ขาย', 'text', 28), col('form_th', 'รูปแบบ', 'text', 10), col('product', 'ชนิด/พันธุ์', 'text', 24),
      col('harvest_season', 'ฤดู', 'text', 9), col('warehouse_name', 'คลัง', 'text', 20), col('province', 'จังหวัด', 'text', 14), col('on_hand', 'คงเหลือ (ตัน)', 'number'),
      col('reserved', 'จองแล้ว (ตัน)', 'number'), col('blocked', 'ระงับ (ตัน)', 'number'), col('free_stock', 'ขายได้ (ตัน)', 'number'),
      col('quality_th', 'คุณภาพ', 'text', 12), col('verification_th', 'ตรวจยืนยัน', 'text', 12), col('asking_price', 'ราคาเสนอขาย', 'money')],
    async run(c, f) {
      const x = sqlCtx(f);
      const conds = [`l.status = 'active'`];
      if (f.side === 'supplier') conds.push(`l.supplier_org_id = ${x.P(f.me)}`);
      if (f.side === 'buyer') {
        const me = x.P(f.me);
        conds.push(`EXISTS (SELECT 1 FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id
          WHERE a.lot_id = l.lot_id AND a.state IN ('proposed', 'pending_mill', 'accepted') AND (r.exporter_org_id = ${me} OR r.broker_org_id = ${me}))`);
      }
      if (f.excludeDemo) conds.push('NOT procurement.is_demo_org(l.supplier_org_id)');
      if (f.supplierId) conds.push(`l.supplier_org_id = ${x.P(f.supplierId)}`);
      if (f.buyerId) conds.push(`EXISTS (SELECT 1 FROM procurement.sourcing_allocation ba JOIN procurement.sourcing_round br ON br.round_id = ba.round_id
    WHERE ba.lot_id = l.lot_id AND ba.state IN ('proposed', 'pending_mill', 'accepted') AND br.exporter_org_id = ${x.P(f.buyerId)})`);
      if (f.riceType) conds.push(`l.rice_type = ${x.P(f.riceType)}`);
      if (f.province) conds.push(`l.province = ${x.P(f.province)}`);
      const rows = (await c.query(`
        SELECT l.lot_no, s.org_name AS supplier_name, l.product_form, l.rice_type, l.variety, l.harvest_season, l.warehouse_name, l.province,
               l.on_hand, l.reserved, l.blocked, (l.on_hand - l.reserved - l.blocked) AS free_stock, l.quality_status, l.verification, l.asking_price
          FROM procurement.rice_lot l JOIN identity.organization s ON s.org_id = l.supplier_org_id
         WHERE ${x.where(conds)} ORDER BY s.org_name, l.lot_no LIMIT ${MAX_ROWS + 1}`, x.params)).rows;
      return rows.map((r) => ({
        ...r, form_th: FORM_TH[r.product_form] || r.product_form, product: productOf(r),
        quality_th: { passed: 'ผ่าน', failed: 'ไม่ผ่าน', pending: 'ยังไม่สรุป' }[r.quality_status] || r.quality_status || '',
        verification_th: r.verification === 'verified' ? 'ทีมงานตรวจแล้ว' : 'ผู้ขายแจ้งเอง',
      }));
    },
  },
  quality: {
    title: 'รายงานการตรวจคุณภาพ', dateBasis: 'วันที่ตรวจ',
    columns: [col('tested_on', 'วันที่ตรวจ', 'text', 12), col('kind_th', 'ตรวจ', 'text', 8), col('reference', 'อ้างอิง', 'text', 30), col('supplier_name', 'ผู้ขาย', 'text', 26),
      col('buyer_name', 'ผู้ซื้อ', 'text', 26), col('product', 'สินค้า', 'text', 20), col('inspector_th', 'ผู้ตรวจ', 'text', 18), col('inspector_org', 'หน่วยงานผู้ตรวจ', 'text', 24),
      col('measured_th', 'ค่าที่วัด', 'text', 40), col('result_th', 'ผล / ชั้นคุณภาพ', 'text', 16), col('deduction', 'หักคุณภาพ %', 'number', 10)],
    async run(c, f) {
      const x = sqlCtx(f);
      // (1) ผลตรวจระดับล็อต
      const lc = [`t.lot_id IS NOT NULL`, ...x.date('t.tested_at')];
      if (f.side === 'supplier') lc.push(`l.supplier_org_id = ${x.P(f.me)}`);
      if (f.side === 'buyer') {
        const me = x.P(f.me);
        lc.push(`EXISTS (SELECT 1 FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id
          WHERE a.lot_id = l.lot_id AND (r.exporter_org_id = ${me} OR r.broker_org_id = ${me}))`);
      }
      if (f.buyerId) lc.push(`EXISTS (SELECT 1 FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id WHERE a.lot_id = l.lot_id AND r.exporter_org_id = ${x.P(f.buyerId)})`);
      if (f.supplierId) lc.push(`l.supplier_org_id = ${x.P(f.supplierId)}`);
      if (f.excludeDemo) lc.push('NOT procurement.is_demo_org(l.supplier_org_id)');
      if (f.riceType) lc.push(`l.rice_type = ${x.P(f.riceType)}`);
      if (f.province) lc.push(`l.province = ${x.P(f.province)}`);
      // (2)(3) ผลตรวจระดับเที่ยว (ผู้ขาย/ผู้ซื้อ · ผู้ตรวจภายนอก)
      const dscope = () => x.where([...x.round('r'), ...x.mill('a.mill_org_id', PROV)]);
      const d2 = [dscope(), ...x.date('COALESCE(i.tested_at, i.created_at)')];
      const d3 = [dscope(), `q.status = 'completed'`, ...x.date('q.inspected_at')];
      const DJOIN = `JOIN procurement.sourcing_delivery d ON d.delivery_id = X.delivery_id JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id
        JOIN procurement.sourcing_round r ON r.round_id = d.round_id ${ALLOC_JOIN} JOIN identity.organization m ON m.org_id = a.mill_org_id
        JOIN identity.organization b ON b.org_id = r.exporter_org_id LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id`;
      const rows = (await c.query(`
        SELECT * FROM (
          SELECT t.tested_at AS at, 'lot' AS kind, l.lot_no AS reference, s.org_name AS supplier_name, NULL::text AS buyer_name, l.rice_type, l.variety, NULL::text AS commodity_name,
                 t.inspector_role AS role, io.org_name AS inspector_org, t.parameters AS measured, t.result, NULL::text AS quality_class, NULL::numeric AS deduction
            FROM procurement.rice_quality_test t JOIN procurement.rice_lot l ON l.lot_id = t.lot_id JOIN identity.organization s ON s.org_id = l.supplier_org_id
            LEFT JOIN identity.organization io ON io.org_id = t.inspector_org_id WHERE ${lc.join(' AND ')}
          UNION ALL
          SELECT COALESCE(i.tested_at, i.created_at), 'delivery', COALESCE(po.po_number, r.round_no) || ' · ส่ง ' || to_char(d.delivered_on, 'YYYY-MM-DD'), m.org_name, b.org_name, r.rice_type, r.variety, NULL,
                 i.side, io.org_name, i.measured, NULL, i.quality_class, i.deduction_percent
            FROM procurement.delivery_inspection i ${DJOIN.replace('X.', 'i.')} LEFT JOIN identity.organization io ON io.org_id = i.inspector_org_id WHERE ${d2.join(' AND ')}
          UNION ALL
          SELECT q.inspected_at, 'delivery', q.request_no || ' · ' || COALESCE(po.po_number, r.round_no), m.org_name, b.org_name, r.rice_type, r.variety, NULL,
                 'inspector', io.org_name, q.measurements, q.result, NULL, NULL
            FROM procurement.inspection_request q ${DJOIN.replace('X.', 'q.')} JOIN identity.organization io ON io.org_id = q.inspector_org_id WHERE ${d3.join(' AND ')}
        ) z ORDER BY at DESC LIMIT ${MAX_ROWS + 1}`, x.params)).rows;
      const RES = { pass: 'ผ่าน', fail: 'ไม่ผ่าน', PASS: 'ผ่าน', CONDITIONAL_PASS: 'ผ่านแบบมีเงื่อนไข', FAIL: 'ไม่ผ่าน', RETEST_REQUIRED: 'ต้องตรวจซ้ำ' };
      return rows.map((r) => ({
        ...r, tested_on: r.at ? new Date(new Date(r.at).getTime() + 7 * 3600e3).toISOString().slice(0, 10) : '', kind_th: r.kind === 'lot' ? 'ล็อต' : 'เที่ยวส่ง',
        product: productOf(r), inspector_th: INSP_ROLE[r.role] || r.role || '', measured_th: measuredText(r.measured),
        result_th: r.quality_class ? `ชั้น ${r.quality_class}` : (RES[r.result] || r.result || ''), deduction: r.deduction === null ? null : r2(n(r.deduction)),
      }));
    },
  },
  logistics: {
    title: 'รายงานผลการขนส่ง/ส่งมอบรายเที่ยว', dateBasis: 'วันที่ส่ง',
    columns: [col('delivered_on', 'วันที่ส่ง', 'text', 12), col('po_number', 'ใบสั่งซื้อ', 'text', 20), col('supplier_name', 'ผู้ขาย', 'text', 26), col('buyer_name', 'ผู้ซื้อ', 'text', 26),
      col('origin_province', 'ต้นทาง', 'text', 13), col('delivery_province', 'ปลายทาง', 'text', 13), col('quantity', 'ปริมาณ (ตัน)', 'number'), col('vehicle_plate', 'ทะเบียนรถ', 'text', 12),
      col('trip_th', 'สถานะเที่ยวรถ', 'text', 12), col('status_th', 'สถานะส่งมอบ', 'text', 16), col('acceptance_th', 'ผลการรับ', 'text', 14), col('deduction', 'หักคุณภาพ %', 'number', 10),
      col('weight_diff', 'ส่วนต่างน้ำหนัก %', 'number', 12), col('timing_th', 'ตามกำหนด', 'text', 11), col('lead_hours', 'ส่ง→รับ (ชม.)', 'number', 11)],
    async run(c, f) {
      const x = sqlCtx(f);
      const conds = [...x.round('r'), ...x.mill('a.mill_org_id', PROV), ...x.date('d.delivered_on', true)];
      const rows = (await c.query(`
        SELECT to_char(d.delivered_on, 'YYYY-MM-DD') AS delivered_on, COALESCE(po.po_number, r.round_no) AS po_number, m.org_name AS supplier_name, b.org_name AS buyer_name,
               ${PROV} AS origin_province, r.delivery_province, d.quantity, d.vehicle_plate, d.status, d.acceptance, d.quality_deduction_percent, d.weight_diff_percent,
               (d.delivered_on < r.delivery_from) AS early, (d.delivered_on > r.delivery_to) AS late,
               EXTRACT(EPOCH FROM (d.received_at - d.recorded_at)) / 3600 AS lead_hours,
               (SELECT t.status FROM procurement.transport_trip t WHERE t.delivery_id = d.delivery_id ORDER BY t.created_at DESC LIMIT 1) AS trip_status
          FROM procurement.sourcing_delivery d JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id JOIN procurement.sourcing_round r ON r.round_id = d.round_id
          ${ALLOC_JOIN} JOIN identity.organization m ON m.org_id = a.mill_org_id JOIN identity.organization b ON b.org_id = r.exporter_org_id
          LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
         WHERE ${x.where(conds)} ORDER BY d.delivered_on DESC, d.recorded_at DESC LIMIT ${MAX_ROWS + 1}`, x.params)).rows;
      const TRIP = { planned: 'วางแผน', assigned: 'กำหนดรถแล้ว', departed: 'ออกเดินทาง', arrived: 'ถึงปลายทาง', cancelled: 'ยกเลิก' };
      return rows.map((r) => ({
        ...r, status_th: DLV_ST[r.status] || r.status, acceptance_th: ACC_TH[r.acceptance] || '', trip_th: r.trip_status ? (TRIP[r.trip_status] || r.trip_status) : '',
        deduction: r.status === 'confirmed' ? r2(n(r.quality_deduction_percent) || 0) : null, weight_diff: r.weight_diff_percent === null ? null : r2(n(r.weight_diff_percent)),
        timing_th: r.late ? 'ล่าช้า' : r.early ? 'ก่อนกำหนด' : 'ตามกำหนด', lead_hours: r.lead_hours === null ? null : r2(n(r.lead_hours)),
      }));
    },
  },
  purchase_orders: {
    title: 'รายงานใบสั่งซื้อ', dateBasis: 'วันที่ออกใบสั่งซื้อ',
    columns: [col('po_number', 'ใบสั่งซื้อ', 'text', 20), col('master_no', 'ใบสั่งซื้อหลัก', 'text', 22), col('issued_on', 'วันที่ออก', 'text', 12), col('buyer_name', 'ผู้ซื้อ', 'text', 26),
      col('supplier_name', 'ผู้ขาย', 'text', 26), col('product', 'สินค้า', 'text', 22), col('quantity', 'สั่งซื้อ (ตัน)', 'number'), col('unit_price', 'ราคา/ตัน', 'money'),
      col('total_amount', 'มูลค่า (บาท)', 'money', 18), col('dispatched_qty', 'ส่งแล้ว (ตัน)', 'number'), col('accepted_qty', 'รับแล้ว (ตัน)', 'number'),
      col('remaining_qty', 'คงค้างส่ง (ตัน)', 'number'), col('needed_by', 'ส่งภายใน', 'text', 12), col('status_th', 'สถานะ', 'text', 14)],
    async run(c, f) {
      const x = sqlCtx(f);
      const conds = [...x.round('r'), ...x.mill('a.mill_org_id', PROV), ...x.date('po.issued_at')];
      const rows = (await c.query(`
        SELECT po.po_number, mp.master_no, to_char(po.issued_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') AS issued_on, b.org_name AS buyer_name, m.org_name AS supplier_name,
               r.rice_type, r.variety, r.product_description, cm.name_th AS commodity_name, po.quantity, po.unit_price, po.total_amount, to_char(po.needed_by_date, 'YYYY-MM-DD') AS needed_by, po.status,
               (SELECT COALESCE(sum(d.quantity), 0) FROM procurement.sourcing_delivery d WHERE d.allocation_id = a.allocation_id AND d.status <> 'rejected') AS dispatched_qty,
               (SELECT COALESCE(sum(d.quantity), 0) FROM procurement.sourcing_delivery d WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed') AS accepted_qty
          FROM procurement.sourcing_allocation a JOIN procurement.purchase_order po ON po.po_id = a.po_id JOIN procurement.sourcing_round r ON r.round_id = a.round_id
          ${ALLOC_JOIN} JOIN identity.organization m ON m.org_id = a.mill_org_id JOIN identity.organization b ON b.org_id = r.exporter_org_id
          LEFT JOIN procurement.master_po mp ON mp.round_id = r.round_id LEFT JOIN procurement.commodity cm ON cm.commodity_id = r.commodity_id
         WHERE ${x.where(conds)} ORDER BY po.issued_at DESC LIMIT ${MAX_ROWS + 1}`, x.params)).rows;
      return rows.map((r) => ({
        ...r, product: productOf(r), status_th: PO_ST[r.status] || r.status,
        remaining_qty: r.status === 'cancelled' ? 0 : r2(Math.max(n(r.quantity) - n(r.dispatched_qty), 0)),
      }));
    },
  },
  settlement: {
    title: 'รายงานใบสรุปยอดชำระ', dateBasis: 'วันที่จัดทำใบสรุปยอด',
    columns: [col('settlement_no', 'เลขที่', 'text', 20), col('created_on', 'วันที่จัดทำ', 'text', 12), col('po_number', 'ใบสั่งซื้อ', 'text', 20), col('buyer_name', 'ผู้ซื้อ', 'text', 26),
      col('supplier_name', 'ผู้ขาย', 'text', 26), col('accepted_qty', 'รับแล้ว (ตัน)', 'number'), col('gross_amount', 'มูลค่าตามราคา', 'money', 16), col('quality_adjustment', 'หักคุณภาพ', 'money'),
      col('adjustment_total', 'ปรับอื่น ๆ', 'money'), col('vat_amount', 'VAT', 'money'), col('wht_amount', 'หัก ณ ที่จ่าย', 'money'), col('net_payable', 'ยอดสุทธิ', 'money', 16),
      col('paid_via_invoices', 'ชำระผ่านใบแจ้งหนี้', 'money', 16), col('outstanding', 'ค้างชำระ', 'money', 16), col('status_th', 'สถานะ', 'text', 16), col('settled_on', 'ปิดยอดเมื่อ', 'text', 12)],
    async run(c, f) {
      const x = sqlCtx(f);
      const conds = [...x.round('r'), ...x.mill('s.supplier_org_id', PROV), ...x.date('s.created_at')];
      const rows = (await c.query(`
        SELECT s.*, to_char(s.created_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') AS created_on, to_char(s.settled_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') AS settled_on,
               po.po_number, b.org_name AS buyer_name, m.org_name AS supplier_name
          FROM procurement.settlement_statement s JOIN procurement.sourcing_allocation a ON a.allocation_id = s.allocation_id JOIN procurement.sourcing_round r ON r.round_id = s.round_id
          ${ALLOC_JOIN} JOIN identity.organization m ON m.org_id = s.supplier_org_id JOIN identity.organization b ON b.org_id = s.buyer_org_id
          LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
         WHERE ${x.where(conds)} ORDER BY s.created_at DESC LIMIT ${MAX_ROWS + 1}`, x.params)).rows;
      return rows.map((r) => ({ ...r, status_th: ST_ST[r.status] || r.status }));
    },
  },
  revenue: {
    title: 'รายงานรายได้ AgroLink (ค่าธรรมเนียมระบบจัดซื้อ)', dateBasis: 'วันที่เกิดค่าธรรมเนียม',
    columns: [col('charge_no', 'เลขที่', 'text', 20), col('created_on', 'วันที่เกิด', 'text', 12), col('settlement_no', 'จากใบสรุปยอด', 'text', 20), col('payer_name', 'ผู้จ่าย', 'text', 28),
      col('payer_side_th', 'ฝ่าย', 'text', 8), col('fee_type_th', 'แบบ', 'text', 12), col('rate', 'อัตรา', 'number', 9), col('basis_amount', 'ฐาน (บาท)', 'money', 16),
      col('fee_amount', 'ค่าธรรมเนียม (บาท)', 'money', 16), col('due_date', 'ครบกำหนด', 'text', 12), col('status_th', 'สถานะ', 'text', 14), col('paid_on', 'ชำระเมื่อ', 'text', 12)],
    async run(c, f) {
      const x = sqlCtx(f);
      const conds = [...x.date('fc.created_at')];
      if (f.side !== 'admin') conds.push(`fc.payer_org_id = ${x.P(f.me)}`);
      if (f.excludeDemo) conds.push('NOT procurement.is_demo_org(s.buyer_org_id) AND NOT procurement.is_demo_org(s.supplier_org_id)');
      if (f.buyerId) conds.push(`s.buyer_org_id = ${x.P(f.buyerId)}`);
      if (f.supplierId) conds.push(`s.supplier_org_id = ${x.P(f.supplierId)}`);
      if (f.riceType) conds.push(`r.rice_type = ${x.P(f.riceType)}`);
      if (f.province) conds.push(`${PROV} = ${x.P(f.province)}`);
      const rows = (await c.query(`
        SELECT fc.*, to_char(fc.created_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') AS created_on, to_char(fc.due_date, 'YYYY-MM-DD') AS due_date_s, to_char(fc.paid_on, 'YYYY-MM-DD') AS paid_on_s,
               s.settlement_no, p.org_name AS payer_name
          FROM procurement.procurement_fee_charge fc JOIN procurement.settlement_statement s ON s.settlement_id = fc.settlement_id
          JOIN procurement.sourcing_allocation a ON a.allocation_id = s.allocation_id JOIN procurement.sourcing_round r ON r.round_id = s.round_id ${ALLOC_JOIN}
          JOIN identity.organization p ON p.org_id = fc.payer_org_id
         WHERE ${x.where(conds)} ORDER BY fc.created_at DESC LIMIT ${MAX_ROWS + 1}`, x.params)).rows;
      return rows.map((r) => ({
        ...r, due_date: r.due_date_s, paid_on: r.paid_on_s, payer_side_th: r.payer_side === 'buyer' ? 'ผู้ซื้อ' : 'ผู้ขาย',
        fee_type_th: FEE_TYPE[r.fee_type] || r.fee_type, status_th: FEE_ST[r.status] || r.status,
      }));
    },
  },
  transactions: {
    title: 'ประวัติธุรกรรม', dateBasis: 'วันที่ของเหตุการณ์',
    columns: [col('at_th', 'เวลา', 'text', 17), col('event_th', 'เหตุการณ์', 'text', 24), col('reference', 'อ้างอิง', 'text', 26), col('buyer_name', 'ผู้ซื้อ', 'text', 26),
      col('supplier_name', 'ผู้ขาย', 'text', 26), col('quantity', 'ปริมาณ (ตัน)', 'number'), col('amount', 'จำนวนเงิน (บาท)', 'money', 18)],
    async run(c, f) {
      const x = sqlCtx(f);
      const base = x.where([...x.round('r'), ...x.mill('a.mill_org_id', PROV)]);
      const feeOk = f.side === 'admin' ? 'TRUE' : `fc.payer_org_id = ${x.P(f.me)}`;
      const outer = x.date('ev.at');
      const rows = (await c.query(`
        WITH base AS (
          SELECT a.allocation_id, a.po_id, r.round_no, b.org_name AS buyer_name, m.org_name AS supplier_name
            FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id ${ALLOC_JOIN}
            JOIN identity.organization m ON m.org_id = a.mill_org_id JOIN identity.organization b ON b.org_id = r.exporter_org_id
           WHERE ${base} AND a.po_id IS NOT NULL)
        SELECT * FROM (
          SELECT po.issued_at AS at, 'po_issued' AS event, po.po_number AS reference, base.buyer_name, base.supplier_name, po.quantity, po.total_amount AS amount
            FROM base JOIN procurement.purchase_order po ON po.po_id = base.po_id
          UNION ALL
          SELECT d.recorded_at, 'delivery_recorded', COALESCE(po.po_number, base.round_no) || ' · ส่ง ' || to_char(d.delivered_on, 'YYYY-MM-DD'), base.buyer_name, base.supplier_name, d.quantity, NULL
            FROM base JOIN procurement.sourcing_delivery d ON d.allocation_id = base.allocation_id LEFT JOIN procurement.purchase_order po ON po.po_id = base.po_id
          UNION ALL
          SELECT d.buyer_decided_at, 'delivery_' || d.status || COALESCE('_' || d.acceptance, ''), COALESCE(po.po_number, base.round_no) || ' · ส่ง ' || to_char(d.delivered_on, 'YYYY-MM-DD'),
                 base.buyer_name, base.supplier_name, d.quantity, NULL
            FROM base JOIN procurement.sourcing_delivery d ON d.allocation_id = base.allocation_id LEFT JOIN procurement.purchase_order po ON po.po_id = base.po_id
           WHERE d.buyer_decided_at IS NOT NULL
          UNION ALL
          SELECT s.decided_at, 'settlement_approved', s.settlement_no, base.buyer_name, base.supplier_name, s.accepted_qty, s.net_payable
            FROM base JOIN procurement.settlement_statement s ON s.allocation_id = base.allocation_id WHERE s.decided_at IS NOT NULL AND s.status IN ('approved', 'payment_recorded', 'settled')
          UNION ALL
          SELECT s.payment_recorded_at, 'payment_recorded', s.settlement_no || COALESCE(' · ' || s.payment_ref, ''), base.buyer_name, base.supplier_name, NULL, s.payment_amount
            FROM base JOIN procurement.settlement_statement s ON s.allocation_id = base.allocation_id WHERE s.payment_recorded_at IS NOT NULL
          UNION ALL
          SELECT s.settled_at, 'settled', s.settlement_no, base.buyer_name, base.supplier_name, NULL, s.net_payable
            FROM base JOIN procurement.settlement_statement s ON s.allocation_id = base.allocation_id WHERE s.settled_at IS NOT NULL
          UNION ALL
          SELECT fc.created_at, 'fee_charged', fc.charge_no, base.buyer_name, base.supplier_name, NULL, fc.fee_amount
            FROM base JOIN procurement.settlement_statement s ON s.allocation_id = base.allocation_id JOIN procurement.procurement_fee_charge fc ON fc.settlement_id = s.settlement_id
           WHERE ${feeOk}
        ) ev WHERE ${x.where(outer)} ORDER BY at DESC LIMIT ${MAX_ROWS + 1}`, x.params)).rows;
      const EV = {
        po_issued: 'ออกใบสั่งซื้อ', delivery_recorded: 'ผู้ขายบันทึกส่งมอบ', delivery_confirmed_full: 'ผู้ซื้อรับเต็ม', delivery_confirmed_conditional: 'ผู้ซื้อรับแบบหักราคา',
        delivery_rejected: 'ผู้ซื้อปฏิเสธ', delivery_disputed: 'โต้แย้งการส่งมอบ', settlement_approved: 'อนุมัติใบสรุปยอด', payment_recorded: 'ผู้ซื้อบันทึกการโอน',
        settled: 'ปิดยอด (ผู้ขายยืนยันรับเงิน)', fee_charged: 'เกิดค่าธรรมเนียม AgroLink',
      };
      return rows.map((r) => ({
        ...r, event_th: EV[r.event] || r.event,
        at_th: r.at ? new Date(new Date(r.at).getTime() + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : '',
      }));
    },
  },
  regional: {
    title: 'รายงานการจัดซื้อรายภาคและจังหวัด (ตามจังหวัดต้นทางของสินค้า)', dateBasis: 'วันที่ประกาศความต้องการ',
    columns: [col('region', 'ภาค', 'text', 12), col('province', 'จังหวัด', 'text', 16), col('suppliers', 'ผู้ขาย (ราย)', 'number', 10), col('offers', 'ข้อเสนอ', 'number', 9),
      col('quoted_qty', 'เสนอขาย (ตัน)', 'number'), col('contracted_qty', 'ทำสัญญา (ตัน)', 'number'), col('contract_value', 'มูลค่าสัญญา (บาท)', 'money', 18),
      col('avg_price', 'ราคาเฉลี่ย/ตัน', 'money'), col('dispatched_qty', 'ส่งแล้ว (ตัน)', 'number'), col('accepted_qty', 'รับแล้ว (ตัน)', 'number')],
    async run(c, f) {
      const x = sqlCtx(f);
      const conds = [`o.status <> 'withdrawn'`, ...x.round('r'), ...x.date('r.created_at'), ...x.mill('o.mill_org_id', 'COALESCE(ol.province, o.origin_province)')];
      const rows = (await c.query(`
        WITH ofr AS (SELECT o.offer_id, o.mill_org_id, o.max_qty, COALESCE(ol.province, o.origin_province, 'ไม่ระบุ') AS province
                       FROM procurement.sourcing_offer o JOIN procurement.sourcing_round r ON r.round_id = o.round_id LEFT JOIN procurement.rice_lot ol ON ol.lot_id = o.lot_id
                      WHERE ${x.where(conds)}),
        al AS (SELECT a.offer_id, sum(a.quantity) FILTER (WHERE a.state = 'accepted') AS contracted_qty, sum(a.quantity * a.unit_price) FILTER (WHERE a.state = 'accepted') AS contract_value
                 FROM procurement.sourcing_allocation a WHERE a.offer_id IN (SELECT offer_id FROM ofr) GROUP BY 1),
        dl AS (SELECT a.offer_id, sum(d.quantity) AS dispatched_qty, sum(d.quantity) FILTER (WHERE d.status = 'confirmed') AS accepted_qty
                 FROM procurement.sourcing_delivery d JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id WHERE a.offer_id IN (SELECT offer_id FROM ofr) GROUP BY 1)
        SELECT COALESCE(p.region_th, 'ไม่ระบุ') AS region, ofr.province, count(DISTINCT ofr.mill_org_id)::int AS suppliers, count(*)::int AS offers, sum(ofr.max_qty) AS quoted_qty,
               COALESCE(sum(al.contracted_qty), 0) AS contracted_qty, COALESCE(sum(al.contract_value), 0) AS contract_value,
               COALESCE(sum(dl.dispatched_qty), 0) AS dispatched_qty, COALESCE(sum(dl.accepted_qty), 0) AS accepted_qty
          FROM ofr LEFT JOIN al ON al.offer_id = ofr.offer_id LEFT JOIN dl ON dl.offer_id = ofr.offer_id
          LEFT JOIN registry.province p ON p.province_name_th = ofr.province
         GROUP BY 1, 2 ORDER BY 1, sum(al.contracted_qty) DESC NULLS LAST, 2 LIMIT ${MAX_ROWS + 1}`, x.params)).rows;
      return rows.map((r) => ({ ...r, avg_price: n(r.contracted_qty) > 0 ? r2(n(r.contract_value) / n(r.contracted_qty)) : null }));
    },
  },
};
const REPORT_KEYS = Object.keys(REPORTS);
const NUMERIC = new Set(['number', 'money', 'percent']);
const COUNT_KEYS = new Set(['offers', 'won', 'declined', 'suppliers']);

/** ผลรายงาน (คอลัมน์ + แถว + ผลรวมของคอลัมน์ตัวเลขที่บวกกันได้) */
async function runReport(c, key, f) {
  const R = REPORTS[key];
  if (!R) fail(404, 'report_not_found', { allowed: REPORT_KEYS });
  const all = await R.run(c, f);
  const truncated = all.length > MAX_ROWS;
  const rows = all.slice(0, MAX_ROWS).map((r) => Object.fromEntries(R.columns.map((cl) => {
    const v = r[cl.key];
    return [cl.key, NUMERIC.has(cl.type) ? (v === null || v === undefined || v === '' ? null : r2(Number(v))) : (v === null || v === undefined ? '' : String(v))];
  })));
  const NOSUM = /rate|avg|price|deduction|diff|lead|percent|unit_price/;
  const totals = {};
  R.columns.forEach((cl) => { if (NUMERIC.has(cl.type) && !NOSUM.test(cl.key)) totals[cl.key] = r2(rows.reduce((s, r) => s + (r[cl.key] || 0), 0)); });
  return { key, title: R.title, date_basis: R.dateBasis, columns: R.columns.map(({ key: k, header, type }) => ({ key: k, header, type })), rows, totals, truncated, max_rows: MAX_ROWS };
}

const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\r\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s; };
function toCsv(rep) {
  const lines = [rep.columns.map((c) => csvCell(c.header)).join(',')];
  rep.rows.forEach((r) => lines.push(rep.columns.map((c) => csvCell(r[c.key])).join(',')));
  return `﻿${lines.join('\r\n')}\r\n`;
}
function filterText(f, names = {}) {
  const p = [];
  if (f.from || f.to) p.push(`ช่วงวันที่ ${f.from || '…'} ถึง ${f.to || '…'}`);
  if (f.riceType) p.push(`ชนิดข้าว ${RICE_TYPE_TH[f.riceType] || f.riceType}`);
  if (f.province) p.push(`จังหวัดต้นทาง ${f.province}`);
  if (f.buyerId) p.push(`ผู้ซื้อ ${names.buyer || f.buyerId}`);
  if (f.supplierId) p.push(`ผู้ขาย ${names.supplier || f.supplierId}`);
  return p.length ? p.join(' · ') : 'ไม่กรอง (ทั้งหมด)';
}
function toXlsx(rep, f, { viewer, names } = {}) {
  // eslint-disable-next-line global-require
  const { buildXlsx } = require('./xlsx');
  const now = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  const totalRow = rep.columns.map((c, i) => (i === 0 ? 'รวม' : (rep.totals[c.key] === undefined ? '' : rep.totals[c.key])));
  return buildXlsx([{
    name: rep.key,
    title: [`AgroLink — ${rep.title}`, `${viewer ? `${viewer} · ` : ''}${filterText(f, names)} · ช่วงวันที่อิง: ${rep.date_basis}`, `ออกรายงาน ${now} (เวลาไทย) · ${rep.rows.length} แถว${rep.truncated ? ` (แสดง ${rep.max_rows} แถวแรก)` : ''}`],
    columns: rep.columns.map((c) => ({ header: c.header, type: c.type === 'number' && COUNT_KEYS.has(c.key) ? 'number' : NUMERIC.has(c.type) ? 'money' : 'text', width: (REPORTS[rep.key].columns.find((x) => x.key === c.key) || {}).width || 14 })),
    rows: [...rep.rows.map((r) => rep.columns.map((c) => r[c.key])), totalRow],
  }]);
}

module.exports = { REPORTS, REPORT_KEYS, readFilters, kpi, runReport, toCsv, toXlsx, filterText, ReportError, RICE_TYPE_TH };
