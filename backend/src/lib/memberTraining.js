/**
 * ระบบสมาชิกระดับประเทศ ช่วง 4 — รอบอบรม ลงทะเบียน เช็กชื่อ ผลอบรม (db/grant_national_member_m4.sql)
 *   ผู้จัด (office) = พันธมิตรจังหวัด หรือส่วนกลาง 'hq' — ctx เดียวกับ lib/memberFollowup.js
 *   การอบรมไม่เป็นเงื่อนไขของบริการใด — ไฟล์นี้ไม่ถูกเรียกจากการเปิดบริการหรือธุรกรรม
 *   ผู้จัดเห็นชื่อ เลขสมาชิก และอำเภอของผู้ลงทะเบียน (สมาชิกรับทราบก่อนลงทะเบียน) · เบอร์ดูได้เฉพาะในแท็บสมาชิกใหม่ตามกติกาความยินยอม
 *   เข้าอบรม = นับว่าได้รับการแนะนำบริการแล้วในคิวติดตาม · ยกเลิกเช็กชื่อ = คืนสถานะเดิม
 */
const crypto = require('crypto');
const PV = require('./provincial');
const M = require('./nationalMember');
const C = require('./memberCatalog');
const F = require('./memberFollowup');
const PP = require('./promptpay');

const { fail } = M;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOPICS = [{ code: 'BASIC', th: 'เริ่มต้นใช้งาน AgroLink' }, ...C.INTERESTS.map((x) => ({ code: x.code, th: x.th }))];
const TOPIC_TH = new Map(TOPICS.map((x) => [x.code, x.th]));
const WINDOW_H = 2; // เช็กชื่อได้ตั้งแต่ก่อนเริ่ม 2 ชั่วโมง ถึงหลังจบ 2 ชั่วโมง
const PAGE = 30;
const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, '');
const ready = (c) => M.ready(c, 'membership.training');

const text = (v, field, min, max) => { const t = PV.str(v); if (t.length < min || t.length > max) fail(400, 'invalid_input', { field }); return t || null; };
const time = (v, field) => { const d = new Date(v || NaN); if (Number.isNaN(d.getTime()) || d.getFullYear() < 2020 || d.getFullYear() > 2100) fail(400, 'invalid_input', { field }); return d; };

/** ข้อมูลรอบอบรมจากฟอร์ม (ใช้ทั้งสร้างและแก้) */
function clean(b) {
  const mode = PV.str(b.mode); if (!['onsite', 'online'].includes(mode)) fail(400, 'invalid_input', { field: 'mode' });
  const topics = [...new Set(Array.isArray(b.topics) ? b.topics : [])]; if (!topics.length || topics.some((x) => !TOPIC_TH.has(x))) fail(400, 'invalid_input', { field: 'topics' });
  const s = time(b.starts_at, 'starts_at'); const e = time(b.ends_at, 'ends_at'); if (e <= s || e - s > 7 * 864e5) fail(400, 'invalid_input', { field: 'ends_at' });
  const online = PV.str(b.online_url); if (online && (online.length > 500 || !/^https:\/\/[^\s]+$/.test(online))) fail(400, 'invalid_input', { field: 'online_url' });
  const cap = b.capacity === undefined || b.capacity === null || b.capacity === '' ? null : Number(b.capacity); if (cap !== null && (!Number.isInteger(cap) || cap < 1 || cap > 5000)) fail(400, 'invalid_input', { field: 'capacity' });
  return { title: text(b.title, 'title', 3, 150), detail: text(b.detail, 'detail', 0, 1000), topics, mode, venue: mode === 'onsite' ? text(b.venue, 'venue', 3, 300) : null, online_url: mode === 'online' ? online || null : null,
    trainer: text(b.trainer, 'trainer', 0, 120), starts_at: s.toISOString(), ends_at: e.toISOString(), capacity: cap };
}
const statusOf = (t) => { const n = Date.now(); return t.cancelled_at ? 'cancelled' : new Date(t.ends_at) < n ? 'past' : new Date(t.starts_at) <= n ? 'running' : 'upcoming'; };
const view = (t) => ({ training_id: t.training_id, code: t.code, title: t.title, detail: t.detail, topics: t.topics.map((x) => ({ code: x, th: TOPIC_TH.get(x) || x })), mode: t.mode, venue: t.venue, trainer: t.trainer, starts_at: t.starts_at, ends_at: t.ends_at, capacity: t.capacity,
  registered: t.registered, attended: t.attended, seats_left: t.capacity === null ? null : Math.max(0, t.capacity - t.registered), status: statusOf(t), cancel_reason: t.cancel_reason, region_code: t.region_code, province: t.province_name_th || null, organizer: t.org_name || 'AgroLink ส่วนกลาง' });
const FROM = `membership.training t LEFT JOIN registry.province p ON p.iso_code = t.region_code LEFT JOIN identity.organization o ON o.org_id = t.agent_org_id
  CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE e.cancelled_at IS NULL)::int AS registered, count(e.attended_at)::int AS attended, count(*) FILTER (WHERE e.result = 'passed')::int AS passed, count(*) FILTER (WHERE e.result = 'needs_help')::int AS needs_help FROM membership.training_entry e WHERE e.training_id = t.training_id) n`;
const COLS = 't.*, p.province_name_th, o.org_name, n.registered, n.attended, n.passed, n.needs_help';
/** รอบของพันธมิตรใช้ได้เฉพาะเมื่อพันธมิตรยังดูแลจังหวัดนั้นอยู่ */
const LIVE = `(t.office = 'hq' OR EXISTS (SELECT 1 FROM provincial.territory x WHERE x.agent_org_id = t.agent_org_id AND x.province_code = p.province_code AND x.status IN ('pilot', 'active')))`;

// ---------------------------------------------------------------- ผู้จัด
/** ขอบเขตของผู้จัด: พันธมิตร = รอบของตนในจังหวัดที่ดูแลอยู่ · ส่วนกลางเห็นทุกรอบ แก้ได้เฉพาะของส่วนกลาง */
async function own(c, ctx, id, { write = false } = {}) {
  if (!UUID_RE.test(String(id))) fail(404, 'training_not_found');
  if (write) await c.query('SELECT 1 FROM membership.training WHERE training_id = $1 FOR UPDATE', [id]);
  const t = (await c.query(`SELECT ${COLS} FROM ${FROM} WHERE t.training_id = $1`, [id])).rows[0];
  if (!t || (ctx.office !== 'hq' && (t.office !== ctx.office || !ctx.isos.includes(t.region_code)))) fail(404, 'training_not_found');
  if (write && !ctx.work) fail(403, 'agent_permission_denied', { perm: 'lead_own' });
  if (write && t.office !== ctx.office) fail(409, 'not_organizer');
  return t;
}
const editable = (t) => { if (t.cancelled_at) fail(409, 'training_cancelled'); };

async function list(c, ctx, query) {
  const hq = ctx.office === 'hq'; const args = []; const where = []; const add = (s, v) => { args.push(v); where.push(s.replace('?', `$${args.length}`)); };
  if (!hq) { add('t.office = ?', ctx.office); add('t.region_code = ANY(?::text[])', ctx.isos); }
  const region = PV.str(query.region); if (hq && region === 'none') where.push('t.region_code IS NULL'); else if (hq && region) add('t.region_code = ?', region);
  if (hq && query.mine === '1') where.push(`t.office = 'hq'`);
  const past = query.when === 'past'; where.push(past ? '(t.ends_at < now() OR t.cancelled_at IS NOT NULL)' : '(t.ends_at >= now() AND t.cancelled_at IS NULL)');
  const page = Math.min(Math.max(parseInt(query.page, 10) || 1, 1), 1000); const total = (await c.query(`SELECT count(*)::int AS n FROM membership.training t WHERE ${where.join(' AND ')}`, args)).rows[0].n; args.push(PAGE, (page - 1) * PAGE);
  const rows = (await c.query(`SELECT ${COLS} FROM ${FROM} WHERE ${where.join(' AND ')} ORDER BY t.starts_at ${past ? 'DESC' : ''}, t.training_id LIMIT $${args.length - 1} OFFSET $${args.length}`, args)).rows;
  return { trainings: rows.map((t) => ({ ...view(t), passed: t.passed, needs_help: t.needs_help, mine: t.office === ctx.office })), total, page, page_size: PAGE, topics: TOPICS, can_manage: ctx.work };
}
async function create(c, ctx, b, region) {
  if (!ctx.work) fail(403, 'agent_permission_denied', { perm: 'lead_own' });
  const v = clean(b); if (new Date(v.ends_at) < Date.now()) fail(400, 'invalid_input', { field: 'ends_at' });
  for (let i = 0; i < 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const r = (await c.query(
      `INSERT INTO membership.training (code, checkin_token, office, agent_org_id, region_code, title, detail, topics, mode, venue, online_url, trainer, starts_at, ends_at, capacity, created_by, created_by_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) ON CONFLICT DO NOTHING RETURNING training_id`,
      [PV.newCode(), crypto.randomBytes(18).toString('base64url'), ctx.office, ctx.orgId, region, v.title, v.detail, v.topics, v.mode, v.venue, v.online_url, v.trainer, v.starts_at, v.ends_at, v.capacity, ctx.actor, ctx.name])).rows[0];
    if (r) return r.training_id;
  }
  return fail(500, 'training_code_failed');
}
async function update(c, ctx, id, b) {
  const t = await own(c, ctx, id, { write: true }); editable(t); if (new Date(t.ends_at) < Date.now()) fail(409, 'training_ended');
  const v = clean(b); if (v.capacity !== null && v.capacity < t.registered) fail(409, 'capacity_below_registered', { registered: t.registered });
  if (t.attended && (v.starts_at !== new Date(t.starts_at).toISOString())) fail(409, 'training_started');
  const k = Object.keys(v); await c.query(`UPDATE membership.training SET ${k.map((x, i) => `${x} = $${i + 2}`).join(', ')}, updated_at = now() WHERE training_id = $1`, [id, ...k.map((x) => v[x])]);
}
async function cancel(c, ctx, id, reason) {
  const t = await own(c, ctx, id, { write: true }); editable(t); if (t.attended) fail(409, 'training_started');
  await c.query('UPDATE membership.training SET cancelled_at = now(), cancel_reason = $2, updated_at = now() WHERE training_id = $1', [id, text(reason, 'reason', 2, 300)]);
}
async function detail(c, ctx, id) {
  const t = await own(c, ctx, id); const manage = ctx.work && t.office === ctx.office; const live = !t.cancelled_at;
  const rows = (await c.query(
    `SELECT e.*, m.member_code, m.display_name, m.region_code, m.district_code, p.province_name_th, (SELECT array_agg(b.code ORDER BY b.code) FROM membership.member_business b WHERE b.member_id = e.member_id AND b.removed_at IS NULL) AS codes
       FROM membership.training_entry e JOIN membership.member m ON m.member_id = e.member_id LEFT JOIN registry.province p ON p.iso_code = m.region_code WHERE e.training_id = $1 AND e.cancelled_at IS NULL ORDER BY m.display_name, e.member_id LIMIT 5000`, [id])).rows;
  const join = `${site()}/training.html?c=${t.code}`; const checkin = `${site()}/training.html?in=${t.checkin_token}`;
  return { training: { ...view(t), online_url: t.online_url, passed: t.passed, needs_help: t.needs_help, mine: t.office === ctx.office }, can_manage: manage,
    join: { url: join, svg: PP.svg(join) }, ...(manage && live ? { checkin: { url: checkin, svg: PP.svg(checkin), from: new Date(new Date(t.starts_at) - WINDOW_H * 36e5), to: new Date(+new Date(t.ends_at) + WINDOW_H * 36e5) } } : {}),
    entries: rows.map((e) => ({ member_id: e.member_id, member_code: e.member_code, name: e.display_name, province: e.region_code === t.region_code ? null : e.province_name_th, district_code: e.district_code, businesses: (e.codes || []).map((x) => C.BY_CODE.get(x).th),
      source: e.source, attended_at: e.attended_at, attended_via: e.attended_via, result: e.result, result_note: e.result_note })) };
}
const inWindow = (t) => { const n = Date.now(); return n >= new Date(t.starts_at) - WINDOW_H * 36e5 && n <= +new Date(t.ends_at) + WINDOW_H * 36e5; };

async function register(c, t, memberId, source, by) {
  editable(t); if (new Date(t.ends_at) < Date.now()) fail(409, 'training_ended');
  const cur = (await c.query('SELECT cancelled_at FROM membership.training_entry WHERE training_id = $1 AND member_id = $2', [t.training_id, memberId])).rows[0];
  if (cur && !cur.cancelled_at) return false;
  if (t.capacity !== null && t.registered >= t.capacity && source !== 'checkin') fail(409, 'training_full');
  await c.query(`INSERT INTO membership.training_entry (training_id, member_id, source, registered_by) VALUES ($1, $2, $3, $4)
    ON CONFLICT (training_id, member_id) DO UPDATE SET cancelled_at = NULL, registered_at = now(), source = EXCLUDED.source, registered_by = EXCLUDED.registered_by`, [t.training_id, memberId, source, by]);
  return true;
}
/** เช็กชื่อ (ซ้ำได้ ไม่นับเพิ่ม) */
async function attend(c, t, memberId, via, by) {
  const r = (await c.query('UPDATE membership.training_entry SET attended_at = now(), attended_via = $3, attended_by = $4 WHERE training_id = $1 AND member_id = $2 AND attended_at IS NULL AND cancelled_at IS NULL RETURNING attended_at::text AS at', [t.training_id, memberId, via, by])).rows[0];
  if (r) await F.attended(c, { office: t.office, orgId: t.agent_org_id, region: t.region_code }, memberId, r.at, t.title);
  return Boolean(r);
}
/** พนักงานเพิ่มสมาชิกในคิวของตน (สมาชิกที่มองไม่เห็นต้องลงทะเบียนหรือสแกนเช็กชื่อเอง — ไม่บอกว่าเลขนั้นมีอยู่หรือไม่) */
async function addByStaff(c, ctx, id, b) {
  const t = await own(c, ctx, id, { write: true }); let member = PV.str(b.member_id);
  if (!member) {
    const d = PV.str(b.member_code).toUpperCase().replace(/^AGL/, '').replace(/\D/g, ''); if (!/^\d{9}$/.test(d)) fail(400, 'invalid_input', { field: 'member_code' });
    member = ((await c.query('SELECT member_id FROM membership.member WHERE member_code = $1', [`AGL-${d.slice(0, 4)}-${d.slice(4, 8)}-${d[8]}`])).rows[0] || {}).member_id;
  }
  try { await F.one(c, { ...ctx, all: true }, member || crypto.randomUUID()); } catch (e) { if (e.status === 404) fail(409, 'member_must_join_self'); throw e; }
  await register(c, t, member, 'staff', ctx.actor);
}
async function mark(c, ctx, id, memberId, b) {
  const t = await own(c, ctx, id, { write: true }); editable(t); if (!UUID_RE.test(String(memberId))) fail(404, 'entry_not_found');
  const e = (await c.query('SELECT *, attended_at::text AS at FROM membership.training_entry WHERE training_id = $1 AND member_id = $2 AND cancelled_at IS NULL FOR UPDATE', [id, memberId])).rows[0]; if (!e) fail(404, 'entry_not_found');
  const key = [id, memberId];
  if (b.attended === true) { if (Date.now() < new Date(t.starts_at) - WINDOW_H * 36e5) fail(409, 'training_not_started'); await attend(c, t, memberId, 'staff', ctx.actor); } else if (b.attended === false) {
    if (e.attended_at) { await c.query('UPDATE membership.training_entry SET attended_at = NULL, attended_via = NULL, attended_by = NULL, result = NULL, result_note = NULL, result_by = NULL, result_at = NULL WHERE training_id = $1 AND member_id = $2', key); await F.unattended(c, ctx, memberId, e.at, t.title); }
  } else if (b.result !== undefined) {
    if (b.result !== null && !['passed', 'needs_help'].includes(b.result)) fail(400, 'invalid_input', { field: 'result' }); if (!e.attended_at) fail(409, 'not_attended');
    await c.query('UPDATE membership.training_entry SET result = $3, result_note = $4, result_by = $5, result_at = now() WHERE training_id = $1 AND member_id = $2', [...key, b.result, text(b.note, 'note', 0, 500), ctx.actor]);
  } else if (b.removed === true) { if (e.attended_at) fail(409, 'already_attended'); await c.query('UPDATE membership.training_entry SET cancelled_at = now() WHERE training_id = $1 AND member_id = $2', key); } else fail(400, 'invalid_input', { field: 'attended' });
}

// ---------------------------------------------------------------- สมาชิก
async function byCode(c, code, lock = false) {
  const k = PV.str(code).toUpperCase(); if (!/^[A-Z2-9]{8}$/.test(k)) fail(404, 'training_not_found');
  if (lock) await c.query('SELECT 1 FROM membership.training WHERE code = $1 FOR UPDATE', [k]);
  return (await c.query(`SELECT ${COLS} FROM ${FROM} WHERE t.code = $1 AND ${LIVE}`, [k])).rows[0] || fail(404, 'training_not_found');
}
// The open calendar is limited to national HQ Meet sessions.
// Never return check-in tokens, meeting URLs or participant records here.
async function publicSchedule(c) {
  const { rows } = await c.query(
    `SELECT t.code, t.title, t.starts_at, t.ends_at, t.topics, t.capacity, n.registered
       FROM ${FROM}
      WHERE t.office = 'hq' AND t.region_code IS NULL AND t.mode = 'online'
        AND lower(t.online_url) LIKE 'https://meet.google.com/%'
        AND t.ends_at > now() AND t.cancelled_at IS NULL
      ORDER BY t.starts_at, t.code LIMIT 200`);
  return rows.map(t => {
    const { code, title, starts_at, ends_at, topics, seats_left } = view(t);
    return { code, title, starts_at, ends_at, topics, seats_left };
  });
}
function meetingAccess(t) {
  if (t.cancelled_at || Date.now() >= new Date(t.ends_at).getTime()) return { online_url: null };
  if (t.office === 'hq' && !t.region_code && t.mode === 'online' && /^https:\/\/meet\.google\.com\//i.test(t.online_url || '')) {
    const opens = new Date(t.starts_at).getTime() - 15 * 60000;
    return { online_url: Date.now() >= opens ? t.online_url : null, meet_opens_at: new Date(opens).toISOString() };
  }
  return { online_url: t.online_url };
}
async function publicView(c, code) { const { registered, attended, training_id: _, ...v } = view(await byCode(c, code)); return v; }
/** รอบที่สมัครได้ในจังหวัดของสมาชิก (และรอบทั่วประเทศ) + รอบที่เคยลงทะเบียน · เรียงรอบที่ตรงกับบริการที่สมาชิกสนใจก่อน */
async function forMember(c, m) {
  const rows = (await c.query(
    `SELECT ${COLS}, e.registered_at AS my_registered, e.attended_at AS my_attended, e.result AS my_result FROM ${FROM} LEFT JOIN membership.training_entry e ON e.training_id = t.training_id AND e.member_id = $1 AND e.cancelled_at IS NULL
      WHERE (e.member_id IS NOT NULL AND (t.ends_at >= now() OR e.attended_at IS NOT NULL)) OR (t.cancelled_at IS NULL AND t.ends_at >= now() AND (t.region_code IS NULL OR t.region_code = $2) AND ${LIVE})
      ORDER BY t.starts_at, t.training_id LIMIT 100`, [m.member_id, m.region_code])).rows;
  const like = new Set(['BASIC', ...(await c.query('SELECT code FROM membership.member_interest WHERE member_id = $1 AND removed_at IS NULL', [m.member_id])).rows.map((x) => x.code)]);
  const out = rows.map((t) => { const { registered, attended, training_id: _, ...v } = view(t); return { ...v, matched: t.topics.some((x) => like.has(x)), mine: t.my_registered ? { registered_at: t.my_registered, attended_at: t.my_attended, result: t.my_result, ...meetingAccess(t) } : null }; });
  const need = (await c.query('SELECT need FROM membership.training_need WHERE member_id = $1', [m.member_id])).rows[0];
  return { need: need ? need.need : null, upcoming: out.filter((x) => ['upcoming', 'running'].includes(x.status) || (x.status === 'cancelled' && x.mine)).sort((a, b) => Boolean(b.mine) - Boolean(a.mine) || b.matched - a.matched || new Date(a.starts_at) - new Date(b.starts_at)), history: out.filter((x) => x.status === 'past' && x.mine) };
}
async function joinSelf(c, m, code, ack) {
  if (ack !== true) fail(400, 'ack_required'); const t = await byCode(c, code, true);
  await register(c, t, m.member_id, 'self', `member:${m.member_id}`);
}
async function leaveSelf(c, m, code) {
  const t = await byCode(c, code, true);
  const r = await c.query('UPDATE membership.training_entry SET cancelled_at = now() WHERE training_id = $1 AND member_id = $2 AND cancelled_at IS NULL AND attended_at IS NULL', [t.training_id, m.member_id]); if (!r.rowCount) fail(409, 'not_registered');
}
async function byToken(c, token, lock = false) {
  const k = PV.str(token); if (!/^[A-Za-z0-9_-]{20,40}$/.test(k)) fail(404, 'training_not_found');
  if (lock) await c.query('SELECT 1 FROM membership.training WHERE checkin_token = $1 FOR UPDATE', [k]);
  return (await c.query(`SELECT ${COLS} FROM ${FROM} WHERE t.checkin_token = $1 AND ${LIVE}`, [k])).rows[0] || fail(404, 'training_not_found');
}
async function checkinInfo(c, token) { const t = await byToken(c, token); const { registered, attended, training_id: _, code, ...v } = view(t); return { ...v, open: !t.cancelled_at && inWindow(t) }; }
/** สแกน QR หน้างาน: ลงทะเบียนให้ด้วยถ้ายังไม่ได้ลง (มาถึงแล้วไม่ติดเรื่องที่นั่งเต็ม) */
async function checkin(c, m, token, ack) {
  if (ack !== true) fail(400, 'ack_required'); const t = await byToken(c, token, true); editable(t); if (!inWindow(t)) fail(409, 'checkin_closed', { starts_at: t.starts_at });
  const by = `member:${m.member_id}`; if (new Date(t.ends_at) >= Date.now()) await register(c, t, m.member_id, 'checkin', by);
  const first = await attend(c, t, m.member_id, 'qr', by); if (!first && !(await c.query('SELECT 1 FROM membership.training_entry WHERE training_id = $1 AND member_id = $2 AND attended_at IS NOT NULL', [t.training_id, m.member_id])).rowCount) fail(409, 'training_ended');
  return { title: t.title, first };
}
async function setNeed(c, memberId, need, by) {
  if (need === null) await c.query('DELETE FROM membership.training_need WHERE member_id = $1', [memberId]);
  else if (['want', 'self'].includes(need)) await c.query('INSERT INTO membership.training_need (member_id, need, set_by) VALUES ($1, $2, $3) ON CONFLICT (member_id) DO UPDATE SET need = EXCLUDED.need, set_by = EXCLUDED.set_by, updated_at = now()', [memberId, need, by]);
  else fail(400, 'invalid_input', { field: 'need' });
}

module.exports = { TOPICS, ready, list, create, update, cancel, detail, addByStaff, mark, publicSchedule, publicView, forMember, joinSelf, leaveSelf, checkinInfo, checkin, setNeed };
