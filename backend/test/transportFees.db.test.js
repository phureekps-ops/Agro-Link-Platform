/*
 * End-to-end: Transport Network ระยะ 1 ส่วนที่ 3 — ค่าธรรมเนียมที่ผู้ขนส่งชำระให้ AgroLink (grant_transport_network_p3.sql)
 *  - งานเรียกรถส่งถึง → เกิดยอดค่าธรรมเนียม (อัตราที่ล็อกตอนได้งาน) ครั้งเดียว · ก่อนส่งถึงไม่เกิด
 *  - ใบแจ้งยอดรายเดือน + QR พร้อมเพย์ยอดค้างชำระ · แจ้งโอนหลายรายการครั้งเดียว → ทีมงานยืนยัน
 *  - ค้างเกินกำหนด + วันผ่อนผัน → รับงาน/เสนอราคาใหม่ไม่ได้ (งานเรียกรถ + ประมูลรวมออเดอร์) · ปิดการระงับ/ยกเว้นยอด → กลับมารับได้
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

test('ค่าธรรมเนียมงานเรียกรถ: เกิดยอดเมื่อส่งถึง → ใบแจ้งยอด + QR → แจ้งโอน → ค้างเกินกำหนดระงับงานใหม่', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `tf-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `tf-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  const cfg0 = (await db.query('SELECT promptpay_id, promptpay_name, overdue_grace_days, block_on_overdue FROM procurement.transport_fee_config WHERE id')).rows[0];
  t.after(async () => {
    await db.query('UPDATE procurement.transport_fee_config SET promptpay_id = $1, promptpay_name = $2, overdue_grace_days = $3, block_on_overdue = $4 WHERE id',
      [cfg0.promptpay_id, cfg0.promptpay_name, cfg0.overdue_grace_days, cfg0.block_on_overdue]);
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
  const L = await org('Logistics', 'ขนส่งค่าธรรมเนียม');
  const BUY = await org('Buyer', 'ร้านเรียกรถ');
  await db.query(`UPDATE procurement.freight_pricing_rule SET active = false WHERE active AND vehicle_class = 'pickup_reefer'`);
  await db.query(`INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, base_price, created_by) VALUES ('pickup_reefer', 0, 2000, 'test')`);
  await db.query(`UPDATE procurement.transport_fee_rule SET active = false WHERE active AND (job_type = 'direct' OR carrier_org_id IS NOT NULL)`);
  await db.query(`INSERT INTO procurement.transport_fee_rule (job_type, carrier_org_id, fee_percent, before_service, created_by) VALUES ('all', $1, 4, true, 'test')`, [L.id]);

  // ---- ทีมงานตั้งพร้อมเพย์ + ผ่อนผัน 7 วัน + ระงับงานใหม่
  assert.equal((await call(ADMIN, 'PUT', '/admin/transport-fee-config', { promptpay_id: '12345', overdue_grace_days: 7 }, 400)).field, 'promptpay_id');
  assert.equal((await call(ADMIN, 'PUT', '/admin/transport-fee-config', { promptpay_id: '0812345678', overdue_grace_days: 100 }, 400)).field, 'overdue_grace_days');
  const cfg = await call(ADMIN, 'PUT', '/admin/transport-fee-config', { promptpay_id: '0105555555555', promptpay_name: 'บริษัท ภักดี คอร์ปอเรชั่น จำกัด', overdue_grace_days: 7, block_on_overdue: true });
  assert.equal(cfg.promptpay_id, '0105555555555');
  assert.equal((await call(ADMIN, 'GET', '/admin/transport-fee-config')).overdue_grace_days, 7);
  await call(L.tok, 'PUT', '/admin/transport-fee-config', {}, 403);

  const drv = await call(L.tok, 'POST', '/logistics/drivers', { full_name: 'นายขับ ค่าธรรมเนียม', phone: '0861112233', license_no: '12345678', license_expires_on: '2035-01-01' }, 201);
  const veh = await call(L.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Pickup', license_plate: `9ฮฮ ${tag.slice(0, 4)}`, capacity_ton: 3, wheel_class: 'pickup', is_refrigerated: true }, 201);
  const jobBody = {
    cargo_type: 'vegetable_fruit', cargo_desc: 'ผักสด 30 ลัง', weight_tons: 1, vehicle_class: 'pickup_reefer', temp_min_c: 2, temp_max_c: 8,
    origin: { address: 'ตลาดไท', province: 'ปทุมธานี', lat: 14.0796, lng: 100.6205, contact_name: 'ผู้ส่ง', contact_phone: '0811111111' },
    destination: { address: 'ร้านอาหาร', province: 'กรุงเทพมหานคร', lat: 13.7563, lng: 100.5018, receiver_name: 'ผู้รับ', receiver_phone: '0822222222' },
    pickup_date: day(1), payer: 'requester', payment_method: 'transfer', pricing_mode: 'fixed',
  };
  async function runJob() {
    const j = await call(BUY.tok, 'POST', '/transport-network/jobs', jobBody, 201);
    await call(L.tok, 'POST', `/transport-network/carrier/jobs/${j.job_id}/accept`, {});
    await call(L.tok, 'POST', `/transport-network/carrier/jobs/${j.job_id}/assign`, { carrier_vehicle_id: veh.carrier_vehicle_id, driver_id: drv.driver_id });
    for (const s of ['picked_up', 'in_transit']) await call(L.tok, 'POST', `/transport-network/carrier/jobs/${j.job_id}/status`, { status: s }); // eslint-disable-line no-await-in-loop
    return j;
  }
  const charge = async (jobId) => (await db.query('SELECT * FROM procurement.transport_fee_charge WHERE job_id = $1', [jobId])).rows;

  // ---- 1) ยังไม่ส่งถึง = ไม่มียอด · ส่งถึง = ยอด 4% ของ 2,000 = 80 ครั้งเดียว
  const j1 = await runJob();
  assert.equal((await charge(j1.job_id)).length, 0);
  await call(L.tok, 'POST', `/transport-network/carrier/jobs/${j1.job_id}/status`, { status: 'delivered' });
  let ch = await charge(j1.job_id);
  assert.equal(ch.length, 1);
  assert.deepEqual([Number(ch[0].base_amount), Number(ch[0].fee_percent), Number(ch[0].fee_amount), ch[0].status, ch[0].carrier_org_id], [2000, 4, 80, 'due', L.id]);
  await db.query(`UPDATE procurement.transport_job SET status = 'delivered' WHERE job_id = $1`, [j1.job_id]);
  assert.equal((await charge(j1.job_id)).length, 1);

  // ---- 2) ใบแจ้งยอด + QR พร้อมเพย์ (ยอดค้างทั้งหมดของผู้ขนส่งรายนี้)
  const j2 = await runJob();
  await call(L.tok, 'POST', `/transport-network/carrier/jobs/${j2.job_id}/status`, { status: 'delivered' });
  const month = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 7);
  const st = await call(L.tok, 'GET', `/transport-network/carrier/fees?month=${month}`);
  assert.equal(st.outstanding_due, 160);
  assert.equal(st.charges.length, 2);
  assert.ok(st.charges.every((c) => c.description.startsWith('งานเรียกรถ TJ-')));
  assert.deepEqual(st.months.find((m) => m.month === month), { month, total: 160, due: 160 });
  assert.equal(st.promptpay.amount, 160);
  assert.match(st.promptpay.payload, /^000201010212.*0213010555555555553037645406160\.006304[0-9A-F]{4}$|^000201010212.*5406160\.006304[0-9A-F]{4}$/);
  assert.ok(st.promptpay.payload.includes('0213' + '0105555555555'));
  assert.match(st.promptpay.qr_svg, /^<svg/);
  assert.equal(st.promptpay.name, 'บริษัท ภักดี คอร์ปอเรชั่น จำกัด');
  assert.equal(st.blocked, false);
  assert.equal((await call(L.tok, 'GET', '/transport-network/carrier/fees?month=2026-13', undefined, 400)).field, 'month');
  await call(BUY.tok, 'GET', '/transport-network/carrier/fees', undefined, 403);
  // ยอดเดิมของประมูลรวมออเดอร์ (หน้าเดิม) แสดงยอดงานเรียกรถด้วย
  const old = await call(L.tok, 'GET', '/procurement/transport-fees/mine');
  assert.ok(old.charges.find((c) => c.job_id === j1.job_id && c.product_description.startsWith('งานเรียกรถ')));

  // ---- 3) แจ้งโอนรวม 2 รายการ → ทีมงานยืนยัน 1 ปฏิเสธ 1
  const ids = st.charges.map((c) => c.charge_id);
  assert.equal((await call(L.tok, 'POST', '/transport-network/carrier/fees/report', { charge_ids: [...ids, crypto.randomUUID()], paid_on: day(0), bank_ref: 'KB123' }, 404)).error, 'charge_not_found');
  assert.equal((await call(L.tok, 'POST', '/transport-network/carrier/fees/report', { charge_ids: ids, paid_on: day(1), bank_ref: 'KB123' }, 400)).field, 'paid_on');
  const rep = await call(L.tok, 'POST', '/transport-network/carrier/fees/report', { charge_ids: ids, paid_on: day(0), bank_ref: 'KB-20261215-01' });
  assert.deepEqual([rep.reported, rep.total], [2, 160]);
  assert.equal((await call(L.tok, 'POST', '/transport-network/carrier/fees/report', { charge_ids: ids, paid_on: day(0), bank_ref: 'KB1' }, 409)).error, 'charge_not_due');
  const adminList = await call(ADMIN, 'GET', '/admin/transport-fees/charges?status=reported');
  const mineAdmin = adminList.filter((c) => ids.includes(c.charge_id));
  assert.equal(mineAdmin.length, 2);
  assert.ok(mineAdmin.every((c) => c.product_description.startsWith('งานเรียกรถ') && c.seller_name.startsWith('ร้านเรียกรถ')));
  await call(ADMIN, 'POST', `/admin/transport-fees/charges/${ids[0]}/confirm`, { note: 'ยอดเข้าแล้ว' });
  await call(ADMIN, 'POST', `/admin/transport-fees/charges/${ids[1]}/reject`, { note: 'ไม่พบยอดโอน' });
  const st2 = await call(L.tok, 'GET', '/transport-network/carrier/fees');
  assert.equal(st2.outstanding_due, 80);

  // ---- 4) ค้างเกินกำหนด + 7 วัน → ระงับงานใหม่
  await db.query(`UPDATE procurement.transport_fee_charge SET due_date = $2::date - 8 WHERE charge_id = $1`, [ids[1], day(0)]);
  const st3 = await call(L.tok, 'GET', '/transport-network/carrier/fees');
  assert.deepEqual([st3.overdue, st3.blocked], [80, true]);
  const j3 = await call(BUY.tok, 'POST', '/transport-network/jobs', jobBody, 201);
  const blocked = await call(L.tok, 'POST', `/transport-network/carrier/jobs/${j3.job_id}/accept`, {}, 403);
  assert.deepEqual([blocked.error, blocked.overdue_amount], ['transport_fee_overdue', 80]);
  const board = await call(L.tok, 'GET', '/transport-network/carrier/jobs');
  assert.deepEqual([board.fee_blocked, board.overdue_amount, board.open.length], [true, 80, 0]);
  // ดูประกาศรวมออเดอร์ได้ (หน้าเดียวกันมีรายการค้างให้แจ้งโอน) แต่เสนอค่าขนส่งใหม่ไม่ได้
  await call(L.tok, 'GET', '/procurement/transport/announcements');
  const offer = (expect) => call(L.tok, 'PUT', `/procurement/transport/announcements/${crypto.randomUUID()}/offer`,
    { origin_province: 'ปทุมธานี', prices: [{ destination_id: crypto.randomUUID(), price: 500 }] }, expect);
  assert.equal((await offer(403)).error, 'transport_fee_overdue');
  // งานที่ได้รับแล้วยังทำต่อได้ · ยังเห็นใบแจ้งยอด
  await call(L.tok, 'POST', `/transport-network/carrier/jobs/${j1.job_id}/payment-received`, {});
  // ผ่อนผันยังไม่หมด (เกินกำหนด 6 วัน) → ไม่ระงับ
  await db.query(`UPDATE procurement.transport_fee_charge SET due_date = $2::date - 6 WHERE charge_id = $1`, [ids[1], day(0)]);
  assert.equal((await offer(404)).error, 'group_buy_auction_not_found');
  await db.query(`UPDATE procurement.transport_fee_charge SET due_date = $2::date - 8 WHERE charge_id = $1`, [ids[1], day(0)]);
  // ทีมงานปิดการระงับ → รับงานได้ · เปิดคืน → ระงับ · ยกเว้นยอด → รับงานได้
  await call(ADMIN, 'PUT', '/admin/transport-fee-config', { promptpay_id: '0105555555555', overdue_grace_days: 7, block_on_overdue: false });
  assert.equal((await offer(404)).error, 'group_buy_auction_not_found');
  await call(ADMIN, 'PUT', '/admin/transport-fee-config', { promptpay_id: '0105555555555', overdue_grace_days: 7, block_on_overdue: true });
  await call(L.tok, 'POST', `/transport-network/carrier/jobs/${j3.job_id}/accept`, {}, 403);
  await call(ADMIN, 'POST', `/admin/transport-fees/charges/${ids[1]}/waive`, { note: 'ยกเว้นช่วงนำร่อง' });
  await call(L.tok, 'POST', `/transport-network/carrier/jobs/${j3.job_id}/accept`, {});

  await db.query(`UPDATE procurement.freight_pricing_rule SET active = false WHERE active AND vehicle_class = 'pickup_reefer' AND created_by = 'test'`);
  await db.query('UPDATE procurement.transport_fee_rule SET active = false WHERE active AND carrier_org_id = $1', [L.id]);
});
