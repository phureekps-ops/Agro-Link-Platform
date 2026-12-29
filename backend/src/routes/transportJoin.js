const express = require('express');
const jwt = require('jsonwebtoken');

const { withServiceRole, withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const accounts = require('../lib/accountCreate');
const C = require('../lib/memberCatalog');
const nationalId = require('../lib/nationalId');
const A = require('../lib/authn');
const OD = require('../lib/onDemand');
const PP = require('../lib/promptpay');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const { fail, str, needUuid, wrap, txn, ownerDb } = require('../lib/logisticsCommon');

/**
 * รถรายบุคคลและงานในพื้นที่ ช่วง 1 (db/grant_transport_universal_ut1.sql)
 * ผู้สมัคร · mount ที่ /transport-join
 *   GET  /options?queue=Q-0001   เปิดรับสมัครไหม ประเภทรถ เอกสารที่ต้องใช้ จังหวัดที่เปิดบริการ ชื่อคิวจาก QR (ไม่ต้องเข้าสู่ระบบ)
 *   POST /register               { person_type, name, id_no, region_code, district_code, email?, queue?, referral_code? } เปิดบัญชีผู้ขนส่ง (รอตรวจ) — บัตรประชาชนเก็บเป็นค่าแฮชเท่านั้น
 *   GET  /me · PUT /me { data }  ใบสมัครของตน (บันทึกร่าง) · POST /me/submit { consent: { terms, location, hire } }
 * เจ้าของคิว · GET /queue-owner/queues/:id/join-qr   ลิงก์และ QR สมัครประจำคิว
 * ทีมงาน · mount ที่ /admin
 *   GET /transport-join?status= · POST /transport-join/:orgId/decision { action: approve|fix|reject, note?, hire? }
 *   GET /on-demand · PUT /on-demand/settings · PUT /on-demand/provinces/:code { enabled } · PUT /on-demand/rules/:class { open, required_docs, legal_ref }
 *   GET /on-demand/vehicles?q=&state= · PUT /on-demand/vehicles/:id/hire { allowed, services, expires_on, note }
 */
const router = express.Router(); const owner = express.Router(); const admin = express.Router();
const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, '');

router.get('/options', wrap((req) => withServiceRole(async (c) => {
  const s = await OD.setting(c);
  return { join_open: s.join_open, booking_open: s.booking_open, radius_options: s.radius_options, classes: (await OD.rules(c)).map((r) => ({ code: r.wheel_class, name: OD.CLASS_TH[r.wheel_class], open: r.open, required_docs: r.required_docs })), docs: OD.DOC_TH, services: OD.SERVICES, provinces: await OD.provinces(c), queue: await OD.queueBy(c, req.query.queue) };
})));

router.post('/register', wrap((req) => withServiceRole((c) => txn(c, async () => {
  const b = req.body || {}; const bad = (field) => fail(400, 'invalid_input', { field });
  if (!(await OD.setting(c)).join_open) fail(409, 'join_closed');
  const type = str(b.person_type); if (!['individual', 'company'].includes(type)) bad('person_type');
  const name = str(b.name); if (name.length < 2 || name.length > 150) bad('name'); const id = str(b.id_no).replace(/[\s-]/g, '');
  if (type === 'individual' ? !OD.idOk(id) : !/^\d{13}$/.test(id)) bad('id_no'); if (!TH_PROVINCE_NAME[str(b.region_code)]) bad('region_code'); if (!str(b.district_code).startsWith(`${str(b.region_code)}-`)) bad('district_code');
  const email = str(b.email).toLowerCase() || null; if (email && (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) bad('email');
  // บุคคลธรรมดา: เลขบัตรไม่เก็บเลขจริง ใช้ค่าแฮชแทนเลขผู้เสียภาษีเพื่อกันสมัครซ้ำ · เลขเดียวกันที่เคยสมัครแบบกิจการก็นับว่าซ้ำ
  const keys = type === 'individual' ? nationalId.candidates(id).map((h) => `IND-${h.slice(0, 32)}`) : [id];
  if ((await c.query('SELECT 1 FROM identity.organization WHERE tax_id = ANY($1::text[]) LIMIT 1', [[...keys, id]])).rowCount) fail(409, 'tax_id_already_registered');
  let made;
  try {
    made = await accounts.createOrganization(c, { orgName: name, taxId: keys[0], orgType: 'Logistics', regionCode: str(b.region_code), districtCode: str(b.district_code), notifyEmail: email, referralCode: b.referral_code });
  } catch (e) { const dup = accounts.duplicateOf(e); if (dup) fail(409, dup); if (e.httpStatus) fail(e.httpStatus, e.message); throw e; }
  if (type === 'individual') await C.tag(c, made.id, 'M25'); // ผู้ให้บริการขนส่งอิสระ
  const q = await OD.queueBy(c, b.queue);
  await c.query('INSERT INTO logistics.join_application (org_id, person_type, queue_id, data) VALUES ($1, $2, $3, $4)', [made.id, type, q ? q.queue_id : null, JSON.stringify(OD.clean({ driver: type === 'individual' ? { full_name: name } : {} }))]);
  const token = jwt.sign({ subjectType: 'organization', subjectId: made.id }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '8h' });
  return { access_token: token, token_type: 'Bearer', expires_in: process.env.JWT_EXPIRES_IN || '8h', subject_type: 'organization', subject_id: made.id, org_type: 'Logistics', kyb_status: 'Pending', external_subject_claim: made.claim, login_methods: A.methods() };
})), 201));

/** บัญชีองค์กรของตนเอง (ยังไม่ผ่านตรวจก็ใช้ได้) */
const own = (req, fn) => { if (req.subject.subjectType !== 'organization') fail(403, 'organization_only'); return withSessionContext('organization', req.subject.subjectId, (c) => fn(c, req.subject.subjectId)); };
const mine = async (c, me) => {
  const a = (await c.query(`SELECT ${OD.APP} WHERE a.org_id = $1`, [me])).rows[0]; if (!a) return { application: null };
  const ready = a.vehicle_id ? (await c.query('SELECT logistics.hire_block($1, $2) AS w', [a.vehicle_id, a.driver_id])).rows[0].w : null;
  return { application: { ...a, queue_id: undefined, block: ready } };
};
router.use('/me', requireAuth);
// Owner dashboard reuses UT1 applications and UT2 driver presence. It grants no dispatch privileges.
const personal = (req,fn) => {
  if (req.demoToken || req.actingStaff || req.apiCall || req.subject.subjectType !== 'organization' || !req.subject.subjectId) fail(403,'owner_only');
  return own(req,fn);
};
async function identity(c,id) {
  const row=(await c.query(`SELECT o.org_name,o.org_type,o.kyb_status,
    EXISTS (SELECT 1 FROM identity.organization_role r WHERE r.org_id=o.org_id AND r.role_type='Logistics' AND r.status='Verified') AS logistics,
    EXISTS (SELECT 1 FROM membership.member_account ma JOIN membership.member m USING(member_id)
      WHERE ma.subject_type='organization' AND ma.subject_id=o.org_id AND ma.ended_at IS NULL
      AND ma.relation='self' AND m.member_type='individual' AND m.status='active') AS individual
    FROM identity.organization o WHERE o.org_id=$1`,[id])).rows[0];
  if(!row)fail(403,'owner_only');
  return row;
}
router.get('/me/independent',wrap(req=>personal(req,async(c,id)=>{
  const o=await identity(c,id);
  const a=(await mine(c,id)).application;
  const s=await OD.setting(c);
  const verified=o.kyb_status==='Verified' && o.logistics;
  const solo=a?.person_type==='individual';
  const result={name:o.org_name,individual:o.individual||solo,verified,join_open:s.join_open,booking_open:s.booking_open,
    eligible:o.individual && !a && (o.kyb_status==='Verified'||(o.org_type==='Logistics' && o.kyb_status==='Pending')),
    application: a ? {personal:solo,status:a.status,block:a.block} : null};
  if(!verified||!solo||a.status!=='approved')return result;
  const p=await OD.presenceView(c,id,a.driver_id);
  const vehicle=p?.vehicles?.find(v=>v.vehicle_id===a.vehicle_id);
  result.driver_id=a.driver_id;
  result.plate=vehicle?.license_plate||a.data?.vehicle?.license_plate;
  result.vehicle_class=OD.CLASS_TH[a.data?.vehicle?.wheel_class];
  result.online=Boolean(p?.now?.online && p.now.fresh);
  result.radius=p?.now?.radius_km;
  result.province_enabled=!!p;
  result.districts=vehicle?.pickup_districts||[];
  result.rating=(await c.query(`SELECT count(*)::int AS total,round(avg(stars),1) AS stars FROM procurement.transport_trip_rating
    WHERE carrier_org_id=$1 AND created_at>=now()-interval '180 days'`,[id])).rows[0];
  return result;
})));
router.post('/me/independent',wrap(req=>personal(req,(c,id)=>txn(c,async()=>{
  if(req.body?.confirm!==true)fail(400,'consent_required');
  if(!(await OD.setting(c)).join_open)fail(409,'join_closed');
  const o=await identity(c,id);
  if(!o.individual || !(o.kyb_status==='Verified'||(o.org_type==='Logistics' && o.kyb_status==='Pending')))fail(403,'personal_account_required');
  const draft=OD.clean({step:2,driver:{}});
  const ins=await c.query("INSERT INTO logistics.join_application(org_id,person_type,data) VALUES($1,'individual',$2) ON CONFLICT DO NOTHING RETURNING org_id",[id,JSON.stringify(draft)]);
  if(!ins.rowCount)fail(409,'application_exists');
  await logAccess(c,'write','logistics.join_application',id);
  return {ok:true};
}))));
router.post('/me/independent/current-link',wrap(req=>personal(req,async(c,id)=>{
  // Reuse only this driver's current link. Never return a saved token.
  const token=req.body?.token;
  if(typeof token!=='string'||!token||token.length>256)return {valid:false};
  const result=await c.query(`SELECT 1 FROM logistics.join_application a JOIN logistics.driver_link l
    ON a.driver_id=l.driver_id AND a.org_id=l.org_id WHERE a.org_id=$1 AND a.person_type='individual' AND a.status='approved'
    AND l.token_hash=$2 AND l.expires_at>now() AND l.revoked_at IS NULL`,[id,require('./driverWork').hash(token)]);
  return {valid:result.rowCount===1};
})));

router.get('/me', wrap((req) => own(req, mine)));
router.put('/me', wrap((req) => own(req, (c, me) => txn(c, async () => {
  const data = JSON.stringify(OD.clean((req.body || {}).data)); if (data.length > 15000) fail(413, 'too_large');
  const o = (await c.query('SELECT org_type, kyb_status FROM identity.organization WHERE org_id = $1', [me])).rows[0];
  const a = (await c.query('SELECT status FROM logistics.join_application WHERE org_id = $1 FOR UPDATE', [me])).rows[0];
  if (!a) {   // บัญชีขนส่งที่สมัครแบบเดิมไว้และยังไม่ผ่านตรวจ กรอกใบสมัครนี้ต่อได้ ไม่ต้องสมัครใหม่
    if (!o || o.org_type !== 'Logistics') fail(403, 'logistics_only'); if (o.kyb_status === 'Verified') fail(409, 'already_member'); if (!(await OD.setting(c)).join_open) fail(409, 'join_closed');
    await c.query(`INSERT INTO logistics.join_application (org_id, person_type, data) VALUES ($1, 'company', $2)`, [me, data]);
  } else {
    if (!['draft', 'needs_fix'].includes(a.status)) fail(409, 'not_editable', { status: a.status });
    await c.query('UPDATE logistics.join_application SET data = $2, updated_at = now() WHERE org_id = $1', [me, data]);
  }
  return mine(c, me);
}))));
router.post('/me/submit', wrap((req) => own(req, (c, me) => txn(c, async () => {
  const a = (await c.query('SELECT * FROM logistics.join_application WHERE org_id = $1 FOR UPDATE', [me])).rows[0] || fail(404, 'application_not_found');
  if (!['draft', 'needs_fix'].includes(a.status)) fail(409, 'not_editable', { status: a.status });
  const k = (req.body || {}).consent || {}; if (k.terms !== true || k.location !== true || k.hire !== true) fail(400, 'consent_required');
  await OD.check(c, me, a.data);
  await c.query(`UPDATE logistics.join_application SET status = 'submitted', consent_at = now(), submitted_at = now(), updated_at = now() WHERE org_id = $1`, [me]);
  await logAccess(c, 'write', 'logistics.join_application', me);
  return mine(c, me);
}))));

// ---------------------------------------------------------------- เจ้าของคิว
owner.get('/queues/:id/join-qr', requireAuth, wrap((req) => ownerDb(false)(req, async (c, me) => {
  needUuid(req.params.id, 'queue_not_found'); const q = (await c.query('SELECT queue_id, queue_no, name FROM logistics.truck_queue WHERE queue_id = $1 AND owner_org_id = $2', [req.params.id, me])).rows[0] || fail(404, 'queue_not_found');
  const url = `${site()}/driver-join.html?q=${q.queue_no}`;
  const k = (await c.query(`SELECT count(*)::int AS joined, count(*) FILTER (WHERE status = 'submitted')::int AS waiting, count(*) FILTER (WHERE status = 'approved')::int AS approved FROM logistics.join_application WHERE queue_id = $1`, [q.queue_id])).rows[0];
  return { queue_no: q.queue_no, name: q.name, url, svg: PP.svg(url), join_open: (await OD.setting(c)).join_open, counts: k };
})));

// ---------------------------------------------------------------- ทีมงาน
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn); const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
admin.use(['/transport-join', '/on-demand'], requireAuth, requirePlatform);
admin.get('/transport-join', wrap((req) => db(req, async (c) => {
  const st = str(req.query.status) || 'submitted'; if (!['draft', 'submitted', 'needs_fix', 'approved', 'rejected', 'all'].includes(st)) fail(400, 'invalid_status');
  const rows = (await c.query(`SELECT ${OD.APP} WHERE ($1 = 'all' OR a.status = $1) AND ($2 = '' OR concat_ws(' ', o.org_name, a.data->'vehicle'->>'license_plate', a.data->'driver'->>'phone') ILIKE '%' || replace(replace($2, '%', ''), '_', '\\_') || '%') ORDER BY a.submitted_at NULLS LAST, a.updated_at DESC LIMIT 200`, [st, str(req.query.q).slice(0, 80)])).rows;
  await logAccess(c, 'read', 'logistics.join_application', null);
  return { status: st, counts: Object.fromEntries((await c.query('SELECT status, count(*)::int AS k FROM logistics.join_application GROUP BY 1')).rows.map((r) => [r.status, r.k])), rules: await OD.rules(c), services: OD.SERVICES, docs: OD.DOC_TH, classes: OD.CLASS_TH, rows: rows.map((r) => ({ ...r, province: TH_PROVINCE_NAME[r.region_code] || null })) };
})));
admin.post('/transport-join/:id/decision', wrap((req) => db(req, (c) => txn(c, async () => { needUuid(req.params.id, 'application_not_found'); const r = await OD.decide(c, req.params.id, req.body || {}, by(req)); await logAccess(c, 'write', 'logistics.join_application', req.params.id); return r; }))));

const overview = async (c) => ({
  settings: await OD.setting(c), provinces: await OD.provinces(c), rules: await OD.rules(c), classes: OD.CLASS_TH, docs: OD.DOC_TH, services: OD.SERVICES,
  counts: (await c.query(`SELECT (SELECT count(*)::int FROM logistics.join_application WHERE status = 'submitted') AS waiting, (SELECT count(*)::int FROM logistics.hire_check WHERE allowed AND expires_on >= ${OD.TODAY}) AS hire_ok,
    (SELECT count(*)::int FROM logistics.driver_presence p, logistics.on_demand_setting s WHERE p.online AND p.located_at > now() - make_interval(mins => s.stale_minutes)) AS online`)).rows[0],
});
admin.get('/on-demand', wrap((req) => db(req, overview)));
admin.put('/on-demand/settings', wrap((req) => db(req, (c) => txn(c, async () => {
  const b = req.body || {}; const s = await OD.setting(c); const bad = (field) => fail(400, 'invalid_input', { field });
  const int = (k, lo, hi) => { if (b[k] === undefined) return s[k]; const x = Number(b[k]); if (str(b[k]) === '' || !Number.isInteger(x) || x < lo || x > hi) bad(k); return x; };
  const r = b.radius_options === undefined ? s.radius_options : b.radius_options; if (!Array.isArray(r) || !r.length || r.length > 6 || r.some((x) => !Number.isInteger(x) || x < 1 || x > 200)) bad('radius_options');
  const stale = int('stale_minutes', 1, 120); const off = int('auto_offline_minutes', 10, 720); if (off < stale) bad('auto_offline_minutes');
  await c.query('UPDATE logistics.on_demand_setting SET join_open = $1, radius_options = $2, stale_minutes = $3, auto_offline_minutes = $4, updated_by = $5, updated_at = now() WHERE id', [typeof b.join_open === 'boolean' ? b.join_open : s.join_open, [...new Set(r)].sort((x, y) => x - y), stale, off, by(req)]);
  await logAccess(c, 'write', 'logistics.on_demand_setting', null); return overview(c);
}))));
admin.put('/on-demand/provinces/:code', wrap((req) => db(req, (c) => txn(c, async () => {
  const code = str(req.params.code); if (!TH_PROVINCE_NAME[code]) fail(404, 'province_not_found'); const on = (req.body || {}).enabled; if (typeof on !== 'boolean') fail(400, 'invalid_input', { field: 'enabled' });
  await c.query('INSERT INTO logistics.on_demand_province (province_code, enabled, updated_by) VALUES ($1, $2, $3) ON CONFLICT (province_code) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()', [code, on, by(req)]);
  if (!on) await c.query(`UPDATE logistics.driver_presence p SET online = false, lat = NULL, lng = NULL, accuracy_m = NULL, located_at = NULL, changed_at = now() FROM identity.organization o WHERE o.org_id = p.org_id AND o.region_code = $1 AND p.online`, [code]);
  await logAccess(c, 'write', 'logistics.on_demand_province', null); return overview(c);
}))));
admin.put('/on-demand/rules/:class', wrap((req) => db(req, (c) => txn(c, async () => {
  const k = str(req.params.class); const b = req.body || {}; if (!OD.CLASSES.includes(k)) fail(404, 'class_not_found'); if (typeof b.open !== 'boolean') fail(400, 'invalid_input', { field: 'open' });
  const docs = [...new Set(Array.isArray(b.required_docs) ? b.required_docs : [])]; if (!docs.length || docs.some((d) => !OD.DOC_TH[d])) fail(400, 'invalid_input', { field: 'required_docs' });
  const ref = str(b.legal_ref).slice(0, 500) || null; if (b.open && (ref || '').length < 5) fail(400, 'legal_ref_required');
  await c.query('UPDATE logistics.hire_rule SET open = $2, required_docs = $3, legal_ref = $4, updated_by = $5, updated_at = now() WHERE wheel_class = $1', [k, b.open, docs, ref, by(req)]);
  await logAccess(c, 'write', 'logistics.hire_rule', null); return overview(c);
}))));
admin.get('/on-demand/vehicles', wrap((req) => db(req, async (c) => {
  const st = str(req.query.state); if (st && !['allowed', 'blocked', 'unchecked', 'online'].includes(st)) fail(400, 'invalid_state');
  return { vehicles: (await c.query(
    `SELECT v.carrier_vehicle_id AS vehicle_id, v.license_plate, v.plate_province, v.wheel_class, v.review_status, o.org_name, o.region_code, h.allowed, h.services, to_char(h.expires_on, 'YYYY-MM-DD') AS expires_on, h.note, h.checked_at, COALESCE(p.online, false) AS online, p.located_at
       FROM logistics.carrier_vehicle v JOIN identity.organization o ON o.org_id = v.org_id LEFT JOIN logistics.hire_check h ON h.carrier_vehicle_id = v.carrier_vehicle_id LEFT JOIN logistics.driver_presence p ON p.carrier_vehicle_id = v.carrier_vehicle_id
      WHERE v.status = 'active' AND NOT procurement.is_demo_org(v.org_id) AND ($1 = '' OR concat_ws(' ', v.license_plate, o.org_name) ILIKE '%' || replace(replace($1, '%', ''), '_', '\\_') || '%')
        AND ($2 = '' OR ($2 = 'allowed' AND h.allowed) OR ($2 = 'blocked' AND NOT h.allowed) OR ($2 = 'unchecked' AND h.carrier_vehicle_id IS NULL) OR ($2 = 'online' AND p.online))
      ORDER BY (h.carrier_vehicle_id IS NULL AND v.review_status = 'verified') DESC, v.updated_at DESC LIMIT 100`, [str(req.query.q).slice(0, 80), st])).rows.map((r) => ({ ...r, province: TH_PROVINCE_NAME[r.region_code] || null })) };
})));
admin.put('/on-demand/vehicles/:id/hire', wrap((req) => db(req, (c) => txn(c, async () => { const r = await OD.setHire(c, req.params.id, req.body || {}, by(req)); await logAccess(c, 'write', 'logistics.hire_check', req.params.id); return r; }))));

module.exports = { router, owner, admin };
