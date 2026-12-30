/**
 * ฝากส่งรายกล่องของเจ้าของคิวรถ (lib/queueParcel.js · db/grant_market_queue_ship_qs1.sql) · mount ที่ /queue-owner
 *   GET /parcels                      งานของทุกคิว: ร้านที่จะนำของมา และของที่รับไว้แล้ว
 *   POST /parcels/load { ids, plate, driver_phone? } · POST /parcels/:id/receive { boxes } | refuse { reason } | arrive { receiver_name } | back { reason } | money { amount? }
 *   GET/PUT /queues/:id/parcel        จุดรับฝาก เวลา และราคาต่อกล่อง (ตั้งราคาได้เฉพาะบัญชีเจ้าของคิว)
 */
const express = require('express');

const { logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const { wrap, txn, ownerDb } = require('../lib/logisticsCommon');
const LS = require('../lib/logisticsStaff');
const QP = require('../lib/queueParcel');

const router = express.Router();
const db = ownerDb(false); const gate = [requireAuth, requireOrganization];
const write = (fn) => wrap((req) => db(req, (c, me) => txn(c, async () => { const r = await fn(c, me, req, req.body || {}, LS.actor(req)); await logAccess(c, 'write', 'market.queue_drop', null); return r; })));
router.get('/parcels', gate, wrap((req) => db(req, async (c, me) => { const r = await QP.work(c, me); await logAccess(c, 'read', 'market.queue_drop', null); return r; })));
router.post('/parcels/load', gate, write(async (c, me, req, b, a) => { await QP.load(c, me, b, a); return QP.work(c, me); }));
router.post('/parcels/:id/:what', gate, write(async (c, me, req, b, a) => { await QP.act(c, me, req.params.id, req.params.what, b, a); return QP.work(c, me); }));
router.get('/queues/:id/parcel', gate, wrap((req) => db(req, (c, me) => QP.setup(c, me, req.params.id))));
router.put('/queues/:id/parcel', gate, write((c, me, req, b, a) => QP.save(c, me, req.params.id, b, a)));
module.exports = router;
