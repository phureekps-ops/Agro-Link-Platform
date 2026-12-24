/**
 * ระบบสมาชิกระดับประเทศ ช่วง 3 — ส่งต่อและติดตามสมาชิกใหม่ (db/grant_national_member_m3.sql)
 *   หน่วยงานดูแล = พันธมิตรที่มีเขตใช้งานในจังหวัดหลักของสมาชิก · ไม่มี = คิวส่วนกลาง (office 'hq')
 *   พันธมิตร: เห็นเฉพาะสมาชิกในเขตของตน · บุคคลเห็นเมื่อยินยอม partner_contact (ไม่ยินยอม = นับจำนวนอย่างเดียว)
 *     องค์กรเห็นชื่อได้ (เหมือนแท็บองค์กรในจังหวัด) แต่ผู้ติดต่อและเบอร์ต้องยินยอม · เปิดดูเบอร์ทีละรายและบันทึกทุกครั้ง
 *   คิวส่วนกลาง เหตุผลที่ส่งมา (reason):
 *     no_partner จังหวัดยังไม่มีพันธมิตร · business ประเภทธุรกิจที่ยังไม่มีบัญชีรองรับ (M16 M18)
 *     unassigned จังหวัดที่มีหลาย CEO และส่วนกลางยังไม่ได้ยืนยันผู้ดูแล (lib/provincialCeo.js)
 *     no_consent ไม่ยินยอมให้พันธมิตรติดต่อ · late พันธมิตรยังไม่ติดต่อเกิน LATE_DAYS วัน
 *   ขั้น: new ยังไม่ติดต่อ → contacted → introduced แนะนำบริการแล้ว → ready ตรวจสอบตัวตนแล้ว (ระบบเลื่อนเอง) · closed หยุดติดตาม
 */
const PV = require('./provincial');
const CEO = require('./provincialCeo');
const M = require('./nationalMember');
const C = require('./memberCatalog');
const mail = require('./workosNotify');
const { noJit } = require('./memberTxn');

const { fail } = M;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LATE_DAYS = 3;
const PAGE = 50;
const STAGE_TH = { new: 'ยังไม่ติดต่อ', contacted: 'ติดต่อแล้ว', introduced: 'แนะนำบริการแล้ว', ready: 'ตรวจสอบตัวตนแล้ว', closed: 'หยุดติดตาม' };
const REASON_TH = { no_partner: 'จังหวัดยังไม่มี CEO', unassigned: 'รอยืนยัน CEO ที่ดูแล', business: 'ประเภทธุรกิจที่ทีมงานต้องติดต่อกลับ', no_consent: 'ไม่ได้ยินยอมให้ CEO จังหวัดติดต่อ', late: `CEO จังหวัดยังไม่ติดต่อเกิน ${LATE_DAYS} วัน` };
const CONTACT_KINDS = ['call', 'visit', 'line', 'meeting', 'note'];
const KIND_TH = { call: 'โทร', visit: 'เยี่ยม', line: 'LINE', meeting: 'นัดพบ', note: 'บันทึก', assign: 'มอบหมาย', introduced: 'แนะนำบริการแล้ว', closed: 'หยุดติดตาม', reopened: 'กลับมาติดตาม', phone_viewed: 'เปิดดูเบอร์', training: 'อบรม' };
const NEEDS_HQ = C.BUSINESS.filter((b) => b.org === null).map((b) => b.code);
const END_OF_TODAY = `(date_trunc('day', now() AT TIME ZONE 'Asia/Bangkok') + interval '1 day') AT TIME ZONE 'Asia/Bangkok'`;

const ready = (c) => M.ready(c, 'membership.follow_up');
const optText = (v, field, max) => { const t = PV.str(v); if (t.length > max) fail(400, 'invalid_input', { field }); return t || null; };
const optTime = (v, field) => {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(v); if (Number.isNaN(d.getTime()) || d.getFullYear() < 2020 || d.getFullYear() > 2100) fail(400, 'invalid_input', { field });
  return d.toISOString();
};

/**
 * ctx ของผู้ทำงาน
 *   พันธมิตร { office: org_id, orgId, isos: [...], staffId, actor, name, all, work, assign }
 *   ส่วนกลาง { office: 'hq', orgId: null, admin, adminName, actor, name, all: true, work: true, assign: false }
 */
/** สมาชิกทุกรายที่หน่วยงานนี้มองเห็นได้ (CTE ชื่อ q) — จุดเดียวที่กำหนดขอบเขต ทุกคำขอผ่านที่นี่ */
function scoped(ctx, memberId = null) {
  const O = ctx.owner; const args = [ctx.office, NEEDS_HQ]; const hq = ctx.office === 'hq'; const where = [];
  if (memberId) { args.push(memberId); where.push(`v.member_id = $${args.length}`); }
  if (!hq) { args.push(ctx.isos); where.push(`v.region_code = ANY($${args.length}::text[]) AND ${O.id}::text = $1`); }
  const sql = `q AS (SELECT z.*, CASE WHEN z.closed_at IS NOT NULL THEN 'closed' WHEN z.verification = 'verified' AND NOT (${hq} AND z.needs_hq) THEN 'ready'
              WHEN z.introduced_at IS NOT NULL THEN 'introduced' WHEN z.first_contact_at IS NOT NULL THEN 'contacted' ELSE 'new' END AS stage
      FROM (
      SELECT v.member_id, v.member_code, v.member_type, v.display_name, v.contact_name, v.region_code, v.province_name_th, v.district_code, v.created_at, v.source, v.accounts, v.org_types, v.has_farmer, v.verification,
             k.ok AS consented, b.needs_hq, b.codes AS business_codes, ${O.id} AS partner_id, ${O.name} AS partner_name,
             f.next_action, f.next_action_at, f.first_contact_at, f.last_contact_at, f.introduced_at, f.closed_at, f.closed_reason, f.owner_admin, f.owner_admin_name,
             ${ctx.training ? `tn.need AS training_need, ta.attended_at AS trained_at, CASE WHEN tn.need IS NOT NULL AND (ta.attended_at IS NULL OR tn.updated_at > ta.attended_at) THEN tn.need = 'want' ELSE COALESCE(ta.result = 'needs_help', false) END` : 'NULL::text AS training_need, NULL::timestamptz AS trained_at, false'} AS wants_training,
             s.member_id AS owner_staff_id, s.full_name AS owner_staff_name,
             CASE WHEN ${O.open} THEN 'unassigned' WHEN ${O.id} IS NULL THEN 'no_partner' WHEN b.needs_hq THEN 'business' WHEN NOT k.ok THEN 'no_consent'
                  WHEN pf.first_contact_at IS NULL AND pf.introduced_at IS NULL AND pf.closed_at IS NULL AND v.verification <> 'verified' AND ${O.since} < now() - interval '${LATE_DAYS} days' THEN 'late' END AS reason
        FROM membership.v_member v
        ${O.sql}
        LEFT JOIN membership.follow_up f ON f.member_id = v.member_id AND f.office = $1
        LEFT JOIN membership.follow_up pf ON pf.member_id = v.member_id AND pf.office = ${O.id}::text
        LEFT JOIN identity.organization_member s ON s.member_id = f.owner_staff_id AND s.org_id = f.agent_org_id AND s.status = 'Active'
              AND EXISTS (SELECT 1 FROM identity.subject_role sr WHERE sr.subject_type = 'organization_member' AND sr.subject_id = s.member_id AND sr.role_code IN ('agent.manager', 'agent.sales'))
        ${ctx.training ? `LEFT JOIN membership.training_need tn ON tn.member_id = v.member_id
        LEFT JOIN LATERAL (SELECT e.attended_at, e.result FROM membership.training_entry e WHERE e.member_id = v.member_id AND e.attended_at IS NOT NULL ORDER BY e.attended_at DESC LIMIT 1) ta ON true` : ''}
        CROSS JOIN LATERAL (SELECT COALESCE((SELECT x.granted AND x.version = cp.version FROM membership.consent x JOIN membership.consent_purpose cp ON cp.purpose = x.purpose
                    WHERE x.member_id = v.member_id AND x.purpose = 'partner_contact' ORDER BY x.consent_id DESC LIMIT 1), false) AS ok) k
        CROSS JOIN LATERAL (SELECT COALESCE(bool_or(mb.code = ANY($2::text[])), false) AS needs_hq, array_agg(mb.code ORDER BY mb.code) AS codes FROM membership.member_business mb WHERE mb.member_id = v.member_id AND mb.removed_at IS NULL) b
       WHERE v.status = 'active' AND v.source <> 'legacy' AND NOT v.demo AND NOT v.is_agent AND (v.open_accounts > 0 OR v.accounts = 0)${where.map((w) => ` AND ${w}`).join('')}) z)`;
  // สิ่งที่แสดงเป็นรายชื่อได้: พันธมิตรไม่เห็นบุคคลที่ไม่ยินยอม · ฝ่ายขายเห็นรายของตนและรายที่ยังไม่มีผู้รับผิดชอบ
  const visible = [];
  if (!hq) {
    visible.push(`(q.consented OR q.member_type = 'organization')`);
    if (!ctx.all) { args.push(ctx.staffId); visible.push(`(q.owner_staff_id IS NULL OR q.owner_staff_id = $${args.length})`); }
  }
  return { sql, args, visible };
}
const and = (list) => (list.length ? `WHERE ${list.join(' AND ')}` : '');

/** ข้อมูลที่ส่งออก · ไม่มีเบอร์ (ขอเปิดดูทีละราย) */
function view(ctx, r) {
  const hq = ctx.office === 'hq'; const open = hq || r.consented;
  const codes = r.business_codes || [];
  return {
    member_id: r.member_id, member_code: r.member_code, member_type: r.member_type, name: r.display_name, contact_name: open ? r.contact_name : null, region_code: r.region_code, province: r.province_name_th, district_code: r.district_code,
    created_at: r.created_at, source: r.source, activated: r.accounts > 0, verification: r.verification, consented: r.consented,
    businesses: codes.length ? codes.map((x) => C.BY_CODE.get(x).th) : [...(r.has_farmer ? ['เกษตรกร'] : []), ...(r.org_types || []).map(M.orgTh)],
    stage: r.stage, stage_th: STAGE_TH[r.stage], next_action: r.next_action, next_action_at: r.next_action_at, last_contact_at: r.last_contact_at, closed_reason: r.closed_reason,
    training: { need: r.training_need, wants: r.wants_training, trained_at: r.trained_at },
    owner: hq ? (r.owner_admin ? { id: r.owner_admin, name: r.owner_admin_name, me: r.owner_admin === ctx.actor } : null) : (r.owner_staff_id ? { id: r.owner_staff_id, name: r.owner_staff_name, me: r.owner_staff_id === ctx.staffId } : null),
    ...(hq ? { reason: r.reason, reason_th: REASON_TH[r.reason] || null, partner_name: r.partner_name } : {}),
    can_work: canWork(ctx, r), can_call: canWork(ctx, r) && open,
  };
}
const canWork = (ctx, r) => ctx.work && (ctx.all || r.owner_staff_id === ctx.staffId);

// ---------------------------------------------------------------- อ่าน
async function summary(c, ctx) {
  const { sql, args, visible } = scoped(ctx); if (ctx.office === 'hq') visible.push('q.reason IS NOT NULL');
  return (await noJit(c, () => c.query(`WITH ${sql} SELECT count(*) FILTER (WHERE q.stage = 'new')::int AS new, count(*) FILTER (WHERE q.stage <> 'closed' AND q.next_action_at < ${END_OF_TODAY})::int AS due FROM q ${and(visible)}`, args))).rows[0];
}
async function list(c, ctx, query) {
  const hq = ctx.office === 'hq'; const { sql, args, visible } = scoped(ctx); const where = [...visible];
  const add = (cond, v) => { args.push(v); where.push(cond.replace(/\?/g, `$${args.length}`)); };
  const region = PV.str(query.region); if (hq && region === 'none') where.push('q.region_code IS NULL'); else if (hq && region) add('q.region_code = ?', region);
  const reason = PV.str(query.reason);
  if (hq) { if (REASON_TH[reason]) add('q.reason = ?', reason); else if (reason !== 'all') where.push('q.reason IS NOT NULL'); }
  // ช่วง 5: รายชื่อที่มาจากลิงก์แนะนำของพันธมิตรรายนี้ (ส่วนกลาง = ลิงก์ใดก็ได้)
  const invite = PV.str(query.invite);
  if (invite) {
    if (!UUID_RE.test(invite) || !(await require('./referral').ready(c)) || !(await c.query('SELECT 1 FROM provincial.invite WHERE invite_id = $1 AND ($2::uuid IS NULL OR agent_org_id = $2) AND ($3 OR is_default OR member_id = $4::uuid)', [invite, ctx.orgId, ctx.all, ctx.staffId || null])).rowCount) fail(404, 'invite_not_found'); // eslint-disable-line global-require
    add('q.member_id IN (SELECT i.member_id FROM membership.v_invitee i WHERE i.invite_id = ?::uuid)', invite);
  }
  const q = PV.str(query.q).slice(0, 80);
  if (q) { const digits = q.replace(/\D/g, ''); if (/^AGL/i.test(q) || /^[\d\s-]{4,}$/.test(q)) add(`replace(q.member_code, '-', '') LIKE ?`, `AGL${digits}%`); else add(`q.display_name ILIKE ?`, `%${q.replace(/[%_\\]/g, '\\$&')}%`); }
  const owner = PV.str(query.owner); const col = hq ? 'q.owner_admin' : 'q.owner_staff_id::text';
  if (owner === 'none') where.push(`${col} IS NULL`); else if (owner === 'me') add(`${col} = ?::text`, hq ? ctx.actor : ctx.staffId); else if (owner) { if (hq || !UUID_RE.test(owner)) fail(400, 'invalid_input', { field: 'owner' }); add(`${col} = ?`, owner); }
  const base = and(where); const stage = PV.str(query.stage) || 'open'; const due = `w.stage <> 'closed' AND w.next_action_at < ${END_OF_TODAY}`; let pick = 'true';
  if (stage === 'due') pick = due; else if (stage === 'training') pick = `w.wants_training AND w.stage <> 'closed'`; else if (stage === 'open') pick = `w.stage IN ('new', 'contacted', 'introduced')`; else if (STAGE_TH[stage]) { args.push(stage); pick = `w.stage = $${args.length}`; } else if (stage !== 'all') fail(400, 'invalid_input', { field: 'stage' });
  const page = Math.min(Math.max(parseInt(query.page, 10) || 1, 1), 2000); args.push(PAGE, (page - 1) * PAGE);
  // คำนวณขอบเขตครั้งเดียว แล้วนับและตัดหน้าจากชุดเดียวกัน
  const got = (await noJit(c, () => c.query(
    `WITH ${sql.replace('q AS (', 'q AS MATERIALIZED (')}, w AS MATERIALIZED (SELECT q.* FROM q ${base})
     SELECT (SELECT json_object_agg(g.stage, g.n) FROM (SELECT stage, count(*)::int AS n FROM w GROUP BY stage) g) AS counts, (SELECT count(*)::int FROM w WHERE ${due}) AS due,
            (SELECT count(*)::int FROM w WHERE w.wants_training AND w.stage <> 'closed') AS training, (SELECT count(*)::int FROM w WHERE ${pick}) AS total, (SELECT count(*)::int FROM q WHERE NOT q.consented AND q.member_type = 'individual') AS hidden,
            (SELECT json_agg(r) FROM (SELECT w.* FROM w WHERE ${pick} ORDER BY (${due}) DESC NULLS LAST, (w.stage = 'new') DESC, w.next_action_at NULLS LAST, w.created_at, w.member_id LIMIT $${args.length - 1} OFFSET $${args.length}) r) AS rows`, args))).rows[0];
  const keys = Object.keys(STAGE_TH); const n = (k) => (got.counts || {})[k] || 0;
  return { members: (got.rows || []).map((r) => view(ctx, r)), counts: Object.fromEntries(keys.map((k) => [k, n(k)])), due: got.due, wants_training: ctx.training ? got.training : null, total: got.total, page, page_size: PAGE, stages: keys.map((k) => ({ stage: k, stage_th: STAGE_TH[k] })), ...(hq ? { reasons: Object.entries(REASON_TH).map(([k, th]) => ({ reason: k, th })) } : { hidden: got.hidden }) };
}
/** สมาชิกหนึ่งรายที่หน่วยงานนี้ดูแล · นอกขอบเขต = ไม่พบ (ไม่บอกว่ามีอยู่) */
async function one(c, ctx, id, { work = false } = {}) {
  if (!UUID_RE.test(String(id))) fail(404, 'member_not_found');
  const { sql, args, visible } = scoped(ctx, id);
  const r = (await c.query(`WITH ${sql} SELECT q.* FROM q ${and(visible)}`, args)).rows[0];
  if (!r) fail(404, 'member_not_found');
  if (work && !ctx.work) fail(403, 'agent_permission_denied', { perm: 'lead_own' });
  if (work && !canWork(ctx, r)) fail(409, 'claim_first');
  return r;
}
async function detail(c, ctx, id) {
  const r = await one(c, ctx, id); const hq = ctx.office === 'hq';
  const contacts = (await c.query(
    `SELECT x.contact_id, x.kind, x.note, x.happened_at, x.actor_name, x.office, o.org_name AS office_name FROM membership.contact x LEFT JOIN identity.organization o ON o.org_id::text = x.office AND x.office <> 'hq'
      WHERE x.member_id = $1${hq ? '' : ' AND x.office = $2'} ORDER BY x.happened_at DESC, x.contact_id DESC LIMIT 200`, hq ? [id] : [id, ctx.office])).rows
    .map((x) => ({ contact_id: x.contact_id, kind: x.kind, kind_th: KIND_TH[x.kind], note: x.note, happened_at: x.happened_at, by: x.actor_name, ...(hq ? { office: x.office === 'hq' ? 'ส่วนกลาง' : x.office_name } : {}) }));
  const interests = (await c.query('SELECT code FROM membership.member_interest WHERE member_id = $1 AND removed_at IS NULL ORDER BY code', [id])).rows.map((x) => (C.INTERESTS.find((i) => i.code === x.code) || { th: x.code }).th);
  return { member: { ...view(ctx, r), interests, services: await services(c, r) }, contacts, trainings: ctx.training ? await trainings(c, id) : [] };
}

/** บริการที่ควรแนะนำสมาชิกรายนี้ และสถานะการเปิดใช้ (ช่วง 4) */
async function services(c, r) {
  const S = require('./memberSignup'); // eslint-disable-line global-require
  const chosen = (await c.query('SELECT code FROM membership.member_interest WHERE member_id = $1 AND removed_at IS NULL', [r.member_id])).rows.map((x) => x.code);
  return C.recommend(await S.businesses(c, r), chosen).map(({ code, th, status, chosen: want }) => ({ code, th, status, chosen: want }));
}
const trainings = async (c, id) => (await c.query(
  `SELECT t.title, t.starts_at, e.attended_at, e.result, e.result_note FROM membership.training_entry e JOIN membership.training t USING (training_id) WHERE e.member_id = $1 AND e.cancelled_at IS NULL AND t.cancelled_at IS NULL ORDER BY t.starts_at DESC LIMIT 20`, [id])).rows;
/** ความต้องการของสมาชิกใหม่ในขอบเขตของหน่วยงาน — จำนวนอย่างเดียว รวมผู้ที่ไม่ยินยอมให้ติดต่อ */
async function demand(c, ctx) {
  const { sql, args } = scoped(ctx);
  const r = (await c.query(`WITH ${sql.replace('q AS (', 'q AS MATERIALIZED (')} SELECT (SELECT count(*)::int FROM q) AS members, (SELECT count(*)::int FROM q WHERE wants_training) AS wants_training, (SELECT count(*)::int FROM q WHERE accounts = 0) AS not_activated,
      (SELECT json_object_agg(code, n) FROM (SELECT i.code, count(*)::int AS n FROM q JOIN membership.member_interest i USING (member_id) WHERE i.removed_at IS NULL GROUP BY 1) x) AS interests,
      (SELECT json_object_agg(code, n) FROM (SELECT b.code, count(*)::int AS n FROM q JOIN membership.member_business b USING (member_id) WHERE b.removed_at IS NULL GROUP BY 1) x) AS businesses`, args)).rows[0];
  const rank = (o, name) => Object.entries(o || {}).map(([code, n]) => ({ code, th: name(code), n })).sort((a, b) => b.n - a.n);
  return { members: r.members, wants_training: r.wants_training, not_activated: r.not_activated, interests: rank(r.interests, (k) => (C.INTERESTS.find((i) => i.code === k) || { th: k }).th), businesses: rank(r.businesses, (k) => C.BY_CODE.get(k).th) };
}

// ---------------------------------------------------------------- ทำงาน (เรียกในธุรกรรม)
async function save(c, ctx, id, set) {
  const keys = Object.keys(set);
  await c.query(`INSERT INTO membership.follow_up (member_id, office, agent_org_id) VALUES ($1, $2, $3) ON CONFLICT (member_id, office) DO NOTHING`, [id, ctx.office, ctx.orgId]);
  await c.query(`UPDATE membership.follow_up SET ${[...keys.map((k, i) => `${k} = $${i + 3}`), 'updated_at = now()'].join(', ')} WHERE member_id = $1 AND office = $2`, [id, ctx.office, ...keys.map((k) => set[k])]);
}
const log = (c, ctx, id, kind, note = null, at = null) => c.query(`INSERT INTO membership.contact (member_id, office, kind, note, happened_at, actor, actor_name) VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, now()), $6, $7)`, [id, ctx.office, kind, note, at, ctx.actor, ctx.name]);
const lock = (c, ctx, id) => c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`followup:${ctx.office}:${id}`]);

/** รับเรื่องเอง: ฝ่ายขายรับได้เฉพาะรายที่ยังไม่มีผู้รับผิดชอบ · ส่วนกลางรับต่อจากคนอื่นได้ */
async function claim(c, ctx, id) {
  await lock(c, ctx, id);
  if (!ctx.work) fail(403, 'agent_permission_denied', { perm: 'lead_own' });
  const r = await one(c, { ...ctx, all: true }, id);
  if (ctx.office === 'hq') await save(c, ctx, id, { owner_admin: ctx.actor, owner_admin_name: ctx.name });
  else { if (!ctx.staffId) fail(409, 'assign_staff'); if (r.owner_staff_id && r.owner_staff_id !== ctx.staffId && !ctx.all) fail(409, 'already_claimed'); await save(c, ctx, id, { owner_staff_id: ctx.staffId }); }
  await log(c, ctx, id, 'assign', 'รับเรื่องเอง');
}
/** มอบหมายพนักงาน (เจ้าของ/ผู้จัดการ) · staff = null คือยกเลิก */
async function assign(c, ctx, id, staff) {
  if (!ctx.assign) fail(409, 'cannot_assign');
  await lock(c, ctx, id); await one(c, ctx, id);
  await save(c, ctx, id, { owner_staff_id: staff ? staff.member_id : null }); await log(c, ctx, id, 'assign', staff ? `มอบหมายให้ ${staff.full_name}` : 'ยกเลิกการมอบหมาย');
}
/** เบอร์โทร: ต้องเป็นผู้รับผิดชอบ และสมาชิกยังยินยอมอยู่ · บันทึกทุกครั้ง */
async function phone(c, ctx, id) {
  const r = await one(c, ctx, id, { work: true }); if (ctx.office !== 'hq' && !r.consented) fail(409, 'contact_not_consented');
  const v = (await c.query('SELECT membership.contact_phone($1) AS p', [id])).rows[0].p; if (!v) fail(404, 'no_phone');
  await log(c, ctx, id, 'phone_viewed'); return { phone: /^\+66\d{8,9}$/.test(v) ? `0${v.slice(3)}` : v };
}
async function contact(c, ctx, id, b) {
  await lock(c, ctx, id); const r = await one(c, ctx, id, { work: true }); if (r.closed_at) fail(409, 'follow_up_closed');
  if (!CONTACT_KINDS.includes(b.kind)) fail(400, 'invalid_input', { field: 'kind' });
  const note = PV.str(b.note); if (note.length < 2 || note.length > 1000) fail(400, 'invalid_input', { field: 'note' });
  const at = optTime(b.happened_at, 'happened_at'); if (at && new Date(at).getTime() > Date.now() + 5 * 60e3) fail(400, 'invalid_input', { field: 'happened_at' });
  if (b.introduced !== undefined && typeof b.introduced !== 'boolean') fail(400, 'invalid_input', { field: 'introduced' });
  const set = {}; const when = at || new Date().toISOString();
  if (b.kind !== 'note') { set.first_contact_at = r.first_contact_at && new Date(r.first_contact_at) < new Date(when) ? r.first_contact_at : when; set.last_contact_at = r.last_contact_at && new Date(r.last_contact_at) > new Date(when) ? r.last_contact_at : when; }
  // บันทึกใหม่ = นัดเดิมจบแล้ว ใช้นัดที่กรอกมา (ว่าง = ไม่มีนัดค้าง)
  if (b.kind !== 'note' || b.next_action !== undefined || b.next_action_at !== undefined) { set.next_action = optText(b.next_action, 'next_action', 200); set.next_action_at = optTime(b.next_action_at, 'next_action_at'); if (set.next_action && !set.next_action_at) fail(400, 'invalid_input', { field: 'next_action_at' }); }
  if (b.introduced && !r.introduced_at) set.introduced_at = when;
  await save(c, ctx, id, set); await log(c, ctx, id, b.kind, note, at); if (set.introduced_at) await log(c, ctx, id, 'introduced', null, at);
}
async function close(c, ctx, id, b) {
  await lock(c, ctx, id); const r = await one(c, ctx, id, { work: true });
  if (b.closed === true) {
    if (r.closed_at) fail(409, 'follow_up_closed'); const why = PV.str(b.reason); if (why.length < 2 || why.length > 300) fail(400, 'invalid_input', { field: 'reason' });
    await save(c, ctx, id, { closed_at: new Date().toISOString(), closed_reason: why, next_action: null, next_action_at: null }); await log(c, ctx, id, 'closed', why);
  } else if (b.closed === false) { if (!r.closed_at) fail(409, 'follow_up_open'); await save(c, ctx, id, { closed_at: null, closed_reason: null }); await log(c, ctx, id, 'reopened'); } else fail(400, 'invalid_input', { field: 'closed' });
}

/**
 * สมัครเสร็จ (เรียกในธุรกรรมของการสมัคร): พนักงานที่ช่วยสมัครหรือเจ้าของลิงก์ เป็นผู้รับผิดชอบทันที
 * เฉพาะเมื่อพันธมิตรของพนักงานคนนั้นเป็นผู้ดูแลจังหวัดหลักของสมาชิก · ยังไม่รัน m3 = ข้าม
 */
async function onRegistered(c, memberId, agentOrgId = null) {
  if (!(await c.query(`SELECT to_regclass('membership.follow_up') IS NOT NULL AS ok`)).rows[0].ok) return null;
  const O = await CEO.ownerJoin(c, 'm');
  const s = (await c.query(
    `SELECT s.member_id, s.full_name, s.org_id FROM membership.member m JOIN membership.registration r USING (member_id) LEFT JOIN provincial.invite i ON i.invite_id = r.invite_id
       JOIN identity.organization_member s ON s.member_id = COALESCE(CASE WHEN r.assisted_by LIKE 'staff:%' THEN substr(r.assisted_by, 7)::uuid END, i.member_id) AND s.status = 'Active'
       ${O.sql}
      WHERE m.member_id = $1 AND ${O.id} = s.org_id AND EXISTS (SELECT 1 FROM identity.subject_role sr WHERE sr.subject_type = 'organization_member' AND sr.subject_id = s.member_id AND sr.role_code IN ('agent.manager', 'agent.sales'))`, [memberId],
  )).rows[0];
  if (!s || (agentOrgId && s.org_id !== agentOrgId)) return null;
  const ctx = { office: s.org_id, orgId: s.org_id, actor: 'system', name: 'ระบบ' };
  await save(c, ctx, memberId, { owner_staff_id: s.member_id }); await log(c, ctx, memberId, 'assign', `มอบหมายให้ ${s.full_name} (ผู้ชวนหรือช่วยสมัคร)`); return s.member_id;
}

/** ส่วนกลางยืนยัน CEO แล้ว: พนักงานของ CEO รายนั้นที่ชวนหรือช่วยสมัครรับผิดชอบต่อ (ยังไม่เคยมีผู้รับผิดชอบ) */
async function onAssigned(c, memberId, agentOrgId) {
  if (!(await c.query(`SELECT to_regclass('membership.follow_up') IS NOT NULL AS ok`)).rows[0].ok || (await c.query('SELECT 1 FROM membership.follow_up WHERE member_id = $1 AND office = $2', [memberId, agentOrgId])).rowCount) return null;
  return onRegistered(c, memberId, agentOrgId);
}

// ---------------------------------------------------------------- อบรม (ช่วง 4 · lib/memberTraining.js)
/** ใส่ข้อมูลอบรมในคิวเมื่อรัน m4 แล้ว */
async function withTraining(c, ctx) { return { ...ctx, owner: await CEO.ownerJoin(c), training: (await c.query(`SELECT to_regclass('membership.training') IS NOT NULL AS ok`)).rows[0].ok }; }
/** เข้าอบรม = ได้รับการแนะนำบริการแล้ว · เฉพาะสมาชิกในจังหวัดของผู้จัด (ส่วนกลาง = ทุกจังหวัด) */
async function attended(c, office, id, at, title) {
  const O = await CEO.ownerJoin(c, 'm');
  if (office.office !== 'hq' && !(await c.query(`SELECT 1 FROM membership.member m ${O.sql} WHERE m.member_id = $1 AND m.region_code = $2 AND ${O.id} = $3`, [id, office.region, office.orgId])).rowCount) return;
  const ctx = { ...office, actor: 'system', name: 'ระบบ' }; await lock(c, ctx, id); await save(c, ctx, id, {});
  await c.query(`UPDATE membership.follow_up SET first_contact_at = LEAST(first_contact_at, $3::timestamptz), last_contact_at = GREATEST(last_contact_at, $3::timestamptz), introduced_at = COALESCE(introduced_at, $3::timestamptz) WHERE member_id = $1 AND office = $2`, [id, office.office, at]);
  await log(c, ctx, id, 'training', `เข้าอบรม ${title}`, at);
}
/** ยกเลิกเช็กชื่อ: คำนวณการติดต่อใหม่จากบันทึกที่เหลือ */
async function unattended(c, ctx, id, at, title) {
  await lock(c, ctx, id); if (!(await c.query('SELECT 1 FROM membership.follow_up WHERE member_id = $1 AND office = $2', [id, ctx.office])).rowCount) return;
  await c.query(
    `UPDATE membership.follow_up f SET first_contact_at = x.a, last_contact_at = x.b, introduced_at = CASE WHEN f.introduced_at = $3::timestamptz THEN x.t ELSE f.introduced_at END, updated_at = now()
       FROM (SELECT min(y.at) AS a, max(y.at) AS b, min(y.at) FILTER (WHERE y.training) AS t FROM (SELECT happened_at AS at, false AS training FROM membership.contact WHERE member_id = $1 AND office = $2 AND kind IN ('call', 'visit', 'line', 'meeting')
               UNION ALL SELECT e.attended_at, true FROM membership.training_entry e JOIN membership.training t USING (training_id) WHERE e.member_id = $1 AND t.office = $2 AND e.attended_at IS NOT NULL) y) x
      WHERE f.member_id = $1 AND f.office = $2`, [id, ctx.office, at]);
  await log(c, ctx, id, 'training', `ยกเลิกการเช็กชื่อ ${title}`);
}

// ---------------------------------------------------------------- อีเมลแจ้งสมาชิกใหม่
const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, '');
const GAP_MIN = 60;      // รวมเป็นฉบับเดียว ไม่เกินชั่วโมงละฉบับต่อหน่วยงาน
const SETTLE_MIN = 2;    // เผื่อธุรกรรมสมัครที่ยังบันทึกไม่เสร็จ
/** พันธมิตร: อีเมลแจ้งเตือนของบัญชีองค์กร · ส่วนกลาง: MEMBER_HQ_EMAIL · แจ้งเฉพาะจำนวน */
async function flushNotices(c, { force = false } = {}) {
  if (!force && !mail.mailConfigured()) return 0;
  const offices = (await c.query(
    `SELECT t.agent_org_id::text AS office, o.notify_email AS email, array_agg(p.iso_code) AS isos, string_agg(p.province_name_th, ', ' ORDER BY p.province_name_th) AS names FROM provincial.territory t
       JOIN registry.province p ON p.province_code = t.province_code JOIN identity.organization o ON o.org_id = t.agent_org_id WHERE t.status IN ('pilot', 'active') GROUP BY 1, 2`)).rows;
  offices.push({ office: 'hq', email: process.env.MEMBER_HQ_EMAIL || null }); const O = await CEO.ownerJoin(c, 'm');
  let sent = 0;
  for (const o of offices) {
    /* eslint-disable no-await-in-loop */
    // หน่วยงานใหม่: เริ่มนับจากตอนนี้ (รายที่รออยู่แล้วเห็นในหน้าคิว)
    await c.query(`INSERT INTO membership.office_notice (office) VALUES ($1) ON CONFLICT DO NOTHING`, [o.office]);
    const n = (await c.query(
      `SELECT x.seen_until, now() - make_interval(mins => $2) AS upto, (SELECT count(*)::int FROM membership.member m ${O.sql} WHERE m.status = 'active' AND m.source <> 'legacy' AND ${O.since} > x.seen_until AND ${O.since} <= now() - make_interval(mins => $2)
                AND CASE WHEN $1 = 'hq' THEN ${O.id} IS NULL ELSE m.region_code = ANY($3::text[]) AND ${O.id}::text = $1 END) AS n
         FROM membership.office_notice x WHERE x.office = $1 AND COALESCE(x.last_sent_at, '-infinity') < now() - make_interval(mins => $4) AND COALESCE(x.last_try_at, '-infinity') < now() - interval '10 minutes'`, [o.office, SETTLE_MIN, o.isos || null, GAP_MIN])).rows[0];
    if (!n || !n.n) continue;
    if (!o.email) { await c.query('UPDATE membership.office_notice SET seen_until = $2 WHERE office = $1', [o.office, n.upto]); continue; } // ไม่รับอีเมล: ไม่สะสมยอดเก่าไว้ส่งทีเดียวภายหลัง
    const link = o.office === 'hq' ? `${site()}/admin/dashboard.html` : `${site()}/agent/dashboard.html?tab=followups`;
    const text = [`มีสมาชิกใหม่ ${n.n} ราย${o.names ? ` ในจังหวัด${o.names}` : ' ที่ยังไม่มี CEO ดูแล'}`, 'เข้าระบบเพื่อดูรายชื่อและนัดติดต่อ', link].join('\n');
    try {
      await mail.sendMail({ to: o.email, subject: `[AgroLink] สมาชิกใหม่ ${n.n} ราย รอการติดต่อ`, text });
      await c.query('UPDATE membership.office_notice SET seen_until = $2, last_sent_at = now(), last_try_at = now(), last_error = NULL WHERE office = $1', [o.office, n.upto]); sent += 1;
    } catch (e) { await c.query('UPDATE membership.office_notice SET last_try_at = now(), last_error = $2 WHERE office = $1', [o.office, String(e.message).slice(0, 200)]); }
    /* eslint-enable no-await-in-loop */
  }
  return sent;
}
function start() {
  const { withServiceRole } = require('../db/pool'); // eslint-disable-line global-require
  require('./jobs').schedule('member-new-email', 5 * 60e3, () => withServiceRole((c) => flushNotices(c)), { firstDelayMs: 60e3 }); // eslint-disable-line global-require
}

module.exports = { ready, withTraining, scoped, one, demand, attended, unattended, summary, list, detail, claim, assign, phone, contact, close, onRegistered, onAssigned, flushNotices, start, STAGE_TH, LATE_DAYS };
