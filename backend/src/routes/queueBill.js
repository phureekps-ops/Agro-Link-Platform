/**
 * ใบส่งของของคิวรถ (lib/queueBill.js · db/grant_queue_bills_mh1.sql)
 * เจ้าของคิว · mount ที่ /queue-owner
 *   GET  /bills · /bills/search?q · /bills/contacts?queue_id&side&q · /bills/report?from&to&queue_id · /bills/report.xlsx (เฉพาะบัญชีเจ้าของคิว) · /bills/:id
 *   POST /bills { queue_id, request_id, confirm?, … } · PUT /bills/:id · POST /bills/:id/confirm | cancel | money | deliver | fail | resolve | again | back | revoke · POST /bills/:id/link { via } → token (ครั้งเดียว)
 *   POST /bill-trips { queue_id, member_id | plate, driver_name?, driver_phone?, start_at, end_at, bill_ids } · POST /bill-trips/:id/add | remove | depart | cancel | driver-link
 * ผู้รับและคนขับ (ไม่ต้องมีบัญชี) · mount ที่ /queue-track — ส่ง token ใน body จึงไม่ติดใน log ของเซิร์ฟเวอร์
 *   POST /view { token } · /line { token } → ข้อความสำหรับส่งในแชท LINE OA · /queue { no } → ชื่อคิวสำหรับหน้าสมัคร · POST /driver/view | act | location { token, … }
 * ใบแปะกล่องที่ผู้ขายทำเอง (lib/queueSlip.js · db/grant_queue_slip_mh5.sql): คิว GET /slips/:code · POST /slips/:id/refuse { reason } · POST /bills { …, slip_id } — ผู้ขาย (ไม่ต้องมีบัญชี) POST /queue-track/slip/queue { no } | view | save | cancel { token, … }
 * เที่ยวกลับ: GET /returns · /returns/:id/jobs · POST /returns { trip_id, from_*, to_*, free_at, back_by, detour_km } · /returns/docs · /returns/:id/take { job_id } | clean | clean-ok | clean-again | check | withdraw | close
 * ส่วนกลาง · mount ที่ /admin/truck-queues/bills — GET / · PUT /:id { open, sms?, returns?, note? } เห็นเฉพาะตัวเลขรวม ไม่เห็นชื่อลูกค้า
 */
const express = require('express');

const { withServiceRole, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { wrap, txn, ownerDb, carrierDb, fail } = require('../lib/logisticsCommon');
const FB = require('../lib/fleetBooking');
const LS = require('../lib/logisticsStaff');
const QB = require('../lib/queueBill');
const NT = require('../lib/queueNotice');
const QR = require('../lib/queueReturn');
const PG = require('../lib/queueProgram');
const QL = require('../lib/queueSlip');
const { buildXlsx } = require('../lib/xlsx');

const T = 'logistics.queue_bill';
const owner = express.Router(); const db = ownerDb(false); const gate = [requireAuth, requireOrganization];
const role = (req) => (req.resolvedStaff ? req.resolvedStaff.roleCode : null); const see = (req) => ({ money: role(req) !== 'logistics.viewer' });
/** ผู้ดูอย่างเดียวไม่เห็นค่าส่ง · รายงานและไฟล์ดูได้เฉพาะบัญชีเจ้าของคิว */
const ownerOnly = (req) => { if (role(req)) fail(403, 'owner_only'); };
const read = (fn) => wrap((req) => db(req, async (c, me) => { const r = await fn(c, me, req); await logAccess(c, 'read', T, req.params.id || null); return r; }));
const write = (fn) => wrap((req) => db(req, async (c, me) => {
  try { return await txn(c, async () => { const r = await fn(c, me, req, req.body || {}, LS.actor(req)); await logAccess(c, 'write', T, req.params.id || null); return r; }); } catch (e) { if (FB.isConflict(e)) fail(409, 'time_conflict', { detail: e.message }); throw e; }
}));
owner.get('/bills', gate, read((c, me, req) => QB.work(c, me, see(req))));
owner.get('/bills/search', gate, read((c, me, req) => QB.search(c, me, req.query.q, see(req))));
owner.get('/bills/contacts', gate, read((c, me, req) => QB.contacts(c, me, req.query.queue_id, String(req.query.side || ''), req.query.q)));
owner.get('/bills/customers', gate, read((c, me, req) => QB.customers(c, me, req.query.queue_id)));
owner.get('/bills/report', gate, read(async (c, me, req) => { ownerOnly(req); const { rows: _r, ...r } = await QB.report(c, me, req.query); return r; }));
owner.get('/bills/report.xlsx', gate, async (req, res, next) => {
  try {
    ownerOnly(req); const r = await db(req, async (c, me) => { const x = await QB.report(c, me, req.query); await logAccess(c, 'read', T, null); return x; }); const at = (v) => (v ? new Date(v).toLocaleString('sv-SE', { timeZone: 'Asia/Bangkok' }).slice(0, 16) : ''); const ST = { confirmed: 'รอจัดรถ', assigned: 'รอออกรถ', out: 'กำลังส่ง', delivered: 'ส่งถึงแล้ว', failed: 'ส่งไม่ได้', returned: 'คืนผู้ส่ง', closed: 'ปิดงาน', cancelled: 'ยกเลิก' };
    const cols = [['เลขใบ', 18], ['วันที่เขียน', 17], ['สถานะ', 13], ['ผู้ส่ง', 22], ['เบอร์ผู้ส่ง', 14], ['ผู้รับ', 22], ['เบอร์ผู้รับ', 14], ['จังหวัด', 16], ['สินค้า', 28], ['กล่อง', 9, 'number'], ['น้ำหนัก (กก.)', 13, 'number'], ['ค่าส่ง (บาท)', 13, 'money'], ['ผู้จ่ายค่าส่ง', 12], ['ได้รับเงิน', 17], ['ส่งถึง', 17], ['กล่องที่ส่งได้', 13, 'number'], ['ปัญหา', 30], ['ข้อตกลง', 30]].map(([header, width, type]) => ({ header, width, type }));
    const buf = buildXlsx([{ name: 'ใบส่งของ', columns: cols, rows: r.rows.map((b) => [b.bill_no, at(b.created_at), ST[b.status] || b.status, b.sender_name, b.sender_phone, b.receiver_name, b.receiver_phone, b.province, b.goods, b.boxes, b.kg, b.freight, b.payer === 'sender' ? 'ผู้ส่ง' : 'ผู้รับ', at(b.freight_got_at), at(b.delivered_at), b.boxes_delivered, b.problem, b.resolution]) }]);
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="queue-bills-${r.from}-${r.to}.xlsx"`, 'Cache-Control': 'no-store' }).send(buf);
  } catch (err) { if (err && err.body && Number.isInteger(err.status)) res.status(err.status).json(err.body); else next(err); }
});
owner.post('/bill-calls', gate, write((c, me, req, b, a) => { ownerOnly(req); return QB.calls(c, me, b, a); }));
owner.get('/bills/:id', gate, read((c, me, req) => QB.one(c, me, req.params.id, see(req))));
owner.post('/bills', gate, write(async (c, me, req, b, a) => QB.one(c, me, await QB.create(c, me, b, a))));
owner.put('/bills/:id', gate, write(async (c, me, req, b, a) => { await QB.edit(c, me, req.params.id, b, a); return QB.one(c, me, req.params.id); }));
owner.post('/bills/:id/link', gate, write((c, me, req, b, a) => QB.link(c, me, req.params.id, b, a)));
owner.post('/bills/:id/:what', gate, write(async (c, me, req, b, a) => { await QB.act(c, me, req.params.id, req.params.what, b, a); return QB.one(c, me, req.params.id); }));
owner.post('/bill-trips', gate, write(async (c, me, req, b, a) => ({ trip_id: await QB.newTrip(c, me, b, a) })));
owner.post('/bill-trips/:id/:what', gate, write(async (c, me, req, b, a) => (await QB.tripAct(c, me, req.params.id, req.params.what, b, a)) || { ok: true }));

// ใบแปะกล่องที่ผู้ขายทำเอง (lib/queueSlip.js · db/grant_queue_slip_mh5.sql)
owner.get('/slips/:code', gate, read((c, me, req) => QL.byCode(c, me, req.params.code)));
owner.post('/slips/:id/refuse', gate, write((c, me, req, b) => QL.refuse(c, me, req.params.id, b)));

// คำขอค่าส่งรวมหลายร้านจากผู้ซื้อ (lib/shopShip.js · db/grant_market_my_shop_ms2.sql) { freight, valid_hours, note, version } | { reason, version }
owner.post('/ships/:id/:what', gate, write((c, me, req, b) => require('../lib/shopShip').reply(c, me, req.params.id, req.params.what, b))); // eslint-disable-line global-require

// เที่ยวกลับ (lib/queueReturn.js · db/grant_queue_return_mh3.sql)
owner.get('/returns', gate, read((c, me, req) => QR.board(c, me, see(req))));
owner.get('/returns/:id/jobs', gate, read((c, me, req) => QR.jobs(c, me, req.params.id, see(req))));
owner.post('/returns', gate, write((c, me, req, b, a) => QR.save(c, me, b, a)));
owner.post('/returns/docs', gate, write((c, me, req, b, a) => QR.sendDoc(c, me, b, a)));
owner.post('/returns/:id/take', gate, write((c, me, req, b, a) => QR.take(c, me, req.params.id, b, a)));
owner.post('/returns/:id/:what', gate, write((c, me, req, b, a) => QR.act(c, me, req.params.id, req.params.what, b, a)));

/** เจ้าของรถตอบข้อเสนอเที่ยวกลับของคิว · mount ที่ /logistics/return-offers */
const carrier = express.Router(); carrier.use(gate);
carrier.get('/', wrap((req) => carrierDb(req, (c, me) => QR.offers(c, me))));
carrier.post('/:id/:what', wrap((req) => carrierDb(req, async (c, me) => {
  const yes = req.params.what === 'accept'; if (!yes && req.params.what !== 'decline') fail(404, 'action_not_found');
  try { return await txn(c, async () => { const r = await QR.answer(c, me, req.params.id, yes, req.body || {}, LS.actor(req)); await logAccess(c, 'write', 'logistics.queue_return_match', req.params.id); return r; }); } catch (e) { if (FB.isConflict(e)) fail(409, 'time_conflict'); throw e; }
})));

const guest = express.Router(); const pub = (fn) => [(req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, wrap((req) => withServiceRole((c) => txn(c, () => fn(c, (req.body || {}).token, req.body || {}))))];
guest.post('/view', ...pub((c, t) => QB.track(c, t)));
guest.post('/rate', ...pub((c, t, b) => QB.rate(c, t, b)));
guest.post('/line', ...pub((c, t) => QB.watch(c, t)));
guest.post('/queue', ...pub((c, _t, b) => NT.publicQueue(c, b.no)));
guest.post('/slip/queue', ...pub((c, _t, b) => QL.publicQueue(c, b.no)));
guest.post('/slip/view', ...pub((c, t) => QL.view(c, t)));
guest.post('/slip/save', ...pub((c, t, b) => QL.save(c, t, b)));
guest.post('/slip/cancel', ...pub((c, t) => QL.cancel(c, t)));
guest.post('/driver/view', ...pub((c, t) => QB.driverView(c, t)));
guest.post('/driver/act', ...pub(async (c, t, b) => { await QB.driverAct(c, t, b); return QB.driverView(c, t); }));
guest.post('/driver/return', ...pub(async (c, t, b) => { const r = await QB.driverReturn(c, t, b); return { ...await QB.driverView(c, t), result: r }; }));
guest.post('/driver/location', ...pub((c, t, b) => QB.driverPoint(c, t, b)));

const admin = express.Router(); admin.use(requireAuth, requirePlatform); const adb = ownerDb(true);
admin.get('/', wrap((req) => adb(req, (c) => QB.access(c))));
admin.put('/:id', wrap((req) => adb(req, (c) => txn(c, async () => { const r = await QB.setAccess(c, req.params.id, req.body || {}, 'platform'); await logAccess(c, 'write', 'logistics.queue_bill_access', req.params.id); return r; }))));
/** เงื่อนไขเที่ยวกลับ · mount ที่ /admin/truck-queues/returns */
const adminReturn = express.Router(); adminReturn.use(requireAuth, requirePlatform); const awrite = (fn) => wrap((req) => adb(req, (c) => txn(c, async () => { const r = await fn(c, req, req.body || {}); await logAccess(c, 'write', 'logistics.queue_return_setting', req.params.id || null); return r; })));
adminReturn.get('/', wrap((req) => adb(req, (c) => QR.admin(c))));
adminReturn.put('/', awrite((c, req, b) => QR.setRules(c, b, 'platform')));
adminReturn.post('/docs', awrite((c, req, b) => QR.addDoc(c, b, 'platform')));
adminReturn.post('/docs/:id/off', awrite((c, req) => QR.dropDoc(c, req.params.id)));
adminReturn.post('/truck-docs/:id', awrite((c, req, b) => QR.decideDoc(c, req.params.id, b, 'platform')));
/** ผลโครงการเทียบเป้าหมาย · mount ที่ /admin/truck-queues/program — GET /?as_of · /export.xlsx?as_of · PUT / { name, start_on, end_on, targets: [{ kpi, due_on, target }] } · POST /incidents { found_on, detail } · /incidents/:id { fixed } · /helper { open } */
const adminProgram = express.Router(); adminProgram.use(requireAuth, requirePlatform); const pwrite = (fn) => wrap((req) => adb(req, (c) => txn(c, async () => { const r = await fn(c, req, req.body || {}); await logAccess(c, 'write', 'logistics.queue_program', req.params.id || null); return r; })));
adminProgram.get('/', wrap((req) => adb(req, (c) => PG.admin(c, req.query))));
adminProgram.get('/export.xlsx', async (req, res, next) => {
  try {
    const d = await adb(req, async (c) => { const x = await PG.admin(c, req.query); if (!x.ready) fail(503, 'queue_program_not_ready'); await logAccess(c, 'read', 'logistics.queue_program', null); return x; });
    const buf = buildXlsx([{ name: 'ผลเทียบเป้าหมาย', columns: [['ตัวชี้วัด', 34], ['ผล', 14, 'number'], ['เป้าหมาย', 14, 'number'], ['ภายในวันที่', 14], ['ตัวตั้ง', 14, 'number'], ['ตัวหาร', 12, 'number']], rows: d.rows.map((r) => [PG.NAME[r.kpi], r.value, r.goal, r.due_on, r.n, r.of ?? null]) },
      { name: 'รายคิว', columns: [['คิว', 28], ['จังหวัด', 16], ['ส่งถึงใน 30 วัน', 14, 'number'], ['30 วันก่อนหน้า', 14, 'number'], ['ใบเดือนนี้', 12, 'number'], ['ตรงเวลา', 10, 'number'], ['นัดเวลา', 10, 'number'], ['ให้คะแนน 4-5', 12, 'number'], ['ผู้ให้คะแนน', 12, 'number'], ['โทรต่อใบก่อนใช้', 14, 'number'], ['โทรต่อใบหลังใช้', 14, 'number']], rows: d.queues.map((q) => [q.name, q.province, q.d30, q.before30, q.month_bills + q.month_drops, q.on_time, q.timed, q.happy, q.rated, q.calls_before, q.calls_after]) }]);
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="mahachai-kpi-${d.as_of}.xlsx"`, 'Cache-Control': 'no-store' }).send(buf);
  } catch (err) { if (err && err.body && Number.isInteger(err.status)) res.status(err.status).json(err.body); else next(err); }
});
adminProgram.put('/', pwrite((c, req, b) => PG.save(c, b, 'platform')));
adminProgram.post('/incidents', pwrite((c, req, b) => PG.incident(c, null, b, 'platform')));
adminProgram.post('/incidents/:id', pwrite((c, req, b) => PG.incident(c, req.params.id, b, 'platform')));
adminProgram.post('/my-shop', pwrite(async (c, req, b) => { await require('../lib/myShop').setOpen(c, b.open, 'platform'); return PG.admin(c, {}); })); // eslint-disable-line global-require
adminProgram.post('/helper', pwrite((c, req, b) => PG.setHelper(c, b.open, 'platform')));
module.exports = { owner, guest, admin, carrier, adminReturn, adminProgram };
