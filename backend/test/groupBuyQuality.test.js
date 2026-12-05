/* ตรวจรับคุณภาพ + ปรับราคาตามสูตร (src/lib/groupBuyQuality.js) · ไม่ต้องใช้ฐานข้อมูล */
const test = require('node:test');
const assert = require('node:assert/strict');
const Q = require('../src/lib/groupBuyQuality');

const urea = {
  parameters: [
    { key: 'N', name: 'ไนโตรเจน', unit: '%', min: 46, max: null, required: true, deduct_percent: 2, reject_deviation: 1.5 },
    { key: 'BIURET', name: 'ไบยูเร็ต', unit: '%', min: null, max: 1, required: true, deduct_percent: 1 },
    { key: 'MOIST', name: 'ความชื้น', unit: '%', min: null, max: 0.5, required: true },
    { key: 'SIZE', name: 'ขนาดเม็ด', unit: 'mm', min: 1, max: 4, required: false },
  ],
  price_adjustment: { class_b_max_percent: 1, class_c_max_percent: 3 },
};

test('Class A–D ตามสูตรที่ล็อกไว้ในสเปก', () => {
  let e = Q.evaluate(urea, { N: 46.2, BIURET: 0.8, MOIST: 0.4 });
  assert.equal(e.quality_class, 'A');
  assert.equal(e.deduction_percent, 0);
  assert.deepEqual(e.missing, []);
  e = Q.evaluate(urea, { N: 45.7, BIURET: 0.9, MOIST: 0.3 });
  assert.equal(e.deduction_percent, 0.6, 'N ขาด 0.3 × 2% = 0.6%');
  assert.equal(e.quality_class, 'B');
  e = Q.evaluate(urea, { N: 45.5, BIURET: 2, MOIST: 0.3 });
  assert.equal(e.deduction_percent, 2, '0.5×2 + 1×1');
  assert.equal(e.quality_class, 'C');
  e = Q.evaluate(urea, { N: 45, BIURET: 2.5, MOIST: 0.3 });
  assert.equal(e.deduction_percent, 3.5);
  assert.equal(e.quality_class, 'D', 'หักเกิน 3% = D');
  e = Q.evaluate(urea, { N: 44.4, BIURET: 0.5, MOIST: 0.3 });
  assert.equal(e.quality_class, 'D', 'N ขาด 1.6 เกินเกณฑ์ปฏิเสธ 1.5');
  assert.equal(e.lines.find((l) => l.key === 'N').status, 'reject');
  e = Q.evaluate(urea, { N: 46, BIURET: 0.5, MOIST: 0.9 });
  assert.equal(e.quality_class, 'D', 'นอกสเปกในค่าที่ไม่มีสูตร = ต้องเจรจา');
  assert.equal(e.lines.find((l) => l.key === 'MOIST').status, 'negotiate');
  e = Q.evaluate(urea, { N: 46 });
  assert.deepEqual(e.missing.sort(), ['BIURET', 'MOIST'], 'ค่าที่ไม่บังคับ (SIZE) ไม่ต้องวัด');
});

test('ปริมาณที่จ่าย: ขาดในเกณฑ์จ่ายตามต้นทาง · ขาดเกินจ่ายตามปลายทาง · ไม่เกินใบสั่งซื้อ', () => {
  const t = 0.5;
  assert.deepEqual(Q.payableQuantity({ ordered: 10, origin: 10, destination: 9.97, tolerancePercent: t }), { quantity: 10, shortage: false, basis: 'origin' });
  assert.deepEqual(Q.payableQuantity({ ordered: 10, origin: 10, destination: 9.8, tolerancePercent: t }), { quantity: 9.8, shortage: true, basis: 'destination' });
  assert.deepEqual(Q.payableQuantity({ ordered: 10, origin: null, destination: 10.2, tolerancePercent: t }), { quantity: 10, shortage: false, basis: 'destination' });
  assert.deepEqual(Q.payableQuantity({ ordered: 10, origin: null, destination: null, tolerancePercent: t }), { quantity: 10, shortage: false, basis: 'ordered' });
});

test('ข้อเสนอการตรวจรับ: A รับอัตโนมัติ · B/C รอผู้ขาย · D ต้องเจรจา · ไม่มีสเปก = ดูเฉพาะน้ำหนัก', () => {
  let p = Q.propose({ spec: urea, unitPrice: 15000, ordered: 10, origin: 10, destination: 10, values: { N: 46.1, BIURET: 0.5, MOIST: 0.2 } });
  assert.equal(p.status, 'accepted');
  assert.equal(p.adjusted_amount, 150000);
  p = Q.propose({ spec: urea, unitPrice: 15000, ordered: 10, origin: 10, destination: 10, values: { N: 45.7, BIURET: 0.5, MOIST: 0.2 } });
  assert.equal(p.status, 'awaiting_seller');
  assert.equal(p.adjusted_unit_price, 14910);
  assert.equal(p.adjusted_amount, 149100);
  p = Q.propose({ spec: urea, unitPrice: 15000, ordered: 10, origin: 10, destination: 10, values: { N: 44, BIURET: 0.5, MOIST: 0.2 } });
  assert.equal(p.status, 'negotiation');
  p = Q.propose({ spec: null, unitPrice: 15000, ordered: 10, origin: 10, destination: 9.5 });
  assert.equal(p.quality_class, null);
  assert.equal(p.status, 'awaiting_seller', 'ขาดน้ำหนักเกินเกณฑ์ ผู้ขายต้องยอมรับ');
  assert.equal(p.adjusted_amount, 142500);
  assert.equal(Q.hasPriceRules(urea), true);
  assert.equal(Q.hasPriceRules({ parameters: [{ key: 'N', min: 46 }] }), false);
});
