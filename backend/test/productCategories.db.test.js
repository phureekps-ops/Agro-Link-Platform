/*
 * End-to-end: หมวดสินค้าในแค็ตตาล็อก (grant_product_categories_v2.sql)
 *  - ผู้จำหน่ายสินค้า/ปัจจัยการผลิตลงสินค้าได้ทุกหมวดใหม่ (ปุ๋ย ฮอร์โมน สารเคมี อุปกรณ์ อาหารทะเล ไก่ หมู ผัก/ผลไม้ ไข่ไก่ บรรจุภัณฑ์ อื่นๆ)
 *  - หมวดที่ไม่มีอยู่ = 400 · ภาพรวมนับตามหมวด · เกษตรกรกรองตามหมวดใหม่ได้
 *  - ผู้จำหน่ายอาหารทะเล (SeafoodSupplier + บทบาท InputSupplier) ลงขายอาหารทะเลได้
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

test('หมวดสินค้า v2: ลงสินค้าทุกหมวด · หมวดผิด 400 · ภาพรวมตามหมวด · เกษตรกรกรองหมวด', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { PRODUCT_CATEGORIES } = require('../src/lib/productCategories');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `pc-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `pc-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  const made = [];
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill();
    if (made.length) await db.query('UPDATE marketplace.product_listing SET is_active = false WHERE listing_id = ANY($1::uuid[])', [made]);
    await db.end();
  });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200) {
    const res = await fetch(base + p, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  const id = crypto.randomUUID();
  await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, 'SeafoodSupplier', $2, $3, 'Verified', 'TH-90')`,
    [id, `อาหารทะเลสด ${tag}`, String(Math.floor(1e12 + Math.random() * 8e12))]);
  await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
  await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
  await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'SeafoodSupplier', 'Verified'), ($1, 'InputSupplier', 'Verified')`, [id]);
  const S = jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET);
  const fid = crypto.randomUUID();
  await db.query(`INSERT INTO identity.farmer (farmer_id, national_id_hash, full_name, phone, region_code, trust_score, status, farmer_code) VALUES ($1,$2,$3,$4,'TH-90',50,'active',$5)`,
    [fid, crypto.randomBytes(16).toString('hex'), `เกษตรกร ${tag}`, `08${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, `F${tag}${crypto.randomBytes(3).toString('hex')}`]);
  await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('farmer', $1, 'farmer.self') ON CONFLICT DO NOTHING`, [fid]);
  const F = jwt.sign({ subjectType: 'farmer', subjectId: fid }, JWT_SECRET);

  assert.deepEqual(PRODUCT_CATEGORIES, ['fertilizer_hormone', 'hormone', 'chemical_pesticide', 'equipment', 'seafood', 'chicken', 'pork', 'vegetable_fruit', 'egg', 'packaging', 'other']);
  assert.equal((await call(S, 'POST', '/inputsupplier/products', { category: 'fertilizer_hormone_x', product_name: 'x', unit_price: 1 }, 400)).error, 'invalid_category');
  for (const cat of PRODUCT_CATEGORIES) {
    // eslint-disable-next-line no-await-in-loop
    const p = await call(S, 'POST', '/inputsupplier/products', { category: cat, product_name: `สินค้า ${cat} ${tag}`, unit_price: 100, price_unit: 'บาท/กก.' }, 201);
    assert.equal(p.category, cat);
    made.push(p.listing_id);
  }
  await call(S, 'POST', '/inputsupplier/products', { category: 'seafood', product_name: `กุ้งขาว ${tag}`, unit_price: 180, price_unit: 'บาท/กก.' }, 201).then((p) => made.push(p.listing_id));
  const dash = await call(S, 'GET', '/inputsupplier/dashboard');
  assert.equal(dash.products_by_category.seafood, 2);
  assert.equal(dash.products_by_category.egg, 1);
  assert.equal((await call(S, 'GET', '/inputsupplier/products?category=pork')).length, 1);
  // เกษตรกรกรองหมวดใหม่ได้
  const sea = await call(F, 'GET', `/farmer/products?category=seafood&org_id=${id}`);
  assert.equal(sea.length, 2);
  await call(F, 'GET', '/farmer/products?category=nope', undefined, 400);
});
