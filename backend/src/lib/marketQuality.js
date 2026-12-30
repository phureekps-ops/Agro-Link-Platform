/**
 * คุณภาพ ย้อนกลับ และเรียกคืนสินค้าของตลาดหลายหมวด ช่วง 3 (grant_market_fresh_mk3.sql)
 *   check()    บันทึกผลตรวจตามเกณฑ์รุ่นที่ใช้อยู่ · ข้อสำคัญไม่ผ่าน = fail, ข้ออื่นไม่ผ่าน = hold → กักล็อตทันที · ผ่าน = ปล่อยเฉพาะล็อตที่กักเพราะผลตรวจ
 *   approve()  ทีมงานอนุมัติแบบมีเงื่อนไข (ร้านปล่อยล็อตที่ตรวจไม่ผ่านเองไม่ได้)
 *   process()  แบ่งบรรจุ/แปรรูป ล็อตต้นทาง → ล็อตใหม่ · trace() ย้อนไปต้นทางและตามไปถึงผู้ซื้อ
 *   openRecall / touch / ack / follow / close   เรียกคืนทั้งสายล็อต กักของที่เหลือ แจ้งผู้ซื้อทุกราย ปิดโดยทีมงาน
 */
const M = require('./marketCore');
const WN = require('./workNotify');

const { fail, bad, str, num, text, isUuid } = M;
const POINTS = { receive: 'รับเข้า', pack: 'ตอนแพ็ก', load: 'ก่อนขึ้นรถ', return: 'รับของคืน', recheck: 'ตรวจซ้ำ' };
const TYPES = ['yesno', 'number', 'temp'];

// ------------------------------------------------------------------ เกณฑ์ตรวจ
const profileOf = async (c, category) => (await c.query('SELECT * FROM market.qc_profile WHERE category_code = $1 AND active', [category])).rows[0] || null;
function readChecks(v) {
  if (!Array.isArray(v) || !v.length || v.length > 30) bad('checks'); const seen = new Set();
  return v.map((x, i) => {
    const f = `checks.${i + 1}`; const key = str(x && x.key).toLowerCase(); if (!/^[a-z][a-z0-9_]{0,39}$/.test(key) || seen.has(key)) bad(`${f}.key`); seen.add(key); const type = str(x.type); if (!TYPES.includes(type)) bad(`${f}.type`);
    const n = (k) => (type === 'number' ? num(x[k], `${f}.${k}`, { min: -1e9, max: 1e9, required: false }) : null); const min = n('min'); const max = n('max'); if (min !== null && max !== null && max < min) bad(`${f}.max`);
    return { key, label: text(x.label, `${f}.label`, 2, 120), type, unit: type === 'temp' ? '°C' : text(x.unit, `${f}.unit`, 0, 20), min, max, required: x.required !== false, critical: x.critical === true };
  });
}
async function saveProfile(c, category, b, by) {
  const k = (await c.query('SELECT category_code FROM market.category WHERE category_code = $1 FOR UPDATE', [str(category)])).rows[0]; if (!k) fail(404, 'category_not_found'); const checks = readChecks(b.checks);
  await c.query('UPDATE market.qc_profile SET active = false WHERE category_code = $1 AND active', [k.category_code]);
  await c.query('INSERT INTO market.qc_profile (category_code, revision, checks, before_sale, note, created_by) SELECT $1, COALESCE(max(revision), 0) + 1, $2, $3, $4, $5 FROM market.qc_profile WHERE category_code = $1', [k.category_code, JSON.stringify(checks), b.before_sale === true, text(b.note, 'note', 0, 300), by]);
  await M.log(c, { subject: 'category', id: k.category_code, action: 'qc_profile', detail: { before_sale: b.before_sale === true, checks: checks.length }, actor: by });
}
/** เทียบค่าที่วัดกับเกณฑ์ → { measured, failed: [ชื่อข้อ], result } */
function judge(checks, values, product) {
  const v = values && typeof values === 'object' ? values : {}; const measured = {}; const failed = []; let result = 'pass';
  for (const k of checks) {
    const raw = v[k.key]; const empty = raw === undefined || raw === null || str(raw) === ''; if (empty) { if (k.required) bad(`qc.${k.key}`, { label: k.label }); continue; } // eslint-disable-line no-continue
    let ok = true; if (k.type === 'yesno') { ok = raw === true || raw === 'yes'; measured[k.key] = ok; } else {
      const n = num(raw, `qc.${k.key}`, { min: -1e9, max: 1e9 }); measured[k.key] = n; const lo = k.type === 'temp' ? product.temp_min_c : k.min; const hi = k.type === 'temp' ? product.temp_max_c : k.max; ok = (lo === null || n >= Number(lo)) && (hi === null || n <= Number(hi));
    }
    if (!ok) { failed.push(k.label); result = k.critical || result === 'fail' ? 'fail' : 'hold'; }
  }
  return { measured, failed, result };
}
async function setHold(c, l, by, reason, actor) {
  await c.query(`UPDATE market.lot SET status = 'hold', hold_by = $2, hold_reason = $3 WHERE lot_id = $1`, [l.lot_id, by, reason.slice(0, 300)]); await M.move(c, l.lot_id, { kind: 'hold', reason: reason.slice(0, 300), actor });
  // ล็อตอยู่บนรถที่เรียกแล้ว: เตือนเจ้าของรอบให้เอาออกก่อนรถมารับ
  for (const x of (await c.query(`SELECT DISTINCT r.owner_org_id, r.buy_list_id, r.round_id, r.round_no, d.seq FROM market.ship_item i JOIN market.ship_load d USING (load_id) JOIN market.ship_round r USING (round_id) WHERE i.lot_id = $1 AND i.delivery_id IS NULL AND d.status = 'called'`, [l.lot_id])).rows) await require('./marketRound').tellOwner(c, x, 'ล็อตที่จัดขึ้นรถถูกกัก', `${x.round_no} คันที่ ${x.seq} ล็อต ${l.lot_no} — อย่าให้ขึ้นรถ แจ้งคนขับลดจำนวน`); // eslint-disable-line no-await-in-loop, global-require
}
async function setFree(c, l, reason, actor) { await c.query(`UPDATE market.lot SET status = 'ok', hold_by = NULL, hold_reason = NULL WHERE lot_id = $1`, [l.lot_id]); await M.move(c, l.lot_id, { kind: 'release', reason, actor }); }
/** l = แถวล็อตที่ล็อกแล้ว พร้อม org_id, category_code, temp_min_c, temp_max_c ของสินค้า */
async function check(c, l, b, actor, fileIds = []) {
  const point = str(b.checkpoint); if (!POINTS[point]) bad('checkpoint'); const p = await profileOf(c, l.category_code); if (!p) fail(409, 'no_qc_profile'); if (l.hold_by === 'tail') fail(409, 'tail_not_opened');
  const r = judge(p.checks, b.values, l); const note = text(b.note, 'note', 0, 500);
  await c.query('INSERT INTO market.qc_result (lot_id, checkpoint, profile_id, measured, failed, result, note, file_ids, actor) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [l.lot_id, point, p.profile_id, JSON.stringify(r.measured), r.failed, r.result, note, fileIds, actor]);
  if (r.result !== 'pass') { if (l.hold_by !== 'recall') await setHold(c, l, 'qc', `ตรวจ${POINTS[point]}ไม่ผ่าน: ${r.failed.join(', ')}`, actor); } else if (l.status === 'hold' && l.hold_by === 'qc') await setFree(c, l, `ตรวจ${POINTS[point]}ผ่าน`, actor);
  return r;
}
/** ทีมงานอนุมัติให้ขายแบบมีเงื่อนไข */
async function approve(c, l, b, actor) {
  if (l.status !== 'hold' || l.hold_by !== 'qc') fail(409, 'lot_not_waiting'); const note = text(b.note, 'note', 5, 500);
  await c.query(`INSERT INTO market.qc_result (lot_id, checkpoint, result, note, actor) VALUES ($1, 'recheck', 'conditional', $2, $3)`, [l.lot_id, note, actor]); await setFree(c, l, `ทีมงานอนุมัติแบบมีเงื่อนไข: ${note}`.slice(0, 300), actor);
}
const results = async (c, lotId) => (await c.query(`SELECT r.result_id, r.checkpoint, r.measured, r.failed, r.result, r.note, r.file_ids, r.created_at, p.revision, p.checks, COALESCE(m.full_name, CASE WHEN r.actor LIKE 'team:%' THEN 'ทีมงาน AgroLink' WHEN r.actor LIKE 'org:%' THEN 'เจ้าของร้าน' ELSE 'ระบบ' END) AS by
   FROM market.qc_result r LEFT JOIN market.qc_profile p USING (profile_id) LEFT JOIN identity.organization_member m ON r.actor = 'staff:' || m.member_id::text WHERE r.lot_id = $1 ORDER BY r.created_at DESC LIMIT 100`, [lotId])).rows.map((r) => ({ ...r, checkpoint_th: POINTS[r.checkpoint], values: (r.checks || []).filter((k) => r.measured[k.key] !== undefined).map((k) => ({ label: k.label, unit: k.unit, value: r.measured[k.key], bad: r.failed.includes(k.label) })), checks: undefined, measured: undefined }));

// ------------------------------------------------------------------ แบ่งบรรจุและแปรรูป
/** b = { qty_in, kg_in?, kg_loss?, outputs: [{ product_id, lot_no, qty, expires_on, produced_on? }] } · ล็อตใหม่อยู่สาขาเดียวกับต้นทาง */
async function process(c, l, b, { org, actor }) {
  if (l.tail_id) fail(409, 'tail_lot'); if (l.status !== 'ok') fail(409, 'lot_on_hold'); const qty = num(b.qty_in, 'qty_in', { above: true }); if (qty > Number(l.on_hand) - Number(l.reserved)) fail(409, 'stock_not_enough', { on_hand: Number(l.on_hand), reserved: Number(l.reserved) });
  const list = Array.isArray(b.outputs) ? b.outputs : []; if (!list.length || list.length > 20) bad('outputs'); const kgIn = num(b.kg_in, 'kg_in', { above: true, required: false }); const loss = num(b.kg_loss ?? 0, 'kg_loss'); if (kgIn !== null && loss > kgIn) bad('kg_loss');
  const id = (await c.query('INSERT INTO market.lot_process (lot_id, qty_in, kg_in, kg_out, kg_loss, note, actor) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING process_id', [l.lot_id, qty, kgIn, kgIn === null ? null : Math.round((kgIn - loss) * 1000) / 1000, kgIn === null ? null : loss, text(b.note, 'note', 0, 300), actor])).rows[0].process_id;
  await M.move(c, l.lot_id, { kind: 'process_out', hand: -qty, reason: 'แบ่งบรรจุหรือแปรรูป', ref: id, actor }); const up = (await c.query('SELECT lot_id::text AS id FROM market.lot_up($1)', [l.lot_id])).rows.map((x) => x.id); const made = [];
  for (const [i, o] of list.entries()) {
    /* eslint-disable no-await-in-loop */
    const f = `outputs.${i + 1}`; const p = isUuid(o && o.product_id) ? (await c.query('SELECT p.product_id FROM market.product p JOIN market.product_branch pb USING (product_id) WHERE p.product_id = $1 AND p.org_id = $2 AND pb.branch_id = $3', [o.product_id, org, l.branch_id])).rows[0] : null; if (!p) bad(`${f}.product_id`);
    const exp = str(o.expires_on); if (!M.isDate(exp)) bad(`${f}.expires_on`); const n = num(o.qty, `${f}.qty`, { above: true }); const lotNo = text(o.lot_no, `${f}.lot_no`, 1, 60); if (lotNo === '-') bad(`${f}.lot_no`); if (made.some((x) => x.k === `${p.product_id}|${lotNo}`)) bad(`${f}.lot_no`);
    const child = await M.receive(c, { productId: p.product_id, branchId: l.branch_id, lotNo, origin: l.origin, producedOn: str(o.produced_on) && M.isDate(str(o.produced_on)) ? str(o.produced_on) : null, expiresOn: exp, qty: n, reason: `จากล็อต ${l.lot_no}`, actor, kind: 'process_in' });
    if (up.includes(child.lot_id)) fail(409, 'lot_loop'); await c.query('INSERT INTO market.lot_link (process_id, parent_id, child_id, qty_out) VALUES ($1, $2, $3, $4)', [id, l.lot_id, child.lot_id, n]); made.push({ k: `${p.product_id}|${lotNo}`, lot_id: child.lot_id });
    /* eslint-enable no-await-in-loop */
  }
  return { process_id: id, lots: made.map((x) => x.lot_id) };
}

// ------------------------------------------------------------------ ย้อนกลับ
const LOT_SQL = `SELECT l.lot_id, l.lot_no, l.origin, to_char(l.produced_on, 'YYYY-MM-DD') AS produced_on, to_char(l.expires_on, 'YYYY-MM-DD') AS expires_on, l.on_hand::float8 AS on_hand, l.reserved::float8 AS reserved, l.status, l.hold_by, l.hold_reason, l.branch_id, l.created_at, p.product_id, p.name AS product, p.unit, p.org_id, b.name AS branch,
   (SELECT COALESCE(sum(v.qty), 0)::float8 FROM market.stock_move v WHERE v.lot_id = l.lot_id AND v.kind IN ('receive', 'process_in', 'tail_in', 'tail_count')) AS received FROM market.lot l JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = l.branch_id`;
/** ของจากล็อตเหล่านี้ไปถึงใครบ้าง รายคำสั่งซื้อ · qty = ที่ผู้ซื้อรับหรือกำลังเดินทาง (ไม่นับที่ปฏิเสธ ขาด หรือคืนเข้าสต๊อกแล้ว) */
const sentTo = async (c, lots) => (await c.query(`SELECT x.line_id, x.lot_id, s.sale_id, s.sale_no, s.buyer_type, s.buyer_id, s.buyer_name, s.deliver_to->>'province' AS province, n.name, n.unit, sum(CASE WHEN x.qty_accepted IS NULL THEN x.qty_sent ELSE x.qty_accepted - x.qty_back END)::float8 AS qty, max(d.sent_at) AS sent_at, bool_or(d.status <> 'received') AS moving
    FROM market.delivery_line x JOIN market.delivery d USING (delivery_id) JOIN market.sale s ON s.sale_id = d.sale_id JOIN market.sale_line n ON n.line_id = x.line_id WHERE x.lot_id = ANY($1::uuid[]) GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 HAVING sum(CASE WHEN x.qty_accepted IS NULL THEN x.qty_sent ELSE x.qty_accepted - x.qty_back END) > 0 ORDER BY max(d.sent_at) DESC`, [lots])).rows;
async function trace(c, lotId) {
  const ids = async (fn) => (await c.query(`SELECT lot_id::text AS id FROM market.${fn}($1)`, [lotId])).rows.map((r) => r.id); const up = (await ids('lot_up')).filter((x) => x !== lotId); const down = (await ids('lot_down')).filter((x) => x !== lotId); const all = [...up, lotId, ...down];
  const lots = (await c.query(`${LOT_SQL} WHERE l.lot_id = ANY($1::uuid[])`, [all])).rows; const pick = (list) => lots.filter((l) => list.includes(l.lot_id)); const links = (await c.query('SELECT k.parent_id, k.child_id, k.qty_out::float8 AS qty_out, r.qty_in::float8 AS qty_in, r.kg_in::float8 AS kg_in, r.kg_loss::float8 AS kg_loss, r.created_at FROM market.lot_link k JOIN market.lot_process r USING (process_id) WHERE k.parent_id = ANY($1::uuid[]) AND k.child_id = ANY($1::uuid[]) ORDER BY r.created_at', [all])).rows;
  return { lot: pick([lotId])[0], up: pick(up), down: pick(down), links, buyers: await sentTo(c, [lotId, ...down]), gate: await require('./marketGate').buyersOf(c, [lotId, ...down]) }; // eslint-disable-line global-require
}

// ------------------------------------------------------------------ เรียกคืน
const buyerOf = (x) => (WN.who(x.buyer_type, x.buyer_id));
async function addItems(c, k, { quiet = false } = {}) {
  const lots = (await c.query('SELECT lot_id::text AS id FROM market.recall_lot WHERE recall_id = $1', [k.recall_id])).rows.map((r) => r.id); const by = new Map();
  for (const x of await sentTo(c, lots)) { const o = by.get(x.line_id); if (o) o.qty = Math.round((o.qty + x.qty) * 1000) / 1000; else by.set(x.line_id, { ...x }); } const told = new Set();
  for (const x of by.values()) {
    /* eslint-disable no-await-in-loop */
    const r = await c.query(`INSERT INTO market.recall_item (recall_id, line_id, sale_id, qty) VALUES ($1, $2, $3, $4) ON CONFLICT (recall_id, line_id) DO UPDATE SET qty = EXCLUDED.qty, ack_at = NULL, left_qty = NULL, told_at = now() WHERE market.recall_item.qty < EXCLUDED.qty RETURNING line_id`, [k.recall_id, x.line_id, x.sale_id, x.qty]);
    if (r.rowCount && !quiet && !told.has(x.sale_id)) { told.add(x.sale_id); await WN.add(c, buyerOf(x), { kind: 'market_recall', id: k.recall_id }, 'แจ้งเรียกคืนสินค้า', `${x.sale_no} ${x.name} — ${k.reason} · ${k.advice}`.slice(0, 500), `/market.html#sale=${x.sale_id}`); }
    /* eslint-enable no-await-in-loop */
  }
  return by.size;
}
/** l = ล็อตที่ล็อกแล้ว · เรียกคืนทั้งล็อตนี้และทุกล็อตที่ทำต่อจากล็อตนี้ */
async function openRecall(c, l, b, actor) {
  const reason = text(b.reason, 'reason', 5, 500); const advice = text(b.advice, 'advice', 5, 500);
  if ((await c.query(`SELECT 1 FROM market.recall WHERE lot_id = $1 AND status <> 'closed'`, [l.lot_id])).rowCount) fail(409, 'recall_open');
  const k = (await c.query('INSERT INTO market.recall (org_id, lot_id, reason, advice, opened_by) VALUES ($1, $2, $3, $4, $5) RETURNING *', [l.org_id, l.lot_id, reason, advice, actor])).rows[0];
  const lots = (await c.query('SELECT x.* FROM market.lot x WHERE x.lot_id IN (SELECT lot_id FROM market.lot_down($1)) ORDER BY x.lot_id FOR UPDATE', [l.lot_id])).rows;
  for (const x of lots) { await c.query('INSERT INTO market.recall_lot (recall_id, lot_id) VALUES ($1, $2)', [k.recall_id, x.lot_id]); await setHold(c, x, 'recall', `เรียกคืน ${k.recall_no}`, actor); } // eslint-disable-line no-await-in-loop
  await addItems(c, k); await M.log(c, { org: l.org_id, branch: l.branch_id, subject: 'recall', id: k.recall_id, action: 'opened', detail: { name: k.recall_no, lot_no: l.lot_no, reason }, actor });
  if (actor.startsWith('team:')) await WN.add(c, { org: l.org_id }, { kind: 'market_recall', id: k.recall_id }, 'ทีมงานเปิดเรียกคืนสินค้า', `${k.recall_no} ล็อต ${l.lot_no} — ${reason}`, `/inputsupplier/market.html#recall=${k.recall_id}`);
  return k.recall_id;
}
/** ของจากล็อตที่กำลังเรียกคืนเพิ่งออกจากร้าน (เช่น คนขับขึ้นของไปก่อนรู้) → เพิ่มผู้ซื้อในเรื่องที่เปิดอยู่ */
async function touch(c, lotIds) {
  for (const k of (await c.query(`SELECT DISTINCT k.* FROM market.recall k JOIN market.recall_lot l USING (recall_id) WHERE l.lot_id = ANY($1::uuid[]) AND k.status <> 'closed'`, [lotIds])).rows) await addItems(c, k); // eslint-disable-line no-await-in-loop
}
/** ล็อตที่ทำใหม่จากล็อตที่เรียกคืนอยู่ทำไม่ได้อยู่แล้ว (ล็อตถูกกัก) */
async function recallView(c, id, { org = null } = {}) {
  const k = isUuid(id) ? (await c.query('SELECT k.*, o.org_name, l.lot_no, p.name AS product, p.unit, (SELECT count(*)::int FROM market.recall_item i WHERE i.recall_id = k.recall_id) AS n FROM market.recall k JOIN identity.organization o USING (org_id) JOIN market.lot l ON l.lot_id = k.lot_id JOIN market.product p ON p.product_id = l.product_id WHERE k.recall_id = $1 AND ($2::uuid IS NULL OR k.org_id = $2)', [id, org])).rows[0] : null; if (!k) fail(404, 'recall_not_found');
  const lots = (await c.query(`${LOT_SQL} JOIN market.recall_lot r ON r.lot_id = l.lot_id WHERE r.recall_id = $1 ORDER BY l.created_at`, [k.recall_id])).rows;
  const items = (await c.query(`SELECT i.line_id, i.sale_id, i.qty::float8 AS qty, i.told_at, i.ack_at, i.left_qty::float8 AS left_qty, i.ack_note, i.follow_note, s.sale_no, s.buyer_name, s.deliver_to->>'contact_phone' AS phone, s.deliver_to->>'province' AS province, n.name, n.unit, n.returned_qty::float8 AS returned FROM market.recall_item i JOIN market.sale s USING (sale_id) JOIN market.sale_line n ON n.line_id = i.line_id WHERE i.recall_id = $1 ORDER BY (i.ack_at IS NOT NULL), s.buyer_name`, [k.recall_id])).rows;
  const left = lots.reduce((n, l) => n + l.on_hand, 0); const quiet = items.filter((i) => !i.ack_at && !i.follow_note).length; const { opened_by: ob, closed_by: cb, ...x } = k; // eslint-disable-line no-unused-vars
  return { ...x, by_team: ob.startsWith('team:'), lots, items, stock_left: left, not_answered: quiet };
}
const recallList = async (c, { org = null, status = null } = {}) => (await c.query(`SELECT k.recall_id, k.recall_no, k.status, k.reason, k.opened_at, k.closed_at, o.org_name, l.lot_no, p.name AS product, (SELECT count(*)::int FROM market.recall_lot r WHERE r.recall_id = k.recall_id) AS lots, (SELECT count(DISTINCT i.sale_id)::int FROM market.recall_item i WHERE i.recall_id = k.recall_id) AS sales, (SELECT count(*)::int FROM market.recall_item i WHERE i.recall_id = k.recall_id AND i.ack_at IS NULL AND i.follow_note IS NULL) AS not_answered
   FROM market.recall k JOIN identity.organization o USING (org_id) JOIN market.lot l ON l.lot_id = k.lot_id JOIN market.product p ON p.product_id = l.product_id WHERE ($1::uuid IS NULL OR k.org_id = $1) AND ($2::text IS NULL OR ($2 = 'open' AND k.status <> 'closed') OR k.status = $2) ORDER BY (k.status = 'closed'), k.opened_at DESC LIMIT 200`, [org, status])).rows;
/** ผู้ซื้อตอบว่ายังเหลือเท่าไร */
async function ack(c, buyer, recallId, lineId, b) {
  const i = isUuid(recallId) && isUuid(lineId) ? (await c.query(`SELECT i.*, k.status, k.recall_no, k.org_id FROM market.recall_item i JOIN market.recall k USING (recall_id) JOIN market.sale s ON s.sale_id = i.sale_id WHERE i.recall_id = $1 AND i.line_id = $2 AND s.buyer_type = $3 AND s.buyer_id = $4 FOR UPDATE OF i`, [recallId, lineId, buyer.type, buyer.id])).rows[0] : null; if (!i) fail(404, 'recall_not_found'); if (i.status === 'closed') fail(409, 'recall_closed');
  const left = num(b.left_qty, 'left_qty'); if (left > Number(i.qty)) fail(409, 'more_than_left', { left: Number(i.qty) }); await c.query('UPDATE market.recall_item SET ack_at = now(), left_qty = $3, ack_note = $4 WHERE recall_id = $1 AND line_id = $2', [recallId, lineId, left, text(b.note, 'note', 0, 300)]);
  if (!(await c.query('SELECT 1 FROM market.recall_item WHERE recall_id = $1 AND ack_at IS NULL AND follow_note IS NULL', [recallId])).rowCount) await WN.add(c, { org: i.org_id }, { kind: 'market_recall', id: recallId }, 'ผู้ซื้อตอบเรียกคืนครบแล้ว', i.recall_no, `/inputsupplier/market.html#recall=${recallId}`); return i.sale_id;
}
const lockRecall = async (c, id, org = null) => (isUuid(id) ? (await c.query('SELECT * FROM market.recall WHERE recall_id = $1 AND ($2::uuid IS NULL OR org_id = $2) FOR UPDATE', [id, org])).rows[0] : null) || fail(404, 'recall_not_found');
/** ร้านหรือทีมงานบันทึกผลการติดต่อผู้ซื้อที่ไม่ตอบ */
async function follow(c, k, lineId, b) {
  if (k.status === 'closed') fail(409, 'recall_closed'); const r = isUuid(lineId) ? await c.query('UPDATE market.recall_item SET follow_note = $3 WHERE recall_id = $1 AND line_id = $2', [k.recall_id, lineId, text(b.note, 'note', 3, 300)]) : { rowCount: 0 }; if (!r.rowCount) fail(404, 'recall_not_found');
}
async function askClose(c, k, b, actor) {
  if (k.status !== 'open') fail(409, 'wrong_status', { status: k.status }); const v = await recallView(c, k.recall_id); if (v.not_answered) fail(409, 'buyers_not_answered', { count: v.not_answered });
  await c.query(`UPDATE market.recall SET status = 'asked', asked_note = $2 WHERE recall_id = $1`, [k.recall_id, text(b.note, 'note', 5, 500)]); await M.log(c, { org: k.org_id, subject: 'recall', id: k.recall_id, action: 'asked_close', detail: { name: k.recall_no }, actor });
}
/** ทีมงานปิดเรื่อง · release = ตรวจแล้วของที่เหลือขายต่อได้ · ไม่ปล่อย = ของที่เหลือต้องทำลายหรือตัดออกจากสต๊อกก่อน */
async function close(c, k, b, actor) {
  if (k.status === 'closed') fail(409, 'recall_closed'); const v = await recallView(c, k.recall_id); if (v.not_answered) fail(409, 'buyers_not_answered', { count: v.not_answered }); const note = text(b.note, 'note', 5, 500); const free = b.release === true; if (!free && v.stock_left > 0) fail(409, 'stock_left', { qty: v.stock_left });
  await c.query(`UPDATE market.recall SET status = 'closed', closed_at = now(), closed_by = $2, close_note = $3, released = $4 WHERE recall_id = $1`, [k.recall_id, actor, note, free]);
  if (free) for (const l of (await c.query(`SELECT l.* FROM market.lot l JOIN market.recall_lot r USING (lot_id) WHERE r.recall_id = $1 AND l.hold_by = 'recall' AND NOT EXISTS (SELECT 1 FROM market.recall_lot o JOIN market.recall q USING (recall_id) WHERE o.lot_id = l.lot_id AND q.status <> 'closed') ORDER BY l.lot_id FOR UPDATE OF l`, [k.recall_id])).rows) await setFree(c, l, `ปิดเรียกคืน ${k.recall_no} ขายต่อได้`, actor); // eslint-disable-line no-await-in-loop
  await M.log(c, { org: k.org_id, subject: 'recall', id: k.recall_id, action: 'closed', detail: { name: k.recall_no, released: free }, actor }); await WN.add(c, { org: k.org_id }, { kind: 'market_recall', id: k.recall_id }, 'ปิดเรียกคืนแล้ว', `${k.recall_no} — ${note}`, `/inputsupplier/market.html#recall=${k.recall_id}`);
}
/** หน้าสาธารณะจาก QR บนกล่อง — ไม่มีผู้ซื้อ ราคา หรือยอดคงเหลือ */
async function publicLot(c, token) {
  const l = /^[0-9a-f]{64}$/.test(str(token)) ? (await c.query(`SELECT l.lot_id, l.lot_no, l.origin, to_char(l.produced_on, 'YYYY-MM-DD') AS produced_on, to_char(l.expires_on, 'YYYY-MM-DD') AS expires_on, p.name AS product, p.temp_min_c::float8 AS temp_min_c, p.temp_max_c::float8 AS temp_max_c, k.name_th AS category, o.org_name AS seller, b.name AS branch, b.province_code FROM market.lot l JOIN market.product p USING (product_id) JOIN market.category k USING (category_code) JOIN market.branch b ON b.branch_id = l.branch_id JOIN identity.organization o ON o.org_id = p.org_id WHERE l.qr_token = $1`, [token])).rows[0] : null; if (!l) fail(404, 'lot_not_found');
  const { TH_PROVINCE_NAME } = require('./thProvinces'); const recall = (await c.query(`SELECT k.recall_no, k.reason, k.advice, k.opened_at FROM market.recall k JOIN market.recall_lot r USING (recall_id) WHERE r.lot_id = $1 AND k.status <> 'closed' ORDER BY k.opened_at DESC LIMIT 1`, [l.lot_id])).rows[0] || null; // eslint-disable-line global-require
  const qc = (await c.query(`SELECT r.result, r.checkpoint, r.created_at FROM market.qc_result r WHERE r.lot_id = $1 ORDER BY r.created_at DESC LIMIT 1`, [l.lot_id])).rows[0] || null; const up = (await c.query('SELECT x.lot_no, x.origin, p.name AS product FROM market.lot x JOIN market.product p USING (product_id) WHERE x.lot_id IN (SELECT lot_id FROM market.lot_up($1)) AND x.lot_id <> $1', [l.lot_id])).rows; const { lot_id: _i, province_code: pc, ...x } = l;
  return { ...x, province: TH_PROVINCE_NAME[pc], recall, qc: qc && { result: qc.result, checkpoint: POINTS[qc.checkpoint], at: qc.created_at }, from: up };
}
module.exports = { POINTS, profileOf, saveProfile, check, approve, results, process, trace, openRecall, touch, ack, follow, askClose, close, lockRecall, recallView, recallList, publicLot, setHold, setFree };
