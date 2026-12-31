/**
 * รอบรับของและจัดขึ้นรถ ช่วง 3 (grant_market_fresh_mk3.sql) — มหาชัย: รวมกล่องหลายร้านขึ้นรถคันเดียว · โรงเชือด: รอบกลางคืนแยกใบจัดของรายคัน
 *   รอบ (ship_round) → รถ (ship_load) → คำสั่งซื้อ (ship_sale) → ของรายล็อต (ship_item) → งานเรียกรถหลายจุดของระบบขนส่งเดิม (lib/multiStop.js)
 *   call()   เรียกรถ: จุดรับ = สาขาของแต่ละร้าน จุดส่ง = ผู้ซื้อแต่ละราย ล็อตแยกตามคำสั่งซื้อ · ผ่านเงื่อนไขความจุ อุณหภูมิ สินค้าเข้ากันของระบบเดิม
 *   sync()   ยอดที่คนขับขึ้นของจริง = ตัดสต๊อกและเปิดเที่ยวส่งของแต่ละคำสั่งซื้อ · ส่งถึง = ให้ผู้ซื้อตรวจนับ · เรียกซ้ำได้ผลเดิม
 *   risk()   ใกล้เวลาแล้วรถยังไม่พร้อม → เตือนเจ้าของรอบครั้งเดียวต่อเรื่อง (ไม่เปลี่ยนรถหรือปรับเอง)
 * รถไม่มา รถสำรอง และค่าปรับ 500 บาทตามสัญญา ทำที่งานเรียกรถเดิม — งานเดิมเปลี่ยนรถ รอบนี้ตามต่อเอง
 * เห็นข้อมูล: เจ้าของรอบเห็นปลายทางและน้ำหนักของทุกร้าน ไม่เห็นราคา · ร้านร่วมเห็นเฉพาะคำสั่งซื้อของตน
 * ลำดับการล็อก: งานเรียกรถ → รถ → คำสั่งซื้อ → ล็อต
 */
const crypto = require('crypto');
const M = require('./marketCore');
const S = require('./marketSale');
const MS = require('./multiStop');
const WN = require('./workNotify');
const FP = require('./freightPricing');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, num, text, isUuid } = M; const { r3 } = S;
const RISK = { no_truck: 'ยังไม่ได้เรียกรถ', no_carrier: 'ยังไม่มีผู้ขนส่งรับงาน', no_driver: 'ผู้ขนส่งยังไม่ระบุรถหรือคนขับ', driver_silent: 'คนขับยังไม่เปิดดูงาน', late: 'เลยเวลานัดแล้วรถยังไม่มา', sync: 'ยอดขึ้นรถไม่ตรงกับคำสั่งซื้อ ตรวจด้วยตนเอง' };
const link = (id) => `/inputsupplier/market.html#round=${id}`;
/** เจ้าของรอบที่ต้องแจ้ง: ร้านที่เปิดรอบ หรือผู้ซื้อที่นัดรถเก็บของเอง (lib/marketSourcing.js) */
async function tellOwner(c, r, title, body) {
  if (r.owner_org_id) { await WN.add(c, { org: r.owner_org_id }, { kind: 'market_round', id: r.round_id }, title, body, link(r.round_id)); return; }
  const l = (await c.query('SELECT list_id, buyer_type, buyer_id FROM market.buy_list WHERE list_id = $1', [r.buy_list_id])).rows[0]; if (l) await WN.add(c, WN.who(l.buyer_type, l.buyer_id), { kind: 'market_round', id: r.round_id }, title, body, `/market.html#list=${l.list_id}`);
}
const bkk = (d) => new Date(new Date(d).getTime() + 7 * 3600e3).toISOString();
const moment = (v, f) => { const t = str(v); const m = /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)$/.exec(t); if (!m || !M.isDate(m[1])) bad(f); return new Date(`${m[1]}T${m[2]}:${m[3]}:00+07:00`); };

// ------------------------------------------------------------------ กลุ่มร่วมส่ง
const code = () => { const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; return [...crypto.randomBytes(8)].map((x) => A[x % A.length]).join(''); };
const groups = async (c, me) => (await c.query(`SELECT g.group_id, g.name, g.owner_org_id = $1 AS mine, o.org_name AS owner, CASE WHEN g.owner_org_id = $1 THEN g.join_code END AS join_code, m.status AS my_status,
    CASE WHEN g.owner_org_id = $1 THEN (SELECT json_agg(json_build_object('org_id', x.org_id, 'name', y.org_name, 'status', x.status, 'since', x.created_at) ORDER BY (x.status = 'requested') DESC, y.org_name) FROM market.ship_group_member x JOIN identity.organization y USING (org_id) WHERE x.group_id = g.group_id AND x.status <> 'removed') END AS members
   FROM market.ship_group g JOIN identity.organization o ON o.org_id = g.owner_org_id LEFT JOIN market.ship_group_member m ON m.group_id = g.group_id AND m.org_id = $1 WHERE g.owner_org_id = $1 OR m.status IN ('requested', 'active') ORDER BY (g.owner_org_id = $1) DESC, g.name`, [me])).rows.map((g) => ({ ...g, members: g.members || [] }));
async function newGroup(c, me, b) {
  if ((await c.query('SELECT count(*)::int AS n FROM market.ship_group WHERE owner_org_id = $1', [me])).rows[0].n >= 20) fail(409, 'group_limit', { max: 20 }); await c.query('INSERT INTO market.ship_group (owner_org_id, name, join_code) VALUES ($1, $2, $3)', [me, text(b.name, 'name', 2, 80), code()]);
}
async function joinGroup(c, me, b, name) {
  const g = (await c.query('SELECT * FROM market.ship_group WHERE join_code = $1', [str(b.code).toUpperCase().replace(/[\s-]/g, '')])).rows[0]; if (!g) fail(404, 'group_not_found'); if (g.owner_org_id === me) fail(409, 'own_group');
  const r = await c.query(`INSERT INTO market.ship_group_member (group_id, org_id) VALUES ($1, $2) ON CONFLICT (group_id, org_id) DO UPDATE SET status = 'requested', decided_at = NULL WHERE market.ship_group_member.status = 'removed' RETURNING org_id`, [g.group_id, me]); if (r.rowCount) await WN.add(c, { org: g.owner_org_id }, { kind: 'market_group', id: g.group_id }, 'มีร้านขอเข้ากลุ่มร่วมส่ง', `${name} ขอเข้ากลุ่ม ${g.name}`, '/inputsupplier/market.html#rounds');
}
/** เจ้าของกลุ่มรับ/เอาออก · สมาชิกออกเอง */
async function member(c, me, groupId, orgId, act) {
  const g = isUuid(groupId) && isUuid(orgId) ? (await c.query('SELECT * FROM market.ship_group WHERE group_id = $1', [groupId])).rows[0] : null; if (!g || (g.owner_org_id !== me && !(act === 'remove' && orgId === me))) fail(404, 'group_not_found');
  const r = await c.query(`UPDATE market.ship_group_member SET status = $3, decided_at = now() WHERE group_id = $1 AND org_id = $2 AND status = ANY($4::text[])`, [groupId, orgId, act === 'approve' ? 'active' : 'removed', act === 'approve' ? ['requested'] : ['requested', 'active']]); if (!r.rowCount) fail(404, 'member_not_found');
}

// ------------------------------------------------------------------ รอบ
/** รอบที่ร้านนี้เกี่ยวข้อง: เจ้าของ หรือสมาชิกกลุ่มที่อนุมัติแล้ว หรือมีคำสั่งซื้ออยู่ในรอบ · พนักงานเห็นรอบของสาขาตน */
const SEE = `(r.owner_org_id = $1 AND ($2::uuid[] IS NULL OR r.branch_id = ANY($2::uuid[])) OR EXISTS (SELECT 1 FROM market.ship_group_member m WHERE m.group_id = r.group_id AND m.org_id = $1 AND m.status = 'active') OR EXISTS (SELECT 1 FROM market.ship_sale g JOIN market.sale s USING (sale_id) WHERE g.round_id = r.round_id AND g.org_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[]))))`;
async function roundOf(c, me, x, id, { lock = false, owner = false } = {}) {
  const r = isUuid(id) ? (await c.query(`SELECT r.* FROM market.ship_round r WHERE r.round_id = $3 AND ${SEE} ${lock ? 'FOR UPDATE OF r' : ''}`, [me, x.branches, id])).rows[0] : null; if (!r) fail(404, 'round_not_found'); r.mine = r.owner_org_id === me && (!x.branches || x.branches.includes(r.branch_id)); if (owner && !r.mine) fail(403, 'round_owner_only'); return r;
}
const live = (r) => { if (!['open', 'closed'].includes(r.status)) fail(409, 'wrong_status', { status: r.status }); };
async function readRound(c, me, x, b, { branchOf }) {
  const br = await branchOf(c, me, x, b.branch_id); const from = moment(b.window_from, 'window_from'); const to = moment(b.window_to, 'window_to'); const cut = moment(b.cutoff_at, 'cutoff_at'); if (to <= from || to - from > 864e5) bad('window_to'); if (cut > to) bad('cutoff_at'); if (to < new Date()) bad('window_from'); const g = str(b.group_id) || null;
  if (g && !(isUuid(g) && (await c.query('SELECT 1 FROM market.ship_group WHERE group_id = $1 AND owner_org_id = $2', [g, me])).rowCount)) fail(404, 'group_not_found'); return [br.branch_id, g, text(b.name, 'name', 2, 80), cut, from, to, num(b.docks ?? 1, 'docks', { min: 1, max: 50, dp: 0 }), text(b.note, 'note', 0, 300)];
}
async function newRound(c, me, x, b, deps) {
  const v = await readRound(c, me, x, b, deps); const r = (await c.query('INSERT INTO market.ship_round (owner_org_id, branch_id, group_id, name, cutoff_at, window_from, window_to, docks, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING round_id, round_no, name, group_id', [me, ...v, x.actor])).rows[0];
  if (r.group_id) for (const m of (await c.query(`SELECT org_id FROM market.ship_group_member WHERE group_id = $1 AND status = 'active'`, [r.group_id])).rows) await WN.add(c, { org: m.org_id }, { kind: 'market_round', id: r.round_id }, 'เปิดรอบส่งของแล้ว', `${r.name} ปิดรับ ${M.str(bkk(v[3])).slice(0, 16).replace('T', ' ')} น.`, link(r.round_id)); // eslint-disable-line no-await-in-loop
  return r.round_id;
}
async function editRound(c, me, x, id, b, deps) {
  const r = await roundOf(c, me, x, id, { lock: true, owner: true }); live(r); const v = await readRound(c, me, x, b, deps); if (v[0] !== r.branch_id || (v[1] || null) !== r.group_id) bad(v[0] !== r.branch_id ? 'branch_id' : 'group_id');
  if ((await c.query(`SELECT 1 FROM market.ship_load WHERE round_id = $1 AND status <> 'cancelled' AND (slot_from < $2 OR slot_to > $3)`, [id, v[4], v[5]])).rowCount) fail(409, 'slot_outside_window');
  await c.query('UPDATE market.ship_round SET name = $2, cutoff_at = $3, window_from = $4, window_to = $5, docks = $6, note = $7, updated_at = now() WHERE round_id = $1', [id, ...v.slice(2)]);
}
async function setRound(c, me, x, id, act) {
  const r = await roundOf(c, me, x, id, { lock: true, owner: true }); const to = { close: 'closed', reopen: 'open', cancel: 'cancelled' }[act]; if (r.status !== { close: 'open', reopen: 'closed', cancel: r.status === 'closed' ? 'closed' : 'open' }[act]) fail(409, 'wrong_status', { status: r.status });
  if (act === 'cancel') { if ((await c.query(`SELECT 1 FROM market.ship_load WHERE round_id = $1 AND status IN ('called', 'loaded', 'done')`, [id])).rowCount) fail(409, 'round_has_truck'); await c.query('DELETE FROM market.ship_sale WHERE round_id = $1 AND active', [id]); await c.query(`UPDATE market.ship_load SET status = 'cancelled', updated_at = now() WHERE round_id = $1`, [id]); }
  await c.query('UPDATE market.ship_round SET status = $2, updated_at = now() WHERE round_id = $1', [id, to]); if (act === 'cancel') await require('./storeTrip').cancelled(c, r); // eslint-disable-line global-require
}

// ------------------------------------------------------------------ คำสั่งซื้อในรอบ
const mySale = async (c, me, x, id, lock = true) => (isUuid(id) ? (await c.query(`SELECT * FROM market.sale WHERE sale_id = $1 AND seller_org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) ${lock ? 'FOR UPDATE' : ''}`, [id, me, x.branches])).rows[0] : null) || fail(404, 'order_not_found');
/** คำสั่งซื้อของร้านที่นำเข้ารอบได้: ยืนยันแล้ว ร้านจัดส่ง ยังมีของค้างส่ง และไม่อยู่ในรอบอื่น */
const waiting = async (c, me, x) => (await c.query(`SELECT ${S.LIST_COLS}, s.deliver_to->>'province' AS to_province FROM ${S.LIST_FROM} WHERE s.seller_org_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[])) AND s.status = 'confirmed' AND s.mode = 'seller_delivers' AND ${require('./queueShip').NOT_QUEUE()} AND (s.tail_id IS NULL OR (s.count_ok_at IS NOT NULL AND s.ask IS NULL)) AND EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.qty > l.moving_qty + l.accepted_qty + l.dropped_qty)
     AND NOT EXISTS (SELECT 1 FROM market.ship_sale g WHERE g.sale_id = s.sale_id AND g.active) AND NOT EXISTS (SELECT 1 FROM market.sale_change h WHERE h.sale_id = s.sale_id AND h.status IN ('open', 'escalated')) AND NOT EXISTS (SELECT 1 FROM procurement.transport_job t WHERE t.source_type = 'market' AND t.source_ref LIKE s.sale_id::text || ':%' AND t.status IN ('open', 'assigned')) ORDER BY s.deliver_to->>'province', s.confirmed_at LIMIT 200`, [me, x.branches])).rows;
async function addSales(c, me, x, id, b) {
  const r = await roundOf(c, me, x, id, { lock: true }); if (r.status !== 'open') fail(409, 'round_closed'); if (r.cutoff_at < new Date() && !r.mine) fail(409, 'round_cutoff', { cutoff_at: r.cutoff_at }); const ids = Array.isArray(b.sale_ids) ? [...new Set(b.sale_ids.map(str))] : []; if (!ids.length || ids.length > 100) bad('sale_ids');
  if (r.owner_org_id !== me && !(await c.query(`SELECT 1 FROM market.ship_group_member WHERE group_id = $1 AND org_id = $2 AND status = 'active'`, [r.group_id, me])).rowCount) fail(403, 'not_in_group');
  for (const sid of ids.sort()) {
    /* eslint-disable no-await-in-loop */
    const s = await mySale(c, me, x, sid); await S.gate(c, s); if (s.mode !== 'seller_delivers') fail(409, 'wrong_mode', { mode: s.mode }); if (await S.roundOf(c, s)) fail(409, 'in_round', { sale_no: s.sale_no }); await require('./marketTruck').free(c, s, { market: false }); if (!(await S.linesOf(c, s)).some((l) => l.left > 0)) fail(409, 'nothing_left');
    if ((await c.query(`SELECT 1 FROM procurement.transport_job WHERE source_type = 'market' AND source_ref LIKE $1 || ':%' AND status IN ('open', 'assigned')`, [sid])).rowCount) fail(409, 'transport_job_exists', { sale_no: s.sale_no });
    await c.query(`INSERT INTO market.ship_sale (round_id, sale_id, org_id, added_by) VALUES ($1, $2, $3, $4) ON CONFLICT (round_id, sale_id) DO UPDATE SET active = true, load_id = NULL, ready_at = NULL, ready_by = NULL, boxes = NULL, kg = NULL, packed = NULL, added_by = EXCLUDED.added_by, added_at = now()`, [id, sid, me, x.actor]); await S.say(c, s, 'round_in', x.actor, { reason: r.name });
    /* eslint-enable no-await-in-loop */
  }
}
/** แถวคำสั่งซื้อในรอบที่ผู้เรียกแตะได้: ร้านเจ้าของคำสั่งซื้อ หรือเจ้าของรอบ */
async function entry(c, me, r, saleId, { sellerOnly = false, x = {} } = {}) {
  const g = isUuid(saleId) ? (await c.query('SELECT g.*, l.status AS load_status, l.job_id, s.branch_id FROM market.ship_sale g JOIN market.sale s USING (sale_id) LEFT JOIN market.ship_load l USING (load_id) WHERE g.round_id = $1 AND g.sale_id = $2 AND g.active FOR UPDATE OF g', [r.round_id, saleId])).rows[0] : null; const own = g && g.org_id === me && (!x.branches || x.branches.includes(g.branch_id));
  if (!g || !(own || (!sellerOnly && r.mine))) fail(404, 'order_not_found'); return g;
}
const notCalled = (g) => { if (g.load_status && g.load_status !== 'plan') fail(409, 'truck_called'); };
async function removeSale(c, me, x, id, saleId) {
  const r = await roundOf(c, me, x, id, { lock: true }); if (r.buy_list_id) fail(409, 'buyer_round'); const g = await entry(c, me, r, saleId, { x }); notCalled(g); await c.query('DELETE FROM market.ship_sale WHERE round_id = $1 AND sale_id = $2', [id, saleId]);
  if (g.org_id !== me) await WN.add(c, { org: g.org_id }, { kind: 'market_round', id }, 'คำสั่งซื้อถูกเอาออกจากรอบส่ง', `${r.name} — จัดเข้ารอบอื่นหรือส่งเอง`, link(id));
}
/** ร้านแพ็กเสร็จ: จำนวนที่แพ็กได้จริงรายบรรทัด จำนวนกล่อง และน้ำหนักชั่ง */
async function ready(c, me, x, id, saleId, b) {
  const r = await roundOf(c, me, x, id, { lock: true }); live(r); const g = await entry(c, me, r, saleId, { sellerOnly: true, x }); if (g.load_status && !['plan', 'called'].includes(g.load_status)) fail(409, 'wrong_status', { status: g.load_status });
  if (b.undo === true) { notCalled(g); await c.query('UPDATE market.ship_sale SET ready_at = NULL, ready_by = NULL WHERE round_id = $1 AND sale_id = $2', [id, saleId]); return; }
  const s = await mySale(c, me, x, saleId); const all = (await S.linesOf(c, s)).filter((l) => l.left > 0); const packed = {}; let any = false;
  for (const l of all) { const v = (Array.isArray(b.lines) ? b.lines : []).find((y) => y && str(y.line_id) === l.line_id); const q = v ? num(v.qty, 'qty') : l.left; if (q > l.left) fail(409, 'more_than_left', { name: l.name, left: l.left }); packed[l.line_id] = q; any = any || q > 0; } if (!any) bad('qty'); await require('./marketUnit').enough(c, s, Object.entries(packed).map(([line_id, qty]) => ({ line_id, qty }))); // eslint-disable-line global-require
  await c.query('UPDATE market.ship_sale SET ready_at = now(), ready_by = $3, boxes = $4, kg = $5, packed = $6 WHERE round_id = $1 AND sale_id = $2', [id, saleId, x.actor, num(b.boxes, 'boxes', { min: 1, max: 100000, dp: 0 }), num(b.kg, 'kg', { above: true, required: false }), JSON.stringify(packed)]);
  if (g.org_id !== r.owner_org_id && !(await c.query('SELECT 1 FROM market.ship_sale WHERE round_id = $1 AND active AND ready_at IS NULL', [id])).rowCount) await tellOwner(c, r, 'ทุกร้านแพ็กของเสร็จแล้ว', `${r.round_no} ${r.name}`);
}

// ------------------------------------------------------------------ รถ
const loadOf = async (c, r, id, lock = true) => (isUuid(id) ? (await c.query(`SELECT * FROM market.ship_load WHERE load_id = $1 AND round_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [id, r.round_id])).rows[0] : null) || fail(404, 'load_not_found');
async function saveLoad(c, me, x, id, loadId, b) {
  const r = await roundOf(c, me, x, id, { lock: true, owner: true }); live(r); const old = loadId ? await loadOf(c, r, loadId) : null; if (old && old.status !== 'plan') fail(409, 'truck_called'); const vc = str(b.vehicle_class); if (!FP.VEHICLE_CLASSES.includes(vc)) bad('vehicle_class');
  const from = moment(b.slot_from, 'slot_from'); const to = moment(b.slot_to, 'slot_to'); if (to <= from) bad('slot_to'); if (from < r.window_from || to > r.window_to) fail(409, 'slot_outside_window'); const note = text(b.note, 'note', 0, 300);
  // ช่องขึ้นของมีจำกัด: รถที่เวลาทับกันต้องไม่เกินจำนวนช่อง
  const clash = (await c.query(`SELECT count(*)::int AS n FROM market.ship_load WHERE round_id = $1 AND status <> 'cancelled' AND load_id IS DISTINCT FROM $4 AND tstzrange(slot_from, slot_to) && tstzrange($2, $3)`, [id, from, to, loadId || null])).rows[0].n; if (clash >= r.docks) fail(409, 'dock_full', { docks: r.docks });
  if (old) { await c.query('UPDATE market.ship_load SET vehicle_class = $2, slot_from = $3, slot_to = $4, note = $5, risk_told = NULL, updated_at = now() WHERE load_id = $1', [loadId, vc, from, to, note]); return loadId; }
  if ((await c.query('SELECT count(*)::int AS n FROM market.ship_load WHERE round_id = $1', [id])).rows[0].n >= 60) fail(409, 'load_limit', { max: 60 });
  return (await c.query('INSERT INTO market.ship_load (round_id, seq, vehicle_class, slot_from, slot_to, note) VALUES ($1, (SELECT COALESCE(max(seq), 0) + 1 FROM market.ship_load WHERE round_id = $1), $2, $3, $4, $5) RETURNING load_id', [id, vc, from, to, note])).rows[0].load_id;
}
async function dropLoad(c, me, x, id, loadId) { const r = await roundOf(c, me, x, id, { lock: true, owner: true }); const l = await loadOf(c, r, loadId); if (l.status !== 'plan') fail(409, 'truck_called'); await c.query('UPDATE market.ship_sale SET load_id = NULL WHERE load_id = $1 AND active', [loadId]); await c.query(`UPDATE market.ship_load SET status = 'cancelled', risk = NULL, updated_at = now() WHERE load_id = $1`, [loadId]); }
async function assign(c, me, x, id, b) {
  const r = await roundOf(c, me, x, id, { lock: true, owner: true }); live(r); const to = str(b.load_id) || null; if (to) { const l = await loadOf(c, r, to); if (l.status !== 'plan') fail(409, 'truck_called'); } const ids = Array.isArray(b.sale_ids) ? [...new Set(b.sale_ids.map(str))] : []; if (!ids.length) bad('sale_ids');
  for (const s of ids) { notCalled(await entry(c, me, r, s)); await c.query('UPDATE market.ship_sale SET load_id = $3 WHERE round_id = $1 AND sale_id = $2', [id, s, to]); } // eslint-disable-line no-await-in-loop
}
/** น้ำหนักรวมของที่ค้างส่งต่อคำสั่งซื้อ (ชั่งจริงถ้าแพ็กแล้ว) */
const WEIGHTS = `SELECT g.sale_id, g.kg::float8 AS real_kg, sum(CASE WHEN g.packed IS NULL THEN l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty ELSE LEAST((g.packed->>l.line_id::text)::numeric, l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty) END * l.weight_kg)::float8 AS plan_kg, bool_or(l.weight_kg IS NULL) AS unknown FROM market.ship_sale g JOIN market.sale_line l USING (sale_id) WHERE g.round_id = $1 AND g.active AND l.qty > l.moving_qty + l.accepted_qty + l.dropped_qty GROUP BY 1, 2`;
/** จัดอัตโนมัติ: จังหวัดเดียวกันอยู่คันเดียวกันก่อน เติมตามความจุของรถที่มีอยู่ ของที่ลงไม่ได้ปล่อยค้างไว้ */
async function suggest(c, me, x, id) {
  const r = await roundOf(c, me, x, id, { lock: true, owner: true }); live(r); const loads = (await c.query(`SELECT * FROM market.ship_load WHERE round_id = $1 AND status = 'plan' ORDER BY seq FOR UPDATE`, [id])).rows; if (!loads.length) fail(409, 'no_load');
  const kg = new Map((await c.query(WEIGHTS, [id])).rows.map((w) => [w.sale_id, w.real_kg || w.plan_kg || 0])); const rows = (await c.query(`SELECT g.sale_id, g.load_id, s.deliver_to->>'province' AS province FROM market.ship_sale g JOIN market.sale s USING (sale_id) LEFT JOIN market.ship_load l USING (load_id) WHERE g.round_id = $1 AND g.active AND (l.status IS NULL OR l.status = 'plan')`, [id])).rows;
  const box = loads.map((l) => ({ id: l.load_id, left: MS.CLASS_TONS[l.vehicle_class.replace(/_reefer$/, '')] * 1000, prov: new Set() })); for (const g of rows.filter((z) => z.load_id)) { const b = box.find((z) => z.id === g.load_id); b.left -= kg.get(g.sale_id) || 0; b.prov.add(g.province); }
  const by = new Map(); for (const g of rows.filter((z) => !z.load_id)) { if (!by.has(g.province)) by.set(g.province, []); by.get(g.province).push(g); } let n = 0; const sum = (a) => a.reduce((t, g) => t + (kg.get(g.sale_id) || 0), 0);
  for (const [prov, list] of [...by].sort((a, b) => sum(b[1]) - sum(a[1]))) for (const g of list.sort((a, b) => (kg.get(b.sale_id) || 0) - (kg.get(a.sale_id) || 0))) {
    const w = kg.get(g.sale_id) || 0; const b = box.filter((z) => z.left >= w).sort((p, q) => q.prov.has(prov) - p.prov.has(prov) || p.prov.size - q.prov.size || q.left - p.left)[0]; if (!b) continue; // eslint-disable-line no-continue
    b.left -= w; b.prov.add(prov); n += 1; await c.query('UPDATE market.ship_sale SET load_id = $3 WHERE round_id = $1 AND sale_id = $2', [id, g.sale_id, b.id]); // eslint-disable-line no-await-in-loop
  }
  return n;
}
/** ของบนรถคันนี้: ตรวจเงื่อนไขทุกคำสั่งซื้อ จัดล็อต (หมดอายุก่อนออกก่อน) → { items, sales } */
async function pack(c, r, l, actor) {
  const rows = (await c.query(`SELECT g.*, s.buyer_id FROM market.ship_sale g JOIN market.sale s USING (sale_id) WHERE g.load_id = $1 AND g.active ORDER BY g.sale_id FOR UPDATE OF s`, [l.load_id])).rows; if (!rows.length) fail(409, 'load_empty'); const items = []; const sales = new Map();
  for (const g of rows) {
    /* eslint-disable no-await-in-loop */
    const s = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1', [g.sale_id])).rows[0]; await S.gate(c, s); const all = (await S.linesOf(c, s)).filter((y) => y.left > 0); const want = all.map((line) => ({ line, qty: g.packed ? Math.min(Number(g.packed[line.line_id] || 0), line.left) : line.left })).filter((w) => w.qty > 0); if (!want.length) fail(409, 'nothing_left', { sale_no: s.sale_no });
    const w = new Map((await c.query(`SELECT l.line_id, l.weight_kg::float8 AS kg, p.temp_min_c::float8 AS lo, p.temp_max_c::float8 AS hi, k.cargo_type FROM market.sale_line l JOIN market.product p USING (product_id) JOIN market.category k ON k.category_code = l.category_code WHERE l.sale_id = $1`, [s.sale_id])).rows.map((y) => [y.line_id, y])); const no = want.find((y) => !w.get(y.line.line_id).kg); if (no) fail(409, 'weight_missing', { name: no.line.name, sale_no: s.sale_no });
    const plan = want.reduce((t, y) => t + y.qty * w.get(y.line.line_id).kg, 0); const k = g.kg ? Number(g.kg) / plan : 1; sales.set(s.sale_id, s);
    for (const o of await S.allocate(c, s, want, actor)) { const line = want.find((y) => y.line.line_id === o.line_id).line; const m = w.get(o.line_id); items.push({ ...o, sale_id: s.sale_id, sale: s, name: line.name, unit: line.unit, kg: Math.max(r3(o.qty * m.kg * k), 0.001), lo: m.lo, hi: m.hi, cargo: m.cargo_type }); }
    /* eslint-enable no-await-in-loop */
  }
  return { items, sales };
}
/** แผนหลายจุดของระบบขนส่ง: หนึ่งล็อตขนส่ง = หนึ่งบรรทัดสินค้า × หนึ่งล็อตของคำสั่งซื้อหนึ่งใบ */
async function plan(c, me, r, l, actor, b) {
  const { items, sales } = await pack(c, r, l, actor); const brs = new Map((await c.query('SELECT b.*, o.org_name FROM market.branch b JOIN identity.organization o USING (org_id) WHERE b.branch_id = ANY($1::uuid[])', [[...new Set([...sales.values()].map((s) => s.branch_id))]])).rows.map((x) => [x.branch_id, x])); const lotNo = new Map((await c.query('SELECT lot_id, lot_no FROM market.lot WHERE lot_id = ANY($1::uuid[])', [items.map((i) => i.lot_id)])).rows.map((x) => [x.lot_id, x.lot_no]));
  const stops = new Map(); const put = (k, kind, place, no, q) => { if (!stops.has(k)) stops.set(k, { kind, ...place, lots: [] }); stops.get(k).lots.push({ lot_no: no, quantity: q }); }; const seq = {};
  items.forEach((i) => { seq[i.sale_id] = (seq[i.sale_id] || 0) + 1; i.no = `${i.sale.sale_no}/${seq[i.sale_id]}`; });
  const tp = new Map((await c.query('SELECT tail_id, tail_no, place FROM market.tail WHERE tail_id = ANY($1::uuid[])', [[...sales.values()].map((s) => s.tail_id).filter(Boolean)])).rows.map((t) => [t.tail_id, t]));   // ของจากตู้รับที่จุดจอดตู้
  for (const i of items) { const f = brs.get(i.sale.branch_id); const t = tp.get(i.sale.tail_id); if (t) { const z = t.place; put(`t${t.tail_id}`, 'pickup', { name: `${z.name} (${t.tail_no})`.slice(0, 150), address: z.address, province: z.province, lat: z.lat, lng: z.lng, contact_name: z.contact_name, contact_phone: z.contact_phone }, i.no, i.qty); continue; } put(`p${f.branch_id}`, 'pickup', { name: `${f.org_name} ${f.name}`.slice(0, 150), address: f.address, province: TH_PROVINCE_NAME[f.province_code], lat: Number(f.lat), lng: Number(f.lng), contact_name: f.contact_name, contact_phone: f.contact_phone }, i.no, i.qty); }
  for (const i of items) { const d = i.sale.deliver_to; put(`d${i.sale.buyer_id}|${d.lat}|${d.lng}`, 'delivery', { name: d.name || i.sale.buyer_name, address: d.address, province: d.province, lat: d.lat, lng: d.lng, contact_name: d.contact_name, contact_phone: d.contact_phone }, i.no, i.qty); }
  const at = bkk(l.slot_from); const body = { vehicle_class: l.vehicle_class, pickup_date: at.slice(0, 10), pickup_time_from: at.slice(11, 16), optimize: true, keepFirst: false,
    lots: items.map((i) => ({ lot_no: i.no, product: `${i.name} ล็อต ${lotNo.get(i.lot_id)}`.slice(0, 200), cargo_type: i.cargo, quantity: i.qty, unit: i.unit, weight_tons: Math.max(Math.round(i.kg) / 1000, 0.001), temp_min_c: i.lo, temp_max_c: i.hi, owner_name: i.sale.buyer_name.slice(0, 150) })), stops: [...stops.values()] };
  if (body.lots.length > 60) fail(409, 'too_many_lots', { max: 60 }); const pv = await MS.preview(c, await MS.read(c, body, { org: me }), { ...body, gathered: !me && await require('./marketGather').percent(c) > 0 });
  const kg = items.reduce((t, i) => t + i.kg, 0); const share = [...sales.values()].map((s) => { const own = items.filter((i) => i.sale_id === s.sale_id).reduce((t, i) => t + i.kg, 0); return { sale_id: s.sale_id, sale_no: s.sale_no, org_id: s.seller_org_id, kg: r3(own), freight: Math.round(pv.quote.freight_price * own / kg * 100) / 100 }; });
  return { pv, items, body, kg: r3(kg), share, b };
}
const GA = require('./marketGather');
const planOut = (p) => ({ ok: p.pv.ok, checks: p.pv.checks, distance_km: p.pv.distance_km, duration_min: p.pv.duration_min, freight: p.pv.quote.freight_price, estimate: p.pv.source === 'estimate', stops: p.pv.stops.map((s) => ({ seq: s.seq, kind: s.kind, name: s.name, province: s.province, planned_at: s.planned_at, leg_km: s.leg_km })), kg: p.kg, share: p.share.map(({ org_id: _o, ...x }) => x) });
async function preview(c, me, x, id, loadId) { const r = await roundOf(c, me, x, id, { lock: true, owner: true }); live(r); const l = await loadOf(c, r, loadId); if (l.status !== 'plan') fail(409, 'truck_called'); return planOut(await plan(c, me, r, l, x.actor)); }
const saveItems = async (c, l, items, workLot = new Map()) => { await c.query('DELETE FROM market.ship_item WHERE load_id = $1', [l.load_id]); for (const i of items) await c.query('INSERT INTO market.ship_item (load_id, sale_id, line_id, lot_id, qty, kg, work_lot_id) VALUES ($1, $2, $3, $4, $5, $6, $7)', [l.load_id, i.sale_id, i.line_id, i.lot_id, i.qty, i.kg, workLot.get(i.no) || null]); }; // eslint-disable-line no-await-in-loop
/** เรียกรถจาก AgroLink ให้รถคันนี้ · who = transportJobs.requesterOf (เจ้าของรอบเป็นผู้เรียกและจ่ายค่ารถ) */
async function call(c, me, x, id, loadId, b, who) {
  const r = await roundOf(c, me, x, id, { lock: true, owner: true }); live(r); const l = await loadOf(c, r, loadId); if (l.status !== 'plan') fail(409, 'truck_called'); return launch(c, me, r, l, await plan(c, me, r, l, x.actor), b, who);
}
/** สร้างงานเรียกรถหลายจุดจากแผนของรถคันนี้ (ใช้ร่วมกับรถเก็บของของผู้ซื้อ — me ว่าง) */
async function launch(c, me, r, l, p, b, who, agreed = null) {
  const TJ = require('../routes/transportJobs'); // eslint-disable-line global-require
  if (l.slot_to < new Date()) bad('slot_to'); MS.need(p.pv); const id = r.round_id;
  const req = [r.round_no, `คันที่ ${l.seq}`, `ขึ้นของ ${bkk(l.slot_from).slice(11, 16)}–${bkk(l.slot_to).slice(11, 16)} น.`, l.note, str(b.requirements)].filter(Boolean).join(' · ').slice(0, 500);
  const pj = MS.attach(TJ.parseJob(MS.jobBody(p.pv, { ...p.body, pickup_time_to: null, payer: 'requester', payment_method: str(b.payment_method) || 'transfer', pricing_mode: str(b.pricing_mode) || 'fixed', bid_hours: b.bid_hours, requirements: req })), p.pv); if (agreed) pj.agreed = agreed; if (!me) pj.gather = GA.agree(await GA.calc(c, p.items), b.gather);   // รถเก็บของของผู้ซื้อ
  const j = await TJ.insertJob(c, who, pj, { type: 'market', ref: `load:${l.load_id}:${crypto.randomBytes(4).toString('hex')}` });
  await saveItems(c, l, p.items, new Map((await c.query('SELECT lot_no, lot_id FROM logistics.work_lot WHERE job_id = $1', [j.job_id])).rows.map((w) => [w.lot_no, w.lot_id])));
  await c.query(`UPDATE market.ship_load SET status = 'called', job_id = $2, own_truck = NULL, risk = NULL, risk_told = NULL, sync_error = NULL, updated_at = now() WHERE load_id = $1`, [l.load_id, j.job_id]); for (const s of p.share) if (s.org_id !== me) await WN.add(c, { org: s.org_id }, { kind: 'market_round', id }, 'เรียกรถแล้ว เตรียมของให้พร้อม', `${s.sale_no} ขึ้นรถคันที่ ${l.seq} เวลา ${bkk(l.slot_from).slice(11, 16)} น.`, link(id)); return j; // eslint-disable-line no-await-in-loop
}
/** ใช้รถของร้านหรือรถที่นัดเอง: บันทึกว่าของออกแล้ว */
async function depart(c, me, x, id, loadId, b) {
  const r = await roundOf(c, me, x, id, { lock: true, owner: true }); live(r); const l = await loadOf(c, r, loadId); if (l.status !== 'plan') fail(409, 'truck_called'); const phone = str(b.driver_phone).replace(/[\s-]/g, ''); if (!/^\+?[0-9]{9,12}$/.test(phone)) bad('driver_phone'); const t = { vehicle: text(b.vehicle, 'vehicle', 2, 60), driver: text(b.driver, 'driver', 2, 120), phone, load_id: l.load_id };
  const late = (await c.query('SELECT count(*)::int AS n FROM market.ship_sale WHERE load_id = $1 AND active AND ready_at IS NULL', [l.load_id])).rows[0].n; if (late) fail(409, 'not_ready', { count: late }); await require('./storeTrip').leaving(c, r, l, b); // eslint-disable-line global-require
  const { items, sales } = await pack(c, r, l, x.actor); await saveItems(c, l, items); for (const s of sales.values()) { const d = await S.ship(c, s, items.filter((i) => i.sale_id === s.sale_id), t, x.actor); await c.query('UPDATE market.ship_item SET delivery_id = $3, qty_loaded = qty WHERE load_id = $1 AND sale_id = $2', [l.load_id, s.sale_id, d]); } // eslint-disable-line no-await-in-loop
  await c.query('UPDATE market.ship_sale SET active = false WHERE load_id = $1', [l.load_id]); await c.query(`UPDATE market.ship_load SET status = 'loaded', own_truck = $2, risk = NULL, updated_at = now() WHERE load_id = $1`, [l.load_id, JSON.stringify({ vehicle: t.vehicle, driver: t.driver, phone })]);
}

// ------------------------------------------------------------------ ตามงานเรียกรถ
async function syncLoad(c, l, j) {
  if (j.status === 'cancelled') {
    if ((await c.query('SELECT 1 FROM market.ship_item WHERE load_id = $1 AND delivery_id IS NOT NULL', [l.load_id])).rowCount) return; await c.query('DELETE FROM market.ship_item WHERE load_id = $1', [l.load_id]);
    await c.query(`UPDATE market.ship_load SET status = 'plan', job_id = NULL, risk = NULL, risk_told = NULL, updated_at = now() WHERE load_id = $1`, [l.load_id]); return;
  }
  const v = await MS.one(c, j.job_id); if (!v) return; const items = (await c.query('SELECT i.*, i.qty::float8 AS qty FROM market.ship_item i WHERE i.load_id = $1 ORDER BY i.sale_id', [l.load_id])).rows; const truck = { vehicle: (j.vehicle_snapshot || {}).license_plate || null, driver: (j.driver_snapshot || {}).name || null, phone: (j.driver_snapshot || {}).phone || null, load_id: l.load_id };
  for (const st of v.stops.filter((z) => z.kind === 'pickup' && z.status === 'loaded')) for (const sid of [...new Set(items.filter((i) => i.qty_loaded === null && st.lots.some((q) => q.lot_id === i.work_lot_id)).map((i) => i.sale_id))].sort()) {
    /* eslint-disable no-await-in-loop */
    const s = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1 FOR UPDATE', [sid])).rows[0]; const own = items.filter((i) => i.sale_id === sid).map((i) => ({ ...i, got: st.lots.find((q) => q.lot_id === i.work_lot_id).good })); const to = v.stops.find((z) => z.kind === 'delivery' && z.lots.some((q) => q.lot_id === own[0].work_lot_id)); const out = own.filter((i) => i.got > 0).map((i) => ({ line_id: i.line_id, lot_id: i.lot_id, qty: i.got }));
    const d = out.length ? await S.ship(c, s, out, { ...truck, track_token: to.track_token, at: st.done_at }, 'system') : null; for (const i of own) { await c.query('UPDATE market.ship_item SET qty_loaded = $2, delivery_id = $3 WHERE item_id = $1', [i.item_id, i.got, i.got > 0 ? d : null]); Object.assign(items.find((z) => z.item_id === i.item_id), { qty_loaded: i.got, delivery_id: i.got > 0 ? d : null }); }
    await c.query('UPDATE market.ship_sale SET active = false WHERE load_id = $1 AND sale_id = $2', [l.load_id, sid]); const less = own.filter((i) => i.got < i.qty); if (less.length) await S.notify(c, s, 'seller', 'ขึ้นรถไม่ครบ', `${s.sale_no} ขึ้นได้น้อยกว่าที่จัด ส่วนที่เหลือยังกันไว้ให้คำสั่งซื้อ`);
    /* eslint-enable no-await-in-loop */
  }
  for (const st of v.stops.filter((z) => z.kind === 'delivery' && ['delivered', 'returned'].includes(z.status))) for (const did of new Set(items.filter((i) => i.delivery_id && st.lots.some((q) => q.lot_id === i.work_lot_id)).map((i) => i.delivery_id))) {
    /* eslint-disable no-await-in-loop */
    const d = (await c.query('SELECT * FROM market.delivery WHERE delivery_id = $1 FOR UPDATE', [did])).rows[0]; if (d.driver_count || d.came_back) continue; // eslint-disable-line no-continue
    const s = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1', [d.sale_id])).rows[0];
    if (st.status === 'returned') { await c.query('UPDATE market.delivery SET came_back = true WHERE delivery_id = $1', [did]); if (d.status !== 'received') await S.notify(c, s, 'seller', 'ส่งไม่ได้ ของตีกลับ', `${s.sale_no} เที่ยวที่ ${d.trip_no} — ตรวจของแล้วบันทึกรับกลับ`); continue; } // eslint-disable-line no-continue
    const n = {}; for (const i of items.filter((z) => z.delivery_id === did)) { const q = st.lots.find((z) => z.lot_id === i.work_lot_id); const o = n[i.line_id] || { accepted: 0, rejected: 0, missing: 0 }; o.accepted = r3(o.accepted + (q.good || 0)); o.rejected = r3(o.rejected + (q.damaged || 0) + (q.rejected || 0)); o.missing = r3(o.missing + (q.missing || 0)); n[i.line_id] = o; }
    await c.query(`UPDATE market.delivery SET driver_count = $2, status = CASE WHEN status = 'sent' THEN 'arrived' ELSE status END, arrived_at = COALESCE(arrived_at, $3), receiver_name = COALESCE(receiver_name, $4) WHERE delivery_id = $1`, [did, JSON.stringify(n), st.done_at || new Date(), str(st.received_by).length >= 2 ? st.received_by : null]);
    if (d.status === 'sent') { await S.say(c, s, 'arrived', 'system', { trip: d.trip_no }); await S.notify(c, s, 'buyer', 'ของส่งถึงแล้ว', `${s.sale_no} เที่ยวที่ ${d.trip_no} — ตรวจนับแล้วบันทึกรับ`); }
    /* eslint-enable no-await-in-loop */
  }
  const out = v.stops.filter((z) => z.kind === 'pickup').every((z) => z.status === 'loaded'); const to = ['delivered', 'completed'].includes(j.status) ? 'done' : out ? 'loaded' : 'called'; await c.query('UPDATE market.ship_load SET status = $2, sync_error = NULL, risk = CASE WHEN $2 = \'called\' THEN risk END, updated_at = now() WHERE load_id = $1', [l.load_id, to]);
  if (to === 'done') await c.query(`UPDATE market.ship_round r SET status = 'done', updated_at = now() WHERE round_id = $1 AND status = 'closed' AND NOT EXISTS (SELECT 1 FROM market.ship_load l WHERE l.round_id = r.round_id AND l.status IN ('plan', 'called', 'loaded')) AND NOT EXISTS (SELECT 1 FROM market.ship_sale g WHERE g.round_id = r.round_id AND g.active)`, [l.round_id]);
}
/** เรียกในธุรกรรมของงานเรียกรถทุกครั้งที่สถานะเปลี่ยน · ผิดพลาดไม่ทำให้คนขับทำงานไม่ได้ — บันทึกไว้แล้วงานเบื้องหลังลองใหม่ */
async function sync(c, jobId) {
  const l = (await c.query('SELECT to_regclass($1) IS NOT NULL AS ok', ['market.ship_load'])).rows[0].ok ? (await c.query('SELECT * FROM market.ship_load WHERE job_id = $1 FOR UPDATE', [jobId])).rows[0] : null; if (!l) return;
  await c.query('SAVEPOINT ship'); try { await syncLoad(c, l, (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1', [jobId])).rows[0]); await c.query('RELEASE SAVEPOINT ship'); } catch (e) { await c.query('ROLLBACK TO SAVEPOINT ship'); console.error('[market-round] sync failed', l.load_id, e.message); await c.query('UPDATE market.ship_load SET sync_error = $2, updated_at = now() WHERE load_id = $1', [l.load_id, String((e.body && e.body.error) || e.message).slice(0, 300)]); }
}
/** hook ของ routes/transportJobs.js — งานที่มาจากรอบส่ง และรถคันเดียวส่งหลายบ้าน (lib/marketTruck.js) */
const hook = async (c, j) => { if (j && j.source_type === 'market' && String(j.source_ref).startsWith('load:')) await sync(c, j.job_id); else if (j && j.source_type === 'local') await require('./marketTruck').hook(c, j); }; // eslint-disable-line global-require
const RISK_SQL = `CASE WHEN l.sync_error IS NOT NULL THEN 'sync' WHEN l.status = 'plan' AND l.slot_from < now() + make_interval(hours => t.risk_hours) AND EXISTS (SELECT 1 FROM market.ship_sale g WHERE g.load_id = l.load_id AND g.active) THEN 'no_truck' WHEN l.status <> 'called' THEN NULL
   WHEN j.status IN ('open', 'assigned') AND now() > l.slot_from + make_interval(mins => t.late_minutes) AND NOT EXISTS (SELECT 1 FROM logistics.work_stop w WHERE w.job_id = j.job_id AND w.seq = 1 AND w.status <> 'pending') THEN 'late' WHEN l.slot_from > now() + make_interval(hours => t.risk_hours) THEN NULL
   WHEN j.status = 'open' THEN 'no_carrier' WHEN j.status = 'assigned' AND (j.carrier_vehicle_id IS NULL OR j.driver_id IS NULL) THEN 'no_driver' WHEN j.status = 'assigned' AND j.driver_opened_at IS NULL THEN 'driver_silent' END`;
async function tick(c) {
  if (!(await c.query('SELECT to_regclass($1) IS NOT NULL AS ok', ['market.ship_load'])).rows[0].ok) return 0; const { txn } = require('./logisticsCommon'); // eslint-disable-line global-require
  // งานที่ซิงก์พลาดหรือถูกยกเลิกจากทางอื่น
  for (const j of (await c.query(`SELECT l.job_id FROM market.ship_load l JOIN procurement.transport_job j USING (job_id) WHERE l.status IN ('called', 'loaded') AND (l.sync_error IS NOT NULL OR j.status IN ('cancelled', 'delivered', 'completed')) ORDER BY l.updated_at LIMIT 50`)).rows) await txn(c, async () => { await c.query('SELECT 1 FROM procurement.transport_job WHERE job_id = $1 FOR UPDATE', [j.job_id]); await sync(c, j.job_id); }); // eslint-disable-line no-await-in-loop
  await c.query(`UPDATE market.ship_load l SET status = 'done', updated_at = now() WHERE l.status = 'loaded' AND l.job_id IS NULL AND NOT EXISTS (SELECT 1 FROM market.delivery d WHERE d.load_id = l.load_id AND d.status = 'sent')`);
  const rows = (await c.query(`SELECT l.load_id, l.risk, l.risk_told, l.seq, ${RISK_SQL} AS now_risk, r.round_id, r.round_no, r.owner_org_id, r.buy_list_id FROM market.ship_load l JOIN market.ship_round r USING (round_id) CROSS JOIN market.setting t LEFT JOIN procurement.transport_job j ON j.job_id = l.job_id WHERE l.status IN ('plan', 'called', 'loaded') AND l.slot_from > now() - interval '3 days'`)).rows; let told = 0;
  for (const l of rows) { if (l.now_risk !== l.risk) await c.query('UPDATE market.ship_load SET risk = $2 WHERE load_id = $1', [l.load_id, l.now_risk]); if (l.now_risk && l.now_risk !== l.risk_told) { told += 1; await c.query('UPDATE market.ship_load SET risk_told = $2 WHERE load_id = $1', [l.load_id, l.now_risk]); await tellOwner(c, l, `รถคันที่ ${l.seq}: ${RISK[l.now_risk]}`, `${l.round_no} — เปิดดูแล้วเลือกเรียกรถสำรองหรือติดต่อผู้ขนส่ง`); } } // eslint-disable-line no-await-in-loop
  return told;
}

// ------------------------------------------------------------------ มุมมอง
const list = async (c, me, x, state) => (await c.query(`SELECT r.round_id, r.round_no, r.name, r.status, r.cutoff_at, r.window_from, r.window_to, COALESCE(r.owner_org_id = $1, false) AS mine, r.buy_list_id IS NOT NULL AS by_buyer, COALESCE(o.org_name, (SELECT z.buyer_name FROM market.buy_list z WHERE z.list_id = r.buy_list_id)) AS owner, b.name AS branch, g.name AS group_name, (SELECT count(*)::int FROM market.ship_load l WHERE l.round_id = r.round_id AND l.status <> 'cancelled') AS loads, (SELECT count(*)::int FROM market.ship_sale q WHERE q.round_id = r.round_id AND (r.owner_org_id = $1 OR q.org_id = $1)) AS sales, (SELECT count(*)::int FROM market.ship_sale q WHERE q.round_id = r.round_id AND q.active AND q.ready_at IS NULL AND q.org_id = $1) AS to_pack,
    CASE WHEN r.owner_org_id = $1 THEN (SELECT count(*)::int FROM market.ship_load l WHERE l.round_id = r.round_id AND l.risk IS NOT NULL AND l.status IN ('plan', 'called', 'loaded')) ELSE 0 END AS risks
   FROM market.ship_round r LEFT JOIN identity.organization o ON o.org_id = r.owner_org_id LEFT JOIN market.branch b ON b.branch_id = r.branch_id LEFT JOIN market.ship_group g ON g.group_id = r.group_id WHERE ${SEE} AND (CASE WHEN $3 = 'past' THEN r.status IN ('done', 'cancelled') OR r.window_to < now() - interval '1 day' ELSE r.status IN ('open', 'closed') AND r.window_to >= now() - interval '1 day' END) ORDER BY CASE WHEN $3 = 'past' THEN -extract(epoch FROM r.window_from) ELSE extract(epoch FROM r.window_from) END LIMIT 100`, [me, x.branches, state])).rows;
async function view(c, me, x, id) {
  const r = await roundOf(c, me, x, id); const extra = (await c.query('SELECT COALESCE(o.org_name, z.buyer_name) AS owner, z.list_id IS NOT NULL AS by_buyer, b.name AS branch, b.address AS branch_address, b.province_code, g.name AS group_name FROM market.ship_round r LEFT JOIN market.buy_list z ON z.list_id = r.buy_list_id LEFT JOIN identity.organization o ON o.org_id = r.owner_org_id LEFT JOIN market.branch b ON b.branch_id = r.branch_id LEFT JOIN market.ship_group g ON g.group_id = r.group_id WHERE r.round_id = $1', [id])).rows[0];
  const kg = new Map((await c.query(WEIGHTS, [id])).rows.map((w) => [w.sale_id, w]));
  const sales = (await c.query(`SELECT g.sale_id, g.org_id, g.load_id, g.active, g.ready_at, g.boxes, g.kg::float8 AS kg, s.sale_no, s.buyer_name, s.deliver_to, s.branch_id, o.org_name AS seller, b.name AS branch, (SELECT json_agg(json_build_object('line_id', l.line_id, 'name', l.name, 'unit', l.unit, 'left', l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty, 'packed', (g.packed->>l.line_id::text)::numeric) ORDER BY l.name) FROM market.sale_line l WHERE l.sale_id = s.sale_id) AS lines
     FROM market.ship_sale g JOIN market.sale s USING (sale_id) JOIN identity.organization o ON o.org_id = g.org_id JOIN market.branch b ON b.branch_id = s.branch_id WHERE g.round_id = $1 AND ($2 OR (g.org_id = $3 AND ($4::uuid[] IS NULL OR s.branch_id = ANY($4::uuid[])))) ORDER BY o.org_name, s.sale_no`, [id, r.mine, me, x.branches])).rows;
  const items = (await c.query(`SELECT i.load_id, i.sale_id, i.line_id, i.qty::float8 AS qty, i.kg::float8 AS kg, i.qty_loaded::float8 AS qty_loaded, l.name, l.unit, t.lot_no, t.qr_token, t.status AS lot_status, t.hold_by, to_char(t.expires_on, 'YYYY-MM-DD') AS expires_on, d.status AS trip_status, d.came_back, d.track_token FROM market.ship_item i JOIN market.ship_load q USING (load_id) JOIN market.sale_line l USING (line_id) JOIN market.lot t ON t.lot_id = i.lot_id LEFT JOIN market.delivery d ON d.delivery_id = i.delivery_id WHERE q.round_id = $1 ORDER BY l.name, t.lot_no`, [id])).rows;
  const loads = (await c.query(`SELECT l.load_id, l.seq, l.vehicle_class, l.slot_from, l.slot_to, l.note, l.status, l.job_id, l.own_truck, ${RISK_SQL} AS risk, j.job_no, j.status AS job_status, j.track_token, j.vehicle_snapshot, j.driver_snapshot, COALESCE(j.agreed_price, j.system_price)::float8 AS freight, co.org_name AS carrier FROM market.ship_load l CROSS JOIN market.setting t LEFT JOIN procurement.transport_job j ON j.job_id = l.job_id LEFT JOIN identity.organization co ON co.org_id = j.carrier_org_id WHERE l.round_id = $1 AND l.status <> 'cancelled' ORDER BY l.seq`, [id])).rows;
  const seen = new Set(sales.map((s) => s.sale_id)); const out = sales.map((s) => { const w = kg.get(s.sale_id); const it = items.filter((i) => i.sale_id === s.sale_id && i.load_id === s.load_id); const d = s.deliver_to; return { ...s, own: s.org_id === me, org_id: undefined, deliver_to: { name: d.name, address: d.address, province: d.province, contact_name: d.contact_name, contact_phone: d.contact_phone, note: d.note }, lines: s.lines.filter((l) => l.left > 0 || !s.active), kg: s.kg || (w && !w.unknown ? r3(w.plan_kg || 0) : it.length ? r3(it.reduce((n, i) => n + i.kg, 0)) : null), weighed: s.kg !== null, items: it }; });
  return { ...r, ...extra, province: TH_PROVINCE_NAME[extra.province_code], owner_org_id: undefined, buy_list_id: undefined, created_by: undefined, sales: out,
    loads: loads.filter((l) => r.mine || out.some((s) => s.load_id === l.load_id)).map((l) => { const its = items.filter((i) => i.load_id === l.load_id && (r.mine || seen.has(i.sale_id))); const all = items.filter((i) => i.load_id === l.load_id).reduce((n, i) => n + i.kg, 0); const load = out.filter((s) => s.load_id === l.load_id);
      return { ...l, vehicle: FP.VEHICLE_TH[l.vehicle_class], capacity_kg: MS.CLASS_TONS[l.vehicle_class.replace(/_reefer$/, '')] * 1000, kg: r.mine ? r3(load.reduce((n, s) => n + (s.kg || 0), 0)) : undefined, freight: r.mine ? l.freight : undefined, track_token: r.mine ? l.track_token : undefined, plate: (l.vehicle_snapshot || l.own_truck || {}).license_plate || (l.own_truck || {}).vehicle || null, driver: (l.driver_snapshot || {}).name || (l.own_truck || {}).driver || null, driver_phone: (l.driver_snapshot || {}).phone || (l.own_truck || {}).phone || null, vehicle_snapshot: undefined, driver_snapshot: undefined, own_truck: Boolean(l.own_truck), risk: l.risk, risk_th: RISK[l.risk] || null,
        held: its.some((i) => i.lot_status === 'hold' && i.qty_loaded === null), share: l.freight && all && !r.buy_list_id ? load.map((s) => ({ sale_id: s.sale_id, freight: Math.round(l.freight * s.items.reduce((n, i) => n + i.kg, 0) / all * 100) / 100 })) : [] }; }) };
}
let started = false;
function start() {
  if (started || process.env.NODE_ENV === 'test') return; started = true; const { withSessionContext } = require('../db/pool'); // eslint-disable-line global-require
  require('./jobs').schedule('market-rounds', 60e3, () => withSessionContext('platform', null, tick), { firstDelayMs: 45e3 }); // eslint-disable-line global-require
}
module.exports = { link, plan, planOut, launch, tellOwner, RISK, groups, newGroup, joinGroup, member, roundOf, newRound, editRound, setRound, waiting, addSales, removeSale, ready, saveLoad, dropLoad, assign, suggest, preview, call, depart, hook, sync, tick, list, view, start };
