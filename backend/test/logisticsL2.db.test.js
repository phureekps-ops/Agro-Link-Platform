/*
 * End-to-end: ระบบขนส่งกลาง L2 (grant_logistics_l2.sql) — real HTTP API + real PostgreSQL
 * คิวลงสินค้า (ตั้งค่า · จอง · เต็ม · เลื่อน · บังคับจองก่อนออก) · ลิงก์คนขับ (ไม่ต้องเข้าสู่ระบบ) · ตำแหน่ง/ETA · ถึงปลายทางอัตโนมัติ (geofence) ·
 * กล่อง GPS ผ่าน /logistics-iot เดิม · ตารางคิวของโรงงาน (รถเข้า · ลงเสร็จ · ไม่มาตามนัด) · สิทธิ์ดูการติดตาม
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const monthPlus = (n) => { const d = new Date(Date.now() + 7 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

test('ระบบขนส่งกลาง L2: คิวลงสินค้า · ลิงก์คนขับ · ตำแหน่ง/ETA · ถึงปลายทางอัตโนมัติ · กล่อง GPS · ตารางคิวของโรงงาน', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `l2-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); await pool.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200, headers = {}) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 400)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `H${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    if (type === 'Logistics') {
      await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
      await db.query('SELECT partner.activate_vendor($1)', [id]);
      // ยกเว้นค่าสมาชิกรายองค์กร (ไม่แตะค่าตั้งกลางที่ชุดทดสอบอื่นใช้)
      await db.query('INSERT INTO procurement.carrier_membership (org_id, waived) VALUES ($1, true) ON CONFLICT (org_id) DO UPDATE SET waived = true', [id]);
    }
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const B = await org('Buyer', 'โรงงานอาหารสัตว์');
  const S = await org('FeedSupplier', 'ผู้ค้าข้าวโพด');
  const K = await org('Logistics', 'ขนส่ง');
  const X = await org('Buyer', 'ผู้ซื้อรายอื่น');
  const com = await call(B.tok, 'GET', '/ricetrade/commodities');
  const cid = com.find((c) => c.code === 'FEED-CORN').commodity_id;
  // จุดรับมีพิกัด (สระบุรี) · รับทุกวัน 08:00–12:00
  const DEST = { lat: 14.528915, lng: 100.910142 };
  const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', { name: 'โรงงานสระบุรี', address: '9 หมู่ 2 ต.หน้าพระลาน อ.เฉลิมพระเกียรติ', province: 'สระบุรี',
    lat: DEST.lat, lng: DEST.lng, receiving_days: [1, 2, 3, 4, 5, 6, 7], open_time: '08:00', close_time: '12:00', contact_name: 'จัดซื้อ', contact_phone: '0812345678' }, 201);
  const L = await call(S.tok, 'POST', '/ricetrade/supply', { warehouse_location: 'ไซโลนครสวรรค์ ต.บางม่วง', province: 'นครสวรรค์', commodity_id: cid, available_qty: 1000 }, 201);
  const r = await call(B.tok, 'POST', '/ricetrade/direct-purchases', { listing_id: L.listing_id, quantity: 60, unit_price: 8500, price_basis: 'ex_mill',
    receiving_point_id: pt.point_id, delivery_from: day(0), delivery_to: day(30) }, 201);
  const aid = (await call(S.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === r.round_id).allocation_id;
  await call(S.tok, 'POST', `/ricetrade/allocations/${aid}/decision`, { accept: true });
  const to = await call(B.tok, 'POST', '/ricetrade/transport/orders', { allocation_id: aid, pickup_from: day(1), pickup_to: day(5), method: 'open', tender_hours: 24 }, 201);
  await call(K.tok, 'PUT', `/ricetrade/transport/orders/${to.order_id}/bid`, { price_per_ton: 450, vehicle_class: '10w' });
  const bid = (await call(B.tok, 'GET', '/ricetrade/transport/orders/mine')).find((x) => x.order_id === to.order_id).bids[0];
  await call(B.tok, 'POST', `/ricetrade/transport/orders/${to.order_id}/award`, { bid_id: bid.bid_id });
  const veh = await call(K.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: `83-${tag.slice(0, 4)}`, wheel_class: '10w', capacity_ton: 25 }, 201);
  const drv = await call(K.tok, 'POST', '/logistics/drivers', { full_name: 'นายขับ ปลอดภัย', phone: '0812345678', license_no: `DL${tag}`, license_expires_on: day(400) }, 201);
  const [t1, t2, t3] = to.trips.map((x) => x.trip_id);
  // วิ่งหลายเที่ยวต่อวันได้เมื่อเวลาไม่ทับกัน (LG1)
  for (const [i, id] of [t1, t2, t3].entries()) await call(K.tok, 'POST', `/ricetrade/transport/trips/${id}/assign`, { carrier_vehicle_id: veh.carrier_vehicle_id, driver_id: drv.driver_id, planned_date: day(1), plan_start_at: `${day(1)}T${String(1 + i * 3).padStart(2, '0')}:00:00+07:00`, plan_end_at: `${day(1)}T${String(4 + i * 3).padStart(2, '0')}:00:00+07:00` });
  const at = (hh) => new Date(`${day(1)}T${hh}:00+07:00`).toISOString();
  const tr = (id) => `/ricetrade/transport/trips/${id}`;

  await t.test('ผู้ซื้อตั้งค่าคิวลงสินค้า · บังคับจองก่อนออกเดินทาง', async () => {
    const cfg = { slot_minutes: 60, trucks_per_slot: 1, lead_hours: 0, booking_required: true, geofence_m: 500 };
    assert.equal((await call(B.tok, 'PUT', `/ricetrade/dock/points/${pt.point_id}/config`, { ...cfg, slot_minutes: 50 }, 400)).error, 'invalid_slot_minutes');
    await call(X.tok, 'PUT', `/ricetrade/dock/points/${pt.point_id}/config`, cfg, 404);
    assert.equal((await call(B.tok, 'PUT', `/ricetrade/dock/points/${pt.point_id}/config`, { ...cfg, lat: 14.5 }, 400)).error, 'invalid_coordinates');
    await call(B.tok, 'PUT', `/ricetrade/dock/points/${pt.point_id}/config`, { ...cfg, lat: DEST.lat, lng: DEST.lng });
    const pts = await call(B.tok, 'GET', '/ricetrade/dock/points');
    assert.equal(pts.find((p) => p.point_id === pt.point_id).booking_required, true);
    assert.equal((await call(K.tok, 'POST', `${tr(t1)}/depart`, {}, 409)).error, 'dock_booking_required');
  });

  await t.test('จองคิว: ช่วงตามเวลารับของ · เต็มแล้วจองไม่ได้ · เลื่อนคิว · เฉพาะผู้ขนส่ง/ผู้จ่ายค่าขนส่ง', async () => {
    const sl = await call(K.tok, 'GET', `${tr(t1)}/dock-slots?date=${day(1)}`);
    assert.deepEqual(sl.slots.map((s) => s.label), ['08:00', '09:00', '10:00', '11:00']);
    await call(S.tok, 'GET', `${tr(t1)}/dock-slots?date=${day(1)}`, undefined, 404);
    await call(B.tok, 'GET', `${tr(t1)}/dock-slots?date=${day(1)}`);
    await call(K.tok, 'POST', `${tr(t1)}/dock-booking`, { slot_start: at('08:00') }, 201);
    assert.equal((await call(K.tok, 'POST', `${tr(t2)}/dock-booking`, { slot_start: at('08:00') }, 409)).error, 'slot_full');
    assert.equal((await call(K.tok, 'POST', `${tr(t2)}/dock-booking`, { slot_start: at('08:30') }, 400)).error, 'invalid_slot');
    await call(K.tok, 'POST', `${tr(t2)}/dock-booking`, { slot_start: at('09:00') }, 201);
    const re = await call(B.tok, 'POST', `${tr(t2)}/dock-booking`, { slot_start: at('10:00') }, 201);
    assert.equal(re.rescheduled, true);
    const s2 = await call(K.tok, 'GET', `${tr(t2)}/dock-slots?date=${day(1)}`);
    assert.deepEqual(s2.slots.map((s) => [s.label, s.available, s.mine]), [['08:00', false, false], ['09:00', true, false], ['10:00', false, true], ['11:00', true, false]]);
    await call(K.tok, 'POST', `${tr(t3)}/dock-booking`, { slot_start: at('11:00') }, 201);
    const mine = (await call(K.tok, 'GET', '/ricetrade/transport/market')).mine.find((x) => x.order_id === to.order_id);
    assert.equal(new Date(mine.trips[0].booking.slot_start).toISOString(), at('08:00'));
  });

  let tok1;
  await t.test('ลิงก์คนขับ: ไม่ต้องเข้าสู่ระบบ · ออกเดินทาง · ส่งตำแหน่ง → ETA · เข้ารัศมีจุดรับ = ถึงปลายทางอัตโนมัติ', async () => {
    await call(B.tok, 'POST', `${tr(t1)}/driver-link`, {}, 403);
    tok1 = (await call(K.tok, 'POST', `${tr(t1)}/driver-link`, {}, 201)).token;
    const H = { 'X-Trip-Token': tok1 };
    assert.equal((await call(null, 'GET', '/ricetrade-driver/trip', undefined, 401, { 'X-Trip-Token': `dt_${'0'.repeat(64)}` })).error, 'invalid_trip_token');
    const info = await call(null, 'GET', '/ricetrade-driver/trip', undefined, 200, H);
    assert.deepEqual([info.order_no, info.status, info.destination.name, new Date(info.booking.slot_start).toISOString()], [to.order_no, 'assigned', 'โรงงานสระบุรี', at('08:00')]);
    // หน้าคนขับเดียวทุกงาน (ช่วง 5) ใช้ลิงก์รายเที่ยวเดิมได้ และเดินสถานะชุดเดียวกัน
    const D = { 'X-Driver-Token': tok1 }; const ev = (kind, data) => ({ event_id: crypto.randomUUID(), work_kind: 'procurement_trip', work_id: t1, kind, recorded_at: new Date().toISOString(), data });
    const dw = await call(null, 'GET', '/driver-work', undefined, 200, D);
    assert.deepEqual([dw.works.length, dw.works[0].id, dw.works[0].next], [1, t1, [{ status: 'in_transit' }]]);
    const PNG = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64')}`;
    const sent = await call(null, 'POST', '/driver-work/events', { events: [ev('proof', { stage: 'pickup', files: [{ kind: 'photo', data: PNG }] }), ev('status', { status: 'in_transit' }), ev('incident', { code: 'temperature', detail: 'ฝาครอบหลุด' })] }, 200, D);
    assert.ok(sent.results.every((x) => x.ok), JSON.stringify(sent));
    const dos = await call(S.tok, 'GET', `/transport-network/work/procurement_trip/${t1}`);
    assert.deepEqual([dos.proofs.length, dos.incidents[0].code, dos.role, dos.legs[0].license_plate !== null], [1, 'temperature', 'requester', true]);
    await call(X.tok, 'GET', `/transport-network/work/procurement_trip/${t1}`, undefined, 403);
    assert.equal((await call(null, 'POST', '/ricetrade-driver/depart', {}, 409, H)).error, 'trip_status_conflict');
    const now = Date.now();
    const far = await call(null, 'POST', '/ricetrade-driver/positions', { positions: [
      { lat: 15.70, lng: 100.12, speed_kmh: 70, recorded_at: new Date(now - 120000).toISOString() },
      { lat: 15.60, lng: 100.20, speed_kmh: 72, recorded_at: new Date(now - 60000).toISOString() }] }, 200, H);
    assert.deepEqual([far.inserted, far.arrived], [2, false]);
    const trk = await call(S.tok, 'GET', `${tr(t1)}/tracking`);
    assert.equal(trk.points, 2);
    assert.ok(trk.to_destination_km > 100 && trk.eta && trk.distance_km > 5, JSON.stringify([trk.to_destination_km, trk.eta, trk.distance_km]));
    assert.equal(trk.carrier, null);
    await call(X.tok, 'GET', `${tr(t1)}/tracking`, undefined, 404);
    const near = await call(null, 'POST', '/ricetrade-driver/positions', { lat: DEST.lat + 0.001, lng: DEST.lng, accuracy_m: 15 }, 200, H);
    assert.equal(near.arrived, true);
    const k = await call(K.tok, 'GET', `${tr(t1)}/tracking`);
    assert.deepEqual([k.trip.status, k.trip.arrival_source, k.carrier.driver_link_active], ['arrived', 'geofence', true]);
    assert.equal((await call(null, 'POST', '/ricetrade-driver/positions', { lat: DEST.lat, lng: DEST.lng }, 409, H)).error, 'trip_not_active');
    assert.equal((await call(K.tok, 'POST', `${tr(t1)}/driver-link`, {}, 409)).error, 'trip_not_active');
  });

  await t.test('ออกลิงก์ใหม่ = ลิงก์เดิมใช้ไม่ได้ · กล่อง GPS ผูกกับเที่ยว → /logistics-iot/readings เดิม', async () => {
    const a = (await call(K.tok, 'POST', `${tr(t2)}/driver-link`, {}, 201)).token;
    const b2 = (await call(K.tok, 'POST', `${tr(t2)}/driver-link`, {}, 201)).token;
    await call(null, 'GET', '/ricetrade-driver/trip', undefined, 401, { 'X-Trip-Token': a });
    await call(null, 'GET', '/ricetrade-driver/trip', undefined, 200, { 'X-Trip-Token': b2 });
    await call(K.tok, 'POST', `${tr(t2)}/driver-link/revoke`, {});
    await call(null, 'GET', '/ricetrade-driver/trip', undefined, 401, { 'X-Trip-Token': b2 });
    const dev = await call(K.tok, 'POST', '/logistics/tracking-devices', { name: 'GPS รถ 83', device_kind: 'gps', created_by: 'ฝ่ายเดินรถ' }, 201);
    const pre = await call(K.tok, 'GET', `${tr(t2)}/tracking`);
    assert.ok(pre.carrier.available.some((d) => d.device_id === dev.device_id));
    await call(K.tok, 'POST', `${tr(t2)}/devices`, { device_id: dev.device_id }, 201);
    assert.equal((await call(K.tok, 'POST', `${tr(t3)}/devices`, { device_id: dev.device_id }, 409)).error, 'device_in_use');
    await call(K.tok, 'POST', `${tr(t2)}/depart`, {});
    const KEY = { 'X-Device-Key': dev.api_key };
    const r1 = await call(null, 'POST', '/logistics-iot/readings', { lat: 15.1, lng: 100.5, speed_kmh: 60 }, 200, KEY);
    assert.deepEqual([r1.positions, r1.trip_arrived], [1, false]);
    const r2 = await call(null, 'POST', '/logistics-iot/readings', { readings: [{ lat: DEST.lat, lng: DEST.lng + 0.002 }] }, 200, KEY);
    assert.equal(r2.trip_arrived, true);
    assert.equal((await call(null, 'POST', '/logistics-iot/readings', { lat: DEST.lat, lng: DEST.lng }, 409, KEY)).error, 'no_active_shipment');
    const after = await call(K.tok, 'GET', `${tr(t2)}/tracking`);
    assert.deepEqual([after.trip.arrival_source, after.carrier.attached.length, after.points], ['geofence', 0, 2]);
  });

  await t.test('ตารางคิวของโรงงาน: รถเข้า (ถึงปลายทางให้อัตโนมัติ) · ลงเสร็จ · ไม่มาตามนัดก่อนหมดช่วงไม่ได้ · ยกเลิกคิว · สถิติ', async () => {
    await call(S.tok, 'GET', `/ricetrade/dock/board?point_id=${pt.point_id}&date=${day(1)}`, undefined, 404);
    let bd = await call(B.tok, 'GET', `/ricetrade/dock/board?point_id=${pt.point_id}&date=${day(1)}`);
    assert.deepEqual(bd.slots.map((s) => s.bookings.length), [1, 0, 1, 1]);
    const b3 = bd.slots[3].bookings[0];
    assert.equal(b3.trip_id, t3);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/dock/bookings/${b3.booking_id}/no-show`, {}, 409)).error, 'slot_not_passed');
    await call(K.tok, 'POST', `/ricetrade/dock/bookings/${b3.booking_id}/check-in`, {}, 404);
    await call(B.tok, 'POST', `/ricetrade/dock/bookings/${b3.booking_id}/check-in`, { note: 'ประตู 2' });
    assert.equal((await db.query('SELECT status, arrival_source FROM procurement.transport_trip WHERE trip_id = $1', [t3])).rows[0].arrival_source, 'dock');
    await call(B.tok, 'POST', `/ricetrade/dock/bookings/${b3.booking_id}/complete`, {});
    const b1 = bd.slots[0].bookings[0];
    assert.equal((await call(K.tok, 'POST', `/ricetrade/dock/bookings/${b1.booking_id}/cancel`, {}, 400)).error, 'reason_required');
    await call(K.tok, 'POST', `/ricetrade/dock/bookings/${b1.booking_id}/cancel`, { reason: 'รถเข้าโรงงานแล้วนอกคิว' });
    assert.equal((await call(K.tok, 'POST', `/ricetrade/dock/bookings/${b3.booking_id}/cancel`, { reason: 'x1' }, 409)).error, 'booking_locked');
    bd = await call(B.tok, 'GET', `/ricetrade/dock/board?point_id=${pt.point_id}&date=${day(1)}`);
    assert.deepEqual([bd.stats.booked, bd.stats.checked_in, bd.stats.completed, bd.stats.on_time], [2, 1, 1, 1]);
    assert.ok(bd.unbooked.some((x) => x.trip_id === t1));
    const ct = await call(ADMIN, 'GET', '/admin/rice-control-tower');
    assert.ok('trips_no_signal' in ct.transport && 'dock_today' in ct.transport);
  });
});
