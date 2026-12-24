/*
 * ระบบขนส่งรวม ช่วง 4 (db/grant_logistics_dispatch_lg4.sql · lib/dispatch.js · routes/dispatchAdmin.js · lib/transportDemo.js) — real HTTP API + real PostgreSQL
 * เกณฑ์: O5 O7 O9 O15 · M5–M9 M15 · T02 (งานเสนอรถประจำก่อน เลื่อนลำดับเมื่อไม่ตอบ รายอื่นรับตัดหน้าไม่ได้ ข้ามลำดับต้องมีเหตุผล) · รันเฉพาะ DAIRY_DB_TEST=1
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DP = require('../src/lib/dispatch');
const NT = require('../src/lib/dispatchNotify');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);


test('จัดสรรงาน: เงื่อนไขบังคับและคะแนน (ฟังก์ชันล้วน)', () => {
  const j = { vehicle_class: '10w_reefer', weight_tons: 10, origin_lat: 14, origin_lng: 100, origin_province: 'ปทุมธานี' };
  const v = { same_world: true, status: 'active', review_status: 'verified', member: 'member', vehicle_paid: true, wheel_class: '10w', capacity_ton: 15, is_refrigerated: true, lat: null, lng: null, plate_province: 'ปทุมธานี', done: 0, asked: 0 };
  assert.equal(DP.blocked(j, {}, v), null);
  for (const [x, why] of [[{ wheel_class: '6w' }, 'class_too_small'], [{ capacity_ton: 9 }, 'over_capacity'], [{ capacity_ton: null }, 'capacity_unknown'], [{ is_refrigerated: false }, 'not_refrigerated'], [{ busy: true }, 'busy'],
    [{ insurance_expired: true }, 'insurance_expired'], [{ review_status: 'suspended' }, 'vehicle_suspended'], [{ fee_blocked: true }, 'fee_overdue'], [{ member: 'none' }, 'membership_required'], [{ same_world: false }, 'other_world'], [{ require_verified: true, review_status: 'pending' }, 'vehicle_not_verified']]) assert.equal(DP.blocked(j, {}, { ...v, ...x }), why);
  const w = { route: 30, ready: 25, distance: 20, capacity: 15, history: 10 };
  const a = DP.score(j, { route: 1 }, v, w);
  assert.ok(a.total > 0 && a.total <= 100);
  assert.ok(DP.score(j, { route: 1 }, { ...v, plate_province: 'เชียงใหม่' }, w).total < a.total, 'รถไกลกว่าได้คะแนนน้อยกว่า');
});

test('ระบบขนส่งรวม ช่วง 4: จัดสรรงานตามลำดับสิทธิ์', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `dp-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `dp-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = ''; const mine = [];
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { await db.query(`UPDATE logistics.carrier_vehicle SET status = 'inactive' WHERE org_id = ANY($1::uuid[])`, [mine]).catch(() => {}); if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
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
      [id, type, `${name} ${tag}`, `Q${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), verified ? 'Verified' : 'Pending']);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, type, verified ? 'Verified' : 'Pending']);
    mine.push(id);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }

  const FROM = 'กระบี่'; const TO = 'ชุมพร';
  const S = await org('Buyer', 'ผู้เรียกรถ'); const A = await org('Logistics', 'รถประจำ'); const B = await org('Logistics', 'รถในคิว'); const X = await org('Logistics', 'รถอิสระ'); const OWN = await org('Logistics', 'เจ้าของเส้นทาง');
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const T = '/transport-network';
  for (const k of ['trailer', '10w']) await db.query(`INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, base_price, created_by) SELECT $1, 0, 9000, 'dispatch-test' WHERE NOT EXISTS (SELECT 1 FROM procurement.freight_pricing_rule WHERE active AND vehicle_class = $1)`, [k]);
  const vehicle = (o, plate, extra = {}) => call(o.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Trailer', license_plate: plate, plate_province: FROM, wheel_class: 'trailer', capacity_ton: 30, ...extra }, 201).then((v) => ({ ...v, id: v.carrier_vehicle_id, plate }));
  const a1 = await vehicle(A, `80-${num}`); const a2 = await vehicle(A, `81-${num}`); const a3 = await vehicle(A, `82-${num}`);
  const b1 = await vehicle(B, `83-${num}`); const b2 = await vehicle(B, `84-${num}`); const bSmall = await vehicle(B, `85-${num}`, { capacity_ton: 20 });
  const x1 = await vehicle(X, `86-${num}`); const x2 = await vehicle(X, `87-${num}`);
  const drv = (o, name, no) => call(o.tok, 'POST', '/logistics/drivers', { full_name: name, phone: '0811111111', license_no: `${no}${tag}`, license_expires_on: day(400) }, 201);
  const da = await drv(A, 'นายประจำ', 'A'); const db1 = await drv(B, 'นายคิว', 'B');
  // เส้นทางประจำ: a1 หลัก · a2 เพิ่ม · a3 สำรอง
  const route = await call(OWN.tok, 'POST', '/route-owner/routes', { name: `เส้นใต้ ${tag}`, route_type: 'fixed', origin_name: 'ต้นทาง', origin_province: FROM, dest_name: 'ปลายทาง', dest_province: TO, vehicle_classes: ['trailer'], offer_minutes: 7 }, 201);
  await call(ADMIN, 'POST', `/admin/transport-routes/routes/${route.route_id}/approve`, {});
  let primaryId;
  for (const [v, role] of [[a1, 'primary'], [a2, 'secondary'], [a3, 'backup']]) {
    const r = (await call(A.tok, 'POST', `/logistics/routes/${route.route_id}/apply`, { vehicle_ids: [v.id], role }, 201)).results[0];
    primaryId = primaryId || r.route_truck_id;
    await call(OWN.tok, 'POST', `/route-owner/trucks/${r.route_truck_id}/decision`, { action: 'approve', role });
  }
  const queue = await call(OWN.tok, 'POST', '/queue-owner/queues', { name: `คิวใต้ ${tag}`, queue_type: 'general', province: FROM }, 201);
  await call(ADMIN, 'POST', `/admin/truck-queues/queues/${queue.queue_id}/approve`, {});
  const members = {};
  for (const r of (await call(B.tok, 'POST', `/logistics/queues/${queue.queue_id}/apply`, { vehicle_ids: [b1.id, b2.id, bSmall.id] }, 201)).results) { members[r.vehicle_id || r.carrier_vehicle_id] = r.member_id; await call(OWN.tok, 'POST', `/queue-owner/members/${r.member_id}/decision`, { action: 'approve' }); }

  let dayNo = 5;
  const book = (o = S, extra = {}) => { dayNo += 1; return call(o.tok, 'POST', `${T}/jobs`, { cargo_type: 'other', cargo_desc: 'สินค้าทดสอบ', weight_tons: 29, vehicle_class: 'trailer', pickup_date: day(dayNo), pickup_time_from: '08:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'fixed',
    origin: { name: 'ก', address: 'ต้นทาง 1', province: FROM, lat: 8.08, lng: 98.9, contact_name: 'ส่ง', contact_phone: '0812345678' }, destination: { name: 'ข', address: 'ปลายทาง 1', province: TO, lat: 10.49, lng: 99.18, receiver_name: 'รับ', receiver_phone: '0812345678' }, ...extra }, 201); };
  const live = async (id) => (await db.query(`SELECT o.*, v.license_plate FROM logistics.dispatch_offer o JOIN logistics.carrier_vehicle v USING (carrier_vehicle_id) WHERE o.job_id = $1 AND o.status = 'offered' ORDER BY o.score DESC, v.license_plate`, [id])).rows;
  const plates = async (id) => (await live(id)).map((o) => o.license_plate).sort();
  const expire = async (id, tok = X.tok) => { await db.query(`UPDATE logistics.dispatch_offer SET expires_at = now() - interval '1 second' WHERE job_id = $1 AND status = 'offered'`, [id]); await call(tok, 'GET', `${T}/carrier/offers`); };
  const run = async (id) => (await db.query('SELECT * FROM logistics.dispatch_run WHERE job_id = $1', [id])).rows[0];
  const acceptOffer = (o, id, body = {}, code = 200) => call(o.tok, 'POST', `${T}/carrier/offers/${id}/accept`, body, code);

  await t.test('รถหลักได้รับข้อเสนอก่อนคนเดียว · รายอื่นไม่เห็นและรับตัดหน้าไม่ได้ (T02) · ตอบรับ = ล็อกเวลารถ', async () => {
    const j = await book();
    const [o] = await live(j.job_id);
    assert.deepEqual([await plates(j.job_id), o.tier], [[a1.plate], 'route_primary']);
    assert.ok(Math.abs((o.expires_at - o.offered_at) / 60e3 - 7) < 0.1, 'ใช้เวลาตอบรับของเส้นทาง');
    assert.ok(!(await call(B.tok, 'GET', `${T}/carrier/jobs`)).open.some((k) => k.job_id === j.job_id));
    assert.equal((await call(B.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/accept`, {}, 409)).error, 'job_reserved');
    await acceptOffer(B, o.offer_id, {}, 404);
    const mineView = await call(A.tok, 'GET', `${T}/carrier/offers`);
    const v = mineView.offers.find((z) => z.offer_id === o.offer_id);
    assert.ok(v.net < v.price && v.reason.includes('รถหลัก') && mineView.drivers.length === 1);
    assert.ok(!JSON.stringify(v).includes('0812345678') && !JSON.stringify(v).includes('ต้นทาง 1'), 'ยังไม่เห็นเบอร์และที่อยู่ก่อนรับงาน');
    const seen = (await call(S.tok, 'GET', `${T}/jobs/mine`)).find((k) => k.job_id === j.job_id);
    assert.deepEqual([seen.dispatch.status, seen.dispatch.waiting, seen.dispatch.tier_th], ['offering', 1, 'รถหลักของเส้นทาง']);
    const r = await acceptOffer(A, o.offer_id, { driver_id: da.driver_id });
    assert.deepEqual([r.needs_driver, r.driver.name], [false, 'นายประจำ']);
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM logistics.resource_booking WHERE source_kind = 'transport_job' AND source_id = $1 AND status <> 'cancelled'`, [j.job_id])).rows[0].n, 2, 'จองทั้งรถและคนขับ');
    assert.deepEqual([(await run(j.job_id)).status, (await run(j.job_id)).closed_reason], ['closed', 'assigned']);
    await acceptOffer(A, o.offer_id, {}, 409);
    // สองงานเวลาเดียวกันเสนอถึงรถคันเดียว: รับงานหนึ่งแล้ว อีกงานเลื่อนลำดับทันทีโดยไม่รอหมดเวลา
    const k1 = await book(); dayNo -= 1; const k2 = await book();
    assert.deepEqual([await plates(k1.job_id), await plates(k2.job_id)], [[a1.plate], [a1.plate]]);
    await acceptOffer(A, (await live(k1.job_id))[0].offer_id, { driver_id: da.driver_id });
    assert.equal((await acceptOffer(A, (await live(k2.job_id))[0].offer_id, {}, 409)).error, 'time_conflict');
    await call(X.tok, 'GET', `${T}/carrier/offers`);
    assert.deepEqual(await plates(k2.job_id), [a2.plate, a3.plate].sort());
    // งานถัดไปเวลาเดียวกัน: รถหลักติดงาน → ข้ามไปรถประจำเพิ่ม/สำรองพร้อมบันทึกเหตุผล
    dayNo -= 1; const j2 = await book();
    assert.deepEqual(await plates(j2.job_id), [a2.plate, a3.plate].sort());
    const skip = (await db.query(`SELECT detail FROM logistics.dispatch_log WHERE job_id = $1 AND action = 'tier_skipped' AND tier = 'route_primary'`, [j2.job_id])).rows[0];
    assert.equal(skip.detail.reasons.busy, 1);
  });

  await t.test('ปฏิเสธ → เลื่อนทันที · หมดเวลา → เลื่อน รับย้อนหลังไม่ได้ · คิว → ภูมิภาค → ทั้งประเทศ', async () => {
    const j = await book(); const [o] = await live(j.job_id);
    await call(A.tok, 'POST', `${T}/carrier/offers/${o.offer_id}/decline`, { reason: 'รถเข้าศูนย์' });
    assert.deepEqual(await plates(j.job_id), [a2.plate, a3.plate].sort());
    const [late] = await live(j.job_id);
    await db.query(`UPDATE logistics.dispatch_offer SET expires_at = now() - interval '1 second' WHERE job_id = $1 AND status = 'offered'`, [j.job_id]);
    assert.equal((await acceptOffer(A, late.offer_id, {}, 409)).error, 'offer_expired');
    assert.deepEqual([(await run(j.job_id)).tier, await plates(j.job_id)], ['queue', [b1.plate, b2.plate].sort()], 'รถในคิวที่ความจุไม่พอไม่ได้รับข้อเสนอ');
    // ผู้ขนส่งปฏิเสธคันหนึ่ง อีกคันยังรอตอบ — ยังไม่เลื่อน
    const q = await live(j.job_id);
    await call(B.tok, 'POST', `${T}/carrier/offers/${q[0].offer_id}/decline`, {});
    assert.equal((await run(j.job_id)).tier, 'queue');
    await expire(j.job_id);
    assert.equal((await run(j.job_id)).tier, 'regional');
    const reg = await live(j.job_id); assert.deepEqual(reg.filter((z) => z.org_id === X.id).length, 1, 'บริษัทละหนึ่งคันต่อรอบ');
    await expire(j.job_id);
    assert.equal((await run(j.job_id)).status, 'board');
    assert.ok((await call(X.tok, 'GET', `${T}/carrier/jobs`)).open.some((k) => k.job_id === j.job_id));
    // กดพร้อมกันบนกระดาน: ได้รายเดียว
    const rs = await Promise.all([X, B].map((z) => fetch(`${base}${T}/carrier/jobs/${j.job_id}/accept`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${z.tok}` }, body: '{}' }).then((r) => r.status)));
    assert.deepEqual(rs.sort(), [200, 409]);
  });

  await t.test('รถสองคันกดรับพร้อมกันได้งานรายเดียว · ข้อเสนออื่นถูกถอน', async () => {
    const j = await book(); await expire(j.job_id); await expire(j.job_id);
    const l = await live(j.job_id); assert.equal(l.length, 2);
    const rs = await Promise.all(l.map((o) => fetch(`${base}${T}/carrier/offers/${o.offer_id}/accept`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${B.tok}` }, body: '{}' }).then((r) => r.status)));
    assert.deepEqual(rs.sort(), [200, 409]);
    assert.deepEqual((await db.query('SELECT status FROM logistics.dispatch_offer WHERE offer_id = ANY($1::uuid[]) ORDER BY 1', [l.map((o) => o.offer_id)])).rows.map((r) => r.status), ['accepted', 'withdrawn']);
    // ยังไม่มีคนขับ: รับสินค้าไม่ได้จนกว่าจะกำหนด
    const got = (await call(B.tok, 'GET', `${T}/carrier/jobs`)).mine.find((k) => k.job_id === j.job_id);
    assert.ok(got.vehicle && !got.driver);
    assert.equal((await call(B.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/status`, { status: 'picked_up' }, 409)).error, 'driver_not_assigned');
    const v = (await db.query('SELECT carrier_vehicle_id AS id FROM procurement.transport_job WHERE job_id = $1', [j.job_id])).rows[0];
    await call(B.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/assign`, { carrier_vehicle_id: v.id, driver_id: db1.driver_id });
  });

  await t.test('รถของผู้เรียกรถเองมาก่อน · องค์กรที่มีรถเรียกรถเองได้', async () => {
    const j = await book(X);
    assert.deepEqual([(await run(j.job_id)).tier, await plates(j.job_id)], ['own', [x1.plate, x2.plate].sort()]);
    await call(X.tok, 'POST', `${T}/jobs/${j.job_id}/cancel`, { reason: 'ทดสอบยกเลิก' });
    assert.deepEqual([(await live(j.job_id)).length, (await run(j.job_id)).closed_reason], [0, 'cancelled']);
  });

  await t.test('รอบที่จองล่วงหน้าของเส้นทางถูกใช้เมื่อรับงาน (ไม่ชนกันเอง)', async () => {
    dayNo += 1; const d = day(dayNo + 1);
    const round = await call(OWN.tok, 'POST', `/route-owner/routes/${route.route_id}/rounds`, { service_date: d, pickup_time: '08:00', depart_time: '09:00', arrive_time: '15:00', trucks: 1 }, 201);
    const rid = round.round_id || (round.round && round.round.round_id);
    await call(OWN.tok, 'POST', `/route-owner/rounds/${rid}/request`, { route_truck_ids: [primaryId] }, 201);
    const ids = (await db.query('SELECT reservation_id FROM logistics.route_reservation WHERE round_id = $1', [rid])).rows.map((r) => r.reservation_id);
    await call(A.tok, 'POST', '/logistics/routes/reservations/respond', { ids, accept: true });
    const res = (await db.query(`SELECT reservation_id, status FROM logistics.route_reservation WHERE round_id = $1`, [rid])).rows;
    assert.ok(res.length, 'มีการจอง');
    const j = await book(); const [o] = await live(j.job_id);
    assert.deepEqual([o.license_plate, o.reservation_id], [a1.plate, res[0].reservation_id]);
    await acceptOffer(A, o.offer_id);
    assert.equal((await db.query('SELECT status FROM logistics.route_reservation WHERE reservation_id = $1', [o.reservation_id])).rows[0].status, 'used');
  });

  await t.test('ทีมงานข้ามลำดับ: ต้องมีเหตุผล · เงื่อนไขบังคับข้ามไม่ได้ · ปฏิเสธแล้วกลับมาระดับเดิม', async () => {
    const j = await book(); const P = `/admin/dispatch/jobs/${j.job_id}`;
    await call(A.tok, 'GET', P, undefined, 403);
    const view = await call(ADMIN, 'GET', P);
    const tier = (k) => view.candidates.find((z) => z.tier === k).trucks;
    assert.equal(tier('queue').find((z) => z.license_plate === bSmall.plate).block, 'over_capacity');
    assert.equal((await call(ADMIN, 'POST', `${P}/override`, { action: 'offer', vehicle_id: x1.id, reason_code: 'emergency', reason: '' }, 400)).error, 'reason_required');
    assert.equal((await call(ADMIN, 'POST', `${P}/override`, { action: 'offer', vehicle_id: x1.id, reason_code: 'zzz', reason: 'เหตุผล' }, 400)).error, 'invalid_reason_code');
    assert.equal((await call(ADMIN, 'POST', `${P}/override`, { action: 'offer', vehicle_id: bSmall.id, reason_code: 'emergency', reason: 'ลองข้ามเงื่อนไข' }, 409)).reason, 'over_capacity');
    await call(ADMIN, 'POST', `${P}/override`, { action: 'offer', vehicle_id: x1.id, reason_code: 'perishable', reason: 'ผักเน่าเสียง่าย' });
    assert.deepEqual([await plates(j.job_id), (await run(j.job_id)).tier], [[x1.plate], 'override']);
    const [o] = await live(j.job_id);
    await call(X.tok, 'POST', `${T}/carrier/offers/${o.offer_id}/decline`, {});
    assert.equal((await run(j.job_id)).tier, 'route_support', 'รถหลักเสนอไปแล้วจึงต่อที่ระดับถัดไป');
    await call(ADMIN, 'POST', `${P}/override`, { action: 'next_tier', reason_code: 'deadline', reason: 'ใกล้เวลา' });
    assert.equal((await run(j.job_id)).tier, 'queue');
    await call(ADMIN, 'POST', `${P}/override`, { action: 'open_board', reason_code: 'no_truck', reason: 'ไม่มีรถว่าง' });
    assert.equal((await run(j.job_id)).status, 'board');
    await call(ADMIN, 'POST', `${P}/override`, { action: 'next_tier', reason_code: 'other', reason: 'ทดสอบ' }, 409);
    await call(ADMIN, 'POST', `${P}/override`, { action: 'restart', reason_code: 'other', reason: 'เริ่มใหม่' });
    assert.deepEqual(await plates(j.job_id), [a1.plate], 'เริ่มลำดับใหม่ทั้งหมด');
    const logs = (await call(ADMIN, 'GET', P)).log.filter((l) => l.action.startsWith('override'));
    assert.deepEqual(logs.map((l) => [l.action, l.detail.code]), [['override_offer', 'perishable'], ['override_next_tier', 'deadline'], ['override_open_board', 'no_truck'], ['override_restart', 'other']]);
    assert.ok(logs.every((l) => l.detail.reason && l.actor_name === 'ทีมงาน AgroLink'));
    const ov = await call(ADMIN, 'GET', '/admin/dispatch/overview');
    assert.ok(ov.jobs.some((k) => k.job_id === j.job_id && k.offers.length === 1) && ov.stats.length);
  });

  await t.test('เจ้าของคิวรับแทนได้เฉพาะรถที่ผู้ขนส่งอนุญาต · เห็นค่าขนส่งเฉพาะรถนั้น', async () => {
    const j = await book(); await expire(j.job_id); await expire(j.job_id);
    const O = `/queue-owner/queues/${queue.queue_id}/offers`;
    const at = async () => (await call(OWN.tok, 'GET', O)).offers.filter((o) => o.job_no === j.job_no && o.status === 'offered');
    assert.ok((await at()).length === 2 && (await at()).every((o) => o.price === null));
    const o1 = (await at()).find((o) => o.license_plate === b1.plate);
    assert.equal((await call(OWN.tok, 'POST', `/queue-owner/offers/${o1.offer_id}/accept`, {}, 409)).error, 'owner_accept_not_allowed');
    const mb = (await db.query('SELECT member_id FROM logistics.truck_queue_member WHERE carrier_vehicle_id = $1', [b1.id])).rows[0].member_id;
    await call(X.tok, 'POST', `/logistics/queues/members/${mb}/owner-accept`, { allowed: true }, 404);
    await call(B.tok, 'POST', `/logistics/queues/members/${mb}/owner-accept`, { allowed: true });
    assert.ok((await at()).find((o) => o.license_plate === b1.plate).price > 0);
    await call(A.tok, 'POST', `/queue-owner/offers/${o1.offer_id}/accept`, {}, 404);
    await call(OWN.tok, 'POST', `/queue-owner/offers/${o1.offer_id}/accept`, {});
    assert.equal((await db.query('SELECT carrier_org_id FROM procurement.transport_job WHERE job_id = $1', [j.job_id])).rows[0].carrier_org_id, B.id);
    assert.ok((await call(OWN.tok, 'GET', `/route-owner/routes/${route.route_id}/offers`)).offers.some((o) => o.job_no === j.job_no && o.status === 'expired'));
  });

  await t.test('พนักงานผู้รับงานและจัดรถตอบรับแทนบริษัทได้ · บทบาทอื่นรับไม่ได้', async () => {
    const nid = () => { const d = Array.from({ length: 12 }, (_, i) => (i ? crypto.randomInt(10) : 1 + crypto.randomInt(8))); return d.join('') + ((11 - (d.reduce((x, y, i) => x + y * (13 - i), 0) % 11)) % 10); };
    const st = async (role) => {
      const r = await call(A.tok, 'POST', '/logistics/team', { full_name: `พนักงาน ${role}`, national_id: nid(), role_code: role }, 201);
      return { tok: jwt.sign({ subjectType: 'organization_member', subjectId: r.member_id }, JWT_SECRET), id: r.member_id };
    };
    const disp = await st('logistics.dispatcher'); const fleet = await st('logistics.fleet');
    const j = await book(); const [o] = await live(j.job_id);
    assert.ok((await call(fleet.tok, 'GET', `${T}/carrier/offers`)).offers.some((z) => z.offer_id === o.offer_id));
    await acceptOffer(fleet, o.offer_id, {}, 403);
    await acceptOffer(disp, o.offer_id);
    assert.equal((await db.query('SELECT responded_by FROM logistics.dispatch_offer WHERE offer_id = $1', [o.offer_id])).rows[0].responded_by, `staff:${disp.id}`);
  });

  await t.test('ผู้เรียกรถเปลี่ยนเป็นเปิดเสนอราคา · งานเสนอราคาไม่ผ่านการจัดสรร', async () => {
    const j = await book();
    await call(X.tok, 'POST', `${T}/jobs/${j.job_id}/open-bidding`, {}, 404);
    await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/open-bidding`, { bid_hours: 24 });
    assert.deepEqual([(await live(j.job_id)).length, (await run(j.job_id)).status], [0, 'closed']);
    // รถประจำของพื้นที่เสนอก่อน (grant_truck_tier_tq1.sql) · ผู้เรียกรถเลือกไม่รอได้
    assert.equal((await call(X.tok, 'PUT', `${T}/carrier/jobs/${j.job_id}/bid`, { price: 9000 }, 409)).error, 'regular_first');
    await call(X.tok, 'POST', `${T}/jobs/${j.job_id}/open-all`, {}, 404);
    await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/open-all`, {});
    await call(X.tok, 'PUT', `${T}/carrier/jobs/${j.job_id}/bid`, { price: 9000 });
    const b = await book(S, { pricing_mode: 'bidding', bid_hours: 24 });
    assert.equal(await run(b.job_id), undefined);
  });

  await t.test('ตั้งค่า: รถประจำต้องมาก่อนคิวเสมอ (M5) · น้ำหนักรวม 100 · เวลาตามประเภทสินค้า', async () => {
    const s = await call(ADMIN, 'GET', '/admin/dispatch/settings');
    await call(A.tok, 'GET', '/admin/dispatch/settings', undefined, 403);
    const tiers = s.tiers.filter((z) => z.tier !== 'national'); const body = { enabled: true, tiers, profiles: s.profiles };
    const swap = [...tiers]; [swap[1], swap[3]] = [swap[3], swap[1]];
    assert.equal((await call(ADMIN, 'PUT', '/admin/dispatch/settings', { ...body, tiers: swap }, 409)).error, 'dedicated_must_be_first');
    assert.equal((await call(ADMIN, 'PUT', '/admin/dispatch/settings', { ...body, profiles: s.profiles.map((p) => ({ ...p, weights: { ...p.weights, route: 99 } })) }, 400)).error, 'weights_must_be_100');
    const back = await call(ADMIN, 'PUT', '/admin/dispatch/settings', body);
    assert.deepEqual(back.tiers.map((z) => z.tier), s.tiers.map((z) => z.tier));
  });

  await t.test('แจ้งเตือน: ไม่ได้ตั้งช่องทาง = ไม่ส่งและไม่ล้ม · ข้อความครบ', async () => {
    assert.equal(await NT.flush(db), 0);
    const m = NT.text({ job_no: 'TJ-1', origin_province: FROM, dest_province: TO, cargo_desc: 'ผัก', weight_tons: 5, plan_start_at: new Date(), license_plate: '80-1', price: 1234, expires_at: new Date() });
    assert.ok(m.includes('1,234') && m.includes('page=job-offers'));
  });

  await t.test('ข้อมูลตัวอย่าง [DEMO]: ตั้งค่าซ้ำได้ · ทุกสถานการณ์ผ่าน · ไม่ปนกับข้อมูลจริง', async () => {
    await call(A.tok, 'POST', '/admin/transport-demo/setup', {}, 403);
    let v = await call(ADMIN, 'POST', '/admin/transport-demo/setup', {}, 201);
    assert.ok(v.ready && v.trucks.length === 8);
    v = await call(ADMIN, 'POST', '/admin/transport-demo/setup', {}, 201);
    assert.equal(v.trucks.length, 8);
    assert.equal(v.trucks.find((z) => z.license_plate === 'ดม-2001').queues, 5, 'รถคันเดียวอยู่ 5 คิว (O3)');
    for (const s of [...v.scenarios, ...['dropyard', 'border', 'backhaul', 'finance'].map((k) => v.scenarios.find((z) => z.key === k))]) {   // ปลดหัว ข้ามแดน: รันซ้ำได้ (คืนหาง/ตู้ตัวอย่างก่อน)
      const r = await call(ADMIN, 'POST', `/admin/transport-demo/scenarios/${s.key}`, {}, 201);
      if (process.env.DAIRY_TEST_VERBOSE) console.log(s.key, r.log);
      assert.ok(r.log.length >= 2, s.key);
    }
    const demoIds = (await db.query(`SELECT org_id FROM procurement.demo_organization WHERE demo_key LIKE 'td\\_%'`)).rows.map((r) => r.org_id);
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM logistics.dispatch_offer o JOIN procurement.transport_job j USING (job_id) WHERE (o.org_id = ANY($1::uuid[])) <> COALESCE(j.requester_org_id = ANY($1::uuid[]), false)`, [demoIds])).rows[0].n, 0);
    assert.ok(!JSON.stringify(await call(B.tok, 'GET', '/logistics/queues')).includes('[DEMO]'));
    assert.ok(!JSON.stringify(await call(B.tok, 'GET', '/logistics/routes')).includes('[DEMO]'));
    assert.ok(!JSON.stringify(await call(B.tok, 'GET', `${T}/carrier/jobs`)).includes('[DEMO]'));
    assert.ok(!JSON.stringify((await call(ADMIN, 'GET', '/admin/dispatch/overview')).jobs).includes('[DEMO]'));
    assert.ok(JSON.stringify((await call(ADMIN, 'GET', '/admin/dispatch/overview?demo=1')).jobs).includes('[DEMO]'));
  });
});
