/**
 * เชื่อมระบบคู่ค้า (ระบบขนส่งรวม ช่วง 10 · db/grant_logistics_partner_lg10.sql) — ส่วนกลางของ /api/v1/logistics
 *   newKey / findKey / token        กุญแจ API (เก็บเฉพาะค่าแฮช) และ access token แบบ OAuth 2.0 client_credentials อายุ 1 ชั่วโมง
 *   sign / verify                   ลายเซ็น HMAC-SHA256 ของคำขอและ webhook (มีเวลากำกับ คลาดได้ 5 นาที)
 *   once                            Idempotency-Key: คีย์เดิม + ข้อมูลเดิม = ผลเดิม · ข้อมูลต่าง = 409
 *   call                            เรียกเส้นทางเดิมของแพลตฟอร์มในนามองค์กรของกุญแจ — กติกาเดียวกับหน้าเว็บทุกข้อ
 *   ping / flush                    ส่ง webhook ลองซ้ำเว้นช่วง 8 ครั้ง (ประมาณ 2 วัน) แล้วเข้าคิวตรวจ
 */
const crypto = require('crypto');
const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const jwt = require('jsonwebtoken');

const { withServiceRole, withSessionContext } = require('../db/pool');
const { encryptSecret, decryptSecret } = require('./authn');
const { fail, str, txn } = require('./logisticsCommon');
const NT = require('./workNotify');

const SCOPES = {
  quotes: 'ขอราคา', 'shipments.read': 'ดูงานขนส่ง', 'shipments.create': 'เรียกรถและยกเลิก (ผู้เรียกรถ)', 'jobs.respond': 'รับงาน ปฏิเสธ เสนอราคา จัดรถ (ผู้ขนส่ง)', 'jobs.update': 'ส่งสถานะ พิกัด หลักฐาน แจ้งเหตุ (ผู้ขนส่ง)',
  'settlements.read': 'ดูยอดเงิน', webhooks: 'ตั้งค่า webhook',
};
const EVENTS = {
  'shipment.created': 'สร้างงานแล้ว', 'shipment.quoted': 'มีผู้ขนส่งเสนอราคา', 'offer.created': 'มีงานเสนอถึงท่าน', 'offer.expired': 'ข้อเสนอหมดเวลา', 'offer.withdrawn': 'ข้อเสนอถูกถอน', 'shipment.accepted': 'มีผู้รับงานแล้ว', 'shipment.assigned': 'กำหนดรถแล้ว',
  'shipment.picked_up': 'รับสินค้าแล้ว', 'shipment.in_transit': 'กำลังขนส่ง', 'shipment.stop_updated': 'จุดรับ-ส่งเปลี่ยนสถานะ', 'shipment.delayed': 'ล่าช้า', 'shipment.exception': 'มีเหตุขัดข้อง', 'custody.changed': 'ส่งมอบหางหรือตู้แล้ว', 'shipment.delivered': 'ส่งถึงแล้ว',
  'shipment.completed': 'ผู้รับยืนยันแล้ว', 'shipment.cancelled': 'ยกเลิกแล้ว', 'settlement.completed': 'จ่ายครบแล้ว',
};
const STATUS = ['open', 'accepted', 'assigned', 'picked_up', 'in_transit', 'delivered', 'completed', 'cancelled'];
/** สถานะของตารางงานกลาง (v_transport_work) → สถานะของ API */
const fromStd = (s) => ({ awarded: 'accepted', loading: 'picked_up' }[s] || s);

// ---------------------------------------------------------------- กุญแจ
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const KEY_RE = /^agl_(live|test)_[A-Za-z0-9]{12}_[A-Za-z0-9_-]{43}$/;
const rand = (n) => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; return Array.from({ length: n }, () => A[crypto.randomInt(A.length)]).join(''); };
function newKey(live) { const prefix = `agl_${live ? 'live' : 'test'}_${rand(12)}`; const key = `${prefix}_${crypto.randomBytes(32).toString('base64url')}`; return { key, prefix, hash: sha(key) }; }
const newSecret = () => `whsec_${crypto.randomBytes(32).toString('base64url')}`;
const cleanIp = (ip) => { const x = String(ip || '').replace(/^::ffff:/i, ''); return net.isIP(x) ? x : null; };
/** where: { hash } หรือ { id } → แถวกุญแจ + สถานะคู่ค้า · ไม่ผ่านเงื่อนไข = โยน 401/403 */
async function findKey({ hash = null, id = null }, ip) {
  const k = await withServiceRole(async (c) => {
    const r = (await c.query(
      `SELECT k.*, p.status AS partner_status, p.rate_per_min, o.org_name, o.kyb_status, k.expires_at <= now() AS expired, cardinality(k.ip_allow) = 0 OR COALESCE($3::inet <<= ANY (k.ip_allow), false) AS ip_ok
         FROM logistics.api_key k JOIN logistics.api_partner p ON p.org_id = k.org_id JOIN identity.organization o ON o.org_id = k.org_id WHERE k.key_hash = $1 OR k.key_id = $2`, [hash, id, cleanIp(ip)],
    )).rows[0];
    if (r && !r.revoked_at && !r.expired && r.ip_ok && (!r.last_used_at || Date.now() - r.last_used_at.getTime() > 60e3)) await c.query('UPDATE logistics.api_key SET last_used_at = now(), last_ip = $2 WHERE key_id = $1', [r.key_id, cleanIp(ip)]);
    return r;
  });
  if (!k || k.revoked_at) fail(401, 'invalid_api_key');
  if (k.expired) fail(401, 'api_key_expired');
  if (!k.ip_ok) fail(403, 'ip_not_allowed', { ip: cleanIp(ip) });
  if (k.partner_status === 'suspended' || k.kyb_status !== 'Verified') fail(403, 'partner_suspended');
  if (k.livemode && k.partner_status !== 'live') fail(403, 'partner_not_live');
  return k;
}
const TOKEN_S = 3600;
const token = (k) => jwt.sign({ typ: 'partner', key: k.key_id }, process.env.JWT_SECRET, { expiresIn: TOKEN_S });
/** ค่าใน Authorization: Bearer → กุญแจ */
async function authenticate(value, ip) {
  if (KEY_RE.test(value)) return findKey({ hash: sha(value) }, ip);
  let p; try { p = jwt.verify(value, process.env.JWT_SECRET); } catch (e) { fail(401, e.name === 'TokenExpiredError' ? 'token_expired' : 'invalid_api_key'); }
  if (!p || p.typ !== 'partner' || !p.key) fail(401, 'invalid_api_key');
  return findKey({ id: p.key }, ip);
}

// ---------------------------------------------------------------- ลายเซ็น
const SKEW_S = 300;
const mac = (secret, text) => crypto.createHmac('sha256', secret).update(text).digest('hex');
/** ค่าของ X-AgroLink-Signature — webhook: เวลา.เนื้อหา · คำขอ: เวลา.METHOD.path.เนื้อหา */
const sign = (secret, body, { t = Math.floor(Date.now() / 1000), method = null, path = null } = {}) => `t=${t},v1=${mac(secret, `${[t, method, path].filter((x) => x !== null).join('.')}.${body}`)}`;
function verify(secret, header, body, { method = null, path = null, now = Date.now() } = {}) {
  const m = /^t=(\d{9,11}),v1=([0-9a-f]{64})$/.exec(String(header || '')); if (!m) return 'signature_required';
  if (Math.abs(now / 1000 - Number(m[1])) > SKEW_S) return 'signature_expired';
  const want = sign(secret, body, { t: Number(m[1]), method, path }).split('v1=')[1];
  return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(m[2])) ? null : 'signature_invalid';
}

// ---------------------------------------------------------------- จำกัดจำนวนคำขอต่อกุญแจ
const hits = new Map();
function rate(id, max, now = Date.now()) {
  let h = hits.get(id); if (!h || now - h.at >= 60e3) { h = { at: now, n: 0 }; hits.set(id, h); if (hits.size > 5000) for (const [k, v] of hits) if (now - v.at > 60e3) hits.delete(k); }
  h.n += 1; return { left: Math.max(0, max - h.n), retry: h.n > max ? Math.max(1, Math.ceil((h.at + 60e3 - now) / 1000)) : 0 };
}

// ---------------------------------------------------------------- คำสั่งซ้ำ
/** fn() → { status, body } · เก็บเฉพาะผลที่สำเร็จ (คำสั่งที่ไม่ผ่านไม่ได้เปลี่ยนข้อมูล แก้แล้วส่งคีย์เดิมได้) */
async function once(keyId, idem, hash, fn) {
  if (!/^[\x21-\x7e]{8,128}$/.test(String(idem || ''))) fail(400, 'idempotency_key_required');
  const old = await withServiceRole((c) => txn(c, async () => {
    if ((await c.query('INSERT INTO logistics.api_idempotency (key_id, idem_key, body_hash) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [keyId, idem, hash])).rowCount) return null;
    const r = (await c.query(`SELECT *, created_at < now() - interval '2 minutes' AS stale FROM logistics.api_idempotency WHERE key_id = $1 AND idem_key = $2 FOR UPDATE`, [keyId, idem])).rows[0];
    if (!r) fail(409, 'request_in_progress');
    if (r.body_hash !== hash) fail(409, 'idempotency_key_reused');
    if (r.status_code) return r;
    if (!r.stale) fail(409, 'request_in_progress');   // เครื่องหยุดกลางคำขอก่อนหน้า: เกิน 2 นาทีทำใหม่ได้
    await c.query('UPDATE logistics.api_idempotency SET created_at = now() WHERE key_id = $1 AND idem_key = $2', [keyId, idem]); return null;
  }));
  if (old) return { status: old.status_code, body: old.response, replay: true };
  const drop = () => withServiceRole((c) => c.query('DELETE FROM logistics.api_idempotency WHERE key_id = $1 AND idem_key = $2 AND status_code IS NULL', [keyId, idem])).catch(() => {});
  let r; try { r = await fn(); } catch (e) { await drop(); throw e; }
  const { secret: _s, ...keep } = r.body;   // ความลับแสดงครั้งเดียว ไม่เก็บ
  await withServiceRole((c) => c.query('UPDATE logistics.api_idempotency SET status_code = $3, response = $4 WHERE key_id = $1 AND idem_key = $2', [keyId, idem, r.status, JSON.stringify(keep)]));
  return r;
}
/** รหัสเหตุการณ์คงที่จากคีย์ — ส่งซ้ำหลังผลเดิมหมดอายุก็ไม่เกิดรายการซ้ำ */
const eventId = (keyId, idem) => { const h = sha(`${keyId}:${idem}`); return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };

// ---------------------------------------------------------------- เรียกเส้นทางเดิมภายในเครื่อง
/** req.apiCall ตั้งได้จากโค้ดฝั่งเซิร์ฟเวอร์เท่านั้น (middleware/auth.js) · ผลไม่สำเร็จ = โยน error รูปแบบเดียวกับ fail() */
function call(req, router, method, url, body, { org = null, keyId = null, hook = null } = {}) {
  return new Promise((resolve, reject) => {
    const sub = Object.create(req);
    const own = { method, url, originalUrl: url, baseUrl: '', params: {}, body: body === undefined ? {} : body, _parsedUrl: undefined, subject: undefined, actingStaff: undefined, resolvedStaff: undefined, apiCall: { orgId: org, keyId, hook } };
    for (const [k, value] of Object.entries(own)) Object.defineProperty(sub, k, { value, writable: true, configurable: true, enumerable: true });
    const res = { statusCode: 200, status(s) { this.statusCode = s; return this; }, set() { return this; }, setHeader() {}, json(b) { if (this.statusCode < 400) resolve(b); else { const { error, ...x } = b || {}; try { fail(this.statusCode, error || 'request_failed', x); } catch (e) { reject(e); } } return this; } };
    router.handle(sub, res, (err) => { if (err) reject(err); else try { fail(404, 'not_found'); } catch (e) { reject(e); } });
  });
}

// ---------------------------------------------------------------- เทียบสถานะ
async function statusMap(c, org) {
  const rows = (await c.query('SELECT partner_code, status, outbound FROM logistics.api_status_map WHERE org_id = $1 ORDER BY status, partner_code', [org])).rows;
  return { rows, out: (s) => (rows.find((r) => r.status === s && r.outbound) || {}).partner_code || null, in: (v) => { const x = str(v); return STATUS.includes(x) ? x : (rows.find((r) => r.partner_code.toUpperCase() === x.toUpperCase()) || {}).status || null; } };
}
async function saveStatusMap(c, org, items) {
  if (!Array.isArray(items) || items.length > 100) fail(400, 'invalid_input', { field: 'items' });
  const seen = new Set(); const outs = new Set();
  const rows = items.map((x) => {
    const code = str(x && x.partner_code); const status = str(x && x.status); if (!code || code.length > 60) fail(400, 'invalid_input', { field: 'partner_code' }); if (!STATUS.includes(status)) fail(400, 'invalid_status', { field: 'status' });
    if (STATUS.includes(code) && code !== status) fail(409, 'status_code_reserved', { partner_code: code });   // ชื่อสถานะมาตรฐานใช้หมายถึงอย่างอื่นไม่ได้
    if (seen.has(code.toUpperCase())) fail(409, 'duplicate_status_code', { partner_code: code }); seen.add(code.toUpperCase());
    const outbound = x.outbound === true; if (outbound) { if (outs.has(status)) fail(409, 'duplicate_outbound', { status }); outs.add(status); } return [code, status, outbound];
  });
  await c.query('DELETE FROM logistics.api_status_map WHERE org_id = $1', [org]);
  for (const r of rows) await c.query('INSERT INTO logistics.api_status_map (org_id, partner_code, status, outbound) VALUES ($1, $2, $3, $4)', [org, ...r]); // eslint-disable-line no-await-in-loop
  return { items: (await statusMap(c, org)).rows };
}

// ---------------------------------------------------------------- webhook
const blocked = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) blocked.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 127], ['64:ff9b::', 96], ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) blocked.addSubnet(a, n, 'ipv6');
const isPublicIp = (ip) => { const x = String(ip).replace(/^::ffff:(?=\d+\.)/i, ''); const v = net.isIP(x); return v !== 0 && !/^::ffff:/i.test(x) && !blocked.check(x, v === 6 ? 'ipv6' : 'ipv4'); };
const localOk = (u) => process.env.NODE_ENV === 'test' && u.protocol === 'http:' && u.hostname === '127.0.0.1';
/** https เท่านั้น · ชื่อโดเมนสาธารณะ · ไม่มีรหัสผ่านใน URL */
function readUrl(v) {
  let u; try { u = new URL(str(v)); } catch { fail(400, 'invalid_webhook_url', { field: 'url' }); }
  if (localOk(u)) return u.href;
  if (u.protocol !== 'https:' || u.username || u.password || u.hash || !['', '443', '8443'].includes(u.port) || net.isIP(u.hostname.replace(/^\[|\]$/g, '')) || !/\.[a-z][a-z0-9-]+$/i.test(u.hostname) || /\.(local|internal|localhost|home|lan|arpa)$/i.test(u.hostname) || u.href.length > 500) fail(400, 'invalid_webhook_url', { field: 'url' });
  return u.href;
}
/** ตรวจ IP ปลายทางตอนต่อจริงทุกครั้ง (กันโดเมนที่ชี้กลับเข้าเครือข่ายภายใน) */
const safeLookup = (host, opt, cb) => dns.lookup(host, { all: true }, (err, list) => {
  if (err) return cb(err); if (!list.length || list.some((a) => !isPublicIp(a.address))) return cb(Object.assign(new Error('private_address'), { code: 'private_address' }));
  return opt && opt.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
});
function post(url, headers, body, timeout = 10e3) {
  return new Promise((resolve) => {
    const u = new URL(url); const local = localOk(u); let done = false; const end = (r) => { if (!done) { done = true; clearTimeout(t); resolve(r); } };
    const req = (local ? http : https).request(u, { method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }, ...(local ? {} : { lookup: safeLookup }) }, (res) => { res.resume(); end({ code: res.statusCode }); res.on('error', () => {}); req.destroy(); });
    const t = setTimeout(() => { end({ error: 'timeout' }); req.destroy(); }, timeout); req.on('error', (e) => end({ error: String(e.code || e.message).slice(0, 80) })); req.end(body);
  });
}
const BACKOFF_MIN = [1, 5, 30, 120, 360, 720, 1440];
const readEvents = (v) => { const l = Array.isArray(v) && v.length ? [...new Set(v.map(str))] : ['*']; if (l.some((e) => e !== '*' && !EVENTS[e])) fail(400, 'invalid_events', { field: 'events', allowed: Object.keys(EVENTS) }); return l.includes('*') ? ['*'] : l; };
const epView = (e) => ({ webhook_id: e.endpoint_id, url: e.url, events: e.events, status: e.status, paused_reason: e.paused_reason, livemode: e.livemode, created_at: e.created_at, verified_at: e.verified_at, last_ok_at: e.last_ok_at });
async function ping(c, e) {
  const ev = (await c.query(`INSERT INTO logistics.webhook_event (org_id, type, data) VALUES ($1, 'webhook.ping', $2) RETURNING event_id`, [e.act_org_id, JSON.stringify({ webhook_id: e.endpoint_id })])).rows[0];
  return (await c.query('INSERT INTO logistics.webhook_delivery (event_id, endpoint_id) VALUES ($1, $2) RETURNING delivery_id', [ev.event_id, e.endpoint_id])).rows[0].delivery_id;
}
/** who = { org, act, live, actor } */
async function addEndpoint(c, who, b) {
  const url = readUrl(b.url); const events = readEvents(b.events); const secret = newSecret();
  if ((await c.query(`SELECT 1 FROM logistics.webhook_endpoint WHERE act_org_id = $1 AND url = $2 AND status <> 'removed'`, [who.act, url])).rowCount) fail(409, 'webhook_exists', { field: 'url' });
  if ((await c.query(`SELECT count(*)::int AS n FROM logistics.webhook_endpoint WHERE act_org_id = $1 AND status <> 'removed'`, [who.act])).rows[0].n >= 10) fail(409, 'too_many_webhooks', { max: 10 });
  const e = (await c.query('INSERT INTO logistics.webhook_endpoint (org_id, act_org_id, livemode, url, secret_enc, events, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *', [who.org, who.act, who.live, url, encryptSecret(secret), events, who.actor])).rows[0];
  await ping(c, e); return { ...epView(e), secret };
}
const endpointOf = async (c, org, id) => (/^[0-9a-f-]{36}$/i.test(str(id)) && (await c.query(`SELECT * FROM logistics.webhook_endpoint WHERE endpoint_id = $1 AND org_id = $2 AND status <> 'removed' FOR UPDATE`, [id, org])).rows[0]) || fail(404, 'webhook_not_found');
async function changeEndpoint(c, e, action) {
  if (action === 'test') { const id = await ping(c, e); return { ...epView(e), delivery_id: id }; }
  if (action === 'rotate') { const secret = newSecret(); await c.query('UPDATE logistics.webhook_endpoint SET secret_enc = $2 WHERE endpoint_id = $1', [e.endpoint_id, encryptSecret(secret)]); return { ...epView(e), secret }; }
  const to = { pause: 'paused', resume: e.verified_at ? 'active' : 'pending', remove: 'removed' }[action]; if (!to) fail(400, 'invalid_action');
  if (action === 'remove') await c.query(`UPDATE logistics.webhook_delivery SET status = 'dead', next_at = NULL, last_error = 'webhook_removed' WHERE endpoint_id = $1 AND status = 'pending'`, [e.endpoint_id]);
  return epView((await c.query('UPDATE logistics.webhook_endpoint SET status = $2, paused_reason = $3 WHERE endpoint_id = $1 RETURNING *', [e.endpoint_id, to, action === 'pause' ? 'manual' : null])).rows[0]);
}
/** เนื้อหาเดียวกันทั้ง webhook และ GET /events */
function eventBody(r, map, live) {
  const d = r.data || {};
  return { id: r.event_id, type: r.type, api_version: '1', livemode: live, created_at: new Date(r.created_at).toISOString(), sequence: Number(r.seq), data: { ...(r.work_id ? { shipment_id: r.work_id, kind: r.work_kind, external_ref: r.external_ref || null } : {}), ...d, ...(d.status ? { partner_status: map.out(d.status) } : {}) } };
}
const EVENT_SQL = 'e.event_id, e.seq, e.type, e.work_kind, e.work_id, e.data, e.created_at, x.external_ref';
async function eventsAfter(c, k, after, limit) {
  const rows = (await c.query(`SELECT ${EVENT_SQL} FROM logistics.webhook_event e LEFT JOIN logistics.api_ref x ON x.org_id = e.org_id AND x.work_id = e.work_id WHERE e.org_id = $1 AND e.seq > $2 AND e.type <> 'webhook.ping' AND e.tx < pg_snapshot_xmin(pg_current_snapshot()) ORDER BY e.seq LIMIT $3`, [k.act_org_id, after, limit])).rows;
  const map = await statusMap(c, k.org_id); return { events: rows.map((r) => eventBody(r, map, k.livemode)), next_after: rows.length ? Number(rows[rows.length - 1].seq) : after, has_more: rows.length === limit };
}
async function deliver(d, map) {
  const body = JSON.stringify(eventBody(d, map, d.livemode));
  return post(d.url, { 'Content-Type': 'application/json', 'User-Agent': 'AgroLink-Webhook/1', 'X-AgroLink-Event': d.type, 'X-AgroLink-Event-Id': d.event_id, 'X-AgroLink-Delivery': d.delivery_id, 'X-AgroLink-Signature': sign(decryptSecret(d.secret_enc), body) }, body);
}
/** ส่งรายการที่ถึงเวลา · เรียกภายใต้ advisory lock ของ lib/jobs.js · ระหว่างรอปลายทางไม่ถือ connection */
async function flush({ limit = 50, rounds = 10, only = null } = {}) {
  const db = (fn) => withSessionContext('platform', null, fn); let sent = 0;
  for (let i = 0; i < rounds; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { rows, maps } = await db(async (c) => {
      const l = (await c.query(
        `WITH due AS (SELECT d.delivery_id FROM logistics.webhook_delivery d JOIN logistics.webhook_endpoint p ON p.endpoint_id = d.endpoint_id WHERE d.status = 'pending' AND d.next_at <= clock_timestamp() AND p.status IN ('active', 'pending') AND ($2::uuid IS NULL OR p.org_id = $2) AND EXISTS (SELECT 1 FROM logistics.api_partner a WHERE a.org_id = p.org_id AND a.status <> 'suspended') ORDER BY d.next_at LIMIT $1 FOR UPDATE OF d SKIP LOCKED),
              t AS (UPDATE logistics.webhook_delivery d SET attempts = attempts + 1, last_at = now(), next_at = now() + interval '3 minutes' FROM due WHERE d.delivery_id = due.delivery_id RETURNING d.delivery_id, d.event_id, d.endpoint_id, d.attempts)
         SELECT t.delivery_id, t.endpoint_id, t.attempts, p.org_id, p.url, p.secret_enc, p.livemode, ${EVENT_SQL} FROM t JOIN logistics.webhook_event e ON e.event_id = t.event_id JOIN logistics.webhook_endpoint p ON p.endpoint_id = t.endpoint_id LEFT JOIN logistics.api_ref x ON x.org_id = e.org_id AND x.work_id = e.work_id ORDER BY e.seq`, [limit, only],
      )).rows; const m = new Map(); for (const o of new Set(l.map((r) => r.org_id))) m.set(o, await statusMap(c, o)); return { rows: l, maps: m }; // eslint-disable-line no-await-in-loop
    });
    if (!rows.length) break;
    const out = await Promise.all(rows.map((d) => deliver(d, maps.get(d.org_id)).catch((e) => ({ error: String(e.message).slice(0, 80) })))); // eslint-disable-line no-await-in-loop
    await db((c) => txn(c, async () => { // eslint-disable-line no-await-in-loop, no-loop-func
      for (const [n, d] of rows.entries()) {
        const r = out[n]; const ok = r.code >= 200 && r.code < 300; const dead = !ok && d.attempts > BACKOFF_MIN.length; if (ok) sent += 1;
        // eslint-disable-next-line no-await-in-loop
        await c.query(`UPDATE logistics.webhook_delivery SET status = $2, last_code = $3, last_error = $4, next_at = CASE WHEN $2 = 'pending' THEN now() + make_interval(mins => $5) END WHERE delivery_id = $1 AND status = 'pending'`, [d.delivery_id, ok ? 'delivered' : dead ? 'dead' : 'pending', r.code || null, ok ? null : r.error || `http_${r.code}`, BACKOFF_MIN[d.attempts - 1] || 0]);
        // eslint-disable-next-line no-await-in-loop
        if (ok) await c.query(`UPDATE logistics.webhook_endpoint SET last_ok_at = now(), verified_at = COALESCE(verified_at, now()), status = CASE WHEN status = 'pending' THEN 'active' ELSE status END WHERE endpoint_id = $1`, [d.endpoint_id]);
        else if (r.code === 410 || dead) await pauseFailing(c, d, r.code === 410); // eslint-disable-line no-await-in-loop
      }
    }));
    if (rows.length < limit) break;
  }
  return sent;
}
/** ปลายทางแจ้งเลิกใช้ (410) หรือไม่ตอบรับเลยเกิน 1 วัน: พักปลายทาง รายการยังอยู่ครบ เปิดใหม่แล้วส่งต่อ */
async function pauseFailing(c, d, gone) {
  const p = (await c.query(`UPDATE logistics.webhook_endpoint SET status = 'paused', paused_reason = $2 WHERE endpoint_id = $1 AND status IN ('active', 'pending') AND ($2 = 'gone' OR COALESCE(last_ok_at, created_at) < now() - interval '1 day') RETURNING org_id, url`, [d.endpoint_id, gone ? 'gone' : 'failing'])).rows[0];
  if (p) await NT.add(c, { org: p.org_id }, { kind: 'transport_job', id: d.work_id || p.org_id }, 'หยุดส่ง webhook ชั่วคราว', `ปลายทาง ${new URL(p.url).host} ${gone ? 'แจ้งเลิกใช้' : 'ไม่ตอบรับเกิน 1 วัน'} — แก้ไขแล้วกดเปิดใหม่ในหน้าเชื่อมระบบ รายการที่ค้างจะส่งต่อ`, await portalPath(c, p.org_id));
}
const portalPath = async (c, org) => ((await c.query('SELECT procurement.is_transport_provider($1) AS ok', [org])).rows[0].ok ? '/logistics/dashboard.html?page=partner-api' : '/buyer/dashboard.html');
async function retry(c, id, org = null) {
  const d = /^[0-9a-f-]{36}$/i.test(str(id)) && (await c.query(`SELECT d.*, p.status AS ep FROM logistics.webhook_delivery d JOIN logistics.webhook_endpoint p ON p.endpoint_id = d.endpoint_id WHERE d.delivery_id = $1 AND ($2::uuid IS NULL OR p.org_id = $2) FOR UPDATE OF d`, [id, org])).rows[0]; if (!d) fail(404, 'delivery_not_found');
  if (d.ep === 'removed') fail(409, 'webhook_not_found'); await c.query(`UPDATE logistics.webhook_delivery SET status = 'pending', attempts = 0, next_at = clock_timestamp() WHERE delivery_id = $1`, [id]); return { ok: true, status: 'pending', webhook_status: d.ep };
}
/** ผลเดิมของคำสั่งซ้ำ 7 วัน · เหตุการณ์ 30 วัน (คิวตรวจไม่ลบ) · ประวัติเรียกใช้ 90 วัน · ใบเสนอราคาที่ไม่ได้ใช้ 90 วัน */
async function cleanup(c) {
  await c.query(`DELETE FROM logistics.api_idempotency WHERE created_at < now() - interval '7 days'`);
  await c.query(`DELETE FROM logistics.webhook_event e WHERE e.created_at < now() - interval '30 days' AND NOT EXISTS (SELECT 1 FROM logistics.webhook_delivery d WHERE d.event_id = e.event_id AND d.status <> 'delivered')`);
  await c.query(`DELETE FROM logistics.api_quote WHERE job_id IS NULL AND created_at < now() - interval '90 days'`);
  await c.query(`DELETE FROM logistics.api_log WHERE created_at < now() - interval '90 days'`);
}
function start() {
  if (process.env.NODE_ENV === 'test') return; const J = require('./jobs'); // eslint-disable-line global-require
  J.schedule('partner-webhooks', 5e3, () => flush()); J.schedule('partner-cleanup', 6 * 3600e3, () => withSessionContext('platform', null, cleanup), { firstDelayMs: 5 * 60e3 });
}

module.exports = { SCOPES, EVENTS, STATUS, BACKOFF_MIN, TOKEN_S, KEY_RE, fromStd, sha, newKey, newSecret, encryptSecret, decryptSecret, findKey, authenticate, token, sign, verify, rate, once, eventId, call, statusMap, saveStatusMap, isPublicIp, readUrl, readEvents, epView, addEndpoint, endpointOf, changeEndpoint, eventsAfter, eventBody, portalPath, flush, retry, cleanup, start };
