/**
 * แผงค้าอัจฉริยะ รอบ 4: ลูกค้าประจำ (Smart Stall SDS v1.0 ระยะ 3 · db/grant_market_smart_stall_ss4.sql)
 *   คูปอง         ร้านตั้งและออกส่วนลดเอง · หนึ่งใบต่อคำสั่งซื้อ · คิดจากค่าสินค้าที่ไม่ได้อยู่ในราคาโปรอื่น (F03 ไม่ลดซ้ำ) · ใบที่ลูกค้ามีสิทธิ์ ระบบเลือกใบที่ลดมากสุดให้ เปลี่ยนหรือเอาออกได้
 *                จำนวนครั้งนับเมื่อสั่งจริงโดยล็อกแถว · คำสั่งซื้อที่ยกเลิกคืนสิทธิ์ให้เอง
 *   ส่งฟรี        ร้านส่งเองและซื้อครบ = ร้านออกค่าส่งให้ไม่เกินที่ตั้ง · ร้านแจ้งค่าส่งทีหลังก็หักให้
 *   ลดตามเวลา     ตารางที่ร้านอนุมัติเอง ราคาเปลี่ยนตามเวลาไทย เริ่มใหม่ทุกวัน หยุดได้ทุกเมื่อ ไม่ต่ำกว่าราคาต่ำสุดที่ร้านตั้ง
 *   ยอดเงิน       market.v_sale_money หักส่วนลดให้ · ของขาดหรือคืน ส่วนลดคูปองลดตามสัดส่วน · ค่าธรรมเนียมคิดจากค่าสินค้าหลังหักคูปอง
 * สวิตช์ market.setting.promo_open เริ่มที่ปิด · ปิดแล้วคำสั่งซื้อเดิมยังได้ส่วนลดตามที่ตกลง · ยังไม่รัน SQL = ทุกอย่างเหมือนเดิม
 */
const M = require('./marketCore');
const { TH_PROVINCE_NAME } = require('./thProvinces');
const SS = () => require('./smartStall'); // eslint-disable-line global-require

const { fail, bad, str, text, num, isUuid } = M; const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100; const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const bkk = () => new Date(Date.now() + 7 * 3600e3).toISOString(); const today = () => bkk().slice(0, 10); const clock = () => bkk().slice(11, 16);
let on = false;
async function ready(c) { if (!on) on = (await c.query(`SELECT to_regclass('market.markdown') IS NOT NULL AS ok`)).rows[0].ok; return on; }
const isOpen = async (c) => (await ready(c)) && (await c.query('SELECT promo_open AS ok FROM market.setting WHERE id = 1')).rows[0].ok;
const DEAD = `('rejected', 'cancelled', 'expired')`;
const USES = (extra = '') => `(SELECT count(*) FROM market.sale_promo z JOIN market.sale s USING (sale_id) WHERE z.coupon_id = k.coupon_id AND s.status NOT IN ${DEAD}${extra})::int`;
const COUPON = `k.coupon_id, k.org_id, k.branch_id, k.code, k.name, k.kind, k.value::float8 AS value, k.max_off::float8 AS max_off, k.min_goods::float8 AS min_goods, k.audience, k.quota, k.per_buyer, k.starts_at, k.ends_at, k.status`;

// ------------------------------------------------------------------ คูปอง
const offOf = (k, base) => (base < k.min_goods || base <= 0 ? 0 : cents(k.kind === 'percent' ? Math.min((base * k.value) / 100, k.max_off) : Math.min(k.value, base)));
/** คูปองของสาขานี้ที่ผู้ซื้อใช้ได้ · code = ใส่รหัสเอง ไม่ใส่ = เฉพาะใบที่แสดงให้ผู้ซื้อรายนี้เห็น */
async function usable(c, buyer, branch, code = null) {
  if (!(await isOpen(c))) return []; const me = [buyer.type, buyer.id];
  return (await c.query(`SELECT ${COUPON} FROM market.coupon k JOIN market.branch b ON b.branch_id = $1 AND b.org_id = k.org_id WHERE k.status = 'live' AND k.starts_at <= now() AND k.ends_at > now() AND (k.branch_id IS NULL OR k.branch_id = $1) AND NOT ($2 = 'organization' AND k.org_id = $3) AND CASE WHEN $4::text IS NULL THEN k.audience <> 'code' ELSE k.code = $4 END
      AND (k.audience IN ('all', 'code') OR (k.audience = 'follow' AND EXISTS (SELECT 1 FROM market.stall_follow f JOIN market.branch y ON y.branch_id = f.branch_id WHERE y.org_id = k.org_id AND (k.branch_id IS NULL OR f.branch_id = k.branch_id) AND f.follower_type = $2 AND f.follower_id = $3)) OR (k.audience = 'past' AND EXISTS (SELECT 1 FROM market.sale q WHERE q.seller_org_id = k.org_id AND q.buyer_type = $2 AND q.buyer_id = $3 AND q.status = 'completed')))
      AND ${USES()} < k.quota AND ${USES(' AND s.buyer_type = $2 AND s.buyer_id = $3')} < k.per_buyer ORDER BY k.min_goods, k.created_at LIMIT 20`, [branch, ...me, code])).rows;
}
const show = (k, base) => ({ code: k.code, name: k.name, kind: k.kind, value: k.value, max_off: k.max_off, min_goods: k.min_goods, ends_at: k.ends_at, ...(base === undefined ? {} : { off: offOf(k, base) }) });
/** ค่าสินค้าที่คูปองลดได้: ไม่รวมบรรทัดราคาขายด่วน ราคาลดตามเวลา และราคาที่ต่อรองแล้ว */
const baseOf = (rows) => cents(rows.filter((r) => !r.flash_id && !r.markdown_id && !r.deal_id).reduce((n, r) => n + Number(r.amount), 0)); const goodsOf = (rows) => cents(rows.reduce((n, r) => n + Number(r.amount), 0));
const linesOf = async (c, quote, branch) => (await c.query('SELECT amount, flash_id, markdown_id, deal_id FROM market.quote_line WHERE quote_id = $1 AND branch_id = $2', [quote, branch])).rows;

// ------------------------------------------------------------------ ส่งฟรี
const freeRow = async (c, branch) => ((await isOpen(c)) ? (await c.query('SELECT min_goods::float8 AS min_goods, max_ship::float8 AS max_ship, provinces, active FROM market.free_ship WHERE branch_id = $1 AND active', [branch])).rows[0] : null) || null;
const freeFits = (f, province) => Boolean(f) && (!f.provinces.length || f.provinces.includes(province));

// ------------------------------------------------------------------ ใบเสนอราคา
/** ตอนสร้างใบ: เลือกคูปองที่ลดมากสุดให้ และตรวจส่งฟรีของแต่ละร้าน */
async function forQuote(c, buyer, id) {
  if (!(await isOpen(c))) return; const q = (await c.query('SELECT * FROM market.quote WHERE quote_id = $1', [id])).rows[0]; if (q.tail_id) return; const promo = {}; const brs = (await c.query('SELECT DISTINCT branch_id FROM market.quote_line WHERE quote_id = $1', [q.quote_id])).rows.map((r) => r.branch_id);
  for (const br of brs) {
    /* eslint-disable no-await-in-loop */
    const rows = await linesOf(c, q.quote_id, br); const base = baseOf(rows); const best = (await usable(c, buyer, br)).map((k) => ({ k, off: offOf(k, base) })).filter((x) => x.off > 0).sort((a, b) => b.off - a.off)[0]; const f = q.modes[br] === 'seller_delivers' && !(q.ship && q.ship[br] && q.ship[br].via === 'queue') ? await freeRow(c, br) : null; const x = {};
    if (best) x.coupon = { coupon_id: best.k.coupon_id, code: best.k.code, name: best.k.name, off: best.off }; if (f && q.deliver_to && freeFits(f, q.deliver_to.province_code) && goodsOf(rows) >= f.min_goods) x.ship = { cap: f.max_ship, min: f.min_goods }; if (x.coupon || x.ship) promo[br] = x;
    /* eslint-enable no-await-in-loop */
  }
  await c.query('UPDATE market.quote SET promo = $2 WHERE quote_id = $1', [q.quote_id, JSON.stringify(promo)]);
}
/** ผู้ซื้อใส่รหัส เปลี่ยน หรือเอาคูปองออก { branch_id, code: '' = ไม่ใช้ } */
async function setCoupon(c, buyer, id, b) {
  const q = isUuid(id) ? (await c.query('SELECT * FROM market.quote WHERE quote_id = $1 AND buyer_type = $2 AND buyer_id = $3 FOR UPDATE', [id, buyer.type, buyer.id])).rows[0] : null; if (!q) fail(404, 'quote_not_found'); if (q.used_at) fail(409, 'quote_used'); if (q.expires_at <= new Date()) fail(409, 'quote_expired'); if (!(await isOpen(c)) || q.tail_id) fail(409, 'promo_closed');
  const br = str(b.branch_id); const rows = isUuid(br) ? await linesOf(c, id, br) : []; if (!rows.length) bad('branch_id'); const promo = { ...(q.promo || {}) }; const x = { ...(promo[br] || {}) }; const code = str(b.code).toUpperCase().replace(/\s/g, ''); delete x.coupon;
  if (code) { const k = (await usable(c, buyer, br, code))[0]; if (!k) fail(404, 'coupon_not_found'); const base = baseOf(rows); const off = offOf(k, base); if (!off) fail(409, 'coupon_min', { min_goods: k.min_goods, base, special: base < goodsOf(rows) }); x.coupon = { coupon_id: k.coupon_id, code: k.code, name: k.name, off }; }
  promo[br] = x; await c.query('UPDATE market.quote SET promo = $2 WHERE quote_id = $1', [id, JSON.stringify(promo)]);
}
/** เติมส่วนลดลงกลุ่มร้านของใบเสนอราคา → ส่วนลดรวม */
async function onQuote(c, buyer, q, groups) {
  if (q.tail_id || !(await isOpen(c)) || !q.promo) return 0; let sum = 0;
  for (const g of groups) {
    /* eslint-disable no-await-in-loop, no-param-reassign */
    const x = q.promo[g.branch_id] || {}; const base = baseOf(await linesOf(c, q.quote_id, g.branch_id)); const list = (await usable(c, buyer, g.branch_id)).map((k) => show(k, base)); const known = g.ship ? g.ship.total : null; const ship = x.ship ? { ...x.ship, off: known === null || known === undefined ? null : Math.min(known, x.ship.cap) } : null; const off = cents((x.coupon ? x.coupon.off : 0) + (ship && ship.off ? ship.off : 0));
    g.promo = { coupon: x.coupon ? { code: x.coupon.code, name: x.coupon.name, off: x.coupon.off } : null, ship, coupons: list, off, special: base < g.goods }; sum = cents(sum + off);
    /* eslint-enable no-await-in-loop, no-param-reassign */
  }
  return sum;
}
/** ส่วนลดที่รู้แน่แล้วของใบเสนอราคา · br = เฉพาะร้านนี้ */
const offOfQuote = (q, only = null) => cents(Object.entries(q.promo || {}).filter(([br]) => !only || br === only).reduce((n, [br, x]) => n + (x.coupon ? x.coupon.off : 0) + (x.ship ? Math.min(x.ship.cap, Number(((q.ship || {})[br] || {}).total || 0)) : 0), 0));
/** สั่งซื้อจริง: ล็อกคูปองแล้วนับสิทธิ์อีกครั้ง · หมดไปก่อน = ไม่สั่งในราคาอื่นให้เอง */
async function placed(c, q, s, lines) {
  const x = q.promo && q.promo[s.branch_id]; if (!x || !(await ready(c))) return; const goods = goodsOf(lines.filter((l) => l.branch_id === s.branch_id));
  if (x.coupon) {
    const k = (await c.query(`SELECT ${COUPON} FROM market.coupon k WHERE k.coupon_id = $1 FOR UPDATE`, [x.coupon.coupon_id])).rows[0]; const n = (await c.query(`SELECT ${USES()} AS n, ${USES(' AND s.buyer_type = $2 AND s.buyer_id = $3')} AS mine FROM market.coupon k WHERE k.coupon_id = $1`, [k.coupon_id, s.buyer_type, s.buyer_id])).rows[0]; if (k.status !== 'live' || k.ends_at <= new Date() || n.n >= k.quota || n.mine >= k.per_buyer || !(await isOpen(c))) fail(409, 'coupon_gone', { code: k.code, branch_id: s.branch_id });
    await c.query(`INSERT INTO market.sale_promo (sale_id, kind, coupon_id, label, amount, base_goods) VALUES ($1, 'coupon', $2, $3, $4, $5)`, [s.sale_id, k.coupon_id, `คูปอง ${k.code}`, x.coupon.off, goods]);
  }
  if (x.ship) await c.query(`INSERT INTO market.sale_promo (sale_id, kind, label, amount, base_goods) VALUES ($1, 'ship', 'ร้านออกค่าส่งให้', $2, $3)`, [s.sale_id, x.ship.cap, goods]);
}
/** ค่าส่งที่ผู้ซื้อต้องจ่ายจริงหลังร้านออกให้ */
async function shipNet(c, s, fee) { if (!fee || !(await ready(c))) return fee; const p = (await c.query(`SELECT amount::float8 AS cap FROM market.sale_promo WHERE sale_id = $1 AND kind = 'ship'`, [s.sale_id])).rows[0]; return p ? cents(Math.max(0, fee - p.cap)) : fee; }
const NOW = `SELECT z.kind, z.label, z.amount::float8 AS amount, z.base_goods::float8 AS base_goods, CASE WHEN z.kind = 'coupon' THEN LEAST(z.amount, round(z.amount * m.goods / z.base_goods, 2)) ELSE LEAST(z.amount, (SELECT COALESCE(sum(x.amount), 0) FROM market.sale_charge x WHERE x.sale_id = z.sale_id AND x.kind = 'shipping' AND NOT x.waived)) END::float8 AS off, m.goods::float8 AS goods FROM market.sale_promo z JOIN market.v_sale_money m USING (sale_id) WHERE z.sale_id = $1 ORDER BY z.kind`;
const ofSale = async (c, s) => ((await ready(c)) ? (await c.query(NOW, [s.sale_id])).rows.map((p) => ({ kind: p.kind, label: p.label, off: p.off, cap: p.kind === 'ship' ? p.amount : undefined })) : []);
/** ส่วนลดคูปองที่จะเปลี่ยนไปถ้าค่าสินค้าเป็น goods (ใช้แสดงยอดก่อนยืนยันน้ำหนักจริง) */
async function couponShift(c, s, goods) { if (!(await ready(c))) return 0; const p = (await c.query(NOW, [s.sale_id])).rows.find((x) => x.kind === 'coupon'); return p ? cents(Math.min(p.amount, (p.amount * goods) / p.base_goods) - p.off) : 0; }
/** สัดส่วนค่าสินค้าหลังหักคูปอง ใช้คิดค่าธรรมเนียม */
async function netRate(c, s) { if (!(await ready(c))) return 1; const p = (await c.query(NOW, [s.sale_id])).rows.find((x) => x.kind === 'coupon'); return p && p.goods > 0 ? 1 - p.off / p.goods : 1; }

// ------------------------------------------------------------------ ลดราคาตามเวลา
const DOWN = `d.markdown_id, d.product_id, d.branch_id, d.steps, d.was_price::float8 AS was_price, to_char(d.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(d.ends_on, 'YYYY-MM-DD') AS ends_on, d.show_next, d.status`;
const LIVE = `d.status = 'live' AND (now() AT TIME ZONE 'Asia/Bangkok')::date BETWEEN d.starts_on AND d.ends_on`;
function stepNow(d, hm = clock()) { const past = d.steps.filter((s) => s.at <= hm); const next = d.steps.find((s) => s.at > hm) || null; return { price: past.length ? Number(past[past.length - 1].price) : null, since: past.length ? past[past.length - 1].at : null, next }; }
/** ราคาตอนนี้ของหลายสินค้า · pairs = [{ product_id, branch_id }] → Map 'สินค้า|สาขา' */
async function downs(c, pairs) {
  if (!pairs.length || !(await isOpen(c))) return new Map(); const rows = (await c.query(`SELECT ${DOWN} FROM market.markdown d WHERE ${LIVE} AND (d.product_id, d.branch_id) IN (SELECT * FROM unnest($1::uuid[], $2::uuid[]))`, [pairs.map((p) => p.product_id), pairs.map((p) => p.branch_id)])).rows; const out = new Map();
  for (const d of rows) { const n = stepNow(d); if (n.price !== null || (d.show_next && n.next)) out.set(`${d.product_id}|${d.branch_id}`, { markdown_id: d.markdown_id, price: n.price, was_price: d.was_price, next: d.show_next ? n.next : null }); } return out;
}
const view = (d, normal) => (d ? { price: d.price !== null && (normal === null || d.price < normal) ? d.price : null, next: d.next && (normal === null || Number(d.next.price) < normal) ? { at: d.next.at, price: Number(d.next.price) } : null } : null);
const clean = (v) => (v && (v.price !== null || v.next) ? v : null);
async function downWith(c, l, normal) { if (!normal) return normal; const d = (await downs(c, [l])).get(`${l.product_id}|${l.branch_id}`); return d && d.price !== null && d.price < normal.unit_price ? { ...normal, unit_price: d.price, amount: cents(d.price * l.qty), price_set_id: null, deal_id: null, flash_id: null, flash_until: null, markdown_id: d.markdown_id } : normal; }

// ------------------------------------------------------------------ ผู้ซื้อ: สิ่งที่ร้านให้ และซื้อซ้ำ
/** { branch_ids } → ส่งฟรีและคูปองของแต่ละสาขา สำหรับหน้าตะกร้า */
async function forCart(c, buyer, b) {
  const ids = [...new Set((Array.isArray(b.branch_ids) ? b.branch_ids : []).map(str))].filter(isUuid).slice(0, 20); const out = {}; if (!(await isOpen(c))) return { open: false, shops: out }; const prov = Object.keys(TH_PROVINCE_NAME).find((k) => TH_PROVINCE_NAME[k] === str(b.province)) || null;
  for (const id of ids) { const f = await freeRow(c, id); const free = f && (!prov || freeFits(f, prov)) ? { min: f.min_goods, cap: f.max_ship, provinces: f.provinces.map((p) => TH_PROVINCE_NAME[p]) } : null; const coupons = (await usable(c, buyer, id)).map((k) => show(k)); if (free || coupons.length) out[id] = { free, coupons }; } return { open: true, shops: out }; // eslint-disable-line no-await-in-loop
}
/** หน้าร้าน QR: เฉพาะคูปองที่ทุกคนเห็น */
async function forStall(c, branch) {
  if (!(await isOpen(c))) return null; const f = await freeRow(c, branch); const ks = (await c.query(`SELECT ${COUPON} FROM market.coupon k JOIN market.branch b ON b.branch_id = $1 AND b.org_id = k.org_id WHERE k.status = 'live' AND k.audience = 'all' AND k.starts_at <= now() AND k.ends_at > now() AND (k.branch_id IS NULL OR k.branch_id = $1) AND ${USES()} < k.quota ORDER BY k.min_goods LIMIT 5`, [branch])).rows;
  return f || ks.length ? { free: f ? { min: f.min_goods, cap: f.max_ship, provinces: f.provinces.map((p) => TH_PROVINCE_NAME[p]) } : null, coupons: ks.map((k) => show(k)) } : null;
}
/** ของที่ผู้ซื้อรายนี้ซื้อบ่อยใน 120 วัน · คิดจากคำสั่งซื้อของตัวเองเท่านั้น */
const often = async (c, buyer) => (await c.query(`SELECT l.product_id, s.branch_id, count(DISTINCT s.sale_id)::int AS times, max(s.created_at) AS last_at, (array_agg(l.qty ORDER BY s.created_at DESC))[1]::float8 AS last_qty, (array_agg(l.unit_price ORDER BY s.created_at DESC))[1]::float8 AS last_price FROM market.sale s JOIN market.sale_line l USING (sale_id) WHERE s.buyer_type = $1 AND s.buyer_id = $2 AND s.status IN ('confirmed', 'completed') AND s.created_at > now() - interval '120 days' AND s.tail_id IS NULL AND s.rfq_id IS NULL AND l.fuel_type IS NULL AND l.qty > l.dropped_qty GROUP BY 1, 2 ORDER BY 3 DESC, 4 DESC LIMIT 24`, [buyer.type, buyer.id])).rows;

/** แผงที่มีนาทีทอง ราคาลดตามเวลา คูปองที่ทุกคนใช้ได้ หรือส่งฟรีอยู่ตอนนี้ (lib/stallMap.js) */
async function stallsWithDeals(c, ids) {
  const out = new Set(); const add = (r) => r.rows.forEach((x) => out.add(x.id)); if ((await c.query(`SELECT to_regclass('market.flash_use') IS NOT NULL AS ok`)).rows[0].ok) add(await c.query(`SELECT DISTINCT f.branch_id AS id FROM market.flash f WHERE f.branch_id = ANY($1::uuid[]) AND f.status = 'live' AND f.audience = 'all' AND f.ends_at > now() AND COALESCE((to_jsonb(f)->>'starts_at')::timestamptz, now()) <= now() AND market.flash_left(f.flash_id) > 0`, [ids]));
  if (!(await isOpen(c))) return out; add(await c.query('SELECT branch_id AS id FROM market.free_ship WHERE active AND branch_id = ANY($1::uuid[])', [ids])); add(await c.query(`SELECT b.branch_id AS id FROM market.branch b JOIN market.coupon k ON k.org_id = b.org_id WHERE b.branch_id = ANY($1::uuid[]) AND (k.branch_id IS NULL OR k.branch_id = b.branch_id) AND k.status = 'live' AND k.audience = 'all' AND k.starts_at <= now() AND k.ends_at > now() AND ${USES()} < k.quota`, [ids]));
  for (const d of (await c.query(`SELECT ${DOWN} FROM market.markdown d WHERE ${LIVE} AND d.branch_id = ANY($1::uuid[])`, [ids])).rows) if (stepNow(d).price !== null) out.add(d.branch_id); return out;
}

// ------------------------------------------------------------------ ร้านตั้งเอง
async function board(c, me, x) {
  if (!(await ready(c))) return { ready: false, open: false }; const a = [me, x.branches]; const branches = (await c.query(`SELECT b.branch_id, b.name, b.province_code, b.service_provinces, f.min_goods::float8 AS min_goods, f.max_ship::float8 AS max_ship, f.provinces, f.active FROM market.branch b LEFT JOIN market.free_ship f USING (branch_id) WHERE b.org_id = $1 AND b.kind = 'shop' AND b.status <> 'closed' AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) ORDER BY b.branch_code`, a)).rows;
  const coupons = (await c.query(`SELECT ${COUPON}, (to_jsonb(k)->>'told')::int AS told, (SELECT name FROM market.branch y WHERE y.branch_id = k.branch_id) AS branch_name, ${USES()} AS used, (SELECT COALESCE(sum(LEAST(z.amount, round(z.amount * m.goods / z.base_goods, 2))), 0) FROM market.sale_promo z JOIN market.sale s USING (sale_id) JOIN market.v_sale_money m USING (sale_id) WHERE z.coupon_id = k.coupon_id AND s.status NOT IN ${DEAD})::float8 AS spent, (SELECT COALESCE(sum(m.goods), 0) FROM market.sale_promo z JOIN market.sale s USING (sale_id) JOIN market.v_sale_money m USING (sale_id) WHERE z.coupon_id = k.coupon_id AND s.status NOT IN ${DEAD})::float8 AS goods FROM market.coupon k WHERE k.org_id = $1 AND ($2::uuid[] IS NULL OR k.branch_id IS NULL OR k.branch_id = ANY($2::uuid[])) AND (k.status = 'live' OR k.created_at > now() - interval '90 days') ORDER BY (k.status = 'live' AND k.ends_at > now()) DESC, k.created_at DESC LIMIT 60`, a)).rows;
  const downsNow = (await c.query(`SELECT ${DOWN}, p.name, p.unit, b.name AS branch_name, (SELECT COALESCE(sum(l.qty), 0) FROM market.quote_line q JOIN market.quote t USING (quote_id) JOIN market.sale s ON s.quote_id = t.quote_id AND s.branch_id = q.branch_id JOIN market.sale_line l ON l.sale_id = s.sale_id AND l.product_id = q.product_id WHERE q.markdown_id = d.markdown_id AND s.status NOT IN ${DEAD})::float8 AS sold FROM market.markdown d JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = d.branch_id WHERE d.org_id = $1 AND ($2::uuid[] IS NULL OR d.branch_id = ANY($2::uuid[])) AND (d.status = 'live' OR d.created_at > now() - interval '30 days') ORDER BY (d.status = 'live' AND d.ends_on >= (now() AT TIME ZONE 'Asia/Bangkok')::date) DESC, d.created_at DESC LIMIT 60`, a)).rows.map((d) => ({ ...d, over: d.ends_on < today(), now: d.status === 'live' && d.starts_on <= today() && d.ends_on >= today() ? stepNow(d) : null }));
  const products = (await c.query(`SELECT p.product_id, p.name, p.unit, b.branch_id, b.name AS branch_name, pb.min_qty::float8 AS min_qty, pb.floor_price::float8 AS floor_price FROM market.product p JOIN market.product_branch pb USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = p.org_id WHERE p.org_id = $1 AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) AND p.fuel_type IS NULL AND (SELECT count(*) FROM unnest(${M.BLOCK_SQL}) w WHERE w <> 'out_of_stock') = 0 ORDER BY p.name, b.name LIMIT 300`, a)).rows; for (const p of products) { const n = await M.priceFor(c, { productId: p.product_id, branchId: p.branch_id, qty: p.min_qty }); p.price = n ? n.unit_price : null; } // eslint-disable-line no-await-in-loop
  return { ready: true, open: await isOpen(c), listeners: await SS().listeners(c, me), today: today(), branches: branches.map((b) => ({ ...b, serves: [...new Set([b.province_code, ...b.service_provinces])].map((p) => [p, TH_PROVINCE_NAME[p]]), service_provinces: undefined })), coupons: coupons.map(({ org_id: _o, ...k }) => ({ ...k, over: k.ends_at <= new Date() })), downs: downsNow, products: products.filter((p) => p.price !== null) };
}
const need = async (c) => { if (!(await isOpen(c))) fail(503, 'promo_closed'); }; const log = (c, me, actor, id, action, name, branch = null) => M.log(c, { org: me, branch, subject: 'promo', id, action, detail: { name }, actor });
const dayAt = (v, f, end) => { const d = str(v); if (!M.isDate(d)) bad(f); return new Date(`${d}T${end ? '23:59:59' : '00:00:00'}+07:00`); };
async function addCoupon(c, me, x, b, branch) {
  await need(c); const code = str(b.code).toUpperCase().replace(/\s/g, ''); if (!/^[A-Z0-9]{4,20}$/.test(code)) bad('code'); const kind = str(b.kind); if (!['amount', 'percent'].includes(kind)) bad('kind'); const value = num(b.value, 'value', { above: true, dp: 2, max: kind === 'percent' ? 90 : 1e6 }); const min = num(b.min_goods, 'min_goods', { dp: 2, max: 1e9 }); if (kind === 'amount' && min <= value) bad('min_goods', { least: value }); const cap = kind === 'percent' ? num(b.max_off, 'max_off', { above: true, dp: 2, max: 1e6 }) : null; const audience = str(b.audience); if (!['all', 'follow', 'past', 'code'].includes(audience)) bad('audience');
  const quota = num(b.quota, 'quota', { min: 1, max: 100000, dp: 0 }); const per = num(b.per_buyer ?? 1, 'per_buyer', { min: 1, max: 100, dp: 0 }); const from = str(b.starts_on) && str(b.starts_on) !== today() ? dayAt(b.starts_on, 'starts_on') : new Date(); const to = dayAt(b.ends_on, 'ends_on', true); if (from < new Date(Date.now() - 864e5)) bad('starts_on'); if (to <= from || to <= new Date() || to - from > 366 * 864e5) bad('ends_on');
  await c.query(`UPDATE market.coupon SET status = 'closed', closed_at = now(), closed_by = 'system' WHERE org_id = $1 AND code = $2 AND status = 'live' AND ends_at <= now()`, [me, code]); if ((await c.query(`SELECT 1 FROM market.coupon WHERE org_id = $1 AND code = $2 AND status = 'live'`, [me, code])).rowCount) fail(409, 'coupon_code_used', { code });
  if ((await c.query(`SELECT count(*)::int AS n FROM market.coupon WHERE org_id = $1 AND status = 'live' AND ends_at > now()`, [me])).rows[0].n >= 20) fail(409, 'coupon_limit', { max: 20 }); const name = text(b.name, 'name', 2, 80);
  const tell = b.tell === true; if (tell && audience === 'code') bad('tell'); if (tell && !(await SS().couponsOn(c))) fail(503, 'promo_closed');
  const k = (await c.query('INSERT INTO market.coupon (org_id, branch_id, code, name, kind, value, max_off, min_goods, audience, quota, per_buyer, starts_at, ends_at, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *', [me, branch ? branch.branch_id : null, code, name, kind, value, cap, min, audience, quota, per, from, to, x.actor])).rows[0]; const id = k.coupon_id; if (tell) await c.query('UPDATE market.coupon SET told = $2 WHERE coupon_id = $1', [id, await SS().tellCoupon(c, me, k, branch ? [branch.branch_id] : (await c.query(`SELECT branch_id FROM market.branch WHERE org_id = $1 AND kind = 'shop' AND status = 'active' ORDER BY branch_code`, [me])).rows.map((r) => r.branch_id))]); await log(c, me, x.actor, id, 'coupon_open', `${code} ${name}`, branch && branch.branch_id);
}
async function closeCoupon(c, me, x, id) { const k = isUuid(id) && (await ready(c)) ? (await c.query('SELECT * FROM market.coupon WHERE coupon_id = $1 AND org_id = $2 FOR UPDATE', [id, me])).rows[0] : null; if (!k) fail(404, 'coupon_not_found'); if (k.status === 'closed') return; await c.query(`UPDATE market.coupon SET status = 'closed', closed_at = now(), closed_by = $2 WHERE coupon_id = $1`, [id, x.actor]); await log(c, me, x.actor, id, 'coupon_close', k.code, k.branch_id); }
async function saveFree(c, me, x, b, branch) {
  if (b.active === false) { if (!(await ready(c))) fail(503, 'promo_closed'); await c.query('UPDATE market.free_ship SET active = false, updated_by = $2, updated_at = now() WHERE branch_id = $1', [branch.branch_id, x.actor]); await log(c, me, x.actor, branch.branch_id, 'free_off', branch.name, branch.branch_id); return; } await need(c);
  const min = num(b.min_goods, 'min_goods', { above: true, dp: 2, max: 1e9 }); const cap = num(b.max_ship, 'max_ship', { above: true, dp: 2, max: 1e6 }); const serve = [...new Set([branch.province_code, ...branch.service_provinces])]; const prov = [...new Set((Array.isArray(b.provinces) ? b.provinces : []).map(str))]; if (prov.some((p) => !serve.includes(p))) bad('provinces');
  await c.query('INSERT INTO market.free_ship (branch_id, min_goods, max_ship, provinces, updated_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (branch_id) DO UPDATE SET min_goods = EXCLUDED.min_goods, max_ship = EXCLUDED.max_ship, provinces = EXCLUDED.provinces, active = true, updated_by = EXCLUDED.updated_by, updated_at = now()', [branch.branch_id, min, cap, prov.length === serve.length ? [] : prov, x.actor]); await log(c, me, x.actor, branch.branch_id, 'free_on', branch.name, branch.branch_id);
}
async function addDown(c, me, x, b, branch) {
  await need(c); const pid = str(b.product_id); const p = isUuid(pid) ? (await c.query('SELECT p.product_id, p.name, p.unit, p.fuel_type, pb.min_qty::float8 AS min_qty, pb.floor_price::float8 AS floor_price FROM market.product p JOIN market.product_branch pb USING (product_id) WHERE p.product_id = $1 AND pb.branch_id = $2 AND p.org_id = $3 FOR UPDATE OF p', [pid, branch.branch_id, me])).rows[0] : null; if (!p || p.fuel_type) fail(404, 'product_not_found'); const now = await M.priceFor(c, { productId: pid, branchId: branch.branch_id, qty: p.min_qty }); if (!now) fail(409, 'no_price');
  const floor = b.floor_price === undefined ? p.floor_price : num(b.floor_price, 'floor_price', { above: true, dp: 2, max: 1e9, required: false }); if (floor === null) fail(400, 'floor_needed'); const list = Array.isArray(b.steps) ? b.steps : []; if (!list.length || list.length > 5) bad('steps'); let at = ''; let last = now.unit_price;
  const steps = list.map((s, i) => { const hm = str(s && s.at); if (!HM.test(hm) || hm <= at) bad(`steps.${i + 1}.at`); const price = num(s.price, `steps.${i + 1}.price`, { above: true, dp: 2, max: 1e9 }); if (price >= last) bad(`steps.${i + 1}.price`, { below: last }); if (price < floor) fail(409, 'flash_floor', { floor }); at = hm; last = price; return { at: hm, price }; });
  const from = str(b.starts_on) || today(); const to = str(b.ends_on) || from; if (!M.isDate(from) || from < today()) bad('starts_on'); if (!M.isDate(to) || to < from || new Date(to) - new Date(from) > 60 * 864e5) bad('ends_on'); if (b.sure !== true) fail(400, 'approve_needed');
  await c.query(`UPDATE market.markdown SET status = 'closed', closed_at = now(), closed_by = 'system' WHERE product_id = $1 AND branch_id = $2 AND status = 'live' AND ends_on < $3::date`, [pid, branch.branch_id, today()]); if ((await c.query(`SELECT 1 FROM market.markdown WHERE product_id = $1 AND branch_id = $2 AND status = 'live'`, [pid, branch.branch_id])).rowCount) fail(409, 'markdown_live', { name: p.name });
  if (floor !== p.floor_price) await c.query('UPDATE market.product_branch SET floor_price = $3 WHERE product_id = $1 AND branch_id = $2', [pid, branch.branch_id, floor]); const id = (await c.query('INSERT INTO market.markdown (org_id, branch_id, product_id, steps, was_price, starts_on, ends_on, show_next, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING markdown_id', [me, branch.branch_id, pid, JSON.stringify(steps), now.unit_price, from, to, b.show_next === true, x.actor])).rows[0].markdown_id; await log(c, me, x.actor, id, 'markdown_open', p.name, branch.branch_id);
}
async function closeDown(c, me, x, id) { const d = isUuid(id) && (await ready(c)) ? (await c.query('SELECT d.*, p.name FROM market.markdown d JOIN market.product p USING (product_id) WHERE d.markdown_id = $1 AND d.org_id = $2 FOR UPDATE OF d', [id, me])).rows[0] : null; if (!d) fail(404, 'markdown_not_found'); if (d.status === 'closed') return; await c.query(`UPDATE market.markdown SET status = 'closed', closed_at = now(), closed_by = $2 WHERE markdown_id = $1`, [id, x.actor]); await log(c, me, x.actor, id, 'markdown_close', d.name, d.branch_id); }

// ------------------------------------------------------------------ ส่วนกลาง: เปิดปิดและจำนวนรวม ไม่เห็นรหัสคูปองของร้าน
async function admin(c) { if (!(await ready(c))) return null; return { open: await isOpen(c), ...(await c.query(`SELECT (SELECT count(*)::int FROM market.coupon WHERE status = 'live' AND ends_at > now()) AS coupons, (SELECT count(DISTINCT org_id)::int FROM market.coupon WHERE status = 'live' AND ends_at > now()) AS shops, (SELECT count(*)::int FROM market.free_ship WHERE active) AS free, (SELECT count(*)::int FROM market.markdown d WHERE ${LIVE}) AS downs`)).rows[0] }; }
async function saveSetting(c, b) { if (!(await ready(c))) fail(503, 'promo_closed'); if (typeof b.open !== 'boolean') bad('open'); await c.query('UPDATE market.setting SET promo_open = $1 WHERE id = 1', [b.open]); }
module.exports = { stallsWithDeals, ready, isOpen, forQuote, setCoupon, onQuote, offOfQuote, placed, shipNet, ofSale, couponShift, netRate, downs, view: (d, n) => clean(view(d, n)), downWith, forCart, forStall, often, board, addCoupon, closeCoupon, saveFree, addDown, closeDown, admin, saveSetting, stepNow, offOf };
