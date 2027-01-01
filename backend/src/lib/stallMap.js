/**
 * แผงค้าอัจฉริยะ รอบ 5: แผนที่ตลาด (Smart Stall SDS v1.0 ระยะ 3) · db/grant_market_smart_stall_ss5.sql · เปิดพร้อมสวิตช์หน้าร้านจาก QR (market.setting.stall_open)
 *   markets()   ตลาดที่มีแผงเปิดหน้าร้าน · market() แผงในตลาดหนึ่ง เรียงตามอาคารและเลขแผง และค้นว่าแผงไหนมีของที่หา
 *   แสดงเฉพาะแผงที่ส่วนกลางเปิดหน้าร้านแล้ว ร้านไม่ได้ซ่อน และร้านกดยอมให้ขึ้นแผนที่ (stall_page.on_map) · ไม่ใช้ wholesale_stall.listed เพราะเป็นการยอมให้ทีมจังหวัดเห็นเท่านั้น
 *   ชื่อตลาดที่ร้านพิมพ์เว้นวรรคต่างกันนับเป็นตลาดเดียวในจังหวัดเดียวกัน · ร้านเฉพาะสมาชิกไม่บอกสินค้าและราคา
 *   pickups()   ของที่ผู้ซื้อรายนี้ต้องไปรับเองที่แผง พร้อมเลขแผง พิกัด และเวลานัด
 */
const M = require('./marketCore');
const SS = require('./smartStall');
const PR = require('./stallPromo');
const ST = require('./store');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { bad, fail, str } = M; const KEY = `lower(regexp_replace(w.market_name, '\\s+', '', 'g'))`; const norm = (v) => str(v).replace(/\s+/g, '').toLowerCase().slice(0, 100);
const FROM = `provincial.wholesale_stall w JOIN market.stall_page g USING (branch_id) JOIN market.branch b USING (branch_id) JOIN identity.organization o ON o.org_id = b.org_id`;
const SHOWN = `g.on_map AND g.status = 'open' AND g.visible AND b.status = 'active' AND ${SS.SELLS}`; const MAX = 300;
const on = async (c) => (await SS.isOpen(c)) && (await SS.mapReady(c));

async function markets(c) {
  if (!(await on(c))) return { open: false, markets: [] };
  const rows = (await c.query(`SELECT b.province_code, ${KEY} AS key, (array_agg(w.market_name ORDER BY w.market_name))[1] AS name, count(*)::int AS stalls, avg(b.lat)::float8 AS lat, avg(b.lng)::float8 AS lng, array_agg(DISTINCT w.product_group) AS groups FROM ${FROM} WHERE ${SHOWN} GROUP BY 1, 2 ORDER BY 4 DESC, 3 LIMIT 200`)).rows;
  return { open: true, markets: rows.map((r) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] })) };
}
async function market(c, query) {
  if (!(await on(c))) fail(404, 'market_not_found'); const prov = str(query.p); const key = norm(query.m); if (!TH_PROVINCE_NAME[prov] || !key) bad('m'); const q = str(query.q).slice(0, 60); if (q && q.length < 2) bad('q');
  const rows = (await c.query(`SELECT g.slug, b.branch_id, b.org_id, b.name, b.lat::float8 AS lat, b.lng::float8 AS lng, b.status, b.open_days, to_char(b.open_from, 'HH24:MI') AS open_from, to_char(b.open_to, 'HH24:MI') AS open_to, w.market_name, w.building, w.stall_no, w.trade_mode, w.product_group, (SELECT array_agg(d.off_date::text) FROM market.day_off d WHERE d.branch_id = b.branch_id AND d.off_date >= (now() AT TIME ZONE 'Asia/Bangkok')::date - 1) AS offs,
      (SELECT count(*)::int FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.category k ON k.category_code = p.category_code WHERE pb.branch_id = b.branch_id AND p.fuel_type IS NULL AND cardinality(${M.BLOCK_SQL}) = 0) AS on_sale FROM ${FROM} WHERE ${SHOWN} AND b.province_code = $1 AND ${KEY} = $2 ORDER BY b.name LIMIT ${MAX}`, [prov, key])).rows;
  if (!rows.length) fail(404, 'market_not_found'); const ids = rows.map((r) => r.branch_id); const deals = await PR.stallsWithDeals(c, ids); const found = q ? await find(c, ids, q) : null; const stalls = [];
  for (const r of rows) {
    const shut = await ST.closed(c, r.org_id); const members = Boolean(shut && shut.mode === 'private'); const hit = found && !members ? found.get(r.branch_id) || [] : []; if (found && !hit.length) continue; // eslint-disable-line no-await-in-loop, no-continue
    const t = SS.hours(r, r.offs || []); stalls.push({ slug: r.slug, name: r.name, building: r.building, stall_no: r.stall_no, group: r.product_group, trade: r.trade_mode, lat: r.lat, lng: r.lng, open_now: t.open, open_to: r.open_to, next_open: t.next, members, on_sale: members ? null : r.on_sale, deal: !members && deals.has(r.branch_id), ...(found ? { items: hit } : {}) });
  }
  const by = new Intl.Collator('th', { numeric: true }); stalls.sort((a, b) => by.compare(a.building, b.building) || by.compare(a.stall_no, b.stall_no));
  return { province_code: prov, key, name: rows.map((r) => r.market_name).sort(by.compare)[0], province: TH_PROVINCE_NAME[prov], q: q || null, total: rows.length, stalls, server_time: new Date() };
}
/** ของที่ชื่อตรงกับคำค้น แผงละไม่เกิน 3 รายการ พร้อมราคาทั่วไปตอนนี้ */
async function find(c, ids, q) {
  const rows = (await c.query(`SELECT * FROM (SELECT p.product_id, b.branch_id, p.name, p.unit, pb.min_qty::float8 AS min_qty, row_number() OVER (PARTITION BY b.branch_id ORDER BY p.name) AS n FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code WHERE pb.branch_id = ANY($1::uuid[]) AND p.fuel_type IS NULL AND p.name ILIKE '%' || $2 || '%' AND cardinality(${M.BLOCK_SQL}) = 0) x WHERE n <= 3`, [ids, q.replace(/[\\%_]/g, '\\$&')])).rows; const cut = await PR.downs(c, rows); const out = new Map();
  for (const r of rows) { const n = await M.priceFor(c, { productId: r.product_id, branchId: r.branch_id, qty: r.min_qty }); if (!n) continue; const d = PR.view(cut.get(`${r.product_id}|${r.branch_id}`), n.unit_price); const l = out.get(r.branch_id) || []; l.push({ name: r.name, unit: r.unit, min_qty: r.min_qty, price: d && d.price !== null ? d.price : n.unit_price }); out.set(r.branch_id, l); } // eslint-disable-line no-await-in-loop, no-continue
  return out;
}
/** ของที่ต้องไปรับเองที่แผง · ready = ร้านส่งมอบได้แล้ว (จ่ายครบหรือจ่ายตอนรับ และชั่งเสร็จ) */
async function pickups(c, me) {
  const place = (await c.query(`SELECT to_regclass('provincial.wholesale_stall') IS NOT NULL AS ok`)).rows[0].ok ? `(SELECT jsonb_build_object('market', w.market_name, 'key', ${KEY}, 'building', w.building, 'stall_no', w.stall_no) FROM provincial.wholesale_stall w WHERE w.branch_id = b.branch_id)` : 'NULL::jsonb';
  return (await c.query(`SELECT s.sale_id, s.sale_no, b.name, o.org_name AS seller, b.address, b.contact_phone AS phone, b.province_code, b.lat::float8 AS lat, b.lng::float8 AS lng, ${place} AS place, s.slot_from, s.slot_to, COALESCE(to_jsonb(s)->>'weigh_state', 'done') = 'done' AND (s.pay_when = 'after' OR m.balance <= 0) AS ready, (SELECT string_agg(l.name || ' ' || trim_scale(l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty) || ' ' || l.unit, ', ' ORDER BY l.name) FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.qty > l.moving_qty + l.accepted_qty + l.dropped_qty) AS items
     FROM market.sale s JOIN market.branch b USING (branch_id) JOIN identity.organization o ON o.org_id = b.org_id JOIN market.v_sale_money m ON m.sale_id = s.sale_id WHERE s.buyer_type = $1 AND s.buyer_id = $2 AND s.status = 'confirmed' AND s.mode = 'pickup' AND s.tail_id IS NULL AND EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.qty > l.moving_qty + l.accepted_qty + l.dropped_qty) ORDER BY s.slot_from NULLS LAST, s.confirmed_at LIMIT 60`, [me.type, me.id])).rows.map((r) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] }));
}
module.exports = { on, markets, market, pickups, norm };
