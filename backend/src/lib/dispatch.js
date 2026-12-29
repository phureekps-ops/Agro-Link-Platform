/**
 * เครื่องจัดสรรงานเรียกรถ (ระบบขนส่งรวม ช่วง 4 — db/grant_logistics_dispatch_lg4.sql)
 *
 *   start(c, jobId)          เริ่มเสนองานตามลำดับสิทธิ์ (เรียกในธุรกรรมที่สร้างงาน)
 *   advance(c, jobId)        ปิดข้อเสนอที่หมดเวลา → เสนอรอบ/ระดับถัดไป → ระดับสุดท้าย = เปิดบนกระดานงานให้ทุกราย
 *   tick(c)                  ทุกงานที่ครบเวลา (งานตั้งเวลาทุก 15 วินาที · เรียกตอนผู้ขนส่งเปิดหน้าด้วย)
 *   accept / decline         ผู้ขนส่งตอบ — ตอบรับ = ได้งานและล็อกเวลารถในธุรกรรมเดียว · ข้อเสนอที่หมดเวลา/ถูกถอน = 409
 *   evaluate(c, job, tier)   รถทุกคันของระดับนั้น + เหตุผลที่เสนอไม่ได้ + คะแนน (ให้ทีมงานตรวจสอบได้)
 *
 * เงื่อนไขบังคับก่อนได้รับข้อเสนอ: ขนาดรถ ความจุ ตู้เย็น เอกสารไม่หมดอายุ รถไม่ถูกระงับ ว่างในปฏิทินจอง ผู้ขนส่งรับงานใหม่ได้
 * คะแนนใช้เรียงภายในระดับเดียวกันเท่านั้น — รถระดับต่ำกว่าแซงรถประจำไม่ได้ (ข้ามได้เฉพาะทีมงาน พร้อมเหตุผล)
 * องค์กรตัวอย่าง [DEMO] กับองค์กรจริงไม่เห็นงานกันและกัน
 * ลำดับการล็อก: transport_job → backup_request → dispatch_run → dispatch_offer → การจองรถ
 *
 * รถสำรอง (ช่วง 5 — lib/backup.js): ใช้ลำดับเดียวกัน แต่งานยังเป็นของรถเดิมจนกว่ารถใหม่ตอบรับ · j.backup = คำขอที่กำลังหารถ
 */
const FB = require('./fleetBooking');
const L3 = require('./freightL3');
const { TH_PROVINCE_NAME } = require('./thProvinces');
const { PERMIT_OK } = require('./border');
const NT = require('./workNotify');

const { httpErr } = FB;
const TIER_TH = { own: 'รถของเจ้าของงาน', route_primary: 'รถหลักของเส้นทาง', route_support: 'รถประจำเพิ่ม/รถสำรองของเส้นทาง', queue: 'รถในคิว', regional: 'รถในภูมิภาค', national: 'เปิดทั้งประเทศ', nearby: 'รถใกล้จุดรับ', override: 'ทีมงานเสนอข้ามลำดับ' };
const FACTORS = ['route', 'ready', 'distance', 'capacity', 'history'];
const CLASS_RANK = { motorcycle: 0.1, car: 0.4, suv: 0.6, pickup: 1, '6w': 2, '10w': 3, trailer: 4 };
const ROLE_TH = { primary: 'รถหลัก', secondary: 'รถประจำเพิ่ม', backup: 'รถสำรอง' };
const CODE_OF = Object.fromEntries(Object.entries(TH_PROVINCE_NAME).map(([k, v]) => [v, k]));
const round1 = (x) => Math.round(x * 10) / 10;
const isLocal = (j) => Boolean(j) && j.source_type === 'local'; const LD = () => require('./localDelivery'); // eslint-disable-line global-require
const clamp = (x) => Math.max(0, Math.min(1, x));
const iso = (d) => new Date(d).toISOString();

const log = (c, jobId, action, { offerId = null, tier = null, detail = {}, actor = 'system' } = {}) => c.query(
  'INSERT INTO logistics.dispatch_log (job_id, offer_id, action, tier, detail, actor) VALUES ($1, $2, $3, $4, $5, $6)', [jobId, offerId, action, tier, JSON.stringify(detail), actor],
);
const tiersOf = async (c) => (await c.query('SELECT tier, seq, enabled, timeout_minutes, batch_size, rounds FROM logistics.dispatch_tier ORDER BY seq')).rows;
async function profileFor(c, cargoType, id = null) {
  const p = (await c.query(
    `SELECT * FROM logistics.dispatch_profile WHERE ($2::uuid IS NOT NULL AND profile_id = $2) OR ($2::uuid IS NULL AND active AND ($1 = ANY (cargo_types) OR is_default)) ORDER BY is_default LIMIT 1`, [cargoType, id],
  )).rows[0];
  return p || { profile_id: null, weights: { route: 30, ready: 25, distance: 20, capacity: 15, history: 10 }, timeouts: {} };
}
const ACTIVE = ['assigned', 'picked_up', 'in_transit'];
/** งานที่กำลังหารถสำรอง: ใช้จุดนัดถ่ายของแทนจุดรับ และไม่เสนอกลับไปที่รถเดิม */
async function withBackup(c, j) {
  if (!j || !ACTIVE.includes(j.status)) return j;
  const b = (await c.query(
    `SELECT b.*, i.code AS incident_code, logistics.vehicle_key(v.license_plate, v.plate_province, v.carrier_vehicle_id) AS prior_key
       FROM logistics.backup_request b JOIN logistics.work_incident i ON i.incident_id = b.incident_id LEFT JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = b.prior_vehicle_id
      WHERE b.job_id = $1 AND b.status = 'offering' FOR UPDATE OF b`, [j.job_id],
  )).rows[0];
  if (!b) return j;
  const m = b.after_pickup ? (await c.query(`SELECT 1 FROM logistics.work_stop WHERE job_id = $1 LIMIT 1`, [j.job_id])).rowCount && await require('./multiStop').one(c, j.job_id) : null; // eslint-disable-line global-require
  const h = b.handover || j.pickup_override;   // เคยถ่ายของแล้วเปลี่ยนรถอีกครั้งก่อนถึงจุดนัด = จุดนัดเดิม
  return { ...j, ...(m ? { weight_tons: Math.max(0.001, m.on_board_tons) } : {}), backup: { ...b, skip_org: !b.prior_vehicle_id || b.incident_code === 'carrier_cancelled' }, ...(h ? { origin_province: h.province, origin_lat: h.lat, origin_lng: h.lng, duration_min: h.duration_min ?? j.duration_min } : {}) };
}
/** งานหัวลาก (ช่วง 7): ใครจัดหาหาง/ตู้ · null = งานรถทั่วไป */
const RIG = '(SELECT w.need FROM logistics.work_rig w WHERE w.job_id = transport_job.job_id) AS rig_need, (SELECT b.border_id FROM logistics.work_border b WHERE b.job_id = transport_job.job_id AND b.scope = \'cross\') AS cross_border_id';   // cross = รถไทยข้ามแดนเอง ต้องมีสิทธิ์ (ช่วง 8)
const JOB = `SELECT *, to_char(pickup_date, 'YYYY-MM-DD') AS pickup_day, ${RIG} FROM procurement.transport_job WHERE job_id = $1`;
const lockJob = async (c, id) => withBackup(c, (await c.query(`${JOB} FOR UPDATE`, [id])).rows[0]);
const offerable = (j) => Boolean(j) && (j.status === 'open' || Boolean(j.backup));
const priceOf = (j) => Number(j.backup ? j.backup.backup_price : j.system_price);
/** ช่วงเวลาที่ต้องใช้รถ (สูตรเดียวกับตอนกำหนดรถ) */
async function planOf(c, j) {
  const cfg = await FB.settings(c);
  const start = j.backup ? new Date(j.backup.pickup_at) : FB.bkk(j.pickup_day, String(j.pickup_time_from || '08:00').slice(0, 5));
  return { start, end: new Date(start.getTime() + (cfg.load_minutes + cfg.unload_minutes + (Number(j.duration_min) || 120)) * 60e3) };
}

// ---------------------------------------------------------------- รถของแต่ละระดับ
const base = (cls) => String(cls).replace(/_reefer$/, '');
const kmBetween = (a, b, x, y) => { const r = Math.PI / 180; const h = Math.sin((x - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(x * r) * Math.sin((y - b) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };

/** [{ vehicle_id, order (น้อย = ก่อน), route (0–1), why, route_truck_id?, queue_member_id?, reservation_id?, offer_minutes?, block? }] */
async function pool(c, j, tier, plan) {
  const day = FB.ymd(plan.start); const cargo = j.cargo_type; const cls = base(j.vehicle_class);
  if (tier === 'own') {
    if (!j.requester_org_id) return [];
    return (await c.query('SELECT carrier_vehicle_id AS vehicle_id FROM logistics.carrier_vehicle WHERE org_id = $1', [j.requester_org_id])).rows
      .map((r) => ({ ...r, order: [0], route: 1, why: 'รถของผู้เรียกรถเอง' }));
  }
  if (tier === 'route_primary' || tier === 'route_support') {
    return (await c.query(
      `SELECT t.carrier_vehicle_id AS vehicle_id, t.route_truck_id, t.driver_id, t.role, t.rank, r.route_no, r.name, r.offer_minutes, (r.dest_province = $3) AS exact,
              (SELECT v.reservation_id FROM logistics.route_reservation v JOIN logistics.route_round o ON o.round_id = v.round_id WHERE o.route_id = r.route_id AND v.resource_key = t.resource_key AND v.status IN ('reserved', 'confirmed')
                  AND tstzrange(v.plan_start_at, v.plan_end_at) && tstzrange($6::timestamptz, $7::timestamptz) ORDER BY v.plan_start_at LIMIT 1) AS reservation_id,
              CASE WHEN r.max_trips_per_day IS NOT NULL AND r.max_trips_per_day <= (SELECT count(DISTINCT f.job_id) FROM logistics.dispatch_offer f JOIN logistics.route_truck x ON x.route_truck_id = f.route_truck_id JOIN procurement.transport_job k ON k.job_id = f.job_id
                  WHERE f.status = 'accepted' AND x.route_id = r.route_id AND k.pickup_date = $5::date AND k.status <> 'cancelled') THEN 'route_daily_limit'
                WHEN NOT (EXTRACT(dow FROM $5::date)::smallint = ANY (t.days)) THEN 'day_off' WHEN t.effective_from > $5::date OR t.effective_until < $5::date THEN 'out_of_period' END AS block
         FROM logistics.route_truck t JOIN logistics.transport_route r ON r.route_id = t.route_id
        WHERE t.status = 'active' AND r.status = 'active' AND t.role = ANY($1::text[]) AND r.origin_province = $2
          AND ($3 = r.dest_province OR $3 = ANY (r.service_provinces) OR EXISTS (SELECT 1 FROM jsonb_array_elements(r.stops) s WHERE s->>'province' = $3))
          AND (cardinality(r.cargo_types) = 0 OR $4 = ANY (r.cargo_types)) AND (cardinality(r.vehicle_classes) = 0 OR $8 = ANY (r.vehicle_classes))`,
      [tier === 'route_primary' ? ['primary'] : ['secondary', 'backup'], j.origin_province, j.dest_province, cargo, day, iso(plan.start), iso(plan.end), cls],
    )).rows.map((r) => ({ ...r, order: [r.role === 'backup' ? 1 : 0, r.rank], route: r.exact ? 1 : 0.8, why: `${ROLE_TH[r.role]}ลำดับ ${r.rank} ของเส้นทาง ${r.route_no} ${r.name}` }));
  }
  if (tier === 'queue') {
    return (await c.query(
      `SELECT m.carrier_vehicle_id AS vehicle_id, m.member_id AS queue_member_id, m.driver_id, m.member_type, m.priority, m.accepting_since, q.queue_id, q.owner_org_id, q.queue_no, q.name, q.priority_level, ($3 = ANY (q.dest_provinces)) AS exact,
              CASE WHEN m.state <> 'active' THEN 'queue_unavailable' WHEN NOT (EXTRACT(dow FROM $5::date)::smallint = ANY (q.open_days)) THEN 'queue_closed_day'
                   WHEN q.open_from IS NOT NULL AND NOT (CASE WHEN q.open_from < q.open_to THEN $6::time >= q.open_from AND $6::time < q.open_to ELSE $6::time >= q.open_from OR $6::time < q.open_to END) THEN 'queue_closed_hours' END AS block
         FROM logistics.v_truck_queue_member m JOIN logistics.truck_queue q ON q.queue_id = m.queue_id
        WHERE m.state IN ('active', 'unavailable') AND q.status = 'active' AND q.province = $1 AND (cardinality(q.dest_provinces) = 0 OR $3 = ANY (q.dest_provinces))
          AND (cardinality(q.cargo_types) = 0 OR $4 = ANY (q.cargo_types)) AND (cardinality(q.vehicle_classes) = 0 OR $2 = ANY (q.vehicle_classes))
        ORDER BY (q.priority_level = 'general'), (m.member_type = 'backup'), m.priority, m.accepting_since LIMIT 500`,
      [j.origin_province, cls, j.dest_province, cargo, day, new Date(plan.start.getTime() + 7 * 3600e3).toISOString().slice(11, 16)],
    )).rows.filter((r) => !j.only_queue || r.queue_id === j.only_queue).map((r) => ({ ...r, order: [j.held && r.vehicle_id === j.held ? -1 : r.priority_level === 'contract' ? 0 : 1, r.member_type === 'backup' ? 1 : 0, r.priority], since: r.accepting_since, route: r.exact ? 1 : 0.7, why: `อยู่ในคิว ${r.queue_no} ${r.name}${r.priority_level === 'contract' ? ' (คิวตามสัญญา)' : ''}` }));
  }
  // ภูมิภาค: พื้นที่ให้บริการของผู้ขนส่งครอบคลุมจังหวัดต้นทาง หรือทะเบียนรถอยู่ภาคเดียวกัน
  const code = CODE_OF[j.origin_province]; const dest = CODE_OF[j.dest_province]; const region = L3.regionOf(code);
  if (!region) return [];
  const near = Object.entries(TH_PROVINCE_NAME).filter(([k]) => L3.regionOf(k) === region).map(([, v]) => v);
  const covers = (p) => `(${p}::text IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(vp.service_regions) x WHERE x = ${p} OR x LIKE ${p} || '-%'))`;
  return (await c.query(
    `SELECT v.carrier_vehicle_id AS vehicle_id, ${covers('$1')} AS covers_from, ${covers('$2')} AS covers_to, v.plate_province FROM logistics.carrier_vehicle v LEFT JOIN partner.vendor_profile vp ON vp.org_id = v.org_id
      WHERE v.status = 'active' AND (${covers('$1')} OR v.plate_province = ANY($3::text[])) ORDER BY (v.plate_province = $4) DESC, v.updated_at DESC LIMIT 300`, [code, dest, near, j.origin_province],
  )).rows.map((r) => ({ ...r, order: [0], route: r.covers_from && r.covers_to ? 1 : r.covers_from ? 0.7 : 0.4, why: r.covers_from ? `พื้นที่ให้บริการครอบคลุม ${j.origin_province}` : `รถทะเบียน${r.plate_province} อยู่${L3.REGION_TH[region]}` }));
}

/** ข้อมูลจริงของรถสำหรับตรวจเงื่อนไขและให้คะแนน */
async function facts(c, j, plan, list) {
  const vids = [...new Set(list.map((x) => x.vehicle_id))];
  if (!vids.length) return new Map();
  const reserve = list.map((x) => x.reservation_id).filter(Boolean);
  const rows = (await c.query(
    `WITH v AS (SELECT v.*, logistics.vehicle_key(v.license_plate, v.plate_province, v.carrier_vehicle_id) AS key FROM logistics.carrier_vehicle v WHERE v.carrier_vehicle_id = ANY($1::uuid[]))
     SELECT v.carrier_vehicle_id, v.org_id, v.key, v.license_plate, v.plate_province, v.wheel_class, v.body_type, v.capacity_ton::float8 AS capacity_ton, v.is_refrigerated, v.volume_cbm::float8 AS volume_cbm, v.temp_min_c::float8 AS temp_min_c, v.temp_max_c::float8 AS temp_max_c, v.status, v.review_status, o.org_name,
            (v.insurance_expires_on < $4::date) AS insurance_expired, (v.registration_expires_on < $4::date) AS registration_expired, (v.permit_expires_on < $4::date) AS permit_expired,
            (SELECT s.require_doc_dates FROM logistics.transport_settings s) AND (v.insurance_expires_on IS NULL OR v.registration_expires_on IS NULL) AS dates_missing,
            procurement.transport_member_status(v.org_id) AS member, procurement.transport_fee_blocked(v.org_id) AS fee_blocked, procurement.vehicle_membership_ok(v.carrier_vehicle_id) AS vehicle_paid,
            (procurement.is_demo_org(v.org_id) = procurement.is_demo_org($5)) AS same_world, (SELECT require_verified FROM logistics.transport_settings) AS require_verified,
            EXISTS (SELECT 1 FROM logistics.resource_booking b WHERE b.resource_key = v.key AND b.status <> 'cancelled' AND b.period && tstzrange($2::timestamptz, $3::timestamptz)
                    AND NOT (b.source_kind = 'route_reservation' AND (b.source_id = ANY($6::uuid[]) OR EXISTS (SELECT 1 FROM logistics.route_reservation z WHERE z.reservation_id = b.source_id AND z.status = 'reserved' AND z.release_at <= now())))
                    AND NOT (b.source_kind = 'freight_hold' AND b.source_id IS NOT DISTINCT FROM $9::uuid)) AS busy,
            EXISTS (SELECT 1 FROM logistics.resource_booking b WHERE b.resource_key = v.key AND b.status <> 'cancelled' AND b.period && tstzrange($2::timestamptz - interval '3 hours', $3::timestamptz + interval '3 hours')) AS tight,
            ($7::uuid IS NULL OR ${PERMIT_OK('carrier_vehicle_id', 'v.carrier_vehicle_id', '$7::uuid', '$4')}) AS permit_ok,
            ($8::uuid IS NULL OR v.org_id = (SELECT r.carrier_org_id FROM logistics.rate_contract r WHERE r.contract_id = $8)) AS contract_ok,
            loc.last_lat::float8 AS lat, loc.last_lng::float8 AS lng, h.done, h.on_time, q.replaced, f.asked, f.said_yes
       FROM v JOIN identity.organization o ON o.org_id = v.org_id
       LEFT JOIN LATERAL (SELECT k.last_lat, k.last_lng FROM procurement.transport_job k WHERE k.carrier_vehicle_id = v.carrier_vehicle_id AND k.last_located_at > now() - interval '12 hours' ORDER BY k.last_located_at DESC LIMIT 1) loc ON true
       LEFT JOIN LATERAL (SELECT count(*)::int AS done, (count(*) FILTER (WHERE k.plan_end_at IS NULL OR k.delivered_at <= k.plan_end_at + interval '30 minutes'))::int AS on_time
                            FROM procurement.transport_job k WHERE k.carrier_org_id = v.org_id AND k.delivered_at > now() - interval '180 days') h ON true
       LEFT JOIN LATERAL (SELECT count(*)::int AS replaced FROM logistics.backup_request w WHERE w.prior_org_id = v.org_id AND w.status = 'confirmed' AND w.confirmed_at > now() - interval '180 days') q ON true
       LEFT JOIN LATERAL (SELECT count(*)::int AS asked, (count(*) FILTER (WHERE x.status = 'accepted'))::int AS said_yes FROM logistics.dispatch_offer x
                           WHERE x.org_id = v.org_id AND x.status IN ('accepted', 'declined', 'expired') AND x.offered_at > now() - interval '90 days') f ON true`,
    [vids, iso(plan.start), iso(plan.end), FB.ymd(plan.end), j.requester_org_id, reserve, j.cross_border_id || null, j.backup ? null : j.contract_id || null, j.hold_id || null],
  )).rows;
  return new Map(rows.map((r) => [r.carrier_vehicle_id, r]));
}
/** เหตุผลที่เสนอไม่ได้ (null = ผ่านทุกเงื่อนไข) */
function blocked(j, x, v) {
  if (!v || !v.same_world) return 'other_world';
  if (j.backup && (v.key === j.backup.prior_key || (j.backup.skip_org && v.org_id === j.backup.prior_org_id))) return 'replaced_truck';
  if (x.block) return x.block;
  if (v.status !== 'active') return 'vehicle_inactive';
  if (v.review_status === 'suspended') return 'vehicle_suspended';
  if (v.require_verified && v.review_status !== 'verified') return 'vehicle_not_verified';
  if (v.member !== 'member' || !v.vehicle_paid) return 'membership_required';
  if (v.fee_blocked) return 'fee_overdue';
  if (v.contract_ok === false) return 'not_contract_carrier';   // งานราคาตามสัญญา: เฉพาะคู่สัญญา (ช่วง 9)
  if (v.permit_ok === false) return 'no_border_permit';
  if (j.rig_need && v.body_type !== 'tractor') return 'not_tractor';
  if (!j.rig_need && v.body_type === 'tractor') return 'tractor_only';
  if (!v.wheel_class) return 'class_unknown';
  if (CLASS_RANK[v.wheel_class] < CLASS_RANK[base(j.vehicle_class)]) return 'class_too_small';
  if (!(v.capacity_ton > 0)) return 'capacity_unknown';
  const no = FB.unfit(j, v); if (no.length) return no[0].code;   // น้ำหนัก ความเย็น ปริมาตร ช่วงอุณหภูมิ
  if (v.insurance_expired) return 'insurance_expired';
  if (v.registration_expired) return 'registration_expired';
  if (v.permit_expired) return 'permit_expired';
  if (v.dates_missing) return 'dates_missing';
  if (v.busy) return 'busy';
  return null;
}
function score(j, x, v, weights) {
  const near = v.lat !== null && v.lng !== null ? clamp(1 - kmBetween(v.lat, v.lng, Number(j.origin_lat), Number(j.origin_lng)) / 200)
    : v.plate_province === j.origin_province ? 1 : L3.matchLevel(v.plate_province, j.origin_province) === 'same_region' ? 0.5 : 0.2;
  const hist = [v.done >= 3 ? v.on_time / v.done : null, v.asked >= 3 ? v.said_yes / v.asked : null, v.done + (v.replaced || 0) >= 3 ? v.done / (v.done + (v.replaced || 0)) : null].filter((y) => y !== null);
  const f = {
    route: x.route, ready: x.reservation_id ? 1 : v.tight ? 0.5 : 1, distance: near, capacity: clamp(Number(j.weight_tons) / v.capacity_ton / 0.7),
    history: hist.length ? hist.reduce((a, b) => a + b, 0) / hist.length : 0.5,   // ยังไม่มีประวัติพอ = กลาง
  };
  const sum = FACTORS.reduce((a, k) => a + Number(weights[k] || 0), 0) || 1;
  return { total: round1(FACTORS.reduce((a, k) => a + Number(weights[k] || 0) * f[k], 0) / sum * 100), parts: Object.fromEntries(FACTORS.map((k) => [k, Math.round(f[k] * 100)])) };
}
const cmp = (a, b) => { for (let i = 0; i < Math.max(a.order.length, b.order.length); i += 1) { const d = (a.order[i] || 0) - (b.order[i] || 0); if (d) return d; } return b.score - a.score || new Date(a.since || 0) - new Date(b.since || 0) || (a.license_plate < b.license_plate ? -1 : 1); };

/** รถทุกคันของระดับ เรียงแล้ว: ผ่านเงื่อนไขก่อน · block = เหตุผลที่เสนอไม่ได้ */
async function evaluate(c, j, tier, plan, profile) {
  const list = await pool(c, j, tier, plan);
  const F = await facts(c, j, plan, list);
  const seen = new Set();
  return list.map((x) => {
    const v = F.get(x.vehicle_id); const block = blocked(j, x, v);
    const s = v ? score(j, x, v, profile.weights) : { total: 0, parts: {} };
    return { ...x, block, score: s.total, parts: s.parts, org_id: v && v.org_id, key: v && v.key, license_plate: v && v.license_plate, carrier_name: v && v.org_name, capacity_ton: v && v.capacity_ton };
  }).filter((x) => x.block !== 'other_world').sort((a, b) => (a.block ? 1 : 0) - (b.block ? 1 : 0) || cmp(a, b))
    .filter((x) => { const k = j.each_queue ? `${x.key}|${x.queue_id || ''}` : x.key; if (seen.has(k)) return false; seen.add(k); return true; });   // รถคันจริงคันเดียวกันนับครั้งเดียว (ขอราคาขนส่ง: นับแยกคิว)
}

// ---------------------------------------------------------------- งานเสนอราคา: รถประจำเสนอก่อน (grant_truck_tier_tq1.sql)
const FIRST = ['own', 'route_primary', 'route_support', 'queue'];
/** รถประจำของพื้นที่ที่รับงานนี้ได้จริง เรียงตามลำดับสิทธิ์เดียวกับงานราคาระบบ · org = เฉพาะบริษัทนี้ */
async function regulars(c, jobId, org = null) {
  const j = (await c.query(JOB, [jobId])).rows[0]; if (!j) return [];
  const plan = await planOf(c, j); const profile = await profileFor(c, j.cargo_type); const on = new Set((await tiersOf(c)).filter((t) => t.enabled).map((t) => t.tier));
  const forced = new Set((await c.query(`SELECT carrier_vehicle_id FROM logistics.truck_tier_set WHERE tier = 'regular'`)).rows.map((r) => r.carrier_vehicle_id));
  const out = []; const seen = new Set();
  for (const tier of [...FIRST.filter((t) => on.has(t)), ...(forced.size ? ['regional'] : [])]) {
    // eslint-disable-next-line no-await-in-loop
    for (const x of await evaluate(c, j, tier, plan, profile)) if (!x.block && !seen.has(x.key) && (!org || x.org_id === org) && (tier !== 'regional' || forced.has(x.vehicle_id))) { seen.add(x.key); out.push({ ...x, tier }); }
  }
  if (!out.length) return out;
  const reg = new Set((await c.query(`SELECT v FROM unnest($1::uuid[]) v WHERE logistics.truck_tier(v) = 'regular'`, [out.map((x) => x.vehicle_id)])).rows.map((r) => r.v));
  return out.filter((x) => x.tier === 'own' || reg.has(x.vehicle_id));
}
/** เริ่มช่วงรถประจำเสนอก่อน · ไม่มีรถประจำที่รับงานนี้ได้ หรือตั้งเป็น 0 นาที = เปิดทุกรายทันที · ไม่เกินครึ่งหนึ่งของเวลารับข้อเสนอ */
async function regularFirst(c, jobId, actor = 'system') {
  await c.query('SAVEPOINT regular_first');
  try {
    const mins = (await c.query('SELECT bid_regular_minutes AS m FROM logistics.transport_settings')).rows[0].m; const list = mins > 0 ? await regulars(c, jobId) : [];
    const j = (await c.query(`UPDATE procurement.transport_job SET bid_regular_until = CASE WHEN $2::int > 0 THEN LEAST(now() + make_interval(mins => $2::int), now() + (COALESCE(bid_closes_at, 'infinity') - now()) / 2) END
                               WHERE job_id = $1 AND pricing_mode = 'bidding' AND status = 'open' RETURNING *`, [jobId, list.length ? mins : 0])).rows[0];
    if (j && j.bid_regular_until) {
      await log(c, jobId, 'regular_first', { detail: { trucks: list.length, until: j.bid_regular_until }, actor });
      const at = new Date(j.bid_regular_until).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' });
      for (const org of [...new Set(list.map((x) => x.org_id))].filter((o) => o !== j.requester_org_id).slice(0, 50)) {
        // eslint-disable-next-line no-await-in-loop
        await NT.add(c, { org }, { kind: 'transport_job', id: jobId }, `งานเสนอราคา ${j.job_no} · รถประจำเสนอก่อนถึง ${at} น.`, `${j.origin_province} → ${j.dest_province} · ${j.cargo_desc} ${Number(j.weight_tons)} ตัน`, '/logistics/dashboard.html?page=transport-jobs');
      }
    }
    await c.query('RELEASE SAVEPOINT regular_first'); return j ? j.bid_regular_until : null;
  } catch (e) { console.error('[dispatch] regular first failed', jobId, e.message); await c.query('ROLLBACK TO SAVEPOINT regular_first'); return null; }
}

// ---------------------------------------------------------------- เดินลำดับ
const loadRun = async (c, id) => (await c.query('SELECT * FROM logistics.dispatch_run WHERE job_id = $1 FOR UPDATE', [id])).rows[0];
const minutesFor = (t, profile, x) => (x && x.offer_minutes && t.tier.startsWith('route_') ? x.offer_minutes : Number(profile.timeouts[t.tier]) || t.timeout_minutes);
async function makeOffer(c, j, { tier, round, x, minutes, seconds = minutes * 60 }) {
  const o = (await c.query(
    `INSERT INTO logistics.dispatch_offer (job_id, org_id, carrier_vehicle_id, driver_id, resource_key, tier, round, route_truck_id, queue_member_id, reservation_id, price, score, breakdown, reason, expires_at, backup_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now() + make_interval(secs => $15::int), $16) RETURNING offer_id, expires_at`,
    [j.job_id, x.org_id, x.vehicle_id, x.driver_id || null, x.key, tier, round, x.route_truck_id || null, x.queue_member_id || null, x.reservation_id || null, priceOf(j), x.score, JSON.stringify(x.parts), x.why, seconds, j.backup ? j.backup.backup_id : null],
  )).rows[0];
  await log(c, j.job_id, 'offered', { offerId: o.offer_id, tier, detail: { plate: x.license_plate, score: x.score, why: x.why, minutes: Math.round(seconds / 6) / 10 } });
  return o;
}
const count = (list) => list.reduce((a, x) => ({ ...a, [x.block]: (a[x.block] || 0) + 1 }), {});

async function toBoard(c, j, { actor = 'system', detail = {} } = {}) {
  await c.query(`UPDATE logistics.dispatch_run SET status = 'board', tier = 'national', round = 0, resume_tier = NULL, board_at = now(), updated_at = now() WHERE job_id = $1`, [j.job_id]);
  await log(c, j.job_id, 'opened_nationwide', { tier: 'national', detail, actor });
}

/** ข้อเสนอที่รถเพิ่งติดงานอื่นในเวลาเดียวกัน (รับงานอื่นไปแล้ว/ถูกจอง) — ไม่ต้องรอจนหมดเวลา */
const NOW_BUSY = `EXISTS (SELECT 1 FROM logistics.resource_booking b WHERE b.resource_key = o.resource_key AND b.status <> 'cancelled' AND b.period && tstzrange(r.plan_start_at, GREATEST(COALESCE((o.breakdown->>'plan_end')::timestamptz, r.plan_end_at), r.plan_start_at)) AND b.trip_key IS DISTINCT FROM 'transport_job:' || (o.breakdown->>'trip') AND NOT (b.source_kind = 'freight_hold' AND b.source_id::text IS NOT DISTINCT FROM (o.breakdown->>'hold'))
  AND NOT (b.source_kind = 'route_reservation' AND b.source_id IS NOT DISTINCT FROM o.reservation_id))`;

/** เดินต่อจนมีข้อเสนอที่รอตอบ หรือเปิดทั้งประเทศ — j ต้องล็อกแล้ว · คืนสถานะ run */
async function step(c, j) {
  const run = await loadRun(c, j.job_id);
  if (!run || run.status !== 'offering' || !offerable(j)) return run;
  for (const o of (await c.query(`UPDATE logistics.dispatch_offer SET status = 'expired', responded_at = now(), responded_by = 'system' WHERE job_id = $1 AND status = 'offered' AND expires_at <= now() RETURNING offer_id, tier`, [j.job_id])).rows) {
    // eslint-disable-next-line no-await-in-loop
    await log(c, j.job_id, 'offer_expired', { offerId: o.offer_id, tier: o.tier });
  }
  for (const o of (await c.query(`UPDATE logistics.dispatch_offer o SET status = 'withdrawn', responded_at = now(), responded_by = 'system' FROM logistics.dispatch_run r WHERE r.job_id = o.job_id AND o.job_id = $1 AND o.status = 'offered' AND ${NOW_BUSY} RETURNING o.offer_id, o.tier`, [j.job_id])).rows) {
    // eslint-disable-next-line no-await-in-loop
    await log(c, j.job_id, 'truck_became_busy', { offerId: o.offer_id, tier: o.tier });
  }
  if ((await c.query(`SELECT 1 FROM logistics.dispatch_offer WHERE job_id = $1 AND status = 'offered'`, [j.job_id])).rowCount) return run;
  if (isLocal(j)) return LD().step(c, j, run, { makeOffer, toBoard });   // งานในพื้นที่: รถใกล้จุดรับ ไม่ใช้ลำดับคิว/เส้นทาง
  const plan = { start: run.plan_start_at, end: run.plan_end_at };
  if (run.queue_id) return stepQueue(c, j, run, plan);   // ผู้ซื้อเลือกคิวไว้แล้ว (grant_market_sourcing_sp2.sql)
  if (plan.start.getTime() <= Date.now()) { await toBoard(c, j, { detail: { why: 'pickup_time_reached' } }); return { ...run, status: 'board' }; }
  const profile = await profileFor(c, j.cargo_type, run.profile_id);
  const tiers = await tiersOf(c);
  let { tier, round } = run;
  if (tier === 'override') { tier = run.resume_tier || 'national'; }
  const tried = new Set((await c.query('SELECT resource_key FROM logistics.dispatch_offer WHERE job_id = $1 AND offered_at >= $2', [j.job_id, run.started_at])).rows.map((r) => r.resource_key));
  const startSeq = (tiers.find((t) => t.tier === tier) || { seq: 99 }).seq;
  for (const t of tiers.filter((x) => x.seq >= startSeq)) {
    if (t.tier === 'national') break;
    if (t.tier !== tier) { tier = t.tier; round = 0; }
    if (!t.enabled || round >= t.rounds) continue;
    // eslint-disable-next-line no-await-in-loop
    const all = await evaluate(c, j, t.tier, plan, profile);
    let ok = all.filter((x) => !x.block && !tried.has(x.key));
    // ภูมิภาค: บริษัทละหนึ่งคันต่อรอบ เพื่อกระจายงาน
    if (t.tier === 'regional') { const orgs = new Set(); ok = ok.filter((x) => { if (orgs.has(x.org_id)) return false; orgs.add(x.org_id); return true; }); }
    const pick = ok.slice(0, t.batch_size);
    if (!pick.length) {
      if (round === 0) await log(c, j.job_id, 'tier_skipped', { tier: t.tier, detail: { trucks: all.length, reasons: count(all.filter((x) => x.block)) } }); // eslint-disable-line no-await-in-loop
      continue;
    }
    round += 1;
    // eslint-disable-next-line no-await-in-loop
    await c.query('UPDATE logistics.dispatch_run SET tier = $2, round = $3, resume_tier = NULL, updated_at = now() WHERE job_id = $1', [j.job_id, t.tier, round]);
    // eslint-disable-next-line no-await-in-loop
    for (const x of pick) await makeOffer(c, j, { tier: t.tier, round, x, minutes: minutesFor(t, profile, x) });
    return { ...run, tier: t.tier, round };
  }
  await toBoard(c, j);
  return { ...run, status: 'board', tier: 'national' };
}

/**
 * งานที่ผู้ซื้อตกลงราคากับคิวไว้แล้ว: เสนอรถที่กันไว้ก่อน แล้วรถอื่นในคิวเดียวกันตามลำดับคิว — ไม่ออกไปคิวอื่นหรือกระดานงานเอง
 * ไม่มีรถรับ = แจ้งผู้ซื้อครั้งเดียว รถในคิวที่ว่างทีหลังยังได้รับข้อเสนอต่อ
 */
async function stepQueue(c, j, run, plan) {
  const hold = run.hold_id ? (await c.query(`SELECT hold_id, carrier_vehicle_id FROM logistics.freight_hold WHERE hold_id = $1 AND status = 'active'`, [run.hold_id])).rows[0] : null;
  Object.assign(j, { only_queue: run.queue_id, held: hold && hold.carrier_vehicle_id, hold_id: hold && hold.hold_id }); const t = (await tiersOf(c)).find((x) => x.tier === 'queue'); const profile = await profileFor(c, j.cargo_type, run.profile_id);
  const tried = new Set((await c.query('SELECT resource_key FROM logistics.dispatch_offer WHERE job_id = $1 AND offered_at >= $2', [j.job_id, run.started_at])).rows.map((r) => r.resource_key));
  const all = plan.start.getTime() > Date.now() ? await evaluate(c, j, 'queue', plan, profile) : []; const x = all.find((y) => !y.block && !tried.has(y.key));
  if (!x) {
    if (!run.queue_empty_at) { await log(c, j.job_id, 'queue_empty', { tier: 'queue', detail: { trucks: all.length, reasons: count(all.filter((y) => y.block)) } }); await require('./freightAsk').queueEmpty(c, j); await require('./ceoDispatch').queueEmpty(c, j); } // eslint-disable-line global-require
    await c.query('UPDATE logistics.dispatch_run SET queue_empty_at = COALESCE(queue_empty_at, now()), updated_at = now() WHERE job_id = $1', [j.job_id]); return run;
  }
  await c.query(`UPDATE logistics.dispatch_run SET tier = 'queue', round = LEAST(round + 1, 1000), queue_empty_at = NULL, updated_at = now() WHERE job_id = $1`, [j.job_id]);
  await makeOffer(c, j, { tier: 'queue', round: Math.min(run.round + 1, 1000), x: { ...x, parts: { ...x.parts, ...(hold && x.vehicle_id === hold.carrier_vehicle_id ? { hold: hold.hold_id } : {}) } }, minutes: minutesFor(t, profile, x) }); return run;
}
/** (ในธุรกรรมที่สร้างงาน) เริ่มเสนองานให้คิวที่ผู้ซื้อเลือก */
async function startQueue(c, jobId, { queueId, holdId, actor }) {
  const j = await lockJob(c, jobId); const plan = await planOf(c, j); const p = await profileFor(c, j.cargo_type);
  await c.query(`INSERT INTO logistics.dispatch_run (job_id, tier, profile_id, plan_start_at, plan_end_at, queue_id, hold_id) VALUES ($1, 'queue', $2, $3, $4, $5, $6)`, [jobId, p.profile_id, plan.start.toISOString(), plan.end.toISOString(), queueId, holdId]);
  await log(c, jobId, 'started', { actor, detail: { profile: p.name, queue_id: queueId } }); return step(c, j);
}
/** ผู้ซื้อเปิดให้รถอื่นรับแทนคิวที่เลือก */
async function leaveQueue(c, jobId, actor) {
  const j = await lockJob(c, jobId); if (!offerable(j)) throw httpErr(409, 'job_taken'); await withdrawLive(c, jobId, actor); await c.query('UPDATE logistics.dispatch_run SET queue_id = NULL, hold_id = NULL, queue_empty_at = NULL WHERE job_id = $1', [jobId]);
  await log(c, jobId, 'left_queue', { actor }); if (await enabled(c)) return start(c, jobId, { actor }); return toBoard(c, j, { actor });
}

const enabled = async (c) => { const r = (await c.query('SELECT dispatch_enabled FROM logistics.transport_settings')).rows[0]; return Boolean(r && r.dispatch_enabled); };
/** เริ่มจัดสรรงานราคาระบบที่เพิ่งสร้าง */
async function start(c, jobId, { actor = 'system', force = false } = {}) {
  const on = force || await enabled(c);
  const j = await lockJob(c, jobId);
  if (!offerable(j) || (!j.backup && j.pricing_mode !== 'fixed')) return null;
  if (isLocal(j)) return LD().start(c, j, { actor });
  if (!on && !j.backup) return null;
  const plan = await planOf(c, j); const p = await profileFor(c, j.cargo_type); const first = (await tiersOf(c))[0];
  await c.query('SELECT logistics.release_due_reservations()');
  await c.query(
    `INSERT INTO logistics.dispatch_run (job_id, tier, profile_id, plan_start_at, plan_end_at, backup_id) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (job_id) DO UPDATE SET status = 'offering', backup_id = EXCLUDED.backup_id, tier = EXCLUDED.tier, round = 0, resume_tier = NULL, profile_id = EXCLUDED.profile_id, plan_start_at = EXCLUDED.plan_start_at, plan_end_at = EXCLUDED.plan_end_at, started_at = clock_timestamp(), board_at = NULL, closed_at = NULL, closed_reason = NULL, updated_at = now()`,
    [jobId, first.tier, p.profile_id, plan.start.toISOString(), plan.end.toISOString(), j.backup ? j.backup.backup_id : null],
  );
  await log(c, jobId, 'started', { actor, detail: { profile: p.name, backup_no: j.backup ? j.backup.backup_no : undefined } });
  // ปิดการจัดสรรอัตโนมัติ: งานใหม่ขึ้นกระดานตามเดิม (ไม่มี run) · รถสำรองต้องมี run เพื่อขึ้นกระดานพร้อมราคาและจุดนัด
  if (j.backup && !on) { await toBoard(c, j); return loadRun(c, jobId); }
  return step(c, j);
}
async function txn(c, fn) {
  await c.query('BEGIN');
  try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
}
/** (เปิดธุรกรรมเอง) งานเดียว */
const advance = (c, jobId) => txn(c, async () => { const j = await lockJob(c, jobId); return j ? step(c, j) : null; });
/** (เปิดธุรกรรมเอง) ทุกงานที่ไม่มีข้อเสนอรอตอบแล้ว · คืนจำนวน */
async function tick(c, limit = 100) {
  const due = (await c.query(
    `SELECT r.job_id FROM logistics.dispatch_run r WHERE r.status = 'offering' AND NOT EXISTS (SELECT 1 FROM logistics.dispatch_offer o WHERE o.job_id = r.job_id AND o.status = 'offered' AND o.expires_at > now() AND NOT ${NOW_BUSY}) ORDER BY r.updated_at LIMIT $1`, [limit],
  )).rows;
  for (const { job_id: id } of due) {
    // eslint-disable-next-line no-await-in-loop
    await advance(c, id).catch((e) => console.error('[dispatch] advance failed', id, e.message));
  }
  return due.length;
}

// ---------------------------------------------------------------- ตอบข้อเสนอ
/** ข้อเสนอ + งานที่ล็อกแล้ว · me = เจ้าของรถ */
async function lockOffer(c, offerId, me) {
  const at = (await c.query('SELECT job_id FROM logistics.dispatch_offer WHERE offer_id = $1 AND org_id = $2', [offerId, me])).rows[0];
  if (!at) throw httpErr(404, 'offer_not_found');
  const j = await lockJob(c, at.job_id); await loadRun(c, at.job_id);
  const o = (await c.query('SELECT * FROM logistics.dispatch_offer WHERE offer_id = $1 FOR UPDATE', [offerId])).rows[0];
  if (o.status !== 'offered') throw httpErr(409, o.status === 'expired' ? 'offer_expired' : 'offer_closed', { status: o.status });
  if (o.expires_at.getTime() <= Date.now()) throw httpErr(409, 'offer_expired');
  if (!offerable(j) || (o.backup_id || null) !== (j.backup ? j.backup.backup_id : null)) throw httpErr(409, 'job_taken');
  return { j, o };
}
/**
 * ตอบรับ: award(j, orgId, price) และ assign({ j, me, vehicle, driver, plan }) มาจาก routes/transportJobs.js (ใช้กติกาเดียวกับการรับงานปกติ)
 * ไม่ระบุคนขับ = ใช้คนขับประจำของรถในเส้นทาง/คิว ถ้าว่าง · ยังไม่มี = ล็อกรถก่อน กำหนดคนขับทีหลัง
 */
async function accept(c, { offerId, me, driverId = null, actor, award, assign }) {
  const { j, o } = await lockOffer(c, offerId, me); if (isLocal(j)) await LD().beforeAccept(c, o, driverId, j);
  const vehicle = (await c.query(`SELECT * FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2 AND status = 'active'`, [o.carrier_vehicle_id, me])).rows[0];
  if (!vehicle) throw httpErr(409, 'vehicle_inactive');
  const run = await loadRun(c, j.job_id); const plan = isLocal(j) ? LD().acceptPlan(run, o) : { start: run.plan_start_at, end: run.plan_end_at };
  let driver = null;
  const wanted = driverId || o.driver_id;
  if (wanted) {
    driver = (await c.query(`SELECT * FROM logistics.carrier_driver WHERE driver_id = $1 AND org_id = $2 AND status = 'active'`, [wanted, me])).rows[0] || null;
    if (!driver && driverId) throw httpErr(404, 'driver_not_found');
    // คนขับประจำติดงานหรือเอกสารไม่พร้อม: ไม่ใช้ค่าอัตโนมัติ
    if (driver && !driverId) {
      const r = FB.readiness({ driver, end: plan.end, cfg: await FB.settings(c) });
      if (r.errors.length || (await FB.conflicts(c, { me, driverId: driver.driver_id, start: plan.start, end: plan.end })).some((k) => !(k.source_kind === 'route_reservation' && k.source_id === o.reservation_id))) driver = null;
    }
  }
  if (isLocal(j) && j.quote?.delivery_window && !driver) throw httpErr(409,'driver_required');
  await c.query(`UPDATE logistics.dispatch_offer SET status = 'accepted', responded_at = now(), responded_by = $2 WHERE offer_id = $1`, [o.offer_id, actor]);
  await log(c, j.job_id, 'offer_accepted', { offerId: o.offer_id, tier: o.tier, actor });
  if (j.backup) await require('./backup').handover(c, { j, me, plate: vehicle.license_plate, actor }); // eslint-disable-line global-require
  await award(j, me, Number(o.price));
  if (run.hold_id) await c.query(`UPDATE logistics.freight_hold SET status = CASE WHEN carrier_vehicle_id = $2 THEN 'used' ELSE 'released' END, updated_at = now() WHERE hold_id = $1 AND status = 'active'`, [run.hold_id, vehicle.carrier_vehicle_id]);
  const reservation = o.reservation_id && (await c.query(`SELECT 1 FROM logistics.route_reservation WHERE reservation_id = $1 AND status IN ('reserved', 'confirmed')`, [o.reservation_id])).rowCount ? o.reservation_id : null;
  const out = await assign({ j, me, vehicle, driver, plan, reservation }); if (isLocal(j)) await LD().accepted(c, j, o, { plate: vehicle.license_plate, driver });
  return { ok: true, job_id: j.job_id, job_no: j.job_no, agreed_price: Number(o.price), needs_driver: !driver, ...out };
}
async function decline(c, { offerId, me, reason, actor }) {
  const { j, o } = await lockOffer(c, offerId, me);
  await c.query(`UPDATE logistics.dispatch_offer SET status = 'declined', responded_at = now(), responded_by = $2, decline_reason = $3 WHERE offer_id = $1`, [o.offer_id, actor, reason || null]);
  await log(c, j.job_id, 'offer_declined', { offerId: o.offer_id, tier: o.tier, detail: { reason: reason || null }, actor });
  await step(c, j);
  return { ok: true };
}

// ---------------------------------------------------------------- ทีมงานข้ามลำดับ
const REASONS = { perishable: 'สินค้าเสี่ยงเสียหาย', truck_down: 'รถประจำเสีย', emergency: 'เหตุฉุกเฉิน', deadline: 'ต้องส่งให้ทันเวลา', no_truck: 'ไม่มีรถในกลุ่มที่มีสิทธิ์', other: 'อื่น ๆ' };
async function withdrawLive(c, jobId, actor) {
  for (const o of (await c.query(`UPDATE logistics.dispatch_offer SET status = 'withdrawn', responded_at = now(), responded_by = $2 WHERE job_id = $1 AND status = 'offered' RETURNING offer_id, tier`, [jobId, actor])).rows) {
    // eslint-disable-next-line no-await-in-loop
    await log(c, jobId, 'offer_withdrawn', { offerId: o.offer_id, tier: o.tier, actor });
  }
}
/** action: offer (เสนอรถที่เลือกทันที) · next_tier · open_board · restart — รถต้องผ่านเงื่อนไขบังคับและผู้ขนส่งยังต้องกดรับ */
async function override(c, { jobId, action, vehicleId, code, reason, minutes = 15, actor }) {
  const j = await lockJob(c, jobId);
  if (!j) throw httpErr(404, 'job_not_found');
  if (!offerable(j)) throw httpErr(409, 'job_taken', { status: j.status });
  if (!j.backup && j.pricing_mode !== 'fixed') throw httpErr(409, 'bidding_job');
  if (isLocal(j) && action !== 'restart') throw httpErr(409, 'local_job');   // งานในพื้นที่: หารถใหม่ได้ เลือกรถแทนไม่ได้ (ต้องเป็นรถที่เปิดรับงานเอง)
  let run = await loadRun(c, jobId);
  const detail = { code, reason, code_th: REASONS[code] };
  if (action === 'restart' || !run) {
    await withdrawLive(c, jobId, actor);
    if (action === 'restart') { await log(c, jobId, 'override_restart', { detail, actor }); return start(c, jobId, { actor, force: true }); }
    const plan = await planOf(c, j); const p = await profileFor(c, j.cargo_type);
    await c.query(`INSERT INTO logistics.dispatch_run (job_id, status, tier, profile_id, plan_start_at, plan_end_at, board_at, backup_id) VALUES ($1, 'board', 'national', $2, $3, $4, now(), $5)`, [jobId, p.profile_id, plan.start.toISOString(), plan.end.toISOString(), j.backup ? j.backup.backup_id : null]);
    run = await loadRun(c, jobId);
  }
  const plan = { start: run.plan_start_at, end: run.plan_end_at };
  if (action === 'offer') {
    const v = (await c.query('SELECT carrier_vehicle_id FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [vehicleId])).rows[0];
    if (!v) throw httpErr(404, 'vehicle_not_found');
    const x = { vehicle_id: vehicleId, order: [0], route: 1, why: `ทีมงานเสนอข้ามลำดับ: ${REASONS[code]}` };
    // รถประจำเส้นทางที่จองรอบไว้: ใช้การจองนั้น
    for (const t of ['route_primary', 'route_support']) { const hit = (await pool(c, j, t, plan)).find((y) => y.vehicle_id === vehicleId); if (hit) Object.assign(x, { route_truck_id: hit.route_truck_id, reservation_id: hit.reservation_id, driver_id: hit.driver_id }); } // eslint-disable-line no-await-in-loop
    const f = (await facts(c, j, plan, [x])).get(vehicleId); const why = blocked(j, x, f);
    if (why) throw httpErr(409, 'vehicle_not_eligible', { reason: why });
    const s = score(j, x, f, (await profileFor(c, j.cargo_type, run.profile_id)).weights);
    await withdrawLive(c, jobId, actor);
    await log(c, jobId, 'override_offer', { tier: 'override', detail: { ...detail, plate: f.license_plate }, actor });
    await c.query(`UPDATE logistics.dispatch_run SET status = 'offering', tier = 'override', resume_tier = $2, updated_at = now() WHERE job_id = $1`, [jobId, run.status === 'board' ? 'national' : run.tier === 'override' ? run.resume_tier : run.tier]);
    await makeOffer(c, j, { tier: 'override', round: 1, x: { ...x, org_id: f.org_id, key: f.key, license_plate: f.license_plate, score: s.total, parts: s.parts }, minutes });
    return loadRun(c, jobId);
  }
  if (run.status !== 'offering') throw httpErr(409, 'already_on_board');
  await withdrawLive(c, jobId, actor);
  if (action === 'open_board') { await log(c, jobId, 'override_open_board', { detail, actor }); await toBoard(c, j, { actor, detail }); return loadRun(c, jobId); }
  await log(c, jobId, 'override_next_tier', { tier: run.tier, detail, actor });
  // จบรอบของระดับนี้ → เดินไประดับถัดไป
  await c.query('UPDATE logistics.dispatch_run SET tier = $2, round = 100, resume_tier = NULL, updated_at = now() WHERE job_id = $1', [jobId, run.tier === 'override' ? run.resume_tier : run.tier]);
  return step(c, j);
}

/** รถสำรองจากกระดานงาน: ต้องระบุรถที่ผ่านเงื่อนไขทันที เพราะรถเดิมพ้นหน้าที่เมื่อรถใหม่ยืนยัน */
async function acceptBackupOnBoard(c, { jobId, me, vehicleId, driverId, actor, award, assign }) {
  const j = await lockJob(c, jobId);
  if (!j || !j.backup) throw httpErr(409, 'job_taken');
  const run = await loadRun(c, jobId);
  if (!run || run.status !== 'board') throw httpErr(409, 'job_reserved');
  const vehicle = (await c.query(`SELECT * FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2 AND status = 'active'`, [vehicleId, me])).rows[0];
  if (!vehicle) throw httpErr(404, 'vehicle_not_found');
  const plan = { start: run.plan_start_at, end: run.plan_end_at };
  const why = blocked(j, {}, (await facts(c, j, plan, [{ vehicle_id: vehicleId }])).get(vehicleId));
  if (isLocal(j)) await LD().beforeAccept(c, { carrier_vehicle_id: vehicleId, breakdown: {} }, driverId, j);
  if (why) throw httpErr(409, why === 'busy' ? 'time_conflict' : 'vehicle_not_eligible', { reason: why, conflicts: [] });
  let driver = null;
  if (driverId) { driver = (await c.query(`SELECT * FROM logistics.carrier_driver WHERE driver_id = $1 AND org_id = $2 AND status = 'active'`, [driverId, me])).rows[0]; if (!driver) throw httpErr(404, 'driver_not_found'); }
  await require('./backup').handover(c, { j, me, plate: vehicle.license_plate, actor }); // eslint-disable-line global-require
  await award(j, me, priceOf(j));
  const out = await assign({ j, me, vehicle, driver, plan, reservation: null });
  return { ok: true, job_id: j.job_id, job_no: j.job_no, agreed_price: priceOf(j), needs_driver: !driver, ...out };
}

/** ประวัติเต็มของงานหนึ่งงาน (ทีมงาน) */
async function history(c, jobId) {
  const run = (await c.query('SELECT * FROM logistics.dispatch_run WHERE job_id = $1', [jobId])).rows[0] || null;
  const offers = (await c.query(
    `SELECT o.offer_id, o.tier, o.round, o.price::float8 AS price, o.score::float8 AS score, o.breakdown, o.reason, o.status, o.offered_at, o.expires_at, o.responded_at, o.decline_reason, g.org_name AS carrier_name, v.license_plate
       FROM logistics.dispatch_offer o JOIN identity.organization g ON g.org_id = o.org_id JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = o.carrier_vehicle_id WHERE o.job_id = $1 ORDER BY o.offered_at, o.score DESC`, [jobId],
  )).rows;
  const logs = (await c.query(
    `SELECT l.log_id, l.action, l.tier, l.detail, l.created_at, v.license_plate,
            CASE WHEN l.actor LIKE 'api:%' THEN (SELECT o.org_name || ' (ระบบเชื่อมต่อ)' FROM logistics.api_key k JOIN identity.organization o ON o.org_id = k.act_org_id WHERE k.key_id::text = substr(l.actor, 5)) WHEN l.actor LIKE 'org:%' THEN (SELECT org_name FROM identity.organization WHERE org_id::text = substr(l.actor, 5)) WHEN l.actor LIKE 'staff:%' THEN (SELECT full_name FROM identity.organization_member WHERE member_id::text = substr(l.actor, 7))
                 WHEN l.actor = 'system' THEN 'ระบบ' ELSE 'ทีมงาน AgroLink' END AS actor_name
       FROM logistics.dispatch_log l LEFT JOIN logistics.dispatch_offer o ON o.offer_id = l.offer_id LEFT JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = o.carrier_vehicle_id WHERE l.job_id = $1 ORDER BY l.log_id`, [jobId],
  )).rows;
  return { run, offers, log: logs };
}

let started = false;
function startJob() {
  if (started || process.env.NODE_ENV === 'test') return;
  started = true;
  // eslint-disable-next-line global-require
  const { withSessionContext } = require('../db/pool');
  // eslint-disable-next-line global-require
  const notify = require('./dispatchNotify');
  // eslint-disable-next-line global-require
  require('./jobs').schedule('dispatch-tick', 15e3, () => withSessionContext('platform', null, async (c) => {
    if (!(await c.query(`SELECT to_regclass('logistics.dispatch_run') IS NOT NULL AS ok`)).rows[0].ok) return;
    await LD().tick(c); await tick(c); await notify.flush(c);
    if (!(await c.query(`SELECT to_regclass('logistics.backup_request') IS NOT NULL AS ok`)).rows[0].ok) return;
    await require('./backup').lateScan(c); // eslint-disable-line global-require
    if ((await c.query(`SELECT to_regclass('logistics.return_task') IS NOT NULL AS ok`)).rows[0].ok) await require('./rig').scan(c); // eslint-disable-line global-require
    await require('./workNotify').flush(c); // eslint-disable-line global-require
  }), { firstDelayMs: 20e3 });
  require('./fleetExpiry').startJob(); // eslint-disable-line global-require
}

module.exports = { startQueue, leaveQueue, step, lockJob, makeOffer, RIG, facts, regulars, regularFirst, acceptBackupOnBoard, priceOf, withBackup, TIER_TH, FACTORS, REASONS, tiersOf, profileFor, planOf, evaluate, score, blocked, start, advance, tick, accept, decline, override, history, startJob };
