/**
 * แผงค้าอัจฉริยะ รอบ 6: ควรเตรียมของเท่าไร (src/lib/stallForecast.js) — รันกับฐานข้อมูลทดสอบในเครื่องเท่านั้น
 *   PGHOST=... PGPORT=... PGUSER=agrolink PGDATABASE=agrolink_dev DAIRY_DB_TEST=1 node --test test/stallForecast.db.test.js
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

const F = require('../src/lib/stallForecast');
const DAY = (n) => new Date(Date.UTC(2026, 10, 2) + n * 864e5).toISOString().slice(0, 10); // 2 พ.ย. 2026 = วันจันทร์
const hist = (v) => v.map((z, i) => (Array.isArray(z) ? { day: DAY(i), qty: z[0], out: true } : { day: DAY(i), qty: z, out: false }));
test('คำนวณ: ข้อมูลไม่พอไม่เดา เลือกแบบที่พลาดน้อยสุด และวันที่ของหมดไม่ดึงยอดลง', () => {
  assert.equal(F.learn(hist([10, 10, 10, 10, 10, 10, 10, 10, 10])), null); assert.equal(F.learn(hist([0, 0, 0, 0, 0, 0, 0, 0, 5, 5, 5, 5])), null); const flat = hist(Array(14).fill(10)); assert.deepEqual(F.learn(flat), { way: 'week', err: 0 }); assert.equal(F.expect(flat, F.learn(flat), DAY(14)), 10);
  const week = []; for (let w = 0; w < 6; w += 1) week.push(20, 20, 20, 20, 20, 60, 60); const k = F.learn(hist(week)); assert.equal(k.way, 'same'); assert.equal(F.expect(hist(week), k, DAY(42)), 20, 'วันจันทร์'); assert.equal(F.expect(hist(week), k, DAY(47)), 60, 'วันเสาร์');
  const out = hist([10, 10, 10, 10, 10, 10, 10, 10, 10, 10, [4], 10, 10, 10]); assert.equal(F.expect(out, { way: 'week' }, DAY(14)), 10); const all = hist(Array(12).fill([8])); assert.equal(F.expect(all, { way: 'week' }, DAY(12)), 8);
});
test('คำนวณ: ใช้ของใกล้หมดอายุก่อน ของที่หมดอายุก่อนวันนั้นใช้ไม่ได้ และปัดจำนวนให้สั่งได้จริง', () => {
  const need = [{ day: '2027-01-02', qty: 10 }, { day: '2027-01-03', qty: 10 }]; assert.deepEqual(F.cover([{ free: 30, exp: '2027-01-02' }], need), { short: 10, spoil: 20 }); assert.deepEqual(F.cover([{ free: 12, exp: null }, { free: 5, exp: '2027-01-02' }], need), { short: 3, spoil: 0 }); assert.deepEqual(F.cover([{ free: 50, exp: null, stop: '2027-01-02' }], need), { short: 10, spoil: 0 }); assert.deepEqual(F.cover([], []), { short: 0, spoil: 0 });
  assert.deepEqual([F.order(0, 'กก.'), F.order(1.2, 'กก.'), F.order(7.3, 'กก.'), F.order(2.01, 'กล่อง'), F.order(2.3, 'กล่อง'), F.order(0.02, 'ถาด')], [0, 1.5, 8, 2, 3, 1]);
});

test('แผงค้าอัจฉริยะ รอบ 6', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows; const has = (await q(`SELECT to_regclass('market.markdown') IS NOT NULL AS ok`))[0].ok;
  const SECRET = `fc-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex'); const files = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-'));
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', RATE_LIMIT_DISABLED: 'true', STORAGE_ROOT: files }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await q(`DELETE FROM market.switch WHERE category_code LIKE 'fresh_%'`); if (has) await q(`UPDATE market.flash SET status = 'closed', closed_at = now(), closed_by = 'test' WHERE status = 'live'`); if (has) await q('UPDATE market.setting SET stall_open = false, stall_order_open = false, promo_open = false'); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  const B0 = `http://127.0.0.1:${port}`; const call = async (tok, method, p, body, expect = 200) => { const r = await fetch(`${B0}${p}`, { method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); const x = await r.json().catch(() => null); assert.equal(r.status, expect, `${method} ${p} → ${r.status} ${JSON.stringify(x)}`); return x; };
  const ADMIN = jwt.sign({ subjectType: 'platform' }, SECRET); const org = (id) => jwt.sign({ subjectType: 'organization', subjectId: id }, SECRET); const orgs = [];
  const mkOrg = async (type, name, more = []) => { const id = crypto.randomUUID(); orgs.push(id); await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-74')`, [id, type, `${name} ${tag}`, String(crypto.randomInt(1e12, 9e12))]); for (const r of [type, ...more]) await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, r]); await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]); return id; };
  await q(`DELETE FROM market.switch WHERE category_code LIKE 'fresh_%'`); await call(ADMIN, 'PUT', '/admin/market/switches', { category_code: 'fresh_seafood', enabled: true });
  const SHOP = await mkOrg('InputSupplier', 'แผงกุ้งป้าแดง'); const A = org(SHOP); const BUY = await mkOrg('Buyer', 'ร้านอาหารหนึ่ง'); const B = org(BUY); const B2 = org(await mkOrg('Buyer', 'ร้านอาหารสอง')); const OTHER = org(await mkOrg('InputSupplier', 'แผงอื่น'));
  const s = (tok, m, u, b, e) => call(tok, m, `/market-seller${u}`, b, e || (m === 'POST' ? 201 : 200)); const M = (tok, m, u, b, e) => call(tok, m, `/market${u}`, b, e || 200); const D = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
  const br = (await s(A, 'POST', '/branches', { branch_code: 'M1', name: 'แผงป้าแดง', address: 'ถนนเอกชัย', province_code: 'TH-74', lat: 13.54, lng: 100.27, contact_name: 'ป้าแดง', contact_phone: '0812345678', service_provinces: [], pay_when: 'after', stall: { location_kind: 'market', market_name: 'ตลาดทะเลไทย', building: 'โซน B', stall_no: 'B12', trade_mode: 'ค้าส่งและค้าปลีก', product_group: 'อาหารทะเล', district_code: 'TH-74-01', listed: true } })).branch_id;
  const k = (await s(A, 'GET', '/me')).categories.find((c) => c.category_code === 'fresh_seafood'); const spec = Object.fromEntries(k.fields.filter((f) => f.required).map((f) => [f.key, f.type === 'number' ? 1 : f.type === 'choice' || f.options ? f.options[0] : f.type === 'bool' ? true : 'กุ้ง']));
  const mk = async (name, sku, tiers) => { const p = (await s(A, 'POST', '/products', { category_code: 'fresh_seafood', sku: `${sku}-${tag}`.toUpperCase(), name, unit: 'กก.', weight_kg: 1, temp_min_c: 0, temp_max_c: 4, spec, branch_ids: [br] })).product_id; await s(A, 'POST', `/products/${p}/prices`, { tiers }); await s(A, 'POST', `/products/${p}/status`, { status: 'active' }, 200); return p; };
  const shrimp = await mk('กุ้งขาว', 'sh', [{ min_qty: 1, unit_price: 190 }]); const squid = await mk('หมึกกล้วย', 'sq', [{ min_qty: 1, unit_price: 220 }]); const arrive = (n, lines, e) => s(A, 'POST', '/arrivals', { branch_id: br, request_id: `fc-${tag}-${n}`, lines: lines.map((l) => ({ expires_on: D(2), ...l })) }, e);
  const quote = (tok, p, qty, e = 201) => M(tok, 'POST', '/quotes', { lines: [{ product_id: p, branch_id: br, qty }], modes: { [br]: 'pickup' } }, e); const order = (tok, z, e = 201) => M(tok, 'POST', '/orders', { quote_id: z.quote_id }, e); const notes = async (id, kind = 'stall_new') => q('SELECT title, body, path FROM logistics.work_notice WHERE org_id = $1 AND work_kind = $2 ORDER BY notice_id', [id, kind]);

  const plan = async (qs = '', tok = A, e = 200) => s(tok, 'GET', `/plan-ahead?${qs}`, undefined, e); const of = (r, p) => r.products.find((z) => z.product_id === p); await q(`UPDATE market.branch SET open_days = '{0,1,2,3,4,5,6}' WHERE branch_id = $1`, [br]);
  /** ย้อนประวัติ: รับของตอนตี 5 แล้วขายหน้าแผงตอนเที่ยง เหลือ left */
  const past = async (p, ago, qty, left = 5) => {
    const d = D(-ago); const lot = (await q(`INSERT INTO market.lot (product_id, branch_id, lot_no, on_hand, expires_on, created_at) VALUES ($1, $2, $3, 0, $4::text::date, ($4::text || 'T05:00:00+07:00')::timestamptz) RETURNING lot_id`, [p, br, `H${ago}-${tag}`, d]))[0].lot_id; const mv = (kind, n, on, hh) => q(`INSERT INTO market.stock_move (lot_id, kind, qty, on_hand_after, reserved_after, actor, created_at) VALUES ($1, $2, $3, $4, 0, 'test', ($5::text || $6)::timestamptz)`, [lot, kind, n, on, d, `T${hh}:00:00+07:00`]); await mv('receive', qty + left, qty + left, '05'); if (!qty) return;
    const cs = (await q(`INSERT INTO market.counter_sale (org_id, branch_id, pay, total, request_id, paid_at, created_by, created_at) VALUES ($1, $2, 'cash', 1, $3, now(), 'test', ($4::text || 'T12:00:00+07:00')::timestamptz) RETURNING counter_id`, [SHOP, br, `h-${tag}-${p.slice(0, 6)}-${ago}`, d]))[0].counter_id; await q(`INSERT INTO market.counter_line (counter_id, seq, product_id, name, unit, qty, unit_price, amount, lots) VALUES ($1, 1, $2, 'x', 'กก.', $3, 1, 1, '[]')`, [cs, p, qty]); await mv('sale', -qty, left, '12'); if (left) await mv('damage', -left, 0, '20');
  };
  await t.test('ข้อมูลไม่พอ: บอกว่าไม่มีข้อมูลพอ · เห็นเฉพาะร้านตัวเอง · ตัวเลือกผิดไม่รับ', async () => {
    const r = await plan(); assert.deepEqual([r.branch_id, r.products.length, of(r, shrimp).state, of(r, shrimp).days_known, 'forecast' in of(r, shrimp)], [br, 2, 'no_data', 0, false]); assert.deepEqual((await plan('', OTHER)).products, []); await plan(`branch_id=${br}`, OTHER, 404); await plan('days=7', A, 400); await plan('start=x', A, 400);
  });
  await t.test('ขายวันละ 20 กก.: พรุ่งนี้ต้องมี 20 หักของที่ว่าง · คนสั่งไว้แล้วไม่นับซ้ำ · ของหมดวันหนึ่งไม่ทำให้คาดต่ำ · ของเสียแสดง', async () => {
    for (let i = 14; i >= 1; i -= 1) await past(shrimp, i, i === 3 ? 6 : 20, i === 3 ? 0 : 2); // eslint-disable-line no-await-in-loop
    let r = of(await plan('start=next'), shrimp); assert.deepEqual([r.state, r.days_known, r.out_days, r.forecast, r.need, r.free, r.plan[0].day, r.waste_30], ['need', 14, 1, 20, 20, 0, D(1), 26]); assert.deepEqual([r.last.day, r.last.guess, r.last.sold], [D(-1), 20, 20]); assert.ok(r.low <= 20 && r.high >= 20);
    await arrive(1, [{ product_id: shrimp, qty: 8, expires_on: D(5) }]); r = of(await plan('start=next'), shrimp); assert.deepEqual([r.free, r.need], [8, 12]); const z = await quote(B, shrimp, 5); const id = (await order(B, z)).sales[0].sale_id; await s(A, 'POST', `/orders/${id}/confirm`, {}, 200); await q('UPDATE market.sale SET deliver_date = $2 WHERE sale_id = $1', [id, D(1)]); r = of(await plan('start=next'), shrimp); assert.deepEqual([r.plan[0].booked, r.free, r.need], [5, 3, 12], 'สั่งไว้ 5 กันของแล้ว เหลือต้องหา 15 มีว่าง 3');
    r = of(await plan('start=next&days=3'), shrimp); assert.deepEqual([r.forecast, r.need, r.plan.length], [60, 52, 3]); r = of(await plan('start=today'), shrimp); assert.deepEqual([r.plan[0].day, r.partial, r.need], [D(0), true, 17]);
  });
  await t.test('วันหยุดของร้านข้ามไป · วันที่ไม่มีของไม่นับว่าขายไม่ได้ · ของจะหมดอายุก่อนบอกล่วงหน้า', async () => {
    await q(`INSERT INTO market.day_off (branch_id, off_date, reason, created_by) VALUES ($1, $2, 'หยุดทดสอบ', 'test')`, [br, D(1)]); assert.equal((await plan('start=next')).targets[0], D(2)); await q('DELETE FROM market.day_off WHERE branch_id = $1', [br]);
    for (const i of [24, 23, 22, 21, 20, 12, 11, 10, 9, 8, 2, 1]) await past(squid, i, 4, 3); // eslint-disable-line no-await-in-loop
    let r = of(await plan('start=next'), squid); assert.deepEqual([r.days_known, r.forecast], [12, 4]); await arrive(2, [{ product_id: squid, qty: 30, expires_on: D(1) }]); r = of(await plan('start=next'), squid); assert.deepEqual([r.state, r.need, r.spoil], ['ok', 0, 26]);
  });
});
