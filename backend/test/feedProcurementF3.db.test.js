/*
 * End-to-end: ระบบจัดซื้อวัตถุดิบอาหารสัตว์ F3 (grant_feed_procurement_f3.sql) — real HTTP API + real PostgreSQL
 * ข้อกำหนดคุณภาพ + สูตรหัก/เกณฑ์ปฏิเสธ → ใบสั่งซื้อ → ส่งมอบรายเที่ยว → ผลตรวจต้นทาง/ปลายทาง → รับเต็ม / รับแบบมีเงื่อนไข (ผู้ขายตอบ) /
 * ปฏิเสธ → รับคืน · รายงานคุณภาพ · สินค้าตามสถานะ · ใบแจ้งหนี้หักคุณภาพ · ภาพรวมทีมงาน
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

test('ระบบจัดซื้อวัตถุดิบอาหารสัตว์ F3: ผลตรวจรายเที่ยว · รับแบบมีเงื่อนไข · ปฏิเสธ/รับคืน · หักคุณภาพในใบแจ้งหนี้ · สินค้าตามสถานะ', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `f3-${crypto.randomBytes(8).toString('hex')}`;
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
      [id, type, `${name} ${tag}`, `H${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const B = await org('Buyer', 'โรงงานอาหารสัตว์');
  const S = await org('FeedSupplier', 'ผู้ค้าข้าวโพด');
  const X = await org('FeedSupplier', 'ผู้ขายอื่น');
  const com = await call(B.tok, 'GET', '/ricetrade/commodities');
  const cid = (code) => com.find((c) => c.code === code).commodity_id;
  const L = await call(S.tok, 'POST', '/ricetrade/supply', { warehouse_location: 'ไซโลนครสวรรค์', province: 'นครสวรรค์', commodity_id: cid('FEED-CORN'), available_qty: 1000 }, 201);
  const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', { name: 'โรงงานสระบุรี', address: '9 หมู่ 2 ต.หน้าพระลาน อ.เฉลิมพระเกียรติ', province: 'สระบุรี', contact_name: 'ฝ่ายจัดซื้อ', contact_phone: '0812345678' }, 201);
  const offer = (o) => ({ price_basis: 'delivered', origin_address: 'ไซโลนครสวรรค์', origin_province: 'นครสวรรค์', ...o });
  const QR = [{ key: 'MOIST', max: 14.5, deduct_percent: 1, reject_deviation: 2 }, { key: 'AFLA', max: 20, reject_deviation: 10 }, { key: 'FM', max: 2 },
    { key: 'BROKEN', required: false }, { key: 'TW', required: false }];
  let rid; let alloc; const dl = [];

  await t.test('ข้อกำหนดคุณภาพพร้อมสูตรหัก/เกณฑ์ปฏิเสธ · เสนอเกินที่ประกาศไม่ได้ · ใบสั่งซื้อ', async () => {
    const req = { commodity_id: cid('FEED-CORN'), quantity: 300, delivery_from: day(0), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pt.point_id };
    assert.equal((await call(B.tok, 'POST', '/ricetrade/requirements', { ...req, quality_requirements: [{ key: 'MOIST', deduct_percent: 1 }] }, 400)).error, 'deduction_requires_range');
    assert.equal((await call(B.tok, 'POST', '/ricetrade/requirements', { ...req, quality_requirements: [{ key: 'MOIST', max: 14, deduct_percent: 0 }] }, 400)).error, 'invalid_deduct_percent');
    const r = await call(B.tok, 'POST', '/ricetrade/requirements', { ...req, quality_requirements: QR }, 201);
    rid = r.round_id;
    const m = (await call(S.tok, 'GET', '/ricetrade/market')).find((x) => x.round_id === rid);
    assert.deepEqual(m.quality_requirements.find((q) => q.key === 'MOIST'), { key: 'MOIST', name: 'ความชื้น', unit: '%', min: null, max: 14.5, target: null, method: null, required: true, deduct_percent: 1, reject_deviation: 2 });
    assert.equal((await call(S.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 9000, max_qty: 1200, listing_id: L.listing_id }), 409)).error, 'exceeds_listing');
    await call(S.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 9000, max_qty: 300, listing_id: L.listing_id }));
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [rid]);
    await call(B.tok, 'GET', `/ricetrade/rounds/${rid}`);
    await call(B.tok, 'POST', `/ricetrade/rounds/${rid}/allocation/confirm`);
    alloc = (await call(S.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === rid);
    await call(S.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/decision`, { accept: true });
    alloc = (await call(S.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === rid);
    assert.ok(alloc.po_number);
    assert.equal(alloc.quality_requirements.length, 5);
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      dl.push(await call(S.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/deliveries`, { delivered_on: day(0), quantity: 30, vehicle_plate: `80-${1000 + i}` }, 201));
    }
  });

  await t.test('ผลตรวจต้นทาง (ผู้ขาย) และปลายทาง (ผู้ซื้อ) เทียบข้อกำหนด → ข้อแนะนำ + % หักตามสูตร', async () => {
    const id = dl[0].delivery_id;
    const ins = { sample_id: 'S-0001', lot_ref: 'SILO-3/2569', inspector_name: 'นายตรวจ ต้นทาง', measured: { MOIST: 14, AFLA: 5, FM: 1 } };
    assert.equal((await call(S.tok, 'POST', `/ricetrade/deliveries/${id}/inspections`, { ...ins, sample_id: '' }, 400)).error, 'sample_id_required');
    assert.equal((await call(S.tok, 'POST', `/ricetrade/deliveries/${id}/inspections`, { ...ins, measured: { PROTEIN: 1 } }, 400)).error, 'invalid_measurement');
    await call(X.tok, 'POST', `/ricetrade/deliveries/${id}/inspections`, ins, 404);
    const o = await call(S.tok, 'POST', `/ricetrade/deliveries/${id}/inspections`, ins, 201);
    assert.deepEqual([o.side, o.suggestion, o.quality_class, o.deduction_percent], ['origin', 'accept', 'A', 0]);
    const inc = await call(B.tok, 'POST', `/ricetrade/deliveries/${id}/inspections`, { ...ins, sample_id: 'D-1', inspector_name: 'QC โรงงาน', measured: { MOIST: 15.5 } }, 201);
    assert.deepEqual([inc.side, inc.suggestion, [...inc.missing].sort()], ['destination', 'incomplete', ['AFLA', 'FM']]);
    const d = await call(B.tok, 'POST', `/ricetrade/deliveries/${id}/inspections`, { ...ins, sample_id: 'D-2', inspector_name: 'QC โรงงาน', lab_name: 'แล็บกลาง', measured: { MOIST: 15.5, AFLA: 8, FM: 1.5 } }, 201);
    assert.deepEqual([d.suggestion, d.quality_class, d.deduction_percent], ['conditional', 'B', 1]);
    assert.equal(d.evaluation.find((l) => l.key === 'MOIST').status, 'deduct');
    const rj = await call(B.tok, 'POST', `/ricetrade/deliveries/${dl[1].delivery_id}/inspections`, { ...ins, sample_id: 'D-3', inspector_name: 'QC โรงงาน', measured: { MOIST: 17, AFLA: 8, FM: 1 } }, 201);
    assert.equal(rj.suggestion, 'reject');
    assert.equal((await call(B.tok, 'POST', `/ricetrade/deliveries/${id}/quality-tests`, { level: 'milled', parameters: {}, result: 'pass', inspector_name: 'x' }, 409)).error, 'use_commodity_inspection');
  });

  await t.test('รับแบบมีเงื่อนไข: ผู้ขายไม่ยอมรับ → ผู้ซื้อเสนอใหม่ → ผู้ขายยอมรับ = รับแล้วพร้อม % หัก', async () => {
    const id = dl[0].delivery_id;
    assert.equal((await call(B.tok, 'POST', `/ricetrade/deliveries/${id}/decision`, { decision: 'conditional', deduction_percent: 1, note: 'ความชื้นเกิน' }, 400)).error, 'received_by_required');
    assert.equal((await call(B.tok, 'POST', `/ricetrade/deliveries/${id}/decision`, { decision: 'conditional', received_by: 'นายรับ', deduction_percent: 100, note: 'x' }, 400)).error, 'invalid_deduction_percent');
    assert.equal((await call(S.tok, 'POST', `/ricetrade/deliveries/${id}/conditional-response`, { accept: true }, 409)).error, 'no_conditional_pending');
    const c1 = await call(B.tok, 'POST', `/ricetrade/deliveries/${id}/decision`, { decision: 'conditional', received_by: 'นายรับ สินค้า', deduction_percent: 1, note: 'ความชื้น 15.5% เกิน 14.5%' });
    assert.deepEqual([c1.status, c1.conditional_percent], ['recorded', 1]);
    await call(B.tok, 'POST', `/ricetrade/deliveries/${id}/conditional-response`, { accept: true }, 403);
    assert.equal((await call(S.tok, 'POST', `/ricetrade/deliveries/${id}/conditional-response`, { accept: false }, 400)).error, 'reason_required');
    await call(S.tok, 'POST', `/ricetrade/deliveries/${id}/conditional-response`, { accept: false, note: 'ผลต้นทาง 14% ขอหักไม่เกิน 0.5%' });
    await call(B.tok, 'POST', `/ricetrade/deliveries/${id}/decision`, { decision: 'conditional', received_by: 'นายรับ สินค้า', deduction_percent: 0.5, note: 'ตกลงหัก 0.5%' });
    const ok = await call(S.tok, 'POST', `/ricetrade/deliveries/${id}/conditional-response`, { accept: true });
    assert.deepEqual([ok.status, ok.acceptance, ok.quality_deduction_percent], ['confirmed', 'conditional', 0.5]);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/deliveries/${id}/decision`, { decision: 'accept', received_by: 'x y' }, 409)).error, 'delivery_already_decided');
    await call(B.tok, 'POST', `/ricetrade/deliveries/${dl[2].delivery_id}/decision`, { decision: 'accept', received_by: 'นายรับ สินค้า' });
  });

  await t.test('ปฏิเสธคุณภาพ: ยอดนี้ไม่นับ (ส่งใหม่ได้) · ผู้ขายรับคืน', async () => {
    const id = dl[1].delivery_id;
    assert.equal((await call(B.tok, 'POST', `/ricetrade/deliveries/${id}/decision`, { decision: 'reject' }, 400)).error, 'reason_required');
    const r = await call(B.tok, 'POST', `/ricetrade/deliveries/${id}/decision`, { decision: 'reject', note: 'ความชื้น 17% เกินเกณฑ์ปฏิเสธ' });
    assert.equal(r.status, 'rejected');
    const nx = await call(S.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/deliveries`, { delivered_on: day(0), quantity: 30 }, 201);
    assert.equal(nx.remaining, 210);
    dl.push(nx);
    assert.equal((await call(S.tok, 'POST', `/ricetrade/deliveries/${id}/return`, { to_lot: true }, 400)).error, 'no_lot');
    await call(B.tok, 'POST', `/ricetrade/deliveries/${id}/return`, {}, 403);
    const ret = await call(S.tok, 'POST', `/ricetrade/deliveries/${id}/return`, { note: 'รับคืนเข้าไซโล 3' });
    assert.equal(ret.returned, true);
    assert.equal((await call(S.tok, 'POST', `/ricetrade/deliveries/${id}/return`, {}, 409)).error, 'not_awaiting_return');
    const mine = (await call(S.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === rid);
    const x = mine.deliveries.find((y) => y.delivery_id === id);
    assert.equal(x.status, 'rejected');
    assert.ok(x.returned_at);
    assert.equal(mine.deliveries.find((y) => y.delivery_id === dl[0].delivery_id).inspections.length, 3);
  });

  await t.test('รายงานคุณภาพ: ข้อกำหนด · ผลตรวจ · ประวัติผู้อนุมัติทุกขั้น', async () => {
    const id = dl[0].delivery_id;
    await call(X.tok, 'GET', `/ricetrade/deliveries/${id}/quality-report`, undefined, 404);
    const rep = await call(B.tok, 'GET', `/ricetrade/deliveries/${id}/quality-report`);
    assert.equal(rep.round.commodity_code, 'FEED-CORN');
    assert.equal(rep.inspections.length, 3);
    assert.deepEqual(rep.events.map((e) => e.kind), ['inspection', 'inspection', 'inspection', 'conditional_proposed', 'conditional_declined', 'conditional_proposed', 'conditional_accepted']);
    assert.equal(rep.delivery.acceptance, 'conditional');
    assert.equal((await call(S.tok, 'GET', `/ricetrade/deliveries/${id}/quality-report`)).my_role, 'supplier');
  });

  await t.test('สินค้าตามสถานะ: พร้อมขาย · รอส่ง · ระหว่างขนส่ง · ส่งมอบแล้ว · ถูกปฏิเสธ', async () => {
    const s = (await call(S.tok, 'GET', '/ricetrade/stock-status')).supplier.commodities.find((x) => x.code === 'FEED-CORN');
    assert.deepEqual([s.available, s.contracted, s.in_transit, s.delivered, s.delivered_conditional, s.rejected_returned, s.rejected_unreturned, s.open],
      [700, 300, 30, 60, 30, 30, 0, 210]);
    assert.equal(s.avg_deduction_percent, 0.25);
    const b = (await call(B.tok, 'GET', '/ricetrade/stock-status')).buyer.commodities.find((x) => x.code === 'FEED-CORN');
    assert.deepEqual([b.contracted, b.in_transit, b.delivered, b.open], [300, 30, 60, 210]);
  });

  await t.test('ใบแจ้งหนี้ค่าสินค้าหักคุณภาพรายเที่ยวอัตโนมัติ', async () => {
    const bill = (await call(S.tok, 'GET', '/ricetrade/invoices/billable')).find((x) => x.allocation_id === alloc.allocation_id);
    assert.equal(Number(bill.uninvoiced_qty), 60);
    assert.equal(Number(bill.uninvoiced_quality_deduction), 1350);
    const inv = await call(S.tok, 'POST', '/ricetrade/invoices', { allocation_id: alloc.allocation_id, kind: 'rice', due_date: day(30), pay_to_account: 'ธ.กรุงไทย 123-4-56789-0',
      deduction_amount: 100, deduction_note: 'ค่ากระสอบ' }, 201);
    assert.deepEqual([Number(inv.gross_amount), Number(inv.quality_deduction_amount), Number(inv.deduction_amount), Number(inv.net_amount)], [540000, 1350, 1450, 538550]);
    const mine = (await call(B.tok, 'GET', '/ricetrade/invoices')).payable.find((i) => i.invoice_id === inv.invoice_id);
    assert.equal(Number(mine.quality_deduction_amount), 1350);
    assert.match(mine.deduction_note, /หักคุณภาพ .*0\.5% = 1350\.00 บาท \| ค่ากระสอบ/);
  });

  await t.test('ภาพรวมทีมงาน: รับแบบมีเงื่อนไข / ปฏิเสธ แยกตามสินค้า', async () => {
    const d = await call(ADMIN, 'GET', `/admin/feed-demand?year=${day(0).slice(0, 4)}`);
    const corn = d.by_commodity.find((x) => x.commodity_code === 'FEED-CORN');
    assert.ok(Number(corn.conditional_tons) >= 30 && Number(corn.rejected_tons) >= 30);
    const ct = await call(ADMIN, 'GET', '/admin/rice-control-tower');
    assert.ok(Number(ct.delivery.rejected_qty) >= 30);
  });
});
