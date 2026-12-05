/*
 * End-to-end: หักค่าธรรมเนียมอัตโนมัติ (ระยะ 2 ส่วน C, grant_platform_fee_auto.sql)
 *  - งานขนส่งส่งถึง → ยอดค่าธรรมเนียมขนส่ง 5% ของผู้ขนส่ง
 *  - ผู้ขายจ่ายค่าขนส่งผ่าน ledger → ผู้ขนส่งได้เต็ม แล้วหัก 5% เข้าบัญชีแพลตฟอร์มอัตโนมัติ (ยอดที่แจ้งโอนแล้วไม่หักซ้ำ)
 *  - จ่ายนอกระบบ → ผู้ขนส่งแจ้งโอน → ทีมงานปฏิเสธ/ยืนยัน
 *  - ผู้ซื้อจ่ายใบแจ้งหนี้ผ่าน ledger → ค่าธรรมเนียมการขายหักจากผู้ขายอัตโนมัติ · นอกระบบ = รอแจ้งโอน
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

test('หักค่าธรรมเนียมอัตโนมัติ: ค่าขนส่ง 5% และค่าธรรมเนียมการขาย เมื่อเงินผ่านบัญชี AgroLink', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `pf-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `pf-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill();
    await db.end();
  });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
    await db.query('SELECT partner.activate_vendor($1)', [id]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const account = async (id) => (await db.query(`SELECT account_id FROM ledger.account WHERE owner_id = $1 AND account_type = 'vendor_settlement'`, [id])).rows[0].account_id;
  const balance = async (acct) => Number((await db.query(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE direction = 'credit'), 0) - COALESCE(SUM(amount) FILTER (WHERE direction = 'debit'), 0) AS b
       FROM ledger.journal_line WHERE account_id = $1`, [acct],
  )).rows[0].b);
  // เงินตั้งต้นในบัญชีทดสอบ (โอนจากบัญชีชำระภายนอกของแพลตฟอร์ม ยอมติดลบ)
  let ext = (await db.query(`SELECT account_id FROM ledger.account WHERE account_type = 'external_settlement' AND owner_type = 'platform' LIMIT 1`)).rows[0];
  if (!ext) ext = (await db.query(`INSERT INTO ledger.account (account_type, owner_type) VALUES ('external_settlement', 'platform') RETURNING account_id`)).rows[0];
  const fund = async (id, amount) => db.query(`SELECT ledger.transfer_funds($1, $2, $3, 'Adjustment', 'test funding', NULL, NULL, true)`, [ext.account_id, await account(id), amount]);
  const feeAcct = (await db.query('SELECT procurement.fee_revenue_account() AS a')).rows[0].a;
  const creditedFor = async (refId) => Number((await db.query(
    `SELECT COALESCE(SUM(l.amount), 0) AS s FROM ledger.journal_entry e JOIN ledger.journal_line l ON l.entry_id = e.entry_id
      WHERE e.reference_id = $1 AND l.account_id = $2 AND l.direction = 'credit'`, [refId, feeAcct],
  )).rows[0].s);

  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const A = await org('Cooperative', 'สหกรณ์หัวขบวน');
  const B = await org('Cooperative', 'สหกรณ์ผู้ซื้อ');
  const C = await org('Cooperative', 'สหกรณ์ผู้ซื้อสาม');
  const S = await org('InputSupplier', 'ผู้ขาย');
  const L = await org('Logistics', 'ผู้ขนส่ง');
  assert.ok(feeAcct, 'มีบัญชีรายได้ค่าธรรมเนียมของแพลตฟอร์ม');

  const addr = (n) => ({ delivery_address: `${n} หมู่ 3 ถนนมิตรภาพ ตำบลในเมือง`, delivery_province: 'ขอนแก่น', contact_name: `ผู้จัดการ ${n}`, contact_phone: '0812345678' });
  const gb = (await call(A.tok, 'POST', '/procurement/group-buys', {
    category: 'input_product', product_description: `ปุ๋ย ${tag}`, target_unit: 'ตัน', min_total_qty: 1, closes_at: new Date(Date.now() + 864e5).toISOString(),
  }, 201)).group_buy_id;
  await call(A.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 20, ...addr('A') }, 201);
  await call(B.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 3, ...addr('B') }, 201);
  await call(C.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 2, ...addr('C') }, 201);
  const aid = (await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { lead_org_id: A.id, duration_minutes: 60, seller_fee_percent: 2 }, 201)).auction.auction_id;

  const bk = {};
  const notes = {};
  await t.test('ผลประมูล → ผู้ขายเรียกใช้ผู้ขนส่ง 3 งาน (งานละผู้ซื้อ)', async () => {
    const ann = await call(L.tok, 'GET', `/procurement/group-buy-auctions/${aid}`);
    const offer = await call(L.tok, 'PUT', `/procurement/transport/announcements/${aid}/offer`, {
      origin_province: 'ระยอง', prices: ann.buyers.map((b) => ({ participant_id: b.participant_id, price: 4000 })),
    });
    await call(S.tok, 'POST', `/procurement/group-buy-auctions/${aid}/transport-selection`, { offer_id: offer.offer_id });
    await call(S.tok, 'POST', `/procurement/auctions/${aid}/bids`, { bid_price: 15000 }, 201);
    await db.query(`UPDATE procurement.auction SET starts_at = now() - interval '2 minutes', closes_at = now() - interval '1 minute' WHERE auction_id = $1`, [aid]);
    const u = `/procurement/group-buys/${gb}/award`;
    await call(A.tok, 'GET', u);
    for (const o of [A, B, C]) await call(o.tok, 'POST', `${u}/decision`, { decision: 'approve' }); // eslint-disable-line no-await-in-loop
    await call(A.tok, 'POST', `${u}/confirm`, {});
    const list = (await call(S.tok, 'GET', '/procurement/delivery-notes/mine')).filter((n) => n.group_buy_id === gb);
    for (const [k, q] of [['a', 20], ['b', 3], ['c', 2]]) { // งานแรกต้องครบ 80% ของผู้ขนส่งที่ตกลงไว้
      notes[k] = list.find((n) => Number(n.quantity) === q);
      // eslint-disable-next-line no-await-in-loop
      bk[k] = (await call(S.tok, 'POST', `/procurement/group-buys/${gb}/transport-booking`, { delivery_note_ids: [notes[k].delivery_note_id] }, 201)).booking_id;
    }
  });

  await t.test('ส่งถึงแล้ว → ยอดค่าธรรมเนียมขนส่ง 5% ของผู้ขนส่ง (ยังไม่ส่งถึง = ยังไม่มียอด/จ่ายไม่ได้)', async () => {
    assert.equal((await call(S.tok, 'POST', `/procurement/transport/bookings/${bk.a}/pay`, { method: 'ledger' }, 409)).error, 'booking_not_delivered');
    for (const k of ['a', 'b', 'c']) {
      for (const st of ['accepted', 'in_transit', 'delivered']) {
        // eslint-disable-next-line no-await-in-loop
        await call(L.tok, 'POST', `/procurement/transport/bookings/${bk[k]}/status`, { status: st });
      }
    }
    const mine = await call(L.tok, 'GET', '/procurement/transport-fees/mine');
    const ours = mine.charges.filter((c) => Object.values(bk).includes(c.booking_id));
    assert.equal(ours.length, 3);
    ours.forEach((c) => {
      assert.match(c.charge_no, /^TF-\d{8}-/);
      assert.deepEqual([Number(c.base_amount), Number(c.fee_percent), Number(c.fee_amount), c.status], [4000, 5, 200, 'due']);
    });
    assert.ok(mine.outstanding >= 600);
    // จบซ้ำไม่สร้างยอดซ้ำ
    await db.query(`UPDATE procurement.transport_booking SET status = 'in_transit' WHERE booking_id = $1`, [bk.a]);
    await db.query(`UPDATE procurement.transport_booking SET status = 'delivered' WHERE booking_id = $1`, [bk.a]);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM procurement.transport_fee_charge WHERE booking_id = $1', [bk.a])).rows[0].n, 1);
    await call(S.tok, 'GET', '/procurement/transport-fees/mine').then((x) => assert.equal(x.charges.length, 0, 'ผู้ขายไม่มียอดค่าธรรมเนียมขนส่ง'));
  });

  await t.test('ผู้ขายจ่ายค่าขนส่งผ่าน ledger → ผู้ขนส่งได้เต็ม แล้วหัก 5% อัตโนมัติ', async () => {
    assert.equal((await call(S.tok, 'POST', `/procurement/transport/bookings/${bk.a}/pay`, { method: 'card' }, 400)).error, 'invalid_payment_method');
    assert.equal((await call(S.tok, 'POST', `/procurement/transport/bookings/${bk.a}/pay`, { method: 'ledger' }, 409)).error, 'insufficient_balance');
    assert.equal((await db.query('SELECT paid_at FROM procurement.transport_booking WHERE booking_id = $1', [bk.a])).rows[0].paid_at, null, 'จ่ายไม่สำเร็จไม่บันทึกอะไร');
    await call(L.tok, 'POST', `/procurement/transport/bookings/${bk.a}/pay`, { method: 'ledger' }, 404);
    await fund(S.id, 20000);
    const carrierBefore = await balance(await account(L.id));
    const sellerBefore = await balance(await account(S.id));
    const r = await call(S.tok, 'POST', `/procurement/transport/bookings/${bk.a}/pay`, { method: 'ledger' });
    assert.deepEqual([Number(r.paid_amount), Number(r.fee_deducted), Number(r.carrier_net)], [4000, 200, 3800]);
    assert.equal(await balance(await account(L.id)), carrierBefore + 3800);
    assert.equal(await balance(await account(S.id)), sellerBefore - 4000);
    const ch = (await call(L.tok, 'GET', '/procurement/transport-fees/mine')).charges.find((c) => c.booking_id === bk.a);
    assert.deepEqual([ch.status, ch.settled_via, ch.booking_payment_method], ['paid', 'ledger_auto', 'ledger']);
    assert.equal(await creditedFor(ch.charge_id), 200, 'เงินค่าธรรมเนียมเข้าบัญชีแพลตฟอร์ม');
    assert.equal((await call(S.tok, 'POST', `/procurement/transport/bookings/${bk.a}/pay`, { method: 'ledger' }, 409)).error, 'booking_already_paid');
    const listed = (await call(L.tok, 'GET', '/procurement/transport/bookings')).find((b) => b.booking_id === bk.a);
    assert.deepEqual([listed.payment_method, listed.fee_status, listed.fee_settled_via], ['ledger', 'paid', 'ledger_auto']);
  });

  await t.test('ผู้ขนส่งแจ้งโอนค่าธรรมเนียมไปแล้ว → ผู้ขายจ่ายผ่าน ledger ไม่หักซ้ำ → ทีมงานยืนยัน', async () => {
    const ch = (await call(L.tok, 'GET', '/procurement/transport-fees/mine')).charges.find((c) => c.booking_id === bk.b);
    const url = `/procurement/transport-fees/${ch.charge_id}/report`;
    assert.equal((await call(L.tok, 'POST', url, { paid_on: day(0), bank_ref: 'x' }, 400)).error, 'invalid_bank_ref');
    await call(S.tok, 'POST', url, { paid_on: day(0), bank_ref: 'SCB-01' }, 404);
    assert.equal((await call(L.tok, 'POST', url, { paid_on: day(0), bank_ref: 'SCB-01' })).status, 'reported');
    const r = await call(S.tok, 'POST', `/procurement/transport/bookings/${bk.b}/pay`, { method: 'ledger' });
    assert.equal(Number(r.fee_deducted), 0);
    assert.equal(Number(r.carrier_net), 4000);
    assert.equal(await creditedFor(ch.charge_id), 0);
    const list = await call(ADMIN, 'GET', '/admin/transport-fees/charges?status=reported');
    assert.ok(list.some((x) => x.charge_id === ch.charge_id && x.carrier_name && x.seller_name));
    await call(ADMIN, 'POST', `/admin/transport-fees/charges/${ch.charge_id}/confirm`, { note: 'ได้รับแล้ว' });
    const after = (await call(L.tok, 'GET', '/procurement/transport-fees/mine')).charges.find((c) => c.booking_id === bk.b);
    assert.deepEqual([after.status, after.settled_via], ['paid', 'transfer']);
  });

  await t.test('จ่ายค่าขนส่งนอกระบบ → ผู้ขนส่งแจ้งโอน → ทีมงานปฏิเสธ → แจ้งใหม่ → ยืนยัน', async () => {
    const u = `/procurement/transport/bookings/${bk.c}/pay`;
    assert.equal((await call(S.tok, 'POST', u, { method: 'offline', paid_on: day(0), bank_ref: 'k' }, 400)).error, 'invalid_bank_ref');
    assert.equal((await call(S.tok, 'POST', u, { method: 'offline', paid_on: day(3), bank_ref: 'KTB-1' }, 400)).error, 'invalid_paid_on');
    const r = await call(S.tok, 'POST', u, { method: 'offline', paid_on: day(0), bank_ref: 'KTB-7788' });
    assert.deepEqual([r.payment_method, r.payment_ref], ['offline', 'KTB-7788']);
    assert.equal((await call(S.tok, 'POST', u, { method: 'ledger' }, 409)).error, 'booking_already_paid');
    const ch = (await call(L.tok, 'GET', '/procurement/transport-fees/mine')).charges.find((c) => c.booking_id === bk.c);
    assert.equal(ch.status, 'due', 'นอกระบบ = ยังไม่หัก');
    const rep = `/procurement/transport-fees/${ch.charge_id}/report`;
    await call(L.tok, 'POST', rep, { paid_on: day(0), bank_ref: 'BBL-1' });
    const c = `/admin/transport-fees/charges/${ch.charge_id}`;
    assert.equal((await call(ADMIN, 'POST', `${c}/reject`, {}, 400)).error, 'note_required');
    await call(ADMIN, 'POST', `${c}/reject`, { note: 'ไม่พบยอด' });
    assert.equal((await call(L.tok, 'GET', '/procurement/transport-fees/mine')).charges.find((x) => x.charge_id === ch.charge_id).status, 'due');
    await call(L.tok, 'POST', rep, { paid_on: day(0), bank_ref: 'BBL-2' });
    await call(ADMIN, 'POST', `${c}/confirm`, {});
    assert.equal((await call(ADMIN, 'POST', `${c}/waive`, { note: 'x' }, 409)).error, 'charge_status_conflict');
    await call(L.tok, 'GET', '/admin/transport-fees/charges', undefined, 403);
  });

  await t.test('ผู้ซื้อจ่ายใบแจ้งหนี้ผ่าน ledger → ค่าธรรมเนียมการขายหักจากผู้ขายอัตโนมัติ · นอกระบบ = รอแจ้งโอน', async () => {
    // A จ่ายผ่าน ledger
    await call(A.tok, 'POST', '/procurement/goods-receipts', { po_id: notes.a.po_id, received_quantity: 20, accepted_quantity: 20 }, 201);
    const invA = await call(S.tok, 'POST', '/procurement/invoices', { po_id: notes.a.po_id, due_date: day(30) }, 201);
    await fund(A.id, Number(invA.amount));
    const sellerBefore = await balance(await account(S.id));
    await call(A.tok, 'POST', `/procurement/invoices/${invA.invoice_id}/pay`, {});
    const fees = await call(S.tok, 'GET', '/procurement/seller-fees/mine');
    const chA = fees.charges.find((x) => x.invoice_no === invA.invoice_no);
    assert.deepEqual([chA.status, chA.settled_via, Number(chA.fee_amount)], ['paid', 'ledger_auto', 6000]);
    assert.equal(await balance(await account(S.id)), sellerBefore + 300000 - 6000);
    assert.equal(await creditedFor(chA.charge_id), 6000);
    // B จ่ายนอกระบบ
    await call(B.tok, 'POST', '/procurement/goods-receipts', { po_id: notes.b.po_id, received_quantity: 3, accepted_quantity: 3 }, 201);
    const invB = await call(S.tok, 'POST', '/procurement/invoices', { po_id: notes.b.po_id, due_date: day(30) }, 201);
    const pay = await call(B.tok, 'POST', `/procurement/invoices/${invB.invoice_id}/offline-payments`, { paid_on: day(0), bank_ref: 'KTB-9', evidence_url: 'https://drive.example.com/s' }, 201);
    await call(S.tok, 'POST', `/procurement/offline-payments/${pay.payment_id}/confirm`, {});
    const chB = (await call(S.tok, 'GET', '/procurement/seller-fees/mine')).charges.find((x) => x.invoice_no === invB.invoice_no);
    assert.deepEqual([chB.status, chB.settled_via], ['due', null]);
    const adminList = await call(ADMIN, 'GET', '/admin/seller-fees/charges');
    assert.equal(adminList.find((x) => x.charge_id === chA.charge_id).settled_via, 'ledger_auto');
  });
});
