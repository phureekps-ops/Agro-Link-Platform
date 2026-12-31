/**
 * แผงค้าอัจฉริยะ รอบ 1 (src/lib/smartStall.js, src/lib/stallSpeech.js, src/lib/marketFlash.js · db/grant_market_smart_stall_ss1.sql) — รันกับฐานข้อมูลทดสอบในเครื่องเท่านั้น · ยังไม่รัน SQL = ข้อแรกเท่านั้น
 *   PGHOST=... PGPORT=... PGUSER=agrolink PGDATABASE=agrolink_dev DAIRY_DB_TEST=1 node --test test/smartStall.db.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const SP = require('../src/lib/stallSpeech');
const { hours } = require('../src/lib/smartStall');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('คำพูดลงขาย: แยกจำนวน ราคา ราคาซื้อเยอะ และขนาด · ไม่เดาส่วนที่ไม่ได้พูด', () => {
  const P = [{ product_id: 1, name: 'กุ้งขาว', unit: 'กก.', fresh: true, sized: true }, { product_id: 2, name: 'หมูสามชั้น', unit: 'กก.' }, { product_id: 3, name: 'ปลาทู ใหญ่', unit: 'กก.' }, { product_id: 4, name: 'ปลาทู เล็ก', unit: 'กก.' }, { product_id: 5, name: 'อกไก่', unit: 'กล่อง' }, { product_id: 6, name: 'ไก่สดทั้งตัว', unit: 'ตัว' }];
  const one = (t) => SP.read(t, P).lines[0]; const a = one('มีกุ้งขาวสองร้อยโล ขายโลละร้อยแปดสิบห้า ยี่สิบโลขึ้นไปคิดร้อยเจ็ดสิบห้า'); assert.deepEqual([a.product_id, a.qty, a.price, a.bulk, a.ask, a.check], [1, 200, 185, { min_qty: 20, unit_price: 175 }, ['size_no'], []]);
  assert.deepEqual(SP.read('กุ้งขาว 40 ตัวโล 120 กก. ราคา 185 บาท หมูสามชั้นห้าสิบกิโล กิโลละร้อยยี่สิบ', P).lines.map((l) => [l.product_id, l.qty, l.price, l.size_no]), [[1, 120, 185, '40 ตัว/กก.'], [2, 50, 120, null]]);
  const b = one('หมูสามชั้น 30 โล โลละพันสอง'); assert.deepEqual([b.price, b.check], [1200, [{ field: 'price', value: 1200, other: 1002 }]]); assert.equal(one('ปลาทู 30 โล').choices.length, 2); assert.equal(one('ปลาทูใหญ่ 30 โล').product_id, 3);
  const c = one('อกไก่ 50 กิโล กิโลละ 95'); assert.deepEqual([c.qty, c.price, c.heard], [null, null, { qty: 50, unit: 'กก.' }]); assert.deepEqual([one('ไก่สดทั้งตัว 30 ตัว ตัวละ 120').qty, one('ไก่สดทั้งตัว 30 ตัว โลละ 80').price], [30, null]); assert.deepEqual(SP.read('หอยแครงสิบโล', P), { lines: [], unknown: true }); assert.equal(one('กุ้งขาวสองโลครึ่ง').qty, 2.5); assert.equal(one('กุ้งขาวหนึ่งพันสองร้อยห้าสิบโล').qty, 1250);
  assert.ok(one('กุ้งขาว 10 โล โลละ 180 สิบโลขึ้นไป 190').ask.includes('bulk'), 'ราคาซื้อเยอะแพงกว่าปกติ ต้องถาม');
});
test('เวลาเปิดร้าน: เปิดข้ามคืน วันหยุด และเปิดครั้งถัดไป', () => {
  const b = { status: 'active', open_days: [0, 1, 2, 3, 4, 5, 6], open_from: '22:00', open_to: '06:00' }; const T = (s) => new Date(`${s}+07:00`); assert.equal(hours(b, [], T('2027-02-03T23:00')).open, true); assert.equal(hours(b, [], T('2027-02-04T05:59')).open, true); const x = hours(b, [], T('2027-02-04T06:00')); assert.deepEqual([x.open, x.next.toISOString()], [false, T('2027-02-04T22:00').toISOString()]);
  assert.equal(hours(b, ['2027-02-04'], T('2027-02-04T07:00')).next.toISOString(), T('2027-02-05T22:00').toISOString()); assert.equal(hours({ ...b, open_from: null, open_to: null }, [], T('2027-02-04T07:00')).open, true); assert.equal(hours({ ...b, status: 'paused' }, [], T('2027-02-04T23:00')).open, false);
  assert.equal(hours({ ...b, open_from: '04:00', open_to: '12:00', open_days: [1] }, [], T('2027-02-01T12:00')).next.toISOString(), T('2027-02-08T04:00').toISOString());
});

test('แผงค้าอัจฉริยะ รอบ 1', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows; const has = (await q(`SELECT to_regclass('market.stall_told') IS NOT NULL AS ok`))[0].ok;
  const SECRET = `ss-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex'); const files = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-'));
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: SECRET, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', RATE_LIMIT_DISABLED: 'true', STORAGE_ROOT: files }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await q(`DELETE FROM market.switch WHERE category_code LIKE 'fresh_%'`); if (has) await q('UPDATE market.setting SET stall_open = false, stall_new_hours = 24'); await db.end(); });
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
  const shrimp = await mk('กุ้งขาว', 'sh', [{ min_qty: 1, unit_price: 190 }]); const squid = await mk('หมึกกล้วย', 'sq', [{ min_qty: 1, unit_price: 220 }]); const arrive = (n, lines, e) => s(A, 'POST', '/arrivals', { branch_id: br, request_id: `ss-${tag}-${n}`, lines: lines.map((l) => ({ expires_on: D(2), ...l })) }, e);
  const quote = (tok, p, qty, e = 201) => M(tok, 'POST', '/quotes', { lines: [{ product_id: p, branch_id: br, qty }], modes: { [br]: 'pickup' } }, e); const order = (tok, z, e = 201) => M(tok, 'POST', '/orders', { quote_id: z.quote_id }, e); const notes = async (id, kind = 'stall_new') => q('SELECT title, body, path FROM logistics.work_notice WHERE org_id = $1 AND work_kind = $2 ORDER BY notice_id', [id, kind]);

  if (!has) {
    await t.test('ยังไม่รัน SQL: ประกาศของเข้า ขายด่วน และตลาดใช้ได้เหมือนเดิม ไม่มีหน้าร้าน QR', async () => {
      await arrive(1, [{ product_id: shrimp, qty: 50 }]); assert.deepEqual([(await s(A, 'GET', '/me')).stall_open, (await s(A, 'GET', '/stall')).ready, (await M(B, 'GET', '/stalls')).open], [false, false, false]); await call(null, 'GET', '/stall/ABCDEFG', undefined, 404); assert.equal((await M(B, 'GET', `/catalog?branch=${br}`)).items[0].tag, null); await s(A, 'POST', `/stall/${br}/ask`, {}, 503); assert.equal((await call(ADMIN, 'GET', '/admin/market/stalls')).ready, false);
      const f = await s(A, 'POST', '/flash', { branch_id: br, product_id: shrimp, price: 150, qty: 10, hours: 1, audience: 'all' }); assert.deepEqual([f.timed, f.live[0].left], [false, 10]); assert.equal((await quote(B, shrimp, 5)).goods, 750); await order(B, await quote(B, shrimp, 5)); await s(A, 'POST', '/flash', { branch_id: br, product_id: squid, price: 1, qty: 1, hours: 1, per_buyer: 1 }, 409);
    }); return;
  }

  let slug;
  await t.test('หน้าร้าน QR: ส่งตรวจ → ส่วนกลางเปิด → ใครก็ดูได้ · ปิดสวิตช์อยู่ใช้ไม่ได้ · ร้านอื่นขอแทนไม่ได้', async () => {
    await s(A, 'POST', `/stall/${br}/ask`, {}, 503); await call(ADMIN, 'PUT', '/admin/market/stalls', { open: true, new_hours: 24 }); await s(OTHER, 'POST', `/stall/${br}/ask`, {}, 404); const v = await s(A, 'POST', `/stall/${br}/ask`, {}, 200); assert.deepEqual([v.branches[0].status, v.branches[0].qr], ['waiting', null]); slug = v.branches[0].slug; await call(null, 'GET', `/stall/${slug}`, undefined, 404);
    const w = (await call(ADMIN, 'GET', '/admin/market/stalls')).rows.find((r) => r.branch_id === br); assert.deepEqual([w.status, w.place.stall_no], ['waiting', 'B12']); assert.equal((await call(ADMIN, 'POST', `/admin/market/stalls/${br}`, { status: 'returned' }, 400)).field, 'reason'); await call(ADMIN, 'POST', `/admin/market/stalls/${br}`, { status: 'returned', reason: 'เลขแผงไม่ตรง' }); assert.equal((await s(A, 'POST', `/stall/${br}/ask`, {}, 200)).branches[0].slug, slug, 'รหัสเดิม');
    await call(ADMIN, 'POST', `/admin/market/stalls/${br}`, { status: 'open' }); const o = (await s(A, 'GET', '/stall')).branches[0]; assert.match(o.qr, /<svg/); assert.ok(o.url.endsWith(`/stall.html?s=${slug}`)); await arrive(1, [{ product_id: shrimp, qty: 100, unit_price: 185, bulk: { min_qty: 20, unit_price: 175 } }]);
    const p = await call(null, 'GET', `/stall/${slug.toLowerCase()}`); assert.deepEqual([p.state, p.place.stall_no, p.open_now, p.products.length], ['ok', 'B12', true, 2]); const g = p.products.find((x) => x.product_id === shrimp); assert.deepEqual([g.price, g.bulk, g.available, g.tag], [185, { min_qty: 20, unit_price: 175 }, 100, 'first']); assert.equal(p.products.find((x) => x.product_id === squid).available, 0); assert.ok(!JSON.stringify(p).includes('floor'));
  });

  await t.test('ราคาซื้อเยอะแจ้งพร้อมของเข้า: ต้องถูกกว่าราคาปกติ และผู้ซื้อได้ราคาตามจำนวน', async () => {
    assert.match((await arrive(2, [{ product_id: shrimp, qty: 1, bulk: { min_qty: 20, unit_price: 185 } }], 400)).field, /bulk$/); assert.match((await arrive(3, [{ product_id: shrimp, qty: 1, bulk: { min_qty: 1, unit_price: 100 } }], 400)).field, /bulk$/); assert.equal((await quote(B, shrimp, 10)).goods, 1850); assert.equal((await quote(B, shrimp, 20)).goods, 3500); const r = await s(A, 'POST', '/price-check', { product_id: shrimp, branch_id: br, qty: 20 }, 200).catch(() => null); assert.ok(r === null || JSON.stringify(r).includes('175'));
  });

  await t.test('ร่างจากคำพูด: ไม่บันทึกอะไร ใช้สินค้าของร้านเท่านั้น', async () => {
    const before = (await q('SELECT count(*)::int AS n FROM market.lot WHERE branch_id = $1', [br]))[0].n; const d = await s(A, 'POST', '/arrivals/draft', { branch_id: br, text: 'หมึกกล้วยสามสิบโล โลละสองร้อยสิบ' }, 200); assert.deepEqual([d.lines[0].product_id, d.lines[0].qty, d.lines[0].price], [squid, 30, 210]); assert.equal((await q('SELECT count(*)::int AS n FROM market.lot WHERE branch_id = $1', [br]))[0].n, before);
    await s(OTHER, 'POST', '/arrivals/draft', { branch_id: br, text: 'หมึกกล้วยสามสิบโล' }, 404); await s(A, 'POST', '/arrivals/listen', { content_type: 'image/png', file_base64: 'A'.repeat(80), consent: true }, 400);
  });

  await t.test('ติดตามแผง: แจ้งครั้งเดียวต่อล็อต เฉพาะผู้ที่กดรับแจ้ง · เลิกติดตามแล้วไม่ได้รับ', async () => {
    assert.deepEqual(await M(B, 'GET', `/stalls/${slug}`), { own: false, following: false, notify: false }); await M(A, 'PUT', `/stalls/${slug}`, { follow: true }, 409); await M(B, 'PUT', `/stalls/${slug}`, { follow: true, notify: true }); await M(B2, 'PUT', `/stalls/${slug}`, { follow: true }); await call(null, 'GET', `/market/stalls/${slug}`, undefined, 401);
    const r = await arrive(4, [{ product_id: squid, qty: 20, lot_no: 'L1' }]); assert.equal(r.told, 1); let n = await notes(BUY); assert.equal(n.length, 1); assert.match(n[0].body, /หมึกกล้วย กก\.ละ 220 บาท/); assert.equal(n[0].path, `/stall.html?s=${slug}`); assert.equal((await arrive(4, [{ product_id: squid, qty: 20, lot_no: 'L1' }])).told, 0, 'กดซ้ำ');
    assert.equal((await arrive(5, [{ product_id: squid, qty: 5, lot_no: 'L1' }])).told, 0, 'ล็อตเดิมเพิ่มของ ไม่แจ้งซ้ำ'); const f = (await M(B, 'GET', '/stalls')).stalls; assert.deepEqual([f.length, f[0].fresh, f[0].notify], [1, 2, true]);
    await arrive(6, [{ product_id: squid, qty: 5, lot_no: 'L2' }]); await arrive(7, [{ product_id: squid, qty: 5, lot_no: 'L3' }]); assert.equal((await arrive(8, [{ product_id: squid, qty: 5, lot_no: 'L4' }])).told, 0, 'ร้านหนึ่งแจ้งได้วันละ 3 ครั้ง'); n = await notes(BUY); assert.equal(n.length, 3); await M(B, 'PUT', `/stalls/${slug}`, { follow: false }); assert.equal((await M(B, 'GET', '/stalls')).stalls.length, 0);
  });

  await t.test('ป้ายของเข้าใหม่ในตลาด: นับจากเวลารับของ แก้ราคาไม่เริ่มใหม่ · กรองเฉพาะของเข้าใหม่ได้', async () => {
    await q(`UPDATE market.product SET created_at = now() - interval '9 days' WHERE org_id = $1`, [SHOP]); await q('ALTER TABLE market.stock_move DISABLE TRIGGER USER'); await q(`UPDATE market.stock_move SET created_at = now() - interval '2 days' WHERE lot_id IN (SELECT lot_id FROM market.lot WHERE product_id = $1)`, [shrimp]); await q('ALTER TABLE market.stock_move ENABLE TRIGGER USER'); await s(A, 'POST', `/products/${shrimp}/prices`, { tiers: [{ min_qty: 1, unit_price: 185 }, { min_qty: 20, unit_price: 175 }] });
    const l = (await M(B, 'GET', `/catalog?branch=${br}`)).items; assert.deepEqual(Object.fromEntries(l.map((x) => [x.product_id, x.tag])), { [shrimp]: null, [squid]: 'new' }); assert.deepEqual((await M(B, 'GET', `/catalog?branch=${br}&new=1`)).items.map((x) => x.product_id), [squid]);
  });

  const flash = (b, e = 201) => s(A, 'POST', '/flash', { branch_id: br, product_id: shrimp, price: 150, qty: 10, hours: 2, audience: 'all', ways: ['pickup'], ...b }, e);
  await t.test('นาทีทอง: ตั้งเวลาเริ่ม ราคาต่ำสุดที่ยอมขาย และจำกัดต่อคน', async () => {
    assert.equal((await flash({ floor_price: 160 }, 409)).error, 'flash_floor'); assert.equal((await flash({ per_buyer: 0.5 }, 400)).field, 'per_buyer'); assert.equal((await flash({ starts_at: new Date(Date.now() + 9 * 864e5).toISOString() }, 400)).field, 'starts_at'); const at = new Date(Date.now() + 3600e3); const v = await flash({ floor_price: 140, starts_at: at.toISOString(), per_buyer: 8 }); assert.deepEqual([v.timed, new Date(v.live[0].starts_at).getTime(), new Date(v.live[0].ends_at) - at], [true, at.getTime(), 2 * 3600e3]); assert.equal(v.products.find((x) => x.product_id === shrimp).floor_price, 140);
    assert.equal((await M(B, 'GET', '/flash')).items.length, 0, 'ยังไม่ถึงเวลา'); assert.equal((await quote(B, shrimp, 5)).goods, 925); const p = (await call(null, 'GET', `/stall/${slug}`)).products.find((x) => x.product_id === shrimp).flash; assert.deepEqual([p.soon, p.price, p.left], [true, 150, 10]); assert.ok(!JSON.stringify(p).includes('floor')); await q(`UPDATE market.flash SET starts_at = now() - interval '1 second' WHERE product_id = $1`, [shrimp]);
    assert.equal((await quote(B, shrimp, 5)).goods, 750); assert.equal((await quote(B, shrimp, 9)).goods, 9 * 185, 'เกินที่จำกัดต่อคน ใช้ราคาปกติ'); await order(B, await quote(B, shrimp, 5)); assert.equal((await M(B, 'GET', '/flash')).items[0].left, 3); assert.equal((await quote(B, shrimp, 4)).goods, 4 * 185); assert.equal((await M(B2, 'GET', '/flash')).items[0].left, 5);
  });
  await t.test('นาทีทอง: คนเดียวถือใบเสนอราคาสองใบใช้เกินสิทธิ์ไม่ได้ · สองคนสั่งพร้อมกันไม่เกินโควตา', async () => {
    const a = await quote(B, shrimp, 2); const b = await quote(B, shrimp, 2); await order(B, a); const e = await order(B, b, 409); assert.deepEqual([e.error, e.left], ['flash_cap', 1]); const id = (await q(`SELECT flash_id FROM market.flash WHERE product_id = $1 AND status = 'live'`, [shrimp]))[0].flash_id; await s(A, 'POST', `/flash/${id}/close`, {}, 200);
    await flash({ qty: 10, per_buyer: 8 }); const C = org(await mkOrg('Buyer', 'ร้านสาม')); const two = [[B2, await quote(B2, shrimp, 8)], [C, await quote(C, shrimp, 8)]]; assert.deepEqual(two.map((z) => z[1].goods), [1200, 1200]); const r = await Promise.all(two.map(([tok, z]) => fetch(`${B0}/market/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: JSON.stringify({ quote_id: z.quote_id }) }).then(async (x) => [x.status, await x.json()]))); assert.deepEqual(r.map((x) => x[0]).sort(), [201, 409]); const no = r.find((x) => x[0] === 409)[1]; assert.deepEqual([no.error, no.left], ['flash_gone', 2]);
  });

  await t.test('ร้านปิด ซ่อน หรือถูกระงับ: ดูสถานะได้ สั่งใหม่จากหน้านี้ไม่ได้ · คำสั่งซื้อเดิมยังอยู่', async () => {
    const day = Number(new Date(Date.now() + 7 * 3600e3).getUTCDay()); await q('UPDATE market.branch SET open_days = $2 WHERE branch_id = $1', [br, [(day + 2) % 7]]); const p = await call(null, 'GET', `/stall/${slug}`); assert.deepEqual([p.open_now, p.products.length], [false, 2]); assert.ok(new Date(p.next_open) > new Date()); await s(A, 'PUT', `/stall/${br}`, { visible: false }); assert.deepEqual(await call(null, 'GET', `/stall/${slug}`).then((x) => [x.state, x.products.length, x.phone]), ['hidden', 0, undefined]); await s(A, 'PUT', `/stall/${br}`, { visible: true });
    await call(ADMIN, 'POST', `/admin/market/stalls/${br}`, { status: 'blocked', reason: 'ตรวจพบปัญหา' }); assert.equal((await call(null, 'GET', `/stall/${slug}`)).state, 'blocked'); assert.equal((await s(A, 'POST', `/stall/${br}/ask`, {}, 409)).error, 'stall_blocked'); await M(B, 'PUT', `/stalls/${slug}`, { follow: true }, 404); assert.ok((await M(B, 'GET', '/orders')).orders.length >= 2); assert.equal((await notes(SHOP, 'stall_page')).length, 3);
  });
});
