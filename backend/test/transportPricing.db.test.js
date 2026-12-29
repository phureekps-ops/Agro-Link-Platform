/*
 * End-to-end: Transport Network ระยะ 1 ส่วนที่ 1 (grant_transport_network_p1.sql)
 *  - ระยะทางถนนจาก OSRM (เซิร์ฟเวอร์จำลองในการทดสอบ) + แคช · OSRM ไม่ตอบ/ไม่ตั้งค่า → ค่าประมาณ
 *  - ราคาค่าขนส่งตามช่วงระยะทาง + ค่าบริการเพิ่มเติม + ค่าธรรมเนียม (ขั้นต่ำ/สูงสุด) + ยอดสุทธิผู้ขนส่ง
 *  - ทีมงานตั้ง/แก้ (เก็บประวัติ)/ปิด ช่วงราคา ค่าบริการ อัตราค่าธรรมเนียม · ช่วงซ้อนกัน/อัตราซ้ำ = 409
 *  - อัตราพิเศษรายผู้ขนส่งใช้ก่อนอัตราทั่วไป · อัตราทั่วไปปิดไม่ได้
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ENABLED = process.env.DAIRY_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('ระยะทางถนน OSRM + ราคาค่าขนส่งอัตโนมัติ + ค่าธรรมเนียมที่ทีมงานปรับได้', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  // eslint-disable-next-line global-require
  const FP = require('../src/lib/freightPricing');
  const db = new Client();
  await db.connect();

  // OSRM จำลอง: ระยะ 45.2 กม. 50 นาที · พิกัดปลายทาง lng 101.5 = ตอบ NoRoute
  let osrmHits = 0;
  const osrm = http.createServer((req, res) => {
    osrmHits += 1;
    res.setHeader('Content-Type', 'application/json');
    if (req.url.includes('101.5,')) { res.end(JSON.stringify({ code: 'NoRoute' })); return; }
    if (req.url.startsWith('/table/')) {
      res.end(JSON.stringify({ code: 'Ok', distances: [[0, 45200], [45300, 0]], durations: [[0, 3000], [3010, 0]] }));
      return;
    }
    res.end(JSON.stringify({ code: 'Ok', routes: [{ distance: 45200, duration: 3000 }] }));
  });
  await new Promise((r) => { osrm.listen(0, '127.0.0.1', r); });
  const osrmUrl = `http://127.0.0.1:${osrm.address().port}`;

  const JWT_SECRET = `tp-${crypto.randomBytes(8).toString('hex')}`;
  async function startServer(extraEnv) {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
      env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `tp-${port}`), OSRM_URL: '', ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    srv.stdout.on('data', (d) => { log += d; });
    srv.stderr.on('data', (d) => { log += d; });
    for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
    assert.match(log, /listening on port/);
    return { base: `http://127.0.0.1:${port}`, srv, log: () => log };
  }
  const withOsrm = await startServer({ OSRM_URL: osrmUrl });
  const noOsrm = await startServer({});
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(withOsrm.log(), noOsrm.log());
    withOsrm.srv.kill(); noOsrm.srv.kill(); osrm.close();
    await db.end();
  });

  async function call(base, token, method, p, body, expect = 200) {
    const res = await fetch(base + p, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`);
    return json;
  }
  const A = withOsrm.base;
  const B = noOsrm.base;
  const tag = crypto.randomBytes(3).toString('hex');
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const orgId = crypto.randomUUID();
  await db.query(
    `INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, 'Logistics', $2, $3, 'Verified', 'TH-10')`,
    [orgId, `ขนส่งทดสอบราคา ${tag}`, `T${Date.now()}${tag}`.slice(0, 20)],
  );
  await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [orgId]);
  const ORG = jwt.sign({ subjectType: 'organization', subjectId: orgId }, JWT_SECRET);

  // เริ่มสะอาด: ปิดแถวรถพ่วง (ใช้ทดสอบ) อัตรา direct ทั่วไป และค่าบริการทดสอบจากรอบก่อน
  await db.query(`UPDATE procurement.freight_pricing_rule SET active = false WHERE active AND vehicle_class = 'trailer'`);
  await db.query(`UPDATE procurement.transport_fee_rule SET active = false WHERE active AND job_type = 'direct' AND carrier_org_id IS NULL`);
  await db.query(`UPDATE procurement.freight_surcharge SET active = false WHERE active AND code LIKE 'test_%'`);
  await db.query('DELETE FROM procurement.road_distance_cache WHERE from_lat = 13.7563 AND from_lng = 100.5018');

  // ---- สิทธิ์: ไม่ใช่ทีมงาน → ห้ามเข้าหน้าผู้ดูแล
  await call(A, ORG, 'GET', '/admin/transport-pricing', undefined, 403);
  await call(A, null, 'POST', '/transport-network/freight/calculate', {}, 401);

  // ---- ทีมงานตั้งช่วงราคารถพ่วง: 0–20 = 1,000 · 20–50 = 1,800 · 50+ = 1,800 + 20/กม. ส่วนเกิน 50
  const r1 = await call(A, ADMIN, 'POST', '/admin/freight-pricing-rules', { vehicle_class: 'trailer', min_km: 0, max_km: 20, base_price: 1000 }, 201);
  const r2 = await call(A, ADMIN, 'POST', '/admin/freight-pricing-rules', { vehicle_class: 'trailer', min_km: 20, max_km: 50, base_price: 1800 }, 201);
  await call(A, ADMIN, 'POST', '/admin/freight-pricing-rules', { vehicle_class: 'trailer', min_km: 50, base_price: 1800, price_per_km: 20 }, 201);
  const ov = await call(A, ADMIN, 'POST', '/admin/freight-pricing-rules', { vehicle_class: 'trailer', min_km: 40, max_km: 60, base_price: 9 }, 409);
  assert.equal(ov.error, 'pricing_band_overlap');
  await call(A, ADMIN, 'POST', '/admin/freight-pricing-rules', { vehicle_class: 'trailer', min_km: 0, base_price: 0, price_per_km: 0 }, 400);
  await call(A, ADMIN, 'POST', '/admin/freight-pricing-rules', { vehicle_class: 'boat', min_km: 0, base_price: 10 }, 400);

  // ---- ค่าบริการเพิ่มเติม + อัตราค่าธรรมเนียมงานเรียกรถทั่วไป 3% ขั้นต่ำ 50 สูงสุด 1,000
  await call(A, ADMIN, 'POST', '/admin/freight-surcharges', { code: `test_cold`, name_th: 'ห้องเย็นทดสอบ', unit: 'per_trip', amount: 500 }, 201);
  await call(A, ADMIN, 'POST', '/admin/freight-surcharges', { code: `test_load`, name_th: 'ขึ้นลงทดสอบ', unit: 'per_ton', amount: 100 }, 201);
  const dup = await call(A, ADMIN, 'POST', '/admin/freight-surcharges', { code: `test_cold`, name_th: 'ซ้ำ', unit: 'per_trip', amount: 1 }, 409);
  assert.equal(dup.error, 'surcharge_code_taken');
  const fDirect = await call(A, ADMIN, 'POST', '/admin/transport-fee-rules', { job_type: 'direct', fee_percent: 3, min_fee: 50, max_fee: 1000, before_service: true }, 201);
  const fDup = await call(A, ADMIN, 'POST', '/admin/transport-fee-rules', { job_type: 'direct', fee_percent: 4 }, 409);
  assert.equal(fDup.error, 'fee_rule_exists');
  await call(A, ADMIN, 'POST', '/admin/transport-fee-rules', { job_type: 'direct', fee_percent: 25 }, 400);

  // ---- ตัวเลือกสำหรับฟอร์ม (บัญชีองค์กร)
  const opt = await call(A, ORG, 'GET', '/transport-network/pricing-options');
  assert.equal(opt.road_distance, 'osrm');
  assert.ok(opt.vehicle_classes.find((v) => v.code === 'trailer' && v.priced));
  assert.ok(opt.surcharges.find((s) => s.code === 'test_cold'));
  assert.equal((await call(B, ORG, 'GET', '/transport-network/pricing-options')).road_distance, 'estimate');

  // ---- คำนวณราคา: OSRM 45.2 กม. → ช่วง 20–50 = 1,800 + ห้องเย็น 500 + ขึ้นลง 3 ตัน × 100 = 2,600 · ค่าธรรมเนียม 3% = 78 · สุทธิ 2,522
  const from = { lat: 13.7563, lng: 100.5018 };
  const to = { lat: 14.0208, lng: 100.5250 };
  const body = { origin: from, destination: to, vehicle_class: 'trailer', tons: 3, surcharges: [{ code: 'test_cold' }, { code: 'test_load' }] };
  const q1 = await call(A, ORG, 'POST', '/transport-network/freight/calculate', body);
  assert.equal(q1.route.source, 'osrm');
  assert.equal(q1.route.distance_km, 45.2);
  assert.equal(q1.route.duration_min, 50);
  assert.equal(q1.estimate, false);
  assert.equal(q1.base_price, 1800);
  assert.equal(q1.distance_charge, 0);
  assert.equal(q1.surcharge_total, 800);
  assert.equal(q1.freight_price, 2600);
  assert.equal(q1.fee.fee_percent, 3);
  assert.equal(q1.fee.fee_amount, 78);
  assert.equal(q1.provider_net, 2522);
  assert.equal(q1.fee.rule_id, fDirect.rule_id);
  // ครั้งที่สอง: ใช้แคช ไม่เรียก OSRM ซ้ำ
  const hitsBefore = osrmHits;
  const q2 = await call(A, ORG, 'POST', '/transport-network/freight/calculate', body);
  assert.equal(q2.route.source, 'osrm_cache');
  assert.equal(q2.freight_price, 2600);
  assert.equal(osrmHits, hitsBefore);

  // ---- OSRM ตอบ NoRoute → ค่าประมาณ (เส้นตรง × 1.3) และแจ้งว่าเป็นค่าประมาณ · ไม่ตั้ง OSRM = ค่าประมาณ
  const q3 = await call(A, ORG, 'POST', '/transport-network/freight/calculate', { ...body, destination: { lat: 13.9, lng: 101.5 } });
  assert.equal(q3.route.source, 'estimate');
  assert.equal(q3.estimate, true);
  const q4 = await call(B, ORG, 'POST', '/transport-network/freight/calculate', { origin: from, destination: to, vehicle_class: 'trailer' });
  assert.equal(q4.route.source, 'estimate');
  assert.ok(q4.route.distance_km > 29 && q4.route.distance_km < 50, `estimate ${q4.route.distance_km}`);
  // ไกลเกิน 50 กม.: 1,800 + 20 × ส่วนเกิน — ค่าธรรมเนียมขั้นต่ำ 50 บาท
  const far = await call(B, ORG, 'POST', '/transport-network/freight/calculate', { origin: from, destination: { lat: 14.8, lng: 100.6 }, vehicle_class: 'trailer' });
  assert.ok(far.route.distance_km > 50);
  assert.equal(far.distance_charge, Math.round(20 * (far.route.distance_km - 50) * 100) / 100);
  assert.equal(far.freight_price, Math.round((1800 + far.distance_charge) * 100) / 100);
  // ใกล้ 0 กม. (จุดเดียวกัน) → ช่วงแรก · ค่าธรรมเนียม 3% ของ 1,000 = 30 → ขั้นต่ำ 50
  const zero = await call(A, ORG, 'POST', '/transport-network/freight/calculate', { origin: from, destination: from, vehicle_class: 'trailer' });
  assert.equal(zero.freight_price, 1000);
  assert.equal(zero.fee.fee_amount, 50);
  // ข้อมูลผิด
  assert.equal((await call(A, ORG, 'POST', '/transport-network/freight/calculate', { ...body, origin: { lat: 100.5, lng: 13.7 } }, 400)).error, 'invalid_coordinates');
  assert.equal((await call(A, ORG, 'POST', '/transport-network/freight/calculate', { ...body, surcharges: [{ code: 'nope' }] }, 400)).error, 'unknown_surcharge');
  assert.equal((await call(A, ORG, 'POST', '/transport-network/freight/calculate', { ...body, vehicle_class: 'pickup_reefer' }, 409)).error, 'no_pricing_rule');

  // ---- แก้ช่วงราคา = ปิดแถวเดิม + แถวใหม่ (ประวัติอยู่) → ราคาใหม่ใช้ทันที
  const r2b = await call(A, ADMIN, 'PUT', `/admin/freight-pricing-rules/${r2.rule_id}`, { vehicle_class: 'trailer', min_km: 20, max_km: 50, base_price: 2000, note: 'ปรับราคา' });
  const old = (await db.query('SELECT active, replaced_by, effective_to FROM procurement.freight_pricing_rule WHERE rule_id = $1', [r2.rule_id])).rows[0];
  assert.equal(old.active, false);
  assert.equal(old.replaced_by, r2b.rule_id);
  assert.ok(old.effective_to);
  assert.equal((await call(A, ORG, 'POST', '/transport-network/freight/calculate', body)).base_price, 2000);
  const hist = await call(A, ADMIN, 'GET', '/admin/transport-pricing?history=1');
  assert.ok(hist.pricing_rules.find((x) => x.rule_id === r2.rule_id && !x.active));
  assert.ok(!(await call(A, ADMIN, 'GET', '/admin/transport-pricing')).pricing_rules.find((x) => x.rule_id === r2.rule_id));
  await call(A, ADMIN, 'PUT', `/admin/freight-pricing-rules/${r2.rule_id}`, { vehicle_class: 'trailer', min_km: 20, max_km: 50, base_price: 1 }, 409);

  // ---- อัตราพิเศษรายผู้ขนส่ง ใช้ก่อนอัตราทั่วไป
  const fCarrier = await call(A, ADMIN, 'POST', '/admin/transport-fee-rules', { job_type: 'all', carrier_org_id: orgId, fee_percent: 1.5, note: 'สัญญาพิเศษ' }, 201);
  const fx = await FP.resolveFee(db, { amount: 4500, jobType: 'direct', carrierOrgId: orgId });
  assert.equal(fx.fee_percent, 1.5);
  assert.equal(fx.fee_amount, 67.5);
  const fg = await FP.resolveFee(db, { amount: 4500, jobType: 'group_buy', carrierOrgId: crypto.randomUUID() });
  assert.equal(fg.fee_amount, Math.round(4500 * fg.fee_percent) / 100);
  const carriers = await call(A, ADMIN, 'GET', `/admin/transport-carriers?q=${encodeURIComponent(tag)}`);
  assert.ok(carriers.find((x) => x.org_id === orgId));

  // ---- อัตราทั่วไปปิดไม่ได้ · ปิดอัตราอื่นได้
  const general = (await db.query(`SELECT rule_id FROM procurement.transport_fee_rule WHERE active AND job_type = 'all' AND carrier_org_id IS NULL LIMIT 1`)).rows[0];
  assert.equal((await call(A, ADMIN, 'POST', `/admin/transport-fee-rules/${general.rule_id}/deactivate`, {}, 409)).error, 'default_fee_rule_required');
  await call(A, ADMIN, 'POST', `/admin/transport-fee-rules/${fCarrier.rule_id}/deactivate`, {});
  await call(A, ADMIN, 'POST', `/admin/transport-fee-rules/${fDirect.rule_id}/deactivate`, {});
  await call(A, ADMIN, 'POST', `/admin/transport-fee-rules/${fDirect.rule_id}/deactivate`, {}, 404);
  await call(A, ADMIN, 'POST', `/admin/freight-pricing-rules/${r1.rule_id}/deactivate`, {});

  // เก็บกวาด
  await db.query(`UPDATE procurement.freight_pricing_rule SET active = false WHERE active AND vehicle_class = 'trailer'`);
  await db.query(`UPDATE procurement.freight_surcharge SET active = false WHERE active AND code LIKE 'test_%'`);
});
