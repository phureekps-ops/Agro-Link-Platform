/*
 * หลายจุดส่งและรับงานตามเส้นทาง ช่วง 3 (grant_transport_route_ut3.sql)
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const LD = require('../src/lib/localDelivery');
const LR = require('../src/lib/localRoute');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);


test('หลายจุดส่งและรับงานตามเส้นทาง ช่วง 3', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `ut-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  // เซิร์ฟเวอร์ระยะทางจำลอง: road.km = ระยะที่ตอบ · null = ไม่ตอบ (ระบบต้องไม่ใช้ระยะเส้นตรงคิดเงิน)
  const road = { km: 20 }; const osrm = http.createServer((q, s) => { if (road.km === null) { s.writeHead(500); s.end(); return; } const p = q.url.split('?')[0].split('/').pop().split(';').map((x) => x.split(',').map(Number)); const air = LD.kmAir({ lng: p[0][0], lat: p[0][1] }, { lng: p[1][0], lat: p[1][1] }); const km = air * 1.2; s.setHeader('Content-Type', 'application/json'); s.end(JSON.stringify({ code: 'Ok', routes: [{ distance: km * 1000, duration: km * 120 }] })); });
  await new Promise((r) => { osrm.listen(0, '127.0.0.1', r); });
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `ut-${port}`), OSRM_URL: `http://127.0.0.1:${osrm.address().port}`, OSRM_TIMEOUT_MS: '1500' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = ''; const mine = [];
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { await db.query(`UPDATE logistics.carrier_vehicle SET status = 'inactive' WHERE org_id = ANY($1::uuid[])`, [mine]).catch(() => {}); if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); osrm.close(); await db.end(); });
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


  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET); const L = '/local-delivery'; const O = '/admin/on-demand'; const PIC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  t.after(async () => { const d = new Client(); await d.connect(); await d.query(`UPDATE logistics.on_demand_setting SET booking_open = false, require_road = true, offer_batch = 3, search_steps = '{5,10,20}'`); await d.query('UPDATE logistics.on_demand_setting SET along_open = false'); await d.query('UPDATE logistics.driver_route SET active = false, ended_at = now() WHERE active'); await d.query('UPDATE logistics.on_demand_province SET enabled = false'); await d.query(`UPDATE logistics.hire_rule SET open = false, required_docs = CASE WHEN wheel_class = 'pickup' THEN ARRAY['registration', 'insurance', 'transport_permit', 'driver_license', 'photo'] ELSE ARRAY['registration', 'insurance', 'driver_license', 'photo'] END WHERE wheel_class IN ('motorcycle', 'pickup')`); await d.query('UPDATE logistics.local_rate SET active = false'); await d.query('UPDATE logistics.driver_presence SET online = false, lat = NULL, lng = NULL, located_at = NULL'); await d.query(`UPDATE procurement.transport_job SET status = 'cancelled', cancel_reason = 'test', cancelled_at = now() WHERE source_type = 'local' AND status IN ('open', 'assigned')`); await d.end(); });
  const A = { lat: 7.4 + Math.random() * 0.3, lng: 99.5 + Math.random() * 0.2 }; const north = (km) => ({ lat: A.lat + km / 111.19, lng: A.lng }); let seq = 0;
  const dw = async (k, method, p, body, code = 200) => { const r = await fetch(`${base}/driver-work${p}`, { method, headers: { 'Content-Type': 'application/json', 'X-Driver-Token': k }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); assert.equal(r.status, code, `${method} ${p} ${JSON.stringify(j)}`); return j; };
  /** รถ+คนขับที่ผ่านตรวจและมีสิทธิรับจ้าง */
  async function rider(cls, { kg = 30, services = ['express', 'local', 'interprovincial'], cold = false, long = null } = {}) {
    seq += 1; const o = await org('Logistics', `คนขับ${seq}`); const v = crypto.randomUUID(); const d = crypto.randomUUID();
    await db.query(`INSERT INTO logistics.carrier_vehicle (carrier_vehicle_id, org_id, vehicle_type, license_plate, plate_province, capacity_ton, wheel_class, is_refrigerated, cargo_length_m, insurance_expires_on, registration_expires_on, review_status) VALUES ($1, $2, 'Other', $3, 'ตรัง', $4, $5, $6, $7, $8, $8, 'verified')`, [v, o.id, `${seq}ทด ${num}${tag.slice(0, 2)}`, kg / 1000, cls, cold, long, day(300)]);
    await db.query(`INSERT INTO logistics.carrier_driver (driver_id, org_id, full_name, phone, license_no, license_expires_on, review_status) VALUES ($1, $2, $3, '0812345678', $4, $5, 'verified')`, [d, o.id, `คนขับ${seq} ทดสอบ`, `L${tag}${seq}${num}`, day(300)]);
    await db.query(`INSERT INTO logistics.hire_check (carrier_vehicle_id, allowed, services, expires_on, checked_by) VALUES ($1, true, $2, $3, 'test')`, [v, services, day(200)]); await db.query(`UPDATE identity.organization SET region_code = 'TH-92' WHERE org_id = $1`, [o.id]);
    const k = (await call(o.tok, 'POST', `/logistics/drivers/${d}/work-link`, {}, 201)).token;
    const x = { ...o, v, d, k }; x.on = (km, radius = 20) => dw(k, 'PUT', '/presence', { online: true, vehicle_id: v, radius_km: radius, consent: true, pickup_districts: ['TH-92-01'], ...north(km) }); x.off = () => dw(k, 'PUT', '/presence', { online: false }); x.local = async () => (await dw(k, 'GET', '')).local; x.offer = async () => (await x.local()).offers[0]; x.ev = (id, kind, data) => dw(k, 'POST', '/events', { events: [{ event_id: crypto.randomUUID(), work_kind: 'transport_job', work_id: id, kind, recorded_at: new Date().toISOString(), data }] }).then((r) => r.results[0]); return x;
  }
  const trip = (x = {}) => ({ origin: { ...A, province: 'ตรัง', district_code: 'TH-92-01' }, destination: { ...north(-18), province: 'ตรัง' }, cargo_kind: 'parcel', weight_kg: 5, pieces: 2, kind: 'now', ...x });
  const info = (q, cls, x = {}) => ({ quote_id: q.quote_id, wheel_class: cls, cargo_desc: 'กล่องเอกสาร 2 กล่อง', origin: { address: '1 ถ.ทดสอบ', contact_name: 'ผู้ส่ง ทดสอบ', contact_phone: '0811111111' }, destination: { address: '2 ถ.ปลายทาง', receiver_name: 'ผู้รับ ทดสอบ', receiver_phone: '0822222222' }, payer: 'requester', payment_method: 'cash', accept_terms: true, ...x });
  const rate = (x, code = 200) => call(ADMIN, 'POST', `${O}/rates`, { wheel_class: 'motorcycle', base: 30, included_km: 3, per_km: 5, max_kg: 20, wait: 10, wait_free_min: 10, ...x }, code); const set = (b, code = 200) => call(ADMIN, 'PUT', `${O}/booking`, b, code);
  const jobOf = async (me, id) => (await call(me.tok, 'GET', `${L}/jobs/${id}`)).job; const C = await org('Buyer', 'ร้านค้า'); const X = await org('Buyer', 'คนอื่น');
  const order = async (cls = 'motorcycle', x = {}, y = {}) => { const q = await call(C.tok, 'POST', `${L}/quote`, trip(x)); return call(C.tok, 'POST', `${L}/jobs`, info(q, cls, y), 201); };
  const nextRound = async (id) => { await db.query(`UPDATE logistics.dispatch_offer SET expires_at = now() - interval '1 second' WHERE job_id = $1 AND status = 'offered'`, [id]); await db.query(`UPDATE logistics.dispatch_run SET updated_at = now() - interval '1 minute' WHERE job_id = $1`, [id]); };

  const P = {}; const route = (r, km, x = {}, code = 200) => dw(r.k, 'PUT', '/local/route', { label: 'บ้าน', ...north(km), max_detour_km: 5, ...x }, code); const live = async (id) => (await db.query('SELECT status FROM procurement.transport_job WHERE job_id = $1', [id])).rows[0].status;
  const go = async (r, id, ...s) => { for (const x of s) assert.equal((await r.ev(id, 'status', typeof x === 'string' ? { status: x } : x)).ok, true, JSON.stringify(x)); }; // eslint-disable-line no-await-in-loop
  /** งานจากจุด a ไป b (กม. ทางเหนือของจุดอ้างอิง) */
  const from = (a, b, x = {}, y = {}, cls = 'motorcycle') => order(cls, { origin: { ...north(a), province: 'ตรัง', district_code: 'TH-92-01' }, destination: { ...north(b), province: 'ตรัง' }, ...x }, y);

  await t.test('แทรกจุด (ฟังก์ชันล้วน): อ้อมน้อยสุด ไม่สลับงานเดิม · ตัดเมื่ออ้อมเกิน บรรทุกเกิน งานเดิมช้า ถึงไม่ทัน (UT07 UT08)', () => {
    const at = (list) => { const d = (i, j) => Math.abs(list[i] - list[j]); return { km: d, min: d }; };   // 1 กม. = 1 นาที
    const base = { drop: { kg: 5 }, start: new Date(0), onboard: 0, capacity: 20, maxDetour: 5, maxDelay: 15, handling: 2, arriveBy: null, pickBy: null, pickFrom: null };
    const solo = (p, d, x = {}) => LR.insert({ ...base, nodes: [], idx: { cur: 0, nodes: [], pick: 1, drop: 2, dest: 3 }, ...at([0, p, d, 30]), ...x });
    const a = solo(5, 20); assert.deepEqual([a.ok, a.extra_km, a.pick_at.getTime() / 60e3, a.finish_at.getTime() / 60e3], [true, 0, 5, 24]); assert.equal(solo(20, 5).why, 'over_detour'); assert.equal(solo(20, 5, { maxDetour: 30 }).extra_km, 30); assert.equal(solo(5, 20, { drop: { kg: 21 } }).why, 'over_capacity'); assert.equal(solo(5, 20, { arriveBy: new Date(33 * 60e3) }).why, 'late_arrival'); assert.equal(solo(5, 20, { arriveBy: new Date(34 * 60e3) }).ok, true); assert.equal(solo(10, 20, { pickBy: new Date(9 * 60e3) }).why, 'late_pickup');
    // มีของอยู่ 15 กก. ต้องส่งที่ 10: รับเพิ่ม 5 ได้ รับเพิ่ม 8 ต้องรอส่งของเดิมก่อน
    const two = (p, d, x = {}) => LR.insert({ ...base, onboard: 15, nodes: [{ kg: -15, drop: true }], idx: { cur: 0, nodes: [1], pick: 2, drop: 3, dest: 4 }, ...at([0, 10, p, d, 30]), ...x });
    assert.deepEqual(two(4, 20).seq, ['pick', 0, 'drop']); assert.deepEqual(two(10, 20, { drop: { kg: 8 } }).seq, [0, 'pick', 'drop']); assert.equal(two(4, 20, { drop: { kg: 8 } }).why, 'over_capacity'); assert.equal(two(4, 20, { maxDelay: 1 }).ok, false); assert.deepEqual(two(4, 20, { maxDelay: 1, maxDetour: 20 }).seq, [0, 'pick', 'drop']);
  });

  await t.test('หลายจุดส่ง: เรียงจุดให้สั้น คิดค่าจุดเพิ่ม · รหัสแยกรายจุด · ส่งครบทุกจุดงานจึงจบ', async () => {
    await call(ADMIN, 'PUT', `${O}/provinces/TH-92`, { enabled: true }); for (const k of ['motorcycle', 'pickup']) await call(ADMIN, 'PUT', `${O}/rules/${k}`, { open: true, required_docs: ['registration'], legal_ref: 'ทดสอบ 1/2569' }); // eslint-disable-line no-await-in-loop
    await db.query('UPDATE logistics.local_rate SET active = false'); await rate({}); await set({ booking_open: true, offer_batch: 3 }); const D = (a, kg = 2) => ({ ...north(a), province: 'ตรัง', weight_kg: kg, pieces: 1 }); const M = { destination: undefined, weight_kg: undefined, pieces: undefined, destinations: [D(-10), D(-3), D(-6)] };
    const no = await call(C.tok, 'POST', `${L}/quote`, trip(M)); assert.equal(no.classes[0].why, 'no_multi'); const r0 = (await call(ADMIN, 'GET', `${O}/rates`)).rates[0]; const r1 = (await rate({ stop: 10, replaces: r0.rate_id })).rates[0]; assert.equal(r1.stop, 10);
    const q = await call(C.tok, 'POST', `${L}/quote`, trip(M)); assert.deepEqual(q.drops, [1, 2, 0]); assert.equal(q.route.distance_km, 12); assert.equal(q.classes[0].freight_price, 95); assert.deepEqual(q.classes[0].surcharges.map((x) => [x.code, x.qty, x.amount]), [['extra_drop', 2, 20]]);   // 30 + 9×5 + 2×10
    assert.equal((await call(C.tok, 'POST', `${L}/quote`, trip({ ...M, destinations: Array(6).fill(D(-2)) }), 400)).error, 'too_many_drops'); assert.equal((await call(C.tok, 'POST', `${L}/quote`, trip({ ...M, destinations: [D(-2), { ...D(-3), weight_kg: '' }] }), 400)).field, 'destinations.1.weight_kg'); assert.equal((await call(C.tok, 'POST', `${L}/quote`, trip({ ...M, destinations: [D(-2, 15), D(-3, 15)] }))).classes[0].why, 'too_heavy');
    const to = (n) => ({ address: `บ้านเลขที่ ${n}`, receiver_name: `ผู้รับ ${n}`, receiver_phone: `08${n}2222222`, cargo_desc: `กล่อง ${n}` }); P.a = await rider('motorcycle'); await P.a.on(1);
    assert.equal((await call(C.tok, 'POST', `${L}/jobs`, info(q, 'motorcycle', { destination: undefined, destinations: [to(0), { ...to(1), receiver_phone: '1' }, to(2)] }), 400)).field, 'destinations.1.receiver_phone');
    const r = await call(C.tok, 'POST', `${L}/jobs`, info(q, 'motorcycle', { destination: undefined, destinations: [to(0), to(1), to(2)] }), 201); const o = await P.a.offer(); assert.deepEqual([o.drops, o.price, o.weight_kg], [3, 95, 6]); await dw(P.a.k, 'POST', `/local/offers/${o.offer_id}/accept`, {});
    let j = await jobOf(C, r.job_id); assert.deepEqual(j.stops.map((s) => [s.receiver_name, s.product]), [['ผู้รับ 1', 'กล่อง 1'], ['ผู้รับ 2', 'กล่อง 2'], ['ผู้รับ 0', 'กล่อง 0']]); assert.equal(j.trip.pin, null); assert.ok(j.stops.every((s) => /^\d{4}$/.test(s.pin)));
    const w = (await dw(P.a.k, 'GET', '')).works.find((x) => x.id === r.job_id); assert.equal(w.stops.length, 4); assert.equal(w.multi.on_board_tons, 0); assert.equal(j.stops.some((s) => JSON.stringify(w).includes(`"${s.pin}"`)), false);
    await go(P.a, r.job_id, 'picked_up', 'in_transit'); const [s1, s2, s3] = j.stops; assert.equal((await P.a.ev(r.job_id, 'status', { status: 'delivered', stop_id: s1.stop_id })).error, 'pin_or_photo_required'); const wrong = String((Number(s1.pin) + 1) % 10000).padStart(4, '0'); assert.equal((await P.a.ev(r.job_id, 'status', { status: 'delivered', stop_id: s1.stop_id, pin: wrong })).error, 'pin_wrong'); assert.equal((await db.query('SELECT pin_tries FROM logistics.local_stop WHERE stop_id = $1', [s1.stop_id])).rows[0].pin_tries, 1);
    const tk = await call(null, 'GET', `/transport-network/track/${s1.track_token}`); assert.equal(tk.delivery_pin, s1.pin); assert.equal((await call(null, 'GET', `/transport-network/track/${j.track_token}`)).delivery_pin, null);
    await go(P.a, r.job_id, { status: 'delivered', stop_id: s1.stop_id, pin: s1.pin }); assert.equal((await P.a.ev(r.job_id, 'proof', { stage: 'delivery', stop_id: s2.stop_id, person_name: 'ผู้รับ 2', files: [{ kind: 'photo', data: PIC }] })).ok, true); await go(P.a, r.job_id, { status: 'delivered', stop_id: s2.stop_id }); assert.equal(await live(r.job_id), 'in_transit');
    await go(P.a, r.job_id, { status: 'delivered', stop_id: s3.stop_id, pin: s3.pin }); j = await jobOf(C, r.job_id); assert.deepEqual([j.status, ...j.stops.map((s) => s.pod)], ['delivered', 'pin', 'proof', 'pin']); await P.a.off();
  });

  await t.test('บอกเส้นทาง: เปิดสวิตช์และเปิดรับงานก่อน · ได้เฉพาะงานที่อ้อมไม่เกิน แม้ไกลกว่ารัศมี · เลิกใช้แล้วกลับเป็นปกติ', async () => {
    await P.a.on(0, 5); assert.equal((await route(P.a, 30, {}, 409)).error, 'route_closed'); assert.equal((await P.a.local()).route, null); assert.equal((await set({ along_max_jobs: 9 }, 400)).field, 'along_max_jobs'); await set({ along_open: true });
    assert.equal((await route(P.a, 30, { max_detour_km: 0 }, 400)).field, 'max_detour_km'); assert.equal((await route(P.a, 30, { lat: 48 }, 400)).field, 'lat'); assert.equal((await route(P.a, 30, { arrive_by: new Date(Date.now() - 1e6) }, 400)).field, 'arrive_by'); await route(P.a, 30); const v = await P.a.local(); assert.deepEqual([v.route.active.label, v.route.active.max_detour_km, v.route.recent.length], ['บ้าน', 5, 1]);
    const near = await from(1, -4); assert.equal((await P.a.local()).offers.length, 0, 'ใกล้แต่สวนทาง'); await call(C.tok, 'POST', `/transport-network/jobs/${near.job_id}/cancel`, { reason: 'ทดสอบ' });
    const j = await from(12, 25); const o = await P.a.offer(); assert.equal(o.extra_km, 0); assert.ok(o.pickup_km > 12); await dw(P.a.k, 'POST', `/local/offers/${o.offer_id}/decline`, {}); await call(C.tok, 'POST', `/transport-network/jobs/${j.job_id}/cancel`, { reason: 'ทดสอบ' });
    await dw(P.a.k, 'DELETE', '/local/route'); const n = await from(1, -4); assert.equal((await P.a.local()).offers.length, 1); await call(C.tok, 'POST', `/transport-network/jobs/${n.job_id}/cancel`, { reason: 'ทดสอบ' });
  });

  await t.test('รับเพิ่มระหว่างทาง: ความจุที่เหลือ งานเดิมไม่ช้าเกิน ลูกค้ายอมร่วมรถ · ปฏิทินเที่ยวเดียวกันไม่ชน แต่งานนอกเที่ยวยังชน (UT05 UT08)', async () => {
    P.b = await rider('pickup', { kg: 100 }); await rate({ wheel_class: 'pickup', base: 100, per_km: 10, max_kg: 100, stop: 20 }); await P.a.off(); await P.b.on(0, 20); const G = (kg, x = {}) => ({ cargo_kind: 'goods', weight_kg: kg, ...x });
    const j1 = await from(1, 20, G(60), {}, 'pickup'); await dw(P.b.k, 'POST', `/local/offers/${(await P.b.offer()).offer_id}/accept`, {}); await go(P.b, j1.job_id, 'picked_up', 'in_transit'); await dw(P.b.k, 'POST', '/presence/ping', { ...north(2) });
    const none = await from(6, 18, G(20), {}, 'pickup'); assert.equal((await P.b.local()).offers.length, 0, 'ยังไม่บอกเส้นทาง = ไม่เสนอเพิ่ม'); await call(C.tok, 'POST', `/transport-network/jobs/${none.job_id}/cancel`, { reason: 'ทดสอบ' }); await route(P.b, 30);
    const heavy = await from(6, 18, G(50), {}, 'pickup'); assert.equal((await P.b.local()).offers.length, 0, 'ความจุเหลือ 40 กก.'); await call(C.tok, 'POST', `/transport-network/jobs/${heavy.job_id}/cancel`, { reason: 'ทดสอบ' }); const alone = await from(6, 18, G(20, { share_ok: false }), {}, 'pickup'); assert.equal((await P.b.local()).offers.length, 0, 'ลูกค้าไม่ร่วมรถ'); await call(C.tok, 'POST', `/transport-network/jobs/${alone.job_id}/cancel`, { reason: 'ทดสอบ' });
    const far = await from(6, 18, { ...G(20), origin: { lat: north(6).lat, lng: A.lng + 0.1, province: 'ตรัง', district_code: 'TH-92-01' } }, {}, 'pickup'); assert.equal((await P.b.local()).offers.length, 0, 'อ้อมเกิน'); await call(C.tok, 'POST', `/transport-network/jobs/${far.job_id}/cancel`, { reason: 'ทดสอบ' });
    const j2 = await from(6, 25, G(30), {}, 'pickup'); const o = await P.b.offer(); assert.deepEqual([o.joins, o.extra_km], [true, 0]); await dw(P.b.k, 'POST', `/local/offers/${o.offer_id}/accept`, {}); assert.equal((await jobOf(C, j2.job_id)).trip.shared, true); const j1v = await jobOf(C, j1.job_id); assert.equal(j1v.trip.shared, true); assert.ok(new Date(j1v.eta_at) - Date.now() > 40 * 60e3, 'เวลาถึงรวมจุดแวะใหม่'); assert.match((await db.query(`SELECT body FROM logistics.work_notice WHERE work_id = $1 AND title LIKE '%ไปทางเดียวกัน%'`, [j1.job_id])).rows[0].body, /ช้าลงประมาณ 15 นาที/);
    const ord = (await P.b.local()).order.map((x) => [x.job_id === j1.job_id ? 1 : 2, x.kind]); assert.deepEqual(ord, [[2, 'pickup'], [1, 'delivery'], [2, 'delivery']]);
    const k = (await db.query(`SELECT count(DISTINCT trip_key)::int AS t, count(*)::int AS n FROM logistics.resource_booking WHERE source_id = ANY($1::uuid[]) AND status = 'active'`, [[j1.job_id, j2.job_id]])).rows[0]; assert.deepEqual(k, { t: 1, n: 4 });
    const FB = require('../src/lib/fleetBooking'); assert.ok((await FB.conflicts(db, { me: P.b.id, vehicleId: P.b.v, start: new Date(), end: new Date(Date.now() + 6e5) })).length >= 2, 'งานนอกเที่ยวเห็นว่ารถไม่ว่าง'); // eslint-disable-line global-require
    const pin1 = (await jobOf(C, j1.job_id)).trip.pin; await go(P.b, j2.job_id, 'picked_up', 'in_transit'); await go(P.b, j1.job_id, { status: 'delivered', pin: pin1 }); assert.equal(await live(j2.job_id), 'in_transit'); assert.equal((await P.b.local()).order, null); await go(P.b, j2.job_id, { status: 'delivered', pin: (await jobOf(C, j2.job_id)).trip.pin }); assert.equal((await P.b.local()).income.today_jobs, 2);
  });

  await t.test('รับพร้อมกันสองงาน: งานที่สองคำนวณใหม่ก่อนรับ เกินความจุ = รับไม่ได้ · จองล่วงหน้าตามเส้นทาง · ปิดรับงาน = จบเส้นทาง', async () => {
    await P.b.off(); await P.b.on(0, 20); await route(P.b, 30); const G = (kg) => ({ cargo_kind: 'goods', weight_kg: kg }); const x = await from(3, 20, G(60), {}, 'pickup'); const y = await from(5, 22, G(60), {}, 'pickup'); const l = (await P.b.local()).offers; assert.equal(l.length, 2); await dw(P.b.k, 'POST', `/local/offers/${l.find((z) => z.job_id === x.job_id).offer_id}/accept`, {});
    const no = await dw(P.b.k, 'POST', `/local/offers/${l.find((z) => z.job_id === y.job_id).offer_id}/accept`, {}, 409); assert.deepEqual([no.error, ['over_capacity', 'over_detour'].includes(no.reason)], ['route_changed', true]); assert.equal(await live(y.job_id), 'open'); for (const z of [x, y]) await call(C.tok, 'POST', `/transport-network/jobs/${z.job_id}/cancel`, { reason: 'ทดสอบ' }); // eslint-disable-line no-await-in-loop
    const at = new Date(Date.now() + 40 * 60e3).toISOString(); const s = await from(10, 25, { ...G(10), kind: 'scheduled', pickup_at: at }, {}, 'pickup'); const s2 = await from(10, 2, { ...G(10), kind: 'scheduled', pickup_at: at }, {}, 'pickup'); const up = (await P.b.local()).upcoming; const off = (await P.b.local()).offers; assert.ok([...up, ...off].some((z) => z.job_id === s.job_id)); assert.equal([...up, ...off].some((z) => z.job_id === s2.job_id), false, 'สวนทาง');
    await P.b.off(); assert.equal((await dw(P.b.k, 'PUT', '/local/route', { label: 'บ้าน', ...north(30), max_detour_km: 5 }, 409)).error, 'offline'); await LD.tick(db); assert.equal((await db.query('SELECT 1 FROM logistics.driver_route WHERE driver_id = $1 AND active', [P.b.d])).rowCount, 0); for (const z of [s, s2]) await call(C.tok, 'POST', `/transport-network/jobs/${z.job_id}/cancel`, { reason: 'ทดสอบ' }); // eslint-disable-line no-await-in-loop
    await set({ along_open: false }); await P.a.on(0); assert.equal((await route(P.a, 30, {}, 409)).error, 'route_closed');
  });

  await t.test('ค่าธรรมเนียมงานในพื้นที่เข้าตารางส่วนแบ่งเดิม: ผู้เรียก = ฝั่งซื้อ ผู้ขนส่ง = ฝั่งขาย · ตัวอย่าง 50 บาทตรง (UT10 UT11)', async () => {
    const SP = require('../src/lib/sharePolicy'); const pct = { buyer_percent: 35, seller_percent: 20, reward_percent: 5, marketing_percent: 5 }; const f = (b, s) => { const x = SP.splitLegs({ fee: 50, pct, buyerOk: b, sellerOk: s }); return [x.hq, x.buyer, x.seller, x.reward, x.marketing]; }; // eslint-disable-line global-require
    assert.deepEqual(f(true, true), [17.5, 17.5, 10, 2.5, 2.5]); assert.deepEqual(f(false, false), [45, 0, 0, 2.5, 2.5]); const T = require('../src/lib/provincialShare').TYPES.transport_fee; // eslint-disable-line global-require
    const c = (await db.query(`SELECT f.charge_id FROM procurement.transport_fee_charge f JOIN procurement.transport_job j USING (job_id) WHERE j.driver_id = $1`, [P.b.d])).rows; assert.equal(c.length, 2); const p = (await db.query(`SELECT * FROM (${T.parties}) x(charge_id, bt, buyer, st, seller) WHERE charge_id = $1`, [c[0].charge_id])).rows[0]; assert.deepEqual([p.buyer, p.seller], [C.id, P.b.id]);
  });
});
