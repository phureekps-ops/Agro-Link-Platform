/*
 * End-to-end: ระบบจัดซื้อปุ๋ย P2 (grant_fertilizer_procurement_p2.sql) — real HTTP API + real PostgreSQL
 * ผู้ขายยื่นทะเบียนผลิตภัณฑ์/ใบอนุญาต → ทีมงานตรวจ → ข้อเสนอต้องอ้างทะเบียนที่ใช้ได้ · ซื้อตรงต้องมีเอกสาร · ตรวจซ้ำตอนยืนยันใบสั่งซื้อ ·
 * เลขล็อต/วันผลิตรายเที่ยว · ค้นย้อนกลับตามเลขล็อต · เพิกถอนเอกสาร
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const monthPlus = (n) => { const d = new Date(Date.now() + 7 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

test('ระบบจัดซื้อปุ๋ย P2: เอกสารกำกับของผู้ขาย (ทะเบียน/ใบอนุญาต) · ทีมงานตรวจ · บังคับตอนเสนอ/ซื้อตรง/ยืนยันใบสั่งซื้อ · เลขล็อตรายเที่ยว', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `fp2-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `fp2-store-${port}`) }, stdio: ['ignore', 'pipe', 'pipe'],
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
      [id, type, `${name} ${tag}`, `H${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  // eslint-disable-next-line global-require
  const { approveReady } = require('./fixtures/marketReady');
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const upload = async (o) => (await call(o.tok, 'POST', '/storage/upload', { purpose: 'supplier_compliance', filename: 'doc.png', content_type: 'image/png', file_base64: PNG, uploaded_by: 'test' }, 201)).file_id;
  const C = await org('Cooperative', 'สหกรณ์ผู้ซื้อปุ๋ย');
  // สหกรณ์รายเดียวเปิดตลาด = รอทีมงานอนุมัติ (grant_market_open_approval.sql) — ชุดนี้ทดสอบขั้นหลังเปิดตลาด จึงอนุมัติทันที
  const openReq = async (o, body, expect = 201) => {
    const r = await call(o.tok, 'POST', '/ricetrade/requirements', body, expect);
    if (r && r.status === 'pending_approval') {
      // ทีมงานต้องใส่ข้อมูลครบ (มาตรฐาน เงื่อนไข ภาพสินค้า) และเชิญผู้ขาย (grant_market_terms.sql)
      const ok = await approveReady(call, ADMIN, r.approval_request.request_id, [S1.id, S2.id]);
      return { ...r, status: 'open', starts_at: ok.opened_starts_at, closes_at: ok.opened_closes_at };
    }
    return r;
  };
  await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'Buyer', 'Verified') ON CONFLICT DO NOTHING`, [C.id]);
  const S1 = await org('InputSupplier', 'ผู้ผลิตปุ๋ยมีทะเบียน');
  const S2 = await org('InputSupplier', 'ผู้ขายปุ๋ยไม่มีเอกสาร');
  const X = await org('Buyer', 'ผู้ซื้ออื่น');
  const com = await call(C.tok, 'GET', '/ricetrade/commodities');
  const cm = (code) => com.find((c) => c.code === code);
  const urea = cm('FERT-46-0-0');
  const pt = await call(C.tok, 'POST', '/ricetrade/receiving-points', { name: 'โกดังสหกรณ์', address: '1 หมู่ 1 ต.ท่าอิฐ อ.เมือง', province: 'อุตรดิตถ์', contact_name: 'ฝ่ายจัดหา', contact_phone: '0812345678' }, 201);
  const offer = (o) => ({ price_basis: 'delivered', origin_address: 'โรงงานปุ๋ย ระยอง', origin_province: 'ระยอง', unit_price: 17000, max_qty: 300, ...o });
  let rid; let lic; let reg; let regWrong; let alloc;

  await t.test('สินค้ากลุ่มปุ๋ยต้องมีเอกสารกำกับ · ผู้ขายยื่นเอกสาร (ต้องแนบไฟล์) · รอทีมงานตรวจ', async () => {
    assert.equal(urea.compliance_required, true);
    assert.equal(cm('FEED-CORN').compliance_required, false);
    const r = await openReq(C, { commodity_id: urea.commodity_id, quantity: 300, delivery_from: day(0), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pt.point_id }, 201);
    rid = r.round_id;
    assert.equal((await call(C.tok, 'GET', `/ricetrade/rounds/${rid}`)).compliance_required, true);
    assert.equal((await call(S1.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({}), 409)).error, 'license_required');
    assert.equal((await call(S1.tok, 'POST', '/ricetrade/compliance', { kind: 'sales_license', doc_no: 'ขป.1/2569' }, 400)).error, 'doc_file_required');
    assert.equal((await call(S1.tok, 'POST', '/ricetrade/compliance', { kind: 'product_registration', doc_no: 'X', file_ids: [] }, 400)).error, 'invalid_doc_no');
    assert.equal((await call(S1.tok, 'POST', '/ricetrade/compliance', { kind: 'product_registration', doc_no: 'ทะเบียน 1', file_ids: [await upload(S1)] }, 400)).error, 'registration_commodity_required');
    await call(X.tok, 'POST', '/ricetrade/compliance', { kind: 'sales_license', doc_no: 'AA-1', file_ids: [await upload(X)] }, 403);
    lic = await call(S1.tok, 'POST', '/ricetrade/compliance', { kind: 'sales_license', doc_no: 'ขป.1/2569', issuer: 'กรมวิชาการเกษตร', issued_on: day(-30), expires_on: day(365), file_ids: [await upload(S1)] }, 201);
    assert.deepEqual([lic.status, lic.valid], ['pending', false]);
    reg = await call(S1.tok, 'POST', '/ricetrade/compliance', { kind: 'product_registration', doc_no: 'ทะเบียนเลขที่ 01-01-69-0001', commodity_id: urea.commodity_id, product_name: 'ตราต้นข้าว 46-0-0', expires_on: day(200), file_ids: [await upload(S1)] }, 201);
    regWrong = await call(S1.tok, 'POST', '/ricetrade/compliance', { kind: 'product_registration', doc_no: 'ทะเบียน 15-15-15', commodity_id: cm('FERT-15-15-15').commodity_id, file_ids: [await upload(S1)] }, 201);
    assert.equal((await call(S1.tok, 'POST', '/ricetrade/compliance', { kind: 'sales_license', doc_no: 'ขป.1/2569', file_ids: [await upload(S1)] }, 409)).error, 'doc_exists');
    assert.equal((await call(S1.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({}), 409)).error, 'license_required');
  });

  await t.test('ทีมงานตรวจ: ยืนยัน / ไม่ผ่าน (ต้องมีเหตุผล) → ผู้ขายแก้แล้วส่งใหม่', async () => {
    const pending = await call(ADMIN, 'GET', '/admin/supplier-compliance?status=pending');
    assert.ok(pending.some((d) => d.doc_id === lic.doc_id && d.org_name.startsWith('ผู้ผลิตปุ๋ยมีทะเบียน')));
    assert.equal((await call(ADMIN, 'POST', `/admin/supplier-compliance/${lic.doc_id}/review`, { decision: 'reject' }, 400)).error, 'reason_required');
    await call(ADMIN, 'POST', `/admin/supplier-compliance/${lic.doc_id}/review`, { decision: 'verify' });
    assert.equal((await call(ADMIN, 'POST', `/admin/supplier-compliance/${lic.doc_id}/review`, { decision: 'verify' }, 409)).error, 'doc_status_conflict');
    await call(ADMIN, 'POST', `/admin/supplier-compliance/${reg.doc_id}/review`, { decision: 'reject', note: 'ไฟล์ไม่ชัด ขอสำเนาหน้าทะเบียนใหม่' });
    assert.equal((await call(S1.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({}), 400)).error, 'registration_required');
    const bad = await call(S1.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ registration_doc_id: reg.doc_id }), 409);
    assert.deepEqual([bad.error, bad.reason], ['registration_invalid', 'not_verified']);
    const again = await call(S1.tok, 'PUT', `/ricetrade/compliance/${reg.doc_id}`, { kind: 'product_registration', doc_no: 'ทะเบียนเลขที่ 01-01-69-0001', commodity_id: urea.commodity_id, product_name: 'ตราต้นข้าว 46-0-0', expires_on: day(200), file_ids: [await upload(S1)] });
    assert.equal(again.status, 'pending');
    await call(ADMIN, 'POST', `/admin/supplier-compliance/${reg.doc_id}/review`, { decision: 'verify' });
    await call(ADMIN, 'POST', `/admin/supplier-compliance/${regWrong.doc_id}/review`, { decision: 'verify' });
    const mine = await call(S1.tok, 'GET', '/ricetrade/compliance/mine');
    assert.ok(mine.find((d) => d.doc_id === reg.doc_id).valid);
    assert.equal(mine.find((d) => d.doc_id === reg.doc_id).files.length, 1);
  });

  await t.test('ข้อเสนอต้องอ้างทะเบียนของสินค้านั้น · ผู้ซื้อเห็นเลขทะเบียน/ใบอนุญาตและเปิดไฟล์ได้', async () => {
    const mm = await call(S1.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ registration_doc_id: regWrong.doc_id }), 409);
    assert.deepEqual([mm.error, mm.reason], ['registration_invalid', 'commodity_mismatch']);
    await call(S1.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ registration_doc_id: reg.doc_id }));
    assert.equal((await call(S2.tok, 'PUT', `/ricetrade/rounds/${rid}/offer`, offer({ unit_price: 16000 }), 409)).error, 'license_required');
    const d = await call(C.tok, 'GET', `/ricetrade/rounds/${rid}`);
    const o = d.offers.find((x) => x.mill_name.startsWith('ผู้ผลิตปุ๋ยมีทะเบียน'));
    assert.equal(o.unit_price, undefined);
    assert.equal(o.registration.doc_no, 'ทะเบียนเลขที่ 01-01-69-0001');
    assert.equal(o.registration.valid, true);
    assert.equal(o.license.doc_no, 'ขป.1/2569');
    const fileId = o.registration.files[0];
    const ok = await fetch(`${base}/ricetrade/compliance/files/${fileId}`, { headers: { Authorization: `Bearer ${C.tok}` } });
    assert.equal(ok.status, 200);
    const no = await fetch(`${base}/ricetrade/compliance/files/${fileId}`, { headers: { Authorization: `Bearer ${X.tok}` } });
    assert.equal(no.status, 404);
    const m = (await call(S1.tok, 'GET', '/ricetrade/market')).find((x) => x.round_id === rid);
    assert.equal(m.my_registration_doc_id, reg.doc_id);
  });

  await t.test('ตรวจซ้ำตอนผู้ขายยืนยันใบสั่งซื้อ: ทะเบียนหมดอายุ = ยืนยันไม่ได้', async () => {
    await db.query(`UPDATE procurement.sourcing_round SET starts_at = now() - interval '2 hours', closes_at = now() - interval '1 minute' WHERE round_id = $1`, [rid]);
    await call(C.tok, 'GET', `/ricetrade/rounds/${rid}`);
    await call(C.tok, 'POST', `/ricetrade/rounds/${rid}/allocation/confirm`);
    alloc = (await call(S1.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === rid);
    await db.query(`UPDATE procurement.supplier_compliance_doc SET expires_on = (now() AT TIME ZONE 'Asia/Bangkok')::date - 1 WHERE doc_id = $1`, [reg.doc_id]);
    const ex = await call(S1.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/decision`, { accept: true }, 409);
    assert.deepEqual([ex.error, ex.reason], ['registration_invalid', 'expired']);
    await db.query(`UPDATE procurement.supplier_compliance_doc SET expires_on = (now() AT TIME ZONE 'Asia/Bangkok')::date + 200 WHERE doc_id = $1`, [reg.doc_id]);
    await call(S1.tok, 'POST', `/ricetrade/allocations/${alloc.allocation_id}/decision`, { accept: true });
    alloc = (await call(S1.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === rid);
    assert.ok(alloc.po_number);
    assert.equal(alloc.compliance_required, true);
  });

  await t.test('เลขล็อต/วันผลิตรายเที่ยว (บังคับ) · ค้นย้อนกลับตามเลขล็อต · รายงานคุณภาพแสดงล็อต', async () => {
    const path0 = `/ricetrade/allocations/${alloc.allocation_id}/deliveries`;
    assert.equal((await call(S1.tok, 'POST', path0, { delivered_on: day(0), quantity: 30 }, 400)).error, 'lot_no_required');
    assert.equal((await call(S1.tok, 'POST', path0, { delivered_on: day(0), quantity: 30, lot_no: 'U69-001' }, 400)).error, 'manufactured_on_required');
    assert.equal((await call(S1.tok, 'POST', path0, { delivered_on: day(0), quantity: 30, lot_no: 'U69-001', manufactured_on: day(1) }, 400)).error, 'invalid_manufactured_on');
    const lotNo = `U69-${tag}`;
    const dl = await call(S1.tok, 'POST', path0, { delivered_on: day(0), quantity: 30, lot_no: lotNo, manufactured_on: day(-20) }, 201);
    const mine = (await call(S1.tok, 'GET', '/ricetrade/allocations/mine')).find((a) => a.round_id === rid);
    assert.deepEqual([mine.deliveries[0].lot_no, mine.deliveries[0].manufactured_on], [lotNo, day(-20)]);
    const tr = await call(ADMIN, 'GET', `/admin/delivery-lots?q=${encodeURIComponent(lotNo.toLowerCase())}`);
    assert.equal(tr.length, 1);
    assert.deepEqual([tr[0].registration_no, tr[0].buyer_name.startsWith('สหกรณ์ผู้ซื้อปุ๋ย')], ['ทะเบียนเลขที่ 01-01-69-0001', true]);
    assert.equal((await call(ADMIN, 'GET', '/admin/delivery-lots?q=U', undefined, 400)).error, 'query_too_short');
    const rep = await call(C.tok, 'GET', `/ricetrade/deliveries/${dl.delivery_id}/quality-report`);
    assert.deepEqual([rep.delivery.lot_no, rep.delivery.manufactured_on], [lotNo, day(-20)]);
  });

  await t.test('ซื้อตรงจากผู้ขายที่ไม่มีเอกสาร = ไม่ได้ · เพิกถอนแล้วเสนอไม่ได้ · แอดมินแก้สินค้าไม่ทำให้ค่าบังคับหาย', async () => {
    const L = await call(S2.tok, 'POST', '/ricetrade/supply', { warehouse_location: 'คลังปุ๋ย', province: 'ชลบุรี', commodity_id: urea.commodity_id, available_qty: 500 }, 201);
    const body = { listing_id: L.listing_id, quantity: 50, unit_price: 17000, price_basis: 'delivered', receiving_point_id: pt.point_id, delivery_from: day(2), delivery_to: day(20) };
    assert.equal((await call(C.tok, 'POST', '/ricetrade/direct-purchases', body, 409)).error, 'license_required');
    const L1 = await call(S1.tok, 'POST', '/ricetrade/supply', { warehouse_location: 'โรงงานปุ๋ย ระยอง', province: 'ระยอง', commodity_id: urea.commodity_id, available_qty: 500 }, 201);
    const dp = await call(C.tok, 'POST', '/ricetrade/direct-purchases', { ...body, listing_id: L1.listing_id }, 201);
    const d = await call(C.tok, 'GET', `/ricetrade/rounds/${dp.round_id}`);
    assert.equal(d.offers[0].registration.doc_id, reg.doc_id);
    await call(ADMIN, 'POST', `/admin/supplier-compliance/${lic.doc_id}/review`, { decision: 'revoke', note: 'ใบอนุญาตถูกพักใช้' });
    const r2 = await openReq(C, { commodity_id: urea.commodity_id, quantity: 100, delivery_from: day(0), delivery_to: day(30), duration_minutes: 60, receiving_point_id: pt.point_id }, 201);
    assert.equal((await call(S1.tok, 'PUT', `/ricetrade/rounds/${r2.round_id}/offer`, offer({ registration_doc_id: reg.doc_id }), 409)).error, 'license_required');
    const exp = await call(ADMIN, 'GET', '/admin/supplier-compliance?status=all');
    assert.equal(exp.find((x) => x.doc_id === lic.doc_id).status, 'revoked');
    const up = await call(ADMIN, 'PUT', `/admin/commodities/${urea.commodity_id}`, { code: urea.code, name_th: urea.name_th, domain: 'fertilizer', category: urea.category, spec_id: urea.spec_id, sort_order: urea.sort_order });
    assert.equal(up.compliance_required, true);
    await call(S1.tok, 'POST', `/ricetrade/compliance/${regWrong.doc_id}/withdraw`);
    assert.equal((await call(S1.tok, 'GET', '/ricetrade/compliance/mine')).some((x) => x.doc_id === regWrong.doc_id), false);
  });
});
