/**
 * ซื้อทั้งตู้ ยกล็อต เร่งระบาย และรวมซื้อตามตู้ (จัดซื้ออัจฉริยะ ช่วง 3 · grant_market_sourcing_sp3.sql · FR-21 22 25)
 *   deal()     ปรับราคาในใบเสนอราคา: whole = ทุกรายการเต็มจำนวนและยังไม่มีใครจอง · lot = รายการนั้นเต็มล็อต
 *              กันของจริงตอนสั่งซื้อในธุรกรรมเดียว มีคนจองแทรกแม้หน่วยเดียว = ไม่สร้างเลย
 *   flash()    ราคาเร่งระบาย มีเวลาหมด เฉพาะของที่ผ่านการตรวจ ไม่ถูกกัก และไม่หมดอายุ
 *   กลุ่ม      ผู้ขายตั้งเป้าและส่วนลดตามยอดรวม → ผู้ซื้อแต่ละรายจองเป็นคำสั่งซื้อของตัวเองในราคาปกติ (กันของทันที)
 *              ปิดกลุ่ม: ครบเป้า = ลดราคาทุกคำสั่งซื้อในกลุ่ม · ไม่ครบ = ทำตามที่แต่ละรายเลือกไว้ (ยกเลิก หรือซื้อต่อราคาปกติ)
 * ผู้ซื้อเห็นยอดรวมและจำนวนราย ไม่เห็นว่าใครจองเท่าไร · ราคาเปลี่ยนได้ทางเดียวคือถูกลง จึงไม่ต้องขอยืนยันใหม่
 */
const M = require('./marketCore');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, num, isUuid } = M; const S = () => require('./marketSale'); const T = () => require('./marketTail'); // eslint-disable-line global-require
const r3 = (n) => Math.round((n + Number.EPSILON) * 1000) / 1000; const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100; const cut = (price, off) => cents(price * (1 - off / 100)); const HOUR = 3600e3;
let on = false; const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('market.tail_group') IS NOT NULL AS ok`)).rows[0].ok; return on; };
const needReady = async (c) => { if (!(await ready(c))) fail(503, 'not_ready_yet'); };
const pct = (v, f) => num(v, f, { min: 0, max: 60, dp: 1, required: false });

/** t = ตู้จาก marketTail.forSale (lines: Map สินค้า → { price, list, base, available }) · lines = ที่ผู้ซื้อขอ */
function deal(t, lines, kind) {
  if (!['whole', 'lot'].includes(kind)) bad('deal'); const off = t[`${kind}_off`]; if (off === null || off === undefined) fail(409, 'deal_not_offered'); const want = kind === 'whole' ? [...t.lines.keys()] : lines.map((l) => l.product_id);
  if (kind === 'whole' && (lines.length !== want.length || lines.some((l) => !t.lines.has(l.product_id)))) bad('lines');
  for (const id of want) { const l = t.lines.get(id); const ask = lines.find((x) => x.product_id === id); if (!(l.base > 0) || l.available !== l.base) fail(409, 'part_taken', { product_id: id, left: l.available, total: l.base }); if (ask.qty !== l.base) fail(409, 'full_lot_only', { product_id: id, total: l.base }); }
  for (const id of want) { const l = t.lines.get(id); l.price = Math.min(l.price, cut(l.list, Number(off))); }
}
/** ผู้ขายตั้งส่วนลดซื้อทั้งตู้และยกล็อต (ว่าง = ไม่เปิดขายแบบนั้น) */
async function offers(c, me, x, id, b) { await needReady(c); const t = await T().tailOf(c, me, x, id); if (!['draft', 'open', 'arrived', 'selling'].includes(t.status)) fail(409, 'wrong_status', { status: t.status }); const v = [pct(b.whole_off, 'whole_off'), pct(b.lot_off, 'lot_off')]; await c.query('UPDATE market.tail SET whole_off = $2, lot_off = $3, updated_at = now() WHERE tail_id = $1', [id, ...v]); await T().note(c, t, 'offers', x.actor, { whole: v[0], lot: v[1] }); }
async function flash(c, me, x, id, b) {
  await needReady(c); const t = await T().tailOf(c, me, x, id); if (t.status !== 'selling' || t.paused_at) fail(409, 'wrong_status', { status: t.status }); const list = Array.isArray(b.lines) ? b.lines : []; if (!list.length || list.length > 60) bad('lines'); const hours = num(b.hours ?? 6, 'hours', { min: 1, max: 72, dp: 0 });
  for (const [i, v] of list.entries()) {
    const at = `lines.${i + 1}.price`; const l = isUuid(str(v && v.tail_line_id)) ? (await c.query(`SELECT n.tail_line_id, n.unit_price::float8 AS price, p.name, o.status, (o.expires_on IS NOT NULL AND o.expires_on < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS expired, (SELECT r.result FROM market.qc_result r WHERE r.lot_id = n.lot_id ORDER BY r.created_at DESC LIMIT 1) AS qc FROM market.tail_line n JOIN market.product p USING (product_id) JOIN market.lot o ON o.lot_id = n.lot_id WHERE n.tail_line_id = $1 AND n.tail_id = $2 FOR UPDATE OF n`, [str(v.tail_line_id), id])).rows[0] : null; if (!l) fail(404, 'line_not_found'); // eslint-disable-line no-await-in-loop
    const p = num(v.price, at, { above: true, dp: 2, max: 1e9, required: false }); if (p === null) { await c.query('UPDATE market.tail_line SET flash_price = NULL, flash_until = NULL WHERE tail_line_id = $1', [l.tail_line_id]); continue; } // eslint-disable-line no-continue, no-await-in-loop
    if (l.status !== 'ok' || l.expired || l.qc === 'fail') fail(409, 'lot_not_safe', { name: l.name }); if (p >= l.price) fail(409, 'not_lower', { name: l.name, price: l.price }); await c.query('UPDATE market.tail_line SET flash_price = $2, flash_until = LEAST(now() + make_interval(hours => $3::int), $4) WHERE tail_line_id = $1', [l.tail_line_id, p, hours, t.deadline_at]); // eslint-disable-line no-await-in-loop
  }
  await T().note(c, t, 'flash', x.actor, { hours });
}

// ------------------------------------------------------------------ รวมซื้อ
const LIVE = `('placed', 'priced', 'confirmed')`; const GROUP = 'SELECT g.* FROM market.tail_group g';
const total = async (c, id) => (await c.query(`SELECT COALESCE(sum(l.qty - l.dropped_qty), 0)::float8 AS qty, count(DISTINCT s.sale_id)::int AS buyers FROM market.sale s JOIN market.sale_line l USING (sale_id) WHERE s.tail_group_id = $1 AND s.status IN ${LIVE}`, [id])).rows[0];
const stepAt = (g, qty) => g.steps.filter((s) => qty >= s.qty).pop() || null;
async function openGroup(c, me, x, id, b) {
  await needReady(c); const t = await T().tailOf(c, me, x, id); if (t.status !== 'open') fail(409, 'wrong_status', { status: t.status }); if ((await c.query(`SELECT count(*)::int AS n FROM market.tail_group WHERE tail_id = $1 AND status = 'open'`, [id])).rows[0].n >= 10) fail(409, 'group_limit', { max: 10 });
  const ids = Array.isArray(b.product_ids) ? [...new Set(b.product_ids.map(str))] : []; const ls = (await c.query('SELECT n.product_id, n.unit_price::float8 AS price, n.declared_qty::float8 AS qty, p.unit, p.name FROM market.tail_line n JOIN market.product p USING (product_id) WHERE n.tail_id = $1', [id])).rows; const pick = ids.length ? ls.filter((l) => ids.includes(l.product_id)) : ls; if (!pick.length || (ids.length && pick.length !== ids.length)) bad('product_ids'); if (new Set(pick.map((l) => l.unit)).size > 1) fail(409, 'mixed_units');
  const prov = str(b.province_code) || null; if (prov && !TH_PROVINCE_NAME[prov]) bad('province_code'); const raw = Array.isArray(b.steps) ? b.steps : []; if (!raw.length || raw.length > 5) bad('steps'); const steps = raw.map((s) => ({ qty: num(s && s.qty, 'steps', { above: true }), off: num(s && s.off, 'steps', { above: true, max: 60, dp: 1 }) })).sort((p, q) => p.qty - q.qty); if (steps.some((s, i) => i && (s.qty === steps[i - 1].qty || s.off <= steps[i - 1].off))) bad('steps'); if (steps[steps.length - 1].qty > pick.reduce((n, l) => n + l.qty, 0)) fail(409, 'target_over_stock');
  const close = new Date(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(str(b.close_at)) ? `${str(b.close_at)}:00+07:00` : NaN); if (Number.isNaN(+close) || close - Date.now() < HOUR || close > t.eta) bad('close_at');
  await c.query('INSERT INTO market.tail_group (tail_id, org_id, province_code, prices, unit, steps, close_at, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [id, me, prov, JSON.stringify(Object.fromEntries(pick.map((l) => [l.product_id, l.price]))), pick[0].unit, JSON.stringify(steps), close, x.actor]); await T().note(c, t, 'group_open', x.actor, { target: steps[0].qty });
}
/** ปิดกลุ่ม (ตู้ล็อกแล้ว) · force = ผู้ขายปิดก่อนเวลา ทำได้เมื่อครบเป้าแล้ว */
async function settle(c, t, g, actor) {
  const { qty } = await total(c, g.group_id); const step = stepAt(g, qty); await c.query(`UPDATE market.tail_group SET status = $2, result_qty = $3, result_off = $4, closed_at = now() WHERE group_id = $1`, [g.group_id, step ? 'met' : 'missed', qty, step ? step.off : null]); let n = 0;
  for (const s of (await c.query(`SELECT * FROM market.sale WHERE tail_group_id = $1 AND status IN ${LIVE} ORDER BY sale_id FOR UPDATE`, [g.group_id])).rows) {
    /* eslint-disable no-await-in-loop */
    n += 1; if (step) { for (const [pid, price] of Object.entries(g.prices)) await c.query('UPDATE market.sale_line SET unit_price = LEAST(unit_price, $3) WHERE sale_id = $1 AND product_id = $2', [s.sale_id, pid, cut(price, step.off)]); await S().bump(c, s); await S().say(c, s, 'group_met', actor, { reason: `ลด ${step.off}%` }); await S().notify(c, s, 'buyer', 'รวมซื้อครบเป้าแล้ว ได้ราคาใหม่', `${s.sale_no} ลด ${step.off}% ทุกรายการที่ร่วม`); if (s.status === 'confirmed') await S().settle(c, s, 'system'); continue; } // eslint-disable-line no-continue
    if (s.group_miss === 'cancel') { await T().drop(c, s, 'รวมซื้อไม่ครบเป้า', 'system'); await S().notify(c, s, 'buyer', 'รวมซื้อไม่ครบเป้า ยกเลิกให้แล้ว', `${s.sale_no} ตามที่คุณเลือกไว้ ยังไม่มีการจ่ายเงิน`); } else await S().notify(c, s, 'buyer', 'รวมซื้อไม่ครบเป้า', `${s.sale_no} ยังจองไว้ในราคาปกติตามที่คุณเลือกไว้`);
    /* eslint-enable no-await-in-loop */
  }
  await T().note(c, t, step ? 'group_met' : 'group_missed', actor, { qty, off: step ? step.off : 0, orders: n }); await T().tell(c, t, step ? 'รวมซื้อครบเป้า' : 'รวมซื้อไม่ครบเป้า', `ยอดรวม ${qty.toLocaleString('th-TH')} ${g.unit} จาก ${n} คำสั่งซื้อ`); return n;
}
const closeAll = async (c, t, actor) => { if (!(await ready(c))) return; for (const g of (await c.query(`${GROUP} WHERE g.tail_id = $1 AND g.status = 'open' FOR UPDATE`, [t.tail_id])).rows) await settle(c, t, g, actor); }; // eslint-disable-line no-await-in-loop
/** ผู้ขายยกเลิกตู้: คำสั่งซื้อถูกยกเลิกทางตู้แล้ว เหลือปิดกลุ่ม */
const cancelAll = async (c, id) => { if (await ready(c)) await c.query(`UPDATE market.tail_group SET status = 'cancelled', closed_at = now() WHERE tail_id = $1 AND status = 'open'`, [id]); };
async function closeNow(c, me, x, id, gid) { await needReady(c); const t = await T().tailOf(c, me, x, id); const g = isUuid(gid) ? (await c.query(`${GROUP} WHERE g.group_id = $1 AND g.tail_id = $2 FOR UPDATE`, [gid, id])).rows[0] : null; if (!g) fail(404, 'group_not_found'); if (g.status !== 'open') fail(409, 'group_closed'); if (g.close_at > new Date() && !stepAt(g, (await total(c, gid)).qty)) fail(409, 'target_not_met'); await settle(c, t, g, x.actor); }
/** ผู้ซื้อร่วมกลุ่ม = จองของในตู้เป็นคำสั่งซื้อของตัวเอง */
async function join(c, me, id, gid, b) {
  await needReady(c); if (isUuid(id)) await c.query('SELECT 1 FROM market.tail WHERE tail_id = $1 FOR SHARE', [id]); const g = isUuid(gid) ? (await c.query(`${GROUP} WHERE g.group_id = $1 AND g.tail_id = $2 FOR SHARE`, [gid, isUuid(id) ? id : null])).rows[0] : null; if (!g) fail(404, 'group_not_found'); if (g.status !== 'open' || g.close_at <= new Date()) fail(409, 'group_closed'); const miss = str(b.miss); if (!['cancel', 'normal'].includes(miss)) bad('miss');
  const lines = Array.isArray(b.lines) ? b.lines.filter((l) => l && str(l.qty)) : []; if (!lines.length || lines.some((l) => !(str(l.product_id) in g.prices))) bad('lines'); if ((await c.query(`SELECT 1 FROM market.sale WHERE tail_group_id = $1 AND buyer_type = $2 AND buyer_id = $3 AND status IN ${LIVE}`, [gid, me.type, me.id])).rowCount) fail(409, 'group_joined');
  const mode = str(b.mode) || 'pickup'; const br = (await c.query('SELECT branch_id FROM market.tail WHERE tail_id = $1', [id])).rows[0].branch_id; const q = await S().quote(c, me, { tail_id: id, lines: lines.map((l) => ({ product_id: str(l.product_id), branch_id: br, qty: l.qty })), modes: { [br]: mode }, deliver_to: b.deliver_to });
  if (g.province_code && !(mode !== 'pickup' && q.deliver_to && q.deliver_to.province_code === g.province_code)) fail(409, 'group_province', { province: TH_PROVINCE_NAME[g.province_code] });
  const r = await S().place(c, me, { quote_id: q.quote_id, note: b.note }); await c.query(`UPDATE market.sale SET tail_group_id = $2, group_miss = $3, tail_deal = 'group' WHERE sale_id = $1`, [r.sales[0].sale_id, gid, miss]); return { sale_id: r.sales[0].sale_id };
}
/** ออกจากกลุ่มก่อนปิด ไม่ต้องรอผู้ขายอนุมัติ (s ล็อกแล้ว) */
async function leave(c, s, actor) { if (!s.tail_group_id) fail(409, 'not_in_group'); const g = (await c.query(`${GROUP} WHERE g.group_id = $1 FOR SHARE`, [s.tail_group_id])).rows[0]; if (g.status !== 'open') fail(409, 'group_closed'); await T().drop(c, s, 'ผู้ซื้อออกจากการรวมซื้อ', actor); await S().notify(c, s, 'seller', 'ผู้ซื้อออกจากการรวมซื้อ', s.sale_no); }
const shape = (g, sum, mine = null) => ({ group_id: g.group_id, province: g.province_code ? TH_PROVINCE_NAME[g.province_code] : null, province_code: g.province_code, prices: g.prices, unit: g.unit, steps: g.steps.map((s) => ({ ...s, prices: Object.fromEntries(Object.entries(g.prices).map(([k, p]) => [k, cut(p, s.off)])) })), close_at: g.close_at, status: g.status, open: g.status === 'open' && g.close_at > new Date(), qty: g.status === 'open' ? sum.qty : Number(g.result_qty), off: g.result_off === null ? null : Number(g.result_off), buyers: sum.buyers, mine });
async function forTail(c, id, me = null) {
  if (!(await ready(c))) return []; const out = [];
  for (const g of (await c.query(`${GROUP} WHERE g.tail_id = $1 AND ($2 OR g.status <> 'cancelled') ORDER BY g.created_at`, [id, !me])).rows) { const own = me ? (await c.query(`SELECT s.sale_id, s.sale_no, sum(l.qty - l.dropped_qty)::float8 AS qty FROM market.sale s JOIN market.sale_line l USING (sale_id) WHERE s.tail_group_id = $1 AND s.buyer_type = $2 AND s.buyer_id = $3 AND s.status IN ${LIVE} GROUP BY 1, 2`, [g.group_id, me.type, me.id])).rows[0] || null : null; out.push(shape(g, await total(c, g.group_id), own)); } // eslint-disable-line no-await-in-loop
  return out;
}
const tick = async (c, id) => { if (!(await ready(c))) return 0; let n = 0; const t = (await c.query('SELECT * FROM market.tail WHERE tail_id = $1', [id])).rows[0]; for (const g of (await c.query(`${GROUP} WHERE g.tail_id = $1 AND g.status = 'open' AND g.close_at <= now() FOR UPDATE`, [id])).rows) { await settle(c, t, g, 'system'); n += 1; } return n; }; // eslint-disable-line no-await-in-loop
module.exports = { ready, deal, offers, flash, openGroup, closeNow, closeAll, cancelAll, join, leave, forTail, tick, cut, r3 };
