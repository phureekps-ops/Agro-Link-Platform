/*
 * End-to-end: Transport Network ระยะ 1 ส่วนที่ 5 — ตัวเลือกการจัดส่งตอนสั่งซื้อ (grant_transport_network_p5.sql)
 *  - ผู้ขายตั้งจุดรับสินค้า · ผู้ซื้อประเมินค่าส่งก่อนสั่ง · เลือก รับเอง / ผู้ขายจัดส่ง / เรียกรถเอง พร้อมที่อยู่จัดส่ง
 *  - ผู้ขายจัดส่ง: ระบุค่าส่งก่อนยืนยัน → ผู้ขายเรียกรถจากคำสั่งซื้อ · เรียกรถเอง: ผู้ซื้อเรียกรถ (ต้นทาง = จุดรับของผู้ขาย)
 *  - 1 งานที่ยังไม่ยกเลิกต่อคำสั่งซื้อ · ผู้ซื้อ/ผู้ขายเห็นงานและลิงก์ติดตามในรายการคำสั่งซื้อ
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

test('จัดส่งตอนสั่งซื้อ: จุดรับสินค้า → ประเมินค่าส่ง → ผู้ขายจัดส่ง (ค่าส่ง → ยืนยัน → เรียกรถ) / ผู้ซื้อเรียกรถเอง → ติดตามจากคำสั่งซื้อ', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `od-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `od-${port}`), OSRM_URL: '' },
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
  const tn = '/transport-network';
  const S = await org('InputSupplier', 'ร้านปุ๋ยจัดส่ง');
  const C = await org('Cooperative', 'สหกรณ์ผักสด');
  const B = await org('Buyer', 'ร้านอาหารรับผัก');
  const L = await org('Logistics', 'ขนส่งรับงานตลาด');
  const farmerId = crypto.randomUUID();
  await db.query(`INSERT INTO identity.farmer (farmer_id, national_id_hash, full_name, phone, region_code, status) VALUES ($1, $2, $3, $4, 'TH-74', 'active')`,
    [farmerId, crypto.randomBytes(16).toString('hex'), `สมหญิง ซื้อปุ๋ย ${tag}`, `08${String(Date.now()).slice(-8)}`]);
  await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('farmer', $1, 'farmer.self') ON CONFLICT DO NOTHING`, [farmerId]);
  const F = jwt.sign({ subjectType: 'farmer', subjectId: farmerId }, JWT_SECRET);
  for (const [i, v] of [S, C].entries()) {
    // eslint-disable-next-line no-await-in-loop
    await db.query(`INSERT INTO partner.vendor_profile (org_id, business_registration_no, commercial_status) VALUES ($1, $2, 'active')`, [v.id, `BR${tag}${i}`]);
  }
  const fert = (await db.query(`INSERT INTO marketplace.product_listing (org_id, category, product_name, unit_price, price_unit) VALUES ($1, 'fertilizer_hormone', 'ปุ๋ยยูเรีย 46-0-0', 900, 'บาท/กระสอบ') RETURNING listing_id`, [S.id])).rows[0].listing_id;
  const veg = (await db.query(`INSERT INTO marketplace.product_listing (org_id, category, product_name, unit_price, price_unit) VALUES ($1, 'produce', 'ผักสลัดออร์แกนิก', 120, 'บาท/กก.') RETURNING listing_id`, [C.id])).rows[0].listing_id;
  await db.query(`UPDATE procurement.freight_pricing_rule SET active = false WHERE active AND vehicle_class IN ('pickup', 'pickup_reefer')`);
  await db.query(`INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, base_price, price_per_km, created_by) VALUES ('pickup', 0, 500, 10, 'test'), ('pickup_reefer', 0, 1500, 0, 'test')`);

  const SUP_PT = { name: 'โกดังร้านปุ๋ย', address: 'ถ.พหลโยธิน คลองหลวง', province: 'ปทุมธานี', lat: 14.0650, lng: 100.6150, contact_name: 'คุณโกดัง', contact_phone: '0891112222' };
  const FARM = { mode: 'seller_delivers', name: 'แปลงนาสมหญิง', address: 'ต.บางพูน อ.เมือง', province: 'ปทุมธานี', lat: 14.0100, lng: 100.5600, contact_name: 'สมหญิง', contact_phone: '0812223333', note: 'โทรก่อนเข้าซอย' };

  // ---- 1) จุดรับสินค้า: เฉพาะองค์กร · ตรวจข้อมูล · บันทึก/แก้ได้
  assert.deepEqual(await call(S.tok, 'GET', '/order-delivery/pickup-point'), { pickup_point: null });
  await call(F, 'GET', '/order-delivery/pickup-point', undefined, 403);
  assert.equal((await call(S.tok, 'PUT', '/order-delivery/pickup-point', { ...SUP_PT, lat: 51 }, 400)).field, 'lat');
  assert.equal((await call(S.tok, 'PUT', '/order-delivery/pickup-point', { ...SUP_PT, contact_phone: '12' }, 400)).field, 'contact_phone');
  // ยังไม่มีจุดรับ = ประเมินค่าส่งไม่ได้ · ยังสั่งซื้อพร้อมที่อยู่จัดส่งได้
  assert.deepEqual(await call(F, 'POST', '/order-delivery/quote', { listing_id: fert, lat: FARM.lat, lng: FARM.lng }), { available: false });
  const early = await call(F, 'POST', '/farmer/orders', { listing_id: fert, quantity: 1, delivery: FARM }, 201);
  assert.deepEqual([early.delivery_mode, early.delivery_estimate], ['seller_delivers', null]);
  // ยืนยันไม่ได้จนกว่าจะตั้งจุดรับสินค้า
  assert.equal((await call(S.tok, 'POST', `/inputsupplier/orders/${early.order_id}/confirm`, {}, 409)).error, 'pickup_point_required');
  assert.equal((await call(S.tok, 'PUT', '/order-delivery/pickup-point', SUP_PT)).pickup_point.contact_phone, '0891112222');

  // ---- 2) ประเมินค่าส่งก่อนสั่ง · ที่อยู่ผิด = 400 · ไม่ส่ง delivery = รับเองเหมือนเดิม
  const qt = await call(F, 'POST', '/order-delivery/quote', { listing_id: fert, lat: FARM.lat, lng: FARM.lng });
  assert.equal(qt.available, true);
  assert.equal(qt.vehicle_class, 'pickup');
  assert.equal(qt.freight_price, Math.round((500 + 10 * qt.distance_km) * 100) / 100);
  assert.equal((await call(F, 'POST', '/farmer/orders', { listing_id: fert, quantity: 1, delivery: { ...FARM, contact_phone: 'x' } }, 400)).field, 'contact_phone');
  assert.equal((await call(F, 'POST', '/farmer/orders', { listing_id: fert, quantity: 1, delivery: { mode: 'drone' } }, 400)).field, 'mode');
  const plain = await call(F, 'POST', '/farmer/orders', { listing_id: fert, quantity: 2 }, 201);
  assert.equal(plain.delivery_mode, 'pickup');
  await call(S.tok, 'POST', `/inputsupplier/orders/${plain.order_id}/confirm`, {});
  await call(S.tok, 'PUT', `/order-delivery/orders/${plain.order_id}/shipping-fee`, { shipping_fee: 100 }, 409);
  assert.equal((await call(F, 'POST', `/order-delivery/orders/${plain.order_id}/transport-job`, {}, 409)).error, 'delivery_not_requested');

  // ---- 3) ผู้ขายจัดส่ง: ต้องระบุค่าส่งก่อนยืนยัน → ยืนยัน → ผู้ขายเรียกรถ (ผู้ซื้อเรียกแทนไม่ได้)
  const o1 = await call(F, 'POST', '/farmer/orders', { listing_id: fert, quantity: 10, delivery: FARM }, 201);
  assert.equal(o1.delivery_estimate.freight_price, qt.freight_price);
  let so = (await call(S.tok, 'GET', '/inputsupplier/orders')).find((x) => x.order_id === o1.order_id);
  assert.deepEqual([so.delivery_mode, so.delivery_address, Number(so.est_freight), so.shipping_fee, so.pickup_province], ['seller_delivers', FARM.address, qt.freight_price, null, 'ปทุมธานี']);
  assert.equal((await call(S.tok, 'POST', `/inputsupplier/orders/${o1.order_id}/confirm`, {}, 409)).error, 'shipping_fee_required');
  await call(F, 'PUT', `/order-delivery/orders/${o1.order_id}/shipping-fee`, { shipping_fee: 300 }, 403);
  await call(C.tok, 'PUT', `/order-delivery/orders/${o1.order_id}/shipping-fee`, { shipping_fee: 300 }, 404);
  assert.equal((await call(S.tok, 'PUT', `/order-delivery/orders/${o1.order_id}/shipping-fee`, { shipping_fee: -1 }, 400)).field, 'shipping_fee');
  await call(S.tok, 'PUT', `/order-delivery/orders/${o1.order_id}/shipping-fee`, { shipping_fee: 350 });
  const jobReq = { vehicle_class: 'pickup', weight_tons: 0.5, pickup_date: day(1), pricing_mode: 'fixed', payment_method: 'transfer' };
  assert.equal((await call(S.tok, 'POST', `/order-delivery/orders/${o1.order_id}/transport-job`, jobReq, 409)).error, 'order_not_confirmed');
  await call(S.tok, 'POST', `/inputsupplier/orders/${o1.order_id}/confirm`, {});
  assert.equal((await call(F, 'POST', `/order-delivery/orders/${o1.order_id}/transport-job`, jobReq, 403)).error, 'seller_arranges_delivery');
  assert.equal((await call(S.tok, 'POST', `/order-delivery/orders/${o1.order_id}/transport-job`, { ...jobReq, weight_tons: 0 }, 400)).field, 'weight_tons');
  const j1 = await call(S.tok, 'POST', `/order-delivery/orders/${o1.order_id}/transport-job`, jobReq, 201);
  assert.equal((await call(S.tok, 'POST', `/order-delivery/orders/${o1.order_id}/transport-job`, jobReq, 409)).error, 'transport_job_exists');
  await call(S.tok, 'PUT', `/order-delivery/orders/${o1.order_id}/shipping-fee`, { shipping_fee: 400 }, 409);
  const job1 = (await db.query('SELECT * FROM procurement.transport_job WHERE job_id = $1', [j1.job_id])).rows[0];
  assert.deepEqual([job1.source_type, job1.source_ref, job1.requester_org_id, job1.payer, job1.origin_address, job1.dest_address, job1.receiver_phone, job1.cargo_type],
    ['marketplace', o1.order_id, S.id, 'requester', SUP_PT.address, FARM.address, FARM.contact_phone, 'fertilizer_input']);
  assert.equal(job1.cargo_desc, 'ปุ๋ยยูเรีย 46-0-0 10 กระสอบ');
  assert.match(job1.requirements, /หมายเหตุผู้ซื้อ: โทรก่อนเข้าซอย/);
  // ผู้ซื้อเห็นงานเรียกรถ + ลิงก์ติดตามในคำสั่งซื้อ · ผู้ขายเห็นงานในรายการเรียกรถของตน
  let fo = (await call(F, 'GET', '/farmer/orders')).find((x) => x.order_id === o1.order_id);
  assert.deepEqual([fo.transport_job_no, fo.transport_job_status, fo.transport_track_token, Number(fo.shipping_fee)], [j1.job_no, 'open', j1.track_token, 350]);
  assert.ok((await call(S.tok, 'GET', `${tn}/jobs/mine`)).some((x) => x.job_id === j1.job_id));
  // ผู้ขนส่งรับงาน → ผู้ซื้อเห็นชื่อผู้ขนส่ง · ผู้ขายยกเลิกงาน → เรียกใหม่ได้
  await call(L.tok, 'POST', `${tn}/carrier/jobs/${j1.job_id}/accept`, {});
  fo = (await call(F, 'GET', '/farmer/orders')).find((x) => x.order_id === o1.order_id);
  assert.deepEqual([fo.transport_job_status, fo.transport_carrier_name, fo.transport_price], ['assigned', `ขนส่งรับงานตลาด ${tag}`, null], 'ผู้ซื้อไม่เห็นต้นทุนค่าขนส่งของผู้ขาย');
  assert.ok(Number((await call(S.tok, 'GET', '/inputsupplier/orders')).find((x) => x.order_id === o1.order_id).transport_price) > 0);
  await call(S.tok, 'POST', `${tn}/jobs/${j1.job_id}/cancel`, { reason: 'เปลี่ยนวันส่ง' });
  const j1b = await call(S.tok, 'POST', `/order-delivery/orders/${o1.order_id}/transport-job`, { ...jobReq, pickup_date: day(2) }, 201);
  fo = (await call(F, 'GET', '/farmer/orders')).find((x) => x.order_id === o1.order_id);
  assert.deepEqual([fo.transport_job_id, fo.transport_job_status], [j1b.job_id, 'open']);

  // ---- 4) ผู้ซื้อเรียกรถเอง (ร้านอาหารซื้อผักจากสหกรณ์): ต้นทาง = จุดรับสินค้าของสหกรณ์ · ผู้ซื้อจ่ายค่าขนส่ง
  const REST = { mode: 'buyer_arranges', address: 'ร้านอาหาร สยามสแควร์', province: 'กรุงเทพมหานคร', lat: 13.7456, lng: 100.534, contact_name: 'เชฟมานี', contact_phone: '0823334444' };
  const o2 = await call(B.tok, 'POST', '/buyer/coop-products/orders', { listing_id: veg, quantity: 50, delivery: REST }, 201);
  assert.equal(o2.delivery_estimate, null, 'สหกรณ์ยังไม่ตั้งจุดรับ');
  assert.equal((await call(C.tok, 'POST', `/coop/products/orders/${o2.order_id}/confirm`, {}, 409)).error, 'pickup_point_required');
  await call(C.tok, 'PUT', '/order-delivery/pickup-point', { address: 'สหกรณ์ผักสด ลำลูกกา', province: 'ปทุมธานี', lat: 13.93, lng: 100.75, contact_name: 'ผู้จัดการ', contact_phone: '0834445555' });
  await call(C.tok, 'POST', `/coop/products/orders/${o2.order_id}/confirm`, {}); // เรียกรถเอง ไม่ต้องมีค่าส่ง
  let co = (await call(C.tok, 'GET', '/coop/products/orders')).find((x) => x.order_id === o2.order_id);
  assert.equal(co.delivery_mode, 'buyer_arranges');
  assert.equal((await call(C.tok, 'POST', `/order-delivery/orders/${o2.order_id}/transport-job`, jobReq, 403)).error, 'buyer_arranges_delivery');
  await call(S.tok, 'POST', `/order-delivery/orders/${o2.order_id}/transport-job`, jobReq, 404);
  const j2 = await call(B.tok, 'POST', `/order-delivery/orders/${o2.order_id}/transport-job`,
    { ...jobReq, vehicle_class: 'pickup_reefer', temp_min_c: 2, temp_max_c: 8, payment_method: 'cash' }, 201);
  assert.equal(j2.freight_price, 1500);
  const job2 = (await db.query('SELECT * FROM procurement.transport_job WHERE job_id = $1', [j2.job_id])).rows[0];
  assert.deepEqual([job2.requester_org_id, job2.origin_contact_phone, job2.receiver_name, job2.cargo_type, job2.payment_method, job2.cargo_desc],
    [B.id, '0834445555', 'เชฟมานี', 'vegetable_fruit', 'cash', 'ผักสลัดออร์แกนิก 50 กก.']);
  const bo = (await call(B.tok, 'GET', '/buyer/coop-products/orders')).find((x) => x.order_id === o2.order_id);
  assert.deepEqual([bo.transport_job_no, bo.pickup_contact_phone, bo.transport_pricing_mode], [j2.job_no, '0834445555', 'fixed']);
  co = (await call(C.tok, 'GET', '/coop/products/orders')).find((x) => x.order_id === o2.order_id);
  assert.equal(co.transport_track_token, j2.track_token, 'สหกรณ์ (ต้นทาง) เห็นลิงก์ติดตาม');
  assert.equal(co.transport_price, null, 'สหกรณ์ไม่เห็นค่าขนส่งที่ผู้ซื้อจ่าย');
  assert.equal(Number(bo.transport_price), 1500);

  await db.query(`UPDATE procurement.freight_pricing_rule SET active = false WHERE active AND created_by = 'test' AND vehicle_class IN ('pickup', 'pickup_reefer')`);
});
