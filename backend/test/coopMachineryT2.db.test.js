/*
 * End-to-end: แพ็กเกจพอร์ทัลสหกรณ์ T2 (grant_coop_machinery_t2.sql) — real HTTP API + real PostgreSQL
 * สหกรณ์จองเครื่องจักรกลแทนสมาชิก (ทุกแพ็กเกจ) · สมาชิกจองเอง = ผูกสหกรณ์ · ผู้ให้บริการบันทึกงานเสร็จ → ค่าธรรมเนียม 5% ·
 * แจ้งโอน → ทีมงานยืนยัน → ส่วนแบ่งสหกรณ์ 50% รอโอน → ทีมงานโอนพร้อมเลขอ้างอิง · ยกเว้น = ส่วนแบ่งเป็นโมฆะ · อัตราตั้งได้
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

test('แพ็กเกจสหกรณ์ T2: เรียกใช้เครื่องจักรกลผ่านสหกรณ์ · ค่าธรรมเนียม 5% จากผู้ให้บริการ · ส่วนแบ่ง 50% ให้สหกรณ์ · ทีมงานโอนส่วนแบ่ง', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `t2-${crypto.randomBytes(8).toString('hex')}`;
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
  const C = await org('Cooperative', 'สหกรณ์การเกษตรทดสอบเครื่องจักร');
  const C2 = await org('Cooperative', 'สหกรณ์ที่สองทดสอบเครื่องจักร');
  const M = await org('MachineryService', 'รถเกี่ยวทดสอบ');
  await db.query(`INSERT INTO partner.vendor_profile (org_id, business_registration_no, commercial_status) VALUES ($1, $2, 'active') ON CONFLICT DO NOTHING`, [M.id, `M${M.id.slice(0, 12)}`]);
  const B = await org('Buyer', 'ผู้รับซื้อทั่วไป');
  async function farmer(name, coops) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.farmer (farmer_id, national_id_hash, full_name, phone, region_code, trust_score, status, farmer_code)
                    VALUES ($1,$2,$3,$4,'TH-40',50,'active',$5)`,
    [id, crypto.randomBytes(16).toString('hex'), `${name} ${tag}`, `08${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, `F${tag}${crypto.randomBytes(3).toString('hex')}`]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('farmer',$1,'farmer.self') ON CONFLICT DO NOTHING`, [id]).catch(() => {});
    for (const co of coops) await db.query("SELECT identity.link_farmer_to_org($1,$2,'organization',$2,'test')", [id, co.id]);
    return { id, tok: jwt.sign({ subjectType: 'farmer', subjectId: id }, JWT_SECRET) };
  }
  const F1 = await farmer('สมาชิกหนึ่ง', [C]);
  const F2 = await farmer('สมาชิกสองสหกรณ์', [C, C2]);
  const F3 = await farmer('ไม่ใช่สมาชิก', []);
  const old = (await db.query('SELECT fee_percent, coop_share_percent, due_days, payment_instructions FROM procurement.machinery_fee_setting WHERE id = 1')).rows[0];
  await db.query('UPDATE procurement.machinery_fee_setting SET fee_percent = 5, coop_share_percent = 50 WHERE id = 1');
  try {
    let listing; let bk1; let bk2; let bk3;
    await t.test('ผู้ให้บริการตั้งราคา → สหกรณ์เห็นรายการ (ราคาตามประกาศ) · สมาชิกค้นได้ · องค์กรอื่นใช้ไม่ได้', async () => {
      await call(M.tok, 'PUT', '/machinery/rate-card', { prices: { harvesting: 600 } });
      const p = await call(C.tok, 'GET', '/coop-machinery/providers?service_type=harvesting');
      assert.deepEqual([p.fee_percent, p.coop_share_percent], [5, 50]);
      listing = p.providers.find((x) => x.org_id === M.id);
      assert.ok(listing, 'listing visible');
      assert.equal(Number(listing.unit_price), 600);
      const mem = await call(C.tok, 'GET', `/coop-machinery/members?q=${encodeURIComponent('สมาชิก')}`);
      assert.deepEqual(mem.filter((x) => [F1.id, F2.id, F3.id].includes(x.farmer_id)).map((x) => x.farmer_id).sort(), [F1.id, F2.id].sort());
      await call(B.tok, 'GET', '/coop-machinery/providers', undefined, 403);
      await call(C.tok, 'GET', '/coop-machinery/providers?service_type=x', undefined, 400);
      // ใช้ได้ทุกแพ็กเกจ: สหกรณ์แพ็กเกจฟรีก็จองได้
      await call(ADMIN, 'PUT', `/admin/coop-plans/${C.id}`, { tier: 'free', note: 'T2 test' });
    });

    await t.test('สหกรณ์จองแทนสมาชิก · ไม่ใช่สมาชิก = 400 · ยกเลิกได้เฉพาะงานที่สหกรณ์จองและยังรอ', async () => {
      await call(C.tok, 'POST', '/coop-machinery/bookings', { listing_id: listing.listing_id, farmer_id: F3.id, preferred_date: day(3) }, 400);
      await call(C.tok, 'POST', '/coop-machinery/bookings', { listing_id: listing.listing_id, farmer_id: F1.id, preferred_date: day(-1) }, 400);
      bk1 = await call(C.tok, 'POST', '/coop-machinery/bookings', { listing_id: listing.listing_id, farmer_id: F1.id, preferred_date: day(3), quantity_note: '20 ไร่', staff_name: 'นายจัดคิว' }, 201);
      assert.deepEqual([bk1.booked_by, bk1.coop_org_id, bk1.status], ['coop', C.id, 'Requested']);
      const tmp = await call(C.tok, 'POST', '/coop-machinery/bookings', { listing_id: listing.listing_id, farmer_id: F2.id, preferred_date: day(4) }, 201);
      await call(C.tok, 'POST', `/coop-machinery/bookings/${tmp.booking_id}/cancel`, {});
      await call(C.tok, 'POST', `/coop-machinery/bookings/${tmp.booking_id}/cancel`, {}, 409);
      await call(C2.tok, 'POST', `/coop-machinery/bookings/${bk1.booking_id}/cancel`, {}, 404);
      // ฝั่งเกษตรกรเห็นงานที่สหกรณ์จองให้
      const mine = await call(F1.tok, 'GET', '/farmer/machinery-bookings');
      assert.equal(mine.find((x) => x.booking_id === bk1.booking_id).coop_name, `สหกรณ์การเกษตรทดสอบเครื่องจักร ${tag}`);
    });

    await t.test('สมาชิกจองเอง: สหกรณ์เดียว = ผูกอัตโนมัติ · หลายสหกรณ์ต้องเลือก · เลือกสหกรณ์ที่ไม่ได้เป็นสมาชิก = 400', async () => {
      const coops = await call(F2.tok, 'GET', '/farmer/machinery-coops');
      assert.equal(coops.length, 2);
      bk2 = await call(F1.tok, 'POST', '/farmer/machinery-bookings', { listing_id: listing.listing_id, preferred_date: day(5) }, 201);
      assert.equal(bk2.coop_org_id, C.id);
      const none = await call(F2.tok, 'POST', '/farmer/machinery-bookings', { listing_id: listing.listing_id, preferred_date: day(5) }, 201);
      assert.equal(none.coop_org_id, null);
      bk3 = await call(F2.tok, 'POST', '/farmer/machinery-bookings', { listing_id: listing.listing_id, preferred_date: day(6), coop_org_id: C2.id }, 201);
      assert.equal(bk3.coop_org_id, C2.id);
      await call(F3.tok, 'POST', '/farmer/machinery-bookings', { listing_id: listing.listing_id, preferred_date: day(6), coop_org_id: C.id }, 400);
      const solo = await call(F3.tok, 'POST', '/farmer/machinery-bookings', { listing_id: listing.listing_id, preferred_date: day(6) }, 201);
      assert.equal(solo.coop_org_id, null);
      const list = await call(C.tok, 'GET', '/coop-machinery/bookings');
      assert.deepEqual(list.map((x) => x.booking_id).filter((id) => [bk1.booking_id, bk2.booking_id, bk3.booking_id].includes(id)).sort(), [bk1.booking_id, bk2.booking_id].sort());
      await call(C.tok, 'POST', `/coop-machinery/bookings/${bk2.booking_id}/cancel`, {}, 409);
    });

    let ch1;
    await t.test('ผู้ให้บริการรับงาน → บันทึกงานเสร็จ 10,000 บาท → ค่าธรรมเนียม 500 · ส่วนแบ่งสหกรณ์ 250 (สะสม)', async () => {
      await call(M.tok, 'POST', `/machinery/bookings/${bk1.booking_id}/complete`, { amount: 10000, completed_on: day(0) }, 409);
      await call(M.tok, 'POST', `/machinery/bookings/${bk1.booking_id}/accept`, {});
      await call(M.tok, 'POST', `/machinery/bookings/${bk1.booking_id}/complete`, { amount: 0, completed_on: day(0) }, 400);
      await call(M.tok, 'POST', `/machinery/bookings/${bk1.booking_id}/complete`, { amount: 10000, completed_on: day(2) }, 400);
      const done = await call(M.tok, 'POST', `/machinery/bookings/${bk1.booking_id}/complete`, { amount: 10000, completed_on: day(0), note: 'เกี่ยว 20 ไร่' });
      ch1 = done.fee_charge;
      assert.match(ch1.charge_no, /^AGL-MCH-\d{4}-\d{6}$/);
      assert.deepEqual([Number(ch1.fee_amount), Number(ch1.coop_share_amount), ch1.coop_org_id, ch1.status], [500, 250, C.id, 'due']);
      await call(M.tok, 'POST', `/machinery/bookings/${bk1.booking_id}/complete`, { amount: 10000, completed_on: day(0) }, 409);
      // bk3 (สหกรณ์ที่สอง) เสร็จด้วย 4,000 → ค่าธรรมเนียม 200 · ส่วนแบ่ง 100
      await call(M.tok, 'POST', `/machinery/bookings/${bk3.booking_id}/accept`, {});
      await call(M.tok, 'POST', `/machinery/bookings/${bk3.booking_id}/complete`, { amount: 4000, completed_on: day(0) });
      const fees = await call(M.tok, 'GET', '/machinery/fees');
      assert.equal(fees.fee_percent, 5);
      assert.ok(fees.charges.some((x) => x.charge_id === ch1.charge_id));
      assert.ok(fees.outstanding >= 700);
      const bl = await call(M.tok, 'GET', '/machinery/bookings');
      const b1 = bl.find((x) => x.booking_id === bk1.booking_id);
      assert.deepEqual([b1.status, Number(b1.completed_amount), b1.fee_status, b1.booked_by], ['Completed', 10000, 'due', 'coop']);
      const rev = await call(C.tok, 'GET', '/coop-machinery/revenue');
      assert.deepEqual([rev.accrued, rev.payable, rev.paid], [250, 0, 0]);
      const cl = await call(C.tok, 'GET', '/coop-machinery/bookings?status=Completed');
      assert.equal(cl.find((x) => x.booking_id === bk1.booking_id).share_status, 'accrued');
      const fm = await call(F1.tok, 'GET', '/farmer/machinery-bookings');
      assert.equal(Number(fm.find((x) => x.booking_id === bk1.booking_id).completed_amount), 10000);
    });

    await t.test('ผู้ให้บริการแจ้งโอน → ทีมงานปฏิเสธ/ยืนยัน → ส่วนแบ่งรอโอน → โอนให้สหกรณ์พร้อมเลขอ้างอิง · ยกเว้นค่าธรรมเนียม = ส่วนแบ่งเป็นโมฆะ', async () => {
      await call(M.tok, 'POST', `/machinery/fees/${ch1.charge_id}/report`, { paid_on: day(0), bank_ref: 'x' }, 400);
      await call(B.tok, 'POST', `/machinery/fees/${ch1.charge_id}/report`, { paid_on: day(0), bank_ref: 'KB123' }, 403);
      await call(M.tok, 'POST', `/machinery/fees/${ch1.charge_id}/report`, { paid_on: day(0), bank_ref: 'KB123' });
      await call(M.tok, 'POST', `/machinery/fees/${ch1.charge_id}/report`, { paid_on: day(0), bank_ref: 'KB123' }, 409);
      const q = await call(ADMIN, 'GET', '/admin/machinery-fees/charges?status=reported');
      assert.ok(q.some((x) => x.charge_id === ch1.charge_id && x.coop_name));
      await call(ADMIN, 'POST', `/admin/machinery-fees/charges/${ch1.charge_id}/reject`, {}, 400);
      await call(ADMIN, 'POST', `/admin/machinery-fees/charges/${ch1.charge_id}/reject`, { note: 'ยอดไม่ตรง' });
      await call(M.tok, 'POST', `/machinery/fees/${ch1.charge_id}/report`, { paid_on: day(0), bank_ref: 'KB124' });
      await call(C.tok, 'POST', '/admin/coop-fee-payouts', { coop_org_id: C.id, paid_on: day(0), bank_ref: 'X1' }, 403);
      await call(ADMIN, 'POST', '/admin/coop-fee-payouts', { coop_org_id: C.id, paid_on: day(0), bank_ref: 'SCB-1' }, 409);
      const ok = await call(ADMIN, 'POST', `/admin/machinery-fees/charges/${ch1.charge_id}/confirm`, {});
      assert.deepEqual([ok.status, ok.share_status], ['paid', 'payable']);
      let rev = await call(C.tok, 'GET', '/coop-machinery/revenue');
      assert.deepEqual([rev.accrued, rev.payable, rev.paid], [0, 250, 0]);
      const shares = await call(ADMIN, 'GET', '/admin/coop-fee-shares');
      assert.deepEqual(shares.filter((x) => [C.id, C2.id].includes(x.coop_org_id)).map((x) => [x.coop_org_id, x.payable, x.accrued]).sort(),
        [[C.id, 250, 0], [C2.id, 0, 100]].sort());
      await call(ADMIN, 'POST', '/admin/coop-fee-payouts', { coop_org_id: C.id, paid_on: day(1), bank_ref: 'SCB-1' }, 400);
      const p = await call(ADMIN, 'POST', '/admin/coop-fee-payouts', { coop_org_id: C.id, paid_on: day(0), bank_ref: 'SCB-1', note: 'ส่วนแบ่งเดือนนี้' }, 201);
      assert.match(p.payout_no, /^AGL-CPO-\d{4}-\d{5}$/);
      assert.deepEqual([Number(p.amount), p.charges], [250, 1]);
      await call(ADMIN, 'POST', '/admin/coop-fee-payouts', { coop_org_id: C.id, paid_on: day(0), bank_ref: 'SCB-2' }, 409);
      rev = await call(C.tok, 'GET', '/coop-machinery/revenue');
      assert.deepEqual([rev.accrued, rev.payable, rev.paid, rev.payouts[0].payout_no], [0, 0, 250, p.payout_no]);
      const cl = await call(C.tok, 'GET', '/coop-machinery/bookings');
      const b1 = cl.find((x) => x.booking_id === bk1.booking_id);
      assert.deepEqual([b1.share_status, b1.payout_no], ['paid', p.payout_no]);
      const pl = await call(ADMIN, 'GET', `/admin/coop-fee-payouts?coop_org_id=${C.id}`);
      assert.equal(pl[0].payout_no, p.payout_no);
      // ยกเว้นค่าธรรมเนียมของสหกรณ์ที่สอง → ส่วนแบ่งเป็นโมฆะ
      const ch3 = (await call(ADMIN, 'GET', '/admin/machinery-fees/charges?status=due')).find((x) => x.booking_id === bk3.booking_id);
      await call(ADMIN, 'POST', `/admin/machinery-fees/charges/${ch3.charge_id}/waive`, { note: 'ช่วงนำร่อง' });
      await call(ADMIN, 'POST', `/admin/machinery-fees/charges/${ch1.charge_id}/waive`, { note: 'x' }, 409);
      const r2 = await call(C2.tok, 'GET', '/coop-machinery/revenue');
      assert.deepEqual([r2.accrued, r2.payable, r2.paid], [0, 0, 0]);
      assert.equal((await call(C2.tok, 'GET', '/coop-machinery/bookings')).find((x) => x.booking_id === bk3.booking_id).share_status, 'void');
    });

    await t.test('ทีมงานตั้งอัตรา: ค่าธรรมเนียม 0% = ไม่สร้างยอด · ส่วนแบ่งใหม่ใช้กับงานใหม่เท่านั้น', async () => {
      await call(ADMIN, 'PUT', '/admin/machinery-fees/settings', { fee_percent: 25, coop_share_percent: 50, due_days: 15 }, 400);
      await call(ADMIN, 'PUT', '/admin/machinery-fees/settings', { fee_percent: 5, coop_share_percent: 101, due_days: 15 }, 400);
      await call(C.tok, 'PUT', '/admin/machinery-fees/settings', { fee_percent: 5, coop_share_percent: 50, due_days: 15 }, 403);
      const s = await call(ADMIN, 'PUT', '/admin/machinery-fees/settings', { fee_percent: 0, coop_share_percent: 40, due_days: 10, payment_instructions: 'โอนเข้าบัญชี AgroLink' });
      assert.deepEqual([Number(s.fee_percent), Number(s.coop_share_percent), s.due_days], [0, 40, 10]);
      const b = await call(C.tok, 'POST', '/coop-machinery/bookings', { listing_id: listing.listing_id, farmer_id: F1.id, preferred_date: day(7) }, 201);
      await call(M.tok, 'POST', `/machinery/bookings/${b.booking_id}/accept`, {});
      const d = await call(M.tok, 'POST', `/machinery/bookings/${b.booking_id}/complete`, { amount: 3000, completed_on: day(0) });
      assert.equal(d.fee_charge, null);
      await call(ADMIN, 'PUT', '/admin/machinery-fees/settings', { fee_percent: 4, coop_share_percent: 40, due_days: 10 });
      const b2 = await call(C.tok, 'POST', '/coop-machinery/bookings', { listing_id: listing.listing_id, farmer_id: F1.id, preferred_date: day(7) }, 201);
      await call(M.tok, 'POST', `/machinery/bookings/${b2.booking_id}/accept`, {});
      const d2 = await call(M.tok, 'POST', `/machinery/bookings/${b2.booking_id}/complete`, { amount: 2500, completed_on: day(0) });
      assert.deepEqual([Number(d2.fee_charge.fee_amount), Number(d2.fee_charge.coop_share_amount)], [100, 40]);
    });
  } finally {
    await db.query('UPDATE procurement.machinery_fee_setting SET fee_percent = $1, coop_share_percent = $2, due_days = $3, payment_instructions = $4 WHERE id = 1',
      [old.fee_percent, old.coop_share_percent, old.due_days, old.payment_instructions]);
  }
});
