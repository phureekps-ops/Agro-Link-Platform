/**
 * มหาชัย ช่วง 4 (db/grant_queue_program_mh4.sql) — ผลโครงการเทียบเป้าหมาย
 *   compute()  นับจากข้อมูลจริง ณ วันที่เลือก (เวลาไทย) ของคิวที่ส่วนกลางเปิดใบส่งของ ไม่นับคิวตัวอย่าง [DEMO] · ทุกค่ามีตัวตั้งและตัวหาร ไม่มีฐาน = null (หน้าจอแสดง "ยังไม่มีข้อมูล")
 *   rate()     ผู้รับให้คะแนนจากหน้าติดตาม · saveCalls() คิวจดจำนวนโทรถาม · incident() ส่วนกลางบันทึกเหตุข้อมูลข้ามคิวที่ยืนยันแล้ว
 *   ส่วนกลางเห็นตัวเลขรวมรายคิว ไม่เห็นชื่อหรือเบอร์ลูกค้าของคิว
 */
const M = require('./marketCore');

const { fail, bad, str, isUuid, text, num, isDate } = M; const DAY = 864e5; const ACTIVE_BILLS = 5;
const at = (d) => new Date(`${d}T00:00:00+07:00`); const ymd = (d) => new Date(new Date(d).getTime() + 7 * 3600e3).toISOString().slice(0, 10); const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const pct = (n, of) => (of ? Math.round((n / of) * 1000) / 10 : null);
let on = false;
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('logistics.queue_target') IS NOT NULL AS ok`)).rows[0].ok; return on; };
const need = async (c) => { if (!(await ready(c))) fail(503, 'queue_program_not_ready'); };
const program = async (c) => (await c.query(`SELECT name, to_char(start_on, 'YYYY-MM-DD') AS start_on, to_char(end_on, 'YYYY-MM-DD') AS end_on FROM logistics.queue_program`)).rows[0];
const KPIS = ['queues', 'buyers', 'sellers', 'trucks', 'provinces', 'bills', 'on_time', 'retention', 'satisfied', 'gmv', 'links', 'return_routes', 'return_trips', 'return_fill', 'fees', 'incidents'];
const NAME = { queues: 'คิวที่ใช้งานจริง', buyers: 'ผู้ซื้อ', sellers: 'ผู้ขาย', trucks: 'รถที่มีงานสำเร็จ', provinces: 'จังหวัดที่ส่งถึง', bills: 'ใบงานที่ส่งถึงในเดือน', on_time: 'ส่งตรงเวลา (%)', retention: 'คิวใช้งานต่อเนื่อง (%)', satisfied: 'ความพึงพอใจ (%)', gmv: 'ยอดขายอาหารทะเลในเดือน (บาท)', links: 'ผู้รับได้ลิงก์ติดตาม (%)', return_routes: 'เส้นทางเที่ยวกลับที่สำเร็จ', return_trips: 'เที่ยวกลับที่ส่งสำเร็จ', return_fill: 'เที่ยวกลับที่หาแล้วได้งาน (%)', fees: 'ค่าธรรมเนียมคิดถูกต้อง (%)', incidents: 'เหตุข้อมูลข้ามคิว' };
const FOOD = ['fresh_seafood', 'fresh_pork', 'fresh_chicken'];

// ------------------------------------------------------------------ ตัวเลขรายคิว
/** ใบที่ส่งถึงผู้รับแล้ว: ใบส่งของของคิว + กล่องที่ร้านในตลาดฝากคิวส่ง */
const BILLS = (from, to) => `(SELECT count(*)::int FROM logistics.queue_bill b WHERE b.queue_id = q.queue_id AND b.delivered_at >= ${from} AND b.delivered_at < ${to})`; const DROPS = (from, to) => `(SELECT count(*)::int FROM market.queue_drop d WHERE d.queue_id = q.queue_id AND d.status = 'arrived' AND d.arrived_at >= ${from} AND d.arrived_at < ${to})`;
async function byQueue(c, t) {
  return (await c.query(`SELECT q.queue_id, q.queue_no, q.name, q.province, a.open, a.returns, ${BILLS('$2', '$1')} + ${DROPS('$2', '$1')} AS d30, ${BILLS('$3', '$2')} + ${DROPS('$3', '$2')} AS before30, ${BILLS('$4', '$1')} AS month_bills, ${DROPS('$4', '$1')} AS month_drops,
       z.timed, z.on_time, z.left_n, z.told, z.opened, z.shared, z.missed, (SELECT count(*)::int FROM logistics.queue_bill_rating r WHERE r.queue_id = q.queue_id AND r.created_at >= $2 AND r.created_at < $1) AS rated, (SELECT count(*)::int FROM logistics.queue_bill_rating r WHERE r.queue_id = q.queue_id AND r.stars >= 4 AND r.created_at >= $2 AND r.created_at < $1) AS happy,
       (SELECT count(*)::int FROM logistics.queue_customer k WHERE k.queue_id = q.queue_id AND k.created_at < $1) AS joined, k.b_calls, k.b_bills, k.a_calls, k.a_bills
     FROM logistics.truck_queue q JOIN logistics.queue_bill_access a USING (queue_id)
     CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE b.delivered_at >= $2 AND b.delivered_at < $1 AND b.due_to IS NOT NULL)::int AS timed, count(*) FILTER (WHERE b.delivered_at >= $2 AND b.delivered_at < $1 AND b.delivered_at <= b.due_to)::int AS on_time,
         count(*) FILTER (WHERE v.out)::int AS left_n, count(*) FILTER (WHERE v.out AND v.told)::int AS told, count(*) FILTER (WHERE v.out AND NOT v.told AND v.opened)::int AS opened, count(*) FILTER (WHERE v.out AND NOT v.told AND NOT v.opened AND v.shared)::int AS shared, count(*) FILTER (WHERE v.out AND NOT v.told AND NOT v.opened AND NOT v.shared)::int AS missed
        FROM logistics.queue_bill b LEFT JOIN logistics.queue_trip t USING (trip_id) CROSS JOIN LATERAL (SELECT COALESCE(t.departed_at >= $2 AND t.departed_at < $1, false) AS out, EXISTS (SELECT 1 FROM logistics.queue_bill_event e WHERE e.bill_id = b.bill_id AND e.kind = 'notice') AS told,
           EXISTS (SELECT 1 FROM logistics.queue_bill_link l WHERE l.bill_id = b.bill_id AND l.opened_at IS NOT NULL) AS opened, EXISTS (SELECT 1 FROM logistics.queue_bill_link l WHERE l.bill_id = b.bill_id) AS shared) v
        WHERE b.queue_id = q.queue_id AND (b.delivered_at >= $2 OR t.departed_at >= $2)) z
     CROSS JOIN LATERAL (SELECT COALESCE(sum(n.calls) FILTER (WHERE n.phase = 'before'), 0)::int AS b_calls, COALESCE(sum(n.bills) FILTER (WHERE n.phase = 'before'), 0)::int AS b_bills, COALESCE(sum(n.calls) FILTER (WHERE n.phase = 'after'), 0)::int AS a_calls, COALESCE(sum(n.bills) FILTER (WHERE n.phase = 'after'), 0)::int AS a_bills FROM logistics.queue_call_count n WHERE n.queue_id = q.queue_id AND n.on_day < ($1 AT TIME ZONE 'Asia/Bangkok')::date + 1) k
    WHERE q.owner_org_id IS NOT NULL AND NOT procurement.is_demo_org(q.owner_org_id) AND (a.open OR EXISTS (SELECT 1 FROM logistics.queue_bill b WHERE b.queue_id = q.queue_id)) ORDER BY d30 DESC, q.name LIMIT 500`, [t.end, t.d30, t.d60, t.month])).rows;
}
const PEOPLE = `SELECT
   (SELECT count(*)::int FROM (SELECT k.member_id::text AS who FROM logistics.queue_customer k JOIN logistics.queue_bill_access a USING (queue_id) JOIN logistics.truck_queue q USING (queue_id) WHERE k.created_at < $1 AND NOT procurement.is_demo_org(q.owner_org_id)
      UNION SELECT COALESCE((SELECT m.member_id::text FROM membership.member_account m WHERE m.subject_type = s.buyer_type AND m.subject_id = s.buyer_id AND m.relation = 'self' AND m.ended_at IS NULL LIMIT 1), s.buyer_id::text) FROM market.sale s WHERE s.confirmed_at >= $2 AND s.confirmed_at < $1 AND NOT procurement.is_demo_org(s.seller_org_id) AND EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.category_code = ANY($3::text[]))) x) AS buyers,
   (SELECT count(DISTINCT p.org_id)::int FROM market.product p JOIN identity.organization o USING (org_id) WHERE p.category_code = ANY($3::text[]) AND p.status = 'active' AND p.created_at < $1 AND o.kyb_status = 'Verified' AND NOT procurement.is_demo_org(p.org_id)) AS sellers`;

/** as_of = ดูย้อนหลังได้ · เดือน = เดือนของวันนั้นตามเวลาไทย */
async function compute(c, asOf) {
  const day = asOf || ymd(Date.now()); if (!isDate(day) || day > ymd(Date.now())) bad('as_of'); const end = new Date(Math.min(at(day).getTime() + DAY, Date.now())); const p = await program(c); const start = at(p.start_on); const t = { end, d30: new Date(end.getTime() - 30 * DAY), d60: new Date(end.getTime() - 60 * DAY), month: at(`${day.slice(0, 8)}01`) };
  const queues = await byQueue(c, t); const ids = queues.map((q) => q.queue_id); const sum = (k) => queues.reduce((n, q) => n + q[k], 0); const live = queues.filter((q) => q.d30 >= ACTIVE_BILLS); const was = queues.filter((q) => q.before30 >= ACTIVE_BILLS);
  const w = (await c.query(PEOPLE, [end, start, FOOD])).rows[0];
  const v = (await c.query(`SELECT count(DISTINCT COALESCE(t.carrier_vehicle_id::text, regexp_replace(t.plate, '\\s', '', 'g'))) FILTER (WHERE b.delivered_at >= $3)::int AS trucks, count(DISTINCT b.province)::int AS provinces FROM logistics.queue_bill b JOIN logistics.queue_trip t USING (trip_id) WHERE b.queue_id = ANY($1::uuid[]) AND b.delivered_at >= LEAST($2::timestamptz, $3) AND b.delivered_at < $4`, [ids, start, t.d30, end])).rows[0];
  v.provinces = (await c.query(`SELECT count(*)::int AS n FROM (SELECT province FROM logistics.queue_bill WHERE queue_id = ANY($1::uuid[]) AND delivered_at >= $2 AND delivered_at < $3 UNION SELECT s.deliver_to->>'province' FROM market.queue_drop d JOIN market.sale s USING (sale_id) WHERE d.queue_id = ANY($1::uuid[]) AND d.status = 'arrived' AND d.arrived_at >= $2 AND d.arrived_at < $3) x WHERE province IS NOT NULL`, [ids, start, end])).rows[0].n;
  const g = (await c.query(`SELECT COALESCE(sum(round((l.accepted_qty - l.returned_qty) * l.unit_price, 2)), 0)::float8 AS gmv, count(DISTINCT s.sale_id)::int AS sales FROM market.sale s JOIN market.sale_line l USING (sale_id) WHERE s.status = 'completed' AND s.completed_at >= $1 AND s.completed_at < $2 AND l.category_code = 'fresh_seafood' AND NOT procurement.is_demo_org(s.seller_org_id)`, [t.month, end])).rows[0];
  const r = (await c.query(`SELECT count(g.leg_id)::int AS looked, count(x.match_id)::int AS filled, count(x.match_id) FILTER (WHERE j.delivered_at < $3)::int AS done, count(DISTINCT j.origin_province || '>' || j.dest_province) FILTER (WHERE j.delivered_at < $3)::int AS routes FROM logistics.queue_return_leg g JOIN logistics.queue_trip t USING (trip_id) LEFT JOIN logistics.queue_return_match x ON x.leg_id = g.leg_id AND x.state = 'taken' LEFT JOIN procurement.transport_job j ON j.job_id = x.job_id AND j.status <> 'cancelled' WHERE g.queue_id = ANY($1::uuid[]) AND t.status = 'done' AND t.done_at >= $2 AND t.done_at < $3`, [ids, start, end])).rows[0];
  // ค่าธรรมเนียมที่เรียกเก็บจริง ตรงกับ (รับจริง − คืน) × ราคา × อัตราที่ล็อกไว้ตอนสั่ง
  const f = (await c.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE abs(x.want - x.got) < 0.005)::int AS ok FROM (SELECT (SELECT COALESCE(sum(round(round((l.accepted_qty - l.returned_qty) * l.unit_price, 2) * l.fee_percent / 100, 2)), 0) FROM market.sale_line l WHERE l.sale_id = s.sale_id) AS want, (SELECT COALESCE(sum(h.fee_amount), 0) FROM market.fee_charge h WHERE h.sale_id = s.sale_id AND h.status <> 'reversed') AS got FROM market.sale s WHERE s.status = 'completed' AND s.completed_at >= $1 AND s.completed_at < $2 AND NOT procurement.is_demo_org(s.seller_org_id)) x`, [t.month, end])).rows[0];
  const inc = (await c.query('SELECT count(*)::int AS n, count(*) FILTER (WHERE fixed_at IS NULL)::int AS open FROM logistics.queue_incident WHERE found_on >= $1::date AND found_on <= $2::date', [p.start_on, day])).rows[0]; const keep = live.filter((q) => was.includes(q)).length; const told = sum('told') + sum('opened');
  const value = { queues: { n: live.length, of: queues.filter((q) => q.open).length }, buyers: { n: w.buyers }, sellers: { n: w.sellers }, trucks: { n: v.trucks }, provinces: { n: v.provinces }, bills: { n: sum('month_bills') + sum('month_drops'), own: sum('month_bills'), market: sum('month_drops') }, on_time: { n: sum('on_time'), of: sum('timed'), pct: true }, retention: { n: keep, of: was.length, pct: true }, satisfied: { n: sum('happy'), of: sum('rated'), pct: true }, gmv: { n: cents(g.gmv), sales: g.sales, money: true },
    links: { n: told, of: sum('left_n'), pct: true, told: sum('told'), opened: sum('opened'), shared: sum('shared'), missed: sum('missed') }, return_routes: { n: r.routes }, return_trips: { n: r.done }, return_fill: { n: r.filled, of: r.looked, pct: true }, fees: { n: f.ok, of: f.n, pct: true }, incidents: { n: inc.n, open: inc.open, low: true } };
  const targets = (await c.query(`SELECT kpi, to_char(due_on, 'YYYY-MM-DD') AS due_on, target::float8 AS target FROM logistics.queue_target ORDER BY kpi, due_on`)).rows;
  const rows = KPIS.map((k) => { const x = value[k]; const now = x.pct ? pct(x.n, x.of) : x.n; const list = targets.filter((z) => z.kpi === k); const goal = list.find((z) => z.due_on >= day) || list[list.length - 1] || null; return { kpi: k, ...x, value: now, goal: goal && goal.target, due_on: goal && goal.due_on, met: goal && now !== null ? (x.low ? now <= goal.target : now >= goal.target) : null, reach: goal && now !== null && !x.low && goal.target > 0 ? Math.min(100, Math.round((now / goal.target) * 100)) : null }; });
  const calls = (k) => ({ calls: sum(`${k}_calls`), bills: sum(`${k}_bills`), per: sum(`${k}_bills`) ? cents(sum(`${k}_calls`) / sum(`${k}_bills`)) : null });
  return { program: p, as_of: day, from30: ymd(t.d30), month: day.slice(0, 7), rows, calls: { before: calls('b'), after: calls('a') }, targets, queues: queues.map(({ queue_id: _i, b_calls: bc, b_bills: bb, a_calls: ac, a_bills: ab, ...q }) => ({ ...q, active: q.d30 >= ACTIVE_BILLS, calls_before: bb ? cents(bc / bb) : null, calls_after: ab ? cents(ac / ab) : null })) };
}
async function admin(c, q = {}) {
  if (!(await ready(c))) return { ready: false }; const r = await compute(c, str(q.as_of) || null);
  return { ready: true, ...r, incidents: (await c.query(`SELECT incident_id, to_char(found_on, 'YYYY-MM-DD') AS found_on, detail, fixed, fixed_at FROM logistics.queue_incident ORDER BY found_on DESC, created_at DESC LIMIT 100`)).rows, helper: await helper(c), my_shop: await require('./myShop').overview(c) }; // eslint-disable-line global-require
}
const helper = async (c) => ({ ...(await c.query(`SELECT s.helper_open AS open, s.list_ai_open AS ai_open, s.list_ai_daily AS ai_daily, (SELECT count(*)::int FROM market.helper_look WHERE fetched_at > now() - interval '30 days') AS looks, (SELECT count(*)::int FROM market.helper_look WHERE fetched_at > now() - interval '30 days' AND best > 0) AS found, (SELECT count(*)::int FROM market.list_read WHERE kind = 'text' AND created_at > now() - interval '30 days') AS reads FROM market.setting s WHERE id = 1`)).rows[0], ai_ready: require('./aiProvider').configured() }); // eslint-disable-line global-require

// ------------------------------------------------------------------ ส่วนกลางแก้
async function save(c, b, actor) {
  await need(c); const d = (v, f) => { if (!isDate(str(v))) bad(f); return str(v); }; const s = d(b.start_on, 'start_on'); const e = d(b.end_on, 'end_on'); if (e <= s || at(e) - at(s) > 1100 * DAY) bad('end_on');
  const list = Array.isArray(b.targets) ? b.targets : []; if (list.length > 300) bad('targets'); const seen = new Set(); const rows = list.map((x) => { const k = str(x && x.kpi); if (!KPIS.includes(k)) bad('targets'); const due = d(x.due_on, 'due_on'); if (seen.has(`${k}|${due}`)) bad('due_on'); seen.add(`${k}|${due}`); const top = ['on_time', 'retention', 'satisfied', 'links', 'return_fill', 'fees'].includes(k) ? 100 : 1e11; return [k, due, num(x.target, 'target', { min: 0, max: top, dp: 2 })]; });
  await c.query('UPDATE logistics.queue_program SET name = $1, start_on = $2, end_on = $3, updated_by = $4, updated_at = now()', [text(b.name, 'name', 2, 120), s, e, actor]); await c.query('DELETE FROM logistics.queue_target'); for (const r of rows) await c.query('INSERT INTO logistics.queue_target (kpi, due_on, target, updated_by) VALUES ($1, $2, $3, $4)', [...r, actor]); // eslint-disable-line no-await-in-loop
  await M.log(c, { subject: 'setting', id: '1', action: 'queue_targets', detail: { targets: rows.length }, actor }); return admin(c);
}
async function incident(c, id, b, actor) {
  await need(c);
  if (id) { if (!isUuid(id) || !(await c.query('UPDATE logistics.queue_incident SET fixed = $2, fixed_at = now() WHERE incident_id = $1 AND fixed_at IS NULL', [id, text(b.fixed, 'fixed', 3, 500)])).rowCount) fail(404, 'incident_not_found'); return admin(c); }
  if (!isDate(str(b.found_on)) || str(b.found_on) > ymd(Date.now())) bad('found_on'); await c.query('INSERT INTO logistics.queue_incident (found_on, detail, created_by) VALUES ($1, $2, $3)', [str(b.found_on), text(b.detail, 'detail', 3, 500), actor]); return admin(c);
}
async function setHelper(c, yes, actor) { await need(c); if (typeof yes !== 'boolean') bad('open'); await c.query('UPDATE market.setting SET helper_open = $1, updated_by = $2, updated_at = now() WHERE id = 1', [yes, actor]); await M.log(c, { subject: 'setting', id: '1', action: 'helper_open', detail: { open: yes }, actor }); return admin(c); }

// ------------------------------------------------------------------ คิวและผู้รับ
/** คะแนนจากผู้รับ: ลิงก์ถูกตรวจแล้วใน queueBill.js · ให้ได้หลังส่งถึงเท่านั้น */
async function rate(c, b, x) {
  await need(c); if (!['delivered', 'closed'].includes(b.status) || !b.delivered_at) fail(409, 'not_delivered'); const n = num(x.stars, 'stars', { min: 1, max: 5, dp: 0 }); const say = text(x.comment, 'comment', 0, 300) || null; if (say && say.length < 2) bad('comment');
  await c.query('INSERT INTO logistics.queue_bill_rating (bill_id, queue_id, stars, comment) VALUES ($1, $2, $3, $4) ON CONFLICT (bill_id) DO UPDATE SET stars = EXCLUDED.stars, comment = EXCLUDED.comment, updated_at = now()', [b.bill_id, b.queue_id, n, say]); return { stars: n, comment: say };
}
const rateOf = async (c, billId) => ((await ready(c)) ? { can: true, ...((await c.query('SELECT stars, comment FROM logistics.queue_bill_rating WHERE bill_id = $1', [billId])).rows[0] || {}) } : null);
/** รายงานของคิว: คะแนนและจำนวนโทรถามในช่วงที่เลือก */
async function ofReport(c, ids, from, to) {
  if (!(await ready(c)) || !ids.length) return {}; const f = at(from); const z = new Date(at(to).getTime() + DAY); const r = (await c.query('SELECT count(*)::int AS n, count(*) FILTER (WHERE stars >= 4)::int AS good FROM logistics.queue_bill_rating WHERE queue_id = ANY($1::uuid[]) AND created_at >= $2 AND created_at < $3', [ids, f, z])).rows[0];
  const said = (await c.query('SELECT r.stars, r.comment, b.bill_no, r.created_at FROM logistics.queue_bill_rating r JOIN logistics.queue_bill b USING (bill_id) WHERE r.queue_id = ANY($1::uuid[]) AND r.created_at >= $2 AND r.created_at < $3 AND (r.comment IS NOT NULL OR r.stars <= 3) ORDER BY r.stars, r.created_at DESC LIMIT 30', [ids, f, z])).rows;
  const n = (await c.query('SELECT phase, sum(calls)::int AS calls, sum(bills)::int AS bills, count(*)::int AS days FROM logistics.queue_call_count WHERE queue_id = ANY($1::uuid[]) GROUP BY phase', [ids])).rows; const p = (k) => { const x = n.find((y) => y.phase === k); return x ? { ...x, per: cents(x.calls / x.bills) } : null; }; return { rating: { ...r, percent: pct(r.good, r.n), said }, calls: { before: p('before'), after: p('after') } };
}
async function saveCalls(c, queue, b, actor) {
  await need(c); const day = str(b.on_day); if (!isDate(day) || day > ymd(Date.now())) bad('on_day'); const phase = str(b.phase); if (!['before', 'after'].includes(phase)) bad('phase'); const calls = num(b.calls, 'calls', { min: 0, max: 1e5, dp: 0 });
  // หลังใช้ระบบ: ใบของวันนั้นนับจากรถที่ออกจริง ไม่ให้พิมพ์เอง
  const bills = phase === 'before' ? num(b.bills, 'bills', { min: 1, max: 1e5, dp: 0 }) : (await c.query('SELECT count(*)::int AS n FROM logistics.queue_bill b JOIN logistics.queue_trip t USING (trip_id) WHERE b.queue_id = $1 AND t.departed_at >= $2 AND t.departed_at < $3', [queue.queue_id, at(day), new Date(at(day).getTime() + DAY)])).rows[0].n; if (!bills) fail(409, 'no_bills_that_day');
  await c.query('INSERT INTO logistics.queue_call_count (queue_id, on_day, phase, calls, bills, updated_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (queue_id, on_day) DO UPDATE SET phase = EXCLUDED.phase, calls = EXCLUDED.calls, bills = EXCLUDED.bills, updated_by = EXCLUDED.updated_by, updated_at = now()', [queue.queue_id, day, phase, calls, bills, actor]); return { ok: true, bills };
}
module.exports = { ready, KPIS, NAME, compute, admin, save, incident, setHelper, rate, rateOf, ofReport, saveCalls };
