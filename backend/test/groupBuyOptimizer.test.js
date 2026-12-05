/* ตัวคำนวณแผนจัดซื้อผู้ขายหลายราย (src/lib/groupBuyOptimizer.js) — ทดสอบแบบไม่ใช้ฐานข้อมูล */
const test = require('node:test');
const assert = require('node:assert/strict');
const { optimize, comparePlans } = require('../src/lib/groupBuyOptimizer');

const D = (id, qty) => ({ id, qty });
const O = (id, sellerId, capacity, cost, minQty) => ({ id, sellerId, capacity, cost, minQty });
const byDest = (r) => Object.fromEntries(r.assignments.filter((a) => !a.split).map((a) => [a.destId, a.offerId]));

test('ผู้ขายรายเดียวถูกที่สุดและกำลังพอ → ได้ทุกปลายทาง', () => {
  const r = optimize({
    destinations: [D('a', 10), D('b', 5)],
    offers: [O('x', 'S1', 100, { a: 100, b: 100 }), O('y', 'S2', 100, { a: 110, b: 105 })],
  });
  assert.deepEqual(byDest(r), { a: 'x', b: 'x' });
  assert.equal(r.totalCost, 1500);
  assert.deepEqual(r.shortfall, []);
});

test('กำลังจำกัด: ได้คำตอบดีที่สุด (ไม่ใช่ตามลำดับที่ถูกสุดก่อน) และผู้ขายรายเดียวต่อปลายทาง', () => {
  // greedy ที่ให้ปลายทางใหญ่เลือกก่อนจะได้ a→x แล้ว b ต้องไป y ที่แพงมาก · คำตอบดีที่สุด a→y, b→x
  const r = optimize({
    destinations: [D('a', 10), D('b', 10)],
    offers: [O('x', 'S1', 10, { a: 100, b: 100 }), O('y', 'S2', 10, { a: 101, b: 200 })],
  });
  assert.deepEqual(byDest(r), { a: 'y', b: 'x' });
  assert.equal(r.totalCost, 2010);
  assert.ok(r.assignments.every((a) => !a.split));
});

test('ตรงกับการไล่ทุกกรณี (brute force) บนโจทย์สุ่มขนาดเล็ก', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let t = 0; t < 60; t += 1) {
    const dests = Array.from({ length: 2 + Math.floor(rnd() * 5) }, (_, i) => D(`d${i}`, 1 + Math.floor(rnd() * 9)));
    const offers = Array.from({ length: 2 + Math.floor(rnd() * 3) }, (_, j) => {
      const cost = {};
      dests.forEach((d) => { if (rnd() < 0.85) cost[d.id] = 90 + Math.floor(rnd() * 40); });
      return O(`o${j}`, `S${j}`, 5 + Math.floor(rnd() * 25), cost);
    });
    // brute force: ทุกปลายทางต้องได้ข้อเสนอเดียวเต็มปริมาณ (เฉพาะกรณีที่ทำได้)
    let best = Infinity;
    const cap = offers.map((o) => o.capacity);
    const go = (i, acc) => {
      if (acc >= best) return;
      if (i === dests.length) { best = acc; return; }
      offers.forEach((o, j) => {
        const c = o.cost[dests[i].id];
        if (c !== undefined && cap[j] >= dests[i].qty) {
          cap[j] -= dests[i].qty; go(i + 1, acc + c * dests[i].qty); cap[j] += dests[i].qty;
        }
      });
    };
    go(0, 0);
    const r = optimize({ destinations: dests, offers });
    if (best < Infinity) {
      assert.ok(r.assignments.every((a) => !a.split), `case ${t}: เต็มได้โดยไม่ต้องแบ่ง`);
      assert.equal(r.totalCost, Math.round(best * 100) / 100, `case ${t}`);
      assert.deepEqual(r.shortfall, []);
    }
    // กำลังไม่เกินที่เสนอ
    const used = {};
    r.assignments.forEach((a) => { used[a.offerId] = (used[a.offerId] || 0) + a.qty; });
    offers.forEach((o) => assert.ok((used[o.id] || 0) <= o.capacity + 1e-9));
  }
});

test('ไม่มีข้อเสนอใดรับปลายทางได้ครบ → แบ่งหลายข้อเสนอ (เฉพาะปลายทางนั้น) · กำลังรวมไม่พอ → แจ้งส่วนที่ขาด', () => {
  const r = optimize({
    destinations: [D('big', 30), D('s', 5)],
    offers: [O('x', 'S1', 20, { big: 100, s: 100 }), O('y', 'S2', 12, { big: 105 })],
  });
  const big = r.assignments.filter((a) => a.destId === 'big');
  assert.ok(big.every((a) => a.split));
  assert.deepEqual(big.map((a) => [a.offerId, a.qty]), [['x', 15], ['y', 12]]);
  assert.deepEqual(r.assignments.find((a) => a.destId === 's'), { destId: 's', offerId: 'x', sellerId: 'S1', qty: 5, unitCost: 100, split: false, amount: 500 });
  assert.deepEqual(r.shortfall, [{ destId: 'big', qty: 3 }]);
});

test('ปริมาณขั้นต่ำของคลัง: ได้น้อยกว่าขั้นต่ำ → ตัดออกแล้วคำนวณใหม่', () => {
  const r = optimize({
    destinations: [D('a', 10), D('b', 4)],
    offers: [O('x', 'S1', 100, { a: 100, b: 110 }), O('y', 'S2', 100, { a: 120, b: 100 }, 10)],
  });
  assert.deepEqual(byDest(r), { a: 'x', b: 'x' });
  assert.deepEqual(r.excludedOffers.map((e) => [e.offerId, e.reason, e.allocated]), [['y', 'below_min_qty', 4]]);
});

test('แผนเปรียบเทียบ: ผู้ขายรายเดียวที่ดีที่สุด (หลายคลัง) และผลประหยัดจากราคาฐานเดิม', () => {
  const c = comparePlans({
    destinations: [D('a', 10), D('b', 10)],
    offers: [
      O('x1', 'S1', 10, { a: 100, b: 130 }), O('x2', 'S1', 10, { a: 125, b: 120 }),
      O('y', 'S2', 10, { a: 110, b: 105 }),
    ],
    baselines: { a: 115, b: 125 },
  });
  // แผน: a→x1 (100), b→y (105) = 2050 · S1 รายเดียว: a→x1, b→x2 = 1000 + 1200 = 2200 · S2 รายเดียวไม่พอ
  assert.equal(c.plan.totalCost, 2050);
  assert.deepEqual(c.alternatives.best_single_seller, { seller_id: 'S1', total_cost: 2200, extra_cost: 150 });
  assert.deepEqual(c.baseline, { covered_qty: 20, baseline_cost: 2400, plan_cost: 2050, savings: 350, savings_percent: 14.58 });
});

test('ไม่มีข้อเสนอ = ทุกปลายทางขาด', () => {
  const r = optimize({ destinations: [D('a', 3)], offers: [] });
  assert.deepEqual([r.assignments.length, r.shortfall], [0, [{ destId: 'a', qty: 3 }]]);
});

test('แบ่งให้น้อยชิ้นที่สุดก่อน แล้วถูกที่สุด: ไม่ใช้คลังเล็ก 3 คลังแม้ถูกกว่า ถ้า 2 ชิ้นพอ', () => {
  // ปลายทาง 20 ตัน · ไม่มีคลังใดรับได้ครบ · ใช้ 3 คลังเล็ก (ถูกที่สุด) = 3 ชิ้น → ต้องเป็น 2 ชิ้น
  // คู่ที่ถูกที่สุดใน 2 ชิ้น: คลังเล็ก 7 + คลังใหญ่ 13 = 191,700 (ถูกกว่า 12 + 8 = 195,600)
  const r = optimize({
    destinations: [{ id: 'k', qty: 20 }],
    offers: [
      { id: 's1', sellerId: 'A', capacity: 7, cost: { k: 9000 } },
      { id: 's2', sellerId: 'B', capacity: 7, cost: { k: 9000 } },
      { id: 's3', sellerId: 'C', capacity: 7, cost: { k: 9000 } },
      { id: 'm', sellerId: 'D', capacity: 12, cost: { k: 9700 } },
      { id: 'l', sellerId: 'E', capacity: 18, cost: { k: 9900 } },
    ],
  });
  assert.deepEqual(r.assignments.map((a) => [a.offerId, a.qty, a.split]), [['s1', 7, true], ['l', 13, true]]);
  assert.equal(r.totalCost, 7 * 9000 + 13 * 9900);
  assert.deepEqual(r.shortfall, []);
  // กำลังรวมไม่พอ → ใช้ทุกข้อเสนอ (ถูกก่อน) และแจ้งส่วนที่ขาด
  const s = optimize({ destinations: [{ id: 'k', qty: 30 }], offers: [{ id: 'a', sellerId: 'A', capacity: 10, cost: { k: 2 } }, { id: 'b', sellerId: 'B', capacity: 5, cost: { k: 1 } }] });
  assert.deepEqual(s.assignments.map((a) => [a.offerId, a.qty]), [['b', 5], ['a', 10]]);
  assert.deepEqual(s.shortfall, [{ destId: 'k', qty: 15 }]);
});
