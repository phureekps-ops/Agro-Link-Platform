const express = require('express');
const crypto = require('crypto');

const { withSessionContext, withServiceRole, logAccess } = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const RD = require('../lib/roadDistance');
const FB = require('../lib/fleetBooking');
const GA = require('../lib/marketGather');
const FP = require('../lib/freightPricing');
const PP = require('../lib/promptpay');
const LS = require('../lib/logisticsStaff');
const DP = require('../lib/dispatch');
const BK = require('../lib/backup');
const WP = require('../lib/workProof');
const MS = require('../lib/multiStop');
const MR = require('../lib/marketRound');
const RG = require('../lib/rig');
const BD = require('../lib/border');
const FN = require('../lib/finance');
const LD = require('../lib/localDelivery');
const DC = require('../lib/districtCold');
const IR = require('../lib/insuredReturn');
const BH = require('../lib/backhaul');
const QR = require('../lib/queueReturn');
const NT = require('../lib/workNotify');

/**
 * AgroLink Transport Network ระยะ 1 ส่วนที่ 2 — เรียกรถขนส่ง (db/grant_transport_network_p2.sql) · mount ที่ /transport-network
 *
 * ผู้เรียกรถ (เกษตรกร หรือ องค์กรทุกประเภท)
 *   POST /jobs                       { cargo_type, cargo_desc, quantity?, quantity_unit?, weight_tons, volume_cbm?, temp_min_c?, temp_max_c?, vehicle_class,
 *                                      origin:{name?,address,province,lat,lng,contact_name,contact_phone}, destination:{name?,address,province,lat,lng,
 *                                      receiver_name,receiver_phone}, pickup_date, pickup_time_from?, pickup_time_to?, requirements?, surcharges?,
 *                                      payer: requester|receiver, payment_method: transfer|cash, pricing_mode: fixed|bidding, bid_hours? }
 *                                    ระบบคำนวณราคาเอง (ระยะทางถนน + ตารางราคา) — ราคาที่ผู้ใช้เห็นก่อนยืนยันคือราคาเดียวกัน
 *   GET  /jobs/mine                  งานของตน + ข้อเสนอราคา + รถ คนขับ เวลาถึงโดยประมาณ + ลิงก์ติดตาม
 *   POST /jobs/:id/award             { bid_id } (เปิดให้เสนอราคา) · POST /jobs/:id/cancel { reason } (ก่อนรับสินค้า)
 *   POST /jobs/:id/confirm-received  { received_by? } — ส่งถึงแล้ว → เสร็จสิ้น
 *   POST /jobs/:id/open-all          ไม่รอรถประจำ เปิดให้รถทุกรายเสนอราคาทันที
 *   POST /jobs/:id/open-bidding      { bid_hours } ยังไม่มีผู้รับงานราคาระบบ → เปลี่ยนเป็นเปิดให้เสนอราคา
 * จัดสรรอัตโนมัติ (ช่วง 4 · lib/dispatch.js): งานราคาระบบเสนอรถตามลำดับสิทธิ์ก่อน แล้วจึงขึ้นกระดานงานให้ทุกรายกดรับ
 *   GET  /carrier/offers             ข้อเสนอที่รอท่านตอบ + ล่าสุด · POST /carrier/offers/:id/accept { driver_id? } · /decline { reason? }
 * หลายจุดรับ-ส่งและรวมออเดอร์ (ช่วง 6 · lib/multiStop.js)
 *   POST /plan                       { stops[], lots[], vehicle_class, pickup_date, pickup_time_from?, optimize?, surcharges? } ลำดับจุด เวลาถึง ยอดคงเหลือ ราคา ผลตรวจ · /plan/compare { …, hub_id?, no_open? }
 *   POST /jobs/multi                 ข้อมูลเดียวกับ /plan + ช่องของ /jobs (ไม่มี origin/destination) → งานเดียวหลายจุด
 *   POST /jobs/merge/check | /jobs/merge   { job_ids[], vehicle_class, pickup_date?, pickup_time_from? } รวมงานที่ยังไม่มีผู้รับเป็นเที่ยวเดียว · POST /jobs/:id/unmerge คืนงานเดิม
 *   POST /jobs/:id/stops/:sid/settle { action: retry | return, note? } จุดที่ส่งไม่ได้ · GET /hubs ศูนย์ที่ใช้เป็นจุดส่งได้
 *   POST /carrier/jobs/:id/stops/:sid/status  { status: arrived | loaded | delivered | failed, lots?: [{ lot_id, good, damaged, rejected, missing }], received_by?, note?, seal_open?, seal_close? }
 * หัวลาก หาง ตู้ (ช่วง 7 · lib/rig.js · routes/rig.js): POST /jobs และ /jobs/multi รับ rig { need: full|tractor_trailer|tractor, mode: live|drop, container_size?, reefer?, no_open?,
 *                                    trailer_id?, container_id?|container_no?, drop_hub_id?, sell_hours?, return: { by, depot, due_at, late_fee_per_day?, docs? } | no_return }
 * งานข้ามแดน (ช่วง 8 · lib/border.js · routes/border.js): POST /jobs และ /jobs/multi รับ border { border_id, direction: import|export, doc_ref?, seal_no?, expected_at?, cutoff_at (ส่งออก), foreign_leg? }
 *                                    ระบบจัดรถเฉพาะช่วงไทย · ยังไม่ปล่อยสินค้า = รับสินค้าไม่ได้ (422 not_released) · งานเที่ยวกลับ: routes/backhaul.js
 * ผู้ขนส่งสมาชิก (องค์กรบทบาทผู้ขนส่ง ผ่าน KYB)
 *   GET  /carrier/jobs               งานที่เปิดรับ (เห็นจังหวัด สินค้า น้ำหนัก ราคา — ยังไม่เห็นที่อยู่/เบอร์) + งานของตน + ข้อเสนอของตน
 *   POST /carrier/jobs/:id/accept    ราคาระบบ: รายแรกที่กดได้งาน · PUT /carrier/jobs/:id/bid { price, note? } · POST .../bid/withdraw
 *   POST /carrier/jobs/:id/assign    { carrier_vehicle_id, driver_id, plan_start_at?, plan_end_at? } รถ/คนขับของตน (ใบขับขี่ไม่หมดอายุ) · เตือนน้ำหนักเกิน/ไม่ใช่รถตู้เย็น
 *   POST /carrier/jobs/:id/status    { status: picked_up | in_transit | delivered, note? } — ออกเดินทาง = เวลาถึงโดยประมาณจากระยะทางถนน
 *   POST /carrier/jobs/:id/payment-received   ผู้ขนส่งบันทึกว่าได้รับค่าขนส่งแล้ว (ผู้จ่ายจ่ายตรงให้ผู้ขนส่ง)
 *   GET  /carrier/fees?month=YYYY-MM  ใบแจ้งยอดค่าธรรมเนียม AgroLink รายเดือน (งานเรียกรถ + ประมูลรวมออเดอร์) + QR พร้อมเพย์ยอดค้างชำระ
 *   POST /carrier/fees/report        { charge_ids[], paid_on, bank_ref, evidence_url?, note? } แจ้งโอนหลายรายการครั้งเดียว → ทีมงานยืนยัน
 *   ค้างชำระเกินกำหนด + วันผ่อนผัน (grant_transport_network_p3.sql) → รับงาน/เสนอราคาใหม่ไม่ได้ (403 transport_fee_overdue) · งานเดิมทำต่อได้
 *   POST /carrier/jobs/:id/driver-link   ออกลิงก์คนขับใหม่ (ลิงก์เดิมใช้ไม่ได้ทันที) — grant_transport_network_p4.sql
 * ผู้รับสินค้า (ไม่ต้องมีบัญชี — ลิงก์ติดตาม)
 *   GET  /track/:token · POST /track/:token/confirm { received_by? } · เห็นตำแหน่งรถเฉพาะช่วงกำลังขนส่ง
 * คนขับ (ไม่ต้องมีบัญชี — ลิงก์รายเที่ยว ออกเมื่อผู้ขนส่งกำหนดรถ+คนขับ · เปลี่ยนคนขับ = ลิงก์ใหม่)
 *   GET  /driver/:token              รายละเอียดงาน ที่อยู่ เบอร์ผู้ติดต่อ (เฉพาะระหว่างงาน) · ยอดเงินสดที่ต้องเก็บ
 *   POST /driver/:token/status       { status: picked_up | in_transit | delivered, note?, temp_c? }
 *   POST /driver/:token/location     { lat, lng, accuracy_m?, speed_kmh? } ระหว่างงาน · ไม่ถี่กว่า 20 วินาที · ปรับเวลาถึงโดยประมาณ
 * ค่าธรรมเนียม AgroLink ล็อก ณ ตอนได้งาน (lib/freightPricing.resolveFee · ประเภทงาน direct)
 */
const router = express.Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const PHONE_RE = /^\+?[0-9]{9,12}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;
const CARGO = ['chicken', 'pork', 'seafood', 'vegetable_fruit', 'frozen', 'rice_produce', 'fertilizer_input', 'drinking_water', 'ice', 'building', 'other'];
const STEP = { picked_up: 'assigned', in_transit: 'picked_up', delivered: 'in_transit' };
const ACTIVE_DRIVER = ['assigned', 'picked_up', 'in_transit'];
const LOC_MIN_SEC = 20;        // บันทึกตำแหน่งไม่ถี่กว่านี้
const LOC_MAX_ACCURACY_M = 500; // ตำแหน่งคลาดเคลื่อนเกินนี้ไม่บันทึก
const newToken = () => crypto.randomBytes(24).toString('base64url');
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const fail = (status, error, extra) => { throw FP.httpErr(status, error, extra); };
const bad = (field) => fail(400, 'invalid_input', { field });
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const n = (v) => (v === null || v === undefined ? null : Number(v));
const send = (res, next, err) => (err && err.body && Number.isInteger(err.status) ? res.status(err.status).json(err.body) : next(err));
const db = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, fn);
async function txn(c, fn) {
  await c.query('BEGIN');
  try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; }
}
const route = (fn, code = 200) => async (req, res, next) => {
  try { res.status(code).json(await fn(req)); } catch (err) { send(res, next, err); }
};
const event = (c, jobId, status, actor, note = null, tempC = null, at = null) => c.query(
  'INSERT INTO procurement.transport_job_event (job_id, status, note, actor, temp_c, created_at) VALUES ($1, $2, $3, $4, $5, COALESCE($6, now()))', [jobId, status, note, actor, tempC, at],
);

/** ผู้เรียกรถ: องค์กร (บัญชีองค์กร) หรือ เกษตรกร */
function requester(req) {
  const t = req.subject && req.subject.subjectType;
  if (t === 'farmer') return { type: 'farmer', col: 'requester_farmer_id', id: req.subject.subjectId, actor: `farmer:${req.subject.subjectId}` };
  if (t === 'organization') return { type: 'organization', col: 'requester_org_id', id: req.subject.subjectId, actor: req.apiCall ? LS.actor(req) : `org:${req.subject.subjectId}`, hook: req.apiCall && req.apiCall.hook };
  return fail(403, 'requester_account_required');
}
async function carrier(c, req, { provider = false } = {}) {
  if (!req.subject || req.subject.subjectType !== 'organization') fail(403, 'not_transport_member');
  const st = (await c.query('SELECT procurement.transport_member_status($1) AS s', [req.subject.subjectId])).rows[0].s;
  if (st === 'not_provider') fail(403, 'not_transport_member');
  if (!provider && st !== 'member') fail(403, 'transport_membership_required');
  if (!provider && (await c.query('SELECT procurement.transport_fee_blocked($1) AS b', [req.subject.subjectId])).rows[0].b) {
    const amt = (await c.query('SELECT procurement.transport_fee_overdue($1) AS a', [req.subject.subjectId])).rows[0].a;
    fail(403, 'transport_fee_overdue', { overdue_amount: Number(amt) });
  }
  return req.subject.subjectId;
}

// ---------------------------------------------------------------- ข้อมูลงาน
const JOB_COLS = `j.*, to_char(j.pickup_date, 'YYYY-MM-DD') AS pickup_day, to_char(j.pickup_time_from, 'HH24:MI') AS time_from,
  to_char(j.pickup_time_to, 'HH24:MI') AS time_to, ca.org_name AS carrier_name, ro.org_name AS requester_org_name, rf.full_name AS requester_farmer_name`;
const JOB_FROM = `procurement.transport_job j
  LEFT JOIN identity.organization ca ON ca.org_id = j.carrier_org_id
  LEFT JOIN identity.organization ro ON ro.org_id = j.requester_org_id
  LEFT JOIN identity.farmer rf ON rf.farmer_id = j.requester_farmer_id`;
/** ยังอยู่ในช่วงที่รถประจำเสนอราคาก่อน */
const inFirst = (j) => j.status === 'open' && j.pricing_mode === 'bidding' && Boolean(j.bid_regular_until) && new Date(j.bid_regular_until).getTime() > Date.now();
const firstName = (s) => str(s).split(/\s+/)[0] || '';
const isOpen = (j) => j.status === 'open' && (j.pricing_mode === 'fixed' || !j.bid_closes_at || new Date(j.bid_closes_at).getTime() > Date.now());

function base(j) {
  return {
    job_id: j.job_id, job_no: j.job_no, status: j.status, local: LD.isLocal(j), cargo_type: j.cargo_type, cargo_desc: j.cargo_desc, quantity: n(j.quantity),
    quantity_unit: j.quantity_unit, weight_tons: n(j.weight_tons), volume_cbm: n(j.volume_cbm), temp_min_c: n(j.temp_min_c), temp_max_c: n(j.temp_max_c),
    vehicle_class: j.vehicle_class, vehicle_name: FP.VEHICLE_TH[j.vehicle_class], origin_province: j.origin_province, dest_province: j.dest_province,
    pickup_date: j.pickup_day, pickup_time_from: j.time_from, pickup_time_to: j.time_to, requirements: j.requirements,
    payer: j.payer, payment_method: j.payment_method, pricing_mode: j.pricing_mode, bid_closes_at: j.bid_closes_at, regular_until: inFirst(j) ? j.bid_regular_until : null,
    distance_km: n(j.distance_km), duration_min: n(j.duration_min), distance_source: j.distance_source, system_price: n(j.system_price),
    agreed_price: n(j.agreed_price), carrier_name: j.carrier_name, created_at: j.created_at, pay_days: n(j.pay_days), contract_no: j.contract_id && j.quote && j.quote.contract ? j.quote.contract.contract_no : null, gather: GA.forCarrier(j.gather),
  };
}
/** จุดรับสินค้า — งานที่เปลี่ยนเป็นรถสำรองหลังรับของแล้ว = จุดนัดถ่ายของ (ช่วง 5) */
const originOf = (j) => (j.pickup_override
  ? { name: 'จุดนัดถ่ายสินค้า', address: j.pickup_override.address, province: j.pickup_override.province, lat: j.pickup_override.lat, lng: j.pickup_override.lng, contact_name: j.pickup_override.contact_name, contact_phone: j.pickup_override.contact_phone, handover: true }
  : { name: j.origin_name, address: j.origin_address, province: j.origin_province, lat: n(j.origin_lat), lng: n(j.origin_lng), contact_name: j.origin_contact_name, contact_phone: j.origin_contact_phone });
const full = (j) => ({
  ...base(j),
  origin: originOf(j),
  destination: { name: j.dest_name, address: j.dest_address, province: j.dest_province, lat: n(j.dest_lat), lng: n(j.dest_lng), receiver_name: j.receiver_name, receiver_phone: j.receiver_phone },
  quote: j.quote, fee_percent: n(j.fee_percent), fee_amount: n(j.fee_amount), truck_tier: j.truck_tier, vehicle: j.vehicle_snapshot, driver: j.driver_snapshot,
  plan_start_at: j.plan_start_at, plan_end_at: j.plan_end_at, warnings: j.warnings, assigned_at: j.assigned_at, picked_up_at: j.picked_up_at, departed_at: j.departed_at, eta_at: j.eta_at,
  delivered_at: j.delivered_at, completed_at: j.completed_at, received_by: j.received_by, payment_received_at: j.payment_received_at,
  cancel_reason: j.cancel_reason, cancelled_at: j.cancelled_at,
  location: ACTIVE_DRIVER.includes(j.status) && j.last_located_at
    ? { lat: n(j.last_lat), lng: n(j.last_lng), accuracy_m: n(j.last_accuracy_m), at: j.last_located_at, stale: isStale(j) } : null,
});
async function events(c, jobId) {
  return (await c.query('SELECT status, note, temp_c, created_at FROM procurement.transport_job_event WHERE job_id = $1 ORDER BY created_at, event_id', [jobId])).rows
    .map((e) => ({ ...e, temp_c: n(e.temp_c) }));
}

// ---------------------------------------------------------------- ผู้รับสินค้า (ลิงก์ติดตาม · ไม่ต้องมีบัญชี)
async function byToken(c, token, lock = false) {
  if (!TOKEN_RE.test(token)) fail(404, 'job_not_found');
  const j = (await c.query(`SELECT ${JOB_COLS} FROM ${JOB_FROM} WHERE j.track_token = $1${lock ? ' FOR UPDATE OF j' : ''}`, [token])).rows[0];
  if (j) { const v = await MS.one(c, j.job_id); return v ? { ...j, multi: v } : j; }
  // ลิงก์รายจุดส่ง (ช่วง 6): ผู้รับเห็นเฉพาะจุดและล็อตของตน
  const s = (await c.query('SELECT stop_id, job_id FROM logistics.work_stop WHERE track_token = $1', [token])).rows[0];
  if (!s) fail(404, 'job_not_found');
  const k = (await c.query(`SELECT ${JOB_COLS} FROM ${JOB_FROM} WHERE j.job_id = $1${lock ? ' FOR UPDATE OF j' : ''}`, [s.job_id])).rows[0]; const v = await MS.one(c, s.job_id);
  return { ...k, multi: v, stop: v.stops.find((x) => x.stop_id === s.stop_id) };
}
/** สถานะของจุดหนึ่งในภาษาของงาน — งานยังวิ่งต่อแม้จุดนี้ส่งแล้ว */
const stopJobStatus = (j, s) => (s.status === 'delivered' ? (s.confirmed_at || j.status === 'completed' ? 'completed' : 'delivered') : ['delivered', 'completed'].includes(j.status) ? 'in_transit' : j.status);
function stopTrack(j, base0) {
  const s = j.stop; const ahead = j.multi.stops.filter((x) => x.seq < s.seq && !MS.DONE.includes(x.status) && x.status !== 'failed').length; const one = s.lots.length === 1 ? s.lots[0] : null;
  return { ...base0, status: stopJobStatus(j, s), stop_status: s.status, stops_before: ['delivered', 'returned', 'failed'].includes(s.status) ? 0 : ahead, stops_total: j.multi.stops.length, cargo_desc: one ? `${one.product} ${one.planned.toLocaleString('th-TH')} ${one.unit}` : s.lots.map((l) => l.product).join(', '), weight_tons: null,
    destination: { name: s.name, province: s.province, receiver_name: s.contact_name }, lots: s.lots.map((l) => ({ lot_no: l.lot_no, product: l.product, unit: l.unit, planned: l.planned, good: l.good, damaged: l.damaged, rejected: l.rejected, missing: l.missing })),
    eta_at: s.status === 'pending' ? s.eta_at || s.planned_at : null, delivered_at: s.status === 'delivered' ? s.done_at : null, completed_at: s.confirmed_at || j.completed_at, can_confirm: s.status === 'delivered' && !s.confirmed_at && j.status !== 'completed',
    location: ['delivered', 'returned'].includes(s.status) ? null : base0.location, dest_point: j.status === 'in_transit' && !['delivered', 'returned'].includes(s.status) ? { lat: s.lat, lng: s.lng } : null,
    // เหตุการณ์ของจุดอื่นไม่แสดง
    events: [...base0.events.filter((e) => ['open', 'assigned', 'vehicle_assigned', 'picked_up', 'in_transit', 'backup_confirmed'].includes(e.status)), ...(s.arrived_at ? [{ status: 'stop_arrived', note: null, temp_c: null, created_at: s.arrived_at }] : []), ...(s.status === 'delivered' ? [{ status: 'delivered', note: null, temp_c: null, created_at: s.done_at }] : [])] };
}
/** ไม่มีสัญญาณเกิน 5 นาที = ไม่แสดงเป็นตำแหน่งสด */
const isStale = (j) => Date.now() - new Date(j.last_located_at).getTime() > 5 * 60e3;
function trackView(j, ev) {
  const showDriver = ACTIVE_DRIVER.includes(j.status);
  return {
    job_no: j.job_no, status: j.status, cargo_desc: j.cargo_desc, weight_tons: n(j.weight_tons), vehicle_name: FP.VEHICLE_TH[j.vehicle_class],
    origin: { name: j.origin_name, province: j.origin_province }, destination: { name: j.dest_name, province: j.dest_province, receiver_name: j.receiver_name },
    pickup_date: j.pickup_day, distance_km: n(j.distance_km), carrier_name: j.carrier_name,
    vehicle: j.vehicle_snapshot ? { license_plate: j.vehicle_snapshot.license_plate, plate_province: j.vehicle_snapshot.plate_province, type: j.vehicle_snapshot.type_name, refrigerated: j.vehicle_snapshot.refrigerated } : null,
    // ข้อมูลคนขับแสดงเฉพาะระหว่างงาน (PDPA)
    driver: showDriver && j.driver_snapshot ? { name: firstName(j.driver_snapshot.name), phone: j.driver_snapshot.phone } : null,
    picked_up_at: j.picked_up_at, departed_at: j.departed_at, eta_at: j.eta_at, delivered_at: j.delivered_at, completed_at: j.completed_at,
    can_confirm: j.status === 'delivered',
    // ผู้รับเห็นเหตุการณ์ + อุณหภูมิ · ไม่เห็นหมายเหตุภายใน (ราคา ชื่อเต็มคนขับ รายละเอียดเหตุขัดข้อง)
    events: ev.filter((e) => !['gather', 'driver_link', 'backup_approved', 'backup_cancelled'].includes(e.status))
      .map((e) => ({ ...e, note: ['open', 'assigned', 'vehicle_assigned', 'payment_received', 'incident', 'backup_requested'].includes(e.status) || e.status.startsWith('stop_') ? null : e.note })),
    // ตำแหน่งรถแสดงเฉพาะช่วงกำลังขนส่ง (PDPA) · ปลายทางสำหรับวาดแผนที่
    location: j.status === 'in_transit' && j.last_located_at ? { lat: n(j.last_lat), lng: n(j.last_lng), at: j.last_located_at, stale: isStale(j) } : null,
    dest_point: j.status === 'in_transit' ? { lat: n(j.dest_lat), lng: n(j.dest_lng) } : null,
  };
}
router.get('/track/:token', async (req, res, next) => {
  try {
    res.json(await withServiceRole(async (c) => { 
      const j = await byToken(c, str(req.params.token));
      // รูปตอนส่งของให้ผู้รับดูได้ · ลายเซ็นไม่แสดงในลิงก์
      const proof = (await WP.proofs(c, 'transport_job', j.job_id)).filter((p) => p.stage === 'delivery' && (!j.stop || p.stop_id === j.stop.stop_id)).map((p) => ({ person_name: p.person_name, recorded_at: p.recorded_at, qty_good: p.qty_good, qty_damaged: p.qty_damaged, qty_missing: p.qty_missing, files: p.files.filter((f) => f.kind === 'photo') }));
      const view = trackView(j, await events(c, j.job_id)); if (LD.isLocal(j)) view.delivery_pin = await LD.pinFor(c, j, j.stop);
      const stops = !j.stop && j.multi ? j.multi.stops.map((s) => ({ seq: s.seq, kind: s.kind, name: s.name, province: s.province, status: s.status, planned_at: s.planned_at, eta_at: s.eta_at, done_at: s.done_at, lots: s.lots.map((l) => ({ product: l.product, unit: l.unit, planned: l.planned })) })) : undefined;
      return { ...(j.stop ? stopTrack(j, view) : view), stops, proofs: proof };
    }));
  } catch (err) { send(res, next, err); }
});
router.post('/track/:token/confirm', async (req, res, next) => {
  const who = str(req.body && req.body.received_by).slice(0, 120) || null;
  try {
    res.json(await withServiceRole((c) => txn(c, async () => {
      const j = await byToken(c, str(req.params.token), true);
      if (j.stop) {
        if (j.stop.status !== 'delivered') fail(409, 'not_delivered');
        await c.query('UPDATE logistics.work_stop SET confirmed_at = COALESCE(confirmed_at, now()), received_by = COALESCE($2, received_by), updated_at = now() WHERE stop_id = $1', [j.stop.stop_id, who]);
        await event(c, j.job_id, 'stop_confirmed', 'receiver_link', `จุดที่ ${j.stop.seq}${who ? ` · ผู้รับ: ${who}` : ''}`);
        // ผู้รับทุกจุดยืนยันครบ = งานเสร็จสิ้น
        if (j.status !== 'delivered' || (await c.query(`SELECT 1 FROM logistics.work_stop WHERE job_id = $1 AND kind = 'delivery' AND (status <> 'delivered' OR confirmed_at IS NULL)`, [j.job_id])).rowCount) return { ok: true, status: 'completed' };
      }
      if (j.status !== 'delivered') fail(409, 'not_delivered');
      await c.query(`UPDATE procurement.transport_job SET status = 'completed', completed_at = now(), received_by = COALESCE($2, receiver_name), updated_at = now()
                      WHERE job_id = $1`, [j.job_id, who]);
      await event(c, j.job_id, 'completed', 'receiver_link', who ? `ผู้รับ: ${who}` : null);
      return { ok: true, status: 'completed' };
    })));
  } catch (err) { send(res, next, err); }
});

// ---------------------------------------------------------------- คนขับ (ลิงก์รายเที่ยว · ไม่ต้องมีบัญชี)
async function byDriverToken(c, token, lock = false) {
  if (!TOKEN_RE.test(token)) fail(404, 'job_not_found');
  const j = (await c.query(`SELECT ${JOB_COLS} FROM ${JOB_FROM} WHERE j.driver_token = $1${lock ? ' FOR UPDATE OF j' : ''}`, [token])).rows[0];
  if (!j || j.status === 'open') fail(404, 'job_not_found');
  return j;
}
function driverView(j, ev) {
  const active = ACTIVE_DRIVER.includes(j.status);
  // ที่อยู่ละเอียดและเบอร์ผู้ติดต่อเห็นเฉพาะระหว่างงาน (PDPA)
  const place = (kind) => (kind === 'origin'
    ? (active ? originOf(j) : { name: j.origin_name, province: j.origin_province })
    : { name: j.dest_name, province: j.dest_province, ...(active ? { address: j.dest_address, lat: n(j.dest_lat), lng: n(j.dest_lng), contact_name: j.receiver_name, contact_phone: j.receiver_phone } : {}) });
  return {
    job_no: j.job_no, status: j.status, cargo_type: j.cargo_type, cargo_desc: j.cargo_desc, quantity: n(j.quantity), quantity_unit: j.quantity_unit,
    weight_tons: n(j.weight_tons), volume_cbm: n(j.volume_cbm), temp_min_c: n(j.temp_min_c), temp_max_c: n(j.temp_max_c), vehicle_class: j.vehicle_class,
    vehicle_name: FP.VEHICLE_TH[j.vehicle_class], reefer: /_reefer$/.test(j.vehicle_class) || j.temp_min_c !== null, cold: (j.quote || {}).cold || null,
    pickup_date: j.pickup_day, pickup_time_from: j.time_from, pickup_time_to: j.time_to, requirements: j.requirements, at_queue: j.gather ? j.gather.sales.filter((s) => s.self).map((s) => s.seller) : [],
    distance_km: n(j.distance_km), carrier_name: j.carrier_name,
    vehicle: j.vehicle_snapshot ? { license_plate: j.vehicle_snapshot.license_plate, refrigerated: j.vehicle_snapshot.refrigerated } : null,
    driver_name: j.driver_snapshot ? j.driver_snapshot.name : null,
    origin: place('origin'), destination: place('destination'),
    // เงินสด: ผู้เรียกรถจ่าย = เก็บตอนรับสินค้า · ผู้รับจ่าย = เก็บตอนส่งถึง
    cash: j.payment_method === 'cash' ? { amount: n(j.agreed_price), from: j.payer === 'receiver' ? 'receiver' : 'requester' } : null,
    next: { assigned: 'picked_up', picked_up: 'in_transit', in_transit: 'delivered' }[j.status] || null,
    tracking: active, eta_at: j.status === 'in_transit' ? j.eta_at : null, last_located_at: j.last_located_at,
    events: ev.filter((e) => !['payment_received', 'gather', 'driver_link', 'backup_approved', 'backup_cancelled'].includes(e.status)).map((e) => ({ status: e.status, temp_c: e.temp_c, created_at: e.created_at, note: ['open', 'assigned'].includes(e.status) || (e.status === 'incident' && /ซีลไม่ตรง/.test(e.note || '')) ? null : e.note })),   // เลขซีลตามเอกสารไม่บอกคนขับ
  };
}
router.get('/driver/:token', async (req, res, next) => {
  try {
    res.json(await withServiceRole(async (c) => {
      const j = await byDriverToken(c, str(req.params.token));
      if (!j.driver_opened_at) await c.query('UPDATE procurement.transport_job SET driver_opened_at = now() WHERE job_id = $1 AND driver_opened_at IS NULL', [j.job_id]);
      return driverView(j, await events(c, j.job_id));
    }));
  } catch (err) { send(res, next, err); }
});
router.post('/driver/:token/status', async (req, res, next) => {
  try {
    res.json(await withServiceRole((c) => txn(c, async () => {
      const j = await byDriverToken(c, str(req.params.token), true); if (LD.isLocal(j) && str(req.body && req.body.pin)) fail(409, 'use_driver_page');   // หน้าเดิมไม่นับรหัสผิด
      return applyStatus(c, j, req.body, 'driver_link');
    })));
  } catch (err) { send(res, next, err); }
});
router.post('/driver/:token/location', async (req, res, next) => {
  try {
    res.json(await withServiceRole((c) => txn(c, async () => {
      const j = await byDriverToken(c, str(req.params.token), true);
      if (!ACTIVE_DRIVER.includes(j.status)) fail(409, 'not_tracking');
      return savePosition(c, j, req.body || {}, new Date());
    })));
  } catch (err) { send(res, next, err); }
});
/** บันทึกตำแหน่ง ณ เวลา at (ส่งย้อนหลังได้) — ตำแหน่งเก่าไม่ทับตำแหน่งที่ใหม่กว่า */
async function savePosition(c, j, b, at) {
      const pt = RD.cleanPoint(b);
      if (!pt) bad('lat');
      const acc = b.accuracy_m === undefined || b.accuracy_m === null ? null : Number(b.accuracy_m);
      if (acc !== null && !(acc >= 0)) bad('accuracy_m');
      const spd = b.speed_kmh === undefined || b.speed_kmh === null ? null : Number(b.speed_kmh);
      if (spd !== null && !(spd >= 0 && spd < 300)) bad('speed_kmh');
      if (acc !== null && acc > LOC_MAX_ACCURACY_M) return { ok: true, stored: false, reason: 'inaccurate' };
      const gap = j.last_located_at ? at.getTime() - new Date(j.last_located_at).getTime() : Infinity;
      if (Math.abs(gap) < LOC_MIN_SEC * 1000) return { ok: true, stored: false, reason: 'too_soon' };
      // เวลาถึงโดยประมาณจากตำแหน่งจริง: ระยะที่เหลือ (เส้นตรง × ตัวคูณถนน) × อัตราเวลาต่อกิโลเมตรของเส้นทางนี้
      let eta = null;
      if (j.status === 'in_transit' && gap > 0 && Date.now() - at.getTime() < 10 * 60e3) {
        const multi = await MS.updateEta(c, j, pt, LD.isLocal(j) ? j.quote.handling_minutes ?? 15 : null);
        const left = RD.estimate(pt, { lat: Number(j.dest_lat), lng: Number(j.dest_lng) }).distance_km;
        const pace = Number(j.distance_km) > 0 && Number(j.duration_min) > 0 ? Number(j.duration_min) / Number(j.distance_km) : 60 / 50;
        eta = multi ?? Math.round(Math.min(left, Number(j.distance_km) || left) * pace);
      }
      if (gap > 0) await c.query(
        `UPDATE procurement.transport_job SET last_lat = $2, last_lng = $3, last_accuracy_m = $4, last_located_at = $6,
                eta_at = CASE WHEN $5::int IS NULL THEN eta_at ELSE now() + make_interval(mins => $5::int) END WHERE job_id = $1`,
        [j.job_id, pt.lat, pt.lng, acc === null ? null : Math.round(acc * 10) / 10, eta, at],
      );
      await c.query(`INSERT INTO procurement.transport_job_location (job_id, lat, lng, accuracy_m, speed_kmh, job_status, recorded_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [j.job_id, pt.lat, pt.lng, acc === null ? null : Math.round(acc * 10) / 10, spd === null ? null : Math.round(spd * 10) / 10, j.status, at]);
      return { ok: true, stored: true, newest: gap > 0, eta_min: eta };
}

router.use('/jobs', requireAuth);
router.use('/carrier', requireAuth);

// ---------------------------------------------------------------- ผู้เรียกรถ
function cleanPlace(p, kind) {
  const x = p || {};
  const address = str(x.address);
  if (address.length < 2 || address.length > 500) bad(`${kind}.address`);
  const province = str(x.province);
  if (province.length < 2 || province.length > 100) bad(`${kind}.province`);
  const pt = RD.cleanPoint(x);
  if (!pt) bad(`${kind}.lat`);
  const name = str(x.name).slice(0, 150) || null;
  const person = str(kind === 'origin' ? x.contact_name : x.receiver_name);
  if (person.length < 2 || person.length > 120) bad(kind === 'origin' ? 'origin.contact_name' : 'destination.receiver_name');
  const phone = str(kind === 'origin' ? x.contact_phone : x.receiver_phone).replace(/[\s-]/g, '');
  if (!PHONE_RE.test(phone)) bad(kind === 'origin' ? 'origin.contact_phone' : 'destination.receiver_phone');
  return { name, address, province, ...pt, person, phone };
}

/** ตรวจข้อมูลงานเรียกรถ (ใช้ร่วมกับการเรียกรถจากคำสั่งซื้อ — routes/orderDelivery.js) */
function parseJob(b) {
  const cargoType = str(b.cargo_type);
  if (!CARGO.includes(cargoType)) bad('cargo_type');
  const cargoDesc = str(b.cargo_desc);
  if (cargoDesc.length < 2 || cargoDesc.length > 300) bad('cargo_desc');
  const weight = Number(b.weight_tons);
  if (!(weight > 0 && weight <= 60)) bad('weight_tons');
  const qty = b.quantity === undefined || b.quantity === null || b.quantity === '' ? null : Number(b.quantity);
  if (qty !== null && !(qty > 0)) bad('quantity');
  const unit = str(b.quantity_unit).slice(0, 30) || null;
  const tmin = b.temp_min_c === undefined || b.temp_min_c === null || b.temp_min_c === '' ? null : Number(b.temp_min_c);
  const tmax = b.temp_max_c === undefined || b.temp_max_c === null || b.temp_max_c === '' ? null : Number(b.temp_max_c);
  if ((tmin === null) !== (tmax === null) || (tmin !== null && (!Number.isFinite(tmin) || !Number.isFinite(tmax) || tmin > tmax || tmin < -40 || tmax > 40))) bad('temp_min_c');
  const vol = str(b.volume_cbm) === '' ? null : Number(b.volume_cbm);
  if (vol !== null && !(vol >= 0.01 && vol <= 200)) bad('volume_cbm');
  const vc = str(b.vehicle_class);
  if (!FP.VEHICLE_CLASSES.includes(vc)) bad('vehicle_class');
  const o = cleanPlace(b.origin, 'origin');
  const d = cleanPlace(b.destination, 'destination');
  const day = str(b.pickup_date);
  if (!DATE_RE.test(day) || day < todayBkk()) bad('pickup_date');
  const tf = str(b.pickup_time_from) || null;
  const tt = str(b.pickup_time_to) || null;
  if ((tf && !TIME_RE.test(tf)) || (tt && !TIME_RE.test(tt)) || (tf && tt && tt < tf)) bad('pickup_time_from');
  const reqs = str(b.requirements);
  if (reqs.length > 500) bad('requirements');
  const payer = str(b.payer);
  if (!['requester', 'receiver'].includes(payer)) bad('payer');
  const method = str(b.payment_method);
  if (!['transfer', 'cash'].includes(method)) bad('payment_method');
  const mode = str(b.pricing_mode);
  if (!['fixed', 'bidding'].includes(mode)) bad('pricing_mode');
  const bidHours = mode === 'bidding' ? Number(b.bid_hours || 24) : null;
  if (mode === 'bidding' && !(bidHours >= 1 && bidHours <= 168)) bad('bid_hours');
  return { cargoType, cargoDesc, weight, volume: vol === null ? null : Math.round(vol * 100) / 100, qty, unit, tmin, tmax, vc, o, d, day, tf, tt, reqs, payer, method, mode, bidHours, surcharges: b.surcharges, contractId: str(b.contract_id) };
}
/** บันทึกงานเรียกรถ (อยู่ในธุรกรรมของผู้เรียก) · source = { type: 'marketplace', ref } เมื่อมาจากคำสั่งซื้อ */
async function insertJob(c, me, p, source = null) {
  const { cargoType, cargoDesc, weight, qty, unit, tmin, tmax, vc, o, d, day, tf, tt, reqs, payer, method, mode, bidHours } = p;
  const road = p.road || await RD.route(c, o, d);   // หลายจุด: ระยะรวมของแผน
  if (p.border) BD.assertPlan(p.border, { origin: o.province, dest: d.province, start: FB.bkk(day, tf || '08:00'), minutes: (await FB.settings(c)).load_minutes + Number(road.duration_min) });
  const deal = await FN.contractFor(c, p.contractId, { type: me.type, id: me.id }, p);   // ราคาตามสัญญา (ช่วง 9)
  const q0 = p.local ? p.local.quote : await FP.quote(c, { vehicle_class: vc, distance_km: road.distance_km, surcharges: p.surcharges, tons: weight, job_type: 'direct' }); const q = p.agreed ? { ...q0, freight_price: p.agreed.price, standard_price: q0.freight_price, agreed: p.agreed.ref } : deal ? FN.contractQuote(q0, deal, weight) : q0;   // agreed = ราคาที่ผู้ซื้อตกลงกับคิวหรือรถไว้ก่อน (จัดซื้ออัจฉริยะ ช่วง 2)
  if (p.cold) q.cold = p.cold;   // ของเย็นจากตลาดสดอำเภอ: คนขับต้องวัดอุณหภูมิ (lib/districtCold.js)
  if (p.gather) { q.gather = p.gather.amount; if (mode === 'fixed') q.freight_price = Math.round((q.freight_price + p.gather.amount) * 100) / 100; }   // ค่ารวบรวมสินค้าเป็นรายได้ค่าขนส่ง (lib/marketGather.js) · งานแข่งราคาบวกตอนเลือกผู้ขนส่ง
  const estimate = await FP.feeOfJob(c, { vehicle_class: vc, cargo_type: cargoType, returnTrip: Boolean(p.cover), source_type: p.local ? 'local' : 'direct', source_kind: p.local ? 'local' : source && source.type, origin_lat: o.lat, origin_lng: o.lng, origin_province: o.province, dest_province: d.province, system_price: q.freight_price, quote: q }, q.freight_price, null, 'general');
  if (estimate) Object.assign(q,{fee:estimate,fee_regular:null,provider_net:Math.round((q.freight_price-estimate.fee_amount)*100)/100});
  const payDays = method === 'cash' || p.local ? 0 : deal ? deal.pay_days : (await FN.settings(c)).default_pay_days;
  const no = (await c.query(
    `SELECT 'TJ-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMMDD') || '-' || lpad(nextval('procurement.transport_job_seq')::text, 5, '0') AS no`,
  )).rows[0].no;
  const token = crypto.randomBytes(24).toString('base64url');
  const j = (await c.query(
    `INSERT INTO procurement.transport_job (job_no, requester_type, ${me.col}, cargo_type, cargo_desc, quantity, quantity_unit, weight_tons,
       temp_min_c, temp_max_c, vehicle_class, origin_name, origin_address, origin_province, origin_lat, origin_lng, origin_contact_name,
       origin_contact_phone, dest_name, dest_address, dest_province, dest_lat, dest_lng, receiver_name, receiver_phone, pickup_date,
       pickup_time_from, pickup_time_to, requirements, payer, payment_method, pricing_mode, bid_closes_at, distance_km, duration_min,
       distance_source, quote, system_price, track_token, source_type, source_ref, contract_id, pay_days, volume_cbm)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26,
             $27, $28, $29, $30, $31, $32, CASE WHEN $33::numeric IS NULL THEN NULL ELSE now() + make_interval(hours => $33::int) END,
             $34, $35, $36, $37, $38, $39, $40, $41, $42, $43, $44)
     RETURNING job_id, job_no, track_token`,
    [no, me.type, me.id, cargoType, cargoDesc, qty, unit, weight, tmin, tmax, vc, o.name, o.address, o.province, o.lat, o.lng, o.person,
      o.phone, d.name, d.address, d.province, d.lat, d.lng, d.person, d.phone, day, tf, tt, reqs || null, payer, method, mode, bidHours,
      road.distance_km, road.duration_min, road.source, JSON.stringify({ route: road, ...q, ...(p.cover ? {insuredReturn:p.cover} : {}) }), q.freight_price, token,
      source ? source.type : 'direct', source ? source.ref : null, deal ? deal.contract_id : null, payDays, p.volume ?? null],
  )).rows[0];
  if (p.gather) await c.query('UPDATE procurement.transport_job SET gather = $2 WHERE job_id = $1', [j.job_id, JSON.stringify(p.gather)]);
  if (me.hook) await me.hook(c, { ...j, price: q.freight_price, estimate: road.source === 'estimate' });   // คู่ค้า API: เลขอ้างอิงและใบเสนอราคาในธุรกรรมเดียวกัน (ช่วง 10)
  await event(c, j.job_id, 'open', me.actor, mode === 'fixed' ? `${p.agreed ? `ราคาที่ตกลงไว้ ${p.agreed.ref}` : deal ? `ราคาตามสัญญา ${deal.contract_no}` : 'ราคาระบบ'} ${q.freight_price} บาท${p.gather && p.gather.amount ? ` รวมค่ารวบรวมสินค้า ${p.gather.amount} บาท` : ''}` : 'เปิดให้ผู้ขนส่งเสนอราคา');
  await logAccess(c, 'write', 'procurement.transport_job', j.job_id);
  if (p.multi) await MS.save(c, j.job_id, p.multi);
  if (p.rig) await RG.save(c, j.job_id, p.rig.row, p.rig.body, me, me.actor);
  if (p.border) await BD.save(c, j.job_id, p.border, me.actor);
  if (p.local) await LD.save(c, j.job_id, p.local.row);
  if (p.returnTasks) await c.query(`UPDATE logistics.return_task SET return_job_id = $1, state = 'assigned', updated_at = now() WHERE closed_at IS NULL AND state = 'ready' AND (task_id::text = ANY($2::text[]) OR resource_key = ANY($2::text[]))`, [j.job_id, p.returnTasks]);
  // เสนองานตามลำดับสิทธิ์ (ช่วง 4) — ขัดข้องไม่ทำให้เรียกรถไม่ได้: งานขึ้นกระดานงานตามเดิม
  if (p.agreed) await p.agreed.start(j.job_id);   // เสนอเฉพาะคิวหรือรถที่ตกลงไว้ — จัดไม่ได้ = ไม่สร้างงาน
  else if (mode === 'fixed') {
    await c.query('SAVEPOINT dispatch');
    try { await DP.start(c, j.job_id); await c.query('RELEASE SAVEPOINT dispatch'); } catch (e) { console.error('[dispatch] start failed', j.job_no, e.message); await c.query('ROLLBACK TO SAVEPOINT dispatch'); }
  } else await DP.regularFirst(c, j.job_id, me.actor);   // งานเสนอราคา: รถประจำของพื้นที่เสนอก่อน
  return { job_id: j.job_id, job_no: j.job_no, track_token: j.track_token, freight_price: q.freight_price, estimate: road.source === 'estimate' };
}

// Both parties serialize on the same sale until the transport job is committed.
async function urgentSource(c, me, sale) {
  if (sale === undefined) return null;
  if (typeof sale !== 'string' || !UUID_RE.test(sale)) bad('urgent_sale_id');
  const m = await require('../lib/nationalMember').memberOf(c, { type: me.type, id: me.id });
  if (!m || m.status !== 'active' || m.demo) fail(403, 'urgent_not_party');
  const a = (await c.query(`SELECT id FROM provincial.urgent_sale
    WHERE id = $1 AND state = 'sold' AND (seller = $2 OR buyer = $2) FOR UPDATE`, [sale, m.member_id])).rows[0];
  if (!a) fail(403, 'urgent_not_party');
  const ref = `urgent:${a.id}`;
  const existing = await c.query(`SELECT 1 FROM procurement.transport_job
    WHERE source_type = 'direct' AND source_ref = $1 AND status <> 'cancelled' LIMIT 1`, [ref]);
  if (existing.rowCount) fail(409, 'urgent_already_booked');
  return { type: 'direct', ref };
}

router.get('/jobs/cargo-insurers', route(req => {
  const me=requester(req);
  return db(req,c=>IR.insurers(c,me.type==='organization'?me.id:null));
}));
router.post('/jobs/:id/cargo-incident',route(req=>db(req,c=>txn(c,async()=>{
  const {j}=await myJob(c,req,req.params.id);
  const cover=IR.read(j), kind=req.body?.kind;
  if (!cover?.verified_at || !['picked_up','in_transit','delivered','completed'].includes(j.status) ||
    !['damage','loss'].includes(kind) || cover.incident) fail(409,'invalid_incident');
  cover.incident={kind,at:new Date().toISOString()};
  await IR.save(c,j,cover);
  return {ok:true};
}))));

router.post('/jobs', route(async (req) => {
  const me = requester(req);
  const body = req.body || {};
  return db(req, (c) => txn(c, async () => {
    const source = await urgentSource(c, me, body.urgent_sale_id);
    if (body.pricing_mode === 'insured_return') {
      const cover=await IR.declare(c,me,body);
      const p=parseJob({...body,pricing_mode:'bidding'});
      if (!(p.weight>0) || !p.tf || !p.tt || p.tf>=p.tt || FB.bkk(p.day,p.tt)<=new Date()) bad('pickup_time_to');
      return insertJob(c,me,{...p,cover},source);
    }
    if (!body.rig) return insertJob(c, me, { ...parseJob(body), border: await BD.read(c, body.border) }, source);
    const row = await readRig(c, me, body); let b = body;
    if (row.drop_hub_id) { const h = MS.hubPlace(await MS.hubFor(c, row.drop_hub_id, orgOf(me))); b = { ...b, destination: { ...h, receiver_name: h.contact_name, receiver_phone: h.contact_phone } }; }   // ปลดหัว: ปลายทางของเที่ยว = ลาน
    const border = await BD.read(c, b.border); noExportDrop(row, border);
    return insertJob(c, me, coldOk({ ...parseJob(b), rig: { row, body: b.rig }, border }), source);
  }));
}, 201));
/** เงื่อนไขชุดหัวลาก (ช่วง 7) */
async function readRig(c, me, b) {
  if (str(b.vehicle_class).replace(/_reefer$/, '') !== 'trailer') fail(409, 'rig_vehicle_class'); if (!DATE_RE.test(str(b.pickup_date))) bad('pickup_date'); const tf = str(b.pickup_time_from) || '08:00'; if (!TIME_RE.test(tf)) bad('pickup_time_from');
  return RG.read(c, b.rig, me, { pickupAt: FB.bkk(str(b.pickup_date), tf) });
}
const noExportDrop = (row, border) => { if (row && row.mode === 'drop' && border && border.row.direction === 'export') fail(409, 'export_cannot_drop'); };   // ส่งออกต้องส่งมอบที่ด่าน
const coldOk = (p) => { if (p.tmin !== null && !p.rig.row.reefer) fail(400, 'rig_reefer_required'); return p; };

// ---------------------------------------------------------------- หลายจุดรับ-ส่ง และรวมออเดอร์ (ช่วง 6)
router.use(['/plan', '/hubs'], requireAuth);
const orgOf = (me) => (me.type === 'organization' ? me.id : null);
const planView = (pv) => { const { plan, temp: _t, ...x } = pv; return { ...x, lots: plan.lots.map((l) => ({ lot_no: l.lot_no, product: l.product, quantity: l.quantity, unit: l.unit, weight_tons: l.weight_tons, owner_name: l.owner_name })) }; };
router.get('/hubs', route(async (req) => { requester(req); return db(req, (c) => require('./hub').open.hubs(c, req)); })); // eslint-disable-line global-require
router.post('/plan', route(async (req) => { const me = requester(req); const b = req.body || {}; return db(req, async (c) => planView(await MS.preview(c, await MS.read(c, b, { org: orgOf(me), dfltCargo: str(b.cargo_type) || 'other' }), b))); }));
router.post('/plan/compare', route(async (req) => {
  const me = requester(req); const b = req.body || {}; if (!FP.VEHICLE_CLASSES.includes(str(b.vehicle_class))) bad('vehicle_class'); if (!DATE_RE.test(str(b.pickup_date))) bad('pickup_date');
  return db(req, async (c) => ({ options: await MS.compare(c, await MS.read(c, b, { org: orgOf(me), dfltCargo: str(b.cargo_type) || 'other' }), { ...b, hub: b.hub_id ? await MS.hubFor(c, b.hub_id, orgOf(me)) : null, no_open: b.no_open === true }) }));
}));
router.post('/jobs/multi', route(async (req) => {
  const me = requester(req); const b = req.body || {};
  return db(req, (c) => txn(c, async () => {
    const pv = MS.need(await MS.preview(c, await MS.read(c, b, { org: orgOf(me), dfltCargo: str(b.cargo_type) || 'other' }), b)); const row = b.rig ? await readRig(c, me, b) : null;
    if (row && row.no_open && pv.plan.stops.filter((s) => s.kind === 'delivery').length > 1) fail(409, 'no_open_single_drop');   // ห้ามเปิดซีลกลางทาง = ส่งได้จุดเดียว
    if (row && row.drop_hub_id && pv.plan.stops[pv.plan.stops.length - 1].hub_id !== row.drop_hub_id) fail(409, 'drop_hub_must_be_last');
    if (str(b.payer) === 'receiver' && pv.plan.stops.filter((s) => s.kind === 'delivery').length > 1) fail(400, 'payer_must_be_requester');
    const border = await BD.read(c, b.border); noExportDrop(row, border);
    const p = { ...MS.attach(parseJob(MS.jobBody(pv, b)), pv), border }; return insertJob(c, me, row ? coldOk({ ...p, rig: { row, body: b.rig } }) : p);
  }));
}, 201));
async function mergeSet(c, req) {
  const me = requester(req); const b = req.body || {}; const ids = Array.isArray(b.job_ids) ? [...new Set(b.job_ids.map(str))] : [];
  if (ids.length < 2 || ids.length > 20 || ids.some((x) => !UUID_RE.test(x))) bad('job_ids');
  const jobs = (await c.query(`SELECT j.*, to_char(j.pickup_date, 'YYYY-MM-DD') AS pickup_day, to_char(j.pickup_time_from, 'HH24:MI') AS time_from FROM procurement.transport_job j WHERE j.job_id = ANY($1::uuid[]) AND j.${me.col} = $2 ORDER BY j.job_id FOR UPDATE`, [ids, me.id])).rows;
  if (jobs.length !== ids.length) fail(404, 'job_not_found'); if (jobs.some(LD.isLocal)) fail(409, 'local_job');
  if (jobs.some(IR.read)) fail(409,'insured_no_merge');
  if (jobs.some((j) => j.source_type === 'direct' && str(j.source_ref).startsWith('urgent:'))) fail(409, 'urgent_no_merge');
  const taken = jobs.filter((j) => j.status !== 'open').map((j) => j.job_no); if (taken.length) fail(409, 'job_taken', { jobs: taken });
  if ((await c.query('SELECT 1 FROM logistics.work_stop WHERE job_id = ANY($1::uuid[]) LIMIT 1', [ids])).rowCount) fail(409, 'already_multi_stop');
  if ((await c.query('SELECT 1 FROM logistics.work_rig WHERE job_id = ANY($1::uuid[]) LIMIT 1', [ids])).rowCount) fail(409, 'rig_job_not_mergeable');
  if ((await c.query('SELECT 1 FROM logistics.work_border WHERE job_id = ANY($1::uuid[]) LIMIT 1', [ids])).rowCount) fail(409, 'border_job_not_mergeable');
  if (new Set(jobs.map((j) => j.pickup_day)).size > 1) fail(409, 'pickup_date_differs', { dates: [...new Set(jobs.map((j) => j.pickup_day))] });
  if (jobs.some((j) => j.payer !== 'requester')) fail(409, 'payer_must_be_requester');
  jobs.sort((x, y) => x.created_at - y.created_at);
  const vc = str(b.vehicle_class) || jobs.map((j) => j.vehicle_class).sort((x, y) => MS.CLASS_TONS[y.replace(/_reefer$/, '')] - MS.CLASS_TONS[x.replace(/_reefer$/, '')] || (y.length - x.length))[0];
  const tf = str(b.pickup_time_from) || jobs.map((j) => j.time_from).filter(Boolean).sort()[0] || '08:00'; const old = jobs.reduce((t, j) => t + Number(j.system_price), 0);
  const gather = GA.merge(jobs); const gathered = gather ? gather.amount - jobs.reduce((t, j) => t + (Number(j.gather ? j.gather.amount : 0) - GA.inPrice(j)), 0) : 0; const pv = await MS.preview(c, MS.mergePlan(jobs), { vehicle_class: vc, pickup_date: jobs[0].pickup_day, pickup_time_from: tf, optimize: true, keepFirst: false, gathered: Boolean(gather), detour: { longest: Math.max(...jobs.map((j) => Number(j.distance_km))), sum: jobs.reduce((t, j) => t + Number(j.distance_km), 0) } });
  return { me, b, jobs, vc, tf, pv, gather, separate_price: Math.round((old - gathered) * 100) / 100, saving: Math.round((old - gathered - pv.quote.freight_price) * 100) / 100 };
}
router.post('/jobs/merge/check', route(async (req) => db(req, (c) => txn(c, async () => { const m = await mergeSet(c, req); return { ...planView(m.pv), vehicle_class: m.vc, pickup_time_from: m.tf, separate_price: m.separate_price, saving: m.saving }; }))));
router.post('/jobs/merge', route(async (req) => db(req, (c) => txn(c, async () => {
  const { me, b, jobs, vc, tf, pv, saving, gather } = await mergeSet(c, req); MS.need(pv);
  const reqs = [...new Set(jobs.map((j) => str(j.requirements)).filter(Boolean))].join(' · ').slice(0, 500);
  const j = await insertJob(c, me, { ...MS.attach(parseJob(MS.jobBody(pv, { vehicle_class: vc, pickup_date: jobs[0].pickup_day, pickup_time_from: tf, requirements: reqs, volume_cbm: jobs.every((j) => j.volume_cbm !== null) ? jobs.reduce((t, j) => t + Number(j.volume_cbm), 0) : null, payer: 'requester', payment_method: str(b.payment_method) || jobs[0].payment_method, pricing_mode: str(b.pricing_mode) || 'fixed', bid_hours: b.bid_hours })), pv), gather });
  for (const o of jobs) {
    await c.query(`UPDATE procurement.transport_job SET status = 'cancelled', merged_into = $2, cancel_reason = $3, cancelled_at = now(), cancelled_by = $4, updated_at = now() WHERE job_id = $1`, [o.job_id, j.job_id, `รวมเข้าเที่ยว ${j.job_no}`, me.actor]); // eslint-disable-line no-await-in-loop
    await c.query(`UPDATE procurement.transport_job_bid SET status = 'lost', updated_at = now() WHERE job_id = $1 AND status = 'active'`, [o.job_id]); // eslint-disable-line no-await-in-loop
    await event(c, o.job_id, 'merged', me.actor, `รวมเข้าเที่ยว ${j.job_no}`); // eslint-disable-line no-await-in-loop
  }
  return { ...j, merged: jobs.map((o) => o.job_no), saving };
})), 201));
router.post('/jobs/:id/unmerge', route(async (req) => db(req, (c) => txn(c, async () => {
  const { j, me } = await myJob(c, req, str(req.params.id)); if (j.status !== 'open') fail(409, 'job_not_open');
  const old = (await c.query(`SELECT job_id, job_no, pricing_mode, pickup_date >= (now() AT TIME ZONE 'Asia/Bangkok')::date AS ok FROM procurement.transport_job WHERE merged_into = $1 ORDER BY job_no FOR UPDATE`, [j.job_id])).rows;
  if (!old.length) fail(409, 'not_merged'); if (old.some((o) => !o.ok)) fail(409, 'pickup_date_passed');
  await c.query(`UPDATE procurement.transport_job SET status = 'cancelled', cancel_reason = 'แยกกลับเป็นงานเดิม', cancelled_at = now(), cancelled_by = $2, updated_at = now() WHERE job_id = $1`, [j.job_id, me.actor]);
  await event(c, j.job_id, 'cancelled', me.actor, 'แยกกลับเป็นงานเดิม');
  for (const o of old) {
    // eslint-disable-next-line no-await-in-loop
    await c.query(`UPDATE procurement.transport_job SET status = 'open', merged_into = NULL, cancel_reason = NULL, cancelled_at = NULL, cancelled_by = NULL, bid_closes_at = CASE WHEN pricing_mode = 'bidding' THEN GREATEST(bid_closes_at, now() + interval '24 hours') END, updated_at = now() WHERE job_id = $1`, [o.job_id]);
    await event(c, o.job_id, 'open', me.actor, `แยกจากเที่ยว ${j.job_no}`); await GA.resync(c, o.job_id); // eslint-disable-line no-await-in-loop
    if (o.pricing_mode === 'fixed') await DP.start(c, o.job_id, { actor: me.actor }); else await DP.regularFirst(c, o.job_id, me.actor); // eslint-disable-line no-await-in-loop
  }
  return { ok: true, jobs: old.map((o) => o.job_no) };
}))));
router.post('/jobs/:id/stops/:sid/settle', route(async (req) => db(req, (c) => txn(c, async () => {
  const { j, me } = await myJob(c, req, str(req.params.id)); const action = str(req.body && req.body.action); if (!['retry', 'return'].includes(action)) bad('action');
  const r = await MS.settleFailed(c, j, str(req.params.sid), action, req.body.note);
  await event(c, j.job_id, action === 'retry' ? 'stop_retry' : 'stop_returned', me.actor, `จุดที่ ${r.stop.seq} ${r.stop.name || r.stop.province}`);
  await closeIfDone(c, j, r.left, me.actor); await MR.hook(c, j);
  return { ok: true, status: r.status };
}))));

/** เหตุที่ยังเปิด + คำขอรถสำรองที่ค้าง + จำนวนหลักฐาน (รายละเอียดอยู่ในแฟ้มงาน /transport-network/work/:kind/:id) */
/** เหตุค้าง รถสำรอง หลักฐาน ช่วงรถ ของหลายงานในคำสั่งเดียว (หน้ารายการ 200 งาน) */
async function alertsMany(c, ids) {
  const rows = ids.length ? (await c.query(
    `SELECT x.id, (SELECT json_agg(json_build_object('incident_id', i.incident_id, 'code', i.code, 'detail', i.detail, 'occurred_at', i.occurred_at) ORDER BY i.created_at) FROM logistics.work_incident i WHERE i.work_kind = 'transport_job' AND i.work_id = x.id AND i.status = 'open') AS incidents,
            (SELECT json_build_object('backup_id', b.backup_id, 'status', b.status, 'backup_no', b.backup_no) FROM logistics.backup_request b WHERE b.job_id = x.id AND b.status IN ('pending', 'offering')) AS backup,
            (SELECT count(*)::int FROM logistics.work_proof p WHERE p.work_kind = 'transport_job' AND p.work_id = x.id) AS proofs, (SELECT count(*)::int FROM logistics.work_leg l WHERE l.work_kind = 'transport_job' AND l.work_id = x.id) AS legs FROM unnest($1::uuid[]) AS x(id)`, [ids],
  )).rows : [];
  return new Map(rows.map((r) => [r.id, { incidents: (r.incidents || []).map((i) => ({ ...i, code_th: BK.CODE_TH[i.code] })), backup: r.backup, proofs: r.proofs, legs: r.legs }]));
}
async function eventsMany(c, ids) {
  const m = new Map(ids.map((id) => [id, []]));
  if (ids.length) for (const { job_id: id, ...e } of (await c.query('SELECT job_id, status, note, temp_c, created_at FROM procurement.transport_job_event WHERE job_id = ANY($1::uuid[]) ORDER BY created_at, event_id', [ids])).rows) m.get(id).push({ ...e, temp_c: n(e.temp_c) });
  return m;
}
/** ผู้เรียกรถเห็นว่ากำลังเสนองานให้กลุ่มใดอยู่ (ไม่เห็นชื่อผู้ขนส่งจนกว่าจะรับงาน) */
async function dispatchView(c, jobId) {
  const d = (await c.query(
    `SELECT r.status, r.tier, r.board_at, (SELECT count(*)::int FROM logistics.dispatch_offer o WHERE o.job_id = r.job_id AND o.status = 'offered' AND o.expires_at > now()) AS waiting,
            (SELECT max(o.expires_at) FROM logistics.dispatch_offer o WHERE o.job_id = r.job_id AND o.status = 'offered') AS until FROM logistics.dispatch_run r WHERE r.job_id = $1`, [jobId],
  )).rows[0];
  return d ? { ...d, tier_th: DP.TIER_TH[d.tier] } : null;
}

router.get('/jobs/mine', route(async (req) => {
  const me = requester(req);
  return db(req, async (c) => {
    const rows = (await c.query(`SELECT ${JOB_COLS} FROM ${JOB_FROM} WHERE j.${me.col} = $1 ORDER BY j.created_at DESC LIMIT 200`, [me.id])).rows;
    const out = []; const V = await MS.view(c, rows.map((j) => j.job_id)); const R = await RG.view(c, rows.map((j) => j.job_id)); const G = await BD.view(c, rows.map((j) => j.job_id));
    const merged = new Map((await c.query('SELECT j.job_id, m.job_no FROM procurement.transport_job j JOIN procurement.transport_job m ON m.job_id = j.merged_into WHERE j.job_id = ANY($1::uuid[])', [rows.map((j) => j.job_id)])).rows.map((r) => [r.job_id, r.job_no]));
    const EV = await eventsMany(c, rows.map((j) => j.job_id)); const AL = await alertsMany(c, rows.map((j) => j.job_id));
    for (const j of rows) {
      const x = { ...full(j), urgent: j.source_type === 'direct' && str(j.source_ref).startsWith('urgent:'), multi: V.get(j.job_id) || null, rig: R.get(j.job_id) || null, border: G.get(j.job_id) || null, merged_into_no: merged.get(j.job_id) || null, track_token: j.track_token, events: EV.get(j.job_id) };
      if (j.pricing_mode === 'bidding') {
        // eslint-disable-next-line no-await-in-loop
        x.bids = (await c.query(
          `SELECT b.bid_id, b.carrier_org_id, o.org_name AS carrier_name, b.price, b.note, b.status, b.is_regular, b.created_at
             FROM procurement.transport_job_bid b JOIN identity.organization o ON o.org_id = b.carrier_org_id
            WHERE b.job_id = $1 AND b.status <> 'withdrawn' ORDER BY b.price, b.is_regular DESC, b.created_at`, [j.job_id],   // ราคาเท่ากัน รถประจำอยู่ก่อน
        )).rows.map((r) => ({ ...r, price: n(r.price) }));
      }
      if (IR.read(j) && x.bids) {
        x.bids=x.bids.flatMap(b=>{
          const offer=b.status==='active' && IR.offer(b,j);
          return offer ? [{...b,note:null,passing:IR.publicOffer(offer)}] : [];
        }).slice(0,3);
      }
      x.accepting = isOpen(j);
      if (j.status === 'open') x.dispatch = await dispatchView(c, j.job_id); // eslint-disable-line no-await-in-loop
      else Object.assign(x, AL.get(j.job_id));
      out.push(x);
    }
    return out;
  });
}));

async function myJob(c, req, id) {
  const me = requester(req);
  if (!UUID_RE.test(id)) fail(404, 'job_not_found');
  const j = (await c.query(`SELECT * FROM procurement.transport_job WHERE job_id = $1 AND ${me.col} = $2 FOR UPDATE`, [id, me.id])).rows[0];
  if (!j) fail(404, 'job_not_found');
  return { j, me };
}
/** ล็อกค่าธรรมเนียม ณ ตอนได้งาน */
async function award(c, j, carrierId, price, bidId, actor) {
  if (IR.read(j) && !bidId) fail(409,'insured_bid_required');
  if (j.contract_id && !bidId && j.status === 'open' && !(await c.query('SELECT 1 FROM logistics.rate_contract WHERE contract_id = $1 AND carrier_org_id = $2', [j.contract_id, carrierId])).rowCount) fail(409, 'contract_carrier_only');
  // ล็อกอัตราของรถทั้งสองแบบ · ตอนกำหนดรถใช้แบบของคันที่วิ่งจริง (assignVehicle)
  const both = await FP.feeBoth(c, j, price, carrierId); const { fee } = both;
  await c.query(
    `UPDATE procurement.transport_job SET status = 'assigned', carrier_org_id = $2, agreed_price = $3, awarded_bid_id = $4, fee_rule_id = $5,
            fee_percent = $6, fee_amount = $7, fee_base_amount = $8, truck_tier = $9, fee_quotes = $10, assigned_at = now(), updated_at = now() WHERE job_id = $1`,
    [j.job_id, carrierId, price, bidId, fee.rule_id, fee.fee_percent, fee.fee_amount, fee.fee_base, both.tier, JSON.stringify({ regular: both.regular, general: both.general, ...both.alternatives })],
  );
  await event(c, j.job_id, 'assigned', actor, `ค่าขนส่ง ${price} บาท`);
}

router.post('/jobs/:id/award', route(async (req) => db(req, (c) => txn(c, async () => {
  const { j, me } = await myJob(c, req, str(req.params.id));
  if (j.pricing_mode !== 'bidding') fail(409, 'not_bidding_job');
  if (j.status !== 'open') fail(409, 'job_not_open');
  const bidId = str(req.body && req.body.bid_id);
  if (!UUID_RE.test(bidId)) fail(404, 'bid_not_found');
  const bid = (await c.query(`SELECT * FROM procurement.transport_job_bid WHERE bid_id = $1 AND job_id = $2 AND status = 'active'`, [bidId, j.job_id])).rows[0];
  if (!bid) fail(404, 'bid_not_found');
  if (!(await c.query('SELECT procurement.is_transport_provider($1) AS ok', [bid.carrier_org_id])).rows[0].ok) fail(409, 'carrier_not_eligible');
  let passing;
  if (IR.read(j)) {
    const o=IR.offer(bid,j);
    if (!o || Number(req.body.price)!==Number(bid.price) || req.body.offer_key!==o.key) fail(409,'offer_changed');
    const delay=Math.max(0,Date.now()-o.start);
    const plan={start:new Date(o.start+delay),end:new Date(o.end+delay)};
    if (delay && +plan.start > o.latest) fail(409,'offer_changed');
    await IR.check(c,j,plan.start,plan.end);
    const v=await BH.vehicleOf(c,bid.carrier_org_id,o.vehicle);
    if (v.status!=='active' || v.review_status==='suspended') fail(409,'vehicle_not_found');
    passing={vehicle:v,plan};
  }
  await award(c, j, bid.carrier_org_id, Math.round((Number(bid.price) + (j.gather ? Number(j.gather.amount) : 0)) * 100) / 100, bid.bid_id, me.actor);
  if (passing) {
    try {
      await assignVehicle(c,{j:{...j,status:'assigned',carrier_org_id:bid.carrier_org_id},me:bid.carrier_org_id,...passing,driver:null,body:{},actor:me.actor});
    } catch (err) {
      // A requester must never receive another fleet's booking details.
      if (err.body || FB.isConflict(err)) fail(409,'offer_changed');
      throw err;
    }
  }
  await c.query(`UPDATE procurement.transport_job_bid SET status = CASE WHEN bid_id = $2 THEN 'awarded' ELSE 'lost' END, updated_at = now()
                  WHERE job_id = $1 AND status = 'active'`, [j.job_id, bid.bid_id]);
  return { ok: true, status: 'assigned' };
}))));

router.post('/jobs/:id/open-bidding', route(async (req) => db(req, (c) => txn(c, async () => {
  const { j, me } = await myJob(c, req, str(req.params.id));
  if (LD.isLocal(j)) fail(409, 'local_job');
  if (j.pricing_mode !== 'fixed') fail(409, 'bidding_job');
  if (j.status !== 'open') fail(409, 'job_not_open');
  const h = Number((req.body && req.body.bid_hours) || 24);
  if (!(h >= 1 && h <= 168)) bad('bid_hours');
  await c.query(`UPDATE logistics.dispatch_offer SET status = 'withdrawn', responded_at = now(), responded_by = $2 WHERE job_id = $1 AND status = 'offered'`, [j.job_id, me.actor]);
  await c.query(`UPDATE logistics.dispatch_run SET status = 'closed', closed_at = now(), closed_reason = 'bidding', updated_at = now() WHERE job_id = $1`, [j.job_id]);
  await c.query(`UPDATE procurement.transport_job SET pricing_mode = 'bidding', contract_id = NULL, bid_closes_at = now() + make_interval(hours => $2::int), updated_at = now() WHERE job_id = $1`, [j.job_id, h]);
  await c.query(`INSERT INTO logistics.dispatch_log (job_id, action, detail, actor) VALUES ($1, 'opened_bidding', $2, $3)`, [j.job_id, JSON.stringify({ hours: h }), me.actor]);
  await event(c, j.job_id, 'open', me.actor, 'เปลี่ยนเป็นเปิดให้ผู้ขนส่งเสนอราคา');
  const until = await DP.regularFirst(c, j.job_id, me.actor);
  return { ok: true, pricing_mode: 'bidding', regular_until: until };
}))));
/** ผู้เรียกรถไม่รอรถประจำ: เปิดให้รถทุกรายเสนอราคาทันที */
router.post('/jobs/:id/open-all', route(async (req) => db(req, (c) => txn(c, async () => {
  const { j, me } = await myJob(c, req, str(req.params.id));
  if (j.pricing_mode !== 'bidding') fail(409, 'not_bidding_job');
  if (j.status !== 'open') fail(409, 'job_not_open');
  if (inFirst(j)) {
    await c.query('UPDATE procurement.transport_job SET bid_regular_until = now(), updated_at = now() WHERE job_id = $1', [j.job_id]);
    await c.query(`INSERT INTO logistics.dispatch_log (job_id, action, actor) VALUES ($1, 'opened_all_bids', $2)`, [j.job_id, me.actor]);
  }
  return { ok: true };
}))));

router.post('/jobs/:id/cancel', route(async (req) => db(req, (c) => txn(c, async () => {
  const { j, me } = await myJob(c, req, str(req.params.id));
  const reason = str(req.body && req.body.reason);
  if (reason.length < 2 || reason.length > 500) bad('reason');
  if (!['open', 'assigned'].includes(j.status) || j.pickup_override) fail(409, 'cannot_cancel');   // pickup_override = สินค้าอยู่บนรถเดิม รอถ่ายของ
  await c.query(`UPDATE procurement.transport_job SET status = 'cancelled', cancel_reason = $2, cancelled_at = now(), cancelled_by = $3, updated_at = now()
                  WHERE job_id = $1`, [j.job_id, reason, me.actor]);
  await c.query(`UPDATE procurement.transport_job_bid SET status = 'lost', updated_at = now() WHERE job_id = $1 AND status = 'active'`, [j.job_id]);
  if (LD.isLocal(j) && j.carrier_org_id) await NT.add(c, { org: j.carrier_org_id }, { kind: 'transport_job', id: j.job_id }, `${j.job_no}: ลูกค้ายกเลิกงาน`, reason, '/driver-work.html');
  await event(c, j.job_id, 'cancelled', me.actor, reason); await MR.hook(c, j);
  return { ok: true, status: 'cancelled' };
}))));

router.post('/jobs/:id/confirm-received', route(async (req) => db(req, (c) => txn(c, async () => {
  const { j, me } = await myJob(c, req, str(req.params.id));
  if (j.status !== 'delivered') fail(409, 'not_delivered');
  const who = str(req.body && req.body.received_by).slice(0, 120) || null;
  await c.query(`UPDATE procurement.transport_job SET status = 'completed', completed_at = now(), received_by = COALESCE($2, receiver_name), updated_at = now()
                  WHERE job_id = $1`, [j.job_id, who]);
  await event(c, j.job_id, 'completed', me.actor, who ? `ผู้รับ: ${who}` : null);
  return { ok: true, status: 'completed' };
}))));

// ---------------------------------------------------------------- ผู้ขนส่ง
router.get('/carrier/jobs', route(async (req) => db(req, async (c) => {
  const me = await carrier(c, req, { provider: true });
  await DP.tick(c);
  const memberOk = (await c.query('SELECT procurement.transport_member_status($1) AS s', [me])).rows[0].s === 'member';
  const fees = (await c.query('SELECT procurement.transport_fee_blocked($1) AS blocked, procurement.transport_fee_overdue($1) AS overdue', [me])).rows[0];
  const open = memberOk && !fees.blocked ? (await c.query(
    `SELECT ${JOB_COLS}, (SELECT row_to_json(x) FROM (SELECT b.bid_id, b.price, b.note, b.status FROM procurement.transport_job_bid b
                           WHERE b.job_id = j.job_id AND b.carrier_org_id = $1) x) AS my_bid
       FROM ${JOB_FROM}
      WHERE j.status = 'open' AND NOT (j.quote ? 'insuredReturn') AND j.source_type <> 'local' AND j.pickup_date >= (now() AT TIME ZONE 'Asia/Bangkok')::date
        AND NOT EXISTS (SELECT 1 FROM logistics.dispatch_run r WHERE r.job_id = j.job_id AND r.status = 'offering') -- ยังเสนอให้ผู้มีสิทธิ์ก่อน
        AND (j.contract_id IS NULL OR EXISTS (SELECT 1 FROM logistics.rate_contract k WHERE k.contract_id = j.contract_id AND k.carrier_org_id = $1)) -- ราคาตามสัญญา: เฉพาะคู่สัญญา
        AND procurement.is_demo_org(j.requester_org_id) = procurement.is_demo_org($1)
        AND (j.pricing_mode = 'fixed' OR j.bid_closes_at IS NULL OR j.bid_closes_at > now())
      ORDER BY j.pickup_date, j.created_at LIMIT 200`, [me],
  )).rows : [];
  // งานที่ต้องการรถสำรองและไม่มีผู้รับในกลุ่มที่มีสิทธิ์ (ช่วง 5) — ราคาและจุดรับตามคำขอรถสำรอง
  if (memberOk && !fees.blocked) {
    for (const b of (await c.query(
      `SELECT ${JOB_COLS}, b.backup_price, b.pickup_at, b.handover, b.after_pickup FROM logistics.backup_request b JOIN logistics.dispatch_run r ON r.job_id = b.job_id AND r.backup_id = b.backup_id AND r.status = 'board'
         JOIN ${JOB_FROM.replace('procurement.transport_job j', 'procurement.transport_job j ON j.job_id = b.job_id')}
        WHERE b.status = 'offering' AND b.prior_org_id <> $1 AND procurement.is_demo_org(j.requester_org_id) = procurement.is_demo_org($1) ORDER BY b.pickup_at LIMIT 50`, [me],
    )).rows) open.unshift({ ...b, system_price: b.backup_price, pricing_mode: 'fixed', status: 'open', agreed_price: null, carrier_name: null, my_bid: null, origin_province: b.handover ? b.handover.province : b.origin_province, backup: { pickup_at: b.pickup_at, after_pickup: b.after_pickup } });
  }
  const openOut = []; const VO = await MS.view(c, open.map((j) => j.job_id)); const RO = await RG.view(c, open.map((j) => j.job_id)); const GO = await BD.view(c, open.map((j) => j.job_id));
  for (const j of open) {
    // eslint-disable-next-line no-await-in-loop
    const both = await FP.feeBoth(c, j, Number(j.system_price), me); const { fee } = both;
    // eslint-disable-next-line no-await-in-loop
    const mayBid = inFirst(j) ? (await DP.regulars(c, j.job_id, me)).length > 0 : true;
    openOut.push({
      ...base(j), multi: MS.board(VO.get(j.job_id)), rig: RG.board(RO.get(j.job_id)), border: BD.board(GO.get(j.job_id)),
      requester_name: j.requester_org_name || firstName(j.requester_farmer_name),
      can_bid: mayBid, truck_tier: both.tier, fee_other: both.same ? null : both[both.tier === 'regular' ? 'general' : 'regular'],   // อัตราของรถอีกแบบ เมื่อต่างกัน
      fee_cage: both.cage, fee_estimate: fee, net_estimate: Math.round((Number(j.system_price) - fee.fee_amount) * 100) / 100,
      my_bid: j.my_bid ? { ...j.my_bid, price: n(j.my_bid.price) } : null, backup: j.backup || null,
    });
  }
  const mine = (await c.query(`SELECT ${JOB_COLS} FROM ${JOB_FROM} WHERE j.carrier_org_id = $1 ORDER BY j.pickup_date DESC, j.created_at DESC LIMIT 200`, [me])).rows;
  const mineOut = []; const VM = await MS.view(c, mine.map((j) => j.job_id)); const RM = await RG.view(c, mine.map((j) => j.job_id)); const GM = await BD.view(c, mine.map((j) => j.job_id)); const noTok = (v) => (v ? { ...v, stops: v.stops.map(({ track_token: _x, ...s }) => s) } : null);
  const EM = await eventsMany(c, mine.map((j) => j.job_id)); const AM = await alertsMany(c, mine.map((j) => j.job_id));
  for (const j of mine) {
    mineOut.push({ ...full(j), multi: noTok(VM.get(j.job_id)), rig: RM.get(j.job_id) || null, border: GM.get(j.job_id) || null, requester_name: j.requester_org_name || j.requester_farmer_name, events: EM.get(j.job_id), net_amount: Math.round((Number(j.agreed_price) - Number(j.fee_amount)) * 100) / 100,
      driver_token: ACTIVE_DRIVER.includes(j.status) ? j.driver_token : null, driver_opened_at: j.driver_opened_at, ...AM.get(j.job_id) });
  }
  // งานที่ส่งต่อให้รถสำรองแล้ว: เห็นช่วงของตนเท่านั้น
  const handed = (await c.query(
    `SELECT DISTINCT ON (l.work_id) l.work_id AS job_id, j.job_no, j.cargo_desc, j.origin_province, j.dest_province, l.license_plate, l.started_at, l.ended_at, l.price::float8 AS price, i.code
       FROM logistics.work_leg l JOIN procurement.transport_job j ON j.job_id = l.work_id LEFT JOIN logistics.backup_request b ON b.backup_id = l.backup_id LEFT JOIN logistics.work_incident i ON i.incident_id = b.incident_id
      WHERE l.work_kind = 'transport_job' AND l.carrier_org_id = $1 AND l.end_reason = 'backup' AND j.carrier_org_id IS DISTINCT FROM $1 ORDER BY l.work_id, l.seq DESC LIMIT 100`, [me],
  )).rows.map((h) => ({ ...h, code_th: BK.CODE_TH[h.code] || null }));
  return { handed_over: handed, member: memberOk, fee_blocked: fees.blocked, overdue_amount: Number(fees.overdue), service_fees: Object.entries(await FP.serviceFees(c)).map(([key, fee_percent]) => ({ key, name_th: FP.SERVICE_TH[key], fee_percent })), open: openOut, mine: mineOut };
})));

async function carrierJob(c, req, id, me) {
  if (!UUID_RE.test(id)) fail(404, 'job_not_found');
  const j = (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1 FOR UPDATE', [id])).rows[0];
  if (!j) fail(404, 'job_not_found');
  if (me && j.carrier_org_id !== me) fail(404, 'job_not_found');
  return j;
}

/** องค์กรตัวอย่าง [DEMO] กับองค์กรจริงรับงานกันไม่ได้ */
async function sameWorld(c, j, me) {
  if (!(await c.query('SELECT procurement.is_demo_org($1) = procurement.is_demo_org($2) AS ok', [j.requester_org_id, me])).rows[0].ok) fail(404, 'job_not_found');
}
const awardTo = (c, actor) => (j, me, price) => award(c, j, me, price, null, actor);
const assignTo = (c, actor) => (x) => assignVehicle(c, { ...x, body: { use_reservation_id: x.reservation || undefined }, actor });

// ---------------------------------------------------------------- ข้อเสนองานตามลำดับสิทธิ์ (ช่วง 4)
router.get('/carrier/offers', route(async (req) => db(req, async (c) => {
  const me = await carrier(c, req, { provider: true });
  await DP.tick(c);
  const rows = (await c.query(
    `SELECT ${JOB_COLS}, f.offer_id, f.tier, f.price AS offer_price, f.reason, f.status AS offer_status, f.offered_at, f.expires_at, f.responded_at, f.decline_reason, f.driver_id AS default_driver_id, f.reservation_id, bk.after_pickup AS bk_after, bk.handover AS bk_handover, bk.backup_id AS bk_id,
            v.body_type AS offer_body, v.license_plate AS offer_plate, logistics.truck_tier(f.carrier_vehicle_id) AS offer_truck_tier, r.plan_start_at AS offer_start, r.plan_end_at AS offer_end
       FROM logistics.dispatch_offer f JOIN ${JOB_FROM.replace('procurement.transport_job j', 'procurement.transport_job j ON j.job_id = f.job_id')}
       JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = f.carrier_vehicle_id JOIN logistics.dispatch_run r ON r.job_id = f.job_id
       LEFT JOIN logistics.backup_request bk ON bk.backup_id = f.backup_id
      WHERE f.org_id = $1 AND (f.status = 'offered' OR f.offered_at > now() - interval '7 days') ORDER BY (f.status = 'offered') DESC, CASE WHEN f.status = 'offered' THEN f.expires_at END, f.offered_at DESC LIMIT 100`, [me],
  )).rows;
  const out = []; const V = await MS.view(c, [...new Set(rows.map((x) => x.job_id))]); const R = await RG.view(c, [...new Set(rows.map((x) => x.job_id))]); const G = await BD.view(c, [...new Set(rows.map((x) => x.job_id))]);
  for (const x of rows) {
    // eslint-disable-next-line no-await-in-loop
    const fee = await FP.feeOfJob(c, x, Number(x.offer_price), me, x.offer_truck_tier, x.offer_body);
    const b = base(x);
    out.push({
      offer_id: x.offer_id, tier: x.tier, tier_th: DP.TIER_TH[x.tier], reason: x.reason, status: x.offer_status, offered_at: x.offered_at, expires_at: x.expires_at, responded_at: x.responded_at, decline_reason: x.decline_reason,
      license_plate: x.offer_plate, default_driver_id: x.default_driver_id, uses_reservation: Boolean(x.reservation_id), plan_start_at: x.offer_start, plan_end_at: x.offer_end,
      truck_tier: x.offer_truck_tier, price: Number(x.offer_price), fee_base: fee.fee_base, fee_percent: fee.fee_percent, fee_amount: fee.fee_amount, net: Math.round((Number(x.offer_price) - fee.fee_amount) * 100) / 100,
      backup: x.bk_id ? { after_pickup: x.bk_after } : null,
      job: { ...b, multi: MS.board(V.get(x.job_id)), rig: RG.board(R.get(x.job_id)), border: BD.board(G.get(x.job_id)), ...(x.bk_handover ? { origin_province: x.bk_handover.province, distance_km: n(x.bk_handover.distance_km) ?? b.distance_km } : {}), status: undefined, agreed_price: undefined, carrier_name: undefined, requester_name: x.requester_org_name || firstName(x.requester_farmer_name) },
    });
  }
  const drivers = (await c.query(`SELECT driver_id, full_name FROM logistics.carrier_driver WHERE org_id = $1 AND status = 'active' ORDER BY full_name`, [me])).rows;
  return { now: new Date(), offers: out, drivers };
})));
/** ข้อเสนอที่หมดเวลาแล้ว: ตอบ 409 และเดินลำดับต่อทันที ไม่รองานตั้งเวลา */
const answer = (fn) => route(async (req) => db(req, async (c) => {
  if (!UUID_RE.test(str(req.params.id))) fail(404, 'offer_not_found');
  try { return await fn(c, req); } catch (e) { if (e && e.body && e.body.error === 'offer_expired') await DP.tick(c); throw e; }
}));
router.post('/carrier/offers/:id/accept', answer(async (c, req) => {
  const did = str(req.body && req.body.driver_id);
  if (did && !UUID_RE.test(did)) fail(404, 'driver_not_found');
  return txn(c, async () => {
    const me = await carrier(c, req); const actor = LS.actor(req);
    return DP.accept(c, { offerId: req.params.id, me, driverId: did || null, actor, award: awardTo(c, actor), assign: assignTo(c, actor) });
  });
}));
router.post('/carrier/offers/:id/decline', answer((c, req) => txn(c, async () => {
  const me = await carrier(c, req, { provider: true });
  return DP.decline(c, { offerId: req.params.id, me, reason: str(req.body && req.body.reason).slice(0, 300), actor: LS.actor(req) });
})));

router.post('/carrier/jobs/:id/accept', route(async (req) => db(req, (c) => txn(c, async () => {
  const me = await carrier(c, req);
  const j = await carrierJob(c, req, str(req.params.id), null);
  // รถสำรองบนกระดาน: ระบุรถที่ไปแทนทันที
  if (j.status !== 'open' && (await c.query(`SELECT 1 FROM logistics.backup_request WHERE job_id = $1 AND status = 'offering'`, [j.job_id])).rowCount) {
    await sameWorld(c, j, me);
    const vid = str(req.body && req.body.carrier_vehicle_id); const did = str(req.body && req.body.driver_id);
    if (!UUID_RE.test(vid)) fail(400, 'vehicle_required');
    if (did && !UUID_RE.test(did)) fail(404, 'driver_not_found');
    const x = await DP.acceptBackupOnBoard(c, { jobId: j.job_id, me, vehicleId: vid, driverId: did || null, actor: LS.actor(req), award: awardTo(c, LS.actor(req)), assign: assignTo(c, LS.actor(req)) });
    return { status: 'assigned', ...x };
  }
  if (j.pricing_mode !== 'fixed') fail(409, 'bidding_job');
  if (j.status !== 'open') fail(409, 'job_taken');
  await sameWorld(c, j, me);
  // ช่วงเสนอให้ผู้มีสิทธิ์ก่อน: รายอื่นรับตัดหน้าไม่ได้
  if ((await c.query(`SELECT 1 FROM logistics.dispatch_run WHERE job_id = $1 AND status = 'offering'`, [j.job_id])).rowCount) {
    const o = (await c.query(`SELECT offer_id FROM logistics.dispatch_offer WHERE job_id = $1 AND org_id = $2 AND status = 'offered' AND expires_at > now() ORDER BY score DESC LIMIT 1`, [j.job_id, me])).rows[0];
    if (!o) fail(409, 'job_reserved');
    const x = await DP.accept(c, { offerId: o.offer_id, me, actor: LS.actor(req), award: awardTo(c, LS.actor(req)), assign: assignTo(c, LS.actor(req)) });
    return { status: 'assigned', ...x };
  }
  if (LD.isLocal(j)) fail(409, 'job_reserved');   // งานในพื้นที่: เฉพาะรถที่ระบบเสนอ
  await award(c, j, me, Number(j.system_price), null, LS.actor(req));
  return { ok: true, status: 'assigned', agreed_price: Number(j.system_price) };
}))));

router.put('/carrier/jobs/:id/bid', route(async (req) => db(req, (c) => txn(c, async () => {
  const me = await carrier(c, req);
  const j = await carrierJob(c, req, str(req.params.id), null);
  if (j.pricing_mode !== 'bidding') fail(409, 'not_bidding_job');
  if (!isOpen(j)) fail(409, 'job_not_open');
  await sameWorld(c, j, me);
  const price = Number(req.body && req.body.price);
  if (!(price > 0 && price <= 1e7)) bad('price');
  let note = str(req.body && req.body.note);
  if (IR.read(j)) {
    if (!req.body.passing || me===j.requester_org_id || me===IR.read(j).insurer || price<0.01) fail(409,'insured_bid_required');
    const trip=req.body.passing;
    const match=await BH.verify(c,me,trip,j.job_id);
    await IR.check(c,j,match.plan.start,match.plan.end);
    note=IR.encode(match,trip,crypto.randomUUID());
  }
  if (note.length > 300) bad('note');
  const right = (await DP.regulars(c, j.job_id, me))[0] || null;   // สิทธิ์รถประจำของพื้นที่นี้
  if (!right && inFirst(j)) fail(409, 'regular_first', { until: j.bid_regular_until });
  const r = (await c.query(
    `INSERT INTO procurement.transport_job_bid (job_id, carrier_org_id, price, note, is_regular, queue_id, route_id)
     VALUES ($1, $2, $3, $4, $5, (SELECT queue_id FROM logistics.truck_queue_member WHERE member_id = $6), (SELECT route_id FROM logistics.route_truck WHERE route_truck_id = $7))
     ON CONFLICT (job_id, carrier_org_id) DO UPDATE SET price = EXCLUDED.price, note = EXCLUDED.note, is_regular = EXCLUDED.is_regular, queue_id = EXCLUDED.queue_id, route_id = EXCLUDED.route_id, status = 'active', updated_at = now()
     RETURNING bid_id`, [j.job_id, me, Math.round(price * 100) / 100, note || null, Boolean(right), right ? right.queue_member_id || null : null, right ? right.route_truck_id || null : null],
  )).rows[0];
  return { ok: true, bid_id: r.bid_id, is_regular: Boolean(right) };
}))));
router.post('/carrier/jobs/:id/bid/withdraw', route(async (req) => db(req, (c) => txn(c, async () => {
  const me = await carrier(c, req, { provider: true });
  const j = await carrierJob(c, req, str(req.params.id), null);
  if (j.status !== 'open') fail(409, 'job_not_open');
  const r = await c.query(`UPDATE procurement.transport_job_bid SET status = 'withdrawn', updated_at = now() WHERE job_id = $1 AND carrier_org_id = $2 AND status = 'active'`, [j.job_id, me]);
  if (!r.rowCount) fail(404, 'bid_not_found');
  return { ok: true };
}))));

router.post('/carrier/jobs/:id/assign', route(async (req) => db(req, (c) => FB.again(() => txn(c, async () => {
  const me = await carrier(c, req, { provider: true });
  const j = await carrierJob(c, req, str(req.params.id), me);
  if (!ACTIVE_DRIVER.includes(j.status)) fail(409, 'job_not_assignable');
  // เปลี่ยนรถ/คนขับของบริษัทเดียวกันระหว่างทาง (ช่วง 5): ต้องบอกเหตุ — ประวัติรถเดิมเก็บใน logistics.work_leg
  if (j.status !== 'assigned' && j.carrier_vehicle_id && j.carrier_vehicle_id !== str(req.body && req.body.carrier_vehicle_id) && str(req.body && req.body.reason).length < 3) fail(400, 'change_reason_required');
  const vid = str(req.body && req.body.carrier_vehicle_id);
  const did = str(req.body && req.body.driver_id);
  if (!UUID_RE.test(vid)) fail(404, 'vehicle_not_found');
  if (!UUID_RE.test(did)) fail(404, 'driver_not_found');
  const v = (await c.query(`SELECT * FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2 AND status = 'active'`, [vid, me])).rows[0];
  if (!v) fail(404, 'vehicle_not_found');
  const d = (await c.query(
    `SELECT *, license_expires_on < (now() AT TIME ZONE 'Asia/Bangkok')::date AS expired FROM logistics.carrier_driver
      WHERE driver_id = $1 AND org_id = $2 AND status = 'active'`, [did, me],
  )).rows[0];
  if (!d) fail(404, 'driver_not_found');
  if (d.expired) fail(409, 'driver_license_expired');
  // ช่วงเวลาที่ใช้รถ: ผู้ขนส่งกำหนด หรือประมาณจากเวลารับ + เวลาขับ + ขึ้น/ลงสินค้า · ทับกับงานอื่นของรถ/คนขับ = จัดไม่ได้
  const cfg = await FB.settings(c);
  const from = FB.bkk(FB.ymd(new Date(j.pickup_date.getTime() - j.pickup_date.getTimezoneOffset() * 60e3)), str(j.pickup_time_from).slice(0, 5) || '08:00');
  const plan = FB.readPlan(req.body, j.plan_start_at && j.plan_end_at ? { start: j.plan_start_at, end: j.plan_end_at }
    : { start: from, end: new Date(from.getTime() + (cfg.load_minutes + cfg.unload_minutes + (Number(j.duration_min) || 120)) * 60e3) });
  return assignVehicle(c, { j, me, vehicle: v, driver: d, plan, body: req.body, actor: LS.actor(req) });
})))));

/** กำหนดรถ (และคนขับ) ให้งาน + ล็อกเวลาในปฏิทิน · driver = null ได้เมื่อรับงานจากข้อเสนอ (กำหนดคนขับทีหลังก่อนรับสินค้า) */
async function assignVehicle(c, { j, me, vehicle: v, driver: d, plan, body, actor }) {
  if (IR.read(j)) {
    if (j.carrier_vehicle_id && j.carrier_vehicle_id!==v.carrier_vehicle_id) fail(409,'insured_vehicle_locked');
    await IR.check(c,j,plan.start,plan.end);
  }
  const vid = v.carrier_vehicle_id; const did = d ? d.driver_id : null; await QR.beforeAssign(c, j, vid);
  const border = await BD.assertPermitted(c, j.job_id, { vehicle: v, driver: d, plan }); BD.assertCutoff(border, j, plan, (await FB.settings(c)).load_minutes);
  const rigged = await RG.beforeAssign(c, j, v, plan, body, { role: 'carrier', org: me, actor });
  await FB.useReservation(c, { me, body, vehicleId: vid, kind: 'transport_job', id: j.job_id, actor });
  const warn = await FB.assertAssignable(c, { me, vehicle: v, driver: d, plan, kind: 'transport_job', id: j.job_id, trip: LD.isLocal(j) ? await LD.tripKey(c, j.job_id) : null });
  // ก่อนรับสินค้า: รถที่ใส่ของไม่ได้จัดไม่ได้ · เปลี่ยนรถระหว่างทางของบนรถอาจเหลือบางส่วนแล้ว = เตือน
  const no = FB.unfit(j, v); if (no.length && ['open', 'assigned'].includes(j.status)) fail(409, no[0].code, { ...no[0], errors: no }); warn.push(...no);
  const vehicle = { license_plate: v.license_plate, plate_province: v.plate_province || null, wheel_class: v.wheel_class || null,
    type_name: { Truck: 'รถบรรทุก', Trailer: 'รถพ่วง', Pickup: 'รถกระบะ', Other: 'อื่น ๆ' }[v.vehicle_type] || v.vehicle_type,
    capacity_ton: n(v.capacity_ton), refrigerated: Boolean(v.is_refrigerated) };
  const driver = d ? { name: d.full_name, phone: d.phone } : null;
  // ลิงก์คนขับรายเที่ยว: เปลี่ยนคนขับ = ลิงก์ใหม่ (ลิงก์เดิมใช้ไม่ได้)
  const token = !d ? null : j.driver_token && j.driver_id === did ? j.driver_token : newToken();
  await c.query(`UPDATE procurement.transport_job SET carrier_vehicle_id = $2, driver_id = $3, vehicle_snapshot = $4, driver_snapshot = $5, warnings = $6,
                  driver_token = $7, driver_token_issued_at = CASE WHEN driver_token IS DISTINCT FROM $7 THEN now() ELSE driver_token_issued_at END,
                  driver_opened_at = CASE WHEN driver_token IS DISTINCT FROM $7 THEN NULL ELSE driver_opened_at END,
                  plan_start_at = $8, plan_end_at = $9, updated_at = now() WHERE job_id = $1`,
  [j.job_id, vid, did, JSON.stringify(vehicle), driver ? JSON.stringify(driver) : null, JSON.stringify(warn), token, plan.start.toISOString(), plan.end.toISOString()]);
  // ค่าบริหารตามรถที่วิ่งจริง: ใช้อัตราที่ล็อกไว้ตอนได้งาน · รับสินค้าแล้วไม่เปลี่ยน
  const fx = (await c.query(
    `UPDATE procurement.transport_job t SET truck_tier = z.tier, fee_rule_id = (z.q->>'rule_id')::uuid, fee_percent = (z.q->>'fee_percent')::numeric, fee_amount = (z.q->>'fee_amount')::numeric, fee_base_amount = (z.q->>'fee_base')::numeric
       FROM (SELECT job_id, x.tier, CASE WHEN $3::text = 'cage' THEN COALESCE(fee_quotes->('cage_' || x.tier), fee_quotes->'cage', fee_quotes->x.tier) ELSE fee_quotes->x.tier END AS q, fee_percent AS was FROM procurement.transport_job, (SELECT logistics.truck_tier($2) AS tier) x WHERE job_id = $1) z
      WHERE t.job_id = z.job_id AND t.status = 'assigned' AND z.q IS NOT NULL AND (t.truck_tier IS DISTINCT FROM z.tier
        OR (t.fee_quotes ?| ARRAY['cage', 'cage_regular', 'cage_general'] AND t.fee_percent IS DISTINCT FROM (z.q->>'fee_percent')::numeric))
        RETURNING z.tier, z.was::float8 AS was, t.fee_percent::float8 AS now`, [j.job_id, vid, v.body_type || null],
  )).rows[0];
  if (fx && fx.was !== fx.now) await c.query(`INSERT INTO logistics.dispatch_log (job_id, action, detail, actor) VALUES ($1, 'fee_by_truck', $2, 'system')`, [j.job_id, JSON.stringify({ plate: v.license_plate, truck_tier: fx.tier, from: fx.was, to: fx.now })]);
  await rigged();   // หาง/ตู้ จองในธุรกรรมเดียวกัน — ชิ้นใดชน ทั้งชุดไม่ถูกจอง
  const why = str(body && body.reason).slice(0, 150);
  await event(c, j.job_id, 'vehicle_assigned', actor, `${j.vehicle_snapshot && !j.backup && j.vehicle_snapshot.license_plate !== v.license_plate ? `${j.vehicle_snapshot.license_plate} → ` : ''}${v.license_plate}${d ? ` · ${d.full_name}` : ' · ยังไม่กำหนดคนขับ'}${why ? ` · ${why}` : ''}`);
  return { ok: true, vehicle, driver, warnings: warn, driver_token: token, plan_start_at: plan.start, plan_end_at: plan.end };
}

/** รับสินค้า → ออกเดินทาง → ส่งถึง (ผู้ขนส่งในพอร์ทัล หรือ คนขับจากมือถือ) · at = เวลาที่กดจริงเมื่อส่งย้อนหลังตอนไม่มีสัญญาณ */
async function applyStatus(c, j, body, actor, at = null, { custody = false } = {}) {
  const to = str(body && body.status);
  if (!STEP[to]) bad('status');
  if (j.status !== STEP[to]) fail(409, 'invalid_transition', { from: j.status, to });
  if (IR.read(j) && ['picked_up','in_transit'].includes(to)) {
    const now=new Date();
    const end=new Date(Math.max(+new Date(j.plan_end_at),+now+Math.max(1,Number(j.duration_min))*60000));
    await IR.check(c,j,now,end);
  }
  if (!j.carrier_vehicle_id) fail(409, 'vehicle_not_assigned');
  if (!j.driver_id) fail(409, 'driver_not_assigned');
  if (to === 'picked_up') await QR.beforePickup(c, j);   // เที่ยวกลับของคิว: ล้างรถและตรวจเอกสารกับอุณหภูมิก่อนรับของ
  const rig = await RG.rigOf(c, j.job_id); if (rig && rig.mode === 'drop' && to === 'delivered' && !custody) fail(409, 'custody_required');   // ลานยังไม่รับฝาก = งานยังไม่จบ
  const stops = await MS.one(c, j.job_id);
  if (stops && to === 'delivered') {   // หลายจุด: งานจบเมื่อทุกจุดจบ
    const left = MS.openStops(stops); if (left.length !== 1 || left[0].kind !== 'delivery') fail(409, 'stops_remaining', { stops: left.map((s) => s.seq) });
    return stopStatus(c, j, left[0].stop_id, body, actor, at);
  }
  let note = str(body && body.note).slice(0, 300) || null;
  let tempC = readTemp(body);
  const warm = ['picked_up', 'delivered'].includes(to) && !custody ? DC.reading(j, to, tempC) : false;
  if (to === 'delivered' && !custody && (await c.query('SELECT require_delivery_proof AS r FROM logistics.transport_settings')).rows[0].r
    && !stops && !(await c.query(`SELECT 1 FROM logistics.work_proof WHERE work_kind = 'transport_job' AND work_id = $1 AND stage = 'delivery'`, [j.job_id])).rowCount) fail(409, 'delivery_proof_required');
  if (to === 'delivered' && LD.isLocal(j)) await LD.checkDelivery(c, j, body);
  // เวลาไม่ย้อนก่อนขั้นก่อนหน้า และไม่อยู่ในอนาคต
  const prev = Math.max(...[j.assigned_at, j.picked_up_at, j.departed_at].filter(Boolean).map((x) => new Date(x).getTime()));
  const when = at ? new Date(Math.min(Date.now(), Math.max(at.getTime(), prev))) : null;
  const set = { picked_up: 'picked_up_at = COALESCE($3, now())', in_transit: 'departed_at = COALESCE($3, now()), eta_at = COALESCE($3, now()) + make_interval(mins => COALESCE((pickup_override->>\'duration_min\')::numeric, duration_min, 0)::int)', delivered: 'delivered_at = COALESCE($3, now())' }[to];
  // ยอดที่ขึ้นรถจริงต้องบันทึกก่อนสถานะ — ศูนย์ตัดยอดคงคลังตามยอดนี้
  const border = to === 'picked_up' ? await BD.beforePickup(c, j.job_id) : to === 'delivered' ? await BD.borderOf(c, j.job_id) : null;   // นำเข้า: ด่านต้องปล่อยก่อน
  if (rig && to === 'picked_up') {
    const h = await RG.hook(c, j, { rig: { temp_c: tempC, ...(body.rig || {}) } }, { actor, at: when, strict: true });
    tempC = tempC ?? h.temp; note = [note, h.seal && `ซีล ${h.seal}`, h.release && `ใบปล่อย ${h.release}`].filter(Boolean).join(' · ').slice(0, 300) || null;
  }
  if (border && (to === 'picked_up') === (border.direction === 'import')) { if (await BD.handover(c, j, border, body, { actor, at: when })) note = [note, 'ส่งมอบที่ด่าน ลงนามครบสองฝ่าย'].filter(Boolean).join(' · ').slice(0, 300); }
  const loaded = to === 'picked_up' && stops ? await MS.loadFirst(c, j.job_id, body, when) : null;
  await c.query(`UPDATE procurement.transport_job SET status = $2, ${set}, updated_at = now() WHERE job_id = $1`, [j.job_id, to, when]);
  await event(c, j.job_id, to, actor, note, tempC, when); if (warm) await tooWarm(c, j, tempC, actor, when);
  if (loaded) { const short = loaded.rows.filter((x) => x.missing); if (short.length) await BK.report(c, await BK.work(c, 'transport_job', j.job_id), { code: 'quantity_mismatch', detail: `ขึ้นรถไม่ครบ: ${short.map((x) => `${x.product} (${x.lot_no}) ขาด ${x.missing} ${x.unit}`).join(' · ')}`, source: 'system', actor, at: when || new Date() }); }
  if (to === 'in_transit' && stops) await c.query(`UPDATE logistics.work_stop SET eta_at = COALESCE($2, now()) + (planned_at - (SELECT planned_at FROM logistics.work_stop WHERE job_id = $1 AND seq = 1)) - make_interval(mins => COALESCE($3::int, (SELECT load_minutes FROM logistics.transport_settings)::int)) WHERE job_id = $1 AND status = 'pending' AND planned_at IS NOT NULL`, [j.job_id, when, LD.isLocal(j) ? j.quote.handling_minutes ?? 15 : null]);
  if (to !== 'delivered') await BK.originalContinues(c, j, actor); else if (rig) await RG.afterDelivered(c, j);
  if (stops) await MR.hook(c, j);   // รอบส่งของตลาดหลายหมวด: ยอดขึ้นรถจริง → ตัดสต๊อกของแต่ละร้าน
  return { ok: true, status: to };
}
const STOP_TH = { arrived: 'ถึงจุด', loaded: 'รับสินค้าที่จุด', delivered: 'ส่งแล้วที่จุด', failed: 'ส่งไม่ได้ที่จุด' };
/** จุดรับ-ส่งหนึ่งจุด (คนขับ ผู้ขนส่ง หรือศูนย์ที่รับของ) · จุดสุดท้ายจบ = งานส่งถึงแล้ว — j ต้องล็อกแล้ว */
const readTemp = (b) => { if (!b || b.temp_c === undefined || b.temp_c === null || b.temp_c === '') return null; const t = Number(b.temp_c); if (!Number.isFinite(t) || t < -40 || t > 60) bad('temp_c'); return Math.round(t * 10) / 10; };
const tooWarm = async (c, j, t, actor, at) => BK.report(c, await BK.work(c, 'transport_job', j.job_id), { code: 'temperature', detail: `อุณหภูมิตอนส่ง ${t} °C เกินกำหนด ${j.quote.cold.hi} °C`, source: actor.startsWith('driver') ? 'driver' : 'carrier', actor, at: at || new Date() });
async function stopStatus(c, j0, stopId, d, actor, at = null, { hub = false, custody = false } = {}) {
  let j = j0;
  if (d && d.status === 'delivered' && !custody && (await c.query(`SELECT 1 FROM logistics.work_rig r JOIN logistics.work_stop s ON s.job_id = r.job_id AND s.stop_id = $2 WHERE r.job_id = $1 AND r.mode = 'drop' AND r.dropped_at IS NULL AND s.hub_id = r.drop_hub_id`, [j.job_id, UUID_RE.test(str(stopId)) ? stopId : null])).rowCount) fail(409, 'custody_required');
  if (hub && j.status === 'picked_up') { await applyStatus(c, j, { status: 'in_transit' }, actor, at); j = (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1', [j.job_id])).rows[0]; }   // ของถึงศูนย์แล้ว แต่คนขับไม่ได้กดออกเดินทาง
  const from = Math.max(...[j.assigned_at, j.picked_up_at, j.departed_at].filter(Boolean).map((x) => new Date(x).getTime())); const when = new Date(Math.min(Date.now(), Math.max(at ? at.getTime() : Date.now(), from)));
  if (d && d.status === 'delivered' && !hub && (await c.query('SELECT require_delivery_proof AS r FROM logistics.transport_settings')).rows[0].r
    && !(await c.query(`SELECT 1 FROM logistics.work_proof WHERE work_kind = 'transport_job' AND work_id = $1 AND stage = 'delivery' AND job_stop_id = $2`, [j.job_id, UUID_RE.test(str(stopId)) ? stopId : null])).rowCount) fail(409, 'delivery_proof_required');
  if (d && d.status === 'delivered' && LD.isLocal(j)) await LD.checkDelivery(c, j, d, stopId);
  if (d && d.status === 'delivered' && ['in_transit'].includes(j.status)) {   // ส่งออกหลายจุด: จุดสุดท้าย = ด่าน
    const w = await BD.borderOf(c, j.job_id); if (w && w.direction === 'export' && (await c.query('SELECT 1 FROM logistics.work_stop WHERE stop_id = $2 AND seq = (SELECT max(seq) FROM logistics.work_stop WHERE job_id = $1)', [j.job_id, UUID_RE.test(str(stopId)) ? stopId : null])).rowCount) await BD.handover(c, j, w, d, { actor, at: when });
  }
  const tempC = readTemp(d); const warm = d && d.status === 'delivered' && !hub && !custody ? DC.reading(j, 'delivered', tempC) : false;
  const r = await MS.finishStop(c, j, stopId, d, when);
  if (r.already) return { ok: true, status: j.status, stop_status: r.stop.status, already: true };
  const name = `${STOP_TH[d.status]} ${r.stop.seq} ${r.stop.name || r.stop.province}`;
  await event(c, j.job_id, `stop_${d.status}`, actor, `${name}${r.rows ? ` · ${r.rows.map((x) => `${x.product} ${x.good} ${x.unit}`).join(', ')}` : ''}${d.note ? ` · ${str(d.note)}` : ''}`.slice(0, 300), tempC, when); if (warm) await tooWarm(c, j, tempC, actor, when);
  if (r.problem || r.failed) await BK.report(c, await BK.work(c, 'transport_job', j.job_id), { code: r.failed ? 'delivery_failed' : 'quantity_mismatch', detail: `จุดที่ ${r.stop.seq}: ${r.failed ? str(d.note) : r.problem}`, source: hub ? 'system' : actor.startsWith('driver') ? 'driver' : 'carrier', actor, at: when });
  const done = await closeIfDone(c, j, r.left, actor, when); await MR.hook(c, j);
  return { ok: true, status: done ? 'delivered' : j.status, stop_status: d.status, stops_left: r.left };
}
async function closeIfDone(c, j, left, actor, when = new Date()) {
  if (left > 0 || j.status !== 'in_transit') return false;
  await c.query(`UPDATE procurement.transport_job SET status = 'delivered', delivered_at = $2, updated_at = now() WHERE job_id = $1`, [j.job_id, when]);
  await event(c, j.job_id, 'delivered', actor, 'ครบทุกจุด', null, when); await RG.afterDelivered(c, j);
  return true;
}
router.post('/carrier/jobs/:id/status', route(async (req) => db(req, async (c) => {
  try {
    return await txn(c, async () => {
      const me = await carrier(c, req, { provider: true });
      const j = await carrierJob(c, req, str(req.params.id), me);
      return applyStatus(c, j, req.body, LS.actor(req));
    });
  } catch (e) { await LD.pinMiss(c, req.params.id, e); await txn(c, () => RG.reportMismatch(c, req.params.id, e, { actor: LS.actor(req), source: 'carrier' })); throw e; }
})));
/** ผู้ขนส่งขอฝากหาง/ตู้ที่ลานแทนคนขับ (ข้อมูลเดียวกับที่คนขับส่งจากมือถือ) */
router.post('/carrier/jobs/:id/drop', route(async (req) => db(req, async (c) => {
  try {
    return await txn(c, async () => {
      const me = await carrier(c, req, { provider: true }); const j = await carrierJob(c, req, str(req.params.id), me); const t = await RG.drop(c, j, req.body || {}, { actor: LS.actor(req) });
      await event(c, j.job_id, 'custody_requested', LS.actor(req), t.transfer_no); return { ok: true, transfer_no: t.transfer_no, transfer_id: t.transfer_id, status: t.status };
    });
  } catch (e) { await txn(c, () => RG.reportMismatch(c, req.params.id, e, { actor: LS.actor(req), source: 'carrier' })); throw e; }
}), 201));

router.post('/carrier/jobs/:id/stops/:sid/status', route(async (req) => db(req, (c) => txn(c, async () => {
  const me = await carrier(c, req, { provider: true });
  const j = await carrierJob(c, req, str(req.params.id), me);
  return stopStatus(c, j, str(req.params.sid), req.body || {}, LS.actor(req));
}))));

router.post('/carrier/jobs/:id/driver-link', route(async (req) => db(req, (c) => txn(c, async () => {
  const me = await carrier(c, req, { provider: true });
  const j = await carrierJob(c, req, str(req.params.id), me);
  if (!ACTIVE_DRIVER.includes(j.status)) fail(409, 'job_not_active');
  if (!j.driver_id) fail(409, 'vehicle_not_assigned');
  const token = newToken();
  await c.query('UPDATE procurement.transport_job SET driver_token = $2, driver_token_issued_at = now(), driver_opened_at = NULL, updated_at = now() WHERE job_id = $1', [j.job_id, token]);
  await event(c, j.job_id, 'driver_link', LS.actor(req), 'ออกลิงก์คนขับใหม่');
  return { ok: true, driver_token: token };
}))));

/** ร้านแจ้งว่านำมาส่งเองแต่ไม่ได้มา ผู้ขนส่งไปรับเอง: ค่ารวบรวมกลับเป็นยอดเดิม */
router.post('/carrier/jobs/:id/gather', route(async (req) => db(req, (c) => txn(c, async () => {
  const j = await carrierJob(c, req, str(req.params.id), await carrier(c, req, { provider: true })); await GA.undo(c, j, str(req.body && req.body.sale_id), LS.actor(req)); return { ok: true };
}))));
router.post('/carrier/jobs/:id/payment-received', route(async (req) => db(req, (c) => txn(c, async () => {
  const me = await carrier(c, req, { provider: true });
  const j = await carrierJob(c, req, str(req.params.id), me);
  if (['open', 'cancelled'].includes(j.status)) fail(409, 'job_not_active');
  if (j.payment_received_at) return { ok: true, payment_received_at: j.payment_received_at };
  if (await FN.receivedByJob(c, j.job_id, { type: 'organization', id: me, actor: LS.actor(req) })) {   // ช่วง 9: ปิดยอดค้างจ่ายของงานนี้
    const at = (await c.query('SELECT payment_received_at AS t, (SELECT held::float8 FROM logistics.v_settlement v WHERE v.job_id = j.job_id AND v.kind = \'freight\') AS held FROM procurement.transport_job j WHERE job_id = $1', [j.job_id])).rows[0];
    await event(c, j.job_id, 'payment_received', LS.actor(req), at.held > 0 ? `ได้รับค่าขนส่งแล้ว พักไว้ ${at.held} บาทระหว่างเคลม` : 'ได้รับค่าขนส่งครบ'); return { ok: true, payment_received_at: at.t, held: at.held };
  }
  const r = (await c.query('UPDATE procurement.transport_job SET payment_received_at = now(), updated_at = now() WHERE job_id = $1 RETURNING payment_received_at', [j.job_id])).rows[0];
  await event(c, j.job_id, 'payment_received', `org:${me}`, `ได้รับค่าขนส่ง ${Number(j.agreed_price)} บาท`);
  return { ok: true, payment_received_at: r.payment_received_at };
}))));

// ---------------------------------------------------------------- ค่าธรรมเนียม AgroLink ของผู้ขนส่ง
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
router.get('/carrier/fees', route(async (req) => db(req, async (c) => {
  const me = await carrier(c, req, { provider: true });
  const month = str(req.query.month);
  if (month && !MONTH_RE.test(month)) bad('month');
  const charges = (await c.query(
    `SELECT c.charge_id, c.charge_no, c.job_id, j.job_no, c.booking_id, c.group_buy_id,
            COALESCE('งานเรียกรถ ' || j.job_no || ' · ' || j.cargo_desc, 'ประมูลรวมออเดอร์ · ' || gb.product_description, to_jsonb(c)->>'source_text') AS description,
            c.base_amount, c.fee_percent, c.fee_amount, c.status, c.settled_via, to_char(c.due_date, 'YYYY-MM-DD') AS due_date,
            to_char(c.paid_on, 'YYYY-MM-DD') AS paid_on, c.bank_ref, c.decision_note, c.created_at,
            to_char(c.created_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM') AS month,
            (c.status = 'due' AND c.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS past_due
       FROM procurement.transport_fee_charge c
       LEFT JOIN procurement.transport_job j ON j.job_id = c.job_id
       LEFT JOIN procurement.group_buy gb ON gb.group_buy_id = c.group_buy_id
      WHERE c.carrier_org_id = $1 AND ($2 = '' OR to_char(c.created_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM') = $2)
      ORDER BY c.created_at DESC LIMIT 500`, [me, month],
  )).rows.map((r) => ({ ...r, base_amount: n(r.base_amount), fee_percent: n(r.fee_percent), fee_amount: n(r.fee_amount) }));
  const months = (await c.query(
    `SELECT to_char(created_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM') AS month, sum(fee_amount) AS total,
            sum(fee_amount) FILTER (WHERE status = 'due') AS due
       FROM procurement.transport_fee_charge WHERE carrier_org_id = $1 GROUP BY 1 ORDER BY 1 DESC LIMIT 24`, [me],
  )).rows.map((r) => ({ month: r.month, total: n(r.total), due: n(r.due) || 0 }));
  const sum = (await c.query(
    `SELECT COALESCE(sum(fee_amount) FILTER (WHERE status = 'due'), 0) AS due, COALESCE(sum(fee_amount) FILTER (WHERE status = 'reported'), 0) AS reported,
            procurement.transport_fee_overdue($1) AS overdue, procurement.transport_fee_blocked($1) AS blocked
       FROM procurement.transport_fee_charge WHERE carrier_org_id = $1`, [me],
  )).rows[0];
  const cfg = (await c.query('SELECT promptpay_id, promptpay_name, overdue_grace_days, block_on_overdue FROM procurement.transport_fee_config WHERE id')).rows[0] || {};
  const instr = (await c.query('SELECT payment_instructions FROM procurement.seller_fee_config WHERE id')).rows[0];
  const due = Math.round(Number(sum.due) * 100) / 100;
  let promptpay = null;
  if (cfg.promptpay_id && due > 0) {
    const text = PP.payload(cfg.promptpay_id, due);
    promptpay = { name: cfg.promptpay_name, id_masked: PP.mask(cfg.promptpay_id), amount: due, payload: text, qr_svg: PP.svg(text) };
  }
  return {
    month: month || null, charges, months, outstanding_due: due, reported: Number(sum.reported), overdue: Number(sum.overdue), blocked: sum.blocked,
    grace_days: cfg.overdue_grace_days, block_on_overdue: cfg.block_on_overdue, payment_instructions: instr ? instr.payment_instructions : null, promptpay,
  };
})));

router.post('/carrier/fees/report', route(async (req) => db(req, (c) => txn(c, async () => {
  const me = await carrier(c, req, { provider: true });
  const b = req.body || {};
  const ids = Array.isArray(b.charge_ids) ? [...new Set(b.charge_ids.map(str))] : [];
  if (!ids.length || ids.length > 200 || ids.some((x) => !UUID_RE.test(x))) bad('charge_ids');
  const bankRef = str(b.bank_ref);
  if (bankRef.length < 2 || bankRef.length > 120) bad('bank_ref');
  const paidOn = str(b.paid_on);
  if (!DATE_RE.test(paidOn) || paidOn > todayBkk()) bad('paid_on');
  const url = str(b.evidence_url) || null;
  if (url && !/^https:\/\//i.test(url)) bad('evidence_url');
  const note = str(b.note).slice(0, 500) || null;
  const rows = (await c.query('SELECT charge_id, status FROM procurement.transport_fee_charge WHERE charge_id = ANY($1::uuid[]) AND carrier_org_id = $2 FOR UPDATE', [ids, me])).rows;
  if (rows.length !== ids.length) fail(404, 'charge_not_found');
  const notDue = rows.filter((r) => r.status !== 'due').map((r) => r.charge_id);
  if (notDue.length) fail(409, 'charge_not_due', { charge_ids: notDue });
  const r = await c.query(
    `UPDATE procurement.transport_fee_charge SET status = 'reported', paid_on = $2, bank_ref = $3, evidence_url = $4, report_note = $5,
            reported_at = now(), decision_note = NULL
      WHERE charge_id = ANY($1::uuid[]) RETURNING fee_amount`, [ids, paidOn, bankRef, url, note],
  );
  for (const id of ids) await logAccess(c, 'write', 'procurement.transport_fee_charge', id); // eslint-disable-line no-await-in-loop
  return { ok: true, reported: r.rowCount, total: Math.round(r.rows.reduce((t, x) => t + Number(x.fee_amount), 0) * 100) / 100 };
}))));

module.exports = router;
module.exports.parseJob = parseJob;
module.exports.insertJob = insertJob;
module.exports.acceptDeps = { awardTo, assignTo };
module.exports.requesterOf = requester;
module.exports.stopStatus = stopStatus;
module.exports.driverApi = { stopStatus, driverView, events, applyStatus, savePosition, JOB_COLS, JOB_FROM, ACTIVE_DRIVER, TOKEN_RE };
module.exports.apiView = { full, base };
module.exports.rigApi = { readRig, coldOk };
module.exports.carrierApi = { carrier, sameWorld, award, assignVehicle };
