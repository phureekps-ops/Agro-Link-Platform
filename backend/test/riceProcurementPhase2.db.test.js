/*
 * End-to-end: ระบบรวบรวมข้าว ระยะ 2 (grant_rice_procurement_phase2.sql) — real HTTP API + real PostgreSQL
 * จุดรวบรวม (ความจุ) → รวมล็อตข้าวเปลือก → สีเป็นข้าวสาร (สายล็อต + อัตราสูญเสีย) → ผลตรวจ 2 ระดับ (ผู้ขาย / ผู้ตรวจ AgroLink)
 * → ขาย → ส่งมอบพร้อมภาพ → ใบชั่งต้นทาง/ปลายทางต่างเกินเกณฑ์ = ติดธง → ทีมงานตรวจ → e-POD (ผู้รับ + ภาพ) → ผู้ซื้อตรวจรับคุณภาพ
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

test('ระบบรวบรวมข้าว ระยะ 2: จุดรวบรวม · รวม/สีล็อต · ผลตรวจ 2 ระดับ · ใบชั่ง · e-POD', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();

  const JWT_SECRET = `r2-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `r2-${port}`) },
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
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40')`,
      [id, type, `${name} ${tag}`, `Q${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const upload = async (o, name) => (await call(o.tok, 'POST', '/storage/upload', {
    purpose: 'rice_evidence', filename: `${name}.png`, content_type: 'image/png', file_base64: PNG, uploaded_by: 'test',
  }, 201)).file_id;
  const B = await org('Buyer', 'ผู้ซื้อข้าวสาร');
  const C = await org('Cooperative', 'สหกรณ์รวบรวมข้าว');
  const M = await org('Mill', 'โรงสีอื่น');
  const lot = (onHand, extra = {}) => ({
    product_form: 'paddy', rice_type: 'hom_mali', variety: 'ขาวดอกมะลิ 105', warehouse_name: 'ลานรับซื้อสหกรณ์', warehouse_address: '10 หมู่ 2 ต.เกษตรวิสัย',
    province: 'ร้อยเอ็ด', on_hand: onHand, moisture_percent: 15, ...extra,
  });
  let center; let lotA; let lotB; let merged; let milled; let reqId; let alloc; let dl; let loadingPhoto;

  await t.test('จุดรวบรวม: ความจุ · สต็อกปัจจุบัน · พื้นที่ว่าง · เกินความจุไม่ได้', async () => {
    assert.equal((await call(C.tok, 'POST', '/ricetrade/centers', { name: 'จุดรับซื้อ', kind: 'shop', address: '10 หมู่ 2 ต.เกษตรวิสัย', province: 'ร้อยเอ็ด', capacity_tons: 1000 }, 400)).error, 'invalid_center_kind');
    center = await call(C.tok, 'POST', '/ricetrade/centers', {
      name: 'จุดรับซื้อข้าวเปลือกสหกรณ์', kind: 'coop_point', address: '10 หมู่ 2 ต.เกษตรวิสัย', province: 'ร้อยเอ็ด', capacity_tons: 1000,
      has_weighbridge: true, has_dryer: true, cross_docking: true, open_time: '07:00', close_time: '18:00',
    }, 201);
    assert.equal(Number(center.free_tons), 1000);
    lotA = await call(C.tok, 'POST', '/ricetrade/lots', { ...lot(600), center_id: center.center_id }, 201);
    assert.equal((await call(C.tok, 'POST', '/ricetrade/lots', { ...lot(500), center_id: center.center_id }, 409)).error, 'center_over_capacity');
    lotB = await call(C.tok, 'POST', '/ricetrade/lots', { ...lot(300), center_id: center.center_id }, 201);
    const cs = (await call(C.tok, 'GET', '/ricetrade/centers')).find((x) => x.center_id === center.center_id);
    assert.equal(Number(cs.stock_tons), 900);
    assert.equal(Number(cs.free_tons), 100);
    assert.equal(cs.lot_count, 2);
    assert.equal((await call(C.tok, 'PUT', `/ricetrade/centers/${center.center_id}`, { ...cs, capacity_tons: 800 }, 409)).error, 'capacity_below_stock');
    assert.equal((await call(C.tok, 'POST', `/ricetrade/centers/${center.center_id}/deactivate`, {}, 409)).error, 'center_has_stock');
    await call(M.tok, 'POST', '/ricetrade/lots', { ...lot(10), center_id: center.center_id }, 400);
  });

  await t.test('รวมล็อต → สีเป็นข้าวสาร: ล็อตใหม่จำล็อตต้นทาง · อัตราสูญเสีย · ต่างชนิดต้องบันทึกเป็นการผสม', async () => {
    const lotW = await call(C.tok, 'POST', '/ricetrade/lots', lot(50, { rice_type: 'white', variety: null }), 201);
    const proc = { process: 'merge', place: 'ลานรับซื้อสหกรณ์', responsible: 'นายรวม ล็อต', warehouse_name: 'ลานรับซื้อสหกรณ์', warehouse_address: '10 หมู่ 2 ต.เกษตรวิสัย', province: 'ร้อยเอ็ด' };
    assert.equal((await call(C.tok, 'POST', '/ricetrade/lots/process', { ...proc, sources: [{ lot_id: lotA.lot_id, qty: 10 }, { lot_id: lotW.lot_id, qty: 10 }], output_qty: 20 }, 409)).error, 'mixed_lots_need_blend');
    assert.equal((await call(C.tok, 'POST', '/ricetrade/lots/process', { ...proc, sources: [{ lot_id: lotA.lot_id, qty: 700 }], output_qty: 700 }, 409)).error, 'insufficient_free_stock');
    assert.equal((await call(C.tok, 'POST', '/ricetrade/lots/process', { ...proc, sources: [{ lot_id: lotA.lot_id, qty: 10 }], output_qty: 11 }, 400)).error, 'invalid_output_qty');
    merged = await call(C.tok, 'POST', '/ricetrade/lots/process', { ...proc, sources: [{ lot_id: lotA.lot_id, qty: 200 }, { lot_id: lotB.lot_id, qty: 100 }], output_qty: 300, rice_type: 'hom_mali' }, 201);
    assert.equal(merged.origin_kind, 'merge');
    assert.equal(merged.product_form, 'paddy');
    assert.equal(Number(merged.loss_percent), 0);
    const a = (await call(C.tok, 'GET', '/ricetrade/lots')).find((l) => l.lot_id === lotA.lot_id);
    assert.equal(Number(a.on_hand), 400);
    assert.equal((await call(C.tok, 'POST', '/ricetrade/lots/process', { ...proc, process: 'mill', sources: [{ lot_id: lotW.lot_id, qty: 10 }, { lot_id: merged.lot_id, qty: 10 }], output_qty: 12 }, 409)).error, 'mixed_lots_need_blend');
    milled = await call(C.tok, 'POST', '/ricetrade/lots/process', {
      ...proc, process: 'mill', place: 'โรงสีสหกรณ์', responsible: 'นายสี ข้าว', sources: [{ lot_id: merged.lot_id, qty: 300 }], output_qty: 195,
      warehouse_name: 'คลังข้าวสารสหกรณ์', moisture_percent: 13.8, quality: { broken: 6 },
    }, 201);
    assert.equal(milled.product_form, 'milled');
    assert.equal(milled.rice_type, 'hom_mali');
    assert.equal(Number(milled.loss_percent), 35);
    assert.equal(milled.quality_status, 'pending');
    const tr = await call(C.tok, 'GET', `/ricetrade/lots/${milled.lot_id}/trace`);
    assert.deepEqual(tr.sources.map((x) => [x.depth, x.lot_no]), [[1, merged.lot_no], [2, lotA.lot_no], [2, lotB.lot_no]].sort((p, q) => p[0] - q[0] || p[1].localeCompare(q[1])));
    assert.deepEqual(tr.processes.map((x) => x.process).sort(), ['merge', 'mill']);
    const trA = await call(C.tok, 'GET', `/ricetrade/lots/${lotA.lot_id}/trace`);
    assert.deepEqual(trA.products.map((x) => x.lot_no), [merged.lot_no, milled.lot_no]);
    await call(B.tok, 'GET', `/ricetrade/lots/${milled.lot_id}/trace`, undefined, 404);
  });

  await t.test('ผลตรวจ 2 ระดับ: ผู้ขายตรวจเอง (ไม่เปลี่ยนสถานะ) · ผู้ตรวจ AgroLink ไม่ผ่าน = ขายไม่ได้ · ผ่าน = ตรวจแล้ว', async () => {
    const ph = await upload(C, 'sample');
    assert.equal((await call(C.tok, 'POST', `/ricetrade/lots/${milled.lot_id}/quality-tests`, { level: 'milled', result: 'pass', inspector_name: 'เจ้าหน้าที่สหกรณ์', parameters: { shrunken: 2 } }, 400)).error, 'invalid_parameter');
    assert.equal((await call(C.tok, 'POST', `/ricetrade/lots/${milled.lot_id}/quality-tests`, { level: 'paddy', result: 'pass', inspector_name: 'เจ้าหน้าที่สหกรณ์', parameters: { moisture: 14 } }, 409)).error, 'level_mismatch_lot');
    await call(C.tok, 'POST', `/ricetrade/lots/${milled.lot_id}/quality-tests`, {
      level: 'milled', result: 'pass', inspector_name: 'เจ้าหน้าที่สหกรณ์', instrument: 'เครื่องวัดความชื้น Kett PM-450',
      parameters: { moisture: 13.8, broken: 6, whole: 58 }, photo_file_ids: [ph],
    }, 201);
    assert.equal((await call(C.tok, 'GET', '/ricetrade/lots')).find((l) => l.lot_id === milled.lot_id).verification, 'self_declared');
    await call(ADMIN, 'POST', `/admin/rice-lots/${milled.lot_id}/quality-tests`, { level: 'milled', result: 'fail', inspector_name: 'ผู้ตรวจ AgroLink', parameters: { broken: 12 } }, 201);
    let l = (await call(C.tok, 'GET', '/ricetrade/lots')).find((x) => x.lot_id === milled.lot_id);
    assert.equal(l.quality_status, 'failed');
    assert.equal(l.verification, 'verified');
    await call(ADMIN, 'POST', `/admin/rice-lots/${milled.lot_id}/quality-tests`, { level: 'milled', result: 'pass', inspector_name: 'ผู้ตรวจ AgroLink', lab_name: 'ห้องแล็บกลาง', parameters: { broken: 5, moisture: 13.5 } }, 201);
    l = (await call(C.tok, 'GET', '/ricetrade/lots')).find((x) => x.lot_id === milled.lot_id);
    assert.equal(l.quality_status, 'passed');
    assert.equal(Number(l.moisture_percent), 13.5);
    const tr = await call(C.tok, 'GET', `/ricetrade/lots/${milled.lot_id}/trace`);
    assert.equal(tr.tests.length, 3);
    assert.equal(tr.tests.find((x) => x.inspector_role === 'supplier').files.length, 1);
  });

  await t.test('ขายข้าวสารจากล็อตที่สีแล้ว → ใบสั่งซื้อ', async () => {
    const pt = await call(B.tok, 'POST', '/ricetrade/receiving-points', { name: 'คลังผู้ซื้อ', address: '1 ถ.พระราม 2 แขวงแสมดำ เขตบางขุนเทียน', province: 'กรุงเทพมหานคร', contact_name: 'คุณคลัง', contact_phone: '0812223333', max_vehicle: 'trailer' }, 201);
    assert.equal((await call(B.tok, 'POST', '/ricetrade/requirements', { buyer_type: 'domestic', product_form: 'milled', rice_type: 'hom_mali', product_description: 'ข้าวหอมมะลิ', quantity: 150, delivery_from: day(1), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pt.point_id, supplier_types: ['Cooperative'], weight_tolerance_percent: 20 }, 400)).error, 'invalid_weight_tolerance');
    reqId = (await call(B.tok, 'POST', '/ricetrade/requirements', {
      buyer_type: 'domestic', product_form: 'milled', rice_type: 'hom_mali', product_description: 'ข้าวหอมมะลิ 100%', quantity: 150,
      delivery_from: day(1), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pt.point_id, supplier_types: ['Cooperative'],
      weight_tolerance_percent: 0.5,
    }, 201)).round_id;
    await call(C.tok, 'PUT', `/ricetrade/rounds/${reqId}/offer`, { price_basis: 'delivered', unit_price: 15000, max_qty: 150, origin_address: '10 หมู่ 2 ต.เกษตรวิสัย', origin_province: 'ร้อยเอ็ด', lot_id: milled.lot_id });
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [reqId]);
    await call(B.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    await call(B.tok, 'POST', `/ricetrade/rounds/${reqId}/allocation/confirm`);
    alloc = (await call(C.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === reqId);
    await call(C.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/decision`, { accept: true });
  });

  await t.test('ส่งมอบพร้อมภาพ · ใบชั่งต้นทาง/ปลายทาง · ต่างเกินเกณฑ์ = ติดธงรอทีมงาน · e-POD · ผู้ซื้อตรวจรับคุณภาพ', async () => {
    loadingPhoto = await upload(C, 'loading');
    const otherOrgs = await upload(M, 'not-mine');
    assert.equal((await call(C.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/deliveries`, { delivered_on: day(0), quantity: 25, photo_file_ids: [otherOrgs] }, 400)).error, 'file_not_found');
    dl = await call(C.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/deliveries`, { delivered_on: day(0), quantity: 25, vehicle_plate: '83-5555 ร้อยเอ็ด', photo_file_ids: [loadingPhoto] }, 201);
    assert.equal((await call(C.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/deliveries`, { delivered_on: day(0), quantity: 1, photo_file_ids: [loadingPhoto] }, 409)).error, 'file_already_attached');
    const tk = (side, gross, extra = {}) => ({ side, ticket_no: `WB-${side}`, weighbridge: side === 'origin' ? 'เครื่องชั่งสหกรณ์' : 'เครื่องชั่งคลังผู้ซื้อ', gross_kg: gross, tare_kg: 15000, ...extra });
    assert.equal((await call(B.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/tickets`, tk('origin', 40000), 403)).error, 'wrong_side_for_role');
    assert.equal((await call(C.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/tickets`, tk('origin', 15000), 400)).error, 'invalid_weights');
    const o = await call(C.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/tickets`, tk('origin', 40000, { data_source: 'serial' }), 201);
    assert.equal(o.net_kg, 25000);
    assert.equal(o.weight_check, null);
    assert.equal((await call(C.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/tickets`, tk('origin', 40000), 409)).error, 'ticket_already_recorded');
    const wbPhoto = await upload(B, 'weigh');
    const d = await call(B.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/tickets`, tk('destination', 39800, { photo_file_ids: [wbPhoto] }), 201);
    assert.equal(d.net_kg, 24800);
    assert.deepEqual(d.weight_check, { diffPercent: 0.8, flag: true, tolerance_percent: 0.5 });
    assert.equal((await call(B.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/decision`, { confirm: true, received_by: 'คุณคลัง' }, 409)).error, 'weight_review_pending');
    const flagged = await call(ADMIN, 'GET', '/admin/rice-deliveries?flag=weight');
    assert.ok(flagged.some((x) => x.delivery_id === dl.delivery_id && Number(x.weight_diff_percent) === 0.8));
    assert.equal((await call(ADMIN, 'PUT', `/admin/rice-deliveries/${dl.delivery_id}/weight-review`, {}, 400)).error, 'note_required');
    await call(ADMIN, 'PUT', `/admin/rice-deliveries/${dl.delivery_id}/weight-review`, { note: 'ตรวจใบชั่งแล้ว ข้าวลดความชื้นระหว่างทาง ตกลงจ่ายตามน้ำหนักปลายทาง' });
    assert.equal((await call(ADMIN, 'GET', '/admin/rice-deliveries?flag=weight')).some((x) => x.delivery_id === dl.delivery_id), false);
    // ผู้ซื้อตรวจรับคุณภาพปลายทาง
    await call(C.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/quality-tests`, { result: 'pass', inspector_name: 'x', parameters: { broken: 5 } }, 403);
    await call(B.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/quality-tests`, { result: 'pass', inspector_name: 'QC ผู้ซื้อ', parameters: { broken: 5.2, moisture: 13.6 } }, 201);
    // e-POD
    assert.equal((await call(B.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/decision`, { confirm: true }, 400)).error, 'received_by_required');
    const pod = await upload(B, 'pod');
    await call(B.tok, 'POST', `/ricetrade/deliveries/${dl.delivery_id}/decision`, { confirm: true, received_by: 'คุณคลัง สินค้า', photo_file_ids: [pod] });
    const v = await call(B.tok, 'GET', `/ricetrade/rounds/${reqId}`);
    const x = v.deliveries.find((y) => y.delivery_id === dl.delivery_id);
    assert.equal(x.status, 'confirmed');
    assert.equal(x.received_by, 'คุณคลัง สินค้า');
    assert.equal(x.tickets.length, 2);
    assert.deepEqual(x.files.map((f) => f.kind).sort(), ['loading_photo', 'pod_photo', 'weigh_photo']);
    assert.equal(x.tests.length, 1);
    assert.equal(Number(x.weight_diff_percent), 0.8);
    // ไฟล์: คู่สัญญาเปิดได้ คนอื่นไม่ได้
    const res = await fetch(`${base}/ricetrade/files/${loadingPhoto}`, { headers: { Authorization: `Bearer ${B.tok}` } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    await call(M.tok, 'GET', `/ricetrade/files/${loadingPhoto}`, undefined, 404);
    // ผู้ซื้อที่ได้รับข้าวจากล็อตดูสายล็อตได้
    const tr = await call(B.tok, 'GET', `/ricetrade/lots/${milled.lot_id}/trace`);
    assert.equal(tr.sources.length, 3);
  });
});
