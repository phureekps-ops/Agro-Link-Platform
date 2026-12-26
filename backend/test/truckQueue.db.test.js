/*
 * ระบบขนส่งรวม ช่วง 2 (db/grant_logistics_queue_lg2.sql · routes/truckQueue.js · routes/logisticsTeam.js · lib/logisticsStaff.js) — real HTTP API + real PostgreSQL
 * เกณฑ์: O3 M1 (รถหนึ่งคันอยู่ได้อย่างน้อย 5 คิว) · M2 (เปิด/ปิดแยกคิว) · O14 (ข้อมูลไม่ข้ามบริษัท) · รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const LS = require('../src/lib/logisticsStaff');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);

test('บทบาทพนักงานขนส่ง: ทำได้เฉพาะเส้นทางที่กำหนด', () => {
  const ok = (r, m, p) => LS.allowed(r, m, p);
  assert.ok(ok('logistics.fleet', 'POST', '/transport-network/carrier/jobs/x/assign'));
  assert.ok(ok('logistics.fleet', 'POST', '/logistics/queues/members/x/availability'));
  for (const p of ['/transport-network/carrier/jobs/x/accept', '/transport-network/carrier/jobs/x/payment-received', '/transport-network/carrier/fees/report', '/logistics/team',
    '/procurement/transport/bookings/x/status', '/queue-owner/queues', '/procurement/carrier-membership/payments', '/logistics/teamx']) assert.equal(ok('logistics.fleet', 'POST', p), false, p);
  assert.equal(ok('logistics.fleet', 'GET', '/transport-network/carrier/fees'), false);
  assert.ok(ok('logistics.queue', 'POST', '/queue-owner/members/x/decision'));
  for (const p of ['/queue-owner/queues', '/queue-owner/queues/x/close', '/logistics/vehicles']) assert.equal(ok('logistics.queue', 'POST', p), false, p);
  // คำขอราคาจากผู้ซื้อ: ผู้ดูแลคิวและผู้รับงานเสนอแทนบริษัทได้ · ราคาตั้งต้นของคิวเฉพาะบัญชีองค์กร
  for (const r of ['logistics.queue', 'logistics.dispatcher']) {
    for (const p of ['offer', 'withdraw', 'move']) assert.ok(ok(r, 'POST', `/queue-owner/freight-asks/x/${p}`), `${r} ${p}`);
    for (const p of ['', '/todo', '/tariffs', '/x/trucks']) assert.ok(ok(r, 'GET', `/queue-owner/freight-asks${p}`), `${r} ${p}`);
    assert.equal(ok(r, 'PUT', '/queue-owner/freight-asks/tariffs/x'), false);
  }
  for (const r of ['logistics.fleet', 'logistics.viewer', 'logistics.finance', 'logistics.hub']) assert.equal(ok(r, 'POST', '/queue-owner/freight-asks/x/offer'), false, r);
  assert.equal(ok('logistics.dispatcher', 'GET', '/queue-owner/queues'), false);
  assert.ok(ok('logistics.viewer', 'GET', '/logistics/vehicles/'));
  for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) for (const p of ['/logistics/vehicles', '/queue-owner/queues/x/pause', '/logistics/fleet/blocks']) assert.equal(ok('logistics.viewer', m, p), false);
  assert.equal(ok('logistics.viewer', 'GET', '/logistics/team'), false);
  assert.equal(ok('coop.admin', 'GET', '/logistics/vehicles'), false);
});

test('ระบบขนส่งรวม ช่วง 2: คิวรถหลายคิว · เจ้าของคิว · พนักงานบริษัทขนส่ง', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `tq-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `tq-${port}`), OSRM_URL: '' },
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
  const num = 1000 + crypto.randomInt(8000);
  async function org(type, name, { verified = true } = {}) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, $5, 'TH-40')`,
      [id, type, `${name} ${tag}`, `Q${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), verified ? 'Verified' : 'Pending']);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, type, verified ? 'Verified' : 'Pending']);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const T1 = await org('Logistics', 'ขนส่งหนึ่ง'); const T2 = await org('Logistics', 'ขนส่งสอง'); const OWN = await org('Logistics', 'เจ้าของคิว');
  const COOP = await org('Cooperative', 'สหกรณ์คิว'); const BUYER = await org('Buyer', 'ผู้ซื้อ'); const RAW = await org('Logistics', 'ยังไม่ยืนยัน', { verified: false });
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const vehicle = (o, plate, extra = {}) => call(o.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: plate, plate_province: 'ขอนแก่น', wheel_class: '10w', capacity_ton: 15, ...extra }, 201);
  const v1 = await vehicle(T1, `70-${num}`); const v2 = await vehicle(T1, `71-${num}`); const small = await vehicle(T1, `72-${num}`, { wheel_class: 'pickup', vehicle_type: 'Pickup' });
  const noClass = await vehicle(T1, `73-${num}`, { wheel_class: null }); const twin = await vehicle(T2, `70 ${num} ขอนแก่น`, { plate_province: null }); const t2v = await vehicle(T2, `74-${num}`);
  const d1 = await call(T1.tok, 'POST', '/logistics/drivers', { full_name: 'นายคิว หนึ่ง', phone: '0811111111', license_no: `K${tag}`, license_expires_on: day(300) }, 201);
  const Q = (name, extra = {}) => ({ name: `${name} ${tag}`, queue_type: 'market', province: 'ขอนแก่น', ...extra });
  let q1; const five = [];

  await t.test('เปิดคิว: ผู้ขนส่ง/สหกรณ์ขอเปิด → ทีมงานอนุมัติ · องค์กรอื่นเปิดไม่ได้', async () => {
    await call(BUYER.tok, 'GET', '/queue-owner/queues', undefined, 403);
    await call(RAW.tok, 'POST', '/queue-owner/queues', Q('x'), 403);
    assert.equal((await call(OWN.tok, 'POST', '/queue-owner/queues', Q('ab', { province: 'เมืองทิพย์' }), 400)).error, 'invalid_province');
    assert.equal((await call(OWN.tok, 'POST', '/queue-owner/queues', Q('a', { open_from: '08:00' }), 400)).error, 'invalid_open_hours');
    assert.equal((await call(OWN.tok, 'POST', '/queue-owner/queues', Q('a', { vehicle_classes: ['99w'] }), 400)).error, 'invalid_vehicle_class');
    q1 = await call(OWN.tok, 'POST', '/queue-owner/queues', Q('คิวตลาดกลาง', { vehicle_classes: ['6w', '10w'], dest_provinces: ['อุดรธานี'], open_from: '05:00', open_to: '20:00', priority_level: 'contract', member_limit: 2 }), 201);
    assert.equal(q1.status, 'pending');
    assert.match(q1.queue_no, /^Q-\d{4,}$/);
    const mine = (await call(OWN.tok, 'GET', '/queue-owner/queues')).queues.find((x) => x.queue_id === q1.queue_id);
    assert.equal(mine.priority_level, 'general', 'ผู้ขอกำหนดสิทธิ์ตามสัญญาเองไม่ได้');
    // ยังไม่อนุมัติ: ผู้ขนส่งไม่เห็นและสมัครไม่ได้ · เจ้าของอนุมัติตัวเองไม่ได้
    assert.ok(!(await call(T1.tok, 'GET', '/logistics/queues')).queues.some((x) => x.queue_id === q1.queue_id));
    await call(T1.tok, 'POST', `/logistics/queues/${q1.queue_id}/apply`, { vehicle_ids: [v1.carrier_vehicle_id] }, 404);
    await call(OWN.tok, 'POST', `/queue-owner/queues/${q1.queue_id}/approve`, {}, 404);
    await call(OWN.tok, 'POST', `/admin/truck-queues/queues/${q1.queue_id}/approve`, {}, 403);
    assert.equal((await call(ADMIN, 'POST', `/admin/truck-queues/queues/${q1.queue_id}/reject`, {}, 400)).error, 'reason_required');
    await call(ADMIN, 'POST', `/admin/truck-queues/queues/${q1.queue_id}/reject`, { note: 'ระบุกติกาคิว' });
    // แก้แล้วส่งใหม่
    assert.equal((await call(OWN.tok, 'PUT', `/queue-owner/queues/${q1.queue_id}`, Q('คิวตลาดกลาง', { vehicle_classes: ['6w', '10w'], member_limit: 2, rules: 'มาก่อนได้ก่อน' }))).status, 'pending');
    await call(ADMIN, 'POST', `/admin/truck-queues/queues/${q1.queue_id}/approve`, {});
    assert.ok((await call(T1.tok, 'GET', `/logistics/queues?province=${encodeURIComponent('ขอนแก่น')}&q=${tag}`)).queues.some((x) => x.queue_id === q1.queue_id && x.pending === undefined));
    // คิวของคนอื่น: อ่าน/แก้ไม่ได้
    await call(COOP.tok, 'GET', `/queue-owner/queues/${q1.queue_id}/members`, undefined, 404);
    await call(COOP.tok, 'PUT', `/queue-owner/queues/${q1.queue_id}`, Q('แย่ง'), 404);
  });

  await t.test('สมัครเข้าคิว: ตรวจขนาดรถ · รถบริษัทอื่น · รถคันเดียวกันสองบริษัท · อนุมัติ/ไม่ผ่าน/เต็ม', async () => {
    const r = await call(T1.tok, 'POST', `/logistics/queues/${q1.queue_id}/apply`, { vehicle_ids: [v1.carrier_vehicle_id, small.carrier_vehicle_id, noClass.carrier_vehicle_id, t2v.carrier_vehicle_id], contact_phone: '081-111-1111' }, 201);
    assert.deepEqual(r.results.map((x) => x.error || x.status), ['pending', 'vehicle_class_not_allowed', 'vehicle_class_required', 'vehicle_not_found']);
    assert.equal((await call(T1.tok, 'POST', `/logistics/queues/${q1.queue_id}/apply`, { vehicle_ids: [v1.carrier_vehicle_id] }, 201)).results[0].error, 'already_in_queue');
    assert.equal((await call(T2.tok, 'POST', `/logistics/queues/${q1.queue_id}/apply`, { vehicle_ids: [twin.carrier_vehicle_id] }, 201)).results[0].error, 'already_in_queue', 'รถคันจริงคันเดียวกัน');
    const mid = r.results[0].member_id;
    await call(COOP.tok, 'POST', `/queue-owner/members/${mid}/decision`, { action: 'approve' }, 404);
    await call(T1.tok, 'POST', `/logistics/queues/members/${mid}/availability`, { accepting: false }, 409);
    assert.equal((await call(OWN.tok, 'POST', `/queue-owner/members/${mid}/decision`, { action: 'reject' }, 400)).error, 'reason_required');
    await call(OWN.tok, 'POST', `/queue-owner/members/${mid}/decision`, { action: 'approve' });
    await call(OWN.tok, 'POST', `/queue-owner/members/${mid}/decision`, { action: 'approve' }, 409);
    // เต็ม 2 คัน
    const a = (await call(T1.tok, 'POST', `/logistics/queues/${q1.queue_id}/apply`, { vehicle_ids: [v2.carrier_vehicle_id], driver_id: d1.driver_id }, 201)).results[0].member_id;
    const b = (await call(T2.tok, 'POST', `/logistics/queues/${q1.queue_id}/apply`, { vehicle_ids: [t2v.carrier_vehicle_id] }, 201)).results[0].member_id;
    const both = await Promise.all([a, b].map((m) => fetch(`${base}/queue-owner/members/${m}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OWN.tok}` }, body: '{"action":"approve"}' }).then((x) => x.status)));
    assert.deepEqual(both.sort(), [200, 409], 'อนุมัติพร้อมกัน เกินจำนวนไม่ได้');
    await call(OWN.tok, 'PUT', `/queue-owner/queues/${q1.queue_id}`, Q('คิวตลาดกลาง', { vehicle_classes: ['6w', '10w'], member_limit: 10 }));
    const left = (await call(OWN.tok, 'GET', `/queue-owner/queues/${q1.queue_id}/members?state=pending`)).members;
    assert.equal(left.length, 1);
    await call(OWN.tok, 'POST', `/queue-owner/members/${left[0].member_id}/decision`, { action: 'approve' });
  });

  await t.test('O3 M1 M2: รถหนึ่งคันอยู่ได้ 5 คิวขึ้นไป · เปิด/ปิดแยกคิวไม่กระทบคิวอื่น · ปิดทุกคิวครั้งเดียว · ปิดถึงเวลาแล้วเปิดเอง', async () => {
    for (let i = 0; i < 4; i += 1) {
      const q = await call(ADMIN, 'POST', '/admin/truck-queues/queues', Q(`คิว AgroLink ${i}`, { queue_type: ['agri', 'general', 'cold', 'agri'][i], priority_level: 'contract' }), 201);
      assert.equal(q.status, 'active');
      const m = (await call(T1.tok, 'POST', `/logistics/queues/${q.queue_id}/apply`, { vehicle_ids: [v1.carrier_vehicle_id] }, 201)).results[0];
      await call(ADMIN, 'POST', `/admin/truck-queues/members/${m.member_id}/decision`, { action: 'approve' });
      five.push({ ...q, member_id: m.member_id });
    }
    const of = async () => (await call(T1.tok, 'GET', '/logistics/queues/mine')).members.filter((m) => m.carrier_vehicle_id === v1.carrier_vehicle_id);
    let mine = await of();
    assert.equal(mine.length, 5);
    assert.ok(mine.every((m) => m.state === 'active' && m.ready_now && m.position >= 1));
    // ปิดคิวเดียว
    await call(T1.tok, 'POST', `/logistics/queues/members/${five[0].member_id}/availability`, { accepting: false, reason: 'งานเต็ม' });
    mine = await of();
    assert.deepEqual(mine.filter((m) => m.state === 'unavailable').map((m) => m.member_id), [five[0].member_id]);
    assert.equal(mine.filter((m) => m.state === 'active').length, 4);
    await call(T2.tok, 'POST', `/logistics/queues/members/${five[0].member_id}/availability`, { accepting: true }, 404);
    // ปิดถึงเวลาที่กำหนด → เปิดเอง
    await call(T1.tok, 'POST', `/logistics/queues/members/${five[1].member_id}/availability`, { accepting: false, until: 'ไม่ใช่เวลา' }, 400);
    await call(T1.tok, 'POST', `/logistics/queues/members/${five[1].member_id}/availability`, { accepting: false, until: new Date(Date.now() + 3600e3).toISOString() });
    assert.equal((await of()).find((m) => m.member_id === five[1].member_id).state, 'unavailable');
    await db.query(`UPDATE logistics.truck_queue_member SET paused_until = now() - interval '1 minute' WHERE member_id = $1`, [five[1].member_id]);
    assert.equal((await of()).find((m) => m.member_id === five[1].member_id).state, 'active');
    // ปิดทุกคิว / เปิดทุกคิว
    assert.equal((await call(T1.tok, 'POST', `/logistics/queues/vehicles/${v1.carrier_vehicle_id}/availability`, { accepting: false })).updated, 5);
    assert.ok((await of()).every((m) => m.state === 'unavailable'));
    assert.equal((await call(T1.tok, 'POST', `/logistics/queues/vehicles/${v1.carrier_vehicle_id}/availability`, { accepting: true })).updated, 5);
    assert.ok((await of()).every((m) => m.state === 'active'));
  });

  await t.test('ลำดับในคิว: ตามสิทธิ์ แล้วตามเวลาเข้าแถว · เปิดใหม่ไปต่อท้าย · รถสำรองอยู่หลัง · หมดอายุ', async () => {
    const list = async () => (await call(OWN.tok, 'GET', `/queue-owner/queues/${q1.queue_id}/members`)).members.filter((m) => m.position).map((m) => m.license_plate);
    const all = (await call(OWN.tok, 'GET', `/queue-owner/queues/${q1.queue_id}/members`)).members;
    assert.equal(all.length, 3);
    const idOf = (p) => all.find((m) => m.license_plate === p).member_id;
    // v1 เพิ่งเปิดใหม่ → ท้ายแถว
    assert.equal((await list())[2], `70-${num}`);
    const edit = (id, b, ex) => call(OWN.tok, 'PUT', `/queue-owner/members/${id}`, { priority: 5, member_type: 'general', ...b }, ex);
    await edit(idOf(`70-${num}`), { priority: 1 });
    assert.equal((await list())[0], `70-${num}`);
    // กดเปิดซ้ำ ลำดับไม่เปลี่ยน
    const before = await list();
    await call(T2.tok, 'POST', `/logistics/queues/members/${idOf(`74-${num}`)}/availability`, { accepting: true });
    assert.deepEqual(await list(), before);
    await edit(idOf(`70-${num}`), { priority: 1, member_type: 'backup' });
    assert.equal((await list())[2], `70-${num}`);
    assert.equal((await edit(idOf(`70-${num}`), { member_type: 'temporary' }, 400)).error, 'temporary_needs_until');
    await edit(idOf(`70-${num}`), { member_type: 'temporary', effective_from: day(-9), effective_until: day(-1) });
    assert.equal((await call(OWN.tok, 'GET', `/queue-owner/queues/${q1.queue_id}/members?state=expired`)).members.length, 1);
    await edit(idOf(`70-${num}`), {});
    await call(T1.tok, 'PUT', `/queue-owner/members/${idOf(`70-${num}`)}`, { priority: 1, member_type: 'general' }, 404);
  });

  await t.test('ว่าง/ติดงานจากปฏิทินจอง: เจ้าของคิวเห็นแค่ว่าง/ไม่ว่าง ไม่เห็นรายละเอียดงาน', async () => {
    const start = new Date(Date.now() - 600e3).toISOString(); const end = new Date(Date.now() + 7200e3).toISOString();
    await call(T1.tok, 'POST', '/logistics/fleet/blocks', { vehicle_id: v1.carrier_vehicle_id, start_at: start, end_at: end, reason: 'ความลับของบริษัท' }, 201);
    const q = new URLSearchParams({ start: new Date(Date.now() + 86400e3).toISOString(), end: new Date(Date.now() + 90000e3).toISOString() });
    const r = await call(OWN.tok, 'GET', `/queue-owner/queues/${q1.queue_id}/members?${q}`);
    const m = r.members.find((x) => x.license_plate === `70-${num}`);
    assert.deepEqual([m.busy_now, m.ready_now, m.free_in_period], [true, false, true]);
    assert.ok(!JSON.stringify(r).includes('ความลับ'));
    assert.ok(!JSON.stringify(r).includes(`K${tag}`), 'ไม่เปิดเผยเลขใบขับขี่');
    const now = await call(OWN.tok, 'GET', `/queue-owner/queues/${q1.queue_id}/members?${new URLSearchParams({ start, end })}`);
    assert.equal(now.members.find((x) => x.license_plate === `70-${num}`).free_in_period, false);
    const qu = (await call(OWN.tok, 'GET', '/queue-owner/queues')).queues.find((x) => x.queue_id === q1.queue_id);
    assert.deepEqual([qu.members, qu.ready, qu.pending], [3, 2, 0]);
  });

  await t.test('ระงับในคิวเดียวไม่กระทบคิวอื่น · ออกแล้วสมัครใหม่เพื่อหนีการระงับไม่ได้ · เปลี่ยนทะเบียนต้องตรวจใหม่', async () => {
    const all = (await call(OWN.tok, 'GET', `/queue-owner/queues/${q1.queue_id}/members`)).members;
    const m1 = all.find((m) => m.license_plate === `70-${num}`).member_id;
    await call(OWN.tok, 'POST', `/queue-owner/members/${m1}/decision`, { action: 'suspend', note: 'ไม่มาตามนัด' });
    const mine = (await call(T1.tok, 'GET', '/logistics/queues/mine')).members.filter((m) => m.carrier_vehicle_id === v1.carrier_vehicle_id);
    assert.equal(mine.filter((m) => m.state === 'suspended').length, 1);
    assert.equal(mine.filter((m) => m.state === 'active').length, 4);
    await call(T1.tok, 'POST', `/logistics/queues/members/${m1}/leave`, {}, 409);
    assert.equal((await call(T1.tok, 'POST', `/logistics/queues/${q1.queue_id}/apply`, { vehicle_ids: [v1.carrier_vehicle_id] }, 201)).results[0].error, 'already_in_queue');
    await call(OWN.tok, 'POST', `/queue-owner/members/${m1}/decision`, { action: 'restore' });
    // เปลี่ยนทะเบียน v2 → รออนุมัติใหม่
    const put = (v, plate) => call(T1.tok, 'PUT', `/logistics/vehicles/${v.carrier_vehicle_id}`, { vehicle_type: 'Truck', license_plate: plate, plate_province: 'ขอนแก่น', wheel_class: '10w', capacity_ton: 15 });
    await put(v2, `75-${num}`);
    const m2 = (await call(T1.tok, 'GET', '/logistics/queues/mine')).members.find((m) => m.carrier_vehicle_id === v2.carrier_vehicle_id);
    assert.equal(m2.state, 'pending');
    assert.match(m2.decision_note, /เปลี่ยนทะเบียน/);
    // เปลี่ยนเป็นทะเบียนที่อยู่ในคิวแล้ว → ออกจากคิว ไม่ใช่ error
    await put(v2, `74-${num}`);
    assert.equal((await db.query('SELECT status FROM logistics.truck_queue_member WHERE member_id = $1', [m2.member_id])).rows[0].status, 'removed');
    await call(T1.tok, 'POST', `/logistics/queues/members/${five[3].member_id}/leave`, {});
    assert.equal((await call(T1.tok, 'POST', `/logistics/queues/${five[3].queue_id}/apply`, { vehicle_ids: [v1.carrier_vehicle_id] }, 201)).applied, 1, 'ออกเองแล้วสมัครใหม่ได้');
  });

  await t.test('พัก/เปิด/ปิดคิว · คิวที่ทีมงานพัก เจ้าของเปิดเองไม่ได้ · บังคับตรวจรถ · คิวของตนเองไม่ต้องรออนุมัติ · ประวัติ', async () => {
    await call(OWN.tok, 'POST', `/queue-owner/queues/${q1.queue_id}/pause`, { note: 'ตลาดหยุด' });
    assert.ok((await call(OWN.tok, 'GET', `/queue-owner/queues/${q1.queue_id}/members`)).members.every((m) => m.state !== 'active'));
    assert.equal((await call(T2.tok, 'POST', `/logistics/queues/${q1.queue_id}/apply`, { vehicle_ids: [t2v.carrier_vehicle_id] }, 409)).error, 'queue_paused');
    await call(OWN.tok, 'POST', `/queue-owner/queues/${q1.queue_id}/resume`, {});
    await call(ADMIN, 'POST', `/admin/truck-queues/queues/${q1.queue_id}/pause`, { note: 'ตรวจสอบข้อร้องเรียน' });
    assert.equal((await call(OWN.tok, 'POST', `/queue-owner/queues/${q1.queue_id}/resume`, {}, 409)).error, 'paused_by_platform');
    await call(ADMIN, 'POST', `/admin/truck-queues/queues/${q1.queue_id}/resume`, {});
    const ownV = await vehicle(OWN, `76-${num}`);
    const self = (await call(OWN.tok, 'POST', `/logistics/queues/${q1.queue_id}/apply`, { vehicle_ids: [ownV.carrier_vehicle_id] }, 201)).results[0];
    assert.equal(self.status, 'active');
    const cq = await call(COOP.tok, 'POST', '/queue-owner/queues', Q('คิวสหกรณ์', { queue_type: 'coop', require_verified: true }), 201);
    await call(ADMIN, 'POST', `/admin/truck-queues/queues/${cq.queue_id}/approve`, {});
    assert.equal((await call(T1.tok, 'POST', `/logistics/queues/${cq.queue_id}/apply`, { vehicle_ids: [v1.carrier_vehicle_id] }, 201)).results[0].error, 'vehicle_not_verified');
    await call(COOP.tok, 'POST', `/queue-owner/queues/${cq.queue_id}/close`, {});
    await call(COOP.tok, 'POST', `/queue-owner/queues/${cq.queue_id}/reopen`, {}, 404);
    await call(ADMIN, 'POST', `/admin/truck-queues/queues/${cq.queue_id}/reopen`, {});
    await call(ADMIN, 'POST', `/admin/truck-queues/queues/${cq.queue_id}/constructor`, {}, 404);
    const hist = (await call(OWN.tok, 'GET', `/queue-owner/queues/${q1.queue_id}/log`)).log;
    for (const a of ['created', 'queue_reject', 'resubmitted', 'queue_approve', 'applied', 'member_approve', 'member_suspend', 'plate_changed', 'queue_pause']) assert.ok(hist.some((x) => x.action === a), a);
    assert.ok(hist.find((x) => x.action === 'queue_approve').actor_name.includes('AgroLink'));
    assert.ok((await call(ADMIN, 'GET', `/admin/truck-queues/owners?q=${tag}`)).owners.some((o) => o.org_id === COOP.id));
    assert.equal((await call(ADMIN, 'POST', '/admin/truck-queues/queues', Q('ผิดเจ้าของ', { owner_org_id: BUYER.id }), 409)).error, 'owner_not_eligible');
  });

  await t.test('พนักงานบริษัทขนส่ง: สิทธิ์ตามบทบาท · ทำงานในนามบริษัท · ปิดบัญชีแล้วใช้ไม่ได้ทันที', async () => {
    const add = async (o, role) => {
      const nid = String(crypto.randomInt(1e12, 9e12));
      const r = await call(o.tok, 'POST', '/logistics/team', { full_name: `พนักงาน ${role}`, national_id: nid, role_code: role }, 201);
      assert.match(r.login_code, /^oidc\|staff-/);
      await call(o.tok, 'POST', '/logistics/team', { full_name: 'คนเดิม', national_id: nid, role_code: role }, 409);
      return { id: r.member_id, tok: jwt.sign({ subjectType: 'organization_member', subjectId: r.member_id }, JWT_SECRET), code: r.login_code };
    };
    assert.equal((await call(T1.tok, 'POST', '/logistics/team', { full_name: 'ทดสอบ', national_id: '1234567890123', role_code: 'coop.admin' }, 400)).error, 'invalid_role_code');
    await call(COOP.tok, 'GET', '/logistics/team');   // ช่วง 6: สหกรณ์ที่ยืนยันแล้วเพิ่มเจ้าหน้าที่ศูนย์/ผู้ดูแลคิวได้
    const fleet = await add(T1, 'logistics.fleet'); const viewer = await add(T1, 'logistics.viewer'); const qm = await add(OWN, 'logistics.queue');
    const login = await call(null, 'POST', '/auth/login', { external_subject_claim: fleet.code });
    assert.ok(login.access_token || login.status || login.next, 'ใช้รหัสพนักงานที่หน้าเข้าสู่ระบบเดิมได้');
    const who = await call(fleet.tok, 'GET', '/logistics/whoami');
    assert.deepEqual([who.org_id, who.staff.role_code], [T1.id, 'logistics.fleet']);
    assert.equal((await call(T1.tok, 'GET', '/logistics/whoami')).staff, null);
    // ผู้จัดการรถ: เห็นรถของบริษัท เปิด/ปิดคิวได้ · ไม่เห็นบริษัทอื่น · รับงาน/การเงิน/ทีม ไม่ได้
    assert.ok((await call(fleet.tok, 'GET', '/logistics/vehicles')).every((v) => v.carrier_vehicle_id !== t2v.carrier_vehicle_id));
    await call(fleet.tok, 'POST', `/logistics/queues/members/${five[0].member_id}/availability`, { accepting: false });
    const l = (await db.query('SELECT actor FROM logistics.truck_queue_log WHERE member_id = $1 ORDER BY log_id DESC LIMIT 1', [five[0].member_id])).rows[0];
    assert.equal(l.actor, `staff:${fleet.id}`, 'ประวัติระบุพนักงานรายคน');
    for (const [m, p] of [['POST', `/transport-network/carrier/jobs/${crypto.randomUUID()}/accept`], ['GET', '/transport-network/carrier/fees'], ['GET', '/logistics/team'], ['GET', '/procurement/transport-fees/mine'], ['POST', '/queue-owner/queues'], ['PUT', '/logistics/service-area']]) {
      assert.equal((await call(fleet.tok, m, p, m === 'GET' ? undefined : {}, 403)).error, 'staff_permission_denied', p);
    }
    await call(fleet.tok, 'GET', '/transport-network/carrier/jobs');
    await call(fleet.tok, 'POST', '/storage/upload', {}, 400);
    // ผู้ดูอย่างเดียว
    await call(viewer.tok, 'GET', '/logistics/queues/mine');
    await call(viewer.tok, 'POST', `/logistics/queues/members/${five[0].member_id}/availability`, { accepting: true }, 403);
    await call(viewer.tok, 'POST', '/storage/upload', {}, 403);
    // ผู้ดูแลคิว: จัดการสมาชิกได้ เปิดคิวใหม่/ปิดถาวรไม่ได้
    const qs = await call(qm.tok, 'GET', '/queue-owner/queues');
    assert.equal(qs.can_create, false);
    await call(qm.tok, 'POST', `/queue-owner/queues/${q1.queue_id}/pause`, {});
    await call(qm.tok, 'POST', `/queue-owner/queues/${q1.queue_id}/resume`, {});
    await call(qm.tok, 'POST', `/queue-owner/queues/${q1.queue_id}/close`, {}, 403);
    await call(qm.tok, 'POST', '/queue-owner/queues', Q('x'), 403);
    // เปลี่ยนบทบาท + ปิดบัญชี
    await call(T2.tok, 'POST', `/logistics/team/${viewer.id}/role`, { role_code: 'logistics.fleet' }, 404);
    await call(T1.tok, 'POST', `/logistics/team/${viewer.id}/role`, { role_code: 'logistics.fleet' });
    await call(viewer.tok, 'POST', `/logistics/queues/members/${five[0].member_id}/availability`, { accepting: true });
    await call(T1.tok, 'POST', `/logistics/team/${viewer.id}/deactivate`, {});
    assert.equal((await call(viewer.tok, 'GET', '/logistics/vehicles', undefined, 403)).error, 'staff_member_inactive');
    assert.equal((await call(T1.tok, 'GET', '/logistics/team')).team.length, 2);
    // พอร์ทัลที่เข้าได้ตอนเข้าสู่ระบบ
    assert.ok((await call(fleet.tok, 'GET', '/auth/my-portals')).portals.some((p) => p.key === 'logistics'));
  });
});
