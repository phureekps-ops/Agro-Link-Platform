/**
 * หลาย CEO ต่อจังหวัด (db/grant_provincial_multi_ceo_mc1.sql)
 *   ทุกจังหวัดมี CEO ได้หลายราย · มีรายเดียว = ดูแลสมาชิกทั้งจังหวัด · เพิ่มรายที่สองเมื่อใด จังหวัดเข้า provincial.multi_ceo เอง
 *   สมาชิกเดิมอยู่กับ CEO เดิม จากนั้น CEO แต่ละรายดูแลเฉพาะสมาชิกที่ส่วนกลางยืนยันให้
 *   ระบบเสนอชื่อ CEO จากขอบเขตที่ตั้งไว้ (ตลาด → อำเภอ → ประเภทธุรกิจ) เสนอเมื่อตรงรายเดียวเท่านั้น · มีผลเมื่อส่วนกลางกดยืนยัน
 *   ประวัติผู้ดูแลเก็บทุกช่วงเวลา มีผลตั้งแต่ตอนยืนยัน ย้อนหลังไม่ได้ · ยังไม่ยืนยัน = ส่วนแบ่งและการติดตามอยู่กับส่วนกลาง
 *   ลิงก์ชวนแสดงให้ส่วนกลางเห็นเท่านั้น ไม่ใช้เลือก CEO
 */
const PV = require('./provincial');
const C = require('./memberCatalog');

const { str } = PV;
const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KIND_TH = { market: 'ตลาด', district: 'อำเภอ', business: 'ประเภทธุรกิจ' };
const BASIS_TH = { market: 'ตรงกับตลาด', district: 'ตรงกับอำเภอ', business: 'ตรงกับประเภทธุรกิจ', manual: 'ส่วนกลางเลือกเอง', existing: 'อยู่กับ CEO เดิม' };
const PAGE = 50;

let cache = false;
async function ready(c) {
  if (!cache) cache = (await c.query(`SELECT to_regclass('provincial.member_ceo') IS NOT NULL AND to_regclass('provincial.pool_request') IS NOT NULL AS ok`)).rows[0].ok;
  return cache;
}
const need = async (c) => { if (!(await ready(c))) fail(503, 'multi_ceo_not_ready'); };

/** CEO ที่ทำงานอยู่ตอนนี้ของสมาชิกแต่ละราย: { sql ต่อท้าย FROM, id, name } · v = ชื่อย่อที่มี member_id และ region_code */
async function ownerJoin(c, v = 'v') {
  const base = (cond) => `(SELECT p.iso_code, tt.agent_org_id, o.org_name AS agent_name FROM provincial.territory tt JOIN registry.province p ON p.province_code = tt.province_code JOIN identity.organization o ON o.org_id = tt.agent_org_id WHERE tt.status IN ('pilot', 'active')${cond})`;
  if (!(await ready(c))) return { sql: `LEFT JOIN ${base('')} t1 ON t1.iso_code = ${v}.region_code`, id: 't1.agent_org_id', name: 't1.agent_name', open: 'false', since: `${v}.created_at` };
  return {
    sql: `LEFT JOIN ${base(' AND tt.shared_from IS NULL')} t1 ON t1.iso_code = ${v}.region_code
        LEFT JOIN (SELECT mc.member_id, mc.valid_from, p.iso_code, tt.agent_org_id, o.org_name AS agent_name FROM provincial.member_ceo mc JOIN provincial.territory tt USING (territory_id) JOIN registry.province p ON p.province_code = mc.province_code JOIN identity.organization o ON o.org_id = tt.agent_org_id
                    WHERE mc.valid_to IS NULL AND tt.status IN ('pilot', 'active')) t2 ON t2.member_id = ${v}.member_id AND t2.iso_code = ${v}.region_code
        LEFT JOIN (SELECT DISTINCT p.iso_code FROM provincial.territory tt JOIN registry.province p ON p.province_code = tt.province_code WHERE tt.status IN ('pilot', 'active') AND tt.shared_from IS NOT NULL) t3 ON t3.iso_code = ${v}.region_code`,
    id: 'COALESCE(t1.agent_org_id, t2.agent_org_id)', name: 'COALESCE(t1.agent_name, t2.agent_name)', open: '(t3.iso_code IS NOT NULL AND t2.member_id IS NULL)', since: `COALESCE(t2.valid_from, ${v}.created_at)` };
}
/** SQL: บัญชี (type, id) อยู่กับเขตนี้หรือไม่ · p = พารามิเตอร์เลขเขต (NULL = ไม่กรอง) */
const inTerritory = (type, id, p, at = 'now()') => `(${p}::uuid IS NULL OR provincial.assigned_at('${type}', ${id}, (SELECT z.province_code FROM provincial.territory z WHERE z.territory_id = ${p}::uuid), ${at}) = ${p}::uuid)`;
/**
 * SQL: บัญชี (type, id) เป็นของเขต tid ณ เวลา at หรือไม่ · ก่อนจังหวัดมี CEO หลายราย เขตนี้ดูแลทั้งจังหวัด จึงนับทุกราย
 * ใช้กับข้อมูลย้อนหลัง (KPI งานขนส่ง แดชบอร์ด แผน 90 วัน) ผู้เรียกต้องกรองจังหวัดเอง · ทุกตัวเป็นข้อความ SQL
 */
const ownedAt = (type, id, prov, at, tid) => `CASE WHEN ${at} < (SELECT z9.shared_from FROM provincial.territory z9 WHERE z9.territory_id = ${tid}) THEN true ELSE COALESCE(provincial.assigned_at(${type}, ${id}, ${prov}, ${at}) = ${tid}, false) END`;
/** เลขเขตที่ต้องใช้กรอง · จังหวัดละ 1 ราย = null */
const filterOf = (t) => (t && t.shared ? t.territory_id : null);

/* ---------------- จังหวัดและขอบเขต ---------------- */
/** CEO ทุกรายของจังหวัด (ยังไม่สิ้นสุด) พร้อมขอบเขต */
async function ceos(c, provinceCode = null) {
  if (!(await ready(c))) return [];
  return (await c.query(
    `SELECT t.territory_id, t.province_code, t.ceo_code, t.agent_org_id, o.org_name AS agent_name, t.status, t.scope_label, t.contract_no, to_char(t.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(t.ends_on, 'YYYY-MM-DD') AS ends_on, t.shared_from IS NOT NULL AS shared,
            CASE WHEN t.shared_from IS NOT NULL THEN (SELECT count(*)::int FROM provincial.member_ceo m WHERE m.territory_id = t.territory_id AND m.valid_to IS NULL) END AS members,
            COALESCE((SELECT json_agg(json_build_object('kind', s.kind, 'value', s.value) ORDER BY s.kind, s.value) FROM provincial.ceo_scope s WHERE s.territory_id = t.territory_id), '[]') AS scopes
       FROM provincial.territory t JOIN identity.organization o ON o.org_id = t.agent_org_id WHERE t.status <> 'ended' AND ($1::text IS NULL OR t.province_code = $1) ORDER BY t.province_code, t.ceo_code`, [provinceCode],
  )).rows.map((t) => ({ ...t, status_th: PV.STATUS_TH[t.status], scopes: t.scopes.map((s) => ({ ...s, kind_th: KIND_TH[s.kind], label: s.kind === 'business' ? (C.BY_CODE.get(s.value) || { th: s.value }).th : s.value })) }));
}
const multi = async (c, provinceCode) => (await ready(c)) && (await c.query('SELECT 1 FROM provincial.multi_ceo WHERE province_code = $1', [provinceCode])).rowCount > 0;
async function multiSet(c) { return new Set((await ready(c)) ? (await c.query('SELECT province_code FROM provincial.multi_ceo')).rows.map((r) => r.province_code) : []); }
/** ผู้ดูแลหน้าเว็บจังหวัด = CEO รายแรกที่ยังดูแลอยู่ (จังหวัดหลาย CEO มีหน้าเว็บหน้าเดียว) */
async function pageEditor(c, provinceCode) {
  return (await c.query(`SELECT t.territory_id, t.agent_org_id, o.org_name FROM provincial.territory t JOIN identity.organization o ON o.org_id = t.agent_org_id WHERE t.province_code = $1 AND t.status <> 'ended' ORDER BY t.created_at LIMIT 1`, [provinceCode])).rows[0] || null;
}
/** แบ่งจังหวัดเป็นหลาย CEO (เรียกเองเมื่อเพิ่มรายที่สอง) · สมาชิกและเป้าเดิมอยู่กับ CEO เดิม */
async function open(c, provinceCode, by) {
  await need(c); if (await multi(c, provinceCode)) return { unchanged: true, kept: 0 };
  const kept = (await c.query('SELECT provincial.share_province($1, $2) AS n', [provinceCode, by])).rows[0].n;
  if ((await c.query(`SELECT to_regclass('provincial.target') IS NOT NULL AS ok`)).rows[0].ok) {
    await c.query(`INSERT INTO provincial.ceo_target (territory_id, period, metric, target_value, note, set_by) SELECT t.territory_id, g.period, g.metric, g.target_value, 'ยกมาจากเป้าของจังหวัด', $2 FROM provincial.target g JOIN provincial.territory t ON t.province_code = g.province_code AND t.status <> 'ended'
       WHERE g.province_code = $1 AND g.period >= to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM') ON CONFLICT DO NOTHING`, [provinceCode, by]);
  }
  return { kept };
}
/** CEO ที่ยังดูแลจังหวัดนี้อยู่ (ยังไม่สิ้นสุด) */
const live = async (c, provinceCode) => (await c.query(`SELECT t.territory_id, t.agent_org_id, o.org_name AS agent_name FROM provincial.territory t JOIN identity.organization o ON o.org_id = t.agent_org_id WHERE t.province_code = $1 AND t.status <> 'ended' ORDER BY t.created_at`, [provinceCode])).rows;
/**
 * สัญญาของ CEO รายอื่นที่เขียนไว้ว่าจังหวัดนี้มีรายเดียว: ส่วนกลางต้องยืนยันว่าตกลงแก้กับ CEO รายนั้นแล้ว จึงเพิ่มรายใหม่ได้
 * คืนข้อความที่เก็บไว้ในประวัติ หรือ null เมื่อไม่มีสัญญาแบบนั้น
 */
async function askExclusive(c, provinceCode, agentId, b) {
  if (await multi(c, provinceCode)) return null; // แบ่งเป็นหลาย CEO แล้ว = ยืนยันไปแล้วตอนเพิ่มรายที่สอง
  if (!(await c.query(`SELECT to_regclass('provincial.contract') IS NOT NULL AS ok`)).rows[0].ok) return null;
  const k = (await c.query(`SELECT k.contract_no, o.org_name AS by FROM provincial.contract k JOIN identity.organization o ON o.org_id = k.agent_org_id LEFT JOIN provincial.territory t ON t.territory_id = k.territory_id
     WHERE k.province_code = $1 AND k.agent_org_id <> $2 AND NOT k.shared AND k.ends_on >= (now() AT TIME ZONE 'Asia/Bangkok')::date AND (k.status IN ('offered', 'submitted') OR (k.status = 'signed' AND t.status IS DISTINCT FROM 'ended')) ORDER BY k.created_at`, [provinceCode, agentId])).rows;
  if (!k.length) return null; if (!b || b.ack_exclusive !== true) fail(409, 'exclusive_contract', { contracts: k });
  return `ส่วนกลางยืนยันว่าตกลงกับ CEO เดิมแล้ว (สัญญา ${k.map((x) => x.contract_no).join(', ')} ระบุว่ามีรายเดียว)`;
}
const label = (v) => { const s = str(v).replace(/\s+/g, ' '); if (s.length > 200) fail(400, 'invalid_input', { field: 'scope_label' }); return s || null; };
/** ขอบเขตของ CEO: แทนทั้งชุด · ตลาดหรืออำเภอเดียวกันเป็นของ CEO ได้รายเดียว */
async function setScope(c, territoryId, b, by) {
  await need(c); if (!UUID_RE.test(str(territoryId))) fail(404, 'territory_not_found');
  const t = (await c.query(`SELECT t.*, p.iso_code FROM provincial.territory t JOIN registry.province p USING (province_code) WHERE t.territory_id = $1 AND t.status <> 'ended' FOR UPDATE OF t`, [territoryId])).rows[0]; if (!t) fail(404, 'territory_not_found');
  if (!t.shared_from) fail(409, 'single_ceo_province');
  const list = (k) => { if (b[k] !== undefined && !Array.isArray(b[k])) fail(400, 'invalid_input', { field: k }); return [...new Set((b[k] || []).map((x) => str(x).replace(/\s+/g, ' ')).filter(Boolean))]; };
  const v = { market: list('markets'), district: list('districts'), business: list('businesses') };
  if (v.market.length > 30 || v.market.some((x) => x.length < 2 || x.length > 120)) fail(400, 'invalid_input', { field: 'markets' });
  if (v.district.length > 60 || v.district.some((x) => !/^TH-\d{2}-\d{2}$/.test(x) || !x.startsWith(`${t.iso_code}-`))) fail(400, 'invalid_input', { field: 'districts' });
  if (v.business.some((x) => !C.BY_CODE.has(x))) fail(400, 'invalid_input', { field: 'businesses' });
  for (const kind of ['market', 'district']) {
    const dup = (await c.query(`SELECT s.value, o.org_name FROM provincial.ceo_scope s JOIN provincial.territory x USING (territory_id) JOIN identity.organization o ON o.org_id = x.agent_org_id
       WHERE x.province_code = $1 AND x.status <> 'ended' AND x.territory_id <> $2 AND s.kind = $3 AND lower(s.value) = ANY($4::text[]) LIMIT 1`, [t.province_code, territoryId, kind, v[kind].map((x) => x.toLowerCase())])).rows[0]; // eslint-disable-line no-await-in-loop
    if (dup) fail(409, 'scope_taken', { value: dup.value, by: dup.org_name });
  }
  await c.query('DELETE FROM provincial.ceo_scope WHERE territory_id = $1', [territoryId]);
  for (const [kind, vals] of Object.entries(v)) if (vals.length) await c.query('INSERT INTO provincial.ceo_scope (territory_id, kind, value, created_by) SELECT $1, $2, unnest($3::text[]), $4', [territoryId, kind, vals, by]); // eslint-disable-line no-await-in-loop
  if (b.scope_label !== undefined) await c.query('UPDATE provincial.territory SET scope_label = $2, updated_at = now() WHERE territory_id = $1', [territoryId, label(b.scope_label)]);
  return { ceos: await ceos(c, t.province_code) };
}
/** ตลาดที่ให้เลือกตอนสมัคร { 'TH-13': ['ตลาดไท', ...] } */
async function markets(c) {
  if (!(await ready(c))) return {}; const out = {};
  (await c.query(`SELECT p.iso_code, s.value FROM provincial.ceo_scope s JOIN provincial.territory t USING (territory_id) JOIN registry.province p USING (province_code) WHERE s.kind = 'market' AND t.status IN ('pilot', 'active') ORDER BY s.value`)).rows.forEach((r) => { (out[r.iso_code] = out[r.iso_code] || []).push(r.value); });
  return out;
}
/** จังหวัดที่มี CEO หลายรายทำงานอยู่ (หน้าสมัครบอกว่าส่วนกลางจะยืนยันผู้ดูแลให้) */
const sharedIsos = async (c) => ((await ready(c)) ? (await c.query(`SELECT DISTINCT p.iso_code FROM provincial.territory t JOIN registry.province p USING (province_code) WHERE t.shared_from IS NOT NULL AND t.status IN ('pilot', 'active')`)).rows.map((r) => r.iso_code) : []);
async function saveMarket(c, memberId, iso, v) {
  const m = str(v); if (!m || !(await ready(c))) return; if (!((await markets(c))[iso] || []).includes(m)) fail(400, 'invalid_input', { field: 'market' });
  await c.query('INSERT INTO provincial.member_market (member_id, market) VALUES ($1, $2) ON CONFLICT (member_id) DO UPDATE SET market = EXCLUDED.market', [memberId, m]);
}

/* ---------------- สมาชิกที่รอยืนยัน CEO ---------------- */
/** สมาชิกในจังหวัดหลาย CEO พร้อม CEO ปัจจุบันและ CEO ที่ระบบเสนอ */
const ROWS = `SELECT v.member_id, p.province_code, p.province_name_th, m.member_code, m.member_type, m.display_name AS name, v.district_code, k.market, m.created_at, b.codes,
        x.assign_id, x.territory_id, x.valid_from, x.basis AS now_basis,
        (SELECT o.org_name FROM membership.registration r JOIN provincial.invite i USING (invite_id) JOIN identity.organization o ON o.org_id = i.agent_org_id WHERE r.member_id = v.member_id) AS invited_by,
        g.territory_id AS suggest_id, g.basis AS suggest_basis
   FROM provincial.v_member_province v JOIN membership.member m ON m.member_id = v.member_id AND m.status = 'active' JOIN registry.province p ON p.iso_code = v.iso_code JOIN provincial.multi_ceo z ON z.province_code = p.province_code
   LEFT JOIN provincial.member_market k ON k.member_id = v.member_id
   LEFT JOIN provincial.member_ceo x ON x.member_id = v.member_id AND x.province_code = p.province_code AND x.valid_to IS NULL
   LEFT JOIN LATERAL (SELECT array_agg(q.code ORDER BY q.code) AS codes FROM membership.member_business q WHERE q.member_id = v.member_id AND q.removed_at IS NULL) b ON true
   LEFT JOIN LATERAL (SELECT h.territory_id, h.basis FROM (
        SELECT s.kind AS basis, min(s.territory_id::text)::uuid AS territory_id, count(DISTINCT s.territory_id) AS n FROM provincial.ceo_scope s JOIN provincial.territory t USING (territory_id)
         WHERE t.province_code = p.province_code AND t.status IN ('pilot', 'active') AND ((s.kind = 'market' AND lower(s.value) = lower(k.market)) OR (s.kind = 'district' AND s.value = v.district_code) OR (s.kind = 'business' AND s.value = ANY(b.codes))) GROUP BY s.kind) h
         WHERE h.n = 1 ORDER BY array_position(ARRAY['market', 'district', 'business'], h.basis) LIMIT 1) g ON x.assign_id IS NULL`;
const view = (r) => ({ member_id: r.member_id, member_code: r.member_code, name: r.name, member_type: r.member_type, province_code: r.province_code, province: r.province_name_th, district_code: r.district_code, market: r.market, created_at: r.created_at,
  businesses: (r.codes || []).map((x) => (C.BY_CODE.get(x) || { th: x }).th), invited_by: r.invited_by, territory_id: r.territory_id, since: r.valid_from, basis_th: BASIS_TH[r.now_basis] || null,
  suggest: r.suggest_id ? { territory_id: r.suggest_id, basis: r.suggest_basis, basis_th: BASIS_TH[r.suggest_basis] } : null });

async function queue(c, q) {
  await need(c); const args = []; const where = []; const add = (s, v) => { args.push(v); where.push(s.replace(/\?/g, `$${args.length}`)); };
  const state = str(q.state) || 'waiting'; const prov = str(q.province); const ceo = str(q.territory); const word = str(q.q).slice(0, 80);
  if (prov) add('r.province_code = ?', prov);
  const base = where.length ? `WHERE ${where.join(' AND ')}` : ''; const n = args.length;
  const counts = (await c.query(`SELECT count(*) FILTER (WHERE r.assign_id IS NULL)::int AS waiting, count(*) FILTER (WHERE r.assign_id IS NULL AND r.suggest_id IS NOT NULL)::int AS suggested, count(*) FILTER (WHERE r.assign_id IS NOT NULL)::int AS assigned FROM (${ROWS}) r ${base}`, args.slice(0, n))).rows[0];
  if (state === 'waiting') where.push('r.assign_id IS NULL'); else if (state === 'assigned') where.push('r.assign_id IS NOT NULL'); else if (state !== 'all') fail(400, 'invalid_input', { field: 'state' });
  if (ceo) { if (!UUID_RE.test(ceo)) fail(400, 'invalid_input', { field: 'territory' }); add('(r.territory_id = ?::uuid OR r.suggest_id = ?::uuid)', ceo); }
  if (word) add(`(r.name ILIKE ? OR replace(r.member_code, '-', '') ILIKE replace(?, '-', ''))`, `%${word.replace(/[%_\\]/g, '\\$&')}%`);
  const page = Math.min(Math.max(parseInt(q.page, 10) || 1, 1), 2000);
  const rows = (await c.query(`SELECT r.*, count(*) OVER ()::int AS total FROM (${ROWS}) r ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY (r.suggest_id IS NULL), r.created_at, r.member_id LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, args)).rows;
  return { counts, total: rows.length ? rows[0].total : 0, page, pages: Math.max(1, Math.ceil((rows.length ? rows[0].total : 0) / PAGE)), members: rows.map(view) };
}
async function put(c, memberId, t, basis, by, note) {
  const old = (await c.query('SELECT * FROM provincial.member_ceo WHERE member_id = $1 AND province_code = $2 AND valid_to IS NULL FOR UPDATE', [memberId, t.province_code])).rows[0];
  if (old && old.territory_id === t.territory_id) return false; const at = (await c.query('SELECT clock_timestamp() AS at')).rows[0].at;
  if (old) await c.query('UPDATE provincial.member_ceo SET valid_to = $2, ended_by = $3, end_note = $4 WHERE assign_id = $1', [old.assign_id, at, by, note]);
  await c.query('INSERT INTO provincial.member_ceo (member_id, province_code, territory_id, basis, note, valid_from, confirmed_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [memberId, t.province_code, t.territory_id, basis, note, at, by]); return true;
}
/** ยืนยันหรือย้าย CEO ของสมาชิกหนึ่งราย · ย้ายต้องมีเหตุผล */
async function assign(c, b, by) {
  await need(c); const id = str(b.member_id); const tid = str(b.territory_id); if (!UUID_RE.test(id)) fail(400, 'invalid_input', { field: 'member_id' }); if (!UUID_RE.test(tid)) fail(400, 'invalid_input', { field: 'territory_id' });
  const t = (await c.query(`SELECT * FROM provincial.territory WHERE territory_id = $1 AND status IN ('pilot', 'active') AND shared_from IS NOT NULL`, [tid])).rows[0]; if (!t) fail(409, 'ceo_not_available');
  await c.query('SELECT 1 FROM membership.member WHERE member_id = $1 FOR UPDATE', [id]);
  const r = (await c.query(`SELECT * FROM (${ROWS}) r WHERE r.member_id = $1 AND r.province_code = $2`, [id, t.province_code])).rows[0]; if (!r) fail(404, 'member_not_found');
  const note = str(b.note).slice(0, 300) || null; if (r.assign_id && r.territory_id !== tid && (!note || note.length < 3)) fail(400, 'invalid_input', { field: 'note' });
  const done = await put(c, id, t, !r.assign_id && r.suggest_id === tid ? r.suggest_basis : 'manual', by, note);
  await require('./memberFollowup').onAssigned(c, id, t.agent_org_id); // eslint-disable-line global-require
  return { ok: true, unchanged: !done };
}
/** ยืนยันตามที่ระบบเสนอทั้งหมดของจังหวัด (ครั้งละไม่เกิน 500 ราย) */
async function confirmAll(c, b, by) {
  await need(c); const prov = str(b.province_code); const p = await PV.province(c, prov); if (!p) fail(400, 'invalid_input', { field: 'province_code' });
  const rows = (await c.query(`SELECT r.member_id, r.suggest_id, r.suggest_basis FROM (${ROWS}) r WHERE r.province_code = $1 AND r.assign_id IS NULL AND r.suggest_id IS NOT NULL ORDER BY r.created_at LIMIT 501`, [prov])).rows;
  const seen = Number(b.count); if (Number.isInteger(seen) && seen !== rows.length && rows.length <= 500) fail(409, 'queue_changed', { count: rows.length });
  const ts = new Map((await c.query('SELECT * FROM provincial.territory WHERE territory_id = ANY($1::uuid[])', [[...new Set(rows.map((r) => r.suggest_id))]])).rows.map((t) => [t.territory_id, t])); let n = 0;
  for (const r of rows.slice(0, 500)) { if (await put(c, r.member_id, ts.get(r.suggest_id), r.suggest_basis, by, null)) n += 1; await require('./memberFollowup').onAssigned(c, r.member_id, ts.get(r.suggest_id).agent_org_id); } // eslint-disable-line no-await-in-loop, global-require
  return { ok: true, confirmed: n, more: rows.length > 500 };
}
async function history(c, memberId) {
  await need(c); if (!UUID_RE.test(str(memberId))) fail(404, 'member_not_found');
  return { history: (await c.query(`SELECT x.valid_from, x.valid_to, x.basis, x.note, x.end_note, x.confirmed_by, x.ended_by, p.province_name_th AS province, t.ceo_code, o.org_name AS agent_name FROM provincial.member_ceo x JOIN registry.province p USING (province_code) JOIN provincial.territory t USING (territory_id) JOIN identity.organization o ON o.org_id = t.agent_org_id
     WHERE x.member_id = $1 ORDER BY x.valid_from DESC`, [memberId])).rows.map((r) => ({ ...r, basis_th: BASIS_TH[r.basis] })) };
}
/** สมาชิกย้ายจังหวัดแล้ว: ปิดช่วงของจังหวัดที่ไม่มีกิจการอยู่แล้ว */
async function afterMove(c, type, id, by) {
  if (!(await ready(c))) return;
  await c.query(`UPDATE provincial.member_ceo x SET valid_to = GREATEST(x.valid_from, clock_timestamp()), ended_by = $3, end_note = 'สมาชิกย้ายจังหวัด' FROM membership.member_account a, registry.province p
     WHERE a.subject_type = $1 AND a.subject_id = $2 AND a.relation = 'self' AND a.ended_at IS NULL AND x.member_id = a.member_id AND x.valid_to IS NULL AND p.province_code = x.province_code
       AND NOT EXISTS (SELECT 1 FROM provincial.v_member_province v WHERE v.member_id = x.member_id AND v.iso_code = p.iso_code)`, [type, id, by]);
}

module.exports = { ready, need, ownerJoin, inTerritory, filterOf, ownedAt, live, askExclusive, ceos, pageEditor, multi, multiSet, open, setScope, markets, sharedIsos, saveMarket, queue, assign, confirmAll, history, afterMove, label, KIND_TH };
