/**
 * ระบบสมาชิกระดับประเทศ ช่วง 1 — แกนสมาชิก (db/grant_national_member_m1.sql)
 *   บัญชีเดิม (เกษตรกร/องค์กร) ยังเข้าสู่ระบบและทำงานเหมือนเดิม · แกนสมาชิกบอกว่าบัญชีใดเป็นของสมาชิกเลขใด
 *
 *   เชื่อมสองบัญชี (ต้องพิสูจน์ว่าเข้าใช้ได้ทั้งคู่ — รหัสเชื่อมจากอีกบัญชี หรือเบอร์/LINE เดียวกันที่ยืนยันแล้วทั้งสองบัญชี)
 *     บุคคล + บุคคล เลขบัตรประชาชนตรงกัน → รวมเป็นเลขสมาชิกเดียว (ใช้เลขที่ออกก่อน) · เลขบัตรไม่ตรง → ปฏิเสธ
 *     บุคคล + องค์กร (นิติบุคคล/สหกรณ์)    → บุคคลเป็น "ผู้ดูแล" องค์กรยังมีเลขของตนเอง
 *     องค์กร + องค์กร                      → ปฏิเสธ (คนละนิติบุคคล — เชื่อมผ่านบัญชีบุคคลที่ดูแล)
 *   การเชื่อมไม่ให้สิทธิ์เข้าใช้บัญชีอีกฝั่ง — ยังต้องเข้าสู่ระบบของบัญชีนั้นเอง
 */
const A = require('./authn');
const NID = require('./nationalId');
const PV = require('./provincial');

const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };
const CODE_TTL_MIN = 10;
const MAX_CODES_HOUR = 10;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ไม่มี 0 O 1 I
const orgTh = (t) => PV.ORG_TYPE_TH[t] || t;
const actorOf = (s) => `${s.type}:${s.id}`;

async function ready(c, table = 'membership.v_member') {
  if (!(await c.query('SELECT to_regclass($1) IS NOT NULL AS ok', [table])).rows[0].ok) fail(503, 'membership_not_ready');
}

/** รายละเอียดบัญชี: ชื่อ ประเภท สถานะ และข้อมูลที่ใช้เทียบว่าเป็นคนเดียวกัน (ไม่ส่งออกหน้าเว็บ) */
async function account(c, type, id) {
  if (type === 'farmer') {
    const f = (await c.query('SELECT full_name, status, national_id_hash, region_code FROM identity.farmer WHERE farmer_id = $1', [id])).rows[0];
    return f ? { type, id, name: f.full_name, kind_th: 'เกษตรกร', status: f.status, closed: f.status === 'closed', nidHash: f.national_id_hash } : null;
  }
  const o = (await c.query('SELECT org_name, org_type, kyb_status, tax_id FROM identity.organization WHERE org_id = $1', [id])).rows[0];
  return o ? { type, id, name: o.org_name, kind_th: orgTh(o.org_type), status: o.kyb_status, closed: false, taxId: String(o.tax_id || '').replace(/[\s-]/g, '') } : null;
}
const publicAccount = (a) => ({ subject_type: a.type, name: a.name, kind_th: a.kind_th });

/** เลขบัตรประชาชนตรงกันหรือไม่ (เกษตรกรเก็บเป็นค่าแฮช องค์กรบุคคลธรรมดาใช้เลขบัตรเป็นเลขผู้เสียภาษี) */
function samePerson(a, b) {
  const f = [a, b].find((x) => x.type === 'farmer'); const o = [a, b].find((x) => x.type === 'organization');
  return Boolean(f && o && /^[1-8]\d{12}$/.test(o.taxId) && NID.candidates(o.taxId).includes(f.nidHash));
}

async function memberOf(c, s) {
  await ready(c);
  if (s.type === 'member') { // สมัครแล้วยังไม่เปิดบริการ (ช่วง 2) · รวมเข้าเลขอื่นแล้ว = ต้องเข้าสู่ระบบใหม่
    const m = (await c.query(`SELECT * FROM membership.v_member WHERE member_id = $1 AND status = 'active'`, [s.id])).rows[0];
    return m || fail(401, 'account_not_found');
  }
  const id = (await c.query('SELECT membership.ensure_member($1, $2) AS id', [s.type, s.id])).rows[0].id;
  if (!id) fail(404, 'subject_not_found');
  return (await c.query('SELECT * FROM membership.v_member WHERE member_id = $1', [id])).rows[0];
}
const log = (c, member, kind, detail, actor) => c.query('INSERT INTO membership.event (member_id, kind, detail, actor) VALUES ($1, $2, $3, $4)', [member, kind, detail, actor]);

// ---------------------------------------------------------------- ความยินยอม
/** สถานะต่อวัตถุประสงค์ · มีผลเฉพาะเมื่อตอบกับข้อความรุ่นปัจจุบัน */
async function consents(c, memberId) {
  return (await c.query(
    `SELECT p.purpose, p.version, p.optional, p.title_th, p.detail_th, p.url,
            COALESCE(x.granted AND x.version = p.version, false) AS granted, x.created_at AS answered_at, (x.version IS NOT NULL AND x.version <> p.version) AS outdated
       FROM membership.consent_purpose p
       LEFT JOIN LATERAL (SELECT granted, version, created_at FROM membership.consent k WHERE k.member_id = $1 AND k.purpose = p.purpose ORDER BY k.consent_id DESC LIMIT 1) x ON true
      ORDER BY p.sort`, [memberId],
  )).rows;
}
async function setConsents(c, memberId, answers, by, channel = 'member_page') {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers) || !Object.keys(answers).length) fail(400, 'invalid_input', { field: 'consents' });
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`consent:${memberId}`]);
  const cur = new Map((await consents(c, memberId)).map((x) => [x.purpose, x]));
  for (const [purpose, granted] of Object.entries(answers)) {
    const p = cur.get(purpose);
    if (!p || typeof granted !== 'boolean') fail(400, 'invalid_input', { field: purpose });
    if (!p.optional && !granted) fail(400, 'acknowledge_only', { field: purpose });
    // บันทึกเฉพาะเมื่อคำตอบเปลี่ยน หรือยังไม่เคยตอบข้อความรุ่นนี้
    if (p.granted === granted && p.answered_at && !p.outdated) continue;
    // eslint-disable-next-line no-await-in-loop
    await c.query(`INSERT INTO membership.consent (member_id, purpose, version, granted, channel, given_by) VALUES ($1, $2, $3, $4, $5, $6)`, [memberId, purpose, p.version, granted, channel, by]);
  }
  return consents(c, memberId);
}

// ---------------------------------------------------------------- พิสูจน์ว่าเข้าใช้ได้ทั้งสองบัญชี
async function createCode(c, s) {
  if (s.type === 'member') fail(409, 'activate_first');
  await memberOf(c, s);
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`linkcode:${actorOf(s)}`]);
  const n = (await c.query(`SELECT count(*)::int AS n FROM membership.link_code WHERE subject_type = $1 AND subject_id = $2 AND created_at > now() - interval '1 hour'`, [s.type, s.id])).rows[0].n;
  if (n >= MAX_CODES_HOUR) fail(429, 'link_code_limit');
  await c.query('UPDATE membership.link_code SET used_at = now() WHERE subject_type = $1 AND subject_id = $2 AND used_at IS NULL', [s.type, s.id]);
  const raw = Array.from(require('crypto').randomBytes(8), (x) => ALPHABET[x % 32]).join(''); // eslint-disable-line global-require
  const r = (await c.query(`INSERT INTO membership.link_code (code_hmac, subject_type, subject_id, expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4)) RETURNING expires_at`,
    [A.hmacHex('memberlink', raw), s.type, s.id, CODE_TTL_MIN])).rows[0];
  return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expires_at: r.expires_at, minutes: CODE_TTL_MIN };
}
async function byCode(c, code, use) {
  const raw = PV.str(code).toUpperCase().replace(/[\s-]/g, '');
  if (!/^[A-Z2-9]{8}$/.test(raw)) fail(400, 'link_code_invalid');
  const h = A.hmacHex('memberlink', raw);
  const r = (await c.query(`SELECT subject_type, subject_id FROM membership.link_code WHERE code_hmac = $1 AND used_at IS NULL AND expires_at > now()${use ? ' FOR UPDATE' : ''}`, [h])).rows[0];
  if (!r) fail(400, 'link_code_invalid');
  if (use) await c.query('UPDATE membership.link_code SET used_at = now() WHERE code_hmac = $1', [h]);
  return { type: r.subject_type, id: r.subject_id, proof: 'code' };
}
/** บัญชีอื่นที่ผูกเบอร์/LINE เดียวกันและยืนยันแล้ว — ใช้ได้เมื่อครั้งนี้เข้าสู่ระบบด้วยช่องทางนั้น (amr) */
async function sameChannel(c, s, amr) {
  const kinds = [...((amr || []).includes('otp') ? ['phone'] : []), ...((amr || []).includes('line') ? ['line'] : []), ...((amr || []).includes('google') ? ['google'] : [])];
  if (!kinds.length) return [];
  return (await c.query(
    `SELECT DISTINCT b.subject_type AS type, b.subject_id AS id FROM authn.login_identity a
       JOIN authn.login_identity b ON b.kind = a.kind AND b.value = a.value AND b.revoked_at IS NULL AND (b.subject_type, b.subject_id) <> (a.subject_type, a.subject_id)
      WHERE a.subject_type = $1 AND a.subject_id = $2 AND a.revoked_at IS NULL AND a.kind = ANY($3::text[]) AND b.subject_type IN ('farmer', 'organization')`, [s.type, s.id, kinds],
  )).rows;
}

/** ผลที่จะเกิดเมื่อเชื่อมบัญชี s กับ o (ยังไม่บันทึก) */
async function plan(c, s, o) {
  const [ma, mb] = [await memberOf(c, s), await memberOf(c, o)];
  const [a, b] = [s.type === 'member' ? {} : await account(c, s.type, s.id), await account(c, o.type, o.id)];
  if (a.closed || b.closed) fail(409, 'account_closed');
  if (ma.member_id === mb.member_id) fail(409, 'already_linked');
  if (s.type === 'member') {
    // เลขที่เพิ่งสมัครยังไม่มีบัญชี → ใช้เลขเดิมของบัญชีอีกฝั่ง (ไม่ต้องเทียบเลขบัตร เพราะเลขใหม่ไม่มีข้อมูลหรือสิทธิ์ใด) · เบอร์ใหม่ไม่ถูกผูกกับบัญชีเดิม
    if (ma.member_type !== mb.member_type) fail(409, 'activate_first');
    return { result: 'merge', keep: mb, drop: ma, other: b, otherMember: mb };
  }
  if (ma.member_type !== mb.member_type) {
    const [person, org] = ma.member_type === 'individual' ? [ma, mb] : [mb, ma];
    const orgAcc = org === ma ? a : b;
    if ((await c.query(`SELECT 1 FROM membership.member_account WHERE member_id = $1 AND subject_id = $2 AND relation = 'manages' AND ended_at IS NULL`, [person.member_id, orgAcc.id])).rowCount) fail(409, 'already_linked');
    return { result: 'manage', person, org, orgAcc, other: b, otherMember: mb };
  }
  if (ma.member_type === 'organization') fail(409, 'different_organizations');
  if (!samePerson(a, b)) fail(409, 'different_person');
  const [keep, drop] = [ma, mb].sort((x, y) => new Date(x.created_at) - new Date(y.created_at) || (x.member_id < y.member_id ? -1 : 1));
  return { result: 'merge', keep, drop, other: b, otherMember: mb };
}
const planView = (p) => ({
  result: p.result, account: publicAccount(p.other), account_member_code: p.otherMember.member_code,
  ...(p.result === 'merge' ? { member_code: p.keep.member_code, retired_code: p.drop.member_code } : { person_code: p.person.member_code, organization_code: p.org.member_code }),
});

/** เชื่อมจริง (เรียกในธุรกรรม) */
async function link(c, s, o) {
  // ล็อกสมาชิกทั้งสองตามลำดับเดียวกันเสมอ แล้วคำนวณผลใหม่จากข้อมูลที่ล็อกแล้ว
  const ids = [(await memberOf(c, s)).member_id, (await memberOf(c, o)).member_id].sort();
  await c.query('SELECT 1 FROM membership.member WHERE member_id = ANY($1::uuid[]) ORDER BY member_id FOR UPDATE', [ids]);
  const p = await plan(c, s, o); const by = actorOf(s);
  // บัญชีถูกเชื่อม/ยกเลิกจากที่อื่นระหว่างรอคิวล็อก
  if ((p.result === 'manage' ? [p.person, p.org] : [p.keep, p.drop]).some((m) => !ids.includes(m.member_id))) fail(409, 'try_again');
  if (p.result === 'manage') {
    await c.query(`INSERT INTO membership.member_account (member_id, subject_type, subject_id, relation, proof, linked_by) VALUES ($1, 'organization', $2, 'manages', $3, $4)`, [p.person.member_id, p.orgAcc.id, o.proof, by]);
    await log(c, p.person.member_id, 'manage_linked', { organization: p.org.member_code, name: p.orgAcc.name }, by);
    await log(c, p.org.member_id, 'manage_linked', { person: p.person.member_code, name: p.person.display_name }, by);
    return planView(p);
  }
  const { keep, drop } = p;
  const old = (await c.query('UPDATE membership.member_account SET ended_at = now(), ended_by = $2 WHERE member_id = $1 AND ended_at IS NULL RETURNING subject_type, subject_id, relation, origin_member_id', [drop.member_id, by])).rows;
  for (const x of old) {
    // eslint-disable-next-line no-await-in-loop
    await c.query(
      `INSERT INTO membership.member_account (member_id, subject_type, subject_id, relation, origin_member_id, proof, linked_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (member_id, subject_id) WHERE relation = 'manages' AND ended_at IS NULL DO NOTHING`,
      [keep.member_id, x.subject_type, x.subject_id, x.relation, x.relation === 'self' ? (x.origin_member_id || drop.member_id) : null, o.proof, by],
    );
  }
  await c.query(`UPDATE membership.member SET status = 'merged', merged_into = $2, updated_at = now() WHERE member_id = $1`, [drop.member_id, keep.member_id]);
  // ความยินยอม: เลขใดเลขหนึ่งเคยปฏิเสธ/ถอน = ถือว่าไม่ยินยอม · ตอบไว้เลขเดียว = ใช้คำตอบนั้น
  const [ck, cd] = [await consents(c, keep.member_id), await consents(c, drop.member_id)];
  for (const d of cd) {
    const k = ck.find((x) => x.purpose === d.purpose);
    const want = !k.answered_at ? d.granted : k.granted && (d.granted || !d.answered_at);
    if (d.answered_at && !d.outdated && (!k.answered_at || want !== k.granted)) {
      // eslint-disable-next-line no-await-in-loop
      await c.query(`INSERT INTO membership.consent (member_id, purpose, version, granted, channel, given_by) VALUES ($1, $2, $3, $4, 'merge', $5)`, [keep.member_id, d.purpose, d.version, d.optional ? want : true, by]);
    }
  }
  if (s.type === 'member') {
    await c.query(`INSERT INTO membership.member_business (member_id, code, note) SELECT $2, code, note FROM membership.member_business WHERE member_id = $1 AND removed_at IS NULL ON CONFLICT (member_id, code) DO UPDATE SET removed_at = NULL`, [drop.member_id, keep.member_id]);
    await c.query('INSERT INTO membership.member_interest (member_id, code) SELECT $2, code FROM membership.member_interest WHERE member_id = $1 AND removed_at IS NULL ON CONFLICT (member_id, code) DO UPDATE SET removed_at = NULL', [drop.member_id, keep.member_id]);
    await c.query(`UPDATE authn.login_identity SET revoked_at = now() WHERE subject_type = 'member' AND subject_id = $1 AND revoked_at IS NULL`, [drop.member_id]);
  }
  await log(c, keep.member_id, 'merged', { from: drop.member_code, proof: o.proof }, by);
  await log(c, drop.member_id, 'merged_away', { into: keep.member_code, proof: o.proof }, by);
  return planView(p);
}

/** ยกเลิกการเชื่อม · self = บัญชีกลับไปใช้เลขเดิมก่อนรวม · manages = เลิกเป็นผู้ดูแล (บัญชีหลักของเลขยกเลิกไม่ได้) */
async function unlink(c, linkId, by, reason = null) {
  const first = (await c.query('SELECT member_id FROM membership.member_account WHERE link_id = $1 AND ended_at IS NULL', [linkId])).rows[0];
  if (!first) fail(404, 'link_not_found');
  await c.query('SELECT 1 FROM membership.member WHERE member_id = $1 FOR UPDATE', [first.member_id]);
  const l = (await c.query('SELECT * FROM membership.member_account WHERE link_id = $1 AND ended_at IS NULL FOR UPDATE', [linkId])).rows[0];
  if (!l) fail(404, 'link_not_found');
  if (l.relation === 'self' && !l.origin_member_id) fail(409, 'primary_account');
  await c.query('UPDATE membership.member_account SET ended_at = now(), ended_by = $2 WHERE link_id = $1', [linkId, by]);
  const m = (await c.query('SELECT member_code, display_name FROM membership.member WHERE member_id = $1', [l.member_id])).rows[0];
  const a = await account(c, l.subject_type, l.subject_id); const name = a ? a.name : null;
  if (l.relation === 'manages') {
    await log(c, l.member_id, 'manage_ended', { name, reason }, by);
    const org = (await c.query(`SELECT member_id FROM membership.member_account WHERE subject_type = 'organization' AND subject_id = $1 AND relation = 'self' AND ended_at IS NULL`, [l.subject_id])).rows[0];
    if (org) await log(c, org.member_id, 'manage_ended', { person: m.member_code, name: m.display_name, reason }, by);
    return { ok: true, relation: 'manages' };
  }
  await c.query(`UPDATE membership.member SET status = 'active', merged_into = NULL, updated_at = now() WHERE member_id = $1`, [l.origin_member_id]);
  await c.query(`INSERT INTO membership.member_account (member_id, subject_type, subject_id, relation, proof, linked_by) VALUES ($1, $2, $3, 'self', 'own', $4)`, [l.origin_member_id, l.subject_type, l.subject_id, by]);
  const back = (await c.query('SELECT member_code FROM membership.member WHERE member_id = $1', [l.origin_member_id])).rows[0].member_code;
  await log(c, l.member_id, 'account_unlinked', { name, code: back, reason }, by);
  await log(c, l.origin_member_id, 'restored', { from: m.member_code, reason }, by);
  return { ok: true, relation: 'self', member_code: back };
}

/** บัญชีและกิจการของสมาชิก · ผู้ดูแลขององค์กร */
async function links(c, memberId) {
  const rows = (await c.query(
    `SELECT a.link_id, a.relation, a.subject_type, a.subject_id, a.linked_at, a.origin_member_id IS NOT NULL AS joined, om.member_code AS own_code
       FROM membership.member_account a
       LEFT JOIN membership.member_account oa ON a.relation = 'manages' AND oa.subject_type = a.subject_type AND oa.subject_id = a.subject_id AND oa.relation = 'self' AND oa.ended_at IS NULL
       LEFT JOIN membership.member om ON om.member_id = oa.member_id
      WHERE a.member_id = $1 AND a.ended_at IS NULL ORDER BY a.relation DESC, a.linked_at`, [memberId],
  )).rows;
  const out = [];
  // eslint-disable-next-line no-await-in-loop
  for (const r of rows) { const a = await account(c, r.subject_type, r.subject_id); if (a) out.push({ link_id: r.link_id, relation: r.relation, subject_type: r.subject_type, subject_id: r.subject_id, name: a.name, kind_th: a.kind_th, status: a.status, linked_at: r.linked_at, removable: r.relation === 'manages' || r.joined, member_code: r.own_code || undefined }); }
  return out;
}
async function managers(c, memberId) {
  return (await c.query(
    `SELECT g.link_id, p.member_code, p.display_name AS name, g.linked_at FROM membership.member_account s
       JOIN membership.member_account g ON g.subject_type = 'organization' AND g.subject_id = s.subject_id AND g.relation = 'manages' AND g.ended_at IS NULL
       JOIN membership.member p ON p.member_id = g.member_id
      WHERE s.member_id = $1 AND s.relation = 'self' AND s.ended_at IS NULL ORDER BY g.linked_at`, [memberId],
  )).rows;
}
const events = async (c, memberId, limit = 50) => (await c.query('SELECT kind, detail, actor, created_at FROM membership.event WHERE member_id = $1 ORDER BY event_id DESC LIMIT $2', [memberId, limit])).rows;

module.exports = { fail, ready, account, log, publicAccount, memberOf, consents, setConsents, createCode, byCode, sameChannel, plan, planView, link, unlink, links, managers, events, orgTh, actorOf };
