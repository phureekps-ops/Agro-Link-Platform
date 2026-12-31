const express = require('express');

const { requireAuth, requireOrganization } = require('../middleware/auth');
const M = require('../lib/marketCore');
const P = require('../lib/storePick');
const { needOwner, read, write, branchOf } = require('../lib/marketSession');

/**
 * ร้านค้า: ตำแหน่งเก็บและใบหยิบ (lib/storePick.js · grant_market_store_cs3.sql) · mount ที่ /market-seller (ผ่าน marketStaff.gate แล้ว)
 *   GET  /pick?branch_id=              งานหยิบของสาขา · ของรอคืน · จำนวนล็อตที่ยังไม่ระบุช่อง
 *   GET  /pick/orders/:id              ใบหยิบ · POST …/scan { lot_id | code, qty, bin_id?, line_id?, reason?, request_id } · …/undo · …/short { line_id, lot_id, qty, reason } · …/refill
 *   POST /pick/back { line_id, lot_id, ok_qty, bad_qty, bin_id?, reason?, request_id }
 *   GET  /bins?branch_id= · /bins/loose · /bins/find?code= · /bins/labels · /bins/lots/:id/label
 *   POST /bins/move { lot_id, from_bin?, to_bin?, qty, sure?, request_id }     พนักงานสต๊อกทำได้
 *   POST /bins { branch_id, codes, room, temp_c } · PUT /bins/:id              ผู้จัดการสาขาและเจ้าของร้าน · PUT /bins/rule { branch_id, required } เจ้าของร้าน
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);
const { str, isUuid, bad } = M; const at = (c, me, x, req) => branchOf(c, me, x, req.query.branch_id || (req.body || {}).branch_id);
const all = async (c, me, x, b) => ({ ...(await P.bins(c, me, x, b)), loose: await P.loose(c, me, x, b) });

router.get('/pick', read(async (c, me, x, req) => P.board(c, me, x, await at(c, me, x, req))));
router.get('/pick/orders/:id', read((c, me, x, req) => P.sheet(c, me, x, req.params.id)));
const act = (path, fn) => router.post(`/pick/orders/:id${path}`, write(async (c, me, x, req, b) => { const extra = await fn(c, me, x, req.params.id, b); return { ...(await P.sheet(c, me, x, req.params.id)), ...(extra === undefined ? {} : { lack: extra }) }; }));
act('/scan', (c, me, x, id, b) => P.scan(c, me, x, id, b, (s) => ({ branch_id: s.branch_id })));
act('/undo', (c, me, x, id, b) => P.undo(c, me, x, id, b));
act('/short', (c, me, x, id, b) => P.short(c, me, x, id, b));
act('/refill', (c, me, x, id) => P.refill(c, me, x, id));
router.post('/pick/back', write(async (c, me, x, req, b) => P.board(c, me, x, { branch_id: await P.back(c, me, x, b) })));

router.get('/bins', read(async (c, me, x, req) => all(c, me, x, await at(c, me, x, req))));
router.get('/bins/find', read(async (c, me, x, req) => P.find(c, me, x, req.query.code, await at(c, me, x, req))));
router.get('/bins/labels', read(async (c, me, x, req) => { const ids = str(req.query.ids) ? str(req.query.ids).split(',') : null; if (ids && ids.some((i) => !isUuid(i))) bad('ids'); return { labels: await P.binLabels(c, me, x, await at(c, me, x, req), ids) }; }));
router.get('/bins/lots/:id/label', read((c, me, x, req) => P.lotLabel(c, me, x, req.params.id)));
router.post('/bins', write(async (c, me, x, req, b) => { const br = await at(c, me, x, req); const r = await P.addBins(c, me, x, b, br); return { ...(await all(c, me, x, br)), ...r }; }));
router.post('/bins/move', write(async (c, me, x, req, b) => all(c, me, x, { branch_id: await P.moveBin(c, me, x, b) })));
router.put('/bins/rule', write(async (c, me, x, req, b) => { needOwner(req); const br = await at(c, me, x, req); await P.setRule(c, me, x, br, b.required); return all(c, me, x, br); }));
router.put('/bins/:id', write(async (c, me, x, req, b) => all(c, me, x, { branch_id: await P.editBin(c, me, x, req.params.id, b) })));

module.exports = router;
