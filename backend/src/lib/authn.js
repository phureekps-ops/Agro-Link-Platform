/**
 * เข้าสู่ระบบจริง — ฟังก์ชันพื้นฐานที่ไม่แตะฐานข้อมูล (ทดสอบได้โดยไม่ต้องมี DB)
 *
 *   - เบอร์มือถือ  : แปลงเป็น E.164 (+66…) และรูปแบบที่ใช้เทียบกับ identity.farmer.phone เดิม
 *   - คีย์ย่อย     : แยกคีย์ตามหน้าที่จาก JWT_SECRET / AUTH_ENCRYPTION_KEY (HMAC) — token ช่วย (bind/select/state)
 *                    เซ็นด้วยคีย์คนละตัวกับ access token จึงเอาไปใช้แทน access token ไม่ได้เลย
 *   - TOTP         : RFC 6238 (SHA-1, 30 วินาที, 6 หลัก) สำหรับ MFA ผู้ดูแลระบบ + base32
 *   - รหัสผ่าน     : scrypt (N=2^15, r=8, p=1) · เก็บเป็น scrypt$N$r$p$salt$hash
 *   - เข้ารหัสลับ  : AES-256-GCM สำหรับ TOTP secret ที่เก็บในฐานข้อมูล
 *   - ช่องทางที่เปิด: OTP เปิดเมื่อมี SMS_PROVIDER ที่ตั้งค่าครบ · LINE เปิดเมื่อมี LINE_LOGIN_CHANNEL_ID + SECRET
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

// member = สมาชิกที่สมัครแล้วแต่ยังไม่เปิดบริการ (grant_national_member_m2.sql) — เข้าได้เฉพาะหน้าสมาชิก ดู middleware/auth.js
const SUBJECT_TYPES = ['farmer', 'organization', 'organization_member', 'government_officer', 'member'];

function fail(status, error, extra) {
  const e = new Error(error);
  e.status = status;
  e.expose = { error, ...(extra || {}) };
  throw e;
}

// ---------------------------------------------------------------------------
// เบอร์มือถือ
// ---------------------------------------------------------------------------
/** '081-234-5678' / '0812345678' / '+66812345678' / '66812345678' → '+66812345678' · ไม่ถูกต้อง → null */
function normalizePhone(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  const digits = s.replace(/\D/g, '');
  if (!digits) return null;
  if (s.startsWith('+')) return /^[1-9][0-9]{7,14}$/.test(digits) ? `+${digits}` : null;
  if (/^0[0-9]{8,9}$/.test(digits)) return `+66${digits.slice(1)}`; // เบอร์ไทย 9–10 หลักขึ้นต้น 0
  if (/^66[0-9]{8,9}$/.test(digits)) return `+${digits}`;
  return null;
}
/** รูปแบบตัวเลขล้วนที่ใช้เทียบกับ identity.farmer.phone (เก็บแบบไหนก็ได้ เช่น 081-234-5678) */
function phoneMatchForms(e164) {
  const d = String(e164 || '').replace(/\D/g, '');
  if (!d) return [];
  return d.startsWith('66') ? [d, `0${d.slice(2)}`] : [d];
}
/** แสดงแบบปิดบางส่วน: +66812345678 → 081-xxx-5678 */
function maskPhone(e164) {
  const d = String(e164 || '').replace(/\D/g, '');
  const local = d.startsWith('66') ? `0${d.slice(2)}` : d;
  if (local.length < 7) return local.replace(/.(?=.{2})/g, 'x');
  return `${local.slice(0, 3)}-xxx-${local.slice(-4)}`;
}

// ---------------------------------------------------------------------------
// คีย์ย่อยและ token ช่วย
// ---------------------------------------------------------------------------
function rootSecret() {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET not set');
  return s;
}
function subKey(label) {
  return crypto.createHmac('sha256', rootSecret()).update(`agrolink-authn:${label}`).digest();
}
function hmacHex(label, value) {
  return crypto.createHmac('sha256', subKey(label)).update(String(value)).digest('hex');
}
function safeEqualHex(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/** token ช่วย (ไม่ใช่ access token): typ = bind | select | line_state | admin_mfa | admin_enroll */
function signAux(typ, payload, expiresIn) {
  return jwt.sign({ ...payload, typ }, subKey('aux-token'), { expiresIn });
}
function verifyAux(token, typ) {
  if (!token || typeof token !== 'string') return null;
  try {
    const p = jwt.verify(token, subKey('aux-token'));
    return p.typ === typ ? p : null;
  } catch (e) {
    return null;
  }
}

function accessExpiry() {
  return process.env.JWT_EXPIRES_IN || '8h';
}
/** access token รูปแบบเดิมทุกอย่าง (subjectType/subjectId) + typ/amr — portal เดิมใช้ต่อได้ทันที */
function issueSession(subjectType, subjectId, { amr = [], displayName = null, extra = {} } = {}) {
  const claims = { subjectType, typ: 'access', amr, ...extra };
  if (subjectId) claims.subjectId = subjectId;
  const token = jwt.sign(claims, rootSecret(), { expiresIn: accessExpiry() });
  return {
    access_token: token,
    token_type: 'Bearer',
    expires_in: accessExpiry(),
    subject_type: subjectType,
    subject_id: subjectId || null,
    display_name: displayName,
  };
}

// ---------------------------------------------------------------------------
// รหัสสุ่ม
// ---------------------------------------------------------------------------
function otpCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}
/**
 * บัญชีสำหรับผู้ตรวจแอปของ Apple และ Google ซึ่งรับ SMS ไทยไม่ได้: APP_REVIEW_PHONE + APP_REVIEW_CODE (6 ตัว ไม่ใช่เลขเดาง่าย)
 * ใช้กับเบอร์เดียว เข้าได้เท่าที่บัญชีของเบอร์นั้นเข้าได้ · ลบค่าออกจาก Render เมื่อแอปผ่านการตรวจ
 */
function reviewCode(phone, env = process.env) {
  const p = normalizePhone(env.APP_REVIEW_PHONE || ''); const code = String(env.APP_REVIEW_CODE || '').trim();
  if (!p || p !== phone || !/^\d{6}$/.test(code) || new Set(code).size < 4 || '01234567890'.includes(code) || '09876543210'.includes(code)) return null;
  return code;
}
const RC_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ไม่มี 0/O/1/I
function recoveryCode() {
  const pick = () => RC_ALPHABET[crypto.randomInt(0, RC_ALPHABET.length)];
  const group = () => Array.from({ length: 4 }, pick).join('');
  return `RC-${group()}-${group()}-${group()}`;
}
function normalizeRecoveryCode(raw) {
  const s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^RC[A-Z0-9]{12}$/.test(s)) return null;
  const b = s.slice(2);
  return `RC-${b.slice(0, 4)}-${b.slice(4, 8)}-${b.slice(8, 12)}`;
}
function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}
function tempPassword() {
  // 16 ตัว อ่านง่าย ไม่มีตัวที่สับสน
  return Array.from({ length: 16 }, () => RC_ALPHABET[crypto.randomInt(0, RC_ALPHABET.length)].toLowerCase()).join('')
    .replace(/(.{4})(?!$)/g, '$1-');
}

// ---------------------------------------------------------------------------
// base32 + TOTP (RFC 4648 / RFC 6238)
// ---------------------------------------------------------------------------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const s = String(str).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0; let value = 0; const out = [];
  for (const ch of s) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('invalid_base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function hotp(key, counter, digits = 6) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(buf).digest();
  const off = h[h.length - 1] & 0xf;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}
function totpStep(nowMs = Date.now()) {
  return Math.floor(nowMs / 30000);
}
/**
 * ตรวจรหัส TOTP ยอมคลาดเคลื่อน ±1 ช่วง (30 วินาที) · คืน step ที่ตรง (ใช้กันใช้รหัสเดิมซ้ำ) หรือ null
 * lastStep: step ล่าสุดที่เคยใช้ — รหัสที่ step ≤ lastStep ถือว่าใช้แล้ว
 */
function verifyTotp(secretB32, code, { nowMs = Date.now(), lastStep = null, window = 1 } = {}) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^[0-9]{6}$/.test(c)) return null;
  const key = base32Decode(secretB32);
  const now = totpStep(nowMs);
  for (let d = -window; d <= window; d += 1) {
    const step = now + d;
    if (lastStep != null && step <= Number(lastStep)) continue;
    const want = hotp(key, step);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(c))) return step;
  }
  return null;
}
function newTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}
function otpauthUri(secretB32, account, issuer = 'AgroLink Admin') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretB32}`
    + `&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// ---------------------------------------------------------------------------
// รหัสผ่าน (scrypt)
// ---------------------------------------------------------------------------
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, keylen: 32 };
function scryptAsync(password, salt, { N, r, p, keylen }) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, { N, r, p, maxmem: 128 * N * r * 2 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}
function checkPasswordPolicy(pw) {
  if (typeof pw !== 'string' || pw.length < 12) return 'password_too_short';
  if (pw.length > 200) return 'password_too_long';
  if (/^(.)\1+$/.test(pw)) return 'password_too_weak';
  return null;
}
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(String(password).normalize('NFKC'), salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}
async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  const salt = Buffer.from(parts[4], 'base64');
  const want = Buffer.from(parts[5], 'base64');
  const got = await scryptAsync(String(password || '').normalize('NFKC'), salt, { N, r, p, keylen: want.length });
  return crypto.timingSafeEqual(got, want);
}
// ใช้เทียบเวลาเมื่อไม่พบอีเมล (ไม่ให้เดาได้ว่าอีเมลไหนมีจริงจากเวลาตอบ)
let dummyHash = null;
async function burnPasswordCheck(password) {
  if (!dummyHash) dummyHash = await hashPassword('dummy-password-for-timing');
  await verifyPassword(password, dummyHash);
  return false;
}

// ---------------------------------------------------------------------------
// AES-256-GCM สำหรับความลับที่ต้องเก็บแบบถอดกลับได้ (TOTP secret)
// ---------------------------------------------------------------------------
function encKey() {
  const k = process.env.AUTH_ENCRYPTION_KEY;
  return crypto.createHash('sha256').update(k ? `aek:${k}` : `jwt:${rootSecret()}`).digest();
}
function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${body.toString('base64url')}.${c.getAuthTag().toString('base64url')}`;
}
function decryptSecret(blob) {
  const [v, iv, body, tag] = String(blob || '').split('.');
  if (v !== 'v1' || !iv || !body || !tag) throw new Error('invalid_secret_blob');
  const d = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
}

// ---------------------------------------------------------------------------
// ช่องทางที่เปิดใช้ (จาก env)
// ---------------------------------------------------------------------------
function isProduction() {
  return process.env.NODE_ENV === 'production';
}
function lineLoginConfigured() {
  return Boolean(process.env.LINE_LOGIN_CHANNEL_ID && process.env.LINE_LOGIN_CHANNEL_SECRET);
}
function methods() {
  // eslint-disable-next-line global-require
  const sms = require('./sms');
  const phone = sms.configured();
  const line = lineLoginConfigured();
  const enforced = phone || line;
  const legacy = String(process.env.AUTH_LEGACY_CLAIM_LOGIN || '').toLowerCase() === 'allow' ? 'allow' : 'bind_only';
  return { phone_otp: phone, line, binding_required: enforced && legacy !== 'allow', legacy_claim_login: enforced ? legacy : 'allow' };
}

/** หน้าเว็บที่ LINE ส่งผู้ใช้กลับไปได้ (กัน open redirect) = โดเมนเดียวกับที่ CORS อนุญาต (src/lib/httpSecurity.js) */
function allowedOrigins() {
  return require('./httpSecurity').originList(); // eslint-disable-line global-require
}
function isAllowedReturn(url) {
  let u;
  try { u = new URL(url); } catch (e) { return false; }
  if (!['https:', 'http:'].includes(u.protocol)) return false;
  return require('./httpSecurity').isAllowedOrigin(u.origin); // eslint-disable-line global-require
}

// IP ผู้ใช้สำหรับจำกัดจำนวนครั้ง — ดู src/lib/httpSecurity.js (Render อยู่หลัง Cloudflare: ใช้ CF-Connecting-IP)
function clientIp(req) {
  return require('./httpSecurity').clientIp(req); // eslint-disable-line global-require
}

module.exports = {
  SUBJECT_TYPES, fail,
  normalizePhone, phoneMatchForms, maskPhone,
  subKey, hmacHex, safeEqualHex, signAux, verifyAux, issueSession, accessExpiry,
  otpCode, reviewCode, recoveryCode, normalizeRecoveryCode, randomToken, tempPassword,
  base32Encode, base32Decode, hotp, totpStep, verifyTotp, newTotpSecret, otpauthUri,
  checkPasswordPolicy, hashPassword, verifyPassword, burnPasswordCheck,
  encryptSecret, decryptSecret,
  isProduction, lineLoginConfigured, methods, allowedOrigins, isAllowedReturn, clientIp,
};
