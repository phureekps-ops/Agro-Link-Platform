/*
 * งานตั้งเวลาหลายสิบตัวถึงรอบพร้อมกันต้องไม่ทำให้ระบบค้าง: แต่ละงานใช้ connection 2 เส้น (lib/jobs.js)
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);

test('งานตั้งเวลา 40 ตัวเริ่มพร้อมกัน: จบครบ และคำขอทั่วไปยังได้ connection', { skip: SKIP, timeout: 30000 }, async () => {
  const { pool, withServiceRole } = require('../src/db/pool'); const J = require('../src/lib/jobs'); let now = 0; let top = 0; // eslint-disable-line global-require
  const work = () => withServiceRole(async (c) => { now += 1; top = Math.max(top, now); await c.query('SELECT pg_sleep(0.05)'); now -= 1; });
  const all = Promise.all(Array.from({ length: 40 }, (_, i) => J.runOnce(`pool-test-${process.pid}-${i}`, work)));
  const t0 = Date.now(); await withServiceRole((c) => c.query('SELECT 1')); assert.ok(Date.now() - t0 < 3000, 'คำขอทั่วไปไม่ต้องรอ');
  const r = await all; assert.deepEqual([...new Set(r)], ['ran']); assert.ok(top <= J.MAX_PARALLEL, `${top}`); assert.equal(await J.runOnce(`pool-test-${process.pid}-x`, async () => { throw new Error('ทดสอบ'); }), 'ran'); assert.equal(await J.runOnce(`pool-test-${process.pid}-y`, work), 'ran', 'งานที่ผิดพลาดคืนที่ว่างให้คิว'); await pool.end();
});
