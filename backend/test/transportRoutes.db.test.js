/*
 * ระบบขนส่งรวม ช่วง 3 (db/grant_logistics_route_lg3.sql · routes/transportRoutes.js · lib/routePlan.js) — real HTTP API + real PostgreSQL
 * เกณฑ์: M3 (สร้างเส้นทางประจำ) · M4 (รถหลัก รถประจำเพิ่ม รถสำรอง) + ตาราง ความจุ การจองกำลังรถ · รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const RP = require('../src/lib/routePlan');
const LS = require('../src/lib/logisticsStaff');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);

test('ตารางทับกัน: วัน เวลา ข้ามคืน ข้ามสัปดาห์ และช่วงวันที่', () => {
  const s = (days, a, d, b, arrive_day = 0, x = {}) => ({ schedule: { days, pickup_time: a, depart_time: d, arrive_time: b, arrive_day, ...x }, days: [0, 1, 2, 3, 4, 5, 6] });
  const hit = (a, b) => { assert.equal(RP.clashes(a, b), RP.clashes(b, a)); return RP.clashes(a, b); };
  assert.equal(hit(s([1], '05:00', '06:00', '09:00'), s([1], '08:00', '09:00', '12:00')), true);
  assert.equal(hit(s([1], '05:00', '06:00', '09:00'), s([1], '10:00', '11:00', '12:00')), false, 'ชิดกันพอดีหลังรวมเวลาลงสินค้า = ไม่ทับ');
  assert.equal(hit(s([1], '05:00', '06:00', '09:00'), s([1], '09:30', '11:00', '12:00')), true, 'ทับช่วงลงสินค้า');
  assert.equal(hit(s([1], '05:00', '06:00', '09:00'), s([2], '05:00', '06:00', '09:00')), false);
  assert.equal(hit(s([1], '20:00', '21:00', '06:00', 1), s([2], '05:00', '06:00', '09:00')), true, 'ข้ามคืน');
  assert.equal(hit(s([6], '20:00', '21:00', '06:00', 1), s([0], '05:00', '06:00', '09:00')), true, 'ข้ามสัปดาห์');
  assert.equal(RP.clashes({ ...s([1, 2], '05:00', '06:00', '09:00'), days: [1] }, { ...s([1, 2], '05:00', '06:00', '09:00'), days: [2] }), false, 'รถวิ่งคนละวัน');
  assert.equal(RP.clashes({ ...s([1], '05:00', '06:00', '09:00'), until: '2026-01-31' }, { ...s([1], '05:00', '06:00', '09:00'), from: '2026-02-01' }), false, 'คนละช่วงวันที่');
});

test('สิทธิ์พนักงานกับเส้นทางประจำ', () => {
  assert.ok(LS.allowed('logistics.fleet', 'POST', '/logistics/routes/reservations/respond'));
  assert.equal(LS.allowed('logistics.fleet', 'POST', '/route-owner/routes'), false);
  assert.ok(LS.allowed('logistics.queue', 'POST', '/route-owner/routes/x/request-upcoming'));
  for (const p of ['/route-owner/routes', '/route-owner/routes/x/close']) assert.equal(LS.allowed('logistics.queue', 'POST', p), false);
  assert.ok(LS.allowed('logistics.viewer', 'GET', '/logistics/routes/schedule'));
  assert.equal(LS.allowed('logistics.viewer', 'POST', '/logistics/routes/reservations/respond'), false);
});

test('ระบบขนส่งรวม ช่วง 3: เส้นทางประจำ · รถหลัก/เพิ่ม/สำรอง · ตารางรอบ · จองกำลังรถ', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `rt-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `rt-${port}`), OSRM_URL: '' },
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
  const num = 1000 + crypto.randomInt(8000);
  async function org(type, name, { verified = true } = {}) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, $5, 'TH-40')`,
      [id, type, `${name} ${tag}`, `R${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), verified ? 'Verified' : 'Pending']);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, type, verified ? 'Verified' : 'Pending']);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const T1 = await org('Logistics', 'ขนส่งหนึ่ง'); const T2 = await org('Logistics', 'ขนส่งสอง'); const COOP = await org('Cooperative', 'สหกรณ์ดูแลเส้นทาง'); const BUYER = await org('Buyer', 'ผู้ซื้อ');
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const vehicle = (o, plate, extra = {}) => call(o.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: plate, plate_province: 'ปทุมธานี', wheel_class: '10w', capacity_ton: 15, ...extra }, 201);
  const [a1, a2, a3] = [await vehicle(T1, `60-${num}`), await vehicle(T1, `61-${num}`), await vehicle(T1, `62-${num}`)]; const b1 = await vehicle(T2, `63-${num}`); const small = await vehicle(T2, `64-${num}`, { wheel_class: 'pickup' });
  const d1 = await call(T1.tok, 'POST', '/logistics/drivers', { full_name: 'นายประจำ ทาง', phone: '0811111111', license_no: `R${tag}`, license_expires_on: day(300) }, 201);
  const R = (name, extra = {}) => ({ name: `${name} ${tag}`, route_type: 'fixed', origin_name: 'ตลาดไท', origin_province: 'ปทุมธานี', dest_name: 'ตลาดกลางอยุธยา', dest_province: 'พระนครศรีอยุธยา', ...extra });
  const O = '/route-owner'; const A = '/admin/transport-routes';
  const all = [0, 1, 2, 3, 4, 5, 6];
  const rounds = (id, days = 7, tok = COOP.tok) => call(tok, 'GET', `${O}/routes/${id}/rounds?from=${day(1)}&days=${days}`).then((x) => x.rounds);
  const bookings = async (v) => (await db.query(`SELECT count(*)::int AS k FROM logistics.resource_booking WHERE resource_id = $1 AND source_kind = 'route_reservation' AND status <> 'cancelled'`, [v.carrier_vehicle_id])).rows[0].k;
  let r1; let r2;

  await t.test('M3: เส้นทาง 5 แบบ · ตรวจข้อมูล · อนุมัติ · ตารางเวลา · รอบรถเกิดเอง', async () => {
    await call(BUYER.tok, 'GET', `${O}/routes`, undefined, 403);
    for (const [bad, err] of [[{ route_type: 'x' }, 'invalid_route_type'], [{ route_type: 'corridor' }, 'stops_required'], [{ route_type: 'regional' }, 'service_area_required'], [{ dest_province: 'ดาวอังคาร' }, 'invalid_province'],
      [{ price_type: 'per_trip' }, 'invalid_price'], [{ cutoff_minutes: -1 }, 'invalid_cutoff'], [{ route_type: 'corridor', max_stops: 1, stops: [{ name: 'ก1', province: 'อ่างทอง' }, { name: 'ข2', province: 'สิงห์บุรี' }] }, 'too_many_stops']]) {
      assert.equal((await call(COOP.tok, 'POST', `${O}/routes`, R('ผิด', bad), 400)).error, err);
    }
    r1 = await call(COOP.tok, 'POST', `${O}/routes`, R('ตลาดไท–อยุธยา', { price_type: 'per_trip', price_amount: 2500, vehicle_classes: ['6w', '10w'], max_tons: 20, max_trips_per_day: 3, cutoff_minutes: 600, sla: 'ถึงก่อน 09:00' }), 201);
    assert.equal(r1.status, 'pending'); assert.match(r1.route_no, /^R-\d{4,}$/);
    await call(COOP.tok, 'POST', `${O}/routes/${r1.route_id}/approve`, {}, 404);
    await call(ADMIN, 'POST', `${A}/routes/${r1.route_id}/approve`, {});
    for (const [type, extra] of [['corridor', { stops: [{ name: 'ตลาดอ่างทอง', province: 'อ่างทอง' }] }], ['regional', { service_provinces: ['สระบุรี', 'ลพบุรี'] }], ['scheduled', {}], ['on_demand', {}]]) {
      const x = await call(ADMIN, 'POST', `${A}/routes`, R(`แบบ ${type}`, { route_type: type, ...extra }), 201);
      assert.equal(x.status, 'active'); if (type === 'on_demand') r2 = x;
    }
    // ตาราง
    const S = `${O}/routes/${r1.route_id}/schedules`; const base1 = { days: all, pickup_time: '04:00', depart_time: '05:00', arrive_time: '07:00', trucks: 2 };
    assert.equal((await call(COOP.tok, 'POST', S, { ...base1, arrive_time: '04:30' }, 400)).error, 'invalid_times');
    assert.equal((await call(COOP.tok, 'POST', S, { ...base1, days: [] }, 400)).error, 'invalid_days');
    await call(T1.tok, 'POST', S, base1, 404);
    await call(COOP.tok, 'POST', S, base1, 201);
    assert.equal((await call(COOP.tok, 'POST', S, { ...base1, pickup_time: '12:00', depart_time: '13:00', arrive_time: '15:00' }, 409)).error, 'route_daily_limit');
    assert.equal((await call(ADMIN, 'POST', `${A}/routes/${r2.route_id}/schedules`, base1, 409)).error, 'on_demand_no_schedule');
    const o = await rounds(r1.route_id);
    assert.equal(o.length, 7);
    assert.equal(new Date(o[0].pickup_at) - new Date(o[0].cutoff_at), 600 * 60e3);
    assert.equal((await rounds(r1.route_id)).length, 7, 'ไม่สร้างซ้ำ');
    assert.equal(new Date(o[0].pickup_at).toISOString(), new Date(`${day(1)}T04:00:00+07:00`).toISOString());
    const seen = (await call(T1.tok, 'GET', `/logistics/routes?province=${encodeURIComponent('พระนครศรีอยุธยา')}&q=${tag}`)).routes.find((x) => x.route_id === r1.route_id);
    assert.deepEqual([seen.price_amount, seen.sla, seen.schedules.length], [2500, 'ถึงก่อน 09:00', 1], 'ผู้ขนส่งเห็นราคา เงื่อนไข และตารางก่อนสมัคร');
    await call(T1.tok, 'GET', `${O}/routes/${r1.route_id}/rounds`, undefined, 404);
  });

  const apply = (o, route, vs, role, extra = {}, ex = 201) => call(o.tok, 'POST', `/logistics/routes/${route.route_id}/apply`, { vehicle_ids: vs.map((v) => v.carrier_vehicle_id), role, ...extra }, ex);
  const decide = (id, b, ex = 200, tok = COOP.tok) => call(tok, 'POST', `${O}/trucks/${id}/decision`, b, ex);
  const T = {};
  await t.test('M4: รถหลัก 1 รถประจำเพิ่ม 1 รถสำรอง 1 · เรียงลำดับและเปลี่ยนบทบาทได้', async () => {
    const x = await apply(T1, r1, [a1, a2], 'primary', { offer_price: 2400 });
    assert.equal(x.applied, 2); T.a1 = x.results[0].route_truck_id; T.a2 = x.results[1].route_truck_id;
    const y = await apply(T2, r1, [b1, small, a3], 'backup');
    assert.deepEqual(y.results.map((z) => z.error || z.status), ['pending', 'vehicle_class_not_allowed', 'vehicle_not_found']); T.b1 = y.results[0].route_truck_id;
    assert.equal((await apply(T1, r1, [a1], 'backup')).results[0].error, 'already_in_route');
    await decide(T.a1, { action: 'approve' }, 404, T1.tok);
    assert.deepEqual((({ role, rank }) => [role, rank])(await decide(T.a1, { action: 'approve' })), ['primary', 1]);
    assert.deepEqual((({ role, rank }) => [role, rank])(await decide(T.a2, { action: 'approve', role: 'secondary' })), ['secondary', 1]);
    await decide(T.b1, { action: 'approve' });
    const list = (await call(COOP.tok, 'GET', `${O}/routes/${r1.route_id}/trucks`)).trucks;
    assert.deepEqual(list.map((z) => [z.role, z.license_plate, z.offer_price]), [['primary', `60-${num}`, 2400], ['secondary', `61-${num}`, 2400], ['backup', `63-${num}`, null]]);
    // เปลี่ยนลำดับ: รถประจำเพิ่มขึ้นเป็นรถหลักอันดับ 1 คันเดิมอันดับ 2
    await call(COOP.tok, 'PUT', `${O}/trucks/${T.a2}`, { role: 'primary', rank: 1 }); await call(COOP.tok, 'PUT', `${O}/trucks/${T.a1}`, { role: 'primary', rank: 2 });
    assert.equal((await call(COOP.tok, 'GET', `${O}/routes/${r1.route_id}/trucks`)).trucks[0].license_plate, `61-${num}`);
    await call(COOP.tok, 'PUT', `${O}/trucks/${T.a1}`, { role: 'primary', rank: 1 }); await call(COOP.tok, 'PUT', `${O}/trucks/${T.a2}`, { role: 'secondary', rank: 1 });
    const mine = (await call(T1.tok, 'GET', '/logistics/routes/mine')).trucks; assert.equal(mine.length, 2);
  });

  await t.test('รถประจำหลายเส้นทางได้เมื่อเวลาไม่ทับ · ทับ = ห้าม (ยกเว้นรถสำรอง) · เพิ่มตารางทีหลังก็ตรวจ', async () => {
    const mk = async (name, times) => { const r = await call(ADMIN, 'POST', `${A}/routes`, R(name), 201); await call(ADMIN, 'POST', `${A}/routes/${r.route_id}/schedules`, { days: all, trucks: 1, ...times }, 201); return r; };
    const late = await mk('บ่าย', { pickup_time: '12:00', depart_time: '13:00', arrive_time: '15:00' }); const same = await mk('เช้าชน', { pickup_time: '06:00', depart_time: '06:30', arrive_time: '08:00' });
    assert.equal((await apply(T1, same, [a1], 'primary')).results[0].error, 'schedule_conflict');
    const bk = (await apply(T1, same, [a1], 'backup')).results[0]; assert.equal(bk.ok, true);
    const e = await call(ADMIN, 'POST', `${A}/trucks/${bk.route_truck_id}/decision`, { action: 'approve', role: 'primary' }, 409);
    assert.equal(e.error, 'schedule_conflict'); assert.ok(e.routes[0].startsWith(r1.route_no));
    await call(ADMIN, 'POST', `${A}/trucks/${bk.route_truck_id}/decision`, { action: 'approve' });
    const ok = (await apply(T1, late, [a1], 'primary')).results[0]; await call(ADMIN, 'POST', `${A}/trucks/${ok.route_truck_id}/decision`, { action: 'approve' });
    const c = await call(ADMIN, 'POST', `${A}/routes/${late.route_id}/schedules`, { days: [1], pickup_time: '05:00', depart_time: '06:00', arrive_time: '08:00' }, 409);
    assert.deepEqual([c.error, c.plates], ['trucks_schedule_conflict', [`60-${num}`]]);
    await call(T1.tok, 'POST', `/logistics/routes/trucks/${bk.route_truck_id}/leave`, {}); await call(T1.tok, 'POST', `/logistics/routes/trucks/${ok.route_truck_id}/leave`, {});
  });

  const sched = async (o, days = 7) => call(o.tok, 'GET', `/logistics/routes/schedule?from=${day(1)}&days=${days}`);
  const respond = (o, list, accept, extra = {}) => call(o.tok, 'POST', '/logistics/routes/reservations/respond', { ids: list, accept, ...extra });
  await t.test('จองกำลังรถล่วงหน้า: ตามลำดับสิทธิ์ · ผู้ขนส่งตอบรับแล้วล็อกปฏิทิน · ไม่รับ = คันถัดไป · ไม่เกินจำนวนรถต่อรอบ', async () => {
    const q = await call(COOP.tok, 'POST', `${O}/routes/${r1.route_id}/request-upcoming`, { days: 4 }, 201);
    const o = (await rounds(r1.route_id)).filter((x) => x.reservations.length);
    assert.equal(q.requested, o.length * 2);
    assert.ok(o.every((x) => x.reservations.map((v) => v.role).join() === 'primary,secondary'), 'รถสำรองยังไม่ถูกเรียก');
    assert.equal(await bookings(a1), 0, 'ยังไม่ตอบรับ = ยังไม่ล็อกรถ');
    const s = await sched(T1);
    assert.ok(s.reservations.every((v) => v.price_amount === 2500 && v.status === 'requested'));
    assert.ok(!JSON.stringify(await sched(T2)).includes(`60-${num}`), 'ไม่เห็นรถของบริษัทอื่น');
    const first = o[0].round_id; const of = (r, v) => s.reservations.find((x) => x.round_id === r && x.carrier_vehicle_id === v.carrier_vehicle_id).reservation_id;
    await respond(T2, [of(first, a1)], true).then((r) => assert.equal(r.results[0].error, 'reservation_not_found'));
    const ok = await respond(T1, [of(first, a1)], true, { driver_id: d1.driver_id }); assert.equal(ok.done, 1);
    assert.equal(await bookings(a1), 1);
    assert.equal((await respond(T1, [of(first, a2)], false, { note: 'รถเข้าศูนย์' })).results[0].status, 'declined');
    // รอบแรกขาด 1 คัน → เรียกรถสำรอง ไม่ถามคันที่ไม่รับซ้ำ
    const q2 = await call(COOP.tok, 'POST', `${O}/routes/${r1.route_id}/request-upcoming`, { days: 4 }, 201); assert.equal(q2.requested, 1);
    const o1 = (await rounds(r1.route_id)).find((x) => x.round_id === first);
    assert.deepEqual(o1.reservations.filter((v) => v.status !== 'declined').map((v) => [v.role, v.status]), [['primary', 'reserved'], ['backup', 'requested']]);
    assert.equal((await call(COOP.tok, 'POST', `${O}/rounds/${first}/request`, { route_truck_ids: [T.a2] }, 409)).error, 'round_full');
    // ล็อกแล้ว: รับงานอื่นเวลาเดียวกันไม่ได้
    const c = await call(T1.tok, 'POST', '/logistics/fleet/blocks', { vehicle_id: a1.carrier_vehicle_id, start_at: o1.pickup_at, end_at: o1.arrive_at, reason: 'ซ่อม' }, 409);
    assert.equal(c.conflicts[0].source_kind, 'route_reservation');
    // รถไม่ว่างตอนกดตอบรับ → บอกเหตุผล
    const second = o[1]; await call(T1.tok, 'POST', '/logistics/fleet/blocks', { vehicle_id: a2.carrier_vehicle_id, start_at: second.pickup_at, end_at: second.arrive_at, reason: 'ซ่อม' }, 201);
    const mix = await respond(T1, [of(second.round_id, a1), of(second.round_id, a2)], true);
    assert.deepEqual(mix.results.map((x) => x.status || x.error), ['reserved', 'time_conflict']);
    const cand = await call(COOP.tok, 'GET', `${O}/rounds/${second.round_id}/candidates`);
    assert.equal(cand.trucks.find((x) => x.license_plate === `61-${num}`).reason, 'in_round');
    assert.equal((await call(COOP.tok, 'PUT', `${O}/rounds/${second.round_id}`, { trucks: 1 }, 409)).error, 'trucks_below_reserved');
    assert.equal((await call(COOP.tok, 'PUT', `${O}/rounds/${second.round_id}`, { trucks: 2, forecast_tons: 99 }, 409)).error, 'route_over_capacity');
    await call(COOP.tok, 'PUT', `${O}/rounds/${second.round_id}`, { trucks: 2, forecast_tons: 18, note: 'ผักเยอะ' });
    assert.equal((await sched(T1)).rounds.find((x) => x.round_id === second.round_id).forecast_tons, 18, 'ผู้ขนส่งเห็นปริมาณคาดการณ์');
  });

  await t.test('คืนกำลังรถ: ไม่ตอบ = หมดอายุ · ถึงเวลาตัดรอบไม่มีงาน = คืนรถ · ยืนยันมีงาน = ไม่คืน · ยกเลิก/พักเส้นทาง = คืน', async () => {
    const res = (await db.query(`SELECT v.*, o.pickup_at FROM logistics.route_reservation v JOIN logistics.route_round o USING (round_id) WHERE o.route_id = $1 AND v.org_id = $2 ORDER BY o.pickup_at, v.created_at`, [r1.route_id, T1.id])).rows;
    const held = res.filter((v) => v.status === 'reserved'); assert.equal(held.length, 2);
    await call(COOP.tok, 'POST', `${O}/reservations/${held[0].reservation_id}/confirm`, {});
    await db.query(`UPDATE logistics.route_reservation SET release_at = now() - interval '1 minute' WHERE reservation_id = ANY($1::uuid[])`, [held.map((v) => v.reservation_id)]);
    const wait = res.find((v) => v.status === 'requested'); await db.query(`UPDATE logistics.route_reservation SET respond_by = now() - interval '1 minute' WHERE reservation_id = $1`, [wait.reservation_id]);
    // ไม่ต้องรองานตั้งเวลา: ตอนตรวจเวลาชน ระบบคืนรถที่ครบกำหนดก่อน
    const st = async (id) => (await db.query('SELECT status FROM logistics.route_reservation WHERE reservation_id = $1', [id])).rows[0].status;
    await sched(T1);
    assert.deepEqual([await st(held[0].reservation_id), await st(held[1].reservation_id), await st(wait.reservation_id)], ['confirmed', 'released', 'expired']);
    assert.equal(await bookings(a1), 1);
    assert.equal((await respond(T1, [wait.reservation_id], true)).results[0].error, 'reservation_not_open');
    await call(T1.tok, 'POST', `/logistics/routes/reservations/${held[0].reservation_id}/cancel`, {}, 400);
    await call(T1.tok, 'POST', `/logistics/routes/reservations/${held[0].reservation_id}/cancel`, { note: 'รถเสีย' });
    assert.equal(await bookings(a1), 0);
    const p = await call(COOP.tok, 'POST', `${O}/routes/${r1.route_id}/pause`, {}); assert.ok(p.cancelled_reservations > 0);
    assert.equal((await call(COOP.tok, 'POST', `${O}/routes/${r1.route_id}/request-upcoming`, { days: 4 }, 409)).error, 'route_not_active');
    assert.equal((await apply(T2, r1, [b1], 'backup', {}, 409)).error, 'route_paused');
    await call(COOP.tok, 'POST', `${O}/routes/${r1.route_id}/resume`, {});
  });

  await t.test('ใช้รถที่จองไว้กับงานเรียกรถจริง: ตรวจเส้นทาง รถ และน้ำหนักรวมของรอบ', async () => {
    const extra = await call(COOP.tok, 'POST', `${O}/routes/${r1.route_id}/rounds`, { service_date: day(9), pickup_time: '10:00', depart_time: '11:00', arrive_time: '13:00', trucks: 1 }, 201);
    await call(COOP.tok, 'PUT', `${O}/rounds/${extra.round_id}`, { trucks: 1 });
    await call(COOP.tok, 'POST', `${O}/rounds/${extra.round_id}/request`, { route_truck_ids: [T.a1] }, 201);
    const v = (await sched(T1, 14)).reservations.find((x) => x.round_id === extra.round_id); await respond(T1, [v.reservation_id], true);
    const job = async (dest, tons) => (await db.query(`INSERT INTO procurement.transport_job (job_no, requester_type, requester_org_id, cargo_type, cargo_desc, weight_tons, vehicle_class, origin_address, origin_province, origin_lat, origin_lng, origin_contact_name, origin_contact_phone, dest_address, dest_province, dest_lat, dest_lng, receiver_name, receiver_phone, pickup_date, payer, payment_method, pricing_mode, distance_km, duration_min, distance_source, quote, system_price, status, carrier_org_id, agreed_price, fee_percent, fee_amount, assigned_at, track_token)
      VALUES ($1,'organization',$2,'other','ผัก',$3,'10w','ตลาดไท','ปทุมธานี',14.1,100.6,'ผู้ส่ง','0811111111','ตลาด',$4,14.3,100.5,'ผู้รับ','0822222222',$5,'requester','transfer','fixed',60,70,'estimate','{}',2500,'assigned',$6,2500,5,125,now(),$7) RETURNING job_id`,
    [`TJ-${tag}-${crypto.randomBytes(2).toString('hex')}`, BUYER.id, tons, dest, day(9), T1.id, crypto.randomBytes(24).toString('base64url')])).rows[0].job_id;
    const assign = (id, body, ex) => call(T1.tok, 'POST', `/transport-network/carrier/jobs/${id}/assign`, { carrier_vehicle_id: a1.carrier_vehicle_id, driver_id: d1.driver_id, plan_start_at: `${day(9)}T10:30:00+07:00`, plan_end_at: `${day(9)}T13:30:00+07:00`, ...body }, ex);
    const good = await job('พระนครศรีอยุธยา', 12); const heavy = await job('พระนครศรีอยุธยา', 25); const far = await job('เชียงใหม่', 5);
    const c = await assign(good, {}, 409); assert.equal(c.error, 'time_conflict'); assert.equal(c.conflicts[0].source_id, v.reservation_id);
    const use = { use_reservation_id: v.reservation_id };
    assert.equal((await assign(far, use, 409)).error, 'reservation_route_mismatch');
    assert.equal((await assign(heavy, use, 409)).error, 'route_over_capacity');
    assert.equal((await assign(good, { ...use, carrier_vehicle_id: a2.carrier_vehicle_id }, 409)).error, 'reservation_vehicle_mismatch');
    assert.equal(await bookings(a1), 1, 'ใช้ไม่สำเร็จ = การจองเดิมอยู่ครบ');
    await assign(good, use, 200); await assign(good, use, 200);
    assert.equal(await bookings(a1), 0);
    const o = (await rounds(r1.route_id, 14)).find((x) => x.round_id === extra.round_id); assert.deepEqual([o.reservations[0].status, o.reservations[0].work_tons], ['used', 12]);
    assert.equal((await call(COOP.tok, 'POST', `${O}/rounds/${extra.round_id}/cancel`, { note: 'x' }, 409)).error, 'round_has_work');
  });

  await t.test('อนุมัติ/ขอรถพร้อมกันไม่เกินจำนวน · เลิกตาราง · เปลี่ยนทะเบียน · ประวัติ', async () => {
    const o = (await rounds(r1.route_id)).find((x) => x.status === 'open' && !x.past_cutoff && x.reservations.every((v) => !['requested', 'reserved', 'confirmed', 'used'].includes(v.status)));
    await call(COOP.tok, 'PUT', `${O}/rounds/${o.round_id}`, { trucks: 1 });
    const hit = await Promise.all([T.a1, T.b1].map((id) => fetch(`${base}${O}/rounds/${o.round_id}/request`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${COOP.tok}` }, body: JSON.stringify({ route_truck_ids: [id] }) }).then((x) => x.status)));
    assert.deepEqual(hit.sort(), [201, 409]);
    const s = (await call(COOP.tok, 'GET', `${O}/routes`)).routes.find((x) => x.route_id === r1.route_id);
    assert.equal(s.primaries, 1); assert.ok(s.rounds >= 5);
    const end = await call(COOP.tok, 'POST', `${O}/schedules/${s.schedules[0].schedule_id}/end`, {}); assert.equal(end.cancelled_reservations, 1);
    assert.equal((await rounds(r1.route_id)).filter((x) => x.status === 'open').length, 0);
    await call(T1.tok, 'PUT', `/logistics/vehicles/${a1.carrier_vehicle_id}`, { vehicle_type: 'Truck', license_plate: `69-${num}`, plate_province: 'ปทุมธานี', wheel_class: '10w', capacity_ton: 15 });
    assert.equal((await call(T1.tok, 'GET', '/logistics/routes/mine')).trucks.find((x) => x.route_truck_id === T.a1).status, 'pending');
    const acts = (await call(COOP.tok, 'GET', `${O}/routes/${r1.route_id}/log`)).log.map((x) => x.action);
    for (const a of ['created', 'route_approve', 'truck_applied', 'truck_approve', 'schedule_added', 'reservation_requested', 'reservation_accepted', 'reservation_declined', 'reservation_released', 'reservation_expired', 'reservation_used', 'schedule_ended', 'plate_changed']) assert.ok(acts.includes(a), a);
    await call(ADMIN, 'POST', `${A}/routes/${r1.route_id}/constructor`, {}, 404);
  });
});
