/*
 * End-to-end: Provincial Portal ระยะ 4 ส่วนที่ 2 — ยินยอมแสดงชื่อบนหน้าเว็บจังหวัด + สมาชิกเด่น (grant_provincial_agent_p6.sql)
 *  - องค์กรให้/ถอนความยินยอมเอง (บัญชีองค์กรเท่านั้น) · บันทึกประวัติ
 *  - ตัวแทนเลือกสมาชิกเด่นได้เฉพาะรายที่ยินยอม อยู่ในจังหวัด และผ่าน KYB → ส่วนกลางอนุมัติพร้อมหน้าเว็บ
 *  - หน้าเว็บสาธารณะตรวจความยินยอม ณ เวลาที่เปิดดู (ถอน = หายทันที) · ไม่มีรหัสภายใน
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

test('ตัวแทนจังหวัด ระยะ 4 ส่วนที่ 2: ความยินยอมแสดงชื่อ → สมาชิกเด่น → อนุมัติ → หน้าเว็บ → ถอนความยินยอม', { skip: SKIP }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const db = new Client();
  await db.connect();
  const JWT_SECRET = `pl-${crypto.randomBytes(8).toString('hex')}`;
  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET, STORAGE_ROOT: path.join(os.tmpdir(), `pl-${port}`), OSRM_URL: '' },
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
  async function org(type, name, region, kyb = 'Verified') {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code, district_code) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, type, `${name} ${tag}`, `T${Date.now()}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20), kyb, region, `${region}-02`]);
    await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
    await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, type]);
    return { id, name: `${name} ${tag}`, tok: jwt.sign({ subjectType: 'organization', subjectId: id }, JWT_SECRET) };
  }
  const LP = 'LAMPHUN';
  await db.query(`UPDATE provincial.territory SET status = 'ended', ended_at = now(), ends_on = GREATEST(starts_on, current_date) WHERE province_code = $1 AND status <> 'ended'`, [LP]);
  await db.query(`UPDATE provincial.page SET published = NULL, draft = '{}'::jsonb, status = 'draft' WHERE province_code = $1`, [LP]);
  const A = await org('ProvincialAgent', 'ตัวแทนลำพูน', 'TH-51');
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  await call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code: LP, agent_org_id: A.id, status: 'active', starts_on: today }), 201);
  const O1 = await org('Mill', 'โรงสีป่าซาง', 'TH-51');
  const O2 = await org('Buyer', 'ร้านลำไยอบแห้ง', 'TH-51');
  const O3 = await org('Mill', 'โรงสีเชียงใหม่', 'TH-50');
  const O4 = await org('InputSupplier', 'ร้านปุ๋ยรอตรวจ', 'TH-51', 'Pending');

  // ---- 1) องค์กรให้ความยินยอมเอง
  let me = await call(O1.tok, 'GET', '/listing-consent');
  assert.deepEqual([me.consented, me.province_name_th, me.slug], [false, 'ลำพูน', 'lamphun']);
  assert.equal((await call(O1.tok, 'PUT', '/listing-consent', { consented: 'yes' }, 400)).field, 'consented');
  assert.equal((await call(O1.tok, 'PUT', '/listing-consent', { consented: true, tagline: 'x'.repeat(121) }, 400)).field, 'tagline');
  const STAFF = jwt.sign({ subjectType: 'organization_member', subjectId: crypto.randomUUID() }, JWT_SECRET);
  assert.equal((await call(STAFF, 'PUT', '/listing-consent', { consented: true }, 403)).error, 'owner_only');
  const FARMER = jwt.sign({ subjectType: 'farmer', subjectId: crypto.randomUUID() }, JWT_SECRET);
  assert.equal((await call(FARMER, 'GET', '/listing-consent', undefined, 403)).error, 'organization_only');
  await call(O1.tok, 'PUT', '/listing-consent', { consented: true, tagline: 'รับซื้อข้าวเปลือกหอมมะลิ สีข้าวกล้อง' });
  for (const o of [O3, O4]) await call(o.tok, 'PUT', '/listing-consent', { consented: true });
  me = await call(O1.tok, 'GET', '/listing-consent');
  assert.equal(me.consented, true);
  assert.ok(me.consented_at);

  // ---- 2) ตัวแทนเห็นเฉพาะรายที่ยินยอม + อยู่ในจังหวัด + ผ่าน KYB
  const pg = await call(A.tok, 'GET', `/agent/page?province=${LP}`);
  assert.deepEqual(pg.consenting.filter((x) => x.org_name.endsWith(tag)).map((x) => [x.org_name, x.tagline]), [[O1.name, 'รับซื้อข้าวเปลือกหอมมะลิ สีข้าวกล้อง']]);
  const mem = (await call(A.tok, 'GET', `/agent/members?province=${LP}&q=${encodeURIComponent(tag)}`)).members;
  assert.deepEqual(mem.map((m) => [m.org_name, m.listing_consent]).sort(), [[O2.name, null], [O1.name, true], [O4.name, true]].sort());
  const fail = await call(A.tok, 'PUT', '/agent/page', { province: LP, headline: 'AgroLink ลำพูน', featured: [O1.id, O2.id] }, 400);
  assert.deepEqual([fail.field, fail.not_consenting], ['featured', [O2.id]]);
  assert.equal((await call(A.tok, 'PUT', '/agent/page', { province: LP, headline: 'x', featured: ['nope'] }, 400)).field, 'featured');
  await call(A.tok, 'PUT', '/agent/page', { province: LP, headline: 'AgroLink ลำพูน — เมืองลำไย', featured: [O1.id] });
  await call(A.tok, 'POST', '/agent/page/submit', { province: LP });

  // ---- 3) ส่วนกลางเห็นชื่อสมาชิกเด่นก่อนอนุมัติ → หน้าเว็บ
  const pend = (await call(ADMIN, 'GET', '/admin/provincial/pages?status=pending')).pages.find((x) => x.province_code === LP);
  assert.deepEqual(pend.featured_names, [O1.name]);
  await call(ADMIN, 'POST', `/admin/provincial/pages/${LP}/approve`, {});
  let pub = await call(null, 'GET', '/public/provinces/lamphun');
  assert.deepEqual(pub.featured, [{ org_name: O1.name, org_type_th: 'โรงสี', district_code: 'TH-51-02', tagline: 'รับซื้อข้าวเปลือกหอมมะลิ สีข้าวกล้อง' }]);
  const dir = pub.directory.map((x) => x.org_name);
  assert.ok(dir.includes(O1.name) && !dir.includes(O2.name) && !dir.includes(O3.name) && !dir.includes(O4.name));
  assert.ok(!JSON.stringify(pub).includes(O1.id), 'ไม่มีรหัสภายในบนหน้าเว็บ');
  assert.equal('featured' in pub.page, false);

  // ---- 4) ถอนความยินยอม → หายทันที · ให้ใหม่ → กลับมา (ตามที่อนุมัติไว้) · มีประวัติ
  await call(O1.tok, 'PUT', '/listing-consent', { consented: false });
  pub = await call(null, 'GET', '/public/provinces/lamphun');
  assert.deepEqual([pub.featured, pub.directory.some((x) => x.org_name === O1.name)], [[], false]);
  assert.equal((await call(A.tok, 'PUT', '/agent/page', { province: LP, headline: 'AgroLink ลำพูน', featured: [O1.id] }, 400)).field, 'featured');
  await call(O1.tok, 'PUT', '/listing-consent', { consented: true });
  assert.equal((await call(null, 'GET', '/public/provinces/lamphun')).featured.length, 1);
  const logRows = (await db.query('SELECT consented FROM provincial.listing_consent_log WHERE org_id = $1 ORDER BY log_id', [O1.id])).rows.map((r) => r.consented);
  assert.deepEqual(logRows, [true, false, true]);
  me = await call(O1.tok, 'GET', '/listing-consent');
  assert.ok(me.withdrawn_at && me.consented);
});
