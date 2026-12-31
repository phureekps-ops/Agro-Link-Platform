/**
 * โรงเชือด ขายด่วน และขายหน้าโรงงาน (src/lib/marketFlash.js, src/lib/marketGate.js · db/grant_market_plant_pl1.sql) — รันกับฐานข้อมูลทดสอบในเครื่องเท่านั้น · ยังไม่รัน SQL = ข้อแรกเท่านั้น
 *   PGHOST=... PGPORT=... PGUSER=agrolink PGDATABASE=agrolink_dev DAIRY_DB_TEST=1 node --test test/marketPlant.db.test.js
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
test('โรงเชือด ขายด่วน ขายหน้าโรงงาน', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows; const has = (await q(`SELECT to_regclass('market.flash_use') IS NOT NULL AS ok`))[0].ok;
  const SECRET = `qs-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex'); const files = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-'));
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', RATE_LIMIT_DISABLED: 'true', STORAGE_ROOT: files }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await q(`DELETE FROM market.switch WHERE category_code LIKE 'fresh_%'`); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  const B0 = `http://127.0.0.1:${port}`; const call = async (tok, method, p, body, expect = 200) => { const r = await fetch(`${B0}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: body === undefined ? undefined : JSON.stringify(body) }); const x = await r.json().catch(() => null); assert.equal(r.status, expect, `${method} ${p} → ${r.status} ${JSON.stringify(x)}`); return x; };
  const ADMIN = jwt.sign({ subjectType: 'platform' }, SECRET); const org = (id) => jwt.sign({ subjectType: 'organization', subjectId: id }, SECRET);
  const mkOrg = async (type, name, more = []) => { const id = crypto.randomUUID(); await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-13')`, [id, type, `${name} ${tag}`, String(crypto.randomInt(1e12, 9e12))]); for (const r of [type, ...more]) await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, r]); await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]); return id; };
  await q(`DELETE FROM market.switch WHERE category_code LIKE 'fresh_%'`); await call(ADMIN, 'PUT', '/admin/market/switches', { category_code: 'fresh_chicken', enabled: true });
  const PLANT = await mkOrg('MeatSupplier', 'โรงเชือดไก่', ['InputSupplier']); const A = org(PLANT); const STALL = await mkOrg('MeatSupplier', 'แผงไก่', ['InputSupplier']); const S = org(STALL); const VEG = org(await mkOrg('ProduceSupplier', 'แผงผัก', ['InputSupplier'])); const B = org(await mkOrg('Buyer', 'ร้านอาหาร'));
  const D = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10); const s = (tok, m, u, b, e) => call(tok, m, `/market-seller${u}`, b, e || (m === 'POST' ? 201 : 200)); const M = (tok, m, u, b, e) => call(tok, m, `/market${u}`, b, e || 200);
  const branch = async (tok, code) => (await s(tok, 'POST', '/branches', { branch_code: code, name: `สาขา ${code}`, address: 'คลองหลวง', province_code: 'TH-13', lat: 14.08, lng: 100.62, contact_name: 'เจ๊', contact_phone: '0812345678', service_provinces: [], pay_when: 'after' })).branch_id; const b1 = await branch(A, 'P1'); const b2 = await branch(S, 'S1');
  const mk = async (tok, br, sku, name, unit, kg, tiers) => { const p = (await s(tok, 'POST', '/products', { category_code: 'fresh_chicken', sku: `${sku}-${tag}`.toUpperCase(), name, unit, weight_kg: kg, temp_min_c: 0, temp_max_c: 4, spec: { part: 'อก', state: 'สด', net_kg: 1 }, branch_ids: [br] })).product_id; await s(tok, 'POST', `/products/${p}/prices`, { tiers }); await s(tok, 'POST', `/products/${p}/status`, { status: 'active' }, 200); return p; };
  const foam = await mk(A, b1, 'fb', 'อกไก่ กล่องโฟม', 'กล่อง', 22, [{ min_qty: 1, unit_price: 1700 }, { min_qty: 20, unit_price: 1650 }]); const wing = await mk(A, b1, 'wg', 'ปีกไก่', 'กก.', 1, [{ min_qty: 1, unit_price: 80 }]); const own = await mk(S, b2, 'st', 'อกไก่แผง', 'กก.', 1, [{ min_qty: 1, unit_price: 95 }]);
  await s(A, 'POST', '/arrivals', { branch_id: b1, request_id: `pl-${tag}-1`, lines: [{ product_id: foam, qty: 100, expires_on: D(1) }, { product_id: wing, qty: 50, expires_on: D(3) }] }); await s(A, 'POST', '/arrivals', { branch_id: b1, request_id: `pl-${tag}-2`, lines: [{ product_id: foam, qty: 100, expires_on: D(4) }] }); await s(S, 'POST', '/arrivals', { branch_id: b2, request_id: `pl-${tag}-3`, lines: [{ product_id: own, qty: 10, expires_on: D(3) }] });
  const quote = (tok, p, qty, br = b1, e = 201) => M(tok, 'POST', '/quotes', { lines: [{ product_id: p, branch_id: br, qty }], modes: { [br]: 'pickup' } }, e); const order = (tok, k, e = 201) => M(tok, 'POST', '/orders', { quote_id: k.quote_id }, e); const free = async (p) => (await M(B, 'GET', `/catalog/${p}/${b1}`)).available;

  if (!has) {
    await t.test('ยังไม่รัน SQL: ไม่มีเมนูใหม่ อย่างอื่นเหมือนเดิม', async () => {
      const m = (await s(A, 'GET', '/me')).shop; assert.deepEqual([m.food, m.plant, m.kind_open, m.ask_kind], [true, false, false, false]); await s(A, 'PUT', '/profile', { kind: 'plant' }, 503); assert.deepEqual(await s(A, 'GET', '/flash'), { ready: false, live: [], past: [], products: [] }); await s(A, 'POST', '/flash', { branch_id: b1, product_id: foam, price: 1, qty: 1, hours: 1 }, 503); assert.deepEqual((await M(S, 'GET', '/flash')).items, []);
      const g = await s(A, 'GET', `/gate?branch_id=${b1}`); assert.deepEqual([g.ready, g.products], [false, []]); await s(A, 'POST', '/gate', { branch_id: b1, request_id: `g-${tag}-0`, lines: [{ product_id: wing, qty: 1 }] }, 503); const d = await s(S, 'GET', '/today'); assert.deepEqual([d.flash, d.my_flash, d.gate, d.ask_kind], [[], [], null, false]); const k = await quote(S, foam, 5); assert.equal(k.goods, 8500); await order(S, k);
    }); return;
  }

  const flash = (b, e = 201, tok = A) => s(tok, 'POST', '/flash', { branch_id: b1, product_id: foam, price: 1450, qty: 30, hours: 6, ...b }, e);
  await t.test('เจ้าของเลือกว่าเป็นโรงเชือด: หน้าแรกเปลี่ยน ชื่อโรงเชือดเติมให้ตอนแจ้งผลผลิต · พนักงานเปลี่ยนไม่ได้', async () => {
    let d = await s(A, 'GET', '/today'); assert.deepEqual([d.ask_kind.slice(0, 2), d.plant], [['stall', 'plant'], false]); assert.equal((await s(A, 'PUT', '/profile', { kind: 'x' }, 400)).field, 'kind'); await s(A, 'PUT', '/profile', { kind: 'plant' }); d = await s(A, 'GET', '/today'); assert.deepEqual([d.ask_kind, d.plant], [false, true]); const a = await s(A, 'GET', `/arrivals?branch_id=${b1}`); assert.equal(a.plant, true); assert.match(a.houses[0], /^โรงเชือดไก่/); await s(S, 'PUT', '/profile', { kind: 'stall' }); assert.equal((await s(S, 'GET', '/today')).ask_kind, false);
  });

  await t.test('เปิดขายด่วน: ราคาต้องต่ำกว่าปกติ ไม่เกินของที่มี · แผงไก่เห็นและได้แจ้งเตือน แผงผักและร้านอาหารไม่เห็น', async () => {
    assert.equal((await flash({ price: 1700 }, 409)).error, 'flash_price'); assert.equal((await flash({ qty: 500 }, 409)).error, 'not_enough'); assert.equal((await flash({ hours: 100 }, 400)).field, 'hours'); assert.equal((await flash({ min_qty: 40 }, 400)).field, 'min_qty'); await flash({ branch_id: b2 }, 404, A);
    const v = await flash({ min_qty: 5, note: 'เชือดเช้านี้ ออกเยอะ' }); assert.deepEqual([v.live.length, v.live[0].left, v.live[0].was_price, v.live[0].plant], [1, 30, 1700, true]); assert.ok(v.live[0].told >= 1); assert.equal((await flash({}, 409)).error, 'flash_live');
    const i = (await M(S, 'GET', '/flash')).items.filter((x) => x.product_id === foam); assert.deepEqual([i.length, i[0].price, i[0].left, i[0].note], [1, 1450, 30, 'เชือดเช้านี้ ออกเยอะ']); assert.ok((await s(S, 'GET', '/today')).flash.some((x) => x.product_id === foam)); for (const tok of [VEG, B, A]) assert.ok(!(await M(tok, 'GET', '/flash')).items.some((x) => x.product_id === foam)); // eslint-disable-line no-await-in-loop
    assert.equal((await q(`SELECT count(*)::int AS n FROM logistics.work_notice WHERE org_id = $1 AND work_kind = 'market_flash'`, [STALL]))[0].n, 1); assert.equal((await M(S, 'GET', `/catalog/${foam}/${b1}`)).flash.price, 1450); assert.equal((await M(B, 'GET', `/catalog/${foam}/${b1}`)).flash, null);
  });

  let first;
  await t.test('ซื้อราคาขายด่วน: ถึงขั้นต่ำและไม่เกินที่เหลือ · จำนวนลดเมื่อสั่งจริง · สั่งพร้อมกันไม่ขายเกิน · ร้านไม่รับแล้วจำนวนกลับมา', async () => {
    assert.equal((await quote(S, foam, 4)).goods, 4 * 1700, 'ต่ำกว่าขั้นต่ำ'); assert.equal((await quote(S, foam, 31)).goods, 31 * 1650, 'เกินที่เหลือ ใช้ราคาปกติ'); assert.equal((await quote(B, foam, 10)).goods, 17000, 'คนนอกกลุ่มได้ราคาปกติ'); const k = await quote(S, foam, 20); assert.deepEqual([k.goods, k.groups[0].lines[0].flash], [29000, true]); const k2 = await quote(S, foam, 20); first = (await order(S, k)).sales[0].sale_id; const no = await order(S, k2, 409); assert.deepEqual([no.error, no.left], ['flash_gone', 10]);
    const two = [await quote(S, foam, 10), await quote(S, foam, 10)]; const r = await Promise.all(two.map((x) => fetch(`${B0}/market/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${S}` }, body: JSON.stringify({ quote_id: x.quote_id }) }).then(async (z) => [z.status, await z.json()]))); assert.deepEqual(r.map((x) => x[0]).sort(), [201, 409]); assert.ok(!(await M(S, 'GET', '/flash')).items.some((x) => x.product_id === foam), 'หมดแล้วไม่แสดง');
    await s(A, 'POST', `/orders/${r.find((x) => x[0] === 201)[1].sales[0].sale_id}/reject`, { reason: 'ของไม่พอ' }, 200); assert.equal((await M(S, 'GET', '/flash')).items.find((x) => x.product_id === foam).left, 10); const own2 = (await s(A, 'GET', '/flash')).live[0]; assert.deepEqual([own2.sold, own2.orders], [20, 1]);
  });

  await t.test('วิธีรับของที่ร้านเลือก: มารับเอง หรือเรียกรถไปส่งได้ทุกจังหวัด · วิธีที่ไม่ได้เปิดได้ราคาปกติ', async () => {
    const TO = { address: '9 ถ.กลางเมือง', province: 'ขอนแก่น', lat: 16.43, lng: 102.83, contact_name: 'พี่ต้อม', contact_phone: '0899999999' }; const by = (mode, e = 201, qty = 5) => M(S, 'POST', '/quotes', { lines: [{ product_id: foam, branch_id: b1, qty }], modes: { [b1]: mode }, deliver_to: mode === 'pickup' ? undefined : TO }, e);
    const live = (await s(A, 'GET', '/flash')).live[0]; assert.deepEqual(live.ways, ['pickup', 'truck']); const k = await by('seller_delivers'); assert.deepEqual([k.goods, k.groups[0].mode], [7250, 'seller_delivers']); assert.equal((await by('buyer_arranges')).goods, 7250); assert.equal((await by('seller_delivers', 409, 1)).error, 'out_of_area', 'ราคาปกติยังใช้พื้นที่ส่งของสาขา');
    const id = (await order(S, k)).sales[0].sale_id; await s(A, 'POST', `/orders/${id}/confirm`, { shipping_fee: 1800 }, 200); const o = await M(S, 'POST', `/orders/${id}/accept`, {}); assert.equal(o.money.total, 9050); assert.equal((await s(A, 'GET', `/orders/${id}`)).can.truck, true); await s(A, 'POST', `/flash/${live.flash_id}/close`, {}, 200);
    assert.equal((await flash({ ways: [] }, 400)).field, 'ways'); assert.equal((await flash({ ways: ['queue'] }, 409)).error, 'queue_off'); const v = await flash({ ways: ['pickup'], qty: 10 }); assert.deepEqual([(await by('buyer_arranges')).goods, (await by('pickup')).goods], [8500, 7250], 'วิธีที่ไม่ได้เปิด ใช้ราคาปกติ'); assert.deepEqual(v.live[0].ways, ['pickup']);
  });

  await t.test('ปิดหรือหมดเวลา: ใบราคาที่ขอไว้สั่งไม่ได้ · ปิดแล้วเปิดใหม่ได้ · ขายให้ทุกคนได้ · ร้านอื่นปิดให้ไม่ได้', async () => {
    const k = await quote(S, foam, 5); const id = (await s(A, 'GET', '/flash')).live[0].flash_id; await s(S, 'POST', `/flash/${id}/close`, {}, 404); await s(A, 'POST', `/flash/${id}/close`, {}, 200); assert.equal((await order(S, k, 409)).error, 'flash_gone'); await flash({ price: 1500, qty: 10, audience: 'all' }); assert.equal((await quote(B, foam, 2)).goods, 3000);
    await q(`UPDATE market.flash SET ends_at = now() - interval '1 minute' WHERE status = 'live' AND product_id = $1`, [foam]); assert.equal((await quote(B, foam, 2)).goods, 3400); const v = await flash({ price: 1400, qty: 10 }); assert.deepEqual([v.live.length, v.past.length], [1, 3]); await s(A, 'POST', `/flash/${v.live[0].flash_id}/close`, {}, 200); const l = (await M(S, 'GET', `/orders/${first}`)).lines[0]; assert.equal(l.unit_price, 1450, 'คำสั่งซื้อที่เปิดแล้วราคาไม่เปลี่ยน');
  });

  await t.test('ขายหน้าโรงงาน: ตัดล็อตที่หมดอายุก่อน ไม่แตะของที่กันไว้ · กดซ้ำไม่ตัดซ้ำ · ยอดวันนี้แยกเงินสด โอน ค้างจ่าย', async () => {
    const before = await free(foam); const g = await s(A, 'GET', `/gate?branch_id=${b1}`); const p = g.products.find((x) => x.product_id === foam); assert.deepEqual(p.tiers, [{ min_qty: 1, unit_price: 1700 }, { min_qty: 20, unit_price: 1650 }]); const body = { branch_id: b1, request_id: `g-${tag}-1`, pay: 'cash', buyer_name: 'ป้าแดง', buyer_phone: '081-999-8888', lines: [{ product_id: foam, qty: 3 }, { product_id: wing, qty: 2.5 }] };
    const a = await s(A, 'POST', '/gate', body); assert.deepEqual([a.totals.orders, a.totals.amount, a.totals.cash], [1, 3 * 1700 + 200, 5300]); assert.match(a.sales[0].counter_no, /^CS-/); await s(A, 'POST', '/gate', body); assert.equal(await free(foam), before - 3); const lot = (await q(`SELECT l.lot_id, l.expires_on = $2::date AS early FROM market.stock_move m JOIN market.lot l USING (lot_id) WHERE m.ref = $1 AND l.product_id = $3`, [a.sales[0].counter_no, D(1), foam]))[0]; assert.equal(lot.early, true);
    assert.equal((await s(A, 'POST', '/gate', { ...body, request_id: `g-${tag}-2`, lines: [{ product_id: foam, qty: before }] }, 409)).error, 'not_enough'); assert.equal(await free(foam), before - 3, 'ของไม่พอ ไม่ตัดอะไร'); assert.equal((await s(A, 'POST', '/gate', { ...body, request_id: `g-${tag}-3`, pay: 'later', buyer_name: '' }, 400)).field, 'buyer_name');
    let c = await s(A, 'POST', '/gate', { ...body, request_id: `g-${tag}-4`, pay: 'later', lines: [{ product_id: wing, qty: 10, unit_price: 75 }] }); assert.equal(c.totals.later, 750); const { counter_id: id } = c; c = await s(A, 'POST', `/gate/${id}/paid`, { pay: 'transfer', branch_id: b1 }, 200); assert.deepEqual([c.totals.later, c.totals.transfer], [0, 750]); await s(A, 'POST', `/gate/${id}/paid`, { pay: 'cash' }, 409);
    const w = await free(wing); c = await s(A, 'POST', `/gate/${id}/void`, { reason: 'ลูกค้าคืนของ', branch_id: b1 }, 200); assert.deepEqual([c.totals.transfer, await free(wing)], [0, w + 10]); await s(A, 'POST', `/gate/${id}/void`, { reason: 'ซ้ำ ๆ' }, 200); assert.equal(await free(wing), w + 10, 'ยกเลิกซ้ำไม่คืนซ้ำ'); await s(S, 'POST', `/gate/${id}/void`, { reason: 'ร้านอื่น' }, 404);
    const tr = await s(A, 'GET', `/lots/${lot.lot_id}/trace`); assert.deepEqual([tr.gate.length, tr.gate[0].buyer_phone, tr.gate[0].qty], [1, '0819998888', 3]); assert.equal((await q('SELECT count(*)::int AS n FROM market.fee_charge f JOIN market.sale s USING (sale_id) WHERE s.seller_org_id = $1', [PLANT]))[0].n, 0);
  });

  await t.test('พนักงานสต๊อก: ขายหน้าโรงงานตามราคาระบบได้ แก้ราคา ยกเลิก และเปิดขายด่วนไม่ได้ · ลูกค้าสั่งไว้มารับขึ้นในหน้าเดียวกัน', async () => {
    const m = await s(A, 'POST', '/team', { full_name: 'พนักงาน หน้าโรงงาน', national_id: String(crypto.randomInt(1e12, 9e12)), role_code: 'market.stock', branch_ids: [b1] }); const W = jwt.sign({ subjectType: 'organization_member', subjectId: m.member_id }, SECRET); const line = { branch_id: b1, request_id: `g-${tag}-5`, lines: [{ product_id: wing, qty: 1, unit_price: 50 }] };
    assert.equal((await s(W, 'POST', '/gate', line, 403)).error, 'price_not_allowed'); const r = await s(W, 'POST', '/gate', { ...line, lines: [{ product_id: wing, qty: 1 }] }); await s(W, 'POST', `/gate/${r.counter_id}/void`, { reason: 'ทดสอบ' }, 403); await flash({}, 403, W); await s(W, 'PUT', '/profile', { kind: 'stall' }, 403);
    await s(A, 'POST', `/orders/${first}/confirm`, {}, 200); const g = await s(A, 'GET', `/gate?branch_id=${b1}`); const x = g.pickups.find((z) => z.sale_id === first); assert.equal(x.lines[0].qty, 20); assert.equal((await s(A, 'GET', '/today')).pickups, 1);
  });
});
