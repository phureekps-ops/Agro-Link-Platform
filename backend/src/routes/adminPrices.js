const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const PI = require('../lib/priceIntel');

const router = express.Router();

/**
 * ระบบจัดซื้อ F4 (db/grant_price_intelligence_f4.sql) — ทีมงาน AgroLink · mount ที่ /admin
 *
 *   GET  /admin/price-intelligence?commodity_id=&province=&grade=&days=&months=   ค่าสรุปเต็ม (เห็นจำนวนแหล่ง + ค่าที่ต่ำกว่าเกณฑ์เปิดเผย)
 *   GET  /admin/price-references?commodity_id=                                   ราคาอ้างอิงภายนอก
 *   POST /admin/price-references                                                 { commodity_id, grade?, province?, price_type, delivery_terms, unit_price,
 *                                                                                  original_currency?, original_price?, original_unit?, price_date, source, note? }
 *   POST /admin/price-references/:id/delete
 *   GET  /admin/commodity-tower?days=90                                          Control Tower รายสินค้า
 */
router.use(['/price-intelligence', '/price-references', '/commodity-tower'], requireAuth, requirePlatform);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const intIn = (v, d, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : d; };
const TYPES = ['import', 'market', 'farm_gate', 'factory', 'export', 'other'];
const TERMS = ['delivered', 'ex_source', 'cif', 'fob'];

router.get('/price-intelligence', async (req, res, next) => {
  const cid = str(req.query.commodity_id);
  if (!UUID_RE.test(cid)) return res.status(400).json({ error: 'commodity_not_found' });
  try {
    const out = await db(req, async (c) => PI.summary(c, {
      commodityId: cid, province: str(req.query.province) || null, grade: str(req.query.grade) || null,
      days: intIn(req.query.days, 90, 7, 730), months: intIn(req.query.months, 12, 3, 36), admin: true,
    }));
    return res.json(out);
  } catch (err) { return next(err); }
});

router.get('/price-references', async (req, res, next) => {
  const cid = str(req.query.commodity_id);
  try {
    const out = await db(req, async (c) => (await c.query(
      `SELECT p.ref_id, p.commodity_id, cm.name_th AS commodity_name, p.grade, p.province, p.price_type, p.delivery_terms, p.unit_price,
              p.original_currency, p.original_price, p.original_unit, to_char(p.price_date, 'YYYY-MM-DD') AS price_date, p.source, p.note, p.created_at
         FROM procurement.price_reference p JOIN procurement.commodity cm ON cm.commodity_id = p.commodity_id
        WHERE p.status = 'active' AND ($1::uuid IS NULL OR p.commodity_id = $1) ORDER BY p.price_date DESC, p.created_at DESC LIMIT 300`,
      [UUID_RE.test(cid) ? cid : null],
    )).rows);
    return res.json(out);
  } catch (err) { return next(err); }
});

router.post('/price-references', async (req, res, next) => {
  const b = req.body || {};
  const v = {
    cid: str(b.commodity_id), grade: str(b.grade) || null, province: str(b.province) || null, type: str(b.price_type), terms: str(b.delivery_terms),
    price: Number(b.unit_price), cur: str(b.original_currency).toUpperCase() || null, oprice: b.original_price === undefined || b.original_price === null || b.original_price === '' ? null : Number(b.original_price),
    ounit: str(b.original_unit) || null, date: str(b.price_date), source: str(b.source), note: str(b.note) || null,
  };
  const bad = (error) => res.status(400).json({ error });
  if (!UUID_RE.test(v.cid)) return bad('commodity_not_found');
  if (!TYPES.includes(v.type)) return bad('invalid_price_type');
  if (!TERMS.includes(v.terms)) return bad('invalid_delivery_terms');
  if (!(v.price > 0 && v.price < 1e8)) return bad('invalid_unit_price');
  if (!DATE_RE.test(v.date) || v.date > new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)) return bad('invalid_price_date');
  if (v.source.length < 2 || v.source.length > 300) return bad('source_required');
  if ((v.cur === null) !== (v.oprice === null) || (v.cur && !/^[A-Z]{3}$/.test(v.cur)) || (v.oprice !== null && !(v.oprice > 0))) return bad('invalid_original_price');
  if ((v.grade && v.grade.length > 80) || (v.province && v.province.length > 100) || (v.note && v.note.length > 500) || (v.ounit && v.ounit.length > 40)) return bad('invalid_field');
  try {
    const out = await db(req, async (c) => {
      const cm = (await c.query('SELECT 1 FROM procurement.commodity WHERE commodity_id = $1', [v.cid])).rows[0];
      if (!cm) return null;
      const row = (await c.query(
        `INSERT INTO procurement.price_reference (commodity_id, grade, province, price_type, delivery_terms, unit_price, original_currency, original_price,
           original_unit, price_date, source, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING ref_id`,
        [v.cid, v.grade, v.province, v.type, v.terms, v.price, v.cur, v.oprice, v.ounit, v.date, v.source, v.note],
      )).rows[0];
      await logAccess(c, 'write', 'procurement.price_reference', row.ref_id);
      return row;
    });
    if (!out) return bad('commodity_not_found');
    return res.status(201).json(out);
  } catch (err) { return next(err); }
});

router.post('/price-references/:id/delete', async (req, res, next) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'reference_not_found' });
  try {
    const n = await db(req, async (c) => {
      const x = await c.query(`UPDATE procurement.price_reference SET status = 'deleted' WHERE ref_id = $1 AND status = 'active'`, [req.params.id]);
      if (x.rowCount) await logAccess(c, 'write', 'procurement.price_reference', req.params.id);
      return x.rowCount;
    });
    return n ? res.json({ status: 'deleted' }) : res.status(404).json({ error: 'reference_not_found' });
  } catch (err) { return next(err); }
});

/** Control Tower รายสินค้า: ความต้องการ → สัญญา → ส่งมอบ · มูลค่า · ราคาเฉลี่ย · คุณภาพการรับ · สัญญาระยะยาว · ผู้ซื้อ/ผู้ขาย (ช่วง days วันล่าสุด) */
router.get('/commodity-tower', async (req, res, next) => {
  const days = intIn(req.query.days, 90, 7, 730);
  try {
    const out = await db(req, async (c) => (await c.query(
      `WITH p AS (SELECT now() - make_interval(days => $1) AS since)
       SELECT cm.commodity_id, cm.code, cm.name_th, cm.domain,
              (SELECT count(*) FROM procurement.sourcing_round r WHERE r.commodity_id = cm.commodity_id AND r.status = 'open')::int AS open_rounds,
              (SELECT COALESCE(SUM(r.quantity), 0) FROM procurement.sourcing_round r, p WHERE r.commodity_id = cm.commodity_id AND r.created_at >= p.since
                  AND r.status <> 'cancelled') AS published_tons,
              (SELECT COALESCE(SUM(a.quantity), 0) FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id, p
                WHERE r.commodity_id = cm.commodity_id AND a.state = 'accepted' AND COALESCE(a.mill_decided_at, a.created_at) >= p.since) AS contracted_tons,
              (SELECT COALESCE(SUM(a.quantity * a.unit_price), 0) FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id, p
                WHERE r.commodity_id = cm.commodity_id AND a.state = 'accepted' AND COALESCE(a.mill_decided_at, a.created_at) >= p.since) AS contracted_value,
              (SELECT round(SUM(a.quantity * CASE WHEN a.price_basis = 'delivered' THEN a.unit_price ELSE a.unit_price + a.transport_per_unit END)
                      / NULLIF(SUM(a.quantity) FILTER (WHERE a.price_basis = 'delivered' OR a.transport_per_unit IS NOT NULL), 0), 2)
                 FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id, p
                WHERE r.commodity_id = cm.commodity_id AND a.state = 'accepted' AND COALESCE(a.mill_decided_at, a.created_at) >= p.since
                  AND (a.price_basis = 'delivered' OR a.transport_per_unit IS NOT NULL)) AS avg_delivered_price,
              (SELECT COALESCE(SUM(d.quantity) FILTER (WHERE d.status = 'confirmed'), 0) FROM procurement.sourcing_delivery d
                 JOIN procurement.sourcing_round r ON r.round_id = d.round_id, p WHERE r.commodity_id = cm.commodity_id AND d.delivered_on >= p.since::date) AS delivered_tons,
              (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d JOIN procurement.sourcing_round r ON r.round_id = d.round_id
                WHERE r.commodity_id = cm.commodity_id AND d.status = 'recorded') AS in_transit_tons,
              (SELECT COALESCE(SUM(d.quantity) FILTER (WHERE d.status = 'rejected'), 0) FROM procurement.sourcing_delivery d
                 JOIN procurement.sourcing_round r ON r.round_id = d.round_id, p WHERE r.commodity_id = cm.commodity_id AND d.delivered_on >= p.since::date) AS rejected_tons,
              (SELECT COALESCE(SUM(d.quantity) FILTER (WHERE d.status = 'confirmed' AND d.acceptance = 'conditional'), 0) FROM procurement.sourcing_delivery d
                 JOIN procurement.sourcing_round r ON r.round_id = d.round_id, p WHERE r.commodity_id = cm.commodity_id AND d.delivered_on >= p.since::date) AS conditional_tons,
              (SELECT count(*) FROM procurement.framework_agreement f WHERE f.commodity_id = cm.commodity_id AND f.status = 'active'
                  AND f.valid_to >= (now() AT TIME ZONE 'Asia/Bangkok')::date)::int AS active_frameworks,
              (SELECT count(DISTINCT r.exporter_org_id) FROM procurement.sourcing_round r, p WHERE r.commodity_id = cm.commodity_id AND r.created_at >= p.since)::int AS buyers,
              (SELECT count(DISTINCT a.mill_org_id) FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id, p
                WHERE r.commodity_id = cm.commodity_id AND a.state = 'accepted' AND COALESCE(a.mill_decided_at, a.created_at) >= p.since)::int AS suppliers,
              (SELECT COALESCE(SUM(l.available_tons), 0) FROM procurement.supply_listing l WHERE l.commodity_id = cm.commodity_id AND l.status = 'active') AS available_tons
         FROM procurement.commodity cm WHERE cm.active ORDER BY cm.sort_order`, [days],
    )).rows.filter((x) => Number(x.published_tons) || Number(x.contracted_tons) || Number(x.available_tons) || x.open_rounds || x.active_frameworks || Number(x.in_transit_tons)));
    return res.json({ days, commodities: out });
  } catch (err) { return next(err); }
});

module.exports = router;
