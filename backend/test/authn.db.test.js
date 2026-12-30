/*
 * End-to-end: เข้าสู่ระบบจริง — real HTTP API + real PostgreSQL (grant_auth_login.sql) + LINE จำลอง
 *
 * รันเฉพาะเมื่อ DAIRY_DB_TEST=1 และ AUTH_DB_TEST=1 กับฐานข้อมูลในเครื่องเท่านั้น
 * (แยก flag เพราะการทดสอบนี้สร้างผู้ดูแลระบบรายบุคคลชั่วคราว ซึ่งทำให้ token รหัสกลางของไฟล์ทดสอบอื่น
 *  ใช้ไม่ได้ระหว่างนั้น — ให้รันไฟล์นี้แยก: AUTH_DB_TEST=1 DAIRY_DB_TEST=1 node --test test/authn.db.test.js)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ENABLED = process.env.DAIRY_DB_TEST === '1' && process.env.AUTH_DB_TEST === '1';
const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = !ENABLED ? 'set DAIRY_DB_TEST=1 AUTH_DB_TEST=1 to run (local test database only, run this file alone)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('real login: phone OTP, LINE Login, one-time legacy claim binding, account selection, recovery, per-admin accounts with TOTP MFA and audit, HMAC national IDs', { skip: SKIP, timeout: 180000 }, async (t) => {
  // eslint-disable-next-line global-require
  const { Client } = require('pg');
  const db = new Client();
  await db.connect();
  const A = require('../src/lib/authn'); // eslint-disable-line global-require

  // ---- LINE จำลอง: code → LINE userId · ตรวจว่า backend ส่ง nonce ที่ถูกต้อง
  const lineUsers = new Map();
  const lineNonces = new Map();
  const mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const f = new URLSearchParams(body);
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/oauth2/v2.1/token') {
        if (f.get('client_secret') !== 'line-secret' || !lineUsers.has(f.get('code'))) { res.statusCode = 400; res.end('{"error":"invalid_grant"}'); return; }
        res.end(JSON.stringify({ id_token: `idt.${f.get('code')}` }));
        return;
      }
      if (req.url === '/oauth2/v2.1/verify') {
        const code = String(f.get('id_token')).slice(4);
        if (f.get('client_id') !== '1650000000' || f.get('nonce') !== lineNonces.get(code)) { res.statusCode = 400; res.end('{"error":"invalid_request","error_description":"nonce"}'); return; }
        res.end(JSON.stringify({ sub: lineUsers.get(code), name: 'ผู้ใช้ LINE' }));
        return;
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((r) => { mock.listen(0, '127.0.0.1', r); });
  const mockBase = `http://127.0.0.1:${mock.address().port}`;

  // ไม่ให้มีผู้ดูแลค้างจากรอบก่อน (ฐานข้อมูลทดสอบเท่านั้น)
  await db.query('DELETE FROM authn.admin_action_log');
  await db.query('DELETE FROM authn.platform_admin');

  const port = 20000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: `au-test-${crypto.randomBytes(8).toString('hex')}`,
    SMS_PROVIDER: 'log', AUTH_OTP_RESEND_S: '1',
    LINE_LOGIN_CHANNEL_ID: '1650000000', LINE_LOGIN_CHANNEL_SECRET: 'line-secret', LINE_LOGIN_API_BASE: mockBase,
    LINE_LOGIN_AUTH_URL: 'https://access.line.me/oauth2/v2.1/authorize', AUTH_CALLBACK_BASE: base,
    NATIONAL_ID_PEPPER: `pepper-${crypto.randomBytes(12).toString('hex')}`, ADMIN_PASSCODE: 'shared-passcode-for-bootstrap',
    AUTH_LEGACY_CLAIM_LOGIN: '',
  };
  process.env.JWT_SECRET = env.JWT_SECRET; // ให้ lib ฝั่งทดสอบตรวจ token ได้
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => {
    if (process.env.DAIRY_TEST_VERBOSE) console.log(log);
    srv.kill();
    mock.close();
    await db.query('DELETE FROM authn.admin_action_log').catch(() => {});
    await db.query('DELETE FROM authn.platform_admin').catch(() => {});
    await db.end();
  });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100);
  assert.match(log, /listening on port/);

  const ip = `10.${crypto.randomInt(0, 255)}.${crypto.randomInt(0, 255)}.${crypto.randomInt(1, 254)}`;
  async function call(token, method, p, body, expect = 200, headers = {}) {
    const res = await fetch(base + p, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${txt.slice(0, 400)}`);
    return json;
  }
  const lastCode = async (phone) => {
    for (let i = 0; i < 50; i += 1) {
      const m = [...log.matchAll(new RegExp(`\\[sms:log\\] to=\\${phone} .*?(\\d{6})`, 'g'))].pop();
      if (m) return m[1];
      await sleep(50); // eslint-disable-line no-await-in-loop
    }
    throw new Error(`no OTP logged for ${phone}`);
  };
  async function otp(phone, purpose, extra = {}, token = null) {
    await sleep(1100); // AUTH_OTP_RESEND_S=1
    const before = log.length;
    const r = await call(token, 'POST', '/auth/otp/request', { phone, purpose, ...extra });
    assert.match(r.challenge_id, /^[0-9a-f-]{36}$/);
    for (let i = 0; i < 50 && !log.slice(before).includes(`to=${A.normalizePhone(phone)}`); i += 1) await sleep(50); // eslint-disable-line no-await-in-loop
    return { id: r.challenge_id, code: log.slice(before).includes(`to=${A.normalizePhone(phone)}`) ? await lastCode(A.normalizePhone(phone)) : null };
  }
  const rnd = () => String(crypto.randomInt(10000000, 99999999));
  const P1 = `08${rnd()}`;
  const P2 = `09${rnd()}`;
  const P3 = `06${rnd()}`;
  const tag = crypto.randomBytes(3).toString('hex');
  const nid = `1${String(crypto.randomInt(0, 1e12)).padStart(12, '0')}`;

  await t.test('methods reflect env', async () => {
    const m = await call(null, 'GET', '/auth/methods');
    assert.deepEqual(m, { phone_otp: true, line: true, google: false, social_signup: true, binding_required: true, legacy_claim_login: 'bind_only' });
  });

  let farmerId;
  await t.test('farmer registration stores an HMAC national ID (v2) and blocks the same ID twice', async () => {
    const r = await call(null, 'POST', '/auth/register', {
      full_name: `เกษตรกรทดสอบ ${tag}`, phone: `${P1.slice(0, 3)}-${P1.slice(3, 6)}-${P1.slice(6)}`, national_id: nid, region_code: 'TH-40', district_code: '4001',
    }, 201);
    farmerId = r.subject_id;
    assert.equal(r.login_methods.phone_otp, true);
    const row = (await db.query('SELECT national_id_hash, national_id_hash_v FROM identity.farmer WHERE farmer_id = $1', [farmerId])).rows[0];
    assert.equal(row.national_id_hash_v, 2);
    assert.notEqual(row.national_id_hash, crypto.createHash('sha256').update(nid).digest('hex'));
    assert.equal(row.national_id_hash, crypto.createHmac('sha256', env.NATIONAL_ID_PEPPER).update(crypto.createHash('sha256').update(nid).digest('hex')).digest('hex'));
    const dup = await call(null, 'POST', '/auth/register', { full_name: 'ซ้ำ', phone: `08${rnd()}`, national_id: nid, region_code: 'TH-40', district_code: '4001' }, 409);
    assert.equal(dup.error, 'national_id_already_registered');
  });

  await t.test('startup upgrade converts stored v1 hashes to v2 (HMAC of the old value)', async () => {
    // แถวที่ "ค้าง" รุ่น 1 จากก่อนตั้ง pepper → backend ตัวใหม่แปลงให้ตอนเริ่ม
    const old = crypto.createHash('sha256').update(`9${nid.slice(1)}`).digest('hex');
    const f = (await db.query(
      `INSERT INTO identity.farmer (full_name, phone, national_id_hash, region_code, auth_subject_id, status) VALUES ($1, $2, $3, 'TH-40', $4, 'active') RETURNING farmer_id`,
      [`เกษตรกรเก่า ${tag}`, `07${rnd()}`, old, `oidc|farmer-old-${tag}`],
    )).rows[0].farmer_id;
    const port2 = port + 1;
    const s2 = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...env, PORT: String(port2) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let l2 = '';
    s2.stdout.on('data', (d) => { l2 += d; });
    s2.stderr.on('data', (d) => { l2 += d; });
    try {
      for (let i = 0; i < 100; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        const r = (await db.query('SELECT national_id_hash, national_id_hash_v FROM identity.farmer WHERE farmer_id = $1', [f])).rows[0];
        if (r.national_id_hash_v === 2) {
          assert.equal(r.national_id_hash, crypto.createHmac('sha256', env.NATIONAL_ID_PEPPER).update(old).digest('hex'));
          return;
        }
        await sleep(100); // eslint-disable-line no-await-in-loop
      }
      assert.fail(`not upgraded: ${l2.slice(-500)}`);
    } finally {
      s2.kill();
    }
  });

  let farmerSession;
  await t.test('farmer signs in with the phone used at registration (OTP); wrong codes are counted; resend is rate limited', async () => {
    const c = await otp(P1, 'login');
    const again = await call(null, 'POST', '/auth/otp/request', { phone: P1, purpose: 'login' }, 429);
    assert.equal(again.error, 'otp_wait');
    const wrongCode = c.code === '000000' ? '111111' : '000000';
    const w = await call(null, 'POST', '/auth/otp/verify', { challenge_id: c.id, code: wrongCode }, 400);
    assert.deepEqual(w, { error: 'otp_wrong_code', attempts_left: 4 });
    farmerSession = await call(null, 'POST', '/auth/otp/verify', { challenge_id: c.id, code: c.code });
    assert.equal(farmerSession.subject_type, 'farmer');
    assert.equal(farmerSession.subject_id, farmerId);
    assert.equal(farmerSession.display_name, `เกษตรกรทดสอบ ${tag}`);
    await call(null, 'POST', '/auth/otp/verify', { challenge_id: c.id, code: c.code }, 400); // ใช้ซ้ำไม่ได้
    await call(farmerSession.access_token, 'GET', '/auth/session/current');
    const ids = await call(farmerSession.access_token, 'GET', '/auth/identities');
    assert.equal(ids.identities.length, 1);
    assert.equal(ids.identities[0].kind, 'phone');
    assert.match(ids.identities[0].label, /^0\d{2}-xxx-\d{4}$/);
    // เบอร์ที่ไม่มีบัญชี: ตอบเหมือนกันแต่ไม่ส่ง SMS และยืนยันไม่ได้
    const ghost = await otp(`08${rnd()}`, 'login');
    assert.equal(ghost.code, null);
    await call(null, 'POST', '/auth/otp/verify', { challenge_id: ghost.id, code: '123456' }, 400);
  });

  await t.test('the farmer\'s generated legacy claim is retired once a real method is bound', async () => {
    const claim = (await db.query('SELECT auth_subject_id FROM identity.farmer WHERE farmer_id = $1', [farmerId])).rows[0].auth_subject_id;
    const r = await call(null, 'POST', '/auth/login', { external_subject_claim: claim }, 401);
    assert.equal(r.error, 'legacy_claim_retired');
  });

  // ---- หน่วยงาน (สหกรณ์) ที่มีแต่รหัสเดิม → ใช้รหัสเดิมผูกเบอร์ P1 (เบอร์เดียวกับเกษตรกร)
  const coopId = crypto.randomUUID();
  const coopClaim = `oidc|coop-${tag}`;
  await db.query(`INSERT INTO identity.organization (org_id, org_type, org_name, tax_id, kyb_status, region_code, auth_subject_id) VALUES ($1,'Cooperative',$2,$3,'Verified','TH-40',$4)`,
    [coopId, `สหกรณ์ทดสอบเข้าระบบ ${tag} จำกัด`, `A${Date.now()}${tag}`.slice(0, 20), coopClaim]);
  await db.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization',$1,'org.admin')`, [coopId]);
  await db.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1,'Cooperative','Verified')`, [coopId]);

  let coopSession;
  await t.test('legacy claim → bind_token only (no session); binding a phone retires the claim', async () => {
    const r = await call(null, 'POST', '/auth/login', { external_subject_claim: coopClaim }, 403);
    assert.equal(r.error, 'binding_required');
    assert.equal(r.display_name, `สหกรณ์ทดสอบเข้าระบบ ${tag} จำกัด`);
    assert.ok(!r.access_token);
    await call(r.bind_token, 'GET', '/auth/session/current', undefined, 401); // bind_token ไม่ใช่ access token
    await call(null, 'POST', '/auth/otp/request', { phone: P1, purpose: 'bind' }, 401); // ต้องมีผู้ผูก
    const c = await otp(P1, 'bind', { bind_token: r.bind_token });
    await call(null, 'POST', '/auth/otp/verify', { challenge_id: c.id, code: c.code }, 403); // ไม่ส่ง bind_token = ผูกให้ไม่ได้ (รหัสยังไม่ถูกใช้)
    coopSession = await call(null, 'POST', '/auth/otp/verify', { challenge_id: c.id, code: c.code, bind_token: r.bind_token });
    assert.equal(coopSession.bound, true);
    assert.equal(coopSession.subject_type, 'organization');
    assert.equal(coopSession.subject_id, coopId);
    assert.equal((await call(null, 'POST', '/auth/login', { external_subject_claim: coopClaim }, 401)).error, 'legacy_claim_retired');
  });

  await t.test('one phone, two accounts: choose an account, or let the portal filter by subject type', async () => {
    const c = await otp(P1, 'login');
    const r = await call(null, 'POST', '/auth/otp/verify', { challenge_id: c.id, code: c.code });
    assert.equal(r.select_required, true);
    assert.deepEqual(r.accounts.map((x) => x.subject_type).sort(), ['farmer', 'organization']);
    await call(null, 'POST', '/auth/select', { select_token: r.select_token, subject_type: 'organization', subject_id: crypto.randomUUID() }, 403);
    const s = await call(null, 'POST', '/auth/select', { select_token: r.select_token, subject_type: 'farmer', subject_id: farmerId });
    assert.equal(s.subject_id, farmerId);
    const c2 = await otp(P1, 'login');
    const o = await call(null, 'POST', '/auth/otp/verify', { challenge_id: c2.id, code: c2.code, subject_types: 'organization,organization_member' });
    assert.equal(o.subject_id, coopId);
  });

  // ---- เจ้าหน้าที่สหกรณ์ (สร้างผ่าน API) → ผูก LINE ด้วยรหัสเดิม → เข้าด้วย LINE
  let staff;
  await t.test('coop staff account gets an HMAC national ID too', async () => {
    staff = await call(coopSession.access_token, 'POST', '/coop/staff', { full_name: `เจ้าหน้าที่ ${tag}`, national_id: `3${nid.slice(1)}`, role_code: 'coop.manager', created_by: 'ผู้จัดการ' }, 201);
    const row = (await db.query('SELECT national_id_hash_v FROM identity.organization_member WHERE member_id = $1', [staff.member_id])).rows[0];
    assert.equal(row.national_id_hash_v, 2);
  });

  const lineSub = `U${crypto.randomBytes(16).toString('hex')}`;
  async function lineFlow(startBody, token, sub) {
    const st = await call(token, 'POST', '/auth/line/start', startBody);
    const u = new URL(st.url);
    assert.equal(u.origin + u.pathname, 'https://access.line.me/oauth2/v2.1/authorize');
    assert.equal(u.searchParams.get('client_id'), '1650000000');
    assert.equal(u.searchParams.get('redirect_uri'), `${base}/auth/line/callback`);
    assert.equal(u.searchParams.get('scope'), 'openid profile');
    const code = crypto.randomBytes(8).toString('hex');
    lineUsers.set(code, sub);
    lineNonces.set(code, u.searchParams.get('nonce'));
    const cb = await fetch(`${base}/auth/line/callback?code=${code}&state=${encodeURIComponent(u.searchParams.get('state'))}`, { redirect: 'manual' });
    assert.equal(cb.status, 302);
    const loc = new URL(cb.headers.get('location'));
    assert.equal(loc.origin + loc.pathname + loc.search, startBody.return_to.split('#')[0]);
    return new URLSearchParams(loc.hash.slice(1));
  }
  const RET = 'http://localhost:8765/coop/index.html?next=dairy.html';

  let staffSession;
  await t.test('LINE: bind with the legacy claim, then sign in with LINE; exchange codes are single-use', async () => {
    const r = await call(null, 'POST', '/auth/login', { external_subject_claim: staff.auth_subject_id }, 403);
    await call(null, 'POST', '/auth/line/start', { mode: 'login', return_to: 'https://evil.example.com/x' }, 400);
    await call(null, 'POST', '/auth/line/start', { mode: 'login', return_to: RET }, 400, { Origin: 'http://localhost:9999' }); // origin ต้องตรงกับหน้าที่เรียก
    const h = await lineFlow({ mode: 'bind', return_to: RET, bind_token: r.bind_token }, null, lineSub);
    const bound = await call(null, 'POST', '/auth/exchange', { code: h.get('al_code') });
    assert.equal(bound.bound, true);
    assert.equal(bound.subject_type, 'organization_member');
    await call(null, 'POST', '/auth/exchange', { code: h.get('al_code') }, 400);
    const h2 = await lineFlow({ mode: 'login', return_to: RET, subject_types: 'organization,organization_member' }, null, lineSub);
    staffSession = await call(null, 'POST', '/auth/exchange', { code: h2.get('al_code') });
    assert.equal(staffSession.subject_id, staff.member_id);
    assert.equal(staffSession.display_name, `เจ้าหน้าที่ ${tag}`);
    const h3 = await lineFlow({ mode: 'login', return_to: RET }, null, `U${crypto.randomBytes(16).toString('hex')}`);
    assert.equal((await call(null, 'POST', '/auth/exchange', { code: h3.get('al_code') }, 401)).error, 'line_not_linked');
    // ผู้ใช้กดยกเลิกที่หน้า LINE
    const st = await call(null, 'POST', '/auth/line/start', { mode: 'login', return_to: RET });
    const cancel = await fetch(`${base}/auth/line/callback?error=access_denied&state=${encodeURIComponent(new URL(st.url).searchParams.get('state'))}`, { redirect: 'manual' });
    assert.match(cancel.headers.get('location'), /#al_error=line_cancelled$/);
    assert.equal((await fetch(`${base}/auth/line/callback?code=x&state=forged`, { redirect: 'manual' })).status, 400);
  });

  await t.test('account security: add a phone while signed in, keep at least one method', async () => {
    let ids = await call(staffSession.access_token, 'GET', '/auth/identities');
    assert.equal(ids.identities.length, 1);
    assert.equal((await call(staffSession.access_token, 'POST', `/auth/identities/${ids.identities[0].identity_id}/revoke`, {}, 409)).error, 'last_identity');
    const c = await otp(P2, 'bind', {}, staffSession.access_token);
    const r = await call(staffSession.access_token, 'POST', '/auth/otp/verify', { challenge_id: c.id, code: c.code });
    assert.deepEqual(Object.keys(r).sort(), ['bound', 'kind', 'phone_masked']);
    ids = await call(staffSession.access_token, 'GET', '/auth/identities');
    assert.equal(ids.identities.length, 2);
    const line = ids.identities.find((x) => x.kind === 'line');
    assert.equal(line.label, `LINE ••••${lineSub.slice(-4)}`);
    await call(staffSession.access_token, 'POST', `/auth/identities/${line.identity_id}/revoke`, {});
    const h = await lineFlow({ mode: 'login', return_to: RET }, null, lineSub);
    assert.equal((await call(null, 'POST', '/auth/exchange', { code: h.get('al_code') }, 401)).error, 'line_not_linked');
  });

  // ---- ผู้ดูแลระบบรายบุคคล
  const totpAt = (secret, stepOffset = 0) => A.hotp(A.base32Decode(secret), A.totpStep() + stepOffset);
  let admin1; let secret1;
  await t.test('admin bootstrap: passcode works only until the first named admin exists', async () => {
    const st = await call(null, 'GET', '/auth/admin/status');
    assert.deepEqual(st, { migrated: true, bootstrap_required: true, passcode_login: true });
    const legacy = await call(null, 'POST', '/auth/admin-login', { passcode: env.ADMIN_PASSCODE });
    await call(legacy.access_token, 'GET', '/admin/provinces');
    await call(null, 'POST', '/auth/admin/bootstrap', { passcode: 'wrong', email: 'ops1@example.com', display_name: 'ผู้ดูแลหนึ่ง', password: 'first-admin-password' }, 401);
    await call(null, 'POST', '/auth/admin/bootstrap', { passcode: env.ADMIN_PASSCODE, email: 'ops1@example.com', display_name: 'ผู้ดูแลหนึ่ง', password: 'short' }, 400);
    const en = await call(null, 'POST', '/auth/admin/bootstrap', { passcode: env.ADMIN_PASSCODE, email: 'Ops1@Example.com', display_name: 'ผู้ดูแลหนึ่ง', password: 'first-admin-password' }, 201);
    assert.equal(en.mfa_enroll_required, true);
    assert.match(en.qr_svg, /^<svg/);
    secret1 = en.secret;
    await call(null, 'POST', '/auth/admin/enroll', { enroll_token: en.enroll_token, code: totpAt(secret1, 5) }, 401);
    admin1 = await call(null, 'POST', '/auth/admin/enroll', { enroll_token: en.enroll_token, code: totpAt(secret1) });
    assert.equal(admin1.email, 'ops1@example.com');
    assert.equal(admin1.subject_type, 'platform');
    await call(null, 'POST', '/auth/admin/bootstrap', { passcode: env.ADMIN_PASSCODE, email: 'x@example.com', display_name: 'xx', password: 'another-long-password' }, 409);
    assert.equal((await call(null, 'POST', '/auth/admin-login', { passcode: env.ADMIN_PASSCODE }, 410)).error, 'passcode_login_disabled');
    assert.equal((await call(legacy.access_token, 'GET', '/admin/provinces', undefined, 401)).error, 'admin_reauth_required');
    await call(admin1.access_token, 'GET', '/admin/provinces');
  });

  await t.test('admin login = password + TOTP; a used code cannot be replayed', async () => {
    await call(null, 'POST', '/auth/admin/login', { email: 'nobody@example.com', password: 'whatever-password' }, 401);
    const s = await call(null, 'POST', '/auth/admin/login', { email: 'ops1@example.com', password: 'first-admin-password' });
    assert.equal(s.mfa_required, true);
    await call(s.mfa_token, 'GET', '/admin/provinces', undefined, 401);
    await call(null, 'POST', '/auth/admin/mfa', { mfa_token: s.mfa_token, code: totpAt(secret1) }, 401); // step นี้ใช้ไปแล้วตอน enroll
    admin1 = await call(null, 'POST', '/auth/admin/mfa', { mfa_token: s.mfa_token, code: totpAt(secret1, 1) });
    assert.ok(admin1.access_token);
  });

  let admin2Id; let temp2; let admin2;
  await t.test('second admin: temporary password, forced enrollment and password change; every change is logged per admin', async () => {
    const created = await call(admin1.access_token, 'POST', '/auth/admin/accounts', { email: 'ops2@example.com', display_name: 'ผู้ดูแลสอง', duties: ['owner'] }, 201);
    admin2Id = created.admin_id;
    temp2 = created.temp_password;
    await call(admin1.access_token, 'POST', '/auth/admin/accounts', { email: 'ops2@example.com', display_name: 'ซ้ำ', duties: ['viewer'] }, 409);
    const l = await call(null, 'POST', '/auth/admin/login', { email: 'ops2@example.com', password: temp2 });
    assert.equal(l.mfa_enroll_required, true);
    admin2 = await call(null, 'POST', '/auth/admin/enroll', { enroll_token: l.enroll_token, code: totpAt(l.secret) });
    assert.equal(admin2.must_change_password, true);
    assert.equal((await call(admin2.access_token, 'GET', '/admin/provinces', undefined, 403)).error, 'password_change_required');
    assert.equal((await call(admin2.access_token, 'GET', '/auth/admin/me')).must_change_password, true);
    await call(admin2.access_token, 'POST', '/auth/admin/password', { current_password: 'wrong-wrong-wrong', new_password: 'second-admin-password' }, 401);
    await call(admin2.access_token, 'POST', '/auth/admin/password', { current_password: temp2, new_password: 'second-admin-password' });
    await call(admin2.access_token, 'GET', '/admin/provinces');
    const acts = await call(admin1.access_token, 'GET', '/auth/admin/actions');
    const create = acts.find((a) => a.path === '/auth/admin/accounts' && a.method === 'POST' && a.status === 201);
    assert.equal(create.email, 'ops1@example.com');
    const pw = acts.find((a) => a.path === '/auth/admin/password' && a.status === 200);
    assert.equal(pw.email, 'ops2@example.com');
    assert.ok(acts.some((a) => a.method === 'LOGIN' && a.email === 'ops1@example.com'));
    assert.ok(acts.some((a) => a.method === 'BOOTSTRAP'));
  });

  await t.test('lockout after 5 wrong passwords; another admin can unlock; deactivation takes effect immediately', async () => {
    for (let i = 0; i < 5; i += 1) await call(null, 'POST', '/auth/admin/login', { email: 'ops2@example.com', password: `wrong-password-${i}` }, 401); // eslint-disable-line no-await-in-loop
    const locked = await call(null, 'POST', '/auth/admin/login', { email: 'ops2@example.com', password: 'second-admin-password' }, 423);
    assert.ok(locked.retry_after > 800);
    await call(admin1.access_token, 'POST', `/auth/admin/accounts/${admin2Id}/unlock`, {});
    assert.equal((await call(null, 'POST', '/auth/admin/login', { email: 'ops2@example.com', password: 'second-admin-password' })).mfa_required, true);
    await call(admin1.access_token, 'POST', `/auth/admin/accounts/${admin1.admin_id}/deactivate`, {}, 409);
    await call(admin1.access_token, 'POST', `/auth/admin/accounts/${admin2Id}/deactivate`, {});
    assert.equal((await call(admin2.access_token, 'GET', '/admin/provinces', undefined, 401)).error, 'admin_inactive');
    assert.equal((await call(null, 'POST', '/auth/admin/login', { email: 'ops2@example.com', password: 'second-admin-password' }, 401)).error, 'admin_inactive');
    await call(farmerSession.access_token, 'GET', '/auth/admin/accounts', undefined, 403);
  });

  await t.test('account recovery: admin issues a one-time code; old methods stop working; user binds a new phone', async () => {
    const found = await call(admin1.access_token, 'GET', `/auth/admin/subjects?q=${encodeURIComponent(`เกษตรกรทดสอบ ${tag}`)}`);
    const me = found.find((x) => x.subject_id === farmerId);
    assert.equal(me.identities, 1);
    await call(admin1.access_token, 'POST', '/auth/admin/recovery-codes', { subject_type: 'farmer', subject_id: farmerId, reason: '' }, 400);
    const rc = await call(admin1.access_token, 'POST', '/auth/admin/recovery-codes', { subject_type: 'farmer', subject_id: farmerId, reason: 'ทำโทรศัพท์หาย ยืนยันตัวตนที่สหกรณ์แล้ว' }, 201);
    assert.match(rc.code, /^RC-/);
    const r = await call(null, 'POST', '/auth/recovery', { code: rc.code.toLowerCase() });
    assert.equal(r.display_name, `เกษตรกรทดสอบ ${tag}`);
    await call(null, 'POST', '/auth/recovery', { code: rc.code }, 400);
    // เบอร์เดิม (P1) เข้าบัญชีเกษตรกรไม่ได้แล้ว เหลือแต่บัญชีสหกรณ์
    const c = await otp(P1, 'login');
    assert.equal((await call(null, 'POST', '/auth/otp/verify', { challenge_id: c.id, code: c.code })).subject_id, coopId);
    const c2 = await otp(P3, 'bind', { bind_token: r.bind_token });
    const s = await call(null, 'POST', '/auth/otp/verify', { challenge_id: c2.id, code: c2.code, bind_token: r.bind_token });
    assert.equal(s.subject_id, farmerId);
    const c3 = await otp(P3, 'login');
    assert.equal((await call(null, 'POST', '/auth/otp/verify', { challenge_id: c3.id, code: c3.code })).subject_id, farmerId);
    const acts = await call(admin1.access_token, 'GET', `/auth/admin/actions?admin_id=${admin1.admin_id}`);
    assert.ok(acts.some((a) => a.path === '/auth/admin/recovery-codes' && a.status === 201));
  });

  await t.test('no secrets leak: OTP codes and recovery codes are stored only as HMACs', async () => {
    const ch = (await db.query('SELECT code_hmac FROM authn.otp_challenge ORDER BY created_at DESC LIMIT 1')).rows[0];
    assert.match(ch.code_hmac, /^[0-9a-f]{64}$/);
    const a = (await db.query(`SELECT password_hash, totp_secret_enc FROM authn.platform_admin WHERE email = 'ops1@example.com'`)).rows[0];
    assert.match(a.password_hash, /^scrypt\$/);
    assert.ok(!a.totp_secret_enc.includes(secret1));
  });
});
