const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requireOrganizationOrStaff, requirePlatform } = require('../middleware/auth');
const { txn } = require('../lib/logisticsCommon');
const AC = require('../lib/provincialAccess');
const B = require('../lib/ceoBusiness');
const D = require('../lib/ceoDispatch');
const E = require('../lib/ceoEarnings');

/**
 * บริหารธุรกิจจังหวัดในพอร์ทัล CEO (grant_ceo_business_cb1.sql · lib/ceoBusiness.js) · mount ที่ /agent
 *   GET  /agent/business/context?province&site_id      สิทธิ์ที่ใช้ได้ จุดลงสินค้า คิวในจังหวัด คำขอ และขั้นเริ่มงาน · { enabled: false } = ส่วนกลางยังไม่เปิดให้องค์กรนี้
 *   GET  /agent/business/today?province&site_id&date   งานที่ต้องทำถึงวันที่เลือก (dock)
 *   GET  /agent/business/orders?province&site_id&date&status&cursor   คำสั่งซื้อของรถที่จุด พร้อมยอดขาดและเหตุที่ยังทำต่อไม่ได้ (dock)
 *   GET  /agent/business/checks?province&site_id&state=done           ผลตรวจรับและนับซ้ำ (dock)
 *   GET  /agent/business/trucks?queue_id               รถในคิวขององค์กรตน
 *   POST /agent/business/access-requests { capability: sell|queue, site_id?, reason } · POST .../:id/cancel   (dock_manage) ไม่เปิดสิทธิ์เอง
 * ช่วง 2 (grant_ceo_dispatch_cb2.sql · lib/ceoDispatch.js)
 *   POST /agent/business/queue-links { site_id, queue_id, reason } · POST .../:id/end   ผูกคิวกับจุด (dock_manage)
 *   GET  /agent/business/dispatch-options?sale_id&date&from&to                           คิว ราคา และรถว่างของออเดอร์ที่พร้อม (dock)
 *   POST /agent/business/dispatches { link_id, sale_id, vehicle_class, date, from, to, freight, version, note, request_key } หรือส่ง Idempotency-Key · POST .../:id/withdraw (dock)
 * ช่วง 3 (lib/ceoEarnings.js · ไม่มีตารางใหม่)
 *   GET  /agent/business/earnings?from&to&site_id&queue_id&type&status&cursor · GET /agent/business/earnings.csv (ตัวกรองเดียวกัน)   ส่วนแบ่งแยกตามตลาด คิว ประเภท (revenue)
 *   เจ้าของคิว · mount ที่ /queue-owner/site-links : GET / · POST /:id/decision { ok, note } · POST /:id/end { note }
 * ส่วนกลาง · mount ที่ /admin/provincial/business
 *   GET / · PUT /orgs/:org { enabled } · POST /requests/:id/decision { ok, note } · POST /links/:id/decision { ok, note } · POST /links/:id/end { note }
 */
const agent = express.Router(); agent.use('/business', requireAuth, requireOrganizationOrStaff);
const read = (fn, perm = 'dock') => AC.route((req) => AC.db(req, async (c) => { const org = await AC.agent(c, req, perm); await B.need(c, org); return fn(c, org, req.query, req); }));
const write = (fn, code = 200, perm = 'dock_manage', what = 'provincial.biz_request') => AC.route((req) => AC.db(req, (c) => txn(c, async () => { const org = await AC.agent(c, req, perm); await B.need(c, org); const r = await fn(c, org, req); await logAccess(c, 'write', what, org.org_id); return r; })), code);
agent.get('/business/context', AC.route((req) => AC.db(req, async (c) => B.context(c, await AC.agent(c, req, null), req.query))));
agent.get('/business/today', read(B.today)); agent.get('/business/checks', read(B.checks));
agent.get('/business/orders', read(async (c, org, q) => { const r = await B.orders(c, org, q); await logAccess(c, 'read', 'market.landing', org.org_id); return r; }));
agent.get('/business/trucks', read((c, org, q) => { if (!B.has(org, 'view', 'dock')) AC.fail(403, 'agent_permission_denied'); return B.trucks(c, org, q); }, null));
agent.post('/business/access-requests', write((c, org, req) => B.ask(c, org, req.body || {}), 201)); agent.post('/business/access-requests/:id/cancel', write((c, org, req) => B.cancel(c, org, req.params.id)));
agent.post('/business/queue-links', write((c, org, req) => D.linkAsk(c, org, req.body || {}), 201, 'dock_manage', 'provincial.biz_queue_link'));
agent.post('/business/queue-links/:id/end', write(async (c, org, req) => { await D.linkEnd(c, { agent: org.org_id }, req.params.id, req.body || {}, org.me.label); return { ok: true }; }, 200, 'dock_manage', 'provincial.biz_queue_link'));
agent.get('/business/earnings', read(async (c, org, q) => { const r = await E.report(c, org, q); await logAccess(c, 'read', 'provincial.revenue', org.org_id); return r; }, 'revenue'));
agent.get('/business/earnings.csv', async (req, res, next) => {
  try {
    const r = await AC.db(req, async (c) => { const org = await AC.agent(c, req, 'revenue'); await B.need(c, org); const x = await E.csv(c, org, req.query); await logAccess(c, 'read', 'provincial.revenue_export', org.org_id); return x; });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="${r.name}"`); res.setHeader('Cache-Control', 'no-store'); return res.send(r.text);
  } catch (e) { return e && e.body && Number.isInteger(e.status) ? res.status(e.status).json(e.body) : next(e); }
});
agent.get('/business/dispatch-options', read(D.options));
agent.post('/business/dispatches', write((c, org, req) => D.send(c, org, req.body || {}, req.get('Idempotency-Key')), 201, 'dock', 'provincial.biz_truck_offer'));
agent.post('/business/dispatches/:id/withdraw', write((c, org, req) => D.withdraw(c, org, req.params.id), 200, 'dock', 'provincial.biz_truck_offer'));

// เจ้าของคิว: พนักงานดูได้ ตอบได้เฉพาะบัญชีเจ้าขององค์กร (lib/logisticsStaff.js)
const owner = express.Router(); owner.use(requireAuth, requireOrganization); const odb = (fn, w) => AC.route((req) => { if (w && req.actingStaff) AC.fail(403, 'staff_permission_denied'); const me = req.subject.subjectId; return withSessionContext('organization', me, async (c) => { const run = async () => { if (fn) await fn(c, me, req); return { links: await D.forOwner(c, me) }; }; return w ? txn(c, async () => { const r = await run(); await logAccess(c, 'write', 'provincial.biz_queue_link', me); return r; }) : run(); }); });
owner.get('/', odb(null)); owner.post('/:id/decision', odb((c, me, req) => D.linkDecide(c, { org: me }, req.params.id, req.body || {}, `org:${me}`), true)); owner.post('/:id/end', odb((c, me, req) => D.linkEnd(c, { org: me }, req.params.id, req.body || {}, `org:${me}`), true));

const admin = express.Router(); admin.use(requireAuth, requirePlatform); const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
const adb = (fn, w) => AC.route((req) => withSessionContext('platform', req.subject.subjectId, (c) => (w ? txn(c, async () => { const r = await fn(c, req); await logAccess(c, 'write', 'provincial.biz_org', null); return r; }) : fn(c, req))));
admin.get('/', adb((c) => B.admin(c))); admin.put('/orgs/:org', adb((c, req) => B.setOrg(c, req.params.org, req.body || {}, by(req)), true)); admin.post('/requests/:id/decision', adb((c, req) => B.decide(c, req.params.id, req.body || {}, by(req)), true));
for (const [k, f] of [['decision', D.linkDecide], ['end', D.linkEnd]]) admin.post(`/links/:id/${k}`, adb(async (c, req) => { await f(c, { hq: true }, req.params.id, req.body || {}, by(req)); return B.admin(c); }, true));
module.exports = { agent, admin, owner };
