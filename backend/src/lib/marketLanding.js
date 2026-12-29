/**
 * ศูนย์ลงสินค้า (grant_market_landing_ld1.sql) — ทีมของ CEO จังหวัดปลายทางช่วยลงสินค้าให้ผู้ขายจากจังหวัดอื่น เช่น ตลาดไท
 *   ผู้ขายเลือกจุดลงสินค้าตอนประกาศตู้/คัน (choose) = ยินยอมให้ทีมเห็นคันนั้นและทำงานหน้าตู้แทน → ทีมรับงาน (accept) → เช็กอิน เปิดท้าย นับ แยกเกรด ส่งมอบ
 *   งานหน้าตู้ใช้ของเดิมทั้งหมด (lib/marketTail.js · lib/marketSale.js) ไฟล์นี้ตรวจแค่ว่าเป็นคันที่ทีมนี้รับไว้
 *   ผู้ประสานงานเห็นเฉพาะจุดที่ CEO กำหนดให้ (landing_site_member) เพราะแต่ละตลาดแยกทีมกัน · เจ้าของและผู้จัดการเห็นทุกจุด
 *   ทีมไม่เห็นราคา ยอดเงิน และช่องทางจ่ายเงิน (view/card ส่งเฉพาะช่องที่ระบุ) เพราะทีมอาจซื้อขายผลไม้เองด้วย
 */
const M = require('./marketCore');
const S = require('./marketSale');
const T = require('./marketTail');
const OD = require('./orderDelivery');
const WN = require('./workNotify');

const { fail, bad, str, num, text, isUuid } = M; const { r3 } = S;
const ready = async (c) => (await c.query(`SELECT to_regclass('market.landing_site_member') IS NOT NULL AND to_regclass('provincial.member_ceo') IS NOT NULL AS ok`)).rows[0].ok;
const phone = (v, f) => { const p = str(v).replace(/[\s-]/g, '') || null; if (p && !/^\+?[0-9]{9,12}$/.test(p)) bad(f); return p; };
const LIVE = `t.status IN ('pilot', 'active')`;
/** CEO ที่ดูแลจุด s: จังหวัดละ 1 ราย = CEO ของจังหวัด · หลาย CEO = รายที่ระบุไว้ที่จุดนั้นเท่านั้น (รายอื่นไม่เห็นข้อมูล) */
const OF = (t) => `${t}.province_code = s.province_code AND (${t}.shared_from IS NULL OR ${t}.territory_id = s.territory_id)`;
const SITE = `s.site_id, s.province_code, p.province_name_th, s.name, s.place, s.hours, s.spots, s.note, s.status, t.agent_org_id, o.org_name AS team`;
const SITE_FROM = `market.landing_site s JOIN registry.province p USING (province_code) LEFT JOIN provincial.territory t ON ${OF('t')} AND ${LIVE} LEFT JOIN identity.organization o ON o.org_id = t.agent_org_id`;
const link = (id) => `/agent/dashboard.html#landing=${id}`;
const tellTeam = async (c, org, t, l, title, body) => { if (org) await WN.add(c, { org }, { kind: 'market_landing', id: l.landing_id }, title, `${l.landing_no} ${t.title} — ${body}`.slice(0, 500), link(t.tail_id)); };
const tellSeller = (c, t, l, title, body) => WN.add(c, { org: t.org_id }, { kind: 'market_landing', id: l.landing_id }, title, `${t.tail_no} ${t.title} — ${body}`.slice(0, 500), `/inputsupplier/market.html#tail=${t.tail_id}`);
const log = (c, t, action, actor, detail = {}) => M.log(c, { org: t.org_id, branch: t.branch_id, subject: 'tail', id: t.tail_id, action, detail: { name: t.tail_no, ...detail }, actor });

// ------------------------------------------------------------------ ฝั่งผู้ขาย
/** จุดลงสินค้าที่เปิดรับและมีทีมดูแลอยู่ */
async function open(c) {
  if (!(await ready(c))) return [];
  return (await c.query(`SELECT ${SITE} FROM ${SITE_FROM} WHERE s.status = 'open' AND t.agent_org_id IS NOT NULL ORDER BY s.name`)).rows.map(({ agent_org_id: _a, status: _s, ...s }) => s);
}
/** ก่อนบันทึกตู้: เลือกจุดลงสินค้าแล้วใช้สถานที่ของจุดนั้น · ไม่ส่ง landing มา = ไม่แตะ */
async function prep(c, b, tailId = null) {
  const v = b.landing; if (!v || !v.site_id) return b; if (!(await ready(c))) fail(503, 'landing_not_ready');
  const s = isUuid(v.site_id) ? (await c.query(`SELECT ${SITE} FROM ${SITE_FROM} WHERE s.site_id = $1`, [v.site_id])).rows[0] : null; if (!s) bad('landing.site_id');
  const cur = tailId ? await rowOf(c, tailId) : null; const kept = cur && cur.site_id === s.site_id && ['asked', 'accepted'].includes(cur.status);
  if (!kept && (s.status !== 'open' || !s.agent_org_id)) fail(409, 'site_closed', { name: s.name }); return { ...b, place: s.place };
}
async function choose(c, tailId, b, actor) {
  if (b.landing === undefined || !(await ready(c))) return; const t = (await c.query('SELECT * FROM market.tail WHERE tail_id = $1', [tailId])).rows[0]; const old = (await c.query('SELECT * FROM market.landing WHERE tail_id = $1 FOR UPDATE', [tailId])).rows[0]; const v = b.landing;
  if (!v || !v.site_id) {
    if (!old || old.status === 'withdrawn') return; await c.query(`UPDATE market.landing SET status = 'withdrawn', updated_at = now() WHERE landing_id = $1`, [old.landing_id]);
    if (t.status === 'open' && ['asked', 'accepted'].includes(old.status)) await tellTeam(c, old.agent_org_id || await teamOf(c, old.site_id), t, old, 'ผู้ขายไม่ใช้ทีมลงสินค้าแล้ว', 'เอาคันนี้ออกจากรายการแล้ว'); await log(c, t, 'landing_withdrawn', actor); return;
  }
  const tel = phone(v.driver_phone, 'landing.driver_phone'); const note = text(v.note, 'landing.note', 0, 300); const again = old && old.site_id === v.site_id && ['asked', 'accepted'].includes(old.status);
  if (again) { await c.query('UPDATE market.landing SET driver_phone = $2, ask_note = $3, updated_at = now() WHERE landing_id = $1', [old.landing_id, tel, note]); return; }
  const l = (await c.query(`INSERT INTO market.landing (tail_id, site_id, driver_phone, ask_note, created_by) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tail_id) DO UPDATE SET site_id = EXCLUDED.site_id, status = 'asked', driver_phone = EXCLUDED.driver_phone, ask_note = EXCLUDED.ask_note, agent_org_id = NULL, spot = NULL, member_id = NULL, decline_reason = NULL, answered_by = NULL, answered_at = NULL, updated_at = now() RETURNING *`, [tailId, v.site_id, tel, note, actor])).rows[0];
  await log(c, t, 'landing_asked', actor); if (t.status === 'open') await announce(c, tailId, l);
}
const teamOf = async (c, siteId) => ((await c.query(`SELECT t.agent_org_id FROM ${SITE_FROM} WHERE s.site_id = $1`, [siteId])).rows[0] || {}).agent_org_id || null;
const rowOf = async (c, tailId) => (await ready(c) ? (await c.query('SELECT * FROM market.landing WHERE tail_id = $1', [tailId])).rows[0] : null) || null;
const when = (v) => `${new Date(v).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} น.`;
/** ประกาศตู้แล้ว = ทีมเห็นและตอบได้ */
async function announce(c, tailId, row = null) {
  const l = row || await rowOf(c, tailId); if (!l || l.status !== 'asked') return; const t = (await c.query('SELECT * FROM market.tail WHERE tail_id = $1', [tailId])).rows[0]; await tellTeam(c, await teamOf(c, l.site_id), t, l, 'มีรถขอให้ช่วยลงสินค้า', `จาก ${t.origin} ถึง ${when(t.eta)}`);
}
/** ผู้ขายเปลี่ยนเวลาหรือยกเลิก: บอกทีมที่เกี่ยวข้อง */
async function changed(c, tailId, title, body) { const l = await rowOf(c, tailId); if (!l || !['asked', 'accepted'].includes(l.status)) return; const t = (await c.query('SELECT * FROM market.tail WHERE tail_id = $1', [tailId])).rows[0]; await tellTeam(c, l.agent_org_id || await teamOf(c, l.site_id), t, l, title, body(t, when)); }
const grades = async (c, tailId) => (await ready(c) ? (await c.query('SELECT g.tail_line_id, n.product_id, g.grades FROM market.landing_grade g JOIN market.tail_line n USING (tail_line_id) WHERE n.tail_id = $1', [tailId])).rows : []);
/** ส่วนที่ผู้ขายเห็นในหน้าตู้ของตน */
async function forSeller(c, v) {
  if (!(await ready(c))) return { ...v, landing: null }; const l = (await c.query(`SELECT l.landing_no, l.site_id, l.status, l.driver_phone, l.ask_note AS note, l.spot, l.decline_reason, l.answered_at, s.name AS site, COALESCE(o.org_name, x.org_name) AS team, m.full_name AS member, s.place->>'contact_phone' AS phone FROM market.landing l JOIN market.landing_site s USING (site_id)
     LEFT JOIN identity.organization o ON o.org_id = l.agent_org_id LEFT JOIN identity.organization_member m USING (member_id) LEFT JOIN provincial.territory t ON ${OF('t')} AND ${LIVE} LEFT JOIN identity.organization x ON x.org_id = t.agent_org_id WHERE l.tail_id = $1 AND l.status <> 'withdrawn'`, [v.tail_id])).rows[0] || null;
  const g = new Map((await grades(c, v.tail_id)).map((x) => [x.tail_line_id, x.grades])); return { ...v, landing: l, lines: v.lines.map((x) => ({ ...x, grades: g.get(x.tail_line_id) || null })) };
}

// ------------------------------------------------------------------ ฝั่งทีมลงสินค้า (org = lib/provincialAccess.agent)
const actorOf = (org) => (org.me.kind === 'staff' ? `staff:${org.me.member_id}` : `dock:${org.org_id}`);
const files = (org) => [{ type: 'organization', id: org.org_id }, ...(org.me.member_id ? [{ type: 'organization_member', id: org.me.member_id }] : [])];
const FROM = `market.landing l JOIN market.tail t USING (tail_id) JOIN market.landing_site s USING (site_id) JOIN provincial.territory y ON ${OF('y')} AND y.status IN ('pilot', 'active') AND y.agent_org_id = $1 JOIN identity.organization o ON o.org_id = t.org_id LEFT JOIN identity.organization_member m USING (member_id)`;
/** ผู้ประสานงาน = เฉพาะจุดของตน · null = เห็นทุกจุด */
const only = (org) => (org.me.role === 'agent.dock' ? org.me.member_id : null);
const mineAt = (p) => `(${p}::uuid IS NULL OR EXISTS (SELECT 1 FROM market.landing_site_member z WHERE z.site_id = s.site_id AND z.member_id = ${p}::uuid))`;
const SEEN = `t.status <> 'draft' AND (l.status = 'accepted' OR (l.status = 'asked' AND t.status = 'open'))`;
const COLS = `l.landing_id, l.landing_no, l.status AS landing_status, l.spot, l.member_id, m.full_name AS member, l.driver_phone, l.ask_note, l.answered_at, s.site_id, s.name AS site, s.spots, t.tail_id, t.tail_no, t.title, t.container_no AS truck_no, t.seal_no, t.origin, t.status, t.eta, t.arrived_at, t.opened_at, t.deadline_at, t.closed_at, t.paused_at, t.paused_reason, t.temp_min_c::float8 AS temp_min_c, t.temp_max_c::float8 AS temp_max_c, t.seal_ok, t.open_note, t.cancel_reason, t.note, o.org_name AS seller,
  (SELECT j.eta_at FROM procurement.transport_job j WHERE j.job_id = t.job_id) AS driver_eta, (SELECT b.contact_phone FROM market.branch b WHERE b.branch_id = t.branch_id) AS seller_phone`;
const ITEMS = `(SELECT json_agg(json_build_object('name', p.name, 'unit', p.unit, 'total', CASE WHEN n.actual_qty IS NULL THEN n.declared_qty ELSE n.actual_qty - n.damaged_qty END, 'kg', p.weight_kg) ORDER BY p.name) FROM market.tail_line n JOIN market.product p USING (product_id) WHERE n.tail_id = t.tail_id) AS items`;
const WAIT = `s.status = 'confirmed' AND EXISTS (SELECT 1 FROM market.sale_line n WHERE n.sale_id = s.sale_id AND n.qty > n.moving_qty + n.accepted_qty + n.dropped_qty)`;
const tons = (items) => { const l = items || []; return l.length && l.every((i) => i.kg !== null || /^(กก\.?|กิโลกรัม)$/.test(i.unit)) ? Math.round(l.reduce((a, i) => a + Number(i.total) * (i.kg === null ? 1 : Number(i.kg)), 0) / 10) / 100 : null; };
const flags = (t) => ({ late: t.status === 'open' && t.eta < new Date(), time_up: ['arrived', 'selling'].includes(t.status) && t.deadline_at <= new Date(), paused: Boolean(t.paused_at) });
async function sites(c, org) { return (await c.query(`SELECT ${SITE}, COALESCE((SELECT json_agg(json_build_object('member_id', m.member_id, 'full_name', m.full_name) ORDER BY m.full_name) FROM market.landing_site_member z JOIN identity.organization_member m USING (member_id) WHERE z.site_id = s.site_id AND m.org_id = $1 AND m.status = 'Active'), '[]') AS members FROM ${SITE_FROM} WHERE t.agent_org_id = $1 AND ${mineAt('$2')} ORDER BY s.name`, [org.org_id, only(org)])).rows.map(({ agent_org_id: _a, team: _t, ...s }) => s); }
/** คนที่รับผิดชอบรถของจุดนี้ได้: ผู้ประสานงานของจุดนั้นและผู้จัดการ · ไม่ระบุจุด = ผู้ประสานงานทุกคน (ใช้กำหนดจุด) */
const team = async (c, org, siteId = null) => (await c.query(`SELECT m.member_id, m.full_name FROM identity.organization_member m JOIN identity.subject_role r ON r.subject_type = 'organization_member' AND r.subject_id = m.member_id AND r.role_code IN ('agent.dock', 'agent.manager') WHERE m.org_id = $1 AND m.status = 'Active'
     AND CASE WHEN $2::uuid IS NULL THEN r.role_code = 'agent.dock' ELSE r.role_code = 'agent.manager' OR EXISTS (SELECT 1 FROM market.landing_site_member z WHERE z.site_id = $2 AND z.member_id = m.member_id) END ORDER BY r.role_code, m.full_name`, [org.org_id, siteId])).rows;
async function list(c, org, state) {
  const done = `t.status IN ('closed', 'cancelled')`;
  const rows = (await c.query(`SELECT ${COLS}, ${ITEMS}, (SELECT count(*)::int FROM market.sale s WHERE s.tail_id = t.tail_id AND s.status IN ('placed', 'priced', 'confirmed', 'completed')) AS orders, (SELECT count(*)::int FROM market.sale s WHERE s.tail_id = t.tail_id AND ${WAIT}) AS to_hand
     FROM ${FROM} WHERE ${SEEN} AND ${mineAt('$2')} AND ${state === 'done' ? done : `NOT ${done}`} ORDER BY ${state === 'done' ? 't.updated_at DESC' : `(l.status = 'asked') DESC, array_position(ARRAY['arrived', 'selling', 'open'], t.status), COALESCE(t.arrived_at, t.eta)`} LIMIT 200`, [org.org_id, only(org)])).rows;
  return rows.map((t) => ({ ...t, ...flags(t), tons: tons(t.items), items: (t.items || []).map(({ kg: _k, ...i }) => i) }));
}
/** คันนี้ต้องเป็นของจุดที่ทีมนี้ดูแล · working = ต้องรับงานแล้ว */
async function find(c, org, tailId, { lock = false, working = false } = {}) {
  const t = isUuid(tailId) ? (await c.query(`SELECT ${COLS}, t.org_id, t.branch_id FROM ${FROM} WHERE t.tail_id = $2 AND ${SEEN} AND ${mineAt('$3')} ${lock ? 'FOR UPDATE OF l' : ''}`, [org.org_id, tailId, only(org)])).rows[0] : null; if (!t) fail(404, 'landing_not_found');
  if (working && t.landing_status !== 'accepted') fail(409, 'landing_not_accepted'); return t;
}
async function view(c, org, tailId) {
  const t = await find(c, org, tailId); const { org_id: _o, branch_id: _b, ...head } = t; const st = t.status; const mine = t.landing_status === 'accepted';
  const lines = (await c.query(`SELECT n.tail_line_id, n.lot_no, p.name, p.unit, p.weight_kg::float8 AS kg, n.declared_qty::float8 AS declared, n.actual_qty::float8 AS actual, n.damaged_qty::float8 AS damaged, n.counted_at, l.reserved::float8 AS reserved, l.on_hand::float8 AS on_hand, to_char(l.expires_on, 'YYYY-MM-DD') AS expires_on, l.status = 'hold' AND l.hold_by <> 'tail' AS checking, g.grades,
      COALESCE((SELECT z.track_expiry FROM market.category_schema z WHERE z.category_code = p.category_code AND z.status = 'published' ORDER BY z.revision DESC LIMIT 1), false) AS track_expiry
     FROM market.tail_line n JOIN market.product p USING (product_id) LEFT JOIN market.lot l ON l.lot_id = n.lot_id LEFT JOIN market.landing_grade g USING (tail_line_id) WHERE n.tail_id = $1 ORDER BY p.name`, [tailId])).rows;
  const orders = (await c.query(`SELECT s.sale_id, s.sale_no, s.status, s.buyer_name, s.mode, s.ask, s.count_ok_at IS NOT NULL AS counted, s.pay_when = 'after' OR y.balance <= 0 AS money_ok, EXISTS (SELECT 1 FROM market.ship_sale g WHERE g.sale_id = s.sale_id AND g.active) AS in_round, EXISTS (SELECT 1 FROM market.sale_change h WHERE h.sale_id = s.sale_id AND h.status IN ('open', 'escalated')) AS changing,
      (SELECT json_agg(json_build_object('line_id', n.line_id, 'name', n.name, 'unit', n.unit, 'qty', n.qty - n.dropped_qty, 'left', n.qty - n.moving_qty - n.accepted_qty - n.dropped_qty, 'accepted', n.accepted_qty) ORDER BY n.name) FROM market.sale_line n WHERE n.sale_id = s.sale_id) AS lines,
      (SELECT json_agg(json_build_object('trip_no', d.trip_no, 'status', d.status, 'sent_at', d.sent_at, 'vehicle', d.vehicle, 'receiver', d.driver) ORDER BY d.trip_no) FROM market.delivery d WHERE d.sale_id = s.sale_id) AS trips
     FROM market.sale s JOIN market.v_sale_money y ON y.sale_id = s.sale_id WHERE s.tail_id = $1 AND s.status IN ('placed', 'priced', 'confirmed', 'completed') ORDER BY s.created_at LIMIT 500`, [tailId])).rows
    .map(({ money_ok: pay, in_round: rd, changing: ch, ...s }) => { const left = (s.lines || []).some((l) => l.left > 0); const wait = !left ? null : st !== 'selling' ? 'open' : t.paused_at ? 'paused' : s.status !== 'confirmed' ? 'seller' : !s.counted || s.ask ? 'count' : !pay ? 'pay' : ch ? 'change' : rd ? 'round' : null; return { ...s, trips: s.trips || [], wait, can_hand: mine && left && !wait }; });
  const pics = (await c.query(`SELECT f.file_id, f.step, f.created_at FROM market.tail_file f WHERE f.tail_id = $1 AND f.step IN ('open', 'recount') ORDER BY f.created_at`, [tailId])).rows; const temps = (await c.query('SELECT temp_c::float8 AS temp_c, ok, created_at FROM market.tail_temp WHERE tail_id = $1 ORDER BY temp_id DESC LIMIT 20', [tailId])).rows; const live = ['arrived', 'selling'].includes(st);
  return { ...head, ...flags(t), tons: tons(lines.map((l) => ({ total: l.actual === null ? l.declared : l.actual - l.damaged, kg: l.kg, unit: l.unit }))), lines, orders, files: pics, temps, team: await team(c, org, t.site_id),
    can: { accept: t.landing_status === 'asked', decline: t.landing_status === 'asked', assign: mine && ['open', 'arrived', 'selling'].includes(st), arrive: mine && st === 'open', open: mine && st === 'arrived', recount: mine && st === 'selling', temp: mine && live, pause: mine && live && !t.paused_at } };
}
async function readSite(c, org, b, territories) {
  const p = territories.find((x) => x.province_code === str(b.province_code)); if (!p) bad('province_code'); const spots = (Array.isArray(b.spots) ? b.spots : str(b.spots).split(/[,\n]/)).map((x) => str(x)).filter(Boolean); if (spots.length > 40 || spots.some((x) => x.length > 60)) bad('spots');
  const place = OD.cleanPlace({ ...b, name: b.name, province: p.province_name_th }, ''); const iso = S.ISO[place.province]; if (!iso) bad('province_code'); if (!place.name) bad('name');
  return [p.shared ? p.territory_id : null, p.province_code, text(b.name, 'name', 2, 150), JSON.stringify({ ...place, province_code: iso }), text(b.hours, 'hours', 0, 120), [...new Set(spots)], text(b.note, 'note', 0, 500)];
}
/** member_ids ไม่ส่งมา = ไม่แตะ · ส่งมา = แทนทั้งชุด */
async function setMembers(c, org, siteId, ids) {
  if (ids === undefined) return; const list = [...new Set((Array.isArray(ids) ? ids : []).map(str))]; const ok = new Set((await team(c, org)).map((m) => m.member_id)); if (list.some((m) => !ok.has(m))) bad('member_ids');
  await c.query('DELETE FROM market.landing_site_member WHERE site_id = $1 AND member_id <> ALL($2::uuid[])', [siteId, list]); await c.query('INSERT INTO market.landing_site_member (site_id, member_id, created_by) SELECT $1, unnest($2::uuid[]), $3 ON CONFLICT DO NOTHING', [siteId, list, actorOf(org)]);
}
async function saveSite(c, org, id, b, territories) {
  const v = await readSite(c, org, b, territories);
  try {
    if (!id) { const n = (await c.query('INSERT INTO market.landing_site (territory_id, province_code, name, place, hours, spots, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING site_id', [...v, actorOf(org)])).rows[0].site_id; await setMembers(c, org, n, b.member_ids); return sites(c, org); }
    const old = (await sites(c, org)).find((s) => s.site_id === id); if (!old) fail(404, 'site_not_found'); const status = b.status === undefined ? old.status : str(b.status); if (!['open', 'closed'].includes(status)) bad('status');
    await c.query('UPDATE market.landing_site SET territory_id = $2, province_code = $3, name = $4, place = $5, hours = $6, spots = $7, note = $8, status = $9, updated_at = now() WHERE site_id = $1', [id, ...v, status]); await setMembers(c, org, id, b.member_ids); return sites(c, org);
  } catch (e) { if (e.code === '23505') fail(409, 'site_exists'); throw e; }
}
async function assignee(c, org, id, siteId) { const m = str(id); if (!m) return org.me.member_id; if (!(await team(c, org, siteId)).some((x) => x.member_id === m)) bad('member_id'); return m; }
async function accept(c, org, id, b) {
  const t = await find(c, org, id, { lock: true }); if (t.landing_status !== 'asked') fail(409, 'landing_answered'); const who = await assignee(c, org, b.member_id, t.site_id); const spot = text(b.spot, 'spot', 0, 60);
  await c.query(`UPDATE market.landing SET status = 'accepted', agent_org_id = $2, member_id = $3, spot = $4, answered_by = $5, answered_at = now(), updated_at = now() WHERE landing_id = $1`, [t.landing_id, org.org_id, who, spot, actorOf(org)]); await log(c, t, 'landing_accepted', actorOf(org), { reason: spot }); await tellSeller(c, t, t, 'ทีมลงสินค้ารับงานแล้ว', `${t.site}${spot ? ` ${spot}` : ''}`);
}
async function decline(c, org, id, b) {
  const t = await find(c, org, id, { lock: true }); if (t.landing_status !== 'asked') fail(409, 'landing_answered'); const why = text(b.reason, 'reason', 3, 300);
  await c.query(`UPDATE market.landing SET status = 'declined', decline_reason = $2, answered_by = $3, answered_at = now(), updated_at = now() WHERE landing_id = $1`, [t.landing_id, why, actorOf(org)]); await log(c, t, 'landing_declined', actorOf(org), { reason: why }); await tellSeller(c, t, t, 'ทีมลงสินค้ารับงานไม่ได้', `${why} — จัดคนลงเอง หรือเลือกจุดอื่น`);
}
async function assign(c, org, id, b) {
  const t = await find(c, org, id, { lock: true, working: true }); if (['closed', 'cancelled'].includes(t.status)) fail(409, 'wrong_status', { status: t.status }); const spot = text(b.spot, 'spot', 0, 60); const who = await assignee(c, org, b.member_id, t.site_id);
  await c.query('UPDATE market.landing SET spot = $2, member_id = $3, updated_at = now() WHERE landing_id = $1', [t.landing_id, spot, who]); if (spot !== t.spot) { await log(c, t, 'landing_spot', actorOf(org), { reason: spot }); await tellSeller(c, t, t, 'เปลี่ยนจุดลงสินค้า', `${t.site} ${spot || ''}`); }
}
/** แยกเกรดของรายการ: รวมกันต้องเท่ากับจำนวนดี · ว่าง = ไม่แยกเกรด (ลบของเดิม) */
function readGrades(v, good, field) {
  const list = (Array.isArray(v) ? v : []).filter((g) => g && (str(g.name) || str(g.qty))); if (!list.length) return null; if (list.length > 8) bad(field); const out = list.map((g) => ({ name: text(g.name, field, 1, 30), qty: num(g.qty, field) }));
  if (new Set(out.map((g) => g.name)).size !== out.length) bad(field); if (r3(out.reduce((a, g) => a + g.qty, 0)) !== r3(good)) fail(400, 'grade_sum', { field, good }); return out;
}
async function saveGrades(c, t, lineId, g, actor) {
  if (!g) { await c.query('DELETE FROM market.landing_grade WHERE tail_line_id = $1', [lineId]); return; }
  await c.query('INSERT INTO market.landing_grade (tail_line_id, landing_id, grades, actor) VALUES ($1, $2, $3, $4) ON CONFLICT (tail_line_id) DO UPDATE SET grades = EXCLUDED.grades, actor = EXCLUDED.actor, updated_at = now()', [lineId, t.landing_id, JSON.stringify(g), actor]);
}
const X = (org) => ({ branches: null, actor: actorOf(org) }); const good = (l) => Number(l.actual_qty) - Number(l.damaged_qty || 0);
const act = {
  accept, decline, assign,
  arrive: async (c, org, id, b) => { const t = await find(c, org, id, { lock: true, working: true }); await T.arrive(c, t.org_id, X(org), id, { ...b, plug: str(b.plug) || t.spot || '' }); await tellSeller(c, t, t, 'รถถึงจุดลงสินค้าแล้ว', `${t.site}${t.spot ? ` ${t.spot}` : ''}`); },
  open: async (c, org, id, b) => {
    const t = await find(c, org, id, { lock: true, working: true }); const list = Array.isArray(b.lines) ? b.lines : []; const all = (await c.query('SELECT n.tail_line_id FROM market.tail_line n JOIN market.product p USING (product_id) WHERE n.tail_id = $1 ORDER BY p.name', [id])).rows;
    await T.openUp(c, t.org_id, X(org), id, b, files(org));
    for (const [i, l] of all.entries()) { const v = list.find((z) => z && str(z.tail_line_id) === l.tail_line_id); await saveGrades(c, t, l.tail_line_id, readGrades(v.grades, good(v), `lines.${i + 1}.grades`), actorOf(org)); } // eslint-disable-line no-await-in-loop
    await tellSeller(c, t, t, 'ทีมลงสินค้านับของเสร็จแล้ว', 'ดูใบลงสินค้า รูป และจำนวนจริงได้ในหน้าตู้');
  },
  recount: async (c, org, id, b, line) => { const t = await find(c, org, id, { lock: true, working: true }); await T.recount(c, t.org_id, X(org), id, line, b, files(org)); await saveGrades(c, t, str(line), readGrades(b.grades, good(b), 'grades'), actorOf(org)); },
  temp: async (c, org, id, b) => { const t = await find(c, org, id, { lock: true, working: true }); await T.reading(c, t.org_id, X(org), id, b); },
  pause: async (c, org, id, b) => { const t = await find(c, org, id, { lock: true, working: true }); await T.pause(c, t.org_id, X(org), id, b); },
  /** ส่งมอบให้ผู้ซื้อหน้าตู้: เงื่อนไขเดิมทุกข้อ (ยืนยันยอดและจ่ายเงินแล้ว) · ผู้ซื้อกดยืนยันรับเองในระบบ */
  hand: async (c, org, id, b, saleId) => {
    const t = await find(c, org, id, { lock: true, working: true }); const s = isUuid(saleId) ? (await c.query('SELECT * FROM market.sale WHERE sale_id = $1 AND tail_id = $2 FOR UPDATE', [saleId, id])).rows[0] : null; if (!s) fail(404, 'order_not_found');
    const d = await S.send(c, s, { request_id: b.request_id, lines: b.lines, vehicle: b.vehicle, driver: text(b.receiver, 'receiver', 2, 120), driver_phone: phone(b.receiver_phone, 'receiver_phone'), note: b.note }, actorOf(org)); await S.attach(c, s, 'delivery', d, b.file_ids, files(org));
  },
};
/** ผู้ขายนับใหม่เอง: เกรดเดิมไม่ตรงจำนวนแล้ว ลบออก */
const dropGrade = async (c, lineId) => { if (isUuid(lineId) && await ready(c)) await c.query('DELETE FROM market.landing_grade WHERE tail_line_id = $1', [lineId]); };
const fileOf = async (c, org, id, file) => { await find(c, org, id); return T.fileOf(c, id, file, ['open', 'recount']); };

/** ขอบเขตที่ทีมนี้เห็น ใช้ร่วมกับ lib/ceoBusiness.js ($1 = องค์กร CEO) */
const scopeSql = { FROM, SEEN, mineAt, only };
module.exports = { scopeSql, ready, open, prep, choose, announce, changed, grades, forSeller, sites, team, list, find, view, saveSite, act, readGrades, dropGrade, fileOf };
