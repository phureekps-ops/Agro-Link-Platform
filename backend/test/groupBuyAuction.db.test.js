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
  async function org(type, name, roleStatus = 'Verified') {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code)
       VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `G${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, type, roleStatus]);
    await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
    if (roleStatus === 'Verified') await db.query('SELECT partner.activate_vendor($1)', [id]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const A = await org('Cooperative', 'สหกรณ์หัวขบวน A');
  const B = await org('Cooperative', 'สหกรณ์ B');
  const C = await org('Cooperative', 'สหกรณ์ C');
  const S1 = await org('InputSupplier', 'ผู้ขายแม่ปุ๋ย 1');
  const S2 = await org('InputSupplier', 'ผู้ขายแม่ปุ๋ย 2');
  const L1 = await org('Logistics', 'ขนส่งสมาชิก');
  const L2 = await org('Logistics', 'ขนส่งยังไม่ยืนยัน', 'Pending');
  const addr = (n) => ({
    delivery_address: `${n} หมู่ 3 ถนนมิตรภาพ ตำบลในเมือง อำเภอเมือง`, delivery_province: 'ขอนแก่น',
    contact_name: `ผู้จัดการ ${n}`, contact_phone: '081-234-5678',
  });
  // ประมูลรวมออเดอร์ปิดตามเวลาเท่านั้น (หัวขบวนปิดก่อนเวลาไม่ได้) → จำลองเวลาหมดแล้วจึงปิด
  const expire = (auctionId) => db.query(
    `UPDATE procurement.auction SET starts_at = LEAST(starts_at, now() - interval '2 minutes'), closes_at = now() - interval '1 minute'
      WHERE auction_id = $1`, [auctionId],
  );
  const account = async (id) => (await db.query(`SELECT account_id FROM ledger.account WHERE owner_id = $1 AND account_type = 'vendor_settlement'`, [id])).rows[0].account_id;

  /**
   * รอบแบบเดิม (award_mode = lead_settlement: หัวขบวนออก PO/จ่ายรวม แล้วแบ่งต้นทุน) ตั้งแต่เปิดรวมออเดอร์จนผู้ขายออกใบแจ้งหนี้
   * — การแปลงรอบหลัง grant_group_buy_fulfillment.sql เป็นแบบแยกรายผู้ซื้อ จึงจำลองรอบเก่าด้วยการตั้ง award_mode ตรงในฐานข้อมูล
   */
  async function roundToInvoice(label, qty) {
    const gb = (await call(A.tok, 'POST', '/procurement/group-buys', {
      category: 'input_product', product_description: `แม่ปุ๋ย 46-0-0 ${label}`, target_unit: 'ตัน', min_total_qty: 20,
      closes_at: new Date(Date.now() + 864e5).toISOString(),
    }, 201)).group_buy_id;
    await call(A.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: qty.A, ...addr('A') }, 201);
    await call(B.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: qty.B, ...addr('B') }, 201);
    if (qty.C) await call(C.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: qty.C, ...addr('C') }, 201);
    const total = qty.A + qty.B + (qty.C || 0);

    const conv = await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, {
      lead_org_id: A.id, closes_at: new Date(Date.now() + 3600e3).toISOString(), bid_visibility: 'sealed',
    }, 201);
    await db.query(`UPDATE procurement.group_buy SET award_mode = 'lead_settlement' WHERE group_buy_id = $1`, [gb]);
    const auctionId = conv.auction.auction_id;
    // ประมูลรวมออเดอร์ปุ๋ยแนบมาตรฐานสินค้า (grant_market_standard_all_buyers.sql) · ผู้ขายเปิดดูได้
    if (label === 'รอบ 1') {
      assert.ok(conv.market_request_id);
      const v = await call(S1.tok, 'GET', `/market-terms/${conv.market_request_id}`);
      assert.ok(v.standards.some((x) => x.code === 'พ.ร.บ.ปุ๋ย พ.ศ. 2518'));
    }
    await call(S1.tok, 'POST', `/procurement/auctions/${auctionId}/bids`, { bid_price: 15800, bid_quantity: total }, 201);
    await call(S2.tok, 'POST', `/procurement/auctions/${auctionId}/bids`, { bid_price: 15500, bid_quantity: total }, 201);
    // ประมูลแบบปิด: ระหว่างประมูลทั้งผู้ขายและหัวขบวนไม่เห็นราคาต่ำสุด
    assert.equal((await call(S1.tok, 'GET', `/procurement/auctions/${auctionId}`)).current_lowest_bid, undefined);
    assert.equal((await call(A.tok, 'GET', `/procurement/auctions/${auctionId}`)).current_lowest_bid, undefined);
    await expire(auctionId);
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
    await call(S1.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 1, ...addr('S') }, 403);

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

  await t.test('ส่งถึงผู้ซื้อแต่ละราย: ประกาศล่วงหน้า → ผู้ขายเห็นผู้ซื้อทุกราย → ผู้ขนส่งเสนอค่าขนส่งต่อปลายทาง → ชนะแล้วได้ใบส่งสินค้ารายผู้ซื้อ + เรียกใช้ผู้ขนส่ง', async () => {
    const gb = (await call(A.tok, 'POST', '/procurement/group-buys', {
      category: 'input_product', product_description: 'แม่ปุ๋ยยูเรีย 46-0-0 ส่งถึงสหกรณ์', target_unit: 'ตัน', min_total_qty: 20,
      closes_at: new Date(Date.now() + 864e5).toISOString(),
    }, 201)).group_buy_id;
    // ต้องแจ้งที่อยู่จัดส่ง + ผู้ติดต่อตอนเข้าร่วม
    assert.equal((await call(C.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 8 }, 400)).error, 'invalid_delivery_address');
    assert.equal((await call(C.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 8, ...addr('C'), contact_phone: '12' }, 400)).error, 'invalid_contact_phone');
    await call(A.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 14, ...addr('A') }, 201);
    await call(B.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 10, ...addr('B') }, 201);
    await call(C.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 6, ...addr('C') }, 201);

    // รอบเก่าที่ยังไม่มีที่อยู่ → แปลงไม่ได้จนกว่าจะกรอก
    await db.query(`UPDATE procurement.group_buy_participant SET delivery_address = NULL WHERE group_buy_id = $1 AND org_id = $2`, [gb, B.id]);
    const startsAt = new Date(Date.now() + 2 * 864e5);
    const closesAt = new Date(Date.now() + 3 * 864e5);
    const conv = { lead_org_id: A.id, starts_at: startsAt.toISOString(), closes_at: closesAt.toISOString(), bid_visibility: 'sealed' };
    const miss = await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, conv, 409);
    assert.equal(miss.error, 'participants_missing_delivery_address');
    assert.ok(miss.org_names.some((n) => n.includes('สหกรณ์ B')));
    await call(B.tok, 'PUT', `/procurement/group-buys/${gb}/delivery`, addr('B'));
    await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { ...conv, starts_at: new Date(Date.now() - 864e5).toISOString() }, 400);
    await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { ...conv, closes_at: new Date(startsAt.getTime() - 3600e3).toISOString() }, 400);
    // ระยะเวลาเปิดรับราคาเลือกเป็นนาทีได้ (5 นาที ถึง 30 วัน)
    assert.equal((await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { ...conv, closes_at: undefined, duration_minutes: 3 }, 400)).error, 'invalid_duration_minutes');
    assert.equal((await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { ...conv, closes_at: undefined, duration_minutes: 50000 }, 400)).error, 'invalid_duration_minutes');
    const { auction } = await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { ...conv, closes_at: undefined, duration_minutes: 1440 }, 201);
    assert.equal(new Date(auction.closes_at).getTime() - new Date(auction.starts_at).getTime(), 1440 * 60e3, 'ปิดตลาด = เริ่ม + 1,440 นาที');
    const aid = auction.auction_id;
    assert.equal(new Date(auction.starts_at).getTime(), startsAt.getTime(), 'ประกาศล่วงหน้า 2 วัน');

    // ประกาศ: ผู้ขายเห็นชื่อ ที่อยู่ ปริมาณของผู้ซื้อทุกราย · ยังเสนอราคาไม่ได้จนถึงเวลาเริ่ม
    const ann = await call(S1.tok, 'GET', `/procurement/group-buy-auctions/${aid}`);
    assert.equal(ann.is_scheduled, true);
    assert.match(ann.price_terms, /ส่งถึง/);
    assert.equal(ann.buyers.length, 3);
    const buyerB = ann.buyers.find((x) => x.org_name.includes('สหกรณ์ B'));
    assert.equal(Number(buyerB.quantity), 10);
    assert.match(buyerB.delivery_address, /ถนนมิตรภาพ/);
    assert.equal(buyerB.delivery_province, 'ขอนแก่น');
    assert.equal(buyerB.contact_phone, undefined, 'เบอร์ผู้ติดต่อไม่แสดงในประกาศ');
    const list = await call(S1.tok, 'GET', '/procurement/auctions?status=open');
    const row = list.find((x) => x.auction_id === aid);
    assert.ok(row && row.is_scheduled && row.group_buy_id === gb);
    assert.equal((await call(S1.tok, 'POST', `/procurement/auctions/${aid}/bids`, { bid_price: 15000 }, 409)).error, 'auction_not_started');
    assert.equal((await call(A.tok, 'POST', `/procurement/auctions/${aid}/close`, {}, 409)).error, 'auction_not_started');

    // ผู้ขนส่ง: เฉพาะสมาชิกที่ยืนยันแล้วเห็นประกาศ และต้องเสนอครบทุกปลายทาง
    assert.equal((await call(L2.tok, 'GET', '/procurement/transport/announcements', undefined, 403)).error, 'not_transport_member');
    await call(S1.tok, 'GET', '/procurement/transport/announcements', undefined, 403);
    const anns = await call(L1.tok, 'GET', '/procurement/transport/announcements');
    const mine = anns.find((x) => x.auction_id === aid);
    assert.ok(mine && mine.buyers.length === 3 && mine.my_offer === null);
    const prices = mine.buyers.map((x, i) => ({ participant_id: x.participant_id, price: 4000 + i * 500 }));
    const partial = await call(L1.tok, 'PUT', `/procurement/transport/announcements/${aid}/offer`, { origin_province: 'ระยอง', prices: prices.slice(1) }, 400);
    assert.equal(partial.error, 'price_required_for_every_destination');
    await call(L2.tok, 'PUT', `/procurement/transport/announcements/${aid}/offer`, { origin_province: 'ระยอง', prices }, 403);
    const offer = await call(L1.tok, 'PUT', `/procurement/transport/announcements/${aid}/offer`, {
      origin_province: 'ระยอง', vehicle_type: 'รถพ่วง 22 ตัน', available_from: day(3), prices,
    });
    assert.equal(Number(offer.total_price), 4000 + 4500 + 5000);

    // ผู้ขายเห็นข้อเสนอขนส่งและเลือกไว้ล่วงหน้า
    const seen = await call(S2.tok, 'GET', `/procurement/group-buy-auctions/${aid}`);
    assert.equal(seen.transport_offers.length, 1);
    assert.equal(seen.transport_offers[0].lines.length, 3);
    await call(S2.tok, 'POST', `/procurement/group-buy-auctions/${aid}/transport-selection`, { offer_id: offer.offer_id });
    await call(S1.tok, 'POST', `/procurement/group-buy-auctions/${aid}/transport-selection`, { offer_id: offer.offer_id });
    assert.equal((await call(S2.tok, 'GET', `/procurement/group-buy-auctions/${aid}`)).my_transport_offer_id, offer.offer_id);

    // ก่อนเริ่มประมูลยังแก้ที่อยู่ได้ · ถึงเวลาเริ่มแล้วแก้ไม่ได้
    await call(C.tok, 'PUT', `/procurement/group-buys/${gb}/delivery`, { ...addr('C'), delivery_province: 'มหาสารคาม' });
    await db.query(`UPDATE procurement.auction SET starts_at = now() - interval '1 minute' WHERE auction_id = $1`, [aid]);
    assert.equal((await call(C.tok, 'PUT', `/procurement/group-buys/${gb}/delivery`, addr('C'), 409)).error, 'delivery_locked_after_auction_start');

    assert.equal((await call(S1.tok, 'POST', `/procurement/auctions/${aid}/bids`, { bid_price: 15000, bid_quantity: 20 }, 409)).error, 'group_buy_requires_full_quantity');
    await call(S1.tok, 'POST', `/procurement/auctions/${aid}/bids`, { bid_price: 15800, bid_quantity: 30 }, 201);
    // ราคาส่งถึงรายปลายทาง (Mode B): ต้องครบทุกผู้ซื้อ · ราคาเสนอ = ค่าเฉลี่ยถ่วงน้ำหนักตามปริมาณ
    const pid = (n) => ann.buyers.find((x) => x.org_name.includes(n)).participant_id;
    const dest = [{ participant_id: pid('หัวขบวน A'), delivered_unit_price: 15400 }, { participant_id: pid('สหกรณ์ B'), delivered_unit_price: 15500 }, { participant_id: pid('สหกรณ์ C'), delivered_unit_price: 15700 }];
    assert.equal((await call(S2.tok, 'POST', `/procurement/auctions/${aid}/bids`, { destination_prices: dest.slice(0, 2) }, 400)).error, 'price_required_for_every_buyer');
    await call(S2.tok, 'POST', `/procurement/auctions/${aid}/bids`, { destination_prices: dest }, 201);
    // หัวขบวนปิดก่อนเวลาที่ทีมงานตั้งไม่ได้
    const earlyClose = await call(A.tok, 'POST', `/procurement/auctions/${aid}/close`, {}, 409);
    assert.equal(earlyClose.error, 'group_buy_auction_closes_on_schedule');
    assert.ok(earlyClose.closes_at);
    assert.equal((await call(A.tok, 'GET', '/procurement/auctions/mine')).find((x) => x.auction_id === aid).group_buy_id, gb);
    await expire(aid);
    await call(A.tok, 'POST', `/procurement/auctions/${aid}/close`, {});

    // ยังไม่ออกเอกสารจนกว่าผู้ซื้ออนุมัติต้นทุนของตนและหัวขบวนยืนยันแผนกลุ่ม
    assert.equal((await call(S2.tok, 'GET', '/procurement/delivery-notes/mine')).filter((n) => n.group_buy_id === gb).length, 0);
    const awardUrl = `/procurement/group-buys/${gb}/award`;
    const awB = await call(B.tok, 'GET', awardUrl);
    assert.equal(awB.status, 'pending_approval');
    assert.equal(awB.lines.length, 1, 'ผู้ซื้อเห็นเฉพาะต้นทุนของตน');
    assert.equal(Number(awB.my_line.delivered_unit_price), 15500);
    assert.equal(Number(awB.my_line.amount), 155000);
    assert.match(awB.seller_name, /ผู้ขายแม่ปุ๋ย 2/);
    const awA = await call(A.tok, 'GET', awardUrl);
    assert.equal(awA.is_lead, true);
    assert.equal(awA.lines.length, 3);
    assert.equal(Number(awA.average_delivered_price), 15493.33, '(14×15,400 + 10×15,500 + 6×15,700) ÷ 30');
    assert.equal((await call(S2.tok, 'GET', awardUrl)).is_seller, true);
    await call(S1.tok, 'GET', awardUrl, undefined, 404);
    assert.equal((await call(A.tok, 'POST', `${awardUrl}/confirm`, {}, 409)).error, 'cannot_confirm_award');
    await call(B.tok, 'POST', `${awardUrl}/decision`, { decision: 'decline' }, 400);
    for (const who of [A, B, C]) await call(who.tok, 'POST', `${awardUrl}/decision`, { decision: 'approve' });
    assert.equal((await call(B.tok, 'POST', `${awardUrl}/decision`, { decision: 'approve' }, 409)).error, 'approval_closed');
    assert.match((await call(B.tok, 'POST', `${awardUrl}/confirm`, {}, 409)).detail, /หัวขบวน/);
    const conf = await call(A.tok, 'POST', `${awardUrl}/confirm`, {});
    assert.equal(conf.delivery_notes, 3);
    assert.equal(conf.award.status, 'confirmed');

    // ใบส่งสินค้าแยกรายผู้ซื้อ ตามปริมาณและที่อยู่ที่แจ้งไว้ ราคาส่งถึง
    const notes = (await call(S2.tok, 'GET', '/procurement/delivery-notes/mine')).filter((n) => n.group_buy_id === gb);
    assert.equal(notes.length, 3);
    const nB = notes.find((n) => n.buyer_name.includes('สหกรณ์ B'));
    const nC = notes.find((n) => n.buyer_name.includes('สหกรณ์ C'));
    assert.equal(Number(nB.quantity), 10);
    assert.equal(Number(nB.amount), 155000);
    assert.equal(nC.delivery_province, 'มหาสารคาม');
    assert.equal(Number(nC.unit_price), 15700, 'ราคาส่งถึงรายปลายทาง');
    assert.equal(Number(notes.find((n) => n.buyer_name.includes('หัวขบวน A')).amount), 14 * 15400);
    assert.ok(nB.committed_offer_id, 'ผู้ขนส่งที่เลือกไว้ตอนปิดประมูล = ผู้ขนส่งที่ตกลงกันไว้');
    assert.equal(nB.contact_phone, '0812345678', 'ผู้ชนะเห็นผู้ติดต่อในใบส่งสินค้า');
    assert.ok(/^DN-/.test(nB.delivery_note_no) && nB.is_seller && nB.status === 'issued');
    assert.equal(Number(nB.transport_price), Number(prices.find((x) => x.participant_id === buyerB.participant_id).price));
    const bNotes = (await call(B.tok, 'GET', '/procurement/delivery-notes/mine')).filter((n) => n.group_buy_id === gb);
    assert.deepEqual(bNotes.map((n) => n.delivery_note_id), [nB.delivery_note_id], 'ผู้ซื้อเห็นเฉพาะใบของตน');
    assert.equal((await call(S1.tok, 'GET', '/procurement/delivery-notes/mine')).filter((n) => n.group_buy_id === gb).length, 0);

    // PO แยกรายผู้ซื้อ (รับทราบแล้ว) ในสัญญาของแต่ละสหกรณ์เอง
    const poB = (await call(B.tok, 'GET', '/procurement/purchase-orders/mine')).find((x) => x.po_id === nB.po_id);
    assert.ok(poB);
    assert.equal(poB.status, 'acknowledged');
    assert.equal(Number(poB.quantity), 10);
    assert.match(poB.delivery_location, /มิตรภาพ.*ขอนแก่น/);
    assert.equal((await call(A.tok, 'GET', '/procurement/purchase-orders/mine')).some((x) => x.po_id === nB.po_id), false, 'หัวขบวนไม่เห็น PO ของสหกรณ์อื่น');

    // เรียกใช้ผู้ขนส่งที่ตกลงไว้ (เลือกไว้ตอนปิดประมูล) ≥ 80% ของปริมาณ · ส่วนที่เหลือหารถเที่ยวเปล่าได้
    assert.equal((await call(S1.tok, 'POST', `/procurement/group-buys/${gb}/transport-booking`, {}, 404)).error, 'no_delivery_notes_for_seller');
    const nA = notes.find((n) => n.buyer_name.includes('สหกรณ์หัวขบวน A'));
    assert.match(nB.committed_carrier_name, /ขนส่งสมาชิก/);
    const low = await call(S2.tok, 'POST', `/procurement/group-buys/${gb}/transport-booking`, { delivery_note_ids: [nB.delivery_note_id] }, 409);
    assert.equal(low.error, 'transport_commitment_not_met');
    assert.equal(low.required_qty, 24);
    const early = await call(S2.tok, 'POST', `/procurement/delivery-notes/${nC.delivery_note_id}/dispatch`, { transport_note: 'รถเที่ยวเปล่า' }, 409);
    assert.equal(early.error, 'transport_commitment_not_met', 'ต้องเรียกใช้ผู้ขนส่งที่ตกลงไว้ให้ครบ 80% ก่อน');
    const bk = await call(S2.tok, 'POST', `/procurement/group-buys/${gb}/transport-booking`, {
      delivery_note_ids: [nA.delivery_note_id, nB.delivery_note_id], pickup_note: 'รับที่โกดังระยอง 8 โมง',
    }, 201);
    assert.equal(Number(bk.quantity), 24, '24 จาก 30 ตัน = 80%');
    assert.equal(Number(bk.total_price), 8500);
    assert.equal(Number(bk.platform_fee_percent), 5);
    assert.equal(Number(bk.platform_fee_amount), 425, 'ค่าธรรมเนียม 5% ของค่าขนส่ง');
    assert.equal((await call(S2.tok, 'POST', `/procurement/group-buys/${gb}/transport-booking`, { delivery_note_ids: [nA.delivery_note_id] }, 409)).error, 'delivery_note_already_booked');
    await call(S2.tok, 'POST', `/procurement/delivery-notes/${nA.delivery_note_id}/dispatch`, {}, 409);
    // ส่วนที่เหลือ (สหกรณ์ C 6 ตัน = 20%) ส่งด้วยรถเที่ยวเปล่า
    assert.equal((await call(S2.tok, 'POST', `/procurement/delivery-notes/${nC.delivery_note_id}/dispatch`, { driver_phone: '12' }, 400)).error, 'invalid_driver_phone');
    const eta = new Date(Date.now() + 864e5).toISOString();
    await call(S2.tok, 'POST', `/procurement/delivery-notes/${nC.delivery_note_id}/dispatch`, {
      transport_note: 'รถเที่ยวเปล่า ขอนแก่น-ระยอง', vehicle_plate: '70-1234 ขอนแก่น', driver_name: 'นายขับ ดี', driver_phone: '089-000-1111', eta,
    });
    const cNote = (await call(C.tok, 'GET', '/procurement/delivery-notes/mine')).find((x) => x.delivery_note_id === nC.delivery_note_id);
    assert.equal(cNote.dispatch_vehicle_plate, '70-1234 ขอนแก่น');
    assert.equal(cNote.dispatch_driver_phone, '0890001111');
    assert.equal(new Date(cNote.dispatch_eta).toISOString(), eta);
    assert.deepEqual(cNote.shipments, []);
    const jobs = (await call(L1.tok, 'GET', '/procurement/transport/bookings')).filter((x) => x.group_buy_id === gb);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].stops.length, 2);
    assert.equal(Number(jobs[0].carrier_net_amount), 8075);
    assert.ok(jobs[0].stops.every((x) => x.contact_phone && x.delivery_address));
    await call(L1.tok, 'POST', `/procurement/transport/bookings/${bk.booking_id}/status`, { status: 'in_transit' }, 409);
    await call(L1.tok, 'POST', `/procurement/transport/bookings/${bk.booking_id}/status`, { status: 'accepted' });
    await call(L1.tok, 'POST', `/procurement/transport/bookings/${bk.booking_id}/status`, { status: 'in_transit' });
    const after = (await call(S2.tok, 'GET', '/procurement/delivery-notes/mine')).filter((n) => n.group_buy_id === gb);
    assert.ok(after.every((n) => n.status === 'dispatched'));
    assert.equal(after.filter((n) => n.booking_status === 'in_transit').length, 2);
    assert.match(after.find((n) => n.delivery_note_id === nC.delivery_note_id).transport_note, /เที่ยวเปล่า/);

    // ผู้ซื้อรับของ → ใบส่งสินค้า "ส่งถึงแล้ว" → ผู้ขายวางบิลรายผู้ซื้อ → ผู้ซื้อจ่ายเอง (นอกระบบ)
    await call(B.tok, 'POST', '/procurement/goods-receipts', { po_id: nB.po_id, received_quantity: 10, accepted_quantity: 10 }, 201);
    assert.equal((await call(B.tok, 'GET', '/procurement/delivery-notes/mine')).find((n) => n.delivery_note_id === nB.delivery_note_id).status, 'delivered');
    const inv = await call(S2.tok, 'POST', '/procurement/invoices', { po_id: nB.po_id, due_date: day(30) }, 201);
    assert.equal(Number(inv.amount), 155000);
    const pay = await call(B.tok, 'POST', `/procurement/invoices/${inv.invoice_id}/offline-payments`, { paid_on: day(0), bank_ref: 'KTB-777', evidence_url: 'https://x.example/b' }, 201);
    await call(S2.tok, 'POST', `/procurement/offline-payments/${pay.payment_id}/confirm`, {});
    const cB = (await db.query('SELECT c.status FROM contract.contract c JOIN procurement.purchase_order po ON po.contract_id = c.contract_id WHERE po.po_id = $1', [nB.po_id])).rows[0];
    assert.equal(cB.status, 'completed');
    await call(L1.tok, 'POST', `/procurement/transport/bookings/${bk.booking_id}/status`, { status: 'delivered' });

    // รอบแยกรายผู้ซื้อไม่มีการแบ่งต้นทุนผ่านหัวขบวน
    assert.equal((await call(A.tok, 'POST', `/procurement/group-buys/${gb}/settle`, { mode: 'offline' }, 409)).error, 'cannot_settle');
    const mineA = (await call(A.tok, 'GET', '/procurement/group-buys/mine')).find((x) => x.group_buy_id === gb);
    assert.equal(mineA.award_mode, 'per_buyer');
    assert.ok(mineA.my_delivery_note_no);
  });

  await t.test('ผู้ซื้อไม่อนุมัติ/ไม่ตอบภายในเวลา → ผู้ขายยืนยันปริมาณที่เหลือ → ยืนยันแผนกลุ่ม · ผู้ขายปฏิเสธ = ยกเลิกผลประมูล', async () => {
    async function round(label) {
      const g = (await call(A.tok, 'POST', '/procurement/group-buys', {
        category: 'input_product', product_description: `ปุ๋ย ${label}`, target_unit: 'ตัน', min_total_qty: 1,
        closes_at: new Date(Date.now() + 864e5).toISOString(),
      }, 201)).group_buy_id;
      await call(A.tok, 'POST', `/procurement/group-buys/${g}/join`, { requested_qty: 6, ...addr('A') }, 201);
      await call(B.tok, 'POST', `/procurement/group-buys/${g}/join`, { requested_qty: 4, ...addr('B') }, 201);
      await call(C.tok, 'POST', `/procurement/group-buys/${g}/join`, { requested_qty: 2, ...addr('C') }, 201);
      const { auction } = await call(ADMIN, 'POST', `/admin/group-buys/${g}/convert`, { lead_org_id: A.id, duration_minutes: 60, approval_hours: 24, bid_visibility: 'sealed' }, 201);
      await call(S2.tok, 'POST', `/procurement/auctions/${auction.auction_id}/bids`, { bid_price: 15000 }, 201);
      // หมดเวลาแล้ว: ปิด/ตัดสินผู้ชนะอัตโนมัติเมื่อผู้ร่วมรอบเปิดหน้า "รอบของฉัน" (ไม่ต้องให้หัวขบวนกดปิด)
      await expire(auction.auction_id);
      const mine = (await call(C.tok, 'GET', '/procurement/group-buys/mine')).find((x) => x.group_buy_id === g);
      assert.equal(mine.auction_status, 'awarded');
      assert.equal(mine.award_status, 'pending_approval');
      return g;
    }
    const g1 = await round('ไม่อนุมัติบางราย');
    const u1 = `/procurement/group-buys/${g1}/award`;
    const dl = Date.parse((await call(A.tok, 'GET', u1)).approval_deadline) - Date.now();
    assert.ok(dl > 23 * 3600e3 && dl <= 24 * 3600e3, 'เวลาอนุมัติ 24 ชม. ตามที่ตั้ง');
    await call(A.tok, 'POST', `${u1}/decision`, { decision: 'approve' });
    await call(B.tok, 'POST', `${u1}/decision`, { decision: 'decline', note: 'งบไม่พอรอบนี้' });
    // C ไม่ตอบจนหมดเวลา
    await db.query(`UPDATE procurement.group_buy_award SET approval_deadline = now() - interval '1 minute' WHERE group_buy_id = $1`, [g1]);
    const st = await call(A.tok, 'GET', u1);
    assert.equal(st.status, 'seller_reconfirm');
    assert.equal(st.lines.find((l) => l.buyer_org_id === C.id).decision, 'expired');
    assert.equal(st.summary.approved_quantity, 6);
    assert.match((await call(A.tok, 'POST', `${u1}/confirm`, {}, 409)).detail, /ผู้ขาย/);
    await call(B.tok, 'POST', `${u1}/seller-decision`, { accept: true }, 409);
    assert.equal((await call(S2.tok, 'POST', `${u1}/seller-decision`, { accept: true })).status, 'ready');
    assert.equal((await call(A.tok, 'POST', `${u1}/confirm`, {})).delivery_notes, 1);
    const n1 = (await call(S2.tok, 'GET', '/procurement/delivery-notes/mine')).filter((n) => n.group_buy_id === g1);
    assert.deepEqual(n1.map((n) => Number(n.quantity)), [6]);
    assert.equal((await call(B.tok, 'GET', '/procurement/delivery-notes/mine')).filter((n) => n.group_buy_id === g1).length, 0);

    const g2 = await round('ผู้ขายปฏิเสธ');
    const u2 = `/procurement/group-buys/${g2}/award`;
    await call(A.tok, 'POST', `${u2}/decision`, { decision: 'approve' });
    await call(B.tok, 'POST', `${u2}/decision`, { decision: 'decline', note: 'ไม่ต้องการแล้ว' });
    await call(C.tok, 'POST', `${u2}/decision`, { decision: 'approve' });
    assert.equal((await call(S2.tok, 'POST', `${u2}/seller-decision`, { accept: false, note: 'ปริมาณไม่คุ้มขนส่ง' })).status, 'cancelled');
    await call(A.tok, 'POST', `${u2}/confirm`, {}, 409);
    const mainC = (await db.query('SELECT c.status FROM procurement.group_buy gb JOIN procurement.rfq r ON r.rfq_id = gb.converted_rfq_id JOIN contract.contract c ON c.contract_id = r.contract_id WHERE gb.group_buy_id = $1', [g2])).rows[0];
    assert.equal(mainC.status, 'terminated');
    const mine = (await call(S2.tok, 'GET', '/procurement/group-buy-awards/mine')).find((a) => a.group_buy_id === g2);
    assert.equal(mine.status, 'cancelled');
  });

  assert.doesNotMatch(log, /Unhandled|TypeError|ReferenceError/);
});
