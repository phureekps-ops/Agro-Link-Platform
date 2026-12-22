/*
 * End-to-end: Collective Procurement ระยะ 1 ส่วน C — real HTTP API + real PostgreSQL
 * (grant_group_buy_shipment.sql ต่อจาก grant_collective_master_data.sql)
 *
 * งานตั้งเวลา: ปิดตลาดตรงเวลา + ปิดช่วงอนุมัติที่หมดเวลา (src/lib/groupBuyJobs.js)
 * ผู้ขนส่ง: ทะเบียนรถ (ขนาด/น้ำหนักรวม) + คนขับ → วางแผนเที่ยวรถ ตรวจกับจุดรับของ (ห้าม/เตือน)
 * → ออกเดินทาง → ถึง → ส่งมอบ/ส่งไม่สำเร็จ → วางแผนส่งซ้ำ → งานขนส่งส่งครบ · ผู้ขาย/ผู้ซื้อเห็นสถานะ รถ คนขับ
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

/** วัน-เวลาไทยของวันในสัปดาห์ (1 = จันทร์ … 7 = อาทิตย์) ถัดไป เวลา hh:mm → ISO */
function nextBangkok(dow, hh, mm, weeksAhead = 1) {
  const now = new Date(Date.now() + 7 * 3600e3);
  const cur = now.getUTCDay() === 0 ? 7 : now.getUTCDay();
  const add = ((dow - cur + 7) % 7) + 7 * weeksAhead;
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + add, hh - 7, mm));
  return d.toISOString();
}

test('Collective Procurement ส่วน C: งานตั้งเวลา + รถ/คนขับ/แผนเที่ยวรถ/สถานะการส่งมอบ', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const jobs = require('../src/lib/groupBuyJobs');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `sh-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `sh-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); await pool.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 400)}`);
    return json;
  }

  const tag = crypto.randomBytes(3).toString('hex');
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code)
       VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `H${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
    await db.query('SELECT partner.activate_vendor($1)', [id]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const A = await org('Cooperative', 'สหกรณ์ A');
  const B = await org('Cooperative', 'สหกรณ์ B');
  const S = await org('InputSupplier', 'ผู้ขาย');
  const L = await org('Logistics', 'ขนส่ง');
  const L2 = await org('Logistics', 'ขนส่งอื่น');
  const expire = (aid) => db.query(
    `UPDATE procurement.auction SET starts_at = LEAST(starts_at, now() - interval '2 minutes'), closes_at = now() - interval '1 minute' WHERE auction_id = $1`, [aid],
  );

  const point = await call(A.tok, 'POST', '/procurement/receiving-points', {
    name: 'โกดังหลัก', address: '99 หมู่ 4 ตำบลบ้านเป็ด อำเภอเมือง', province: 'ขอนแก่น', contact_name: 'นายโกดัง', contact_phone: '0891112222',
    receiving_days: [1, 2, 3, 4, 5, 6], open_time: '07:30', close_time: '16:30', max_vehicle: '10w', max_gross_tons: 25, unload_tons_per_day: 12,
  }, 201);

  async function round(label, qa, qb) {
    const gb = (await call(A.tok, 'POST', '/procurement/group-buys', {
      category: 'input_product', product_description: `ปุ๋ย ${label}`, target_unit: 'ตัน', min_total_qty: 1,
      closes_at: new Date(Date.now() + 864e5).toISOString(),
    }, 201)).group_buy_id;
    await call(A.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: qa, receiving_point_id: point.point_id }, 201);
    await call(B.tok, 'POST', `/procurement/group-buys/${gb}/join`, {
      requested_qty: qb, delivery_address: '12 หมู่ 1 ตำบลท่าพระ อำเภอเมือง', delivery_province: 'ขอนแก่น', contact_name: 'ผู้จัดการ B', contact_phone: '0812345678',
    }, 201);
    const { auction } = await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { lead_org_id: A.id, duration_minutes: 60, approval_hours: 24 }, 201);
    return { gb, aid: auction.auction_id };
  }

  await t.test('งานตั้งเวลา: ปิดตลาดตรงเวลา (ไม่ต้องมีใครเปิดหน้า) + ช่วงอนุมัติหมดเวลา → ผู้ไม่ตอบถือว่าไม่อนุมัติ', async () => {
    const r = await round('งานตั้งเวลา', 4, 2);
    await call(S.tok, 'POST', `/procurement/auctions/${r.aid}/bids`, { bid_price: 15000 }, 201);
    assert.equal((await jobs.runSweep()).closed >= 0, true);
    assert.equal((await db.query('SELECT status FROM procurement.auction WHERE auction_id = $1', [r.aid])).rows[0].status, 'open', 'ยังไม่ถึงเวลา ไม่ปิด');
    await expire(r.aid);
    const out = await jobs.runSweep();
    assert.ok(out.closed >= 1);
    assert.equal((await db.query('SELECT status FROM procurement.auction WHERE auction_id = $1', [r.aid])).rows[0].status, 'awarded');
    const aw = (await db.query('SELECT status FROM procurement.group_buy_award WHERE group_buy_id = $1', [r.gb])).rows[0];
    assert.equal(aw.status, 'pending_approval');
    const audit = (await db.query(`SELECT count(*)::int AS n FROM audit.access_log WHERE resource_id = $1 AND subject_type = 'platform'`, [r.aid])).rows[0].n;
    assert.ok(audit >= 1, 'บันทึก audit ว่าระบบเป็นผู้ปิด');
    await jobs.runSweep(); // รันซ้ำไม่ตัดสินซ้ำ
    assert.equal((await db.query('SELECT count(*)::int AS n FROM procurement.group_buy_award WHERE group_buy_id = $1', [r.gb])).rows[0].n, 1);

    await call(A.tok, 'POST', `/procurement/group-buys/${r.gb}/award/decision`, { decision: 'approve' });
    await db.query(`UPDATE procurement.group_buy_award SET approval_deadline = now() - interval '1 minute' WHERE group_buy_id = $1`, [r.gb]);
    assert.ok((await jobs.runSweep()).expired >= 1);
    const after = (await db.query(
      `SELECT aw.status, al.decision FROM procurement.group_buy_award aw
         JOIN procurement.group_buy_award_line al ON al.group_buy_id = aw.group_buy_id AND al.buyer_org_id = $2
        WHERE aw.group_buy_id = $1`, [r.gb, B.id],
    )).rows[0];
    assert.equal(after.status, 'seller_reconfirm');
    assert.equal(after.decision, 'expired');
  });

  let bookingId;
  let nA;
  let nB;
  await t.test('ผลประมูล → ใบส่งสินค้า → ผู้ขายเรียกใช้ผู้ขนส่งที่ตกลงไว้ → ผู้ขนส่งรับงาน', async () => {
    const r = await round('ขนส่ง', 14, 10);
    const ann = await call(L.tok, 'GET', `/procurement/group-buy-auctions/${r.aid}`);
    const offer = await call(L.tok, 'PUT', `/procurement/transport/announcements/${r.aid}/offer`, {
      origin_province: 'ระยอง', prices: ann.buyers.map((b) => ({ participant_id: b.participant_id, price: 4000 })),
    });
    await call(S.tok, 'POST', `/procurement/group-buy-auctions/${r.aid}/transport-selection`, { offer_id: offer.offer_id });
    await call(S.tok, 'POST', `/procurement/auctions/${r.aid}/bids`, { bid_price: 15500 }, 201);
    await expire(r.aid);
    await jobs.runSweep();
    const u = `/procurement/group-buys/${r.gb}/award`;
    await call(A.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(B.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(A.tok, 'POST', `${u}/confirm`, {});
    const notes = (await call(S.tok, 'GET', '/procurement/delivery-notes/mine')).filter((n) => n.group_buy_id === r.gb);
    nA = notes.find((n) => Number(n.quantity) === 14);
    nB = notes.find((n) => Number(n.quantity) === 10);
    const bk = await call(S.tok, 'POST', `/procurement/group-buys/${r.gb}/transport-booking`, { delivery_note_ids: [nA.delivery_note_id, nB.delivery_note_id] }, 201);
    bookingId = bk.booking_id;
    await call(L.tok, 'POST', `/procurement/transport/bookings/${bookingId}/status`, { status: 'accepted' });
  });

  const fleet = {};
  await t.test('ทะเบียนรถ (ขนาด/น้ำหนักรวม/ประกัน) และคนขับ (ใบขับขี่) ของผู้ขนส่ง', async () => {
    const veh = (body) => call(L.tok, 'POST', '/logistics/vehicles', body, 201);
    assert.equal((await call(L.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: '70-1', wheel_class: '12w' }, 400)).error, 'invalid_wheel_class');
    fleet.trailer = await veh({ vehicle_type: 'Trailer', license_plate: '70-1111', plate_province: 'ระยอง', capacity_ton: 30, gvw_tons: 50 });
    fleet.ten = await veh({ vehicle_type: 'Truck', license_plate: '70-2222', wheel_class: '10w', capacity_ton: 15, gvw_tons: 25, insurance_expires_on: '2020-01-01' });
    fleet.six = await veh({ vehicle_type: 'Truck', license_plate: '70-3333', capacity_ton: 12 });
    assert.equal(fleet.six.wheel_class, null);
    fleet.six = await call(L.tok, 'PUT', `/logistics/vehicles/${fleet.six.carrier_vehicle_id}`, { vehicle_type: 'Truck', license_plate: '70-3333', capacity_ton: 12, wheel_class: '6w', gvw_tons: 15 });
    assert.equal(fleet.six.wheel_class, '6w');
    assert.equal((await call(L.tok, 'POST', '/logistics/drivers', { full_name: 'นายขับ', phone: '0891', license_no: '12345678', license_expires_on: '2030-01-01' }, 400)).error, 'invalid_phone');
    fleet.driver = await call(L.tok, 'POST', '/logistics/drivers', { full_name: 'นายขับ ดี', phone: '089-111-2222', license_no: '12345678', license_class: 'ท.2', license_expires_on: '2035-01-01' }, 201);
    fleet.expired = await call(L.tok, 'POST', '/logistics/drivers', { full_name: 'นายใบขับขี่ หมดอายุ', phone: '0893334444', license_no: '87654321', license_expires_on: '2020-01-01' }, 201);
    fleet.driver2 = await call(L.tok, 'POST', '/logistics/drivers', { full_name: 'นายสอง ขับดี', phone: '0895556666', license_no: '11112222', license_expires_on: '2035-01-01' }, 201);
    assert.equal((await call(L.tok, 'GET', '/logistics/drivers')).length, 3);
    await call(L2.tok, 'PUT', `/logistics/drivers/${fleet.driver.driver_id}`, { full_name: 'x y', phone: '0891112222', license_no: '1234', license_expires_on: '2030-01-01' }, 404);
  });

  const trips = {};
  await t.test('วางแผนเที่ยวรถ: รถใหญ่/หนักเกินจุดรับของ = ห้าม · บรรทุกเกิน = ห้าม · นอกเวลารับของ = เตือน', async () => {
    const dep = nextBangkok(7, 12, 0);
    const sunEvening = nextBangkok(7, 18, 0);
    const mon = nextBangkok(1, 9, 0);
    const plan = (vehicle, driver, stops, extra = {}, expect = 201) => call(L.tok, 'POST', `/procurement/transport/bookings/${bookingId}/trips`, {
      vehicle_id: vehicle.carrier_vehicle_id, driver_id: driver.driver_id, planned_departure_at: dep, stops, ...extra,
    }, expect);
    const both = [{ delivery_note_id: nA.delivery_note_id, quantity: 14, planned_arrival_at: mon }, { delivery_note_id: nB.delivery_note_id, quantity: 10, planned_arrival_at: mon }];

    let r = await plan(fleet.trailer, fleet.driver, both, {}, 409);
    assert.equal(r.error, 'trip_check_failed');
    assert.deepEqual(r.errors.map((e) => e.code).sort(), ['vehicle_exceeds_receiving_limit', 'vehicle_over_gross_limit']);
    r = await plan(fleet.ten, fleet.driver, both, {}, 409);
    assert.deepEqual(r.errors.map((e) => e.code), ['over_vehicle_capacity']);
    r = await plan(fleet.ten, fleet.expired, both.slice(0, 1), {}, 409);
    assert.ok(r.errors.some((e) => e.code === 'driver_license_expired'));
    assert.equal((await plan(fleet.ten, fleet.driver, [{ ...both[0], quantity: 15 }], {}, 409)).error, 'over_planned_quantity');
    await call(L2.tok, 'POST', `/procurement/transport/bookings/${bookingId}/trips`, { vehicle_id: fleet.ten.carrier_vehicle_id, driver_id: fleet.driver.driver_id, planned_departure_at: dep, stops: both }, 404);

    // ตรวจก่อนบันทึก (dry_run): ถึงวันอาทิตย์ 18:00 = นอกวัน-เวลารับของ · 14 ตัน > ลงของได้ 12 ตัน/วัน · ประกันหมดอายุ
    const stopA = [{ delivery_note_id: nA.delivery_note_id, quantity: 14, planned_arrival_at: sunEvening }];
    r = await plan(fleet.ten, fleet.driver, stopA, { dry_run: true }, 200);
    assert.equal(r.dry_run, true);
    assert.deepEqual(r.warnings.map((w) => w.code).sort(), ['outside_receiving_hours', 'over_unload_capacity', 'vehicle_insurance_expired']);
    assert.equal((await call(L.tok, 'GET', '/procurement/transport/bookings')).find((b) => b.booking_id === bookingId).trips.length, 0);
    trips.a = await plan(fleet.ten, fleet.driver, stopA);
    assert.match(trips.a.trip_no, /^TRIP-\d{8}-/);
    assert.equal(trips.a.warnings.length, 3);
    // รถคันเดียวกันเวลาทับกัน → จัดไม่ได้ (LG1 ปฏิทินจองกลาง) · ผู้ซื้อ B ไม่มีจุดรับของ จึงไม่มีข้อจำกัด
    r = await plan(fleet.ten, fleet.driver2, [{ delivery_note_id: nB.delivery_note_id, quantity: 10, planned_arrival_at: mon }], { dry_run: true }, 409);
    assert.deepEqual(r.errors.map((e) => e.code), ['vehicle_time_conflict']);
    assert.equal(r.errors[0].label, trips.a.trip_no);
    trips.b = await plan(fleet.six, fleet.driver2, [{ delivery_note_id: nB.delivery_note_id, quantity: 10, planned_arrival_at: mon }]);
    assert.equal((await plan(fleet.six, fleet.driver2, [{ delivery_note_id: nB.delivery_note_id, quantity: 1, planned_arrival_at: mon }], {}, 409)).error, 'over_planned_quantity');

    const bk = (await call(L.tok, 'GET', '/procurement/transport/bookings')).find((b) => b.booking_id === bookingId);
    assert.equal(bk.trips.length, 2);
    assert.equal(bk.trips[0].vehicle_snapshot.license_plate, '70-2222');
    assert.equal(Number(bk.stops.find((s) => s.delivery_note_id === nA.delivery_note_id).planned_qty), 14);
    assert.equal((await call(L.tok, 'POST', `/procurement/transport/bookings/${bookingId}/status`, { status: 'in_transit' }, 409)).error, 'booking_managed_by_trips');
  });

  await t.test('ออกเดินทาง → ถึง → ส่งมอบ · ส่งไม่สำเร็จ → วางแผนส่งซ้ำ → งานขนส่งส่งครบ · ผู้ขาย/ผู้ซื้อเห็นสถานะ รถ คนขับ', async () => {
    const tripRow = async (id) => (await call(L.tok, 'GET', '/procurement/transport/bookings')).find((b) => b.booking_id === bookingId).trips.find((x) => x.trip_id === id);
    const stopOf = async (id) => (await tripRow(id)).stops[0].stop_id;
    const sa = await stopOf(trips.a.trip_id);
    assert.equal((await call(L.tok, 'POST', `/procurement/shipment-stops/${sa}/status`, { status: 'arrived' }, 409)).error, 'trip_not_in_transit');
    await call(L.tok, 'POST', `/procurement/shipment-trips/${trips.a.trip_id}/status`, { status: 'loading' });
    await call(L.tok, 'POST', `/procurement/shipment-trips/${trips.a.trip_id}/status`, { status: 'in_transit' });
    assert.equal((await call(L.tok, 'POST', `/procurement/shipment-trips/${trips.a.trip_id}/status`, { status: 'cancelled' }, 409)).error, 'invalid_status_transition');
    const bkRow = (await db.query('SELECT status FROM procurement.transport_booking WHERE booking_id = $1', [bookingId])).rows[0];
    assert.equal(bkRow.status, 'in_transit');
    let mineA = (await call(A.tok, 'GET', '/procurement/delivery-notes/mine')).find((n) => n.delivery_note_id === nA.delivery_note_id);
    assert.equal(mineA.status, 'dispatched');
    assert.equal(mineA.shipments.length, 1);
    assert.equal(mineA.shipments[0].trip_status, 'in_transit');
    assert.equal(mineA.shipments[0].vehicle_snapshot.license_plate, '70-2222');
    assert.equal(mineA.shipments[0].driver_snapshot.full_name, 'นายขับ ดี');
    assert.equal(mineA.shipments[0].driver_snapshot.license_no, undefined, 'ผู้ซื้อไม่เห็นเลขใบขับขี่');
    await call(L2.tok, 'POST', `/procurement/shipment-stops/${sa}/status`, { status: 'arrived' }, 404);
    await call(L.tok, 'POST', `/procurement/shipment-stops/${sa}/status`, { status: 'arrived' });
    assert.equal((await call(L.tok, 'POST', `/procurement/shipment-stops/${sa}/status`, { status: 'delivered' }, 400)).error, 'received_by_required');
    assert.equal((await call(L.tok, 'POST', `/procurement/shipment-stops/${sa}/status`, { status: 'delivered', received_by: 'นายโกดัง', delivered_qty: 15 }, 400)).error, 'invalid_delivered_qty');
    const d1 = await call(L.tok, 'POST', `/procurement/shipment-stops/${sa}/status`, { status: 'delivered', received_by: 'นายโกดัง' });
    assert.equal(d1.trip_completed, true);
    assert.equal(d1.booking_delivered, false, 'ยังเหลือใบของ B');
    mineA = (await call(S.tok, 'GET', '/procurement/delivery-notes/mine')).find((n) => n.delivery_note_id === nA.delivery_note_id);
    assert.equal(mineA.shipments[0].stop_status, 'delivered');
    assert.equal(mineA.shipments[0].received_by, 'นายโกดัง');

    // หน้าคนขับเดียวทุกงาน (ช่วง 5): ออกเดินทาง → ส่งไม่สำเร็จ + หลักฐานที่จุดส่ง
    const lk = await call(L.tok, 'POST', `/logistics/drivers/${fleet.driver2.driver_id}/work-link`, {}, 201);
    const phone = async (method, p, body) => { const x = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Driver-Token': lk.token }, body: body && JSON.stringify(body) }); return x.json(); };
    const ev = (kind, data) => ({ event_id: crypto.randomUUID(), work_kind: 'group_buy_trip', work_id: trips.b.trip_id, kind, recorded_at: new Date().toISOString(), data });
    const dw = (await phone('GET', '/driver-work')).works.find((w) => w.id === trips.b.trip_id);
    assert.deepEqual([dw.next.map((x) => x.status), dw.stops.length], [['loading', 'in_transit'], 1]);
    let sent = (await phone('POST', '/driver-work/events', { events: [ev('status', { status: 'in_transit' }), ev('position', { lat: 14, lng: 100.5, accuracy_m: 12 })] })).results;
    assert.ok(sent.every((x) => x.ok) && sent[1].stored === 1, JSON.stringify(sent));
    const sb = await stopOf(trips.b.trip_id);
    const PNG = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64')}`;
    sent = (await phone('POST', '/driver-work/events', { events: [ev('proof', { stage: 'delivery', stop_id: sb, files: [{ data: PNG }] }), ev('proof', { stage: 'delivery', stop_id: sa, files: [{ data: PNG }] }), ev('status', { status: 'cancelled' })] })).results;
    assert.deepEqual(sent.map((x) => x.error || 'ok'), ['ok', 'stop_not_found', 'invalid_status']);
    const see = (o, id, code = 200) => call(o.tok, 'GET', `/transport-network/work/group_buy_trip/${id}`, undefined, code);
    assert.deepEqual([(await see(B, trips.b.trip_id)).role, (await see(B, trips.b.trip_id)).proofs.length, (await see(S, trips.b.trip_id)).role], ['buyer', 1, 'requester']);
    await see(L2, trips.b.trip_id, 403); await see(B, trips.a.trip_id, 403);
    assert.equal((await call(L.tok, 'POST', `/procurement/shipment-stops/${sb}/status`, { status: 'failed' }, 400)).error, 'reason_required');
    const f = await call(L.tok, 'POST', `/procurement/shipment-stops/${sb}/status`, { status: 'failed', note: 'ผู้รับไม่อยู่ โกดังปิด' });
    assert.equal(f.trip_completed, true);
    assert.equal(f.booking_delivered, false);
    // ส่งไม่สำเร็จไม่นับเป็นปริมาณที่วางแผนแล้ว → วางแผนส่งซ้ำได้ครบ 10 ตัน
    const retry = await call(L.tok, 'POST', `/procurement/transport/bookings/${bookingId}/trips`, {
      vehicle_id: fleet.six.carrier_vehicle_id, driver_id: fleet.driver2.driver_id, planned_departure_at: nextBangkok(2, 8, 0, 2),
      stops: [{ delivery_note_id: nB.delivery_note_id, quantity: 10, planned_arrival_at: nextBangkok(2, 10, 0, 2) }],
    }, 201);
    // ยกเลิกเที่ยวที่ยังไม่ออก แล้ววางใหม่ได้
    await call(L.tok, 'POST', `/procurement/shipment-trips/${retry.trip_id}/status`, { status: 'cancelled', note: 'เปลี่ยนวัน' });
    const retry2 = await call(L.tok, 'POST', `/procurement/transport/bookings/${bookingId}/trips`, {
      vehicle_id: fleet.six.carrier_vehicle_id, driver_id: fleet.driver2.driver_id, planned_departure_at: nextBangkok(3, 8, 0, 2),
      stops: [{ delivery_note_id: nB.delivery_note_id, quantity: 10, planned_arrival_at: nextBangkok(3, 10, 0, 2) }],
    }, 201);
    await call(L.tok, 'POST', `/procurement/shipment-trips/${retry2.trip_id}/status`, { status: 'in_transit' });
    const sb2 = await stopOf(retry2.trip_id);
    const d2 = await call(L.tok, 'POST', `/procurement/shipment-stops/${sb2}/status`, { status: 'delivered', received_by: 'ผู้จัดการ B', delivered_qty: 10 });
    assert.equal(d2.booking_delivered, true);
    const mineB = (await call(B.tok, 'GET', '/procurement/delivery-notes/mine')).find((n) => n.delivery_note_id === nB.delivery_note_id);
    assert.deepEqual(mineB.shipments.map((x) => x.stop_status), ['failed', 'delivered'], 'ไม่แสดงเที่ยวที่ยกเลิก');
    assert.equal(mineB.shipments[0].note, 'ผู้รับไม่อยู่ โกดังปิด');
  });
});
