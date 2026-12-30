/**
 * เรียกเครื่องจักรกลจากมือถือ (db/grant_machinery_call_mb2.sql) — ต่อยอด marketplace.machinery_booking เดิม
 *   เกษตรกรเลือกงาน แปลง วัน เห็นยอดประมาณ แล้วส่งคำขอถึงเจ้าของรถหนึ่งราย · ค่าบริการจ่ายกันเองหน้างานเหมือนเดิม
 *   ยอดประมาณคิดที่นี่จากราคาที่ประกาศ ไม่รับยอดจากหน้าเว็บ · เบอร์เจ้าของรถแสดงกับเกษตรกรหลังรับงานแล้วเท่านั้น
 *   แจ้งเตือนผ่าน lib/workNotify (LINE/อีเมลที่ผูกไว้) · ยังไม่รัน SQL = จองแบบเดิมได้ ช่องใหม่ถูกข้าม
 */
const NT = require('./workNotify');
const { httpErr, r2 } = require('./machineryFee');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHONE = /^\+?[0-9]{9,12}$/;
const FARMER_PATH = '/machinery-marketplace.html#mine'; const PROVIDER_PATH = '/machinery/dashboard.html';
const KIND = 'machinery_booking';
let done = false;
async function ready(c) {
  if (!done) done = (await c.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE (table_schema, table_name, column_name) IN (('marketplace', 'machinery_booking', 'provider_phone'), ('partner', 'vendor_profile', 'farmer_phone'), ('procurement', 'machinery_fee_setting', 'ai_budget_usd'), ('marketplace', 'machinery_pick', 'by_ai'))")).rows[0].n === 4;
  return done;
}
const given = (v) => v !== undefined && v !== null && v !== '';
const unitOf = (priceUnit) => String(priceUnit || '').replace(/^บาท\//, '');
/** ราคาต่อตัน-กม. ต้องรู้ระยะทางด้วย จึงไม่คำนวณยอด */
const countable = (priceUnit) => /^บาท\/[^-]+$/.test(String(priceUnit || ''));
const num = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const thDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('th-TH', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: '2-digit' });
/** เปลี่ยนสถานะ + ข้อความแจ้งเตือนต้องสำเร็จพร้อมกัน */
async function tx(c, fn) { await c.query('BEGIN'); try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } }

/** ช่องใหม่ของคำขอ → ค่าที่บันทึก · l = รายการราคา */
async function details(c, farmerId, l, b) {
  const v = { unit_id: null, quantity: null, est_total: null, place_lat: null, place_lng: null, place_note: null };
  if (given(b.quantity)) {
    v.quantity = r2(b.quantity); if (!(v.quantity > 0 && v.quantity <= 100000)) throw httpErr(400, 'invalid_quantity');
    if (countable(l.price_unit)) v.est_total = r2(v.quantity * Number(l.unit_price));
  }
  if (given(b.place_lat) || given(b.place_lng)) {
    v.place_lat = Number(b.place_lat); v.place_lng = Number(b.place_lng);
    if (!(v.place_lat >= 5 && v.place_lat <= 21 && v.place_lng >= 97 && v.place_lng <= 106)) throw httpErr(400, 'invalid_place');
  }
  if (given(b.place_note)) { v.place_note = String(b.place_note).trim() || null; if (v.place_note && v.place_note.length > 300) throw httpErr(400, 'invalid_place_note'); }
  if (given(b.unit_id)) {
    if (!UUID.test(String(b.unit_id))) throw httpErr(400, 'unit_not_found');
    const u = (await c.query("SELECT unit_id, ST_Y(ST_PointOnSurface(gps_boundary)) AS lat, ST_X(ST_PointOnSurface(gps_boundary)) AS lng FROM registry.production_unit WHERE unit_id = $1 AND owner_farmer_id = $2 AND status <> 'inactive'", [b.unit_id, farmerId])).rows[0];
    if (!u) throw httpErr(400, 'unit_not_found');
    v.unit_id = u.unit_id; if (v.place_lat === null) { v.place_lat = u.lat; v.place_lng = u.lng; }
  }
  return v;
}
async function save(c, bookingId, v) {
  return (await c.query(
    `UPDATE marketplace.machinery_booking SET unit_id = $2, quantity = $3, est_total = $4, place_lat = $5, place_lng = $6, place_note = $7 WHERE booking_id = $1
     RETURNING unit_id, quantity, est_total, place_lat, place_lng, place_note`,
    [bookingId, v.unit_id, v.quantity, v.est_total, v.place_lat, v.place_lng, v.place_note],
  )).rows[0];
}

/** ข้อมูลตั้งต้นของหน้าเรียกเครื่องจักรกล: พื้นที่ของเกษตรกร + แปลงที่ลงทะเบียนไว้ */
async function start(c, farmerId) {
  const f = (await c.query('SELECT region_code, district_code, phone FROM identity.farmer WHERE farmer_id = $1', [farmerId])).rows[0] || {};
  const plots = (await c.query(
    `SELECT u.unit_id, u.unit_type, u.area_rai, r.name_th AS commodity, round(ST_Y(ST_PointOnSurface(u.gps_boundary))::numeric, 6) AS lat, round(ST_X(ST_PointOnSurface(u.gps_boundary))::numeric, 6) AS lng
       FROM registry.production_unit u LEFT JOIN registry.commodity_ref r USING (commodity_code)
      WHERE u.owner_farmer_id = $1 AND u.status <> 'inactive' AND u.unit_type IN ('Plot', 'Orchard') ORDER BY u.created_at, u.unit_id LIMIT 50`, [farmerId],
  )).rows;
  return { ready: await ready(c), province_code: f.region_code || null, district_code: f.district_code || null, phone: f.phone || null, plots };
}

/** เจ้าของรถรับงาน: บันทึกเบอร์ให้เกษตรกรโทร (ไม่ส่งมา = ใช้เบอร์ที่เคยให้) */
async function phoneForAccept(c, orgId, bookingId, raw) {
  if (!await ready(c)) return null;
  let p = String(raw || '').replace(/[\s-]/g, '');
  if (p && !PHONE.test(p)) throw httpErr(400, 'invalid_provider_phone');
  if (p) await c.query('UPDATE partner.vendor_profile SET farmer_phone = $2, updated_at = now() WHERE org_id = $1 AND farmer_phone IS DISTINCT FROM $2', [orgId, p]);
  else p = await savedPhone(c, orgId);
  if (p) await c.query('UPDATE marketplace.machinery_booking SET provider_phone = $3 WHERE org_id = $1 AND booking_id = $2', [orgId, bookingId, p]);
  return p;
}

/** แจ้งอีกฝ่าย (ธุรกรรมเดียวกับการเปลี่ยนสถานะ) · ไม่ใส่เบอร์โทรและตำแหน่งในข้อความ ให้เปิดดูในระบบ */
async function tell(c, bookingId, what) {
  const b = (await c.query(
    `SELECT b.*, to_char(b.preferred_date, 'YYYY-MM-DD') AS day, o.org_name FROM marketplace.machinery_booking b JOIN identity.organization o ON o.org_id = b.org_id WHERE b.booking_id = $1`, [bookingId],
  )).rows[0]; if (!b) return;
  const job = `${b.label_th}${b.quantity_note ? ` ${b.quantity_note}` : ''} · ${thDay(b.day)}`; const w = { kind: KIND, id: bookingId };
  if (what === 'asked') return NT.add(c, { org: b.org_id }, w, '🚜 มีคนเรียกเครื่องจักรกลของท่าน', `${job}${b.est_total ? ` · ประมาณ ${num(b.est_total)} บาท` : ''}\nเปิดดูตำแหน่งแปลงแล้วกดรับหรือปฏิเสธ`, PROVIDER_PATH);
  if (what === 'cancelled') return NT.add(c, { org: b.org_id }, w, 'คำขอเรียกเครื่องจักรกลถูกยกเลิก', job, PROVIDER_PATH);
  const [title, body] = {
    accepted: ['✅ เจ้าของรถรับงานแล้ว', `${b.org_name}\n${job}\nเปิดดูเบอร์โทรเจ้าของรถได้ในระบบ`],
    declined: ['เจ้าของรถรับงานนี้ไม่ได้', `${b.org_name}\n${job}${b.decided_reason ? `\nเหตุผล: ${b.decided_reason}` : ''}\nเลือกรถรายอื่นได้ทันที`],
    completed: ['งานไถเสร็จแล้ว', `${b.org_name}\n${job}\nค่าบริการที่เจ้าของรถบันทึก ${num(b.completed_amount || 0)} บาท`],
  }[what];
  const t = what === 'completed' ? `${b.label_th} เสร็จแล้ว` : title;
  await NT.add(c, { farmer: b.farmer_id }, w, t, body, FARMER_PATH);
  if (b.booked_by === 'coop' && b.coop_org_id) await NT.add(c, { org: b.coop_org_id }, w, t, body, '/coop/dashboard.html');
}

const savedPhone = async (c, orgId) => (await ready(c) ? ((await c.query('SELECT farmer_phone FROM partner.vendor_profile WHERE org_id = $1', [orgId])).rows[0] || {}).farmer_phone || null : null);

/** ช่องเพิ่มในรายการคำขอ (มีเมื่อรัน SQL แล้ว) */
const cols = async (c, side) => (await ready(c)
  ? `b.unit_id, b.quantity, b.est_total, b.place_lat, b.place_lng, b.place_note, ${side === 'farmer' ? "CASE WHEN b.status IN ('Accepted', 'Completed') THEN b.provider_phone END AS provider_phone," : 'b.provider_phone,'}` : '');

module.exports = { ready, details, save, start, phoneForAccept, savedPhone, tell, tx, cols, unitOf, countable };
