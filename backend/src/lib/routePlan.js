/**
 * เส้นทางประจำ (ระบบขนส่งรวม ช่วง 3) — เวลาในสัปดาห์ของตาราง และการเลือกรถเข้ารอบ
 *   clashes(a, b)         ตารางสองชุดทับกันไหม (ฟังก์ชันล้วน)
 *   assertNoClash(c, …)   รถหลัก/รถประจำเพิ่ม ประจำสองเส้นทางที่เวลาทับกันไม่ได้
 *   candidates(c, round)  รถของเส้นทางเรียงตามสิทธิ์ + เหตุผลที่เข้ารอบไม่ได้
 */
const FB = require('./fleetBooking');

const WEEK = 7 * 1440;
const mins = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
/** ช่วงเวลา (นาทีในสัปดาห์) ของตารางหนึ่ง เฉพาะวันที่รถวิ่งได้ · รวมเวลาลงสินค้า */
const intervals = (s, days, unload) => s.days.filter((d) => days.includes(d)).map((d) => {
  const start = d * 1440 + mins(s.pickup_time);
  return [start, d * 1440 + Number(s.arrive_day) * 1440 + mins(s.arrive_time) + unload];
});
const cross = ([a1, a2], [b1, b2]) => [-WEEK, 0, WEEK].some((k) => a1 < b2 + k && b1 + k < a2);
const maxDate = (...x) => x.filter(Boolean).sort().pop() || null;
const minDate = (...x) => x.filter(Boolean).sort()[0] || null;
/** a, b = { schedule, days, from, until } (วันที่ YYYY-MM-DD หรือ null) */
function clashes(a, b, unload = 60) {
  const from = maxDate(a.from, b.from, a.schedule.effective_from, b.schedule.effective_from);
  const until = minDate(a.until, b.until, a.schedule.effective_until, b.schedule.effective_until);
  if (from && until && until < from) return false;
  const y = intervals(b.schedule, b.days, unload);
  return intervals(a.schedule, a.days, unload).some((x) => y.some((z) => cross(x, z)));
}

const SCHED = `s.schedule_id, s.route_id, s.days, to_char(s.pickup_time, 'HH24:MI') AS pickup_time, to_char(s.depart_time, 'HH24:MI') AS depart_time, to_char(s.arrive_time, 'HH24:MI') AS arrive_time, s.arrive_day, s.trucks,
  to_char(s.effective_from, 'YYYY-MM-DD') AS effective_from, to_char(s.effective_until, 'YYYY-MM-DD') AS effective_until`;
const schedulesOf = async (c, routeIds) => (await c.query(
  `SELECT ${SCHED} FROM logistics.route_schedule s WHERE s.route_id = ANY($1::uuid[]) AND s.ended_at IS NULL AND (s.effective_until IS NULL OR s.effective_until >= (now() AT TIME ZONE 'Asia/Bangkok')::date)
    ORDER BY s.pickup_time, s.created_at`, [routeIds],
)).rows;

/** คืนเส้นทางอื่นที่รถคันนี้ประจำอยู่ (รถหลัก/เพิ่ม) และเวลาทับกับ schedules */
async function truckClashes(c, { routeId, key, days, from = null, until = null, schedules }) {
  if (!schedules.length) return [];
  const others = (await c.query(
    `SELECT t.route_id, t.days, to_char(t.effective_from, 'YYYY-MM-DD') AS f, to_char(t.effective_until, 'YYYY-MM-DD') AS u, r.route_no, r.name, r.owner_org_id
       FROM logistics.route_truck t JOIN logistics.transport_route r ON r.route_id = t.route_id AND r.status <> 'closed'
      WHERE t.resource_key = $1 AND t.route_id <> $2 AND t.status = 'active' AND t.role IN ('primary', 'secondary')
        AND (t.effective_until IS NULL OR t.effective_until >= (now() AT TIME ZONE 'Asia/Bangkok')::date)`, [key, routeId],
  )).rows;
  if (!others.length) return [];
  const theirs = await schedulesOf(c, others.map((o) => o.route_id));
  const { unload_minutes: unload } = await FB.settings(c);
  return others.filter((o) => theirs.filter((s) => s.route_id === o.route_id).some((b) => schedules.some((a) => clashes({ schedule: a, days, from, until }, { schedule: b, days: o.days, from: o.f, until: o.u }, unload))));
}

const ORDER = `array_position(ARRAY['primary', 'secondary', 'backup'], t.role), t.rank, t.created_at`;
/** รถของเส้นทางเรียงตามสิทธิ์ + reason (null = ขอได้) สำหรับรอบหนึ่ง */
async function candidates(c, round, unload) {
  const end = new Date(new Date(round.arrive_at).getTime() + unload * 60e3);
  const rows = (await c.query(
    `SELECT t.route_truck_id, t.org_id, t.carrier_vehicle_id, t.driver_id, t.resource_key, t.role, t.rank, v.license_plate, v.capacity_ton, o.org_name AS carrier_name,
            (SELECT x.status FROM logistics.route_reservation x WHERE x.round_id = $1 AND x.resource_key = t.resource_key ORDER BY x.created_at DESC LIMIT 1) AS asked,
            CASE WHEN t.effective_from > $2::date OR t.effective_until < $2::date THEN 'out_of_period' WHEN NOT (EXTRACT(dow FROM $2::date)::smallint = ANY (t.days)) THEN 'day_off'
                 WHEN v.status <> 'active' THEN 'vehicle_inactive' WHEN v.review_status = 'suspended' THEN 'vehicle_suspended'
                 WHEN (SELECT require_verified FROM logistics.transport_settings) AND v.review_status <> 'verified' THEN 'vehicle_not_verified'
                 WHEN EXISTS (SELECT 1 FROM logistics.resource_booking b WHERE b.resource_key = t.resource_key AND b.status <> 'cancelled' AND b.period && tstzrange($3::timestamptz, $4::timestamptz)
                              AND NOT (b.source_kind = 'route_reservation' AND b.source_id IN (SELECT reservation_id FROM logistics.route_reservation WHERE round_id = $1))) THEN 'busy'
                 WHEN EXISTS (SELECT 1 FROM logistics.route_reservation x WHERE x.resource_key = t.resource_key AND x.status = 'requested' AND x.round_id <> $1
                              AND tstzrange(x.plan_start_at, x.plan_end_at) && tstzrange($3::timestamptz, $4::timestamptz)) THEN 'asked_other_round' END AS reason
       FROM logistics.route_truck t JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = t.carrier_vehicle_id JOIN identity.organization o ON o.org_id = t.org_id
      WHERE t.route_id = $5 AND t.status = 'active' ORDER BY ${ORDER}`,
    [round.round_id, round.service_day, new Date(round.pickup_at).toISOString(), end.toISOString(), round.route_id],
  )).rows;
  return { end, rows: rows.map((r) => ({ ...r, capacity_ton: r.capacity_ton === null ? null : Number(r.capacity_ton), reason: ['requested', 'reserved', 'confirmed', 'used'].includes(r.asked) ? 'in_round' : r.reason })) };
}

/** งานตั้งเวลา: หมดเวลาตอบรับ/ถึงเวลาคืนรถ ทุก 1 นาที */
let started = false;
function start() {
  if (started || process.env.NODE_ENV === 'test') return;
  started = true;
  // eslint-disable-next-line global-require
  const { withSessionContext } = require('../db/pool');
  // eslint-disable-next-line global-require
  require('./jobs').schedule('route-reservation-release', 60e3, () => withSessionContext('platform', null, async (c) => {
    if ((await c.query(`SELECT to_regprocedure('logistics.release_due_reservations()') IS NOT NULL AS ok`)).rows[0].ok) await c.query('SELECT logistics.release_due_reservations()');
  }), { firstDelayMs: 25e3 });
}

module.exports = { clashes, truckClashes, schedulesOf, candidates, SCHED, ORDER, start };
