const express = require('express');

const { withServiceRole } = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const P = require('../lib/marketSourcing');
const SH = require('../lib/myShop');
const BU = require('./marketBuyer');

/**
 * ร้านประจำของฉัน ช่วง 1 (lib/myShop.js · grant_market_my_shop_ms1.sql) · mount ที่ /market
 *   GET  /my-shops · /my-shops/status · POST /my-shops { name, phone, province, goods, note } หรือ { org_id } ร้านที่เคยซื้อ · PUT /my-shops/:id { …, version } · POST /my-shops/:id/archive { back }
 *   GET  /shop-asks · /shop-asks/:id · POST /shop-asks { request_id, title, province, need_by, reply_hours, contact_phone, note, items: [{ name, spec, qty, unit }], to: [{ shop_id, items?: [ลำดับ] }] } · PUT /shop-asks/:id { …, version } (ก่อนส่ง)
 *   POST /shop-asks/parse { text } → ร่างรายการ ไม่บันทึก · /shop-asks/:id/share { to_id, via } → token (ครั้งเดียว) · /revoke { to_id } · /close · /seen
 * ร้าน (ไม่ต้องมีบัญชี) · mount ที่ /shop-quote — ส่ง token ใน body จึงไม่ติดใน log ของเซิร์ฟเวอร์
 *   POST /view { token } · /reply { token, request_id, rev, lines: [{ line_id, unit_price, qty?, sub_name? }], deliver, place, freight, vat_extra, ready_at, valid_hours, reply_name, note, files } · /decline { token, request_id, rev, note, stop }
 */
const buyer = express.Router(); buyer.use(['/my-shops', '/shop-asks'], requireAuth);
buyer.get('/my-shops', BU.read((c, me) => SH.shops(c, me)));
buyer.get('/my-shops/status', BU.read(async (c, me) => ({ buyer: { type: me.type, name: me.name }, my_shop: await SH.status(c, me) }))); // สมาชิกทั่วไปที่ยังไม่เปิดซื้อของเข้าบ้านใช้เมนูนี้ได้
buyer.post('/my-shops', BU.write(async (c, me, req, b) => ({ shop_id: await SH.addShop(c, me, b), ...(await SH.shops(c, me)) }), 201));
buyer.put('/my-shops/:id', BU.write(async (c, me, req, b) => { await SH.editShop(c, me, req.params.id, b); return SH.shops(c, me); }));
buyer.post('/my-shops/:id/archive', BU.write(async (c, me, req, b) => { await SH.archive(c, me, req.params.id, b.back); return SH.shops(c, me); }));
buyer.get('/shop-asks', BU.read((c, me) => SH.asks(c, me)));
buyer.post('/shop-asks/parse', BU.read(async (c, me, req) => ({ items: P.parse((req.body || {}).text) })));
buyer.get('/shop-asks/:id', BU.read((c, me, req) => SH.view(c, me, req.params.id)));
buyer.post('/shop-asks', BU.write(async (c, me, req, b) => SH.view(c, me, await SH.saveAsk(c, me, null, b)), 201));
buyer.put('/shop-asks/:id', BU.write(async (c, me, req, b) => SH.view(c, me, await SH.saveAsk(c, me, req.params.id, b))));
for (const k of ['share', 'revoke', 'close', 'seen']) buyer.post(`/shop-asks/:id/${k}`, BU.write(async (c, me, req, b) => (await SH[k](c, me, req.params.id, b)) || { ok: true }));

const guest = express.Router(); const pub = (fn) => [(req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }); next(); }, wrap((req) => withServiceRole((c) => txn(c, () => fn(c, (req.body || {}).token, req.body || {}))))];
guest.post('/view', ...pub((c, t) => SH.guest(c, t)));
guest.post('/reply', ...pub(async (c, t, b) => { await SH.reply(c, t, b, false); return SH.guest(c, t); }));
guest.post('/decline', ...pub(async (c, t, b) => { await SH.reply(c, t, b, true); return SH.guest(c, t); }));
module.exports = { buyer, guest };
