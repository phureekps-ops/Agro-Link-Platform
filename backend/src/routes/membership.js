const express = require('express');
const jwt = require('jsonwebtoken');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const PV = require('../lib/provincial');
const M = require('../lib/nationalMember');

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
member.use(requireAuth);
function me(req) {
  const { subjectType, subjectId } = req.subject;
  if (subjectType === 'organization_member') fail(403, 'owner_only');
  if (!['farmer', 'organization'].includes(subjectType)) fail(403, 'member_subject_required');
  const p = jwt.decode(String(req.get('authorization') || '').split(' ')[1] || '') || {}; // ตรวจลายเซ็นแล้วใน requireAuth
  return { type: subjectType, id: subjectId, amr: Array.isArray(p.amr) ? p.amr : [] };
}
const mdb = (req, fn) => { const s = me(req); return withSessionContext(s.type, s.id, (c) => fn(c, s)); };

/** บัญชีที่แนะนำให้เชื่อม: ผูกเบอร์/LINE เดียวกันและยืนยันแล้ว และเชื่อมกันได้จริง */
async function suggestions(c, s) {
  const out = [];
  for (const o of await M.sameChannel(c, s, s.amr)) {
    // eslint-disable-next-line no-await-in-loop
    try { out.push({ suggestion: `${o.type}:${o.id}`, ...M.planView(await M.plan(c, s, o)) }); } catch (e) { if (!e.body) throw e; }
  }
  return out;
}
async function view(c, s) {
  const m = await M.memberOf(c, s); const { rows: prev } = await c.query('SELECT member_code FROM membership.member WHERE merged_into = $1 ORDER BY created_at', [m.member_id]);
  return {
    member: { member_code: m.member_code, member_type: m.member_type, name: m.display_name, province: m.province_name_th, district_code: m.district_code, verification: m.verification, created_at: m.created_at, previous_codes: prev.map((x) => x.member_code) },
    accounts: (await M.links(c, m.member_id)).map(({ subject_id: id, ...x }) => ({ ...x, current: x.subject_type === s.type && id === s.id })),
    managers: await M.managers(c, m.member_id), consents: await M.consents(c, m.member_id), suggestions: await suggestions(c, s),
  };
}
member.get('/me', route((req) => mdb(req, view)));
member.put('/consents', route((req) => mdb(req, (c, s) => txn(c, async () => {
  const m = await M.memberOf(c, s); const r = await M.setConsents(c, m.member_id, req.body && req.body.consents, M.actorOf(s));
  await logAccess(c, 'write', 'membership.consent', m.member_id); return { consents: r };
}))));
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
  await logAccess(c, 'write', 'membership.member_account', (await M.memberOf(c, s)).member_id); return { linked: r, ...(await view(c, s)) };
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
admin.use(['/members', '/member-links'], requireAuth, requirePlatform);
const adb = (req, fn) => withSessionContext('platform', req.subject.subjectId, async (c) => { await M.ready(c); return fn(c); });
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
const PAGE = 50;
// สมาชิกที่นับในสถิติ: ไม่รวมข้อมูลตัวอย่าง พันธมิตรจังหวัด และบัญชีที่ปิดทั้งหมด
const COUNTED = `status = 'active' AND NOT demo AND NOT is_agent AND open_accounts > 0`;

admin.get('/members/stats', route((req) => adb(req, async (c) => {
  const t = (await c.query(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE member_type = 'individual')::int AS individuals, count(*) FILTER (WHERE member_type = 'organization')::int AS organizations,
            count(*) FILTER (WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok')::int AS new_month,
            count(*) FILTER (WHERE verification = 'verified')::int AS verified, count(*) FILTER (WHERE accounts > 1)::int AS multi_account, count(*) FILTER (WHERE region_code IS NULL)::int AS no_province
       FROM membership.v_member WHERE ${COUNTED}`,
  )).rows[0];
  const missing = (await c.query(
    `SELECT count(*)::int AS n FROM (SELECT 'farmer' AS t, farmer_id AS id FROM identity.farmer UNION ALL SELECT 'organization', org_id FROM identity.organization) s
      WHERE NOT EXISTS (SELECT 1 FROM membership.member_account a WHERE a.subject_type = s.t AND a.subject_id = s.id AND a.relation = 'self' AND a.ended_at IS NULL)`,
  )).rows[0].n;
  const consent = (await c.query(
    `SELECT p.purpose, p.title_th, count(v.member_id) FILTER (WHERE x.granted AND x.version = p.version)::int AS granted, count(v.member_id) FILTER (WHERE x.version IS NULL)::int AS unanswered
       FROM membership.consent_purpose p LEFT JOIN membership.v_member v ON v.status = 'active' AND NOT v.demo AND NOT v.is_agent AND v.open_accounts > 0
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
  const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), 10000);
  const rows = (await c.query(
    `SELECT member_id, member_code, member_type, display_name, region_code, province_name_th, verification, accounts, managed, org_types, has_farmer, demo, created_at, count(*) OVER ()::int AS n
       FROM membership.v_member v WHERE ${where.join(' AND ')} ORDER BY created_at DESC, member_id LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, args,
  )).rows;
  await logAccess(c, 'read', 'membership.member', null);
  return { page, page_size: PAGE, total: rows.length ? rows[0].n : 0, members: rows.map(({ n: _n, org_types: ot, has_farmer: hf, ...r }) => ({ ...r, kinds_th: [...(hf ? ['เกษตรกร'] : []), ...(ot || []).map(M.orgTh)] })) };
})));

admin.get('/members/:id', route((req) => adb(req, async (c) => {
  if (!UUID_RE.test(req.params.id)) fail(404, 'member_not_found');
  const m = (await c.query('SELECT * FROM membership.v_member WHERE member_id = $1', [req.params.id])).rows[0]; if (!m) fail(404, 'member_not_found');
  await logAccess(c, 'read', 'membership.member', m.member_id);
  return { member: m, accounts: await M.links(c, m.member_id), managers: await M.managers(c, m.member_id), consents: await M.consents(c, m.member_id), events: await M.events(c, m.member_id),
    previous_codes: (await c.query('SELECT member_code FROM membership.member WHERE merged_into = $1 ORDER BY created_at', [m.member_id])).rows.map((x) => x.member_code) };
})));
admin.post('/member-links/:id/end', route((req) => adb(req, (c) => txn(c, async () => {
  if (!UUID_RE.test(req.params.id)) fail(404, 'link_not_found');
  const reason = PV.str(req.body && req.body.reason); if (reason.length < 5 || reason.length > 500) fail(400, 'invalid_input', { field: 'reason' });
  const r = await M.unlink(c, req.params.id, by(req), reason); await logAccess(c, 'write', 'membership.member_account', req.params.id); return r;
}))));

module.exports = { member, admin };
