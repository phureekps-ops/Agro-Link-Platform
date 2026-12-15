const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const PV = require('../lib/provincial');
const PP = require('../lib/promptpay');
const PS = require('../lib/provincialShare');

/**
 * พอร์ทัลตัวแทน AgroLink ประจำจังหวัด ระยะ 1 (db/grant_provincial_agent_p1.sql) · mount ที่ /agent
 *   ผู้ใช้ = องค์กรประเภท ProvincialAgent ที่ผ่าน KYB + บทบาท ProvincialAgent อนุมัติแล้ว
 *   เห็นเฉพาะจังหวัดในเขตของตน (สถานะนำร่อง/ใช้งาน) · รายชื่อองค์กร + ยอดรวม (ไม่มีข้อมูลส่วนบุคคลเกษตรกร)
 *
 *   GET  /agent/me                                   องค์กร + เขตทั้งหมด (รวมที่ระงับ)
 *   GET  /agent/overview?province=KHON_KAEN          ตัวเลขรวมของจังหวัด + ผู้สมัครผ่านลิงก์ของตน
 *   GET  /agent/members?province=&type=&q=&kyb=      องค์กรในจังหวัด (ชื่อ ประเภท สถานะ KYB วันสมัคร มาจากลิงก์ของตนหรือไม่)
 *   GET  /agent/coop-prospects?province=             สหกรณ์ในทะเบียนทางการที่ยังไม่เข้าระบบ (เป้าหมายชวนเข้าระบบ)
 *   GET  /agent/invites?province=                    ลิงก์ชวนสมัคร + จำนวนผู้สมัคร · POST { province, label } · POST /agent/invites/:id/active { active }
 *   POST /agent/qr { text }                          QR (svg) ของลิงก์ชวน — ข้อความต้องมีรหัสลิงก์ของตน
 *   GET  /agent/page?province= · PUT /agent/page { province, ...เนื้อหา } · POST /agent/page/submit { province }
 * ระยะ 2 (db/grant_provincial_agent_p2.sql)
 *   GET  /agent/revenue                              อัตราส่วนแบ่งปัจจุบัน + ใบแจ้งยอดที่อนุมัติแล้ว + ประมาณการเดือนนี้ (รวมตามประเภทรายได้)
 *   GET  /agent/revenue/statements/:id               ใบแจ้งยอด (รวมตามประเภทรายได้ — ไม่มีชื่อผู้จ่ายรายตัว)
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const route = (fn) => async (req, res, next) => {
  try { res.json(await fn(req)); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
};

/** องค์กรตัวแทนที่ผ่าน KYB + บทบาทอนุมัติแล้ว (รหัส 403 เดียวกับพอร์ทัลอื่น ให้หน้าเว็บแสดงสถานะรออนุมัติ) */
async function agent(c, req) {
  const org = (await c.query('SELECT org_id, org_name, org_type, kyb_status FROM identity.organization WHERE org_id = $1', [req.subject.subjectId])).rows[0];
  if (!org) fail(403, 'agent_subject_required');
  if (org.kyb_status !== 'Verified') fail(403, 'kyb_not_verified', { kyb_status: org.kyb_status, org_name: org.org_name });
  const role = (await c.query(`SELECT status FROM identity.organization_role WHERE org_id = $1 AND role_type = 'ProvincialAgent'`, [org.org_id])).rows[0];
  if (!role || role.status !== 'Verified') fail(403, 'role_not_verified', { role_type: 'ProvincialAgent', role_status: role ? role.status : null, org_name: org.org_name });
  return org;
}
/** จังหวัดที่ขอ ต้องอยู่ในเขตที่ทำงานได้ (404 ไม่ใช่ 403 — 403 ทำให้พอร์ทัลออกจากระบบ) */
async function scope(c, req) {
  const org = await agent(c, req);
  const code = PV.str(req.query.province || (req.body && req.body.province));
  const t = (await PV.territories(c, org.org_id)).find((x) => x.province_code === code);
  if (!t) fail(404, 'province_not_assigned');
  if (!PV.LIVE.includes(t.status)) fail(409, 'territory_suspended');
  return { org, t };
}

router.get('/me', route((req) => db(req, async (c) => {
  const org = await agent(c, req);
  const ts = await PV.territories(c, org.org_id);
  return { org: { org_id: org.org_id, org_name: org.org_name }, territories: ts.map((t) => ({ ...t, status_th: PV.STATUS_TH[t.status] })) };
})));

router.get('/overview', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req);
  const s = await PV.stats(c, t);
  const ref = (await c.query(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE subject_type = 'farmer')::int AS farmers,
            count(*) FILTER (WHERE subject_type = 'organization')::int AS organizations,
            count(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS new_30d
       FROM provincial.referral WHERE agent_org_id = $1 AND province_code = $2`, [org.org_id, t.province_code],
  )).rows[0];
  const page = (await c.query('SELECT status, published_at FROM provincial.page WHERE province_code = $1', [t.province_code])).rows[0] || null;
  await logAccess(c, 'read', 'provincial.overview', t.territory_id);
  return { territory: t, stats: s, referrals: ref, page };
})));

router.get('/members', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req);
  const params = [t.iso_code, org.org_id];
  const where = [`o.region_code = $1`, `o.org_type <> 'ProvincialAgent'`];
  const type = PV.str(req.query.type);
  if (type) { params.push(type); where.push(`o.org_type = $${params.length}`); }
  const kyb = PV.str(req.query.kyb);
  if (['Verified', 'Pending', 'Rejected'].includes(kyb)) { params.push(kyb); where.push(`o.kyb_status = $${params.length}`); }
  const q = PV.str(req.query.q).slice(0, 80);
  if (q) { params.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`o.org_name ILIKE $${params.length}`); }
  const rows = (await c.query(
    `SELECT o.org_id, o.org_name, o.org_type, o.kyb_status, o.district_code, o.created_at,
            EXISTS (SELECT 1 FROM provincial.referral r WHERE r.subject_type = 'organization' AND r.subject_id = o.org_id AND r.agent_org_id = $2) AS via_my_invite
       FROM identity.organization o WHERE ${where.join(' AND ')} ORDER BY o.created_at DESC LIMIT 300`, params,
  )).rows.map((r) => ({ ...r, org_type_th: PV.ORG_TYPE_TH[r.org_type] || r.org_type }));
  await logAccess(c, 'read', 'provincial.members', t.territory_id);
  return { province: t, members: rows, limit: 300 };
})));

router.get('/coop-prospects', route((req) => db(req, async (c) => {
  const { t } = await scope(c, req);
  const rows = (await c.query(
    `SELECT directory_id, coop_name, coop_type, district, member_count, established_year FROM registry.coop_directory
      WHERE province_code = $1 AND status = 'active' AND org_id IS NULL ORDER BY member_count DESC NULLS LAST, coop_name LIMIT 300`, [t.province_code],
  )).rows;
  return { province: t, prospects: rows };
})));

router.get('/invites', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req);
  await PV.defaultInvite(c, org.org_id, t.province_code, `org:${org.org_id}`);
  const rows = (await c.query(
    `SELECT i.invite_id, i.code, i.label, i.is_default, i.active, i.created_at,
            count(r.referral_id)::int AS signups, count(r.referral_id) FILTER (WHERE r.subject_type = 'farmer')::int AS farmers,
            count(r.referral_id) FILTER (WHERE r.subject_type = 'organization')::int AS organizations
       FROM provincial.invite i LEFT JOIN provincial.referral r ON r.invite_id = i.invite_id
      WHERE i.agent_org_id = $1 AND i.province_code = $2 GROUP BY i.invite_id ORDER BY i.is_default DESC, i.created_at DESC`, [org.org_id, t.province_code],
  )).rows;
  return { province: t, invites: rows };
})));

router.post('/invites', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req);
  const label = PV.str(req.body && req.body.label);
  if (label.length < 1 || label.length > 100) fail(400, 'invalid_input', { field: 'label' });
  const n = (await c.query('SELECT count(*)::int AS n FROM provincial.invite WHERE agent_org_id = $1', [org.org_id])).rows[0].n;
  if (n >= 200) fail(409, 'invite_limit');
  const inv = await PV.createInvite(c, { agentOrgId: org.org_id, provinceCode: t.province_code, label, by: `org:${org.org_id}` });
  await logAccess(c, 'write', 'provincial.invite', inv.invite_id);
  return { invite: inv };
})));

router.post('/invites/:id/active', route((req) => db(req, async (c) => {
  const org = await agent(c, req);
  const id = PV.str(req.params.id);
  if (!UUID_RE.test(id)) fail(404, 'invite_not_found');
  const inv = (await c.query('SELECT * FROM provincial.invite WHERE invite_id = $1 AND agent_org_id = $2', [id, org.org_id])).rows[0];
  if (!inv) fail(404, 'invite_not_found');
  if (inv.is_default) fail(409, 'default_invite_fixed');
  const active = Boolean(req.body && req.body.active);
  await c.query('UPDATE provincial.invite SET active = $2 WHERE invite_id = $1', [id, active]);
  return { ok: true, active };
})));

router.post('/qr', route((req) => db(req, async (c) => {
  const org = await agent(c, req);
  const text = PV.str(req.body && req.body.text);
  if (!text || text.length > 300) fail(400, 'invalid_input', { field: 'text' });
  const codes = (await c.query('SELECT code FROM provincial.invite WHERE agent_org_id = $1 AND active', [org.org_id])).rows.map((r) => r.code);
  if (!codes.some((k) => text.includes(k))) fail(400, 'invalid_input', { field: 'text' });
  return { svg: PP.svg(text) };
})));

router.get('/page', route((req) => db(req, async (c) => {
  const { t } = await scope(c, req);
  const p = (await c.query('SELECT * FROM provincial.page WHERE province_code = $1', [t.province_code])).rows[0];
  return { province: t, page: p || { province_code: t.province_code, draft: {}, published: null, status: 'draft' }, fields: PV.PAGE_FIELDS };
})));

router.put('/page', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req);
  const draft = PV.cleanPage(req.body || {});
  const r = (await c.query(
    `INSERT INTO provincial.page (province_code, draft, status, edited_by) VALUES ($1, $2, 'draft', $3)
     ON CONFLICT (province_code) DO UPDATE SET draft = EXCLUDED.draft, status = 'draft', edited_by = EXCLUDED.edited_by, updated_at = now()
     RETURNING *`, [t.province_code, JSON.stringify(draft), `org:${org.org_id}`],
  )).rows[0];
  await logAccess(c, 'write', 'provincial.page', t.territory_id);
  return { page: r };
})));

router.post('/page/submit', route((req) => db(req, async (c) => {
  const { t } = await scope(c, req);
  const p = (await c.query('SELECT * FROM provincial.page WHERE province_code = $1 FOR UPDATE', [t.province_code])).rows[0];
  if (!p || !p.draft || !p.draft.headline) fail(409, 'page_incomplete', { field: 'headline' });
  if (p.status === 'pending') fail(409, 'page_already_pending');
  if (p.status === 'published') fail(409, 'page_not_changed');
  await c.query(`UPDATE provincial.page SET status = 'pending', submitted_at = now(), review_note = NULL, updated_at = now() WHERE province_code = $1`, [t.province_code]);
  return { ok: true, status: 'pending' };
})));


/* ---------------- ระยะ 2: ส่วนแบ่งรายได้ (ตัวแทนเห็นเฉพาะยอดรวมตามประเภท) ---------------- */
const PUBLIC_STMT = `statement_id, statement_no, period, status, base_total::float AS base_total, share_total::float AS share_total,
  approved_at, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, bank_ref, evidence_url`;

router.get('/revenue', route((req) => db(req, async (c) => {
  const org = await agent(c, req);
  const month = PS.bkkMonth();
  const statements = (await c.query(
    `SELECT ${PUBLIC_STMT} FROM provincial.statement WHERE agent_org_id = $1 AND status IN ('approved', 'paid') ORDER BY period DESC LIMIT 36`, [org.org_id],
  )).rows;
  const preview = PS.summarize(await PS.compute(c, org.org_id, month));
  const totals = (await c.query(
    `SELECT COALESCE(sum(share_total) FILTER (WHERE status = 'paid'), 0)::float AS paid,
            COALESCE(sum(share_total) FILTER (WHERE status = 'approved'), 0)::float AS approved_unpaid
       FROM provincial.statement WHERE agent_org_id = $1`, [org.org_id],
  )).rows[0];
  await logAccess(c, 'read', 'provincial.revenue', null);
  return { rates: await PS.currentRates(c, org.org_id), statements, totals, preview: { period: month, ...preview } };
})));

router.get('/revenue/statements/:id', route((req) => db(req, async (c) => {
  const org = await agent(c, req);
  if (!UUID_RE.test(req.params.id)) fail(400, 'invalid_input', { field: 'statement_id' });
  const s = (await c.query(
    `SELECT ${PUBLIC_STMT} FROM provincial.statement WHERE statement_id = $1 AND agent_org_id = $2 AND status IN ('approved', 'paid')`, [req.params.id, org.org_id],
  )).rows[0];
  if (!s) fail(404, 'statement_not_found');
  const lines = (await c.query(
    `SELECT kind, revenue_type, base_amount, share_amount, note FROM provincial.statement_line WHERE statement_id = $1 AND NOT voided`, [s.statement_id],
  )).rows;
  const manual = lines.filter((l) => l.kind === 'manual').map((l) => ({ amount: Number(l.share_amount), note: l.note }));
  const byProvince = (await c.query(
    `SELECT l.province_code, p.province_name_th, count(*) FILTER (WHERE l.kind = 'share')::int AS count, sum(l.share_amount)::float AS share_amount
       FROM provincial.statement_line l JOIN registry.province p ON p.province_code = l.province_code
      WHERE l.statement_id = $1 AND NOT l.voided AND l.kind <> 'manual' GROUP BY 1, 2 ORDER BY 2`, [s.statement_id],
  )).rows;
  await logAccess(c, 'read', 'provincial.statement', s.statement_id);
  return { statement: s, summary: PS.summarize(lines), manual, provinces: byProvince };
})));

module.exports = router;
