/* หยงดิจิทัล — การจัดสรรหลายโรงสี (src/lib/riceSourcing.js) · ไม่ต้องใช้ฐานข้อมูล */
const test = require('node:test');
const assert = require('node:assert/strict');
const { allocate, checkManual } = require('../src/lib/riceSourcing');

const offer = (id, price, maxQty, transport, extra = {}) => ({
  offerId: id, millOrgId: `m-${id}`, priceBasis: 'ex_mill', unitPrice: price, maxQty, minQty: 0, transportPerUnit: transport,
  transportQuoteId: `q-${id}`, submittedAt: '2026-12-04T00:00:00Z', ...extra,
});

test('จัดสรรจากต้นทุนถึงโกดัง ไม่ใช่ราคาหน้าโรงสี (ตัวอย่างในเอกสารแนวทาง 2,000 ตัน)', () => {
  const offers = [offer('ก', 30200, 800, 650), offer('ข', 30000, 1000, 1100), offer('ค', 30600, 600, 400)];
  const r = allocate({ quantity: 2000, offers });
  assert.deepEqual(r.lines.map((l) => [l.offerId, l.quantity, l.landed]), [['ก', 800, 30850], ['ค', 600, 31000], ['ข', 600, 31100]]);
  assert.equal(r.shortfall, 0);
  const total = r.lines.reduce((s, l) => s + l.quantity * l.landed, 0);
  assert.equal(total, 61940000);
});

test('ราคาส่งถึงไม่บวกค่าขนส่ง · ไม่มีค่าขนส่ง = ข้าม · ขั้นต่ำ/สัดส่วนสูงสุด/จำนวนโรงสี', () => {
  const offers = [
    offer('A', 30000, 500, null),
    offer('B', 31000, 900, null, { priceBasis: 'delivered' }),
    offer('C', 30100, 900, 500),
    offer('D', 30400, 900, 500, { minQty: 300 }),
    offer('E', 30500, 900, 500),
  ];
  let r = allocate({ quantity: 1000, offers });
  assert.deepEqual(r.lines.map((l) => [l.offerId, l.quantity]), [['C', 900], ['B', 100]]);
  assert.ok(r.skipped.some((s) => s.offerId === 'A' && s.reason === 'no_transport_quote'));
  assert.ok(r.skipped.some((s) => s.offerId === 'D' && s.reason === 'below_min'), 'เหลือ 100 ต่ำกว่าขั้นต่ำ 300 ของ D → ข้ามไป B');
  assert.equal(r.lines.find((l) => l.offerId === 'B').transportPerUnit, null);

  r = allocate({ quantity: 1000, offers, maxSharePercent: 40 });
  assert.ok(r.lines.every((l) => l.quantity <= 400));
  assert.equal(r.shortfall, 0);

  r = allocate({ quantity: 1000, offers, maxMills: 1 });
  assert.deepEqual(r.lines.map((l) => [l.offerId, l.quantity]), [['C', 900]]);
  assert.equal(r.shortfall, 100);

  r = allocate({ quantity: 1000, offers, minLot: 200 });
  assert.ok(r.lines.every((l) => l.quantity >= 200));
});

test('เติมรายถัดไปต่อจากที่จัดสรรไว้แล้ว (already)', () => {
  const offers = [offer('X', 30000, 500, 500), offer('Y', 30100, 500, 500)];
  const r = allocate({ quantity: 1000, offers, already: [{ millOrgId: 'm-Z', quantity: 700 }], maxMills: 2 });
  assert.deepEqual(r.lines.map((l) => [l.offerId, l.quantity]), [['X', 300]]);
});

test('ผู้ส่งออกปรับเอง: ตรวจเกินข้อเสนอ ต่ำกว่าขั้นต่ำ เกินปริมาณรอบ', () => {
  const offers = [offer('A', 30000, 500, 500, { minQty: 100 }), offer('B', 30100, 500, null)];
  let c = checkManual({ quantity: 800, offers, lines: [{ offerId: 'A', quantity: 600 }, { offerId: 'B', quantity: 50 }], minLot: 60 });
  assert.deepEqual(c.errors.map((e) => e.code).sort(), ['below_min', 'over_offer_max']);
  c = checkManual({ quantity: 800, offers, lines: [{ offerId: 'A', quantity: 500 }, { offerId: 'B', quantity: 400 }] });
  assert.deepEqual(c.errors.map((e) => e.code), ['over_round_quantity']);
  c = checkManual({ quantity: 800, offers, lines: [{ offerId: 'A', quantity: 500 }, { offerId: 'B', quantity: 300 }] });
  assert.equal(c.errors.length, 0);
  assert.equal(c.lines.find((l) => l.offerId === 'B').noTransportQuote, true);
  assert.equal(c.shortfall, 0);
});
