/**
 * เข้าสู่ระบบด้วย Google ของสมาชิก (grant_auth_google_sg1.sql) — คนละชุดกับ WorkOS ซึ่งรับเฉพาะพนักงาน (GOOGLE_CLIENT_ID แบบ Internal)
 *   เปิดเมื่อมี MEMBER_GOOGLE_CLIENT_ID + MEMBER_GOOGLE_CLIENT_SECRET และฐานข้อมูลรับช่องทาง 'google' แล้ว
 */
const configured = () => Boolean(process.env.MEMBER_GOOGLE_CLIENT_ID && process.env.MEMBER_GOOGLE_CLIENT_SECRET);

let known = false;
/** รัน SQL แล้วหรือยัง (จำเฉพาะเมื่อพร้อม) */
async function ready(c) {
  if (!known) known = (await c.query(`SELECT 1 FROM pg_constraint WHERE conname = 'login_identity_kind_check' AND conrelid = to_regclass('authn.login_identity') AND pg_get_constraintdef(oid) LIKE '%google%'`)).rowCount > 0;
  return known;
}

function authUrl({ redirectUri, state, nonce }) {
  const q = new URLSearchParams({
    client_id: process.env.MEMBER_GOOGLE_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile',
    state, nonce, prompt: 'select_account',
  });
  return `${process.env.GOOGLE_OAUTH_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth'}?${q}`;
}

/** som•••@gmail.com */
function maskEmail(e) {
  const [n, d] = String(e || '').split('@');
  return d ? `${n.slice(0, Math.min(3, Math.ceil(n.length / 2)))}•••@${d}`.slice(0, 80) : null;
}

/** แลก code แล้วตรวจ id_token — มาจาก token endpoint ของ Google โดยตรงผ่าน TLS ด้วย client secret (OIDC Core §3.1.3.7) */
async function profile({ code, redirectUri, nonce }) {
  const r = await fetch(process.env.GOOGLE_OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({
      code, client_id: process.env.MEMBER_GOOGLE_CLIENT_ID, client_secret: process.env.MEMBER_GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri, grant_type: 'authorization_code',
    }).toString(),
  });
  const tok = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`google_token_${r.status}_${tok.error || ''}`);
  const part = String(tok.id_token || '').split('.')[1];
  if (!part) throw new Error('google_no_id_token');
  const p = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(p.iss)) throw new Error('google_bad_iss');
  if (p.aud !== process.env.MEMBER_GOOGLE_CLIENT_ID) throw new Error('google_bad_aud');
  if (!p.exp || p.exp < Math.floor(Date.now() / 1000)) throw new Error('google_expired');
  if (!nonce || p.nonce !== nonce) throw new Error('google_bad_nonce');
  if (!/^[A-Za-z0-9_-]{6,255}$/.test(String(p.sub || ''))) throw new Error('google_bad_sub');
  const email = [true, 'true'].includes(p.email_verified) && String(p.email || '').length <= 254 ? String(p.email || '').toLowerCase() : '';
  return { id: String(p.sub), name: String(p.name || '').slice(0, 200), email };
}

module.exports = { configured, ready, authUrl, maskEmail, profile };
