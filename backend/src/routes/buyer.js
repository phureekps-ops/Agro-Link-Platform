const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const OD = require('../lib/orderDelivery');
const { requireAuth, requireOrganization } = require('../middleware/auth');

const router = express.Router();

// Every route below requires a valid organization JWT. requireOrganization
// runs after requireAuth so req.subject is guaranteed populated first.
router.use(requireAuth, requireOrganization);

/**
 * Confirms the authenticated organization actually HOLDS a Verified
 * 'Buyer' role. Same pattern as requireLenderOrg in lender.js — see its
 * doc comment for the full two-layer explanation (entity-level kyb_status
 * first, then role-level identity.organization_role status). Introduced
 * by multi-role support (grant_organization_roles.sql): an org whose
 * primary role is something else (e.g. Lender) can now also reach the
 * Buyer Portal if it separately requested and got approved for the Buyer
 * role via POST /organization/roles.
 */
async function requireBuyerOrg(req, res, next) {
  const { subjectId } = req.subject;
  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      const org = await client.query(
        'SELECT org_id, org_name, org_type, kyb_status FROM identity.organization WHERE org_id = $1',
        [subjectId],
      );
      if (org.rows.length === 0) return { orgMissing: true };
      const orgRow = org.rows[0];
      if (orgRow.kyb_status !== 'Verified') return { kybNotVerified: true, org: orgRow };

      const role = await client.query(
        `SELECT status FROM identity.organization_role WHERE org_id = $1 AND role_type = 'Buyer'`,
        [subjectId],
      );
      return { org: orgRow, roleStatus: role.rows[0] ? role.rows[0].status : null };
    });

    if (result.orgMissing) {
      return res.status(403).json({ error: 'buyer_subject_required' });
    }
    if (result.kybNotVerified) {
      return res.status(403).json({ error: 'kyb_not_verified', kyb_status: result.org.kyb_status, org_name: result.org.org_name });
    }
    if (result.roleStatus !== 'Verified') {
      return res.status(403).json({
        error: 'role_not_verified', role_type: 'Buyer', role_status: result.roleStatus, org_name: result.org.org_name,
      });
    }
    req.org = result.org;
    return next();
  } catch (err) {
    return next(err);
  }
}

router.use(requireBuyerOrg);

/**
 * IMPORTANT: produce.delivery has NO row-level security at all
 * (relrowsecurity = false — verified, unlike risk.credit_score /
 * underwriting.loan_application / contract.contract, which are all FORCE
 * ROW LEVEL SECURITY). There is no database-level backstop scoping rows to
 * this buyer. Every query below that touches produce.delivery therefore
 * MUST include an explicit `WHERE buyer_org_id = $1` — this is not
 * defense-in-depth here, it is the entire security boundary, the same
 * situation as GET /farmer/notifications (see backend README).
 */

/**
 * GET /buyer/dashboard — org info plus delivery counts by status and a
 * lifetime settled-amount total, all explicitly scoped to this buyer.
 */
router.get('/dashboard', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      const counts = await client.query(
        `SELECT status, COUNT(*)::int AS count
           FROM produce.delivery
          WHERE buyer_org_id = $1
          GROUP BY status`,
        [subjectId],
      );
      const settledTotal = await client.query(
        `SELECT COALESCE(SUM(total_amount), 0)::numeric AS total
           FROM produce.delivery
          WHERE buyer_org_id = $1 AND status = 'settled'`,
        [subjectId],
      );
      const contracts = await client.query(
        `SELECT COUNT(*)::int AS active_contracts
           FROM contract.contract c
           JOIN contract.contract_party cp ON cp.contract_id = c.contract_id
          WHERE cp.party_type = 'organization' AND cp.party_id = $1
            AND cp.party_role = 'buyer' AND c.status = 'active'`,
        [subjectId],
      );
      await logAccess(client, 'read', 'produce.delivery', subjectId);

      const statusCounts = { delivered: 0, accepted: 0, rejected: 0, settled: 0 };
      counts.rows.forEach((r) => { statusCounts[r.status] = r.count; });

      return {
        org_name: req.org.org_name,
        kyb_status: req.org.kyb_status,
        deliveries_by_status: statusCounts,
        needs_action_count: statusCounts.delivered + statusCounts.accepted,
        total_settled_amount: settledTotal.rows[0].total,
        active_contracts: contracts.rows[0].active_contracts,
      };
    });

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

const VALID_STATUSES = ['delivered', 'accepted', 'rejected', 'settled'];
// 'delivered' still needs quality confirmation; 'accepted' still needs
// settlement — both require the buyer to act. 'rejected' and 'settled' are
// at rest.
const ACTION_NEEDED_STATUSES = ['delivered', 'accepted'];

/**
 * GET /buyer/deliveries?status=delivered|accepted|rejected|settled|action_needed
 * Explicit `WHERE buyer_org_id = $1` — see the note at the top of this file.
 */
router.get('/deliveries', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status } = req.query;

  if (status && status !== 'action_needed' && !VALID_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: [...VALID_STATUSES, 'action_needed'] });
  }

  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const params = [subjectId];
      let statusFilter = '';
      if (status === 'action_needed') {
        params.push(ACTION_NEEDED_STATUSES);
        statusFilter = 'AND d.status = ANY($2)';
      } else if (status) {
        params.push(status);
        statusFilter = 'AND d.status = $2';
      }
      const result = await client.query(
        `SELECT d.delivery_id, d.unit_id, pu.commodity_code AS unit_commodity_code, pu.area_rai,
                f.farmer_id, f.full_name AS farmer_name,
                d.commodity_code, d.quantity_ton, d.unit_price, d.total_amount,
                d.quality_grade, d.status, d.contract_id, d.inspected_by, d.inspected_at,
                d.delivered_at, d.settled_at
           FROM produce.delivery d
           LEFT JOIN registry.production_unit pu ON pu.unit_id = d.unit_id
           LEFT JOIN identity.farmer f ON f.farmer_id = pu.owner_farmer_id
          WHERE d.buyer_org_id = $1 ${statusFilter}
          ORDER BY d.delivered_at DESC`,
        params,
      );
      await logAccess(client, 'read', 'produce.delivery', subjectId);
      return result.rows;
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /buyer/deliveries/:id — single delivery detail. The explicit
 * `WHERE buyer_org_id = $1 AND delivery_id = $2` is what makes an
 * out-of-scope id return 404 instead of another buyer's data.
 */
router.get('/deliveries/:id', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  try {
    const row = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query(
        `SELECT d.delivery_id, d.unit_id, pu.commodity_code AS unit_commodity_code, pu.area_rai,
                f.farmer_id, f.full_name AS farmer_name, f.phone AS farmer_phone,
                d.commodity_code, d.quantity_ton, d.unit_price, d.total_amount,
                d.quality_grade, d.status, d.contract_id, d.inspected_by, d.inspected_at,
                d.delivered_at, d.settled_at, d.settlement_entry_id
           FROM produce.delivery d
           LEFT JOIN registry.production_unit pu ON pu.unit_id = d.unit_id
           LEFT JOIN identity.farmer f ON f.farmer_id = pu.owner_farmer_id
          WHERE d.buyer_org_id = $1 AND d.delivery_id = $2`,
        [subjectId, id],
      );
      if (result.rows.length > 0) {
        await logAccess(client, 'read', 'produce.delivery', id);
      }
      return result.rows[0] || null;
    });

    if (!row) {
      return res.status(404).json({ error: 'delivery_not_found' });
    }
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /buyer/deliveries — record a new delivery.
 * Body: { unit_id, commodity_code, quantity_ton, contract_id?, cycle_id?, unit_price? }
 *
 * buyer_org_id is NEVER taken from the request body — always req.subject,
 * same rule as farmer_id in POST /farmer/loan-applications. If contract_id
 * is given, produce.record_delivery() itself validates the contract is
 * active, has an agreed price, and that this buyer is really the buyer
 * party on it (raises otherwise) — a "Spot Sale" (no contract_id) instead
 * requires unit_price directly, since there's no contract to price it from.
 */
router.post('/deliveries', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    unit_id: unitId,
    commodity_code: commodityCode,
    quantity_ton: quantityTon,
    contract_id: contractId,
    cycle_id: cycleId,
    unit_price: unitPrice,
  } = req.body || {};

  if (!unitId || !commodityCode || !quantityTon) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['unit_id', 'commodity_code', 'quantity_ton'],
    });
  }
  if (!contractId && !unitPrice) {
    return res.status(400).json({ error: 'unit_price_required_for_spot_sale' });
  }

  try {
    const deliveryId = await withSessionContext('organization', subjectId, async (client) => {
      const { rows } = await client.query(
        `SELECT produce.record_delivery($1, $2, $3, $4, $5, $6, $7) AS delivery_id`,
        [unitId, subjectId, commodityCode, quantityTon, contractId || null, cycleId || null, unitPrice || null],
      );
      const newDeliveryId = rows[0].delivery_id;
      await logAccess(client, 'write', 'produce.delivery', newDeliveryId);
      return newDeliveryId;
    });

    return res.status(201).json({ delivery_id: deliveryId, status: 'delivered' });
  } catch (err) {
    if (err.message && (err.message.includes('ไม่พบสัญญา') || err.message.includes('ต้อง active') || err.message.includes('ไม่มีราคาที่ตกลงกัน') || err.message.includes('ไม่ใช่ผู้ซื้อ') || err.message.includes('ต้องระบุ p_unit_price'))) {
      return res.status(409).json({ error: 'cannot_record_delivery', detail: err.message });
    }
    return next(err);
  }
});

/**
 * POST /buyer/deliveries/:id/confirm-quality
 * Body: { quality_grade, accepted, inspected_by }
 *
 * produce.confirm_quality() does NOT check that the caller owns the
 * delivery, and produce.delivery has no RLS to fall back on — so the
 * ownership gate lives entirely here: the SELECT below is scoped by
 * `buyer_org_id = $1`; zero rows means either it doesn't exist or it isn't
 * this buyer's, and either way the route 404s before ever calling the
 * function.
 */
router.post('/deliveries/:id/confirm-quality', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { quality_grade: qualityGrade, accepted, inspected_by: inspectedBy } = req.body || {};

  if (!qualityGrade || typeof accepted !== 'boolean' || !inspectedBy) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['quality_grade', 'accepted (boolean)', 'inspected_by'],
    });
  }

  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      const owned = await client.query(
        'SELECT status FROM produce.delivery WHERE buyer_org_id = $1 AND delivery_id = $2',
        [subjectId, id],
      );
      if (owned.rows.length === 0) {
        return { notFound: true };
      }
      try {
        await client.query('SELECT produce.confirm_quality($1, $2, $3, $4)', [id, qualityGrade, accepted, inspectedBy]);
        await logAccess(client, 'write', 'produce.delivery', id);
        return { status: accepted ? 'accepted' : 'rejected' };
      } catch (fnErr) {
        return { businessError: fnErr.message };
      }
    });

    if (result.notFound) {
      return res.status(404).json({ error: 'delivery_not_found' });
    }
    if (result.businessError) {
      return res.status(409).json({ error: 'cannot_confirm_quality', detail: result.businessError });
    }
    return res.json({ status: result.status });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /buyer/deliveries/:id/settle
 * Same ownership-gating pattern as confirm-quality, above. Triggers a real
 * ledger.transfer_funds() payment from the buyer's settlement account to
 * the production unit's wallet — requires the buyer to already be an
 * activated vendor (partner.vendor_profile.settlement_account_id set via
 * partner.activate_vendor()); if not, settle_delivery() raises and that
 * surfaces as a 409 here rather than a generic 500.
 */
router.post('/deliveries/:id/settle', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;

  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      const owned = await client.query(
        'SELECT status FROM produce.delivery WHERE buyer_org_id = $1 AND delivery_id = $2',
        [subjectId, id],
      );
      if (owned.rows.length === 0) {
        return { notFound: true };
      }
      try {
        const { rows } = await client.query('SELECT produce.settle_delivery($1) AS entry_id', [id]);
        await logAccess(client, 'write', 'produce.delivery', id);
        return { entryId: rows[0].entry_id };
      } catch (fnErr) {
        return { businessError: fnErr.message };
      }
    });

    if (result.notFound) {
      return res.status(404).json({ error: 'delivery_not_found' });
    }
    if (result.businessError) {
      return res.status(409).json({ error: 'cannot_settle', detail: result.businessError });
    }
    return res.json({ status: 'settled', settlement_entry_id: result.entryId });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /buyer/contracts — this org's forward-purchase portfolio (contracts
 * where it is the 'buyer' party). Same belt-and-suspenders pattern as
 * GET /farmer/contracts / GET /lender/contracts — contract.contract's own
 * RLS policy (party_own_contract) already scopes this identically.
 */
router.get('/contracts', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query(
        `SELECT c.contract_id, c.contract_type, c.status, c.related_unit_id,
                c.agreed_quantity, c.agreed_unit_price, c.quantity_unit,
                c.effective_date, c.expiry_date, c.terms_summary, c.created_at
           FROM contract.contract c
           JOIN contract.contract_party cp ON cp.contract_id = c.contract_id
          WHERE cp.party_type = 'organization' AND cp.party_id = $1 AND cp.party_role = 'buyer'
          ORDER BY c.created_at DESC`,
        [subjectId],
      );
      await logAccess(client, 'read', 'contract.contract', subjectId);
      return result.rows;
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /buyer/production-units — small directory of active production
 * units (with owning farmer's name) so the "record delivery" form doesn't
 * need the buyer to already know a unit_id by heart. Mirrors the intent of
 * GET /farmer/lenders. Deliberately read-only and minimal (no GPS
 * boundary, no farmer contact info) — a buyer doesn't need a full farmer
 * profile just to record what they physically received.
 */
router.get('/production-units', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query(
        `SELECT pu.unit_id, pu.unit_type, pu.commodity_code, pu.area_rai,
                f.farmer_id, f.full_name AS farmer_name
           FROM registry.production_unit pu
           JOIN identity.farmer f ON f.farmer_id = pu.owner_farmer_id
          WHERE pu.status = 'active'
          ORDER BY f.full_name`,
      );
      return result.rows;
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /buyer/commodities — registry.commodity_ref, for the delivery form's
 * commodity dropdown instead of hardcoding commodity codes in the frontend.
 */
router.get('/commodities', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query('SELECT commodity_code, name_th FROM registry.commodity_ref ORDER BY name_th');
      return result.rows;
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /buyer/price-quotes — this buyer's daily rice-buying-price
 * announcement: every rice grade in registry.rice_grade_ref (see
 * grant_input_supplier_and_buy_prices.sql), each with this buyer's current
 * quoted price (null for a grade never quoted). Same "pre-filled form"
 * shape as GET /machinery/rate-card, for the same reason — the frontend
 * renders one input per grade in one round trip rather than needing to
 * diff a partial list against the reference list itself.
 */
router.get('/price-quotes', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const items = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query(
        `SELECT g.grade_code, g.name_th, g.sort_order, g.product_form, g.group_th, g.standard_ref,
                q.quoted_price, q.price_unit, q.is_active, q.updated_at
           FROM registry.rice_grade_ref g
           LEFT JOIN marketplace.buy_price_quote q
             ON q.grade_code = g.grade_code AND q.org_id = $1
          ORDER BY (g.product_form = 'milled'), g.sort_order`,
        [subjectId],
      );
      await logAccess(client, 'read', 'marketplace.buy_price_quote', subjectId);
      return result.rows.map((r) => ({
        grade_code: r.grade_code,
        name_th: r.name_th,
        // ข้าวเปลือก/ข้าวสาร + กลุ่ม + มาตรฐานอ้างอิง (grant_rice_milled_grades.sql)
        product_form: r.product_form, group_th: r.group_th, standard_ref: r.standard_ref,
        quoted_price: r.is_active === false ? null : (r.quoted_price === null ? null : r.quoted_price),
        price_unit: r.price_unit || 'บาท/ตัน',
        updated_at: r.updated_at,
      }));
    });

    return res.json({ org_name: req.org.org_name, items });
  } catch (err) {
    return next(err);
  }
});

/**
 * PUT /buyer/price-quotes
 * Body: { "quotes": { "HOMMALI105": 12500, "PATHUMTHANI1": null, ... } }
 *
 * Upserts one row per grade_code present with a positive value — a grade
 * set to null/0 deactivates (is_active = false) rather than deletes,
 * mirroring PUT /machinery/rate-card's own reasoning (keeps history-free
 * but idempotent; also means a grade a buyer stops quoting simply
 * disappears from GET /farmer/rice-prices without losing the row). The
 * composite PRIMARY KEY (org_id, grade_code) on marketplace.buy_price_quote
 * is a genuine (non-partial) unique target, so ON CONFLICT (org_id,
 * grade_code) needs no WHERE-predicate — see the migration file's note on
 * why this sidesteps the ON CONFLICT/partial-index bug fixed earlier in
 * src/routes/machinery.js.
 */
router.put('/price-quotes', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { quotes } = req.body || {};

  if (!quotes || typeof quotes !== 'object' || Array.isArray(quotes)) {
    return res.status(400).json({ error: 'quotes_object_required' });
  }

  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      const validCodes = await client.query('SELECT grade_code FROM registry.rice_grade_ref');
      const validSet = new Set(validCodes.rows.map((r) => r.grade_code));

      for (const [gradeCode, rawValue] of Object.entries(quotes)) {
        if (!validSet.has(gradeCode)) {
          return { invalidGradeCode: gradeCode };
        }
        if (rawValue === null || rawValue === 0 || rawValue === '') {
          await client.query(
            `UPDATE marketplace.buy_price_quote SET is_active = false, updated_at = now()
              WHERE org_id = $1 AND grade_code = $2`,
            [subjectId, gradeCode],
          );
          continue;
        }
        const price = Number(rawValue);
        if (!Number.isFinite(price) || price <= 0) {
          return { invalidPrice: gradeCode };
        }
        await client.query(
          `INSERT INTO marketplace.buy_price_quote (org_id, grade_code, quoted_price, is_active, updated_at)
           VALUES ($1, $2, $3, true, now())
           ON CONFLICT (org_id, grade_code)
           DO UPDATE SET quoted_price = EXCLUDED.quoted_price, is_active = true, updated_at = now()`,
          [subjectId, gradeCode, price],
        );
      }
      await logAccess(client, 'write', 'marketplace.buy_price_quote', subjectId);
      return { ok: true };
    });

    if (result.invalidGradeCode) {
      return res.status(400).json({ error: 'invalid_grade_code', grade_code: result.invalidGradeCode });
    }
    if (result.invalidPrice) {
      return res.status(400).json({ error: 'invalid_price', grade_code: result.invalidPrice });
    }
    return res.json({ status: 'updated' });
  } catch (err) {
    return next(err);
  }
});

/**
 * M14.1 buyer-facing side of the Cooperative produce/processed-goods
 * catalog — browse + order + cancel, mirroring farmer.js's GET /farmer/
 * input-suppliers, GET /farmer/products, POST /farmer/orders,
 * GET /farmer/orders, POST /farmer/orders/:id/cancel exactly, just with
 * `buyer_org_id = subjectId` instead of `farmer_id = subjectId` on every
 * write and ownership check (see grant_cooperative_product_catalog.sql's
 * orderer_check — a product_order row has exactly one of the two set).
 * The seller side (list management, deciding on incoming orders) lives in
 * coopcollection.js as /coop/products*.
 */
const COOP_PRODUCT_CATEGORIES = ['produce', 'processed_good', 'other'];

/**
 * GET /buyer/coop-directory — every Verified Cooperative organization,
 * with how many active catalog products it currently has listed. Mirrors
 * GET /farmer/input-suppliers' shape.
 */
router.get('/coop-directory', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query(
        `SELECT o.org_id, o.org_name, COUNT(p.listing_id) FILTER (WHERE p.is_active) AS active_product_count
           FROM identity.organization o
           JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'Cooperative' AND r.status = 'Verified'
           LEFT JOIN marketplace.product_listing p ON p.org_id = o.org_id
          WHERE o.kyb_status = 'Verified'
          GROUP BY o.org_id, o.org_name
          ORDER BY o.org_name`,
      );
      return result.rows;
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /buyer/coop-products?category=&org_id= — browse the ACTIVE catalog
 * across every Verified Cooperative (or one, via org_id). `o.org_type =
 * 'Cooperative'` is a FIXED filter for the same reason GET /farmer/
 * products fixes it to an InputSupplier role check — marketplace.
 * product_listing is shared by both seller directions now, and each
 * browse route must only ever show its own audience's sellers. On top of
 * that, `p.category = ANY(COOP_PRODUCT_CATEGORIES)` is ALSO a FIXED
 * filter (not conditional on the client passing ?category=) — a
 * Cooperative that has additionally been Verified for the InputSupplier
 * role (self-requestable via POST /organization/roles, see
 * grant_organization_roles.sql) can list fertilizer/chemical/equipment
 * products of its own via /inputsupplier/products, aimed at farmers (see
 * GET /farmer/products in farmer.js) — without this filter those rows
 * would still match `o.org_type = 'Cooperative'` and bleed into this
 * buyer-facing catalog whenever a buyer browses without a category
 * filter. Featured listings sort first, same live-expiry computation as
 * GET /farmer/products.
 */
router.get('/coop-products', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { category, org_id: orgId } = req.query;

  if (category && !COOP_PRODUCT_CATEGORIES.includes(category)) {
    return res.status(400).json({ error: 'invalid_category', valid: COOP_PRODUCT_CATEGORIES });
  }

  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const params = [COOP_PRODUCT_CATEGORIES];
      const filters = ['p.is_active = true', "o.org_type = 'Cooperative'", `p.category = ANY($${params.length})`];
      if (category) { params.push(category); filters.push(`p.category = $${params.length}`); }
      if (orgId) { params.push(orgId); filters.push(`p.org_id = $${params.length}`); }

      const result = await client.query(
        `SELECT p.listing_id, p.org_id, o.org_name, p.category, p.product_name, p.brand,
                p.description, p.unit_price, p.price_unit, p.updated_at,
                (p.is_featured AND (p.featured_until IS NULL OR p.featured_until > now())) AS featured
           FROM marketplace.product_listing p
           JOIN identity.organization o ON o.org_id = p.org_id
          WHERE ${filters.join(' AND ')}
          ORDER BY (p.is_featured AND (p.featured_until IS NULL OR p.featured_until > now())) DESC,
                   o.org_name, p.category, p.product_name`,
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
 * POST /buyer/coop-products/orders
 * Body: { listing_id, quantity }
 * Same snapshot-at-order-time reasoning as POST /farmer/orders.
 * buyer_org_id is always req.subject, never the request body — farmer_id
 * is left NULL (the orderer_check CHECK constraint requires exactly one).
 */
router.post('/coop-products/orders', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { listing_id: listingId, quantity } = req.body || {};

  if (!listingId) {
    return res.status(400).json({ error: 'missing_required_fields', required: ['listing_id', 'quantity'] });
  }
  const qty = Number(quantity);
  if (!Number.isFinite(qty) || qty <= 0) {
    return res.status(400).json({ error: 'invalid_quantity' });
  }
  // ตัวเลือกการจัดส่ง (grant_transport_network_p5.sql) — ไม่ส่งมา = รับเองที่ผู้ขาย
  let delivery;
  try { delivery = OD.parseDelivery((req.body || {}).delivery); } catch (err) { return res.status(err.status).json(err.body); }

  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      // Same fixed category safety net as GET /buyer/coop-products above
      // — see that route's doc comment for why this must not depend on
      // the client-supplied ?category= filter.
      const listing = await client.query(
        `SELECT p.listing_id, p.org_id, p.category, p.product_name, p.unit_price, p.price_unit
           FROM marketplace.product_listing p
           JOIN identity.organization o ON o.org_id = p.org_id
          WHERE p.listing_id = $1 AND p.is_active = true AND o.org_type = 'Cooperative'
            AND p.category = ANY($2)`,
        [listingId, COOP_PRODUCT_CATEGORIES],
      );
      if (listing.rows.length === 0) return { listingNotFound: true };
      const l = listing.rows[0];
      const totalPrice = Math.round(qty * Number(l.unit_price) * 100) / 100;

      // คำสั่งซื้อ + การจัดส่งบันทึกพร้อมกัน
      await client.query('BEGIN');
      let rows;
      let estimate = null;
      try {
        ({ rows } = await client.query(
          `INSERT INTO marketplace.product_order
             (listing_id, org_id, buyer_org_id, product_name, category, unit_price, price_unit, quantity, total_price)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING order_id, listing_id, org_id, product_name, category, unit_price, price_unit,
                     quantity, total_price, status, requested_at`,
          [listingId, l.org_id, subjectId, l.product_name, l.category, l.unit_price, l.price_unit, qty, totalPrice],
        ));
        estimate = await OD.saveDelivery(client, rows[0].order_id, delivery, l.org_id);
        await logAccess(client, 'write', 'marketplace.product_order', rows[0].order_id);
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; }
      return { order: { ...rows[0], delivery_mode: delivery.mode, delivery_estimate: estimate } };
    });

    if (result.listingNotFound) {
      return res.status(404).json({ error: 'product_not_found' });
    }
    return res.status(201).json(result.order);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /buyer/coop-products/orders?status=... — this buyer's own order
 * history across every cooperative, joined with the cooperative's
 * org_name.
 */
router.get('/coop-products/orders', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status } = req.query;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const params = [subjectId];
      let filter = '';
      if (status) { params.push(status); filter = 'AND o.status = $2'; }

      const result = await client.query(
        `SELECT o.order_id, o.org_id, coop.org_name AS coop_org_name, o.product_name, o.category, o.unit_price,
                o.price_unit, o.quantity, o.total_price, o.status, o.decided_reason,
                o.requested_at, o.decided_at, o.fulfilled_at, ${OD.COLS}
           FROM marketplace.product_order o
           JOIN identity.organization coop ON coop.org_id = o.org_id
           ${OD.JOIN}
          WHERE o.buyer_org_id = $1 ${filter}
          ORDER BY o.requested_at DESC`,
        params,
      );
      await logAccess(client, 'read', 'marketplace.product_order', subjectId);
      return OD.scrub(result.rows, 'buyer');
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /buyer/coop-products/orders/:id/cancel — a buyer can cancel their
 * OWN order, only while it's still `requested` — same "before the seller
 * has acted on it" rule as POST /farmer/orders/:id/cancel.
 */
router.post('/coop-products/orders/:id/cancel', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      const existing = await client.query(
        'SELECT status FROM marketplace.product_order WHERE buyer_org_id = $1 AND order_id = $2',
        [subjectId, id],
      );
      if (existing.rows.length === 0) return { notFound: true };
      if (existing.rows[0].status !== 'requested') return { wrongStatus: existing.rows[0].status };

      const { rows } = await client.query(
        `UPDATE marketplace.product_order
            SET status = 'cancelled', updated_at = now()
          WHERE buyer_org_id = $1 AND order_id = $2
          RETURNING order_id, status`,
        [subjectId, id],
      );
      await logAccess(client, 'write', 'marketplace.product_order', id);
      return { order: rows[0] };
    });

    if (result.notFound) {
      return res.status(404).json({ error: 'order_not_found' });
    }
    if (result.wrongStatus) {
      return res.status(409).json({ error: 'order_not_requested', current_status: result.wrongStatus });
    }
    return res.json(result.order);
  } catch (err) {
    return next(err);
  }
});

/**
 * ============================================================================
 * ⚡ ประกาศรับซื้อด่วน (Flash Buy Campaign) — จำกัดจำนวน
 * ============================================================================
 * A buyer announces a buy price for a commodity, capped at a maximum
 * quantity (quantity_limit_ton) — meant for "เร่งซื้อผลผลิตเข้าสต๊อกในช่วง
 * เวลาสั้นๆ" (fast, short-window stocking). Farmers sell into it from
 * GET/POST /farmer/buy-campaigns* — each sell-in deducts from the running
 * total immediately (marketplace.sell_into_buy_campaign(), see
 * grant_flash_buy_campaign.sql) and the campaign auto-closes the instant
 * quantity_sold_ton reaches quantity_limit_ton. A buyer can also close one
 * early via POST .../close (e.g. a pricing mistake, or demand satisfied
 * some other way) — once closed for either reason, it can never reopen;
 * the buyer has to post a brand new campaign, exactly as requested.
 *
 * IMPORTANT — same notice as the frontend must show: the price announced
 * here is valid ONLY for sales completed through this online system. It
 * is NOT a reference/justification for in-person sales at a collection
 * yard (ลานรับซื้อ) or mill gate (หน้าโรงงาน) — this is a UI-only
 * disclaimer (buyer-create-form + farmer browse page), not enforced by
 * the database, since there is nothing in a database to enforce about an
 * off-platform conversation.
 *
 * A campaign's own row never needs an ownership check beyond
 * `WHERE org_id = $1` — same explicit-WHERE convention as every other
 * marketplace./produce. table in this codebase (no RLS on either new
 * table, see the migration's own note on why).
 */

/**
 * GET /buyer/buy-campaigns — every campaign THIS buyer has ever posted
 * (open and closed), newest first, with remaining quantity computed
 * server-side so the frontend never has to.
 */
router.get('/buy-campaigns', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query(
        `SELECT bc.campaign_id, bc.commodity_code, c.name_th AS commodity_name,
                bc.unit_price, bc.price_unit, bc.quantity_limit_ton, bc.quantity_sold_ton,
                (bc.quantity_limit_ton - bc.quantity_sold_ton) AS remaining_ton,
                bc.status, bc.note, bc.created_at, bc.closed_at
           FROM marketplace.buy_campaign bc
           JOIN registry.commodity_ref c ON c.commodity_code = bc.commodity_code
          WHERE bc.org_id = $1
          ORDER BY bc.created_at DESC`,
        [subjectId],
      );
      await logAccess(client, 'read', 'marketplace.buy_campaign', subjectId);
      return result.rows;
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /buyer/buy-campaigns — open a new flash buy campaign.
 * Body: { commodity_code, unit_price, quantity_limit_ton, price_unit?, note? }
 */
router.post('/buy-campaigns', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    commodity_code: commodityCode,
    unit_price: unitPriceRaw,
    quantity_limit_ton: quantityLimitRaw,
    price_unit: priceUnit,
    note,
  } = req.body || {};

  if (!commodityCode || unitPriceRaw === undefined || unitPriceRaw === null || quantityLimitRaw === undefined || quantityLimitRaw === null) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['commodity_code', 'unit_price', 'quantity_limit_ton'],
    });
  }

  const unitPrice = Number(unitPriceRaw);
  const quantityLimit = Number(quantityLimitRaw);
  if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
    return res.status(400).json({ error: 'invalid_unit_price' });
  }
  if (!Number.isFinite(quantityLimit) || quantityLimit <= 0) {
    return res.status(400).json({ error: 'invalid_quantity_limit' });
  }

  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      const commodity = await client.query(
        'SELECT commodity_code FROM registry.commodity_ref WHERE commodity_code = $1',
        [commodityCode],
      );
      if (commodity.rows.length === 0) {
        return { invalidCommodity: true };
      }

      const { rows } = await client.query(
        `INSERT INTO marketplace.buy_campaign (org_id, commodity_code, unit_price, price_unit, quantity_limit_ton, note)
         VALUES ($1, $2, $3, COALESCE($4, 'บาท/ตัน'), $5, $6)
         RETURNING campaign_id, status, created_at`,
        [subjectId, commodityCode, unitPrice, priceUnit || null, quantityLimit, note || null],
      );
      await logAccess(client, 'write', 'marketplace.buy_campaign', rows[0].campaign_id);
      return { campaign: rows[0] };
    });

    if (result.invalidCommodity) {
      return res.status(400).json({ error: 'invalid_commodity_code' });
    }
    return res.status(201).json(result.campaign);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /buyer/buy-campaigns/:id/close — manually close a still-open
 * campaign before it fills naturally (e.g. a pricing mistake, or the
 * buyer got enough stock some other way). Same "must own it, must still
 * be open" gating as POST /buyer/coop-products/orders/:id/cancel above.
 * A campaign closed this way behaves identically to one that auto-closed
 * by filling — it can never reopen; a new campaign is the only way to
 * keep buying, exactly as requested.
 */
router.post('/buy-campaigns/:id/close', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      const existing = await client.query(
        'SELECT status FROM marketplace.buy_campaign WHERE org_id = $1 AND campaign_id = $2',
        [subjectId, id],
      );
      if (existing.rows.length === 0) return { notFound: true };
      if (existing.rows[0].status !== 'open') return { alreadyClosed: true };

      const { rows } = await client.query(
        `UPDATE marketplace.buy_campaign
            SET status = 'closed', closed_at = now()
          WHERE org_id = $1 AND campaign_id = $2
          RETURNING campaign_id, status, closed_at`,
        [subjectId, id],
      );
      await logAccess(client, 'write', 'marketplace.buy_campaign', id);
      return { campaign: rows[0] };
    });

    if (result.notFound) {
      return res.status(404).json({ error: 'campaign_not_found' });
    }
    if (result.alreadyClosed) {
      return res.status(409).json({ error: 'campaign_already_closed' });
    }
    return res.json(result.campaign);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
