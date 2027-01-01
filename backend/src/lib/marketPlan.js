/**
 * ช่วงเวลาส่งและรอบส่งประจำ ช่วง 5 (grant_market_water_mk5.sql)
 *   slotFor() / board()   ช่วงเวลาส่งของสาขา: วันทำการ วันหยุด เวลาตัดรอบ และจำนวนที่ยังรับได้ (นับรอบประจำที่ยังไม่ตัดรอบด้วย)
 *   แผน: ผู้ซื้อตั้ง → ร้านรับและแจ้งค่าส่งต่อรอบ → ผู้ซื้อยืนยันถ้ามีค่าส่ง → ใช้งาน
 *   tick()   ถึงเวลาตัดรอบ สร้างคำสั่งซื้อรอบนั้นหนึ่งใบ (กุญแจ plan_id + round_date ในธุรกรรมเดียวกับคำสั่งซื้อ) · ราคาเกินเพดานหรือของไม่พอ = รอ ไม่สั่งแทน
 *            เลยเวลาส่งแล้วยังสั่งไม่ได้ = ตกรอบ ไม่ทบไปวันถัดไป
 *   ก่อนตัดรอบ: ข้าม พัก แก้จำนวน มีผลกับรอบในอนาคต · หลังตัดรอบ: ใช้ขั้นตอนของคำสั่งซื้อ
 *   ระบบไม่ตัดเงิน — ทุกรอบจ่ายตามเงื่อนไขของร้านเหมือนสั่งเอง
 * ลำดับการล็อก: แผน → รอบ → ช่วงเวลา → คำสั่งซื้อ → ล็อต
 */
const M = require('./marketCore');
const S = require('./marketSale');
const FM = require('./family');
const TK = require('./marketTank');
const TR = require('./marketTruck');
const OD = require('./orderDelivery');
const WN = require('./workNotify');
const { txn } = require('./logisticsCommon');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, num, text, isUuid } = M;
const DAY = 864e5; const iso = (d) => new Date(d).toISOString().slice(0, 10); const noon = (s) => new Date(`${s}T00:00:00Z`); const plus = (s, n) => iso(+noon(s) + n * DAY); const today = () => S.today();
const at = (date, hm) => new Date(`${date}T${hm}:00+07:00`);
const DOW = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
const thDay = (s) => `${DOW[noon(s).getUTCDay()]} ${noon(s).toLocaleDateString('th-TH', { timeZone: 'UTC', day: 'numeric', month: 'short' })}`;
const link = (p, to) => (to === 'seller' ? `/inputsupplier/market.html#plan=${p.plan_id}` : `/market.html#plan=${p.plan_id}`);
const tell = (c, p, to, title, body) => WN.add(c, to === 'seller' ? { org: p.seller_org_id } : WN.who(p.buyer_type, p.buyer_id), { kind: 'market_plan', id: p.plan_id }, title, `${p.plan_no} ${body}`.slice(0, 500), link(p, to));
const note = (c, p, action, actor, detail = {}) => M.log(c, { org: p.seller_org_id, branch: p.branch_id, subject: 'plan', id: p.plan_id, action, detail: { name: p.plan_no, ...detail }, actor });

// ------------------------------------------------------------------ ช่วงเวลา
const SLOT = `SELECT s.slot_id, s.branch_id, to_char(s.time_from, 'HH24:MI') AS time_from, to_char(s.time_to, 'HH24:MI') AS time_to, s.days, s.cutoff_min, s.capacity, s.active FROM market.slot s`;
const cutOf = (s, date) => new Date(+at(date, s.time_from) - s.cutoff_min * 60e3);
/** วันส่งของแผนตามกติกา (ไม่ดูข้ามหรือพัก) */
function due(p, date) {
  if (date < p.starts_on || (p.ends_on && date > p.ends_on)) return false; const d = noon(date); if (p.freq === 'daily') return true; if (p.freq === 'weekly') return p.weekdays.includes(d.getUTCDay());
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); const n = d.getUTCDate(); return n === p.month_day || (p.month_day > last && p.short_month === 'last' && n === last);
}
const paused = (p, date) => Boolean(p.pause_from && date >= p.pause_from && (!p.pause_until || date <= p.pause_until));
/** รอบถัดไปตั้งแต่วันที่กำหนด: ตรงกติกาแผนและร้านเปิดช่วงนั้น */
function nextDate(p, slot, from) { let d = from < p.starts_on ? p.starts_on : from; for (let i = 0; i < 800; i += 1, d = plus(d, 1)) { if (p.ends_on && d > p.ends_on) return null; if (due(p, d) && slot.days.includes(noon(d).getUTCDay())) return d; } return null; }
const PLAN = `SELECT p.*, to_char(p.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(p.ends_on, 'YYYY-MM-DD') AS ends_on, to_char(p.pause_from, 'YYYY-MM-DD') AS pause_from, to_char(p.pause_until, 'YYYY-MM-DD') AS pause_until, to_char(p.next_date, 'YYYY-MM-DD') AS next_date, p.shipping_fee::float8 AS shipping_fee FROM market.plan p`;
/** จำนวนที่จองแล้วต่อวันของช่วงเวลา: คำสั่งซื้อจริง + รอบประจำที่ยังไม่ตัดรอบ */
async function booked(c, slot, dates) {
  const n = new Map(dates.map((d) => [d, 0])); if (slot.capacity === null || !dates.length) return n;
  for (const r of (await c.query(`SELECT to_char(deliver_date, 'YYYY-MM-DD') AS d, count(*)::int AS n FROM market.sale WHERE slot_id = $1 AND deliver_date = ANY($2::date[]) AND status IN ('placed', 'priced', 'confirmed', 'completed') GROUP BY 1`, [slot.slot_id, dates])).rows) n.set(r.d, r.n);
  const plans = (await c.query(`${PLAN} WHERE p.slot_id = $1 AND p.status = 'active'`, [slot.slot_id])).rows; const done = new Set((await c.query(`SELECT r.plan_id || '|' || to_char(r.round_date, 'YYYY-MM-DD') AS k FROM market.plan_round r JOIN market.plan p USING (plan_id) WHERE p.slot_id = $1 AND r.round_date = ANY($2::date[]) AND r.status IN ('skipped', 'ordered', 'missed')`, [slot.slot_id, dates])).rows.map((r) => r.k));
  for (const d of dates) for (const p of plans) if (due(p, d) && !paused(p, d) && !done.has(`${p.plan_id}|${d}`)) n.set(d, n.get(d) + 1); return n;
}
/** ตรวจช่วงเวลาที่เลือก · plan = สร้างจากรอบประจำ (ที่นั่งกันไว้แล้ว และถึงเวลาตัดรอบพอดี) */
async function slotFor(c, branchId, v, { lock = false, plan = false } = {}) {
  const id = str(v && v.slot_id); const date = str(v && v.date); if (!isUuid(id)) bad('slot'); if (!M.isDate(date)) bad('deliver_date'); const s = (await c.query(`${SLOT} WHERE s.slot_id = $1 AND s.branch_id = $2 AND s.active ${lock ? 'FOR UPDATE' : ''}`, [id, branchId])).rows[0]; if (!s) fail(409, 'slot_closed', { reason: 'gone' });
  const out = { slot_id: id, date, from: at(date, s.time_from), to: at(date, s.time_to), label: `${s.time_from}–${s.time_to} น.` }; if (!s.days.includes(noon(date).getUTCDay())) fail(409, 'slot_closed', { reason: 'not_open' }); const off = (await c.query('SELECT reason FROM market.day_off WHERE branch_id = $1 AND off_date = $2', [branchId, date])).rows[0]; if (off) fail(409, 'slot_closed', { reason: 'day_off', note: off.reason });
  if (plan) { if (out.to <= new Date()) fail(409, 'slot_closed', { reason: 'cutoff' }); return out; } if (cutOf(s, date) <= new Date()) fail(409, 'slot_closed', { reason: 'cutoff' }); if (date > plus(today(), 60)) bad('deliver_date');
  if (s.capacity !== null && (await booked(c, s, [date])).get(date) >= s.capacity) fail(409, 'slot_closed', { reason: 'full' }); return out;
}
/** ตารางช่วงเวลาที่เลือกได้ */
async function board(c, branchId, days = 14) {
  const slots = (await c.query(`${SLOT} WHERE s.branch_id = $1 AND s.active ORDER BY s.time_from`, [branchId])).rows; if (!slots.length) return { slots: [], days: [] };
  const dates = Array.from({ length: days }, (_, i) => plus(today(), i)); const off = new Map((await c.query(`SELECT to_char(off_date, 'YYYY-MM-DD') AS d, reason FROM market.day_off WHERE branch_id = $1 AND off_date = ANY($2::date[])`, [branchId, dates])).rows.map((r) => [r.d, r.reason])); const use = new Map(); for (const s of slots) use.set(s.slot_id, await booked(c, s, dates)); // eslint-disable-line no-await-in-loop
  return { slots, days: dates.map((d) => ({ date: d, off: off.get(d) || null, slots: off.has(d) ? [] : slots.filter((s) => s.days.includes(noon(d).getUTCDay()) && cutOf(s, d) > new Date()).map((s) => ({ slot_id: s.slot_id, time_from: s.time_from, time_to: s.time_to, cutoff: cutOf(s, d), left: s.capacity === null ? null : Math.max(s.capacity - use.get(s.slot_id).get(d), 0) })) })).filter((d) => d.off || d.slots.length) };
}
async function saveSlot(c, br, id, b) {
  const hm = (k) => { const v = str(b[k]); if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) bad(k); return v; }; const from = hm('time_from'); const to = hm('time_to'); if (to <= from) bad('time_to'); const days = Array.isArray(b.days) ? [...new Set(b.days.map(Number))].sort() : []; if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) bad('days');
  const v = [from, to, days, Math.round(num(b.cutoff_hours ?? 12, 'cutoff_hours', { max: 168, dp: 1 }) * 60), num(b.capacity, 'capacity', { min: 1, max: 100000, dp: 0, required: false }), b.active !== false];
  if (!id) { if ((await c.query('SELECT count(*)::int AS n FROM market.slot WHERE branch_id = $1', [br.branch_id])).rows[0].n >= 30) fail(409, 'slot_limit', { max: 30 }); await c.query('INSERT INTO market.slot (branch_id, time_from, time_to, days, cutoff_min, capacity, active) VALUES ($1, $2, $3, $4, $5, $6, $7)', [br.branch_id, ...v]); return; }
  const old = isUuid(id) ? (await c.query(`${SLOT} WHERE s.slot_id = $1 AND s.branch_id = $2 FOR UPDATE`, [id, br.branch_id])).rows[0] : null; if (!old) fail(404, 'slot_not_found'); const plans = (await c.query(`${PLAN} WHERE p.slot_id = $1 AND p.status = 'active' ORDER BY p.plan_id FOR UPDATE`, [id])).rows; if (!v[5] && plans.length) fail(409, 'slot_used', { plans: plans.length });
  await c.query('UPDATE market.slot SET time_from = $2, time_to = $3, days = $4, cutoff_min = $5, capacity = $6, active = $7, updated_at = now() WHERE slot_id = $1', [id, ...v]); const s = (await c.query(`${SLOT} WHERE s.slot_id = $1`, [id])).rows[0];
  for (const p of plans) { await advance(c, p, s, p.next_date || today()); if (old.time_from !== from || old.time_to !== to || old.days.join() !== days.join()) await tell(c, p, 'buyer', 'ร้านเปลี่ยนช่วงเวลาส่ง', `รอบส่งประจำเป็น ${from}–${to} น. วัน${days.map((d) => DOW[d]).join(' ')}`); } // eslint-disable-line no-await-in-loop
}
async function dayOff(c, br, b, actor) {
  const d = str(b.date); if (!M.isDate(d) || d < today()) bad('date'); if (b.open === true) { await c.query('DELETE FROM market.day_off WHERE branch_id = $1 AND off_date = $2', [br.branch_id, d]); return; } const why = text(b.reason, 'reason', 2, 200);
  const r = await c.query('INSERT INTO market.day_off (branch_id, off_date, reason, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT (branch_id, off_date) DO NOTHING RETURNING off_date', [br.branch_id, d, why, actor]); if (!r.rowCount) return;
  for (const p of (await c.query(`${PLAN} JOIN market.slot s USING (slot_id) WHERE p.branch_id = $1 AND p.status = 'active' AND extract(dow FROM $2::date)::int = ANY(s.days)`, [br.branch_id, d])).rows) if (due(p, d) && !paused(p, d)) await tell(c, p, 'buyer', 'ร้านหยุด ไม่มีรอบส่ง', `วัน${thDay(d)} — ${why}`); // eslint-disable-line no-await-in-loop
}

// ------------------------------------------------------------------ แผน
const slotRow = async (c, id) => (await c.query(`${SLOT} WHERE s.slot_id = $1`, [id])).rows[0];
async function advance(c, p, s, from) { const d = p.status === 'active' ? nextDate(p, s, from) : null; await c.query('UPDATE market.plan SET next_date = $2, next_cut = $3 WHERE plan_id = $1', [p.plan_id, d, d ? cutOf(s, d) : null]); return d; }
/** รอบแรกที่ยังแก้ได้ (ยังไม่ตัดรอบ) */
function firstOpen(p, s, from = today()) { let d = nextDate(p, s, from); while (d && cutOf(s, d) <= new Date()) d = nextDate(p, s, plus(d, 1)); return d; }
const setRound = (c, p, date, status, x = {}) => c.query(`INSERT INTO market.plan_round (plan_id, round_date, status, why, detail, sale_id) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (plan_id, round_date) DO UPDATE SET status = $3, why = $4, detail = $5, sale_id = $6, updated_at = now()`, [p.plan_id, date, status, x.why || null, x.detail ? JSON.stringify(x.detail) : null, x.sale || null]);
async function readPlan(c, buyer, b) {
  const branch = str(b.branch_id); const br = isUuid(branch) ? (await c.query(`SELECT b.*, o.org_name FROM market.branch b JOIN identity.organization o USING (org_id) WHERE b.branch_id = $1 AND b.status = 'active'`, [branch])).rows[0] : null; if (!br) fail(404, 'branch_not_found'); if (buyer.type === 'organization' && buyer.id === br.org_id) fail(409, 'own_product');
  const slot = isUuid(str(b.slot_id)) ? (await c.query(`${SLOT} WHERE s.slot_id = $1 AND s.branch_id = $2 AND s.active`, [str(b.slot_id), branch])).rows[0] : null; if (!slot) bad('slot'); const mode = str(b.mode) || 'seller_delivers'; if (!['pickup', 'seller_delivers'].includes(mode)) bad('mode'); const who = str(b.recipient_id) ? await FM.recipientFor(c, buyer, b.recipient_id) : null; if (who && mode !== 'seller_delivers') bad('mode');
  let to = null; if (mode !== 'pickup') { const at0 = who ? FM.place(who) : b.deliver_to || {}; to = OD.cleanPlace(at0); const pv = S.ISO[to.province]; if (!pv) fail(400, 'invalid_delivery', { field: 'province' }); to.province_code = pv; to.note = text(at0.note, 'note', 0, 300); if (br.province_code !== pv && !br.service_provinces.includes(pv)) fail(409, 'out_of_area', { branch_name: br.name, province: to.province }); }
  const freq = str(b.freq); if (!['daily', 'weekly', 'monthly'].includes(freq)) bad('freq'); const wd = freq === 'weekly' ? [...new Set((Array.isArray(b.weekdays) ? b.weekdays : []).map(Number))].sort() : []; if (freq === 'weekly' && (!wd.length || wd.some((d) => !Number.isInteger(d) || d < 0 || d > 6))) bad('weekdays'); const md = freq === 'monthly' ? num(b.month_day, 'month_day', { min: 1, max: 31, dp: 0 }) : null; const sm = str(b.short_month) || 'last'; if (!['skip', 'last'].includes(sm)) bad('short_month');
  const s = str(b.starts_on); if (!M.isDate(s) || s < today() || s > plus(today(), 180)) bad('starts_on'); const e = str(b.ends_on) || null; if (e && (!M.isDate(e) || e < s)) bad('ends_on'); const p = { buyer_type: buyer.type, buyer_id: buyer.id, seller_org_id: br.org_id, branch_id: branch, slot_id: slot.slot_id, mode, deliver_to: to, freq, weekdays: wd, month_day: md, short_month: sm, starts_on: s, ends_on: e, note: text(b.note, 'note', 0, 300), ...(who ? { recipient_id: who.recipient_id } : {}) };
  return { p, slot, br, lines: await readLines(c, buyer, branch, b.lines) };
}
async function readLines(c, buyer, branch, v) {
  const list = Array.isArray(v) ? v : []; if (!list.length || list.length > 30) bad('lines'); const seen = new Set(); const out = [];
  for (const x of list) {
    /* eslint-disable no-await-in-loop */
    const id = str(x && x.product_id); if (!isUuid(id) || seen.has(id)) bad('lines'); seen.add(id); const r = (await c.query(`SELECT p.name, p.unit, p.fuel_type, pb.min_qty::float8 AS min, pb.step_qty::float8 AS step, pb.max_qty::float8 AS max, ${M.BLOCK_SQL} AS why FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code WHERE pb.product_id = $1 AND pb.branch_id = $2`, [id, branch])).rows[0];
    if (r && r.fuel_type) fail(409, 'fuel_pickup_only', { name: r.name }); if (!r || r.why.some((w) => w !== 'out_of_stock') || !(await FM.mayBuy(c, buyer, id, branch))) fail(409, 'lines_unavailable', { problems: [{ product_id: id, name: r && !r.why.includes('category_closed') ? r.name : undefined, why: ['unavailable'] }] }); const qty = num(x.qty, 'qty', { above: true }); const n = (qty - r.min) / r.step; if (qty < r.min || (r.max !== null && qty > r.max) || Math.abs(n - Math.round(n)) > 1e-6) fail(409, 'lines_unavailable', { problems: [{ product_id: id, name: r.name, unit: r.unit, min_qty: r.min, step_qty: r.step, max_qty: r.max, why: [qty < r.min ? 'below_min' : r.max !== null && qty > r.max ? 'above_max' : 'bad_step'] }] });
    const price = await M.priceFor(c, { productId: id, branchId: branch, qty, buyer }); if (!price) fail(409, 'lines_unavailable', { problems: [{ product_id: id, name: r.name, why: ['no_price'] }] }); const ceiling = num(x.ceiling, 'ceiling', { above: true, dp: 2, max: 1e9, required: false }) ?? price.unit_price; if (ceiling < price.unit_price) bad('ceiling', { price: price.unit_price, name: r.name });
    out.push({ product_id: id, qty, ceiling, name: r.name, unit: r.unit, unit_price: price.unit_price, amount: price.amount });
    /* eslint-enable no-await-in-loop */
  }
  return out;
}
/** วันส่งจริงครั้งถัดไป พร้อมเวลาตัดรอบและสถานะ */
async function upcoming(c, p, slot, n = 3) {
  const out = []; let d = nextDate(p, slot, today()); const rounds = p.plan_id ? new Map((await c.query(`SELECT to_char(round_date, 'YYYY-MM-DD') AS d, status, qty, why, detail, ok_price, sale_id FROM market.plan_round WHERE plan_id = $1 AND round_date >= $2`, [p.plan_id, today()])).rows.map((r) => [r.d, r])) : new Map(); const off = new Map((await c.query(`SELECT to_char(off_date, 'YYYY-MM-DD') AS d, reason FROM market.day_off WHERE branch_id = $1 AND off_date >= $2`, [p.branch_id, today()])).rows.map((r) => [r.d, r.reason]));
  while (d && out.length < n) { const r = rounds.get(d); const cut = cutOf(slot, d); const gone = at(d, slot.time_to) <= new Date(); if (!gone && !(cut <= new Date() && !r)) out.push({ date: d, label: thDay(d), from: at(d, slot.time_from), to: at(d, slot.time_to), cutoff: cut, editable: cut > new Date() && (!r || ['planned', 'skipped'].includes(r.status)), status: r && r.status !== 'planned' ? r.status : off.has(d) ? 'off' : paused(p, d) ? 'paused' : 'open', why: r ? r.why : off.get(d) || null, detail: r ? r.detail : null, qty: r && r.qty, sale_id: r ? r.sale_id : null }); d = nextDate(p, slot, plus(d, 1)); }
  return out;
}
async function preview(c, buyer, b) { const { p, slot, br, lines } = await readPlan(c, buyer, b); const rounds = await upcoming(c, p, slot, 3); if (!rounds.length) fail(409, 'no_round'); return { seller: br.org_name, branch_name: br.name, pay_when: br.pay_when, lines, goods: Math.round(lines.reduce((n, l) => n + l.amount, 0) * 100) / 100, rounds, diet: p.recipient_id ? await FM.dietCheck(c, p.recipient_id, lines.map((l) => l.product_id)) : [] }; }
async function create(c, buyer, b) {
  const { p, slot, lines } = await readPlan(c, buyer, b); if (!firstOpen(p, slot)) fail(409, 'no_round'); if ((await c.query(`SELECT count(*)::int AS n FROM market.plan WHERE buyer_type = $1 AND buyer_id = $2 AND status IN ('asked', 'priced', 'active')`, [buyer.type, buyer.id])).rows[0].n >= 50) fail(409, 'plan_limit', { max: 50 }); const okd = p.recipient_id ? await FM.dietGate(c, p.recipient_id, lines.map((l) => l.product_id), b.diet_ok) : []; if (okd.length) p.diet_ok = okd;
  const k = Object.keys(p); const r = (await c.query(`INSERT INTO market.plan (buyer_name, ${k.join(', ')}) VALUES ($1, ${k.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING *`, [buyer.name, ...k.map((x) => (x === 'deliver_to' && p[x] ? JSON.stringify(p[x]) : p[x]))])).rows[0]; for (const l of lines) await c.query('INSERT INTO market.plan_line (plan_id, product_id, qty, ceiling) VALUES ($1, $2, $3, $4)', [r.plan_id, l.product_id, l.qty, l.ceiling]); // eslint-disable-line no-await-in-loop
  await note(c, r, 'created', S.buyerActor(buyer)); await tell(c, r, 'seller', 'มีผู้ซื้อขอรอบส่งประจำ', `จาก ${buyer.name} — ตรวจแล้วรับหรือไม่รับ`); return r.plan_id;
}
const lockPlan = async (c, id, where, args) => (isUuid(id) ? (await c.query(`${PLAN} WHERE p.plan_id = $1 AND ${where} FOR UPDATE OF p`, [id, ...args])).rows[0] : null) || fail(404, 'plan_not_found');
const forBuyer = (c, id, b) => lockPlan(c, id, 'p.buyer_type = $2 AND p.buyer_id = $3', [b.type, b.id]);
const forSeller = (c, id, me, x) => lockPlan(c, id, 'p.seller_org_id = $2 AND ($3::uuid[] IS NULL OR p.branch_id = ANY($3::uuid[]))', [me, x.branches]);
const needs = (p, ...st) => { if (!st.includes(p.status)) fail(409, 'wrong_status', { status: p.status }); };
const bump = (c, p, set, args = []) => c.query(`UPDATE market.plan SET version = version + 1, updated_at = now(), ${set} WHERE plan_id = $1`, [p.plan_id, ...args]);
async function activate(c, p, actor) { await bump(c, p, `status = 'active'`); const s = await slotRow(c, p.slot_id); const first = firstOpen(p, s); await advance(c, { ...p, status: 'active' }, s, first || today()); await note(c, p, 'active', actor); return first; }
async function accept(c, p, b, actor) {
  needs(p, 'asked'); const fee = p.mode === 'pickup' ? 0 : num(b.shipping_fee ?? 0, 'shipping_fee', { dp: 2, max: 1e6 }); await bump(c, p, 'shipping_fee = $2', [fee]); if (fee > 0) { await bump(c, p, `status = 'priced'`); await note(c, p, 'priced', actor, { amount: fee }); await tell(c, p, 'buyer', 'ร้านรับรอบส่งประจำ รอคุณยืนยันค่าส่ง', `ค่าส่งรอบละ ${fee.toLocaleString('th-TH')} บาท`); return; }
  const d = await activate(c, p, actor); await tell(c, p, 'buyer', 'ร้านรับรอบส่งประจำแล้ว', d ? `รอบแรกวัน${thDay(d)}` : '');
}
async function agree(c, p, actor) { needs(p, 'priced'); const d = await activate(c, p, actor); await tell(c, p, 'seller', 'ผู้ซื้อยืนยันรอบส่งประจำแล้ว', d ? `รอบแรกวัน${thDay(d)}` : ''); }
async function end(c, p, side, b, actor) {
  needs(p, 'asked', 'priced', 'active'); const why = text(b.reason, 'reason', side === 'seller' ? 3 : 0, 300); await c.query(`UPDATE market.plan_round SET status = 'skipped', why = 'ended', updated_at = now() WHERE plan_id = $1 AND status = 'waiting'`, [p.plan_id]); await bump(c, p, `status = $2, closed_reason = $3, next_date = NULL, next_cut = NULL`, [side === 'seller' && p.status === 'asked' ? 'declined' : 'ended', why]); await note(c, p, 'ended', actor, { reason: why, side });
  await tell(c, p, side === 'seller' ? 'buyer' : 'seller', side === 'seller' ? (p.status === 'asked' ? 'ร้านไม่รับรอบส่งประจำ' : 'ร้านเลิกรอบส่งประจำ') : 'ผู้ซื้อเลิกรอบส่งประจำ', why || 'คำสั่งซื้อที่ตัดรอบแล้วยังต้องส่ง');
}
const roundDay = async (c, p, b, statuses) => { needs(p, 'active'); const d = str(b.date); if (!M.isDate(d)) bad('date'); const s = await slotRow(c, p.slot_id); if (!due(p, d) || !s.days.includes(noon(d).getUTCDay())) fail(409, 'not_a_round'); const r = (await c.query('SELECT * FROM market.plan_round WHERE plan_id = $1 AND round_date = $2 FOR UPDATE', [p.plan_id, d])).rows[0]; if (cutOf(s, d) <= new Date() || (r && !statuses.includes(r.status))) fail(409, 'round_cut', { sale_id: r && r.sale_id }); return { d, r }; };
async function skip(c, p, b, actor) {
  const { d, r } = await roundDay(c, p, b, ['planned', 'skipped']); if (b.undo === true) { if (r && r.status === 'skipped') { if (r.qty) await c.query(`UPDATE market.plan_round SET status = 'planned', why = NULL, updated_at = now() WHERE plan_id = $1 AND round_date = $2`, [p.plan_id, d]); else await c.query('DELETE FROM market.plan_round WHERE plan_id = $1 AND round_date = $2', [p.plan_id, d]); } await note(c, p, 'unskipped', actor, { date: d }); return; }
  await setRound(c, p, d, 'skipped', { why: 'buyer' }); await note(c, p, 'skipped', actor, { date: d }); await tell(c, p, 'seller', 'ผู้ซื้อข้ามรอบส่ง', `วัน${thDay(d)}`);
}
/** จำนวนเฉพาะรอบเดียว */
async function onlyOnce(c, p, buyer, b, actor) {
  const { d } = await roundDay(c, p, b, ['planned']); const now = (await c.query('SELECT product_id, qty::float8 AS qty, ceiling::float8 AS ceiling FROM market.plan_line WHERE plan_id = $1', [p.plan_id])).rows; const list = Array.isArray(b.lines) ? b.lines : []; const q = {}; for (const x of list) { const l = now.find((z) => z.product_id === str(x && x.product_id)) || bad('lines'); q[l.product_id] = num(x.qty, 'qty'); } if (!list.length) bad('lines'); if (now.every((l) => (q[l.product_id] ?? l.qty) === 0)) fail(400, 'use_skip');
  const keep = now.filter((l) => (q[l.product_id] ?? l.qty) > 0).map((l) => ({ product_id: l.product_id, qty: q[l.product_id] ?? l.qty, ceiling: 1e9 })); await readLines(c, buyer, p.branch_id, keep);
  await c.query(`INSERT INTO market.plan_round (plan_id, round_date, status, qty) VALUES ($1, $2, 'planned', $3) ON CONFLICT (plan_id, round_date) DO UPDATE SET qty = $3, updated_at = now()`, [p.plan_id, d, JSON.stringify(q)]); await note(c, p, 'round_qty', actor, { date: d }); await tell(c, p, 'seller', 'ผู้ซื้อแก้จำนวนเฉพาะรอบ', `วัน${thDay(d)}`);
}
/** แก้แผนตั้งแต่รอบถัดไปที่ยังไม่ตัดรอบ · ที่อยู่ ช่วงเวลา และวิธีรับของ ต้องตั้งแผนใหม่เพราะร้านต้องแจ้งค่าส่งใหม่ */
async function edit(c, p, buyer, b, actor) {
  needs(p, 'asked', 'priced', 'active'); const s = await slotRow(c, p.slot_id); const n = { ...p }; if (b.lines !== undefined) { const lines = await readLines(c, buyer, p.branch_id, b.lines); if (p.recipient_id) { const okd = await FM.dietGate(c, p.recipient_id, lines.map((l) => l.product_id), [...(p.diet_ok || []), ...(Array.isArray(b.diet_ok) ? b.diet_ok : [])]); if (okd.length) await c.query('UPDATE market.plan SET diet_ok = $2 WHERE plan_id = $1', [p.plan_id, okd]); } await c.query('DELETE FROM market.plan_line WHERE plan_id = $1', [p.plan_id]); for (const l of lines) await c.query('INSERT INTO market.plan_line (plan_id, product_id, qty, ceiling) VALUES ($1, $2, $3, $4)', [p.plan_id, l.product_id, l.qty, l.ceiling]); } // eslint-disable-line no-await-in-loop
  if (b.weekdays !== undefined && p.freq === 'weekly') { n.weekdays = [...new Set((Array.isArray(b.weekdays) ? b.weekdays : []).map(Number))].sort(); if (!n.weekdays.length || n.weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) bad('weekdays'); } if (b.month_day !== undefined && p.freq === 'monthly') n.month_day = num(b.month_day, 'month_day', { min: 1, max: 31, dp: 0 });
  if (b.ends_on !== undefined) { n.ends_on = str(b.ends_on) || null; if (n.ends_on && (!M.isDate(n.ends_on) || n.ends_on < p.starts_on || n.ends_on < today())) bad('ends_on'); } const first = firstOpen(n, s); if (!first && !n.ends_on) fail(409, 'no_round');
  await bump(c, p, 'weekdays = $2, month_day = $3, ends_on = $4', [n.weekdays, n.month_day, n.ends_on]); if (p.status === 'active') await advance(c, n, s, first || plus(today(), 1)); await note(c, p, 'edited', actor); await tell(c, p, 'seller', 'ผู้ซื้อแก้รอบส่งประจำ', first ? `มีผลตั้งแต่วัน${thDay(first)}` : ''); return first;
}
async function pause(c, p, side, b, actor) {
  needs(p, 'active'); const s = await slotRow(c, p.slot_id); const open = firstOpen(p, s); const from = str(b.from) || open || today(); if (!M.isDate(from) || (open && from < open)) bad('from', { first: open }); const until = str(b.until) || null; if (until && (!M.isDate(until) || until < from)) bad('until'); await bump(c, p, 'pause_from = $2, pause_until = $3', [from, until]);
  const still = (await c.query(`SELECT count(*)::int AS n FROM market.sale WHERE plan_id = $1 AND status IN ('placed', 'priced', 'confirmed')`, [p.plan_id])).rows[0].n; await note(c, p, 'paused', actor, { from, until }); await tell(c, p, side === 'buyer' ? 'seller' : 'buyer', side === 'buyer' ? 'ผู้ซื้อพักรอบส่งประจำ' : 'ร้านพักรอบส่งประจำ', `ตั้งแต่วัน${thDay(from)}${until ? ` ถึงวัน${thDay(until)}` : ''}${still ? ` · คำสั่งซื้อที่ตัดรอบแล้ว ${still} ใบยังต้องส่ง` : ''}`); return { first: from, still };
}
async function resume(c, p, side, actor) { needs(p, 'active'); if (!p.pause_from) fail(409, 'not_paused'); await bump(c, p, 'pause_from = NULL, pause_until = NULL'); const s = await slotRow(c, p.slot_id); const first = firstOpen(p, s); await advance(c, { ...p, pause_from: null }, s, first || today()); await note(c, p, 'resumed', actor); await tell(c, p, side === 'buyer' ? 'seller' : 'buyer', 'รอบส่งประจำกลับมาแล้ว', first ? `รอบแรกวัน${thDay(first)}` : ''); return first; }
/** ผู้ซื้อยอมราคาที่เกินเพดานเฉพาะรอบ แล้วสั่งทันที */
async function okPrice(c, p, b, actor) {
  needs(p, 'active'); const d = str(b.date); const r = M.isDate(d) ? (await c.query('SELECT * FROM market.plan_round WHERE plan_id = $1 AND round_date = $2 FOR UPDATE', [p.plan_id, d])).rows[0] : null; if (!r || r.status !== 'waiting' || !['price', 'budget', 'diet'].includes(r.why)) fail(409, 'round_not_waiting'); if (b.ok !== true) { await setRound(c, p, d, 'skipped', { why: r.why }); await note(c, p, 'skipped', actor, { date: d }); return; }
  if (r.why === 'diet') { const w = await FM.dietCheck(c, p.recipient_id, (await c.query('SELECT product_id FROM market.plan_line WHERE plan_id = $1', [p.plan_id])).rows.map((l) => l.product_id)); const no = w.filter((z) => z.state === 'no'); if (no.length) fail(409, 'diet_blocked', { items: no }); p.diet_ok = w.map((z) => z.key); await c.query('UPDATE market.plan SET diet_ok = $2, updated_at = now() WHERE plan_id = $1', [p.plan_id, p.diet_ok]); await tryRound(c, p, d); return; }
  if (r.why === 'budget') { await c.query('UPDATE market.plan_round SET budget_ok = true WHERE plan_id = $1 AND round_date = $2', [p.plan_id, d]); await tryRound(c, p, d); return; }
  await c.query('UPDATE market.plan_round SET ok_price = $3 WHERE plan_id = $1 AND round_date = $2', [p.plan_id, d, JSON.stringify(Object.fromEntries((r.detail.lines || []).map((l) => [l.product_id, l.price])))]); await tryRound(c, p, d); const now = (await c.query('SELECT status, why FROM market.plan_round WHERE plan_id = $1 AND round_date = $2', [p.plan_id, d])).rows[0]; if (now.status !== 'ordered' && now.why === 'price') fail(409, 'price_moved');
}

// ------------------------------------------------------------------ สร้างคำสั่งซื้อของรอบ
const WAIT = { diet: 'มีสินค้าที่อาจไม่เหมาะกับผู้รับ', budget: 'เกินงบของผู้รับเดือนนี้', limit: 'เกินวงเงินของบัญชีที่ยืนยันแค่เบอร์', recipient: 'ผู้รับขอหยุดรับหรือยังไม่ยินยอม', price: 'ราคาเกินเพดานที่ตั้งไว้', stock: 'ของไม่พอ', slot: 'ช่วงเวลาส่งไม่เปิด', product: 'สินค้าหยุดขายชั่วคราว', buyer: 'บัญชีผู้ซื้อยังสั่งซื้อไม่ได้' };
/** ข้อมูลอาหารที่ผู้รับแพ้ไม่ส่งให้ร้าน แม้แต่เหตุผลของรอบที่รอ */
const sellerWhy = (why) => (why === 'diet' ? 'ผู้ซื้อยังไม่ยืนยันรอบนี้' : WAIT[why]);
async function buyerNow(c, p) {
  if (p.buyer_type === 'member') { try { return await FM.memberBuyer(c, p.buyer_id); } catch (e) { if (e && e.body) return null; throw e; } }
  const w = p.buyer_type === 'farmer' ? (await c.query('SELECT full_name AS name, status FROM identity.farmer WHERE farmer_id = $1', [p.buyer_id])).rows[0] : (await c.query('SELECT org_name AS name, kyb_status FROM identity.organization WHERE org_id = $1', [p.buyer_id])).rows[0]; if (!w || ['suspended', 'closed'].includes(w.status) || (p.buyer_type === 'organization' && w.kyb_status !== 'Verified')) return null; return { type: p.buyer_type, id: p.buyer_id, name: w.name };
}
/** ของของรอบ: จำนวนเฉพาะรอบ และของแทนที่ผู้ซื้อยืนยันแล้ว */
async function roundLines(c, p, r) {
  const rows = (await c.query('SELECT l.product_id, l.qty::float8 AS qty, l.ceiling::float8 AS ceiling, p.name, p.unit FROM market.plan_line l JOIN market.product p USING (product_id) WHERE l.plan_id = $1 ORDER BY p.name', [p.plan_id])).rows; const subs = (r && r.subs) || {}; const ids = Object.values(subs).map((x) => x.product_id); const T = new Map(ids.length ? (await c.query('SELECT product_id, name, unit FROM market.product WHERE product_id = ANY($1::uuid[])', [ids])).rows.map((x) => [x.product_id, x]) : []);
  return rows.map((l) => { const x = subs[l.product_id]; return x ? { ...l, ...T.get(x.product_id), qty: Number(x.qty), ceiling: Number(x.price), instead: l.name } : { ...l, qty: (r && r.qty && r.qty[l.product_id]) ?? l.qty }; }).filter((l) => l.qty > 0);
}
/** แผนล็อกแล้ว · สำเร็จ = รอบเป็น ordered พร้อมเลขคำสั่งซื้อ · ไม่สำเร็จ = waiting พร้อมเหตุผล */
async function tryRound(c, p, date) {
  const old = (await c.query('SELECT * FROM market.plan_round WHERE plan_id = $1 AND round_date = $2 FOR UPDATE', [p.plan_id, date])).rows[0]; if (old && ['ordered', 'skipped', 'missed'].includes(old.status)) return old.status; const slot = await slotRow(c, p.slot_id);
  if (at(date, slot.time_to) <= new Date()) { await setRound(c, p, date, 'missed', { why: old && old.why, detail: old && old.detail }); for (const to of ['buyer', 'seller']) await tell(c, p, to, 'รอบส่งนี้ไม่มีคำสั่งซื้อ', `วัน${thDay(date)}${old && WAIT[old.why] ? ` เพราะ${to === 'seller' ? sellerWhy(old.why) : WAIT[old.why]}` : ''} ระบบไม่ทบไปรอบถัดไป`); return 'missed'; } // eslint-disable-line no-await-in-loop
  let lines = await roundLines(c, p, old); const left = []; let why = null; let detail = null; let saleId = null; const buyer = await buyerNow(c, p);
  for (let go = 0; go < 3; go += 1) {
  why = null; detail = null; saleId = null; await c.query('SAVEPOINT round'); // eslint-disable-line no-await-in-loop
  /* eslint-disable no-await-in-loop, no-loop-func */
  try {
    if (!buyer) fail(409, 'buyer'); if (p.recipient_id) await FM.dietGate(c, p.recipient_id, lines.map((l) => l.product_id), p.diet_ok); const q = await S.quote(c, buyer, { lines: lines.map((l) => ({ product_id: l.product_id, branch_id: p.branch_id, qty: l.qty })), modes: { [p.branch_id]: p.mode }, deliver_to: p.deliver_to || undefined, slots: { [p.branch_id]: { slot_id: p.slot_id, date } }, ...(p.recipient_id ? { recipient_id: p.recipient_id } : {}) }, { plan: p });
    const high = q.groups[0].lines.map((l) => { const x = lines.find((z) => z.product_id === l.product_id); return { product_id: l.product_id, name: l.name, unit: l.unit, price: l.unit_price, ceiling: Math.max(x.ceiling, Number((old && old.ok_price && old.ok_price[l.product_id]) || 0)) }; }).filter((l) => l.price > l.ceiling); if (high.length) fail(409, 'price', { lines: high });
    saleId = (await S.place(c, buyer, { quote_id: q.quote_id, note: p.note, budget_ok: Boolean(old && old.budget_ok) }, { plan: p })).sales[0].sale_id; await c.query('RELEASE SAVEPOINT round');
  } catch (e) {
    if (!e || !e.body || !e.status) throw e; await c.query('ROLLBACK TO SAVEPOINT round'); const b = e.body; const ps = b.problems || []; why = b.error === 'price' ? 'price' : ['diet_blocked', 'diet_confirm'].includes(b.error) ? 'diet' : b.error === 'over_budget' ? 'budget' : b.error === 'over_limit' ? 'limit' : ['recipient_not_ready', 'recipient_not_found', 'family_closed'].includes(b.error) ? 'recipient' : b.error === 'buyer' ? 'buyer' : b.error === 'slot_closed' ? 'slot' : b.error === 'stock_changed' || ps.some((x) => x.why.some((w) => ['out_of_stock', 'not_enough'].includes(w))) ? 'stock' : 'product';
    detail = { blocked: b.error === 'diet_blocked' || undefined, lines: b.items ? b.items.map((x) => ({ name: x.name })) : b.lines || b.short || ps.map((x) => ({ name: x.name, unit: x.unit, available: x.available, product_id: x.product_id })) };
  }
  // ตะกร้าที่เลือก "ส่งเท่าที่มี": ตัดเฉพาะของที่ขาดแล้วลองใหม่ ไม่เปลี่ยนเป็นของอื่นเอง (lib/healthyBasket.js)
  const gone = p.on_short === 'rest' && ['stock', 'product'].includes(why) ? lines.filter((l) => detail.lines.some((x) => (x.product_id ? x.product_id === l.product_id : x.name === l.name))) : []; if (!gone.length || gone.length === lines.length) break; left.push(...gone.map((l) => l.name)); lines = lines.filter((l) => !gone.includes(l));
  /* eslint-enable no-await-in-loop, no-loop-func */
  }
  if (saleId) { await setRound(c, p, date, 'ordered', { sale: saleId, detail: left.length ? { left } : null }); if (left.length) await tell(c, p, 'buyer', 'รอบนี้ของไม่ครบ ส่งเท่าที่มี', `วัน${thDay(date)} ไม่มี ${left.join(', ')}`); return 'ordered'; } await setRound(c, p, date, 'waiting', { why, detail });
  if (!old || old.why !== why) { const names = (detail.lines || []).map((l) => l.name).filter(Boolean).join(', '); await tell(c, p, 'buyer', why === 'price' ? 'ราคาเกินเพดาน รอคุณยืนยันรอบนี้' : why === 'budget' ? 'เกินงบเดือนนี้ รอคุณยืนยันรอบนี้' : why === 'diet' ? 'ตรวจสินค้ารอบนี้ก่อนสั่ง' : 'รอบส่งนี้ยังสั่งไม่ได้', `วัน${thDay(date)} ${WAIT[why]}${names ? `: ${names}` : ''}`); if (!['price', 'budget', 'limit', 'diet'].includes(why)) await tell(c, p, 'seller', 'รอบส่งประจำยังสร้างไม่ได้', `วัน${thDay(date)} ${p.buyer_name}: ${WAIT[why]}${names ? ` ${names}` : ''}`); }
  return 'waiting';
}
async function tick(c, { only = null } = {}) {
  if (!(await c.query('SELECT to_regclass($1) IS NOT NULL AS ok', ['market.plan'])).rows[0].ok) return 0; let n = 0;
  /* eslint-disable no-await-in-loop */
  for (const { plan_id: id } of (await c.query(`SELECT plan_id FROM market.plan WHERE status = 'active' AND next_cut <= now() AND ($1::uuid IS NULL OR plan_id = $1) ORDER BY next_cut LIMIT 1000`, [only])).rows) n += await S.again(() => txn(c, async () => {
    const p = (await c.query(`${PLAN} WHERE p.plan_id = $1 AND p.status = 'active' AND p.next_cut <= now() FOR UPDATE OF p SKIP LOCKED`, [id])).rows[0]; if (!p) return 0; const slot = await slotRow(c, p.slot_id); const d = p.next_date; const off = (await c.query('SELECT reason FROM market.day_off WHERE branch_id = $1 AND off_date = $2', [p.branch_id, d])).rows[0]; const r = (await c.query('SELECT status FROM market.plan_round WHERE plan_id = $1 AND round_date = $2', [p.plan_id, d])).rows[0];
    if (!(r && r.status === 'skipped')) { if (off || paused(p, d)) await setRound(c, p, d, 'skipped', { why: off ? 'off' : 'paused' }); else await tryRound(c, p, d); }
    const next = await advance(c, p, slot, plus(d, 1)); if (!next) { await bump(c, p, `status = 'ended', closed_reason = 'ครบวันสิ้นสุด'`); await note(c, p, 'ended', 'system'); await tell(c, p, 'buyer', 'รอบส่งประจำครบวันสิ้นสุดแล้ว', 'ตั้งรอบใหม่ได้ถ้ายังต้องการ'); } return 1;
  }));
  for (const w of (await c.query(`SELECT r.plan_id, to_char(r.round_date, 'YYYY-MM-DD') AS d FROM market.plan_round r WHERE r.status = 'waiting' AND ($1::uuid IS NULL OR r.plan_id = $1) ORDER BY r.round_date LIMIT 1000`, [only])).rows) n += await S.again(() => txn(c, async () => { const p = (await c.query(`${PLAN} WHERE p.plan_id = $1 FOR UPDATE OF p SKIP LOCKED`, [w.plan_id])).rows[0]; if (!p) return 0; return (await tryRound(c, p, w.d)) === 'waiting' ? 0 : 1; }));
  /* eslint-enable no-await-in-loop */
  return n;
}

// ------------------------------------------------------------------ นัดส่งใหม่
async function reslot(c, s, b, actor) {
  if (s.status !== 'confirmed') fail(409, 'wrong_status', { status: s.status }); if (s.ask) fail(409, 'waiting_answer'); if (s.tail_id) fail(409, 'wrong_status', { status: s.status }); if (!(await S.linesOf(c, s)).some((l) => l.left > 0)) fail(409, 'nothing_left'); const rd = await S.roundOf(c, s); if (rd) fail(409, 'in_round', { round_no: rd.round_no }); const v = await slotFor(c, s.branch_id, b, { lock: true }); const why = text(b.reason, 'reason', 3, 300);
  await S.bump(c, s, `ask = 'slot', ask_slot = $2`, [JSON.stringify({ slot_id: v.slot_id, date: v.date, from: v.from, to: v.to, reason: why })]); await S.say(c, s, 'reslot', actor, { reason: `${thDay(v.date)} ${v.label} — ${why}`.slice(0, 300) }); await S.notify(c, s, 'buyer', 'ร้านขอนัดส่งใหม่', `${s.sale_no} วัน${thDay(v.date)} ${v.label} — ${why}`);
}
async function answerSlot(c, s, b, actor) {
  if (s.ask !== 'slot') fail(409, 'nothing_to_answer'); const v = s.ask_slot; if (b.ok === true) { if (new Date(v.to) <= new Date()) fail(409, 'slot_closed', { reason: 'cutoff' }); await S.bump(c, s, 'ask = NULL, ask_slot = NULL, slot_id = $2, deliver_date = $3, slot_from = $4, slot_to = $5', [v.slot_id, v.date, v.from, v.to]); await S.say(c, s, 'reslot_ok', actor); await S.notify(c, s, 'seller', 'ผู้ซื้อรับวันส่งใหม่แล้ว', s.sale_no); return; }
  await S.bump(c, s, 'ask = NULL, ask_slot = NULL'); await S.say(c, s, 'reslot_no', actor); await S.notify(c, s, 'seller', 'ผู้ซื้อไม่รับวันส่งใหม่', `${s.sale_no} — นัดวันอื่น หรือขอยกเลิกส่วนที่ยังไม่ส่ง`);
}

// ------------------------------------------------------------------ มุมมอง
const LIST = `SELECT p.plan_id, p.plan_no, p.buyer_name, p.status, p.mode, p.freq, p.weekdays, p.month_day, p.short_month, to_char(p.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(p.ends_on, 'YYYY-MM-DD') AS ends_on, to_char(p.pause_from, 'YYYY-MM-DD') AS pause_from, to_char(p.pause_until, 'YYYY-MM-DD') AS pause_until, to_char(p.next_date, 'YYYY-MM-DD') AS next_date, p.next_cut, p.shipping_fee::float8 AS shipping_fee, p.deliver_to->>'name' AS to_name, p.deliver_to->>'province' AS to_province, o.org_name AS seller_name, b.name AS branch_name, to_char(s.time_from, 'HH24:MI') AS time_from, to_char(s.time_to, 'HH24:MI') AS time_to, p.created_at,
    (SELECT string_agg(r.name || ' × ' || trim_scale(l.qty) || ' ' || r.unit, ', ' ORDER BY r.name) FROM market.plan_line l JOIN market.product r USING (product_id) WHERE l.plan_id = p.plan_id) AS items, (SELECT count(*)::int FROM market.plan_round w WHERE w.plan_id = p.plan_id AND w.status = 'waiting') AS waiting, (SELECT count(*)::int FROM market.plan_round w WHERE w.plan_id = p.plan_id AND w.status = 'waiting' AND w.why IN ('price', 'budget', 'diet')) AS ask_price
  FROM market.plan p JOIN identity.organization o ON o.org_id = p.seller_org_id JOIN market.branch b USING (branch_id) JOIN market.slot s USING (slot_id)`;
const list = async (c, where, args) => (await c.query(`${LIST} WHERE ${where} ORDER BY array_position(ARRAY['asked', 'priced', 'active', 'ended', 'declined'], p.status), p.next_cut NULLS LAST, p.created_at DESC LIMIT 200`, args)).rows;
async function view(c, id, side) {
  const p = (await c.query(`${PLAN} WHERE p.plan_id = $1`, [id])).rows[0]; const [head] = await list(c, 'p.plan_id = $1', [id]); const slot = await slotRow(c, p.slot_id); const buyer = { type: p.buyer_type, id: p.buyer_id };
  const lines = (await c.query('SELECT l.product_id, r.name, r.unit, l.qty::float8 AS qty, l.ceiling::float8 AS ceiling FROM market.plan_line l JOIN market.product r USING (product_id) WHERE l.plan_id = $1 ORDER BY r.name', [id])).rows; for (const l of lines) { const q = await M.priceFor(c, { productId: l.product_id, branchId: p.branch_id, qty: l.qty, buyer }); l.unit_price = q ? q.unit_price : null; } // eslint-disable-line no-await-in-loop
  const rounds = (await c.query(`SELECT to_char(r.round_date, 'YYYY-MM-DD') AS date, r.status, r.why, r.detail, r.sale_id, s.sale_no, s.status AS sale_status FROM market.plan_round r LEFT JOIN market.sale s USING (sale_id) WHERE r.plan_id = $1 AND r.status <> 'planned' ORDER BY r.round_date DESC LIMIT 60`, [id])).rows.map((r) => (side !== 'buyer' && r.why === 'diet' ? { ...r, why: 'confirm', detail: null, label: thDay(r.date), why_th: sellerWhy('diet') } : { ...r, label: thDay(r.date), why_th: WAIT[r.why] || null }));
  const open = (await c.query(`SELECT ${S.LIST_COLS} FROM ${S.LIST_FROM} WHERE s.plan_id = $1 AND (s.status IN ('placed', 'priced', 'confirmed')) ORDER BY s.created_at LIMIT 100`, [id])).rows; const live = p.status === 'active'; const owed = (await c.query(`SELECT COALESCE(sum(GREATEST(m.balance, 0)), 0)::float8 AS n FROM market.sale s JOIN market.v_sale_money m USING (sale_id) WHERE s.plan_id = $1 AND s.status = 'confirmed' AND EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.accepted_qty > 0)`, [id])).rows[0].n;
  return { ...head, side, version: p.version, note: p.note, closed_reason: p.closed_reason, branch_id: p.branch_id, slot_days: slot.days, cutoff_min: slot.cutoff_min, deliver_to: p.deliver_to, lines, upcoming: live || side === 'buyer' ? await upcoming(c, p, slot, 6) : [], rounds, open_orders: open, owed, first_open: live ? firstOpen(p, slot) : null,
    can: side === 'buyer' ? { agree: p.status === 'priced', edit: ['asked', 'priced', 'active'].includes(p.status), skip: live, pause: live && !p.pause_from, resume: live && Boolean(p.pause_from), end: ['asked', 'priced', 'active'].includes(p.status) } : side === 'seller' ? { accept: p.status === 'asked', pause: live && !p.pause_from, resume: live && Boolean(p.pause_from), end: ['asked', 'priced', 'active'].includes(p.status) } : {} };
}
/** งานส่งของวันเดียว เรียงตามช่วงเวลา */
async function runs(c, me, x, { date, branch }) {
  if (!M.isDate(date)) bad('date'); const rows = (await c.query(`SELECT ${S.LIST_COLS}, s.version, s.slot_id, s.plan_id, s.slot_from, s.slot_to, s.deliver_to, m.balance::float8 AS balance, (SELECT json_agg(json_build_object('line_id', l.line_id, 'name', l.name, 'unit', l.unit, 'left', (l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty)::float8) ORDER BY l.name) FROM market.sale_line l WHERE l.sale_id = s.sale_id) AS lines, (SELECT d.delivery_id FROM market.delivery d WHERE d.sale_id = s.sale_id AND d.status = 'sent' ORDER BY d.trip_no DESC LIMIT 1) AS moving_id, s.buyer_id
     FROM ${S.LIST_FROM} WHERE s.seller_org_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[])) AND ($3::uuid IS NULL OR s.branch_id = $3) AND ((s.deliver_date = $4 AND s.status IN ('placed', 'priced', 'confirmed', 'completed')) OR ($5 AND s.deliver_date IS NULL AND s.mode = 'seller_delivers' AND ${require('./queueShip').NOT_QUEUE()} AND s.status = 'confirmed' AND s.tail_id IS NULL AND EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.qty > l.moving_qty + l.accepted_qty + l.dropped_qty))) ORDER BY s.slot_from NULLS LAST, s.deliver_to->>'province', s.buyer_name LIMIT 500`, [me, x.branches, branch, date, date === today()])).rows;   // ของวันนี้รวมใบที่ยังไม่ได้นัดเวลา
  const late = (await c.query(`SELECT count(*)::int AS n FROM market.sale s WHERE s.seller_org_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[])) AND s.status = 'confirmed' AND s.slot_to < now() AND s.ask IS NULL AND EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.qty > l.moving_qty + l.accepted_qty + l.dropped_qty)`, [me, x.branches])).rows[0].n;
  const need = new Map(); for (const r of rows) for (const l of r.lines || []) if (l.left > 0 && r.status === 'confirmed') need.set(l.name, { name: l.name, unit: l.unit, qty: S.r3(((need.get(l.name) || {}).qty || 0) + l.left) }); for (const r of rows) r.tanks = r.status === 'confirmed' ? (await TK.typesOf(c, { ...r, seller_org_id: me })).map((t) => ({ type_id: t.type_id, name: t.name, held: t.held })) : []; // eslint-disable-line no-await-in-loop
  const trucks = await TR.of(c, rows.map((r) => r.sale_id));
  return { date, label: thDay(date), rows: rows.map(({ buyer_id: _b, ...r }) => ({ ...r, truck: trucks.get(r.sale_id) || null, province: TH_PROVINCE_NAME[r.province_code] })), need: [...need.values()], late };
}
/** รถคันเดียวออกส่งหลายคำสั่งซื้อ: บันทึกส่งของทุกใบในครั้งเดียว */
async function sendMany(c, me, x, b) {
  const ids = Array.isArray(b.sale_ids) ? [...new Set(b.sale_ids.map(str))].sort() : []; if (!ids.length || ids.length > 100 || ids.some((i) => !isUuid(i))) bad('sale_ids'); const rows = (await c.query('SELECT * FROM market.sale WHERE sale_id = ANY($1::uuid[]) AND seller_org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) ORDER BY sale_id FOR UPDATE', [ids, me, x.branches])).rows; if (rows.length !== ids.length) fail(404, 'order_not_found');
  for (const s of rows) { const lines = (await S.linesOf(c, s)).filter((l) => l.left > 0).map((l) => ({ line_id: l.line_id, qty: l.left })); if (!lines.length) fail(409, 'nothing_left', { sale_no: s.sale_no }); await S.send(c, s, { lines, vehicle: b.vehicle, driver: b.driver, driver_phone: b.driver_phone }, x.actor); } return rows.length; // eslint-disable-line no-await-in-loop
}
let started = false;
function start() {
  if (started || process.env.NODE_ENV === 'test') return; started = true; const { withSessionContext } = require('../db/pool'); // eslint-disable-line global-require
  require('./jobs').schedule('market-plans', 60e3, () => withSessionContext('platform', null, (c) => tick(c)), { firstDelayMs: 65e3 }); // eslint-disable-line global-require
}
module.exports = { SLOT, WAIT, due, nextDate, slotFor, board, saveSlot, dayOff, preview, create, readLines, roundLines, tryRound, upcoming, slotRow, cutOf, buyerNow, PLAN, forBuyer, forSeller, accept, agree, end, skip, onlyOnce, edit, pause, resume, okPrice, tick, reslot, answerSlot, list, view, runs, sendMany, thDay, start };
