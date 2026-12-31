/**
 * ระบบสมาชิกระดับประเทศ ช่วง 2 — สมัครด้วยเบอร์ที่ผ่าน OTP แล้วเปิดบริการด้วยเลขบัตร/เลขผู้เสียภาษี (db/grant_national_member_m2.sql)
 *   สมัคร    → เลขสมาชิก + เบอร์ (subject_type 'member') ยังไม่มีบัญชีเกษตรกร/องค์กร
 *   เปิดบริการ → สร้างบัญชีตามประเภทธุรกิจที่เลือก ผูกกับเลขเดิม ใช้เบอร์เดิมเข้าสู่ระบบ
 *     บุคคล: เลขบัตรประชาชนครั้งเดียวเปิดได้ทั้งบัญชีเกษตรกรและบัญชีกิจการ (ใช้เลขบัตรเป็นเลขผู้เสียภาษี) · นิติบุคคล: เลขผู้เสียภาษี
 *     ประเภทธุรกิจหลายประเภท = บทบาทของบัญชีองค์กรเดียว แต่ละบทบาทรอทีมงานอนุมัติเหมือนเดิม
 */
const jwt = require('jsonwebtoken');

const { withSessionContext } = require('../db/pool');
const A = require('./authn');
const NID = require('./nationalId');
const PV = require('./provincial');
const CEO = require('./provincialCeo');
const AC = require('./provincialAccess');
const M = require('./nationalMember');
const C = require('./memberCatalog');
const accounts = require('./accountCreate');

const { fail } = M;
const ADDABLE_ROLES = new Set(C.BUSINESS.filter((b) => b.org && b.org !== 'farmer' && !b.solo).map((b) => b.org));
const text = (v, field, min, max) => { const t = PV.str(v).replace(/\s+/g, ' '); if (t.length < min || t.length > max) fail(400, 'invalid_input', { field }); return t; };

/** เบอร์นี้มีสมาชิกบุคคลอยู่แล้วหรือไม่ (คนเดิมต้องใช้บัญชีเดิม ไม่ออกเลขใหม่) · accs = ผลจาก describe() */
async function personOn(c, accs) {
  if (accs.some((x) => x.subject_type === 'farmer')) return true;
  return (await c.query(
    `SELECT 1 FROM membership.member m WHERE m.status = 'active' AND m.member_type = 'individual'
        AND (m.member_id = ANY($1::uuid[]) OR EXISTS (SELECT 1 FROM membership.member_account a WHERE a.member_id = m.member_id AND a.subject_type = 'organization' AND a.subject_id = ANY($2::uuid[]) AND a.relation = 'self' AND a.ended_at IS NULL)) LIMIT 1`,
    [accs.filter((x) => x.subject_type === 'member').map((x) => x.subject_id), accs.filter((x) => x.subject_type === 'organization').map((x) => x.subject_id)],
  )).rowCount > 0;
}

/** พันธมิตรจังหวัด/พนักงานที่กำลังช่วยสมัคร (จาก Bearer ของพอร์ทัลพันธมิตร) — ไม่ใช่ = ปฏิเสธ */
async function assistant(req) {
  let p; try { p = jwt.verify(String(req.get('authorization') || '').split(' ')[1] || '', process.env.JWT_SECRET); } catch (e) { fail(401, 'agent_login_required'); }
  if ((p.typ && p.typ !== 'access') || !['organization', 'organization_member'].includes(p.subjectType) || !p.subjectId) fail(403, 'agent_subject_required');
  const org = await withSessionContext(p.subjectType, p.subjectId, (c) => AC.agent(c, { subject: { subjectType: p.subjectType, subjectId: p.subjectId } }, 'invite'));
  return { orgId: org.org_id, label: org.me.label };
}

async function inviteBy(c, code) {
  const RF = require('./referral'); const k = RF.normalize(code); if (!k) return null; // eslint-disable-line global-require
  return (await c.query(
    `SELECT i.invite_id, i.code, i.is_default, i.agent_org_id, i.label, to_jsonb(i) ->> 'kind' AS kind, COALESCE(a.org_name, $2) AS agent_name, p.province_name_th, p.iso_code FROM provincial.invite i
       LEFT JOIN identity.organization a ON a.org_id = i.agent_org_id JOIN registry.province p ON p.province_code = i.province_code
      WHERE i.code = $1 AND ${RF.USABLE}`, [k, RF.HQ_NAME],
  )).rows[0] || null;
}
/** หน่วยงานดูแลรายจังหวัด { 'TH-44': ชื่อพันธมิตร } — จังหวัดที่ไม่อยู่ในรายการ = สำนักงานใหญ่ */
async function offices(c) {
  const many = (await CEO.ready(c)) ? ' AND t.shared_from IS NULL' : ''; // จังหวัดหลาย CEO: ส่วนกลางยืนยันผู้ดูแลให้หลังสมัคร
  return Object.fromEntries((await c.query(
    `SELECT p.iso_code, a.org_name FROM provincial.territory t JOIN registry.province p ON p.province_code = t.province_code JOIN identity.organization a ON a.org_id = t.agent_org_id WHERE t.status IN ('pilot', 'active')${many}`,
  )).rows.map((r) => [r.iso_code, r.org_name]));
}

/** จังหวัด/อำเภอที่มีจริง · อำเภอไม่บังคับเมื่อ required = false */
async function region(c, regionCode, districtCode, required) {
  const r = PV.str(regionCode).toUpperCase(); const d = PV.str(districtCode).toUpperCase() || null;
  if (!/^TH-\d{2}$/.test(r) || !(await PV.provinceByIso(c, r))) fail(400, 'invalid_input', { field: 'region_code' });
  if ((required && !d) || (d && (!/^TH-\d{2}-\d{2}$/.test(d) || !d.startsWith(`${r}-`)))) fail(400, 'invalid_input', { field: 'district_code' });
  return { r, d };
}
function pickBusinesses(codes, memberType) {
  if (!Array.isArray(codes) || !codes.length || codes.length > C.BUSINESS.length) fail(400, 'invalid_input', { field: 'businesses' });
  const out = [...new Set(codes)];
  for (const x of out) { const b = C.BY_CODE.get(x); if (!b || !b.who.includes(memberType)) fail(400, 'invalid_input', { field: 'businesses' }); }
  return out;
}
function pickInterests(codes) {
  if (codes === undefined || codes === null) return [];
  if (!Array.isArray(codes) || codes.some((x) => !C.INTEREST_CODES.has(x))) fail(400, 'invalid_input', { field: 'interests' });
  return [...new Set(codes)];
}
/** บันทึกรายการให้ตรงกับที่เลือก (ถอนแล้วเลือกใหม่ได้ เก็บวันที่ถอน) */
async function saveBusinesses(c, memberId, codes, note) {
  await c.query('UPDATE membership.member_business SET removed_at = now() WHERE member_id = $1 AND removed_at IS NULL AND code <> ALL($2::text[])', [memberId, codes]);
  await c.query(`INSERT INTO membership.member_business (member_id, code, note) SELECT $1, x, CASE WHEN x = 'M18' THEN $3 END FROM unnest($2::text[]) x
    ON CONFLICT (member_id, code) DO UPDATE SET removed_at = NULL, note = EXCLUDED.note`, [memberId, codes, note]);
}
async function saveInterests(c, memberId, codes) {
  await c.query('UPDATE membership.member_interest SET removed_at = now() WHERE member_id = $1 AND removed_at IS NULL AND code <> ALL($2::text[])', [memberId, codes]);
  await c.query('INSERT INTO membership.member_interest (member_id, code) SELECT $1, x FROM unnest($2::text[]) x ON CONFLICT (member_id, code) DO UPDATE SET removed_at = NULL', [memberId, codes]);
}

// ---------------------------------------------------------------- สมัคร
/** @param by { orgId, label } เมื่อเจ้าหน้าที่ช่วยสมัคร · เรียกในธุรกรรม */
async function register(c, b, by) {
  await M.ready(c, 'membership.registration');
  const tok = A.verifyAux(b.signup_token, 'signup'); if (!tok) fail(401, 'signup_expired');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`signup:${tok.ph}`]);
  if ((await c.query('SELECT 1 FROM membership.registration WHERE challenge_id = $1', [tok.ch])).rowCount) fail(409, 'signup_used');
  const type = b.member_type; if (!['individual', 'organization'].includes(type)) fail(400, 'invalid_input', { field: 'member_type' });
  const name = text(b.name, 'name', 2, 200); const contact = type === 'organization' ? text(b.contact_name, 'contact_name', 2, 120) : null;
  const email = PV.str(b.email).toLowerCase() || null; if (email && (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) fail(400, 'invalid_input', { field: 'email' });
  const at = await region(c, b.region_code, b.district_code, false);
  const codes = pickBusinesses(b.businesses, type); const note = codes.includes('M18') ? text(b.business_note, 'business_note', 2, 120) : null; const interests = pickInterests(b.interests);
  const ans = b.consents && typeof b.consents === 'object' ? b.consents : {}; if (ans.terms !== true || ans.privacy !== true) fail(400, 'consent_required');
  // คนเดิมต้องใช้บัญชีเดิม (ตรวจซ้ำอีกครั้ง เผื่อสมัครจากอีกเครื่องระหว่างกรอกฟอร์ม) · นิติบุคคลใช้เบอร์ของผู้ดูแลที่เป็นสมาชิกอยู่แล้วได้
  const helpers = require('../routes/authn').helpers; // eslint-disable-line global-require
  if (type === 'individual' && await personOn(c, await helpers.describe(c, (await helpers.findByPhone(c, tok.ph)).map((x) => ({ type: x.type, id: x.id }))))) fail(409, 'phone_has_account');

  const inv = await inviteBy(c, b.referral_code);
  if (by && (!inv || inv.agent_org_id !== by.orgId)) fail(400, 'invalid_input', { field: 'referral_code' });
  const page = /^TH-\d{2}$/.test(PV.str(b.page_province)) && await PV.provinceByIso(c, b.page_province) ? b.page_province : null;
  const channel = by ? 'staff' : page || (inv && inv.is_default) ? 'provincial_web' : inv ? 'referral' : 'main_web';
  const id = (await c.query('SELECT membership.create_member($1, $2, $3, $4, $5, $6, $7, $8) AS id', [type, name, at.r, at.d, channel, tok.ph, email, contact])).rows[0].id;
  await c.query('INSERT INTO membership.registration (member_id, challenge_id, channel, page_province, invite_id, assisted_by) VALUES ($1, $2, $3, $4, $5, $6)', [id, tok.ch, channel, page, inv ? inv.invite_id : null, by ? by.label : null]);
  await c.query(`INSERT INTO authn.login_identity (subject_type, subject_id, kind, value, last_used_at) VALUES ('member', $1, 'phone', $2, now())`, [id, tok.ph]);
  // เริ่มสมัครจากปุ่ม LINE/Google: ผูกไว้ด้วย ครั้งต่อไปเข้าได้โดยไม่ต้องรอ SMS · หมดเวลา = สมัครได้ตามปกติแต่ยังไม่ผูก
  const via = by || !b.link_token ? null : A.verifyAux(b.link_token, 'link');
  if (via) await c.query(`INSERT INTO authn.login_identity (subject_type, subject_id, kind, value, label, last_used_at) VALUES ('member', $1, $2, $3, $4, now())`, [id, via.k, via.v, via.l || null]);
  await saveBusinesses(c, id, codes, note); await saveInterests(c, id, interests); await CEO.saveMarket(c, id, at.r, b.market);
  await M.setConsents(c, id, { terms: true, privacy: true, partner_contact: ans.partner_contact === true, news: ans.news === true }, by ? by.label : `member:${id}`, by ? 'assisted_signup' : 'signup');
  await M.log(c, id, 'registered', { channel, code: inv ? inv.code : undefined }, by ? by.label : `member:${id}`);
  await require('./queueNotice').joined(c, id, b.queue_ref, b.queue_via); // สมัครจาก QR หรือหน้าติดตามของคิวรถ: บอกที่มาและตั้งคิวประจำ ไม่เปลี่ยนผู้ดูแล // eslint-disable-line global-require
  await require('./memberFollowup').onRegistered(c, id); // ช่วง 3: ผู้ชวน/ผู้ช่วยสมัครรับผิดชอบต่อ // eslint-disable-line global-require
  const m = (await c.query('SELECT member_code, display_name FROM membership.member WHERE member_id = $1', [id])).rows[0];
  return { member_id: id, member_code: m.member_code, name: m.display_name, region_code: at.r, ...(b.link_token && !by ? { linked: via ? via.k : null } : {}) };
}

// ---------------------------------------------------------------- ประเภทธุรกิจและสถานะการเปิดบริการ
const ROLE_STATUS = { Verified: 'active', Pending: 'review', Rejected: 'rejected' };
async function selfAccounts(c, memberId) {
  const rows = (await c.query(`SELECT subject_type, subject_id FROM membership.member_account WHERE member_id = $1 AND relation = 'self' AND ended_at IS NULL`, [memberId])).rows;
  const f = rows.find((r) => r.subject_type === 'farmer'); const o = rows.find((r) => r.subject_type === 'organization');
  return { farmer: f ? await M.account(c, 'farmer', f.subject_id) : null, org: o ? await M.account(c, 'organization', o.subject_id) : null,
    roles: o ? new Map((await c.query('SELECT role_type, status FROM identity.organization_role WHERE org_id = $1', [o.subject_id])).rows.map((r) => [r.role_type, r.status])) : new Map() };
}
/** ประเภทธุรกิจของสมาชิก: ที่เลือกไว้ + ที่มีบัญชี/บทบาทอยู่แล้ว (บัญชีเดิมก่อนมีระบบสมาชิก) */
async function businesses(c, m) {
  const acc = await selfAccounts(c, m.member_id);
  const chosen = new Map((await c.query('SELECT code, note FROM membership.member_business WHERE member_id = $1 AND removed_at IS NULL ORDER BY code', [m.member_id])).rows.map((r) => [r.code, r]));
  const covered = new Set([...chosen.keys()].map((x) => C.BY_CODE.get(x).org));
  if (acc.farmer && !covered.has('farmer')) chosen.set('M01', { code: 'M01' });
  for (const role of acc.roles.keys()) if (!covered.has(role)) { const b = C.BUSINESS.find((x) => x.org === role); if (b) chosen.set(b.code, { code: b.code }); }
  return [...chosen.values()].sort((a, b) => a.code.localeCompare(b.code)).map((r) => {
    const b = C.BY_CODE.get(r.code); let status = 'not_activated';
    if (!b.org) status = 'contact';
    else if (b.org === 'farmer') status = !acc.farmer ? 'not_activated' : acc.farmer.status === 'active' ? 'active' : acc.farmer.status === 'pending_kyc' ? 'review' : 'rejected';
    else if (acc.roles.has(b.org)) status = ROLE_STATUS[acc.roles.get(b.org)] || 'review';
    else if (acc.org && b.solo) status = 'contact';
    return { code: r.code, th: b.th, note: r.note || null, status, portal: ['active', 'review'].includes(status) && C.PORTAL[b.org] ? { ...(b.portal || C.PORTAL[b.org]), subject_type: b.org === 'farmer' ? 'farmer' : 'organization' } : null };
  });
}
/** ข้อมูลที่ต้องขอเมื่อเปิดบริการ (null = ไม่มีอะไรรอเปิด) */
async function activationNeeds(c, m, list) {
  const codes = list.filter((x) => x.status === 'not_activated').map((x) => x.code); if (!codes.length) return null;
  const acc = await selfAccounts(c, m.member_id); const types = C.orgTypes(codes); const org = types.length > 0 && !acc.org; const farmer = codes.includes('M01');
  return { id: org || farmer ? (m.member_type === 'individual' ? 'national' : 'tax') : null, trade_name: org && m.member_type === 'individual', full_name: farmer && Boolean(acc.org), cooperative: org && types[0] === 'Cooperative', district: (org || farmer) && !m.district_code };
}
async function updateBusinesses(c, m, b) {
  const codes = pickBusinesses(b.businesses, m.member_type); const cur = await businesses(c, m);
  // ประเภทที่เปิดบริการแล้วถอนเองไม่ได้ (มีบัญชีและธุรกรรมอยู่) — ติดต่อทีมงาน
  const kept = cur.filter((x) => ['active', 'review'].includes(x.status) && !codes.includes(x.code)); if (kept.length) fail(409, 'business_in_use', { codes: kept.map((x) => x.code) });
  await saveBusinesses(c, m.member_id, codes, codes.includes('M18') ? text(b.business_note, 'business_note', 2, 120) : null);
  if (b.interests !== undefined) await saveInterests(c, m.member_id, pickInterests(b.interests));
}

// ---------------------------------------------------------------- เปิดบริการ
const localPhone = (e164) => (/^\+66\d{8,9}$/.test(e164) ? `0${e164.slice(3)}` : e164);
/** s = บัญชีที่เข้าอยู่ (member, farmer หรือ organization) · เรียกในธุรกรรม · คืนบัญชีที่สร้างพร้อม session */
async function activate(c, s, b) {
  const first = await M.memberOf(c, s);
  await c.query('SELECT 1 FROM membership.member WHERE member_id = $1 FOR UPDATE', [first.member_id]);
  const m = await M.memberOf(c, s); const acc = await selfAccounts(c, m.member_id);
  const list = (await businesses(c, m)).filter((x) => x.status === 'not_activated').map((x) => x.code); if (!list.length) fail(409, 'nothing_to_activate');
  const types = C.orgTypes(list); const needFarmer = list.includes('M01'); const newOrg = types.length > 0 && !acc.org;
  const created = [];
  if (acc.org && types.length) {
    // มีบัญชีองค์กรแล้ว: ขอเพิ่มบทบาท (ทีมงานอนุมัติแยกแต่ละบทบาท)
    for (const t of types.filter((x) => ADDABLE_ROLES.has(x))) await c.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Pending') ON CONFLICT DO NOTHING`, [acc.org.id, t]); // eslint-disable-line no-await-in-loop
  }
  if (needFarmer || newOrg) {
    const id13 = PV.str(b.id_number).replace(/[\s-]/g, ''); const person = m.member_type === 'individual';
    if (!C.validId13(id13) || (person ? !/^[1-8]/.test(id13) : !/^0/.test(id13))) fail(400, 'invalid_id_number');
    if ((acc.farmer && !NID.candidates(id13).includes(acc.farmer.nidHash)) || (acc.org && acc.org.taxId !== id13)) fail(409, 'id_mismatch');
    const at = await region(c, m.region_code, m.district_code || b.district_code, true);
    const ids = (await c.query(`SELECT kind, value, label FROM authn.login_identity WHERE subject_type = $1 AND subject_id = $2 AND revoked_at IS NULL ORDER BY (kind = 'phone') DESC, verified_at`, [s.type, s.id])).rows;
    if (!ids.length && A.methods().binding_required) fail(409, 'verify_channel_first');
    const code = acc.farmer || acc.org ? null : ((await c.query('SELECT i.code FROM membership.registration r JOIN provincial.invite i ON i.invite_id = r.invite_id WHERE r.member_id = $1', [m.member_id])).rows[0] || {}).code;
    await c.query(`SELECT set_config('membership.attach', $1, true)`, [m.member_id]);
    if (!m.district_code) await c.query('UPDATE membership.member SET district_code = $2 WHERE member_id = $1', [m.member_id, at.d]);
    try {
      if (needFarmer) {
        const phone = (ids.find((x) => x.kind === 'phone') || {}).value; if (!phone) fail(409, 'phone_required');
        const f = await accounts.createFarmer(c, { fullName: acc.org ? text(b.full_name, 'full_name', 2, 200) : m.display_name, phone: localPhone(phone), nationalId: id13, regionCode: at.r, districtCode: at.d, referralCode: code });
        created.push({ type: 'farmer', id: f.id, claim: f.claim, org: 'farmer' });
      }
      if (newOrg) {
        const coop = types[0] === 'Cooperative' ? { regNo: PV.str(b.cooperative_registration_no), memberCount: b.member_count_reported === undefined || b.member_count_reported === null || b.member_count_reported === '' ? null : Number(b.member_count_reported) } : {};
        if (types[0] === 'Cooperative') { const bad = accounts.checkCooperative({ ...coop, regionCode: at.r }); if (bad) fail(400, 'invalid_input', { field: bad.error === 'invalid_member_count' ? 'member_count_reported' : 'cooperative_registration_no' }); }
        const o = await accounts.createOrganization(c, { orgName: person ? text(b.trade_name || m.display_name, 'trade_name', 2, 200) : m.display_name, taxId: id13, orgType: types[0], extraRoles: types.slice(1).filter((x) => ADDABLE_ROLES.has(x)),
          regionCode: at.r, districtCode: at.d, notifyEmail: m.email, cooperative: coop, referralCode: needFarmer ? null : code }); // คนเดียวกันนับผู้ชวนครั้งเดียว
        created.push({ type: 'organization', id: o.id, claim: o.claim, org: types[0] });
      }
    } catch (e) {
      const dup = accounts.duplicateOf(e); if (dup) fail(409, dup === 'phone_already_registered' ? dup : 'id_has_account'); if (e.httpStatus) fail(e.httpStatus, e.message); throw e;
    }
    // เบอร์/LINE เดียวกันใช้เข้าสู่ระบบบัญชีใหม่ · สมาชิกมีบัญชีจริงแล้ว ไม่ต้องใช้ session แบบ 'member' อีก
    for (const x of created) for (const i of ids) await c.query(`INSERT INTO authn.login_identity (subject_type, subject_id, kind, value, label) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [x.type, x.id, i.kind, i.value, i.label]); // eslint-disable-line no-await-in-loop
    if (ids.length) for (const x of created) await c.query(`INSERT INTO authn.legacy_claim (subject_type, subject_id, retired_at) VALUES ($1, $2, now()) ON CONFLICT (subject_type, subject_id) DO UPDATE SET retired_at = now()`, [x.type, x.id]); // eslint-disable-line no-await-in-loop
    if (!(await require('./family').used(c, m.member_id))) await c.query(`UPDATE authn.login_identity SET revoked_at = now() WHERE subject_type = 'member' AND subject_id = $1 AND revoked_at IS NULL`, [m.member_id]);
  }
  await M.log(c, m.member_id, 'activated', { businesses: list }, M.actorOf(s));
  const portalOf = (org) => (list.map((x) => C.BY_CODE.get(x)).find((x) => x.org === org) || {}).portal || C.PORTAL[org];
  return created.map((x) => ({ ...portalOf(x.org), session: A.issueSession(x.type, x.id, { amr: s.amr, displayName: x.type === 'farmer' ? m.display_name : null }), claim: A.methods().binding_required ? undefined : x.claim }));
}

module.exports = { activationNeeds, personOn, assistant, inviteBy, offices, register, businesses, updateBusinesses, activate };
