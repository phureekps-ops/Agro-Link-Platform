/*
 * End-to-end: ตลาดหลายหมวด ช่วง 1 (grant_market_core_mk1.sql) — T01 หมวดมีรุ่น · T02 ราคาหลายขั้น · FT02 เอกสารไม่ผ่านขายไม่ได้ · T10/FT19 ข้ามร้านข้ามสาขา
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { buildXlsx } = require('../src/lib/xlsx');
const { readTable } = require('../src/lib/xlsxRead');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('ตลาดหลายหมวด ช่วง 1', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows;
  const SECRET = `mk-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', RATE_LIMIT_DISABLED: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  const raw = (tok, method, p, body) => fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const call = async (tok, method, p, body, expect = 200) => { const r = await raw(tok, method, p, body); const x = await r.json().catch(() => null); assert.equal(r.status, expect, `${method} ${p} → ${r.status} ${JSON.stringify(x)}`); return x; };
  const ADMIN = jwt.sign({ subjectType: 'platform' }, SECRET); const org = (id) => jwt.sign({ subjectType: 'organization', subjectId: id }, SECRET); const staffTok = (id) => jwt.sign({ subjectType: 'organization_member', subjectId: id }, SECRET);
  const mkOrg = async (type, name, roles = [type]) => {
    const id = crypto.randomUUID(); await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-44')`, [id, type, `${name} ${tag}`, String(crypto.randomInt(1e12, 9e12))]);
    for (const r of roles) await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT (org_id, role_type) DO UPDATE SET status = 'Verified'`, [id, r]);
    await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    return id;
  };
  const S1 = await mkOrg('InputSupplier', 'ร้านน้ำหนึ่ง'); const S2 = await mkOrg('InputSupplier', 'ร้านน้ำสอง'); const COOP = await mkOrg('Cooperative', 'สหกรณ์ผู้ซื้อ'); const BUYER = await mkOrg('Buyer', 'ผู้ซื้อสัญญา');
  const A = org(S1); const B = org(S2); const cat = `soap_${tag}`; const code = (x) => `${x}-${tag}`.toUpperCase();
  const branch = (n, o = {}) => ({ branch_code: n, name: `สาขา ${n}`, address: '1 ถ.ทดสอบ', province_code: 'TH-44', lat: 16.18, lng: 103.3, contact_name: 'สมศรี', contact_phone: '0812345678', ...o });
  const water = (sku, o = {}) => ({ category_code: 'packed_water', sku, name: `น้ำดื่ม ${sku}`, unit: 'แพ็ก', base_unit: 'ขวด', pack_factor: 12, spec: { volume_ml: 600, bottles: 12, water_type: 'น้ำดื่ม', fda_no: '44-2-00123' }, ...o });
  let b1; let b2; let p1; let mgr; let stk;

  await t.test('T01 เพิ่มหมวดและรุ่นใหม่จากหน้าทีมงาน · สินค้าเดิมยังแสดงแบบฟอร์มรุ่นเก่า · รุ่นที่ประกาศแล้วแก้ไม่ได้', async () => {
    const C = '/admin/market/categories'; const f = [{ key: 'scent', label: 'กลิ่น', type: 'select', options: ['มะนาว', 'มะลิ'], required: true }, { key: 'weight_g', label: 'น้ำหนัก', type: 'number', unit: 'กรัม', min: 1 }];
    assert.equal((await call(ADMIN, 'POST', C, { category_code: 'สบู่', group_code: 'general', name_th: 'สบู่' }, 400)).field, 'category_code');
    await call(ADMIN, 'POST', C, { category_code: cat, group_code: 'general', name_th: `สบู่ ${tag}` }, 201); await call(ADMIN, 'POST', C, { category_code: cat, group_code: 'general', name_th: 'ซ้ำ' }, 409);
    for (const [fields, field] of [[[{ ...f[0], options: ['เดียว'] }], 'fields.1.options'], [[f[0], f[0]], 'fields.2.key'], [[{ ...f[1], max: 0 }], 'fields.1.max'], [[{ key: 'a1', label: 'x', type: 'html' }], 'fields.1.type']]) assert.equal((await call(ADMIN, 'PUT', `${C}/${cat}/draft`, { fields, units: ['ก้อน'] }, 400)).field, field);
    assert.equal((await call(ADMIN, 'PUT', '/admin/market/switches', { category_code: cat, enabled: true }, 409)).error, 'no_published_form');
    await call(ADMIN, 'PUT', `${C}/${cat}/draft`, { fields: f, units: ['ก้อน', 'แพ็ก'] }); await call(ADMIN, 'POST', `${C}/${cat}/publish`, {});
    b1 = (await call(A, 'POST', '/market-seller/branches', branch('MAIN'), 201)).branch_id;
    const soap = await call(A, 'POST', '/market-seller/products', { category_code: cat, sku: code('soap'), name: 'สบู่หอม', unit: 'ก้อน', spec: { scent: 'มะลิ', weight_g: 80, hack: 'x' }, branch_ids: [b1] }, 201);
    assert.deepEqual([soap.revision, soap.spec, soap.newer_form], [1, { scent: 'มะลิ', weight_g: 80 }, null]);
    await call(ADMIN, 'PUT', `${C}/${cat}/draft`, { fields: [...f, { key: 'mfg', label: 'ผู้ผลิต', type: 'text', required: true }], units: ['ก้อน'] }); const o = await call(ADMIN, 'POST', `${C}/${cat}/publish`, {});
    assert.deepEqual(o.categories.find((k) => k.category_code === cat).forms.map((x) => [x.revision, x.status, x.products]), [[2, 'published', 0], [1, 'retired', 1]]);
    const now = await call(A, 'GET', `/market-seller/products/${soap.product_id}`); assert.deepEqual([now.revision, now.fields.length, now.spec.scent, now.newer_form.revision, now.newer_form.fields.length], [1, 2, 'มะลิ', 2, 3]);
    assert.deepEqual((await call(A, 'POST', `/market-seller/products/${soap.product_id}/status`, { status: 'active' }, 422)).errors.map((e) => e.key), ['mfg']);
    const up = await call(A, 'PUT', `/market-seller/products/${soap.product_id}`, { name: 'สบู่หอม', unit: 'ก้อน', spec: { scent: 'มะลิ', mfg: 'โรงงาน ก' }, expected_version: 1 }); assert.deepEqual([up.revision, up.version], [2, 2]);
    assert.equal((await call(A, 'PUT', `/market-seller/products/${soap.product_id}`, { name: 'เก่า', unit: 'ก้อน', spec: {}, expected_version: 1 }, 409)).error, 'version_conflict');
    await assert.rejects(q(`UPDATE market.category_schema SET units = '{x}' WHERE category_code = $1 AND revision = 1`, [cat]), /schema_frozen/); await assert.rejects(q(`DELETE FROM market.category_schema WHERE category_code = $1 AND revision = 1`, [cat]), /schema_frozen/);
  });

  await t.test('T02 ราคาหลายขั้น: 9 แพ็ก 540 · 10 แพ็ก 550 · สัญญา > กลุ่ม > ทั่วไป ใช้ชุดเดียวไม่ลดซ้อน', async () => {
    b2 = (await call(A, 'POST', '/market-seller/branches', branch('B2', { province_code: 'TH-40', lat: 16.43, lng: 102.83 }), 201)).branch_id;
    p1 = (await call(A, 'POST', '/market-seller/products', water(code('w1'), { branch_ids: [b1, b2] }), 201)).product_id; const P = `/market-seller/products/${p1}/prices`;
    const ask = async (qty, o = {}) => { const r = await call(A, 'POST', '/market-seller/price-check', { product_id: p1, branch_id: b1, qty, ...o }); return r.price && [r.price.source, r.price.unit_price, r.price.amount]; };
    assert.equal(await ask(1), null); for (const tiers of [[], [{ min_qty: 1, unit_price: 0 }], [{ min_qty: 1, unit_price: 1.234 }], [{ min_qty: 1, unit_price: 5 }, { min_qty: 1, unit_price: 4 }]]) await call(A, 'POST', P, { tiers }, 400);
    await call(A, 'POST', P, { tiers: [{ min_qty: 10, unit_price: 55 }, { min_qty: 1, unit_price: 60 }] }, 201);
    assert.deepEqual([await ask(9), await ask(10)], [['general', 60, 540], ['general', 55, 550]]); assert.equal((await call(A, 'POST', '/market-seller/price-check', { product_id: p1, branch_id: b1, qty: 9 })).price.next_tier_min_qty, 10);
    await call(A, 'POST', P, { audience: 'group', group_code: 'cooperative', tiers: [{ min_qty: 5, unit_price: 57 }] }, 201); await call(A, 'POST', P, { audience: 'contract', buyer_org_id: COOP, contract_ref: 'C-1', tiers: [{ min_qty: 1, unit_price: 58 }] }, 201);
    assert.deepEqual([await ask(4, { group_code: 'cooperative' }), await ask(20, { group_code: 'cooperative' }), await ask(20, { buyer_org_id: COOP }), await ask(20, { buyer_org_id: BUYER })], [['general', 60, 240], ['group', 57, 1140], ['contract', 58, 1160], ['general', 55, 1100]]);
    await call(A, 'POST', P, { branch_id: b2, tiers: [{ min_qty: 1, unit_price: 70 }] }, 201); assert.deepEqual([await ask(2, { branch_id: b2 }), await ask(2)], [['general', 70, 140], ['general', 60, 120]]);
    // ราคาพิเศษมีวันจบ: ระหว่างนั้นใช้ราคาพิเศษ จบแล้วกลับไปชุดเดิม · ราคาตั้งล่วงหน้าไม่หายเมื่อแก้ราคาวันนี้
    const day = (n) => new Date(Date.now() + n * 864e5).toISOString();
    await call(A, 'POST', P, { tiers: [{ min_qty: 1, unit_price: 50 }], ends_at: day(3) }, 201); await call(A, 'POST', P, { tiers: [{ min_qty: 1, unit_price: 65 }], starts_at: day(30) }, 201); await call(A, 'POST', P, { tiers: [{ min_qty: 1, unit_price: 49 }], ends_at: day(2) }, 201);
    const at = async (n) => Number((await q(`SELECT t.unit_price FROM market.price_set s JOIN market.price_tier t USING (price_set_id) WHERE s.product_id = $1 AND s.audience = 'general' AND s.branch_id IS NULL AND s.status = 'active' AND s.valid @> $2::timestamptz AND t.min_qty = 1`, [p1, day(n)]))[0].unit_price);
    assert.deepEqual([await at(1), await at(2.5), await at(5), await at(31)], [49, 50, 60, 65]); await call(A, 'POST', P, { tiers: [{ min_qty: 1, unit_price: 60 }, { min_qty: 10, unit_price: 55 }] }, 201); assert.deepEqual([await at(1), await at(5), await at(31)], [60, 60, 65]);
    assert.equal((await q(`SELECT count(*)::int AS n FROM market.price_set WHERE product_id = $1 AND status = 'active' AND isempty(valid)`, [p1]))[0].n, 0);
  });

  await t.test('สวิตช์ปิดเป็นค่าเริ่มต้น · สาขาชนะจังหวัด ชนะทั้งประเทศ', async () => {
    const W = '/admin/market/switches'; const open = async () => (await q('SELECT market.is_open($1, $2) AS a, market.is_open($1, $3) AS b', ['packed_water', b1, b2])).map((r) => [r.a, r.b])[0]; const sw = (o, e = 200) => call(ADMIN, 'PUT', W, { category_code: 'packed_water', ...o }, e);
    assert.deepEqual(await open(), [false, false]); await sw({ province_code: 'TH-44', enabled: true, note: 'นำร่อง' }); assert.deepEqual(await open(), [true, false]); await sw({ enabled: true }); assert.deepEqual(await open(), [true, true]);
    await sw({ province_code: 'TH-40', enabled: false }); assert.deepEqual(await open(), [true, false]); await sw({ branch_id: b2, enabled: true }); assert.deepEqual(await open(), [true, true]); await sw({ branch_id: b1, enabled: false }); assert.deepEqual(await open(), [false, true]);
    await sw({ branch_id: b1, enabled: null }); await sw({ enabled: null }); await sw({ branch_id: b2, enabled: null }); assert.deepEqual(await open(), [true, false]);
    await sw({ province_code: 'TH-99', enabled: true }, 400); await sw({ province_code: 'TH-44', branch_id: b1, enabled: true }, 400); await sw({ enabled: 'yes' }, 400);
    assert.ok((await call(ADMIN, 'GET', '/admin/market/log')).log.some((l) => l.action === 'opened' && l.detail.note === 'นำร่อง')); assert.ok((await call(ADMIN, 'GET', `/admin/market/branches?q=${tag}`)).branches.every((b) => b.contact_phone === undefined));
  });

  await t.test('ล็อตและสต๊อก: รับซ้ำไม่บวกซ้ำ · ขายได้เฉพาะล็อตที่ไม่กักและไม่หมดอายุ · ยอดไม่ติดลบ · บัญชีแก้ไม่ได้', async () => {
    const L = '/market-seller/lots'; const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10); const rid = `req-${tag}-001`;
    const rec = (o, e = 201) => call(A, 'POST', `${L}/receive`, { product_id: p1, branch_id: b1, qty: 40, ...o }, e); const avail = async () => Number((await q('SELECT market.available($1, $2) AS n', [p1, b1]))[0].n);
    const l1 = await rec({ lot_no: 'L1', expires_on: day(20), request_id: rid }); const again = await rec({ lot_no: 'L1', expires_on: day(20), request_id: rid }); assert.deepEqual([l1.on_hand, again.on_hand, again.repeat], [40, 40, true]);
    await rec({ lot_no: 'L1', expires_on: day(21) }, 409); await rec({ lot_no: 'L2', expires_on: day(-1) }, 400); await rec({ qty: 0 }, 400); await rec({ qty: 1.2345 }, 400); await rec({ branch_id: crypto.randomUUID() }, 404);
    const l2 = await rec({ lot_no: 'L2', expires_on: day(3), qty: 10 }); assert.equal(await avail(), 50); await q(`UPDATE market.lot SET produced_on = NULL, expires_on = (now() AT TIME ZONE 'Asia/Bangkok')::date - 1 WHERE lot_id = $1`, [l2.lot_id]); assert.equal(await avail(), 40);
    await call(A, 'POST', `${L}/${l1.lot_id}/hold`, { reason: '' }, 400); await call(A, 'POST', `${L}/${l1.lot_id}/hold`, { reason: 'รอผลตรวจ' }); assert.equal(await avail(), 0); await call(A, 'POST', `${L}/${l1.lot_id}/hold`, { reason: 'ซ้ำ ๆ' }, 409);
    assert.ok((await call(A, 'POST', '/market-seller/price-check', { product_id: p1, branch_id: b1, qty: 1 })).blockers.includes('out_of_stock')); await call(A, 'POST', `${L}/${l1.lot_id}/release`, { reason: 'ผ่านแล้ว' });
    await call(A, 'POST', `${L}/${l1.lot_id}/damage`, { qty: 41, reason: 'แตก' }, 409); await call(A, 'POST', `${L}/${l1.lot_id}/damage`, { qty: 2, reason: 'ขวดแตก' }); await call(A, 'POST', `${L}/${l1.lot_id}/adjust`, { counted: 30, expected_on_hand: 40, reason: 'นับสต๊อก' }, 409);
    assert.equal((await call(A, 'POST', `${L}/${l1.lot_id}/adjust`, { counted: 37, expected_on_hand: 38, reason: 'นับสต๊อก' })).on_hand, 37); const mv = (await call(A, 'GET', `${L}/${l1.lot_id}/moves`)).moves; assert.deepEqual(mv.map((m) => [m.kind, m.qty, m.on_hand_after]), [['adjust', -1, 37], ['damage', -2, 38], ['release', 0, 40], ['hold', 0, 40], ['receive', 40, 40]]);
    await assert.rejects(q('DELETE FROM market.stock_move WHERE lot_id = $1', [l1.lot_id]), /append_only/); const many = await Promise.all(Array.from({ length: 12 }, () => raw(A, 'POST', `${L}/${l1.lot_id}/damage`, { qty: 5, reason: 'พร้อมกัน' }).then((r) => r.status)));
    assert.deepEqual([many.filter((s) => s === 200).length, many.filter((s) => s === 409).length], [7, 5]); assert.equal(await avail(), 2);
  });

  await t.test('FT02 เอกสารไม่ผ่าน เปิดขายไม่ได้และบอกสาเหตุ · เอกสารหมดอายุแล้วขายไม่ได้ทันที', async () => {
    const S = `/market-seller/products/${p1}/status`; const k = { group_code: 'water', name_th: 'น้ำดื่มแพ็ก', sort_order: 10 }; const why = async () => (await call(A, 'POST', '/market-seller/price-check', { product_id: p1, branch_id: b1, qty: 1 })).blockers;
    await call(ADMIN, 'PUT', '/admin/market/categories/packed_water', { ...k, required_docs: ['sales_license'] }); const r = await call(A, 'POST', S, { status: 'active' }, 422); assert.deepEqual([r.error, r.doc_names], ['docs_missing', ['ใบอนุญาตขาย']]);
    const doc = (await q(`INSERT INTO procurement.supplier_compliance_doc (org_id, kind, doc_no, status, expires_on) VALUES ($1, 'sales_license', $2, 'pending', current_date + 30) RETURNING doc_id`, [S1, `DOC-${tag}`]))[0].doc_id; await call(A, 'POST', S, { status: 'active' }, 422);
    await q(`UPDATE procurement.supplier_compliance_doc SET status = 'verified' WHERE doc_id = $1`, [doc]); await call(A, 'POST', S, { status: 'active' }); assert.deepEqual(await why(), []);
    await q(`UPDATE procurement.supplier_compliance_doc SET expires_on = current_date - 2 WHERE doc_id = $1`, [doc]); assert.deepEqual(await why(), ['docs_missing']); await call(ADMIN, 'PUT', '/admin/market/categories/packed_water', { ...k, required_docs: [] }); assert.deepEqual(await why(), []);
    const row = (await call(A, 'GET', '/market-seller/products')).products.find((p) => p.product_id === p1); assert.deepEqual([row.price_from, row.branches.map((b) => b.blockers)], [55, [['out_of_stock', 'category_closed'], []]]);
    await call(A, 'PUT', `/market-seller/products/${p1}`, water(code('w1'), { unit: 'ลัง' }), 409); assert.equal((await call(A, 'POST', S, { status: 'draft' }, 409)).error, 'status_not_allowed');
  });

  await t.test('T10/FT19 ร้านอื่นและพนักงานสาขาอื่นไม่เห็นและแก้ไม่ได้ · ผู้จัดการเสนอราคา เจ้าของอนุมัติ', async () => {
    const lot = (await q('SELECT lot_id FROM market.lot WHERE product_id = $1 LIMIT 1', [p1]))[0].lot_id; const set = (await q(`SELECT price_set_id FROM market.price_set WHERE product_id = $1 LIMIT 1`, [p1]))[0].price_set_id;
    assert.equal((await call(B, 'GET', '/market-seller/products')).products.length, 0);
    for (const [m, u, body] of [['GET', `/products/${p1}`], ['PUT', `/branches/${b1}`, branch('X')], ['POST', `/products/${p1}/prices`, { tiers: [{ min_qty: 1, unit_price: 1 }] }], ['POST', `/lots/${lot}/hold`, { reason: 'แกล้ง' }], ['GET', `/lots/${lot}/moves`], ['POST', `/prices/${set}/cancel`, {}], ['POST', '/lots/receive', { product_id: p1, branch_id: b1, qty: 1 }]]) await call(B, m, `/market-seller${u}`, body, 404);
    const own = (await call(B, 'POST', '/market-seller/branches', branch('MAIN'), 201)).branch_id; await call(A, 'PUT', `/market-seller/products/${p1}/branches`, { branches: [{ branch_id: own }] }, 404); await assert.rejects(q('INSERT INTO market.product_branch (product_id, branch_id, org_id) VALUES ($1, $2, $3)', [p1, own, S1]), /foreign key/);
    const nid = () => String(crypto.randomInt(1e12, 9e12)); const add = (o, e = 201) => call(A, 'POST', '/market-seller/team', { full_name: 'พนักงาน ทดสอบ', national_id: nid(), role_code: 'market.manager', branch_ids: [b2], ...o }, e);
    await add({ branch_ids: [own] }, 400); await add({ role_code: 'rice.viewer' }, 400); mgr = staffTok((await add({})).member_id); stk = (await add({ role_code: 'market.stock', branch_ids: [b1] })).member_id; const st = staffTok(stk);
    const me = await call(mgr, 'GET', '/market-seller/me'); assert.deepEqual([me.sells.includes('packed_water'), Object.values(me.uses).some(Boolean)], [true, false], 'เมนูของร้านแสดงตามหมวดที่ขาย'); assert.deepEqual((await call(B, 'GET', '/market-seller/me')).sells, []); assert.deepEqual([me.staff.role_code, me.branches.map((x) => x.branch_id), me.quota], ['market.manager', [b2], null]); assert.deepEqual((await call(mgr, 'GET', `/market-seller/products/${p1}`)).branches.map((x) => x.branch_id), [b2]);
    assert.ok((await call(mgr, 'GET', `/market-seller/products/${p1}`)).prices.every((x) => !x.branch_id || x.branch_id === b2)); assert.equal((await call(mgr, 'GET', '/market-seller/lots')).lots.length, 0); await call(mgr, 'POST', `/market-seller/lots/${lot}/hold`, { reason: 'ข้ามสาขา' }, 404); await call(mgr, 'POST', '/market-seller/lots/receive', { product_id: p1, branch_id: b1, qty: 1 }, 404);
    assert.equal((await call(mgr, 'PUT', `/market-seller/products/${p1}`, water(code('w1')), 403)).error, 'shared_product'); for (const [m, u, body] of [['GET', '/team'], ['POST', '/branches', branch('ZZ')], ['POST', `/products/${p1}/status`, { status: 'paused' }], ['GET', '/log'], ['POST', '/import', {}]]) assert.equal((await call(mgr, m, `/market-seller${u}`, body, 403)).error, 'staff_permission_denied');
    await call(st, 'POST', `/market-seller/products/${p1}/prices`, { tiers: [{ min_qty: 1, unit_price: 1 }] }, 403); await call(st, 'POST', `/market-seller/lots/${lot}/hold`, { reason: 'ตรวจสภาพ' }); await call(st, 'POST', `/market-seller/lots/${lot}/release`, { reason: 'ปกติ' });
    const P = `/market-seller/products/${p1}/prices`; await call(mgr, 'POST', P, { tiers: [{ min_qty: 1, unit_price: 66 }] }, 400); await call(mgr, 'POST', P, { branch_id: b1, tiers: [{ min_qty: 1, unit_price: 66 }] }, 404); const prop = await call(mgr, 'POST', P, { branch_id: b2, tiers: [{ min_qty: 1, unit_price: 66 }] }, 201); assert.equal(prop.status, 'proposed');
    const ask = async () => (await call(A, 'POST', '/market-seller/price-check', { product_id: p1, branch_id: b2, qty: 1 })).price.unit_price; assert.equal(await ask(), 70); await call(mgr, 'POST', `/market-seller/prices/${prop.price_set_id}/approve`, {}, 403);
    assert.deepEqual((await call(A, 'GET', '/market-seller/prices/pending')).prices.map((x) => [x.price_set_id, x.proposed_by]), [[prop.price_set_id, 'พนักงาน ทดสอบ']]); await call(A, 'POST', `/market-seller/prices/${prop.price_set_id}/approve`, {}); assert.equal(await ask(), 66); await call(A, 'POST', `/market-seller/prices/${prop.price_set_id}/reject`, { reason: 'สาย' }, 409);
    await call(A, 'POST', `/market-seller/team/${stk}/deactivate`, {}); assert.equal((await call(st, 'GET', '/market-seller/lots', undefined, 403)).error, 'staff_member_inactive'); await call(org(BUYER), 'GET', '/market-seller/me', undefined, 403);
  });

  await t.test('นำเข้าจากไฟล์: ตรวจก่อน ผิดแถวเดียวไม่บันทึกทั้งไฟล์ · แบบฟอร์มที่ดาวน์โหลดใช้นำเข้าได้', async () => {
    const r = await raw(A, 'GET', '/market-seller/import/template.xlsx?category_code=packed_water'); assert.equal(r.status, 200); const heads = readTable(Buffer.from(await r.arrayBuffer()))[0]; assert.ok(heads.includes('รหัสสินค้า *') && heads.includes('ปริมาตรต่อขวด (มล.) *'));
    const line = (o) => heads.map((h) => o[h.replace(' *', '')] ?? ''); const ok = (sku, o = {}) => line({ รหัสสินค้า: sku, ชื่อสินค้า: 'น้ำดื่มนำเข้า', หน่วยขาย: 'แพ็ก', 'ปริมาตรต่อขวด (มล.)': 1500, 'จำนวนขวดต่อแพ็ก (ขวด)': 6, ชนิดน้ำ: 'น้ำแร่', 'เลขสารบบอาหาร (อย.)': '44-1', ราคาทั่วไปต่อหน่วย: 80, 'ราคาขั้นที่ 2 เริ่มที่จำนวน': 5, 'ราคาขั้นที่ 2 ต่อหน่วย': 75, จำนวนรับเข้า: 12, ...o });
    const send = (rows, o = {}, e = 200) => call(A, 'POST', '/market-seller/import', { category_code: 'packed_water', branch_id: b1, file_base64: buildXlsx([{ name: 'x', columns: heads.map((h) => ({ header: h })), rows }]).toString('base64'), ...o }, e); const n = async () => (await q('SELECT count(*)::int AS n FROM market.product WHERE org_id = $1', [S1]))[0].n; const was = await n();
    const bad = await send([ok(code('i1')), ok(code('i1'), { ชนิดน้ำ: 'โซดา' }), ok(code('w1'))], { dry_run: false }); assert.deepEqual([bad.saved, bad.wrong, bad.list[1].errors, bad.list[2].errors], [false, 2, ['ชนิดน้ำ', 'รหัสสินค้าซ้ำ'], ['รหัสสินค้าซ้ำ']]); assert.equal(await n(), was);
    assert.deepEqual([(await send([ok(code('i1')), ok(code('i2'))])).saved, await n()], [false, was]); assert.equal((await send([ok(code('i1')), ok(code('i2'))], { dry_run: false })).saved, true); assert.equal(await n(), was + 2);
    const p = (await q('SELECT product_id, status FROM market.product WHERE sku = $1', [code('i2')]))[0]; assert.equal(p.status, 'draft'); const c = await call(A, 'POST', '/market-seller/price-check', { product_id: p.product_id, branch_id: b1, qty: 5 }); assert.deepEqual([c.available, c.price.amount], [12, 375]);
    assert.deepEqual((await call(A, 'POST', '/market-seller/import', { category_code: 'packed_water', file_base64: Buffer.from('ชื่อสินค้า\nx').toString('base64') }, 400)).columns.slice(0, 2), ['รหัสสินค้า', 'หน่วยขาย']); await call(A, 'POST', '/market-seller/import', { category_code: 'packed_water', file_base64: 'AAAA' }, 400);
  });

  await t.test('โควตาแพ็กเกจนับรวมตลาดเดิมกับตลาดใหม่ · ตลาดเดิมไม่เปลี่ยน', async () => {
    await q(`INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [S1, `REG-${tag}`]); const SP = require('../src/lib/supplierPlan'); // eslint-disable-line global-require
    const before = await SP.activeProducts(db, S1); await call(A, 'POST', '/inputsupplier/products', { category: 'equipment', product_name: 'ถังน้ำ', unit_price: 100 }, 201); assert.equal(await SP.activeProducts(db, S1), before + 1);
    assert.equal((await call(A, 'GET', '/inputsupplier/products')).length, 1);
  });
});
