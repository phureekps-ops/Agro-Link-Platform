const test = require('node:test');
const a = require('node:assert/strict');
const PB = require('../src/lib/partnerPlaybook');

test('คู่มือ 90 วัน: เฉลยไม่ออกไปกับคู่มือหรือข้อสอบ และส่วนที่รอตรวจกฎหมายไม่แสดง', () => {
  const p = PB.paper();
  a.deepEqual([p.total, p.need, p.questions.length], [9, 8, 9]);
  const sent = JSON.stringify([PB.guide(), p]);
  for (const w of ['"key":1,', '"why"', '"topic"', '"hold"']) a.ok(!sent.includes(w), w);
  a.ok(!p.questions.some((q) => q.id === 7));
  a.ok(!JSON.stringify(PB.guide().splits).includes('ธนาคาร'));
  a.ok(p.questions.every((q) => Object.keys(q).join() === 'id,q,options' && q.options.length === 4));
  a.equal(new Set(PB.ITEM_KEYS).size, 13);
});

test('คู่มือ 90 วัน: ตรวจคำตอบตรงกับเฉลยในเอกสาร ผ่านที่ 8 จาก 9 ข้อ', () => {
  // เฉลย (ข้อ 6 เปลี่ยนตามสูตร 35%): 1ข 2ค 3ค 4ก 5ข 6ข 7ข 8ค 9ข 10ค
  a.deepEqual(PB.answerSheet().map((x) => x.answer[0]), ['ข', 'ค', 'ค', 'ก', 'ข', 'ข', 'ข', 'ค', 'ข', 'ค']);
  const ok = { 1: 1, 2: 2, 3: 2, 4: 0, 5: 1, 6: 1, 8: 2, 9: 1, 10: 2 };
  a.deepEqual(PB.grade(ok), { score: 9, total: 9, need: 8, pass: true, review: [] });
  const one = PB.grade({ ...ok, 1: 0 });
  a.deepEqual([one.score, one.pass, one.review.length], [8, true, 1]);
  a.equal(PB.grade({ ...ok, 1: 0, 2: 0 }).pass, false);
  for (const bad of [null, [], {}, { ...ok, 1: 4 }, { ...ok, 1: '1' }, { ...ok, 7: 1 }, Object.fromEntries(Object.entries(ok).slice(1))]) a.equal(PB.grade(bad), null);
});
