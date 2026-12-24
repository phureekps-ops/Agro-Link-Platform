const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganizationOrStaff, requirePlatform } = require('../middleware/auth');
const PV = require('../lib/provincial');
const AC = require('../lib/provincialAccess');
const F = require('../lib/memberFollowup');
const T = require('../lib/memberTraining');
const MD = require('../lib/memberDashboard');
const CEO = require('../lib/provincialCeo');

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
 *   GET  /admin/member-dashboard?region=            หน้ารวมสมาชิกทั้งประเทศหรือรายจังหวัด (พันธมิตร: /agent/member-dashboard?province=)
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
  // ช่วง 4: สมาชิกบอกเจ้าหน้าที่ว่าอยากอบรมหรือใช้งานเองได้
  write('/training-need', async (c, ctx, req) => { await T.ready(c); await F.one(c, ctx, req.params.id, { work: true }); await T.setNeed(c, req.params.id, (req.body || {}).need === undefined ? '' : req.body.need, ctx.actor); });
  router.get(`${base}/:id`, send((req) => open(req, async (c, ctx) => { const d = await F.detail(c, ctx, req.params.id); await logAccess(c, 'read', 'membership.follow_up', req.params.id); return d; })));
  return write;
}

/**
 * รอบอบรม (ช่วง 4 · db/grant_national_member_m4.sql · lib/memberTraining.js) · /agent/trainings และ /admin/trainings
 *   GET  ?when=upcoming|past&page=   · GET /:id รายชื่อ ลิงก์/QR ลงทะเบียน และ QR เช็กชื่อ
 *   POST / { title, topics, mode, venue|online_url, trainer?, detail?, starts_at, ends_at, capacity? } · PUT /:id · POST /:id/cancel { reason }
 *   POST /:id/entries { member_id | member_code } · POST /:id/entries/:memberId { attended } | { result, note } | { removed: true }
 */
function trainingRoutes(router, base, open, regionOf) {
  const save = (method, path, fn, code) => router[method](`${base}${path}`, AC.route((req) => open(req, (c, ctx) => txn(c, async () => {
    await T.ready(c); const id = (await fn(c, ctx, req)) || req.params.id; await logAccess(c, 'write', 'membership.training', id); return T.detail(c, ctx, id);
  })), code));
  router.get(base, send((req) => open(req, async (c, ctx) => { await T.ready(c); return T.list(c, ctx, req.query); })));
  save('post', '', async (c, ctx, req) => T.create(c, ctx, req.body || {}, await regionOf(c, ctx, req)), 201);
  save('put', '/:id', (c, ctx, req) => T.update(c, ctx, req.params.id, req.body || {}));
  save('post', '/:id/cancel', (c, ctx, req) => T.cancel(c, ctx, req.params.id, (req.body || {}).reason));
  save('post', '/:id/entries', (c, ctx, req) => T.addByStaff(c, ctx, req.params.id, req.body || {}));
  save('post', '/:id/entries/:memberId', (c, ctx, req) => T.mark(c, ctx, req.params.id, req.params.memberId, req.body || {}));
  router.get(`${base}/:id`, send((req) => open(req, async (c, ctx) => { await T.ready(c); const d = await T.detail(c, ctx, req.params.id); await logAccess(c, 'read', 'membership.training', req.params.id); return d; })));
}

/* ---------------------------------------------------------------- พันธมิตรจังหวัด */
const agent = express.Router();
agent.use(['/followups', '/trainings'], requireAuth, requireOrganizationOrStaff, noStore);
/** @param province รหัสจังหวัด · ว่าง = ทุกจังหวัดในเขตที่ใช้งานอยู่ */
function ctxOf(org, territories) {
  const { me } = org;
  return { office: org.org_id, orgId: org.org_id, isos: territories.map((t) => t.iso_code), staffId: me.member_id, actor: me.label, name: me.name || org.org_name,
    all: me.perms.includes('lead_view') || me.perms.includes('lead_all'), work: me.perms.includes('lead_own') || me.perms.includes('lead_all'), assign: me.perms.includes('lead_all') };
}
const openAgent = (req, fn) => AC.db(req, async (c) => {
  const org = await AC.agent(c, req, 'view'); await F.ready(c);
  return fn(c, await F.withTraining(c, ctxOf(org, (await PV.territories(c, org.org_id)).filter((t) => PV.LIVE.includes(t.status)))), org);
});
/** พนักงานที่รับมอบหมายได้ */
const staffList = async (c, orgId) => (await c.query(
  `SELECT m.member_id, m.full_name FROM identity.organization_member m WHERE m.org_id = $1 AND m.status = 'Active' AND m.auth_subject_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM identity.subject_role sr WHERE sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code IN ('agent.manager', 'agent.sales')) ORDER BY m.full_name`, [orgId])).rows;

agent.get('/followups/summary', send((req) => openAgent(req, (c, ctx) => F.summary(c, ctx))));
agent.get('/followups', send((req) => AC.db(req, async (c) => {
  const { org, t } = await AC.scope(c, req, 'view'); await F.ready(c); const ctx = await F.withTraining(c, ctxOf(org, [t]));
  const d = await F.list(c, ctx, req.query); await logAccess(c, 'read', 'membership.follow_up', null);
  return { ...d, staff: ctx.all ? await staffList(c, org.org_id) : [], can_assign: ctx.assign, can_claim: ctx.work && Boolean(ctx.staffId) };
})));
const agentWrite = itemRoutes(agent, '/followups', openAgent);
agentWrite('/assign', async (c, ctx, req, org) => {
  const id = req.body && req.body.staff_id; let staff = null;
  if (id) { staff = (await staffList(c, org.org_id)).find((s) => s.member_id === id); if (!staff) AC.fail(400, 'invalid_input', { field: 'staff_id' }); }
  await F.assign(c, ctx, req.params.id, staff);
});

/** หน้ารวมสมาชิกของจังหวัด (ช่วง 6 · lib/memberDashboard.js) — จำนวนรวม ไม่มีข้อมูลรายบุคคล */
const dashboard = async (c, isos, ceo = null) => (await MD.compute(c, isos, ceo)) || AC.fail(503, 'membership_not_ready');
agent.get('/member-dashboard', requireAuth, requireOrganizationOrStaff, noStore, send((req) => AC.db(req, async (c) => {
  const { t } = await AC.scope(c, req, 'view'); const d = await dashboard(c, [t.iso_code], CEO.filterOf(t)); await logAccess(c, 'read', 'membership.dashboard', t.territory_id); return d;
})));
/** จังหวัดที่เลือก (รอบอบรมและความต้องการดูทีละจังหวัด) · ไม่ส่งมา = ทุกจังหวัดในเขต (เปิดรายละเอียดรายรอบ) */
const openProvince = (req, fn) => openAgent(req, async (c, ctx, org) => {
  const code = PV.str(req.query.province || (req.body && req.body.province)); if (!code) return fn(c, ctx, org);
  const p = await PV.province(c, code); if (!p || !ctx.isos.includes(p.iso_code)) AC.fail(404, 'province_not_assigned'); return fn(c, { ...ctx, isos: [p.iso_code] }, org);
});
agent.get('/trainings/demand', send((req) => openProvince(req, async (c, ctx) => { await T.ready(c); return F.demand(c, ctx); })));
agent.get('/trainings/academy', send((req) => openAgent(req, async (c, ctx, org) => {
  await T.ready(c); if (!org.me.perms.includes('team')) AC.fail(403, 'agent_permission_denied', { perm: 'team' });
  return { academy: (await c.query('SELECT subject_id, done, passed FROM membership.academy_status($1)', [org.org_id])).rows };
})));
trainingRoutes(agent, '/trainings', openProvince, (c, ctx) => { if (ctx.isos.length !== 1) AC.fail(400, 'invalid_input', { field: 'province' }); return ctx.isos[0]; });

/* ---------------------------------------------------------------- ส่วนกลาง */
const admin = express.Router();
admin.use(['/member-queue', '/trainings'], requireAuth, requirePlatform, noStore);
const openAdmin = (req, fn) => withSessionContext('platform', req.subject.subjectId, async (c) => {
  await F.ready(c); return fn(c, await F.withTraining(c, { office: 'hq', orgId: null, actor: `admin:${req.subject.adminId || 'platform'}`, name: (req.admin && req.admin.displayName) || 'ส่วนกลาง', all: true, work: true, assign: false }));
});
admin.get('/member-queue/summary', send((req) => openAdmin(req, (c, ctx) => F.summary(c, ctx))));
admin.get('/member-queue', send((req) => openAdmin(req, async (c, ctx) => { const d = await F.list(c, ctx, req.query); await logAccess(c, 'read', 'membership.follow_up', null); return d; })));
itemRoutes(admin, '/member-queue', openAdmin);
admin.get('/member-dashboard', requireAuth, requirePlatform, noStore, send((req) => openAdmin(req, async (c) => {
  const r = PV.str(req.query.region) || null; if (r && !(await PV.provinceByIso(c, r))) AC.fail(400, 'invalid_input', { field: 'region' }); return dashboard(c, r ? [r] : null);
})));
trainingRoutes(admin, '/trainings', openAdmin, async (c, ctx, req) => { const r = PV.str(req.body && req.body.region) || null; if (r && !(await PV.provinceByIso(c, r))) AC.fail(400, 'invalid_input', { field: 'region' }); return r; });

module.exports = { agent, admin };
