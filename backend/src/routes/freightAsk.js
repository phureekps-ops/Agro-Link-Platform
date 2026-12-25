const express = require('express');

const { logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const LS = require('../lib/logisticsStaff');
const FA = require('../lib/freightAsk');
const S = require('../lib/marketSale');
const { wrap, txn, ownerDb } = require('../lib/logisticsCommon');

/**
 * คำขอราคาขนส่งจากแผนซื้อ (grant_market_sourcing_sp2.sql · lib/freightAsk.js)
 * เจ้าของคิวและรถอิสระ: /queue-owner/freight-asks · ทีมงาน (เฉพาะคิวที่ AgroLink ดูแลเอง): /admin/truck-queues/freight-asks
 *   GET  /                 คำขอที่ส่งถึงฉัน + ข้อเสนอของฉัน (ไม่มีข้อมูลผู้เสนอรายอื่น) · GET /tariffs ราคาตั้งต้นของแต่ละคิว · GET /todo
 *   GET  /:invite/trucks   รถที่ผ่านเงื่อนไขและว่างช่วงนั้น
 *   POST /:invite/offer    { basis: trip|kg|km, parts: { base, stops, cold, lift, wait, vat, other }, arrive_at, hours, terms, carrier_vehicle_id } หรือ { accept: true } ตกลงราคาที่ผู้ซื้อต่อ
 *   POST /:invite/withdraw { reason } · POST /:invite/move { ok } ตอบเรื่องเลื่อนเวลารับของ · PUT /tariffs/:queue { rows }
 */
function mount(isAdmin) {
  const r = express.Router(); const db = ownerDb(isAdmin); if (isAdmin) r.use(requireAuth, requirePlatform); else r.use(requireAuth);
  const read = (fn) => wrap((req) => db(req, (c, me) => fn(c, me, req))); const actor = (req) => (isAdmin ? 'platform' : LS.actor(req));
  const write = (fn) => wrap((req) => S.again(() => db(req, (c, me) => txn(c, async () => { const x = await fn(c, me, req, req.body || {}); await logAccess(c, 'write', 'market.freight_offer', null); return x; }))));
  const all = async (c, me) => ({ now: new Date(), asks: await FA.inbox(c, me) });
  r.get('/', read(all)); r.get('/todo', read(async (c, me) => ({ todo: await FA.todo(c, me) }))); r.get('/tariffs', read(async (c, me) => ({ queues: await FA.tariffs(c, me) })));
  r.put('/tariffs/:queue', write(async (c, me, req, b) => { await FA.saveTariff(c, me, req.params.queue, b, actor(req)); return { queues: await FA.tariffs(c, me) }; }));
  r.get('/:invite/trucks', read((c, me, req) => FA.ready4(c, me, req.params.invite)));
  r.post('/:invite/offer', write(async (c, me, req, b) => { await FA.offer(c, me, req.params.invite, b, actor(req)); return all(c, me); }));
  r.post('/:invite/withdraw', write(async (c, me, req, b) => { await FA.withdraw(c, me, req.params.invite, b); return all(c, me); }));
  r.post('/:invite/move', write(async (c, me, req, b) => { await FA.moveAnswer(c, me, req.params.invite, b); return all(c, me); }));
  return r;
}
module.exports = { owner: mount(false), admin: mount(true) };
