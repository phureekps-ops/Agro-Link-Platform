/**
 * เข้าสู่ระบบจริง (grant_auth_login.sql) — mount ที่ /auth ก่อน routes/auth.js
 *
 * ผู้ใช้ (เกษตรกร หน่วยงาน เจ้าหน้าที่สหกรณ์ เจ้าหน้าที่รัฐ)
 *   GET  /auth/methods                    ช่องทางที่เปิดใช้ (ตาม env ที่ตั้งไว้ใน Render)
 *   POST /auth/otp/request                ขอรหัส OTP ทาง SMS  { phone, purpose: login|bind|signup, bind_token? }
 *   POST /auth/otp/verify                 ยืนยันรหัส          { challenge_id, code, subject_types?, bind_token? }
 *   POST /auth/line/start · /auth/google/start   เริ่มเข้าด้วย LINE/Google → { url }   { mode: login|bind|signup, return_to, flow, subject_types?, bind_token? }
 *   GET  /auth/line/callback · /auth/google/callback   ส่งกลับมา → redirect ไป return_to#al_code=… (ไม่ส่ง token ใน URL)
 *   POST /auth/exchange                   แลก al_code เป็นผลลัพธ์ (ใช้ได้ครั้งเดียว 2 นาที)
 *   POST /auth/select                     เลือกบัญชีเมื่อเบอร์/LINE เดียวผูกหลายบัญชี
 *   POST /auth/recovery                   ใช้รหัสกู้บัญชีจากผู้ดูแล → bind_token (ช่องทางเดิมถูกยกเลิกทั้งหมด)
 *   GET  /auth/identities                 ช่องทางที่ผูกไว้ของบัญชีนี้
 *   POST /auth/identities/link            { link_token } ผูก LINE/Google ที่ใช้เริ่มสมัครกับบัญชีเดิมที่เพิ่งเข้าด้วย OTP
 *   POST /auth/identities/:id/revoke      ยกเลิกช่องทาง (ต้องเหลืออย่างน้อย 1)
 *   (รหัสเดิม oidc|… → POST /auth/login ใน auth.js: เมื่อเปิดช่องทางจริงแล้ว ใช้ได้เพื่อผูกครั้งแรกเท่านั้น)
 *
 * ผู้ดูแลระบบรายบุคคล (รหัสผ่าน + TOTP บังคับ)
 *   GET  /auth/admin/status · POST /auth/admin/bootstrap (คนแรก ใช้ ADMIN_PASSCODE ได้ครั้งเดียว)
 *   POST /auth/admin/login → /auth/admin/mfa หรือ /auth/admin/enroll · POST /auth/admin/password · GET /auth/admin/me
 *   /auth/admin/accounts…  จัดการผู้ดูแล · /auth/admin/actions  ประวัติการกระทำรายคน
 *   /auth/admin/subjects · /auth/admin/recovery-codes  ออกรหัสกู้บัญชีให้ผู้ใช้ที่ทำมือถือหาย
 */
const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const qrcode = require('qrcode-generator');

const { withServiceRole } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const A = require('../lib/authn');
const sms = require('../lib/sms');
const adminAuth = require('../lib/adminAuth');
const DUTY = require('../lib/adminDuty');
const PV = require('../lib/provincial');
const google = require('../lib/googleLogin');

const router = express.Router();
const { fail } = A;
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

const OTP_TTL_S = 300;
// ส่งรหัสใหม่ได้ทุก 60 วินาที (ตั้งให้สั้นลงได้เฉพาะตอนทดสอบ — production บังคับ ≥ 60)
const OTP_RESEND_S = (() => {
  const v = Number(process.env.AUTH_OTP_RESEND_S);
  if (!Number.isFinite(v) || v < 0) return 60;
  return process.env.NODE_ENV === 'production' ? Math.max(60, v) : v;
})();
const OTP_MAX_PER_PHONE_HOUR = 5;
const OTP_MAX_PER_IP_HOUR = 20;
const OTP_MAX_PER_AGENT_HOUR = 200;
const OTP_MAX_ATTEMPTS = 5;
const SIGNUP_MAX_PER_HOUR = Number(process.env.SIGNUP_OTP_MAX_PER_HOUR) > 0 ? Number(process.env.SIGNUP_OTP_MAX_PER_HOUR) : 300;
const ADMIN_MAX_FAILS = 5;
const ADMIN_LOCK_MIN = 15;

function db(fn) {
  return withServiceRole(fn);
}
function tx(fn) {
  return withServiceRole(async (c) => {
    await c.query('BEGIN');
    try {
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    }
  });
}
const ipHash = (req) => A.hmacHex('ip', A.clientIp(req));

function parseTypes(v) {
  if (v == null || v === '') return null;
  const list = (Array.isArray(v) ? v : String(v).split(',')).map((x) => String(x).trim()).filter((x) => A.SUBJECT_TYPES.includes(x));
  return list.length ? list : null;
}

// ---------------------------------------------------------------------------
// บัญชีผู้ใช้
// ---------------------------------------------------------------------------
/** รายละเอียดบัญชี (ชื่อที่แสดง) และกรองบัญชีที่ปิดแล้วออก — subjects: [{ type, id }] */
async function describe(c, subjects) {
  const ids = (t) => [...new Set(subjects.filter((s) => s.type === t).map((s) => s.id))];
  const out = [];
  const f = ids('farmer');
  if (f.length) {
    (await c.query(`SELECT farmer_id AS id, full_name FROM identity.farmer WHERE farmer_id = ANY($1::uuid[]) AND status <> 'closed'`, [f]))
      .rows.forEach((r) => out.push({ subject_type: 'farmer', subject_id: r.id, display_name: r.full_name, detail: 'เกษตรกร' }));
  }
  const o = ids('organization');
  if (o.length) {
    (await c.query('SELECT org_id AS id, org_name, org_type FROM identity.organization WHERE org_id = ANY($1::uuid[])', [o]))
      .rows.forEach((r) => out.push({ subject_type: 'organization', subject_id: r.id, display_name: r.org_name, detail: `บัญชีหน่วยงาน · ${PV.ORG_TYPE_TH[r.org_type] || r.org_type}` }));
  }
  const m = ids('organization_member');
  if (m.length) {
    (await c.query(
      `SELECT m.member_id AS id, m.full_name, o.org_name FROM identity.organization_member m
         JOIN identity.organization o ON o.org_id = m.org_id
        WHERE m.member_id = ANY($1::uuid[]) AND m.status = 'Active' AND m.auth_subject_id IS NOT NULL`, [m],
    )).rows.forEach((r) => out.push({ subject_type: 'organization_member', subject_id: r.id, display_name: r.full_name, detail: `เจ้าหน้าที่ · ${r.org_name}` }));
  }
  const mb = ids('member');
  if (mb.length) {
    (await c.query(`SELECT member_id AS id, display_name, member_code FROM membership.member WHERE member_id = ANY($1::uuid[]) AND status = 'active'`, [mb]))
      .rows.forEach((r) => out.push({ subject_type: 'member', subject_id: r.id, display_name: r.display_name, detail: `สมาชิก ${r.member_code} · ยังไม่ได้เปิดบริการ` }));
  }
  const g = ids('government_officer');
  if (g.length) {
    (await c.query(`SELECT officer_id AS id, full_name, department_code FROM identity.government_officer WHERE officer_id = ANY($1::uuid[]) AND status = 'Active'`, [g]))
      .rows.forEach((r) => out.push({ subject_type: 'government_officer', subject_id: r.id, display_name: r.full_name, detail: `เจ้าหน้าที่ภาครัฐ · ${r.department_code}` }));
  }
  return out;
}

/** บัญชีที่ผูกกับเบอร์นี้ + เกษตรกรที่ลงทะเบียนด้วยเบอร์นี้และยังไม่เคยผูกช่องทางใดเลย (implicit) */
async function findByPhone(c, phone) {
  const { rows } = await c.query(
    `SELECT subject_type AS type, subject_id AS id, false AS implicit FROM authn.login_identity
      WHERE kind = 'phone' AND value = $1 AND revoked_at IS NULL
     UNION
     SELECT 'farmer', f.farmer_id, true FROM identity.farmer f
      WHERE regexp_replace(coalesce(f.phone, ''), '\\D', '', 'g') = ANY($2::text[]) AND f.status <> 'closed'
        AND NOT EXISTS (SELECT 1 FROM authn.login_identity li WHERE li.subject_type = 'farmer' AND li.subject_id = f.farmer_id)`,
    [phone, A.phoneMatchForms(phone)],
  );
  return rows;
}
async function findBySocial(c, kind, value) {
  return (await c.query(
    `SELECT subject_type AS type, subject_id AS id FROM authn.login_identity WHERE kind = $1 AND value = $2 AND revoked_at IS NULL`, [kind, value],
  )).rows;
}
async function retireLegacy(c, s) {
  await c.query(
    `INSERT INTO authn.legacy_claim (subject_type, subject_id, retired_at) VALUES ($1, $2, now())
     ON CONFLICT (subject_type, subject_id) DO UPDATE SET retired_at = coalesce(authn.legacy_claim.retired_at, now())`,
    [s.type, s.id],
  );
}
async function bindIdentity(c, s, kind, value, label) {
  await c.query(
    `INSERT INTO authn.login_identity (subject_type, subject_id, kind, value, label, last_used_at) VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (kind, value, subject_type, subject_id) WHERE revoked_at IS NULL DO UPDATE SET last_used_at = now()`,
    [s.type, s.id, kind, value, label || null],
  );
  await retireLegacy(c, s);
}
async function touch(c, kind, value) {
  await c.query(`UPDATE authn.login_identity SET last_used_at = now() WHERE kind = $1 AND value = $2 AND revoked_at IS NULL`, [kind, value]);
}

/** ผลการเข้าสู่ระบบ: บัญชีเดียว = session ทันที · หลายบัญชี = ให้เลือก */
async function loginResult(c, candidates, amr, types) {
  const all = await describe(c, candidates.map((x) => ({ type: x.type, id: x.id })));
  const list = types ? all.filter((x) => types.includes(x.subject_type)) : all;
  if (!list.length) {
    if (all.length) fail(403, 'no_account_for_portal', { accounts: all.length });
    fail(401, 'account_not_found');
  }
  if (list.length === 1) {
    const x = list[0];
    return A.issueSession(x.subject_type, x.subject_id, { amr, displayName: x.display_name });
  }
  return {
    select_required: true,
    select_token: A.signAux('select', { c: list.map((x) => [x.subject_type, x.subject_id]), amr }, '10m'),
    accounts: list.map((x) => ({ subject_type: x.subject_type, subject_id: x.subject_id, display_name: x.display_name, detail: x.detail })),
  };
}

/** ใครเป็นผู้ผูกช่องทาง: bind_token (จากรหัสเดิม/รหัสกู้บัญชี) หรือ access token ของบัญชีที่เข้าอยู่แล้ว */
function bindAuth(req, body, required = true) {
  if (body && body.bind_token) {
    const p = A.verifyAux(body.bind_token, 'bind');
    if (!p) fail(401, 'bind_token_expired');
    return { type: p.st, id: p.sid, viaAccess: false };
  }
  const [scheme, token] = String(req.get('authorization') || '').split(' ');
  if (scheme === 'Bearer' && token) {
    try {
      const p = jwt.verify(token, process.env.JWT_SECRET);
      if ((!p.typ || p.typ === 'access') && A.SUBJECT_TYPES.includes(p.subjectType) && p.subjectId) {
        return { type: p.subjectType, id: p.subjectId, viaAccess: true };
      }
    } catch (e) { /* ตกไปข้างล่าง */ }
  }
  if (required) fail(401, 'bind_auth_required');
  return null;
}

async function sessionFor(c, s, amr) {
  const d = (await describe(c, [s]))[0];
  if (!d) fail(401, 'account_not_found');
  return A.issueSession(s.type, s.id, { amr, displayName: d.display_name });
}

// ---------------------------------------------------------------------------
// ช่องทาง
// ---------------------------------------------------------------------------
/** ช่องทางที่เปิด + Google (ต้องตั้งค่าและรัน SQL แล้ว) · สมัครด้วย LINE/Google ต้องยืนยันเบอร์ด้วยเสมอ */
async function methodsNow() {
  const m = A.methods();
  const g = google.configured() && (m.phone_otp || m.line) && await db((c) => google.ready(c)).catch(() => false);
  return { ...m, google: Boolean(g), social_signup: m.phone_otp };
}
router.get('/methods', wrap(async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await methodsNow());
}));

// ---------------------------------------------------------------------------
// OTP ทาง SMS
// ---------------------------------------------------------------------------
router.post('/otp/request', wrap(async (req, res) => {
  if (!sms.configured()) fail(503, 'otp_not_enabled');
  const b = req.body || {};
  const phone = A.normalizePhone(b.phone);
  if (!phone) fail(400, 'invalid_phone');
  const purpose = ['bind', 'signup'].includes(b.purpose) ? b.purpose : 'login';
  // สมัครใหม่ส่ง SMS ถึงเบอร์ที่ไม่รู้จัก — รับเฉพาะมือถือไทย และจำกัดยอดรวมทั้งระบบต่อชั่วโมง (กันยิงให้เสียค่า SMS)
  if (purpose === 'signup' && !/^\+66[689]\d{8}$/.test(phone)) fail(400, 'invalid_phone');
  const bindSubject = purpose === 'bind' ? bindAuth(req, b) : null;
  // เจ้าหน้าที่พันธมิตรจังหวัดช่วยสมัครหลายคนจากเครื่องเดียว (เช่น วันอบรม): นับต่อพันธมิตรแทนต่อ IP
  const helper = purpose === 'signup' && b.assisted ? await require('../lib/memberSignup').assistant(req) : null; // eslint-disable-line global-require
  const ip = helper ? A.hmacHex('ip', `agent:${helper.orgId}`) : ipHash(req);
  const out = await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`otp:${phone}`]);
    const r = (await c.query(
      `SELECT count(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS hour,
              extract(epoch FROM now() - max(created_at))::float AS since
         FROM authn.otp_challenge WHERE phone = $1`, [phone],
    )).rows[0];
    if (r.since != null && r.since < OTP_RESEND_S) fail(429, 'otp_wait', { retry_after: Math.ceil(OTP_RESEND_S - r.since) });
    if (r.hour >= OTP_MAX_PER_PHONE_HOUR) fail(429, 'otp_too_many');
    const ipCount = (await c.query(`SELECT count(*)::int AS n FROM authn.otp_challenge WHERE ip_hash = $1 AND created_at > now() - interval '1 hour'`, [ip])).rows[0].n;
    if (ipCount >= (helper ? OTP_MAX_PER_AGENT_HOUR : OTP_MAX_PER_IP_HOUR)) fail(429, 'otp_too_many');
    if (purpose === 'signup') {
      const n = (await c.query(`SELECT count(*)::int AS n FROM authn.otp_challenge WHERE purpose = 'signup' AND created_at > now() - interval '1 hour'`)).rows[0].n;
      if (n >= SIGNUP_MAX_PER_HOUR) { console.warn(`[otp] signup SMS limit reached (${SIGNUP_MAX_PER_HOUR}/hour)`); fail(429, 'signup_busy'); }
    }
    // ไม่บอกว่าเบอร์นี้มีบัญชีหรือไม่ (กันการไล่เดาเบอร์) — ถ้าไม่มีบัญชีก็ไม่ส่ง SMS แต่ตอบเหมือนกัน
    const deliver = purpose !== 'login' || (await findByPhone(c, phone)).length > 0;
    const id = crypto.randomUUID();
    const review = purpose === 'login' ? A.reviewCode(phone) : null; // บัญชีให้ผู้ตรวจของ App Store และ Google Play
    const code = review || A.otpCode();
    await c.query(
      `INSERT INTO authn.otp_challenge (challenge_id, phone, purpose, code_hmac, bind_subject, expires_at, ip_hash)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6), $7)`,
      [id, phone, purpose, A.hmacHex('otp', `${id}:${deliver ? code : A.randomToken()}`),
        bindSubject ? `${bindSubject.type}:${bindSubject.id}` : null, OTP_TTL_S, ip],
    );
    return { id, code, deliver, review: Boolean(review) };
  });
  if (out.review) {
    console.log('[otp] app review login requested');
  } else if (out.deliver) {
    try {
      await sms.send(phone, `รหัส OTP AgroLink: ${out.code} (ใช้ได้ 5 นาที) ห้ามบอกรหัสนี้กับผู้อื่น`);
    } catch (e) {
      console.error('[otp] sms send failed:', e.message, e.detail || '');
      fail(502, 'sms_send_failed');
    }
  } else {
    await sleep(300 + crypto.randomInt(0, 600));
  }
  res.json({ challenge_id: out.id, expires_in: OTP_TTL_S, resend_after: OTP_RESEND_S, phone_masked: A.maskPhone(phone) });
}));

router.post('/otp/verify', wrap(async (req, res) => {
  const b = req.body || {};
  if (!isUuid(b.challenge_id)) fail(400, 'otp_invalid');
  const code = String(b.code || '').replace(/\s/g, '');
  if (!/^[0-9]{6}$/.test(code)) fail(400, 'otp_invalid');
  const types = parseTypes(b.subject_types);
  const bindSubject = bindAuth(req, b, false);
  let wrong = null;
  const out = await tx(async (c) => {
    const ch = (await c.query(
      `SELECT *, expires_at < now() AS expired FROM authn.otp_challenge WHERE challenge_id = $1 FOR UPDATE`, [b.challenge_id],
    )).rows[0];
    if (!ch || ch.consumed_at) fail(400, 'otp_invalid');
    if (ch.expired) fail(400, 'otp_expired');
    if (ch.attempts >= OTP_MAX_ATTEMPTS) fail(429, 'otp_locked');
    if (!A.safeEqualHex(ch.code_hmac, A.hmacHex('otp', `${ch.challenge_id}:${code}`))) {
      await c.query('UPDATE authn.otp_challenge SET attempts = attempts + 1 WHERE challenge_id = $1', [ch.challenge_id]);
      wrong = { left: OTP_MAX_ATTEMPTS - ch.attempts - 1 };
      return null; // commit การนับครั้งที่ผิดก่อน แล้วค่อยตอบ error ข้างนอก
    }
    await c.query('UPDATE authn.otp_challenge SET consumed_at = now() WHERE challenge_id = $1', [ch.challenge_id]);

    if (ch.purpose === 'bind') {
      if (!bindSubject || `${bindSubject.type}:${bindSubject.id}` !== ch.bind_subject) fail(403, 'otp_subject_mismatch');
      if (!(await describe(c, [bindSubject])).length) fail(401, 'account_not_found');
      await bindIdentity(c, bindSubject, 'phone', ch.phone);
      if (bindSubject.viaAccess) return { bound: true, kind: 'phone', phone_masked: A.maskPhone(ch.phone) };
      return { ...(await sessionFor(c, bindSubject, ['legacy', 'otp'])), bound: true, kind: 'phone' };
    }

    const found = await findByPhone(c, ch.phone);
    // เกษตรกรที่ใช้เบอร์ตอนสมัคร: ผูกเบอร์นี้ให้เลย (พิสูจน์แล้วว่าถือเบอร์นี้อยู่)
    for (const f of found.filter((x) => x.implicit)) {
      // eslint-disable-next-line no-await-in-loop
      await bindIdentity(c, f, 'phone', ch.phone);
    }
    await touch(c, 'phone', ch.phone);
    if (ch.purpose === 'signup') {
      // สมัครสมาชิกใหม่ (routes/membership.js) · เบอร์ที่มีบัญชีอยู่แล้ว = เสนอให้เข้าบัญชีเดิมด้วย
      const open = found.length ? await describe(c, found.map((x) => ({ type: x.type, id: x.id }))) : [];
      return {
        signup_token: A.signAux('signup', { ph: ch.phone, ch: ch.challenge_id }, '30m'), phone_masked: A.maskPhone(ch.phone),
        person_exists: await require('../lib/memberSignup').personOn(c, open), // eslint-disable-line global-require
        existing: open.length ? await loginResult(c, open.map((x) => ({ type: x.subject_type, id: x.subject_id })), ['otp']) : null,
      };
    }
    return loginResult(c, found, ['otp'], types);
  });
  if (wrong) fail(400, wrong.left > 0 ? 'otp_wrong_code' : 'otp_locked', { attempts_left: Math.max(0, wrong.left) });
  res.json(out);
}));

router.post('/select', wrap(async (req, res) => {
  const b = req.body || {};
  const p = A.verifyAux(b.select_token, 'select');
  if (!p) fail(401, 'select_expired');
  const pick = (p.c || []).find(([t, id]) => t === b.subject_type && id === b.subject_id);
  if (!pick) fail(403, 'not_in_selection');
  res.json(await db((c) => sessionFor(c, { type: pick[0], id: pick[1] }, p.amr || [])));
}));

// ---------------------------------------------------------------------------
// LINE Login (OpenID Connect)
// ---------------------------------------------------------------------------
const lineAuthUrl = () => process.env.LINE_LOGIN_AUTH_URL || 'https://access.line.me/oauth2/v2.1/authorize';
const lineApi = () => (process.env.LINE_LOGIN_API_BASE || 'https://api.line.me').replace(/\/+$/, '');
function callbackUrl(req, kind = 'line') {
  if (process.env.AUTH_CALLBACK_BASE) return `${process.env.AUTH_CALLBACK_BASE.replace(/\/+$/, '')}/auth/${kind}/callback`;
  const proto = String(req.get('x-forwarded-proto') || req.protocol).split(',')[0].trim();
  return `${proto}://${req.get('host')}/auth/${kind}/callback`;
}

/** ปลายทางของปุ่ม LINE/Google: ตรวจหน้าที่จะกลับไป แล้วเซ็นสถานะ
 *  flow = ค่าสุ่มที่เก็บในเบราว์เซอร์ผู้เริ่ม ใช้ยืนยันตอนแลกผลว่าเป็นเบราว์เซอร์เดียวกัน (กันเอาลิงก์ของคนอื่นมาผูกบัญชี) */
function oauthStart(req, kind) {
  const b = req.body || {};
  const mode = ['bind', 'signup'].includes(b.mode) ? b.mode : 'login';
  const returnTo = String(b.return_to || '');
  const origin = req.get('origin');
  let ok = A.isAllowedReturn(returnTo);
  if (ok && origin) { try { ok = new URL(returnTo).origin === origin; } catch (e) { ok = false; } }
  if (!ok) fail(400, 'return_to_not_allowed');
  const flow = typeof b.flow === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(b.flow) ? A.hmacHex('flow', b.flow) : null;
  if (!flow && (mode === 'signup' || kind === 'google')) fail(400, 'flow_required');
  if (mode === 'signup' && !sms.configured()) fail(503, 'otp_not_enabled');
  const s = mode === 'bind' ? bindAuth(req, b) : null;
  const nonce = A.randomToken(16);
  const state = A.signAux(`${kind}_state`, {
    m: mode, r: returnTo, n: nonce, f: flow, t: parseTypes(b.subject_types), b: s ? [s.type, s.id, s.viaAccess ? 1 : 0] : null,
  }, '10m');
  return { state, nonce };
}
/** ผลหลังกลับจาก LINE/Google → payload ของรหัสแลก */
async function oauthSettle(c, p, kind, who) {
  if (p.m === 'bind') {
    const s = { type: p.b[0], id: p.b[1] };
    if (!(await describe(c, [s])).length) return { kind: 'error', error: 'account_not_found' };
    await bindIdentity(c, s, kind, who.id, who.label);
    return { kind: 'bound', s: [s.type, s.id], va: Boolean(p.b[2]), via: kind, f: p.f };
  }
  const found = await findBySocial(c, kind, who.id);
  if (found.length) {
    await touch(c, kind, who.id);
    return { kind: 'login', c: found.map((x) => [x.type, x.id]), t: p.t, via: kind, f: p.f };
  }
  if (p.m === 'signup') return { kind: 'new', via: kind, id: who.id, label: who.label || null, name: who.name || '', email: who.email || '', f: p.f };
  return { kind: 'error', error: `${kind}_not_linked` };
}
async function exchangeCode(payload) {
  const code = A.randomToken(24);
  await db(async (c) => {
    // ชื่อและอีเมลที่ผู้ใช้ไม่ได้กลับมารับ ไม่เก็บค้างไว้
    await c.query(`UPDATE authn.exchange_code SET payload = '{}' WHERE expires_at < now() AND payload ->> 'kind' = 'new'`);
    await c.query(`INSERT INTO authn.exchange_code (code_hmac, payload, expires_at) VALUES ($1, $2, now() + interval '2 minutes')`, [A.hmacHex('xchg', code), payload]);
  });
  return code;
}
const EXPIRED_PAGE = '<!doctype html><meta charset="utf-8"><p style="font-family:sans-serif">ลิงก์เข้าสู่ระบบหมดอายุ กรุณากลับไปที่หน้าเข้าสู่ระบบแล้วลองใหม่</p>';

router.post('/line/start', wrap(async (req, res) => {
  if (!A.lineLoginConfigured()) fail(503, 'line_not_enabled');
  const { state, nonce } = oauthStart(req, 'line');
  const q = new URLSearchParams({
    response_type: 'code', client_id: process.env.LINE_LOGIN_CHANNEL_ID, redirect_uri: callbackUrl(req),
    state, scope: 'openid profile', nonce,
  });
  res.json({ url: `${lineAuthUrl()}?${q}` });
}));

router.post('/google/start', wrap(async (req, res) => {
  if (!(await methodsNow()).google) fail(503, 'google_not_enabled');
  const { state, nonce } = oauthStart(req, 'google');
  res.json({ url: google.authUrl({ redirectUri: callbackUrl(req, 'google'), state, nonce }) });
}));

async function linePost(path, form) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(`${lineApi()}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString(), signal: ctrl.signal,
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(`line_${path.split('/').pop()}_${r.status}`);
      e.detail = body.error_description || body.error || '';
      throw e;
    }
    return body;
  } finally {
    clearTimeout(timer);
  }
}

function backTo(returnTo, frag) {
  const u = new URL(returnTo);
  u.hash = frag;
  return u.toString();
}

router.get('/line/callback', async (req, res) => {
  const p = A.verifyAux(String(req.query.state || ''), 'line_state');
  if (!p) return res.status(400).type('html').send(EXPIRED_PAGE);
  if (req.query.error || !req.query.code) return res.redirect(302, backTo(p.r, 'al_error=line_cancelled'));
  try {
    const tok = await linePost('/oauth2/v2.1/token', {
      grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: callbackUrl(req),
      client_id: process.env.LINE_LOGIN_CHANNEL_ID, client_secret: process.env.LINE_LOGIN_CHANNEL_SECRET,
    });
    const idt = await linePost('/oauth2/v2.1/verify', { id_token: tok.id_token, client_id: process.env.LINE_LOGIN_CHANNEL_ID, nonce: p.n });
    const lineId = String(idt.sub || '');
    if (!/^U[0-9a-f]{32}$/.test(lineId)) throw new Error('line_bad_sub');
    // ชื่อใน LINE มักเป็นชื่อเล่น ใช้แสดงให้รู้ว่าเป็นบัญชีไหน ไม่เติมเป็นชื่อสมาชิก
    const payload = await tx((c) => oauthSettle(c, p, 'line', { id: lineId, name: String(idt.name || '').slice(0, 80) }));
    return res.redirect(302, backTo(p.r, `al_code=${await exchangeCode(payload)}`));
  } catch (e) {
    console.error('[line-login] callback failed:', e.message, e.detail || '');
    return res.redirect(302, backTo(p.r, 'al_error=line_failed'));
  }
});

router.get('/google/callback', async (req, res) => {
  const p = A.verifyAux(String(req.query.state || ''), 'google_state');
  if (!p) return res.status(400).type('html').send(EXPIRED_PAGE);
  if (req.query.error || !req.query.code) return res.redirect(302, backTo(p.r, 'al_error=google_cancelled'));
  try {
    const g = await google.profile({ code: String(req.query.code), redirectUri: callbackUrl(req, 'google'), nonce: p.n });
    const payload = await tx((c) => oauthSettle(c, p, 'google', { ...g, label: google.maskEmail(g.email) }));
    return res.redirect(302, backTo(p.r, `al_code=${await exchangeCode(payload)}`));
  } catch (e) {
    console.error('[google-login] callback failed:', e.message);
    return res.redirect(302, backTo(p.r, 'al_error=google_failed'));
  }
});

router.post('/exchange', wrap(async (req, res) => {
  const code = String((req.body || {}).code || '');
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(code)) fail(400, 'exchange_invalid');
  const out = await tx(async (c) => {
    const row = (await c.query(
      `SELECT payload, used_at, expires_at < now() AS expired FROM authn.exchange_code WHERE code_hmac = $1 FOR UPDATE`, [A.hmacHex('xchg', code)],
    )).rows[0];
    if (!row || row.used_at || row.expired) fail(400, 'exchange_invalid');
    const p = row.payload;
    if (p.f && p.f !== A.hmacHex('flow', String((req.body || {}).flow || ''))) fail(400, 'exchange_other_browser');
    await c.query(`UPDATE authn.exchange_code SET used_at = now(), payload = CASE WHEN payload ->> 'kind' = 'new' THEN '{}'::jsonb ELSE payload END WHERE code_hmac = $1`, [A.hmacHex('xchg', code)]);
    if (p.kind === 'new') {
      return { signup: { kind: p.via, name: p.name, email: p.email, label: p.label, link_token: A.signAux('link', { k: p.via, v: p.id, l: p.label }, '60m') } };
    }
    if (p.kind === 'error') return { error: p.error };
    if (p.kind === 'bound') {
      const via = p.via || 'line';
      if (p.va) return { bound: true, kind: via };
      return { ...(await sessionFor(c, { type: p.s[0], id: p.s[1] }, ['legacy', via])), bound: true, kind: via };
    }
    return loginResult(c, p.c.map(([type, id]) => ({ type, id })), [p.via || 'line'], p.t);
  });
  if (out.error) fail(401, out.error);
  res.json(out);
}));

// ---------------------------------------------------------------------------
// กู้บัญชี (ทำมือถือหาย / เปลี่ยนเบอร์ / ไม่มี LINE แล้ว)
// ---------------------------------------------------------------------------
router.post('/recovery', wrap(async (req, res) => {
  const code = A.normalizeRecoveryCode((req.body || {}).code);
  if (!code) fail(400, 'recovery_code_invalid');
  const out = await tx(async (c) => {
    const h = A.hmacHex('recovery', code);
    const r = (await c.query(
      `SELECT subject_type, subject_id, used_at, expires_at < now() AS expired FROM authn.recovery_code WHERE code_hmac = $1 FOR UPDATE`, [h],
    )).rows[0];
    if (!r || r.used_at || r.expired) fail(400, 'recovery_code_invalid');
    const s = { type: r.subject_type, id: r.subject_id };
    const d = (await describe(c, [s]))[0];
    if (!d) fail(401, 'account_not_found');
    await c.query('UPDATE authn.recovery_code SET used_at = now() WHERE code_hmac = $1', [h]);
    // ช่องทางเดิมอาจอยู่ในมือคนอื่นแล้ว — ยกเลิกทั้งหมด
    await c.query('UPDATE authn.login_identity SET revoked_at = now() WHERE subject_type = $1 AND subject_id = $2 AND revoked_at IS NULL', [s.type, s.id]);
    if (s.type === 'farmer') {
      // กันไม่ให้เบอร์ที่ใช้ตอนสมัครกลับมาเข้าได้เอง (implicit) — บันทึกเป็นช่องทางที่ถูกยกเลิก
      const f = (await c.query('SELECT phone FROM identity.farmer WHERE farmer_id = $1', [s.id])).rows[0];
      const ph = f && A.normalizePhone(f.phone);
      if (ph) {
        await c.query(`INSERT INTO authn.login_identity (subject_type, subject_id, kind, value, revoked_at, label) VALUES ('farmer', $1, 'phone', $2, now(), 'ยกเลิกเมื่อกู้บัญชี')`, [s.id, ph]);
      }
    }
    return { bind_token: A.signAux('bind', { st: s.type, sid: s.id, rc: 1 }, '30m'), display_name: d.display_name, subject_type: s.type };
  });
  res.json({ ...out, methods: A.methods() });
}));

// ---------------------------------------------------------------------------
// ช่องทางของบัญชีที่เข้าอยู่
// ---------------------------------------------------------------------------
function requireUser(req, res, next) {
  if (!req.subject || !A.SUBJECT_TYPES.includes(req.subject.subjectType)) return res.status(403).json({ error: 'user_subject_required' });
  return next();
}
const maskLine = (v) => `LINE ••••${String(v).slice(-4)}`;

router.get('/identities', requireAuth, requireUser, wrap(async (req, res) => {
  const { subjectType, subjectId } = req.subject;
  const rows = await db(async (c) => (await c.query(
    `SELECT identity_id, kind, value, label, verified_at, last_used_at FROM authn.login_identity
      WHERE subject_type = $1 AND subject_id = $2 AND revoked_at IS NULL ORDER BY verified_at`, [subjectType, subjectId],
  )).rows);
  res.json({
    methods: await methodsNow(),
    identities: rows.map((r) => ({
      identity_id: r.identity_id, kind: r.kind, label: r.kind === 'phone' ? A.maskPhone(r.value) : r.kind === 'google' ? `Google ${r.label || ''}`.trim() : maskLine(r.value),
      verified_at: r.verified_at, last_used_at: r.last_used_at,
    })),
  });
}));

router.post('/identities/link', requireAuth, requireUser, wrap(async (req, res) => {
  const p = A.verifyAux(String((req.body || {}).link_token || ''), 'link');
  if (!p) fail(401, 'link_expired');
  const s = { type: req.subject.subjectType, id: req.subject.subjectId };
  await tx(async (c) => {
    if (!(await describe(c, [s])).length) fail(401, 'account_not_found');
    await bindIdentity(c, s, p.k, p.v, p.l);
  });
  res.json({ linked: true, kind: p.k });
}));

router.post('/identities/:id/revoke', requireAuth, requireUser, wrap(async (req, res) => {
  if (!isUuid(req.params.id)) fail(404, 'identity_not_found');
  const { subjectType, subjectId } = req.subject;
  await tx(async (c) => {
    const rows = (await c.query(
      `SELECT identity_id FROM authn.login_identity WHERE subject_type = $1 AND subject_id = $2 AND revoked_at IS NULL FOR UPDATE`, [subjectType, subjectId],
    )).rows;
    if (!rows.some((r) => r.identity_id === req.params.id)) fail(404, 'identity_not_found');
    if (rows.length < 2) fail(409, 'last_identity');
    await c.query('UPDATE authn.login_identity SET revoked_at = now() WHERE identity_id = $1', [req.params.id]);
  });
  res.json({ revoked: true });
}));

// ===========================================================================
// ผู้ดูแลระบบรายบุคคล
// ===========================================================================
const normEmail = (v) => String(v || '').trim().toLowerCase();
const validEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e.length <= 200;
function qrSvg(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}
function enrollPayload(admin, secret) {
  const uri = A.otpauthUri(secret, admin.email);
  return {
    mfa_enroll_required: true,
    enroll_token: A.signAux('admin_enroll', { aid: admin.admin_id }, '15m'),
    otpauth_uri: uri, secret, qr_svg: qrSvg(uri),
  };
}
function adminSession(a) {
  return {
    ...A.issueSession('platform', null, { amr: ['pwd', 'otp'], displayName: a.display_name, extra: { adminId: a.admin_id } }),
    admin_id: a.admin_id, email: a.email, must_change_password: a.must_change_password,
  };
}
function passcodeMatches(given) {
  const want = process.env.ADMIN_PASSCODE;
  if (!want || typeof given !== 'string') return false;
  const x = crypto.createHash('sha256').update(given).digest();
  const y = crypto.createHash('sha256').update(want).digest();
  return crypto.timingSafeEqual(x, y);
}

router.get('/admin/status', wrap(async (_req, res) => {
  const st = await adminAuth.adminState();
  res.json({ migrated: st.migrated, bootstrap_required: st.migrated && st.count === 0, passcode_login: !st.migrated || st.count === 0 });
}));

router.post('/admin/bootstrap', wrap(async (req, res) => {
  const b = req.body || {};
  const email = normEmail(b.email);
  const name = String(b.display_name || '').trim();
  if (!validEmail(email)) fail(400, 'invalid_email');
  if (name.length < 2 || name.length > 120) fail(400, 'invalid_display_name');
  const pw = A.checkPasswordPolicy(b.password);
  if (pw) fail(400, pw);
  if (!passcodeMatches(b.passcode)) fail(401, 'invalid_passcode');
  const hash = await A.hashPassword(b.password);
  const secret = A.newTotpSecret();
  const admin = await tx(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('authn.admin.bootstrap'))`);
    const n = (await c.query('SELECT count(*)::int AS n FROM authn.platform_admin')).rows[0].n;
    if (n > 0) fail(409, 'bootstrap_already_done');
    return (await c.query(
      `INSERT INTO authn.platform_admin (email, display_name, password_hash, totp_secret_enc) VALUES ($1, $2, $3, $4)
       RETURNING admin_id, email, display_name, must_change_password`, [email, name, hash, A.encryptSecret(secret)],
    )).rows[0];
  });
  adminAuth.invalidate();
  await adminAuth.logAction(admin.admin_id, 'BOOTSTRAP', '/auth/admin/bootstrap', 201, req);
  res.status(201).json(enrollPayload(admin, secret));
}));

/** นับครั้งที่ผิด (ล็อก 15 นาทีเมื่อครบ 5) — เรียกใน transaction ที่ล็อกแถวไว้แล้ว */
async function countFailure(c, adminId) {
  await c.query(
    `UPDATE authn.platform_admin
        SET locked_until = CASE WHEN failed_count + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END,
            failed_count = CASE WHEN failed_count + 1 >= $2 THEN 0 ELSE failed_count + 1 END
      WHERE admin_id = $1`, [adminId, ADMIN_MAX_FAILS, ADMIN_LOCK_MIN],
  );
}

async function lockedAdmin(c, adminId) {
  const a = (await c.query(
    `SELECT *, CASE WHEN locked_until > now() THEN ceil(extract(epoch FROM locked_until - now()))::int END AS lock_left
       FROM authn.platform_admin WHERE admin_id = $1 FOR UPDATE`, [adminId],
  )).rows[0];
  return a;
}

router.post('/admin/login', wrap(async (req, res) => {
  const b = req.body || {};
  const email = normEmail(b.email);
  const password = typeof b.password === 'string' ? b.password : '';
  if (!email || !password) fail(400, 'email_and_password_required');
  const found = await db(async (c) => (await c.query('SELECT admin_id FROM authn.platform_admin WHERE email = $1', [email])).rows[0]);
  if (!found) {
    await A.burnPasswordCheck(password);
    fail(401, 'invalid_credentials');
  }
  let err = null;
  const out = await tx(async (c) => {
    const a = await lockedAdmin(c, found.admin_id);
    if (a.lock_left) { err = [423, 'account_locked', { retry_after: a.lock_left }]; return null; }
    if (!(await A.verifyPassword(password, a.password_hash))) {
      await countFailure(c, a.admin_id);
      err = [401, 'invalid_credentials'];
      return null;
    }
    if (!a.active) { err = [401, 'admin_inactive']; return null; }
    if (a.mfa_enabled_at && a.totp_secret_enc) {
      return { mfa_required: true, mfa_token: A.signAux('admin_mfa', { aid: a.admin_id }, '5m') };
    }
    const secret = A.newTotpSecret();
    await c.query('UPDATE authn.platform_admin SET totp_secret_enc = $2, mfa_enabled_at = NULL WHERE admin_id = $1', [a.admin_id, A.encryptSecret(secret)]);
    return enrollPayload(a, secret);
  });
  if (err) {
    await adminAuth.logAction(found.admin_id, 'LOGIN_FAIL', '/auth/admin/login', err[0], req);
    fail(...err);
  }
  res.json(out);
}));

async function completeMfa(req, res, typ) {
  const b = req.body || {};
  const p = A.verifyAux(typ === 'admin_mfa' ? b.mfa_token : b.enroll_token, typ);
  if (!p) fail(401, 'mfa_token_expired');
  let err = null;
  const a = await tx(async (c) => {
    const row = await lockedAdmin(c, p.aid);
    if (!row || !row.active) { err = [401, 'admin_inactive']; return null; }
    if (row.lock_left) { err = [423, 'account_locked', { retry_after: row.lock_left }]; return null; }
    if (!row.totp_secret_enc || (typ === 'admin_mfa' && !row.mfa_enabled_at)) { err = [409, 'mfa_not_set_up']; return null; }
    let secret;
    try { secret = A.decryptSecret(row.totp_secret_enc); } catch (e) { err = [409, 'mfa_secret_unreadable']; return null; }
    const step = A.verifyTotp(secret, b.code, { lastStep: row.totp_last_step });
    if (step == null) {
      await countFailure(c, row.admin_id);
      err = [401, 'invalid_mfa_code'];
      return null;
    }
    return (await c.query(
      `UPDATE authn.platform_admin SET totp_last_step = $2, failed_count = 0, locked_until = NULL, last_login_at = now(),
              mfa_enabled_at = coalesce(mfa_enabled_at, now())
        WHERE admin_id = $1 RETURNING admin_id, email, display_name, must_change_password`, [row.admin_id, step],
    )).rows[0];
  });
  if (err) {
    await adminAuth.logAction(p.aid, 'MFA_FAIL', req.originalUrl.split('?')[0], err[0], req);
    fail(...err);
  }
  adminAuth.invalidate(a.admin_id);
  await adminAuth.logAction(a.admin_id, typ === 'admin_mfa' ? 'LOGIN' : 'LOGIN_ENROLL', req.originalUrl.split('?')[0], 200, req);
  res.json(adminSession(a));
}
router.post('/admin/mfa', wrap((req, res) => completeMfa(req, res, 'admin_mfa')));
router.post('/admin/enroll', wrap((req, res) => completeMfa(req, res, 'admin_enroll')));

/** ผู้ดูแลรายบุคคลเท่านั้น (token มี adminId) — ยอมให้เปลี่ยนรหัสผ่านได้แม้ยังติดสถานะต้องเปลี่ยนรหัส */
const allowPwPending = (req, _res, next) => { req.allowPasswordChangePending = true; next(); };
function requireNamedAdmin(req, res, next) {
  if (!req.admin) return res.status(403).json({ error: 'named_admin_required' });
  return next();
}
const adminOnly = [requireAuth, requirePlatform, requireNamedAdmin];

router.get('/admin/me', requireAuth, allowPwPending, requirePlatform, requireNamedAdmin, (req, res) => {
  res.json({ admin_id: req.admin.adminId, email: req.admin.email, display_name: req.admin.displayName, must_change_password: req.admin.mustChangePassword, duties: req.admin.duties, duty_list: DUTY.DUTIES });
});

router.post('/admin/password', requireAuth, allowPwPending, requirePlatform, requireNamedAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  const pol = A.checkPasswordPolicy(b.new_password);
  if (pol) fail(400, pol);
  if (b.new_password === b.current_password) fail(400, 'password_unchanged');
  const row = await db(async (c) => (await c.query('SELECT password_hash FROM authn.platform_admin WHERE admin_id = $1', [req.admin.adminId])).rows[0]);
  if (!row || !(await A.verifyPassword(b.current_password, row.password_hash))) fail(401, 'invalid_credentials');
  const hash = await A.hashPassword(b.new_password);
  await db((c) => c.query('UPDATE authn.platform_admin SET password_hash = $2, must_change_password = false WHERE admin_id = $1', [req.admin.adminId, hash]));
  adminAuth.invalidate(req.admin.adminId);
  res.json({ changed: true });
}));

const ADMIN_COLS = `admin_id, email, display_name, active, mfa_enabled_at IS NOT NULL AS mfa_enabled, must_change_password,
  (locked_until > now()) AS locked, last_login_at, created_at, to_jsonb(platform_admin)->'duties' AS duties`;

router.get('/admin/accounts', ...adminOnly, wrap(async (_req, res) => {
  res.json(await db(async (c) => (await c.query(`SELECT ${ADMIN_COLS} FROM authn.platform_admin ORDER BY created_at`)).rows));
}));

router.post('/admin/accounts', ...adminOnly, wrap(async (req, res) => {
  const b = req.body || {};
  const email = normEmail(b.email);
  const name = String(b.display_name || '').trim();
  if (!validEmail(email)) fail(400, 'invalid_email');
  if (name.length < 2 || name.length > 120) fail(400, 'invalid_display_name');
  const ready = await dutyReady();
  const duties = ready ? DUTY.parse(b.duties) : null; // ผู้ดูแลใหม่ต้องระบุหน้าที่เสมอ
  if (ready && !duties) fail(400, 'duties_required');
  const temp = A.tempPassword();
  const hash = await A.hashPassword(temp);
  try {
    const row = await db(async (c) => (await c.query(
      `INSERT INTO authn.platform_admin (email, display_name, password_hash, must_change_password, created_by${ready ? ', duties' : ''})
       VALUES ($1, $2, $3, true, $4${ready ? ', $5::text[]' : ''}) RETURNING ${ADMIN_COLS}`, [email, name, hash, req.admin.adminId, ...(ready ? [duties] : [])],
    )).rows[0]);
    adminAuth.invalidate();
    res.status(201).json({ ...row, temp_password: temp });
  } catch (e) {
    if (e.code === '23505') fail(409, 'email_already_exists');
    throw e;
  }
}));

const dutyReady = () => db(async (c) => (await c.query(`SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'authn.platform_admin'::regclass AND attname = 'duties' AND NOT attisdropped) AS ok`)).rows[0].ok);
async function updateAdmin(req, res, sql, { notSelf = false, keepOneActive = false, args = [] } = {}) {
  const id = req.params.id;
  if (!isUuid(id)) fail(404, 'admin_not_found');
  if (notSelf && id === req.admin.adminId) fail(409, 'cannot_apply_to_self');
  const row = await tx(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('authn.admin.manage'))`);
    if (keepOneActive) {
      // ต้องเหลือเจ้าของระบบที่เข้าได้จริงอย่างน้อย 1 คน
      const n = (await c.query(`SELECT count(*)::int AS n FROM authn.platform_admin WHERE active AND mfa_enabled_at IS NOT NULL AND admin_id <> $1 AND COALESCE(to_jsonb(platform_admin)->'duties' ? 'owner', true)`, [id])).rows[0].n;
      if (n < 1) fail(409, 'last_active_admin');
    }
    const r = (await c.query(`${sql} WHERE admin_id = $1 RETURNING ${ADMIN_COLS}`, [id, ...args])).rows[0];
    if (!r) fail(404, 'admin_not_found');
    return r;
  });
  adminAuth.invalidate(id);
  return row;
}
router.post('/admin/accounts/:id/deactivate', ...adminOnly, wrap(async (req, res) => {
  res.json(await updateAdmin(req, res, 'UPDATE authn.platform_admin SET active = false', { notSelf: true, keepOneActive: true }));
}));
router.post('/admin/accounts/:id/activate', ...adminOnly, wrap(async (req, res) => {
  res.json(await updateAdmin(req, res, 'UPDATE authn.platform_admin SET active = true'));
}));
/** กำหนดหน้าที่ของผู้ดูแล { duties: [...] } — มีผลทันที */
router.post('/admin/accounts/:id/duties', ...adminOnly, wrap(async (req, res) => {
  if (!(await dutyReady())) fail(503, 'not_ready');
  const duties = DUTY.parse((req.body || {}).duties);
  if (!duties) fail(400, 'duties_required');
  res.json(await updateAdmin(req, res, 'UPDATE authn.platform_admin SET duties = $2::text[]', { notSelf: true, keepOneActive: !duties.includes('owner'), args: [duties] }));
}));
router.post('/admin/accounts/:id/unlock', ...adminOnly, wrap(async (req, res) => {
  res.json(await updateAdmin(req, res, 'UPDATE authn.platform_admin SET locked_until = NULL, failed_count = 0'));
}));
router.post('/admin/accounts/:id/reset-mfa', ...adminOnly, wrap(async (req, res) => {
  res.json(await updateAdmin(req, res, 'UPDATE authn.platform_admin SET totp_secret_enc = NULL, mfa_enabled_at = NULL, totp_last_step = NULL', { notSelf: true }));
}));
router.post('/admin/accounts/:id/reset-password', ...adminOnly, wrap(async (req, res) => {
  const temp = A.tempPassword();
  const hash = await A.hashPassword(temp);
  const id = req.params.id;
  if (!isUuid(id)) fail(404, 'admin_not_found');
  if (id === req.admin.adminId) fail(409, 'cannot_apply_to_self');
  const row = await db(async (c) => (await c.query(
    `UPDATE authn.platform_admin SET password_hash = $2, must_change_password = true, failed_count = 0, locked_until = NULL
      WHERE admin_id = $1 RETURNING ${ADMIN_COLS}`, [id, hash],
  )).rows[0]);
  if (!row) fail(404, 'admin_not_found');
  adminAuth.invalidate(id);
  res.json({ ...row, temp_password: temp });
}));

router.get('/admin/actions', ...adminOnly, wrap(async (req, res) => {
  const adminId = isUuid(req.query.admin_id) ? req.query.admin_id : null;
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  res.json(await db(async (c) => (await c.query(
    `SELECT l.log_id, l.at, l.method, l.path, l.status, l.admin_id, a.email, a.display_name
       FROM authn.admin_action_log l LEFT JOIN authn.platform_admin a ON a.admin_id = l.admin_id
      WHERE ($1::uuid IS NULL OR l.admin_id = $1) ORDER BY l.log_id DESC LIMIT $2`, [adminId, limit],
  )).rows));
}));

router.get('/admin/subjects', ...adminOnly, wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) fail(400, 'query_too_short');
  const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
  const digits = q.replace(/\D/g, '');
  const rows = await db(async (c) => {
    const found = [];
    const add = (type, list) => list.forEach((r) => found.push({ type, id: r.id }));
    add('farmer', (await c.query(
      `SELECT farmer_id AS id FROM identity.farmer WHERE full_name ILIKE $1 OR ($2 <> '' AND length($2) >= 6 AND regexp_replace(coalesce(phone,''), '\\D', '', 'g') LIKE '%' || $2 || '%') LIMIT 10`, [like, digits],
    )).rows);
    add('organization', (await c.query('SELECT org_id AS id FROM identity.organization WHERE org_name ILIKE $1 OR tax_id = $2 LIMIT 10', [like, q])).rows);
    add('organization_member', (await c.query('SELECT member_id AS id FROM identity.organization_member WHERE full_name ILIKE $1 AND auth_subject_id IS NOT NULL LIMIT 10', [like])).rows);
    add('government_officer', (await c.query('SELECT officer_id AS id FROM identity.government_officer WHERE full_name ILIKE $1 LIMIT 10', [like])).rows);
    const list = await describe(c, found);
    const counts = (await c.query(
      `SELECT subject_type, subject_id, count(*)::int AS n FROM authn.login_identity
        WHERE revoked_at IS NULL AND subject_id = ANY($1::uuid[]) GROUP BY 1, 2`, [list.map((x) => x.subject_id)],
    )).rows;
    return list.map((x) => ({ ...x, identities: (counts.find((k) => k.subject_type === x.subject_type && k.subject_id === x.subject_id) || {}).n || 0 }));
  });
  res.json(rows);
}));

router.post('/admin/recovery-codes', ...adminOnly, wrap(async (req, res) => {
  const b = req.body || {};
  if (!A.SUBJECT_TYPES.includes(b.subject_type) || !isUuid(b.subject_id)) fail(400, 'invalid_subject');
  const reason = String(b.reason || '').trim();
  if (reason.length < 5 || reason.length > 300) fail(400, 'reason_required');
  const code = A.recoveryCode();
  const out = await db(async (c) => {
    const d = (await describe(c, [{ type: b.subject_type, id: b.subject_id }]))[0];
    if (!d) fail(404, 'account_not_found');
    const r = (await c.query(
      `INSERT INTO authn.recovery_code (code_hmac, subject_type, subject_id, reason, issued_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + interval '24 hours') RETURNING expires_at`,
      [A.hmacHex('recovery', code), b.subject_type, b.subject_id, reason, req.admin.adminId],
    )).rows[0];
    return { code, expires_at: r.expires_at, display_name: d.display_name, subject_type: b.subject_type };
  });
  res.status(201).json(out);
}));

// ---------------------------------------------------------------------------
router.use((err, _req, res, next) => {
  if (err && err.expose) return res.status(err.status).json(err.expose);
  if (adminAuth.isMissingSchema(err)) return res.status(503).json({ error: 'auth_migration_not_applied' });
  return next(err);
});

module.exports = router;
module.exports.helpers = { describe, findByPhone };
