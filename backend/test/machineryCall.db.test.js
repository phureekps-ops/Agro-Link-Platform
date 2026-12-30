/*
 * End-to-end: เรียกรถไถจากมือถือ + AI คัดรถมาให้พิจารณา (grant_machinery_call_mb2.sql) — real HTTP API + real PostgreSQL + ค่าย AI จำลอง
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง · ฐานที่ยังไม่รัน SQL นี้ = ทดสอบว่าการจองแบบเดิมยังใช้ได้
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);

test('เรียกรถไถจากมือถือ', { skip: SKIP }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const jwt = require('jsonwebtoken'); // eslint-disable-line global-require
  const db = new Client(); await db.connect(); const q = async (s, a) => (await db.query(s, a)).rows;
  const has = (await q(`SELECT to_regclass('marketplace.machinery_pick') IS NOT NULL AS ok`))[0].ok;
  const SECRET = `mc-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const tag = crypto.randomBytes(3).toString('hex');
  let queue = []; const got = [];
  const ai = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { got.push(b); const step = queue.shift() || { status: 500, body: {} }; res.writeHead(step.status || 200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(step.body)); }); });
  await new Promise((r) => { ai.listen(0, '127.0.0.1', r); });
  const choose = (picks) => ({ body: { candidates: [{ content: { role: 'model', parts: [{ functionCall: { id: 'c', name: 'choose', args: { picks } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100 } } });
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: SECRET, RATE_LIMIT_DISABLED: 'true', GEMINI_API_KEY: `test-key-${crypto.randomBytes(12).toString('hex')}`, GEMINI_TEST_BASE: `http://127.0.0.1:${ai.address().port}`, GEMINI_TEST_TIMEOUT: '1500' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); ai.closeAllConnections(); ai.close(); if (has) await q('UPDATE procurement.machinery_fee_setting SET ai_open = false, ai_daily = 10, ai_budget_usd = 5'); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  const call = async (tok, method, p, body, expect = 200) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: body === undefined ? undefined : JSON.stringify(body) }); const x = await r.json().catch(() => null); assert.equal(r.status, expect, `${method} ${p} → ${r.status} ${JSON.stringify(x)}`); return x; };
  const ADMIN = jwt.sign({ subjectType: 'platform' }, SECRET);
  // จังหวัดสมมุติของชุดทดสอบ: ไม่ปนกับผู้ให้บริการของชุดอื่น
  const PROV = `TH-${70 + crypto.randomInt(0, 7)}`; const DIST = `${PROV}-01`;
  const mk = async (name, price, regions = [PROV]) => {
    const id = crypto.randomUUID(); await q(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, 'MachineryService', $2, $3, 'Verified', $4)`, [id, `${name} ${tag}`, String(crypto.randomInt(1e12, 9e12)), PROV]);
    await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]); await q(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'MachineryService', 'Verified') ON CONFLICT DO NOTHING`, [id]);
    await q(`INSERT INTO partner.vendor_profile (org_id, business_registration_no, commercial_status) VALUES ($1, $2, 'active') ON CONFLICT DO NOTHING`, [id, `M${id.slice(0, 12)}`]);
    const tok = jwt.sign({ subjectType: 'organization', subjectId: id }, SECRET); await call(tok, 'PUT', '/machinery/rate-card', { prices: { plow_rough: price, trucking: 9 } }); await call(tok, 'PUT', '/machinery/service-regions', { service_regions: regions });
    const l = await q(`SELECT listing_id, service_key FROM marketplace.service_listing WHERE org_id = $1`, [id]); return { id, tok, plow: l.find((x) => x.service_key === 'plow_rough').listing_id, truck: l.find((x) => x.service_key === 'trucking').listing_id, name: `${name} ${tag}` };
  };
  const farmer = async (name) => {
    const id = crypto.randomUUID(); await q(`INSERT INTO identity.farmer (farmer_id, national_id_hash, full_name, phone, region_code, trust_score, status, farmer_code) VALUES ($1, $2, $3, $4, $5, 50, 'active', $6)`, [id, crypto.randomBytes(16).toString('hex'), `${name} ${tag}`, `08${String(crypto.randomInt(1e8)).padStart(8, '0')}`, PROV, `F${tag}${crypto.randomBytes(3).toString('hex')}`]);
    await q(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('farmer', $1, 'farmer.self') ON CONFLICT DO NOTHING`, [id]); return { id, tok: jwt.sign({ subjectType: 'farmer', subjectId: id }, SECRET) };
  };
  const plot = async (f, status = 'active') => (await q(`INSERT INTO registry.production_unit (owner_farmer_id, unit_type, gps_boundary, area_rai, commodity_code, season_id, status) VALUES ($1, 'Plot', ST_GeomFromText('POLYGON((103.30 16.20, 103.31 16.20, 103.31 16.21, 103.30 16.21, 103.30 16.20))', 4326), 12, 'RICE_JASMINE', 'S1', $2) RETURNING unit_id`, [f.id, status]))[0].unit_id;
  const cheap = await mk('รถถูกใหม่', 200); const good = await mk('รถเก่งงาน', 240, [DIST]); const dear = await mk('รถแพง', 330); const far = await mk('รถจังหวัดอื่น', 100, ['TH-96']);
  const F = await farmer('ทองดี'); const G = await farmer('คนอื่น'); const book = (f, b, e = 201) => call(f.tok, 'POST', '/farmer/machinery-bookings', b, e); const mine = async (f, id) => (await call(f.tok, 'GET', '/farmer/machinery-bookings')).find((x) => x.booking_id === id);
  const notices = (id) => q('SELECT org_id, farmer_id, title, body, path FROM logistics.work_notice WHERE work_id = $1 ORDER BY notice_id', [id]);

  if (!has) {
    await t.test('ยังไม่รัน SQL: จอง รับงาน และคัดรถตามเกณฑ์ ใช้ได้แบบเดิม', async () => {
      assert.equal((await call(F.tok, 'GET', '/farmer/machinery-start')).ready, false); const b = await book(F, { listing_id: cheap.plow, preferred_date: day(2), quantity: 5, quantity_note: '5 ไร่', place_lat: 16, place_lng: 103 }); assert.equal(b.quantity_note, '5 ไร่');
      await call(cheap.tok, 'POST', `/machinery/bookings/${b.booking_id}/accept`, { phone: '0812345678' }); const v = await mine(F, b.booking_id); assert.equal(v.status, 'Accepted'); assert.equal(v.provider_phone, undefined); assert.equal((await call(cheap.tok, 'GET', '/machinery/bookings')).length, 1);
      const r = await call(F.tok, 'POST', '/farmer/machinery-picks', { service_key: 'plow_rough', preferred_date: day(2), province_code: PROV }); assert.equal(r.by_ai, false); assert.equal(r.pick_id, null); assert.ok(r.picks.length >= 1); assert.equal(await call(ADMIN, 'GET', '/admin/machinery-fees/ai'), null); await call(ADMIN, 'PUT', '/admin/machinery-fees/ai', { ai_open: true, ai_daily: 5, ai_budget_usd: 1 }, 409);
    });
    return;
  }

  await t.test('หน้าเริ่ม: เห็นเฉพาะแปลงของตัวเองที่ยังใช้งาน พร้อมตำแหน่ง', async () => {
    const u = await plot(F); await plot(F, 'inactive'); await plot(G); const s = await call(F.tok, 'GET', '/farmer/machinery-start'); assert.equal(s.ready, true); assert.equal(s.province_code, PROV); assert.deepEqual(s.plots.map((p) => p.unit_id), [u]); assert.equal(Number(s.plots[0].area_rai), 12); assert.ok(Math.abs(s.plots[0].lat - 16.205) < 0.01);
    await call(cheap.tok, 'GET', '/farmer/machinery-start', undefined, 403);
  });

  await t.test('เรียกรถ: ยอดประมาณคิดจากราคาที่ประกาศ ตำแหน่งมาจากแปลง แจ้งเจ้าของรถ และไม่รับข้อมูลที่ผิด', async () => {
    const u = (await call(F.tok, 'GET', '/farmer/machinery-start')).plots[0].unit_id; const o = { listing_id: good.plow, preferred_date: day(3), quantity: 12 };
    for (const [x, e] of [[{ quantity: -1 }, 'invalid_quantity'], [{ quantity: 'abc' }, 'invalid_quantity'], [{ place_lat: 51, place_lng: 0 }, 'invalid_place'], [{ place_lat: 16 }, 'invalid_place'], [{ place_note: 'ก'.repeat(301) }, 'invalid_place_note'], [{ unit_id: crypto.randomUUID() }, 'unit_not_found'], [{ unit_id: 'x' }, 'unit_not_found'], [{ preferred_date: day(-1) }, 'invalid_preferred_date']]) assert.equal((await book(F, { ...o, ...x }, 400)).error, e); // eslint-disable-line no-await-in-loop
    assert.equal((await book(G, { ...o, unit_id: u }, 400)).error, 'unit_not_found', 'ใช้แปลงของคนอื่นไม่ได้'); assert.equal((await call(F.tok, 'GET', '/farmer/machinery-bookings')).length, 0, 'ข้อมูลผิดไม่ทิ้งคำขอค้าง');
    const b = await book(F, { ...o, unit_id: u, est_total: 1, place_note: 'หลังวัด' }); assert.equal(Number(b.est_total), 2880); assert.equal(b.quantity_note, '12 ไร่'); assert.ok(Math.abs(b.place_lat - 16.205) < 0.01);
    const n = await notices(b.booking_id); assert.equal(n.length, 1); assert.equal(n[0].org_id, good.id); assert.match(n[0].body, /2,880 บาท/); assert.ok(!/08\d{8}|หลังวัด|16\.2/.test(n[0].title + n[0].body), 'ข้อความแจ้งไม่มีเบอร์และตำแหน่ง');
    const v = (await call(good.tok, 'GET', '/machinery/bookings')).find((x) => x.booking_id === b.booking_id); assert.equal(v.place_note, 'หลังวัด'); assert.equal((await call(cheap.tok, 'GET', '/machinery/bookings')).length, 0);
    const k = await book(G, { listing_id: good.truck, preferred_date: day(3), quantity: 4 }); assert.equal(k.est_total, null, 'บาท/ตัน-กม. ไม่รู้ระยะทาง จึงไม่คิดยอด'); await call(G.tok, 'POST', `/farmer/machinery-bookings/${k.booking_id}/cancel`, {}); assert.match((await notices(k.booking_id)).at(-1).title, /ยกเลิก/);
  });

  await t.test('เจ้าของรถรับงานพร้อมเบอร์: เกษตรกรเห็นเบอร์หลังรับงานเท่านั้น · เบอร์เดิมใช้ต่อได้ · ปฏิเสธและงานเสร็จแจ้งเกษตรกร', async () => {
    const [b] = await call(good.tok, 'GET', '/machinery/bookings?status=Requested'); const id = b.booking_id; assert.equal((await mine(F, id)).provider_phone, null);
    assert.equal((await call(good.tok, 'POST', `/machinery/bookings/${id}/accept`, { phone: '12' }, 400)).error, 'invalid_provider_phone'); assert.equal((await mine(F, id)).status, 'Requested', 'เบอร์ผิด = ยังไม่รับงาน'); await call(cheap.tok, 'POST', `/machinery/bookings/${id}/accept`, { phone: '0812345678' }, 404);
    await call(good.tok, 'POST', `/machinery/bookings/${id}/accept`, { phone: '081-234 5678' }); assert.equal((await mine(F, id)).provider_phone, '0812345678'); assert.equal((await call(good.tok, 'GET', '/machinery/dashboard')).farmer_phone, '0812345678'); const n = await notices(id); assert.equal(n.at(-1).farmer_id, F.id); assert.match(n.at(-1).title, /รับงานแล้ว/); assert.ok(!n.at(-1).body.includes('0812345678'));
    await call(good.tok, 'POST', `/machinery/bookings/${id}/accept`, {}, 409); assert.equal((await notices(id)).length, n.length, 'กดซ้ำไม่แจ้งซ้ำ');
    const b2 = await book(F, { listing_id: good.plow, preferred_date: day(3), quantity: 1 }); await call(good.tok, 'POST', `/machinery/bookings/${b2.booking_id}/accept`, {}); assert.equal((await mine(F, b2.booking_id)).provider_phone, '0812345678'); await call(good.tok, 'POST', `/machinery/bookings/${b2.booking_id}/complete`, { amount: 240, completed_on: day(0) }); assert.match((await notices(b2.booking_id)).at(-1).body, /240 บาท/);
    const b3 = await book(F, { listing_id: dear.plow, preferred_date: day(3), quantity: 1 }); await call(dear.tok, 'POST', `/machinery/bookings/${b3.booking_id}/decline`, { reason: 'คิวเต็ม' }); assert.match((await notices(b3.booking_id)).at(-1).body, /คิวเต็ม/);
  });

  const ask = (f, o = {}, e = 200) => call(f.tok, 'POST', '/farmer/machinery-picks', { service_key: 'plow_rough', preferred_date: day(3), quantity: 12, province_code: PROV, district_code: DIST, ...o }, e);
  await t.test('ปิด AI: ระบบคัดตามเกณฑ์ เหตุผลมาจากข้อมูลจริง ไม่อ้างว่าเป็น AI และไม่เรียกค่าย AI', async () => {
    const r = await ask(F); assert.equal(r.by_ai, false); assert.equal(got.length, 0); const ids = r.picks.map((p) => p.listing_id); assert.ok(!ids.includes(far.plow), 'นอกพื้นที่ไม่ถูกคัด'); assert.deepEqual(new Set(ids), new Set([cheap.plow, good.plow, dear.plow]));
    const g = r.picks.find((p) => p.listing_id === good.plow); assert.ok(g.reasons.some((x) => /อำเภอนี้/.test(x))); assert.ok(g.reasons.some((x) => /เสร็จแล้ว 1 งาน/.test(x))); assert.ok(g.watch.some((x) => /รับงานไว้แล้ว 1 งาน/.test(x)));
    const c = r.picks.find((p) => p.listing_id === cheap.plow); assert.ok(c.reasons.some((x) => /ต่ำสุด/.test(x))); assert.ok(c.watch.some((x) => /ยังไม่มีงาน/.test(x))); assert.ok(r.picks.find((p) => p.listing_id === dear.plow).watch.some((x) => /สูงกว่าค่ากลาง 38%/.test(x)));
    assert.ok(!(await ask(F, { skip_org_ids: [cheap.id] })).picks.some((p) => p.listing_id === cheap.plow)); assert.deepEqual((await ask(F, { service_key: 'awd_sensor_rental' })).picks, []); await ask(F, { service_key: "x'; --" }, 400); await ask(F, { preferred_date: day(-1) }, 400); await ask(F, { province_code: 'กทม' }, 400); await call(cheap.tok, 'POST', '/farmer/machinery-picks', {}, 403);
  });

  await t.test('เปิด AI: เรียงตาม AI · เหตุผลที่ไม่จริงถูกตัดออก · ข้อควรรู้ซ่อนไม่ได้ · ไม่ส่งชื่อ เบอร์ หรือตำแหน่งออกไป', async () => {
    const put = (o, e = 200) => call(ADMIN, 'PUT', '/admin/machinery-fees/ai', { ai_open: true, ai_daily: 5, ai_budget_usd: 5, ...o }, e); await put({ ai_daily: 0 }, 400); await put({ ai_open: 'yes' }, 400); await put({ ai_budget_usd: -1 }, 400); await call(F.tok, 'PUT', '/admin/machinery-fees/ai', {}, 403); assert.equal((await put()).ai_open, true);
    const order = async () => { queue = [choose([{ id: 'A', reasons: [] }])]; await ask(G); return JSON.parse(JSON.parse(got.at(-1)).contents[0].parts[0].text).candidates; }; const cand = await order(); const idOf = (price) => cand.find((x) => x.price_per_unit === price).id;
    queue = [choose([{ id: idOf(330), reasons: ['cheapest', 'experienced', 'แต่งเอง'] }, { id: idOf(330), reasons: [] }, { id: 'Z', reasons: [] }, { id: idOf(240), reasons: ['experienced'] }])]; const r = await ask(F);
    assert.equal(r.by_ai, true); assert.deepEqual(r.picks.map((p) => p.listing_id), [dear.plow, good.plow]); assert.ok(!r.picks[0].reasons.some((x) => /ต่ำสุด|เสร็จแล้ว|แต่ง/.test(x))); assert.ok(r.picks[0].watch.some((x) => /38%/.test(x))); assert.deepEqual(r.picks[1].reasons, ['ทำงานผ่านระบบเสร็จแล้ว 1 งาน']);
    const sent = got.join('\n'); for (const no of [cheap.name, good.name, dear.name, tag, good.id, good.plow, F.id, '0812345678', 'หลังวัด', PROV, '16.20']) assert.ok(!sent.includes(no), `ห้ามส่ง ${no}`);
    const b = await book(F, { listing_id: dear.plow, preferred_date: day(3), quantity: 2, pick_id: r.pick_id }); const rep = await call(ADMIN, 'GET', '/admin/machinery-fees/ai'); assert.ok(rep.shown >= 2 && rep.booked >= 1 && rep.took_first >= 1); assert.ok(rep.ai_spent_usd > 0); assert.equal((await q('SELECT booking_id FROM marketplace.machinery_pick WHERE pick_id = $1', [r.pick_id]))[0].booking_id, b.booking_id);
    const r2 = await ask(G, { skip_org_ids: [cheap.id, dear.id] }); const n = got.length; assert.equal(r2.by_ai, false); assert.equal(r2.picks.length, 1); assert.equal(got.length, n, 'มีรายเดียวไม่ต้องเรียก AI'); await book(G, { listing_id: good.plow, preferred_date: day(4), pick_id: r.pick_id }); assert.equal((await q('SELECT booking_id FROM marketplace.machinery_pick WHERE pick_id = $1', [r.pick_id]))[0].booking_id, b.booking_id, 'ใช้ชุดที่คัดให้คนอื่นไม่ได้');
  });

  await t.test('AI ล่ม ตอบผิดรูปแบบ ครบโควตา หรือเกินงบ: ระบบคัดแทนทันที เกษตรกรไม่เห็นข้อผิดพลาด', async () => {
    const H = await farmer('โควตา'); queue = [{ status: 500, body: {} }]; let r = await ask(H); assert.deepEqual([r.by_ai, r.picks.length], [false, 3]); queue = [{ body: { candidates: [{ content: { parts: [{ text: 'เลือก A' }] }, finishReason: 'STOP' }] } }]; r = await ask(H); assert.deepEqual([r.by_ai, r.picks.length], [false, 3]); queue = [choose([{ id: 'Q', reasons: [] }])]; assert.equal((await ask(H)).by_ai, false);
    queue = [choose([{ id: 'A', reasons: [] }]), choose([{ id: 'A', reasons: [] }]), choose([{ id: 'A', reasons: [] }])]; assert.equal((await ask(H)).by_ai, true); assert.equal((await ask(H)).by_ai, true); const n = got.length; assert.equal((await ask(H)).by_ai, false); assert.equal(got.length, n, 'ครบ 5 ครั้งต่อวัน');
    await call(ADMIN, 'PUT', '/admin/machinery-fees/ai', { ai_open: true, ai_daily: 5, ai_budget_usd: 0 }); const K = await farmer('งบหมด'); assert.equal((await ask(K)).by_ai, false); assert.equal(got.length, n, 'เกินงบไม่เรียก AI');
    assert.ok(!/TypeError|unhandled/i.test(log), log.slice(-800));
  });
});
