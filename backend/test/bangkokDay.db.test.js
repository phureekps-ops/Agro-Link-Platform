/**
 * วันของฐานข้อมูลเป็นวันไทยทุก connection (src/db/pool.js) — รันกับฐานข้อมูลทดสอบในเครื่องเท่านั้น
 *   PGHOST=... PGPORT=... PGUSER=agrolink PGDATABASE=agrolink_dev DAIRY_DB_TEST=1 node --test test/bangkokDay.db.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const host = process.env.PGHOST || ''; const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);

test('วันของฐานข้อมูลเป็นวันไทย', { skip: SKIP }, async (t) => {
  const { pool, withServiceRole } = require('../src/db/pool'); t.after(() => pool.end()); // eslint-disable-line global-require
  await t.test('ทุก connection ในชุดเดียวกัน รวมหลังคืนแล้วยืมใหม่', async () => {
    const zones = await Promise.all(Array.from({ length: 6 }, () => pool.query('SELECT current_setting($1) AS z, pg_sleep(0.05)', ['TimeZone']))); assert.deepEqual([...new Set(zones.map((r) => r.rows[0].z))], ['Asia/Bangkok']); assert.equal(await withServiceRole(async (c) => (await c.query('SHOW TimeZone')).rows[0].TimeZone), 'Asia/Bangkok'); assert.equal((await pool.query('SHOW TimeZone')).rows[0].TimeZone, 'Asia/Bangkok');
  });
  await t.test('CURRENT_DATE และการแปลงวันที่เป็นเวลาใช้เที่ยงคืนไทย เวลาที่เก็บไม่เปลี่ยน', async () => {
    const r = (await pool.query(`SELECT CURRENT_DATE = (now() AT TIME ZONE 'Asia/Bangkok')::date AS today, ('2027-01-01T17:30:00Z'::timestamptz)::date::text AS late, '2027-01-02'::date::timestamptz AS midnight, '2027-01-01T17:30:00Z'::timestamptz AS at, to_char('2027-01-02'::date, 'YYYY-MM-DD') AS plain`)).rows[0];
    assert.deepEqual([r.today, r.late, r.midnight.toISOString(), r.at.toISOString(), r.plain], [true, '2027-01-02', '2027-01-01T17:00:00.000Z', '2027-01-01T17:30:00.000Z', '2027-01-02']);
  });
});
