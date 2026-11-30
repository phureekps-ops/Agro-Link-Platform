/* ข้อ 2–4: ที่เก็บไฟล์ S3/R2, ความปลอดภัย HTTP, จำกัดจำนวนคำขอ — ทดสอบโดยไม่ต้องมีฐานข้อมูล */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const s3 = require('../src/lib/s3');
const H = require('../src/lib/httpSecurity');
const media = require('../src/lib/media');

const AWS = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', now: new Date('2013-05-24T00:00:00Z') };

test('SigV4 matches the AWS documented examples (GET with Range, PUT with payload)', () => {
  assert.equal(s3.sign({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' }, ...AWS }).signature,
    'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  assert.equal(s3.sign({
    method: 'PUT', url: 'https://examplebucket.s3.amazonaws.com/test%24file.text',
    headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' }, payloadHash: s3.sha256hex('Welcome to Amazon S3.'), ...AWS,
  }).signature, '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
  assert.equal(s3.config({}), null);
  const cfg = s3.config({ S3_ENDPOINT: 'https://acc.r2.cloudflarestorage.com/', S3_BUCKET: 'agrolink', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's', S3_PREFIX: 'prod/' });
  assert.equal(cfg.region, 'auto');
  assert.equal(s3.objectUrl(cfg, 'a b.png'), 'https://acc.r2.cloudflarestorage.com/agrolink/prod/a%20b.png');
});

/** S3 จำลองที่ตรวจลายเซ็นทุกคำขอด้วยคีย์ลับของตัวเอง */
function mockS3(secret) {
  const objects = new Map();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const auth = String(req.headers.authorization || '');
      const m = /Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})/.exec(auth);
      const fail = (code) => { res.statusCode = 403; res.end(`<Error><Code>${code}</Code></Error>`); };
      if (!m) return fail('MissingAuth');
      if (req.headers['x-amz-content-sha256'] !== s3.sha256hex(body)) return fail('BadDigest');
      const headers = {};
      m[4].split(';').filter((k) => !['host', 'x-amz-date', 'x-amz-content-sha256'].includes(k)).forEach((k) => { headers[k] = req.headers[k]; });
      const d = req.headers['x-amz-date'];
      const now = new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(9, 11)}:${d.slice(11, 13)}:${d.slice(13, 15)}Z`);
      const want = s3.sign({ method: req.method, url: `http://${req.headers.host}${req.url}`, headers, payloadHash: req.headers['x-amz-content-sha256'], accessKeyId: m[1], secretAccessKey: secret, region: m[3], now }).signature;
      if (want !== m[5]) return fail('SignatureDoesNotMatch');
      const key = decodeURIComponent(req.url);
      if (req.method === 'PUT') { objects.set(key, { body, type: req.headers['content-type'] }); res.end(); return undefined; }
      const o = objects.get(key);
      if (!o) { res.statusCode = 404; res.end('<Error><Code>NoSuchKey</Code></Error>'); return undefined; }
      res.setHeader('Content-Type', o.type || 'application/octet-stream');
      res.end(req.method === 'HEAD' ? undefined : o.body);
      return undefined;
    });
  });
  return { server, objects };
}

test('storage: R2/S3 driver stores, reads and lazily migrates files left on local disk', async (t) => {
  const { server, objects } = mockS3('mock-secret');
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-'));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; server.close(); });
  Object.assign(process.env, {
    STORAGE_ROOT: root, S3_ENDPOINT: `http://127.0.0.1:${server.address().port}`, S3_BUCKET: 'agrolink', S3_PREFIX: 'test/',
    S3_ACCESS_KEY_ID: 'AKIDTEST', S3_SECRET_ACCESS_KEY: 'mock-secret',
  });
  delete require.cache[require.resolve('../src/lib/storage')];
  const storage = require('../src/lib/storage'); // eslint-disable-line global-require
  assert.equal(storage.driverName(), 's3');
  const out = await storage.saveFile(Buffer.from('%PDF-1.4 hello'), { originalFilename: 'doc.pdf', contentType: 'application/pdf' });
  assert.match(out.storagePath, /^[0-9a-f-]{36}\.pdf$/);
  assert.ok(objects.has(`/agrolink/test/${out.storagePath}`));
  assert.equal(objects.get(`/agrolink/test/${out.storagePath}`).type, 'application/pdf');
  assert.equal((await storage.readFile(out.storagePath)).toString(), '%PDF-1.4 hello');
  assert.equal(fs.readdirSync(root).length, 0); // ไม่เขียนลงดิสก์
  // ไฟล์เก่าบนดิสก์ → อ่านได้และถูกอัปโหลดขึ้น bucket
  fs.writeFileSync(path.join(root, 'old.png'), 'legacy-bytes');
  assert.equal((await storage.readFile('old.png')).toString(), 'legacy-bytes');
  assert.ok(objects.has('/agrolink/test/old.png'));
  fs.writeFileSync(path.join(root, 'old2.jpg'), 'more');
  assert.equal(await storage.migrateLocalFiles({ log() {} }), 1);
  assert.equal(await storage.migrateLocalFiles({ log() {} }), 0);
  await assert.rejects(storage.readFile('missing.png'), (e) => e.code === 'ENOENT');
  // คีย์ผิด = ถูกปฏิเสธ
  process.env.S3_SECRET_ACCESS_KEY = 'wrong';
  await assert.rejects(storage.saveFile(Buffer.from('x'), { originalFilename: 'a.png', contentType: 'image/png' }), /s3_put_failed_403_SignatureDoesNotMatch/);
  delete require.cache[require.resolve('../src/lib/storage')];
});

test('media: accepts data: images and own URLs only; rejects external links and markup', async () => {
  const req = { get: (h) => ({ host: 'api.local:4000', 'x-forwarded-proto': 'http' }[h.toLowerCase()]), protocol: 'http' };
  const png = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')}`;
  assert.equal(await media.acceptImage(null, png, { req }), png); // ยังไม่ตั้ง bucket: เก็บแบบเดิม
  assert.equal(await media.acceptImage(null, '', { req }), null);
  await assert.rejects(media.acceptImage(null, '', { req, required: true }), (e) => e.expose.error === 'invalid_photo_data_url');
  await assert.rejects(media.acceptImage(null, 'x" onerror="alert(1)', { req }), (e) => e.status === 400);
  await assert.rejects(media.acceptImage(null, 'https://evil.example/media/00000000-0000-4000-8000-000000000000.png', { req }), (e) => e.status === 400);
  await assert.rejects(media.acceptImage(null, 'data:image/svg+xml;base64,PHN2Zz4=', { req }), (e) => e.status === 400);
  const own = 'http://api.local:4000/media/00000000-0000-4000-8000-000000000000.png';
  assert.equal(await media.acceptImage(null, own, { req }), own);
  assert.equal(await media.acceptImage(null, 'https://agrolink-backend-vhv6.onrender.com/media/00000000-0000-4000-8000-000000000000.webp', { req }), 'https://agrolink-backend-vhv6.onrender.com/media/00000000-0000-4000-8000-000000000000.webp');
  const big = `data:image/jpeg;base64,${Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64')}`;
  await assert.rejects(media.acceptImage(null, big, { req }), (e) => e.expose.error === 'photo_too_large');
});

test('CORS allowlist: AgroLink domains + env; localhost only outside production; wildcard escape hatch', () => {
  const prod = { NODE_ENV: 'production' };
  assert.equal(H.isAllowedOrigin('https://www.agrolinkthai.com', prod), true);
  assert.equal(H.isAllowedOrigin('https://agrolinkthai.com', prod), true);
  assert.equal(H.isAllowedOrigin('https://agrolink-coop-hub.netlify.app', prod), true);
  assert.equal(H.isAllowedOrigin('https://agrolink-dairy-platform.netlify.app', prod), true);
  assert.equal(H.isAllowedOrigin('https://agrolink-frontend.onrender.com', prod), false);
  assert.equal(H.isAllowedOrigin('https://evil.example', prod), false);
  assert.equal(H.isAllowedOrigin('http://www.agrolinkthai.com', prod), false);
  assert.equal(H.isAllowedOrigin('http://localhost:8765', prod), false);
  assert.equal(H.isAllowedOrigin('null', prod), false);
  assert.equal(H.isAllowedOrigin('http://localhost:8765', { NODE_ENV: 'development' }), true);
  assert.equal(H.isAllowedOrigin('https://portal.example.org', { ...prod, CORS_ALLOWED_ORIGINS: 'https://portal.example.org/, junk' }), true);
  assert.equal(H.allowAll({ CORS_ALLOWED_ORIGINS: ' * ' }), true);
});

test('client IP: Cloudflare header in production (X-Forwarded-For cannot spoof it)', () => {
  const req = (h, remote = '10.0.0.1') => ({ get: (n) => h[n.toLowerCase()], socket: { remoteAddress: remote } });
  const prod = { NODE_ENV: 'production' };
  assert.equal(H.clientIp(req({ 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.1.1.1, 104.22.0.1' }), prod), '203.0.113.9');
  assert.equal(H.clientIp(req({ 'x-forwarded-for': '1.1.1.1, 104.22.0.1' }), prod), '10.0.0.1');
  assert.equal(H.clientIp(req({ 'true-client-ip': '198.51.100.7' }), { ...prod, CLIENT_IP_HEADER: 'True-Client-IP' }), '198.51.100.7');
  assert.equal(H.clientIp(req({ 'x-forwarded-for': '1.1.1.1, 9.9.9.9' }), { NODE_ENV: 'development' }), '9.9.9.9');
});

test('rate limiter: per-IP buckets for auth/device/api, exemptions, 429 with Retry-After, window reset', () => {
  let now = 1000000;
  const env = { NODE_ENV: 'production', RATE_LIMIT_AUTH: '3', RATE_LIMIT_API: '5' };
  const rl = H.createRateLimiter({ now: () => now, env });
  const call = (method, p, ip = '203.0.113.1') => {
    const headers = {}; let status = 200; let body = null; let passed = false;
    const req = { method, path: p, get: (n) => ({ 'cf-connecting-ip': ip }[n.toLowerCase()]), socket: {} };
    const res = { set: (k, v) => { headers[k] = v; }, status: (s) => { status = s; return res; }, json: (b) => { body = b; return res; } };
    rl(req, res, () => { passed = true; });
    return { passed, status, headers, body };
  };
  for (let i = 0; i < 3; i += 1) assert.equal(call('POST', '/auth/login').passed, true);
  const blocked = call('POST', '/auth/login');
  assert.equal(blocked.passed, false);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error, 'rate_limited');
  assert.ok(Number(blocked.headers['Retry-After']) > 0);
  assert.equal(call('POST', '/auth/otp/request').passed, false); // ถังเดียวกัน
  assert.equal(call('POST', '/auth/login', '203.0.113.2').passed, true); // IP อื่นไม่โดน
  assert.equal(call('GET', '/auth/methods').passed, true); // GET ไปถัง api
  for (let i = 0; i < 10; i += 1) assert.equal(call('POST', '/line/webhook').passed, true); // ยกเว้น
  for (let i = 0; i < 20; i += 1) assert.equal(call('POST', '/dairy-iot/events').passed, true); // ถังอุปกรณ์ 1200/นาที
  assert.equal(H.bucketOf({ method: 'GET', path: '/health/jobs' }), null);
  now += 5 * 60e3;
  assert.equal(call('POST', '/auth/login').passed, true);
  assert.equal(H.createRateLimiter({ env: { NODE_ENV: 'test' } }).length, 3);
});

test('API security headers', () => {
  const headers = {};
  H.securityHeaders({}, { set: (o) => Object.assign(headers, o) }, () => {});
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(headers['X-Frame-Options'], 'DENY');
  assert.equal(headers['Cross-Origin-Resource-Policy'], 'cross-origin');
});
