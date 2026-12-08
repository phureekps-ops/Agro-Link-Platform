/*
 * End-to-end: ระบบรวบรวมข้าว ระยะ 1 (grant_rice_procurement.sql) — real HTTP API + real PostgreSQL
 * ผู้ซื้อในประเทศเปิดความต้องการเอง (ไม่ผ่านหยง, สัญญาต่อเนื่อง 2 งวด) → เชิญโรงสี + สหกรณ์ (ไม่เชิญผู้รวบรวม)
 * → ผู้ขายเสนอจากสต็อกรายล็อต (ห้ามเกิน Free Stock, ชนิดข้าวต้องตรง, ล็อตไม่ผ่านคุณภาพเสนอไม่ได้)
 * → จัดสรรด้วยคะแนนจับคู่ → ผู้ขายยืนยัน = จองสต็อกแบบ atomic → ใบสั่งซื้อ → ส่งมอบบางส่วน / โต้แย้ง / ยืนยันรับ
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

test('ระบบรวบรวมข้าว ระยะ 1: ผู้ซื้อเปิดเอง · สต็อกรายล็อต · คะแนนจับคู่ · ส่งมอบบางส่วน', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `rp-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `rp-${port}`) },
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
      [id, type, `${name} ${tag}`, `P${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    if (type === 'Logistics') {
      await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `V${id.slice(0, 12)}`]);
      await db.query('SELECT partner.activate_vendor($1)', [id]);
    }
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const D = await org('Buyer', 'โรงงานข้าวถุง');
  const M = await org('Mill', 'โรงสีหอมมะลิ');
  const C = await org('Cooperative', 'สหกรณ์การเกษตร');
  const R = await org('RiceCollector', 'ลานรับซื้อข้าว');
  const L = await org('Logistics', 'ขนส่งข้าวสาร');

  const lotBody = (onHand, extra = {}) => ({
    product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105', harvest_season: '2569/70',
    warehouse_name: 'โกดังหลัก', warehouse_address: '99 หมู่ 4 ต.เกษตรวิสัย', province: 'ร้อยเอ็ด', on_hand: onHand,
    moisture_percent: 14, quality: { broken: 4, whole: 60 }, asking_price: 15500, ...extra,
  });
  let lotM; let lotC; let lotCFail; let lotR; let pointId; let reqId; const offer = {};

  await t.test('ผู้ขายลงสต็อกรายล็อต: เลขล็อต AGL-RICE · Free Stock · ประวัติการเคลื่อนไหว · ทีมงานตรวจล็อต', async () => {
    assert.equal((await call(D.tok, 'GET', '/ricetrade/lots', undefined, 403)).error, 'not_supplier');
    assert.equal((await call(M.tok, 'POST', '/ricetrade/lots', lotBody(0), 400)).error, 'invalid_on_hand');
    assert.equal((await call(M.tok, 'POST', '/ricetrade/lots', { ...lotBody(10), rice_type: 'jasmine' }, 400)).error, 'invalid_rice_type');
    lotM = await call(M.tok, 'POST', '/ricetrade/lots', lotBody(1000), 201);
    assert.match(lotM.lot_no, /^AGL-RICE-\d{4}-\d{6}$/);
    assert.equal(Number(lotM.free_stock), 1000);
    assert.equal(lotM.verification, 'self_declared');
    lotC = await call(C.tok, 'POST', '/ricetrade/lots', lotBody(600), 201);
    lotCFail = await call(C.tok, 'POST', '/ricetrade/lots', lotBody(300), 201);
    lotR = await call(R.tok, 'POST', '/ricetrade/lots', lotBody(500, { product_form: 'paddy' }), 201);
    const me = await call(C.tok, 'GET', '/ricetrade/me');
    assert.deepEqual(me.supplier_types, ['Cooperative']);
    assert.equal(me.roles.supplier, true);
    // ทีมงานตรวจ: ล็อตโรงสีผ่าน · ล็อตที่สองของสหกรณ์ไม่ผ่าน
    assert.equal((await call(ADMIN, 'PUT', `/admin/rice-lots/${lotM.lot_id}/verification`, { verification: 'verified', quality_status: 'passed' }, 400)).error, 'note_required');
    await call(ADMIN, 'PUT', `/admin/rice-lots/${lotM.lot_id}/verification`, { verification: 'verified', quality_status: 'passed', note: 'สุ่มตัวอย่างที่โกดัง ผลแล็บผ่าน' });
    await call(ADMIN, 'PUT', `/admin/rice-lots/${lotCFail.lot_id}/verification`, { verification: 'verified', quality_status: 'failed', note: 'ข้าวหักเกินเกณฑ์' });
    assert.ok((await call(ADMIN, 'GET', '/admin/rice-lots?verification=verified')).some((l) => l.lot_id === lotM.lot_id));
    assert.equal((await call(M.tok, 'PUT', `/ricetrade/lots/${lotM.lot_id}`, { quality: { broken: 1 } }, 409)).error, 'lot_verified_quality_locked');
    const up = await call(M.tok, 'PUT', `/ricetrade/lots/${lotM.lot_id}`, { asking_price: 15400 });
    assert.equal(Number(up.asking_price), 15400);
    // ระงับ/ปลดระงับ และปรับยอดต้องมีเหตุผล
    assert.equal((await call(M.tok, 'POST', `/ricetrade/lots/${lotM.lot_id}/adjust`, { qty: 10 }, 400)).error, 'reason_required');
    const bl = await call(M.tok, 'POST', `/ricetrade/lots/${lotM.lot_id}/block`, { qty: 100, reason: 'รออบลดความชื้น' });
    assert.equal(Number(bl.free_stock), 900);
    assert.equal((await call(M.tok, 'POST', `/ricetrade/lots/${lotM.lot_id}/block`, { qty: 950, reason: 'เกิน' }, 409)).error, 'insufficient_free_stock');
    await call(M.tok, 'POST', `/ricetrade/lots/${lotM.lot_id}/unblock`, { qty: 100 });
    await call(C.tok, 'POST', `/ricetrade/lots/${lotM.lot_id}/block`, { qty: 1, reason: 'ไม่ใช่ของตน' }, 404);
    const mv = await call(M.tok, 'GET', `/ricetrade/lots/${lotM.lot_id}/movements`);
    assert.deepEqual(mv.map((x) => x.kind).reverse(), ['open', 'verify', 'block', 'unblock']);
  });

  await t.test('ผู้ซื้อในประเทศเปิดความต้องการเอง: สัญญาต่อเนื่องต้องมีงวด · เชิญเฉพาะโรงสี+สหกรณ์', async () => {
    const pt = await call(D.tok, 'POST', '/ricetrade/receiving-points', {
      name: 'โรงงานบรรจุข้าวถุง บางนา', address: '12 ถ.บางนา-ตราด แขวงบางนา เขตบางนา', province: 'กรุงเทพมหานคร',
      contact_name: 'คุณรับของ', contact_phone: '0811112222', max_vehicle: 'trailer', has_weighbridge: true,
    }, 201);
    pointId = pt.point_id;
    const body = {
      buyer_type: 'domestic', product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105',
      product_description: 'ข้าวหอมมะลิ 100% สำหรับบรรจุถุง 5 กก.', quantity: 1000, delivery_from: day(5), delivery_to: day(60),
      target_price: 15000, supplier_types: ['Mill', 'Cooperative'], contract_kind: 'standing', duration_minutes: 60,
      mill_confirm_hours: 24, receiving_point_id: pointId, payment_terms: 'ชำระภายใน 15 วันหลังรับของ',
      schedule: [{ due_date: day(20), quantity: 500 }, { due_date: day(50), quantity: 500 }],
    };
    assert.equal((await call(D.tok, 'POST', '/ricetrade/requirements', { ...body, schedule: [body.schedule[0]] }, 400)).error, 'standing_order_needs_schedule');
    assert.equal((await call(D.tok, 'POST', '/ricetrade/requirements', { ...body, schedule: [{ due_date: day(20), quantity: 600 }, { due_date: day(50), quantity: 500 }] }, 400)).error, 'schedule_exceeds_quantity');
    assert.equal((await call(D.tok, 'POST', '/ricetrade/requirements', { ...body, supplier_types: ['Bank'] }, 400)).error, 'invalid_supplier_types');
    assert.equal((await call(M.tok, 'POST', '/ricetrade/requirements', body, 403)).error, 'not_exporter');
    const r = await call(D.tok, 'POST', '/ricetrade/requirements', body, 201);
    assert.match(r.round_no, /^RQ-\d{8}-/);
    assert.equal(r.status, 'open');
    reqId = r.round_id;
    const v = await call(D.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    assert.equal(v.my_role, 'exporter');
    assert.equal(v.broker_org_id, null);
    assert.equal(v.opened_by, 'buyer');
    assert.equal(v.allocation_method, 'score');
    assert.equal(v.schedule.length, 2);
    assert.equal(Number(v.target_price), 15000);
    assert.ok((await call(D.tok, 'GET', '/ricetrade/rounds/mine')).some((x) => x.round_id === reqId));
  });

  await t.test('ผู้ขาย: ผู้รวบรวมไม่ได้รับเชิญ · ห้ามเสนอเกิน Free Stock · ชนิดข้าวต้องตรง · ล็อตไม่ผ่านคุณภาพเสนอไม่ได้', async () => {
    assert.equal((await call(R.tok, 'GET', '/ricetrade/market')).some((x) => x.round_id === reqId), false);
    const offerBody = { price_basis: 'ex_mill', unit_price: 14800, max_qty: 800, origin_address: '99 หมู่ 4 ต.เกษตรวิสัย', origin_province: 'ร้อยเอ็ด' };
    assert.equal((await call(R.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...offerBody, lot_id: lotR.lot_id }, 403)).error, 'supplier_type_not_invited');
    const mk = (await call(C.tok, 'GET', '/ricetrade/market')).find((x) => x.round_id === reqId);
    assert.ok(mk);
    assert.equal(mk.target_price, undefined, 'ผู้ขายไม่เห็นราคาเป้าหมาย');
    assert.equal(mk.exporter_name, null);
    assert.equal((await call(C.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...offerBody, price_basis: 'delivered', unit_price: 15300, max_qty: 700, lot_id: lotC.lot_id }, 409)).error, 'offer_exceeds_free_stock');
    assert.equal((await call(C.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...offerBody, max_qty: 200, lot_id: lotCFail.lot_id }, 409)).error, 'lot_quality_failed');
    assert.equal((await call(C.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...offerBody, lot_id: lotM.lot_id }, 400)).error, 'lot_not_found', 'ล็อตของคนอื่น');
    offer.C = (await call(C.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...offerBody, price_basis: 'delivered', unit_price: 15300, max_qty: 600, lot_id: lotC.lot_id })).offer_id;
    offer.M = (await call(M.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...offerBody, lot_id: lotM.lot_id })).offer_id;
    const sv = await call(M.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    assert.equal(sv.my_role, 'mill');
    assert.equal(sv.offer_as, 'Mill');
    assert.equal(sv.target_price, undefined);
    await call(L.tok, 'PUT', `/ricetrade/offers/${offer.M}/transport-quote`, { price_per_unit: 400 });
  });

  await t.test('ปิดรับ → จัดสรรด้วยคะแนนจับคู่ (คุณภาพตรวจแล้ว + ต้นทุนถึงโรงงานต่ำ = อันดับแรก)', async () => {
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [reqId]);
    const v = await call(D.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    assert.equal(v.status, 'allocating');
    const lines = v.allocations;
    assert.equal(lines.length, 2);
    const [first, second] = lines.slice().sort((a, b) => Number(b.score) - Number(a.score));
    assert.equal(first.offer_id, offer.M);
    assert.equal(Number(first.quantity), 800);
    assert.equal(Number(first.score), 92.5); // Q100 P100 D100 A80 R70
    assert.deepEqual(first.score_detail, { Q: 100, P: 100, D: 100, A: 80, R: 70 });
    assert.equal(second.offer_id, offer.C);
    assert.equal(Number(second.quantity), 200);
    assert.equal(second.supplier_type, 'Cooperative');
    assert.equal(first.lot_verification, 'verified');
    await call(D.tok, 'POST', `/ricetrade/rounds/${reqId}/allocation/confirm`);
  });

  await t.test('ผู้ขายยืนยัน = จองสต็อก atomic: Free Stock ไม่พอยืนยันไม่ได้ · ครบแล้วออกใบสั่งซื้อ', async () => {
    const mine = await call(C.tok, 'GET', '/ricetrade/allocations/mine');
    const aC = mine.find((a) => a.round_id === reqId);
    // สหกรณ์ขายข้าวล็อตนี้ไปที่อื่นจนเหลือ 100 → ยืนยัน 200 ไม่ได้
    await call(C.tok, 'POST', `/ricetrade/lots/${lotC.lot_id}/adjust`, { qty: -500, reason: 'ขายหน้าลานไปแล้ว' });
    const bad = await call(C.tok, 'POST', `/ricetrade/allocations/${aC.allocation_id}/decision`, { accept: true }, 409);
    assert.equal(bad.error, 'insufficient_free_stock');
    assert.equal(Number(bad.free_stock), 100);
    await call(C.tok, 'POST', `/ricetrade/lots/${lotC.lot_id}/adjust`, { qty: 200, reason: 'รับข้าวเพิ่มจากสมาชิก' });
    await call(C.tok, 'POST', `/ricetrade/allocations/${aC.allocation_id}/decision`, { accept: true });
    const lc = (await call(C.tok, 'GET', '/ricetrade/lots')).find((l) => l.lot_id === lotC.lot_id);
    assert.equal(Number(lc.reserved), 200);
    assert.equal(Number(lc.free_stock), 100);
    assert.equal((await call(C.tok, 'POST', `/ricetrade/lots/${lotC.lot_id}/adjust`, { qty: -150, reason: 'ลดเกินที่จองไว้' }, 409)).error, 'insufficient_free_stock');
    const aM = (await call(M.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === reqId);
    const done = await call(M.tok, 'POST', `/ricetrade/allocations/${aM.allocation_id}/decision`, { accept: true });
    assert.equal(done.round.completed, true);
    const v = await call(D.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    assert.equal(v.status, 'completed');
    assert.ok(v.allocations.every((a) => a.state === 'accepted' && /^PO-/.test(a.po_number)));
    assert.equal((await call(M.tok, 'POST', `/ricetrade/lots/${lotM.lot_id}/close`, {}, 409)).error, 'lot_has_reservations');
  });

  await t.test('ส่งมอบรายเที่ยว: ส่งบางส่วน · ไม่เกินใบสั่งซื้อ · ผู้ซื้อโต้แย้ง/ยืนยัน · ตัดสต็อกจากล็อต', async () => {
    const aM = (await call(M.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === reqId);
    const rec = (body, expect = 201) => call(M.tok, 'POST', `/ricetrade/allocations/${aM.allocation_id}/deliveries`, body, expect);
    assert.equal((await rec({ delivered_on: day(1), quantity: 10 }, 400)).error, 'invalid_delivered_on');
    const d1 = await rec({ delivered_on: day(0), quantity: 300, ticket_ref: 'WB-0001', vehicle_plate: '70-1234 ร้อยเอ็ด' });
    assert.equal(d1.remaining, 500);
    assert.equal((await rec({ delivered_on: day(0), quantity: 600 }, 409)).error, 'delivery_exceeds_order');
    let lm = (await call(M.tok, 'GET', '/ricetrade/lots')).find((l) => l.lot_id === lotM.lot_id);
    assert.equal(Number(lm.on_hand), 700);
    assert.equal(Number(lm.reserved), 500);
    // ผู้ซื้อโต้แย้งเที่ยวแรก → ยอดนี้ไม่นับ ส่งใหม่ได้
    await call(M.tok, 'POST', `/ricetrade/deliveries/${d1.delivery_id}/decision`, { confirm: true }, 403);
    assert.equal((await call(D.tok, 'POST', `/ricetrade/deliveries/${d1.delivery_id}/decision`, { confirm: false }, 400)).error, 'reason_required');
    await call(D.tok, 'POST', `/ricetrade/deliveries/${d1.delivery_id}/decision`, { confirm: false, note: 'น้ำหนักปลายทางขาด 2 ตัน รอตรวจใบชั่ง' });
    assert.equal((await call(D.tok, 'POST', `/ricetrade/deliveries/${d1.delivery_id}/decision`, { confirm: true, received_by: 'คุณรับของ' }, 409)).error, 'delivery_already_decided');
    const d2 = await rec({ delivered_on: day(0), quantity: 300, ticket_ref: 'WB-0002' });
    assert.equal(d2.remaining, 500);
    await call(D.tok, 'POST', `/ricetrade/deliveries/${d2.delivery_id}/decision`, { confirm: true, received_by: 'คุณรับของ' });
    const v = await call(D.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    assert.equal(v.deliveries.length, 2);
    const am = v.allocations.find((a) => a.allocation_id === aM.allocation_id);
    assert.equal(Number(am.delivered_confirmed), 300);
    assert.equal(Number(am.delivered_pending), 0);
    lm = (await call(M.tok, 'GET', '/ricetrade/lots')).find((l) => l.lot_id === lotM.lot_id);
    assert.equal(Number(lm.on_hand), 400);
    assert.equal(Number(lm.reserved), 200);
    const mineM = (await call(M.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.allocation_id === aM.allocation_id);
    assert.equal(Number(mineM.delivered_confirmed), 300);
    const rounds = await call(ADMIN, 'GET', '/admin/rice-rounds');
    const ar = rounds.find((x) => x.round_id === reqId);
    assert.equal(ar.broker_name, null);
    assert.equal(ar.buyer_type, 'domestic');
    assert.equal(Number(ar.delivered_qty), 300);
    const mv = await call(M.tok, 'GET', `/ricetrade/lots/${lotM.lot_id}/movements`);
    assert.deepEqual(mv.slice(0, 3).map((x) => x.kind), ['ship', 'ship', 'reserve']);
  });
});
