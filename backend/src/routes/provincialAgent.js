const CEO = require('../lib/provincialCeo');
const express = require('express');

const { logAccess } = require('../db/pool');
const { requireAuth, requireOrganizationOrStaff } = require('../middleware/auth');
const PV = require('../lib/provincial');
const Web = require('../lib/ceoWebsite');
const PP = require('../lib/promptpay');
const PS = require('../lib/provincialShare');
const AC = require('../lib/provincialAccess');
const RF = require('../lib/referral');
const PK = require('../lib/provincialKpi');
const PT = require('../lib/provincialTransport');
const BIZ = require('../lib/ceoBusiness');
const CR = require('../lib/ceoRight');
const OS = require('../lib/originSeller');

/**
 * พอร์ทัลตัวแทน AgroLink ประจำจังหวัด ระยะ 1 (db/grant_provincial_agent_p1.sql) · mount ที่ /agent
 *   ผู้ใช้ = องค์กรประเภท ProvincialAgent ที่ผ่าน KYB + บทบาท ProvincialAgent อนุมัติแล้ว
 *   เห็นเฉพาะจังหวัดในเขตของตน (สถานะนำร่อง/ใช้งาน) · รายชื่อองค์กร + ยอดรวม (ไม่มีข้อมูลส่วนบุคคลเกษตรกร)
 *
 *   GET  /agent/me                                   องค์กร + เขตทั้งหมด (รวมที่ระงับ)
 *   GET  /agent/overview?province=KHON_KAEN          ตัวเลขรวมของจังหวัด + ผู้สมัครผ่านลิงก์ของตน
 *   GET  /agent/members?province=&type=&q=&kyb=      องค์กรในจังหวัด (ชื่อ ประเภท สถานะ KYB วันสมัคร มาจากลิงก์ของตนหรือไม่)
 *   GET  /agent/coop-prospects?province=             สหกรณ์ในทะเบียนทางการที่ยังไม่เข้าระบบ (เป้าหมายชวนเข้าระบบ)
 *   GET  /agent/invites?province=                    ลิงก์ชวนสมัคร + จำนวนผู้สมัคร · POST { province, label, kind?, goal? } · POST /agent/invites/:id/active { active }
 *   GET  /agent/invites/stats?province=              ผลของลิงก์: เข้าชม → สมัคร → … → ทำธุรกรรม และมูลค่า (ช่วง 5 ระบบสมาชิก · lib/referral.js)
 *   POST /agent/qr { text }                          QR (svg) ของลิงก์ชวน — ข้อความต้องมีรหัสลิงก์ของตน
 *   GET  /agent/page?province= · PUT /agent/page { province, ...เนื้อหา } · POST /agent/page/submit { province }
 * ระยะ 2 (db/grant_provincial_agent_p2.sql)
 *   GET  /agent/revenue                              อัตราส่วนแบ่งปัจจุบัน + ใบแจ้งยอดที่อนุมัติแล้ว + ประมาณการเดือนนี้ (รวมตามประเภทรายได้)
 *   GET  /agent/revenue/statements/:id               ใบแจ้งยอด (รวมตามประเภทรายได้ — ไม่มีชื่อผู้จ่ายรายตัว)
 * ระยะ 3 (db/grant_provincial_agent_p3.sql): ผู้ใช้เป็นพนักงานรายคนของตัวแทนได้ — สิทธิ์ตามบทบาท (lib/provincialAccess.js)
 *   ทีมและ Pipeline อยู่ใน routes/provincialPipeline.js (mount ที่ /agent เช่นกัน)
 * ระยะ 3 ส่วนที่ 2 (db/grant_provincial_agent_p4.sql)
 *   GET  /agent/kpi?province=&period=YYYY-MM          KPI ของจังหวัดเทียบเป้า + แนวโน้ม 6 เดือน (ค่าธรรมเนียม/ส่วนแบ่ง เฉพาะผู้มีสิทธิ์ส่วนแบ่งรายได้)
 *   POST /agent/page/cover { province, content_type, file_base64, filename } · GET /agent/page/cover?province=&which=draft|published
 *   หน้าเว็บจังหวัด: news[] (ข่าว/กิจกรรม สูงสุด 10) ใน PUT /agent/page · remove_cover: true = เอาภาพปกออก
 */
const router = express.Router();
router.use(requireAuth, requireOrganizationOrStaff);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { fail, db, route, agent, scope } = AC;
const txn = async (c, fn) => { await c.query('BEGIN'); try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } };

router.get('/me', route((req) => db(req, async (c) => {
  const org = await agent(c, req, null); // ฝ่ายบัญชีไม่มีสิทธิ์ดูข้อมูลจังหวัด แต่ต้องเปิดพอร์ทัลได้
  const ts = await PV.territories(c, org.org_id);
  const { me } = org;
  return { org: { org_id: org.org_id, org_name: org.org_name }, territories: ts.map((t) => ({ ...t, status_th: PV.STATUS_TH[t.status] })),
    me: { kind: me.kind, role: me.role, role_th: me.role_th, member_id: me.member_id, name: me.name, perms: me.perms }, business: await BIZ.enabled(c, org.org_id), rights: await CR.isOpen(c) || (await CR.ready(c) && (await c.query('SELECT 1 FROM provincial.ceo_right WHERE agent_org_id = $1 LIMIT 1', [org.org_id])).rowCount > 0), origin: await OS.isOpen(c) };
})));

router.get('/overview', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req);
  const s = await PV.stats(c, t, CEO.filterOf(t));
  const ref = (await c.query(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE subject_type = 'farmer')::int AS farmers,
            count(*) FILTER (WHERE subject_type = 'organization')::int AS organizations,
            count(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS new_30d
       FROM provincial.referral WHERE agent_org_id = $1 AND province_code = $2`, [org.org_id, t.province_code],
  )).rows[0];
  const {table,key,id} = Web.target(t);
  const page = (await c.query(`SELECT status, published_at FROM ${table} WHERE ${key} = $1`, [id])).rows[0] || null;
  await logAccess(c, 'read', 'provincial.overview', t.territory_id);
  return { territory: t, stats: s, referrals: ref, page };
})));

router.get('/members', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req);
  const params = [t.iso_code, org.org_id];
  const where = [`o.region_code = $1`, `o.org_type <> 'ProvincialAgent'`];
  if (CEO.filterOf(t)) { params.push(t.territory_id); where.push(CEO.inTerritory('organization', 'o.org_id', `$${params.length}`)); }
  const type = PV.str(req.query.type);
  if (type) { params.push(type); where.push(`o.org_type = $${params.length}`); }
  const kyb = PV.str(req.query.kyb);
  if (['Verified', 'Pending', 'Rejected'].includes(kyb)) { params.push(kyb); where.push(`o.kyb_status = $${params.length}`); }
  const q = PV.str(req.query.q).slice(0, 80);
  if (q) { params.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`o.org_name ILIKE $${params.length}`); }
  const rows = (await c.query(
    `SELECT o.org_id, o.org_name, o.org_type, o.kyb_status, o.district_code, o.created_at,
            EXISTS (SELECT 1 FROM provincial.referral r WHERE r.subject_type = 'organization' AND r.subject_id = o.org_id AND r.agent_org_id = $2) AS via_my_invite,
            (SELECT m.full_name FROM provincial.referral r JOIN provincial.invite i ON i.invite_id = r.invite_id JOIN identity.organization_member m ON m.member_id = i.member_id
              WHERE r.subject_type = 'organization' AND r.subject_id = o.org_id AND r.agent_org_id = $2) AS invited_by,
            (SELECT lc.consented FROM provincial.listing_consent lc WHERE lc.org_id = o.org_id) AS listing_consent
       FROM identity.organization o WHERE ${where.join(' AND ')} ORDER BY o.created_at DESC LIMIT 300`, params,
  )).rows.map((r) => ({ ...r, org_type_th: PV.ORG_TYPE_TH[r.org_type] || r.org_type }));
  await logAccess(c, 'read', 'provincial.members', t.territory_id);
  return { province: t, members: rows, limit: 300 };
})));

router.get('/coop-prospects', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req);
  const rows = (await c.query(
    `SELECT d.directory_id, d.coop_name, d.coop_type, d.district, d.member_count, d.established_year,
            (SELECT l.lead_id FROM provincial.lead l WHERE l.agent_org_id = $2 AND l.directory_id = d.directory_id AND l.stage <> 'lost' LIMIT 1) AS lead_id
       FROM registry.coop_directory d
      WHERE d.province_code = $1 AND d.status = 'active' AND d.org_id IS NULL ORDER BY d.member_count DESC NULLS LAST, d.coop_name LIMIT 300`, [t.province_code, org.org_id],
  )).rows;
  return { province: t, prospects: rows };
})));

router.get('/invites', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req);
  await PV.defaultInvite(c, org.org_id, t.province_code, `org:${org.org_id}`);
  const all = org.me.perms.includes('invite_all');
  const rows = (await c.query(
    `SELECT i.invite_id, i.code, i.label, i.is_default, i.active, i.created_at, i.member_id, m.full_name AS member_name, to_jsonb(i) ->> 'kind' AS kind, (to_jsonb(i) ->> 'goal')::int AS goal,
            (i.member_id IS NOT DISTINCT FROM $3::uuid) AS mine,
            count(r.referral_id)::int AS signups, count(r.referral_id) FILTER (WHERE r.subject_type = 'farmer')::int AS farmers,
            count(r.referral_id) FILTER (WHERE r.subject_type = 'organization')::int AS organizations
       FROM provincial.invite i LEFT JOIN provincial.referral r ON r.invite_id = i.invite_id
       LEFT JOIN identity.organization_member m ON m.member_id = i.member_id
      WHERE i.agent_org_id = $1 AND i.province_code = $2 AND ($4 OR i.is_default OR i.member_id = $3::uuid)
      GROUP BY i.invite_id, m.full_name ORDER BY i.is_default DESC, i.created_at DESC`, [org.org_id, t.province_code, org.me.member_id, all],
  )).rows;
  // ระบบสมาชิก ช่วง 2: สมัครผ่านลิงก์แล้วแต่ยังไม่เปิดบริการ (ยังไม่มีบัญชีเกษตรกร/องค์กร จึงไม่อยู่ใน signups)
  if ((await c.query(`SELECT to_regclass('membership.registration') IS NOT NULL AS ok`)).rows[0].ok) {
    const w = new Map((await c.query(
      `SELECT r.invite_id, count(*)::int AS n FROM membership.registration r JOIN membership.member m ON m.member_id = r.member_id AND m.status = 'active' AND m.primary_id IS NULL
        WHERE r.invite_id = ANY($1::uuid[]) GROUP BY 1`, [rows.map((r) => r.invite_id)],
    )).rows.map((r) => [r.invite_id, r.n]));
    rows.forEach((r) => { r.waiting = w.get(r.invite_id) || 0; });
  }
  return { province: t, invites: rows, can_manage_all: all, kinds: (await RF.ready(c)) ? RF.kindsFor(false) : [] };
})));

router.post('/invites', route((req) => db(req, (c) => txn(c, async () => {
  const { org, t } = await scope(c, req, 'invite');
  const label = PV.str(req.body && req.body.label);
  if (label.length < 1 || label.length > 100) fail(400, 'invalid_input', { field: 'label' });
  // ช่วง 5: กลุ่มเป้าหมาย → รหัสอ่านออก · เป้าผู้สมัคร (ไม่บังคับ)
  const kind = PV.str(req.body && req.body.kind) || null; if (kind && !RF.kindsFor(false).some((k) => k.code === kind)) fail(400, 'invalid_input', { field: 'kind' });
  const g = req.body && req.body.goal; const goal = g === undefined || g === null || g === '' ? null : Number(g); if (goal !== null && (!Number.isInteger(goal) || goal < 1 || goal > 1000000)) fail(400, 'invalid_input', { field: 'goal' });
  const n = (await c.query('SELECT count(*)::int AS n FROM provincial.invite WHERE agent_org_id = $1', [org.org_id])).rows[0].n;
  if (n >= 200) fail(409, 'invite_limit');
  const inv = await PV.createInvite(c, { agentOrgId: org.org_id, provinceCode: t.province_code, label, by: org.me.label, memberId: org.me.member_id, kind, goal });
  await logAccess(c, 'write', 'provincial.invite', inv.invite_id);
  return { invite: inv };
}))));
/** ผลของลิงก์ที่เห็นได้ (ลิงก์ของหน้าเว็บจังหวัด + ของตน หรือทุกลิงก์สำหรับเจ้าของ/ผู้จัดการ) */
router.get('/invites/stats', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req); if (!(await RF.ready(c))) fail(503, 'membership_not_ready');
  const ids = (await c.query('SELECT invite_id FROM provincial.invite i WHERE i.agent_org_id = $1 AND i.province_code = $2 AND ($4 OR i.is_default OR i.member_id = $3::uuid)', [org.org_id, t.province_code, org.me.member_id, org.me.perms.includes('invite_all')])).rows.map((r) => r.invite_id);
  return RF.stats(c, ids);
})));

router.post('/invites/:id/active', route((req) => db(req, async (c) => {
  const org = await agent(c, req, 'invite');
  const id = PV.str(req.params.id);
  if (!UUID_RE.test(id)) fail(404, 'invite_not_found');
  const inv = (await c.query('SELECT * FROM provincial.invite WHERE invite_id = $1 AND agent_org_id = $2', [id, org.org_id])).rows[0];
  if (!inv) fail(404, 'invite_not_found');
  if (!org.me.perms.includes('invite_all') && inv.member_id !== org.me.member_id) fail(404, 'invite_not_found');
  if (inv.is_default) fail(409, 'default_invite_fixed');
  if (inv.kind === 'ADVISOR') fail(409, 'advisor_invite_fixed'); // เปิด/ปิดตามสถานะของที่ปรึกษา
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

// Never use a browser-supplied organization or territory as the page owner.
async function editPage(c, req) {
  const x = await scope(c, req, 'page');
  if (x.t.shared && req.body?.site_code !== x.t.ceo_code) fail(409, 'page_owner_changed');
  return x;
}
router.get('/page', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req);
  const { table,key,id } = Web.target(t);
  const p = (await c.query(`SELECT * FROM ${table} WHERE ${key} = $1`, [id])).rows[0];
  const invite = t.shared ? (await c.query('SELECT code FROM provincial.invite WHERE agent_org_id=$1 AND province_code=$2 AND active AND is_default',[org.org_id,t.province_code])).rows[0] : null;
  // ระยะ 4: องค์กรที่ยินยอมแสดงชื่อ (เลือกเป็นสมาชิกเด่นได้)
  return { province: t, page: p || { province_code: t.province_code, draft: {}, published: null, status: 'draft' }, fields: PV.PAGE_FIELDS,
    consenting: await PV.consenting(c, t.iso_code, { territoryId: CEO.filterOf(t) }), featured_max: PV.FEATURED_MAX, editor: null, site_code: t.shared ? t.ceo_code : null, invite_code: invite?.code || null };
})));

router.put('/page', route((req) => db(req, async (c) => {
  const { org, t } = await editPage(c, req);
  const { table,key,id } = Web.target(t);
  const prev = (await c.query(`SELECT draft FROM ${table} WHERE ${key} = $1`, [id])).rows[0];
  const draft = PV.cleanPage(req.body || {}, prev ? prev.draft : {});
  if (draft.featured) {
    const ok = new Set((await PV.consenting(c, t.iso_code, { ids: draft.featured, territoryId: CEO.filterOf(t) })).map((x) => x.org_id));
    const bad = draft.featured.filter((x) => !ok.has(x));
    if (bad.length) fail(400, 'invalid_input', { field: 'featured', not_consenting: bad });
  }
  const r = (await c.query(
    `INSERT INTO ${table} (${key}, draft, status, edited_by) VALUES ($1, $2, 'draft', $3)
     ON CONFLICT (${key}) DO UPDATE SET draft = EXCLUDED.draft, status = 'draft', edited_by = EXCLUDED.edited_by, updated_at = now()
     RETURNING *`, [id, JSON.stringify(draft), org.me.label],
  )).rows[0];
  await logAccess(c, 'write', table, t.territory_id);
  return { page: r };
})));

router.post('/page/submit', route((req) => db(req, async (c) => {
  const { t } = await editPage(c, req);
  const {table,key,id} = Web.target(t);
  const p = (await c.query(`SELECT * FROM ${table} WHERE ${key} = $1`, [id])).rows[0];
  if (!p || !p.draft || !p.draft.headline) fail(409, 'page_incomplete', { field: 'headline' });
  if (p.status === 'pending') fail(409, 'page_already_pending');
  if (p.status === 'published') fail(409, 'page_not_changed');
  await c.query(`UPDATE ${table} SET status = 'pending', submitted_at = now(), review_note = NULL, updated_at = now() WHERE ${key} = $1`, [id]);
  return { ok: true, status: 'pending' };
})));


/* ---------------- ระยะ 2: ส่วนแบ่งรายได้ (ตัวแทนเห็นเฉพาะยอดรวมตามประเภท) ---------------- */
const PUBLIC_STMT = `statement_id, statement_no, period, status, base_total::float AS base_total, share_total::float AS share_total,
  approved_at, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, bank_ref, evidence_url`;

router.get('/revenue', route((req) => db(req, async (c) => {
  const org = await agent(c, req, 'revenue');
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
  const org = await agent(c, req, 'revenue');
  if (!UUID_RE.test(req.params.id)) fail(400, 'invalid_input', { field: 'statement_id' });
  const s = (await c.query(
    `SELECT ${PUBLIC_STMT} FROM provincial.statement WHERE statement_id = $1 AND agent_org_id = $2 AND status IN ('approved', 'paid')`, [req.params.id, org.org_id],
  )).rows[0];
  if (!s) fail(404, 'statement_not_found');
  const lines = (await c.query(
    `SELECT * FROM provincial.statement_line WHERE statement_id = $1 AND NOT voided`, [s.statement_id],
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

/* ---------------- ระยะ 3 ส่วนที่ 2: ภาพปกหน้าเว็บ + เป้าหมาย/KPI ---------------- */
router.post('/page/cover', route((req) => db(req, async (c) => {
  const { org, t } = await editPage(c, req);
  const {table,key,id} = Web.target(t);
  const field = req.body.asset === 'logo' ? 'logo_file_id' : 'cover_file_id';
  const fileId = await PV.saveCover(c, req.subject, req.body || {});
  await c.query(
    `INSERT INTO ${table} (${key}, draft, status, edited_by) VALUES ($1, jsonb_build_object('${field}', $2::text), 'draft', $3)
     ON CONFLICT (${key}) DO UPDATE SET draft = ${table}.draft || jsonb_build_object('${field}', $2::text), status = 'draft',
       edited_by = EXCLUDED.edited_by, updated_at = now()`, [id, fileId, org.me.label],
  );
  await logAccess(c, 'write', table, t.territory_id);
  return { ok: true, [field]: fileId };
})));

router.get('/page/cover', async (req, res, next) => {
  try {
    const buf = await db(req, async (c) => {
      const { t } = await scope(c, req);
      const {table,key,id} = Web.target(t);
      const p = (await c.query(`SELECT draft, published FROM ${table} WHERE ${key} = $1`, [id])).rows[0];
      const src = p && (req.query.which === 'published' ? p.published : p.draft);
      return PV.sendImage(c, res, src && src[req.query.asset === 'logo' ? 'logo_file_id' : 'cover_file_id']);
    });
    res.send(buf);
  } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
});

router.get('/kpi', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req);
  const now = PS.bkkMonth();
  const period = PV.str(req.query.period) || now;
  if (!PK.PERIOD_RE.test(period) || period > now) fail(400, 'invalid_input', { field: 'period' });
  const showRevenue = org.me.perms.includes('revenue');
  const keys = PK.KEYS.filter((k) => showRevenue || !PK.METRICS[k].revenue);
  const pick = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => keys.includes(k)));
  const own = CEO.filterOf(t) ? { territory_id: t.territory_id, agent_org_id: org.org_id } : null; // จังหวัดหลาย CEO: ผลและเป้าของ CEO รายนี้เท่านั้น
  const cur = (await PK.withTargets(c, period, [t.province_code], own))[t.province_code];
  const trend = [];
  for (const m of PK.months(period, 6)) {
    // eslint-disable-next-line no-await-in-loop
    const v = m === period ? cur.actual : (await PK.compute(c, m, [t.province_code], own))[t.province_code];
    trend.push({ period: m, ...pick(v) });
  }
  await logAccess(c, 'read', 'provincial.kpi', t.territory_id);
  return {
    province: t, period, periods: PK.months(now, 12).reverse(),
    metrics: keys.map((k) => ({ key: k, ...PK.METRICS[k] })),
    actual: pick(cur.actual), target: pick(cur.target), achievement: pick(cur.achievement), trend,
  };
})));

/** รายงานขนส่งของเขต (Universal Transport SDS V2.0 ช่วง 3) · ค่าธรรมเนียมและส่วนแบ่งเฉพาะผู้มีสิทธิ์รายได้ */
router.get('/transport', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req); const now = PS.bkkMonth(); const period = PV.str(req.query.period) || now; if (!PK.PERIOD_RE.test(period) || period > now) fail(400, 'invalid_input', { field: 'period' });
  const r = await PT.report(c, t, period, { revenue: org.me.perms.includes('revenue') }); await logAccess(c, 'read', 'provincial.transport_report', t.territory_id); return { period, periods: PK.months(now, 12).reverse(), ...r };
})));

/* ---------------- ขอบเขตที่ดูแล หลายจังหวัด หลายหมวด หลายฝั่ง (lib/ceoRight.js) · ไม่ต้องมีเขตในจังหวัดที่ขอ ---------------- */
const chief = async (c, req) => { const org = await agent(c, req); if (!['owner', 'agent.manager'].includes(org.me.role)) fail(403, 'agent_permission_denied', { perm: 'rights' }); return org; };
router.get('/rights', route((req) => db(req, async (c) => CR.mine(c, await agent(c, req)))));
router.get('/rights/customers', route((req) => db(req, async (c) => { const org = await agent(c, req); const r = await CR.customers(c, org, req.query); await logAccess(c, 'read', 'provincial.member_right', null); return r; })));
router.post('/rights/requests', route((req) => db(req, (c) => txn(c, async () => { const org = await chief(c, req); return CR.request(c, org, req.body || {}, org.me.label); })), 201));
router.post('/rights/claims', route((req) => db(req, (c) => txn(c, async () => { const org = await chief(c, req); return CR.claim(c, org, req.body || {}, org.me.label); })), 201));
router.post('/rights/claims/:id/cancel', route((req) => db(req, (c) => txn(c, async () => CR.dropClaim(c, await chief(c, req), req.params.id)))));
router.post('/rights/:id/end', route((req) => db(req, (c) => txn(c, async () => { const org = await chief(c, req); return CR.giveUp(c, org, req.params.id, req.body || {}, org.me.label); }))));

/* ---------------- ชวนผู้ขายต้นทางเข้าระบบ (lib/originSeller.js) ---------------- */
const seller = async (c, req) => { const org = await agent(c, req, null); if (!org.me.perms.some((p) => ['lead_own', 'lead_view', 'lead_all'].includes(p))) fail(403, 'agent_permission_denied', { perm: 'lead_view' }); return org; };
const inviter = async (c, req) => { const org = await seller(c, req); if (!org.me.perms.some((p) => ['lead_own', 'lead_all'].includes(p))) fail(403, 'agent_permission_denied', { perm: 'lead_own' }); return org; };
router.get('/origin', route((req) => db(req, async (c) => { const r = await OS.mine(c, await seller(c, req)); if (r.open) await logAccess(c, 'read', 'provincial.lead', null); return r; })));
router.post('/origin/leads', route((req) => db(req, (c) => txn(c, async () => { const org = await inviter(c, req); await OS.needOpen(c); const r = await OS.add(c, org, req.body || {}); await logAccess(c, 'write', 'provincial.lead', r.lead_id); return r; })), 201));
router.post('/origin/leads/:id/link', route((req) => db(req, (c) => txn(c, async () => OS.link(c, await inviter(c, req), req.params.id, req.body || {}))), 201));
router.post('/origin/leads/:id/claim', route((req) => db(req, (c) => txn(c, async () => OS.claim(c, await chief(c, req), req.params.id))), 201));

module.exports = router;

