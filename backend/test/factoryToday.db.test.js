/*
 * End-to-end: โรงงานวันนี้ (GET /ricetrade/factory-today · lib/factoryToday.js) — real HTTP API + real PostgreSQL
 *  - งานรอโรงงาน: เลือกผู้ขาย ตรวจรับ บิล ข้อต่อรอง แผนร่าง · คิวรถ · วัตถุดิบเดือนนี้ (แผน/รับแล้ว/รอส่ง)
 *  - เห็นเฉพาะขององค์กรตน เฉพาะวัตถุดิบอาหารสัตว์ · ไม่ส่งราคาของรอบที่ยังปิดราคา
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);

test('โรงงานวันนี้', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect();
  const JWT_SECRET = `ft-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, RATE_LIMIT_DISABLED: 'true' } });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100); // eslint-disable-line no-await-in-loop
  async function call(o, method, p, body, expect = 200) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(o ? { Authorization: `Bearer ${o.tok}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text(); let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`); return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-16')`, [id, type, `${name} ${tag}`, `FT${crypto.randomBytes(7).toString('hex')}`]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const B = await org('Buyer', 'โรงงานอาหารสัตว์'); const B2 = await org('Buyer', 'โรงงานอื่น'); const S = await org('FeedSupplier', 'ผู้ค้าข้าวโพด');
  const com = await call(B, 'GET', '/ricetrade/commodities'); const cid = (c) => com.find((x) => x.code === c).commodity_id; const corn = cid('FEED-CORN');
  const see = (o = B) => call(o, 'GET', '/ricetrade/factory-today');

  let pt; let rid; let alloc; const dl = [];
  const req = (o) => call(B, 'POST', '/ricetrade/requirements', { commodity_id: corn, quantity: 300, delivery_from: day(0), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pt.point_id, ...o }, 201);
  const offer = (r, price, qty, o = {}) => call(S, 'PUT', `/ricetrade/rounds/${r}/offer`, { price_basis: 'delivered', origin_address: 'ไซโลนครสวรรค์', origin_province: 'นครสวรรค์', unit_price: price, max_qty: qty, ...o });
  const close = (r) => db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [r]);

  await t.test('สิทธิ์: ผู้ซื้อเท่านั้น · เริ่มใช้ยังไม่มีข้อมูล', async () => {
    await call(null, 'GET', '/ricetrade/factory-today', undefined, 401); await call(S, 'GET', '/ricetrade/factory-today', undefined, 403);
    const d = await see(); assert.deepEqual([d.rounds, d.receive, d.trucks, d.materials, d.factories, d.bills.open], [[], [], [], [], 0, 0]);
  });

  await t.test('รอบที่เปิดอยู่ไม่บอกราคา · ประมูลลดราคาเห็นราคาต่ำสุด · หมดเวลาแล้วขึ้นเป็นงานเลือกผู้ขาย', async () => {
    pt = await call(B, 'POST', '/ricetrade/receiving-points', { name: 'โรงงานลพบุรี', address: '99 หมู่ 1 ต.โคกตูม อ.เมืองลพบุรี', province: 'ลพบุรี', contact_name: 'ฝ่ายจัดซื้อ', contact_phone: '0812345678' }, 201);
    await call(B, 'PUT', `/ricetrade/factories/${pt.point_id}`, { factory_type: 'feed_mill' });
    rid = (await req()).round_id; await offer(rid, 9000, 300); const au = (await req({ procurement_method: 'reverse_auction', auction_min_decrement: 50, auction_extend_minutes: 5 })).round_id; await offer(au, 9100, 200);
    let d = await see(); assert.equal(d.factories, 1); const r1 = d.rounds.find((x) => x.round_id === rid); assert.deepEqual([r1.status, r1.offers, r1.best], ['open', 1, null]); assert.equal(JSON.stringify(r1).includes('9000'), false);
    assert.equal(d.rounds.find((x) => x.round_id === au).best, 9100);
    await close(rid); d = await see(); assert.equal(d.rounds.find((x) => x.round_id === rid).status, 'allocating');
    assert.deepEqual((await see(B2)).rounds, []);
    // ข้าวและสินค้าอื่นไม่ปนในหน้าโรงงานอาหารสัตว์
    await db.query(`UPDATE procurement.sourcing_round SET commodity_id = $2 WHERE round_id = $1`, [au, cid('RICE')]); assert.equal((await see()).rounds.some((x) => x.round_id === au), false);
  });

  await t.test('แผนเดือนนี้ · สั่งแล้วรอส่ง · เที่ยวรอตรวจรับพร้อมคำแนะนำ', async () => {
    const f = { point_id: pt.point_id, commodity_id: corn, unit_code: 'ton', est_qty: 1000 }; const month = day(0).slice(0, 7);
    const fc = await call(B, 'POST', '/ricetrade/forecasts', { ...f, forecast_month: month }, 201); let d = await see(); assert.equal(d.plan_drafts, 1); assert.deepEqual(d.materials, []);
    await call(B, 'POST', `/ricetrade/forecasts/${fc.forecast_id}/approve`, {});
    await call(B, 'POST', `/ricetrade/rounds/${rid}/allocation/confirm`, {}); alloc = (await call(S, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === rid);
    d = await see(); assert.equal(d.rounds.find((x) => x.round_id === rid).status, 'awaiting_mills'); await call(S, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/decision`, { accept: true });
    for (let i = 0; i < 2; i += 1) dl.push((await call(S, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/deliveries`, { delivered_on: day(0), quantity: 30, vehicle_plate: `80-10${i}` }, 201)).delivery_id); // eslint-disable-line no-await-in-loop
    await call(B, 'POST', `/ricetrade/deliveries/${dl[0]}/decision`, { decision: 'accept', received_by: 'นายรับ สินค้า' });
    d = await see(); assert.equal(d.plan_drafts, 0); assert.deepEqual(d.materials.map((m) => [m.name, m.plan, m.received, m.coming]), [['ข้าวโพดเลี้ยงสัตว์', 1000, 30, 270]]);
    assert.deepEqual(d.receive.map((x) => [x.delivery_id, x.quantity, x.plate, x.waiting_seller, x.suggestion]), [[dl[1], 30, '80-101', false, null]]);
    await call(B, 'POST', `/ricetrade/deliveries/${dl[1]}/decision`, { decision: 'conditional', received_by: 'นายรับ สินค้า', deduction_percent: 1, note: 'ความชื้นเกิน' }); assert.equal((await see()).receive[0].waiting_seller, true);
  });

  await t.test('คิวรถวันนี้ของโรงงานตน', async () => {
    const o = (await db.query(`INSERT INTO procurement.transport_order (order_no, allocation_id, round_id, shipper_org_id, shipper_role, commodity_id, origin_address, origin_province, destination_address, destination_province, total_tons, truck_capacity_tons, pickup_from, pickup_to, method, status)
      VALUES ($1, $2, $3, $4, 'supplier', $5, 'ไซโล', 'นครสวรรค์', 'โรงงาน', 'ลพบุรี', 30, 30, $6, $6, 'open', 'open') RETURNING order_id`, [`FT-${tag}`, alloc.allocation_id, rid, S.id, corn, day(0)])).rows[0].order_id;
    const x = (await db.query(`INSERT INTO procurement.transport_trip (order_id, trip_seq, planned_tons, planned_date, vehicle_snapshot, status) VALUES ($1, 1, 30, $2, '{"plate":"80-9999"}', 'planned') RETURNING trip_id`, [o, day(0)])).rows[0].trip_id;
    await db.query(`INSERT INTO procurement.dock_booking (point_id, trip_id, slot_start, slot_end, booked_by_org) VALUES ($1, $2, $3::timestamptz, $3::timestamptz + interval '1 hour', $4)`, [pt.point_id, x, `${day(0)}T09:00:00+07:00`, S.id]);
    assert.deepEqual((await see()).trucks.map((y) => [y.plate, y.status, y.tons, y.name]), [['80-9999', 'booked', 30, 'ข้าวโพดเลี้ยงสัตว์']]); assert.deepEqual((await see(B2)).trucks, []);
  });

  await t.test('บิล: ใกล้ครบกำหนด เกินกำหนด และหักยอดที่แจ้งโอนแล้ว', async () => {
    const inv = await call(S, 'POST', '/ricetrade/invoices', { allocation_id: alloc.allocation_id, kind: 'rice', due_date: day(20), pay_to_account: 'ธ.ทดสอบ 000-0-00000-0' }, 201); const net = Number(inv.net_amount);
    let d = await see(); assert.deepEqual([d.bills.due.length, d.bills.open, d.bills.amount], [0, 1, net]);
    await db.query('UPDATE procurement.rice_invoice SET due_date = $2 WHERE invoice_id = $1', [inv.invoice_id, day(3)]); d = await see(); assert.deepEqual([d.bills.due.length, d.bills.due[0].overdue, d.bills.due[0].remaining], [1, false, net]);
    await db.query('UPDATE procurement.rice_invoice SET due_date = $2 WHERE invoice_id = $1', [inv.invoice_id, day(-1)]); assert.equal((await see()).bills.due[0].overdue, true);
    await db.query(`INSERT INTO procurement.rice_payment (invoice_id, amount, paid_on, method, ref, recorded_by, payee_org_id, status) VALUES ($1, $2, $3, 'transfer', 'T1', $4, $5, 'recorded')`, [inv.invoice_id, net, day(0), B.id, S.id]); d = await see(); assert.deepEqual([d.bills.due.length, d.bills.open], [0, 0]);
  });
});
