/**
 * ตัวเลือกการจัดส่งของคำสั่งซื้อในตลาดสินค้า (Transport Network ระยะ 1 ส่วนที่ 5 · db/grant_transport_network_p5.sql)
 *   pickup           รับเองที่ผู้ขาย (ค่าเริ่มต้น — เหมือนเดิม)
 *   seller_delivers  ผู้ขายจัดส่ง — ผู้ขายระบุค่าส่งก่อนยืนยัน ผู้ซื้อจ่ายค่าสินค้ารวมค่าส่งให้ผู้ขาย ผู้ขายเรียกรถและจ่ายผู้ขนส่ง
 *   buyer_arranges   ผู้ซื้อเรียกรถเอง — ต้นทาง = จุดรับสินค้าของผู้ขาย ผู้ซื้อจ่ายค่าขนส่งให้ผู้ขนส่งตรง
 * ใช้ร่วมกันใน routes/farmer.js · buyer.js (สร้างคำสั่งซื้อ) · inputsupplier.js · coopcollection.js (ยืนยัน/รายการ) · orderDelivery.js
 */
const RD = require('./roadDistance');
const FP = require('./freightPricing');

const MODES = ['pickup', 'seller_delivers', 'buyer_arranges'];
const PHONE_RE = /^\+?[0-9]{9,12}$/;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const bad = (field) => { throw FP.httpErr(400, 'invalid_delivery', { field }); };

/** ตรวจที่อยู่/จุด (ใช้ทั้งที่อยู่จัดส่งและจุดรับสินค้าของผู้ขาย) */
function cleanPlace(x, prefix = '') {
  const address = str(x.address);
  if (address.length < 2 || address.length > 500) bad(`${prefix}address`);
  const province = str(x.province);
  if (province.length < 2 || province.length > 100) bad(`${prefix}province`);
  const pt = RD.cleanPoint(x);
  if (!pt) bad(`${prefix}lat`);
  const contactName = str(x.contact_name);
  if (contactName.length < 2 || contactName.length > 120) bad(`${prefix}contact_name`);
  const contactPhone = str(x.contact_phone).replace(/[\s-]/g, '');
  if (!PHONE_RE.test(contactPhone)) bad(`${prefix}contact_phone`);
  const name = str(x.name).slice(0, 150) || null;
  return { name, address, province, lat: pt.lat, lng: pt.lng, contact_name: contactName, contact_phone: contactPhone };
}

/** body.delivery ของการสั่งซื้อ → { mode, ...ที่อยู่ } · ไม่ส่งมา = รับเอง */
function parseDelivery(x) {
  if (!x || typeof x !== 'object') return { mode: 'pickup' };
  const mode = str(x.mode) || 'pickup';
  if (!MODES.includes(mode)) bad('mode');
  if (mode === 'pickup') return { mode };
  const note = str(x.note);
  if (note.length > 300) bad('note');
  return { mode, ...cleanPlace(x), note: note || null };
}

async function pickupPoint(c, orgId) {
  return (await c.query('SELECT * FROM marketplace.seller_pickup_point WHERE org_id = $1', [orgId])).rows[0] || null;
}

/** ค่าขนส่งโดยประมาณจากจุดรับสินค้าของผู้ขายถึงจุดที่ระบุ · ผู้ขายยังไม่ตั้งจุดรับ/ไม่มีตารางราคา = null */
async function estimate(c, sellerOrgId, point, vehicleClass = 'pickup') {
  const pp = await pickupPoint(c, sellerOrgId);
  if (!pp) return null;
  const vc = FP.VEHICLE_CLASSES.includes(vehicleClass) ? vehicleClass : 'pickup';
  try {
    const road = await RD.route(c, { lat: Number(pp.lat), lng: Number(pp.lng) }, point);
    const q = await FP.quote(c, { vehicle_class: vc, distance_km: road.distance_km, job_type: 'direct' });
    return { vehicle_class: vc, vehicle_name: FP.VEHICLE_TH[vc], distance_km: road.distance_km, freight_price: q.freight_price,
      estimate: road.source === 'estimate', seller_province: pp.province };
  } catch (err) {
    if (err && err.status) return null; // ยังไม่มีตารางราคาสำหรับประเภทรถนี้
    throw err;
  }
}

/** บันทึกการจัดส่งลงคำสั่งซื้อที่เพิ่งสร้าง (ในธุรกรรมเดียวกัน) */
async function saveDelivery(c, orderId, d, sellerOrgId) {
  if (!d || d.mode === 'pickup') return null;
  const est = await estimate(c, sellerOrgId, { lat: d.lat, lng: d.lng });
  await c.query(
    `UPDATE marketplace.product_order SET delivery_mode = $2, delivery_name = $3, delivery_address = $4, delivery_province = $5,
            delivery_lat = $6, delivery_lng = $7, delivery_contact_name = $8, delivery_contact_phone = $9, delivery_note = $10,
            est_freight = $11, est_distance_km = $12, est_vehicle_class = $13, updated_at = now()
      WHERE order_id = $1`,
    [orderId, d.mode, d.name, d.address, d.province, d.lat, d.lng, d.contact_name, d.contact_phone, d.note,
      est ? est.freight_price : null, est ? est.distance_km : null, est ? est.vehicle_class : null],
  );
  return est;
}

/** ก่อนผู้ขายยืนยัน: ส่งสินค้า/เรียกรถ ต้องมีจุดรับสินค้า · ผู้ขายจัดส่งต้องระบุค่าส่งก่อน → รหัสข้อผิดพลาด หรือ null */
async function confirmBlocker(c, orgId, orderId) {
  const o = (await c.query('SELECT delivery_mode, shipping_fee FROM marketplace.product_order WHERE org_id = $1 AND order_id = $2', [orgId, orderId])).rows[0];
  if (!o || o.delivery_mode === 'pickup') return null;
  if (!(await pickupPoint(c, orgId))) return 'pickup_point_required';
  if (o.delivery_mode === 'seller_delivers' && o.shipping_fee === null) return 'shipping_fee_required';
  return null;
}

/** คอลัมน์ที่ต่อท้าย SELECT รายการคำสั่งซื้อ (alias o) + JOIN */
const COLS = `o.delivery_mode, o.delivery_name, o.delivery_address, o.delivery_province, o.delivery_lat, o.delivery_lng,
  o.delivery_contact_name, o.delivery_contact_phone, o.delivery_note, o.est_freight, o.est_distance_km, o.est_vehicle_class, o.shipping_fee,
  pp.name AS pickup_name, pp.address AS pickup_address, pp.province AS pickup_province, pp.lat AS pickup_lat, pp.lng AS pickup_lng,
  pp.contact_name AS pickup_contact_name, pp.contact_phone AS pickup_contact_phone,
  tj.job_id AS transport_job_id, tj.job_no AS transport_job_no, tj.status AS transport_job_status, tj.track_token AS transport_track_token,
  COALESCE(tj.agreed_price, tj.system_price) AS transport_price, tj.pricing_mode AS transport_pricing_mode, tj.eta_at AS transport_eta_at,
  tj.carrier_name AS transport_carrier_name`;
const JOIN = `LEFT JOIN marketplace.seller_pickup_point pp ON pp.org_id = o.org_id
  LEFT JOIN LATERAL (
    SELECT COALESCE(m.job_id, t.job_id) AS job_id, COALESCE(m.job_no, t.job_no) AS job_no, CASE WHEN ms.status = 'delivered' AND m.status = 'in_transit' THEN 'delivered' ELSE COALESCE(m.status, t.status) END AS status, COALESCE(ms.track_token, t.track_token) AS track_token,
           COALESCE(m.agreed_price, t.agreed_price) AS agreed_price, COALESCE(m.system_price, t.system_price) AS system_price, COALESCE(m.pricing_mode, t.pricing_mode) AS pricing_mode, COALESCE(ms.eta_at, m.eta_at, t.eta_at) AS eta_at, co.org_name AS carrier_name
      FROM procurement.transport_job t LEFT JOIN procurement.transport_job m ON m.job_id = t.merged_into -- รวมเที่ยวแล้ว: ติดตามที่เที่ยวรวม เฉพาะจุดส่งของคำสั่งซื้อนี้
      LEFT JOIN LATERAL (SELECT s.status, s.track_token, s.eta_at FROM logistics.work_lot w JOIN logistics.work_stop_lot x ON x.lot_id = w.lot_id JOIN logistics.work_stop s ON s.stop_id = x.stop_id AND s.kind = 'delivery' WHERE w.job_id = m.job_id AND w.source_job_id = t.job_id LIMIT 1) ms ON true
      LEFT JOIN identity.organization co ON co.org_id = COALESCE(m.carrier_org_id, t.carrier_org_id)
     WHERE t.source_type = 'marketplace' AND t.source_ref = o.order_id::text
     ORDER BY (COALESCE(m.status, t.status) = 'cancelled'), t.created_at DESC LIMIT 1) tj ON true`;

/** ค่าขนส่งของงานเรียกรถเห็นเฉพาะฝ่ายที่จ่ายผู้ขนส่ง (ผู้ขายจัดส่ง = ผู้ขาย · เรียกรถเอง = ผู้ซื้อ) */
function scrub(rows, role) {
  return rows.map((r) => {
    const payer = r.delivery_mode === 'seller_delivers' ? 'seller' : r.delivery_mode === 'buyer_arranges' ? 'buyer' : null;
    return payer === role ? r : { ...r, transport_price: null };
  });
}

module.exports = { MODES, parseDelivery, cleanPlace, pickupPoint, estimate, saveDelivery, confirmBlocker, scrub, COLS, JOIN };
