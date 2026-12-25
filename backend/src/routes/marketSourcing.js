const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const M = require('../lib/marketCore');
const P = require('../lib/marketSourcing');
const FA = require('../lib/freightAsk');
const DL = require('../lib/marketDeal');
const LR = require('../lib/listReader');
const PI = require('../lib/marketPilot');
const S = require('../lib/marketSale');
const BU = require('./marketBuyer');
const TJ = require('./transportJobs');

/**
 * จัดซื้ออัจฉริยะ ช่วง 1 (grant_market_sourcing_sp1.sql · lib/marketSourcing.js) · mount ที่ /market
 *   GET  /lists · /lists/:id · POST /lists { title, deliver_to, need_by, budget, allow_split, items: [{ name, spec, category_code, qty, unit, unit_kg, sub_ok }] } · PUT /lists/:id { …, revision }
 *   POST /lists/parse { text } → ร่างรายการ (ไม่บันทึก) · /lists/:id/match ผู้ขายของแต่ละรายการ · /items/:item/pick { keys } · /ask { item_ids, hours } · /cancel
 *   POST /lists/:id/plans คิดแผน · /confirm { plan_id, note } กดซ้ำไม่สร้างเพิ่ม · /again หาร้านแทนส่วนที่ร้านไม่รับ
 *   POST /lists/:id/loads { at, sale_ids, note } นัดเก็บของ · /loads/:load/preview · /loads/:load/call { pricing_mode, bid_hours, payment_method } · /loads/:load/drop { sale_ids }
 *   ช่วง 2 (grant_market_sourcing_sp2.sql): POST /lists/:id/items/:item/deal { key, qty, price, note } ต่อราคากับร้าน · /deals/:deal { action: accept|offer|cancel, price, note } · /reprice { plan_id } ใช้ราคาปัจจุบัน
 *        /freight { plan_id, truck, minutes, note } ขอราคาขนส่ง · /freight/:ask/counter { offer_id, price, note } | choose { offer_id } | unchoose | cancel · /loads/:load/open ให้รถอื่นรับแทนคิวที่หารถไม่ได้
 *        pricing_mode: agreed = เรียกรถที่ตกลงราคาไว้
 *   ทีมงาน (/admin/market/sourcing): GET / · PUT / { sourcing_open, plan_max_sites, sourcing_pilot }
 *   ช่วง 4 นำร่องทีละกลุ่ม (lib/marketPilot.js): GET|POST /pilots { name, origins, dests, note } · GET|PUT /pilots/:id · POST /pilots/:id/open|pause|end · /checks/:key { state: ok|fail|'', note } · GET /pilots/:id/search?q= · POST /pilots/:id/buyers { type, id } · /buyers/remove
 */
const { bad, num } = M;
const buyer = express.Router(); buyer.use(requireAuth);
const open = (fn) => async (c, me, req, b) => { await P.needOpen(c, me); return fn(c, me, req, b); };
buyer.get('/lists', BU.read(async (c, me) => ({ lists: await P.lists(c, me) })));
buyer.get('/lists/:id', BU.read((c, me, req) => P.view(c, me, req.params.id)));
buyer.post('/lists/parse', BU.read(open(async (c, me, req) => ({ items: P.parse((req.body || {}).text) }))));
// ช่วง 3: รูปหรือเสียง → ข้อความ (ไม่บันทึก) ให้ผู้ซื้อตรวจในกล่องเดียวกับข้อความจาก LINE
buyer.post('/lists/read', wrap(async (req) => { await BU.db(req, (c, me) => P.needOpen(c, me)); return { text: await LR.read((fn) => BU.db(req, fn, true), req.body || {}) }; }));
buyer.post('/lists', BU.write(open(async (c, me, req, b) => P.view(c, me, await P.save(c, me, null, b))), 201));
buyer.put('/lists/:id', BU.write(open(async (c, me, req, b) => P.view(c, me, await P.save(c, me, req.params.id, b)))));
buyer.post('/lists/:id/match', BU.read(open((c, me, req) => P.match(c, me, req.params.id))));
const act = (path, fn, needOpen = true) => { const run = async (c, me, req, b) => { const x = await fn(c, me, req.params.id, b, req); return { ...(await P.view(c, me, req.params.id)), ...(x || {}) }; }; buyer.post(`/lists/:id${path}`, BU.write(needOpen ? open(run) : run)); };
act('/items/:item/pick', async (c, me, id, b, req) => { await P.pick(c, me, id, req.params.item, b); });
act('/items/:item/deal', async (c, me, id, b, req) => { await P.haggle(c, me, id, req.params.item, b, S.buyerActor(me)); });
act('/deals/:deal', async (c, me, id, b, req) => { await P.listOf(c, me, id); await DL.byBuyer(c, me, req.params.deal, b, S.buyerActor(me)); });
act('/reprice', async (c, me, id, b) => ({ changed: (await P.reprice(c, me, id, b)).changed }));
act('/freight', (c, me, id, b) => P.askFreight(c, me, id, b));
const onAsk = (path, fn) => act(`/freight/:ask/${path}`, async (c, me, id, b, req) => { await P.onAsk(c, me, id, req.params.ask, (a) => fn(c, a, b)); });
onAsk('counter', FA.counter); onAsk('choose', FA.choose); onAsk('unchoose', FA.unchoose); onAsk('cancel', (c, a) => { if (!['open', 'chosen'].includes(a.status)) M.fail(409, 'ask_closed'); return FA.shut(c, a, 'buyer_closed'); });
act('/ask', async (c, me, id, b) => ({ rfqs: await P.ask(c, me, id, b) }));
act('/plans', async (c, me, id) => { const r = await P.plans(c, me, id); return { problems: r.problems, tried: r.tried }; });
act('/confirm', async (c, me, id, b) => ({ repeat: (await P.confirm(c, me, id, b)).repeat }));
act('/cancel', (c, me, id) => P.cancel(c, me, id), false);
buyer.post('/lists/:id/again', BU.write(open(async (c, me, req) => P.view(c, me, await P.again(c, me, req.params.id))), 201));
// ซื้อแล้วต้องจัดรถต่อได้ แม้ทีมงานปิดเมนูรายการซื้อภายหลัง
act('/loads', (c, me, id, b) => P.book(c, me, id, b), false);
act('/loads/:load/call', async (c, me, id, b, req) => { await P.call(c, me, id, req.params.load, b, TJ.requesterOf(req)); }, false);
act('/loads/:load/open', (c, me, id, b, req) => P.openLoad(c, me, id, req.params.load), false);
act('/loads/:load/drop', (c, me, id, b, req) => P.drop(c, me, id, req.params.load, b), false);
buyer.post('/lists/:id/loads/:load/preview', BU.write((c, me, req) => P.preview(c, me, req.params.id, req.params.load)));

// ------------------------------------------------------------------ ทีมงาน
const admin = express.Router(); admin.use(requireAuth, requirePlatform);
const db = (req, fn, tx) => withSessionContext('platform', req.subject.subjectId, (c) => (tx ? txn(c, () => fn(c)) : fn(c)));
const state = async (c) => ({ ...(await P.setting(c)), ...(await LR.report(c)), ...(await c.query(`SELECT count(*) FILTER (WHERE status <> 'cancelled')::int AS lists, count(*) FILTER (WHERE status = 'ordered')::int AS ordered, (SELECT count(*)::int FROM market.sale WHERE buy_list_id IS NOT NULL) AS orders, (SELECT count(*)::int FROM market.ship_round r JOIN market.ship_load l USING (round_id) WHERE r.buy_list_id IS NOT NULL AND l.job_id IS NOT NULL) AS trucks FROM market.buy_list`)).rows[0] });
admin.get('/', wrap((req) => db(req, state)));
admin.put('/', wrap((req) => db(req, async (c) => {
  const b = req.body || {}; if (typeof b.sourcing_open !== 'boolean') bad('sourcing_open'); if (b.sourcing_pilot !== undefined && typeof b.sourcing_pilot !== 'boolean') bad('sourcing_pilot'); const by = req.admin ? req.admin.displayName || req.admin.email : 'platform';
  await LR.saveSetting(c, b); if (b.freight_hold_minutes !== undefined && await FA.ready(c)) await c.query('UPDATE market.setting SET freight_hold_minutes = $1 WHERE id = 1', [num(b.freight_hold_minutes, 'freight_hold_minutes', { min: 10, max: 1440, dp: 0 })]);
  await c.query('UPDATE market.setting SET sourcing_open = $1, plan_max_sites = $2, updated_by = $3, updated_at = now() WHERE id = 1', [b.sourcing_open, num(b.plan_max_sites, 'plan_max_sites', { min: 1, max: 6, dp: 0 }), by]); if (b.sourcing_pilot !== undefined && await PI.ready(c)) await c.query('UPDATE market.setting SET sourcing_pilot = $1 WHERE id = 1', [b.sourcing_pilot]); await M.log(c, { subject: 'setting', id: 'sourcing', action: 'updated', detail: { name: 'จัดซื้ออัจฉริยะ', open: b.sourcing_open, pilot: b.sourcing_pilot }, actor: by }); await logAccess(c, 'write', 'market', null); return state(c);
}, true)));
// นำร่องทีละกลุ่ม
const byOf = (req) => (req.admin ? req.admin.displayName || req.admin.email : 'platform');
const pilots = async (c) => ({ pilots: await PI.list(c), setting: await P.setting(c) });
admin.get('/pilots', wrap((req) => db(req, async (c) => ((await PI.ready(c)) ? pilots(c) : M.fail(503, 'not_ready_yet')))));
admin.get('/pilots/:id', wrap((req) => db(req, (c) => PI.view(c, req.params.id))));
admin.get('/pilots/:id/search', wrap((req) => db(req, async (c) => ({ buyers: await PI.search(c, req.params.id, req.query.q) }))));
const change = (verb, path, fn, code) => admin[verb](`/pilots${path}`, wrap((req) => db(req, async (c) => { const id = await fn(c, req.params, req.body || {}, byOf(req)); await logAccess(c, 'write', 'market', null); return PI.view(c, id || req.params.id); }, true), code));
change('post', '', (c, p, b, by) => PI.save(c, null, b, by), 201); change('put', '/:id', (c, p, b, by) => PI.save(c, p.id, b, by));
for (const a of ['open', 'pause', 'end']) change('post', `/:id/${a}`, (c, p, b, by) => PI.step(c, p.id, a, by));
change('post', '/:id/checks/:key', (c, p, b, by) => PI.check(c, p.id, p.key, b, by)); change('post', '/:id/buyers', (c, p, b, by) => PI.addBuyer(c, p.id, b, by)); change('post', '/:id/buyers/remove', (c, p, b, by) => PI.dropBuyer(c, p.id, b, by));
module.exports = { buyer, admin };
