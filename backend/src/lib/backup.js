/**
 * เหตุขัดข้องและรถสำรอง (ระบบขนส่งรวม ช่วง 5 — db/grant_logistics_backup_lg5.sql)
 *   report()    เปิดเหตุ + แจ้งผู้เรียกรถ ผู้ขนส่ง ผู้ดูแลคิว/เส้นทาง
 *   request()   ขอรถสำรองของงานเรียกรถ · ก่อนรับสินค้าและราคาไม่เพิ่ม = หารถทันที · ราคาเพิ่มหรือของอยู่บนรถแล้ว = รอผู้เรียกรถอนุมัติ
 *   approve/close  อนุมัติแผน+ราคา · ปฏิเสธ/ยกเลิก
 *   handover()  รถใหม่ยืนยันแล้ว (lib/dispatch.js เรียกในธุรกรรมเดียวกับการได้งาน): จบช่วงรถเดิม เก็บประวัติ เริ่มช่วงใหม่
 * รถเดิมรับผิดชอบงานจนกว่ารถใหม่ยืนยัน · รถเดิมมารับ/ส่งเองได้ = คำขอปิดเอง · ไม่คิดค่าปรับอัตโนมัติ (lib/compensation.js)
 */
const DP = require('./dispatch');
const FP = require('./freightPricing');
const RD = require('./roadDistance');
const WP = require('./workProof');
const NT = require('./workNotify');
const MS = require('./multiStop');
const { httpErr } = require('./fleetBooking');

const CODE_TH = { cargo_damaged: 'สินค้าเสียหาย (มีเคลม)', no_show: 'รถไม่มารับสินค้า', carrier_cancelled: 'ผู้ขนส่งแจ้งไม่ไปรับ', driver_unavailable: 'คนขับไม่พร้อม', breakdown: 'รถเสีย', late: 'รถมาช้ากว่ากำหนด', over_capacity: 'ความจุไม่พอ', cargo_not_allowed: 'รถบรรทุกสินค้านี้ไม่ได้',
  accident: 'อุบัติเหตุ', temperature: 'อุณหภูมิผิดช่วง', seal: 'ซีลขาด/ไม่ตรง', quantity_mismatch: 'จำนวนไม่ตรง/สินค้าเสียหาย', delivery_failed: 'ส่งสินค้าไม่ได้', equipment_mismatch: 'เลขหัวลาก/หาง/ตู้ไม่ตรงใบงาน', custody_refused: 'ลานไม่รับฝาก', other: 'อื่น ๆ' };
const ACTIVE = ['assigned', 'picked_up', 'in_transit'];
const r2 = (x) => Math.round(x * 100) / 100;
const str = (v) => String(v ?? '').trim();
const th = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const REQ_PATH = '/transport-request.html'; const CAR_PATH = '/logistics/dashboard.html?page=transport-jobs';
const requesterOf = (j) => ({ org: j.requester_org_id, farmer: j.requester_farmer_id });
const lockJob = async (c, id) => (await c.query('SELECT * FROM procurement.transport_job WHERE job_id = $1 FOR UPDATE', [id])).rows[0] || (() => { throw httpErr(404, 'job_not_found'); })();
const event = (c, id, status, actor, note) => c.query('INSERT INTO procurement.transport_job_event (job_id, status, note, actor) VALUES ($1, $2, $3, $4)', [id, status, note ? String(note).slice(0, 300) : null, actor]);
/** ผู้ดูแลคิว/เส้นทางที่รถคันนี้ได้งานผ่าน */
const overseers = async (c, jobId, org) => (await c.query(
  `SELECT DISTINCT COALESCE(r.owner_org_id, q.owner_org_id) AS org FROM logistics.dispatch_offer o LEFT JOIN logistics.route_truck t ON t.route_truck_id = o.route_truck_id LEFT JOIN logistics.transport_route r ON r.route_id = t.route_id
     LEFT JOIN logistics.truck_queue_member m ON m.member_id = o.queue_member_id LEFT JOIN logistics.truck_queue q ON q.queue_id = m.queue_id WHERE o.job_id = $1 AND o.status = 'accepted' AND o.org_id = $2`, [jobId, org],
)).rows.map((x) => x.org).filter((x) => x && x !== org);

/** งานทั้ง 3 ระบบ → ข้อมูลที่เหตุขัดข้องต้องใช้ */
async function work(c, kind, id) {
  const w = (await c.query(`SELECT source_kind AS kind, source_id AS id, ref_no, carrier_org_id, shipper_org_id, plate, driver_name, std_status, raw_status, cargo, plan_start_at FROM logistics.v_transport_work WHERE source_kind = $1 AND source_id = $2`, [kind, id])).rows[0];
  if (!w) throw httpErr(404, 'work_not_found');
  if (kind === 'transport_job') w.requester_farmer_id = (await c.query('SELECT requester_farmer_id FROM procurement.transport_job WHERE job_id = $1', [id])).rows[0].requester_farmer_id;
  return w;
}
async function report(c, w, { code, detail, source, actor, at = new Date(), point = {}, files = [], quiet = false }) {
  if (!Object.hasOwn(CODE_TH, str(code))) throw httpErr(400, 'invalid_incident_code', { valid: Object.keys(CODE_TH) });
  const text = WP.text(detail, 1000);
  if (code === 'other' && (!text || text.length < 3)) throw httpErr(400, 'detail_required');
  if (['open', 'awarded', 'cancelled'].includes(w.std_status) && !(w.std_status === 'awarded' && w.carrier_org_id)) throw httpErr(409, 'work_not_active');
  if (['completed'].includes(w.std_status) && !['quantity_mismatch', 'cargo_damaged'].includes(code)) throw httpErr(409, 'work_not_active');
  const after = ['loading', 'in_transit', 'delivered', 'completed'].includes(w.std_status);
  const i = (await c.query(
    `INSERT INTO logistics.work_incident (work_kind, work_id, code, detail, source, after_pickup, carrier_org_id, license_plate, lat, lng, occurred_at, reported_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
    [w.kind, w.id, code, text, source, after, w.carrier_org_id, w.plate, point.lat ?? null, point.lng ?? null, at, actor],
  )).rows[0];
  await WP.saveFiles(c, 'incident', i.incident_id, files, actor);
  const what = `${CODE_TH[code]}${text ? ` — ${text}` : ''}`;
  if (w.kind === 'transport_job') await event(c, w.id, 'incident', actor, what);
  if (!quiet) {
    const title = `⚠️ ${w.ref_no}: ${CODE_TH[code]}`; const body = `${w.cargo || ''} · รถ ${w.plate || '-'}${text ? `\n${text}` : ''}`;
    if (source !== 'requester') await NT.add(c, { org: w.shipper_org_id, farmer: w.requester_farmer_id }, w, title, body, w.kind === 'transport_job' ? REQ_PATH : null);
    if (!['driver', 'carrier'].includes(source) || source === 'driver') await NT.add(c, { org: w.carrier_org_id }, w, title, body, CAR_PATH);
    if (w.kind === 'transport_job') for (const o of await overseers(c, w.id, w.carrier_org_id)) await NT.add(c, { org: o }, w, title, body); // eslint-disable-line no-await-in-loop
  }
  return i;
}
async function resolve(c, id, { resolution, actor }) {
  const text = str(resolution); if (text.length < 3) throw httpErr(400, 'resolution_required');
  if ((await c.query(`SELECT 1 FROM logistics.cargo_claim WHERE incident_id = $1 AND status IN ('open', 'disputed')`, [id])).rowCount) throw httpErr(409, 'claim_open');   // ช่วง 9: ปิดเหตุได้เมื่อเคลมมีผู้อนุมัติ
  const r = await c.query(`UPDATE logistics.work_incident SET status = 'resolved', resolution = $2, resolved_by = $3, resolved_at = now() WHERE incident_id = $1 AND status = 'open'`, [id, text.slice(0, 1000), actor]);
  if (!r.rowCount) throw httpErr(409, 'incident_closed');
  return { ok: true };
}

// ---------------------------------------------------------------- คำขอรถสำรอง
function readHandover(h) {
  const x = h || {}; const p = RD.cleanPoint(x);
  const address = str(x.address); const province = str(x.province); const name = str(x.contact_name); const phone = str(x.contact_phone).replace(/[\s-]/g, '');
  if (!p) throw httpErr(400, 'handover_point_required');
  if (address.length < 2 || address.length > 500 || province.length < 2 || province.length > 100) throw httpErr(400, 'handover_address_required');
  if (name.length < 2 || name.length > 120 || !/^\+?[0-9]{9,12}$/.test(phone)) throw httpErr(400, 'handover_contact_required');
  return { address, province, lat: p.lat, lng: p.lng, contact_name: name, contact_phone: phone };
}
/** ราคาตั้งต้นของรถสำรอง: ก่อนรับสินค้า = ราคาเดิม · หลังรับแล้ว = ราคาระบบจากจุดนัดถึงปลายทาง และรถเดิมได้ส่วนที่เหลือ (แก้ได้ ผู้เรียกรถอนุมัติ) */
async function suggest(c, j, h) {
  const agreed = Number(j.agreed_price);
  if (!h) return { backup_price: agreed, prior_amount: 0 };
  const multi = await MS.remaining(c, j.job_id, h);   // หลายจุด: ผ่านเฉพาะจุดที่ยังไม่ส่ง
  const road = multi || await RD.route(c, h, { lat: Number(j.dest_lat), lng: Number(j.dest_lng) });
  let price = agreed;
  try { price = (await FP.quote(c, { vehicle_class: j.vehicle_class, distance_km: road.distance_km, surcharges: [], tons: multi ? multi.tons : Number(j.weight_tons), job_type: 'direct' })).freight_price; } catch (e) { if (!e.body) throw e; }
  return { backup_price: r2(price), prior_amount: r2(Math.max(0, agreed - price)), distance_km: road.distance_km, duration_min: road.duration_min };
}
const amount = (v, d, f, min) => { if (v === undefined || v === null || v === '') return d; const x = r2(Number(v)); if (!(x >= min && x <= 1e7)) throw httpErr(400, `invalid_${f}`); return x; };
async function request(c, j, { incident, role, actor, body = {} }) {
  if (!ACTIVE.includes(j.status)) throw httpErr(409, 'job_not_active', { status: j.status });
  if ((await c.query(`SELECT 1 FROM logistics.backup_request WHERE job_id = $1 AND status IN ('pending', 'offering')`, [j.job_id])).rowCount) throw httpErr(409, 'backup_exists');
  const after = j.status !== 'assigned';
  const h = after ? readHandover(body.handover) : null;
  const s = await suggest(c, j, h); if (h) Object.assign(h, { distance_km: s.distance_km, duration_min: s.duration_min });
  const price = amount(body.backup_price, s.backup_price, 'backup_price', 1); const prior = after ? amount(body.prior_amount, s.prior_amount, 'prior_amount', 0) : 0;
  const plan0 = j.plan_start_at || (await DP.planOf(c, { ...j, pickup_day: new Date(j.pickup_date.getTime() - j.pickup_date.getTimezoneOffset() * 60e3).toISOString().slice(0, 10) })).start;
  const at = body.pickup_at ? new Date(body.pickup_at) : new Date(Math.max(new Date(plan0).getTime(), Date.now() + (j.source_type === 'local' ? 10 : 60) * 60e3));
  if (Number.isNaN(at.getTime()) || at.getTime() < Date.now() + 5 * 60e3 || at.getTime() > Date.now() + 60 * 864e5) throw httpErr(400, 'invalid_pickup_at');
  const v = (await c.query('SELECT license_plate FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [j.carrier_vehicle_id])).rows[0];
  const extra = r2(price + prior - Number(j.agreed_price)); const auto = role !== 'requester' && !after && extra <= 0;
  const b = (await c.query(
    `INSERT INTO logistics.backup_request (job_id, incident_id, status, after_pickup, original_price, backup_price, prior_amount, pickup_at, handover, prior_org_id, prior_vehicle_id, prior_plate, requested_by, requested_role, approved_by, approved_role, approved_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, CASE WHEN $16::text IS NULL THEN NULL ELSE now() END) RETURNING *`,
    [j.job_id, incident.incident_id, auto || role === 'requester' ? 'offering' : 'pending', after, j.agreed_price, price, prior, at, h ? JSON.stringify(h) : null, j.carrier_org_id, j.carrier_vehicle_id, v ? v.license_plate : null, actor, role,
      role === 'requester' ? actor : auto ? 'system' : null, role === 'requester' ? 'requester' : auto ? 'not_needed' : null],
  )).rows[0];
  await event(c, j.job_id, 'backup_requested', actor, `${b.backup_no} · ${CODE_TH[incident.code]}${extra > 0 ? ` · ค่าใช้จ่ายเพิ่ม ${extra.toLocaleString('th-TH')} บาท` : ''}`);
  const w = { kind: 'transport_job', id: j.job_id };
  if (b.status === 'pending') await NT.add(c, requesterOf(j), w, `🚚 ${j.job_no}: รออนุมัติรถสำรอง`, `${CODE_TH[incident.code]} · ค่ารถสำรอง ${price.toLocaleString('th-TH')} บาท · ค่าช่วงที่รถเดิมวิ่งแล้ว ${prior.toLocaleString('th-TH')} บาท (เดิม ${Number(j.agreed_price).toLocaleString('th-TH')} บาท)`, REQ_PATH);
  else { if (role === 'requester') await NT.add(c, { org: j.carrier_org_id }, w, `${j.job_no}: ผู้เรียกรถขอรถสำรอง`, `${CODE_TH[incident.code]} — ท่านยังรับผิดชอบงานจนกว่ารถใหม่ยืนยัน ถ้าไปรับสินค้าได้ กด "รับสินค้าแล้ว" คำขอจะปิดเอง`, CAR_PATH); await DP.start(c, j.job_id, { actor }); }
  return { ...b, extra };
}
const lockBackup = async (c, id) => {
  const at = (await c.query('SELECT job_id FROM logistics.backup_request WHERE backup_id = $1', [id])).rows[0]; if (!at) throw httpErr(404, 'backup_not_found');
  const j = await lockJob(c, at.job_id);
  return { j, b: (await c.query('SELECT * FROM logistics.backup_request WHERE backup_id = $1 FOR UPDATE', [id])).rows[0] };
};
/** role = requester (เจ้าของงาน) หรือ platform (ทีมงานอนุมัติแทน ต้องมีเหตุผล — บันทึกในประวัติ) */
async function approve(c, { j, b }, { role, actor, body = {} }) {
  if (b.status !== 'pending') throw httpErr(409, 'backup_not_pending', { status: b.status });
  if (role === 'platform' && str(body.reason).length < 3) throw httpErr(400, 'reason_required');
  const price = amount(body.backup_price, Number(b.backup_price), 'backup_price', 1); const prior = b.after_pickup ? amount(body.prior_amount, Number(b.prior_amount), 'prior_amount', 0) : 0;
  await c.query(`UPDATE logistics.backup_request SET status = 'offering', backup_price = $2, prior_amount = $3, pickup_at = GREATEST(pickup_at, now() + interval '30 minutes'), approved_by = $4, approved_role = $5, approved_at = now(), updated_at = now() WHERE backup_id = $1`, [b.backup_id, price, prior, actor, role]);
  await event(c, j.job_id, 'backup_approved', actor, `${b.backup_no}${role === 'platform' ? ` · ทีมงานอนุมัติแทน: ${str(body.reason)}` : ''}`);
  await DP.start(c, j.job_id, { actor });
  return { ok: true, status: 'offering' };
}
async function close(c, { j, b }, { status, actor, reason }) {
  if (!['pending', 'offering'].includes(b.status)) throw httpErr(409, 'backup_closed', { status: b.status });
  await c.query('UPDATE logistics.backup_request SET status = $2, closed_by = $3, closed_reason = $4, updated_at = now() WHERE backup_id = $1', [b.backup_id, status, actor, str(reason).slice(0, 500) || null]);
  await c.query(`UPDATE logistics.dispatch_offer SET status = 'withdrawn', responded_at = now(), responded_by = $2 WHERE job_id = $1 AND status = 'offered'`, [j.job_id, actor]);
  await c.query(`UPDATE logistics.dispatch_run SET status = 'closed', closed_at = now(), closed_reason = 'backup_cancelled', updated_at = now() WHERE job_id = $1 AND status <> 'closed'`, [j.job_id]);
  await event(c, j.job_id, 'backup_cancelled', actor, `${b.backup_no}${str(reason) ? ` · ${str(reason)}` : ''}`);
  return { ok: true, status };
}
/** รถเดิมทำงานต่อได้ (กดรับสินค้า/ออกเดินทาง) → คำขอที่ค้างปิดเอง */
async function originalContinues(c, j, actor) {
  const b = (await c.query(`SELECT * FROM logistics.backup_request WHERE job_id = $1 AND status IN ('pending', 'offering') FOR UPDATE`, [j.job_id])).rows[0];
  if (b) await close(c, { j, b }, { status: 'cancelled', actor, reason: 'รถเดิมทำงานต่อได้' });
}

/** รถใหม่ยืนยันแล้ว: ปลดรถเดิม (ปฏิทินคืนเวลา ลิงก์คนขับเดิมใช้ไม่ได้) → ผู้เรียกให้งานและจัดรถใหม่ต่อ */
async function handover(c, { j, me, plate, actor }) {
  const b = j.backup; const w = { kind: 'transport_job', id: j.job_id };
  await c.query(`SELECT set_config('agrolink.backup_id', $1, true)`, [b.backup_id]);
  await c.query(
    `UPDATE procurement.transport_job SET carrier_vehicle_id = NULL, driver_id = NULL, vehicle_snapshot = NULL, driver_snapshot = NULL, driver_token = NULL, driver_opened_at = NULL, warnings = '[]', plan_start_at = NULL, plan_end_at = NULL,
            picked_up_at = NULL, departed_at = NULL, eta_at = NULL, last_lat = NULL, last_lng = NULL, last_accuracy_m = NULL, last_located_at = NULL, pickup_override = COALESCE($2::jsonb, pickup_override), updated_at = now() WHERE job_id = $1`, [j.job_id, b.handover ? JSON.stringify(b.handover) : null],
  );
  await c.query(`SELECT set_config('agrolink.backup_id', '', true)`);
  await c.query(`UPDATE logistics.work_leg SET price = $3 WHERE work_kind = 'transport_job' AND work_id = $1 AND backup_id = $2`, [j.job_id, b.backup_id, b.prior_amount]);
  await c.query(`UPDATE logistics.backup_request SET status = 'confirmed', confirmed_at = now(), new_org_id = $2, new_plate = $3, updated_at = now() WHERE backup_id = $1`, [b.backup_id, me, plate]);
  await c.query(`UPDATE logistics.dispatch_offer SET status = 'withdrawn', responded_at = now(), responded_by = 'system' WHERE job_id = $1 AND status = 'offered'`, [j.job_id]);
  await c.query(`UPDATE logistics.dispatch_run SET status = 'closed', closed_at = now(), closed_reason = 'assigned', updated_at = now() WHERE job_id = $1`, [j.job_id]);
  await c.query(`UPDATE logistics.work_incident SET status = 'resolved', resolution = $2, resolved_by = $3, resolved_at = now() WHERE incident_id = $1 AND status = 'open'`, [b.incident_id, `เปลี่ยนเป็นรถสำรอง ${plate} (${b.backup_no})`, actor]);
  await event(c, j.job_id, 'backup_confirmed', actor, `${b.prior_plate || 'รถเดิม'} → ${plate}`);
  if (Number(b.prior_amount) > 0) {
    await c.query(
      `INSERT INTO logistics.compensation_case (job_id, incident_id, backup_id, kind, payer_org_id, payer_farmer_id, payee_org_id, items, amount, reason, proposed_by, proposed_role, respond_by)
       VALUES ($1, $2, $3, 'prior_leg', $4, $5, $6, $7, $8, $9, $10, $11, now() + make_interval(hours => (SELECT response_hours FROM logistics.transport_settings)::int)) ON CONFLICT DO NOTHING`,
      [j.job_id, b.incident_id, b.backup_id, j.requester_org_id, j.requester_org_id ? null : j.requester_farmer_id, b.prior_org_id, JSON.stringify([{ code: 'prior_leg', amount: Number(b.prior_amount), note: `ค่าขนส่งช่วงที่ ${b.prior_plate || 'รถเดิม'} วิ่งก่อนส่งต่อ` }]), b.prior_amount,
        `ค่าขนส่งช่วงก่อนส่งต่อรถตาม ${b.backup_no}`, b.approved_by, b.approved_role === 'platform' ? 'platform' : 'payer'],
    );
  }
  const body = `${b.prior_plate || 'รถเดิม'} → ${plate} · รถใหม่ถึงจุดรับ ${th(b.pickup_at)}`;
  await NT.add(c, requesterOf(j), w, `✅ ${j.job_no}: ได้รถสำรองแล้ว`, body, REQ_PATH);
  await NT.add(c, { org: b.prior_org_id }, w, `${j.job_no}: ส่งต่อให้รถสำรองแล้ว`, `${body}\nท่านพ้นหน้าที่ของงานนี้แล้ว`, CAR_PATH);
  for (const o of await overseers(c, j.job_id, b.prior_org_id)) await NT.add(c, { org: o }, w, `${j.job_no}: เปลี่ยนเป็นรถสำรอง`, body); // eslint-disable-line no-await-in-loop
}

/** เลยเวลารับสินค้าแล้วยังไม่กดรับ → เปิดเหตุ "มาช้า" ครั้งเดียวต่อรถ (ไม่เปลี่ยนรถเอง — ผู้เรียกรถตัดสิน) */
async function lateScan(c) {
  const rows = (await c.query(
    `SELECT j.job_id FROM procurement.transport_job j, logistics.transport_settings s WHERE s.late_pickup_minutes > 0 AND j.status = 'assigned' AND j.plan_start_at IS NOT NULL
        AND j.plan_start_at + make_interval(mins => s.late_pickup_minutes) BETWEEN now() - interval '24 hours' AND now() AND NOT procurement.is_demo_org(j.requester_org_id)
        AND NOT EXISTS (SELECT 1 FROM logistics.work_incident i WHERE i.work_kind = 'transport_job' AND i.work_id = j.job_id AND i.created_at > j.assigned_at AND i.code IN ('late', 'no_show')) LIMIT 50`,
  )).rows;
  for (const { job_id: id } of rows) {
    // eslint-disable-next-line no-await-in-loop
    await c.query('BEGIN');
    try {
      const j = await lockJob(c, id); // eslint-disable-line no-await-in-loop
      if (j.status === 'assigned') await report(c, await work(c, 'transport_job', id), { code: 'late', detail: `กำหนดใช้รถ ${th(j.plan_start_at)} ยังไม่ได้แจ้งรับสินค้า`, source: 'system', actor: 'system' }); // eslint-disable-line no-await-in-loop
      await c.query('COMMIT'); // eslint-disable-line no-await-in-loop
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); console.error('[backup] late scan failed', id, e.message); } // eslint-disable-line no-await-in-loop
  }
  return rows.length;
}

// ---------------------------------------------------------------- แฟ้มงาน (ช่วงรับผิดชอบ เหตุ รถสำรอง หลักฐาน ค่าชดเชย)
async function dossier(c, kind, id, who) {
  const w = await work(c, kind, id); const own = who.role === 'prior_carrier' ? who.org : null; const n = (v) => (v === null ? null : Number(v)); const money = !['buyer'].includes(who.role);
  const legs = (await c.query(
    `SELECT l.*, o.org_name FROM logistics.work_leg l LEFT JOIN identity.organization o ON o.org_id = l.carrier_org_id WHERE l.work_kind = $1 AND l.work_id = $2 AND ($3::uuid IS NULL OR l.carrier_org_id = $3) ORDER BY l.seq`, [kind, id, own],
  )).rows.map((l) => ({ seq: l.seq, carrier_name: l.org_name, license_plate: l.license_plate, driver_name: l.driver_name, price: money && (who.role !== 'carrier' || l.carrier_org_id === who.org) ? n(l.price) : null, started_at: l.started_at, picked_up_at: l.picked_up_at, ended_at: l.ended_at, end_reason: l.end_reason }));
  const inc = who.role === 'buyer' ? [] : (await c.query('SELECT * FROM logistics.work_incident WHERE work_kind = $1 AND work_id = $2 AND ($3::uuid IS NULL OR carrier_org_id = $3) ORDER BY created_at', [kind, id, own])).rows;
  const f = await WP.filesOf(c, 'incident', inc.map((i) => i.incident_id));
  const incidents = inc.map((i) => ({ incident_id: i.incident_id, incident_no: i.incident_no, code: i.code, code_th: CODE_TH[i.code], detail: i.detail, source: i.source, after_pickup: i.after_pickup, license_plate: i.license_plate, lat: n(i.lat), lng: n(i.lng), occurred_at: i.occurred_at, status: i.status, resolution: i.resolution, resolved_at: i.resolved_at, files: f(i.incident_id) }));
  const backups = kind !== 'transport_job' ? [] : (await c.query(
    `SELECT b.*, po.org_name AS prior_name, no.org_name AS new_name, r.status AS run_status, r.tier FROM logistics.backup_request b LEFT JOIN identity.organization po ON po.org_id = b.prior_org_id LEFT JOIN identity.organization no ON no.org_id = b.new_org_id
       LEFT JOIN logistics.dispatch_run r ON r.job_id = b.job_id AND r.backup_id = b.backup_id WHERE b.job_id = $1 AND ($2::uuid IS NULL OR b.prior_org_id = $2 OR b.new_org_id = $2) ORDER BY b.created_at`, [id, own],
  )).rows.map((b) => {
    const full = ['requester', 'platform'].includes(who.role);
    return { backup_id: b.backup_id, backup_no: b.backup_no, incident_id: b.incident_id, status: b.status, after_pickup: b.after_pickup, original_price: full || b.prior_org_id === who.org ? n(b.original_price) : null, backup_price: full || b.new_org_id === who.org ? n(b.backup_price) : null, prior_amount: full || b.prior_org_id === who.org ? n(b.prior_amount) : null,
      extra: full ? r2(Number(b.backup_price) + Number(b.prior_amount) - Number(b.original_price)) : null, pickup_at: b.pickup_at, handover: b.handover, prior_name: b.prior_name, prior_plate: b.prior_plate, new_name: b.new_name, new_plate: b.new_plate, requested_role: b.requested_role, approved_role: b.approved_role, approved_at: b.approved_at,
      confirmed_at: b.confirmed_at, closed_reason: b.closed_reason, created_at: b.created_at, searching: b.status === 'offering' ? (b.run_status === 'board' ? 'เปิดทั้งประเทศ' : DP.TIER_TH[b.tier] || null) : null };
  });
  return { work: { kind, id, ref_no: w.ref_no, status: w.std_status, cargo: w.cargo }, role: who.role, legs, incidents, backups, proofs: await WP.proofs(c, kind, id, who), cases: await require('./compensation').list(c, { kind, id, who }) }; // eslint-disable-line global-require
}

module.exports = { CODE_TH, ACTIVE, work, report, resolve, request, suggest, readHandover, approve, close, lockBackup, lockJob, originalContinues, handover, lateScan, dossier, requesterOf };
