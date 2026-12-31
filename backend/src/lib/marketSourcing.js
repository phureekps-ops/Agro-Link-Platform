/**
 * จัดซื้ออัจฉริยะ ช่วง 1 (grant_market_sourcing_sp1.sql · SDS จัดซื้อและขนส่ง V1.1)
 *   parse()      ข้อความหลายบรรทัด (เช่นคัดลอกจาก LINE) → รายการร่าง ให้ผู้ซื้อตรวจก่อนบันทึก ระบบไม่เดาจำนวนหรือหน่วยแทน
 *   save()       รายการซื้อ · แก้ทุกครั้ง = รุ่นใหม่ แผนที่คิดไว้ก่อนหน้าใช้ไม่ได้
 *   match()      ผู้ขายที่มีของจริงของแต่ละรายการ จากร้านและตู้เปิดท้าย ราคาตามสิทธิ์ของผู้ซื้อ · ใช้ในแผนเองเฉพาะรายที่ชื่อและสเปกตรง
 *   plans()      ลองทุกชุดจุดรับ (ไม่เกิน plan_max_sites) → ค่าของ + ค่ารถหลายจุดของระบบขนส่งเดิม → แผนต้นทุนต่ำสุด จุดรับน้อยสุด ของพร้อมสุด
 *                แผนที่ผิดเงื่อนไข (จำนวน ขั้นต่ำ ความจุ อุณหภูมิ กำหนดส่ง งบ) ไม่ถูกเสนอ แต่บอกเหตุผล
 *   confirm()    ตรวจราคาและของอีกครั้ง แล้วสร้างคำสั่งซื้อทุกร้านในธุรกรรมเดียว (ขาดร้านเดียว = ไม่สร้างเลย)
 *   ช่วง 2 (grant_market_sourcing_sp2.sql): ขอราคาคิวรถก่อนยืนยันและกันรถ (lib/freightAsk.js) · ต่อรองราคากับร้าน (lib/marketDeal.js)
 *   book() → call()  นัดเก็บของ → ร้านแพ็ก → เรียกรถเมื่อทุกร้านพร้อม · ใช้ market.ship_round และงานเรียกรถหลายจุดเดิม
 * คำสั่งซื้อ การชำระ การรับของ เคลม และค่าธรรมเนียม อยู่ที่ lib/marketSale.js ทั้งหมด
 */
const M = require('./marketCore');
const S = require('./marketSale');
const L = require('./marketLoad');
const F = require('./marketRfq');
const R = require('./marketRound');
const T = require('./marketTail');
const FA = require('./freightAsk');
const GA = require('./marketGather');
const DL = require('./marketDeal');
const LR = require('./listReader');
const PI = require('./marketPilot');
const MS = require('./multiStop');
const FP = require('./freightPricing');
const RD = require('./roadDistance');
const OD = require('./orderDelivery');
const { txn } = require('./logisticsCommon');
const WN = require('./workNotify');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, num, text, isUuid } = M; const { r3, cents } = L;
const HOUR = 3600e3; const DAY = 24 * HOUR;
const dayOf = (d) => new Date(+new Date(d) + 7 * HOUR).toISOString().slice(0, 10);
const at8 = (day) => new Date(`${day}T08:00:00+07:00`);
const link = (id) => `/market.html#list=${id}`;
const whoOf = (l) => (WN.who(l.buyer_type, l.buyer_id));
const setting = async (c) => (await c.query(`SELECT sourcing_open, plan_max_sites, quote_minutes, (to_jsonb(s)->>'freight_hold_minutes')::int AS freight_hold_minutes, (to_jsonb(s)->>'sourcing_pilot')::boolean AS sourcing_pilot FROM market.setting s WHERE id = 1`)).rows[0];
const ready = async (c) => (await c.query(`SELECT to_regclass('market.buy_list') IS NOT NULL AS ok`)).rows[0].ok;
/** สำหรับเมนูของผู้ซื้อ (ยังไม่รัน SQL = ไม่แสดง) */
/** ช่วง 4: เปิดเฉพาะกลุ่มนำร่อง (lib/marketPilot.js) หรือเปิดทุกคน */
const openFor = async (c, me) => { const s = await setting(c); return s.sourcing_open && (!s.sourcing_pilot || PI.allowed(c, me)); };
const status = async (c, me) => ((await ready(c)) ? { ...(await LR.status(c, me)), lists_open: await openFor(c, me), lists: (await c.query(`SELECT count(*)::int AS n FROM market.buy_list WHERE buyer_type = $1 AND buyer_id = $2 AND status <> 'cancelled'`, [me.type, me.id])).rows[0].n } : { lists_open: false, lists: 0 });
const needOpen = async (c, me) => { if (!(await ready(c)) || !(await openFor(c, me))) fail(409, 'sourcing_closed'); };

// ------------------------------------------------------------------ อ่านข้อความ
const UNITS = ['กิโลกรัม', 'กิโล', 'กก.', 'กก', 'โล', 'kg', 'ตัน', 'ขีด', 'ลังโฟม', 'ลัง', 'กล่อง', 'ถุง', 'กระสอบ', 'แพ็ค', 'แพ็ก', 'ตะกร้า', 'เข่ง', 'ถาด', 'ขวด', 'ชิ้น', 'ตัว', 'ลูก', 'หัว', 'มัด', 'พวง', 'พาเลท', 'เส้น', 'แผ่น', 'ก้อน', 'ลบ.ม.', 'คิว', 'ลิตร'];
const SAME = { กิโลกรัม: 'กก.', กิโล: 'กก.', กก: 'กก.', โล: 'กก.', kg: 'กก.', แพ็ค: 'แพ็ก' };
const unitOf = (u) => SAME[u.toLowerCase()] || u;
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const QTY_RE = new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s*(${UNITS.slice().sort((a, b) => b.length - a.length).map(reEsc).join('|')})(?![ก-๙a-z])`, 'i');
function parse(v) {
  const raw = str(v).slice(0, 5000).replace(/[๐-๙]/g, (d) => '๐๑๒๓๔๕๖๗๘๙'.indexOf(d)); const items = [];
  for (const line of raw.split(/\r?\n|;/)) {
    const s = line.replace(/^\s*(?:[-•*]+|\d{1,2}[.)])\s+/, '').replace(/\s+/g, ' ').trim(); if (!s) continue; // eslint-disable-line no-continue
    // "40 ตัว/กก." และ "ลังละ 10 กก." คือขนาด ไม่ใช่จำนวนที่ซื้อ · "40 ตัว 100 กก." ใช้น้ำหนักเป็นจำนวน
    const all = [...s.matchAll(new RegExp(QTY_RE.source, 'gi'))].filter((x) => !/^\s*\//.test(s.slice(x.index + x[0].length)) && !/ละ\s*$/.test(s.slice(0, x.index))); const heavy = all[0] && ['ตัว', 'ลูก', 'หัว'].includes(all[0][2]) ? all.find((x) => ['กก.', 'ตัน'].includes(unitOf(x[2]))) : null; const m = heavy || all[0];
    if (!m) { items.push({ name: s.slice(0, 120), spec: '', qty: null, unit: '', unclear: true }); continue; } // eslint-disable-line no-continue
    // ชื่ออยู่หน้าจำนวน ส่วนที่ตามหลังจำนวนคือสเปก · ไม่มีอะไรอยู่หน้า = ชื่ออยู่ข้างหลัง
    const clean = (x) => x.replace(/^[\s,:=()\-–/]+|[\s,:=(\-–/]+$/g, '').replace(/^(?:จำนวน\s*|(?:ขอ|เอา)\s+)|\s*(?:จำนวน|ประมาณ)$/g, '').trim();
    const cut = QTY_RE.exec(s).index; const per = cut < m.index ? /(^|\s)\S*ละ\s*$/.exec(s.slice(0, cut)) : null; const at = per ? per.index : cut > 0 && cut < m.index ? cut : m.index; const before = clean(s.slice(0, at)); const after = [s.slice(at, m.index), s.slice(m.index + m[0].length)].map(clean).filter(Boolean).join(' '); const name = before || after;
    items.push({ name: name.slice(0, 120), spec: (before ? after : '').slice(0, 200), qty: Number(m[1].replace(/,/g, '')), unit: unitOf(m[2]), unclear: name.length < 2 });
  }
  return items.slice(0, 30);
}

// ------------------------------------------------------------------ รายการซื้อ
const LIST = `SELECT l.*, to_char(l.need_by, 'YYYY-MM-DD') AS need_by, l.budget::float8 AS budget FROM market.buy_list l`;
const ITEM = `SELECT i.item_id, i.seq, i.name, i.spec, i.category_code, i.qty::float8 AS qty, i.unit, i.unit_kg::float8 AS unit_kg, i.sub_ok, i.only_keys, i.rfq_id, q.rfq_no, q.status AS rfq_status, q.close_at AS rfq_close,
    COALESCE(q.status IN ('collecting', 'open', 'closed', 'awarded', 'ordered'), false) AS asking FROM market.buy_item i LEFT JOIN market.rfq q USING (rfq_id) WHERE i.list_id = $1 ORDER BY i.seq`;
const itemsOf = async (c, id) => (await c.query(ITEM, [id])).rows;
async function listOf(c, me, id, { lock = false, draft = false } = {}) {
  const l = isUuid(id) ? (await c.query(`${LIST} WHERE l.list_id = $1 AND l.buyer_type = $2 AND l.buyer_id = $3 ${lock ? 'FOR UPDATE' : ''}`, [id, me.type, me.id])).rows[0] : null;
  if (!l) fail(404, 'list_not_found'); if (draft && l.status !== 'draft') fail(409, 'list_locked', { status: l.status }); return l;
}
async function readList(c, b) {
  const p = OD.cleanPlace(b.deliver_to || {}); const iso = S.ISO[p.province]; if (!iso) fail(400, 'invalid_delivery', { field: 'province' });
  const to = { ...p, province_code: iso, note: text(b.deliver_to.note, 'note', 0, 300), access: L.readAccess(b.deliver_to.access) };
  const need = str(b.need_by) || null; if (need && (!M.isDate(need) || need < S.today())) bad('need_by');
  const rows = Array.isArray(b.items) ? b.items : []; if (!rows.length || rows.length > 30) bad('items');
  const cats = new Set((await c.query(`SELECT category_code FROM market.category WHERE group_code NOT IN ('stay', 'rental', 'fuel')`)).rows.map((r) => r.category_code));
  const items = rows.map((x, i) => {
    const at = { line: i + 1 }; const o = x || {}; const cat = str(o.category_code) || null; if (cat && !cats.has(cat)) bad('category_code', at); const unit = unitOf(str(o.unit)); if (!unit || unit.length > 30) bad('unit', at);
    try { return { item_id: isUuid(str(o.item_id)) ? str(o.item_id) : null, name: text(o.name, 'item_name', 2, 120), spec: text(o.spec, 'spec', 0, 200), cat, qty: num(o.qty, 'qty', { above: true, max: 1e7 }), unit, kg: num(o.unit_kg, 'unit_kg', { above: true, required: false }), sub: o.sub_ok === true }; } catch (e) { if (e && e.body) Object.assign(e.body, at); throw e; }
  });
  return { title: text(b.title, 'title', 2, 120), to, need, budget: num(b.budget, 'budget', { above: true, dp: 2, max: 1e10, required: false }), split: b.allow_split !== false, items };
}
async function save(c, me, id, b) {
  const old = id ? await listOf(c, me, id, { lock: true, draft: true }) : null; if (old && b.revision !== undefined && Number(b.revision) !== old.revision) fail(409, 'version_conflict');
  if (!old && (await c.query(`SELECT count(*)::int AS n FROM market.buy_list WHERE buyer_type = $1 AND buyer_id = $2 AND status = 'draft'`, [me.type, me.id])).rows[0].n >= 50) fail(409, 'list_limit', { max: 50 });
  const v = await readList(c, b); const args = [v.title, v.to, v.need, v.budget, v.split]; const kept = new Map((old ? await itemsOf(c, id) : []).map((i) => [i.item_id, i]));
  const lid = old ? id : (await c.query('INSERT INTO market.buy_list (title, deliver_to, need_by, budget, allow_split, buyer_type, buyer_id, buyer_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING list_id', [...args, me.type, me.id, me.name])).rows[0].list_id;
  if (old) { await FA.closeFor(c, id); await c.query('UPDATE market.buy_list SET title = $1, deliver_to = $2, need_by = $3, budget = $4, allow_split = $5, revision = revision + 1, updated_at = now() WHERE list_id = $6', [...args, id]); await c.query('DELETE FROM market.buy_item WHERE list_id = $1', [id]); }
  for (const [i, x] of v.items.entries()) {
    // ของเดิมที่ชื่อ สเปก และหน่วยไม่เปลี่ยน คงผู้ขายที่เลือกไว้และคำขอราคาเดิม
    const k = kept.get(x.item_id); const same = k && k.name === x.name && (k.spec || null) === x.spec && k.unit === x.unit;
    // eslint-disable-next-line no-await-in-loop
    await c.query('INSERT INTO market.buy_item (list_id, seq, name, spec, category_code, qty, unit, unit_kg, sub_ok, only_keys, rfq_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)', [lid, i + 1, x.name, x.spec, x.cat, x.qty, x.unit, x.kg, x.sub, same ? k.only_keys : [], same && k.qty === x.qty ? k.rfq_id : null]);
  }
  await PI.stamp(c, me, lid, v.to.province_code, (await setting(c)).sourcing_pilot); return lid;
}
const touch = async (c, id) => { await FA.closeFor(c, id); await c.query('UPDATE market.buy_list SET revision = revision + 1, updated_at = now() WHERE list_id = $1', [id]); };
async function cancel(c, me, id) { await listOf(c, me, id, { lock: true, draft: true }); await FA.closeFor(c, id); await c.query(`UPDATE market.buy_list SET status = 'cancelled', updated_at = now() WHERE list_id = $1`, [id]); }

// ------------------------------------------------------------------ จับคู่ผู้ขาย
const norm = (s) => ` ${str(s).toLowerCase().replace(/[()[\],/·"'|:;–-]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
const tokens = (s) => norm(s).trim().split(' ').filter(Boolean);
/** คำที่ขอแต่ไม่พบในข้อมูลสินค้า · คำสั้น 1–2 ตัว (เช่น เกรด A) ต้องตรงทั้งคำ */
const missing = (words, hay) => { const tight = hay.replace(/ /g, ''); return words.filter((w) => (w.length < 3 ? !hay.includes(` ${w} `) : !tight.includes(w))); };
const COLS = `p.product_id, p.org_id, p.name, p.sku, p.brand, p.model, p.unit, p.base_unit, p.pack_factor::float8 AS pack_factor, p.weight_kg::float8 AS weight_kg, p.volume_m3::float8 AS volume_m3, p.temp_min_c::float8 AS lo, p.temp_max_c::float8 AS hi, p.photo_url, p.category_code, p.spec, k.cargo_type, k.name_th AS category_name, o.org_name AS seller, b.branch_id, b.name AS branch_name, b.province_code, b.lat::float8 AS lat, b.lng::float8 AS lng, b.address, b.contact_name, b.contact_phone, b.pay_when`;
const WORDS = `(p.name ILIKE ANY($1::text[]) OR k.name_th ILIKE ANY($1::text[]) OR p.brand ILIKE ANY($1::text[]) OR p.sku ILIKE ANY($1::text[]) OR p.spec::text ILIKE ANY($1::text[]))`;
const like = (w) => `%${w.slice(0, 4).replace(/[\\%_]/g, '\\$&')}%`;
const shops = async (c, me, item, words) => (await c.query(`SELECT ${COLS}, pb.min_qty::float8 AS min_qty, pb.step_qty::float8 AS step_qty, pb.max_qty::float8 AS max_qty, market.available(p.product_id, b.branch_id)::float8 AS available,
     (SELECT r.result FROM market.qc_result r JOIN market.lot t USING (lot_id) WHERE t.product_id = p.product_id AND t.branch_id = b.branch_id AND t.on_hand > t.reserved ORDER BY r.created_at DESC LIMIT 1) AS qc
   FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = p.org_id
  WHERE ${WORDS} AND ($2::text IS NULL OR p.category_code = $2) AND NOT ($3 = 'organization' AND p.org_id = $4) AND k.group_code NOT IN ('stay', 'rental', 'fuel') AND b.kind = 'shop' AND cardinality(${M.BLOCK_SQL}) = 0 LIMIT 300`, [words.map(like), item.category_code, me.type, me.id])).rows;
const tails = async (c, me, item, words) => (await c.query(`SELECT ${COLS}, t.tail_id, t.tail_no, t.status AS tail_status, t.eta, t.place, n.min_qty::float8 AS min_qty, 1::float8 AS step_qty, NULL::float8 AS max_qty, ${T.PRICE}::float8 AS tail_price, (l.on_hand - l.reserved)::float8 AS available, t.origin,
     (SELECT r.result FROM market.qc_result r WHERE r.lot_id = n.lot_id ORDER BY r.created_at DESC LIMIT 1) AS qc
   FROM market.tail t JOIN market.tail_line n USING (tail_id) JOIN market.lot l ON l.lot_id = n.lot_id JOIN market.product p ON p.product_id = n.product_id JOIN market.branch b ON b.branch_id = t.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = p.org_id
  WHERE ${WORDS} AND ($2::text IS NULL OR p.category_code = $2) AND NOT ($3 = 'organization' AND p.org_id = $4) AND ${T.SELL} AND t.paused_at IS NULL AND p.status = 'active' AND market.is_open(p.category_code, t.branch_id) AND (l.status = 'ok' OR l.hold_by = 'tail') AND l.on_hand > l.reserved LIMIT 300`, [words.map(like), item.category_code, me.type, me.id])).rows;
const upTo = (q, step) => r3(Math.ceil(r3(q) / step - 1e-6) * step);
const fits = (o, q) => q >= o.min_qty - 1e-9 && (o.max_qty === null || q <= o.max_qty + 1e-9);
/** จำนวนที่ต้องซื้อเป็นหน่วยขายของร้านนี้ (ปัดขึ้นตามจำนวนที่ร้านให้เพิ่มทีละ) */
const saleQty = (o, asked) => { const q = r3(asked * o.factor); return q <= o.min_qty ? q : r3(o.min_qty + upTo(q - o.min_qty, o.step_qty)); };

/** ตัวคิดราคาที่จำค่าไว้ตลอดการคิดหนึ่งครั้ง */
function pricer(c, me) {
  const memo = new Map(); let groups = null;
  return async (o, qty) => {
    const k = `${o.key}|${qty}`;
    if (!memo.has(k)) { groups = groups || await M.buyerGroups(c, me); const p = await DL.priceWith(c, me, { ...o, qty }, o.tail_id ? { unit_price: o.tail_price, amount: cents(o.tail_price * qty) } : await M.priceFor(c, { productId: o.product_id, branchId: o.branch_id, qty, buyer: me, groups })); memo.set(k, p && { unit_price: p.unit_price, amount: p.amount }); }
    return memo.get(k);
  };
}
async function candidates(c, me, item, price) {
  const nameWords = tokens(item.name); const specWords = tokens(item.spec); const all = [...nameWords, ...specWords]; const rows = [...await shops(c, me, item, nameWords), ...await tails(c, me, item, nameWords)]; const out = [];
  for (const r of rows) {
    const { org_id: _org, spec, place, ...o } = r; const hay = norm([o.name, o.sku, o.brand, o.model, o.category_name, r.origin, ...Object.values(spec || {}).map((v) => (v === null || typeof v === 'object' ? '' : String(v)))].filter(Boolean).join(' '));
    const lostName = missing(nameWords, hay); const lostSpec = missing(specWords, hay); if (lostName.length > nameWords.length / 2) continue; // eslint-disable-line no-continue
    o.key = `${o.product_id}|${o.branch_id}|${o.tail_id || ''}`; o.source = o.tail_id ? 'tail' : 'shop'; o.site = o.tail_id ? `t:${o.tail_id}` : `b:${o.branch_id}`;
    if (place) { const p = place; Object.assign(o, { site_name: `${p.name} (${o.tail_no})`, address: p.address, province_code: p.province_code, lat: p.lat, lng: p.lng, contact_name: p.contact_name, contact_phone: p.contact_phone, pay_when: 'before' }); } else o.site_name = `${o.seller} ${o.branch_name}`;
    o.province = TH_PROVINCE_NAME[o.province_code]; o.preorder = o.source === 'tail' && o.tail_status !== 'selling'; o.ready_at = o.preorder ? new Date(Math.max(+new Date(o.eta), Date.now())) : new Date();
    o.factor = F.guess({ unit: item.unit, unit_kg: item.unit_kg ?? (L.FACT[item.unit] || {}).kg ?? null, unit_m3: (L.FACT[item.unit] || {}).m3 ?? null }, o); o.missing = [...lostName, ...lostSpec]; o.exact = !lostName.length && (!lostSpec.length || item.sub_ok);
    if (o.factor) { o.need = saleQty(o, item.qty); o.enough = o.available >= o.need; o.fit = fits(o, o.need); const q = Math.max(o.min_qty, Math.min(o.need, o.available)); const p = await price(o, q); if (!p) continue; o.unit_price = p.unit_price; o.per_asked = cents(p.unit_price * o.factor); if (o.enough && o.fit) o.amount = p.amount; } else { const p = await price(o, o.min_qty); if (!p) continue; o.unit_price = p.unit_price; } // eslint-disable-line no-await-in-loop, no-continue
    o.score = (all.length - o.missing.length) / all.length; out.push(o);
  }
  return out.sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || Number(Boolean(b.factor)) - Number(Boolean(a.factor)) || Number(Boolean(b.enough && b.fit)) - Number(Boolean(a.enough && a.fit)) || (a.per_asked ?? a.unit_price) - (b.per_asked ?? b.unit_price));
}
const chosen = (item, o) => (item.only_keys.length ? item.only_keys.includes(o.key) : o.exact);
const candOut = (item, o, deals) => ({ key: o.key, deal: deals.get(o.key) || null, source: o.source, name: o.name, brand: o.brand, photo_url: o.photo_url, seller: o.seller, place: o.source === 'tail' ? o.site_name : o.branch_name, province: o.province, unit: o.unit, unit_price: o.unit_price, per_asked: o.per_asked ?? null, need: o.need ?? null, amount: o.amount ?? null, available: o.available, min_qty: o.min_qty, enough: Boolean(o.enough), fit: Boolean(o.fit), comparable: Boolean(o.factor), preorder: o.preorder, eta: o.preorder ? o.eta : null, origin: o.origin || null, qc: o.qc || null, missing: o.missing, exact: o.exact, on: Boolean(o.factor) && chosen(item, o), kg_price: o.weight_kg ? cents(o.unit_price / o.weight_kg) : null });
async function match(c, me, id) {
  const l = await listOf(c, me, id); const price = pricer(c, me); const out = []; const deals = await DL.forBuyer(c, me);
  for (const i of await itemsOf(c, id)) { const all = i.asking ? [] : await candidates(c, me, i, price); out.push({ item_id: i.item_id, total: all.length, options: all.slice(0, 12).map((o) => candOut(i, o, deals)) }); } // eslint-disable-line no-await-in-loop
  return { revision: l.revision, items: out };
}
/** ต่อราคากับร้านหนึ่งราย: จำนวนตามที่รายการนี้ต้องซื้อ (หรือน้อยกว่าเมื่อแบ่งซื้อหลายร้าน) */
async function haggle(c, me, id, itemId, b, actor) {
  await listOf(c, me, id, { lock: true, draft: true }); const i = (await itemsOf(c, id)).find((x) => x.item_id === itemId); if (!i) fail(404, 'item_not_found'); const price = pricer(c, me); const o = (await candidates(c, me, i, price)).find((x) => x.key === str(b.key)); if (!o || !o.factor) fail(404, 'option_not_found');
  const qty = num(b.qty ?? o.need, 'qty', { above: true, max: 1e7 }); if (qty > o.available) fail(409, 'not_enough', { available: o.available }); if (!fits(o, qty) || Math.abs((qty - o.min_qty) / o.step_qty - Math.round((qty - o.min_qty) / o.step_qty)) > 1e-6) fail(409, 'qty_not_sold', { min_qty: o.min_qty, step_qty: o.step_qty }); await DL.open(c, me, { ...o, qty }, (await price(o, qty)).unit_price, b, actor);
}
async function pick(c, me, id, itemId, b) {
  const l = await listOf(c, me, id, { lock: true, draft: true }); const keys = Array.isArray(b.keys) ? [...new Set(b.keys.map(str))] : []; if (keys.length > 12 || keys.some((k) => !/^[0-9a-f-]{36}\|[0-9a-f-]{36}\|(?:[0-9a-f-]{36})?$/i.test(k))) bad('keys');
  if (!isUuid(itemId) || !(await c.query('UPDATE market.buy_item SET only_keys = $3 WHERE item_id = $1 AND list_id = $2', [itemId, l.list_id, keys])).rowCount) fail(404, 'item_not_found'); await touch(c, id);
}
/** ไม่พบของ: ขอราคาจากร้านในหมวดเดียวกัน (ใช้ระบบขอราคาเดิม หนึ่งหมวดต่อหนึ่งคำขอ) */
async function ask(c, me, id, b) {
  const l = await listOf(c, me, id, { lock: true, draft: true }); const ids = Array.isArray(b.item_ids) ? [...new Set(b.item_ids.map(str))] : []; const items = (await itemsOf(c, id)).filter((i) => ids.includes(i.item_id)); if (!items.length || items.length !== ids.length) bad('item_ids'); const busy = items.find((i) => i.asking); if (busy) fail(409, 'already_asking', { name: busy.name });
  const none = items.find((i) => !i.category_code); if (none) fail(409, 'category_needed', { name: none.name }); const close = new Date(Date.now() + num(b.hours ?? 24, 'hours', { min: 1, max: 720, dp: 0 }) * HOUR); const made = [];
  for (const cat of new Set(items.map((i) => i.category_code))) {
    const mine = items.filter((i) => i.category_code === cat); /* eslint-disable no-await-in-loop */
    const rid = await F.create(c, me, { kind: 'single', title: `${l.title} (${l.list_no})`.slice(0, 150), category_code: cat, close_at: close.toISOString(), need_by: l.need_by, sites: [l.deliver_to], lines: mine.map((i) => ({ name: i.name, spec: i.spec, unit: i.unit, unit_kg: i.unit_kg, qty: i.qty })) });
    await c.query('UPDATE market.buy_item SET rfq_id = $2 WHERE item_id = ANY($1::uuid[])', [mine.map((i) => i.item_id), rid]); made.push(rid); /* eslint-enable no-await-in-loop */
  }
  await touch(c, id); return made;
}

// ------------------------------------------------------------------ รถ
const COLD = ['pickup_reefer', '6w_reefer', '10w_reefer']; const DRY = ['pickup', '6w', '10w', 'trailer']; const base = (v) => v.replace(/_reefer$/, '');
/** รถจากเล็กไปใหญ่ที่รับน้ำหนักนี้ได้และเข้าหน้างานได้ */
const classesFor = (kg, cold, access) => { const max = access && access.max_vehicle ? DRY.indexOf(access.max_vehicle) : 9; return (cold ? COLD : DRY).filter((v) => MS.CLASS_TONS[base(v)] * 1000 >= kg && DRY.indexOf(base(v)) <= max); };
const cooled = (x) => x.lo !== null && x.lo !== undefined;
/** แยกของที่ขึ้นรถคันเดียวกันไม่ได้ (สินค้าต้องห้ามร่วม · อุณหภูมิคนละช่วง) ออกเป็นหลายคัน */
function groupTrucks(lines, conflicts) {
  const hit = (a, b) => conflicts.some((x) => (x.cargo_a === a && x.cargo_b === b) || (x.cargo_a === b && x.cargo_b === a)); const out = [];
  for (const l of lines.slice().sort((a, b) => Number(cooled(b)) - Number(cooled(a)) || b.kg - a.kg)) {
    const g = out.find((t) => t.every((x) => !hit(x.cargo_type, l.cargo_type)) && (!cooled(l) || (Math.max(...[l, ...t].filter(cooled).map((x) => x.lo)) <= Math.min(...[l, ...t].filter(cooled).map((x) => x.hi)))) && !(cooled(l) !== t.some(cooled) && [l, ...t].some((x) => cooled(x) && x.hi < 0)));
    if (g) g.push(l); else out.push([l]);
  }
  return out;
}
async function truckPlan(c, l, lines, day, gathered) {
  const kg = lines.reduce((n, x) => n + x.kg, 0); const cold = lines.some(cooled); const cls = classesFor(kg, cold, l.deliver_to.access); if (!cls.length) return { why: 'too_heavy', kg: r3(kg) };
  const stops = new Map(); lines.forEach((x, i) => { const k = x.site; if (!stops.has(k)) stops.set(k, { kind: 'pickup', name: x.site_name.slice(0, 150), address: x.address, province: x.province, lat: x.lat, lng: x.lng, contact_name: x.contact_name, contact_phone: x.contact_phone, lots: [] }); stops.get(k).lots.push({ lot_no: `P${i + 1}`, quantity: x.qty }); }); const d = l.deliver_to;
  const body = { pickup_date: day, pickup_time_from: '08:00', optimize: true, keepFirst: false, lots: lines.map((x, i) => ({ lot_no: `P${i + 1}`, product: x.product, cargo_type: x.cargo_type, quantity: x.qty, unit: x.unit, weight_tons: Math.max(Math.round(x.kg) / 1000, 0.001), temp_min_c: x.lo, temp_max_c: x.hi })), stops: [...stops.values(), { kind: 'delivery', name: d.name || l.buyer_name, address: d.address, province: d.province, lat: d.lat, lng: d.lng, contact_name: d.contact_name, contact_phone: d.contact_phone, lots: lines.map((x, i) => ({ lot_no: `P${i + 1}`, quantity: x.qty })) }] };
  let last = null;
  for (const vc of cls) {
    try {
      const pv = await MS.preview(c, await MS.read(c, body, {}), { ...body, vehicle_class: vc, gathered }); if (!pv.ok) { last = { why: 'cannot_mix', detail: pv.checks.filter((k) => !k.ok).map((k) => k.detail).join(' · ') }; continue; } // eslint-disable-line no-await-in-loop, no-continue
      return { vehicle_class: vc, vehicle: FP.VEHICLE_TH[vc], kg: r3(kg), km: pv.distance_km, estimate: pv.source === 'estimate', freight: pv.quote.freight_price, arrive_at: pv.stops[pv.stops.length - 1].planned_at, stops: pv.stops.map((s) => ({ kind: s.kind, name: s.name, province: s.province, planned_at: s.planned_at })) };
    } catch (e) { if (!e || !e.body || !['no_pricing_rule', 'too_many_stops'].includes(e.body.error)) throw e; last = { why: e.body.error, kg: r3(kg) }; if (e.body.error === 'too_many_stops') break; }
  }
  return last;
}

// ------------------------------------------------------------------ จัดแผน
/** แบ่งซื้อหนึ่งรายการจากชุดจุดรับนี้ให้ค่าของต่ำสุด · คืน null เมื่อของไม่พอหรือผิดขั้นต่ำ */
async function allocate(item, opts, used, split, price) {
  const left = (o) => r3(o.available - (used.get(o.key) || 0)); let best = null; const keep = (parts) => { const total = cents(parts.reduce((n, p) => n + p.amount, 0)); if (!best || total < best.total - 0.005) best = { total, parts }; };
  for (const o of opts) if (o.fit && left(o) >= o.need) { const p = await price(o, o.need); if (p) keep([{ o, qty: o.need, ...p }]); } // eslint-disable-line no-await-in-loop
  if (split && opts.length > 1) {
    const parts = []; let rest = item.qty;
    for (const o of opts.slice().sort((a, b) => a.per_asked - b.per_asked)) {
      if (rest <= 1e-9) break; const want = saleQty(o, rest); const cap = o.max_qty === null ? left(o) : Math.min(left(o), o.max_qty); let q = want; if (q > cap) q = cap < o.min_qty ? 0 : r3(o.min_qty + Math.floor((cap - o.min_qty) / o.step_qty + 1e-6) * o.step_qty); if (q <= 0 || q < o.min_qty) continue; // eslint-disable-line no-continue
      const p = await price(o, q); if (!p) continue; parts.push({ o, qty: q, ...p }); rest = q >= want ? 0 : r3(rest - q / o.factor); // eslint-disable-line no-await-in-loop, no-continue
    }
    if (rest <= 1e-9 && parts.length > 1) keep(parts);
  }
  return best;
}
function* subsets(list, max) { const n = list.length; const go = function* rec(from, picked) { if (picked.length) yield picked; if (picked.length === max) return; for (let i = from; i < n; i += 1) yield* rec(i + 1, [...picked, list[i]]); }; yield* go(0, []); }
/** ระยะคร่าว ๆ จากจุดรับที่ใกล้กันที่สุดถึงปลายทาง ใช้เรียงลำดับก่อนคิดค่ารถจริง */
function roughKm(sites, to) { let left = sites.slice(); let cur = left.sort((a, b) => RD.estimate(b, to).distance_km - RD.estimate(a, to).distance_km)[0]; let km = 0; left = left.slice(1); while (left.length) { const at = cur; left.sort((a, b) => RD.estimate(at, a).distance_km - RD.estimate(at, b).distance_km); const [n] = left; km += RD.estimate(cur, n).distance_km; cur = n; left = left.slice(1); } return km + RD.estimate(cur, to).distance_km; }
async function plans(c, me, id) {
  const l = await listOf(c, me, id, { lock: true, draft: true }); const st = await setting(c); const pct = await GA.percent(c); const price = pricer(c, me); const items = (await itemsOf(c, id)).filter((i) => !i.asking); if (!items.length) fail(409, 'nothing_to_plan');
  const problems = []; const pool = new Map(); await FA.closeFor(c, id); await c.query('DELETE FROM market.buy_plan WHERE list_id = $1 AND used_at IS NULL', [id]);
  const lastDay = l.need_by; const tomorrow = dayOf(Date.now() + DAY); const goDay = (when) => { const d = dayOf(when); const from = lastDay && lastDay < tomorrow ? S.today() : tomorrow; return d > from ? d : from; };
  for (const i of items) {
    const all = await candidates(c, me, i, price); const on = all.filter((o) => chosen(i, o)); const usable = on.filter((o) => o.factor && !(lastDay && goDay(o.ready_at) > lastDay)); pool.set(i.item_id, usable); // eslint-disable-line no-await-in-loop
    const add = (why, extra = {}) => problems.push({ item_id: i.item_id, name: i.name, why, ...extra });
    if (!on.length) add(all.length ? 'none_exact' : 'no_match'); else if (!on.some((o) => o.factor)) add('unit_differs', { unit: i.unit, units: [...new Set(on.map((o) => o.unit))].slice(0, 3) }); else if (!usable.length) add('too_late', { eta: on.map((o) => o.ready_at).sort((a, b) => a - b)[0] });
    else { const have = r3(usable.reduce((n, o) => n + o.available / o.factor, 0)); const one = usable.some((o) => o.enough && o.fit); if (have < i.qty) add('not_enough', { available: have, unit: i.unit }); else if (!one && !l.allow_split) add('split_needed'); else if (!one && usable.every((o) => o.need < o.min_qty)) add('below_min', { min: Math.min(...usable.map((o) => o.min_qty)), unit: usable[0].unit }); }
  }
  const stop = (extra) => ({ plans: [], problems: [...problems, ...extra] }); if (problems.length) return stop([]);

  // จุดรับที่น่าใช้: ของแต่ละรายการเอาตัวเลือกที่ถูกสุดและที่ครอบคลุมหลายรายการก่อน
  const cover = new Map(); for (const [k, list] of pool) for (const o of list) { if (!cover.has(o.site)) cover.set(o.site, { site: o.site, lat: o.lat, lng: o.lng, items: new Set(), rank: 99 }); const s = cover.get(o.site); s.items.add(k); s.rank = Math.min(s.rank, list.filter((x) => x.per_asked < o.per_asked).length); }
  const sites = [...cover.values()].sort((a, b) => b.items.size - a.items.size || a.rank - b.rank).slice(0, 12); const seen = new Map();
  for (const set of subsets(sites, st.plan_max_sites)) {
    const inSet = new Set(set.map((s) => s.site)); const used = new Map(); const lines = []; let ok = items.every((i) => pool.get(i.item_id).some((o) => inSet.has(o.site))); if (!ok) continue; // eslint-disable-line no-continue
    for (const i of items) { const a = await allocate(i, pool.get(i.item_id).filter((o) => inSet.has(o.site)), used, l.allow_split, price); if (!a) { ok = false; break; } for (const p of a.parts) { used.set(p.o.key, r3((used.get(p.o.key) || 0) + p.qty)); lines.push({ i, ...p }); } } // eslint-disable-line no-await-in-loop
    if (!ok) continue; const key = lines.map((x) => `${x.i.item_id}:${x.o.key}:${x.qty}`).sort().join(' '); if (seen.has(key)) continue; // eslint-disable-line no-continue
    // สินค้าเดียวกันใช้กับหลายรายการ: คิดราคาตามจำนวนรวม
    for (const k of new Set(lines.map((x) => x.o.key))) { const same = lines.filter((x) => x.o.key === k); if (same.length > 1) { const p = await price(same[0].o, used.get(k)); same.forEach((x) => { x.unit_price = p.unit_price; x.amount = cents(p.unit_price * x.qty); }); } } // eslint-disable-line no-await-in-loop
    const at = [...new Map(lines.map((x) => [x.o.site, x.o])).values()]; seen.set(key, { lines, sites: at, goods: cents(lines.reduce((n, x) => n + x.amount, 0)), km: roughKm(at, l.deliver_to), wait: lines.filter((x) => x.o.preorder).length, unsure: lines.filter((x) => x.o.qc !== 'pass').length, ready_at: new Date(Math.max(...lines.map((x) => +x.o.ready_at))) });
  }
  const all = [...seen.values()]; if (!all.length) return stop([{ why: 'too_many_places', max: st.plan_max_sites }]);
  const quick = (p) => p.goods + p.km * 15; const cost = (a, b) => quick(a) - quick(b); const few = (a, b) => a.sites.length - b.sites.length || cost(a, b); const sure = (a, b) => a.wait - b.wait || a.ready_at - b.ready_at || a.unsure - b.unsure || cost(a, b);
  const short = new Set([...all.sort(cost).slice(0, 6), ...all.slice().sort(few).slice(0, 3), ...all.slice().sort(sure).slice(0, 3)]); const mix = (await c.query('SELECT cargo_a, cargo_b FROM logistics.cargo_conflict WHERE active')).rows; const good = []; const out = [];
  for (const p of short) {
    const day = goDay(p.ready_at); const ls = p.lines.map((x) => ({ item_id: x.i.item_id, item: x.i.name, asked: x.i.qty, asked_unit: x.i.unit, key: x.o.key, source: x.o.source, product_id: x.o.product_id, branch_id: x.o.branch_id, tail_id: x.o.tail_id || null, product: x.o.name, seller: x.o.seller, site: x.o.site, site_name: x.o.site_name, address: x.o.address, province: x.o.province, lat: x.o.lat, lng: x.o.lng, contact_name: x.o.contact_name, contact_phone: x.o.contact_phone, unit: x.o.unit, qty: x.qty, unit_price: x.unit_price, amount: x.amount, preorder: x.o.preorder, eta: x.o.preorder ? x.o.eta : null, ready: +x.o.ready_at, qc: x.o.qc || null, missing: x.o.missing, pay_when: x.o.pay_when, cargo_type: x.o.cargo_type, lo: x.o.lo, hi: x.o.hi, kg: x.o.weight_kg ? r3(x.qty * x.o.weight_kg) : null, m3: x.o.volume_m3 ? r3(x.qty * x.o.volume_m3) : null }));
    const noKg = ls.filter((x) => !x.kg).map((x) => x.product); let trucks = []; let freight = null; let arrive = null;
    if (noKg.length) trucks = [{ why: 'weight_missing', names: noKg }]; else { const gs = groupTrucks(ls, mix); for (const [n, g] of gs.entries()) { g.forEach((x) => { x.truck = n + 1; }); const go = goDay(Math.max(...g.map((x) => x.ready))); trucks.push({ seq: n + 1, day: go, ...await truckPlan(c, l, g, go, pct > 0) }); } const no = trucks.find((t) => ['too_heavy', 'cannot_mix', 'too_many_stops'].includes(t.why)); if (no) { out.push({ why: no.why, detail: no.detail, kg: no.kg }); continue; } if (trucks.every((t) => t.freight !== undefined)) { freight = cents(trucks.reduce((n, t) => n + t.freight, 0)); trucks.forEach((t) => { t.gather = gatherOf(ls.filter((x) => x.truck === t.seq), pct); }); } arrive = trucks.map((t) => t.arrive_at).filter(Boolean).sort((a, b) => b - a)[0] || null; } // eslint-disable-line no-await-in-loop, no-continue
    if (noKg.length) ls.forEach((x) => { x.truck = 1; }); if (lastDay && arrive && dayOf(arrive) > lastDay) { out.push({ why: 'arrive_late', arrive_at: arrive }); continue; } // eslint-disable-line no-continue
    const total = cents(p.goods + (freight || 0) + trucks.reduce((n, t) => n + (t.gather || 0), 0)); if (l.budget !== null && total > l.budget) { out.push({ why: 'over_budget', total }); continue; } // eslint-disable-line no-continue
    good.push({ p, lines: ls, trucks, freight, total, arrive, day });
  }
  if (!good.length) { const cheap = out.filter((x) => x.why === 'over_budget').sort((a, b) => a.total - b.total)[0]; return stop(cheap ? [cheap] : [out[0]]); }
  // คิดค่ารถไม่ได้ ห้ามชนะด้วยยอดที่ดูถูกกว่าความจริง
  const real = (a, b) => Number(a.freight === null) - Number(b.freight === null) || a.total - b.total; const pickBy = { cost: real, few: (a, b) => a.p.sites.length - b.p.sites.length || real(a, b), sure: (a, b) => a.p.wait - b.p.wait || a.p.ready_at - b.p.ready_at || a.p.unsure - b.p.unsure || real(a, b) };
  const win = new Map(); for (const [k, f] of Object.entries(pickBy)) { const [g] = good.slice().sort(f); win.set(g, [...(win.get(g) || []), k]); } for (const g of good.slice().sort(real)) { if (win.size >= 3) break; if (!win.has(g)) win.set(g, ['next']); }
  let n = 0; for (const [g, kinds] of win) { n += 1; await c.query('INSERT INTO market.buy_plan (list_id, revision, seq, kinds, data, goods, freight, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(mins => $8::int))', [id, l.revision, n, kinds, JSON.stringify({ gather_percent: pct, lines: g.lines, trucks: g.trucks, pickup_day: g.day, arrive_at: g.arrive, sites: g.p.sites.length }), g.p.goods, g.freight, st.quote_minutes]); } // eslint-disable-line no-await-in-loop
  return { plans: await plansOf(c, l), problems: [], tried: all.length };
}
/** ค่ารวบรวมสินค้าของรถคันนี้ ปัดเศษต่อคำสั่งซื้อเหมือนตอนเรียกรถจริง */
const gatherOf = (lines, pct) => { if (!pct) return 0; const by = new Map(); for (const x of lines) { const k = `${x.branch_id}|${x.tail_id || ''}`; by.set(k, (by.get(k) || 0) + x.amount); } return cents([...by.values()].reduce((n, v) => n + GA.part(cents(v), pct), 0)); };
/** ค่ารถของแผน: ราคาที่เลือกจากคิวหรือรถ แทนราคากลางของคันนั้น */
const planOut = (r, asks = new Map()) => {
  const trucks = r.data.trucks.map((t) => { const a = asks.get(`${r.plan_id}|${t.seq}`) || null; return { ...t, gather: t.freight === undefined ? 0 : gatherOf(r.data.lines.filter((x) => x.truck === t.seq), r.data.gather_percent), ask: a, agreed: a && a.chosen ? a.chosen.total : null }; }); const freight = trucks.length && trucks.every((t) => t.agreed !== null || t.freight !== undefined) ? cents(trucks.reduce((n, t) => n + (t.agreed ?? t.freight), 0)) : null;
  return { plan_id: r.plan_id, kinds: r.kinds, goods: r.goods, freight, gather: r.data.gather_percent ? { percent: r.data.gather_percent, amount: cents(trucks.reduce((n, t) => n + t.gather, 0)) } : null, total: cents(r.goods + (freight || 0) + trucks.reduce((n, t) => n + t.gather, 0)), expires_at: r.expires_at, pickup_day: r.data.pickup_day, arrive_at: r.data.arrive_at, sites: r.data.sites, trucks, lines: r.data.lines.map(({ lat: _a, lng: _b, contact_name: _c, contact_phone: _d, address: _e, ready: _f, m3: _g, ...x }) => x) };
};
const PLAN = 'SELECT plan_id, list_id, revision, kinds, data, goods::float8 AS goods, freight::float8 AS freight, expires_at, used_at FROM market.buy_plan';
const plansOf = async (c, l) => { const asks = await FA.forPlans(c, l.list_id); return (await c.query(`${PLAN} WHERE list_id = $1 AND revision = $2 AND used_at IS NULL AND expires_at > now() ORDER BY seq`, [l.list_id, l.revision])).rows.map((r) => planOut(r, asks)); };
const planOf = async (c, l, id) => { const p = isUuid(str(id)) ? (await c.query(`${PLAN} WHERE plan_id = $1 AND list_id = $2 FOR UPDATE`, [str(id), l.list_id])).rows[0] : null; if (!p) fail(404, 'plan_not_found'); return p; };
const planOk = (l, p) => { if (l.status !== 'draft') fail(409, 'list_locked', { status: l.status }); if (p.revision !== l.revision || p.expires_at <= new Date()) fail(409, 'plan_expired'); };

// ------------------------------------------------------------------ ยืนยัน
/** ใบเสนอราคาปัจจุบันของทุกร้านในแผน และราคาที่ต่างจากตอนจัดแผน */
async function requote(c, me, l, p) {
  const lots = new Map(); for (const x of p.data.lines) { const k = `${x.truck}|${x.tail_id || ''}`; if (!lots.has(k)) lots.set(k, { truck: x.truck, tail: x.tail_id, lines: new Map() }); const m = lots.get(k).lines; const s = m.get(x.key) || { ...x, qty: 0, amount: 0 }; s.qty = r3(s.qty + x.qty); s.amount = cents(s.amount + x.amount); m.set(x.key, s); }
  const changed = []; const quotes = [];
  /* eslint-disable no-await-in-loop */
  for (const g of lots.values()) {
    const ls = [...g.lines.values()]; const q = await S.quote(c, me, { ...(g.tail ? { tail_id: g.tail } : {}), lines: ls.map((x) => ({ product_id: x.product_id, branch_id: x.branch_id, qty: x.qty })), modes: Object.fromEntries(ls.map((x) => [x.branch_id, 'buyer_arranges'])), deliver_to: l.deliver_to });
    for (const x of ls) { const now = q.groups.flatMap((z) => z.lines.map((y) => ({ ...y, branch_id: z.branch_id }))).find((y) => y.product_id === x.product_id && y.branch_id === x.branch_id); if (Math.abs(now.amount - x.amount) > 0.01) changed.push({ name: x.product, seller: x.seller, was: x.amount, now: now.amount, key: x.key, truck: x.truck, unit_price: now.unit_price }); } quotes.push({ g, id: q.quote_id });
  }
  /* eslint-enable no-await-in-loop */
  return { changed, quotes };
}
/** ใช้ราคาปัจจุบันกับแผนเดิม (ร้าน จำนวน และรถที่เลือกไว้ไม่เปลี่ยน) */
async function reprice(c, me, id, b) {
  const l = await listOf(c, me, id, { lock: true }); const p = await planOf(c, l, b.plan_id); planOk(l, p); const { changed } = await requote(c, me, l, p);
  for (const x of p.data.lines) { const n = changed.find((z) => z.key === x.key && z.truck === x.truck); if (n) { x.unit_price = n.unit_price; x.amount = cents(n.unit_price * x.qty); } }
  await c.query('UPDATE market.buy_plan SET data = $2, goods = $3, expires_at = GREATEST(expires_at, now() + make_interval(mins => $4::int)) WHERE plan_id = $1', [p.plan_id, JSON.stringify(p.data), cents(p.data.lines.reduce((n, x) => n + x.amount, 0)), (await setting(c)).quote_minutes]); return { changed: changed.length };
}
async function confirm(c, me, id, b) {
  const l = await listOf(c, me, id, { lock: true }); const p = await planOf(c, l, b.plan_id); if (p.used_at) return { repeat: true }; planOk(l, p); const note = text(b.note, 'note', 0, 250); await FA.settle(c, l, p.plan_id); const { changed, quotes } = await requote(c, me, l, p);
  /* eslint-disable no-await-in-loop */
  if (changed.length) fail(409, 'plan_price_changed', { changed }); const made = [];
  for (const q of quotes) { const r = await S.place(c, me, { quote_id: q.id, note: [`รายการซื้อ ${l.list_no}`, note].filter(Boolean).join(' · ') }); const ids = r.sales.map((s) => s.sale_id); await c.query('UPDATE market.sale SET buy_list_id = $2, buy_truck = $3 WHERE sale_id = ANY($1::uuid[])', [ids, id, q.g.truck]); made.push(...ids); }
  /* eslint-enable no-await-in-loop */
  await c.query('UPDATE market.buy_plan SET used_at = now() WHERE plan_id = $1', [p.plan_id]); await c.query(`UPDATE market.buy_list SET status = 'ordered', updated_at = now() WHERE list_id = $1`, [id]); await M.log(c, { subject: 'buy_list', id, action: 'ordered', detail: { name: l.list_no, amount: p.goods, orders: made.length }, actor: S.buyerActor(me) }); return { repeat: false, sales: made };
}
/** ร้านไม่รับหรือของหมดเวลา: เปิดรายการใหม่เฉพาะส่วนที่ขาด ให้ผู้ซื้อหาร้านแทนเอง */
async function again(c, me, id) {
  const l = await listOf(c, me, id, { lock: true }); if (l.status !== 'ordered') fail(409, 'list_locked', { status: l.status }); const p = (await c.query(`${PLAN} WHERE list_id = $1 AND used_at IS NOT NULL`, [id])).rows[0]; const dead = new Set((await c.query(`SELECT n.product_id, s.branch_id, s.tail_id FROM market.sale s JOIN market.sale_line n USING (sale_id) WHERE s.buy_list_id = $1 AND s.status IN ('rejected', 'cancelled', 'expired')`, [id])).rows.map((r) => `${r.product_id}|${r.branch_id}|${r.tail_id || ''}`)); const items = new Map((await itemsOf(c, id)).map((i) => [i.item_id, i])); const want = new Map();
  for (const x of p.data.lines.filter((y) => dead.has(y.key))) { const i = items.get(x.item_id); const same = p.data.lines.filter((y) => y.item_id === x.item_id); const share = same.length === 1 ? i.qty : r3(i.qty * x.qty / same.reduce((n, y) => n + y.qty, 0)); want.set(i.item_id, r3((want.get(i.item_id) || 0) + share)); } if (!want.size) fail(409, 'nothing_left');
  return save(c, me, null, { title: `${l.title} (ส่วนที่ขาด)`.slice(0, 120), deliver_to: l.deliver_to, need_by: l.need_by && l.need_by >= S.today() ? l.need_by : null, allow_split: l.allow_split, items: [...want].map(([k, qty]) => { const i = items.get(k); return { name: i.name, spec: i.spec, category_code: i.category_code, qty, unit: i.unit, unit_kg: i.unit_kg, sub_ok: i.sub_ok }; }) });
}

// ------------------------------------------------------------------ รถเก็บของหลายร้าน
const LIVE = `('placed', 'priced', 'confirmed')`;
/** นัดเก็บของ: เปิดรอบให้ร้านเห็นเวลาและกดแพ็กเสร็จ · เลือกบางคำสั่งซื้อ = แยกเที่ยว */
async function book(c, me, id, b) {
  const l = await listOf(c, me, id, { lock: true }); if (l.status !== 'ordered') fail(409, 'list_locked', { status: l.status }); const from = new Date(M.isDate(str(b.at).slice(0, 10)) && /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(str(b.at)) ? `${str(b.at)}:00+07:00` : NaN); if (Number.isNaN(+from) || from < Date.now() || from > Date.now() + 60 * DAY) bad('at');
  const ids = Array.isArray(b.sale_ids) ? [...new Set(b.sale_ids.map(str))] : []; if (!ids.length || ids.some((x) => !isUuid(x))) bad('sale_ids'); const sales = (await c.query('SELECT * FROM market.sale WHERE sale_id = ANY($1::uuid[]) AND buy_list_id = $2 ORDER BY sale_id FOR UPDATE', [ids, id])).rows; if (sales.length !== ids.length) fail(404, 'order_not_found');
  for (const s of sales) { if (s.status !== 'confirmed') fail(409, 'not_confirmed', { sale_no: s.sale_no }); await S.gate(c, s); if (s.mode !== 'buyer_arranges') fail(409, 'wrong_mode', { mode: s.mode }); if (await S.roundOf(c, s)) fail(409, 'in_round', { sale_no: s.sale_no }); if (!(await S.linesOf(c, s)).some((x) => x.left > 0)) fail(409, 'nothing_left', { sale_no: s.sale_no }); if ((await c.query(`SELECT 1 FROM procurement.transport_job WHERE source_type = 'market' AND source_ref LIKE $1 || ':%' AND status IN ('open', 'assigned')`, [s.sale_id])).rowCount) fail(409, 'transport_job_exists', { sale_no: s.sale_no }); } // eslint-disable-line no-await-in-loop
  const w = (await c.query(`SELECT sum((n.qty - n.moving_qty - n.accepted_qty - n.dropped_qty) * n.weight_kg)::float8 AS kg, bool_or(n.weight_kg IS NULL) AS unknown, bool_or(p.temp_min_c IS NOT NULL) AS cold FROM market.sale_line n JOIN market.product p USING (product_id) WHERE n.sale_id = ANY($1::uuid[])`, [ids])).rows[0]; if (w.unknown) fail(409, 'weight_missing'); const cls = classesFor(w.kg, w.cold, l.deliver_to.access); if (!cls.length) fail(409, 'too_heavy', { kg: r3(w.kg) });
  const to = new Date(+from + 4 * HOUR); const actor = S.buyerActor(me); const r = (await c.query(`INSERT INTO market.ship_round (buy_list_id, name, cutoff_at, window_from, window_to, docks, status, created_by) VALUES ($1, $2, $3, $3, $4, 1, 'closed', $5) RETURNING round_id, round_no`, [id, `รถเก็บของ ${l.list_no}`, from, to, actor])).rows[0];
  const load = (await c.query('INSERT INTO market.ship_load (round_id, seq, vehicle_class, slot_from, slot_to, note) VALUES ($1, 1, $2, $3, $4, $5) RETURNING load_id', [r.round_id, cls[0], from, to, text(b.note, 'note', 0, 300)])).rows[0].load_id; if (new Set(sales.map((s) => s.buy_truck)).size === 1) await FA.atBook(c, l, sales[0].buy_truck, from);
  for (const s of sales) { await c.query('INSERT INTO market.ship_sale (round_id, sale_id, org_id, load_id, added_by) VALUES ($1, $2, $3, $4, $5)', [r.round_id, s.sale_id, s.seller_org_id, load, actor]); await S.say(c, s, 'round_in', actor, { reason: `รถเก็บของ ${l.list_no}` }); await WN.add(c, { org: s.seller_org_id }, { kind: 'market_round', id: r.round_id }, 'ผู้ซื้อนัดรถมารับของ', `${s.sale_no} จาก ${s.buyer_name} — แพ็กให้เสร็จก่อน ${new Date(from).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} แล้วกดแพ็กเสร็จ`, R.link(r.round_id)); } // eslint-disable-line no-await-in-loop
}
async function loadOf(c, me, id, loadId) {
  const l = await listOf(c, me, id, { lock: true }); const x = isUuid(loadId) ? (await c.query('SELECT l.*, r.round_no FROM market.ship_load l JOIN market.ship_round r USING (round_id) WHERE l.load_id = $1 AND r.buy_list_id = $2 FOR UPDATE OF l, r', [loadId, id])).rows[0] : null; if (!x) fail(404, 'load_not_found'); if (x.status !== 'plan') fail(409, 'truck_called');
  return { l, load: x, r: (await c.query('SELECT * FROM market.ship_round WHERE round_id = $1', [x.round_id])).rows[0] };
}
/** เลือกรถเล็กสุดที่ขึ้นของที่แพ็กจริงได้ แล้วคิดเส้นทางและราคา */
async function fit(c, l, r, load, actor) {
  const kg = (await c.query(`SELECT COALESCE(sum(COALESCE(g.kg, (SELECT sum((n.qty - n.moving_qty - n.accepted_qty - n.dropped_qty) * n.weight_kg) FROM market.sale_line n WHERE n.sale_id = g.sale_id))), 0)::float8 AS kg, bool_or(EXISTS (SELECT 1 FROM market.sale_line n JOIN market.product p USING (product_id) WHERE n.sale_id = g.sale_id AND p.temp_min_c IS NOT NULL)) AS cold FROM market.ship_sale g WHERE g.load_id = $1 AND g.active`, [load.load_id])).rows[0]; const cls = classesFor(kg.kg, kg.cold, l.deliver_to.access); if (!cls.length) fail(409, 'too_heavy', { kg: r3(kg.kg) }); let err = null; let p = null;
  for (const vc of cls) { try { p = await R.plan(c, null, r, { ...load, vehicle_class: vc }, actor); if (p.pv.ok) return p; } catch (e) { if (!e || !e.body || e.body.error !== 'no_pricing_rule') throw e; err = e; } } // eslint-disable-line no-await-in-loop
  if (p) return p; throw err;
}
const waitingFor = async (c, load) => (await c.query(`SELECT s.sale_id, s.sale_no, o.org_name AS seller FROM market.ship_sale g JOIN market.sale s USING (sale_id) JOIN identity.organization o ON o.org_id = g.org_id WHERE g.load_id = $1 AND g.active AND g.ready_at IS NULL ORDER BY s.sale_no`, [load.load_id])).rows;
/** รถคันที่เท่าไรในแผน (ของจากคันเดียวกันทั้งหมดเท่านั้นจึงใช้ราคาที่ตกลงไว้ได้) */
const truckOf = async (c, loadId) => { const t = (await c.query('SELECT DISTINCT s.buy_truck FROM market.ship_sale g JOIN market.sale s USING (sale_id) WHERE g.load_id = $1 AND g.active', [loadId])).rows; return t.length === 1 ? t[0].buy_truck : null; };
async function preview(c, me, id, loadId) { const { l, load, r } = await loadOf(c, me, id, loadId); const p = await fit(c, l, r, load, S.buyerActor(me)); return { agreed: await FA.deal(c, id, await truckOf(c, loadId)), gather: GA.forBuyer(await GA.calc(c, p.items)), ...R.planOut(p), waiting: await waitingFor(c, load) }; }
async function call(c, me, id, loadId, b, who) {
  const { l, load, r } = await loadOf(c, me, id, loadId); const wait = await waitingFor(c, load); if (wait.length) fail(409, 'goods_not_ready', { sellers: wait.map((w) => w.seller) });
  const p = await fit(c, l, r, load, S.buyerActor(me)); const truck = await truckOf(c, loadId); const deal = str(b.pricing_mode) === 'agreed' ? await FA.agreed(c, id, truck, load.slot_from, S.buyerActor(me)) : null; if (!deal) await FA.drop(c, id, truck);
  await c.query('UPDATE market.ship_load SET vehicle_class = $2 WHERE load_id = $1', [loadId, p.body.vehicle_class]); return R.launch(c, null, r, { ...load, vehicle_class: p.body.vehicle_class }, p, deal ? { ...b, pricing_mode: 'fixed' } : b, who, deal);
}
/** คิวที่ตกลงไว้หารถไม่ได้: เปิดงานเดิมให้รถอื่นรับในราคาเดิม */
async function openLoad(c, me, id, loadId) {
  await listOf(c, me, id, { lock: true }); const x = isUuid(loadId) ? (await c.query('SELECT l.job_id FROM market.ship_load l JOIN market.ship_round r USING (round_id) WHERE l.load_id = $1 AND r.buy_list_id = $2 AND l.job_id IS NOT NULL', [loadId, id])).rows[0] : null; if (!x) fail(404, 'load_not_found'); await FA.openToAll(c, x.job_id, S.buyerActor(me));
}
// ------------------------------------------------------------------ ขอราคาขนส่งก่อนยืนยัน
async function askFreight(c, me, id, b) { const l = await listOf(c, me, id, { lock: true, draft: true }); const p = await planOf(c, l, b.plan_id); planOk(l, p); await FA.open(c, me, l, p, b); }
async function onAsk(c, me, id, askId, fn) { await listOf(c, me, id, { lock: true, draft: true }); await fn(await FA.mine(c, me, id, askId)); }
/** เอาร้านที่ยังไม่พร้อมออกจากเที่ยวนี้ หรือยกเลิกนัดทั้งเที่ยว (ยังไม่เรียกรถ) */
async function drop(c, me, id, loadId, b) {
  const { load } = await loadOf(c, me, id, loadId); const all = (await c.query('SELECT s.sale_id, s.sale_no, g.org_id FROM market.ship_sale g JOIN market.sale s USING (sale_id) WHERE g.load_id = $1 AND g.active', [loadId])).rows; const ids = Array.isArray(b.sale_ids) && b.sale_ids.length ? b.sale_ids.map(str) : all.map((x) => x.sale_id); const out = all.filter((x) => ids.includes(x.sale_id)); if (!out.length) bad('sale_ids');
  await c.query('DELETE FROM market.ship_sale WHERE load_id = $1 AND sale_id = ANY($2::uuid[])', [loadId, out.map((x) => x.sale_id)]); if (out.length === all.length) { await c.query(`UPDATE market.ship_load SET status = 'cancelled', updated_at = now() WHERE load_id = $1`, [loadId]); await c.query(`UPDATE market.ship_round SET status = 'cancelled', updated_at = now() WHERE round_id = $1`, [load.round_id]); }
  for (const s of out) await WN.add(c, { org: s.org_id }, { kind: 'market_round', id: load.round_id }, 'ผู้ซื้อยกเลิกนัดรับของเที่ยวนี้', `${s.sale_no} — ผู้ซื้อจะนัดใหม่`, R.link(load.round_id)); // eslint-disable-line no-await-in-loop
}

// ------------------------------------------------------------------ มุมมอง
const lists = async (c, me) => (await c.query(`SELECT l.list_id, l.list_no, l.title, l.status, l.created_at, to_char(l.need_by, 'YYYY-MM-DD') AS need_by, l.deliver_to->>'province' AS province, (SELECT count(*)::int FROM market.buy_item i WHERE i.list_id = l.list_id) AS items, (SELECT string_agg(i.name, ', ' ORDER BY i.seq) FROM market.buy_item i WHERE i.list_id = l.list_id) AS names, (SELECT count(*)::int FROM market.sale s WHERE s.buy_list_id = l.list_id) AS orders, (SELECT count(*)::int FROM market.sale s WHERE s.buy_list_id = l.list_id AND s.status IN ${LIVE}) AS live FROM market.buy_list l WHERE l.buyer_type = $1 AND l.buyer_id = $2 AND l.status <> 'cancelled' ORDER BY l.created_at DESC LIMIT 60`, [me.type, me.id])).rows;
const LOADS = `SELECT l.load_id, l.status, l.slot_from, l.vehicle_class, r.round_no, j.job_id, j.job_no, j.status AS job_status, j.pricing_mode, j.bid_closes_at, (SELECT to_jsonb(x)->>'queue_id' IS NOT NULL FROM logistics.dispatch_run x WHERE x.job_id = j.job_id) AS queue_only, (SELECT to_jsonb(x)->>'queue_empty_at' IS NOT NULL FROM logistics.dispatch_run x WHERE x.job_id = j.job_id) AS queue_empty, j.eta_at, j.track_token, COALESCE(j.agreed_price, j.system_price)::float8 AS freight, to_jsonb(j)->'gather' AS gather, j.vehicle_snapshot->>'license_plate' AS plate, j.driver_snapshot->>'name' AS driver, co.org_name AS carrier, (SELECT json_agg(json_build_object('bid_id', z.bid_id, 'price', z.price::float8, 'note', z.note, 'carrier', y.org_name) ORDER BY z.price, z.created_at) FROM procurement.transport_job_bid z JOIN identity.organization y ON y.org_id = z.carrier_org_id WHERE z.job_id = j.job_id AND z.status = 'active') AS bid_list
   FROM market.ship_round r JOIN market.ship_load l USING (round_id) LEFT JOIN procurement.transport_job j ON j.job_id = l.job_id LEFT JOIN identity.organization co ON co.org_id = j.carrier_org_id WHERE r.buy_list_id = $1 AND l.status <> 'cancelled' ORDER BY r.created_at`;
async function view(c, me, id) {
  const l = await listOf(c, me, id); const { buyer_type: _t, buyer_id: _i, ...head } = l; const items = await itemsOf(c, id); if (l.status !== 'ordered') return { ...head, items, plans: l.status === 'draft' ? await plansOf(c, l) : [] };
  const plan = (await c.query(`${PLAN} WHERE list_id = $1 AND used_at IS NOT NULL`, [id])).rows[0]; const sales = (await c.query(`SELECT ${S.LIST_COLS}, s.buy_truck, g.load_id, g.ready_at, g.active AS on_round, m.goods::float8 AS goods FROM ${S.LIST_FROM} LEFT JOIN LATERAL (SELECT x.load_id, x.ready_at, x.active FROM market.ship_sale x JOIN market.ship_load z USING (load_id) WHERE x.sale_id = s.sale_id AND z.status <> 'cancelled' ORDER BY x.active DESC, x.added_at DESC LIMIT 1) g ON true WHERE s.buy_list_id = $1 ORDER BY s.buy_truck, s.sale_no`, [id])).rows.map((s) => ({ ...s, province: TH_PROVINCE_NAME[s.province_code], can_book: s.status === 'confirmed' && !s.goods_done && !s.trips_open && !s.on_round && !s.ask && !(s.tail && s.tail.waiting_count) && !(s.pay_when === 'before' && s.balance > 0) }));
  return { ...head, items, plan: plan ? planOut(plan, await FA.forPlans(c, id)) : null, sales, loads: (await c.query(LOADS, [id])).rows.map((x) => ({ ...x, gather: GA.forBuyer(x.gather), vehicle: FP.VEHICLE_TH[x.vehicle_class] })), lost: sales.filter((s) => ['rejected', 'cancelled', 'expired'].includes(s.status)).length };
}
const tick = async (c) => ((await ready(c)) ? (await FA.tick(c)) + (await DL.tick(c)) : 0);
let started = false;
function start() {
  if (started || process.env.NODE_ENV === 'test') return; started = true; const { withSessionContext } = require('../db/pool'); // eslint-disable-line global-require
  require('./jobs').schedule('market-sourcing', 60e3, () => withSessionContext('platform', null, (c) => txn(c, () => tick(c))), { firstDelayMs: 80e3 }); // eslint-disable-line global-require
}
module.exports = { candidates, pricer, unitOf, classesFor, haggle, reprice, openLoad, askFreight, onAsk, tick, start, status, setting, ready, needOpen, parse, listOf, save, cancel, match, pick, ask, plans, confirm, again, book, preview, call, drop, lists, view, groupTrucks, subsets, missing, tokens, norm };
