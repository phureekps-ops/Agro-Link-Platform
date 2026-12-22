/**
 * ศูนย์บัญชาการและความปลอดภัยของข้อมูลสมาชิก (ระบบสมาชิกระดับประเทศ ช่วง 8 · grant_national_member_m8.sql)
 *   GET  /admin/national-command                        ภาพรวมทั้งประเทศ + 77 จังหวัด + จังหวัดที่ต้องช่วย
 *   GET  /admin/data-exports · POST { purpose, detail, fields[], regions[] } · POST /preview · POST /:id/cancel · POST /:id/download → .xlsx
 *   POST /admin/data-exports/requests/:id/decision      { approve, note?, days?, max_downloads? } หน้าที่ privacy/owner และต้องไม่ใช่ผู้ขอ
 *   GET  /admin/retention · PUT /admin/retention/:key { keep_days, enabled } · POST /admin/retention/:key/run
 *   GET  /admin/access-review?days=                     ใครเปิดดูข้อมูลส่วนบุคคลมากแค่ไหน
 *   GET/POST /admin/restore-drills                      บันทึกการซ้อมกู้คืน
 *   GET  /admin/acceptance · POST /admin/acceptance/:no { passed, note }
 * พันธมิตร (เจ้าของและผู้จัดการ): /agent/data-exports เหมือนกัน แต่อนุมัติไม่ได้
 * สิทธิ์ของผู้ดูแลแต่ละหน้าที่ตรวจใน middleware (lib/adminDuty.js)
 */
const express = require('express');
const { withSessionContext, withServiceRole, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform, requireOrganizationOrStaff } = require('../middleware/auth');
const A = require('../lib/authn');
const AC = require('../lib/provincialAccess');
const PV = require('../lib/provincial');
const X = require('../lib/dataExport');
const AT = require('../lib/acceptance');
const NC = require('../lib/nationalCommand');
const { fail } = require('../lib/nationalMember');

const send = (fn, code = 200) => async (req, res, next) => {
  try { res.set('Cache-Control', 'no-store'); const v = await fn(req, res); if (!res.headersSent) res.status(code).json(v); } catch (e) { if (e && e.body && Number.isInteger(e.status)) return res.status(e.status).json(e.body); return next(e); }
  return undefined;
};
const txn = async (c, fn) => { await c.query('BEGIN'); try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } };
const file = (res, f) => { res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${f.name}"`, 'X-Row-Count': String(f.rows) }); res.send(f.buf); };
const ipOf = (req) => A.hmacHex('ip', A.clientIp(req));

const admin = express.Router();
const guard = [requireAuth, requirePlatform];
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const meOf = (req) => ({ office: 'hq', orgId: null, isos: null, actor: `admin:${req.subject.adminId || 'platform'}`, name: (req.admin && req.admin.displayName) || 'ผู้ดูแลระบบ (รหัสกลาง)', approver: Boolean(req.admin && ['owner', 'privacy'].some((d) => req.admin.duties.includes(d))) });
const named = (req) => { if (!req.admin) fail(409, 'named_admin_needed'); return meOf(req); };

let cache = null; // หน้ารวมคำนวณหนักเมื่อสมาชิกมาก: เก็บผล 60 วินาที
admin.get('/national-command', guard, send((req) => db(req, async (c) => {
  if (!cache || Date.now() - cache.at > 60e3 || process.env.NODE_ENV === 'test') { const v = await NC.compute(c); if (!v) fail(503, 'membership_not_ready'); cache = { at: Date.now(), v }; }
  await logAccess(c, 'read', 'membership.dashboard', null);
  return { ...cache.v, computed_at: new Date(cache.at) };
})));

/* ---------------- ส่งออกรายชื่อ ---------------- */
const exportRoutes = (router, base, before, open) => {
  router.get(base, before, send((req) => open(req, (c, ctx) => X.list(c, ctx))));
  router.post(`${base}/preview`, before, send((req) => open(req, (c, ctx) => X.preview(c, ctx, req.body || {}))));
  router.post(base, before, send((req) => open(req, (c, ctx) => X.request(c, ctx, req.body || {})), 201));
  router.post(`${base}/:id/cancel`, before, send((req) => open(req, (c, ctx) => txn(c, () => X.cancel(c, ctx, req.params.id)))));
  router.post(`${base}/:id/download`, before, send((req, res) => open(req, async (c, ctx) => {
    const f = await txn(c, () => X.download(c, ctx, req.params.id, ipOf(req))); await logAccess(c, 'read', 'security.data_export', req.params.id); file(res, f);
  })));
};
exportRoutes(admin, '/data-exports', guard, (req, fn) => db(req, (c) => fn(c, meOf(req))));
admin.post('/data-exports/requests/:id/decision', guard, send((req) => db(req, (c) => txn(c, () => { const me = named(req); if (!me.approver) fail(403, 'duty_required'); return X.decide(c, me, req.params.id, req.body || {}); }))));

const agent = express.Router();
exportRoutes(agent, '/data-exports', [requireAuth, requireOrganizationOrStaff], (req, fn) => AC.db(req, async (c) => {
  const org = await AC.agent(c, req, 'export'); const isos = (await PV.territories(c, org.org_id)).filter((t) => PV.LIVE.includes(t.status)).map((t) => t.iso_code);
  return fn(c, { office: org.org_id, orgId: org.org_id, isos, actor: org.me.label, name: org.me.name || org.org_name, approver: false });
}));

/* ---------------- อายุการเก็บบันทึก ---------------- */
const ready = async (c) => { if (!(await c.query(`SELECT to_regclass('security.retention_policy') IS NOT NULL AS ok`)).rows[0].ok) fail(503, 'security_not_ready'); };
admin.get('/retention', guard, send((req) => db(req, async (c) => {
  await ready(c);
  const rows = (await c.query(`SELECT p.key, p.title, p.detail, p.keep_days, p.min_days, p.enabled, p.updated_by, p.updated_at, r.at AS last_run_at, r.deleted::int AS last_deleted,
      (SELECT a.display_name FROM authn.platform_admin a WHERE 'admin:' || a.admin_id = p.updated_by) AS updated_name
    FROM security.retention_policy p LEFT JOIN LATERAL (SELECT * FROM security.retention_run x WHERE x.key = p.key ORDER BY x.run_id DESC LIMIT 1) r ON true ORDER BY p.sort`)).rows;
  for (const p of rows) p.expired = Number((await c.query('SELECT security.retention_apply($1, false) AS n', [p.key])).rows[0].n); // eslint-disable-line no-await-in-loop
  return { policies: rows };
})));
admin.put('/retention/:key', guard, send((req) => db(req, async (c) => {
  await ready(c); const me = named(req); const b = req.body || {}; const days = Number(b.keep_days);
  const p = (await c.query('SELECT * FROM security.retention_policy WHERE key = $1', [req.params.key])).rows[0]; if (!p) fail(404, 'policy_not_found');
  if (!Number.isInteger(days) || days < p.min_days || days > 3650) fail(400, 'invalid_input', { field: 'keep_days', min: p.min_days, max: 3650 }); if (typeof b.enabled !== 'boolean') fail(400, 'invalid_input', { field: 'enabled' });
  await c.query('UPDATE security.retention_policy SET keep_days = $2, enabled = $3, updated_by = $4, updated_at = now() WHERE key = $1', [p.key, days, b.enabled, me.actor]);
  return { ok: true, expired: Number((await c.query('SELECT security.retention_apply($1, false) AS n', [p.key])).rows[0].n) };
})));
admin.post('/retention/:key/run', guard, send((req) => db(req, async (c) => {
  await ready(c); const me = named(req); const p = (await c.query('SELECT enabled FROM security.retention_policy WHERE key = $1', [req.params.key])).rows[0];
  if (!p) fail(404, 'policy_not_found'); if (!p.enabled) fail(409, 'retention_disabled');
  return { ok: true, deleted: Number((await c.query('SELECT security.retention_apply($1, true, $2) AS n', [req.params.key, me.actor])).rows[0].n) };
})));
/** งานประจำวัน: ลบเฉพาะข้อที่ผู้ดูแลเปิดไว้ */
async function sweep(c) {
  if (!(await c.query(`SELECT to_regclass('security.retention_policy') IS NOT NULL AS ok`)).rows[0].ok) return;
  for (const p of (await c.query('SELECT key FROM security.retention_policy WHERE enabled ORDER BY sort')).rows) await c.query('SELECT security.retention_apply($1, true)', [p.key]); // eslint-disable-line no-await-in-loop
}
const start = () => require('../lib/jobs').schedule('data-retention', 24 * 3600e3, () => withServiceRole(sweep), { firstDelayMs: 20 * 60e3 }); // eslint-disable-line global-require

/* ---------------- ใครเปิดดูข้อมูล ---------------- */
const RES_TH = { 'membership.follow_up': 'คิวติดตามสมาชิก', 'membership.member': 'ข้อมูลสมาชิก', 'membership.training': 'รายชื่อผู้อบรม', 'identity.farmer': 'ข้อมูลเกษตรกร', 'provincial.members': 'องค์กรในจังหวัด', 'provincial.lead': 'ผู้มุ่งหวัง', 'storage.file_object': 'ไฟล์แนบ', 'security.data_export': 'ดาวน์โหลดรายชื่อ' };
admin.get('/access-review', guard, send((req) => db(req, async (c) => {
  await ready(c); const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const rows = (await c.query(`SELECT s.*, s.reads::int AS reads, COALESCE(o.org_name, m.full_name || ' (' || mo.org_name || ')') AS name, o.org_type FROM security.access_summary($1) s
      LEFT JOIN identity.organization o ON s.subject_type = 'organization' AND o.org_id = s.subject_id LEFT JOIN identity.organization_member m ON s.subject_type = 'organization_member' AND m.member_id = s.subject_id LEFT JOIN identity.organization mo ON mo.org_id = m.org_id
     WHERE s.subject_type NOT IN ('platform', 'farmer')`, [days])).rows;
  const admins = (await c.query(`SELECT COALESCE(a.display_name, 'รหัสกลาง') AS name, count(*)::int AS reads, max(l.at) AS last_at, count(DISTINCT split_part(l.path, '/', 3))::int AS areas FROM authn.admin_action_log l LEFT JOIN authn.platform_admin a ON a.admin_id = l.admin_id
     WHERE l.method = 'GET' AND l.at >= now() - make_interval(days => $1) GROUP BY 1 ORDER BY 2 DESC LIMIT 50`, [days])).rows;
  const phones = (await c.query(`SELECT COALESCE(o.org_name, 'ส่วนกลาง') AS office, k.actor_name AS name, count(*)::int AS n, max(k.created_at) AS last_at FROM membership.contact k LEFT JOIN identity.organization o ON o.org_id::text = k.office WHERE k.kind = 'phone_viewed' AND k.created_at >= now() - make_interval(days => $1) GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 50`, [days])).rows;
  return { days, orgs: rows.map((r) => ({ name: r.name || 'บัญชีที่ลบแล้ว', partner: r.org_type === 'ProvincialAgent' || r.subject_type === 'organization_member', what: RES_TH[r.resource_type] || r.resource_type, reads: r.reads, last_at: r.last_at })), admins, phones };
})));

/* ---------------- ซ้อมกู้คืน และตรวจรับ ---------------- */
admin.get('/restore-drills', guard, send((req) => db(req, async (c) => { await ready(c); return { drills: (await c.query(`SELECT drill_id, drilled_on::text, restored_to, minutes, passed, note, recorded_name, created_at FROM security.restore_drill ORDER BY drilled_on DESC, created_at DESC LIMIT 50`)).rows }; })));
admin.post('/restore-drills', guard, send((req) => db(req, async (c) => {
  await ready(c); const me = named(req); const b = req.body || {}; const on = PV.str(b.drilled_on); const to = new Date(b.restored_to); const min = Number(b.minutes); const note = PV.str(b.note);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || Number.isNaN(Date.parse(on)) || on > new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)) fail(400, 'invalid_input', { field: 'drilled_on' });
  if (Number.isNaN(to.getTime()) || to > new Date()) fail(400, 'invalid_input', { field: 'restored_to' }); if (!Number.isInteger(min) || min < 1 || min > 10080) fail(400, 'invalid_input', { field: 'minutes' });
  if (typeof b.passed !== 'boolean') fail(400, 'invalid_input', { field: 'passed' }); if (note.length > 500 || (!b.passed && note.length < 3)) fail(400, 'invalid_input', { field: 'note' });
  await c.query('INSERT INTO security.restore_drill (drilled_on, restored_to, minutes, passed, note, recorded_by, recorded_name) VALUES ($1, $2, $3, $4, $5, $6, $7)', [on, to.toISOString(), min, b.passed, note || null, me.actor, me.name]); return { ok: true };
}), 201));
admin.get('/acceptance', guard, send((req) => db(req, async (c) => { await ready(c); return AT.list(c); })));
admin.post('/acceptance/:no', guard, send((req) => db(req, async (c) => { await ready(c); return AT.sign(c, named(req), req.params.no, req.body || {}); }), 201));

module.exports = { admin, agent, start, sweep };
