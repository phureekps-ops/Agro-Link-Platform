const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const CM = require('../lib/commodity');
const { loadMe, need, createRequirement, txn } = require('./ricetrade');

const router = express.Router();

/**
 * ระบบจัดซื้อสินค้าเกษตร F1 (db/grant_feed_procurement_f1.sql) — ทะเบียนสินค้า · โรงงานผู้ซื้อ · สินค้าพร้อมขาย · พยากรณ์ความต้องการรายเดือน
 * mount ที่ /ricetrade ต่อจาก routes/ricetrade.js และ routes/ricefinance.js
 *
 *   GET  /commodities                           ทุกองค์กร: สินค้าที่เปิดใช้ + หน่วย + แม่แบบคุณภาพ
 *   GET/PUT /supplier-profile                   ผู้ขาย: ประเภทย่อย (ผู้นำเข้า ผู้ค้าส่ง โรงงานแปรรูป กลุ่มเกษตรกร …)
 *   GET  /factory-today                         โรงงานอาหารสัตว์: งานวันนี้ (lib/factoryToday.js)
 *   GET  /factories · PUT /factories/:pointId   ผู้ซื้อ: ข้อมูลโรงงานของจุดรับสินค้า (ประเภท กำลังผลิต ความจุคลัง)
 *   GET  /supply/mine · POST /supply · PUT /supply/:id · POST /supply/:id/status   ผู้ขาย: สินค้าพร้อมขาย/กำลังผลิต
 *   GET  /supply?commodity_id=&province=         ผู้ซื้อ: ค้นหาแหล่งสินค้าที่เปิดอยู่
 *   GET  /forecasts?year= · POST /forecasts · PUT /forecasts/:id · POST /forecasts/:id/approve|close   ผู้ซื้อ (ความลับของผู้ซื้อ)
 *   GET  /forecasts/summary?year=                ผู้ซื้อ: สรุปรายเดือน × สินค้า และรายโรงงาน (พยากรณ์ / เผยแพร่ / ทำสัญญา / ส่งมอบจริง แยกกัน)
 *   POST /forecasts/:id/publish                  F2: เผยแพร่พยากรณ์ที่อนุมัติแล้วเป็นความต้องการซื้อ (ใช้ routes/ricetrade.js createRequirement)
 */
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
class HttpError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new HttpError(status, error, extra); };
const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err instanceof HttpError || err instanceof CM.CommodityError
      || (err && Number.isInteger(err.status) && err.body && err.body.error)) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const needUuid = (v, error) => { if (!UUID_RE.test(String(v || ''))) fail(404, error); };
const { str, optNum } = CM;
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const thisMonth = () => `${todayBkk().slice(0, 7)}-01`;

router.get('/commodities', wrap(async (req, res) => {
  const out = await db(req, async (c) => (await c.query(`${CM.COMMODITY_LIST_SQL} WHERE c.active ORDER BY c.sort_order, c.name_th`)).rows
    .map((x) => ({ ...x, units: x.units.filter((u) => u.active) })));
  res.json(out);
}));

// ---------------------------------------------------------------- โรงงานวันนี้
router.get('/factory-today', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'exporter');
    return require('../lib/factoryToday').today(c, me, todayBkk()); // eslint-disable-line global-require
  });
  res.set('Cache-Control', 'no-store').json(out);
}));

// ---------------------------------------------------------------- โปรไฟล์ผู้ขาย
const SUBTYPES = ['importer', 'wholesaler', 'processor', 'farmer_group', 'collector', 'trader', 'other'];
router.get('/supplier-profile', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    return (await c.query('SELECT subtypes, description, updated_at FROM procurement.supplier_profile WHERE org_id = $1', [me])).rows[0]
      || { subtypes: [], description: null };
  });
  res.json(out);
}));
router.put('/supplier-profile', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const b = req.body || {};
  const subtypes = Array.isArray(b.subtypes) ? [...new Set(b.subtypes.map(String))] : [];
  const description = str(b.description) || null;
  if (subtypes.some((x) => !SUBTYPES.includes(x))) fail(400, 'invalid_subtypes', { valid: SUBTYPES });
  if (description && description.length > 1000) fail(400, 'invalid_description');
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    const row = (await c.query(
      `INSERT INTO procurement.supplier_profile (org_id, subtypes, description) VALUES ($1, $2, $3)
       ON CONFLICT (org_id) DO UPDATE SET subtypes = EXCLUDED.subtypes, description = EXCLUDED.description, updated_at = now()
       RETURNING subtypes, description, updated_at`, [me, subtypes, description],
    )).rows[0];
    await logAccess(c, 'write', 'procurement.supplier_profile', me);
    return row;
  });
  res.json(out);
}));

// ---------------------------------------------------------------- โรงงานของผู้ซื้อ
const FACTORY_TYPES = ['feed_mill', 'integrated_livestock', 'farm_feed', 'rice_packing', 'processing_plant', 'export_warehouse', 'other'];
router.get('/factories', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'exporter');
    return (await c.query(
      `SELECT p.point_id, p.name, p.address, p.province, p.lat, p.lng, p.unload_tons_per_day, p.active,
              f.factory_type, f.production_capacity_tpm, f.monthly_production_t, f.storage_capacity_t, f.procurement_contact
         FROM procurement.receiving_point p LEFT JOIN procurement.buyer_factory f ON f.point_id = p.point_id
        WHERE p.org_id = $1 ORDER BY p.active DESC, p.name`, [me],
    )).rows;
  });
  res.json(out);
}));
router.put('/factories/:pointId', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.pointId, 'receiving_point_not_found');
  const b = req.body || {};
  const v = {
    type: str(b.factory_type), cap: optNum(b.production_capacity_tpm), prod: optNum(b.monthly_production_t),
    storage: optNum(b.storage_capacity_t), contact: str(b.procurement_contact) || null,
  };
  if (!FACTORY_TYPES.includes(v.type)) fail(400, 'invalid_factory_type', { valid: FACTORY_TYPES });
  for (const [k, n] of [['production_capacity_tpm', v.cap], ['storage_capacity_t', v.storage]]) {
    if (n !== null && !(n > 0 && n < 1e9)) fail(400, `invalid_${k}`);
  }
  if (v.prod !== null && !(v.prod >= 0 && v.prod < 1e9)) fail(400, 'invalid_monthly_production_t');
  if (v.cap !== null && v.prod !== null && v.prod > v.cap) fail(400, 'production_exceeds_capacity');
  if (v.contact && v.contact.length > 200) fail(400, 'invalid_procurement_contact');
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'exporter');
    const p = (await c.query('SELECT point_id FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2', [req.params.pointId, me])).rows[0];
    if (!p) fail(404, 'receiving_point_not_found');
    const row = (await c.query(
      `INSERT INTO procurement.buyer_factory (point_id, factory_type, production_capacity_tpm, monthly_production_t, storage_capacity_t, procurement_contact)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (point_id) DO UPDATE SET factory_type = EXCLUDED.factory_type, production_capacity_tpm = EXCLUDED.production_capacity_tpm,
         monthly_production_t = EXCLUDED.monthly_production_t, storage_capacity_t = EXCLUDED.storage_capacity_t,
         procurement_contact = EXCLUDED.procurement_contact, updated_at = now()
       RETURNING *`, [p.point_id, v.type, v.cap, v.prod, v.storage, v.contact],
    )).rows[0];
    await logAccess(c, 'write', 'procurement.buyer_factory', p.point_id);
    return row;
  });
  res.json(out);
}));

// ---------------------------------------------------------------- สินค้าพร้อมขาย / กำลังผลิต
async function readListing(c, b) {
  const com = await CM.loadCommodity(c, str(b.commodity_id));
  const unit = str(b.unit_code) || 'ton';
  const v = {
    commodityId: com.commodity_id, grade: str(b.grade) || null, unit, available: optNum(b.available_qty), expected: optNum(b.expected_qty),
    moq: optNum(b.moq_qty), cert: str(b.quality_certificate) || null, source: str(b.production_source) || null,
    location: str(b.warehouse_location), province: str(b.province), from: str(b.available_from) || null,
    price: optNum(b.price_indication), basis: str(b.price_basis) || 'ex_warehouse', note: str(b.note) || null,
  };
  if (v.grade && v.grade.length > 80) fail(400, 'invalid_grade');
  if (!(v.available >= 0 && v.available < 1e9)) fail(400, 'invalid_available_qty');
  if (v.expected !== null && !(v.expected >= 0 && v.expected < 1e9)) fail(400, 'invalid_expected_qty');
  if (v.moq !== null && !(v.moq >= 0 && v.moq < 1e9)) fail(400, 'invalid_moq_qty');
  if (v.cert && v.cert.length > 300) fail(400, 'invalid_quality_certificate');
  if (v.source && v.source.length > 300) fail(400, 'invalid_production_source');
  if (v.location.length < 2 || v.location.length > 300) fail(400, 'invalid_warehouse_location');
  if (v.province.length < 2 || v.province.length > 100) fail(400, 'invalid_province');
  if (v.from && !DATE_RE.test(v.from)) fail(400, 'invalid_available_from');
  if (v.price !== null && !(v.price > 0 && v.price < 1e8)) fail(400, 'invalid_price_indication');
  if (!['ex_warehouse', 'delivered'].includes(v.basis)) fail(400, 'invalid_price_basis');
  if (v.note && v.note.length > 500) fail(400, 'invalid_note');
  v.availableT = CM.toTons(com, unit, v.available);
  v.expectedT = CM.toTons(com, unit, v.expected);
  v.moqT = CM.toTons(com, unit, v.moq);
  return v;
}
const LISTING_COLS = `l.listing_id, l.org_id, l.commodity_id, cm.code AS commodity_code, cm.name_th AS commodity_name, l.grade, l.unit_code,
  l.available_qty, l.expected_qty, l.moq_qty, l.available_tons, l.expected_tons, l.moq_tons, l.quality_certificate, l.production_source,
  l.warehouse_location, l.province, to_char(l.available_from, 'YYYY-MM-DD') AS available_from, l.price_indication, l.price_basis, l.status,
  l.note, l.created_at, l.updated_at`;
const LISTING_FROM = `procurement.supply_listing l JOIN procurement.commodity cm ON cm.commodity_id = l.commodity_id`;
const listingParams = (v) => [v.commodityId, v.grade, v.unit, v.available, v.expected, v.moq, v.availableT, v.expectedT, v.moqT, v.cert, v.source,
  v.location, v.province, v.from, v.price, v.basis, v.note];

router.get('/supply/mine', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    return (await c.query(`SELECT ${LISTING_COLS} FROM ${LISTING_FROM} WHERE l.org_id = $1 ORDER BY l.status, cm.sort_order, l.updated_at DESC`, [me])).rows;
  });
  res.json(out);
}));
router.post('/supply', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    const v = await readListing(c, req.body || {});
    const row = (await c.query(
      `INSERT INTO procurement.supply_listing (org_id, commodity_id, grade, unit_code, available_qty, expected_qty, moq_qty, available_tons, expected_tons,
         moq_tons, quality_certificate, production_source, warehouse_location, province, available_from, price_indication, price_basis, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING listing_id`, [me, ...listingParams(v)],
    )).rows[0];
    await logAccess(c, 'write', 'procurement.supply_listing', row.listing_id);
    return (await c.query(`SELECT ${LISTING_COLS} FROM ${LISTING_FROM} WHERE l.listing_id = $1`, [row.listing_id])).rows[0];
  });
  res.status(201).json(out);
}));
router.put('/supply/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'listing_not_found');
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    const v = await readListing(c, req.body || {});
    const x = await c.query(
      `UPDATE procurement.supply_listing SET commodity_id = $3, grade = $4, unit_code = $5, available_qty = $6, expected_qty = $7, moq_qty = $8,
              available_tons = $9, expected_tons = $10, moq_tons = $11, quality_certificate = $12, production_source = $13, warehouse_location = $14,
              province = $15, available_from = $16, price_indication = $17, price_basis = $18, note = $19, updated_at = now()
        WHERE listing_id = $1 AND org_id = $2 AND status <> 'closed'`, [req.params.id, me, ...listingParams(v)],
    );
    if (!x.rowCount) fail(404, 'listing_not_found');
    await logAccess(c, 'write', 'procurement.supply_listing', req.params.id);
    return (await c.query(`SELECT ${LISTING_COLS} FROM ${LISTING_FROM} WHERE l.listing_id = $1`, [req.params.id])).rows[0];
  });
  res.json(out);
}));
router.post('/supply/:id/status', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'listing_not_found');
  const status = str(req.body && req.body.status);
  if (!['active', 'paused', 'closed'].includes(status)) fail(400, 'invalid_status');
  await db(req, async (c) => {
    need(await loadMe(c, me), 'supplier');
    const x = await c.query(
      `UPDATE procurement.supply_listing SET status = $3, updated_at = now() WHERE listing_id = $1 AND org_id = $2 AND status <> 'closed'`,
      [req.params.id, me, status],
    );
    if (!x.rowCount) fail(404, 'listing_not_found');
    await logAccess(c, 'write', 'procurement.supply_listing', req.params.id);
  });
  res.json({ status });
}));
/** ผู้ซื้อที่ผ่าน KYB ค้นหาแหล่งสินค้า — เห็นเฉพาะรายการที่เปิดอยู่ของผู้ขายที่ผ่าน KYB */
router.get('/supply', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const commodityId = str(req.query.commodity_id);
  const province = str(req.query.province);
  if (commodityId && !UUID_RE.test(commodityId)) fail(400, 'commodity_not_found');
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'exporter');
    return (await c.query(
      `SELECT ${LISTING_COLS}, o.org_name AS supplier_name, COALESCE(sp.subtypes, '{}') AS supplier_subtypes,
              (SELECT array_agg(r.role_type ORDER BY r.role_type) FROM identity.organization_role r
                WHERE r.org_id = o.org_id AND r.status = 'Verified' AND r.role_type IN ('Mill', 'Cooperative', 'RiceCollector', 'FeedSupplier', 'InputSupplier')) AS supplier_roles
         FROM ${LISTING_FROM} JOIN identity.organization o ON o.org_id = l.org_id
         LEFT JOIN procurement.supplier_profile sp ON sp.org_id = l.org_id
        WHERE l.status = 'active' AND o.kyb_status = 'Verified' AND l.org_id <> $1
          AND ($2 = '' OR l.commodity_id::text = $2) AND ($3 = '' OR l.province ILIKE '%' || $3 || '%')
        ORDER BY cm.sort_order, l.available_tons DESC LIMIT 300`, [me, commodityId, province],
    )).rows;
  });
  res.json(out);
}));

// ---------------------------------------------------------------- พยากรณ์ความต้องการรายเดือน
async function readForecast(c, me, b) {
  const com = await CM.loadCommodity(c, str(b.commodity_id));
  const month = str(b.forecast_month);
  if (!MONTH_RE.test(month)) fail(400, 'invalid_forecast_month');
  const v = {
    pointId: str(b.point_id), commodityId: com.commodity_id, grade: str(b.grade) || null, month: `${month}-01`, unit: str(b.unit_code) || 'ton',
    est: optNum(b.est_qty), min: optNum(b.min_qty), max: optNum(b.max_qty), price: optNum(b.target_price), by: str(b.required_by) || null,
    specId: str(b.spec_id) || null, qnote: str(b.quality_note) || null, note: str(b.note) || null,
  };
  if (v.month < thisMonth()) fail(400, 'forecast_month_in_past');
  if (!UUID_RE.test(v.pointId)) fail(400, 'factory_required');
  const p = (await c.query('SELECT point_id FROM procurement.receiving_point WHERE point_id = $1 AND org_id = $2 AND active', [v.pointId, me])).rows[0];
  if (!p) fail(400, 'factory_required');
  if (v.grade && v.grade.length > 80) fail(400, 'invalid_grade');
  if (!(v.est > 0 && v.est < 1e9)) fail(400, 'invalid_est_qty');
  if (v.min !== null && !(v.min > 0 && v.min <= v.est)) fail(400, 'invalid_min_qty');
  if (v.max !== null && !(v.max >= v.est && v.max < 1e9)) fail(400, 'invalid_max_qty');
  if (v.price !== null && !(v.price > 0 && v.price < 1e8)) fail(400, 'invalid_target_price');
  if (v.by && (!DATE_RE.test(v.by) || v.by < v.month)) fail(400, 'invalid_required_by');
  if (v.specId) {
    if (!UUID_RE.test(v.specId)) fail(400, 'spec_not_found');
    const s = (await c.query(`SELECT 1 FROM procurement.product_spec WHERE spec_id = $1 AND status = 'active'`, [v.specId])).rows[0];
    if (!s) fail(400, 'spec_not_found');
  } else v.specId = com.spec_id || null;
  if (v.qnote && v.qnote.length > 1000) fail(400, 'invalid_quality_note');
  if (v.note && v.note.length > 500) fail(400, 'invalid_note');
  v.estT = CM.toTons(com, v.unit, v.est);
  v.minT = CM.toTons(com, v.unit, v.min);
  v.maxT = CM.toTons(com, v.unit, v.max);
  return v;
}
const FORECAST_COLS = `f.forecast_id, f.point_id, p.name AS factory_name, p.province AS factory_province, f.commodity_id, cm.code AS commodity_code,
  cm.name_th AS commodity_name, f.grade, to_char(f.forecast_month, 'YYYY-MM') AS forecast_month, f.unit_code, f.est_qty, f.min_qty, f.max_qty,
  f.est_tons, f.min_tons, f.max_tons, f.target_price, to_char(f.required_by, 'YYYY-MM-DD') AS required_by, f.spec_id, s.spec_code, f.quality_note,
  f.note, f.status, f.revision, f.published_round_id, f.approved_at, f.closed_at, f.created_at, f.updated_at,
  CASE WHEN f.target_price IS NULL THEN NULL ELSE round(f.est_tons * f.target_price, 2) END AS est_value,
  pr.round_no AS published_round_no, pr.status AS published_round_status, pr.quantity AS published_tons,
  (SELECT COALESCE(SUM(a.quantity), 0) FROM procurement.sourcing_allocation a WHERE a.round_id = f.published_round_id AND a.state = 'accepted') AS contracted_tons,
  (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d WHERE d.round_id = f.published_round_id AND d.status = 'confirmed') AS delivered_tons`;
const FORECAST_FROM = `procurement.demand_forecast f JOIN procurement.receiving_point p ON p.point_id = f.point_id
  LEFT JOIN procurement.sourcing_round pr ON pr.round_id = f.published_round_id
  JOIN procurement.commodity cm ON cm.commodity_id = f.commodity_id LEFT JOIN procurement.product_spec s ON s.spec_id = f.spec_id`;
const forecastParams = (v) => [v.pointId, v.commodityId, v.grade, v.month, v.unit, v.est, v.min, v.max, v.estT, v.minT, v.maxT, v.price, v.by,
  v.specId, v.qnote, v.note];
const yearOf = (q) => { const y = Number(q || todayBkk().slice(0, 4)); if (!(Number.isInteger(y) && y >= 2020 && y <= 2100)) fail(400, 'invalid_year'); return y; };

router.get('/forecasts', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const y = yearOf(req.query.year);
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'exporter');
    return (await c.query(
      `SELECT ${FORECAST_COLS} FROM ${FORECAST_FROM}
        WHERE f.buyer_org_id = $1 AND extract(year FROM f.forecast_month) = $2
        ORDER BY f.forecast_month, cm.sort_order, p.name`, [me, y],
    )).rows;
  });
  res.json(out);
}));
router.post('/forecasts', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'exporter');
    const v = await readForecast(c, me, req.body || {});
    let row;
    try {
      row = (await c.query(
        `INSERT INTO procurement.demand_forecast (buyer_org_id, point_id, commodity_id, grade, forecast_month, unit_code, est_qty, min_qty, max_qty,
           est_tons, min_tons, max_tons, target_price, required_by, spec_id, quality_note, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING forecast_id`, [me, ...forecastParams(v)],
      )).rows[0];
    } catch (e) {
      if (e.code === '23505') fail(409, 'forecast_exists');
      throw e;
    }
    await logAccess(c, 'write', 'procurement.demand_forecast', row.forecast_id);
    return (await c.query(`SELECT ${FORECAST_COLS} FROM ${FORECAST_FROM} WHERE f.forecast_id = $1`, [row.forecast_id])).rows[0];
  });
  res.status(201).json(out);
}));
/** แก้ได้ก่อนเผยแพร่ · แก้รายการที่อนุมัติแล้ว = ฉบับแก้ไขใหม่ (revision + 1) กลับเป็นร่าง ต้องอนุมัติอีกครั้ง */
router.put('/forecasts/:id', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'forecast_not_found');
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'exporter');
    const cur = (await c.query('SELECT status FROM procurement.demand_forecast WHERE forecast_id = $1 AND buyer_org_id = $2 FOR UPDATE', [req.params.id, me])).rows[0];
    if (!cur) fail(404, 'forecast_not_found');
    if (!['draft', 'approved'].includes(cur.status)) fail(409, 'forecast_locked', { status: cur.status });
    const v = await readForecast(c, me, req.body || {});
    try {
      await c.query(
        `UPDATE procurement.demand_forecast SET point_id = $3, commodity_id = $4, grade = $5, forecast_month = $6, unit_code = $7, est_qty = $8,
                min_qty = $9, max_qty = $10, est_tons = $11, min_tons = $12, max_tons = $13, target_price = $14, required_by = $15, spec_id = $16,
                quality_note = $17, note = $18, status = 'draft', approved_at = NULL,
                revision = revision + CASE WHEN status = 'approved' THEN 1 ELSE 0 END, updated_at = now()
          WHERE forecast_id = $1 AND buyer_org_id = $2`, [req.params.id, me, ...forecastParams(v)],
      );
    } catch (e) {
      if (e.code === '23505') fail(409, 'forecast_exists');
      throw e;
    }
    await logAccess(c, 'write', 'procurement.demand_forecast', req.params.id);
    return (await c.query(`SELECT ${FORECAST_COLS} FROM ${FORECAST_FROM} WHERE f.forecast_id = $1`, [req.params.id])).rows[0];
  });
  res.json(out);
}));
for (const [action, from, to, stamp] of [['approve', ['draft'], 'approved', 'approved_at'], ['close', ['draft', 'approved', 'published'], 'closed', 'closed_at']]) {
  router.post(`/forecasts/:id/${action}`, wrap(async (req, res) => {
    const me = req.subject.subjectId;
    needUuid(req.params.id, 'forecast_not_found');
    await db(req, async (c) => {
      need(await loadMe(c, me), 'exporter');
      const cur = (await c.query('SELECT status FROM procurement.demand_forecast WHERE forecast_id = $1 AND buyer_org_id = $2 FOR UPDATE', [req.params.id, me])).rows[0];
      if (!cur) fail(404, 'forecast_not_found');
      if (!from.includes(cur.status)) fail(409, 'invalid_forecast_status', { status: cur.status });
      await c.query(`UPDATE procurement.demand_forecast SET status = $2, ${stamp} = now(), updated_at = now() WHERE forecast_id = $1`, [req.params.id, to]);
      await logAccess(c, 'write', 'procurement.demand_forecast', req.params.id);
    });
    res.json({ status: to });
  }));
}

/**
 * POST /forecasts/:id/publish — เผยแพร่พยากรณ์ที่อนุมัติแล้วเป็นความต้องการซื้อ (เปิดรับข้อเสนอทันที)
 * ปริมาณ/โรงงาน/สินค้า/เกรด/ราคาเป้าหมาย/สเปก มาจากพยากรณ์ · body: delivery_from?, delivery_to?, duration_minutes, procurement_method,
 * supplier_types[], invited_org_ids[], technical_eval, quality_requirements[], allocation_method, mill_confirm_hours, payment_terms, …
 */
router.post('/forecasts/:id/publish', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  needUuid(req.params.id, 'forecast_not_found');
  const b = req.body || {};
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'exporter');
    return txn(c, async () => {
      const f = (await c.query(
        `SELECT f.*, to_char(f.forecast_month, 'YYYY-MM-DD') AS month_start, to_char(f.required_by, 'YYYY-MM-DD') AS required_by_s,
                to_char((f.forecast_month + interval '1 month - 1 day')::date, 'YYYY-MM-DD') AS month_end
           FROM procurement.demand_forecast f WHERE f.forecast_id = $1 AND f.buyer_org_id = $2 FOR UPDATE`, [req.params.id, me],
      )).rows[0];
      if (!f) fail(404, 'forecast_not_found');
      // เผยแพร่ซ้ำได้เมื่อความต้องการซื้อเดิมถูกยกเลิก
      const prev = f.published_round_id
        ? (await c.query('SELECT status FROM procurement.sourcing_round WHERE round_id = $1', [f.published_round_id])).rows[0] : null;
      if (!(f.status === 'approved' || (f.status === 'published' && prev && prev.status === 'cancelled'))) fail(409, 'forecast_not_approved', { status: f.status });
      const com = await CM.loadCommodity(c, f.commodity_id, { activeOnly: false });
      const today = todayBkk();
      const from = str(b.delivery_from) || (f.month_start > today ? f.month_start : today);
      const to = str(b.delivery_to) || f.required_by_s || f.month_end;
      const row = await createRequirement(c, me, {
        ...b, commodity_id: f.commodity_id, grade: f.grade, unit_code: 'ton', quantity: Number(f.est_tons), receiving_point_id: f.point_id,
        target_price: f.target_price, spec_id: com.domain === 'rice' ? (b.spec_id || null) : f.spec_id, delivery_from: from, delivery_to: to,
        product_description: str(b.product_description) || `${com.name_th}${f.grade ? ` ${f.grade}` : ''} — ตามพยากรณ์ ${f.month_start.slice(0, 7)}`,
        notes: str(b.notes) || f.quality_note || null, buyer_type: b.buyer_type || 'domestic',
      }, { forecastId: f.forecast_id });
      await c.query(`UPDATE procurement.demand_forecast SET status = 'published', published_round_id = $2, updated_at = now() WHERE forecast_id = $1`,
        [f.forecast_id, row.round_id]);
      await logAccess(c, 'write', 'procurement.demand_forecast', f.forecast_id);
      return row;
    });
  });
  res.status(201).json(out);
}));

router.get('/forecasts/summary', wrap(async (req, res) => {
  const me = req.subject.subjectId;
  const y = yearOf(req.query.year);
  const out = await db(req, async (c) => {
    need(await loadMe(c, me), 'exporter');
    const base = `FROM procurement.demand_forecast f JOIN procurement.commodity cm ON cm.commodity_id = f.commodity_id
      LEFT JOIN procurement.sourcing_round pr ON pr.round_id = f.published_round_id AND pr.status <> 'cancelled'
      WHERE f.buyer_org_id = $1 AND extract(year FROM f.forecast_month) = $2 AND f.status <> 'closed'`;
    const byMonth = (await c.query(
      `SELECT to_char(f.forecast_month, 'YYYY-MM') AS month, cm.code AS commodity_code, cm.name_th AS commodity_name,
              SUM(f.est_tons) AS est_tons, SUM(COALESCE(f.min_tons, f.est_tons)) AS min_tons, SUM(COALESCE(f.max_tons, f.est_tons)) AS max_tons,
              SUM(f.est_tons * f.target_price) AS est_value, count(*) FILTER (WHERE f.status = 'draft') AS drafts,
              SUM(COALESCE(pr.quantity, 0)) AS published_tons,
              SUM((SELECT COALESCE(SUM(a.quantity), 0) FROM procurement.sourcing_allocation a WHERE a.round_id = pr.round_id AND a.state = 'accepted')) AS contracted_tons,
              SUM((SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d WHERE d.round_id = pr.round_id AND d.status = 'confirmed')) AS delivered_tons
         ${base} GROUP BY 1, 2, 3, cm.sort_order ORDER BY 1, cm.sort_order`, [me, y],
    )).rows;
    const byFactory = (await c.query(
      `SELECT p.name AS factory_name, cm.name_th AS commodity_name, SUM(f.est_tons) AS est_tons, SUM(f.est_tons * f.target_price) AS est_value,
              count(DISTINCT f.forecast_month) AS months
         FROM procurement.demand_forecast f JOIN procurement.commodity cm ON cm.commodity_id = f.commodity_id
         JOIN procurement.receiving_point p ON p.point_id = f.point_id
        WHERE f.buyer_org_id = $1 AND extract(year FROM f.forecast_month) = $2 AND f.status <> 'closed'
        GROUP BY p.name, cm.name_th, cm.sort_order ORDER BY p.name, cm.sort_order`, [me, y],
    )).rows;
    return { year: y, by_month: byMonth, by_factory: byFactory };
  });
  res.json(out);
}));

module.exports = router;
