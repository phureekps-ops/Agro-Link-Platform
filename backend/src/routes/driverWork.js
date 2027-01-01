const crypto = require('crypto');
const express = require('express');

const { withServiceRole, withSessionContext } = require('../db/pool');
const TT = require('../lib/tripTracking');
const WP = require('../lib/workProof');
const BK = require('../lib/backup');
const MS = require('../lib/multiStop');
const RG = require('../lib/rig');
const BD = require('../lib/border');
const TJ = require('./transportJobs').driverApi;
const GB = require('./groupBuyShipment').driverApi;
const OD = require('../lib/onDemand');
const LD = require('../lib/localDelivery');
const LR = require('../lib/localRoute');
const FB = require('../lib/fleetBooking');
const FN = require('../lib/finance');
const DP = require('../lib/dispatch');
const CA = require('./transportJobs').acceptDeps;
const { UUID_RE, fail, str, wrap, txn } = require('../lib/logisticsCommon');

/**
 * หน้าคนขับเดียวทุกงาน (ระบบขนส่งรวม ช่วง 5) · mount ที่ /driver-work · ไม่ต้องมีบัญชี — ส่งรหัสใน header X-Driver-Token
 *   GET  /          งานของคนขับ (งานเรียกรถ · ระบบจัดซื้อ · ประมูลรวมออเดอร์) พร้อมขั้นถัดไป
 *   POST /events    { events: [{ event_id, work_kind, work_id, kind: status|proof|incident|position|drop, recorded_at, data }] } ≤ 50 รายการ
 *                   ส่งย้อนหลังได้ 48 ชั่วโมงเมื่อไม่มีสัญญาณ · event_id ซ้ำ = คืนผลเดิม ไม่เกิดรายการซ้ำ · ผลแยกรายการ
 * รหัสที่ใช้ได้: ลิงก์คนขับ dw_… (ทุกงานของคนขับ) · ลิงก์รายงานเดิมของงานเรียกรถ · ลิงก์รายเที่ยวเดิมของระบบจัดซื้อ dt_…
 */
const router = express.Router();
const DW_RE = /^dw_[A-Za-z0-9_-]{32,64}$/;
const newToken = () => `dw_${crypto.randomBytes(32).toString('base64url')}`;
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const BACK_MS = 48 * 3600e3;
const RANK = { assigned: 1, picked_up: 2, in_transit: 3, delivered: 4, completed: 5 };

/** รหัส → { org, driver_id?, only?: { kind, id } } */
async function resolve(token) {
  const bad = () => fail(401, 'invalid_driver_link');
  return withServiceRole(async (c) => {
    if (DW_RE.test(token)) {
      const l = (await c.query(`UPDATE logistics.driver_link SET opened_at = COALESCE(opened_at, now()) WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now() RETURNING driver_id, org_id`, [hash(token)])).rows[0] || bad();
      if (!(await c.query(`SELECT 1 FROM logistics.carrier_driver WHERE driver_id = $1 AND status = 'active'`, [l.driver_id])).rowCount) bad();
      return { org: l.org_id, driver_id: l.driver_id };
    }
    if (TT.isToken(token)) {
      const x = (await c.query('SELECT trip_id FROM procurement.transport_trip WHERE driver_token_hash = $1', [TT.hashToken(token)])).rows[0] || bad();
      const t = await TT.loadTrip(c, x.trip_id);
      if (!t || t.order_status !== 'awarded' || !['assigned', 'in_transit', 'arrived'].includes(t.status) || (t.status === 'arrived' && Date.now() - new Date(t.arrived_at).getTime() > 12 * 3600e3)) bad();
      return { org: t.carrier_org_id, only: { kind: 'procurement_trip', id: x.trip_id } };
    }
    if (TJ.TOKEN_RE.test(token)) {
      const j = (await c.query(`UPDATE procurement.transport_job SET driver_opened_at = COALESCE(driver_opened_at, now()) WHERE driver_token = $1 AND status <> 'open' RETURNING job_id, carrier_org_id`, [token])).rows[0] || bad();
      return { org: j.carrier_org_id, only: { kind: 'transport_job', id: j.job_id } };
    }
    return bad();
  });
}

// ---------------------------------------------------------------- งานของคนขับ
const loadJob = async (c, id, lock) => (await c.query(`SELECT ${TJ.JOB_COLS} FROM ${TJ.JOB_FROM} WHERE j.job_id = $1${lock ? ' FOR UPDATE OF j' : ''}`, [id])).rows[0];
async function jobView(c, id) {
  const j = await loadJob(c, id); const v = TJ.driverView(j, await TJ.events(c, id)); const m = await MS.one(c, id); const live = TJ.ACTIVE_DRIVER.includes(j.status); const g = (await RG.view(c, [id])).get(id) || null; const parking = Boolean(g && g.mode === 'drop' && !g.dropped_at);
  // ปลดหัวฝากลาน (ช่วง 7): จุดลานจบด้วยใบรับฝากที่ลานยืนยัน ไม่ใช่ปุ่มส่งถึง
  const before = m ? m.stops.filter((s) => !MS.DONE.includes(s.status) && s.seq < m.stops.length).length : 0; const pend = g && g.transfer && g.transfer.status === 'pending' ? g.transfer : null;
  const rig = g && { mode: g.mode, need: g.need, trailer: g.trailer && { no: g.trailer.no, type_th: g.trailer.type_th }, container: g.container && { no: g.container.no, type_th: g.container.type_th }, container_size: g.container_size, reefer: g.reefer, no_open: g.no_open, seal_no: g.hooked_at ? g.seal_no : null, drop: g.drop, hooked: Boolean(g.hooked_at), dropped_at: g.dropped_at, transfer: g.transfer && { transfer_no: g.transfer.transfer_no, kind: g.transfer.kind, status: g.transfer.status, closed_reason: g.transfer.closed_reason }, returning: (await c.query('SELECT 1 FROM logistics.return_task WHERE return_job_id = $1 LIMIT 1', [id])).rowCount > 0, can_drop: parking && j.status === 'in_transit' && !pend && !before };
  // ข้ามแดน (ช่วง 8): คนขับเห็นสถานะปล่อยและคู่ส่งมอบ · ไม่บอกเลขซีล เพื่อให้อ่านจากของจริง
  const bd = (await BD.view(c, [id])).get(id) || null; const border = bd && { name: bd.name, foreign_name: bd.foreign_name, direction: bd.direction, direction_th: bd.direction_th, scope: bd.scope, doc_ref: live ? bd.doc_ref : null, release_status: bd.release_status, expected_at: bd.expected_at, hold_reason: bd.hold_reason, release_ref: bd.release_ref, cutoff_at: bd.cutoff_at, has_seal: Boolean(bd.seal_no), foreign_leg: live ? bd.foreign_leg : null, handed: Boolean(bd.handover), need_handover: bd.scope === 'th_only' && !bd.handover };
  // หลายจุด (ช่วง 6): จุดแรก = จุดรับของงาน · ที่อยู่และเบอร์เห็นเฉพาะระหว่างงาน
  const stops = m && m.stops.filter((s) => s.seq > 1 || !v.origin.handover).map((s) => ({ stop_id: s.stop_id, seq: s.seq, kind: s.kind, first: s.seq === 1, hub: Boolean(s.hub_id), status: s.status, name: s.name, province: s.province, ...(live && !MS.DONE.includes(s.status) ? { address: s.address, lat: s.lat, lng: s.lng, contact_name: s.contact_name, contact_phone: s.contact_phone } : {}), planned_arrival_at: s.eta_at || s.planned_at, due_to: s.due_to, received_by: s.received_by, left_plan: s.left_plan,
    lots: s.lots.map((l) => ({ lot_id: l.lot_id, lot_no: l.lot_no, product: l.product, unit: l.unit, owner_name: l.owner_name, planned: l.planned, good: l.good, damaged: l.damaged, rejected: l.rejected, missing: l.missing })), next: j.status !== 'in_transit' || MS.DONE.includes(s.status) || s.seq === 1 ? [] : s.kind === 'pickup' ? (s.status === 'pending' ? ['arrived', 'loaded'] : ['loaded']) : s.status === 'pending' ? ['arrived', 'delivered', 'failed'] : s.status === 'arrived' ? ['delivered', 'failed'] : ['delivered'] })).map((s) => (parking && s.seq === m.stops.length ? { ...s, next: s.next.filter((x) => x === 'arrived') } : s));
  return { kind: 'transport_job', id, ref_no: v.job_no, status: v.status, next: v.next && !((m || parking) && v.next === 'delivered') ? [{ status: v.next }] : [], rig, border, multi: m ? { on_board: m.on_board, on_board_tons: m.on_board_tons, unit: m.unit, lots: m.lots.map((l) => ({ lot_id: l.lot_id, lot_no: l.lot_no, product: l.product, unit: l.unit, quantity: l.quantity, on_board: l.on_board })) } : null, cargo: v.cargo_desc, tons: v.weight_tons, quantity: v.quantity, quantity_unit: v.quantity_unit, carrier_name: v.carrier_name, plate: v.vehicle && v.vehicle.license_plate, reefer: v.reefer, cold: v.cold || null, temp_min_c: v.temp_min_c, temp_max_c: v.temp_max_c,
    local: LD.isLocal(j) ? { delivery_window:j.quote.delivery_window,delivery_mode:j.quote.delivery_mode, price: Number(j.agreed_price), net: Math.round((j.agreed_price - j.fee_amount) * 100) / 100, wait_free_min: j.quote.wait_free_min, wait_per_15: j.quote.wait_per_15, photos: (await WP.filesOf(c, 'local_job', [id]))(id) } : null,
    plan_start_at: j.plan_start_at, plan_end_at: j.plan_end_at, pickup_date: v.pickup_date, requirements: v.requirements, distance_km: v.distance_km, eta_at: v.eta_at, cash: v.cash, origin: v.origin, stops: stops || [{ ...v.destination, seq: 1 }], tracking: v.tracking, last_located_at: v.last_located_at, events: v.events };
}
async function tripView(c, id) {
  const x = await TT.loadTrip(c, id); const active = ['assigned', 'in_transit'].includes(x.status);
  const s = await TT.summary(c, x);
  return { kind: 'procurement_trip', id, ref_no: `${x.order_no} เที่ยว ${x.trip_seq}`, status: x.status, next: x.status === 'assigned' ? [{ status: 'in_transit' }] : x.status === 'in_transit' ? [{ status: 'arrived' }] : [], cargo: x.commodity_name, tons: Number(x.planned_tons), carrier_name: x.carrier_name, plate: x.vehicle_snapshot && x.vehicle_snapshot.plate,
    plan_start_at: x.plan_start_at, plan_end_at: x.plan_end_at, origin: { address: x.origin_address, province: x.origin_province }, booking: s.booking ? { slot_start: s.booking.slot_start, slot_end: s.booking.slot_end } : null, booking_required: Boolean(s.dock && s.dock.booking_required && !s.booking),
    stops: [{ seq: 1, name: x.point_name, address: x.point_address || x.destination_address, province: x.point_province || x.destination_province, lat: x.point_lat === null ? null : Number(x.point_lat), lng: x.point_lng === null ? null : Number(x.point_lng), contact_name: x.point_contact, contact_phone: x.point_phone }], tracking: active, last_located_at: s.last && s.last.recorded_at, events: [] };
}
async function shipmentView(c, id) {
  const t = (await c.query(`SELECT t.*, g.product_description, o.org_name, b.pickup_note, so.org_name AS seller_name FROM procurement.shipment_trip t JOIN procurement.group_buy g ON g.group_buy_id = t.group_buy_id JOIN procurement.transport_booking b ON b.booking_id = t.booking_id
    LEFT JOIN identity.organization o ON o.org_id = t.carrier_org_id LEFT JOIN identity.organization so ON so.org_id = b.seller_org_id WHERE t.trip_id = $1`, [id])).rows[0];
  const stops = (await c.query(`SELECT s.*, d.receiving_snapshot AS r, d.quantity_unit, d.delivery_note_no, o.org_name FROM procurement.shipment_stop s JOIN procurement.group_buy_delivery_note d ON d.delivery_note_id = s.delivery_note_id JOIN identity.organization o ON o.org_id = d.buyer_org_id WHERE s.trip_id = $1 ORDER BY s.seq`, [id])).rows;
  const active = ['planned', 'loading', 'in_transit'].includes(t.status); const pos = (await c.query('SELECT max(recorded_at) AS at FROM logistics.work_position WHERE trip_id = $1', [id])).rows[0].at;
  return { kind: 'group_buy_trip', id, ref_no: t.trip_no, status: t.status, next: t.status === 'planned' ? [{ status: 'loading' }, { status: 'in_transit' }] : t.status === 'loading' ? [{ status: 'in_transit' }] : [], cargo: t.product_description, carrier_name: t.org_name, plate: t.vehicle_snapshot.license_plate, plan_start_at: t.plan_start_at, plan_end_at: t.plan_end_at,
    origin: { name: t.seller_name, address: t.pickup_note }, stops: stops.map((s) => { const r = s.r || {}; return { seq: s.seq, stop_id: s.stop_id, status: s.status, name: r.name || s.org_name, address: r.address || null, province: r.province || null, lat: r.lat ?? null, lng: r.lng ?? null, contact_name: r.contact_name || null, contact_phone: r.contact_phone || null, quantity: Number(s.quantity), quantity_unit: s.quantity_unit, note_no: s.delivery_note_no, planned_arrival_at: s.planned_arrival_at, received_by: s.received_by, next: t.status !== 'in_transit' ? [] : s.status === 'pending' ? ['arrived', 'delivered', 'failed'] : s.status === 'arrived' ? ['delivered', 'failed'] : [] }; }),
    tracking: active, last_located_at: pos, events: [] };
}
const VIEW = { transport_job: jobView, procurement_trip: tripView, group_buy_trip: shipmentView };
async function works(c, who) {
  const ids = who.only ? [who.only] : (await c.query(
    `SELECT source_kind AS kind, source_id AS id FROM logistics.v_transport_work WHERE carrier_org_id = $1 AND driver_id = $2 AND source_kind <> 'coop_shipment'
        AND (std_status IN ('assigned', 'loading', 'in_transit') OR (std_status IN ('delivered', 'completed') AND arrived_at > now() - interval '24 hours')) AND (plan_start_at IS NULL OR plan_start_at < now() + interval '14 days')
      ORDER BY (std_status IN ('delivered', 'completed')), (std_status <> 'in_transit'), plan_start_at NULLS LAST LIMIT 30`, [who.org, who.driver_id],
  )).rows;
  const out = [];
  for (const w of ids) {
    const v = await VIEW[w.kind](c, w.id); // eslint-disable-line no-await-in-loop
    v.proofs = (await WP.proofs(c, w.kind, w.id, { role: 'prior_carrier', org: who.org })).map((p) => ({ stage: p.stage, stop_id: p.stop_id, person_name: p.person_name, recorded_at: p.recorded_at, count: p.files.length })); // eslint-disable-line no-await-in-loop
    const b = w.kind === 'transport_job' ? (await c.query(`SELECT backup_no FROM logistics.backup_request WHERE job_id = $1 AND status IN ('pending', 'offering')`, [w.id])).rows[0] : null; // eslint-disable-line no-await-in-loop
    v.backup_open = b ? b.backup_no : null;
    out.push(v);
  }
  return out;
}

// ---------------------------------------------------------------- รายการจากมือถือ
/** งานที่คนขับมีสิทธิ์ส่ง: กำลังรับผิดชอบ · หรือเคยรับผิดชอบ ณ เวลาที่บันทึก (ส่งหลักฐานย้อนหลังหลังเปลี่ยนรถ) */
async function access(c, who, kind, id, at) {
  if (who.only) { if (who.only.kind !== kind || who.only.id !== id) fail(404, 'work_not_assigned'); }
  const w = await BK.work(c, kind, id);
  const drv = (await c.query('SELECT driver_id FROM logistics.v_transport_work WHERE source_kind = $1 AND source_id = $2', [kind, id])).rows[0].driver_id;
  if (w.carrier_org_id === who.org && (who.only || drv === who.driver_id)) return { w, current: true };
  const l = who.driver_id && (await c.query(`SELECT carrier_org_id, license_plate, driver_name FROM logistics.work_leg WHERE work_kind = $1 AND work_id = $2 AND driver_id = $3 AND started_at <= $4::timestamptz + interval '5 minutes' AND (ended_at IS NULL OR ended_at >= $4::timestamptz) ORDER BY seq DESC LIMIT 1`, [kind, id, who.driver_id, at])).rows[0];
  if (!l) fail(404, 'work_not_assigned');
  return { w: { ...w, carrier_org_id: l.carrier_org_id, plate: l.license_plate, driver_name: l.driver_name }, current: false };
}
async function applyStatus(c, who, kind, id, d, at, actor, source) {
  if (kind === 'transport_job') {
    const j = await loadJob(c, id, true);
    if (d.stop_id) { const r = await TJ.stopStatus(c, j, d.stop_id, d, actor, at); return { status: r.status, stop_status: r.stop_status, stops_left: r.stops_left, already: r.already }; }
    if (RANK[j.status] >= RANK[str(d.status)]) return { status: j.status, already: true };
    return TJ.applyStatus(c, j, d, actor, at);
  }
  if (kind === 'procurement_trip') {
    const x = await TT.loadTrip(c, id, { lock: true });
    if (d.status === x.status || (x.status === 'arrived' && d.status === 'in_transit')) return { status: x.status, already: true };
    if (d.status === 'in_transit') {
      if (x.status !== 'assigned') fail(409, 'invalid_transition', { from: x.status });
      await TT.assertCanDepart(c, x);
      await c.query(`UPDATE procurement.transport_trip SET status = 'in_transit', departed_at = $2, updated_at = now() WHERE trip_id = $1`, [id, at]);
    } else if (d.status === 'arrived') {
      if (x.status !== 'in_transit') fail(409, 'invalid_transition', { from: x.status });
      await TT.markArrived(c, id, new Date(Math.max(at.getTime(), new Date(x.departed_at).getTime())), 'driver');
    } else fail(400, 'invalid_status');
    return { status: d.status };
  }
  if (d.stop_id) {
    const s = (await c.query('SELECT status FROM procurement.shipment_stop WHERE stop_id = $1 AND trip_id = $2', [UUID_RE.test(str(d.stop_id)) ? d.stop_id : null, id])).rows[0] || fail(404, 'stop_not_found');
    if (s.status === d.status || (s.status === 'delivered' && d.status === 'arrived')) return { status: s.status, already: true };
    if (!['arrived', 'delivered', 'failed'].includes(d.status)) fail(400, 'invalid_status');
    const r = await GB.stopStatus(c, who.org, d.stop_id, d);
    if (d.status === 'failed') await BK.report(c, await BK.work(c, kind, id), { code: 'delivery_failed', detail: d.note, source, actor, at });
    return r;
  }
  if (!['loading', 'in_transit'].includes(d.status)) fail(400, 'invalid_status');   // คนขับยกเลิกเที่ยวไม่ได้
  const t = (await c.query('SELECT status FROM procurement.shipment_trip WHERE trip_id = $1 FOR UPDATE', [id])).rows[0];
  if (t.status === d.status || (['in_transit', 'completed'].includes(t.status) && d.status !== 'completed')) return { status: t.status, already: true };
  return GB.tripStatus(c, who.org, id, d);
}
async function positions(c, kind, id, d, at) {
  const list = (Array.isArray(d.points) ? d.points : [d]).slice(0, 200).map((p) => ({ ...p, at: new Date(p.recorded_at || at) })).filter((p) => !Number.isNaN(p.at.getTime()) && p.at.getTime() > Date.now() - BACK_MS && p.at.getTime() < Date.now() + 5 * 60e3).sort((a, b) => a.at - b.at);
  if (kind === 'procurement_trip') return TT.insertPositions(c, await TT.loadTrip(c, id, { lock: true }), list.map((p) => ({ lat: p.lat, lng: p.lng, accuracy_m: p.accuracy_m, speed_kmh: p.speed_kmh, recorded_at: p.at.toISOString() })), { source: 'driver_link' });
  let stored = 0; let eta = null;
  if (kind === 'transport_job') {
    for (const p of list) {
      const j = await loadJob(c, id, true); // eslint-disable-line no-await-in-loop
      if (!TJ.ACTIVE_DRIVER.includes(j.status)) return { stored, stopped: true };
      const r = await TJ.savePosition(c, j, p, p.at); // eslint-disable-line no-await-in-loop
      if (r.stored) { stored += 1; if (r.eta_min !== null) eta = r.eta_min; }
    }
    return { stored, eta_min: eta };
  }
  const t = (await c.query('SELECT status FROM procurement.shipment_trip WHERE trip_id = $1', [id])).rows[0];
  if (!['planned', 'loading', 'in_transit'].includes(t.status)) return { stored, stopped: true };
  for (const p of list) {
    const q = WP.readPoint(p); if (q.lat === null || q.acc > 500) continue; // eslint-disable-line no-continue
    // eslint-disable-next-line no-await-in-loop
    stored += (await c.query('INSERT INTO logistics.work_position (trip_id, recorded_at, lat, lng, accuracy_m, speed_kmh) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING', [id, p.at, q.lat, q.lng, q.acc, p.speed_kmh >= 0 && p.speed_kmh < 300 && p.speed_kmh !== null ? p.speed_kmh : null])).rowCount;
  }
  return { stored };
}
async function handle(c, who, e) {
  const kind = str(e.work_kind); const id = str(e.work_id); const d = e.data && typeof e.data === 'object' ? e.data : {};
  if (!UUID_RE.test(str(e.event_id))) fail(400, 'invalid_event_id');
  if (!WP.KINDS.includes(kind) || !UUID_RE.test(id)) fail(404, 'work_not_assigned');
  if (!['status', 'proof', 'incident', 'position', 'drop'].includes(e.kind)) fail(400, 'invalid_event_kind');
  const t = new Date(e.recorded_at || Date.now());
  if (Number.isNaN(t.getTime()) || t.getTime() < Date.now() - BACK_MS) fail(409, 'event_too_old');
  const at = new Date(Math.min(t.getTime(), Date.now()));
  // รายการเดียวกันส่งพร้อมกันสองครั้ง: รอรายการแรกจบแล้วคืนผลเดิม
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 5))', [str(e.event_id)]);
  const old = (await c.query('SELECT result, work_id FROM logistics.driver_event WHERE event_id = $1', [e.event_id])).rows[0];
  if (old) { if (old.work_id !== id) fail(409, 'event_id_reused'); return { ...old.result, duplicate: true }; }
  const { w, current } = await access(c, who, kind, id, at);
  const actor = who.actor || (who.driver_id ? `driver:${who.driver_id}` : 'driver_link'); const source = who.actor ? 'carrier' : 'driver';
  let r;
  if (e.kind === 'position') { r = current ? await positions(c, kind, id, d, at) : { stored: 0, stopped: true }; const p = Array.isArray(d.points) ? d.points[d.points.length - 1] : d; if (r.stored && kind === 'transport_job' && who.driver_id && p && Date.now() - at.getTime() < 10 * 60e3) await tripEta(c, who.driver_id, p); }
  else if (e.kind === 'status') { if (!current) fail(409, 'work_handed_over'); r = await applyStatus(c, who, kind, id, d, at, actor, source); } else if (e.kind === 'drop') {
    if (!current) fail(409, 'work_handed_over'); if (kind !== 'transport_job') fail(409, 'not_a_drop_job');
    const x = await RG.drop(c, await loadJob(c, id, true), d, { actor, at, eventId: e.event_id }); r = { transfer_no: x.transfer_no, transfer_status: x.status };
    await c.query(`INSERT INTO procurement.transport_job_event (job_id, status, note, actor, created_at) VALUES ($1, 'custody_requested', $2, $3, $4)`, [id, x.transfer_no, actor, at]);
  } else if (e.kind === 'proof') {
    if (kind === 'group_buy_trip' && d.stage === 'delivery' && !(await c.query('SELECT 1 FROM procurement.shipment_stop WHERE stop_id = $1 AND trip_id = $2', [UUID_RE.test(str(d.stop_id)) ? d.stop_id : null, id])).rowCount) fail(404, 'stop_not_found');
    if (kind === 'transport_job' && d.stop_id && !(await c.query('SELECT 1 FROM logistics.work_stop WHERE stop_id = $1 AND job_id = $2', [UUID_RE.test(str(d.stop_id)) ? d.stop_id : null, id])).rowCount) fail(404, 'stop_not_found');
    r = await WP.saveProof(c, { kind, id, stop_id: d.stop_id, carrier_org_id: w.carrier_org_id, license_plate: w.plate, driver_name: w.driver_name }, d, { eventId: e.event_id, at, actor });
    if (r.problem) await BK.report(c, w, { code: 'quantity_mismatch', detail: [['qty_damaged', 'เสียหาย'], ['qty_rejected', 'ปฏิเสธรับ'], ['qty_missing', 'ขาด']].filter(([k]) => Number(d[k]) > 0).map(([k, l]) => `${l} ${Number(d[k])}`).join(' · ') + (str(d.note) ? ` — ${str(d.note)}` : ''), source, actor, at });
  } else {
    const point = WP.readPoint(d);
    const i = await BK.report(c, w, { code: d.code, detail: d.detail, source, actor, at, point, files: WP.readFiles(d.files) });
    r = { incident_id: i.incident_id, incident_no: i.incident_no };
  }
  if (e.kind !== 'position' || r.stored) await c.query('INSERT INTO logistics.driver_event (event_id, work_kind, work_id, kind, recorded_at, ok, result, actor) VALUES ($1, $2, $3, $4, $5, true, $6, $7)', [e.event_id, kind, id, e.kind, at, JSON.stringify(r), actor]);
  return r;
}

router.use(async (req, res, next) => {
  try { req.who = await resolve(req.get('x-driver-token') || ''); next(); } catch (e) { if (e.body) res.status(e.status).json(e.body); else next(e); }
});
const db = (req, fn) => withSessionContext('organization', req.who.org, fn);
router.get('/', wrap((req) => db(req, async (c) => {
  const d = req.who.driver_id ? (await c.query('SELECT d.full_name, o.org_name FROM logistics.carrier_driver d JOIN identity.organization o ON o.org_id = d.org_id WHERE d.driver_id = $1', [req.who.driver_id])).rows[0] : null;
  const s = (await c.query('SELECT require_delivery_proof AS r FROM logistics.transport_settings')).rows[0];
  const presence = req.who.driver_id ? await OD.presenceView(c, req.who.org, req.who.driver_id) : null;
  return { now: new Date(), driver: d, presence, local: presence ? await LD.driverView(c, req.who.org, req.who.driver_id) : null, works: await works(c, req.who), require_delivery_proof: s.r, incident_codes: Object.fromEntries(['breakdown', 'accident', 'driver_unavailable', 'late', 'over_capacity', 'cargo_not_allowed', 'temperature', 'seal', 'quantity_mismatch', 'other'].map((k) => [k, BK.CODE_TH[k]])) };
})));
// เปิด/ปิดรับงานในพื้นที่ (UT1) — เฉพาะลิงก์คนขับประจำตัว ลิงก์รายงานรายงานเดียวใช้ไม่ได้
const onlyDriver = (req) => (req.who.driver_id ? req.who.driver_id : fail(403, 'driver_link_required'));
router.put('/presence', wrap((req) => { const d = onlyDriver(req); return db(req, (c) => txn(c, async () => { const r = await OD.setPresence(c, req.who.org, d, req.body || {}); return { ...r, presence: await OD.presenceView(c, req.who.org, d) }; })); }));
router.post('/presence/ping', wrap((req) => { const d = onlyDriver(req); return db(req, (c) => txn(c, async () => {
  const r = await OD.ping(c, d, req.body || {});
  // กำลังทำงานในพื้นที่: ลูกค้าเห็นตำแหน่งเดียวกันโดยคนขับไม่ต้องกดแชร์อีกครั้ง
  if (r.online) for (const { job_id: id } of (await c.query(`SELECT job_id FROM procurement.transport_job WHERE driver_id = $1 AND source_type = 'local' AND status = ANY($2::text[]) AND (plan_start_at IS NULL OR plan_start_at < now() + interval '1 hour') LIMIT 3`, [d, TJ.ACTIVE_DRIVER])).rows) await TJ.savePosition(c, await loadJob(c, id, true), req.body || {}, new Date()); // eslint-disable-line no-await-in-loop
  if (r.online) await tripEta(c, d, req.body);
  return r;
})); }));
// เรียกรถในพื้นที่ (UT2): รับ/ไม่รับข้อเสนอ รับงานจองล่วงหน้า ขอค่าใช้จ่ายเพิ่ม
const deps = (c, actor) => ({ award: CA.awardTo(c, actor), assign: CA.assignTo(c, actor) });
const tripEta = async (c, d, p) => { if (await LD.routeReady(c)) await LR.updateEta(c, await OD.setting(c), d, { lat: Number(p.lat), lng: Number(p.lng) }); };
const offer = (fn) => wrap((req) => { const d = onlyDriver(req); if (!UUID_RE.test(str(req.params.id))) fail(404, 'offer_not_found'); const actor = `driver:${d}`; return db(req, async (c) => {
  if (!(await LD.ready(c))) fail(404, 'offer_not_found'); const o = (await c.query(`SELECT job_id, status, driver_id FROM logistics.dispatch_offer WHERE offer_id = $1 AND org_id = $2 AND tier = 'nearby'`, [req.params.id, req.who.org])).rows[0]; if (!o || o.driver_id !== d) fail(404, 'offer_not_found');
  try { return await FB.again(() => txn(c, () => fn(c, req, { o, d, actor }))); } catch (e) { if (e && e.body && e.body.error === 'offer_expired') await DP.advance(c, o.job_id); throw e; }
}); });
router.post('/local/offers/:id/accept', offer(async (c, req, { o, d, actor }) => { if (o.status === 'accepted') return { ok: true, job_id: o.job_id, already: true }; const r = await DP.accept(c, { offerId: req.params.id, me: req.who.org, driverId: d, actor, ...deps(c, actor) }); return { ok: true, job_id: r.job_id, job_no: r.job_no }; }));
router.post('/local/offers/:id/decline', offer((c, req, { actor }) => DP.decline(c, { offerId: req.params.id, me: req.who.org, reason: str(req.body && req.body.reason).slice(0, 300), actor })));
router.post('/local/jobs/:id/take', wrap((req) => { const d = onlyDriver(req); if (!UUID_RE.test(str(req.params.id))) fail(404, 'job_not_found'); const actor = `driver:${d}`; return db(req, async (c) => { if (!(await LD.ready(c))) fail(404, 'job_not_found'); const r = await FB.again(() => txn(c, () => LD.take(c, { jobId: req.params.id, org: req.who.org, driverId: d, actor, deps: deps(c, actor) }))); return { ok: true, job_id: r.job_id, job_no: r.job_no }; }); }));
// รับงานตามเส้นทาง (UT3): บอกปลายทางและระยะที่ยอมอ้อม
router.put('/local/route', wrap((req) => { const d = onlyDriver(req); return db(req, async (c) => { if (!(await LD.routeReady(c))) fail(409, 'route_closed'); return txn(c, async () => LR.save(c, await OD.setting(c), req.who.org, d, req.body || {})); }); }));
router.delete('/local/route', wrap((req) => { const d = onlyDriver(req); return db(req, async (c) => { if (await LD.routeReady(c)) await LR.end(c, d); return { ok: true }; }); }));
router.post('/local/jobs/:id/extra', wrap((req) => { const d = onlyDriver(req); return db(req, (c) => txn(c, async () => {
  const j = UUID_RE.test(str(req.params.id)) && (await c.query(`SELECT job_id, quote FROM procurement.transport_job WHERE job_id = $1 AND driver_id = $2 AND carrier_org_id = $3 AND source_type = 'local'`, [req.params.id, d, req.who.org])).rows[0]; if (!j) fail(404, 'work_not_assigned');
  const b = req.body || {}; const wait = b.code === 'waiting'; if (!['waiting', 'toll', 'other'].includes(b.code)) fail(400, 'invalid_input', { field: 'code' }); if (wait && !(j.quote.wait_per_15 > 0)) fail(409, 'no_wait_fee');
  // ค่ารอคิดตามอัตราในใบเสนอราคาเท่านั้น: เกินเวลารอฟรีแล้วนับทุก 15 นาที
  const qty = wait ? Math.ceil((Number(b.minutes) - j.quote.wait_free_min) / 15) : 1; if (wait && !(qty > 0 && qty < 1000)) fail(409, 'within_free_wait', { free_min: j.quote.wait_free_min });
  return FN.proposeExtra(c, j.job_id, { type: 'organization', id: req.who.org, actor: `driver:${d}` }, { code: b.code, qty, rate: wait ? j.quote.wait_per_15 : b.amount, detail: [wait ? `รอ ${Number(b.minutes)} นาที` : '', str(b.detail)].filter(Boolean).join(' · '), files: b.files });
})); }));
router.post('/events', wrap((req) => db(req, async (c) => {
  const list = req.body && req.body.events;
  if (!Array.isArray(list) || !list.length || list.length > 50) fail(400, 'invalid_events');
  const results = [];
  for (const e of list) {
    // eslint-disable-next-line no-await-in-loop
    try { results.push({ event_id: e && e.event_id, ok: true, ...(await txn(c, () => handle(c, req.who, e || {}))) }); } catch (err) {
      if (!err.body) throw err;   // ระบบขัดข้อง: มือถือเก็บรายการไว้ส่งใหม่
      if (['equipment_mismatch', 'seal_mismatch'].includes(err.body.error)) await txn(c, () => RG.reportMismatch(c, e.work_id, err, { actor: req.who.driver_id ? `driver:${req.who.driver_id}` : 'driver_link', at: new Date(Math.min(new Date(e.recorded_at || Date.now()).getTime(), Date.now())) })); // eslint-disable-line no-await-in-loop
      await LD.pinMiss(c, e.work_id, err, e.data && e.data.stop_id);
      if (err.body.error === 'seal_mismatch') delete err.body.expected;   // คนขับต้องอ่านซีลจากของจริง
      results.push({ event_id: e && e.event_id, ok: false, status_code: err.status, ...err.body });
    }
  }
  return { results };
})));

module.exports = router;
module.exports.newToken = newToken;
module.exports.hash = hash;
// ช่วง 10: คู่ค้าส่งรายการผ่าน API ด้วยกติกาเดียวกับมือถือคนขับ · who = { org, only: { kind, id }, actor: 'api:<key>' }
module.exports.partnerApi = { handle, access, positions, VIEW, BACK_MS };
