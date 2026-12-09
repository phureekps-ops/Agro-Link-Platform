/*
 * End-to-end: ค่าธรรมเนียมการขายจากผู้ขาย (ข้อตัดสินใจที่ 7) — real HTTP API + real PostgreSQL (grant_seller_fee.sql)
 * ทีมงานตั้งอัตรา (ค่าเริ่มต้น/รายหมวด/รายรอบ) → ล็อกกับรอบตอนแปลงเป็นประมูล → ผู้ขายเห็นก่อนเสนอราคา (ผู้ซื้อไม่เห็น)
 * → ผู้ซื้อจ่ายใบแจ้งหนี้ (นอกระบบ) → ยอดค่าธรรมเนียมเกิดอัตโนมัติ → ผู้ขายแจ้งโอน → ทีมงานยืนยัน/ปฏิเสธ/ยกเว้น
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

test('ค่าธรรมเนียมการขายจากผู้ขาย: ตั้งอัตรา → ล็อกกับรอบ → เกิดยอดเมื่อได้รับเงิน → แจ้งโอน → ยืนยัน', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `sf-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `sf-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  const savedCfg = (await db.query('SELECT payment_instructions, due_days FROM procurement.seller_fee_config WHERE id')).rows[0];
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill();
    await db.query(`DELETE FROM procurement.seller_fee_rate WHERE scope = 'category:produce'`);
    await db.query('UPDATE procurement.seller_fee_config SET payment_instructions = $1, due_days = $2 WHERE id', [savedCfg.payment_instructions, savedCfg.due_days]);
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
      [id, type, `${name} ${tag}`, `F${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
    await db.query('SELECT partner.activate_vendor($1)', [id]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const A = await org('Cooperative', 'สหกรณ์หัวขบวน');
  const B = await org('Cooperative', 'สหกรณ์ผู้ซื้อ');
  const S = await org('InputSupplier', 'ผู้ขาย');
  const addr = (n) => ({ delivery_address: `${n} หมู่ 3 ถนนมิตรภาพ ตำบลในเมือง`, delivery_province: 'ขอนแก่น', contact_name: `ผู้จัดการ ${n}`, contact_phone: '0812345678' });
  async function round(category, qa, qb, convExtra = {}, expect = 201) {
    const gb = (await call(A.tok, 'POST', '/procurement/group-buys', {
      category, product_description: `สินค้า ${category} ${tag}`, target_unit: 'ตัน', min_total_qty: 1, closes_at: new Date(Date.now() + 864e5).toISOString(),
    }, 201)).group_buy_id;
    await call(A.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: qa, ...addr('A') }, 201);
    await call(B.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: qb, ...addr('B') }, 201);
    // ประมูลรวมออเดอร์ต้องแนบมาตรฐานสินค้า (grant_market_standard_all_buyers.sql) — สินค้าทดสอบไม่ตรงมาตรฐานใด ๆ จึงแนบไฟล์มาตรฐานเอง
    const std = { market_standard_files: [{ filename: 'spec.pdf', content_type: 'application/pdf', file_base64: Buffer.from('%PDF-1.4\n%t\n').toString('base64') }] };
    const conv = await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { lead_org_id: A.id, duration_minutes: 60, ...std, ...convExtra }, expect);
    return { gb, conv, aid: conv.auction && conv.auction.auction_id };
  }

  await t.test('ทีมงานตั้งอัตรา: ค่าเริ่มต้น 0% · รายหมวด · ตรวจค่าที่ผิด', async () => {
    const st = await call(ADMIN, 'GET', '/admin/seller-fees/settings');
    assert.ok(st.rates.some((r) => r.scope === 'default'));
    assert.equal((await call(ADMIN, 'PUT', '/admin/seller-fees/rates/produce', { fee_percent: 25 }, 400)).error, 'invalid_seller_fee_percent');
    assert.equal((await call(ADMIN, 'PUT', '/admin/seller-fees/rates/default', { fee_percent: null }, 400)).error, 'default_rate_required');
    await call(ADMIN, 'PUT', '/admin/seller-fees/rates/fish', { fee_percent: 1 }, 404);
    const r = await call(ADMIN, 'PUT', '/admin/seller-fees/rates/produce', { fee_percent: 3, note: 'นำร่องผลผลิต' });
    assert.equal(r.scope, 'category:produce');
    await call(ADMIN, 'PUT', '/admin/seller-fees/config', { payment_instructions: 'โอนเข้าบัญชีบริษัท AgroLink ตามที่ทีมงานแจ้ง', due_days: 10 });
    await call(S.tok, 'GET', '/admin/seller-fees/settings', undefined, 403);
  });

  let P;
  await t.test('ล็อกอัตรากับรอบตอนแปลงเป็นประมูล · ผู้ขายเห็นก่อนเสนอราคา · ผู้ซื้อไม่เห็น', async () => {
    assert.equal((await round('input_product', 1, 1, { seller_fee_percent: 30 }, 400)).conv.error, 'invalid_seller_fee_percent');
    const Q = await round('input_product', 2, 2, { seller_fee_percent: 2.5 });
    assert.deepEqual(Q.conv.seller_fee, { percent: 2.5, source: 'round' });
    P = await round('produce', 14, 10);
    assert.deepEqual(P.conv.seller_fee, { percent: 3, source: 'category' });
    // เปลี่ยนอัตรารายหมวดภายหลัง → รอบที่ล็อกแล้วไม่เปลี่ยน · แก้ตรงในฐานข้อมูลไม่ได้
    await call(ADMIN, 'PUT', '/admin/seller-fees/rates/produce', { fee_percent: 4 });
    await assert.rejects(db.query('UPDATE procurement.group_buy SET seller_fee_percent = 1 WHERE group_buy_id = $1', [P.gb]), /seller_fee_locked/);
    assert.equal(Number((await db.query('SELECT seller_fee_percent FROM procurement.group_buy WHERE group_buy_id = $1', [P.gb])).rows[0].seller_fee_percent), 3);

    assert.equal((await call(S.tok, 'GET', `/procurement/group-buy-auctions/${P.aid}`)).seller_fee_percent, 3, 'ผู้ขายเห็นอัตราก่อนเสนอราคา');
    assert.equal((await call(B.tok, 'GET', `/procurement/group-buy-auctions/${P.aid}`)).seller_fee_percent, undefined, 'ผู้ซื้อในรอบไม่เห็น');
    assert.equal((await call(A.tok, 'GET', `/procurement/group-buy-auctions/${P.aid}`)).seller_fee_percent, undefined, 'หัวขบวนไม่เห็น');
    const coop = await call(B.tok, 'GET', `/procurement/group-buys/${P.gb}`);
    assert.equal(coop.groupBuy.seller_fee_percent, undefined);
    assert.equal(coop.groupBuy.seller_fee_source, undefined);
  });

  let charge;
  await t.test('ผู้ซื้อจ่ายใบแจ้งหนี้ (นอกระบบ) → ยอดค่าธรรมเนียมของผู้ขายเกิดอัตโนมัติ', async () => {
    await call(S.tok, 'POST', `/procurement/auctions/${P.aid}/bids`, { bid_price: 15000 }, 201);
    await db.query(`UPDATE procurement.auction SET starts_at = now() - interval '2 minutes', closes_at = now() - interval '1 minute' WHERE auction_id = $1`, [P.aid]);
    const u = `/procurement/group-buys/${P.gb}/award`;
    await call(A.tok, 'GET', u);
    await call(A.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(B.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    assert.equal((await call(B.tok, 'GET', u)).seller_fee_percent, undefined, 'ใบแจ้งต้นทุนของผู้ซื้อไม่มีค่าธรรมเนียม');
    await call(A.tok, 'POST', `${u}/confirm`, {});
    const aw = (await call(S.tok, 'GET', '/procurement/group-buy-awards/mine')).find((x) => x.group_buy_id === P.gb);
    assert.equal(aw.seller_fee_percent, 3);
    const nB = (await call(S.tok, 'GET', '/procurement/delivery-notes/mine')).find((n) => n.group_buy_id === P.gb && Number(n.quantity) === 10);
    await call(B.tok, 'POST', '/procurement/goods-receipts', { po_id: nB.po_id, received_quantity: 10, accepted_quantity: 10 }, 201);
    const inv = await call(S.tok, 'POST', '/procurement/invoices', { po_id: nB.po_id, due_date: day(30) }, 201);
    assert.equal((await call(S.tok, 'GET', '/procurement/seller-fees/mine')).charges.length, 0, 'ยังไม่ได้รับเงิน = ยังไม่มียอด');
    const pay = await call(B.tok, 'POST', `/procurement/invoices/${inv.invoice_id}/offline-payments`, {
      paid_on: day(0), bank_ref: 'KTB-778899', evidence_url: 'https://drive.example.com/slip',
    }, 201);
    await call(S.tok, 'POST', `/procurement/offline-payments/${pay.payment_id}/confirm`, {});

    const mine = await call(S.tok, 'GET', '/procurement/seller-fees/mine');
    assert.equal(mine.charges.length, 1);
    [charge] = mine.charges;
    assert.match(charge.charge_no, /^SF-\d{8}-/);
    assert.equal(Number(charge.base_amount), Number(inv.amount));
    assert.equal(Number(charge.fee_percent), 3);
    assert.equal(Number(charge.fee_amount), Math.round(Number(inv.amount) * 3) / 100);
    assert.equal(charge.status, 'due');
    assert.equal(charge.due_date, day(10));
    assert.equal(mine.outstanding, Number(charge.fee_amount));
    assert.match(mine.payment_instructions, /AgroLink/);
    assert.equal((await call(B.tok, 'GET', '/procurement/seller-fees/mine')).charges.length, 0, 'ผู้ซื้อไม่มี/ไม่เห็นค่าธรรมเนียม');
  });

  await t.test('ผู้ขายแจ้งโอน → ทีมงานปฏิเสธ (ไม่พบยอด) → แจ้งใหม่ → ยืนยัน · ยกเว้นต้องมีเหตุผล', async () => {
    const url = `/procurement/seller-fees/${charge.charge_id}/report`;
    assert.equal((await call(S.tok, 'POST', url, { paid_on: day(0), bank_ref: 'x' }, 400)).error, 'invalid_bank_ref');
    assert.equal((await call(S.tok, 'POST', url, { paid_on: day(2), bank_ref: 'SCB-1' }, 400)).error, 'invalid_paid_on');
    assert.equal((await call(S.tok, 'POST', url, { paid_on: day(0), bank_ref: 'SCB-1', evidence_url: 'http://x' }, 400)).error, 'invalid_evidence_url');
    await call(B.tok, 'POST', url, { paid_on: day(0), bank_ref: 'SCB-1' }, 404);
    assert.equal((await call(S.tok, 'POST', url, { paid_on: day(0), bank_ref: 'SCB-0001' })).status, 'reported');
    assert.equal((await call(S.tok, 'POST', url, { paid_on: day(0), bank_ref: 'SCB-0001' }, 409)).error, 'charge_not_due');
    const c = `/admin/seller-fees/charges/${charge.charge_id}`;
    assert.equal((await call(ADMIN, 'POST', `${c}/reject`, {}, 400)).error, 'note_required');
    await call(ADMIN, 'POST', `${c}/reject`, { note: 'ยังไม่พบยอดเข้าบัญชี' });
    let row = (await call(S.tok, 'GET', '/procurement/seller-fees/mine')).charges[0];
    assert.equal(row.status, 'due');
    assert.match(row.decision_note, /ไม่พบยอด/);
    await call(S.tok, 'POST', url, { paid_on: day(0), bank_ref: 'SCB-0002', note: 'โอนใหม่' });
    const list = await call(ADMIN, 'GET', '/admin/seller-fees/charges?status=reported');
    assert.ok(list.some((x) => x.charge_id === charge.charge_id && x.bank_ref === 'SCB-0002' && x.invoice_no));
    await call(ADMIN, 'POST', `${c}/confirm`, { note: 'ได้รับแล้ว' });
    row = (await call(S.tok, 'GET', '/procurement/seller-fees/mine')).charges[0];
    assert.equal(row.status, 'paid');
    assert.equal((await call(ADMIN, 'POST', `${c}/waive`, { note: 'x' }, 409)).error, 'charge_status_conflict');
    assert.equal((await call(S.tok, 'GET', '/procurement/seller-fees/mine')).outstanding, 0);
  });
});
