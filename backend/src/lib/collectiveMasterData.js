/**
 * ข้อมูลหลัก Collective Procurement (backend/db/grant_collective_master_data.sql)
 *   - readReceivingPoint(body)  ตรวจโปรไฟล์จุดรับของของสหกรณ์
 *   - readSpec(body)            ตรวจสเปกสินค้าในคลังสเปกกลาง (AgroLink)
 * คืน { value } หรือ { error }
 */
const VEHICLES = ['pickup', '6w', '10w', 'trailer', 'any'];
// feed_material: แม่แบบคุณภาพวัตถุดิบอาหารสัตว์ (grant_feed_procurement_f1.sql)
const CATEGORIES = ['input_product', 'produce', 'processed_good', 'machinery_service', 'feed_material', 'other'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const optNum = (v) => (v === undefined || v === null || v === '' ? null : Number(v));

function readReceivingPoint(body) {
  const b = body || {};
  const name = str(b.name);
  const address = str(b.address);
  const province = str(b.province);
  const contactName = str(b.contact_name);
  const phone = str(b.contact_phone).replace(/[\s-]/g, '');
  const notes = str(b.notes) || null;
  if (name.length < 2 || name.length > 120) return { error: 'invalid_point_name' };
  if (address.length < 10 || address.length > 500) return { error: 'invalid_delivery_address' };
  if (province.length < 2 || province.length > 100) return { error: 'invalid_delivery_province' };
  if (contactName.length < 2 || contactName.length > 120) return { error: 'invalid_contact_name' };
  if (!/^\+?\d{9,12}$/.test(phone)) return { error: 'invalid_contact_phone' };
  if (notes && notes.length > 500) return { error: 'invalid_notes' };

  const days = Array.isArray(b.receiving_days) ? [...new Set(b.receiving_days.map(Number))].sort((x, y) => x - y) : [1, 2, 3, 4, 5];
  if (!days.length || days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) return { error: 'invalid_receiving_days' };
  const openTime = str(b.open_time) || '08:00';
  const closeTime = str(b.close_time) || '16:00';
  if (!TIME_RE.test(openTime) || !TIME_RE.test(closeTime) || openTime >= closeTime) return { error: 'invalid_receiving_hours' };

  const maxVehicle = str(b.max_vehicle) || 'any';
  if (!VEHICLES.includes(maxVehicle)) return { error: 'invalid_max_vehicle', valid: VEHICLES };
  const maxGross = optNum(b.max_gross_tons);
  if (maxGross !== null && (!Number.isFinite(maxGross) || maxGross <= 0 || maxGross > 9999)) return { error: 'invalid_max_gross_tons' };
  const unload = optNum(b.unload_tons_per_day);
  if (unload !== null && (!Number.isFinite(unload) || unload <= 0 || unload > 999999)) return { error: 'invalid_unload_tons_per_day' };
  const lat = optNum(b.lat);
  const lng = optNum(b.lng);
  if ((lat === null) !== (lng === null)) return { error: 'invalid_location' };
  if (lat !== null && (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)) {
    return { error: 'invalid_location' };
  }
  return {
    value: {
      name, address, province, contactName, phone, notes, days, openTime, closeTime, maxVehicle,
      maxGross, unload, lat, lng, hasWeighbridge: b.has_weighbridge === true, hasForklift: b.has_forklift === true,
      isDefault: b.is_default === true,
    },
  };
}

function readSpecParameters(list) {
  if (!Array.isArray(list) || list.length > 30) return { error: 'invalid_parameters' };
  const keys = new Set();
  const out = [];
  for (const p of list) {
    const key = str(p && p.key);
    const name = str(p && p.name);
    const unit = str(p && p.unit);
    const min = optNum(p && p.min);
    const max = optNum(p && p.max);
    if (!/^[A-Za-z0-9_]{1,20}$/.test(key) || keys.has(key)) return { error: 'invalid_parameter_key', key };
    if (name.length < 1 || name.length > 100 || unit.length > 20) return { error: 'invalid_parameter', key };
    if ((min !== null && !Number.isFinite(min)) || (max !== null && !Number.isFinite(max))
      || (min !== null && max !== null && min > max)) return { error: 'invalid_parameter_range', key };
    // สูตรปรับราคา (grant_group_buy_quality.sql): หัก % ต่อ 1 หน่วยที่นอกเกณฑ์ · ส่วนต่างเกินค่านี้ = Class D
    const deduct = optNum(p && p.deduct_percent);
    const reject = optNum(p && p.reject_deviation);
    if (deduct !== null && (!Number.isFinite(deduct) || deduct < 0 || deduct > 100)) return { error: 'invalid_deduct_percent', key };
    if (reject !== null && (!Number.isFinite(reject) || reject <= 0)) return { error: 'invalid_reject_deviation', key };
    // ค่าเป้าหมาย + วิธีทดสอบ (แม่แบบคุณภาพแบบยืดหยุ่น — ระบบจัดซื้อวัตถุดิบอาหารสัตว์)
    const target = optNum(p && p.target);
    const method = str(p && p.method);
    if (target !== null && (!Number.isFinite(target) || (min !== null && target < min) || (max !== null && target > max))) return { error: 'invalid_parameter_target', key };
    if (method.length > 100) return { error: 'invalid_parameter_method', key };
    keys.add(key);
    const row = { key, name, unit, min, max, required: p.required !== false };
    if (target !== null) row.target = target;
    if (method) row.method = method;
    if (deduct !== null) row.deduct_percent = deduct;
    if (reject !== null) row.reject_deviation = reject;
    out.push(row);
  }
  return { value: out };
}

const PRICE_RULES = {
  class_b_max_percent: [0, 100], class_c_max_percent: [0, 100], weight_tolerance_percent: [0, 20], seller_response_hours: [1, 336],
};
function readPriceAdjustment(v) {
  if (v === undefined || v === null || v === '') return { value: null };
  if (typeof v !== 'object' || Array.isArray(v)) return { error: 'invalid_price_adjustment' };
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(PRICE_RULES)) {
    const n = optNum(v[k]);
    if (n === null) continue;
    if (!Number.isFinite(n) || n < lo || n > hi) return { error: 'invalid_price_adjustment', field: k, min: lo, max: hi };
    out[k] = n;
  }
  if (out.class_b_max_percent !== undefined && out.class_c_max_percent !== undefined && out.class_b_max_percent > out.class_c_max_percent) {
    return { error: 'invalid_price_adjustment', field: 'class_b_max_percent' };
  }
  return { value: Object.keys(out).length ? out : null };
}

function readSpec(body) {
  const b = body || {};
  const specCode = str(b.spec_code).toUpperCase();
  const name = str(b.name);
  const category = str(b.category) || 'input_product';
  const unit = str(b.unit);
  const packSize = str(b.pack_size) || null;
  const standardReference = str(b.standard_reference) || null;
  const description = str(b.description) || null;
  if (!/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(specCode)) return { error: 'invalid_spec_code' };
  if (name.length < 2 || name.length > 200) return { error: 'invalid_spec_name' };
  if (!CATEGORIES.includes(category)) return { error: 'invalid_category', valid: CATEGORIES };
  if (unit.length < 1 || unit.length > 40) return { error: 'invalid_unit' };
  if (packSize && packSize.length > 100) return { error: 'invalid_pack_size' };
  if (standardReference && standardReference.length > 300) return { error: 'invalid_standard_reference' };
  if (description && description.length > 2000) return { error: 'invalid_description' };
  const params = readSpecParameters(b.parameters === undefined ? [] : b.parameters);
  if (params.error) return params;
  const pa = readPriceAdjustment(b.price_adjustment);
  if (pa.error) return pa;
  return { value: { specCode, name, category, unit, packSize, standardReference, description, parameters: params.value, priceAdjustment: pa.value } };
}

const POINT_COLUMNS = `point_id, org_id, name, address, province, lat, lng, receiving_days,
  to_char(open_time, 'HH24:MI') AS open_time, to_char(close_time, 'HH24:MI') AS close_time,
  max_vehicle, max_gross_tons, has_weighbridge, has_forklift, unload_tons_per_day,
  contact_name, contact_phone, notes, is_default, active, created_at, updated_at`;

const SPEC_COLUMNS = `spec_id, spec_code, version, name, category, unit, pack_size, standard_reference, description,
  parameters, price_adjustment, status, created_at, updated_at, activated_at, retired_at`;

module.exports = { readReceivingPoint, readSpec, POINT_COLUMNS, SPEC_COLUMNS, VEHICLES };
