/*
 * End-to-end: Rice Procurement SDS R2 (grant_rice_master_po_r2.sql) — real HTTP API + real PostgreSQL
 * ออกใบสั่งซื้อรายผู้ขายครบ → ใบสั่งซื้อหลัก (MPO) + v1 · เงื่อนไขที่ต่อรอง (R1) ไปอยู่ในรายการ · จองสต็อกถึงวันส่งมอบ + 7 วัน
 * ขอแก้ไข (อีกฝ่ายอนุมัติ) → ปรับการจองล็อต + ใบสั่งซื้อรายผู้ขาย + เวอร์ชันใหม่ · ลดต่ำกว่าที่ส่งแล้ว/แก้ราคาหลังออกใบแจ้งหนี้/ยกเลิกที่ส่งแล้ว ไม่ได้
 * ยกเลิกรายการ = ปล่อยจอง + ส่งมอบไม่ได้ · การจองหมดอายุ = ปล่อยคืนสต็อก · ขยายช่วงส่งมอบ = จองใหม่ · ผู้ขายเห็นเฉพาะรายการของตน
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
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('Rice Procurement R2: ใบสั่งซื้อหลัก · แก้ไขแบบมีเวอร์ชัน · การจองหมดอายุ', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `mp-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `mp-${port}`) },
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
      [id, type, `${name} ${tag}`, `Q${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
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
  const L = await org('Logistics', 'ขนส่งข้าว');
  const MP = require('../src/lib/riceMasterPo'); // eslint-disable-line global-require
  const lotBody = (onHand) => ({
    product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105', harvest_season: '2569/70',
    warehouse_name: 'โกดังหลัก', warehouse_address: '99 หมู่ 4 ต.เกษตรวิสัย', province: 'ร้อยเอ็ด', on_hand: onHand,
    moisture_percent: 14, quality: { broken: 4, whole: 60 }, asking_price: 15500,
  });
  const lotOf = async (o, id) => (await call(o.tok, 'GET', '/ricetrade/lots')).find((l) => l.lot_id === id);
  let reqId; let lotM; let lotC; let masterId; let aM; let aC; const offer = {};

  await t.test('เตรียม: ต่อรองเงื่อนไขคุณภาพ → ยืนยันผลจัดสรร → ผู้ขายยืนยันครบ = ใบสั่งซื้อหลัก v1', async () => {
    lotM = await call(M.tok, 'POST', '/ricetrade/lots', lotBody(1000), 201);
    lotC = await call(C.tok, 'POST', '/ricetrade/lots', lotBody(600), 201);
    const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', {
      name: 'โกดังส่งออก แหลมฉบัง', address: '7 ถ.สุขุมวิท ต.ทุ่งสุขลา อ.ศรีราชา', province: 'ชลบุรี',
      contact_name: 'คุณรับข้าว', contact_phone: '0811112222', max_vehicle: 'trailer', has_weighbridge: true,
    }, 201);
    reqId = (await call(B.tok, 'POST', '/ricetrade/requirements', {
      buyer_type: 'export', product_form: 'milled', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105',
      product_description: 'ข้าวหอมมะลิไทย 100% ชั้น 1', quantity: 1200, delivery_from: day(5), delivery_to: day(35),
      supplier_types: ['Mill', 'Cooperative'], contract_kind: 'spot', duration_minutes: 60, mill_confirm_hours: 24,
      receiving_point_id: pt.point_id, packaging: 'กระสอบ PP 50 กก.', payment_terms: 'ชำระภายใน 15 วันหลังรับของ',
    }, 201)).round_id;
    const ob = { price_basis: 'ex_mill', unit_price: 14800, max_qty: 800, origin_address: '99 หมู่ 4 ต.เกษตรวิสัย', origin_province: 'ร้อยเอ็ด' };
    offer.M = (await call(M.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...ob, lot_id: lotM.lot_id })).offer_id;
    offer.C = (await call(C.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { ...ob, price_basis: 'delivered', unit_price: 15300, max_qty: 400, lot_id: lotC.lot_id })).offer_id;
    await call(L.tok, 'PUT', `/ricetrade/offers/${offer.M}/transport-quote`, { price_per_unit: 400 });
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [reqId]);
    await call(B.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    const p = (await call(B.tok, 'POST', `/ricetrade/offers/${offer.M}/negotiation`, { kind: 'proposal', changes: { quality_terms: 'ข้าวหักไม่เกิน 4%', delivery_to: day(30) } }, 201)).entry_id;
    await call(M.tok, 'POST', `/ricetrade/negotiation/${p}/respond`, { action: 'accept' });
    await call(B.tok, 'POST', `/ricetrade/rounds/${reqId}/allocation/confirm`);
    aM = (await call(M.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === reqId).allocation_id;
    aC = (await call(C.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === reqId).allocation_id;
    assert.equal((await call(B.tok, 'GET', '/ricetrade/master-pos')).some((x) => x.round_id === reqId), false, 'ยังไม่ออกใบสั่งซื้อ = ยังไม่มีใบหลัก');
    await call(M.tok, 'POST', `/ricetrade/allocations/${aM}/decision`, { accept: true });
    await call(C.tok, 'POST', `/ricetrade/allocations/${aC}/decision`, { accept: true });
    const mine = (await call(B.tok, 'GET', '/ricetrade/master-pos')).find((x) => x.round_id === reqId);
    assert.ok(mine);
    assert.match(mine.master_no, /^MPO-\d{8}-[0-9A-F]{6}$/);
    assert.equal(mine.version, 1);
    assert.equal(mine.line_count, 2);
    assert.equal(Number(mine.ordered_qty), 1200);
    assert.equal(Number(mine.ordered_amount), 800 * 14800 + 400 * 15300);
    masterId = mine.master_id;
    // เรียกซ้ำ = ใบเดิม (ไม่สร้างซ้ำ)
    assert.equal((await MP.ensureMaster(db, reqId)).master_id, masterId);
  });

  await t.test('รายละเอียด: ผู้ซื้อเห็นทุกรายการ · เงื่อนไขที่ต่อรองอยู่ในรายการ · จองถึงวันส่ง + 7 · ผู้ขายเห็นเฉพาะของตน', async () => {
    const d = await call(B.tok, 'GET', `/ricetrade/master-pos/${masterId}`);
    assert.equal(d.my_side, 'buyer');
    assert.equal(d.lines.length, 2);
    const lM = d.lines.find((l) => l.allocation_id === aM);
    assert.equal(lM.terms.quality_terms, 'ข้าวหักไม่เกิน 4%');
    assert.equal(lM.terms.delivery_to, day(30));
    assert.equal(lM.terms.packaging, 'กระสอบ PP 50 กก.');
    assert.deepEqual(lM.reservation, { reserved_qty: 800, reserved_until: MP.reservedUntil(day(30)), released_at: null, expired: false });
    assert.equal(d.lines.find((l) => l.allocation_id === aC).terms.delivery_to, day(35));
    assert.deepEqual(d.versions.map((v) => v.version), [1]);
    assert.equal(d.totals.amount, 800 * 14800 + 400 * 15300);
    const po = (await db.query('SELECT p.needed_by_date FROM procurement.purchase_order p JOIN procurement.sourcing_allocation a ON a.po_id = p.po_id WHERE a.allocation_id = $1', [aM])).rows[0];
    assert.equal(MP.dateStr(po.needed_by_date), day(30));
    const dm = await call(M.tok, 'GET', `/ricetrade/master-pos/${masterId}`);
    assert.equal(dm.my_side, 'supplier');
    assert.deepEqual(dm.lines.map((l) => l.allocation_id), [aM]);
    assert.equal(dm.totals.own_only, true);
    assert.equal(dm.buyer_name, B.name);
    const v1 = await call(M.tok, 'GET', `/ricetrade/master-pos/${masterId}/versions/1`);
    assert.deepEqual(v1.snapshot.lines.map((l) => l.allocation_id), [aM], 'สำเนาเวอร์ชันก็เห็นเฉพาะรายการของตน');
    assert.equal((await call(B.tok, 'GET', `/ricetrade/master-pos/${masterId}/versions/1`)).snapshot.lines.length, 2);
    await call(L.tok, 'GET', `/ricetrade/master-pos/${masterId}`, undefined, 404);
    await call(M.tok, 'GET', `/ricetrade/master-pos/${masterId}/versions/9`, undefined, 404);
  });

  await t.test('ผู้ขายขอเพิ่มปริมาณ → ผู้ซื้ออนุมัติ = จองล็อตเพิ่ม · ใบสั่งซื้อรายผู้ขายเปลี่ยน · v2', async () => {
    assert.equal((await call(M.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aM, changes: { quantity: 900 }, reason: 'สั้น' }, 400)).error, 'reason_required');
    assert.equal((await call(M.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aC, changes: { quantity: 500 }, reason: 'ขอเพิ่มรายการคนอื่น' }, 404)).error, 'allocation_not_found');
    assert.equal((await call(M.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aM, changes: { quantity: 800 }, reason: 'ไม่มีอะไรเปลี่ยน' }, 400)).error, 'no_change');
    const am = await call(M.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aM, changes: { quantity: 900 }, reason: 'รับข้าวจากสมาชิกเพิ่ม ส่งได้อีก 100 ตัน' }, 201);
    assert.match(am.amendment_no, /^AMD-\d{8}-\d{5}$/);
    assert.equal((await call(M.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aM, changes: { quantity: 950 }, reason: 'ขอซ้ำอีกรอบหนึ่ง' }, 409)).error, 'amendment_already_pending');
    assert.equal((await call(M.tok, 'POST', `/ricetrade/po-amendments/${am.amendment_id}/respond`, { action: 'approve' }, 403)).error, 'cannot_respond_own_amendment');
    assert.equal((await call(B.tok, 'GET', '/ricetrade/master-pos')).find((x) => x.master_id === masterId).awaiting_me, 1);
    const ok = await call(B.tok, 'POST', `/ricetrade/po-amendments/${am.amendment_id}/respond`, { action: 'approve', note: 'ตกลง' });
    assert.deepEqual(ok, { status: 'approved', version: 2, master_status: 'active' });
    const lot = await lotOf(M, lotM.lot_id);
    assert.equal(Number(lot.reserved), 900);
    assert.equal(Number(lot.free_stock), 100);
    const po = (await db.query('SELECT p.quantity, p.total_amount FROM procurement.purchase_order p JOIN procurement.sourcing_allocation a ON a.po_id = p.po_id WHERE a.allocation_id = $1', [aM])).rows[0];
    assert.equal(Number(po.quantity), 900);
    assert.equal(Number(po.total_amount), 900 * 14800);
    const d = await call(B.tok, 'GET', `/ricetrade/master-pos/${masterId}`);
    assert.equal(d.version, 2);
    assert.match(d.versions[0].change_note, /ปริมาณ 800 → 900/);
    assert.equal(d.amendments[0].result_version, 2);
    assert.equal((await call(B.tok, 'GET', `/ricetrade/master-pos/${masterId}/versions/2`)).snapshot.totals.quantity, 1300);
    assert.equal((await call(B.tok, 'GET', `/ricetrade/master-pos/${masterId}/versions/1`)).snapshot.totals.quantity, 1200, 'เวอร์ชันเก่าไม่เปลี่ยน');
    // เกินสต็อกที่ขายได้ = อนุมัติไม่ได้
    const big = await call(M.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aM, changes: { quantity: 1100 }, reason: 'ขอส่งเพิ่มอีก 200 ตัน' }, 201);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/po-amendments/${big.amendment_id}/respond`, { action: 'approve' }, 409)).error, 'insufficient_free_stock');
    assert.equal((await call(B.tok, 'POST', `/ricetrade/po-amendments/${big.amendment_id}/respond`, { action: 'reject' }, 400)).error, 'reject_reason_required');
    await call(B.tok, 'POST', `/ricetrade/po-amendments/${big.amendment_id}/respond`, { action: 'reject', note: 'สต็อกไม่พอ' });
  });

  await t.test('ผู้ซื้อขอลดราคา + ขยายช่วงส่งมอบ → ผู้ขายอนุมัติ = v3 · ส่งแล้วลดต่ำกว่าที่ส่งไม่ได้ · ออกใบแจ้งหนี้แล้วแก้ราคาไม่ได้', async () => {
    const am = await call(B.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aM, changes: { unit_price: 14700, delivery_to: day(40) }, reason: 'ราคาตลาดลด ขยายเวลาให้' }, 201);
    assert.equal((await call(M.tok, 'POST', `/ricetrade/po-amendments/${am.amendment_id}/withdraw`, {}, 403)).error, 'only_proposer_can_withdraw');
    await call(M.tok, 'POST', `/ricetrade/po-amendments/${am.amendment_id}/respond`, { action: 'approve' });
    const l = (await call(M.tok, 'GET', `/ricetrade/master-pos/${masterId}`)).lines[0];
    assert.equal(l.unit_price, 14700);
    assert.equal(l.terms.delivery_to, day(40));
    assert.equal(l.reservation.reserved_until, MP.reservedUntil(day(40)));
    assert.equal(Number(l.landed_per_unit), 15100);
    const dl = await call(M.tok, 'POST', `/ricetrade/allocations/${aM}/deliveries`, { delivered_on: day(0), quantity: 300 }, 201);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aM, changes: { quantity: 200 }, reason: 'ลดปริมาณลงเหลือ 200' }, 409)).error, 'quantity_below_shipped');
    assert.equal((await call(B.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aM, kind: 'cancel', reason: 'ยกเลิกรายการนี้ทั้งหมด' }, 409)).error, 'cannot_cancel_shipped');
    const lot = await lotOf(M, lotM.lot_id);
    assert.equal(Number(lot.reserved), 600, 'ส่งแล้ว 300 ตัดจากยอดจอง');
    await call(B.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/decision`, { confirm: true, received_by: 'คุณคลัง' });
    await call(M.tok, 'POST', '/ricetrade/invoices', { allocation_id: aM, kind: 'rice', due_date: day(15), pay_to_account: 'กสิกรไทย 123-4-56789-0' }, 201);
    assert.equal((await call(B.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aM, changes: { unit_price: 14600 }, reason: 'ขอลดราคาเพิ่มอีก' }, 409)).error, 'price_locked_invoiced');
  });

  await t.test('ยกเลิกรายการที่ยังไม่ส่ง = ปล่อยจองคืน · ส่งมอบไม่ได้ · ใบหลักไม่นับรายการที่ยกเลิก', async () => {
    const am = await call(B.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aC, kind: 'cancel', reason: 'ได้ข้าวจากโรงสีครบแล้ว ขอยกเลิกส่วนของสหกรณ์' }, 201);
    const ok = await call(C.tok, 'POST', `/ricetrade/po-amendments/${am.amendment_id}/respond`, { action: 'approve', note: 'ยินยอม' });
    assert.equal(ok.version, 4);
    assert.equal(Number((await lotOf(C, lotC.lot_id)).reserved), 0);
    assert.equal((await call(C.tok, 'POST', `/ricetrade/allocations/${aC}/deliveries`, { delivered_on: day(0), quantity: 10 }, 409)).error, 'po_cancelled');
    assert.equal((await call(C.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aC, changes: { quantity: 100 }, reason: 'ขอกลับมาส่งอีกครั้ง' }, 409)).error, 'po_cancelled');
    const d = await call(B.tok, 'GET', `/ricetrade/master-pos/${masterId}`);
    assert.equal(d.totals.suppliers, 1);
    assert.equal(d.totals.quantity, 900);
    assert.equal(d.status, 'active');
    assert.equal(d.lines.find((l) => l.allocation_id === aC).po_status, 'cancelled');
  });

  await t.test('การจองหมดอายุ = ปล่อยคืนสต็อก · ขยายช่วงส่งมอบ = จองใหม่ · ประวัติแก้ไม่ได้', async () => {
    await db.query('UPDATE procurement.sourcing_allocation SET reserved_until = $2 WHERE allocation_id = $1', [aM, day(-1)]);
    assert.equal(await MP.expireReservations(db, { allocationIds: [aM] }), 1);
    assert.equal(Number((await lotOf(M, lotM.lot_id)).reserved), 0);
    const mv = await call(M.tok, 'GET', `/ricetrade/lots/${lotM.lot_id}/movements`);
    assert.match(mv[0].reason, /การจองหมดอายุ/);
    const l = (await call(M.tok, 'GET', `/ricetrade/master-pos/${masterId}`)).lines[0];
    assert.equal(l.reservation.expired, true);
    assert.equal(l.reservation.reserved_qty, 0);
    // ยังส่งได้ (ใช้สต็อกขายได้) · ขยายช่วงส่งมอบ = จองส่วนที่เหลือใหม่
    const am = await call(M.tok, 'POST', `/ricetrade/master-pos/${masterId}/amendments`, { allocation_id: aM, changes: { delivery_to: day(50) }, reason: 'ขอขยายเวลาส่งมอบ รอรถ' }, 201);
    await call(B.tok, 'POST', `/ricetrade/po-amendments/${am.amendment_id}/respond`, { action: 'approve' });
    const l2 = (await call(M.tok, 'GET', `/ricetrade/master-pos/${masterId}`)).lines[0];
    assert.deepEqual(l2.reservation, { reserved_qty: 600, reserved_until: MP.reservedUntil(day(50)), released_at: null, expired: false });
    assert.equal(Number((await lotOf(M, lotM.lot_id)).reserved), 600);
    for (const sql of ["UPDATE procurement.master_po_version SET change_note = 'แก้' WHERE master_id = $1",
      'DELETE FROM procurement.master_po_version WHERE master_id = $1',
      "UPDATE procurement.po_amendment SET reason = 'แก้เหตุผล' WHERE master_id = $1",
      "UPDATE procurement.master_po SET master_no = 'X' WHERE master_id = $1"]) {
      await db.query('BEGIN');
      try {
        await db.query('SET LOCAL ROLE agrolink_app');
        await assert.rejects(db.query(sql, [masterId]), /permission denied/);
      } finally { await db.query('ROLLBACK'); }
    }
  });
});
