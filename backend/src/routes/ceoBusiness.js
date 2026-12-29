const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganizationOrStaff, requirePlatform } = require('../middleware/auth');
const { txn } = require('../lib/logisticsCommon');
const AC = require('../lib/provincialAccess');
const B = require('../lib/ceoBusiness');

/**
 * บริหารธุรกิจจังหวัดในพอร์ทัล CEO (grant_ceo_business_cb1.sql · lib/ceoBusiness.js) · mount ที่ /agent
 *   GET  /agent/business/context?province&site_id      สิทธิ์ที่ใช้ได้ จุดลงสินค้า คิวในจังหวัด คำขอ และขั้นเริ่มงาน · { enabled: false } = ส่วนกลางยังไม่เปิดให้องค์กรนี้
 *   GET  /agent/business/today?province&site_id&date   งานที่ต้องทำถึงวันที่เลือก (dock)
 *   GET  /agent/business/orders?province&site_id&date&status&cursor   คำสั่งซื้อของรถที่จุด พร้อมยอดขาดและเหตุที่ยังทำต่อไม่ได้ (dock)
 *   GET  /agent/business/checks?province&site_id&state=done           ผลตรวจรับและนับซ้ำ (dock)
 *   GET  /agent/business/trucks?queue_id               รถในคิวขององค์กรตน
 *   POST /agent/business/access-requests { capability: sell|queue, site_id?, reason } · POST .../:id/cancel   (dock_manage) ไม่เปิดสิทธิ์เอง
 * ส่วนกลาง · mount ที่ /admin/provincial/business
 *   GET / · PUT /orgs/:org { enabled } · POST /requests/:id/decision { ok, note }
 */
const agent = express.Router(); agent.use('/business', requireAuth, requireOrganizationOrStaff);
const read = (fn, perm = 'dock') => AC.route((req) => AC.db(req, async (c) => { const org = await AC.agent(c, req, perm); await B.need(c, org); return fn(c, org, req.query, req); }));
const write = (fn, code = 200) => AC.route((req) => AC.db(req, (c) => txn(c, async () => { const org = await AC.agent(c, req, 'dock_manage'); await B.need(c, org); const r = await fn(c, org, req); await logAccess(c, 'write', 'provincial.biz_request', org.org_id); return r; })), code);
agent.get('/business/context', AC.route((req) => AC.db(req, async (c) => B.context(c, await AC.agent(c, req, null), req.query))));
agent.get('/business/today', read(B.today)); agent.get('/business/checks', read(B.checks));
agent.get('/business/orders', read(async (c, org, q) => { const r = await B.orders(c, org, q); await logAccess(c, 'read', 'market.landing', org.org_id); return r; }));
agent.get('/business/trucks', read((c, org, q) => { if (!B.has(org, 'view', 'dock')) AC.fail(403, 'agent_permission_denied'); return B.trucks(c, org, q); }, null));
agent.post('/business/access-requests', write((c, org, req) => B.ask(c, org, req.body || {}), 201)); agent.post('/business/access-requests/:id/cancel', write((c, org, req) => B.cancel(c, org, req.params.id)));

const admin = express.Router(); admin.use(requireAuth, requirePlatform); const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
const adb = (fn, w) => AC.route((req) => withSessionContext('platform', req.subject.subjectId, (c) => (w ? txn(c, async () => { const r = await fn(c, req); await logAccess(c, 'write', 'provincial.biz_org', null); return r; }) : fn(c, req))));
admin.get('/', adb((c) => B.admin(c))); admin.put('/orgs/:org', adb((c, req) => B.setOrg(c, req.params.org, req.body || {}, by(req)), true)); admin.post('/requests/:id/decision', adb((c, req) => B.decide(c, req.params.id, req.body || {}, by(req)), true));
module.exports = { agent, admin };
