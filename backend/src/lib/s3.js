/**
 * ไคลเอนต์ S3 ขนาดเล็ก (AWS Signature V4) — ใช้กับ Cloudflare R2, AWS S3 หรือบริการที่ใช้มาตรฐาน S3 ได้ทั้งหมด
 * ไม่พึ่ง AWS SDK (ลดขนาด/จำนวน dependency) ใช้แค่ PUT / GET / HEAD object แบบ path-style
 *
 *   S3_ENDPOINT          https://<ACCOUNT_ID>.r2.cloudflarestorage.com   (AWS: https://s3.ap-southeast-1.amazonaws.com)
 *   S3_BUCKET            ชื่อ bucket (ตั้งเป็น private — ไม่ต้องเปิด public)
 *   S3_REGION            R2 = auto (ค่าเริ่มต้น) · AWS = ap-southeast-1
 *   S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY   คีย์ที่ให้สิทธิ์อ่าน/เขียนเฉพาะ bucket นี้
 *   S3_PREFIX            (ไม่บังคับ) โฟลเดอร์นำหน้าทุกไฟล์ เช่น prod/
 */
const crypto = require('crypto');

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function config(env = process.env) {
  if (!env.S3_ENDPOINT || !env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) return null;
  return {
    endpoint: env.S3_ENDPOINT.replace(/\/+$/, ''),
    bucket: env.S3_BUCKET,
    region: env.S3_REGION || 'auto',
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    prefix: (env.S3_PREFIX || '').replace(/^\/+/, ''),
  };
}

const sha256hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
/** RFC 3986 encoding ตามที่ SigV4 กำหนด (คง / ไว้ในส่วน path) */
function uriEncode(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}
function amzDate(now) {
  return now.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

/**
 * เซ็นคำขอแบบ SigV4 · คืน headers ที่ต้องส่ง (รวม Authorization)
 * headers ที่ส่งเข้ามาจะถูกเซ็นทั้งหมด (ใช้ชื่อตัวเล็ก)
 */
function sign({ method, url, headers = {}, payloadHash = EMPTY_SHA256, accessKeyId, secretAccessKey, region, service = 's3', now = new Date() }) {
  const u = new URL(url);
  const date = amzDate(now);
  const day = date.slice(0, 8);
  const h = {};
  Object.entries(headers).forEach(([k, v]) => { h[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' '); });
  h.host = u.host;
  h['x-amz-date'] = date;
  h['x-amz-content-sha256'] = payloadHash;
  const names = Object.keys(h).sort();
  const canonicalHeaders = names.map((k) => `${k}:${h[k]}\n`).join('');
  const signedHeaders = names.join(';');
  const path = u.pathname.split('/').map((seg) => uriEncode(decodeURIComponent(seg))).join('/') || '/';
  const query = [...u.searchParams.entries()].map(([k, v]) => [uriEncode(k), uriEncode(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : (a[0] < b[0] ? -1 : 1))).map(([k, v]) => `${k}=${v}`).join('&');
  const canonicalRequest = [method, path, query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', date, scope, sha256hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${secretAccessKey}`, day);
  const kSigning = hmac(hmac(hmac(kDate, region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  return {
    ...h,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    signature,
  };
}

function objectUrl(cfg, key) {
  const k = `${cfg.prefix}${key}`.split('/').map((s) => uriEncode(s)).join('/');
  return `${cfg.endpoint}/${uriEncode(cfg.bucket)}/${k}`;
}

async function request(cfg, method, key, { body = null, contentType = null, range = null, fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const url = objectUrl(cfg, key);
  const extra = { ...(contentType ? { 'content-type': contentType } : {}), ...(range ? { range } : {}) };
  const signed = sign({
    method, url, headers: extra, payloadHash: body ? sha256hex(body) : EMPTY_SHA256,
    accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region,
  });
  delete signed.signature;
  delete signed.host; // fetch ใส่ host เอง (ค่าเดียวกับที่เซ็น)
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { method, headers: signed, body: body || undefined, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function failFrom(res, op) {
  const text = await res.text().catch(() => '');
  const code = (/<Code>([^<]+)<\/Code>/.exec(text) || [])[1] || '';
  const e = new Error(`s3_${op}_failed_${res.status}${code ? `_${code}` : ''}`);
  e.status = res.status;
  return e;
}

async function putObject(cfg, key, body, contentType, opts = {}) {
  const res = await request(cfg, 'PUT', key, { ...opts, body, contentType });
  if (!res.ok) throw await failFrom(res, 'put');
  await res.arrayBuffer().catch(() => null);
}
/** คืน Buffer หรือ null ถ้าไม่มีไฟล์ */
async function getObject(cfg, key, opts = {}) {
  const res = await request(cfg, 'GET', key, opts);
  if (res.status === 404) { await res.arrayBuffer().catch(() => null); return null; }
  if (!res.ok) throw await failFrom(res, 'get');
  return Buffer.from(await res.arrayBuffer());
}
async function headObject(cfg, key, opts = {}) {
  const res = await request(cfg, 'HEAD', key, opts);
  if (res.status === 404) return false;
  if (!res.ok) throw await failFrom(res, 'head');
  return true;
}

/** ลบไฟล์ (ไม่มีอยู่แล้ว = สำเร็จ) */
async function deleteObject(cfg, key, opts = {}) {
  const res = await request(cfg, 'DELETE', key, opts);
  if (!res.ok && res.status !== 404) throw await failFrom(res, 'delete');
  await res.arrayBuffer().catch(() => null);
}

module.exports = { config, sign, objectUrl, putObject, getObject, headObject, deleteObject, EMPTY_SHA256, sha256hex };
