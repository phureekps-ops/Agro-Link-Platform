/**
 * เทียบจุดเปิดท้ายตู้ (จัดซื้ออัจฉริยะ ช่วง 3 · grant_market_sourcing_sp3.sql · FR-28 29)
 *   compare()  จุดปัจจุบันกับลานจอดตู้ที่ใช้ได้: หัวลากเที่ยวหลัก + จอด ไฟ ยก ตรวจ + กระจายถึงผู้ซื้อ — นับแต่ละช่วงครั้งเดียว
 *              ค่าใดไม่รู้ บอกว่าไม่รู้และไม่จัดเป็นจุดที่ถูกที่สุด · จุดที่ยังขาดเงื่อนไข แสดงเหตุผลและเลือกไม่ได้
 *   choose()   ใช้จุดนี้: ย้ายที่จอดของตู้ · ผู้ที่จองแล้วต้องยืนยันจุดใหม่เอง
 * ค่ากระจายคิดจากคำสั่งซื้อที่จองแล้วเท่านั้น ไม่เดาแทนส่วนที่ยังไม่มีผู้จอง · การจองหัวลากและช่องไฟจริงทำที่งานเรียกรถเดิม
 */
const M = require('./marketCore');
const FP = require('./freightPricing');
const MS = require('./multiStop');
const OD = require('./orderDelivery');
const RD = require('./roadDistance');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, num, isUuid } = M; const S = () => require('./marketSale'); const T = () => require('./marketTail'); const CT = () => require('./marketContainer'); // eslint-disable-line global-require
const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100; const HOUR = 3600e3; const near = (a, b) => RD.estimate(a, b).distance_km;
const price = async (c, vc, km, tons, job) => { try { return (await FP.quote(c, { vehicle_class: vc, distance_km: km, tons, job_type: job })).freight_price; } catch (e) { if (e && e.body && e.body.error === 'no_pricing_rule') return null; throw e; } };
/** ปลายทางของผู้ซื้อที่จองแล้ว · รับเองที่ท้ายตู้แยกนับ */
async function demand(c, id) {
  const rows = (await c.query(`SELECT s.sale_id, s.mode, s.deliver_to, sum((l.qty - l.dropped_qty) * COALESCE(l.weight_kg, 0))::float8 AS kg, bool_or(l.weight_kg IS NULL) AS unknown FROM market.sale s JOIN market.sale_line l USING (sale_id) WHERE s.tail_id = $1 AND s.status IN ('placed', 'priced', 'confirmed') GROUP BY s.sale_id ORDER BY s.sale_id`, [id])).rows; const drops = new Map();
  for (const r of rows.filter((x) => x.mode !== 'pickup' && x.deliver_to)) { const d = r.deliver_to; const k = `${d.lat}|${d.lng}`; const v = drops.get(k) || { lat: d.lat, lng: d.lng, province: d.province, kg: 0 }; v.kg += r.kg; drops.set(k, v); }
  return { drops: [...drops.values()], pickups: rows.filter((r) => r.mode === 'pickup').length, unknown: rows.some((r) => r.unknown), kg: rows.reduce((n, r) => n + r.kg, 0) };
}
/** ค่ากระจายจากจุดนี้ถึงผู้ซื้อทุกราย: รถวนคันเดียวหรือแยกคัน เลือกแบบที่ถูกกว่า */
async function spread(c, at, drops, cold) {
  if (!drops.length) return { cost: 0, hours: 0, trips: 0 }; const cls = (kg) => ['pickup', '6w', '10w'].find((v) => MS.CLASS_TONS[v] * 1000 >= kg); const vc = (v) => (cold ? `${v}_reefer` : v); let split = 0; let hours = 0; let trips = 0;
  for (const d of drops) { let left = d.kg; const road = await RD.route(c, at, d); hours = Math.max(hours, road.duration_min / 60); while (left > 0.001 || !trips) { const k = Math.min(left, MS.CLASS_TONS['10w'] * 1000); const p = await price(c, vc(cls(k)), road.distance_km, k / 1000, 'direct'); if (p === null) return { cost: null, hours, trips }; split += p; trips += 1; left -= k; if (left <= 0.001) break; } } // eslint-disable-line no-await-in-loop
  const all = drops.reduce((n, d) => n + d.kg, 0); const one = drops.length > 1 && drops.length <= 8 ? cls(all) : null;
  if (one) { let cur = at; let km = 0; let min = 0; let rest = drops.slice(); while (rest.length) { const from = cur; rest = rest.sort((a, b) => near(from, a) - near(from, b)); const n = rest.shift(); const r = await RD.route(c, cur, n); km += r.distance_km; min += r.duration_min + 30; cur = n; } const p = await price(c, vc(one), km, all / 1000, 'direct'); if (p !== null && p < split) return { cost: cents(p), hours: min / 60, trips: 1, loop: true }; } // eslint-disable-line no-await-in-loop
  return { cost: cents(split), hours, trips };
}
const YARDS = `SELECT h.hub_id, h.name, h.address, h.province, h.lat::float8 AS lat, h.lng::float8 AS lng, h.contact_name, h.contact_phone, h.cargo_types, h.open_days, h.rules, r.park_per_day::float8 AS park, r.power_per_hour::float8 AS power, r.lift_per_ton::float8 AS lift, r.inspect_fee::float8 AS inspect, r.hub_id IS NOT NULL AS priced,
    (SELECT count(*)::int FROM logistics.yard_slot s WHERE s.hub_id = h.hub_id AND s.status = 'active' AND (NOT $3 OR (s.has_power AND s.power_ok_at IS NOT NULL)) AND NOT EXISTS (SELECT 1 FROM logistics.resource_booking b WHERE b.resource_key = 's:' || s.slot_id AND b.status = 'active' AND b.period && tstzrange($1::timestamptz, $2::timestamptz)) AND NOT EXISTS (SELECT 1 FROM logistics.custody u WHERE u.slot_id = s.slot_id AND u.end_at IS NULL AND COALESCE(u.sell_by_at, 'infinity') > $1)) AS free
   FROM logistics.hub h LEFT JOIN logistics.yard_rate r USING (hub_id) WHERE h.is_yard AND h.status = 'active' AND (h.accept_public OR h.owner_org_id = $4) AND procurement.is_demo_org(h.owner_org_id) = procurement.is_demo_org($4)`;
async function facts(c, me, t, from) {
  const cold = t.temp_min_c !== null; const ls = (await c.query('SELECT p.category_code, k.cargo_type, k.required_docs, (n.declared_qty * p.weight_kg)::float8 AS kg FROM market.tail_line n JOIN market.product p USING (product_id) JOIN market.category k USING (category_code) WHERE n.tail_id = $1', [t.tail_id])).rows; const tons = ls.every((l) => l.kg) ? ls.reduce((n, l) => n + l.kg, 0) / 1000 : null;
  const until = new Date(+t.eta + t.sell_hours * HOUR); const yards = (await c.query(YARDS, [t.eta, until, cold, me])).rows; const docs = await M.missingDocs(c, me, [...new Set(ls.flatMap((l) => l.required_docs || []))]); return { cold, tons, cargo: [...new Set(ls.map((l) => l.cargo_type))], yards, docs, need: await demand(c, t.tail_id), base: from ? await RD.route(c, from, t.place) : null };
}
async function rate(c, t, f, site, from) {
  const road = await RD.route(c, from, site); const main = await price(c, 'trailer', road.distance_km, f.tons, 'direct'); const s = await spread(c, site, f.need.drops, f.cold); const days = Math.ceil(t.sell_hours / 24); const lost = []; let hold = null;
  if (site.priced && f.tons !== null) hold = { park: cents(site.park * days), power: f.cold ? cents(site.power * t.sell_hours) : 0, lift: cents(site.lift * f.tons), inspect: site.inspect }; else if (site.own_cost !== undefined && site.own_cost !== null) hold = { other: site.own_cost }; else lost.push(site.priced ? 'weight' : 'yard'); if (main === null) lost.push('tractor'); if (s.cost === null) lost.push('spread'); if (f.need.unknown) lost.push('weight');
  const held = hold ? cents(Object.values(hold).reduce((n, v) => n + v, 0)) : null; const eta = new Date(+t.eta + (road.duration_min - f.base.duration_min) * 60e3); const why = [];
  if (site.hub_id) { if (!site.free) why.push(f.cold ? 'no_power_slot' : 'no_slot'); if (site.cargo_types.length && f.cargo.some((k) => !site.cargo_types.includes(k))) why.push('cargo_not_accepted'); if (!site.open_days.includes(new Date(+eta + 7 * HOUR).getUTCDay())) why.push('closed_that_day'); } if (!t.customs_ok_at) why.push('customs'); if (f.docs.length) why.push('docs');
  return { hub_id: site.hub_id || null, now: Boolean(site.now), name: site.name, province: site.province, km: road.distance_km, estimate: road.source === 'estimate', main, hold, held, spread: s.cost, trips: s.trips, loop: Boolean(s.loop), total: lost.length ? null : cents(main + held + s.cost), known: cents((main || 0) + (held || 0) + (s.cost || 0)), lost: [...new Set(lost)], eta, last_drop_at: new Date(+eta + s.hours * HOUR), later_hours: Math.round((+eta - +t.eta) / HOUR * 10) / 10, free: site.free ?? null, why, ok: !why.length };
}
async function compare(c, me, x, id, b) {
  if (!(await CT().ready(c))) fail(503, 'not_ready_yet'); const t = await T().tailOf(c, me, x, id); if (!['draft', 'open'].includes(t.status)) fail(409, 'wrong_status', { status: t.status }); const p = b.from || t.from_place || {}; const from = { name: str(p.name).slice(0, 150) || 'ต้นทางตู้', province: str(p.province), ...(RD.cleanPoint(p) || bad('from')) }; if (from.province && !S().ISO[from.province]) bad('from'); const own = str(b.own_cost) ? num(b.own_cost, 'own_cost', { min: 0, dp: 2, max: 1e7 }) : null;
  t.from_place = from; if (typeof b.customs_ok === 'boolean') t.customs_ok_at = b.customs_ok ? t.customs_ok_at || new Date() : null; await c.query('UPDATE market.tail SET from_place = $2, customs_ok_at = $3, updated_at = now() WHERE tail_id = $1', [id, JSON.stringify(from), t.customs_ok_at]);
  const f = await facts(c, me, t, from); const here = f.yards.find((y) => near(y, t.place) < 0.5); const sites = [{ ...(here || {}), ...t.place, hub_id: here ? here.hub_id : null, now: true, own_cost: own }];
  // ลานที่ใกล้เส้นทางไปหาผู้ซื้อก่อน ไม่เกิน 6 แห่ง
  const centre = f.need.drops.length ? f.need.drops : [t.place]; sites.push(...f.yards.filter((y) => y !== here).map((y) => ({ y, d: near(from, y) + centre.reduce((n, d) => n + near(y, d), 0) / centre.length })).sort((p1, p2) => p1.d - p2.d).slice(0, 6).map((z) => z.y));
  const out = []; for (const s of sites) out.push(await rate(c, t, f, s, from)); // eslint-disable-line no-await-in-loop
  const full = out.filter((s) => s.total !== null && s.ok).sort((p1, p2) => p1.total - p2.total); return { from, customs_ok: Boolean(t.customs_ok_at), docs: f.docs.map((d) => M.DOC_TH[d]), tons: f.tons, demand: { drops: f.need.drops.length, pickups: f.need.pickups, kg: Math.round(f.need.kg), open_kg: f.tons === null ? null : Math.max(0, Math.round(f.tons * 1000 - f.need.kg)) }, best: full.length ? full[0].hub_id || 'now' : null, sites: [out[0], ...out.slice(1).sort((p1, p2) => Number(p1.total === null) - Number(p2.total === null) || (p1.total ?? p1.known) - (p2.total ?? p2.known))] };
}
async function choose(c, me, x, id, b) {
  const t = await T().tailOf(c, me, x, id); if (!['draft', 'open'].includes(t.status)) fail(409, 'wrong_status', { status: t.status }); if (t.job_id) fail(409, 'truck_linked'); if (!t.from_place) bad('from'); const f = await facts(c, me, t, t.from_place); const y = isUuid(str(b.hub_id)) ? f.yards.find((z) => z.hub_id === str(b.hub_id)) : null; if (!y) fail(404, 'yard_not_found'); const r = await rate(c, t, f, y, t.from_place); if (!r.ok) fail(409, 'site_not_ready', { why: r.why });
  if ((await c.query(`SELECT 1 FROM market.landing WHERE tail_id = $1 AND status IN ('asked', 'accepted')`, [id])).rowCount) fail(409, 'landing_linked'); const place = { ...OD.cleanPlace({ name: y.name, address: y.address, province: y.province, lat: y.lat, lng: y.lng, contact_name: y.contact_name, contact_phone: y.contact_phone }, 'place.'), province_code: S().ISO[y.province] };
  await c.query('UPDATE market.tail SET place = $2, eta = $3, updated_at = now() WHERE tail_id = $1', [id, JSON.stringify(place), r.eta]); const when = new Date(r.eta).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); let asked = 0;
  for (const s of await T().salesOf(c, t)) { asked += 1; await S().bump(c, s, `ask = 'eta'`); await S().say(c, s, 'eta_changed', x.actor, { reason: `${when} ที่ ${place.name}` }); await S().notify(c, s, 'buyer', 'ตู้เปลี่ยนจุดเปิดท้าย รอคุณยืนยัน', `${s.sale_no} เปิดที่ ${place.name} ${place.province} ราว ${when}`); } // eslint-disable-line no-await-in-loop
  await T().note(c, t, 'moved', x.actor, { to: place.name, asked }); return { asked };
}

// ------------------------------------------------------------------ ภาพรวมตลาด
/** ไม่มีราคา ชื่อร้าน หรือชื่อผู้ซื้อ · provinces = รหัสจังหวัด (ว่าง = ทั้งประเทศ) */
async function board(c, provinces = null) {
  const names = provinces && provinces.map((p) => TH_PROVINCE_NAME[p]); const at = `($1::text[] IS NULL OR t.place->>'province_code' = ANY($1::text[])) AND NOT procurement.is_demo_org(t.org_id)`; const q = async (sql, a = [provinces]) => (await c.query(sql, a)).rows;
  const [n] = await q(`SELECT count(*) FILTER (WHERE t.status = 'open' AND t.eta >= now())::int AS coming, count(*) FILTER (WHERE t.status = 'open' AND t.eta < now())::int AS late, count(*) FILTER (WHERE t.status = 'arrived')::int AS arrived, count(*) FILTER (WHERE t.status = 'selling')::int AS selling, count(*) FILTER (WHERE t.paused_at IS NOT NULL AND t.status IN ('open', 'arrived', 'selling'))::int AS paused, count(*) FILTER (WHERE t.status = 'closed' AND t.closed_at > now() - interval '7 days')::int AS closed FROM market.tail t WHERE ${at}`);
  return { now: new Date(), counts: n, days: await q(`SELECT to_char(d, 'YYYY-MM-DD') AS day, (SELECT count(*)::int FROM market.tail t WHERE t.status = 'open' AND (t.eta AT TIME ZONE 'Asia/Bangkok')::date = d::date AND ${at}) AS tails FROM generate_series((now() AT TIME ZONE 'Asia/Bangkok')::date, (now() AT TIME ZONE 'Asia/Bangkok')::date + 6, interval '1 day') d`),
    goods: await q(`SELECT k.name_th AS name, count(DISTINCT t.tail_id)::int AS tails, sum(o.on_hand * p.weight_kg / 1000)::float8 AS tons, sum(o.reserved * p.weight_kg / 1000)::float8 AS booked, bool_or(p.weight_kg IS NULL) AS partial FROM market.tail t JOIN market.tail_line l USING (tail_id) JOIN market.product p USING (product_id) JOIN market.category k USING (category_code) JOIN market.lot o ON o.lot_id = l.lot_id WHERE t.status IN ('open', 'arrived', 'selling') AND ${at} GROUP BY 1 ORDER BY tons DESC NULLS LAST LIMIT 20`),
    yards: await q(`SELECT h.name, h.province, count(s.slot_id)::int AS slots, count(s.slot_id) FILTER (WHERE s.has_power AND s.power_ok_at IS NOT NULL)::int AS power, count(s.slot_id) FILTER (WHERE EXISTS (SELECT 1 FROM logistics.custody u WHERE u.slot_id = s.slot_id AND u.end_at IS NULL))::int AS used FROM logistics.hub h JOIN logistics.yard_slot s ON s.hub_id = h.hub_id AND s.status = 'active' WHERE h.is_yard AND h.status = 'active' AND NOT procurement.is_demo_org(h.owner_org_id) AND ($1::text[] IS NULL OR h.province = ANY($1::text[])) GROUP BY h.hub_id ORDER BY h.name LIMIT 50`, [names]),
    trucks: await q(`SELECT q.province, count(DISTINCT m.resource_key)::int AS trucks, count(DISTINCT m.resource_key) FILTER (WHERE m.ready_now)::int AS ready FROM logistics.v_truck_queue_member m JOIN logistics.truck_queue q USING (queue_id) WHERE q.status = 'active' AND m.state IN ('active', 'unavailable') AND NOT procurement.is_demo_org(m.org_id) AND ($1::text[] IS NULL OR q.province = ANY($1::text[])) GROUP BY 1 ORDER BY 2 DESC LIMIT 20`, [names]) };
}

// ------------------------------------------------------------------ ค่าใช้ลาน
const rates = async (c, hub) => ((await CT().ready(c)) ? (await c.query('SELECT park_per_day::float8 AS park_per_day, power_per_hour::float8 AS power_per_hour, lift_per_ton::float8 AS lift_per_ton, inspect_fee::float8 AS inspect_fee, updated_at FROM logistics.yard_rate WHERE hub_id = $1', [hub])).rows[0] || null : null);
async function saveRates(c, hub, b, actor) { if (!(await CT().ready(c))) fail(503, 'not_ready_yet'); const v = ['park_per_day', 'power_per_hour', 'lift_per_ton', 'inspect_fee'].map((k, i) => num(b[k], k, { min: 0, dp: 2, max: 1e7, required: i === 0 }) || 0); await c.query('INSERT INTO logistics.yard_rate (hub_id, park_per_day, power_per_hour, lift_per_ton, inspect_fee, updated_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (hub_id) DO UPDATE SET park_per_day = $2, power_per_hour = $3, lift_per_ton = $4, inspect_fee = $5, updated_by = $6, updated_at = now()', [hub, ...v, actor]); }
module.exports = { compare, choose, board, rates, saveRates, spread };
