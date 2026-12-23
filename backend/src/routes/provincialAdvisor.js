const express = require('express');
const jwt = require('jsonwebtoken');

const { withSessionContext, withServiceRole, logAccess } = require('../db/pool');
const { requireAuth, requireOrganizationOrStaff, requirePlatform } = require('../middleware/auth');
const AC = require('../lib/provincialAccess');
const AV = require('../lib/provincialAdvisor');
const M = require('../lib/nationalMember');
const PP = require('../lib/promptpay');
const PV = require('../lib/provincial');

/**
 * ที่ปรึกษาธุรกิจจังหวัด (db/grant_provincial_advisor_ad1.sql · lib/provincialAdvisor.js)
 *
 * CEO จังหวัด · mount ที่ /agent
 *   GET  /agent/advisors                     รายชื่อ เพดาน ยอดเงิน และประมาณการ (สิทธิ์ advisor_view)
 *   POST /agent/advisors                     { province, name, kind: paid|honorary, percent?, note? } → รหัสเชิญ (แสดงครั้งเดียว) · เฉพาะเจ้าของบัญชี
 *   GET  /agent/advisors/:id                 สมาชิกที่แนะนำ ใบแจ้งยอด อัตรา ประวัติ
 *   POST /agent/advisors/:id/code            ออกรหัสเชิญใหม่ · /rate { percent } · /status { status, reason } · /renew · เฉพาะเจ้าของบัญชี
 *   POST /agent/advisors/:id/identity        ยืนยันว่าตรวจบัตรหรือหนังสือรับรองแล้ว · /pay { paid_on, bank_ref, withheld?, amount? } (สิทธิ์ advisor_pay)
 * ที่ปรึกษา (บัญชีสมาชิก) · mount ที่ /membership/advisor
 *   GET  /membership/advisor/invite/:code    ข้อเสนอและเงื่อนไข (ไม่ต้องเข้าสู่ระบบ)
 *   GET  /membership/advisor[?brief=1]       ตำแหน่งของฉัน · POST /accept { code, ack, terms_version, official }
 *   POST /membership/advisor/:id/rate        { rate_id } รับทราบอัตราใหม่ · /resign { reason } · GET /:id/qr
 * ส่วนกลาง · mount ที่ /admin
 *   GET  /admin/provincial/advisors · /admin/provincial/advisors/:id · POST /admin/provincial/advisors/:id/status { status, reason }
 *   GET|POST /admin/provincial/advisor-cap   { cap_percent, effective_from: YYYY-MM, note? } เริ่มได้ตั้งแต่เดือนหน้า
 */
const { route, db, agent, scope, fail } = AC;
async function txn(c, fn) { await c.query('BEGIN'); try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } }
const ALIVE = "SELECT 1 FROM provincial.territory WHERE agent_org_id = $1 AND status IN ('pilot', 'active') LIMIT 1";

// ---------------------------------------------------------------- CEO จังหวัด
const agentRouter = express.Router();
agentRouter.use('/advisors', requireAuth, requireOrganizationOrStaff);
const detail = async (c, id) => ({ advisor: await AV.one(c, id), referred: await AV.referred(c, id), statements: await AV.statements(c, id),
  rates: (await c.query(`SELECT percent::float AS percent, status, to_char(effective_from, 'YYYY-MM') AS effective_from, created_at, acknowledged_at FROM provincial.advisor_rate WHERE advisor_id = $1 ORDER BY created_at DESC LIMIT 50`, [id])).rows,
  events: (await c.query('SELECT kind, detail, created_at FROM provincial.advisor_event WHERE advisor_id = $1 ORDER BY event_id DESC LIMIT 50', [id])).rows });

agentRouter.get('/advisors', route((req) => db(req, async (c) => {
  const org = await agent(c, req, 'advisor_view'); await AV.ready(c);
  const advisors = await AV.list(c, org.org_id); const est = advisors.some((a) => a.kind === 'paid' && ['active', 'suspended'].includes(a.status)) ? await AV.estimate(c, org.org_id) : new Map();
  await logAccess(c, 'read', 'provincial.advisor', null); const cap = await AV.caps(c);
  return { advisors: advisors.map((a) => ({ ...a, estimate: est.get(a.advisor_id) || { count: 0, amount: 0 } })), cap: { current: cap.current, next: cap.next }, can: { manage: org.me.perms.includes('advisor_manage'), pay: org.me.perms.includes('advisor_pay') } };
})));
agentRouter.post('/advisors', route((req) => db(req, (c) => txn(c, async () => {
  const { org, t } = await scope(c, req, 'advisor_manage'); await AV.ready(c);
  const r = await AV.appoint(c, { orgId: org.org_id, provinceCode: t.province_code, body: req.body || {}, actor: org.me.label });
  await logAccess(c, 'write', 'provincial.advisor', r.advisor.advisor_id); return r;
})), 201));
agentRouter.get('/advisors/:id', route((req) => db(req, async (c) => {
  const org = await agent(c, req, 'advisor_view'); await AV.ready(c); const a = await AV.owned(c, org.org_id, req.params.id);
  await logAccess(c, 'read', 'provincial.advisor', a.advisor_id); return detail(c, a.advisor_id);
})));
const act = (perm, fn) => route((req) => db(req, (c) => txn(c, async () => {
  const org = await agent(c, req, perm); await AV.ready(c); const a = await AV.owned(c, org.org_id, req.params.id, true);
  const out = await fn(c, a, req.body || {}, org.me.label); await logAccess(c, 'write', 'provincial.advisor', a.advisor_id);
  return { ...(out || {}), advisor: await AV.one(c, a.advisor_id) };
})));
agentRouter.post('/advisors/:id/code', act('advisor_manage', (c, a, b, by) => AV.reissue(c, a, by)));
agentRouter.post('/advisors/:id/rate', act('advisor_manage', (c, a, b, by) => AV.proposeRate(c, a, b.percent, by)));
agentRouter.post('/advisors/:id/status', act('advisor_manage', (c, a, b, by) => AV.setStatus(c, a, b.status, b.reason, 'agent', by)));
agentRouter.post('/advisors/:id/renew', act('advisor_manage', async (c, a, b, by) => { if (!(await c.query(ALIVE, [a.agent_org_id])).rowCount) fail(409, 'territory_suspended'); return AV.renew(c, a, by); }));
agentRouter.post('/advisors/:id/identity', act('advisor_pay', (c, a, b, by) => AV.checkIdentity(c, a, by)));
agentRouter.post('/advisors/:id/pay', act('advisor_pay', async (c, a, b, by) => ({ payment: await AV.pay(c, a, b, by) })));

// ---------------------------------------------------------------- ที่ปรึกษา
const memberRouter = express.Router();
memberRouter.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
memberRouter.get('/invite/:code', route((req) => withServiceRole(async (c) => { await AV.ready(c); return AV.offer(c, req.params.code); })));
memberRouter.use(requireAuth);
/** ข้อมูลส่วนแบ่งอยู่คนละองค์กรกับผู้เรียก จึงอ่านด้วยสิทธิ์ของระบบ หลังตรวจว่าเป็นตำแหน่งของสมาชิกคนนี้ */
const self = (fn) => route((req) => withServiceRole((c) => txn(c, async () => {
  const { subjectType: type, subjectId: id } = req.subject;
  if (type === 'organization_member') fail(403, 'owner_only'); if (!['farmer', 'organization', 'member'].includes(type)) fail(403, 'member_subject_required');
  await AV.ready(c); return fn(c, await M.memberOf(c, { type, id }), req, `${type}:${id}`);
})));
memberRouter.get('/', self(async (c, m, req) => ({ member: { name: m.display_name, member_code: m.member_code }, advisors: await AV.forMember(c, m.member_id, req.query.brief !== '1') })));
memberRouter.post('/accept', self(async (c, m, req, by) => ({ advisor_id: await AV.accept(c, m, req.body || {}, by), advisors: await AV.forMember(c, m.member_id, true) })));
memberRouter.post('/:id/rate', self(async (c, m, req, by) => { await AV.acknowledge(c, await AV.mine(c, m.member_id, req.params.id, true), PV.str((req.body || {}).rate_id), by); return { advisors: await AV.forMember(c, m.member_id, true) }; }));
memberRouter.post('/:id/resign', self(async (c, m, req, by) => { await AV.setStatus(c, await AV.mine(c, m.member_id, req.params.id, true), 'ended', PV.str((req.body || {}).reason) || 'ลาออก', 'agent', by); return { advisors: await AV.forMember(c, m.member_id, true) }; }));
memberRouter.get('/:id/qr', self(async (c, m, req) => {
  const a = await AV.mine(c, m.member_id, req.params.id); const text = PV.str(req.query.text); const code = a.invite_id && a.status === 'active' ? (await c.query('SELECT code FROM provincial.invite WHERE invite_id = $1', [a.invite_id])).rows[0].code : null;
  if (!code || text.length > 300 || !/^https?:\/\//.test(text) || !text.endsWith(`ref=${code}`)) fail(400, 'invalid_input', { field: 'text' }); return { svg: PP.svg(text) };
}));

// ---------------------------------------------------------------- ส่วนกลาง
const adminRouter = express.Router();
adminRouter.use(['/provincial/advisors', '/provincial/advisor-cap'], requireAuth, requirePlatform);
const hq = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
adminRouter.get('/provincial/advisors', route((req) => hq(req, async (c) => {
  if (!(await AV.isReady(c))) return { ready: false, advisors: [] };
  await logAccess(c, 'read', 'provincial.advisor', null); return { ready: true, advisors: await AV.list(c, null) };
})));
adminRouter.get('/provincial/advisors/:id', route((req) => hq(req, async (c) => { await AV.ready(c); const a = await AV.owned(c, null, req.params.id); await logAccess(c, 'read', 'provincial.advisor', a.advisor_id); return detail(c, a.advisor_id); })));
adminRouter.post('/provincial/advisors/:id/status', route((req) => hq(req, (c) => txn(c, async () => {
  await AV.ready(c); const a = await AV.owned(c, null, req.params.id, true); await AV.setStatus(c, a, (req.body || {}).status, (req.body || {}).reason, 'hq', by(req));
  await logAccess(c, 'write', 'provincial.advisor', a.advisor_id); return { advisor: await AV.one(c, a.advisor_id) };
}))));
adminRouter.get('/provincial/advisor-cap', route((req) => hq(req, async (c) => ((await AV.isReady(c)) ? { ready: true, ...(await AV.caps(c)) } : { ready: false }))));
adminRouter.post('/provincial/advisor-cap', route((req) => hq(req, (c) => txn(c, async () => {
  await AV.ready(c); const b = req.body || {}; const n = Number(b.cap_percent);
  if (b.cap_percent === '' || b.cap_percent === null || b.cap_percent === undefined || !Number.isFinite(n) || n < 0 || n > 100 || Math.abs(Math.round(n * 100) - n * 100) > 1e-6) fail(400, 'invalid_input', { field: 'cap_percent' });
  const from = PV.str(b.effective_from); if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(from) || `${from}-01` < AV.monthStart(1)) fail(400, 'invalid_input', { field: 'effective_from' }); // เดือนนี้มีรายการแล้ว ไม่ย้อนหลัง
  const note = PV.str(b.note) || null; if (note && note.length > 300) fail(400, 'invalid_input', { field: 'note' });
  await c.query('LOCK TABLE provincial.advisor_cap IN SHARE ROW EXCLUSIVE MODE');
  await c.query('UPDATE provincial.advisor_cap SET active = false WHERE active AND effective_from = $1', [`${from}-01`]);
  await c.query('INSERT INTO provincial.advisor_cap (cap_percent, effective_from, note, created_by) VALUES ($1, $2, $3, $4)', [n, `${from}-01`, note, by(req)]);
  await logAccess(c, 'write', 'provincial.advisor_cap', null); return { ready: true, ...(await AV.caps(c)) };
}))));

module.exports = { agent: agentRouter, member: memberRouter, admin: adminRouter };
