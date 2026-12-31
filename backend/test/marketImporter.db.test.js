/**
 * ผู้นำเข้า ขายท้ายตู้: กิจการของร้านและหน้า "ตู้วันนี้" (src/lib/stallToday.js, src/lib/tailToday.js · db/grant_market_importer_im1.sql) — รันกับฐานข้อมูลทดสอบในเครื่องเท่านั้น
 *   PGHOST=... PGPORT=... PGUSER=agrolink PGDATABASE=agrolink_dev DAIRY_DB_TEST=1 node --test test/marketImporter.db.test.js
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

test('ผู้นำเข้า ขายท้ายตู้', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows;
  const SECRET = `mk-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', RATE_LIMIT_DISABLED: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await q(`DELETE FROM market.switch WHERE category_code LIKE 'fresh_%'`); await q(`UPDATE market.qc_profile SET active = false WHERE category_code LIKE 'fresh_%' AND created_by = 'tail-test'`); await db.end(); });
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
  const A1 = await mkOrg('InputSupplier', 'ผู้นำเข้าผลไม้'); const O1 = await mkOrg('InputSupplier', 'ร้านอื่น'); const B1 = await mkOrg('Buyer', 'ตลาดขอนแก่น'); const B2 = await mkOrg('Cooperative', 'สหกรณ์มหาสารคาม'); const B3 = await mkOrg('Buyer', 'แผงผลไม้'); const YD = await mkOrg('Cooperative', 'ลานจอดตู้'); const CR = await mkOrg('Logistics', 'หัวลาก');
  const A = org(A1); const O = org(O1); const K = org(B1); const H = org(B2); const P = org(B3); const Y = org(YD); const C = org(CR); const TL = require('../src/lib/marketTail'); const RG = require('../src/lib/rig'); // eslint-disable-line global-require
  await q(`DELETE FROM market.switch WHERE category_code LIKE 'fresh_%'`); await call(ADMIN, 'PUT', '/admin/market/switches', { category_code: 'fresh_fruit', enabled: true });
  for (const vc of ['trailer', '6w_reefer', 'pickup']) await q(`INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, base_price, price_per_km, created_by) SELECT $1, 0, 1500, 20, 'tail-test' WHERE NOT EXISTS (SELECT 1 FROM procurement.freight_pricing_rule WHERE active AND vehicle_class = $1)`, [vc]);
  const D = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10); const bk = (h) => new Date(Date.now() + 7 * 3600e3 + h * 3600e3).toISOString().slice(0, 16);
  const sell = (tok, u, b = {}, e = 200) => call(tok, 'POST', `/market-seller${u}`, b, e); const see = (tok, u, e = 200) => call(tok, 'GET', `/market-seller${u}`, undefined, e); const buy = (tok, id, u, b = {}, e = 200) => call(tok, 'POST', `/market/orders/${id}${u}`, b, e); const get = (tok, id) => call(tok, 'GET', `/market/orders/${id}`);
  const mkBranch = async (tok, n) => (await sell(tok, '/branches', { branch_code: n, name: `คลัง ${n}`, address: '1 ตลาดไท', province_code: 'TH-13', lat: 14.08, lng: 100.62, contact_name: 'เฮียสมชาย', contact_phone: '0812345678', service_provinces: ['TH-40', 'TH-44'] }, 201)).branch_id;
  const bA = await mkBranch(A, 'M1'); const bA2 = await mkBranch(A, 'M2'); const bO = await mkBranch(O, 'O1'); const code = (x) => `${x}-${tag}`.toUpperCase();
  const mk = async (tok, br, sku, name) => { const p = (await sell(tok, '/products', { category_code: 'fresh_fruit', sku: code(sku), name, unit: 'ลัง', weight_kg: 10, temp_min_c: 2, temp_max_c: 8, spec: { kind: name, origin: 'นำเข้า', net_kg: 9 }, branch_ids: [br] }, 201)).product_id; await sell(tok, `/products/${p}/status`, { status: 'active' }); return p; };
  const orange = await mk(A, bA, 'ORG', 'ส้มแมนดาริน'); const grape = await mk(A, bA, 'GRP', 'องุ่นแดง'); const other = await mk(O, bO, 'OTH', 'แอปเปิล');
  const PLACE = { name: 'ลานตู้ตลาดกลางขอนแก่น', address: 'ถ.มะลิวัลย์', province: 'ขอนแก่น', lat: 16.44, lng: 102.8, contact_name: 'หัวหน้าลาน', contact_phone: '0844444444' }; const TO = { name: 'ร้านสหกรณ์', address: '99 ถ.กลางเมือง', province: 'มหาสารคาม', lat: 16.18, lng: 103.3, contact_name: 'ผู้รับ', contact_phone: '0898888888' };
  let cn = 100; const body = (o = {}) => ({ branch_id: bA, title: 'ส้มและองุ่นจากคุนหมิง', container_no: `TST${tag}${cn += 1}`, seal_no: 'SL-100', origin: 'จีน (คุนหมิง)', eta: bk(80), place: PLACE, temp_min_c: 2, temp_max_c: 8, lines: [{ product_id: orange, declared_qty: 100, unit_price: 500 }, { product_id: grape, declared_qty: 40, unit_price: 900, min_qty: 2 }], ...o });
  const up = (tok) => call(tok, 'POST', '/storage/upload', { purpose: 'market', filename: 'ตู้.png', content_type: 'image/png', file_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', uploaded_by: 'ทดสอบ' }, 201).then((r) => r.file_id);
  const announce = async (o) => { const t = await sell(A, '/tails', body(o), 201); await sell(A, `/tails/${t.tail_id}/publish`); return t.tail_id; };
  const quote = (tok, tail, qty, { p = orange, mode = 'pickup', to, br = bA } = {}, e = 201) => call(tok, 'POST', '/market/quotes', { tail_id: tail, lines: [{ product_id: p, branch_id: br, qty }], modes: { [br]: mode }, deliver_to: to }, e);
  const book = async (tok, tail, qty, o = {}) => { const k = await quote(tok, tail, qty, o); return (await call(tok, 'POST', '/market/orders', { quote_id: k.quote_id }, 201)).sales[0].sale_id; };
  const lot = async (tail, p = orange) => (await q('SELECT l.lot_id, l.on_hand::float8 AS h, l.reserved::float8 AS r, l.status, l.hold_by, l.tail_id FROM market.tail_line n JOIN market.lot l USING (lot_id) WHERE n.tail_id = $1 AND n.product_id = $2', [tail, p]))[0];
  const sums = async () => assert.equal((await q(`SELECT count(*)::int AS n FROM market.lot l JOIN market.product p USING (product_id) WHERE p.org_id = $1 AND l.reserved <> (SELECT COALESCE(sum(a.qty), 0) FROM market.sale_alloc a WHERE a.lot_id = l.lot_id)`, [A1]))[0].n, 0, 'ยอดจองของล็อตตรงกับคำสั่งซื้อ');
  const counted = (v, m) => v.lines.map((l) => ({ tail_line_id: l.tail_line_id, expires_on: D(10), damaged_qty: 0, actual_qty: l.declared, ...(m[l.product_id] || {}) }));
  const unpack = async (id, m = {}, o = {}, e = 200) => { const v = await see(A, `/tails/${id}`); return sell(A, `/tails/${id}/open`, { seal_found: 'sl100', temp_c: 4, file_ids: [await up(A)], lines: counted(v, m), ...o }, e); };
  const pay = async (tok, id) => { const o = await get(tok, id); await sell(A, `/orders/${id}/payments`, { kind: 'pay', amount: o.money.balance, method: 'cash' }); }; const handOver = async (id) => { const o = await see(A, `/orders/${id}`); return sell(A, `/orders/${id}/send`, { lines: o.lines.filter((l) => l.left > 0).map((l) => ({ line_id: l.line_id, qty: l.left })) }); };
  const take = async (tok, id) => { const o = await get(tok, id); return buy(tok, id, `/deliveries/${o.trips[0].delivery_id}/receive`, { lines: o.lines.filter((l) => l.moving > 0).map((l) => ({ line_id: l.line_id, accepted: l.moving, rejected: 0, missing: 0 })) }); };
  const notes = async (who, title) => (await q('SELECT count(*)::int AS n FROM logistics.work_notice WHERE org_id = $1 AND title LIKE $2', [who, title]))[0].n;
  const has = (await q(`SELECT 1 FROM pg_constraint WHERE conname = 'shop_profile_kind_check' AND pg_get_constraintdef(oid) LIKE '%importer%'`)).length > 0; const today = (tok) => see(tok, '/today'); const shop = async (tok) => (await see(tok, '/me')).shop;

  await t.test('ก่อนเลือกกิจการ: ร้านที่ขายจากตู้เห็นตู้ในแผงวันนี้ · ร้านปุ๋ยไม่ถูกถาม', async () => {
    const s0 = await shop(A); assert.equal(s0.importer, false); assert.equal(s0.ask_kind, false); const FERT = org(await mkOrg('InputSupplier', 'ร้านปุ๋ย')); assert.equal((await shop(FERT)).ask_kind, false); assert.equal((await today(FERT)).show, false);
    if (!has) { assert.equal((await call(A, 'PUT', '/market-seller/profile', { kind: 'importer' }, 503)).error, 'importer_not_ready'); assert.equal(s0.kinds.includes('importer'), false); }
  });

  let T1; let a; let b;
  await t.test('ตู้กำลังมา: ยอดจอง ออเดอร์รอตอบ และไม่ปนกับออเดอร์ของแผง', async () => {
    T1 = await announce({ return_needed: true, return_place: 'ลานตู้ลาดกระบัง', return_due: D(5) }); a = await book(K, T1, 50); b = await book(H, T1, 20, { mode: 'seller_delivers', to: TO }); const d = await today(A); const x = d.tails.find((y) => y.tail_id === T1); const o = x.items.find((y) => y.name === 'ส้มแมนดาริน');
    assert.deepEqual([x.status, x.orders, x.placed, x.ready, x.return_due], ['open', 2, 1, 0, D(5)]); assert.deepEqual([o.total, o.booked, o.left], [100, 70, 30]); assert.deepEqual(d.tail_sold, { orders: 2, amount: 35000 }); assert.deepEqual([d.counts.confirm, d.counts.prepare, d.sold.orders, d.orders.length], [0, 0, 0, 0]);
    assert.equal((await today(O)).tails.length, 0); // ตู้ของร้านอื่นไม่เห็น
    if (has) assert.deepEqual((await shop(A)).ask_kind.slice(0, 2), ['stall', 'importer']); // เคยประกาศตู้ = ถาม
  });
  await t.test('เปิดตู้แล้ว: ต้องส่งมอบเมื่อยืนยันยอดและจ่ายครบ · พนักงานสาขาอื่นไม่เห็น', async () => {
    await sell(A, `/orders/${b}/confirm`, { shipping_fee: 200 }); await buy(H, b, '/accept'); await sell(A, `/tails/${T1}/arrive`, { power_ok: true, temp_c: 4 }); await unpack(T1); let x = (await today(A)).tails[0]; assert.deepEqual([x.status, x.placed, x.waiting, x.ready], ['selling', 0, 2, 0]);
    await buy(K, a, '/tail-answer', { ok: true }); assert.equal((await today(A)).tails[0].ready, 0); await pay(K, a); x = (await today(A)).tails[0]; assert.deepEqual([x.waiting, x.ready], [1, 1]); await handOver(a); assert.equal((await today(A)).tails[0].ready, 0); const w = await book(P, T1, 3); await pay(P, w); assert.equal((await today(A)).tails[0].ready, 1);
    const st = async (br) => staffTok((await sell(A, '/team', { full_name: 'พนักงาน ทดสอบ', national_id: String(crypto.randomInt(1e12, 9e12)), role_code: 'market.stock', branch_ids: [br] }, 201)).member_id); assert.equal((await today(await st(bA2))).tails.length, 0); const s1 = await today(await st(bA)); assert.equal(s1.tails.length, 1); assert.equal(s1.ask_kind, false); // พนักงานไม่ถูกถามกิจการ
  });
  if (!has) return;

  await t.test('เลือกเป็นผู้นำเข้า: เฉพาะเจ้าของ · ฟอร์มประกาศเริ่มที่ตู้ · เปลี่ยนกลับได้', async () => {
    await call(A, 'PUT', '/market-seller/profile', { kind: 'xx' }, 400); await call(A, 'PUT', '/market-seller/profile', { kind: 'importer' }); const s = await shop(A); assert.deepEqual([s.importer, s.plant, s.food, s.ask_kind, s.start], [true, false, true, false, 'fresh_fruit']); assert.equal((await today(A)).importer, true);
    assert.equal((await see(A, `/arrivals?branch_id=${bA}`)).importer, true); assert.equal((await see(O, `/arrivals?branch_id=${bO}`)).importer, false); await call(A, 'PUT', '/market-seller/profile', { kind: 'stall' }); const s2 = await shop(A); assert.deepEqual([s2.importer, s2.ask_kind], [false, false]); await call(A, 'PUT', '/market-seller/profile', { kind: 'importer' });
  });
  await t.test('สมัครเป็นผู้นำเข้า (M09): เข้าพอร์ทัลร้านค้าได้ทันที ยังเห็นพอร์ทัลเดิม · แสดงเฉพาะคำถามจนกว่าจะเลือก', async () => {
    const r = await call(null, 'POST', '/auth/org-register', { org_name: `ผู้นำเข้าใหม่ ${tag}`, tax_id: String(crypto.randomInt(1e12, 9e12)), org_type: 'InputSupplier', region_code: 'TH-44', district_code: 'TH-44-01', business_code: 'M09' }, 201); const id = r.subject_id; const N = org(id); assert.deepEqual((await call(N, 'GET', '/auth/my-portals')).portals.map((p) => p.key), ['merchant', 'inputsupplier']);
    await q(`UPDATE identity.organization SET kyb_status = 'Verified' WHERE org_id = $1`, [id]); await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'InputSupplier', 'Verified') ON CONFLICT (org_id, role_type) DO UPDATE SET status = 'Verified'`, [id]); await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    const d = await today(N); assert.deepEqual([d.show, d.only_ask, d.ask_kind.slice(0, 2)], [true, true, ['stall', 'importer']]); await call(N, 'PUT', '/market-seller/profile', { kind: 'importer' }); const e = await today(N); assert.deepEqual([e.show, e.only_ask, e.importer, e.tails.length, e.stock.length], [true, undefined, true, 0, 0]);
  });
});
