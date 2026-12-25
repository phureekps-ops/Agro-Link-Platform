/*
 * สมาชิกรถขนส่ง รอบ 1 (grant_transport_membership_tm1.sql): ทะเบียนซ้ำ ปริมาตร อุณหภูมิ วันหมดอายุ ค่าแรกเข้า
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DP = require('../src/lib/dispatch');
const FX = require('../src/lib/fleetExpiry');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);


test('สมาชิกรถขนส่ง รอบ 1', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `tm-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `tm-${port}`), OSRM_URL: '' },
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

  const T = '/transport-network'; const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET); const P = 'พังงา'; const M = '/procurement/carrier-membership'; const V = '/logistics/vehicles'; const FL = '/admin/transport-network';
  const S = await org('Buyer', 'ผู้เรียกรถ'); const A = await org('Logistics', 'ขนส่งหนึ่ง'); const B = await org('Logistics', 'ขนส่งสอง'); const C = await org('Logistics', 'ขนส่งสาม');
  t.after(async () => { const d = new Client(); await d.connect(); await d.query('UPDATE procurement.carrier_membership_config SET required = false, entry_required = false, entry_from = NULL WHERE id'); await d.query('UPDATE procurement.carrier_membership_rate SET entry_fee = 0, regular_entry_fee = NULL, monthly_fee = 0, yearly_fee = 0'); await d.query('UPDATE logistics.transport_settings SET require_doc_dates = false'); await d.end(); });
  const body = (plate, x = {}) => ({ vehicle_type: 'Truck', license_plate: plate, plate_province: P, wheel_class: '6w', capacity_ton: 6, ...x });
  const add = (o, plate, x, code = 201) => call(o.tok, 'POST', V, body(plate, x), code);

  await t.test('ทะเบียนซ้ำ: บริษัทเดียวกันเพิ่มไม่ได้แม้พิมพ์ต่างกัน · กดพร้อมกันได้คันเดียว · บริษัทอื่นเพิ่มได้แต่ทีมงานต้องใส่เหตุผลก่อนให้ผ่าน', async () => {
    const v = await add(A, `70-${num}`); const no = await add(A, `70 ${num}`, {}, 409); assert.deepEqual([no.error, no.license_plate], ['plate_exists', `70-${num}`]);
    await add(A, `70-${num}`, { plate_province: null }, 409); await add(A, `70-${num}`, { plate_province: 'ตรัง' });   // คนละจังหวัด = คนละคัน
    const two = await Promise.all([1, 2].map(() => fetch(base + V, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${A.tok}` }, body: JSON.stringify(body(`71-${num}`)) }).then((r) => r.status)));
    assert.deepEqual(two.sort(), [201, 409]);
    await call(A.tok, 'PUT', `${V}/${v.carrier_vehicle_id}`, body(`70-${num}`, { capacity_ton: 7 }));   // แก้ช่องอื่น
    await call(A.tok, 'PUT', `${V}/${v.carrier_vehicle_id}`, body(`71-${num}`), 409);
    await call(A.tok, 'POST', `${V}/${v.carrier_vehicle_id}/status`, { status: 'inactive' }); const again = await add(A, `70-${num}`);
    assert.equal((await call(A.tok, 'POST', `${V}/${v.carrier_vehicle_id}/status`, { status: 'active' }, 409)).error, 'plate_exists');
    const b = await add(B, `70-${num}`); const ok = (id, x = {}, code = 200) => call(ADMIN, 'POST', `${FL}/fleet/vehicles/${id}/decision`, { action: 'approve', ...x }, code);
    await ok(again.carrier_vehicle_id); const e = await ok(b.carrier_vehicle_id, {}, 409); assert.deepEqual([e.error, e.org_name], ['plate_verified_elsewhere', `ขนส่งหนึ่ง ${tag}`]);
    await ok(b.carrier_vehicle_id, { note: 'รถร่วมบริการ' });
    // แถวซ้ำที่มีอยู่ก่อนรอบนี้: แก้ช่องอื่นได้ และทีมงานกรองเจอ
    await db.query(`INSERT INTO logistics.carrier_vehicle (org_id, vehicle_type, license_plate, plate_province) SELECT $1, 'Truck', $2, $3 FROM generate_series(1, 2)`, [C.id, `79-${num}`, P]);
    const l = (await call(ADMIN, 'GET', `${FL}/fleet?type=vehicle&status=duplicate&q=79-${num}`)).rows; assert.deepEqual(l.map((r) => r.same_org), [1, 1]);
    await call(C.tok, 'PUT', `${V}/${l[0].id}`, body(`79-${num}`));
  });

  const da = (await call(A.tok, 'POST', '/logistics/drivers', { full_name: 'คนขับ ทดสอบ', phone: '0811111111', license_no: `L${tag}`, license_expires_on: day(400) }, 201)).driver_id;
  await db.query(`INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, base_price, created_by) SELECT k, 0, 5000, 'tm-test' FROM unnest(ARRAY['6w', '6w_reefer']) k WHERE NOT EXISTS (SELECT 1 FROM procurement.freight_pricing_rule WHERE active AND vehicle_class = k)`);
  let dayNo = 5;
  const book = (x = {}, code = 201) => { dayNo += 1; return call(S.tok, 'POST', `${T}/jobs`, { cargo_type: 'other', cargo_desc: 'ของทดสอบ', weight_tons: 4, vehicle_class: '6w', pickup_date: day(dayNo), pickup_time_from: '08:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'bidding', bid_hours: 24,
    origin: { name: 'ก', address: 'ต้นทาง 1', province: P, lat: 8.45, lng: 98.53, contact_name: 'ส่ง', contact_phone: '0812345678' }, destination: { name: 'ข', address: 'ปลายทาง 1', province: 'ตรัง', lat: 7.55, lng: 99.6, receiver_name: 'รับ', receiver_phone: '0812345678' }, ...x }, code); };
  const won = async (x) => { const j = await book(x); const b = (await call(A.tok, 'PUT', `${T}/carrier/jobs/${j.job_id}/bid`, { price: 4000 })).bid_id; await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/award`, { bid_id: b }); return j.job_id; };
  const put = (id, v, code = 200, x = {}) => call(A.tok, 'POST', `${T}/carrier/jobs/${id}/assign`, { carrier_vehicle_id: v, driver_id: da, ...x }, code);
  const why = async (id, v) => { const j = (await db.query(`SELECT *, to_char(pickup_date, 'YYYY-MM-DD') AS pickup_day, NULL AS rig_need, NULL AS cross_border_id FROM procurement.transport_job WHERE job_id = $1`, [id])).rows[0]; return DP.blocked(j, {}, (await DP.facts(db, j, await DP.planOf(db, j), [{ vehicle_id: v }])).get(v)); };

  await t.test('สินค้าเกินความจุ ปริมาตร หรือช่วงอุณหภูมิ: ไม่เสนองานและจัดรถไม่ได้ · ค่าที่ไม่ได้กรอกไม่กัน', async () => {
    assert.equal((await book({ volume_cbm: 0 }, 400)).field, 'volume_cbm'); await book({ volume_cbm: 201 }, 400);
    assert.equal((await add(A, `72-${num}`, { is_refrigerated: true, temp_min_c: 5 }, 400)).error, 'invalid_vehicle_temp'); await add(A, `72-${num}`, { is_refrigerated: true, temp_min_c: 8, temp_max_c: 2 }, 400);
    const small = (await add(A, `72-${num}`, { volume_cbm: 20 })).carrier_vehicle_id; const big = (await add(A, `73-${num}`, { volume_cbm: 40 })).carrier_vehicle_id; const blank = (await add(A, `74-${num}`)).carrier_vehicle_id;
    const id = await won({ volume_cbm: 30.5 }); assert.equal((await call(A.tok, 'GET', `${T}/carrier/jobs`)).mine.find((j) => j.job_id === id).volume_cbm, 30.5);
    assert.deepEqual([await why(id, small), await why(id, big), await why(id, blank)], ['over_volume', null, null]);
    const e = await put(id, small, 409); assert.deepEqual([e.error, e.vehicle_cbm, e.volume_cbm], ['over_volume', 20, 30.5]); await put(id, big); await put(id, blank);
    const chill = await add(A, `75-${num}`, { is_refrigerated: true, temp_min_c: 0, temp_max_c: 10 }); const ice = (await add(A, `76-${num}`, { is_refrigerated: true, temp_min_c: -25, temp_max_c: 5 })).carrier_vehicle_id;
    assert.deepEqual([chill.temp_min_c, chill.temp_max_c].map(Number), [0, 10]);
    const f = await won({ vehicle_class: '6w_reefer', temp_min_c: -20, temp_max_c: -18 }); assert.deepEqual([await why(f, chill.carrier_vehicle_id), await why(f, ice), await why(f, big)], ['temp_not_supported', null, 'not_refrigerated']);
    assert.equal((await put(f, chill.carrier_vehicle_id, 409)).error, 'temp_not_supported'); assert.equal((await put(f, big, 409)).error, 'not_refrigerated'); await put(f, ice);
    const h = await won({ weight_tons: 6.5 }); assert.equal((await put(h, big, 409)).error, 'over_capacity');
    // หน้าเดิม/ระบบภายนอกไม่ส่งช่องใหม่ = คงค่าเดิม · เลิกเป็นรถเย็น = ล้างช่วงอุณหภูมิ
    const keep = await call(A.tok, 'PUT', `${V}/${ice}`, body(`76-${num}`, { is_refrigerated: true })); assert.equal(Number(keep.temp_min_c), -25);
    assert.equal((await call(A.tok, 'PUT', `${V}/${ice}`, body(`76-${num}`, { is_refrigerated: false }))).temp_min_c, null);
  });

  await t.test('วันหมดอายุ: ใบอนุญาตขนส่งหมด = ไม่เสนองาน · บังคับกรอกวันได้ เริ่มต้นปิด · เตือนครั้งเดียวต่อช่วง', async () => {
    const id = await won(); const none = (await add(A, `77-${num}`)).carrier_vehicle_id; const lic = (await add(A, `78-${num}`, { insurance_expires_on: day(300), registration_expires_on: day(300), permit_expires_on: day(-2) })).carrier_vehicle_id;
    assert.deepEqual([await why(id, none), await why(id, lic)], [null, 'permit_expired']); assert.deepEqual((await put(id, lic)).warnings.map((w) => w.code), ['vehicle_permit_expired']); await put(id, none);
    const st = await call(ADMIN, 'GET', `${FL}/settings`); assert.equal(st.require_doc_dates, false); assert.ok(st.undated > 0 && st.trucks >= st.undated);
    const keep = { load_minutes: st.load_minutes, unload_minutes: st.unload_minutes, coop_default_hours: st.coop_default_hours, require_verified: st.require_verified };
    assert.equal((await call(ADMIN, 'PUT', `${FL}/settings`, { ...keep, require_doc_dates: true })).require_doc_dates, true); assert.equal((await call(ADMIN, 'PUT', `${FL}/settings`, keep)).require_doc_dates, true, 'ไม่ส่งมา = คงเดิม');
    assert.equal(await why(id, none), 'dates_missing'); const e = await put(id, none, 409); assert.deepEqual([e.error, e.missing], ['vehicle_dates_missing', ['insurance_expires_on', 'registration_expires_on']]);
    await call(ADMIN, 'PUT', `${FL}/settings`, { ...keep, require_doc_dates: false });
    await add(B, `80-${num}`, { insurance_expires_on: day(20), registration_expires_on: day(3), permit_expires_on: day(-40) }); await add(B, `81-${num}`, { insurance_expires_on: day(-1), registration_expires_on: day(200) });
    const notes = async () => (await db.query(`SELECT title, body, path FROM logistics.work_notice WHERE work_kind = 'fleet_expiry' AND org_id = $1 ORDER BY notice_id`, [B.id])).rows;
    await FX.scan(db); const n = await notes(); assert.equal(n.length, 1); assert.match(n[0].title, /หมดอายุแล้ว/); assert.equal((n[0].body.match(/•/g) || []).length, 3, 'หมดนานกว่า 30 วันไม่เตือน');
    await FX.scan(db); assert.equal((await notes()).length, 1);
    await db.query('BEGIN'); await db.query(`UPDATE logistics.expiry_notice SET expires_on = expires_on + 1 WHERE org_id = $1 AND stage = '30'`, [B.id]); await FX.scan(db); assert.match((await notes())[1].title, /ใน 30 วัน/); await db.query('ROLLBACK');
  });

  await t.test('ค่าแรกเข้า: ปิดอยู่ = ไม่มีใครต้องจ่าย · เปิดต้องมีอัตรา · รถเดิมไม่ต้องจ่าย · จ่ายครั้งเดียว · เปิดปิดแยกจากรายเดือน', async () => {
    const CFG = '/admin/carrier-membership/config'; const TT = '/admin/truck-tiers'; const st = async (o) => (await db.query('SELECT procurement.transport_member_status($1) AS s', [o.id])).rows[0].s;
    const view = async (o, id) => { const m = await call(o.tok, 'GET', `${M}/mine`); const v = m.vehicles.find((x) => x.carrier_vehicle_id === id); return [v.entry_due, v.covered]; };
    const pay = (o, ids, plan, x = {}, code = 201) => call(o.tok, 'POST', `${M}/payments`, { plan, periods: 1, vehicle_ids: ids, paid_on: day(0), bank_ref: `KTB-${tag}`, ...x }, code);
    const confirm = (p) => call(ADMIN, 'POST', `/admin/carrier-membership/payments/${p.payment_id}/confirm`, {});
    await db.query('UPDATE procurement.carrier_membership_rate SET monthly_fee = 0, yearly_fee = 0, regular_monthly_fee = NULL, regular_yearly_fee = NULL, entry_fee = 0, regular_entry_fee = NULL'); await db.query('UPDATE procurement.carrier_membership_config SET required = false, entry_required = false, entry_from = NULL WHERE id');
    assert.equal((await call(ADMIN, 'PUT', CFG, { required: false, entry_required: true }, 400)).error, 'entry_fee_required');
    const D = await org('Logistics', 'ขนส่งใหม่'); const old = (await add(D, `90-${num}`)).carrier_vehicle_id; await db.query(`UPDATE logistics.carrier_vehicle SET created_at = now() - interval '10 days' WHERE carrier_vehicle_id = $1`, [old]);
    const g = await call(ADMIN, 'GET', TT); const rates = Object.fromEntries(g.rates.map(({ wheel_class: k, ...r }) => [k, { ...r, entry_fee: k === '6w' ? 500 : 0, regular_entry_fee: '' }]));
    const s1 = await call(ADMIN, 'PUT', `${TT}/settings`, { rates }); assert.deepEqual(s1.rates.find((r) => r.wheel_class === '6w').entry_fee, 500);
    const on = await call(ADMIN, 'PUT', CFG, { required: false, entry_required: true }); assert.deepEqual([on.entry_required, on.entry_from, on.required], [true, day(0), false]);
    assert.deepEqual(await view(D, old), [0, true]); const E = await org('Logistics', 'ขนส่งยังไม่มีรถ'); assert.equal(await st(E), 'member', 'ยังไม่มีรถ = ดูงานได้');
    const e1 = (await add(E, `91-${num}`)).carrier_vehicle_id; const e2 = (await add(E, `92-${num}`)).carrier_vehicle_id; const pick = (await add(E, `93-${num}`, { wheel_class: 'pickup' })).carrier_vehicle_id;
    assert.deepEqual([await view(E, e1), await view(E, pick)], [[500, false], [0, true]]); await call(E.tok, 'POST', `${V}/${pick}/status`, { status: 'inactive' }); assert.equal(await st(E), 'membership_required');
    await call(E.tok, 'GET', '/procurement/transport/announcements', undefined, 403);
    assert.equal((await pay(D, [old], 'entry', {}, 409)).error, 'entry_not_due'); assert.equal((await pay(E, [e1], 'monthly', {}, 409)).error, 'membership_fee_not_set');
    const p1 = await pay(E, [e1], 'entry', { periods: 9 }); assert.deepEqual([p1.plan, p1.periods, Number(p1.amount), Number(p1.vehicles[0].entry_amount)], ['entry', 1, 500, 500]); await confirm(p1);
    assert.deepEqual([await view(E, e1), await view(E, e2), await st(E)], [[0, true], [500, false], 'member']); assert.equal((await pay(E, [e1], 'entry', {}, 409)).error, 'entry_not_due');
    assert.equal((await db.query('SELECT paid_until FROM procurement.carrier_vehicle_membership WHERE carrier_vehicle_id = $1', [e1])).rows[0].paid_until, null);
    // เปิดรายเดือนเพิ่ม: รถที่จ่ายค่าแรกเข้าแล้วจ่ายเฉพาะรายเดือน รถใหม่จ่ายรวม
    rates['6w'].monthly_fee = 300; await call(ADMIN, 'PUT', `${TT}/settings`, { rates }); await call(ADMIN, 'PUT', CFG, { required: true }); assert.equal((await call(ADMIN, 'GET', TT)).membership.entry_required, true, 'ไม่ส่งมา = คงเดิม'); assert.deepEqual(await view(E, e1), [0, false]);
    const p2 = await pay(E, [e1, e2], 'monthly', { periods: 2 }); assert.deepEqual([Number(p2.amount), p2.vehicles.map((v) => [Number(v.amount), Number(v.entry_amount)])], [1700, [[600, 0], [1100, 500]]]); await confirm(p2);
    assert.deepEqual([await view(E, e1), await view(E, e2)], [[0, true], [0, true]]);
    // ทีมงานยกเว้นรายคัน · ปิดค่าแรกเข้า = ไม่ต้องจ่ายทันที
    await call(ADMIN, 'PUT', CFG, { required: false }); const e3 = (await add(E, `94-${num}`)).carrier_vehicle_id; assert.deepEqual(await view(E, e3), [500, false]);
    await call(ADMIN, 'PUT', `/admin/carrier-membership/vehicles/${e3}`, { entry_paid: true }); assert.deepEqual(await view(E, e3), [0, true]); await call(ADMIN, 'PUT', `/admin/carrier-membership/vehicles/${e3}`, { entry_paid: false }); assert.deepEqual(await view(E, e3), [500, false]);
    await call(ADMIN, 'PUT', CFG, { required: false, entry_required: true, entry_from: day(1) }); assert.deepEqual(await view(E, e3), [0, true], 'เริ่มเก็บพรุ่งนี้ รถที่เพิ่มวันนี้ไม่ต้องจ่าย');
    await call(ADMIN, 'PUT', CFG, { required: false, entry_required: true, entry_from: day(0) }); await call(ADMIN, 'PUT', CFG, { required: false, entry_required: false }); assert.deepEqual(await view(E, e3), [0, true]);
    assert.equal((await call(ADMIN, 'PUT', CFG, { required: false, entry_from: '1/1/2570' }, 400)).error, 'invalid_entry_from');
  });
});
