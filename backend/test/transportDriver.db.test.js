/*
 * End-to-end: Transport Network ระยะ 1 ส่วนที่ 4 — ลิงก์รายเที่ยวสำหรับคนขับ + ตำแหน่งรถ (grant_transport_network_p4.sql)
 *  - กำหนดรถ+คนขับ → ลิงก์คนขับ (เปลี่ยนคนขับ/ออกใหม่ = ลิงก์เดิมใช้ไม่ได้) · คนขับเห็นที่อยู่ เบอร์ เงินสดที่ต้องเก็บ เฉพาะระหว่างงาน
 *  - คนขับอัปเดตสถานะ + อุณหภูมิ · แชร์ตำแหน่ง (ไม่ถี่กว่า 20 วินาที) → เวลาถึงโดยประมาณจากตำแหน่งจริง · ผู้รับเห็นรถเฉพาะช่วงกำลังขนส่ง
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

test('ลิงก์คนขับรายเที่ยว: เปิดงาน → แชร์ตำแหน่ง → อัปเดตสถานะ + อุณหภูมิ → ผู้รับเห็นรถบนแผนที่ → เปลี่ยนคนขับ/ออกลิงก์ใหม่', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `td-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `td-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill(); await db.end();
  });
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
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-74')`,
      [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const L = await org('Logistics', 'ขนส่งลิงก์คนขับ');
  const BUY = await org('Buyer', 'ร้านรับผักสด');
  await db.query(`UPDATE procurement.freight_pricing_rule SET active = false WHERE active AND vehicle_class = 'pickup_reefer'`);
  await db.query(`INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, base_price, created_by) VALUES ('pickup_reefer', 0, 2000, 'test')`);

  const mk = (name, phone) => call(L.tok, 'POST', '/logistics/drivers', { full_name: name, phone, license_no: `${Math.floor(1e7 + Math.random() * 9e7)}`, license_expires_on: '2035-01-01' }, 201);
  const drvA = await mk('นายสมชาย ขับดี', '0861112233');
  const drvB = await mk('นายสมปอง ขับไว', '0864445566');
  const veh = await call(L.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Pickup', license_plate: `9ขข ${tag.slice(0, 4)}`, capacity_ton: 3, wheel_class: 'pickup', is_refrigerated: true }, 201);
  const DEST = { lat: 13.7563, lng: 100.5018 };
  const jobBody = {
    cargo_type: 'vegetable_fruit', cargo_desc: 'ผักสลัด 30 ลัง', weight_tons: 1, vehicle_class: 'pickup_reefer', temp_min_c: 2, temp_max_c: 8,
    origin: { address: 'ตลาดไท คลองหลวง', province: 'ปทุมธานี', lat: 14.0796, lng: 100.6205, contact_name: 'คุณผู้ส่ง', contact_phone: '0811111111' },
    destination: { address: 'ร้านอาหาร สยาม', province: 'กรุงเทพมหานคร', ...DEST, receiver_name: 'คุณผู้รับ', receiver_phone: '0822222222' },
    pickup_date: day(1), payer: 'receiver', payment_method: 'cash', pricing_mode: 'fixed',
  };
  const tn = '/transport-network';
  const mine = async (id) => (await call(L.tok, 'GET', `${tn}/carrier/jobs`)).mine.find((x) => x.job_id === id);
  const assign = (id, d) => call(L.tok, 'POST', `${tn}/carrier/jobs/${id}/assign`, { carrier_vehicle_id: veh.carrier_vehicle_id, driver_id: d.driver_id });

  const j = await call(BUY.tok, 'POST', `${tn}/jobs`, jobBody, 201);
  await call(L.tok, 'POST', `${tn}/carrier/jobs/${j.job_id}/accept`, {});
  assert.equal((await mine(j.job_id)).driver_token, null);

  // ---- 1) กำหนดรถ+คนขับ → ได้ลิงก์คนขับ · คนขับเปิดลิงก์ → เห็นที่อยู่ เบอร์ เงินสดที่ต้องเก็บ
  const a1 = await assign(j.job_id, drvA);
  const tokA = a1.driver_token;
  assert.match(tokA, /^[A-Za-z0-9_-]{32}$/);
  assert.equal((await assign(j.job_id, drvA)).driver_token, tokA, 'คนขับเดิม = ลิงก์เดิม');
  assert.equal((await mine(j.job_id)).driver_opened_at, null);
  let dv = await call(null, 'GET', `${tn}/driver/${tokA}`);
  assert.deepEqual([dv.status, dv.next, dv.reefer, dv.driver_name, dv.vehicle.license_plate], ['assigned', 'picked_up', true, 'นายสมชาย ขับดี', `9ขข ${tag.slice(0, 4)}`]);
  assert.deepEqual([dv.origin.contact_phone, dv.destination.contact_phone, dv.destination.lat], ['0811111111', '0822222222', DEST.lat]);
  assert.deepEqual(dv.cash, { amount: 2000, from: 'receiver' });
  assert.equal(dv.agreed_price, undefined, 'คนขับไม่เห็นค่าธรรมเนียม/ราคารายละเอียด');
  const m1 = await mine(j.job_id);
  assert.ok(m1.driver_opened_at, 'ผู้ขนส่งเห็นว่าคนขับเปิดลิงก์แล้ว');
  assert.equal(m1.driver_token, tokA);
  assert.equal((await call(BUY.tok, 'GET', `${tn}/jobs/mine`)).find((x) => x.job_id === j.job_id).driver_token, undefined, 'ผู้เรียกรถไม่เห็นลิงก์คนขับ');
  await call(null, 'GET', `${tn}/driver/${'x'.repeat(32)}`, undefined, 404);
  await call(null, 'GET', `${tn}/driver/short`, undefined, 404);

  // ---- 2) ตำแหน่ง: บันทึก · ถี่เกิน = ข้าม · คลาดเคลื่อนมาก = ข้าม · นอกประเทศ = 400
  const loc = (tok, body, expect = 200) => call(null, 'POST', `${tn}/driver/${tok}/location`, body, expect);
  assert.equal((await loc(tokA, { lat: 14.05, lng: 100.61, accuracy_m: 12 })).stored, true);
  assert.equal((await loc(tokA, { lat: 14.05, lng: 100.61 })).reason, 'too_soon');
  await db.query(`UPDATE procurement.transport_job SET last_located_at = now() - interval '30 seconds' WHERE job_id = $1`, [j.job_id]);
  assert.equal((await loc(tokA, { lat: 14.05, lng: 100.61, accuracy_m: 1500 })).reason, 'inaccurate');
  assert.equal((await loc(tokA, { lat: 51.5, lng: -0.12 }, 400)).field, 'lat');
  assert.equal((await loc(tokA, { lat: 14.05, lng: 100.61, speed_kmh: -3 }, 400)).field, 'speed_kmh');
  let tr = await call(null, 'GET', `${tn}/track/${j.track_token}`);
  assert.equal(tr.location, null, 'ก่อนออกเดินทาง ผู้รับยังไม่เห็นตำแหน่ง');

  // ---- 3) คนขับอัปเดตสถานะเอง + อุณหภูมิ
  const st = (tok, body, expect = 200) => call(null, 'POST', `${tn}/driver/${tok}/status`, body, expect);
  assert.equal((await st(tokA, { status: 'delivered' }, 409)).error, 'invalid_transition');
  assert.equal((await st(tokA, { status: 'picked_up', temp_c: 99 }, 400)).field, 'temp_c');
  await st(tokA, { status: 'picked_up', temp_c: 4.46, note: 'ผักครบ 30 ลัง' });
  const ev = (await db.query(`SELECT temp_c, actor, note FROM procurement.transport_job_event WHERE job_id = $1 AND status = 'picked_up'`, [j.job_id])).rows[0];
  assert.deepEqual([Number(ev.temp_c), ev.actor, ev.note], [4.5, 'driver_link', 'ผักครบ 30 ลัง']);

  // ---- 4) เปลี่ยนคนขับ → ลิงก์ใหม่ ลิงก์เดิมใช้ไม่ได้ · ผู้ขนส่งออกลิงก์ใหม่เองได้
  const tokB = (await assign(j.job_id, drvB)).driver_token;
  assert.notEqual(tokB, tokA);
  await call(null, 'GET', `${tn}/driver/${tokA}`, undefined, 404);
  await st(tokA, { status: 'in_transit' }, 404);
  const tokC = (await call(L.tok, 'POST', `${tn}/carrier/jobs/${j.job_id}/driver-link`, {})).driver_token;
  assert.notEqual(tokC, tokB);
  await call(null, 'GET', `${tn}/driver/${tokB}`, undefined, 404);
  assert.equal((await call(null, 'GET', `${tn}/driver/${tokC}`)).driver_name, 'นายสมปอง ขับไว');

  // ---- 5) ออกเดินทาง → ตำแหน่งจริงปรับเวลาถึง · ผู้รับ/ผู้เรียกรถเห็นรถบนแผนที่
  await st(tokC, { status: 'in_transit', temp_c: 5 });
  const full0 = (await db.query('SELECT duration_min, eta_at FROM procurement.transport_job WHERE job_id = $1', [j.job_id])).rows[0];
  await db.query(`UPDATE procurement.transport_job SET last_located_at = now() - interval '30 seconds' WHERE job_id = $1`, [j.job_id]);
  const near = await loc(tokC, { lat: 13.77, lng: 100.51, accuracy_m: 8, speed_kmh: 42 });
  assert.equal(near.stored, true);
  assert.ok(near.eta_min >= 0 && near.eta_min < Number(full0.duration_min), `eta ${near.eta_min} < ${full0.duration_min}`);
  tr = await call(null, 'GET', `${tn}/track/${j.track_token}`);
  assert.deepEqual([tr.location.lat, tr.location.lng, tr.dest_point.lat], [13.77, 100.51, DEST.lat]);
  assert.ok(new Date(tr.eta_at) < new Date(full0.eta_at), 'เวลาถึงเร็วขึ้นตามตำแหน่งจริง');
  assert.equal(tr.events.find((e) => e.status === 'picked_up').temp_c, 4.5);
  const req = (await call(BUY.tok, 'GET', `${tn}/jobs/mine`)).find((x) => x.job_id === j.job_id);
  assert.equal(req.location.lat, 13.77);
  const pts = (await db.query('SELECT job_status, speed_kmh FROM procurement.transport_job_location WHERE job_id = $1 ORDER BY location_id', [j.job_id])).rows;
  assert.deepEqual(pts.map((p) => p.job_status), ['assigned', 'in_transit']);
  assert.equal(Number(pts[1].speed_kmh), 42);

  // ---- 6) ส่งถึง → หยุดรับตำแหน่ง · ซ่อนเบอร์/ที่อยู่จากลิงก์คนขับ · ผู้รับไม่เห็นตำแหน่งแล้ว · ค่าธรรมเนียมเกิด
  await st(tokC, { status: 'delivered', temp_c: 6 });
  assert.equal((await loc(tokC, { lat: 13.7563, lng: 100.5018 }, 409)).error, 'not_tracking');
  dv = await call(null, 'GET', `${tn}/driver/${tokC}`);
  assert.deepEqual([dv.status, dv.next, dv.tracking, dv.origin.contact_phone, dv.destination.address], ['delivered', null, false, undefined, undefined]);
  tr = await call(null, 'GET', `${tn}/track/${j.track_token}`);
  assert.deepEqual([tr.location, tr.can_confirm], [null, true]);
  assert.equal((await mine(j.job_id)).driver_token, null, 'งานจบ = ไม่แสดงลิงก์คนขับ');
  await call(L.tok, 'POST', `${tn}/carrier/jobs/${j.job_id}/driver-link`, {}, 409);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM procurement.transport_fee_charge WHERE job_id = $1', [j.job_id])).rows[0].n, 1);

  // ---- 7) ผู้เรียกรถยกเลิก → ลิงก์คนขับเห็นว่ายกเลิก กดอัปเดตไม่ได้
  const j2 = await call(BUY.tok, 'POST', `${tn}/jobs`, jobBody, 201);
  await call(L.tok, 'POST', `${tn}/carrier/jobs/${j2.job_id}/accept`, {});
  const tok2 = (await assign(j2.job_id, drvA)).driver_token;
  await call(BUY.tok, 'POST', `${tn}/jobs/${j2.job_id}/cancel`, { reason: 'ลูกค้าเลื่อนรับ' });
  dv = await call(null, 'GET', `${tn}/driver/${tok2}`);
  assert.deepEqual([dv.status, dv.next, dv.origin.contact_phone], ['cancelled', null, undefined]);
  await st(tok2, { status: 'picked_up' }, 409);
  await loc(tok2, { lat: 14.05, lng: 100.61 }, 409);

  await db.query(`UPDATE procurement.freight_pricing_rule SET active = false WHERE active AND vehicle_class = 'pickup_reefer' AND created_by = 'test'`);
});
