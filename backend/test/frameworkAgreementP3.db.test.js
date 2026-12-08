/*
 * End-to-end: ระบบจัดซื้อ P3 สัญญาระยะยาว (grant_framework_agreement_p3.sql) — real HTTP API + real PostgreSQL
 * เสนอสัญญา → ผู้ขายยอมรับ → สั่งงวด (ล่วงหน้า · ขั้นต่ำ · เพดาน · อายุสัญญา) → ผู้ขายยืนยัน → ใบสั่งซื้อ · ปรับราคา · ส่งมอบ/ตรวจรับ ·
 * ทำสัญญาต่อจากรายการซื้อ · ยุติ · สินค้าที่ต้องมีเอกสารกำกับ (ปุ๋ย)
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

test('ระบบจัดซื้อ P3: สัญญาระยะยาว · ผู้ขายยอมรับ · ปรับราคา · สั่งซื้อเป็นงวด → ใบสั่งซื้อ · ยุติ · เอกสารกำกับ', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `fa3-${crypto.randomBytes(8).toString('hex')}`;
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
  const B2 = await org('Buyer', 'ผู้ซื้ออื่น');
  const IS = await org('InputSupplier', 'ผู้จำหน่ายปุ๋ย');
  const com = await call(B.tok, 'GET', '/ricetrade/commodities');
  const cid = (code) => com.find((c) => c.code === code).commodity_id;
  const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', { name: 'โรงงานสระบุรี', address: '9 หมู่ 2 ต.หน้าพระลาน อ.เฉลิมพระเกียรติ', province: 'สระบุรี', contact_name: 'จัดซื้อ', contact_phone: '0812345678' }, 201);
  const base0 = { supplier_org_id: S.id, commodity_id: cid('FEED-CORN'), grade: 'ความชื้นไม่เกิน 14.5%', unit_price: 9000, price_basis: 'delivered', max_qty: 1000, min_qty: 600,
    valid_from: day(0), valid_to: day(180), call_off_min_qty: 50, lead_days: 2, confirm_hours: 24, payment_terms: 'เครดิต 30 วัน',
    quality_requirements: [{ key: 'MOIST', max: 14.5, deduct_percent: 1, reject_deviation: 2 }, { key: 'AFLA', max: 20 }] };
  let fa; let c1; let alloc1;

  await t.test('ผู้ซื้อเสนอสัญญา → ผู้ขายยอมรับ (ระบุต้นทาง)', async () => {
    assert.equal((await call(B.tok, 'POST', '/ricetrade/frameworks', { ...base0, valid_from: day(-1) }, 400)).error, 'invalid_validity');
    assert.equal((await call(B.tok, 'POST', '/ricetrade/frameworks', { ...base0, supplier_org_id: B.id }, 400)).error, 'invalid_supplier');
    assert.equal((await call(B.tok, 'POST', '/ricetrade/frameworks', { ...base0, supplier_org_id: B2.id }, 400)).error, 'supplier_not_verified');
    assert.equal((await call(B.tok, 'POST', '/ricetrade/frameworks', { ...base0, min_qty: 2000 }, 400)).error, 'invalid_min_qty');
    await call(S.tok, 'POST', '/ricetrade/frameworks', base0, 403);
    fa = await call(B.tok, 'POST', '/ricetrade/frameworks', base0, 201);
    assert.match(fa.fa_no, /^FA-\d{4}-\d{6}$/);
    assert.deepEqual([fa.status, Number(fa.current_price), Number(fa.max_tons), fa.quality_requirements[0].deduct_percent], ['proposed', 9000, 1000, 1]);
    const list = await call(S.tok, 'GET', '/ricetrade/frameworks');
    assert.equal(list.find((x) => x.fa_id === fa.fa_id).my_role, 'supplier');
    assert.equal((await call(B2.tok, 'GET', '/ricetrade/frameworks')).some((x) => x.fa_id === fa.fa_id), false);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/frameworks/${fa.fa_id}/call-offs`, { quantity: 100, delivery_from: day(3), delivery_to: day(10), receiving_point_id: pt.point_id }, 409)).error, 'framework_not_active');
    await call(B.tok, 'POST', `/ricetrade/frameworks/${fa.fa_id}/respond`, { accept: true }, 403);
    assert.equal((await call(S.tok, 'POST', `/ricetrade/frameworks/${fa.fa_id}/respond`, { accept: true }, 400)).error, 'invalid_origin_address');
    assert.equal((await call(S.tok, 'POST', `/ricetrade/frameworks/${fa.fa_id}/respond`, { accept: false }, 400)).error, 'reason_required');
    fa = await call(S.tok, 'POST', `/ricetrade/frameworks/${fa.fa_id}/respond`, { accept: true, origin_address: 'ไซโลนครสวรรค์ ต.บางม่วง', origin_province: 'นครสวรรค์' });
    assert.equal(fa.status, 'active');
    const other = await call(B.tok, 'POST', '/ricetrade/frameworks', { ...base0, max_qty: 100, min_qty: null }, 201);
    await call(B.tok, 'POST', `/ricetrade/frameworks/${other.fa_id}/withdraw`);
    assert.equal((await call(S.tok, 'POST', `/ricetrade/frameworks/${other.fa_id}/respond`, { accept: true, origin_address: 'xxxxxx', origin_province: 'xx' }, 409)).error, 'framework_not_proposed');
  });

  await t.test('สั่งงวด: แจ้งล่วงหน้า · ขั้นต่ำต่องวด · ไม่เกินเพดาน · ภายในอายุสัญญา → ผู้ขายยืนยัน → ใบสั่งซื้อ', async () => {
    const co = (o) => ({ quantity: 400, delivery_from: day(3), delivery_to: day(20), receiving_point_id: pt.point_id, ...o });
    const p = `/ricetrade/frameworks/${fa.fa_id}/call-offs`;
    assert.equal((await call(B.tok, 'POST', p, co({ delivery_from: day(1) }), 400)).error, 'call_off_too_soon');
    assert.equal((await call(B.tok, 'POST', p, co({ quantity: 30 }), 400)).error, 'below_call_off_min');
    assert.equal((await call(B.tok, 'POST', p, co({ quantity: 1200 }), 409)).error, 'exceeds_framework');
    assert.equal((await call(B.tok, 'POST', p, co({ delivery_to: day(200) }), 400)).error, 'call_off_after_validity');
    await call(S.tok, 'POST', p, co({}), 403);
    c1 = await call(B.tok, 'POST', p, co({ unit_code: 'kg', quantity: 400000 }), 201);
    assert.deepEqual([Number(c1.quantity), c1.unit_price, c1.remaining_tons], [400, 9000, 600]);
    assert.equal((await call(S.tok, 'PUT', `/ricetrade/rounds/${c1.round_id}/offer`, { price_basis: 'delivered', unit_price: 1, max_qty: 1, origin_address: 'xxxxxx', origin_province: 'xx' }, 409)).error, 'direct_purchase_no_offers');
    alloc1 = (await call(S.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === c1.round_id);
    assert.deepEqual([alloc1.state, alloc1.procurement_method, Number(alloc1.unit_price)], ['pending_mill', 'framework', 9000]);
    await call(S.tok, 'POST', `/ricetrade/allocations/${alloc1.allocation_id}/decision`, { accept: true });
    alloc1 = (await call(S.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === c1.round_id);
    assert.ok(alloc1.po_number);
    const d = await call(B.tok, 'GET', `/ricetrade/rounds/${c1.round_id}`);
    assert.equal(d.quality_requirements[0].key, 'MOIST');
    const f = (await call(B.tok, 'GET', '/ricetrade/frameworks')).find((x) => x.fa_id === fa.fa_id);
    assert.deepEqual([Number(f.called_tons), f.remaining_tons, f.call_offs[0].po_number === alloc1.po_number], [400, 600, true]);
  });

  await t.test('ปรับราคา: เสนอได้ครั้งละ 1 · อีกฝ่ายตอบ · งวดถัดไปใช้ราคาใหม่', async () => {
    const p = `/ricetrade/frameworks/${fa.fa_id}/prices`;
    assert.equal((await call(S.tok, 'POST', p, { unit_price: 9300, effective_from: day(-1) }, 400)).error, 'invalid_effective_from');
    let f = await call(S.tok, 'POST', p, { unit_price: 9300, effective_from: day(0), note: 'ต้นทุนขนส่งเพิ่ม' }, 201);
    assert.equal((await call(B.tok, 'POST', p, { unit_price: 8800, effective_from: day(0) }, 409)).error, 'price_change_pending');
    let pending = f.prices.find((x) => x.status === 'proposed');
    assert.equal((await call(S.tok, 'POST', `${p}/${pending.price_id}/respond`, { accept: true }, 403)).error, 'cannot_respond_own_proposal');
    await call(B.tok, 'POST', `${p}/${pending.price_id}/respond`, { accept: false, note: 'สูงเกิน' });
    f = await call(S.tok, 'POST', p, { unit_price: 9200, effective_from: day(0) }, 201);
    pending = f.prices.find((x) => x.status === 'proposed');
    f = await call(B.tok, 'POST', `${p}/${pending.price_id}/respond`, { accept: true });
    assert.equal(Number(f.current_price), 9200);
    const c2 = await call(B.tok, 'POST', `/ricetrade/frameworks/${fa.fa_id}/call-offs`, { quantity: 300, delivery_from: day(5), delivery_to: day(25), receiving_point_id: pt.point_id }, 201);
    assert.deepEqual([c2.unit_price, c2.remaining_tons], [9200, 300]);
  });

  await t.test('งวดใช้ระบบเดิม: ส่งมอบ + ตรวจรับตามข้อกำหนดของสัญญา · ทำสัญญาใหม่ต่อจากรายการซื้อ', async () => {
    const dl = await call(S.tok, 'POST', `/ricetrade/allocations/${alloc1.allocation_id}/deliveries`, { delivered_on: day(0), quantity: 30 }, 201);
    const i = await call(B.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/inspections`, { sample_id: 'FA-1', inspector_name: 'QC โรงงาน', measured: { MOIST: 15.5, AFLA: 5 } }, 201);
    assert.deepEqual([i.suggestion, i.deduction_percent], ['conditional', 1]);
    const f2 = await call(B.tok, 'POST', '/ricetrade/frameworks', { from_allocation_id: alloc1.allocation_id, max_qty: 500, valid_from: day(0), valid_to: day(90) }, 201);
    assert.deepEqual([f2.supplier_org_id, Number(f2.current_price), f2.price_basis, f2.quality_requirements.length, f2.origin_province],
      [S.id, 9000, 'delivered', 2, 'นครสวรรค์']);
    await call(B2.tok, 'POST', '/ricetrade/frameworks', { from_allocation_id: alloc1.allocation_id, max_qty: 500, valid_from: day(0), valid_to: day(90) }, 404);
  });

  await t.test('ยุติสัญญา: ต้องมีเหตุผล · สั่งงวดใหม่ไม่ได้', async () => {
    assert.equal((await call(S.tok, 'POST', `/ricetrade/frameworks/${fa.fa_id}/terminate`, {}, 400)).error, 'reason_required');
    const f = await call(S.tok, 'POST', `/ricetrade/frameworks/${fa.fa_id}/terminate`, { reason: 'โรงงานปิดปรับปรุง' });
    assert.deepEqual([f.status, f.terminated_by], ['terminated', S.id]);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/frameworks/${fa.fa_id}/call-offs`, { quantity: 100, delivery_from: day(3), delivery_to: day(10), receiving_point_id: pt.point_id }, 409)).error, 'framework_not_active');
  });

  await t.test('ปุ๋ย (ต้องมีเอกสารกำกับ): ผู้ขายยอมรับสัญญาได้เมื่อมีใบอนุญาต + ทะเบียน', async () => {
    const f = await call(B.tok, 'POST', '/ricetrade/frameworks', { supplier_org_id: IS.id, commodity_id: cid('FERT-46-0-0'), unit_price: 17000, price_basis: 'delivered',
      max_qty: 2000, unit_code: 'bag50', valid_from: day(0), valid_to: day(365) }, 201);
    assert.equal(Number(f.max_tons), 100);
    assert.equal(f.quality_requirements.find((q) => q.key === 'N').min, 46);
    const acc = { accept: true, origin_address: 'โรงงานปุ๋ย ระยอง', origin_province: 'ระยอง' };
    assert.equal((await call(IS.tok, 'POST', `/ricetrade/frameworks/${f.fa_id}/respond`, acc, 409)).error, 'license_required');
    await db.query(`INSERT INTO procurement.supplier_compliance_doc (org_id, kind, doc_no, status, reviewed_at) VALUES ($1, 'sales_license', $2, 'verified', now())`, [IS.id, `L-${tag}`]);
    const reg = (await db.query(`INSERT INTO procurement.supplier_compliance_doc (org_id, kind, doc_no, commodity_id, status, reviewed_at) VALUES ($1, 'product_registration', $2, $3, 'verified', now()) RETURNING doc_id`,
      [IS.id, `R-${tag}`, cid('FERT-46-0-0')])).rows[0].doc_id;
    assert.equal((await call(IS.tok, 'POST', `/ricetrade/frameworks/${f.fa_id}/respond`, acc, 400)).error, 'registration_required');
    const ok = await call(IS.tok, 'POST', `/ricetrade/frameworks/${f.fa_id}/respond`, { ...acc, registration_doc_id: reg });
    assert.deepEqual([ok.status, ok.registration_no], ['active', `R-${tag}`]);
    const c = await call(B.tok, 'POST', `/ricetrade/frameworks/${f.fa_id}/call-offs`, { quantity: 20, delivery_from: day(0), delivery_to: day(10), receiving_point_id: pt.point_id }, 201);
    const a = (await call(IS.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === c.round_id);
    await call(IS.tok, 'POST', `/ricetrade/allocations/${a.allocation_id}/decision`, { accept: true });
    assert.ok((await call(IS.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === c.round_id).po_number);
    const ct = await call(ADMIN, 'GET', '/admin/rice-control-tower');
    assert.ok(ct.frameworks.active >= 1 && ct.frameworks.called_tons >= 20);
  });
});
