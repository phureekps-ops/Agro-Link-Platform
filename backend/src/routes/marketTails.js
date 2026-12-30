const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization, requirePlatform } = require('../middleware/auth');
const { wrap } = require('../lib/logisticsCommon');
const objectStorage = require('../lib/storage');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const T = require('../lib/marketTail');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const LD = require('../lib/marketLanding');
const CT = require('../lib/marketContainer');
const ST = require('../lib/marketSite');
const { needOwner, db, read, write, branchOf } = require('../lib/marketSession');

/**
 * เปิดท้ายตู้ ช่วง 4 (grant_market_tail_mk4.sql) · ฝั่งร้าน mount ที่ /market-seller ต่อจาก routes/marketRounds.js (ผ่าน marketStaff.gate แล้ว)
 *   GET  /tails?state=done · /tails/jobs (งานรถตู้ที่ผูกได้) · /tails/:id · /tails/:id/files/:file
 *   POST /tails · PUT /tails/:id · POST /tails/:id/publish | remove | eta { eta, reason } | arrive { temp_c, power_ok, plug }
 *        | open { seal_found, temp_c, file_ids, lines: [{ tail_line_id, actual_qty, damaged_qty, expires_on }], note } | lines/:line/recount
 *        | temp { temp_c } | pause { reason } | resume { temp_c, note } | close { lines: [{ tail_line_id, to: stock|waste, note }] } | returned { receipt_no, file_ids }
 *   GET /landing-sites จุดลงสินค้าที่มีทีมช่วย · POST/PUT /tails ส่ง landing: { site_id, driver_phone?, note? } | null (lib/marketLanding.js)
 *   เฉพาะเจ้าของร้าน: extend { hours, reason, temp_c } · cancel { reason }
 *   ช่วง 3: offers { whole_off, lot_off } · flash { lines: [{ tail_line_id, price }], hours } · groups { product_ids, province_code, steps: [{ qty, off }], close_at } · groups/:g/close · sites { from, own_cost, customs_ok } เทียบจุดเปิดท้าย · site { hub_id }
 *   admin (/admin/market/tails): GET /board ภาพรวมตลาด (ไม่มีราคาและชื่อร้าน) · GET /?state= · GET /:id  ดูอย่างเดียว
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);
const { fail, str, isUuid } = M;
const view = async (c, me, x, id) => LD.forSeller(c, await T.view(c, await T.tailOf(c, me, x, id, false)));
const owners = (me, req) => [{ type: 'organization', id: me }, ...(req.actingStaff ? [{ type: 'organization_member', id: req.actingStaff.memberId }] : [])];

router.get('/tails', read(async (c, me, x, req) => ({ tails: await T.list(c, me, x, str(req.query.state)) })));
router.get('/landing-sites', read(async (c) => ({ sites: await LD.open(c) })));
router.get('/tails/jobs', read(async (c, me) => ({ jobs: await T.jobs(c, me) })));
router.get('/tails/:id', read(async (c, me, x, req) => { const v = await view(c, me, x, req.params.id); await logAccess(c, 'read', 'market.tail', v.tail_id); return v; }));
router.post('/tails', write(async (c, me, x, req, b) => { const id = await T.create(c, me, x, await LD.prep(c, b), { branchOf }); await LD.choose(c, id, b, x.actor); if (b.publish === true) { await T.publish(c, me, x, id); await LD.announce(c, id); } return view(c, me, x, id); }, 201)); // publish: true = สร้างและประกาศในธุรกรรมเดียว (หน้าประกาศของเข้าวันนี้)
router.put('/tails/:id', write(async (c, me, x, req, b) => { await T.edit(c, me, x, req.params.id, await LD.prep(c, b, req.params.id), { branchOf }); await LD.choose(c, req.params.id, b, x.actor); return view(c, me, x, req.params.id); }));
const act = (path, fn, { owner = false } = {}) => router.post(`/tails/:id/${path}`, write(async (c, me, x, req, b) => { if (owner) needOwner(req); const extra = await fn(c, me, x, req.params.id, b, req); return { ...(await view(c, me, x, req.params.id)), ...(extra && typeof extra === 'object' ? extra : {}) }; }));
act('publish', async (c, me, x, id) => { await T.publish(c, me, x, id); await LD.announce(c, id); });
// จัดซื้ออัจฉริยะ ช่วง 3: ซื้อทั้งตู้ ยกล็อต เร่งระบาย รวมซื้อ และเทียบจุดเปิดท้าย
act('offers', (c, me, x, id, b) => CT.offers(c, me, x, id, b));
act('flash', (c, me, x, id, b) => CT.flash(c, me, x, id, b));
act('groups', (c, me, x, id, b) => CT.openGroup(c, me, x, id, b));
act('groups/:g/close', (c, me, x, id, b, req) => CT.closeNow(c, me, x, id, req.params.g));
act('sites', async (c, me, x, id, b) => ({ compare: await ST.compare(c, me, x, id, b) }));
act('site', (c, me, x, id, b) => ST.choose(c, me, x, id, b));
act('remove', (c, me, x, id) => T.remove(c, me, x, id));
act('eta', async (c, me, x, id, b) => { const r = await T.setEta(c, me, x, id, b); await LD.changed(c, id, 'รถเปลี่ยนเวลาถึง', (t, when) => `เป็น ${when(t.eta)}`); return r; });
act('arrive', (c, me, x, id, b) => T.arrive(c, me, x, id, b));
act('open', (c, me, x, id, b, req) => T.openUp(c, me, x, id, b, owners(me, req)));
act('lines/:line/recount', async (c, me, x, id, b, req) => { await T.recount(c, me, x, id, req.params.line, b, owners(me, req)); await LD.dropGrade(c, req.params.line); });
act('temp', (c, me, x, id, b) => T.reading(c, me, x, id, b));
act('pause', (c, me, x, id, b) => T.pause(c, me, x, id, b));
act('resume', (c, me, x, id, b) => T.resume(c, me, x, id, b));
act('close', (c, me, x, id, b) => T.close(c, me, x, id, b));
act('returned', (c, me, x, id, b, req) => T.returned(c, me, x, id, b, owners(me, req)));
act('extend', (c, me, x, id, b) => T.extend(c, me, x, id, b), { owner: true });
act('cancel', async (c, me, x, id, b) => { await T.cancel(c, me, x, id, b); await LD.changed(c, id, 'ผู้ขายยกเลิกคันนี้', (t) => t.cancel_reason); }, { owner: true });
router.get('/tails/:id/files/:file', async (req, res, next) => {
  try { const f = await db(req, async (c, me, x) => { await T.tailOf(c, me, x, req.params.id, false); return T.fileOf(c, req.params.id, req.params.file, ['open', 'recount', 'return']); }); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});

const admin = express.Router(); admin.use(requireAuth, requirePlatform);
const team = (fn) => wrap((req) => withSessionContext('platform', req.subject.subjectId, (c) => fn(c, req)));
admin.get('/', team(async (c, req) => ({ tails: await T.listAll(c, str(req.query.state)) })));
admin.get('/board', team(async (c, req) => { const p = str(req.query.province); if (p && !TH_PROVINCE_NAME[p]) M.bad('province'); return ST.board(c, p ? [p] : null); }));
admin.get('/:id', team(async (c, req) => { const t = isUuid(req.params.id) ? (await c.query(`SELECT * FROM market.tail WHERE tail_id = $1 AND status <> 'draft'`, [req.params.id])).rows[0] : null; if (!t) fail(404, 'tail_not_found'); await logAccess(c, 'read', 'market.tail', t.tail_id); return { ...(await LD.forSeller(c, await T.view(c, t))), can: {} }; }));
module.exports = { router, admin };
