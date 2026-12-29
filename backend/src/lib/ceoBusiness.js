/**
 * บริหารธุรกิจจังหวัดในพอร์ทัล CEO (ช่วง 1 grant_ceo_business_cb1.sql · ผูกคิวและจัดรถ ช่วง 2 lib/ceoDispatch.js · CEO Business Portal SDS v1.0)
 *   รวมงานจากของเดิม: จุดลงสินค้าและรถ (lib/marketLanding.js) คำสั่งซื้อของตู้ (market.sale) และคิวรถ (logistics.truck_queue) — ไม่เก็บออเดอร์ สต๊อก หรือเงินซ้ำ
 *   ขอบเขตเดียวกับหน้าลงสินค้า: เฉพาะจุดของ CEO รายนี้ และผู้ประสานงานเห็นเฉพาะตลาดของตน · ไม่ส่งราคา ยอดเงิน และเบอร์คนขับในคิว
 *   ยอดขาดคิดรายสินค้า = ยอดที่จอง − ของที่นับแล้วและกันไว้ให้คำสั่งซื้อนั้น (market.sale_alloc) ต่ำสุดศูนย์ · ผู้ซื้อยืนยันยอดใหม่แล้วใช้ยอดที่ยืนยันแทนยอดจอง
 */
const M = require('./marketCore');
const L = require('./marketLanding');
const PV = require('./provincial');
const WN = require('./workNotify');
const D = require('./ceoDispatch');

const { fail, bad, str, text, isUuid } = M; const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const { FROM, SEEN, mineAt, only } = L.scopeSql;
const ready = async (c) => (await c.query(`SELECT to_regclass('provincial.biz_request') IS NOT NULL AS ok`)).rows[0].ok && L.ready(c);
const enabled = async (c, orgId) => (await ready(c)) && (await c.query('SELECT 1 FROM provincial.biz_org WHERE org_id = $1 AND enabled', [orgId])).rowCount > 0;
const need = async (c, org) => { if (!(await ready(c))) fail(503, 'business_not_ready'); if (!(await enabled(c, org.org_id))) fail(404, 'business_not_enabled'); };
const has = (org, ...p) => p.some((x) => org.me.perms.includes(x));
const DATE = /^\d{4}-\d{2}-\d{2}$/; const day = (v) => new Date(+new Date(v) + 7 * 3600e3).toISOString().slice(0, 10);

/** จังหวัดและจุดที่ขอดู ต้องเป็นของ CEO รายนี้ (404 ไม่ใช่ 403 — 403 ทำให้พอร์ทัลออกจากระบบ) */
async function area(c, org, q) {
  const code = str(q.province); const live = (await PV.territories(c, org.org_id)).filter((t) => PV.LIVE.includes(t.status));
  if (code && !live.some((t) => t.province_code === code)) fail(404, 'province_not_assigned');
  const sites = has(org, 'dock', 'view') ? (await L.sites(c, org)).filter((s) => !code || s.province_code === code) : []; const id = str(q.site_id);
  if (id && !sites.some((s) => s.site_id === id)) fail(404, 'site_not_found');
  const names = (code ? live.filter((t) => t.province_code === code) : live).map((t) => t.province_name_th);
  return { province: code || null, site: id || null, sites, names };
}

// ------------------------------------------------------------------ คำสั่งซื้อที่จุดลงสินค้า
/** ข้อที่ยังทำให้จัดรถหรือส่งมอบไม่ได้ เรียงตามลำดับที่ต้องแก้ก่อน */
function check(o) {
  const b = [];
  if (o.landing_status !== 'accepted') b.push('landing_not_accepted'); if (!o.opened) b.push('not_opened'); if (o.paused) b.push('paused'); if (o.changing) b.push('change_open'); if (o.status !== 'confirmed' && o.status !== 'completed') b.push('seller_not_confirmed');
  if (o.lines.some((l) => l.short > 0)) b.push('short'); if (o.lines.some((l) => l.checking)) b.push('checking'); if (o.opened && (!o.counted || o.ask)) b.push('buyer_not_confirmed'); return b;
}
const stateOf = (o, b) => {
  if (o.status === 'completed' || o.lines.every((l) => l.left <= 0)) return 'handed'; if (b.includes('landing_not_accepted') || b.includes('not_opened')) return 'coming'; if (b.includes('paused') || b.includes('change_open')) return 'hold';
  if (b.includes('short')) return 'short'; if (b.includes('checking')) return 'checking'; if (b.length) return 'confirm'; if (o.truck || o.in_round) return 'truck'; if (o.mode !== 'pickup') return o.offer && o.offer.status === 'sent' ? 'asked' : 'dispatch'; return o.paid ? 'pickup' : 'pay';
};
const STATES = ['short', 'confirm', 'dispatch', 'asked', 'pickup', 'pay', 'truck', 'hold', 'checking', 'coming', 'handed'];
async function all(c, org, a, date = null, saleId = null) {
  const rows = (await c.query(`SELECT x.sale_id, x.sale_no, x.status, x.buyer_name, x.mode, x.ask, x.ask_until, x.count_ok_at IS NOT NULL AS counted, x.created_at, x.version, x.slot_from, x.slot_to, x.deliver_to->>'province' AS to_province, x.pay_when = 'after' OR w.balance <= 0 AS paid,
      t.tail_id, t.title, t.container_no AS truck_no, t.status AS tail_status, t.eta, t.arrived_at, t.opened_at IS NOT NULL AS opened, t.paused_at IS NOT NULL AS paused, l.status AS landing_status, l.spot, s.site_id, s.name AS site, m.full_name AS member, o.org_name AS seller, (SELECT b.contact_phone FROM market.branch b WHERE b.branch_id = t.branch_id) AS seller_phone,
      EXISTS (SELECT 1 FROM market.ship_sale g WHERE g.sale_id = x.sale_id AND g.active) AS in_round, EXISTS (SELECT 1 FROM market.sale_change h WHERE h.sale_id = x.sale_id AND h.status IN ('open', 'escalated')) AS changing,
      (SELECT json_agg(json_build_object('line_id', n.line_id, 'name', n.name, 'unit', n.unit, 'kg', n.weight_kg, 'qty', n.qty, 'dropped', n.dropped_qty, 'moving', n.moving_qty, 'accepted', n.accepted_qty,
          'agreed', COALESCE((SELECT sum((e->>'qty')::numeric) FROM market.sale_change h, jsonb_array_elements(COALESCE(h.agreed, '[]')) e WHERE h.sale_id = x.sale_id AND h.kind = 'drop' AND h.status NOT IN ('open', 'escalated') AND e->>'line_id' = n.line_id::text), 0),
          'held', COALESCE((SELECT sum(q.qty) FROM market.sale_alloc q WHERE q.line_id = n.line_id), 0), 'checking', EXISTS (SELECT 1 FROM market.sale_alloc q JOIN market.lot z USING (lot_id) WHERE q.line_id = n.line_id AND q.qty > 0 AND z.status <> 'ok')) ORDER BY n.name) FROM market.sale_line n WHERE n.sale_id = x.sale_id) AS lines
     FROM ${FROM} JOIN market.sale x ON x.tail_id = t.tail_id AND x.status IN ('placed', 'priced', 'confirmed', 'completed') JOIN market.v_sale_money w ON w.sale_id = x.sale_id
    WHERE ${SEEN} AND ${mineAt('$2')} AND ($3::text IS NULL OR s.province_code = $3) AND ($4::uuid IS NULL OR s.site_id = $4) AND t.status IN ('open', 'arrived', 'selling', 'closed') AND (t.status <> 'closed' OR t.closed_at > now() - interval '30 days')
      AND ($5::date IS NULL OR (COALESCE(t.arrived_at, t.eta) AT TIME ZONE 'Asia/Bangkok')::date = $5) AND ($6::uuid IS NULL OR x.sale_id = $6) ORDER BY COALESCE(t.arrived_at, t.eta), x.created_at, x.sale_id LIMIT 2000`, [org.org_id, only(org), a.province, a.site, date, saleId])).rows;
  const ids = rows.map((r) => r.sale_id); const jobs = new Map(); const offers = await D.latest(c, ids, org.org_id); const linked = new Set((await D.links(c, org, a)).filter((k) => k.usable).map((k) => k.site_id));
  if (ids.length) for (const j of (await c.query(`SELECT x.id AS sale_id, j.job_no, j.status FROM unnest($1::uuid[]) x(id) JOIN LATERAL (SELECT j.job_no, j.status, j.created_at FROM procurement.transport_job j WHERE j.status <> 'cancelled' AND ((j.source_type = 'market' AND j.source_ref LIKE x.id::text || ':%') OR j.job_id IN (SELECT d.job_id FROM market.ship_sale g JOIN market.ship_load d USING (load_id) WHERE g.sale_id = x.id AND g.active)) ORDER BY j.created_at DESC LIMIT 1) j ON true`, [ids])).rows) jobs.set(j.sale_id, { job_no: j.job_no, status: j.status });
  return rows.map((r) => {
    const lines = (r.lines || []).map((n) => { const v = (k) => Number(n[k] || 0); const net = r3(v('qty') - v('dropped')); const want = r.counted ? net : r3(v('qty') - v('agreed')); const got = r.opened ? r3(v('held') + v('moving') + v('accepted')) : null;
      return { line_id: n.line_id, name: n.name, unit: n.unit, booked: want, ready: got, short: got === null ? 0 : Math.max(0, r3(want - got)), left: r3(net - v('moving') - v('accepted')), sent: r3(v('moving') + v('accepted')), checking: r.opened && n.checking, kg: n.kg === null ? null : Number(n.kg) }; });
    const o = { ...r, lines, truck: jobs.get(r.sale_id) || null, offer: offers.get(r.sale_id) || null }; const blockers = check(o); const state = stateOf(o, blockers);
    const hand = o.landing_status === 'accepted' && o.tail_status === 'selling' && !blockers.length && !o.in_round && o.paid && lines.some((l) => l.left > 0); if (!o.paid && state !== 'coming' && state !== 'handed') blockers.push('not_paid');
    const kg = lines.every((l) => l.kg !== null) ? r3(lines.reduce((s, l) => s + l.booked * l.kg, 0)) : null;
    return { ...o, lines: lines.map(({ kg: _k, ...l }) => l), kg, short_qty: r3(lines.reduce((s, l) => s + l.short, 0)), state, blockers, allowed_actions: [...(hand ? ['hand'] : []), ...(state === 'dispatch' && linked.has(o.site_id) ? ['dispatch'] : []), 'open'] };
  });
}
async function orders(c, org, q) {
  const a = await area(c, org, q); const date = str(q.date); if (date && (!DATE.test(date) || Number.isNaN(+new Date(date)))) bad('date'); const st = str(q.status); if (st && !STATES.includes(st)) bad('status'); const from = Number(str(q.cursor) || 0); if (!Number.isInteger(from) || from < 0) bad('cursor');
  const list = await all(c, org, a, date || null); const counts = Object.fromEntries(STATES.map((k) => [k, list.filter((o) => o.state === k).length])); const pick = st ? list.filter((o) => o.state === st) : list.filter((o) => o.state !== 'handed');
  return { now: new Date(), counts, orders: pick.slice(from, from + 50), total: pick.length, next_cursor: pick.length > from + 50 ? String(from + 50) : null };
}

// ------------------------------------------------------------------ งานวันนี้
async function today(c, org, q) {
  const a = await area(c, org, q); const date = str(q.date) || day(new Date()); if (!DATE.test(date) || Number.isNaN(+new Date(date))) bad('date'); const at = new Set(a.sites.map((s) => s.site_id));
  // งานที่ค้างจากวันก่อนยังต้องทำ จึงตัดเฉพาะรถที่จะมาหลังวันที่เลือก
  const cars = (await L.list(c, org, 'now')).filter((t) => at.has(t.site_id) && (!a.site || t.site_id === a.site)); const due = cars.filter((t) => t.landing_status === 'asked' || t.status !== 'open' || day(t.driver_eta || t.eta) <= date); const sale = (await all(c, org, a)).filter((o) => due.some((t) => t.tail_id === o.tail_id)); const n = (f) => sale.filter(f).length;
  const jobs = due.map((t) => {
    const own = sale.filter((o) => o.tail_id === t.tail_id); const k = (s) => own.filter((o) => o.state === s).length; const hand = own.filter((o) => o.allowed_actions.includes('hand')).length; const lack = own.filter((o) => o.state === 'short');
    const next = t.landing_status === 'asked' ? 'accept' : t.paused ? 'paused' : t.status === 'open' ? (t.late ? 'late' : 'wait') : t.status === 'arrived' ? 'open' : lack.length ? 'short' : hand ? 'hand' : k('confirm') ? 'confirm' : k('dispatch') ? 'dispatch' : k('asked') ? 'asked' : k('pay') ? 'pay' : k('truck') ? 'truck' : 'watch';
    return { tail_id: t.tail_id, landing_no: t.landing_no, title: t.title, truck_no: t.truck_no, at: t.arrived_at || t.driver_eta || t.eta, arrived: Boolean(t.arrived_at), site_id: t.site_id, site: t.site, spot: t.spot, member: t.member, seller: t.seller, orders: own.length, next, count: { short: lack.length, hand, confirm: k('confirm'), dispatch: k('dispatch'), asked: k('asked'), pay: k('pay') }, short: lack.flatMap((o) => o.lines.filter((l) => l.short > 0).map((l) => ({ name: l.name, qty: l.short, unit: l.unit }))) };
  });
  const RANK = ['accept', 'paused', 'open', 'late', 'short', 'hand', 'dispatch', 'confirm', 'asked', 'pay', 'wait', 'truck', 'watch'];
  return { now: new Date(), date, counts: { accept: due.filter((t) => t.landing_status === 'asked').length, coming: due.filter((t) => t.landing_status === 'accepted' && t.status === 'open').length, open: due.filter((t) => t.status === 'arrived').length, short: n((o) => o.state === 'short'), confirm: n((o) => o.state === 'confirm'), dispatch: n((o) => o.state === 'dispatch'), asked: n((o) => o.state === 'asked'), pickup: n((o) => o.state === 'pickup') },
    jobs: jobs.sort((x, y) => RANK.indexOf(x.next) - RANK.indexOf(y.next) || new Date(x.at) - new Date(y.at)), later: cars.length - due.length };
}

// ------------------------------------------------------------------ ตรวจรับสินค้า
/** ผลนับทุกครั้งของรถที่กำลังดำเนินการ (และที่จบใน 30 วันเมื่อ done) · ครั้งก่อนหน้ายังอยู่ในประวัติ */
async function checks(c, org, q) {
  const a = await area(c, org, q); const done = str(q.state) === 'done'; const at = new Set(a.sites.map((s) => s.site_id)); const cars = (await L.list(c, org, done ? 'done' : 'now')).filter((t) => at.has(t.site_id) && (!a.site || t.site_id === a.site) && t.landing_status === 'accepted' && (!done || t.opened_at)); const ids = cars.map((t) => t.tail_id); if (!ids.length) return { now: new Date(), landings: [] };
  const lines = (await c.query(`SELECT n.tail_id, p.name, p.unit, n.declared_qty::float8 AS declared, n.actual_qty::float8 AS actual, n.damaged_qty::float8 AS damaged, g.grades FROM market.tail_line n JOIN market.product p USING (product_id) LEFT JOIN market.landing_grade g USING (tail_line_id) WHERE n.tail_id = ANY($1::uuid[]) ORDER BY p.name`, [ids])).rows;
  const log = (await c.query(`SELECT g.subject_id AS tail_id, g.action, g.detail->>'product' AS product, (g.detail->>'actual')::float8 AS actual, (g.detail->>'damaged')::float8 AS damaged, g.detail->>'reason' AS reason, g.created_at, COALESCE(m.full_name, CASE WHEN g.actor LIKE 'dock:%' THEN 'ทีมลงสินค้า' WHEN g.actor LIKE 'org:%' THEN 'ผู้ขาย' ELSE 'ระบบ' END) AS by FROM market.log g LEFT JOIN identity.organization_member m ON g.actor = 'staff:' || m.member_id::text WHERE g.subject = 'tail' AND g.subject_id = ANY($1::text[]) AND g.action IN ('opened', 'recounted', 'paused', 'resumed') ORDER BY g.created_at`, [ids])).rows;
  const pics = (await c.query(`SELECT tail_id, count(*)::int AS n FROM market.tail_file WHERE tail_id = ANY($1::uuid[]) AND step IN ('open', 'recount') GROUP BY 1`, [ids])).rows; const sale = done ? [] : await all(c, org, a);
  return { now: new Date(), landings: cars.map((t) => { const own = lines.filter((l) => l.tail_id === t.tail_id).map(({ tail_id: _t, ...l }) => ({ ...l, diff: l.actual === null ? null : r3(l.actual - l.damaged - l.declared) })); const lack = sale.filter((o) => o.tail_id === t.tail_id && o.short_qty > 0);
    const step = t.paused ? 'paused' : t.status === 'open' ? 'coming' : t.status === 'arrived' ? 'open' : lack.length || (t.status === 'selling' && sale.some((o) => o.tail_id === t.tail_id && o.state === 'confirm')) ? 'mismatch' : t.status === 'selling' ? 'ready' : 'done';
    return { tail_id: t.tail_id, landing_no: t.landing_no, title: t.title, truck_no: t.truck_no, seller: t.seller, site: t.site, spot: t.spot, member: t.member, eta: t.driver_eta || t.eta, arrived_at: t.arrived_at, opened_at: t.opened_at, late: t.late, paused_reason: t.paused ? t.paused_reason : null, step, lines: own, photos: (pics.find((p) => p.tail_id === t.tail_id) || { n: 0 }).n, short_orders: lack.length, history: log.filter((g) => g.tail_id === t.tail_id).map(({ tail_id: _t, ...g }) => g) }; }) };
}

// ------------------------------------------------------------------ คิวรถในจังหวัด
const CAR = `m.queue_id = q.queue_id AND m.status = 'active' AND m.state <> 'expired'`; const cnt = (w) => `(SELECT count(*)::int FROM logistics.v_truck_queue_member m WHERE ${CAR} AND ${w})`;
const queues = async (c, org, a) => (a.names.length ? (await c.query(`SELECT q.queue_id, q.queue_no, q.name, q.hub_name, q.province, q.dest_provinces, q.vehicle_classes, q.open_days, to_char(q.open_from, 'HH24:MI') AS open_from, to_char(q.open_to, 'HH24:MI') AS open_to, q.status, COALESCE(w.org_name, 'AgroLink') AS owner_name, q.owner_org_id = $2 AS mine,
     ${cnt(`m.member_type <> 'backup'`)} AS regular, ${cnt(`m.member_type <> 'backup' AND m.ready_now`)} AS regular_ready, ${cnt(`m.member_type = 'backup'`)} AS backup, ${cnt(`m.member_type = 'backup' AND m.ready_now`)} AS backup_ready
   FROM logistics.truck_queue q LEFT JOIN identity.organization w ON w.org_id = q.owner_org_id WHERE q.province = ANY($1::text[]) AND (q.status IN ('active', 'paused') OR (q.owner_org_id = $2 AND q.status = 'pending')) AND procurement.is_demo_org(q.owner_org_id) = procurement.is_demo_org($2) ORDER BY (q.owner_org_id = $2) DESC NULLS LAST, q.status, q.name LIMIT 100`, [a.names, org.org_id])).rows.map((q) => ({ ...q, mine: q.mine === true })) : []);
/** รถในคิวของตน เรียงตามที่ระบบเสนองาน: รถประจำก่อน รถสำรองทีหลัง */
async function trucks(c, org, q) {
  const id = str(q.queue_id); if (!isUuid(id) || !(await c.query('SELECT 1 FROM logistics.truck_queue WHERE queue_id = $1 AND owner_org_id = $2', [id, org.org_id])).rowCount) fail(404, 'queue_not_found');
  return { now: new Date(), trucks: (await c.query(`SELECT m.member_id, m.member_type, m.state, m.busy_now, m.ready_now, v.license_plate, v.plate_province, v.wheel_class, v.capacity_ton::float8 AS capacity_ton, v.is_refrigerated, v.review_status, o.org_name AS carrier, (SELECT max(upper(b.period)) FROM logistics.resource_booking b WHERE b.resource_type = 'vehicle' AND b.resource_key = m.resource_key AND b.status = 'active' AND b.period @> now()) AS busy_until
     FROM logistics.v_truck_queue_member m JOIN logistics.carrier_vehicle v USING (carrier_vehicle_id) JOIN identity.organization o ON o.org_id = m.org_id WHERE m.queue_id = $1 AND m.status = 'active' AND m.state <> 'expired' ORDER BY (m.member_type = 'backup'), NOT m.ready_now, m.priority, m.accepting_since, m.member_id LIMIT 300`, [id])).rows };
}

// ------------------------------------------------------------------ สิทธิ์และคำขอ
const role = async (c, id, types) => (await c.query(`SELECT 1 FROM identity.organization_role WHERE org_id = $1 AND role_type = ANY($2::text[]) AND status = 'Verified'`, [id, types])).rowCount > 0;
const R_COLS = `r.request_id, r.request_no, r.capability, r.site_id, s.name AS site, r.reason, r.status, r.note, r.created_at, r.reviewed_at`; const R_FROM = 'provincial.biz_request r LEFT JOIN market.landing_site s USING (site_id)';
async function requests(c, org) { return (await c.query(`SELECT ${R_COLS} FROM ${R_FROM} WHERE r.org_id = $1 ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 20`, [org.org_id])).rows; }
async function context(c, org, q) {
  if (!(await enabled(c, org.org_id))) return { enabled: false }; const a = await area(c, org, q); const owner = org.me.kind === 'owner'; const [sell, own] = [await role(c, org.org_id, ['InputSupplier']), await role(c, org.org_id, ['Logistics', 'Cooperative'])]; const asks = has(org, 'dock_manage') ? await requests(c, org) : []; const list = has(org, 'view', 'dock') ? await queues(c, org, a) : []; const on = await D.ready(c); const links = on && has(org, 'dock') ? await D.links(c, org, a) : [];
  const invited = (await c.query('SELECT 1 FROM provincial.referral WHERE agent_org_id = $1 LIMIT 1', [org.org_id])).rowCount > 0;
  return { enabled: true, now: new Date(), org_name: org.org_name, sites: a.sites.map((s) => ({ site_id: s.site_id, name: s.name, province_code: s.province_code, status: s.status, spots: s.spots, members: s.members.length })), queues: list, links, requests: asks,
    can: { orders: has(org, 'dock'), qc: has(org, 'dock'), site: has(org, 'dock_manage'), ask: has(org, 'dock_manage'), revenue: has(org, 'revenue'), invite: has(org, 'invite'), link: on && has(org, 'dock_manage'), sell, queue: own && owner, queue_role: own },
    steps: { site: a.sites.some((s) => s.status === 'open'), team: a.sites.some((s) => s.members.length), invite: invited, queue: list.some((x) => x.status === 'active'), ...(on ? { link: links.some((k) => k.usable) } : {}) } };
}
async function ask(c, org, b) {
  const cap = str(b.capability); if (!['sell', 'queue'].includes(cap)) bad('capability'); const why = text(b.reason, 'reason', 3, 500); const a = await area(c, org, { site_id: b.site_id }); if (cap === 'sell' && await role(c, org.org_id, ['InputSupplier'])) fail(409, 'already_allowed');
  const old = (await c.query(`SELECT request_id FROM provincial.biz_request WHERE org_id = $1 AND capability = $2 AND site_id IS NOT DISTINCT FROM $3::uuid AND status = 'pending'`, [org.org_id, cap, a.site])).rows[0];
  if (!old) await c.query(`INSERT INTO provincial.biz_request (org_id, capability, site_id, reason, requested_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [org.org_id, cap, a.site, why, org.me.label]); return { requests: await requests(c, org), repeated: Boolean(old) };
}
async function cancel(c, org, id) { if (!isUuid(id) || !(await c.query(`UPDATE provincial.biz_request SET status = 'cancelled' WHERE request_id = $1 AND org_id = $2 AND status = 'pending'`, [id, org.org_id])).rowCount) fail(404, 'request_not_found'); return { requests: await requests(c, org) }; }

// ------------------------------------------------------------------ ส่วนกลาง
async function admin(c) {
  if (!(await ready(c))) return { ready: false };
  return { ready: true, orgs: (await c.query(`SELECT o.org_id, o.org_name, COALESCE(b.enabled, false) AS enabled, b.updated_at, array_agg(DISTINCT t.province_code) AS provinces, (SELECT count(*)::int FROM market.landing_site s JOIN provincial.territory y ON y.province_code = s.province_code AND y.agent_org_id = o.org_id AND y.status IN ('pilot', 'active') AND (y.shared_from IS NULL OR y.territory_id = s.territory_id) WHERE s.status = 'open') AS sites
       FROM provincial.territory t JOIN identity.organization o ON o.org_id = t.agent_org_id LEFT JOIN provincial.biz_org b ON b.org_id = o.org_id WHERE t.status IN ('pilot', 'active') OR b.enabled GROUP BY o.org_id, b.org_id ORDER BY COALESCE(b.enabled, false) DESC, o.org_name`)).rows,
    names: Object.fromEntries((await c.query('SELECT province_code, province_name_th FROM registry.province')).rows.map((p) => [p.province_code, p.province_name_th])),
    links: await D.forAdmin(c), requests: (await c.query(`SELECT ${R_COLS}, o.org_name, r.reviewed_by FROM ${R_FROM} JOIN identity.organization o USING (org_id) WHERE r.status = 'pending' OR r.reviewed_at > now() - interval '30 days' ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 100`)).rows };
}
async function setOrg(c, id, b, actor) {
  if (!(await ready(c))) fail(503, 'business_not_ready'); if (typeof b.enabled !== 'boolean') bad('enabled'); if (!isUuid(id) || !(await role(c, id, ['ProvincialAgent']))) fail(404, 'org_not_found');
  await c.query('INSERT INTO provincial.biz_org (org_id, enabled, updated_by) VALUES ($1, $2, $3) ON CONFLICT (org_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()', [id, b.enabled, actor]); return admin(c);
}
async function decide(c, id, b, actor) {
  if (!(await ready(c))) fail(503, 'business_not_ready'); if (typeof b.ok !== 'boolean') bad('ok'); const note = text(b.note, 'note', 3, 500); const r = isUuid(id) ? (await c.query('SELECT * FROM provincial.biz_request WHERE request_id = $1 FOR UPDATE', [id])).rows[0] : null; if (!r) fail(404, 'request_not_found'); if (r.status !== 'pending') fail(409, 'request_closed');
  await c.query(`UPDATE provincial.biz_request SET status = $2, note = $3, reviewed_by = $4, reviewed_at = now() WHERE request_id = $1`, [id, b.ok ? 'approved' : 'rejected', note, actor]);
  await WN.add(c, { org: r.org_id }, { kind: 'ceo_business', id: r.request_id }, b.ok ? 'ทีมงานอนุมัติคำขอแล้ว' : 'ทีมงานไม่อนุมัติคำขอ', `${r.request_no} ${r.capability === 'sell' ? 'ขายสินค้าเอง' : 'ให้ส่วนกลางจัดคิวรถ'} — ${note}`.slice(0, 500), '/agent/dashboard.html?tab=biz'); return admin(c);
}
module.exports = { ready, enabled, need, has, area, all, STATES, orders, today, checks, trucks, context, ask, cancel, admin, setOrg, decide, stateOf, check };
