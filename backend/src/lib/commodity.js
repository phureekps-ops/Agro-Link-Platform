/**
 * ทะเบียนสินค้า + หน่วย (db/grant_feed_procurement_f1.sql) — ใช้ร่วมกันทุกสินค้า (ข้าว · วัตถุดิบอาหารสัตว์ · อื่น ๆ)
 *
 *   loadCommodity(c, id, { activeOnly })   สินค้า + หน่วยที่ใช้ได้ (หน่วยกลาง + หน่วยเฉพาะสินค้า)
 *   toTons(commodity, unitCode, qty)       แปลงเป็นตัน (ปัดทศนิยม 3 ตำแหน่ง) — หน่วยที่ไม่รองรับ = CommodityError
 *   readCommodity(body) / readUnit(body)   ตรวจข้อมูลจากหน้าแอดมิน
 *   COMMODITY_LIST_SQL                     สินค้า + หน่วย + แม่แบบคุณภาพ (json)
 */
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const optNum = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CATEGORIES = ['grain', 'energy', 'protein', 'protein_energy', 'by_product', 'fat', 'mineral', 'chemical_fertilizer', 'organic_fertilizer', 'other'];
const DOMAINS = ['rice', 'feed', 'fertilizer', 'other'];

class CommodityError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}

const COMMODITY_LIST_SQL = `
  SELECT c.commodity_id, c.code, c.name_th, c.name_en, c.domain, c.category, c.forms, c.grades, c.default_unit, c.standard_packaging,
         c.storage_requirements, c.shelf_life_days, c.spec_id, c.active, c.sort_order, c.compliance_required,
         (SELECT COALESCE(json_agg(json_build_object('unit_id', u.unit_id, 'unit_code', u.unit_code, 'name_th', u.name_th,
                   'tons_per_unit', u.tons_per_unit, 'specific', u.commodity_id IS NOT NULL, 'active', u.active)
                   ORDER BY u.tons_per_unit DESC), '[]'::json)
            FROM procurement.commodity_unit u WHERE (u.commodity_id = c.commodity_id OR u.commodity_id IS NULL)) AS units,
         (SELECT json_build_object('spec_id', s.spec_id, 'spec_code', s.spec_code, 'version', s.version, 'name', s.name, 'parameters', s.parameters, 'status', s.status)
            FROM procurement.product_spec s WHERE s.spec_id = c.spec_id) AS spec
    FROM procurement.commodity c`;

async function loadCommodity(c, id, { activeOnly = true } = {}) {
  if (!UUID_RE.test(String(id || ''))) throw new CommodityError(400, 'commodity_not_found');
  const row = (await c.query(`${COMMODITY_LIST_SQL} WHERE c.commodity_id = $1`, [id])).rows[0];
  if (!row || (activeOnly && !row.active)) throw new CommodityError(400, 'commodity_not_found');
  return row;
}

function toTons(commodity, unitCode, qty) {
  const u = (commodity.units || []).find((x) => x.unit_code === unitCode && x.active);
  if (!u) throw new CommodityError(400, 'unit_not_supported', { units: (commodity.units || []).filter((x) => x.active).map((x) => x.unit_code) });
  if (qty === null || qty === undefined) return null;
  return r3(Number(qty) * Number(u.tons_per_unit));
}

function readCommodity(b) {
  const list = (v) => (Array.isArray(v) ? [...new Set(v.map((x) => str(x)).filter(Boolean))] : []);
  const v = {
    code: str(b.code).toUpperCase(), nameTh: str(b.name_th), nameEn: str(b.name_en) || null, domain: str(b.domain) || 'feed',
    category: str(b.category), forms: list(b.forms), grades: list(b.grades), packaging: str(b.standard_packaging) || null,
    storage: str(b.storage_requirements) || null, shelf: optNum(b.shelf_life_days), specId: str(b.spec_id) || null,
    active: b.active !== false, sort: optNum(b.sort_order) ?? 100, compliance: b.compliance_required === undefined || b.compliance_required === null ? null : b.compliance_required === true,
  };
  if (!/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(v.code)) return { error: 'invalid_code' };
  if (v.nameTh.length < 2 || v.nameTh.length > 120) return { error: 'invalid_name_th' };
  if (v.nameEn && v.nameEn.length > 120) return { error: 'invalid_name_en' };
  if (!DOMAINS.includes(v.domain)) return { error: 'invalid_domain' };
  if (!CATEGORIES.includes(v.category)) return { error: 'invalid_category', valid: CATEGORIES };
  if (v.forms.length > 10 || v.forms.some((x) => !/^[a-z_]{2,20}$/.test(x))) return { error: 'invalid_forms' };
  if (v.grades.length > 30 || v.grades.some((x) => x.length > 80)) return { error: 'invalid_grades' };
  if (v.packaging && v.packaging.length > 200) return { error: 'invalid_packaging' };
  if (v.storage && v.storage.length > 500) return { error: 'invalid_storage' };
  if (v.shelf !== null && !(Number.isInteger(v.shelf) && v.shelf > 0)) return { error: 'invalid_shelf_life' };
  if (v.specId && !UUID_RE.test(v.specId)) return { error: 'spec_not_found' };
  if (!Number.isInteger(v.sort)) return { error: 'invalid_sort_order' };
  return { value: v };
}

function readUnit(b) {
  const v = { code: str(b.unit_code).toLowerCase(), nameTh: str(b.name_th), factor: optNum(b.tons_per_unit), active: b.active !== false };
  if (!/^[a-z0-9_]{1,20}$/.test(v.code)) return { error: 'invalid_unit_code' };
  if (v.nameTh.length < 1 || v.nameTh.length > 60) return { error: 'invalid_unit_name' };
  if (!(v.factor > 0 && v.factor < 1e6)) return { error: 'invalid_tons_per_unit' };
  return { value: v };
}

module.exports = { CommodityError, COMMODITY_LIST_SQL, loadCommodity, toTons, readCommodity, readUnit, CATEGORIES, DOMAINS, r3, optNum, str };
