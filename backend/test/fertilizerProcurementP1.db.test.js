/*
 * End-to-end: ระบบจัดซื้อปุ๋ย P1 (grant_fertilizer_procurement_p1.sql) — real HTTP API + real PostgreSQL
 * ทะเบียนสูตรปุ๋ย + แม่แบบ NPK → ผู้จำหน่ายปัจจัยการผลิตประกาศสินค้า → สหกรณ์ (บทบาทผู้ซื้อ) เปิดประมูลลดราคาเป็นกระสอบ →
 * จัดสรรแบบเดิม (แบ่งเฉพาะเมื่อกำลังไม่พอ) → ใบสั่งซื้อ → ตรวจรับตามแม่แบบ · วัตถุดิบอาหารสัตว์ไม่รวมผู้จำหน่ายปัจจัยการผลิตโดยอัตโนมัติ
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

test('ระบบจัดซื้อปุ๋ย P1: ทะเบียนสูตรปุ๋ย · ผู้จำหน่ายปัจจัยการผลิตเสนอขาย · สหกรณ์ประมูลซื้อ · จัดสรรแบบเดิม · ตรวจรับตามแม่แบบ NPK', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `fp1-${crypto.randomBytes(8).toString('hex')}`;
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
  const C = await org('Cooperative', 'สหกรณ์การเกษตรอุตรดิตถ์');
  // สหกรณ์รายเดียวเปิดตลาด = รอทีมงานอนุมัติ (grant_market_open_approval.sql) — ชุดนี้ทดสอบขั้นหลังเปิดตลาด จึงอนุมัติทันที
  const openReq = async (o, body, expect = 201) => {
    const r = await call(o.tok, 'POST', '/ricetrade/requirements', body, expect);
    if (r && r.status === 'pending_approval') {
      // ทีมงานต้องใส่ข้อมูลครบ (มาตรฐาน เงื่อนไข ภาพสินค้า) และเชิญผู้ขาย (grant_market_terms.sql)
      const ok = await approveReady(call, ADMIN, r.approval_request.request_id, [S1.id, S2.id]);
      return { ...r, status: 'open', starts_at: ok.opened_starts_at, closes_at: ok.opened_closes_at };
    }
    return r;
  };
  await addRole(C, 'Buyer'); // สหกรณ์เพิ่มบทบาทผู้ซื้อ (เมนูจัดการบทบาทธุรกิจ)
  const S1 = await org('InputSupplier', 'ผู้ผลิตปุ๋ย 1');
  const S2 = await org('InputSupplier', 'ผู้นำเข้าปุ๋ย 2');
  const F = await org('FeedSupplier', 'ผู้ขายวัตถุดิบ');
  const B = await org('Buyer', 'โรงงานอาหารสัตว์');
  const com = await call(C.tok, 'GET', '/ricetrade/commodities');
  const cm = (code) => com.find((c) => c.code === code);
  const pt = await call(C.tok, 'POST', '/ricetrade/receiving-points', { name: 'โกดังสหกรณ์อุตรดิตถ์', address: '1 หมู่ 1 ต.ท่าอิฐ อ.เมืองอุตรดิตถ์', province: 'อุตรดิตถ์', contact_name: 'ฝ่ายจัดหา', contact_phone: '0812345678' }, 201);
  const offer = (o) => ({ price_basis: 'delivered', origin_address: 'คลังปุ๋ย ลาดกระบัง', origin_province: 'กรุงเทพมหานคร', ...o });
  // P2: สินค้าปุ๋ยต้องมีเอกสารกำกับ — ให้ผู้ขายมีใบอนุญาต + ทะเบียนที่ตรวจแล้ว (ทดสอบขั้นตอนยื่น/ตรวจใน fertilizerProcurementP2)
  const REG = {};
  async function docs(o) {
    await db.query(`INSERT INTO procurement.supplier_compliance_doc (org_id, kind, doc_no, status, reviewed_at) VALUES ($1, 'sales_license', $2, 'verified', now())`, [o.id, `L-${o.id.slice(0, 8)}`]);
    for (const code of ['FERT-15-15-15', 'FERT-46-0-0']) {
      // eslint-disable-next-line no-await-in-loop
      REG[`${o.id}:${code}`] = (await db.query(
        `INSERT INTO procurement.supplier_compliance_doc (org_id, kind, doc_no, commodity_id, status, reviewed_at) VALUES ($1, 'product_registration', $2, $3, 'verified', now()) RETURNING doc_id`,
        [o.id, `R-${code}-${o.id.slice(0, 8)}`, cm(code).commodity_id],
      )).rows[0].doc_id;
    }
  }
  await docs(S1); await docs(S2);
  const close = (rid) => db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [rid]);
  let rid; let alloc;

  await t.test('ทะเบียนสูตรปุ๋ย: แม่แบบ NPK ตั้งค่าต่ำสุดตามเกรด · หน่วยกระสอบ/ถุงจัมโบ้', async () => {
    const u = cm('FERT-46-0-0');
    assert.equal(u.domain, 'fertilizer');
    assert.deepEqual(u.spec.parameters.find((p) => p.key === 'N').min, 46);
    assert.deepEqual(u.units.map((x) => x.unit_code).sort(), ['bag50', 'bigbag', 'kg', 'ton']);
    const npk = cm('FERT-15-15-15').spec.parameters.filter((p) => p.required).map((p) => [p.key, p.min]);
    assert.deepEqual(npk, [['N', 15], ['P2O5', 15], ['K2O', 15]]);
    assert.equal(cm('FERT-ORGANIC').category, 'organic_fertilizer');
    assert.ok(cm('FERT-ORGANIC').units.some((x) => x.unit_code === 'bag25'));
  });

  await t.test('ผู้จำหน่ายปัจจัยการผลิตประกาศสินค้า · สหกรณ์เปิดประมูลลดราคา (หน่วยกระสอบ) · ผู้ขายอาหารสัตว์ไม่เห็น', async () => {
    const me = await call(S1.tok, 'GET', '/ricetrade/me');
    assert.equal(me.roles.input_supplier, true);
    assert.equal(me.roles.supplier, true);
    const L = await call(S1.tok, 'POST', '/ricetrade/supply', { warehouse_location: 'คลังปุ๋ย ลาดกระบัง', province: 'กรุงเทพมหานคร', commodity_id: cm('FERT-15-15-15').commodity_id, unit_code: 'bag50', available_qty: 30000 }, 201);
    assert.equal(Number(L.available_tons), 1500);
    const r = await openReq(C, { commodity_id: cm('FERT-15-15-15').commodity_id, unit_code: 'bag50', quantity: 20000,
      delivery_from: day(0), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pt.point_id, procurement_method: 'reverse_auction', auction_min_decrement: 50 }, 201);
    rid = r.round_id;
    assert.equal(Number(r.quantity), 1000);
    const d = await call(C.tok, 'GET', `/ricetrade/rounds/${rid}`);
    assert.deepEqual([...d.supplier_types].sort(), ['Cooperative', 'InputSupplier']);
    assert.deepEqual(d.quality_requirements.filter((q) => q.required).map((q) => [q.key, q.min]), [['N', 15], ['P2O5', 15], ['K2O', 15]]);
    assert.equal(d.commodity_domain, 'fertilizer');
    assert.equal((await call(F.tok, 'GET', '/ricetrade/market')).some((x) => x.round_id === rid), false);
    assert.ok((await call(S2.tok, 'GET', '/ricetrade/market')).some((x) => x.round_id === rid));
    assert.equal((await call(F.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 15000, max_qty: 100 }), 403)).error, 'not_invited'); // ทีมงานเชิญเฉพาะผู้ขายปุ๋ย
    assert.equal((await call(C.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 15000, max_qty: 100 }), 409)).error, 'cannot_offer_own_round');
    await call(S1.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 15800, max_qty: 1000, listing_id: L.listing_id, quality_declared: { N: 15.2, P2O5: 15.1, K2O: 15 }, registration_doc_id: REG[`${S1.id}:FERT-15-15-15`] }));
    await call(S2.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 15900, max_qty: 1000, registration_doc_id: REG[`${S2.id}:FERT-15-15-15`] }));
    await call(S1.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 15700, max_qty: 1000, listing_id: L.listing_id, quality_declared: { N: 15.2, P2O5: 15.1, K2O: 15 }, registration_doc_id: REG[`${S1.id}:FERT-15-15-15`] }));
    const m = (await call(S2.tok, 'GET', '/ricetrade/market')).find((x) => x.round_id === rid);
    assert.deepEqual([m.auction_best, m.auction_my_rank], [15700, 2]);
  });

  await t.test('จัดสรรแบบเดิม: ผู้ขายอันดับแรกกำลังพอ = ได้ทั้งหมด (ไม่แบ่ง) → ใบสั่งซื้อ', async () => {
    await close(rid);
    const d = await call(C.tok, 'GET', `/ricetrade/rounds/${rid}`);
    const prop = d.allocations.filter((a) => a.state === 'proposed');
    assert.deepEqual(prop.map((a) => [a.mill_name.startsWith('ผู้ผลิตปุ๋ย 1'), Number(a.quantity)]), [[true, 1000]]);
    await call(C.tok, 'POST', `/ricetrade/rounds/${rid}/allocation/confirm`);
    alloc = (await call(S1.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === rid);
    await call(S1.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/decision`, { accept: true });
    alloc = (await call(S1.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === rid);
    assert.ok(alloc.po_number);
    assert.equal(alloc.commodity_domain, 'fertilizer');
  });

  await t.test('ผู้ขายอันดับแรกกำลังไม่พอ = แบ่งให้รายถัดไปเฉพาะส่วนที่ขาด', async () => {
    const r = await openReq(C, { commodity_id: cm('FERT-46-0-0').commodity_id, quantity: 500, allocation_method: 'landed_cost',
      delivery_from: day(0), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pt.point_id }, 201);
    await call(S1.tok, 'PUT', `/ricetrade/rounds/${r.round_id}/offer`, offer({ unit_price: 17000, max_qty: 300, registration_doc_id: REG[`${S1.id}:FERT-46-0-0`] }));
    await call(S2.tok, 'PUT', `/ricetrade/rounds/${r.round_id}/offer`, offer({ unit_price: 17500, max_qty: 500, registration_doc_id: REG[`${S2.id}:FERT-46-0-0`] }));
    await close(r.round_id);
    const d = await call(C.tok, 'GET', `/ricetrade/rounds/${r.round_id}`);
    const prop = d.allocations.filter((a) => a.state === 'proposed').map((a) => [a.mill_name.startsWith('ผู้ผลิตปุ๋ย 1') ? 'S1' : 'S2', Number(a.quantity)]).sort();
    assert.deepEqual(prop, [['S1', 300], ['S2', 200]]);
  });

  await t.test('ตรวจรับตามแม่แบบ NPK: ธาตุอาหารต่ำกว่าเกรด = นอกเกณฑ์ ผู้ซื้อตัดสิน', async () => {
    const dl = await call(S1.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/deliveries`, { delivered_on: day(0), quantity: 30, lot_no: 'P1-LOT-1', manufactured_on: day(-5) }, 201);
    const i = await call(C.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/inspections`, { sample_id: 'F-001', inspector_name: 'เจ้าหน้าที่สหกรณ์', measured: { N: 14.6, P2O5: 15.2, K2O: 15.1 } }, 201);
    assert.equal(i.suggestion, 'conditional');
    assert.equal(i.evaluation.find((l) => l.key === 'N').status, 'negotiate');
  });

  await t.test('วัตถุดิบอาหารสัตว์: ค่าเริ่มต้นไม่รวมผู้จำหน่ายปัจจัยการผลิต · แอดมินเพิ่มสินค้ากลุ่มปุ๋ยได้', async () => {
    const pb = await call(B.tok, 'POST', '/ricetrade/receiving-points', { name: 'โรงงาน', address: '2 หมู่ 2 ต.ทดสอบ อ.เมือง', province: 'ลพบุรี', contact_name: 'จัดซื้อ', contact_phone: '0812345678' }, 201);
    const r = await call(B.tok, 'POST', '/ricetrade/requirements', { commodity_id: cm('FEED-CORN').commodity_id, quantity: 100, delivery_from: day(0), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pb.point_id }, 201);
    const d = await call(B.tok, 'GET', `/ricetrade/rounds/${r.round_id}`);
    assert.equal(d.supplier_types.includes('InputSupplier'), false);
    const code = `FERT-T${tag.toUpperCase()}`;
    const x = await call(ADMIN, 'POST', '/admin/commodities', { code, name_th: 'ปุ๋ยทดสอบ', domain: 'fertilizer', category: 'chemical_fertilizer' }, 201);
    assert.equal(x.domain, 'fertilizer');
    const fd = await call(ADMIN, 'GET', `/admin/feed-demand?year=${day(0).slice(0, 4)}`);
    assert.ok(Number(fd.counts.input_suppliers) >= 2);
  });
});
