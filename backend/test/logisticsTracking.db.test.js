/*
 * End-to-end: GPS + อุณหภูมิระหว่างขนส่ง — real HTTP API + real PostgreSQL (grant_logistics_tracking.sql).
 * Same rules as dairy.db.test.js: only runs with DAIRY_DB_TEST=1 against a LOCAL database.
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
const JWT_SECRET = `lt-test-${crypto.randomBytes(8).toString('hex')}`;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** dd/mm/yyyy(พ.ศ.) HH:MM ตามเวลาไทย — รูปแบบที่ data logger ทั่วไปส่งออก */
const thaiStamp = (ms) => {
  const d = new Date(ms + 7 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear() + 543} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
};

test('logistics tracking: cold-chain range, device GPS+temperature, driver phone GPS, manual and CSV temperatures, auto Temperature exception, access scoping', { skip: SKIP, timeout: 120000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), JWT_SECRET, NODE_ENV: 'test', STORAGE_ROOT: path.join(os.tmpdir(), `lt-store-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);
  const base = `http://127.0.0.1:${port}`;
  async function call(token, method, p, body, expect = 200, headers = {}) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${txt.slice(0, 400)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  const org = async (type, name) => {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1,$2,$3,$4,'Verified','TH-32')`,
      [id, type, name, `L${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization',$1,'org.admin')`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1,$2,'Verified')`, [id, type]);
    return { id, token: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  };
  const coop = await org('Cooperative', `สหกรณ์ห้องเย็น ${tag} จำกัด`);
  const other = await org('Cooperative', `สหกรณ์อื่น ${tag} จำกัด`);
  const trucker = await org('Logistics', `บริษัทรถห้องเย็น ${tag} จำกัด`);
  const otherTrucker = await org('Logistics', `บริษัทขนส่งอื่น ${tag} จำกัด`);
  const carrier = (await db.query(`SELECT logistics.create_carrier($1,'รถห้องเย็นรับจ้าง','ThirdParty',NULL,$2) AS id`, [coop.id, trucker.id])).rows[0].id;
  const lot = (await db.query(`INSERT INTO produce.lot (buyer_org_id, commodity_code, quality_grade, lot_note) VALUES ($1,'RICE_JASMINE','A',$2) RETURNING lot_id`, [coop.id, `ล็อตทดสอบ ${tag}`])).rows[0].lot_id;
  const ship = (await db.query(`SELECT logistics.create_shipment($1,$2,NULL,$3,NULL,'นายขับ ดี',NULL,'เจ้าหน้าที่') AS id`, [coop.id, carrier, `ห้างปลายทาง ${tag}`])).rows[0].id;
  await db.query(`INSERT INTO logistics.shipment_item (shipment_id, item_type, lot_id, quantity_ton, recorded_by) VALUES ($1,'Lot',$2,2,'เจ้าหน้าที่')`, [ship, lot]);
  const S = `/shipments/${ship}`;

  await t.test('coop sets the cold-chain range; carrier cannot; strangers see nothing', async () => {
    await call(coop.token, 'POST', `/coop/logistics${S}/cold-chain`, { temp_min_c: 8, temp_max_c: 2, set_by: 'ผจก.' }, 400);
    const r = await call(coop.token, 'POST', `/coop/logistics${S}/cold-chain`, { temp_min_c: 2, temp_max_c: 8, set_by: 'ผจก.' });
    assert.deepEqual(r, { temp_min_c: 2, temp_max_c: 8 });
    await call(trucker.token, 'POST', `/logistics${S}/cold-chain`, { temp_min_c: 0, temp_max_c: 20, set_by: 'x' }, 404);
    await call(other.token, 'GET', `/coop/logistics${S}/tracking`, undefined, 404);
    await call(otherTrucker.token, 'GET', `/logistics${S}/tracking`, undefined, 404);
    await call(trucker.token, 'POST', `/logistics${S}/positions`, { lat: 14.1, lng: 100.5 }, 409);
    await call(trucker.token, 'POST', `/logistics${S}/temperatures`, { temp_c: 4, recorded_by: 'คนขับ' }, 409);
  });

  let key; let deviceId;
  await t.test('carrier registers a GPS+temperature device (key shown once) and attaches it', async () => {
    const d = await call(trucker.token, 'POST', '/logistics/tracking-devices', { name: 'กล่องรถ 70-1234', device_kind: 'gps_temperature', serial_no: 'SN-1', created_by: 'ฝ่ายรถ' }, 201);
    assert.match(d.api_key, /^lk_[0-9a-f]{48}$/);
    key = d.api_key; deviceId = d.device_id;
    const list = await call(trucker.token, 'GET', '/logistics/tracking-devices');
    assert.equal(list.length, 1);
    assert.equal(list[0].api_key, undefined);
    assert.ok(!JSON.stringify(list).includes(key));
    await call(coop.token, 'POST', `/coop/logistics${S}/devices`, { device_id: deviceId, attached_by: 'x' }, 404); // ไม่ใช่อุปกรณ์ของสหกรณ์
    await call(trucker.token, 'POST', `/logistics${S}/devices`, { device_id: deviceId, attached_by: 'ฝ่ายรถ' }, 201);
    await call(trucker.token, 'POST', `/logistics${S}/devices`, { device_id: deviceId, attached_by: 'ฝ่ายรถ' }, 409);
    await call(null, 'POST', '/logistics-iot/readings', { lat: 14, lng: 100, temp_c: 4 }, 409, { 'X-Device-Key': key }); // ยังไม่ออกรถ
    await call(null, 'POST', '/logistics-iot/readings', { temp_c: 4 }, 401, { 'X-Device-Key': `lk_${'0'.repeat(48)}` });
  });

  const t0 = Date.now() - 2 * 3600000;
  await t.test('dispatch, then device + phone GPS and temperatures; one excursion opens exactly one Temperature exception', async () => {
    await call(trucker.token, 'POST', `/logistics${S}/dispatch`, { dispatched_by: 'นายขับ ดี' });
    await db.query('UPDATE logistics.shipment SET dispatched_at = $2 WHERE shipment_id = $1', [ship, new Date(t0)]);
    const at = (m) => new Date(t0 + m * 60000).toISOString();
    const r1 = await call(null, 'POST', '/logistics-iot/readings', { readings: [
      { lat: 14.88, lng: 103.49, temp_c: 4.0, recorded_at: at(5) },
      { lat: 14.95, lng: 103.40, temp_c: 5.0, recorded_at: at(15) },
      { lat: 15.05, lng: 103.30, temp_c: 9.5, recorded_at: at(25) },
      { lat: 15.15, lng: 103.20, temp_c: 7.0, recorded_at: at(35) },
      { temp_c: 4.0, recorded_at: at(-60) }, // ก่อนออกรถ — ข้าม
    ] }, 200, { 'X-Device-Key': key });
    assert.deepEqual([r1.positions, r1.temperatures, r1.skipped], [4, 4, 1]);
    assert.ok(r1.exception_id);
    const again = await call(null, 'POST', '/logistics-iot/readings', { readings: [{ lat: 15.15, lng: 103.20, temp_c: 7.0, recorded_at: at(35) }, { temp_c: 11, recorded_at: at(45) }] }, 200, { 'X-Device-Key': key });
    assert.equal(again.positions, 0); // ซ้ำเวลาเดิม
    assert.equal(again.exception_id, null); // เรื่องเดิมยังเปิดอยู่
    const ph = await call(trucker.token, 'POST', `/logistics${S}/positions`, { positions: [{ lat: 15.2, lng: 103.1, accuracy_m: 12, speed_kmh: 70, recorded_at: at(50) }, { lat: 15.25, lng: 103.05, recorded_at: at(55) }], recorded_by: 'นายขับ ดี' }, 201);
    assert.equal(ph.accepted, 2);
    await call(trucker.token, 'POST', `/logistics${S}/positions`, { lat: 200, lng: 103 }, 400);
    const m = await call(trucker.token, 'POST', `/logistics${S}/temperatures`, { temp_c: 6.2, recorded_by: 'นายขับ ดี', note: 'อ่านจากหน้าจอตู้', recorded_at: at(60) }, 201);
    assert.equal(m.accepted, 1);
    const exc = (await db.query(`SELECT exception_type, reported_by, description FROM logistics.shipment_exception WHERE shipment_id = $1`, [ship])).rows;
    assert.equal(exc.length, 1);
    assert.equal(exc[0].exception_type, 'Temperature');
    assert.match(exc[0].description, /11°C|9\.5°C/);
    assert.match(exc[0].description, /2–8°C/);
  });

  await t.test('CSV from a data logger: Thai BE timestamps, window filter, duplicate file refused', async () => {
    const rows = [['No', 'Date Time', 'Temperature (°C)']];
    for (let i = 0; i < 12; i += 1) rows.push([i + 1, thaiStamp(t0 + (62 + i * 5) * 60000), (4 + (i % 3) * 0.5).toFixed(1)]);
    rows.push([99, thaiStamp(t0 - 10 * 3600000), '25.0']); // นอกช่วงเที่ยว
    const csv = rows.map((r) => r.join(',')).join('\n');
    const up = await call(coop.token, 'POST', `/coop/logistics${S}/temperatures/upload`, { file_name: 'logger-0001.csv', csv, uploaded_by: 'เจ้าหน้าที่ห้องเย็น' }, 201);
    assert.deepEqual([up.total_rows, up.accepted, up.outside_window], [13, 12, 1]);
    await call(coop.token, 'POST', `/coop/logistics${S}/temperatures/upload`, { file_name: 'logger-0001.csv', csv, uploaded_by: 'เจ้าหน้าที่ห้องเย็น' }, 409);
    await call(coop.token, 'POST', `/coop/logistics${S}/temperatures/upload`, { csv: 'a,b\n1,2', uploaded_by: 'x' }, 400);
  });

  await t.test('tracking view (coop and carrier) summarises route and cold chain', async () => {
    const v = await call(coop.token, 'GET', `/coop/logistics${S}/tracking`);
    assert.equal(v.summary.gps.points, 6);
    assert.ok(v.summary.gps.distance_km > 30, String(v.summary.gps.distance_km));
    assert.deepEqual(v.summary.gps.sources.sort(), ['device', 'driver_app']);
    assert.equal(v.summary.temperature.verdict, 'excursion');
    assert.equal(v.summary.temperature.max, 11);
    assert.ok(v.summary.temperature.minutes_out_of_range >= 10);
    assert.deepEqual(v.summary.temperature.sources.sort(), ['device', 'file', 'manual']);
    assert.equal(v.devices.length, 1);
    assert.equal(v.uploads.length, 1);
    assert.equal(v.manual_temperatures[0].note, 'อ่านจากหน้าจอตู้');
    assert.equal(v.track.length, 6);
    const c = await call(trucker.token, 'GET', `/logistics${S}/tracking`);
    assert.equal(c.my_devices.length, 1);
    assert.equal(c.my_devices[0].in_use, true);
    assert.equal(c.scope, 'carrier');
  });

  await t.test('after delivery: device is detached on its next post, range is locked, late manual entry still allowed', async () => {
    await call(trucker.token, 'POST', `/logistics${S}/pod`, { received_by: 'ปลายทาง', received_quantity_ton: 2, recorded_by: 'นายขับ ดี' }, 201);
    await call(null, 'POST', '/logistics-iot/readings', { lat: 15.3, lng: 103, temp_c: 5 }, 409, { 'X-Device-Key': key });
    const open = (await db.query('SELECT 1 FROM logistics.shipment_device WHERE device_id = $1 AND detached_at IS NULL', [deviceId])).rows;
    assert.equal(open.length, 0);
    await call(coop.token, 'POST', `/coop/logistics${S}/cold-chain`, { temp_min_c: 0, temp_max_c: 20, set_by: 'ผจก.' }, 409);
    await call(trucker.token, 'POST', `/logistics${S}/temperatures`, { temp_c: 5, recorded_by: 'นายขับ ดี', recorded_at: new Date(t0 + 70 * 60000).toISOString() }, 201);
    await call(trucker.token, 'POST', `/logistics${S}/positions`, { lat: 15.3, lng: 103 }, 409);
    const rot = await call(trucker.token, 'POST', `/logistics/tracking-devices/${deviceId}/rotate-key`, {});
    assert.notEqual(rot.api_key, key);
    await call(null, 'POST', '/logistics-iot/readings', { temp_c: 5 }, 401, { 'X-Device-Key': key });
    await call(trucker.token, 'POST', `/logistics/tracking-devices/${deviceId}/deactivate`, {});
    await call(null, 'POST', '/logistics-iot/readings', { temp_c: 5 }, 401, { 'X-Device-Key': rot.api_key });
  });

  await t.test('evidence is append-only for the app role', async () => {
    for (const sql of ['UPDATE logistics.temperature_reading SET temp_c = 3 WHERE shipment_id = $1', 'DELETE FROM logistics.position WHERE shipment_id = $1']) {
      await db.query('BEGIN');
      try {
        await db.query('SET LOCAL ROLE agrolink_app');
        await assert.rejects(db.query(sql, [ship]), /permission denied/);
      } finally { await db.query('ROLLBACK'); }
    }
  });
});
