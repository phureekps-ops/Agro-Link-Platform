/*
 * End-to-end: Transport Network ระยะ 1 ส่วนที่ 2 — เรียกรถขนส่ง (grant_transport_network_p2.sql)
 *  - เกษตรกรเรียกรถ (ราคาระบบ) → ผู้ขนส่งรายแรกกดรับได้งาน รายที่สองไม่ได้ → กำหนดรถ/คนขับ (เตือนไม่ใช่รถตู้เย็น/น้ำหนักเกิน)
 *    → รับสินค้า → ออกเดินทาง (เวลาถึงโดยประมาณ) → ส่งถึง → ผู้รับยืนยันผ่านลิงก์ติดตาม · ค่าธรรมเนียมล็อก ณ ตอนได้งาน
 *  - องค์กรเรียกรถแบบเปิดให้เสนอราคา → ผู้ขนส่ง 2 รายเสนอ → เลือกผู้ชนะ → อีกรายแพ้
 *  - ผู้ขนส่งไม่เห็นที่อยู่/เบอร์ก่อนได้งาน · ลิงก์ติดตามแสดงคนขับเฉพาะระหว่างงาน · สิทธิ์และสถานะที่ผิดลำดับ
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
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

test('เรียกรถขนส่ง: ราคาระบบ/เสนอราคา → รถ คนขับ → ติดตาม → ยืนยันรับ', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `tj-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `tj-${port}`), OSRM_URL: '' },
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
    // การเสนองานตามลำดับสิทธิ์ทดสอบใน dispatch.db.test.js — ชุดนี้ทดสอบกระดานงาน จึงข้ามไปกระดานงานทันที
    if (method === 'POST' && json && json.job_id && json.track_token) {
      await db.query(`UPDATE logistics.dispatch_offer SET status = 'withdrawn' WHERE job_id = $1 AND status = 'offered'`, [json.job_id]);
      await db.query(`UPDATE logistics.dispatch_run SET status = 'board', tier = 'national' WHERE job_id = $1 AND status = 'offering'`, [json.job_id]);
    }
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
  const L1 = await org('Logistics', 'ขนส่งห้องเย็น ก');
  const L2 = await org('Logistics', 'ขนส่งห้องเย็น ข');
  const BUY = await org('Buyer', 'ร้านอาหารทะเล');
  const NOPE = await org('Logistics', 'ขนส่งยังไม่ยืนยัน', { verifyRole: false });

  // ราคาสำหรับทดสอบ: รถกระบะตู้เย็น ราคาตายตัว 1,234 ทุกระยะ · ปิดของรอบก่อน · อัตรา direct ทั่วไปปิด → ใช้อัตราทั่วไป
  await db.query(`UPDATE procurement.freight_pricing_rule SET active = false WHERE active AND vehicle_class = 'pickup_reefer'`);
  await db.query(`INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, base_price, created_by) VALUES ('pickup_reefer', 0, 1234, 'test')`);
  await db.query(`UPDATE procurement.transport_fee_rule SET active = false WHERE active AND (job_type = 'direct' OR carrier_org_id IS NOT NULL)`);
  const general = Number((await db.query(`SELECT fee_percent FROM procurement.transport_service_fee WHERE active AND service_key = 'pickup'`)).rows[0].fee_percent);   // อัตราตามบริการของกระบะ
  await db.query(`INSERT INTO procurement.transport_fee_rule (job_type, carrier_org_id, fee_percent, before_service, created_by) VALUES ('all', $1, 2, true, 'test')`, [L1.id]);

  const job = {
    cargo_type: 'seafood', cargo_desc: 'กุ้งสดแช่น้ำแข็ง 40 ลัง', quantity: 40, quantity_unit: 'ลัง', weight_tons: 1.2, temp_min_c: 0, temp_max_c: 4,
    vehicle_class: 'pickup_reefer',
    origin: { name: 'แพปลามหาชัย', address: 'ตลาดทะเลไทย ต.ท่าจีน', province: 'สมุทรสาคร', lat: 13.5476, lng: 100.2747, contact_name: 'สมชาย', contact_phone: '081-234-5678' },
    destination: { name: 'ร้านอาหารทะเล', address: '99 ถ.พระราม 9', province: 'กรุงเทพมหานคร', lat: 13.7563, lng: 100.5018, receiver_name: 'คุณมานี รับของ', receiver_phone: '0899998888' },
    pickup_date: day(1), pickup_time_from: '05:00', pickup_time_to: '07:00', surcharges: [{ code: 'cold_room' }],
    payer: 'receiver', payment_method: 'cash', pricing_mode: 'fixed',
  };
  // ข้อมูลผิด
  assert.equal((await call(F, 'POST', '/transport-network/jobs', { ...job, weight_tons: 0 }, 400)).field, 'weight_tons');
  assert.equal((await call(F, 'POST', '/transport-network/jobs', { ...job, pickup_date: day(-1) }, 400)).field, 'pickup_date');
  assert.equal((await call(F, 'POST', '/transport-network/jobs', { ...job, destination: { ...job.destination, receiver_phone: '12' } }, 400)).field, 'destination.receiver_phone');
  assert.equal((await call(F, 'POST', '/transport-network/jobs', { ...job, temp_min_c: 5, temp_max_c: 1 }, 400)).field, 'temp_min_c');
  await call(null, 'POST', '/transport-network/jobs', job, 401);

  // ---- 1) เกษตรกรเรียกรถราคาระบบ: 1,234 + ห้องเย็น 500 = 1,734
  const created = await call(F, 'POST', '/transport-network/jobs', job, 201);
  assert.match(created.job_no, /^TJ-\d{6}-\d{5}$/);
  assert.equal(created.freight_price, 1734);
  assert.equal(created.estimate, true);
  const token = created.track_token;

  // ผู้ขนส่งเห็นงาน — ไม่เห็นที่อยู่/เบอร์/ลิงก์ติดตาม · เห็นค่าธรรมเนียมของตน (2% อัตราพิเศษ)
  const mk1 = await call(L1.tok, 'GET', '/transport-network/carrier/jobs');
  const seen = mk1.open.find((x) => x.job_id === created.job_id);
  assert.ok(seen);
  assert.equal(seen.system_price, 1734);
  assert.equal(seen.origin, undefined);
  assert.equal(seen.track_token, undefined);
  assert.ok(!JSON.stringify(seen).includes('0899998888'));
  assert.equal(seen.requester_name, 'สมชาย');
  assert.equal(seen.fee_estimate.fee_percent, 2);
  assert.equal(seen.net_estimate, Math.round((1734 - 34.68) * 100) / 100);
  // ไม่ใช่ผู้ขนส่ง / ยังไม่ยืนยันบทบาท / เกษตรกร
  assert.equal((await call(BUY.tok, 'GET', '/transport-network/carrier/jobs', undefined, 403)).error, 'not_transport_member');
  assert.equal((await call(NOPE.tok, 'POST', `/transport-network/carrier/jobs/${created.job_id}/accept`, {}, 403)).error, 'not_transport_member');
  await call(F, 'GET', '/transport-network/carrier/jobs', undefined, 403);

  // รายแรกได้งาน รายที่สองไม่ได้
  const acc = await call(L1.tok, 'POST', `/transport-network/carrier/jobs/${created.job_id}/accept`, {});
  assert.equal(acc.agreed_price, 1734);
  assert.equal((await call(L2.tok, 'POST', `/transport-network/carrier/jobs/${created.job_id}/accept`, {}, 409)).error, 'job_taken');
  const locked = (await db.query('SELECT fee_percent, fee_amount, carrier_org_id FROM procurement.transport_job WHERE job_id = $1', [created.job_id])).rows[0];
  assert.deepEqual([Number(locked.fee_percent), Number(locked.fee_amount), locked.carrier_org_id], [2, 34.68, L1.id]);
  // เปลี่ยนอัตราภายหลังไม่กระทบงานนี้
  await db.query(`UPDATE procurement.transport_fee_rule SET fee_percent = 9 WHERE active AND carrier_org_id = $1`, [L1.id]);
  assert.equal(Number((await db.query('SELECT fee_percent FROM procurement.transport_job WHERE job_id = $1', [created.job_id])).rows[0].fee_percent), 2);

  // หลังได้งานผู้ขนส่งเห็นที่อยู่และผู้ติดต่อ
  const mine1 = (await call(L1.tok, 'GET', '/transport-network/carrier/jobs')).mine.find((x) => x.job_id === created.job_id);
  assert.equal(mine1.destination.receiver_phone, '0899998888');
  assert.equal(mine1.origin.contact_phone, '0812345678');
  assert.equal(mine1.net_amount, 1699.32);

  // ---- 2) รถ/คนขับ: รถไม่ใช่ตู้เย็น ความจุ 1 ตัน → จัดไม่ได้ บอกครบ 2 ข้อ · ใบขับขี่หมดอายุไม่ได้ · ของคนอื่นไม่ได้
  const truck = await call(L1.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Pickup', license_plate: `1ขข ${tag.slice(0, 4)}`, capacity_ton: 1, wheel_class: 'pickup', plate_province: 'สมุทรสาคร' }, 201);
  const reefer = await call(L1.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Pickup', license_plate: `2คค ${tag.slice(0, 4)}`, capacity_ton: 2, wheel_class: 'pickup', is_refrigerated: true }, 201);
  assert.equal(reefer.is_refrigerated, true);
  const drv = await call(L1.tok, 'POST', '/logistics/drivers', { full_name: 'นายขับ ปลอดภัย', phone: '0861112222', license_no: '12345678', license_expires_on: '2035-01-01' }, 201);
  const old = await call(L1.tok, 'POST', '/logistics/drivers', { full_name: 'นายใบขับขี่ หมดอายุ', phone: '0863334444', license_no: '87654321', license_expires_on: '2020-01-01' }, 201);
  const other = await call(L2.tok, 'POST', '/logistics/drivers', { full_name: 'คนขับ บริษัทอื่น', phone: '0865556666', license_no: '11112222', license_expires_on: '2035-01-01' }, 201);
  const J = `/transport-network/carrier/jobs/${created.job_id}`;
  assert.equal((await call(L1.tok, 'POST', `${J}/status`, { status: 'picked_up' }, 409)).error, 'vehicle_not_assigned');
  assert.equal((await call(L1.tok, 'POST', `${J}/assign`, { carrier_vehicle_id: truck.carrier_vehicle_id, driver_id: old.driver_id }, 409)).error, 'driver_license_expired');
  assert.equal((await call(L1.tok, 'POST', `${J}/assign`, { carrier_vehicle_id: truck.carrier_vehicle_id, driver_id: other.driver_id }, 404)).error, 'driver_not_found');
  await call(L2.tok, 'POST', `${J}/assign`, { carrier_vehicle_id: truck.carrier_vehicle_id, driver_id: drv.driver_id }, 404);
  const a1 = await call(L1.tok, 'POST', `${J}/assign`, { carrier_vehicle_id: truck.carrier_vehicle_id, driver_id: drv.driver_id }, 409);
  assert.deepEqual([a1.error, a1.errors.map((w) => w.code)], ['over_capacity', ['over_capacity', 'not_refrigerated']]);
  const a2 = await call(L1.tok, 'POST', `${J}/assign`, { carrier_vehicle_id: reefer.carrier_vehicle_id, driver_id: drv.driver_id });
  assert.deepEqual(a2.warnings, []);

  // ลิงก์ติดตาม: เห็นทะเบียน ประเภท ชื่อคนขับ (ชื่อแรก) + เบอร์
  let tr = await call(null, 'GET', `/transport-network/track/${token}`);
  assert.equal(tr.status, 'assigned');
  assert.equal(tr.vehicle.license_plate, reefer.license_plate);
  assert.equal(tr.vehicle.refrigerated, true);
  assert.deepEqual(tr.driver, { name: 'นายขับ', phone: '0861112222' });
  assert.equal(tr.can_confirm, false);
  await call(null, 'GET', '/transport-network/track/xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', undefined, 404);
  await call(null, 'POST', `/transport-network/track/${token}/confirm`, {}, 409);

  // ---- 3) สถานะตามลำดับ · ออกเดินทาง = เวลาถึงโดยประมาณ
  assert.equal((await call(L1.tok, 'POST', `${J}/status`, { status: 'delivered' }, 409)).error, 'invalid_transition');
  await call(L1.tok, 'POST', `${J}/status`, { status: 'picked_up' });
  assert.equal((await call(F, 'POST', `/transport-network/jobs/${created.job_id}/cancel`, { reason: 'เปลี่ยนใจ' }, 409)).error, 'cannot_cancel');
  await call(L1.tok, 'POST', `${J}/status`, { status: 'in_transit', note: 'ออกจากมหาชัย' });
  tr = await call(null, 'GET', `/transport-network/track/${token}`);
  assert.equal(tr.status, 'in_transit');
  assert.ok(tr.eta_at && new Date(tr.eta_at).getTime() > Date.now());
  await call(L1.tok, 'POST', `${J}/status`, { status: 'delivered' });
  await call(L1.tok, 'POST', `${J}/payment-received`, {});
  tr = await call(null, 'GET', `/transport-network/track/${token}`);
  assert.equal(tr.driver, null);
  assert.equal(tr.can_confirm, true);
  const conf = await call(null, 'POST', `/transport-network/track/${token}/confirm`, { received_by: 'มานี' });
  assert.equal(conf.status, 'completed');
  const mineF = (await call(F, 'GET', '/transport-network/jobs/mine')).find((x) => x.job_id === created.job_id);
  assert.equal(mineF.status, 'completed');
  assert.equal(mineF.received_by, 'มานี');
  assert.ok(mineF.payment_received_at);
  assert.deepEqual(mineF.events.map((e) => e.status), ['open', 'assigned', 'vehicle_assigned', 'picked_up', 'in_transit', 'delivered', 'payment_received', 'completed']);
  // งานของคนอื่น
  await call(BUY.tok, 'POST', `/transport-network/jobs/${created.job_id}/cancel`, { reason: 'x x' }, 404);

  // ---- 4) องค์กรเรียกรถแบบเสนอราคา → 2 รายเสนอ → เลือกรายที่ 2 (ไม่ต่ำสุดก็ได้)
  const bj = await call(BUY.tok, 'POST', '/transport-network/jobs', { ...job, pricing_mode: 'bidding', bid_hours: 6, payer: 'requester', payment_method: 'transfer', surcharges: [] }, 201);
  assert.equal(bj.freight_price, 1234);
  await call(L1.tok, 'POST', `/transport-network/carrier/jobs/${bj.job_id}/accept`, {}, 409);
  await call(L1.tok, 'PUT', `/transport-network/carrier/jobs/${bj.job_id}/bid`, { price: 1100 });
  await call(L2.tok, 'PUT', `/transport-network/carrier/jobs/${bj.job_id}/bid`, { price: 1300, note: 'รถตู้เย็นใหม่' });
  await call(L2.tok, 'PUT', `/transport-network/carrier/jobs/${bj.job_id}/bid`, { price: 1250, note: 'ลดให้' });
  const myBids = (await call(BUY.tok, 'GET', '/transport-network/jobs/mine')).find((x) => x.job_id === bj.job_id);
  assert.deepEqual(myBids.bids.map((b) => b.price), [1100, 1250]);
  const win = myBids.bids.find((b) => b.carrier_org_id === L2.id);
  await call(BUY.tok, 'POST', `/transport-network/jobs/${bj.job_id}/award`, { bid_id: win.bid_id });
  const after = (await call(BUY.tok, 'GET', '/transport-network/jobs/mine')).find((x) => x.job_id === bj.job_id);
  assert.equal(after.status, 'assigned');
  assert.equal(after.agreed_price, 1250);
  assert.equal(after.carrier_name.startsWith('ขนส่งห้องเย็น ข'), true);
  assert.equal(after.fee_percent, general);
  assert.deepEqual(after.bids.map((b) => b.status).sort(), ['awarded', 'lost']);
  // ยกเลิกหลังได้งาน (ยังไม่รับสินค้า) ได้
  await call(BUY.tok, 'POST', `/transport-network/jobs/${bj.job_id}/cancel`, { reason: 'ร้านปิดชั่วคราว' });
  assert.equal((await call(L2.tok, 'POST', `/transport-network/carrier/jobs/${bj.job_id}/status`, { status: 'picked_up' }, 409)).error, 'invalid_transition');

  // เก็บกวาด
  await db.query(`UPDATE procurement.freight_pricing_rule SET active = false WHERE active AND vehicle_class = 'pickup_reefer' AND created_by = 'test'`);
  await db.query('UPDATE procurement.transport_fee_rule SET active = false WHERE active AND carrier_org_id = $1', [L1.id]);
});
