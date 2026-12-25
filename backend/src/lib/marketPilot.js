/**
 * นำร่องทีละกลุ่ม (จัดซื้ออัจฉริยะ ช่วง 4 · grant_market_sourcing_sp4.sql · SDS จัดซื้อและขนส่ง V1.1 Phase 4)
 *   สวิตช์ market.setting: sourcing_open = เปิดเมนูรายการซื้อ · sourcing_pilot = เปิดเฉพาะผู้ซื้อในกลุ่มนำร่องที่ status = open
 *   pilotFor()   กลุ่มที่ใช้กับผู้ซื้อและจังหวัดปลายทางนี้ (กลุ่มที่ระบุปลายทางมาก่อน) · ผูกกับรายการซื้อเพื่อวัดผล
 *   readiness()  ตรวจจากข้อมูลจริงในระบบ: must ที่ยังไม่ผ่าน และเรื่องที่ต้องมีคนอนุมัติ ทำให้เปิดกลุ่มไม่ได้
 *   results()    วัดจากรายการซื้อของกลุ่มเท่านั้น · stuck() งานที่ค้างตอนนี้
 * ไม่มีการเปิดเอง อนุมัติเอง หรือหักเงิน
 */
const M = require('./marketCore');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, text, isUuid } = M;
const ready = async (c) => (await c.query(`SELECT to_regclass('market.pilot') IS NOT NULL AS ok`)).rows[0].ok;
/** เรื่องที่ SDS กำหนดให้ผู้รับผิดชอบอนุมัติก่อนใช้งาน */
const APPROVE = ['fee', 'yard', 'hold', 'refund', 'qc', 'temp'];
/** ทดลองกับของจริงตาม UAT 01–28 (จัดกลุ่ม) */
const TRY = ['match', 'privacy', 'expired', 'freight', 'truck', 'oversell', 'money', 'tail', 'track'];
const names = (l) => l.map((p) => TH_PROVINCE_NAME[p]);

// ------------------------------------------------------------------ สิทธิ์ใช้
const OPEN = `FROM market.pilot p JOIN market.pilot_buyer b USING (pilot_id) WHERE p.status = 'open' AND b.buyer_type = $1 AND b.buyer_id = $2`;
const allowed = async (c, me) => (await ready(c)) && (await c.query(`SELECT 1 ${OPEN} LIMIT 1`, [me.type, me.id])).rowCount > 0;
const pilotFor = async (c, me, province) => ((await ready(c)) ? (await c.query(`SELECT p.pilot_id, p.name ${OPEN} AND (p.dests = '{}' OR $3 = ANY(p.dests)) ORDER BY (p.dests = '{}'), p.opened_at, p.pilot_id LIMIT 1`, [me.type, me.id, province])).rows[0] || null : null);
/** ผูกรายการกับกลุ่ม · only = เปิดเฉพาะกลุ่มนำร่อง ปลายทางนอกกลุ่มสร้างไม่ได้ */
async function stamp(c, me, listId, province, only) {
  if (!(await ready(c))) return; const p = await pilotFor(c, me, province);
  if (!p && only) { const d = (await c.query(`SELECT DISTINCT unnest(p.dests) AS d ${OPEN}`, [me.type, me.id])).rows.map((r) => TH_PROVINCE_NAME[r.d]).sort((x, y) => x.localeCompare(y, 'th')); fail(409, 'pilot_area', { provinces: d }); }
  await c.query('UPDATE market.buy_list SET pilot_id = $2 WHERE list_id = $1', [listId, p ? p.pilot_id : null]);
}

// ------------------------------------------------------------------ จัดการกลุ่ม
const COLS = `p.pilot_id, p.name, p.origins, p.dests, p.status, p.note, p.opened_at, p.ended_at, p.created_by, p.updated_at`;
async function pilotOf(c, id, lock) { return (isUuid(id) && (await ready(c)) ? (await c.query(`SELECT ${COLS} FROM market.pilot p WHERE pilot_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0] : null) || fail(404, 'pilot_not_found'); }
const list = async (c) => (await c.query(`SELECT ${COLS}, (SELECT count(*)::int FROM market.pilot_buyer b WHERE b.pilot_id = p.pilot_id) AS buyers, (SELECT count(*)::int FROM market.buy_list l WHERE l.pilot_id = p.pilot_id) AS lists, (SELECT count(*)::int FROM market.buy_list l WHERE l.pilot_id = p.pilot_id AND l.status = 'ordered') AS ordered FROM market.pilot p ORDER BY array_position(ARRAY['open', 'paused', 'draft', 'ended'], p.status), p.created_at, p.name`)).rows;
const log = (c, id, action, by, detail = {}) => M.log(c, { subject: 'pilot', id, action, detail, actor: by });
async function save(c, id, b, by) {
  if (!(await ready(c))) fail(503, 'not_ready_yet'); const old = id ? await pilotOf(c, id, true) : null; if (old && old.status === 'ended') fail(409, 'pilot_ended');
  const prov = (k) => { const v = Array.isArray(b[k]) ? [...new Set(b[k].map(str))] : bad(k); if (v.some((p) => !TH_PROVINCE_NAME[p])) bad(k); return v; }; const v = [text(b.name, 'name', 2, 100), prov('origins'), prov('dests'), text(b.note, 'note', 0, 500)];
  const r = old ? await c.query('UPDATE market.pilot SET name = $1, origins = $2, dests = $3, note = $4, updated_at = now() WHERE pilot_id = $5 RETURNING pilot_id', [...v, id]) : await c.query('INSERT INTO market.pilot (name, origins, dests, note, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING pilot_id', [...v, by]);
  await log(c, r.rows[0].pilot_id, old ? 'updated' : 'created', by, { name: v[0], origins: v[1], dests: v[2] }); return r.rows[0].pilot_id;
}
const NEXT = { open: ['draft', 'paused'], pause: ['open'], end: ['open', 'paused'] }; const TO = { open: 'open', pause: 'paused', end: 'ended' };
async function step(c, id, act, by) {
  const p = await pilotOf(c, id, true); if (!NEXT[act]) bad('action'); if (!NEXT[act].includes(p.status)) fail(409, 'wrong_status', { status: p.status });
  if (act === 'open') { const r = await readiness(c, p); if (r.missing.length) fail(409, 'pilot_not_ready', { missing: r.missing }); }
  await c.query(`UPDATE market.pilot SET status = $2, opened_at = CASE WHEN $2 = 'open' THEN COALESCE(opened_at, now()) ELSE opened_at END, ended_at = CASE WHEN $2 = 'ended' THEN now() END, updated_at = now() WHERE pilot_id = $1`, [id, TO[act]]); await log(c, id, act, by, { name: p.name });
}
async function check(c, id, key, b, by) {
  await pilotOf(c, id, true); if (![...APPROVE, ...TRY].includes(key)) fail(404, 'check_not_found'); const state = str(b.state); const note = text(b.note, 'note', 0, 500);
  if (!state) await c.query('DELETE FROM market.pilot_check WHERE pilot_id = $1 AND key = $2', [id, key]);
  else { if (!['ok', 'fail'].includes(state)) bad('state'); if (state === 'fail' && !note) bad('note'); await c.query('INSERT INTO market.pilot_check (pilot_id, key, state, note, decided_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (pilot_id, key) DO UPDATE SET state = $3, note = $4, decided_by = $5, decided_at = now()', [id, key, state, note, by]); }
  await log(c, id, 'checked', by, { key, state: state || 'cleared', note });
}
/** ผู้ซื้อที่เพิ่มได้: องค์กรที่ยืนยันแล้ว หรือเกษตรกรที่บัญชีใช้งานได้ · ไม่ส่งเบอร์โทรหรือเลขประจำตัวออกไป */
async function search(c, id, q) {
  await pilotOf(c, id); const s = str(q).slice(0, 80); if (s.length < 2) bad('q'); const like = `%${s.replace(/[\\%_]/g, '\\$&')}%`;
  return (await c.query(`SELECT x.*, EXISTS (SELECT 1 FROM market.pilot_buyer b WHERE b.pilot_id = $1 AND b.buyer_type = x.type AND b.buyer_id = x.id) AS added FROM (
      (SELECT 'organization' AS type, org_id AS id, org_name AS name, org_type AS kind, region_code AS province FROM identity.organization WHERE kyb_status = 'Verified' AND org_name ILIKE $2 AND NOT procurement.is_demo_org(org_id) ORDER BY org_name LIMIT 15)
      UNION ALL (SELECT 'farmer', farmer_id, full_name, 'Farmer', region_code FROM identity.farmer WHERE status NOT IN ('suspended', 'closed') AND (full_name ILIKE $2 OR farmer_code = $3) ORDER BY full_name LIMIT 10)) x`, [id, like, s])).rows.map((r) => ({ ...r, province: TH_PROVINCE_NAME[r.province] || null }));
}
async function addBuyer(c, id, b, by) {
  const p = await pilotOf(c, id, true); if (p.status === 'ended') fail(409, 'pilot_ended'); const type = str(b.type); if (!['farmer', 'organization'].includes(type) || !isUuid(str(b.id))) bad('buyer');
  const w = (await c.query(type === 'farmer' ? `SELECT full_name AS name FROM identity.farmer WHERE farmer_id = $1 AND status NOT IN ('suspended', 'closed')` : `SELECT org_name AS name FROM identity.organization WHERE org_id = $1 AND kyb_status = 'Verified'`, [str(b.id)])).rows[0]; if (!w) fail(404, 'buyer_not_found');
  await c.query('INSERT INTO market.pilot_buyer (pilot_id, buyer_type, buyer_id, buyer_name, added_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING', [id, type, str(b.id), w.name, by]); await log(c, id, 'buyer_added', by, { name: w.name });
}
async function dropBuyer(c, id, b, by) { await pilotOf(c, id, true); if (!isUuid(str(b.id))) bad('buyer'); const r = (await c.query('DELETE FROM market.pilot_buyer WHERE pilot_id = $1 AND buyer_type = $2 AND buyer_id = $3 RETURNING buyer_name', [id, str(b.type), str(b.id)])).rows[0]; if (!r) fail(404, 'buyer_not_found'); await log(c, id, 'buyer_removed', by, { name: r.buyer_name }); }

// ------------------------------------------------------------------ ความพร้อม
const CLASSES = ['pickup', '6w', '10w'];
async function readiness(c, p) {
  const one = async (sql, a = []) => (await c.query(sql, a)).rows[0]; const many = async (sql, a = []) => (await c.query(sql, a)).rows; const from = names(p.origins); const to = names(p.dests); const area = [...new Set([...p.origins, ...p.dests])]; const items = [];
  const add = (key, must, ok, value = {}, why = []) => items.push({ key, must, state: ok ? 'ok' : must ? 'no' : 'warn', ...value, names: why });
  const shops = await many(`SELECT p.org_id, o.org_name AS name, bool_or(p.temp_min_c IS NOT NULL AND p.temp_max_c < 15) AS cold, count(DISTINCT p.product_id)::int AS products, EXISTS (SELECT 1 FROM market.seller_account a WHERE a.org_id = p.org_id AND (a.promptpay_id IS NOT NULL OR a.account_no IS NOT NULL)) AS paid_to
     FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = p.org_id
     WHERE p.status = 'active' AND b.status = 'active' AND b.kind = 'shop' AND k.group_code NOT IN ('stay', 'rental', 'fuel') AND ($1::text[] = '{}' OR b.province_code = ANY($1::text[])) AND NOT procurement.is_demo_org(p.org_id) AND cardinality(${M.BLOCK_SQL}) = 0 GROUP BY 1, 2 ORDER BY 2`, [p.origins]);
  const tails = (await one(`SELECT count(*)::int AS n FROM market.tail t WHERE t.status IN ('open', 'arrived', 'selling') AND t.paused_at IS NULL AND ($1::text[] = '{}' OR t.place->>'province_code' = ANY($1::text[])) AND NOT procurement.is_demo_org(t.org_id)`, [p.origins])).n;
  const cats = (await many(`SELECT DISTINCT k.name_th AS name FROM market.category k JOIN market.branch b ON b.status = 'active' AND b.kind = 'shop' AND market.is_open(k.category_code, b.branch_id) WHERE k.group_code NOT IN ('stay', 'rental', 'fuel') AND ($1::text[] = '{}' OR b.province_code = ANY($1::text[])) ORDER BY 1`, [p.origins])).map((r) => r.name);
  add('categories', true, cats.length > 0, { count: cats.length }, cats); add('sellers', true, shops.length + tails > 0, { count: shops.length, tails }, shops.map((s) => s.name)); add('choices', false, shops.length >= 3, { count: shops.length });
  const noPay = shops.filter((s) => !s.paid_to).map((s) => s.name); add('accounts', false, !noPay.length, { count: noPay.length }, noPay);
  const cold = shops.some((s) => s.cold); const need = [...CLASSES, ...(cold ? CLASSES.map((v) => `${v}_reefer`) : [])]; const priced = new Set((await many('SELECT DISTINCT vehicle_class AS v FROM procurement.freight_pricing_rule WHERE active AND effective_from <= current_date AND (effective_to IS NULL OR effective_to >= current_date)')).map((r) => r.v)); const gap = need.filter((v) => !priced.has(v)); add('pricing', true, !gap.length, { count: gap.length }, gap);
  const queues = await many(`SELECT q.name, count(DISTINCT m.resource_key)::int AS trucks, count(DISTINCT m.resource_key) FILTER (WHERE m.ready_now)::int AS ready FROM logistics.truck_queue q JOIN logistics.v_truck_queue_member m USING (queue_id) WHERE q.status = 'active' AND m.state = 'active' AND ($1::text[] = '{}' OR q.province = ANY($1::text[])) AND ($2::text[] = '{}' OR q.dest_provinces = '{}' OR q.dest_provinces && $2::text[]) AND NOT procurement.is_demo_org(m.org_id) GROUP BY q.queue_id ORDER BY q.name`, [from, to]);
  add('queues', true, queues.length > 0, { count: queues.length, trucks: queues.reduce((n, q) => n + q.trucks, 0), ready: queues.reduce((n, q) => n + q.ready, 0) }, queues.map((q) => q.name)); add('rivals', false, queues.length >= 2, { count: queues.length });
  const yards = await many(`SELECT h.name, r.hub_id IS NOT NULL AS priced FROM logistics.hub h LEFT JOIN logistics.yard_rate r USING (hub_id) WHERE h.is_yard AND h.status = 'active' AND ($1::text[] = '{}' OR h.province = ANY($1::text[])) AND NOT procurement.is_demo_org(h.owner_org_id) ORDER BY h.name`, [names(area)]); const dry = yards.filter((y) => !y.priced).map((y) => y.name); add('yards', false, yards.length > 0 && !dry.length, { count: yards.length, unpriced: dry.length }, dry);
  const buyers = (await one('SELECT count(*)::int AS n FROM market.pilot_buyer WHERE pilot_id = $1', [p.pilot_id])).n; add('buyers', true, buyers > 0, { count: buyers });
  const ceo = new Set((await many(`SELECT DISTINCT r.iso_code AS p FROM provincial.territory t JOIN registry.province r USING (province_code) WHERE t.status = 'active'`)).map((r) => r.p)); const gone = area.filter((v) => !ceo.has(v)); add('ceos', false, area.length > 0 && !gone.length, { count: area.length - gone.length, of: area.length }, names(gone)); add('roads', false, Boolean(str(process.env.OSRM_URL)));
  const s = await one('SELECT sourcing_open, sourcing_pilot, confirm_hours, freight_hold_minutes FROM market.setting WHERE id = 1'); const done = new Map((await many('SELECT key, state, note, decided_by, decided_at FROM market.pilot_check WHERE pilot_id = $1', [p.pilot_id])).map((r) => [r.key, r])); const pick = (l) => l.map((key) => ({ state: null, ...(done.get(key) || {}), key }));
  const approve = pick(APPROVE); const tries = pick(TRY); return { items, approve, tries, now: { confirm_hours: s.confirm_hours, freight_hold_minutes: s.freight_hold_minutes }, missing: [...items.filter((i) => i.state === 'no').map((i) => i.key), ...approve.filter((a) => a.state !== 'ok').map((a) => a.key)] };
}

// ------------------------------------------------------------------ ผล
const JOBS = `market.buy_list l JOIN market.ship_round r ON r.buy_list_id = l.list_id JOIN market.ship_load d ON d.round_id = r.round_id JOIN procurement.transport_job j ON j.job_id = d.job_id WHERE l.pilot_id = $1`;
async function results(c, id) {
  const one = async (sql) => (await c.query(sql, [id])).rows[0]; const mid = (x) => `percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (${x})) / 60)`;
  const l = await one(`SELECT count(*)::int AS lists, count(DISTINCT (buyer_type, buyer_id))::int AS buyers, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM market.buy_plan b WHERE b.list_id = l.list_id))::int AS planned, count(*) FILTER (WHERE status = 'ordered')::int AS ordered FROM market.buy_list l WHERE pilot_id = $1`);
  const s = await one(`SELECT count(*)::int AS orders, count(DISTINCT s.seller_org_id)::int AS sellers, count(*) FILTER (WHERE s.status = 'completed')::int AS completed, count(*) FILTER (WHERE s.status IN ('rejected', 'cancelled', 'expired'))::int AS dropped, COALESCE(sum(m.goods) FILTER (WHERE s.status IN ('confirmed', 'completed')), 0)::float8 AS goods, count(DISTINCT h.sale_id)::int AS returns FROM market.buy_list l JOIN market.sale s ON s.buy_list_id = l.list_id JOIN market.v_sale_money m ON m.sale_id = s.sale_id LEFT JOIN market.sale_change h ON h.sale_id = s.sale_id AND h.kind = 'return' AND h.status <> 'withdrawn' WHERE l.pilot_id = $1`);
  const f = await one(`SELECT count(*)::int AS asks, count(*) FILTER (WHERE x.n > 0)::int AS answered, avg(x.n) FILTER (WHERE x.n > 0)::float8 AS offers, ${mid('x.first - a.created_at')} FILTER (WHERE x.n > 0) AS wait FROM market.buy_list l JOIN market.freight_ask a USING (list_id) LEFT JOIN LATERAL (SELECT count(DISTINCT o.invite_id)::int AS n, min(o.created_at) AS first FROM market.freight_offer o WHERE o.ask_id = a.ask_id) x ON true WHERE l.pilot_id = $1`);
  const j = await one(`SELECT count(*)::int AS trucks, count(*) FILTER (WHERE j.assigned_at IS NOT NULL)::int AS found, ${mid('j.assigned_at - j.created_at')} FILTER (WHERE j.assigned_at IS NOT NULL) AS wait, count(*) FILTER (WHERE j.status IN ('delivered', 'completed'))::int AS delivered, count(*) FILTER (WHERE j.delivered_at IS NOT NULL AND l.need_by IS NOT NULL)::int AS due, count(*) FILTER (WHERE (j.delivered_at AT TIME ZONE 'Asia/Bangkok')::date <= l.need_by)::int AS on_time, COALESCE(sum(j.agreed_price) FILTER (WHERE j.status <> 'cancelled'), 0)::float8 AS freight, count(*) FILTER (WHERE j.status = 'cancelled')::int AS cancelled FROM ${JOBS}`);
  const min = (v) => (v === null ? null : Math.round(v)); return { lists: l, orders: s, asks: { ...f, wait: min(f.wait), offers: f.offers === null ? null : Math.round(f.offers * 10) / 10 }, trucks: { ...j, wait: min(j.wait) } };
}
/** งานค้างของกลุ่ม เรียงจากเก่าสุด · why: no_offer ขอราคาแล้วยังไม่มีผู้เสนอ · no_confirm ร้านยังไม่ตอบ · unpaid เลยเวลาจ่าย · pay_wait แจ้งจ่ายแล้วร้านยังไม่ยืนยัน · no_truck เรียกรถแล้วยังไม่มีผู้รับ · late เลยวันที่ต้องได้ของ */
async function stuck(c, id) {
  const rows = (await c.query(`SELECT * FROM (
      SELECT 'no_offer' AS why, l.list_no, a.ask_no AS ref, l.buyer_name, a.created_at AS since FROM market.buy_list l JOIN market.freight_ask a USING (list_id) WHERE l.pilot_id = $1 AND a.status = 'open' AND a.created_at < now() - interval '30 minutes' AND NOT EXISTS (SELECT 1 FROM market.freight_offer o WHERE o.ask_id = a.ask_id)
      UNION ALL SELECT 'no_confirm', l.list_no, s.sale_no, l.buyer_name, s.created_at FROM market.buy_list l JOIN market.sale s ON s.buy_list_id = l.list_id WHERE l.pilot_id = $1 AND s.status = 'placed' AND s.created_at < now() - interval '2 hours'
      UNION ALL SELECT 'unpaid', l.list_no, s.sale_no, l.buyer_name, s.pay_by FROM market.buy_list l JOIN market.sale s ON s.buy_list_id = l.list_id JOIN market.v_sale_money m ON m.sale_id = s.sale_id WHERE l.pilot_id = $1 AND s.status = 'confirmed' AND s.pay_by < now() AND m.balance > 0 AND m.pending = 0
      UNION ALL SELECT 'pay_wait', l.list_no, s.sale_no, l.buyer_name, y.created_at FROM market.buy_list l JOIN market.sale s ON s.buy_list_id = l.list_id JOIN market.payment y ON y.sale_id = s.sale_id WHERE l.pilot_id = $1 AND y.status = 'reported' AND y.kind = 'pay' AND y.created_at < now() - interval '12 hours'
      UNION ALL SELECT 'no_truck', l.list_no, j.job_no, l.buyer_name, j.created_at FROM ${JOBS} AND j.status = 'open' AND j.created_at < now() - interval '1 hour'
      UNION ALL SELECT 'late', l.list_no, j.job_no, l.buyer_name, (l.need_by + 1)::timestamp AT TIME ZONE 'Asia/Bangkok' FROM ${JOBS} AND j.status IN ('open', 'assigned', 'picked_up', 'in_transit') AND l.need_by < (now() AT TIME ZONE 'Asia/Bangkok')::date) x ORDER BY since LIMIT 60`, [id])).rows;
  return { rows, oversold: (await c.query('SELECT count(*)::int AS n FROM market.lot WHERE reserved > on_hand')).rows[0].n };
}
async function view(c, id) {
  const p = await pilotOf(c, id); const buyers = (await c.query('SELECT buyer_type AS type, buyer_id AS id, buyer_name AS name, added_by, added_at, (SELECT count(*)::int FROM market.buy_list l WHERE l.pilot_id = b.pilot_id AND l.buyer_type = b.buyer_type AND l.buyer_id = b.buyer_id) AS lists FROM market.pilot_buyer b WHERE pilot_id = $1 ORDER BY buyer_name', [id])).rows;
  return { ...p, buyers, ...(await readiness(c, p)), results: await results(c, id), stuck: await stuck(c, id), history: (await c.query(`SELECT action, detail, actor, created_at FROM market.log WHERE subject = 'pilot' AND subject_id = $1 ORDER BY log_id DESC LIMIT 40`, [id])).rows };
}
module.exports = { ready, allowed, pilotFor, stamp, list, save, step, check, search, addBuyer, dropBuyer, readiness, results, stuck, view, APPROVE, TRY };
