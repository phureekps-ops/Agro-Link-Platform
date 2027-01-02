const express = require('express');
const jwt = require('jsonwebtoken');

const { withSessionContext, withServiceRole, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const PV = require('../lib/provincial');
const M = require('../lib/nationalMember');
const S = require('../lib/memberSignup');
const CEO = require('../lib/provincialCeo');
const T = require('../lib/memberTraining');
const RF = require('../lib/referral');
const C = require('../lib/memberCatalog');
const A = require('../lib/authn');

/**
 * ระบบสมาชิกระดับประเทศ ช่วง 1 (db/grant_national_member_m1.sql · lib/nationalMember.js)
 *
 * สมาชิก (บัญชีเกษตรกรหรือบัญชีองค์กร — พนักงานรายคนทำแทนไม่ได้) · mount ที่ /membership
 *   GET  /membership/me                    เลขสมาชิก บัญชีที่เชื่อม กิจการที่ดูแล ผู้ดูแล ความยินยอม บัญชีที่แนะนำให้เชื่อม
 *   PUT  /membership/consents              { consents: { partner_contact: true, … } }
 *   POST /membership/link-code             รหัสเชื่อมบัญชี (ใช้ครั้งเดียว 10 นาที) — เอาไปกรอกในอีกบัญชี
 *   POST /membership/link/preview          { code } หรือ { suggestion } → ผลที่จะเกิด ยังไม่บันทึก
 *   POST /membership/link                  { code } หรือ { suggestion } → เชื่อม
 *   POST /membership/links/:id/end         ยกเลิกการเชื่อมบัญชี / เลิกเป็นผู้ดูแล
 *
 *   PUT  /membership/businesses            { businesses: ['M01', …], business_note?, interests? }  ประเภทธุรกิจและบริการที่สนใจ (ช่วง 2)
 *   POST /membership/activate              { id_number, district_code?, trade_name?, full_name?, cooperative_registration_no? } เปิดบริการที่เลือกไว้
 *
 * สมัครสมาชิก (ช่วง 2 · db/grant_national_member_m2.sql · lib/memberSignup.js) · ไม่ต้องเข้าสู่ระบบ
 *   GET  /membership/signup-options        ประเภทธุรกิจ บริการ ข้อความความยินยอม หน่วยงานดูแลรายจังหวัด เปิดรับ OTP หรือยัง
 *   GET  /membership/referral/:code        รหัสผู้แนะนำใช้ได้ไหม
 *   POST /membership/register              { signup_token (จาก OTP purpose=signup), member_type, name, region_code, businesses, consents, … } · assisted: true + Bearer ของพันธมิตร = เจ้าหน้าที่ช่วยสมัคร
 *
 * อบรม (ช่วง 4 · db/grant_national_member_m4.sql · lib/memberTraining.js) — ไม่อบรมก็ใช้บริการได้ทุกอย่าง
 *   GET  /membership/trainings/public/:code · /membership/trainings/checkin/:token   ข้อมูลรอบจากลิงก์/QR (ไม่ต้องเข้าสู่ระบบ)
 *   GET  /membership/trainings             รอบที่ลงทะเบียนได้และที่เคยเข้า
 *   POST /membership/trainings/:code/register { ack: true } · /cancel · POST /membership/trainings/checkin { token, ack: true }
 *   PUT  /membership/trainings/need        { need: 'want' | 'self' | null }
 *
 * ส่วนกลาง · mount ที่ /admin
 *   GET  /admin/members?q=&region=&type=&verification=&page=   · GET /admin/members/stats · GET /admin/members/:id
 *   POST /admin/member-links/:id/end       { reason }
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { fail } = M;
const route = (fn) => async (req, res, next) => {
  try { res.set('Cache-Control', 'no-store'); res.json(await fn(req)); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
};
async function txn(c, fn) {
  await c.query('BEGIN');
  try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; }
}

/* ---------------------------------------------------------------- สมาชิก */
const member = express.Router();
const handbook = require('./handbook');
member.get('/handbook', route(() => handbook.read(false)));

// ---- สมัคร (ก่อน requireAuth)
member.get('/signup-options', route(() => withServiceRole(async (c) => {
  const open = (await c.query(`SELECT to_regclass('membership.registration') IS NOT NULL AS ok`)).rows[0].ok;
  const ok = open ? await C.allowed(c) : () => true; // M20 ขึ้นไปแสดงเมื่อรัน grant_member_carrier_types_by2.sql แล้ว
  const home = await require('../lib/family').setting(c); // eslint-disable-line global-require
  return { household: Boolean(home && home.open), open: open && A.methods().phone_otp, businesses: C.BUSINESS.filter((b) => ok(b.code)).map(({ code, th, who, org, note }) => ({ code, th, who, note: note || false, contact: org === null })), interests: C.INTERESTS, offices: await S.offices(c), markets: await CEO.markets(c), shared: await CEO.sharedIsos(c),
    slugs: Object.fromEntries((await c.query('SELECT slug, iso_code FROM registry.province WHERE slug IS NOT NULL')).rows.map((r) => [r.slug, r.iso_code])),
    consents: open ? (await c.query('SELECT purpose, optional, title_th, detail_th, url FROM membership.consent_purpose ORDER BY sort')).rows : [] };
})));
/** ผู้สมัครต้องรู้ว่าผู้แนะนำอาจได้ส่วนแบ่ง */
const advisorOf = async (c, i) => { if (i.kind !== 'ADVISOR') return {}; const a = (await c.query('SELECT name, kind FROM provincial.advisor WHERE invite_id = $1', [i.invite_id])).rows[0]; return a ? { advisor: { name: a.name, paid: a.kind === 'paid' } } : {}; };
member.get('/referral/:code', route((req) => withServiceRole(async (c) => {
  const i = await S.inviteBy(c, req.params.code); if (!i) return { valid: false };
  // ช่วง 5: กลุ่มเป้าหมายของลิงก์ → หน้าสมัครเลือกประเภทธุรกิจไว้ให้ก่อน
  const kind = i.kind ? RF.KIND.get(i.kind) : null; return { valid: true, code: i.code, agent_name: i.agent_name, ...(await advisorOf(c, i)), province: i.province_name_th, region_code: i.iso_code, business: (kind && kind.business) || null };
})));
// ผู้เข้าชมจากลิงก์แนะนำ (นับครั้งเดียวต่อเครื่องต่อวัน · ไม่บอกผลให้ผู้เรียก)
member.post('/referral/:code/visit', async (req, res) => { try { await withServiceRole((c) => RF.visit(c, req.params.code, req)); } catch (e) { console.error('[referral] visit', e.message); } res.status(204).end(); });
member.get('/trainings/calendar', route(() => withServiceRole(async (c) => { await T.ready(c); return T.publicSchedule(c); })));
member.get('/trainings/public/:code', route((req) => withServiceRole(async (c) => { await T.ready(c); return T.publicView(c, req.params.code); })));
member.get('/trainings/checkin/:token', route((req) => withServiceRole(async (c) => { await T.ready(c); return T.checkinInfo(c, req.params.token); })));
member.post('/register', route(async (req) => {
  const b = req.body || {}; const by = b.assisted ? await S.assistant(req) : null;
  const r = await withServiceRole((c) => txn(c, () => S.register(c, b, by)));
  const { member_id: id, ...view } = r;
  // เจ้าหน้าที่ช่วยสมัคร: ไม่ส่ง session ของสมาชิกให้เครื่องของเจ้าหน้าที่
  return by ? view : { ...view, session: A.issueSession('member', id, { amr: ['otp'], displayName: r.name }) };
}));

member.use(requireAuth);
function me(req) {
  const { subjectType, subjectId } = req.subject;
  if (subjectType === 'organization_member') fail(403, 'owner_only');
  if (!['farmer', 'organization', 'member'].includes(subjectType)) fail(403, 'member_subject_required');
  const p = jwt.decode(String(req.get('authorization') || '').split(' ')[1] || '') || {}; // ตรวจลายเซ็นแล้วใน requireAuth
  return { type: subjectType, id: subjectId, amr: Array.isArray(p.amr) ? p.amr : [] };
}
// สมาชิกที่ยังไม่มีบัญชีไม่มี session context ของฐานข้อมูล (และไม่มีข้อมูลที่ต้องใช้) — ประวัติของแกนสมาชิกอยู่ใน membership.event
const mdb = (req, fn) => { const s = me(req); return s.type === 'member' ? withServiceRole((c) => fn(c, s)) : withSessionContext(s.type, s.id, (c) => fn(c, s)); };
const audit = (c, s, table, id) => (s.type === 'member' ? null : logAccess(c, 'write', table, id));

/** บัญชีที่แนะนำให้เชื่อม: ผูกเบอร์/LINE เดียวกันและยืนยันแล้ว และเชื่อมกันได้จริง */
async function suggestions(c, s) {
  const out = [];
  for (const o of await M.sameChannel(c, s, s.amr)) {
    // eslint-disable-next-line no-await-in-loop
    try { out.push({ suggestion: `${o.type}:${o.id}`, ...M.planView(await M.plan(c, s, o)) }); } catch (e) { if (!e.body) throw e; }
  }
  return out;
}
/** ช่วง 2: ประเภทธุรกิจ สถานะการเปิดบริการ และบริการที่สนใจ (ยังไม่รัน m2 = ไม่แสดง) */
async function services(c, m) {
  if (!(await c.query(`SELECT to_regclass('membership.member_business') IS NOT NULL AS ok`)).rows[0].ok) return { businesses: null };
  const list = await S.businesses(c, m);
  const chosen = (await c.query('SELECT code FROM membership.member_interest WHERE member_id = $1 AND removed_at IS NULL ORDER BY code', [m.member_id])).rows.map((x) => x.code);
  return { recommended: C.recommend(list, chosen), businesses: list, activation: await S.activationNeeds(c, m, list), interests: chosen };
}
async function view(c, s) {
  const m = await M.memberOf(c, s); const { rows: prev } = await c.query('SELECT member_code FROM membership.member WHERE merged_into = $1 ORDER BY created_at', [m.member_id]);
  return {
    member: { member_code: m.member_code, region_code: m.region_code, member_type: m.member_type, name: m.display_name, province: m.province_name_th, district_code: m.district_code, verification: m.verification, created_at: m.created_at, previous_codes: prev.map((x) => x.member_code) },
    accounts: (await M.links(c, m.member_id)).map(({ subject_id: id, ...x }) => ({ ...x, current: x.subject_type === s.type && id === s.id })),
    managers: await M.managers(c, m.member_id), consents: await M.consents(c, m.member_id), ...(await services(c, m)), suggestions: await suggestions(c, s),
  };
}
member.get('/me', route((req) => mdb(req, view)));
member.put('/consents', route((req) => mdb(req, (c, s) => txn(c, async () => {
  const m = await M.memberOf(c, s); const r = await M.setConsents(c, m.member_id, req.body && req.body.consents, M.actorOf(s));
  await audit(c, s, 'membership.consent', m.member_id); return { consents: r };
}))));
member.put('/businesses', route((req) => mdb(req, (c, s) => txn(c, async () => {
  await M.ready(c, 'membership.member_business'); const m = await M.memberOf(c, s); await S.updateBusinesses(c, m, req.body || {}); await audit(c, s, 'membership.member_business', m.member_id); return view(c, s);
}))));
const training = (fn) => route((req) => mdb(req, (c, s) => txn(c, async () => { await T.ready(c); const m = await M.memberOf(c, s); const out = await fn(c, m, req, s); await audit(c, s, 'membership.training_entry', m.member_id); return { ...(out || {}), ...(await T.forMember(c, m)) }; })));
member.get('/trainings', route((req) => mdb(req, async (c, s) => { await T.ready(c); return T.forMember(c, await M.memberOf(c, s)); })));
member.post('/trainings/checkin', training(async (c, m, req) => ({ checked_in: await T.checkin(c, m, (req.body || {}).token, (req.body || {}).ack) })));
member.put('/trainings/need', training((c, m, req, s) => T.setNeed(c, m.member_id, (req.body || {}).need === undefined ? '' : req.body.need, M.actorOf(s))));
member.post('/trainings/:code/register', training((c, m, req) => T.joinSelf(c, m, req.params.code, (req.body || {}).ack)));
member.post('/trainings/:code/cancel', training((c, m, req) => T.leaveSelf(c, m, req.params.code)));
member.post('/activate', route((req) => mdb(req, (c, s) => txn(c, async () => { await M.ready(c, 'membership.member_business'); const opened = await S.activate(c, s, req.body || {}); return { opened, ...(await view(c, s)) }; }))));
member.post('/link-code', route((req) => mdb(req, (c, s) => txn(c, () => M.createCode(c, s)))));

/** บัญชีอีกฝั่งจากคำขอ พร้อมหลักฐานว่าเข้าใช้ได้ */
async function target(c, s, body, use) {
  const b = body || {};
  if (b.suggestion) {
    const o = (await M.sameChannel(c, s, s.amr)).find((x) => `${x.type}:${x.id}` === b.suggestion);
    if (!o) fail(409, 'suggestion_expired');
    return { ...o, proof: 'verified_channel' };
  }
  const o = await M.byCode(c, b.code, use);
  if (o.type === s.type && o.id === s.id) fail(409, 'same_account');
  return o;
}
member.post('/link/preview', route((req) => mdb(req, async (c, s) => { await M.ready(c); return M.planView(await M.plan(c, s, await target(c, s, req.body, false))); })));
member.post('/link', route((req) => mdb(req, (c, s) => txn(c, async () => {
  await M.ready(c); const r = await M.link(c, s, await target(c, s, req.body, true));
  if (s.type === 'member') return { linked: r, relogin: true }; // เลขใหม่ถูกรวมแล้ว — ใช้บัญชีเดิมต่อ
  await audit(c, s, 'membership.member_account', (await M.memberOf(c, s)).member_id); return { linked: r, ...(await view(c, s)) };
}))));
member.post('/links/:id/end', route((req) => mdb(req, (c, s) => txn(c, async () => {
  if (!UUID_RE.test(req.params.id)) fail(404, 'link_not_found');
  const m = await M.memberOf(c, s);
  // ฝั่งบุคคล (บัญชีในเลขของตน) หรือฝั่งองค์กร (ถอดผู้ดูแลขององค์กรตน)
  if (![...(await M.links(c, m.member_id)), ...(await M.managers(c, m.member_id))].some((x) => x.link_id === req.params.id)) fail(404, 'link_not_found');
  const r = await M.unlink(c, req.params.id, M.actorOf(s)); await logAccess(c, 'write', 'membership.member_account', m.member_id); return { ended: r, ...(await view(c, s)) };
}))));

/* ---------------------------------------------------------------- ส่วนกลาง */
const admin = express.Router();
admin.get('/trainings/handbook', requireAuth, requirePlatform, route(() => handbook.read(true)));
admin.put('/trainings/handbook', requireAuth, requirePlatform, route(handbook.save));
admin.use(['/members', '/member-links'], requireAuth, requirePlatform);
const adb = (req, fn) => withSessionContext('platform', req.subject.subjectId, async (c) => { await M.ready(c); return fn(c); });
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
const PAGE = 50;
// สมาชิกที่นับในสถิติ: ไม่รวมข้อมูลตัวอย่าง พันธมิตรจังหวัด และบัญชีที่ปิดทั้งหมด
const COUNTED = `status = 'active' AND NOT demo AND NOT is_agent AND (open_accounts > 0 OR accounts = 0)`;

admin.get('/members/stats', route((req) => adb(req, async (c) => {
  const t = (await c.query(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE member_type = 'individual')::int AS individuals, count(*) FILTER (WHERE member_type = 'organization')::int AS organizations,
            count(*) FILTER (WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok')::int AS new_month,
            count(*) FILTER (WHERE verification = 'verified')::int AS verified, count(*) FILTER (WHERE accounts > 1)::int AS multi_account, count(*) FILTER (WHERE region_code IS NULL)::int AS no_province, count(*) FILTER (WHERE accounts = 0)::int AS not_activated
       FROM membership.v_member WHERE ${COUNTED}`,
  )).rows[0];
  const missing = (await c.query(
    `SELECT count(*)::int AS n FROM (SELECT 'farmer' AS t, farmer_id AS id FROM identity.farmer UNION ALL SELECT 'organization', org_id FROM identity.organization) s
      WHERE NOT EXISTS (SELECT 1 FROM membership.member_account a WHERE a.subject_type = s.t AND a.subject_id = s.id AND a.relation = 'self' AND (a.ended_at IS NULL OR a.ended_by = 'account_delete'))`,
  )).rows[0].n;
  const consent = (await c.query(
    `SELECT p.purpose, p.title_th, count(v.member_id) FILTER (WHERE x.granted AND x.version = p.version)::int AS granted, count(v.member_id) FILTER (WHERE x.version IS NULL)::int AS unanswered
       FROM membership.consent_purpose p LEFT JOIN membership.v_member v ON v.status = 'active' AND NOT v.demo AND NOT v.is_agent AND (v.open_accounts > 0 OR v.accounts = 0)
       LEFT JOIN LATERAL (SELECT granted, version FROM membership.consent k WHERE k.member_id = v.member_id AND k.purpose = p.purpose ORDER BY k.consent_id DESC LIMIT 1) x ON true
      GROUP BY p.purpose ORDER BY p.sort`,
  )).rows;
  return { ...t, missing, consents: consent };
})));

admin.get('/members', route((req) => adb(req, async (c) => {
  const where = [`status = 'active'`]; const args = []; const add = (sql, v) => { args.push(v); where.push(sql.replace(/\?/g, `$${args.length}`)); };
  const region = PV.str(req.query.region); const type = PV.str(req.query.type); const ver = PV.str(req.query.verification); const q = PV.str(req.query.q).slice(0, 80);
  if (region === 'none') where.push('region_code IS NULL'); else if (region) add('region_code = ?', region);
  if (['individual', 'organization'].includes(type)) add('member_type = ?', type);
  if (['verified', 'contact', 'none'].includes(ver)) add('verification = ?', ver);
  if (req.query.demo !== '1') where.push('NOT demo');
  if (q) {
    const digits = q.replace(/\D/g, '');
    // เลขเดิมที่ถูกรวมแล้วค้นเจอเลขปัจจุบัน · ชื่อบัญชีที่เชื่อมไว้ก็ค้นได้
    if (/^AGL/i.test(q) || /^[\d\s-]{4,}$/.test(q)) add(`(replace(member_code, '-', '') LIKE ? OR EXISTS (SELECT 1 FROM membership.member o WHERE o.merged_into = v.member_id AND replace(o.member_code, '-', '') LIKE ?))`, `AGL${digits}%`);
    else {
      add(`(display_name ILIKE ? OR EXISTS (SELECT 1 FROM membership.member_account a LEFT JOIN identity.farmer f ON a.subject_type = 'farmer' AND f.farmer_id = a.subject_id
             LEFT JOIN identity.organization o ON a.subject_type = 'organization' AND o.org_id = a.subject_id WHERE a.member_id = v.member_id AND a.relation = 'self' AND a.ended_at IS NULL AND COALESCE(f.full_name, o.org_name) ILIKE ?))`,
      `%${q.replace(/[%_\\]/g, '\\$&')}%`);
    }
  }
  if (['legacy', 'web', 'main_web', 'provincial_web', 'referral', 'staff'].includes(req.query.source)) add('source = ?', req.query.source);
  if (req.query.activated === '0') where.push('accounts = 0');
  const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), 10000);
  const rows = (await c.query(
    `SELECT member_id, member_code, member_type, display_name, region_code, province_name_th, verification, accounts, managed, org_types, has_farmer, demo, source, created_at, count(*) OVER ()::int AS n
       FROM membership.v_member v WHERE ${where.join(' AND ')} ORDER BY created_at DESC, member_id LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, args,
  )).rows;
  await logAccess(c, 'read', 'membership.member', null);
  return { page, page_size: PAGE, total: rows.length ? rows[0].n : 0, members: rows.map(({ n: _n, org_types: ot, has_farmer: hf, ...r }) => ({ ...r, kinds_th: [...(hf ? ['เกษตรกร'] : []), ...(ot || []).map(M.orgTh)] })) };
})));

/** สมัครจากไหน ใครชวน ใครช่วยสมัคร */
async function registration(c, id) {
  if (!(await c.query(`SELECT to_regclass('membership.registration') IS NOT NULL AS ok`)).rows[0].ok) return null;
  return (await c.query(
    `SELECT r.channel, r.created_at, p.province_name_th AS page_province, i.code, i.label, CASE WHEN i.invite_id IS NOT NULL THEN COALESCE(a.org_name, 'AgroLink ส่วนกลาง') END AS agent_name, s.full_name AS assisted_by
       FROM membership.registration r LEFT JOIN registry.province p ON p.iso_code = r.page_province LEFT JOIN provincial.invite i ON i.invite_id = r.invite_id LEFT JOIN identity.organization a ON a.org_id = i.agent_org_id
       LEFT JOIN identity.organization_member s ON r.assisted_by = 'staff:' || s.member_id WHERE r.member_id = $1`, [id],
  )).rows[0] || null;
}
admin.get('/members/:id', route((req) => adb(req, async (c) => {
  if (!UUID_RE.test(req.params.id)) fail(404, 'member_not_found');
  const m = (await c.query('SELECT * FROM membership.v_member WHERE member_id = $1', [req.params.id])).rows[0]; if (!m) fail(404, 'member_not_found');
  await logAccess(c, 'read', 'membership.member', m.member_id);
  return { member: m, accounts: await M.links(c, m.member_id), managers: await M.managers(c, m.member_id), consents: await M.consents(c, m.member_id), events: await M.events(c, m.member_id), ...(await services(c, m)), registration: await registration(c, m.member_id),
    previous_codes: (await c.query('SELECT member_code FROM membership.member WHERE merged_into = $1 ORDER BY created_at', [m.member_id])).rows.map((x) => x.member_code) };
})));
admin.post('/member-links/:id/end', route((req) => adb(req, (c) => txn(c, async () => {
  if (!UUID_RE.test(req.params.id)) fail(404, 'link_not_found');
  const reason = PV.str(req.body && req.body.reason); if (reason.length < 5 || reason.length > 500) fail(400, 'invalid_input', { field: 'reason' });
  const r = await M.unlink(c, req.params.id, by(req), reason); await logAccess(c, 'write', 'membership.member_account', req.params.id); return r;
}))));

module.exports = { member, admin };
