/*
 * End-to-end: แผงวันนี้ (lib/stallToday.js) วันเชือด โรงเชือด และหน่วย "ตัว" ของไก่สด (db/grant_market_meat_ck1.sql) — real HTTP API + real PostgreSQL
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง · ยังไม่รัน SQL = แผงวันนี้ใช้ได้ ส่วนโรงเชือดและหน่วยตัวปิดไว้
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('แผงวันนี้', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows; const has = (await q(`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'market' AND table_name = 'lot' AND column_name = 'made_at') AS ok`))[0].ok;
  const SECRET = `st-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex'); const files = fs.mkdtempSync(path.join(os.tmpdir(), 'om-'));
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', RATE_LIMIT_DISABLED: 'true', STORAGE_ROOT: files }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await q(`DELETE FROM market.switch WHERE category_code LIKE 'fresh_%'`); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  const B0 = `http://127.0.0.1:${port}`; const call = async (tok, method, p, body, expect = 200) => { const r = await fetch(`${B0}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: body === undefined ? undefined : JSON.stringify(body) }); const x = await r.json().catch(() => null); assert.equal(r.status, expect, `${method} ${p} → ${r.status} ${JSON.stringify(x)}`); return x; };
  const ADMIN = jwt.sign({ subjectType: 'platform' }, SECRET); const org = (id) => jwt.sign({ subjectType: 'organization', subjectId: id }, SECRET);
  const mkOrg = async (type, name) => { const id = crypto.randomUUID(); await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-13')`, [id, type, `${name} ${tag}`, String(crypto.randomInt(1e12, 9e12))]); await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]); await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]); return id; };
  await q(`DELETE FROM market.switch WHERE category_code LIKE 'fresh_%'`); await call(ADMIN, 'PUT', '/admin/market/switches', { category_code: 'fresh_chicken', enabled: true });
  const SHOP = await mkOrg('MeatSupplier', 'แผงไก่'); await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'InputSupplier', 'Verified') ON CONFLICT DO NOTHING`, [SHOP]); const A = org(SHOP); const R = org(await mkOrg('InputSupplier', 'ร้านปุ๋ย')); const B = org(await mkOrg('Buyer', 'ร้านข้าวมันไก่'));
  const D = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10); const s = (tok, m, u, b, e) => call(tok, m, `/market-seller${u}`, b, e || (m === 'POST' ? 201 : 200)); const today = (tok = A) => s(tok, 'GET', '/today');
  const branch = async (code) => (await s(A, 'POST', '/branches', { branch_code: code, name: `แผง ${code}`, address: 'ตลาดไท', province_code: 'TH-13', lat: 14.08, lng: 100.62, contact_name: 'เจ๊', contact_phone: '0812345678', service_provinces: ['TH-13'] })).branch_id;

  await t.test('ร้านใหม่: สมัครเป็นร้านเนื้อสัตว์เห็นแผงว่าง ร้านปุ๋ยไม่เห็น', async () => {
    const d = await today(); assert.deepEqual([d.show, d.food, d.fresh, d.stock, d.counts.confirm], [true, true, false, [], 0]); const { kinds, name, ...off } = await today(R); assert.ok(Array.isArray(kinds) && name); assert.deepEqual(off, { show: false, food: false, fresh: false, meat: false, start: null, plant: false, importer: false, cold: false, kind_open: (await q(`SELECT to_regclass('market.shop_profile') IS NOT NULL AS ok`))[0].ok, ask_kind: false }); assert.equal((await s(A, 'GET', '/me')).shop.food, true);
  });
  const b1 = await branch('A1'); const b2 = await branch('A2'); let n = 0;
  const mk = async (sku, name, part, unit, kg, price, br = [b1]) => { const p = (await s(A, 'POST', '/products', { category_code: 'fresh_chicken', sku: `${sku}-${tag}`.toUpperCase(), name, unit, weight_kg: kg, temp_min_c: 0, temp_max_c: 4, spec: { part, state: 'สด', net_kg: kg }, branch_ids: br })).product_id; await s(A, 'POST', `/products/${p}/prices`, { tiers: [{ min_qty: 1, unit_price: price }] }); await s(A, 'POST', `/products/${p}/status`, { status: 'active' }, 200); return p; };
  const breast = await mk('br', 'อกไก่', 'อก', 'กก.', 1, 95); const wing = await mk('wg', 'ปีกไก่', 'ปีก', 'กก.', 1, 88); const offal = await mk('of', 'เครื่องใน', 'เครื่องใน', 'กก.', 1, 40, [b2]);
  const arrive = (lines, o = {}, e = 201) => { n += 1; return s(A, 'POST', '/arrivals', { branch_id: b1, request_id: `st-${tag}-${n}`, lines, ...o }, e); }; const row = (d, p) => d.stock.find((z) => z.product_id === p);
  const buy = async (lines, br = b1) => { const k = await call(B, 'POST', '/market/quotes', { lines: lines.map(([p, qty]) => ({ product_id: p, branch_id: br, qty })), modes: { [br]: 'pickup' } }, 201); return (await call(B, 'POST', '/market/orders', { quote_id: k.quote_id }, 201)).sales[0].sale_id; };

  await t.test('ของบนแผง: เข้าวันนี้ ใกล้หมดอายุ หมด และหมดอายุค้าง', async () => {
    await arrive([{ product_id: breast, qty: 50, expires_on: D(1) }, { product_id: wing, qty: 30, expires_on: D(3) }]); let d = await today(); assert.deepEqual([row(d, breast).state, row(d, breast).soon, row(d, breast).expires_on, row(d, wing).state, row(d, wing).came, row(d, offal).state], ['soon', 50, D(1), 'ok', 30, 'out']); assert.equal(d.meat, true); assert.equal(d.branches, 2);
    await q(`UPDATE market.lot SET expires_on = $2 WHERE product_id = $1`, [wing, D(-1)]); d = await today(); assert.deepEqual([row(d, wing).state, row(d, wing).expired, row(d, wing).available], ['expired', 30, 0]); await q(`UPDATE market.lot SET expires_on = $2 WHERE product_id = $1`, [wing, D(3)]);
    await s(A, 'PUT', `/products/${wing}/branches`, { branches: [{ branch_id: b1, selling: true, min_qty: 1, step_qty: 1, low_stock: 30 }] }); assert.equal(row(await today(), wing).state, 'low');
  });

  let sale;
  await t.test('ออเดอร์: ใหม่ → ต้องเตรียม → ส่งแล้วรอรับ · รวมของที่ต้องเตรียมตามชนิด · นัดวันหลังแยกไว้', async () => {
    sale = await buy([[breast, 5], [wing, 2]]); const two = await buy([[breast, 3]]); let d = await today(); assert.deepEqual([d.counts.confirm, d.counts.prepare, d.items.length, d.orders[0].step, d.sold.orders, d.sold.amount], [2, 0, 0, 'confirm', 2, 5 * 95 + 2 * 88 + 3 * 95]); assert.equal(row(d, breast).ordered, 8);
    for (const id of [sale, two]) await s(A, 'POST', `/orders/${id}/confirm`, {}, 200); d = await today(); // eslint-disable-line no-await-in-loop
    if (d.counts.pay) { await q(`UPDATE market.sale SET pay_when = 'after' WHERE sale_id = ANY($1::uuid[])`, [[sale, two]]); d = await today(); }
    assert.deepEqual([d.counts.confirm, d.counts.prepare], [0, 2]); assert.deepEqual(d.items.map((i) => [i.product_id, i.qty, i.orders]), [[breast, 8, 2], [wing, 2, 1]]);
    await q(`UPDATE market.sale SET deliver_date = $2 WHERE sale_id = $1`, [two, D(1)]); d = await today(); assert.deepEqual([d.counts.prepare, d.counts.later, d.items.find((i) => i.product_id === breast).qty], [1, 1, 5]);
    await q('UPDATE market.sale_line SET moving_qty = qty WHERE sale_id = $1', [sale]); d = await today(); assert.deepEqual([d.counts.prepare, d.counts.moving, d.items], [0, 1, []]); await q('UPDATE market.sale_line SET moving_qty = 0 WHERE sale_id = $1', [sale]);
  });

  await t.test('พนักงานเห็นเฉพาะสาขาของตน', async () => {
    const m = await s(A, 'POST', '/team', { full_name: 'พนักงาน สาขาสอง', national_id: String(crypto.randomInt(1e12, 9e12)), role_code: 'market.stock', branch_ids: [b2] }); const d = await today(jwt.sign({ subjectType: 'organization_member', subjectId: m.member_id }, SECRET)); assert.deepEqual([d.stock.map((z) => z.product_id), d.counts.prepare + d.counts.later, d.sold.orders], [[offal], 0, 0]);
  });

  await t.test('วันเชือดและโรงเชือด: ผู้ซื้อเห็นพร้อมอุณหภูมิ ติดไปกับคำสั่งซื้อ · วันเชือดอนาคตหรือหลังหมดอายุไม่ได้', async () => {
    assert.equal((await arrive([{ product_id: wing, qty: 1, expires_on: D(3), made_on: D(1) }], {}, 400)).field, 'lines.1.made_on'); assert.equal((await arrive([{ product_id: wing, qty: 1, expires_on: D(0), made_on: 'x' }], {}, 400)).field, 'lines.1.made_on');
    await q('UPDATE market.lot SET on_hand = reserved WHERE product_id = $1', [wing]); await arrive([{ product_id: wing, qty: 20, expires_on: D(3), made_on: D(0), made_at: 'โรงเชือดลพบุรี', size_no: 'ชิ้นใหญ่' }]); const v = await call(B, 'GET', `/market/catalog/${wing}/${b1}`); assert.deepEqual([v.made_on, v.made_at, v.temp_min_c, v.temp_max_c, v.size_no], [D(0), has ? 'โรงเชือดลพบุรี' : null, 0, 4, 'ชิ้นใหญ่']);
    const id = await buy([[wing, 1]]); const spec = (await q('SELECT spec FROM market.sale_line WHERE sale_id = $1', [id]))[0].spec.map((z) => z.label); assert.ok(spec.includes('วันเชือด')); assert.equal(spec.includes('โรงเชือด'), has);
    const sheet = await s(A, 'GET', `/arrivals?branch_id=${b1}`); assert.deepEqual([sheet.meat_open, sheet.houses], [has, has ? ['โรงเชือดลพบุรี'] : []]); assert.equal(sheet.products.find((z) => z.product_id === wing).made_at, null, 'ต้องแจ้งใหม่ทุกรอบ');
  });

  await t.test('ขายเป็นตัว: มีหน่วยตัวเมื่อรัน SQL แล้ว · สินค้าเดิมใช้แบบฟอร์มรุ่นใหม่โดยไม่ต้องกรอกเพิ่ม', async () => {
    if (!has) { assert.deepEqual((await s(A, 'POST', '/products', { category_code: 'fresh_chicken', sku: `HD-${tag}`.toUpperCase(), name: 'ไก่ทั้งตัว', unit: 'ตัว', weight_kg: 1.9, spec: { part: 'ทั้งตัว', state: 'สด', net_kg: 1.9 }, branch_ids: [b1] }, 400)).field, 'unit'); return; }
    const head = await mk('hd', 'ไก่ทั้งตัว', 'ทั้งตัว', 'ตัว', 1.9, 150); await arrive([{ product_id: head, qty: 40, expires_on: D(2), made_on: D(0), net_kg: 2 }]); const v = await call(B, 'GET', `/market/catalog/${head}/${b1}`); assert.deepEqual([v.unit, v.net_kg, v.available], ['ตัว', 2, 40]);
    assert.deepEqual(await q(`SELECT count(*)::int AS n FROM market.product p JOIN market.category_schema s USING (schema_id) WHERE p.category_code = 'fresh_chicken' AND s.status <> 'published'`), [{ n: 0 }]);
  });
});
