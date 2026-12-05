/**
 * ตรวจรับคุณภาพ + ปรับราคาตามสูตร (ระยะ 2 ส่วน A) — คำนวณล้วน ไม่แตะฐานข้อมูล
 *
 * กฎอยู่ในสเปกกลาง (product_spec) ซึ่งแก้ไม่ได้เมื่อเปิดใช้ และรอบประมูลล็อกสเปกไว้ตอนแปลงเป็นประมูล
 * → สูตรปรับราคาล็อกตั้งแต่ก่อนเสนอราคา:
 *   parameters[].min / max            เกณฑ์สเปก (อยู่ในเกณฑ์ = ไม่หัก)
 *   parameters[].deduct_percent       หักราคา % ต่อ 1 หน่วยที่ต่ำกว่า min / สูงกว่า max
 *   parameters[].reject_deviation     ส่วนต่างเกินค่านี้ = Class D (ปฏิเสธได้หลังเจรจา)
 *   price_adjustment.class_b_max_percent    หักรวมไม่เกินนี้ = Class B (ค่าเริ่มต้น 2)
 *   price_adjustment.class_c_max_percent    หักรวมไม่เกินนี้ = Class C (ค่าเริ่มต้น 5) · เกิน = Class D
 *   price_adjustment.weight_tolerance_percent  น้ำหนักปลายทางขาดจากต้นทางไม่เกินนี้ = จ่ายตามต้นทาง (ค่าเริ่มต้น 0.5)
 *   price_adjustment.seller_response_hours     ผู้ขายตอบผลหักราคาภายใน (ค่าเริ่มต้น 48) ไม่ตอบ = ยอมรับ
 *
 * Class A = อยู่ในสเปกทุกค่า · B/C = หักราคาตามสูตร (ผู้ขายยอมรับหรือขอเจรจา) · D = เกินเกณฑ์ปฏิเสธ
 * หรือนอกสเปกในค่าที่ไม่มีสูตร → ต้องเจรจาก่อน (ห้ามปฏิเสธทันที)
 */
const DEFAULTS = { class_b_max_percent: 2, class_c_max_percent: 5, weight_tolerance_percent: 0.5, seller_response_hours: 48 };
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const r4 = (n) => Math.round(Number(n) * 10000) / 10000;
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

function rules(spec) {
  const pa = (spec && spec.price_adjustment) || {};
  const out = { ...DEFAULTS };
  Object.keys(DEFAULTS).forEach((k) => { if (num(pa[k]) !== null && Number.isFinite(num(pa[k]))) out[k] = num(pa[k]); });
  return out;
}

/** สเปกนี้มีสูตรปรับราคาหรือไม่ (มีแล้ว = ต้องตรวจรับก่อนวางบิล) */
function hasPriceRules(spec) {
  if (!spec) return false;
  if (spec.price_adjustment && Object.keys(spec.price_adjustment).length) return true;
  return (spec.parameters || []).some((p) => num(p.deduct_percent) !== null || num(p.reject_deviation) !== null);
}

/**
 * evaluate(spec, values) → { quality_class, deduction_percent, lines, missing }
 * values = { <key>: number } · ค่าที่ไม่ได้วัดของพารามิเตอร์บังคับ = missing (ยังประเมินไม่ได้)
 */
function evaluate(spec, values) {
  const R = rules(spec);
  const lines = [];
  const missing = [];
  let total = 0;
  let reject = false;
  let negotiate = false;
  for (const p of (spec && spec.parameters) || []) {
    const v = num(values ? values[p.key] : null);
    const min = num(p.min);
    const max = num(p.max);
    if (v === null || !Number.isFinite(v)) {
      if (p.required !== false && (min !== null || max !== null)) missing.push(p.key);
      lines.push({ key: p.key, name: p.name, unit: p.unit, value: null, min, max, deviation: 0, deduct: 0, status: 'not_measured' });
      continue;
    }
    let deviation = 0;
    if (min !== null && v < min) deviation = min - v;
    else if (max !== null && v > max) deviation = v - max;
    deviation = r4(deviation);
    const per = num(p.deduct_percent);
    const rej = num(p.reject_deviation);
    let status = 'ok';
    let deduct = 0;
    if (deviation > 0) {
      if (rej !== null && deviation > rej) { status = 'reject'; reject = true; }
      else if (per === null) { status = 'negotiate'; negotiate = true; }
      else { status = 'deduct'; deduct = r4(deviation * per); total += deduct; }
    }
    lines.push({ key: p.key, name: p.name, unit: p.unit, value: v, min, max, deviation, deduct, status });
  }
  total = Math.min(100, r4(total));
  let cls;
  if (reject || negotiate) cls = 'D';
  else if (total === 0) cls = 'A';
  else if (total <= R.class_b_max_percent) cls = 'B';
  else if (total <= R.class_c_max_percent) cls = 'C';
  else cls = 'D';
  return { quality_class: cls, deduction_percent: total, lines, missing, rules: R };
}

/**
 * ปริมาณที่จ่ายเงิน: ไม่เกินปริมาณในใบสั่งซื้อ · ปลายทางขาดจากต้นทางไม่เกินเกณฑ์ = จ่ายตามต้นทาง · ขาดเกิน = จ่ายตามปลายทาง
 */
function payableQuantity({ ordered, origin, destination, tolerancePercent }) {
  const q = Number(ordered);
  const d = num(destination);
  const o = num(origin);
  if (d === null) return { quantity: q, shortage: false, basis: 'ordered' };
  if (o !== null && d >= o * (1 - Number(tolerancePercent) / 100)) {
    return { quantity: r4(Math.min(q, o)), shortage: o < q - 1e-9, basis: 'origin' };
  }
  return { quantity: r4(Math.min(q, d)), shortage: d < q - 1e-9, basis: 'destination' };
}

/**
 * propose({ spec, unitPrice, ordered, origin, destination, values }) → ข้อเสนอการตรวจรับ
 * status: accepted (ไม่มีการหักใด ๆ) · awaiting_seller (หักราคา/ขาดน้ำหนัก รอผู้ขายยอมรับ) · negotiation (Class D)
 */
function propose({ spec, unitPrice, ordered, origin, destination, values }) {
  const R = rules(spec);
  const ev = spec && (spec.parameters || []).length ? evaluate(spec, values || {}) : { quality_class: null, deduction_percent: 0, lines: [], missing: [], rules: R };
  const pay = payableQuantity({ ordered, origin, destination, tolerancePercent: R.weight_tolerance_percent });
  const adjusted = r2(Number(unitPrice) * (1 - ev.deduction_percent / 100));
  const amount = r2(pay.quantity * adjusted);
  let status = 'accepted';
  if (ev.quality_class === 'D') status = 'negotiation';
  else if (ev.deduction_percent > 0 || pay.quantity < Number(ordered) - 1e-9) status = 'awaiting_seller';
  return {
    status, quality_class: ev.quality_class, deduction_percent: ev.deduction_percent, lines: ev.lines, missing: ev.missing,
    payable_quantity: pay.quantity, quantity_basis: pay.basis, adjusted_unit_price: adjusted, adjusted_amount: amount,
    full_amount: r2(Number(ordered) * Number(unitPrice)), seller_response_hours: R.seller_response_hours, rules: R,
  };
}

module.exports = { evaluate, payableQuantity, propose, hasPriceRules, rules, DEFAULTS };
