const express = require('express');

const { withSessionContext, withServiceRole, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const D = require('../lib/accountDelete');

/**
 * ลบบัญชีผู้ใช้ (lib/accountDelete.js · grant_account_delete_ad1.sql)
 *   เจ้าของบัญชี · mount ที่ /membership/account-deletion   GET / · POST / { scope: this | all, reason, confirm } · POST /cancel
 *   ส่วนกลาง · mount ที่ /admin/account-deletions   GET / · POST /:id/hold { note } · POST /:id/erase { confirm, checked, keep_name }
 */
const router = express.Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, requireAuth);
const mine = (req, fn) => withServiceRole((c) => txn(c, () => fn(c, { type: req.subject.subjectType, id: req.subject.subjectId })));
router.get('/', wrap((req) => mine(req, D.view)));
router.post('/', wrap((req) => mine(req, (c, me) => D.ask(c, me, req.body || {})), 201));
router.post('/cancel', wrap((req) => mine(req, D.cancel)));

const admin = express.Router();
admin.use(requireAuth, requirePlatform);
const who = (req) => (req.admin ? req.admin.displayName || req.admin.email : 'platform');
const team = (req, act, fn) => withSessionContext('platform', req.subject.subjectId, (c) => txn(c, async () => { const r = await fn(c); await logAccess(c, act, 'membership.delete_request', null); return r; }));
admin.get('/', wrap((req) => team(req, 'read', (c) => D.list(c))));
admin.post('/:id/hold', wrap((req) => team(req, 'write', (c) => D.hold(c, req.params.id, req.body || {}))));
admin.post('/:id/erase', wrap((req) => team(req, 'write', (c) => D.erase(c, req.params.id, req.body || {}, who(req)))));

module.exports = { router, admin };
