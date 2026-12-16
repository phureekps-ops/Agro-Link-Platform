/*
 * End-to-end: Rice Procurement SDS R3 (grant_rice_settlement_r3.sql) — real HTTP API + real PostgreSQL
 * ทีมงานตั้งข้อตกลงค่าธรรมเนียม (ทั่วไป / ผู้ขาย / ใบสั่งซื้อหลัก · % / ต่อหน่วย / คงที่ · ผู้จ่ายผู้ซื้อ/ผู้ขาย) — เจาะจงกว่าชนะ
 * ใบสรุปยอดจากปริมาณที่รับจริง − หักคุณภาพรายเที่ยว ± ปรับอื่น + VAT − หัก ณ ที่จ่าย · หักยอดที่ชำระผ่านใบแจ้งหนี้แล้ว
 * จัดทำ → ส่ง → อีกฝ่ายตีกลับ/อนุมัติ (= ค่าธรรมเนียม) → ผู้ซื้อบันทึกจ่าย → ผู้ขายยืนยัน = ปิด · เที่ยวหนึ่งอยู่ได้ใบเดียว · ส่งบางส่วนทำหลายใบ
 * ผู้จ่ายแจ้งโอนค่าธรรมเนียม → ทีมงานยืนยัน · นับส่วนแบ่งตัวแทนจังหวัด (ประเภท procurement_fee)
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
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const R = (n) => Math.round(n * 100) / 100;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('Rice Procurement R3: ใบสรุปยอดชำระ + ข้อตกลงค่าธรรมเนียม', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `st-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `st-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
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
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code)
       VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `S${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    if (type === 'Logistics') {
      await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
      await db.query('SELECT partner.activate_vendor($1)', [id]);
    }
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const upload = async (o, name) => (await call(o.tok, 'POST', '/storage/upload', {
    purpose: 'rice_evidence', filename: `${name}.png`, content_type: 'image/png', file_base64: PNG, uploaded_by: 'test',
  }, 201)).file_id;

  const B = await org('Buyer', 'ผู้ส่งออกข้าวไทย');
  const M = await org('Mill', 'โรงสีหอมมะลิ');
  const C = await org('Cooperative', 'สหกรณ์การเกษตร');
  const X = await org('Mill', 'โรงสีอื่น');
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const lotBody = (onHand) => ({
    product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105', harvest_season: '2569/70',
    warehouse_name: 'โกดังหลัก', warehouse_address: '99 หมู่ 4 ต.เกษตรวิสัย', province: 'ร้อยเอ็ด', on_hand: onHand,
    moisture_percent: 14, quality: { broken: 4, whole: 60 }, asking_price: 15500,
  });
  let reqId; let masterId; let aM; let aC; const ag = {};

  await t.test('เตรียม: รอบ 1,200 ตัน → ใบสั่งซื้อหลัก · ข้อตกลงค่าธรรมเนียม 4 แบบ', async () => {
    const lotM = await call(M.tok, 'POST', '/ricetrade/lots', lotBody(1000), 201);
    const lotC = await call(C.tok, 'POST', '/ricetrade/lots', lotBody(600), 201);
    const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', {
      name: 'โกดังส่งออก แหลมฉบัง', address: '7 ถ.สุขุมวิท ต.ทุ่งสุขลา อ.ศรีราชา', province: 'ชลบุรี',
      contact_name: 'คุณรับข้าว', contact_phone: '0811112222', max_vehicle: 'trailer', has_weighbridge: true,
    }, 201);
    reqId = (await call(B.tok, 'POST', '/ricetrade/requirements', {
      buyer_type: 'export', product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105',
      product_description: 'ข้าวหอมมะลิไทย 100% ชั้น 1', quantity: 1200, delivery_from: day(1), delivery_to: day(35),
      supplier_types: ['Mill', 'Cooperative'], contract_kind: 'spot', duration_minutes: 60, mill_confirm_hours: 24, receiving_point_id: pt.point_id,
    }, 201)).round_id;
    const ob = { price_basis: 'delivered', unit_price: 15000, max_qty: 800, origin_address: '99 หมู่ 4 ต.เกษตรวิสัย', origin_province: 'ร้อยเอ็ด' };
    await call(M.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...ob, lot_id: lotM.lot_id });
    await call(C.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...ob, unit_price: 15300, max_qty: 400, lot_id: lotC.lot_id });
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [reqId]);
    await call(B.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    await call(B.tok, 'POST', `/ricetrade/rounds/${reqId}/allocation/confirm`);
    aM = (await call(M.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === reqId).allocation_id;
    aC = (await call(C.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === reqId).allocation_id;
    await call(M.tok, 'POST', `/ricetrade/allocations/${aM}/decision`, { accept: true });
    await call(C.tok, 'POST', `/ricetrade/allocations/${aC}/decision`, { accept: true });
    masterId = (await call(B.tok, 'GET', '/ricetrade/master-pos')).find((x) => x.round_id === reqId).master_id;

    const A = (b, expect = 201) => call(ADMIN, 'POST', '/admin/procurement-fees/agreements', b, expect);
    await call(M.tok, 'GET', '/admin/procurement-fees/agreements', undefined, 403);
    assert.equal((await A({ name: 'เกิน', fee_type: 'percent', rate: 25, payer: 'buyer' }, 400)).error, 'percent_over_cap');
    assert.equal((await A({ name: 'ผิด', fee_type: 'percent', rate: 1, payer: 'agrolink' }, 400)).error, 'invalid_payer');
    // ทั่วไป: ผู้ซื้อจ่าย 0.5% เฉพาะผู้ซื้อรายนี้ (กันไม่ให้กระทบรายการทดสอบอื่นในฐานข้อมูลเดียวกัน)
    ag.buyer = (await A({ name: 'ผู้ซื้อจ่าย 0.5%', buyer_org_id: B.id, fee_type: 'percent', rate: 0.5, payer: 'buyer', valid_from: day(-30) })).agreement_id;
    ag.supBuyer = (await A({ name: 'ผู้ขายของผู้ซื้อนี้จ่าย 1%', buyer_org_id: B.id, fee_type: 'percent', rate: 1, payer: 'supplier', valid_from: day(-30) })).agreement_id;
    ag.mill = (await A({ name: 'โรงสีนี้ 20 บาท/ตัน', supplier_org_id: M.id, fee_type: 'per_unit', rate: 20, payer: 'supplier', valid_from: day(-30) })).agreement_id;
    ag.master = (await A({ name: 'สัญญานี้ สหกรณ์จ่ายคงที่ 1,000', master_id: masterId, supplier_org_id: C.id, fee_type: 'fixed', rate: 1000, payer: 'supplier', valid_from: day(-30) })).agreement_id;
    const list = await call(ADMIN, 'GET', '/admin/procurement-fees/agreements');
    assert.equal(list.find((g) => g.agreement_id === ag.master).master_no.slice(0, 4), 'MPO-');
  });

  let s1; let dl1; let dl2;
  await t.test('จัดทำใบสรุปยอด: ปริมาณรับจริง − หักคุณภาพ ± ปรับ + VAT − หัก ณ ที่จ่าย · ค่าธรรมเนียมตามข้อตกลงที่เจาะจงที่สุด', async () => {
    assert.equal((await call(M.tok, 'POST', '/ricetrade/settlements', { allocation_id: aM }, 409)).error, 'nothing_to_settle');
    dl1 = (await call(M.tok, 'POST', `/ricetrade/allocations/${aM}/deliveries`, { delivered_on: day(0), quantity: 300 }, 201)).delivery_id;
    dl2 = (await call(M.tok, 'POST', `/ricetrade/allocations/${aM}/deliveries`, { delivered_on: day(0), quantity: 200 }, 201)).delivery_id;
    const dl3 = (await call(M.tok, 'POST', `/ricetrade/allocations/${aM}/deliveries`, { delivered_on: day(0), quantity: 100 }, 201)).delivery_id;
    await call(B.tok, 'POST', `/ricetrade/deliveries/${dl1}/decision`, { decision: 'accept', received_by: 'คุณคลัง' });
    await call(B.tok, 'POST', `/ricetrade/deliveries/${dl2}/decision`, { decision: 'conditional', deduction_percent: 2, note: 'ข้าวหักเกิน 1%', received_by: 'คุณคลัง' });
    await call(M.tok, 'POST', `/ricetrade/deliveries/${dl2}/conditional-response`, { accept: true });
    await call(B.tok, 'POST', `/ricetrade/deliveries/${dl3}/decision`, { decision: 'reject', note: 'ความชื้นเกิน' });
    const bl = (await call(M.tok, 'GET', `/ricetrade/settlements?master_id=${masterId}`)).billable;
    assert.deepEqual(bl.map((x) => [x.allocation_id, x.deliveries, Number(x.qty)]), [[aM, 2, 500]]);
    await call(X.tok, 'POST', '/ricetrade/settlements', { allocation_id: aM }, 404);
    assert.equal((await call(M.tok, 'POST', '/ricetrade/settlements', { allocation_id: aM, vat_percent: 10 }, 400)).error, 'invalid_vat_percent');
    assert.equal((await call(M.tok, 'POST', '/ricetrade/settlements', { allocation_id: aM, adjustments: [{ label: 'ค่ากระสอบ', amount: 5000, reason: '' }] }, 400)).error, 'adjustment_reason_required');
    const s = await call(M.tok, 'POST', '/ricetrade/settlements', {
      allocation_id: aM, vat_percent: 0, wht_percent: 1,
      adjustments: [{ label: 'ค่ากระสอบที่ผู้ซื้อขอเปลี่ยน', amount: 10000, reason: 'ผู้ซื้อขอเปลี่ยนเป็นกระสอบใหม่' }],
    }, 201);
    s1 = s.settlement_id;
    assert.match(s.settlement_no, /^STL-\d{8}-\d{5}$/);
    assert.equal(s.status, 'draft');
    assert.equal(Number(s.accepted_qty), 500);
    assert.equal(Number(s.rejected_qty), 100);
    assert.equal(Number(s.gross_amount), 500 * 15000);
    assert.equal(Number(s.quality_adjustment), R(200 * 15000 * 0.02));
    const taxable = 500 * 15000 - 60000 + 10000;
    assert.equal(Number(s.taxable_amount), taxable);
    assert.equal(Number(s.wht_amount), Math.round(taxable) / 100);
    assert.equal(Number(s.net_payable), Math.round(taxable * 99) / 100);
    assert.equal(Number(s.outstanding), Math.round(taxable * 99) / 100);
    assert.equal(s.freight_info.payer, 'supplier');
    assert.equal(s.deliveries.length, 2);
    // ผู้ขายเห็นเฉพาะค่าธรรมเนียมของตน: ข้อตกลงเฉพาะโรงสี (20 บาท/ตัน) ชนะข้อตกลงทั่วไปของผู้ซื้อ (1%)
    assert.deepEqual(s.fees.map((f) => [f.payer, f.agreement_id, f.fee_amount]), [['supplier', ag.mill, 500 * 20]]);
    const sb = await call(B.tok, 'GET', `/ricetrade/settlements/${s1}`);
    assert.deepEqual(sb.fees.map((f) => [f.payer, f.fee_amount]), [['buyer', R(taxable * 0.005)]]);
    assert.equal(sb.can_edit, false);
    assert.equal((await call(M.tok, 'POST', '/ricetrade/settlements', { allocation_id: aM }, 409)).error, 'settlement_open_exists');
    await call(X.tok, 'GET', `/ricetrade/settlements/${s1}`, undefined, 404);
  });

  await t.test('ส่ง → ตีกลับ (ต้องมีเหตุผล) → แก้ → ส่ง → อนุมัติ = ค่าธรรมเนียม · ผู้จัดทำอนุมัติเองไม่ได้', async () => {
    await call(B.tok, 'PUT', `/ricetrade/settlements/${s1}`, { vat_percent: 7 }, 403);
    await call(M.tok, 'POST', `/ricetrade/settlements/${s1}/submit`);
    assert.equal((await call(M.tok, 'PUT', `/ricetrade/settlements/${s1}`, { vat_percent: 7 }, 409)).error, 'settlement_locked');
    assert.equal((await call(M.tok, 'POST', `/ricetrade/settlements/${s1}/decision`, { action: 'approve' }, 403)).error, 'cannot_decide_own_settlement');
    assert.equal((await call(B.tok, 'POST', `/ricetrade/settlements/${s1}/decision`, { action: 'return' }, 400)).error, 'return_reason_required');
    await call(B.tok, 'POST', `/ricetrade/settlements/${s1}/decision`, { action: 'return', note: 'ค่ากระสอบไม่ได้ตกลงไว้ ตัดออก' });
    const e = await call(M.tok, 'PUT', `/ricetrade/settlements/${s1}`, { vat_percent: 7, wht_percent: 1, adjustments: [] });
    const taxable = 500 * 15000 - 60000;
    assert.equal(Number(e.taxable_amount), taxable);
    assert.equal(Number(e.vat_amount), R(taxable * 0.07));
    assert.equal(Number(e.net_payable), Math.round(taxable * 106) / 100);
    await call(M.tok, 'POST', `/ricetrade/settlements/${s1}/submit`);
    const ok = await call(B.tok, 'POST', `/ricetrade/settlements/${s1}/decision`, { action: 'approve', note: 'ถูกต้อง' });
    assert.equal(ok.status, 'approved');
    assert.deepEqual(ok.fees.map((f) => f.fee_amount), [R(taxable * 0.005)]);
    const fm = await call(M.tok, 'GET', '/ricetrade/procurement-fees');
    const cM = fm.find((f) => f.settlement_no && f.payer_side === 'supplier' && Number(f.fee_amount) === 10000);
    assert.ok(cM);
    assert.equal(cM.status, 'due');
    assert.equal((await call(B.tok, 'GET', '/ricetrade/procurement-fees')).filter((f) => Number(f.fee_amount) === R(taxable * 0.005)).length, 1);
    assert.equal((await call(M.tok, 'POST', `/ricetrade/settlements/${s1}/cancel`, {}, 409)).error, 'settlement_locked');
  });

  await t.test('ผู้ซื้อบันทึกจ่าย (= ยอดค้าง) → ผู้ขายไม่ได้รับ → บันทึกใหม่ → ได้รับ = ปิด', async () => {
    const s = await call(B.tok, 'GET', `/ricetrade/settlements/${s1}`);
    assert.equal(s.can_pay, true);
    await call(M.tok, 'POST', `/ricetrade/settlements/${s1}/payment`, { paid_on: day(0), ref: 'TRF-1', amount: Number(s.outstanding) }, 403);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/settlements/${s1}/payment`, { paid_on: day(0), ref: 'TRF-1', amount: 1 }, 400)).error, 'amount_must_equal_outstanding');
    await call(B.tok, 'POST', `/ricetrade/settlements/${s1}/payment`, { paid_on: day(0), ref: 'KBANK-0001', amount: Number(s.outstanding) });
    assert.equal((await call(M.tok, 'POST', `/ricetrade/settlements/${s1}/acknowledge`, { received: false }, 400)).error, 'reason_required');
    assert.equal((await call(M.tok, 'POST', `/ricetrade/settlements/${s1}/acknowledge`, { received: false, note: 'ยังไม่เข้าบัญชี' })).status, 'approved');
    await call(B.tok, 'POST', `/ricetrade/settlements/${s1}/payment`, { paid_on: day(0), ref: 'KBANK-0002', amount: Number(s.outstanding) });
    assert.equal((await call(M.tok, 'POST', `/ricetrade/settlements/${s1}/acknowledge`, { received: true })).status, 'settled');
    assert.equal((await call(B.tok, 'GET', `/ricetrade/settlements/${s1}`)).status, 'settled');
  });

  await t.test('ส่งบางส่วนทำใบที่สอง · หักยอดที่จ่ายผ่านใบแจ้งหนี้แล้ว · ข้อตกลงระดับสัญญา (คงที่) ชนะ · ยกเลิกคืนเที่ยว', async () => {
    const d4 = (await call(M.tok, 'POST', `/ricetrade/allocations/${aM}/deliveries`, { delivered_on: day(0), quantity: 100 }, 201)).delivery_id;
    await call(B.tok, 'POST', `/ricetrade/deliveries/${d4}/decision`, { decision: 'accept', received_by: 'คุณคลัง' });
    // ผู้ขายออกใบแจ้งหนี้ค่าสินค้าของเที่ยวนี้ และผู้ซื้อจ่ายผ่านใบแจ้งหนี้แล้ว
    const inv = await call(M.tok, 'POST', '/ricetrade/invoices', { allocation_id: aM, kind: 'rice', due_date: day(15), pay_to_account: 'กสิกรไทย 123-4-56789-0' }, 201);
    const pay = await call(B.tok, 'POST', `/ricetrade/invoices/${inv.invoice_id}/payments`, { amount: 1000000, paid_on: day(0), method: 'transfer', ref: 'KB-INV-1' }, 201);
    await call(M.tok, 'POST', `/ricetrade/payments/${pay.payment_id}/acknowledge`, { received: true });
    const s2 = await call(B.tok, 'POST', '/ricetrade/settlements', { allocation_id: aM }, 201);
    assert.equal(Number(s2.accepted_qty), 100);
    assert.equal(Number(s2.paid_via_invoices), 1000000);
    assert.equal(Number(s2.outstanding), 1500000 - 1000000);
    assert.equal(s2.prepared_side, 'buyer');
    // ผู้ซื้อเป็นผู้จัดทำ → ผู้ขายเป็นผู้อนุมัติ
    await call(B.tok, 'POST', `/ricetrade/settlements/${s2.settlement_id}/cancel`);
    assert.deepEqual((await call(B.tok, 'GET', `/ricetrade/settlements?master_id=${masterId}`)).billable.map((x) => x.deliveries), [1], 'ยกเลิกแล้วเที่ยวกลับมารอสรุปยอด');
    // สหกรณ์: ข้อตกลงระดับใบสั่งซื้อหลัก (คงที่ 1,000) ชนะข้อตกลงทั่วไปของผู้ซื้อ (1%)
    const dc = (await call(C.tok, 'POST', `/ricetrade/allocations/${aC}/deliveries`, { delivered_on: day(0), quantity: 400 }, 201)).delivery_id;
    await call(B.tok, 'POST', `/ricetrade/deliveries/${dc}/decision`, { decision: 'accept', received_by: 'คุณคลัง' });
    const sc = await call(C.tok, 'POST', '/ricetrade/settlements', { allocation_id: aC }, 201);
    assert.deepEqual(sc.fees.map((f) => [f.agreement_id, f.fee_amount]), [[ag.master, 1000]]);
    // ปิดข้อตกลงระดับสัญญา → กลับไปใช้ 1% ของผู้ซื้อ
    await call(ADMIN, 'PUT', `/admin/procurement-fees/agreements/${ag.master}`, { active: false });
    const sc2 = await call(C.tok, 'PUT', `/ricetrade/settlements/${sc.settlement_id}`, {});
    assert.deepEqual(sc2.fees.map((f) => [f.agreement_id, f.fee_amount]), [[ag.supBuyer, R(400 * 15300 * 0.01)]]);
  });

  await t.test('ทีมงาน: ผู้จ่ายแจ้งโอน → ยืนยันรับ/ยกเว้น · นับเป็นรายได้ประเภท procurement_fee ของส่วนแบ่งตัวแทน', async () => {
    const cM = (await call(M.tok, 'GET', '/ricetrade/procurement-fees')).find((f) => Number(f.fee_amount) === 10000 && f.status === 'due');
    assert.equal((await call(M.tok, 'POST', `/ricetrade/procurement-fees/${cM.charge_id}/report`, { paid_on: day(1), bank_ref: 'X1' }, 400)).error, 'invalid_paid_on');
    await call(M.tok, 'POST', `/ricetrade/procurement-fees/${cM.charge_id}/report`, { paid_on: day(0), bank_ref: 'KB-FEE-1' });
    await call(B.tok, 'POST', `/ricetrade/procurement-fees/${cM.charge_id}/report`, { paid_on: day(0), bank_ref: 'KB-FEE-1' }, 404);
    const list = await call(ADMIN, 'GET', '/admin/procurement-fees/charges?status=reported');
    assert.ok(list.some((x) => x.charge_id === cM.charge_id && x.payer_name === M.name));
    assert.equal((await call(ADMIN, 'POST', `/admin/procurement-fees/charges/${cM.charge_id}/decision`, { action: 'waive' }, 400)).error, 'note_required');
    assert.equal((await call(ADMIN, 'POST', `/admin/procurement-fees/charges/${cM.charge_id}/decision`, { action: 'paid' })).status, 'paid');
    assert.equal((await call(ADMIN, 'POST', `/admin/procurement-fees/charges/${cM.charge_id}/decision`, { action: 'paid' }, 409)).error, 'charge_status_conflict');
    const cB = (await call(B.tok, 'GET', '/ricetrade/procurement-fees')).find((f) => f.status === 'due');
    assert.equal((await call(ADMIN, 'POST', `/admin/procurement-fees/charges/${cB.charge_id}/decision`, { action: 'waive', note: 'โปรโมชันลูกค้าใหม่' })).status, 'waived');
    const PS = require('../src/lib/provincialShare'); // eslint-disable-line global-require
    assert.ok(PS.TYPES.procurement_fee);
    const r = (await db.query(`SELECT count(*)::int AS n FROM (${PS.TYPES.procurement_fee.sql}) s WHERE s.source_id = $1 AND s.ok`, [cM.charge_id])).rows[0];
    assert.equal(r.n, 1);
    const sl = await call(ADMIN, 'GET', '/admin/procurement-fees/settlements?status=settled');
    assert.ok(sl.some((x) => x.settlement_id === s1));
  });
});
