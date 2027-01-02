/**
 * แผงวันนี้: หน้าแรกของร้านอาหารสด (ไก่ หมู ปลา อาหารทะเล ผัก ผลไม้) — อ่านจากคำสั่งซื้อ สต๊อก และข้อเสนอเดิม ไม่มีตารางใหม่
 *   confirm   คำสั่งซื้อใหม่ที่ยังไม่ตอบ · pay = ยืนยันแล้วรอลูกค้าโอน · prepare = ต้องเตรียมวันนี้ · later = นัดส่งวันหลัง · moving = ออกไปแล้วรอลูกค้ารับ
 *   items     รวมของที่ต้องเตรียมวันนี้ตามชนิดสินค้า · orders = เรียงตามเวลาส่ง
 *   lines     ของที่ต้องเตรียมแยกตามสายส่ง (คิวรถ ภาค มารับเอง) พร้อมจำนวนกล่องและน้ำหนัก
 *   stock     ของที่ขายได้ตอนนี้ พร้อมจุดที่ต้องรีบขายหรือเติม
 *   tails     ตู้คอนเทนเนอร์ที่ยังไม่จบและออเดอร์ของตู้ (lib/tailToday.js) แยกจากออเดอร์และสต๊อกของแผง
 * พนักงานเห็นเฉพาะสาขาของตน
 */
const DAY = `(now() AT TIME ZONE 'Asia/Bangkok')::date`;
/** ยังไม่ส่งครบ */
const LEFT = '(l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty)';
/** สินค้าที่รับวันเชือดและโรงเชือด */
const { MEAT } = require('./marketShow');
const QS = require('./queueShip');
const M = require('./marketCore');
const FL = require('./marketFlash');
const GT = require('./marketGate');

/** ร้านอาหารสดหรือไม่: food = สมัครเป็นร้านอาหารสด หรือขายแต่อาหารสด · fresh = มีอาหารสดขาย · meat = ขายแต่เนื้อสัตว์ · start = หมวดที่เปิดไว้ให้ตอนเพิ่มสินค้าแรก */
async function kindOf(c, me) {
  const set = await kindSet(c, me); const plant = set === 'plant'; const importer = set === 'importer'; const cold = set === 'cold'; const { type, ...k } = await kindOnly(c, me); const open = await kindReady(c); const kinds = open ? ['stall', 'plant', ...(await importerReady(c) ? ['importer'] : []), ...(await coldReady(c) ? ['cold'] : [])] : [];
  return { ...k, ...(plant ? { food: true, start: k.start || 'fresh_chicken' } : importer ? { food: true, start: k.start === 'fresh_vegetable' || !k.start ? 'fresh_fruit' : k.start } : cold ? { food: true, start: k.start || 'food_frozen' } : {}), plant, importer, cold, kinds, kind_open: open, ask_kind: open && !set ? await askOf(c, me, type, kinds) : false };
}
/** ร้านที่ยังไม่บอกว่าเป็นกิจการแบบไหน: ตัวเลือกที่ถาม · ร้านเนื้อสัตว์ = แผงหรือโรงเชือด · สมัครเป็นผู้นำเข้า ขายผักผลไม้หรืออาหารทะเล หรือเคยประกาศตู้ = แผงหรือผู้นำเข้า */
async function askOf(c, me, type, kinds) {
  const ice = kinds.filter((k) => k === 'cold'); if (type === 'MeatSupplier') return ['stall', 'plant', ...ice]; if (!kinds.includes('importer')) return false;
  const yes = ['ProduceSupplier', 'SeafoodSupplier'].includes(type) || await require('./memberCatalog').isImporter(c, me) || (await c.query('SELECT 1 FROM market.tail WHERE org_id = $1 LIMIT 1', [me])).rowCount > 0; // eslint-disable-line global-require
  return yes ? ['stall', 'importer', ...ice] : false;
}
let frozen = false;
/** รัน grant_market_store_cs1.sql แล้วหรือยัง: กิจการแบบห้องเย็น */
const coldReady = async (c) => { if (!frozen) frozen = (await c.query(`SELECT 1 FROM pg_constraint WHERE conname = 'shop_profile_kind_check' AND pg_get_constraintdef(oid) LIKE '%cold%'`)).rowCount > 0; return frozen; };
let imp = false;
/** รัน grant_market_importer_im1.sql แล้วหรือยัง */
const importerReady = async (c) => { if (!imp) imp = (await c.query(`SELECT 1 FROM pg_constraint WHERE conname = 'shop_profile_kind_check' AND pg_get_constraintdef(oid) LIKE '%importer%'`)).rowCount > 0; return imp; };
let kinds = false;
const kindReady = async (c) => { if (!kinds) kinds = (await c.query(`SELECT to_regclass('market.shop_profile') IS NOT NULL AS ok`)).rows[0].ok; return kinds; };
/** กิจการที่เจ้าของเลือก: stall | plant (โรงเชือดหรือโรงแปรรูป) | importer (ผู้นำเข้า ขายท้ายตู้) · null = ยังไม่เลือก */
const kindSet = async (c, me) => ((await kindReady(c)) ? ((await c.query('SELECT kind FROM market.shop_profile WHERE org_id = $1', [me])).rows[0] || {}).kind || null : null);
const isPlant = async (c, me) => (await kindSet(c, me)) === 'plant';
async function saveKind(c, me, kind, actor) {
  if (!(await kindReady(c))) M.fail(503, 'plant_not_ready'); if (!['stall', 'plant', 'importer', 'cold'].includes(kind)) M.bad('kind'); if (kind === 'cold' && !(await coldReady(c))) M.fail(503, 'store_not_ready'); if (kind === 'importer' && !(await importerReady(c))) M.fail(503, 'importer_not_ready');
  await c.query('INSERT INTO market.shop_profile (org_id, kind, updated_by) VALUES ($1, $2, $3) ON CONFLICT (org_id) DO UPDATE SET kind = EXCLUDED.kind, updated_by = EXCLUDED.updated_by, updated_at = now()', [me, kind, actor]); await M.log(c, { org: me, subject: 'shop', id: me, action: `kind_${kind}`, detail: {}, actor });
}
async function kindOnly(c, me) {
  const type = (await c.query('SELECT org_type FROM identity.organization WHERE org_id = $1', [me])).rows[0].org_type;
  const kinds = (await c.query(`SELECT DISTINCT k.category_code, k.group_code FROM market.product p JOIN market.category k USING (category_code) WHERE p.org_id = $1 AND p.status <> 'archived'`, [me])).rows; const fresh = kinds.filter((k) => k.group_code === 'fresh');
  return { type, food: ['MeatSupplier', 'SeafoodSupplier', 'ProduceSupplier'].includes(type) || (fresh.length > 0 && fresh.length === kinds.length), fresh: fresh.length > 0, meat: fresh.length > 0 && fresh.every((k) => MEAT.includes(k.category_code)), start: { MeatSupplier: 'fresh_chicken', SeafoodSupplier: 'fresh_seafood', ProduceSupplier: 'fresh_vegetable' }[type] || null };
}

/** ของที่ต้องเตรียมวันนี้แยกตามสายส่ง: คิวรถที่ไปส่ง (เวลาปิดรับก่อนมาก่อน) · ลูกค้ามารับ · ร้านส่งเองแยกตามภาค */
async function byLine(c, rows) {
  const region = new Map((await c.query('SELECT province_name_th AS p, region_th AS r FROM registry.province')).rows.map((r) => [r.p, r.r])); const by = new Map(); const packs = new Map(); const queue = (r) => (r.ship && r.ship.via === 'queue' ? r.ship : null);
  for (const r of rows) {
    const q = queue(r); const kind = q ? 'queue' : r.mode === 'pickup' ? 'pickup' : r.mode === 'buyer_arranges' ? 'truck' : 'shop'; const name = q ? q.name : kind === 'shop' || kind === 'truck' ? region.get(r.province) || r.province : ''; const key = `${kind}|${q ? q.queue_id || q.phone : name}`;
    const g = by.get(key) || { kind, name, cutoff: q ? q.cutoff || null : null, address: q ? q.address || null : null, phone: q ? q.phone || null : null, orders: 0, boxes: 0, kg: 0, provinces: [], items: [], sales: [] };
    const left = r.items.filter((i) => i.qty > 0); g.orders += 1; if (r.province && kind !== 'pickup' && !g.provinces.includes(r.province)) g.provinces.push(r.province); g.sales.push({ sale_id: r.sale_id, sale_no: r.sale_no, buyer_name: r.buyer_name, province: r.province, boxes: q ? q.n : null });
    if (await QS.ready(c)) { const b = await QS.boxesOf(c, left.map((i) => ({ product_id: i.product_id, qty: Number(i.qty) }))); g.boxes += b.n; g.kg = QS.cents(g.kg + b.kg); packs.set(key, (packs.get(key) || 0) + b.missing.length); } else g.kg = QS.cents(g.kg + left.reduce((a, i) => a + Number(i.kg || 0) * i.qty, 0)); // eslint-disable-line no-await-in-loop
    for (const i of left) { const o = g.items.find((z) => z.product_id === i.product_id); if (o) o.qty = QS.cents(o.qty + Number(i.qty)); else g.items.push({ product_id: i.product_id, name: i.name, unit: i.unit, qty: Number(i.qty) }); }
    by.set(key, g);
  }
  const RANK = { queue: 0, shop: 1, truck: 2, pickup: 3 }; return [...by.entries()].map(([k, g]) => ({ ...g, boxes: packs.get(k) ? 0 : g.boxes })).sort((a, b) => RANK[a.kind] - RANK[b.kind] || String(a.cutoff || '99').localeCompare(String(b.cutoff || '99')) || b.orders - a.orders);
}

async function today(c, me, x) {
  const kind = await kindOf(c, me); const ask = x.branches ? false : kind.ask_kind; if (!kind.food && !kind.fresh) return { show: Boolean(ask), ...kind, ask_kind: ask, only_ask: Boolean(ask) || undefined, name: x.orgName };
  const a = [me, x.branches]; const MINE = 's.seller_org_id = $1 AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2::uuid[])) AND s.tail_id IS NULL';
  const stock = (await c.query(
    `SELECT p.product_id, b.branch_id, p.name, p.unit, p.photo_url, p.status, b.name AS branch_name, market.available(p.product_id, b.branch_id)::float8 AS available, pb.low_stock::float8 AS low_at, q.soon::float8 AS soon, q.expired::float8 AS expired, q.held::float8 AS held, q.stopped::float8 AS stopped, to_char(q.first_exp, 'YYYY-MM-DD') AS expires_on,
            (SELECT COALESCE(sum(m.qty), 0)::float8 FROM market.stock_move m JOIN market.lot l USING (lot_id) WHERE l.product_id = p.product_id AND l.branch_id = b.branch_id AND l.tail_id IS NULL AND m.kind = 'receive' AND (m.created_at AT TIME ZONE 'Asia/Bangkok')::date = ${DAY}) AS came,
            (SELECT COALESCE(sum(l.qty - l.dropped_qty), 0)::float8 FROM market.sale_line l JOIN market.sale s USING (sale_id) WHERE l.product_id = p.product_id AND s.branch_id = b.branch_id AND s.tail_id IS NULL AND s.status NOT IN ('rejected', 'cancelled', 'expired') AND (s.created_at AT TIME ZONE 'Asia/Bangkok')::date = ${DAY}) AS ordered
       FROM market.product p JOIN market.category k USING (category_code) JOIN market.product_branch pb USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id
       CROSS JOIN LATERAL (SELECT COALESCE(sum(l.on_hand - l.reserved) FILTER (WHERE l.status = 'ok' AND l.expires_on BETWEEN ${DAY} AND ${DAY} + 1), 0) AS soon, COALESCE(sum(l.on_hand) FILTER (WHERE l.expires_on < ${DAY}), 0) AS expired, COALESCE(sum(l.on_hand) FILTER (WHERE l.status = 'hold'), 0) AS held, COALESCE(sum(l.on_hand - l.reserved) FILTER (WHERE l.status = 'ok' AND NOT ${M.ON_SALE('l')}), 0) AS stopped, min(l.expires_on) FILTER (WHERE l.status = 'ok' AND l.on_hand > l.reserved AND l.expires_on >= ${DAY}) AS first_exp
                             FROM market.lot l WHERE l.product_id = p.product_id AND l.branch_id = b.branch_id AND l.tail_id IS NULL AND l.on_hand > 0) q
      WHERE p.org_id = $1 AND k.group_code = 'fresh' AND p.status IN ('active', 'paused') AND pb.selling AND b.kind = 'shop' AND b.status <> 'closed' AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) ORDER BY p.name, b.branch_code LIMIT 200`, a)).rows;
  const rows = (await c.query(
    `SELECT s.sale_id, s.sale_no, s.buyer_name, s.status, s.mode, s.slot_from, s.slot_to, s.created_at, to_jsonb(s)->>'weigh_state' AS weigh_state, s.deliver_to->>'province' AS province, s.ship_quote AS ship, b.name AS branch_name, m.total::float8 AS total, m.pending > 0 AS slip,
            CASE WHEN s.status = 'placed' THEN 'confirm' WHEN s.status = 'priced' OR to_jsonb(s)->>'weigh_state' = 'review' THEN 'pay' WHEN NOT z.left_any THEN 'moving' WHEN COALESCE(to_jsonb(s)->>'weigh_state', 'done') = 'done' AND s.pay_when <> 'after' AND m.balance > 0 THEN 'pay' WHEN COALESCE(s.deliver_date, (s.slot_from AT TIME ZONE 'Asia/Bangkok')::date) > ${DAY} THEN 'later' ELSE 'prepare' END AS step,
            z.items
       FROM market.sale s JOIN market.branch b USING (branch_id) JOIN market.v_sale_money m USING (sale_id)
       CROSS JOIN LATERAL (SELECT bool_or(${LEFT} > 0) AS left_any, json_agg(json_build_object('product_id', l.product_id, 'name', l.name, 'unit', l.unit, 'qty', GREATEST(${LEFT}, 0), 'kg', l.weight_kg) ORDER BY l.name) AS items FROM market.sale_line l WHERE l.sale_id = s.sale_id) z
      WHERE ${MINE} AND s.status IN ('placed', 'priced', 'confirmed') ORDER BY s.slot_from NULLS LAST, s.created_at LIMIT 500`, a)).rows;
  const n = (k) => rows.filter((r) => r.step === k).length; const items = new Map();
  for (const r of rows.filter((z) => z.step === 'prepare')) for (const i of r.items) if (i.qty > 0) { const o = items.get(i.product_id) || { ...i, qty: 0, orders: 0 }; o.qty = Math.round((o.qty + Number(i.qty)) * 1000) / 1000; o.orders += 1; items.set(i.product_id, o); }
  const lines = await byLine(c, rows.filter((r) => r.step === 'prepare')); for (const r of rows) r.ship = r.ship && r.ship.via === 'queue' ? { queue: r.ship.name, n: r.ship.n } : null;
  const sold = (await c.query(`SELECT count(*)::int AS orders, COALESCE(sum(m.goods), 0)::float8 AS amount FROM market.sale s JOIN market.v_sale_money m USING (sale_id) WHERE ${MINE} AND s.status NOT IN ('rejected', 'cancelled', 'expired') AND (s.created_at AT TIME ZONE 'Asia/Bangkok')::date = ${DAY}`, a)).rows[0];
  const offers = (await c.query(`SELECT count(*)::int AS n FROM market.deal WHERE seller_org_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[])) AND status = 'seller' AND expires_at > now()`, a)).rows[0].n;
  const box = await require('./tailToday').tails(c, me, x); // eslint-disable-line global-require
  return { show: true, ...kind, ask_kind: ask, tails: box.tails, tail_sold: box.sold, flash: kind.plant ? [] : await FL.forBuyer(c, { type: 'organization', id: me }, { limit: 8 }), my_flash: (await FL.forSeller(c, me, x, { brief: true })).live, live_open: await require('./stallLive').isOpen(c), gate: await GT.totals(c, me, x.branches), pickups: rows.filter((r) => r.step === 'prepare' && r.mode === 'pickup').length, name: x.orgName, day: (await c.query(`SELECT to_char(${DAY}, 'YYYY-MM-DD') AS d`)).rows[0].d, branches: new Set(stock.map((s) => s.branch_id)).size,
    counts: { confirm: n('confirm'), pay: n('pay'), prepare: n('prepare'), later: n('later'), moving: n('moving'), slip: rows.filter((r) => r.slip).length, offers }, sold, lines,
    items: [...items.values()].sort((p, q) => q.qty - p.qty), orders: rows.filter((r) => ['confirm', 'prepare'].includes(r.step)).sort((p, q) => (p.step === q.step ? 0 : p.step === 'confirm' ? -1 : 1)).slice(0, 20),
    stock: stock.map((s) => ({ ...s, state: s.expired > 0 ? 'expired' : s.status === 'paused' ? 'paused' : s.available <= 0 ? 'out' : s.soon > 0 ? 'soon' : s.low_at !== null && s.available <= s.low_at ? 'low' : 'ok' })) };
}
module.exports = { today, kindOf, kindSet, isPlant, saveKind };
