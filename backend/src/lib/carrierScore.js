/**
 * ระบบขนส่งกลาง L4 (db/grant_logistics_l4.sql) — คะแนนผู้ขนส่งจากข้อมูลจริงของ L1–L3
 *
 * องค์ประกอบ (อัตราส่วน 0–1 · ไม่มีข้อมูล = ไม่นับ แล้วเฉลี่ยน้ำหนักที่เหลือใหม่):
 *   dock_on_time   30  รถเข้าภายในเวลาคิว / (คิวที่รถเข้าแล้ว + ไม่มาตามนัด)
 *   pickup_on_time 15  ออกเดินทางไม่เกินวันสุดท้ายของช่วงรับสินค้า / เที่ยวที่ออกแล้ว
 *   assignment     15  1 − เที่ยวที่หมดช่วงรับสินค้าแล้วยังไม่จัดรถ / เที่ยวที่หมดช่วงรับแล้ว
 *   weight         15  1 − เที่ยวที่น้ำหนักปลายทางขาดเกินเกณฑ์ / เที่ยวที่ชั่งครบสองฝั่ง
 *   gps            10  เที่ยวที่มีตำแหน่ง GPS / เที่ยวที่ออกเดินทางแล้ว
 *   rating         15  คะแนนเฉลี่ย (1–5 ดาว) / 5
 * คะแนนรวม 0–100 · เกรด A ≥ 90 · B ≥ 80 · C ≥ 70 · D < 70 · ต้องมีเที่ยวที่ถึงปลายทางอย่างน้อย 3 เที่ยวจึงให้เกรด
 */
const WEIGHTS = { dock_on_time: 30, pickup_on_time: 15, assignment: 15, weight: 15, gps: 10, rating: 15 };
const MIN_TRIPS = 3;
const DAYS = 180;
const TAGS = ['on_time', 'late', 'good_driver', 'rude_driver', 'clean_truck', 'dirty_truck', 'cargo_damage', 'shortage', 'no_cover',
  'good_communication', 'poor_communication'];

const STATS_SQL = `
  WITH tr AS (
    SELECT x.*, t.carrier_org_id, t.pickup_to FROM procurement.transport_trip x JOIN procurement.transport_order t ON t.order_id = x.order_id
     WHERE t.status = 'awarded' AND t.carrier_org_id = ANY($1::uuid[]) AND t.awarded_at >= now() - make_interval(days => $2) AND x.status <> 'cancelled'),
  today AS (SELECT (now() AT TIME ZONE 'Asia/Bangkok')::date AS d)
  SELECT o.org_id AS carrier_org_id,
    (SELECT count(*) FROM tr WHERE tr.carrier_org_id = o.org_id)::int AS trips,
    (SELECT count(*) FROM tr WHERE tr.carrier_org_id = o.org_id AND tr.status = 'arrived')::int AS trips_done,
    (SELECT count(*) FROM tr WHERE tr.carrier_org_id = o.org_id AND tr.departed_at IS NOT NULL)::int AS departed,
    (SELECT count(*) FROM tr WHERE tr.carrier_org_id = o.org_id AND tr.departed_at IS NOT NULL
        AND (tr.departed_at AT TIME ZONE 'Asia/Bangkok')::date <= tr.pickup_to)::int AS pickup_on_time,
    (SELECT count(*) FROM tr, today WHERE tr.carrier_org_id = o.org_id AND tr.pickup_to < today.d)::int AS window_passed,
    (SELECT count(*) FROM tr, today WHERE tr.carrier_org_id = o.org_id AND tr.pickup_to < today.d AND tr.status = 'planned')::int AS unassigned_late,
    (SELECT count(*) FROM tr JOIN procurement.dock_booking b ON b.trip_id = tr.trip_id
      WHERE tr.carrier_org_id = o.org_id AND b.status IN ('checked_in', 'completed'))::int AS dock_checked,
    (SELECT count(*) FROM tr JOIN procurement.dock_booking b ON b.trip_id = tr.trip_id
      WHERE tr.carrier_org_id = o.org_id AND b.status IN ('checked_in', 'completed') AND b.checked_in_at <= b.slot_end)::int AS dock_on_time,
    (SELECT count(*) FROM tr JOIN procurement.dock_booking b ON b.trip_id = tr.trip_id
      WHERE tr.carrier_org_id = o.org_id AND b.status = 'no_show')::int AS no_show,
    (SELECT count(*) FROM tr JOIN procurement.sourcing_delivery d ON d.delivery_id = tr.delivery_id
      WHERE tr.carrier_org_id = o.org_id AND d.weight_diff_percent IS NOT NULL)::int AS weighed,
    (SELECT count(*) FROM tr JOIN procurement.sourcing_delivery d ON d.delivery_id = tr.delivery_id
      WHERE tr.carrier_org_id = o.org_id AND d.weight_flag
        AND (SELECT net_kg FROM procurement.rice_weigh_ticket w WHERE w.delivery_id = d.delivery_id AND w.side = 'destination')
          < (SELECT net_kg FROM procurement.rice_weigh_ticket w WHERE w.delivery_id = d.delivery_id AND w.side = 'origin'))::int AS shortage,
    (SELECT count(*) FROM tr WHERE tr.carrier_org_id = o.org_id AND tr.status IN ('in_transit', 'arrived')
        AND EXISTS (SELECT 1 FROM procurement.trip_position p WHERE p.trip_id = tr.trip_id))::int AS gps_trips,
    (SELECT count(*) FROM tr WHERE tr.carrier_org_id = o.org_id AND tr.status IN ('in_transit', 'arrived'))::int AS moved,
    (SELECT count(*) FROM procurement.transport_trip_rating r
      WHERE r.carrier_org_id = o.org_id AND r.created_at >= now() - make_interval(days => $2))::int AS ratings,
    (SELECT avg(r.stars)::float8 FROM procurement.transport_trip_rating r
      WHERE r.carrier_org_id = o.org_id AND r.created_at >= now() - make_interval(days => $2)) AS avg_stars,
    (SELECT COALESCE(json_object_agg(tag, n), '{}'::json) FROM (
       SELECT unnest(r.tags) AS tag, count(*)::int AS n FROM procurement.transport_trip_rating r
        WHERE r.carrier_org_id = o.org_id AND r.created_at >= now() - make_interval(days => $2) GROUP BY 1) g) AS tag_counts
  FROM identity.organization o WHERE o.org_id = ANY($1::uuid[])`;

const ratio = (num, den) => (den > 0 ? num / den : null);
function card(s) {
  const comp = {
    dock_on_time: ratio(s.dock_on_time, s.dock_checked + s.no_show),
    pickup_on_time: ratio(s.pickup_on_time, s.departed),
    assignment: s.window_passed > 0 ? 1 - s.unassigned_late / s.window_passed : null,
    weight: s.weighed > 0 ? 1 - s.shortage / s.weighed : null,
    gps: ratio(s.gps_trips, s.moved),
    rating: s.avg_stars != null ? Number(s.avg_stars) / 5 : null,
  };
  let w = 0; let sum = 0;
  for (const [k, v] of Object.entries(comp)) if (v != null) { w += WEIGHTS[k]; sum += WEIGHTS[k] * v; }
  const enough = s.trips_done >= MIN_TRIPS && w > 0;
  const score = enough ? Math.round((sum / w) * 100) : null;
  const grade = score == null ? null : (score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : 'D');
  const pct = (v) => (v == null ? null : Math.round(v * 1000) / 10);
  return {
    carrier_org_id: s.carrier_org_id, score, grade, enough_data: enough, min_trips: MIN_TRIPS, days: DAYS,
    trips: s.trips, trips_done: s.trips_done,
    components: Object.fromEntries(Object.entries(comp).map(([k, v]) => [k, { pct: pct(v), weight: WEIGHTS[k] }])),
    counts: {
      dock_checked: s.dock_checked, dock_on_time: s.dock_on_time, no_show: s.no_show, departed: s.departed, pickup_on_time: s.pickup_on_time,
      window_passed: s.window_passed, unassigned_late: s.unassigned_late, weighed: s.weighed, shortage: s.shortage, gps_trips: s.gps_trips, moved: s.moved,
    },
    rating: { count: s.ratings, avg: s.avg_stars == null ? null : Math.round(Number(s.avg_stars) * 10) / 10, tags: s.tag_counts || {} },
  };
}

/** คะแนนของผู้ขนส่งหลายราย → Map(org_id → card) */
async function scorecards(c, orgIds, days = DAYS) {
  const ids = [...new Set((orgIds || []).filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = (await c.query(STATS_SQL, [ids, days])).rows;
  return new Map(rows.map((r) => [r.carrier_org_id, card(r)]));
}
/** แบบย่อสำหรับตารางข้อเสนอ/รายชื่อเชิญ (ไม่มีความเห็นรายเที่ยว) */
const brief = (x) => (x ? { score: x.score, grade: x.grade, trips_done: x.trips_done, enough_data: x.enough_data, rating_avg: x.rating.avg,
  rating_count: x.rating.count, dock_on_time_pct: x.components.dock_on_time.pct, no_show: x.counts.no_show, shortage: x.counts.shortage } : null);

module.exports = { scorecards, brief, card, WEIGHTS, MIN_TRIPS, DAYS, TAGS };
