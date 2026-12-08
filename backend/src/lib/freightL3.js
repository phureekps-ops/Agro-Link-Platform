/**
 * ระบบขนส่งกลาง L3 (db/grant_logistics_l3.sql) — ค่าขนส่งรายเที่ยว (ราคาส่งถึง) · ค่ารอลงสินค้า · จับคู่เที่ยวกลับ
 * ฟังก์ชันที่รับ client ต้องถูกเรียกหลังจากผู้เรียกตรวจสิทธิ์แล้ว (route layer คือขอบเขตความปลอดภัย)
 */
const { TH_PROVINCE_NAME } = require('./thProvinces');

const r2 = (n) => Math.round(Number(n) * 100) / 100;

// ---------------------------------------------------------------- ค่ารอลงสินค้า
/**
 * ค่ารอลงสินค้าของเที่ยวส่งมอบ (ผูกเที่ยวรถ + คิวที่ลงเสร็จแล้ว + คำสั่งขนส่งกำหนดอัตราไว้)
 * นาทีที่คิด = ลงเสร็จ − max(รถเข้า, เริ่มคิว) − เวลาฟรี · ปัดขึ้นทีละ 30 นาที · คืน Map(delivery_id → { minutes, amount })
 */
async function detentionFor(c, deliveryIds) {
  const out = new Map();
  if (!deliveryIds.length) return out;
  const rows = (await c.query(
    `SELECT x.delivery_id, t.detention_free_minutes AS free, t.detention_per_hour AS rate,
            floor(extract(epoch FROM (b.completed_at - GREATEST(b.checked_in_at, b.slot_start))) / 60)::int AS dwell
       FROM procurement.transport_trip x
       JOIN procurement.transport_order t ON t.order_id = x.order_id
       JOIN procurement.dock_booking b ON b.trip_id = x.trip_id AND b.status = 'completed'
      WHERE x.delivery_id = ANY($1::uuid[]) AND t.detention_per_hour > 0`, [deliveryIds],
  )).rows;
  for (const r of rows) {
    const over = Math.max(0, Number(r.dwell) - Number(r.free));
    if (over > 0) {
      const billed = Math.ceil(over / 30) * 30;
      out.set(r.delivery_id, { minutes: over, billed_minutes: billed, amount: r2((billed / 60) * Number(r.rate)) });
    }
  }
  return out;
}

// ---------------------------------------------------------------- ค่าขนส่งรายเที่ยว (ราคาส่งถึง → ผู้ขายจ่าย)
/** ใบสั่งซื้อราคาส่งถึงที่ผู้ขนส่ง ($1) ได้งาน — $2 = allocation_id (null = ทั้งหมด) */
const TRIP_BILLABLE_SQL = `
  SELECT a.allocation_id, a.round_id, 'freight'::text AS kind, 'trips'::text AS basis, t.order_id AS transport_order_id, t.order_no,
         t.shipper_org_id AS payer_org_id, a.quantity, r.round_no, r.product_description, po.po_number,
         sh.org_name AS payer_name, s.org_name AS supplier_name, t.origin_province, t.price_per_ton AS unit_price,
         (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.transport_trip x JOIN procurement.sourcing_delivery d ON d.delivery_id = x.delivery_id
           WHERE x.order_id = t.order_id AND x.status = 'arrived') AS confirmed_qty,
         (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.transport_trip x JOIN procurement.sourcing_delivery d ON d.delivery_id = x.delivery_id
           WHERE x.order_id = t.order_id AND x.status = 'arrived'
             AND NOT EXISTS (SELECT 1 FROM procurement.rice_invoice_delivery i WHERE i.delivery_id = d.delivery_id AND i.kind = 'freight' AND i.active)) AS uninvoiced_qty,
         0::numeric AS uninvoiced_quality_deduction,
         (SELECT count(*)::int FROM procurement.transport_trip x WHERE x.order_id = t.order_id AND x.status = 'arrived' AND x.delivery_id IS NULL) AS trips_waiting_delivery
    FROM procurement.transport_order t
    JOIN procurement.sourcing_allocation a ON a.allocation_id = t.allocation_id
    JOIN procurement.sourcing_round r ON r.round_id = t.round_id
    JOIN identity.organization sh ON sh.org_id = t.shipper_org_id
    JOIN identity.organization s ON s.org_id = a.mill_org_id
    LEFT JOIN procurement.purchase_order po ON po.po_id = a.po_id
   WHERE t.status = 'awarded' AND t.shipper_role = 'supplier' AND t.carrier_org_id = $1 AND ($2::uuid IS NULL OR a.allocation_id = $2::uuid)`;

/** เที่ยวที่ถึงปลายทาง + ผูกการส่งมอบแล้ว + ยังไม่อยู่ในใบแจ้งหนี้ค่าขนส่ง */
async function tripUninvoiced(c, orderId) {
  return (await c.query(
    `SELECT d.delivery_id, d.quantity, 0 AS quality_deduction_percent, to_char(d.delivered_on, 'YYYY-MM-DD') AS delivered_on, x.trip_seq
       FROM procurement.transport_trip x JOIN procurement.sourcing_delivery d ON d.delivery_id = x.delivery_id
      WHERE x.order_id = $1 AND x.status = 'arrived'
        AND NOT EXISTS (SELECT 1 FROM procurement.rice_invoice_delivery i WHERE i.delivery_id = d.delivery_id AND i.kind = 'freight' AND i.active)
      ORDER BY x.trip_seq`, [orderId],
  )).rows.map((d) => ({ ...d, quantity: Number(d.quantity), quality_deduction_percent: 0 }));
}

// ---------------------------------------------------------------- เที่ยวกลับ
const NAME_TO_CODE = Object.fromEntries(Object.entries(TH_PROVINCE_NAME).map(([code, name]) => [name, code]));
const PROVINCES = Object.values(TH_PROVINCE_NAME).sort((a, b) => b.length - a.length);
/** ภาคตามรหัส ISO 3166-2:TH (กลุ่มรหัสของกรมการปกครอง) */
function regionOf(code) {
  const n = Number(String(code || '').slice(3));
  if (!n) return null;
  if (n < 20) return 'central';
  if (n < 30) return 'east';
  if (n < 50) return 'northeast';
  if (n < 60) return 'north';
  if (n < 70) return 'lower_north';
  if (n < 80) return 'west';
  return 'south';
}
const REGION_TH = { central: 'ภาคกลาง', east: 'ภาคตะวันออก', northeast: 'ภาคตะวันออกเฉียงเหนือ', north: 'ภาคเหนือตอนบน', lower_north: 'ภาคเหนือตอนล่าง', west: 'ภาคตะวันตก', south: 'ภาคใต้' };
/** ชื่อจังหวัดมาตรฐานจากข้อความอิสระ (เช่น "ไซโลนครสวรรค์ ต.บางม่วง", "จ.สระบุรี") — ไม่พบ = null */
function provinceOf(text) {
  const s = String(text || '').replace(/^(จังหวัด|จ\.)\s*/, '').trim();
  if (['กรุงเทพฯ', 'กทม', 'กทม.', 'กรุงเทพ'].includes(s)) return 'กรุงเทพมหานคร';
  if (NAME_TO_CODE[s]) return s;
  return PROVINCES.find((p) => s.includes(p)) || null;
}
/** ระดับการจับคู่: same_province · same_region · null */
function matchLevel(freeProvince, originProvince) {
  const a = provinceOf(freeProvince); const b = provinceOf(originProvince);
  if (!a || !b) return null;
  if (a === b) return 'same_province';
  const ra = regionOf(NAME_TO_CODE[a]); const rb = regionOf(NAME_TO_CODE[b]);
  return ra && ra === rb ? 'same_region' : null;
}
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
/** ช่วงรับสินค้าของงานซ้อนกับช่วงที่รถว่าง (วันว่าง ถึง +2 วัน) */
const windowFits = (free, from, to) => from <= addDays(free, 2) && to >= free;

/** รถของผู้ขนส่งที่จะว่างที่ปลายทางของเที่ยวเดิม (กำหนดรถแล้ว/กำลังขนส่ง/ถึงไม่เกิน 2 วัน) */
async function freeTrucks(c, carrierId) {
  return (await c.query(
    `SELECT x.trip_id, x.trip_seq, t.order_no, x.status, x.vehicle_snapshot AS vehicle, t.destination_province AS province,
            to_char(COALESCE((x.arrived_at AT TIME ZONE 'Asia/Bangkok')::date, x.planned_date, t.pickup_to), 'YYYY-MM-DD') AS free_date
       FROM procurement.transport_trip x JOIN procurement.transport_order t ON t.order_id = x.order_id
      WHERE t.carrier_org_id = $1 AND t.status = 'awarded' AND x.status IN ('assigned', 'in_transit', 'arrived')
        AND COALESCE((x.arrived_at AT TIME ZONE 'Asia/Bangkok')::date, x.planned_date, t.pickup_to) >= (now() AT TIME ZONE 'Asia/Bangkok')::date - 2
      ORDER BY 7 LIMIT 300`, [carrierId],
  )).rows;
}
async function emptyLegs(c, carrierId) {
  return (await c.query(
    `SELECT e.empty_leg_id, e.origin, e.destination, to_char(e.available_date, 'YYYY-MM-DD') AS free_date, e.capacity_ton, v.license_plate
       FROM logistics.empty_leg e LEFT JOIN logistics.carrier_vehicle v ON v.carrier_vehicle_id = e.carrier_vehicle_id
      WHERE e.org_id = $1 AND e.status = 'Open' AND e.available_date >= (now() AT TIME ZONE 'Asia/Bangkok')::date - 1
      ORDER BY e.available_date LIMIT 100`, [carrierId],
  )).rows;
}

/** จับคู่งานที่เปิดรับข้อเสนอ (orders: pickup_from/pickup_to เป็น YYYY-MM-DD) กับรถว่างของผู้ขนส่ง */
function matchBackhaul(orders, trucks, legs) {
  const out = [];
  for (const o of orders) {
    const via = [];
    const seen = new Set(); // รถคันเดียวกันหลายเที่ยวในงานเดียว = แสดงครั้งเดียว (เที่ยวที่ว่างก่อน)
    for (const t of trucks) {
      const level = matchLevel(t.province, o.origin_province);
      const key = t.vehicle && t.vehicle.plate ? `${t.vehicle.plate}|${provinceOf(t.province)}` : t.trip_id;
      if (level && windowFits(t.free_date, o.pickup_from, o.pickup_to) && !seen.has(key)) {
        seen.add(key);
        via.push({ kind: 'trip', level, trip_id: t.trip_id, label: `${t.order_no} เที่ยว #${t.trip_seq}${t.vehicle && t.vehicle.plate ? ` (${t.vehicle.plate})` : ''}`,
          province: provinceOf(t.province), free_date: t.free_date, status: t.status });
      }
    }
    for (const e of legs) {
      const level = matchLevel(e.origin, o.origin_province);
      if (level && windowFits(e.free_date, o.pickup_from, o.pickup_to)) {
        via.push({ kind: 'empty_leg', level, empty_leg_id: e.empty_leg_id, label: `รถเที่ยวเปล่า ${e.origin} → ${e.destination}${e.license_plate ? ` (${e.license_plate})` : ''}`,
          province: provinceOf(e.origin), free_date: e.free_date });
      }
    }
    if (via.length) {
      via.sort((a, b) => (a.level === b.level ? a.free_date.localeCompare(b.free_date) : (a.level === 'same_province' ? -1 : 1)));
      out.push({ order: o, best: via[0].level, via: via.slice(0, 5) });
    }
  }
  return out.sort((a, b) => (a.best === b.best ? a.order.pickup_from.localeCompare(b.order.pickup_from) : (a.best === 'same_province' ? -1 : 1)));
}

/**
 * ผู้ขนส่งที่มีรถว่างที่จังหวัดต้นทาง (ปลายทางของเที่ยวเดิม) ในช่วงรับสินค้า — SQL fragment ใช้ใน /transport/carriers และตารางข้อเสนอ
 * $P = จังหวัดต้นทาง · $F/$T = ช่วงรับสินค้า (ระบุลำดับพารามิเตอร์ผ่าน args)
 */
const backhaulTripsSql = (orgCol, p, f, t) => `(SELECT count(*)::int FROM procurement.transport_trip bx JOIN procurement.transport_order bt ON bt.order_id = bx.order_id
   WHERE bt.carrier_org_id = ${orgCol} AND bt.status = 'awarded' AND bx.status IN ('assigned', 'in_transit', 'arrived')
     AND procurement.norm_province(bt.destination_province) = procurement.norm_province(${p})
     AND COALESCE((bx.arrived_at AT TIME ZONE 'Asia/Bangkok')::date, bx.planned_date, bt.pickup_to) BETWEEN ${f}::date - 2 AND ${t}::date)`;

module.exports = {
  detentionFor, TRIP_BILLABLE_SQL, tripUninvoiced, provinceOf, regionOf, matchLevel, windowFits, freeTrucks, emptyLegs, matchBackhaul, backhaulTripsSql,
  REGION_TH, r2,
};
