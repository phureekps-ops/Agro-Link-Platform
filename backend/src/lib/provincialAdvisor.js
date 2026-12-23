/**
 * สำนักงานจังหวัด — ที่ปรึกษาธุรกิจจังหวัด (db/grant_provincial_advisor_ad1.sql)
 *   CEO จังหวัดแต่งตั้งใครก็ได้และกำหนดอัตรารายคน (% ของส่วนแบ่งที่จังหวัดได้รับ ไม่เกินเพดานของส่วนกลาง)
 *   ที่ปรึกษาได้ส่วนแบ่งเฉพาะรายการของผู้ซื้อผู้ขายที่สมัครผ่านลิงก์ของตน · ส่วนกลางและกองทุนได้เท่าเดิม
 *   มีชั้นเดียว ไม่มีเงินจากการชวนคนสมัคร · สูตรทั้งหมดอยู่ในฐานข้อมูล (provincial.advisor_split)
 */
const crypto = require('crypto');

const A = require('./authn');
const M = require('./nationalMember');
const PV = require('./provincial');
const PS = require('./provincialShare');

const { fail } = M;
const CODE_DAYS = 14;
const MAX_ADVISORS = 200;
const RENEW_WITHIN_DAYS = 60;
const TERMS_VERSION = 2; // 2: ชื่อตำแหน่งที่ปรึกษาธุรกิจจังหวัด และขอบเขตการแนะนำ (ตรงกับข้อ 8 ของสัญญาตัวแทนจังหวัด)
const STATUS_TH = { invited: 'รอตอบรับ', active: 'ใช้งาน', suspended: 'ระงับชั่วคราว', ended: 'พ้นตำแหน่ง' };
const KIND_TH = { paid: 'รับส่วนแบ่ง', honorary: 'กิตติมศักดิ์ (ไม่รับส่วนแบ่ง)' };
const TERMS = {
  common: ['เป็นบุคลากรที่ CEO จังหวัดแต่งตั้งเองเพื่อช่วยประสานงานและแนะนำบริการ ไม่ใช่พนักงานหรือตัวแทนของ AgroLink',
    'ไม่มีอำนาจทำสัญญาหรือรับเงินแทน AgroLink หรือ CEO จังหวัด',
    'แนะนำด้วยข้อมูลจริง ไม่รับปากรายได้หรือผลกำไร และไม่ให้คำปรึกษาด้านการลงทุน การเงิน หรือกฎหมาย',
    'เห็นเฉพาะชื่อและสถานะของสมาชิกที่ตนแนะนำ และไม่นำข้อมูลไปใช้เรื่องอื่น',
    'มีอายุ 1 ปี ต่ออายุได้ ลาออกได้ทุกเมื่อ สมาชิกที่แนะนำไว้ยังอยู่กับจังหวัด'],
  paid: ['ได้ส่วนแบ่งเฉพาะผู้ซื้อผู้ขายที่สมัครผ่านลิงก์ของตน เมื่อเกิดการซื้อขายและ AgroLink ได้รับค่าธรรมเนียมแล้ว ไม่มีรายได้จากการชวนคนสมัคร',
    'ไม่นับธุรกิจของตนเอง ผู้ที่เป็นสมาชิกอยู่ก่อน สมาชิกนอกเขตของ CEO และค่าธรรมเนียมประกันภัย',
    'CEO จังหวัดเป็นผู้จ่ายโดยตรงหลังได้รับเงินจากส่วนกลาง และหักภาษี ณ ที่จ่ายตามกฎหมาย รายการที่ถูกยกเลิกภายหลังจะหักคืน',
    'อัตราใหม่มีผลเดือนถัดจากเดือนที่ท่านกดรับทราบ ไม่มีผลย้อนหลัง'],
  honorary: ['ไม่ได้รับส่วนแบ่งหรือค่าตอบแทนจากการแนะนำ'],
};
const termsFor = (kind) => [...TERMS[kind], ...TERMS.common];

const num = (v) => (v === null || v === undefined ? null : Number(v));
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const monthStart = (add = 0) => { const d = new Date(Date.now() + 7 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + add); return `${d.toISOString().slice(0, 7)}-01`; };
/** วันสุดท้ายของตำแหน่ง 1 ปีนับจากวันเริ่ม */
const yearEnd = (day) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() + 1); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

const isReady = async (c) => (await c.query(`SELECT to_regclass('provincial.advisor_statement') IS NOT NULL AS ok`)).rows[0].ok;
const ready = async (c) => { if (!(await isReady(c))) fail(503, 'advisor_not_ready'); };
const event = (c, a, kind, actor, detail = {}, status = a.status) => c.query(
  // clock_timestamp: ระงับและเปิดคืนต้องเรียงเวลาได้แม้อยู่ในธุรกรรมเดียวกัน
  'INSERT INTO provincial.advisor_event (advisor_id, kind, status, detail, actor, created_at) VALUES ($1, $2, $3, $4, $5, clock_timestamp())', [a.advisor_id, kind, status, detail, actor]);

function percent(v, cap) {
  const n = Number(v);
  if (v === '' || v === null || v === undefined || !Number.isFinite(n) || n < 0 || n > 100 || Math.abs(Math.round(n * 100) - n * 100) > 1e-6) fail(400, 'invalid_input', { field: 'percent' });
  if (n > cap) fail(409, 'over_cap', { cap });
  return n;
}
/** เพดานตอนนี้และรุ่นที่ตั้งล่วงหน้า */
async function caps(c) {
  const rows = (await c.query(`SELECT cap_id, cap_percent::float AS cap_percent, to_char(effective_from, 'YYYY-MM') AS effective_from, note, created_at, created_by FROM provincial.advisor_cap WHERE active ORDER BY effective_from DESC`)).rows;
  const m = today().slice(0, 7); const cur = rows.find((r) => r.effective_from <= m);
  return { current: cur ? cur.cap_percent : 100, next: rows.filter((r) => r.effective_from > m).pop() || null, history: rows };
}

const COLS = `a.advisor_id, a.advisor_no, a.agent_org_id, a.province_code, p.province_name_th, a.name, a.kind, a.status, a.member_id, m.member_code, a.invite_id, i.code AS invite_code, a.code_expires_at, a.accepted_at,
  a.identity_checked_at, a.suspended_by, a.status_note, a.note, a.created_at, a.ended_at, o.org_name AS agent_name,
  (SELECT to_char(max(t.ends_on), 'YYYY-MM-DD') FROM provincial.advisor_term t WHERE t.advisor_id = a.advisor_id) AS ends_on,
  (SELECT to_char(min(t.starts_on), 'YYYY-MM-DD') FROM provincial.advisor_term t WHERE t.advisor_id = a.advisor_id) AS starts_on,
  (SELECT r.percent::float FROM provincial.advisor_rate r WHERE r.advisor_id = a.advisor_id AND r.status = 'active' AND r.effective_from <= date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok')::date ORDER BY r.effective_from DESC, r.acknowledged_at DESC LIMIT 1) AS percent,
  (SELECT jsonb_build_object('percent', r.percent, 'effective_from', to_char(r.effective_from, 'YYYY-MM')) FROM provincial.advisor_rate r WHERE r.advisor_id = a.advisor_id AND r.status = 'active' AND r.effective_from > date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok')::date ORDER BY r.effective_from DESC, r.acknowledged_at DESC LIMIT 1) AS next_rate,
  (SELECT jsonb_build_object('rate_id', r.rate_id, 'percent', r.percent, 'created_at', r.created_at) FROM provincial.advisor_rate r WHERE r.advisor_id = a.advisor_id AND r.status = 'proposed') AS proposed`;
const FROM = `provincial.advisor a JOIN registry.province p ON p.province_code = a.province_code JOIN identity.organization o ON o.org_id = a.agent_org_id
  LEFT JOIN membership.member m ON m.member_id = a.member_id LEFT JOIN provincial.invite i ON i.invite_id = a.invite_id`;
/** สถานะที่แสดง: หมดอายุ = ยังไม่พ้นตำแหน่งแต่ไม่ได้ต่ออายุ */
function shape(r) {
  const expired = ['active', 'suspended'].includes(r.status) && r.ends_on < today();
  return { ...r, status_th: expired && r.status === 'active' ? 'หมดอายุ รอต่ออายุ' : STATUS_TH[r.status], kind_th: KIND_TH[r.kind], expired,
    code_expired: r.status === 'invited' && new Date(r.code_expires_at) < new Date(),
    renewable: ['active', 'suspended'].includes(r.status) && r.ends_on < addDays(today(), RENEW_WITHIN_DAYS) };
}
/** ยอดเงินรายคน: รอจังหวัดได้รับเงิน (waiting) · พร้อมจ่าย (due) · จ่ายแล้ว (paid) */
async function money(c, ids) {
  const rows = (await c.query(
    `SELECT s.advisor_id, COALESCE(sum(s.total) FILTER (WHERE s.status = 'issued' AND x.status <> 'paid'), 0)::float AS waiting,
            COALESCE(sum(s.total) FILTER (WHERE s.status = 'issued' AND x.status = 'paid'), 0)::float AS due, COALESCE(sum(s.total) FILTER (WHERE s.status = 'paid'), 0)::float AS paid
       FROM provincial.advisor_statement s JOIN provincial.statement x ON x.statement_id = s.source_statement_id WHERE s.advisor_id = ANY($1::uuid[]) GROUP BY 1`, [ids])).rows;
  return new Map(rows.map(({ advisor_id: id, ...r }) => [id, r]));
}
/** ประมาณการที่ยังไม่ออกใบ: ใบร่างของจังหวัด + รายการที่ยังไม่เข้าใบถึงเดือนนี้ → { advisor_id: { count, amount } } */
async function estimate(c, agentOrgId) {
  const draft = (await c.query(
    `SELECT l.kind, l.revenue_type, l.source_id, l.side, l.party_type, l.party_id, l.payer_org_id, l.recognized_at, l.share_amount FROM provincial.statement_line l JOIN provincial.statement s ON s.statement_id = l.statement_id
      WHERE s.agent_org_id = $1 AND s.status = 'draft' AND l.kind IN ('share', 'reversal') AND NOT l.voided`, [agentOrgId])).rows;
  const lines = [...draft, ...(await PS.compute(c, agentOrgId, PS.bkkMonth()))].map((l, i) => ({ ref: String(i), kind: l.kind, revenue_type: l.revenue_type, source_id: l.source_id, side: l.side || 'payer',
    party_type: l.party_type, party_id: l.party_id, payer_org_id: l.payer_org_id, recognized_at: l.recognized_at, share_amount: Number(l.share_amount) }));
  const rows = (await c.query('SELECT advisor_id, member_id, count(*)::int AS n, sum(amount)::float AS amount FROM provincial.advisor_split($1, $2::jsonb) GROUP BY 1, 2', [agentOrgId, JSON.stringify(lines)])).rows;
  const by = new Map();
  for (const r of rows) { const e = by.get(r.advisor_id) || { count: 0, amount: 0 }; e.count += r.n; e.amount = Math.round((e.amount + r.amount) * 100) / 100; by.set(r.advisor_id, e); }
  return by;
}

/** ชื่อที่ที่ปรึกษาและทีมจังหวัดเห็น: องค์กรเต็มชื่อ บุคคลเห็นชื่อต้นกับอักษรแรกของนามสกุล */
const maskName = (name, type) => { if (type === 'organization') return name; const p = String(name || '').trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[p.length - 1].slice(0, 1)}.` : p[0] || 'สมาชิก'; };
async function referred(c, advisorId) {
  return (await c.query(
    `SELECT v.display_name, v.member_type, v.province_name_th, v.accounts, v.verification, x.joined_at, x.own,
            COALESCE((SELECT sum(d.amount) FROM provincial.advisor_statement_line d JOIN provincial.advisor_statement s ON s.statement_id = d.statement_id WHERE s.advisor_id = $1 AND d.member_id = x.member_id AND NOT d.voided), 0)::float AS share,
            EXISTS (SELECT 1 FROM provincial.advisor_statement_line d JOIN provincial.advisor_statement s ON s.statement_id = d.statement_id WHERE s.advisor_id = $1 AND d.member_id = x.member_id AND NOT d.voided AND d.kind = 'share') AS traded
       FROM provincial.advisor_members($1) x JOIN membership.v_member v ON v.member_id = x.member_id AND v.status = 'active' WHERE NOT v.demo ORDER BY x.joined_at DESC LIMIT 300`, [advisorId],
  )).rows.map((r) => ({ name: maskName(r.display_name, r.member_type), member_type: r.member_type, province: r.province_name_th, joined_at: r.joined_at, own: r.own, share: r.share,
    step: r.traded ? 'traded' : r.verification === 'verified' ? 'verified' : r.accounts > 0 ? 'opened' : 'joined',
    step_th: r.traded ? 'ซื้อขายแล้ว' : r.verification === 'verified' ? 'ตรวจสอบตัวตนแล้ว' : r.accounts > 0 ? 'เปิดบริการแล้ว' : 'สมัครแล้ว' }));
}
async function statements(c, advisorId) {
  return (await c.query(
    `SELECT s.statement_id, s.statement_no, s.period, s.total::float AS total, s.created_at, CASE WHEN s.status = 'issued' AND x.status = 'paid' THEN 'due' WHEN s.status = 'issued' THEN 'waiting' ELSE s.status END AS status,
            to_char(y.paid_on, 'YYYY-MM-DD') AS paid_on, y.bank_ref, y.amount::float AS payment_amount, y.withheld::float AS withheld,
            (SELECT jsonb_agg(jsonb_build_object('revenue_type', g.revenue_type, 'count', g.n, 'province_share', g.b, 'amount', g.a) ORDER BY g.revenue_type) FROM (
               SELECT d.revenue_type, count(*) AS n, sum(d.province_share) AS b, sum(d.amount) AS a FROM provincial.advisor_statement_line d WHERE d.statement_id = s.statement_id GROUP BY 1) g) AS groups
       FROM provincial.advisor_statement s JOIN provincial.statement x ON x.statement_id = s.source_statement_id LEFT JOIN provincial.advisor_payment y ON y.payment_id = s.payment_id
      WHERE s.advisor_id = $1 AND s.status <> 'void' ORDER BY s.period DESC, s.created_at DESC LIMIT 60`, [advisorId],
  )).rows.map((r) => ({ ...r, groups: (r.groups || []).map((g) => ({ ...g, label: (PS.TYPES[g.revenue_type] || {}).th || g.revenue_type })) }));
}

// ---------------------------------------------------------------- ฝั่ง CEO จังหวัด
async function owned(c, orgId, id, lock) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) fail(404, 'advisor_not_found');
  const r = (await c.query(`SELECT * FROM provincial.advisor WHERE advisor_id = $1 AND ($2::uuid IS NULL OR agent_org_id = $2)${lock ? ' FOR UPDATE' : ''}`, [id, orgId])).rows[0];
  return r || fail(404, 'advisor_not_found');
}
const one = async (c, id) => shape((await c.query(`SELECT ${COLS} FROM ${FROM} WHERE a.advisor_id = $1`, [id])).rows[0]);
function newCode() {
  const raw = Array.from(crypto.randomBytes(12), (x) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[x % 32]).join('');
  return { raw, hmac: A.hmacHex('advisor-invite', raw), expires: new Date(Date.now() + CODE_DAYS * 864e5) };
}
async function list(c, orgId) {
  const rows = (await c.query(`SELECT ${COLS}, (SELECT count(*)::int FROM provincial.advisor_members(a.advisor_id) x WHERE NOT x.own) AS referred FROM ${FROM}
     WHERE ($1::uuid IS NULL OR a.agent_org_id = $1) ORDER BY (a.status = 'ended'), a.created_at DESC LIMIT 1000`, [orgId])).rows;
  const m = await money(c, rows.map((r) => r.advisor_id));
  return rows.map((r) => ({ ...shape(r), money: m.get(r.advisor_id) || { waiting: 0, due: 0, paid: 0 } }));
}
async function appoint(c, { orgId, provinceCode, body, actor }) {
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`advisor:${orgId}`]);
  const name = PV.str(body.name).replace(/\s+/g, ' '); if (name.length < 2 || name.length > 200) fail(400, 'invalid_input', { field: 'name' });
  const kind = body.kind; if (!KIND_TH[kind]) fail(400, 'invalid_input', { field: 'kind' });
  const note = PV.str(body.note) || null; if (note && note.length > 300) fail(400, 'invalid_input', { field: 'note' });
  const rate = kind === 'paid' ? percent(body.percent, (await caps(c)).current) : null;
  if ((await c.query(`SELECT count(*)::int AS n FROM provincial.advisor WHERE agent_org_id = $1 AND status <> 'ended'`, [orgId])).rows[0].n >= MAX_ADVISORS) fail(409, 'advisor_limit', { max: MAX_ADVISORS });
  const k = newCode();
  const a = (await c.query(
    `INSERT INTO provincial.advisor (advisor_no, agent_org_id, province_code, name, kind, code_hmac, code_expires_at, note, created_by)
     VALUES ('AV-' || lpad(nextval('provincial.advisor_seq')::text, 5, '0'), $1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`, [orgId, provinceCode, name, kind, k.hmac, k.expires, note, actor])).rows[0];
  if (rate !== null) await c.query('INSERT INTO provincial.advisor_rate (advisor_id, percent, created_by) VALUES ($1, $2, $3)', [a.advisor_id, rate, actor]);
  await event(c, a, 'invited', actor, { percent: rate });
  return { advisor: await one(c, a.advisor_id), code: k.raw, code_expires_at: k.expires };
}
async function reissue(c, a, actor) {
  if (a.status !== 'invited') fail(409, 'advisor_already_accepted');
  const k = newCode(); await c.query('UPDATE provincial.advisor SET code_hmac = $2, code_expires_at = $3, updated_at = now() WHERE advisor_id = $1', [a.advisor_id, k.hmac, k.expires]);
  await event(c, a, 'code_reissued', actor); return { advisor: await one(c, a.advisor_id), code: k.raw, code_expires_at: k.expires };
}
async function proposeRate(c, a, v, actor) {
  if (a.status === 'ended') fail(409, 'advisor_ended'); if (a.kind !== 'paid') fail(409, 'advisor_honorary');
  const n = percent(v, (await caps(c)).current);
  await c.query(`UPDATE provincial.advisor_rate SET status = 'cancelled' WHERE advisor_id = $1 AND status = 'proposed'`, [a.advisor_id]);
  await c.query('INSERT INTO provincial.advisor_rate (advisor_id, percent, created_by) VALUES ($1, $2, $3)', [a.advisor_id, n, actor]);
  await event(c, a, 'rate_proposed', actor, { percent: n });
}
/** เปลี่ยนสถานะ · who = 'agent' | 'hq' · ส่วนกลางระงับแล้ว CEO เปิดคืนเองไม่ได้ */
async function setStatus(c, a, to, reason, who, actor) {
  const why = PV.str(reason); if (to !== 'active' && (why.length < 2 || why.length > 300)) fail(400, 'invalid_input', { field: 'reason' });
  if (a.status === 'ended') fail(409, 'advisor_ended');
  if (!['active', 'suspended', 'ended'].includes(to)) fail(400, 'invalid_input', { field: 'status' });
  if (to !== 'ended' && (a.status === 'invited' || a.status === to)) fail(409, 'advisor_status_conflict');
  if (to === 'active' && a.suspended_by === 'hq' && who !== 'hq') fail(409, 'suspended_by_hq');
  await c.query(`UPDATE provincial.advisor SET status = $2, status_note = $3, suspended_by = $4, ended_at = CASE WHEN $2 = 'ended' THEN clock_timestamp() END, code_hmac = CASE WHEN $2 = 'ended' THEN NULL ELSE code_hmac END, updated_at = now() WHERE advisor_id = $1`,
    [a.advisor_id, to, why || null, to === 'suspended' ? who : null]);
  if (a.invite_id) await c.query('UPDATE provincial.invite SET active = $2 WHERE invite_id = $1', [a.invite_id, to === 'active']);
  if (to === 'ended') await c.query(`UPDATE provincial.advisor_rate SET status = 'cancelled' WHERE advisor_id = $1 AND status = 'proposed'`, [a.advisor_id]);
  await event(c, a, to === 'active' ? 'resumed' : to, actor, { reason: why || undefined }, to);
}
async function renew(c, a, actor) {
  const cur = await one(c, a.advisor_id); if (!cur.renewable) fail(409, 'not_renewable', { ends_on: cur.ends_on });
  const from = cur.expired ? today() : addDays(cur.ends_on, 1); // หมดอายุไปแล้ว = เริ่มใหม่วันนี้ ช่วงที่ขาดไม่นับ
  await c.query('INSERT INTO provincial.advisor_term (advisor_id, starts_on, ends_on, created_by) VALUES ($1, $2, $3, $4)', [a.advisor_id, from, yearEnd(from), actor]);
  await event(c, a, 'renewed', actor, { starts_on: from, ends_on: yearEnd(from) });
}
async function checkIdentity(c, a, actor) {
  if (!a.member_id) fail(409, 'advisor_not_accepted'); if (a.identity_checked_at) return;
  await c.query('UPDATE provincial.advisor SET identity_checked_at = now(), identity_checked_by = $2, updated_at = now() WHERE advisor_id = $1', [a.advisor_id, actor]); await event(c, a, 'identity_checked', actor);
}
/** บันทึกการจ่าย: ปิดทุกใบที่พร้อมจ่ายพร้อมกัน (ใบติดลบหักกลบในครั้งนี้) */
async function pay(c, a, body, actor) {
  if (!a.identity_checked_at) fail(409, 'identity_not_checked');
  const day = PV.str(body.paid_on); if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)) || day > today()) fail(400, 'invalid_input', { field: 'paid_on' });
  const ref = PV.str(body.bank_ref); if (ref.length < 2 || ref.length > 120) fail(400, 'invalid_input', { field: 'bank_ref' });
  const due = (await c.query(`SELECT s.statement_id, s.total FROM provincial.advisor_statement s JOIN provincial.statement x ON x.statement_id = s.source_statement_id WHERE s.advisor_id = $1 AND s.status = 'issued' AND x.status = 'paid' ORDER BY s.period FOR UPDATE OF s`, [a.advisor_id])).rows;
  const total = due.reduce((t, r) => t + Math.round(Number(r.total) * 100), 0) / 100; if (!(total > 0)) fail(409, 'nothing_to_pay');
  if (body.amount !== undefined && Math.round(Number(body.amount) * 100) !== Math.round(total * 100)) fail(409, 'amount_changed', { amount: total }); // ยอดเปลี่ยนระหว่างเปิดหน้าค้างไว้
  const w = body.withheld === undefined || body.withheld === null || body.withheld === '' ? 0 : Number(body.withheld);
  if (!Number.isFinite(w) || w < 0 || w >= total || Math.abs(Math.round(w * 100) - w * 100) > 1e-6) fail(400, 'invalid_input', { field: 'withheld' });
  const p = (await c.query('INSERT INTO provincial.advisor_payment (advisor_id, amount, withheld, paid_on, bank_ref, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING payment_id', [a.advisor_id, total, w, day, ref, actor])).rows[0];
  await c.query(`UPDATE provincial.advisor_statement SET status = 'paid', payment_id = $2 WHERE statement_id = ANY($1::uuid[])`, [due.map((r) => r.statement_id), p.payment_id]);
  await event(c, a, 'paid', actor, { amount: total, withheld: w });
  return { amount: total, withheld: w, net: Math.round((total - w) * 100) / 100, statements: due.length };
}

// ---------------------------------------------------------------- ฝั่งที่ปรึกษา
async function byCode(c, code, lock) {
  const raw = PV.str(code).toUpperCase().replace(/[\s-]/g, ''); if (!/^[A-Z2-9]{12}$/.test(raw)) fail(404, 'advisor_invite_invalid');
  const a = (await c.query(`SELECT a.* FROM provincial.advisor a WHERE a.code_hmac = $1 AND a.status = 'invited' AND a.code_expires_at > now()${lock ? ' FOR UPDATE' : ''}`, [A.hmacHex('advisor-invite', raw)])).rows[0];
  return a || fail(404, 'advisor_invite_invalid');
}
async function offer(c, code) {
  const a = await one(c, (await byCode(c, code)).advisor_id);
  return { name: a.name, agent_name: a.agent_name, province: a.province_name_th, kind: a.kind, kind_th: a.kind_th, percent: a.proposed ? Number(a.proposed.percent) : null, expires_at: a.code_expires_at, terms: termsFor(a.kind), terms_version: TERMS_VERSION };
}
/** ตอบรับคำเชิญด้วยบัญชีสมาชิกของตน → ออกลิงก์แนะนำประจำตัว */
async function accept(c, member, body, actor) {
  if (body.ack !== true || Number(body.terms_version) !== TERMS_VERSION) fail(400, 'terms_required');
  if (typeof body.official !== 'boolean') fail(400, 'invalid_input', { field: 'official' });
  const a = await byCode(c, body.code, true);
  if (member.is_agent) fail(409, 'agent_cannot_be_advisor');
  if (body.official && a.kind === 'paid') fail(409, 'official_must_be_honorary');
  if (!(await c.query(`SELECT 1 FROM provincial.territory WHERE agent_org_id = $1 AND province_code = $2 AND status IN ('pilot', 'active')`, [a.agent_org_id, a.province_code])).rowCount) fail(409, 'province_not_open');
  if ((await c.query(`SELECT 1 FROM provincial.advisor WHERE agent_org_id = $1 AND member_id = $2 AND status IN ('active', 'suspended')`, [a.agent_org_id, member.member_id])).rowCount) fail(409, 'already_advisor');
  const inv = await PV.createInvite(c, { agentOrgId: a.agent_org_id, provinceCode: a.province_code, label: `ที่ปรึกษา ${a.name}`.slice(0, 100), by: actor, kind: 'ADVISOR' });
  await c.query(`UPDATE provincial.advisor SET status = 'active', member_id = $2, invite_id = $3, accepted_at = clock_timestamp(), terms_version = $4, code_hmac = NULL, updated_at = now() WHERE advisor_id = $1`, [a.advisor_id, member.member_id, inv.invite_id, TERMS_VERSION]);
  await c.query('INSERT INTO provincial.advisor_term (advisor_id, starts_on, ends_on, created_by) VALUES ($1, $2, $3, $4)', [a.advisor_id, today(), yearEnd(today()), actor]);
  await c.query(`UPDATE provincial.advisor_rate SET status = 'active', acknowledged_at = now(), effective_from = $2 WHERE advisor_id = $1 AND status = 'proposed'`, [a.advisor_id, monthStart()]); // อัตราแรกมีผลทันที (นับเฉพาะรายการหลังตอบรับ)
  await event(c, a, 'accepted', actor, { terms_version: TERMS_VERSION, official: body.official }, 'active');
  return a.advisor_id;
}
async function mine(c, memberId, id, lock) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) fail(404, 'advisor_not_found');
  return (await c.query(`SELECT * FROM provincial.advisor WHERE advisor_id = $1 AND member_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, memberId])).rows[0] || fail(404, 'advisor_not_found');
}
async function acknowledge(c, a, rateId, actor) {
  if (a.status === 'ended') fail(409, 'advisor_ended');
  // เพดานอาจลดลงหลัง CEO เสนอ
  const r = (await c.query(`SELECT rate_id, percent::float AS percent FROM provincial.advisor_rate WHERE advisor_id = $1 AND status = 'proposed' FOR UPDATE`, [a.advisor_id])).rows[0]; if (!r || r.rate_id !== rateId) fail(409, 'rate_changed');
  await c.query(`UPDATE provincial.advisor_rate SET status = 'active', acknowledged_at = now(), effective_from = $2 WHERE rate_id = $1`, [r.rate_id, monthStart(1)]);
  await event(c, a, 'rate_acknowledged', actor, { percent: r.percent, effective_from: monthStart(1) });
}
/** ตำแหน่งทั้งหมดของสมาชิก (ไม่ส่งบันทึกภายในของ CEO) */
async function forMember(c, memberId, detail) {
  const rows = (await c.query(`SELECT ${COLS} FROM ${FROM} WHERE a.member_id = $1 AND a.status <> 'invited' ORDER BY (a.status = 'ended'), a.accepted_at DESC`, [memberId])).rows.map(shape);
  const m = await money(c, rows.map((r) => r.advisor_id)); const out = [];
  for (const r of rows) {
    const x = { advisor_id: r.advisor_id, advisor_no: r.advisor_no, name: r.name, agent_name: r.agent_name, province: r.province_name_th, kind: r.kind, kind_th: r.kind_th, status: r.status, status_th: r.status_th, expired: r.expired, status_note: r.status_note,
      starts_on: r.starts_on, ends_on: r.ends_on, percent: r.percent, next_rate: r.next_rate, proposed: r.proposed, invite_code: r.status === 'active' ? r.invite_code : null, money: m.get(r.advisor_id) || { waiting: 0, due: 0, paid: 0 } };
    if (detail) { // eslint-disable-next-line no-await-in-loop
      const [est, ref, st] = [r.kind === 'paid' && r.status !== 'ended' ? (await estimate(c, r.agent_org_id)).get(r.advisor_id) : null, await referred(c, r.advisor_id), await statements(c, r.advisor_id)];
      Object.assign(x, { estimate: est || { count: 0, amount: 0 }, referred: ref, statements: st, terms: termsFor(r.kind) });
    }
    out.push(x);
  }
  return out;
}

module.exports = { STATUS_TH, KIND_TH, TERMS_VERSION, isReady, ready, caps, list, one, owned, appoint, reissue, proposeRate, setStatus, renew, checkIdentity, pay, estimate, referred, statements, offer, accept, mine, acknowledge, forMember, maskName, event, monthStart, today };
