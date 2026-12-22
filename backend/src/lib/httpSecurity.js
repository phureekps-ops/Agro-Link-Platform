/**
 * ความปลอดภัยระดับ HTTP ของ API — CORS เฉพาะโดเมนของ AgroLink, security headers, จำกัดจำนวนคำขอ
 *
 * CORS (เว็บไหนเรียก API จากเบราว์เซอร์ได้)
 *   ค่าเริ่มต้น: www.agrolinkthai.com, agrolinkthai.com, agrolink-dairy-platform.netlify.app, agrolink-coop-hub.netlify.app
 *   CORS_ALLOWED_ORIGINS=https://a.example,https://b.example   เพิ่มโดเมน (ใช้กับปุ่ม LINE Login ด้วย)
 *   CORS_ALLOWED_ORIGINS=*                                     ทางหนีไฟ: เปิดทุกเว็บชั่วคราว
 *   โดเมนย่อยรายจังหวัด https://<ชื่อจังหวัด>.agrolinkthai.com (77 ชื่อจริงเท่านั้น · lib/provinceSubdomain.js · PROVINCE_SUBDOMAIN_BASE)
 *   ตอนพัฒนา (NODE_ENV ไม่ใช่ production) อนุญาต localhost / 127.0.0.1 / *.localhost ทุกพอร์ต
 *   คำขอที่ไม่มี Origin (LINE webhook, อุปกรณ์ IoT, server-to-server) ไม่ถูกกระทบ
 *
 * IP ผู้ใช้ (ใช้จำกัดจำนวนคำขอ/OTP): Render อยู่หลัง Cloudflare — ใช้ CF-Connecting-IP ซึ่ง Cloudflare เขียนทับเอง
 * ผู้ใช้ปลอมไม่ได้ (X-Forwarded-For ผู้ใช้ใส่ค่าหลอกนำหน้าได้ และค่าท้ายสุดเป็น IP ของ Cloudflare)
 *   CLIENT_IP_HEADER=true-client-ip  ใช้ header อื่นแทน (ถ้าเปลี่ยนผู้ให้บริการหน้า backend)
 *
 * จำกัดจำนวนคำขอ (นับในหน่วยความจำของแต่ละเครื่อง ต่อ IP): ตอบ 429 + Retry-After
 *   auth    เข้าสู่ระบบ/สมัคร/OTP/กู้บัญชี   RATE_LIMIT_AUTH (ค่าเริ่มต้น 30 ครั้ง / 5 นาที)
 *   device  อุปกรณ์ IoT                       RATE_LIMIT_DEVICE (1200 ครั้ง / นาที)
 *   api     คำขออื่นทั้งหมด                   RATE_LIMIT_API (600 ครั้ง / นาที — สำนักงานสหกรณ์หลายคนใช้ IP เดียวกันได้)
 *   RATE_LIMIT_DISABLED=true  ปิดทั้งหมด (ทางหนีไฟ)
 */
const DEFAULT_ORIGINS = [
  'https://www.agrolinkthai.com',
  'https://agrolinkthai.com',
  'https://agrolink-dairy-platform.netlify.app',
  'https://agrolink-coop-hub.netlify.app',
];

function isProduction(env = process.env) {
  return env.NODE_ENV === 'production';
}

function originList(env = process.env) {
  const set = new Set(DEFAULT_ORIGINS);
  const extra = [env.PUBLIC_SITE_URL, ...String(env.CORS_ALLOWED_ORIGINS || '').split(','), ...String(env.AUTH_ALLOWED_ORIGINS || '').split(',')];
  for (const v of extra) {
    const t = String(v || '').trim();
    if (!t || t === '*') continue;
    try { set.add(new URL(t).origin); } catch (e) { /* ข้ามค่าที่ไม่ใช่ URL */ }
  }
  return set;
}
function allowAll(env = process.env) {
  return String(env.CORS_ALLOWED_ORIGINS || '').split(',').some((v) => v.trim() === '*');
}
function isLocalDev(origin, env = process.env) {
  if (isProduction(env)) return false;
  try {
    const u = new URL(origin);
    return (['localhost', '127.0.0.1'].includes(u.hostname) || u.hostname.endsWith('.localhost')) && ['http:', 'https:'].includes(u.protocol);
  } catch (e) { return false; }
}
/** origin ที่เว็บเรียก API ได้ (ใช้กับ CORS และหน้าที่ LINE Login ส่งผู้ใช้กลับ) */
function isAllowedOrigin(origin, env = process.env) {
  if (!origin) return false;
  if (isLocalDev(origin, env)) return true;
  let o;
  try { o = new URL(origin).origin; } catch (e) { return false; }
  // eslint-disable-next-line global-require
  return o.startsWith('https://') && (originList(env).has(o) || require('./provinceSubdomain').isProvinceOrigin(o, env));
}

/** ตัวเลือกให้ package cors */
function corsOptions() {
  return {
    origin(origin, cb) {
      if (!origin || allowAll() || isAllowedOrigin(origin)) return cb(null, true);
      return cb(null, false); // ไม่ใส่ Access-Control-Allow-Origin → เบราว์เซอร์ไม่ให้เว็บนั้นอ่านผล
    },
    credentials: true,
    maxAge: 600,
    // ให้หน้าเว็บอ่านได้ว่ายังมีผลค้นหาเกินที่ส่งกลับ (GET /auth/member-organizations)
    exposedHeaders: ['X-Has-More'],
  };
}

function clientIp(req, env = process.env) {
  const name = String(env.CLIENT_IP_HEADER || 'cf-connecting-ip').toLowerCase();
  const h = String(req.get(name) || '').trim();
  if (h && h.length <= 64) return h;
  if (!isProduction(env)) {
    // ตอนพัฒนา/ทดสอบไม่มี Cloudflare — ใช้ค่าท้ายสุดของ X-Forwarded-For
    const xf = String(req.get('x-forwarded-for') || '').split(',').map((x) => x.trim()).filter(Boolean).pop();
    if (xf) return xf;
  }
  return req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
}

/** security headers สำหรับคำตอบของ API */
function securityHeaders(req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'cross-origin', // รูป /media ฝังในหน้าเว็บ agrolinkthai.com
    'Content-Security-Policy': "frame-ancestors 'none'",
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (isProduction()) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

// ---------------------------------------------------------------------------
// จำกัดจำนวนคำขอ (fixed window ต่อ IP)
// ---------------------------------------------------------------------------
const AUTH_PATHS = [
  /^\/auth\/(login|register|org-register|recovery|exchange|select|admin-login)$/,
  /^\/auth\/otp\//,
  /^\/auth\/line\/start$/,
  /^\/membership\/(register|activate)$/,
  /^\/auth\/admin\/(login|bootstrap|mfa|enroll|password)$/,
  /^\/workos\/auth\//,
];
const PARTNER_PREFIX = '/api/v1/logistics'; // คู่ค้า API: จำกัดต่อกุญแจอีกชั้นใน routes/partnerApi.js
const DEVICE_PREFIXES = ['/logistics-iot', '/dairy-iot', '/mushroom-iot'];
const EXEMPT_PREFIXES = ['/health', '/line']; // LINE webhook ตรวจลายเซ็นเองอยู่แล้ว และมาจาก server ของ LINE

function bucketOf(req) {
  const p = req.path;
  if (EXEMPT_PREFIXES.some((x) => p === x || p.startsWith(`${x}/`))) return null;
  if (p === PARTNER_PREFIX || p.startsWith(`${PARTNER_PREFIX}/`)) return 'partner';
  if (DEVICE_PREFIXES.some((x) => p === x || p.startsWith(`${x}/`))) return 'device';
  if (req.method !== 'GET' && AUTH_PATHS.some((re) => re.test(p))) return 'auth';
  return 'api';
}
function limits(env = process.env) {
  const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    auth: { max: n(env.RATE_LIMIT_AUTH, 30), windowMs: 5 * 60e3 },
    device: { max: n(env.RATE_LIMIT_DEVICE, 1200), windowMs: 60e3 },
    partner: { max: n(env.RATE_LIMIT_PARTNER, 6000), windowMs: 60e3 },
    api: { max: n(env.RATE_LIMIT_API, 600), windowMs: 60e3 },
  };
}

function createRateLimiter({ now = () => Date.now(), env = process.env } = {}) {
  const hits = new Map(); // `${bucket}|${ip}` → { start, count }
  const sweep = setInterval(() => {
    const t = now();
    for (const [k, v] of hits) if (t - v.start > 10 * 60e3) hits.delete(k);
  }, 60e3);
  if (sweep.unref) sweep.unref();
  function middleware(req, res, next) {
    if (String(env.RATE_LIMIT_DISABLED || '').toLowerCase() === 'true' || req.method === 'OPTIONS') return next();
    if (env.NODE_ENV === 'test' && env.RATE_LIMIT_IN_TEST !== '1') return next(); // ชุดทดสอบยิงคำขอถี่จาก IP เดียว
    const bucket = bucketOf(req);
    if (!bucket) return next();
    const { max, windowMs } = limits(env)[bucket];
    const key = `${bucket}|${clientIp(req, env)}`;
    const t = now();
    let h = hits.get(key);
    if (!h || t - h.start >= windowMs) { h = { start: t, count: 0 }; hits.set(key, h); }
    h.count += 1;
    res.set('RateLimit-Limit', String(max));
    res.set('RateLimit-Remaining', String(Math.max(0, max - h.count)));
    if (h.count > max) {
      const retry = Math.max(1, Math.ceil((h.start + windowMs - t) / 1000));
      res.set('Retry-After', String(retry));
      return res.status(429).json({ error: 'rate_limited', retry_after: retry });
    }
    return next();
  }
  middleware.reset = () => hits.clear();
  return middleware;
}

module.exports = {
  DEFAULT_ORIGINS, originList, isAllowedOrigin, allowAll, corsOptions, clientIp, securityHeaders,
  createRateLimiter, bucketOf, limits,
};
