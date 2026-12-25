const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');

const router = express.Router();

/**
 * Logistics (โลจิสติกส์/ขนส่งทั่วไป) portal — the org-facing side of the
 * schema grant_cooperative_logistics.sql already built for cooperatives
 * (see src/routes/coopcollection.js's own "M13 Logistics" section). Until
 * grant_logistics_portal.sql, a "carrier" was just a free-text record a
 * cooperative typed in itself — a real, self-registered org_type=
 * 'Logistics' organization had no way to log in and see its own assigned
 * work at all (this was the one remaining self-registerable org_type with
 * no dedicated portal — see backend/README.md).
 *
 * This file is deliberately thin: it does NOT duplicate any business logic
 * from grant_cooperative_logistics.sql's functions (dispatch_shipment /
 * record_pod / report_exception) — it calls the exact same SQL functions
 * coopcollection.js calls, just gated by a different ownership check
 * ("does this shipment's carrier.linked_org_id match my own org_id"
 * instead of coopcollection.js's "does this shipment.org_id match my own
 * org_id"). Two different, equally legitimate parties act on the same
 * shipment lifecycle — the cooperative that books it, the carrier that
 * carries it out — exactly like a real shipment works.
 *
 * Deliberately simple auth gate (requireOrganization, not
 * requireOrganizationOrStaff) — same choice villagefund.js made for the
 * same reason: this is a brand-new portal for a standalone company logging
 * in with its own org account, not a cooperative-staff-delegated one.
 */
router.use(requireAuth, requireOrganization);

/**
 * Confirms the authenticated organization actually HOLDS a Verified
 * 'Logistics' role — same two-layer pattern (entity kyb_status, then
 * role-level identity.organization_role status) as every other portal's
 * own requireXxxOrg (see requireVillageFundOrg in villagefund.js for the
 * closest twin — copy-paste pattern, since there is no generic
 * requireOrgType() helper in this codebase).
 */
async function requireLogisticsOrg(req, res, next) {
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
        `SELECT status FROM identity.organization_role WHERE org_id = $1 AND role_type = 'Logistics'`,
        [subjectId],
      );
      return { org: orgRow, roleStatus: role.rows[0] ? role.rows[0].status : null };
    });

    if (result.orgMissing) {
      return res.status(403).json({ error: 'logistics_subject_required' });
    }
    if (result.kybNotVerified) {
      return res.status(403).json({
        error: 'kyb_not_verified', kyb_status: result.org.kyb_status, org_name: result.org.org_name,
      });
    }
    if (result.roleStatus !== 'Verified') {
      return res.status(403).json({
        error: 'role_not_verified', role_type: 'Logistics', role_status: result.roleStatus, org_name: result.org.org_name,
      });
    }
    req.org = result.org;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /logistics/empty-legs — the backhaul/empty-leg BOARD: any
 * authenticated organization can browse open postings a carrier made
 * ("I have spare capacity from A to B on date X"), not just Logistics-role
 * ones — see grant_logistics_marketplace.sql's design note 4 for why this
 * sits BEFORE requireLogisticsOrg below (restricting the read side to
 * carriers only would make the board pointless, since the whole point is
 * a cooperative/buyer discovering cheap spare capacity). Not gated on KYB
 * status either, matching GET /procurement/rfqs's own "browse is open"
 * convention. Posting one (further below, after the gate) still requires
 * a Verified Logistics org — only a real carrier has a truck to offer.
 * Optional ?status= (defaults to Open, the only status useful to browse).
 */
router.get('/empty-legs', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status } = req.query;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const effectiveStatus = status || 'Open';
      const result = await client.query(
        `SELECT el.empty_leg_id, el.org_id, o.org_name AS carrier_org_name, el.carrier_vehicle_id,
                cv.vehicle_type, cv.license_plate, cv.capacity_ton AS vehicle_capacity_ton,
                el.origin, el.destination, el.available_date, el.capacity_ton, el.note, el.contact_phone,
                el.status, el.created_at
           FROM logistics.empty_leg el
           JOIN identity.organization o ON o.org_id = el.org_id
           LEFT JOIN logistics.carrier_vehicle cv ON cv.carrier_vehicle_id = el.carrier_vehicle_id
          WHERE el.status = $1
          ORDER BY el.available_date ASC`,
        [effectiveStatus],
      );
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.use(requireLogisticsOrg);

const EXCEPTION_TYPES = ['Damage', 'Shortage', 'Delay', 'Rejected', 'Temperature', 'Other']; // Temperature: grant_logistics_tracking.sql
const VEHICLE_TYPES = ['Truck', 'Trailer', 'Pickup', 'Other'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_LEG_STATUSES = ['Open', 'Booked', 'Cancelled', 'Expired'];

/**
 * Resolves a shipment_id iff a carrier LINKED to this org (see
 * grant_logistics_portal.sql) is the one carrying it, else null. Mirrors
 * coopcollection.js's assertShipmentOwned, just scoped by
 * carrier.linked_org_id instead of shipment.org_id.
 */
async function assertShipmentAssignedToOrg(client, subjectId, shipmentId) {
  const { rows } = await client.query(
    `SELECT s.shipment_id FROM logistics.shipment s
       JOIN logistics.carrier c ON c.carrier_id = s.carrier_id
      WHERE s.shipment_id = $1 AND c.linked_org_id = $2`,
    [shipmentId, subjectId],
  );
  return rows.length > 0;
}

/**
 * GET /logistics/dashboard — org info plus a count of assigned shipments
 * by status, from logistics.v_shipment_summary filtered by
 * carrier.linked_org_id (widened onto that view by grant_logistics_portal.sql).
 */
router.get('/dashboard', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      const counts = await client.query(
        `SELECT status, COUNT(*)::int AS count
           FROM logistics.v_shipment_summary
          WHERE linked_org_id = $1
          GROUP BY status`,
        [subjectId],
      );
      const openExceptions = await client.query(
        `SELECT COUNT(*)::int AS count
           FROM logistics.shipment_exception e
           JOIN logistics.shipment s ON s.shipment_id = e.shipment_id
           JOIN logistics.carrier c ON c.carrier_id = s.carrier_id
          WHERE c.linked_org_id = $1 AND e.resolved = false`,
        [subjectId],
      );
      // active_vehicle_count / open_empty_leg_count (grant_logistics_
      // marketplace.sql): the two new self-service pieces this org
      // manages directly, surfaced here so the dashboard's overview cards
      // don't need two extra round trips just to show a count.
      const vehicleCount = await client.query(
        `SELECT COUNT(*)::int AS count FROM logistics.carrier_vehicle WHERE org_id = $1 AND status = 'active'`,
        [subjectId],
      );
      const openEmptyLegCount = await client.query(
        `SELECT COUNT(*)::int AS count FROM logistics.empty_leg WHERE org_id = $1 AND status = 'Open'`,
        [subjectId],
      );
      await logAccess(client, 'read', 'logistics.shipment', subjectId);

      const statusCounts = { Pending: 0, InTransit: 0, Delivered: 0, Cancelled: 0 };
      counts.rows.forEach((r) => { statusCounts[r.status] = r.count; });

      return {
        org_name: req.org.org_name,
        kyb_status: req.org.kyb_status,
        shipments_by_status: statusCounts,
        needs_action_count: statusCounts.Pending + statusCounts.InTransit,
        open_exception_count: openExceptions.rows[0].count,
        active_vehicle_count: vehicleCount.rows[0].count,
        open_empty_leg_count: openEmptyLegCount.rows[0].count,
      };
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /logistics/shipments — every shipment assigned to this org (across
 * however many different cooperatives link to it — see
 * grant_logistics_portal.sql's Follow-up note), most recent first.
 * Optional ?status= filter (Pending|InTransit|Delivered|Cancelled).
 */
router.get('/shipments', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status } = req.query;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const params = [subjectId];
      let filter = '';
      if (status) {
        params.push(status);
        filter = 'AND status = $2';
      }
      const result = await client.query(
        `SELECT shipment_id, org_id, coop_org_name, carrier_id, carrier_name, vehicle_id, license_plate,
                destination_name, destination_org_id, driver_name, status,
                scheduled_at, dispatched_at, delivered_at, cancelled_at, cancelled_by, cancel_reason,
                created_by, created_at, item_count, total_quantity_ton,
                pod_received_by, pod_received_quantity_ton, pod_recorded_at, exception_count
           FROM logistics.v_shipment_summary
          WHERE linked_org_id = $1 ${filter}
          ORDER BY created_at DESC`,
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
 * GET /logistics/shipments/:id — shipment detail: the summary row, every
 * cargo item, the proof-of-delivery (if any), and the exception log. Same
 * shape as GET /coop/logistics/shipments/:id.
 */
router.get('/shipments/:id', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      const shipment = await client.query(
        `SELECT shipment_id, org_id, coop_org_name, carrier_id, carrier_name, vehicle_id, license_plate,
                destination_name, destination_org_id, driver_name, status,
                scheduled_at, dispatched_at, delivered_at, cancelled_at, cancelled_by, cancel_reason,
                created_by, created_at, item_count, total_quantity_ton,
                pod_received_by, pod_received_quantity_ton, pod_recorded_at, exception_count
           FROM logistics.v_shipment_summary WHERE shipment_id = $1 AND linked_org_id = $2`,
        [id, subjectId],
      );
      if (shipment.rows.length === 0) return null;

      const items = await client.query(
        `SELECT si.shipment_item_id, si.item_type, si.quantity_ton, si.recorded_by, si.recorded_at,
                l.lot_note, l.commodity_code AS lot_commodity_code,
                fg.product_name AS finished_good_product_name
           FROM logistics.shipment_item si
           LEFT JOIN produce.lot l ON l.lot_id = si.lot_id
           LEFT JOIN processing.finished_good fg ON fg.finished_good_id = si.finished_good_id
          WHERE si.shipment_id = $1
          ORDER BY si.recorded_at`,
        [id],
      );

      const pod = await client.query(
        'SELECT pod_id, received_by, received_quantity_ton, signature_name, note, recorded_by, recorded_at FROM logistics.proof_of_delivery WHERE shipment_id = $1',
        [id],
      );

      const exceptions = await client.query(
        `SELECT exception_id, exception_type, description, reported_by, reported_at, resolved, resolved_at, resolution_note
           FROM logistics.shipment_exception WHERE shipment_id = $1 ORDER BY reported_at DESC`,
        [id],
      );

      return {
        shipment: shipment.rows[0],
        items: items.rows,
        proof_of_delivery: pod.rows[0] || null,
        exceptions: exceptions.rows,
      };
    });

    if (!result) return res.status(404).json({ error: 'shipment_not_found' });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /logistics/shipments/:id/dispatch — the carrier marks that the
 * truck has actually left. Body: { dispatched_by }
 */
router.post('/shipments/:id/dispatch', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { dispatched_by: dispatchedBy } = req.body || {};

  if (!dispatchedBy) {
    return res.status(400).json({ error: 'missing_required_fields', required: ['dispatched_by'] });
  }

  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      if (!(await assertShipmentAssignedToOrg(client, subjectId, id))) return { shipmentNotFound: true };

      try {
        await client.query('SELECT logistics.dispatch_shipment($1, $2)', [id, dispatchedBy]);
        await logAccess(client, 'write', 'logistics.shipment', id);
        return { ok: true };
      } catch (fnErr) {
        return { businessError: fnErr.message };
      }
    });

    if (result.shipmentNotFound) return res.status(404).json({ error: 'shipment_not_found' });
    if (result.businessError) return res.status(409).json({ error: 'cannot_dispatch_shipment', detail: result.businessError });
    return res.json({ status: 'InTransit' });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /logistics/shipments/:id/pod — the carrier records proof of
 * delivery once the destination has received the cargo.
 * Body: { received_by, received_quantity_ton, recorded_by, signature_name?, note? }
 */
router.post('/shipments/:id/pod', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const {
    received_by: receivedBy, received_quantity_ton: receivedQuantityTon, recorded_by: recordedBy,
    signature_name: signatureName, note,
  } = req.body || {};

  if (!receivedBy || receivedQuantityTon === undefined || receivedQuantityTon === null || !recordedBy) {
    return res.status(400).json({ error: 'missing_required_fields', required: ['received_by', 'received_quantity_ton', 'recorded_by'] });
  }

  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      if (!(await assertShipmentAssignedToOrg(client, subjectId, id))) return { shipmentNotFound: true };

      try {
        const { rows } = await client.query(
          'SELECT logistics.record_pod($1, $2, $3, $4, $5, $6) AS pod_id',
          [id, receivedBy, receivedQuantityTon, recordedBy, signatureName || null, note || null],
        );
        await logAccess(client, 'write', 'logistics.proof_of_delivery', rows[0].pod_id);
        return { podId: rows[0].pod_id };
      } catch (fnErr) {
        return { businessError: fnErr.message };
      }
    });

    if (result.shipmentNotFound) return res.status(404).json({ error: 'shipment_not_found' });
    if (result.businessError) return res.status(409).json({ error: 'cannot_record_pod', detail: result.businessError });
    return res.status(201).json({ pod_id: result.podId, status: 'Delivered' });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /logistics/shipments/:id/exceptions — the carrier reports something
 * that went wrong (damage, shortage, delay, rejection) along the way.
 * Resolving an exception stays the cooperative's own call (POST
 * /coop/logistics/exceptions/:id/resolve) — not exposed here.
 * Body: { exception_type: Damage|Shortage|Delay|Rejected|Other, description, reported_by }
 */
router.post('/shipments/:id/exceptions', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { exception_type: exceptionType, description, reported_by: reportedBy } = req.body || {};

  if (!exceptionType || !description || !reportedBy) {
    return res.status(400).json({ error: 'missing_required_fields', required: ['exception_type', 'description', 'reported_by'] });
  }
  if (!EXCEPTION_TYPES.includes(exceptionType)) {
    return res.status(400).json({ error: 'invalid_exception_type', valid: EXCEPTION_TYPES });
  }

  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      if (!(await assertShipmentAssignedToOrg(client, subjectId, id))) return { shipmentNotFound: true };

      try {
        const { rows } = await client.query(
          'SELECT logistics.report_exception($1, $2, $3, $4) AS exception_id',
          [id, exceptionType, description, reportedBy],
        );
        await logAccess(client, 'write', 'logistics.shipment_exception', rows[0].exception_id);
        return { exceptionId: rows[0].exception_id };
      } catch (fnErr) {
        return { businessError: fnErr.message };
      }
    });

    if (result.shipmentNotFound) return res.status(404).json({ error: 'shipment_not_found' });
    if (result.businessError) return res.status(409).json({ error: 'cannot_report_exception', detail: result.businessError });
    return res.status(201).json({ exception_id: result.exceptionId });
  } catch (err) {
    return next(err);
  }
});

// =============================================================================
// Fleet registry (ทะเบียนรถบรรทุก/รถพ่วง) — logistics.carrier_vehicle, this
// org's OWN self-declared fleet (see grant_logistics_marketplace.sql's
// design note 1 for why this is a separate table from the cooperative-side
// logistics.vehicle used earlier in this file).
// =============================================================================

/** GET /logistics/vehicles — this org's own fleet, every status. */
router.get('/vehicles', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query(
        `SELECT ${VEHICLE_COLUMNS} FROM logistics.carrier_vehicle WHERE org_id = $1 ORDER BY created_at DESC`,
        [subjectId],
      );
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * ข้อมูลรถ (POST/PUT /logistics/vehicles) — ฟิลด์เพิ่มของ grant_group_buy_shipment.sql ใช้ตรวจกับจุดรับของ
 * ตอนวางแผนเที่ยวรถประมูลรวมออเดอร์: wheel_class (pickup|6w|10w|trailer), gvw_tons (น้ำหนักรวมตามทะเบียน),
 * plate_province, insurance_expires_on (YYYY-MM-DD) — ไม่บังคับทั้งหมด
 * คืน { value } หรือ { error }
 */
const WHEEL_CLASSES = ['motorcycle', 'car', 'suv', 'pickup', '6w', '10w', 'trailer'];
// ลักษณะตัวถัง (grant_logistics_core_lg1.sql): กระบะเปิด · รถคอก · ตู้ทึบ · ตู้เย็น · พื้นเรียบ · ถังของเหลว · ดัมพ์ · หางบรรทุกตู้คอนเทนเนอร์
const BODY_TYPES = ['open', 'cage', 'box', 'reefer', 'flatbed', 'tank', 'dump', 'container', 'other', 'tractor'];
const VEHICLE_COLUMNS = `carrier_vehicle_id, vehicle_type, license_plate, capacity_ton, status, created_at,
  wheel_class, gvw_tons, plate_province, to_char(insurance_expires_on, 'YYYY-MM-DD') AS insurance_expires_on, is_refrigerated,
  body_type, volume_cbm, cargo_length_m, to_char(registration_expires_on, 'YYYY-MM-DD') AS registration_expires_on, coupling, review_status, review_note, reviewed_at,
  temp_min_c, temp_max_c, to_char(permit_expires_on, 'YYYY-MM-DD') AS permit_expires_on`;
const optNum = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function readVehicle(body) {
  const b = body || {};
  const vehicleType = b.vehicle_type;
  const licensePlate = String(b.license_plate || '').trim();
  if (!vehicleType || !licensePlate) return { error: 'missing_required_fields', required: ['vehicle_type', 'license_plate'] };
  if (!VEHICLE_TYPES.includes(vehicleType)) return { error: 'invalid_vehicle_type', valid: VEHICLE_TYPES };
  if (licensePlate.length > 40) return { error: 'invalid_license_plate' };
  const capacityTon = optNum(b.capacity_ton);
  if (capacityTon !== null && (!Number.isFinite(capacityTon) || capacityTon <= 0)) return { error: 'invalid_capacity_ton' };
  const gvw = optNum(b.gvw_tons);
  if (gvw !== null && (!Number.isFinite(gvw) || gvw <= 0 || gvw > 999)) return { error: 'invalid_gvw_tons' };
  const wheelClass = b.wheel_class ? String(b.wheel_class) : null;
  if (wheelClass && !WHEEL_CLASSES.includes(wheelClass)) return { error: 'invalid_wheel_class', valid: WHEEL_CLASSES };
  const province = b.plate_province ? String(b.plate_province).trim() : null;
  if (province && province.length > 100) return { error: 'invalid_plate_province' };
  const insurance = b.insurance_expires_on ? String(b.insurance_expires_on) : null;
  if (insurance && !DATE_RE.test(insurance)) return { error: 'invalid_insurance_expires_on' };
  // รถตู้เย็น (grant_transport_network_p2.sql) · ไม่ส่งมา = POST ไม่ใช่ตู้เย็น / PUT คงค่าเดิม
  const reefer = b.is_refrigerated === undefined || b.is_refrigerated === null ? null : Boolean(b.is_refrigerated);
  const bodyType = b.body_type ? String(b.body_type) : null;
  if (bodyType && !BODY_TYPES.includes(bodyType)) return { error: 'invalid_body_type', valid: BODY_TYPES };
  const volume = optNum(b.volume_cbm);
  if (volume !== null && (!Number.isFinite(volume) || volume <= 0 || volume > 999)) return { error: 'invalid_volume_cbm' };
  const length = optNum(b.cargo_length_m);
  if (length !== null && (!Number.isFinite(length) || length <= 0 || length > 30)) return { error: 'invalid_cargo_length_m' };
  const regExp = b.registration_expires_on ? String(b.registration_expires_on) : null;
  if (regExp && !DATE_RE.test(regExp)) return { error: 'invalid_registration_expires_on' };
  const coupling = b.coupling ? String(b.coupling) : null;   // หัวลาก (LG7): ขนาดสลักพ่วง (นิ้ว)
  if (coupling && !['2', '3.5'].includes(coupling)) return { error: 'invalid_coupling', valid: ['2', '3.5'] };
  // ช่วงอุณหภูมิที่ตู้ทำได้ + ใบอนุญาตขนส่ง (grant_transport_membership_tm1.sql) · รถที่ไม่ใช่ตู้เย็นไม่มีช่วงอุณหภูมิ
  const cold = reefer !== false && bodyType !== 'tractor'; const tMin = cold ? optNum(b.temp_min_c) : null; const tMax = cold ? optNum(b.temp_max_c) : null;
  if ((tMin === null) !== (tMax === null) || (tMin !== null && !(tMin >= -40 && tMax <= 40 && tMin <= tMax))) return { error: 'invalid_vehicle_temp' };
  const permit = b.permit_expires_on ? String(b.permit_expires_on) : null;
  if (permit && !DATE_RE.test(permit)) return { error: 'invalid_permit_expires_on' };
  const keepTm = ['temp_min_c', 'temp_max_c', 'permit_expires_on'].every((k) => b[k] === undefined);
  // ไม่ส่งช่องเพิ่มของ LG1 มาเลย (หน้าเดิม/ระบบภายนอก) = คงค่าเดิม
  const keepExtra = ['body_type', 'volume_cbm', 'cargo_length_m', 'registration_expires_on'].every((k) => b[k] === undefined);
  return { value: [vehicleType, licensePlate, capacityTon, wheelClass, gvw, province || null, insurance, reefer, bodyType, volume, length, regExp, bodyType === 'tractor' ? coupling : null], keepExtra, tm: [tMin, tMax, permit], keepTm, plate: licensePlate, province: province || null };
}
/** ทะเบียนเดียวกันที่ใช้งานอยู่ในบริษัทเดียวกันแล้ว = ปฏิเสธ (ล็อกก่อนตรวจ กันกดเพิ่มพร้อมกัน) · จังหวัดไม่ได้กรอกฝั่งใดฝั่งหนึ่ง เทียบเฉพาะเลขทะเบียน
 *  รถคันเดียวกันในหลายบริษัททำได้ (รถร่วม) — ใช้ปฏิทินจองเดียวกัน และทีมงานเห็นว่าซ้ำตอนตรวจเอกสาร */
async function plateTaken(client, orgId, plate, province, exceptId = null) {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('fleet_plate:' || $1::text))`, [orgId]);
  return (await client.query(
    `SELECT license_plate, plate_province FROM logistics.carrier_vehicle v WHERE v.org_id = $1 AND v.status = 'active' AND ($4::uuid IS NULL OR v.carrier_vehicle_id <> $4)
        AND logistics.plate_core(v.license_plate) <> '' AND logistics.plate_core(v.license_plate) = logistics.plate_core($2)
        AND (logistics.vehicle_key(v.license_plate, v.plate_province, '00000000-0000-0000-0000-000000000000') = logistics.vehicle_key($2, $3, '00000000-0000-0000-0000-000000000000')
          OR logistics.vehicle_key(v.license_plate, v.plate_province, '00000000-0000-0000-0000-000000000000') LIKE 'v#%' OR logistics.vehicle_key($2, $3, '00000000-0000-0000-0000-000000000000') LIKE 'v#%') LIMIT 1`, [orgId, plate, province, exceptId],
  )).rows[0] || null;
}
/** ทำใน 1 ธุรกรรม */
async function inTxn(client, fn) { await client.query('BEGIN'); try { const r = await fn(); await client.query('COMMIT'); return r; } catch (e) { await client.query('ROLLBACK'); throw e; } }

/**
 * POST /logistics/vehicles — add one vehicle to this org's fleet.
 * Body: { vehicle_type: Truck|Trailer|Pickup|Other, license_plate, capacity_ton?, wheel_class?, gvw_tons?,
 *         plate_province?, insurance_expires_on? }
 */
router.post('/vehicles', async (req, res, next) => {
  const { subjectId } = req.subject;
  const v = readVehicle(req.body);
  if (v.error) return res.status(400).json(v);

  try {
    const row = await withSessionContext('organization', subjectId, (client) => inTxn(client, async () => {
      const dup = await plateTaken(client, subjectId, v.plate, v.province); if (dup) return { dup };
      const { rows } = await client.query(
        `INSERT INTO logistics.carrier_vehicle
           (org_id, vehicle_type, license_plate, capacity_ton, wheel_class, gvw_tons, plate_province, insurance_expires_on, is_refrigerated,
            body_type, volume_cbm, cargo_length_m, registration_expires_on, coupling, temp_min_c, temp_max_c, permit_expires_on)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, false), $10, $11, $12, $13, $14, $15, $16, $17)
         RETURNING ${VEHICLE_COLUMNS}`,
        [subjectId, ...v.value, ...v.tm],
      );
      await logAccess(client, 'write', 'logistics.carrier_vehicle', rows[0].carrier_vehicle_id);
      return rows[0];
    }));
    if (row.dup) return res.status(409).json({ error: 'plate_exists', ...row.dup });
    return res.status(201).json(row);
  } catch (err) {
    return next(err);
  }
});

/** PUT /logistics/vehicles/:id — แก้ข้อมูลรถ (body เหมือน POST) · เที่ยวรถที่วางแผนแล้วใช้สำเนาเดิม */
router.put('/vehicles/:id', async (req, res, next) => {
  const { subjectId } = req.subject;
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'vehicle_not_found' });
  const v = readVehicle(req.body);
  if (v.error) return res.status(400).json(v);
  try {
    const row = await withSessionContext('organization', subjectId, (client) => inTxn(client, async () => {
      // แก้ช่องอื่นของรถที่ซ้ำอยู่ก่อนแล้วยังทำได้ ห้ามเฉพาะตอนเปลี่ยนทะเบียนไปซ้ำคันอื่น
      const was = (await client.query('SELECT license_plate, plate_province, status FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2', [req.params.id, subjectId])).rows[0];
      if (was && was.status === 'active' && (was.license_plate !== v.plate || (was.plate_province || null) !== v.province)) { const dup = await plateTaken(client, subjectId, v.plate, v.province, req.params.id); if (dup) return { dup }; }
      const { rows } = await client.query(
        `UPDATE logistics.carrier_vehicle
            SET vehicle_type = $3, license_plate = $4, capacity_ton = $5, wheel_class = $6, gvw_tons = $7,
                plate_province = $8, insurance_expires_on = $9, is_refrigerated = COALESCE($10, is_refrigerated),
                body_type = CASE WHEN $16 THEN body_type ELSE $11 END, volume_cbm = CASE WHEN $16 THEN volume_cbm ELSE $12::numeric END,
                cargo_length_m = CASE WHEN $16 THEN cargo_length_m ELSE $13::numeric END, coupling = CASE WHEN $16 THEN coupling ELSE $15 END,
                registration_expires_on = CASE WHEN $16 THEN registration_expires_on ELSE $14::date END,
                temp_min_c = CASE WHEN $10 IS FALSE THEN NULL WHEN $20 THEN temp_min_c ELSE $17::numeric END, temp_max_c = CASE WHEN $10 IS FALSE THEN NULL WHEN $20 THEN temp_max_c ELSE $18::numeric END,
                permit_expires_on = CASE WHEN $20 THEN permit_expires_on ELSE $19::date END, updated_at = now()
          WHERE carrier_vehicle_id = $1 AND org_id = $2
          RETURNING ${VEHICLE_COLUMNS}`,
        [req.params.id, subjectId, ...v.value, v.keepExtra, ...v.tm, v.keepTm],
      );
      if (rows[0]) await logAccess(client, 'write', 'logistics.carrier_vehicle', req.params.id);
      return rows[0] || null;
    }));
    if (row && row.dup) return res.status(409).json({ error: 'plate_exists', ...row.dup });
    if (!row) return res.status(404).json({ error: 'vehicle_not_found' });
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /logistics/vehicles/:id/status — activate/deactivate a fleet
 * vehicle (soft delete — same active/inactive convention as logistics.
 * carrier.status and logistics.vehicle.status already used earlier in
 * this schema; no hard DELETE on any vehicle-like table in this project).
 * Body: { status: active|inactive }
 */
router.post('/vehicles/:id/status', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { status } = req.body || {};
  if (!['active', 'inactive'].includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: ['active', 'inactive'] });
  }

  try {
    const row = await withSessionContext('organization', subjectId, (client) => inTxn(client, async () => {
      const was = status === 'active' ? (await client.query('SELECT license_plate, plate_province, status FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2', [id, subjectId])).rows[0] : null;
      if (was && was.status !== 'active') { const dup = await plateTaken(client, subjectId, was.license_plate, was.plate_province, id); if (dup) return { dup }; }
      const { rows } = await client.query(
        `UPDATE logistics.carrier_vehicle SET status = $3, updated_at = now()
          WHERE carrier_vehicle_id = $1 AND org_id = $2
          RETURNING ${VEHICLE_COLUMNS}`,
        [id, subjectId, status],
      );
      return rows[0] || null;
    }));
    if (row && row.dup) return res.status(409).json({ error: 'plate_exists', ...row.dup });
    if (!row) return res.status(404).json({ error: 'vehicle_not_found' });
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

// =============================================================================
// ทะเบียนคนขับ — logistics.carrier_driver (grant_group_buy_shipment.sql) ใช้วางแผนเที่ยวรถประมูลรวมออเดอร์
//   GET  /logistics/drivers            ทุกสถานะ
//   POST /logistics/drivers            { full_name, phone, license_no, license_class?, license_expires_on }
//   PUT  /logistics/drivers/:id        (body เดียวกัน)
//   POST /logistics/drivers/:id/status { status: active|inactive }
// เลขใบขับขี่เห็นเฉพาะผู้ขนส่งเอง — ผู้ขาย/ผู้ซื้อเห็นชื่อ เบอร์โทร และประเภทใบขับขี่ในเที่ยวรถเท่านั้น
// =============================================================================
const DRIVER_COLUMNS = `driver_id, full_name, phone, license_no, license_class,
  to_char(license_expires_on, 'YYYY-MM-DD') AS license_expires_on, status, created_at, updated_at, review_status, review_note, reviewed_at`;
function readDriver(body) {
  const b = body || {};
  const fullName = String(b.full_name || '').trim();
  const phone = String(b.phone || '').replace(/[\s-]/g, '');
  const licenseNo = String(b.license_no || '').replace(/\s/g, '');
  const licenseClass = b.license_class ? String(b.license_class).trim() : null;
  const expires = String(b.license_expires_on || '');
  if (fullName.length < 2 || fullName.length > 120) return { error: 'invalid_full_name' };
  if (!/^\+?\d{9,12}$/.test(phone)) return { error: 'invalid_phone' };
  if (licenseNo.length < 4 || licenseNo.length > 30) return { error: 'invalid_license_no' };
  if (licenseClass && licenseClass.length > 20) return { error: 'invalid_license_class' };
  if (!DATE_RE.test(expires)) return { error: 'invalid_license_expires_on' };
  return { value: [fullName, phone, licenseNo, licenseClass, expires] };
}

router.get('/drivers', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => (await client.query(
      `SELECT ${DRIVER_COLUMNS} FROM logistics.carrier_driver WHERE org_id = $1 ORDER BY status, full_name`, [subjectId],
    )).rows);
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.post('/drivers', async (req, res, next) => {
  const { subjectId } = req.subject;
  const d = readDriver(req.body);
  if (d.error) return res.status(400).json(d);
  try {
    const row = await withSessionContext('organization', subjectId, async (client) => {
      const { rows } = await client.query(
        `INSERT INTO logistics.carrier_driver (org_id, full_name, phone, license_no, license_class, license_expires_on)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${DRIVER_COLUMNS}`, [subjectId, ...d.value],
      );
      await logAccess(client, 'write', 'logistics.carrier_driver', rows[0].driver_id);
      return rows[0];
    });
    return res.status(201).json(row);
  } catch (err) {
    return next(err);
  }
});

router.put('/drivers/:id', async (req, res, next) => {
  const { subjectId } = req.subject;
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'driver_not_found' });
  const d = readDriver(req.body);
  if (d.error) return res.status(400).json(d);
  try {
    const row = await withSessionContext('organization', subjectId, async (client) => {
      const { rows } = await client.query(
        `UPDATE logistics.carrier_driver
            SET full_name = $3, phone = $4, license_no = $5, license_class = $6, license_expires_on = $7, updated_at = now()
          WHERE driver_id = $1 AND org_id = $2 RETURNING ${DRIVER_COLUMNS}`, [req.params.id, subjectId, ...d.value],
      );
      if (rows[0]) await logAccess(client, 'write', 'logistics.carrier_driver', req.params.id);
      return rows[0] || null;
    });
    if (!row) return res.status(404).json({ error: 'driver_not_found' });
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

router.post('/drivers/:id/status', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status } = req.body || {};
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'driver_not_found' });
  if (!['active', 'inactive'].includes(status)) return res.status(400).json({ error: 'invalid_status', valid: ['active', 'inactive'] });
  try {
    const row = await withSessionContext('organization', subjectId, async (client) => (await client.query(
      `UPDATE logistics.carrier_driver SET status = $3, updated_at = now()
        WHERE driver_id = $1 AND org_id = $2 RETURNING ${DRIVER_COLUMNS}`, [req.params.id, subjectId, status],
    )).rows[0] || null);
    if (!row) return res.status(404).json({ error: 'driver_not_found' });
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

// =============================================================================
// Service area (พื้นที่ให้บริการ) — identical shape to GET/PUT /machinery/
// service-regions (see that route's own doc comment in src/routes/
// machinery.js): partner.vendor_profile.service_regions is a generic
// column every self-registered org already has (auth.js's POST /auth/
// org-register creates the row for every org_type, Logistics included),
// not machinery-specific — no schema change needed for this piece at all.
// =============================================================================

router.get('/service-area', async (req, res, next) => {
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
 * PUT /logistics/service-area
 * Body: { service_regions: string[] }
 * Replaces (not merges) wholesale, same as PUT /machinery/service-regions.
 */
router.put('/service-area', async (req, res, next) => {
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

// =============================================================================
// Empty-leg / backhaul board (รถเที่ยวเปล่า) — logistics.empty_leg. The
// BROWSE side (GET /logistics/empty-legs) is defined earlier in this file,
// above the requireLogisticsOrg gate, so any organization can see the open
// board; everything below (post/list-mine/change-status) requires a
// Verified Logistics org, same as everything else past that gate.
// =============================================================================

/**
 * POST /logistics/empty-legs — post spare capacity on a route/date.
 * Body: { origin, destination, available_date, carrier_vehicle_id?, capacity_ton?, note?, contact_phone? }
 */
router.post('/empty-legs', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    origin, destination, available_date: availableDate, carrier_vehicle_id: carrierVehicleId,
    capacity_ton: capacityTon, note, contact_phone: contactPhone,
  } = req.body || {};

  if (!origin || !destination || !availableDate) {
    return res.status(400).json({ error: 'missing_required_fields', required: ['origin', 'destination', 'available_date'] });
  }
  if (capacityTon !== undefined && capacityTon !== null
    && (!Number.isFinite(Number(capacityTon)) || Number(capacityTon) <= 0)) {
    return res.status(400).json({ error: 'invalid_capacity_ton' });
  }

  try {
    const result = await withSessionContext('organization', subjectId, async (client) => {
      if (carrierVehicleId) {
        const check = await client.query(
          'SELECT carrier_vehicle_id FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1 AND org_id = $2',
          [carrierVehicleId, subjectId],
        );
        if (check.rows.length === 0) return { vehicleNotOwned: true };
      }
      const { rows } = await client.query(
        `INSERT INTO logistics.empty_leg (org_id, carrier_vehicle_id, origin, destination, available_date, capacity_ton, note, contact_phone)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING empty_leg_id, origin, destination, available_date, capacity_ton, note, contact_phone, status, created_at`,
        [subjectId, carrierVehicleId || null, origin.trim(), destination.trim(), availableDate, capacityTon || null, note || null, contactPhone || null],
      );
      await logAccess(client, 'write', 'logistics.empty_leg', rows[0].empty_leg_id);
      return { emptyLeg: rows[0] };
    });
    if (result.vehicleNotOwned) return res.status(400).json({ error: 'vehicle_not_owned' });
    return res.status(201).json(result.emptyLeg);
  } catch (err) {
    return next(err);
  }
});

/** GET /logistics/empty-legs/mine — this org's own posted legs, every status. */
router.get('/empty-legs/mine', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('organization', subjectId, async (client) => {
      const result = await client.query(
        `SELECT empty_leg_id, carrier_vehicle_id, origin, destination, available_date, capacity_ton, note, contact_phone, status, created_at
           FROM logistics.empty_leg WHERE org_id = $1 ORDER BY created_at DESC`,
        [subjectId],
      );
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /logistics/empty-legs/:id/status — owner-only status change
 * (e.g. Open -> Booked once a shipper contacts this carrier directly, or
 * -> Cancelled/Expired). Body: { status }
 */
router.post('/empty-legs/:id/status', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { status } = req.body || {};
  if (!EMPTY_LEG_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: EMPTY_LEG_STATUSES });
  }

  try {
    const row = await withSessionContext('organization', subjectId, async (client) => {
      const { rows } = await client.query(
        `UPDATE logistics.empty_leg SET status = $3, updated_at = now()
          WHERE empty_leg_id = $1 AND org_id = $2
          RETURNING empty_leg_id, origin, destination, available_date, capacity_ton, note, contact_phone, status, created_at`,
        [id, subjectId, status],
      );
      return rows[0] || null;
    });
    if (!row) return res.status(404).json({ error: 'empty_leg_not_found' });
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

// GPS และอุณหภูมิระหว่างขนส่ง (grant_logistics_tracking.sql) — ใช้สิทธิ์ผ่าน requireLogisticsOrg ข้างบน
router.use(require('./logisticsTracking').tracking('carrier'));

module.exports = router;
