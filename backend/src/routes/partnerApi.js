const crypto = require('crypto');
const express = require('express');

const { withServiceRole, withSessionContext } = require('../db/pool');
const { clientIp } = require('../lib/httpSecurity');
const P = require('../lib/partnerApi');
const FB = require('../lib/fleetBooking');
const WP = require('../lib/workProof');
const MS = require('../lib/multiStop');
const RG = require('../lib/rig');
const BD = require('../lib/border');
const BK = require('../lib/backup');
const jobs = require('./transportJobs');
const network = require('./transportNetwork');
const money = require('./transportFinance');
const DW = require('./driverWork').partnerApi;
const { UUID_RE, fail, str, txn } = require('../lib/logisticsCommon');

/**
 * API สำหรับบริษัทที่มีระบบของตนเอง (ระบบขนส่งรวม ช่วง 10) · mount ที่ /api/v1/logistics · คู่มือ: frontend/logistics-api.html · GET /openapi.json (lib/partnerOpenapi.js)
 * ทุกคำสั่งทำงานในนามองค์กรของกุญแจ ด้วยกติกาเดียวกับหน้าเว็บ (เรียกเส้นทางเดิมผ่าน lib/partnerApi.js call)
 *   ไม่ใช้กุญแจ  POST /partners/register · POST /oauth/token · GET /openapi.json
 *   ทั่วไป       GET /me · GET /partners/services · GET /vehicles · GET /drivers
 *   ผู้เรียกรถ   POST /quotes · GET /quotes/:id · POST /shipments · POST /shipments/:id/award | cancel | confirm-received
 *   ผู้ขนส่ง     GET /offers · GET /shipments/available · POST /shipments/:id/accept | decline | bid | assign | status | tracking | pod | incidents · POST /tracking (หลายงาน)
 *   Forwarder    POST /multimodal/tracking (เหตุการณ์และอุณหภูมิของงานขนส่งหลายรูปแบบ)
 *   ทั้งสองฝ่าย  GET /shipments · GET /shipments/:id · GET /settlements · POST /webhooks/register · GET /webhooks · DELETE /webhooks/:id · GET /events
 */
const router = express.Router();

// ---------------------------------------------------------------- รูปแบบข้อผิดพลาด { error: { code, message, field, trace_id, details } }
const MSG = {
  missing_api_key: 'ต้องส่งกุญแจใน Authorization: Bearer', invalid_api_key: 'กุญแจไม่ถูกต้องหรือถูกยกเลิกแล้ว', api_key_expired: 'กุญแจหมดอายุ', token_expired: 'access token หมดอายุ ขอใหม่ที่ /oauth/token', ip_not_allowed: 'IP นี้ไม่อยู่ในรายการที่กุญแจอนุญาต', https_required: 'ต้องเรียกผ่าน https',
  partner_suspended: 'การเชื่อมต่อถูกระงับ ติดต่อทีมงาน AgroLink', partner_not_live: 'ยังไม่ได้รับอนุมัติให้ใช้กุญแจจริง', scope_required: 'กุญแจนี้ไม่มีสิทธิ์ใช้คำสั่งนี้', rate_limited: 'เรียกถี่เกินกำหนด', signature_required: 'กุญแจนี้ต้องส่ง X-AgroLink-Signature', signature_expired: 'เวลาในลายเซ็นคลาดเกิน 5 นาที', signature_invalid: 'ลายเซ็นไม่ตรงกับเนื้อหา',
  idempotency_key_required: 'ต้องส่ง Idempotency-Key ยาว 8–128 ตัว ไม่ซ้ำต่อคำสั่ง', idempotency_key_reused: 'Idempotency-Key นี้ใช้กับข้อมูลอื่นไปแล้ว', request_in_progress: 'คำสั่งเดียวกันกำลังทำอยู่ ลองใหม่ใน 2 วินาที', invalid_incident_code: 'รหัสเหตุไม่ถูกต้อง', detail_required: 'กรอกรายละเอียด', work_not_active: 'งานนี้ยังไม่เริ่มหรือจบไปแล้ว', invalid_input: 'ข้อมูลไม่ถูกต้อง', invalid_json: 'เนื้อหาไม่ใช่ JSON ที่ถูกต้อง', payload_too_large: 'ข้อมูลเกิน 5 MB', not_found: 'ไม่พบเส้นทางนี้',
  shipment_not_found: 'ไม่พบงานนี้ หรือองค์กรของท่านไม่เกี่ยวข้อง', job_not_found: 'ไม่พบงานนี้ หรือองค์กรของท่านไม่เกี่ยวข้อง', work_not_assigned: 'งานนี้ไม่ใช่งานขององค์กรท่าน', external_ref_exists: 'external_ref นี้ใช้กับงานอื่นแล้ว', quote_not_found: 'ไม่พบใบเสนอราคา', quote_expired: 'ใบเสนอราคาหมดอายุ', quote_used: 'ใบเสนอราคานี้ใช้เรียกรถไปแล้ว', quote_mismatch: 'ข้อมูลงานไม่ตรงกับใบเสนอราคา', quote_price_changed: 'ราคาเปลี่ยนจากใบเสนอราคา ขอราคาใหม่',
  offer_not_found: 'ไม่พบข้อเสนองาน', offer_expired: 'ข้อเสนอหมดเวลาแล้ว', offer_closed: 'ข้อเสนอนี้ปิดแล้ว', job_taken: 'งานนี้มีผู้รับแล้ว', job_reserved: 'งานนี้ยังเสนอให้ผู้ขนส่งที่มีสิทธิ์ก่อน', bidding_job: 'งานนี้เปิดให้เสนอราคา ใช้ /bid', regular_first: 'ช่วงนี้รถประจำของพื้นที่เสนอราคาก่อน รอถึงเวลา until', not_bidding_job: 'งานนี้เป็นราคาระบบ ใช้ /accept', time_conflict: 'รถหรือคนขับติดงานอื่นในช่วงเวลานี้', vehicle_not_found: 'ไม่พบรถในทะเบียนของท่าน', driver_not_found: 'ไม่พบคนขับในทะเบียนของท่าน', vehicle_not_eligible: 'รถคันนี้ไม่ผ่านเงื่อนไขของงาน',
  ambiguous_vehicle: 'ทะเบียนนี้มีหลายคัน ระบุ carrier_vehicle_id', ambiguous_driver: 'เบอร์นี้มีคนขับหลายคน ระบุ driver_id', invalid_status: 'สถานะไม่ถูกต้อง หรือยังไม่ได้ตั้งในตารางเทียบสถานะ', status_not_reportable: 'สถานะนี้คู่ค้าส่งเองไม่ได้', invalid_transition: 'เปลี่ยนสถานะข้ามขั้นไม่ได้', driver_not_assigned: 'ต้องกำหนดรถและคนขับก่อน', job_not_assignable: 'จัดรถไม่ได้ในสถานะนี้', change_reason_required: 'เปลี่ยนรถต้องบอกเหตุผล (reason)', driver_license_expired: 'ใบขับขี่หมดอายุ', event_too_old: 'รายการเก่าเกิน 48 ชั่วโมง', not_released: 'ด่านยังไม่ปล่อยสินค้า',
  delivery_proof_required: 'ต้องส่งหลักฐานส่งมอบก่อน (/pod)', photo_or_signature_required: 'ต้องแนบรูปหรือลายเซ็นอย่างน้อย 1 ไฟล์', invalid_file: 'ไฟล์ต้องเป็น data URL ของ JPEG PNG หรือ WebP', file_too_large: 'ไฟล์ละไม่เกิน 1.5 MB', stop_required: 'งานหลายจุด ต้องระบุ stop_id', stop_not_found: 'ไม่พบจุดนี้ในงาน', not_a_job: 'คำสั่งนี้ใช้กับงานเรียกรถเท่านั้น',
  transport_membership_required: 'ต้องเป็นสมาชิกผู้ขนส่งก่อนรับงาน', not_transport_member: 'องค์กรนี้ไม่ใช่ผู้ขนส่ง', transport_fee_overdue: 'มีค่าธรรมเนียมค้างเกินกำหนด รับงานใหม่ไม่ได้', cannot_cancel: 'ยกเลิกไม่ได้หลังรับสินค้า', invalid_webhook_url: 'URL ต้องเป็น https ของโดเมนสาธารณะ พอร์ต 443 หรือ 8443', webhook_exists: 'มี webhook ปลายทางนี้แล้ว', webhook_not_found: 'ไม่พบ webhook', invalid_events: 'มีชื่อเหตุการณ์ที่ไม่รู้จัก', no_pricing_rule: 'ยังไม่มีตารางราคาสำหรับรถและระยะทางนี้', invalid_vehicle_class: 'ประเภทรถไม่ถูกต้อง', multimodal_close_not_ready: 'ระบบติดตามขนส่งหลายรูปแบบยังไม่เปิด', multimodal_work_not_ready: 'ระบบติดตามขนส่งหลายรูปแบบยังไม่เปิด', internal_error: 'ระบบขัดข้อง ลองส่งใหม่ด้วย Idempotency-Key เดิม',
};
const GENERIC = { 400: 'ข้อมูลไม่ถูกต้อง', 401: 'ยืนยันตัวตนไม่ผ่าน', 403: 'ไม่มีสิทธิ์', 404: 'ไม่พบข้อมูล', 409: 'ทำรายการไม่ได้ในสถานะปัจจุบัน', 422: 'ยังไม่ผ่านเงื่อนไขของงาน', 429: 'เรียกถี่เกินกำหนด' };
function sendError(req, res, err) {
  let status = 500; let b = { error: 'internal_error' };
  if (err && err.body && typeof err.body === 'object' && Number.isInteger(err.status)) { status = err.status; b = err.body; } else if (FB.isConflict(err)) { status = 409; b = FB.conflictBody(err); } else if (err && err.expose && err.status && typeof err.expose === 'object') { status = err.status; b = err.expose; } else if (err && err.type === 'entity.too.large') { status = 413; b = { error: 'payload_too_large' }; } else if (err && ['entity.parse.failed', 'encoding.unsupported', 'charset.unsupported'].includes(err.type)) { status = 400; b = { error: 'invalid_json' }; } else console.error('[partner-api]', req.traceId, err);
  const { error: code, field, ...details } = b; req.errorCode = code;
  if (code === 'seal_mismatch') delete details.expected;   // เลขซีลต้องอ่านจากของจริง
  if (status === 429 || code === 'request_in_progress') res.set('Retry-After', String(details.retry_after || 2));
  res.status(status).json({ error: { code, message: MSG[code] || GENERIC[status] || MSG.internal_error, ...(field ? { field } : {}), trace_id: req.traceId, ...(Object.keys(details).length ? { details } : {}) } });
}

// ---------------------------------------------------------------- ตรวจกุญแจ
router.use((req, res, next) => {
  req.traceId = crypto.randomUUID(); req.t0 = Date.now(); res.set({ 'X-Trace-Id': req.traceId, 'Cache-Control': 'no-store' });
  if (process.env.NODE_ENV === 'production' && req.get('x-forwarded-proto') && req.get('x-forwarded-proto').split(',')[0].trim() !== 'https') return sendError(req, res, Object.assign(new Error('https'), { status: 403, body: { error: 'https_required' } }));
  // ประวัติเรียกใช้: บันทึกหลังตอบแล้ว ไม่เก็บเนื้อหาและไม่เก็บค่าใน query · พิกัดที่สำเร็จไม่บันทึกซ้ำ (รถ 1,000 คัน = วันละล้านกว่าแถว พิกัดอยู่ในตารางของงานแล้ว)
  res.on('finish', () => { const k = req.key; if (k && !(res.statusCode < 400 && /\/tracking$/.test(req.path))) withServiceRole((c) => c.query('INSERT INTO logistics.api_log (key_id, org_id, livemode, method, path, status_code, error_code, ms, ip, trace_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [k.key_id, k.org_id, k.livemode, req.method, req.originalUrl.split('?')[0].slice('/api/v1/logistics'.length, 200) || '/', res.statusCode, req.errorCode || null, Date.now() - req.t0, clientIp(req).slice(0, 64), req.traceId])).catch((e) => console.error('[partner-api] log failed', e.message)); });
  return next();
});
async function authenticate(req, res, scope) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || ''); const value = m ? m[1] : str(req.get('x-api-key')); if (!value) fail(401, 'missing_api_key');
  const k = await P.authenticate(value, clientIp(req)); req.key = k;
  const r = P.rate(k.key_id, k.rate_per_min); res.set({ 'RateLimit-Limit': String(k.rate_per_min), 'RateLimit-Remaining': String(r.left) }); if (r.retry) fail(429, 'rate_limited', { retry_after: r.retry });
  if (scope && !k.scopes.includes(scope)) fail(403, 'scope_required', { scope });
  if (k.signing_secret_enc && req.method !== 'GET') { const e = P.verify(P.decryptSecret(k.signing_secret_enc), req.get('x-agrolink-signature'), req.rawBody ? req.rawBody.toString('utf8') : '', { method: req.method, path: req.originalUrl }); if (e) fail(401, e); }
  req.idem = str(req.get('idempotency-key')) || null; return k;
}
const act = (req, fn) => withSessionContext('organization', req.key.act_org_id, fn);
/** idem: 'must' = ต้องมี Idempotency-Key · 'may' = มีหรือไม่มีก็ได้ */
const on = (method, path, scope, fn, { idem = method === 'post' ? 'must' : null, code = 200 } = {}) => router[method](path, async (req, res) => {
  try {
    await authenticate(req, res, scope); if (req.params.id !== undefined && !UUID_RE.test(req.params.id)) fail(404, 'shipment_not_found');
    if (req.method === 'POST' && (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body))) { if (req.body === undefined) req.body = {}; else fail(400, 'invalid_json'); }
    const go = async () => ({ status: code, body: await fn(req, req.key) });
    const r = idem === 'must' || (idem === 'may' && req.idem) ? await P.once(req.key.key_id, req.idem, P.sha(`${req.method} ${req.originalUrl}\n${req.rawBody ? req.rawBody.toString('utf8') : ''}`), go) : await go();
    if (r.replay) res.set('Idempotent-Replay', 'true'); res.status(r.status).json(r.body);
  } catch (e) { sendError(req, res, e); }
});
const T = (req, method, url, body, opt = {}) => P.call(req, opt.router || jobs, method, url, body, { org: req.key.act_org_id, keyId: req.key.key_id, hook: opt.hook });

// ---------------------------------------------------------------- ไม่ใช้กุญแจ
router.post('/oauth/token', express.urlencoded({ extended: false, limit: '10kb' }), async (req, res) => {
  const b = req.body || {}; const basic = /^Basic\s+(\S+)$/i.exec(req.get('authorization') || ''); let id = str(b.client_id); let secret = str(b.client_secret);
  if (basic) { const t = Buffer.from(basic[1], 'base64').toString('utf8'); id = decodeURIComponent(t.split(':')[0]); secret = decodeURIComponent(t.slice(t.indexOf(':') + 1)); }
  try {   // รูปแบบคำตอบตาม RFC 6749
    if (str(b.grant_type) !== 'client_credentials') return res.status(400).json({ error: 'unsupported_grant_type' });
    if (!P.KEY_RE.test(secret) || !secret.startsWith(`${id}_`)) return res.status(401).json({ error: 'invalid_client' });
    const k = await P.authenticate(secret, clientIp(req)); req.key = k; return res.json({ access_token: P.token(k), token_type: 'Bearer', expires_in: P.TOKEN_S, scope: k.scopes.join(' ') });
  } catch (e) { if (e.body) { req.errorCode = e.body.error; return res.status(401).json({ error: 'invalid_client', error_description: e.body.error }); } return sendError(req, res, e); }
});
const baseUrl = (req) => `${require('../lib/media').publicBase(req)}/api/v1/logistics`; // eslint-disable-line global-require
router.get('/openapi.json', (req, res) => { res.set('Cache-Control', 'public, max-age=300').json(require('../lib/partnerOpenapi').build(baseUrl(req))); }); // eslint-disable-line global-require
const applied = new Map();
router.post('/partners/register', async (req, res) => {
  try {
    const ip = clientIp(req); const now = Date.now(); const h = (applied.get(ip) || []).filter((t) => now - t < 3600e3); if (h.length >= 10) fail(429, 'rate_limited', { retry_after: 600 }); applied.set(ip, [...h, now]); if (applied.size > 2000) applied.clear();
    const b = req.body && typeof req.body === 'object' ? req.body : {}; const need = (k, re, v = str(b[k])) => { if (!re.test(v)) fail(400, 'invalid_input', { field: k }); return v; };
    const v = [need('company_name', /^.{2,200}$/), need('tax_id', /^\d{13}$/, str(b.tax_id).replace(/[\s-]/g, '')), need('contact_name', /^.{2,120}$/), need('contact_email', /^[^@\s]{1,80}@[^@\s]+\.[^@\s]{2,40}$/), need('contact_phone', /^\+?\d{9,12}$/, str(b.contact_phone).replace(/[\s-]/g, '')), str(b.system_name).slice(0, 120) || null, str(b.service_note).slice(0, 1000) || null];
    const no = await withServiceRole(async (c) => {
      const r = (await c.query(`INSERT INTO logistics.api_application (company_name, tax_id, contact_name, contact_email, contact_phone, system_name, service_note) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (tax_id) WHERE status = 'new' DO NOTHING RETURNING application_no`, v)).rows[0];
      return (r || (await c.query(`SELECT application_no FROM logistics.api_application WHERE tax_id = $1 AND status = 'new'`, [v[1]])).rows[0]).application_no;
    });
    res.status(202).json({ application_no: no, status: 'received', next: 'ทีมงาน AgroLink จะติดต่อกลับเพื่อเปิดบัญชีองค์กรและยืนยันเอกสาร จากนั้นออกกุญแจทดสอบได้เองในหน้าเชื่อมระบบ' });
  } catch (e) { sendError(req, res, e); }
});

// ---------------------------------------------------------------- ทั่วไป
on('get', '/me', null, async (req, k) => ({ organization: k.org_name, livemode: k.livemode, key_prefix: k.prefix, scopes: k.scopes, signature_required: Boolean(k.signing_secret_enc), rate_per_min: k.rate_per_min, expires_at: k.expires_at, status_map: (await act(req, (c) => P.statusMap(c, k.org_id))).rows }));
on('get', '/partners/services', null, async (req) => {
  const o = await T(req, 'GET', '/pricing-options', undefined, { router: network });
  return { vehicle_classes: o.vehicle_classes, surcharges: o.surcharges, cargo_types: ['chicken', 'pork', 'seafood', 'vegetable_fruit', 'frozen', 'rice_produce', 'fertilizer_input', 'other'], statuses: P.STATUS, incident_codes: BK.CODE_TH, webhook_events: P.EVENTS, services: ['single', 'multi_stop', 'tractor_trailer', 'cross_border'] };
});
const bangkokDay = (d) => (d ? new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 10) : null);
on('get', '/vehicles', 'shipments.read', async (req, k) => ({ vehicles: (await act(req, (c) => c.query(`SELECT carrier_vehicle_id, license_plate, plate_province, vehicle_type, wheel_class, body_type, capacity_ton::float8 AS capacity_ton, is_refrigerated, status FROM logistics.carrier_vehicle WHERE org_id = $1 ORDER BY license_plate`, [k.act_org_id]))).rows }));
on('get', '/drivers', 'shipments.read', async (req, k) => ({ drivers: (await act(req, (c) => c.query('SELECT driver_id, full_name, phone, license_expires_on, status FROM logistics.carrier_driver WHERE org_id = $1 ORDER BY full_name', [k.act_org_id]))).rows.map((d) => ({ ...d, license_expires_on: bangkokDay(d.license_expires_on) })) }));

// ---------------------------------------------------------------- ผู้เรียกรถ
const point = (v, field) => { const lat = Number(v && v.lat); const lng = Number(v && v.lng); if (!v || v.lat === null || v.lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) fail(400, 'invalid_input', { field: `${field}.lat` }); return { lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5 }; };
/** ส่วนที่กำหนดราคา — ใช้เทียบว่างานที่เรียกตรงกับใบเสนอราคา */
const basis = (b) => ({ vehicle_class: str(b.vehicle_class), weight_tons: Number(b.weight_tons), origin: point(b.origin, 'origin'), destination: point(b.destination, 'destination'), surcharges: Array.isArray(b.surcharges) ? b.surcharges : [] });
const same = (a, b) => P.sha(JSON.stringify(a)) === P.sha(JSON.stringify(b));
const quoteView = (q) => ({ quote_id: q.quote_id, price: Number(q.price), currency: 'THB', valid_until: q.valid_until, expired: new Date(q.valid_until) < new Date(), shipment_id: q.job_id, request: q.request, ...q.result });
on('post', '/quotes', 'quotes', async (req, k) => {
  const b = basis(req.body); if (!(b.weight_tons > 0 && b.weight_tons <= 60)) fail(400, 'invalid_input', { field: 'weight_tons' });
  const q = await T(req, 'POST', '/freight/calculate', { ...b, tons: b.weight_tons }, { router: network });
  const result = { distance_km: Number(q.route.distance_km), duration_min: q.route.duration_min === null ? null : Number(q.route.duration_min), distance_estimated: q.estimate, base_price: q.base_price, distance_price: q.distance_price, surcharge_total: q.surcharge_total };
  return quoteView((await act(req, (c) => c.query(`INSERT INTO logistics.api_quote (org_id, request, result, price, valid_until) VALUES ($1, $2, $3, $4, now() + interval '24 hours') RETURNING *`, [k.act_org_id, JSON.stringify(b), JSON.stringify(result), q.freight_price]))).rows[0]);
}, { idem: 'may', code: 201 });
on('get', '/quotes/:id', 'quotes', async (req, k) => quoteView((await act(req, (c) => c.query('SELECT * FROM logistics.api_quote WHERE quote_id = $1 AND org_id = $2', [req.params.id, k.act_org_id]))).rows[0] || fail(404, 'quote_not_found')));

const readRef = (v) => { const r = str(v); if (r.length > 100) fail(400, 'invalid_input', { field: 'external_ref' }); return r || null; };
async function putRef(c, org, work, ref) {
  if (!ref) return; const r = (await c.query('INSERT INTO logistics.api_ref (org_id, work_id, external_ref) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [org, work, ref])).rowCount; if (r) return;
  const o = (await c.query('SELECT work_id FROM logistics.api_ref WHERE org_id = $1 AND external_ref = $2', [org, ref])).rows[0];
  if (o && o.work_id !== work) fail(409, 'external_ref_exists', { field: 'external_ref', shipment_id: o.work_id }); await c.query('UPDATE logistics.api_ref SET external_ref = $3 WHERE org_id = $1 AND work_id = $2', [org, work, ref]);
}
const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, '');
on('post', '/shipments', 'shipments.create', async (req, k) => {
  const { external_ref: _r, quote_id: qid, ...b } = req.body; const ref = readRef(_r); let out = null; if (qid !== undefined && !UUID_RE.test(str(qid))) fail(404, 'quote_not_found');
  const multi = Array.isArray(b.stops); if (multi && qid) fail(409, 'quote_mismatch');
  // เลขอ้างอิง ใบเสนอราคา และผลของ Idempotency-Key บันทึกในธุรกรรมเดียวกับงาน — ระบบหยุดกลางคันก็ไม่เกิดงานซ้ำ
  const hook = async (c, j) => {
    await putRef(c, k.act_org_id, j.job_id, ref);
    if (qid) {
      const q = (await c.query('SELECT *, valid_until < now() AS expired FROM logistics.api_quote WHERE quote_id = $1 AND org_id = $2 FOR UPDATE', [qid, k.act_org_id])).rows[0] || fail(404, 'quote_not_found'); if (q.job_id) fail(409, 'quote_used', { shipment_id: q.job_id }); if (q.expired) fail(409, 'quote_expired'); if (!same(basis(b), basis(q.request))) fail(409, 'quote_mismatch');
      if (Number(q.price) !== Number(j.price)) fail(409, 'quote_price_changed', { quoted: Number(q.price), current: Number(j.price) }); await c.query('UPDATE logistics.api_quote SET job_id = $2 WHERE quote_id = $1', [qid, j.job_id]);
    }
    out = { shipment_id: j.job_id, ref_no: j.job_no, external_ref: ref, status: 'open', price: Number(j.price), currency: 'THB', distance_estimated: j.estimate, tracking_url: `${site()}/transport-track.html?t=${j.track_token}` };
    await c.query('UPDATE logistics.api_idempotency SET status_code = 201, response = $3 WHERE key_id = $1 AND idem_key = $2', [k.key_id, req.idem, JSON.stringify(out)]);
  };
  await T(req, 'POST', multi ? '/jobs/multi' : '/jobs', b, { hook }); return out;
}, { code: 201 });

// ---------------------------------------------------------------- รายการและรายละเอียดงาน
async function workOf(c, org, id) {
  const w = (await c.query(`SELECT source_kind AS kind, source_id AS id, ref_no, carrier_org_id, shipper_org_id, std_status FROM logistics.v_transport_work WHERE source_id = $1 AND source_kind <> 'coop_shipment'`, [id])).rows[0]; if (!w) fail(404, 'shipment_not_found');
  const role = w.carrier_org_id === org ? 'carrier' : w.shipper_org_id === org ? 'shipper' : null; if (role) return { ...w, role };
  if (w.kind !== 'transport_job') fail(404, 'shipment_not_found');
  const seen = (await c.query(`SELECT 1 FROM logistics.dispatch_offer WHERE job_id = $1 AND org_id = $2 AND status = 'offered' AND expires_at > now()
      UNION ALL SELECT 1 FROM procurement.transport_job j WHERE j.job_id = $1 AND j.status = 'open' AND j.contract_id IS NULL AND procurement.is_transport_provider($2) AND procurement.is_demo_org(j.requester_org_id) = procurement.is_demo_org($2) AND NOT EXISTS (SELECT 1 FROM logistics.dispatch_run r WHERE r.job_id = $1 AND r.status = 'offering') LIMIT 1`, [id, org])).rowCount;
  if (!seen) fail(404, 'shipment_not_found'); return { ...w, role: 'candidate' };
}
const cut = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k] === undefined ? null : o[k]]));
const CARGO = (j) => ({ type: j.cargo_type, description: j.cargo_desc, quantity: j.quantity, unit: j.quantity_unit, weight_tons: j.weight_tons, volume_cbm: j.volume_cbm, temp_min_c: j.temp_min_c, temp_max_c: j.temp_max_c });
/** ก่อนรับงาน: ไม่เห็นที่อยู่ เบอร์ และชื่อผู้เรียกรถรายบุคคล */
const boardView = (j) => ({ shipment_id: j.job_id, kind: 'transport_job', ref_no: j.job_no, role: 'candidate', status: 'open', cargo: CARGO(j), vehicle_class: j.vehicle_class, origin_province: j.origin_province, dest_province: j.dest_province, distance_km: j.distance_km, pickup_date: j.pickup_date, pickup_time_from: j.pickup_time_from, pickup_time_to: j.pickup_time_to, requirements: j.requirements, pricing_mode: j.pricing_mode, bid_closes_at: j.bid_closes_at, regular_until: j.regular_until || null, can_bid: j.can_bid !== false, price: j.system_price, currency: 'THB' });
async function detail(c, k, w) {
  const map = await P.statusMap(c, k.org_id); const ref = (await c.query('SELECT external_ref FROM logistics.api_ref WHERE org_id = $1 AND work_id = $2', [k.act_org_id, w.id])).rows[0]; const status = P.fromStd(w.std_status);
  const top = { shipment_id: w.id, kind: w.kind, ref_no: w.ref_no, external_ref: ref ? ref.external_ref : null, role: w.role, status, partner_status: map.out(status) };
  const proofs = w.role === 'candidate' ? [] : (await WP.proofs(c, w.kind, w.id, {})).map((p) => ({ ...cut(p, ['proof_id', 'stage', 'stop_id', 'person_name', 'qty_good', 'qty_damaged', 'qty_rejected', 'qty_missing', 'note', 'recorded_at', 'license_plate']), files: p.files }));
  if (w.kind !== 'transport_job') { const v = await DW.VIEW[w.kind](c, w.id); return { ...top, ...cut(v, ['cargo', 'tons', 'plate', 'plan_start_at', 'plan_end_at', 'origin', 'stops', 'last_located_at']), proofs }; }
  const r = (await c.query(`SELECT ${jobs.driverApi.JOB_COLS} FROM ${jobs.driverApi.JOB_FROM} WHERE j.job_id = $1`, [w.id])).rows[0]; const j = jobs.apiView.full(r);
  if (w.role === 'candidate') return { ...boardView(j), external_ref: top.external_ref };
  const m = await MS.one(c, w.id); const one = async (lib) => (await lib.view(c, [w.id])).get(w.id) || null;
  const bids = w.role === 'shipper' && j.pricing_mode === 'bidding' ? (await c.query(`SELECT b.bid_id, o.org_name AS carrier_name, b.price::float8 AS price, b.note, b.status, b.is_regular, b.created_at FROM procurement.transport_job_bid b JOIN identity.organization o ON o.org_id = b.carrier_org_id WHERE b.job_id = $1 AND b.status <> 'withdrawn' ORDER BY b.price, b.is_regular DESC, b.created_at`, [w.id])).rows : undefined;
  return { ...top, cargo: CARGO(j), vehicle_class: j.vehicle_class, distance_km: j.distance_km, duration_min: j.duration_min, pickup_date: j.pickup_date, pickup_time_from: j.pickup_time_from, pickup_time_to: j.pickup_time_to, requirements: j.requirements, origin: j.origin, destination: j.destination,
    stops: m ? m.stops.map(({ track_token: _t, ...s }) => s) : null, rig: await one(RG), border: await one(BD), pricing_mode: j.pricing_mode, price: j.agreed_price ?? j.system_price, currency: 'THB', payer: j.payer, payment_method: j.payment_method, pay_days: j.pay_days, contract_no: j.contract_no, ...(w.role === 'carrier' ? { fee_percent: j.fee_percent, fee_amount: j.fee_amount } : {}), ...(bids ? { bids } : {}),
    carrier_name: j.carrier_name, shipper_name: r.requester_org_name || r.requester_farmer_name, vehicle: j.vehicle, driver: j.driver, ...cut(j, ['plan_start_at', 'plan_end_at', 'assigned_at', 'picked_up_at', 'departed_at', 'eta_at', 'delivered_at', 'completed_at', 'received_by', 'cancelled_at', 'cancel_reason', 'location', 'warnings']),
    ...(w.role === 'shipper' ? { tracking_url: `${site()}/transport-track.html?t=${r.track_token}` } : {}), events: await jobs.driverApi.events(c, w.id), proofs };
}
const CURSOR = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)_([0-9a-f-]{36})$/;
on('get', '/shipments', 'shipments.read', async (req, k) => {
  const q = req.query; const limit = Math.min(200, Math.max(1, Number(q.limit) || 50)); const role = str(q.role); if (role && !['carrier', 'shipper'].includes(role)) fail(400, 'invalid_input', { field: 'role' });
  return act(req, async (c) => {
    const map = await P.statusMap(c, k.org_id); const st = str(q.status) ? map.in(q.status) || fail(400, 'invalid_status', { field: 'status' }) : null; const cur = str(q.cursor) ? CURSOR.exec(Buffer.from(str(q.cursor), 'base64url').toString()) || fail(400, 'invalid_input', { field: 'cursor' }) : null;
    const a = [k.act_org_id, limit + 1]; const p = (v) => `$${a.push(v)}`; const where = [role === 'carrier' ? 'w.carrier_org_id = $1' : role === 'shipper' ? 'w.shipper_org_id = $1' : '(w.carrier_org_id = $1 OR w.shipper_org_id = $1)'];
    if (st) where.push(`w.std_status = ${p({ accepted: 'awarded', picked_up: 'loading' }[st] || st)}`); if (str(q.external_ref)) where.push(`x.external_ref = ${p(str(q.external_ref))}`); if (cur) where.push(`(date_trunc('milliseconds', w.created_at), w.source_id) < (${p(cur[1])}::timestamptz, ${p(cur[2])}::uuid)`);
    const rows = (await c.query(`SELECT w.source_kind AS kind, w.source_id AS shipment_id, w.ref_no, x.external_ref, CASE WHEN w.carrier_org_id = $1 THEN 'carrier' ELSE 'shipper' END AS role, w.std_status, w.cargo, w.tons::float8 AS tons, w.origin_province, w.dest_province, w.plate, w.driver_name, to_char(w.work_date, 'YYYY-MM-DD') AS pickup_date, w.plan_start_at, w.plan_end_at, w.departed_at, w.arrived_at, w.created_at
        FROM logistics.v_transport_work w LEFT JOIN logistics.api_ref x ON x.org_id = $1 AND x.work_id = w.source_id WHERE ${where.join(' AND ')} AND w.source_kind <> 'coop_shipment' ORDER BY date_trunc('milliseconds', w.created_at) DESC, w.source_id DESC LIMIT $2`, a)).rows;
    const more = rows.length > limit; const list = rows.slice(0, limit); const z = list[list.length - 1];
    return { shipments: list.map(({ std_status: s, ...r }) => ({ ...r, status: P.fromStd(s), partner_status: map.out(P.fromStd(s)) })), next_cursor: more ? Buffer.from(`${z.created_at.toISOString()}_${z.shipment_id}`).toString('base64url') : null };
  });
});
on('get', '/shipments/available', 'jobs.respond', async (req) => { const r = await T(req, 'GET', '/carrier/jobs'); return { shipments: r.open.map((j) => ({ ...boardView(j), fee_amount: j.fee_estimate.fee_amount, net_amount: j.net_estimate, stops: j.multi, rig: j.rig, border: j.border, my_bid: j.my_bid, backup: j.backup })), member: r.member, fee_blocked: r.fee_blocked }; });
on('get', '/offers', 'jobs.respond', async (req) => { const r = await T(req, 'GET', '/carrier/offers'); return { now: r.now, offers: r.offers.map(({ job, tier_th: _t, ...o }) => ({ ...o, shipment: boardView({ ...job, system_price: o.price }) })) }; });
on('get', '/shipments/:id', 'shipments.read', (req, k) => act(req, async (c) => detail(c, k, await workOf(c, k.act_org_id, req.params.id))));

// ---------------------------------------------------------------- ผู้ขนส่ง: ตอบรับและจัดรถ
/** รับได้ทั้งรหัสของ AgroLink และทะเบียนรถ/เบอร์คนขับในทะเบียนของบริษัท */
async function resources(c, org, b) {
  const pick = async (kind, id, val, sql) => { if (id) { if (!UUID_RE.test(id)) fail(404, `${kind}_not_found`); return id; } if (!val) return null; const r = (await c.query(sql, [org, val.replace(/[\s-]/g, '')])).rows; if (!r.length) fail(404, `${kind}_not_found`); if (r.length > 1) fail(409, `ambiguous_${kind}`); return r[0].id; };
  return { vehicle: await pick('vehicle', str(b.carrier_vehicle_id), str(b.license_plate), `SELECT carrier_vehicle_id AS id FROM logistics.carrier_vehicle WHERE org_id = $1 AND status = 'active' AND regexp_replace(license_plate, '[\\s-]', '', 'g') = $2`), driver: await pick('driver', str(b.driver_id), str(b.driver_phone), `SELECT driver_id AS id FROM logistics.carrier_driver WHERE org_id = $1 AND status = 'active' AND regexp_replace(phone, '[\\s-]', '', 'g') = $2`) };
}
const now = async (req, k, extra = {}) => act(req, async (c) => { const w = await workOf(c, k.act_org_id, req.params.id).catch(() => ({ std_status: null })); const s = w.std_status ? P.fromStd(w.std_status) : null; return { shipment_id: req.params.id, ref_no: w.ref_no || null, status: s, partner_status: s ? (await P.statusMap(c, k.org_id)).out(s) : null, ...extra }; });
const planOf = (b) => cut(b, ['plan_start_at', 'plan_end_at', 'reason', 'use_reservation_id', 'rig']); const some = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));
on('post', '/shipments/:id/accept', 'jobs.respond', async (req, k) => {
  const b = req.body; const id = req.params.id; const ref = readRef(b.external_ref);
  const x = await act(req, async (c) => {
    const o = (await c.query(`SELECT offer_id, carrier_vehicle_id FROM logistics.dispatch_offer WHERE job_id = $1 AND org_id = $2 AND ($3::uuid IS NULL OR offer_id = $3) ORDER BY (status = 'offered' AND expires_at > now()) DESC, score DESC, offered_at DESC LIMIT 1`, [id, k.act_org_id, UUID_RE.test(str(b.offer_id)) ? b.offer_id : null])).rows[0]; if (b.offer_id && !o) fail(404, 'offer_not_found');
    const live = o && (b.offer_id || (await c.query(`SELECT 1 FROM logistics.dispatch_offer WHERE offer_id = $1 AND status = 'offered' AND expires_at > now()`, [o.offer_id])).rowCount);
    const dup = ref && (await c.query('SELECT work_id FROM logistics.api_ref WHERE org_id = $1 AND external_ref = $2', [k.act_org_id, ref])).rows[0]; if (dup && dup.work_id !== id) fail(409, 'external_ref_exists', { field: 'external_ref', shipment_id: dup.work_id });
    return { offer: live ? o : null, ...(await resources(c, k.act_org_id, b)) };
  });
  const r = x.offer ? await T(req, 'POST', `/carrier/offers/${x.offer.offer_id}/accept`, x.driver ? { driver_id: x.driver } : {}) : await T(req, 'POST', `/carrier/jobs/${id}/accept`, some({ carrier_vehicle_id: x.vehicle, driver_id: x.driver }));
  if (ref) await act(req, (c) => putRef(c, k.act_org_id, id, ref));
  // ได้งานแล้วแต่จัดรถที่ระบุไม่ได้: งานยังเป็นของบริษัท ตอบเหตุผลเพื่อให้เรียก /assign ใหม่
  let warn; if (x.vehicle && x.driver && !(x.offer && x.offer.carrier_vehicle_id === x.vehicle)) { try { await T(req, 'POST', `/carrier/jobs/${id}/assign`, some({ ...planOf(b), carrier_vehicle_id: x.vehicle, driver_id: x.driver })); } catch (e) { const f = e.body || (FB.isConflict(e) ? FB.conflictBody(e) : null); if (!f) throw e; warn = { code: f.error, message: MSG[f.error] || GENERIC[409] }; } }
  const s = await now(req, k, { price: r.agreed_price, currency: 'THB' }); const d = await act(req, async (c) => (await c.query('SELECT carrier_vehicle_id, driver_id FROM procurement.transport_job WHERE job_id = $1', [id])).rows[0]);
  return { ...s, external_ref: ref, needs_vehicle: !d.carrier_vehicle_id, needs_driver: !d.driver_id, ...(warn ? { assignment_error: warn } : {}) };
});
on('post', '/shipments/:id/decline', 'jobs.respond', async (req, k) => {
  const ids = await act(req, async (c) => (await c.query(`SELECT offer_id FROM logistics.dispatch_offer WHERE job_id = $1 AND org_id = $2 AND status = 'offered' AND ($3::uuid IS NULL OR offer_id = $3)`, [req.params.id, k.act_org_id, UUID_RE.test(str(req.body.offer_id)) ? req.body.offer_id : null])).rows.map((r) => r.offer_id)); if (!ids.length) fail(404, 'offer_not_found');
  for (const id of ids) await T(req, 'POST', `/carrier/offers/${id}/decline`, { reason: str(req.body.reason) }); // eslint-disable-line no-await-in-loop
  return { shipment_id: req.params.id, declined: ids.length };
});
on('post', '/shipments/:id/bid', 'jobs.respond', async (req) => { const r = req.body.withdraw === true ? (await T(req, 'POST', `/carrier/jobs/${req.params.id}/bid/withdraw`, {}), { status: 'withdrawn' }) : { status: 'active', bid_id: (await T(req, 'PUT', `/carrier/jobs/${req.params.id}/bid`, { price: req.body.price, note: req.body.note })).bid_id }; return { shipment_id: req.params.id, ...r }; });
on('post', '/shipments/:id/assign', 'jobs.respond', async (req, k) => {
  const x = await act(req, (c) => resources(c, k.act_org_id, req.body)); if (!x.vehicle) fail(400, 'invalid_input', { field: 'carrier_vehicle_id' }); if (!x.driver) fail(400, 'invalid_input', { field: 'driver_id' });
  const r = await T(req, 'POST', `/carrier/jobs/${req.params.id}/assign`, some({ ...planOf(req.body), carrier_vehicle_id: x.vehicle, driver_id: x.driver })); return now(req, k, { warnings: r.warnings || [] });
});
const viaJobs = (path, scope, body) => on('post', `/shipments/:id/${path}`, scope, async (req, k) => { await T(req, 'POST', `/jobs/${req.params.id}/${path}`, body(req.body)); return now(req, k); });
viaJobs('award', 'shipments.create', (b) => ({ bid_id: b.bid_id })); viaJobs('cancel', 'shipments.create', (b) => ({ reason: b.reason })); viaJobs('confirm-received', 'shipments.create', (b) => ({ received_by: b.received_by }));

// ---------------------------------------------------------------- ผู้ขนส่ง: สถานะ พิกัด หลักฐาน เหตุขัดข้อง (กติกาเดียวกับมือถือคนขับ)
async function mine(c, k, id) { const w = await workOf(c, k.act_org_id, id); if (w.role !== 'carrier') fail(404, 'shipment_not_found'); return { w, who: { org: k.act_org_id, only: { kind: w.kind, id: w.id }, actor: `api:${k.key_id}` } }; }
async function run(req, k, build) {
  return act(req, async (c) => {
    const { w, who } = await mine(c, k, req.params.id); const list = await build(c, w); const at = req.body.recorded_at || req.body.occurred_at;
    try { const out = []; await txn(c, async () => { for (const [i, e] of list.entries()) out.push(await DW.handle(c, who, { event_id: P.eventId(k.key_id, `${req.idem}#${i}`), work_kind: w.kind, work_id: w.id, recorded_at: at, ...e })); }); return { w, out }; } catch (e) { // eslint-disable-line no-await-in-loop
      if (e.body && ['equipment_mismatch', 'seal_mismatch'].includes(e.body.error)) await txn(c, () => RG.reportMismatch(c, w.id, e, { actor: who.actor, source: 'carrier' })); throw e;
    }
  });
}
/** สถานะของ API → สถานะของงานแต่ละระบบ */
const TO = { transport_job: { picked_up: 'picked_up', in_transit: 'in_transit', delivered: 'delivered' }, procurement_trip: { in_transit: 'in_transit', delivered: 'arrived' }, group_buy_trip: { picked_up: 'loading', in_transit: 'in_transit' } };
const STOP = ['arrived', 'loaded', 'delivered', 'failed'];
on('post', '/shipments/:id/status', 'jobs.update', async (req, k) => {
  const { recorded_at: _a, status: raw, ...rest } = req.body;
  const { out } = await run(req, k, async (c, w) => {
    if (rest.stop_id) { if (!STOP.includes(str(raw))) fail(400, 'invalid_status', { field: 'status', allowed: STOP }); return [{ kind: 'status', data: { ...rest, status: str(raw) } }]; }
    const s = (await P.statusMap(c, k.org_id)).in(raw); if (!s) fail(400, 'invalid_status', { field: 'status' }); const to = TO[w.kind][s];
    if (!to) { if (w.kind === 'group_buy_trip' && s === 'delivered') fail(400, 'stop_required', { field: 'stop_id' }); if (w.kind === 'procurement_trip' && s === 'picked_up') return []; fail(409, 'status_not_reportable', { status: s }); }
    return [{ kind: 'status', data: { ...rest, status: to } }];
  });
  const r = out[0] || {}; return now(req, k, { ...(r.already || r.duplicate ? { already: true } : {}), ...(r.stop_status ? { stop_status: r.stop_status, stops_left: r.stops_left } : {}) });
});
on('post', '/shipments/:id/pod', 'jobs.update', async (req, k) => {
  const b = req.body; const stage = str(b.stage) || 'delivery'; if (!['pickup', 'delivery'].includes(stage)) fail(400, 'invalid_input', { field: 'stage' });
  const proof = { ...cut(b, ['stop_id', 'note', 'lat', 'lng', 'accuracy_m', 'files', 'qty_good', 'qty_damaged', 'qty_rejected', 'qty_missing']), stage, person_name: b.received_by };
  const { out } = await run(req, k, async (c, w) => {
    const m = w.kind === 'transport_job' ? await MS.one(c, w.id) : null; if ((m || w.kind === 'group_buy_trip') && stage === 'delivery' && !b.stop_id) fail(400, 'stop_required', { field: 'stop_id' });
    // หลักฐานส่งมอบปิดงาน (หรือปิดจุดนั้น) ในธุรกรรมเดียวกัน — mark_delivered: false = เก็บหลักฐานอย่างเดียว
    const close = stage === 'delivery' && b.mark_delivered !== false; const to = b.stop_id ? 'delivered' : TO[w.kind].delivered;
    return [{ kind: 'proof', data: proof }, ...(close ? [{ kind: 'status', data: { status: to, received_by: b.received_by, note: b.note, handover: b.handover, ...(b.stop_id ? { stop_id: b.stop_id, lots: b.lots } : {}) } }] : [])];
  });
  const bad = ['qty_damaged', 'qty_rejected', 'qty_missing'].filter((x) => Number(b[x]) > 0).map((x) => ({ kind: x.slice(4), quantity: Number(b[x]) })); const st = out[1] || {};
  return now(req, k, { pod_id: out[0].proof_id, discrepancies: bad, ...(st.stop_status ? { stop_status: st.stop_status, stops_left: st.stops_left } : {}) });
}, { code: 201 });
on('post', '/shipments/:id/incidents', 'jobs.update', async (req, k) => { const { out } = await run(req, k, async () => [{ kind: 'incident', data: cut(req.body, ['code', 'detail', 'lat', 'lng', 'accuracy_m', 'files']) }]); return now(req, k, { incident_id: out[0].incident_id, incident_no: out[0].incident_no }); }, { code: 201 });

async function track(c, k, id, b) {
  const { w, who } = await mine(c, k, id); const at = new Date(b.recorded_at || Date.now()); if (Number.isNaN(at.getTime())) fail(400, 'invalid_input', { field: 'recorded_at' }); const list = Array.isArray(b.points) ? b.points : [b]; if (!list.length || list.length > 200) fail(400, 'invalid_input', { field: 'points' });
  for (const [i, p] of list.entries()) if (!p || p.lat === undefined || p.lat === null || !(Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180)) fail(400, 'invalid_input', { field: Array.isArray(b.points) ? `points[${i}].lat` : 'lat' });
  await DW.access(c, who, w.kind, w.id, at); const r = await txn(c, () => DW.positions(c, w.kind, w.id, b, at));
  return { shipment_id: w.id, accepted: list.length, stored: r.stored ?? r.inserted ?? 0, ...(r.stopped ? { tracking: 'stopped' } : {}), ...(r.eta_min !== undefined && r.eta_min !== null ? { eta_min: r.eta_min } : {}) };
}
on('post', '/shipments/:id/tracking', 'jobs.update', (req, k) => act(req, (c) => track(c, k, req.params.id, req.body)), { idem: null });
on('post', '/tracking', 'jobs.update', (req, k) => act(req, async (c) => {
  const l = req.body.items; if (!Array.isArray(l) || !l.length || l.length > 500) fail(400, 'invalid_input', { field: 'items' }); const refs = l.map((i) => str(i && i.external_ref)).filter(Boolean);
  const map = new Map(refs.length ? (await c.query('SELECT external_ref, work_id FROM logistics.api_ref WHERE org_id = $1 AND external_ref = ANY($2::text[])', [k.act_org_id, refs])).rows.map((r) => [r.external_ref, r.work_id]) : []); const results = [];
  for (const i of l) { const id = str(i && i.shipment_id) || map.get(str(i && i.external_ref)); try { if (!UUID_RE.test(str(id))) fail(404, 'shipment_not_found'); results.push({ ok: true, ...(await track(c, k, id, i)) }); } catch (e) { if (!e.body) throw e; results.push({ ok: false, shipment_id: id || null, external_ref: (i && i.external_ref) || null, code: e.body.error }); } } // eslint-disable-line no-await-in-loop
  return { accepted: results.filter((r) => r.ok).length, rejected: results.filter((r) => !r.ok).length, results };
}), { idem: null });

// ขนส่งหลายรูปแบบ: Forwarder ส่งเหตุการณ์ของเรือ ราง หรืออากาศ · รหัสเดิมรับครั้งเดียว มาผิดลำดับสถานะไม่ถอยหลัง
on('post', '/multimodal/tracking', 'jobs.update', (req, k) => act(req, (c) => txn(c, () => require('../lib/multimodalTrack').apiEvents(c, k.act_org_id, req.body.events, `api:${k.key_id}`))), { idem: null }); // eslint-disable-line global-require

// ---------------------------------------------------------------- เงิน และเหตุการณ์
on('get', '/settlements', 'settlements.read', async (req) => {
  const q = new URLSearchParams(); for (const x of ['side', 'state', 'month']) if (str(req.query[x])) q.set(x, str(req.query[x])); const r = await T(req, 'GET', `/settlements?${q}`, undefined, { router: money });
  return { totals: r.totals, currency: 'THB', settlements: r.settlements };
});
const who = (k) => ({ org: k.org_id, act: k.act_org_id, live: k.livemode, actor: `api:${k.key_id}` });
on('post', '/webhooks/register', 'webhooks', (req, k) => act(req, (c) => txn(c, () => P.addEndpoint(c, who(k), req.body))), { code: 201 });
on('get', '/webhooks', 'webhooks', (req, k) => act(req, async (c) => ({ webhooks: (await c.query(`SELECT * FROM logistics.webhook_endpoint WHERE act_org_id = $1 AND status <> 'removed' ORDER BY created_at`, [k.act_org_id])).rows.map(P.epView) })));
on('delete', '/webhooks/:id', 'webhooks', (req, k) => act(req, (c) => txn(c, async () => { const e = await P.endpointOf(c, k.org_id, req.params.id); if (e.act_org_id !== k.act_org_id) fail(404, 'webhook_not_found'); return P.changeEndpoint(c, e, 'remove'); })));
on('get', '/events', 'webhooks', (req, k) => { const after = Number(req.query.after || 0); const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100)); if (!Number.isSafeInteger(after) || after < 0) fail(400, 'invalid_input', { field: 'after' }); return act(req, (c) => P.eventsAfter(c, k, after, limit)); });

router.use((req, res) => sendError(req, res, Object.assign(new Error('not_found'), { status: 404, body: { error: 'not_found' } })));
/** JSON ไม่ถูกต้อง/ใหญ่เกินเกิดก่อนถึง router นี้ */
router.onError = (err, req, res, next) => { if (!req.originalUrl.startsWith('/api/v1/logistics')) return next(err); if (!req.traceId) { req.traceId = crypto.randomUUID(); res.set('X-Trace-Id', req.traceId); } return sendError(req, res, err); };

module.exports = router;
