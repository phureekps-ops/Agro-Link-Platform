/**
 * รายงานขนส่งของ CEO จังหวัด (Universal Transport SDS V2.0 ช่วง 3) — ยอดรวมเท่านั้น ไม่มีชื่อ เบอร์ หรือที่อยู่ของสมาชิก
 *   นับเฉพาะสมาชิกที่ CEO รายนี้รับผิดชอบ (จังหวัดหลาย CEO ใช้ provincial.assigned_at ณ เวลาของงาน)
 *   ฝั่งผู้เรียก = สมาชิกของตนเรียกรถ · ฝั่งรถ = รถของสมาชิกของตนวิ่งงาน · งานเดียวกันอยู่ได้ทั้งสองฝั่ง ยอดรวมไม่นับซ้ำ
 */
const CEO = require('./provincialCeo');
const SP = require('./sharePolicy');
const OD = require('./onDemand');

const MONTH = (col) => `to_char(${col} AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM')`;
const has = async (c, name) => (await c.query('SELECT to_regclass($1) IS NOT NULL AS ok', [name])).rows[0].ok;

/** งานของเขต (มุมมองเดียวกันทุกตัวเลข): caller / carrier = เป็นสมาชิกของเขตนี้ */
const JOBS = (own) => {
  const mine = (type, id) => (own ? ` AND provincial.assigned_at('${type}', ${id}, $2, j.created_at) = $3::uuid` : '');
  return `SELECT * FROM (SELECT j.job_id, j.source_type = 'local' AS local, j.status, j.created_at, j.assigned_at, j.delivered_at, COALESCE(j.agreed_price, 0) AS price, COALESCE(j.fee_amount, 0) AS fee, j.cancel_reason, j.driver_id, j.carrier_vehicle_id, j.cancelled_by,
      (COALESCE(ro.region_code = $1${mine('organization', 'j.requester_org_id')}, false) OR COALESCE(rf.region_code = $1${mine('farmer', 'j.requester_farmer_id')}, false)) AS caller, COALESCE(ca.region_code = $1${mine('organization', 'j.carrier_org_id')}, false) AS carrier
    FROM procurement.transport_job j LEFT JOIN identity.organization ro ON ro.org_id = j.requester_org_id LEFT JOIN identity.farmer rf ON rf.farmer_id = j.requester_farmer_id LEFT JOIN identity.organization ca ON ca.org_id = j.carrier_org_id
   WHERE NOT procurement.is_demo_org(j.requester_org_id) AND j.merged_into IS NULL) z WHERE caller OR carrier`;
};
async function report(c, t, period, { revenue }) {
  const iso = (await c.query('SELECT iso_code FROM registry.province WHERE province_code = $1', [t.province_code])).rows[0].iso_code; const own = CEO.filterOf(t); const args = own ? [iso, t.province_code, own] : [iso]; const P = `$${args.length + 1}`;
  const mineOrg = (id) => (own ? ` AND provincial.assigned_at('organization', ${id}, $2, now()) = $3::uuid` : ''); const ud = await has(c, 'logistics.driver_presence'); const loc = await has(c, 'logistics.local_job');
  const vehicles = (await c.query(
    `SELECT v.wheel_class, count(*)::int AS registered, count(*) FILTER (WHERE v.review_status = 'verified')::int AS verified, ${ud ? `count(*) FILTER (WHERE h.allowed AND h.expires_on >= ${OD.TODAY})::int AS hire_ok, count(*) FILTER (WHERE p.online)::int AS online` : '0 AS hire_ok, 0 AS online'},
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM procurement.transport_job j WHERE j.carrier_vehicle_id = v.carrier_vehicle_id AND j.delivered_at IS NOT NULL AND ${MONTH('j.delivered_at')} = ${P}))::int AS worked
       FROM logistics.carrier_vehicle v JOIN identity.organization o ON o.org_id = v.org_id ${ud ? 'LEFT JOIN logistics.hire_check h ON h.carrier_vehicle_id = v.carrier_vehicle_id LEFT JOIN logistics.driver_presence p ON p.carrier_vehicle_id = v.carrier_vehicle_id' : ''}
      WHERE v.status = 'active' AND o.region_code = $1 AND NOT procurement.is_demo_org(o.org_id)${mineOrg('v.org_id')} GROUP BY 1`, [...args, period])).rows
    .sort((a, b) => OD.CLASSES.indexOf(a.wheel_class) - OD.CLASSES.indexOf(b.wheel_class)).map((v) => ({ ...v, name: OD.CLASS_TH[v.wheel_class] || 'ยังไม่ระบุประเภท' }));
  const waiting = ud ? (await c.query(`SELECT count(*)::int AS k FROM logistics.join_application a JOIN identity.organization o ON o.org_id = a.org_id WHERE a.status = 'submitted' AND o.region_code = $1${mineOrg('a.org_id')}`, args)).rows[0].k : 0;
  const side = (k) => `count(*) FILTER (WHERE ${k})::int`; const D = `delivered_at IS NOT NULL AND ${MONTH('delivered_at')} = ${P}`; const N = `${MONTH('created_at')} = ${P}`;
  const j = (await c.query(`WITH z AS (${JOBS(own)}) SELECT ${side(N)} AS created, ${side(`${N} AND caller`)} AS called, ${side(D)} AS delivered, ${side(`${D} AND local`)} AS delivered_local, ${side(`${D} AND caller`)} AS delivered_caller, ${side(`${D} AND carrier`)} AS delivered_carrier, ${side(`${D} AND caller AND carrier`)} AS delivered_both,
      COALESCE(sum(price) FILTER (WHERE ${D}), 0)::float8 AS gmv, COALESCE(sum(price) FILTER (WHERE ${D} AND caller), 0)::float8 AS gmv_caller, COALESCE(sum(price) FILTER (WHERE ${D} AND carrier), 0)::float8 AS gmv_carrier, COALESCE(sum(fee) FILTER (WHERE ${D}), 0)::float8 AS fee, ${side(`${N} AND status = 'cancelled'`)} AS cancelled,
      count(DISTINCT driver_id) FILTER (WHERE ${D} AND carrier)::int AS drivers FROM z`, [...args, period])).rows[0];
  const local = loc ? (await c.query(`WITH z AS (${JOBS(own)}) SELECT count(*)::int AS asked, count(*) FILTER (WHERE z.assigned_at IS NOT NULL)::int AS found, count(*) FILTER (WHERE z.assigned_at IS NULL AND (l.state = 'no_driver' OR (z.status = 'cancelled' AND z.cancelled_by = 'system')))::int AS no_driver,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM z.assigned_at - z.created_at) / 60) FILTER (WHERE l.kind = 'now' AND z.assigned_at IS NOT NULL)::float8 AS minutes FROM z JOIN logistics.local_job l ON l.job_id = z.job_id WHERE z.caller AND ${MONTH('z.created_at')} = ${P}`, [...args, period])).rows[0] : null;
  const trend = (await c.query(`WITH z AS (${JOBS(own)}), m AS (SELECT to_char(d, 'YYYY-MM') AS period FROM generate_series((${P} || '-01')::date - interval '5 months', (${P} || '-01')::date, interval '1 month') d)
     SELECT m.period, count(z.job_id)::int AS delivered, count(z.job_id) FILTER (WHERE z.local)::int AS local, COALESCE(sum(z.price), 0)::float8 AS gmv FROM m LEFT JOIN z ON z.delivered_at IS NOT NULL AND ${MONTH('z.delivered_at')} = m.period GROUP BY 1 ORDER BY 1`, [...args, period])).rows;
  let share = null;
  if (revenue && await SP.legsReady(c)) share = (await c.query(`SELECT COALESCE(sum(buyer_amount) FILTER (WHERE buyer_territory_id = $1), 0)::float8 AS caller, COALESCE(sum(seller_amount) FILTER (WHERE seller_territory_id = $1), 0)::float8 AS carrier, count(*)::int AS items FROM provincial.fee_split WHERE status = 'active' AND revenue_type = 'transport_fee' AND $1 IN (buyer_territory_id, seller_territory_id) AND ${MONTH('paid_at')} = $2`, [t.territory_id, period])).rows[0];
  const sum = (k) => vehicles.reduce((a, v) => a + v[k], 0);
  return { vehicles, totals: { registered: sum('registered'), verified: sum('verified'), hire_ok: sum('hire_ok'), online: sum('online'), worked: sum('worked'), waiting }, jobs: revenue ? j : { ...j, fee: undefined }, local: local && { ...local, minutes: local.minutes === null ? null : Math.round(local.minutes * 10) / 10 }, trend, share };
}
module.exports = { report };
