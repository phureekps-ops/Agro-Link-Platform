/**
 * รายงานการเงินและผลการขนส่ง (ระบบขนส่งรวม ช่วง 9) — งานเรียกรถที่ส่งถึงแล้วในช่วงวันที่
 *   report(c, { scope, org, by, from, to, demo }) → { rows, total, kpi, truncated }
 *   scope: platform · carrier (งานที่ตนวิ่ง) · requester (งานที่ตนเรียก) · owner (ผ่านคิว เส้นทาง หรือศูนย์ของตน — เห็นปริมาณงานและส่วนแบ่ง ไม่เห็นราคาของผู้ขนส่ง)
 *   by: queue · route · hub · vehicle · province · lane · carrier · week
 * สูตรตัวชี้วัด: ส่งตรงเวลา = ถึงไม่เกินแผน + 30 นาที · รถเปล่า = จุดส่งเดิม → จุดรับถัดไปของรถคันเดียวกัน (ประมาณ ไม่นับงานแรกที่ไม่รู้จุดก่อนหน้า)
 *               เวลาหมุนหัวลาก = รับชุดรถ → ปลดหัวที่ลานหรือส่งถึง (ค่ากลางและ P90) · ต้นทุนต่อตันดี = (ค่าขนส่ง + ค่าใช้จ่ายเพิ่ม) ÷ น้ำหนักที่รับจริง
 */
const RD = require('./roadDistance');
const X = require('./xlsx');
const { fail, str, isDate } = require('./logisticsCommon');

const BY = { queue: 'คิวรถ', route: 'เส้นทางประจำ', hub: 'ศูนย์รับส่งสินค้า', vehicle: 'รถ', province: 'จังหวัดต้นทาง', lane: 'ต้นทาง → ปลายทาง', carrier: 'ผู้ขนส่ง', week: 'สัปดาห์ (เริ่มวันจันทร์)' };
const MAX = 20000;
const r2 = (x) => Math.round(x * 100) / 100;
const SQL = `
  SELECT j.job_id, j.job_no, j.cargo_desc, to_char(j.delivered_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') AS day, to_char(date_trunc('week', j.delivered_at AT TIME ZONE 'Asia/Bangkok'), 'YYYY-MM-DD') AS week, j.status, j.origin_province, j.dest_province,
         j.origin_lat::float8 AS olat, j.origin_lng::float8 AS olng, j.dest_lat::float8 AS dlat, j.dest_lng::float8 AS dlng, j.picked_up_at, j.delivered_at, j.distance_km::float8 AS km, j.weight_tons::float8 AS tons, j.agreed_price::float8 AS freight, j.fee_amount::float8 AS fee,
         o.org_name AS carrier, COALESCE(j.vehicle_snapshot->>'license_plate', '-') AS plate, logistics.vehicle_key(v.license_plate, v.plate_province, v.carrier_vehicle_id) AS vkey, (j.plan_end_at IS NULL) AS untimed, (j.delivered_at <= j.plan_end_at + interval '30 minutes') AS on_time,
         q.queue_no || ' ' || q.name AS queue, q.owner_org_id AS queue_owner, r.route_no || ' ' || r.name AS route, r.owner_org_id AS route_owner, h.hubs, h.owners AS hub_owners, w.mode AS rig_mode, w.dropped_at, COALESCE(e.extra, 0)::float8 AS extra, COALESCE(k.claim, 0)::float8 AS claim, COALESCE(g.bad, 0)::float8 AS bad, COALESCE(j.quantity, 0)::float8 AS qty, g.lot_good, g.lot_all,
         COALESCE(s.paid, 0)::float8 AS paid, COALESCE(s.held, 0)::float8 AS held, COALESCE(s.payable, 0)::float8 AS payable, s.state, COALESCE((SELECT sum(amount) FROM logistics.fee_share z WHERE z.job_id = j.job_id), 0)::float8 AS share, COALESCE((SELECT sum(amount) FROM logistics.fee_share z WHERE z.job_id = j.job_id AND z.org_id = $2), 0)::float8 AS my_share
    FROM procurement.transport_job j JOIN identity.organization o ON o.org_id = j.carrier_org_id LEFT JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = j.carrier_vehicle_id
    LEFT JOIN LATERAL (SELECT f.queue_member_id, f.route_truck_id FROM logistics.dispatch_offer f WHERE f.job_id = j.job_id AND f.status = 'accepted' AND f.org_id = j.carrier_org_id ORDER BY f.responded_at DESC LIMIT 1) f ON true
    LEFT JOIN logistics.truck_queue_member m ON m.member_id = f.queue_member_id LEFT JOIN logistics.truck_queue q ON q.queue_id = m.queue_id LEFT JOIN logistics.route_truck rt ON rt.route_truck_id = f.route_truck_id LEFT JOIN logistics.transport_route r ON r.route_id = rt.route_id LEFT JOIN logistics.work_rig w ON w.job_id = j.job_id
    LEFT JOIN LATERAL (SELECT array_agg(DISTINCT b.hub_no || ' ' || b.name) AS hubs, array_agg(DISTINCT b.owner_org_id) AS owners FROM logistics.hub b WHERE b.hub_id = w.drop_hub_id OR b.hub_id IN (SELECT hub_id FROM logistics.work_stop p WHERE p.job_id = j.job_id AND p.status IN ('delivered', 'loaded'))) h ON true
    LEFT JOIN LATERAL (SELECT sum(approved_amount) AS extra FROM logistics.work_extra WHERE job_id = j.job_id AND status = 'approved') e ON true LEFT JOIN LATERAL (SELECT sum(approved_amount) AS claim FROM logistics.cargo_claim WHERE job_id = j.job_id AND status = 'approved') k ON true
    LEFT JOIN LATERAL (SELECT (SELECT sum(COALESCE(p.qty_damaged, 0) + COALESCE(p.qty_rejected, 0) + COALESCE(p.qty_missing, 0)) FROM logistics.work_proof p WHERE p.work_kind = 'transport_job' AND p.work_id = j.job_id AND p.stage = 'delivery') AS bad,
                              (SELECT sum(l.weight_tons * COALESCE(x.qty_good, 0) / l.quantity) FROM logistics.work_lot l JOIN logistics.work_stop_lot x ON x.lot_id = l.lot_id JOIN logistics.work_stop p ON p.stop_id = x.stop_id AND p.kind = 'delivery' WHERE l.job_id = j.job_id)::float8 AS lot_good, (SELECT sum(weight_tons) FROM logistics.work_lot WHERE job_id = j.job_id)::float8 AS lot_all) g ON true
    LEFT JOIN logistics.v_settlement s ON s.job_id = j.job_id AND s.kind = 'freight'
   WHERE j.status IN ('delivered', 'completed') AND j.delivered_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Bangkok') AND j.delivered_at < (($4::date + 1)::timestamp AT TIME ZONE 'Asia/Bangkok') AND procurement.is_demo_org(j.requester_org_id) = $5
     AND CASE $1 WHEN 'platform' THEN true WHEN 'carrier' THEN j.carrier_org_id = $2 WHEN 'requester' THEN j.requester_org_id = $2 ELSE $2 IN (q.owner_org_id, r.owner_org_id) OR $2 = ANY (h.owners) END
   ORDER BY j.delivered_at DESC LIMIT ${MAX + 1}`;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const quant = (list, p) => { if (!list.length) return null; const s = [...list].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]); };
const goodTons = (j) => (j.lot_all ? j.lot_good || 0 : j.qty > 0 ? j.tons * Math.max(0, 1 - j.bad / j.qty) : j.tons);
function sum(jobs, scope) {
  const add = (f) => r2(jobs.reduce((a, j) => a + (f(j) || 0), 0)); const timed = jobs.filter((j) => !j.untimed); const good = add(goodTons); const spin = jobs.filter((j) => j.rig_mode && j.picked_up_at).map((j) => ({ mode: j.rig_mode, min: (new Date(j.dropped_at || j.delivered_at) - new Date(j.picked_up_at)) / 60e3 })); const mins = (m) => spin.filter((x) => !m || x.mode === m).map((x) => x.min); const runs = jobs.filter((j) => j.empty_km !== null); const loaded = runs.reduce((a, j) => a + j.km, 0); const empty = runs.reduce((a, j) => a + j.empty_km, 0);
  const x = { jobs: jobs.length, tons: add((j) => j.tons), good_tons: good, km: add((j) => j.km), on_time_pct: pct(timed.filter((j) => j.on_time).length, timed.length), empty_pct: runs.length ? pct(empty, empty + loaded) : null, turn_median_min: quant(mins(), 0.5), turn_p90_min: quant(mins(), 0.9), turn_drop_min: quant(mins('drop'), 0.5), turn_live_min: quant(mins('live'), 0.5) };
  if (scope === 'owner') return { ...x, share: add((j) => j.my_share) }; const freight = add((j) => j.freight); const extra = add((j) => j.extra); const claim = add((j) => j.claim);
  const m = { ...x, freight, extra, claim, payable: add((j) => j.payable), overdue: add((j) => (j.state === 'overdue' ? j.payable : 0)), held: add((j) => j.held), paid: add((j) => j.paid), cost_per_good_ton: good > 0 ? r2((freight + extra) / good) : null };
  if (scope === 'requester') return m; const fee = add((j) => j.fee); return { ...m, fee, net: r2(freight + extra - claim - fee), ...(scope === 'platform' ? { share: add((j) => j.share), fee_net: r2(fee - add((j) => j.share)) } : {}) };
}
function range(q) { const t = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10); const to = str(q.to) || t; const from = str(q.from) || new Date(new Date(`${to}T00:00:00Z`).getTime() - 29 * 864e5).toISOString().slice(0, 10); if (!isDate(from) || !isDate(to) || to < from || new Date(to) - new Date(from) > 366 * 864e5) fail(400, 'invalid_period'); return { from, to }; }
async function report(c, { scope, org = null, by = 'lane', q = {}, demo = false }) {
  if (!BY[by]) fail(400, 'invalid_group', { valid: Object.keys(BY) }); const { from, to } = range(q); const rows = (await c.query(SQL, [scope, org, from, to, demo])).rows; const truncated = rows.length > MAX; const jobs = rows.slice(0, MAX);
  // รถเปล่า: ต่อกับงานก่อนหน้าของรถคันเดียวกันในช่วงรายงาน
  const last = new Map(); for (const j of [...jobs].sort((a, b) => new Date(a.picked_up_at || a.delivered_at) - new Date(b.picked_up_at || b.delivered_at))) { const p = j.vkey && last.get(j.vkey); j.empty_km = p ? RD.estimate({ lat: p.dlat, lng: p.dlng }, { lat: j.olat, lng: j.olng }).distance_km : null; if (j.vkey) last.set(j.vkey, j); }
  const NONE = { queue: 'ไม่ได้มาจากคิว', route: 'ไม่ได้มาจากเส้นทางประจำ', hub: 'ไม่ผ่านศูนย์' }; const mine = (o) => scope !== 'owner' || o === org; const keys = (j) => ({ queue: [mine(j.queue_owner) && j.queue], route: [mine(j.route_owner) && j.route], hub: j.hubs && j.hubs.length ? j.hubs : [null], vehicle: [`${j.plate}${scope === 'carrier' ? '' : ` · ${j.carrier}`}`], province: [j.origin_province], lane: [`${j.origin_province} → ${j.dest_province}`], carrier: [j.carrier], week: [j.week] }[by].map((k) => k || NONE[by]));
  const g = new Map(); for (const j of jobs) for (const k of keys(j)) g.set(k, [...(g.get(k) || []), j]); const out = [...g].map(([key, l]) => ({ key, ...sum(l, scope) })); out.sort((a, b) => (by === 'week' ? (a.key < b.key ? 1 : -1) : b.jobs - a.jobs || (a.key < b.key ? -1 : 1)));
  return { scope, by, by_th: BY[by], groups: BY, from, to, rows: out, total: sum(jobs, scope), truncated, jobs };
}
const COLS = [['jobs', 'จำนวนงาน', 'number'], ['tons', 'น้ำหนัก (ตัน)', 'money'], ['good_tons', 'น้ำหนักดี (ตัน)', 'money'], ['km', 'ระยะทาง (กม.)', 'money'], ['on_time_pct', 'ส่งตรงเวลา (%)', 'money'], ['empty_pct', 'รถเปล่า (%) ประมาณ', 'money'], ['turn_median_min', 'หมุนหัวลาก ค่ากลาง (นาที)', 'number'], ['turn_p90_min', 'หมุนหัวลาก P90 (นาที)', 'number'], ['freight', 'ค่าขนส่ง', 'money'], ['extra', 'ค่าใช้จ่ายเพิ่ม', 'money'], ['claim', 'หักเคลม', 'money'], ['fee', 'ค่าธรรมเนียม AgroLink', 'money'], ['net', 'สุทธิผู้ขนส่ง', 'money'], ['share', 'ส่วนแบ่ง', 'money'], ['fee_net', 'ค่าธรรมเนียมหลังส่วนแบ่ง', 'money'], ['paid', 'จ่ายแล้ว', 'money'], ['payable', 'ค้างจ่าย', 'money'], ['overdue', 'เกินกำหนด', 'money'], ['held', 'พักไว้', 'money'], ['cost_per_good_ton', 'ต้นทุนต่อตันดี', 'money']];
function workbook(r) {
  const cols = COLS.filter(([k]) => k in r.total); const val = (x, k) => (x[k] === null || x[k] === undefined ? '' : x[k]); const money = r.scope !== 'owner'; const fee = ['platform', 'carrier'].includes(r.scope);
  return X.buildXlsx([
    { name: 'สรุป', title: [`รายงานขนส่ง ${r.from} ถึง ${r.to} แยกตาม${r.by_th}`], columns: [{ header: r.by_th, width: 38 }, ...cols.map(([, h, t]) => ({ header: h, width: 16, type: t }))], rows: [...r.rows.map((x) => [x.key, ...cols.map(([k]) => val(x, k))]), ['รวม (นับงานละครั้ง)', ...cols.map(([k]) => val(r.total, k))]] },
    { name: 'รายการงาน', title: ['รายการงาน'], columns: [['เลขงาน', 20], ['วันที่ส่งถึง', 13], ['ต้นทาง', 16], ['ปลายทาง', 16], ['สินค้า', 28], ['ผู้ขนส่ง', 28], ['รถ', 14], ['ตัน', 11, 'money'], ['กม.', 11, 'money'], ...(money ? [['ค่าขนส่ง', 14, 'money'], ['ค่าใช้จ่ายเพิ่ม', 14, 'money'], ['หักเคลม', 14, 'money']] : []), ...(fee ? [['ค่าธรรมเนียม', 14, 'money']] : []), ...(money ? [['จ่ายแล้ว', 14, 'money'], ['ค้างจ่าย', 14, 'money'], ['พักไว้', 14, 'money']] : [['ส่วนแบ่ง', 14, 'money']])].map(([header, width, type]) => ({ header, width, type })),
      rows: r.jobs.map((j) => [j.job_no, j.day, j.origin_province, j.dest_province, j.cargo_desc, j.carrier, j.plate, j.tons, j.km, ...(money ? [j.freight, j.extra, j.claim] : []), ...(fee ? [j.fee] : []), ...(money ? [j.paid, j.payable, j.held] : [j.my_share])]) },
  ]);
}
const view = ({ jobs: _j, ...r }) => r;
module.exports = { BY, COLS, report, workbook, view };
