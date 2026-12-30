/*
 * ค่าธรรมเนียมขนส่งตามบริการที่แอดมินแก้ได้ (grant_transport_service_fee_sf1.sql)
 *  - เริ่มที่ 5/8/10% เท่าเดิม · แก้แล้วใช้กับงานใหม่ งานที่ได้ผู้ขนส่งแล้วไม่เปลี่ยน · เก็บประวัติ
 *  - อัตราเฉพาะที่มีอยู่เดิมไม่ถูกใช้ จนแอดมินติ๊ก "ใช้ก่อนอัตราตามบริการ" · รถคอกล็อกไว้แยกตามรถประจำ/ทั่วไป
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง · ทุกอย่างอยู่ในธุรกรรมที่ย้อนกลับ ยกเว้นส่วนเรียก API ซึ่งคืนค่าเดิมเมื่อจบ
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const FP = require('../src/lib/freightPricing');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: local database only' : false);
const START = { return_trip: 5, large_truck: 5, farm_cage: 5, pickup: 8, small_vehicle: 10 };

test('ค่าธรรมเนียมขนส่งตามบริการ แก้ได้จากแอดมิน', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { Client } = require('pg'); const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const JWT_SECRET = `sf-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `sf-${port}`), OSRM_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 150 && !/listening on port/.test(log); i += 1) await new Promise((r) => { setTimeout(r, 100); }); // eslint-disable-line no-await-in-loop
  const call = async (tok, method, p, body, code = 200) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: body && JSON.stringify(body) }); const j = await r.json(); assert.equal(r.status, code, `${method} ${p} ${JSON.stringify(j)}`); return j; };
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET); const S = '/admin/transport-service-fees'; const F = '/admin/transport-fee-rules';
  const org = async (name) => { const id = crypto.randomUUID(); await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status) VALUES ($1, 'Logistics', $2, $3, 'Verified')`, [id, name, crypto.randomBytes(8).toString('hex')]); await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]); return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) }; };
  const A = await org('ขนส่งอัตราบริการ ก'); const B = await org('ขนส่งอัตราบริการ ข');
  const job = (x) => ({ source_type: 'direct', cargo_type: 'other', system_price: 1000, ...x }); const pct = async (x, o = A.id, tier = 'general', body = null) => (await FP.feeOfJob(db, job(x), 1000, o, tier, body)).fee_percent;
  const five = async (o = A.id) => [await pct({ vehicle_class: '10w' }, o), await pct({ vehicle_class: 'pickup', returnTrip: true }, o), await pct({ vehicle_class: 'pickup', cargo_type: 'seafood' }, o, 'general', 'cage'), await pct({ vehicle_class: 'pickup' }, o), await pct({ vehicle_class: 'suv', source_type: 'local' }, o)];
  t.after(async () => { await call(ADMIN, 'PUT', S, { rates: START }).catch(() => {}); await db.query('UPDATE procurement.transport_fee_rule SET active = false WHERE carrier_org_id = ANY($1::uuid[])', [[A.id, B.id]]); srv.kill(); await db.end(); });

  await t.test('เริ่มต้นเท่าเดิม 5/8/10% · อัตราเฉพาะเดิมที่ไม่ได้ติ๊กไม่เปลี่ยนผล', async () => {
    const v = (await call(ADMIN, 'GET', '/admin/transport-pricing')).service_fees; assert.equal(v.ready, true); assert.deepEqual(Object.fromEntries(v.rates.filter((r) => r.key !== 'queue_parcel').map((r) => [r.key, r.fee_percent])), START); assert.ok(v.rates.every((r) => r.key !== 'queue_parcel' || r.fee_percent === 0), 'ฝากส่งรายกล่องไม่มีอัตราเริ่มต้น');
    assert.deepEqual(await five(), [5, 5, 5, 8, 10]);
    await call(ADMIN, 'POST', F, { job_type: 'all', carrier_org_id: A.id, fee_percent: 1 }, 201); assert.deepEqual(await five(), [5, 5, 5, 8, 10]);
    const row = (await call(ADMIN, 'GET', '/admin/transport-pricing')).fee_rules.find((r) => r.carrier_org_id === A.id); assert.equal(row.before_service, false);
    await call(ADMIN, 'PUT', `${F}/${row.rule_id}`, { job_type: 'all', carrier_org_id: A.id, fee_percent: 1, before_service: true }); assert.deepEqual(await five(), [1, 1, 1, 1, 1]); assert.deepEqual(await five(B.id), [5, 5, 5, 8, 10], 'รายอื่นไม่กระทบ');
    const now = (await call(ADMIN, 'GET', '/admin/transport-pricing')).fee_rules.find((r) => r.carrier_org_id === A.id); await call(ADMIN, 'POST', `${F}/${now.rule_id}/deactivate`, {}); assert.deepEqual(await five(), [5, 5, 5, 8, 10]);
  });

  await t.test('แก้อัตรา: เฉพาะที่ส่ง · เกิน 20 หรือชื่อผิดไม่รับ · ผู้ใช้อื่นแก้ไม่ได้ · เก็บประวัติ · ทุกหน้าเห็นอัตราเดียวกัน', async () => {
    assert.equal((await call(ADMIN, 'PUT', S, { rates: { pickup: 21 } }, 400)).field, 'rates.pickup'); assert.equal((await call(ADMIN, 'PUT', S, { rates: { boat: 1 } }, 400)).field, 'rates'); assert.equal((await call(ADMIN, 'PUT', S, { rates: { pickup: 6, small_vehicle: '' } }, 400)).field, 'rates.small_vehicle'); await call(A.tok, 'PUT', S, { rates: { pickup: 1 } }, 403);
    assert.deepEqual(await five(), [5, 5, 5, 8, 10], 'ผิดหนึ่งช่อง = ไม่บันทึกเลย');
    const v = await call(ADMIN, 'PUT', S, { rates: { pickup: 6.5, large_truck: 5 }, note: 'ทดลอง' }); assert.deepEqual(await five(), [5, 5, 5, 6.5, 10]); assert.equal(v.history.filter((r) => r.service_key === 'large_truck').length, 1, 'ค่าเท่าเดิมไม่สร้างแถว'); const h = v.history.filter((r) => r.service_key === 'pickup'); assert.deepEqual([h[0].fee_percent, h[0].note, h[1].active], [6.5, 'ทดลอง', false]);
    const o = await call(A.tok, 'GET', '/transport-network/pricing-options'); assert.equal(o.service_fees.find((r) => r.key === 'pickup').fee_percent, 6.5);
    await Promise.all([7, 7.5].map((x) => call(ADMIN, 'PUT', S, { rates: { pickup: x } }))); assert.equal((await db.query(`SELECT count(*)::int AS n FROM procurement.transport_service_fee WHERE active AND service_key = 'pickup'`)).rows[0].n, 1, 'แก้พร้อมกันเหลือแถวเดียว');
    await call(ADMIN, 'PUT', S, { rates: { pickup: 0 } }); assert.equal(await pct({ vehicle_class: 'pickup' }), 0); await call(ADMIN, 'PUT', S, { rates: START });
  });

  await t.test('ล็อกตอนได้งาน: รถคอกแยกตามรถประจำ/ทั่วไป · มีอัตราเฉพาะเฉพาะแบบเดียว อีกแบบยังได้อัตรารถคอก', async () => {
    const j = job({ vehicle_class: 'pickup', cargo_type: 'seafood' }); let b = await FP.feeBoth(db, j, 1000, A.id); assert.deepEqual([b.fee.fee_percent, b.cage.fee_percent, Object.keys(b.alternatives)], [8, 5, ['cage_regular', 'cage_general']]);
    await call(ADMIN, 'POST', F, { job_type: 'all', carrier_org_id: A.id, truck_tier: 'regular', fee_percent: 3, before_service: true }, 201); b = await FP.feeBoth(db, j, 1000, A.id);
    assert.deepEqual([b.regular.fee_percent, b.general.fee_percent, Object.keys(b.alternatives), b.same], [3, 8, ['cage_general'], false]);
    await call(ADMIN, 'POST', F, { job_type: 'all', fee_percent: 3, before_service: true }, 409); // อัตราทั่วไปมีแถวเดียวและไม่ใช้ก่อนอัตราตามบริการ
    await assert.rejects(db.query(`UPDATE procurement.transport_fee_rule SET before_service = true WHERE active AND job_type = 'all' AND carrier_org_id IS NULL AND truck_tier = 'all'`), /before_service_check/);
  });
});
