/*
 * End-to-end: ราคา Mode A — ราคากลาง + ค่าขนส่งแยก (ระยะ 2 ส่วน C, grant_group_buy_pricing_mode.sql)
 * ทีมงานเลือกรูปแบบราคาตอนแปลง (ล็อก) → ผู้ขายเสนอราคาสินค้าราคาเดียว + ค่าขนส่งต่อหน่วยรายปลายทาง → จัดอันดับด้วยต้นทุนรวมถึงปลายทาง
 * → ใบแจ้งต้นทุน/สัญญา/PO/ใบส่งสินค้า แยกค่าขนส่ง → ใบแจ้งหนี้ = ยอดสินค้า (หลังตรวจรับ) + ค่าขนส่ง
 * → ค่าธรรมเนียมการขายคิดจากยอดสินค้าเท่านั้น (ตรวจค่าใช้จ่ายซ้ำ)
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

test('ราคา Mode A: ราคากลาง + ค่าขนส่งแยก ตั้งแต่เสนอราคาถึงใบแจ้งหนี้และค่าธรรมเนียม', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `pm-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `pm-${port}`) },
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
      [id, type, `${name} ${tag}`, `P${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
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
  const S = await org('InputSupplier', 'ผู้ขายราคากลาง');
  const S2 = await org('InputSupplier', 'ผู้ขายรายสอง');
  const addr = (n, prov) => ({ delivery_address: `${n} หมู่ 3 ถนนมิตรภาพ ตำบลในเมือง`, delivery_province: prov, contact_name: `ผู้จัดการ ${n}`, contact_phone: '0812345678' });
  async function round(convExtra = {}, expect = 201) {
    const gb = (await call(A.tok, 'POST', '/procurement/group-buys', {
      category: 'input_product', product_description: `ปุ๋ยยูเรีย ${tag}`, target_unit: 'ตัน', min_total_qty: 1, closes_at: new Date(Date.now() + 864e5).toISOString(),
    }, 201)).group_buy_id;
    await call(A.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 14, ...addr('A', 'ขอนแก่น') }, 201);
    await call(B.tok, 'POST', `/procurement/group-buys/${gb}/join`, { requested_qty: 10, ...addr('B', 'อุดรธานี') }, 201);
    const conv = await call(ADMIN, 'POST', `/admin/group-buys/${gb}/convert`, { lead_org_id: A.id, duration_minutes: 60, ...convExtra }, expect);
    return { gb, conv, aid: conv.auction && conv.auction.auction_id };
  }

  let M; let pa; let pb;
  await t.test('ทีมงานเลือก Mode A ตอนแปลง · ล็อก · ประกาศบอกรูปแบบราคา', async () => {
    assert.equal((await round({ pricing_mode: 'cif' }, 400)).conv.error, 'invalid_pricing_mode');
    M = await round({ pricing_mode: 'split', seller_fee_percent: 2 });
    assert.equal(M.conv.pricing_mode, 'split');
    await assert.rejects(db.query(`UPDATE procurement.group_buy SET pricing_mode = 'delivered' WHERE group_buy_id = $1`, [M.gb]), /pricing_mode_locked/);
    const ann = await call(S.tok, 'GET', `/procurement/group-buy-auctions/${M.aid}`);
    assert.equal(ann.pricing_mode, 'split');
    assert.match(ann.price_terms, /Mode A/);
    pa = ann.buyers.find((b) => b.delivery_province === 'ขอนแก่น').participant_id;
    pb = ann.buyers.find((b) => b.delivery_province === 'อุดรธานี').participant_id;
    const list = await call(ADMIN, 'GET', '/admin/group-buys?status=converted');
    assert.equal(list.find((g) => g.group_buy_id === M.gb).pricing_mode, 'split');
  });

  await t.test('เสนอราคา Mode A: ตรวจข้อมูล · ห้ามปนราคาส่งถึง · จัดอันดับด้วยต้นทุนรวมถึงปลายทาง', async () => {
    const u = `/procurement/auctions/${M.aid}/bids`;
    assert.equal((await call(S.tok, 'POST', u, { bid_price: 10000 }, 400)).error, 'split_pricing_requires_product_and_transport');
    assert.equal((await call(S.tok, 'POST', u, { destination_prices: [{ participant_id: pa, delivered_unit_price: 10300 }, { participant_id: pb, delivered_unit_price: 10500 }] }, 400)).error,
      'split_pricing_requires_product_and_transport');
    assert.equal((await call(S.tok, 'POST', u, { product_unit_price: 10000 }, 400)).error, 'transport_prices_required');
    assert.equal((await call(S.tok, 'POST', u, { product_unit_price: 0, destination_prices: [{ participant_id: pa, transport_unit_price: 1 }] }, 400)).error, 'invalid_product_unit_price');
    assert.equal((await call(S.tok, 'POST', u, { product_unit_price: 10000, destination_prices: [{ participant_id: pa, transport_unit_price: -1 }, { participant_id: pb, transport_unit_price: 5 }] }, 400)).error,
      'invalid_transport_unit_price');
    assert.equal((await call(S.tok, 'POST', u, { product_unit_price: 10000, destination_prices: [{ participant_id: pa, transport_unit_price: 300, delivered_unit_price: 10300 }, { participant_id: pb, transport_unit_price: 500 }] }, 400)).error,
      'invalid_transport_unit_price', 'ส่งราคาส่งถึงปนมา = คิดค่าขนส่งซ้ำได้');
    const miss = await call(S.tok, 'POST', u, { product_unit_price: 10000, destination_prices: [{ participant_id: pa, transport_unit_price: 300 }] }, 400);
    assert.equal(miss.error, 'price_required_for_every_buyer');

    // S: สินค้า 10,000 + ขนส่ง 300/500 → (14×10,300 + 10×10,500) / 24 = 10,383.33
    await call(S.tok, 'POST', u, { product_unit_price: 10000, bid_quantity: 24, destination_prices: [{ participant_id: pa, transport_unit_price: 300 }, { participant_id: pb, transport_unit_price: 500 }] }, 201);
    // S2: สินค้าถูกกว่า แต่ค่าขนส่งแพง → ต้นทุนรวมสูงกว่า แพ้
    await call(S2.tok, 'POST', u, { product_unit_price: 9900, bid_quantity: 24, destination_prices: [{ participant_id: pa, transport_unit_price: 600 }, { participant_id: pb, transport_unit_price: 700 }] }, 201);
    const bids = (await db.query(
      `SELECT b.bidder_org_id, b.bid_price FROM procurement.auction_bid b WHERE b.auction_id = $1`, [M.aid],
    )).rows;
    assert.equal(Number(bids.find((b) => b.bidder_org_id === S.id).bid_price), 10383.33);
    assert.equal(Number(bids.find((b) => b.bidder_org_id === S2.id).bid_price), Math.round(((14 * 10500 + 10 * 10600) / 24) * 100) / 100);
    const d = (await db.query(
      `SELECT d.* FROM procurement.auction_bid_destination d JOIN procurement.auction_bid b ON b.bid_id = d.bid_id
        WHERE b.auction_id = $1 AND b.bidder_org_id = $2 AND d.participant_id = $3`, [M.aid, S.id, pb],
    )).rows[0];
    assert.deepEqual([Number(d.product_unit_price), Number(d.transport_unit_price), Number(d.delivered_unit_price)], [10000, 500, 10500]);
  });

  await t.test('Mode B ห้ามส่งราคาสินค้าแยก', async () => {
    const Bm = await round();
    assert.equal(Bm.conv.pricing_mode, 'delivered');
    assert.equal((await call(S.tok, 'POST', `/procurement/auctions/${Bm.aid}/bids`, { product_unit_price: 1, destination_prices: [] }, 400)).error, 'product_price_only_for_split_pricing');
  });

  let nA; let nB;
  await t.test('ใบแจ้งต้นทุน → สัญญา/PO/ใบส่งสินค้า แยกค่าขนส่ง', async () => {
    await db.query(`UPDATE procurement.auction SET starts_at = now() - interval '2 minutes', closes_at = now() - interval '1 minute' WHERE auction_id = $1`, [M.aid]);
    const u = `/procurement/group-buys/${M.gb}/award`;
    const aw = await call(B.tok, 'GET', u);
    assert.equal(aw.seller_org_id, S.id);
    assert.equal(aw.pricing_mode, 'split');
    const mine = aw.my_line;
    assert.deepEqual([Number(mine.product_unit_price), Number(mine.transport_unit_price), Number(mine.transport_amount), Number(mine.amount), Number(mine.delivered_unit_price)],
      [10000, 500, 5000, 105000, 10500]);
    await call(A.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(B.tok, 'POST', `${u}/decision`, { decision: 'approve' });
    await call(A.tok, 'POST', `${u}/confirm`, {});
    const notes = (await call(S.tok, 'GET', '/procurement/delivery-notes/mine')).filter((n) => n.group_buy_id === M.gb);
    nA = notes.find((n) => n.delivery_province === 'ขอนแก่น');
    nB = notes.find((n) => n.delivery_province === 'อุดรธานี');
    assert.equal(nB.pricing_mode, 'split');
    assert.deepEqual([Number(nB.unit_price), Number(nB.amount), Number(nB.transport_unit_charge), Number(nB.transport_charge)], [10000, 100000, 500, 5000]);
    assert.deepEqual([Number(nA.amount), Number(nA.transport_charge)], [140000, 4200]);
    const po = (await db.query('SELECT unit_price, total_amount, notes FROM procurement.purchase_order WHERE po_id = $1', [nB.po_id])).rows[0];
    assert.deepEqual([Number(po.unit_price), Number(po.total_amount)], [10000, 105000]);
    assert.match(po.notes, /ค่าขนส่ง/);
    const c = (await db.query(
      'SELECT c.agreed_unit_price, c.terms_summary FROM contract.contract c JOIN procurement.purchase_order po ON po.contract_id = c.contract_id WHERE po.po_id = $1', [nB.po_id],
    )).rows[0];
    assert.equal(Number(c.agreed_unit_price), 10000);
    assert.match(c.terms_summary, /Mode A/);
  });

  await t.test('ใบแจ้งหนี้ = สินค้า (หลังตรวจรับ) + ค่าขนส่งครั้งเดียว · ค่าธรรมเนียมการขายไม่คิดบนค่าขนส่ง', async () => {
    // ผู้ซื้อ B: รับครบ ไม่มีสูตรคุณภาพ → 10 × 10,000 + 5,000
    await call(B.tok, 'POST', '/procurement/goods-receipts', { po_id: nB.po_id, received_quantity: 10, accepted_quantity: 10 }, 201);
    const invB = await call(S.tok, 'POST', '/procurement/invoices', { po_id: nB.po_id, due_date: day(30) }, 201);
    assert.deepEqual([Number(invB.amount), Number(invB.transport_amount)], [105000, 5000]);
    assert.equal((await call(S.tok, 'POST', '/procurement/invoices', { po_id: nB.po_id }, 409)).error, 'invoice_already_exists', 'ค่าขนส่งเรียกเก็บซ้ำไม่ได้');
    const pay = await call(B.tok, 'POST', `/procurement/invoices/${invB.invoice_id}/offline-payments`, { paid_on: day(0), bank_ref: 'KTB-5001', evidence_url: 'https://drive.example.com/slip' }, 201);
    await call(S.tok, 'POST', `/procurement/offline-payments/${pay.payment_id}/confirm`, {});
    const ch = (await call(S.tok, 'GET', '/procurement/seller-fees/mine')).charges.find((x) => x.invoice_no === invB.invoice_no);
    assert.deepEqual([Number(ch.base_amount), Number(ch.fee_amount)], [100000, 2000], 'ฐานค่าธรรมเนียม = ยอดสินค้า');

    // ผู้ซื้อ A: ตรวจรับคุณภาพหักราคา 5% → หักเฉพาะราคาสินค้า ค่าขนส่งเต็ม
    await call(A.tok, 'POST', '/procurement/goods-receipts', { po_id: nA.po_id, received_quantity: 14, accepted_quantity: 14 }, 201);
    await db.query(
      `INSERT INTO procurement.quality_settlement (delivery_note_id, ordered_quantity, payable_quantity, quantity_basis, unit_price,
         quality_class, deduction_percent, adjusted_unit_price, adjusted_amount, status, accepted_how, accepted_at)
       VALUES ($1, 14, 14, 'origin', 10000, 'B', 5, 9500, 133000, 'accepted', 'seller', now())`, [nA.delivery_note_id],
    );
    const invA = await call(S.tok, 'POST', '/procurement/invoices', { po_id: nA.po_id, due_date: day(30) }, 201);
    assert.deepEqual([Number(invA.amount), Number(invA.transport_amount)], [137200, 4200]);
    const listed = (await call(A.tok, 'GET', '/procurement/invoices/mine')).find((x) => x.invoice_id === invA.invoice_id);
    assert.equal(Number(listed.transport_amount), 4200);
  });
});
