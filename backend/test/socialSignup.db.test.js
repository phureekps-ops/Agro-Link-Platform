/*
 * End-to-end: สมัครและเข้าสู่ระบบด้วย LINE/Google (grant_auth_google_sg1.sql) — LINE และ Google จำลอง
 *  - เริ่มด้วย Google/LINE → ยืนยันเบอร์ → เลขสมาชิก · ครั้งต่อไปเข้าด้วยปุ่มเดิมโดยไม่ใช้ SMS
 *  - เบอร์ที่มีบัญชีแล้ว: ผูกกับบัญชีเดิม ไม่ออกเลขใหม่ · ผลแลกใช้ได้เฉพาะเบราว์เซอร์ที่เริ่ม
 *  - ยังไม่รัน SQL: ไม่มีปุ่ม Google · LINE และเบอร์มือถือใช้ได้ตามปกติ
 * รันเฉพาะ DAIRY_DB_TEST=1 กับฐานข้อมูลในเครื่อง
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const host = process.env.PGHOST || '';
const LOCAL = !process.env.DATABASE_URL && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host));
const SKIP = process.env.DAIRY_DB_TEST !== '1' ? 'set DAIRY_DB_TEST=1 to run (local test database only)'
  : (!LOCAL ? 'refusing to run: PGHOST must be a local database (and DATABASE_URL unset)' : false);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const digits = (n) => Array.from({ length: n }, () => crypto.randomInt(10)).join('');
const id13 = (first) => { const s = `${first}${digits(11)}`; const x = [...s].reduce((a, d, i) => a + Number(d) * (13 - i), 0); return `${s}${(11 - (x % 11)) % 10}`; };

test('สมัครและเข้าสู่ระบบด้วย LINE/Google', { skip: SKIP, timeout: 120000 }, async (t) => {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const db = new Client(); await db.connect();
  const SQL = (await db.query(`SELECT pg_get_constraintdef(oid) LIKE '%google%' AS ok FROM pg_constraint WHERE conname = 'login_identity_kind_check' AND conrelid = 'authn.login_identity'::regclass`)).rows[0].ok;
  const people = new Map(); let bad = {}; // code → { sub, name, email, nonce }
  const mock = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const f = new URLSearchParams(body); const p = people.get(f.get('code') || f.get('id_token')); res.setHeader('Content-Type', 'application/json');
      if (!p) { res.statusCode = 400; res.end('{"error":"invalid_grant"}'); return; }
      if (req.url === '/google') {
        if (f.get('client_secret') !== 'g-secret') { res.statusCode = 401; res.end('{"error":"invalid_client"}'); return; }
        const claims = { iss: 'https://accounts.google.com', aud: 'g-client', exp: Math.floor(Date.now() / 1000) + 600, nonce: p.nonce, sub: p.sub, name: p.name, email: p.email, email_verified: true, ...bad };
        res.end(JSON.stringify({ id_token: `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s` })); return;
      }
      if (req.url === '/oauth2/v2.1/token') { res.end(JSON.stringify({ id_token: f.get('code') })); return; }
      res.end(JSON.stringify({ sub: p.sub, name: p.name }));
    });
  });
  await new Promise((r) => { mock.listen(0, '127.0.0.1', r); }); const mb = `http://127.0.0.1:${mock.address().port}`;
  const port = 20000 + Math.floor(Math.random() * 20000); const base = `http://127.0.0.1:${port}`; const RET = 'http://localhost:8080/signup.html?ref=ABC';
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: String(port), NODE_ENV: 'test', JWT_SECRET: `sg-${crypto.randomBytes(8).toString('hex')}`, NATIONAL_ID_PEPPER: 'test-pepper-0123456789', AUTH_OTP_RESEND_S: '0', RATE_LIMIT_DISABLED: 'true',
    SMS_PROVIDER: 'log', AUTH_CALLBACK_BASE: base, LINE_LOGIN_CHANNEL_ID: 'l-client', LINE_LOGIN_CHANNEL_SECRET: 'l-secret', LINE_LOGIN_API_BASE: mb, MEMBER_GOOGLE_CLIENT_ID: 'g-client', MEMBER_GOOGLE_CLIENT_SECRET: 'g-secret', GOOGLE_OAUTH_TOKEN_URL: `${mb}/google` } });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  t.after(async () => { if (process.env.DAIRY_TEST_VERBOSE) console.log(log); srv.kill(); mock.close(); await db.end(); });
  for (let i = 0; i < 100 && !/listening on port/.test(log); i += 1) await sleep(100); // eslint-disable-line no-await-in-loop
  await db.query('DELETE FROM authn.otp_challenge');

  async function call(token, method, p, body, expect = 200, headers = {}) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const txt = await res.text(); let json; try { json = JSON.parse(txt); } catch { json = txt; }
    assert.equal(res.status, expect, `${method} ${p} → ${res.status} ${String(txt).slice(0, 300)}`); return json;
  }
  let ip = 0; const tag = `sg${crypto.randomBytes(3).toString('hex')}`; const newPhone = () => `08${digits(8)}`;
  async function otp(phone, purpose) {
    ip += 1; const r = await call(null, 'POST', '/auth/otp/request', { phone, purpose }, 200, { 'CF-Connecting-IP': `10.8.0.${ip}` });
    await sleep(60); const code = [...log.matchAll(new RegExp(`to=\\+66${phone.slice(1)} .*?: (\\d{6})`, 'g'))].pop()[1];
    return call(null, 'POST', '/auth/otp/verify', { challenge_id: r.challenge_id, code });
  }
  const newFlow = () => crypto.randomBytes(24).toString('hex');
  const person = (kind) => ({ kind, sub: kind === 'google' ? `1${digits(20)}` : `U${crypto.randomBytes(16).toString('hex')}`, name: `สมหญิง ${tag}`, email: `somying.${tag}@gmail.com` });
  /** กดปุ่ม → อนุญาต → กลับมาหน้าเดิม → ได้ค่าใน #… */
  async function through(who, mode, flow, token) {
    const { url } = await call(token, 'POST', `/auth/${who.kind}/start`, { mode, return_to: RET, flow }); const u = new URL(url); const code = crypto.randomBytes(6).toString('hex');
    people.set(code, { ...who, nonce: u.searchParams.get('nonce') }); assert.equal(u.searchParams.get('redirect_uri'), `${base}/auth/${who.kind}/callback`);
    const r = await fetch(`${base}/auth/${who.kind}/callback?code=${code}&state=${encodeURIComponent(u.searchParams.get('state'))}`, { redirect: 'manual' });
    assert.equal(r.status, 302); const loc = r.headers.get('location'); assert.ok(loc.startsWith(`${RET}#`)); return new URLSearchParams(loc.split('#')[1]);
  }
  const press = async (who, mode, { status = 200, token } = {}) => { const flow = newFlow(); const h = await through(who, mode, flow, token); return call(null, 'POST', '/auth/exchange', { code: h.get('al_code'), flow }, status); };
  const form = (o) => ({ member_type: 'individual', name: `สมหญิง ${tag}`, region_code: 'TH-44', businesses: ['M05'], consents: { terms: true, privacy: true }, ...o });
  const rows = async (code) => (await db.query(`SELECT i.kind, i.value, i.label FROM membership.member m JOIN authn.login_identity i ON i.subject_type = 'member' AND i.subject_id = m.member_id AND i.revoked_at IS NULL WHERE m.member_code = $1 ORDER BY i.kind`, [code])).rows;

  await t.test('ช่องทางที่เปิด และเงื่อนไขของปุ่ม', async () => {
    const m = await call(null, 'GET', '/auth/methods'); assert.deepEqual([m.phone_otp, m.line, m.google, m.social_signup], [true, true, SQL, true]);
    assert.equal((await call(null, 'POST', '/auth/line/start', { mode: 'signup', return_to: RET }, 400)).error, 'flow_required');
    if (!SQL) { assert.equal((await call(null, 'POST', '/auth/google/start', { mode: 'signup', return_to: RET, flow: newFlow() }, 503)).error, 'google_not_enabled'); return; }
    assert.equal((await call(null, 'POST', '/auth/google/start', { mode: 'login', return_to: RET }, 400)).error, 'flow_required');
    await call(null, 'POST', '/auth/google/start', { mode: 'login', return_to: 'https://evil.example.com/', flow: newFlow() }, 400);
    assert.equal((await fetch(`${base}/auth/google/callback?code=x&state=forged`, { redirect: 'manual' })).status, 400);
  });

  for (const kind of SQL ? ['google', 'line'] : ['line']) {
    // eslint-disable-next-line no-await-in-loop
    await t.test(`${kind}: สมัคร → ยืนยันเบอร์ → เลขสมาชิก → เข้าด้วยปุ่มเดิม → เปิดบริการแล้วยังเข้าได้`, async () => {
      const who = person(kind); assert.equal((await press(who, 'login', { status: 401 })).error, `${kind}_not_linked`);
      const s = (await press(who, 'signup')).signup; assert.deepEqual([s.kind, s.name, s.email], [kind, who.name, kind === 'google' ? who.email : '']);
      assert.equal((await db.query(`SELECT count(*)::int AS n FROM authn.exchange_code WHERE payload::text LIKE $1`, [`%${who.sub}%`])).rows[0].n, 0, 'แลกแล้วไม่เก็บชื่อและอีเมลค้างไว้');
      await call(null, 'POST', '/membership/register', form({ link_token: s.link_token }), 401); // ไม่ยืนยันเบอร์ = สมัครไม่ได้
      const phone = newPhone(); const v = await otp(phone, 'signup'); const r = await call(null, 'POST', '/membership/register', form({ signup_token: v.signup_token, link_token: s.link_token }));
      assert.equal(r.linked, kind); const ids = await rows(r.member_code); assert.deepEqual(ids.map((x) => x.kind), [kind, 'phone'].sort()); assert.equal(ids.find((x) => x.kind === kind).value, who.sub);
      const l = await press(who, 'login'); assert.equal(l.subject_type, 'member'); assert.equal((await call(l.access_token, 'GET', '/membership/me')).member.member_code, r.member_code);
      const again = await press(who, 'signup'); assert.equal(again.subject_type, 'member'); assert.equal(again.signup, undefined); // กดสมัครซ้ำ = เข้าบัญชีเดิม
      const list = (await call(l.access_token, 'GET', '/auth/identities')).identities; if (kind === 'google') { const g = list.find((x) => x.kind === 'google'); assert.match(g.label, /^Google som•••@gmail\.com$/); }
      const a = await call(l.access_token, 'POST', '/membership/activate', { id_number: id13('6'), trade_name: `ร้าน ${tag}`, district_code: 'TH-44-01' }); assert.equal(a.opened.length, 1);
      const o = await press(who, 'login'); assert.equal(o.subject_type, 'organization');
    });
  }

  const K = SQL ? 'google' : 'line';
  await t.test('เบอร์ที่มีบัญชีแล้ว: ผูกกับบัญชีเดิม · ไม่ผูกเอง · token ปลอมใช้ไม่ได้', async () => {
    const phone = newPhone(); const v = await otp(phone, 'signup'); const old = await call(null, 'POST', '/membership/register', form({ signup_token: v.signup_token })); assert.equal('linked' in old, false);
    const who = person(K); const s = (await press(who, 'signup')).signup; const v2 = await otp(phone, 'signup'); assert.equal(v2.person_exists, true); const tok = v2.existing.access_token;
    assert.equal((await rows(old.member_code)).length, 1);
    assert.equal((await call(tok, 'POST', '/auth/identities/link', { link_token: v2.signup_token }, 401)).error, 'link_expired'); await call(null, 'POST', '/auth/identities/link', { link_token: s.link_token }, 401);
    assert.deepEqual(await call(tok, 'POST', '/auth/identities/link', { link_token: s.link_token }), { linked: true, kind: K }); await call(tok, 'POST', '/auth/identities/link', { link_token: s.link_token });
    assert.equal((await rows(old.member_code)).length, 2); assert.equal((await press(who, 'login')).subject_id, tok && v2.existing.subject_id);
    // หมดเวลา/ปลอม: สมัครได้ แต่บอกว่ายังไม่ได้ผูก
    const v3 = await otp(newPhone(), 'signup'); const r = await call(null, 'POST', '/membership/register', form({ signup_token: v3.signup_token, link_token: 'x' })); assert.equal(r.linked, null); assert.equal((await rows(r.member_code)).length, 1);
  });

  await t.test('แลกผลได้เฉพาะเบราว์เซอร์ที่เริ่ม และครั้งเดียว · ผูกเพิ่มจากบัญชีที่เข้าอยู่', async () => {
    const who = person(K); const flow = newFlow(); const code = (await through(who, 'signup', flow)).get('al_code');
    for (const f of [undefined, newFlow()]) assert.equal((await call(null, 'POST', '/auth/exchange', { code, flow: f }, 400)).error, 'exchange_other_browser'); // eslint-disable-line no-await-in-loop
    assert.ok((await call(null, 'POST', '/auth/exchange', { code, flow })).signup); assert.equal((await call(null, 'POST', '/auth/exchange', { code, flow }, 400)).error, 'exchange_invalid');
    const v = await otp(newPhone(), 'signup'); const m = await call(null, 'POST', '/membership/register', form({ signup_token: v.signup_token })); const f2 = newFlow();
    const h = await through(who, 'bind', f2, m.session.access_token); assert.deepEqual(await call(null, 'POST', '/auth/exchange', { code: h.get('al_code'), flow: f2 }), { bound: true, kind: K });
    assert.equal((await rows(m.member_code)).length, 2);
  });

  if (SQL) {
    await t.test('Google: ตรวจผู้ออก ผู้รับ เวลา และ nonce ก่อนเชื่อ', async () => {
      for (const b of [{ iss: 'https://evil.example.com' }, { aud: 'other' }, { exp: 1 }, { nonce: 'other' }, { sub: 'a b' }]) { bad = b; const h = await through(person('google'), 'signup', newFlow()); assert.equal(h.get('al_error'), 'google_failed', JSON.stringify(b)); } // eslint-disable-line no-await-in-loop
      bad = { email_verified: false }; assert.equal((await press(person('google'), 'signup')).signup.email, ''); bad = {};
    });
  }
});
