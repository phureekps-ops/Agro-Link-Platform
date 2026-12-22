const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganizationOrStaff, requirePlatform } = require('../middleware/auth');
const PV = require('../lib/provincial');
const AC = require('../lib/provincialAccess');
const F = require('../lib/memberFollowup');

/**
 * ระบบสมาชิกระดับประเทศ ช่วง 3 — ส่งต่อและติดตามสมาชิกใหม่ (db/grant_national_member_m3.sql · lib/memberFollowup.js)
 *
 * พันธมิตรจังหวัด · mount ที่ /agent (เจ้าของ/ผู้จัดการเห็นทุกราย มอบหมายได้ · ฝ่ายขายเห็นรายของตนและรายที่ยังไม่มีผู้รับผิดชอบ · ผู้ดูอย่างเดียวอ่านได้ ไม่เห็นเบอร์)
 *   GET  /agent/followups/summary                    จำนวนยังไม่ติดต่อ/ถึงกำหนด รวมทุกจังหวัดในเขต
 *   GET  /agent/followups?province=&stage=&owner=me|none|<id>&q=&page=
 *   GET  /agent/followups/:id                        รายละเอียด + บันทึกการติดต่อของตัวแทนนี้
 *   POST /agent/followups/:id/claim                  รับเรื่องเอง
 *   POST /agent/followups/:id/assign   { staff_id }  มอบหมาย (null = ยกเลิก)
 *   POST /agent/followups/:id/phone                  เปิดดูเบอร์ (บันทึกทุกครั้ง)
 *   POST /agent/followups/:id/contacts { kind, note, happened_at?, next_action?, next_action_at?, introduced? }
 *   POST /agent/followups/:id/close    { closed, reason }
 *   อีเมลรับแจ้งสมาชิกใหม่ใช้ /organization/notify-email เดิม (เจ้าของบัญชี)
 *
 * ส่วนกลาง · mount ที่ /admin
 *   GET  /admin/member-queue?reason=&stage=&owner=me|none&region=&q=&page= · /admin/member-queue/summary · และเส้นทาง :id เดียวกับข้างบน
 */
const txn = async (c, fn) => { await c.query('BEGIN'); try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } };
const send = (fn) => AC.route(fn);
const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

/** เส้นทางรายสมาชิกที่สองฝั่งใช้ร่วมกัน · open(req, fn(c, ctx, org)) */
function itemRoutes(router, base, open) {
  const write = (path, fn) => router.post(`${base}/:id${path}`, send((req) => open(req, (c, ctx, org) => txn(c, async () => {
    const out = await fn(c, ctx, req, org); await logAccess(c, 'write', 'membership.follow_up', req.params.id); return out || F.detail(c, ctx, req.params.id);
  }))));
  write('/claim', (c, ctx, req) => F.claim(c, ctx, req.params.id));
  write('/phone', (c, ctx, req) => F.phone(c, ctx, req.params.id));
  write('/contacts', (c, ctx, req) => F.contact(c, ctx, req.params.id, req.body || {}));
  write('/close', (c, ctx, req) => F.close(c, ctx, req.params.id, req.body || {}));
  router.get(`${base}/:id`, send((req) => open(req, async (c, ctx) => { const d = await F.detail(c, ctx, req.params.id); await logAccess(c, 'read', 'membership.follow_up', req.params.id); return d; })));
  return write;
}

/* ---------------------------------------------------------------- พันธมิตรจังหวัด */
const agent = express.Router();
agent.use('/followups', requireAuth, requireOrganizationOrStaff, noStore);
/** @param province รหัสจังหวัด · ว่าง = ทุกจังหวัดในเขตที่ใช้งานอยู่ */
function ctxOf(org, territories) {
  const { me } = org;
  return { office: org.org_id, orgId: org.org_id, isos: territories.map((t) => t.iso_code), staffId: me.member_id, actor: me.label, name: me.name || org.org_name,
    all: me.perms.includes('lead_view') || me.perms.includes('lead_all'), work: me.perms.includes('lead_own') || me.perms.includes('lead_all'), assign: me.perms.includes('lead_all') };
}
const openAgent = (req, fn) => AC.db(req, async (c) => {
  const org = await AC.agent(c, req, 'view'); await F.ready(c);
  return fn(c, ctxOf(org, (await PV.territories(c, org.org_id)).filter((t) => PV.LIVE.includes(t.status))), org);
});
/** พนักงานที่รับมอบหมายได้ */
const staffList = async (c, orgId) => (await c.query(
  `SELECT m.member_id, m.full_name FROM identity.organization_member m WHERE m.org_id = $1 AND m.status = 'Active' AND m.auth_subject_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM identity.subject_role sr WHERE sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code IN ('agent.manager', 'agent.sales')) ORDER BY m.full_name`, [orgId])).rows;

agent.get('/followups/summary', send((req) => openAgent(req, (c, ctx) => F.summary(c, ctx))));
agent.get('/followups', send((req) => AC.db(req, async (c) => {
  const { org, t } = await AC.scope(c, req, 'view'); await F.ready(c); const ctx = ctxOf(org, [t]);
  const d = await F.list(c, ctx, req.query); await logAccess(c, 'read', 'membership.follow_up', null);
  return { ...d, staff: ctx.all ? await staffList(c, org.org_id) : [], can_assign: ctx.assign, can_claim: ctx.work && Boolean(ctx.staffId) };
})));
const agentWrite = itemRoutes(agent, '/followups', openAgent);
agentWrite('/assign', async (c, ctx, req, org) => {
  const id = req.body && req.body.staff_id; let staff = null;
  if (id) { staff = (await staffList(c, org.org_id)).find((s) => s.member_id === id); if (!staff) AC.fail(400, 'invalid_input', { field: 'staff_id' }); }
  await F.assign(c, ctx, req.params.id, staff);
});

/* ---------------------------------------------------------------- ส่วนกลาง */
const admin = express.Router();
admin.use('/member-queue', requireAuth, requirePlatform, noStore);
const openAdmin = (req, fn) => withSessionContext('platform', req.subject.subjectId, async (c) => {
  await F.ready(c); return fn(c, { office: 'hq', orgId: null, actor: `admin:${req.subject.adminId || 'platform'}`, name: (req.admin && req.admin.displayName) || 'ส่วนกลาง', all: true, work: true, assign: false });
});
admin.get('/member-queue/summary', send((req) => openAdmin(req, (c, ctx) => F.summary(c, ctx))));
admin.get('/member-queue', send((req) => openAdmin(req, async (c, ctx) => { const d = await F.list(c, ctx, req.query); await logAccess(c, 'read', 'membership.follow_up', null); return d; })));
itemRoutes(admin, '/member-queue', openAdmin);

module.exports = { agent, admin };
