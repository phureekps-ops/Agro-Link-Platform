/*
 * End-to-end: ระบบรวบรวมข้าว ระยะ 3 (grant_rice_procurement_phase3.sql) — real HTTP API + real PostgreSQL
 * ใบสั่งซื้อ → ผู้ขายขอสินเชื่อ → ผู้ให้กู้อนุมัติ → ขอเบิกพร้อมหลักฐาน → ผู้ให้กู้บันทึกการโอน → ส่งมอบ →
 * ใบแจ้งหนี้ค่าข้าว (จ่ายเข้าบัญชีผู้ให้กู้) + ค่าขนส่ง (ผู้ขนส่ง) แยกบัญชี → ผู้ซื้อจ่าย → ผู้รับยืนยัน → หักหนี้/คืนส่วนเกิน →
 * ปิดสินเชื่อ → Control Tower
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
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('ระบบรวบรวมข้าว ระยะ 3: สินเชื่อรับซื้อ · ใบแจ้งหนี้ค่าข้าว/ค่าขนส่งแยกบัญชี · ชำระและกระทบยอด · Control Tower', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `r3-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `r3-${port}`) },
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
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `F${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    if (type === 'Logistics') {
      await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
      await db.query('SELECT partner.activate_vendor($1)', [id]);
    }
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const upload = async (o, name) => (await call(o.tok, 'POST', '/storage/upload', {
    purpose: 'rice_evidence', filename: `${name}.png`, content_type: 'image/png', file_base64: PNG, uploaded_by: 'test',
  }, 201)).file_id;
  const B = await org('Buyer', 'ผู้ซื้อข้าวสาร');
  const C = await org('Cooperative', 'สหกรณ์ผู้ขาย');
  const M = await org('Mill', 'โรงสีไม่เกี่ยวข้อง');
  const L = await org('Logistics', 'ขนส่งข้าว');
  const F = await org('Lender', 'ธนาคารเพื่อการเกษตร');
  let lot; let roundId; let alloc; let appId; let disbId; let riceInv; let frtInv; let slip;

  await t.test('ใบสั่งซื้อ (ราคาหน้าโรงสี + ค่าขนส่งจากผู้ขนส่ง)', async () => {
    lot = await call(C.tok, 'POST', '/ricetrade/lots', {
      product_form: 'milled', rice_type: 'hom_mali', warehouse_name: 'คลังสหกรณ์', warehouse_address: '10 หมู่ 2 ต.เกษตรวิสัย', province: 'ร้อยเอ็ด', on_hand: 200,
    }, 201);
    const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', { name: 'คลังผู้ซื้อ', address: '1 ถ.พระราม 2 แขวงแสมดำ เขตบางขุนเทียน', province: 'กรุงเทพมหานคร', contact_name: 'คุณคลัง', contact_phone: '0812223333', max_vehicle: 'trailer' }, 201);
    roundId = (await call(B.tok, 'POST', '/ricetrade/requirements', {
      buyer_type: 'domestic', product_form: 'milled', rice_type: 'hom_mali', product_description: 'ข้าวหอมมะลิ', quantity: 100,
      delivery_from: day(0), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pt.point_id, supplier_types: ['Cooperative'],
      allocation_method: 'landed_cost',
    }, 201)).round_id;
    const offer = await call(C.tok, 'PUT', `/ricetrade/rounds/${roundId}/offer`, { price_basis: 'ex_mill', unit_price: 15000, max_qty: 100, origin_address: '10 หมู่ 2 ต.เกษตรวิสัย', origin_province: 'ร้อยเอ็ด', lot_id: lot.lot_id });
    await call(L.tok, 'PUT', `/ricetrade/offers/${offer.offer_id}/transport-quote`, { price_per_unit: 400 });
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [roundId]);
    await call(B.tok, 'GET', `/ricetrade/rounds/${roundId}`);
    await call(B.tok, 'POST', `/ricetrade/rounds/${roundId}/allocation/confirm`);
    alloc = (await call(C.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === roundId);
    await call(C.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/decision`, { accept: true });
    alloc = (await call(C.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === roundId);
    assert.ok(alloc.po_number);
    assert.equal((await call(F.tok, 'GET', '/ricetrade/me')).roles.lender, true);
  });

  await t.test('ขอสินเชื่อ → ผู้ให้กู้อนุมัติ (ไม่เกินมูลค่าใบสั่งซื้อ) · ผู้อื่นมองไม่เห็น', async () => {
    assert.ok((await call(C.tok, 'GET', '/ricetrade/lenders')).some((x) => x.org_id === F.id));
    const body = { allocation_id: alloc.allocation_id, lender_org_id: F.id, requested_amount: 1000000, purpose: 'รับซื้อข้าวเปลือกจากสมาชิกเพื่อสีส่งตามใบสั่งซื้อ' };
    assert.equal((await call(C.tok, 'POST', '/ricetrade/finance/applications', { ...body, lender_org_id: M.id }, 400)).error, 'lender_not_verified');
    assert.equal((await call(C.tok, 'POST', '/ricetrade/finance/applications', { ...body, requested_amount: 2000000 }, 409)).error, 'amount_exceeds_po_value');
    await call(M.tok, 'POST', '/ricetrade/finance/applications', body, 404);
    appId = (await call(C.tok, 'POST', '/ricetrade/finance/applications', body, 201)).app_id;
    assert.equal((await call(C.tok, 'POST', '/ricetrade/finance/applications', body, 409)).error, 'finance_already_active');
    await call(M.tok, 'GET', `/ricetrade/finance/applications/${appId}`, undefined, 404);
    await call(B.tok, 'GET', `/ricetrade/finance/applications/${appId}`, undefined, 404);
    const lst = await call(F.tok, 'GET', '/ricetrade/finance/applications');
    const a = lst.as_lender.find((x) => x.app_id === appId);
    assert.equal(Number(a.po_value), 1500000);
    assert.equal(a.status, 'submitted');
    assert.equal((await call(C.tok, 'POST', `/ricetrade/finance/applications/${appId}/decision`, { approve: true }, 403)).error, 'not_lender');
    const dec = { approve: true, approved_amount: 800000, repayment_due: day(60), repayment_account: 'ธ.ก.ส. สาขาเกษตรวิสัย บัญชี 020-1-23456-7 ชื่อบัญชี ธนาคารเพื่อการเกษตร (รับชำระสินเชื่อ)', terms: 'ดอกเบี้ยตามประกาศธนาคาร' };
    assert.equal((await call(F.tok, 'POST', `/ricetrade/finance/applications/${appId}/decision`, { ...dec, approved_amount: 2000000 }, 409)).error, 'amount_exceeds_po_value');
    assert.equal((await call(F.tok, 'POST', `/ricetrade/finance/applications/${appId}/decision`, { ...dec, repayment_account: '' }, 400)).error, 'repayment_account_required');
    await call(F.tok, 'POST', `/ricetrade/finance/applications/${appId}/decision`, dec);
    assert.equal((await call(F.tok, 'POST', `/ricetrade/finance/applications/${appId}/decision`, dec, 409)).error, 'application_not_submitted');
    assert.equal((await call(C.tok, 'POST', `/ricetrade/finance/applications/${appId}/cancel`, {}, 409)).error, 'application_not_submitted');
  });

  await t.test('เบิกเป็นงวดพร้อมหลักฐาน · ไม่เกินวงเงิน · ผู้ให้กู้เป็นผู้บันทึกการโอนเท่านั้น', async () => {
    const ev = await upload(C, 'receipt');
    assert.equal((await call(C.tok, 'POST', `/ricetrade/finance/applications/${appId}/disbursements`, { amount: 100, note: 'ไม่มีหลักฐาน' }, 400)).error, 'evidence_required');
    const otherLot = await call(M.tok, 'POST', '/ricetrade/lots', { product_form: 'paddy', rice_type: 'white', warehouse_name: 'คลังโรงสี', warehouse_address: '1 ถ.สุวรรณภูมิ', province: 'ร้อยเอ็ด', on_hand: 5 }, 201);
    assert.equal((await call(C.tok, 'POST', `/ricetrade/finance/applications/${appId}/disbursements`, { amount: 100, note: 'หลักฐานผิด', lot_ids: [otherLot.lot_id] }, 400)).error, 'lot_not_found');
    disbId = (await call(C.tok, 'POST', `/ricetrade/finance/applications/${appId}/disbursements`, {
      amount: 500000, note: 'รับซื้อข้าวเปลือกจากสมาชิก 45 ราย ตามใบรับซื้อแนบ', lot_ids: [lot.lot_id], file_ids: [ev],
    }, 201)).disb_id;
    const over = await call(C.tok, 'POST', `/ricetrade/finance/applications/${appId}/disbursements`, { amount: 400000, note: 'งวดที่ 2 เกินวงเงิน', lot_ids: [lot.lot_id] }, 409);
    assert.equal(over.error, 'exceeds_approved_limit');
    assert.equal(over.available, 300000);
    assert.equal((await call(C.tok, 'POST', `/ricetrade/finance/disbursements/${disbId}/decision`, { disburse: true }, 403)).error, 'not_lender');
    assert.equal((await call(F.tok, 'POST', `/ricetrade/finance/disbursements/${disbId}/decision`, { disburse: true, paid_to: 'สมาชิก 45 ราย' }, 400)).error, 'transfer_ref_required');
    await call(F.tok, 'POST', `/ricetrade/finance/disbursements/${disbId}/decision`, {
      disburse: true, paid_to: 'โอนตรงเข้าบัญชีสมาชิก 45 ราย ตามรายชื่อที่สหกรณ์แนบ', transfer_ref: 'BAAC-BULK-0001', disbursed_on: day(0),
    });
    assert.equal((await call(F.tok, 'POST', `/ricetrade/finance/disbursements/${disbId}/decision`, { disburse: false, note: 'ไม่อนุมัติงวดนี้' }, 409)).error, 'disbursement_already_decided');
    const d = await call(F.tok, 'GET', `/ricetrade/finance/applications/${appId}`);
    assert.equal(d.my_role, 'lender');
    assert.deepEqual(d.totals, { approved: 800000, disbursed: 500000, pending: 0, repaid: 0, outstanding: 500000, available: 300000 });
    assert.equal(d.disbursements[0].lots[0].lot_no, lot.lot_no);
    assert.equal(d.disbursements[0].files.length, 1);
    // ผู้ให้กู้เปิดหลักฐานการเบิกได้ · คนอื่นไม่ได้
    assert.equal((await fetch(`${base}/ricetrade/files/${ev}`, { headers: { Authorization: `Bearer ${F.tok}` } })).status, 200);
    await call(M.tok, 'GET', `/ricetrade/files/${ev}`, undefined, 404);
    assert.equal((await call(F.tok, 'POST', `/ricetrade/finance/applications/${appId}/close`, {}, 409)).error, 'finance_outstanding');
  });

  await t.test('ใบแจ้งหนี้แยกบัญชี: ค่าข้าว (จ่ายเข้าบัญชีผู้ให้กู้) · ค่าขนส่ง (ผู้ขนส่ง)', async () => {
    assert.equal((await call(C.tok, 'POST', '/ricetrade/invoices', { allocation_id: alloc.allocation_id, kind: 'rice', due_date: day(15) }, 409)).error, 'nothing_to_invoice');
    const dl = await call(C.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/deliveries`, { delivered_on: day(0), quantity: 40 }, 201);
    await call(B.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/decision`, { confirm: true, received_by: 'คุณคลัง' });
    const bill = await call(C.tok, 'GET', '/ricetrade/invoices/billable');
    const r = bill.find((x) => x.allocation_id === alloc.allocation_id && x.kind === 'rice');
    assert.equal(Number(r.uninvoiced_qty), 40);
    assert.equal(r.pay_to_lender.app_id, appId);
    assert.equal((await call(C.tok, 'POST', '/ricetrade/invoices', { allocation_id: alloc.allocation_id, kind: 'rice', due_date: day(15), deduction_amount: 10000 }, 400)).error, 'deduction_note_required');
    riceInv = await call(C.tok, 'POST', '/ricetrade/invoices', {
      allocation_id: alloc.allocation_id, kind: 'rice', due_date: day(15), deduction_amount: 10000, deduction_note: 'ข้าวหักเกินสเปก 0.5%', pay_to_account: 'บัญชีสหกรณ์เอง',
    }, 201);
    assert.equal(Number(riceInv.net_amount), 590000);
    assert.equal(riceInv.pay_to_lender_org_id, F.id);
    assert.match(riceInv.pay_to_account, /รับชำระสินเชื่อ/);
    assert.match(riceInv.invoice_no, /^AGL-INV-/);
    assert.equal((await call(C.tok, 'POST', '/ricetrade/invoices', { allocation_id: alloc.allocation_id, kind: 'rice', due_date: day(15) }, 409)).error, 'nothing_to_invoice');
    assert.equal((await call(C.tok, 'POST', '/ricetrade/invoices', { allocation_id: alloc.allocation_id, kind: 'freight', due_date: day(15), pay_to_account: 'xxxxx' }, 403)).error, 'not_carrier');
    const fb = (await call(L.tok, 'GET', '/ricetrade/invoices/billable')).find((x) => x.allocation_id === alloc.allocation_id);
    assert.equal(fb.kind, 'freight');
    assert.equal(Number(fb.unit_price), 400);
    assert.equal((await call(L.tok, 'POST', '/ricetrade/invoices', { allocation_id: alloc.allocation_id, kind: 'freight', due_date: day(7) }, 400)).error, 'pay_to_account_required');
    frtInv = await call(L.tok, 'POST', '/ricetrade/invoices', { allocation_id: alloc.allocation_id, kind: 'freight', due_date: day(7), pay_to_account: 'กสิกรไทย 123-4-56789-0 บจก.ขนส่งข้าว' }, 201);
    assert.equal(Number(frtInv.net_amount), 16000);
    assert.match(frtInv.invoice_no, /^AGL-FRT-/);
    assert.equal(frtInv.pay_to_lender_org_id, null);
    const inv = await call(B.tok, 'GET', '/ricetrade/invoices');
    assert.deepEqual(inv.payable.filter((x) => x.allocation_id === alloc.allocation_id).map((x) => x.kind).sort(), ['freight', 'rice']);
    assert.equal((await call(F.tok, 'GET', '/ricetrade/invoices')).lender.length, 1);
  });

  await t.test('ชำระ: ผู้ซื้อบันทึก → ผู้รับเงินยืนยัน · ผู้ขายยืนยันแทนผู้ให้กู้ไม่ได้ · หักหนี้ + คืนส่วนเกิน', async () => {
    assert.equal((await call(B.tok, 'POST', `/ricetrade/invoices/${riceInv.invoice_id}/payments`, { amount: 600000, paid_on: day(0), ref: 'TRF-1' }, 409)).error, 'exceeds_invoice_remaining');
    await call(C.tok, 'POST', `/ricetrade/invoices/${riceInv.invoice_id}/payments`, { amount: 1000, paid_on: day(0), ref: 'TRF-1' }, 404); // L3: ผู้จ่ายของใบเท่านั้น (ผู้ขายจ่ายใบของผู้อื่นไม่ได้)
    slip = await upload(B, 'slip');
    const p = await call(B.tok, 'POST', `/ricetrade/invoices/${riceInv.invoice_id}/payments`, { amount: 590000, paid_on: day(0), method: 'transfer', ref: 'KBANK-TRF-778899', file_ids: [slip] }, 201);
    assert.equal(p.payee_org_id, F.id);
    await call(C.tok, 'POST', `/ricetrade/payments/${p.payment_id}/acknowledge`, { received: true }, 404); // BR-013
    const ack = await call(F.tok, 'POST', `/ricetrade/payments/${p.payment_id}/acknowledge`, { received: true });
    assert.deepEqual(ack, { status: 'received', applied_to_loan: 500000, surplus_to_supplier: 90000, invoice_status: 'paid' });
    const d = await call(C.tok, 'GET', `/ricetrade/finance/applications/${appId}`);
    assert.equal(d.totals.outstanding, 0);
    assert.equal(d.repayments[0].source, 'buyer_payment');
    assert.equal(d.repayments[0].invoice_no, riceInv.invoice_no);
    assert.equal((await fetch(`${base}/ricetrade/files/${slip}`, { headers: { Authorization: `Bearer ${F.tok}` } })).status, 200);
    assert.equal((await call(F.tok, 'POST', `/ricetrade/payments/${p.payment_id}/surplus-returned`, {}, 400)).error, 'transfer_ref_required');
    await call(F.tok, 'POST', `/ricetrade/payments/${p.payment_id}/surplus-returned`, { ref: 'BAAC-RET-0001' });
    assert.equal((await call(F.tok, 'POST', `/ricetrade/payments/${p.payment_id}/surplus-returned`, { ref: 'BAAC-RET-0001' }, 409)).error, 'no_surplus_to_return');
    // ค่าขนส่ง: ไม่ได้รับ → จ่ายใหม่ → ได้รับ
    const f1 = await call(B.tok, 'POST', `/ricetrade/invoices/${frtInv.invoice_id}/payments`, { amount: 16000, paid_on: day(0), ref: 'TRF-F1' }, 201);
    assert.equal(f1.payee_org_id, L.id);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/invoices/${frtInv.invoice_id}/payments`, { amount: 1, paid_on: day(0), ref: 'TRF-F0' }, 409)).error, 'exceeds_invoice_remaining');
    assert.equal((await call(L.tok, 'POST', `/ricetrade/payments/${f1.payment_id}/acknowledge`, { received: false }, 400)).error, 'reason_required');
    await call(L.tok, 'POST', `/ricetrade/payments/${f1.payment_id}/acknowledge`, { received: false, note: 'ยังไม่เห็นยอดเข้า' });
    const f2 = await call(B.tok, 'POST', `/ricetrade/invoices/${frtInv.invoice_id}/payments`, { amount: 16000, paid_on: day(0), ref: 'TRF-F2' }, 201);
    assert.equal((await call(L.tok, 'POST', `/ricetrade/payments/${f2.payment_id}/acknowledge`, { received: true })).invoice_status, 'paid');
    assert.equal((await call(L.tok, 'POST', `/ricetrade/payments/${f2.payment_id}/acknowledge`, { received: true }, 409)).error, 'payment_already_acknowledged');
  });

  await t.test('ปิดสินเชื่อ → ใบแจ้งหนี้ถัดไปจ่ายผู้ขายตามปกติ · ยกเลิกใบแจ้งหนี้คืนเที่ยวให้ออกใหม่', async () => {
    await call(F.tok, 'POST', `/ricetrade/finance/applications/${appId}/close`, {});
    assert.equal((await call(F.tok, 'POST', `/ricetrade/finance/applications/${appId}/repayments`, { amount: 1, paid_on: day(0) }, 409)).error, 'application_not_approved');
    const dl = await call(C.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/deliveries`, { delivered_on: day(0), quantity: 10 }, 201);
    await call(B.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/decision`, { confirm: true, received_by: 'คุณคลัง' });
    assert.equal((await call(C.tok, 'POST', '/ricetrade/invoices', { allocation_id: alloc.allocation_id, kind: 'rice', due_date: day(15) }, 400)).error, 'pay_to_account_required');
    const i2 = await call(C.tok, 'POST', '/ricetrade/invoices', { allocation_id: alloc.allocation_id, kind: 'rice', due_date: day(15), pay_to_account: 'ธ.ก.ส. บัญชีสหกรณ์ 020-9-99999-9' }, 201);
    assert.equal(i2.pay_to_lender_org_id, null);
    assert.equal(Number(i2.net_amount), 150000);
    const sumB = await call(B.tok, 'GET', '/ricetrade/summary');
    assert.equal(sumB.buyer.payable.rice, 150000);
    assert.equal(sumB.buyer.payable.freight, 0);
    assert.equal(sumB.buyer.contracts.received, 50);
    await call(B.tok, 'POST', `/ricetrade/invoices/${i2.invoice_id}/cancel`, { reason: 'ผิด' }, 404);
    await call(C.tok, 'POST', `/ricetrade/invoices/${i2.invoice_id}/cancel`, { reason: 'แก้เลขบัญชี' });
    assert.equal(Number((await call(C.tok, 'GET', '/ricetrade/invoices/billable')).find((x) => x.allocation_id === alloc.allocation_id).uninvoiced_qty), 10);
    const sumC = await call(C.tok, 'GET', '/ricetrade/summary');
    assert.equal(sumC.supplier.orders.delivered, 50);
    assert.equal(sumC.supplier.receivable.outstanding, 0);
    const sumF = await call(F.tok, 'GET', '/ricetrade/summary');
    assert.equal(sumF.lender.repaid, 500000);
    assert.equal(sumF.lender.outstanding, 0);
    assert.equal((await call(L.tok, 'GET', '/ricetrade/summary')).carrier.receivable, 0);
  });

  await t.test('Control Tower (ทีมงาน)', async () => {
    await call(B.tok, 'GET', '/admin/rice-control-tower', undefined, 403);
    const ct = await call(ADMIN, 'GET', '/admin/rice-control-tower');
    assert.ok(ct.matched.accepted_qty >= 100);
    assert.ok(ct.delivery.confirmed_qty >= 50);
    assert.ok(ct.finance.repaid >= 500000);
    assert.ok(ct.settlement.rice.received >= 590000);
    assert.ok(ct.settlement.freight.received >= 16000);
    assert.ok(ct.by_province.some((x) => x.province === 'ร้อยเอ็ด'));
    assert.ok(Array.isArray(ct.shortfall) && ct.shortfall.length <= 20);
    assert.ok(ct.shortfall.every((x) => Number(x.delivered_qty) < Number(x.quantity)));
  });
});
