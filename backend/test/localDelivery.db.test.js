/*
 * เรียกรถในพื้นที่ ช่วง 2 (grant_transport_local_ut2.sql): ราคา หารถใกล้จุดรับ รับงาน รหัสรับของ จองล่วงหน้า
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
const DP = require('../src/lib/dispatch');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);


test('เรียกรถในพื้นที่ ช่วง 2', { skip: SKIP }, async (t) => {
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
  const road = { km: 20 }; const osrm = http.createServer((q, s) => { if (road.km === null) { s.writeHead(500); s.end(); return; } const p = q.url.split('?')[0].split('/').pop().split(';').map((x) => x.split(',').map(Number)); const air = LD.kmAir({ lng: p[0][0], lat: p[0][1] }, { lng: p[1][0], lat: p[1][1] }); const km = air > 12 ? road.km : air * 1.2; s.setHeader('Content-Type', 'application/json'); s.end(JSON.stringify({ code: 'Ok', routes: [{ distance: km * 1000, duration: km * 120 }] })); });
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
  t.after(async () => { const d = new Client(); await d.connect(); await d.query(`UPDATE logistics.on_demand_setting SET booking_open = false, require_road = true, offer_batch = 3, search_steps = '{5,10,20}'`); await d.query('UPDATE logistics.on_demand_province SET enabled = false'); await d.query(`UPDATE logistics.hire_rule SET open = false, required_docs = CASE WHEN wheel_class = 'pickup' THEN ARRAY['registration', 'insurance', 'transport_permit', 'driver_license', 'photo'] ELSE ARRAY['registration', 'insurance', 'driver_license', 'photo'] END WHERE wheel_class IN ('motorcycle', 'pickup')`); await d.query('UPDATE logistics.local_rate SET active = false'); await d.query('UPDATE logistics.driver_presence SET online = false, lat = NULL, lng = NULL, located_at = NULL'); await d.query(`UPDATE procurement.transport_job SET status = 'cancelled', cancel_reason = 'test', cancelled_at = now() WHERE source_type = 'local' AND status IN ('open', 'assigned')`); await d.end(); });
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
  const P = {};

  await t.test('ปิดอยู่ = เรียกไม่ได้ · เปิดได้เมื่อมีจังหวัด ประเภทรถ และอัตรา · งานเดิมไม่กระทบ', async () => {
    assert.equal((await call(C.tok, 'GET', `${L}/options`)).open, false); assert.equal((await call(C.tok, 'POST', `${L}/quote`, trip(), 409)).error, 'booking_closed');
    await db.query(`INSERT INTO logistics.on_demand_province (province_code, enabled) VALUES ('TH-92', false) ON CONFLICT (province_code) DO UPDATE SET enabled = false`); assert.equal((await set({ booking_open: true }, 409)).error, 'no_province_open');
    await call(ADMIN, 'PUT', `${O}/provinces/TH-92`, { enabled: true }); for (const k of ['motorcycle', 'pickup']) await call(ADMIN, 'PUT', `${O}/rules/${k}`, { open: true, required_docs: ['registration'], legal_ref: 'ทดสอบ 1/2569' }); // eslint-disable-line no-await-in-loop
    await db.query('UPDATE logistics.local_rate SET active = false'); assert.equal((await set({ booking_open: true }, 409)).error, 'no_rate_for_open_class');
    assert.equal((await rate({ base: '' }, 400)).field, 'base'); assert.equal((await rate({ time_from: '08:00' }, 400)).field, 'time_from'); assert.equal((await rate({ service_type: 'taxi' }, 400)).field, 'service_type');
    P.rate = (await rate({})).rates[0]; assert.deepEqual([P.rate.base, P.rate.per_km, P.rate.included_km, P.rate.wait], [30, 5, 3, 10]); await rate({ wheel_class: 'pickup', base: 150, per_km: 12, max_kg: 1000, help: 100 });
    assert.equal((await set({ offer_seconds: 5 }, 400)).field, 'offer_seconds'); assert.equal((await set({ booking_open: true })).settings.booking_open, true); await call(C.tok, 'GET', `${O}/rates`, undefined, 403);
    const o = await call(C.tok, 'GET', `${L}/options`); assert.deepEqual([o.open, o.provinces, o.classes.map((x) => x.code)], [true, ['ตรัง'], ['motorcycle', 'pickup']]);
  });

  await t.test('ราคา: สูตรตรง เฉพาะที่สุดก่อน ไม่คิดเงินจากระยะเส้นตรง · น้ำหนักเกินไม่เสนอ', async () => {
    const q = await call(C.tok, 'POST', `${L}/quote`, trip()); const m = q.classes.find((x) => x.code === 'motorcycle'); assert.deepEqual([q.route.distance_km, m.freight_price, m.base_price, m.distance_charge, m.service_type, q.recommended], [20, 115, 30, 85, 'express', 'motorcycle']);   // 30 + 17×5
    const h = await call(C.tok, 'POST', `${L}/quote`, trip({ help_load: true, weight_kg: 300, cargo_kind: 'farm' })); assert.deepEqual(h.classes.map((x) => [x.code, x.why, x.freight_price]), [['motorcycle', 'too_heavy', undefined], ['pickup', null, 454]]);   // 150 + 17×12 + 100
    assert.equal((await call(C.tok, 'POST', `${L}/quote`, trip({ weight_kg: 5000 }))).quote_id, null);
    // อัตราจังหวัด > ทุกจังหวัด · บริการ > ทุกบริการ · ของเย็นต้องมีอัตราเอง · ข้ามจังหวัด
    await rate({ province_code: 'TH-92', base: 40 }); await rate({ province_code: 'TH-92', service_type: 'interprovincial', base: 60 }); const pr = async (x) => (await call(C.tok, 'POST', `${L}/quote`, trip(x))).classes.find((k) => k.code === 'motorcycle');
    assert.equal((await pr()).freight_price, 125); assert.equal((await pr({ destination: { ...north(-18), province: 'พัทลุง' } })).freight_price, 145); assert.equal(await pr({ temp_min_c: 0, temp_max_c: 4 }), undefined);
    const at = new Date(Date.now() + 26 * 3600e3); const hh = new Date(at.getTime() + 7 * 3600e3).toISOString().slice(11, 13); const z = (n) => `${String((Number(hh) + n + 24) % 24).padStart(2, '0')}:00`; const nt = (await rate({ province_code: 'TH-92', service_type: 'express', time_from: z(-1), time_to: z(2), base: 90 })).rates.find((x) => x.base === 90);
    assert.equal((await pr({ kind: 'scheduled', pickup_at: at.toISOString() })).freight_price, 175); await call(ADMIN, 'POST', `${O}/rates/${nt.rate_id}/close`, {}); assert.equal((await call(ADMIN, 'POST', `${O}/rates/${nt.rate_id}/close`, {}, 404)).error, 'rate_not_found');
    for (const r of (await call(ADMIN, 'GET', `${O}/rates`)).rates.filter((x) => x.province_code)) await call(ADMIN, 'POST', `${O}/rates/${r.rate_id}/close`, {}); // eslint-disable-line no-await-in-loop
    road.km = null; const far = trip({ destination: { ...north(-18.5), province: 'ตรัง' } }); assert.equal((await call(C.tok, 'POST', `${L}/quote`, far, 409)).error, 'road_distance_unavailable'); await set({ require_road: false }); assert.equal((await call(C.tok, 'POST', `${L}/quote`, far)).route.source, 'estimate'); await set({ require_road: true }); road.km = 20;
    assert.equal((await call(C.tok, 'POST', `${L}/quote`, trip({ origin: { ...A, province: 'กระบี่' } }), 409)).error, 'province_closed'); assert.equal((await call(C.tok, 'POST', `${L}/quote`, trip({ kind: 'scheduled', pickup_at: new Date().toISOString() }), 400)).field, 'pickup_at');
  });

  await t.test('หารถใกล้จุดรับ: วงในก่อน เฉพาะรถที่พร้อม · ใบเสนอเดิมราคาเดิม กดซ้ำไม่ได้งานซ้ำ', async () => {
    P.a = await rider('motorcycle'); P.b = await rider('motorcycle'); P.far = await rider('motorcycle'); P.small = await rider('motorcycle', { kg: 3 }); P.off = await rider('motorcycle'); P.old = await rider('motorcycle'); P.pick = await rider('pickup', { kg: 1000 });
    await P.a.on(1); await P.b.on(4); await P.far.on(9); await P.small.on(0.5); await P.pick.on(1); await P.old.on(1); await db.query(`UPDATE logistics.driver_presence SET located_at = now() - interval '30 minutes' WHERE carrier_vehicle_id = $1`, [P.old.v]);
    const q = await call(C.tok, 'POST', `${L}/quote`, trip()); const m = q.classes.find((x) => x.code === 'motorcycle'); assert.equal(m.nearby, 4); assert.ok(m.eta_min >= 1);
    const nr = await rate({ base: 500, replaces: P.rate.rate_id }); P.rate = nr.rates.find((x) => x.base === 500); assert.equal(nr.history[0].base, 30);   // UT09 อัตราใหม่ไม่เปลี่ยนใบเดิม
    assert.equal((await call(X.tok, 'POST', `${L}/jobs`, info(q, 'motorcycle'), 404)).error, 'quote_not_found'); assert.equal((await call(C.tok, 'POST', `${L}/jobs`, info(q, 'car'), 400)).field, 'wheel_class'); assert.equal((await call(C.tok, 'POST', `${L}/jobs`, info(q, 'motorcycle', { accept_terms: false }), 400)).error, 'terms_required');
    const [r, again] = await Promise.all([0, 1].map(() => call(C.tok, 'POST', `${L}/jobs`, info(q, 'motorcycle', { files: [{ kind: 'photo', data: PIC }] }), 201))); assert.equal(r.job_id, again.job_id); P.job = r.job_id;
    const j = await jobOf(C, P.job); assert.deepEqual([j.system_price, j.trip.state, j.trip.radius_km, j.asking, j.status, j.files.length, j.trip.pin], [115, 'searching', 5, 2, 'open', 1, null]); await call(X.tok, 'GET', `${L}/jobs/${P.job}`, undefined, 404);   // เบาเกิน/ไกลเกิน/ตำแหน่งเก่า/ปิดอยู่ = ไม่ถูกเสนอ
    const o = await P.a.offer(); assert.deepEqual([o.price, o.fee_amount, o.net, o.trip_km, o.pickup_km, o.kind], [115, 11.5, 103.5, 20, 1.2, 'now']); assert.equal(JSON.stringify(o).includes('ทดสอบ'), false, 'ก่อนรับไม่เห็นชื่อและที่อยู่'); assert.equal(JSON.stringify(o).includes('0811111111'), false);
    for (const k of ['far', 'small', 'off', 'old', 'pick']) assert.equal((await P[k].local())?.offers.length ?? 0, 0, k); // eslint-disable-line no-await-in-loop
    assert.equal((await call(P.a.tok, 'GET', '/transport-network/carrier/jobs')).open.some((x) => x.job_id === P.job), false, 'ไม่ขึ้นกระดานงานทั่วไป'); assert.equal((await call(P.far.tok, 'POST', `/transport-network/carrier/jobs/${P.job}/accept`, {}, 409)).error, 'job_reserved'); assert.equal((await call(C.tok, 'POST', `/transport-network/jobs/${P.job}/open-bidding`, {}, 409)).error, 'local_job');
  });

  await t.test('กดรับพร้อมกันได้คนเดียว · เห็นที่อยู่หลังรับ · รหัสรับของ · รายได้และค่าธรรมเนียม', async () => {
    const [x, y] = [await P.a.offer(), await P.b.offer()]; assert.equal((await dw(P.b.k, 'POST', `/local/offers/${x.offer_id}/accept`, {}, 404)).error, 'offer_not_found');
    const raw = (k, id) => fetch(`${base}/driver-work/local/offers/${id}/accept`, { method: 'POST', headers: { 'X-Driver-Token': k, 'Content-Type': 'application/json' }, body: '{}' }).then(async (r) => [r.status, await r.json()]); const res = await Promise.all([raw(P.a.k, x.offer_id), raw(P.b.k, y.offer_id)]); assert.deepEqual(res.map((r) => r[0]).sort(), [200, 409], JSON.stringify(res));   // UT06
    const w = res[0][0] === 200 ? P.a : P.b; const o = w === P.a ? x : y; assert.equal((await dw(w.k, 'POST', `/local/offers/${o.offer_id}/accept`, {})).already, true); P.w = w;
    const j = await jobOf(C, P.job); assert.deepEqual([j.status, j.trip.state, j.agreed_price], ['assigned', 'found', 115]); assert.match(j.trip.pin, /^\d{4}$/); assert.ok(j.trip.pickup_eta_at); assert.equal(j.fee_amount, undefined);
    const mine = (await dw(w.k, 'GET', '')).works.find((k) => k.id === P.job); assert.equal(mine.origin.address, '1 ถ.ทดสอบ'); assert.deepEqual([mine.local.price, mine.local.net, mine.local.photos.length, mine.cash.amount], [115, 103.5, 1, 115]); assert.equal(JSON.stringify(mine).includes(j.trip.pin), false, 'คนขับไม่เห็นรหัส');
    assert.equal((await db.query(`SELECT count(*)::int AS k FROM logistics.resource_booking WHERE source_id = $1 AND status = 'active'`, [P.job])).rows[0].k, 2);
    // รถที่ติดงานไม่ถูกเสนองานถัดไป (งานคิวที่ยืนยันแล้วใช้ปฏิทินเดียวกัน — UT05)
    const n2 = await order(); assert.equal((await w.local()).offers.length, 0); await call(C.tok, 'POST', `/transport-network/jobs/${n2.job_id}/cancel`, { reason: 'ทดสอบ' }); assert.equal((await P.a.local()).offers.length + (await P.b.local()).offers.length, 0);
    await dw(w.k, 'POST', '/presence/ping', { ...north(0.5), accuracy_m: 9 }); assert.ok((await jobOf(C, P.job)).location, 'ลูกค้าเห็นตำแหน่งจากการเปิดรับงาน');
    for (const s of ['picked_up', 'in_transit']) assert.equal((await w.ev(P.job, 'status', { status: s })).ok, true); // eslint-disable-line no-await-in-loop
    const tr = await call(null, 'GET', `/transport-network/track/${(await jobOf(C, P.job)).track_token}`); assert.equal(tr.delivery_pin, j.trip.pin);
    assert.equal((await w.ev(P.job, 'status', { status: 'delivered' })).error, 'pin_or_photo_required'); const wrong = String((Number(j.trip.pin) + 1) % 10000).padStart(4, '0'); for (let i = 0; i < 5; i += 1) assert.equal((await w.ev(P.job, 'status', { status: 'delivered', pin: wrong })).error, 'pin_wrong'); // eslint-disable-line no-await-in-loop
    assert.equal((await w.ev(P.job, 'status', { status: 'delivered', pin: j.trip.pin })).error, 'pin_locked'); await db.query('UPDATE logistics.local_job SET pin_tries = 0 WHERE job_id = $1', [P.job]);
    assert.equal((await w.ev(P.job, 'status', { status: 'delivered', pin: j.trip.pin })).ok, true); const e = await jobOf(C, P.job); assert.deepEqual([e.status, e.trip.pod, e.trip.pin], ['delivered', 'pin', null]);
    const inc = (await w.local()).income; assert.deepEqual([inc.today_jobs, inc.today_net, inc.month_gross, inc.month_fee], [1, 103.5, 115, 11.5]); assert.equal(Number((await db.query('SELECT fee_amount FROM procurement.transport_fee_charge WHERE job_id = $1', [P.job])).rows[0].fee_amount), 11.5);
    // ค่ารอ: ตามอัตราในใบเสนอ มีหลักฐาน ลูกค้าอนุมัติเอง
    const ex = (b, code) => dw(w.k, 'POST', `/local/jobs/${P.job}/extra`, b, code); assert.equal((await ex({ code: 'waiting', minutes: 8, files: [{ kind: 'photo', data: PIC }] }, 409)).error, 'within_free_wait'); assert.equal((await ex({ code: 'waiting', minutes: 30 }, 400)).error, 'evidence_required'); assert.equal((await ex({ code: 'waiting', minutes: 41, files: [{ kind: 'photo', data: PIC }] }, 200)).amount, 30); assert.equal((await jobOf(C, P.job)).extra_waiting, 1);
  });

  await t.test('ไม่รับ/หมดเวลา → รอบถัดไป ขยายวง · ไม่มีรถ = แจ้งลูกค้า หาใหม่ได้ · ปิดรับงานไม่ได้ข้อเสนอ', async () => {
    await rate({ base: 30, replaces: P.rate.rate_id }); for (const k of ['a', 'b']) { await P[k].off(); } await P.a.on(1); await db.query(`UPDATE logistics.resource_booking SET status = 'cancelled' WHERE source_id = $1`, [P.job]); await set({ offer_batch: 1 }); // eslint-disable-line no-await-in-loop
    const r = await order(); const id = r.job_id; const a = await P.a.offer(); assert.ok(a); assert.equal((await P.far.local()).offers.length, 0); await dw(P.a.k, 'POST', `/local/offers/${a.offer_id}/decline`, { reason: 'ไกลไป' });
    let j = await jobOf(C, id); assert.deepEqual([j.trip.radius_km, j.asking], [10, 1]); assert.ok(await P.far.offer()); assert.equal((await P.a.local()).offers.length, 0);
    const late = await P.far.offer(); await nextRound(id); assert.equal((await dw(P.far.k, 'POST', `/local/offers/${late.offer_id}/accept`, {}, 409)).error, 'offer_expired'); j = await jobOf(C, id); assert.deepEqual([j.trip.state, j.asking, j.trip.radius_km], ['searching', 0, 20]);
    await P.b.on(3); await nextRound(id); j = await jobOf(C, id); assert.equal(j.asking, 1); await dw(P.b.k, 'POST', `/local/offers/${(await P.b.offer()).offer_id}/decline`, {});
    await db.query(`UPDATE logistics.local_job SET search_until = now() - interval '1 second' WHERE job_id = $1`, [id]); await nextRound(id); j = await jobOf(C, id); assert.deepEqual([j.trip.state, j.status], ['no_driver', 'open']); assert.ok((await db.query(`SELECT 1 FROM logistics.work_notice WHERE work_id = $1 AND title LIKE '%ยังไม่มีรถว่าง%'`, [id])).rowCount);
    await P.b.off(); await P.far.off(); await call(C.tok, 'POST', `${L}/jobs/${id}/retry`, { kind: 'now' }); assert.equal((await jobOf(C, id)).trip.state, 'searching'); assert.ok(await P.a.offer(), 'หาใหม่ถามคนที่เคยปฏิเสธได้'); assert.equal((await call(C.tok, 'POST', `${L}/jobs/${id}/retry`, { kind: 'now' }, 409)).error, 'still_searching');
    await P.a.off(); assert.equal((await dw(P.b.k, 'GET', '')).local.offers.length, 0); await call(C.tok, 'POST', `/transport-network/jobs/${id}/cancel`, { reason: 'เปลี่ยนใจ' }); assert.equal((await call(ADMIN, 'GET', `${O}/jobs?state=cancelled`)).rows.some((x) => x.job_id === id), true);
    // งานที่ไม่มีรถเกิน 1 วันปิดเอง
    const z = await order(); await db.query(`UPDATE logistics.local_job SET state = 'no_driver', updated_at = now() - interval '2 days' WHERE job_id = $1`, [z.job_id]); await LD.tick(db); assert.equal((await jobOf(C, z.job_id)).status, 'cancelled');
  });

  await t.test('จองล่วงหน้า: คนขับในพื้นที่กดรับได้ · ถึงเวลาระบบหารถเอง · หมดสิทธิ์กลางทางรับไม่ได้', async () => {
    const at = new Date(Date.now() + 5 * 3600e3).toISOString(); const S = { kind: 'scheduled', pickup_at: at }; const s1 = await order('motorcycle', S); assert.equal((await jobOf(C, s1.job_id)).trip.state, 'waiting'); await P.a.on(1); await P.b.on(2);
    const l = (await P.a.local()).upcoming; assert.equal(l.length, 1); assert.equal(l[0].net, 103.5); assert.equal(JSON.stringify(l).includes('ถ.ทดสอบ'), false); await dw(P.a.k, 'POST', `/local/jobs/${s1.job_id}/take`, {}); let j = await jobOf(C, s1.job_id); assert.deepEqual([j.status, j.trip.state], ['assigned', 'found']); assert.equal(new Date(j.plan_start_at).toISOString(), at);
    assert.equal((await dw(P.b.k, 'POST', `/local/jobs/${s1.job_id}/take`, {}, 409)).error, 'job_taken'); const s2 = await order('motorcycle', S); assert.equal((await dw(P.a.k, 'POST', `/local/jobs/${s2.job_id}/take`, {}, 409)).error, 'vehicle_not_eligible');   // เวลาเดียวกันชนงานแรก
    await db.query('UPDATE logistics.local_job SET search_at = now() WHERE job_id = $1', [s2.job_id]); await LD.tick(db); j = await jobOf(C, s2.job_id); assert.deepEqual([j.trip.state, j.asking], ['searching', 1]); const o = await P.b.offer();
    await db.query('UPDATE logistics.hire_check SET allowed = false WHERE carrier_vehicle_id = $1', [P.b.v]); assert.equal((await dw(P.b.k, 'POST', `/local/offers/${o.offer_id}/accept`, {}, 409)).reason, 'hire_not_allowed'); await db.query('UPDATE logistics.hire_check SET allowed = true WHERE carrier_vehicle_id = $1', [P.b.v]); await dw(P.b.k, 'POST', `/local/offers/${o.offer_id}/accept`, {});
    // รถเสียก่อนรับของ: ลูกค้าขอรถสำรอง ระบบหารถใกล้จุดรับด้วยราคาเดิม
    await P.b.ev(s2.job_id, 'incident', { code: 'breakdown', detail: 'ยางแตก' }); await P.far.on(6); const inc = (await db.query('SELECT incident_id FROM logistics.work_incident WHERE work_id = $1', [s2.job_id])).rows[0].incident_id;
    const bk = await db.query(`SELECT * FROM procurement.transport_job WHERE job_id = $1`, [s2.job_id]); await db.query('BEGIN'); await require('../src/lib/backup').request(db, bk.rows[0], { incident: { incident_id: inc, code: 'breakdown' }, role: 'requester', actor: `org:${C.id}`, body: {} }); await db.query('COMMIT'); // eslint-disable-line global-require
    const n = await P.far.offer(); assert.equal(n.price, 115); await dw(P.far.k, 'POST', `/local/offers/${n.offer_id}/accept`, {}); j = await jobOf(C, s2.job_id); assert.equal(j.vehicle.license_plate.startsWith('3ทด'), true); assert.equal((await dw(P.b.k, 'GET', '')).works.some((x) => x.id === s2.job_id), false);
  });

  await t.test('ปิดบริการแล้วระบบเดิมทำงานต่อ · งานที่ได้รถแล้วไม่สะดุด', async () => {
    await set({ booking_open: false }); assert.equal((await call(C.tok, 'POST', `${L}/quote`, trip(), 409)).error, 'booking_closed'); assert.ok((await call(C.tok, 'GET', `${L}/jobs`)).jobs.length > 3); const b = await call(ADMIN, 'GET', `${O}/jobs?state=live`); assert.ok(b.counts.running >= 2 && b.counts.done30 >= 1);
    assert.equal(DP.TIER_TH.nearby, 'รถใกล้จุดรับ'); const r = await call(ADMIN, 'GET', `${O}/rates`); assert.equal(r.road, true); assert.deepEqual([r.service_fees.small_vehicle, r.fee], [10, []]);
  });
});
