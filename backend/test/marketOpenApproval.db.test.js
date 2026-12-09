/*
 * End-to-end: ทีมงานอนุมัติการเปิดตลาดประมูลของสหกรณ์รายเดียว (grant_market_open_approval.sql) — real HTTP API + real PostgreSQL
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

test('ทีมงานอนุมัติการเปิดตลาดประมูลของสหกรณ์รายเดียว: e-Auction ของ RFQ · ความต้องการซื้อปุ๋ย · ไม่อนุมัติ/ถอน · องค์กรอื่นเปิดได้ตามเดิม', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `mkt-${crypto.randomBytes(8).toString('hex')}`;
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
  // eslint-disable-next-line global-require
  const { approveReady } = require('./fixtures/marketReady');
  async function addRole(o, role) {
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [o.id, role]);
  }
  const C = await org('Cooperative', 'สหกรณ์การเกษตรขออนุมัติประมูล');
  await addRole(C, 'Buyer');
  const X = await org('Buyer', 'บริษัทผู้ซื้อทั่วไป');
  const S = await org('InputSupplier', 'ผู้ผลิตปุ๋ยทดสอบ');
  const com = await call(C.tok, 'GET', '/ricetrade/commodities');
  const cm = (code) => com.find((c) => c.code === code);
  const pt = await call(C.tok, 'POST', '/ricetrade/receiving-points', { name: 'โกดังสหกรณ์', address: '1 หมู่ 1 ต.ท่าอิฐ อ.เมืองอุตรดิตถ์', province: 'อุตรดิตถ์', contact_name: 'ฝ่ายจัดหา', contact_phone: '0812345678' }, 201);
  const ptX = await call(X.tok, 'POST', '/ricetrade/receiving-points', { name: 'คลังบริษัท', address: '9 ถ.พหลโยธิน', province: 'กรุงเทพมหานคร', contact_name: 'คลัง', contact_phone: '0812345679' }, 201);
  const rfq = (o) => call(o.tok, 'POST', '/procurement/rfqs', { title: `ปุ๋ยยูเรีย 46-0-0 ${tag}`, category: 'input_product', quantity: 2000, quantity_unit: 'กระสอบ', target_price: 850, delivery_location: 'โกดังสหกรณ์', description: 'ส่งภายในเดือนหน้า' }, 201);
  const req46 = (o, p, extra = {}) => call(o.tok, 'POST', '/ricetrade/requirements', { commodity_id: cm('FERT-46-0-0').commodity_id, unit_code: 'bag50', quantity: 4000,
    delivery_from: day(0), delivery_to: day(30), duration_minutes: 120, receiving_point_id: p.point_id, procurement_method: 'reverse_auction', auction_min_decrement: 50, target_price: 16000, ...extra }, 201);
  const list = async (status = 'pending') => (await call(ADMIN, 'GET', `/admin/market-open-requests?status=${status}`)).requests;
  const closesIn = (iso) => Math.round((new Date(iso).getTime() - Date.now()) / 60e3);

  await t.test('RFQ: สหกรณ์ขอเปิดประมูล → รออนุมัติ (ผู้ขายยังไม่เห็น) · ทีมงานเห็นรายละเอียด · ไม่อนุมัติพร้อมเหตุผล → ขอใหม่ → อนุมัติ = เปิดตลาด', async () => {
    const r = await rfq(C);
    const a = await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: new Date(Date.now() + 3 * 3600e3).toISOString(), bid_visibility: 'sealed' }, 202);
    assert.deepEqual([a.pending_approval, a.status, a.duration_minutes, a.bid_visibility], [true, 'pending', 180, 'sealed']);
    assert.equal((await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: new Date(Date.now() + 3600e3).toISOString() }, 409)).error, 'auction_request_pending');
    assert.equal((await call(S.tok, 'GET', '/procurement/auctions?status=open')).some((x) => x.rfq_id === r.rfq_id), false);
    const p = (await list()).find((x) => x.request_id === a.request_id);
    assert.deepEqual([p.kind, p.org_name.includes('ขออนุมัติประมูล'), p.title, Number(p.rfq_quantity), p.quantity_unit, Number(p.rfq_target_price), p.duration_minutes],
      ['rfq_auction', true, `ปุ๋ยยูเรีย 46-0-0 ${tag}`, 2000, 'กระสอบ', 850, 180]);
    await call(C.tok, 'POST', `/admin/market-open-requests/${a.request_id}/approve`, {}, 403);
    await call(ADMIN, 'POST', `/admin/market-open-requests/${a.request_id}/reject`, {}, 400);
    await call(ADMIN, 'POST', `/admin/market-open-requests/${a.request_id}/reject`, { note: 'ปริมาณไม่สอดคล้องกับยอดสมาชิก' });
    const mine = await call(C.tok, 'GET', '/procurement/auction-requests/mine');
    assert.deepEqual([mine[0].status, mine[0].decision_note], ['rejected', 'ปริมาณไม่สอดคล้องกับยอดสมาชิก']);
    const a2 = await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: new Date(Date.now() + 3600e3).toISOString(), bid_visibility: 'live' }, 202);
    await new Promise((res) => { setTimeout(res, 1100); });
    const ok = await approveReady(call, ADMIN, a2.request_id, [S.id], { note: 'ตรวจแล้ว' });
    assert.equal(ok.status, 'approved');
    assert.ok(Math.abs(closesIn(ok.opened_closes_at) - 60) <= 1, 'ระยะเวลาเริ่มนับตอนอนุมัติ');
    const open = (await call(S.tok, 'GET', '/procurement/auctions?status=open')).find((x) => x.rfq_id === r.rfq_id);
    assert.deepEqual([open.auction_id, open.bid_visibility], [ok.auction_id, 'live']);
    await call(ADMIN, 'POST', `/admin/market-open-requests/${a2.request_id}/approve`, {}, 409);
    assert.equal((await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: new Date(Date.now() + 3600e3).toISOString() }, 409)).error, 'auction_already_exists');
  });

  await t.test('RFQ: ถอนคำขอได้ · องค์กรที่ไม่ใช่สหกรณ์เปิดประมูลได้ทันทีตามเดิม', async () => {
    const r = await rfq(C);
    const a = await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: new Date(Date.now() + 3600e3).toISOString() }, 202);
    await call(X.tok, 'POST', `/procurement/auction-requests/${a.request_id}/withdraw`, {}, 404);
    assert.equal((await call(C.tok, 'POST', `/procurement/auction-requests/${a.request_id}/withdraw`, {})).status, 'withdrawn');
    await call(ADMIN, 'POST', `/admin/market-open-requests/${a.request_id}/approve`, {}, 409);
    const rx = await rfq(X);
    const ax = await call(X.tok, 'POST', '/procurement/auctions', { rfq_id: rx.rfq_id, closes_at: new Date(Date.now() + 3600e3).toISOString() }, 201);
    assert.equal(ax.status, 'open');
  });

  await t.test('ความต้องการซื้อปุ๋ย: สหกรณ์เปิด → pending_approval (ผู้ขายไม่เห็น/เสนอไม่ได้) · ทีมงานเห็นสินค้า ปริมาณ ราคา ช่วงส่งมอบ → อนุมัติ = เปิดรับข้อเสนอ', async () => {
    const r = await req46(C, pt);
    assert.equal(r.status, 'pending_approval');
    assert.equal(r.closes_at, null);
    assert.equal(r.approval_request.status, 'pending');
    assert.equal((await call(S.tok, 'GET', '/ricetrade/market')).some((x) => x.round_id === r.round_id), false);
    await call(S.tok, 'GET', `/ricetrade/rounds/${r.round_id}`, undefined, 404);
    const mine = await call(C.tok, 'GET', `/ricetrade/rounds/${r.round_id}`);
    assert.equal(mine.status, 'pending_approval');
    const p = (await list()).find((x) => x.round_id === r.round_id);
    assert.deepEqual([p.kind, p.commodity_domain, Number(p.round_tons), p.original_unit, Number(p.original_quantity), Number(p.round_target_price), p.procurement_method, p.duration_minutes],
      ['sourcing_round', 'fertilizer', 200, 'bag50', 4000, 16000, 'reverse_auction', 120]);
    const ok = await approveReady(call, ADMIN, p.request_id, [S.id]);
    assert.ok(Math.abs(closesIn(ok.opened_closes_at) - 120) <= 1);
    const d = await call(C.tok, 'GET', `/ricetrade/rounds/${r.round_id}`);
    assert.equal(d.status, 'open');
    assert.ok((await call(S.tok, 'GET', '/ricetrade/market')).some((x) => x.round_id === r.round_id));
  });

  await t.test('ความต้องการซื้อ: ไม่อนุมัติ = ยกเลิกพร้อมเหตุผล · สหกรณ์ถอนเองได้ · ผู้ซื้อที่ไม่ใช่สหกรณ์เปิดได้ทันที', async () => {
    const r1 = await req46(C, pt);
    const q1 = (await list()).find((x) => x.round_id === r1.round_id);
    await call(ADMIN, 'POST', `/admin/market-open-requests/${q1.request_id}/reject`, { note: 'ราคาเป้าหมายต่ำกว่าตลาดมาก' });
    const d1 = await call(C.tok, 'GET', `/ricetrade/rounds/${r1.round_id}`);
    assert.equal(d1.status, 'cancelled');
    assert.match(d1.cancel_reason, /ทีมงานไม่อนุมัติการเปิดตลาด: ราคาเป้าหมายต่ำกว่าตลาดมาก/);
    const r2 = await req46(C, pt);
    await call(X.tok, 'POST', `/ricetrade/rounds/${r2.round_id}/withdraw`, {}, 409);
    assert.equal((await call(C.tok, 'POST', `/ricetrade/rounds/${r2.round_id}/withdraw`, {})).status, 'cancelled');
    assert.equal((await list('withdrawn')).find((x) => x.round_id === r2.round_id).status, 'withdrawn');
    const rx = await req46(X, ptX);
    assert.equal(rx.status, 'open');
    assert.equal(rx.approval_request, undefined);
  });
});
