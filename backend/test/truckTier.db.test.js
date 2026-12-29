/*
 * รถประจำ/รถทั่วไป (grant_truck_tier_tq1.sql · lib/dispatch.js regularFirst · routes/adminTruckTier.js)
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DP = require('../src/lib/dispatch');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);


test('รถประจำ/รถทั่วไป: เสนอราคาก่อน ค่าบริหารตามรถ ส่วนแบ่ง', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `tt-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `tt-${port}`), OSRM_URL: '' },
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

  const FROM = 'พัทลุง'; const TO = 'ตรัง'; const T = '/transport-network'; const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const S = await org('Buyer', 'ผู้เรียกรถ'); const A = await org('Logistics', 'ขนส่งในคิว'); const B = await org('Logistics', 'ขนส่งในคิวสอง'); const X = await org('Logistics', 'รถจร'); const OWN = await org('Cooperative', 'ตลาดเจ้าของคิว');
  await db.query(`INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, base_price, created_by) SELECT '6w', 0, 5000, 'tier-test' WHERE NOT EXISTS (SELECT 1 FROM procurement.freight_pricing_rule WHERE active AND vehicle_class = '6w')`);
  const vehicle = (o, plate) => call(o.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: plate, plate_province: FROM, wheel_class: '6w', capacity_ton: 6 }, 201).then((v) => v.carrier_vehicle_id);
  const aReg = await vehicle(A, `60-${num}`); const aGen = await vehicle(A, `61-${num}`); const bReg = await vehicle(B, `62-${num}`); const xGen = await vehicle(X, `63-${num}`);
  const drv = (o, no) => call(o.tok, 'POST', '/logistics/drivers', { full_name: `คนขับ ${no}`, phone: '0811111111', license_no: `${no}${tag}`, license_expires_on: day(400) }, 201).then((d) => d.driver_id);
  const da = await drv(A, 'A'); const dx = await drv(X, 'X');
  const queue = (await call(OWN.tok, 'POST', '/queue-owner/queues', { name: `คิวตลาด ${tag}`, queue_type: 'general', province: FROM }, 201)).queue_id;
  await call(ADMIN, 'POST', `/admin/truck-queues/queues/${queue}/approve`, {});
  for (const [o, v] of [[A, aReg], [B, bReg]]) { const m = (await call(o.tok, 'POST', `/logistics/queues/${queue}/apply`, { vehicle_ids: [v] }, 201)).results[0]; await call(OWN.tok, 'POST', `/queue-owner/members/${m.member_id}/decision`, { action: 'approve' }); }
  // อัตราเฉพาะผู้ขนส่งของไฟล์นี้ (ไฟล์ทดสอบรันขนานกัน ไม่เปลี่ยนอัตรากลาง)
  const F = '/admin/transport-fee-rules'; const rule = (o, tier, pct) => call(ADMIN, 'POST', F, { job_type: 'all', carrier_org_id: o.id, truck_tier: tier, fee_percent: pct, before_service: true }, 201);
  for (const o of [A, B, X]) { await rule(o, 'regular', 5); await rule(o, 'general', 10); }
  let dayNo = 5;
  const book = (extra = {}, from = FROM) => { dayNo += 1; return call(S.tok, 'POST', `${T}/jobs`, { cargo_type: 'other', cargo_desc: 'ผลไม้ทดสอบ', weight_tons: 4, vehicle_class: '6w', pickup_date: day(dayNo), pickup_time_from: '08:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'bidding', bid_hours: 24,
    origin: { name: 'ก', address: 'ต้นทาง 1', province: from, lat: 7.6, lng: 100.07, contact_name: 'ส่ง', contact_phone: '0812345678' }, destination: { name: 'ข', address: 'ปลายทาง 1', province: TO, lat: 7.55, lng: 99.6, receiver_name: 'รับ', receiver_phone: '0812345678' }, ...extra }, 201); };
  const seen = async (o, id) => (await call(o.tok, 'GET', `${T}/carrier/jobs`)).open.find((j) => j.job_id === id);
  const mineOf = async (o, id) => (await call(o.tok, 'GET', `${T}/carrier/jobs`)).mine.find((j) => j.job_id === id);
  const bid = (o, id, price, code = 200) => call(o.tok, 'PUT', `${T}/carrier/jobs/${id}/bid`, { price }, code);
  const reqJob = async (id) => (await call(S.tok, 'GET', `${T}/jobs/mine`)).find((j) => j.job_id === id);

  await t.test('งานเสนอราคา: รถประจำเสนอก่อน 15 นาที · รถจรเห็นงานแต่ต้องรอ · ครบเวลาเปิดทุกราย · ราคาเท่ากันรถประจำอยู่ก่อน', async () => {
    const j = await book(); const id = j.job_id;
    const left = (new Date((await reqJob(id)).regular_until) - Date.now()) / 60e3; assert.ok(left > 13.5 && left <= 15, `เหลือ ${left} นาที`);
    assert.deepEqual([(await seen(A, id)).can_bid, (await seen(X, id)).can_bid], [true, false]);
    const no = await bid(X, id, 4000, 409); assert.equal(no.error, 'regular_first'); assert.ok(no.until);
    assert.equal((await bid(A, id, 4500)).is_regular, true);
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM logistics.work_notice WHERE work_id = $1`, [id])).rows[0].n, 2, 'แจ้งเจ้าของรถประจำทั้งสองราย');
    await db.query(`UPDATE procurement.transport_job SET bid_regular_until = now() - interval '1 second' WHERE job_id = $1`, [id]);
    assert.equal((await reqJob(id)).regular_until, null);
    assert.equal((await bid(X, id, 4000)).is_regular, false); await bid(X, id, 4500);
    await db.query(`UPDATE procurement.transport_job_bid SET created_at = created_at - interval '1 day' WHERE job_id = $1 AND carrier_org_id = $2`, [id, X.id]);
    assert.deepEqual((await reqJob(id)).bids.map((b) => [b.price, b.is_regular]), [[4500, true], [4500, false]]);
  });

  await t.test('ไม่มีรถประจำที่รับงานได้ = เปิดทุกรายทันที · ตั้งเวลาไม่เกินครึ่งของเวลารับข้อเสนอ', async () => {
    const none = await book({}, 'สตูล'); assert.equal((await reqJob(none.job_id)).regular_until, null); await bid(X, none.job_id, 3000);
    const heavy = await book({ weight_tons: 6.5 }); assert.equal((await reqJob(heavy.job_id)).regular_until, null, 'รถในคิวบรรทุกไม่ไหว ไม่ต้องรอ');
    await db.query('BEGIN'); await db.query('UPDATE logistics.transport_settings SET bid_regular_minutes = 1440'); await db.query(`UPDATE procurement.transport_job SET bid_closes_at = now() + interval '2 hours' WHERE job_id = $1`, [none.job_id]);
    await db.query(`UPDATE procurement.transport_job SET origin_province = $2 WHERE job_id = $1`, [none.job_id, FROM]); const until = await DP.regularFirst(db, none.job_id); await db.query('ROLLBACK'); assert.ok(Math.abs((until - Date.now()) / 60e3 - 60) < 1, 'ครึ่งหนึ่งของ 2 ชั่วโมง');
  });

  await t.test('ค่าบริหารตามรถที่วิ่งจริง: ล็อกทั้งสองอัตราตอนได้งาน · เปลี่ยนอัตราทีหลังไม่กระทบ · ส่วนแบ่งเจ้าของคิวของงานเสนอราคา', async () => {
    const e = await seen(A, (await book()).job_id); assert.deepEqual([e.truck_tier, e.fee_estimate.fee_percent, e.fee_other.fee_percent], ['regular', 5, 10]);
    const run = async (o, v, d, price) => {
      const { job_id: id } = await book(); if (o === X) await call(S.tok, 'POST', `${T}/jobs/${id}/open-all`, {}); const b = await bid(o, id, price);
      await call(S.tok, 'POST', `${T}/jobs/${id}/award`, { bid_id: b.bid_id }); return { id, assign: (x) => call(o.tok, 'POST', `${T}/carrier/jobs/${id}/assign`, { carrier_vehicle_id: x || v, driver_id: d }) };
    };
    const a = await run(A, aReg, da, 4000); let m = await mineOf(A, a.id); assert.deepEqual([m.fee_percent, m.fee_amount], [5, 200]);
    // แก้อัตราหลังได้งาน: ไม่มีผลกับงานนี้
    const cur = (await call(ADMIN, 'GET', '/admin/transport-pricing')).fee_rules.filter((r) => r.carrier_org_id === A.id); assert.equal(cur.length, 2);
    assert.equal((await call(ADMIN, 'POST', F, { job_type: 'all', carrier_org_id: A.id, truck_tier: 'general', fee_percent: 12 }, 409)).error, 'fee_rule_exists');
    await call(ADMIN, 'PUT', `${F}/${cur.find((r) => r.truck_tier === 'general').rule_id}`, { job_type: 'all', carrier_org_id: A.id, truck_tier: 'general', fee_percent: 12 });
    await a.assign(aGen); m = await mineOf(A, a.id); assert.deepEqual([m.truck_tier, m.fee_percent, m.fee_amount, m.net_amount], ['general', 10, 400, 3600]);
    await a.assign(aReg); m = await mineOf(A, a.id); assert.deepEqual([m.truck_tier, m.fee_percent, m.fee_amount], ['regular', 5, 200]);
    const x = await run(X, xGen, dx, 3000); await x.assign(); m = await mineOf(X, x.id); assert.deepEqual([m.fee_percent, m.fee_amount], [10, 300]);
    // ส่งถึงและรับของแล้ว: ส่วนแบ่ง 80% ของค่าบริหารให้เจ้าของคิว เฉพาะงานที่รถในคิววิ่ง
    await call(ADMIN, 'PUT', '/admin/transport-finance/share-rules', { kind: 'queue', target_id: queue, percent: 80 });
    for (const [o, k] of [[A, a], [X, x]]) { for (const s of ['picked_up', 'in_transit', 'delivered']) await call(o.tok, 'POST', `${T}/carrier/jobs/${k.id}/status`, { status: s }); await call(S.tok, 'POST', `${T}/jobs/${k.id}/confirm-received`, { received_by: 'ผู้รับ' }); }
    const fs = (await db.query('SELECT job_id, kind, org_id, percent::float8 AS percent, amount::float8 AS amount FROM logistics.fee_share WHERE job_id = ANY($1::uuid[])', [[a.id, x.id]])).rows;
    assert.deepEqual(fs, [{ job_id: a.id, kind: 'queue', org_id: OWN.id, percent: 80, amount: 160 }]);
  });

  await t.test('หน้าแอดมิน: ตั้งค่าบริหารสองแบบ · ว่าง = ใช้อัตรากลาง · อัตรากลางเปลี่ยนเป็นอัตราเฉพาะไม่ได้ · สิทธิ์', async () => {
    const U = '/admin/truck-tiers'; await call(A.tok, 'GET', U, undefined, 403);
    const s = await call(ADMIN, 'GET', U); assert.equal(s.bid_regular_minutes, 15); assert.ok(s.counts.regular >= 2); assert.ok(s.special.some((r) => r.carrier_name.includes(tag)));
    const common = s.fee.common; const three = (x) => [x.fee.common, x.fee.regular, x.fee.general, x.fee.first]; // ตั้งเท่าอัตรากลาง = ไม่กระทบไฟล์ทดสอบอื่น
    const on = await call(ADMIN, 'PUT', `${U}/settings`, { fee: { regular: common, general: common }, bid_regular_minutes: 15, share: { member: 0 } }); assert.deepEqual(three(on), [common, common, common, false], 'ไม่ติ๊ก = ยังไม่แทนอัตราตามบริการ');
    const lead = await call(ADMIN, 'PUT', `${U}/settings`, { fee: { regular: common, general: common }, fee_first: true }); assert.equal(lead.fee.first, true); assert.equal((await call(ADMIN, 'PUT', `${U}/settings`, { fee: { regular: common, general: common } })).fee.first, true, 'ไม่ส่ง = คงเดิม');
    assert.equal((await call(ADMIN, 'PUT', `${U}/settings`, { fee: { regular: 21 } }, 400)).field, 'fee_regular');
    assert.equal((await call(ADMIN, 'PUT', `${U}/settings`, { bid_regular_minutes: 1.5 }, 400)).field, 'bid_regular_minutes');
    const off = await call(ADMIN, 'PUT', `${U}/settings`, { fee: { regular: '', general: '' } }); assert.deepEqual(three(off), [common, null, null, false]);
    const def = (await call(ADMIN, 'GET', '/admin/transport-pricing')).fee_rules.find((r) => r.job_type === 'all' && !r.carrier_org_id && r.truck_tier === 'all');
    assert.equal((await call(ADMIN, 'PUT', `${F}/${def.rule_id}`, { job_type: 'all', truck_tier: 'regular', fee_percent: 5 }, 409)).error, 'default_fee_rule_required');
    const D = require('../src/lib/adminDuty'); // eslint-disable-line global-require
    assert.deepEqual([D.allowed(['transport'], 'PUT', `${U}/settings`), D.allowed(['finance'], 'PUT', `${U}/settings`), D.allowed(['transport'], 'PUT', `${U}/vehicles/x`), D.allowed(['market'], 'GET', U)], [false, true, true, false]);
  });
});
