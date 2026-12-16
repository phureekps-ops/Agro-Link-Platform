/*
 * End-to-end: Rice Procurement SDS R4 (grant_rice_roles_r4.sql) — real HTTP API + real PostgreSQL
 * ทีม: บัญชีองค์กรสร้างพนักงาน rice.warehouse / rice.viewer → พนักงานทำงานในนามองค์กรเฉพาะเส้นทางที่บทบาททำได้ (งานการค้า/ทีม = ไม่ได้)
 * เจ้าหน้าที่จัดซื้อ AgroLink: ดูทุกรอบ + ร่างผลจัดสรรแนะนำ → ผู้ซื้อใช้/ไม่ใช้ (ยังต้องยืนยันผลจัดสรรเอง)
 * ผู้ตรวจภายนอก (QualityInspector): คำขอตรวจล็อต/เที่ยว → รับงาน → ผล PASS/FAIL… · FAIL ล็อต = เสนอขายไม่ได้ · FAIL เที่ยว = รับเต็มไม่ได้
 * Quality Passport: ประวัติคุณภาพของล็อต — เจ้าของ ผู้ซื้อที่มีผลจัดสรร ผู้ตรวจที่รับงาน เท่านั้น
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const R = (n) => Math.round(n * 100) / 100;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('Rice Procurement R4: ทีมพนักงาน · เจ้าหน้าที่จัดซื้อ · ผู้ตรวจภายนอก · Quality Passport', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `rl-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `rl-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); await pool.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 400)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  async function org(type, name) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code)
       VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `L${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    if (type === 'Logistics') {
      await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
      await db.query('SELECT partner.activate_vendor($1)', [id]);
    }
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const upload = async (o, name) => (await call(o.tok, 'POST', '/storage/upload', {
    purpose: 'rice_evidence', filename: `${name}.png`, content_type: 'image/png', file_base64: PNG, uploaded_by: 'test',
  }, 201)).file_id;

  const B = await org('Buyer', 'ผู้ส่งออกข้าวไทย');
  const M = await org('Mill', 'โรงสีหอมมะลิ');
  const C = await org('Cooperative', 'สหกรณ์การเกษตร');
  const X = await org('Mill', 'โรงสีอื่น');
  const I = await org('QualityInspector', 'บริษัทตรวจสอบคุณภาพ');
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const staffTok = (id) => jwt.sign({ subjectType: 'organization_member', subjectId: id }, JWT_SECRET);
  const lotBody = (onHand) => ({
    product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105', harvest_season: '2569/70',
    warehouse_name: 'โกดังหลัก', warehouse_address: '99 หมู่ 4 ต.เกษตรวิสัย', province: 'ร้อยเอ็ด', on_hand: onHand,
    moisture_percent: 14, quality: { broken: 4, whole: 60 }, asking_price: 15500,
  });
  const nid = () => String(1100000000000 + Math.floor(Math.random() * 8e11)).slice(0, 13);
  let W; let V; let lotM; let lotC; let reqId; const offer = {};

  await t.test('ทีม: เจ้าของสร้างผู้ดูแลคลัง/ผู้ดู · พนักงานทำได้เฉพาะงานของบทบาท · งานการค้า/ทีมทำไม่ได้', async () => {
    assert.equal((await call(M.tok, 'POST', '/ricetrade/team', { full_name: 'นายคลัง', national_id: '123', role_code: 'rice.warehouse' }, 400)).error, 'invalid_national_id');
    assert.equal((await call(M.tok, 'POST', '/ricetrade/team', { full_name: 'นายคลัง', national_id: nid(), role_code: 'agent.sales' }, 400)).error, 'invalid_role_code');
    const n1 = nid();
    W = await call(M.tok, 'POST', '/ricetrade/team', { full_name: 'นายคลัง สินค้า', national_id: n1, role_code: 'rice.warehouse' }, 201);
    assert.match(W.login_code, /^oidc\|staff-/);
    assert.equal((await call(M.tok, 'POST', '/ricetrade/team', { full_name: 'ซ้ำ', national_id: n1, role_code: 'rice.viewer' }, 409)).error, 'staff_exists');
    V = await call(M.tok, 'POST', '/ricetrade/team', { full_name: 'นางดู ข้อมูล', national_id: nid(), role_code: 'rice.viewer' }, 201);
    const team = await call(M.tok, 'GET', '/ricetrade/team');
    assert.deepEqual(team.team.map((x) => x.role_code).sort(), ['rice.viewer', 'rice.warehouse']);
    const w = staffTok(W.member_id);
    const v = staffTok(V.member_id);
    const me = await call(w, 'GET', '/ricetrade/me');
    assert.equal(me.org.org_id, M.id);
    assert.deepEqual(me.staff, { member_id: W.member_id, name: 'นายคลัง สินค้า', role_code: 'rice.warehouse' });
    assert.equal(me.roles.supplier, true);
    // ผู้ดูแลคลัง: รับเข้าสต็อก ปรับยอด — ล็อตเป็นขององค์กร
    lotM = await call(w, 'POST', '/ricetrade/lots', lotBody(1000), 201);
    assert.equal((await call(M.tok, 'GET', '/ricetrade/lots')).some((l) => l.lot_id === lotM.lot_id), true);
    await call(w, 'POST', `/ricetrade/lots/${lotM.lot_id}/adjust`, { qty: 50, reason: 'ตรวจนับคลังจริงเกิน' });
    const mv = await call(w, 'GET', `/ricetrade/lots/${lotM.lot_id}/movements`);
    assert.equal(mv.length, 2);
    const fileId = (await call(w, 'POST', '/storage/upload', { purpose: 'rice_evidence', filename: 'load.png', content_type: 'image/png', file_base64: PNG, uploaded_by: 'staff' }, 201)).file_id;
    const owner = (await db.query('SELECT owner_subject_type, owner_subject_id FROM storage.file_object WHERE file_id = $1', [fileId])).rows[0];
    assert.deepEqual(owner, { owner_subject_type: 'organization', owner_subject_id: M.id });
    // งานการค้า/ทีม: ไม่ได้
    assert.equal((await call(w, 'GET', '/ricetrade/team', undefined, 403)).error, 'staff_permission_denied');
    assert.equal((await call(w, 'GET', '/ricetrade/negotiations', undefined, 403)).error, 'staff_permission_denied');
    assert.equal((await call(w, 'POST', '/ricetrade/requirements', {}, 403)).error, 'staff_permission_denied');
    assert.equal((await call(w, 'GET', '/ricetrade/settlements', undefined, 403)).error, 'staff_permission_denied');
    // ผู้ดู: อ่านได้ทุกหน้า เขียนไม่ได้
    assert.ok((await call(v, 'GET', '/ricetrade/lots')).some((l) => l.lot_id === lotM.lot_id));
    await call(v, 'GET', '/ricetrade/negotiations');
    assert.equal((await call(v, 'POST', '/ricetrade/lots', lotBody(10), 403)).error, 'staff_permission_denied');
    assert.equal((await call(v, 'POST', '/storage/upload', { purpose: 'rice_evidence', filename: 'x.png', content_type: 'image/png', file_base64: PNG, uploaded_by: 'v' }, 403)).error, 'staff_permission_denied');
    // พนักงานของโมดูลอื่นเข้าระบบจัดซื้อไม่ได้
    const other = (await db.query(
      `INSERT INTO identity.organization_member (org_id, full_name, role_in_org, auth_subject_id, status, national_id_hash) VALUES ($1, 'เจ้าหน้าที่สหกรณ์', 'Staff', $2, 'Active', $3) RETURNING member_id`,
      [C.id, `oidc|staff-${crypto.randomUUID()}`, crypto.randomBytes(32).toString('hex')],
    )).rows[0].member_id;
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization_member', $1, 'coop.manager')`, [other]);
    assert.equal((await call(staffTok(other), 'GET', '/ricetrade/me', undefined, 403)).error, 'staff_role_not_allowed');
    // ออกจากทีม = เข้าไม่ได้ทันที
    await call(M.tok, 'POST', `/ricetrade/team/${V.member_id}/deactivate`, {});
    assert.equal((await call(v, 'GET', '/ricetrade/lots', undefined, 403)).error, 'staff_member_inactive');
    assert.equal((await call(w, 'POST', `/ricetrade/team/${W.member_id}/role`, { role_code: 'rice.viewer' }, 403)).error, 'staff_permission_denied');
  });

  await t.test('เจ้าหน้าที่จัดซื้อ AgroLink: ดูทุกรอบ · ร่างผลจัดสรรแนะนำ → ผู้ซื้อใช้ (ยังต้องยืนยันเอง) / ไม่ใช้', async () => {
    lotC = await call(C.tok, 'POST', '/ricetrade/lots', lotBody(600), 201);
    const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', {
      name: 'โกดังส่งออก แหลมฉบัง', address: '7 ถ.สุขุมวิท ต.ทุ่งสุขลา อ.ศรีราชา', province: 'ชลบุรี',
      contact_name: 'คุณรับข้าว', contact_phone: '0811112222', max_vehicle: 'trailer', has_weighbridge: true,
    }, 201);
    reqId = (await call(B.tok, 'POST', '/ricetrade/requirements', {
      buyer_type: 'export', product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105',
      product_description: 'ข้าวหอมมะลิไทย 100% ชั้น 1', quantity: 1200, delivery_from: day(1), delivery_to: day(35),
      supplier_types: ['Mill', 'Cooperative'], contract_kind: 'spot', duration_minutes: 60, mill_confirm_hours: 24, receiving_point_id: pt.point_id,
    }, 201)).round_id;
    const ob = { price_basis: 'delivered', unit_price: 15000, max_qty: 800, origin_address: '99 หมู่ 4 ต.เกษตรวิสัย', origin_province: 'ร้อยเอ็ด' };
    offer.M = (await call(M.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...ob, lot_id: lotM.lot_id })).offer_id;
    offer.C = (await call(C.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...ob, unit_price: 15300, max_qty: 400, lot_id: lotC.lot_id })).offer_id;
    assert.equal((await call(staffTok(W.member_id), 'PUT', `/ricetrade/rounds/${reqId}/offer`, ob, 403)).error, 'staff_permission_denied');
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [reqId]);
    await call(B.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    await call(M.tok, 'GET', '/admin/procurement-desk/rounds', undefined, 403);
    const list = await call(ADMIN, 'GET', `/admin/procurement-desk/rounds?status=allocating&q=${encodeURIComponent(B.name)}`);
    assert.deepEqual(list.map((r) => r.round_id), [reqId]);
    const d = await call(ADMIN, 'GET', `/admin/procurement-desk/rounds/${reqId}`);
    assert.equal(d.offers.length, 2);
    assert.equal(d.offers[0].terms.unit_price, 15000);
    assert.equal((await call(ADMIN, 'POST', `/admin/procurement-desk/rounds/${reqId}/recommendation`, { lines: [{ offer_id: offer.M, quantity: 900 }] }, 400)).error, 'allocation_invalid');
    const r1 = await call(ADMIN, 'POST', `/admin/procurement-desk/rounds/${reqId}/recommendation`, { lines: [{ offer_id: offer.M, quantity: 700 }, { offer_id: offer.C, quantity: 400 }], note: 'กระจายความเสี่ยง 2 แหล่ง' }, 201);
    assert.equal(Number(r1.total), 1100);
    await call(M.tok, 'GET', `/ricetrade/rounds/${reqId}/recommendation`, undefined, 404);
    const g = await call(B.tok, 'GET', `/ricetrade/rounds/${reqId}/recommendation`);
    assert.equal(g.can_apply, true);
    assert.deepEqual(g.recommendation.lines.map((l) => [l.supplier_name, Number(l.quantity)]), [[M.name, 700], [C.name, 400]]);
    // ร่างใหม่แทนร่างเดิม · ผู้ซื้อไม่ใช้ร่างแรกไม่ได้เพราะถูกแทนแล้ว
    const r2 = await call(ADMIN, 'POST', `/admin/procurement-desk/rounds/${reqId}/recommendation`, { lines: [{ offer_id: offer.M, quantity: 800 }, { offer_id: offer.C, quantity: 400 }] }, 201);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/rounds/${reqId}/recommendation/${r1.rec_id}/apply`, {}, 409)).error, 'recommendation_not_pending');
    const ap = await call(B.tok, 'POST', `/ricetrade/rounds/${reqId}/recommendation/${r2.rec_id}/apply`, {});
    assert.equal(ap.total, 1200);
    const v = await call(B.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    assert.equal(v.status, 'allocating', 'ผู้ซื้อยังต้องยืนยันผลจัดสรรเอง');
    assert.deepEqual(v.allocations.map((a) => [a.source, Number(a.quantity)]).sort(), [['manual', 400], ['manual', 800]]);
    const r3 = await call(ADMIN, 'POST', `/admin/procurement-desk/rounds/${reqId}/recommendation`, { lines: [{ offer_id: offer.M, quantity: 800 }] }, 201);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/rounds/${reqId}/recommendation/${r3.rec_id}/dismiss`, { note: 'ใช้ชุดเดิม' })).status, 'dismissed');
    await call(B.tok, 'POST', `/ricetrade/rounds/${reqId}/allocation/confirm`);
    for (const o of [M, C]) {
      const a = (await call(o.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === reqId);
      await call(o.tok, 'POST', `/ricetrade/allocations/${a.allocation_id}/decision`, { accept: true });
    }
    assert.equal((await call(ADMIN, 'GET', `/admin/procurement-desk/rounds/${reqId}`)).master.master_no.slice(0, 4), 'MPO-');
  });

  let dl;
  await t.test('ผู้ตรวจภายนอก: ขอตรวจล็อต/เที่ยว → รับงาน → ผล · FAIL ล็อต = เสนอขายไม่ได้ · FAIL เที่ยว = รับเต็มไม่ได้', async () => {
    const ins = await call(M.tok, 'GET', '/ricetrade/inspectors');
    assert.ok(ins.some((x) => x.org_id === I.id));
    assert.equal((await call(I.tok, 'GET', '/ricetrade/me')).roles.inspector, true);
    const tb = await call(B.tok, 'GET', '/ricetrade/inspection-targets');
    assert.deepEqual(tb.lots.map((l) => l.lot_id).sort(), [lotM.lot_id, lotC.lot_id].sort());
    assert.ok(tb.lots.every((l) => l.side === 'buyer'));
    const tx = await call(X.tok, 'GET', '/ricetrade/inspection-targets');
    assert.ok(!tx.lots.some((l) => [lotM.lot_id, lotC.lot_id].includes(l.lot_id)));
    assert.equal((await call(M.tok, 'POST', '/ricetrade/inspection-requests', { inspector_org_id: X.id, lot_id: lotM.lot_id, scope: 'ตรวจล็อตก่อนส่ง' }, 400)).error, 'inspector_not_verified');
    assert.equal((await call(X.tok, 'POST', '/ricetrade/inspection-requests', { inspector_org_id: I.id, lot_id: lotM.lot_id, scope: 'ขอตรวจล็อตคนอื่น' }, 404)).error, 'target_not_found');
    // ผู้ขายขอตรวจล็อตของตน → PASS
    const q1 = await call(M.tok, 'POST', '/ricetrade/inspection-requests', { inspector_org_id: I.id, lot_id: lotM.lot_id, scope: 'ตรวจความชื้นและข้าวหักก่อนส่ง', inspection_location: 'โกดังหลัก' }, 201);
    assert.match(q1.request_no, /^INSP-\d{8}-\d{5}$/);
    assert.equal((await call(M.tok, 'POST', '/ricetrade/inspection-requests', { inspector_org_id: I.id, lot_id: lotM.lot_id, scope: 'ขอซ้ำอีกครั้ง' }, 409)).error, 'inspection_request_open');
    assert.equal((await call(I.tok, 'POST', `/ricetrade/inspection-requests/${q1.request_id}/result`, { result: 'PASS' }, 409)).error, 'request_not_accepted');
    await call(B.tok, 'POST', `/ricetrade/inspection-requests/${q1.request_id}/respond`, { accept: true }, 404);
    await call(I.tok, 'POST', `/ricetrade/inspection-requests/${q1.request_id}/respond`, { accept: true });
    const inbox = await call(I.tok, 'GET', '/ricetrade/inspection-requests');
    assert.equal(inbox.is_inspector, true);
    assert.ok(inbox.requests.some((x) => x.request_id === q1.request_id && x.to_me));
    // ผู้ตรวจที่รับงานเปิด Passport ได้
    assert.equal((await call(I.tok, 'GET', `/ricetrade/lots/${lotM.lot_id}/passport`)).lot.lot_no, lotM.lot_no);
    const base = { equipment: 'เครื่องวัดความชื้น Kett PM-450', calibration: 'สอบเทียบ 2026-11-01 โดย สมอ.', sample_ref: 'S-001', sample_qty: '2 กก.', inspector_name: 'นายตรวจ ละเอียด', inspected_at: new Date().toISOString() };
    assert.equal((await call(I.tok, 'POST', `/ricetrade/inspection-requests/${q1.request_id}/result`, { ...base, result: 'PASS', measurements: { unknown: 1 } }, 400)).error, 'invalid_measurement_key');
    assert.equal((await call(I.tok, 'POST', `/ricetrade/inspection-requests/${q1.request_id}/result`, { ...base, result: 'PASS', measurements: { moisture: 13.8 }, calibration: '' }, 400)).error, 'calibration_required');
    await call(I.tok, 'POST', `/ricetrade/inspection-requests/${q1.request_id}/result`, { ...base, result: 'PASS', measurements: { moisture: 13.8, broken: 3.5, whole_kernel: 62 } });
    const lm = (await call(M.tok, 'GET', '/ricetrade/lots')).find((l) => l.lot_id === lotM.lot_id);
    assert.equal(lm.quality_status, 'passed');
    // ล็อตที่สองของสหกรณ์: ผู้ซื้อ (มีผลจัดสรรจากล็อต) ขอตรวจ → FAIL = ล็อตไม่ผ่าน
    const q2 = await call(B.tok, 'POST', '/ricetrade/inspection-requests', { inspector_org_id: I.id, lot_id: lotC.lot_id, scope: 'สุ่มตรวจก่อนรับ' }, 201);
    await call(I.tok, 'POST', `/ricetrade/inspection-requests/${q2.request_id}/respond`, { accept: true });
    await call(I.tok, 'POST', `/ricetrade/inspection-requests/${q2.request_id}/result`, { ...base, sample_ref: 'S-002', result: 'FAIL', measurements: { moisture: 16.2 }, note: 'ความชื้นเกิน' });
    assert.equal((await call(C.tok, 'GET', '/ricetrade/lots')).find((l) => l.lot_id === lotC.lot_id).quality_status, 'failed');
    // เที่ยวส่งมอบ: ผู้ซื้อขอตรวจ → RETEST_REQUIRED = รับเต็มไม่ได้ · รับแบบหักราคาได้
    const aM = (await call(M.tok, 'GET', '/ricetrade/allocations/mine')).find((x) => x.round_id === reqId);
    dl = (await call(staffTok(W.member_id), 'POST', `/ricetrade/allocations/${aM.allocation_id}/deliveries`, { delivered_on: day(0), quantity: 300 }, 201)).delivery_id;
    assert.ok((await call(B.tok, 'GET', '/ricetrade/inspection-targets')).deliveries.some((d) => d.delivery_id === dl && d.side === 'buyer'));
    const q3 = await call(B.tok, 'POST', '/ricetrade/inspection-requests', { inspector_org_id: I.id, delivery_id: dl, scope: 'ตรวจปลายทางก่อนรับ' }, 201);
    await call(I.tok, 'POST', `/ricetrade/inspection-requests/${q3.request_id}/respond`, { accept: true });
    await call(I.tok, 'POST', `/ricetrade/inspection-requests/${q3.request_id}/result`, { ...base, sample_ref: 'S-003', result: 'RETEST_REQUIRED', measurements: { broken: 6.1 } });
    const bad = await call(B.tok, 'POST', `/ricetrade/deliveries/${dl}/decision`, { decision: 'accept', received_by: 'คุณคลัง' }, 409);
    assert.equal(bad.error, 'third_party_inspection_failed');
    assert.equal(bad.result, 'RETEST_REQUIRED');
    await call(B.tok, 'POST', `/ricetrade/deliveries/${dl}/decision`, { decision: 'conditional', deduction_percent: 1, note: 'ข้าวหักเกิน', received_by: 'คุณคลัง' });
    // ปฏิเสธงาน / ยกเลิกคำขอ
    const q4 = await call(M.tok, 'POST', '/ricetrade/inspection-requests', { inspector_org_id: I.id, lot_id: lotM.lot_id, scope: 'ตรวจซ้ำรอบสอง' }, 201);
    assert.equal((await call(I.tok, 'POST', `/ricetrade/inspection-requests/${q4.request_id}/respond`, { accept: false }, 400)).error, 'reason_required');
    await call(I.tok, 'POST', `/ricetrade/inspection-requests/${q4.request_id}/respond`, { accept: false, note: 'คิวเต็ม' });
    assert.equal((await call(M.tok, 'POST', `/ricetrade/inspection-requests/${q4.request_id}/cancel`, {}, 409)).error, 'request_not_cancellable');
  });

  await t.test('Quality Passport: ประวัติคุณภาพครบ (ผู้ตรวจภายนอก + เที่ยวส่ง + การรับ) · เฉพาะผู้เกี่ยวข้อง', async () => {
    const p = await call(M.tok, 'GET', `/ricetrade/lots/${lotM.lot_id}/passport`);
    assert.equal(p.lot.quality_status, 'passed');
    assert.equal(p.lot.rice_type_th, 'ข้าวหอมมะลิ');
    assert.ok(p.tests.some((x) => x.inspector_role === 'inspector' && x.inspector_org === I.name && x.result === 'pass'));
    assert.equal(p.inspections.length, 1);
    assert.equal(p.inspections[0].calibration, 'สอบเทียบ 2026-11-01 โดย สมอ.');
    assert.equal(p.deliveries.length, 1);
    assert.equal(p.deliveries[0].third_party[0].result, 'RETEST_REQUIRED');
    assert.ok(p.events.some((e) => e.kind === 'quality'));
    assert.equal((await call(B.tok, 'GET', `/ricetrade/lots/${lotM.lot_id}/passport`)).deliveries.length, 1);
    await call(X.tok, 'GET', `/ricetrade/lots/${lotM.lot_id}/passport`, undefined, 404);
    assert.equal((await call(staffTok(W.member_id), 'GET', `/ricetrade/lots/${lotM.lot_id}/passport`)).lot.lot_id, lotM.lot_id);
  });
});
