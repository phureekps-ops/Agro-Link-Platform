/**
 * CEO หลายจังหวัด หลายหมวด หลายฝั่ง (db/grant_ceo_multi_scope_cm1.sql · Mahachai Seafood Network SDS V1.2 ข้อ 26-30)
 *   จังหวัดที่ CEO ยังไม่มีเขต ต้องมีสัญญาของจังหวัดนั้นลงนามครบก่อนอนุมัติ (กติกาเดิมของการมอบเขต)
 *   ขอบเขต = CEO + จังหวัด + หมวด + ฝั่ง · CEO ขอเพิ่มได้จากบัญชีเดิม ส่วนกลางอนุมัติทีละรายการหรือทั้งคำขอ · อนุมัติพื้นที่ไม่ได้แปลว่าได้ลูกค้าทั้งจังหวัด
 *   ผู้ดูแลลูกค้าในบริบทเดียว (สมาชิก + จังหวัด + ฝั่ง + หมวด) มีรายเดียว ส่วนกลางยืนยัน มีผลตั้งแต่ตอนยืนยัน ย้อนหลังไม่ได้
 *   สิทธิซ้อน: CEO ยื่นคำขอพร้อมหลักฐาน ไม่เห็นว่าใครดูแลอยู่ · ส่วนกลางพักส่วนแบ่งของขานั้นได้จนกว่าจะตัดสิน
 *   ลิงก์ชวนและยอดซื้อขายไม่ให้สิทธิ · ปิดสวิตช์ = กลับไปใช้ผู้ดูแลทั่วไปแบบเดิม ประวัติและบัญชีแบ่งเงินยังอยู่
 */
const PV = require('./provincial');
const CEO = require('./provincialCeo');
const WN = require('./workNotify');

const { str } = PV; const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); }; const bad = (field) => fail(400, 'invalid_input', { field });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SIDE_TH = { buyer: 'ผู้ซื้อ', seller: 'ผู้ขาย' }; const SIDES = Object.keys(SIDE_TH);
const STATUS_TH = { requested: 'รอส่วนกลางตรวจ', review: 'กำลังตรวจ', approved: 'อนุมัติแล้ว', suspended: 'พักไว้', rejected: 'ไม่อนุมัติ', revoked: 'สิ้นสุดแล้ว', cancelled: 'ยกเลิกคำขอ' };
const CLAIM_TH = { open: 'รอส่วนกลางตรวจ', review: 'กำลังพิจารณา', resolved: 'ตัดสินแล้ว', rejected: 'ไม่รับคำขอ', cancelled: 'ยกเลิกแล้ว' }; const WIN_TH = { claimant: 'ให้ผู้ยื่นคำขอดูแล', keep: 'คงผู้ดูแลเดิม', central: 'ส่วนกลางดูแลเอง' };
const PORTAL = '/agent/dashboard.html?tab=rights'; const PAGE = 50; const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

let cache = false;
async function ready(c) { if (!cache) cache = (await c.query(`SELECT to_regclass('provincial.right_claim') IS NOT NULL AS ok`)).rows[0].ok; return cache; }
const need = async (c) => { if (!(await ready(c))) fail(503, 'ceo_right_not_ready'); };
const isOpen = async (c) => (await ready(c)) && (await c.query('SELECT open FROM provincial.right_setting')).rows[0].open;
const needOpen = async (c) => { await need(c); if (!(await isOpen(c))) fail(409, 'ceo_right_closed'); };
const cats = async (c) => (await c.query('SELECT code, name_th FROM provincial.right_category ORDER BY sort')).rows;
const one = async (c, sql, a) => (await c.query(sql, a)).rows[0] || null;
const text = (v, field, min, max) => { const s = str(v).replace(/\s+/g, ' '); if (s.length < min || s.length > max) bad(field); return s; };
const sideOf = (v) => (SIDES.includes(str(v)) ? str(v) : bad('side'));
async function catOf(c, v) { const s = str(v); if (!(await one(c, 'SELECT 1 FROM provincial.right_category WHERE code = $1', [s]))) bad('category'); return s; }
const versionOf = (b, row) => { if (b.version !== undefined && Number(b.version) !== row.version) fail(409, 'changed_by_other'); };

/* ---------------- ใช้กับการแบ่งค่าธรรมเนียม ---------------- */
/** SQL หาผู้มีสิทธิของฝั่งหนึ่ง · ยังไม่รันไฟล์ = ceo_on แบบเดิม · fee = ประเภทค่าธรรมเนียม (ข้อความ SQL) */
const PAYER_SIDE = { insurance_fee: 'buyer' };
const lookup = (on, [type, id], iso, at, side, fee, source) => (on ? `provincial.ceo_for(${type}, ${id}, ${iso}, ${at}, '${side === 'payer' ? PAYER_SIDE[fee] || 'seller' : side}', provincial.fee_category('${fee}', ${source}))` : `provincial.ceo_on(${type}, ${id}, ${iso}, ${at})`);

/* ---------------- ขอบเขต ---------------- */
const R_SQL = `SELECT r.right_id, r.request_id, q.request_no, q.network_note, r.agent_org_id, o.org_name AS agent_name, r.province_code, p.province_name_th AS province, r.territory_id, t.ceo_code, t.status AS territory_status, r.category_code, k.name_th AS category, r.side, r.status, to_char(r.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(r.ends_on, 'YYYY-MM-DD') AS ends_on,
    r.approval_ref, r.end_ask, r.decision_note, r.decided_by, r.decided_at, r.version, r.created_at, provincial.right_live(r.right_id, now()) AS live, (SELECT count(*)::int FROM provincial.member_right m WHERE m.right_id = r.right_id AND m.valid_to IS NULL) AS members,
    EXISTS (SELECT 1 FROM provincial.territory z WHERE z.agent_org_id = r.agent_org_id AND z.province_code = r.province_code AND z.status IN ('pilot', 'active')) OR to_regclass('provincial.contract') IS NULL OR EXISTS (SELECT 1 FROM provincial.contract z WHERE z.agent_org_id = r.agent_org_id AND z.province_code = r.province_code AND z.status = 'signed' AND z.territory_id IS NULL) AS contract_ok
  FROM provincial.ceo_right r JOIN identity.organization o ON o.org_id = r.agent_org_id JOIN registry.province p USING (province_code) JOIN provincial.right_category k ON k.code = r.category_code LEFT JOIN provincial.ceo_right_request q USING (request_id) LEFT JOIN provincial.territory t ON t.territory_id = r.territory_id`;
function stateOf(r) { const d = today(); if (r.status !== 'approved') return STATUS_TH[r.status]; if (!['pilot', 'active'].includes(r.territory_status)) return 'เขตถูกพัก'; if (r.starts_on > d) return 'รอวันเริ่ม'; if (r.ends_on && r.ends_on < d) return 'หมดอายุแล้ว'; return 'ใช้งานอยู่'; }
const viewRight = (r, hq) => { const x = { ...r, side_th: SIDE_TH[r.side], state_th: stateOf(r), live: r.live && ['pilot', 'active'].includes(r.territory_status) }; if (!hq) { delete x.decided_by; delete x.agent_name; delete x.agent_org_id; } return x; };
async function say(c, r, status, actor, note) {
  await c.query('INSERT INTO provincial.ceo_right_event (right_id, status, before, note, actor) VALUES ($1, $2, $3, $4, $5)', [r.right_id, status, r.status === status ? null : r.status, note || null, actor]);
}
const tell = (c, org, id, title, body) => WN.add(c, { org }, { kind: 'ceo_right', id }, title, body, PORTAL);
/** เปลี่ยนสถานะ + ประวัติ · fields = ช่องอื่นที่แก้พร้อมกัน (ชื่อคอลัมน์จากโค้ดเท่านั้น) */
async function set(c, r, status, actor, note, fields = {}) {
  const ks = Object.keys(fields); await c.query(`UPDATE provincial.ceo_right SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4, version = version + 1, updated_at = now()${ks.map((k, i) => `, ${k} = $${i + 5}`).join('')} WHERE right_id = $1`, [r.right_id, status, actor, note || null, ...ks.map((k) => fields[k])]);
  await say(c, r, status, actor, note);
}
const territoryOf = (c, org, prov) => one(c, `SELECT * FROM provincial.territory WHERE agent_org_id = $1 AND province_code = $2 AND status <> 'ended'`, [org, prov]);

/** CEO ขอเพิ่มขอบเขต: หนึ่งจังหวัด หลายหมวด หลายฝั่ง · ส่งซ้ำได้คำขอเดียว */
async function request(c, org, b, actor) {
  await needOpen(c); const key = str(b.request_id); if (!/^[A-Za-z0-9_-]{8,64}$/.test(key)) bad('request_id');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`ceo_right:${org.org_id}`]); const old = await one(c, 'SELECT request_id, request_no FROM provincial.ceo_right_request WHERE agent_org_id = $1 AND client_key = $2', [org.org_id, key]); if (old) return old;
  const p = await PV.province(c, str(b.province_code)); if (!p) bad('province_code'); const note = text(b.network_note, 'network_note', 10, 1000); const sides = [...new Set(Array.isArray(b.sides) ? b.sides.map(str) : [])]; if (!sides.length || sides.some((s) => !SIDES.includes(s))) bad('sides');
  const all = new Set((await cats(c)).map((x) => x.code)); const codes = [...new Set(Array.isArray(b.categories) ? b.categories.map(str) : [])]; if (!codes.length || codes.some((x) => !all.has(x))) bad('categories');
  const t = await territoryOf(c, org.org_id, p.province_code); if (t && !t.limited_from) fail(409, 'already_full', { province: p.province_name_th });
  if ((await one(c, `SELECT count(*)::int AS n FROM provincial.ceo_right WHERE agent_org_id = $1 AND status IN ('requested', 'review')`, [org.org_id])).n + codes.length * sides.length > 60) fail(409, 'too_many_waiting');
  const have = new Set((await c.query(`SELECT category_code || side AS k FROM provincial.ceo_right WHERE agent_org_id = $1 AND province_code = $2 AND status IN ('requested', 'review', 'approved', 'suspended')`, [org.org_id, p.province_code])).rows.map((x) => x.k));
  const want = codes.flatMap((x) => sides.map((s) => [x, s])).filter(([x, s]) => !have.has(x + s)); if (!want.length) fail(409, 'already_asked');
  const q = await one(c, 'INSERT INTO provincial.ceo_right_request (agent_org_id, province_code, network_note, client_key, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING request_id, request_no', [org.org_id, p.province_code, note, key, actor]);
  for (const [x, s] of want) { const r = await one(c, 'INSERT INTO provincial.ceo_right (request_id, agent_org_id, province_code, category_code, side) VALUES ($1, $2, $3, $4, $5) RETURNING right_id, status', [q.request_id, org.org_id, p.province_code, x, s]); await say(c, r, 'requested', actor, null); } // eslint-disable-line no-await-in-loop
  return { ...q, items: want.length };
}
/** CEO: ยกเลิกคำขอที่ยังไม่อนุมัติ หรือขอคืนขอบเขตที่ใช้อยู่ (ส่วนกลางปิดให้หลังจัดผู้ดูแลใหม่) */
async function giveUp(c, org, id, b, actor) {
  await need(c); if (!UUID_RE.test(str(id))) fail(404, 'right_not_found'); const r = await one(c, 'SELECT * FROM provincial.ceo_right WHERE right_id = $1 AND agent_org_id = $2 FOR UPDATE', [id, org.org_id]); if (!r) fail(404, 'right_not_found'); versionOf(b, r);
  if (['requested', 'review'].includes(r.status)) { await set(c, r, 'cancelled', actor, 'CEO ยกเลิกคำขอ'); return { ok: true }; }
  if (!['approved', 'suspended'].includes(r.status)) fail(409, 'right_closed'); const why = text(b.reason, 'reason', 3, 300); await c.query('UPDATE provincial.ceo_right SET end_ask = $2, version = version + 1, updated_at = now() WHERE right_id = $1', [id, why]); await say(c, r, r.status, actor, `ขอคืนขอบเขต: ${why}`); return { ok: true };
}

/** ส่วนกลาง: เปิดเขตของ CEO ในจังหวัดที่ยังไม่มี · เขตที่เปิดจากตรงนี้จำกัดขอบเขตตั้งแต่ต้น ไม่ได้ลูกค้าทั้งจังหวัด */
async function ensureTerritory(c, org, prov, b, by) {
  const t = await territoryOf(c, org, prov); if (t) { if (!['pilot', 'active'].includes(t.status)) fail(409, 'territory_suspended'); return t; }
  const many = await CEO.multi(c, prov); const others = await CEO.live(c, prov);
  if (!many) {
    if (others.length && b.ack_share !== true) fail(409, 'will_share', { ceos: others.map((x) => x.agent_name) }); await CEO.askExclusive(c, prov, org, b); await CEO.open(c, prov, by);
  }
  const n = await require('./provincialTerritory').open(c, { province_code: prov, agent_org_id: org, status: 'pilot', starts_on: today(), ends_on: b.ends_on || null, contract_no: b.approval_ref, note: 'เปิดจากการอนุมัติขอบเขต CEO', ack_exclusive: true }, by); // eslint-disable-line global-require
  return one(c, 'UPDATE provincial.territory SET limited_from = $2, updated_at = now() WHERE territory_id = $1 RETURNING *', [n.territory_id, n.created_at]);
}
/** อนุมัติ ไม่อนุมัติ พัก คืน หรือสิ้นสุดขอบเขต · ids หลายรายการของคำขอเดียวกันได้ */
const NEXT = { review: ['requested'], approved: ['requested', 'review', 'suspended'], rejected: ['requested', 'review'], suspended: ['approved'], revoked: ['approved', 'suspended'] };
async function decide(c, b, by) {
  await need(c); const to = str(b.to); if (!NEXT[to]) bad('to'); const ids = [...new Set(Array.isArray(b.right_ids) ? b.right_ids.map(str) : [])]; if (!ids.length || ids.length > 60 || ids.some((x) => !UUID_RE.test(x))) bad('right_ids');
  const rows = (await c.query('SELECT r.*, p.province_name_th AS province FROM provincial.ceo_right r JOIN registry.province p USING (province_code) WHERE right_id = ANY($1::uuid[]) ORDER BY right_id FOR UPDATE OF r', [ids])).rows; if (rows.length !== ids.length) fail(404, 'right_not_found'); if (rows.length === 1) versionOf(b, rows[0]);
  for (const r of rows) if (!NEXT[to].includes(r.status)) fail(409, 'wrong_status', { from: r.status, to });
  const note = ['rejected', 'suspended', 'revoked'].includes(to) ? text(b.note, 'note', 3, 300) : str(b.note).slice(0, 300) || null; const fresh = rows.filter((r) => ['requested', 'review'].includes(r.status)); let dates = null;
  if (to === 'approved' && fresh.length) {
    const starts = str(b.starts_on) || today(); const ends = str(b.ends_on) || null; if (!DATE_RE.test(starts) || starts < today()) bad('starts_on'); if (ends && (!DATE_RE.test(ends) || ends < starts)) bad('ends_on'); dates = { starts_on: starts, ends_on: ends, approval_ref: text(b.approval_ref, 'approval_ref', 3, 60) };
  }
  for (const r of rows) {
    /* eslint-disable no-await-in-loop */
    if (to === 'approved' && dates && ['requested', 'review'].includes(r.status)) { const t = await ensureTerritory(c, r.agent_org_id, r.province_code, { ...b, ...dates }, by); if (!t.limited_from) fail(409, 'already_full', { province: r.province }); const [from, till] = (await c.query(`SELECT to_char(starts_on, 'YYYY-MM-DD') AS a, to_char(ends_on, 'YYYY-MM-DD') AS b FROM provincial.territory WHERE territory_id = $1`, [t.territory_id])).rows.flatMap((z) => [z.a, z.b]); const starts = from > dates.starts_on ? from : dates.starts_on; const ends = [dates.ends_on, till].filter(Boolean).sort()[0] || null; if (ends && ends < starts) bad('starts_on');
      await set(c, r, to, by, note, { starts_on: starts, ends_on: ends, approval_ref: dates.approval_ref, territory_id: t.territory_id }); } else await set(c, r, to, by, note, to === 'revoked' ? { ends_on: r.starts_on > today() ? r.starts_on : today() } : {});
    if (to === 'revoked') await c.query(`UPDATE provincial.member_right SET valid_to = GREATEST(valid_from, clock_timestamp()), ended_by = $2, end_note = 'ขอบเขตของ CEO สิ้นสุด' WHERE right_id = $1 AND valid_to IS NULL`, [r.right_id, by]);
    /* eslint-enable no-await-in-loop */
  }
  if (to !== 'review') for (const org of new Set(rows.map((r) => r.agent_org_id))) await tell(c, org, rows[0].right_id, `ขอบเขต CEO: ${{ approved: 'อนุมัติแล้ว', rejected: 'ไม่อนุมัติ', suspended: 'พักไว้', revoked: 'สิ้นสุด' }[to]}`, `${[...new Set(rows.filter((r) => r.agent_org_id === org).map((r) => r.province))].join(', ')} ${rows.filter((r) => r.agent_org_id === org).length} รายการ${note ? ` ${note}` : ''}`); // eslint-disable-line no-await-in-loop
  return { ok: true, changed: rows.length };
}
/** ส่วนกลางกำหนดขอบเขตให้ CEO ที่มีเขตอยู่แล้ว · CEO ที่ดูแลทุกหมวดอยู่ = เริ่มจำกัดขอบเขต ต้องยืนยัน */
async function give(c, b, by) {
  await need(c); const t = UUID_RE.test(str(b.territory_id)) ? await one(c, `SELECT t.*, p.province_name_th AS province FROM provincial.territory t JOIN registry.province p USING (province_code) WHERE t.territory_id = $1 FOR UPDATE OF t`, [b.territory_id]) : null; if (!t || !['pilot', 'active'].includes(t.status)) fail(409, 'ceo_not_available');
  const all = new Set((await cats(c)).map((x) => x.code)); const codes = [...new Set(Array.isArray(b.categories) ? b.categories.map(str) : [])]; if (!codes.length || codes.some((x) => !all.has(x))) bad('categories'); const sides = [...new Set(Array.isArray(b.sides) ? b.sides.map(str) : [])]; if (!sides.length || sides.some((s) => !SIDES.includes(s))) bad('sides');
  const ref = text(b.approval_ref, 'approval_ref', 3, 60); const ends = str(b.ends_on) || null; if (ends && (!DATE_RE.test(ends) || ends < today())) bad('ends_on'); if (!t.limited_from && b.ack_limit !== true) fail(409, 'will_limit'); let n = 0;
  if (!t.limited_from && !t.shared_from) { await CEO.open(c, t.province_code, by); } if (!t.limited_from) await c.query('UPDATE provincial.territory SET limited_from = clock_timestamp(), updated_at = now() WHERE territory_id = $1', [t.territory_id]);
  /* eslint-disable no-await-in-loop */
  for (const x of codes) for (const s of sides) {
    const old = await one(c, `SELECT * FROM provincial.ceo_right WHERE agent_org_id = $1 AND province_code = $2 AND category_code = $3 AND side = $4 AND status IN ('requested', 'review', 'approved', 'suspended') FOR UPDATE`, [t.agent_org_id, t.province_code, x, s]); if (old && ['approved', 'suspended'].includes(old.status)) continue; // eslint-disable-line no-continue
    const f = { territory_id: t.territory_id, starts_on: today(), ends_on: ends, approval_ref: ref }; const r = old || await one(c, 'INSERT INTO provincial.ceo_right (agent_org_id, province_code, category_code, side) VALUES ($1, $2, $3, $4) RETURNING *', [t.agent_org_id, t.province_code, x, s]); await set(c, r, 'approved', by, 'ส่วนกลางกำหนด', f); n += 1;
  }
  /* eslint-enable no-await-in-loop */
  if (n) await tell(c, t.agent_org_id, t.territory_id, 'ส่วนกลางกำหนดขอบเขต CEO', `${t.province} ${n} รายการ`); return { ok: true, added: n };
}

/* ---------------- ลูกค้าในแต่ละบริบท ---------------- */
const MEMBER_IN = `SELECT 1 FROM provincial.v_member_province v JOIN registry.province p ON p.iso_code = v.iso_code WHERE v.member_id = $1 AND p.province_code = $2`;
async function put(c, memberId, prov, side, cat, r, evidence, by, note) {
  const old = await one(c, 'SELECT * FROM provincial.member_right WHERE member_id = $1 AND province_code = $2 AND side = $3 AND category_code = $4 AND valid_to IS NULL FOR UPDATE', [memberId, prov, side, cat]);
  if (old && (r ? old.right_id === r.right_id : old.central_direct)) return false; if (old && !note) bad('note'); const { at } = await one(c, 'SELECT clock_timestamp() AS at');
  if (old) await c.query('UPDATE provincial.member_right SET valid_to = $2, ended_by = $3, end_note = $4 WHERE assign_id = $1', [old.assign_id, at, by, note]);
  await c.query('INSERT INTO provincial.member_right (member_id, province_code, side, category_code, right_id, territory_id, central_direct, evidence, valid_from, confirmed_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [memberId, prov, side, cat, r ? r.right_id : null, r ? r.territory_id : null, !r, evidence, at, by]); return true;
}
/** b = { member_id, province_code, side, category, right_id | central: true, evidence, note } */
async function assign(c, b, by) {
  await need(c); const id = str(b.member_id); if (!UUID_RE.test(id)) bad('member_id'); const side = sideOf(b.side); const cat = await catOf(c, b.category); const prov = str(b.province_code); const evidence = text(b.evidence, 'evidence', 3, 500); const note = str(b.note).slice(0, 300) || null; if (note && note.length < 3) bad('note');
  if (!(await one(c, `SELECT 1 FROM membership.member WHERE member_id = $1 AND status = 'active' FOR UPDATE`, [id])) || !(await one(c, MEMBER_IN, [id, prov]))) fail(404, 'member_not_found');
  if (await one(c, `SELECT 1 FROM provincial.right_claim WHERE member_id = $1 AND province_code = $2 AND side = $3 AND category_code = $4 AND state = 'review'`, [id, prov, side, cat])) fail(409, 'claim_waiting');
  let r = null; if (b.central !== true) { r = UUID_RE.test(str(b.right_id)) ? await one(c, `SELECT r.* FROM provincial.ceo_right r JOIN provincial.territory t USING (territory_id) WHERE r.right_id = $1 AND r.status = 'approved' AND r.side = $2 AND r.category_code = $3 AND r.province_code = $4 AND t.status IN ('pilot', 'active')`, [b.right_id, side, cat, prov]) : null; if (!r) fail(409, 'right_not_match'); }
  const done = await put(c, id, prov, side, cat, r, evidence, by, note); if (done && r) await tell(c, r.agent_org_id, r.right_id, 'มีลูกค้าใหม่ในขอบเขตของท่าน', `ฝั่ง${SIDE_TH[side]} ส่วนกลางยืนยันแล้ว`); return { ok: true, unchanged: !done };
}
/** ค้นสมาชิก พร้อมผู้ดูแลทั่วไป และผู้ดูแลแต่ละบริบท (ส่วนกลาง) */
async function members(c, q) {
  await need(c); const word = str(q.q).slice(0, 80); if (word.length < 2) return { members: [] };
  const rows = (await c.query(`SELECT v.member_id, p.province_code, p.province_name_th AS province, m.member_code, m.display_name AS name, m.member_type,
      (SELECT json_build_object('ceo_code', t.ceo_code, 'name', o.org_name, 'limited', t.limited_from IS NOT NULL) FROM provincial.territory t JOIN identity.organization o ON o.org_id = t.agent_org_id WHERE t.province_code = p.province_code AND t.status IN ('pilot', 'active') AND (t.shared_from IS NULL OR t.territory_id = (SELECT x.territory_id FROM provincial.member_ceo x WHERE x.member_id = v.member_id AND x.province_code = p.province_code AND x.valid_to IS NULL)) LIMIT 1) AS general,
      COALESCE((SELECT json_agg(json_build_object('assign_id', a.assign_id, 'side', a.side, 'category_code', a.category_code, 'category', k.name_th, 'central', a.central_direct, 'ceo_code', t.ceo_code, 'name', o.org_name, 'since', a.valid_from, 'evidence', a.evidence) ORDER BY a.side, k.sort) FROM provincial.member_right a JOIN provincial.right_category k ON k.code = a.category_code LEFT JOIN provincial.territory t USING (territory_id) LEFT JOIN identity.organization o ON o.org_id = t.agent_org_id WHERE a.member_id = v.member_id AND a.province_code = p.province_code AND a.valid_to IS NULL), '[]') AS contexts
     FROM provincial.v_member_province v JOIN membership.member m ON m.member_id = v.member_id AND m.status = 'active' JOIN registry.province p ON p.iso_code = v.iso_code WHERE m.display_name ILIKE $1 OR replace(m.member_code, '-', '') ILIKE replace($1, '-', '') ORDER BY m.display_name, p.province_name_th LIMIT 30`, [`%${word.replace(/[%_\\]/g, '\\$&')}%`])).rows;
  return { members: rows.map((r) => ({ ...r, contexts: r.contexts.map((x) => ({ ...x, side_th: SIDE_TH[x.side] })) })) };
}

/* ---------------- สิทธิซ้อน ---------------- */
/** CEO ยื่นคำขอดูแลลูกค้าในขอบเขตของตน · ตอบแค่ว่ามีผู้ดูแลอยู่หรือไม่ ไม่บอกว่าใคร */
async function claim(c, org, b, actor) {
  await needOpen(c); const side = sideOf(b.side); const cat = await catOf(c, b.category); const prov = str(b.province_code); const evidence = text(b.evidence, 'evidence', 10, 1000); if (b.consent !== true) bad('consent'); const code = str(b.member_code).replace(/[^A-Za-z0-9]/g, '').toUpperCase(); if (code.length < 5 || code.length > 30) bad('member_code');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`right_claim:${org.org_id}`]);
  const r = await one(c, `SELECT r.* FROM provincial.ceo_right r JOIN provincial.territory t USING (territory_id) WHERE r.agent_org_id = $1 AND r.province_code = $2 AND r.side = $3 AND r.category_code = $4 AND r.status = 'approved' AND provincial.right_live(r.right_id, now()) AND t.status IN ('pilot', 'active')`, [org.org_id, prov, side, cat]); if (!r) fail(409, 'no_right');
  if ((await one(c, `SELECT count(*)::int AS n FROM provincial.right_claim WHERE claimant_org_id = $1 AND created_at > now() - interval '1 day'`, [org.org_id])).n >= 50) fail(429, 'claim_limit');
  const m = await one(c, `SELECT m.member_id FROM membership.member m WHERE upper(replace(m.member_code, '-', '')) = $1 AND m.status = 'active'`, [code]); if (!m || !(await one(c, MEMBER_IN, [m.member_id, prov]))) fail(404, 'member_not_matched');
  const now = await one(c, `SELECT right_id, central_direct FROM provincial.member_right WHERE member_id = $1 AND province_code = $2 AND side = $3 AND category_code = $4 AND valid_to IS NULL`, [m.member_id, prov, side, cat]); if (now && now.right_id === r.right_id) fail(409, 'already_yours');
  const old = await one(c, `SELECT claim_id, claim_no FROM provincial.right_claim WHERE member_id = $1 AND province_code = $2 AND side = $3 AND category_code = $4 AND claimant_org_id = $5 AND state IN ('open', 'review')`, [m.member_id, prov, side, cat, org.org_id]); if (old) return { ...old, taken: Boolean(now) };
  const k = await one(c, 'INSERT INTO provincial.right_claim (member_id, province_code, side, category_code, right_id, claimant_org_id, evidence, consent, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8) RETURNING claim_id, claim_no', [m.member_id, prov, side, cat, r.right_id, org.org_id, evidence, actor]); return { ...k, taken: Boolean(now) };
}
async function dropClaim(c, org, id) { await need(c); if (!UUID_RE.test(str(id))) fail(404, 'claim_not_found'); const n = (await c.query(`UPDATE provincial.right_claim SET state = 'cancelled', version = version + 1 WHERE claim_id = $1 AND claimant_org_id = $2 AND state = 'open'`, [id, org.org_id])).rowCount; if (!n) fail(409, 'claim_closed'); return { ok: true }; }
const HELD = `(SELECT COALESCE(sum(CASE WHEN x.buyer_claim_id = k.claim_id THEN x.buyer_held ELSE 0 END + CASE WHEN x.seller_claim_id = k.claim_id THEN x.seller_held ELSE 0 END), 0)::float8 FROM provincial.fee_split x WHERE x.status = 'active' AND k.claim_id IN (x.buyer_claim_id, x.seller_claim_id))`;
/** ผู้ดูแลที่มีสิทธิอยู่ตอนนี้ โดยไม่นับคำขอที่กำลังพิจารณา */
async function holder(c, k) {
  const iso = (await one(c, 'SELECT iso_code FROM registry.province WHERE province_code = $1', [k.province_code])).iso_code; const f = async (at) => one(c, 'SELECT x.*, o.org_name AS name, t.ceo_code FROM provincial.ceo_for($1, $2, $3, $4, $5, $6) x LEFT JOIN provincial.territory t ON t.territory_id = x.territory_id LEFT JOIN identity.organization o ON o.org_id = x.agent_org_id', ['member', k.member_id, iso, at, k.side, k.category_code]);
  return f(k.hold_from ? new Date(new Date(k.hold_from).getTime() - 1) : new Date());
}
async function claims(c, q) {
  await need(c); const done = str(q.state) === 'done';
  const rows = (await c.query(`SELECT k.*, m.display_name AS member_name, m.member_code, p.province_name_th AS province, g.name_th AS category, o.org_name AS claimant, ${HELD} AS held FROM provincial.right_claim k JOIN membership.member m USING (member_id) JOIN registry.province p USING (province_code) JOIN provincial.right_category g ON g.code = k.category_code JOIN identity.organization o ON o.org_id = k.claimant_org_id
     WHERE ${done ? `k.state IN ('resolved', 'rejected', 'cancelled')` : `k.state IN ('open', 'review')`} ORDER BY ${done ? 'COALESCE(k.decided_at, k.created_at) DESC' : `(k.state = 'review') DESC, k.created_at`} LIMIT 100`)).rows; const out = [];
  for (const k of rows) { const h = done ? null : await holder(c, k); out.push({ claim_id: k.claim_id, claim_no: k.claim_no, member_name: k.member_name, member_code: k.member_code, province: k.province, side_th: SIDE_TH[k.side], category: k.category, claimant: k.claimant, evidence: k.evidence, state: k.state, state_th: CLAIM_TH[k.state], hold_from: k.hold_from, hold_to: k.hold_to, held: k.held, winner_th: WIN_TH[k.winner] || null, decision_note: k.decision_note, decided_at: k.decided_at, decided_by: k.decided_by, version: k.version, created_at: k.created_at, now: h && { reason: h.reason, name: h.name, ceo_code: h.ceo_code } }); } // eslint-disable-line no-await-in-loop
  return { claims: out };
}
/** act: hold พักส่วนแบ่ง · decide { winner, note } · มียอดพักอยู่ คนตัดสินต้องไม่ใช่คนที่สั่งพัก */
async function judge(c, id, act, b, by) {
  await need(c); if (!UUID_RE.test(str(id))) fail(404, 'claim_not_found'); const ref = await one(c, 'SELECT member_id FROM provincial.right_claim WHERE claim_id = $1', [id]); if (!ref) fail(404, 'claim_not_found'); await c.query('SELECT 1 FROM membership.member WHERE member_id = $1 FOR UPDATE', [ref.member_id]);
  const k = await one(c, 'SELECT * FROM provincial.right_claim WHERE claim_id = $1 FOR UPDATE', [id]); if (!['open', 'review'].includes(k.state)) fail(409, 'claim_closed'); versionOf(b, k);
  if (act === 'hold') {
    if (k.state !== 'open') fail(409, 'wrong_status'); if (!(await isOpen(c))) fail(409, 'ceo_right_closed'); const note = text(b.note, 'note', 3, 500);
    if (await one(c, `SELECT 1 FROM provincial.right_claim WHERE member_id = $1 AND province_code = $2 AND side = $3 AND category_code = $4 AND state = 'review'`, [k.member_id, k.province_code, k.side, k.category_code])) fail(409, 'claim_waiting');
    await c.query(`UPDATE provincial.right_claim SET state = 'review', hold_from = clock_timestamp(), held_by = $2, decision_note = $3, version = version + 1 WHERE claim_id = $1`, [id, by, note]); return { ok: true };
  }
  const winner = str(b.winner); if (!WIN_TH[winner]) bad('winner'); const note = text(b.note, 'note', 3, 500); await require('./feeSplit').sync(c); // eslint-disable-line global-require
  const held = (await one(c, `SELECT ${HELD} AS n FROM provincial.right_claim k WHERE k.claim_id = $1`, [id])).n; if (held > 0 && k.held_by === by) fail(409, 'second_person_required');
  if (!k.hold_from && await one(c, `SELECT 1 FROM provincial.right_claim WHERE member_id = $1 AND province_code = $2 AND side = $3 AND category_code = $4 AND state = 'review'`, [k.member_id, k.province_code, k.side, k.category_code])) fail(409, 'claim_waiting');
  const r = await one(c, `SELECT r.*, t.status AS ts FROM provincial.ceo_right r JOIN provincial.territory t USING (territory_id) WHERE r.right_id = $1`, [k.right_id]); if (winner === 'claimant' && (r.status !== 'approved' || !['pilot', 'active'].includes(r.ts))) fail(409, 'right_not_match');
  const h = winner === 'keep' ? await holder(c, k) : null; const win = winner === 'claimant' ? [r.territory_id, r.right_id] : h && h.reason === 'ok' ? [h.territory_id, h.right_id] : [null, null];
  await c.query(`UPDATE provincial.right_claim SET state = $2, winner = $3, winner_territory = $4, winner_right = $5, decided_by = $6, decided_at = now(), decision_note = $7, hold_to = CASE WHEN hold_from IS NULL THEN NULL ELSE clock_timestamp() END, version = version + 1 WHERE claim_id = $1`, [id, winner === 'keep' ? 'rejected' : 'resolved', winner, win[0], win[1], by, note]);
  if (winner !== 'keep') await put(c, k.member_id, k.province_code, k.side, k.category_code, winner === 'claimant' ? r : null, `${k.claim_no} ${note}`.slice(0, 500), by, `ตัดสินตาม ${k.claim_no}`);
  if (k.hold_from) await require('./feeSplit').sync(c); // eslint-disable-line global-require
  await tell(c, k.claimant_org_id, id, `ผลพิจารณา ${k.claim_no}`, `${WIN_TH[winner]} ${note}`); return { ok: true, released: held };
}

/* ---------------- หน้าจอ ---------------- */
async function board(c, q) {
  if (!(await ready(c))) return { ready: false }; const s = await one(c, 'SELECT open, updated_at FROM provincial.right_setting'); const f = str(q.show) || 'waiting'; const word = str(q.q).slice(0, 80); const prov = str(q.province);
  const w = { waiting: `r.status IN ('requested', 'review') OR (r.end_ask IS NOT NULL AND r.status IN ('approved', 'suspended'))`, active: `r.status IN ('approved', 'suspended')`, closed: `r.status IN ('rejected', 'revoked', 'cancelled')` }[f] || bad('show');
  const rows = (await c.query(`${R_SQL} WHERE (${w}) AND ($1 = '' OR o.org_name ILIKE '%' || $1 || '%' OR t.ceo_code ILIKE '%' || $1 || '%') AND ($2 = '' OR r.province_code = $2) ORDER BY ${f === 'waiting' ? 'r.created_at' : 'o.org_name, p.province_name_th'}, k.sort, r.side LIMIT 500`, [word.replace(/[%_\\]/g, '\\$&'), prov])).rows.map((r) => viewRight(r, true));
  const n = await one(c, `SELECT (SELECT count(*)::int FROM provincial.ceo_right WHERE status IN ('requested', 'review') OR (end_ask IS NOT NULL AND status IN ('approved', 'suspended'))) AS waiting, (SELECT count(*)::int FROM provincial.right_claim WHERE state IN ('open', 'review')) AS claims,
     (SELECT count(DISTINCT agent_org_id)::int FROM provincial.ceo_right WHERE status = 'approved') AS ceos, (SELECT count(*)::int FROM provincial.ceo_right WHERE status = 'approved') AS scopes, (SELECT count(DISTINCT member_id)::int FROM provincial.member_right WHERE valid_to IS NULL) AS members, (SELECT COALESCE(sum(buyer_held + seller_held), 0)::float8 FROM provincial.fee_split WHERE status = 'active') AS held`);
  const ceos = (await c.query(`SELECT t.territory_id, t.ceo_code, o.org_name AS name, t.province_code, p.province_name_th AS province, t.limited_from IS NOT NULL AS limited FROM provincial.territory t JOIN identity.organization o ON o.org_id = t.agent_org_id JOIN registry.province p USING (province_code) WHERE t.status IN ('pilot', 'active') ORDER BY p.province_name_th, t.ceo_code LIMIT 500`)).rows;
  return { ready: true, open: s.open, counts: n, categories: await cats(c), rights: rows, ceos };
}
async function switchTo(c, b, by) { await need(c); if (typeof b.open !== 'boolean') bad('open'); await c.query('UPDATE provincial.right_setting SET open = $1, updated_by = $2, updated_at = now()', [b.open, by]); return { ok: true, open: b.open }; }
const events = async (c, id) => {
  await need(c); if (!UUID_RE.test(str(id))) fail(404, 'right_not_found'); const has = (await one(c, `SELECT to_regclass('authn.platform_admin') IS NOT NULL AS ok`)).ok;
  const names = new Map(has ? (await c.query(`SELECT admin_id::text AS id, display_name FROM authn.platform_admin WHERE 'admin:' || admin_id IN (SELECT actor FROM provincial.ceo_right_event WHERE right_id = $1)`, [id])).rows.map((x) => [x.id, x.display_name]) : []);
  return { events: (await c.query('SELECT status, before, note, actor, created_at FROM provincial.ceo_right_event WHERE right_id = $1 ORDER BY event_id DESC LIMIT 100', [id])).rows.map(({ actor, ...e }) => ({ ...e, status_th: STATUS_TH[e.status], by: names.get(actor.slice(6)) || (/^admin:/.test(actor) ? 'ส่วนกลาง' : actor === 'system' ? 'ระบบ' : 'CEO') })) };
};

/** หน้าของ CEO: ขอบเขต คำขอ และจำนวนลูกค้า (นับคนไม่ซ้ำ) · พื้นที่ที่รออนุมัติไม่แสดงข้อมูลลูกค้า */
const MINE = `provincial.member_right a JOIN provincial.ceo_right r USING (right_id) JOIN provincial.territory t ON t.territory_id = a.territory_id WHERE t.agent_org_id = $1 AND a.valid_to IS NULL AND r.status = 'approved' AND provincial.right_live(r.right_id, now()) AND t.status IN ('pilot', 'active')`;
async function mine(c, org) {
  if (!(await ready(c))) return { ready: false }; const open = await isOpen(c); const rows = (await c.query(`${R_SQL} WHERE r.agent_org_id = $1 AND (r.status NOT IN ('revoked', 'cancelled', 'rejected') OR r.updated_at > now() - interval '90 days') ORDER BY p.province_name_th, k.sort, r.side`, [org.org_id])).rows.map((r) => viewRight(r));
  const full = (await c.query(`SELECT t.province_code, p.province_name_th AS province, t.ceo_code, t.status FROM provincial.territory t JOIN registry.province p USING (province_code) WHERE t.agent_org_id = $1 AND t.status <> 'ended' AND t.limited_from IS NULL ORDER BY 2`, [org.org_id])).rows.map((t) => ({ ...t, status_th: PV.STATUS_TH[t.status] }));
  const n = await one(c, `SELECT count(DISTINCT a.member_id)::int AS members, count(DISTINCT a.member_id) FILTER (WHERE a.side = 'buyer')::int AS buyers, count(DISTINCT a.member_id) FILTER (WHERE a.side = 'seller')::int AS sellers FROM ${MINE}`, [org.org_id]);
  const cl = (await c.query(`SELECT k.claim_id, k.claim_no, k.side, p.province_name_th AS province, g.name_th AS category, k.state, k.winner, CASE WHEN k.state IN ('resolved', 'rejected') THEN k.decision_note END AS note, m.member_code, k.created_at, k.decided_at FROM provincial.right_claim k JOIN registry.province p USING (province_code) JOIN provincial.right_category g ON g.code = k.category_code JOIN membership.member m USING (member_id) WHERE k.claimant_org_id = $1 ORDER BY k.created_at DESC LIMIT 50`, [org.org_id])).rows.map((k) => ({ ...k, side_th: SIDE_TH[k.side], state_th: k.winner ? WIN_TH[k.winner] : CLAIM_TH[k.state] }));
  return { ready: true, open, rights: rows, full, counts: n, claims: cl, categories: await cats(c), provinces: open ? (await c.query('SELECT province_code, province_name_th AS name FROM registry.province ORDER BY province_name_th')).rows : [] };
}
async function customers(c, org, q) {
  await need(c); const a = [org.org_id]; const w = []; const add = (s, v) => { a.push(v); w.push(s.replace('?', `$${a.length}`)); }; if (str(q.province)) add('a.province_code = ?', str(q.province)); if (str(q.side)) add('a.side = ?', sideOf(q.side)); if (str(q.category)) add('a.category_code = ?', str(q.category));
  const page = Math.min(Math.max(parseInt(q.page, 10) || 1, 1), 1000); const rows = (await c.query(`SELECT m.member_id, m.member_code, m.display_name AS name, json_agg(json_build_object('province', p.province_name_th, 'side', a.side, 'category', g.name_th, 'since', a.valid_from) ORDER BY p.province_name_th, a.side, g.sort) AS contexts, count(*) OVER ()::int AS total
     FROM ${MINE.replace(' WHERE ', ' JOIN membership.member m ON m.member_id = a.member_id JOIN registry.province p ON p.province_code = a.province_code JOIN provincial.right_category g ON g.code = a.category_code WHERE ')}${w.length ? ` AND ${w.join(' AND ')}` : ''} GROUP BY 1, 2, 3 ORDER BY m.display_name, m.member_id LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, a)).rows; const total = rows.length ? rows[0].total : 0;
  return { total, page, pages: Math.max(1, Math.ceil(total / PAGE)), members: rows.map((r) => ({ member_code: r.member_code, name: r.name, contexts: r.contexts.map((x) => ({ ...x, side_th: SIDE_TH[x.side] })) })) };
}

module.exports = { ready, isOpen, lookup, cats, request, giveUp, decide, give, assign, members, claim, dropClaim, claims, judge, board, switchTo, events, mine, customers, SIDE_TH };
