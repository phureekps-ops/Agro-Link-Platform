const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const PV = require('../lib/provincial');
const AC = require('../lib/provincialAccess');
const RF = require('../lib/referral');
const PP = require('../lib/promptpay');

/**
 * ระบบสมาชิกระดับประเทศ — ผลของลิงก์แนะนำทุกจังหวัด (ช่วง 5) และลิงก์ของส่วนกลาง (ข้อ 103 · grant_national_member_m9.sql) · mount ที่ /admin/campaigns
 *   GET /admin/campaigns?region=TH-44&kind=COOP&q=&page=   ลิงก์ + ผลรายลิงก์ + ผลรวมของตัวกรอง (จำนวนอย่างเดียว ไม่มีรายชื่อ) · office=hq|partner
 *   POST /admin/campaigns { region, kind, label, goal? }     สร้างลิงก์ของส่วนกลาง · POST /:id/active { active } เปิด/ปิดลิงก์ของส่วนกลาง
 *   POST /admin/campaigns/:id/qr { text }                    QR ของลิงก์ที่ยังใช้งาน (ทั้งของส่วนกลางและพันธมิตร)
 */
const PAGE = 30;
const router = express.Router();
router.use(requireAuth, requirePlatform);
router.get('/', AC.route((req) => withSessionContext('platform', req.subject.subjectId, async (c) => {
  if (!(await RF.ready(c))) AC.fail(503, 'membership_not_ready');
  const args = []; const where = ['true']; const add = (s, v) => { args.push(v); where.push(s.replace(/\?/g, `$${args.length}`)); };
  const region = PV.str(req.query.region); if (region) add('p.iso_code = ?', region);
  const kind = PV.str(req.query.kind); if (kind === 'old') where.push('i.kind IS NULL'); else if (kind) add('i.kind = ?', kind);
  const office = PV.str(req.query.office); if (office === 'hq') where.push('i.agent_org_id IS NULL'); else if (office === 'partner') where.push('i.agent_org_id IS NOT NULL');
  const q = PV.str(req.query.q).slice(0, 80); if (q) add('(i.code ILIKE ? OR i.label ILIKE ? OR COALESCE(o.org_name, \'AgroLink ส่วนกลาง\') ILIKE ?)', `%${q.replace(/[%_\\]/g, '\\$&')}%`);
  const from = `provincial.invite i JOIN registry.province p ON p.province_code = i.province_code LEFT JOIN identity.organization o ON o.org_id = i.agent_org_id LEFT JOIN identity.organization_member m ON m.member_id = i.member_id WHERE ${where.join(' AND ')}`;
  const ids = (await c.query(`SELECT i.invite_id FROM ${from} ORDER BY i.created_at DESC, i.invite_id`, args)).rows.map((r) => r.invite_id);
  const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), Math.max(1, Math.ceil(ids.length / PAGE))); const s = await RF.stats(c, ids);
  const rows = (await c.query(`SELECT i.invite_id, i.code, i.label, i.kind, i.goal, i.active, i.is_default, i.created_at, p.province_name_th, COALESCE(o.org_name, 'AgroLink ส่วนกลาง') AS agent_name, i.agent_org_id IS NULL AS hq, m.full_name AS member_name FROM ${from} AND i.invite_id = ANY($${args.length + 1}::uuid[]) ORDER BY i.created_at DESC, i.invite_id`, [...args, ids.slice((page - 1) * PAGE, page * PAGE)])).rows;
  await logAccess(c, 'read', 'provincial.invite', null);
  return { invites: rows.map((r) => ({ ...r, stats: s.by[r.invite_id] })), total: s.total, count: ids.length, page, page_size: PAGE, kinds: RF.KINDS.map(({ code, th }) => ({ code, th })), new_kinds: RF.kindsFor(true), can_create: await RF.hqReady(c) && (!req.admin || ['owner', 'members'].some((d) => req.admin.duties.includes(d))) };
})));

const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
router.post('/', AC.route((req) => db(req, async (c) => {
  if (!(await RF.ready(c)) || !(await RF.hqReady(c))) AC.fail(503, 'hq_invite_not_ready');
  const b = req.body || {}; const p = await PV.provinceByIso(c, PV.str(b.region)); if (!p) AC.fail(400, 'invalid_input', { field: 'region' });
  const label = PV.str(b.label); if (label.length < 1 || label.length > 100) AC.fail(400, 'invalid_input', { field: 'label' });
  const kind = PV.str(b.kind); if (!RF.kindsFor(true).some((k) => k.code === kind)) AC.fail(400, 'invalid_input', { field: 'kind' });
  const goal = b.goal === undefined || b.goal === null || b.goal === '' ? null : Number(b.goal); if (goal !== null && (!Number.isInteger(goal) || goal < 1 || goal > 1000000)) AC.fail(400, 'invalid_input', { field: 'goal' });
  await c.query('BEGIN');
  try {
    const inv = await PV.createInvite(c, { agentOrgId: null, provinceCode: p.province_code, label, by: by(req), kind, goal });
    await logAccess(c, 'write', 'provincial.invite', inv.invite_id); await c.query('COMMIT'); return { invite: inv };
  } catch (e) { await c.query('ROLLBACK'); throw e; }
}), 201));
const load = async (c, id) => {
  const i = /^[0-9a-f-]{36}$/i.test(String(id)) ? (await c.query('SELECT * FROM provincial.invite WHERE invite_id = $1', [id])).rows[0] : null; if (!i) AC.fail(404, 'invite_not_found'); return i;
};
router.post('/:id/active', AC.route((req) => db(req, async (c) => {
  const i = await load(c, req.params.id); if (i.agent_org_id) AC.fail(409, 'partner_invite'); // ลิงก์ของพันธมิตร พันธมิตรเปิดปิดเอง
  const active = Boolean(req.body && req.body.active); await c.query('UPDATE provincial.invite SET active = $2 WHERE invite_id = $1', [i.invite_id, active]);
  await logAccess(c, 'write', 'provincial.invite', i.invite_id); return { ok: true, active };
})));
router.post('/:id/qr', AC.route((req) => db(req, async (c) => {
  const i = await load(c, req.params.id); const text = PV.str(req.body && req.body.text);
  if (!i.active || text.length > 300 || !text.endsWith(`?ref=${i.code}`) || !/^https?:\/\//.test(text)) AC.fail(400, 'invalid_input', { field: 'text' });
  return { svg: PP.svg(text) };
})));
module.exports = router;
