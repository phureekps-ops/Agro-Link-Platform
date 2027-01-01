/**
 * ตะกร้าประจำหลายร้าน (Healthy Basket · District Fresh Market SDS v1.0 · FR-08 · db/grant_market_healthy_hp3.sql)
 *   ตะกร้า   = รอบส่งประจำ (lib/marketPlan.js) ร้านละหนึ่งแผน ผูกเลขชุดเดียวกัน · ร้านรับและแจ้งค่าส่งเอง · คำสั่งซื้อ จ่ายเงิน และตัดรอบใช้ของเดิม ระบบไม่ตัดเงิน
 *   ชุด      CEO จังหวัดจัดรายการแนะนำจากของที่ขายจริงในตลาดของอำเภอ ไม่ใช่สินค้าใหม่ ราคาและของเหลืออ่านสดทุกครั้ง · ห้ามอ้างรักษาโรค
 *   ของขาด   ผู้ซื้อเลือกไว้: ถามก่อน หรือส่งเท่าที่มี · ของแทนใช้เมื่อผู้ซื้อยืนยันเองเฉพาะรอบนั้น ระบบไม่เปลี่ยนของให้เอง
 *   แจ้งก่อนตัดรอบ 24 ชั่วโมง: ยอดประมาณ ของขาด และราคาที่ขึ้น แก้หรือข้ามรอบได้
 */
const M = require('./marketCore');
const P = require('./marketPlan');
const S = require('./marketSale');
const PF = require('./productProof');
const WN = require('./workNotify');

const { fail, bad, str, text, num, isUuid } = M; const SHOPS = 10; const LIMIT = 20; const AHEAD_H = 24; const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100; const baht = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const CLAIM = /รักษา|บำบัด|เบาหวาน|ความดัน|มะเร็ง|ไขมัน|ลดน้ำตาล|ลดน้ำหนัก|ต้านโรค|ป้องกันโรค|กันโรค|หายจาก|สรรพคุณ/;
let on = false;
async function ready(c) { if (!on) on = (await c.query(`SELECT to_regclass('market.basket_told') IS NOT NULL AS ok`)).rows[0].ok; return on; }
const need = async (c) => { if (!(await ready(c))) fail(503, 'not_ready'); };

// ------------------------------------------------------------------ ชุดที่ CEO จัด
/** rows = ของที่ขายอยู่ของอำเภอ (เงื่อนไขเดียวกับหน้าตลาด routes/districtMarket.js) พร้อมตราที่ตรวจแล้ว */
async function sets(c, district, rows, { owner = null } = {}) {
  if (!(await ready(c))) return []; const R = new Map(rows.map((r) => [`${r.product_id}|${r.branch_id}`, r]));
  const list = (await c.query(`SELECT s.set_id, s.name, s.note, s.live, o.org_name AS by, (SELECT json_agg(json_build_object('product_id', l.product_id, 'branch_id', l.branch_id, 'qty', l.qty::float8, 'name', p.name, 'unit', p.unit, 'branch', b.name) ORDER BY b.name, p.name) FROM market.basket_set_line l JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = l.branch_id WHERE l.set_id = s.set_id) AS lines
    FROM market.basket_set s JOIN identity.organization o ON o.org_id = s.owner_org_id WHERE s.district = $1 AND (s.owner_org_id = $2 OR $2::uuid IS NULL AND s.live AND EXISTS (SELECT 1 FROM provincial.district_market n JOIN provincial.territory t ON t.territory_id = n.territory_id AND t.agent_org_id = n.owner_id AND t.status IN ('pilot', 'active') WHERE n.owner_id = s.owner_org_id AND n.district = s.district AND n.state = 'live')) ORDER BY s.live DESC, s.created_at`, [district, owner])).rows;
  return list.map((s) => {
    const lines = s.lines.map((l) => { const r = R.get(`${l.product_id}|${l.branch_id}`); const short = Boolean(r) && r.available < l.qty; return { ...l, price: r ? r.price : null, available: r ? r.available : 0, slots: Boolean(r && r.slots), state: !r ? 'gone' : short ? 'short' : 'ok', proofs: r ? (r.proofs || []).map((z) => z.label) : [], local: Boolean(r && r.origin && r.origin.local) }; }); const ok = lines.filter((l) => l.state === 'ok');
    return { ...s, lines, total: cents(ok.reduce((n, l) => n + l.price * l.qty, 0)), short: lines.length - ok.length, proven: lines.filter((l) => l.proofs.length || l.local).length, shops: new Set(lines.map((l) => l.branch_id)).size };
  });
}
async function saveSet(c, { district, owner, actor }, b, rows) {
  await need(c); if (b.toggle === true) { if (!isUuid(str(b.set_id)) || !(await c.query('UPDATE market.basket_set SET live = $4, updated_by = $5, updated_at = now() WHERE set_id = $1 AND district = $2 AND owner_org_id = $3', [str(b.set_id), district, owner, b.live === true, actor])).rowCount) fail(404, 'set_not_found'); return str(b.set_id); } // ซ่อนหรือแสดงได้แม้มีของหยุดขาย
  const name = text(b.name, 'name', 2, 80); const note = text(b.note, 'note', 0, 200); if (CLAIM.test(`${name} ${note || ''}`)) fail(400, 'claim_not_allowed'); const R = new Map(rows.map((r) => [`${r.product_id}|${r.branch_id}`, r])); const list = Array.isArray(b.lines) ? b.lines : []; if (list.length < 2 || list.length > 15) bad('lines'); const seen = new Set();
  const lines = list.map((l) => { const k = `${str(l && l.product_id)}|${str(l && l.branch_id)}`; const r = R.get(k); if (!r || seen.has(k)) bad('lines', { name: r && r.name }); seen.add(k); const qty = num(l.qty, 'qty', { above: true, max: 1000 }); if (qty < r.minimum) bad('qty', { name: r.name, min: r.minimum }); return [r.product_id, r.branch_id, qty]; });
  let id = str(b.set_id) || null; if (id) { if (!isUuid(id) || !(await c.query('UPDATE market.basket_set SET name = $4, note = $5, live = $6, updated_by = $7, updated_at = now() WHERE set_id = $1 AND district = $2 AND owner_org_id = $3', [id, district, owner, name, note, b.live !== false, actor])).rowCount) fail(404, 'set_not_found'); await c.query('DELETE FROM market.basket_set_line WHERE set_id = $1', [id]); } else {
    if ((await c.query('SELECT count(*)::int AS n FROM market.basket_set WHERE district = $1 AND owner_org_id = $2', [district, owner])).rows[0].n >= 20) fail(409, 'set_limit', { max: 20 }); id = (await c.query('INSERT INTO market.basket_set (district, owner_org_id, name, note, live, updated_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING set_id', [district, owner, name, note, b.live !== false, actor])).rows[0].set_id;
  }
  for (const l of lines) await c.query('INSERT INTO market.basket_set_line (set_id, product_id, branch_id, qty) VALUES ($1, $2, $3, $4)', [id, ...l]); // eslint-disable-line no-await-in-loop
  await M.log(c, { org: owner, subject: 'basket_set', id, action: 'saved', detail: { name, district }, actor }); return id;
}
const setLines = async (c, id) => { await need(c); const s = isUuid(id) ? (await c.query('SELECT set_id, name, note, district FROM market.basket_set WHERE set_id = $1 AND live', [id])).rows[0] : null; if (!s || !(await PF.areaOpen(c, s.district))) fail(404, 'set_not_found'); return { ...s, lines: (await c.query('SELECT product_id, branch_id, qty::float8 AS qty FROM market.basket_set_line WHERE set_id = $1', [id])).rows }; };

// ------------------------------------------------------------------ ตั้งตะกร้า
const same = ['freq', 'weekdays', 'month_day', 'short_month', 'starts_on', 'ends_on', 'mode', 'deliver_to', 'recipient_id', 'diet_ok', 'note'];
/** แยกเป็นแผนต่อร้าน · rise = ยอมให้ราคาขึ้นไม่เกินกี่ % จากราคาวันนี้ */
async function readShops(c, buyer, b, fn) {
  const list = Array.isArray(b.shops) ? b.shops : []; if (!list.length || list.length > SHOPS || new Set(list.map((x) => str(x && x.branch_id))).size !== list.length) bad('shops'); const rise = num(b.rise ?? 0, 'rise', { max: 50, dp: 0 }); const base = Object.fromEntries(same.filter((k) => b[k] !== undefined).map((k) => [k, b[k]])); const out = [];
  for (const x of list) {
    const one = { ...base, branch_id: str(x.branch_id), slot_id: str(x.slot_id), lines: (Array.isArray(x.lines) ? x.lines : []).map((l) => ({ product_id: str(l && l.product_id), qty: l && l.qty })) };
    try { const v = await P.preview(c, buyer, one); one.lines = one.lines.map((l) => ({ ...l, ceiling: cents(v.lines.find((z) => z.product_id === l.product_id).unit_price * (1 + rise / 100)) })); out.push(await fn(one, v)); } catch (e) { if (e && e.body && !e.body.branch_id) e.body.branch_id = one.branch_id; throw e; } // eslint-disable-line no-await-in-loop
  }
  return out;
}
async function preview(c, buyer, b) { await need(c); const shops = await readShops(c, buyer, b, async (one, v) => ({ branch_id: one.branch_id, ...v })); return { shops, goods: cents(shops.reduce((n, s) => n + s.goods, 0)), diet: shops.flatMap((s) => s.diet) }; }
async function create(c, buyer, b) {
  await need(c); const name = text(b.name, 'name', 2, 80); const short = str(b.on_short) || 'ask'; if (!['ask', 'rest'].includes(short)) bad('on_short'); const set = str(b.set_id) ? (await setLines(c, b.set_id)).set_id : null;
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('basket:' || $1, 0))`, [buyer.id]); if ((await c.query(`SELECT count(DISTINCT k.basket_id)::int AS n FROM market.basket k JOIN market.plan p USING (basket_id) WHERE k.buyer_type = $1 AND k.buyer_id = $2 AND p.status IN ('asked', 'priced', 'active')`, [buyer.type, buyer.id])).rows[0].n >= LIMIT) fail(409, 'basket_limit', { max: LIMIT });
  const id = (await c.query('INSERT INTO market.basket (buyer_type, buyer_id, name, set_id) VALUES ($1, $2, $3, $4) RETURNING basket_id', [buyer.type, buyer.id, name, set])).rows[0].basket_id;
  await readShops(c, buyer, b, async (one) => { const plan = await P.create(c, buyer, one); await c.query('UPDATE market.plan SET basket_id = $2, on_short = $3 WHERE plan_id = $1', [plan, id, short]); }); return id;
}
const mine = async (c, buyer, id, lock = '') => { await need(c); return (isUuid(id) ? (await c.query(`SELECT * FROM market.basket WHERE basket_id = $1 AND buyer_type = $2 AND buyer_id = $3 ${lock}`, [id, buyer.type, buyer.id])).rows[0] : null) || fail(404, 'basket_not_found'); };
const plansOf = async (c, id, lock) => (await c.query(`${P.PLAN} WHERE p.basket_id = $1 ORDER BY p.plan_id ${lock ? 'FOR UPDATE OF p' : ''}`, [id])).rows; const LIVE = ['asked', 'priced', 'active'];

async function list(c, buyer) {
  if (!(await ready(c))) return []; return (await c.query(`SELECT k.basket_id, k.basket_no, k.name, count(p.plan_id)::int AS shops, count(*) FILTER (WHERE p.status = 'asked')::int AS asked, count(*) FILTER (WHERE p.status = 'priced')::int AS priced, count(*) FILTER (WHERE p.status = 'active')::int AS active, count(*) FILTER (WHERE p.status IN ('asked', 'priced', 'active'))::int AS live, to_char(min(p.next_date) FILTER (WHERE p.status = 'active'), 'YYYY-MM-DD') AS next_date,
      bool_and(p.pause_from IS NOT NULL) FILTER (WHERE p.status = 'active') AS paused, string_agg(DISTINCT o.org_name, ', ') AS sellers, (SELECT count(*)::int FROM market.plan_round r JOIN market.plan z USING (plan_id) WHERE z.basket_id = k.basket_id AND r.status = 'waiting') AS waiting
    FROM market.basket k JOIN market.plan p USING (basket_id) JOIN identity.organization o ON o.org_id = p.seller_org_id WHERE k.buyer_type = $1 AND k.buyer_id = $2 GROUP BY k.basket_id ORDER BY (count(*) FILTER (WHERE p.status IN ('asked', 'priced', 'active')) > 0) DESC, k.created_at DESC LIMIT 100`, [buyer.type, buyer.id])).rows;
}
/** รอบเดียวกันของทุกร้านรวมเป็นวันเดียว · แก้ได้ถึงเวลาตัดรอบของแต่ละร้าน */
async function view(c, buyer, id) {
  const k = await mine(c, buyer, id); const rows = await plansOf(c, k.basket_id); const shops = []; const days = new Map();
  for (const p of rows) {
    /* eslint-disable no-await-in-loop */
    const v = await P.view(c, p.plan_id, 'buyer'); shops.push({ plan_id: v.plan_id, plan_no: v.plan_no, seller: v.seller_name, branch: v.branch_name, status: v.status, shipping_fee: v.shipping_fee, time: `${v.time_from}–${v.time_to}`, lines: v.lines, closed_reason: v.closed_reason, paused: Boolean(v.pause_from), owed: v.owed, can: v.can, weekdays: v.weekdays, freq: v.freq, month_day: v.month_day, short_month: v.short_month, mode: v.mode, deliver_to: v.deliver_to });
    if (!LIVE.includes(p.status)) continue; const rs = (await c.query(`SELECT to_char(round_date, 'YYYY-MM-DD') AS d, qty, subs FROM market.plan_round WHERE plan_id = $1`, [p.plan_id])).rows; // eslint-disable-line no-continue
    for (const u of v.upcoming) { const r = rs.find((x) => x.d === u.date); const d = days.get(u.date) || { date: u.date, label: u.label, shops: [] }; days.set(u.date, d); d.shops.push({ plan_id: p.plan_id, seller: v.seller_name, live: p.status === 'active', status: u.status, why: u.why, detail: u.detail, cutoff: u.cutoff, editable: u.editable && p.status === 'active', sale_id: u.sale_id, fixable: p.status === 'active' && ((u.editable && u.status === 'open') || (u.status === 'waiting' && ['stock', 'product'].includes(u.why))), items: (await P.roundLines(c, p, r)).map((l) => ({ name: l.name, qty: l.qty, unit: l.unit, instead: l.instead || null })), dropped: v.lines.filter((l) => r && r.qty && Number(r.qty[l.product_id]) === 0 && !(r.subs || {})[l.product_id]).map((l) => l.name) }); }
    /* eslint-enable no-await-in-loop */
  }
  const act = rows.filter((p) => p.status === 'active');
  return { basket_id: k.basket_id, basket_no: k.basket_no, name: k.name, on_short: (rows[0] || {}).on_short || 'ask', shops, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 4), can: { agree: rows.some((p) => p.status === 'priced'), pause: act.some((p) => !p.pause_from), resume: act.some((p) => p.pause_from), end: rows.some((p) => LIVE.includes(p.status)) } };
}

// ------------------------------------------------------------------ ทำทั้งตะกร้าในครั้งเดียว
async function all(c, buyer, id, act, b, actor) {
  const k = await mine(c, buyer, id, 'FOR UPDATE'); const rows = await plansOf(c, k.basket_id, true); let n = 0;
  for (const p of rows) {
    /* eslint-disable no-await-in-loop */
    if (act === 'agree' && p.status === 'priced') { await P.agree(c, p, actor); n += 1; } if (act === 'pause' && p.status === 'active' && !p.pause_from) { await P.pause(c, p, 'buyer', { until: b.until }, actor); n += 1; } if (act === 'resume' && p.status === 'active' && p.pause_from) { await P.resume(c, p, 'buyer', actor); n += 1; } if (act === 'end' && LIVE.includes(p.status)) { await P.end(c, p, 'buyer', b, actor); n += 1; }
    // ข้ามเฉพาะร้านที่ยังไม่ตัดรอบ ร้านที่ตัดรอบแล้วใช้คำสั่งซื้อ
    if (act === 'skip' && p.status === 'active') { try { await P.skip(c, p, { date: b.date, undo: b.undo === true }, actor); n += 1; } catch (e) { if (!e || !e.body || !['not_a_round', 'round_cut'].includes(e.body.error)) throw e; } }
    /* eslint-enable no-await-in-loop */
  }
  if (act === 'short') { if (!['ask', 'rest'].includes(str(b.on_short))) bad('on_short'); await c.query('UPDATE market.plan SET on_short = $2, updated_at = now() WHERE basket_id = $1', [k.basket_id, b.on_short]); n = rows.length; }
  if (!n) fail(409, act === 'skip' ? 'round_cut' : 'nothing_to_do'); return n;
}

// ------------------------------------------------------------------ ของขาด: เปลี่ยนหรือตัดออกเฉพาะรอบ
async function roundFor(c, buyer, id, b) {
  const k = await mine(c, buyer, id); const p = await P.forBuyer(c, str(b.plan_id), buyer); if (p.basket_id !== k.basket_id) fail(404, 'plan_not_found'); if (p.status !== 'active') fail(409, 'wrong_status', { status: p.status }); const d = str(b.date); if (!M.isDate(d)) bad('date');
  const slot = await P.slotRow(c, p.slot_id); const r = (await c.query('SELECT * FROM market.plan_round WHERE plan_id = $1 AND round_date = $2 FOR UPDATE', [p.plan_id, d])).rows[0] || null; const wait = Boolean(r && r.status === 'waiting' && ['stock', 'product'].includes(r.why)); if (!P.due(p, d)) fail(409, 'not_a_round'); if (!wait && ((r && r.status !== 'planned') || P.cutOf(slot, d) <= new Date())) fail(409, 'round_cut', { sale_id: r && r.sale_id }); return { p, d, r, wait };
}
/** ของแต่ละอย่างในรอบ พร้อมของแทนจากร้านเดียวกัน หมวดเดียวกัน ที่มีพอและผู้ซื้อคนนี้ซื้อได้ */
async function choices(c, buyer, id, b) {
  const { p, d, r } = await roundFor(c, buyer, id, b); const base = (await c.query('SELECT l.product_id, l.qty::float8 AS qty, x.name, x.unit, x.category_code, market.available(l.product_id, $2)::float8 AS available FROM market.plan_line l JOIN market.product x USING (product_id) WHERE l.plan_id = $1 ORDER BY x.name', [p.plan_id, p.branch_id])).rows; const out = [];
  const shown = await require('./family').shown(c, buyer); // eslint-disable-line global-require
  for (const l of base) {
    /* eslint-disable no-await-in-loop */
    const now = await M.priceFor(c, { productId: l.product_id, branchId: p.branch_id, qty: l.qty, buyer }); const sub = (r && r.subs && r.subs[l.product_id]) || null; const qty = (r && r.qty && r.qty[l.product_id]) ?? l.qty;
    const alt = (await c.query(`SELECT p.product_id, p.name, p.unit, pb.min_qty::float8 AS min, pb.step_qty::float8 AS step, market.available(p.product_id, b.branch_id)::float8 AS available FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code
      WHERE pb.branch_id = $1 AND p.category_code = $2 AND p.product_id <> ALL($3::uuid[]) AND cardinality(${M.BLOCK_SQL}) = 0 AND ${shown} AND market.available(p.product_id, b.branch_id) >= pb.min_qty ORDER BY p.name LIMIT 20`, [p.branch_id, l.category_code, base.map((x) => x.product_id)])).rows; const subs = []; for (const a of alt) { const n = a.unit === l.unit ? Math.max(l.qty, a.min) : a.min; const fit = a.min + Math.ceil((n - a.min) / a.step - 1e-9) * a.step; const z = await M.priceFor(c, { productId: a.product_id, branchId: p.branch_id, qty: fit, buyer }); if (z && fit <= a.available) subs.push({ product_id: a.product_id, name: a.name, unit: a.unit, qty: Math.round(fit * 1000) / 1000, price: z.unit_price, available: a.available }); }
    out.push({ product_id: l.product_id, name: l.name, unit: l.unit, qty: l.qty, this_time: qty, available: l.available, price: now ? now.unit_price : null, short: l.available < qty, sub, options: subs.sort((a, z) => Math.abs(a.price - (now ? now.unit_price : a.price)) - Math.abs(z.price - (now ? now.unit_price : z.price))).slice(0, 5) });
    /* eslint-enable no-await-in-loop */
  }
  return { plan_id: p.plan_id, date: d, label: P.thDay(d), waiting: Boolean(r && r.status === 'waiting'), lines: out };
}
/** lines = [{ product_id, act: keep | drop | swap, to?, qty?, price? }] · price ของแทน = ราคาที่ผู้ซื้อเห็นตอนกด เปลี่ยนไปแล้ว = ให้ดูใหม่ */
async function fix(c, buyer, id, b, actor) {
  const { p, d, r, wait } = await roundFor(c, buyer, id, b); const base = (await c.query('SELECT product_id, qty::float8 AS qty FROM market.plan_line WHERE plan_id = $1', [p.plan_id])).rows; const qty = { ...((r && r.qty) || {}) }; const subs = { ...((r && r.subs) || {}) }; const list = Array.isArray(b.lines) ? b.lines : []; if (!list.length) bad('lines');
  for (const x of list) {
    const l = base.find((z) => z.product_id === str(x && x.product_id)) || bad('lines'); delete subs[l.product_id]; delete qty[l.product_id]; if (x.act === 'drop') qty[l.product_id] = 0; else if (x.act === 'swap') { // eslint-disable-line no-continue
      const to = str(x.to); if (base.some((z) => z.product_id === to) || Object.values(subs).some((z) => z.product_id === to)) bad('lines'); const [n] = await P.readLines(c, buyer, p.branch_id, [{ product_id: to, qty: x.qty, ceiling: 1e9 }]); if (num(x.price, 'price', { above: true }) < n.unit_price) fail(409, 'price_moved', { name: n.name, price: n.unit_price }); subs[l.product_id] = { product_id: to, qty: n.qty, price: n.unit_price }; // eslint-disable-line no-await-in-loop
    } else if (x.act !== 'keep') bad('act');
  }
  if (base.every((l) => !subs[l.product_id] && (qty[l.product_id] ?? l.qty) === 0)) fail(400, 'use_skip');
  await c.query(`INSERT INTO market.plan_round (plan_id, round_date, status, qty, subs) VALUES ($1, $2, 'planned', $3, $4) ON CONFLICT (plan_id, round_date) DO UPDATE SET qty = $3, subs = $4, updated_at = now()`, [p.plan_id, d, JSON.stringify(qty), JSON.stringify(subs)]); await M.log(c, { org: p.seller_org_id, branch: p.branch_id, subject: 'plan', id: p.plan_id, action: 'round_fix', detail: { name: p.plan_no, date: d }, actor });
  if (wait) return { status: await P.tryRound(c, p, d) };
  await WN.add(c, { org: p.seller_org_id }, { kind: 'market_plan', id: p.plan_id }, 'ผู้ซื้อแก้ของเฉพาะรอบ', `${p.plan_no} วัน${P.thDay(d)}`, `/inputsupplier/market.html#plan=${p.plan_id}`); return { status: 'planned' };
}

// ------------------------------------------------------------------ แจ้งก่อนตัดรอบ
/** ลองคิดรอบจากของและราคาตอนนี้ ไม่บันทึกอะไร */
async function look(c, p, d) {
  const r = (await c.query('SELECT * FROM market.plan_round WHERE plan_id = $1 AND round_date = $2', [p.plan_id, d])).rows[0]; if (r && r.status === 'skipped') return null; const buyer = await P.buyerNow(c, p); if (!buyer) return { goods: null, issue: 'บัญชีผู้ซื้อยังสั่งซื้อไม่ได้' }; const lines = await P.roundLines(c, p, r); await c.query('SAVEPOINT look');
  try { const q = await S.quote(c, buyer, { lines: lines.map((l) => ({ product_id: l.product_id, branch_id: p.branch_id, qty: l.qty })), modes: { [p.branch_id]: p.mode }, deliver_to: p.deliver_to || undefined, slots: { [p.branch_id]: { slot_id: p.slot_id, date: d } }, ...(p.recipient_id ? { recipient_id: p.recipient_id } : {}) }, { plan: p }); const g = q.groups[0].lines; const up = g.filter((l) => l.unit_price > (lines.find((z) => z.product_id === l.product_id) || {}).ceiling); return { goods: g.reduce((n, l) => n + l.amount, 0), issue: up.length ? `${up.map((l) => l.name).join(', ')} ราคาขึ้นเกินที่ตั้งไว้` : null }; } catch (e) {
    if (!e || !e.body) throw e; const names = (e.body.problems || e.body.short || []).map((x) => x.name).filter(Boolean); return { goods: null, issue: names.length ? `${names.join(', ')} ของไม่พอหรือหยุดขาย` : 'มีรายการที่ต้องตรวจ' };
  } finally { await c.query('ROLLBACK TO SAVEPOINT look'); }
}
async function ahead(c, { only = null } = {}) {
  if (!(await ready(c))) return 0; const { txn } = require('./logisticsCommon'); let n = 0; // eslint-disable-line global-require
  const due = (await c.query(`SELECT DISTINCT p.basket_id, to_char(p.next_date, 'YYYY-MM-DD') AS d FROM market.plan p WHERE p.basket_id IS NOT NULL AND p.status = 'active' AND p.next_cut > now() AND p.next_cut <= now() + make_interval(hours => $2) AND ($1::uuid IS NULL OR p.basket_id = $1) AND NOT EXISTS (SELECT 1 FROM market.basket_told t WHERE t.basket_id = p.basket_id AND t.round_date = p.next_date) LIMIT 300`, [only, AHEAD_H])).rows;
  for (const x of due) n += await txn(c, async () => { // eslint-disable-line no-await-in-loop, no-loop-func
    const k = (await c.query('SELECT * FROM market.basket WHERE basket_id = $1 FOR UPDATE SKIP LOCKED', [x.basket_id])).rows[0]; if (!k || !(await c.query('INSERT INTO market.basket_told (basket_id, round_date) VALUES ($1, $2) ON CONFLICT DO NOTHING', [x.basket_id, x.d])).rowCount) return 0;
    const ps = (await plansOf(c, k.basket_id)).filter((p) => p.status === 'active' && p.next_date === x.d && p.next_cut > new Date() && !(p.pause_from && x.d >= p.pause_from && (!p.pause_until || x.d <= p.pause_until))); let goods = 0; const issues = []; let seen = 0; for (const p of ps) { const v = await look(c, p, x.d); if (!v) continue; seen += 1; if (v.goods) goods += v.goods + (p.shipping_fee || 0); if (v.issue) issues.push(v.issue); } // eslint-disable-line no-await-in-loop, no-continue
    if (!seen) return 0; const cut = new Date(Math.min(...ps.map((p) => +p.next_cut))).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    await WN.add(c, WN.who(k.buyer_type, k.buyer_id), { kind: 'market_plan', id: k.basket_id }, issues.length ? `${k.name}: มีของต้องตรวจก่อนตัดรอบ` : `${k.name}: ใกล้ตัดรอบ`, `รอบวัน${P.thDay(x.d)}${goods ? ` ประมาณ ${baht(cents(goods))} บาท` : ''}${issues.length ? ` · ${issues.join(' · ')}` : ''} แก้หรือข้ามได้ถึง ${cut} น.`.slice(0, 500), `/market.html#basket=${k.basket_id}`); return 1;
  });
  return n;
}
let started = false;
function start() { if (started || process.env.NODE_ENV === 'test') return; started = true; const { withSessionContext } = require('../db/pool'); require('./jobs').schedule('healthy-basket', 300e3, () => withSessionContext('platform', null, (c) => ahead(c)), { firstDelayMs: 75e3 }); } // eslint-disable-line global-require
module.exports = { ready, sets, saveSet, setLines, preview, create, list, view, all, choices, fix, ahead, start };
