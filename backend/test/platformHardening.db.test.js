/*
 * End-to-end ข้อ 2–4: ไฟล์/รูปไปที่ S3 (R2) จำลอง, รูป base64 เดิมย้ายออกจากฐานข้อมูล, CORS + headers, งานตั้งเวลาไม่รันซ้ำ
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง (grant_media_storage.sql)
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

test('object storage (R2/S3), media URLs instead of base64, CORS allowlist, security headers, single-runner jobs', { skip: SKIP, timeout: 120000 }, async (t) => {
  /* eslint-disable global-require */
  const { Client } = require('pg');
  const jwt = require('jsonwebtoken');
  /* eslint-enable global-require */
  const db = new Client();
  await db.connect();

  const objects = new Map();
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (!/^AWS4-HMAC-SHA256 Credential=AKIDTEST\//.test(String(req.headers.authorization))) { res.statusCode = 403; res.end(); return; }
      const key = decodeURIComponent(req.url);
      if (req.method === 'PUT') { objects.set(key, Buffer.concat(chunks)); res.end(); return; }
      if (!objects.has(key)) { res.statusCode = 404; res.end(); return; }
      res.end(req.method === 'HEAD' ? undefined : objects.get(key));
    });
  });
  await new Promise((r) => { mock.listen(0, '127.0.0.1', r); });
  const S3ENV = {
    S3_ENDPOINT: `http://127.0.0.1:${mock.address().port}`, S3_BUCKET: 'agrolink', S3_ACCESS_KEY_ID: 'AKIDTEST', S3_SECRET_ACCESS_KEY: 'secret', S3_PREFIX: 'e2e/',
  };

  const JWT_SECRET = `ph-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, ...S3ENV, PORT: String(port), JWT_SECRET, NODE_ENV: 'test', STORAGE_ROOT: path.join(os.tmpdir(), `ph-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); mock.close(); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200, headers = {}) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`);
    return { json, res };
  }
  const tag = crypto.randomBytes(3).toString('hex');
  const org = async (type, orgType = type) => {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1,$2,$3,$4,'Verified','TH-40')`,
      [id, orgType, `${type} ${tag}`, `P${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20)]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization',$1,'org.admin')`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1,$2,'Verified')`, [id, type]);
    await db.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2)', [id, `V${id.slice(0, 12)}`]);
    return { id, token: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  };
  const machinery = await org('MachineryService');
  const biomass = await org('BiomassProducer', 'Buyer');
  const pngBytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.randomBytes(64)]);
  const png = `data:image/png;base64,${pngBytes.toString('base64')}`;

  await t.test('machinery photo goes to the bucket; the database keeps only a URL; the URL serves the image publicly', async () => {
    const { json } = await call(machinery.token, 'POST', '/machinery/photos', { photo_type: 'machinery', photo_data_url: png, caption: 'รถไถ' }, 201);
    assert.match(json.photo_data_url, new RegExp(`^${base}/media/[0-9a-f-]{36}\\.png$`));
    const row = (await db.query('SELECT photo_data_url FROM marketplace.vendor_photo WHERE photo_id = $1', [json.photo_id])).rows[0];
    assert.equal(row.photo_data_url, json.photo_data_url);
    assert.equal([...objects.values()].some((b) => b.equals(pngBytes)), true);
    const img = await fetch(json.photo_data_url);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.match(img.headers.get('cache-control'), /immutable/);
    assert.ok(Buffer.from(await img.arrayBuffer()).equals(pngBytes));
    assert.equal((await fetch(json.photo_data_url.replace('.png', '.jpg'))).status, 404);
    assert.equal((await fetch(`${base}/media/${crypto.randomUUID()}.png`)).status, 404);
    assert.equal((await fetch(`${base}/media/..%2F..%2Fetc%2Fpasswd`)).status, 404);
  });

  await t.test('photo fields reject markup and external URLs (stored XSS on the public biomass directory)', async () => {
    const bad = await call(biomass.token, 'PUT', '/biomass/profile', { description: 'x', cover_photo_data_url: 'x" onerror="alert(1)' }, 400);
    assert.equal(bad.json.error, 'invalid_photo_data_url');
    await call(biomass.token, 'PUT', '/biomass/profile', { cover_photo_data_url: 'https://evil.example/a.png' }, 400);
    const ok = await call(biomass.token, 'PUT', '/biomass/profile', { description: 'ฟางอัดก้อน', cover_photo_data_url: png });
    assert.match(ok.json.cover_photo_data_url, /\/media\/[0-9a-f-]{36}\.png$/);
    // ส่ง URL เดิมกลับมาตอนแก้ข้อมูลอื่น = เก็บรูปเดิม
    const again = await call(biomass.token, 'PUT', '/biomass/profile', { description: 'แก้คำอธิบาย', cover_photo_data_url: ok.json.cover_photo_data_url });
    assert.equal(again.json.cover_photo_data_url, ok.json.cover_photo_data_url);
  });

  await t.test('documents uploaded through /storage live in the bucket', async () => {
    const up = await call(machinery.token, 'POST', '/storage/upload', {
      purpose: 'kyb_document', filename: 'cert.pdf', content_type: 'application/pdf', file_base64: Buffer.from('%PDF-1.4 e2e').toString('base64'), uploaded_by: 'ทดสอบ',
    }, 201);
    const sp = (await db.query('SELECT storage_path FROM storage.file_object WHERE file_id = $1', [up.json.file_id])).rows[0].storage_path;
    assert.ok(objects.has(`/agrolink/e2e/${sp}`));
    const dl = await fetch(`${base}/storage/${up.json.file_id}`, { headers: { Authorization: `Bearer ${machinery.token}` } });
    assert.equal(dl.status, 200);
    assert.equal(Buffer.from(await dl.arrayBuffer()).toString(), '%PDF-1.4 e2e');
  });

  await t.test('legacy base64 photos are moved out of the database (idempotent, broken rows left alone)', async () => {
    const r1 = (await db.query(`INSERT INTO marketplace.vendor_photo (org_id, photo_type, photo_data_url) VALUES ($1,'service',$2) RETURNING photo_id`, [machinery.id, png])).rows[0].photo_id;
    const r2 = (await db.query(`INSERT INTO marketplace.vendor_photo (org_id, photo_type, photo_data_url) VALUES ($1,'service','data:image/gif;base64,R0lGOD') RETURNING photo_id`, [machinery.id])).rows[0].photo_id;
    const saved = { ...process.env };
    Object.assign(process.env, S3ENV, { PUBLIC_API_URL: 'https://api.example.test', JWT_SECRET });
    try {
      /* eslint-disable global-require */
      const media = require('../src/lib/media');
      const { withServiceRole } = require('../src/db/pool');
      /* eslint-enable global-require */
      const done = await media.migrateLegacy(withServiceRole, { log() {} });
      assert.ok(done['marketplace.vendor_photo'].moved >= 1);
      const v1 = (await db.query('SELECT photo_data_url FROM marketplace.vendor_photo WHERE photo_id = $1', [r1])).rows[0].photo_data_url;
      assert.match(v1, /^https:\/\/api\.example\.test\/media\/[0-9a-f-]{36}\.png$/);
      const v2 = (await db.query('SELECT photo_data_url FROM marketplace.vendor_photo WHERE photo_id = $1', [r2])).rows[0].photo_data_url;
      assert.equal(v2, 'data:image/gif;base64,R0lGOD'); // รูปแบบที่ไม่รองรับ: ไม่แตะ
      const again = await media.migrateLegacy(withServiceRole, { log() {} });
      assert.equal(again['marketplace.vendor_photo'].moved, 0);
      const img = await fetch(`${base}/media/${v1.split('/media/')[1]}`);
      assert.ok(Buffer.from(await img.arrayBuffer()).equals(pngBytes));
    } finally {
      process.env = saved;
    }
  });

  await t.test('CORS answers only AgroLink origins; security headers on every response', async () => {
    const pre = (origin) => fetch(`${base}/auth/methods`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,authorization' } });
    const good = await pre('https://www.agrolinkthai.com');
    assert.equal(good.headers.get('access-control-allow-origin'), 'https://www.agrolinkthai.com');
    assert.equal((await pre('https://agrolink-coop-hub.netlify.app')).headers.get('access-control-allow-origin'), 'https://agrolink-coop-hub.netlify.app');
    assert.equal((await pre('https://evil.example')).headers.get('access-control-allow-origin'), null);
    const { res } = await call(null, 'GET', '/health');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-powered-by'), null);
    // คำขอที่ไม่มี Origin (อุปกรณ์/LINE) ยังเรียกได้
    assert.equal((await fetch(`${base}/auth/methods`)).status, 200);
    const h = await call(null, 'GET', '/health');
    assert.equal(h.json.storage, 's3');
    const jobsStatus = await call(null, 'GET', '/health/jobs');
    assert.equal(jobsStatus.json.enabled, false); // NODE_ENV=test
  });

  await t.test('scheduled jobs run on one instance at a time (advisory lock)', async () => {
    const jobs = require('../src/lib/jobs'); // eslint-disable-line global-require
    const holder = new Client();
    await holder.connect();
    try {
      await holder.query('SELECT pg_advisory_lock(hashtext($1))', ['agrolink-job:e2e-lock']);
      let ran = 0;
      assert.equal(await jobs.runOnce('e2e-lock', async () => { ran += 1; }), 'skipped_locked');
      await holder.query('SELECT pg_advisory_unlock(hashtext($1))', ['agrolink-job:e2e-lock']);
      assert.equal(await jobs.runOnce('e2e-lock', async () => { ran += 1; }), 'ran');
      assert.equal(ran, 1);
      // งานที่ error ไม่ทำให้ระบบล้ม และบันทึกสาเหตุไว้
      assert.equal(await jobs.runOnce('e2e-fail', async () => { throw new Error('boom'); }), 'ran');
      const st = jobs.status().find((j) => j.name === 'e2e-fail');
      assert.equal(st.last_error.message, 'boom');
      // รอบที่ยังไม่เสร็จ ไม่เริ่มรอบใหม่ทับ
      let release;
      const slow = jobs.runOnce('e2e-slow', () => new Promise((r) => { release = r; }));
      await sleep(100);
      assert.equal(await jobs.runOnce('e2e-slow', async () => {}), 'skipped_running');
      release();
      assert.equal(await slow, 'ran');
    } finally {
      await holder.end();
      await require('../src/db/pool').pool.end(); // eslint-disable-line global-require
    }
  });
});
