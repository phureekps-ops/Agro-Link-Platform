/*
 * End-to-end: ระบบขนส่งกลาง L3 (grant_logistics_l3.sql) — real HTTP API + real PostgreSQL
 * ค่าขนส่งราคาส่งถึง: ผู้ขนส่งออกใบแจ้งหนี้ให้ผู้ขายรายเที่ยว (ถึงปลายทาง + ผูกการส่งมอบ) + ค่ารอลงสินค้าจากคิว L2 → ผู้ขายจ่าย → ผู้ขนส่งยืนยัน ·
 * จับคู่เที่ยวกลับ (จังหวัดเดียวกัน/ภาคเดียวกัน · รถเที่ยวเปล่า) · ผู้จ่ายเห็นผู้ขนส่งที่มีรถเที่ยวกลับผ่านต้นทาง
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

test('ระบบขนส่งกลาง L3: ค่าขนส่งราคาส่งถึง (ผู้ขนส่ง → ผู้ขาย) รายเที่ยว · ค่ารอลงสินค้า · ชำระ/ยืนยัน · จับคู่เที่ยวกลับ', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `l3-${crypto.randomBytes(8).toString('hex')}`;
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
  const K1 = await org('Logistics', 'ขนส่ง 1');
  const K2 = await org('Logistics', 'ขนส่ง 2');
  const B2 = await org('Buyer', 'ฟาร์มไก่');
  const S2 = await org('FeedSupplier', 'คลังสระบุรี');
  const com = await call(B.tok, 'GET', '/ricetrade/commodities');
  const cid = com.find((c) => c.code === 'FEED-CORN').commodity_id;
  const point = (tok, name, province) => call(tok, 'POST', '/ricetrade/receiving-points', { name, address: '9 หมู่ 2 ต.ทดสอบ อ.เมืองทดสอบ', province,
    receiving_days: [1, 2, 3, 4, 5, 6, 7], open_time: '08:00', close_time: '17:00', contact_name: 'จัดซื้อ', contact_phone: '0812345678' }, 201);
  const pt = await point(B.tok, 'โรงงานสระบุรี', 'สระบุรี');
  const pt2 = await point(B2.tok, 'ฟาร์มชลบุรี', 'ชลบุรี');
  const listing = (tok, wh, province, qty = 1000) => call(tok, 'POST', '/ricetrade/supply', { warehouse_location: wh, province, commodity_id: cid, available_qty: qty }, 201);
  async function buy(btok, stok, L, p, qty, basis) {
    const r = await call(btok, 'POST', '/ricetrade/direct-purchases', { listing_id: L.listing_id, quantity: qty, unit_price: 8500, price_basis: basis,
      receiving_point_id: p.point_id, delivery_from: day(0), delivery_to: day(30) }, 201);
    const a = (await call(stok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === r.round_id);
    await call(stok, 'POST', `/ricetrade/allocations/${a.allocation_id}/decision`, { accept: true });
    return a.allocation_id;
  }
  const L1 = await listing(S.tok, 'ไซโลนครสวรรค์ ต.บางม่วง', 'นครสวรรค์');
  const aDel = await buy(B.tok, S.tok, L1, pt, 42, 'delivered');
  const ord = (o) => ({ pickup_from: day(0), pickup_to: day(5), method: 'open', tender_hours: 24, ...o });
  const veh = await call(K1.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: `84-${tag.slice(0, 4)}`, wheel_class: '10w', capacity_ton: 25 }, 201);
  const drv = await call(K1.tok, 'POST', '/logistics/drivers', { full_name: 'นายขับ ปลอดภัย', phone: '0812345678', license_no: `DL${tag}`, license_expires_on: day(400) }, 201);
  let to; let trips;
  const tr = (id) => `/ricetrade/transport/trips/${id}`;

  await t.test('ผู้ขาย (ราคาส่งถึง) เปิดคำสั่งขนส่งพร้อมเงื่อนไขค่ารอลงสินค้า', async () => {
    assert.equal((await call(S.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aDel, detention_per_hour: -1 }), 400)).error, 'invalid_detention_rate');
    assert.equal((await call(S.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aDel, detention_free_minutes: 2000 }), 400)).error, 'invalid_detention_free_minutes');
    to = await call(S.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aDel, detention_free_minutes: 60, detention_per_hour: 300 }), 201);
    assert.deepEqual([to.shipper_role, to.detention_free_minutes, Number(to.detention_per_hour)], ['supplier', 60, 300]);
    await call(K1.tok, 'PUT', `/ricetrade/transport/orders/${to.order_id}/bid`, { price_per_ton: 400, vehicle_class: '10w' });
    const bid = (await call(S.tok, 'GET', '/ricetrade/transport/orders/mine')).find((x) => x.order_id === to.order_id).bids[0];
    trips = (await call(S.tok, 'POST', `/ricetrade/transport/orders/${to.order_id}/award`, { bid_id: bid.bid_id })).trips;
    for (const [i, x] of trips.entries()) await call(K1.tok, 'POST', `${tr(x.trip_id)}/assign`, { carrier_vehicle_id: veh.carrier_vehicle_id, driver_id: drv.driver_id, planned_date: day(0), plan_start_at: `${day(0)}T${String(1 + i * 3).padStart(2, '0')}:00:00+07:00`, plan_end_at: `${day(0)}T${String(4 + i * 3).padStart(2, '0')}:00:00+07:00` });
  });

  await t.test('ผู้ขนส่งออกใบแจ้งหนี้ค่าขนส่งให้ผู้ขายจากเที่ยวที่ถึงปลายทาง + ค่ารอลงสินค้าจากคิว → ผู้ขายจ่าย → ผู้ขนส่งยืนยัน', async () => {
    await call(B.tok, 'PUT', `/ricetrade/dock/points/${pt.point_id}/config`, { slot_minutes: 60, trucks_per_slot: 2, lead_hours: 0, booking_required: false, geofence_m: 500 });
    const slot = new Date(`${day(1)}T08:00:00+07:00`).toISOString();
    await call(K1.tok, 'POST', `${tr(trips[0].trip_id)}/dock-booking`, { slot_start: slot }, 201);
    for (const x of trips) { await call(K1.tok, 'POST', `${tr(x.trip_id)}/depart`, {}); await call(K1.tok, 'POST', `${tr(x.trip_id)}/arrive`, {}); }
    const bk = (await call(B.tok, 'GET', `/ricetrade/dock/board?point_id=${pt.point_id}&date=${day(1)}`)).slots[0].bookings[0];
    await call(B.tok, 'POST', `/ricetrade/dock/bookings/${bk.booking_id}/check-in`, {});
    await call(B.tok, 'POST', `/ricetrade/dock/bookings/${bk.booking_id}/complete`, {});
    // อยู่ในโรงงาน 150 นาที (ฟรี 60) → คิด 90 นาที = 1.5 ชม. × 300 = 450 บาท
    await db.query(`UPDATE procurement.dock_booking SET checked_in_at = slot_start, completed_at = slot_start + interval '150 minutes' WHERE booking_id = $1`, [bk.booking_id]);
    await call(S.tok, 'POST', `/ricetrade/allocations/${aDel}/deliveries`, { delivered_on: day(0), quantity: 20.5, trip_id: trips[0].trip_id }, 201);
    let row = (await call(K1.tok, 'GET', '/ricetrade/invoices/billable')).find((x) => x.allocation_id === aDel);
    assert.deepEqual([row.basis, Number(row.uninvoiced_qty), row.trips_waiting_delivery, row.uninvoiced_detention, Number(row.unit_price)], ['trips', 20.5, 1, 450, 400]);
    assert.equal((await call(B.tok, 'GET', '/ricetrade/invoices/billable', undefined, 200)).some((x) => x.allocation_id === aDel), false);
    const inv = await call(K1.tok, 'POST', '/ricetrade/invoices', { allocation_id: aDel, kind: 'freight', due_date: day(7), pay_to_account: 'กสิกรไทย 123-4-56789-0 ขนส่ง 1' }, 201);
    assert.deepEqual([Number(inv.gross_amount), Number(inv.surcharge_amount), Number(inv.net_amount)], [8200, 450, 8650]);
    const sInv = (await call(S.tok, 'GET', '/ricetrade/invoices')).payable.find((i) => i.invoice_id === inv.invoice_id);
    assert.deepEqual([sInv.transport_order_no, sInv.payer_name.startsWith('ผู้ค้าข้าวโพด')], [to.order_no, true]);
    assert.match(sInv.surcharge_note, /ค่ารอลงสินค้า .* 90 นาที = 450.00 บาท/);
    assert.equal((await call(B.tok, 'GET', '/ricetrade/invoices')).payable.some((i) => i.invoice_id === inv.invoice_id), false);
    const p = await call(S.tok, 'POST', `/ricetrade/invoices/${inv.invoice_id}/payments`, { amount: 8650, paid_on: day(0), method: 'transfer', ref: 'TRF-001' }, 201);
    const ack = await call(K1.tok, 'POST', `/ricetrade/payments/${p.payment_id}/acknowledge`, { received: true });
    assert.equal(ack.invoice_status, 'paid');
    // เที่ยวที่ 2: ผู้ขายผูกการส่งมอบแล้ว → ออกใบที่ 2 (ไม่มีค่ารอ)
    await call(S.tok, 'POST', `/ricetrade/allocations/${aDel}/deliveries`, { delivered_on: day(0), quantity: 21, trip_id: trips[1].trip_id }, 201);
    row = (await call(K1.tok, 'GET', '/ricetrade/invoices/billable')).find((x) => x.allocation_id === aDel);
    assert.deepEqual([Number(row.uninvoiced_qty), row.uninvoiced_detention], [21, 0]);
    const inv2 = await call(K1.tok, 'POST', '/ricetrade/invoices', { allocation_id: aDel, kind: 'freight', due_date: day(7), pay_to_account: 'กสิกรไทย 123-4-56789-0 ขนส่ง 1' }, 201);
    assert.equal(Number(inv2.net_amount), 8400);
    assert.equal((await call(K1.tok, 'POST', '/ricetrade/invoices', { allocation_id: aDel, kind: 'freight', due_date: day(7), pay_to_account: 'กสิกรไทย 123-4-56789-0' }, 409)).error, 'nothing_to_invoice');
    await call(K2.tok, 'POST', '/ricetrade/invoices', { allocation_id: aDel, kind: 'freight', due_date: day(7), pay_to_account: 'กสิกรไทย 123-4-56789-0' }, 404);
  });

  await t.test('เที่ยวกลับ: งานที่ต้นทางตรงกับจังหวัด/ภาคที่รถว่าง · รถเที่ยวเปล่าที่ประกาศ · ผู้จ่ายเห็นผู้ขนส่งที่มีรถเที่ยวกลับ', async () => {
    const LS = await listing(S2.tok, 'คลังสินค้าสระบุรี ต.ตาลเดี่ยว', 'สระบุรี');
    const LL = await listing(S2.tok, 'คลังลพบุรี ต.ท่าศาลา', 'ลพบุรี');
    const LC = await listing(S2.tok, 'คลังเชียงใหม่ ต.ป่าแดด', 'เชียงใหม่');
    const o1 = await call(B2.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: await buy(B2.tok, S2.tok, LS, pt2, 21, 'ex_mill') }), 201);
    const o2 = await call(B2.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: await buy(B2.tok, S2.tok, LL, pt2, 21, 'ex_mill') }), 201);
    const o3 = await call(B2.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: await buy(B2.tok, S2.tok, LC, pt2, 21, 'ex_mill'), pickup_from: day(1) }), 201);
    const m1 = await call(K1.tok, 'GET', '/ricetrade/transport/backhaul');
    const mine = m1.matches.filter((x) => [o1.order_id, o2.order_id, o3.order_id].includes(x.order.order_id));
    assert.deepEqual(mine.map((x) => [x.order.order_id, x.best]), [[o1.order_id, 'same_province'], [o2.order_id, 'same_region']]);
    assert.equal(mine[0].via[0].kind, 'trip');
    assert.match(mine[0].via[0].label, new RegExp(to.order_no));
    // ผู้ขนส่ง 2 ประกาศรถเที่ยวเปล่าจากเชียงใหม่
    await db.query(`INSERT INTO logistics.empty_leg (org_id, origin, destination, available_date, capacity_ton) VALUES ($1, 'อ.เมือง จ.เชียงใหม่', 'กรุงเทพฯ', $2, 25)`, [K2.id, day(2)]);
    const m2 = await call(K2.tok, 'GET', '/ricetrade/transport/backhaul');
    const e = m2.matches.find((x) => x.order.order_id === o3.order_id);
    assert.deepEqual([e.best, e.via[0].kind], ['same_province', 'empty_leg']);
    await call(B2.tok, 'GET', '/ricetrade/transport/backhaul', undefined, 403);
    // ผู้จ่าย: รายชื่อผู้ขนส่งพร้อมจำนวนรถเที่ยวกลับ · ป้ายในตารางข้อเสนอ
    const cs = await call(B2.tok, 'GET', `/ricetrade/transport/carriers?q=${encodeURIComponent(tag)}&origin_province=${encodeURIComponent('จ.สระบุรี')}&from=${day(0)}&to=${day(5)}`);
    assert.deepEqual([cs[0].org_id, cs[0].backhaul_trips > 0, cs.find((x) => x.org_id === K2.id).backhaul_trips], [K1.id, true, 0]);
    await call(K1.tok, 'PUT', `/ricetrade/transport/orders/${o1.order_id}/bid`, { price_per_ton: 250, vehicle_class: '10w' });
    await call(K2.tok, 'PUT', `/ricetrade/transport/orders/${o1.order_id}/bid`, { price_per_ton: 380, vehicle_class: '10w' });
    const bids = (await call(B2.tok, 'GET', '/ricetrade/transport/orders/mine')).find((x) => x.order_id === o1.order_id).bids;
    assert.deepEqual(bids.map((b) => [b.carrier_org_id, b.backhaul_trips > 0]), [[K1.id, true], [K2.id, false]]);
    const ct = await call(ADMIN, 'GET', '/admin/rice-control-tower');
    assert.ok(Number(ct.transport.freight_supplier_outstanding) >= 8400 && Number(ct.transport.detention_30d) >= 450);
  });
});
