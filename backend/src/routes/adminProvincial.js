const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const PV = require('../lib/provincial');

/**
 * ส่วนกลาง: ตัวแทนจังหวัด ระยะ 1 (db/grant_provincial_agent_p1.sql) · mount ที่ /admin
 *   GET  /admin/provincial/provinces                 77 จังหวัด + ตัวแทน/สถานะเขต + จำนวนองค์กร/เกษตรกร + สถานะหน้าเว็บ
 *   GET  /admin/provincial/agents                    องค์กรตัวแทน (ผ่าน KYB + บทบาทอนุมัติ) + จังหวัดที่ถืออยู่
 *   POST /admin/provincial/territories               { province_code, agent_org_id, status: pilot|active, starts_on, ends_on?, contract_no?, note? }
 *   POST /admin/provincial/territories/:id/status    { status: active|suspended|ended|pilot, note? }
 *   GET  /admin/provincial/pages?status=pending      หน้าเว็บจังหวัดที่รอตรวจ (ร่าง + ฉบับเผยแพร่)
 *   POST /admin/provincial/pages/:province/approve · /reject { note }
 */
const router = express.Router();
router.use('/provincial', requireAuth, requirePlatform);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
async function txn(c, fn) {
  await c.query('BEGIN');
  try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; }
}
const route = (fn, code = 200) => async (req, res, next) => {
  try { res.status(code).json(await fn(req)); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
};
const NEXT = { pilot: ['active', 'suspended', 'ended'], active: ['suspended', 'ended'], suspended: ['pilot', 'active', 'ended'] };

router.get('/provincial/provinces', route((req) => db(req, async (c) => {
  const rows = (await c.query(
    `SELECT p.province_code, p.province_name_th, p.region_th, p.iso_code, p.slug,
            t.territory_id, t.status, t.contract_no, to_char(t.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(t.ends_on, 'YYYY-MM-DD') AS ends_on,
            a.org_id AS agent_org_id, a.org_name AS agent_name,
            (SELECT count(*)::int FROM identity.organization o WHERE o.region_code = p.iso_code AND o.org_type <> 'ProvincialAgent') AS organizations,
            (SELECT count(*)::int FROM identity.farmer f WHERE f.region_code = p.iso_code) AS farmers,
            (SELECT count(*)::int FROM provincial.referral r WHERE r.province_code = p.province_code AND t.agent_org_id IS NOT NULL AND r.agent_org_id = t.agent_org_id) AS referrals,
            pg.status AS page_status, pg.published_at
       FROM registry.province p
       LEFT JOIN provincial.territory t ON t.province_code = p.province_code AND t.status <> 'ended'
       LEFT JOIN identity.organization a ON a.org_id = t.agent_org_id
       LEFT JOIN provincial.page pg ON pg.province_code = p.province_code
      ORDER BY p.region_th, p.province_name_th`,
  )).rows;
  return { provinces: rows.map((r) => ({ ...r, status_th: r.status ? PV.STATUS_TH[r.status] : null })) };
})));

router.get('/provincial/agents', route((req) => db(req, async (c) => {
  const rows = (await c.query(
    `SELECT o.org_id, o.org_name, o.region_code, o.kyb_status, r.status AS role_status,
            COALESCE((SELECT json_agg(json_build_object('province_code', t.province_code, 'status', t.status) ORDER BY t.province_code)
                        FROM provincial.territory t WHERE t.agent_org_id = o.org_id AND t.status <> 'ended'), '[]') AS territories
       FROM identity.organization o
       JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'ProvincialAgent'
      ORDER BY (o.kyb_status = 'Verified' AND r.status = 'Verified') DESC, o.org_name LIMIT 500`,
  )).rows;
  return { agents: rows.map((r) => ({ ...r, ready: r.kyb_status === 'Verified' && r.role_status === 'Verified' })) };
})));

router.post('/provincial/territories', route((req) => db(req, (c) => txn(c, async () => {
  const b = req.body || {};
  const p = await PV.province(c, PV.str(b.province_code));
  if (!p) fail(400, 'invalid_input', { field: 'province_code' });
  const agentId = PV.str(b.agent_org_id);
  if (!UUID_RE.test(agentId)) fail(400, 'invalid_input', { field: 'agent_org_id' });
  const status = PV.str(b.status) || 'pilot';
  if (!['pilot', 'active'].includes(status)) fail(400, 'invalid_input', { field: 'status' });
  const starts = PV.str(b.starts_on);
  if (!DATE_RE.test(starts)) fail(400, 'invalid_input', { field: 'starts_on' });
  const ends = PV.str(b.ends_on) || null;
  if (ends && (!DATE_RE.test(ends) || ends < starts)) fail(400, 'invalid_input', { field: 'ends_on' });
  const contract = PV.str(b.contract_no).slice(0, 60) || null;
  const note = PV.str(b.note).slice(0, 500) || null;
  const ok = (await c.query(
    `SELECT 1 FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'ProvincialAgent' AND r.status = 'Verified'
      WHERE o.org_id = $1 AND o.kyb_status = 'Verified'`, [agentId],
  )).rows[0];
  if (!ok) fail(409, 'agent_not_verified');
  let t;
  try {
    t = (await c.query(
      `INSERT INTO provincial.territory (province_code, agent_org_id, status, contract_no, starts_on, ends_on, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`, [p.province_code, agentId, status, contract, starts, ends, note, by(req)],
    )).rows[0];
  } catch (err) {
    if (err.code === '23505') fail(409, 'province_taken');
    throw err;
  }
  await c.query('INSERT INTO provincial.territory_event (territory_id, status, note, actor) VALUES ($1, $2, $3, $4)', [t.territory_id, status, note || 'มอบเขต', by(req)]);
  await PV.defaultInvite(c, agentId, p.province_code, by(req));
  await logAccess(c, 'write', 'provincial.territory', t.territory_id);
  return { territory: t };
})), 201));

router.post('/provincial/territories/:id/status', route((req) => db(req, (c) => txn(c, async () => {
  const id = PV.str(req.params.id);
  if (!UUID_RE.test(id)) fail(404, 'territory_not_found');
  const t = (await c.query('SELECT * FROM provincial.territory WHERE territory_id = $1 FOR UPDATE', [id])).rows[0];
  if (!t) fail(404, 'territory_not_found');
  const to = PV.str(req.body && req.body.status);
  if (!(NEXT[t.status] || []).includes(to)) fail(409, 'invalid_transition', { from: t.status, to });
  const note = PV.str(req.body && req.body.note).slice(0, 500) || null;
  if (to === 'ended' && !note) fail(400, 'invalid_input', { field: 'note' });
  await c.query(
    `UPDATE provincial.territory SET status = $2, ended_at = CASE WHEN $2 = 'ended' THEN now() ELSE NULL END,
            ends_on = CASE WHEN $2 = 'ended' THEN GREATEST(starts_on, LEAST(COALESCE(ends_on, (now() AT TIME ZONE 'Asia/Bangkok')::date), (now() AT TIME ZONE 'Asia/Bangkok')::date)) ELSE ends_on END,
            updated_at = now() WHERE territory_id = $1`, [id, to],
  );
  // ตัวแทนพ้นสภาพ = ลิงก์ชวนของจังหวัดนั้นปิด (การผูกสมาชิกสิ้นสุดตามข้อตัดสินใจข้อ 6)
  if (to === 'ended') {
    await c.query('UPDATE provincial.invite SET active = false WHERE agent_org_id = $1 AND province_code = $2', [t.agent_org_id, t.province_code]);
    // หน้าเว็บจังหวัดมีชื่อและช่องทางติดต่อของตัวแทนเดิม — ปิดและล้างร่าง ให้ตัวแทนรายใหม่เขียนใหม่
    await c.query(`UPDATE provincial.page SET published = NULL, draft = '{}'::jsonb, status = 'draft', submitted_at = NULL, review_note = NULL,
                    published_at = NULL, updated_at = now() WHERE province_code = $1`, [t.province_code]);
  }
  await c.query('INSERT INTO provincial.territory_event (territory_id, status, note, actor) VALUES ($1, $2, $3, $4)', [id, to, note, by(req)]);
  await logAccess(c, 'write', 'provincial.territory', id);
  return { ok: true, status: to };
}))));

router.get('/provincial/pages', route((req) => db(req, async (c) => {
  const status = PV.str(req.query.status);
  const rows = (await c.query(
    `SELECT pg.*, p.province_name_th, p.slug, a.org_name AS agent_name
       FROM provincial.page pg JOIN registry.province p ON p.province_code = pg.province_code
       LEFT JOIN provincial.territory t ON t.province_code = pg.province_code AND t.status <> 'ended'
       LEFT JOIN identity.organization a ON a.org_id = t.agent_org_id
      WHERE ($1 = '' OR pg.status = $1) ORDER BY pg.submitted_at DESC NULLS LAST, p.province_name_th`, [status],
  )).rows;
  return { pages: rows };
})));

async function lockPage(c, code) {
  const p = (await c.query('SELECT * FROM provincial.page WHERE province_code = $1 FOR UPDATE', [PV.str(code)])).rows[0];
  if (!p) fail(404, 'page_not_found');
  if (p.status !== 'pending') fail(409, 'page_not_pending');
  return p;
}
router.post('/provincial/pages/:province/approve', route((req) => db(req, (c) => txn(c, async () => {
  const p = await lockPage(c, req.params.province);
  await c.query(`UPDATE provincial.page SET published = draft, status = 'published', reviewed_at = now(), reviewed_by = $2, review_note = NULL,
                  published_at = now(), updated_at = now() WHERE province_code = $1`, [p.province_code, by(req)]);
  await logAccess(c, 'write', 'provincial.page', null);
  return { ok: true, status: 'published' };
}))));
router.post('/provincial/pages/:province/reject', route((req) => db(req, (c) => txn(c, async () => {
  const note = PV.str(req.body && req.body.note);
  if (note.length < 2 || note.length > 500) fail(400, 'invalid_input', { field: 'note' });
  const p = await lockPage(c, req.params.province);
  await c.query(`UPDATE provincial.page SET status = 'rejected', reviewed_at = now(), reviewed_by = $2, review_note = $3, updated_at = now()
                  WHERE province_code = $1`, [p.province_code, by(req), note]);
  return { ok: true, status: 'rejected' };
}))));

module.exports = router;
