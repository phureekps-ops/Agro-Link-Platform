const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const media = require('../lib/media');
const MC = require('../lib/machineryCall');
const { requireAuth, requireOrganizationOrStaff, resolveEffectiveOrgSubject } = require('../middleware/auth');

const router = express.Router();

// Every route below requires a valid organization JWT — OR, since 2026-08-17
// (staff permission scoping, MULTI_ROLE_ORGANIZATION_ARCHITECTURE.md §5.2),
// a named cooperative staff login (subjectType='organization_member') whose
// operational role is coop.warehouse_officer/coop.admin/coop.manager — see
// requireMachineryOrg below, which is where that finer-grained check
// actually happens. requireOrganizationOrStaff runs after requireAuth so
// req.subject is guaranteed populated first.
router.use(requireAuth, requireOrganizationOrStaff);

/**
 * The role_types that unlock this one unified portal — see the
 * conversation that led here: rather than a separate portal per machine
 * type (TractorService, DroneService, HarvesterService, TruckService) or
 * for drying-yard providers (DryingYardService), all of them share one
 * "ผู้ให้บริการเครื่องจักรกล/ลานตากข้าว" portal and one shared rate card,
 * since a single provider commonly offers more than one of these services
 * (e.g. a tractor operator who also runs a truck).
 *
 * 2026-08-17: the four individual machine-type roles were CONSOLIDATED
 * into one 'MachineryService' role for new requests (see
 * MULTI_ROLE_ORGANIZATION_ARCHITECTURE.md §5.1 + grant_machinery_service_
 * consolidation.sql) — approving four separate role rows never bought any
 * real access-control distinction downstream, since this portal already
 * grants full access (all eleven rate-card items) the moment ANY ONE
 * machinery role is Verified (see requireMachineryOrg below). The four
 * legacy values stay in this array so an org that already holds one of
 * them from before the consolidation keeps working unchanged — this list
 * checks "does this org hold ANY of these role_types", so old and new
 * orgs are both covered without a data migration. DryingYardService is
 * unaffected (kept as its own separate role_type — see that migration's
 * comment for why).
 */
const MACHINERY_ORG_TYPES = [
  'MachineryService', 'TractorService', 'DroneService', 'HarvesterService', 'TruckService', 'DryingYardService',
];

/**
 * The twelve fixed rate-card line items this portal exposes. Each maps to
 * exactly one marketplace.service_listing row per org (upserted via
 * service_key), tagged with the service_type value marketplace.service_listing
 * constrains to (land_preparation / harvesting / pest_control / transport /
 * drying_storage / straw_processing / other — see grant_straw_processing_
 * service.sql for the two straw_processing items, added after the original
 * seven; grant_laser_land_leveling_service.sql for the tenth item, which
 * reuses the existing land_preparation bucket rather than adding an eighth
 * type; grant_machinery_rental_service.sql for the eleventh item, which
 * reuses the generic 'other' bucket since bare equipment rental isn't a
 * specific job like the rest of these; and grant_awd_sensor_rental_
 * service.sql for the twelfth item, which also reuses 'other' for the
 * same bare-rental reason).
 * label_th is the Thai description stored on the row and shown in
 * responses; price_unit is stored verbatim as marketplace.service_listing.price_unit.
 */
const RATE_CARD_ITEMS = {
  plow_rough: { service_type: 'land_preparation', label_th: 'ไถดะ', price_unit: 'บาท/ไร่' },
  plow_secondary_seed: { service_type: 'land_preparation', label_th: 'ไถแปรและหว่าน', price_unit: 'บาท/ไร่' },
  rotary_till: { service_type: 'land_preparation', label_th: 'ปั่นดิน', price_unit: 'บาท/ไร่' },
  spraying: { service_type: 'pest_control', label_th: 'ฉีดพ่นสารเคมี (โดรน/รถฉีดพ่น)', price_unit: 'บาท/ไร่' },
  harvesting: { service_type: 'harvesting', label_th: 'เกี่ยวข้าว', price_unit: 'บาท/ไร่' },
  trucking: { service_type: 'transport', label_th: 'ขนส่งด้วยรถบรรทุก', price_unit: 'บาท/ตัน-กม.' },
  drying: { service_type: 'drying_storage', label_th: 'ลานตากข้าว/ตากผลผลิต', price_unit: 'บาท/ตัน' },
  // Two distinct straw-byproduct machines, added by grant_straw_processing_
  // service.sql — a provider may own either, both, or neither.
  straw_pelletizing: { service_type: 'straw_processing', label_th: 'อัดเม็ดฟางข้าว', price_unit: 'บาท/ตัน' },
  straw_baling: { service_type: 'straw_processing', label_th: 'อัดก้อนฟางข้าว', price_unit: 'บาท/ก้อน' },
  // Added by grant_laser_land_leveling_service.sql — reuses the existing
  // land_preparation service_type bucket (this is fundamentally a
  // land-prep activity, like plow_rough/rotary_till above) rather than
  // adding an eighth service_type; only the service_key CHECK constraint
  // needed widening for this one.
  laser_land_leveling: { service_type: 'land_preparation', label_th: 'ปรับพื้นที่แปลงนาด้วยระบบเลเซอร์', price_unit: 'บาท/ไร่' },
  // Added by grant_machinery_rental_service.sql — bare equipment rental
  // (the provider just lends the machine, no operator), unlike every
  // other item above which is an operator-performed job; doesn't fit any
  // specific bucket so it reuses the generic 'other' service_type.
  machinery_rental: { service_type: 'other', label_th: 'ค่าเช่าเครื่องจักรกลการเกษตร', price_unit: 'บาท/วัน' },
  // Added by grant_awd_sensor_rental_service.sql — another bare-rental
  // item like machinery_rental just above (the provider lends out the
  // sensor hardware, no operator job attached), so it reuses the same
  // generic 'other' service_type rather than adding a new bucket. The
  // sensor itself measures the same wet/dry water-level cycle the Carbon
  // Module's AWD assessment relies on, but this rate-card row is just the
  // machinery-service portal's own rental listing — unrelated to (and
  // does not read or write) the Carbon Module's AWD evidence tables.
  awd_sensor_rental: { service_type: 'other', label_th: 'ให้เช่าเซนเซอร์วัดระดับน้ำนาเปียก/แห้ง (AWD)', price_unit: 'บาท/เดือน' },
};
const RATE_CARD_KEYS = Object.keys(RATE_CARD_ITEMS);

/**
 * Confirms the authenticated organization HOLDS at least one Verified role
 * from the five machinery/drying-yard types. Same two-layer pattern as
 * requireLenderOrg/requireBuyerOrg in lender.js/buyer.js — see that doc
 * comment for the full explanation — with one difference: since this
 * portal already unifies five role types into one, access requires ANY ONE
 * of them to be Verified (not a specific single role_type check like the
 * Lender/Buyer gates), so an org that's Verified for e.g. TractorService
 * but still Pending on a separately-requested DroneService role gets in
 * (the rate card itself has no per-role field gating — see PUT
 * /machinery/rate-card's own doc comment).
 *
 * Also still gates on the entity-level kyb_status === 'Verified' first,
 * for the same reason as Lender/Buyer: POST /auth/org-register issues a
 * real, working JWT the moment someone registers, before Platform Ops ever
 * reviews the application.
 *
 * Since 2026-08-17 this is also where a staff (organization_member) login
 * gets resolved down to its org_id — see resolveEffectiveOrgSubject's own
 * doc comment in middleware/auth.js. Only coop.warehouse_officer/
 * coop.admin/coop.manager staff can reach past this point; a
 * coop.credit_officer or coop.member_officer staff login is rejected here
 * with 'operational_role_does_not_cover_module'. Note this portal's own
 * pre-existing "no per-role field gating" limitation (see doc comment
 * above) still applies to staff too: a coop.warehouse_officer who gets in
 * because the org's DryingYardService role is Verified sees the SAME
 * unified rate card/booking list as anyone else with machinery access,
 * not a drying-yard-only view — that would need machinery.js's own
 * data model to filter by service_key per staff role, a separate,
 * currently out-of-scope change from this access-gating feature.
 */
async function requireMachineryOrg(req, res, next) {
  try {
    const resolved = await resolveEffectiveOrgSubject(req, res, MACHINERY_ORG_TYPES);
    if (!resolved) return; // resolveEffectiveOrgSubject already sent the response
    const { subjectId } = req.subject; // now guaranteed to be an org_id, whether from the shared org login or a resolved staff login
    const result = await withSessionContext('organization', subjectId, async (client) => {
      const org = await client.query(
        'SELECT org_id, org_name, org_type, kyb_status FROM identity.organization WHERE org_id = $1',
        [subjectId],
      );
      if (org.rows.length === 0) return { orgMissing: true };
      const orgRow = org.rows[0];
      if (orgRow.kyb_status !== 'Verified') return { kybNotVerified: true, org: orgRow };

      const roles = await client.query(
        `SELECT role_type, status FROM identity.organization_role
          WHERE org_id = $1 AND role_type = ANY($2)`,
        [subjectId, MACHINERY_ORG_TYPES],
      );
      const verifiedRole = roles.rows.find((r) => r.status === 'Verified');
      // Best-effort status to report when nothing is Verified yet: prefer
      // Pending over Rejected over "never requested at all" (null), so the
      // pending notice reads as encouragingly as the real state allows.
      const bestPendingStatus = roles.rows.some((r) => r.status === 'Pending')
        ? 'Pending'
        : (roles.rows.some((r) => r.status === 'Rejected') ? 'Rejected' : null);

      // Every VERIFIED machinery role this org actually holds — deliberately
      // NOT identity.organization.org_type (the entity's PRIMARY role from
      // registration). For a genuinely multi-role org those can differ: e.g.
      // an org registered as Buyer that later got a TractorService role
      // Verified here has org_type = 'Buyer', which would be actively
      // misleading if shown as "this org's service type" inside the
      // machinery portal. Found via manual multi-role testing (see
      // README) — GET /dashboard below uses this instead of org_type.
      const verifiedRoleTypes = roles.rows.filter((r) => r.status === 'Verified').map((r) => r.role_type);

      return { org: orgRow, roleStatus: verifiedRole ? 'Verified' : bestPendingStatus, verifiedRoleTypes };
    });

    if (result.orgMissing) {
      return res.status(403).json({ error: 'machinery_subject_required' });
    }
    if (result.kybNotVerified) {
      return res.status(403).json({ error: 'kyb_not_verified', kyb_status: result.org.kyb_status, org_name: result.org.org_name });
    }
    if (result.roleStatus !== 'Verified') {
      return res.status(403).json({
        error: 'role_not_verified', role_type: 'machinery', role_status: result.roleStatus, org_name: result.org.org_name,
      });
    }
    req.org = result.org;
    req.org.verified_role_types = result.verifiedRoleTypes;
    return next();
  } catch (err) {
    return next(err);
  }
}

router.use(requireMachineryOrg);

/**
 * IMPORTANT: marketplace.service_listing and marketplace.vendor_photo have
 * NO row-level security at all (relrowsecurity = false — verified, see the
 * comment block at the end of grant_machinery_marketplace.sql). There is no
 * database-level backstop scoping rows to this org. Every query below MUST
 * include an explicit `WHERE org_id = $1` — this is not defense-in-depth
 * here, it is the entire security boundary, same situation as
 * GET /buyer/deliveries and GET /farmer/notifications elsewhere in this
 * project.
 */

/**
 * GET /machinery/dashboard — org info plus how many of the eleven rate-card
 * items are currently priced, a photo count, and booking counts by status,
 * so the frontend has enough to render a summary without extra round trips.
 */
router.get('/dashboard', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      const listings = await client.query(
        `SELECT service_key, unit_price, price_unit, is_active
           FROM marketplace.service_listing
          WHERE org_id = $1 AND service_key IS NOT NULL`,
        [subjectId],
      );
      const photos = await client.query(
        'SELECT COUNT(*)::int AS count FROM marketplace.vendor_photo WHERE org_id = $1',
        [subjectId],
      );
      const bookings = await client.query(
        `SELECT status, COUNT(*)::int AS count FROM marketplace.machinery_booking
          WHERE org_id = $1 GROUP BY status`,
        [subjectId],
      );
      await logAccess(client, 'read', 'marketplace.service_listing', subjectId);

      const pricedCount = listings.rows.filter((r) => r.is_active).length;
      const bookingsByStatus = { Requested: 0, Accepted: 0, Declined: 0, Cancelled: 0, Completed: 0 };
      bookings.rows.forEach((r) => { bookingsByStatus[r.status] = r.count; });

      return {
        org_name: req.org.org_name,
        // Verified machinery role(s) actually held (e.g. ["TractorService",
        // "TruckService"]) — NOT the entity's primary org_type, which can be
        // a different, non-machinery type for a multi-role org (e.g. a
        // Buyer that also added a Verified TractorService role). See the
        // doc comment on requireMachineryOrg above.
        service_types: req.org.verified_role_types,
        kyb_status: req.org.kyb_status,
        // Set only when this request came from a resolved staff login (see
        // resolveEffectiveOrgSubject) — null for the org's own shared login.
        acting_staff: req.actingStaff || null,
        priced_items_count: pricedCount,
        total_rate_card_items: RATE_CARD_KEYS.length,
        photo_count: photos.rows[0].count,
        bookings_by_status: bookingsByStatus,
        pending_bookings_count: bookingsByStatus.Requested,
        farmer_phone: await MC.savedPhone(client, subjectId),
      };
    });

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /machinery/rate-card — this org's current prices for all eleven fixed
 * line items, keyed by service_key, so the frontend can pre-fill the form
 * in one call. Items never priced come back with price: null.
 */
router.get('/rate-card', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query(
        `SELECT service_key, unit_price, price_unit, is_active
           FROM marketplace.service_listing
          WHERE org_id = $1 AND service_key IS NOT NULL`,
        [subjectId],
      );
      await logAccess(client, 'read', 'marketplace.service_listing', subjectId);
      return result.rows;
    });

    const byKey = {};
    rows.forEach((r) => { byKey[r.service_key] = r; });

    const items = RATE_CARD_KEYS.map((key) => {
      const def = RATE_CARD_ITEMS[key];
      const existing = byKey[key];
      return {
        service_key: key,
        label_th: def.label_th,
        service_type: def.service_type,
        price_unit: def.price_unit,
        unit_price: existing && existing.is_active ? Number(existing.unit_price) : null,
      };
    });

    return res.json({ items });
  } catch (err) {
    return next(err);
  }
});

/**
 * PUT /machinery/rate-card
 * Body: { prices: { plow_rough?: number|null, plow_secondary_seed?: number|null, ... } }
 *
 * Upserts a marketplace.service_listing row per key present in `prices`
 * with a positive numeric value (ON CONFLICT (org_id, service_key), the
 * partial unique index added in grant_machinery_marketplace.sql). A key set
 * to null/0/omitted-then-explicitly-cleared is handled by setting
 * is_active = false rather than deleting the row outright — deleting could
 * violate marketplace.service_request's FK to listing_id if a farmer has
 * already booked against it (no ON DELETE clause = NO ACTION), and
 * is_active = false already has the right meaning ("not currently offered")
 * without that risk. GET /machinery/rate-card and the dashboard both filter
 * on is_active accordingly.
 *
 * A provider is never required to price all eleven items — most will only
 * fill in the ones matching their actual equipment (e.g. a DroneService org
 * likely only sets `spraying`).
 */
router.put('/rate-card', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { prices } = req.body || {};

  if (!prices || typeof prices !== 'object' || Array.isArray(prices)) {
    return res.status(400).json({ error: 'missing_prices_object' });
  }

  const unknownKeys = Object.keys(prices).filter((k) => !RATE_CARD_KEYS.includes(k));
  if (unknownKeys.length > 0) {
    return res.status(400).json({ error: 'unknown_service_key', unknown: unknownKeys, valid: RATE_CARD_KEYS });
  }

  for (const [key, value] of Object.entries(prices)) {
    if (value !== null && value !== undefined && value !== '' && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
      return res.status(400).json({ error: 'invalid_price', service_key: key });
    }
  }

  try {
    const items = await withSessionContext('organization', subjectId, async (client) => {
      for (const [key, rawValue] of Object.entries(prices)) {
        const def = RATE_CARD_ITEMS[key];
        const value = rawValue === '' || rawValue === undefined ? null : rawValue;

        if (value === null || Number(value) <= 0) {
          // Clearing a price: deactivate the row if it exists, create nothing new.
          await client.query(
            `UPDATE marketplace.service_listing
                SET is_active = false
              WHERE org_id = $1 AND service_key = $2`,
            [subjectId, key],
          );
          continue;
        }

        // The ON CONFLICT target must repeat the partial index's own WHERE
        // clause (service_key IS NOT NULL) — Postgres only infers a partial
        // unique index as the arbiter when the predicate matches exactly;
        // omitting it here fails with "no unique or exclusion constraint
        // matching the ON CONFLICT specification" even though the index
        // exists (confirmed the hard way while building this route).
        await client.query(
          `INSERT INTO marketplace.service_listing
             (org_id, service_type, description, unit_price, price_unit, service_key, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, true)
           ON CONFLICT (org_id, service_key) WHERE service_key IS NOT NULL DO UPDATE
             SET unit_price = EXCLUDED.unit_price,
                 service_type = EXCLUDED.service_type,
                 description = EXCLUDED.description,
                 price_unit = EXCLUDED.price_unit,
                 is_active = true`,
          [subjectId, def.service_type, def.label_th, value, def.price_unit, key],
        );
      }

      await logAccess(client, 'write', 'marketplace.service_listing', subjectId);

      const result = await client.query(
        `SELECT service_key, unit_price, price_unit, is_active
           FROM marketplace.service_listing
          WHERE org_id = $1 AND service_key IS NOT NULL`,
        [subjectId],
      );
      return result.rows;
    });

    const byKey = {};
    items.forEach((r) => { byKey[r.service_key] = r; });
    const responseItems = RATE_CARD_KEYS.map((key) => {
      const def = RATE_CARD_ITEMS[key];
      const existing = byKey[key];
      return {
        service_key: key,
        label_th: def.label_th,
        service_type: def.service_type,
        price_unit: def.price_unit,
        unit_price: existing && existing.is_active ? Number(existing.unit_price) : null,
      };
    });

    return res.json({ items: responseItems });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /machinery/photos — this org's photo gallery (service + machinery
 * photos), newest first.
 */
router.get('/photos', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query(
        `SELECT photo_id, photo_type, photo_data_url, caption, created_at
           FROM marketplace.vendor_photo
          WHERE org_id = $1
          ORDER BY created_at DESC`,
        [subjectId],
      );
      await logAccess(client, 'read', 'marketplace.vendor_photo', subjectId);
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

const MAX_PHOTO_DATA_URL_LENGTH = 3 * 1024 * 1024; // ~3MB of base64 text — generous for a demo, not a real upload limit.

/**
 * POST /machinery/photos
 * Body: { photo_type: 'service'|'machinery', photo_data_url: string, caption?: string }
 *
 * photo_data_url is expected to be a data: URL (the frontend reads the
 * chosen file client-side via FileReader.readAsDataURL and posts the result
 * directly) — there is no object storage / CDN in this sandbox, see the
 * comment on marketplace.vendor_photo in grant_machinery_marketplace.sql.
 */
router.post('/photos', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { photo_type: photoType, photo_data_url: photoDataUrl, caption } = req.body || {};

  if (photoType !== 'service' && photoType !== 'machinery') {
    return res.status(400).json({ error: 'invalid_photo_type', valid: ['service', 'machinery'] });
  }
  if (!photoDataUrl || typeof photoDataUrl !== 'string' || !photoDataUrl.startsWith('data:image/')) {
    return res.status(400).json({ error: 'invalid_photo_data_url' });
  }
  if (photoDataUrl.length > MAX_PHOTO_DATA_URL_LENGTH) {
    return res.status(413).json({ error: 'photo_too_large' });
  }

  try {
    const row = await withSessionContext('organization', subjectId, async (client) => {
      const { rows } = await client.query(
        `INSERT INTO marketplace.vendor_photo (org_id, photo_type, photo_data_url, caption)
         VALUES ($1, $2, $3, $4)
         RETURNING photo_id, photo_type, photo_data_url, caption, created_at`,
        [subjectId, photoType, await media.acceptImage(client, photoDataUrl, { ownerOrgId: subjectId, source: 'marketplace.vendor_photo', req, required: true }), caption || null],
      );
      await logAccess(client, 'write', 'marketplace.vendor_photo', subjectId);
      return rows[0];
    });
    return res.status(201).json(row);
  } catch (err) {
    return next(err);
  }
});

/**
 * DELETE /machinery/photos/:id — ownership-gated the same way the loan-
 * application approve/decline routes in lender.js are: the DELETE's own
 * WHERE clause requires org_id = subjectId, so it silently deletes 0 rows
 * (reported as 404) for a photo_id that doesn't exist OR belongs to a
 * different org, rather than ever touching another provider's row.
 */
router.delete('/photos/:id', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  try {
    const deleted = await withSessionContext('organization', subjectId, async (client) => {
      const { rowCount } = await client.query(
        'DELETE FROM marketplace.vendor_photo WHERE org_id = $1 AND photo_id = $2',
        [subjectId, id],
      );
      if (rowCount > 0) {
        await logAccess(client, 'write', 'marketplace.vendor_photo', id);
      }
      return rowCount > 0;
    });

    if (!deleted) {
      return res.status(404).json({ error: 'photo_not_found' });
    }
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /machinery/bookings?status=... — booking requests against THIS org's
 * rate-card listings (never another provider's), joined with the requesting
 * farmer's name/phone. `status=action_needed` is shorthand for `Requested`
 * — same shorthand pattern as GET /marketvenue/bookings?status=action_needed.
 */
router.get('/bookings', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status } = req.query;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const params = [subjectId];
      let filter = '';
      if (status === 'action_needed') {
        filter = "AND b.status = 'Requested'";
      } else if (status) {
        params.push(status);
        filter = 'AND b.status = $2';
      }
      const result = await client.query(
        `SELECT b.booking_id, b.listing_id, b.service_key, b.label_th, b.service_type,
                b.unit_price, b.price_unit, b.quantity_note, b.preferred_date, b.farmer_note,
                b.status, b.decided_reason, b.requested_at, b.decided_at, b.farmer_id, ${await MC.cols(client, 'provider')}
                f.full_name AS farmer_name, f.phone AS farmer_phone,
                -- T2: จองผ่านสหกรณ์ · งานเสร็จ + ค่าบริการจริง · ยอดค่าธรรมเนียม
                b.booked_by, b.coop_org_id, co.org_name AS coop_name, b.coop_booked_by, b.completed_amount,
                to_char(b.completed_on, 'YYYY-MM-DD') AS completed_on, b.completion_note, b.completed_at,
                fc.charge_no AS fee_charge_no, fc.fee_amount, fc.fee_percent, fc.status AS fee_status
           FROM marketplace.machinery_booking b
           JOIN identity.farmer f ON f.farmer_id = b.farmer_id
           LEFT JOIN identity.organization co ON co.org_id = b.coop_org_id
           LEFT JOIN procurement.machinery_fee_charge fc ON fc.booking_id = b.booking_id
          WHERE b.org_id = $1 ${filter}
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
 * POST /machinery/bookings/:id/accept — Requested -> Accepted. Same
 * ownership-gate + status-guard shape as POST /marketvenue/bookings/:id/accept.
 */
router.post('/bookings/:id/accept', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  try {
    const result = await withSessionContext('organization', subjectId, (client) => MC.tx(client, async () => {
      const existing = await client.query(
        'SELECT status FROM marketplace.machinery_booking WHERE org_id = $1 AND booking_id = $2 FOR UPDATE',
        [subjectId, id],
      );
      if (existing.rows.length === 0) return { notFound: true };
      if (existing.rows[0].status !== 'Requested') return { wrongStatus: existing.rows[0].status };

      const { rows } = await client.query(
        `UPDATE marketplace.machinery_booking
            SET status = 'Accepted', decided_at = now(), updated_at = now()
          WHERE org_id = $1 AND booking_id = $2
          RETURNING booking_id, status, decided_at`,
        [subjectId, id],
      );
      await MC.phoneForAccept(client, subjectId, id, (req.body || {}).phone);
      await MC.tell(client, id, 'accepted');
      await logAccess(client, 'write', 'marketplace.machinery_booking', id);
      return { booking: rows[0] };
    }));

    if (result.notFound) {
      return res.status(404).json({ error: 'booking_not_found' });
    }
    if (result.wrongStatus) {
      return res.status(409).json({ error: 'booking_not_requested', current_status: result.wrongStatus });
    }
    return res.json(result.booking);
  } catch (err) {
    return sendT2(res, next, err);
  }
});

/**
 * POST /machinery/bookings/:id/decline
 * Body: { reason? } — Requested -> Declined. Same ownership-gate + status
 * guard as accept above.
 */
router.post('/bookings/:id/decline', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { reason } = req.body || {};
  try {
    const result = await withSessionContext('organization', subjectId, (client) => MC.tx(client, async () => {
      const existing = await client.query(
        'SELECT status FROM marketplace.machinery_booking WHERE org_id = $1 AND booking_id = $2 FOR UPDATE',
        [subjectId, id],
      );
      if (existing.rows.length === 0) return { notFound: true };
      if (existing.rows[0].status !== 'Requested') return { wrongStatus: existing.rows[0].status };

      const { rows } = await client.query(
        `UPDATE marketplace.machinery_booking
            SET status = 'Declined', decided_reason = $3, decided_at = now(), updated_at = now()
          WHERE org_id = $1 AND booking_id = $2
          RETURNING booking_id, status, decided_reason, decided_at`,
        [subjectId, id, reason || null],
      );
      await MC.tell(client, id, 'declined');
      await logAccess(client, 'write', 'marketplace.machinery_booking', id);
      return { booking: rows[0] };
    }));

    if (result.notFound) {
      return res.status(404).json({ error: 'booking_not_found' });
    }
    if (result.wrongStatus) {
      return res.status(409).json({ error: 'booking_not_requested', current_status: result.wrongStatus });
    }
    return res.json(result.booking);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /machinery/service-regions
 *
 * A machinery/drying-yard provider's own declared service coverage
 * (partner.vendor_profile.service_regions text[] of ISO 3166-2:TH
 * province codes — see frontend/js/provinces.js's
 * TH_PROVINCES for the full list this maps to). Every org already has a
 * vendor_profile row auto-created at registration (src/routes/auth.js),
 * defaulted to '{}' — so this is always a read of an existing row, never
 * a "not found" case.
 *
 * This closes a real gap: GET /farmer/machinery-providers?province_code=
 * filters on this column (see that route's own doc comment in
 * farmermachinery.js), but until this route (and PUT below) existed,
 * nothing anywhere ever let a machinery/drying-yard org SET it — same fix
 * as GET/PUT /inputsupplier/service-regions in src/routes/inputsupplier.js,
 * applied here for machinery orgs. This is the FIRST time this route
 * exists for this portal (added together with the province_code filter
 * above and the "พื้นที่ให้บริการ" section on machinery/dashboard.html).
 */
router.get('/service-regions', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const regions = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query(
        'SELECT service_regions FROM partner.vendor_profile WHERE org_id = $1',
        [subjectId],
      );
      return result.rows[0] ? result.rows[0].service_regions : [];
    });
    return res.json({ service_regions: regions });
  } catch (err) {
    return next(err);
  }
});

/**
 * PUT /machinery/service-regions
 * Body: { service_regions: string[] }
 *
 * Replaces (not merges) this org's declared service regions wholesale —
 * same shape as PUT /inputsupplier/service-regions. Values aren't
 * validated against TH_PROVINCES server-side — the frontend only ever
 * offers checkboxes from that fixed list, so a malformed value here would
 * mean a bypassed frontend, not a real user path.
 */
router.put('/service-regions', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { service_regions: serviceRegions } = req.body || {};

  if (!Array.isArray(serviceRegions) || !serviceRegions.every((r) => typeof r === 'string')) {
    return res.status(400).json({ error: 'invalid_service_regions', expected: 'array_of_strings' });
  }

  try {
    const regions = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query(
        `UPDATE partner.vendor_profile
            SET service_regions = $2, updated_at = now()
          WHERE org_id = $1
          RETURNING service_regions`,
        [subjectId, serviceRegions],
      );
      await logAccess(client, 'write', 'partner.vendor_profile', subjectId);
      return result.rows[0] ? result.rows[0].service_regions : [];
    });
    return res.json({ service_regions: regions });
  } catch (err) {
    return next(err);
  }
});

// ============================================================
// แพ็กเกจพอร์ทัลสหกรณ์ T2 (grant_coop_machinery_t2.sql · lib/machineryFee.js)
//   POST /machinery/bookings/:id/complete   { amount, completed_on, note? } — งานที่รับจองแล้ว → ทำเสร็จ + ค่าบริการที่เก็บจริง → ยอดค่าธรรมเนียม
//   GET  /machinery/fees                      ยอดค่าธรรมเนียมการใช้บริการที่ต้องจ่าย AgroLink + วิธีชำระ
//   POST /machinery/fees/:id/report           { paid_on, bank_ref, note? } — แจ้งโอน → ทีมงานยืนยัน
// ============================================================
const MF = require('../lib/machineryFee');
const DATE_RE_T2 = /^\d{4}-\d{2}-\d{2}$/;
const sendT2 = (res, next, err) => (err && err.body && Number.isInteger(err.status) ? res.status(err.status).json(err.body) : next(err));

router.post('/bookings/:id/complete', async (req, res, next) => {
  const { subjectId } = req.subject;
  const b = req.body || {};
  const amount = Number(b.amount);
  const on = String(b.completed_on || '').trim();
  const note = String(b.note || '').trim() || null;
  try {
    if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) throw MF.httpErr(404, 'booking_not_found');
    if (!(amount > 0 && amount <= 10000000)) throw MF.httpErr(400, 'invalid_amount');
    if (!DATE_RE_T2.test(on) || on > MF.todayBkk()) throw MF.httpErr(400, 'invalid_completed_on');
    if (note && note.length > 500) throw MF.httpErr(400, 'invalid_note');
    const out = await withSessionContext('organization', subjectId, async (client) => {
      await client.query('BEGIN');
      try {
        const bk = (await client.query('SELECT * FROM marketplace.machinery_booking WHERE org_id = $1 AND booking_id = $2 FOR UPDATE', [subjectId, req.params.id])).rows[0];
        if (!bk) throw MF.httpErr(404, 'booking_not_found');
        if (bk.status !== 'Accepted') throw MF.httpErr(409, 'booking_not_accepted', { current_status: bk.status });
        await client.query(
          `UPDATE marketplace.machinery_booking SET status = 'Completed', completed_amount = $3, completed_on = $4, completion_note = $5, completed_at = now(), updated_at = now()
            WHERE org_id = $1 AND booking_id = $2`, [subjectId, bk.booking_id, MF.r2(amount), on, note],
        );
        const charge = await MF.createCharge(client, bk, MF.r2(amount));
        await MC.tell(client, bk.booking_id, 'completed');
        await logAccess(client, 'write', 'marketplace.machinery_booking', bk.booking_id);
        await client.query('COMMIT');
        return { booking_id: bk.booking_id, status: 'Completed', completed_amount: MF.r2(amount), fee_charge: charge };
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    });
    return res.json(out);
  } catch (err) { return sendT2(res, next, err); }
});

router.get('/fees', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const out = await withSessionContext('organization', subjectId, async (client) => {
      const s = await MF.settings(client);
      const rows = (await client.query(
        `SELECT c.charge_id, c.charge_no, c.booking_id, c.base_amount, c.fee_percent, c.fee_amount, c.status, to_char(c.due_date, 'YYYY-MM-DD') AS due_date,
                to_char(c.paid_on, 'YYYY-MM-DD') AS paid_on, c.bank_ref, c.report_note, c.reported_at, c.decision_note, c.created_at,
                b.label_th, to_char(b.completed_on, 'YYYY-MM-DD') AS completed_on, f.full_name AS farmer_name, co.org_name AS coop_name
           FROM procurement.machinery_fee_charge c JOIN marketplace.machinery_booking b ON b.booking_id = c.booking_id
           JOIN identity.farmer f ON f.farmer_id = b.farmer_id LEFT JOIN identity.organization co ON co.org_id = c.coop_org_id
          WHERE c.provider_org_id = $1 ORDER BY c.created_at DESC LIMIT 300`, [subjectId],
      )).rows;
      await logAccess(client, 'read', 'procurement.machinery_fee_charge', subjectId);
      const due = rows.filter((r) => ['due', 'reported'].includes(r.status));
      return { fee_percent: Number(s.fee_percent), payment_instructions: s.payment_instructions, due_days: s.due_days,
        outstanding: MF.r2(due.reduce((x, r) => x + Number(r.fee_amount), 0)), charges: rows };
    });
    return res.json(out);
  } catch (err) { return sendT2(res, next, err); }
});

router.post('/fees/:id/report', async (req, res, next) => {
  const { subjectId } = req.subject;
  const b = req.body || {};
  const paidOn = String(b.paid_on || '').trim();
  const ref = String(b.bank_ref || '').trim();
  const note = String(b.note || '').trim() || null;
  try {
    if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) throw MF.httpErr(404, 'charge_not_found');
    if (!DATE_RE_T2.test(paidOn) || paidOn > MF.todayBkk()) throw MF.httpErr(400, 'invalid_paid_on');
    if (ref.length < 2 || ref.length > 120) throw MF.httpErr(400, 'invalid_bank_ref');
    if (note && note.length > 500) throw MF.httpErr(400, 'invalid_note');
    const out = await withSessionContext('organization', subjectId, async (client) => {
      const r = (await client.query(
        `UPDATE procurement.machinery_fee_charge SET status = 'reported', paid_on = $3, bank_ref = $4, report_note = $5, reported_at = now()
          WHERE charge_id = $1 AND provider_org_id = $2 AND status = 'due' RETURNING charge_id, charge_no, status`, [req.params.id, subjectId, paidOn, ref, note],
      )).rows[0];
      if (!r) throw MF.httpErr(409, 'charge_not_due');
      await logAccess(client, 'write', 'procurement.machinery_fee_charge', r.charge_id);
      return r;
    });
    return res.json(out);
  } catch (err) { return sendT2(res, next, err); }
});

module.exports = router;
