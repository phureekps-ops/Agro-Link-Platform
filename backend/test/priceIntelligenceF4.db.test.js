/*
 * End-to-end: ระบบจัดซื้อ F4 ข้อมูลราคาตลาด (grant_price_intelligence_f4.sql) — real HTTP API + real PostgreSQL
 * สมาชิก KYB เห็นค่าสรุปเมื่อแหล่ง ≥ 3 (ซื้อขายสำเร็จ: ผู้ขาย ≥ 3 และผู้ซื้อ ≥ 3) · ราคาชี้นำ · ซื้อขายสำเร็จ (ส่งถึง + สุทธิหลังหักคุณภาพ) ·
 * ราคาเป้าหมายผู้ซื้อ · ราคาเสนอขายเฉพาะรอบที่ปิดรับ · แนวโน้ม · ภาพรวม · ราคาอ้างอิงภายนอก · Control Tower รายสินค้า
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

test('ระบบจัดซื้อ F4: ข้อมูลราคาตลาด · เปิดเผยเมื่อแหล่ง ≥ 3 · ส่งถึง/หน้าแหล่ง · หลังหักคุณภาพ · ราคาอ้างอิง · Control Tower รายสินค้า', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `f4-${crypto.randomBytes(8).toString('hex')}`;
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
  const B1 = await org('Buyer', 'ผู้ซื้อ 1');
  const B2 = await org('Buyer', 'ผู้ซื้อ 2');
  const B3 = await org('Buyer', 'ผู้ซื้อ 3');
  const S1 = await org('FeedSupplier', 'ผู้ขาย 1');
  const S2 = await org('FeedSupplier', 'ผู้ขาย 2');
  const S3 = await org('FeedSupplier', 'ผู้ขาย 3');
  const LN = await org('Lender', 'ธนาคาร');
  const NK = { id: crypto.randomUUID() };
  await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, 'Buyer', $2, $3, 'Pending', 'TH-40')`,
    [NK.id, `ยังไม่ผ่าน KYB ${tag}`, `N${Date.now()}`.slice(0, 20)]);
  await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [NK.id]);
  NK.tok = jwt.sign({ subjectType: 'organization', subjectId: NK.id }, JWT_SECRET);
  const code = `FEED-PI${tag.toUpperCase()}`;
  const com = await call(ADMIN, 'POST', '/admin/commodities', { code, name_th: `ข้าวโพดทดสอบราคา ${tag}`, domain: 'feed', category: 'energy' }, 201);
  const cid = com.commodity_id;
  const pts = {};
  for (const b of [B1, B2, B3]) {
    // eslint-disable-next-line no-await-in-loop
    pts[b.id] = (await call(b.tok, 'POST', '/ricetrade/receiving-points', { name: 'โรงงาน', address: '1 หมู่ 1 ต.โคกตูม อ.เมือง', province: 'ลพบุรี', contact_name: 'จัดซื้อ', contact_phone: '0812345678' }, 201)).point_id;
  }
  const listing = (s, price) => call(s.tok, 'POST', '/ricetrade/supply', { warehouse_location: 'ไซโลนครสวรรค์', province: 'นครสวรรค์', commodity_id: cid, available_qty: 100, price_indication: price }, 201);
  const P = (tok, q = '') => call(tok, 'GET', `/ricetrade/prices?commodity_id=${cid}${q}`);
  const L = {};

  await t.test('สมาชิกต้องผ่าน KYB · แหล่งไม่ถึง 3 = ซ่อน (ทีมงานเห็นพร้อมจำนวนแหล่ง)', async () => {
    assert.equal((await call(NK.tok, 'GET', `/ricetrade/prices?commodity_id=${cid}`, undefined, 403)).error, 'kyb_not_verified');
    L[S1.id] = await listing(S1, 9000);
    L[S2.id] = await listing(S2, 9200);
    let p = await P(LN.tok);
    assert.deepEqual(p.summary.listing.ex_source, { suppressed: true });
    assert.equal(p.min_sources, 3);
    const a = await call(ADMIN, 'GET', `/admin/price-intelligence?commodity_id=${cid}`);
    assert.deepEqual([a.summary.listing.ex_source.sellers, a.summary.listing.ex_source.below_threshold, a.summary.listing.ex_source.avg], [2, true, 9100]);
    L[S3.id] = await listing(S3, 9400);
    p = await P(LN.tok);
    const x = p.summary.listing.ex_source;
    assert.deepEqual([x.suppressed, x.avg, x.median, x.p25, x.p75, x.sellers, x.min], [false, 9200, 9200, 9100, 9300, undefined, undefined]);
    assert.deepEqual(p.provinces, ['นครสวรรค์']);
  });

  let a1;
  await t.test('ราคาซื้อขายสำเร็จ: ต้องมีผู้ขาย ≥ 3 และผู้ซื้อ ≥ 3 · ราคาสุทธิหลังหักคุณภาพ', async () => {
    const buy = async (b, s, price) => {
      const r = await call(b.tok, 'POST', '/ricetrade/direct-purchases', { listing_id: L[s.id].listing_id, quantity: 10, unit_price: price, price_basis: 'delivered',
        receiving_point_id: pts[b.id], delivery_from: day(0), delivery_to: day(20) }, 201);
      const a = (await call(s.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === r.round_id);
      await call(s.tok, 'POST', `/ricetrade/allocations/${a.allocation_id}/decision`, { accept: true });
      return a;
    };
    a1 = await buy(B1, S1, 9100);
    await buy(B2, S2, 9300);
    assert.deepEqual((await P(B1.tok)).summary.traded.delivered, { suppressed: true });
    await buy(B3, S3, 9500);
    const dl = await call(S1.tok, 'POST', `/ricetrade/allocations/${a1.allocation_id}/deliveries`, { delivered_on: day(0), quantity: 10 }, 201);
    await call(B1.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/decision`, { decision: 'conditional', received_by: 'ผู้รับ ทดสอบ', deduction_percent: 2, note: 'ความชื้นเกิน' });
    await call(S1.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/conditional-response`, { accept: true });
    const t0 = (await P(S2.tok)).summary.traded.delivered;
    assert.deepEqual([t0.suppressed, t0.avg, t0.median, t0.qty, t0.net_avg], [false, 9300, 9300, 30, 9239.33]);
    assert.equal((await P(S2.tok, '&province=ลพบุรี')).summary.traded.delivered.avg, 9300);
    assert.equal((await P(S2.tok, '&province=ชลบุรี')).summary.traded.delivered, null);
  });

  await t.test('ราคาเสนอซื้อ (เป้าหมายผู้ซื้อ) และราคาเสนอขาย (เฉพาะรอบที่ปิดรับแล้ว)', async () => {
    let rid;
    for (const [b, target] of [[B1, 9000], [B2, 9100], [B3, 9200]]) {
      // eslint-disable-next-line no-await-in-loop
      const r = await call(b.tok, 'POST', '/ricetrade/requirements', { commodity_id: cid, quantity: 100, target_price: target, delivery_from: day(0), delivery_to: day(30),
        duration_minutes: 60, receiving_point_id: pts[b.id] }, 201);
      if (!rid) rid = r.round_id;
    }
    assert.equal((await P(S1.tok)).summary.bid.delivered.avg, 9100);
    const off = { price_basis: 'delivered', origin_address: 'ไซโลนครสวรรค์', origin_province: 'นครสวรรค์', max_qty: 100 };
    await call(S1.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, { ...off, unit_price: 9050 });
    await call(S2.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, { ...off, unit_price: 9150 });
    await call(S3.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, { ...off, unit_price: 9250 });
    assert.equal((await P(S1.tok)).summary.offer.delivered, null); // ยังเปิดรับ = ไม่นับ
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [rid]);
    await call(B1.tok, 'GET', `/ricetrade/rounds/${rid}`);
    const o = (await P(S1.tok)).summary.offer.delivered;
    assert.deepEqual([o.suppressed, o.avg, o.median], [false, 9150, 9150]);
  });

  await t.test('แนวโน้มรายเดือน · ภาพรวมทุกสินค้า', async () => {
    const p = await P(B2.tok, '&months=6');
    assert.equal(p.trend.length, 6);
    const cur = p.trend[p.trend.length - 1];
    assert.equal(cur.traded.delivered.avg, 9300);
    assert.equal(p.trend[0].traded, undefined);
    const ov = await call(B2.tok, 'GET', '/ricetrade/prices/overview?days=90');
    const c = ov.commodities.find((x) => x.commodity_id === cid);
    assert.equal(c.cur.traded_delivered.avg, 9300);
    assert.deepEqual(c.cur.listing_ex_source.suppressed, false);
  });

  await t.test('ราคาอ้างอิงภายนอก (ทีมงานบันทึกพร้อมแหล่งที่มา) · Control Tower รายสินค้า', async () => {
    const ref = { commodity_id: cid, price_type: 'import', delivery_terms: 'cif', unit_price: 9800, original_currency: 'USD', original_price: 275, original_unit: 'USD/ตัน', price_date: day(-1), source: 'สมาคมผู้ผลิตอาหารสัตว์ไทย' };
    assert.equal((await call(ADMIN, 'POST', '/admin/price-references', { ...ref, source: '' }, 400)).error, 'source_required');
    assert.equal((await call(ADMIN, 'POST', '/admin/price-references', { ...ref, original_price: null }, 400)).error, 'invalid_original_price');
    await call(B1.tok, 'POST', '/admin/price-references', ref, 403);
    const r = await call(ADMIN, 'POST', '/admin/price-references', ref, 201);
    const p = await P(LN.tok);
    assert.deepEqual(p.references.map((x) => [x.unit_price, x.source]), [[9800, 'สมาคมผู้ผลิตอาหารสัตว์ไทย']]);
    await call(ADMIN, 'POST', `/admin/price-references/${r.ref_id}/delete`);
    assert.equal((await P(LN.tok)).references.length, 0);
    const tw = await call(ADMIN, 'GET', '/admin/commodity-tower?days=30');
    const x = tw.commodities.find((y) => y.commodity_id === cid);
    assert.deepEqual([Number(x.contracted_tons), Number(x.contracted_value), Number(x.avg_delivered_price), Number(x.delivered_tons), Number(x.conditional_tons), x.open_rounds >= 2, x.buyers],
      [30, 279000, 9300, 10, 10, true, 3]);
  });
});
