/*
 * ระบบขนส่งรวม ช่วง 6 (db/grant_logistics_hub_lg6.sql · lib/multiStop.js hub.js · routes/hub.js transportJobs.js) — real HTTP API + real PostgreSQL
 * เกณฑ์: O11 (สหกรณ์รับและส่งสินค้า) · M10 (รวมหลายออเดอร์ตามเงื่อนไข) · T05 (500/800/700 → เหลือ 1,500/700/0 · เกินล็อตปฏิเสธ) · รันเฉพาะ DAIRY_DB_TEST=1
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MS = require('../src/lib/multiStop');
const LS = require('../src/lib/logisticsStaff');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const PNG = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64')}`;

test('ลำดับจุด: สั้นที่สุดโดยรับก่อนส่งเสมอ · ยอดคงเหลือหลังทุกจุด', () => {
  const x = [0, 30, 10, 20]; const km = x.map((a) => x.map((b) => Math.abs(a - b)));
  assert.deepEqual(MS.shortest(km, [[0, 1], [0, 2], [0, 3]], 0), [0, 2, 3, 1]);
  const y = [50, 0, 60]; const o = MS.shortest(y.map((a) => y.map((b) => Math.abs(a - b))), [[0, 2], [1, 2]]);
  assert.equal(o[2], 2, 'จุดส่งอยู่หลังจุดรับทั้งสอง'); assert.deepEqual(o, [1, 0, 2]);
  const plan = { lots: [{ lot_no: 'a', quantity: 2000, weight_tons: 20, unit: 'ลัง' }], stops: [{ kind: 'pickup', lots: { a: 2000 } }, { kind: 'delivery', lots: { a: 500 } }, { kind: 'delivery', lots: { a: 800 } }, { kind: 'delivery', lots: { a: 700 } }] };
  assert.deepEqual(MS.loads(plan).map((l) => l.total), [2000, 1500, 700, 0]); assert.deepEqual(MS.unbalanced(plan), []);
});
test('เจ้าหน้าที่ศูนย์: รับเข้าและจัดรถออกได้ · เปิด/ปิดศูนย์ รับงานขนส่ง และดูการเงินไม่ได้', () => {
  const r = 'logistics.hub'; const id = crypto.randomUUID();
  for (const [m, p, ok] of [['GET', '/hub/hubs', true], ['POST', `/hub/hubs/${id}/receipts`, true], ['POST', `/hub/hubs/${id}/dispatch`, true], ['POST', `/hub/stops/${id}/receive`, true], ['POST', `/hub/lots/${id}/check`, true], ['POST', '/hub/hubs', false], ['POST', `/hub/hubs/${id}/close`, false], ['POST', `/transport-network/carrier/jobs/${id}/accept`, false], ['GET', '/transport-network/carrier/fees', false]]) assert.equal(LS.allowed(r, m, p), ok, `${m} ${p}`);
  assert.equal(LS.allowed('logistics.viewer', 'POST', `/hub/hubs/${id}/receipts`), false);
});

test('ระบบขนส่งรวม ช่วง 6: หลายจุดส่ง รวมออเดอร์ ศูนย์สหกรณ์', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client(); await db.connect();
  const JWT_SECRET = `hb-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 20000); const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `hb-${port}`), OSRM_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; const mine = []; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { await db.query(`UPDATE logistics.carrier_vehicle SET status = 'inactive' WHERE org_id = ANY($1::uuid[])`, [mine]).catch(() => {}); if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);
  async function call(token, method, p, body, expect = 200) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text(); let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 400)}`); return json;
  }
  const tag = crypto.randomBytes(3).toString('hex'); const num = 1000 + crypto.randomInt(8000);
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`, [id, type, `${name} ${tag}`, `H${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    mine.push(id); return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const T = '/transport-network'; const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  for (const vc of ['pickup', '6w', '10w', 'trailer', '10w_reefer']) await db.query(`INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, base_price, price_per_km, created_by) SELECT $1, 0, 1500, 20, 'hub-test' WHERE NOT EXISTS (SELECT 1 FROM procurement.freight_pricing_rule WHERE active AND vehicle_class = $1)`, [vc]);
  const S = await org('Buyer', 'ผู้ส่งผลไม้'); const CO = await org('Cooperative', 'สหกรณ์ศูนย์'); const X = await org('Cooperative', 'สหกรณ์อื่น'); const A = await org('Logistics', 'ผู้ขนส่ง');
  const truck = await call(A.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Trailer', license_plate: `70-${num}`, plate_province: 'หนองคาย', wheel_class: 'trailer', capacity_ton: 32 }, 201);
  const drv = (await call(A.tok, 'POST', '/logistics/drivers', { full_name: 'นายหลายจุด', phone: '0811111111', license_no: `HB${tag}`, license_expires_on: day(400) }, 201)).driver_id;
  const PL = {
    nk: { name: 'ด่านหนองคาย', address: 'ลานหนองคาย', province: 'หนองคาย', lat: 17.8783, lng: 102.742, contact_name: 'ผู้ส่ง', contact_phone: '0811111111' },
    ud: { name: 'ตลาดอุดร', address: 'ตลาดเมืองทอง', province: 'อุดรธานี', lat: 17.4138, lng: 102.787, contact_name: 'คุณอุดร', contact_phone: '0822222222' },
    kk: { name: 'ตลาดขอนแก่น', address: 'ตลาดศรีเมืองทอง', province: 'ขอนแก่น', lat: 16.4322, lng: 102.8236, contact_name: 'คุณขอนแก่น', contact_phone: '0833333333' },
    kr: { name: 'ตลาดโคราช', address: 'ตลาดสุรนคร', province: 'นครราชสีมา', lat: 14.9799, lng: 102.0978, contact_name: 'คุณโคราช', contact_phone: '0844444444' },
  };
  let dayNo = 5; const next = () => { dayNo += 1; return day(dayNo); };
  const LOTS = [['AP', 'แอปเปิล', 800, 8], ['OR', 'ส้ม', 700, 7], ['PE', 'สาลี่', 500, 5]].map(([lot_no, product, quantity, weight_tons]) => ({ lot_no, product, quantity, unit: 'ลัง', weight_tons, cargo_type: 'vegetable_fruit' }));
  const drop = (p, a, o, e) => ({ kind: 'delivery', ...PL[p], lots: [{ lot_no: 'AP', quantity: a }, { lot_no: 'OR', quantity: o }, { lot_no: 'PE', quantity: e }] });
  const fruit = (extra = {}) => ({ lots: LOTS, stops: [{ kind: 'pickup', ...PL.nk }, drop('ud', 200, 200, 100), drop('kk', 350, 250, 200), drop('kr', 250, 250, 200)], vehicle_class: 'trailer', pickup_date: next(), pickup_time_from: '06:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'fixed', ...extra });
  const job = async (id) => (await db.query('SELECT * FROM procurement.transport_job WHERE job_id = $1', [id])).rows[0];
  const ofMine = async (tok, id) => (await call(tok, 'GET', `${T}/jobs/mine`)).find((j) => j.job_id === id);
  /** ผู้ขนส่ง A รับงานจากกระดานและจัดรถ */
  const take = async (id) => {
    await db.query(`UPDATE logistics.dispatch_offer SET status = 'withdrawn', responded_at = now(), responded_by = 'system' WHERE job_id = $1 AND status = 'offered'`, [id]); await db.query(`UPDATE logistics.dispatch_run SET status = 'board', tier = 'national', board_at = now() WHERE job_id = $1`, [id]);
    await call(A.tok, 'POST', `${T}/carrier/jobs/${id}/accept`, {}); return call(A.tok, 'POST', `${T}/carrier/jobs/${id}/assign`, { carrier_vehicle_id: truck.carrier_vehicle_id, driver_id: drv });
  };
  const step = (id, status, body = {}, code = 200) => call(A.tok, 'POST', `${T}/carrier/jobs/${id}/status`, { status, ...body }, code);
  const at = (id, stop, body, code = 200) => call(A.tok, 'POST', `${T}/carrier/jobs/${id}/stops/${stop}/status`, body, code);
  const phone = async (tok, events) => { const r = await fetch(`${base}/driver-work/events`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Driver-Token': tok }, body: JSON.stringify({ events }) }); const j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j)); return j.results; };
  const works = async (tok) => (await fetch(`${base}/driver-work`, { headers: { 'X-Driver-Token': tok } })).json();
  const ev = (kind, id, data) => ({ event_id: crypto.randomUUID(), work_kind: 'transport_job', work_id: id, kind, recorded_at: new Date().toISOString(), data });

  await t.test('T05: ตู้ผสม 2,000 ลัง ส่ง 500/800/700 → เหลือ 1,500/700/0 · เกินล็อตปฏิเสธ · ผู้รับแต่ละจุดเห็นเฉพาะของตน', async () => {
    const over = fruit(); over.stops[1].lots[0].quantity = 300;
    const e = await call(S.tok, 'POST', `${T}/plan`, over, 400); assert.equal(e.error, 'lot_balance'); assert.deepEqual([e.lots[0].lot_no, e.lots[0].quantity, e.lots[0].delivered, e.lots[0].over], ['AP', 800, 900, true]);
    await call(S.tok, 'POST', `${T}/jobs/multi`, over, 400);
    const body = fruit(); const swapped = { ...body, optimize: true, stops: [body.stops[0], body.stops[3], body.stops[1], body.stops[2]] };
    const pv = await call(S.tok, 'POST', `${T}/plan`, swapped);
    assert.deepEqual(pv.stops.map((s) => s.province), ['หนองคาย', 'อุดรธานี', 'ขอนแก่น', 'นครราชสีมา'], 'เรียงจุดตามทาง'); assert.deepEqual(pv.stops.map((s) => s.left_total), [2000, 1500, 700, 0]); assert.ok(pv.ok, JSON.stringify(pv.checks));
    const extra = pv.quote.surcharges.find((s) => s.code === 'extra_stop'); assert.equal(extra.qty, 2, 'คิดค่าจุดส่งเพิ่ม 2 จุด');
    const j = await call(S.tok, 'POST', `${T}/jobs/multi`, body, 201); assert.equal(j.freight_price, pv.quote.freight_price);
    await db.query(`UPDATE logistics.dispatch_run SET status = 'board', tier = 'national', board_at = now() WHERE job_id = $1`, [j.job_id]);
    const seen = (await call(A.tok, 'GET', `${T}/carrier/jobs`)).open.find((o) => o.job_id === j.job_id); assert.deepEqual([seen.multi.lots.length, seen.multi.stops.length], [3, 4], 'เห็นทุกออเดอร์ก่อนรับงาน'); assert.ok(!JSON.stringify(seen).includes('คุณอุดร') && !JSON.stringify(seen).includes('0822222222'), 'ไม่เห็นผู้รับก่อนได้งาน');
    const link = (await take(j.job_id)).driver_token;
    let m = (await ofMine(S.tok, j.job_id)).multi; const [s0, s1, s2, s3] = m.stops;
    assert.equal((await at(j.job_id, s1.stop_id, { status: 'delivered' }, 409)).error, 'job_not_active');
    await step(j.job_id, 'picked_up'); assert.equal((await at(j.job_id, s1.stop_id, { status: 'delivered' }, 409)).error, 'depart_first'); await step(j.job_id, 'in_transit');
    assert.deepEqual((await step(j.job_id, 'delivered', {}, 409)).stops, [2, 3, 4]);
    let w = (await works(link)).works[0]; assert.deepEqual([w.multi.on_board, w.stops.length, w.next.length], [2000, 4, 0]);
    const lot = (s, no) => s.lots.find((l) => l.lot_no === no).lot_id; const bad = await at(j.job_id, s1.stop_id, { status: 'delivered', lots: [{ lot_id: lot(s1, 'AP'), good: 201 }] }, 409); assert.deepEqual([bad.error, bad.planned, bad.got], ['over_lot_quantity', 200, 201]);
    assert.equal((await at(j.job_id, s1.stop_id, { status: 'delivered', lots: [{ lot_id: lot(s1, 'AP'), good: 150 }] }, 400)).error, 'lot_quantity_mismatch');
    const [pf] = await phone(link, [ev('proof', j.job_id, { stage: 'delivery', stop_id: s1.stop_id, person_name: 'คุณอุดร', files: [{ kind: 'photo', data: PNG }] })]); assert.ok(pf.ok, JSON.stringify(pf));
    const send = ev('status', j.job_id, { stop_id: s1.stop_id, status: 'delivered', received_by: 'คุณอุดร' }); const [r1] = await phone(link, [send]); assert.deepEqual([r1.ok, r1.stop_status, r1.stops_left], [true, 'delivered', 2]); assert.equal((await phone(link, [send]))[0].duplicate, true);
    w = (await works(link)).works[0]; assert.equal(w.multi.on_board, 1500); assert.equal(w.proofs[0].stop_id, s1.stop_id);
    const see = await call(null, 'GET', `${T}/track/${s1.track_token}`); assert.deepEqual([see.status, see.can_confirm, see.lots.length, see.proofs.length], ['delivered', true, 3, 1]); assert.ok(!JSON.stringify(see).includes('โคราช'), 'ไม่เห็นจุดอื่น');
    const far = await call(null, 'GET', `${T}/track/${s3.track_token}`); assert.deepEqual([far.status, far.stops_before], ['in_transit', 1]); assert.ok(far.eta_at); assert.equal(far.proofs.length, 0);
    const [r2] = await phone(link, [ev('status', j.job_id, { stop_id: s2.stop_id, status: 'delivered', lots: [{ lot_id: lot(s2, 'AP'), good: 340, damaged: 6, rejected: 4, missing: 0 }] })]); assert.ok(r2.ok, JSON.stringify(r2));
    w = (await works(link)).works[0]; assert.equal(w.multi.on_board, 704, '700 + ของที่ผู้รับไม่รับ 4 ลังยังอยู่บนรถ');
    const inc = (await db.query(`SELECT code, detail FROM logistics.work_incident WHERE work_id = $1`, [j.job_id])).rows; assert.equal(inc[0].code, 'quantity_mismatch'); assert.match(inc[0].detail, /แอปเปิล \(AP\): เสียหาย 6 ลัง ปฏิเสธรับ 4 ลัง/);
    await call(null, 'POST', `${T}/track/${s1.track_token}/confirm`, { received_by: 'คุณอุดร' }); assert.equal((await job(j.job_id)).status, 'in_transit', 'ยืนยันจุดเดียวไม่ปิดงาน');
    const end = await at(j.job_id, s3.stop_id, { status: 'delivered' }); assert.deepEqual([end.status, end.stops_left], ['delivered', 0]); assert.equal((await job(j.job_id)).status, 'delivered');
    m = (await ofMine(S.tok, j.job_id)).multi; assert.deepEqual([m.on_board, s0.left_plan, s1.left_plan, s2.left_plan, s3.left_plan], [4, 2000, 1500, 700, 0]);
    for (const s of [s2, s3]) await call(null, 'POST', `${T}/track/${s.track_token}/confirm`, {}); assert.equal((await job(j.job_id)).status, 'completed', 'ผู้รับยืนยันครบทุกจุด');
  });

  await t.test('ฐานข้อมูลกันยอดรายล็อตเอง แม้โค้ดผิดพลาด', async () => {
    const j = await call(S.tok, 'POST', `${T}/jobs/multi`, fruit(), 201); const s = (await db.query('SELECT x.* FROM logistics.work_stop_lot x JOIN logistics.work_stop w USING (stop_id) WHERE w.job_id = $1 AND w.seq = 2 LIMIT 1', [j.job_id])).rows[0];
    await assert.rejects(db.query('UPDATE logistics.work_stop_lot SET qty_planned = qty_planned + 1 WHERE stop_id = $1 AND lot_id = $2', [s.stop_id, s.lot_id]), /ยอดไม่ตรง/);
    await assert.rejects(db.query('UPDATE logistics.work_stop_lot SET qty_good = qty_planned + 1 WHERE stop_id = $1 AND lot_id = $2', [s.stop_id, s.lot_id]), /work_stop_lot_total/);
    await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/cancel`, { reason: 'ทดสอบ' });
  });

  await t.test('ส่งไม่ได้หนึ่งจุด: งานยังไม่จบ → ผู้เรียกรถเลือกส่งใหม่หรือตีกลับ', async () => {
    const j = await call(S.tok, 'POST', `${T}/jobs/multi`, fruit(), 201); await take(j.job_id); await step(j.job_id, 'picked_up'); await step(j.job_id, 'in_transit'); const [, s1, s2, s3] = (await ofMine(S.tok, j.job_id)).multi.stops;
    await at(j.job_id, s1.stop_id, { status: 'failed' }, 400); await at(j.job_id, s1.stop_id, { status: 'failed', note: 'ร้านปิด' }); await at(j.job_id, s2.stop_id, { status: 'delivered' }); await at(j.job_id, s3.stop_id, { status: 'delivered' }); assert.equal((await job(j.job_id)).status, 'in_transit');
    await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/stops/${s1.stop_id}/settle`, { action: 'retry' }); await at(j.job_id, s1.stop_id, { status: 'failed', note: 'ร้านยังปิด' });
    await call(X.tok, 'POST', `${T}/jobs/${j.job_id}/stops/${s1.stop_id}/settle`, { action: 'return' }, 404); await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/stops/${s1.stop_id}/settle`, { action: 'return', note: 'ส่งคืนต้นทาง' });
    assert.equal((await job(j.job_id)).status, 'delivered'); assert.equal((await ofMine(S.tok, j.job_id)).multi.on_board, 500, 'ของที่ตีกลับยังแสดงว่าอยู่กับรถ');
  });

  const single = (d, to, extra = {}) => call(S.tok, 'POST', `${T}/jobs`, { cargo_type: 'vegetable_fruit', cargo_desc: 'ผักรวม', quantity: 100, quantity_unit: 'ลัง', weight_tons: 5, vehicle_class: '10w', pickup_date: d, pickup_time_from: '08:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'fixed', origin: PL.nk, destination: { ...PL[to], receiver_name: PL[to].contact_name, receiver_phone: PL[to].contact_phone }, ...extra }, 201);
  await t.test('M10: รวมออเดอร์ได้เมื่อความจุ สินค้า อุณหภูมิ และเส้นทางเข้ากันได้ · แยกตามผู้ซื้อ · แยกกลับได้', async () => {
    const d = next(); const a = await single(d, 'ud'); const b = await single(d, 'kk'); const ids = [a.job_id, b.job_id];
    const ck = await call(S.tok, 'POST', `${T}/jobs/merge/check`, { job_ids: ids }); assert.ok(ck.ok, JSON.stringify(ck.checks)); assert.ok(ck.saving > 0); assert.deepEqual(ck.stops.map((s) => s.province), ['หนองคาย', 'อุดรธานี', 'ขอนแก่น'], 'จุดรับเดียวกันรวมเป็นจุดเดียว');
    const why = async (extra, code, body = {}) => { const o = await single(body.date || d, 'kk', extra); const r = await call(S.tok, 'POST', `${T}/jobs/merge`, { job_ids: [a.job_id, o.job_id], ...body }, 409); assert.equal(r.error, 'plan_conflict', JSON.stringify(r)); assert.ok(r.checks.some((k) => k.code === code), `${code}: ${JSON.stringify(r.checks)}`); await call(S.tok, 'POST', `${T}/jobs/${o.job_id}/cancel`, { reason: 'ทดสอบ' }); };
    await why({ weight_tons: 14 }, 'capacity'); await why({ cargo_type: 'fertilizer_input', cargo_desc: 'ปุ๋ย' }, 'cargo'); await why({ temp_min_c: 2, temp_max_c: 5, vehicle_class: '10w_reefer' }, 'temperature', { vehicle_class: '10w' });
    await why({ origin: { ...PL.kr }, destination: { address: 'หาดใหญ่', province: 'สงขลา', lat: 7.0084, lng: 100.4747, receiver_name: 'คุณใต้', receiver_phone: '0855555555' } }, 'route');
    const far = await single(next(), 'kk'); assert.equal((await call(S.tok, 'POST', `${T}/jobs/merge`, { job_ids: [a.job_id, far.job_id] }, 409)).error, 'pickup_date_differs');
    await call(X.tok, 'POST', `${T}/jobs/merge`, { job_ids: ids }, 404);
    const m = await call(S.tok, 'POST', `${T}/jobs/merge`, { job_ids: ids }, 201); assert.deepEqual(m.merged.sort(), [a.job_no, b.job_no].sort());
    const old = await ofMine(S.tok, a.job_id); assert.deepEqual([old.status, old.merged_into_no], ['cancelled', m.job_no]); const x = await ofMine(S.tok, m.job_id); assert.deepEqual(x.multi.lots.map((l) => [l.lot_no, l.owner_name]), [[a.job_no, 'ตลาดอุดร'], [b.job_no, 'ตลาดขอนแก่น']]);
    await call(S.tok, 'POST', `${T}/jobs/merge`, { job_ids: ids }, 409);
    await call(S.tok, 'POST', `${T}/jobs/${m.job_id}/unmerge`, {}); assert.deepEqual([(await job(a.job_id)).status, (await job(m.job_id)).status, (await job(a.job_id)).merged_into], ['open', 'cancelled', null]);
    const again = await call(S.tok, 'POST', `${T}/jobs/merge`, { job_ids: ids }, 201); await take(again.job_id); await call(S.tok, 'POST', `${T}/jobs/${again.job_id}/unmerge`, {}, 409);
  });
  await t.test('M10+M13: คำสั่งซื้อในตลาดที่รวมเที่ยว — ผู้ซื้อติดตามจุดของตน และเรียกรถซ้ำไม่ได้', async () => {
    const d = next(); const a = await single(d, 'ud'); const b = await single(d, 'kk'); const ref = crypto.randomUUID(); await db.query(`UPDATE procurement.transport_job SET source_type = 'marketplace', source_ref = $2 WHERE job_id = $1`, [a.job_id, ref]);
    const m = await call(S.tok, 'POST', `${T}/jobs/merge`, { job_ids: [a.job_id, b.job_id] }, 201); const OD = require('../src/lib/orderDelivery'); // eslint-disable-line global-require
    const q = (id) => db.query(`SELECT tj.* FROM (SELECT $1::text AS order_id, NULL::uuid AS org_id) o ${OD.JOIN}`, [id]); const r = (await q(ref)).rows[0]; const x = await ofMine(S.tok, m.job_id); const own = x.multi.stops.find((s) => s.province === 'อุดรธานี');
    assert.deepEqual([r.job_no, r.status, r.track_token], [m.job_no, 'open', own.track_token]);
    await call(S.tok, 'POST', `${T}/jobs/${m.job_id}/cancel`, { reason: 'ทดสอบ' }); assert.equal((await q(ref)).rows[0].status, 'cancelled', 'ยกเลิกเที่ยวรวม = คำสั่งซื้อเรียกรถใหม่ได้');
  });

  let hub; const H = '/hub';
  await t.test('O11: สหกรณ์เปิดศูนย์ → รับเข้าที่เคาน์เตอร์ → ป้าย QR → จัดรถออกหลายปลายทาง → ตัดยอดตามที่ขึ้นจริง', async () => {
    const info = { name: `ศูนย์ขอนแก่น ${tag}`, address: 'ถ.มิตรภาพ', province: 'ขอนแก่น', lat: 16.45, lng: 102.84, contact_name: 'หัวหน้าศูนย์', contact_phone: '0866666666', capacity_tons: 100 };
    await call(S.tok, 'POST', `${H}/hubs`, info, 403); hub = await call(CO.tok, 'POST', `${H}/hubs`, info, 201); assert.equal(hub.status, 'pending');
    const lots = [{ product: 'มะม่วง', cargo_type: 'vegetable_fruit', quantity: 300, qty_damaged: 0, unit: 'ลัง', weight_tons: 3, dest: PL.kr, zone: 'A1' }, { product: 'กล้วย', cargo_type: 'vegetable_fruit', quantity: 100, qty_damaged: 5, unit: 'ลัง', weight_tons: 1.05, dest: PL.ud }];
    await call(CO.tok, 'POST', `${H}/hubs/${hub.hub_id}/receipts`, { sender_name: 'นายสมาชิก', lots }, 409); await call(X.tok, 'POST', `/admin/hubs/hubs/${hub.hub_id}/approve`, {}, 403); await call(ADMIN, 'POST', `/admin/hubs/hubs/${hub.hub_id}/approve`, {});
    await call(X.tok, 'POST', `${H}/hubs/${hub.hub_id}/receipts`, { sender_name: 'นายสมาชิก', lots }, 404);
    const rc = await call(CO.tok, 'POST', `${H}/hubs/${hub.hub_id}/receipts`, { sender_name: 'นายสมาชิก', sender_phone: '081-111-1111', lots, files: [{ kind: 'photo', data: PNG }] }, 201); assert.match(rc.receipt_no, /^HR-/); const [mango, banana] = rc.lots; assert.deepEqual([mango.available, banana.available, banana.qty_damaged], [300, 100, 5]);
    const lb = await call(CO.tok, 'GET', `${H}/labels?ids=${mango.hub_lot_id},${banana.hub_lot_id}&site=https://www.agrolinkthai.com`); assert.equal(lb.labels.length, 2); assert.match(lb.labels[0].svg, /<svg/); assert.equal((await call(X.tok, 'GET', `${H}/labels?ids=${mango.hub_lot_id}&site=https://a.b`)).labels.length, 0);
    assert.equal((await call(CO.tok, 'GET', `${H}/scan?code=${encodeURIComponent(`https://www.agrolinkthai.com/lot.html?t=${mango.qr_token}`)}`)).hub_lot_id, mango.hub_lot_id); assert.equal((await call(CO.tok, 'GET', `${H}/scan?code=${mango.lot_no.toLowerCase()}`)).hub_lot_id, mango.hub_lot_id); await call(X.tok, 'GET', `${H}/scan?code=${mango.lot_no}`, undefined, 404);
    const go = { lines: [{ hub_lot_id: mango.hub_lot_id, quantity: 200 }, { hub_lot_id: mango.hub_lot_id, quantity: 50, dest: PL.ud }, { hub_lot_id: banana.hub_lot_id }], vehicle_class: '10w', pickup_date: next(), pickup_time_from: '07:00', payment_method: 'transfer', pricing_mode: 'fixed' };
    assert.equal((await call(CO.tok, 'POST', `${H}/hubs/${hub.hub_id}/dispatch`, { ...go, lines: [{ hub_lot_id: mango.hub_lot_id, quantity: 301 }] }, 409)).error, 'over_available');
    const pv = await call(CO.tok, 'POST', `${H}/hubs/${hub.hub_id}/dispatch/preview`, go); assert.deepEqual([pv.stops.length, pv.ok], [3, true], 'ปลายทางเดียวกันรวมเป็นจุดเดียว');
    const j = await call(CO.tok, 'POST', `${H}/hubs/${hub.hub_id}/dispatch`, go, 201); const lotOf = async (id) => (await call(CO.tok, 'GET', `${H}/lots/${id}`)); assert.deepEqual([(await lotOf(mango.hub_lot_id)).lot.available, (await lotOf(banana.hub_lot_id)).lot.available], [50, 0]);
    assert.equal((await call(CO.tok, 'POST', `${H}/hubs/${hub.hub_id}/dispatch`, go, 409)).error, 'over_available', 'กดซ้ำไม่จัดของซ้ำ'); await call(CO.tok, 'POST', `${H}/lots/${mango.hub_lot_id}/adjust`, { quantity: 100, reason: 'นับใหม่' }, 409);
    await call(CO.tok, 'POST', `${T}/jobs/${j.job_id}/cancel`, { reason: 'เปลี่ยนวัน' }); assert.equal((await lotOf(mango.hub_lot_id)).lot.available, 300, 'ยกเลิก = คืนยอด');
    const k = await call(CO.tok, 'POST', `${H}/hubs/${hub.hub_id}/dispatch`, { ...go, pickup_date: next() }, 201); await take(k.job_id); const first = (await ofMine(CO.tok, k.job_id)).multi.stops[0]; const ml = first.lots.find((l) => l.product === 'มะม่วง');
    await step(k.job_id, 'picked_up', { lots: [{ lot_id: ml.lot_id, good: 240 }] }); const now = (await lotOf(mango.hub_lot_id)).lot; assert.deepEqual([now.on_hand, now.allocated], [60, 0], 'ขึ้นรถจริง 240'); assert.equal((await lotOf(banana.hub_lot_id)).lot.status, 'closed');
    assert.equal((await call(CO.tok, 'POST', `${H}/lots/${mango.hub_lot_id}/collect`, { quantity: 10, person_name: 'นายผู้ซื้อ' }, 400)).error, 'photo_or_signature_required'); assert.equal((await call(CO.tok, 'POST', `${H}/lots/${mango.hub_lot_id}/collect`, { quantity: 10, person_name: 'นายผู้ซื้อ', files: [{ kind: 'signature', data: PNG }] })).on_hand, 50);
    const pub = await call(null, 'GET', `${T}/lot/${mango.qr_token}`); assert.equal(pub.product, 'มะม่วง'); assert.ok(!/นายสมาชิก|0811111111|นายผู้ซื้อ|คุณโคราช/.test(JSON.stringify(pub)), 'หน้าสาธารณะไม่มีข้อมูลบุคคล'); await call(null, 'GET', `${T}/lot/${'x'.repeat(24)}`, undefined, 404);
    await call(CO.tok, 'POST', `${H}/hubs/${hub.hub_id}/close`, {}, 409);
  });

  await t.test('ถ่ายสินค้าที่ศูนย์: รถใหญ่ลงของ → ศูนย์ตรวจรับผูกล็อตเดิม ไม่เกิดซ้ำ → จัดรถต่อถึงผู้รับ → เส้นทางล็อตครบ', async () => {
    assert.ok((await call(S.tok, 'GET', `${T}/hubs`)).hubs.some((h) => h.hub_id === hub.hub_id));
    const body = { lots: [{ lot_no: 'CN-1', product: 'องุ่น', quantity: 400, unit: 'ลัง', weight_tons: 4, cargo_type: 'vegetable_fruit', onward: PL.kr }], stops: [{ kind: 'pickup', ...PL.nk }, { kind: 'delivery', hub_id: hub.hub_id, lots: [{ lot_no: 'CN-1', quantity: 400 }] }], vehicle_class: '10w', pickup_date: next(), payer: 'requester', payment_method: 'transfer', pricing_mode: 'fixed' };
    const j = await call(S.tok, 'POST', `${T}/jobs/multi`, body, 201); const link = (await take(j.job_id)).driver_token; await step(j.job_id, 'picked_up');
    const o = await call(CO.tok, 'GET', `${H}/hubs/${hub.hub_id}/overview`); assert.equal(o.inbound[0].job_no, j.job_no); const stop = o.inbound[0]; await call(X.tok, 'POST', `${H}/stops/${stop.stop_id}/receive`, {}, 404);
    await step(j.job_id, 'in_transit'); const e = ev('status', j.job_id, { stop_id: stop.stop_id, status: 'delivered' }); await phone(link, [e]); await phone(link, [e]); assert.equal((await job(j.job_id)).status, 'delivered');
    const wait = (await call(CO.tok, 'GET', `${H}/hubs/${hub.hub_id}/lots?status=expected`)).lots; assert.deepEqual(wait.map((l) => [l.origin_lot_no, l.qty_expected, l.job_no]), [['CN-1', 400, j.job_no]]); const g = wait[0];
    assert.equal((await call(CO.tok, 'POST', `${H}/lots/${g.hub_lot_id}/check`, { good: 401 }, 409)).error, 'over_lot_quantity'); assert.equal((await call(CO.tok, 'POST', `${H}/hubs/${hub.hub_id}/dispatch/preview`, { lines: [{ hub_lot_id: g.hub_lot_id }], vehicle_class: '10w', pickup_date: day(3) }, 409)).error, 'lot_not_checked');
    const c = await call(CO.tok, 'POST', `${H}/lots/${g.hub_lot_id}/check`, { good: 390, damaged: 8, zone: 'B2' }); assert.deepEqual([c.on_hand, c.qty_damaged, c.qty_missing, c.status], [390, 8, 2, 'stored']); await call(CO.tok, 'POST', `${H}/lots/${g.hub_lot_id}/check`, {}, 409); await call(CO.tok, 'POST', `${H}/stops/${stop.stop_id}/receive`, {}, 409);
    const k = await call(CO.tok, 'POST', `${H}/hubs/${hub.hub_id}/dispatch`, { lines: [{ hub_lot_id: g.hub_lot_id }], vehicle_class: '10w', pickup_date: next(), payment_method: 'transfer', pricing_mode: 'fixed' }, 201); await take(k.job_id); await step(k.job_id, 'picked_up'); await step(k.job_id, 'in_transit'); await step(k.job_id, 'delivered');
    const d = await call(CO.tok, 'GET', `${H}/lots/${g.hub_lot_id}`); assert.equal(d.lot.status, 'closed'); assert.deepEqual(d.trace.map((s) => s.kind), ['truck', 'arrive', 'hub', 'truck', 'delivered']); assert.deepEqual(d.moves.map((m) => [m.kind, m.quantity]), [['receive', 390], ['move', 0], ['allocate', 390], ['load', -390]].filter(([z]) => z !== 'move'));
    // คนขับไม่ได้กด: ศูนย์รับของเองจากรายการรถที่กำลังมา
    const j2 = await call(S.tok, 'POST', `${T}/jobs/multi`, { ...body, pickup_date: next() }, 201); await take(j2.job_id); await step(j2.job_id, 'picked_up'); const s2 = (await call(CO.tok, 'GET', `${H}/hubs/${hub.hub_id}/overview`)).inbound.find((z) => z.job_no === j2.job_no);
    const rc = await call(CO.tok, 'POST', `${H}/stops/${s2.stop_id}/receive`, { zone: 'B3' }); assert.deepEqual([rc.lots.length, rc.lots[0].on_hand, rc.lots[0].zone], [1, 400, 'B3']); assert.equal((await job(j2.job_id)).status, 'delivered');
    await call(X.tok, 'GET', `${T}/work/transport_job/${j2.job_id}`, undefined, 403); assert.equal((await call(CO.tok, 'GET', `${T}/work/transport_job/${j2.job_id}`)).role, 'buyer');
  });

  await t.test('เปรียบเทียบส่งตรง / หลายจุด / ผ่านศูนย์ · ห้ามเปิดซีลตัดแผนหลายจุด · รถสำรองหลังส่งไปแล้วบางจุด', async () => {
    const b = fruit({ hub_id: hub.hub_id }); let o = (await call(S.tok, 'POST', `${T}/plan/compare`, b)).options; assert.deepEqual(o.map((x) => [x.key, x.ok]), [['direct', true], ['multi', true], ['hub', true]]); assert.equal(o[0].trucks.length, 3); assert.equal(o.filter((x) => x.cheapest).length >= 1, true);
    o = (await call(S.tok, 'POST', `${T}/plan/compare`, { ...b, no_open: true })).options; assert.equal(o[1].ok, false); assert.match(o[1].why, /ห้ามเปิดซีล/);
    const j = await call(S.tok, 'POST', `${T}/jobs/multi`, fruit(), 201); await take(j.job_id); await step(j.job_id, 'picked_up'); await step(j.job_id, 'in_transit'); const s1 = (await ofMine(S.tok, j.job_id)).multi.stops[1]; await at(j.job_id, s1.stop_id, { status: 'delivered', seal_open: 'S1', seal_close: 'S2' });
    const q = await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/backup/quote`, { handover: { ...PL.ud } }); assert.ok(q.distance_km > 300 && q.distance_km < 450, `อุดร→ขอนแก่น→โคราช ${q.distance_km}`);
    const B = await org('Logistics', 'รถสำรอง'); const bt = await call(B.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Trailer', license_plate: `71-${num}`, plate_province: 'อุดรธานี', wheel_class: 'trailer', capacity_ton: 32 }, 201); const bd = (await call(B.tok, 'POST', '/logistics/drivers', { full_name: 'นายรับช่วง', phone: '0811111111', license_no: `HC${tag}`, license_expires_on: day(400) }, 201)).driver_id;
    await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/backup`, { code: 'breakdown', handover: { ...PL.ud }, pickup_at: new Date(Date.now() + 90 * 60e3).toISOString() }, 201); await db.query(`UPDATE logistics.dispatch_offer SET status = 'withdrawn', responded_at = now(), responded_by = 'system' WHERE job_id = $1 AND status = 'offered'`, [j.job_id]); await db.query(`UPDATE logistics.dispatch_run SET status = 'board', tier = 'national', board_at = now() WHERE job_id = $1`, [j.job_id]);
    const got = await call(B.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/accept`, { carrier_vehicle_id: bt.carrier_vehicle_id, driver_id: bd }); const w = (await works(got.driver_token)).works[0]; assert.deepEqual([w.multi.on_board, w.origin.handover, w.stops.map((z) => z.seq)], [1500, true, [2, 3, 4]], 'รถใหม่เห็นเฉพาะของที่เหลือ');
    const bs = (p, body) => call(B.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/${p}`, body); await bs('status', { status: 'picked_up' }); await bs('status', { status: 'in_transit' }); const [, , z2, z3] = (await ofMine(S.tok, j.job_id)).multi.stops; await bs(`stops/${z2.stop_id}/status`, { status: 'delivered' }); assert.equal((await bs(`stops/${z3.stop_id}/status`, { status: 'delivered' })).status, 'delivered');
    const sv = (await ofMine(S.tok, j.job_id)).multi.stops[1]; assert.deepEqual([sv.seal_open, sv.seal_close], ['S1', 'S2']);
  });

  await t.test('เจ้าหน้าที่ศูนย์ของสหกรณ์: บัญชีพนักงานทำงานได้ตามบทบาท · ทีมงานตั้งค่าและคู่สินค้าห้ามขนร่วม', async () => {
    await call(S.tok, 'GET', '/logistics/team', undefined, 403);
    const digits = `1${String(Date.now()).slice(-11)}`.padEnd(12, '0').slice(0, 12); const chk = (11 - ([...digits].reduce((a, z, i) => a + Number(z) * (13 - i), 0) % 11)) % 10;
    const st = await call(CO.tok, 'POST', '/logistics/team', { full_name: 'นางสาวศูนย์ ทดสอบ', national_id: `${digits}${chk}`, role_code: 'logistics.hub' }, 201); const id = st.member_id || (await db.query(`SELECT member_id FROM identity.organization_member WHERE org_id = $1`, [CO.id])).rows[0].member_id;
    const tok = jwt.sign({ subjectType: 'organization_member', subjectId: id }, JWT_SECRET); assert.ok((await call(tok, 'GET', `${H}/hubs`)).hubs.length === 1); await call(tok, 'POST', `${H}/hubs`, {}, 403);
    const r = await call(tok, 'POST', `${H}/hubs/${hub.hub_id}/receipts`, { sender_name: 'นายสมาชิก', lots: [{ product: 'ส้ม', cargo_type: 'vegetable_fruit', quantity: 10, unit: 'ลัง', weight_tons: 0.1 }] }, 201); assert.match((await call(CO.tok, 'GET', `${H}/lots/${r.lots[0].hub_lot_id}`)).moves[0].actor_name, /นางสาวศูนย์/); assert.equal((await call(tok, 'POST', `${H}/hubs/${hub.hub_id}/dispatch/preview`, { lines: [{ hub_lot_id: r.lots[0].hub_lot_id }], vehicle_class: 'pickup', pickup_date: day(3) }, 400)).error, 'dest_required');
    const cfg = await call(ADMIN, 'GET', '/admin/hubs/settings'); assert.ok(cfg.conflicts.length >= 12); await call(CO.tok, 'GET', '/admin/hubs/settings', undefined, 403); await call(ADMIN, 'PUT', '/admin/hubs/settings', { ...cfg.settings, stop_minutes: 999 }, 400); await call(ADMIN, 'PUT', '/admin/hubs/settings', { ...cfg.settings, conflicts: [cfg.conflicts[0]] });
  });
});
