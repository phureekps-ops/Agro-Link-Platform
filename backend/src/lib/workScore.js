/**
 * ผลงานผู้ขนส่งจากทุกระบบงาน แยกตามเส้นทาง (ระบบขนส่งรวม ช่วง 5) · 180 วันล่าสุด
 *   ตรงเวลา 40 (ถึงไม่เกินเวลาตามแผน + 30 นาที) · ทำงานจนจบ 30 (ไม่ต้องใช้รถสำรองแทน) · ตอบข้อเสนอ 15 · มีหลักฐานส่งมอบ 15
 * ไม่มีข้อมูลข้อใด = ไม่นับข้อนั้น · ครบ 3 งานจึงให้คะแนน · คะแนนของระบบจัดซื้อ (lib/carrierScore.js) ใช้ตามเดิม
 */
const W = { on_time: 40, reliable: 30, response: 15, proof: 15 };
const MIN = 3;
const SQL = `
  WITH w AS (SELECT * FROM logistics.v_transport_work WHERE std_status IN ('delivered', 'completed') AND arrived_at > now() - interval '180 days' AND source_kind <> 'coop_shipment' AND ($1::uuid IS NULL OR carrier_org_id = $1) AND ($2 OR NOT procurement.is_demo_org(carrier_org_id))),
  a AS (SELECT carrier_org_id, origin_province, dest_province, count(*)::int AS done, (count(*) FILTER (WHERE plan_end_at IS NOT NULL))::int AS timed, (count(*) FILTER (WHERE arrived_at <= plan_end_at + interval '30 minutes'))::int AS on_time,
           (count(*) FILTER (WHERE EXISTS (SELECT 1 FROM logistics.work_proof p WHERE p.work_kind = w.source_kind AND p.work_id = w.source_id AND p.stage = 'delivery')))::int AS proved FROM w GROUP BY 1, 2, 3),
  b AS (SELECT r.prior_org_id AS carrier_org_id, j.origin_province, j.dest_province, count(*)::int AS replaced FROM logistics.backup_request r JOIN procurement.transport_job j ON j.job_id = r.job_id WHERE r.status = 'confirmed' AND r.confirmed_at > now() - interval '180 days' AND ($1::uuid IS NULL OR r.prior_org_id = $1) AND ($2 OR NOT procurement.is_demo_org(r.prior_org_id)) GROUP BY 1, 2, 3)
  SELECT COALESCE(a.carrier_org_id, b.carrier_org_id) AS org_id, COALESCE(a.origin_province, b.origin_province) AS origin, COALESCE(a.dest_province, b.dest_province) AS dest, COALESCE(done, 0) AS done, COALESCE(timed, 0) AS timed, COALESCE(on_time, 0) AS on_time, COALESCE(proved, 0) AS proved, COALESCE(replaced, 0) AS replaced
    FROM a FULL JOIN b ON a.carrier_org_id = b.carrier_org_id AND a.origin_province IS NOT DISTINCT FROM b.origin_province AND a.dest_province IS NOT DISTINCT FROM b.dest_province`;
const RESP = `SELECT org_id, count(*)::int AS asked, (count(*) FILTER (WHERE status IN ('accepted', 'declined')))::int AS answered FROM logistics.dispatch_offer WHERE status IN ('accepted', 'declined', 'expired') AND offered_at > now() - interval '90 days' AND ($1::uuid IS NULL OR org_id = $1) GROUP BY 1`;
const ratio = (a, b) => (b > 0 ? a / b : null);
function score(x, resp) {
  const f = { on_time: ratio(x.on_time, x.timed), reliable: ratio(x.done, x.done + x.replaced), response: resp && resp.asked >= MIN ? ratio(resp.answered, resp.asked) : null, proof: ratio(x.proved, x.done) };
  const used = Object.keys(W).filter((k) => f[k] !== null); const total = used.reduce((a, k) => a + W[k], 0);
  return { done: x.done, replaced: x.replaced, parts: Object.fromEntries(Object.keys(W).map((k) => [k, f[k] === null ? null : Math.round(f[k] * 100)])), score: x.done + x.replaced >= MIN && total ? Math.round(used.reduce((a, k) => a + W[k] * f[k], 0) / total * 100) : null };
}
const sum = (rows) => rows.reduce((a, r) => { ['done', 'timed', 'on_time', 'proved', 'replaced'].forEach((k) => { a[k] = (a[k] || 0) + r[k]; }); return a; }, { done: 0, timed: 0, on_time: 0, proved: 0, replaced: 0 });
async function scorecard(c, org) {
  const rows = (await c.query(SQL, [org, true])).rows; const resp = (await c.query(RESP, [org])).rows[0];
  return { days: 180, min_works: MIN, weights: W, total: score(sum(rows), resp), lanes: rows.map((r) => ({ origin: r.origin, dest: r.dest, ...score(r, null) })).sort((a, b) => b.done - a.done).slice(0, 100) };
}
async function ranking(c, { demo = false } = {}) {
  const rows = (await c.query(SQL, [null, demo])).rows; const resp = new Map((await c.query(RESP, [null])).rows.map((r) => [r.org_id, r])); const by = new Map();
  rows.forEach((r) => by.set(r.org_id, [...(by.get(r.org_id) || []), r]));
  const names = new Map((await c.query('SELECT org_id, org_name FROM identity.organization WHERE org_id = ANY($1::uuid[])', [[...by.keys()].filter(Boolean)])).rows.map((o) => [o.org_id, o.org_name]));
  return { days: 180, min_works: MIN, weights: W, carriers: [...by].filter(([k]) => k).map(([k, v]) => ({ org_id: k, name: names.get(k), ...score(sum(v), resp.get(k)), lanes: v.map((r) => ({ origin: r.origin, dest: r.dest, ...score(r, null) })).sort((a, b) => b.done - a.done).slice(0, 20) })).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.done - a.done).slice(0, 300) };
}
module.exports = { scorecard, ranking, W, MIN };
