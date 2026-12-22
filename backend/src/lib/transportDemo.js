/**
 * ข้อมูลตัวอย่างระบบขนส่ง [DEMO] (ระบบขนส่งรวม ช่วง 4) — รถหลายคิว รถประจำเส้นทาง รถสำรอง และงานล้น
 *   setup          องค์กรตัวอย่าง 5 ราย รถ 7 คัน คนขับ คิว 5 คิว เส้นทาง 1 เส้นทาง — สร้างผ่าน API จริง (เฉพาะองค์กรสร้างตรง เหมือน lib/riceDemo.js)
 *   runScenario    สถานการณ์จำลอง: ยกเลิกงานตัวอย่างที่ค้าง → เรียกรถจริงผ่าน API → ผู้ขนส่งตัวอย่างตอบตามบท · "รอจนหมดเวลา" ใช้การเลื่อนเวลาหมดอายุของข้อเสนอตัวอย่างเท่านั้น
 * องค์กรตัวอย่างกับองค์กรจริงไม่เห็นคิว เส้นทาง และงานของกันและกัน · งานตัวอย่างไม่ถูกส่งถึงปลายทาง จึงไม่เกิดค่าธรรมเนียม
 */
const crypto = require('crypto');
const RD = require('./riceDemo');
const DP = require('./dispatch');
const { httpErr } = require('./fleetBooking');

const ORGS = [
  { key: 'td_shipper', type: 'Buyer', role: 'Buyer', name: '[DEMO] ร้านค้าส่งผักผลไม้ (ผู้เรียกรถ)' },
  { key: 'td_owner', type: 'Logistics', role: 'Logistics', name: '[DEMO] ผู้ดูแลคิวและเส้นทาง' },
  { key: 'td_carrier_a', type: 'Logistics', role: 'Logistics', name: '[DEMO] ขนส่งประจำเส้นทาง ก' },
  { key: 'td_carrier_b', type: 'Logistics', role: 'Logistics', name: '[DEMO] ขนส่งสมาชิกคิว ข' },
  { key: 'td_indep', type: 'Logistics', role: 'Logistics', name: '[DEMO] รถอิสระ ค' },
  { key: 'td_coop', type: 'Cooperative', role: 'Cooperative', name: '[DEMO] สหกรณ์ศูนย์กระจายสินค้า' },
];
const TRUCKS = [
  { org: 'td_carrier_a', plate: 'ดม-1001', driver: 'นายหนึ่ง ตัวอย่าง', role: 'primary' }, { org: 'td_carrier_a', plate: 'ดม-1002', driver: 'นายสอง ตัวอย่าง', role: 'secondary' }, { org: 'td_carrier_a', plate: 'ดม-1003', driver: 'นายสาม ตัวอย่าง', role: 'backup' },
  { org: 'td_carrier_b', plate: 'ดม-2001', driver: 'นายสี่ ตัวอย่าง', queues: [0, 1, 2, 3, 4] }, { org: 'td_carrier_b', plate: 'ดม-2002', driver: 'นายห้า ตัวอย่าง', queues: [0, 1] },
  { org: 'td_indep', plate: 'ดม-3001', driver: 'นายหก ตัวอย่าง', queues: [] }, { org: 'td_indep', plate: 'ดม-3002', driver: 'นายเจ็ด ตัวอย่าง', queues: [] },
  { org: 'td_carrier_a', plate: 'ดม-4001', driver: 'นายแปด ตัวอย่าง', tractor: true },   // หัวลาก (ช่วง 7)
];
const QUEUES = [['ตลาดไท', 'ปทุมธานี', 'market'], ['สี่มุมเมือง', 'ปทุมธานี', 'agri'], ['อยุธยา', 'พระนครศรีอยุธยา', 'general'], ['ศรีเมือง', 'ราชบุรี', 'market'], ['ขอนแก่น', 'ขอนแก่น', 'coop']];
const FROM = 'ปทุมธานี'; const TO = 'พระนครศรีอยุธยา'; const PLATE_PROVINCE = 'ปทุมธานี';
const TRAILER = 'ดม-9001'; const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const base = () => `http://127.0.0.1:${process.env.PORT || 4000}`;

async function orgs(c) {
  const rows = (await c.query(`SELECT d.demo_key, o.org_id, o.org_name, o.auth_subject_id AS login_code FROM procurement.demo_organization d JOIN identity.organization o ON o.org_id = d.org_id WHERE d.demo_key LIKE 'td\\_%'`)).rows;
  return Object.fromEntries(rows.map((r) => [r.demo_key, r]));
}
async function view(c) {
  const o = await orgs(c);
  const trucks = (await c.query(
    `SELECT v.license_plate, g.org_name, (SELECT count(*)::int FROM logistics.truck_queue_member m WHERE m.carrier_vehicle_id = v.carrier_vehicle_id AND m.status = 'active') AS queues,
            (SELECT string_agg(r.route_no || ' ' || t.role, ', ') FROM logistics.route_truck t JOIN logistics.transport_route r ON r.route_id = t.route_id WHERE t.carrier_vehicle_id = v.carrier_vehicle_id AND t.status = 'active') AS routes
       FROM logistics.carrier_vehicle v JOIN identity.organization g ON g.org_id = v.org_id WHERE v.org_id = ANY($1::uuid[]) ORDER BY v.license_plate`, [Object.values(o).map((x) => x.org_id)],
  )).rows;
  return { ready: ORGS.every((x) => o[x.key]) && trucks.length >= TRUCKS.length, orgs: ORGS.map((x) => ({ key: x.key, name: x.name, login_code: o[x.key] ? o[x.key].login_code : null })), trucks, scenarios: SCENARIOS.map(({ key, title, expect }) => ({ key, title, expect })) };
}

/** สร้างเท่าที่ยังขาด — กดซ้ำได้ */
async function setup({ db, adminAuth }) {
  await db(async (c) => {
    await c.query('BEGIN');
    try {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('transport_demo'))`);
      const have = await orgs(c);
      for (const o of ORGS.filter((x) => !have[x.key])) {
        // eslint-disable-next-line no-await-in-loop
        const id = (await c.query(`INSERT INTO identity.organization (org_type, org_name, tax_id, kyb_status, auth_subject_id, region_code) VALUES ($1, $2, $3, 'Verified', $4, NULL) RETURNING org_id`,
          [o.type, o.name, `DEMO${crypto.randomBytes(6).toString('hex').toUpperCase()}`, `oidc|demo-${o.key.replace(/_/g, '-')}-${crypto.randomBytes(5).toString('hex')}`])).rows[0].org_id;
        // eslint-disable-next-line no-await-in-loop
        await c.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin') ON CONFLICT DO NOTHING`, [id]);
        // eslint-disable-next-line no-await-in-loop
        await c.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Verified') ON CONFLICT DO NOTHING`, [id, o.role]);
        // eslint-disable-next-line no-await-in-loop
        await c.query('INSERT INTO procurement.demo_organization (org_id, demo_key) VALUES ($1, $2)', [id, o.key]);
      }
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
  });
  const o = await db(orgs); const { call } = RD.apiClient({ base: base(), adminAuth });
  const own = o.td_owner.org_id; const id = (k) => o[k].org_id;
  // คิว
  const mineQ = (await call(own, 'GET', '/queue-owner/queues')).queues; const queues = [];
  for (const [name, province, type] of QUEUES) {
    const title = `[DEMO] คิว${name}`; let q = mineQ.find((x) => x.name === title && x.status !== 'closed');
    // eslint-disable-next-line no-await-in-loop
    if (!q) q = await call(own, 'POST', '/queue-owner/queues', { name: title, queue_type: type, province, vehicle_classes: ['6w', '10w'], rules: 'ข้อมูลตัวอย่าง' });
    // eslint-disable-next-line no-await-in-loop
    if (q.status === 'pending') await call('admin', 'POST', `/admin/truck-queues/queues/${q.queue_id}/approve`, {});
    queues.push(q);
  }
  // เส้นทาง + ตาราง
  let route = (await call(own, 'GET', '/route-owner/routes')).routes.find((r) => r.name === '[DEMO] ตลาดไท – อยุธยา' && r.status !== 'closed');
  if (!route) {
    route = await call(own, 'POST', '/route-owner/routes', { name: '[DEMO] ตลาดไท – อยุธยา', route_type: 'fixed', origin_name: 'ตลาดไท', origin_province: FROM, dest_name: 'ตลาดกลางอยุธยา', dest_province: TO, distance_km: 45, vehicle_classes: ['6w', '10w'], sla: 'ข้อมูลตัวอย่าง: ถึงก่อน 12:00 น.' });
    await call('admin', 'POST', `/admin/transport-routes/routes/${route.route_id}/approve`, {});
    await call(own, 'POST', `/route-owner/routes/${route.route_id}/schedules`, { days: [0, 1, 2, 3, 4, 5, 6], pickup_time: '08:00', depart_time: '09:00', arrive_time: '11:00', trucks: 2 });
  }
  // รถ คนขับ สมัครคิวและเส้นทาง
  for (const t of TRUCKS) {
    const me = id(t.org);
    // eslint-disable-next-line no-await-in-loop
    let v = (await call(me, 'GET', '/logistics/vehicles')).find((x) => x.license_plate === t.plate);
    // eslint-disable-next-line no-await-in-loop
    if (!v) v = await call(me, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: t.plate, plate_province: PLATE_PROVINCE, wheel_class: '10w', capacity_ton: 15, body_type: 'cage', ...(t.tractor ? { vehicle_type: 'Trailer', wheel_class: 'trailer', capacity_ton: 32, body_type: 'tractor', coupling: '2' } : {}) });
    // eslint-disable-next-line no-await-in-loop
    if (!(await call(me, 'GET', '/logistics/drivers')).some((d) => d.full_name === t.driver)) await call(me, 'POST', '/logistics/drivers', { full_name: t.driver, phone: '0800000000', license_no: `DEMO${t.plate.replace(/\D/g, '')}`, license_expires_on: RD.bkkDay(720) });
    for (const i of t.queues || []) {
      // eslint-disable-next-line no-await-in-loop
      const r = (await call(me, 'POST', `/logistics/queues/${queues[i].queue_id}/apply`, { vehicle_ids: [v.carrier_vehicle_id] })).results[0];
      // eslint-disable-next-line no-await-in-loop
      if (r.ok && r.status === 'pending') await call(own, 'POST', `/queue-owner/members/${r.member_id}/decision`, { action: 'approve' });
    }
    if (t.role) {
      // eslint-disable-next-line no-await-in-loop
      const r = (await call(me, 'POST', `/logistics/routes/${route.route_id}/apply`, { vehicle_ids: [v.carrier_vehicle_id], role: t.role })).results[0];
      // eslint-disable-next-line no-await-in-loop
      if (r.ok && r.status === 'pending') await call(own, 'POST', `/route-owner/trucks/${r.route_truck_id}/decision`, { action: 'approve', role: t.role });
    }
  }
  // ศูนย์รับส่งสินค้าของสหกรณ์ (ช่วง 6)
  const co = id('td_coop');
  if (!(await call(co, 'GET', '/hub/hubs')).hubs.some((h) => h.status !== 'closed')) {
    const h = await call(co, 'POST', '/hub/hubs', { name: '[DEMO] ศูนย์กระจายสินค้าวังน้อย', address: 'ถ.พหลโยธิน วังน้อย', province: TO, lat: 14.2269, lng: 100.7166, contact_name: 'เจ้าหน้าที่ตัวอย่าง', contact_phone: '0800000000', capacity_tons: 200, rules: 'ข้อมูลตัวอย่าง' });
    await call('admin', 'POST', `/admin/hubs/hubs/${h.hub_id}/approve`, {});
  }
  // ลานจอดตู้ หาง (ช่วง 7)
  const hub = (await call(co, 'GET', '/hub/hubs')).hubs.find((h) => h.status === 'active');
  if (hub && !hub.is_yard) await call(co, 'PUT', `/hub/hubs/${hub.hub_id}`, { is_yard: true });
  if (hub && !(await call(co, 'GET', `/hub/hubs/${hub.hub_id}/yard`)).slots.length) { await call(co, 'POST', `/hub/hubs/${hub.hub_id}/slots`, { codes: ['P1', 'P2'], has_power: true }); await call(co, 'POST', `/hub/hubs/${hub.hub_id}/slots`, { codes: ['A1', 'A2', 'A3'] }); }
  if (!(await call(id('td_carrier_a'), 'GET', '/transport-network/equipment')).equipment.some((e) => e.registry_no === TRAILER)) await call(id('td_carrier_a'), 'POST', '/transport-network/equipment', { kind: 'trailer', registry_no: TRAILER, plate_province: PLATE_PROVINCE, type: 'skeleton', size: '40hc', coupling: '2', max_load_tons: 30, tare_tons: 5 });
  return db(view);
}

// ---------------------------------------------------------------- สถานการณ์
const SCENARIOS = [
  { key: 'primary', title: 'รถหลักรับงาน', expect: 'งานเสนอถึงรถหลักคันเดียวก่อน → รับงาน', jobs: 1, play: async (x) => { await x.accept('ดม-1001'); } },
  { key: 'secondary', title: 'รถหลักไม่รับ → รถประจำเพิ่มรับ', expect: 'รถหลักปฏิเสธ → ระบบเสนอรถประจำเพิ่มและรถสำรองพร้อมกัน → รถประจำเพิ่มรับ', jobs: 1, play: async (x) => { await x.decline('ดม-1001', 'รถเข้าศูนย์'); await x.accept('ดม-1002'); } },
  { key: 'queue', title: 'รถประจำไม่ตอบ → รถในคิวรับ', expect: 'หมดเวลาทั้งรถหลักและรถสำรอง → เสนอรถในคิว → รถคิวรับ', jobs: 1, play: async (x) => { await x.timeout(); await x.timeout(); await x.accept('ดม-2001'); } },
  { key: 'overflow', title: 'งานล้น 6 งานเวลาเดียวกัน', expect: 'รถแต่ละคันรับได้งานเดียว งานที่เหลือเลื่อนไปคิว รถอิสระ และทั้งประเทศ', jobs: 6, play: async (x) => { await x.acceptAny(); } },
  { key: 'override', title: 'ทีมงานเสนอข้ามลำดับ (เหตุฉุกเฉิน)', expect: 'ทีมงานเลือกรถอิสระพร้อมเหตุผล → ข้อเสนอของรถหลักถูกถอน → รถอิสระรับ', jobs: 1, play: async (x) => { await x.override('ดม-3001'); await x.accept('ดม-3001'); } },
  { key: 'nationwide', title: 'ไม่มีใครรับ → เปิดทั้งประเทศ', expect: 'ทุกระดับหมดเวลา → งานขึ้นกระดานงาน → รถอิสระกดรับ', jobs: 1, play: async (x) => { for (let i = 0; i < 8 && !(await x.onBoard()); i += 1) await x.timeout(); await x.board('td_indep'); } }, // eslint-disable-line no-await-in-loop
  { key: 'breakdown', title: 'รถเสียก่อนรับสินค้า → รถสำรอง', expect: 'รถหลักรับงานแล้วแจ้งรถเสีย → รถเดิมรับผิดชอบจนรถสำรองยืนยัน → ประวัติรถทั้งสองคันอยู่ในแฟ้มงาน', jobs: 1, play: async (x) => { await x.accept('ดม-1001'); await x.breakdown('ดม-1001'); await x.accept('ดม-1002'); await x.file(); } },
  { key: 'transfer', title: 'รถเสียกลางทาง → ถ่ายของขึ้นรถใหม่', expect: 'รับสินค้าแล้วรถเสีย → ผู้เรียกรถอนุมัติจุดนัดและค่าขนส่งสองช่วง → รถใหม่รับช่วงต่อ → รถเดิมตอบรับค่าช่วงของตน', jobs: 1, play: async (x) => { await x.accept('ดม-1001', true); await x.pickup('ดม-1001'); await x.transfer('ดม-1001'); await x.acceptFirst(); await x.file(); } },
  // ช่วง 6: หลายจุดส่ง รวมออเดอร์ ศูนย์สหกรณ์ (own = เตรียมงานเอง)
  { key: 'multidrop', title: 'ตู้ผลไม้ลงหลายจุด (500 / 800 / 700 ลัง)', expect: 'รถคันเดียวส่ง 3 ตลาด → ยอดบนรถเหลือ 1,500 / 700 / 0 ลัง · กรอกเกินล็อตระบบไม่รับ', jobs: 0, play: async (x) => { await x.multidrop(); } },
  { key: 'merge', title: 'รวม 3 ออเดอร์เป็นเที่ยวเดียว', expect: 'ตรวจความจุ สินค้า อุณหภูมิ เวลา เส้นทาง → เรียงจุดส่งให้ → เทียบราคากับการแยกส่ง', jobs: 0, play: async (x) => { await x.merge(); } },
  { key: 'dropyard', title: 'ปลดหัวลาก ฝากตู้เย็นที่ลาน → คืนตู้เปล่า', expect: 'ช่องไม่มีไฟระบบไม่รับ → ลานยืนยันแล้วหัวลากว่าง ตู้ยังมีผู้รับผิดชอบ → เที่ยวจบแต่ภาระคืนยังอยู่จนมีใบรับคืน', jobs: 0, play: async (x) => { await x.dropyard(); } },
  // ช่วง 8: จุดส่งมอบฝั่งไทย และเทียบงานเที่ยวกลับ
  { key: 'border', title: 'รับสินค้าลาวที่ด่านหนองคาย → ขอนแก่น', expect: 'ด่านยังไม่ปล่อย รถเริ่มขนไม่ได้ → ปล่อยแล้วต้องเทียบซีลและลงนามสองฝ่ายก่อนออกเดินทาง', jobs: 0, play: async (x) => { await x.border(); } },
  { key: 'backhaul', title: 'เทียบงานเที่ยวกลับจากขอนแก่น', expect: 'งานราคาสูงกว่าแต่พลาดนัดด่านถูกตัดออก → รับงานที่ทันนัดและคุ้มที่สุด', jobs: 0, play: async (x) => { await x.backhaul(); } },
  // ช่วง 9: ยอดเงิน ค่าใช้จ่ายเพิ่ม เคลมรายล็อต (ข้อมูลตัวอย่างไม่เกิดค่าธรรมเนียมจริง)
  { key: 'finance', title: 'ค่าขนส่งตามสัญญา ค่ารอ เคลม และการจ่าย', expect: 'ค่าเที่ยว 15,000 + ค่ารอ 600 = 15,600 → เคลม 1,000 พักเฉพาะยอดนั้น → จ่ายส่วนที่เหลือ ส่งซ้ำไม่นับซ้ำ', jobs: 0, play: async (x) => { await x.finance(); } },
  { key: 'crossdock', title: 'ลงของที่ศูนย์สหกรณ์ → รถเล็กกระจายต่อ', expect: 'ศูนย์ตรวจรับผูกล็อตเดิม พิมพ์ป้าย QR → จัดรถออกหลายปลายทาง → เส้นทางของล็อตครบทุกช่วง', jobs: 0, play: async (x) => { await x.crossdock(); } },
];
async function runScenario({ key, db, adminAuth }) {
  const s = SCENARIOS.find((x) => x.key === key); if (!s) throw httpErr(404, 'scenario_not_found');
  const v = await db(view); if (!v.ready) throw httpErr(409, 'demo_not_set_up');
  if (!(await db((c) => c.query('SELECT dispatch_enabled AS e FROM logistics.transport_settings'))).rows[0].e) throw httpErr(409, 'dispatch_disabled');
  const o = await db(orgs); const { call } = RD.apiClient({ base: base(), adminAuth }); const id = (k) => o[k].org_id; const shipper = id('td_shipper'); const orgIds = Object.values(o).map((x) => x.org_id);
  const log = []; const say = (t) => log.push(t);
  // เริ่มใหม่: ยกเลิกงานตัวอย่างที่ค้าง (คืนเวลารถ)
  for (const j of (await call(shipper, 'GET', '/transport-network/jobs/mine')).filter((x) => ['open', 'assigned'].includes(x.status) && !x.origin.handover)) await call(shipper, 'POST', `/transport-network/jobs/${j.job_id}/cancel`, { reason: 'เริ่มสถานการณ์ตัวอย่างใหม่' }); // eslint-disable-line no-await-in-loop
  // งานที่รับสินค้าแล้ว/รอถ่ายของ ยกเลิกผ่านหน้าปกติไม่ได้ — ปิดเฉพาะงานขององค์กรตัวอย่าง
  await db((c) => c.query(`UPDATE procurement.transport_job SET status = 'cancelled', cancel_reason = 'เริ่มสถานการณ์ตัวอย่างใหม่', cancelled_at = now(), cancelled_by = 'platform', updated_at = now() WHERE requester_org_id = ANY($1::uuid[]) AND status IN ('assigned', 'picked_up', 'in_transit')`, [[shipper, id('td_coop')]]));
  // หาง/ตู้ตัวอย่างที่ค้างจากรอบก่อน (ช่วง 7): ปิดภาระด้วยหลักฐานตัวอย่าง แล้วคืนช่องจอด
  await db((c) => c.query(`UPDATE logistics.return_task SET state = 'ready', updated_at = now() WHERE closed_at IS NULL AND state = 'in_use' AND equipment_id IN (SELECT equipment_id FROM logistics.equipment WHERE org_id = ANY($1::uuid[]))`, [orgIds]));
  for (const t of (await db((c) => c.query('SELECT t.task_id FROM logistics.return_task t JOIN logistics.equipment e ON e.equipment_id = t.equipment_id WHERE t.closed_at IS NULL AND e.org_id = ANY($1::uuid[])', [orgIds]))).rows) await call('admin', 'POST', `/admin/returns/${t.task_id}/close`, { receipt_no: 'DEMO-RESET', note: 'เริ่มสถานการณ์ตัวอย่างใหม่', files: [{ kind: 'photo', data: PNG }] }); // eslint-disable-line no-await-in-loop
  await db((c) => c.query(`UPDATE logistics.custody SET end_at = GREATEST(now(), start_at), end_reason = 'demo_reset' WHERE end_at IS NULL AND equipment_id IN (SELECT equipment_id FROM logistics.equipment WHERE org_id = ANY($1::uuid[]))`, [orgIds]));
  const jobs = [];
  for (let i = 0; i < s.jobs; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const j = await call(shipper, 'POST', '/transport-network/jobs', { cargo_type: 'vegetable_fruit', cargo_desc: `[DEMO] ผักผลไม้รวม ชุดที่ ${i + 1}`, weight_tons: 10, vehicle_class: '10w', pickup_date: RD.bkkDay(3), pickup_time_from: '08:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'fixed',
      origin: { name: 'ตลาดไท', address: 'ตลาดไท คลองหลวง', province: FROM, lat: 14.0817, lng: 100.6276, contact_name: 'ผู้ส่งตัวอย่าง', contact_phone: '0800000000' }, destination: { name: 'ตลาดกลางอยุธยา', address: 'ตลาดกลาง', province: TO, lat: 14.3692, lng: 100.5877, receiver_name: 'ผู้รับตัวอย่าง', receiver_phone: '0800000000' } });
    jobs.push(j); say(`เรียกรถ ${j.job_no} ${FROM} → ${TO} 10 ตัน ค่าขนส่ง ${j.freight_price.toLocaleString('th-TH')} บาท`);
  }
  const live = (jobId) => db(async (c) => (await c.query(
    `SELECT f.offer_id, f.org_id, f.tier, f.reason, v.license_plate, j.job_no FROM logistics.dispatch_offer f JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = f.carrier_vehicle_id JOIN procurement.transport_job j ON j.job_id = f.job_id
      WHERE f.job_id = $1 AND f.status = 'offered' ORDER BY f.score DESC, v.license_plate`, [jobId])).rows);
  const show = async (jobId) => { const l = await live(jobId); if (l.length) say(`เสนอ${DP.TIER_TH[l[0].tier]}: ${l.map((f) => f.license_plate).join(', ')}`); return l; };
  let [first] = jobs;
  const holder = () => db(async (c) => (await c.query('SELECT carrier_org_id FROM procurement.transport_job WHERE job_id = $1', [first.job_id])).rows[0].carrier_org_id);
  // ---- ช่วง 6
  const MK = [{ name: 'ตลาดบางปะอิน', address: 'ตลาดบางปะอิน', province: TO, lat: 14.2269, lng: 100.5797 }, { name: 'ตลาดกลางอยุธยา', address: 'ตลาดกลาง', province: TO, lat: 14.3692, lng: 100.5877 }, { name: 'ตลาดอ่างทอง', address: 'ตลาดสุวพันธุ์', province: 'อ่างทอง', lat: 14.5896, lng: 100.455 }].map((m) => ({ ...m, contact_name: 'ผู้รับตัวอย่าง', contact_phone: '0800000000' }));
  const TALAD = { name: 'ตลาดไท', address: 'ตลาดไท คลองหลวง', province: FROM, lat: 14.0817, lng: 100.6276, contact_name: 'ผู้ส่งตัวอย่าง', contact_phone: '0800000000' };
  const COMMON = { vehicle_class: '10w', pickup_date: RD.bkkDay(3), pickup_time_from: '06:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'fixed' }; const num = (v) => Number(v).toLocaleString('th-TH');
  /** รถตัวอย่างรับงานพร้อมคนขับ แล้ววิ่งจนถึงก่อนส่งจุดแรก */
  const drive = async (j, prepare = null) => {
    first = j; jobs.push(j); await show(j.job_id); const f = (await live(j.job_id))[0]; if (!f) throw httpErr(409, 'scenario_mismatch', { log, detail: 'ไม่มีรถว่าง' });
    const drv = (await call(f.org_id, 'GET', '/logistics/drivers')).find((d) => d.full_name === TRUCKS.find((z) => z.plate === f.license_plate).driver); await call(f.org_id, 'POST', `/transport-network/carrier/offers/${f.offer_id}/accept`, { driver_id: drv.driver_id });
    const go = async (status) => call(f.org_id, 'POST', `/transport-network/carrier/jobs/${j.job_id}/status`, { status, ...(status === 'picked_up' && prepare ? { rig: await prepare(f.org_id) } : {}) }); await go('picked_up'); await go('in_transit'); say(`${f.license_plate} รับงาน ขึ้นสินค้า และออกเดินทาง`); return f.org_id;
  };
  const multiOf = async (owner, jobId) => (await call(owner, 'GET', '/transport-network/jobs/mine')).find((y) => y.job_id === jobId).multi;
  const stopDone = (org, jobId, s, extra = {}) => call(org, 'POST', `/transport-network/carrier/jobs/${jobId}/stops/${s.stop_id}/status`, { status: 'delivered', ...extra });
  const KK = { name: 'ตลาดขอนแก่น', address: 'ตลาดขอนแก่น', province: 'ขอนแก่น', lat: 16.4322, lng: 102.8236 }; const FAR = { 'อุดรธานี': [17.4138, 102.787], 'นครราชสีมา': [14.9799, 102.0978] }; const sendTo = (p) => ({ ...p, receiver_name: 'ผู้รับตัวอย่าง', receiver_phone: '0800000000' }); const sendFrom = (p) => ({ ...p, contact_name: 'ผู้ส่งตัวอย่าง', contact_phone: '0800000000' });
  /** เร่งเวลาข้อเสนอตัวอย่างจนงานขึ้นกระดาน */
  const openBoard = async (j) => { first = j; jobs.push(j); for (let i = 0; i < 9 && !(await x.onBoard()); i += 1) await db(async (c) => { await c.query(`UPDATE logistics.dispatch_offer SET expires_at = now() - interval '1 second' WHERE job_id = $1 AND status = 'offered' AND org_id = ANY($2::uuid[])`, [j.job_id, orgIds]); await DP.advance(c, j.job_id); }); }; // eslint-disable-line no-await-in-loop
  const truckOf = async (org, plate) => ({ vehicle: (await call(org, 'GET', '/logistics/vehicles')).find((v2) => v2.license_plate === plate).carrier_vehicle_id, driver: (await call(org, 'GET', '/logistics/drivers')).find((d) => d.full_name === TRUCKS.find((z) => z.plate === plate).driver).driver_id });
  const thaiBorder = async () => { const b = (await call(shipper, 'GET', '/transport-network/borders')).borders.find((z) => z.code === 'NKI'); if (!b) throw httpErr(409, 'scenario_mismatch', { log, detail: 'ด่านหนองคายยังไม่เปิดใช้' }); return b; };
  const x = {
    async finance() {
      const org = id('td_indep'); const F = '/transport-finance'; const nk = { name: 'ตลาดตัวอย่างหนองคาย', address: 'หนองคาย', province: 'หนองคาย', lat: 17.8783, lng: 102.742 };
      let k = (await call(shipper, 'GET', `${F}/contracts`)).contracts.find((z) => z.status === 'active' && !z.expired && z.ref_no === 'DEMO-RC');
      if (!k) { k = await call(shipper, 'POST', `${F}/contracts`, { side: 'requester', other_org_id: org, ref_no: 'DEMO-RC', origin_province: 'หนองคาย', dest_province: 'ขอนแก่น', vehicle_class: '10w', price_type: 'per_trip', price: 15000, pay_days: 3, valid_from: RD.bkkDay(0), valid_until: RD.bkkDay(365) }); await call(org, 'POST', `${F}/contracts/${k.contract_id}/accept`, {}); } say(`สัญญา ${k.contract_no}: หนองคาย → ขอนแก่น เที่ยวละ 15,000 บาท ตกลงทั้งสองฝ่าย`);
      const j = await call(shipper, 'POST', '/transport-network/jobs', { ...COMMON, contract_id: k.contract_id, cargo_type: 'vegetable_fruit', cargo_desc: '[DEMO] แอปเปิล', quantity: 400, quantity_unit: 'ลัง', weight_tons: 8, origin: sendFrom(nk), destination: sendTo(KK) }); say(`เรียกรถ ${j.job_no} ค่าขนส่งตามสัญญา ${num(j.freight_price)} บาท`); await openBoard(j);
      const t = await truckOf(org, 'ดม-3001'); const P = `/transport-network/carrier/jobs/${j.job_id}`; await call(org, 'POST', `${P}/accept`, {}); await call(org, 'POST', `${P}/assign`, { carrier_vehicle_id: t.vehicle, driver_id: t.driver }); for (const status of ['picked_up', 'in_transit', 'delivered']) await call(org, 'POST', `${P}/status`, { status }); say('ดม-3001 ส่งถึงแล้ว'); // eslint-disable-line no-await-in-loop
      const e = await call(org, 'POST', `${F}/jobs/${j.job_id}/extras`, { code: 'waiting', qty: 2, rate: 300, detail: 'รอลงของเกินเวลาฟรี 2 ชั่วโมง', files: [{ kind: 'photo', data: PNG }] }); await call(shipper, 'POST', `${F}/extras/${e.extra_id}/decision`, { approve: true }); say('ค่ารอ 2 ชั่วโมง × 300 มีหลักฐาน ผู้เรียกรถอนุมัติ 600 บาท');
      const c = await call(shipper, 'POST', `${F}/jobs/${j.job_id}/claims`, { lines: [{ kind: 'damaged', qty: 5, unit_price: 200 }], reason: 'ช้ำ 5 ลัง', files: [{ kind: 'photo', data: PNG }] }); await call(shipper, 'POST', `/transport-network/jobs/${j.job_id}/confirm-received`, {}); const st = async () => (await call(shipper, 'GET', `${F}/settlements`)).settlements.find((z) => z.job_id === j.job_id); let s = await st(); say(`${s.settlement_no}: รวม ${num(s.total)} พักเฉพาะยอดเคลม ${num(s.held)} จ่ายได้ ${num(s.payable)} บาท`);
      const pay = () => call(shipper, 'POST', `${F}/settlements/${s.settlement_id}/payments`, { txn_ref: 'DEMO-TXN-1', amount: s.payable }); const p = await pay(); const again = await pay(); await call(org, 'POST', `${F}/payments/${p.payment_id}/confirm`, {}); say(`แจ้งโอน DEMO-TXN-1 ส่งซ้ำ${again.already ? 'ได้รายการเดิม' : 'ผิดพลาด'} ผู้ขนส่งยืนยันรับ ${num(p.amount)} บาท`);
      await call(org, 'POST', `${F}/claims/${c.claim_id}/respond`, { accept: true }); s = await st(); say(`ผู้ขนส่งยอมรับเคลม ${c.claim_no} หัก 1,000 บาท → ยอดสุทธิ ${num(s.total)} บาท สถานะ${s.state_th}`);
    },
    async border() {
      const b = await thaiBorder(); const at = { name: b.handover_name, address: b.handover_name, province: b.province, lat: b.lat, lng: b.lng };
      const j = await call(shipper, 'POST', '/transport-network/jobs', { ...COMMON, cargo_type: 'vegetable_fruit', cargo_desc: '[DEMO] ส้มจากลาว', weight_tons: 8, origin: sendFrom(at), destination: sendTo(KK), border: { border_id: b.border_id, direction: 'import', doc_ref: 'DEMO-DOC', seal_no: 'DEMO-S1', foreign_leg: { carrier_name: '[DEMO] ขนส่งลาว', plate: 'กท 0001', driver_name: 'คนขับลาวตัวอย่าง' } } }); say(`เรียกรถ ${j.job_no}: ${b.handover_name} → ขอนแก่น ค่าขนส่ง ${num(j.freight_price)} บาท · ช่วงลาวเก็บเป็นข้อมูลอ้างอิง`);
      await openBoard(j); const org = id('td_indep'); const t = await truckOf(org, 'ดม-3001'); const P = `/transport-network/carrier/jobs/${j.job_id}`; await call(org, 'POST', `${P}/accept`, {}); await call(org, 'POST', `${P}/assign`, { carrier_vehicle_id: t.vehicle, driver_id: t.driver }); say('ดม-3001 รับงานและไปรอที่ด่าน');
      const pick = (seal) => call(org, 'POST', `${P}/status`, { status: 'picked_up', handover: { name: 'คนขับลาวตัวอย่าง', plate: 'กท 0001', seal_no: seal, sign_from: PNG, sign_to: PNG } }); const refused = async (code, seal, text) => { try { await pick(seal); } catch (e) { if (!e.detail || e.detail.error !== code) throw e; say(text); return; } throw httpErr(409, 'scenario_mismatch', { log, detail: code }); };
      await refused('not_released', 'DEMO-S1', 'ด่านยังไม่ปล่อยสินค้า — ระบบไม่ให้เริ่มขน'); await call(shipper, 'POST', `/transport-network/jobs/${j.job_id}/border/release`, { status: 'released', released_by_name: 'ตัวแทนออกของตัวอย่าง', release_ref: 'DEMO-REL' }); say('ผู้เรียกรถบันทึกว่าด่านปล่อยแล้ว เลข DEMO-REL');
      await refused('seal_mismatch', 'DEMO-S9', 'เลขซีลไม่ตรงเอกสาร — ระบบหยุดงานและแจ้งเหตุ'); await pick('DEMO-S1'); say('ซีลตรง ลงนามครบสองฝ่าย — ผู้ครอบครองเปลี่ยนจากรถลาวเป็น ดม-3001'); await call(org, 'POST', `${P}/status`, { status: 'in_transit' }); say('ออกเดินทางไปขอนแก่น');
    },
    async backhaul() {
      const b = await thaiBorder(); const D = RD.bkkDay(5); const org = id('td_indep'); const t = await truckOf(org, 'ดม-3002');
      for (const [p, what] of [['อุดรธานี', 'ข้าวโพดหวาน'], ['นครราชสีมา', 'มันเทศ']]) { const j = await call(shipper, 'POST', '/transport-network/jobs', { ...COMMON, pickup_date: D, pickup_time_from: '09:00', cargo_type: 'vegetable_fruit', cargo_desc: `[DEMO] ${what}`, weight_tons: 8, origin: sendFrom(KK), destination: sendTo({ name: `ตลาด${p}`, address: `ตลาด${p}`, province: p, lat: FAR[p][0], lng: FAR[p][1] }) }); await openBoard(j); say(`${j.job_no}: ขอนแก่น → ${p} ค่าขนส่ง ${num(j.freight_price)} บาท`); } // eslint-disable-line no-await-in-loop
      const ask = { vehicle_id: t.vehicle, lat: KK.lat, lng: KK.lng, free_at: `${D}T08:00:00+07:00`, days: 0, deadline: { kind: 'border', border_id: b.border_id, at: `${D}T20:00:00+07:00` } }; const r = await call(org, 'POST', '/logistics/backhaul/search', ask); const mine = (l) => l.filter((z) => jobs.some((j) => j.job_id === z.job_id)); say(`ดม-3002 ว่างที่ขอนแก่น 08:00 ต้องถึงด่านหนองคาย 20:00 — วิ่งเปล่า ${num(r.empty.km)} กม. ต้นทุนราว ${num(r.empty.cost)} บาท`);
      for (const z of mine(r.rejected)) say(`❌ ${z.job_no} ราคา ${num(z.revenue)} บาท ถูกตัดออก: ${z.why.some((w) => w.code === 'miss_border') ? 'พลาดนัดด่าน' : 'รถหรือเวลาใช้ไม่ได้'}`); for (const z of mine(r.fit)) say(`✅ ${z.job_no} ราคา ${num(z.revenue)} บาท ได้เพิ่มจากการวิ่งเปล่าราว ${num(z.gain)} บาท`);
      const best = mine(r.fit)[0]; if (!best) throw httpErr(409, 'scenario_mismatch', { log, detail: 'ไม่มีงานที่ทันนัด' }); await call(org, 'POST', '/logistics/backhaul/accept', { ...ask, job_id: best.job_id, driver_id: t.driver }); say(`รับ ${best.job_no} — จองรถและคนขับแล้ว`);
    },
    async multidrop() {
      const lots = [['แอปเปิล', 800, [200, 350, 250]], ['ส้ม', 700, [200, 250, 250]], ['สาลี่', 500, [100, 200, 200]]]; const no = (i) => `L${i + 1}`;
      const j = await call(shipper, 'POST', '/transport-network/jobs/multi', { ...COMMON, cargo_desc: '[DEMO] ตู้ผลไม้รวม', lots: lots.map(([product, quantity], i) => ({ lot_no: no(i), product, quantity, unit: 'ลัง', weight_tons: quantity / 200, cargo_type: 'vegetable_fruit' })), stops: [{ kind: 'pickup', ...TALAD }, ...MK.map((m, k) => ({ kind: 'delivery', ...m, lots: lots.map(([, , q], i) => ({ lot_no: no(i), quantity: q[k] })) }))] });
      say(`เรียกรถ ${j.job_no}: ผลไม้ 3 ล็อต 2,000 ลัง ส่ง 3 ตลาด ค่าขนส่ง ${num(j.freight_price)} บาท`); const org = await drive(j); const m = await multiOf(shipper, j.job_id); const [, ...drops] = m.stops;
      try { await stopDone(org, j.job_id, drops[0], { lots: [{ lot_id: drops[0].lots[0].lot_id, good: 201 }] }); } catch (e) { if (!e.detail || e.detail.error !== 'over_lot_quantity') throw e; say(`คนขับกรอก 201 ลังจากแผน 200 — ระบบไม่รับ (เกินล็อต)`); }
      for (const s of drops.slice(0, 2)) { await stopDone(org, j.job_id, s); say(`ส่ง ${s.name} แล้ว เหลือบนรถ ${num((await multiOf(shipper, j.job_id)).on_board)} ลัง`); } // eslint-disable-line no-await-in-loop
      say(`จุดสุดท้าย ${drops[2].name} ตามแผนเหลือ ${num(drops[2].left_plan)} ลัง — หยุดไว้ก่อนส่งถึง เพื่อไม่ให้เกิดค่าธรรมเนียมจากข้อมูลตัวอย่าง`);
    },
    async merge() {
      const made = []; for (const [i, m] of MK.entries()) made.push(await call(shipper, 'POST', '/transport-network/jobs', { ...COMMON, vehicle_class: '6w', cargo_type: 'vegetable_fruit', cargo_desc: `[DEMO] ผักออเดอร์ที่ ${i + 1}`, quantity: 100 * (i + 1), quantity_unit: 'ลัง', weight_tons: 2 + i, origin: TALAD, destination: { ...m, receiver_name: m.contact_name, receiver_phone: m.contact_phone } })); // eslint-disable-line no-await-in-loop
      say(`มี 3 ออเดอร์แยกกัน: ${made.map((j) => `${j.job_no} ${num(j.freight_price)} บาท`).join(' · ')}`); const ids = made.map((j) => j.job_id);
      const k = await call(shipper, 'POST', '/transport-network/jobs/merge/check', { job_ids: ids, vehicle_class: '10w' }); for (const y of k.checks) say(`${y.ok ? '✅' : '❌'} ${y.detail}`); say(`ลำดับจุด: ${k.stops.map((s) => s.name).join(' → ')}`);
      const j = await call(shipper, 'POST', '/transport-network/jobs/merge', { job_ids: ids, vehicle_class: '10w' }); say(`รวมเป็น ${j.job_no} ค่าขนส่ง ${num(j.freight_price)} บาท (แยกส่ง ${num(k.separate_price)} บาท)`); const org = await drive(j); const s = (await multiOf(shipper, j.job_id)).stops[1]; await stopDone(org, j.job_id, s); say(`ส่งออเดอร์แรกที่ ${s.name} แล้ว — ผู้รับแต่ละรายมีลิงก์ติดตามของตน`);
    },
    async dropyard() {
      const co = id('td_coop'); const hub = (await call(co, 'GET', '/hub/hubs')).hubs.find((h) => h.status === 'active' && h.is_yard); if (!hub) throw httpErr(409, 'demo_not_set_up'); const yard = () => call(co, 'GET', `/hub/hubs/${hub.hub_id}/yard`);
      const E = (await call(shipper, 'GET', '/transport-network/equipment')).equipment.find((e) => e.kind === 'container' && e.is_reefer) || await call(shipper, 'POST', '/transport-network/equipment', { kind: 'container', registry_no: 'DEMU1234560', type: 'reefer', size: '40hc', tare_tons: 4.5, owner_name: '[DEMO] สายเรือตัวอย่าง' }).then(async () => (await call(shipper, 'GET', '/transport-network/equipment')).equipment.find((e) => e.kind === 'container'));
      const depot = { name: '[DEMO] ลานคืนตู้', address: 'ลานตู้ตัวอย่าง', province: 'กรุงเทพมหานคร', lat: 13.7306, lng: 100.7779, contact_name: 'ลานตู้ตัวอย่าง', contact_phone: '0800000000' };
      const j = await call(shipper, 'POST', '/transport-network/jobs', { ...COMMON, vehicle_class: 'trailer', cargo_type: 'vegetable_fruit', cargo_desc: '[DEMO] แอปเปิลตู้เย็น', weight_tons: 18, temp_min_c: 2, temp_max_c: 8, origin: TALAD, rig: { need: 'tractor_trailer', mode: 'drop', container_size: '40hc', reefer: true, no_open: true, container_id: E.equipment_id, drop_hub_id: hub.hub_id, sell_hours: 48, return: { by: 'requester', depot, due_at: `${RD.bkkDay(7)}T17:00:00+07:00`, late_fee_per_day: 2000 } } });
      say(`เรียกรถ ${j.job_no}: ตู้เย็น ${E.registry_no} ปลดหัวที่ ${hub.name} · คืนตู้ภายใน 7 วัน ค่าขนส่ง ${num(j.freight_price)} บาท`);
      const scan = { trailer: TRAILER, container: E.registry_no, seal_no: 'DEMO-SEAL', temp_c: 4 };
      const org = await drive(j, async (me) => { const t = (await call(me, 'GET', '/transport-network/equipment')).equipment.find((e) => e.registry_no === TRAILER); await call(me, 'POST', `/transport-network/carrier/jobs/${j.job_id}/rig`, { trailer_id: t.equipment_id }); say(`จัดหาง ${TRAILER} — หัวลาก คนขับ หาง และตู้จองพร้อมกันทั้งชุด`); return scan; });
      const t = await call(org, 'POST', `/transport-network/carrier/jobs/${j.job_id}/drop`, { ...scan, condition: 'ปกติ', files: [{ kind: 'photo', data: PNG }] }); say(`คนขับขอฝาก ${t.transfer_no} — หัวลากยังรับผิดชอบจนกว่าลานยืนยัน`);
      const slots = (await yard()).slots; const slot = (p) => slots.find((z) => z.has_power === p && !z.parked.length).slot_id;
      try { await call(co, 'POST', `/hub/transfers/${t.transfer_id}/confirm`, { slot_id: slot(false), power_ok: true }); } catch (e) { if (!e.detail || e.detail.error !== 'power_not_ready') throw e; say('ลานเลือกช่องไม่มีไฟให้ตู้เย็น — ระบบไม่รับ'); }
      // ข้อมูลตัวอย่างไม่เกิดค่าธรรมเนียม
      await db((c) => c.query('UPDATE procurement.transport_job SET fee_amount = 0 WHERE job_id = $1 AND procurement.is_demo_org(requester_org_id)', [j.job_id]));
      const k = await call(co, 'POST', `/hub/transfers/${t.transfer_id}/confirm`, { slot_id: slot(true), power_ok: true }); say(`ลานรับฝากช่อง ${k.slot} — หัวลาก ดม-4001 และคนขับรับงานใหม่ได้ทันที หางและตู้ยังอยู่ในความดูแลของลาน`);
      await call(shipper, 'POST', `/transport-network/jobs/${j.job_id}/confirm-received`, {}); const r = (await call(shipper, 'GET', '/transport-network/returns')).returns.find((z) => z.registry_no === E.registry_no); say(`เที่ยวสินค้าเสร็จสิ้น แต่ภาระคืนตู้ ${r.task_no} ยังค้าง (${r.responsible_name})`);
      await call(co, 'POST', `/hub/custody/${(await yard()).parked.find((z) => z.registry_no === E.registry_no).custody_id}/emptied`, {}); say('ลงสินค้าครบ ตู้ว่าง — เริ่มรอคืน');
      try { await call(shipper, 'POST', `/transport-network/returns/${r.task_id}/close`, { receipt_no: 'DEMO-EIR' }); } catch (e) { if (!e.detail || e.detail.error !== 'return_proof_required') throw e; say('ปิดภาระโดยไม่แนบใบรับคืน — ระบบไม่ยอม'); }
      await call(shipper, 'POST', `/transport-network/returns/${r.task_id}/close`, { receipt_no: 'DEMO-EIR', files: [{ kind: 'photo', data: PNG }] }); say('แนบใบรับคืน DEMO-EIR — ปิดภาระคืนตู้แล้ว');
    },
    async crossdock() {
      const co = id('td_coop'); const hub = (await call(co, 'GET', '/hub/hubs')).hubs.find((h) => h.status === 'active'); if (!hub) throw httpErr(409, 'demo_not_set_up');
      const lots = MK.slice(1).map((m, i) => ({ lot_no: `CD-${i + 1}`, product: ['ผักกาดขาว', 'กะหล่ำปลี'][i], quantity: 200, unit: 'ลัง', weight_tons: 2, cargo_type: 'vegetable_fruit', onward: m }));
      const j = await call(shipper, 'POST', '/transport-network/jobs/multi', { ...COMMON, cargo_desc: '[DEMO] ผักส่งศูนย์', lots: [...lots, { lot_no: 'CD-3', product: 'แตงกวา', quantity: 100, unit: 'ลัง', weight_tons: 1, cargo_type: 'vegetable_fruit' }], stops: [{ kind: 'pickup', ...TALAD }, { kind: 'delivery', hub_id: hub.hub_id, lots: lots.map((l) => ({ lot_no: l.lot_no, quantity: 200 })) }, { kind: 'delivery', ...MK[1], lots: [{ lot_no: 'CD-3', quantity: 100 }] }] }); say(`${j.job_no}: ผัก 2 ล็อต 400 ลัง ลงที่ ${hub.name} แล้วรถวิ่งต่อไป${MK[1].name}`); await drive(j);
      const inb = (await call(co, 'GET', `/hub/hubs/${hub.hub_id}/overview`)).inbound.find((y) => y.job_no === j.job_no); const r = await call(co, 'POST', `/hub/stops/${inb.stop_id}/receive`, { zone: 'A1' }); say(`ศูนย์ตรวจรับ ${r.lots.map((l) => `${l.lot_no} (${l.origin_lot_no}) ${num(l.on_hand)} ${l.unit}`).join(' · ')}`);
      const k = await call(co, 'POST', `/hub/hubs/${hub.hub_id}/dispatch`, { lines: r.lots.map((l) => ({ hub_lot_id: l.hub_lot_id })), vehicle_class: '6w', pickup_date: RD.bkkDay(4), pickup_time_from: '06:00', payment_method: 'transfer', pricing_mode: 'fixed' }); say(`จัดรถออก ${k.job_no} ลง 2 ตลาด ค่าขนส่ง ${num(k.freight_price)} บาท`); const org = await drive(k); const s = (await multiOf(co, k.job_id)).stops[1]; await stopDone(org, k.job_id, s); say(`ส่ง ${s.name} แล้ว`);
      const t = await call(co, 'GET', `/hub/lots/${r.lots.find((l) => s.lots.some((z) => z.lot_no === l.lot_no)).hub_lot_id}`); say(`เส้นทางล็อต ${t.lot.lot_no}: ${t.trace.map((z) => z.text).join(' → ')}`);
    },
    async accept(plate, withDriver = false) { const f = (await live(first.job_id)).find((y) => y.license_plate === plate); if (!f) throw httpErr(409, 'scenario_mismatch', { log, detail: `ไม่มีข้อเสนอถึง ${plate}` }); const drv = withDriver ? (await call(f.org_id, 'GET', '/logistics/drivers')).find((d) => d.full_name === TRUCKS.find((z) => z.plate === plate).driver) : null; await call(f.org_id, 'POST', `/transport-network/carrier/offers/${f.offer_id}/accept`, drv ? { driver_id: drv.driver_id } : {}); say(`${plate} รับงาน ${f.job_no} — ล็อกเวลารถในปฏิทินแล้ว`); },
    // ---- ช่วง 5: เหตุขัดข้องและรถสำรอง
    async breakdown(plate) { await call(await holder(), 'POST', `/transport-network/carrier/jobs/${first.job_id}/backup`, { code: 'breakdown', detail: 'ข้อมูลตัวอย่าง: เครื่องยนต์ขัดข้อง' }); say(`${plate} แจ้งรถเสีย — งานยังเป็นของ ${plate} จนกว่ารถสำรองยืนยัน`); await show(first.job_id); },
    async pickup(plate) { await call(await holder(), 'POST', `/transport-network/carrier/jobs/${first.job_id}/status`, { status: 'picked_up' }); await call(await holder(), 'POST', `/transport-network/carrier/jobs/${first.job_id}/status`, { status: 'in_transit' }); say(`${plate} รับสินค้าและออกเดินทาง`); },
    async transfer(plate) {
      const total = Number(first.freight_price); const b = Math.round(total * 0.7);
      const r = await call(await holder(), 'POST', `/transport-network/carrier/jobs/${first.job_id}/backup`, { code: 'breakdown', detail: 'ข้อมูลตัวอย่าง: เพลาขับหัก', backup_price: b, prior_amount: total - b, handover: { address: 'ปั๊มน้ำมันวังน้อย', province: TO, lat: 14.2269, lng: 100.7166, contact_name: 'คนขับตัวอย่าง', contact_phone: '0800000000' } });
      say(`${plate} รถเสียกลางทาง — เสนอจุดนัดถ่ายของที่วังน้อย ค่ารถใหม่ ${b.toLocaleString('th-TH')} บาท ค่าช่วงรถเดิม ${(total - b).toLocaleString('th-TH')} บาท`);
      await call(shipper, 'POST', `/transport-network/backups/${r.backup_id}/approve`, {}); say('ผู้เรียกรถอนุมัติ — ระบบเริ่มหารถสำรอง'); await show(first.job_id);
    },
    async acceptFirst() { for (let i = 0; i < 8; i += 1) { const l = await live(first.job_id); if (l.length) { await x.accept(l[0].license_plate); return; } if (await x.onBoard()) break; await x.timeout(); } throw httpErr(409, 'scenario_mismatch', { log, detail: 'ไม่มีรถสำรองว่าง' }); }, // eslint-disable-line no-await-in-loop
    async file() {
      const d = await call(shipper, 'GET', `/transport-network/work/transport_job/${first.job_id}`);
      say(`แฟ้มงาน: ${d.legs.map((l) => `${l.license_plate} (${l.end_reason === 'backup' ? 'ส่งต่อ' : 'รับผิดชอบอยู่'}${l.price !== null ? ` ${l.price.toLocaleString('th-TH')} บาท` : ''})`).join(' → ')}`);
      const k = d.cases[0]; if (k) { const p = await db(async (c) => (await c.query('SELECT payee_org_id FROM logistics.compensation_case WHERE case_id = $1', [k.case_id])).rows[0].payee_org_id); await call(p, 'POST', `/transport-network/cases/${k.case_id}/respond`, { accept: true }); say(`รถเดิมตอบรับ${k.kind_th} ${k.amount.toLocaleString('th-TH')} บาท (${k.case_no}) — รอทีมงานอนุมัติ`); }
    },
    async decline(plate, reason) { const f = (await live(first.job_id)).find((y) => y.license_plate === plate); if (!f) throw httpErr(409, 'scenario_mismatch', { log, detail: `ไม่มีข้อเสนอถึง ${plate}` }); await call(f.org_id, 'POST', `/transport-network/carrier/offers/${f.offer_id}/decline`, { reason }); say(`${plate} ไม่รับงาน: ${reason}`); await show(first.job_id); },
    async timeout() {
      await db(async (c) => { await c.query(`UPDATE logistics.dispatch_offer SET expires_at = now() - interval '1 second' WHERE job_id = $1 AND status = 'offered' AND org_id = ANY($2::uuid[])`, [first.job_id, orgIds]); await DP.advance(c, first.job_id); });
      say('ไม่มีใครตอบภายในเวลา (เร่งเวลาให้ข้อเสนอตัวอย่าง)'); await show(first.job_id);
    },
    onBoard: () => db(async (c) => (await c.query(`SELECT status = 'board' AS b FROM logistics.dispatch_run WHERE job_id = $1`, [first.job_id])).rows[0].b),
    async board(k) { say('ทุกระดับไม่มีผู้รับ — งานขึ้นกระดานงาน'); await call(id(k), 'POST', `/transport-network/carrier/jobs/${first.job_id}/accept`, {}); say(`${o[k].org_name} กดรับงานจากกระดาน`); },
    async override(plate) { const t = await db(async (c) => (await c.query('SELECT carrier_vehicle_id FROM logistics.carrier_vehicle WHERE license_plate = $1 AND org_id = ANY($2::uuid[])', [plate, orgIds])).rows[0]); await call('admin', 'POST', `/admin/dispatch/jobs/${first.job_id}/override`, { action: 'offer', vehicle_id: t.carrier_vehicle_id, reason_code: 'perishable', reason: 'ข้อมูลตัวอย่าง: สินค้าใกล้เสีย' }); say(`ทีมงานเสนอ ${plate} ข้ามลำดับ — สินค้าเสี่ยงเสียหาย`); },
    async acceptAny() {
      for (const j of jobs) {
        for (let i = 0; i < 12; i += 1) {
          // eslint-disable-next-line no-await-in-loop
          const l = await live(j.job_id);
          if (!l.length) break;
          let done = false;
          for (const f of l) {
            // eslint-disable-next-line no-await-in-loop
            try { await call(f.org_id, 'POST', `/transport-network/carrier/offers/${f.offer_id}/accept`, {}); say(`${j.job_no}: ${f.license_plate} รับงาน (${DP.TIER_TH[f.tier]})`); done = true; break; } catch (e) {
              // eslint-disable-next-line no-await-in-loop
              if (e.detail && e.detail.error === 'time_conflict') { say(`${j.job_no}: ${f.license_plate} ติดงานอื่นเวลาเดียวกัน — ระบบไม่ให้รับซ้อน`); await call(f.org_id, 'POST', `/transport-network/carrier/offers/${f.offer_id}/decline`, { reason: 'ติดงานอื่น' }).catch(() => {}); } else if (e.detail && ['offer_closed', 'offer_expired'].includes(e.detail.error)) break; else throw e;
            }
          }
          if (done) break;
        }
        // eslint-disable-next-line no-await-in-loop
        const b = await db(async (c) => (await c.query('SELECT status FROM logistics.dispatch_run WHERE job_id = $1', [j.job_id])).rows[0].status);
        if (b === 'board') say(`${j.job_no}: รถทุกคันติดงาน — เปิดทั้งประเทศ`);
      }
    },
  };
  if (first) await show(first.job_id);
  try { await s.play(x); } catch (e) { if (e.body) throw e; if (!(e instanceof RD.DemoError)) throw e; throw httpErr(409, 'scenario_failed', { log, detail: String(e.message).slice(0, 300) }); }
  return { key, title: s.title, expect: s.expect, log, jobs: jobs.map((j) => ({ job_id: j.job_id, job_no: j.job_no })) };
}

module.exports = { ORGS, SCENARIOS, view, setup, runScenario };
