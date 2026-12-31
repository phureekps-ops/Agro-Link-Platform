/**
 * เปิดท้ายตู้ ช่วง 4 (grant_market_tail_mk4.sql) — ประกาศของในตู้ล่วงหน้า จองก่อนตู้ถึง นับจริงหลังเปิด ขายในกรอบชั่วโมง ปิดรอบเมื่อกระทบยอดครบ
 *   save() → publish()   ของแต่ละรายการเป็นล็อตแยกจากสต๊อกปกติ (lot.tail_id) กักไว้จนเปิดตู้ แต่จองได้ตามจำนวนที่ประกาศ
 *   setEta()             เลื่อนเกินที่กำหนด = ผู้จองต้องยืนยันวันใหม่เอง ระบบไม่ยืนยันแทน
 *   arrive()             เช็กอิน: ช่องไฟและอุณหภูมิ → เริ่มนับชั่วโมงขาย (งานรถที่ผูกไว้ใช้เวลาที่ลานรับฝาก)
 *   openUp() / recount() นับจริง: ขายได้ไม่เกิน (นับได้ − เสียหาย) · ของไม่พอ ลดจากคำสั่งซื้อที่จองทีหลังสุดก่อน แล้วให้ผู้ซื้อยืนยันยอด
 *   reading() / pause()  อุณหภูมิหลุดช่วงหรือไฟดับ = หยุดรับคำสั่งซื้อและหยุดปล่อยของ จนมีผู้รับผิดชอบเปิดต่อ
 *   close()              ปิดได้เมื่อไม่มีคำสั่งซื้อค้างและตัดสินของที่เหลือครบ · returned() คืนตู้พร้อมหลักฐาน แยกจากการปิดรอบ
 * ครบเวลาแล้วไม่รับคำสั่งซื้อใหม่ แต่ของที่ผู้ซื้อยืนยันไว้ยังส่งมอบได้
 * ลำดับการล็อก: ตู้ → คำสั่งซื้อ (เรียงตาม sale_id) → ล็อต · สั่งซื้อจากตู้ล็อกตู้แบบ SHARE
 */
const SW = require('./marketShow');
const M = require('./marketCore');
const CT = require('./marketContainer');
const S = require('./marketSale');
const OD = require('./orderDelivery');
const WN = require('./workNotify');
const { txn } = require('./logisticsCommon');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, num, text, isUuid } = M; const { r3 } = S;
const link = (id) => `/inputsupplier/market.html#tail=${id}`;
const bkk = (d) => new Date(new Date(d).getTime() + 7 * 3600e3).toISOString();
const moment = (v, f) => { const m = /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)$/.exec(str(v)); if (!m || !M.isDate(m[1])) bad(f); return new Date(`${m[1]}T${m[2]}:${m[3]}:00+07:00`); };
const thai = (d) => `${new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} น.`;
const key = (v) => str(v).toUpperCase().replace(/[\s-]/g, '');
const LIVE = ['open', 'arrived', 'selling']; const OPEN_SALE = `('placed', 'priced', 'confirmed')`;
const cold = (t) => t.temp_min_c !== null;
const inRange = (t, c) => (cold(t) ? c >= Number(t.temp_min_c) && c <= Number(t.temp_max_c) : null);
const need = (t, ...st) => { if (!st.includes(t.status)) fail(409, 'wrong_status', { status: t.status }); };
const tell = (c, t, title, body) => WN.add(c, { org: t.org_id }, { kind: 'market_tail', id: t.tail_id }, title, `${t.tail_no} ${t.title} — ${body}`.slice(0, 500), link(t.tail_id));
const note = (c, t, action, actor, detail = {}) => M.log(c, { org: t.org_id, branch: t.branch_id, subject: 'tail', id: t.tail_id, action, detail: { name: t.tail_no, ...detail }, actor });
const touch = (c, t) => c.query('UPDATE market.tail SET updated_at = now() WHERE tail_id = $1', [t.tail_id]);

async function tailOf(c, me, x, id, lock = true) {
  return (isUuid(id) ? (await c.query(`SELECT * FROM market.tail WHERE tail_id = $1 AND org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) ${lock ? 'FOR UPDATE' : ''}`, [id, me, x.branches])).rows[0] : null) || fail(404, 'tail_not_found');
}
const linesOf = async (c, id) => (await c.query(`SELECT n.*, n.declared_qty::float8 AS declared, n.actual_qty::float8 AS actual, n.damaged_qty::float8 AS damaged, n.unit_price::float8 AS price, n.min_qty::float8 AS min, p.name, p.sku, p.unit, p.category_code FROM market.tail_line n JOIN market.product p USING (product_id) WHERE n.tail_id = $1 ORDER BY p.name`, [id])).rows;
const base = (l) => (l.actual === null ? l.declared : r3(l.actual - l.damaged));

// ------------------------------------------------------------------ งานรถที่นำตู้มา
const JOB_SQL = `SELECT j.job_id, j.job_no, j.status, j.eta_at, j.plan_end_at, json_build_object('name', j.dest_name, 'address', j.dest_address, 'province', j.dest_province, 'lat', j.dest_lat::float8, 'lng', j.dest_lng::float8, 'contact_name', j.receiver_name, 'contact_phone', j.receiver_phone) AS destination, j.vehicle_snapshot->>'license_plate' AS plate, j.driver_snapshot->>'phone' AS driver_phone, r.seal_no, r.sell_hours, r.reefer, r.dropped_at, e.registry_no AS container_no,
    h.hub_id, h.name AS hub_name, h.address AS hub_address, h.province AS hub_province, h.lat::float8 AS hub_lat, h.lng::float8 AS hub_lng, h.contact_name AS hub_contact, h.contact_phone AS hub_phone,
    u.custody_id, u.start_at AS parked_at, u.sell_by_at, u.loaded, s.slot_id, s.code AS slot_code, s.has_power, s.power_ok_at, k.task_id, k.task_no, k.state AS return_state, k.due_at AS return_due, k.depot->>'name' AS return_depot, k.receipt_no
  FROM procurement.transport_job j JOIN logistics.work_rig r USING (job_id) LEFT JOIN logistics.equipment e ON e.equipment_id = r.container_id LEFT JOIN logistics.hub h ON h.hub_id = r.drop_hub_id
  LEFT JOIN LATERAL (SELECT * FROM logistics.custody x WHERE x.job_id = j.job_id AND x.kind = 'container' AND x.hub_id IS NOT NULL AND x.end_at IS NULL ORDER BY x.start_at DESC LIMIT 1) u ON true LEFT JOIN logistics.yard_slot s ON s.slot_id = u.slot_id
  LEFT JOIN LATERAL (SELECT * FROM logistics.return_task x WHERE x.job_id = j.job_id ORDER BY (x.equipment_id = r.container_id) DESC, x.created_at DESC LIMIT 1) k ON true`;
const jobRow = async (c, id) => (id ? (await c.query(`${JOB_SQL} WHERE j.job_id = $1`, [id])).rows[0] || null : null);
const jobPlace = (j) => (j.hub_id ? { name: j.hub_name, address: j.hub_address, province: j.hub_province, lat: j.hub_lat, lng: j.hub_lng, contact_name: j.hub_contact, contact_phone: j.hub_phone } : j.destination);
/** งานรถตู้ที่ร้านเรียกไว้และยังไม่ได้ผูกกับรอบขายใด */
const jobs = async (c, me) => (await c.query(`${JOB_SQL} WHERE j.requester_org_id = $1 AND r.uses_container AND j.status <> 'cancelled' AND (u.custody_id IS NOT NULL OR j.status NOT IN ('completed', 'delivered')) AND NOT EXISTS (SELECT 1 FROM market.tail t WHERE t.job_id = j.job_id AND t.status <> 'cancelled') ORDER BY j.created_at DESC LIMIT 50`, [me])).rows
  .map((j) => { const p = jobPlace(j) || {}; return { job_id: j.job_id, job_no: j.job_no, status: j.status, container_no: j.container_no, seal_no: j.seal_no, sell_hours: j.sell_hours, eta: j.eta_at || j.plan_end_at, parked_at: j.parked_at, place: { name: p.name, address: p.address, province: p.province, lat: Number(p.lat), lng: Number(p.lng), contact_name: p.contact_name, contact_phone: p.contact_phone } }; });

// ------------------------------------------------------------------ ประกาศ
async function readTail(c, me, x, b, { branchOf }, old = null) {
  const br = old ? { branch_id: old.branch_id } : await branchOf(c, me, x, b.branch_id); const head = { title: text(b.title, 'title', 3, 120), container_no: text(b.container_no, 'container_no', 2, 30).toUpperCase(), seal_no: text(b.seal_no, 'seal_no', 0, 60), origin: text(b.origin, 'origin', 2, 200) };
  const lo = num(b.temp_min_c, 'temp_min_c', { min: -40, max: 40, dp: 1, required: false }); const hi = num(b.temp_max_c, 'temp_max_c', { min: -40, max: 40, dp: 1, required: false }); if ((lo === null) !== (hi === null) || (lo !== null && lo > hi)) bad('temp_max_c');
  const job = str(b.job_id) || null; if (job && !(isUuid(job) && (await c.query('SELECT 1 FROM procurement.transport_job j JOIN logistics.work_rig r USING (job_id) WHERE j.job_id = $1 AND j.requester_org_id = $2 AND j.status <> $3', [job, me, 'cancelled'])).rowCount)) fail(404, 'job_not_found');
  if (job && (await c.query(`SELECT 1 FROM market.tail WHERE job_id = $1 AND status <> 'cancelled' AND tail_id IS DISTINCT FROM $2`, [job, old && old.tail_id])).rowCount) fail(409, 'job_used');
  const p = OD.cleanPlace(b.place || {}, 'place.'); const iso = S.ISO[p.province]; if (!iso) bad('place.province'); if (!p.name) bad('place.name');
  const hours = num(b.sell_hours, 'sell_hours', { min: 1, max: 240, dp: 0, required: false }) || (await c.query('SELECT sell_window_hours AS h FROM logistics.transport_settings')).rows[0].h; const due = str(b.return_due) || null; if (due && !M.isDate(due)) bad('return_due');
  return { branch_id: br.branch_id, ...head, job_id: job, place: { ...p, province_code: iso }, temp_min_c: lo, temp_max_c: hi, sell_hours: hours, note: text(b.note, 'note', 0, 500), return_needed: b.return_needed !== false, return_place: text(b.return_place, 'return_place', 0, 200), return_due: due };
}
async function readLines(c, me, v, container) {
  const list = Array.isArray(v) ? v : []; if (!list.length || list.length > 60) bad('lines'); const seen = new Set(); const out = [];
  for (const [i, x] of list.entries()) {
    const f = (k) => `lines.${i + 1}.${k}`; const id = str(x && x.product_id); if (!isUuid(id) || seen.has(id) || !(await c.query(`SELECT 1 FROM market.product WHERE product_id = $1 AND org_id = $2 AND status <> 'archived' AND fuel_type IS NULL`, [id, me])).rowCount) bad(f('product_id')); seen.add(id); // eslint-disable-line no-await-in-loop
    const lot = text(x.lot_no, f('lot_no'), 0, 60) || `${container}-${i + 1}`; if (lot === '-') bad(f('lot_no'));
    out.push({ product_id: id, lot_no: lot, declared_qty: num(x.declared_qty, f('declared_qty'), { above: true }), unit_price: num(x.unit_price, f('unit_price'), { above: true, dp: 2, max: 1e9 }), min_qty: num(x.min_qty, f('min_qty'), { above: true, required: false }) || 1 });
    if (out[i].min_qty > out[i].declared_qty) bad(f('min_qty'));
  }
  return out;
}
const COLS = ['branch_id', 'title', 'container_no', 'seal_no', 'origin', 'job_id', 'place', 'temp_min_c', 'temp_max_c', 'sell_hours', 'note', 'return_needed', 'return_place', 'return_due'];
const vals = (v) => COLS.map((k) => (k === 'place' ? JSON.stringify(v[k]) : v[k]));
const addLine = (c, t, l) => c.query('INSERT INTO market.tail_line (tail_id, product_id, lot_no, declared_qty, unit_price, min_qty) VALUES ($1, $2, $3, $4, $5, $6)', [t.tail_id, l.product_id, l.lot_no, l.declared_qty, l.unit_price, l.min_qty]);
async function create(c, me, x, b, deps) {
  if ((await c.query(`SELECT count(*)::int AS n FROM market.tail WHERE org_id = $1 AND status IN ('draft', 'open', 'arrived', 'selling')`, [me])).rows[0].n >= 50) fail(409, 'tail_limit', { max: 50 });
  const v = await readTail(c, me, x, b, deps); const lines = await readLines(c, me, b.lines, v.container_no); const eta = moment(b.eta, 'eta');
  const t = (await c.query(`INSERT INTO market.tail (org_id, eta, created_by, ${COLS.join(', ')}) VALUES ($1, $2, $3, ${COLS.map((_, i) => `$${i + 4}`).join(', ')}) RETURNING *`, [me, eta, x.actor, ...vals(v)])).rows[0];
  for (const l of lines) await addLine(c, t, l); // eslint-disable-line no-await-in-loop
  await setShow(c, t.tail_id, b); await setOpen(c, t, b, eta, x.actor); await note(c, t, 'created', x.actor); return t.tail_id;
}
/** ร่าง: แก้ได้ทั้งหมด · ประกาศแล้ว: แก้ข้อความ ราคา (เฉพาะคำสั่งซื้อใหม่) และจำนวนได้ เวลาถึงแก้ที่ setEta() */
async function edit(c, me, x, id, b, deps) {
  const t = await tailOf(c, me, x, id); need(t, 'draft', 'open'); const v = await readTail(c, me, x, b, deps, t); const lines = await readLines(c, me, b.lines, v.container_no); const draft = t.status === 'draft';
  await c.query(`UPDATE market.tail SET ${COLS.map((k, i) => `${k} = $${i + 2}`).join(', ')}, eta = $${COLS.length + 2}, updated_at = now() WHERE tail_id = $1`, [id, ...vals(v), draft ? moment(b.eta, 'eta') : t.eta]); await setOpen(c, t, b, draft ? moment(b.eta, 'eta') : t.eta, x.actor);
  if (draft) { const old = new Map((await linesOf(c, id)).map((o) => [o.product_id, o])); await c.query('DELETE FROM market.tail_line WHERE tail_id = $1', [id]); for (const l of lines) await addLine(c, t, l); await setShow(c, id, { ...b, lines: b.lines.map((l) => { const o = old.get(str(l.product_id)); return SW.sent(l) || !o ? l : { ...l, ...SW.pick(o) }; }) }); return; } // eslint-disable-line no-await-in-loop
  const now = await linesOf(c, id); let cut = [];
  for (const o of now) {
    /* eslint-disable no-await-in-loop */
    const l = lines.find((z) => z.product_id === o.product_id); const lot = (await c.query('SELECT on_hand::float8 AS h, reserved::float8 AS r FROM market.lot WHERE lot_id = $1', [o.lot_id])).rows[0];
    if (!l) { if (lot.r > 0) fail(409, 'line_booked', { name: o.name, booked: lot.r }); await M.move(c, o.lot_id, { kind: 'adjust', hand: -lot.h, reason: 'เอาออกจากรายการในตู้', ref: t.tail_no, actor: x.actor }); await c.query('UPDATE market.lot SET tail_id = NULL WHERE lot_id = $1', [o.lot_id]); await c.query('DELETE FROM market.tail_line WHERE tail_line_id = $1', [o.tail_line_id]); continue; } // eslint-disable-line no-continue
    await c.query('UPDATE market.tail_line SET unit_price = $2, min_qty = $3 WHERE tail_line_id = $1', [o.tail_line_id, l.unit_price, l.min_qty]);
    if (l.declared_qty !== o.declared) { cut = cut.concat(await setBase(c, t, o, l.declared_qty, x.actor, 'ผู้ขายแก้จำนวนในตู้')); await c.query('UPDATE market.tail_line SET declared_qty = $2 WHERE tail_line_id = $1', [o.tail_line_id, l.declared_qty]); }
    /* eslint-enable no-await-in-loop */
  }
  for (const l of lines.filter((z) => !now.some((o) => o.product_id === z.product_id))) await addLine(c, t, l); // eslint-disable-line no-await-in-loop
  await stockUp(c, { ...t, ...v }, x.actor); await setShow(c, id, b); await tellCut(c, t, cut); await note(c, t, 'edited', x.actor);
}
/** ต่อรองได้หรือไม่ น้ำหนัก และแหล่งปลูกของแต่ละรายการ (grant_market_offer_media_om1.sql) · ไม่ส่งมา = คงเดิม */
async function setShow(c, id, b) {
  const list = (Array.isArray(b.lines) ? b.lines : []).map((l, i) => [l, SW.facts(l, (k) => `lines.${i + 1}.${k}`)]); if (!await openReady(c)) return;
  if (typeof b.nego === 'boolean') await c.query('UPDATE market.tail SET nego = $2 WHERE tail_id = $1', [id, b.nego]);
  for (const [l, f] of list) if (SW.sent(l)) await SW.setLine(c, id, str(l.product_id), f); // eslint-disable-line no-await-in-loop
}
/** เวลาเปิดตู้ขาย (grant_market_offer_media_om1.sql): ไม่ก่อนตู้ถึง และไม่เกิน 7 วันหลังตู้ถึง · ไม่ระบุ = เปิดขายเมื่อตู้ถึง */
let hasOpen = false; const openReady = async (c) => { if (!hasOpen) hasOpen = (await c.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'market' AND table_name = 'tail' AND column_name = 'open_at'`)).rowCount > 0; return hasOpen; };
async function setOpen(c, t, b, eta, actor) {
  if (b.open_at === undefined || !await openReady(c)) return; const v = str(b.open_at) ? moment(b.open_at, 'open_at') : null; if (v && (v < eta || v - eta > 7 * 864e5)) bad('open_at'); if (+(v || 0) === +(t.open_at || 0)) return;
  await c.query('UPDATE market.tail SET open_at = $2 WHERE tail_id = $1', [t.tail_id, v]); if (t.status !== 'open') return;
  for (const s of await salesOf(c, t)) await S.notify(c, s, 'buyer', 'ผู้ขายแจ้งเวลาเปิดตู้', `${s.sale_no} ${v ? `เปิดตู้ขาย ${thai(v)}` : 'เปิดขายเมื่อตู้ถึง'} ที่ ${t.place.name}`); await note(c, t, 'open_time', actor, v ? { until: v } : {}); // eslint-disable-line no-await-in-loop
}
/** สร้างล็อตของรายการที่ยังไม่มีล็อต */
async function stockUp(c, t, actor) {
  await require('./store').noTail(c, t.org_id); // eslint-disable-line global-require
  const problems = []; const todo = (await linesOf(c, t.tail_id)).filter((l) => !l.lot_id);
  for (const l of todo) {
    /* eslint-disable no-await-in-loop */
    await c.query('INSERT INTO market.product_branch (product_id, branch_id, org_id, selling) VALUES ($1, $2, $3, false) ON CONFLICT (product_id, branch_id) DO NOTHING', [l.product_id, t.branch_id, t.org_id]);
    const why = (await M.blockers(c, l.product_id, t.branch_id)).filter((w) => !['out_of_stock', 'no_price', 'not_sold_here'].includes(w)); if (why.length) { problems.push({ product_id: l.product_id, name: l.name, why }); continue; } // eslint-disable-line no-continue
    const lot = (await c.query(`INSERT INTO market.lot (product_id, branch_id, lot_no, origin, tail_id, status, hold_by, hold_reason) VALUES ($1, $2, $3, $4, $5, 'hold', 'tail', 'ยังไม่เปิดตู้') ON CONFLICT (product_id, branch_id, lot_no) DO NOTHING RETURNING lot_id`, [l.product_id, t.branch_id, l.lot_no, `${t.origin} · ตู้ ${t.container_no}`.slice(0, 200), t.tail_id])).rows[0]; if (!lot) fail(409, 'lot_exists', { name: l.name, lot_no: l.lot_no });
    await c.query('UPDATE market.tail_line SET lot_id = $2 WHERE tail_line_id = $1', [l.tail_line_id, lot.lot_id]); if (SW.pick(l)) await SW.setLot(c, lot.lot_id, SW.pick(l)); await M.move(c, lot.lot_id, { kind: 'tail_in', hand: l.declared, reason: 'ประกาศของในตู้ (ยังไม่นับจริง)', ref: t.tail_no, actor });
    /* eslint-enable no-await-in-loop */
  }
  if (problems.length) fail(409, 'tail_blocked', { problems });
}
async function publish(c, me, x, id) {
  const t = await tailOf(c, me, x, id); need(t, 'draft'); if (t.eta <= new Date()) bad('eta'); await stockUp(c, t, x.actor);
  await c.query(`UPDATE market.tail SET status = 'open', published_at = now(), updated_at = now() WHERE tail_id = $1`, [id]); await note(c, t, 'published', x.actor);
}
async function remove(c, me, x, id) { const t = await tailOf(c, me, x, id); need(t, 'draft'); await c.query(`UPDATE market.tail SET status = 'cancelled', cancel_reason = 'ลบร่าง', updated_at = now() WHERE tail_id = $1`, [id]); await note(c, t, 'draft_removed', x.actor); }

// ------------------------------------------------------------------ คำสั่งซื้อของตู้
const salesOf = async (c, t, where = 'true') => (await c.query(`SELECT * FROM market.sale s WHERE s.tail_id = $1 AND s.status IN ${OPEN_SALE} AND ${where} ORDER BY s.sale_id FOR UPDATE`, [t.tail_id])).rows;
/** ยกเลิกทันทีโดยไม่ต้องรออีกฝ่าย: ผู้ซื้อไม่รับวันหรือยอดใหม่ · ไม่ตอบตามเวลา · ผู้ขายยกเลิกตู้ */
async function drop(c, s, reason, actor) {
  if (s.status !== 'confirmed') { await S.closeEarly(c, s, 'cancelled', reason, actor); await S.bump(c, s, 'ask = NULL, ask_until = NULL'); return; }
  const all = await S.linesOf(c, s); if (all.some((l) => l.moving + l.accepted > 0)) fail(409, 'already_sent'); const rd = await S.roundOf(c, s); if (rd && rd.status === 'called') fail(409, 'in_round', { round_no: rd.round_no });
  await S.release(c, s, actor); await c.query('UPDATE market.sale_line SET dropped_qty = qty WHERE sale_id = $1', [s.sale_id]); await c.query('UPDATE market.sale_charge SET waived = true WHERE sale_id = $1', [s.sale_id]); await c.query('DELETE FROM market.ship_sale WHERE sale_id = $1 AND active', [s.sale_id]);
  await c.query(`UPDATE market.sale_change SET status = 'withdrawn', decided_by = 'system', decided_at = now() WHERE sale_id = $1 AND status IN ('open', 'escalated')`, [s.sale_id]);
  await S.bump(c, s, `status = 'cancelled', closed_reason = $2, ask = NULL, ask_until = NULL, pay_by = NULL`, [reason]); await S.say(c, s, 'cancelled', actor, { reason });
}
/** ผู้ซื้อตอบ: ok = ยืนยันวันใหม่หรือยอดหลังเปิดตู้ · ไม่ ok = ยกเลิกคำสั่งซื้อนี้ (s ล็อกแล้ว) */
async function answer(c, s, b, actor) {
  if (!s.tail_id || !s.ask) fail(409, 'nothing_to_answer'); const t = (await c.query('SELECT * FROM market.tail WHERE tail_id = $1', [s.tail_id])).rows[0];
  if (b.ok !== true) { await drop(c, s, s.ask === 'eta' ? 'ผู้ซื้อไม่รับเวลาถึงใหม่' : 'ผู้ซื้อไม่รับยอดหลังเปิดตู้', actor); await S.notify(c, s, 'seller', 'ผู้ซื้อยกเลิกคำสั่งซื้อจากตู้', `${s.sale_no} ของกลับเข้ายอดขายของตู้แล้ว`); return; }
  if (s.ask === 'eta') { await S.bump(c, s, 'ask = NULL, ask_until = NULL, eta_ok = $2', [t.eta]); await S.say(c, s, 'eta_ok', actor); await S.notify(c, s, 'seller', 'ผู้ซื้อยืนยันวันใหม่แล้ว', s.sale_no); return; }
  await S.bump(c, s, `ask = NULL, ask_until = NULL, count_ok_at = now(), pay_by = ${PAY_BY}`); await S.say(c, s, 'count_ok', actor); await S.notify(c, s, 'seller', 'ผู้ซื้อยืนยันยอดหลังเปิดตู้แล้ว', `${s.sale_no} — รอชำระเงินแล้วปล่อยของได้`);
}
const PAY_BY = `LEAST(now() + make_interval(hours => (SELECT pay_hours FROM market.setting WHERE id = 1)), (SELECT GREATEST(z.deadline_at, now() + interval '2 hours') FROM market.tail z WHERE z.tail_id = market.sale.tail_id))`;
/** ถามยอดกับผู้ซื้อที่ของพร้อมขายแล้ว (ล็อตที่ยังรอผลตรวจถามหลังตรวจผ่าน) */
async function askDue(c, t, { sale = null } = {}) {
  if (t.status !== 'selling') return 0;
  const rows = (await c.query(`UPDATE market.sale s SET ask = 'count', ask_until = now() + make_interval(hours => (SELECT tail_answer_hours FROM market.setting WHERE id = 1)), version = version + 1, updated_at = now()
     WHERE s.sale_id IN (SELECT z.sale_id FROM market.sale z WHERE z.tail_id = $1 AND z.status = 'confirmed' AND z.count_ok_at IS NULL AND z.ask IS DISTINCT FROM 'count' AND ($2::uuid IS NULL OR z.sale_id = $2)
        AND NOT EXISTS (SELECT 1 FROM market.sale_alloc a JOIN market.sale_line l USING (line_id) JOIN market.lot o ON o.lot_id = a.lot_id WHERE l.sale_id = z.sale_id AND a.qty > 0 AND o.status <> 'ok') ORDER BY z.sale_id FOR UPDATE) RETURNING s.*`, [t.tail_id, sale])).rows;
  for (const s of rows) { const less = (await c.query('SELECT 1 FROM market.sale_line WHERE sale_id = $1 AND dropped_qty > 0', [s.sale_id])).rowCount; await S.notify(c, s, 'buyer', 'เปิดตู้นับของแล้ว รอคุณยืนยันยอด', `${s.sale_no}${less ? ' ได้ของน้อยกว่าที่จอง' : ' ได้ของครบตามที่จอง'} — ยืนยันภายใน ${thai(s.ask_until)}`); } // eslint-disable-line no-await-in-loop
  return rows.length;
}
/** เปลี่ยนจำนวนที่ขายได้ของรายการหนึ่ง (ประกาศ → นับจริง → นับใหม่) · คืนรายการคำสั่งซื้อที่ถูกลด */
async function setBase(c, t, l, to, actor, reason) {
  const holds = (await c.query(`SELECT a.line_id, a.qty::float8 AS qty, s.sale_id, s.created_at, EXISTS (SELECT 1 FROM market.ship_sale g JOIN market.ship_load d USING (load_id) WHERE g.sale_id = s.sale_id AND g.active AND d.status = 'called') AS onboard FROM market.sale_alloc a JOIN market.sale_line n USING (line_id) JOIN market.sale s USING (sale_id) WHERE a.lot_id = $1 AND a.qty > 0 ORDER BY s.sale_id FOR UPDATE OF s`, [l.lot_id])).rows;
  const lot = (await c.query('SELECT on_hand::float8 AS h, reserved::float8 AS r FROM market.lot WHERE lot_id = $1 FOR UPDATE', [l.lot_id])).rows[0]; const diff = r3(to - base(l)); const after = r3(lot.h + diff); if (after < 0) fail(409, 'already_sent_more', { name: l.name, sent: r3(base(l) - lot.h) });
  let over = r3(lot.r - after); const cut = [];
  // จองก่อนได้ก่อน: ลดจากคำสั่งซื้อที่จองทีหลังสุด
  for (const h of holds.filter((z) => !z.onboard).sort((p, q) => q.created_at - p.created_at || (q.sale_id < p.sale_id ? -1 : 1))) {
    if (over <= 0) break; const k = Math.min(over, h.qty); over = r3(over - k);
    /* eslint-disable no-await-in-loop */
    await M.move(c, l.lot_id, { kind: 'unreserve', res: -k, ref: t.tail_no, reason: reason.slice(0, 200), actor }); await c.query('UPDATE market.sale_alloc SET qty = qty - $3 WHERE line_id = $1 AND lot_id = $2', [h.line_id, l.lot_id, k]); await c.query('UPDATE market.sale_line SET dropped_qty = dropped_qty + $2 WHERE line_id = $1', [h.line_id, k]); cut.push({ sale_id: h.sale_id, name: l.name, unit: l.unit, qty: k, got: r3(h.qty - k) });
    /* eslint-enable no-await-in-loop */
  }
  if (over > 0) fail(409, 'truck_called', { name: l.name }); if (diff) await M.move(c, l.lot_id, { kind: 'tail_count', hand: diff, reason: reason.slice(0, 200), ref: t.tail_no, actor });
  return cut;
}
/** หลังลดจำนวน: คำสั่งซื้อที่ไม่เหลือของปิดไป ที่เหลือต้องยืนยันยอดใหม่ */
async function tellCut(c, t, cut) {
  for (const id of [...new Set(cut.map((k) => k.sale_id))].sort()) {
    /* eslint-disable no-await-in-loop */
    const s = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1 FOR UPDATE', [id])).rows[0]; const mine = cut.filter((k) => k.sale_id === id); const what = mine.map((k) => `${k.name} ขาด ${k.qty} ${k.unit}`).join(', '); const all = await S.linesOf(c, s);
    await S.say(c, s, 'tail_short', 'system', { reason: what.slice(0, 300) });
    if (all.every((l) => l.left <= 0) && all.every((l) => l.moving + l.accepted === 0)) { if (s.status === 'confirmed') { await c.query('UPDATE market.sale_charge SET waived = true WHERE sale_id = $1', [id]); await c.query('DELETE FROM market.ship_sale WHERE sale_id = $1 AND active', [id]); await S.bump(c, s, `status = 'cancelled', closed_reason = 'ของในตู้ไม่พอ', ask = NULL, ask_until = NULL, pay_by = NULL`); await S.say(c, s, 'cancelled', 'system', { reason: 'ของในตู้ไม่พอ' }); } else { await S.closeEarly(c, s, 'cancelled', 'ของในตู้ไม่พอ', 'system'); } await S.notify(c, s, 'buyer', 'ของในตู้ไม่พอ คำสั่งซื้อถูกยกเลิก', `${s.sale_no} — ${what}`); continue; } // eslint-disable-line no-continue
    const gone = all.some((l) => l.moving + l.accepted > 0);
    if (t.status === 'selling' && !gone) await S.bump(c, s, 'count_ok_at = NULL, ask = NULL, ask_until = NULL'); else await S.bump(c, s); if (t.status !== 'selling' || gone) await S.notify(c, s, 'buyer', 'จำนวนของในตู้ลดลง', `${s.sale_no} — ${what}`); if (s.status === 'confirmed') await S.settle(c, s, 'system');
    /* eslint-enable no-await-in-loop */
  }
}

// ------------------------------------------------------------------ เวลาถึงและเช็กอิน
async function setEta(c, me, x, id, b) {
  const t = await tailOf(c, me, x, id); need(t, 'open'); const eta = moment(b.eta, 'eta'); const why = text(b.reason, 'reason', 3, 300); if (eta <= new Date()) bad('eta'); if (+eta === +t.eta) bad('eta', { reason: 'same' });
  const limit = (await S.setting(c)).tail_eta_hours * 3600e3; await c.query('UPDATE market.tail SET eta = $2, eta_changes = eta_changes + 1, alerted = array_remove(alerted, 1::smallint), updated_at = now() WHERE tail_id = $1', [id, eta]); if (t.open_at) await c.query('UPDATE market.tail SET open_at = open_at + ($2::timestamptz - $3::timestamptz) WHERE tail_id = $1', [id, eta, t.eta]); let asked = 0; // เวลาเปิดขายเลื่อนตามเท่ากัน
  for (const s of await salesOf(c, t)) {
    /* eslint-disable no-await-in-loop */
    const far = Math.abs(eta - s.eta_ok) >= limit; if (far) asked += 1; await S.bump(c, s, 'ask = $2', [far ? 'eta' : null]); await S.say(c, s, 'eta_changed', x.actor, { reason: `${thai(eta)} · ${why}`.slice(0, 300) });
    await S.notify(c, s, 'buyer', far ? 'ตู้เปลี่ยนวันถึง รอคุณยืนยัน' : 'ตู้เปลี่ยนเวลาถึง', `${s.sale_no} จาก ${thai(t.eta)} เป็น ${thai(eta)} — ${why}`);
    /* eslint-enable no-await-in-loop */
  }
  await note(c, t, 'eta', x.actor, { from: t.eta, to: eta, reason: why, asked }); return { asked };
}
async function addTemp(c, t, v, why, actor) { const ok = inRange(t, v); await c.query('INSERT INTO market.tail_temp (tail_id, temp_c, ok, note, actor) VALUES ($1, $2, $3, $4, $5)', [t.tail_id, v, ok, why, actor]); return ok; }
const readTemp = (t, b) => num(b.temp_c, 'temp_c', { min: -60, max: 80, dp: 1, required: cold(t) });
async function arrive(c, me, x, id, b) {
  const t = await tailOf(c, me, x, id); need(t, 'open'); await CT.closeAll(c, t, 'system'); const j = await jobRow(c, t.job_id); const parked = j && j.custody_id ? j : null; const temp = readTemp(t, b); const why = text(b.note, 'note', 0, 300);
  // งานรถที่ผูกไว้ต้องฝากที่ลานเสร็จก่อน เพื่อให้ผู้ครอบครองตู้ชัดเจน
  if (j && j.hub_id && !parked && !['delivered', 'completed'].includes(j.status)) fail(409, 'not_parked_yet', { job_no: j.job_no }); if (cold(t) && b.power_ok !== true) fail(409, 'power_not_ready');
  const at = parked ? parked.parked_at : new Date(); const until = parked && parked.sell_by_at ? parked.sell_by_at : new Date(+at + t.sell_hours * 3600e3); let place = t.place; if (parked) { const p = jobPlace(parked); place = { ...p, province_code: S.ISO[p.province] }; }
  await c.query(`UPDATE market.tail SET status = 'arrived', arrived_at = $2, deadline_at = $3, plug = $4, place = $5, updated_at = now() WHERE tail_id = $1`, [id, at, until, text(b.plug, 'plug', 0, 40) || (parked && parked.slot_code) || null, JSON.stringify(place)]); await note(c, t, 'arrived', x.actor, { until });
  if (temp !== null && await addTemp(c, t, temp, why, x.actor) === false) await stopSale(c, t, `อุณหภูมิ ${temp} °C ไม่อยู่ในช่วงที่กำหนด`, 'system');
  for (const s of await salesOf(c, t)) await S.notify(c, s, 'buyer', 'ตู้ถึงแล้ว', `${s.sale_no} ที่ ${place.name} — กำลังรอเปิดตู้นับของ แล้วจะให้ยืนยันยอด`); // eslint-disable-line no-await-in-loop
}

// ------------------------------------------------------------------ เปิดตู้และนับจริง
async function openUp(c, me, x, id, b, files) {
  const t = await tailOf(c, me, x, id); need(t, 'arrived'); const lines = await linesOf(c, id); const list = Array.isArray(b.lines) ? b.lines : []; const found = text(b.seal_found, 'seal_found', 0, 60); const temp = readTemp(t, b);
  const seal = t.seal_no ? key(found) === key(t.seal_no) : null; const why = text(b.note, 'note', seal === false ? 5 : 0, 500); if (!(Array.isArray(b.file_ids) && b.file_ids.length)) fail(400, 'photo_required'); let cut = []; const day = S.today();
  await c.query(`UPDATE market.tail SET status = 'selling', opened_at = now(), seal_found = $2, seal_ok = $3, open_note = $4, updated_at = now() WHERE tail_id = $1`, [id, found, seal, why]); t.status = 'selling';
  for (const [i, l] of lines.entries()) {
    /* eslint-disable no-await-in-loop */
    const v = list.find((z) => z && str(z.tail_line_id) === l.tail_line_id) || bad(`lines.${i + 1}.actual_qty`); const actual = num(v.actual_qty, `lines.${i + 1}.actual_qty`); const harm = num(v.damaged_qty ?? 0, `lines.${i + 1}.damaged_qty`); if (harm > actual) bad(`lines.${i + 1}.damaged_qty`); const exp = str(v.expires_on) || null; if (exp && (!M.isDate(exp) || exp < day)) bad(`lines.${i + 1}.expires_on`);
    const k = (await c.query(`SELECT COALESCE((SELECT s.track_expiry FROM market.category_schema s WHERE s.category_code = $1 AND s.status = 'published' ORDER BY s.revision DESC LIMIT 1), false) AS exp, EXISTS (SELECT 1 FROM market.qc_profile q WHERE q.category_code = $1 AND q.active AND q.before_sale) AS qc`, [l.category_code])).rows[0]; if (k.exp && !exp && actual > harm) bad(`lines.${i + 1}.expires_on`);
    cut = cut.concat(await setBase(c, t, l, r3(actual - harm), x.actor, `เปิดตู้นับได้ ${actual} เสียหาย ${harm}`)); await c.query('UPDATE market.tail_line SET actual_qty = $2, damaged_qty = $3, counted_at = now(), counted_by = $4 WHERE tail_line_id = $1', [l.tail_line_id, actual, harm, x.actor]);
    await c.query(`UPDATE market.lot SET expires_on = $2, status = CASE WHEN hold_by = 'tail' AND NOT $3 THEN 'ok' ELSE status END, hold_reason = CASE WHEN hold_by = 'tail' THEN CASE WHEN $3 THEN 'รอตรวจคุณภาพก่อนขาย' END ELSE hold_reason END, hold_by = CASE WHEN hold_by = 'tail' THEN CASE WHEN $3 THEN 'qc' END ELSE hold_by END, updated_at = now() WHERE lot_id = $1`, [l.lot_id, exp, k.qc]);
    /* eslint-enable no-await-in-loop */
  }
  await attach(c, t, 'open', b.file_ids, files); await tellCut(c, t, cut); await note(c, t, 'opened', x.actor, { seal_ok: seal, short: cut.length }); if (temp !== null && await addTemp(c, t, temp, 'ตอนเปิดตู้', x.actor) === false) await stopSale(c, t, `อุณหภูมิ ${temp} °C ไม่อยู่ในช่วงที่กำหนด`, 'system');
  if (seal === false) await tell(c, t, 'ซีลไม่ตรงกับที่แจ้งไว้', `แจ้งไว้ ${t.seal_no} พบ ${found || 'ไม่มีซีล'}`); await askDue(c, t);
}
/** นับใหม่ระหว่างขาย (พบของเสียเพิ่ม หรือนับผิด) */
async function recount(c, me, x, id, lineId, b, files) {
  const t = await tailOf(c, me, x, id); need(t, 'selling'); const l = (await linesOf(c, id)).find((z) => z.tail_line_id === str(lineId)) || fail(404, 'line_not_found'); const actual = num(b.actual_qty, 'actual_qty'); const harm = num(b.damaged_qty ?? 0, 'damaged_qty'); if (harm > actual) bad('damaged_qty'); const why = text(b.note, 'note', 3, 200);
  const cut = await setBase(c, t, l, r3(actual - harm), x.actor, `นับใหม่ ${actual} เสียหาย ${harm}: ${why}`); await c.query('UPDATE market.tail_line SET actual_qty = $2, damaged_qty = $3, counted_at = now(), counted_by = $4 WHERE tail_line_id = $1', [l.tail_line_id, actual, harm, x.actor]);
  await attach(c, t, 'recount', b.file_ids, files); await tellCut(c, t, cut); await touch(c, t); await note(c, t, 'recounted', x.actor, { product: l.name, actual, damaged: harm, reason: why }); await askDue(c, t);
}
async function attach(c, t, step, ids, owners) {
  const list = Array.isArray(ids) ? [...new Set(ids.map(str))].filter(Boolean) : []; if (!list.length) return; if (list.length > 10 || list.some((i) => !isUuid(i))) bad('file_ids');
  const ok = (await c.query('SELECT file_id FROM storage.file_object WHERE file_id = ANY($1::uuid[]) AND (owner_subject_type, owner_subject_id) IN (SELECT * FROM unnest($2::text[], $3::uuid[]))', [list, owners.map((o) => o.type), owners.map((o) => o.id)])).rowCount; if (ok !== list.length) bad('file_ids');
  await c.query('INSERT INTO market.tail_file (tail_id, file_id, step) SELECT $1, unnest($2::uuid[]), $3 ON CONFLICT DO NOTHING', [t.tail_id, list, step]);
}

// ------------------------------------------------------------------ อุณหภูมิ หยุดชั่วคราว ขยายเวลา
async function stopSale(c, t, reason, actor) {
  if ((await c.query('UPDATE market.tail SET paused_at = now(), paused_reason = $2, updated_at = now() WHERE tail_id = $1 AND paused_at IS NULL RETURNING tail_id', [t.tail_id, reason.slice(0, 300)])).rowCount) { await note(c, t, 'paused', actor, { reason }); await tell(c, t, 'หยุดขายหน้าตู้ชั่วคราว', `${reason} — ตรวจแล้วเปิดขายต่อได้ที่หน้าตู้`); }
}
async function reading(c, me, x, id, b) { const t = await tailOf(c, me, x, id); need(t, 'arrived', 'selling'); const v = num(b.temp_c, 'temp_c', { min: -60, max: 80, dp: 1 }); if (await addTemp(c, t, v, text(b.note, 'note', 0, 300), x.actor) === false) await stopSale(c, t, `อุณหภูมิ ${v} °C ไม่อยู่ในช่วงที่กำหนด`, 'system'); await touch(c, t); }
async function pause(c, me, x, id, b) { const t = await tailOf(c, me, x, id); need(t, ...LIVE); if (t.paused_at) fail(409, 'already_paused'); await stopSale(c, t, text(b.reason, 'reason', 3, 300), x.actor); }
/** ตู้ที่กำหนดช่วงอุณหภูมิ ต้องวัดใหม่ให้อยู่ในช่วงก่อนขายต่อ */
const mustBeCold = async (c, t, b, why, actor) => { if (!cold(t) || !['arrived', 'selling'].includes(t.status)) return; const v = readTemp(t, b); if (!inRange(t, v)) fail(409, 'temp_out_of_range', { min: Number(t.temp_min_c), max: Number(t.temp_max_c) }); await addTemp(c, t, v, why, actor); };
async function resume(c, me, x, id, b) {
  const t = await tailOf(c, me, x, id); if (!t.paused_at) fail(409, 'not_paused'); const why = text(b.note, 'note', 3, 300); await mustBeCold(c, t, b, why, x.actor);
  await c.query('UPDATE market.tail SET paused_at = NULL, paused_reason = NULL, updated_at = now() WHERE tail_id = $1', [id]); await note(c, t, 'resumed', x.actor, { reason: why });
}
async function extend(c, me, x, id, b) {
  const t = await tailOf(c, me, x, id); need(t, 'arrived', 'selling'); if (t.extends >= 3) fail(409, 'extend_limit', { max: 3 }); const h = num(b.hours, 'hours', { min: 1, max: 48, dp: 0 }); const why = text(b.reason, 'reason', 3, 300); await mustBeCold(c, t, b, why, x.actor);
  const until = new Date(Math.max(+t.deadline_at, Date.now()) + h * 3600e3); const j = await jobRow(c, t.job_id);
  if (j && j.custody_id) {
    // ช่องจอดที่ลานต้องว่างต่อด้วย · เตือนกรอบจอดขายของลานตามเวลาใหม่
    if (j.slot_id) { const upto = (await c.query(`SELECT upper(period) AS u, lower(period) AS f FROM logistics.resource_booking WHERE source_kind = 'transport_job' AND source_id = $1 AND resource_type = 'slot' AND status = 'active'`, [t.job_id])).rows[0]; if (upto && upto.u < until) { await c.query('SAVEPOINT slot'); try { await c.query('SELECT logistics.book_slot($1, $2, $3, $4)', [t.job_id, j.slot_id, upto.f, until]); } catch (e) { if (e.code !== '23P01') throw e; await c.query('ROLLBACK TO SAVEPOINT slot'); fail(409, 'slot_taken', { slot: j.slot_code }); } } }
    await c.query('UPDATE logistics.custody SET sell_by_at = $2 WHERE job_id = $1 AND sell_by_at IS NOT NULL AND end_at IS NULL', [t.job_id, until]); await c.query('UPDATE logistics.return_task SET alerted = ARRAY(SELECT a FROM unnest(alerted) a WHERE a < 1000) WHERE job_id = $1 AND closed_at IS NULL', [t.job_id]);
  }
  await c.query('UPDATE market.tail SET deadline_at = $2, extends = extends + 1, alerted = array_remove(alerted, 999::smallint), updated_at = now() WHERE tail_id = $1', [id, until]); await note(c, t, 'extended', x.actor, { hours: h, reason: why, until });
}

// ------------------------------------------------------------------ ปิดรอบ คืนตู้ ยกเลิก
const pending = async (c, id) => (await c.query(`SELECT count(DISTINCT s.sale_id)::int AS n FROM market.sale s JOIN market.sale_line l USING (sale_id) WHERE s.tail_id = $1 AND s.status IN ${OPEN_SALE} AND l.qty > l.moving_qty + l.accepted_qty + l.dropped_qty`, [id])).rows[0].n;
async function close(c, me, x, id, b) {
  const t = await tailOf(c, me, x, id); need(t, 'selling'); const n = await pending(c, id); if (n) fail(409, 'orders_open', { count: n }); const list = Array.isArray(b.lines) ? b.lines : [];
  for (const [i, l] of (await linesOf(c, id)).entries()) {
    /* eslint-disable no-await-in-loop */
    const lot = (await c.query('SELECT on_hand::float8 AS h, reserved::float8 AS r FROM market.lot WHERE lot_id = $1 FOR UPDATE', [l.lot_id])).rows[0]; if (lot.r > 0) fail(409, 'orders_open', { count: 1 }); const v = list.find((z) => z && str(z.tail_line_id) === l.tail_line_id) || {}; const to = str(v.to) || null; let why = null;
    if (lot.h > 0) { if (!['stock', 'waste'].includes(to)) fail(409, 'left_undecided', { name: l.name, left: lot.h, field: `lines.${i + 1}.to` }); why = text(v.note, `lines.${i + 1}.note`, to === 'waste' ? 3 : 0, 300); if (to === 'waste') await M.move(c, l.lot_id, { kind: 'damage', hand: -lot.h, reason: `ปิดรอบขายหน้าตู้: ${why}`.slice(0, 300), ref: t.tail_no, actor: x.actor }); }
    await c.query('UPDATE market.tail_line SET left_qty = $2, left_to = $3, left_note = $4 WHERE tail_line_id = $1', [l.tail_line_id, lot.h, lot.h > 0 ? to : null, why]); await c.query('UPDATE market.lot SET tail_id = NULL, updated_at = now() WHERE lot_id = $1', [l.lot_id]);
    /* eslint-enable no-await-in-loop */
  }
  await c.query(`UPDATE market.tail SET status = 'closed', closed_at = now(), paused_at = NULL, paused_reason = NULL, updated_at = now() WHERE tail_id = $1`, [id]); await note(c, t, 'closed', x.actor);
  const u = t.job_id ? (await c.query('SELECT * FROM logistics.custody WHERE job_id = $1 AND hub_id IS NOT NULL AND end_at IS NULL AND loaded LIMIT 1 FOR UPDATE', [t.job_id])).rows[0] : null; if (u) await require('./rig').emptied(c, u, x.actor); // eslint-disable-line global-require
}
/** คืนตู้ที่จัดรถนอกระบบ (ตู้ที่ผูกงานรถ ปิดภาระคืนในระบบขนส่ง) */
async function returned(c, me, x, id, b, files) {
  const t = await tailOf(c, me, x, id); need(t, 'closed'); if (!t.return_needed || t.returned_at) fail(409, 'return_closed'); if (t.job_id) { const j = await jobRow(c, t.job_id); if (j && j.task_id) fail(409, 'return_in_transport', { task_no: j.task_no }); }
  const no = text(b.receipt_no, 'receipt_no', 2, 80); if (!(Array.isArray(b.file_ids) && b.file_ids.length)) fail(400, 'photo_required'); await attach(c, t, 'return', b.file_ids, files); await c.query('UPDATE market.tail SET returned_at = now(), return_receipt = $2, updated_at = now() WHERE tail_id = $1', [id, no]); await note(c, t, 'returned', x.actor, { reason: no });
}
async function cancel(c, me, x, id, b) {
  const t = await tailOf(c, me, x, id); need(t, 'open', 'arrived'); const why = text(b.reason, 'reason', 5, 300); await CT.cancelAll(c, id);
  for (const s of await salesOf(c, t)) { await drop(c, s, `ผู้ขายยกเลิกตู้: ${why}`.slice(0, 300), x.actor); await S.notify(c, s, 'buyer', 'ผู้ขายยกเลิกตู้นี้', `${s.sale_no} ถูกยกเลิก — ${why}`); } // eslint-disable-line no-await-in-loop
  for (const l of await linesOf(c, id)) { const h = (await c.query('SELECT on_hand::float8 AS h FROM market.lot WHERE lot_id = $1 FOR UPDATE', [l.lot_id])).rows[0].h; if (h > 0) await M.move(c, l.lot_id, { kind: 'adjust', hand: -h, reason: 'ยกเลิกตู้', ref: t.tail_no, actor: x.actor }); await c.query('UPDATE market.lot SET tail_id = NULL WHERE lot_id = $1', [l.lot_id]); } // eslint-disable-line no-await-in-loop
  await c.query(`UPDATE market.tail SET status = 'cancelled', cancel_reason = $2, updated_at = now() WHERE tail_id = $1`, [id, why]); await note(c, t, 'cancelled', x.actor, { reason: why });
}

// ------------------------------------------------------------------ ฝั่งสั่งซื้อ
/** ราคาหน้าตู้ตอนนี้: ราคาเร่งระบายที่ยังไม่หมดเวลา หรือราคาปกติ (alias n = tail_line) */
const PRICE = `COALESCE(CASE WHEN (to_jsonb(n)->>'flash_until')::timestamptz > now() THEN (to_jsonb(n)->>'flash_price')::numeric END, n.unit_price)`;
const why = (t) => (!LIVE.includes(t.status) ? 'closed' : t.paused_at ? 'paused' : t.deadline_at && t.deadline_at <= new Date() ? 'time_up' : null);
/** ตู้ที่ยังรับคำสั่งซื้อ + รายการพร้อมราคาและจำนวนที่เหลือ */
async function forSale(c, id, { lock = false } = {}) {
  const t = isUuid(id) ? (await c.query(`SELECT * FROM market.tail WHERE tail_id = $1 AND status <> 'draft' ${lock ? 'FOR SHARE' : ''}`, [id])).rows[0] : null; if (!t) fail(404, 'tail_not_found'); const w = why(t); if (w) fail(409, 'tail_not_selling', { reason: w });
  const lines = new Map((await c.query(`SELECT n.product_id, ${PRICE}::float8 AS price, n.unit_price::float8 AS list, (CASE WHEN n.actual_qty IS NULL THEN n.declared_qty ELSE n.actual_qty - n.damaged_qty END)::float8 AS base, n.min_qty::float8 AS min_qty, CASE WHEN o.status = 'ok' OR o.hold_by = 'tail' THEN (o.on_hand - o.reserved)::float8 ELSE 0 END AS available FROM market.tail_line n JOIN market.lot o USING (lot_id) WHERE n.tail_id = $1`, [id])).rows.map((l) => [l.product_id, l])); return { ...t, lines };
}
/** เงื่อนไขก่อนปล่อยของจากตู้ */
async function gate(c, s) {
  if (!s.count_ok_at || s.ask) fail(409, 'tail_not_counted', { sale_no: s.sale_no }); const t = (await c.query('SELECT paused_at, paused_reason FROM market.tail WHERE tail_id = $1', [s.tail_id])).rows[0]; if (t.paused_at) fail(409, 'tail_paused', { reason: t.paused_reason });
}
const PUB = `t.tail_id, t.tail_no, t.title, t.origin, t.container_no, t.status, t.eta, to_jsonb(t)->>'open_at' AS open_at, COALESCE((to_jsonb(t)->>'nego')::boolean, false) AS nego, t.arrived_at, t.opened_at, t.deadline_at, t.sell_hours, t.paused_at IS NOT NULL AS paused, t.temp_min_c::float8 AS temp_min_c, t.temp_max_c::float8 AS temp_max_c, t.place, t.branch_id, t.note, o.org_name AS seller, t.org_id, (to_jsonb(t)->>'whole_off')::float8 AS whole_off, (to_jsonb(t)->>'lot_off')::float8 AS lot_off`;
const LINE_PUB = `SELECT n.product_id, p.name, p.unit, p.photo_url, p.category_code, k.name_th AS category_name, n.lot_no, ${PRICE}::float8 AS unit_price, n.unit_price::float8 AS list_price, to_jsonb(n)->>'flash_until' AS flash_until, p.weight_kg::float8 AS weight_kg, ${SW.SQL('n')}, n.min_qty::float8 AS min_qty, n.declared_qty::float8 AS declared, n.actual_qty::float8 AS actual, n.damaged_qty::float8 AS damaged, CASE WHEN o.status = 'ok' OR o.hold_by = 'tail' THEN GREATEST(o.on_hand - o.reserved, 0)::float8 ELSE 0 END AS available, o.status = 'hold' AND o.hold_by <> 'tail' AS checking, to_char(o.expires_on, 'YYYY-MM-DD') AS expires_on, p.spec, f.fields, q.result AS qc, q.created_at AS qc_at
   FROM market.tail_line n JOIN market.product p USING (product_id) JOIN market.category k USING (category_code) JOIN market.category_schema f ON f.schema_id = p.schema_id JOIN market.lot o ON o.lot_id = n.lot_id LEFT JOIN LATERAL (SELECT r.result, r.created_at FROM market.qc_result r WHERE r.lot_id = n.lot_id ORDER BY r.created_at DESC LIMIT 1) q ON true WHERE n.tail_id = $1 AND p.status = 'active' AND market.is_open(p.category_code, $2) ORDER BY p.name`;
const SELL = `t.status IN ('open', 'arrived', 'selling') AND (t.deadline_at IS NULL OR t.deadline_at > now()) AND EXISTS (SELECT 1 FROM identity.organization_role r WHERE r.org_id = t.org_id AND r.role_type = 'InputSupplier' AND r.status = 'Verified') AND EXISTS (SELECT 1 FROM market.tail_line n JOIN market.product p USING (product_id) WHERE n.tail_id = t.tail_id AND p.status = 'active' AND market.is_open(p.category_code, t.branch_id))`;
async function shelf(c, { province = null } = {}) {
  return (await c.query(`SELECT ${PUB}, (SELECT json_agg(json_build_object('name', p.name, 'unit', p.unit, 'price', ${PRICE}::float8, 'net_kg', to_jsonb(n)->'net_kg', 'grown_country', to_jsonb(n)->'grown_country', 'grown_city', to_jsonb(n)->'grown_city', 'grade', to_jsonb(n)->'grade', 'size_no', to_jsonb(n)->'size_no', 'left', CASE WHEN l.status = 'ok' OR l.hold_by = 'tail' THEN GREATEST(l.on_hand - l.reserved, 0) ELSE 0 END, 'total', CASE WHEN n.actual_qty IS NULL THEN n.declared_qty ELSE n.actual_qty - n.damaged_qty END, 'photo_url', p.photo_url) ORDER BY p.name) FROM market.tail_line n JOIN market.product p USING (product_id) JOIN market.lot l ON l.lot_id = n.lot_id WHERE n.tail_id = t.tail_id AND p.status = 'active' AND market.is_open(p.category_code, t.branch_id)) AS items
     FROM market.tail t JOIN identity.organization o USING (org_id) WHERE ${SELL} AND ($1::text IS NULL OR t.place->>'province_code' = $1) ORDER BY (t.status = 'selling') DESC, COALESCE(t.deadline_at, t.eta) LIMIT 100`, [province])).rows.map(({ org_id: _o, note: _n, ...t }) => ({ ...t, place: { name: t.place.name, province: t.place.province }, items: (t.items || []).slice(0, 12) }));
}
async function pub(c, me, id) {
  const t = isUuid(id) ? (await c.query(`SELECT ${PUB} FROM market.tail t JOIN identity.organization o USING (org_id) WHERE t.tail_id = $1 AND ${SELL}`, [id])).rows[0] : null; if (!t) fail(404, 'tail_not_found');
  const graded = new Map((await require('./marketLanding').grades(c, id)).map((g) => [g.product_id, g.grades])); // eslint-disable-line global-require
  const lines = (await c.query(LINE_PUB, [id, t.branch_id])).rows.map(({ spec, fields, ...l }) => ({ ...l, grades: graded.get(l.product_id) || null, spec: fields.filter((f) => !SW.hides(l)(f.key) && spec[f.key] !== undefined && spec[f.key] !== null && spec[f.key] !== '').map((f) => ({ label: f.label, unit: f.unit || null, value: spec[f.key] })) }));
  const shots = await SW.list(c, lines.map((l) => l.product_id), 6); lines.forEach((l) => { l.media = shots.get(l.product_id); });
  const files = (await c.query(`SELECT f.file_id, o.content_type FROM market.tail_file f JOIN storage.file_object o USING (file_id) WHERE f.tail_id = $1 AND f.step IN ('open', 'recount') ORDER BY f.created_at LIMIT 20`, [id])).rows; const temp = (await c.query('SELECT temp_c::float8 AS temp_c, ok, created_at FROM market.tail_temp WHERE tail_id = $1 ORDER BY temp_id DESC LIMIT 1', [id])).rows[0] || null;
  const { org_id: org, ...out } = t; return { ...out, own: me.type === 'organization' && me.id === org, groups: await CT.forTail(c, id, me), service_provinces: (await c.query('SELECT service_provinces AS p FROM market.branch WHERE branch_id = $1', [t.branch_id])).rows[0].p.map((p) => TH_PROVINCE_NAME[p]), lines, files, temp, answer_hours: (await S.setting(c)).tail_answer_hours };
}
const fileOf = async (c, id, file, steps) => (isUuid(id) && isUuid(file) ? (await c.query('SELECT o.original_filename, o.content_type, o.storage_path FROM market.tail_file f JOIN storage.file_object o USING (file_id) WHERE f.tail_id = $1 AND f.file_id = $2 AND f.step = ANY($3::text[])', [id, file, steps])).rows[0] : null) || fail(404, 'file_not_found');

// ------------------------------------------------------------------ มุมมองผู้ขายและทีมงาน
const SUMS = `(SELECT count(*)::int FROM market.sale s WHERE s.tail_id = t.tail_id AND s.status IN ('placed', 'priced', 'confirmed', 'completed')) AS orders, (SELECT count(*)::int FROM market.sale s WHERE s.tail_id = t.tail_id AND s.ask IS NOT NULL AND s.status IN ${OPEN_SALE}) AS asking,
   (SELECT json_agg(json_build_object('name', p.name, 'unit', p.unit, 'total', CASE WHEN n.actual_qty IS NULL THEN n.declared_qty ELSE n.actual_qty - n.damaged_qty END, 'left', CASE WHEN t.status = 'closed' THEN n.left_qty ELSE l.on_hand - l.reserved END) ORDER BY p.name) FROM market.tail_line n JOIN market.product p USING (product_id) LEFT JOIN market.lot l ON l.lot_id = n.lot_id WHERE n.tail_id = t.tail_id) AS items`;
const flags = (t) => ({ time_up: ['arrived', 'selling'].includes(t.status) && t.deadline_at <= new Date(), late: t.status === 'open' && t.eta < new Date(), return_open: t.status === 'closed' && t.return_needed && !t.returned_at && !['returned', 'transferred'].includes(t.return_state) });
const LIST = `SELECT t.*, b.name AS branch_name, o.org_name AS seller, ${SUMS}, (SELECT k.state FROM logistics.return_task k WHERE k.job_id = t.job_id ORDER BY k.created_at DESC LIMIT 1) AS return_state FROM market.tail t JOIN market.branch b USING (branch_id) JOIN identity.organization o ON o.org_id = t.org_id`;
const card = (t) => ({ tail_id: t.tail_id, tail_no: t.tail_no, title: t.title, container_no: t.container_no, seller: t.seller, branch_name: t.branch_name, status: t.status, eta: t.eta, open_at: t.open_at || null, deadline_at: t.deadline_at, paused: Boolean(t.paused_at), paused_reason: t.paused_reason, place: { name: t.place.name, province: t.place.province }, orders: t.orders, asking: t.asking, items: t.items || [], ...flags(t) });
const NOW = `(t.status IN ('draft', 'open', 'arrived', 'selling') OR (t.status = 'closed' AND t.return_needed AND t.returned_at IS NULL AND NOT EXISTS (SELECT 1 FROM logistics.return_task k WHERE k.job_id = t.job_id AND k.closed_at IS NOT NULL)))`;
const ORDER = `ORDER BY array_position(ARRAY['selling', 'arrived', 'open', 'draft', 'closed', 'cancelled'], t.status), COALESCE(t.deadline_at, t.eta)`;
const list = async (c, me, x, state) => (await c.query(`${LIST} WHERE t.org_id = $1 AND ($2::uuid[] IS NULL OR t.branch_id = ANY($2::uuid[])) AND ${state === 'done' ? `NOT ${NOW}` : NOW} ${state === 'done' ? 'ORDER BY t.updated_at DESC' : ORDER} LIMIT 100`, [me, x.branches])).rows.map(card);
const listAll = async (c, state) => (await c.query(`${LIST} WHERE t.status <> 'draft' AND ${state === 'done' ? `NOT ${NOW}` : NOW} ${state === 'done' ? 'ORDER BY t.updated_at DESC' : ORDER} LIMIT 200`)).rows.map(card);
const num1 = (v) => (v === null || v === undefined ? null : Number(v));
async function view(c, t) {
  const lines = (await c.query(`SELECT n.tail_line_id, n.product_id, n.lot_id, n.lot_no, p.name, p.sku, p.unit, p.weight_kg::float8 AS weight_kg, ${SW.SQL('n')}, n.declared_qty::float8 AS declared, n.unit_price::float8 AS unit_price, (to_jsonb(n)->>'flash_price')::float8 AS flash_price, to_jsonb(n)->>'flash_until' AS flash_until, n.min_qty::float8 AS min_qty, n.actual_qty::float8 AS actual, n.damaged_qty::float8 AS damaged, n.counted_at, n.left_qty::float8 AS left_qty, n.left_to, n.left_note, l.on_hand::float8 AS on_hand, l.reserved::float8 AS reserved, l.status AS lot_status, l.hold_by, l.hold_reason, to_char(l.expires_on, 'YYYY-MM-DD') AS expires_on,
      COALESCE((SELECT s.track_expiry FROM market.category_schema s WHERE s.category_code = p.category_code AND s.status = 'published' ORDER BY s.revision DESC LIMIT 1), false) AS track_expiry, (SELECT COALESCE(sum(d.qty_sent - COALESCE(d.qty_restocked, 0) - d.qty_back), 0)::float8 FROM market.delivery_line d WHERE d.lot_id = n.lot_id) AS sent
     FROM market.tail_line n JOIN market.product p USING (product_id) LEFT JOIN market.lot l ON l.lot_id = n.lot_id WHERE n.tail_id = $1 ORDER BY p.name`, [t.tail_id])).rows;
  const sales = (await c.query(`SELECT ${S.LIST_COLS}, s.ask_until, s.count_ok_at FROM ${S.LIST_FROM} WHERE s.tail_id = $1 ORDER BY s.created_at LIMIT 500`, [t.tail_id])).rows.map((s) => ({ ...s, province: TH_PROVINCE_NAME[s.province_code] }));
  const temps = (await c.query(`SELECT temp_c::float8 AS temp_c, ok, note, created_at FROM market.tail_temp WHERE tail_id = $1 ORDER BY temp_id DESC LIMIT 60`, [t.tail_id])).rows; const files = (await c.query('SELECT f.file_id, f.step, o.original_filename AS name, o.content_type FROM market.tail_file f JOIN storage.file_object o USING (file_id) WHERE f.tail_id = $1 ORDER BY f.created_at', [t.tail_id])).rows;
  const log = (await c.query(`SELECT l.action, l.detail, l.created_at, COALESCE(m.full_name, CASE WHEN l.actor LIKE 'org:%' THEN 'เจ้าของร้าน' WHEN l.actor LIKE 'dock:%' THEN 'ทีมลงสินค้า' ELSE 'ระบบ' END) AS by FROM market.log l LEFT JOIN identity.organization_member m ON l.actor = 'staff:' || m.member_id::text WHERE l.subject = 'tail' AND l.subject_id = $1 ORDER BY l.log_id DESC LIMIT 100`, [t.tail_id])).rows;
  const j = await jobRow(c, t.job_id); const b = (await c.query('SELECT name FROM market.branch WHERE branch_id = $1', [t.branch_id])).rows[0]; const f = flags({ ...t, return_state: j && j.return_state }); const st = t.status; const live = ['arrived', 'selling'].includes(st);
  return { ...t, org_id: undefined, created_by: undefined, temp_min_c: t.temp_min_c === null ? null : Number(t.temp_min_c), temp_max_c: t.temp_max_c === null ? null : Number(t.temp_max_c), return_due: t.return_due ? bkk(t.return_due).slice(0, 10) : null, branch_name: b.name, ...f, whole_off: num1(t.whole_off), lot_off: num1(t.lot_off), groups: await CT.forTail(c, t.tail_id), short_notice: st === 'open' && t.published_at && t.eta - t.published_at < 72 * 3600e3, lines, sales, temps, files, log, pending: ['open', 'arrived', 'selling'].includes(st) ? await pending(c, t.tail_id) : 0,
    job: j && { job_no: j.job_no, status: j.status, eta_at: j.eta_at, plate: j.plate, driver_phone: j.driver_phone, hub: j.hub_name, parked_at: j.parked_at, slot: j.slot_code, power_ok: j.has_power ? Boolean(j.power_ok_at) : null, return_no: j.task_no, return_state: j.return_state, return_due: j.return_due, return_depot: j.return_depot },
    can: { offers: ['draft', ...LIVE].includes(st), group: st === 'open', flash: st === 'selling' && !t.paused_at, site: ['draft', 'open'].includes(st), edit: ['draft', 'open'].includes(st), publish: st === 'draft', remove: st === 'draft', eta: st === 'open', arrive: st === 'open', open: st === 'arrived', recount: st === 'selling', temp: live, pause: LIVE.includes(st) && !t.paused_at, resume: Boolean(t.paused_at), extend: live && t.extends < 3, close: st === 'selling', cancel: ['open', 'arrived'].includes(st), returned: f.return_open && !(j && j.task_id) } };
}

// ------------------------------------------------------------------ งานเบื้องหลัง
/** รหัสที่เตือนแล้ว: 1 = เลยเวลาถึงแล้วยังไม่เช็กอิน · 24/36/44 = ชั่วโมงหลังเช็กอิน (เฉพาะที่ก่อนครบเวลา) · 999 = ครบเวลาขาย */
const HOURS = [44, 36, 24];
function due(t, now = Date.now()) {
  const has = (k) => t.alerted.includes(k); if (t.status === 'open') return now - t.eta > 2 * 3600e3 && !has(1) ? 1 : null; if (+t.deadline_at <= now) return has(999) ? null : 999;
  const h = HOURS.find((k) => now - t.arrived_at >= k * 3600e3 && +t.arrived_at + k * 3600e3 < +t.deadline_at); return h && !has(h) ? h : null;
}
async function tick(c) {
  if (!(await c.query('SELECT to_regclass($1) IS NOT NULL AS ok', ['market.tail'])).rows[0].ok) return 0; let n = 0;
  /* eslint-disable no-await-in-loop */
  for (const { tail_id: id } of (await c.query(`SELECT tail_id FROM market.tail WHERE status IN ('open', 'arrived', 'selling') ORDER BY tail_id`)).rows) n += await txn(c, async () => {
    const t = (await c.query(`SELECT * FROM market.tail WHERE tail_id = $1 AND status IN ('open', 'arrived', 'selling') FOR UPDATE SKIP LOCKED`, [id])).rows[0]; if (!t) return 0; let k = await CT.tick(c, id) + await askDue(c, t); const a = due(t);
    if (a) {
      await c.query('UPDATE market.tail SET alerted = array_append(alerted, $2::smallint) WHERE tail_id = $1', [id, a]); k += 1; const left = (await c.query(`SELECT string_agg(p.name || ' ' || trim_scale(l.on_hand - l.reserved) || ' ' || p.unit, ', ' ORDER BY p.name) AS s FROM market.lot l JOIN market.product p USING (product_id) WHERE l.tail_id = $1 AND l.on_hand > l.reserved`, [id])).rows[0].s || 'ไม่มี';
      if (a === 1) await tell(c, t, 'เลยเวลาที่ตู้ควรถึงแล้ว', 'เช็กอินตู้ หรือแจ้งเวลาถึงใหม่ให้ผู้จอง'); else if (a === 999) await tell(c, t, 'ครบเวลาขายหน้าตู้ ปิดรับคำสั่งซื้อใหม่แล้ว', `ยังไม่มีผู้ซื้อ: ${left} — ขยายเวลา หรือย้ายของแล้วปิดรอบ`); else await tell(c, t, `ขายหน้าตู้มาแล้ว ${a} ชั่วโมง`, `ปิดรับ ${thai(t.deadline_at)} · ยังไม่มีผู้ซื้อ: ${left}`);
    }
    if (t.job_id && cold(t) && !t.paused_at && t.status !== 'open') { const j = await jobRow(c, t.job_id); if (j && j.slot_id && !(j.has_power && j.power_ok_at)) { await stopSale(c, t, `ลานแจ้งว่าไฟช่อง ${j.slot_code} ใช้ไม่ได้`, 'system'); k += 1; } }
    return k;
  });
  // ไม่ยืนยันยอดตามเวลาและยังไม่ได้จ่ายเงิน: ปล่อยของให้ผู้ซื้อรายอื่น
  for (const { sale_id: id } of (await c.query(`SELECT s.sale_id FROM market.sale s JOIN market.v_sale_money m USING (sale_id) WHERE s.ask = 'count' AND s.ask_until <= now() AND s.status = 'confirmed' AND m.paid <= 0 AND m.pending = 0 ORDER BY s.sale_id LIMIT 200`)).rows) n += await txn(c, async () => {
    const s = (await c.query(`SELECT * FROM market.sale WHERE sale_id = $1 AND ask = 'count' AND ask_until <= now() AND status = 'confirmed' FOR UPDATE SKIP LOCKED`, [id])).rows[0]; if (!s) return 0; await c.query('SAVEPOINT late');
    try { await drop(c, s, 'ไม่ยืนยันยอดหลังเปิดตู้ภายในเวลา', 'system'); } catch (e) { if (!e || !e.status) throw e; await c.query('ROLLBACK TO SAVEPOINT late'); await c.query('UPDATE market.sale SET ask_until = NULL WHERE sale_id = $1', [id]); return 0; }
    for (const side of ['buyer', 'seller']) await S.notify(c, s, side, 'คำสั่งซื้อจากตู้หมดเวลายืนยัน', `${s.sale_no} ยกเลิกแล้ว ของกลับเข้ายอดขายของตู้`); return 1;
  });
  /* eslint-enable no-await-in-loop */
  return n;
}
let started = false;
function start() {
  if (started || process.env.NODE_ENV === 'test') return; started = true; const { withSessionContext } = require('../db/pool'); // eslint-disable-line global-require
  require('./jobs').schedule('market-tails', 60e3, () => withSessionContext('platform', null, tick), { firstDelayMs: 55e3 }); // eslint-disable-line global-require
}
module.exports = { PRICE, drop, note, tell, salesOf, SELL, tailOf, jobs, create, edit, publish, remove, setEta, arrive, openUp, recount, reading, pause, resume, extend, close, returned, cancel, answer, askDue, PAY_BY, forSale, gate, shelf, pub, fileOf, list, listAll, view, due, tick, start };
