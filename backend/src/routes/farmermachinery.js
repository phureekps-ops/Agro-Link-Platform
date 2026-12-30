const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireFarmer } = require('../middleware/auth');
const MF = require('../lib/machineryFee');
const MC = require('../lib/machineryCall');
const MP = require('../lib/machineryPick');

const router = express.Router();

// Farmer-facing side of the "book a machinery/drying-yard service" feature
// — mirrors marketplace.machinery_booking, added by grant_machinery_booking.
// sql specifically for this (see that file's own comment for why it is a
// dedicated table rather than reusing the older, unwired marketplace.
// service_request mechanism). Mounted at '/farmer' in server.js alongside
// farmer.js/stagecalendar.js/fertilizer.js/carbon.js — same shared-prefix
// pattern, no path collision (none of those define a /machinery-* sub-path).
router.use(requireAuth, requireFarmer);

// Same role_types as MACHINERY_ORG_TYPES in src/routes/machinery.js —
// duplicated here rather than shared, matching this project's existing
// convention (see FERTILIZER_MIXING_ORG_TYPES in fertilizer.js, also
// duplicated rather than imported). Includes 'MachineryService' (the
// 2026-08-17 consolidation of the four individual machine-type roles, see
// machinery.js's own comment) alongside the four legacy values for
// backward compatibility with orgs that requested one of them earlier.
const MACHINERY_ORG_TYPES = [
  'MachineryService', 'TractorService', 'DroneService', 'HarvesterService', 'TruckService', 'DryingYardService',
];

/**
 * Builds the "does this org's service_regions cover the requested area"
 * SQL condition — identical semantics/shape to farmer.js's own
 * serviceRegionCondition (duplicated here rather than imported, per this
 * project's existing per-file convention — see MACHINERY_ORG_TYPES's own
 * comment above for the same reasoning applied elsewhere in this file).
 * See that function's doc comment in farmer.js for the full "province vs.
 * province+district vs. no restriction declared" matching semantics.
 */
function serviceRegionCondition(params, vpAlias, provinceCode, districtCode) {
  if (!provinceCode) return null;
  const emptyClause = `COALESCE(cardinality(${vpAlias}.service_regions), 0) = 0`;
  if (districtCode) {
    params.push(provinceCode, districtCode);
    const provinceParam = `$${params.length - 1}`;
    const districtParam = `$${params.length}`;
    return `(${emptyClause} OR ${provinceParam} = ANY(${vpAlias}.service_regions) OR ${districtParam} = ANY(${vpAlias}.service_regions))`;
  }
  params.push(provinceCode);
  const provinceParam = `$${params.length}`;
  return `(${emptyClause} OR ${provinceParam} = ANY(${vpAlias}.service_regions) OR EXISTS (SELECT 1 FROM unnest(${vpAlias}.service_regions) r WHERE r LIKE ${provinceParam} || '-%'))`;
}

/**
 * GET /farmer/machinery-providers?service_type=&province_code=&district_code=
 * — every currently-priced rate-card item (marketplace.service_listing,
 * service_key IS NOT NULL) from a Verified machinery/drying-yard org,
 * joined with the provider's org_name, so a farmer can compare providers
 * before booking. Optional ?service_type= filter (land_preparation /
 * harvesting / pest_control / transport / drying_storage / straw_
 * processing / other — the seven values RATE_CARD_ITEMS in machinery.js
 * maps its eleven service_keys onto — 'other' newly added by grant_
 * machinery_rental_service.sql). Mirrors GET
 * /farmer/fertilizer-mixing-providers'
 * shape, just without the single fixed service_key filter that route uses.
 *
 * Optional province_code (an ISO 3166-2:TH code from frontend/js/
 * provinces.js's TH_PROVINCES) and district_code (from frontend/js/
 * districts.js's TH_DISTRICTS, added 2026-08-29 — always sent together
 * with its parent province_code by every frontend caller) narrow to
 * providers whose partner.vendor_profile.service_regions covers that
 * area — see serviceRegionCondition's own doc comment above for the exact
 * matching semantics, including the "empty service_regions = serves
 * everywhere" convention.
 *
 * Featured listings (see grant_featured_listings.sql / the
 * /admin/service-listings routes in admin.js) sort first — `featured` is
 * computed live the same way GET /farmer/products does, since is_featured
 * is never auto-cleared once featured_until passes.
 */
router.get('/machinery-providers', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { service_type: serviceType, province_code: provinceCode, district_code: districtCode } = req.query;
  try {
    const rows = await withSessionContext('farmer', subjectId, async (client) => {
      const params = [MACHINERY_ORG_TYPES];
      const filters = [];
      if (serviceType) {
        params.push(serviceType);
        filters.push(`sl.service_type = $${params.length}`);
      }
      const areaCondition = serviceRegionCondition(params, 'vp', provinceCode, districtCode);
      if (areaCondition) filters.push(areaCondition);
      const filterClause = filters.length > 0 ? `AND ${filters.join(' AND ')}` : '';
      const result = await client.query(
        `SELECT sl.listing_id, sl.org_id, o.org_name, sl.service_key, sl.service_type,
                sl.description AS label_th, sl.unit_price, sl.price_unit,
                (sl.is_featured AND (sl.featured_until IS NULL OR sl.featured_until > now())) AS featured,
                (SELECT count(*)::int FROM marketplace.machinery_booking d WHERE d.org_id = sl.org_id AND d.status = 'Completed') AS done_count
           FROM marketplace.service_listing sl
           JOIN identity.organization o ON o.org_id = sl.org_id
           LEFT JOIN partner.vendor_profile vp ON vp.org_id = sl.org_id
          WHERE sl.is_active = true
            AND sl.service_key IS NOT NULL
            AND o.kyb_status = 'Verified'
            AND EXISTS (
              SELECT 1 FROM identity.organization_role r
               WHERE r.org_id = sl.org_id AND r.role_type = ANY($1) AND r.status = 'Verified'
            )
            ${filterClause}
          ORDER BY (sl.is_featured AND (sl.featured_until IS NULL OR sl.featured_until > now())) DESC,
                   o.org_name, sl.service_type`,
        params,
      );
      return result.rows;
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /farmer/machinery-providers/recommended — "แนะนำสำหรับท่าน" (AI
 * Matching). Same legitimate multi-factor CONTENT-BASED scoring/ranking
 * system as GET /farmer/products/recommended (see that route's doc comment
 * in farmer.js for the full rationale) — NOT deep learning, computed fresh
 * on every request in pure SQL:
 *
 *   40% region match          — vendor_profile.service_regions vs the
 *                                farmer's region_code (neutral 0.5 if the
 *                                provider never declared a service area —
 *                                no org currently has a way to set this for
 *                                a machinery role, so this factor is always
 *                                neutral today, same honest degradation as
 *                                before rather than a bug introduced here).
 *   30% price competitiveness — this rate vs. the average price of other
 *                                active listings sharing the same
 *                                service_type (neutral 0.5 if no comparable
 *                                price data).
 *   30% reliability            — Accepted / (Accepted + Declined)
 *                                machinery_booking rows for this provider
 *                                (neutral 0.5 with no terminal history yet).
 *
 * Re-uses the exact same base filters as GET /farmer/machinery-providers
 * above, so a provider that wouldn't show up in the normal browse list
 * never shows up here either.
 *
 * Query: service_type? (see the five values above), limit? (default 10, max 50)
 */
router.get('/machinery-providers/recommended', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { service_type: serviceType } = req.query;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 50);

  try {
    const rows = await withSessionContext('farmer', subjectId, async (client) => {
      const params = [subjectId, MACHINERY_ORG_TYPES];
      const filters = [
        'sl.is_active = true',
        'sl.service_key IS NOT NULL',
        "o.kyb_status = 'Verified'",
        `EXISTS (
           SELECT 1 FROM identity.organization_role r
            WHERE r.org_id = sl.org_id AND r.role_type = ANY($2) AND r.status = 'Verified'
         )`,
      ];
      if (serviceType) { params.push(serviceType); filters.push(`sl.service_type = $${params.length}`); }
      params.push(limit);
      const limitPlaceholder = `$${params.length}`;

      const result = await client.query(
        `WITH farmer_region AS (
           SELECT region_code FROM identity.farmer WHERE farmer_id = $1
         ),
         reliability AS (
           SELECT org_id,
                  count(*) FILTER (WHERE status = 'Accepted') AS success_count,
                  count(*) FILTER (WHERE status IN ('Accepted', 'Declined')) AS terminal_count
             FROM marketplace.machinery_booking
            GROUP BY org_id
         )
         SELECT sl.listing_id, sl.org_id, o.org_name, sl.service_key, sl.service_type,
                sl.description AS label_th, sl.unit_price, sl.price_unit,
                (sl.is_featured AND (sl.featured_until IS NULL OR sl.featured_until > now())) AS featured,
                ROUND((
                  0.4 * (CASE
                           WHEN COALESCE(cardinality(vp.service_regions), 0) = 0 THEN 0.5
                           WHEN fr.region_code = ANY(vp.service_regions) THEN 1.0
                           ELSE 0.0
                         END)
                + 0.3 * COALESCE(LEAST(1.0, GREATEST(0.0,
                    1 - (sl.unit_price - type_avg.avg_price) / NULLIF(type_avg.avg_price, 0)
                  )), 0.5)
                + 0.3 * (CASE WHEN COALESCE(rel.terminal_count, 0) = 0 THEN 0.5
                              ELSE rel.success_count::numeric / rel.terminal_count END)
                )::numeric, 4) AS match_score
           FROM marketplace.service_listing sl
           JOIN identity.organization o ON o.org_id = sl.org_id
           LEFT JOIN partner.vendor_profile vp ON vp.org_id = sl.org_id
           CROSS JOIN farmer_region fr
           LEFT JOIN reliability rel ON rel.org_id = sl.org_id
           LEFT JOIN LATERAL (
             SELECT AVG(sl2.unit_price) AS avg_price
               FROM marketplace.service_listing sl2
              WHERE sl2.service_type = sl.service_type AND sl2.is_active = true AND sl2.listing_id <> sl.listing_id
           ) type_avg ON true
          WHERE ${filters.join(' AND ')}
          ORDER BY match_score DESC, sl.service_type
          LIMIT ${limitPlaceholder}`,
        params,
      );
      return result.rows;
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /farmer/machinery-bookings
 * Body: { listing_id, preferred_date, quantity_note?, farmer_note? }
 *
 * No unit_id/cycle_id/stage_id here, unlike POST /farmer/fertilizer-mixing-
 * orders — marketplace.machinery_booking deliberately has no such columns
 * (see grant_machinery_booking.sql's own comment: this table mirrors
 * venue_booking's simpler "just a request/accept/decline record" shape,
 * not the full production_unit-linked service_request mechanism).
 *
 * service_key/label_th/service_type/unit_price/price_unit are SNAPSHOTTED
 * from the listing at this moment — a provider changing their rate card
 * tomorrow must not silently change what a farmer already booked today
 * (same reasoning as every other marketplace order/booking route here).
 */
/** GET /farmer/machinery-start — หน้าเรียกเครื่องจักรกล: จังหวัด/อำเภอของเกษตรกร + แปลงที่ลงทะเบียนไว้ (lib/machineryCall.js) */
router.get('/machinery-start', async (req, res, next) => {
  try {
    res.json(await withSessionContext('farmer', req.subject.subjectId, async (client) => {
      const out = { ...await MC.start(client, req.subject.subjectId), coops: await MF.memberCoops(client, req.subject.subjectId) };
      await logAccess(client, 'read', 'registry.production_unit', req.subject.subjectId);
      return out;
    }));
  } catch (err) { next(err); }
});

/**
 * POST /farmer/machinery-picks { service_key, preferred_date, quantity?, province_code?, district_code?, skip_org_ids? }
 * — คัดรถให้พิจารณาไม่เกิน 3 ราย พร้อมเหตุผลและข้อควรรู้ (lib/machineryPick.js) · ไม่ส่งคำขอแทนเกษตรกร
 */
router.post('/machinery-picks', async (req, res, next) => {
  const { subjectId } = req.subject; const b = req.body || {}; const date = String(b.preferred_date || '');
  try {
    if (typeof b.service_key !== 'string' || !/^[a-z_]{3,40}$/.test(b.service_key)) throw MF.httpErr(400, 'invalid_service_key');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || date < MF.todayBkk()) throw MF.httpErr(400, 'invalid_preferred_date');
    const code = (v) => { if (v === undefined || v === null || v === '') return null; if (!/^TH-\d{2}(-\d{2})?$/.test(String(v))) throw MF.httpErr(400, 'invalid_area'); return String(v); };
    const province = code(b.province_code); const district = province ? code(b.district_code) : null; const skip = Array.isArray(b.skip_org_ids) ? b.skip_org_ids.filter((x) => /^[0-9a-f-]{36}$/i.test(String(x))).slice(0, 50) : [];
    const params = [MACHINERY_ORG_TYPES, b.service_key, skip]; const area = serviceRegionCondition(params, 'vp', province, district);
    const run = (fn) => withSessionContext('farmer', subjectId, (client) => MC.tx(client, () => fn(client)));
    const rows = await run(async (client) => (await client.query(
      `SELECT sl.listing_id, sl.org_id, sl.unit_price, sl.price_unit, vp.service_regions
         FROM marketplace.service_listing sl JOIN identity.organization o ON o.org_id = sl.org_id LEFT JOIN partner.vendor_profile vp ON vp.org_id = sl.org_id
        WHERE sl.is_active AND sl.service_key = $2 AND sl.org_id <> ALL($3::uuid[]) AND o.kyb_status = 'Verified'
          AND EXISTS (SELECT 1 FROM identity.organization_role r WHERE r.org_id = sl.org_id AND r.role_type = ANY($1) AND r.status = 'Verified') ${area ? `AND ${area}` : ''}
        ORDER BY sl.unit_price, sl.listing_id LIMIT 200`, params,
    )).rows);
    const quantity = Number(b.quantity) > 0 && Number(b.quantity) <= 100000 ? MF.r2(b.quantity) : null;
    return res.json(await MP.pick(run, subjectId, { rows, service_key: b.service_key, date, province, district, quantity, unit: rows[0] ? MC.unitOf(rows[0].price_unit) : null, days_ahead: Math.round((Date.parse(date) - Date.parse(MF.todayBkk())) / 864e5) }));
  } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
});

/** GET /farmer/machinery-coops — T2: สหกรณ์ที่เกษตรกรเป็นสมาชิก (เลือกจองผ่านสหกรณ์) */
router.get('/machinery-coops', async (req, res, next) => {
  try {
    res.json(await withSessionContext('farmer', req.subject.subjectId, (client) => MF.memberCoops(client, req.subject.subjectId)));
  } catch (err) { next(err); }
});

router.post('/machinery-bookings', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    listing_id: listingId, preferred_date: preferredDate,
    quantity_note: quantityNote, farmer_note: farmerNote, coop_org_id: coopOrgId,
  } = req.body || {};

  if (!listingId || !preferredDate) {
    return res.status(400).json({ error: 'missing_required_fields', required: ['listing_id', 'preferred_date'] });
  }
  if (Number.isNaN(Date.parse(preferredDate)) || String(preferredDate).slice(0, 10) < MF.todayBkk()) {
    return res.status(400).json({ error: 'invalid_preferred_date' });
  }

  try {
    const result = await withSessionContext('farmer', subjectId, (client) => MC.tx(client, async () => {
      const listing = await client.query(
        `SELECT listing_id, org_id, service_key, service_type, description AS label_th, unit_price, price_unit
           FROM marketplace.service_listing
          WHERE listing_id = $1 AND is_active = true AND service_key IS NOT NULL`,
        [listingId],
      );
      if (listing.rows.length === 0) return { listingNotFound: true };
      const l = listing.rows[0];
      // T2: จองผ่านสหกรณ์ที่เป็นสมาชิก (เลือกเอง หรือเป็นสมาชิกสหกรณ์เดียว = ผูกอัตโนมัติ) → สหกรณ์ได้ส่วนแบ่งค่าธรรมเนียมจากผู้ให้บริการ
      const coops = await MF.memberCoops(client, subjectId);
      let coopId = null;
      if (coopOrgId) {
        if (!coops.some((x) => x.org_id === String(coopOrgId))) return { notMember: true };
        coopId = String(coopOrgId);
      } else if (coops.length === 1) coopId = coops[0].org_id;
      const more = await MC.ready(client) ? await MC.details(client, subjectId, l, req.body) : null;
      const qtyNote = quantityNote || (more && more.quantity ? `${more.quantity.toLocaleString('th-TH')} ${MC.unitOf(l.price_unit)}` : null);

      const { rows } = await client.query(
        `INSERT INTO marketplace.machinery_booking
           (listing_id, org_id, farmer_id, service_key, label_th, service_type,
            unit_price, price_unit, quantity_note, preferred_date, farmer_note, coop_org_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING booking_id, listing_id, org_id, service_key, label_th, service_type,
                   unit_price, price_unit, quantity_note, preferred_date, farmer_note,
                   status, requested_at, coop_org_id`,
        [
          listingId, l.org_id, subjectId, l.service_key, l.label_th, l.service_type,
          l.unit_price, l.price_unit, qtyNote, preferredDate, farmerNote || null, coopId,
        ],
      );
      const extra = more ? await MC.save(client, rows[0].booking_id, more) : {};
      if (more && /^[0-9a-f-]{36}$/i.test(String(req.body.pick_id || ''))) await MP.used(client, subjectId, req.body.pick_id, rows[0].booking_id);
      await MC.tell(client, rows[0].booking_id, 'asked');
      await logAccess(client, 'write', 'marketplace.machinery_booking', rows[0].booking_id);
      return { booking: { ...rows[0], ...extra } };
    }));

    if (result.listingNotFound) {
      return res.status(404).json({ error: 'machinery_listing_not_found' });
    }
    if (result.notMember) return res.status(400).json({ error: 'not_coop_member' });
    return res.status(201).json(result.booking);
  } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
});

/**
 * GET /farmer/machinery-bookings?status=... — this farmer's own bookings
 * across every provider, joined with the provider's org_name.
 */
router.get('/machinery-bookings', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status } = req.query;
  try {
    const rows = await withSessionContext('farmer', subjectId, async (client) => {
      const params = [subjectId];
      let filter = '';
      if (status) { params.push(status); filter = 'AND b.status = $2'; }

      const result = await client.query(
        `SELECT b.booking_id, b.listing_id, b.org_id, org.org_name,
                b.service_key, b.label_th, b.service_type, b.unit_price, b.price_unit,
                b.quantity_note, b.preferred_date, b.farmer_note, ${await MC.cols(client, 'farmer')}
                b.status, b.decided_reason, b.requested_at, b.decided_at,
                b.booked_by, b.coop_org_id, co.org_name AS coop_name, b.completed_amount, to_char(b.completed_on, 'YYYY-MM-DD') AS completed_on
           FROM marketplace.machinery_booking b
           JOIN identity.organization org ON org.org_id = b.org_id
           LEFT JOIN identity.organization co ON co.org_id = b.coop_org_id
          WHERE b.farmer_id = $1 ${filter}
          ORDER BY b.requested_at DESC`,
        params,
      );
      await logAccess(client, 'read', 'marketplace.machinery_booking', subjectId);
      return result.rows;
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /farmer/machinery-bookings/:id/cancel — a farmer can cancel their
 * OWN booking, only while it's still `Requested` (before the provider has
 * acted on it). Same ownership-gate + status-guard shape as
 * POST /farmer/fertilizer-mixing-orders/:id/cancel.
 */
router.post('/machinery-bookings/:id/cancel', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  try {
    const result = await withSessionContext('farmer', subjectId, (client) => MC.tx(client, async () => {
      const existing = await client.query(
        'SELECT status FROM marketplace.machinery_booking WHERE farmer_id = $1 AND booking_id = $2 FOR UPDATE',
        [subjectId, id],
      );
      if (existing.rows.length === 0) return { notFound: true };
      if (existing.rows[0].status !== 'Requested') return { wrongStatus: existing.rows[0].status };

      const { rows } = await client.query(
        `UPDATE marketplace.machinery_booking
            SET status = 'Cancelled', updated_at = now()
          WHERE farmer_id = $1 AND booking_id = $2
          RETURNING booking_id, status`,
        [subjectId, id],
      );
      await MC.tell(client, id, 'cancelled');
      await logAccess(client, 'write', 'marketplace.machinery_booking', id);
      return { booking: rows[0] };
    }));

    if (result.notFound) {
      return res.status(404).json({ error: 'booking_not_found' });
    }
    if (result.wrongStatus) {
      return res.status(409).json({ error: 'booking_not_cancellable', current_status: result.wrongStatus });
    }
    return res.json(result.booking);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
