const express = require('express');

const { withServiceRole } = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const P = require('../lib/marketSourcing');
const SH = require('../lib/myShop');
const SO = require('../lib/shopOrder');
const SP = require('../lib/shopShip');
const sms = require('../lib/sms');
const BU = require('./marketBuyer');

/**
 * ร้านประจำของฉัน ช่วง 1 (lib/myShop.js · grant_market_my_shop_ms1.sql) · mount ที่ /market
 *   GET  /my-shops · /my-shops/status · POST /my-shops { name, phone, province, goods, note } หรือ { org_id } ร้านที่เคยซื้อ · PUT /my-shops/:id { …, version } · POST /my-shops/:id/archive { back }
 *   GET  /shop-asks · /shop-asks/:id · POST /shop-asks { request_id, title, province, need_by, reply_hours, contact_phone, note, items: [{ name, spec, qty, unit }], to: [{ shop_id, items?: [ลำดับ] }] } · PUT /shop-asks/:id { …, version } (ก่อนส่ง)
 *   POST /shop-asks/parse { text } → ร่างรายการ ไม่บันทึก · /shop-asks/:id/share { to_id, via } → token (ครั้งเดียว) · /revoke { to_id } · /close · /seen
 * ช่วง 2 (lib/shopOrder.js · lib/shopShip.js · grant_market_my_shop_ms2.sql)
 *   POST /shop-asks/:id/order { to_id, rev, lines?: [{ line_id, qty }], carry, contact_name, contact_phone, address, note, request_id } · GET /shop-orders · /shop-orders/:id · POST /shop-orders/:id/share { via } | track | cancel { reason, version } | answer { accept, version } | done { problem?, version }
 *   GET /shop-ships · /shop-ships/queues?province= · POST /shop-ships { request_id, queue_ids, order_ids, pickup, receiver_*, province, due_from, due_to, note } · /shop-ships/:id/cancel | book { version }
 *   ร้าน · mount ที่ /shop-order: POST /view { token } · /code { token } ส่งรหัสไปเบอร์ร้าน · /confirm { token, version, code | account, name, ready_at, boxes, kg, temp, terms } · /decline { reason, version } · /change { lines, ready_at, boxes, kg, reason, version }
 * ร้าน (ไม่ต้องมีบัญชี) · mount ที่ /shop-quote — ส่ง token ใน body จึงไม่ติดใน log ของเซิร์ฟเวอร์
 *   POST /view { token } · /reply { token, request_id, rev, lines: [{ line_id, unit_price, qty?, sub_name? }], deliver, place, freight, vat_extra, ready_at, valid_hours, reply_name, note, files } · /decline { token, request_id, rev, note, stop }
 */
const { fail } = require('../lib/marketCore');

const buyer = express.Router(); buyer.use(['/my-shops', '/shop-asks', '/shop-orders', '/shop-ships'], requireAuth);
buyer.get('/my-shops', BU.read((c, me) => SH.shops(c, me)));
buyer.get('/my-shops/status', BU.read(async (c, me) => ({ buyer: { type: me.type, name: me.name }, my_shop: await SH.status(c, me) }))); // สมาชิกทั่วไปที่ยังไม่เปิดซื้อของเข้าบ้านใช้เมนูนี้ได้
buyer.post('/my-shops', BU.write(async (c, me, req, b) => ({ shop_id: await SH.addShop(c, me, b), ...(await SH.shops(c, me)) }), 201));
buyer.put('/my-shops/:id', BU.write(async (c, me, req, b) => { await SH.editShop(c, me, req.params.id, b); return SH.shops(c, me); }));
buyer.post('/my-shops/:id/archive', BU.write(async (c, me, req, b) => { await SH.archive(c, me, req.params.id, b.back); return SH.shops(c, me); }));
buyer.post('/my-shops/:id/refer', BU.write(async (c, me, req, b) => { await SH.refer(c, me, req.params.id, b); return SH.shops(c, me); }));
buyer.get('/shop-asks', BU.read((c, me) => SH.asks(c, me)));
buyer.post('/shop-asks/parse', BU.read(async (c, me, req) => ({ items: P.parse((req.body || {}).text) })));
buyer.get('/shop-asks/:id', BU.read((c, me, req) => SH.view(c, me, req.params.id)));
buyer.post('/shop-asks', BU.write(async (c, me, req, b) => SH.view(c, me, await SH.saveAsk(c, me, null, b)), 201));
buyer.put('/shop-asks/:id', BU.write(async (c, me, req, b) => SH.view(c, me, await SH.saveAsk(c, me, req.params.id, b))));
for (const k of ['share', 'revoke', 'close', 'seen']) buyer.post(`/shop-asks/:id/${k}`, BU.write(async (c, me, req, b) => (await SH[k](c, me, req.params.id, b)) || { ok: true }));

// ช่วง 2: คำสั่งซื้อและรวมขนส่ง
buyer.post('/shop-asks/:id/order', BU.write(async (c, me, req, b) => SO.view(c, me, await SO.place(c, me, req.params.id, b)), 201));
buyer.get('/shop-orders', BU.read((c, me) => SO.list(c, me)));
buyer.get('/shop-orders/:id', BU.read((c, me, req) => SO.view(c, me, req.params.id)));
buyer.post('/shop-orders/:id/share', BU.write((c, me, req, b) => SO.share(c, me, req.params.id, b)));
buyer.post('/shop-orders/:id/track', BU.write((c, me, req) => SP.track(c, me, req.params.id)));
buyer.post('/shop-orders/:id/:what', BU.write(async (c, me, req, b) => { await SO.act(c, me, req.params.id, req.params.what, b); return SO.view(c, me, req.params.id); }));
buyer.get('/shop-ships', BU.read((c, me) => SP.list(c, me)));
buyer.get('/shop-ships/queues', BU.read((c, me, req) => SP.queues(c, me, req.query.province)));
buyer.post('/shop-ships', BU.write(async (c, me, req, b) => { await SP.ask(c, me, b); return SP.list(c, me); }, 201));
buyer.post('/shop-ships/:id/cancel', BU.write(async (c, me, req) => { await SP.cancel(c, me, req.params.id); return SP.list(c, me); }));
buyer.post('/shop-ships/:id/book', BU.write(async (c, me, req, b) => { await SP.book(c, me, req.params.id, b); return SP.list(c, me); }));

const guest = express.Router(); const pub = (fn) => [(req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }); next(); }, wrap((req) => withServiceRole((c) => txn(c, () => fn(c, (req.body || {}).token, req.body || {}))))];
guest.post('/view', ...pub((c, t) => SH.guest(c, t)));
guest.post('/reply', ...pub(async (c, t, b) => { await SH.reply(c, t, b, false); return SH.guest(c, t); }));
guest.post('/decline', ...pub(async (c, t, b) => { await SH.reply(c, t, b, true); return SH.guest(c, t); }));
// ร้านเปิดใบสั่งซื้อจากลิงก์ · ลิงก์อย่างเดียวยืนยันไม่ได้ ต้องมีรหัส SMS หรือบัญชีที่ผูกเบอร์เดียวกัน
const order = express.Router(); const run = (fn) => withServiceRole((c) => txn(c, () => fn(c)));
order.post('/view', ...pub((c, t) => SO.guest(c, t)));
order.post('/code', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, wrap(async (req) => {
  const { after, ...out } = await run((c) => SO.askCode(c, (req.body || {}).token));
  try { await sms.send(after.phone, after.body); } catch (e) { console.error('[shop-order-sms]', e.message); await run((c) => SO.smsFailed(c, after.sms_id)); fail(502, 'sms_send_failed'); } return out;
}));
order.post('/confirm', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, wrap(async (req) => { const b = req.body || {}; const r = await run((c) => SO.confirm(c, b.token, b, req.get('authorization'))); if (r.wrong) fail(400, 'wrong_code', { left: r.left }); return run((c) => SO.guest(c, b.token)); }));
for (const k of ['decline', 'change']) order.post(`/${k}`, ...pub(async (c, t, b) => { await SO[k](c, t, b); return SO.guest(c, t); }));
// ร้านตอบลิงก์ชวนของ CEO: ให้ติดต่อได้หรือไม่ (lib/originSeller.js)
const OS = require('../lib/originSeller'); const invite = express.Router();
invite.post('/view', ...pub((c, t) => OS.guest(c, t)));
invite.post('/reply', ...pub(async (c, t, b) => { await OS.reply(c, t, b); return OS.guest(c, t); }));
module.exports = { buyer, guest, order, invite };
