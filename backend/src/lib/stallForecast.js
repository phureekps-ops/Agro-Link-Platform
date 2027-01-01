/**
 * แผงค้าอัจฉริยะ รอบ 6: ควรเตรียมของเท่าไร (Smart Stall SDS v1.0 ระยะ 4 พยากรณ์ยอด) — ไม่ต้องรัน SQL ใหม่ ใช้ประวัติขายและสต๊อกที่มีอยู่
 *   ขายต่อวัน   คำสั่งซื้อที่ร้านรับแล้ว (นับตามวันที่ต้องส่งหรือรับ) + ขายหน้าแผง · ไม่รวมของจากตู้และใบขอราคา
 *   วันที่นับ    เฉพาะวันที่ร้านเปิดและมีของขาย · วันที่ไม่มีของไม่นับว่าขายไม่ได้ · วันที่ของหมด (ขายจนหมด ไม่ใช่ทิ้งหรือปรับออก) ยอดจริงอาจสูงกว่า จึงไม่ให้ดึงค่าคาดลง
 *   วิธีคิด      ลอง 3 แบบ (เฉลี่ย 7 วันล่าสุด · 28 วันล่าสุด · วันเดียวกันของสัปดาห์) ทดสอบย้อนหลังแล้วใช้แบบที่พลาดน้อยสุด พร้อมบอกว่าปกติพลาดเท่าไร
 *   ข้อมูลไม่พอ  วันที่นับได้ไม่ถึง 10 วัน หรือมีวันที่ขายได้ไม่ถึง 5 วัน = บอกว่าไม่มีข้อมูลพอ ไม่เดา
 *   ควรเตรียม    ยอดที่คาดซึ่งยังไม่มีคนสั่ง เทียบกับของที่ยังว่างและไม่หมดอายุก่อนวันนั้น · ระบบไม่สั่งของให้เอง
 */
const M = require('./marketCore');

const { bad, fail, str, isUuid } = M; const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000; const WINDOW = 56; const MIN_DAYS = 10; const MIN_SOLD = 5; const WEIGHED = /^(กก\.?|กิโลกรัม|กิโล|ลิตร|ตัน)$/;
const bkk = () => new Date(Date.now() + 7 * 3600e3).toISOString(); const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10); const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay(); const mean = (v) => v.reduce((t, z) => t + z, 0) / v.length;

// ------------------------------------------------------------------ คำนวณ (ไม่แตะฐานข้อมูล)
const HOW = { week: 'เฉลี่ย 7 วันล่าสุด', month: 'เฉลี่ย 28 วันล่าสุด', same: 'วันเดียวกันของสัปดาห์' };
const PICK = { week: (h) => h.slice(-7), month: (h) => h.slice(-28), same: (h, d) => { const s = h.filter((x) => dow(x.day) === dow(d)).slice(-4); return s.length >= 3 ? s : []; } };
/** ค่าเฉลี่ยของช่วงที่เลือก · วันที่ของหมดนับไม่ต่ำกว่าค่าเฉลี่ยของวันที่ของไม่หมด */
function guess(h, d, way) { const s = PICK[way](h, d); if (!s.length) return null; const free = s.filter((x) => !x.out); const base = free.length ? mean(free.map((x) => x.qty)) : 0; return mean(s.map((x) => (x.out ? Math.max(x.qty, base) : x.qty))); }
/** h = วันที่นับได้ เก่าไปใหม่ [{ day, qty, out }] → วิธีที่ใช้และความคลาดเคลื่อนปกติ หรือ null เมื่อข้อมูลไม่พอ */
function learn(h) {
  if (h.length < MIN_DAYS || h.filter((x) => x.qty > 0).length < MIN_SOLD) return null; const score = {};
  for (const way of Object.keys(PICK)) { const errs = []; for (let i = Math.max(5, h.length - 14); i < h.length; i += 1) { const g = guess(h.slice(0, i), h[i].day, way); if (g === null) continue; if (h[i].out && g > h[i].qty) continue; errs.push(Math.abs(h[i].qty - g)); } if (errs.length >= 4) score[way] = { err: mean(errs), n: errs.length }; } // eslint-disable-line no-continue
  // วันเดียวกันของสัปดาห์ต้องดีกว่าชัด (10%) จึงใช้ เพราะมีข้อมูลน้อยกว่า
  const plain = ['week', 'month'].filter((w) => score[w]).sort((a, b) => score[a].err - score[b].err)[0]; if (!plain) return { way: 'month', err: null }; const way = score.same && score.same.n >= score[plain].n / 2 && score.same.err < score[plain].err * 0.9 ? 'same' : plain; return { way, err: score[way].err };
}
function expect(h, k, d) { const g = guess(h, d, k.way); return g === null ? guess(h, d, 'month') : g; }
/** ใช้ของที่หมดอายุก่อนให้หมดก่อน · lots = [{ free, exp, stop }] · need = [{ day, qty }] → ขาดเท่าไร และเหลือจนหมดอายุเท่าไร */
function cover(lots, need) {
  const L = lots.map((l) => ({ ...l })).sort((a, b) => String(a.exp || '9999').localeCompare(String(b.exp || '9999'))); let short = 0; let spoil = 0;
  for (const n of need) { let left = n.qty; for (const l of L) { if (left <= 0) break; if (l.free <= 0 || (l.exp && l.exp < n.day) || (l.stop && l.stop < n.day)) continue; const k = Math.min(left, l.free); l.free -= k; left -= k; } short += left; } // eslint-disable-line no-continue
  const end = need.length ? need[need.length - 1].day : null; for (const l of L) if (end && l.exp && l.exp <= end && l.free > 0) spoil += l.free; return { short: r3(Math.max(short, 0)), spoil: r3(spoil) };
}
/** ปัดขึ้นให้สั่งได้จริง: ชิ้นเป็นจำนวนเต็ม · กิโลเป็นครึ่งหรือเต็มหน่วย */
const order = (n, unit) => (n < 0.005 ? 0 : !WEIGHED.test(str(unit)) ? Math.ceil(r3(n) - 0.05) || 1 : n < 5 ? Math.ceil(r3(n) * 2 - 0.05) / 2 : Math.ceil(r3(n) - 0.05));

// ------------------------------------------------------------------ ข้อมูลของร้าน
const DEMAND = `COALESCE(s.deliver_date, (s.slot_from AT TIME ZONE 'Asia/Bangkok')::date, (s.created_at AT TIME ZONE 'Asia/Bangkok')::date)`;
async function board(c, me, x, query) {
  const branches = (await c.query(`SELECT branch_id, name, open_days, (SELECT array_agg(d.off_date::text) FROM market.day_off d WHERE d.branch_id = b.branch_id AND d.off_date >= (now() AT TIME ZONE 'Asia/Bangkok')::date - ${WINDOW}) AS offs FROM market.branch b WHERE org_id = $1 AND kind = 'shop' AND status <> 'closed' AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[])) ORDER BY branch_code`, [me, x.branches])).rows;
  const want = str(query.branch_id); const b = want ? branches.find((z) => z.branch_id === want) : branches[0]; if (want && !isUuid(want)) bad('branch_id'); if (want && !b) fail(404, 'branch_not_found'); const head = { branches: branches.map((z) => ({ branch_id: z.branch_id, name: z.name })) }; if (!b) return { ...head, products: [] };
  const today = bkk().slice(0, 10); const start = str(query.start) || (Number(bkk().slice(11, 13)) < 10 ? 'today' : 'next'); if (!['today', 'next'].includes(start)) bad('start'); const span = query.days === undefined || str(query.days) === '' ? 1 : Number(query.days); if (![1, 2, 3].includes(span)) bad('days');
  const works = (d) => b.open_days.includes(dow(d)) && !(b.offs || []).includes(d); const targets = []; for (let i = start === 'today' ? 0 : 1; i < 21 && targets.length < span; i += 1) if (works(plus(today, i))) targets.push(plus(today, i)); const from = plus(today, -WINDOW);
  const products = (await c.query(`SELECT p.product_id, p.name, p.unit, p.photo_url FROM market.product p JOIN market.product_branch pb USING (product_id) JOIN market.category k USING (category_code) WHERE p.org_id = $1 AND pb.branch_id = $2 AND pb.selling AND p.status = 'active' AND p.fuel_type IS NULL AND NOT k.serials AND p.model IS NULL ORDER BY p.name LIMIT 300`, [me, b.branch_id])).rows; const gate = await require('./marketGate').ready(c); // eslint-disable-line global-require
  const sold = (await c.query(`SELECT product_id, day::text AS day, sum(qty)::float8 AS qty FROM (SELECT l.product_id, ${DEMAND} AS day, l.qty - l.dropped_qty AS qty FROM market.sale s JOIN market.sale_line l USING (sale_id) WHERE s.branch_id = $1 AND s.status IN ('confirmed', 'completed') AND s.tail_id IS NULL AND s.rfq_id IS NULL AND s.created_at > now() - interval '120 days'${gate ? ` UNION ALL SELECT l.product_id, (s.created_at AT TIME ZONE 'Asia/Bangkok')::date, l.qty FROM market.counter_sale s JOIN market.counter_line l USING (counter_id) WHERE s.branch_id = $1 AND s.status = 'ok' AND s.created_at > now() - interval '60 days'` : ''}) z WHERE day >= $2::date GROUP BY 1, 2 HAVING sum(qty) > 0`, [b.branch_id, from])).rows;
  const lots = (await c.query(`SELECT product_id, CASE WHEN status = 'ok' THEN (on_hand - reserved)::float8 ELSE 0 END AS free, expires_on::text AS exp, (to_char((to_jsonb(l)->>'sell_until')::timestamptz AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD')) AS stop FROM market.lot l WHERE branch_id = $1 AND tail_id IS NULL AND on_hand > 0`, [b.branch_id])).rows;
  const moves = (await c.query(`SELECT l.product_id, (m.created_at AT TIME ZONE 'Asia/Bangkok')::date::text AS day, sum(GREATEST(m.qty, 0))::float8 AS came, COALESCE(-sum(m.qty) FILTER (WHERE m.kind = 'damage'), 0)::float8 AS waste, COALESCE(-sum(m.qty) FILTER (WHERE m.kind IN ('damage', 'adjust') AND m.qty < 0), 0)::float8 AS dropped FROM market.stock_move m JOIN market.lot l USING (lot_id) WHERE l.branch_id = $1 AND l.tail_id IS NULL AND m.created_at >= ($2::text || 'T00:00:00+07:00')::timestamptz AND m.qty <> 0 GROUP BY 1, 2`, [b.branch_id, from])).rows;
  // ของที่ยังว่างปลายวันของแต่ละล็อต (หลังหักที่กันไว้ให้คำสั่งซื้อ) · วัน '' = ก่อนช่วงที่ดู
  const ends = (await c.query(`SELECT DISTINCT ON (m.lot_id, 3) l.product_id, m.lot_id, CASE WHEN m.created_at < $2 THEN '' ELSE (m.created_at AT TIME ZONE 'Asia/Bangkok')::date::text END AS day, (m.on_hand_after - m.reserved_after)::float8 AS free, l.expires_on::text AS exp FROM market.stock_move m JOIN market.lot l USING (lot_id) WHERE l.branch_id = $1 AND l.tail_id IS NULL ORDER BY m.lot_id, 3, m.move_id DESC`, [b.branch_id, new Date(`${from}T00:00:00+07:00`)])).rows;
  const by = (rows) => { const o = new Map(); rows.forEach((r) => { if (!o.has(r.product_id)) o.set(r.product_id, []); o.get(r.product_id).push(r); }); return (id) => o.get(id) || []; }; const S = by(sold); const L = by(lots); const V = by(moves); const E = by(ends);
  const out = products.map((p) => one(p, { sold: new Map(S(p.product_id).map((r) => [r.day, r.qty])), lots: L(p.product_id), ends: E(p.product_id), moves: new Map(V(p.product_id).map((r) => [r.day, r])), today, from, works, targets, start })); const RANK = { need: 0, ok: 1, no_data: 2 };
  return { ...head, branch_id: b.branch_id, start, days: span, today, targets, min_days: MIN_DAYS, products: out.sort((p, q) => RANK[p.state] - RANK[q.state] || (q.waste_30 || 0) - (p.waste_30 || 0) || p.name.localeCompare(q.name, 'th')) };
}
function one(p, { sold, lots, ends = [], moves, today, from, works, targets, start }) {
  const at = new Map(); const seen = new Map(); ends.forEach((e) => { if (!seen.has(e.day)) seen.set(e.day, []); seen.get(e.day).push(e); }); const roll = (d) => { (seen.get(d) || []).forEach((e) => at.set(e.lot_id, e)); return [...at.values()].reduce((n, e) => n + (e.exp && e.exp < (d || from) ? 0 : e.free), 0); };
  const h = []; let open = roll(''); for (let d = from; d < today; d = plus(d, 1)) { const qty = sold.get(d) || 0; const had = open + (moves.get(d) || { came: 0 }).came > 0.0005; open = roll(d); if (qty > 0 || (had && works(d))) h.push({ day: d, qty: r3(qty), out: open < 0.0005 && qty > 0 && !((moves.get(d) || {}).dropped > 0) }); }
  const k = learn(h); const waste = [...moves.entries()].filter(([d]) => d > plus(today, -30)).reduce((n, [, v]) => n + v.waste, 0); const free = r3(lots.filter((l) => !(l.exp && l.exp < today)).reduce((n, l) => n + l.free, 0)); const last14 = h.slice(-14);
  const head = { ...p, free, days_known: h.length, sold_days: h.filter((x) => x.qty > 0).length, out_days: last14.filter((x) => x.out).length, waste_30: r3(waste), history: last14 }; if (!targets.length || !k) return { ...head, state: 'no_data' };
  const booked = (d) => sold.get(d) || 0; const plan = targets.map((d) => ({ day: d, forecast: r3(expect(h, k, d)), booked: r3(booked(d)) })); const err = k.err === null ? null : r3(k.err); const wide = plan.length ? (k.err || 0) / Math.sqrt(plan.length) : 0;
  const need = plan.map((d) => ({ day: d.day, qty: Math.max(d.forecast - d.booked, 0) })); const high = plan.map((d) => ({ day: d.day, qty: Math.max(d.forecast + wide - d.booked, 0) })); const a = cover(lots, need); const z = cover(lots, high); const total = r3(plan.reduce((n, d) => n + d.forecast, 0)); const spread = r3(wide * plan.length);
  const y = h[h.length - 1]; const was = h.length > MIN_DAYS ? expect(h.slice(0, -1), k, y.day) : null; const short = order(a.short, p.unit);
  return { ...head, state: short > 0 ? 'need' : 'ok', plan, forecast: total, low: r3(Math.max(total - spread, 0)), high: r3(total + spread), error: err, booked: r3(plan.reduce((n, d) => n + d.booked, 0)), need: short, need_high: order(z.short, p.unit), spoil: a.spoil, how: HOW[k.way], last: was === null ? null : { day: y.day, guess: r3(was), sold: y.qty, out: y.out }, partial: start === 'today' };
}
module.exports = { board, learn, guess, expect, cover, order, one };
