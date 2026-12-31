/**
 * ค่ารวบรวมสินค้า (grant_market_gather_fee_gf1.sql)
 *   ผู้ซื้อหารถเอง (buyer_arranges) และรถไปรับของที่ร้านหรือที่ตู้ → ผู้ซื้อจ่าย % ของค่าสินค้าที่ขึ้นรถ อัตราเดียวที่ส่วนกลางตั้ง (ยังไม่ตั้ง = ไม่คิด)
 *   ร้านนำของมาส่งที่คิวรถเอง (self_drop_at) = ไม่คิดส่วนของร้านนั้น
 *   เงินเป็นของผู้ขนส่ง: รวมในค่าขนส่งของงาน (system_price / agreed_price) ค่าธรรมเนียมและส่วนแบ่งของระบบเดิมจึงคิดจากยอดรวมเอง
 *     ราคาระบบหรือราคาที่ตกลงไว้ = รวมตั้งแต่สร้างงาน · ให้แข่งราคา = ผู้ขนส่งเสนอเฉพาะค่าขนส่ง แล้วบวกตอนเลือก (routes/transportJobs.js)
 *   อัตราและยอดล็อกตอนเรียกรถ และต้องตรงกับยอดที่ผู้ซื้อเห็น · หลังเรียกแล้วยอดลดได้เมื่อร้านนำมาส่งเอง แต่ไม่มีทางเกินยอดที่ผู้ซื้อยืนยัน
 */
const M = require('./marketCore');
const FP = require('./freightPricing');
const WN = require('./workNotify');

const { fail, isUuid } = M; const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
let on = false;
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('market.gather_rate') IS NOT NULL AS ok`)).rows[0].ok; return on; };
/** อัตราตอนนี้ (%) · 0 = ไม่คิด */
const percent = async (c) => ((await ready(c)) ? Number(((await c.query('SELECT percent FROM market.gather_rate WHERE active')).rows[0] || {}).percent || 0) : 0);
const part = (goods, pct) => cents((goods * pct) / 100);
const sum = (sales) => cents(sales.reduce((n, s) => n + s.amount, 0));

/** ยอดของรถเที่ยวนี้ · items = [{ line_id, qty }] ที่ขึ้นรถจริง · null = ไม่คิดค่ารวบรวม */
async function calc(c, items) {
  const pct = await percent(c); if (!(pct > 0) || !items.length) return null; const by = new Map(); const rows = new Map((await c.query(`SELECT l.line_id, l.unit_price::float8 AS price, s.sale_id, s.sale_no, s.mode, s.self_drop_at IS NOT NULL AS self, o.org_name AS seller FROM market.sale_line l JOIN market.sale s USING (sale_id) JOIN identity.organization o ON o.org_id = s.seller_org_id WHERE l.line_id = ANY($1::uuid[])`, [items.map((i) => i.line_id)])).rows.map((r) => [r.line_id, r]));
  for (const i of items) { const r = rows.get(i.line_id); if (r.mode !== 'buyer_arranges') return null; if (!by.has(r.sale_id)) by.set(r.sale_id, { sale_id: r.sale_id, sale_no: r.sale_no, seller: r.seller, goods: 0, self: r.self }); const s = by.get(r.sale_id); s.goods += r.price * i.qty; }
  const sales = [...by.values()].map((s) => { const goods = cents(s.goods); const full = part(goods, pct); return { ...s, goods, full, amount: s.self ? 0 : full, locked: s.self }; });   // locked = ผู้ซื้อยืนยันโดยไม่มียอดนี้ เรียกเก็บเพิ่มภายหลังไม่ได้
  return { percent: pct, amount: sum(sales), sales };
}
/** ยอดที่ผู้ซื้อเห็นก่อนกดต้องเท่ากับยอดที่คิดได้ตอนนี้ */
function agree(g, seen) { if (g && g.amount > 0 && Number(seen) !== g.amount) fail(409, 'gather_changed', { gather: forBuyer(g) }); return g; }
const forBuyer = (g) => (g ? { percent: g.percent, amount: g.amount, sales: g.sales.map((s) => ({ sale_id: s.sale_id, seller: s.seller, amount: s.amount, full: s.full, self: s.self })) } : null);
/** ผู้ขนส่งเห็นยอดที่จะได้และร้านที่นำมาส่งเอง ไม่เห็นค่าสินค้าและอัตรา */
const forCarrier = (g) => (g ? { amount: Number(g.amount), sales: g.sales.map((s) => ({ sale_id: s.sale_id, seller: s.seller, self: s.self, amount: s.amount, can_undo: s.self && !s.locked && s.full > 0 })) } : null);
/** รวมหลายงานเป็นเที่ยวเดียว (transportJobs /jobs/merge) */
const merge = (jobs) => { const gs = jobs.map((j) => j.gather).filter(Boolean); if (!gs.length) return null; const sales = gs.flatMap((g) => g.sales); return { percent: gs[0].percent, amount: sum(sales), sales }; };
/** ค่ารวบรวมที่รวมอยู่ใน system_price แล้ว (งานแข่งราคายังไม่รวมจนเลือกผู้ขนส่ง) */
const inPrice = (j) => (j.gather && j.pricing_mode === 'fixed' ? Number(j.gather.amount) : 0);

// ------------------------------------------------------------------ ร้านนำของมาส่งที่คิวรถเอง
const JOB = `SELECT j.* FROM procurement.transport_job j WHERE j.status <> 'cancelled' AND j.gather IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(j.gather->'sales') x WHERE x->>'sale_id' = $1::text) ORDER BY (j.status IN ('open', 'assigned')) DESC, j.created_at DESC LIMIT 1`;
const jobOf = async (c, saleId, lock) => (await c.query(`${JOB}${lock ? ' FOR UPDATE' : ''}`, [saleId])).rows[0] || null;
/** ค่าธรรมเนียมใหม่ด้วยอัตราเดิมที่ล็อกไว้กับงาน */
const refee = (q, base) => ({ ...q, ...FP.feeFor(q, base), fee_base: base });
async function reprice(c, j, saleId, self) {
  if (!['open', 'assigned'].includes(j.status)) fail(409, 'truck_left'); if (j.payment_received_at) fail(409, 'truck_paid');
  if ((await c.query(`SELECT 1 FROM logistics.backup_request WHERE job_id = $1 AND status IN ('pending', 'offering')`, [j.job_id])).rowCount) fail(409, 'truck_changing');
  const g = j.gather; const s = g.sales.find((x) => x.sale_id === saleId); if (s.self === self) return 0; if (!self && s.locked) fail(409, 'gather_locked');
  Object.assign(s, { self, amount: self ? 0 : s.full }); const was = Number(g.amount); g.amount = sum(g.sales); const diff = cents(g.amount - was); const move = (v) => (v === null || v === undefined ? null : cents(Number(v) + diff)); const fixed = j.pricing_mode === 'fixed';
  const quote = { ...j.quote, gather: g.amount, ...(fixed ? { freight_price: move(j.quote.freight_price) } : {}) }; let fee = null; let quotes = j.fee_quotes;
  if (j.agreed_price !== null) {
    const now = Object.values(j.fee_quotes || {}).find((q) => q && Number(q.fee_percent) === Number(j.fee_percent) && Number(q.fee_amount) === Number(j.fee_amount)) || { rule_id: j.fee_rule_id, fee_percent: j.fee_percent, min_fee: null, max_fee: null };
    fee = refee(now, move(j.fee_base_amount)); if (quotes) quotes = Object.fromEntries(Object.entries(quotes).map(([k, q]) => [k, q && q.fee_base !== undefined ? refee(q, move(q.fee_base)) : q]));
  }
  await c.query(`UPDATE procurement.transport_job SET gather = $2, quote = $3, system_price = $4, agreed_price = $5, fee_amount = $6, fee_base_amount = $7, fee_quotes = $8, updated_at = now() WHERE job_id = $1`, [j.job_id, JSON.stringify(g), JSON.stringify(quote), fixed ? move(j.system_price) : j.system_price, move(j.agreed_price), fee ? fee.fee_amount : j.fee_amount, fee ? fee.fee_base : j.fee_base_amount, quotes ? JSON.stringify(quotes) : null]);
  if (fixed) await c.query(`UPDATE logistics.dispatch_offer SET price = price + $2 WHERE job_id = $1 AND status = 'offered' AND backup_id IS NULL`, [j.job_id, diff]); return diff;
}
const baht = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const event = (c, j, actor, note) => c.query('INSERT INTO procurement.transport_job_event (job_id, status, actor, note) VALUES ($1, $2, $3, $4)', [j.job_id, 'gather', actor, note]);
const tellCarrier = async (c, j, title, body) => { if (j.carrier_org_id) await WN.add(c, { org: j.carrier_org_id }, { kind: 'transport_job', id: j.job_id }, title, body, '/logistics/dashboard.html?page=transport-jobs'); };
/** ร้านแจ้งหรือยกเลิกว่าจะนำของมาส่งที่คิวรถเอง (s ล็อกแล้ว) */
async function setSelf(c, s, b, actor) {
  const S = require('./marketSale'); // eslint-disable-line global-require
  if (typeof b.self !== 'boolean') M.bad('self'); if (!(await ready(c))) fail(503, 'gather_not_ready'); if (s.mode !== 'buyer_arranges' || require('./queueShip').isQueue(s)) fail(409, 'wrong_mode', { mode: s.mode }); if (!['placed', 'confirmed'].includes(s.status)) fail(409, 'order_closed', { status: s.status });
  const j = await jobOf(c, s.sale_id, true); const live = j && !['delivered', 'completed'].includes(j.status) ? j : null; if (Boolean(s.self_drop_at) === b.self && !(live && live.gather.sales.find((x) => x.sale_id === s.sale_id).self !== b.self)) return; let diff = 0; if (live) diff = await reprice(c, live, s.sale_id, b.self);
  await c.query('UPDATE market.sale SET self_drop_at = CASE WHEN $2 THEN now() END, updated_at = now() WHERE sale_id = $1', [s.sale_id, b.self]); await S.say(c, s, b.self ? 'self_drop' : 'self_drop_off', actor);
  await S.notify(c, s, 'buyer', b.self ? 'ร้านนำของไปส่งที่คิวรถเอง' : 'ร้านให้รถไปรับของที่ร้าน', `${s.sale_no} ${b.self ? `ไม่คิดค่ารวบรวมสินค้าของร้านนี้${diff ? ` ลด ${baht(-diff)} บาท` : ''}` : 'ค่ารวบรวมสินค้าคิดตามอัตราของระบบ'}`);
  if (live) { await event(c, live, actor, b.self ? `${s.sale_no} ร้านนำมาส่งที่คิวรถเอง` : `${s.sale_no} ให้รถไปรับที่ร้าน`); await tellCarrier(c, live, b.self ? 'ร้านจะนำของมาส่งที่คิวรถเอง' : 'ไปรับของที่ร้านตามเดิม', `${live.job_no} ${s.sale_no}${diff ? ` ค่าขนส่งรวมเปลี่ยน ${baht(diff)} บาท` : ''}`); }
}
/** ผู้ขนส่งแจ้งว่าร้านไม่ได้นำมาส่ง ต้องไปรับเอง: คืนยอดเดิมที่ผู้ซื้อยืนยันไว้ตอนเรียกรถ (j ล็อกแล้ว เป็นงานของผู้ขนส่งนี้) */
async function undo(c, j, saleId, actor) {
  const S = require('./marketSale'); // eslint-disable-line global-require
  const x = j.gather && isUuid(saleId) ? j.gather.sales.find((y) => y.sale_id === saleId) : null; if (!x) fail(404, 'order_not_found'); if (!x.self) return; const s = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1', [saleId])).rows[0]; const diff = await reprice(c, j, saleId, false);
  await c.query('UPDATE market.sale SET self_drop_at = NULL, updated_at = now() WHERE sale_id = $1', [saleId]); await S.say(c, s, 'self_drop_off', 'system'); await event(c, j, actor, `${s.sale_no} ร้านไม่ได้นำมาส่ง รถไปรับเอง`);
  for (const to of ['buyer', 'seller']) await S.notify(c, s, to, 'รถไปรับของที่ร้านเอง', `${s.sale_no}: ผู้ขนส่งแจ้งว่าร้านไม่ได้นำของมาส่งที่คิวรถ คิดค่ารวบรวม ${baht(diff)} บาทตามที่ผู้ซื้อยืนยันไว้ตอนเรียกรถ`); // eslint-disable-line no-await-in-loop
}

/** แยกเที่ยวที่รวมไว้กลับเป็นงานเดิม: ร้านที่แจ้งส่งเองระหว่างรวมอยู่ ลดยอดในงานเดิมด้วย */
async function resync(c, jobId) {
  const j = (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1 FOR UPDATE', [jobId])).rows[0]; if (!j.gather) return; const self = (await c.query('SELECT sale_id FROM market.sale WHERE sale_id = ANY($1::uuid[]) AND self_drop_at IS NOT NULL', [j.gather.sales.map((s) => s.sale_id)])).rows;
  for (const { sale_id: id } of self) await reprice(c, (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1', [jobId])).rows[0], id, true); // eslint-disable-line no-await-in-loop
}

/** ในหน้าคำสั่งซื้อ: ยอดของคำสั่งซื้อนี้ และปุ่มของร้าน · lines = S.view lines */
async function ofSale(c, s, side, lines) {
  const u = require('./stallBundle'); if (await u.ready(c) && (await c.query(`SELECT 1 FROM market.bundle_sale x JOIN market.bundle b USING (bundle_id) WHERE x.sale_id = $1 AND x.state <> 'left' AND b.status <> 'cancelled'`, [s.sale_id])).rowCount) return null; // มีผู้รวบรวมไปรับแล้ว ไม่คิดซ้ำ // eslint-disable-line global-require
  if (s.mode !== 'buyer_arranges' || require('./queueShip').isQueue(s) || !(await ready(c))) return null; const j = await jobOf(c, s.sale_id); const ended = j && ['delivered', 'completed'].includes(j.status); const left = lines.filter((l) => l.left > 0);
  if (j && (!ended || !left.length)) { const x = j.gather.sales.find((y) => y.sale_id === s.sale_id); return { percent: j.gather.percent, amount: x.amount, full: x.full, self: x.self, called: true, can_set: side === 'seller' && ['open', 'assigned'].includes(j.status) && !j.payment_received_at && !(x.self && x.locked) }; }
  const g = left.length && ['placed', 'priced', 'confirmed'].includes(s.status) ? await calc(c, left.map((l) => ({ line_id: l.line_id, qty: l.left }))) : null; if (!g) return null; const [x] = g.sales;
  return { percent: g.percent, amount: x.amount, full: x.full, self: x.self, called: false, can_set: side === 'seller' && ['placed', 'confirmed'].includes(s.status) };
}

// ------------------------------------------------------------------ แอดมิน
async function admin(c) { if (!(await ready(c))) return { ready: false, percent: 0, history: [] }; const rows = (await c.query('SELECT percent::float8 AS percent, active, note, created_by, created_at, closed_at FROM market.gather_rate ORDER BY created_at DESC, active DESC LIMIT 30')).rows; return { ready: true, percent: (rows.find((r) => r.active) || {}).percent || 0, history: rows }; }
async function setRate(c, pct, note, by) {
  if (!(await ready(c))) fail(503, 'gather_not_ready'); await c.query(`SELECT pg_advisory_xact_lock(hashtext('market_gather_rate'))`); if (pct === await percent(c)) return;
  await c.query('UPDATE market.gather_rate SET active = false, closed_at = now() WHERE active'); await c.query('INSERT INTO market.gather_rate (percent, note, created_by) VALUES ($1, $2, $3)', [pct, note, by]);
}
module.exports = { ready, percent, part, calc, agree, forBuyer, forCarrier, merge, inPrice, setSelf, undo, resync, ofSale, admin, setRate };
