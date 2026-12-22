/*
 * End-to-end: ระบบขนส่งกลาง L4 (grant_logistics_l4.sql) — real HTTP API + real PostgreSQL
 * คะแนนผู้ขนส่งจากข้อมูลจริงของ L1–L3 (ตรงคิว · ไม่มาตามนัด · ออกรับตามช่วง · น้ำหนักขาด · GPS) + ความพึงพอใจรายเที่ยว ·
 * ผู้ขนส่งเห็นเหตุผลและตอบกลับ · ผู้จ่ายเห็นคะแนนรวมในตารางข้อเสนอ/รายชื่อเชิญ · ทีมงานเห็นอันดับและความเห็นคะแนนต่ำ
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

test('ระบบขนส่งกลาง L4: คะแนนผู้ขนส่งจากข้อมูลจริง (คิว · ไม่มาตามนัด · น้ำหนักขาด · GPS · ความพึงพอใจ) · ตอบความเห็น · มุมทีมงาน', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `l4-${crypto.randomBytes(8).toString('hex')}`;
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
  const com = await call(B.tok, 'GET', '/ricetrade/commodities');
  const cid = com.find((c) => c.code === 'FEED-CORN').commodity_id;
  const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', { name: 'โรงงานสระบุรี', address: '9 หมู่ 2 ต.ทดสอบ อ.เมืองทดสอบ', province: 'สระบุรี',
    receiving_days: [1, 2, 3, 4, 5, 6, 7], open_time: '08:00', close_time: '17:00', contact_name: 'จัดซื้อ', contact_phone: '0812345678' }, 201);
  const L = await call(S.tok, 'POST', '/ricetrade/supply', { warehouse_location: 'ไซโลนครสวรรค์ ต.บางม่วง', province: 'นครสวรรค์', commodity_id: cid, available_qty: 1000 }, 201);
  async function buy(qty) {
    const r = await call(B.tok, 'POST', '/ricetrade/direct-purchases', { listing_id: L.listing_id, quantity: qty, unit_price: 8500, price_basis: 'ex_mill',
      receiving_point_id: pt.point_id, delivery_from: day(0), delivery_to: day(30) }, 201);
    const a = (await call(S.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === r.round_id);
    await call(S.tok, 'POST', `/ricetrade/allocations/${a.allocation_id}/decision`, { accept: true });
    return a.allocation_id;
  }
  const ord = (o) => ({ pickup_from: day(0), pickup_to: day(5), method: 'open', tender_hours: 24, ...o });
  const tr = (id) => `/ricetrade/transport/trips/${id}`;
  const aid = await buy(63);
  const to = await call(B.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: aid }), 201);
  await call(K1.tok, 'PUT', `/ricetrade/transport/orders/${to.order_id}/bid`, { price_per_ton: 400, vehicle_class: '10w' });
  const bid0 = (await call(B.tok, 'GET', '/ricetrade/transport/orders/mine')).find((x) => x.order_id === to.order_id).bids[0];
  const trips = (await call(B.tok, 'POST', `/ricetrade/transport/orders/${to.order_id}/award`, { bid_id: bid0.bid_id })).trips.map((x) => x.trip_id);
  const veh = await call(K1.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: `85-${tag.slice(0, 4)}`, wheel_class: '10w', capacity_ton: 25 }, 201);
  const drv = await call(K1.tok, 'POST', '/logistics/drivers', { full_name: 'นายขับ ปลอดภัย', phone: '0812345678', license_no: `DL${tag}`, license_expires_on: day(400) }, 201);
  for (const [i, id] of trips.entries()) await call(K1.tok, 'POST', `${tr(id)}/assign`, { carrier_vehicle_id: veh.carrier_vehicle_id, driver_id: drv.driver_id, planned_date: day(0), plan_start_at: `${day(0)}T${String(1 + i * 3).padStart(2, '0')}:00:00+07:00`, plan_end_at: `${day(0)}T${String(4 + i * 3).padStart(2, '0')}:00:00+07:00` });
  await call(B.tok, 'PUT', `/ricetrade/dock/points/${pt.point_id}/config`, { slot_minutes: 60, trucks_per_slot: 2, lead_hours: 0, booking_required: false, geofence_m: 500 });
  const slot = (hh) => new Date(`${day(1)}T${hh}:00+07:00`).toISOString();

  await t.test('ข้อมูลจริง: ตรงคิว 1 · สาย 1 · ไม่มาตามนัด 1 · มี GPS 1 เที่ยว · น้ำหนักขาดเกินเกณฑ์ 1', async () => {
    const bks = [];
    for (const [i, hh] of ['08:00', '09:00', '10:00'].entries()) {
      bks.push((await call(K1.tok, 'POST', `${tr(trips[i])}/dock-booking`, { slot_start: slot(hh) }, 201)).booking_id);
      await call(K1.tok, 'POST', `${tr(trips[i])}/depart`, {});
    }
    await call(K1.tok, 'POST', `${tr(trips[0])}/positions`, { positions: [{ lat: 15.1, lng: 100.4 }] });
    for (const [i, id] of trips.entries()) await call(K1.tok, 'POST', `${tr(id)}/arrive`, {});
    await call(B.tok, 'POST', `/ricetrade/dock/bookings/${bks[0]}/check-in`, {});
    await call(B.tok, 'POST', `/ricetrade/dock/bookings/${bks[0]}/complete`, {});
    await call(B.tok, 'POST', `/ricetrade/dock/bookings/${bks[1]}/check-in`, {});
    await db.query(`UPDATE procurement.dock_booking SET checked_in_at = slot_end + interval '40 minutes' WHERE booking_id = $1`, [bks[1]]);
    await db.query(`UPDATE procurement.dock_booking SET slot_start = now() - interval '3 hours', slot_end = now() - interval '2 hours' WHERE booking_id = $1`, [bks[2]]);
    await call(B.tok, 'POST', `/ricetrade/dock/bookings/${bks[2]}/no-show`, {});
    const d = await call(S.tok, 'POST', `/ricetrade/allocations/${aid}/deliveries`, { delivered_on: day(0), quantity: 21, trip_id: trips[0] }, 201);
    await call(S.tok, 'POST', `/ricetrade/deliveries/${d.delivery_id}/tickets`, { side: 'origin', ticket_no: 'O-1', gross_kg: 36000, tare_kg: 15000 }, 201);
    const w = await call(B.tok, 'POST', `/ricetrade/deliveries/${d.delivery_id}/tickets`, { side: 'destination', ticket_no: 'D-1', gross_kg: 35500, tare_kg: 15000 }, 201);
    assert.equal(w.weight_check.flag, true);
  });

  let lowId;
  await t.test('ให้คะแนนเที่ยว: ผู้จ่ายค่าขนส่ง/ผู้รับสินค้าเท่านั้น · คะแนนต่ำต้องมีเหตุผล · แก้ได้', async () => {
    const g = await call(B.tok, 'GET', `${tr(trips[0])}/rating`);
    assert.deepEqual([g.role, g.can_rate, g.mine], ['shipper', true, null]);
    await call(S.tok, 'GET', `${tr(trips[0])}/rating`, undefined, 404);
    await call(K2.tok, 'POST', `${tr(trips[0])}/rating`, { stars: 5 }, 404);
    assert.equal((await call(B.tok, 'POST', `${tr(trips[0])}/rating`, { stars: 6 }, 400)).error, 'invalid_stars');
    assert.equal((await call(B.tok, 'POST', `${tr(trips[0])}/rating`, { stars: 4, tags: ['fast'] }, 400)).error, 'invalid_tags');
    await call(B.tok, 'POST', `${tr(trips[0])}/rating`, { stars: 4, tags: ['on_time'] }, 201);
    assert.equal((await call(B.tok, 'POST', `${tr(trips[0])}/rating`, { stars: 5, tags: ['on_time', 'good_driver'] }, 200)).updated, true);
    assert.equal((await call(B.tok, 'POST', `${tr(trips[1])}/rating`, { stars: 2 }, 400)).error, 'rating_reason_required');
    lowId = (await call(B.tok, 'POST', `${tr(trips[1])}/rating`, { stars: 2, tags: ['late', 'poor_communication'], comment: 'มาช้ากว่าคิว 40 นาที ไม่แจ้งล่วงหน้า' }, 201)).rating_id;
  });

  await t.test('คะแนนรวม: ถ่วงน้ำหนักองค์ประกอบที่มีข้อมูล → 46 คะแนน เกรด D · ผู้ขนส่งเห็นเหตุผล + ตอบความเห็นได้', async () => {
    const me = await call(K1.tok, 'GET', '/ricetrade/transport/scorecard/me');
    const c = me.card;
    assert.deepEqual([c.trips_done, c.components.dock_on_time.pct, c.components.pickup_on_time.pct, c.components.assignment.pct,
      c.components.weight.pct, c.components.gps.pct, c.components.rating.pct], [3, 33.3, 100, null, 0, 33.3, 70]);
    // (30×⅓ + 15×1 + 15×0 + 10×⅓ + 15×0.7) / 85 = 45.7 %
    assert.deepEqual([c.score, c.grade, c.rating.avg, c.rating.tags.late], [46, 'D', 3.5, 1]);
    assert.deepEqual(me.issues.map((i) => i.kind).sort(), ['late_dock', 'no_show', 'shortage']);
    assert.equal(me.ratings.find((r) => r.rating_id === lowId).comment, 'มาช้ากว่าคิว 40 นาที ไม่แจ้งล่วงหน้า');
    await call(K2.tok, 'POST', `/ricetrade/transport/ratings/${lowId}/reply`, { reply: 'ไม่ใช่ของเรา' }, 404);
    await call(K1.tok, 'POST', `/ricetrade/transport/ratings/${lowId}/reply`, { reply: 'ขออภัย รถติดอุบัติเหตุบนถนนพหลโยธิน ปรับแผนแจ้งล่วงหน้าแล้ว' });
    await call(B.tok, 'GET', '/ricetrade/transport/scorecard/me', undefined, 403);
  });

  await t.test('ผู้จ่ายเห็นคะแนนในตารางข้อเสนอและรายชื่อเชิญ (ไม่เห็นความเห็นรายเที่ยว) · ทีมงานเห็นอันดับ + ความเห็นคะแนนต่ำ', async () => {
    const o2 = await call(B.tok, 'POST', '/ricetrade/transport/orders', ord({ allocation_id: await buy(21) }), 201);
    await call(K1.tok, 'PUT', `/ricetrade/transport/orders/${o2.order_id}/bid`, { price_per_ton: 390, vehicle_class: '10w' });
    await call(K2.tok, 'PUT', `/ricetrade/transport/orders/${o2.order_id}/bid`, { price_per_ton: 420, vehicle_class: '10w' });
    const bids = (await call(B.tok, 'GET', '/ricetrade/transport/orders/mine')).find((x) => x.order_id === o2.order_id).bids;
    const k1 = bids.find((b) => b.carrier_org_id === K1.id).score;
    assert.deepEqual([k1.grade, k1.score, k1.trips_done, k1.no_show, k1.shortage, k1.rating_avg, 'comment' in k1], ['D', 46, 3, 1, 1, 3.5, false]);
    assert.deepEqual([bids.find((b) => b.carrier_org_id === K2.id).score.enough_data, bids.find((b) => b.carrier_org_id === K2.id).score.grade], [false, null]);
    const cs = await call(B.tok, 'GET', `/ricetrade/transport/carriers?q=${encodeURIComponent(tag)}`);
    assert.equal(cs.find((x) => x.org_id === K1.id).score.grade, 'D');
    await call(B.tok, 'GET', '/admin/carrier-scorecards', undefined, 403);
    const adm = await call(ADMIN, 'GET', '/admin/carrier-scorecards');
    const row = adm.carriers.find((x) => x.org_id === K1.id);
    assert.deepEqual([row.grade, row.orders], ['D', 1]);
    assert.ok(adm.low_ratings.some((r) => r.carrier_org_id === K1.id && /ถนนพหลโยธิน/.test(r.carrier_reply)));
  });
});
