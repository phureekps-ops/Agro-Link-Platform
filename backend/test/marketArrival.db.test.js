/*
 * End-to-end: ประกาศของเข้าวันนี้ (lib/marketArrival.js) — real HTTP API + real PostgreSQL
 * หลายชนิดในครั้งเดียว · ผิดรายการเดียวไม่บันทึกเลย · กดซ้ำไม่เพิ่มยอด · ขั้นราคาขยับตาม · สิทธิ์พนักงาน · ประกาศตู้ในธุรกรรมเดียว
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('ประกาศของเข้าวันนี้', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows;
  const SECRET = `ar-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', RATE_LIMIT_DISABLED: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await q(`DELETE FROM market.switch WHERE category_code LIKE 'fresh_%'`); await q(`UPDATE market.qc_profile SET active = false WHERE category_code = 'fresh_fruit'`); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  const call = async (tok, method, p, body, expect = 200) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: body === undefined ? undefined : JSON.stringify(body) }); const x = await r.json().catch(() => null); assert.equal(r.status, expect, `${method} ${p} → ${r.status} ${JSON.stringify(x)}`); return x; };
  const ADMIN = jwt.sign({ subjectType: 'platform' }, SECRET); const org = (id) => jwt.sign({ subjectType: 'organization', subjectId: id }, SECRET);
  const mkOrg = async (type, name) => { const id = crypto.randomUUID(); await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-13')`, [id, type, `${name} ${tag}`, String(crypto.randomInt(1e12, 9e12))]); await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]); await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]); return id; };
  await q(`DELETE FROM market.switch WHERE category_code LIKE 'fresh_%'`); await call(ADMIN, 'PUT', '/admin/market/switches', { category_code: 'fresh_fruit', enabled: true });
  const SHOP = await mkOrg('InputSupplier', 'ผลไม้'); const RIVAL = await mkOrg('InputSupplier', 'คู่แข่ง'); const BUY = await mkOrg('Buyer', 'ผู้ซื้อ'); const A = org(SHOP); const R = org(RIVAL); const B = org(BUY); const D = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
  const s = (tok, m, u, b, e) => call(tok, m, `/market-seller${u}`, b, e || (m === 'POST' ? 201 : 200)); const branch = (n) => ({ branch_code: n, name: `แผง ${n}`, address: 'ตลาดไท', province_code: 'TH-13', lat: 14.08, lng: 100.62, contact_name: 'เฮีย', contact_phone: '0812345678', service_provinces: ['TH-40'] });
  const b1 = (await s(A, 'POST', '/branches', branch('A1'))).branch_id; const bR = (await s(R, 'POST', '/branches', branch('R1'))).branch_id;
  const mk = async (tok, br, sku, tiers, active = true) => { const p = (await s(tok, 'POST', '/products', { category_code: 'fresh_fruit', sku: `${sku}-${tag}`.toUpperCase(), name: `${sku} ${tag}`, unit: 'ลัง', weight_kg: 10, spec: { kind: sku, origin: 'นำเข้า', net_kg: 9 }, branch_ids: [].concat(br) })).product_id; if (tiers) await s(tok, 'POST', `/products/${p}/prices`, { tiers }); if (active) await s(tok, 'POST', `/products/${p}/status`, { status: 'active' }, 200); return p; };
  const orange = await mk(A, b1, 'orange', [{ min_qty: 1, unit_price: 540 }, { min_qty: 50, unit_price: 513 }]); const grape = await mk(A, b1, 'grape', null); const draft = await mk(A, b1, 'draft', [{ min_qty: 1, unit_price: 100 }], false); const theirs = await mk(R, bR, 'theirs', [{ min_qty: 1, unit_price: 9 }]);
  const sheet = (tok = A, br = b1) => s(tok, 'GET', `/arrivals?branch_id=${br}`); let n = 0; const rid = () => { n += 1; return `ar-${tag}-${n}`; }; const post = (lines, o = {}, e = 201, tok = A) => s(tok, 'POST', '/arrivals', { branch_id: b1, request_id: rid(), lines, ...o }, e); const price = async (p, qty) => (await s(A, 'POST', '/price-check', { product_id: p, branch_id: b1, qty }, 200)).price;
  const item = async (p, br = b1) => (await sheet(A, br)).products.find((z) => z.product_id === p);

  await t.test('หลายชนิดในครั้งเดียว: ล็อตออกเอง ยอดเพิ่ม ขั้นราคาขยับตาม ร่างไม่ขึ้นขายพร้อมเหตุผล และผู้ซื้อเห็นทันที', async () => {
    const v = await sheet(); assert.equal(v.products.length, 3); assert.deepEqual(v.today, []); assert.equal(v.last_tail, null); assert.equal(v.products.find((z) => z.product_id === orange).price.tiers[0].unit_price, 540);
    const body = { origin: 'จีน (คุนหมิง)', request_id: rid(), lines: [{ product_id: orange, qty: '300', unit_price: '520', expires_on: D(20) }, { product_id: grape, qty: 40, unit_price: 890, expires_on: D(10) }, { product_id: draft, qty: 5, expires_on: D(5) }] };
    const r = await post(body.lines, body); const by = Object.fromEntries(r.items.map((i) => [i.product_id, i])); assert.equal(by[orange].available, 300); assert.deepEqual(by[orange].blockers, []); assert.match(by[orange].lot_no, /^R\d{6}-1$/); assert.equal(by[grape].price, 'active'); assert.deepEqual(by[draft].blockers, ['product_draft']); assert.equal(by[draft].price, null);
    assert.equal((await price(orange, 1)).unit_price, 520); assert.equal((await price(orange, 60)).unit_price, 493, 'ขั้น 50 ลังลดลง 20 บาทเท่ากัน'); assert.equal((await price(grape, 1)).unit_price, 890);
    const again = await post(body.lines, body); assert.equal(again.repeat, true); assert.equal((await item(orange)).available, 300, 'กดซ้ำไม่เพิ่มยอด');
    const w = await sheet(); assert.equal(w.today.length, 3); assert.deepEqual(w.origins, ['จีน (คุนหมิง)']); assert.equal(w.products.find((z) => z.product_id === orange).shelf_days, 20);
    const shop = await call(B, 'GET', `/market/catalog?q=${encodeURIComponent(`orange ${tag}`)}`); assert.ok(JSON.stringify(shop).includes(orange));
    const r2 = await post([{ product_id: orange, qty: 10, unit_price: 520, expires_on: D(8) }]); assert.match(r2.items[0].lot_no, /-2$/, 'วันเดียวกันคนละวันหมดอายุแยกล็อต'); assert.equal(r2.items[0].price, null, 'ราคาเท่าเดิมไม่ตั้งใหม่'); assert.equal(r2.items[0].available, 310);
  });

  await t.test('ผิดรายการเดียว = ไม่บันทึกเลย และบอกว่ารายการไหน · ของร้านอื่นใช้ไม่ได้', async () => {
    const good = { product_id: orange, qty: 1, expires_on: D(5) }; const field = async (l, e = 400) => (await post([good, l], {}, e)).field;
    assert.equal(await field({ product_id: grape, qty: 0, expires_on: D(5) }), 'lines.2.qty'); assert.equal(await field({ product_id: grape, qty: 5 }), 'lines.2.expires_on'); assert.equal(await field({ product_id: grape, qty: 5, expires_on: D(-1) }), 'lines.2.expires_on'); assert.equal(await field({ product_id: theirs, qty: 5, expires_on: D(5) }), 'lines.2.product_id'); assert.equal(await field(good), 'lines.2.product_id'); assert.equal(await field({ product_id: grape, qty: 5, expires_on: D(5), unit_price: '-3' }), 'lines.2.unit_price');
    assert.equal((await item(orange)).available, 310); const low = await post([{ ...good, unit_price: 20 }], {}, 400); assert.equal(low.reason, 'tiers', 'ส่วนลดขั้นถัดไปทำให้ราคาติดลบ'); assert.equal((await item(orange)).available, 310); assert.equal((await price(orange, 1)).unit_price, 520);
    await post([good], { request_id: undefined }, 400); await post([], {}, 400); await s(R, 'POST', '/arrivals', { branch_id: b1, request_id: rid(), lines: [good] }, 404); await s(R, 'GET', `/arrivals?branch_id=${b1}`, undefined, 404); await call(B, 'GET', `/market-seller/arrivals?branch_id=${b1}`, undefined, 403);
    const lot = await post([{ ...good, lot_no: 'MY-1' }]); assert.equal(lot.items[0].lot_no, 'MY-1'); const differ = await post([{ ...good, lot_no: 'MY-1', expires_on: D(6) }], {}, 400); assert.equal(differ.reason, 'lot_dates_differ');
  });

  await t.test('พนักงาน: สต๊อกประกาศจำนวนได้ เปลี่ยนราคาไม่ได้ · ผู้จัดการเสนอราคารอเจ้าของ · ดูอย่างเดียวประกาศไม่ได้', async () => {
    const staff = async (role) => jwt.sign({ subjectType: 'organization_member', subjectId: (await s(A, 'POST', '/team', { full_name: 'พนักงาน ทดสอบ', national_id: String(crypto.randomInt(1e12, 9e12)), role_code: role, branch_ids: [b1] })).member_id }, SECRET); const st = await staff('market.stock'); const mg = await staff('market.manager'); const vw = await staff('market.viewer'); const l = { product_id: grape, qty: 5, expires_on: D(9) };
    assert.equal((await post([l], {}, 201, st)).items[0].available, 45); await post([{ ...l, unit_price: 800 }], {}, 403, st); await post([l], {}, 403, vw); assert.equal((await sheet(vw)).products.length, 3);
    const r = await post([{ ...l, unit_price: 850 }], {}, 201, mg); assert.equal(r.items[0].price, 'proposed'); assert.equal(r.items[0].available, 50); assert.equal((await price(grape, 1)).unit_price, 890, 'ราคาเดิมใช้ต่อจนเจ้าของอนุมัติ'); assert.equal((await s(A, 'GET', '/prices/pending')).prices.length, 1);
  });

  await t.test('หลายสาขา: ราคาใหม่มีผลเฉพาะสาขาที่ประกาศ · หมวดที่ต้องตรวจก่อนขายถูกกักไว้และบอกเหตุผล', async () => {
    const b2 = (await s(A, 'POST', '/branches', branch('A2'))).branch_id; const kiwi = await mk(A, [b1, b2], 'kiwi', [{ min_qty: 1, unit_price: 300 }]); await post([{ product_id: kiwi, qty: 5, unit_price: 280, expires_on: D(9) }]); assert.equal((await price(kiwi, 1)).unit_price, 280); assert.equal((await item(kiwi, b2)).price.tiers[0].unit_price, 300);
    await q(`INSERT INTO market.qc_profile (category_code, revision, checks, before_sale, created_by) SELECT 'fresh_fruit', COALESCE(max(revision), 0) + 1, '[]', true, 'arrival-test' FROM market.qc_profile WHERE category_code = 'fresh_fruit'`); const r = await post([{ product_id: kiwi, qty: 7, expires_on: D(9) }]); assert.equal(r.items[0].held, true); assert.equal(r.items[0].available, 5); await q(`UPDATE market.qc_profile SET active = false WHERE category_code = 'fresh_fruit'`);
  });

  await t.test('ของในตู้: สร้างและประกาศในธุรกรรมเดียว ประกาศไม่ผ่าน = ไม่เหลือร่าง · จำจุดจอดไว้ครั้งหน้า', async () => {
    const place = { name: 'ลาน 5', address: 'ตลาดไท', province: 'ปทุมธานี', lat: 14.08, lng: 100.62, contact_name: 'หัวหน้าลาน', contact_phone: '0844444444' }; const tail = (lines, o = {}, e = 201) => s(A, 'POST', '/tails', { publish: true, branch_id: b1, title: 'ส้มจากคุนหมิง', container_no: 'TEMU1', origin: 'คุนหมิง', eta: `${D(3)}T06:00`, place, temp_min_c: 2, temp_max_c: 8, lines, ...o }, e); const count = async () => Number((await q('SELECT count(*) AS n FROM market.tail WHERE org_id = $1', [SHOP]))[0].n);
    const no = await tail([{ product_id: draft, declared_qty: 5, unit_price: 100 }], {}, 409); assert.equal(no.error, 'tail_blocked'); assert.equal(await count(), 0); const before = (await item(orange)).available;
    const v = await tail([{ product_id: orange, declared_qty: 1000, unit_price: 500 }]); assert.equal(v.status, 'open'); assert.equal((await item(orange)).available, before, 'ของในตู้ไม่นับเป็นของหน้าแผง'); const l = (await sheet()).last_tail; assert.equal(l.place.name, 'ลาน 5'); assert.equal(l.temp_max_c, 8); assert.ok(!(await sheet()).today.some((z) => z.qty === 1000)); assert.equal((await tail([{ product_id: orange, declared_qty: 5, unit_price: 500 }], { publish: undefined, container_no: 'TEMU2' })).status, 'draft');
    assert.ok(!/TypeError|unhandled/i.test(log), log.slice(-800));
  });
});
