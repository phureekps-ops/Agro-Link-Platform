/*
 * End-to-end: ประมูลซื้อแม่ปุ๋ยร่วมของสหกรณ์ — real HTTP API + real PostgreSQL
 * (grant_group_buy.sql + grant_offline_payment.sql และ migration ของ procurement/contract/ledger)
 *
 * รวมออเดอร์ → แปลงเป็นประมูลแบบปิด → เสนอราคา → ปิดประมูล/สัญญา → PO → รับทราบ → GRN → ใบแจ้งหนี้
 * → ชำระ (นอกระบบ: แจ้งโอน + หลักฐาน → ผู้ขายยืนยัน) → แบ่งต้นทุน (นอกระบบ/ledger)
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

// PNG 1x1 สำหรับไฟล์สลิปทดสอบ
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const day = (offset = 0) => new Date(Date.now() + 7 * 3600e3 + offset * 864e5).toISOString().slice(0, 10);

test('ประมูลซื้อแม่ปุ๋ยร่วม: รวมออเดอร์ → ประมูลแบบปิด → สัญญา/PO/GRN/ใบแจ้งหนี้ → จ่ายนอกระบบ → แบ่งต้นทุน', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `gb-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `gb-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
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
  // องค์กรที่ผ่าน KYB แล้ว (เหมือนที่ admin อนุมัติ KYB: vendor_profile + activate_vendor เปิดบัญชี vendor_settlement)
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code)
       VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `G${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
    await db.query('SELECT partner.activate_vendor($1)', [id]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const A = await org('Cooperative', 'สหกรณ์หัวขบวน A');
  const B = await org('Cooperative', 'สหกรณ์ B');
  const C = await org('Cooperative', 'สหกรณ์ C');
  const S1 = await org('InputSupplier', 'ผู้ขายแม่ปุ๋ย 1');
  const S2 = await org('InputSupplier', 'ผู้ขายแม่ปุ๋ย 2');
  const account = async (id) => (await db.query(`SELECT account_id FROM ledger.account WHERE owner_id = $1 AND account_type = 'vendor_settlement'`, [id])).rows[0].account_id;

  /** รอบหนึ่งรอบตั้งแต่เปิดรวมออเดอร์จนผู้ขายออกใบแจ้งหนี้ */
  async function roundToInvoice(label, qty) {
    const gb = (await call(A.tok, 'POST', '/procurement/group-buys', {
      category: 'input_product', product_description: `แม่ปุ๋ย 46-0-0 ${label}`, target_unit: 'ตัน', min_total_qty: 20,
      closes_at: new Date(Date.now() + 864e5).toISOString(),
    }, 201)).group_buy_id;
    await call(A.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: qty.A }, 201);
    await call(B.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: qty.B }, 201);
    if (qty.C) await call(C.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: qty.C }, 201);
    const total = qty.A + qty.B + (qty.C || 0);

    const conv = await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, {
      lead_org_id: A.id, closes_at: new Date(Date.now() + 3600e3).toISOString(), bid_visibility: 'sealed',
    }, 201);
    const auctionId = conv.auction.auction_id;
    await call(S1.tok, 'POST', `/procurement/auctions/${auctionId}/bids`, { bid_price: 15800, bid_quantity: total }, 201);
    await call(S2.tok, 'POST', `/procurement/auctions/${auctionId}/bids`, { bid_price: 15500, bid_quantity: total }, 201);
    // ประมูลแบบปิด: ระหว่างประมูลทั้งผู้ขายและหัวขบวนไม่เห็นราคาต่ำสุด
    assert.equal((await call(S1.tok, 'GET', `/procurement/auctions/${auctionId}`)).current_lowest_bid, undefined);
    assert.equal((await call(A.tok, 'GET', `/procurement/auctions/${auctionId}`)).current_lowest_bid, undefined);
    await call(A.tok, 'POST', `/procurement/auctions/${auctionId}/close`, {});
    const rfqId = conv.rfqId;
    const contract = (await call(S2.tok, 'GET', '/procurement/contracts/mine')).find((c) => c.rfq_id === rfqId);
    assert.ok(contract, 'ผู้เสนอราคาต่ำสุด (ผู้ขาย 2) ได้สัญญา');

    const po = (await call(A.tok, 'POST', '/procurement/purchase-orders', {
      contract_id: contract.contract_id, quantity: total, quantity_unit: 'ton', unit_price: 15500,
      delivery_location: 'สหกรณ์ A', needed_by_date: day(7),
    }, 201)).po_id;
    await call(S2.tok, 'POST', `/procurement/purchase-orders/${po}/acknowledge`, {});
    await call(A.tok, 'POST', '/procurement/goods-receipts', { po_id: po, received_quantity: total, accepted_quantity: total }, 201);
    const inv = await call(S2.tok, 'POST', '/procurement/invoices', { po_id: po, due_date: day(30) }, 201);
    return { gb, auctionId, contractId: contract.contract_id, po, invoiceId: inv.invoice_id, amount: Number(inv.amount), total };
  }

  let R1;
  await t.test('รวมออเดอร์ + ประมูลแบบปิด: ผู้ขายเข้าร่วมรอบไม่ได้ ไม่มีใครเห็นราคาระหว่างประมูล', async () => {
    const gb = (await call(A.tok, 'POST', '/procurement/group-buys', {
      category: 'input_product', product_description: 'ตรวจสิทธิ์', target_unit: 'ตัน', min_total_qty: 1,
      closes_at: new Date(Date.now() + 864e5).toISOString(),
    }, 201)).group_buy_id;
    await call(S1.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 1 }, 403);

    R1 = await roundToInvoice('รอบ 1', { A: 12, B: 10, C: 8 });
    assert.equal(R1.amount, 30 * 15500);
  });

  await t.test('แบ่งต้นทุนก่อนชำระใบแจ้งหนี้ → 409 พร้อมเหตุผล (เดิมเป็น 500)', async () => {
    const r = await call(A.tok, 'POST', `/procurement/group-buys/${R1.gb}/settle`, {}, 409);
    assert.equal(r.error, 'cannot_settle');
    assert.match(r.detail, /ใบแจ้งหนี้/);
    await call(B.tok, 'POST', `/procurement/group-buys/${R1.gb}/settle`, {}, 403);
    await call(A.tok, 'POST', `/procurement/group-buys/${R1.gb}/settle`, { mode: 'cash' }, 400);
  });

  await t.test('จ่ายผ่าน ledger ไม่ได้เมื่อบัญชีในระบบไม่มีเงิน → 409 (ไม่ใช่ 500)', async () => {
    const r = await call(A.tok, 'POST', `/procurement/invoices/${R1.invoiceId}/pay`, {}, 409);
    assert.equal(r.error, 'cannot_pay_invoice');
  });

  let firstReport;
  await t.test('แจ้งโอนนอกระบบ: เฉพาะผู้ออก PO, ต้องมีหลักฐาน, แจ้งซ้ำไม่ได้', async () => {
    const url = `/procurement/invoices/${R1.invoiceId}/offline-payments`;
    const good = { paid_on: day(0), bank_ref: 'KTB-0001234', file_base64: PNG, content_type: 'image/png', file_name: 'slip.png' };
    await call(B.tok, 'POST', url, good, 403);
    await call(S2.tok, 'POST', url, good, 403);
    assert.equal((await call(A.tok, 'POST', url, { paid_on: day(0), bank_ref: 'KTB-1' }, 400)).error, 'evidence_required');
    assert.equal((await call(A.tok, 'POST', url, { ...good, file_base64: undefined, evidence_url: 'http://x.example/slip' }, 400)).error, 'invalid_evidence_url');
    assert.equal((await call(A.tok, 'POST', url, { ...good, paid_on: day(3) }, 400)).error, 'paid_on_in_future');
    assert.equal((await call(A.tok, 'POST', url, { ...good, bank_ref: 'x' }, 400)).error, 'invalid_bank_ref');
    assert.equal((await call(A.tok, 'POST', url, { ...good, content_type: 'text/html' }, 400)).error, 'unsupported_content_type');

    firstReport = await call(A.tok, 'POST', url, good, 201);
    assert.equal(firstReport.status, 'reported');
    assert.equal(Number(firstReport.amount), R1.amount, 'ยอดแจ้งโอน = ยอดใบแจ้งหนี้ (ระบบกำหนด ผู้จ่ายแก้ไม่ได้)');
    assert.equal((await call(A.tok, 'POST', url, good, 409)).error, 'offline_payment_already_reported');

    // ผู้ขายเห็นรายการรอยืนยัน · ไฟล์สลิปเปิดได้เฉพาะผู้จ่าย/ผู้รับ
    const mine = await call(S2.tok, 'GET', '/procurement/offline-payments/mine');
    const row = mine.find((p) => p.payment_id === firstReport.payment_id);
    assert.ok(row && row.is_payee && !row.is_payer && row.has_file && row.invoice_no);
    const ev = await fetch(`${base}/procurement/offline-payments/${firstReport.payment_id}/evidence`, { headers: { Authorization: `Bearer ${S2.tok}` } });
    assert.equal(ev.status, 200);
    assert.equal(ev.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await ev.arrayBuffer()).toString('base64'), PNG);
    await call(B.tok, 'GET', `/procurement/offline-payments/${firstReport.payment_id}/evidence`, undefined, 404);
  });

  await t.test('ผู้รับเงินปฏิเสธ (ไม่พบยอดโอน) → ผู้จ่ายแจ้งใหม่ → ผู้รับยืนยัน → ใบแจ้งหนี้/PO/สัญญาปิดครบ', async () => {
    await call(A.tok, 'POST', `/procurement/offline-payments/${firstReport.payment_id}/confirm`, {}, 403);
    await call(B.tok, 'POST', `/procurement/offline-payments/${firstReport.payment_id}/confirm`, {}, 404);
    await call(S2.tok, 'POST', `/procurement/offline-payments/${firstReport.payment_id}/reject`, {}, 400);
    await call(S2.tok, 'POST', `/procurement/offline-payments/${firstReport.payment_id}/reject`, { reason: 'ยังไม่พบยอดเข้าบัญชี' });
    await call(S2.tok, 'POST', `/procurement/offline-payments/${firstReport.payment_id}/confirm`, {}, 409);

    const second = await call(A.tok, 'POST', `/procurement/invoices/${R1.invoiceId}/offline-payments`, {
      paid_on: day(0), bank_ref: 'KTB-0005678', evidence_url: 'https://drive.example.com/slip-5678',
    }, 201);
    const ok = await call(S2.tok, 'POST', `/procurement/offline-payments/${second.payment_id}/confirm`, { note: 'ได้รับครบ' });
    assert.deepEqual(ok, { status: 'confirmed', target: 'invoice' });
    await call(S2.tok, 'POST', `/procurement/offline-payments/${second.payment_id}/confirm`, {}, 409);

    const inv = (await db.query('SELECT status, payment_method, paid_at, paid_entry_id FROM procurement.invoice WHERE invoice_id = $1', [R1.invoiceId])).rows[0];
    assert.equal(inv.status, 'paid');
    assert.equal(inv.payment_method, 'offline');
    assert.ok(inv.paid_at);
    assert.equal(inv.paid_entry_id, null, 'ไม่มีรายการ ledger — เงินจริงโอนนอกระบบ');
    assert.equal((await db.query('SELECT status FROM procurement.purchase_order WHERE po_id = $1', [R1.po])).rows[0].status, 'completed');
    assert.equal((await db.query('SELECT status FROM contract.contract WHERE contract_id = $1', [R1.contractId])).rows[0].status, 'completed');

    // จ่ายซ้ำผ่าน ledger หรือแจ้งโอนซ้ำไม่ได้แล้ว
    await call(A.tok, 'POST', `/procurement/invoices/${R1.invoiceId}/pay`, {}, 409);
    assert.equal((await call(A.tok, 'POST', `/procurement/invoices/${R1.invoiceId}/offline-payments`, {
      paid_on: day(0), bank_ref: 'KTB-9', evidence_url: 'https://x.example/s',
    }, 409)).error, 'invoice_not_payable');
  });

  await t.test('แบ่งต้นทุนแบบนอกระบบ: ผู้ร่วมรอบแจ้งโอนส่วนของตน → หัวขบวนยืนยัน → แผนปิดเมื่อครบทุกราย', async () => {
    const st = await call(A.tok, 'POST', `/procurement/group-buys/${R1.gb}/settle`, { mode: 'offline' });
    assert.equal(st.mode, 'offline');
    assert.equal(st.lines.length, 2);
    assert.ok(st.lines.every((l) => l.status === 'pending' && !l.transfer_entry_id), 'โหมดนอกระบบไม่ย้ายเงินใน ledger');
    assert.match((await call(A.tok, 'POST', `/procurement/group-buys/${R1.gb}/settle`, { mode: 'offline' }, 409)).detail, /มีแผน/);

    const lead = await call(A.tok, 'GET', `/procurement/group-buys/${R1.gb}/settlement`);
    assert.equal(lead.isLead, true);
    assert.equal(lead.plan.settlement_mode, 'offline');
    assert.equal(lead.plan.status, 'pending');
    assert.equal(lead.lines.length, 2);
    const lineB = lead.lines.find((l) => l.participant_org_id === B.id);
    const lineC = lead.lines.find((l) => l.participant_org_id === C.id);
    assert.equal(Number(lineB.amount), Math.round((10 / 30) * R1.amount * 100) / 100);
    assert.equal(Number(lineC.amount), Math.round((8 / 30) * R1.amount * 100) / 100);

    const own = await call(B.tok, 'GET', `/procurement/group-buys/${R1.gb}/settlement`);
    assert.equal(own.isLead, false);
    assert.deepEqual(own.lines.map((l) => l.line_id), [lineB.line_id], 'ผู้ร่วมรอบเห็นเฉพาะส่วนของตน');

    const lineUrl = (l) => `/procurement/group-buys/${R1.gb}/settlement/lines/${l.line_id}/offline-payments`;
    const rep = { paid_on: day(-1), bank_ref: 'BAAC-778899', evidence_url: 'https://drive.example.com/b' };
    await call(C.tok, 'POST', lineUrl(lineB), rep, 403);
    await call(B.tok, 'POST', `/procurement/group-buys/${R1.gb}/settlement/lines/${lineC.line_id}/offline-payments`, rep, 403);
    const pB = await call(B.tok, 'POST', lineUrl(lineB), rep, 201);
    assert.equal(Number(pB.amount), Number(lineB.amount));
    await call(B.tok, 'POST', `/procurement/offline-payments/${pB.payment_id}/confirm`, {}, 403);
    assert.equal((await call(A.tok, 'POST', `/procurement/offline-payments/${pB.payment_id}/confirm`, {})).target, 'settlement_line');

    let now = await call(A.tok, 'GET', `/procurement/group-buys/${R1.gb}/settlement`);
    assert.equal(now.plan.status, 'pending', 'ยังเหลือ C');
    const lb = now.lines.find((l) => l.line_id === lineB.line_id);
    assert.equal(lb.status, 'paid');
    assert.equal(lb.settled_via, 'offline');
    assert.equal(lb.offline_status, 'confirmed');

    const pC = await call(C.tok, 'POST', lineUrl(lineC), { ...rep, bank_ref: 'BAAC-112233', file_base64: PNG, content_type: 'image/png' }, 201);
    await call(A.tok, 'POST', `/procurement/offline-payments/${pC.payment_id}/confirm`, {});
    now = await call(A.tok, 'GET', `/procurement/group-buys/${R1.gb}/settlement`);
    assert.equal(now.plan.status, 'distributed');
    assert.ok(now.lines.every((l) => l.status === 'paid' && l.settled_via === 'offline'));
    await call(B.tok, 'POST', lineUrl(lineB), rep, 409);

    const aMine = await call(A.tok, 'GET', '/procurement/offline-payments/mine');
    assert.ok(aMine.some((p) => p.is_payer && p.invoice_id === R1.invoiceId && p.status === 'confirmed'));
    assert.ok(aMine.some((p) => p.is_payee && p.group_buy_id === R1.gb && p.status === 'confirmed'));
  });

  await t.test('โหมด ledger เดิมยังทำงาน: จ่ายผ่าน ledger → แบ่งต้นทุน → บรรทัดที่เงินไม่พอ (failed) ปิดด้วยการโอนนอกระบบได้', async () => {
    const R2 = await roundToInvoice('รอบ 2', { A: 6, B: 4 });
    // จำลองเงินเข้าบัญชีหัวขบวนในระบบ (แทนเงินจากธนาคาร — ทดสอบเท่านั้น)
    await db.query(`SELECT ledger.transfer_funds($1, $2, $3, 'Adjustment', 'test funding', NULL, NULL, true)`, [await account(S1.id), await account(A.id), R2.amount]);
    const paid = await call(A.tok, 'POST', `/procurement/invoices/${R2.invoiceId}/pay`, {});
    assert.equal(paid.status, 'paid');
    assert.ok(paid.payment_entry_id);

    const st = await call(A.tok, 'POST', `/procurement/group-buys/${R2.gb}/settle`, {});
    assert.equal(st.mode, 'ledger');
    assert.equal(st.lines.length, 1);
    assert.equal(st.lines[0].status, 'failed', 'สหกรณ์ B ไม่มีเงินในระบบ');

    const p = await call(B.tok, 'POST', `/procurement/group-buys/${R2.gb}/settlement/lines/${st.lines[0].line_id}/offline-payments`, {
      paid_on: day(0), bank_ref: 'SCB-445566', evidence_url: 'https://drive.example.com/r2',
    }, 201);
    await call(A.tok, 'POST', `/procurement/offline-payments/${p.payment_id}/confirm`, {});
    const now = await call(A.tok, 'GET', `/procurement/group-buys/${R2.gb}/settlement`);
    assert.equal(now.plan.settlement_mode, 'ledger');
    assert.equal(now.plan.status, 'distributed');
    assert.equal(now.lines[0].status, 'paid');
    assert.equal(now.lines[0].settled_via, 'offline');
    assert.equal(now.lines[0].failure_reason, null);
  });

  assert.doesNotMatch(log, /Unhandled|TypeError|ReferenceError/);
});
