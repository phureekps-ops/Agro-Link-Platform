/*
 * End-to-end: ระบบขนส่งกลาง L1 (grant_logistics_l1.sql) — real HTTP API + real PostgreSQL
 * คำสั่งขนส่งจากใบสั่งซื้อ (ผู้จ่ายค่าขนส่งตามเงื่อนไขราคา) → แบ่งเที่ยวตามความจุรถ → ประกวดราคา (เปิด/เชิญ/ตกลงไว้แล้ว) → มอบงาน →
 * ค่าขนส่งเข้าผลจัดสรร/ใบแจ้งหนี้ · ผู้ขนส่งกำหนดรถ/คนขับรายเที่ยว → ออกเดินทาง → ถึง · ผู้ขายบันทึกการส่งมอบอ้างเที่ยวรถ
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

test('ระบบขนส่งกลาง L1: คำสั่งขนส่งจากใบสั่งซื้อ · แบ่งเที่ยว · ประกวดราคา · มอบงาน → ค่าขนส่งในผลจัดสรร · รถ/คนขับรายเที่ยว · ผูกการส่งมอบ', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `l1-${crypto.randomBytes(8).toString('hex')}`;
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
  const K1 = await org('Logistics', 'ขนส่ง 1');
  const K2 = await org('Logistics', 'ขนส่ง 2');
  const K3 = await org('Logistics', 'ขนส่ง 3');
  const com = await call(B.tok, 'GET', '/ricetrade/commodities');
  const cid = com.find((c) => c.code === 'FEED-CORN').commodity_id;
  const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', { name: 'โรงงานสระบุรี', address: '9 หมู่ 2 ต.หน้าพระลาน อ.เฉลิมพระเกียรติ', province: 'สระบุรี', contact_name: 'จัดซื้อ', contact_phone: '0812345678' }, 201);
  const L = await call(S.tok, 'POST', '/ricetrade/supply', { warehouse_location: 'ไซโลนครสวรรค์ ต.บางม่วง', province: 'นครสวรรค์', commodity_id: cid, available_qty: 1000 }, 201);
  async function buy(qty, basis) {
    const r = await call(B.tok, 'POST', '/ricetrade/direct-purchases', { listing_id: L.listing_id, quantity: qty, unit_price: 8500, price_basis: basis,
      receiving_point_id: pt.point_id, delivery_from: day(0), delivery_to: day(30) }, 201);
    const a = (await call(S.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === r.round_id);
    await call(S.tok, 'POST', `/ricetrade/allocations/${a.allocation_id}/decision`, { accept: true });
    return a.allocation_id;
  }
  const aEx = await buy(50, 'ex_mill');
  const aDel = await buy(30, 'delivered');
  const ord = (o) => ({ pickup_from: day(1), pickup_to: day(10), method: 'open', tender_hours: 24, ...o });
  let to; let trips;

  await t.test('ใบสั่งซื้อที่เปิดคำสั่งขนส่งได้: หน้าคลัง = ผู้ซื้อ · ส่งถึง = ผู้ขาย · แบ่งเที่ยวตามความจุรถ', async () => {
    const eb = await call(B.tok, 'GET', '/ricetrade/transport/eligible');
    assert.ok(eb.some((x) => x.allocation_id === aEx && x.shipper_role === 'buyer'));
    assert.equal(eb.some((x) => x.allocation_id === aDel), false);
    assert.ok((await call(S.tok, 'GET', '/ricetrade/transport/eligible')).some((x) => x.allocation_id === aDel));
    assert.equal((await call(B.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aEx, pickup_from: day(-1) }), 400)).error, 'invalid_pickup_window');
    assert.equal((await call(B.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aEx, method: 'agreed' }), 400)).error, 'no_agreed_carrier');
    assert.equal((await call(B.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aEx, method: 'invited' }), 400)).error, 'invited_carriers_required');
    assert.equal((await call(B.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aEx, method: 'invited', invited_carrier_ids: [S.id] }), 400)).error, 'invalid_invited_carrier');
    await call(S.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aEx }), 404);
    const found = await call(B.tok, 'GET', `/ricetrade/transport/carriers?q=${encodeURIComponent(tag)}`);
    assert.deepEqual(found.map((x) => x.org_id).sort(), [K1.id, K2.id, K3.id].sort());
    assert.equal((await call(B.tok, 'GET', '/ricetrade/transport/carriers?q=%25%25ไม่มีชื่อนี้')).length, 0);
    to = await call(B.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aEx, truck_capacity_tons: 21, cargo_form: 'bulk', requirements: 'ผ้าใบคลุม · ทำความสะอาดกระบะ' }), 201);
    assert.match(to.order_no, /^TO-\d{4}-\d{6}$/);
    assert.deepEqual([to.shipper_role, Number(to.total_tons), to.trips.map((x) => Number(x.planned_tons))], ['buyer', 50, [21, 21, 8]]);
    assert.equal((await call(B.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aEx }), 409)).error, 'transport_order_exists');
  });

  await t.test('ประกวดราคา: ผู้ขนส่งไม่เห็นราคากันเอง · ผู้จ่ายเห็นทุกราย · เลือกผู้ชนะ (ไม่จำเป็นต้องต่ำสุด) → ค่าขนส่งเข้าผลจัดสรร/ใบแจ้งหนี้', async () => {
    await call(S.tok, 'GET', '/ricetrade/transport/market', undefined, 403);
    assert.equal((await call(B.tok, 'PUT', `/ricetrade/transport/orders/${to.order_id}/bid`, { price_per_ton: 1 }, 403)).error !== undefined, true);
    await call(K1.tok, 'PUT', `/ricetrade/transport/orders/${to.order_id}/bid`, { price_per_ton: 450, vehicle_class: '10w', trucks_per_day: 3, available_from: day(1) });
    await call(K2.tok, 'PUT', `/ricetrade/transport/orders/${to.order_id}/bid`, { price_per_ton: 420, vehicle_class: 'trailer' });
    const m1 = (await call(K1.tok, 'GET', '/ricetrade/transport/market')).open.find((x) => x.order_id === to.order_id);
    assert.deepEqual([Number(m1.my_price), m1.bid_count, m1.trip_count, m1.bids], [450, 2, 3, undefined]);
    const mine = (await call(B.tok, 'GET', '/ricetrade/transport/orders/mine')).find((x) => x.order_id === to.order_id);
    assert.deepEqual(mine.bids.map((x) => Number(x.price_per_ton)), [420, 450]);
    const k1bid = mine.bids.find((x) => x.carrier_org_id === K1.id);
    await call(K1.tok, 'POST', `/ricetrade/transport/orders/${to.order_id}/award`, { bid_id: k1bid.bid_id }, 404);
    const aw = await call(B.tok, 'POST', `/ricetrade/transport/orders/${to.order_id}/award`, { bid_id: k1bid.bid_id });
    assert.deepEqual([aw.status, aw.carrier_org_id, Number(aw.price_per_ton)], ['awarded', K1.id, 450]);
    assert.equal((await call(K2.tok, 'PUT', `/ricetrade/transport/orders/${to.order_id}/bid`, { price_per_ton: 400, vehicle_class: '10w' }, 409)).error, 'transport_order_not_open');
    const bill = (await call(K1.tok, 'GET', '/ricetrade/invoices/billable')).find((x) => x.allocation_id === aEx && x.kind === 'freight');
    assert.equal(Number(bill.unit_price), 450);
    trips = aw.trips;
  });

  await t.test('ผู้ขนส่งกำหนดรถ + คนขับรายเที่ยว (ตรวจเจ้าของ/ใบขับขี่ · เตือนเกินความจุ) → ออกเดินทาง → ถึงปลายทาง', async () => {
    const veh = await call(K1.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: `82-${tag.slice(0, 4)}`, wheel_class: '10w', capacity_ton: 15 }, 201);
    const drv = await call(K1.tok, 'POST', '/logistics/drivers', { full_name: 'นายขับ ปลอดภัย', phone: '0812345678', license_no: `DL${tag}`, license_class: 'ท.2', license_expires_on: day(400) }, 201);
    const old = await call(K1.tok, 'POST', '/logistics/drivers', { full_name: 'นายใบหมด อายุ', phone: '0812345679', license_no: `DX${tag}`, license_expires_on: day(-1) }, 201);
    const fleet = await call(K1.tok, 'GET', '/ricetrade/transport/fleet');
    assert.equal(fleet.vehicles.length, 1);
    const asg = { carrier_vehicle_id: veh.carrier_vehicle_id, driver_id: drv.driver_id, planned_date: day(2) };
    await call(K2.tok, 'POST', `/ricetrade/transport/trips/${trips[0].trip_id}/assign`, asg, 404);
    assert.equal((await call(K1.tok, 'POST', `/ricetrade/transport/trips/${trips[0].trip_id}/assign`, { ...asg, driver_id: old.driver_id }, 409)).error, 'driver_license_expired');
    // LG1: รถติดช่วงอื่น (ซ่อมบำรุง/งานของระบบอื่น) ในเวลาเดียวกัน → จัดไม่ได้
    const block = await call(K1.tok, 'POST', '/logistics/fleet/blocks', { vehicle_id: asg.carrier_vehicle_id, start_at: `${asg.planned_date}T09:00:00+07:00`, end_at: `${asg.planned_date}T10:00:00+07:00`, reason: 'ซ่อมบำรุง' }, 201);
    assert.equal((await call(K1.tok, 'POST', `/ricetrade/transport/trips/${trips[0].trip_id}/assign`, asg, 409)).error, 'time_conflict');
    await call(K1.tok, 'POST', `/logistics/fleet/blocks/${block.block_id}/cancel`, {});
    const r = await call(K1.tok, 'POST', `/ricetrade/transport/trips/${trips[0].trip_id}/assign`, asg);
    assert.deepEqual(r.warnings.map((w) => w.code), ['over_capacity']);
    assert.equal((await call(K1.tok, 'POST', `/ricetrade/transport/trips/${trips[1].trip_id}/depart`, {}, 409)).error, 'trip_status_conflict');
    await call(K1.tok, 'POST', `/ricetrade/transport/trips/${trips[0].trip_id}/depart`, {});
    await call(K1.tok, 'POST', `/ricetrade/transport/trips/${trips[0].trip_id}/arrive`, {});
    const m = (await call(K1.tok, 'GET', '/ricetrade/transport/market')).mine.find((x) => x.order_id === to.order_id);
    const t0 = m.trips[0];
    assert.deepEqual([t0.status, t0.vehicle.plate, t0.driver.name], ['arrived', `82-${tag.slice(0, 4)}`, 'นายขับ ปลอดภัย']);
  });

  await t.test('ผู้ขายบันทึกการส่งมอบอ้างเที่ยวรถ → ทะเบียนรถมาจากเที่ยว · ผูกได้เที่ยวละครั้ง · เพิ่มเที่ยวไม่เกินที่ต้องส่ง · ยกเลิกไม่ได้เมื่อมีเที่ยวส่งแล้ว', async () => {
    const p = `/ricetrade/allocations/${aEx}/deliveries`;
    assert.equal((await call(S.tok, 'POST', p, { delivered_on: day(0), quantity: 21, trip_id: trips[1].trip_id }, 409)).error, 'trip_not_available');
    await call(S.tok, 'POST', p, { delivered_on: day(0), quantity: 21, trip_id: trips[0].trip_id }, 201);
    assert.equal((await call(S.tok, 'POST', p, { delivered_on: day(0), quantity: 5, trip_id: trips[0].trip_id }, 409)).error, 'trip_not_available');
    const a = (await call(S.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.allocation_id === aEx);
    assert.deepEqual([a.deliveries[0].vehicle_plate, a.deliveries[0].trip.order_no, a.deliveries[0].trip.driver.name], [`82-${tag.slice(0, 4)}`, to.order_no, 'นายขับ ปลอดภัย']);
    assert.equal(a.transport.trips.length, 3);
    assert.equal((await call(K1.tok, 'POST', `/ricetrade/transport/orders/${to.order_id}/trips`, { planned_tons: 5 }, 409)).error, 'exceeds_remaining');
    assert.equal((await call(B.tok, 'POST', `/ricetrade/transport/orders/${to.order_id}/cancel`, { reason: 'เปลี่ยนแผน' }, 409)).error, 'trips_in_progress');
  });

  await t.test('ผู้ขายเป็นผู้จ่าย (ราคาส่งถึง): เชิญเฉพาะราย · มอบงานไม่แตะค่าขนส่งของผลจัดสรร · ยกเลิกแล้วเปิดใหม่ได้', async () => {
    const o = await call(S.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aDel, method: 'invited', invited_carrier_ids: [K2.id, K3.id], vehicle_class: 'trailer', truck_capacity_tons: 30 }), 201);
    assert.equal(o.trips.length, 1);
    assert.equal((await call(K1.tok, 'PUT', `/ricetrade/transport/orders/${o.order_id}/bid`, { price_per_ton: 300, vehicle_class: 'trailer' }, 403)).error, 'not_invited');
    assert.equal((await call(K2.tok, 'PUT', `/ricetrade/transport/orders/${o.order_id}/bid`, { price_per_ton: 300, vehicle_class: '10w' }, 409)).error, 'vehicle_class_mismatch');
    await call(K2.tok, 'PUT', `/ricetrade/transport/orders/${o.order_id}/bid`, { price_per_ton: 300, vehicle_class: 'trailer' });
    assert.equal((await call(K1.tok, 'GET', '/ricetrade/transport/market')).open.some((x) => x.order_id === o.order_id), false);
    const bid = (await call(S.tok, 'GET', '/ricetrade/transport/orders/mine')).find((x) => x.order_id === o.order_id).bids[0];
    await call(S.tok, 'POST', `/ricetrade/transport/orders/${o.order_id}/award`, { bid_id: bid.bid_id });
    const al = (await db.query('SELECT transport_per_unit FROM procurement.sourcing_allocation WHERE allocation_id = $1', [aDel])).rows[0];
    assert.equal(al.transport_per_unit, null);
    await call(S.tok, 'POST', `/ricetrade/transport/orders/${o.order_id}/cancel`, { reason: 'ผู้ขนส่งรถเสีย' });
    await call(S.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aDel }), 201);
  });

  await t.test('มีค่าขนส่งตกลงไว้ตอนจัดหาแล้ว: ใช้ผู้ขนส่งรายนั้น (agreed) มอบงานทันที · Control Tower', async () => {
    const a3 = await buy(20, 'ex_mill');
    const off = (await db.query('SELECT offer_id FROM procurement.sourcing_allocation WHERE allocation_id = $1', [a3])).rows[0].offer_id;
    const q = (await db.query(`INSERT INTO procurement.sourcing_transport_quote (offer_id, carrier_org_id, price_per_unit) VALUES ($1, $2, 400) RETURNING quote_id`, [off, K3.id])).rows[0];
    await db.query('UPDATE procurement.sourcing_allocation SET transport_quote_id = $2, transport_per_unit = 400 WHERE allocation_id = $1', [a3, q.quote_id]);
    assert.equal((await call(B.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: a3 }), 409)).error, 'freight_already_agreed');
    const o = await call(B.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: a3, method: 'agreed' }), 201);
    assert.deepEqual([o.status, o.carrier_org_id, Number(o.price_per_ton)], ['awarded', K3.id, 400]);
    const ct = await call(ADMIN, 'GET', '/admin/rice-control-tower');
    assert.ok(ct.transport.awarded_orders >= 2 && ct.transport.trips_unassigned >= 1);
  });
});
