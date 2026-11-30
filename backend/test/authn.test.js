const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret';
const A = require('../src/lib/authn');
const sms = require('../src/lib/sms');
const N = require('../src/lib/nationalId');

test('phone numbers normalize to E.164 and match legacy farmer.phone formats', () => {
  assert.equal(A.normalizePhone('081-234-5678'), '+66812345678');
  assert.equal(A.normalizePhone('0812345678'), '+66812345678');
  assert.equal(A.normalizePhone('66812345678'), '+66812345678');
  assert.equal(A.normalizePhone('+66 81 234 5678'), '+66812345678');
  assert.equal(A.normalizePhone('021234567'), '+6621234567');
  assert.equal(A.normalizePhone('+14155550123'), '+14155550123');
  assert.equal(A.normalizePhone('12345'), null);
  assert.equal(A.normalizePhone(''), null);
  assert.equal(A.normalizePhone('abc'), null);
  assert.deepEqual(A.phoneMatchForms('+66812345678'), ['66812345678', '0812345678']);
  assert.equal(A.maskPhone('+66812345678'), '081-xxx-5678');
});

test('TOTP matches RFC 6238 vectors, tolerates ±30 s and refuses replay', () => {
  const secret = A.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(A.base32Decode(secret), Buffer.from('12345678901234567890'));
  const key = Buffer.from('12345678901234567890');
  assert.equal(A.hotp(key, A.totpStep(59 * 1000), 8), '94287082');
  assert.equal(A.hotp(key, A.totpStep(1111111109 * 1000), 8), '07081804');
  assert.equal(A.hotp(key, A.totpStep(1234567890 * 1000)), '005924');
  const now = 1234567890 * 1000;
  const step = A.totpStep(now);
  assert.equal(A.verifyTotp(secret, '005924', { nowMs: now }), step);
  assert.equal(A.verifyTotp(secret, '005924', { nowMs: now + 30000 }), step); // นาฬิกาเครื่องช้าไป 1 ช่วง
  assert.equal(A.verifyTotp(secret, '005924', { nowMs: now + 90000 }), null);
  assert.equal(A.verifyTotp(secret, '005924', { nowMs: now, lastStep: step }), null); // ใช้ซ้ำไม่ได้
  assert.equal(A.verifyTotp(secret, '12345', { nowMs: now }), null);
  const fresh = A.newTotpSecret();
  assert.match(fresh, /^[A-Z2-7]{32}$/);
  assert.match(A.otpauthUri(fresh, 'ops@example.com'), /^otpauth:\/\/totp\/AgroLink%20Admin:ops%40example\.com\?secret=[A-Z2-7]{32}&issuer=AgroLink%20Admin/);
});

test('passwords: scrypt hash verifies, wrong password fails, policy enforced', async () => {
  const h = await A.hashPassword('correct horse battery');
  assert.match(h, /^scrypt\$32768\$8\$1\$/);
  assert.equal(await A.verifyPassword('correct horse battery', h), true);
  assert.equal(await A.verifyPassword('correct horse batterY', h), false);
  assert.equal(await A.verifyPassword('x', 'not-a-hash'), false);
  assert.equal(A.checkPasswordPolicy('short'), 'password_too_short');
  assert.equal(A.checkPasswordPolicy('aaaaaaaaaaaaaa'), 'password_too_weak');
  assert.equal(A.checkPasswordPolicy('a-long-enough-pass'), null);
  assert.match(A.tempPassword(), /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
});

test('secret encryption round-trips and detects tampering', () => {
  const blob = A.encryptSecret('JBSWY3DPEHPK3PXP');
  assert.equal(A.decryptSecret(blob), 'JBSWY3DPEHPK3PXP');
  const parts = blob.split('.');
  parts[2] = Buffer.from('tampered').toString('base64url');
  assert.throws(() => A.decryptSecret(parts.join('.')));
});

test('aux tokens are typed and can never pass as access tokens', () => {
  // eslint-disable-next-line global-require
  const jwt = require('jsonwebtoken');
  const t = A.signAux('bind', { st: 'farmer', sid: 'x' }, '5m');
  assert.equal(A.verifyAux(t, 'bind').sid, 'x');
  assert.equal(A.verifyAux(t, 'select'), null);
  assert.throws(() => jwt.verify(t, process.env.JWT_SECRET));
  const s = A.issueSession('farmer', '00000000-0000-0000-0000-000000000001', { amr: ['otp'], displayName: 'ทดสอบ' });
  const p = jwt.verify(s.access_token, process.env.JWT_SECRET);
  assert.equal(p.typ, 'access');
  assert.deepEqual(p.amr, ['otp']);
  assert.equal(s.display_name, 'ทดสอบ');
  assert.equal(A.verifyAux(s.access_token, 'bind'), null);
});

test('recovery codes have a fixed, typo-tolerant format', () => {
  const c = A.recoveryCode();
  assert.match(c, /^RC-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(A.normalizeRecoveryCode(c.toLowerCase().replace(/-/g, ' ')), c);
  assert.equal(A.normalizeRecoveryCode('RC-1234'), null);
});

test('LINE return_to whitelist blocks open redirects', () => {
  const env = { ...process.env };
  try {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_ALLOWED_ORIGINS = 'https://portal.example.org, not a url';
    assert.equal(A.isAllowedReturn('https://www.agrolinkthai.com/coop/index.html?next=dairy.html'), true);
    assert.equal(A.isAllowedReturn('https://portal.example.org/login.html'), true);
    assert.equal(A.isAllowedReturn('https://evil.example.com/login.html'), false);
    assert.equal(A.isAllowedReturn('http://www.agrolinkthai.com/login.html'), false);
    assert.equal(A.isAllowedReturn('http://localhost:8765/login.html'), false);
    assert.equal(A.isAllowedReturn('javascript:alert(1)'), false);
    process.env.NODE_ENV = 'development';
    assert.equal(A.isAllowedReturn('http://localhost:8765/login.html'), true);
  } finally {
    process.env = env;
  }
});

test('login methods follow env: nothing set = legacy only; SMS log driver never in production', () => {
  const env = { ...process.env };
  try {
    for (const k of ['SMS_PROVIDER', 'LINE_LOGIN_CHANNEL_ID', 'LINE_LOGIN_CHANNEL_SECRET', 'AUTH_LEGACY_CLAIM_LOGIN']) delete process.env[k];
    assert.deepEqual(A.methods(), { phone_otp: false, line: false, binding_required: false, legacy_claim_login: 'allow' });
    process.env.LINE_LOGIN_CHANNEL_ID = '123';
    process.env.LINE_LOGIN_CHANNEL_SECRET = 's';
    assert.deepEqual(A.methods(), { phone_otp: false, line: true, binding_required: true, legacy_claim_login: 'bind_only' });
    process.env.AUTH_LEGACY_CLAIM_LOGIN = 'allow';
    assert.equal(A.methods().binding_required, false);
    process.env.SMS_PROVIDER = 'log';
    process.env.NODE_ENV = 'production';
    assert.equal(sms.configured(), false);
    process.env.NODE_ENV = 'test';
    assert.equal(sms.configured(), true);
    process.env.SMS_PROVIDER = 'thaibulksms';
    assert.equal(sms.configured(), false);
  } finally {
    process.env = env;
  }
});

test('SMS drivers build the provider requests (ThaiBulkSMS, Twilio)', async () => {
  const calls = [];
  const fake = async (url, opt) => { calls.push({ url, opt }); return { ok: true, status: 200, text: async () => '{}' }; };
  await sms.send('+66812345678', 'รหัส 123456', {
    env: { SMS_PROVIDER: 'thaibulksms', THAIBULKSMS_API_KEY: 'k', THAIBULKSMS_API_SECRET: 's', THAIBULKSMS_SENDER: 'AgroLink' }, fetchImpl: fake,
  });
  assert.equal(calls[0].url, 'https://api-v2.thaibulksms.com/sms');
  assert.equal(calls[0].opt.headers.Authorization, `Basic ${Buffer.from('k:s').toString('base64')}`);
  const f1 = new URLSearchParams(calls[0].opt.body);
  assert.equal(f1.get('msisdn'), '66812345678');
  assert.equal(f1.get('sender'), 'AgroLink');
  assert.equal(f1.get('message'), 'รหัส 123456');
  await sms.send('+66812345678', 'x', { env: { SMS_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_FROM: '+1555' }, fetchImpl: fake });
  assert.equal(calls[1].url, 'https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json');
  assert.equal(new URLSearchParams(calls[1].opt.body).get('To'), '+66812345678');
  const bad = async () => ({ ok: false, status: 401, text: async () => 'unauthorized' });
  await assert.rejects(sms.send('+66812345678', 'x', { env: { SMS_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_FROM: '+1' }, fetchImpl: bad }), /sms_provider_http_401/);
  await assert.rejects(sms.send('+66812345678', 'x', { env: {} }), /sms_not_configured/);
});

test('national ID: v2 = HMAC(pepper, v1) only once the migration is ready; candidates cover both', () => {
  const env = { NATIONAL_ID_PEPPER: 'a-pepper-that-is-long-enough' };
  const id = '1103700012345';
  const v1 = N.v1(id);
  assert.equal(v1, require('node:crypto').createHash('sha256').update(id).digest('hex'));
  N._state.schemaReady = false;
  assert.deepEqual(N.hash(id, env), { hash: v1, v: 1 }); // ยังไม่รัน migration = ยังเขียนรุ่น 1
  N._state.schemaReady = true;
  const h = N.hash(id, env);
  assert.equal(h.v, 2);
  assert.equal(h.hash, N.v2FromV1(v1, env.NATIONAL_ID_PEPPER));
  assert.notEqual(h.hash, v1);
  assert.deepEqual(N.candidates(id, env), [h.hash, v1]);
  assert.deepEqual(N.hash(id, { NATIONAL_ID_PEPPER: 'short' }), { hash: v1, v: 1 }); // pepper สั้นเกิน = ไม่ใช้
  N._state.schemaReady = false;
});
