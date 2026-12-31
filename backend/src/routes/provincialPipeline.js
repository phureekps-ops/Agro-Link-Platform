const crypto = require('crypto');
const express = require('express');

const { logAccess } = require('../db/pool');
const { requireAuth, requireOrganizationOrStaff } = require('../middleware/auth');
const PV = require('../lib/provincial');
const CEO = require('../lib/provincialCeo');
const AC = require('../lib/provincialAccess');
const nationalIdLib = require('../lib/nationalId');

/**
 * พอร์ทัลตัวแทนจังหวัด ระยะ 3 ส่วนที่ 1 — ทีม + Pipeline ผู้มุ่งหวัง (db/grant_provincial_agent_p3.sql) · mount ที่ /agent
 *
 * ทีม (เจ้าของ + ผู้จัดการ · ผู้จัดการเพิ่ม/แก้ได้เฉพาะฝ่ายขายและผู้ดูอย่างเดียว)
 *   GET  /agent/team                          พนักงาน + ผลงาน (ผู้สมัครผ่านลิงก์ของตน · ผู้มุ่งหวังแยกขั้น · เปิดใช้งานแล้ว)
 *   POST /agent/team                          { full_name, national_id, role_code } → { member_id, login_code } (ส่งรหัสให้พนักงานเข้าสู่ระบบครั้งแรก)
 *   POST /agent/team/:id/role { role_code } · POST /agent/team/:id/deactivate (ลิงก์ชวนของคนนั้นปิดด้วย)
 *
 * Pipeline: ผู้มุ่งหวัง → นัดพบ → เสนอ → ตกลง → เปิดใช้งาน (ผูกองค์กรที่สมัครแล้วในจังหวัด) · ไม่สำเร็จ (พร้อมเหตุผล เปิดใหม่ได้)
 *   ฝ่ายขายเห็น/แก้เฉพาะรายที่ตนรับผิดชอบ · ผู้ดูอย่างเดียวเห็นทั้งหมด · เจ้าของ/ผู้จัดการแก้และมอบหมายได้ทั้งหมด
 *   GET  /agent/leads?province=&stage=&owner=me|none|<member_id>&q=   รายการ + จำนวนแยกขั้น + นัดที่ถึงกำหนด
 *   POST /agent/leads                         { province, name | directory_id, org_type?, contact_name?, phone?, district_code?, note?, owner_member_id?, next_action?, next_action_at? }
 *   GET  /agent/leads/:id                     รายละเอียด + กิจกรรม
 *   PUT  /agent/leads/:id                     แก้ข้อมูล · owner_member_id (มอบหมาย)
 *   POST /agent/leads/:id/stage               { stage, note?, lost_reason?, linked_org_id? }
 *   POST /agent/leads/:id/activities          { kind: call|visit|meeting|note, note, happened_at?, next_action?, next_action_at? }
 */
const OS = require('../lib/originSeller');
const router = express.Router();
router.use(['/team', '/leads'], requireAuth, requireOrganizationOrStaff);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { fail, db, route, agent, scope } = AC;
const STAGES = ['lead', 'meeting', 'proposal', 'agreement', 'activation', 'lost'];
const OPEN = ['lead', 'meeting', 'proposal', 'agreement'];
const STAGE_TH = { lead: 'ผู้มุ่งหวัง', meeting: 'นัดพบ', proposal: 'เสนอ', agreement: 'ตกลง', activation: 'เปิดใช้งาน', lost: 'ไม่สำเร็จ' };
const KIND_TH = { call: 'โทร', visit: 'เยี่ยม', meeting: 'ประชุม', note: 'บันทึก', stage: 'เปลี่ยนขั้น', assign: 'มอบหมาย' };
const MAX_STAFF = 50;
async function txn(c, fn) {
  await c.query('BEGIN');
  try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; }
}
const optText = (v, field, max) => {
  const t = PV.str(v);
  if (t.length > max) fail(400, 'invalid_input', { field });
  return t || null;
};
const optTime = (v, field) => {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime()) || d.getFullYear() < 2020 || d.getFullYear() > 2100) fail(400, 'invalid_input', { field });
  return d.toISOString();
};

/* ---------------------------------------------------------------- ทีม */
async function staffOf(c, orgId, memberId) {
  if (!UUID_RE.test(String(memberId || ''))) return null;
  return (await c.query(
    `SELECT m.member_id, m.full_name, m.status,
            (SELECT sr.role_code FROM identity.subject_role sr WHERE sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code LIKE 'agent.%' LIMIT 1) AS role_code
       FROM identity.organization_member m WHERE m.member_id = $1 AND m.org_id = $2 AND m.auth_subject_id IS NOT NULL`, [memberId, orgId],
  )).rows[0] || null;
}
/** ผู้จัดการแก้ได้เฉพาะฝ่ายขาย/ผู้ดูอย่างเดียว · เจ้าของแก้ได้ทุกบทบาท */
const canGrant = (me, role) => (me.role === 'owner' ? AC.STAFF_ROLES.includes(role) : ['agent.sales', 'agent.finance', 'agent.dock', 'agent.viewer'].includes(role));
/** ฝ่ายบัญชีใช้ได้หลังรัน grant_provincial_advisor_ad1.sql · ผู้ประสานงานตลาดหลังรัน grant_market_landing_ld1.sql */
const LATER = { 'agent.finance': 'advisor_not_ready', 'agent.dock': 'landing_not_ready' };
const later = async (c) => { const has = (await c.query('SELECT role_code FROM identity.role WHERE role_code = ANY($1::text[])', [Object.keys(LATER)])).rows.map((r) => r.role_code); return Object.keys(LATER).filter((r) => !has.includes(r)); };

router.get('/team', route((req) => db(req, async (c) => {
  const org = await agent(c, req, 'team');
  const rows = (await c.query(
    `SELECT m.member_id, m.full_name, m.status, m.created_at, sr.role_code,
            (SELECT count(*)::int FROM provincial.invite i WHERE i.member_id = m.member_id) AS invites,
            (SELECT count(*)::int FROM provincial.referral r JOIN provincial.invite i ON i.invite_id = r.invite_id WHERE i.member_id = m.member_id) AS signups,
            (SELECT count(*)::int FROM provincial.lead l WHERE l.agent_org_id = m.org_id AND l.owner_member_id = m.member_id AND l.stage IN ('lead', 'meeting', 'proposal', 'agreement')) AS leads_open,
            (SELECT count(*)::int FROM provincial.lead l WHERE l.agent_org_id = m.org_id AND l.owner_member_id = m.member_id AND l.stage = 'activation') AS activations,
            (SELECT count(*)::int FROM provincial.lead_activity a WHERE a.member_id = m.member_id AND a.kind IN ('call', 'visit', 'meeting') AND a.happened_at >= now() - interval '30 days') AS activities_30d
       FROM identity.organization_member m
       JOIN identity.subject_role sr ON sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code LIKE 'agent.%'
      WHERE m.org_id = $1 AND m.auth_subject_id IS NOT NULL ORDER BY (m.status = 'Active') DESC, m.created_at`, [org.org_id],
  )).rows.map((r) => ({ ...r, role_th: AC.ROLE_TH[r.role_code] || r.role_code }));
  await logAccess(c, 'read', 'identity.organization_member', null);
  const off = await later(c);
  return { team: rows, roles: AC.STAFF_ROLES.filter((r) => canGrant(org.me, r) && !off.includes(r)).map((r) => ({ role_code: r, role_th: AC.ROLE_TH[r] })), max: MAX_STAFF };
})));

router.post('/team', route((req) => db(req, (c) => txn(c, async () => {
  const org = await agent(c, req, 'team');
  const b = req.body || {};
  const name = PV.str(b.full_name);
  if (name.length < 3 || name.length > 120) fail(400, 'invalid_input', { field: 'full_name' });
  const nid = String(b.national_id || '').replace(/\D/g, '');
  if (nid.length !== 13) fail(400, 'invalid_input', { field: 'national_id' });
  const role = PV.str(b.role_code);
  if (!AC.STAFF_ROLES.includes(role)) fail(400, 'invalid_input', { field: 'role_code' });
  if (!canGrant(org.me, role)) fail(409, 'role_not_allowed');
  if (LATER[role] && (await later(c)).includes(role)) fail(503, LATER[role]);
  const n = (await c.query(`SELECT count(*)::int AS n FROM identity.organization_member WHERE org_id = $1 AND auth_subject_id IS NOT NULL AND status = 'Active'`, [org.org_id])).rows[0].n;
  if (n >= MAX_STAFF) fail(409, 'team_limit', { max: MAX_STAFF });
  const h = nationalIdLib.hash(nid);
  const dup = (await c.query(
    `SELECT 1 FROM identity.organization_member WHERE org_id = $1 AND national_id_hash = ANY($2::text[]) AND status = 'Active' AND auth_subject_id IS NOT NULL`,
    [org.org_id, nationalIdLib.candidates ? nationalIdLib.candidates(nid) : [h.hash]],
  )).rows[0];
  if (dup) fail(409, 'staff_exists');
  const login = `oidc|staff-${crypto.randomUUID()}`;
  const m = (await c.query(
    `INSERT INTO identity.organization_member (org_id, full_name, national_id_hash, role_in_org, auth_subject_id, status)
     VALUES ($1, $2, $3, 'Staff', $4, 'Active') RETURNING member_id`, [org.org_id, name, h.hash, login],
  )).rows[0];
  await nationalIdLib.markVersion(c, 'identity.organization_member', m.member_id, h.v);
  await c.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization_member', $1, $2)`, [m.member_id, role]);
  await logAccess(c, 'write', 'identity.organization_member', m.member_id);
  return { member_id: m.member_id, login_code: login, role_code: role };
})), 201));

async function editable(c, org, id) {
  const s = await staffOf(c, org.org_id, id);
  if (!s || !s.role_code) fail(404, 'staff_not_found');
  if (org.me.member_id === s.member_id) fail(409, 'cannot_change_self');
  if (!canGrant(org.me, s.role_code)) fail(409, 'role_not_allowed');
  return s;
}

router.post('/team/:id/role', route((req) => db(req, (c) => txn(c, async () => {
  const org = await agent(c, req, 'team');
  const s = await editable(c, org, req.params.id);
  const role = PV.str(req.body && req.body.role_code);
  if (!AC.STAFF_ROLES.includes(role)) fail(400, 'invalid_input', { field: 'role_code' });
  if (!canGrant(org.me, role)) fail(409, 'role_not_allowed');
  if (LATER[role] && (await later(c)).includes(role)) fail(503, LATER[role]);
  if (s.status !== 'Active') fail(409, 'staff_inactive');
  await c.query('SELECT identity.set_agent_staff_role($1, $2)', [s.member_id, role]);
  await logAccess(c, 'write', 'identity.organization_member', s.member_id);
  return { ok: true, role_code: role };
}))));

router.post('/team/:id/deactivate', route((req) => db(req, (c) => txn(c, async () => {
  const org = await agent(c, req, 'team');
  const s = await editable(c, org, req.params.id);
  await c.query('SELECT identity.deactivate_staff_member($1)', [s.member_id]);
  // ผู้มุ่งหวังของคนที่ออกกลับไปเป็น "ยังไม่มอบหมาย" · ลิงก์ชวนของคนนั้นปิด (ผู้สมัครเดิมยังนับให้ตัวแทน)
  const moved = (await c.query(
    `UPDATE provincial.lead SET owner_member_id = NULL, updated_at = now() WHERE agent_org_id = $1 AND owner_member_id = $2 AND stage IN ('lead', 'meeting', 'proposal', 'agreement') RETURNING lead_id`,
    [org.org_id, s.member_id],
  )).rows;
  for (const l of moved) {
    // eslint-disable-next-line no-await-in-loop
    await c.query(`INSERT INTO provincial.lead_activity (lead_id, kind, note, actor, member_id) VALUES ($1, 'assign', $2, $3, $4)`,
      [l.lead_id, `${s.full_name} พ้นจากทีม — ยังไม่มอบหมาย`, org.me.label, org.me.member_id]);
  }
  await c.query('UPDATE provincial.invite SET active = false WHERE member_id = $1', [s.member_id]);
  await logAccess(c, 'write', 'identity.organization_member', s.member_id);
  return { ok: true, status: 'Inactive', leads_unassigned: moved.length };
}))));

/* ---------------------------------------------------------------- Pipeline */
const LEAD_COLS = `l.lead_id, l.province_code, p.province_name_th, l.name, l.org_type, l.contact_name, l.phone, l.district_code, l.note, l.directory_id,
  l.stage, l.lost_reason, l.owner_member_id, om.full_name AS owner_name, l.next_action, l.next_action_at, l.linked_org_id, lo.org_name AS linked_org_name,
  l.activated_at, l.created_at, l.updated_at, l.stage_changed_at, l.created_by_member`;
const LEAD_FROM = `provincial.lead l JOIN registry.province p ON p.province_code = l.province_code
  LEFT JOIN identity.organization_member om ON om.member_id = l.owner_member_id
  LEFT JOIN identity.organization lo ON lo.org_id = l.linked_org_id`;
const decorate = (r) => ({ ...r, stage_th: STAGE_TH[r.stage], org_type_th: r.org_type ? PV.ORG_TYPE_TH[r.org_type] || r.org_type : null });
/** ฝ่ายขาย: เฉพาะรายที่ตนรับผิดชอบหรือสร้างเอง */
const seesAll = (me) => me.perms.includes('lead_view') || me.perms.includes('lead_all');
const canEdit = (me, l) => me.perms.includes('lead_all') || (me.perms.includes('lead_own') && (l.owner_member_id === me.member_id || (!l.owner_member_id && l.created_by_member === me.member_id)));

async function loadLead(c, org, id, { forUpdate = false, edit = false } = {}) {
  if (!UUID_RE.test(String(id))) fail(404, 'lead_not_found');
  const l = (await c.query(`SELECT * FROM provincial.lead WHERE lead_id = $1 AND agent_org_id = $2 ${forUpdate ? 'FOR UPDATE' : ''}`, [id, org.org_id])).rows[0];
  if (!l) fail(404, 'lead_not_found');
  if (!seesAll(org.me) && !canEdit(org.me, l)) fail(404, 'lead_not_found');
  if (edit && !canEdit(org.me, l)) fail(409, 'lead_not_yours');
  const live = (await PV.territories(c, org.org_id)).find((t) => t.province_code === l.province_code);
  if (edit && (!live || !PV.LIVE.includes(live.status))) fail(409, 'territory_suspended');
  return l;
}
async function assignable(c, org, memberId) {
  if (memberId === null || memberId === undefined || memberId === '') return null;
  const s = await staffOf(c, org.org_id, memberId);
  if (!s || s.status !== 'Active' || !['agent.manager', 'agent.sales'].includes(s.role_code)) fail(400, 'invalid_input', { field: 'owner_member_id' });
  return s;
}
const activity = (c, leadId, org, kind, extra = {}) => c.query(
  `INSERT INTO provincial.lead_activity (lead_id, kind, note, from_stage, to_stage, happened_at, actor, member_id)
   VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now()), $7, $8)`,
  [leadId, kind, extra.note || null, extra.from || null, extra.to || null, extra.at || null, org.me.label, org.me.member_id],
);

router.get('/leads', route((req) => db(req, async (c) => {
  const org = await agent(c, req, null);
  if (!org.me.perms.some((p) => ['lead_own', 'lead_view', 'lead_all'].includes(p))) fail(403, 'agent_permission_denied', { perm: 'lead_view' });
  const ts = await PV.territories(c, org.org_id);
  const args = [org.org_id];
  const where = ['l.agent_org_id = $1'];
  const prov = PV.str(req.query.province);
  if (prov) {
    if (!ts.some((t) => t.province_code === prov)) fail(404, 'province_not_assigned');
    args.push(prov); where.push(`l.province_code = $${args.length}`);
  } else {
    args.push(ts.map((t) => t.province_code)); where.push(`l.province_code = ANY($${args.length}::text[])`);
  }
  if (!seesAll(org.me)) { args.push(org.me.member_id); where.push(`(l.owner_member_id = $${args.length} OR (l.owner_member_id IS NULL AND l.created_by_member = $${args.length}))`); }
  const base = [...where];
  const baseArgs = [...args];
  const stage = PV.str(req.query.stage);
  if (stage) { if (!STAGES.includes(stage)) fail(400, 'invalid_input', { field: 'stage' }); args.push(stage); where.push(`l.stage = $${args.length}`); }
  const owner = PV.str(req.query.owner);
  if (owner === 'me') { args.push(org.me.member_id); where.push(`l.owner_member_id IS NOT DISTINCT FROM $${args.length}::uuid`); } else if (owner === 'none') where.push('l.owner_member_id IS NULL');
  else if (owner) { if (!UUID_RE.test(owner)) fail(400, 'invalid_input', { field: 'owner' }); args.push(owner); where.push(`l.owner_member_id = $${args.length}`); }
  const q = PV.str(req.query.q).slice(0, 80);
  if (q) { args.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`(l.name ILIKE $${args.length} OR l.contact_name ILIKE $${args.length})`); }
  const rows = (await c.query(
    `SELECT ${LEAD_COLS} FROM ${LEAD_FROM} WHERE ${where.join(' AND ')}
      ORDER BY (l.stage IN ('activation', 'lost')), l.next_action_at NULLS LAST, l.updated_at DESC LIMIT 500`, args,
  )).rows.map((r) => ({ ...decorate(r), can_edit: canEdit(org.me, r) }));
  const counts = (await c.query(
    `SELECT l.stage, count(*)::int AS n FROM provincial.lead l WHERE ${base.join(' AND ')} GROUP BY l.stage`, baseArgs,
  )).rows;
  const due = (await c.query(
    `SELECT count(*)::int AS n FROM provincial.lead l WHERE ${base.join(' AND ')} AND l.stage IN ('lead', 'meeting', 'proposal', 'agreement')
        AND l.next_action_at < (date_trunc('day', now() AT TIME ZONE 'Asia/Bangkok') + interval '1 day') AT TIME ZONE 'Asia/Bangkok'`, baseArgs,
  )).rows[0].n;
  const staff = seesAll(org.me) ? (await c.query(
    `SELECT m.member_id, m.full_name, sr.role_code FROM identity.organization_member m
       JOIN identity.subject_role sr ON sr.subject_type = 'organization_member' AND sr.subject_id = m.member_id AND sr.role_code IN ('agent.manager', 'agent.sales')
      WHERE m.org_id = $1 AND m.status = 'Active' AND m.auth_subject_id IS NOT NULL ORDER BY m.full_name`, [org.org_id],
  )).rows : [];
  await logAccess(c, 'read', 'provincial.lead', null);
  return { leads: rows, counts: Object.fromEntries(STAGES.map((s) => [s, (counts.find((x) => x.stage === s) || { n: 0 }).n])),
    due_today: due, stages: STAGES.map((s) => ({ stage: s, stage_th: STAGE_TH[s] })), staff, can_create: org.me.perms.some((p) => ['lead_own', 'lead_all'].includes(p)),
    can_assign: org.me.perms.includes('lead_all') };
})));

router.post('/leads', route((req) => db(req, (c) => txn(c, async () => {
  const b = req.body || {};
  const { org, t } = await scope(c, req, null);
  if (!org.me.perms.some((p) => ['lead_own', 'lead_all'].includes(p))) fail(403, 'agent_permission_denied', { perm: 'lead_own' });
  let name = PV.str(b.name);
  let orgType = optText(b.org_type, 'org_type', 40);
  let directoryId = null;
  let district = optText(b.district_code, 'district_code', 10);
  if (b.directory_id) {
    if (!UUID_RE.test(String(b.directory_id))) fail(400, 'invalid_input', { field: 'directory_id' });
    const d = (await c.query(`SELECT directory_id, coop_name, org_id FROM registry.coop_directory WHERE directory_id = $1 AND province_code = $2`, [b.directory_id, t.province_code])).rows[0];
    if (!d) fail(400, 'invalid_input', { field: 'directory_id' });
    if (d.org_id) fail(409, 'already_registered');
    directoryId = d.directory_id;
    name = name || d.coop_name;
    orgType = orgType || 'Cooperative';
  }
  if (name.length < 2 || name.length > 200) fail(400, 'invalid_input', { field: 'name' });
  if (orgType && !PV.ORG_TYPE_TH[orgType]) fail(400, 'invalid_input', { field: 'org_type' });
  if (district && !/^\d{4}$/.test(district)) fail(400, 'invalid_input', { field: 'district_code' });
  const phone = optText(b.phone, 'phone', 20);
  if (phone && !/^[0-9+\- ]{6,20}$/.test(phone)) fail(400, 'invalid_input', { field: 'phone' });
  let owner = org.me.kind === 'staff' && !org.me.perms.includes('lead_all') ? org.me.member_id : null;
  if (org.me.perms.includes('lead_all')) {
    if (b.owner_member_id !== undefined) owner = (await assignable(c, org, b.owner_member_id) || {}).member_id || null;
    else if (org.me.kind === 'staff') owner = org.me.member_id;
  }
  let l;
  try {
    l = (await c.query(
      `INSERT INTO provincial.lead (agent_org_id, province_code, name, org_type, contact_name, phone, district_code, note, directory_id, owner_member_id,
         next_action, next_action_at, created_by, created_by_member)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING lead_id`,
      [org.org_id, t.province_code, name, orgType, optText(b.contact_name, 'contact_name', 120), phone, district, optText(b.note, 'note', 1000), directoryId, owner,
        optText(b.next_action, 'next_action', 200), optTime(b.next_action_at, 'next_action_at'), org.me.label, org.me.member_id],
    )).rows[0];
  } catch (err) {
    if (err.code === '23505') fail(409, 'lead_exists');
    throw err;
  }
  await activity(c, l.lead_id, org, 'stage', { to: 'lead', note: directoryId ? 'เพิ่มจากทะเบียนสหกรณ์' : 'เพิ่มผู้มุ่งหวัง' });
  await logAccess(c, 'write', 'provincial.lead', l.lead_id);
  return { lead_id: l.lead_id };
})), 201));

router.get('/leads/:id', route((req) => db(req, async (c) => {
  const org = await agent(c, req, null);
  const raw = await loadLead(c, org, req.params.id);
  const l = (await c.query(`SELECT ${LEAD_COLS} FROM ${LEAD_FROM} WHERE l.lead_id = $1`, [raw.lead_id])).rows[0];
  const acts = (await c.query(
    `SELECT a.activity_id, a.kind, a.note, a.from_stage, a.to_stage, a.happened_at, a.member_id, m.full_name AS member_name, a.actor
       FROM provincial.lead_activity a LEFT JOIN identity.organization_member m ON m.member_id = a.member_id
      WHERE a.lead_id = $1 ORDER BY a.happened_at DESC, a.activity_id DESC LIMIT 200`, [raw.lead_id],
  )).rows.map((a) => ({ ...a, kind_th: KIND_TH[a.kind], by: a.member_name || (a.actor.startsWith('org:') ? 'เจ้าของบัญชี' : '') }));
  await logAccess(c, 'read', 'provincial.lead', raw.lead_id);
  return { lead: { ...decorate(l), can_edit: canEdit(org.me, raw) }, activities: acts };
})));

router.put('/leads/:id', route((req) => db(req, (c) => txn(c, async () => {
  const org = await agent(c, req, null);
  const l = await loadLead(c, org, req.params.id, { forUpdate: true, edit: true });
  const b = req.body || {};
  const set = {};
  if (b.name !== undefined) { const n = PV.str(b.name); if (n.length < 2 || n.length > 200) fail(400, 'invalid_input', { field: 'name' }); set.name = n; }
  if (b.org_type !== undefined) { const v = optText(b.org_type, 'org_type', 40); if (v && !PV.ORG_TYPE_TH[v]) fail(400, 'invalid_input', { field: 'org_type' }); set.org_type = v; }
  if (b.contact_name !== undefined) set.contact_name = optText(b.contact_name, 'contact_name', 120);
  if (b.phone !== undefined && (PV.str(b.phone) || null) !== l.phone) OS.guard(l, 'phone'); else OS.guard(l, 'note');
  if (l.consent === 'refused' && (b.contact_name || b.note || b.next_action)) OS.guard(l, 'contact');
  if (b.phone !== undefined) { const v = optText(b.phone, 'phone', 20); if (v && !/^[0-9+\- ]{6,20}$/.test(v)) fail(400, 'invalid_input', { field: 'phone' }); set.phone = v; }
  if (b.district_code !== undefined) { const v = optText(b.district_code, 'district_code', 10); if (v && !/^\d{4}$/.test(v)) fail(400, 'invalid_input', { field: 'district_code' }); set.district_code = v; }
  if (b.note !== undefined) set.note = optText(b.note, 'note', 1000);
  if (b.next_action !== undefined) set.next_action = optText(b.next_action, 'next_action', 200);
  if (b.next_action_at !== undefined) set.next_action_at = optTime(b.next_action_at, 'next_action_at');
  let assigned = null;
  if (b.owner_member_id !== undefined && (b.owner_member_id || null) !== l.owner_member_id) {
    if (!org.me.perms.includes('lead_all')) fail(409, 'cannot_assign');
    assigned = await assignable(c, org, b.owner_member_id);
    set.owner_member_id = assigned ? assigned.member_id : null;
  }
  const keys = Object.keys(set);
  if (!keys.length) return { ok: true, unchanged: true };
  await c.query(`UPDATE provincial.lead SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE lead_id = $1`, [l.lead_id, ...keys.map((k) => set[k])]);
  if ('owner_member_id' in set) await activity(c, l.lead_id, org, 'assign', { note: assigned ? `มอบหมายให้ ${assigned.full_name}` : 'ยกเลิกการมอบหมาย' });
  await logAccess(c, 'write', 'provincial.lead', l.lead_id);
  return { ok: true };
}))));

router.post('/leads/:id/stage', route((req) => db(req, (c) => txn(c, async () => {
  const org = await agent(c, req, null);
  const l = await loadLead(c, org, req.params.id, { forUpdate: true, edit: true });
  const b = req.body || {};
  const to = PV.str(b.stage);
  if (!STAGES.includes(to)) fail(400, 'invalid_input', { field: 'stage' });
  if (to === l.stage) fail(409, 'same_stage');
  if (l.stage === 'activation') fail(409, 'lead_activated');
  if (l.stage === 'lost' && to !== 'lead') fail(409, 'reopen_to_lead_first');
  OS.guard(l, 'contact');
  const note = optText(b.note, 'note', 1000);
  const set = { stage: to, lost_reason: null, linked_org_id: null, activated_at: null };
  if (to === 'lost') {
    const why = PV.str(b.lost_reason);
    if (why.length < 2 || why.length > 300) fail(400, 'invalid_input', { field: 'lost_reason' });
    set.lost_reason = why;
  }
  if (to === 'activation') {
    if (!UUID_RE.test(String(b.linked_org_id || ''))) fail(400, 'invalid_input', { field: 'linked_org_id' });
    const p = await PV.province(c, l.province_code); const mine = CEO.filterOf((await PV.territories(c, org.org_id)).find((x) => x.province_code === p.province_code));
    const o = (await c.query(`SELECT org_id, org_name FROM identity.organization WHERE org_id = $1 AND region_code = $2 AND org_type <> 'ProvincialAgent' AND ${mine ? CEO.inTerritory('organization', 'org_id', '$3') : '$3::uuid IS NULL'}`,
      [b.linked_org_id, p.iso_code, mine])).rows[0]; // จังหวัดหลาย CEO: ผูกได้เฉพาะสมาชิกของตน
    if (!o) fail(400, 'invalid_input', { field: 'linked_org_id' });
    set.linked_org_id = o.org_id;
    set.activated_at = new Date().toISOString();
    set.next_action = null;
    set.next_action_at = null;
  }
  try {
    await c.query(
      `UPDATE provincial.lead SET ${Object.keys(set).map((k, i) => `${k} = $${i + 2}`).join(', ')}, stage_changed_at = now(), updated_at = now() WHERE lead_id = $1`,
      [l.lead_id, ...Object.values(set)],
    );
  } catch (err) {
    if (err.code === '23505') fail(409, to === 'activation' ? 'org_already_linked' : 'lead_exists');
    throw err;
  }
  await activity(c, l.lead_id, org, 'stage', { from: l.stage, to, note: [note, set.lost_reason].filter(Boolean).join(' · ') || null });
  await logAccess(c, 'write', 'provincial.lead', l.lead_id);
  return { ok: true, stage: to, stage_th: STAGE_TH[to] };
}))));

router.post('/leads/:id/activities', route((req) => db(req, (c) => txn(c, async () => {
  const org = await agent(c, req, null);
  const l = await loadLead(c, org, req.params.id, { forUpdate: true, edit: true });
  const b = req.body || {};
  const kind = PV.str(b.kind);
  if (!['call', 'visit', 'meeting', 'note'].includes(kind)) fail(400, 'invalid_input', { field: 'kind' });
  OS.guard(l, 'contact');
  const note = PV.str(b.note);
  if (note.length < 2 || note.length > 1000) fail(400, 'invalid_input', { field: 'note' });
  const at = optTime(b.happened_at, 'happened_at');
  if (at && new Date(at).getTime() > Date.now() + 5 * 60e3) fail(400, 'invalid_input', { field: 'happened_at' });
  await activity(c, l.lead_id, org, kind, { note, at });
  const set = [];
  const args = [l.lead_id];
  if (b.next_action !== undefined) { args.push(optText(b.next_action, 'next_action', 200)); set.push(`next_action = $${args.length}`); }
  if (b.next_action_at !== undefined) { args.push(optTime(b.next_action_at, 'next_action_at')); set.push(`next_action_at = $${args.length}`); }
  await c.query(`UPDATE provincial.lead SET ${[...set, 'updated_at = now()'].join(', ')} WHERE lead_id = $1`, args);
  await logAccess(c, 'write', 'provincial.lead', l.lead_id);
  return { ok: true };
})), 201));

module.exports = router;
module.exports.STAGE_TH = STAGE_TH;
