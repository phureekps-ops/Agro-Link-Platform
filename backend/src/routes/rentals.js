const express = require('express');

const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const Y = require('../lib/stay');
const C = require('../lib/rental');
const K = require('../lib/booking');
const { read, write } = require('./stays').guest;
const { requireAuth } = require('../middleware/auth');

/**
 * ผู้เช่ารถ ช่วง 9 (grant_market_rental_mk9.sql) · mount ที่ /rentals — ผู้เรียกแบบเดียวกับ /stays
 *   GET /status · GET /search?province=&from=&to=&cars=&body=&q= · GET /offers/:place/:type?from=&to=&cars=&return_id=
 *   POST /quotes { place_id, car_type_id, from, to, cars, return_id, extras } · GET /quotes/:id        เวลาเป็นเวลาไทย YYYY-MM-DDTHH:MM ทุก 30 นาที
 * จอง จ่ายเงิน เปลี่ยนเวลา ยืนยันสภาพรถ และเรื่องเงินประกัน ใช้ /stays/bookings ร่วมกัน
 */
const router = express.Router();
router.use(requireAuth);
router.get('/status', read(async (c, me) => {
  const rows = (await c.query(`SELECT DISTINCT b.province_code AS p, t.body FROM ${C.FROM} JOIN market.car_type t ON t.org_id = p.org_id AND t.status = 'active' AND market.is_open(t.category_code, b.branch_id) WHERE cardinality(${C.WHY_SQL}) = 0`)).rows;
  const n = (await c.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE ${K.TODO.buyer})::int AS todo FROM ${K.LIST_FROM} WHERE b.kind = 'rental' AND b.buyer_type = $1 AND b.buyer_id = $2`, [me.type, me.id])).rows[0]; const last = (await c.query('SELECT guest_name, guest_phone FROM market.booking WHERE buyer_type = $1 AND buyer_id = $2 ORDER BY created_at DESC LIMIT 1', [me.type, me.id])).rows[0];
  return { open: rows.length > 0, buyer: { type: me.type, name: me.name }, guest: last || { guest_name: me.type === 'farmer' ? me.name : '', guest_phone: me.phone || '' }, provinces: [...new Set(rows.map((r) => r.p))].map((p) => [p, TH_PROVINCE_NAME[p]]).sort((a, b) => a[1].localeCompare(b[1], 'th')), bodies: Object.entries(C.BODY).filter(([k]) => rows.some((r) => r.body === k)), bookings: n.n, todo: n.todo };
}));
router.get('/search', read((c, me, req) => C.search(c, me, req.query)));
router.get('/offers/:place/:type', read((c, me, req) => C.offer(c, me, req.params.place, req.params.type, req.query)));
router.post('/quotes', write((c, me, req, b) => C.quote(c, me, b), 201));
router.get('/quotes/:id', read((c, me, req) => Y.quoteView(c, me, req.params.id)));
module.exports = router;
