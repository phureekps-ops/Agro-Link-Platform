const express = require('express');

const { logAccess } = require('../db/pool');
const { requireAuth, requireOrganizationOrStaff } = require('../middleware/auth');
const objectStorage = require('../lib/storage');
const { txn } = require('../lib/logisticsCommon');
const { again, sendFile } = require('../lib/marketSale');
const PV = require('../lib/provincial');
const AC = require('../lib/provincialAccess');
const L = require('../lib/marketLanding');
const ST = require('../lib/marketSite');

/**
 * ศูนย์ลงสินค้า ฝั่งทีมของ CEO จังหวัด (grant_market_landing_ld1.sql · lib/marketLanding.js) · mount ที่ /agent
 *   GET  /agent/landing?state=done             จุดลงสินค้าของตน + รถทุกคันที่ผู้ขายเลือกให้ช่วย (ไม่มีราคา)
 *   POST /agent/landing/sites · PUT /agent/landing/sites/:id   เปิด/แก้จุดลงสินค้า และกำหนดผู้ประสานงาน { member_ids } (เจ้าของและผู้จัดการ)
 *   GET  /agent/landing/:tail · /:tail/files/:file
 *   POST /agent/landing/:tail/accept { spot?, member_id? } | decline { reason } | assign | arrive | open { lines: [{ tail_line_id, actual_qty, damaged_qty, expires_on, grades }], file_ids, … }
 *        | lines/:line/recount | temp | pause | orders/:sale/hand { lines, receiver, receiver_phone?, vehicle?, file_ids? }
 */
const router = express.Router(); router.use('/landing', requireAuth, requireOrganizationOrStaff);
const read = (fn, perm = 'dock') => AC.route((req) => AC.db(req, async (c) => { const org = await AC.agent(c, req, perm); if (!(await L.ready(c))) return AC.fail(503, 'landing_not_ready'); return fn(c, org, req); }));
const write = (fn, { perm = 'dock', code = 200 } = {}) => AC.route((req) => again(() => AC.db(req, (c) => txn(c, async () => { const org = await AC.agent(c, req, perm); if (!(await L.ready(c))) AC.fail(503, 'landing_not_ready'); const r = await fn(c, org, req, req.body || {}); await logAccess(c, 'write', 'market.landing', org.org_id); return r; }))), code);
const lands = async (c, org) => (await PV.territories(c, org.org_id)).filter((t) => PV.LIVE.includes(t.status));

router.get('/landing', AC.route((req) => AC.db(req, async (c) => {
  const org = await AC.agent(c, req, 'dock'); if (!(await L.ready(c))) return { ready: false };
  const manage = org.me.perms.includes('dock_manage'); const done = PV.str(req.query.state) === 'done';
  return { ready: true, sites: await L.sites(c, org), landings: await L.list(c, org, done ? 'done' : 'now'), dockers: manage ? await L.team(c, org) : [], provinces: manage ? (await lands(c, org)).map((t) => ({ province_code: t.province_code, province_name_th: t.province_name_th })) : [], can: { manage } };
})));
/** ภาพรวมตลาดของจังหวัดที่ดูแล: จำนวนตู้ ของตามชนิด ลาน และรถพร้อม — ไม่มีราคา ชื่อร้าน หรือชื่อผู้ซื้อ */
router.get('/wholesale-stalls', requireAuth, requireOrganizationOrStaff, AC.route((req) => AC.db(req, async (c) => {
  const { t } = await AC.scope(c, req, 'view');
  const rows = (await c.query(`SELECT b.name,w.market_name,w.building,w.stall_no,w.trade_mode,w.product_group,w.district_code,
    to_char(b.open_from,'HH24:MI') AS opens,to_char(b.open_to,'HH24:MI') AS closes
    FROM provincial.wholesale_stall w JOIN market.branch b USING(branch_id)
    WHERE b.province_code=$1 AND b.kind='shop' AND b.status='active' AND w.listed
    ORDER BY w.market_name,w.building,w.stall_no,b.name`,[t.province_code])).rows;
  return { rows };
})));
router.get('/market-board', requireAuth, requireOrganizationOrStaff, AC.route((req) => AC.db(req, async (c) => { const { t } = await AC.scope(c, req, 'view'); return ST.board(c, [t.province_code]); })));
router.post('/landing/sites', write(async (c, org, req, b) => ({ sites: await L.saveSite(c, org, null, b, await lands(c, org)) }), { perm: 'dock_manage', code: 201 }));
router.put('/landing/sites/:id', write(async (c, org, req, b) => ({ sites: await L.saveSite(c, org, req.params.id, b, await lands(c, org)) }), { perm: 'dock_manage' }));
router.get('/landing/:tail', read(async (c, org, req) => { const v = await L.view(c, org, req.params.tail); await logAccess(c, 'read', 'market.landing', v.landing_id); return v; }));
router.get('/landing/:tail/files/:file', async (req, res, next) => {
  try { const f = await AC.db(req, async (c) => L.fileOf(c, await AC.agent(c, req, 'dock'), req.params.tail, req.params.file)); return sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});
const act = (path, key, arg) => router.post(`/landing/:tail/${path}`, write(async (c, org, req, b) => { await L.act[key](c, org, req.params.tail, b, arg && req.params[arg]); return key === 'decline' ? { ok: true } : L.view(c, org, req.params.tail); }));
for (const k of ['accept', 'decline', 'assign', 'arrive', 'open', 'temp', 'pause']) act(k, k);
act('lines/:line/recount', 'recount', 'line'); act('orders/:sale/hand', 'hand', 'sale');

module.exports = router;
