/*
 * End-to-end: ระบบจัดซื้อวัตถุดิบอาหารสัตว์ F2 (grant_feed_procurement_f2.sql) — real HTTP API + real PostgreSQL
 * เผยแพร่พยากรณ์ → ความต้องการซื้อวัตถุดิบ (ข้อกำหนดคุณภาพเฉพาะผู้ซื้อ) → ผู้ขายเสนอจากสินค้าที่ประกาศ + แจ้งค่าคุณภาพ →
 * ประเมินเทคนิคก่อนราคา → จัดสรร → ใบสั่งซื้อ · เชิญเฉพาะราย · ประมูลลดราคา (ขั้นต่ำการลด + ขยายเวลา) · ซื้อตรงจากประกาศ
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

test('ระบบจัดซื้อวัตถุดิบอาหารสัตว์ F2: เผยแพร่พยากรณ์ · ประเมินเทคนิค · เชิญเฉพาะราย · ประมูลลดราคา · ซื้อตรง', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `f2-${crypto.randomBytes(8).toString('hex')}`;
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
  const S1 = await org('FeedSupplier', 'ผู้นำเข้า 1');
  const S2 = await org('FeedSupplier', 'ผู้นำเข้า 2');
  const C = await org('Cooperative', 'สหกรณ์ข้าวโพด');
  const M = await org('Mill', 'โรงสี');
  const com = await call(B.tok, 'GET', '/ricetrade/commodities');
  const cid = (code) => com.find((c) => c.code === code).commodity_id;
  const loc = { warehouse_location: 'คลังท่าเรือแหลมฉบัง', province: 'ชลบุรี' };
  const L1 = await call(S1.tok, 'POST', '/ricetrade/supply', { ...loc, commodity_id: cid('FEED-SBM'), grade: 'โปรตีน 46%', available_qty: 1000, price_indication: 18500 }, 201);
  const L2 = await call(S2.tok, 'POST', '/ricetrade/supply', { ...loc, commodity_id: cid('FEED-SBM'), available_qty: 800 }, 201);
  const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', { name: 'โรงงานลพบุรี', address: '99 หมู่ 1 ต.โคกตูม อ.เมืองลพบุรี', province: 'ลพบุรี', contact_name: 'ฝ่ายจัดซื้อ', contact_phone: '0812345678' }, 201);
  const close = (rid) => db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [rid]);
  const offer = (o) => ({ price_basis: 'delivered', origin_address: 'คลังท่าเรือแหลมฉบัง', origin_province: 'ชลบุรี', ...o });
  let fc; let rid; let s2offer;

  await t.test('เผยแพร่พยากรณ์ → ความต้องการซื้อกากถั่วเหลือง (ข้อกำหนดคุณภาพเฉพาะผู้ซื้อ · ประเมินเทคนิค · เฉพาะผู้ขายวัตถุดิบอาหารสัตว์)', async () => {
    fc = await call(B.tok, 'POST', '/ricetrade/forecasts', { point_id: pt.point_id, commodity_id: cid('FEED-SBM'), grade: 'โปรตีน 46%', forecast_month: monthPlus(1), est_qty: 600, target_price: 18000 }, 201);
    const pub = { duration_minutes: 60, procurement_method: 'open', technical_eval: true, supplier_types: ['FeedSupplier'], allocation_method: 'score',
      quality_requirements: [{ key: 'PROTEIN', min: 46 }, { key: 'MOIST', max: 12.5 }], payment_terms: 'เครดิต 30 วัน' };
    assert.equal((await call(B.tok, 'POST', `/ricetrade/forecasts/${fc.forecast_id}/publish`, pub, 409)).error, 'forecast_not_approved');
    await call(B.tok, 'POST', `/ricetrade/forecasts/${fc.forecast_id}/approve`, {});
    assert.equal((await call(B.tok, 'POST', `/ricetrade/forecasts/${fc.forecast_id}/publish`, { ...pub, quality_requirements: [{ key: 'XX' }] }, 400)).error, 'invalid_quality_requirements');
    const r = await call(B.tok, 'POST', `/ricetrade/forecasts/${fc.forecast_id}/publish`, pub, 201);
    rid = r.round_id;
    assert.equal(Number(r.quantity), 600);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/forecasts/${fc.forecast_id}/publish`, pub, 409)).error, 'forecast_not_approved');
    const d = await call(B.tok, 'GET', `/ricetrade/rounds/${rid}`);
    assert.equal(d.commodity_code, 'FEED-SBM');
    assert.equal(d.product_form, null);
    assert.equal(d.forecast_id, fc.forecast_id);
    assert.deepEqual(d.quality_requirements.map((q) => [q.key, q.min, q.max, q.unit]), [['PROTEIN', 46, null, '%'], ['MOIST', null, 12.5, '%']]);
    assert.equal((await call(M.tok, 'GET', '/ricetrade/market')).some((x) => x.round_id === rid), false);
    assert.ok((await call(S1.tok, 'GET', '/ricetrade/market')).some((x) => x.round_id === rid));
  });

  await t.test('ผู้ขายเสนอจากสินค้าที่ประกาศ + แจ้งค่าคุณภาพ · ผู้ซื้อเห็นผลเทียบสเปกก่อนเห็นราคา', async () => {
    const lot = await call(C.tok, 'POST', '/ricetrade/lots', { product_form: 'milled', rice_type: 'white', warehouse_name: 'คลัง', warehouse_address: '1 หมู่ 1 ต.ทดสอบ', province: 'ร้อยเอ็ด', on_hand: 10 }, 201);
    assert.equal((await call(S1.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 18000, max_qty: 400, listing_id: L2.listing_id }), 400)).error, 'listing_not_found');
    assert.equal((await call(S1.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 18000, max_qty: 400, quality_declared: { XX: 1 } }), 400)).error, 'invalid_quality_declared');
    await call(C.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 18000, max_qty: 10, lot_id: lot.lot_id }), 403);
    await call(S1.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 18000, max_qty: 400, listing_id: L1.listing_id, quality_declared: { PROTEIN: 46.5, MOIST: 12 } }));
    s2offer = await call(S2.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 17500, max_qty: 600, listing_id: L2.listing_id, quality_declared: { PROTEIN: 45, MOIST: 12 } }));
    const d = await call(B.tok, 'GET', `/ricetrade/rounds/${rid}`);
    const o2 = d.offers.find((o) => o.offer_id === s2offer.offer_id);
    assert.equal(o2.unit_price, undefined);
    assert.deepEqual(o2.quality_check, { complete: true, outOfSpec: ['PROTEIN'] });
    assert.equal(o2.technical_status, 'pending');
  });

  await t.test('ประเมินเทคนิค: ไม่ผ่าน = ไม่จัดสรรแม้ราคาต่ำสุด · เปลี่ยนเป็นผ่าน = คำนวณผลจัดสรรใหม่ · ใบสั่งซื้อหักสินค้าที่ประกาศ', async () => {
    const d0 = await call(B.tok, 'GET', `/ricetrade/rounds/${rid}`);
    const o1 = d0.offers.find((o) => o.offer_id !== s2offer.offer_id);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/rounds/${rid}/offers/${s2offer.offer_id}/technical`, { result: 'fail' }, 400)).error, 'reason_required');
    await call(S1.tok, 'POST', `/ricetrade/rounds/${rid}/offers/${s2offer.offer_id}/technical`, { result: 'pass' }, 403);
    await call(B.tok, 'POST', `/ricetrade/rounds/${rid}/offers/${s2offer.offer_id}/technical`, { result: 'fail', note: 'โปรตีน 45% ต่ำกว่าข้อกำหนด 46%' });
    await call(B.tok, 'POST', `/ricetrade/rounds/${rid}/offers/${o1.offer_id}/technical`, { result: 'pass' });
    await close(rid);
    let d = await call(B.tok, 'GET', `/ricetrade/rounds/${rid}`);
    assert.equal(d.status, 'allocating');
    let prop = d.allocations.filter((a) => a.state === 'proposed');
    assert.deepEqual(prop.map((a) => [a.mill_name.startsWith('ผู้นำเข้า 1'), Number(a.quantity)]), [[true, 400]]);
    assert.equal((await call(B.tok, 'PUT', `/ricetrade/rounds/${rid}/allocation`, { lines: [{ offer_id: s2offer.offer_id, quantity: 100 }] }, 400)).errors[0].code, 'technical_failed');
    const re = await call(B.tok, 'POST', `/ricetrade/rounds/${rid}/offers/${s2offer.offer_id}/technical`, { result: 'pass', note: 'ผลแล็บยืนยันโปรตีน 46.2%' });
    assert.equal(re.reallocated.lines, 1);
    d = await call(B.tok, 'GET', `/ricetrade/rounds/${rid}`);
    prop = d.allocations.filter((a) => a.state === 'proposed');
    assert.deepEqual(prop.map((a) => [a.mill_name.startsWith('ผู้นำเข้า 2'), Number(a.quantity)]), [[true, 600]]);
    await call(B.tok, 'POST', `/ricetrade/rounds/${rid}/allocation/confirm`);
    const a2 = (await call(S2.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === rid);
    assert.equal(a2.commodity_name, 'กากถั่วเหลือง');
    await call(S2.tok, 'POST', `/ricetrade/allocations/${a2.allocation_id}/decision`, { accept: true });
    const l2 = (await call(S2.tok, 'GET', '/ricetrade/supply/mine')).find((l) => l.listing_id === L2.listing_id);
    assert.equal(Number(l2.available_tons), 200);
    const f = (await call(B.tok, 'GET', `/ricetrade/forecasts?year=${monthPlus(1).slice(0, 4)}`)).find((x) => x.forecast_id === fc.forecast_id);
    assert.equal(f.status, 'published');
    assert.equal(Number(f.published_tons), 600);
    assert.equal(Number(f.contracted_tons), 600);
    assert.equal(Number(f.delivered_tons), 0);
  });

  await t.test('เชิญเฉพาะราย: เฉพาะผู้ขายที่เชิญเห็นและเสนอได้', async () => {
    const req = { commodity_id: cid('FEED-CORN'), quantity: 300, delivery_from: day(1), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pt.point_id };
    assert.equal((await call(B.tok, 'POST', '/ricetrade/requirements', { ...req, procurement_method: 'invited' }, 400)).error, 'invited_suppliers_required');
    assert.equal((await call(B.tok, 'POST', '/ricetrade/requirements', { ...req, procurement_method: 'invited', invited_org_ids: [B.id] }, 400)).error, 'invalid_invited_supplier');
    const sup = await call(B.tok, 'GET', `/ricetrade/suppliers?commodity_id=${cid('FEED-SBM')}`);
    assert.ok(Number(sup.find((x) => x.org_id === S1.id).listed_tons) >= 1000);
    assert.ok(sup.every((x, i) => i === 0 || Number(sup[i - 1].listed_tons) >= Number(x.listed_tons)));
    const r = await call(B.tok, 'POST', '/ricetrade/requirements', { ...req, procurement_method: 'invited', invited_org_ids: [C.id], unit_code: 'kg', quantity: 300000 }, 201);
    assert.equal(Number(r.quantity), 300);
    assert.equal((await call(S1.tok, 'GET', '/ricetrade/market')).some((x) => x.round_id === r.round_id), false);
    assert.ok((await call(C.tok, 'GET', '/ricetrade/market')).some((x) => x.round_id === r.round_id));
    assert.equal((await call(S1.tok, 'PUT', `/ricetrade/rounds/${r.round_id}/offer`, offer({ unit_price: 9000, max_qty: 100 }), 403)).error, 'not_invited');
    await call(C.tok, 'PUT', `/ricetrade/rounds/${r.round_id}/offer`, offer({ unit_price: 9000, max_qty: 300, origin_address: 'ลานสหกรณ์ หมู่ 3', origin_province: 'นครสวรรค์' }));
    const d = await call(B.tok, 'GET', `/ricetrade/rounds/${r.round_id}`);
    assert.deepEqual(d.invited.map((x) => x.supplier_org_id), [C.id]);
    assert.equal(d.original_unit, 'kg');
  });

  await t.test('ประมูลลดราคา: ราคาส่งถึงเท่านั้น · ต้องลดอย่างน้อยขั้นต่ำ · เห็นราคาต่ำสุด/อันดับ · เสนอช่วงท้าย = ขยายเวลา', async () => {
    const req = { commodity_id: cid('FEED-CORN'), quantity: 200, delivery_from: day(1), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pt.point_id, procurement_method: 'reverse_auction' };
    assert.equal((await call(B.tok, 'POST', '/ricetrade/requirements', req, 400)).error, 'invalid_auction_decrement');
    const r = await call(B.tok, 'POST', '/ricetrade/requirements', { ...req, auction_min_decrement: 50, auction_extend_minutes: 5 }, 201);
    assert.equal((await call(S1.tok, 'PUT', `/ricetrade/rounds/${r.round_id}/offer`, offer({ price_basis: 'ex_mill', unit_price: 9000, max_qty: 200 }), 400)).error, 'auction_requires_delivered_price');
    await call(S1.tok, 'PUT', `/ricetrade/rounds/${r.round_id}/offer`, offer({ unit_price: 9000, max_qty: 200 }));
    await call(S2.tok, 'PUT', `/ricetrade/rounds/${r.round_id}/offer`, offer({ unit_price: 8900, max_qty: 200 }));
    let m = (await call(S1.tok, 'GET', '/ricetrade/market')).find((x) => x.round_id === r.round_id);
    assert.deepEqual([m.auction_best, m.auction_my_rank, m.auction_bidders], [8900, 2, 2]);
    const low = await call(S1.tok, 'PUT', `/ricetrade/rounds/${r.round_id}/offer`, offer({ unit_price: 8980, max_qty: 200 }), 409);
    assert.deepEqual([low.error, low.max_allowed], ['bid_not_lower', 8950]);
    await call(S1.tok, 'PUT', `/ricetrade/rounds/${r.round_id}/offer`, offer({ unit_price: 8800, max_qty: 200 }));
    m = (await call(S1.tok, 'GET', '/ricetrade/market')).find((x) => x.round_id === r.round_id);
    assert.equal(m.auction_my_rank, 1);
    const live = await call(B.tok, 'GET', `/ricetrade/rounds/${r.round_id}`);
    assert.deepEqual(live.offers.map((o) => Number(o.unit_price)).sort(), [8800, 8900]);
    assert.ok(live.offers.find((o) => Number(o.unit_price) === 8800).bid_count === 2);
    await db.query(`UPDATE procurement.sourcing_round SET closes_at = now() + interval '2 minutes' WHERE round_id = $1`, [r.round_id]);
    const ext = await call(S2.tok, 'PUT', `/ricetrade/rounds/${r.round_id}/offer`, offer({ unit_price: 8700, max_qty: 200 }));
    assert.equal(ext.extended, true);
    assert.ok(new Date(ext.closes_at).getTime() - Date.now() > 4.5 * 60e3);
  });

  await t.test('ซื้อตรงจากสินค้าที่ประกาศ → ผู้ขายยืนยัน → ใบสั่งซื้อ', async () => {
    const body = { listing_id: L1.listing_id, quantity: 100, unit_price: 18200, price_basis: 'delivered', receiving_point_id: pt.point_id, delivery_from: day(2), delivery_to: day(20), payment_terms: 'เครดิต 30 วัน' };
    assert.equal((await call(B.tok, 'POST', '/ricetrade/direct-purchases', { ...body, quantity: 5000 }, 409)).error, 'exceeds_listing');
    await call(S2.tok, 'POST', '/ricetrade/direct-purchases', body, 403);
    const r = await call(B.tok, 'POST', '/ricetrade/direct-purchases', body, 201);
    assert.equal(r.status, 'awaiting_mills');
    assert.equal((await call(S1.tok, 'PUT', `/ricetrade/rounds/${r.round_id}/offer`, offer({ unit_price: 1, max_qty: 1 }), 409)).error, 'direct_purchase_no_offers');
    const a = (await call(S1.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === r.round_id);
    assert.equal(a.state, 'pending_mill');
    assert.equal(a.procurement_method, 'direct');
    await call(S1.tok, 'POST', `/ricetrade/allocations/${a.allocation_id}/decision`, { accept: true });
    const done = await call(B.tok, 'GET', `/ricetrade/rounds/${r.round_id}`);
    assert.equal(done.status, 'completed');
    assert.ok(done.allocations[0].po_number);
    assert.equal(Number((await call(S1.tok, 'GET', '/ricetrade/supply/mine')).find((l) => l.listing_id === L1.listing_id).available_tons), 900);
  });

  await t.test('ภาพรวมทั้งประเทศ: พยากรณ์ / ประกาศซื้อ / ทำสัญญา / ส่งมอบ แยกกัน', async () => {
    const d = await call(ADMIN, 'GET', `/admin/feed-demand?year=${day(1).slice(0, 4)}`);
    const sbm = d.by_commodity.find((x) => x.commodity_code === 'FEED-SBM');
    assert.ok(Number(sbm.contracted_tons) >= 100);
    assert.ok('published_tons' in sbm && 'delivered_tons' in sbm);
  });
});
