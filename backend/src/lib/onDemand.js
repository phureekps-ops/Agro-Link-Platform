/**
 * รถรายบุคคลและงานในพื้นที่ ช่วง 1 (db/grant_transport_universal_ut1.sql)
 *   ค่าตั้ง/กติกา · ใบสมัคร (อ่าน ตรวจ อนุมัติ) · สิทธิรับจ้าง · เปิด/ปิดรับงานและตำแหน่ง
 * อนุมัติใบสมัคร = ยืนยันบัญชีผู้ขนส่ง + สร้างรถ คนขับ เอกสารในทะเบียนเดิม ในธุรกรรมเดียว — ไม่มีทะเบียนชุดที่สอง
 */
const { TH_PROVINCE_NAME } = require('./thProvinces');
const { UUID_RE, fail, str, isDate, phone } = require('./logisticsCommon');
const FB = require('./fleetBooking');
const NT = require('./workNotify');

const CLASSES = ['motorcycle', 'car', 'suv', 'pickup', '6w', '10w', 'trailer'];
const CLASS_TH = { motorcycle: 'มอเตอร์ไซค์', car: 'รถเก๋ง', suv: 'SUV/MPV', pickup: 'ปิกอัพ', '6w': '6 ล้อ', '10w': '10 ล้อ', trailer: 'รถพ่วง' };
const SERVICES = { express: 'ส่งด่วน เอกสาร พัสดุ อาหาร', local: 'ส่งของในจังหวัด', interprovincial: 'ส่งข้ามจังหวัด', cold: 'ของสดและควบคุมอุณหภูมิ', heavy: 'งานรถใหญ่' };
const DOC_TH = { registration: 'ทะเบียนรถ', tax: 'ภาษีรถ', insurance: 'กรมธรรม์ประกันภัย', transport_permit: 'ใบอนุญาตประกอบการขนส่ง', driver_license: 'ใบขับขี่', photo: 'รูปรถ' };
const BODY = ['open', 'cage', 'box', 'reefer', 'flatbed', 'tank', 'dump', 'container', 'other', 'tractor'];
const TODAY = `(now() AT TIME ZONE 'Asia/Bangkok')::date`;
const bad = (field, extra) => fail(400, 'invalid_input', { field, ...extra });

const setting = async (c) => (await c.query('SELECT * FROM logistics.on_demand_setting WHERE id')).rows[0];
const rules = async (c) => (await c.query(`SELECT wheel_class, open, required_docs, legal_ref, updated_at FROM logistics.hire_rule ORDER BY array_position($1::text[], wheel_class)`, [CLASSES])).rows;
const provinces = async (c) => (await c.query('SELECT province_code FROM logistics.on_demand_province WHERE enabled ORDER BY 1')).rows.map((r) => r.province_code);

// ---------------------------------------------------------------- ใบสมัคร
/** เลขบัตรประชาชน 13 หลัก (หลักสุดท้ายเป็นเลขตรวจสอบ) */
function idOk(v) { if (!/^\d{13}$/.test(v)) return false; const s = [...v].slice(0, 12).reduce((t, d, i) => t + Number(d) * (13 - i), 0); return (11 - (s % 11)) % 10 === Number(v[12]); }

const cut = (v, max) => str(v).slice(0, max);
const numOr = (v) => { const s = str(v); if (!s) return null; const x = Number(s); return Number.isFinite(x) ? x : s.slice(0, 20); };
/** ร่าง: เก็บเฉพาะช่องที่รู้จัก ยังไม่ตรวจครบ */
function clean(b) {
  const x = b && typeof b === 'object' ? b : {}; const v = x.vehicle || {}; const d = x.driver || {};
  return {
    phone: cut(x.phone, 20), step: Math.min(6, Math.max(1, Number(x.step) || 1)),
    vehicle: { wheel_class: CLASSES.includes(v.wheel_class) ? v.wheel_class : '', license_plate: cut(v.license_plate, 40), plate_province: cut(v.plate_province, 100), brand: cut(v.brand, 80), body_type: BODY.includes(v.body_type) ? v.body_type : '',
      capacity_kg: numOr(v.capacity_kg), volume_cbm: numOr(v.volume_cbm), cargo_length_m: numOr(v.cargo_length_m), is_refrigerated: v.is_refrigerated === true, temp_min_c: numOr(v.temp_min_c), temp_max_c: numOr(v.temp_max_c), equipment: cut(v.equipment, 200),
      insurance_expires_on: cut(v.insurance_expires_on, 10), registration_expires_on: cut(v.registration_expires_on, 10), permit_expires_on: cut(v.permit_expires_on, 10) },
    driver: { full_name: cut(d.full_name, 120), phone: cut(d.phone, 20), license_no: cut(d.license_no, 30), license_class: cut(d.license_class, 20), license_expires_on: cut(d.license_expires_on, 10) },
    services: (Array.isArray(x.services) ? x.services : []).filter((s) => SERVICES[s]).slice(0, 5), radius_km: numOr(x.radius_km),
    files: (Array.isArray(x.files) ? x.files : []).filter((f) => f && DOC_TH[f.doc_type] && UUID_RE.test(str(f.file_id))).slice(0, 15).map((f) => ({ doc_type: f.doc_type, file_id: f.file_id, name: cut(f.name, 120) })),
  };
}
/** ตรวจครบก่อนส่งและก่อนอนุมัติ → ค่าที่พร้อมบันทึก */
async function check(c, orgId, data) {
  const { vehicle: v, driver: d } = data; const today = FB.ymd(new Date());
  if (!v.wheel_class) bad('vehicle.wheel_class'); if (v.license_plate.length < 2) bad('vehicle.license_plate'); if (!Object.values(TH_PROVINCE_NAME).includes(v.plate_province)) bad('vehicle.plate_province');
  const num = (o, k, lo, hi, need) => { const x = o[k]; if (x === null || x === '') { if (need) bad(`vehicle.${k}`); return null; } if (typeof x !== 'number' || x < lo || x > hi) bad(`vehicle.${k}`); return x; };
  const kg = num(v, 'capacity_kg', 1, 60000, true); const vol = num(v, 'volume_cbm', 0.01, 200); const len = num(v, 'cargo_length_m', 0.1, 30);
  const tMin = v.is_refrigerated ? num(v, 'temp_min_c', -40, 40) : null; const tMax = v.is_refrigerated ? num(v, 'temp_max_c', -40, 40) : null; if ((tMin === null) !== (tMax === null) || (tMin !== null && tMin > tMax)) bad('vehicle.temp_min_c');
  for (const [o, k, f] of [[v, 'insurance_expires_on', 'vehicle'], [v, 'registration_expires_on', 'vehicle'], [d, 'license_expires_on', 'driver']]) if (!isDate(o[k]) || o[k] < today) bad(`${f}.${k}`);
  if (v.permit_expires_on && (!isDate(v.permit_expires_on) || v.permit_expires_on < today)) bad('vehicle.permit_expires_on');
  if (d.full_name.length < 2) bad('driver.full_name'); if (d.license_no.replace(/\s/g, '').length < 4) bad('driver.license_no'); if (!phone(d.phone)) bad('driver.phone');
  if (!data.services.length) bad('services'); const st = await setting(c); if (!st.radius_options.includes(data.radius_km)) bad('radius_km');
  const need = (await rules(c)).find((r) => r.wheel_class === v.wheel_class).required_docs; const missing = need.filter((k) => !data.files.some((f) => f.doc_type === k)); if (missing.length) fail(409, 'documents_missing', { missing, missing_th: missing.map((k) => DOC_TH[k]) });
  if (need.includes('transport_permit') && !v.permit_expires_on) bad('vehicle.permit_expires_on');
  const own = (await c.query(`SELECT count(*)::int AS k FROM storage.file_object WHERE file_id = ANY($1::uuid[]) AND owner_subject_type = 'organization' AND owner_subject_id = $2`, [data.files.map((f) => f.file_id), orgId])).rows[0].k;
  if (own !== new Set(data.files.map((f) => f.file_id)).size) fail(404, 'file_not_found');
  return { ...data, vehicle: { ...v, capacity_kg: kg, volume_cbm: vol, cargo_length_m: len, temp_min_c: tMin, temp_max_c: tMax }, driver: { ...d, phone: phone(d.phone), license_no: d.license_no.replace(/\s/g, '') } };
}
const APP = `a.org_id, a.person_type, a.status, a.data, a.note, a.submitted_at, a.decided_at, a.vehicle_id, a.driver_id, a.created_at, a.updated_at, o.org_name, o.kyb_status, o.region_code, q.queue_id, q.queue_no, q.name AS queue_name
  FROM logistics.join_application a JOIN identity.organization o ON o.org_id = a.org_id LEFT JOIN logistics.truck_queue q ON q.queue_id = a.queue_id`;
const queueBy = async (c, no) => (/^Q-\d{4,8}$/i.test(str(no)) ? (await c.query(`SELECT q.queue_id, q.queue_no, q.name, q.province, COALESCE(o.org_name, 'AgroLink') AS owner_name FROM logistics.truck_queue q LEFT JOIN identity.organization o ON o.org_id = q.owner_org_id WHERE q.queue_no = upper($1) AND q.status = 'active'`, [str(no)])).rows[0] : null) || null;

/** ทีมงานตัดสินใบสมัคร · approve = สร้างรถ คนขับ เอกสาร ผ่านตรวจ · hire = บันทึกสิทธิรับจ้างพร้อมกัน (ประเภทรถนั้นต้องเปิดแล้ว) */
async function decide(c, orgId, b, by) {
  const a = (await c.query('SELECT * FROM logistics.join_application WHERE org_id = $1 FOR UPDATE', [orgId])).rows[0] || fail(404, 'application_not_found');
  const act = str(b.action); const note = str(b.note).slice(0, 500) || null; const to = { approve: 'approved', fix: 'needs_fix', reject: 'rejected' }[act] || fail(400, 'invalid_action');
  if (a.status !== 'submitted') fail(409, 'invalid_transition', { status: a.status }); if (act !== 'approve' && !note) fail(400, 'reason_required');
  if (act !== 'approve') {
    await c.query('UPDATE logistics.join_application SET status = $2, note = $3, decided_by = $4, decided_at = now(), updated_at = now() WHERE org_id = $1', [orgId, to, note, by]);
    await NT.add(c, { org: orgId }, { kind: 'transport_join', id: orgId }, act === 'fix' ? 'ใบสมัครรับงานขนส่งต้องแก้ไข' : 'ใบสมัครรับงานขนส่งไม่ผ่าน', note, '/driver-join.html');
    return { ok: true, status: to };
  }
  const x = await check(c, orgId, a.data); const v = x.vehicle; const d = x.driver;
  const other = (await c.query(`SELECT o.org_name, x.review_status, x.org_id = $3 AS mine FROM logistics.carrier_vehicle x JOIN identity.organization o ON o.org_id = x.org_id WHERE x.status = 'active' AND logistics.vehicle_key(x.license_plate, x.plate_province, x.carrier_vehicle_id) = logistics.vehicle_key($1, $2, x.carrier_vehicle_id)
      AND (x.org_id = $3 OR x.review_status = 'verified') ORDER BY (x.org_id = $3) DESC LIMIT 1`, [v.license_plate, v.plate_province, orgId])).rows[0];
  if (other && other.mine) fail(409, 'plate_exists'); if (other && (note || '').length < 3) fail(409, 'plate_verified_elsewhere', { org_name: other.org_name });
  await c.query(`UPDATE identity.organization SET kyb_status = 'Verified', updated_at = now() WHERE org_id = $1`, [orgId]);
  await c.query(`INSERT INTO identity.organization_role (org_id, role_type, status, decided_at, decided_reason) VALUES ($1, 'Logistics', 'Verified', now(), 'ใบสมัครรถรายบุคคล')
                 ON CONFLICT (org_id, role_type) DO UPDATE SET status = 'Verified', decided_at = now(), decided_reason = EXCLUDED.decided_reason`, [orgId]);
  await c.query('SAVEPOINT vendor'); try { await c.query('SELECT partner.activate_vendor($1)', [orgId]); await c.query('RELEASE SAVEPOINT vendor'); } catch (e) { console.error('[transport-join] activate_vendor failed', e.message); await c.query('ROLLBACK TO SAVEPOINT vendor'); }
  const type = v.wheel_class === 'pickup' ? 'Pickup' : v.wheel_class === 'trailer' ? 'Trailer' : ['6w', '10w'].includes(v.wheel_class) ? 'Truck' : 'Other';
  const vid = (await c.query(
    `INSERT INTO logistics.carrier_vehicle (org_id, vehicle_type, license_plate, plate_province, capacity_ton, wheel_class, body_type, volume_cbm, cargo_length_m, is_refrigerated, temp_min_c, temp_max_c, insurance_expires_on, registration_expires_on, permit_expires_on, review_status, review_note, reviewed_at, reviewed_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'verified', $16, now(), $17) RETURNING carrier_vehicle_id`,
    [orgId, type, v.license_plate, v.plate_province, Math.max(0.001, Math.round(v.capacity_kg) / 1000), v.wheel_class, v.body_type || null, v.volume_cbm, v.cargo_length_m, v.is_refrigerated, v.temp_min_c, v.temp_max_c, v.insurance_expires_on, v.registration_expires_on, v.permit_expires_on || null, note, by])).rows[0].carrier_vehicle_id;
  const did = (await c.query(
    `INSERT INTO logistics.carrier_driver (org_id, full_name, phone, license_no, license_class, license_expires_on, review_status, reviewed_at, reviewed_by) VALUES ($1, $2, $3, $4, $5, $6, 'verified', now(), $7) RETURNING driver_id`,
    [orgId, d.full_name, d.phone, d.license_no, d.license_class || null, d.license_expires_on, by])).rows[0].driver_id;
  for (const f of x.files) {
    const drv = f.doc_type === 'driver_license'; // eslint-disable-next-line no-await-in-loop
    await c.query('INSERT INTO logistics.fleet_document (org_id, resource_type, resource_id, doc_type, file_id) VALUES ($1, $2, $3, $4, $5)', [orgId, drv ? 'driver' : 'vehicle', drv ? did : vid, f.doc_type, f.file_id]);
  }
  for (const [t, id] of [['vehicle', vid], ['driver', did]]) await c.query(`INSERT INTO logistics.fleet_review_log (resource_type, resource_id, from_status, to_status, note, actor) VALUES ($1, $2, 'unverified', 'verified', 'ใบสมัครรถรายบุคคล', $3)`, [t, id, by]); // eslint-disable-line no-await-in-loop
  if (b.hire) await setHire(c, vid, b.hire, by);
  // มาจาก QR ของคิว: ยื่นเข้าคิวให้ เจ้าของคิวเป็นผู้อนุมัติ
  let queued = null; const q = a.queue_id && (await c.query(`SELECT * FROM logistics.truck_queue WHERE queue_id = $1 AND status = 'active'`, [a.queue_id])).rows[0];
  if (q && (!q.vehicle_classes.length || q.vehicle_classes.includes(v.wheel_class))) {
    const m = (await c.query(`INSERT INTO logistics.truck_queue_member (queue_id, org_id, carrier_vehicle_id, driver_id, resource_key, member_type, contact_phone, note, status)
      SELECT $1, $2, $3, $4, logistics.vehicle_key(license_plate, plate_province, carrier_vehicle_id), 'general', $5, 'สมัครจาก QR ของคิว', 'pending' FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $3 ON CONFLICT DO NOTHING RETURNING member_id`, [q.queue_id, orgId, vid, did, d.phone])).rows[0];
    if (m) { queued = q.queue_no; await c.query(`INSERT INTO logistics.truck_queue_log (queue_id, member_id, action, detail, actor) VALUES ($1, $2, 'applied', $3, $4)`, [q.queue_id, m.member_id, JSON.stringify({ plate: v.license_plate, from: 'qr' }), `org:${orgId}`]); }
  }
  await c.query(`UPDATE logistics.join_application SET status = 'approved', note = $2, decided_by = $3, decided_at = now(), updated_at = now(), vehicle_id = $4, driver_id = $5 WHERE org_id = $1`, [orgId, note, by, vid, did]);
  await NT.add(c, { org: orgId }, { kind: 'transport_join', id: orgId }, 'ใบสมัครรับงานขนส่งผ่านแล้ว', `รถ ${v.license_plate} เข้าทะเบียนแล้ว`, '/driver-join.html');
  return { ok: true, status: 'approved', vehicle_id: vid, driver_id: did, queued };
}

// ---------------------------------------------------------------- สิทธิรับจ้างรายคัน
async function setHire(c, vehicleId, b, by) {
  const v = UUID_RE.test(str(vehicleId)) && (await c.query('SELECT carrier_vehicle_id, org_id, wheel_class, license_plate, review_status FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 FOR UPDATE', [vehicleId])).rows[0]; if (!v) fail(404, 'vehicle_not_found');
  if (typeof b.allowed !== 'boolean') bad('allowed'); const note = str(b.note).slice(0, 300) || null; let services = []; let until = null;
  if (b.allowed) {
    const r = (await rules(c)).find((x) => x.wheel_class === v.wheel_class); if (!r || !r.open) fail(409, 'class_not_open'); if (v.review_status !== 'verified') fail(409, 'vehicle_not_verified');
    const have = (await c.query(`SELECT DISTINCT doc_type FROM logistics.fleet_document WHERE removed_at IS NULL AND ((resource_type = 'vehicle' AND resource_id = $1) OR (resource_type = 'driver' AND resource_id IN (SELECT driver_id FROM logistics.carrier_driver WHERE org_id = $2 AND status = 'active')))`, [v.carrier_vehicle_id, v.org_id])).rows.map((x) => x.doc_type);
    const missing = r.required_docs.filter((k) => !have.includes(k)); if (missing.length) fail(409, 'documents_missing', { missing, missing_th: missing.map((k) => DOC_TH[k]) });
    services = [...new Set(Array.isArray(b.services) ? b.services : [])]; if (!services.length || services.some((s) => !SERVICES[s])) bad('services');
    until = str(b.expires_on); if (!isDate(until) || until < FB.ymd(new Date())) bad('expires_on');
  } else if (!note) fail(400, 'reason_required');
  await c.query(`INSERT INTO logistics.hire_check (carrier_vehicle_id, allowed, services, expires_on, note, checked_by) VALUES ($1, $2, $3, $4, $5, $6)
                 ON CONFLICT (carrier_vehicle_id) DO UPDATE SET allowed = EXCLUDED.allowed, services = EXCLUDED.services, expires_on = EXCLUDED.expires_on, note = EXCLUDED.note, checked_by = EXCLUDED.checked_by, checked_at = now()`, [v.carrier_vehicle_id, b.allowed, services, until, note, by]);
  await c.query('INSERT INTO logistics.hire_check_log (carrier_vehicle_id, detail, actor) VALUES ($1, $2, $3)', [v.carrier_vehicle_id, JSON.stringify({ allowed: b.allowed, services, expires_on: until, note }), by]);
  if (!b.allowed) await goOffline(c, `carrier_vehicle_id = $1`, [v.carrier_vehicle_id]);
  return { ok: true };
}

// ---------------------------------------------------------------- เปิด/ปิดรับงาน
const goOffline = (c, where, args) => c.query(`UPDATE logistics.driver_presence SET online = false, lat = NULL, lng = NULL, accuracy_m = NULL, located_at = NULL, changed_at = now() WHERE online AND ${where}`, args);
/** สิ่งที่คนขับเห็น: รถที่เลือกได้พร้อมเหตุผลที่ยังไม่พร้อม · null = จังหวัดของบริษัทยังไม่เปิดบริการนี้ */
async function presenceView(c, org, driverId) {
  if (!(await c.query(`SELECT to_regclass('logistics.driver_presence') IS NOT NULL AS ok`)).rows[0].ok) return null;
  if (!(await c.query('SELECT 1 FROM logistics.on_demand_province p JOIN identity.organization o ON o.region_code = p.province_code WHERE o.org_id = $1 AND p.enabled', [org])).rowCount) return null;
  const s = await setting(c);
  const vehicles = (await c.query(
    `SELECT v.carrier_vehicle_id AS vehicle_id, v.license_plate, v.wheel_class, logistics.hire_block(v.carrier_vehicle_id, $2) AS block, h.services, (SELECT p.pickup_districts FROM logistics.driver_presence p WHERE p.carrier_vehicle_id=v.carrier_vehicle_id AND p.org_id=v.org_id) AS pickup_districts FROM logistics.carrier_vehicle v LEFT JOIN logistics.hire_check h ON h.carrier_vehicle_id = v.carrier_vehicle_id
      WHERE v.org_id = $1 AND v.status = 'active' ORDER BY (logistics.hire_block(v.carrier_vehicle_id, $2) IS NOT NULL), v.license_plate LIMIT 50`, [org, driverId])).rows;
  const now = (await c.query(`SELECT carrier_vehicle_id AS vehicle_id, online, radius_km, located_at, located_at > now() - make_interval(mins => $2) AS fresh FROM logistics.driver_presence WHERE driver_id = $1 ORDER BY online DESC, changed_at DESC LIMIT 1`, [driverId, s.stale_minutes])).rows[0] || null;
  return { pickup_provinces: (await provinces(c)).map(k=>[k,TH_PROVINCE_NAME[k]]), radius_options: s.radius_options, stale_minutes: s.stale_minutes, jobs_open: s.booking_open === true, vehicles, now };
}
function point(b, need) {
  const has = (v) => v !== undefined && v !== null && v !== ''; if (!has(b.lat) && !has(b.lng) && !need) return null;
  const lat = Number(b.lat); const lng = Number(b.lng); if (!(lat >= 5 && lat <= 21 && lng >= 97 && lng <= 106)) bad('lat'); const acc = Number(b.accuracy_m); return { lat, lng, acc: has(b.accuracy_m) && acc >= 0 ? Math.min(acc, 99999) : null };
}
async function setPresence(c, org, driverId, b) {
  if (typeof b.online !== 'boolean') bad('online');
  if (!b.online) { await goOffline(c, 'driver_id = $1', [driverId]); return { ok: true, online: false }; }
  const vid = str(b.vehicle_id); if (!UUID_RE.test(vid) || !(await c.query(`SELECT 1 FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2`, [vid, org])).rowCount) fail(404, 'vehicle_not_found');
  const areas = require('./pickupAreas').selection(await provinces(c), b.pickup_districts);
  if (b.consent !== true) fail(400, 'consent_required'); const s = await setting(c); const km = Number(b.radius_km); if (!s.radius_options.includes(km)) bad('radius_km'); const p = point(b, true);
  const why = (await c.query('SELECT logistics.hire_block($1, $2) AS w', [vid, driverId])).rows[0].w; if (why) fail(409, 'not_ready', { reason: why });
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('presence:' || k)) FROM unnest(ARRAY[$1::text, $2::text]) k ORDER BY k`, [vid, driverId]);
  if ((await c.query('SELECT 1 FROM logistics.driver_presence WHERE carrier_vehicle_id = $1 AND online AND driver_id <> $2', [vid, driverId])).rowCount) fail(409, 'vehicle_in_use');
  await goOffline(c, 'driver_id = $1 AND carrier_vehicle_id <> $2', [driverId, vid]);
  await c.query(`INSERT INTO logistics.driver_presence (carrier_vehicle_id, driver_id, org_id, online, radius_km, lat, lng, accuracy_m, located_at, consent_at, pickup_districts) VALUES ($1, $2, $3, true, $4, $5, $6, $7, now(), now(), $8::text[])
                 ON CONFLICT (carrier_vehicle_id) DO UPDATE SET pickup_districts = EXCLUDED.pickup_districts, driver_id = EXCLUDED.driver_id, org_id = EXCLUDED.org_id, online = true, radius_km = EXCLUDED.radius_km, lat = EXCLUDED.lat, lng = EXCLUDED.lng, accuracy_m = EXCLUDED.accuracy_m, located_at = now(), consent_at = now(), changed_at = now()`, [vid, driverId, org, km, p.lat, p.lng, p.acc, areas]);
  return { ok: true, online: true };
}
/** ตำแหน่งใหม่ระหว่างรอรับงาน (ทับค่าเดิม ไม่เก็บเส้นทาง) · หมดสิทธิ์ระหว่างทาง = ปิดให้พร้อมเหตุผล */
async function ping(c, driverId, b) {
  const p = point(b, true); const r = (await c.query('SELECT carrier_vehicle_id FROM logistics.driver_presence WHERE driver_id = $1 AND online FOR UPDATE', [driverId])).rows[0]; if (!r) return { ok: true, online: false };
  const why = (await c.query('SELECT logistics.hire_block($1, $2) AS w', [r.carrier_vehicle_id, driverId])).rows[0].w; if (why) { await goOffline(c, 'driver_id = $1', [driverId]); return { ok: true, online: false, reason: why }; }
  await c.query('UPDATE logistics.driver_presence SET lat = $2, lng = $3, accuracy_m = $4, located_at = now() WHERE driver_id = $1 AND online', [driverId, p.lat, p.lng, p.acc]);
  return { ok: true, online: true };
}
/** ลืมปิดแอป/ไม่มีสัญญาณนาน = ปิดรับงานและลบพิกัด */
const sweep = async (c) => (await goOffline(c, `located_at < now() - make_interval(mins => (SELECT auto_offline_minutes FROM logistics.on_demand_setting WHERE id))`, [])).rowCount;
let started = false;
function startJob() {
  if (started || process.env.NODE_ENV === 'test') return; started = true;
  const { withSessionContext } = require('../db/pool'); // eslint-disable-line global-require
  // eslint-disable-next-line global-require
  require('./jobs').schedule('driver-presence', 5 * 60e3, () => withSessionContext('platform', null, async (c) => { if ((await c.query(`SELECT to_regclass('logistics.driver_presence') IS NOT NULL AS ok`)).rows[0].ok) await sweep(c); }), { firstDelayMs: 90e3 });
}

module.exports = { CLASSES, CLASS_TH, SERVICES, DOC_TH, TODAY, APP, setting, rules, provinces, idOk, clean, check, queueBy, decide, setHire, presenceView, setPresence, ping, sweep, startJob };
