/*
 * ระบบขนส่งรวม ช่วง 8 (db/grant_logistics_border_lg8.sql · lib/border.js backhaul.js · routes/border.js backhaul.js) — real HTTP API + real PostgreSQL
 * เกณฑ์: T04 (รถไม่มีสิทธิ์ช่วงลาวถูกกรอง · งานรอปล่อยเริ่มขนไม่ได้ 422) · T12 (งานที่ทำให้พลาดนัดด่าน/กำหนดคืนถูกตัดแม้ราคาสูงกว่า) · รันเฉพาะ DAIRY_DB_TEST=1
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const RG = require('../src/lib/rig');
const BH = require('../src/lib/backhaul');
const LS = require('../src/lib/logisticsStaff');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)' : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const PNG = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64')}`;
const FILES = [{ kind: 'photo', data: PNG }];
/** เลขตู้ที่เลขตรวจสอบถูกต้อง */
const boxNo = () => { const s = `AGL${'U'}${String(crypto.randomInt(1e6)).padStart(6, '0')}`; for (let d = 0; d < 10; d += 1) if (RG.containerCheck(s + d)) return s + d; return boxNo(); };

test('แผนงานกลับ: ระยะเพิ่ม ค่ารอ และกำไรเทียบกับวิ่งเปล่า · พลาดนัด = ใช้ไม่ได้แม้กำไรสูง', () => {
  const at = (h) => new Date(Date.UTC(2027, 0, 10, h)); const A = { lat: 16.44, lng: 102.83 }; const B = { lat: 17.41, lng: 102.79 }; const N = { lat: 17.88, lng: 102.74 }; const cost = { cost_per_km: 20, wait_cost_per_hour: 100, swap_cost: 500 };
  const job = { origin: A, dest: B, km: 130, min: 156, from: at(3), to: at(5), release_at: null, cutoff_at: null, price: 5000, fee: 250 }; const x = { free: { ...A, at: at(1) }, deadlines: [{ kind: 'border', label: 'ด่าน', ...N, at: at(12) }], job, cost, swap: false, maxDetour: null, load: 60, unload: 60, booked: [] };
  const p = BH.plan(x); assert.equal(p.ok, true); assert.equal(p.wait_hours, 2); assert.equal(p.cost.wait, 200); assert.equal(p.net, 4750); assert.equal(p.gain, Math.round((4750 - p.cost.distance - 200) * 100) / 100); assert.ok(p.added_km < 20, 'งานอยู่ทางเดียวกับที่ต้องวิ่งอยู่แล้ว');
  const rich = BH.plan({ ...x, job: { ...job, price: 1e6 }, deadlines: [{ ...x.deadlines[0], at: at(8) }] }); assert.equal(rich.ok, false); assert.equal(rich.why[0].code, 'miss_border'); assert.equal(BH.plan({ ...x, swap: true }).cost.swap, 500); assert.equal(BH.plan({ ...x, job: { ...job, release_at: at(4) } }).wait_hours, 3); assert.equal(BH.plan({ ...x, booked: [{ start: at(4), end: at(5), label: 'งาน' }] }).why[0].code, 'busy'); assert.equal(BH.plan({ ...x, deadlines: [], free: { ...N, at: at(0) } }).why[0]?.code, undefined);
});
test('สิทธิ์พนักงาน: ผู้จัดรถค้นและรับงานกลับได้ ผู้จัดการรถค้นและยื่นสิทธิ์ได้ · ผู้ดูทำไม่ได้', () => {
  const id = crypto.randomUUID(); for (const [r, m, p, ok] of [['dispatcher', 'POST', '/logistics/backhaul/accept', true], ['fleet', 'POST', '/logistics/backhaul/accept', false], ['fleet', 'POST', '/logistics/backhaul/search', true], ['fleet', 'POST', '/transport-network/border-permits', true], ['viewer', 'GET', '/transport-network/border-permits', true], ['viewer', 'POST', '/logistics/backhaul/search', false], ['dispatcher', 'POST', `/transport-network/jobs/${id}/border/release`, false], ['dispatcher', 'PUT', '/logistics/backhaul/costs', false]]) assert.equal(LS.allowed(`logistics.${r}`, m, p), ok, `${r} ${p}`);
});

test('ระบบขนส่งรวม ช่วง 8: ข้ามแดนและงานเที่ยวกลับ', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client(); await db.connect();
  const JWT_SECRET = `bd-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 19000); const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `bd-${port}`), OSRM_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; const mine = []; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { await db.query(`UPDATE logistics.carrier_vehicle SET status = 'inactive' WHERE org_id = ANY($1::uuid[])`, [mine]).catch(() => {}); if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);
  async function raw(token, method, p, body, head = {}) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...head }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text(); let json; try { json = JSON.parse(txt); } catch { json = txt; } return { status: res.status, json, txt };
  }
  async function call(token, method, p, body, expect = 200) { const r = await raw(token, method, p, body); assert.equal(r.status, expect, `${method} ${p} → ${r.status} ${String(r.txt).slice(0, 500)}`); return r.json; }
  const tag = crypto.randomBytes(3).toString('hex'); let num = 1000 + crypto.randomInt(8000);
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-43')`, [id, type, `${name} ${tag}`, `R${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    mine.push(id); return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const T = '/transport-network'; const BHP = '/logistics/backhaul'; const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  for (const vc of ['trailer', '10w', '6w']) await db.query(`INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, base_price, price_per_km, created_by) SELECT $1, 0, 1500, 20, 'border-test' WHERE NOT EXISTS (SELECT 1 FROM procurement.freight_pricing_rule WHERE active AND vehicle_class = $1)`, [vc]);
  const S = await org('Buyer', 'ผู้นำเข้า'); const Y = await org('Cooperative', 'สหกรณ์ลานจอด'); const A = await org('Logistics', 'ขนส่ง ก'); const B = await org('Logistics', 'ขนส่ง ข'); const X = await org('Logistics', 'ไม่เกี่ยวข้อง');
  const tractor = async (o, extra = {}) => (await call(o.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Trailer', license_plate: `70-${num += 1}`, plate_province: 'หนองคาย', wheel_class: 'trailer', body_type: 'tractor', coupling: '2', capacity_ton: 32, ...extra }, 201));
  const driver = async (o, name) => (await call(o.tok, 'POST', '/logistics/drivers', { full_name: `${name} ${tag}`, phone: '0811111111', license_no: `RG${num += 1}`, license_expires_on: day(400) }, 201)).driver_id;
  const equip = async (o, b, code = 201) => (await call(o.tok, 'POST', `${T}/equipment`, { plate_province: 'หนองคาย', ...b }, code));
  const skeleton = async (o, extra = {}) => { const no = `71-${num += 1}`; return { no, id: (await equip(o, { kind: 'trailer', registry_no: no, type: 'skeleton', size: '40hc', coupling: '2', max_load_tons: 30, tare_tons: 5, ...extra })).equipment_id }; };
  const box = async (o, extra = {}) => { const no = boxNo(); return { no, id: (await equip(o, { kind: 'container', registry_no: no, type: 'dry', size: '40hc', tare_tons: 4, owner_name: 'สายเรือทดสอบ', ...extra })).equipment_id }; };
  const truck = async (o, extra = {}) => call(o.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: `80-${num += 1}`, plate_province: 'หนองคาย', wheel_class: '10w', capacity_ton: 15, ...extra }, 201);
  const DEPOT = { name: 'ลานคืนตู้อุดร', address: 'ลานตู้อุดร', province: 'อุดรธานี', lat: 17.4138, lng: 102.787, contact_name: 'เจ้าหน้าที่ลาน', contact_phone: '0833333333' };
  const PL = { nk: ['จุดส่งมอบหนองคาย', 'หนองคาย', 17.8794, 102.715], ud: ['ตลาดอุดร', 'อุดรธานี', 17.4138, 102.787], kk: ['ตลาดขอนแก่น', 'ขอนแก่น', 16.4322, 102.8236], kr: ['ตลาดโคราช', 'นครราชสีมา', 14.9799, 102.0978], la: ['ท่านาแล้ง', 'นครหลวงเวียงจันทน์', 17.92, 102.63] };
  const from = (k) => ({ name: PL[k][0], address: PL[k][0], province: PL[k][1], lat: PL[k][2], lng: PL[k][3], contact_name: 'ผู้ส่ง', contact_phone: '0811111111' }); const to = (k) => ({ name: PL[k][0], address: PL[k][0], province: PL[k][1], lat: PL[k][2], lng: PL[k][3], receiver_name: 'ผู้รับ', receiver_phone: '0822222222' });
  const ts = (d, hm) => `${day(d)}T${hm}:00+07:00`; const job = (a, b, o = {}) => ({ cargo_type: 'vegetable_fruit', cargo_desc: `ผลไม้ ${a}-${b}`, weight_tons: 8, vehicle_class: '10w', origin: from(a), destination: to(b), pickup_date: day(3), pickup_time_from: '08:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'bidding', bid_hours: 24, ...o });
  const create = (o, code = 201) => call(S.tok, 'POST', `${T}/jobs`, o, code); const award = async (id, o, price = 9000) => { const b = await call(o.tok, 'PUT', `${T}/carrier/jobs/${id}/bid`, { price }); await call(S.tok, 'POST', `${T}/jobs/${id}/award`, { bid_id: b.bid_id }); };
  const toBoard = async (id) => { await db.query(`UPDATE logistics.dispatch_offer SET status = 'withdrawn' WHERE job_id = $1 AND status = 'offered'`, [id]); await db.query(`UPDATE logistics.dispatch_run SET status = 'board', tier = 'national', board_at = now() WHERE job_id = $1`, [id]); };
  /** ราคาของงานในชุดทดสอบ — ไม่พึ่งตารางราคากลางที่ไฟล์ทดสอบอื่นเปลี่ยนได้ */
  const price = async (hi, lo) => { for (const [k, p] of [[hi, 9000], [lo, 6000]]) await db.query('UPDATE procurement.transport_job SET system_price = $2 WHERE job_id = $1', [k.job_id, p]); };
  const assign = (o, id, v, d, x = {}, code = 200) => call(o.tok, 'POST', `${T}/carrier/jobs/${id}/assign`, { carrier_vehicle_id: v.carrier_vehicle_id, driver_id: d, ...x }, code); const step = (o, id, b, code = 200) => call(o.tok, 'POST', `${T}/carrier/jobs/${id}/status`, b, code); const view = async (o, id) => (await call(o.tok, 'GET', `${T}/jobs/mine`)).find((j) => j.job_id === id);
  const B1 = (await call(S.tok, 'GET', `${T}/borders`)).borders.find((b) => b.code === 'NKI'); const HO = { name: 'ท้าวสมพอน', plate: 'กท 1234', sign_from: PNG, sign_to: PNG };

  await t.test('นำเข้า: เริ่มที่จุดส่งมอบฝั่งไทยเท่านั้น · ด่านที่ยังไม่เปิดและรถไทยข้ามเองเลือกไม่ได้ · ผู้ขนส่งไม่เห็นเลขเอกสารก่อนรับงาน', async () => {
    const all = (await call(ADMIN, 'GET', '/admin/borders')).points; const ck = all.find((b) => b.code === 'CKG'); assert.equal(ck.status, 'inactive'); assert.equal((await create(job('nk', 'kk', { border: { border_id: ck.border_id, direction: 'import' } }), 409)).error, 'border_not_active');
    assert.equal((await create(job('la', 'kk', { border: { border_id: B1.border_id, direction: 'import' } }), 422)).error, 'thai_handover_required'); assert.equal((await create(job('la', 'kk', { border: { border_id: B1.border_id, direction: 'import', scope: 'cross' } }), 422)).error, 'cross_border_disabled');
    const j = await create(job('nk', 'kk', { border: { border_id: B1.border_id, direction: 'import', doc_ref: 'DOC-555', seal_no: 'LA-1', foreign_leg: { carrier_name: 'บริษัทลาว', plate: 'กท 1234' } } })); const o = (await call(A.tok, 'GET', `${T}/carrier/jobs`)).open.find((x) => x.job_id === j.job_id); assert.equal(o.border.release_status, 'pending'); assert.ok(!/DOC-555|LA-1|บริษัทลาว/.test(JSON.stringify(o)));
    await call(X.tok, 'GET', `${T}/border-jobs/${j.job_id}`, undefined, 404); await call(X.tok, 'POST', `${T}/jobs/${j.job_id}/border/release`, { status: 'released', released_by_name: 'x1', release_ref: 'x1' }, 404); await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/cancel`, { reason: 'จบทดสอบ' });
  });

  await t.test('T04 งานรอปล่อยเริ่มขนไม่ได้ (422) ทั้งจาก API และฐานข้อมูล · ปล่อยแล้วต้องเทียบซีลและลงนามสองฝ่ายก่อนเปลี่ยนผู้ครอบครอง', async () => {
    const id = (await create(job('nk', 'kk', { border: { border_id: B1.border_id, direction: 'import', doc_ref: 'DOC-1', seal_no: 'LA-777', expected_at: ts(3, '09:00') } }))).job_id; await award(id, A); const v = await truck(A); const d = await driver(A, 'คนขับด่าน'); const tok = (await assign(A, id, v, d)).driver_token;
    let e = await step(A, id, { status: 'picked_up', handover: { ...HO, seal_no: 'LA-777' } }, 422); assert.equal(e.error, 'not_released'); assert.equal(e.release_status, 'pending'); await assert.rejects(db.query(`UPDATE procurement.transport_job SET status = 'picked_up' WHERE job_id = $1`, [id]), /ยังไม่ได้รับอนุญาต/);
    const R = `${T}/jobs/${id}/border/release`; assert.equal((await call(S.tok, 'POST', R, { status: 'held' }, 400)).error, 'reason_required'); await call(S.tok, 'POST', R, { status: 'held', reason: 'รอตรวจสารตกค้าง', expected_at: ts(3, '12:00') }); assert.equal((await step(A, id, { status: 'picked_up', handover: HO }, 422)).reason, 'รอตรวจสารตกค้าง');
    assert.ok((await db.query(`SELECT 1 FROM logistics.work_notice WHERE org_id = $1 AND title LIKE '%ถูกกัก%'`, [A.id])).rowCount); assert.equal((await call(S.tok, 'POST', R, { status: 'released', released_by_name: 'นายด่าน' }, 400)).field, 'release_ref'); await call(S.tok, 'POST', R, { status: 'released', released_by_name: 'นายด่าน', release_ref: 'REL-9', files: FILES });
    assert.deepEqual((await step(A, id, { status: 'picked_up', handover: { ...HO, seal_no: 'LA-777', sign_to: undefined } }, 400)).missing, ['to']); assert.equal((await step(A, id, { status: 'picked_up', handover: { ...HO, seal_no: 'LA-000' } }, 409)).error, 'seal_mismatch'); assert.ok((await view(S, id)).incidents.some((i) => i.code === 'seal')); assert.equal((await view(S, id)).status, 'assigned');
    // คนขับจากมือถือ
    const w = (await (await fetch(`${base}/driver-work`, { headers: { 'X-Driver-Token': tok } })).json()).works[0]; assert.equal(w.border.need_handover, true); assert.equal(w.border.release_ref, 'REL-9'); assert.ok(!JSON.stringify(w).includes('LA-777'), 'ไม่บอกเลขซีล');
    const r = (await raw(null, 'POST', '/driver-work/events', { events: [{ event_id: crypto.randomUUID(), work_kind: 'transport_job', work_id: id, kind: 'status', recorded_at: new Date().toISOString(), data: { status: 'picked_up', handover: { ...HO, seal_no: 'la 777' } } }] }, { 'X-Driver-Token': tok })).json.results[0]; assert.equal(r.ok, true, JSON.stringify(r));
    const f = await call(A.tok, 'GET', `${T}/border-jobs/${id}`); assert.equal(f.handover.from_name, 'ท้าวสมพอน'); assert.equal(f.sign_from.length, 1); assert.equal(f.sign_to.length, 1); assert.equal(f.release_files.length, 1); assert.deepEqual(f.log.map((l) => l.action), ['created', 'release_held', 'release_released', 'handover']); assert.equal((await call(S.tok, 'POST', R, { status: 'pending' }, 409)).error, 'job_already_moving');
    await step(A, id, { status: 'in_transit' }); await step(A, id, { status: 'delivered' });
  });

  await t.test('T04 รถไทยข้ามเอง (เมื่อทีมงานเปิด): รถที่ไม่มีสิทธิ์ถูกกรองออกและจัดไม่ได้ · ตรวจเอกสารแล้วจึงจัดได้ ทั้งรถและคนขับ', async () => {
    const st = (await call(ADMIN, 'GET', '/admin/borders')).settings; await call(ADMIN, 'PUT', '/admin/borders/settings', { ...st, cross_border_enabled: true });
    try {
      const j = await create(job('la', 'kk', { pickup_date: day(6), pricing_mode: 'fixed', border: { border_id: B1.border_id, direction: 'import', scope: 'cross' } })); await toBoard(j.job_id); const v = await truck(A); const d = await driver(A, 'คนขับข้ามแดน'); const seen = async () => (await call(ADMIN, 'POST', `/admin/dispatch/jobs/${j.job_id}/override`, { action: 'offer', vehicle_id: v.carrier_vehicle_id, reason_code: 'no_truck', reason: 'ทดสอบสิทธิ์' }, 409)).reason; assert.equal(await seen(), 'no_border_permit');
      await call(A.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/accept`, {}); assert.deepEqual((await assign(A, j.job_id, v, d, {}, 422)).missing, ['vehicle', 'driver']);
      const P = `${T}/border-permits`; assert.equal((await call(A.tok, 'POST', P, { vehicle_id: v.carrier_vehicle_id, border_id: B1.border_id, doc_ref: 'GMS-1', valid_until: day(200) }, 400)).error, 'permit_file_required'); await call(X.tok, 'POST', P, { vehicle_id: v.carrier_vehicle_id, border_id: B1.border_id, doc_ref: 'GMS-1', valid_until: day(200), files: FILES }, 404);
      const pv = await call(A.tok, 'POST', P, { vehicle_id: v.carrier_vehicle_id, border_id: B1.border_id, doc_ref: 'GMS-1', valid_until: day(200), files: FILES }, 201); const pd = await call(A.tok, 'POST', P, { driver_id: d, border_id: B1.border_id, doc_ref: 'DRV-1', valid_until: day(5), files: FILES }, 201); assert.deepEqual((await assign(A, j.job_id, v, d, {}, 422)).missing, ['vehicle', 'driver'], 'ยังไม่ตรวจ = ใช้ไม่ได้'); await call(A.tok, 'POST', `/admin/borders/permits/${pv.permit_id}/decision`, { action: 'verify' }, 403);
      for (const p of [pv, pd]) await call(ADMIN, 'POST', `/admin/borders/permits/${p.permit_id}/decision`, { action: 'verify' }); assert.deepEqual((await assign(A, j.job_id, v, d, {}, 422)).missing, ['driver'], 'สิทธิ์คนขับหมดอายุก่อนจบงาน'); const p2 = await call(A.tok, 'POST', P, { driver_id: d, border_id: B1.border_id, doc_ref: 'DRV-2', valid_until: day(100), files: FILES }, 201); await call(ADMIN, 'POST', `/admin/borders/permits/${p2.permit_id}/decision`, { action: 'verify' }); await assign(A, j.job_id, v, d); await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/cancel`, { reason: 'จบทดสอบ' });
    } finally { await call(ADMIN, 'PUT', '/admin/borders/settings', { ...st, cross_border_enabled: false }); }
  });

  await t.test('ส่งออก: แผนที่ถึงด่านไม่ทันเรียกรถและจัดรถไม่ได้ · ส่งมอบที่ด่านต้องลงนามสองฝ่าย · งานข้ามแดนรวมเที่ยวและปลดหัวขาออกไม่ได้', async () => {
    const bd = (hm) => ({ border_id: B1.border_id, direction: 'export', cutoff_at: ts(4, hm), doc_ref: 'EX-1' }); const e = await create(job('kk', 'nk', { pickup_date: day(4), border: bd('11:00') }), 422); assert.equal(e.error, 'border_cutoff_missed'); assert.ok(new Date(e.arrive_at) > new Date(e.cutoff_at)); assert.equal((await create(job('kk', 'nk', { border: { border_id: B1.border_id, direction: 'export' } }), 400)).field, 'border.cutoff_at');
    const id = (await create(job('kk', 'nk', { pickup_date: day(4), border: bd('16:00') }))).job_id; await award(id, A); const v = await truck(A); const d = await driver(A, 'คนขับส่งออก'); assert.equal((await assign(A, id, v, d, { plan_start_at: ts(4, '13:00'), plan_end_at: ts(4, '23:00') }, 422)).error, 'border_cutoff_missed'); await assign(A, id, v, d); assert.equal((await call(A.tok, 'POST', `/logistics/fleet/works/transport_job/${id}/plan`, { plan_start_at: ts(4, '13:00'), plan_end_at: ts(4, '23:00') }, 422)).error, 'border_cutoff_missed');
    await step(A, id, { status: 'picked_up' }); await step(A, id, { status: 'in_transit' }); assert.equal((await step(A, id, { status: 'delivered' }, 400)).error, 'handover_name_required'); await step(A, id, { status: 'delivered', handover: HO }); assert.equal((await call(S.tok, 'GET', `${T}/border-jobs/${id}`)).handover.to_name, 'ท้าวสมพอน');
    const a = (await create(job('nk', 'kk', { pricing_mode: 'fixed', border: { border_id: B1.border_id, direction: 'import' } }))).job_id; const b = (await create(job('nk', 'kk', { pricing_mode: 'fixed' }))).job_id; assert.equal((await call(S.tok, 'POST', `${T}/jobs/merge/check`, { job_ids: [a, b] }, 409)).error, 'border_job_not_mergeable'); for (const k of [a, b]) await call(S.tok, 'POST', `${T}/jobs/${k}/cancel`, { reason: 'จบทดสอบ' });
  });

  await t.test('T12 งานกลับที่ทำให้พลาดนัดด่านถูกตัดออกแม้ราคาสูงกว่า · รับงานที่ตัดออกไม่ได้ · รับงานที่ใช้ได้แล้วจองรถทันที', async () => {
    const v = await truck(A); const d = await driver(A, 'คนขับเที่ยวกลับ'); const D = 8; const mk = async (a, b, o = {}) => { const r = await create(job(a, b, { pickup_date: day(D), pickup_time_from: '09:00', pricing_mode: 'fixed', ...o })); await toBoard(r.job_id); return r; };
    const hi = await mk('kk', 'kr'); const lo = await mk('kk', 'ud'); await price(hi, lo); const input = { vehicle_id: v.carrier_vehicle_id, lat: 16.44, lng: 102.83, free_at: ts(D, '08:00'), days: 0, deadline: { kind: 'border', border_id: B1.border_id, at: ts(D, '20:00') } };
    const r = await call(A.tok, 'POST', `${BHP}/search`, input); const H = r.rejected.find((x) => x.job_id === hi.job_id); const L = r.fit.find((x) => x.job_id === lo.job_id); assert.ok(H && L); assert.ok(H.revenue > L.revenue, 'งานที่ตัดออกราคาสูงกว่า'); assert.ok(H.why.some((w) => w.code === 'miss_border')); assert.ok(L.gain > 0 && L.checks[0].slack_min > 0); assert.equal(r.empty.to, B1.name); assert.ok(r.estimated.length);
    assert.equal(L.gain, Math.round((L.net - L.cost.distance - L.cost.wait - L.cost.swap) * 100) / 100); const bad = await call(A.tok, 'POST', `${BHP}/accept`, { ...input, job_id: hi.job_id, driver_id: d }, 409); assert.equal(bad.error, 'backhaul_rejected'); assert.equal((await view(S, hi.job_id)).status, 'open');
    assert.equal((await call(A.tok, 'POST', `${BHP}/search`, { ...input, max_detour_km: 0.5 })).rejected.find((x) => x.job_id === lo.job_id).why[0].code, 'over_detour'); await call(X.tok, 'POST', `${BHP}/search`, input, 404);
    const ok = await call(A.tok, 'POST', `${BHP}/accept`, { ...input, job_id: lo.job_id, driver_id: d }); assert.equal(ok.job_no, lo.job_no); const b = (await db.query(`SELECT resource_type FROM logistics.resource_booking WHERE source_id = $1 AND status = 'active' ORDER BY 1`, [lo.job_id])).rows.map((x) => x.resource_type); assert.deepEqual(b, ['driver', 'vehicle']); assert.equal((await call(A.tok, 'POST', `${BHP}/accept`, { ...input, job_id: lo.job_id, driver_id: d }, 409)).error, 'job_taken');
    // งานถัดไปในปฏิทินเป็นนัดอัตโนมัติ: ค้นใหม่จากขอนแก่นวันก่อนหน้า งานที่กลับมาไม่ทันถูกตัด
    const late = await create(job('kk', 'kr', { pickup_date: day(D - 1), pickup_time_from: '23:00', pricing_mode: 'fixed' })); await toBoard(late.job_id); const q = await call(A.tok, 'POST', `${BHP}/search`, { vehicle_id: v.carrier_vehicle_id, lat: 16.44, lng: 102.83, free_at: ts(D - 1, '18:00'), days: 0 }); assert.equal(q.deadlines[0].kind, 'next_job'); assert.ok(q.rejected.find((x) => x.job_id === late.job_id).why.some((w) => w.code === 'miss_next_job')); for (const k of [hi, late]) await call(S.tok, 'POST', `${T}/jobs/${k.job_id}/cancel`, { reason: 'จบทดสอบ' });
    await call(A.tok, 'PUT', `${BHP}/costs`, { cost_per_km: 30, wait_cost_per_hour: 100, swap_cost: 0 }); assert.equal((await call(A.tok, 'GET', `${BHP}/options?vehicle_id=${v.carrier_vehicle_id}`)).cost.cost_per_km, 30); await call(A.tok, 'PUT', `${BHP}/costs`, { cost_per_km: -1, wait_cost_per_hour: 0, swap_cost: 0 }, 400);
  });

  await t.test('T12 กำหนดคืนตู้: รถที่ยังถือตู้ต้องคืนทัน — งานราคาสูงที่คืนไม่ทันถูกตัดอัตโนมัติ', async () => {
    const no = boxNo(); const cu = (await equip(S, { kind: 'container', registry_no: no, type: 'dry', size: '40hc' })).equipment_id; const tr = await skeleton(A); const v = await tractor(A); const d = await driver(A, 'คนขับถือตู้');
    const id = (await create(job('nk', 'kk', { vehicle_class: 'trailer', rig: { need: 'tractor_trailer', mode: 'live', container_size: '40hc', container_id: cu, return: { by: 'carrier', depot: DEPOT, due_at: ts(3, '22:00') } }, border: { border_id: B1.border_id, direction: 'import', seal_no: 'BX-1' } }))).job_id; await award(id, A); await assign(A, id, v, d, { rig: { trailer_id: tr.id } }); await call(S.tok, 'POST', `${T}/jobs/${id}/border/release`, { status: 'released', released_by_name: 'นายด่าน', release_ref: 'R-2' });
    await step(A, id, { status: 'picked_up', rig: { trailer: tr.no, container: no, seal_no: 'BX-1' }, handover: HO }); await step(A, id, { status: 'in_transit' }); await step(A, id, { status: 'delivered' }); const o = await call(A.tok, 'GET', `${BHP}/options?vehicle_id=${v.carrier_vehicle_id}`); assert.equal(o.deadlines[0].kind, 'return');
    const full = { need: 'full', mode: 'live', container_size: '40hc' }; const mk = async (b) => { const r = await create(job('kk', b, { vehicle_class: 'trailer', pickup_date: day(3), pickup_time_from: '09:00', pricing_mode: 'fixed', rig: full })); await toBoard(r.job_id); return r; }; const hi = await mk('kr'); const lo = await mk('ud'); await price(hi, lo); const r = await call(A.tok, 'POST', `${BHP}/search`, { vehicle_id: v.carrier_vehicle_id, lat: 16.44, lng: 102.83, free_at: ts(3, '08:00'), days: 0 });
    const H = r.rejected.find((x) => x.job_id === hi.job_id); assert.ok(H.why.some((w) => w.code === 'miss_return')); const L = r.fit.find((x) => x.job_id === lo.job_id); assert.ok(L, JSON.stringify(r.rejected.find((x) => x.job_id === lo.job_id))); assert.ok(H.revenue > L.revenue); for (const k of [hi, lo]) await call(S.tok, 'POST', `${T}/jobs/${k.job_id}/cancel`, { reason: 'จบทดสอบ' });
  });
});
