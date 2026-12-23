/*
 * End-to-end: Provincial Portal ระยะ 4 ส่วนที่ 4 — โดเมนย่อยรายจังหวัด (grant_provincial_agent_p8.sql)
 *  - ส่วนกลางเปิด/ปิดโดเมนย่อย → หน้าเว็บสาธารณะ/พอร์ทัลตัวแทนได้ URL https://<ชื่อจังหวัด>.agrolinkthai.com เฉพาะจังหวัดที่เปิดและมีตัวแทน
 *  - CORS อนุญาตเฉพาะโดเมนย่อยที่เป็นชื่อจังหวัดจริง
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const signed = require('./helpers/signedContract');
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

test('ตัวแทนจังหวัด ระยะ 4 ส่วนที่ 4: เปิด/ปิดโดเมนย่อยรายจังหวัด + CORS', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `ps-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `ps-${port}`), OSRM_URL: '', CORS_ALLOWED_ORIGINS: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  async function call(token, method, p, body, expect = 200) {
    const res = await fetch(base + p, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`);
    return json;
  }
  const tag = crypto.randomBytes(3).toString('hex');
  const ADMIN = jwt.sign({ subjectType: 'platform' }, JWT_SECRET);
  const KB = 'KRABI'; const ST = 'SATUN';
  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = now(), ends_on = GREATEST(starts_on, current_date) WHERE province_code = ANY($1) AND status <> 'ended'`, [[KB, ST]]);
  await db.query('DELETE FROM provincial.subdomain WHERE province_code = ANY($1)', [[KB, ST]]);
  const id = crypto.randomUUID();
  await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code) VALUES ($1, 'ProvincialAgent', $2, $3, 'Verified', 'TH-81')`, [id, `ตัวแทนกระบี่ ${tag}`, `T${Date.now()}`.slice(0, 15)]);
  await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin')`, [id]);
  await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, 'ProvincialAgent', 'Verified')`, [id]);
  await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: KB, agent_org_id: id, status: 'active', starts_on: new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10) }), 201);
  const AT = jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET);

  // ---- 1) ยังไม่เปิด = ใช้หน้าแบบ path
  assert.equal((await call(null, 'GET', '/public/provinces/krabi')).subdomain_url, null);
  assert.equal((await call(ADMIN, 'POST', `/admin/provincial/provinces/${KB}/subdomain`, { enabled: 'yes' }, 400)).field, 'enabled');
  await call(ADMIN, 'POST', '/admin/provincial/provinces/NOWHERE/subdomain', { enabled: true }, 404);
  await call(AT, 'POST', `/admin/provincial/provinces/${KB}/subdomain`, { enabled: true }, 403);

  // ---- 2) เปิด → URL ในหน้าเว็บ รายการ 77 จังหวัด พอร์ทัลตัวแทน แอดมิน
  const on = await call(ADMIN, 'POST', `/admin/provincial/provinces/${KB}/subdomain`, { enabled: true });
  assert.deepEqual([on.enabled, on.url], [true, 'https://krabi.agrolinkthai.com']);
  assert.equal((await call(null, 'GET', '/public/provinces/krabi')).subdomain_url, 'https://krabi.agrolinkthai.com');
  assert.equal((await call(null, 'GET', '/public/provinces')).provinces.find((p) => p.slug === 'krabi').subdomain_url, 'https://krabi.agrolinkthai.com');
  assert.equal((await call(AT, 'GET', '/agent/me')).territories[0].subdomain_url, 'https://krabi.agrolinkthai.com');
  const ap = (await call(ADMIN, 'GET', '/admin/provincial/provinces')).provinces;
  assert.deepEqual([ap.find((p) => p.province_code === KB).subdomain_enabled, ap.find((p) => p.province_code === ST).subdomain_enabled], [true, false]);
  // จังหวัดที่ไม่มีตัวแทน: เปิดไว้ก็ไม่แสดง (โดเมนย่อยพาไปหน้า path)
  await call(ADMIN, 'POST', `/admin/provincial/provinces/${ST}/subdomain`, { enabled: true });
  assert.equal((await call(null, 'GET', '/public/provinces/satun')).subdomain_url, null);

  // ---- 3) ปิด
  await call(ADMIN, 'POST', `/admin/provincial/provinces/${KB}/subdomain`, { enabled: false });
  assert.equal((await call(null, 'GET', '/public/provinces/krabi')).subdomain_url, null);

  // ---- 4) CORS: เฉพาะโดเมนย่อยที่เป็นชื่อจังหวัดจริง
  const acao = async (origin) => (await fetch(`${base}/public/provinces`, { headers: { Origin: origin } })).headers.get('access-control-allow-origin');
  assert.equal(await acao('https://krabi.agrolinkthai.com'), 'https://krabi.agrolinkthai.com');
  assert.equal(await acao('https://nakhon-si-thammarat.agrolinkthai.com'), 'https://nakhon-si-thammarat.agrolinkthai.com');
  assert.equal(await acao('https://evil.agrolinkthai.com'), null);
  assert.equal(await acao('http://krabi.agrolinkthai.com'), null);
  assert.equal(await acao('https://krabi.agrolinkthai.com.evil.example'), null);
  await db.query('DELETE FROM provincial.subdomain WHERE province_code = ANY($1)', [[KB, ST]]);
});
