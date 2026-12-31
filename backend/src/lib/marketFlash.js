/**
 * ขายด่วน (db/grant_market_plant_pl1.sql): ราคาลดที่มีจำนวนจำกัดและเวลาหมด ตัดสต๊อกเดียวกับที่ขายปกติ
 *   trade      ร้านและแผงที่ขายหมวดเดียวกันเห็นเท่านั้น (เช่น โรงเชือดขายให้แผงไก่) · all = ผู้ซื้อทุกคนที่เข้าตลาดได้
 *   priceWith  ใช้เมื่อถูกกว่าราคาที่ผู้ซื้อได้อยู่แล้ว ถึงขั้นต่ำ และจำนวนยังเหลือพอทั้งบรรทัด · ไม่พอ = ราคาปกติ
 *   use        นับจำนวนตอนสั่งจริงโดยล็อกแถว · ราคาหมดเวลาหรือถูกซื้อไปก่อน = ไม่เปิดคำสั่งซื้อในราคาอื่นให้เอง
 *   ways       วิธีรับของที่ร้านเลือก: pickup มารับเอง · truck เรียกรถไปส่ง (ร้านเรียกแล้วแจ้งค่ารถ หรือผู้ซื้อเรียกเอง ส่งได้ทุกจังหวัด) · queue ส่งเข้าคิวรถ
 *   แผงค้าอัจฉริยะ (db/grant_market_smart_stall_ss1.sql): starts_at ตั้งเวลาเริ่มได้ · per_buyer จำกัดต่อผู้ซื้อหนึ่งราย นับทุกคำสั่งซื้อที่ไม่ถูกยกเลิก · floor_price ราคาต่ำสุดที่ร้านตั้งไว้ เห็นเฉพาะร้าน
 *     audience = all เห็นถึงสมาชิกครัวเรือน และแจ้งผู้ที่ติดตามแผง (lib/smartStall.js)
 * เปิดได้เฉพาะเจ้าของร้าน · เป็นคนละส่วนกับ "ประกาศขายด่วนทั่วไทย" (routes/urgentSale.js) ที่มีค่าลงประกาศ
 */
const M = require('./marketCore');
const WN = require('./workNotify');
const { TH_PROVINCE_NAME } = require('./thProvinces');
const { fail, bad, str, isUuid, text, num } = M;

const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100; const baht = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 }); const HOURS = 72; const AHEAD = 7; const WAYS = ['pickup', 'truck', 'queue'];
/** แจ้งเตือนไม่ให้รบกวน: ร้านหนึ่งแจ้งได้วันละกี่ครั้ง · แผงหนึ่งได้รับวันละกี่ครั้ง · ครั้งละกี่ร้าน */
const TELL = { shop: 3, stall: 5, each: 200 }; const MEAT = ['fresh_chicken', 'fresh_pork'];
let on = false; let timed = false; const SS = () => require('./smartStall'); // eslint-disable-line global-require
/** รัน ss1 แล้ว = ตั้งเวลาเริ่มและจำกัดต่อคนได้ */
async function timedOn(c) { if (!timed) timed = await SS().ready(c); return timed; }
async function ready(c) { if (!on) on = (await c.query(`SELECT to_regclass('market.flash_use') IS NOT NULL AS ok`)).rows[0].ok; return on; }
const TODAY = `(now() AT TIME ZONE 'Asia/Bangkok')::date`;

const COLS = `f.flash_id, f.org_id, f.branch_id, f.product_id, f.price::float8 AS price, f.was_price::float8 AS was_price, f.qty::float8 AS qty, f.min_qty::float8 AS min_qty, f.audience, f.ways, f.note, f.ends_at, f.status, f.told, f.created_at, p.name, p.unit, p.photo_url, p.category_code, p.weight_kg::float8 AS weight_kg, b.name AS branch_name, b.province_code, o.org_name AS seller, market.flash_left(f.flash_id)::float8 AS flash_left, market.available(f.product_id, f.branch_id)::float8 AS available,
  EXISTS (SELECT 1 FROM market.shop_profile z WHERE z.org_id = f.org_id AND z.kind = 'plant') AS plant`;
const FROM = 'market.flash f JOIN market.product p USING (product_id) JOIN market.product_branch pb ON pb.product_id = f.product_id AND pb.branch_id = f.branch_id JOIN market.branch b ON b.branch_id = f.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = f.org_id';
const LIVE = `f.status = 'live' AND f.ends_at > now()`; const begun = (t) => (t ? ' AND f.starts_at <= now()' : '');
/** ช่องที่เพิ่มใน ss1 · ยังไม่รัน = เริ่มทันทีและไม่จำกัดต่อคนเหมือนเดิม */
const EXTRA = (t) => (t ? ', f.starts_at, f.per_buyer::float8 AS per_buyer' : ', f.created_at AS starts_at, NULL::float8 AS per_buyer');
const USED = (type, id) => `(SELECT COALESCE(sum(u.qty), 0) FROM market.flash_use u JOIN market.sale s USING (sale_id) WHERE u.flash_id = f.flash_id AND s.buyer_type = ${type} AND s.buyer_id = ${id} AND s.status NOT IN ('rejected', 'cancelled', 'expired'))::float8`;
const out = ({ org_id: _o, flash_left: left, available, used, ...f }) => ({ ...f, left: Math.max(0, Math.min(left, available, f.per_buyer === null || used === undefined ? Infinity : f.per_buyer - used)), province: TH_PROVINCE_NAME[f.province_code] });
/** หมวดที่ผู้ซื้อรายนี้ค้าขายอยู่ · ร้านเนื้อสัตว์ที่ยังไม่เพิ่มสินค้านับเป็นไก่และหมู */
async function tradeOf(c, buyer) {
  if (!buyer || buyer.type !== 'organization') return []; const r = (await c.query(`SELECT o.org_type, ARRAY(SELECT DISTINCT p.category_code FROM market.product p WHERE p.org_id = o.org_id AND p.status <> 'archived') AS codes FROM identity.organization o JOIN identity.organization_role x ON x.org_id = o.org_id AND x.role_type = 'InputSupplier' AND x.status = 'Verified' WHERE o.org_id = $1 AND o.kyb_status = 'Verified'`, [buyer.id])).rows[0];
  return !r ? [] : r.codes.length || r.org_type !== 'MeatSupplier' ? r.codes : MEAT;
}
/** รายการที่ผู้ซื้อรายนี้เห็น ใกล้หมดเวลาก่อน */
async function forBuyer(c, buyer, { limit = 60, product = null, branch = null } = {}) {
  if (!buyer || !(await ready(c))) return []; const t = await timedOn(c); const home = buyer.type === 'member'; if (home && !t) return []; const codes = await tradeOf(c, buyer);
  const rows = (await c.query(`SELECT ${COLS}${EXTRA(t)}, ${USED('$6', '$1')} AS used FROM ${FROM} WHERE ${LIVE}${begun(t)}${home ? ` AND ${await require('./family').shown(c, buyer)}` : ''} AND f.org_id <> $1 AND (f.audience = 'all' OR p.category_code = ANY($2::text[])) AND cardinality(${M.BLOCK_SQL}) = 0 AND procurement.is_demo_org(f.org_id) = (CASE WHEN $3 THEN procurement.is_demo_org($1) ELSE false END) AND ($4::uuid IS NULL OR (f.product_id = $4 AND f.branch_id = $5)) ORDER BY f.ends_at LIMIT 300`, [buyer.id, codes, buyer.type === 'organization', product, branch, buyer.type])).rows;
  return rows.map(out).filter((f) => f.left >= f.min_qty).slice(0, limit);
}
/** หน้าร้านจาก QR (lib/smartStall.js): รายการที่เปิดให้ผู้ซื้อทุกคนของสาขานี้ รวมที่ตั้งเวลาไว้แล้วยังไม่เริ่ม */
async function forStall(c, branch) {
  if (!(await ready(c)) || !(await timedOn(c))) return [];
  const rows = (await c.query(`SELECT ${COLS}${EXTRA(true)}, f.starts_at > now() AS soon FROM ${FROM} WHERE ${LIVE} AND f.branch_id = $1 AND f.audience = 'all' AND cardinality(${M.BLOCK_SQL}) = 0 ORDER BY f.ends_at`, [branch])).rows;
  return rows.map(out).filter((f) => f.left >= f.min_qty).map(({ flash_id: _i, told: _t, seller: _s, branch_name: _n, photo_url: _u, status: _z, created_at: _a, province_code: _p, province: _v, plant: _k, category_code: _c, ...f }) => f);
}
/** way = pickup | truck | queue ที่ผู้ซื้อเลือก · ร้านไม่ได้เปิดวิธีนั้น = ราคาปกติ */
async function priceWith(c, buyer, l, normal, way) {
  if (!normal) return normal; const [f] = await forBuyer(c, buyer, { product: l.product_id, branch: l.branch_id }); if (!f || f.price >= normal.unit_price || l.qty < f.min_qty || l.qty > f.left || !f.ways.includes(way)) return normal;
  return { ...normal, unit_price: f.price, amount: cents(f.price * l.qty), price_set_id: null, deal_id: null, flash_id: f.flash_id, flash_until: f.ends_at };
}
async function use(c, lines, sales) {
  const t = lines.some((x) => x.flash_id) && await timedOn(c);
  for (const l of lines.filter((x) => x.flash_id).sort((a, b) => (a.flash_id < b.flash_id ? -1 : 1))) {
    /* eslint-disable no-await-in-loop */
    const f = (await c.query(`SELECT ${LIVE}${begun(t)} AS live, ${t ? 'f.per_buyer' : 'NULL'}::float8 AS cap FROM market.flash f WHERE flash_id = $1 FOR UPDATE`, [l.flash_id])).rows[0]; const sale = sales.find((s) => s.branch_id === l.branch_id); const left = f ? Number((await c.query('SELECT market.flash_left($1) AS n', [l.flash_id])).rows[0].n) : 0; if (!f || !f.live || left < l.qty) fail(409, 'flash_gone', { name: l.name, unit: l.unit, left: f && f.live ? Math.max(left, 0) : 0 });
    if (f.cap !== null) { const had = (await c.query(`SELECT ${USED('$2', '$3')} AS n FROM market.flash f WHERE f.flash_id = $1`, [l.flash_id, sale.buyer_type, sale.buyer_id])).rows[0].n; if (had + l.qty > f.cap) fail(409, 'flash_cap', { name: l.name, unit: l.unit, cap: f.cap, left: Math.max(0, f.cap - had) }); }
    await c.query('INSERT INTO market.flash_use (flash_id, sale_id, qty) VALUES ($1, $2, $3)', [l.flash_id, sale.sale_id, l.qty]);
    /* eslint-enable no-await-in-loop */
  }
}

const usedIn = async (c, sale) => (await ready(c)) && (await c.query('SELECT 1 FROM market.flash_use WHERE sale_id = $1 LIMIT 1', [sale])).rowCount > 0;

// ------------------------------------------------------------------ ฝั่งร้าน
async function forSeller(c, me, x, { brief = false } = {}) {
  if (!(await ready(c))) return { ready: false, live: [], past: [], products: [] }; const t = await timedOn(c); const a = [me, x.branches]; const MINE = 'f.org_id = $1 AND ($2::uuid[] IS NULL OR f.branch_id = ANY($2::uuid[]))';
  const sold = `(SELECT COALESCE(sum(u.qty), 0)::float8 FROM market.flash_use u JOIN market.sale s USING (sale_id) WHERE u.flash_id = f.flash_id AND s.status NOT IN ('rejected', 'cancelled', 'expired')) AS sold, (SELECT count(*)::int FROM market.flash_use u JOIN market.sale s USING (sale_id) WHERE u.flash_id = f.flash_id AND s.status NOT IN ('rejected', 'cancelled', 'expired')) AS orders`;
  const live = (await c.query(`SELECT ${COLS}${EXTRA(t)}, ${sold}, ${M.BLOCK_SQL} AS why FROM ${FROM} WHERE ${MINE} AND ${LIVE} ORDER BY f.ends_at`, a)).rows; if (brief) return { live: live.map(out) }; const past = (await c.query(`SELECT ${COLS}${EXTRA(t)}, ${sold} FROM ${FROM} WHERE ${MINE} AND NOT (${LIVE}) AND f.created_at > now() - interval '30 days' ORDER BY f.created_at DESC LIMIT 30`, a)).rows;
  const products = (await c.query(`SELECT p.product_id, p.name, p.unit, p.category_code, k.name_th AS category_name, b.branch_id, b.name AS branch_name, pb.min_qty::float8 AS min_qty, ${t ? 'pb.floor_price' : 'NULL'}::float8 AS floor_price, market.available(p.product_id, b.branch_id)::float8 AS available FROM market.product p JOIN market.product_branch pb USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code WHERE p.org_id = $1 AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) AND p.fuel_type IS NULL AND cardinality(${M.BLOCK_SQL}) = 0 ORDER BY p.name, b.name LIMIT 300`, a)).rows;
  for (const p of products) { const n = await M.priceFor(c, { productId: p.product_id, branchId: p.branch_id, qty: p.min_qty }); p.price = n ? n.unit_price : null; } // eslint-disable-line no-await-in-loop
  return { ready: true, timed: t, live: live.map(out), past: past.map(out), products: products.filter((p) => p.price !== null) };
}
async function open(c, me, x, b, branch, actor) {
  if (!(await ready(c))) fail(503, 'flash_not_ready'); const pid = str(b.product_id); const p = isUuid(pid) ? (await c.query(`SELECT p.product_id, p.name, p.unit, p.category_code, p.fuel_type, pb.min_qty::float8 AS min_qty, ${M.BLOCK_SQL} AS why, market.available(p.product_id, b.branch_id)::float8 AS available FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = p.org_id WHERE p.product_id = $1 AND b.branch_id = $2 AND p.org_id = $3 FOR UPDATE OF p`, [pid, branch.branch_id, me])).rows[0] : null;
  if (!p || p.fuel_type) fail(404, 'product_not_found'); if (p.why.length) fail(409, 'not_sellable', { why: p.why }); const qty = num(b.qty, 'qty', { above: true }); const min = num(str(b.min_qty) || p.min_qty, 'min_qty', { above: true }); if (qty > p.available) fail(409, 'not_enough', { available: p.available, unit: p.unit }); if (min > qty || min < p.min_qty) bad('min_qty', { least: p.min_qty });
  const now = await M.priceFor(c, { productId: pid, branchId: branch.branch_id, qty: min }); const price = num(b.price, 'price', { above: true, dp: 2, max: 1e9 }); if (!now || price >= now.unit_price) fail(409, 'flash_price', { price: now && now.unit_price }); const hours = num(b.hours, 'hours', { above: true, max: HOURS, dp: 2 }); const audience = str(b.audience) || 'trade'; if (!['trade', 'all'].includes(audience)) bad('audience'); const ways = b.ways === undefined ? ['pickup', 'truck'] : Array.isArray(b.ways) ? WAYS.filter((w) => b.ways.includes(w)) : []; if (!ways.length) bad('ways'); if (ways.includes('queue') && !(await require('./queueShip').ruleOf(c, branch.branch_id)).active) fail(409, 'queue_off'); // eslint-disable-line global-require
  // ตั้งเวลาเริ่ม จำกัดต่อคน และราคาต่ำสุด (ss1) · ใช้เวลาของเซิร์ฟเวอร์ เริ่มรวมวินาทีแรก สิ้นสุดก่อนวินาทีจบ
  const t = await timedOn(c); const has = (k) => b[k] !== undefined && b[k] !== null && str(b[k]) !== ''; if (!t && (has('starts_at') || has('per_buyer') || has('floor_price'))) fail(503, 'stall_not_ready'); let from = null; if (has('starts_at')) { from = new Date(str(b.starts_at)); if (Number.isNaN(from.getTime()) || from - Date.now() > AHEAD * 864e5) bad('starts_at'); if (from <= new Date()) from = null; }
  const cap = has('per_buyer') ? num(b.per_buyer, 'per_buyer', { above: true }) : null; if (cap !== null && cap < min) bad('per_buyer', { least: min }); if (t && b.floor_price !== undefined) await c.query('UPDATE market.product_branch SET floor_price = $3 WHERE product_id = $1 AND branch_id = $2', [pid, branch.branch_id, has('floor_price') ? num(b.floor_price, 'floor_price', { above: true, dp: 2, max: 1e9 }) : null]);
  if (t) { const floor = (await c.query('SELECT floor_price::float8 AS n FROM market.product_branch WHERE product_id = $1 AND branch_id = $2', [pid, branch.branch_id])).rows[0].n; if (floor !== null && price < floor) fail(409, 'flash_floor', { floor }); }
  await c.query(`UPDATE market.flash SET status = 'closed', closed_at = now(), closed_by = 'system' WHERE product_id = $1 AND branch_id = $2 AND status = 'live' AND ends_at <= now()`, [pid, branch.branch_id]); if ((await c.query(`SELECT 1 FROM market.flash WHERE product_id = $1 AND branch_id = $2 AND status = 'live'`, [pid, branch.branch_id])).rowCount) fail(409, 'flash_live', { name: p.name });
  const stop = await require('./stallOrder').stopOf(c, pid, branch.branch_id); if (stop && +(from || new Date()) + hours * 3600e3 > +stop) fail(409, 'flash_after_stop', { until: stop }); // eslint-disable-line global-require
  const f = (await c.query(`INSERT INTO market.flash (org_id, branch_id, product_id, price, was_price, qty, min_qty, audience, note, ends_at, created_by, ways${t ? ', starts_at, per_buyer' : ''}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${t ? 'COALESCE($13::timestamptz, now())' : 'now()'} + $10 * interval '1 hour', $11, $12${t ? ', COALESCE($13::timestamptz, now()), $14' : ''}) RETURNING flash_id, ends_at`, [me, branch.branch_id, pid, price, now.unit_price, qty, min, audience, text(b.note, 'note', 0, 200), hours, actor, ways, ...(t ? [from, cap] : [])])).rows[0];
  const told = await tell(c, me, x, f, { ...p, product_id: pid, price, qty, from, was: now.unit_price, province: branch.province_code, branch_id: branch.branch_id }); if (t && audience === 'all') await SS().tellFlash(c, me, branch, { flash_id: f.flash_id, product_id: pid, name: p.name, unit: p.unit, price, was: now.unit_price, from, until: f.ends_at }); if (told) await c.query('UPDATE market.flash SET told = $2 WHERE flash_id = $1', [f.flash_id, told]);
  await M.log(c, { org: me, branch: branch.branch_id, subject: 'product', id: pid, action: 'flash_open', detail: { name: p.name, price, qty }, actor }); return f.flash_id;
}
/** บอกร้านที่ขายหมวดเดียวกัน: เคยซื้อจากร้านนี้ก่อน แล้วจังหวัดเดียวกัน */
async function tell(c, me, x, f, p) {
  if ((await c.query(`SELECT count(*)::int AS n FROM market.flash WHERE org_id = $1 AND told > 0 AND (created_at AT TIME ZONE 'Asia/Bangkok')::date = ${TODAY}`, [me])).rows[0].n >= TELL.shop) return 0;
  const to = (await c.query(`SELECT o.org_id FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'InputSupplier' AND r.status = 'Verified'
     WHERE o.kyb_status = 'Verified' AND o.org_id <> $1 AND procurement.is_demo_org(o.org_id) = procurement.is_demo_org($1) AND EXISTS (SELECT 1 FROM market.product p WHERE p.org_id = o.org_id AND p.category_code = $2 AND p.status IN ('active', 'paused')) AND NOT EXISTS (SELECT 1 FROM market.shop_profile z WHERE z.org_id = o.org_id AND z.kind = 'plant')
       AND (SELECT count(*) FROM logistics.work_notice n WHERE n.org_id = o.org_id AND n.work_kind = 'market_flash' AND (n.created_at AT TIME ZONE 'Asia/Bangkok')::date = ${TODAY}) < ${TELL.stall}
     ORDER BY EXISTS (SELECT 1 FROM market.sale s WHERE s.seller_org_id = $1 AND s.buyer_type = 'organization' AND s.buyer_id = o.org_id) DESC, EXISTS (SELECT 1 FROM market.branch b WHERE b.org_id = o.org_id AND b.province_code = $3 AND b.status = 'active') DESC, o.org_id LIMIT ${TELL.each}`, [me, p.category_code, p.province])).rows;
  const may = new Set((await require('./store').onlyAllowed(c, me, to.map((o) => ({ type: 'organization', id: o.org_id })), p.product_id)).map((o) => o.id)); // eslint-disable-line global-require
  for (const o of to.filter((z) => may.has(z.org_id))) await WN.add(c, { org: o.org_id }, { kind: 'market_flash', id: f.flash_id }, `⚡ ขายด่วน ${p.name}`.slice(0, 120), `${x.orgName} ${p.unit}ละ ${baht(p.price)} บาท จาก ${baht(p.was)} มี ${baht(p.qty)} ${p.unit}${p.from ? ` เริ่ม${SS().clock(p.from)}` : ''}`, `/market.html?as=inputsupplier&from=store#p=${p.product_id}/${p.branch_id}`); // eslint-disable-line no-await-in-loop
  return may.size;
}
async function close(c, me, x, id, actor) {
  const f = isUuid(str(id)) && await ready(c) ? (await c.query('SELECT f.*, p.name FROM market.flash f JOIN market.product p USING (product_id) WHERE f.flash_id = $1 AND f.org_id = $2 FOR UPDATE OF f', [id, me])).rows[0] : null; if (!f) fail(404, 'flash_not_found'); if (f.status === 'closed') return;
  await c.query(`UPDATE market.flash SET status = 'closed', closed_at = now(), closed_by = $2 WHERE flash_id = $1`, [id, actor]); await M.log(c, { org: me, branch: f.branch_id, subject: 'product', id: f.product_id, action: 'flash_close', detail: { name: f.name }, actor });
}
module.exports = { ready, forBuyer, forStall, priceWith, use, usedIn, forSeller, open, close, HOURS };
