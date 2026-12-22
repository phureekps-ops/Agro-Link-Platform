/*
 * ระบบขนส่งรวม ช่วง 7 (db/grant_logistics_heavy_lg7.sql · lib/rig.js · routes/rig.js yard.js) — real HTTP API + real PostgreSQL
 * เกณฑ์: T03 (จองชนพร้อมกัน ไม่มีหาง/คนขับค้าง) · T06 (ถอดหัว: ลานรับฝากก่อนหัวจึงว่าง) · T10 (ปิดเที่ยวได้แม้รอคืนตู้ · ภาระคืนปิดไม่ได้ถ้าไม่มีหลักฐาน) · รันเฉพาะ DAIRY_DB_TEST=1
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const RG = require('../src/lib/rig');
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

test('เลขตู้ ISO 6346 · เตือนตามกำหนดที่มาถึงก่อน ไม่เตือนซ้ำ', () => {
  assert.equal(RG.containerCheck('CSQU3054383'), true); assert.equal(RG.containerCheck('CSQU 305438-3'), true); assert.equal(RG.containerCheck('CSQU3054384'), false); assert.equal(RG.containerCheck('ABC123'), false);
  const now = Date.now(); const at = (h) => new Date(now + h * 3600e3); const H = [12, 4];
  assert.equal(RG.alertDue({ due_at: at(20), alerted: [] }, H, now), null);
  assert.equal(RG.alertDue({ due_at: at(11), alerted: [] }, H, now).code, 12); assert.equal(RG.alertDue({ due_at: at(11), alerted: [12] }, H, now), null);
  assert.equal(RG.alertDue({ due_at: at(3), alerted: [12] }, H, now).code, 4); assert.equal(RG.alertDue({ due_at: at(-1), alerted: [12, 4] }, H, now).code, 0); assert.equal(RG.alertDue({ due_at: at(-1), alerted: [0] }, H, now), null);
  // กรอบจอดขายมาถึงก่อนวันคืน
  const s = RG.alertDue({ due_at: at(100), sell_by_at: at(3), loaded: true, alerted: [] }, H, now); assert.equal(s.kind, 'sell'); assert.equal(s.code, 1004);
  assert.equal(RG.alertDue({ due_at: at(100), sell_by_at: at(3), loaded: false, alerted: [] }, H, now), null, 'ขายหมดแล้วไม่เตือนกรอบขาย');
  assert.equal(RG.alertDue({ due_at: at(2), sell_by_at: at(3), loaded: true, alerted: [] }, H, now).kind, 'due');
});
test('สิทธิ์พนักงาน: ผู้จัดรถดูแลหาง/ตู้และปิดภาระคืนได้ · เจ้าหน้าที่ศูนย์รับฝากได้ · ผู้ดูอย่างเดียวทำไม่ได้', () => {
  const id = crypto.randomUUID(); const T = '/transport-network';
  for (const [r, m, p, ok] of [['fleet', 'POST', `${T}/equipment`, true], ['dispatcher', 'POST', `${T}/carrier/jobs/${id}/rig`, true], ['fleet', 'POST', `${T}/returns/${id}/close`, true], ['hub', 'POST', `/hub/transfers/${id}/confirm`, true], ['hub', 'PUT', `/hub/slots/${id}`, true], ['hub', 'POST', `${T}/equipment`, false],
    ['viewer', 'GET', `${T}/returns`, true], ['viewer', 'POST', `${T}/returns/${id}/close`, false], ['viewer', 'POST', `/hub/transfers/${id}/confirm`, false], ['fleet', 'POST', `${T}/returns/${id}/job`, false]]) assert.equal(LS.allowed(`logistics.${r}`, m, p), ok, `${r} ${m} ${p}`);
});

test('ระบบขนส่งรวม ช่วง 7: หัวลาก หาง และตู้', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client(); await db.connect();
  const JWT_SECRET = `rg-${crypto.randomBytes(8).toString('hex')}`; const port = 20000 + Math.floor(Math.random() * 19000); const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `rg-${port}`), OSRM_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  const T = '/transport-network'; const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  for (const vc of ['trailer', '10w']) await db.query(`INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, base_price, price_per_km, created_by) SELECT $1, 0, 1500, 20, 'rig-test' WHERE NOT EXISTS (SELECT 1 FROM procurement.freight_pricing_rule WHERE active AND vehicle_class = $1)`, [vc]);
  const S = await org('Buyer', 'ผู้นำเข้า'); const Y = await org('Cooperative', 'สหกรณ์ลานจอด'); const A = await org('Logistics', 'ขนส่ง ก'); const B = await org('Logistics', 'ขนส่ง ข'); const X = await org('Logistics', 'ไม่เกี่ยวข้อง');
  const tractor = async (o, extra = {}) => (await call(o.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Trailer', license_plate: `70-${num += 1}`, plate_province: 'หนองคาย', wheel_class: 'trailer', body_type: 'tractor', coupling: '2', capacity_ton: 32, ...extra }, 201));
  const driver = async (o, name) => (await call(o.tok, 'POST', '/logistics/drivers', { full_name: `${name} ${tag}`, phone: '0811111111', license_no: `RG${num += 1}`, license_expires_on: day(400) }, 201)).driver_id;
  const equip = async (o, b, code = 201) => (await call(o.tok, 'POST', `${T}/equipment`, { plate_province: 'หนองคาย', ...b }, code));
  const skeleton = async (o, extra = {}) => { const no = `71-${num += 1}`; return { no, id: (await equip(o, { kind: 'trailer', registry_no: no, type: 'skeleton', size: '40hc', coupling: '2', max_load_tons: 30, tare_tons: 5, ...extra })).equipment_id }; };
  const box = async (o, extra = {}) => { const no = boxNo(); return { no, id: (await equip(o, { kind: 'container', registry_no: no, type: 'dry', size: '40hc', tare_tons: 4, owner_name: 'สายเรือทดสอบ', ...extra })).equipment_id }; };
  const PL = { nk: { name: 'ด่านหนองคาย', address: 'ลานตู้หนองคาย', province: 'หนองคาย', lat: 17.8783, lng: 102.742, contact_name: 'ผู้ส่ง', contact_phone: '0811111111' }, tt: { name: 'ตลาดไท', address: 'คลองหลวง', province: 'ปทุมธานี', lat: 14.0795, lng: 100.6235, receiver_name: 'ผู้รับ', receiver_phone: '0822222222' } };
  const DEPOT = { name: 'ลานตู้ลาดกระบัง', address: 'ICD ลาดกระบัง', province: 'กรุงเทพมหานคร', lat: 13.7306, lng: 100.7779, contact_name: 'เจ้าหน้าที่ลานตู้', contact_phone: '0833333333' };
  let dayNo = 3; const due = (d) => `${day(d)}T17:00:00+07:00`;
  const jobBody = (rig, o = {}) => ({ cargo_type: 'vegetable_fruit', cargo_desc: 'ผลไม้บรรจุตู้', quantity: 1, quantity_unit: 'ตู้', weight_tons: 18, vehicle_class: 'trailer', origin: PL.nk, destination: PL.tt, pickup_date: day(dayNo), pickup_time_from: '08:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'bidding', bid_hours: 24, rig, ...o });
  const award = async (jobId, o, price = 12000) => { const b = await call(o.tok, 'PUT', `${T}/carrier/jobs/${jobId}/bid`, { price }); await call(S.tok, 'POST', `${T}/jobs/${jobId}/award`, { bid_id: b.bid_id }); };
  const view = async (o, id) => (await call(o.tok, 'GET', `${T}/jobs/mine`)).find((j) => j.job_id === id);
  const cview = async (o, id) => (await call(o.tok, 'GET', `${T}/carrier/jobs`)).mine.find((j) => j.job_id === id);
  const booked = async (id) => (await db.query(`SELECT resource_type, status FROM logistics.resource_booking WHERE source_id = $1 AND status = 'active' ORDER BY resource_type`, [id])).rows.map((r) => r.resource_type);
  const drive = async (tok, id, events) => (await raw(null, 'POST', '/driver-work/events', { events: events.map((e) => ({ event_id: crypto.randomUUID(), work_kind: 'transport_job', work_id: id, recorded_at: new Date().toISOString(), ...e })) }, { 'X-Driver-Token': tok })).json.results;
  const work = async (tok) => (await raw(null, 'GET', '/driver-work', undefined, { 'X-Driver-Token': tok })).json.works;

  await t.test('ทะเบียนหางและตู้: เลขตู้ผิดไม่รับ · ซ้ำไม่ได้ · องค์กรอื่นไม่เห็น', async () => {
    const e = await equip(A, { kind: 'container', registry_no: 'CSQU3054384', type: 'dry', size: '40' }, 400); assert.equal(e.error, 'invalid_container_no');
    const k = await skeleton(A); assert.equal((await equip(A, { kind: 'trailer', registry_no: k.no.replace('-', ' - '), type: 'skeleton' }, 409)).error, 'equipment_exists');
    const l = (await call(A.tok, 'GET', `${T}/equipment`)).equipment; assert.equal(l.find((x) => x.equipment_id === k.id).state, 'free'); assert.equal((await call(X.tok, 'GET', `${T}/equipment`)).equipment.length, 0);
    await call(X.tok, 'PUT', `${T}/equipment/${k.id}`, { registry_no: k.no, plate_province: 'หนองคาย', type: 'skeleton' }, 404); await call(X.tok, 'GET', `${T}/equipment/${k.id}/log`, undefined, 404);
    await call(A.tok, 'POST', `${T}/equipment/${k.id}/status`, { status: 'inactive' });
  });

  await t.test('เงื่อนไขก่อนเรียกรถ: ต้องบอกเงื่อนไขคืนตู้ · ผู้ขนส่งเห็นก่อนรับงาน แต่ไม่เห็นเลขตู้', async () => {
    assert.equal((await call(S.tok, 'POST', `${T}/jobs`, jobBody({ need: 'tractor_trailer', mode: 'live', container_size: '40hc' }), 400)).error, 'return_terms_required');
    assert.equal((await call(S.tok, 'POST', `${T}/jobs`, jobBody({ need: 'full', mode: 'live', container_size: '40hc' }, { vehicle_class: '10w' }), 409)).error, 'rig_vehicle_class');
    assert.equal((await call(S.tok, 'POST', `${T}/jobs`, jobBody({ need: 'full', mode: 'live', container_size: '40hc' }, { temp_min_c: 2, temp_max_c: 8 }), 400)).error, 'rig_reefer_required');
    const k = await box(S); const j = await call(S.tok, 'POST', `${T}/jobs`, jobBody({ need: 'tractor_trailer', mode: 'live', container_size: '40hc', container_id: k.id, return: { by: 'carrier', depot: DEPOT, due_at: due(dayNo + 3), late_fee_per_day: 1500, docs: 'ใบ EIR' } }), 201);
    const o = (await call(A.tok, 'GET', `${T}/carrier/jobs`)).open.find((x) => x.job_id === j.job_id); assert.equal(o.rig.return.late_fee_per_day, 1500); assert.equal(o.rig.return.province, 'กรุงเทพมหานคร'); assert.equal(o.rig.trailer_by, 'carrier'); assert.equal(o.rig.container_by, 'requester'); assert.ok(!JSON.stringify(o).includes(k.no), 'ยังไม่เห็นเลขตู้');
    // ตู้ที่จองแล้วใช้กับงานอื่นเวลาเดียวกันไม่ได้หลังจัดรถ (ดู T03)
    await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/cancel`, { reason: 'จบทดสอบ' }); dayNo += 1;
  });

  await t.test('T03 สองงานจองหัวเดียวกันพร้อมกัน: สำเร็จหนึ่ง อีกงานได้ 409 ไม่มีหางหรือคนขับค้างจอง', async () => {
    const v = await tractor(A); const jobs = []; const rigs = [];
    for (let i = 0; i < 2; i += 1) { const j = await call(S.tok, 'POST', `${T}/jobs`, jobBody({ need: 'full', mode: 'live', container_size: '40hc' }), 201); await award(j.job_id, A); jobs.push(j.job_id); rigs.push({ trailer: await skeleton(A), box: await box(A), drv: await driver(A, `คนขับ${i}`) }); }
    const go = (i) => raw(A.tok, 'POST', `${T}/carrier/jobs/${jobs[i]}/assign`, { carrier_vehicle_id: v.carrier_vehicle_id, driver_id: rigs[i].drv, rig: { trailer_id: rigs[i].trailer.id, container_id: rigs[i].box.id } });
    const res = await Promise.all([go(0), go(1)]); assert.deepEqual(res.map((r) => r.status).sort(), [200, 409]); const lose = res.findIndex((r) => r.status === 409); assert.equal(res[lose].json.error, 'time_conflict');
    assert.deepEqual(await booked(jobs[1 - lose]), ['container', 'driver', 'trailer', 'vehicle']); assert.deepEqual(await booked(jobs[lose]), []);
    const left = (await call(A.tok, 'GET', `${T}/equipment`)).equipment; assert.equal(left.find((x) => x.equipment_id === rigs[lose].trailer.id).state, 'free'); assert.equal(left.find((x) => x.equipment_id === rigs[1 - lose].trailer.id).state, 'booked');
    // หัวว่างแต่หางชน = ไม่จองทั้งชุด
    const v2 = await tractor(A); const r = await call(A.tok, 'POST', `${T}/carrier/jobs/${jobs[lose]}/assign`, { carrier_vehicle_id: v2.carrier_vehicle_id, driver_id: rigs[lose].drv, rig: { trailer_id: rigs[1 - lose].trailer.id, container_id: rigs[lose].box.id } }, 409);
    assert.equal(r.error, 'time_conflict'); assert.equal(r.resource, 'trailer'); assert.deepEqual(await booked(jobs[lose]), []); const now = await cview(A, jobs[lose]); assert.equal(now.vehicle, null); assert.equal(now.rig.container, null);
    // ปฏิทินผู้ขนส่งเห็นหางและตู้
    const cal = await call(A.tok, 'GET', `/logistics/fleet/calendar?from=${day(dayNo)}&days=2`); assert.ok(cal.equipment.length >= 4); assert.ok(cal.bookings.some((x) => x.resource === 'trailer' && x.resource_id === rigs[1 - lose].trailer.id));
    for (const id of jobs) await call(S.tok, 'POST', `${T}/jobs/${id}/cancel`, { reason: 'จบทดสอบ' }); assert.deepEqual(await booked(jobs[1 - lose]), []); dayNo += 2;
  });

  await t.test('ความเข้ากันได้: สลัก ขนาดตู้ น้ำหนัก · รถทั่วไปรับงานหัวลากไม่ได้ และกลับกัน', async () => {
    const j = await call(S.tok, 'POST', `${T}/jobs`, jobBody({ need: 'full', mode: 'live', container_size: '40hc' }), 201); await award(j.job_id, A); const d = await driver(A, 'คนขับเข้ากัน'); const v = await tractor(A); const wide = await tractor(A, { coupling: '3.5' });
    const plain = await call(A.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Trailer', license_plate: `72-${num += 1}`, plate_province: 'หนองคาย', wheel_class: 'trailer', capacity_ton: 32 }, 201);
    const go = (veh, rig, code = 409) => call(A.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/assign`, { carrier_vehicle_id: veh.carrier_vehicle_id, driver_id: d, rig }, code); const tr = await skeleton(A); const bx = await box(A);
    assert.equal((await go(plain, {})).error, 'tractor_required'); const codes = async (veh, rig) => (await go(veh, rig)).problems.map((p) => p.code);
    assert.deepEqual(await codes(wide, { trailer_id: tr.id }), ['coupling']); const small = await skeleton(A, { size: '20', max_load_tons: 20 }); assert.deepEqual((await codes(v, { trailer_id: small.id, container_id: bx.id })).sort(), ['size', 'trailer_load']);
    const b20 = await box(A, { size: '20' }); assert.deepEqual(await codes(v, { trailer_id: tr.id, container_id: b20.id }), ['container_size']);
    await go(v, { trailer_id: tr.id }, 200); assert.deepEqual(await booked(j.job_id), ['driver', 'trailer', 'vehicle']);
    // ชุดยังไม่ครบ รับของไม่ได้
    assert.deepEqual((await call(A.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/status`, { status: 'picked_up' }, 409)).missing, ['container']);
    const n = await call(S.tok, 'POST', `${T}/jobs`, jobBody(undefined, { pickup_date: day(dayNo + 20) }), 201); await award(n.job_id, A); assert.equal((await call(A.tok, 'POST', `${T}/carrier/jobs/${n.job_id}/assign`, { carrier_vehicle_id: v.carrier_vehicle_id, driver_id: d }, 409)).error, 'tractor_needs_trailer');
    for (const id of [j.job_id, n.job_id]) await call(S.tok, 'POST', `${T}/jobs/${id}/cancel`, { reason: 'จบทดสอบ' }); dayNo += 2;
  });

  // ---------------------------------------------------------------- ลาน
  const HB = await call(Y.tok, 'POST', '/hub/hubs', { name: 'ลานสหกรณ์', address: 'ลานตลาดไท', province: 'ปทุมธานี', lat: 14.08, lng: 100.62, contact_name: 'หัวหน้าลาน', contact_phone: '0844444444', accept_public: true, is_yard: true }, 201); await call(ADMIN, 'POST', `/admin/hubs/hubs/${HB.hub_id}/approve`, {});
  const yard = () => call(Y.tok, 'GET', `/hub/hubs/${HB.hub_id}/yard`);
  await call(Y.tok, 'POST', `/hub/hubs/${HB.hub_id}/slots`, { codes: ['A1', 'A2'] }, 201); await call(Y.tok, 'POST', `/hub/hubs/${HB.hub_id}/slots`, { codes: ['P1', 'P2'], has_power: true }, 201); const slot = async (code) => (await yard()).slots.find((s) => s.code === code);
  const vA = await tractor(A); const dA = await driver(A, 'สมหมาย'); const tA = await skeleton(A);
  const reefer = await box(S, { type: 'reefer', tare_tons: 4.5 });
  let J; let link;

  await t.test('T06 ถอดหัว: ลานไม่รับหรือไม่มีไฟ = หัวยังติดงาน · รับฝากแล้วหัวไปเที่ยวใหม่ได้ หางและตู้อยู่ลาน มีงานคืน', async () => {
    J = (await call(S.tok, 'POST', `${T}/jobs`, jobBody({ need: 'tractor_trailer', mode: 'drop', container_size: '40hc', reefer: true, no_open: true, container_id: reefer.id, drop_hub_id: HB.hub_id, sell_hours: 48, return: { by: 'requester', depot: DEPOT, due_at: due(dayNo + 5), late_fee_per_day: 2000 } }, { temp_min_c: 2, temp_max_c: 8, destination: undefined }), 201)).job_id;
    await award(J, A); const as = await call(A.tok, 'POST', `${T}/carrier/jobs/${J}/assign`, { carrier_vehicle_id: vA.carrier_vehicle_id, driver_id: dA, rig: { trailer_id: tA.id } }); link = as.driver_token; assert.deepEqual(await booked(J), ['container', 'driver', 'trailer', 'vehicle']);
    assert.equal((await view(S, J)).destination.name, 'ลานสหกรณ์');
    // เลขตู้ไม่ตรง: หยุด และเปิดเหตุ
    const seal = 'SL778899'; const scan = { tractor: vA.license_plate, trailer: tA.no, container: reefer.no, seal_no: seal, temp_c: 4 };
    let r = await drive(link, J, [{ kind: 'status', data: { status: 'picked_up', rig: { ...scan, container: boxNo() } } }]); assert.equal(r[0].error, 'equipment_mismatch'); assert.equal(r[0].item, 'container'); assert.ok((await view(S, J)).incidents.some((i) => i.code === 'equipment_mismatch')); assert.equal((await view(S, J)).status, 'assigned');
    r = await drive(link, J, [{ kind: 'status', data: { status: 'picked_up', rig: { ...scan, seal_no: '' } } }]); assert.equal(r[0].error, 'seal_required');
    const id = crypto.randomUUID(); r = await drive(link, J, [{ event_id: id, kind: 'status', data: { status: 'picked_up', rig: scan } }, { event_id: id, kind: 'status', data: { status: 'picked_up', rig: scan } }, { kind: 'status', data: { status: 'in_transit' } }]); assert.deepEqual(r.map((x) => x.ok), [true, true, true]); assert.equal(r[1].duplicate, true);
    let w = (await work(link))[0]; assert.equal(w.rig.can_drop, true); assert.deepEqual(w.next, [], 'ไม่มีปุ่มส่งถึง'); assert.equal((await drive(link, J, [{ kind: 'status', data: { status: 'delivered' } }]))[0].error, 'custody_required');
    const y = await yard(); assert.equal(y.inbound[0].job_id, J); const p1 = await slot('P1'); assert.equal((await call(Y.tok, 'POST', `/hub/slots/${(await slot('A1')).slot_id}/reserve`, { job_id: J }, 409)).error, 'power_not_ready'); await call(Y.tok, 'POST', `/hub/slots/${p1.slot_id}/reserve`, { job_id: J });
    // ขอฝาก: ต้องมีรูป ซีลต้องตรง
    const data = { trailer: tA.no, container: reefer.no, seal_no: seal, temp_c: 4.5, condition: 'ปกติ', files: FILES }; assert.equal((await drive(link, J, [{ kind: 'drop', data: { ...data, files: [] } }]))[0].error, 'photo_or_signature_required'); assert.equal((await drive(link, J, [{ kind: 'drop', data: { ...data, seal_no: 'XX' } }]))[0].error, 'seal_mismatch');
    r = await drive(link, J, [{ kind: 'drop', data }]); assert.equal(r[0].transfer_status, 'pending'); w = (await work(link))[0]; assert.equal(w.rig.can_drop, false); assert.equal(w.rig.transfer.status, 'pending');
    // ลานยังไม่ยืนยัน: หัวลากยังจองอยู่ รับงานทับไม่ได้
    assert.deepEqual(await booked(J), ['container', 'driver', 'slot', 'trailer', 'vehicle']); const tr = (await yard()).inbound[0].transfer_id;
    await call(X.tok, 'POST', `/hub/transfers/${tr}/confirm`, {}, 404); assert.equal((await call(Y.tok, 'POST', `/hub/transfers/${tr}/confirm`, { slot_id: p1.slot_id, power_ok: false }, 409)).error, 'power_not_ready'); assert.equal((await call(Y.tok, 'POST', `/hub/transfers/${tr}/confirm`, { slot_id: (await slot('A1')).slot_id, power_ok: true }, 409)).error, 'power_not_ready');
    await call(Y.tok, 'POST', `/hub/transfers/${tr}/refuse`, { reason: 'ปลั๊กเสีย รอช่าง' }); assert.equal((await view(S, J)).status, 'in_transit'); assert.ok((await booked(J)).includes('vehicle'), 'ลานไม่รับ = คงการจอง'); assert.ok((await view(S, J)).incidents.some((i) => i.code === 'custody_refused'));
    const next = await call(S.tok, 'POST', `${T}/jobs`, jobBody({ need: 'full', mode: 'live', container_size: '40hc' }), 201); await award(next.job_id, A); const t2 = await skeleton(A); const b2 = await box(A); const again = { carrier_vehicle_id: vA.carrier_vehicle_id, driver_id: dA, rig: { trailer_id: t2.id, container_id: b2.id } };
    assert.equal((await call(A.tok, 'POST', `${T}/carrier/jobs/${next.job_id}/assign`, again, 409)).error, 'time_conflict');
    // ฝากใหม่ ลานยืนยัน → หัวและคนขับว่างทันที
    r = await drive(link, J, [{ kind: 'drop', data }]); assert.equal(r[0].ok, true); const tr2 = (await yard()).inbound[0].transfer_id; const c = await call(Y.tok, 'POST', `/hub/transfers/${tr2}/confirm`, { power_ok: true }); assert.equal(c.slot, 'P1');
    assert.equal((await view(S, J)).status, 'delivered'); assert.deepEqual(await booked(J), ['slot']); await call(A.tok, 'POST', `${T}/carrier/jobs/${next.job_id}/assign`, again);
    // หางและตู้ยังอยู่ในลาน ใช้กับงานอื่นไม่ได้ และมีงานคืน
    const p = (await yard()).parked; assert.deepEqual(p.map((x) => x.kind).sort(), ['container', 'trailer']); assert.ok(p.every((x) => x.job_id === J && x.loaded)); const eq = (await call(A.tok, 'GET', `${T}/equipment`)).equipment.find((x) => x.equipment_id === tA.id); assert.equal(eq.state, 'parked'); assert.equal(eq.custody.hub_name, 'ลานสหกรณ์');
    const e = await call(A.tok, 'POST', `${T}/carrier/jobs/${next.job_id}/assign`, { ...again, rig: { trailer_id: tA.id } }, 409); assert.equal(e.error, 'return_pending');
    const ret = (await call(S.tok, 'GET', `${T}/returns`)).returns; assert.equal(ret.length, 2); const mineR = ret.find((x) => x.kind === 'container'); assert.equal(mineR.my_role, 'responsible'); assert.equal(mineR.state, 'in_use'); assert.equal(mineR.holder.slot, 'P1'); assert.equal((await call(X.tok, 'GET', `${T}/returns`)).returns.length, 0); assert.equal((await call(Y.tok, 'GET', `${T}/returns`)).returns.length, 2);
    await call(S.tok, 'POST', `${T}/jobs/${next.job_id}/cancel`, { reason: 'จบทดสอบ' }); dayNo += 2;
  });

  await t.test('T10 คืนตู้: เที่ยวสินค้าปิดได้ · เตือน 12/4 ชั่วโมง · ไม่มีใบรับคืนปิดภาระไม่ได้ · เรียกรถไปคืน ลานปล่อย และปิดด้วยหลักฐาน', async () => {
    await call(S.tok, 'POST', `${T}/jobs/${J}/confirm-received`, {}); assert.equal((await view(S, J)).status, 'completed'); const task = async (kind = 'container') => (await call(S.tok, 'GET', `${T}/returns`)).returns.find((x) => x.kind === kind); let r = await task(); assert.equal(r.closed_at, null, 'เที่ยวจบ ภาระคืนยังอยู่');
    assert.equal((await call(S.tok, 'POST', `${T}/returns/${r.task_id}/close`, { receipt_no: 'EIR-1', files: FILES }, 409)).error, 'still_loaded'); assert.equal((await call(S.tok, 'POST', `${T}/returns/${r.task_id}/job`, { pickup_date: day(dayNo) }, 409)).error, 'still_loaded');
    const cu = (await yard()).parked.find((x) => x.kind === 'container'); await call(Y.tok, 'POST', `/hub/custody/${cu.custody_id}/emptied`, {}); r = await task(); assert.equal(r.state, 'ready');
    // เตือน (ฟังก์ชันเดียวกับงานตั้งเวลา)
    const scan = async (h) => { await db.query('BEGIN'); await db.query(`UPDATE logistics.return_task SET due_at = now() + make_interval(mins => $2) WHERE task_id = $1`, [r.task_id, h * 60]); await RG.scan(db); await db.query('COMMIT'); return (await db.query(`SELECT title FROM logistics.work_notice WHERE org_id = $1 AND work_id = $2 ORDER BY notice_id DESC LIMIT 1`, [S.id, J])).rows[0].title; };
    assert.match(await scan(11), /ภายใน 12 ชั่วโมง/); assert.match(await scan(3), /ภายใน 4 ชั่วโมง/); assert.match(await scan(-1), /เลยกำหนดคืน/); const k = async () => (await db.query('SELECT count(*)::int AS k FROM logistics.work_notice WHERE work_id = $1', [J])).rows[0].k; const before = await k(); await RG.scan(db); assert.equal(await k(), before, 'ไม่เตือนซ้ำ');
    r = await task(); assert.equal(r.late, true); assert.equal(r.late_fee_per_day, 2000);
    for (const [b, e] of [[{ files: FILES }, 'receipt_required'], [{ receipt_no: 'EIR-1' }, 'return_proof_required'], [{ kind: 'transferred', receipt_no: 'TR-1', files: FILES }, 'note_required']]) assert.equal((await call(S.tok, 'POST', `${T}/returns/${r.task_id}/close`, b, 400)).error, e);
    await call(X.tok, 'POST', `${T}/returns/${r.task_id}/close`, { receipt_no: 'EIR-1', files: FILES }, 404); await db.query('BEGIN'); await db.query(`UPDATE logistics.return_task SET state = 'returned', closed_at = now(), receipt_no = 'X1' WHERE task_id = $1`, [r.task_id]); await assert.rejects(db.query('COMMIT'), /ไม่มีใบรับคืน/, 'ฐานข้อมูลไม่ยอมแม้โค้ดผิด');
    // เรียกรถไปคืน: ตู้พร้อมหางเดิม
    const v2 = await tractor(B); const d2 = await driver(B, 'คนขับคืนตู้'); const rj = await call(S.tok, 'POST', `${T}/returns/${r.task_id}/job`, { pickup_date: day(dayNo), pricing_mode: 'bidding', payment_method: 'transfer' }, 201); assert.equal((await task()).state, 'assigned'); assert.equal((await call(S.tok, 'POST', `${T}/returns/${r.task_id}/job`, { pickup_date: day(dayNo) }, 409)).error, 'return_job_exists');
    await call(S.tok, 'POST', `${T}/jobs/${rj.job_id}/cancel`, { reason: 'เปลี่ยนวัน' }); assert.equal((await task()).state, 'ready', 'ยกเลิกรถคืน = กลับไปรอคืน'); const rk = await call(S.tok, 'POST', `${T}/returns/${r.task_id}/job`, { pickup_date: day(dayNo), pricing_mode: 'bidding', payment_method: 'transfer' }, 201);
    await award(rk.job_id, B, 5000); const as = await call(B.tok, 'POST', `${T}/carrier/jobs/${rk.job_id}/assign`, { carrier_vehicle_id: v2.carrier_vehicle_id, driver_id: d2 }); assert.deepEqual(await booked(rk.job_id), ['container', 'driver', 'trailer', 'vehicle']);
    const pick = { kind: 'status', data: { status: 'picked_up', rig: { trailer: tA.no, container: reefer.no } } }; assert.equal((await drive(as.driver_token, rk.job_id, [pick]))[0].error, 'release_required'); assert.equal((await yard()).outbound[0].job_id, rk.job_id);
    await call(Y.tok, 'POST', `/hub/hubs/${HB.hub_id}/release`, { job_id: rk.job_id, condition: 'ตู้เปล่า สะอาด', files: FILES }); assert.equal((await yard()).parked.length, 2, 'คนขับยังไม่ยืนยัน = ยังอยู่กับลาน');
    assert.deepEqual((await drive(as.driver_token, rk.job_id, [pick, { kind: 'status', data: { status: 'in_transit' } }])).map((x) => x.ok), [true, true]); assert.equal((await yard()).parked.length, 0); assert.equal((await slot('P1')).booking, null, 'ช่องว่างแล้ว');
    assert.equal((await task()).holder.plate, v2.license_plate); await drive(as.driver_token, rk.job_id, [{ kind: 'status', data: { status: 'delivered' } }]); assert.equal((await view(S, rk.job_id)).status, 'delivered'); assert.equal((await task()).state, 'assigned', 'ถึงลานตู้แล้วแต่ยังไม่มีใบรับคืน');
    await call(B.tok, 'POST', `${T}/returns/${r.task_id}/close`, { receipt_no: 'EIR-2026-01', files: FILES }); assert.equal(await task(), undefined); const done = (await call(S.tok, 'GET', `${T}/returns?scope=closed`)).returns.find((x) => x.task_id === r.task_id); assert.equal(done.receipt_no, 'EIR-2026-01'); assert.equal(done.files.length, 1); assert.equal((await raw(null, 'GET', done.files[0].url)).status, 200);
    const e = (await call(S.tok, 'GET', `${T}/equipment`)).equipment.find((x) => x.equipment_id === reefer.id); assert.equal(e.state, 'free'); const tt = (await call(A.tok, 'GET', `${T}/returns`)).returns.find((x) => x.kind === 'trailer' && x.registry_no === tA.no); assert.equal(tt.holder.name.startsWith('ขนส่ง ข'), true); await call(A.tok, 'POST', `${T}/returns/${tt.task_id}/close`, { receipt_no: 'รับหางคืน 1', files: FILES }); assert.equal((await call(ADMIN, 'GET', '/admin/returns')).returns.some((x) => [r.task_id, tt.task_id].includes(x.task_id)), false); dayNo += 2;
  });

  await t.test('รอลงของ (live): ส่งถึงแล้วหางของผู้ขนส่งว่างทันที · ตู้รอคืนโดยผู้ขนส่ง · ซีลไม่ตรงหยุดงาน และผู้เรียกแก้ซีลพร้อมเหตุผล', async () => {
    const k = await box(S); const v = await tractor(A); const d = await driver(A, 'คนขับสด'); const tr = await skeleton(A); const j = (await call(S.tok, 'POST', `${T}/jobs`, jobBody({ need: 'tractor_trailer', mode: 'live', container_size: '40hc', container_id: k.id, return: { by: 'carrier', depot: DEPOT, due_at: due(dayNo + 3) } }), 201)).job_id; await award(j, A);
    await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/assign`, { carrier_vehicle_id: v.carrier_vehicle_id, driver_id: d }); assert.equal((await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/rig`, { container_id: k.id }, 403)).error, 'not_your_equipment'); await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/rig`, { trailer_id: tr.id });
    await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/status`, { status: 'picked_up', rig: { trailer: tr.no, container: k.no, seal_no: 'S1' } }); await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/status`, { status: 'in_transit' }); assert.equal((await call(A.tok, 'POST', `${T}/jobs/${j}/rig`, { seal_no: 'S2', reason: 'ด่านเปิดตรวจ' }, 404)).error, 'job_not_found'); assert.equal((await call(S.tok, 'POST', `${T}/jobs/${j}/rig`, { seal_no: 'S2' }, 400)).error, 'reason_required'); assert.equal((await call(S.tok, 'POST', `${T}/jobs/${j}/rig`, { seal_no: 'S2', reason: 'ด่านเปิดตรวจ' })).rig.seal_no, 'S2');
    await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/status`, { status: 'delivered' }); const eq = (await call(A.tok, 'GET', `${T}/equipment`)).equipment.find((x) => x.equipment_id === tr.id); assert.equal(eq.state, 'free'); const r = (await call(A.tok, 'GET', `${T}/returns`)).returns.find((x) => x.registry_no === k.no); assert.equal(r.my_role, 'responsible'); assert.equal(r.state, 'ready'); assert.equal(r.holder.kind, 'carrier');
    assert.equal((await call(A.tok, 'PUT', `${T}/returns/${r.task_id}`, { due_at: due(30) }, 403)).error, 'requester_only'); await call(S.tok, 'PUT', `${T}/returns/${r.task_id}`, { due_at: due(30) });
    // ตู้เดียวกันใช้กับงานใหม่ไม่ได้จนกว่าจะคืน
    const j2 = await call(S.tok, 'POST', `${T}/jobs`, jobBody({ need: 'tractor_trailer', mode: 'live', container_size: '40hc', container_id: k.id, no_return: true }, { pickup_date: day(dayNo + 10) }), 409); assert.equal(j2.error, 'return_pending');
    await call(A.tok, 'POST', `${T}/returns/${r.task_id}/close`, { kind: 'transferred', receipt_no: 'TF-9', note: 'สายเรือรับโอนที่ปลายทาง', files: FILES }); dayNo += 2;
  });

  await t.test('หลายจุดส่ง: ตู้ห้ามเปิดซีลส่งได้จุดเดียว · ลานต้องเป็นจุดสุดท้าย · งานหัวลากรวมกับงานอื่นไม่ได้', async () => {
    const p = (k, lots, kind = 'delivery') => ({ kind, name: k.name, address: k.address, province: k.province, lat: k.lat, lng: k.lng, contact_name: k.contact_name || k.receiver_name, contact_phone: k.contact_phone || k.receiver_phone, lots }); const L = [{ lot_no: 'A', product: 'ส้ม', quantity: 100, unit: 'ลัง', weight_tons: 5, cargo_type: 'vegetable_fruit' }]; const q = (n) => [{ lot_no: 'A', quantity: n }];
    const body = (stops, rig) => ({ cargo_type: 'vegetable_fruit', vehicle_class: 'trailer', pickup_date: day(dayNo), pickup_time_from: '08:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'bidding', bid_hours: 24, lots: L, stops, rig }); const full = { need: 'full', mode: 'live', container_size: '40hc' }; const hub = { kind: 'delivery', hub_id: HB.hub_id };
    assert.equal((await call(S.tok, 'POST', `${T}/jobs/multi`, body([p(PL.nk, q(100), 'pickup'), p(PL.tt, q(40)), p(DEPOT, q(60))], { ...full, no_open: true }), 409)).error, 'no_open_single_drop');
    assert.equal((await call(S.tok, 'POST', `${T}/jobs/multi`, body([p(PL.nk, q(100), 'pickup'), { ...hub, lots: q(40) }, p(PL.tt, q(60))], { ...full, mode: 'drop', drop_hub_id: HB.hub_id }), 409)).error, 'drop_hub_must_be_last');
    // แวะส่งก่อนแล้วฝากที่ลาน: ล็อตที่เหลือเข้าเป็นรอรับในศูนย์
    const j = (await call(S.tok, 'POST', `${T}/jobs/multi`, body([p(PL.nk, q(100), 'pickup'), p(PL.tt, q(40)), { ...hub, lots: q(60) }], { ...full, mode: 'drop', drop_hub_id: HB.hub_id }), 201)).job_id; await award(j, A); const v = await tractor(A); const d = await driver(A, 'คนขับหลายจุด'); const tr = await skeleton(A); const b = await box(A);
    const tok = (await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/assign`, { carrier_vehicle_id: v.carrier_vehicle_id, driver_id: d, rig: { trailer_id: tr.id, container_id: b.id } })).driver_token; await drive(tok, j, [{ kind: 'status', data: { status: 'picked_up', rig: { trailer: tr.no, container: b.no, seal_no: 'M1' } } }, { kind: 'status', data: { status: 'in_transit' } }]); let w = (await work(tok))[0]; assert.equal(w.rig.can_drop, false); const s3 = w.stops.find((s) => s.seq === 3); assert.deepEqual(s3.next, ['arrived']);
    const data = { trailer: tr.no, container: b.no, seal_no: 'M1', files: FILES }; assert.equal((await drive(tok, j, [{ kind: 'drop', data }]))[0].error, 'stops_remaining'); assert.equal((await drive(tok, j, [{ kind: 'status', data: { stop_id: s3.stop_id, status: 'delivered' } }]))[0].error, 'custody_required'); assert.equal((await call(Y.tok, 'POST', `/hub/stops/${s3.stop_id}/receive`, {}, 409)).error, 'custody_required');
    await drive(tok, j, [{ kind: 'status', data: { stop_id: w.stops.find((s) => s.seq === 2).stop_id, status: 'delivered' } }]); assert.equal((await drive(tok, j, [{ kind: 'drop', data }]))[0].ok, true); const tr2 = (await yard()).inbound.find((x) => x.job_id === j).transfer_id; assert.equal((await call(Y.tok, 'POST', `/hub/transfers/${tr2}/confirm`, {}, 400)).error, 'slot_required'); await call(Y.tok, 'POST', `/hub/transfers/${tr2}/confirm`, { slot_id: (await slot('A1')).slot_id });
    assert.equal((await view(S, j)).status, 'delivered'); const lots = (await call(Y.tok, 'GET', `/hub/hubs/${HB.hub_id}/lots`)).lots; assert.equal(lots.length, 1); assert.equal(lots[0].status, 'expected'); w = (await call(A.tok, 'GET', `${T}/returns`)).returns.filter((x) => [tr.no, b.no].includes(x.registry_no)); assert.equal(w.length, 2);
    assert.equal((await call(Y.tok, 'PUT', `/hub/slots/${(await slot('A1')).slot_id}`, { status: 'inactive' }, 409)).error, 'slot_occupied');
    const one = await call(S.tok, 'POST', `${T}/jobs`, jobBody(full, { pricing_mode: 'fixed' }), 201); const two = await call(S.tok, 'POST', `${T}/jobs`, jobBody(undefined, { pricing_mode: 'fixed', vehicle_class: '10w', weight_tons: 3 }), 201); assert.equal((await call(S.tok, 'POST', `${T}/jobs/merge/check`, { job_ids: [one.job_id, two.job_id] }, 409)).error, 'rig_job_not_mergeable');
    // จัดสรรอัตโนมัติ: งานหัวลากเสนอเฉพาะหัวลาก งานทั่วไปไม่เสนอหัวลาก
    const adm = async (id) => (await call(ADMIN, 'GET', `/admin/dispatch/jobs/${id}`)).candidates.flatMap((c) => c.trucks).filter((x) => x.license_plate === v.license_plate); const f1 = await adm(one.job_id); const f2 = await adm(two.job_id); assert.ok(f1.length && f1.every((x) => x.block !== 'tractor_only' && x.block !== 'not_tractor')); assert.ok(f2.length && f2.every((x) => x.block === 'tractor_only'), JSON.stringify(f2.map((x) => x.block)));
    for (const id of [one.job_id, two.job_id]) await call(S.tok, 'POST', `${T}/jobs/${id}/cancel`, { reason: 'จบทดสอบ' }); dayNo += 2;
  });

  await t.test('เจ้าของหางมารับเองจากลาน: ใบปล่อยที่ยืนยันสองฝ่ายปิดภาระหาง · ตู้ยังต้องมีใบรับคืน', async () => {
    const k = await box(S); const tr = await skeleton(A); const v = await tractor(A); const d = await driver(A, 'คนขับเจ้าของหาง'); const seal = 'OW1'; const scan = { trailer: tr.no, container: k.no };
    const j = (await call(S.tok, 'POST', `${T}/jobs`, jobBody({ need: 'tractor_trailer', mode: 'drop', container_size: '40hc', container_id: k.id, drop_hub_id: HB.hub_id, return: { by: 'requester', depot: DEPOT, due_at: due(dayNo + 5) } }), 201)).job_id; await award(j, A); await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/assign`, { carrier_vehicle_id: v.carrier_vehicle_id, driver_id: d, rig: { trailer_id: tr.id } });
    await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/status`, { status: 'picked_up', rig: { ...scan, seal_no: seal } }); await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/status`, { status: 'in_transit' }); const x = await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/drop`, { ...scan, seal_no: seal, files: FILES }, 201); await call(Y.tok, 'POST', `/hub/transfers/${x.transfer_id}/confirm`, { slot_id: (await slot('A2')).slot_id });
    await call(Y.tok, 'POST', `/hub/custody/${(await yard()).parked.find((q) => q.registry_no === k.no).custody_id}/emptied`, {}); const get = async (no, scope = 'open') => (await call(A.tok, 'GET', `${T}/returns?scope=${scope}`)).returns.find((q) => q.registry_no === no); const ct = (await call(S.tok, 'GET', `${T}/returns`)).returns.find((q) => q.registry_no === k.no);
    const rj = (await call(S.tok, 'POST', `${T}/returns/${ct.task_id}/job`, { pickup_date: day(dayNo), pricing_mode: 'bidding' }, 201)).job_id; await award(rj, A, 4000); await call(A.tok, 'POST', `${T}/carrier/jobs/${rj}/assign`, { carrier_vehicle_id: v.carrier_vehicle_id, driver_id: d }); const rel = await call(Y.tok, 'POST', `/hub/hubs/${HB.hub_id}/release`, { job_id: rj }); await call(A.tok, 'POST', `${T}/carrier/jobs/${rj}/status`, { status: 'picked_up', rig: scan });
    assert.equal((await get(tr.no, 'closed')).receipt_no, rel.transfer_no); assert.equal((await get(k.no)).state, 'assigned'); await call(A.tok, 'POST', `${T}/carrier/jobs/${rj}/status`, { status: 'in_transit' }); await call(A.tok, 'POST', `${T}/carrier/jobs/${rj}/status`, { status: 'delivered' });
    const l = (await call(A.tok, 'GET', `${T}/equipment`)).equipment; assert.equal(l.find((q) => q.equipment_id === tr.id).state, 'free'); assert.equal((await get(k.no)).state, 'assigned', 'ตู้ยังไม่มีใบรับคืน'); dayNo += 2;
  });
  await t.test('หัวลากเสียกลางทาง: เปลี่ยนหัวลากโดยหางและตู้เดิมยังอยู่กับงาน · ข้ามบริษัท = ผู้ครอบครองและภาระคืนย้ายไปรายใหม่', async () => {
    const k = await box(S); const v = await tractor(A); const v2 = await tractor(A); const vb = await tractor(B); const d = await driver(A, 'คนขับหัวเสีย'); const db2 = await driver(B, 'คนขับหัวแทน'); const tr = await skeleton(A); const scan = { trailer: tr.no, container: k.no, seal_no: 'B1' };
    const j = (await call(S.tok, 'POST', `${T}/jobs`, jobBody({ need: 'tractor_trailer', mode: 'live', container_size: '40hc', container_id: k.id, return: { by: 'carrier', depot: DEPOT, due_at: due(dayNo + 4) } }), 201)).job_id; await award(j, A); await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/assign`, { carrier_vehicle_id: v.carrier_vehicle_id, driver_id: d, rig: { trailer_id: tr.id } });
    await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/status`, { status: 'picked_up', rig: scan }); await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/assign`, { carrier_vehicle_id: v2.carrier_vehicle_id, driver_id: d, reason: 'หัวเดิมเสีย' }); const ret = async (o) => (await call(o.tok, 'GET', `${T}/returns`)).returns.find((x) => x.registry_no === k.no); assert.equal((await ret(A)).holder.plate, v2.license_plate); assert.equal((await ret(A)).my_role, 'responsible');
    await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/status`, { status: 'in_transit' }); const PLACE = { address: 'ริมถนนมิตรภาพ', province: 'ขอนแก่น', lat: 16.43, lng: 102.83, contact_name: 'คนขับเดิม', contact_phone: '0811111111' };
    const b = await call(A.tok, 'POST', `${T}/carrier/jobs/${j}/backup`, { code: 'breakdown', detail: 'เครื่องพัง', handover: PLACE, backup_price: 9000, prior_amount: 3000 }, 201); await call(S.tok, 'POST', `${T}/backups/${b.backup_id}/approve`, {}); await call(ADMIN, 'POST', `/admin/dispatch/jobs/${j}/override`, { action: 'open_board', reason_code: 'truck_down', reason: 'ทดสอบ' });
    const plain = await call(B.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Trailer', license_plate: `73-${num += 1}`, plate_province: 'หนองคาย', wheel_class: 'trailer', capacity_ton: 32 }, 201); assert.equal((await call(B.tok, 'POST', `${T}/carrier/jobs/${j}/accept`, { carrier_vehicle_id: plain.carrier_vehicle_id, driver_id: db2 }, 409)).reason, 'not_tractor');
    await call(B.tok, 'POST', `${T}/carrier/jobs/${j}/accept`, { carrier_vehicle_id: vb.carrier_vehicle_id, driver_id: db2 }); let g = await cview(B, j); assert.equal(g.rig.trailer.no, tr.no); assert.equal(g.rig.container.no, k.no); assert.deepEqual(await booked(j), ['container', 'driver', 'trailer', 'vehicle']); assert.equal((await ret(A)).holder.name.startsWith('ขนส่ง ก'), true, 'รถใหม่ยังไม่รับ = รายเดิมยังครอบครอง');
    assert.equal((await call(B.tok, 'POST', `${T}/carrier/jobs/${j}/status`, { status: 'picked_up', rig: { ...scan, seal_no: 'B9' } }, 409)).error, 'seal_mismatch'); await call(B.tok, 'POST', `${T}/carrier/jobs/${j}/status`, { status: 'picked_up', rig: scan }); const r = await ret(B); assert.equal(r.my_role, 'responsible'); assert.equal(r.holder.plate, vb.license_plate); assert.equal(await ret(A), undefined);
    await call(B.tok, 'POST', `${T}/carrier/jobs/${j}/status`, { status: 'in_transit' }); await call(B.tok, 'POST', `${T}/carrier/jobs/${j}/status`, { status: 'delivered' }); g = (await call(A.tok, 'GET', `${T}/equipment`)).equipment.find((x) => x.equipment_id === tr.id); assert.equal(g.return_task.state, 'ready', 'หางของขนส่ง ก ต้องได้คืนจากขนส่ง ข');
  });
});
