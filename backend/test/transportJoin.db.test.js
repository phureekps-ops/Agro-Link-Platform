/*
 * รถรายบุคคล ช่วง 1 (grant_transport_universal_ut1.sql): ใบสมัคร สิทธิรับจ้าง เปิด/ปิดรับงาน
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const OD = require('../src/lib/onDemand');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);


test('รถรายบุคคล ช่วง 1', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `ut-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `ut-${port}`), OSRM_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = ''; const mine = [];
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { await db.query(`UPDATE logistics.carrier_vehicle SET status = 'inactive' WHERE org_id = ANY($1::uuid[])`, [mine]).catch(() => {}); if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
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
  const num = 1000 + crypto.randomInt(8000);
  async function org(type, name, { verified = true } = {}) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, $5, 'TH-40')`,
      [id, type, `${name} ${tag}`, `Q${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), verified ? 'Verified' : 'Pending']);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, type, verified ? 'Verified' : 'Pending']);
    mine.push(id);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }

  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET); const J = '/transport-join'; const O = '/admin/on-demand'; const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const PROV = 'TH-92'; const DOCS = ['registration', 'insurance', 'driver_license', 'photo'];
  t.after(async () => { const d = new Client(); await d.connect(); await d.query('UPDATE logistics.on_demand_setting SET join_open = false WHERE id'); await d.query('UPDATE logistics.on_demand_province SET enabled = false'); await d.query(`UPDATE logistics.hire_rule SET open = false`); await d.end(); });
  const thaiId = () => { const x = `1${String(crypto.randomInt(1e11)).padStart(11, '0')}`; const k = [...x].reduce((a, c, i) => a + Number(c) * (13 - i), 0); return x + ((11 - (k % 11)) % 10); };
  const reg = (x = {}, code = 201) => call(null, 'POST', `${J}/register`, { person_type: 'individual', name: `สมชาย ขับดี ${tag}`, id_no: thaiId(), region_code: PROV, district_code: 'TH-92-01', ...x }, code);
  const file = async (tok, type) => ({ doc_type: type, name: `${type}.png`, file_id: (await call(tok, 'POST', '/storage/upload', { purpose: 'fleet_document', filename: `${type}.png`, content_type: 'image/png', uploaded_by: 'test', file_base64: PNG }, 201)).file_id });
  const form = async (tok, plate, x = {}) => ({ phone: '0812345678', step: 6, vehicle: { wheel_class: 'motorcycle', license_plate: plate, plate_province: 'ตรัง', capacity_kg: 30, volume_cbm: 0.1, insurance_expires_on: day(200), registration_expires_on: day(200), ...x.vehicle },
    driver: { full_name: `สมชาย ขับดี ${tag}`, phone: '081-234-5678', license_no: `M${plate}${tag}`.replace(/\D/g, '').padEnd(8, '7'), license_expires_on: day(400), ...x.driver }, services: ['express', 'local'], radius_km: 5, files: await Promise.all((x.docs || DOCS).map((d) => file(tok, d))) });
  const YES = { consent: { terms: true, location: true, hire: true } }; const rule = (k, open, docs = DOCS, ref = 'หนังสือตอบเลขที่ ทดสอบ 1/2569') => call(ADMIN, 'PUT', `${O}/rules/${k}`, { open, required_docs: docs, legal_ref: ref });
  const P = {};

  await t.test('เริ่มต้นปิดทั้งหมด · เปิดประเภทรถต้องมีที่มาทางกฎหมาย', async () => {
    const o = await call(null, 'GET', `${J}/options`); assert.deepEqual([o.join_open, o.provinces, o.classes.length, o.classes.some((c) => c.open), o.radius_options], [false, [], 7, false, [5, 10, 20]]);
    assert.equal((await reg({}, 409)).error, 'join_closed');
    assert.equal((await call(ADMIN, 'PUT', `${O}/rules/motorcycle`, { open: true, required_docs: DOCS, legal_ref: '' }, 400)).error, 'legal_ref_required'); await call(ADMIN, 'PUT', `${O}/rules/tank`, { open: false, required_docs: DOCS }, 404);
    await call(ADMIN, 'PUT', `${O}/settings`, { auto_offline_minutes: 5 }, 400); const v = await call(ADMIN, 'PUT', `${O}/settings`, { join_open: true }); assert.equal(v.settings.join_open, true);
  });

  await t.test('สมัครทีละขั้น: เลขบัตรไม่เก็บเลขจริง · สมัครซ้ำไม่ได้ · บันทึกร่าง · ส่งไม่ครบไม่ได้', async () => {
    assert.equal((await reg({ id_no: '1234567890123' }, 400)).field, 'id_no'); await reg({ region_code: 'TH-1' }, 400);
    const id = thaiId(); const a = await reg({ id_no: id }); P.tok = a.access_token; P.id = a.subject_id; assert.ok(a.external_subject_claim); mine.push(P.id);
    const tax = (await db.query('SELECT o.tax_id, v.business_registration_no AS b FROM identity.organization o JOIN partner.vendor_profile v USING (org_id) WHERE o.org_id = $1', [P.id])).rows[0]; assert.match(tax.tax_id, /^IND-[0-9a-f]{32}$/); assert.ok(!JSON.stringify(tax).includes(id));
    assert.equal((await reg({ id_no: id }, 409)).error, 'tax_id_already_registered'); assert.equal((await reg({ id_no: `${id.slice(0, 1)}-${id.slice(1)}`, person_type: 'individual' }, 409)).error, 'tax_id_already_registered');
    let m = await call(P.tok, 'GET', `${J}/me`); assert.deepEqual([m.application.status, m.application.kyb_status, m.application.data.driver.full_name], ['draft', 'Pending', `สมชาย ขับดี ${tag}`]);
    await call(P.tok, 'GET', '/logistics/vehicles', undefined, 403);
    m = await call(P.tok, 'PUT', `${J}/me`, { data: { step: 2, vehicle: { wheel_class: 'motorcycle', license_plate: `1กก ${num}`, hack: 'x' }, status: 'approved' } }); assert.deepEqual([m.application.data.step, m.application.data.vehicle.license_plate, m.application.data.vehicle.hack, m.application.status], [2, `1กก ${num}`, undefined, 'draft']);
    assert.equal((await call(P.tok, 'POST', `${J}/me/submit`, YES, 400)).field, 'vehicle.plate_province'); const f = await form(P.tok, `1กก ${num}`, { docs: ['registration'] }); await call(P.tok, 'PUT', `${J}/me`, { data: f });
    assert.equal((await call(P.tok, 'POST', `${J}/me/submit`, { consent: { terms: true } }, 400)).error, 'consent_required'); assert.deepEqual((await call(P.tok, 'POST', `${J}/me/submit`, YES, 409)).missing, ['insurance', 'driver_license', 'photo']);
    await call(P.tok, 'PUT', `${J}/me`, { data: await form(P.tok, `1กก ${num}`, { vehicle: { insurance_expires_on: day(-1) } }) }); assert.equal((await call(P.tok, 'POST', `${J}/me/submit`, YES, 400)).field, 'vehicle.insurance_expires_on');
    // ไฟล์ของคนอื่นใช้ไม่ได้
    const z = await reg(); mine.push(z.subject_id); const bad = await form(z.access_token, `2กก ${num}`); bad.files[0] = await file(P.tok, 'registration'); await call(z.access_token, 'PUT', `${J}/me`, { data: bad }); assert.equal((await call(z.access_token, 'POST', `${J}/me/submit`, YES, 404)).error, 'file_not_found');
    await call(P.tok, 'PUT', `${J}/me`, { data: await form(P.tok, `1กก ${num}`) }); assert.equal((await call(P.tok, 'POST', `${J}/me/submit`, YES)).application.status, 'submitted'); assert.equal((await call(P.tok, 'PUT', `${J}/me`, { data: {} }, 409)).error, 'not_editable');
  });

  await t.test('ทีมงานตรวจ: ส่งกลับแก้ได้ · อนุมัติสร้างรถ คนขับ เอกสารในทะเบียนเดิม · ประเภทที่ยังไม่เปิดให้สิทธิรับจ้างไม่ได้', async () => {
    const A = `/admin/transport-join`; const dec = (x, code = 200) => call(ADMIN, 'POST', `${A}/${P.id}/decision`, x, code); await call(P.tok, 'GET', A, undefined, 403);
    const l = (await call(ADMIN, 'GET', A)).rows.find((r) => r.org_id === P.id); assert.deepEqual([l.data.files.length, l.province], [4, 'ตรัง']);
    assert.equal((await dec({ action: 'fix' }, 400)).error, 'reason_required'); await dec({ action: 'fix', note: 'รูปทะเบียนไม่ชัด' }); assert.equal((await call(P.tok, 'GET', `${J}/me`)).application.note, 'รูปทะเบียนไม่ชัด'); await call(P.tok, 'POST', `${J}/me/submit`, YES);
    const hire = { allowed: true, services: ['express'], expires_on: day(90) }; assert.equal((await dec({ action: 'approve', hire }, 409)).error, 'class_not_open');
    assert.equal((await db.query('SELECT kyb_status FROM identity.organization WHERE org_id = $1', [P.id])).rows[0].kyb_status, 'Pending', 'ล้มกลางทาง = ไม่มีอะไรค้าง'); assert.equal((await db.query('SELECT 1 FROM logistics.carrier_vehicle WHERE org_id = $1', [P.id])).rowCount, 0);
    const r = await dec({ action: 'approve' }); P.v = r.vehicle_id; P.d = r.driver_id; const v = (await call(P.tok, 'GET', '/logistics/vehicles'))[0]; assert.deepEqual([v.wheel_class, Number(v.capacity_ton), v.review_status], ['motorcycle', 0.03, 'verified']);
    assert.equal((await db.query('SELECT count(*)::int AS k FROM logistics.fleet_document WHERE org_id = $1', [P.id])).rows[0].k, 4); assert.equal((await db.query('SELECT procurement.is_transport_provider($1) AS ok', [P.id])).rows[0].ok, true);
    assert.equal((await dec({ action: 'approve' }, 409)).error, 'invalid_transition'); assert.equal((await call(P.tok, 'GET', `${J}/me`)).application.block, 'province_closed');
  });

  await t.test('เปิดรับงาน: ต้องครบทุกเงื่อนไข · คนละคันคนละคน · ปิดแล้วไม่มีพิกัดค้าง · ตำแหน่งเก่าถูกปิดเอง', async () => {
    const link = async (tok, d) => (await call(tok, 'POST', `/logistics/drivers/${d}/work-link`, {}, 201)).token;
    const dw = async (k, method, p, body, code = 200) => { const r = await fetch(`${base}/driver-work${p}`, { method, headers: { 'Content-Type': 'application/json', 'X-Driver-Token': k }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); assert.equal(r.status, code, `${method} ${p} ${JSON.stringify(j)}`); return j; };
    const k = await link(P.tok, P.d); assert.equal((await dw(k, 'GET', '')).presence, null, 'จังหวัดยังไม่เปิด = ไม่เห็นเมนู');
    await call(ADMIN, 'PUT', `${O}/provinces/${PROV}`, { enabled: true }); const at = { lat: 7.56, lng: 99.61, accuracy_m: 12 }; const on = { online: true, vehicle_id: P.v, radius_km: 10, consent: true, pickup_districts: ['TH-92-01'], ...at }; const why = async () => (await dw(k, 'GET', '')).presence.vehicles[0].block;
    assert.equal(await why(), 'class_not_open'); await rule('motorcycle', true); assert.equal(await why(), 'hire_not_checked'); assert.equal((await dw(k, 'PUT', '/presence', on, 409)).reason, 'hire_not_checked');
    const H = `${O}/vehicles/${P.v}/hire`; assert.equal((await call(ADMIN, 'PUT', H, { allowed: false }, 400)).error, 'reason_required'); assert.equal((await call(ADMIN, 'PUT', H, { allowed: true, services: ['taxi'], expires_on: day(9) }, 400)).field, 'services');
    await rule('motorcycle', true, [...DOCS, 'transport_permit']); assert.deepEqual((await call(ADMIN, 'PUT', H, { allowed: true, services: ['express'], expires_on: day(90) }, 409)).missing, ['transport_permit']); await rule('motorcycle', true); await call(ADMIN, 'PUT', H, { allowed: true, services: ['express', 'local'], expires_on: day(90) }); assert.equal(await why(), null);
    assert.equal((await dw(k, 'PUT', '/presence', { ...on, consent: false }, 400)).error, 'consent_required'); assert.equal((await dw(k, 'PUT', '/presence', { ...on, radius_km: 7 }, 400)).field, 'radius_km'); assert.equal((await dw(k, 'PUT', '/presence', { ...on, lat: 48 }, 400)).field, 'lat');
    const w = await dw(k, 'PUT', '/presence', on); assert.deepEqual([w.online, w.presence.now.online, w.presence.now.radius_km, w.presence.now.fresh], [true, true, 10, true]); assert.equal((await call(ADMIN, 'GET', `${O}/vehicles?state=online&q=${num}`)).vehicles.length, 1);
    await dw(k, 'POST', '/presence/ping', { lat: 7.57, lng: 99.62 }); const row = async () => (await db.query('SELECT online, lat, lng, located_at FROM logistics.driver_presence WHERE carrier_vehicle_id = $1', [P.v])).rows[0]; assert.equal((await row()).lat, 7.57);
    // คนขับอีกคนของบริษัทเดียวกันใช้รถคันนี้พร้อมกันไม่ได้
    const d2 = (await call(P.tok, 'POST', '/logistics/drivers', { full_name: 'คนที่สอง ทดสอบ', phone: '0899999999', license_no: `Z${tag}9`, license_expires_on: day(300) }, 201)).driver_id; const k2 = await link(P.tok, d2); assert.equal((await dw(k2, 'PUT', '/presence', on, 409)).reason, 'driver_not_verified'); await db.query(`UPDATE logistics.carrier_driver SET review_status = 'verified' WHERE driver_id = $1`, [d2]); assert.equal((await dw(k2, 'PUT', '/presence', on, 409)).error, 'vehicle_in_use');
    await dw(k, 'PUT', '/presence', { online: false }); assert.deepEqual(await row(), { online: false, lat: null, lng: null, located_at: null }); assert.equal((await dw(k, 'POST', '/presence/ping', at)).online, false);
    await dw(k, 'PUT', '/presence', on); await db.query(`UPDATE logistics.driver_presence SET located_at = now() - interval '2 hours' WHERE carrier_vehicle_id = $1`, [P.v]); assert.equal((await dw(k, 'GET', '')).presence.now.fresh, false); await OD.sweep(db); assert.deepEqual([(await row()).online, (await row()).lat], [false, null]);
    // ถูกระงับสิทธิ์ / แก้ทะเบียน = หลุดจากรับงาน
    await dw(k, 'PUT', '/presence', on); await call(ADMIN, 'PUT', H, { allowed: false, note: 'กรมธรรม์ไม่คุ้มครองรับจ้าง' }); assert.equal((await row()).online, false); assert.equal(await why(), 'hire_not_allowed'); await call(ADMIN, 'PUT', H, { allowed: true, services: ['local'], expires_on: day(90) });
    await dw(k, 'PUT', '/presence', on); await db.query('UPDATE logistics.carrier_vehicle SET insurance_expires_on = $2 WHERE carrier_vehicle_id = $1', [P.v, day(-1)]); const off = await dw(k, 'POST', '/presence/ping', at); assert.deepEqual([off.online, off.reason], [false, 'insurance_expired']); await db.query('UPDATE logistics.carrier_vehicle SET insurance_expires_on = $2 WHERE carrier_vehicle_id = $1', [P.v, day(99)]);
    await dw(k, 'PUT', '/presence', on); await call(P.tok, 'PUT', `/logistics/vehicles/${P.v}`, { vehicle_type: 'Other', license_plate: `9กก ${num}`, plate_province: 'ตรัง', wheel_class: 'motorcycle', capacity_ton: 0.03, insurance_expires_on: day(99), registration_expires_on: day(99) }); assert.equal((await row()).online, false); assert.equal((await db.query('SELECT 1 FROM logistics.hire_check WHERE carrier_vehicle_id = $1', [P.v])).rowCount, 0);
    await call(ADMIN, 'PUT', `${O}/provinces/${PROV}`, { enabled: false }); assert.equal((await dw(k, 'GET', '')).presence, null);
  });

  await t.test('QR ประจำคิว: จำคิวได้ อนุมัติใบสมัครแล้วรอเจ้าของคิวรับ · ค่าสมาชิกรถเล็กตั้งได้', async () => {
    const Q = await org('Cooperative', 'เจ้าของคิวตลาด'); const q = await call(Q.tok, 'POST', '/queue-owner/queues', { name: `คิวตลาด ${tag}`, queue_type: 'general', province: 'ตรัง' }, 201); await call(ADMIN, 'POST', `/admin/truck-queues/queues/${q.queue_id}/approve`, {});
    const qr = await call(Q.tok, 'GET', `/queue-owner/queues/${q.queue_id}/join-qr`); assert.ok(qr.url.endsWith(`/driver-join.html?q=${q.queue_no}`) && qr.svg.startsWith('<svg')); await call(P.tok, 'GET', `/queue-owner/queues/${q.queue_id}/join-qr`, undefined, 404);
    assert.equal((await call(null, 'GET', `${J}/options?queue=${q.queue_no}`)).queue.name, `คิวตลาด ${tag}`); assert.equal((await call(null, 'GET', `${J}/options?queue=Q-999999`)).queue, null);
    const a = await reg({ queue: q.queue_no, person_type: 'company', name: `บริษัท ขนส่ง ${tag}`, id_no: `0${String(crypto.randomInt(1e12)).padStart(12, '0')}` }); mine.push(a.subject_id); const f = await form(a.access_token, `82-${num}`, { vehicle: { wheel_class: 'pickup', capacity_kg: 1000, permit_expires_on: day(300) }, docs: [...DOCS, 'transport_permit'] });
    await call(a.access_token, 'PUT', `${J}/me`, { data: f }); await call(a.access_token, 'POST', `${J}/me/submit`, YES); const r = await call(ADMIN, 'POST', `/admin/transport-join/${a.subject_id}/decision`, { action: 'approve' }); assert.equal(r.queued, q.queue_no);
    const m = (await call(Q.tok, 'GET', `/queue-owner/queues/${q.queue_id}/members`)).members; assert.deepEqual([m.length, m[0].state], [1, 'pending']); assert.deepEqual((await call(Q.tok, 'GET', `/queue-owner/queues/${q.queue_id}/join-qr`)).counts, { joined: 1, waiting: 0, approved: 1 });
    const tt = await call(ADMIN, 'GET', '/admin/truck-tiers'); assert.deepEqual(tt.rates.map((x) => x.wheel_class), ['motorcycle', 'car', 'suv', 'pickup', '6w', '10w', 'trailer']);
    // รถเล็กไม่ถูกเสนองานรถใหญ่
    const DP = require('../src/lib/dispatch'); assert.equal(DP.blocked({ vehicle_class: 'pickup', weight_tons: 0.01 }, {}, { same_world: true, status: 'active', review_status: 'verified', member: 'member', vehicle_paid: true, wheel_class: 'motorcycle', capacity_ton: 0.03 }), 'class_too_small'); // eslint-disable-line global-require
  });
});
