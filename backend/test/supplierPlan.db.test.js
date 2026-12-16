/*
 * End-to-end: แพ็กเกจพอร์ทัลผู้จำหน่ายสินค้า/ปัจจัยการผลิต ฟรี / Pro / Max (grant_supplier_plans.sql)
 *  - ใช้กับองค์กรประเภทผู้จำหน่ายเท่านั้น (โรงสี/สหกรณ์ที่มีบทบาทผู้จำหน่ายเพิ่มไม่ถูกจำกัด)
 *  - ฟรี: แค็ตตาล็อก (โควตาสินค้า) คำสั่งซื้อ ค่าธรรมเนียม · RFQ/e-Auction (Pro) และประมูลรวมออเดอร์ (Max) ตอบ 402
 *  - ขออัปเกรด → ตีกลับ/อนุมัติ · โควตาสินค้าตามแพ็กเกจ (เพิ่มใหม่ + เปิดขายอีกครั้ง)
 *  - หมดอายุ = ดูได้ เสนอ/ประกาศใหม่ไม่ได้ · ทดลองใช้อัตโนมัติสำหรับผู้จำหน่ายใหม่ · ทีมงานตั้งแพ็กเกจตรง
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

test('แพ็กเกจผู้จำหน่าย: ล็อก RFQ/ประมูล/รวมออเดอร์ · โควตาสินค้า · ขออัปเกรด · หมดอายุ · ทดลองใช้ · ตั้งตรง', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  if (!(await db.query(`SELECT to_regclass('saas.supplier_plan') IS NOT NULL AS ok`)).rows[0].ok) { await db.end(); t.skip('run grant_supplier_plans.sql first'); return; }
  const before = (await db.query('SELECT * FROM saas.supplier_plan_setting WHERE id = 1')).rows[0];
  const JWT_SECRET = `sp-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `sp-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  const orgs = [];
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill();
    await db.query(`UPDATE saas.supplier_plan_setting SET price_monthly = $1, product_limit = $2, feature_tiers = $3, payment_note = $4, trial_tier = $5, trial_days = $6 WHERE id = 1`,
      [before.price_monthly, before.product_limit, before.feature_tiers, before.payment_note, before.trial_tier, before.trial_days]);
    if (orgs.length) await db.query('UPDATE marketplace.product_listing SET is_active = false WHERE org_id = ANY($1::uuid[])', [orgs]);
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
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  async function org(type, name, roles = [type]) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, String(Math.floor(1e12 + Math.random() * 8e12))]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
    for (const r of roles) await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, r]);
    orgs.push(id);
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const product = (o, n, expect = 201) => call(o.tok, 'POST', '/inputsupplier/products', { category: 'other', product_name: `สินค้า ${n} ${tag}`, unit_price: 10 }, expect);

  // ---- 0) ทีมงานตั้งค่า: ไม่มีช่วงทดลอง (ทดสอบการล็อก) · โควตา 2 / 3 / ไม่จำกัด
  assert.equal((await call(ADMIN, 'PUT', '/admin/supplier-plans/settings', { price_monthly: { pro: 1, max: 2 }, product_limit: { free: -1 } }, 400)).field, 'product_limit.free');
  await call(ADMIN, 'PUT', '/admin/supplier-plans/settings', { price_monthly: { pro: 500, max: 1500 }, product_limit: { free: 2, pro: 3, max: null }, feature_tiers: {},
    payment_note: 'โอน ธ.กรุงไทย', trial_tier: 'max', trial_days: 0 });
  const set = await call(ADMIN, 'GET', '/admin/supplier-plans/settings');
  assert.deepEqual(Object.fromEntries(set.features.map((f) => [f.key, f.tier])), { catalog: 'free', orders: 'free', rfq: 'pro', auction: 'pro', contracts: 'pro', group_buy: 'max' });
  assert.deepEqual([set.product_limit, set.trial_days], [{ free: 2, pro: 3, max: null }, 0]);

  const S = await org('InputSupplier', 'ร้านปุ๋ยแพ็กเกจ');
  const M = await org('Mill', 'โรงสีมีบทบาทผู้จำหน่าย', ['Mill', 'InputSupplier']);
  const C = await org('Cooperative', 'สหกรณ์มีบทบาทผู้จำหน่าย', ['Cooperative', 'InputSupplier']);

  // ---- 1) ฟรี
  let plan = await call(S.tok, 'GET', '/supplier-plan');
  assert.deepEqual([plan.applies, plan.plan.tier, plan.products, plan.tiers.map((x) => x.price_monthly)], [true, 'free', { active: 0, limit: 2 }, [0, 500, 1500]]);
  await product(S, 1);
  const p2 = await product(S, 2);
  let e = await product(S, 3, 402);
  assert.deepEqual([e.error, e.used, e.limit], ['plan_product_limit', 2, 2]);
  e = await call(S.tok, 'GET', '/procurement/rfqs', undefined, 402);
  assert.deepEqual([e.error, e.feature, e.required_tier, e.tier], ['plan_required', 'rfq', 'pro', 'free']);
  assert.equal((await call(S.tok, 'GET', '/procurement/auctions', undefined, 402)).feature, 'auction');
  assert.equal((await call(S.tok, 'GET', '/procurement/contracts/mine', undefined, 402)).feature, 'contracts');
  assert.equal((await call(S.tok, 'GET', '/procurement/group-buy-awards/mine', undefined, 402)).required_tier, 'max');
  await call(S.tok, 'GET', '/procurement/seller-fees/mine');
  await call(S.tok, 'GET', '/inputsupplier/orders');
  // องค์กรประเภทอื่นที่มีบทบาทผู้จำหน่ายเพิ่ม: ไม่ถูกจำกัด
  assert.equal((await call(M.tok, 'GET', '/supplier-plan')).applies, false);
  await call(M.tok, 'GET', '/procurement/rfqs');
  await call(C.tok, 'GET', '/procurement/auctions');
  for (let i = 0; i < 3; i += 1) await product(M, `m${i}`); // eslint-disable-line no-await-in-loop

  // ---- 2) ขออัปเกรด → ตีกลับ → อนุมัติ Pro
  assert.equal((await call(M.tok, 'POST', '/supplier-plan/requests', { tier: 'pro', months: 1 }, 409)).error, 'plan_not_applicable');
  const r1 = await call(S.tok, 'POST', '/supplier-plan/requests', { tier: 'pro', months: 2, bank_ref: 'KTB-1' }, 201);
  assert.equal(r1.amount, 1000);
  assert.equal((await call(S.tok, 'POST', '/supplier-plan/requests', { tier: 'max', months: 1 }, 409)).error, 'request_pending');
  assert.equal((await call(ADMIN, 'POST', `/admin/supplier-plans/requests/${r1.request_id}/reject`, {}, 400)).error, 'note_required');
  await call(ADMIN, 'POST', `/admin/supplier-plans/requests/${r1.request_id}/reject`, { note: 'ยังไม่พบยอดโอน' });
  const r2 = await call(S.tok, 'POST', '/supplier-plan/requests', { tier: 'pro', months: 1, bank_ref: 'KTB-2' }, 201);
  assert.ok((await call(ADMIN, 'GET', '/admin/supplier-plans/requests')).requests.some((x) => x.request_id === r2.request_id && x.org_name === S.name));
  await call(ADMIN, 'POST', `/admin/supplier-plans/requests/${r2.request_id}/approve`, {});
  await call(S.tok, 'GET', '/procurement/rfqs');
  await call(S.tok, 'GET', '/procurement/auctions');
  await call(S.tok, 'GET', '/procurement/group-buy-awards/mine', undefined, 402);
  await product(S, 3);
  assert.equal((await product(S, 4, 402)).limit, 3);
  // เปิดขายสินค้าที่ปิดไว้ก็นับโควตา
  await call(S.tok, 'DELETE', `/inputsupplier/products/${p2.listing_id}`, undefined, 204);
  await product(S, 4);
  assert.equal((await call(S.tok, 'PUT', `/inputsupplier/products/${p2.listing_id}`, { is_active: true }, 402)).error, 'plan_product_limit');
  await call(S.tok, 'PUT', `/inputsupplier/products/${p2.listing_id}`, { unit_price: 12 }); // แก้ไขสินค้าที่ปิดอยู่ได้ตามปกติ

  // ---- 3) หมดอายุ → ดู RFQ ได้ แต่ประกาศใหม่ไม่ได้
  await db.query(`UPDATE saas.supplier_plan SET expires_at = now() - interval '1 day' WHERE org_id = $1`, [S.id]);
  plan = await call(S.tok, 'GET', '/supplier-plan');
  assert.deepEqual([plan.plan.tier, plan.plan.readonly_tier, plan.features.find((f) => f.key === 'rfq').access], ['free', 'pro', 'read']);
  await call(S.tok, 'GET', '/procurement/rfqs');
  e = await call(S.tok, 'POST', '/procurement/rfqs', { title: 'x' }, 402);
  assert.equal(e.error, 'plan_read_only');

  // ---- 4) ทีมงานตั้งตรง Max · ค้นหา
  assert.equal((await call(ADMIN, 'PUT', `/admin/supplier-plans/orgs/${M.id}`, { tier: 'max', note: 'ไม่ใช่ผู้จำหน่าย' }, 404)).error, 'supplier_not_found');
  await call(ADMIN, 'PUT', `/admin/supplier-plans/orgs/${S.id}`, { tier: 'max', months: 1, note: 'พันธมิตรนำร่อง' });
  await call(S.tok, 'GET', '/procurement/group-buy-awards/mine');
  await product(S, 5);
  const found = (await call(ADMIN, 'GET', `/admin/supplier-plans/orgs?q=${encodeURIComponent(S.name)}`)).orgs;
  assert.deepEqual(found.map((x) => [x.org_id, x.effective, x.product_limit, x.active_products]), [[S.id, 'max', null, 4]]); // สินค้า 1,3,4,5 (สินค้า 2 ปิดอยู่)

  // ---- 5) ทดลองใช้อัตโนมัติสำหรับผู้จำหน่ายใหม่ (ผ่าน KYB)
  await call(ADMIN, 'PUT', '/admin/supplier-plans/settings', { price_monthly: { pro: 500, max: 1500 }, product_limit: { free: 2, pro: 3, max: null }, trial_tier: 'max', trial_days: 30 });
  const N = await org('SeafoodSupplier', 'อาหารทะเลรายใหม่', ['SeafoodSupplier', 'InputSupplier']);
  await call(N.tok, 'GET', '/procurement/group-buy-awards/mine');
  plan = await call(N.tok, 'GET', '/supplier-plan');
  assert.deepEqual([plan.plan.tier, plan.plan.is_trial, plan.plan.days_left], ['max', true, 30]);
  const hist = (await db.query('SELECT to_tier, changed_by FROM saas.supplier_plan_history WHERE org_id = $1', [N.id])).rows;
  assert.deepEqual(hist.map((h) => [h.to_tier, h.changed_by]), [['max', 'system']]);
  await call(F(), 'GET', '/supplier-plan', undefined, 403);
  function F() { return jwt.sign({ subjectType: 'farmer', subjectId: crypto.randomUUID() }, JWT_SECRET); }
});
