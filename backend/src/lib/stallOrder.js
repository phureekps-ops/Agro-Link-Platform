/**
 * แผงค้าอัจฉริยะ รอบ 2: วิธีรับออเดอร์ของแผง (Smart Stall SDS v1.0 · db/grant_market_smart_stall_ss2.sql)
 *   ชั่งจริงก่อนคิดเงิน  ผู้ซื้อตั้งส่วนต่างที่รับได้และยอดสูงสุดตอนสั่ง → ร้านรับออเดอร์ (ราคาต่อกิโลล็อกแล้ว) → weigh() น้ำหนักรวมหักภาชนะ พร้อมรูปตาชั่ง
 *     อยู่ในข้อตกลง = ปรับจำนวนและยอดทันที ของที่ไม่ใช้กลับเข้าสต๊อก · ขาดหรือเกินกว่าที่ตกลง หรือเกินยอดสูงสุด = รอผู้ซื้อยืนยัน decide() ยอดยังไม่เปลี่ยน
 *     ก่อนชั่งเสร็จจ่ายเงินและส่งของไม่ได้ · ผู้ซื้อไม่ตอบทันเวลา = ยกเลิกและคืนของครั้งเดียว ไม่มีเงินค้างเพราะยังจ่ายไม่ได้
 *   ร้านตอบเป็นนาที      เฉพาะแผงที่เลือกใช้และช่วงที่ร้านเปิด · นอกเวลาใช้เวลาตอบปกติของตลาด
 *   รหัสรับของ           ผู้ซื้อเห็นเมื่อของพร้อมให้รับ (จ่ายและชั่งแล้ว) · ใช้ครั้งเดียว รับไม่หมดได้รหัสใหม่ · ผิด 5 ครั้งพัก 10 นาที
 *   เวลาหยุดขายของล็อต   market.available() ตัดล็อตที่เลยเวลาออกเอง · ของที่กันให้คำสั่งซื้อเดิมไม่กระทบ
 *   สวิตช์ market.setting.stall_order_open เริ่มที่ปิด · ยังไม่รัน SQL = ทุกอย่างเหมือนเดิม
 */
const crypto = require('crypto');
const M = require('./marketCore');

const { fail, bad, str, num, isUuid } = M;
const r3 = (n) => Math.round(n * 1000) / 1000; const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100; const baht = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const S = () => require('./marketSale'); // eslint-disable-line global-require
const SS = () => require('./smartStall'); // eslint-disable-line global-require
const KG = /^(กก\.?|ก\.ก\.|กิโล|กิโลกรัม|โล|kg)$/i; const MAX_TOL = 20; const TRIES = 5; const REST = 10;
const OFF = { weigh: false, box_fee: 0, quick_answer: false, pickup_code: false };
const PR = () => require('./stallPromo'); // eslint-disable-line global-require
let on = false;
async function ready(c) { if (!on) on = (await c.query(`SELECT to_regclass('market.sale_pickup') IS NOT NULL AS ok`)).rows[0].ok; return on; }
const setting = async (c) => (await c.query('SELECT stall_order_open AS open, stall_answer_minutes::int AS answer_minutes, stall_weigh_minutes::int AS weigh_minutes, stall_review_minutes::int AS review_minutes, stall_pay_minutes::int AS pay_minutes FROM market.setting WHERE id = 1')).rows[0];
const isOn = async (c) => (await ready(c)) && (await setting(c)).open;
const ruleOf = async (c, branch) => (await c.query('SELECT weigh, box_fee::float8 AS box_fee, quick_answer, pickup_code FROM market.stall_rule WHERE branch_id = $1', [branch])).rows[0] || OFF;
const saleNow = async (c, s) => (await c.query('SELECT * FROM market.sale WHERE sale_id = $1', [s.sale_id])).rows[0];
const weighOf = async (c, id, lock = '') => (await c.query(`SELECT *, tol_percent::float8 AS tol_percent, max_goods::float8 AS max_goods, goods::float8 AS goods FROM market.sale_weigh WHERE sale_id = $1 ${lock}`, [id])).rows[0];

// ------------------------------------------------------------------ ตั้งค่า
async function saveSetting(c, b) {
  if (!(await ready(c))) fail(503, 'stall_not_ready'); if (typeof b.open !== 'boolean') bad('open'); const n = (k, min, max) => num(b[k], k, { min, max, dp: 0 });
  await c.query('UPDATE market.setting SET stall_order_open = $1, stall_answer_minutes = $2, stall_weigh_minutes = $3, stall_review_minutes = $4, stall_pay_minutes = $5 WHERE id = 1', [b.open, n('answer_minutes', 1, 120), n('weigh_minutes', 5, 1440), n('review_minutes', 5, 1440), n('pay_minutes', 5, 1440)]);
}
async function saveRule(c, me, branch, b, actor) {
  if (!(await isOn(c))) fail(503, 'stall_not_ready'); for (const k of ['weigh', 'quick_answer', 'pickup_code']) if (typeof b[k] !== 'boolean') bad(k); const fee = num(b.box_fee ?? 0, 'box_fee', { min: 0, dp: 2, max: 1e5 });
  await c.query(`INSERT INTO market.stall_rule (branch_id, weigh, box_fee, quick_answer, pickup_code, updated_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (branch_id) DO UPDATE SET weigh = excluded.weigh, box_fee = excluded.box_fee, quick_answer = excluded.quick_answer, pickup_code = excluded.pickup_code, updated_by = excluded.updated_by, updated_at = now()`, [branch.branch_id, b.weigh, b.weigh ? fee : 0, b.quick_answer, b.pickup_code, actor]);
  await M.log(c, { org: me, branch: branch.branch_id, subject: 'branch', id: branch.branch_id, action: 'stall_rule', detail: { name: branch.name }, actor });
}

// ------------------------------------------------------------------ ใบเสนอราคาและสั่งซื้อ
/** ร้านเปิดอยู่ตอนนี้ไหม (เวลาทำการและวันหยุดของสาขา) */
async function openNow(c, branch) {
  const b = (await c.query(`SELECT status, open_days, to_char(open_from, 'HH24:MI') AS open_from, to_char(open_to, 'HH24:MI') AS open_to, (SELECT array_agg(d.off_date::text) FROM market.day_off d WHERE d.branch_id = b.branch_id AND d.off_date >= (now() AT TIME ZONE 'Asia/Bangkok')::date - 1) AS offs FROM market.branch b WHERE branch_id = $1`, [branch])).rows[0]; return Boolean(b) && SS().hours(b, b.offs || []).open;
}
/** ร้านไหนในใบนี้ต้องชั่งก่อน → { สาขา: { box_fee, products } } · เฉพาะของสดที่ขายเป็นกิโล */
async function forQuote(c, rows) {
  if (!(await isOn(c))) return null; const out = {};
  for (const id of new Set(rows.map((r) => r.branch_id))) {
    /* eslint-disable no-await-in-loop */
    const rule = await ruleOf(c, id); if (!rule.weigh) continue; // eslint-disable-line no-continue
    const ids = (await c.query(`SELECT p.product_id, p.unit FROM market.product p JOIN market.category k USING (category_code) WHERE p.product_id = ANY($1::uuid[]) AND k.group_code = 'fresh' AND p.weigh_basis IS NULL AND NOT k.serials`, [rows.filter((r) => r.branch_id === id && !r.install).map((r) => r.product_id)])).rows.filter((p) => KG.test(str(p.unit))).map((p) => p.product_id); if (ids.length) out[id] = { box_fee: rule.box_fee, products: ids };
    /* eslint-enable no-await-in-loop */
  }
  return Object.keys(out).length ? out : null;
}
/** เติมข้อมูลลงกลุ่มร้านของใบเสนอราคา */
async function onQuote(c, q, groups) {
  if (q.tail_id || !(await isOn(c))) return; const st = await setting(c);
  for (const g of groups) {
    const w = (q.stall || {})[g.branch_id]; const rule = await ruleOf(c, g.branch_id); if (w) { Object.assign(g, { weigh: { ...w, review_minutes: st.review_minutes, max_tol: MAX_TOL }, box: w.box_fee }); g.lines.forEach((l) => { l.by_scale = w.products.includes(l.product_id); }); } // eslint-disable-line no-await-in-loop, no-param-reassign
    if (rule.quick_answer && await openNow(c, g.branch_id)) g.answer_minutes = st.answer_minutes; if (rule.pickup_code && g.mode === 'pickup') g.pickup_code = true; // eslint-disable-line no-await-in-loop
  }
}
/** ข้อตกลงของผู้ซื้อต่อร้าน · ยอดสูงสุดรวมค่ากล่องและค่าส่งที่เห็นแล้ว · ไม่ส่งมา = ไม่รับส่วนต่าง และจ่ายไม่เกินยอดประมาณ */
function deal(q, b, br, lines) {
  const w = (q.stall || {})[br]; if (!w) return null; const known = cents(w.box_fee + Number(((q.ship || {})[br] || {}).total || 0) - PR().offOfQuote(q, br)); const least = cents(lines.filter((l) => l.branch_id === br).reduce((a, l) => a + Number(l.amount), 0) + known); const x = (b.weigh || {})[br] || {};
  const tol = num(x.tol_percent ?? 0, 'weigh.tol_percent', { min: 0, dp: 2, max: MAX_TOL }); const max = num(str(x.max_total) === '' ? least : x.max_total, 'weigh.max_total', { above: true, dp: 2, max: 1e9 }); if (max < least) bad('weigh.max_total', { least }); return { ...w, tol, max, least, max_goods: cents(max - known) };
}
/** ส่วนที่อาจจ่ายเพิ่มจากยอดประมาณ ใช้ตรวจวงเงินของบัญชีครัวเรือน */
const mayAdd = (q, b, lines) => cents(Object.keys(q.stall || {}).reduce((a, br) => { const d = deal(q, b, br, lines); return a + d.max - d.least + d.box_fee; }, 0));
async function placed(c, s, q, b, lines) {
  if (!(await ready(c))) return; const d = deal(q, b, s.branch_id, lines);
  if (d) {
    await c.query(`UPDATE market.sale SET weigh_state = 'waiting' WHERE sale_id = $1`, [s.sale_id]); await c.query('UPDATE market.sale_line SET by_scale = true WHERE sale_id = $1 AND product_id = ANY($2::uuid[])', [s.sale_id, d.products]);
    await c.query('INSERT INTO market.sale_weigh (sale_id, tol_percent, max_goods) VALUES ($1, $2, $3)', [s.sale_id, d.tol, d.max_goods]); if (d.box_fee > 0) await c.query(`INSERT INTO market.sale_charge (sale_id, kind, label, amount) VALUES ($1, 'other', 'ค่ากล่อง', $2)`, [s.sale_id, d.box_fee]);
  }
  if (await isOn(c) && (await ruleOf(c, s.branch_id)).quick_answer && await openNow(c, s.branch_id)) s.hold_until = (await c.query('UPDATE market.sale SET hold_until = LEAST(hold_until, now() + make_interval(mins => (SELECT stall_answer_minutes FROM market.setting WHERE id = 1))) WHERE sale_id = $1 RETURNING hold_until', [s.sale_id])).rows[0].hold_until; // eslint-disable-line no-param-reassign
}
/** ร้านรับออเดอร์แล้ว: เริ่มนับเวลาชั่ง ยังไม่นับเวลาจ่าย · ออกรหัสรับของ */
async function confirmed(c, s0) {
  if (!(await ready(c))) return; const s = await saleNow(c, s0);
  if (s.weigh_state === 'waiting') { await c.query('UPDATE market.sale SET pay_by = NULL WHERE sale_id = $1', [s.sale_id]); await c.query('UPDATE market.sale_weigh SET weigh_by = GREATEST(now(), COALESCE($2::timestamptz, now())) + make_interval(mins => (SELECT stall_weigh_minutes FROM market.setting WHERE id = 1)), updated_at = now() WHERE sale_id = $1', [s.sale_id, s.slot_from]); }
  if (s.mode === 'pickup' && !s.fuel && !s.tail_id && !s.plan_id && !s.rfq_id && await isOn(c) && (await ruleOf(c, s.branch_id)).pickup_code) await newCode(c, s);
}
/** ยังไม่ได้น้ำหนักจริง = ยังไม่รู้ยอด จ่ายหรือส่งของไม่ได้ */
async function guard(c, s) { if (await ready(c) && ['waiting', 'review'].includes((await saleNow(c, s)).weigh_state)) fail(409, 'not_weighed_yet', { sale_no: s.sale_no }); }

// ------------------------------------------------------------------ ชั่งจริง
const scaleLines = async (c, s) => { const by = new Map((await c.query('SELECT line_id, by_scale, unit_price::float8 AS price FROM market.sale_line WHERE sale_id = $1', [s.sale_id])).rows.map((l) => [l.line_id, l])); return (await S().linesOf(c, s)).map((l) => ({ ...l, by_scale: by.get(l.line_id).by_scale, price: by.get(l.line_id).price })); };
const keepLeft = async (c, s, actor) => S().release(c, s, actor, (await S().linesOf(c, s)).map((l) => [l.line_id, l.left]));
async function weigh(c, s, b, actor) {
  if (!(await ready(c))) fail(503, 'stall_not_ready'); S().needConfirmed(s); if (!['waiting', 'review'].includes(s.weigh_state)) fail(409, 'weigh_done');
  if ((await c.query(`SELECT 1 FROM market.sale_change WHERE sale_id = $1 AND status IN ('open', 'escalated')`, [s.sale_id])).rowCount) fail(409, 'change_open'); if (!Array.isArray(b.file_ids) || !b.file_ids.length) fail(400, 'scale_photo_required');
  const w = await weighOf(c, s.sale_id, 'FOR UPDATE'); if (s.weigh_state === 'review') await keepLeft(c, s, actor); // ชั่งใหม่: คืนส่วนเกินที่กันไว้รอบก่อน
  const all = (await scaleLines(c, s)).filter((l) => l.left > 0); const mine = all.filter((l) => l.by_scale); const given = Array.isArray(b.lines) ? b.lines : []; if (given.length !== mine.length) bad('lines'); const items = []; const why = new Set(); let goods = 0; const more = [];
  for (const l of all) {
    if (!l.by_scale) { goods = cents(goods + cents(l.left * l.price)); continue; } // eslint-disable-line no-continue
    const x = given.find((g) => g && str(g.line_id) === l.line_id) || bad('lines'); const gross = num(x.gross, 'gross', { above: true, max: 1e5 }); const tare = num(x.tare ?? 0, 'tare', { min: 0, max: 1e5 }); const net = r3(gross - tare); if (net <= 0) bad('tare', { name: l.name });
    if (net > l.left) { more.push({ line_id: l.line_id, product_id: l.product_id, branch_id: s.branch_id, qty: r3(net - l.left), name: l.name, unit: l.unit }); if (net > l.left * (1 + w.tol_percent / 100) + 1e-9) why.add('over'); } else if (net < l.left * (1 - w.tol_percent / 100) - 1e-9) why.add('under');
    goods = cents(goods + cents(net * l.price)); items.push({ line_id: l.line_id, name: l.name, unit: l.unit, price: l.price, ordered: l.left, gross, tare, net });
  }
  if (goods > w.max_goods) why.add('ceiling');
  if (more.length) try { await S().reserve(c, more, actor, s.sale_no); } catch (e) { const z = e.body && e.body.short && e.body.short[0]; if (!z) throw e; fail(409, 'weigh_no_stock', { name: z.name, unit: z.unit, extra: z.wanted, available: z.available }); }
  await c.query(`UPDATE market.sale_weigh SET items = $2, goods = $3, why = $4, tries = tries + 1, weighed_by = $5, weighed_at = now(), decided_at = NULL, review_by = CASE WHEN $6 THEN now() + make_interval(mins => (SELECT stall_review_minutes FROM market.setting WHERE id = 1)) END, updated_at = now() WHERE sale_id = $1`, [s.sale_id, JSON.stringify(items), goods, why.size ? [...why] : null, actor, why.size > 0]);
  if (!why.size) { await finish(c, s, items, actor); return w.weigh_id; }
  await S().bump(c, s, `weigh_state = 'review'`); const total = cents(goods + (await S().money(c, s)).charges - await PR().couponShift(c, s, goods)); await S().say(c, s, 'weigh_ask', actor, { amount: total });
  await S().notify(c, s, 'buyer', 'น้ำหนักจริงต่างจากที่ตกลง รอคุณยืนยัน', `${s.sale_no} ${items.map((i) => `${i.name} ${baht(i.net)} ${i.unit}`).join(', ')} ยอดใหม่ ${baht(total)} บาท ยังไม่คิดเงินจนกว่าคุณตอบ`.slice(0, 500)); return w.weigh_id;
}
/** ใช้น้ำหนักจริง: ขาด = คืนเข้าสต๊อก · เกิน = เพิ่มจำนวนในใบด้วยราคาเดิม · เริ่มนับเวลาจ่าย */
async function finish(c, s, items, actor) {
  const now = await scaleLines(c, s);
  for (const i of items) { const l = now.find((x) => x.line_id === i.line_id); const d = r3(i.net - l.left); if (d < 0) await c.query('UPDATE market.sale_line SET dropped_qty = dropped_qty + $2 WHERE line_id = $1', [i.line_id, -d]); else if (d > 0) await c.query('UPDATE market.sale_line SET qty = qty + $2 WHERE line_id = $1', [i.line_id, d]); } // eslint-disable-line no-await-in-loop
  await keepLeft(c, s, actor); await c.query('UPDATE market.sale_weigh SET review_by = NULL, updated_at = now() WHERE sale_id = $1', [s.sale_id]);
  await S().bump(c, s, `weigh_state = 'done', pay_by = CASE WHEN pay_when = 'before' THEN now() + make_interval(mins => (SELECT stall_pay_minutes FROM market.setting WHERE id = 1)) END`);
  const m = await S().money(c, s); await S().say(c, s, 'weighed', actor, { amount: m.total }); await S().notify(c, s, 'buyer', 'ชั่งแล้ว ยอดจริงออกแล้ว', `${s.sale_no} ${items.map((i) => `${i.name} ${baht(i.net)} ${i.unit}`).join(', ')} รวม ${baht(m.total)} บาท${s.pay_when === 'before' ? ' จ่ายให้ร้านได้แล้ว' : ''}`.slice(0, 500));
}
async function drop(c, s, reason, actor) {
  await c.query(`UPDATE market.sale_change SET status = 'withdrawn', decided_by = 'system', decided_at = now() WHERE sale_id = $1 AND status IN ('open', 'escalated')`, [s.sale_id]); await c.query('UPDATE market.sale_weigh SET review_by = NULL, updated_at = now() WHERE sale_id = $1', [s.sale_id]);
  await c.query('UPDATE market.sale_line SET dropped_qty = qty WHERE sale_id = $1', [s.sale_id]); await S().release(c, s, actor); await S().bump(c, s); await S().settle(c, s, actor); await c.query('UPDATE market.sale SET closed_reason = $2 WHERE sale_id = $1', [s.sale_id, reason]);
}
/** ผู้ซื้อตอบน้ำหนักจริง: accept ตกลงยอดใหม่ · redo ให้ร้านจัดใหม่ตามที่ตกลง · cancel ยกเลิก (หรือเมื่อร้านชั่งไม่ทันเวลา) */
async function decide(c, s, b, actor) {
  const act = str(b.action); if (!['accept', 'redo', 'cancel'].includes(act)) bad('action'); S().needConfirmed(s); const w = (await ready(c)) ? await weighOf(c, s.sale_id, 'FOR UPDATE') : null; if (!w) fail(409, 'weigh_done'); const late = s.weigh_state === 'waiting' && w.weigh_by && w.weigh_by <= new Date();
  if (s.weigh_state !== 'review' && !(act === 'cancel' && late)) fail(409, 'weigh_done'); if (s.weigh_state === 'review' && w.review_by <= new Date()) fail(409, 'weigh_late');
  if (act === 'cancel') { await drop(c, s, late ? 'ร้านไม่ได้ชั่งภายในเวลา' : 'ผู้ซื้อไม่รับน้ำหนักจริง', actor); await S().notify(c, s, 'seller', 'ผู้ซื้อยกเลิกคำสั่งซื้อ', `${s.sale_no} ${late ? 'เลยเวลาชั่ง' : 'ไม่รับน้ำหนักจริง'} คืนของเข้าสต๊อกแล้ว`); return; }
  // ยอดที่กดต้องเป็นยอดของการชั่งครั้งที่เห็น ร้านอาจชั่งใหม่ระหว่างนั้น
  if (Number(b.tries) !== w.tries) fail(409, 'weigh_changed'); await c.query('UPDATE market.sale_weigh SET decided_at = now() WHERE sale_id = $1', [s.sale_id]);
  if (act === 'accept') { await S().say(c, s, 'weigh_ok', actor); await finish(c, s, w.items, actor); await S().notify(c, s, 'seller', 'ผู้ซื้อตกลงน้ำหนักจริงแล้ว', s.sale_no); return; }
  await back(c, s, actor); await S().say(c, s, 'weigh_redo', actor); await S().notify(c, s, 'seller', 'ผู้ซื้อขอให้จัดและชั่งใหม่', `${s.sale_no} ตามจำนวนที่ตกลงไว้`);
}
async function back(c, s, actor) {
  await keepLeft(c, s, actor); await c.query('UPDATE market.sale_weigh SET review_by = NULL, weigh_by = now() + make_interval(mins => (SELECT stall_weigh_minutes FROM market.setting WHERE id = 1)), updated_at = now() WHERE sale_id = $1', [s.sale_id]); await S().bump(c, s, `weigh_state = 'waiting'`);
}
/** จำนวนในใบเปลี่ยนตามคำขอระหว่างรอยืนยันน้ำหนัก: น้ำหนักเดิมใช้ไม่ได้แล้ว */
async function changed(c, s, actor) { if (await ready(c)) { const n = await saleNow(c, s); if (n.status === 'confirmed' && n.weigh_state === 'review') await back(c, n, actor); } }
/** ผู้ซื้อไม่ตอบภายในเวลา ครั้งละหนึ่งรายการต่อธุรกรรม */
async function expireOne(c) {
  if (!(await ready(c))) return false; const id = (await c.query(`SELECT w.sale_id FROM market.sale_weigh w JOIN market.sale s USING (sale_id) WHERE w.review_by <= now() AND s.weigh_state = 'review' AND s.status = 'confirmed' ORDER BY w.review_by LIMIT 1 FOR UPDATE OF s SKIP LOCKED`)).rows[0]; if (!id) return false;
  const s = await saleNow(c, id); await drop(c, s, 'ผู้ซื้อไม่ยืนยันน้ำหนักจริงภายในเวลา', 'system'); for (const to of ['buyer', 'seller']) await S().notify(c, s, to, 'คำสั่งซื้อยกเลิก เพราะไม่ได้ยืนยันน้ำหนัก', `${s.sale_no} คืนของเข้าสต๊อกแล้ว ไม่มีการคิดเงิน`); return true; // eslint-disable-line no-await-in-loop
}

// ------------------------------------------------------------------ รหัสรับของ
const newCode = (c, s) => c.query('INSERT INTO market.sale_pickup (sale_id, code) VALUES ($1, $2) ON CONFLICT (sale_id) WHERE used_at IS NULL DO NOTHING', [s.sale_id, String(crypto.randomInt(1e6)).padStart(6, '0')]);
const codeOf = async (c, s, lock = '') => ((await ready(c)) ? (await c.query(`SELECT * FROM market.sale_pickup WHERE sale_id = $1 AND used_at IS NULL ${lock}`, [s.sale_id])).rows[0] : null) || null;
const problem = (k, v) => (k.locked_until && k.locked_until > new Date() ? { error: 'pickup_code_locked', until: k.locked_until } : !v ? { error: 'pickup_code_required' } : v !== k.code ? { error: 'pickup_code_wrong' } : null);
/** ตรวจก่อนเปิดธุรกรรมส่งของ เพื่อให้จำนวนครั้งที่ผิดถูกบันทึกจริง · คืน null = ผ่าน */
async function tryCode(c, s, b) {
  if (s.status !== 'confirmed') return null; const k = await codeOf(c, s, 'FOR UPDATE'); if (!k) return null; const rid = str(b.request_id); if (rid && (await c.query('SELECT 1 FROM market.delivery WHERE sale_id = $1 AND request_id = $2', [s.sale_id, rid])).rowCount) return null;
  const p = problem(k, str(b.pickup_code)); if (!p || p.error !== 'pickup_code_wrong') return p; const n = (k.locked_until ? 0 : k.tries) + 1; const lock = n >= TRIES;
  const r = (await c.query(`UPDATE market.sale_pickup SET tries = $2, locked_until = CASE WHEN $3 THEN now() + make_interval(mins => $4) END WHERE pickup_id = $1 RETURNING locked_until`, [k.pickup_id, lock ? 0 : n, lock, REST])).rows[0]; return lock ? { error: 'pickup_code_locked', until: r.locked_until } : { ...p, left: TRIES - n };
}
async function checkCode(c, s, b) { const k = await codeOf(c, s, 'FOR UPDATE'); const p = k && problem(k, str(b.pickup_code)); if (p) fail(409, p.error, p); return k; }
async function handed(c, s, k, delivery) { if (!k) return; await c.query('UPDATE market.sale_pickup SET used_at = now(), delivery_id = $2 WHERE pickup_id = $1', [k.pickup_id, delivery]); if ((await S().linesOf(c, s)).some((l) => l.left > 0)) await newCode(c, s); }

async function expressOpen(c, s) {
  const LD = require('./localDelivery'); const OD = require('./onDemand'); if (s.tail_id || !(await LD.ready(c)) || !(await OD.setting(c)).booking_open || !(await OD.rules(c)).some((r) => r.open)) return false; // eslint-disable-line global-require
  return (await OD.provinces(c)).includes((await c.query('SELECT province_code FROM market.branch WHERE branch_id = $1', [s.branch_id])).rows[0].province_code);
}

// ------------------------------------------------------------------ มุมมองในหน้าคำสั่งซื้อ (แก้ can ให้ตรงกับขั้นตอน)
async function ofSale(c, s, side, { can, m, files, open, some }) {
  if (!(await ready(c))) return null; const w = s.weigh_state ? await weighOf(c, s.sale_id) : null; const conf = s.status === 'confirmed'; let scale = null;
  if (w) {
    const wait = conf && s.weigh_state !== 'done'; const late = conf && s.weigh_state === 'waiting' && Boolean(w.weigh_by) && w.weigh_by <= new Date(); if (wait) Object.assign(can, side === 'buyer' ? { pay: 0 } : { got_money: 0, send: false }); if (side === 'seller') can.weigh = wait && some && !open; if (side === 'buyer') Object.assign(can, { weigh_answer: conf && s.weigh_state === 'review', weigh_cancel: late, ...(conf && s.weigh_state === 'review' ? { cancel: false, drop: false } : {}) }); // eslint-disable-line no-param-reassign
    const asked = (await c.query('SELECT line_id FROM market.sale_line WHERE sale_id = $1 AND by_scale', [s.sale_id])).rows.map((l) => l.line_id); scale = { state: s.weigh_state, tol_percent: w.tol_percent, max_total: cents(w.max_goods + m.charges), weigh_by: w.weigh_by, late, review_by: w.review_by, items: w.items, tries: w.tries, total: w.goods === null ? null : cents(w.goods + m.charges - (s.weigh_state === 'review' ? await PR().couponShift(c, s, w.goods) : 0)), why: w.why || [], weighed_at: w.weighed_at, lines: asked, files: files(w.weigh_id) };
  }
  // ส่งด่วน: ใช้งานเรียกรถในพื้นที่ที่เปิดอยู่ (lib/localDelivery.js) ค่าเดินทางเพิ่ม ไม่รวมกล่องและค่าสินค้า
  if (can.truck && await isOn(c)) can.express = await expressOpen(c, s); // eslint-disable-line no-param-reassign
  const k = conf && some ? await codeOf(c, s) : null; const okay = (s.pay_when === 'after' || m.balance <= 0) && (!s.weigh_state || s.weigh_state === 'done'); const pickup = k ? { needed: true, ready: okay, code: side === 'buyer' && okay ? k.code : null, locked_until: k.locked_until && k.locked_until > new Date() ? k.locked_until : null } : null;
  return scale || pickup ? { weigh: scale, pickup } : null;
}

// ------------------------------------------------------------------ เวลาหยุดขายของล็อต
const LOTS = (p, b) => `market.lot z WHERE z.product_id = ${p} AND z.branch_id = ${b} AND z.tail_id IS NULL AND z.status = 'ok' AND z.on_hand > z.reserved AND (z.expires_on IS NULL OR z.expires_on >= (now() AT TIME ZONE 'Asia/Bangkok')::date) AND (z.sell_until IS NULL OR z.sell_until > now())`;
/** SQL: เวลาหยุดขายของสินค้าที่สาขา · มีล็อตที่ไม่กำหนดเวลาอยู่ = ไม่มีเวลาหยุด */
async function stopCol(c, p = 'p.product_id', b = 'b.branch_id') { return (await ready(c)) ? `(SELECT CASE WHEN bool_and(z.sell_until IS NOT NULL) THEN max(z.sell_until) END FROM ${LOTS(p, b)})` : 'NULL::timestamptz'; }
const stopOf = async (c, product, branch) => ((await ready(c)) ? (await c.query(`SELECT ${await stopCol(c, '$1::uuid', '$2::uuid')} AS t`, [product, branch])).rows[0].t : null);
/** อ่านเวลาหยุดขายที่ร้านกรอก · ต้องยังไม่ผ่าน และไม่เกินวันหมดอายุ */
async function readStop(c, v, expires, field = 'sell_until') {
  if (str(v) === '') return null; if (!(await isOn(c))) fail(503, 'stall_not_ready'); const t = new Date(str(v)); if (Number.isNaN(t.getTime()) || t <= new Date() || t - Date.now() > 60 * 864e5) bad(field); if (expires && t > new Date(+new Date(`${expires}T00:00:00+07:00`) + 864e5)) bad(field, { reason: 'after_expiry' }); return t;
}
async function setStop(c, lot, v) {
  if (lot.tail_id) fail(409, 'tail_lot'); const day = lot.expires_on && new Date(+new Date(lot.expires_on) + 7 * 3600e3).toISOString().slice(0, 10); const t = await readStop(c, v, day); if (!t && !(await ready(c))) fail(503, 'stall_not_ready'); await c.query('UPDATE market.lot SET sell_until = $2, updated_at = now() WHERE lot_id = $1', [lot.lot_id, t]); return t;
}
module.exports = { ready, setting, isOn, ruleOf, saveSetting, saveRule, forQuote, onQuote, mayAdd, placed, confirmed, guard, weigh, decide, changed, expireOne, tryCode, checkCode, handed, ofSale, stopCol, stopOf, readStop, setStop, OFF, isUuid };
