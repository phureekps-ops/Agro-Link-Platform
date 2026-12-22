/*
 * ระบบขนส่งรวม ช่วง 5 (db/grant_logistics_backup_lg5.sql · lib/backup.js workProof.js compensation.js workScore.js · routes/transportBackup.js driverWork.js) — real HTTP API + real PostgreSQL
 * เกณฑ์: O6 O10 O12 · M11–M14 · T01 (ผู้ไม่เกี่ยวข้องเปิดหลักฐาน = 403) T07 (เปลี่ยนรถกลางงาน ประวัติครบ) T08 (ออฟไลน์/ส่งซ้ำ) · รันเฉพาะ DAIRY_DB_TEST=1
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const BK = require('../src/lib/backup');
const CP = require('../src/lib/compensation');
const WP = require('../src/lib/workProof');
const NT = require('../src/lib/workNotify');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n = 0) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);



const PNG = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64')}`;
test('ลิงก์ไฟล์หลักฐาน: ลายเซ็นผิด/หมดอายุใช้ไม่ได้ · ไฟล์ปลอมไม่รับ', () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'x';
  const id = crypto.randomUUID(); const u = new URL(WP.link(id), 'http://x'); const e = u.searchParams.get('e'); const s = u.searchParams.get('s');
  assert.ok(WP.checkLink(id, e, s));
  assert.equal(WP.checkLink(crypto.randomUUID(), e, s), false);
  assert.equal(WP.checkLink(id, Number(e) + 60, s), false);
  const old = new URL(WP.link(id, Date.now() - 3600e3), 'http://x'); assert.equal(WP.checkLink(id, old.searchParams.get('e'), old.searchParams.get('s')), false);
  assert.throws(() => WP.readFiles([{ data: 'data:image/png;base64,PHNjcmlwdD4=' }]), /invalid_file/);
  assert.throws(() => WP.readFiles([{ data: 'https://evil.example/x.png' }]), /invalid_file/);
});

test('ระบบขนส่งรวม ช่วง 5: รถสำรอง เหตุขัดข้อง หลักฐาน หน้าคนขับ', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `bk-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `bk-${port}`), OSRM_URL: '' },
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


  const FROM = 'สตูล'; const TO = 'พัทลุง'; const T = '/transport-network';
  await db.query(`INSERT INTO procurement.freight_pricing_rule (vehicle_class, min_km, base_price, price_per_km, created_by) SELECT 'trailer', 0, 9000, 0, 'backup-test' WHERE NOT EXISTS (SELECT 1 FROM procurement.freight_pricing_rule WHERE active AND vehicle_class = 'trailer')`);
  const S = await org('Buyer', 'ผู้เรียกรถ'); const A = await org('Logistics', 'รถเดิม'); const B = await org('Logistics', 'รถสำรอง'); const X = await org('Logistics', 'คนนอก'); const OWN = await org('Logistics', 'เจ้าของคิว');
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const vehicle = (o, plate) => call(o.tok, 'POST', '/logistics/vehicles', { vehicle_type: 'Trailer', license_plate: plate, plate_province: FROM, wheel_class: 'trailer', capacity_ton: 30 }, 201).then((v) => ({ id: v.carrier_vehicle_id, plate }));
  const a1 = await vehicle(A, `90-${num}`); const a2 = await vehicle(A, `91-${num}`); const b1 = await vehicle(B, `92-${num}`); await vehicle(X, `93-${num}`);
  const drv = (o, name, no) => call(o.tok, 'POST', '/logistics/drivers', { full_name: name, phone: '0811111111', license_no: `${no}${tag}`, license_expires_on: day(400) }, 201).then((d) => d.driver_id);
  const da = await drv(A, 'นายเดิม', 'BA'); const da2 = await drv(A, 'นายเดิมสอง', 'BC'); const dbk = await drv(B, 'นายสำรอง', 'BB');
  const queue = await call(OWN.tok, 'POST', '/queue-owner/queues', { name: `คิวใต้ ${tag}`, queue_type: 'general', province: FROM }, 201);
  await call(ADMIN, 'POST', `/admin/truck-queues/queues/${queue.queue_id}/approve`, {});
  for (const [o, v] of [[A, a1], [B, b1]]) { const r = (await call(o.tok, 'POST', `/logistics/queues/${queue.queue_id}/apply`, { vehicle_ids: [v.id] }, 201)).results[0]; await call(OWN.tok, 'POST', `/queue-owner/members/${r.member_id}/decision`, { action: 'approve' }); }

  let dayNo = 5;
  const PLACE = { address: 'ริมถนนสาย 404', province: 'ตรัง', lat: 7.55, lng: 99.61, contact_name: 'นายเดิม', contact_phone: '0811111111' };
  const book = (extra = {}) => { dayNo += 1; return call(S.tok, 'POST', `${T}/jobs`, { cargo_type: 'chicken', cargo_desc: 'ไก่สด', weight_tons: 29, vehicle_class: 'trailer', pickup_date: day(dayNo), pickup_time_from: '08:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'fixed',
    origin: { name: 'ก', address: 'ต้นทาง 1', province: FROM, lat: 6.62, lng: 100.07, contact_name: 'ส่ง', contact_phone: '0812345678' }, destination: { name: 'ข', address: 'ปลายทาง 1', province: TO, lat: 7.61, lng: 100.07, receiver_name: 'รับ', receiver_phone: '0812345678' }, ...extra }, 201); };
  const live = async (id) => (await db.query(`SELECT o.*, v.license_plate FROM logistics.dispatch_offer o JOIN logistics.carrier_vehicle v USING (carrier_vehicle_id) WHERE o.job_id = $1 AND o.status = 'offered' ORDER BY v.license_plate`, [id])).rows;
  const job = async (id) => (await db.query('SELECT * FROM procurement.transport_job WHERE job_id = $1', [id])).rows[0];
  /** งานที่รถเดิม (a1 + นายเดิม) รับแล้ว */
  const taken = async (extra) => { const j = await book(extra); const o = (await live(j.job_id)).find((z) => z.license_plate === a1.plate); await call(A.tok, 'POST', `${T}/carrier/offers/${o.offer_id}/accept`, { driver_id: da }); return j; };
  const accept = async (o, id, body) => { const f = (await live(id)).find((z) => z.org_id === o.id); assert.ok(f, 'มีข้อเสนอถึงรถสำรอง'); return call(o.tok, 'POST', `${T}/carrier/offers/${f.offer_id}/accept`, body); };
  const step = (o, id, status, code = 200) => call(o.tok, 'POST', `${T}/carrier/jobs/${id}/status`, { status }, code);
  const file = (tok, id, code = 200) => call(tok, 'GET', `${T}/work/transport_job/${id}`, undefined, code);
  const ev = (kind, id, data, extra = {}) => ({ event_id: crypto.randomUUID(), work_kind: 'transport_job', work_id: id, kind, recorded_at: new Date().toISOString(), data, ...extra });
  const phone = async (tok, events, code = 200) => { const r = await fetch(`${base}/driver-work/events`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Driver-Token': tok }, body: JSON.stringify({ events }) }); const j = await r.json(); assert.equal(r.status, code, JSON.stringify(j)); return j.results; };
  const works = async (tok, code = 200) => { const r = await fetch(`${base}/driver-work`, { headers: { 'X-Driver-Token': tok } }); assert.equal(r.status, code); return r.json(); };
  let first;

  await t.test('ก่อนรับสินค้า: ผู้ขนส่งแจ้งไปไม่ได้ → หารถสำรองทันที · รถเดิมรับผิดชอบจนรถใหม่ยืนยัน → เปลี่ยนครบ (O6 M11 T07)', async () => {
    const j = await taken(); first = j;
    const old = await job(j.job_id);
    await call(X.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/backup`, { code: 'breakdown' }, 404);
    const r = await call(A.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/backup`, { code: 'breakdown', detail: 'เครื่องยนต์ขัดข้อง' }, 201);
    assert.deepEqual([r.status, r.extra], ['offering', 0]);
    await call(A.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/backup`, { code: 'breakdown' }, 409);
    const l = await live(j.job_id);
    assert.ok(l.length && !l.some((o) => o.license_plate === a1.plate), 'ไม่เสนอกลับไปที่รถเดิม');
    assert.deepEqual([(await job(j.job_id)).carrier_org_id, (await job(j.job_id)).status], [A.id, 'assigned'], 'ยังเป็นของรถเดิม');
    const seen = (await call(S.tok, 'GET', `${T}/jobs/mine`)).find((k) => k.job_id === j.job_id);
    assert.deepEqual([seen.incidents[0].code_th, seen.backup.status], ['รถเสีย', 'offering']);
    await accept(B, j.job_id, { driver_id: dbk });
    const now = await job(j.job_id);
    assert.deepEqual([now.carrier_org_id, now.status, now.vehicle_snapshot.license_plate, Number(now.agreed_price), now.driver_snapshot.name], [B.id, 'assigned', b1.plate, Number(old.agreed_price), 'นายสำรอง']);
    const bookings = (await db.query(`SELECT resource_type, org_id FROM logistics.resource_booking WHERE source_kind = 'transport_job' AND source_id = $1 AND status = 'active'`, [j.job_id])).rows;
    assert.ok(bookings.length === 2 && bookings.every((z) => z.org_id === B.id), 'คืนเวลารถเดิม จองเวลารถใหม่');
    await works(old.driver_token, 401);
    const d = await file(S.tok, j.job_id);
    assert.deepEqual(d.legs.map((z) => [z.license_plate, z.driver_name, z.end_reason]), [[a1.plate, 'นายเดิม', 'backup'], [b1.plate, 'นายสำรอง', null]]);
    assert.deepEqual([d.incidents[0].status, d.backups[0].new_plate, d.backups[0].extra], ['resolved', b1.plate, 0]);
    const mine = await call(A.tok, 'GET', `${T}/carrier/jobs`);
    assert.ok(!mine.mine.some((k) => k.job_id === j.job_id) && mine.handed_over.some((k) => k.job_id === j.job_id && k.code_th === 'รถเสีย'));
    assert.deepEqual((await db.query(`SELECT count(DISTINCT COALESCE(org_id, farmer_id))::int AS n FROM logistics.work_notice WHERE work_id = $1`, [j.job_id])).rows[0].n, 3, 'แจ้งผู้เรียกรถ รถเดิม และเจ้าของคิว');
  });

  await t.test('สิทธิ์ดูหลักฐาน (T01): คนนอก 403 · รถเดิมเห็นเฉพาะช่วงของตน · ผู้ขนส่งใหม่ไม่เห็นราคารถเดิม', async () => {
    assert.equal((await file(X.tok, first.job_id, 403)).error, 'not_a_party');
    const own = await file(A.tok, first.job_id);
    assert.deepEqual([own.role, own.legs.map((z) => z.license_plate)], ['prior_carrier', [a1.plate]]);
    const nw = await file(B.tok, first.job_id);
    assert.equal(nw.legs[0].price, null);
    await call(null, 'GET', `${T}/work/transport_job/${first.job_id}`, undefined, 401);
    await call(S.tok, 'GET', `${T}/work/transport_job/${crypto.randomUUID()}`, undefined, 404);
  });

  await t.test('รถเดิมมารับได้เอง → คำขอปิดเอง · ผู้เรียกรถยกเลิกคำขอได้', async () => {
    const j = await taken();
    await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/backup`, { code: 'late', detail: 'รอเกินชั่วโมง' }, 201);
    assert.ok((await live(j.job_id)).length);
    await step(A, j.job_id, 'picked_up');
    const d = await file(S.tok, j.job_id);
    assert.deepEqual([d.backups[0].status, d.backups[0].closed_reason, (await live(j.job_id)).length], ['cancelled', 'รถเดิมทำงานต่อได้', 0]);
    await call(S.tok, 'POST', `${T}/incidents/${d.incidents[0].incident_id}/resolve`, { resolution: 'รถมาถึงแล้ว' });
    await call(A.tok, 'POST', `${T}/incidents/${d.incidents[0].incident_id}/resolve`, { resolution: 'xxx' }, 403);
    // เปลี่ยนรถของบริษัทเดียวกันระหว่างทาง: ต้องบอกเหตุ ประวัติไม่ขาด
    assert.equal((await call(A.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/assign`, { carrier_vehicle_id: a2.id, driver_id: da }, 400)).error, 'change_reason_required');
    await call(A.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/assign`, { carrier_vehicle_id: a2.id, driver_id: da, reason: 'ยางแตก ถ่ายของไปรถคันใหม่' });
    assert.deepEqual((await file(S.tok, j.job_id)).legs.map((z) => [z.license_plate, z.end_reason]), [[a1.plate, 'reassigned'], [a2.plate, null]]);
    await step(A, j.job_id, 'in_transit'); await step(A, j.job_id, 'delivered');
    assert.equal((await file(S.tok, j.job_id)).legs[1].end_reason, 'delivered');
  });

  let after;
  await t.test('หลังรับสินค้าแล้วรถเสีย: ต้องมีจุดนัดถ่ายของ + ผู้เรียกรถอนุมัติราคา → รถใหม่รับช่วง · ค่าช่วงรถเดิมแยกรายการ', async () => {
    const j = await taken(); after = j; await step(A, j.job_id, 'picked_up'); await step(A, j.job_id, 'in_transit');
    const B1 = `${T}/carrier/jobs/${j.job_id}/backup`;
    assert.equal((await call(A.tok, 'POST', B1, { code: 'breakdown' }, 400)).error, 'handover_point_required');
    const q = await call(A.tok, 'POST', `${T}/jobs/${j.job_id}/backup/quote`, { handover: PLACE });
    assert.ok(q.backup_price > 0 && q.original_price > 0);
    const r = await call(A.tok, 'POST', B1, { code: 'breakdown', detail: 'เพลาหัก', handover: PLACE, backup_price: 8000, prior_amount: 3000 }, 201);
    assert.deepEqual([r.status, r.extra], ['pending', 11000 - q.original_price]);
    assert.equal((await live(j.job_id)).length, 0, 'ยังไม่หารถจนกว่าจะอนุมัติ');
    await call(A.tok, 'POST', `${T}/backups/${r.backup_id}/approve`, {}, 403);
    await call(X.tok, 'POST', `${T}/backups/${r.backup_id}/approve`, {}, 404);
    await call(S.tok, 'POST', `${T}/backups/${r.backup_id}/approve`, {});
    const o = (await live(j.job_id))[0]; assert.equal(Number(o.price), 8000);
    const v = (await call(B.tok, 'GET', `${T}/carrier/offers`)).offers.find((z) => z.offer_id === (o.org_id === B.id ? o.offer_id : 'x')) || null;
    if (v) assert.deepEqual([v.price, v.backup.after_pickup, v.job.origin_province], [8000, true, 'ตรัง']);
    // ไม่มีใครตอบ → กระดานงาน: ต้องระบุรถที่ไปแทน
    for (let i = 0; i < 8 && (await db.query(`SELECT status FROM logistics.dispatch_run WHERE job_id = $1`, [j.job_id])).rows[0].status !== 'board'; i += 1) { await db.query(`UPDATE logistics.dispatch_offer SET expires_at = now() - interval '1 second' WHERE job_id = $1 AND status = 'offered'`, [j.job_id]); await call(X.tok, 'GET', `${T}/carrier/offers`); }
    const bd = (await call(B.tok, 'GET', `${T}/carrier/jobs`)).open.find((k) => k.job_id === j.job_id);
    assert.deepEqual([bd.system_price, bd.origin_province, bd.backup.after_pickup], [8000, 'ตรัง', true]);
    assert.ok(!(await call(A.tok, 'GET', `${T}/carrier/jobs`)).open.some((k) => k.job_id === j.job_id));
    assert.equal((await call(B.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/accept`, {}, 400)).error, 'vehicle_required');
    await call(B.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/accept`, { carrier_vehicle_id: b1.id, driver_id: dbk });
    const now = await job(j.job_id);
    assert.deepEqual([now.status, now.carrier_org_id, Number(now.agreed_price), now.pickup_override.province, now.picked_up_at], ['assigned', B.id, 8000, 'ตรัง', null]);
    const mine = (await call(B.tok, 'GET', `${T}/carrier/jobs`)).mine.find((k) => k.job_id === j.job_id);
    assert.ok(mine.origin.handover && mine.origin.address === PLACE.address);
    assert.equal((await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/cancel`, { reason: 'ยกเลิก' }, 409)).error, 'cannot_cancel', 'สินค้าอยู่บนรถแล้ว');
    const d = await file(S.tok, j.job_id);
    assert.deepEqual([d.legs[0].price, d.legs[0].picked_up_at !== null, d.cases[0].kind, d.cases[0].amount, d.cases[0].status], [3000, true, 'prior_leg', 3000, 'proposed']);
    await call(A.tok, 'POST', `${T}/cases/${d.cases[0].case_id}/respond`, { accept: true });
    await step(B, j.job_id, 'picked_up'); await step(B, j.job_id, 'in_transit'); await step(B, j.job_id, 'delivered');
    const fee = (await db.query('SELECT carrier_org_id, base_amount::float8 AS b FROM procurement.transport_fee_charge WHERE job_id = $1', [j.job_id])).rows;
    assert.deepEqual(fee, [{ carrier_org_id: B.id, b: 8000 }], 'ค่าธรรมเนียมครั้งเดียว คิดจากผู้ขนส่งที่ส่งถึง');
    const tr = await call(null, 'GET', `${T}/track/${j.track_token}`);
    assert.ok(tr.events.some((e) => e.status === 'backup_confirmed') && tr.vehicle.license_plate === b1.plate);
    assert.ok(!JSON.stringify(tr).includes('เพลาหัก'), 'ผู้รับไม่เห็นรายละเอียดเหตุ');
  });

  await t.test('ราคาเพิ่มก่อนรับสินค้าต้องอนุมัติ · ทีมงานอนุมัติแทนต้องมีเหตุผล · ปฏิเสธได้', async () => {
    const j = await taken(); const P = Number((await job(j.job_id)).agreed_price);
    const r = await call(A.tok, 'POST', `${T}/carrier/jobs/${j.job_id}/backup`, { code: 'carrier_cancelled', backup_price: P + 500 }, 201);
    assert.deepEqual([r.status, r.extra], ['pending', 500]);
    await call(S.tok, 'POST', `${T}/backups/${r.backup_id}/reject`, { reason: 'แพงเกิน' });
    const r2 = await call(ADMIN, 'POST', `/admin/work-control/jobs/${j.job_id}/backup`, { code: 'carrier_cancelled', detail: 'ผู้ขนส่งโทรแจ้ง', backup_price: P + 300 }, 201);
    assert.equal((await call(ADMIN, 'POST', `/admin/work-control/backups/${r2.backup_id}/approve`, {}, 400)).error, 'reason_required');
    await call(ADMIN, 'POST', `/admin/work-control/backups/${r2.backup_id}/approve`, { reason: 'ผู้เรียกรถยืนยันทางโทรศัพท์' });
    assert.ok(!(await live(j.job_id)).some((o) => o.org_id === A.id), 'ผู้ขนส่งที่ยกเลิกไม่ได้รับข้อเสนอด้วยรถคันอื่น');
    await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/cancel`, { reason: 'ไม่ส่งแล้ว' });
    assert.deepEqual([(await file(S.tok, j.job_id)).backups[1].status, (await live(j.job_id)).length], ['cancelled', 0]);
    await call(A.tok, 'GET', '/admin/work-control', undefined, 403);
    const wc = await call(ADMIN, 'GET', '/admin/work-control');
    assert.ok(wc.backups.some((z) => z.backup_id === r2.backup_id) && wc.incidents.length);
  });

  await t.test('หน้าคนขับ: เห็นทุกงานของตน · ส่งซ้ำไม่เกิดซ้ำ · พิกัดเก่าไม่ทับจุดใหม่ · ส่งย้อนหลังใช้เวลาที่กดจริง (T08 M12 M14)', async () => {
    const j = await taken(); const j2 = await taken();
    const lk = await call(A.tok, 'POST', `/logistics/drivers/${da}/work-link`, {}, 201);
    await call(B.tok, 'POST', `/logistics/drivers/${da}/work-link`, {}, 404);
    await works('dw_xxx', 401);
    const w = await works(lk.token);
    assert.ok([j, j2].every((z) => w.works.some((k) => k.id === z.job_id)) && w.driver.full_name === 'นายเดิม');
    const t0 = Date.now();
    await db.query(`UPDATE procurement.transport_job SET assigned_at = now() - interval '3 hours' WHERE job_id = $1`, [j.job_id]);
    const at = (min) => ({ recorded_at: new Date(t0 - min * 60e3).toISOString() });
    const proof = ev('proof', j.job_id, { stage: 'pickup', person_name: 'ผู้ส่ง', qty_good: 29, files: [{ kind: 'photo', data: PNG }], lat: 6.62, lng: 100.07 }, at(60));
    const st = ev('status', j.job_id, { status: 'picked_up' }, at(59));
    const r = await phone(lk.token, [proof, st, ev('status', j.job_id, { status: 'in_transit' }, at(50))]);
    assert.ok(r.every((z) => z.ok), JSON.stringify(r));
    const again = await phone(lk.token, [proof, st]);
    assert.ok(again.every((z) => z.ok && z.duplicate));
    const both = await Promise.all([0, 1].map(() => phone(lk.token, [ev('proof', j.job_id, { stage: 'pickup', files: [{ data: PNG }] }, { event_id: '11111111-1111-4111-8111-1111111111' + tag.slice(0, 2) })])));
    assert.equal(both.flat().filter((z) => z.duplicate).length, 1, 'ส่งพร้อมกันสองครั้ง = รายการเดียว');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM logistics.work_proof WHERE work_id = $1', [j.job_id])).rows[0].n, 2);
    const row = await job(j.job_id);
    assert.ok(Math.abs(row.picked_up_at.getTime() - (t0 - 59 * 60e3)) < 1000 && Math.abs(row.departed_at.getTime() - (t0 - 50 * 60e3)) < 1000, 'ใช้เวลาที่กดจริง');
    await phone(lk.token, [ev('position', j.job_id, { lat: 7.0, lng: 100.0, accuracy_m: 10 }, at(1))]);
    await phone(lk.token, [ev('position', j.job_id, { points: [{ lat: 6.7, lng: 100.05, accuracy_m: 10, recorded_at: at(40).recorded_at }, { lat: 6.8, lng: 100.04, accuracy_m: 10, recorded_at: at(30).recorded_at }] })]);
    const p = await job(j.job_id);
    assert.deepEqual([Number(p.last_lat), Number(p.last_lng)], [7, 100]);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM procurement.transport_job_location WHERE job_id = $1', [j.job_id])).rows[0].n, 3, 'เส้นทางย้อนหลังเก็บครบ');
    const bad = await phone(lk.token, [ev('status', first.job_id, { status: 'picked_up' }), ev('status', j2.job_id, { status: 'delivered' }), ev('position', j.job_id, { lat: 7.1, lng: 100 }, at(60 * 49)), ev('proof', j.job_id, { stage: 'delivery', files: [] })]);
    assert.deepEqual(bad.map((z) => z.error), ['work_not_assigned', 'invalid_transition', 'event_too_old', 'photo_or_signature_required']);
    // จำนวนเสียหาย → เปิดเหตุให้ผู้ว่าจ้างเห็น
    const dl = await phone(lk.token, [ev('proof', j.job_id, { stage: 'delivery', person_name: 'ผู้รับจริง', qty_good: 28, qty_damaged: 1, files: [{ kind: 'photo', data: PNG }, { kind: 'signature', data: PNG }] }), ev('status', j.job_id, { status: 'delivered' })]);
    assert.ok(dl.every((z) => z.ok));
    const d = await file(S.tok, j.job_id);
    assert.equal(d.incidents.at(-1).code, 'quantity_mismatch');
    const last = d.proofs.at(-1); assert.deepEqual([last.person_name, last.qty_damaged, last.files.length], ['ผู้รับจริง', 1, 2]);
    const img = await fetch(base + last.files[0].url); assert.deepEqual([img.status, img.headers.get('content-type')], [200, 'image/png']);
    assert.equal((await fetch(base + last.files[0].url.replace(/s=.{4}/, 's=AAAA'))).status, 403);
    const tr = await call(null, 'GET', `${T}/track/${j.track_token}`);
    assert.ok(tr.proofs[0].files.length === 1 && tr.proofs[0].files[0].kind === 'photo', 'ลิงก์ติดตามเห็นรูป ไม่เห็นลายเซ็น');
    await call(A.tok, 'POST', `/logistics/drivers/${da}/work-link/revoke`, {}); await works(lk.token, 401);
    // เปลี่ยนรถแล้ว: คนขับเดิมส่งหลักฐานที่ถ่ายก่อนเปลี่ยนได้ แต่เปลี่ยนสถานะไม่ได้
    const l2 = await call(A.tok, 'POST', `/logistics/drivers/${da}/work-link`, {}, 201); const shot = new Date().toISOString();
    await call(A.tok, 'POST', `${T}/carrier/jobs/${j2.job_id}/backup`, { code: 'driver_unavailable' }, 201); await accept(B, j2.job_id, { driver_id: dbk });
    const late = await phone(l2.token, [ev('proof', j2.job_id, { stage: 'handover', files: [{ data: PNG }] }, { recorded_at: shot }), ev('status', j2.job_id, { status: 'picked_up' }, { recorded_at: shot })]);
    assert.deepEqual([late[0].ok, late[1].error], [true, 'work_handed_over']);
    assert.equal((await file(S.tok, j2.job_id)).proofs[0].license_plate, a1.plate);
  });

  await t.test('บังคับหลักฐานก่อนแจ้งส่งถึง (ทีมงานเปิด) · ลิงก์รายงานเดิมใช้หน้าใหม่ได้', async () => {
    const S0 = (await call(ADMIN, 'GET', '/admin/work-control')).settings;
    await call(ADMIN, 'PUT', '/admin/work-control/settings', { ...S0, require_delivery_proof: true });
    try {
      const j = await taken(); const tok = (await job(j.job_id)).driver_token;
      assert.deepEqual((await works(tok)).works.map((k) => k.id), [j.job_id]);
      await phone(tok, [ev('status', j.job_id, { status: 'picked_up' }), ev('status', j.job_id, { status: 'in_transit' })]);
      assert.equal((await phone(tok, [ev('status', j.job_id, { status: 'delivered' })]))[0].error, 'delivery_proof_required');
      await step(A, j.job_id, 'delivered', 409);
      assert.ok((await phone(tok, [ev('proof', j.job_id, { stage: 'delivery', files: [{ kind: 'signature', data: PNG }] }), ev('status', j.job_id, { status: 'delivered' })])).every((z) => z.ok));
    } finally { await call(ADMIN, 'PUT', '/admin/work-control/settings', S0); }
  });

  await t.test('ค่าปรับ: ไม่คิดเอง · ต้องมีกติกาตามสัญญา + หลักฐาน + ชี้แจง + ผู้อนุมัติคนละคน · แบ่งให้รถสำรอง', async () => {
    const j = await taken();
    const r = await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/backup`, { code: 'no_show', detail: 'โทรไม่ติด' }, 201);
    const i = (await file(S.tok, j.job_id)).incidents[0].incident_id; const C = `${T}/incidents/${i}/cases`;
    assert.equal((await file(S.tok, j.job_id)).cases.length, 0);
    await accept(B, j.job_id, { driver_id: dbk });
    const wc = await call(ADMIN, 'GET', '/admin/work-control'); const seed = wc.rules.find((z) => z.name.startsWith('โครงการขนส่งไก่สด'));
    assert.deepEqual([seed.active, seed.penalty_amount], [false, 500]);
    assert.equal((await call(S.tok, 'POST', C, { kind: 'penalty', rule_id: seed.rule_id, reason: 'ไม่มาตามนัด' }, 409)).error, 'contract_rule_required');
    const rule = { name: `ไก่สด ${tag}`, incident_codes: ['no_show'], cargo_types: ['chicken'], requester_org_id: S.id, penalty_amount: 500, backup_share_percent: 100, active: true };
    assert.equal((await call(ADMIN, 'PUT', '/admin/work-control/rules', rule, 400)).error, 'contract_ref_required');
    const { rule_id: rid } = await call(ADMIN, 'PUT', '/admin/work-control/rules', { ...rule, contract_ref: 'สัญญา 1/2569' });
    assert.ok((await call(A.tok, 'GET', `${T}/compensation-rules`)).rules.some((z) => z.rule_id === rid), 'ผู้ขนส่งเห็นกติกาที่ใช้กับตน');
    assert.equal((await call(S.tok, 'POST', C, { kind: 'penalty', rule_id: rid, reason: 'ไม่มาตามนัด' }, 409)).error, 'evidence_required');
    await call(B.tok, 'POST', C, { kind: 'penalty', rule_id: rid, reason: 'ไม่มาตามนัด', files: [{ data: PNG }] }, 403);
    const x = await call(S.tok, 'POST', C, { kind: 'penalty', rule_id: rid, reason: 'ไม่มาตามนัด', files: [{ data: PNG }] }, 201);
    assert.deepEqual([x.amount, x.backup_amount], [500, 500]);
    const D = `/admin/work-control/cases/${x.case_id}/decide`;
    assert.equal((await call(ADMIN, 'POST', D, { approve: true, note: 'ชัดเจน' }, 409)).error, 'waiting_statement');
    assert.equal((await call(S.tok, 'POST', `${T}/cases/${x.case_id}/respond`, { accept: true }, 409)).error, 'waiting_other_party');
    await call(A.tok, 'POST', `${T}/cases/${x.case_id}/respond`, { accept: false }, 400);
    await call(A.tok, 'POST', `${T}/cases/${x.case_id}/respond`, { accept: false, statement: 'น้ำท่วมถนน แจ้งแล้ว' });
    const seenB = (await file(B.tok, j.job_id)).cases; assert.equal(seenB.length, 1, 'รถสำรองเห็นส่วนแบ่งของตน');
    await call(ADMIN, 'POST', D, { approve: true, amount: 900, note: 'เกินยอด' }, 400);
    const dec = await call(ADMIN, 'POST', D, { approve: true, amount: 300, note: 'มีเหตุบางส่วน' });
    assert.equal(dec.approved_amount, 300);
    assert.equal(Number((await db.query('SELECT backup_amount FROM logistics.compensation_case WHERE case_id = $1', [x.case_id])).rows[0].backup_amount), 300);
    await call(ADMIN, 'POST', D, { approve: false, note: 'ซ้ำ' }, 409);
    // ทีมงานเสนอเอง อนุมัติเองไม่ได้
    const y = await call(ADMIN, 'POST', `/admin/work-control/incidents/${i}/cases`, { kind: 'backup_pay', items: [{ code: 'urgent', amount: 200 }, { code: 'empty_run', amount: 150 }], reason: 'รับงานเร่งด่วน', files: [{ data: PNG }] }, 201);
    assert.equal(y.amount, 350);
    await call(S.tok, 'POST', `${T}/cases/${y.case_id}/respond`, { accept: true });
    const E = `/admin/work-control/cases/${y.case_id}/decide`;
    assert.equal((await call(ADMIN, 'POST', E, { approve: true, note: 'ตกลง' }, 409)).error, 'approver_must_differ');
    await CP.decide(db, y.case_id, 'admin:คนที่สอง', { approve: true, note: 'ตกลง' }); // ผู้ดูแลอีกบัญชี
    assert.equal((await file(B.tok, j.job_id)).cases.find((z) => z.case_id === y.case_id).status, 'approved');
    await call(ADMIN, 'PUT', '/admin/work-control/rules', { ...rule, rule_id: rid, contract_ref: 'สัญญา 1/2569', active: false });
    assert.ok(r.backup_no);
  });

  await t.test('มาช้า: ระบบเปิดเหตุครั้งเดียว ไม่เปลี่ยนรถเอง · แจ้งเตือนไม่ได้ตั้งช่องทาง = ไม่ล้ม', async () => {
    const j = await taken();
    await db.query(`UPDATE procurement.transport_job SET plan_start_at = now() - interval '2 hours', plan_end_at = now() + interval '1 hour', assigned_at = now() - interval '1 day' WHERE job_id = $1`, [j.job_id]);
    await BK.lateScan(db); await BK.lateScan(db);
    const d = await file(S.tok, j.job_id);
    assert.deepEqual([d.incidents.map((z) => [z.code, z.source]), d.backups.length], [[['late', 'system']], 0]);
    assert.equal(await NT.flush(db), 0);
    await call(S.tok, 'POST', `${T}/jobs/${j.job_id}/backup`, { incident_id: d.incidents[0].incident_id }, 201);
  });

  await t.test('พนักงาน: ผู้จัดการรถแจ้งเหตุ/ออกลิงก์ได้ ขอรถสำรองไม่ได้ · ผู้รับงานขอได้ · ดูอย่างเดียวแก้ไม่ได้ · ผลงานแยกเส้นทาง', async () => {
    const st = async (role) => jwt.sign({ subjectType: 'organization_member', subjectId: (await call(A.tok, 'POST', '/logistics/team', { full_name: `พนักงาน ${role}`, national_id: String(crypto.randomInt(1e12, 9e12)), role_code: role }, 201)).member_id }, JWT_SECRET);
    const [f, dsp, vw] = [await st('logistics.fleet'), await st('logistics.dispatcher'), await st('logistics.viewer')];
    const j = await taken(); const I = `${T}/work/transport_job/${j.job_id}/incidents`;
    await call(vw, 'POST', I, { code: 'late' }, 403); await call(vw, 'GET', `${T}/work/transport_job/${j.job_id}`);
    await call(f, 'POST', I, { code: 'late', detail: 'ฝนตก' }, 201); await call(f, 'POST', `/logistics/drivers/${da2}/work-link`, {}, 201);
    await call(f, 'POST', `${T}/carrier/jobs/${j.job_id}/backup`, { code: 'breakdown' }, 403);
    await call(dsp, 'POST', `${T}/carrier/jobs/${j.job_id}/backup`, { code: 'breakdown' }, 201);
    const pf = await call(A.tok, 'GET', '/logistics/performance');
    assert.ok(pf.total.done >= 2 && pf.total.replaced >= 3 && pf.lanes.some((l) => l.origin === FROM && l.dest === TO), JSON.stringify(pf.total));
    assert.ok(pf.total.parts.reliable < 100);
    assert.ok((await call(ADMIN, 'GET', '/admin/work-control/performance')).carriers.some((z) => z.org_id === A.id));
    assert.ok(after);
  });
});
