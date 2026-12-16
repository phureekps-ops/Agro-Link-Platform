/*
 * End-to-end: Rice Procurement SDS R5 (รายงาน — ไม่มี SQL ใหม่) — real HTTP API + real PostgreSQL
 * KPI 17 ตัวแยกปริมาณแต่ละขั้น (ต้องการ → เสนอ → จับคู่ → สัญญา → ส่ง → ถึง → รับ/ปฏิเสธ) ตามมุมมองผู้ซื้อ/ผู้ขาย/ทีมงาน
 * ตัวกรอง วันที่ · ชนิดข้าว · จังหวัดต้นทาง · คู่ค้า · รายงาน 10 ชุด · ส่งออก CSV (BOM) / Excel (.xlsx)
 * ขอบเขตข้อมูล: ผู้ขายเห็นเฉพาะของตน · องค์กรอื่นไม่เห็น · ค่าธรรมเนียมเห็นเฉพาะผู้จ่าย · ผู้ดูแลคลังเปิดรายงานไม่ได้ ผู้ดูอย่างเดียวเปิดได้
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

test('Rice Procurement R5: KPI + รายงาน 10 ชุด + CSV/Excel', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `rp-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `rp-${port}`) },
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
      [id, type, `${name} ${tag}`, `L${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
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

  const B = await org('Buyer', 'ผู้ส่งออกรายงาน');
  const M = await org('Mill', 'โรงสีร้อยเอ็ด');
  const C = await org('Cooperative', 'สหกรณ์สุรินทร์');
  const X = await org('Mill', 'โรงสีภายนอก');
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const lotBody = (onHand, province) => ({
    product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105', harvest_season: '2569/70',
    warehouse_name: 'โกดังหลัก', warehouse_address: '99 หมู่ 4', province, on_hand: onHand, moisture_percent: 14, quality: { broken: 4 }, asking_price: 15500,
  });
  const K = async (o, q = '', expect = 200) => call(o.tok || o, 'GET', `/ricetrade/reports/kpi${q}`, undefined, expect);
  const REP = async (o, key, q = '', expect = 200) => call(o.tok || o, 'GET', `/ricetrade/reports/${key}${q}`, undefined, expect);
  let reqId; let lotM; let fee; let net; let roundNo;

  await t.test('เตรียม: 1,200 ตัน (โรงสีร้อยเอ็ด 800 · สหกรณ์สุรินทร์ 400) → ส่ง/รับ/ปฏิเสธ → สรุปยอด → ค่าธรรมเนียม', async () => {
    lotM = await call(M.tok, 'POST', '/ricetrade/lots', lotBody(1000, 'ร้อยเอ็ด'), 201);
    const lotC = await call(C.tok, 'POST', '/ricetrade/lots', lotBody(600, 'สุรินทร์'), 201);
    const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', {
      name: 'โกดังส่งออก', address: '7 ถ.สุขุมวิท อ.ศรีราชา', province: 'ชลบุรี', contact_name: 'คุณรับ', contact_phone: '0811112222', max_vehicle: 'trailer', has_weighbridge: true,
    }, 201);
    const rq = await call(B.tok, 'POST', '/ricetrade/requirements', {
      buyer_type: 'export', product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105', product_description: 'ข้าวหอมมะลิไทย 100%',
      quantity: 1200, delivery_from: day(0), delivery_to: day(35), supplier_types: ['Mill', 'Cooperative'], contract_kind: 'spot', duration_minutes: 60,
      mill_confirm_hours: 24, receiving_point_id: pt.point_id,
    }, 201);
    reqId = rq.round_id;
    const ob = { price_basis: 'delivered', unit_price: 15000, max_qty: 800, origin_address: '99 หมู่ 4', origin_province: 'ร้อยเอ็ด' };
    await call(M.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...ob, lot_id: lotM.lot_id });
    await call(C.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...ob, unit_price: 15300, max_qty: 400, origin_province: 'สุรินทร์', lot_id: lotC.lot_id });
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [reqId]);
    roundNo = (await call(B.tok, 'GET', `/ricetrade/rounds/${reqId}`)).round_no;
    await call(B.tok, 'POST', `/ricetrade/rounds/${reqId}/allocation/confirm`);
    const aM = (await call(M.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === reqId).allocation_id;
    const aC = (await call(C.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === reqId).allocation_id;
    await call(M.tok, 'POST', `/ricetrade/allocations/${aM}/decision`, { accept: true });
    await call(C.tok, 'POST', `/ricetrade/allocations/${aC}/decision`, { accept: true });
    await call(ADMIN, 'POST', '/admin/procurement-fees/agreements', { name: 'โรงสีนี้จ่าย 1%', supplier_org_id: M.id, fee_type: 'percent', rate: 1, payer: 'supplier', valid_from: day(-30) }, 201);
    const d = async (alloc, o, qty) => (await call(o.tok, 'POST', `/ricetrade/allocations/${alloc}/deliveries`, { delivered_on: day(0), quantity: qty }, 201)).delivery_id;
    const d1 = await d(aM, M, 500); const d2 = await d(aM, M, 200); const d3 = await d(aM, M, 100);
    await d(aC, C, 150);
    await call(B.tok, 'POST', `/ricetrade/deliveries/${d1}/decision`, { decision: 'accept', received_by: 'คุณคลัง' });
    await call(B.tok, 'POST', `/ricetrade/deliveries/${d2}/decision`, { decision: 'conditional', deduction_percent: 2, note: 'ข้าวหักเกิน', received_by: 'คุณคลัง' });
    await call(M.tok, 'POST', `/ricetrade/deliveries/${d2}/conditional-response`, { accept: true });
    await call(B.tok, 'POST', `/ricetrade/deliveries/${d3}/decision`, { decision: 'reject', note: 'ความชื้นเกิน' });
    const s = await call(M.tok, 'POST', '/ricetrade/settlements', { allocation_id: aM, vat_percent: 0, wht_percent: 0 }, 201);
    await call(M.tok, 'POST', `/ricetrade/settlements/${s.settlement_id}/submit`);
    await call(B.tok, 'POST', `/ricetrade/settlements/${s.settlement_id}/decision`, { action: 'approve' });
    const sv = await call(B.tok, 'GET', `/ricetrade/settlements/${s.settlement_id}`);
    await call(B.tok, 'POST', `/ricetrade/settlements/${s.settlement_id}/payment`, { paid_on: day(0), ref: 'KB-1', amount: Number(sv.outstanding) });
    await call(M.tok, 'POST', `/ricetrade/settlements/${s.settlement_id}/acknowledge`, { received: true });
    net = Number(sv.net_payable);
    fee = Number((await call(M.tok, 'GET', '/ricetrade/procurement-fees'))[0].fee_amount);
    assert.ok(fee > 0);
  });

  await t.test('KPI: แยกปริมาณทุกขั้น · มุมมองผู้ซื้อ / ผู้ขาย / องค์กรที่ไม่เกี่ยว', async () => {
    const b = (await K(B)).kpi;
    assert.equal(b.requirements, 1);
    assert.equal(b.required_qty, 1200);
    assert.equal(b.quotations, 2);
    assert.equal(b.quoted_qty, 1200);
    assert.equal(b.matched_qty, 1200);
    assert.equal(b.contracted_qty, 1200);
    assert.equal(b.shortage_qty, 0);
    assert.equal(b.po_value, 18120000);
    assert.equal(b.dispatched_qty, 950);
    assert.equal(b.delivered_qty, 800);
    assert.equal(b.accepted_qty, 700);
    assert.equal(b.rejected_qty, 100);
    assert.equal(b.pending_deliveries, 1);
    assert.equal(b.completed_value, net);
    assert.equal(b.outstanding_settlement, 0);
    assert.equal(b.agrolink_fees, 0, 'ผู้ซื้อไม่ได้เป็นผู้จ่ายค่าธรรมเนียม');
    assert.equal(b.available_qty, null);
    const kb = await K(B);
    assert.deepEqual(kb.by_product.map((g) => [g.label, g.required, g.contracted, g.accepted]), [['ข้าวหอมมะลิ', 1200, 1200, 700]]);
    const m = (await K(M)).kpi;
    assert.deepEqual([m.quotations, m.quoted_qty, m.contracted_qty, m.dispatched_qty, m.accepted_qty, m.rejected_qty, m.pending_deliveries], [1, 800, 800, 800, 700, 100, 0]);
    assert.equal(m.shortage_qty, null);
    assert.equal(m.agrolink_fees, fee);
    assert.equal(m.completed_value, net);
    const lot = (await call(M.tok, 'GET', '/ricetrade/lots')).find((l) => l.lot_id === lotM.lot_id);
    assert.equal(m.available_qty, Number(lot.free_stock));
    assert.equal(m.reserved_qty, Number(lot.reserved));
    const c = (await K(C)).kpi;
    assert.deepEqual([c.contracted_qty, c.dispatched_qty, c.accepted_qty, c.pending_deliveries, c.completed_value], [400, 150, 0, 1, 0]);
    assert.equal((await K(X)).kpi.requirements, 0);
    assert.equal((await K(M, '?side=buyer', 403)).error, 'side_not_allowed');
  });

  await t.test('ตัวกรอง: จังหวัดต้นทาง · ชนิดข้าว · ช่วงวันที่ · ผู้ขาย', async () => {
    const p = (await K(B, `?province=${encodeURIComponent('สุรินทร์')}`)).kpi;
    assert.deepEqual([p.requirements, p.contracted_qty, p.dispatched_qty, p.accepted_qty], [1, 400, 150, 0]);
    assert.equal((await K(B, '?rice_type=glutinous')).kpi.requirements, 0);
    assert.equal((await K(B, `?to=${day(-1)}`)).kpi.requirements, 0);
    assert.equal((await K(B, `?from=${day(0)}&to=${day(0)}`)).kpi.requirements, 1);
    assert.equal((await K(B, `?supplier_id=${M.id}`)).kpi.contracted_qty, 800);
    assert.equal((await K(B, '?from=2026-13-01', 400)).error, 'invalid_date');
    assert.equal((await K(B, `?from=${day(1)}&to=${day(0)}`, 400)).error, 'invalid_date_range');
    assert.equal((await K(B, '?rice_type=jasmine', 400)).error, 'invalid_rice_type');
  });

  await t.test('รายงาน 10 ชุด: ข้อมูลถูกต้องและอยู่ในขอบเขตผู้ดู', async () => {
    const opt = await call(B.tok, 'GET', '/ricetrade/reports/options');
    assert.equal(opt.reports.length, 10);
    assert.deepEqual(opt.sides, ['buyer']);
    assert.ok(opt.suppliers.some((s) => s.org_id === M.id) && opt.provinces.some((p) => p.name === 'สุรินทร์'));
    const pr = await REP(B, 'procurement');
    assert.equal(pr.rows.length, 1);
    assert.equal(pr.rows[0].round_no, roundNo);
    assert.deepEqual([pr.rows[0].contracted_qty, pr.rows[0].shortage_qty, pr.rows[0].accepted_qty, pr.rows[0].rejected_qty], [1200, 0, 700, 100]);
    assert.equal(pr.totals.contract_value, 18120000);
    const sp = await REP(B, 'suppliers');
    const sm = sp.rows.find((r) => r.supplier_name === M.name);
    assert.deepEqual([sm.contracted_qty, sm.accepted_qty, sm.rejected_qty, sm.acceptance_rate, sm.on_time_rate], [800, 700, 100, 66.67, 100]);
    assert.equal((await REP(M, 'suppliers')).rows.length, 1, 'ผู้ขายเห็นเฉพาะของตน');
    const rg = await REP(B, 'regional');
    assert.deepEqual(rg.rows.map((r) => [r.region, r.province, r.contracted_qty]).sort(), [['อีสาน', 'ร้อยเอ็ด', 800], ['อีสาน', 'สุรินทร์', 400]]);
    assert.equal(rg.rows.find((r) => r.province === 'ร้อยเอ็ด').avg_price, 15000);
    assert.equal((await REP(B, 'inventory')).rows.length, 2);
    assert.deepEqual((await REP(M, 'inventory')).rows.map((r) => r.lot_no), [lotM.lot_no]);
    const lg = await REP(C, 'logistics');
    assert.deepEqual(lg.rows.map((r) => [r.quantity, r.status_th, r.timing_th]), [[150, 'ส่งแล้ว รอผู้ซื้อรับ', 'ตามกำหนด']]);
    assert.equal((await REP(B, 'logistics')).totals.quantity, 950);
    const po = await REP(B, 'purchase_orders');
    assert.equal(po.rows.length, 2);
    assert.equal(po.rows.find((r) => r.supplier_name === C.name).remaining_qty, 250);
    const st = await REP(B, 'settlement');
    assert.deepEqual(st.rows.map((r) => [r.status_th, r.net_payable, r.accepted_qty]), [['ปิดยอด', net, 700]]);
    assert.equal((await REP(B, 'revenue')).rows.length, 0, 'ค่าธรรมเนียมเห็นเฉพาะผู้จ่าย');
    const rv = await REP(M, 'revenue');
    assert.deepEqual(rv.rows.map((r) => [r.fee_amount, r.payer_side_th]), [[fee, 'ผู้ขาย']]);
    const txB = await REP(B, 'transactions');
    assert.equal(txB.rows.filter((r) => r.event_th === 'ออกใบสั่งซื้อ').length, 2);
    assert.ok(!txB.rows.some((r) => r.event_th === 'เกิดค่าธรรมเนียม AgroLink'));
    assert.ok(txB.rows.some((r) => r.event_th === 'ผู้ซื้อปฏิเสธ') && txB.rows.some((r) => r.event_th === 'ปิดยอด (ผู้ขายยืนยันรับเงิน)'));
    assert.ok((await REP(M, 'transactions')).rows.some((r) => r.event_th === 'เกิดค่าธรรมเนียม AgroLink'));
    await REP(B, 'quality');
    for (const key of opt.reports.map((r) => r.key)) assert.equal((await REP(X, key)).rows.length, 0, `องค์กรที่ไม่เกี่ยวไม่เห็น ${key}`);
    assert.equal((await REP(B, 'unknown', '', 404)).error, 'report_not_found');
  });

  await t.test('ส่งออก CSV / Excel · ทีมงานเห็นทุกองค์กร · สิทธิ์พนักงาน', async () => {
    const raw = await fetch(`${base}/ricetrade/reports/procurement?format=csv`, { headers: { Authorization: `Bearer ${B.tok}` } });
    assert.match(raw.headers.get('content-type'), /text\/csv/);
    const bytes = Buffer.from(await raw.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'มี BOM ให้ Excel อ่านภาษาไทยถูก');
    const csv = bytes.toString('utf8').slice(1);
    assert.match(csv.split('\r\n')[0], /^เลขที่,วันที่ประกาศ,ผู้ซื้อ/);
    assert.ok(csv.includes(roundNo));
    const res = await fetch(`${base}/ricetrade/reports/suppliers?format=xlsx`, { headers: { Authorization: `Bearer ${B.tok}` } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /spreadsheetml/);
    assert.match(res.headers.get('content-disposition'), /agrolink-suppliers-\d{4}-\d{2}-\d{2}\.xlsx/);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.slice(0, 2).toString(), 'PK');
    assert.equal((await REP(B, 'procurement', '?format=pdf', 400)).error, 'invalid_format');
    await call(M.tok, 'GET', '/admin/procurement-reports/kpi', undefined, 403);
    const ak = (await call(ADMIN, 'GET', `/admin/procurement-reports/kpi?buyer_id=${B.id}`)).kpi;
    assert.deepEqual([ak.requirements, ak.contracted_qty, ak.accepted_qty, ak.agrolink_fees], [1, 1200, 700, fee]);
    assert.equal((await call(ADMIN, 'GET', `/admin/procurement-reports/inventory?buyer_id=${B.id}`)).rows.length, 2, 'กรองผู้ซื้อ = ล็อตที่จัดสรรให้ผู้ซื้อนั้น');
    assert.equal((await call(ADMIN, 'GET', `/admin/procurement-reports/revenue?supplier_id=${M.id}`)).rows.length, 1);
    const ax = await call(ADMIN, 'GET', `/admin/procurement-reports/regional?buyer_id=${B.id}&format=csv`);
    assert.ok(ax.includes('สุรินทร์'));
    const ao = await call(ADMIN, 'GET', '/admin/procurement-reports/options');
    assert.ok(ao.buyers.some((x) => x.org_id === B.id) && ao.suppliers.some((x) => x.org_id === M.id));
    const nid = () => String(1100000000000 + Math.floor(Math.random() * 8e11)).slice(0, 13);
    const w = await call(M.tok, 'POST', '/ricetrade/team', { full_name: 'นายคลัง รายงาน', national_id: nid(), role_code: 'rice.warehouse' }, 201);
    const v = await call(M.tok, 'POST', '/ricetrade/team', { full_name: 'นางดู รายงาน', national_id: nid(), role_code: 'rice.viewer' }, 201);
    const st = (id) => jwt.sign({ subjectType: 'organization_member', subjectId: id }, JWT_SECRET);
    assert.equal((await K(st(w.member_id), '', 403)).error, 'staff_permission_denied');
    assert.equal((await K(st(v.member_id))).kpi.contracted_qty, 800);
  });
});
