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
];
const TRUCKS = [
  { org: 'td_carrier_a', plate: 'ดม-1001', driver: 'นายหนึ่ง ตัวอย่าง', role: 'primary' }, { org: 'td_carrier_a', plate: 'ดม-1002', driver: 'นายสอง ตัวอย่าง', role: 'secondary' }, { org: 'td_carrier_a', plate: 'ดม-1003', driver: 'นายสาม ตัวอย่าง', role: 'backup' },
  { org: 'td_carrier_b', plate: 'ดม-2001', driver: 'นายสี่ ตัวอย่าง', queues: [0, 1, 2, 3, 4] }, { org: 'td_carrier_b', plate: 'ดม-2002', driver: 'นายห้า ตัวอย่าง', queues: [0, 1] },
  { org: 'td_indep', plate: 'ดม-3001', driver: 'นายหก ตัวอย่าง', queues: [] }, { org: 'td_indep', plate: 'ดม-3002', driver: 'นายเจ็ด ตัวอย่าง', queues: [] },
];
const QUEUES = [['ตลาดไท', 'ปทุมธานี', 'market'], ['สี่มุมเมือง', 'ปทุมธานี', 'agri'], ['อยุธยา', 'พระนครศรีอยุธยา', 'general'], ['ศรีเมือง', 'ราชบุรี', 'market'], ['ขอนแก่น', 'ขอนแก่น', 'coop']];
const FROM = 'ปทุมธานี'; const TO = 'พระนครศรีอยุธยา'; const PLATE_PROVINCE = 'ปทุมธานี';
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
    if (!v) v = await call(me, 'POST', '/logistics/vehicles', { vehicle_type: 'Truck', license_plate: t.plate, plate_province: PLATE_PROVINCE, wheel_class: '10w', capacity_ton: 15, body_type: 'cage' });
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
  await db((c) => c.query(`UPDATE procurement.transport_job SET status = 'cancelled', cancel_reason = 'เริ่มสถานการณ์ตัวอย่างใหม่', cancelled_at = now(), cancelled_by = 'platform', updated_at = now() WHERE requester_org_id = $1 AND status IN ('assigned', 'picked_up', 'in_transit')`, [shipper]));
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
  const [first] = jobs;
  const holder = () => db(async (c) => (await c.query('SELECT carrier_org_id FROM procurement.transport_job WHERE job_id = $1', [first.job_id])).rows[0].carrier_org_id);
  const x = {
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
  await show(first.job_id);
  try { await s.play(x); } catch (e) { if (e.body) throw e; if (!(e instanceof RD.DemoError)) throw e; throw httpErr(409, 'scenario_failed', { log, detail: String(e.message).slice(0, 300) }); }
  return { key, title: s.title, expect: s.expect, log, jobs: jobs.map((j) => ({ job_id: j.job_id, job_no: j.job_no })) };
}

module.exports = { ORGS, SCENARIOS, view, setup, runScenario };
