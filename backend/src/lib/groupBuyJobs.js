/**
 * งานตั้งเวลาของประมูลรวมออเดอร์ (ทุก 1 นาที · src/lib/jobs.js — รันทีละเครื่องด้วย advisory lock)
 *   1. ปิดตลาดที่ถึงเวลาปิดแล้วและตัดสินผู้ชนะ (สร้างใบแจ้งต้นทุนรออนุมัติรายผู้ซื้อ) — ตรงเวลา ไม่ต้องรอมีคนเปิดหน้า
 *   2. ใบแจ้งต้นทุนที่หมดเวลาอนุมัติ → ผู้ที่ยังไม่ตอบถือว่าไม่อนุมัติ แล้วเปลี่ยนสถานะผลประมูลตามกติกา
 *   3. ผลการตรวจรับที่ผู้ขายไม่ตอบภายในเวลา → ถือว่ายอมรับ (grant_group_buy_quality.sql)
 *   4. ข้อพิพาทเกิน 30 วัน / เคลมที่ผู้ขายไม่ตอบใน 7 วัน → ส่งทีมงาน AgroLink ชี้ขาด (grant_group_buy_dispute.sql)
 * การปิดแบบ lazy เมื่อมีคนเปิดหน้า (routes/procurement.js settleExpiredGroupBuyAuctions) ยังทำงานอยู่ เผื่องานนี้หยุด
 * ทำงานในบริบท 'platform' (บันทึก audit ว่าเป็นระบบ) · ข้ามเงียบ ๆ ถ้ายังไม่ได้รัน migration ที่เกี่ยวข้อง
 */
const { withSessionContext } = require('../db/pool');

/** หนึ่งรอบ — คืน { closed, expired } */
async function sweep(client) {
  // eslint-disable-next-line global-require
  const { settleExpiredGroupBuyAuctions } = require('../routes/procurement');
  let closed = 0;
  for (let i = 0; i < 10; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const n = await settleExpiredGroupBuyAuctions(client, null);
    closed += n;
    if (n === 0) break;
  }
  const due = (await client.query(
    `SELECT group_buy_id FROM procurement.group_buy_award
      WHERE status = 'pending_approval' AND approval_deadline <= now() LIMIT 100`,
  )).rows;
  for (const { group_buy_id: id } of due) {
    // eslint-disable-next-line no-await-in-loop
    await client.query('SELECT procurement.refresh_group_buy_award($1)', [id]);
  }
  // eslint-disable-next-line global-require
  const { settleDeemed } = require('../routes/groupBuyQuality');
  const deemed = await settleDeemed(client, null);
  // eslint-disable-next-line global-require
  const escalated = await require('./groupBuyDispute').escalateOverdue(client);
  return { closed, expired: due.length, deemed, escalated };
}

const runSweep = () => withSessionContext('platform', null, (client) => sweep(client));

let started = false;
function start() {
  if (started) return;
  started = true;
  // eslint-disable-next-line global-require
  require('./jobs').schedule('group-buy-auction-close', 60e3, runSweep, { firstDelayMs: 15e3 });
}

module.exports = { sweep, runSweep, start };
