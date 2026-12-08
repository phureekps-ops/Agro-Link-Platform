/*
 * End-to-end: ระบบจัดซื้อวัตถุดิบอาหารสัตว์ F1 (grant_feed_procurement_f1.sql) — real HTTP API + real PostgreSQL
 * ทะเบียนสินค้า + หน่วย + แม่แบบคุณภาพ → ผู้ขายวัตถุดิบอาหารสัตว์ (บทบาทรวม + ประเภทย่อย) ประกาศสินค้าพร้อมขาย →
 * ผู้ซื้อบันทึกโรงงาน + พยากรณ์ความต้องการรายเดือน (ความลับ) → ภาพรวมทั้งประเทศของทีมงาน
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
const monthPlus = (n) => { const d = new Date(Date.now() + 7 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

test('ระบบจัดซื้อวัตถุดิบอาหารสัตว์ F1: ทะเบียนสินค้า · หน่วย · ผู้ขาย · โรงงาน · พยากรณ์ความต้องการ', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const { pool } = require('../src/db/pool');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `f1-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET }, stdio: ['ignore', 'pipe', 'pipe'],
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
      [id, type, `${name} ${tag}`, `G${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)],
    );
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const B = await org('Buyer', 'โรงงานอาหารสัตว์');
  const B2 = await org('Buyer', 'โรงงานคู่แข่ง');
  const S = await org('FeedSupplier', 'ผู้นำเข้ากากถั่วเหลือง');
  const C = await org('Cooperative', 'สหกรณ์ข้าวโพด');
  let com; let point; let fc;
  const byCode = (code) => com.find((x) => x.code === code);

  await t.test('ทะเบียนสินค้า: ข้าว + วัตถุดิบ 10 ชนิด · หน่วย · แม่แบบคุณภาพ · แอดมินเพิ่มสินค้าได้เอง', async () => {
    com = await call(S.tok, 'GET', '/ricetrade/commodities');
    for (const code of ['RICE', 'FEED-CORN', 'FEED-SBM', 'FEED-RICEBRAN', 'FEED-BROKEN', 'FEED-RICEPOL', 'FEED-FISHMEAL', 'FEED-TAPIOCA', 'FEED-DDGS', 'FEED-WHEAT', 'FEED-OIL']) {
      assert.ok(byCode(code), code);
    }
    assert.ok(byCode('FEED-SBM').spec.parameters.some((p) => p.key === 'UREASE'));
    assert.ok(byCode('FEED-CORN').spec.parameters.some((p) => p.key === 'AFLA' && p.unit === 'ppb'));
    assert.deepEqual(byCode('FEED-OIL').units.map((u) => u.unit_code).sort(), ['kg', 'liter', 'm3', 'ton']);
    assert.ok(!byCode('FEED-CORN').units.some((u) => u.unit_code === 'liter'));
    const code = `FEED-PK${tag.toUpperCase()}`;
    const body = { code, name_th: 'กากปาล์มเนื้อใน', name_en: 'Palm kernel meal', domain: 'feed', category: 'protein', grades: ['เกรด A'] };
    assert.equal((await call(ADMIN, 'POST', '/admin/commodities', { ...body, category: 'xx' }, 400)).error, 'invalid_category');
    const pk = await call(ADMIN, 'POST', '/admin/commodities', body, 201);
    assert.equal((await call(ADMIN, 'POST', '/admin/commodities', body, 409)).error, 'code_exists');
    await call(ADMIN, 'POST', `/admin/commodities/${pk.commodity_id}/units`, { unit_code: 'bag40', name_th: 'กระสอบ 40 กก.', tons_per_unit: 0.04 }, 201);
    assert.ok((await call(B.tok, 'GET', '/ricetrade/commodities')).find((x) => x.code === code).units.some((u) => u.unit_code === 'bag40'));
    await call(ADMIN, 'PUT', `/admin/commodities/${pk.commodity_id}`, { ...body, active: false });
    assert.equal((await call(B.tok, 'GET', '/ricetrade/commodities')).some((x) => x.code === code), false);
    await call(B.tok, 'GET', '/admin/commodities', undefined, 403);
    // แม่แบบคุณภาพเก็บค่าเป้าหมาย + วิธีทดสอบ
    const spec = await call(ADMIN, 'POST', '/admin/product-specs', {
      spec_code: `FEED-T${tag.toUpperCase()}`, name: 'กากถั่วเหลือง 46% (โรงงาน A)', category: 'feed_material', unit: 'ตัน',
      parameters: [{ key: 'PROTEIN', name: 'โปรตีน', unit: '%', min: 46, target: 47, method: 'AOAC 2001.11' }],
    }, 201);
    assert.equal(spec.parameters[0].target, 47);
    assert.equal(spec.parameters[0].method, 'AOAC 2001.11');
  });

  await t.test('ผู้ขายวัตถุดิบอาหารสัตว์: บทบาทรวม + ประเภทย่อย · ประกาศสินค้าพร้อมขาย (แปลงหน่วยเป็นตัน)', async () => {
    const me = await call(S.tok, 'GET', '/ricetrade/me');
    assert.equal(me.roles.supplier, true);
    assert.equal(me.roles.feed_supplier, true);
    assert.equal((await call(S.tok, 'PUT', '/ricetrade/supplier-profile', { subtypes: ['importer', 'xx'] }, 400)).error, 'invalid_subtypes');
    await call(S.tok, 'PUT', '/ricetrade/supplier-profile', { subtypes: ['importer', 'wholesaler'], description: 'นำเข้ากากถั่วเหลืองจากบราซิล' });
    const l = { warehouse_location: 'คลังท่าเรือแหลมฉบัง', province: 'ชลบุรี' };
    const sbm = await call(S.tok, 'POST', '/ricetrade/supply', { ...l, commodity_id: byCode('FEED-SBM').commodity_id, grade: 'โปรตีน 46%', unit_code: 'ton', available_qty: 500, expected_qty: 2000, moq_qty: 30, price_indication: 18500, quality_certificate: 'COA ทุกล็อต' }, 201);
    assert.equal(Number(sbm.available_tons), 500);
    const oil = await call(S.tok, 'POST', '/ricetrade/supply', { ...l, commodity_id: byCode('FEED-OIL').commodity_id, unit_code: 'liter', available_qty: 10000 }, 201);
    assert.equal(Number(oil.available_tons), 9.2);
    assert.equal((await call(S.tok, 'POST', '/ricetrade/supply', { ...l, commodity_id: byCode('FEED-CORN').commodity_id, unit_code: 'liter', available_qty: 10 }, 400)).error, 'unit_not_supported');
    const corn = await call(C.tok, 'POST', '/ricetrade/supply', { commodity_id: byCode('FEED-CORN').commodity_id, unit_code: 'kg', available_qty: 200000, warehouse_location: 'ลานสหกรณ์', province: 'นครสวรรค์' }, 201);
    assert.equal(Number(corn.available_tons), 200);
    await call(S.tok, 'GET', '/ricetrade/supply', undefined, 403);
    const found = await call(B.tok, 'GET', `/ricetrade/supply?commodity_id=${byCode('FEED-SBM').commodity_id}`);
    const x = found.find((y) => y.listing_id === sbm.listing_id);
    assert.deepEqual(x.supplier_subtypes, ['importer', 'wholesaler']);
    assert.deepEqual(x.supplier_roles, ['FeedSupplier']);
    await call(S.tok, 'POST', `/ricetrade/supply/${sbm.listing_id}/status`, { status: 'paused' });
    assert.equal((await call(B.tok, 'GET', `/ricetrade/supply?commodity_id=${byCode('FEED-SBM').commodity_id}`)).some((y) => y.listing_id === sbm.listing_id), false);
    await call(S.tok, 'POST', `/ricetrade/supply/${sbm.listing_id}/status`, { status: 'active' });
    await call(C.tok, 'PUT', `/ricetrade/supply/${sbm.listing_id}`, { ...l, commodity_id: byCode('FEED-SBM').commodity_id, available_qty: 1 }, 404);
  });

  await t.test('โรงงานของผู้ซื้อ', async () => {
    point = await call(B.tok, 'POST', '/ricetrade/receiving-points', { name: 'โรงงานอาหารสัตว์ ลพบุรี', address: '99 หมู่ 1 ต.โคกตูม อ.เมือง', province: 'ลพบุรี', contact_name: 'ฝ่ายจัดซื้อ', contact_phone: '0812345678', unload_tons_per_day: 800, lat: 14.8, lng: 100.6 }, 201);
    assert.equal((await call(B.tok, 'PUT', `/ricetrade/factories/${point.point_id}`, { factory_type: 'feed_mill', production_capacity_tpm: 20000, monthly_production_t: 25000 }, 400)).error, 'production_exceeds_capacity');
    await call(B.tok, 'PUT', `/ricetrade/factories/${point.point_id}`, { factory_type: 'feed_mill', production_capacity_tpm: 30000, monthly_production_t: 25000, storage_capacity_t: 12000, procurement_contact: 'คุณจัดซื้อ 081-234-5678' });
    await call(B2.tok, 'PUT', `/ricetrade/factories/${point.point_id}`, { factory_type: 'feed_mill' }, 404);
    const f = (await call(B.tok, 'GET', '/ricetrade/factories')).find((y) => y.point_id === point.point_id);
    assert.equal(f.factory_type, 'feed_mill');
    assert.equal(Number(f.storage_capacity_t), 12000);
  });

  await t.test('พยากรณ์ความต้องการรายเดือน: ความลับของผู้ซื้อ · ร่าง → อนุมัติ → แก้ = ฉบับใหม่ → ปิด', async () => {
    const body = { point_id: point.point_id, commodity_id: byCode('FEED-CORN').commodity_id, forecast_month: monthPlus(1), unit_code: 'ton', est_qty: 3000, min_qty: 2500, max_qty: 3500, target_price: 9500, quality_note: 'ความชื้นไม่เกิน 14.5% · อะฟลาท็อกซินตามเกณฑ์โรงงาน' };
    assert.equal((await call(B.tok, 'POST', '/ricetrade/forecasts', { ...body, forecast_month: monthPlus(-2) }, 400)).error, 'forecast_month_in_past');
    assert.equal((await call(B.tok, 'POST', '/ricetrade/forecasts', { ...body, min_qty: 4000 }, 400)).error, 'invalid_min_qty');
    assert.equal((await call(B2.tok, 'POST', '/ricetrade/forecasts', body, 400)).error, 'factory_required');
    fc = await call(B.tok, 'POST', '/ricetrade/forecasts', body, 201);
    assert.equal(fc.status, 'draft');
    assert.equal(Number(fc.est_value), 28500000);
    assert.equal(fc.spec_code, 'FEED-CORN-Q');
    assert.equal((await call(B.tok, 'POST', '/ricetrade/forecasts', body, 409)).error, 'forecast_exists');
    await call(B.tok, 'POST', '/ricetrade/forecasts', { ...body, commodity_id: byCode('FEED-SBM').commodity_id, unit_code: 'bag50', est_qty: 20000, min_qty: null, max_qty: null, target_price: 18000 }, 201);
    await call(B.tok, 'POST', `/ricetrade/forecasts/${fc.forecast_id}/approve`, {});
    let list = await call(B.tok, 'GET', `/ricetrade/forecasts?year=${monthPlus(1).slice(0, 4)}`);
    assert.equal(list.find((x) => x.forecast_id === fc.forecast_id).status, 'approved');
    assert.equal(Number(list.find((x) => x.commodity_code === 'FEED-SBM').est_tons), 1000);
    const ed = await call(B.tok, 'PUT', `/ricetrade/forecasts/${fc.forecast_id}`, { ...body, est_qty: 3200, max_qty: 3600 });
    assert.equal(ed.status, 'draft');
    assert.equal(ed.revision, 2);
    await call(B.tok, 'POST', `/ricetrade/forecasts/${fc.forecast_id}/approve`, {});
    assert.equal((await call(B.tok, 'POST', `/ricetrade/forecasts/${fc.forecast_id}/approve`, {}, 409)).error, 'invalid_forecast_status');
    await call(S.tok, 'GET', '/ricetrade/forecasts', undefined, 403);
    assert.equal((await call(B2.tok, 'GET', `/ricetrade/forecasts?year=${monthPlus(1).slice(0, 4)}`)).length, 0);
    await call(B2.tok, 'POST', `/ricetrade/forecasts/${fc.forecast_id}/close`, {}, 404);
    const sum = await call(B.tok, 'GET', `/ricetrade/forecasts/summary?year=${monthPlus(1).slice(0, 4)}`);
    const m = sum.by_month.find((x) => x.month === monthPlus(1) && x.commodity_code === 'FEED-CORN');
    assert.equal(Number(m.est_tons), 3200);
    assert.equal(Number(m.max_tons), 3600);
    assert.ok(sum.by_factory.some((x) => x.factory_name === 'โรงงานอาหารสัตว์ ลพบุรี'));
  });

  await t.test('ภาพรวมทั้งประเทศ (ทีมงาน): พยากรณ์ที่อนุมัติแล้ว เทียบสินค้าพร้อมขาย', async () => {
    await call(B.tok, 'GET', '/admin/feed-demand', undefined, 403);
    const d = await call(ADMIN, 'GET', `/admin/feed-demand?year=${monthPlus(1).slice(0, 4)}`);
    const corn = d.by_commodity.find((x) => x.commodity_code === 'FEED-CORN');
    assert.ok(Number(corn.forecast_tons) >= 3200);
    assert.ok(Number(corn.available_tons) >= 200);
    const sbm = d.by_commodity.find((x) => x.commodity_code === 'FEED-SBM');
    assert.ok(Number(sbm.available_tons) >= 500);
    assert.ok(d.by_month.some((x) => x.month === monthPlus(1) && x.commodity_code === 'FEED-CORN'));
    await call(B.tok, 'POST', `/ricetrade/forecasts/${fc.forecast_id}/close`, {});
    assert.ok(Number(d.counts.feed_suppliers) >= 1);
  });
});
