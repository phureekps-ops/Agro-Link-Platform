/*
 * ระบบขนส่งรวม ช่วง 1 (db/grant_logistics_core_lg1.sql · lib/fleetBooking.js · routes/fleetCalendar.js) — real HTTP API + real PostgreSQL
 * เกณฑ์: O1 O2 O4 O14 (+ T03 ส่วนรถและคนขับ) · รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);

test('ระบบขนส่งรวม ช่วง 1: ปฏิทินจองรถ/คนขับกลาง · กันงานซ้อนข้ามระบบ · ตรวจรถ · ภาพรวมทีมงาน', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `fb-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `fb-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200) {
    const res = await fetch(base + p, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  async function org(type, name, { verifyRole = true } = {}) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-74')`,
      [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    if (verifyRole) await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const farmerId = crypto.randomUUID();
  await db.query(`INSERT INTO identity.farmer (farmer_id, national_id_hash, full_name, phone, region_code, status) VALUES ($1, $2, $3, $4, 'TH-74', 'active')`,
    [farmerId, crypto.randomBytes(16).toString('hex'), `สมชาย ใจดี ${tag}`, `08${String(Date.now()).slice(-8)}`]);
  await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('farmer', $1, 'farmer.self') ON CONFLICT DO NOTHING`, [farmerId]);
  const F = jwt.sign({ subjectType: 'farmer', subjectId: farmerId }, JWT_SECRET);
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const T1 = await org('Logistics', 'ขนส่ง ก');
  const T2 = await org('Logistics', 'ขนส่ง ข');
  const BUY = await org('Buyer', 'ผู้ซื้อ');
  const COOP = await org('Cooperative', 'สหกรณ์');
  const num = String(1000 + Math.floor(Math.random() * 9000));
  const veh = (o, plate, extra = {}) => call(o.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: plate, wheel_class: '10w', capacity_ton: 15, plate_province: 'ขอนแก่น', ...extra }, 201);
  const drv = (o, name, lic) => call(o.tok, 'POST', '/logistics/drivers', { full_name: name, phone: '0812345678', license_no: lic, license_expires_on: day(400) }, 201);
  const at = (d, hh) => `${day(d)}T${hh}:00+07:00`;

  /** งานเรียกรถที่ผู้ขนส่งรับแล้ว (ใส่ตรง ไม่ผ่านตารางราคา — ชุดทดสอบอื่นแก้ตารางราคาพร้อมกันได้) */
  async function job(o, d = 3) {
    return (await db.query(
      `INSERT INTO procurement.transport_job (job_no, requester_type, requester_org_id, cargo_type, cargo_desc, weight_tons, vehicle_class, origin_address, origin_province, origin_lat, origin_lng,
         origin_contact_name, origin_contact_phone, dest_address, dest_province, dest_lat, dest_lng, receiver_name, receiver_phone, pickup_date, payer, payment_method, pricing_mode,
         distance_km, duration_min, distance_source, quote, system_price, status, carrier_org_id, agreed_price, fee_percent, fee_amount, assigned_at, track_token)
       VALUES ($1, 'organization', $2, 'other', 'สินค้าทดสอบ', 5, '10w', 'ต้นทาง 1', 'ขอนแก่น', 16.4, 102.8, 'ผู้ส่ง', '0811111111', 'ปลายทาง 1', 'อุดรธานี', 17.4, 102.8, 'ผู้รับ', '0822222222',
         $3, 'requester', 'transfer', 'fixed', 120, 120, 'estimate', '{}', 3000, 'assigned', $4, 3000, 5, 150, now(), $5) RETURNING job_id, job_no`,
      [`TJ-FB-${tag}-${crypto.randomBytes(3).toString('hex')}`, BUY.id, day(d), o.id, crypto.randomBytes(24).toString('base64url')],
    )).rows[0];
  }
  const assign = (o, j, v, d, plan = {}, expect = 200) => call(o.tok, 'POST', `/transport-network/carrier/jobs/${j.job_id}/assign`, { carrier_vehicle_id: v.carrier_vehicle_id, driver_id: d.driver_id, ...plan }, expect);
  const plan = (d, a, b) => ({ plan_start_at: at(d, a), plan_end_at: at(d, b) });
  const live = async (id) => (await db.query(`SELECT resource_type, status, lower(period) AS a, upper(period) AS b FROM logistics.resource_booking WHERE source_id = $1 ORDER BY resource_type`, [id])).rows;

  const v1 = await veh(T1, `80-${num}`, { body_type: 'cage', volume_cbm: 40, cargo_length_m: 7.2, registration_expires_on: day(200) });
  const v2 = await veh(T1, `81-${num}`);
  const d1 = await drv(T1, `นายหนึ่ง ${tag}`, `A${tag}`);
  const d2 = await drv(T1, `นายสอง ${tag}`, `B${tag}`);

  await t.test('ข้อมูลรถเพิ่ม: บันทึก/แก้ได้ · หน้าเดิมที่ไม่ส่งช่องใหม่ไม่ล้างค่า', async () => {
    assert.deepEqual([v1.body_type, Number(v1.volume_cbm), Number(v1.cargo_length_m), v1.registration_expires_on, v1.review_status], ['cage', 40, 7.2, day(200), 'unverified']);
    const same = await call(T1.tok, 'PUT', `/logistics/vehicles/${v1.carrier_vehicle_id}`, { vehicle_type: 'Truck', license_plate: `80-${num}`, wheel_class: '10w', capacity_ton: 16, plate_province: 'ขอนแก่น' });
    assert.deepEqual([same.body_type, Number(same.capacity_ton)], ['cage', 16]);
    assert.equal((await call(T1.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: 'x1', body_type: 'boat' }, 400)).error, 'invalid_body_type');
  });

  const j1 = await job(T1); const j2 = await job(T1); const j3 = await job(T1);
  await t.test('รถหนึ่งคันรับได้หนึ่งงานต่อช่วงเวลา · วิ่งต่อกันวันเดียวได้ · บอกว่าติดงานไหน', async () => {
    assert.equal((await assign(T1, j1, v1, d1, { plan_start_at: at(3, '08:00') }, 400)).error, 'plan_time_required');
    assert.equal((await assign(T1, j1, v1, d1, plan(3, '12:00', '08:00'), 400)).error, 'plan_end_before_start');
    const est = await assign(T1, j1, v1, d1); // ไม่ระบุเวลา: 08:00 + ขึ้น 60 + ขับ 120 + ลง 60
    assert.equal(new Date(est.plan_end_at) - new Date(est.plan_start_at), 240 * 60e3);
    assert.equal(est.plan_start_at, new Date(at(3, '08:00')).toISOString());
    let r = await assign(T1, j2, v1, d2, plan(3, '11:00', '15:00'), 409);
    assert.equal(r.error, 'time_conflict');
    assert.deepEqual(r.conflicts.map((c) => [c.resource, c.own, c.label]), [['vehicle', true, j1.job_no]]);
    r = await assign(T1, j2, v2, d1, plan(3, '11:00', '15:00'), 409);
    assert.deepEqual(r.conflicts.map((c) => c.resource), ['driver']);
    assert.deepEqual(await live(j2.job_id), []);
    await assign(T1, j2, v1, d1, plan(3, '12:00', '16:00')); // ต่อเนื่องพอดี ไม่ทับ
    // เลื่อนเวลาไปชน = ไม่ได้ และเวลาเดิมคงอยู่
    assert.equal((await call(T1.tok, 'POST', `/logistics/fleet/works/transport_job/${j2.job_id}/plan`, plan(3, '10:00', '16:00'), 409)).error, 'time_conflict');
    await call(T1.tok, 'POST', `/logistics/fleet/works/transport_job/${j2.job_id}/plan`, plan(3, '13:00', '17:00'));
    await call(T2.tok, 'POST', `/logistics/fleet/works/transport_job/${j2.job_id}/plan`, plan(3, '13:00', '17:00'), 404);
    assert.equal((await live(j2.job_id))[0].a.toISOString(), new Date(at(3, '13:00')).toISOString());
  });

  await t.test('กดจัดรถพร้อมกันสองงาน → สำเร็จงานเดียว และงานที่แพ้ไม่ทิ้งคนขับค้างจอง (T03)', async () => {
    for (let i = 0; i < 5; i += 1) {
      /* eslint-disable no-await-in-loop */
      const a = await job(T1, 10 + i); const b = await job(T1, 10 + i);
      const go = (j, d) => fetch(`${base}/transport-network/carrier/jobs/${j.job_id}/assign`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${T1.tok}` },
        body: JSON.stringify({ carrier_vehicle_id: v1.carrier_vehicle_id, driver_id: d.driver_id, ...plan(10 + i, '08:00', '12:00') }) }).then(async (r) => ({ status: r.status, body: await r.json() }));
      const res = await Promise.all([go(a, d1), go(b, d2)]);
      assert.deepEqual(res.map((r) => r.status).sort(), [200, 409], JSON.stringify(res));
      assert.equal(res.find((r) => r.status === 409).body.error, 'time_conflict');
      const loser = res[0].status === 409 ? a : b;
      assert.deepEqual(await live(loser.job_id), []);
      assert.equal((await db.query('SELECT carrier_vehicle_id FROM procurement.transport_job WHERE job_id = $1', [loser.job_id])).rows[0].carrier_vehicle_id, null);
      /* eslint-enable no-await-in-loop */
    }
  });

  await t.test('หลายคนกดพร้อมกัน: ได้คิวเดียวต่อคันต่อคน ที่เหลือรู้ว่าติดงานไหน ไม่มีข้อผิดพลาดของระบบ (LG11)', async () => {
    const send = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${T1.tok}` }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
    const more = []; for (let i = 0; i < 4; i += 1) more.push(await drv(T1, `นายชุด ${i} ${tag}`, `S${i}${tag}`)); // eslint-disable-line no-await-in-loop
    const over = async () => (await db.query(`SELECT count(*)::int AS n FROM logistics.resource_booking a JOIN logistics.resource_booking b ON a.resource_key = b.resource_key AND a.booking_id < b.booking_id AND a.trip_key <> b.trip_key AND a.period && b.period WHERE a.org_id = $1 AND a.status <> 'cancelled' AND b.status <> 'cancelled'`, [T1.id])).rows[0].n;
    for (let i = 0; i < 12; i += 1) {
      /* eslint-disable no-await-in-loop */
      const d = 30 + i; const jobs = await Promise.all([0, 1, 2, 3, 4, 5].map(() => job(T1, d))); // รถสองคัน คนขับสี่คน สลับคู่กัน
      const res = await Promise.all(jobs.map((j, x) => send(`/transport-network/carrier/jobs/${j.job_id}/assign`, { carrier_vehicle_id: (x % 2 ? v1 : v2).carrier_vehicle_id, driver_id: more[(x + (x > 2 ? 1 : 0)) % 4].driver_id, ...plan(d, '08:00', '12:00') })));
      assert.ok(res.every((r) => [200, 409].includes(r.status)), JSON.stringify(res)); const ok = res.filter((r) => r.status === 200).length; assert.ok(ok >= 1 && ok <= 2, `สำเร็จ ${ok}`);
      for (const r of res.filter((z) => z.status === 409)) { assert.equal(r.body.error, 'time_conflict'); assert.ok(r.body.conflicts.length && jobs.some((j) => j.job_no === r.body.conflicts[0].label), 'บอกงานที่ติด'); }
      // ช่วงซ่อมบำรุงไม่ผ่านการตรวจล่วงหน้าของการจัดรถ ฐานข้อมูลเป็นผู้กัน
      const bl = await Promise.all([0, 1, 2, 3].map((x) => send('/logistics/fleet/blocks', { vehicle_id: v1.carrier_vehicle_id, start_at: at(d, `1${4 + x}:00`), end_at: at(d, `1${6 + x}:30`), reason: `ซ่อม ${x}` }))); assert.ok(bl.every((r) => [201, 409].includes(r.status)), JSON.stringify(bl)); assert.ok(bl.some((r) => r.status === 201));
      /* eslint-enable no-await-in-loop */
    }
    assert.equal(await over(), 0); assert.ok(!/deadlock/.test(log), 'ไม่มี deadlock ใน log ของเซิร์ฟเวอร์');
  });

  await t.test('ข้ามระบบ: ช่วงซ่อมบำรุง · เที่ยวรถสหกรณ์ (ผูกผู้ขนส่ง + ทะเบียนตรง) · หลายจุดส่งของสหกรณ์วันเดียวกันไม่ชนกันเอง', async () => {
    const bl = await call(T1.tok, 'POST', '/logistics/fleet/blocks', { vehicle_id: v2.carrier_vehicle_id, start_at: at(5, '08:00'), end_at: at(6, '18:00'), reason: 'เปลี่ยนยาง' }, 201);
    let r = await assign(T1, j3, v2, d2, plan(5, '09:00', '12:00'), 409);
    assert.deepEqual([r.conflicts[0].source_kind, r.conflicts[0].label], ['fleet_block', 'เปลี่ยนยาง']);
    await call(T2.tok, 'POST', `/logistics/fleet/blocks/${bl.block_id}/cancel`, {}, 404);
    await call(T1.tok, 'POST', `/logistics/fleet/blocks/${bl.block_id}/cancel`, {});
    await assign(T1, j3, v2, d2, plan(5, '09:00', '12:00'));

    const ca = (await db.query(`INSERT INTO logistics.carrier (org_id, carrier_name, carrier_type, linked_org_id) VALUES ($1, 'ขนส่ง ก', 'ThirdParty', $2) RETURNING carrier_id`, [COOP.id, T1.id])).rows[0].carrier_id;
    const cv = (await db.query(`INSERT INTO logistics.vehicle (carrier_id, vehicle_type, license_plate) VALUES ($1, 'Truck', $2) RETURNING vehicle_id`, [ca, `81 ${num} ขอนแก่น`])).rows[0].vehicle_id;
    const ship = (sched, dest, expect = 201) => call(COOP.tok, 'POST', '/coop/logistics/shipments', { carrier_id: ca, vehicle_id: cv, destination_name: dest, scheduled_at: sched, created_by: 'test' }, expect);
    r = await ship(at(5, '10:00'), 'โรงสี', 409);
    assert.match(r.detail, /รถคันนี้ติดงานอื่น/);
    const s1 = await ship(at(7, '08:00'), 'จุดส่ง 1');
    await ship(at(7, '09:00'), 'จุดส่ง 2');
    r = await assign(T1, await job(T1, 7), v2, d2, plan(7, '10:00', '14:00'), 409);
    assert.ok(r.conflicts.every((c) => c.source_kind === 'coop_shipment'));
    const row = await live(s1.shipment_id);
    assert.deepEqual([row[0].resource_type, row[0].status, row[0].b - row[0].a], ['vehicle', 'active', 4 * 3600e3]);
  });

  await t.test('รถคันเดียวกันที่ขึ้นทะเบียนไว้สองบริษัท = ปฏิทินเดียวกัน · ไม่บอกรายละเอียดงานของอีกบริษัท', async () => {
    const vx = await veh(T2, `80${num} ขอนแก่น`, { plate_province: '' });
    const dx = await drv(T2, `หนึ่ง${tag}`, `a-${tag}`);
    const jx = await job(T2);
    const r = await assign(T2, jx, vx, dx, plan(3, '09:00', '10:00'), 409);
    assert.deepEqual(r.conflicts.map((c) => [c.resource, c.own, c.label]).sort(), [['driver', false, undefined], ['vehicle', false, undefined]]);
    assert.ok(!JSON.stringify(r).includes(j1.job_no));
    const cal = await call(T2.tok, 'GET', `/logistics/fleet/calendar?from=${day(3)}&days=1`);
    assert.ok(cal.bookings.length && cal.bookings.every((b) => b.own === false && !b.label && !b.source_id));
    // แก้ทะเบียนรถอีกคันให้ตรงกับรถที่ติดงานอยู่ในช่วงเดียวกัน → ไม่ได้
    const vy = await veh(T2, `99-${num}`);
    await assign(T2, jx, vy, await drv(T2, `สาม ${tag}`, `C${tag}`), plan(3, '09:00', '10:00'));
    const same = { vehicle_type: 'Truck', license_plate: `80-${num}`, plate_province: 'ขอนแก่น' };
    assert.equal((await call(T2.tok, 'PUT', `/logistics/vehicles/${vy.carrier_vehicle_id}`, same, 409)).error, 'plate_exists', 'ซ้ำกับรถอีกคันของบริษัทเดียวกัน');
    await call(T2.tok, 'POST', `/logistics/vehicles/${vx.carrier_vehicle_id}/status`, { status: 'inactive' });
    const e = await call(T2.tok, 'PUT', `/logistics/vehicles/${vy.carrier_vehicle_id}`, same, 409);
    assert.equal(e.error, 'time_conflict');
    await call(T2.tok, 'POST', `/logistics/vehicles/${vx.carrier_vehicle_id}/status`, { status: 'active' });
  });

  await t.test('จบงาน/ยกเลิก → คืนเวลา · งานเดิมที่ไม่มีเวลาแสดงให้จัดการ · ปฏิทินของตน', async () => {
    for (const s of ['picked_up', 'in_transit', 'delivered']) await call(T1.tok, 'POST', `/transport-network/carrier/jobs/${j1.job_id}/status`, { status: s }); // eslint-disable-line no-await-in-loop
    assert.ok((await live(j1.job_id)).every((b) => b.status === 'cancelled')); // ส่งถึงก่อนเวลาเริ่มตามแผน = คืนทั้งช่วง
    await call(BUY.tok, 'POST', `/transport-network/jobs/${j2.job_id}/cancel`, { reason: 'เปลี่ยนแผน' });
    assert.ok((await live(j2.job_id)).every((b) => b.status === 'cancelled'));
    const ok = await call(T1.tok, 'GET', `/logistics/fleet/check?vehicle_id=${v1.carrier_vehicle_id}&driver_id=${d1.driver_id}&start=${encodeURIComponent(at(3, '08:00'))}&end=${encodeURIComponent(at(3, '18:00'))}`);
    assert.equal(ok.available, true);
    await db.query('UPDATE procurement.transport_job SET plan_start_at = NULL, plan_end_at = NULL WHERE job_id = $1', [j3.job_id]);
    const cal = await call(T1.tok, 'GET', `/logistics/fleet/calendar?from=${day(0)}&days=31`);
    assert.ok(cal.todo.some((w) => w.source_id === j3.job_id && w.needs_time));
    assert.ok(cal.bookings.some((b) => b.source_kind === 'coop_shipment' && b.std_status === 'assigned'));
    assert.equal((await call(BUY.tok, 'GET', '/logistics/fleet/calendar', undefined, 403)).error, 'not_transport_member');
    // จบช้ากว่าเวลาเริ่ม: คืนเฉพาะเวลาที่เหลือ
    const k = await job(T1, 0);
    await assign(T1, k, v1, d1, { plan_start_at: new Date(Date.now() - 3600e3).toISOString(), plan_end_at: new Date(Date.now() + 5 * 3600e3).toISOString() });
    for (const s of ['picked_up', 'in_transit', 'delivered']) await call(T1.tok, 'POST', `/transport-network/carrier/jobs/${k.job_id}/status`, { status: s }); // eslint-disable-line no-await-in-loop
    const done = await live(k.job_id);
    assert.ok(done.every((b) => b.status === 'done' && Math.abs(b.b - Date.now()) < 60e3));
  });

  await t.test('ส่งตรวจรถ → ทีมงานอนุมัติ/ระงับ · แก้ทะเบียนแล้วต้องตรวจใหม่ · บังคับตรวจก่อนรับงาน', async () => {
    const V = `/logistics/fleet/vehicles/${v2.carrier_vehicle_id}/submit`;
    assert.equal((await call(T1.tok, 'POST', V, {}, 409)).error, 'document_required');
    const file = (await call(T1.tok, 'POST', '/storage/upload', { purpose: 'fleet_document', filename: 'reg.png', content_type: 'image/png', uploaded_by: 'test',
      file_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=' }, 201)).file_id;
    await call(T2.tok, 'POST', '/logistics/fleet/documents', { resource_type: 'vehicle', resource_id: v2.carrier_vehicle_id, doc_type: 'registration', file_id: file }, 404);
    await call(T1.tok, 'POST', '/logistics/fleet/documents', { resource_type: 'vehicle', resource_id: v2.carrier_vehicle_id, doc_type: 'registration', file_id: file }, 201);
    await call(T1.tok, 'POST', V, {});
    await call(T1.tok, 'GET', '/admin/transport-network/fleet', undefined, 403);
    const q = await call(ADMIN, 'GET', `/admin/transport-network/fleet?status=pending&q=${encodeURIComponent(`81-${num}`)}`);
    assert.equal(q.rows.length, 1);
    assert.equal(q.rows[0].documents[0].file_id, file);
    const dup = await call(ADMIN, 'GET', `/admin/transport-network/fleet?status=duplicate&q=${encodeURIComponent(num)}`);
    assert.ok(dup.rows.length === 2 && dup.rows.every((r) => r.also_in.length === 1));
    const D = `/admin/transport-network/fleet/vehicle/${v2.carrier_vehicle_id}/decision`;
    assert.equal((await call(ADMIN, 'POST', D, { action: 'suspend' }, 400)).error, 'reason_required');
    await call(ADMIN, 'POST', D, { action: 'approve' });
    const put = (plate) => call(T1.tok, 'PUT', `/logistics/vehicles/${v2.carrier_vehicle_id}`, { vehicle_type: 'Truck', license_plate: plate, plate_province: 'ขอนแก่น', wheel_class: '10w' });
    assert.equal((await put(`81 ${num}`)).review_status, 'verified'); // เขียนต่างกันแต่ทะเบียนเดิม
    assert.equal((await put(`82-${num}`)).review_status, 'unverified');
    await call(ADMIN, 'POST', D, { action: 'suspend', note: 'เอกสารปลอม' });
    const jz = await job(T1, 20);
    assert.equal((await assign(T1, jz, v2, d2, plan(20, '08:00', '12:00'), 409)).error, 'vehicle_suspended');
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM logistics.fleet_review_log WHERE resource_id = $1`, [v2.carrier_vehicle_id])).rows[0].n, 3);
    // ฟังก์ชันตรวจความพร้อม (ไม่แก้ค่าตั้งกลางของฐานข้อมูลที่ชุดทดสอบอื่นใช้อยู่)
    // eslint-disable-next-line global-require
    const FB = require('../src/lib/fleetBooking');
    const r = FB.readiness({ vehicle: { review_status: 'unverified' }, driver: { review_status: 'verified', license_expires_on: day(30) }, end: new Date(), cfg: { require_verified: true } });
    assert.deepEqual(r.errors.map((e) => e.code), ['vehicle_not_verified']);
    assert.deepEqual(FB.readiness({ vehicle: { review_status: 'unverified' }, end: new Date(), cfg: { require_verified: false } }), { errors: [], warnings: [] });
    assert.equal((await call(ADMIN, 'PUT', '/admin/transport-network/settings', { load_minutes: -1, unload_minutes: 60, coop_default_hours: 4 }, 400)).error, 'invalid_load_minutes');
  });

  await t.test('ภาพรวมทีมงาน: ทุกระบบในตารางเดียว กรองได้ · ผู้ใช้ทั่วไปแก้ปฏิทินตรงไม่ได้', async () => {
    const o = await call(ADMIN, 'GET', `/admin/transport-network/overview?from=${day(0)}&to=${day(30)}&q=${encodeURIComponent(tag)}`);
    assert.deepEqual([...new Set(o.rows.map((r) => r.source_kind))].sort(), ['coop_shipment', 'transport_job']);
    assert.ok(o.counts.length && o.fleet.vehicles >= 4);
    assert.ok((await call(ADMIN, 'GET', `/admin/transport-network/overview?kind=transport_job&status=cancelled&from=${day(0)}&to=${day(30)}`)).rows.every((r) => r.std_status === 'cancelled'));
    await call(ADMIN, 'GET', '/admin/transport-network/overview?status=late');
    assert.equal((await call(ADMIN, 'GET', '/admin/transport-network/overview?from=2026-02-30', undefined, 400)).error, 'invalid_period');
    await db.query('BEGIN'); await db.query('SET LOCAL ROLE agrolink_app');
    await assert.rejects(db.query(`UPDATE logistics.resource_booking SET status = 'cancelled'`), /permission denied/);
    await db.query('ROLLBACK');
  });
});
