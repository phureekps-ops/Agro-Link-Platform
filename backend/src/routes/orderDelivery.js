const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const OD = require('../lib/orderDelivery');
const FP = require('../lib/freightPricing');
const RD = require('../lib/roadDistance');
const TJ = require('./transportJobs');

/**
 * การจัดส่งของคำสั่งซื้อในตลาดสินค้า (Transport Network ระยะ 1 ส่วนที่ 5 · db/grant_transport_network_p5.sql) · mount ที่ /order-delivery
 *   GET  /pickup-point                    ผู้ขาย: จุดรับสินค้าของร้าน/สหกรณ์ (ต้นทางของงานเรียกรถ)
 *   PUT  /pickup-point                    { name?, address, province, lat, lng, contact_name, contact_phone }
 *   POST /quote                           { listing_id, lat, lng, vehicle_class? } ผู้ซื้อ: ค่าขนส่งโดยประมาณก่อนสั่งซื้อ
 *   PUT  /orders/:id/shipping-fee         { shipping_fee } ผู้ขาย (ผู้ขายจัดส่ง): ค่าส่งที่รวมในยอดที่ผู้ซื้อจ่าย — ก่อนเรียกรถ
 *   POST /orders/:id/transport-job        { vehicle_class, weight_tons, pickup_date, pickup_time_from?, pickup_time_to?, pricing_mode,
 *                                           payment_method, cargo_type?, cargo_desc?, temp_min_c?, temp_max_c?, requirements?, bid_hours? }
 *        ผู้ขายจัดส่ง → ผู้ขายเรียกรถ · เรียกรถเอง → ผู้ซื้อเรียกรถ · ต้นทาง = จุดรับสินค้าของผู้ขาย ปลายทาง = ที่อยู่จัดส่งในคำสั่งซื้อ
 *        ผู้เรียกรถเป็นผู้จ่ายค่าขนส่ง · 1 งานที่ยังไม่ยกเลิกต่อคำสั่งซื้อ
 */
const router = express.Router();
router.use(requireAuth);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const fail = (status, error, extra) => { throw FP.httpErr(status, error, extra); };
const db = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, fn);
const isOrg = (req) => req.subject && req.subject.subjectType === 'organization';
async function txn(c, fn) {
  await c.query('BEGIN');
  try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; }
}
const route = (fn, code = 200) => async (req, res, next) => {
  try { res.status(code).json(await fn(req)); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
};
const num = (v) => (v === null || v === undefined ? null : Number(v));
const ppOut = (p) => (p ? { name: p.name, address: p.address, province: p.province, lat: num(p.lat), lng: num(p.lng),
  contact_name: p.contact_name, contact_phone: p.contact_phone, updated_at: p.updated_at } : null);
// หมวดสินค้า → ประเภทสินค้าของงานเรียกรถ (ผู้เรียกรถเปลี่ยนได้)
const CARGO_OF = { fertilizer_hormone: 'fertilizer_input', hormone: 'fertilizer_input', chemical_pesticide: 'fertilizer_input', equipment: 'other', produce: 'vegetable_fruit',
  processed_good: 'other', seafood: 'seafood', chicken: 'chicken', pork: 'pork', vegetable_fruit: 'vegetable_fruit', egg: 'other', packaging: 'other', other: 'other' };

router.get('/pickup-point', route(async (req) => {
  if (!isOrg(req)) fail(403, 'organization_required');
  return db(req, async (c) => ({ pickup_point: ppOut(await OD.pickupPoint(c, req.subject.subjectId)) }));
}));

router.put('/pickup-point', route(async (req) => {
  if (!isOrg(req)) fail(403, 'organization_required');
  const p = OD.cleanPlace(req.body || {});
  return db(req, async (c) => {
    const r = (await c.query(
      `INSERT INTO marketplace.seller_pickup_point (org_id, name, address, province, lat, lng, contact_name, contact_phone)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (org_id) DO UPDATE SET name = EXCLUDED.name, address = EXCLUDED.address, province = EXCLUDED.province, lat = EXCLUDED.lat,
              lng = EXCLUDED.lng, contact_name = EXCLUDED.contact_name, contact_phone = EXCLUDED.contact_phone, updated_at = now()
       RETURNING *`,
      [req.subject.subjectId, p.name, p.address, p.province, p.lat, p.lng, p.contact_name, p.contact_phone],
    )).rows[0];
    await logAccess(c, 'write', 'marketplace.seller_pickup_point', req.subject.subjectId);
    return { pickup_point: ppOut(r) };
  });
}));

router.post('/quote', route(async (req) => {
  const b = req.body || {};
  const listingId = str(b.listing_id);
  if (!UUID_RE.test(listingId)) fail(404, 'product_not_found');
  const pt = RD.cleanPoint(b);
  if (!pt) fail(400, 'invalid_delivery', { field: 'lat' });
  return db(req, async (c) => {
    const l = (await c.query('SELECT org_id FROM marketplace.product_listing WHERE listing_id = $1 AND is_active', [listingId])).rows[0];
    if (!l) fail(404, 'product_not_found');
    const est = await OD.estimate(c, l.org_id, pt, str(b.vehicle_class) || 'pickup');
    return est ? { available: true, ...est } : { available: false };
  });
}));

async function lockOrder(c, id) {
  if (!UUID_RE.test(id)) fail(404, 'order_not_found');
  const o = (await c.query('SELECT * FROM marketplace.product_order WHERE order_id = $1 FOR UPDATE', [id])).rows[0];
  if (!o) fail(404, 'order_not_found');
  return o;
}
async function activeJob(c, orderId) {
  return (await c.query(`SELECT COALESCE(m.job_id, t.job_id) AS job_id, COALESCE(m.job_no, t.job_no) AS job_no, COALESCE(m.status, t.status) AS status FROM procurement.transport_job t LEFT JOIN procurement.transport_job m ON m.job_id = t.merged_into
                          WHERE t.source_type = 'marketplace' AND t.source_ref = $1 AND COALESCE(m.status, t.status) <> 'cancelled'`, [orderId])).rows[0] || null;
}

router.put('/orders/:id/shipping-fee', route(async (req) => {
  if (!isOrg(req)) fail(403, 'organization_required');
  const fee = Number(req.body && req.body.shipping_fee);
  if (!(Number.isFinite(fee) && fee >= 0 && fee <= 1e6)) fail(400, 'invalid_delivery', { field: 'shipping_fee' });
  return db(req, (c) => txn(c, async () => {
    const o = await lockOrder(c, str(req.params.id));
    if (o.org_id !== req.subject.subjectId) fail(404, 'order_not_found');
    if (o.delivery_mode !== 'seller_delivers') fail(409, 'not_seller_delivery');
    if (!['requested', 'confirmed'].includes(o.status)) fail(409, 'order_closed');
    if (await activeJob(c, o.order_id)) fail(409, 'transport_job_exists');
    await c.query('UPDATE marketplace.product_order SET shipping_fee = $2, updated_at = now() WHERE order_id = $1', [o.order_id, Math.round(fee * 100) / 100]);
    await logAccess(c, 'write', 'marketplace.product_order', o.order_id);
    return { ok: true, shipping_fee: Math.round(fee * 100) / 100 };
  }));
}));

router.post('/orders/:id/transport-job', route(async (req) => {
  const me = TJ.requesterOf(req);
  const b = req.body || {};
  return db(req, (c) => txn(c, async () => {
    const o = await lockOrder(c, str(req.params.id));
    const isSeller = me.type === 'organization' && o.org_id === me.id;
    const isBuyer = (me.type === 'farmer' && o.farmer_id === me.id) || (me.type === 'organization' && o.buyer_org_id === me.id);
    if (!isSeller && !isBuyer) fail(404, 'order_not_found');
    if (o.delivery_mode === 'pickup') fail(409, 'delivery_not_requested');
    if (o.delivery_mode === 'seller_delivers' && !isSeller) fail(403, 'seller_arranges_delivery');
    if (o.delivery_mode === 'buyer_arranges' && !isBuyer) fail(403, 'buyer_arranges_delivery');
    if (o.status !== 'confirmed') fail(409, 'order_not_confirmed');
    const pp = await OD.pickupPoint(c, o.org_id);
    if (!pp) fail(409, 'pickup_point_required');
    if (await activeJob(c, o.order_id)) fail(409, 'transport_job_exists');
    const unit = String(o.price_unit || '').split('/').pop().trim();
    const p = TJ.parseJob({
      ...b,
      cargo_type: str(b.cargo_type) || CARGO_OF[o.category] || 'other',
      cargo_desc: str(b.cargo_desc) || `${o.product_name} ${Number(o.quantity)}${unit ? ` ${unit}` : ''}`.slice(0, 300),
      quantity: Number(o.quantity),
      quantity_unit: unit || null,
      payer: 'requester',
      origin: { name: pp.name, address: pp.address, province: pp.province, lat: Number(pp.lat), lng: Number(pp.lng),
        contact_name: pp.contact_name, contact_phone: pp.contact_phone },
      destination: { name: o.delivery_name, address: o.delivery_address, province: o.delivery_province, lat: Number(o.delivery_lat),
        lng: Number(o.delivery_lng), receiver_name: o.delivery_contact_name, receiver_phone: o.delivery_contact_phone },
      requirements: [str(b.requirements), o.delivery_note ? `หมายเหตุผู้ซื้อ: ${o.delivery_note}` : ''].filter(Boolean).join(' · ').slice(0, 500),
    });
    try {
      return await TJ.insertJob(c, me, p, { type: 'marketplace', ref: o.order_id });
    } catch (err) {
      if (err && err.code === '23505') fail(409, 'transport_job_exists');
      throw err;
    }
  }));
}, 201));

module.exports = router;
