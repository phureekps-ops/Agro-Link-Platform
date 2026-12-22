const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const PV = require('../lib/provincial');
const AC = require('../lib/provincialAccess');
const RF = require('../lib/referral');

/**
 * ระบบสมาชิกระดับประเทศ ช่วง 5 — ผลของลิงก์แนะนำทุกจังหวัด (ส่วนกลาง อ่านอย่างเดียว) · mount ที่ /admin/campaigns
 *   GET /admin/campaigns?region=TH-44&kind=COOP&q=&page=   ลิงก์ + ผลรายลิงก์ + ผลรวมของตัวกรอง (จำนวนอย่างเดียว ไม่มีรายชื่อ)
 */
const PAGE = 30;
const router = express.Router();
router.use(requireAuth, requirePlatform);
router.get('/', AC.route((req) => withSessionContext('platform', req.subject.subjectId, async (c) => {
  if (!(await RF.ready(c))) AC.fail(503, 'membership_not_ready');
  const args = []; const where = ['true']; const add = (s, v) => { args.push(v); where.push(s.replace(/\?/g, `$${args.length}`)); };
  const region = PV.str(req.query.region); if (region) add('p.iso_code = ?', region);
  const kind = PV.str(req.query.kind); if (kind === 'old') where.push('i.kind IS NULL'); else if (kind) add('i.kind = ?', kind);
  const q = PV.str(req.query.q).slice(0, 80); if (q) add('(i.code ILIKE ? OR i.label ILIKE ? OR o.org_name ILIKE ?)', `%${q.replace(/[%_\\]/g, '\\$&')}%`);
  const from = `provincial.invite i JOIN registry.province p ON p.province_code = i.province_code JOIN identity.organization o ON o.org_id = i.agent_org_id LEFT JOIN identity.organization_member m ON m.member_id = i.member_id WHERE ${where.join(' AND ')}`;
  const ids = (await c.query(`SELECT i.invite_id FROM ${from} ORDER BY i.created_at DESC, i.invite_id`, args)).rows.map((r) => r.invite_id);
  const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), Math.max(1, Math.ceil(ids.length / PAGE))); const s = await RF.stats(c, ids);
  const rows = (await c.query(`SELECT i.invite_id, i.code, i.label, i.kind, i.goal, i.active, i.is_default, i.created_at, p.province_name_th, o.org_name AS agent_name, m.full_name AS member_name FROM ${from} AND i.invite_id = ANY($${args.length + 1}::uuid[]) ORDER BY i.created_at DESC, i.invite_id`, [...args, ids.slice((page - 1) * PAGE, page * PAGE)])).rows;
  await logAccess(c, 'read', 'provincial.invite', null);
  return { invites: rows.map((r) => ({ ...r, stats: s.by[r.invite_id] })), total: s.total, count: ids.length, page, page_size: PAGE, kinds: RF.KINDS.map(({ code, th }) => ({ code, th })) };
})));
module.exports = router;
