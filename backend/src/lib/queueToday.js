/**
 * คิววันนี้ — หน้าแรกของเจ้าของคิวรถ (GET /queue-owner/today · ใช้ตารางเดิมทั้งหมด ไม่มี SQL ใหม่)
 *   asks   คำขอราคาที่รอตอบหรือได้งานแล้วรอเรียกรถ (lib/freightAsk.js)
 *   trucks รถในคิวตามลำดับจริง พร้อมสถานะว่าง ติดงาน พัก · pending รถที่รออนุมัติ
 *   jobs   งานที่มาทางคิวนี้เท่านั้น: กำลังหารถ กำลังวิ่ง และส่งถึงวันนี้ · งานอื่นของรถไม่แสดง (เจ้าของคิวเห็นแค่ว่าติดงาน)
 *   ค่าขนส่งแสดงตามสิทธิ์เดิม: ราคาที่คิวตกลงกับผู้ซื้อเอง รถของเจ้าของคิว หรือรถที่ผู้ขนส่งเปิดให้รับแทน · นอกนั้นนับเป็นจำนวนงาน ไม่บอกยอด
 *   parcels จำนวนกล่องที่ฝากส่ง (lib/queueParcel.js) · null = ไม่ได้เปิดรับฝาก
 *   drops  ร้านที่แจ้งว่าจะนำของมาส่งที่คิว (lib/marketGather.js)
 */
const FA = require('./freightAsk');

const FRESH = new Set(['seafood', 'chicken', 'pork', 'vegetable_fruit', 'frozen']); const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const bkkDay = (d) => new Date(+new Date(d) + 7 * 3600e3).toISOString().slice(0, 10);
const TRUCKS = `SELECT m.queue_id, m.member_id, m.state, m.busy_now, m.ready_now, m.paused_until, m.pause_reason, m.member_type, m.contact_phone, m.note, o.org_name AS carrier_name, v.license_plate, v.plate_province, v.wheel_class, v.capacity_ton::float8 AS capacity_ton, v.is_refrigerated AS cold, d.full_name AS driver_name, d.phone AS driver_phone,
    CASE WHEN m.state = 'active' THEN (row_number() OVER (PARTITION BY m.queue_id, m.state ORDER BY (m.member_type = 'backup'), m.priority, m.accepting_since, m.member_id))::int END AS position
   FROM logistics.v_truck_queue_member m JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = m.carrier_vehicle_id JOIN identity.organization o ON o.org_id = m.org_id LEFT JOIN logistics.carrier_driver d ON d.driver_id = m.driver_id
  WHERE m.queue_id = ANY($1::uuid[]) AND m.state IN ('active', 'unavailable', 'pending') ORDER BY m.queue_id, (m.state = 'active') DESC, position, v.license_plate LIMIT 2000`;
/** f = ข้อเสนอล่าสุดถึงรถในคิวนี้ที่ยังมีผล · agreed = คิวเป็นผู้เสนอราคานี้เอง */
const jobs = (asks) => `SELECT j.job_id, j.job_no, j.status, j.cargo_type, j.cargo_desc, j.weight_tons::float8 AS weight_tons, j.temp_min_c::float8 AS lo, j.temp_max_c::float8 AS hi, j.origin_province, j.dest_province, to_char(j.pickup_date, 'YYYY-MM-DD') AS pickup_day, to_char(j.pickup_time_from, 'HH24:MI') AS pickup_time,
    j.eta_at, j.delivered_at, j.vehicle_snapshot->>'license_plate' AS plate, j.driver_snapshot->>'name' AS driver_name, j.driver_snapshot->>'phone' AS driver_phone, co.org_name AS carrier_name, j.agreed_price::float8 AS price, to_jsonb(j)->'gather' AS gather, r.queue_empty_at IS NOT NULL AS queue_empty,
    COALESCE(f.queue_id, r.queue_id) AS queue_id, f.offered_plate, f.expires_at AS answer_by, (COALESCE(f.owner_can_accept, false) OR COALESCE(f.org_id = $2, false) OR ${asks ? `EXISTS (SELECT 1 FROM market.freight_ask a JOIN market.freight_offer w ON w.offer_id = a.offer_id JOIN market.freight_invite i ON i.invite_id = w.invite_id WHERE a.job_id = j.job_id AND i.queue_id = r.queue_id)` : 'false'}) AS see_price
   FROM procurement.transport_job j LEFT JOIN logistics.dispatch_run r ON r.job_id = j.job_id AND r.queue_id = ANY($1::uuid[])
   LEFT JOIN LATERAL (SELECT m.queue_id, m.owner_can_accept, x.org_id, x.expires_at, v.license_plate AS offered_plate FROM logistics.dispatch_offer x JOIN logistics.truck_queue_member m ON m.member_id = x.queue_member_id JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = x.carrier_vehicle_id
      WHERE x.job_id = j.job_id AND m.queue_id = ANY($1::uuid[]) AND ((x.status = 'offered' AND j.status = 'open') OR (x.status = 'accepted' AND x.org_id = j.carrier_org_id)) ORDER BY x.offered_at DESC LIMIT 1) f ON true
   LEFT JOIN identity.organization co ON co.org_id = j.carrier_org_id
  WHERE (r.job_id IS NOT NULL OR f.queue_id IS NOT NULL) AND (j.status IN ('open', 'assigned', 'picked_up', 'in_transit') OR (j.status IN ('delivered', 'completed') AND (j.delivered_at AT TIME ZONE 'Asia/Bangkok')::date = (now() AT TIME ZONE 'Asia/Bangkok')::date))
  ORDER BY j.pickup_date, j.pickup_time_from NULLS FIRST, j.created_at LIMIT 200`;

async function today(c, me) {
  const queues = (await c.query(`SELECT queue_id, queue_no, name, queue_type, hub_name, province, cargo_types, status, status_note FROM logistics.truck_queue WHERE owner_org_id = $1 AND status IN ('active', 'paused') ORDER BY (status = 'active') DESC, name`, [me])).rows.map((q) => ({ ...q, fresh: q.queue_type === 'cold' || (q.cargo_types.length > 0 && q.cargo_types.every((x) => FRESH.has(x))) }));
  const waiting = (await c.query(`SELECT count(*)::int AS n FROM logistics.truck_queue WHERE owner_org_id = $1 AND status = 'pending'`, [me])).rows[0].n; if (!queues.length) return { now: new Date(), queues, queues_waiting: waiting, trucks: [], pending: [], asks: [], jobs: [], drops: [], money: null };
  const ids = queues.map((q) => q.queue_id); const asksOn = await FA.ready(c); const all = (await c.query(TRUCKS, [ids])).rows; const day = bkkDay(new Date());
  const asks = (await FA.inbox(c, me)).filter((a) => a.queue_id && (a.open || ['chosen', 'used'].includes(a.state) || a.move_at)).map((a) => ({ invite_id: a.invite_id, queue_id: a.queue_id, ask_no: a.ask_no, state: a.state, need: (a.open && ['todo', 'countered'].includes(a.state)) || Boolean(a.move_at), move_at: a.move_at, close_at: a.close_at, pickup_at: a.pickup_at, buyer_name: a.buyer_name, to: a.load.stops[a.load.stops.length - 1].province, from: a.load.stops[0].province, vehicle: a.load.vehicle, kg: a.load.kg, lo: a.load.lo, hi: a.load.hi, price: a.offer ? a.offer.total : null, counter_price: a.offer ? a.offer.counter_price : null }));
  const rows = (await c.query(jobs(asksOn), [ids, me])).rows; const drops = []; const money = { jobs: 0, freight: 0, gather: 0, hidden: 0 };
  const out = rows.map(({ gather: g, price, see_price: see, ...j }) => {
    const got = !['open'].includes(j.status); const add = g ? Number(g.amount) : 0;
    if (['open', 'assigned'].includes(j.status)) for (const s of g ? g.sales.filter((x) => x.self) : []) drops.push({ queue_id: j.queue_id, seller: s.seller, sale_no: s.sale_no, job_no: j.job_no, plate: j.plate || null, pickup_day: j.pickup_day, pickup_time: j.pickup_time });
    if (got && j.pickup_day === day) { if (see) { money.jobs += 1; money.freight = cents(money.freight + price - add); money.gather = cents(money.gather + add); } else money.hidden += 1; }
    return { ...j, today: j.pickup_day === day, price: see && got ? price : null, gather: see && got ? add : null };
  });
  return { parcels: await require('./queueParcel').counts(c, me), now: new Date(), day, queues, queues_waiting: waiting, trucks: all.filter((t) => t.state !== 'pending'), pending: all.filter((t) => t.state === 'pending'), asks, jobs: out, drops, money };
}
module.exports = { today };
