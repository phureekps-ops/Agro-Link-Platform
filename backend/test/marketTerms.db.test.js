/*
 * End-to-end: สเปค มาตรฐานสินค้า เงื่อนไขของผู้ซื้อ ภาพสินค้า + ตารางผู้ขายที่มีสินค้า ประกอบการตั้งตลาด (grant_market_terms.sql) — real HTTP API + real PostgreSQL
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const monthPlus = (n) => { const d = new Date(Date.now() + 7 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

test('เอกสารประกอบตลาด: สเปค มาตรฐาน เงื่อนไขผู้ซื้อ ภาพสินค้า · ตารางผู้ขายที่มีสินค้า · ต้องครบก่อนเปิด · ผู้ขายที่เชิญเห็นในพอร์ทัล + แนบอีเมล', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool, withServiceRole } = require('../src/db/pool');
  // eslint-disable-next-line global-require
  const MN = require('../src/lib/marketNotify');
  // eslint-disable-next-line global-require
  const mail = require('../src/lib/workosNotify');
  // eslint-disable-next-line global-require
  const { PNG, readyTerms } = require('./fixtures/marketReady');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `mkt-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { mail.setSender(null); if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); await pool.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function raw(token, method, p) {
    const res = await fetch(base + p, { method, headers: { Authorization: `Bearer ${token}` } });
    return { status: res.status, type: res.headers.get('content-type'), buf: Buffer.from(await res.arrayBuffer()) };
  }
  async function call(token, method, p, body, expect = 200) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 400)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  async function org(type, name, email = null) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code, notify_email) VALUES ($1, $2, $3, $4, 'Verified', 'TH-40', $5)`,
      [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), email],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const C = await org('Cooperative', 'สหกรณ์เอกสารตลาด', `coop-${tag}@example.com`);
  await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'Buyer', 'Verified') ON CONFLICT DO NOTHING`, [C.id]);
  const S1 = await org('InputSupplier', 'ผู้ขายมียูเรียในแค็ตตาล็อก', `s1-${tag}@example.com`);
  const S2 = await org('InputSupplier', 'ผู้ขายประกาศขายยูเรีย', `s2-${tag}@example.com`);
  const S3 = await org('InputSupplier', 'ผู้ขายไม่มีสินค้านี้');
  await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2) ON CONFLICT DO NOTHING', [S1.id, `V${S1.id.slice(0, 12)}`]);
  await db.query(`INSERT INTO marketplace.product_listing (org_id, category, product_name, brand, unit_price, price_unit, fertilizer_npk_grade) VALUES ($1, 'fertilizer_hormone', 'ปุ๋ยยูเรีย 46-0-0', 'ตราต้นข้าว', 865, 'บาท/กระสอบ', '46-0-0')`, [S1.id]);
  const com = await call(C.tok, 'GET', '/ricetrade/commodities');
  const urea = com.find((x) => x.code === 'FERT-46-0-0');
  await db.query(`INSERT INTO procurement.supply_listing (org_id, commodity_id, unit_code, available_qty, available_tons, warehouse_location, province, price_indication)
                  VALUES ($1, $2, 'ton', 250, 250, 'คลังระยอง', 'ระยอง', 16900)`, [S2.id, urea.commodity_id]);
  const MOK = `มอก. ทดสอบ ${tag}`;
  // มาตรฐานทดสอบจากรอบก่อน ๆ ในฐานข้อมูลเดียวกันจะถูกแนะนำซ้ำ — ปิดไว้
  await db.query(`UPDATE procurement.market_standard SET active = false WHERE code LIKE 'มอก. ทดสอบ %'`);

  let A;
  await t.test('สหกรณ์ขอเปิดประมูล: สเปค/เงื่อนไขเติมให้ · มาตรฐานตรงสินค้าแนบอัตโนมัติ · ผู้ซื้อแก้สเปค เพิ่มภาพ/ไฟล์ได้', async () => {
    const r = await call(C.tok, 'POST', '/procurement/rfqs', { title: `ปุ๋ยยูเรีย 46-0-0 ${tag}`, category: 'input_product', quantity: 2000, quantity_unit: 'กระสอบ', target_price: 860, delivery_location: 'โกดังสหกรณ์ อ.เมือง', description: 'กระสอบ 50 กก. ใหม่' }, 201);
    const bad = await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: new Date(Date.now() + 3600e3).toISOString(), market_conditions: [{ topic: 'payment', text: '' }] }, 400);
    assert.equal(bad.error, 'invalid_conditions');
    A = await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: new Date(Date.now() + 3600e3).toISOString(),
      market_conditions: [{ topic: 'payment', text: 'ชำระเงินภายใน 30 วันหลังตรวจรับ' }, { topic: 'documents', text: 'แนบสำเนาทะเบียนปุ๋ยและใบอนุญาตขายปุ๋ย' }] }, 202);
    const v = await call(C.tok, 'GET', `/market-terms/${A.request_id}`);
    assert.deepEqual([v.role, v.editable, v.spec.name, v.spec.description], ['buyer', true, `ปุ๋ยยูเรีย 46-0-0 ${tag}`, 'กระสอบ 50 กก. ใหม่']);
    assert.deepEqual(v.conditions.map((x) => x.topic), ['delivery', 'payment', 'documents']);
    assert.ok(v.standards.some((s) => s.code === 'พ.ร.บ.ปุ๋ย พ.ศ. 2518'), 'มาตรฐานปุ๋ยแนบอัตโนมัติ');
    assert.deepEqual(v.checklist, { spec: true, standards: true, conditions: true, product_image: false });
    await call(S1.tok, 'GET', `/market-terms/${A.request_id}`, undefined, 404);
    // ผู้ซื้อกำหนดค่าคุณภาพ
    assert.equal((await call(C.tok, 'PUT', `/market-terms/${A.request_id}`, { spec: { name: 'ยูเรีย', parameters: [{ name: 'ไนโตรเจน', unit: '%', min: 47, max: 46 }] } }, 400)).error, 'invalid_spec');
    const u = await call(C.tok, 'PUT', `/market-terms/${A.request_id}`, { spec: { ...v.spec, grade: '46-0-0', packaging: 'กระสอบ 50 กก.', parameters: [{ name: 'ไนโตรเจนทั้งหมด (N)', unit: '%', min: 46, method: 'Kjeldahl' }, { name: 'ไบยูเร็ต', unit: '%', max: 1.0 }] } });
    assert.equal(u.spec.parameters.length, 2);
    const img = await call(C.tok, 'POST', `/market-terms/${A.request_id}/files`, { filename: 'urea.png', content_type: 'image/png', file_base64: PNG, label: 'ภาพกระสอบยูเรีย' }, 201);
    assert.equal(img.checklist.product_image, true);
    const doc = await call(C.tok, 'POST', `/market-terms/${A.request_id}/files`, { filename: 'spec.pdf', content_type: 'application/pdf', file_base64: Buffer.from('%PDF-1.4\n%test\n').toString('base64') }, 201);
    assert.equal(doc.attachments.length, 2);
    assert.equal((await call(C.tok, 'POST', `/market-terms/${A.request_id}/files`, { filename: 'x.exe', content_type: 'application/x-msdownload', file_base64: 'AAAA' }, 400)).error, 'unsupported_content_type');
    const rm = await call(C.tok, 'DELETE', `/market-terms/${A.request_id}/files/${doc.added.file_id}`);
    assert.equal(rm.attachments.length, 1);
    const pdf = await raw(C.tok, 'GET', `/market-terms/${A.request_id}/pdf`);
    assert.deepEqual([pdf.status, pdf.type, pdf.buf.subarray(0, 4).toString()], [200, 'application/pdf', '%PDF']);
  });

  let STD;
  await t.test('คลังมาตรฐาน: ทีมงานเพิ่ม มอก. + แนบไฟล์ · ระบบแนะนำให้ตลาดที่สินค้าตรงกัน · ผู้ซื้อเลือกใช้ได้', async () => {
    await call(C.tok, 'POST', '/admin/market-standards', { code: 'x', title: 'y' }, 403);
    assert.equal((await call(ADMIN, 'POST', '/admin/market-standards', { code: MOK, title: 'x', url: 'http://insecure' }, 400)).error, 'invalid_standard');
    STD = (await call(ADMIN, 'POST', '/admin/market-standards', { code: MOK, title: 'ปุ๋ยยูเรีย (ทดสอบ)', issuer: 'สำนักงานมาตรฐานผลิตภัณฑ์อุตสาหกรรม', kind: 'industrial',
      summary: 'ไนโตรเจนไม่ต่ำกว่า 46% ไบยูเร็ตไม่เกิน 1%', rfq_categories: ['input_product'], domains: ['fertilizer'], keywords: ['ยูเรีย'] }, 201)).standard_id;
    assert.equal((await call(ADMIN, 'POST', '/admin/market-standards', { code: MOK, title: 'ซ้ำ' }, 409)).error, 'standard_code_taken');
    await call(ADMIN, 'POST', `/admin/market-standards/${STD}/file`, { filename: 'tis-urea.pdf', content_type: 'application/pdf', file_base64: Buffer.from('%PDF-1.4\n%tis\n').toString('base64') });
    const lib = await call(C.tok, 'GET', `/market-terms/standards?request_id=${A.request_id}`);
    const mine = lib.find((x) => x.standard_id === STD);
    assert.deepEqual([mine.suggested, mine.file_name], [true, 'tis-urea.pdf']);
    const v = await call(C.tok, 'GET', `/market-terms/${A.request_id}`);
    const law = v.standards.find((s) => s.code === 'พ.ร.บ.ปุ๋ย พ.ศ. 2518').standard_id;
    await call(C.tok, 'PUT', `/market-terms/${A.request_id}`, { standard_ids: [law, STD] });
    assert.equal((await call(C.tok, 'PUT', `/market-terms/${A.request_id}`, { standard_ids: [crypto.randomUUID()] }, 400)).error, 'invalid_standard_ids');
  });

  await t.test('ตารางผู้ขาย: ผู้มีสินค้าที่จะประมูลขึ้นก่อน (แค็ตตาล็อก/ประกาศขาย) · กรองเฉพาะผู้มีสินค้าได้', async () => {
    const all = await call(ADMIN, 'GET', `/admin/market-open-requests/${A.request_id}/sellers?q=${encodeURIComponent(tag)}`);
    assert.deepEqual(all.product_terms.npk, '46-0-0');
    const s1 = all.sellers.find((x) => x.org_id === S1.id);
    assert.deepEqual([s1.has_product, s1.catalog_count, s1.catalog_names[0], s1.catalog_min_price, s1.has_email], [true, 1, 'ปุ๋ยยูเรีย 46-0-0 · ตราต้นข้าว', 865, true]);
    assert.equal(all.sellers[0].org_id, S1.id, 'ผู้มีสินค้าขึ้นก่อน');
    assert.equal(all.sellers.find((x) => x.org_id === S3.id).has_product, false);
    const only = await call(ADMIN, 'GET', `/admin/market-open-requests/${A.request_id}/sellers?only_product=1&q=${encodeURIComponent(tag)}`);
    assert.deepEqual(only.sellers.map((x) => x.org_id), [S1.id]);
  });

  await t.test('ต้องครบก่อนเปิด · ตั้งตลาดแล้วแก้ไม่ได้ · ผู้ขายที่เชิญเห็นสเปค/มาตรฐาน/เงื่อนไข/ภาพในพอร์ทัล · ผู้ไม่ได้เชิญไม่เห็น', async () => {
    const q = (await call(ADMIN, 'GET', '/admin/market-open-requests?status=pending')).requests.find((x) => x.request_id === A.request_id);
    assert.ok(q);
    assert.deepEqual((await call(ADMIN, 'POST', `/admin/market-open-requests/${A.request_id}/approve`, {}, 409)).missing, ['invited_sellers']);
    const ok = await call(ADMIN, 'POST', `/admin/market-open-requests/${A.request_id}/approve`, { invite_org_ids: [S1.id] });
    assert.equal(ok.status, 'approved');
    assert.equal((await call(C.tok, 'PUT', `/market-terms/${A.request_id}`, { conditions: [] }, 409)).error, 'market_terms_locked');
    assert.equal((await call(ADMIN, 'POST', `/market-terms/${A.request_id}/files`, { filename: 'a.png', content_type: 'image/png', file_base64: PNG }, 409)).error, 'market_terms_locked');
    const v = await call(S1.tok, 'GET', `/market-terms/${A.request_id}`);
    assert.deepEqual([v.role, v.editable, v.spec.grade, v.standards.length, v.conditions.length, v.attachments[0].is_image], ['seller', false, '46-0-0', 2, 3, true]);
    assert.ok(v.finalized_at && v.content_sha256);
    assert.equal(v.market.buyer_name.includes('สหกรณ์เอกสารตลาด'), true, 'ประกาศ RFQ แสดงชื่อผู้ประกาศ');
    const auction = (await call(S1.tok, 'GET', '/procurement/auctions?status=open')).find((x) => x.auction_id === ok.auction_id);
    assert.equal(auction.market_request_id, A.request_id);
    const img = await raw(S1.tok, 'GET', `/market-terms/${A.request_id}/files/${v.attachments[0].file_id}`);
    assert.deepEqual([img.status, img.type], [200, 'image/png']);
    const std = await raw(S1.tok, 'GET', `/market-terms/${A.request_id}/files/${v.standards.find((s) => s.standard_id === STD).file_id}`);
    assert.deepEqual([std.status, std.buf.subarray(0, 4).toString()], [200, '%PDF']);
    assert.equal((await raw(S1.tok, 'GET', `/market-terms/${A.request_id}/files/${crypto.randomUUID()}`)).status, 404);
    await call(S2.tok, 'GET', `/market-terms/${A.request_id}`, undefined, 404);
    assert.equal((await raw(S2.tok, 'GET', `/market-terms/${A.request_id}/pdf`)).status, 404);
    // ภาพนิ่ง: ทีมงานแก้คลังมาตรฐานภายหลัง ไม่เปลี่ยนสิ่งที่ประกาศแล้ว
    await call(ADMIN, 'PUT', `/admin/market-standards/${STD}`, { code: MOK, title: 'ชื่อใหม่หลังประกาศ', kind: 'industrial', keywords: ['ยูเรีย'], domains: ['fertilizer'], rfq_categories: ['input_product'] });
    assert.equal((await call(S1.tok, 'GET', `/market-terms/${A.request_id}`)).standards.find((s) => s.standard_id === STD).title, 'ปุ๋ยยูเรีย (ทดสอบ)');
  });

  let R;
  await t.test('ความต้องการซื้อปุ๋ย: สเปคจากแม่แบบคุณภาพ · เงื่อนไขจากข้อมูลที่กรอก · ตารางผู้ขายเห็นผู้ประกาศขาย · ผู้ขายไม่เห็นชื่อผู้ซื้อ', async () => {
    const pt = await call(C.tok, 'POST', '/ricetrade/receiving-points', { name: 'โกดังสหกรณ์', address: '1 หมู่ 1 ต.ท่าอิฐ', province: 'อุตรดิตถ์', contact_name: 'ฝ่ายจัดหา', contact_phone: '0812345678' }, 201);
    const r = await call(C.tok, 'POST', '/ricetrade/requirements', { commodity_id: urea.commodity_id, quantity: 100, delivery_from: day(0), delivery_to: day(30), duration_minutes: 120,
      receiving_point_id: pt.point_id, payment_terms: 'เครดิต 30 วัน', deduction_terms: 'N ต่ำกว่า 46% หัก 2% ต่อ 0.1%', market_conditions: [{ topic: 'warranty', text: 'สินค้าเสียหายเปลี่ยนคืนภายใน 7 วัน' }] }, 201);
    R = { round_id: r.round_id, request_id: r.approval_request.request_id };
    const v = await call(C.tok, 'GET', `/market-terms/${R.request_id}`);
    assert.ok(v.spec.parameters.length >= 1, 'สเปคจากแม่แบบคุณภาพปุ๋ย');
    assert.deepEqual(v.conditions.map((x) => x.topic), ['delivery', 'payment', 'penalty', 'quality', 'warranty']);
    assert.ok(v.standards.some((s) => s.code === 'พ.ร.บ.ปุ๋ย พ.ศ. 2518') && v.standards.some((s) => s.code === MOK));
    const tbl = await call(ADMIN, 'GET', `/admin/market-open-requests/${R.request_id}/sellers?only_product=1&q=${encodeURIComponent(tag)}`);
    const s2 = tbl.sellers.find((x) => x.org_id === S2.id);
    assert.deepEqual([s2.listed_tons, s2.listing_min_price, s2.listing_provinces], [250, 16900, ['ระยอง']]);
    assert.ok(tbl.sellers.some((x) => x.org_id === S1.id), 'แค็ตตาล็อกเกรด 46-0-0');
    assert.ok(!tbl.sellers.some((x) => x.org_id === S3.id));
    await readyTerms(call, ADMIN, R.request_id);
    await call(ADMIN, 'POST', `/admin/market-open-requests/${R.request_id}/approve`, { invite_org_ids: [S2.id] });
    const sv = await call(S2.tok, 'GET', `/market-terms/${R.request_id}`);
    assert.equal(sv.market.buyer_name, null);
    const rd = (await call(S2.tok, 'GET', '/ricetrade/market')).find((x) => x.round_id === R.round_id);
    assert.equal(rd.market_request_id, R.request_id);
  });

  await t.test('ผู้ซื้อเลือกสินค้าจากรายการ (ปุ๋ยสูตร แม่ปุ๋ย เมล็ดพันธุ์ สารเคมี ฯลฯ) → หัวข้อ/หมวด/หน่วย + สเปคจากแม่แบบ + ผู้ประกาศขายขึ้นในตารางผู้ขาย', async () => {
    const groups = await call(C.tok, 'GET', '/procurement/rfq-products');
    const names = groups.map((g) => g.group_name_th);
    ['ปุ๋ยเคมีสูตรผสม', 'แม่ปุ๋ย (ปุ๋ยเดี่ยว)', 'เมล็ดพันธุ์พืช', 'สารเคมีเกษตรและชีวภัณฑ์'].forEach((n) => assert.ok(names.includes(n), n));
    assert.ok(groups.find((g) => g.group_code === 'fert_straight').items.some((x) => x.product_code === 'F-46-0-0' && x.npk_grade === '46-0-0'));
    assert.equal((await call(C.tok, 'POST', '/procurement/rfqs', { product_code: 'NOPE', quantity: 10 }, 400)).error, 'invalid_product_code');
    const r = await call(C.tok, 'POST', '/procurement/rfqs', { product_code: 'F-46-0-0', quantity: 500, delivery_location: 'โกดังสหกรณ์' }, 201);
    assert.deepEqual([r.title, r.category, r.quantity_unit, r.product_code], ['ปุ๋ยยูเรีย 46-0-0', 'input_product', 'กระสอบ 50 กก.', 'F-46-0-0']);
    const seed = await call(C.tok, 'POST', '/procurement/rfqs', { product_code: 'SEED-CORN', title: `เมล็ดพันธุ์ข้าวโพด ${tag}`, quantity: 100 }, 201);
    assert.equal(seed.category, 'input_product');
    const a = await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: new Date(Date.now() + 3600e3).toISOString() }, 202);
    const v = await call(C.tok, 'GET', `/market-terms/${a.request_id}`);
    assert.equal(v.spec.grade, '46-0-0');
    assert.ok(v.spec.parameters.length >= 1, 'ค่าคุณภาพจากแม่แบบปุ๋ยยูเรีย');
    assert.ok(v.standards.some((x) => x.code === 'พ.ร.บ.ปุ๋ย พ.ศ. 2518'));
    const tbl = await call(ADMIN, 'GET', `/admin/market-open-requests/${a.request_id}/sellers?only_product=1&q=${encodeURIComponent(tag)}`);
    assert.equal(tbl.sellers.find((x) => x.org_id === S2.id).listed_tons, 250, 'ผู้ประกาศขายยูเรียในตลาดปุ๋ย');
    assert.equal(tbl.sellers.find((x) => x.org_id === S1.id).catalog_count, 1, 'แค็ตตาล็อกเกรด 46-0-0');
    await call(C.tok, 'POST', `/procurement/auction-requests/${a.request_id}/withdraw`, {});
  });

  await t.test('ผู้ซื้อต้องแนบมาตรฐานสินค้าตอนขอเปิดตลาด: ไม่มีมาตรฐานที่ตรงสินค้า = ต้องเลือกจากคลังหรือแนบไฟล์เอง', async () => {
    const mk = async () => call(C.tok, 'POST', '/procurement/rfqs', { title: `ถุงมือยางสำหรับกรีดยาง ${tag}`, category: 'other', quantity: 500, quantity_unit: 'คู่', delivery_location: 'สหกรณ์' }, 201);
    const r = await mk();
    const closes = new Date(Date.now() + 3600e3).toISOString();
    assert.equal((await call(C.tok, 'GET', `/market-terms/standards?rfq_id=${r.rfq_id}`)).some((x) => x.suggested), false, 'ไม่มีมาตรฐานแนะนำ');
    assert.equal((await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: closes }, 400)).error, 'market_standard_required');
    assert.equal((await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: closes, market_standard_ids: [crypto.randomUUID()] }, 400)).error, 'invalid_standard_ids');
    assert.equal((await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: closes, market_standard_files: [{ filename: 'x.exe', content_type: 'application/x-msdownload', file_base64: 'AAAA' }] }, 400)).error, 'unsupported_content_type');
    // แนบไฟล์มาตรฐานของผู้ซื้อเอง
    const a = await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: closes,
      market_standard_files: [{ filename: 'glove-spec.pdf', content_type: 'application/pdf', file_base64: Buffer.from('%PDF-1.4\n%glove\n').toString('base64'), label: 'มาตรฐานถุงมือยาง (สเปคผู้ซื้อ)' }] }, 202);
    const v = await call(C.tok, 'GET', `/market-terms/${a.request_id}`);
    assert.equal(v.checklist.standards, true);
    assert.deepEqual(v.attachments.map((x) => [x.kind, x.is_standard, x.label]), [['standard', true, 'มาตรฐานถุงมือยาง (สเปคผู้ซื้อ)']]);
    await call(C.tok, 'POST', `/procurement/auction-requests/${a.request_id}/withdraw`, {});
    // เลือกจากคลังเอง (แทนที่ระบบแนะนำ)
    const r2 = await mk();
    const a2 = await call(C.tok, 'POST', '/procurement/auctions', { rfq_id: r2.rfq_id, closes_at: closes, market_standard_ids: [STD] }, 202);
    assert.deepEqual((await call(C.tok, 'GET', `/market-terms/${a2.request_id}`)).standards.map((x) => x.standard_id), [STD]);
    // ภาพสินค้าแยกจากเอกสารมาตรฐาน: ไฟล์ภาพที่ระบุเป็นมาตรฐานไม่นับเป็นภาพสินค้า
    const up = await call(C.tok, 'POST', `/market-terms/${a2.request_id}/files`, { filename: 'std.png', content_type: 'image/png', file_base64: PNG, kind: 'standard' }, 201);
    assert.equal(up.checklist.product_image, false);
    await call(C.tok, 'POST', `/procurement/auction-requests/${a2.request_id}/withdraw`, {});
  });

  await t.test('ผู้ซื้อทุกราย (ไม่ใช่สหกรณ์ เปิดเองทันที) ต้องแนบมาตรฐานสินค้า · ผู้ขายเห็นเอกสารประกอบตลาด · ไม่เข้าคิวทีมงาน', async () => {
    const X = await org('Buyer', 'โรงงานผู้ซื้อเปิดเอง');
    const r = await call(X.tok, 'POST', '/procurement/rfqs', { title: `ถุงมือยางสำหรับโรงงาน ${tag}`, category: 'other', quantity: 1000, quantity_unit: 'คู่' }, 201);
    const closes = new Date(Date.now() + 3600e3).toISOString();
    assert.equal((await call(X.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: closes }, 400)).error, 'market_standard_required');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM procurement.auction WHERE rfq_id = $1', [r.rfq_id])).rows[0].n, 0, 'ไม่สร้างประมูล');
    const a = await call(X.tok, 'POST', '/procurement/auctions', { rfq_id: r.rfq_id, closes_at: closes, market_standard_ids: [STD],
      market_conditions: [{ topic: 'quality', text: 'สุ่มตรวจความหนาทุกล็อต' }] }, 201);
    assert.equal(a.status, 'open');
    assert.ok(a.market_request_id);
    const v = await call(X.tok, 'GET', `/market-terms/${a.market_request_id}`);
    assert.deepEqual([v.role, v.editable, v.standards.map((x) => x.standard_id), v.conditions.some((x) => x.text === 'สุ่มตรวจความหนาทุกล็อต')], ['buyer', false, [STD], true]);
    assert.ok(v.finalized_at);
    const sv = await call(S3.tok, 'GET', `/market-terms/${a.market_request_id}`);
    assert.equal(sv.role, 'seller');
    assert.equal((await call(S3.tok, 'GET', '/procurement/auctions?status=open')).find((x) => x.auction_id === a.auction_id).market_request_id, a.market_request_id);
    const pend = await call(ADMIN, 'GET', '/admin/market-open-requests?status=approved');
    assert.equal(pend.requests.some((x) => x.request_id === a.market_request_id), false, 'ไม่เข้าคิวทีมงาน');
    // ความต้องการซื้อปุ๋ยของผู้ซื้อทั่วไป: มาตรฐานตรงสินค้าแนบให้ · เลือกเองได้
    const pt = await call(X.tok, 'POST', '/ricetrade/receiving-points', { name: 'โรงงาน', address: '9 ถ.พหลโยธิน', province: 'กรุงเทพมหานคร', contact_name: 'คลัง', contact_phone: '0812345679' }, 201);
    const rd = await call(X.tok, 'POST', '/ricetrade/requirements', { commodity_id: urea.commodity_id, quantity: 50, delivery_from: day(0), delivery_to: day(20), duration_minutes: 240, receiving_point_id: pt.point_id }, 201);
    assert.equal(rd.status, 'open');
    const rv = await call(X.tok, 'GET', `/market-terms/${rd.market_request_id}`);
    assert.ok(rv.standards.some((x) => x.code === 'พ.ร.บ.ปุ๋ย พ.ศ. 2518'));
    assert.equal((await call(X.tok, 'POST', '/ricetrade/requirements', { commodity_id: urea.commodity_id, quantity: 50, delivery_from: day(0), delivery_to: day(20), duration_minutes: 240,
      receiving_point_id: pt.point_id, market_standard_ids: [] }, 400)).error, 'market_standard_required');
  });

  await t.test('อีเมล: แนบ PDF ข้อกำหนด + ไฟล์มาตรฐาน + ภาพสินค้า · สรุปสเปค/มาตรฐาน/เงื่อนไขในเนื้อหา', async () => {
    const sent = [];
    mail.setSender(async (m) => { sent.push(m); });
    for (let i = 0; i < 20 && (await withServiceRole((c) => MN.flush(c, { force: true }))) > 0; i += 1) { /* ส่งจนหมดคิว */ }
    const m = sent.find((x) => x.to === `s1-${tag}@example.com`);
    assert.ok(m);
    assert.deepEqual(m.attachments.map((a) => a.filename), ['ข้อกำหนดสินค้าและเงื่อนไขตลาด.pdf', 'tis-urea.pdf', 'urea.png']);
    assert.match(m.text, /ไนโตรเจนทั้งหมด \(N\): ≥ 46 %/);
    assert.match(m.text, new RegExp(`${MOK} — ปุ๋ยยูเรีย \\(ทดสอบ\\)`));
    assert.match(m.text, /เอกสารที่ผู้ขายต้องแนบ: แนบสำเนาทะเบียนปุ๋ย/);
    const b = sent.find((x) => x.to === `coop-${tag}@example.com` && /ricetrade/.test(x.text));
    assert.ok(b && b.attachments[0].content.subarray(0, 4).toString() === '%PDF');
    const s2 = sent.find((x) => x.to === `s2-${tag}@example.com`);
    assert.doesNotMatch(s2.text, /สหกรณ์เอกสารตลาด/);
  });
});
