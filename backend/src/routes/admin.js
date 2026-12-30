const express = require('express');
const crypto = require('crypto');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const carbonAggregation = require('../lib/carbonAggregation');
const sentinelHub = require('../lib/sentinelHub');
const plotSatellite = require('../lib/plotSatellite');
const { readSpec, SPEC_COLUMNS } = require('../lib/collectiveMasterData');

const router = express.Router();

// Every route below requires a valid platform-ops JWT (see POST
// /auth/admin-login). requirePlatform runs after requireAuth so
// req.subject is guaranteed populated first.
router.use(requireAuth, requirePlatform);

const FARMER_STATUSES = ['pending_kyc', 'active', 'suspended', 'closed'];
const ORG_KYB_STATUSES = ['Pending', 'Verified', 'Rejected'];

// Added 2026-09-13 — 'FarmerAidFund' (กองทุนสงเคราะห์เกษตรกร) and
// 'AgriCommunityEnterprise' (วิสาหกิจชุมชนด้านการเกษตร) are "bundle" org_types:
// unlike every other self-registerable org_type (whose ONE primary role IS
// its whole business capability), these two cover lending + machinery
// service + selling inputs + buying produce from day one, per an explicit
// product decision that approving KYB should open every one of those 4
// roles in the same click rather than making the org request+wait for each
// separately via POST /organization/roles. See POST /organizations/:id/kyb-
// status below for where this is used, and
// grant_farmer_aid_fund_community_enterprise.sql for the widened
// org_type/role_type domain this depends on. (Group order — the 5th
// requested capability — is a frontend-only feature, see frontend/js/
// group-order-widget.js, with no backend role of its own.)
const ORG_TYPE_ROLE_BUNDLE = {
  FarmerAidFund: ['Lender', 'MachineryService', 'InputSupplier', 'Buyer'],
  AgriCommunityEnterprise: ['Lender', 'MachineryService', 'InputSupplier', 'Buyer'],
  // ผู้จำหน่ายอาหารสด (grant_provincial_agent_p7.sql) — ใช้พอร์ทัลผู้จำหน่ายปัจจัยการผลิต (grant_food_supplier_portal.sql)
  SeafoodSupplier: ['InputSupplier'], MeatSupplier: ['InputSupplier'], ProduceSupplier: ['InputSupplier'],
};

// P2 (RAP-T readiness roadmap) — "พันธมิตรเพื่อการผลิต" (Productive
// Alliance), see grant_productive_alliance.sql's own header comment for the
// full design rationale and the 3 decisions confirmed with the user
// (2026-10-18): Platform Ops records on behalf of the government party (no
// government-officer-facing dashboard yet), contributions are bookkeeping
// only (no real ledger money movement this round), and a link to an
// existing contract.contract is optional, never required.
const ALLIANCE_STATUSES = ['draft', 'active', 'completed', 'terminated'];
const ALLIANCE_PARTY_ROLES = ['government', 'buyer', 'farmer_institution'];
const ALLIANCE_CONTRIBUTION_TYPES = ['cash', 'in_kind', 'guarantee', 'technical_support', 'subsidy', 'other'];
const ALLIANCE_CONTRIBUTION_STATUSES = ['pledged', 'disbursed', 'cancelled'];
const ALLIANCE_COMMITMENT_STATUSES = ['pending', 'done', 'cancelled'];

// Same "23505" constant + constraint-name-to-error-code mapping idiom as
// src/routes/auth.js's REGISTER_CONSTRAINT_ERRORS / ORG_REGISTER_CONSTRAINT_
// ERRORS — this file never needed it before because nothing here INSERTed
// into identity.organization until POST /admin/cooperatives below.
const UNIQUE_VIOLATION = '23505';
const COOPERATIVE_CONSTRAINT_ERRORS = {
  uq_organization_tax_id: 'tax_id_already_registered',
  organization_auth_subject_id_key: 'subject_claim_collision',
};

/**
 * GET /admin/dashboard — a small at-a-glance summary: how many farmers are
 * waiting on KYC, how many organizations are waiting on KYB, and whether
 * the platform's own invariants (ledger balance, Go-Live checklist) are
 * currently healthy. The last part reuses ops.v_integrity_checksum and
 * monitoring.v_go_live_readiness — both already existed from Layer 9/10 and
 * agrolink_app already had SELECT on them, but nothing had ever exposed
 * them through the API before; every previous check of these views in this
 * whole project was a manual psql query.
 */
router.get('/dashboard', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const farmerCounts = await client.query(
        `SELECT status, COUNT(*)::int AS count FROM identity.farmer GROUP BY status`,
      );
      const orgCounts = await client.query(
        `SELECT kyb_status, COUNT(*)::int AS count FROM identity.organization GROUP BY kyb_status`,
      );
      const integrity = await client.query('SELECT * FROM ops.v_integrity_checksum');
      const readiness = await client.query('SELECT * FROM monitoring.v_go_live_readiness');
      const activeAlerts = await client.query('SELECT COUNT(*)::int AS count FROM monitoring.v_active_alerts');
      await logAccess(client, 'read', 'identity.farmer', null);

      const farmerStatusCounts = { pending_kyc: 0, active: 0, suspended: 0, closed: 0 };
      farmerCounts.rows.forEach((r) => { farmerStatusCounts[r.status] = r.count; });
      const orgKybCounts = { Pending: 0, Verified: 0, Rejected: 0 };
      orgCounts.rows.forEach((r) => { orgKybCounts[r.kyb_status] = r.count; });

      return {
        farmers_by_status: farmerStatusCounts,
        organizations_by_kyb_status: orgKybCounts,
        pending_kyc_count: farmerStatusCounts.pending_kyc,
        pending_kyb_count: orgKybCounts.Pending,
        system_health: {
          ledger_balanced: integrity.rows[0] ? Number(integrity.rows[0].ledger_variance) === 0 : null,
          integrity: integrity.rows[0] || null,
          go_live_ready: readiness.rows[0] ? readiness.rows[0].ready_for_go_live : null,
          go_live_readiness: readiness.rows[0] || null,
          active_alerts_count: activeAlerts.rows[0].count,
        },
      };
    });

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/system-health — the detailed version of the summary above,
 * including the actual list of currently-active alerts (not just a count).
 */
router.get('/system-health', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const integrity = await client.query('SELECT * FROM ops.v_integrity_checksum');
      const readiness = await client.query('SELECT * FROM monitoring.v_go_live_readiness');
      const alerts = await client.query(
        'SELECT alert_id, severity, message, fired_at, metric_name, observed_value, source FROM monitoring.v_active_alerts ORDER BY fired_at DESC',
      );
      return {
        integrity: integrity.rows[0] || null,
        go_live_readiness: readiness.rows[0] || null,
        active_alerts: alerts.rows,
      };
    });

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/farmers?status=pending_kyc&province_code=&district_code= —
 * list farmers, optionally filtered by status and/or by where the farmer
 * is based. identity.farmer has no RLS (platform sees everyone
 * regardless), so this is a plain query — no ownership scoping needed,
 * unlike every other portal's own-data-only endpoints.
 *
 * province_code/district_code added 2026-09-27 after the admin asked
 * whether the approved-farmer list already had any way to browse by
 * จังหวัด/อำเภอ — it didn't (region_code/district_code were stored on
 * every farmer row but never selected, filtered, or sorted on by this
 * endpoint). Named `province_code`/`district_code` in the query string to
 * match the convention every other province/district-filterable endpoint
 * already uses (see farmer.js's GET /input-suppliers, GET /products,
 * farmermachinery.js's GET /machinery-providers), even though the columns
 * underneath are literally named region_code/district_code — plain text
 * equality, no lookup table, same as those columns already are (see
 * grant_farmer_district.sql). Values come from frontend/js/provinces.js
 * (TH_PROVINCES) and frontend/js/districts.js (TH_DISTRICTS) client-side,
 * validated only there — consistent with how region_code/district_code
 * are treated everywhere else in this codebase.
 *
 * Default ORDER BY also changed from created_at DESC alone to
 * region_code/district_code first (NULLS LAST), created_at DESC as the
 * tiebreaker — so simply opening this list with no filter now reads as
 * "grouped by province, then district" instead of one long
 * newest-first feed, which is the other half of what was asked for.
 */
router.get('/farmers', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status, province_code: provinceCode, district_code: districtCode } = req.query;

  if (status && !FARMER_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: FARMER_STATUSES });
  }

  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const params = [];
      const conditions = [];
      if (status) {
        params.push(status);
        conditions.push(`status = $${params.length}`);
      }
      if (provinceCode) {
        params.push(provinceCode);
        conditions.push(`region_code = $${params.length}`);
      }
      if (districtCode) {
        params.push(districtCode);
        conditions.push(`district_code = $${params.length}`);
      }
      const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const result = await client.query(
        `SELECT farmer_id, full_name, phone, region_code, district_code, status, trust_score, created_at, updated_at
           FROM identity.farmer
           ${whereClause}
          ORDER BY region_code NULLS LAST, district_code NULLS LAST, created_at DESC`,
        params,
      );
      await logAccess(client, 'read', 'identity.farmer', null);
      return result.rows;
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/farmers/:id/status
 * Body: { status, reason? }
 *
 * This is the KYC decision point: 'pending_kyc' -> 'active' is a KYC
 * approval, 'pending_kyc' -> 'closed' is a rejection (identity.farmer's
 * own status_check constraint has no distinct "kyc_rejected" value, so
 * 'closed' is the correct terminal state for a rejected application).
 * The same endpoint also covers ordinary account moderation
 * (suspend/reactivate/close an already-active farmer) since the
 * constraint allows any of the four values and there's no reason to
 * special-case KYC vs later moderation at the API layer.
 *
 * Sends the farmer a real notification via notification.notify() with the
 * reason (if given) — this is the ONLY way a farmer finds out about the
 * decision, since there's no separate "KYC result" email/SMS system in
 * this sandbox. It shows up through their existing
 * GET /farmer/notifications, unread, same as any other notification.
 */
router.post('/farmers/:id/status', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { status, reason } = req.body || {};

  if (!status || !FARMER_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: FARMER_STATUSES });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const { rows } = await client.query(
        'UPDATE identity.farmer SET status = $1, updated_at = now() WHERE farmer_id = $2 RETURNING farmer_id, full_name, status',
        [status, id],
      );
      if (rows.length === 0) {
        return { notFound: true };
      }
      await logAccess(client, 'write', 'identity.farmer', id);

      const statusLabel = {
        active: 'อนุมัติแล้ว บัญชีของท่านใช้งานได้เต็มรูปแบบ',
        suspended: 'ถูกระงับการใช้งานชั่วคราว',
        closed: 'ถูกปฏิเสธ/ปิดบัญชี',
        pending_kyc: 'อยู่ระหว่างการตรวจสอบเอกสารอีกครั้ง',
      }[status];
      const message = `สถานะบัญชีของท่านเปลี่ยนเป็น: ${statusLabel}` + (reason ? ` — เหตุผล: ${reason}` : '');
      await client.query(
        `SELECT notification.notify($1, $2, 'farmer', $3, $4)`,
        ['farmer_kyc_decision', status === 'active' ? 'info' : 'warning', id, message],
      );

      return { farmer: rows[0] };
    });

    if (result.notFound) {
      return res.status(404).json({ error: 'farmer_not_found' });
    }
    return res.json(result.farmer);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/organizations?kyb_status=Pending&province_code=&district_code=
 * — list organizations, optionally filtered by kyb_status and/or by where
 * the organization is based. Same "platform sees everyone" shape as
 * GET /admin/farmers, and the province_code/district_code support here
 * mirrors that same endpoint's own (added 2026-09-27, same request —
 * "หน้าแสดงองค์กรให้แสดงแยกจังหวัด อำเภอด้วย") for the same reason:
 * identity.organization.region_code/district_code have existed since
 * grant_org_district.sql, but were never selected, filtered, or sorted on
 * here. Not every org has a value on file — only the org_types in
 * ORG_TYPES_REQUIRING_LOCATION (auth.js) collect it at self-registration,
 * and organizations seeded directly (or admin-created, e.g. Cooperative)
 * predate that requirement entirely — those simply show "-" like any
 * other farmer or org missing the value.
 */
router.get('/organizations', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    kyb_status: kybStatus, province_code: provinceCode, district_code: districtCode,
    org_type: orgType,
  } = req.query;

  if (kybStatus && !ORG_KYB_STATUSES.includes(kybStatus)) {
    return res.status(400).json({ error: 'invalid_kyb_status', valid: ORG_KYB_STATUSES });
  }

  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const params = [];
      const conditions = [];
      if (kybStatus) {
        params.push(kybStatus);
        conditions.push(`o.kyb_status = $${params.length}`);
      }
      if (provinceCode) {
        params.push(provinceCode);
        conditions.push(`o.region_code = $${params.length}`);
      }
      if (districtCode) {
        params.push(districtCode);
        conditions.push(`o.district_code = $${params.length}`);
      }
      // เพิ่มเพื่อ P2 พันธมิตรเพื่อการผลิต — หน้าแอดมินต้องกรองรายชื่อ
      // องค์กรเฉพาะ org_type = 'Buyer' เวลาเลือกฝ่ายผู้รับซื้อให้ข้อตกลง
      // (ไม่บังคับระดับฐานข้อมูล แค่กรองฝั่ง query string นี้)
      if (orgType) {
        params.push(orgType);
        conditions.push(`o.org_type = $${params.length}`);
      }
      const filter = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const result = await client.query(
        `SELECT o.org_id, o.org_name, o.org_type, o.kyb_status, o.verified_badge, o.created_at,
                o.region_code, o.district_code,
                vp.commercial_status, vp.activated_at
           FROM identity.organization o
           LEFT JOIN partner.vendor_profile vp ON vp.org_id = o.org_id
           ${filter}
          ORDER BY o.region_code NULLS LAST, o.district_code NULLS LAST, o.created_at DESC`,
        params,
      );
      await logAccess(client, 'read', 'identity.organization', null);
      // สหกรณ์ที่สมัครเอง: เลขทะเบียน/จังหวัดที่แจ้ง + ผลจับคู่กับทะเบียนสหกรณ์ล่วงหน้า (registry.coop_directory) ให้ทีมงานตรวจก่อนอนุมัติ KYB
      const coopIds = result.rows.filter((r) => r.org_type === 'Cooperative').map((r) => r.org_id);
      if (coopIds.length) {
        const hasDir = (await client.query("SELECT to_regclass('registry.coop_directory') IS NOT NULL AS ok")).rows[0].ok;
        const info = (await client.query(
          `SELECT cp.org_id, cp.cooperative_registration_no, cp.member_count_reported, pv.province_name_th,
                  ${hasDir ? `(SELECT json_build_object('coop_name', d.coop_name, 'status', d.status, 'linked_org_id', d.org_id, 'coop_type', d.coop_type)
                     FROM registry.coop_directory d
                    WHERE lower(regexp_replace(coalesce(d.registration_no, ''), '[\\s.]', '', 'g'))
                        = lower(regexp_replace(coalesce(cp.cooperative_registration_no, ''), '[\\s.]', '', 'g'))
                      AND coalesce(cp.cooperative_registration_no, '') <> '' LIMIT 1)` : 'NULL'} AS directory_match
             FROM registry.cooperative_profile cp LEFT JOIN registry.province pv ON pv.province_code = cp.province_code
            WHERE cp.org_id = ANY($1::uuid[])`, [coopIds],
        )).rows;
        const byId = new Map(info.map((x) => [x.org_id, x]));
        result.rows.forEach((r) => { if (byId.has(r.org_id)) r.coop = byId.get(r.org_id); });
      }
      return result.rows;
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/organizations/:id/kyb-status
 * Body: { kyb_status, reason? }
 *
 * The KYB decision point: 'Pending' -> 'Verified' is approval,
 * 'Pending' -> 'Rejected' is rejection. When approving to 'Verified' AND
 * the organization already has a partner.vendor_profile row, this also
 * calls partner.activate_vendor() — that function itself requires
 * kyb_status = 'Verified' before it will do anything, so the ordering
 * here (UPDATE kyb_status first, then attempt activation) matches what it
 * expects. activate_vendor() being idempotent (checks for an existing
 * ledger.account before creating one) means calling it again on an
 * already-active org is harmless, so this always attempts it rather than
 * tracking whether it "already ran" separately.
 *
 * Since multi-role support (grant_organization_roles.sql), this endpoint
 * ALSO keeps the organization's PRIMARY role row in
 * identity.organization_role (role_type = org_type) in sync with
 * kyb_status — same status, same decision. This is deliberately the ONLY
 * place that happens automatically: a brand-new org's first (and only, so
 * far) role is approved together with its entity-level KYB in this one
 * action, so nothing about the existing KYB approval flow/UI needed to
 * change. Any role requested LATER via POST /organization/roles is a
 * genuinely separate decision, made through the new
 * POST /organizations/:id/roles/:role_type/status endpoint below — not
 * this one.
 */
router.post('/organizations/:id/kyb-status', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { kyb_status: kybStatus, reason } = req.body || {};

  if (!kybStatus || !ORG_KYB_STATUSES.includes(kybStatus)) {
    return res.status(400).json({ error: 'invalid_kyb_status', valid: ORG_KYB_STATUSES });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const { rows } = await client.query(
        'UPDATE identity.organization SET kyb_status = $1, updated_at = now() WHERE org_id = $2 RETURNING org_id, org_name, org_type, kyb_status',
        [kybStatus, id],
      );
      if (rows.length === 0) {
        return { notFound: true };
      }
      await logAccess(client, 'write', 'identity.organization', id);

      // Keep the primary-role row in lockstep — see the doc comment above.
      // ON CONFLICT DO UPDATE rather than a plain UPDATE because a handful
      // of pre-multi-role seeded orgs might not have had a row inserted for
      // them yet in some future re-seed scenario; this makes the sync
      // self-healing either way.
      await client.query(
        `INSERT INTO identity.organization_role (org_id, role_type, status, decided_at, decided_reason)
         VALUES ($1, $2, $3, now(), $4)
         ON CONFLICT (org_id, role_type) DO UPDATE
           SET status = EXCLUDED.status, decided_at = now(), decided_reason = EXCLUDED.decided_reason`,
        [id, rows[0].org_type, kybStatus, reason || null],
      );

      // FarmerAidFund/AgriCommunityEnterprise ("กองทุนสงเคราะห์เกษตรกร" /
      // "วิสาหกิจชุมชนด้านการเกษตร") are "bundle" org_types — see grant_
      // farmer_aid_fund_community_enterprise.sql's own comment, which
      // already scoped this exact backend change ("bundle-grants Lender +
      // MachineryService + InputSupplier + Buyer as Verified roles the
      // SAME moment KYB is approved") but it was never actually written
      // until now — frontend/communityenterprise's and frontend/
      // farmeraidfund's own dashboard copy already promises this
      // ("ทั้ง 4 บทบาททางธุรกิจด้านล่างจะเปิดใช้งานให้ทันทีในคลิกเดียว"),
      // so without this, those two portals' org would sit with all 4
      // role cards stuck at "รอการตรวจสอบ" forever, no matter how many
      // times Platform Ops approved the entity KYB. Kept in the SAME full
      // lockstep as the primary-role row just above (mirrors every
      // kyb_status value, not just 'Verified') so a later reversal (e.g.
      // Verified -> Rejected) revokes all 4 bundled roles together too,
      // rather than leaving a rejected org with live role access.
      const BUNDLE_ROLE_TYPES_BY_ORG_TYPE = ORG_TYPE_ROLE_BUNDLE;
      const bundleRoleTypes = BUNDLE_ROLE_TYPES_BY_ORG_TYPE[rows[0].org_type];
      if (bundleRoleTypes) {
        for (const roleType of bundleRoleTypes) {
          await client.query(
            `INSERT INTO identity.organization_role (org_id, role_type, status, decided_at, decided_reason)
             VALUES ($1, $2, $3, now(), $4)
             ON CONFLICT (org_id, role_type) DO UPDATE
               SET status = EXCLUDED.status, decided_at = now(), decided_reason = EXCLUDED.decided_reason`,
            [id, roleType, kybStatus, reason || null],
          );
        }
      }

      // Bundle org_types (see ORG_TYPE_ROLE_BUNDLE above) also sync a row
      // for each of their bundled business roles here, same upsert as the
      // primary-role row just above — so approving/rejecting KYB moves all
      // 4 roles together instead of leaving them stuck row-less/Pending.
      const bundledRoleTypes = ORG_TYPE_ROLE_BUNDLE[rows[0].org_type] || [];
      for (const bundledRoleType of bundledRoleTypes) {
        await client.query(
          `INSERT INTO identity.organization_role (org_id, role_type, status, decided_at, decided_reason)
           VALUES ($1, $2, $3, now(), $4)
           ON CONFLICT (org_id, role_type) DO UPDATE
             SET status = EXCLUDED.status, decided_at = now(), decided_reason = EXCLUDED.decided_reason`,
          [id, bundledRoleType, kybStatus, reason || null],
        );
      }

      let activated = false;
      if (kybStatus === 'Verified') {
        const hasVendorProfile = await client.query('SELECT 1 FROM partner.vendor_profile WHERE org_id = $1', [id]);
        if (hasVendorProfile.rows.length > 0) {
          try {
            await client.query('SELECT partner.activate_vendor($1)', [id]);
            // Bundle org_types: partner.activate_vendor() above only ever
            // activates role_type = org_type itself, which for these two
            // types isn't one of the 4 real business roles — activate each
            // bundled role individually too.
            for (const bundledRoleType of bundledRoleTypes) {
              await client.query('SELECT partner.activate_vendor_role($1, $2)', [id, bundledRoleType]);
            }
            activated = true;
          } catch (activateErr) {
            // Don't fail the whole KYB approval over activation — the org
            // is still legitimately Verified even if commercial activation
            // needs a manual follow-up (e.g. vendor_profile incomplete).
            console.error('[admin] partner.activate_vendor failed after KYB approval:', activateErr.message);
          }
        }
      }

      const statusLabel = { Verified: 'ผ่านการตรวจสอบแล้ว', Rejected: 'ถูกปฏิเสธ', Pending: 'อยู่ระหว่างการตรวจสอบ' }[kybStatus];
      const message = `สถานะการตรวจสอบธุรกิจ (KYB) ขององค์กรท่านเปลี่ยนเป็น: ${statusLabel}` + (reason ? ` — เหตุผล: ${reason}` : '');
      await client.query(
        `SELECT notification.notify($1, $2, 'organization', $3, $4)`,
        ['organization_kyb_decision', kybStatus === 'Verified' ? 'info' : 'warning', id, message],
      );

      return { organization: rows[0], vendor_activated: activated };
    });

    if (result.notFound) {
      return res.status(404).json({ error: 'organization_not_found' });
    }
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/role-requests?status=Pending
 *
 * Every row in identity.organization_role, joined with the organization's
 * name/primary org_type/entity kyb_status for display, optionally filtered
 * by the ROLE's own status (defaults to no filter — same "platform sees
 * everyone" shape as every other admin list route). This is the queue for
 * secondary-role requests submitted through POST /organization/roles — but
 * also shows every org's primary role, since both live in the same table
 * (see grant_organization_roles.sql). The frontend distinguishes "this is
 * the org's original/primary role, already handled by the KYB queue" from
 * "this is a genuinely separate request" by comparing role_type to
 * org_type client-side, rather than needing a second column here.
 */
router.get('/role-requests', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status } = req.query;

  if (status && !ORG_KYB_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: ORG_KYB_STATUSES });
  }

  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const params = [];
      let filter = '';
      if (status) {
        params.push(status);
        filter = 'WHERE r.status = $1';
      }
      const result = await client.query(
        `SELECT r.org_id, r.role_type, r.status, r.requested_at, r.decided_at, r.decided_reason,
                o.org_name, o.org_type AS primary_org_type, o.kyb_status AS entity_kyb_status
           FROM identity.organization_role r
           JOIN identity.organization o ON o.org_id = r.org_id
           ${filter}
          ORDER BY r.requested_at DESC`,
        params,
      );
      await logAccess(client, 'read', 'identity.organization_role', null);
      return result.rows;
    });

    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/organizations/:id/roles/:role_type/status
 * Body: { status, reason? }
 *
 * The decision point for a SECONDARY role request (see
 * POST /organization/roles) — a separate approval from the org's primary
 * KYB, per the explicit product decision that every new role, not just the
 * organization's first, needs its own Platform Ops sign-off. Requires the
 * organization's entity-level kyb_status to already be 'Verified' (an org
 * that hasn't cleared base KYB can't have a secondary role request to
 * begin with — POST /organization/roles itself gates on that), and
 * requires an existing row for (org_id, role_type) — 404s if the org never
 * requested this role, rather than silently creating one via this
 * endpoint (that would let Platform Ops grant a role nobody asked for).
 */
router.post('/organizations/:id/roles/:role_type/status', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id, role_type: roleType } = req.params;
  const { status, reason } = req.body || {};

  if (!status || !ORG_KYB_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: ORG_KYB_STATUSES });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const org = await client.query(
        'SELECT org_id, org_name, kyb_status FROM identity.organization WHERE org_id = $1',
        [id],
      );
      if (org.rows.length === 0) {
        return { notFound: true };
      }
      if (org.rows[0].kyb_status !== 'Verified') {
        return { entityNotVerified: true };
      }

      const { rows } = await client.query(
        `UPDATE identity.organization_role
            SET status = $1, decided_at = now(), decided_reason = $2
          WHERE org_id = $3 AND role_type = $4
          RETURNING org_id, role_type, status`,
        [status, reason || null, id, roleType],
      );
      if (rows.length === 0) {
        return { roleNotFound: true };
      }
      await logAccess(client, 'write', 'identity.organization_role', id);

      let activated = false;
      if (status === 'Verified') {
        const hasVendorProfile = await client.query('SELECT 1 FROM partner.vendor_profile WHERE org_id = $1', [id]);
        if (hasVendorProfile.rows.length > 0) {
          try {
            await client.query('SELECT partner.activate_vendor_role($1, $2)', [id, roleType]);
            activated = true;
          } catch (activateErr) {
            console.error('[admin] partner.activate_vendor_role failed after role approval:', activateErr.message);
          }
        }
      }

      const statusLabel = { Verified: 'ผ่านการตรวจสอบแล้ว', Rejected: 'ถูกปฏิเสธ', Pending: 'อยู่ระหว่างการตรวจสอบ' }[status];
      const message = `คำขอเพิ่มบทบาทธุรกิจ "${roleType}" ของท่านเปลี่ยนสถานะเป็น: ${statusLabel}` + (reason ? ` — เหตุผล: ${reason}` : '');
      await client.query(
        `SELECT notification.notify($1, $2, 'organization', $3, $4)`,
        ['organization_role_decision', status === 'Verified' ? 'info' : 'warning', id, message],
      );

      return { role: rows[0], vendor_activated: activated };
    });

    if (result.notFound) {
      return res.status(404).json({ error: 'organization_not_found' });
    }
    if (result.entityNotVerified) {
      return res.status(409).json({ error: 'entity_kyb_not_verified' });
    }
    if (result.roleNotFound) {
      return res.status(404).json({ error: 'role_request_not_found' });
    }
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------------
// คาร์บอนเครดิต AWD (Low-Carbon Rice / Alternate Wetting and Drying) —
// Platform Ops review queue for carbon.awd_cycle_assessment, reusing the
// same team/role that already reviews KYC/KYB (see AskUserQuestion answer
// captured in this migration's commit — no dedicated verifier org role was
// built). See grant_carbon_awd.sql for the full schema + methodology
// caveats and src/routes/carbon.js for the farmer-facing side.
// ---------------------------------------------------------------------
const AWD_ASSESSMENT_STATUSES = ['draft', 'pending_review', 'verified', 'rejected'];

/**
 * GET /admin/carbon/assessments?status=pending_review — the review queue.
 * Defaults to no filter (every assessment) if status is omitted; the admin
 * frontend always passes status=pending_review for its queue section.
 */
router.get('/carbon/assessments', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status } = req.query;

  if (status && !AWD_ASSESSMENT_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: AWD_ASSESSMENT_STATUSES });
  }

  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const params = [];
      let filter = '';
      if (status) {
        params.push(status);
        filter = 'WHERE a.status = $1';
      }
      const result = await client.query(
        `SELECT a.assessment_id, a.cycle_id, a.unit_id, a.farmer_id, a.area_rai,
                a.methodology_ref, a.emission_factor_tco2e_per_rai, a.min_dry_events_required,
                a.qualifying_dry_events, a.total_dry_days, a.is_eligible, a.estimated_credit_tco2e,
                a.status, a.submitted_at, a.verified_by, a.verified_at, a.review_note,
                a.last_calculated_at,
                f.full_name AS farmer_name, cc.commodity_code, r.name_th AS commodity_name_th
           FROM carbon.awd_cycle_assessment a
           JOIN identity.farmer f ON f.farmer_id = a.farmer_id
           JOIN production.crop_cycle cc ON cc.cycle_id = a.cycle_id
           JOIN registry.commodity_ref r ON r.commodity_code = cc.commodity_code
           ${filter}
          ORDER BY a.submitted_at DESC NULLS LAST, a.updated_at DESC`,
        params,
      );
      await logAccess(client, 'read', 'carbon.awd_cycle_assessment', null);
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/carbon/assessments/:id — full detail for one assessment,
 * including its water-log history and any satellite observations for the
 * same plot, so Platform Ops can cross-check the farmer's self-reported
 * log against the (optional, manually-ingested for now) satellite evidence
 * before deciding.
 */
router.get('/carbon/assessments/:id', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const assessmentRes = await client.query(
        `SELECT a.*, f.full_name AS farmer_name, f.phone AS farmer_phone,
                cc.commodity_code, cc.planned_start_date, cc.planned_harvest_date,
                cc.actual_harvest_date, cc.status AS cycle_status
           FROM carbon.awd_cycle_assessment a
           JOIN identity.farmer f ON f.farmer_id = a.farmer_id
           JOIN production.crop_cycle cc ON cc.cycle_id = a.cycle_id
          WHERE a.assessment_id = $1`,
        [id],
      );
      if (assessmentRes.rows.length === 0) return { notFound: true };
      const assessment = assessmentRes.rows[0];

      const logsRes = await client.query(
        `SELECT log_id, water_status, water_level_cm, photo_url, note, recorded_at
           FROM carbon.awd_water_log
          WHERE cycle_id = $1
          ORDER BY recorded_at ASC`,
        [assessment.cycle_id],
      );

      const satelliteRes = await client.query(
        `SELECT obs_id, observation_date, source_provider, inferred_water_status, image_ref, note
           FROM carbon.satellite_observation
          WHERE unit_id = $1
            AND observation_date BETWEEN $2 AND COALESCE($3, CURRENT_DATE)
          ORDER BY observation_date ASC`,
        [assessment.unit_id, assessment.planned_start_date, assessment.actual_harvest_date],
      );

      await logAccess(client, 'read', 'carbon.awd_cycle_assessment', id);
      return { assessment, water_log: logsRes.rows, satellite_observations: satelliteRes.rows };
    });

    if (result.notFound) {
      return res.status(404).json({ error: 'assessment_not_found' });
    }
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/carbon/assessments/:id/verify
 * Body: { review_note? }
 *
 * Only valid from 'pending_review' (an assessment must be submitted by the
 * farmer first — Platform Ops does not reach into a draft and certify it
 * unasked). verified_by is a fixed free-text label, not an FK, matching
 * production.stage_calendar.verified_by's convention — this project has no
 * per-admin identity table (see middleware/auth.js requireAuth's note on
 * subjectType='platform' having no real subjectId).
 */
router.post('/carbon/assessments/:id/verify', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { review_note: reviewNote } = req.body || {};

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const current = await client.query(
        'SELECT assessment_id, farmer_id, status FROM carbon.awd_cycle_assessment WHERE assessment_id = $1',
        [id],
      );
      if (current.rows.length === 0) return { notFound: true };
      if (current.rows[0].status !== 'pending_review') {
        return { notPendingReview: true, status: current.rows[0].status };
      }

      const updateRes = await client.query(
        `UPDATE carbon.awd_cycle_assessment
            SET status = 'verified', verified_by = 'platform_ops', verified_at = now(),
                review_note = $2, updated_at = now()
          WHERE assessment_id = $1
        RETURNING *`,
        [id, reviewNote || null],
      );
      await logAccess(client, 'write', 'carbon.awd_cycle_assessment', id);

      const a = updateRes.rows[0];
      const message = a.is_eligible
        ? `รอบปลูกของท่านผ่านการตรวจสอบแล้ว ประเมินได้รับคาร์บอนเครดิตประมาณ ${Number(a.estimated_credit_tco2e).toLocaleString('th-TH')} tCO2e (เป็นการประเมินเบื้องต้น ไม่ใช่การขึ้นทะเบียนเครดิตจริง)`
        : 'รอบปลูกของท่านผ่านการตรวจสอบแล้ว แต่ยังไม่เข้าเกณฑ์จำนวนรอบแห้งขั้นต่ำสำหรับคาร์บอนเครดิต';
      await client.query(
        `SELECT notification.notify($1, $2, 'farmer', $3, $4)`,
        ['awd_assessment_verified', 'info', a.farmer_id, message],
      );

      return { assessment: a };
    });

    if (result.notFound) {
      return res.status(404).json({ error: 'assessment_not_found' });
    }
    if (result.notPendingReview) {
      return res.status(409).json({ error: 'not_pending_review', status: result.status });
    }
    return res.json(result.assessment);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/carbon/assessments/:id/reject
 * Body: { review_note } (required — the farmer needs to know what to fix)
 *
 * Sets status back to 'rejected', which — per UNLOCKED_STATUSES in
 * src/routes/carbon.js — re-opens the assessment so the farmer can log
 * more water-level readings and resubmit, rather than a dead end.
 */
router.post('/carbon/assessments/:id/reject', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { review_note: reviewNote } = req.body || {};

  if (!reviewNote || !reviewNote.trim()) {
    return res.status(400).json({ error: 'review_note_required' });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const current = await client.query(
        'SELECT assessment_id, farmer_id, status FROM carbon.awd_cycle_assessment WHERE assessment_id = $1',
        [id],
      );
      if (current.rows.length === 0) return { notFound: true };
      if (current.rows[0].status !== 'pending_review') {
        return { notPendingReview: true, status: current.rows[0].status };
      }

      const updateRes = await client.query(
        `UPDATE carbon.awd_cycle_assessment
            SET status = 'rejected', verified_by = 'platform_ops', verified_at = now(),
                review_note = $2, updated_at = now()
          WHERE assessment_id = $1
        RETURNING *`,
        [id, reviewNote.trim()],
      );
      await logAccess(client, 'write', 'carbon.awd_cycle_assessment', id);

      await client.query(
        `SELECT notification.notify($1, $2, 'farmer', $3, $4)`,
        ['awd_assessment_rejected', 'warning', current.rows[0].farmer_id, `ข้อมูล AWD ของรอบปลูกถูกตีกลับ — เหตุผล: ${reviewNote.trim()} ท่านสามารถบันทึกข้อมูลเพิ่มเติมและส่งตรวจใหม่ได้`],
      );

      return { assessment: updateRes.rows[0] };
    });

    if (result.notFound) {
      return res.status(404).json({ error: 'assessment_not_found' });
    }
    if (result.notPendingReview) {
      return res.status(409).json({ error: 'not_pending_review', status: result.status });
    }
    return res.json(result.assessment);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/carbon/config — every carbon.awd_config version, newest
 * first, so Platform Ops can see the current active thresholds plus the
 * history of past values (each carbon.awd_cycle_assessment row keeps
 * referencing whichever version was active when it was computed — see
 * grant_carbon_awd.sql).
 */
router.get('/carbon/config', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const result = await client.query(
        'SELECT * FROM carbon.awd_config ORDER BY effective_from DESC, created_at DESC',
      );
      await logAccess(client, 'read', 'carbon.awd_config', null);
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/carbon/config
 * Body: { emission_factor_tco2e_per_rai, min_dry_events_required,
 *         min_dry_period_days, min_water_level_drop_cm, methodology_ref?, note? }
 *
 * Adds a NEW active config version rather than editing the current one in
 * place (see grant_carbon_awd.sql's snapshot-pattern comment) — deactivates
 * whichever version is currently active, then inserts the new one as
 * active. Existing assessments are untouched; only assessments computed
 * AFTER this call will use the new values.
 */
router.post('/carbon/config', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    emission_factor_tco2e_per_rai: emissionFactor,
    min_dry_events_required: minDryEvents,
    min_dry_period_days: minDryPeriodDays,
    min_water_level_drop_cm: minWaterLevelDropCm,
    methodology_ref: methodologyRef,
    note,
  } = req.body || {};

  if ([emissionFactor, minDryEvents, minDryPeriodDays, minWaterLevelDropCm].some(
    (v) => v === undefined || v === null || Number.isNaN(Number(v)),
  )) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['emission_factor_tco2e_per_rai', 'min_dry_events_required', 'min_dry_period_days', 'min_water_level_drop_cm'],
    });
  }
  if (Number(emissionFactor) < 0 || Number(minDryEvents) <= 0 || Number(minDryPeriodDays) <= 0 || Number(minWaterLevelDropCm) < 0) {
    return res.status(400).json({ error: 'invalid_field_values' });
  }

  try {
    const config = await withSessionContext('platform', subjectId, async (client) => {
      await client.query('UPDATE carbon.awd_config SET is_active = false WHERE is_active = true');
      const insertRes = await client.query(
        `INSERT INTO carbon.awd_config
           (methodology_ref, emission_factor_tco2e_per_rai, min_dry_events_required,
            min_dry_period_days, min_water_level_drop_cm, note, is_active, effective_from)
         VALUES ($1, $2, $3, $4, $5, $6, true, CURRENT_DATE)
         RETURNING *`,
        [
          methodologyRef || 'T-VER_AWD_RICE_v1_estimate', emissionFactor, minDryEvents,
          minDryPeriodDays, minWaterLevelDropCm, note || null,
        ],
      );
      await logAccess(client, 'write', 'carbon.awd_config', insertRes.rows[0].config_id);
      return insertRes.rows[0];
    });
    return res.status(201).json(config);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/carbon/satellite-observations?unit_id=
 */
router.get('/carbon/satellite-observations', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { unit_id: unitId } = req.query;

  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const params = [];
      let filter = '';
      if (unitId) {
        params.push(unitId);
        filter = 'WHERE unit_id = $1';
      }
      const result = await client.query(
        `SELECT obs_id, unit_id, cycle_id, observation_date, source_provider,
                inferred_water_status, image_ref, note, ingested_at
           FROM carbon.satellite_observation
           ${filter}
          ORDER BY observation_date DESC`,
        params,
      );
      await logAccess(client, 'read', 'carbon.satellite_observation', null);
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/carbon/satellite-observations
 * Body: { unit_id, observation_date, source_provider?, inferred_water_status, image_ref?, note?, cycle_id? }
 *
 * Manual ingestion point standing in for a real satellite-data-provider
 * integration (Sentinel Hub / Google Earth Engine / GISTDA — none
 * connected in this environment yet, see grant_carbon_awd.sql). Upserts on
 * (unit_id, observation_date, source_provider) so re-ingesting the same
 * plot/date/provider corrects rather than duplicates.
 */
router.post('/carbon/satellite-observations', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    unit_id: unitId,
    observation_date: observationDate,
    source_provider: sourceProvider,
    inferred_water_status: inferredWaterStatus,
    image_ref: imageRef,
    note,
    cycle_id: cycleId,
  } = req.body || {};

  if (!unitId || !observationDate || !inferredWaterStatus) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['unit_id', 'observation_date', 'inferred_water_status'],
    });
  }
  if (!['flooded', 'dry', 'uncertain'].includes(inferredWaterStatus)) {
    return res.status(400).json({ error: 'invalid_inferred_water_status', valid: ['flooded', 'dry', 'uncertain'] });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const unit = await client.query('SELECT unit_id FROM registry.production_unit WHERE unit_id = $1', [unitId]);
      if (unit.rows.length === 0) return { unitNotFound: true };

      const obsRes = await client.query(
        `INSERT INTO carbon.satellite_observation
           (unit_id, cycle_id, observation_date, source_provider, inferred_water_status, image_ref, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (unit_id, observation_date, source_provider) DO UPDATE SET
           inferred_water_status = EXCLUDED.inferred_water_status,
           image_ref = EXCLUDED.image_ref,
           note = EXCLUDED.note,
           cycle_id = EXCLUDED.cycle_id,
           ingested_at = now()
         RETURNING *`,
        [unitId, cycleId || null, observationDate, sourceProvider || 'manual', inferredWaterStatus, imageRef || null, note || null],
      );
      await logAccess(client, 'write', 'carbon.satellite_observation', obsRes.rows[0].obs_id);
      return { observation: obsRes.rows[0] };
    });

    if (result.unitNotFound) {
      return res.status(404).json({ error: 'production_unit_not_found' });
    }
    return res.status(201).json(result.observation);
  } catch (err) {
    return next(err);
  }
});

// ===========================================================================
// Carbon Module — Phase 3 Marketplace + Automatic Revenue Sharing (see
// backend/db/grant_carbon_module_marketplace.sql). Platform Ops is the ONLY
// side that can match a buyer's order to a seller's listing — sellers
// (coopcarbon.js / communityenterprisecarbon.js / villagefundcarbon.js) and
// the buyer (buyercarbon.js) only create/list/cancel their own rows; the
// actual pairing + revenue-split computation lives in the shared
// carbonAggregation.matchOrderToListing(), used here under a 'platform'
// session (not scoped to any one orgId, since Platform Ops sees across all
// orgs — same withSessionContext('platform', ...) pattern as every other
// route in this file).
// ===========================================================================

// GET /admin/carbon/marketplace/listings — all currently open listings.
router.get('/carbon/marketplace/listings', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('platform', subjectId, (client) => carbonAggregation.listOpenListings(client));
    return res.json({ listings: rows });
  } catch (err) {
    return next(err);
  }
});

// GET /admin/carbon/marketplace/orders — all currently pending orders.
router.get('/carbon/marketplace/orders', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('platform', subjectId, (client) => carbonAggregation.listPendingOrders(client));
    return res.json({ orders: rows });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/carbon/marketplace/match
 * Body: { order_id, listing_id, matched_credit_tco2e, matched_price_per_tco2e, project_cost_baht? }
 *
 * Pairs one pending order to one open listing IN FULL (matched_credit_tco2e
 * must exactly exhaust the listing — see carbonAggregation.js's own header
 * note on this deliberate no-partial-match scope limitation), computes the
 * Gross/Net/Farmer-Pool/Org revenue split from the listing's project's own
 * farmer_pool_pct/platform_fee_pct, and records one carbon.revenue_
 * distribution row per recipient (the org's own cut + one row per active
 * project member, split proportionally by allocated_credit_tco2e). No real
 * money moves — every row starts payout_status='pending' until the org
 * marks it paid after transferring money through its own channels.
 */
router.post('/carbon/marketplace/match', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    order_id: orderId,
    listing_id: listingId,
    matched_credit_tco2e: matchedCreditTco2e,
    matched_price_per_tco2e: matchedPricePerTco2e,
    project_cost_baht: projectCostBaht,
  } = req.body || {};

  if (!orderId || !listingId || !matchedCreditTco2e || !matchedPricePerTco2e) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['order_id', 'listing_id', 'matched_credit_tco2e', 'matched_price_per_tco2e'],
    });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const outcome = await carbonAggregation.matchOrderToListing(client, {
        orderId, listingId, matchedCreditTco2e, matchedPricePerTco2e, projectCostBaht, matchedBySubjectId: subjectId,
      });
      await logAccess(client, 'write', 'carbon_marketplace_order', orderId);
      return outcome;
    });
    return res.status(201).json(result);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// POST /admin/carbon/marketplace/orders/:orderId/complete — closes an order
// out once every one of its revenue_distribution rows has been marked paid.
router.post('/carbon/marketplace/orders/:orderId/complete', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { orderId } = req.params;
  try {
    const order = await withSessionContext('platform', subjectId, async (client) => {
      const updated = await carbonAggregation.completeOrder(client, { orderId });
      await logAccess(client, 'write', 'carbon_marketplace_order', orderId);
      return updated;
    });
    return res.json({ order });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// ===========================================================================
// Cooperative SaaS — M01 Tenant Foundation
// (see backend/db/grant_cooperative_tenant_foundation.sql for the schema
// this section depends on, and its header comment for what is/isn't in
// scope yet — most importantly: every role below is granted at the
// ORGANIZATION level, since per-staff-member login doesn't exist in this
// codebase yet.)
// ===========================================================================

/**
 * GET /admin/provinces — reference list for the "create cooperative" form's
 * province dropdown. Read-only, no filtering needed (77 rows, see
 * db/seed_province_all_77.sql).
 */
router.get('/provinces', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const result = await client.query(
        `SELECT province_code, province_name_th, region_th, iso_code
           FROM registry.province
          ORDER BY region_th, province_name_th`,
      );
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/roles — the full identity.role catalog. Exists mainly so the
 * cooperative detail screen can show a human-readable description next to
 * each role_code a cooperative holds, without hardcoding the label list a
 * second time in the frontend.
 */
router.get('/roles', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const result = await client.query('SELECT role_code, description FROM identity.role ORDER BY role_code');
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/departments — the registry.department catalog (see
 * grant_oae_data_portal.sql). Exists so the government-officer creation
 * form can offer a department picker without hardcoding the list a second
 * time in the frontend — same reasoning as GET /admin/roles above it.
 */
router.get('/departments', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const result = await client.query(
        'SELECT department_code, department_name_th FROM registry.department WHERE is_active ORDER BY department_name_th',
      );
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/cooperatives — every Cooperative-typed organization, joined
 * with its registry.cooperative_profile + province. This is deliberately
 * the FIRST thing in the codebase that lists cooperatives as their own
 * concept (rather than as one row among every org_type on GET
 * /admin/organizations) — the seed of the future Government Dashboard
 * (M15), standing in for a real CPD National login until one exists.
 */
router.get('/cooperatives', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const result = await client.query(
        `SELECT o.org_id, o.org_name, o.tax_id, o.kyb_status, o.verified_badge, o.created_at,
                cp.province_code, p.province_name_th, p.region_th,
                cp.cooperative_registration_no, cp.established_year, cp.member_count_reported
           FROM identity.organization o
           JOIN registry.cooperative_profile cp ON cp.org_id = o.org_id
           JOIN registry.province p ON p.province_code = cp.province_code
          WHERE o.org_type = 'Cooperative'
          ORDER BY o.created_at DESC`,
      );
      await logAccess(client, 'read', 'identity.organization', null);
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/cooperatives/:id — single cooperative detail, including every
 * role currently granted to it (identity.subject_role joined to
 * identity.role for the description).
 */
router.get('/cooperatives/:id', async (req, res, next) => {
  const { subjectId } = req.subject;
  const coopOrgId = req.params.id;
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const orgRes = await client.query(
        `SELECT o.org_id, o.org_name, o.tax_id, o.kyb_status, o.verified_badge, o.auth_subject_id, o.created_at,
                cp.province_code, p.province_name_th, p.region_th,
                cp.cooperative_registration_no, cp.established_year, cp.member_count_reported, cp.notes,
                cp.registration_document_file_id, f.original_filename AS registration_document_filename,
                f.byte_size AS registration_document_byte_size
           FROM identity.organization o
           JOIN registry.cooperative_profile cp ON cp.org_id = o.org_id
           JOIN registry.province p ON p.province_code = cp.province_code
           LEFT JOIN storage.file_object f ON f.file_id = cp.registration_document_file_id
          WHERE o.org_id = $1 AND o.org_type = 'Cooperative'`,
        [coopOrgId],
      );
      if (orgRes.rows.length === 0) return { notFound: true };

      const rolesRes = await client.query(
        `SELECT sr.role_code, r.description, sr.granted_at
           FROM identity.subject_role sr
           JOIN identity.role r ON r.role_code = sr.role_code
          WHERE sr.subject_type = 'organization' AND sr.subject_id = $1
          ORDER BY sr.granted_at ASC`,
        [coopOrgId],
      );
      await logAccess(client, 'read', 'identity.organization', coopOrgId);
      return { cooperative: orgRes.rows[0], roles: rolesRes.rows };
    });

    if (result.notFound) {
      return res.status(404).json({ error: 'cooperative_not_found' });
    }
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/cooperatives
 * Body: { org_name, tax_id, province_code, cooperative_registration_no?,
 *         established_year?, member_count_reported?, notes? }
 *
 * The tenant-provisioning endpoint the product decision to remove
 * 'Cooperative' from public self-registration (2026-07-24, see auth.js)
 * always implied would need to exist somewhere — this is it. Unlike
 * POST /auth/org-register, this:
 *   - lands the org at kyb_status = 'Verified' immediately (Platform Ops
 *     creating it directly IS the verification — there is no separate
 *     applicant submitting evidence to review, unlike a self-registered
 *     service provider);
 *   - grants BOTH 'org.admin' (so every existing piece of code that only
 *     knows about that role keeps working unchanged) AND the new
 *     'coop.admin' role from the reconciled Master Blueprint role model;
 *   - writes the matching registry.cooperative_profile row in the SAME
 *     transaction, so a cooperative organization can never exist without
 *     its province/profile data (the profile's own trigger would reject a
 *     non-Cooperative org_id anyway, but this also means the reverse can
 *     never happen: no Cooperative org left with no profile row);
 *   - does NOT create a partner.vendor_profile row — that table backs the
 *     commercial marketplace/settlement machinery used by service
 *     providers (Lender/Buyer/Machinery/etc.), which is out of scope for
 *     M01 Tenant Foundation. A future module that needs it (e.g. M04
 *     Cooperative Finance) can add that row itself when it lands.
 */
router.post('/cooperatives', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    org_name: orgName,
    tax_id: taxId,
    province_code: provinceCode,
    cooperative_registration_no: coopRegNo,
    established_year: establishedYear,
    member_count_reported: memberCountReported,
    notes,
  } = req.body || {};

  if (!orgName || !taxId || !provinceCode) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['org_name', 'tax_id', 'province_code'],
    });
  }

  // Same mock-OIDC-claim convention as generateOrgAuthSubjectId() in
  // auth.js (kept local here rather than exported/imported — it's a
  // one-line generator, not worth coupling this file to auth.js for).
  const authSubjectId = `oidc|coop-${crypto.randomUUID()}`;

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const province = await client.query(
        'SELECT province_code FROM registry.province WHERE province_code = $1',
        [provinceCode],
      );
      if (province.rows.length === 0) return { provinceNotFound: true };

      const orgRes = await client.query(
        `INSERT INTO identity.organization (org_type, org_name, tax_id, kyb_status, verified_badge, auth_subject_id)
         VALUES ('Cooperative', $1, $2, 'Verified', true, $3)
         RETURNING org_id, org_name, org_type, kyb_status, verified_badge, auth_subject_id, created_at`,
        [orgName, taxId, authSubjectId],
      );
      const newOrgId = orgRes.rows[0].org_id;

      await client.query(
        `INSERT INTO identity.subject_role (subject_type, subject_id, role_code)
         VALUES ('organization', $1, 'org.admin'), ('organization', $1, 'coop.admin')`,
        [newOrgId],
      );

      await client.query(
        `INSERT INTO identity.organization_role (org_id, role_type, status, decided_at, decided_reason)
         VALUES ($1, 'Cooperative', 'Verified', now(), 'จัดตั้งโดย Platform Ops โดยตรง (Tenant Provisioning ตาม M01)')`,
        [newOrgId],
      );

      const profileRes = await client.query(
        `INSERT INTO registry.cooperative_profile
           (org_id, province_code, cooperative_registration_no, established_year, member_count_reported, notes)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING org_id, province_code, cooperative_registration_no, established_year, member_count_reported, notes, created_at`,
        [newOrgId, provinceCode, coopRegNo || null, establishedYear || null, memberCountReported || null, notes || null],
      );

      await logAccess(client, 'write', 'identity.organization', newOrgId);
      return { organization: orgRes.rows[0], profile: profileRes.rows[0] };
    });

    if (result.provinceNotFound) {
      return res.status(400).json({ error: 'invalid_province_code' });
    }
    return res.status(201).json(result);
  } catch (err) {
    if (err.code === UNIQUE_VIOLATION) {
      const mapped = COOPERATIVE_CONSTRAINT_ERRORS[err.constraint];
      if (mapped) {
        return res.status(409).json({ error: mapped });
      }
    }
    return next(err);
  }
});

/**
 * POST /admin/cooperatives/:id/activate-settlement
 *
 * M01→M09 bridge. POST /admin/cooperatives (above) deliberately does NOT
 * create a partner.vendor_profile row for a newly-provisioned cooperative
 * — that table backs the commercial marketplace/settlement machinery, out
 * of scope for Tenant Foundation. But M09's collection-station settle step
 * (coopcollection.js's POST /coop/deliveries/:id/settle, calling the same
 * produce.settle_delivery() the Buyer Portal uses) requires the buyer
 * organization to already be an ACTIVE vendor with a settlement_account_id
 * — partner.activate_vendor_role() raises 'ยังไม่มีข้อมูล vendor_profile'
 * otherwise. This endpoint is that missing step for cooperatives: create a
 * vendor_profile row if one doesn't exist yet (idempotent — reuses an
 * existing one instead of erroring), then call partner.activate_vendor(),
 * which itself is idempotent (COALESCE(activated_at, now())) and already
 * requires this org's identity.organization_role row for role_type =
 * 'Cooperative' to be 'Verified' — which POST /admin/cooperatives always
 * sets it to immediately, so this will never fail for a cooperative
 * provisioned through that endpoint. No new Postgres GRANTs were needed
 * for this route (verified: agrolink_app already holds SELECT/INSERT/
 * UPDATE on partner.vendor_profile and SELECT/INSERT on ledger.account,
 * all from grant_platform_ops.sql / grant_provider_registration.sql).
 */
router.post('/cooperatives/:id/activate-settlement', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const org = await client.query(
        `SELECT org_id, org_name, org_type, tax_id FROM identity.organization WHERE org_id = $1`,
        [id],
      );
      if (org.rows.length === 0 || org.rows[0].org_type !== 'Cooperative') {
        return { notFound: true };
      }

      const existingProfile = await client.query(
        `SELECT org_id FROM partner.vendor_profile WHERE org_id = $1`,
        [id],
      );
      if (existingProfile.rows.length === 0) {
        await client.query(
          `INSERT INTO partner.vendor_profile (org_id, business_registration_no)
           VALUES ($1, $2)`,
          [id, org.rows[0].tax_id],
        );
      }

      try {
        await client.query('SELECT partner.activate_vendor($1)', [id]);
      } catch (fnErr) {
        return { businessError: fnErr.message };
      }

      const profile = await client.query(
        `SELECT org_id, commercial_status, settlement_account_id, activated_at FROM partner.vendor_profile WHERE org_id = $1`,
        [id],
      );
      await logAccess(client, 'write', 'partner.vendor_profile', id);
      return { profile: profile.rows[0] };
    });

    if (result.notFound) {
      return res.status(404).json({ error: 'cooperative_not_found' });
    }
    if (result.businessError) {
      return res.status(409).json({ error: 'cannot_activate_settlement', detail: result.businessError });
    }
    return res.json(result.profile);
  } catch (err) {
    return next(err);
  }
});

/**
 * ============================================================================
 * M01 Tenant Foundation, remaining piece — government officer provisioning.
 * Same "Platform Ops provisions, no self-service signup" shape as POST
 * /admin/cooperatives above. See grant_staff_and_government_access.sql for
 * the full design rationale (why government_officer is its own table, not
 * an identity.organization row — a government officer isn't affiliated
 * with any organization at all).
 * ============================================================================
 */

const GOVERNMENT_OFFICER_CONSTRAINT_ERRORS = {
  government_officer_auth_subject_id_key: 'subject_claim_collision',
};

/**
 * GET /admin/government-officers — every government officer, most recent
 * first.
 */
router.get('/government-officers', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const result = await client.query(
        `SELECT g.officer_id, g.full_name, g.scope_type, g.province_code, p.province_name_th, g.status,
                g.department_code, dept.department_name_th, g.created_by, g.created_at,
                sr.role_code, r.description AS role_description
           FROM identity.government_officer g
           LEFT JOIN registry.province p ON p.province_code = g.province_code
           LEFT JOIN registry.department dept ON dept.department_code = g.department_code
           LEFT JOIN identity.subject_role sr ON sr.subject_type = 'government_officer' AND sr.subject_id = g.officer_id
           LEFT JOIN identity.role r ON r.role_code = sr.role_code
          ORDER BY g.created_at DESC`,
      );
      await logAccess(client, 'read', 'identity.government_officer', null);
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/government-officers/:id — single officer detail, including
 * auth_subject_id (shown here for Platform Ops to relay out-of-band, same
 * as the cooperative detail screen).
 */
router.get('/government-officers/:id', async (req, res, next) => {
  const { subjectId } = req.subject;
  const officerId = req.params.id;
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const officerRes = await client.query(
        `SELECT g.officer_id, g.full_name, g.scope_type, g.province_code, p.province_name_th, g.status,
                g.department_code, dept.department_name_th, g.auth_subject_id, g.created_by, g.created_at
           FROM identity.government_officer g
           LEFT JOIN registry.province p ON p.province_code = g.province_code
           LEFT JOIN registry.department dept ON dept.department_code = g.department_code
          WHERE g.officer_id = $1`,
        [officerId],
      );
      if (officerRes.rows.length === 0) return { notFound: true };

      const rolesRes = await client.query(
        `SELECT sr.role_code, r.description, sr.granted_at
           FROM identity.subject_role sr
           JOIN identity.role r ON r.role_code = sr.role_code
          WHERE sr.subject_type = 'government_officer' AND sr.subject_id = $1
          ORDER BY sr.granted_at ASC`,
        [officerId],
      );
      await logAccess(client, 'read', 'identity.government_officer', officerId);
      return { officer: officerRes.rows[0], roles: rolesRes.rows };
    });

    if (result.notFound) return res.status(404).json({ error: 'government_officer_not_found' });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/government-officers
 * Body: { full_name, national_id, scope_type: National|Province,
 *         province_code? (required iff Province), role_code,
 *         department_code (registry.department, see GET /admin/departments),
 *         created_by }
 * Returns auth_subject_id for Platform Ops to relay to the officer
 * out-of-band — same shape as POST /admin/cooperatives.
 */
router.post('/government-officers', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    full_name: fullName, national_id: nationalId, scope_type: scopeType,
    province_code: provinceCode, role_code: roleCode, department_code: departmentCode,
    created_by: createdBy,
  } = req.body || {};

  if (!fullName || !nationalId || !scopeType || !roleCode || !departmentCode || !createdBy) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['full_name', 'national_id', 'scope_type', 'role_code', 'department_code', 'created_by'],
    });
  }
  if (!['National', 'Province'].includes(scopeType)) {
    return res.status(400).json({ error: 'invalid_scope_type', valid: ['National', 'Province'] });
  }
  if (scopeType === 'Province' && !provinceCode) {
    return res.status(400).json({ error: 'missing_required_fields', required: ['province_code'] });
  }

  // eslint-disable-next-line global-require
  const nationalIdLib = require('../lib/nationalId');
  const nid = nationalIdLib.hash(nationalId);
  const authSubjectId = `oidc|gov-${crypto.randomUUID()}`;

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      try {
        const { rows } = await client.query(
          'SELECT identity.register_government_officer($1, $2, $3, $4, $5, $6, $7, $8) AS officer_id',
          [fullName, nid.hash, scopeType, provinceCode || null, authSubjectId, roleCode, departmentCode, createdBy],
        );
        await nationalIdLib.markVersion(client, 'identity.government_officer', rows[0].officer_id, nid.v);
        await logAccess(client, 'write', 'identity.government_officer', rows[0].officer_id);
        return { officerId: rows[0].officer_id };
      } catch (fnErr) {
        return { businessError: fnErr.message };
      }
    });

    if (result.businessError) return res.status(409).json({ error: 'cannot_create_government_officer', detail: result.businessError });
    return res.status(201).json({ officer_id: result.officerId, auth_subject_id: authSubjectId });
  } catch (err) {
    if (err.code === UNIQUE_VIOLATION) {
      const mapped = GOVERNMENT_OFFICER_CONSTRAINT_ERRORS[err.constraint];
      if (mapped) return res.status(409).json({ error: mapped });
    }
    return next(err);
  }
});

/**
 * POST /admin/government-officers/:id/deactivate
 */
router.post('/government-officers/:id/deactivate', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      try {
        await client.query('SELECT identity.deactivate_government_officer($1)', [id]);
        await logAccess(client, 'write', 'identity.government_officer', id);
        return { ok: true };
      } catch (fnErr) {
        return { businessError: fnErr.message };
      }
    });

    if (result.businessError) return res.status(404).json({ error: 'government_officer_not_found' });
    return res.json({ status: 'Inactive' });
  } catch (err) {
    return next(err);
  }
});

// ===========================================================================
// M14 Data/AI/Satellite — general-purpose satellite observation adapter
// (see grant_satellite_observation.sql for the schema and why this is
// deliberately a SEPARATE table from carbon.satellite_observation).
// ===========================================================================

/**
 * GET /admin/production-units — a flat, farmer-joined list of every
 * registry.production_unit, for the satellite-observations admin page to
 * pick a unit_id from (no such generic listing endpoint existed before
 * this — the carbon module's own admin UI reaches a unit_id through a
 * different, AWD-specific path). identity.farmer/registry.production_unit
 * have no RLS restricting 'platform', same as GET /admin/farmers above.
 */
router.get('/production-units', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const result = await client.query(
        `SELECT pu.unit_id, pu.unit_type, pu.commodity_code, c.name_th AS commodity_name_th,
                pu.area_rai, pu.status, f.farmer_id, f.full_name AS farmer_name
           FROM registry.production_unit pu
           JOIN identity.farmer f ON f.farmer_id = pu.owner_farmer_id
           LEFT JOIN registry.commodity_ref c ON c.commodity_code = pu.commodity_code
          ORDER BY f.full_name, pu.created_at DESC`,
      );
      await logAccess(client, 'read', 'registry.production_unit', null);
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/production-units/:id/satellite — the plot, its view box
 * and its clear-sky Sentinel-2 NDVI series (for the NDVI chart).
 * GET /admin/production-units/:id/satellite/image?date=YYYY-MM-DD&kind=truecolor|ndvi
 * — PNG (base64) of the plot surroundings on that date from Copernicus
 * (Process API, cached in memory). See lib/plotSatellite.js.
 */
router.get('/production-units/:id/satellite', async (req, res, next) => {
  const { subjectId } = req.subject;
  if (!plotSatellite.isUuid(req.params.id)) return res.status(400).json({ error: 'invalid_unit_id' });
  try {
    const data = await withSessionContext('platform', subjectId, async (client) => {
      const r = await plotSatellite.getSeries(client, req.params.id);
      if (r) await logAccess(client, 'read', 'satellite.observation', req.params.id);
      return r;
    });
    if (!data) return res.status(404).json({ error: 'production_unit_not_found' });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

router.get('/production-units/:id/satellite/image', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { date } = req.query;
  const kind = req.query.kind === 'ndvi' ? 'ndvi' : 'truecolor';
  if (!plotSatellite.isUuid(req.params.id)) return res.status(400).json({ error: 'invalid_unit_id' });
  if (!plotSatellite.isDate(date)) return res.status(400).json({ error: 'invalid_date' });
  if (!sentinelHub.isConfigured()) return res.status(503).json({ error: 'sentinelhub_not_configured' });
  try {
    const data = await withSessionContext('platform', subjectId, client => plotSatellite.getImage(client, req.params.id, date, kind));
    if (!data) return res.status(404).json({ error: 'production_unit_not_found' });
    return res.json(data);
  } catch (err) {
    if (err instanceof sentinelHub.SentinelHubError) {
      return res.status(502).json({ error: 'sentinelhub_request_failed', detail: err.message, status: err.status });
    }
    return next(err);
  }
});

const SATELLITE_OBSERVATION_TYPES = ['ndvi', 'crop_health', 'land_cover', 'flood_extent', 'other'];
const SATELLITE_SOURCE_PROVIDERS = ['manual', 'sentinel1_sar', 'sentinel2_optical', 'landsat', 'gistda', 'other'];

/**
 * GET /admin/satellite-observations?unit_id= — optionally filtered to one
 * plot, most recent first. Same shape as GET /admin/carbon/satellite-
 * observations.
 */
router.get('/satellite-observations', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { unit_id: unitId } = req.query;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const params = [];
      let filter = '';
      if (unitId) {
        params.push(unitId);
        filter = 'WHERE unit_id = $1';
      }
      const result = await client.query(
        `SELECT observation_id, unit_id, observation_date, source_provider, observation_type,
                value_numeric, value_label, image_ref, note, recorded_by, ingested_at
           FROM satellite.observation
           ${filter}
          ORDER BY observation_date DESC`,
        params,
      );
      await logAccess(client, 'read', 'satellite.observation', null);
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/satellite-observations
 * Body: { unit_id, observation_date, observation_type, value_numeric?,
 *         value_label?, source_provider?, image_ref?, note?, recorded_by }
 * At least one of value_numeric/value_label is required (see the DB
 * CHECK constraint this mirrors). Upserts on (unit_id, observation_date,
 * source_provider, observation_type) — re-entering the same plot/date/
 * provider/type corrects rather than duplicates, same convention as
 * carbon's own manual-entry route.
 */
router.post('/satellite-observations', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    unit_id: unitId, observation_date: observationDate, observation_type: observationType,
    value_numeric: valueNumeric, value_label: valueLabel, source_provider: sourceProvider,
    image_ref: imageRef, note, recorded_by: recordedBy,
  } = req.body || {};

  if (!unitId || !observationDate || !observationType || !recordedBy) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['unit_id', 'observation_date', 'observation_type', 'recorded_by'],
    });
  }
  if (!SATELLITE_OBSERVATION_TYPES.includes(observationType)) {
    return res.status(400).json({ error: 'invalid_observation_type', valid: SATELLITE_OBSERVATION_TYPES });
  }
  if (sourceProvider && !SATELLITE_SOURCE_PROVIDERS.includes(sourceProvider)) {
    return res.status(400).json({ error: 'invalid_source_provider', valid: SATELLITE_SOURCE_PROVIDERS });
  }
  if ((valueNumeric === undefined || valueNumeric === null || valueNumeric === '') && !valueLabel) {
    return res.status(400).json({ error: 'value_numeric_or_value_label_required' });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const unit = await client.query('SELECT unit_id FROM registry.production_unit WHERE unit_id = $1', [unitId]);
      if (unit.rows.length === 0) return { unitNotFound: true };

      const obsRes = await client.query(
        `INSERT INTO satellite.observation
           (unit_id, observation_date, source_provider, observation_type, value_numeric, value_label, image_ref, note, recorded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (unit_id, observation_date, source_provider, observation_type) DO UPDATE SET
           value_numeric = EXCLUDED.value_numeric,
           value_label = EXCLUDED.value_label,
           image_ref = EXCLUDED.image_ref,
           note = EXCLUDED.note,
           recorded_by = EXCLUDED.recorded_by,
           ingested_at = now()
         RETURNING *`,
        [unitId, observationDate, sourceProvider || 'manual', observationType, valueNumeric || null, valueLabel || null, imageRef || null, note || null, recordedBy],
      );
      await logAccess(client, 'write', 'satellite.observation', obsRes.rows[0].observation_id);
      return { observation: obsRes.rows[0] };
    });

    if (result.unitNotFound) return res.status(404).json({ error: 'production_unit_not_found' });
    return res.status(201).json(result.observation);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/satellite-observations/sync-sentinel
 * Body: { unit_id, recorded_by? } — P7 of the RAP-T readiness roadmap:
 * calls the real Sentinel Hub Statistical API (via Copernicus Data Space
 * Ecosystem — see backend/src/lib/sentinelHub.js for the full design note
 * and its own honesty caveat on being unverified against a live account,
 * since no CDSE account existed when this was written) for the plot's own
 * gps_boundary, and inserts the most recent cloud-free mean NDVI it finds
 * as a real satellite.observation row (source_provider =
 * 'sentinel2_optical', observation_type = 'ndvi') — the "real API"
 * counterpart to the fully-manual POST /admin/satellite-observations
 * above, which stays available for every other observation_type/source
 * this doesn't cover (crop_health/land_cover/flood_extent, or any source
 * other than Sentinel-2 optical). Same upsert-on-(unit_id,
 * observation_date, source_provider, observation_type) convention as the
 * manual route, so re-syncing the same plot/date is a correction, not a
 * duplicate.
 */
router.post('/satellite-observations/sync-sentinel', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { unit_id: unitId, recorded_by: recordedBy } = req.body || {};

  if (!unitId) {
    return res.status(400).json({ error: 'missing_required_fields', required: ['unit_id'] });
  }
  if (!sentinelHub.isConfigured()) {
    return res.status(503).json({ error: 'sentinelhub_not_configured' });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const unit = await client.query(
        `SELECT ST_AsGeoJSON(gps_boundary)::json AS geometry
           FROM registry.production_unit WHERE unit_id = $1`,
        [unitId],
      );
      if (unit.rows.length === 0) return { unitNotFound: true };

      const ndvi = await sentinelHub.fetchLatestNdvi(unit.rows[0].geometry);
      if (!ndvi) return { noImagery: true };

      const obsRes = await client.query(
        `INSERT INTO satellite.observation
           (unit_id, observation_date, source_provider, observation_type, value_numeric, note, recorded_by)
         VALUES ($1, $2, 'sentinel2_optical', 'ndvi', $3, $4, $5)
         ON CONFLICT (unit_id, observation_date, source_provider, observation_type) DO UPDATE SET
           value_numeric = EXCLUDED.value_numeric,
           note = EXCLUDED.note,
           recorded_by = EXCLUDED.recorded_by,
           ingested_at = now()
         RETURNING *`,
        [
          unitId, ndvi.observationDate, ndvi.valueNumeric,
          `ดึงอัตโนมัติจาก Copernicus Sentinel-2 L2A (Statistical API) — ภาพวันที่ ${ndvi.observationDate} พิกเซลปลอดเมฆ ${Math.round(ndvi.clearRatio * 100)}% (${ndvi.sampleCount}/${ndvi.totalCount})`,
          recordedBy || 'ระบบอัตโนมัติ (Sentinel Hub API)',
        ],
      );
      await logAccess(client, 'write', 'satellite.observation', obsRes.rows[0].observation_id);
      return { observation: obsRes.rows[0] };
    });

    if (result.unitNotFound) return res.status(404).json({ error: 'production_unit_not_found' });
    if (result.noImagery) return res.status(422).json({ error: 'no_cloud_free_imagery_found' });
    return res.status(201).json(result.observation);
  } catch (err) {
    if (err instanceof sentinelHub.SentinelHubError) {
      return res.status(502).json({ error: 'sentinelhub_request_failed', detail: err.message, status: err.status });
    }
    return next(err);
  }
});

/**
 * POST /admin/satellite-observations/sync-sentinel-series
 * Body: { unit_id, months? (1-24, default 12), recorded_by? }
 * Pulls the daily clear-sky NDVI series of one plot for the past N months
 * (see sentinelHub.fetchNdviSeries: SCL cloud mask, a date counts only if
 * at least 60% of the plot is clear) and upserts one satellite.observation
 * row per acquisition date. Built for the T69-10-239 preliminary AI test
 * (NDVI curve vs. delivered yield); the admin page calls it plot by plot
 * so no single HTTP request runs long.
 */
router.post('/satellite-observations/sync-sentinel-series', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { unit_id: unitId, recorded_by: recordedBy } = req.body || {};
  const months = Math.min(Math.max(parseInt((req.body || {}).months, 10) || 12, 1), 24);
  if (!unitId) return res.status(400).json({ error: 'missing_required_fields', required: ['unit_id'] });
  if (!sentinelHub.isConfigured()) return res.status(503).json({ error: 'sentinelhub_not_configured' });

  try {
    const unit = await withSessionContext('platform', subjectId, client => client.query(
      'SELECT ST_AsGeoJSON(gps_boundary)::json AS geometry FROM registry.production_unit WHERE unit_id = $1', [unitId]));
    if (unit.rows.length === 0) return res.status(404).json({ error: 'production_unit_not_found' });

    const to = new Date();
    const from = new Date(to.getTime() - months * 30.44 * 24 * 60 * 60 * 1000);
    const series = await sentinelHub.fetchNdviSeries(unit.rows[0].geometry, from.toISOString().slice(0, 10), to.toISOString().slice(0, 10));

    const fromStr = from.toISOString().slice(0, 10);
    const toStr = to.toISOString().slice(0, 10);
    const saved = await withSessionContext('platform', subjectId, async (client) => {
      // Replace, not merge: rows from an earlier run (or the earlier single-
      // date button) in this window may come from a run with a bug or a
      // looser cloud filter, so the window is rebuilt from this run only.
      await client.query(
        `DELETE FROM satellite.observation
          WHERE unit_id = $1 AND source_provider = 'sentinel2_optical' AND observation_type = 'ndvi'
            AND observation_date BETWEEN $2 AND $3`,
        [unitId, fromStr, toStr],
      );
      let n = 0;
      for (const p of series) {
        await client.query(
          `INSERT INTO satellite.observation
             (unit_id, observation_date, source_provider, observation_type, value_numeric, note, recorded_by)
           VALUES ($1, $2, 'sentinel2_optical', 'ndvi', $3, $4, $5)
           ON CONFLICT (unit_id, observation_date, source_provider, observation_type) DO UPDATE SET
             value_numeric = EXCLUDED.value_numeric, note = EXCLUDED.note,
             recorded_by = EXCLUDED.recorded_by, ingested_at = now()`,
          [unitId, p.observationDate, p.valueNumeric,
            `ชุดข้อมูลย้อนหลัง Sentinel-2 L2A — ภาพวันที่ ${p.observationDate} พิกเซลปลอดเมฆ ${Math.round(p.clearRatio * 100)}% (${p.sampleCount}/${p.totalCount})${p.stDev !== null ? ` SD ${p.stDev}` : ''}`,
            recordedBy || 'ระบบอัตโนมัติ (Sentinel Hub API ย้อนหลัง)'],
        );
        n += 1;
      }
      if (n > 0) await logAccess(client, 'write', 'satellite.observation', unitId);
      return n;
    });

    return res.status(201).json({
      unit_id: unitId, months, saved,
      first_date: series.length ? series[0].observationDate : null,
      last_date: series.length ? series[series.length - 1].observationDate : null,
      points: series,
    });
  } catch (err) {
    if (err instanceof sentinelHub.SentinelHubError) {
      return res.status(502).json({ error: 'sentinelhub_request_failed', detail: err.message, status: err.status });
    }
    return next(err);
  }
});

// ===========================================================================
// P0 (RAP-T readiness roadmap) — Field Survey tool, see grant_field_survey.
// sql for the schema and why fieldsurvey.visit_record is deliberately NOT
// registry.production_unit: durian/feed_corn/coffee/aromatic_coconut/
// caged_fish have no commodity_ref code yet, so farmer_plot_registration()
// would RAISE on any attempt to register a real plot for them today. This
// lets Platform Ops / field enumerators start collecting baseline data for
// RAP-T's Nov 2569 field visit right away, without waiting on that schema
// work (see the roadmap's P1/P4).
// ===========================================================================

const FIELD_SURVEY_TARGET_CHAINS = ['durian', 'feed_corn', 'coffee', 'aromatic_coconut', 'caged_fish', 'other'];

/**
 * GET /admin/field-survey/summary — count of visit records per target
 * chain, for the small progress row at the top of the Field Survey page
 * (เก็บได้แล้วกี่รายต่อห่วงโซ่). Always returns all 6 keys (zero-filled),
 * so the UI never has to guess which chains have no rows yet.
 */
router.get('/field-survey/summary', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const counts = await withSessionContext('platform', subjectId, async (client) => {
      const result = await client.query(
        `SELECT target_chain, COUNT(*)::int AS record_count
           FROM fieldsurvey.visit_record
          GROUP BY target_chain`,
      );
      await logAccess(client, 'read', 'fieldsurvey.visit_record', null);
      return result.rows;
    });
    const byChain = Object.fromEntries(FIELD_SURVEY_TARGET_CHAINS.map((c) => [c, 0]));
    counts.forEach((row) => { byChain[row.target_chain] = row.record_count; });
    const total = Object.values(byChain).reduce((sum, n) => sum + n, 0);
    return res.json({ by_chain: byChain, total });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/field-survey?target_chain=&province= — most recent first,
 * optionally filtered. Both filters may be combined.
 */
router.get('/field-survey', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { target_chain: targetChain, province } = req.query;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const params = [];
      const conditions = [];
      if (targetChain) {
        params.push(targetChain);
        conditions.push(`target_chain = $${params.length}`);
      }
      if (province) {
        params.push(province);
        conditions.push(`province = $${params.length}`);
      }
      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const result = await client.query(
        `SELECT record_id, visit_date, target_chain, commodity_label, farmer_name, phone,
                province, district, sub_district, gps_lat, gps_lng, estimated_area_rai,
                current_practices, climate_risks, finance_access, insurance_access, market_channel,
                interested_in_agrolink, note, photo_file_id, migrated_to_unit_id, recorded_by, created_at
           FROM fieldsurvey.visit_record
           ${where}
          ORDER BY visit_date DESC, created_at DESC`,
        params,
      );
      await logAccess(client, 'read', 'fieldsurvey.visit_record', null);
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/field-survey
 * Body: { visit_date, target_chain, commodity_label, farmer_name, province,
 *         recorded_by, phone?, district?, sub_district?, gps_lat?, gps_lng?,
 *         estimated_area_rai?, current_practices?, climate_risks?,
 *         finance_access?, insurance_access?, market_channel?,
 *         interested_in_agrolink?, note?, photo_file_id? }
 * photo_file_id (optional) must already exist — upload it first via
 * POST /storage/upload (purpose: 'field_survey_photo'), same two-step
 * pattern as POST /coop/registration-document/link.
 */
router.post('/field-survey', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    visit_date: visitDate, target_chain: targetChain, commodity_label: commodityLabel,
    farmer_name: farmerName, phone, province, district, sub_district: subDistrict,
    gps_lat: gpsLat, gps_lng: gpsLng, estimated_area_rai: estimatedAreaRai,
    current_practices: currentPractices, climate_risks: climateRisks,
    finance_access: financeAccess, insurance_access: insuranceAccess, market_channel: marketChannel,
    interested_in_agrolink: interestedInAgrolink, note, photo_file_id: photoFileId,
    recorded_by: recordedBy,
  } = req.body || {};

  if (!visitDate || !targetChain || !commodityLabel || !farmerName || !province || !recordedBy) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['visit_date', 'target_chain', 'commodity_label', 'farmer_name', 'province', 'recorded_by'],
    });
  }
  if (!FIELD_SURVEY_TARGET_CHAINS.includes(targetChain)) {
    return res.status(400).json({ error: 'invalid_target_chain', valid: FIELD_SURVEY_TARGET_CHAINS });
  }
  if ((gpsLat === undefined || gpsLat === null || gpsLat === '') !== (gpsLng === undefined || gpsLng === null || gpsLng === '')) {
    return res.status(400).json({ error: 'gps_lat_and_gps_lng_must_be_set_together' });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      if (photoFileId) {
        const file = await client.query('SELECT file_id FROM storage.file_object WHERE file_id = $1', [photoFileId]);
        if (file.rows.length === 0) return { photoNotFound: true };
      }
      const inserted = await client.query(
        `INSERT INTO fieldsurvey.visit_record
           (visit_date, target_chain, commodity_label, farmer_name, phone, province, district, sub_district,
            gps_lat, gps_lng, estimated_area_rai, current_practices, climate_risks, finance_access,
            insurance_access, market_channel, interested_in_agrolink, note, photo_file_id, recorded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
         RETURNING *`,
        [
          visitDate, targetChain, commodityLabel, farmerName, phone || null, province, district || null, subDistrict || null,
          gpsLat || null, gpsLng || null, estimatedAreaRai || null, currentPractices || null, climateRisks || null,
          financeAccess || null, insuranceAccess || null, marketChannel || null, Boolean(interestedInAgrolink), note || null,
          photoFileId || null, recordedBy,
        ],
      );
      await logAccess(client, 'write', 'fieldsurvey.visit_record', inserted.rows[0].record_id);
      return { record: inserted.rows[0] };
    });

    if (result.photoNotFound) return res.status(404).json({ error: 'photo_file_not_found' });
    return res.status(201).json(result.record);
  } catch (err) {
    return next(err);
  }
});

// ===========================================================================
// P3 (RAP-T readiness roadmap) — Agri-Map / water-climate-risk area adapter.
// See grant_agrimap_water_climate_adapter.sql for the full design note:
// province/district-scoped (NOT plot-scoped, unlike satellite.observation),
// entered by hand by Platform Ops today (reading published LDD/กรมชลประทาน
// bulletins) since Agri-Map itself has no confirmed public API yet, with
// the schema shaped to switch to a real feed later without changing shape.
// ===========================================================================

const AGRIMAP_RISK_TYPES = ['water_level', 'flood_risk', 'drought_risk', 'rainfall_forecast', 'irrigation_schedule', 'soil_water_suitability', 'other'];
const AGRIMAP_SEVERITY_LEVELS = ['info', 'low', 'medium', 'high', 'critical'];
const AGRIMAP_SOURCE_PROVIDERS = ['manual', 'agri_map_ldd', 'rid_water_data', 'other'];

/**
 * GET /admin/agrimap-observations?province_code=&active_only=true —
 * most recent first, optionally filtered to one province and/or to only
 * currently-valid rows (valid_until IS NULL OR valid_until >= today).
 */
router.get('/agrimap-observations', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { province_code: provinceCode, active_only: activeOnly } = req.query;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const params = [];
      const conditions = [];
      if (provinceCode) {
        params.push(provinceCode);
        conditions.push(`province_code = $${params.length}`);
      }
      if (activeOnly === 'true') {
        conditions.push(`(valid_until IS NULL OR valid_until >= CURRENT_DATE)`);
      }
      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const result = await client.query(
        `SELECT observation_id, province_code, district_code, risk_type, severity_level,
                value_numeric, value_label, headline_th, detail_th, source_provider,
                valid_from, valid_until, recorded_by, created_at
           FROM agrimap.area_risk_observation
           ${where}
          ORDER BY valid_from DESC, created_at DESC`,
        params,
      );
      await logAccess(client, 'read', 'agrimap.area_risk_observation', null);
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/agrimap-observations
 * Body: { province_code, risk_type, headline_th, recorded_by, district_code?,
 *         severity_level?, value_numeric?, value_label?, detail_th?,
 *         source_provider?, valid_from?, valid_until? }
 */
router.post('/agrimap-observations', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    province_code: provinceCode, district_code: districtCode, risk_type: riskType,
    severity_level: severityLevel, value_numeric: valueNumeric, value_label: valueLabel,
    headline_th: headlineTh, detail_th: detailTh, source_provider: sourceProvider,
    valid_from: validFrom, valid_until: validUntil, recorded_by: recordedBy,
  } = req.body || {};

  if (!provinceCode || !riskType || !headlineTh || !recordedBy) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['province_code', 'risk_type', 'headline_th', 'recorded_by'],
    });
  }
  if (!AGRIMAP_RISK_TYPES.includes(riskType)) {
    return res.status(400).json({ error: 'invalid_risk_type', valid: AGRIMAP_RISK_TYPES });
  }
  if (severityLevel && !AGRIMAP_SEVERITY_LEVELS.includes(severityLevel)) {
    return res.status(400).json({ error: 'invalid_severity_level', valid: AGRIMAP_SEVERITY_LEVELS });
  }
  if (sourceProvider && !AGRIMAP_SOURCE_PROVIDERS.includes(sourceProvider)) {
    return res.status(400).json({ error: 'invalid_source_provider', valid: AGRIMAP_SOURCE_PROVIDERS });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const inserted = await client.query(
        `INSERT INTO agrimap.area_risk_observation
           (province_code, district_code, risk_type, severity_level, value_numeric, value_label,
            headline_th, detail_th, source_provider, valid_from, valid_until, recorded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10, CURRENT_DATE), $11, $12)
         RETURNING *`,
        [
          provinceCode, districtCode || null, riskType, severityLevel || null,
          valueNumeric === undefined || valueNumeric === '' ? null : valueNumeric,
          valueLabel || null, headlineTh, detailTh || null, sourceProvider || 'manual',
          validFrom || null, validUntil || null, recordedBy,
        ],
      );
      await logAccess(client, 'write', 'agrimap.area_risk_observation', inserted.rows[0].observation_id);
      return inserted.rows[0];
    });
    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * PATCH /admin/agrimap-observations/:id/close — sets valid_until to today
 * (or an earlier given date), retiring an outdated warning WITHOUT deleting
 * it, so the area's alert history stays intact.
 */
router.patch('/agrimap-observations/:id/close', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { valid_until: validUntil } = req.body || {};
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const updated = await client.query(
        `UPDATE agrimap.area_risk_observation
            SET valid_until = LEAST(COALESCE($2::date, CURRENT_DATE), CURRENT_DATE)
          WHERE observation_id = $1
          RETURNING *`,
        [id, validUntil || null],
      );
      if (updated.rows.length === 0) return { notFound: true };
      await logAccess(client, 'write', 'agrimap.area_risk_observation', id);
      return { observation: updated.rows[0] };
    });
    if (result.notFound) return res.status(404).json({ error: 'observation_not_found' });
    return res.json(result.observation);
  } catch (err) {
    return next(err);
  }
});

/**
 * Featured Listings — Platform-Ops-managed promotion for the InputSupplier
 * product catalog (marketplace.product_listing, also now used by the
 * Cooperative produce catalog — see grant_cooperative_product_catalog.sql)
 * and the Machinery/FertilizerMixingService rate card
 * (marketplace.service_listing). Schema (is_featured/featured_until) was
 * added by grant_featured_listings.sql, which explicitly promised these
 * exact routes — GET/POST /admin/product-listings*,
 * GET/POST /admin/service-listings* — surfaced as a sort-to-top +
 * "⭐ แนะนำ" badge on GET /farmer/products and
 * GET /farmer/machinery-providers. That file shipped with the schema only;
 * this is the first working implementation.
 *
 * Deliberately admin-toggled, not self-serve: like every other paid
 * interaction in this platform, there is no online payment gateway — a
 * provider pays AgroLink offline, Platform Ops flips is_featured on for a
 * chosen number of days. featured_until is computed server-side from a
 * `days` count (make_interval keeps this a plain integer param, no string
 * concatenation/casting needed) rather than accepting a raw timestamp from
 * the client.
 */
const FEATURED_DEFAULT_DAYS = 30;

/**
 * GET /admin/product-listings?org_id=&category=&featured=
 * Every product_listing row across every org (InputSupplier AND
 * Cooperative sellers alike), joined with org_name/org_type, so Platform
 * Ops can find the listing to feature without hunting through each
 * seller's own dashboard. `featured=true` filters to currently-featured
 * (is_featured AND (featured_until IS NULL OR featured_until > now())) —
 * an expired featured_until is treated as not-featured here even though
 * is_featured itself is never auto-cleared (see the farmer-facing routes'
 * identical live-expiry check).
 */
router.get('/product-listings', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    org_id: orgId, category, featured,
  } = req.query;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const params = [];
      const filters = [];
      if (orgId) { params.push(orgId); filters.push(`p.org_id = $${params.length}`); }
      if (category) { params.push(category); filters.push(`p.category = $${params.length}`); }
      if (featured === 'true') filters.push('p.is_featured AND (p.featured_until IS NULL OR p.featured_until > now())');
      const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
      const result = await client.query(
        `SELECT p.listing_id, p.org_id, o.org_name, o.org_type, p.category, p.product_name, p.brand,
                p.unit_price, p.price_unit, p.is_active, p.is_featured, p.featured_until, p.created_at
           FROM marketplace.product_listing p
           JOIN identity.organization o ON o.org_id = p.org_id
           ${where}
          ORDER BY p.is_featured DESC, o.org_name, p.product_name`,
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
 * POST /admin/product-listings/:id/feature
 * Body: { days? } — defaults to FEATURED_DEFAULT_DAYS (30).
 */
router.post('/product-listings/:id/feature', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { days } = req.body || {};
  const numDays = days !== undefined && days !== null ? Number(days) : FEATURED_DEFAULT_DAYS;
  if (!Number.isFinite(numDays) || numDays <= 0) {
    return res.status(400).json({ error: 'invalid_days' });
  }
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const { rows } = await client.query(
        `UPDATE marketplace.product_listing
            SET is_featured = true, featured_until = now() + make_interval(days => $2::int), updated_at = now()
          WHERE listing_id = $1
          RETURNING listing_id, org_id, product_name, is_featured, featured_until`,
        [id, Math.round(numDays)],
      );
      if (rows.length > 0) await logAccess(client, 'write', 'marketplace.product_listing', id);
      return rows[0] || null;
    });
    if (!result) return res.status(404).json({ error: 'product_listing_not_found' });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/product-listings/:id/unfeature
 */
router.post('/product-listings/:id/unfeature', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const { rows } = await client.query(
        `UPDATE marketplace.product_listing
            SET is_featured = false, featured_until = NULL, updated_at = now()
          WHERE listing_id = $1
          RETURNING listing_id, org_id, product_name, is_featured, featured_until`,
        [id],
      );
      if (rows.length > 0) await logAccess(client, 'write', 'marketplace.product_listing', id);
      return rows[0] || null;
    });
    if (!result) return res.status(404).json({ error: 'product_listing_not_found' });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * Same three routes for marketplace.service_listing (Machinery /
 * FertilizerMixingService rate-card items) — service_listing has no
 * updated_at column, unlike product_listing, so the UPDATE statements
 * below omit it.
 */
router.get('/service-listings', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { org_id: orgId, service_type: serviceType, featured } = req.query;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const params = [];
      const filters = [];
      if (orgId) { params.push(orgId); filters.push(`s.org_id = $${params.length}`); }
      if (serviceType) { params.push(serviceType); filters.push(`s.service_type = $${params.length}`); }
      if (featured === 'true') filters.push('s.is_featured AND (s.featured_until IS NULL OR s.featured_until > now())');
      const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
      const result = await client.query(
        `SELECT s.listing_id, s.org_id, o.org_name, o.org_type, s.service_key, s.service_type,
                s.description, s.unit_price, s.price_unit, s.is_active, s.is_featured, s.featured_until, s.created_at
           FROM marketplace.service_listing s
           JOIN identity.organization o ON o.org_id = s.org_id
           ${where}
          ORDER BY s.is_featured DESC, o.org_name, s.service_type`,
        params,
      );
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.post('/service-listings/:id/feature', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { days } = req.body || {};
  const numDays = days !== undefined && days !== null ? Number(days) : FEATURED_DEFAULT_DAYS;
  if (!Number.isFinite(numDays) || numDays <= 0) {
    return res.status(400).json({ error: 'invalid_days' });
  }
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const { rows } = await client.query(
        `UPDATE marketplace.service_listing
            SET is_featured = true, featured_until = now() + make_interval(days => $2::int)
          WHERE listing_id = $1
          RETURNING listing_id, org_id, service_type, is_featured, featured_until`,
        [id, Math.round(numDays)],
      );
      if (rows.length > 0) await logAccess(client, 'write', 'marketplace.service_listing', id);
      return rows[0] || null;
    });
    if (!result) return res.status(404).json({ error: 'service_listing_not_found' });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/service-listings/:id/unfeature', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const { rows } = await client.query(
        `UPDATE marketplace.service_listing
            SET is_featured = false, featured_until = NULL
          WHERE listing_id = $1
          RETURNING listing_id, org_id, service_type, is_featured, featured_until`,
        [id],
      );
      if (rows.length > 0) await logAccess(client, 'write', 'marketplace.service_listing', id);
      return rows[0] || null;
    });
    if (!result) return res.status(404).json({ error: 'service_listing_not_found' });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

// ============================================================
// Group Buy (รวมออเดอร์ประมูลร่วมของสหกรณ์) — platform-ops side. See
// src/routes/groupbuy.js for the cooperative-facing endpoints (open a
// round, join, withdraw, settle) and GROUP_BUY_ARCHITECTURE.md for the
// full design. The user explicitly decided (2026-08-25) that AgroLink
// staff pick/approve the "lead cooperative" per round rather than an
// automatic rule (e.g. largest quantity) — that decision is what makes
// this a platform-ops action instead of something the round's initiator
// or any participant can trigger themselves.
// ============================================================

/**
 * GET /admin/group-buys?status= — same aggregate shape as GET
 * /procurement/group-buys (groupbuy.js) so the two list views stay
 * visually consistent, plus this is the queue platform-ops actually works
 * from: a round sitting in 'collecting' past its closes_at (or already at
 * min_total_qty) is "ready to convert" and needs a lead org picked.
 */
router.get('/group-buys', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status } = req.query;
  if (status && !['collecting', 'converted', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: ['collecting', 'converted', 'cancelled'] });
  }

  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const { rows: gbRows } = await client.query(
        `SELECT gb.group_buy_id, gb.category, gb.product_description, gb.target_unit, gb.min_total_qty,
                gb.opens_at, gb.closes_at, gb.status, gb.lead_org_id, gb.converted_rfq_id, gb.created_at,
                io.org_name AS initiator_org_name,
                lo.org_name AS lead_org_name,
                COALESCE(SUM(p.requested_qty) FILTER (WHERE p.status = 'joined'), 0) AS total_requested_qty,
                COUNT(*) FILTER (WHERE p.status = 'joined')::int AS participant_count,
                gb.spec_id, ps.spec_code, ps.version AS spec_version, ps.name AS spec_name,
                gb.pricing_mode, gb.seller_fee_percent, gb.seller_fee_source, gb.award_strategy
           FROM procurement.group_buy gb
           JOIN identity.organization io ON io.org_id = gb.initiator_org_id
           LEFT JOIN identity.organization lo ON lo.org_id = gb.lead_org_id
           LEFT JOIN procurement.group_buy_participant p ON p.group_buy_id = gb.group_buy_id
           LEFT JOIN procurement.product_spec ps ON ps.spec_id = gb.spec_id
          WHERE ($1::text IS NULL OR gb.status = $1)
          GROUP BY gb.group_buy_id, io.org_name, lo.org_name, ps.spec_id
          ORDER BY gb.created_at DESC`,
        [status || null],
      );
      return gbRows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/group-buys/:id — detail + full participant roster (org name,
 * requested qty) so platform-ops has what it needs to pick a lead org —
 * e.g. whoever requested the largest quantity, or whoever platform-ops
 * already trusts with settlement float — without a separate lookup.
 */
router.get('/group-buys/:id', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const { rows: gbRows } = await client.query(
        `SELECT gb.*, io.org_name AS initiator_org_name, lo.org_name AS lead_org_name
           FROM procurement.group_buy gb
           JOIN identity.organization io ON io.org_id = gb.initiator_org_id
           LEFT JOIN identity.organization lo ON lo.org_id = gb.lead_org_id
          WHERE gb.group_buy_id = $1`,
        [id],
      );
      if (gbRows.length === 0) return { notFound: true };

      const { rows: participants } = await client.query(
        `SELECT p.participant_id, p.org_id, o.org_name, p.requested_qty, p.status, p.joined_at, p.withdrawn_at,
                p.delivery_address, p.delivery_province, p.contact_name, p.contact_phone, p.receiving_snapshot
           FROM procurement.group_buy_participant p
           JOIN identity.organization o ON o.org_id = p.org_id
          WHERE p.group_buy_id = $1
          ORDER BY p.requested_qty DESC`,
        [id],
      );
      const spec = gbRows[0].spec_id ? (await client.query(
        `SELECT ${SPEC_COLUMNS} FROM procurement.product_spec WHERE spec_id = $1`, [gbRows[0].spec_id],
      )).rows[0] : null;
      return { groupBuy: gbRows[0], participants, spec };
    });

    if (result.notFound) return res.status(404).json({ error: 'group_buy_not_found' });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/group-buys/:id/convert — close the round, appoint a lead
 * org, and create the RFQ+Auction pair from the pooled quantity. Reuses
 * the exact same tables POST /procurement/rfqs and POST /procurement/
 * auctions in procurement.js write to — deliberately re-implemented here
 * (rather than calling into procurement.js's route handlers, which are
 * closures bound to req/res, not exported functions) with the identical
 * shape, so everything downstream (bidding, close, contract, PO, GRN,
 * invoice, payment) behaves exactly as it does for any other RFQ/Auction.
 */
// ช่วงเวลาเปิดรับราคาที่เลือกได้ (นาที) — 5 นาที ถึง 30 วัน
const MIN_BID_MINUTES = 5;
const MAX_BID_MINUTES = 30 * 24 * 60;

router.post('/group-buys/:id/convert', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const {
    lead_org_id: leadOrgId, closes_at: closesAt, starts_at: startsAt, bid_visibility: bidVisibilityRaw,
    duration_minutes: durationRaw, approval_hours: approvalHoursRaw, spec_id: specIdRaw,
    seller_fee_percent: sellerFeeRaw, pricing_mode: pricingModeRaw, award_strategy: strategyRaw,
  } = req.body || {};
  // การจัดสรร (grant_group_buy_multi_seller.sql): single = ผู้ชนะรายเดียว (ค่าเริ่มต้น) · multi = ผู้ขายหลายราย หลายคลัง
  // ผ่านตัวคำนวณแผนจัดซื้อ (ต้องเป็นประมูลแบบปิด) · ล็อกกับรอบตอนแปลง
  const awardStrategy = strategyRaw === undefined || strategyRaw === null || strategyRaw === '' ? 'single' : strategyRaw;
  if (!['single', 'multi'].includes(awardStrategy)) return res.status(400).json({ error: 'invalid_award_strategy', valid: ['single', 'multi'] });
  // รูปแบบราคา (grant_group_buy_pricing_mode.sql): delivered = Mode B ราคาส่งถึงรายปลายทาง (ค่าเริ่มต้น)
  // split = Mode A ราคาสินค้ากลาง + ค่าขนส่งแยกรายปลายทาง · ล็อกกับรอบตอนแปลง
  const pricingMode = pricingModeRaw === undefined || pricingModeRaw === null || pricingModeRaw === '' ? 'delivered' : pricingModeRaw;
  if (!['delivered', 'split'].includes(pricingMode)) {
    return res.status(400).json({ error: 'invalid_pricing_mode', valid: ['delivered', 'split'] });
  }
  // ค่าธรรมเนียมการขายรายรอบ (grant_seller_fee.sql) — เว้นว่าง = ใช้อัตรารายหมวด/ค่าเริ่มต้น · ล็อกกับรอบตอนแปลง
  let roundFee = null;
  if (sellerFeeRaw !== undefined && sellerFeeRaw !== null && sellerFeeRaw !== '') {
    roundFee = Number(sellerFeeRaw);
    if (!Number.isFinite(roundFee) || roundFee < 0 || roundFee > 20 || Math.round(roundFee * 100) !== roundFee * 100) {
      return res.status(400).json({ error: 'invalid_seller_fee_percent', min: 0, max: 20 });
    }
  }
  // สเปกจากคลังสเปกกลาง (ไม่ระบุ = ใช้สเปกที่สหกรณ์เลือกตอนเปิดรอบ ถ้ามี) · "" หรือ null = ไม่ผูกสเปก
  const specChange = specIdRaw !== undefined;
  if (specIdRaw && !/^[0-9a-f-]{36}$/i.test(String(specIdRaw))) return res.status(400).json({ error: 'spec_not_found' });
  // เวลาที่ให้ผู้ซื้อแต่ละรายอนุมัติต้นทุนหลังปิดประมูล (grant_group_buy_approval.sql) ค่าเริ่มต้น 48 ชม.
  let approvalHours = 48;
  if (approvalHoursRaw !== undefined && approvalHoursRaw !== null && approvalHoursRaw !== '') {
    approvalHours = Number(approvalHoursRaw);
    if (!Number.isInteger(approvalHours) || approvalHours < 1 || approvalHours > 336) {
      return res.status(400).json({ error: 'invalid_approval_hours', min: 1, max: 336 });
    }
  }

  if (!leadOrgId) return res.status(400).json({ error: 'lead_org_id_required' });
  // ประกาศล่วงหน้า (grant_group_buy_fulfillment.sql): เลือกวัน-เวลาเริ่มรับราคาได้ (ไม่ระบุ = เริ่มทันที)
  // ระหว่างรอเริ่ม ผู้ขายและผู้ขนส่งเห็นประกาศ/รายชื่อผู้ซื้อ และผู้ขนส่งเสนอค่าขนส่งได้ แต่ยังเสนอราคาสินค้าไม่ได้
  let startsAtDate = new Date();
  if (startsAt) {
    startsAtDate = new Date(startsAt);
    if (Number.isNaN(startsAtDate.getTime()) || startsAtDate.getTime() < Date.now() - 5 * 60e3
      || startsAtDate.getTime() > Date.now() + 90 * 864e5) {
      return res.status(400).json({ error: 'invalid_starts_at', detail: 'ต้องไม่ใช่อดีต และไม่เกิน 90 วันข้างหน้า' });
    }
  }
  // ระยะเวลาเปิดรับราคา: เลือกเป็นนาที (duration_minutes, 5 นาที ถึง 30 วัน) → ปิดตลาด = เวลาเริ่ม + ระยะเวลา
  // หรือระบุวัน-เวลาปิดเอง (closes_at) แบบเดิม · ส่งมาทั้งคู่ใช้ duration_minutes
  let closesAtDate;
  if (durationRaw !== undefined && durationRaw !== null && durationRaw !== '') {
    const minutes = Number(durationRaw);
    if (!Number.isInteger(minutes) || minutes < MIN_BID_MINUTES || minutes > MAX_BID_MINUTES) {
      return res.status(400).json({ error: 'invalid_duration_minutes', min: MIN_BID_MINUTES, max: MAX_BID_MINUTES });
    }
    closesAtDate = new Date(startsAtDate.getTime() + minutes * 60e3);
  } else {
    closesAtDate = closesAt ? new Date(closesAt) : null;
    if (!closesAtDate || Number.isNaN(closesAtDate.getTime()) || closesAtDate.getTime() <= Date.now()) {
      return res.status(400).json({ error: 'invalid_closes_at', detail: 'must be a valid future timestamp' });
    }
  }
  if (closesAtDate.getTime() <= startsAtDate.getTime()) {
    return res.status(400).json({ error: 'closes_at_must_be_after_starts_at' });
  }
  // Sealed-bid is the recommended default for a group buy specifically —
  // suppliers competing for one large pooled order have the strongest
  // incentive to shade their price toward what they think a competitor
  // would bid, which is exactly what sealed-bid (no live price feed
  // during the auction) is meant to counter. See grant_sealed_bid_auction.
  // sql for what 'sealed' actually changes vs. the 'live' default.
  const bidVisibility = bidVisibilityRaw === undefined || bidVisibilityRaw === null ? 'sealed' : bidVisibilityRaw;
  if (!['live', 'sealed'].includes(bidVisibility)) {
    return res.status(400).json({ error: 'invalid_bid_visibility', valid: ['live', 'sealed'] });
  }
  if (awardStrategy === 'multi' && bidVisibility !== 'sealed') return res.status(400).json({ error: 'multi_seller_requires_sealed' });

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => { await client.query('BEGIN'); try { const out = await (async () => {
      const gb = await client.query(
        'SELECT * FROM procurement.group_buy WHERE group_buy_id = $1 FOR UPDATE',
        [id],
      );
      if (gb.rows.length === 0) return { notFound: true };
      if (gb.rows[0].status !== 'collecting') return { wrongStatus: gb.rows[0].status };

      const leadCheck = await client.query(
        `SELECT 1 FROM procurement.group_buy_participant WHERE group_buy_id = $1 AND org_id = $2 AND status = 'joined'`,
        [id, leadOrgId],
      );
      if (leadCheck.rows.length === 0) return { leadNotAParticipant: true };

      const { rows: totalRows } = await client.query(
        `SELECT COALESCE(SUM(requested_qty), 0) AS total_qty
           FROM procurement.group_buy_participant WHERE group_buy_id = $1 AND status = 'joined'`,
        [id],
      );
      const totalQty = Number(totalRows[0].total_qty);
      if (totalQty <= 0) return { noParticipants: true };

      // ราคาส่งถึงผู้ซื้อแต่ละราย → ทุกรายต้องมีที่อยู่จัดส่งก่อนประกาศ
      const { rows: missing } = await client.query(
        `SELECT o.org_name FROM procurement.group_buy_participant p
           JOIN identity.organization o ON o.org_id = p.org_id
          WHERE p.group_buy_id = $1 AND p.status = 'joined'
            AND (p.delivery_address IS NULL OR p.delivery_province IS NULL)`,
        [id],
      );
      if (missing.length) return { missingDelivery: missing.map((m) => m.org_name) };

      let specId = specChange ? (specIdRaw || null) : gb.rows[0].spec_id;
      let spec = null;
      if (specId) {
        spec = (await client.query(
          `SELECT spec_id, spec_code, version, name, status FROM procurement.product_spec WHERE spec_id = $1`, [specId],
        )).rows[0];
        // เปลี่ยนสเปกได้เฉพาะสเปกที่เปิดใช้ · สเปกเดิมของรอบที่ถูกเลิกใช้ภายหลังยังใช้ต่อได้ (เนื้อหาคงที่)
        const keepsOwn = spec && spec.status === 'retired' && spec.spec_id === gb.rows[0].spec_id;
        if (!spec || (spec.status !== 'active' && !keepsOwn)) return { specInvalid: true };
        specId = spec.spec_id;
      }

      const rfqRes = await client.query(
        `INSERT INTO procurement.rfq
           (requester_subject_type, requester_subject_id, title, category, description, quantity, quantity_unit)
         VALUES ('organization', $1, $2, $3, $4, $5, $6)
         RETURNING rfq_id`,
        [
          leadOrgId,
          `รวมออเดอร์ประมูลร่วม: ${gb.rows[0].product_description}`,
          gb.rows[0].category,
          `สร้างอัตโนมัติจากรอบรวมออเดอร์ ${id} — ปริมาณรวมจากสหกรณ์ที่เข้าร่วมทั้งหมด`
            + (spec ? ` · สเปก ${spec.spec_code} v${spec.version} ${spec.name}` : ''),
          totalQty,
          gb.rows[0].target_unit,
        ],
      );
      const rfqId = rfqRes.rows[0].rfq_id;

      const auctionRes = await client.query(
        `INSERT INTO procurement.auction (rfq_id, starts_at, closes_at, bid_visibility)
         VALUES ($1, $2, $3, $4)
         RETURNING auction_id, rfq_id, starts_at, closes_at, status, bid_visibility`,
        [rfqId, startsAtDate.toISOString(), closesAtDate.toISOString(), bidVisibility],
      );

      const fee = (await client.query(
        'SELECT fee_percent, source FROM procurement.resolve_seller_fee($1, $2::numeric)', [gb.rows[0].category, roundFee],
      )).rows[0];
      await client.query(
        `UPDATE procurement.group_buy
            SET status = 'converted', lead_org_id = $2, converted_rfq_id = $3,
                converted_by_subject_id = $4, award_mode = 'per_buyer', approval_hours = $5, spec_id = $6,
                seller_fee_percent = $7, seller_fee_source = $8, seller_fee_locked_at = now(),
                pricing_mode = $9, award_strategy = $10, updated_at = now()
          WHERE group_buy_id = $1`,
        [id, leadOrgId, rfqId, subjectId, approvalHours, specId, fee.fee_percent, fee.source, pricingMode, awardStrategy],
      );

      // ประมูลรวมออเดอร์ต้องแนบมาตรฐานสินค้า (grant_market_standard_all_buyers.sql) — เลือกจากคลัง/ที่ระบบแนะนำ หรือแนบไฟล์
      //   เอกสารประกอบตลาดผูกกับสหกรณ์หัวขบวน · ผู้ขายเห็นปุ่ม 📋 บนประกาศ
      const body = req.body || {};
      // eslint-disable-next-line global-require
      const MT = require('../lib/marketTerms');
      // eslint-disable-next-line global-require
      const MA = require('../lib/marketApproval');
      const std = await MT.checkRequestStandards(client, { kind: 'rfq_auction', rfq_id: rfqId }, { standardIds: body.market_standard_ids, standardFiles: body.market_standard_files });
      const mq = await MA.recordDirectOpen(client, {
        kind: 'rfq_auction', orgId: leadOrgId, rfqId, auctionId: auctionRes.rows[0].auction_id, bidVisibility,
        startsAt: auctionRes.rows[0].starts_at, closesAt: auctionRes.rows[0].closes_at,
        conditions: Array.isArray(body.market_conditions) ? body.market_conditions : undefined, standards: std,
      });

      await logAccess(client, 'write', 'procurement.group_buy', id);
      await logAccess(client, 'write', 'procurement.rfq', rfqId);
      return {
        rfqId, auction: auctionRes.rows[0], pricing_mode: pricingMode, award_strategy: awardStrategy, seller_fee: { percent: Number(fee.fee_percent), source: fee.source },
        market_request_id: mq.request_id,
      };
    })(); await client.query(out && out.auction ? 'COMMIT' : 'ROLLBACK'); return out; } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } });

    if (result.notFound) return res.status(404).json({ error: 'group_buy_not_found' });
    if (result.wrongStatus) return res.status(409).json({ error: 'group_buy_not_collecting', current_status: result.wrongStatus });
    if (result.leadNotAParticipant) return res.status(400).json({ error: 'lead_org_must_be_a_joined_participant' });
    if (result.noParticipants) return res.status(409).json({ error: 'no_joined_participants' });
    if (result.missingDelivery) {
      return res.status(409).json({ error: 'participants_missing_delivery_address', org_names: result.missingDelivery });
    }
    if (result.specInvalid) return res.status(400).json({ error: 'spec_not_active' });
    return res.status(201).json(result);
  } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
});


// ============================================================================
// คลังสเปกกลาง (procurement.product_spec — grant_collective_master_data.sql) — AgroLink ดูแล
//   GET  /admin/product-specs                  ทุกสถานะ (ล่าสุดก่อน)
//   POST /admin/product-specs                  สร้างฉบับร่าง (รหัสใหม่ = v1)
//   PUT  /admin/product-specs/:id              แก้ฉบับร่าง
//   POST /admin/product-specs/:id/new-version  คัดลอกเป็นฉบับร่างเวอร์ชันถัดไป
//   POST /admin/product-specs/:id/activate     เปิดใช้ (เวอร์ชันที่เปิดใช้อยู่ของรหัสเดียวกันถูกเลิกใช้)
//   POST /admin/product-specs/:id/retire       เลิกใช้
// เวอร์ชันที่เปิดใช้แล้วแก้เนื้อหาไม่ได้ (trigger product_spec_guard)
// ============================================================================
const SPEC_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const specParams = (v) => [v.name, v.category, v.unit, v.packSize, v.standardReference, v.description, JSON.stringify(v.parameters),
  v.priceAdjustment ? JSON.stringify(v.priceAdjustment) : null];

router.get('/product-specs', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => (await client.query(
      `SELECT ${SPEC_COLUMNS},
              (SELECT count(*)::int FROM procurement.group_buy gb WHERE gb.spec_id = s.spec_id) AS group_buy_count
         FROM procurement.product_spec s ORDER BY spec_code, version DESC`,
    )).rows);
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.post('/product-specs', async (req, res, next) => {
  const { subjectId } = req.subject;
  const v = readSpec(req.body);
  if (v.error) return res.status(400).json(v);
  try {
    const row = await withSessionContext('platform', subjectId, async (client) => {
      const exists = (await client.query('SELECT 1 FROM procurement.product_spec WHERE spec_code = $1', [v.value.specCode])).rows[0];
      if (exists) return { duplicate: true };
      const { rows } = await client.query(
        `INSERT INTO procurement.product_spec
           (spec_code, version, name, category, unit, pack_size, standard_reference, description, parameters, price_adjustment,
            created_by_subject_id)
         VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10) RETURNING ${SPEC_COLUMNS}`,
        [v.value.specCode, ...specParams(v.value), subjectId],
      );
      await logAccess(client, 'write', 'procurement.product_spec', rows[0].spec_id);
      return rows[0];
    });
    if (row.duplicate) return res.status(409).json({ error: 'spec_code_exists', detail: 'ใช้ "ออกเวอร์ชันใหม่" จากสเปกเดิม' });
    return res.status(201).json(row);
  } catch (err) {
    return next(err);
  }
});

router.put('/product-specs/:id', async (req, res, next) => {
  const { subjectId } = req.subject;
  if (!SPEC_UUID.test(req.params.id)) return res.status(404).json({ error: 'spec_not_found' });
  try {
    const row = await withSessionContext('platform', subjectId, async (client) => {
      const cur = (await client.query(
        'SELECT spec_code, status FROM procurement.product_spec WHERE spec_id = $1 FOR UPDATE', [req.params.id],
      )).rows[0];
      if (!cur) return { notFound: true };
      if (cur.status !== 'draft') return { immutable: true };
      // รหัสสเปกเปลี่ยนไม่ได้ — ใช้ของเดิมเสมอ
      const v = readSpec({ ...req.body, spec_code: cur.spec_code });
      if (v.error) return { invalid: v };
      const { rows } = await client.query(
        `UPDATE procurement.product_spec
            SET name = $2, category = $3, unit = $4, pack_size = $5, standard_reference = $6, description = $7, parameters = $8::jsonb,
                price_adjustment = $9::jsonb
          WHERE spec_id = $1 RETURNING ${SPEC_COLUMNS}`,
        [req.params.id, ...specParams(v.value)],
      );
      await logAccess(client, 'write', 'procurement.product_spec', req.params.id);
      return rows[0];
    });
    if (row.notFound) return res.status(404).json({ error: 'spec_not_found' });
    if (row.immutable) return res.status(409).json({ error: 'spec_version_immutable', detail: 'ออกเวอร์ชันใหม่เพื่อแก้ไข' });
    if (row.invalid) return res.status(400).json(row.invalid);
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

router.post('/product-specs/:id/new-version', async (req, res, next) => {
  const { subjectId } = req.subject;
  if (!SPEC_UUID.test(req.params.id)) return res.status(404).json({ error: 'spec_not_found' });
  try {
    const row = await withSessionContext('platform', subjectId, async (client) => {
      const cur = (await client.query('SELECT spec_code FROM procurement.product_spec WHERE spec_id = $1', [req.params.id])).rows[0];
      if (!cur) return { notFound: true };
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`product_spec:${cur.spec_code}`]);
      const draft = (await client.query(
        `SELECT spec_id FROM procurement.product_spec WHERE spec_code = $1 AND status = 'draft'`, [cur.spec_code],
      )).rows[0];
      if (draft) return { draftExists: draft.spec_id };
      const { rows } = await client.query(
        `INSERT INTO procurement.product_spec
           (spec_code, version, name, category, unit, pack_size, standard_reference, description, parameters, price_adjustment,
            created_by_subject_id)
         SELECT spec_code, (SELECT max(version) + 1 FROM procurement.product_spec WHERE spec_code = s.spec_code),
                name, category, unit, pack_size, standard_reference, description, parameters, price_adjustment, $2
           FROM procurement.product_spec s WHERE spec_id = $1
         RETURNING ${SPEC_COLUMNS}`, [req.params.id, subjectId],
      );
      await logAccess(client, 'write', 'procurement.product_spec', rows[0].spec_id);
      return rows[0];
    });
    if (row.notFound) return res.status(404).json({ error: 'spec_not_found' });
    if (row.draftExists) return res.status(409).json({ error: 'spec_draft_exists', spec_id: row.draftExists });
    return res.status(201).json(row);
  } catch (err) {
    return next(err);
  }
});

router.post('/product-specs/:id/activate', async (req, res, next) => {
  const { subjectId } = req.subject;
  if (!SPEC_UUID.test(req.params.id)) return res.status(404).json({ error: 'spec_not_found' });
  try {
    const row = await withSessionContext('platform', subjectId, async (client) => {
      const cur = (await client.query(
        'SELECT spec_code, status, parameters FROM procurement.product_spec WHERE spec_id = $1 FOR UPDATE', [req.params.id],
      )).rows[0];
      if (!cur) return { notFound: true };
      if (cur.status !== 'draft') return { wrongStatus: cur.status };
      if (!Array.isArray(cur.parameters) || !cur.parameters.length) return { noParameters: true };
      await client.query(
        `UPDATE procurement.product_spec SET status = 'retired', retired_at = now()
          WHERE spec_code = $1 AND status = 'active'`, [cur.spec_code],
      );
      const { rows } = await client.query(
        `UPDATE procurement.product_spec SET status = 'active', activated_at = now()
          WHERE spec_id = $1 RETURNING ${SPEC_COLUMNS}`, [req.params.id],
      );
      await logAccess(client, 'write', 'procurement.product_spec', req.params.id);
      return rows[0];
    });
    if (row.notFound) return res.status(404).json({ error: 'spec_not_found' });
    if (row.wrongStatus) return res.status(409).json({ error: 'spec_not_draft', current_status: row.wrongStatus });
    if (row.noParameters) return res.status(409).json({ error: 'spec_parameters_required' });
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

router.post('/product-specs/:id/retire', async (req, res, next) => {
  const { subjectId } = req.subject;
  if (!SPEC_UUID.test(req.params.id)) return res.status(404).json({ error: 'spec_not_found' });
  try {
    const row = await withSessionContext('platform', subjectId, async (client) => {
      const { rows } = await client.query(
        `UPDATE procurement.product_spec SET status = 'retired', retired_at = now()
          WHERE spec_id = $1 AND status = 'active' RETURNING ${SPEC_COLUMNS}`, [req.params.id],
      );
      if (rows[0]) await logAccess(client, 'write', 'procurement.product_spec', req.params.id);
      return rows[0] || null;
    });
    if (!row) return res.status(409).json({ error: 'spec_not_active' });
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});


// ============================================================================
// ค่าธรรมเนียมการขายจากผู้ขาย — ประมูลรวมออเดอร์ (grant_seller_fee.sql, ข้อตัดสินใจที่ 7)
//   GET  /admin/seller-fees/settings                อัตรา (ค่าเริ่มต้น + รายหมวด) + วิธีชำระ
//   PUT  /admin/seller-fees/rates/:scope            { fee_percent (null = ลบอัตรารายหมวด), note } scope = default | <หมวด>
//   PUT  /admin/seller-fees/config                  { payment_instructions, due_days }
//   GET  /admin/seller-fees/charges?status=         ยอดค่าธรรมเนียมทั้งหมด
//   POST /admin/seller-fees/charges/:id/confirm     ยืนยันรับเงิน (ผู้ขายแจ้งโอนแล้ว)
//   POST /admin/seller-fees/charges/:id/reject      ไม่พบยอดโอน → กลับเป็นรอชำระ { note }
//   POST /admin/seller-fees/charges/:id/waive       ยกเว้น { note }
// ============================================================================
const SELLER_FEE_CATEGORIES = ['input_product', 'produce', 'processed_good', 'machinery_service', 'other'];

router.get('/seller-fees/settings', async (req, res, next) => {
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (client) => ({
      rates: (await client.query(
        'SELECT scope, fee_percent, note, updated_at FROM procurement.seller_fee_rate ORDER BY scope',
      )).rows,
      config: (await client.query('SELECT payment_instructions, due_days, updated_at FROM procurement.seller_fee_config WHERE id')).rows[0],
      categories: SELLER_FEE_CATEGORIES,
    }));
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

router.put('/seller-fees/rates/:scope', async (req, res, next) => {
  const raw = String(req.params.scope || '');
  const scope = raw === 'default' ? 'default' : (SELLER_FEE_CATEGORIES.includes(raw) ? `category:${raw}` : null);
  if (!scope) return res.status(404).json({ error: 'fee_scope_not_found', valid: ['default', ...SELLER_FEE_CATEGORIES] });
  const b = req.body || {};
  const remove = b.fee_percent === null || b.fee_percent === '';
  const pct = Number(b.fee_percent);
  if (remove && scope === 'default') return res.status(400).json({ error: 'default_rate_required' });
  if (!remove && (!Number.isFinite(pct) || pct < 0 || pct > 20 || Math.round(pct * 100) !== pct * 100)) {
    return res.status(400).json({ error: 'invalid_seller_fee_percent', min: 0, max: 20 });
  }
  const note = b.note ? String(b.note).trim().slice(0, 500) : null;
  try {
    const row = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      if (remove) {
        await client.query('DELETE FROM procurement.seller_fee_rate WHERE scope = $1', [scope]);
        await logAccess(client, 'write', 'procurement.seller_fee_rate', null);
        return { scope, removed: true };
      }
      const r = (await client.query(
        `INSERT INTO procurement.seller_fee_rate (scope, fee_percent, note, updated_at, updated_by_subject_id)
         VALUES ($1, $2, $3, now(), $4)
         ON CONFLICT (scope) DO UPDATE SET fee_percent = EXCLUDED.fee_percent, note = EXCLUDED.note,
           updated_at = now(), updated_by_subject_id = EXCLUDED.updated_by_subject_id
         RETURNING scope, fee_percent, note, updated_at`, [scope, pct, note, req.subject.subjectId || null],
      )).rows[0];
      await logAccess(client, 'write', 'procurement.seller_fee_rate', null);
      return r;
    });
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

router.put('/seller-fees/config', async (req, res, next) => {
  const b = req.body || {};
  const instructions = b.payment_instructions ? String(b.payment_instructions).trim() : null;
  const days = b.due_days === undefined ? 15 : Number(b.due_days);
  if (instructions && instructions.length > 1000) return res.status(400).json({ error: 'invalid_payment_instructions' });
  if (!Number.isInteger(days) || days < 1 || days > 90) return res.status(400).json({ error: 'invalid_due_days', min: 1, max: 90 });
  try {
    const row = await withSessionContext('platform', req.subject.subjectId, async (client) => (await client.query(
      `UPDATE procurement.seller_fee_config SET payment_instructions = $1, due_days = $2, updated_at = now() WHERE id
       RETURNING payment_instructions, due_days, updated_at`, [instructions, days],
    )).rows[0]);
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

router.get('/seller-fees/charges', async (req, res, next) => {
  const status = req.query.status ? String(req.query.status) : null;
  if (status && !['due', 'reported', 'paid', 'waived'].includes(status)) return res.status(400).json({ error: 'invalid_status' });
  try {
    const rows = await withSessionContext('platform', req.subject.subjectId, async (client) => (await client.query(
      `SELECT c.charge_id, c.charge_no, c.group_buy_id, gb.product_description, c.invoice_id, inv.invoice_no,
              c.seller_org_id, o.org_name AS seller_name, c.base_amount, c.fee_percent, c.fee_amount, c.status, c.settled_via,
              to_char(c.due_date, 'YYYY-MM-DD') AS due_date, to_char(c.paid_on, 'YYYY-MM-DD') AS paid_on, c.bank_ref,
              c.evidence_url, c.report_note, c.reported_at, c.decided_at, c.decision_note, c.created_at
         FROM procurement.seller_fee_charge c
         JOIN procurement.group_buy gb ON gb.group_buy_id = c.group_buy_id
         JOIN procurement.invoice inv ON inv.invoice_id = c.invoice_id
         JOIN identity.organization o ON o.org_id = c.seller_org_id
        WHERE ($1::text IS NULL OR c.status = $1)
        ORDER BY CASE c.status WHEN 'reported' THEN 0 WHEN 'due' THEN 1 ELSE 2 END, c.due_date, c.created_at DESC
        LIMIT 500`, [status],
    )).rows);
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

async function decideSellerFee(req, res, next, action, table = 'seller_fee_charge') {
  const { id } = req.params;
  const note = req.body && req.body.note ? String(req.body.note).trim().slice(0, 500) : null;
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return res.status(404).json({ error: 'charge_not_found' });
  if ((action === 'waive' || action === 'reject') && !note) return res.status(400).json({ error: 'note_required' });
  const from = { confirm: ['reported', 'due'], reject: ['reported'], waive: ['due', 'reported'] }[action];
  const to = { confirm: 'paid', reject: 'due', waive: 'waived' }[action];
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      const c = (await client.query(`SELECT status FROM procurement.${table} WHERE charge_id = $1 FOR UPDATE`, [id])).rows[0];
      if (!c) return { notFound: true };
      if (!from.includes(c.status)) return { wrong: c.status };
      const r = (await client.query(
        `UPDATE procurement.${table}
            SET status = $2, decided_at = now(), decided_by_subject_id = $3, decision_note = $4,
                settled_via = CASE WHEN $2 = 'paid' THEN 'transfer' ELSE settled_via END
          WHERE charge_id = $1 RETURNING charge_id, charge_no, status`, [id, to, req.subject.subjectId || null, note],
      )).rows[0];
      await logAccess(client, 'write', `procurement.${table}`, id);
      return r;
    });
    if (out.notFound) return res.status(404).json({ error: 'charge_not_found' });
    if (out.wrong) return res.status(409).json({ error: 'charge_status_conflict', current_status: out.wrong });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
}
router.post('/seller-fees/charges/:id/confirm', (req, res, next) => decideSellerFee(req, res, next, 'confirm'));
router.post('/seller-fees/charges/:id/reject', (req, res, next) => decideSellerFee(req, res, next, 'reject'));
router.post('/seller-fees/charges/:id/waive', (req, res, next) => decideSellerFee(req, res, next, 'waive'));

// ค่าธรรมเนียมขนส่งจากผู้ขนส่ง (grant_platform_fee_auto.sql) — หักอัตโนมัติเมื่อผู้ขายจ่ายค่าขนส่งผ่าน ledger
//   GET  /admin/transport-fees/charges?status=   · POST …/:id/confirm | reject { note } | waive { note }
router.get('/transport-fees/charges', async (req, res, next) => {
  const status = req.query.status ? String(req.query.status) : null;
  if (status && !['due', 'reported', 'paid', 'waived'].includes(status)) return res.status(400).json({ error: 'invalid_status' });
  try {
    const rows = await withSessionContext('platform', req.subject.subjectId, async (client) => (await client.query(
      `SELECT c.charge_id, c.charge_no, c.booking_id, c.group_buy_id, c.job_id, j.job_no,
              COALESCE(gb.product_description, 'งานเรียกรถ ' || j.job_no || ' · ' || j.cargo_desc, to_jsonb(c)->>'source_text') AS product_description, c.carrier_org_id,
              o.org_name AS carrier_name, COALESCE(s.org_name, ro.org_name, rf.full_name) AS seller_name, c.base_amount, c.fee_percent, c.fee_amount, c.status,
              c.settled_via, to_char(c.due_date, 'YYYY-MM-DD') AS due_date, to_char(c.paid_on, 'YYYY-MM-DD') AS paid_on,
              c.bank_ref, c.evidence_url, c.report_note, c.reported_at, c.decided_at, c.decision_note, c.created_at,
              bk.payment_method AS booking_payment_method
         FROM procurement.transport_fee_charge c
         LEFT JOIN procurement.group_buy gb ON gb.group_buy_id = c.group_buy_id
         LEFT JOIN procurement.transport_booking bk ON bk.booking_id = c.booking_id
         LEFT JOIN procurement.transport_job j ON j.job_id = c.job_id
         LEFT JOIN identity.organization ro ON ro.org_id = j.requester_org_id
         LEFT JOIN identity.farmer rf ON rf.farmer_id = j.requester_farmer_id
         JOIN identity.organization o ON o.org_id = c.carrier_org_id
         LEFT JOIN identity.organization s ON s.org_id = bk.seller_org_id
        WHERE ($1::text IS NULL OR c.status = $1)
        ORDER BY CASE c.status WHEN 'reported' THEN 0 WHEN 'due' THEN 1 ELSE 2 END, c.due_date, c.created_at DESC
        LIMIT 500`, [status],
    )).rows);
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});
router.post('/transport-fees/charges/:id/confirm', (req, res, next) => decideSellerFee(req, res, next, 'confirm', 'transport_fee_charge'));
router.post('/transport-fees/charges/:id/reject', (req, res, next) => decideSellerFee(req, res, next, 'reject', 'transport_fee_charge'));
router.post('/transport-fees/charges/:id/waive', (req, res, next) => decideSellerFee(req, res, next, 'waive', 'transport_fee_charge'));

// ค่าสมาชิกผู้ขนส่ง รายคัน แยกประเภทรถ (grant_carrier_membership.sql) — ปิดไว้ช่วงนำร่อง (required = false)
//   GET  /admin/carrier-membership                        ตั้งค่า + อัตรารายคัน + ผู้ให้บริการขนส่ง (รถ/ชำระแล้ว) + แจ้งโอน
//   PUT  /admin/carrier-membership/config                 { required, entry_required?, entry_from? (YYYY-MM-DD), grace_days, payment_instructions,
//                                                           rates: { pickup|6w|10w|trailer: { monthly_fee, yearly_fee } } }
//   PUT  /admin/carrier-membership/orgs/:orgId            { waived?, status? (active|suspended), note? }
//   PUT  /admin/carrier-membership/vehicles/:vehicleId    { paid_until? (YYYY-MM-DD | null), plan?, entry_paid? (true = จ่ายแล้ว/ยกเว้นให้) } ตั้งเอง
//   POST /admin/carrier-membership/payments/:id/confirm   ยืนยันรับเงิน → ต่ออายุรถแต่ละคัน · /reject { note }
const WHEEL_CLASSES = ['motorcycle', 'car', 'suv', 'pickup', '6w', '10w', 'trailer'];
router.get('/carrier-membership', async (req, res, next) => {
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      const config = (await client.query(`SELECT *, to_char(entry_from, 'YYYY-MM-DD') AS entry_from FROM procurement.carrier_membership_config WHERE id`)).rows[0];
      const rates = (await client.query(
        `SELECT wheel_class, monthly_fee, yearly_fee, regular_monthly_fee, regular_yearly_fee, entry_fee, regular_entry_fee FROM procurement.carrier_membership_rate
          ORDER BY array_position(ARRAY['motorcycle','car','suv','pickup','6w','10w','trailer'], wheel_class)`,
      )).rows;
      const carriers = (await client.query(
        `SELECT o.org_id, o.org_name, o.kyb_status, COALESCE(m.waived, false) AS waived, COALESCE(m.status, 'active') AS status, m.note,
                procurement.transport_member_status(o.org_id) AS member_status,
                COALESCE((SELECT json_agg(json_build_object('carrier_vehicle_id', v.carrier_vehicle_id, 'license_plate', v.license_plate,
                          'wheel_class', v.wheel_class, 'truck_tier', logistics.truck_tier(v.carrier_vehicle_id), 'paid_until', to_char(vm.paid_until, 'YYYY-MM-DD'),
                          'entry_due', procurement.vehicle_entry_due(v.carrier_vehicle_id), 'entry_paid_on', to_char(vm.entry_paid_on, 'YYYY-MM-DD'), 'covered', procurement.vehicle_membership_ok(v.carrier_vehicle_id)) ORDER BY v.license_plate)
                    FROM logistics.carrier_vehicle v
                    LEFT JOIN procurement.carrier_vehicle_membership vm ON vm.carrier_vehicle_id = v.carrier_vehicle_id
                   WHERE v.org_id = o.org_id AND v.status = 'active'), '[]') AS vehicles
           FROM identity.organization o
           JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'Logistics' AND r.status = 'Verified'
           LEFT JOIN procurement.carrier_membership m ON m.org_id = o.org_id
          ORDER BY o.org_name LIMIT 500`,
      )).rows;
      const payments = (await client.query(
        `SELECT p.payment_id, p.payment_no, p.org_id, o.org_name, p.plan, p.periods, p.amount, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on,
                p.bank_ref, p.evidence_url, p.note, p.status, p.decision_note, p.created_at,
                COALESCE((SELECT json_agg(json_build_object('license_plate', pv.license_plate, 'wheel_class', pv.wheel_class, 'truck_tier', pv.truck_tier,
                          'unit_fee', pv.unit_fee, 'amount', pv.amount, 'entry_amount', pv.entry_amount, 'period_to', to_char(pv.period_to, 'YYYY-MM-DD')) ORDER BY pv.license_plate)
                    FROM procurement.carrier_membership_payment_vehicle pv WHERE pv.payment_id = p.payment_id), '[]') AS vehicles
           FROM procurement.carrier_membership_payment p JOIN identity.organization o ON o.org_id = p.org_id
          ORDER BY CASE p.status WHEN 'reported' THEN 0 ELSE 1 END, p.created_at DESC LIMIT 200`,
      )).rows;
      return { config, rates, carriers, payments };
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

router.put('/carrier-membership/config', async (req, res, next) => {
  const b = req.body || {};
  const grace = b.grace_days === undefined || b.grace_days === null || b.grace_days === '' ? 7 : Number(b.grace_days);
  const required = b.required === true;
  const instructions = b.payment_instructions ? String(b.payment_instructions).trim().slice(0, 1000) : null;
  if (!Number.isInteger(grace) || grace < 0 || grace > 60) return res.status(400).json({ error: 'invalid_grace_days', min: 0, max: 60 });
  // ค่าแรกเข้า (grant_transport_membership_tm1.sql): ไม่ส่งมา = คงเดิม · เปิดครั้งแรกไม่ระบุวัน = เริ่มวันนี้
  const entry = typeof b.entry_required === 'boolean' ? b.entry_required : null;
  const entryFrom = b.entry_from ? String(b.entry_from) : null;
  if (entryFrom && (!/^\d{4}-\d{2}-\d{2}$/.test(entryFrom) || Number.isNaN(Date.parse(entryFrom)))) return res.status(400).json({ error: 'invalid_entry_from' });
  const rates = b.rates && typeof b.rates === 'object' ? b.rates : null;
  const fee = (v) => (v === undefined || v === null || v === '' ? 0 : Number(v));
  if (rates) {
    for (const [k, r] of Object.entries(rates)) {
      if (!WHEEL_CLASSES.includes(k)) return res.status(400).json({ error: 'invalid_wheel_class', valid: WHEEL_CLASSES });
      if (![fee(r && r.monthly_fee), fee(r && r.yearly_fee)].every((v) => Number.isFinite(v) && v >= 0 && v <= 1e7)) {
        return res.status(400).json({ error: 'invalid_fee', wheel_class: k });
      }
    }
  }
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      await client.query('BEGIN');
      try {
        if (rates) {
          for (const [k, r] of Object.entries(rates)) {
            // eslint-disable-next-line no-await-in-loop
            await client.query(
              'UPDATE procurement.carrier_membership_rate SET monthly_fee = $2, yearly_fee = $3, updated_at = now() WHERE wheel_class = $1',
              [k, fee(r.monthly_fee), fee(r.yearly_fee)],
            );
          }
        }
        // เปิดบังคับต้องตั้งอัตราอย่างน้อย 1 ประเภท (ประเภทที่เป็น 0 ทั้งสองแผน = ฟรี)
        const anyFee = (await client.query('SELECT bool_or(GREATEST(monthly_fee, yearly_fee, regular_monthly_fee, regular_yearly_fee) > 0) AS ok FROM procurement.carrier_membership_rate')).rows[0].ok;
        if (required && !anyFee) { await client.query('ROLLBACK'); return { noFee: true }; }
        if (entry && !(await client.query('SELECT bool_or(GREATEST(entry_fee, regular_entry_fee) > 0) AS ok FROM procurement.carrier_membership_rate')).rows[0].ok) { await client.query('ROLLBACK'); return { noEntry: true }; }
        const cfg = (await client.query(
          `UPDATE procurement.carrier_membership_config SET required = $1, grace_days = $2, payment_instructions = $3, updated_at = now(), entry_required = COALESCE($4, entry_required),
                  entry_from = COALESCE($5::date, entry_from, CASE WHEN $4 THEN (now() AT TIME ZONE 'Asia/Bangkok')::date END)
            WHERE id RETURNING *, to_char(entry_from, 'YYYY-MM-DD') AS entry_from`, [required, grace, instructions, entry, entryFrom],
        )).rows[0];
        await client.query('COMMIT');
        await logAccess(client, 'write', 'procurement.carrier_membership_config', null);
        const list = (await client.query(
          `SELECT wheel_class, monthly_fee, yearly_fee FROM procurement.carrier_membership_rate
            ORDER BY array_position(ARRAY['motorcycle','car','suv','pickup','6w','10w','trailer'], wheel_class)`,
        )).rows;
        return { ...cfg, rates: list };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    });
    if (out.noFee) return res.status(400).json({ error: 'membership_fee_required' });
    if (out.noEntry) return res.status(400).json({ error: 'entry_fee_required' });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

router.put('/carrier-membership/orgs/:orgId', async (req, res, next) => {
  const { orgId } = req.params;
  const b = req.body || {};
  if (!/^[0-9a-f-]{36}$/i.test(String(orgId))) return res.status(404).json({ error: 'carrier_not_found' });
  if (b.status !== undefined && !['active', 'suspended'].includes(b.status)) return res.status(400).json({ error: 'invalid_status' });
  if (b.waived !== undefined && typeof b.waived !== 'boolean') return res.status(400).json({ error: 'invalid_waived' });
  const note = b.note ? String(b.note).trim().slice(0, 500) : null;
  if ((b.status === 'suspended' || b.waived === true) && !note) return res.status(400).json({ error: 'note_required' });
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      const ok = (await client.query('SELECT procurement.is_transport_provider($1) AS ok', [orgId])).rows[0].ok;
      if (!ok) return { notFound: true };
      const r = (await client.query(
        `INSERT INTO procurement.carrier_membership (org_id, waived, status, note)
         VALUES ($1, COALESCE($2, false), COALESCE($3, 'active'), $4)
         ON CONFLICT (org_id) DO UPDATE
           SET waived = COALESCE($2, procurement.carrier_membership.waived),
               status = COALESCE($3, procurement.carrier_membership.status),
               note = COALESCE($4, procurement.carrier_membership.note), updated_at = now()
         RETURNING org_id, waived, status, note`,
        [orgId, b.waived === undefined ? null : b.waived, b.status || null, note],
      )).rows[0];
      r.member_status = (await client.query('SELECT procurement.transport_member_status($1) AS s', [orgId])).rows[0].s;
      await logAccess(client, 'write', 'procurement.carrier_membership', orgId);
      return r;
    });
    if (out.notFound) return res.status(404).json({ error: 'carrier_not_found' });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

router.put('/carrier-membership/vehicles/:vehicleId', async (req, res, next) => {
  const { vehicleId } = req.params;
  const b = req.body || {};
  if (!/^[0-9a-f-]{36}$/i.test(String(vehicleId))) return res.status(404).json({ error: 'vehicle_not_found' });
  const entryOnly = typeof b.entry_paid === 'boolean' && b.paid_until === undefined;
  if (!entryOnly && b.paid_until !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.paid_until || ''))) return res.status(400).json({ error: 'invalid_paid_until' });
  if (b.plan !== undefined && !['monthly', 'yearly'].includes(b.plan)) return res.status(400).json({ error: 'invalid_plan' });
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      const v = (await client.query('SELECT org_id FROM logistics.carrier_vehicle WHERE carrier_vehicle_id = $1', [vehicleId])).rows[0];
      if (!v) return { notFound: true };
      if (typeof b.entry_paid === 'boolean') {
        await client.query(
          `INSERT INTO procurement.carrier_vehicle_membership (carrier_vehicle_id, org_id, entry_paid_on) VALUES ($1, $2, CASE WHEN $3 THEN (now() AT TIME ZONE 'Asia/Bangkok')::date END)
           ON CONFLICT (carrier_vehicle_id) DO UPDATE SET entry_paid_on = CASE WHEN $3 THEN COALESCE(procurement.carrier_vehicle_membership.entry_paid_on, EXCLUDED.entry_paid_on) END, updated_at = now()`, [vehicleId, v.org_id, b.entry_paid]);
      }
      const r = entryOnly ? { carrier_vehicle_id: vehicleId, entry_paid: b.entry_paid } : (await client.query(
        `INSERT INTO procurement.carrier_vehicle_membership (carrier_vehicle_id, org_id, plan, paid_until)
         VALUES ($1, $2, COALESCE($3, 'monthly'), $4::date)
         ON CONFLICT (carrier_vehicle_id) DO UPDATE
           SET paid_until = $4::date, plan = COALESCE($3, procurement.carrier_vehicle_membership.plan), updated_at = now()
         RETURNING carrier_vehicle_id, plan, to_char(paid_until, 'YYYY-MM-DD') AS paid_until`,
        [vehicleId, v.org_id, b.plan || null, b.paid_until],
      )).rows[0];
      r.covered = (await client.query('SELECT procurement.vehicle_membership_ok($1) AS ok', [vehicleId])).rows[0].ok;
      await logAccess(client, 'write', 'procurement.carrier_vehicle_membership', vehicleId);
      return r;
    });
    if (out.notFound) return res.status(404).json({ error: 'vehicle_not_found' });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

async function decideMembershipPayment(req, res, next, action) {
  const { id } = req.params;
  const note = req.body && req.body.note ? String(req.body.note).trim().slice(0, 500) : null;
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return res.status(404).json({ error: 'payment_not_found' });
  if (action === 'reject' && !note) return res.status(400).json({ error: 'note_required' });
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      if (action === 'confirm') {
        try {
          const r = (await client.query('SELECT procurement.confirm_carrier_membership_payment($1, $2, $3) AS r', [id, req.subject.subjectId || null, note])).rows[0].r;
          await logAccess(client, 'write', 'procurement.carrier_membership_payment', id);
          return r;
        } catch (err) {
          if (/payment_not_found/.test(err.message)) return { notFound: true };
          if (/payment_status_conflict/.test(err.message)) return { conflict: true };
          throw err;
        }
      }
      const r = (await client.query(
        `UPDATE procurement.carrier_membership_payment
            SET status = 'rejected', decided_at = now(), decided_by_subject_id = $2, decision_note = $3
          WHERE payment_id = $1 AND status = 'reported' RETURNING payment_id, status`, [id, req.subject.subjectId || null, note],
      )).rows[0];
      if (!r) {
        const exists = (await client.query('SELECT 1 FROM procurement.carrier_membership_payment WHERE payment_id = $1', [id])).rows.length;
        return exists ? { conflict: true } : { notFound: true };
      }
      await logAccess(client, 'write', 'procurement.carrier_membership_payment', id);
      return r;
    });
    if (out.notFound) return res.status(404).json({ error: 'payment_not_found' });
    if (out.conflict) return res.status(409).json({ error: 'payment_status_conflict' });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
}
router.post('/carrier-membership/payments/:id/confirm', (req, res, next) => decideMembershipPayment(req, res, next, 'confirm'));
router.post('/carrier-membership/payments/:id/reject', (req, res, next) => decideMembershipPayment(req, res, next, 'reject'));

// ============================================================================
// ข้อโต้แย้งการตรวจรับ + เคลม + คะแนนความเป็นธรรม (grant_group_buy_dispute.sql, ระยะ 2 ส่วน B)
//   GET  /admin/quality-disputes?status=          ข้อพิพาท (ค่าเริ่มต้น: escalated ก่อน)
//   POST /admin/quality-disputes/:id/decide       ชี้ขาด { unit_price, quantity, return_quantity?, note } → ผลการตรวจรับสิ้นสุด
//   GET  /admin/quality-claims?status=            เคลม
//   POST /admin/quality-claims/:id/decide         ชี้ขาด { amount (0 = ไม่มีมูล), note }
//   GET  /admin/fairness                          คะแนนความเป็นธรรมของผู้ขาย/ผู้ซื้อที่มีการตรวจรับแล้ว
// ============================================================================
const QD = require('../lib/groupBuyDispute');

router.get('/quality-disputes', async (req, res, next) => {
  const status = req.query.status ? String(req.query.status) : null;
  try {
    const rows = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      const list = (await client.query(
        `SELECT d.*, dn.delivery_note_no, dn.product_description, dn.quantity_unit, b.org_name AS buyer_name, s.org_name AS seller_name,
                qs.status AS settlement_status, qs.quality_class, qs.unit_price, qs.ordered_quantity, qs.payable_quantity,
                qs.adjusted_unit_price, qs.adjusted_amount, qs.deduction_percent
           FROM procurement.quality_dispute d
           JOIN procurement.group_buy_delivery_note dn ON dn.delivery_note_id = d.delivery_note_id
           JOIN identity.organization b ON b.org_id = dn.buyer_org_id
           JOIN identity.organization s ON s.org_id = dn.seller_org_id
           LEFT JOIN procurement.quality_settlement qs ON qs.delivery_note_id = d.delivery_note_id
          WHERE ($1::text IS NULL OR d.status = $1)
          ORDER BY CASE d.status WHEN 'escalated' THEN 0 WHEN 'open' THEN 1 WHEN 'lab_pending' THEN 2 ELSE 3 END, d.due_at
          LIMIT 300`, [status],
      )).rows;
      for (const d of list) {
        // eslint-disable-next-line no-await-in-loop
        d.events = (await QD.disputeView(client, d.delivery_note_id)).events;
      }
      return list;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.post('/quality-disputes/:id/decide', async (req, res, next) => {
  const { id } = req.params;
  const b = req.body || {};
  const note = b.note ? String(b.note).trim().slice(0, 1000) : '';
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return res.status(404).json({ error: 'dispute_not_found' });
  if (note.length < 5) return res.status(400).json({ error: 'note_required' });
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      await client.query('BEGIN');
      try {
        const r0 = await decideDispute(client);
        if (r0.notFound || r0.error) await client.query('ROLLBACK'); else await client.query('COMMIT');
        return r0;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      }
    });
    if (out.notFound) return res.status(404).json({ error: 'dispute_not_found' });
    if (out.error) return res.status(out.status || 409).json(out.body || { error: out.error });
    return res.json(out.settlement);
  } catch (err) {
    return next(err);
  }

  async function decideDispute(client) {
      const d = (await client.query('SELECT * FROM procurement.quality_dispute WHERE dispute_id = $1 FOR UPDATE', [id])).rows[0];
      if (!d) return { notFound: true };
      if (d.status === 'resolved') return { error: 'dispute_resolved' };
      await client.query('UPDATE procurement.quality_dispute SET admin_note = $2 WHERE dispute_id = $1', [id, note]);
      await client.query(
        `INSERT INTO procurement.quality_dispute_event (dispute_id, side, kind, message, unit_price, quantity, return_quantity)
         VALUES ($1, 'admin', 'admin_decision', $2, $3, $4, $5)`,
        [id, note, Number(b.unit_price), Number(b.quantity), Number(b.return_quantity || 0)],
      );
      const r = await QD.applyOutcome(client, d.delivery_note_id, {
        unitPrice: b.unit_price, quantity: b.quantity, returnQuantity: b.return_quantity || 0, how: 'admin_decision',
        resolution: 'admin_decision', side: 'admin', message: `ทีมงาน AgroLink ชี้ขาด: ${note}`,
      });
      if (r.error) return { error: r.error, status: 400, body: r };
      await logAccess(client, 'write', 'procurement.quality_dispute', id);
      return { settlement: r.settlement };
  }
});

router.get('/quality-claims', async (req, res, next) => {
  const status = req.query.status ? String(req.query.status) : null;
  try {
    const rows = await withSessionContext('platform', req.subject.subjectId, async (client) => (await client.query(
      `SELECT ${QD.CLAIM_COLS}, dn.delivery_note_no, dn.product_description, b.org_name AS buyer_name, s.org_name AS seller_name,
              qs.adjusted_amount AS settled_amount
         FROM procurement.quality_claim c
         JOIN procurement.group_buy_delivery_note dn ON dn.delivery_note_id = c.delivery_note_id
         JOIN identity.organization b ON b.org_id = c.buyer_org_id
         JOIN identity.organization s ON s.org_id = c.seller_org_id
         LEFT JOIN procurement.quality_settlement qs ON qs.delivery_note_id = c.delivery_note_id
        WHERE ($1::text IS NULL OR c.status = $1)
        ORDER BY CASE c.status WHEN 'escalated' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, c.created_at DESC LIMIT 300`, [status],
    )).rows);
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.post('/quality-claims/:id/decide', async (req, res, next) => {
  const { id } = req.params;
  const amount = Number(req.body && req.body.amount);
  const note = req.body && req.body.note ? String(req.body.note).trim().slice(0, 1000) : '';
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return res.status(404).json({ error: 'claim_not_found' });
  if (note.length < 5) return res.status(400).json({ error: 'note_required' });
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      const c = (await client.query('SELECT * FROM procurement.quality_claim WHERE claim_id = $1 FOR UPDATE', [id])).rows[0];
      if (!c) return { notFound: true };
      if (!['open', 'escalated', 'rejected', 'partially_accepted'].includes(c.status)) return { conflict: c.status };
      if (!(amount >= 0) || amount > Number(c.amount_requested)) return { badAmount: Number(c.amount_requested) };
      const r = (await client.query(
        `UPDATE procurement.quality_claim SET status = 'decided', amount_agreed = $2, admin_note = $3, decided_at = now()
          WHERE claim_id = $1 RETURNING *`, [id, QD.r2(amount), note],
      )).rows[0];
      await logAccess(client, 'write', 'procurement.quality_claim', id);
      return r;
    });
    if (out.notFound) return res.status(404).json({ error: 'claim_not_found' });
    if (out.conflict) return res.status(409).json({ error: 'claim_status_conflict', current_status: out.conflict });
    if (out.badAmount !== undefined) return res.status(400).json({ error: 'invalid_claim_amount', max: out.badAmount });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

router.get('/fairness', async (req, res, next) => {
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      const orgs = (await client.query(
        `SELECT DISTINCT o.org_id, o.org_name FROM procurement.quality_settlement qs
           JOIN procurement.group_buy_delivery_note dn ON dn.delivery_note_id = qs.delivery_note_id
           JOIN identity.organization o ON o.org_id IN (dn.buyer_org_id, dn.seller_org_id)
          WHERE qs.status = 'accepted' ORDER BY o.org_name LIMIT 500`,
      )).rows;
      const f = await QD.fairness(client, orgs.map((o) => o.org_id));
      return orgs.map((o) => ({ ...o, ...f[o.org_id] }));
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// หยงดิจิทัล (grant_rice_sourcing.sql, routes/ricetrade.js) — ค่าสมาชิกหยง + ภาพรวมรอบจัดหา
//   GET /admin/rice-brokers                         หยงที่ผ่าน KYB + สมาชิกภาพ
//   PUT /admin/rice-brokers/:orgId/membership       { monthly_fee, paid_until (YYYY-MM-DD), status, note } บันทึกหลังรับชำระนอกระบบ
//   GET /admin/rice-rounds                          รอบจัดหาทั้งหมด (ล่าสุดก่อน)
//   GET /admin/rice-lots?status=&verification=      สต็อกข้าวรายล็อตของผู้ขายทุกราย (grant_rice_procurement.sql)
//   PUT /admin/rice-lots/:id/verification           { verification: 'verified'|'self_declared', quality_status: 'pending'|'passed'|'failed', note }
//   POST /admin/rice-lots/:id/quality-tests         ทีมงาน/ผู้ตรวจที่มอบหมายบันทึกผลตรวจ → ล็อตเป็น 'ตรวจแล้ว' ผ่าน/ไม่ผ่าน (grant_rice_procurement_phase2.sql)
//   GET  /admin/rice-deliveries?flag=weight          เที่ยวส่งมอบที่น้ำหนักต้นทาง-ปลายทางต่างเกินเกณฑ์
//   PUT  /admin/rice-deliveries/:id/weight-review    { note } ทีมงานตรวจแล้ว (ไม่ปรับยอด) → ผู้ซื้อยืนยันรับได้
// ============================================================================
router.get('/rice-brokers', async (req, res, next) => {
  try {
    const rows = await withSessionContext('platform', req.subject.subjectId, async (client) => (await client.query(
      `SELECT o.org_id, o.org_name, o.kyb_status, r.status AS role_status, m.monthly_fee,
              to_char(m.paid_until, 'YYYY-MM-DD') AS paid_until, m.status AS membership_status, m.note, m.updated_at,
              (SELECT count(*)::int FROM procurement.sourcing_round s WHERE s.broker_org_id = o.org_id) AS round_count
         FROM identity.organization o
         JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'RiceBroker'
         LEFT JOIN procurement.broker_membership m ON m.org_id = o.org_id
        ORDER BY o.org_name`,
    )).rows);
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.put('/rice-brokers/:orgId/membership', async (req, res, next) => {
  const { orgId } = req.params;
  const b = req.body || {};
  const fee = Number(b.monthly_fee);
  const paidUntil = b.paid_until ? String(b.paid_until) : null;
  const status = b.status || 'active';
  const note = b.note ? String(b.note).trim().slice(0, 500) : null;
  if (!/^[0-9a-f-]{36}$/i.test(String(orgId))) return res.status(404).json({ error: 'broker_not_found' });
  if (!(fee >= 0) || fee > 1e7) return res.status(400).json({ error: 'invalid_monthly_fee' });
  if (paidUntil && !/^\d{4}-\d{2}-\d{2}$/.test(paidUntil)) return res.status(400).json({ error: 'invalid_paid_until' });
  if (!['active', 'suspended'].includes(status)) return res.status(400).json({ error: 'invalid_status' });
  try {
    const row = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      const ok = (await client.query(
        `SELECT 1 FROM identity.organization_role WHERE org_id = $1 AND role_type = 'RiceBroker'`, [orgId],
      )).rows[0];
      if (!ok) return null;
      const { rows } = await client.query(
        `INSERT INTO procurement.broker_membership (org_id, monthly_fee, paid_until, status, note)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id) DO UPDATE SET monthly_fee = EXCLUDED.monthly_fee, paid_until = EXCLUDED.paid_until,
           status = EXCLUDED.status, note = EXCLUDED.note, updated_at = now()
         RETURNING org_id, monthly_fee, to_char(paid_until, 'YYYY-MM-DD') AS paid_until, status, note`,
        [orgId, fee, paidUntil, status, note],
      );
      await logAccess(client, 'write', 'procurement.broker_membership', orgId);
      return rows[0];
    });
    if (!row) return res.status(404).json({ error: 'broker_not_found' });
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

router.get('/rice-rounds', async (req, res, next) => {
  try {
    const rows = await withSessionContext('platform', req.subject.subjectId, async (client) => (await client.query(
      `SELECT r.round_id, r.round_no, r.product_description, r.quantity, r.quantity_unit, r.status, r.closes_at, r.created_at,
              b.org_name AS broker_name, e.org_name AS exporter_name, pr.round_no AS parent_round_no,
              r.buyer_type, r.product_form, r.rice_type, r.opened_by, r.allocation_method,
              (SELECT count(*)::int FROM procurement.sourcing_offer o WHERE o.round_id = r.round_id AND o.status = 'active') AS offer_count,
              (SELECT COALESCE(SUM(quantity), 0) FROM procurement.sourcing_allocation a WHERE a.round_id = r.round_id AND a.state = 'accepted') AS accepted_qty,
              (SELECT COALESCE(SUM(d.quantity), 0) FROM procurement.sourcing_delivery d WHERE d.round_id = r.round_id AND d.status = 'confirmed') AS delivered_qty
         FROM procurement.sourcing_round r
         LEFT JOIN identity.organization b ON b.org_id = r.broker_org_id
         JOIN identity.organization e ON e.org_id = r.exporter_org_id
         LEFT JOIN procurement.sourcing_round pr ON pr.round_id = r.parent_round_id
        ORDER BY r.created_at DESC LIMIT 200`,
    )).rows);
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.get('/rice-lots', async (req, res, next) => {
  const status = ['active', 'closed'].includes(req.query.status) ? req.query.status : null;
  const ver = ['self_declared', 'verified'].includes(req.query.verification) ? req.query.verification : null;
  try {
    const rows = await withSessionContext('platform', req.subject.subjectId, async (client) => (await client.query(
      `SELECT l.lot_id, l.lot_no, o.org_name AS supplier_name, l.product_form, l.rice_type, l.variety, l.harvest_season,
              l.warehouse_name, l.province, l.on_hand, l.reserved, l.blocked, (l.on_hand - l.reserved - l.blocked) AS free_stock,
              l.moisture_percent, l.quality, l.quality_status, l.verification, l.verified_at, l.verified_note, l.status, l.updated_at
         FROM procurement.rice_lot l JOIN identity.organization o ON o.org_id = l.supplier_org_id
        WHERE ($1::text IS NULL OR l.status = $1) AND ($2::text IS NULL OR l.verification = $2)
        ORDER BY l.updated_at DESC LIMIT 300`, [status, ver],
    )).rows);
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.put('/rice-lots/:id/verification', async (req, res, next) => {
  const b = req.body || {};
  const ver = String(b.verification || '');
  const qs = String(b.quality_status || '');
  const note = b.note ? String(b.note).trim().slice(0, 500) : null;
  if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) return res.status(404).json({ error: 'lot_not_found' });
  if (!['verified', 'self_declared'].includes(ver)) return res.status(400).json({ error: 'invalid_verification' });
  if (!['pending', 'passed', 'failed'].includes(qs)) return res.status(400).json({ error: 'invalid_quality_status' });
  if (ver === 'verified' && !note) return res.status(400).json({ error: 'note_required' });
  try {
    const row = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      const lot = (await client.query(
        `UPDATE procurement.rice_lot SET verification = $2, quality_status = $3, verified_note = $4,
                verified_at = CASE WHEN $2 = 'verified' THEN now() ELSE NULL END, updated_at = now()
          WHERE lot_id = $1 RETURNING *`, [req.params.id, ver, qs, note],
      )).rows[0];
      if (!lot) return null;
      // eslint-disable-next-line global-require
      await require('../lib/riceLots').record(client, lot, 'verify', 0, {
        actorType: 'platform', reason: `${ver === 'verified' ? 'ทีมงานตรวจแล้ว' : 'ยกเลิกการตรวจ'} · คุณภาพ ${qs}${note ? ` · ${note}` : ''}`,
      });
      await logAccess(client, 'write', 'procurement.rice_lot', lot.lot_id);
      return { lot_id: lot.lot_id, lot_no: lot.lot_no, verification: lot.verification, quality_status: lot.quality_status };
    });
    if (!row) return res.status(404).json({ error: 'lot_not_found' });
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

router.post('/rice-lots/:id/quality-tests', async (req, res, next) => {
  // eslint-disable-next-line global-require
  const RO = require('../lib/riceOps');
  // eslint-disable-next-line global-require
  const RL = require('../lib/riceLots');
  if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) return res.status(404).json({ error: 'lot_not_found' });
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      const lot = (await client.query('SELECT * FROM procurement.rice_lot WHERE lot_id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!lot) return { status: 404, body: { error: 'lot_not_found' } };
      const p = RO.readQualityTest(req.body || {}, { levelDefault: lot.product_form });
      if (p.error) return { status: 400, body: { error: p.error, parameter: p.parameter } };
      if (p.value.level !== lot.product_form) return { status: 409, body: { error: 'level_mismatch_lot' } };
      const v = p.value;
      await client.query('BEGIN');
      try {
        const t = (await client.query(
          `INSERT INTO procurement.rice_quality_test (lot_id, level, parameters, result, inspector_role, inspector_name, instrument, lab_name, tested_at, note)
           VALUES ($1, $2, $3, $4, 'platform', $5, $6, $7, $8, $9) RETURNING test_id`,
          [lot.lot_id, v.level, JSON.stringify(v.params), v.result, v.name, v.instrument, v.lab, v.at.toISOString(), v.note],
        )).rows[0];
        for (const [f, kind] of [...v.files.map((x) => [x, 'quality_photo']), ...v.labFiles.map((x) => [x, 'lab_report'])]) {
          // eslint-disable-next-line no-await-in-loop
          await RO.attachFiles(client, null, [f], { lotId: lot.lot_id, kind });
          // eslint-disable-next-line no-await-in-loop
          await client.query('INSERT INTO procurement.rice_quality_file (test_id, file_id) VALUES ($1, $2)', [t.test_id, f]);
        }
        const qs = v.result === 'pass' ? 'passed' : 'failed';
        const upd = (await client.query(
          `UPDATE procurement.rice_lot SET quality_status = $2, verification = 'verified', verified_at = now(),
                  verified_note = $3, moisture_percent = COALESCE($4, moisture_percent), updated_at = now() WHERE lot_id = $1 RETURNING *`,
          [lot.lot_id, qs, `${v.name}${v.lab ? ` · ${v.lab}` : ''}${v.note ? ` · ${v.note}` : ''}`.slice(0, 500), v.params.moisture ?? null],
        )).rows[0];
        await RL.record(client, upd, 'quality', 0, { actorType: 'platform', refType: 'rice_quality_test', refId: t.test_id,
          reason: `ผู้ตรวจ AgroLink: ${v.result === 'pass' ? 'ผ่าน' : 'ไม่ผ่าน'} · ${v.name}` });
        await logAccess(client, 'write', 'procurement.rice_quality_test', t.test_id);
        await client.query('COMMIT');
        return { status: 201, body: { test_id: t.test_id, quality_status: qs, verification: 'verified' } };
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    });
    return res.status(out.status).json(out.body);
  } catch (err) {
    if (err && err.status && err.body) return res.status(err.status).json(err.body);
    return next(err);
  }
});

router.get('/rice-deliveries', async (req, res, next) => {
  const onlyFlag = req.query.flag === 'weight';
  try {
    const rows = await withSessionContext('platform', req.subject.subjectId, async (client) => (await client.query(
      `SELECT d.delivery_id, r.round_no, to_char(d.delivered_on, 'YYYY-MM-DD') AS delivered_on, d.quantity, d.status, d.weight_flag,
              d.weight_diff_percent, r.weight_tolerance_percent, d.weight_review_note, d.weight_reviewed_at,
              s.org_name AS supplier_name, b.org_name AS buyer_name,
              (SELECT json_agg(json_build_object('side', t.side, 'ticket_no', t.ticket_no, 'net_kg', t.net_kg, 'data_source', t.data_source))
                 FROM procurement.rice_weigh_ticket t WHERE t.delivery_id = d.delivery_id) AS tickets
         FROM procurement.sourcing_delivery d
         JOIN procurement.sourcing_round r ON r.round_id = d.round_id
         JOIN procurement.sourcing_allocation a ON a.allocation_id = d.allocation_id
         JOIN identity.organization s ON s.org_id = a.mill_org_id
         JOIN identity.organization b ON b.org_id = r.exporter_org_id
        WHERE ($1 = false OR (d.weight_flag AND d.weight_reviewed_at IS NULL))
        ORDER BY d.recorded_at DESC LIMIT 200`, [onlyFlag],
    )).rows);
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// ระบบจัดซื้อสินค้าเกษตร F1 (grant_feed_procurement_f1.sql): ทะเบียนสินค้า + หน่วย · ภาพรวมพยากรณ์ความต้องการ/สินค้าพร้อมขายทั้งประเทศ
// ============================================================================
const CM = require('../lib/commodity');

router.get('/commodities', async (req, res, next) => {
  try {
    const rows = await withSessionContext('platform', req.subject.subjectId, async (c) => (await c.query(
      `${CM.COMMODITY_LIST_SQL} ORDER BY c.sort_order, c.name_th`,
    )).rows);
    return res.json(rows);
  } catch (err) { return next(err); }
});
async function saveCommodity(req, res, next, id) {
  const p = CM.readCommodity(req.body || {});
  if (p.error) return res.status(400).json(p);
  const v = p.value;
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (c) => {
      if (v.specId) {
        const s = (await c.query('SELECT 1 FROM procurement.product_spec WHERE spec_id = $1', [v.specId])).rows[0];
        if (!s) return { status: 400, body: { error: 'spec_not_found' } };
      }
      const params = [v.code, v.nameTh, v.nameEn, v.domain, v.category, v.forms, v.grades, v.packaging, v.storage, v.shelf, v.specId, v.active, v.sort, v.compliance];
      let row;
      try {
        row = id
          ? (await c.query(
            `UPDATE procurement.commodity SET code = $2, name_th = $3, name_en = $4, domain = $5, category = $6, forms = $7, grades = $8,
                    standard_packaging = $9, storage_requirements = $10, shelf_life_days = $11, spec_id = $12, active = $13, sort_order = $14, compliance_required = COALESCE($15, compliance_required), updated_at = now()
              WHERE commodity_id = $1 RETURNING commodity_id`, [id, ...params],
          )).rows[0]
          : (await c.query(
            `INSERT INTO procurement.commodity (code, name_th, name_en, domain, category, forms, grades, standard_packaging, storage_requirements,
               shelf_life_days, spec_id, active, sort_order, compliance_required) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, COALESCE($14, false))
             RETURNING commodity_id`, params,
          )).rows[0];
      } catch (e) {
        if (e.code === '23505') return { status: 409, body: { error: 'code_exists' } };
        throw e;
      }
      if (!row) return { status: 404, body: { error: 'commodity_not_found' } };
      await logAccess(c, 'write', 'procurement.commodity', row.commodity_id);
      return { status: id ? 200 : 201, body: (await c.query(`${CM.COMMODITY_LIST_SQL} WHERE c.commodity_id = $1`, [row.commodity_id])).rows[0] };
    });
    return res.status(out.status).json(out.body);
  } catch (err) { return next(err); }
}
router.post('/commodities', (req, res, next) => saveCommodity(req, res, next, null));
router.put('/commodities/:id', (req, res, next) => {
  if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) return res.status(404).json({ error: 'commodity_not_found' });
  return saveCommodity(req, res, next, req.params.id);
});
/** POST /admin/commodities/:id/units — เพิ่ม/แก้หน่วยเฉพาะสินค้า (unit_code ซ้ำ = แก้ค่าแปลง) · id = 'global' สำหรับหน่วยกลาง */
router.post('/commodities/:id/units', async (req, res, next) => {
  const global = req.params.id === 'global';
  if (!global && !/^[0-9a-f-]{36}$/i.test(String(req.params.id))) return res.status(404).json({ error: 'commodity_not_found' });
  const p = CM.readUnit(req.body || {});
  if (p.error) return res.status(400).json(p);
  const v = p.value;
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (c) => {
      if (!global && !(await c.query('SELECT 1 FROM procurement.commodity WHERE commodity_id = $1', [req.params.id])).rows[0]) {
        return { status: 404, body: { error: 'commodity_not_found' } };
      }
      const cid = global ? null : req.params.id;
      const ex = (await c.query(
        `SELECT unit_id FROM procurement.commodity_unit WHERE unit_code = $1 AND commodity_id IS NOT DISTINCT FROM $2::uuid`, [v.code, cid],
      )).rows[0];
      const row = ex
        ? (await c.query('UPDATE procurement.commodity_unit SET name_th = $2, tons_per_unit = $3, active = $4 WHERE unit_id = $1 RETURNING *',
          [ex.unit_id, v.nameTh, v.factor, v.active])).rows[0]
        : (await c.query('INSERT INTO procurement.commodity_unit (commodity_id, unit_code, name_th, tons_per_unit, active) VALUES ($1, $2, $3, $4, $5) RETURNING *',
          [cid, v.code, v.nameTh, v.factor, v.active])).rows[0];
      await logAccess(c, 'write', 'procurement.commodity_unit', row.unit_id);
      return { status: ex ? 200 : 201, body: row };
    });
    return res.status(out.status).json(out.body);
  } catch (err) { return next(err); }
});
/** GET /admin/feed-demand?year= — พยากรณ์ความต้องการทั้งประเทศ (เฉพาะที่ผู้ซื้ออนุมัติ/เผยแพร่แล้ว) เทียบสินค้าพร้อมขาย */
router.get('/feed-demand', async (req, res, next) => {
  const y = Number(req.query.year || new Date(Date.now() + 7 * 3600e3).getUTCFullYear());
  if (!(Number.isInteger(y) && y >= 2020 && y <= 2100)) return res.status(400).json({ error: 'invalid_year' });
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (c) => {
      const byMonth = (await c.query(
        `SELECT to_char(f.forecast_month, 'YYYY-MM') AS month, cm.code AS commodity_code, cm.name_th AS commodity_name,
                SUM(f.est_tons) AS est_tons, SUM(f.est_tons * f.target_price) AS est_value,
                count(DISTINCT f.buyer_org_id) AS buyers, count(DISTINCT f.point_id) AS factories
           FROM procurement.demand_forecast f JOIN procurement.commodity cm ON cm.commodity_id = f.commodity_id
          WHERE extract(year FROM f.forecast_month) = $1 AND f.status IN ('approved', 'published')
          GROUP BY 1, 2, 3, cm.sort_order ORDER BY 1, cm.sort_order`, [y],
      )).rows;
      const byCommodity = (await c.query(
        `SELECT cm.code AS commodity_code, cm.name_th AS commodity_name,
                COALESCE((SELECT SUM(f.est_tons) FROM procurement.demand_forecast f WHERE f.commodity_id = cm.commodity_id
                           AND extract(year FROM f.forecast_month) = $1 AND f.status IN ('approved', 'published')), 0) AS forecast_tons,
                COALESCE((SELECT count(DISTINCT f.buyer_org_id) FROM procurement.demand_forecast f WHERE f.commodity_id = cm.commodity_id
                           AND extract(year FROM f.forecast_month) = $1 AND f.status IN ('approved', 'published')), 0) AS buyers,
                COALESCE((SELECT SUM(l.available_tons) FROM procurement.supply_listing l WHERE l.commodity_id = cm.commodity_id AND l.status = 'active'), 0) AS available_tons,
                COALESCE((SELECT SUM(COALESCE(l.expected_tons, 0)) FROM procurement.supply_listing l WHERE l.commodity_id = cm.commodity_id AND l.status = 'active'), 0) AS expected_tons,
                COALESCE((SELECT count(DISTINCT l.org_id) FROM procurement.supply_listing l WHERE l.commodity_id = cm.commodity_id AND l.status = 'active'), 0) AS suppliers,
                -- F2: ประกาศซื้อ / ทำสัญญา / ส่งมอบจริง (ความต้องการซื้อที่ส่งมอบในปีนี้) — แยกจากพยากรณ์ ไม่รวมเป็นยอดเดียว
                COALESCE((SELECT SUM(r.quantity) FROM procurement.sourcing_round r WHERE r.commodity_id = cm.commodity_id AND r.status <> 'cancelled'
                           AND extract(year FROM r.delivery_from) = $1), 0) AS published_tons,
                COALESCE((SELECT SUM(a.quantity) FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id
                           WHERE r.commodity_id = cm.commodity_id AND a.state = 'accepted' AND extract(year FROM r.delivery_from) = $1), 0) AS contracted_tons,
                COALESCE((SELECT SUM(d.quantity) FROM procurement.sourcing_delivery d JOIN procurement.sourcing_round r ON r.round_id = d.round_id
                           WHERE r.commodity_id = cm.commodity_id AND d.status = 'confirmed' AND extract(year FROM r.delivery_from) = $1), 0) AS delivered_tons,
                -- F3: คุณภาพการรับสินค้า — รับแบบมีเงื่อนไข (หักราคา) / ปฏิเสธ · % หักเฉลี่ยถ่วงตามปริมาณ
                COALESCE((SELECT SUM(d.quantity) FROM procurement.sourcing_delivery d JOIN procurement.sourcing_round r ON r.round_id = d.round_id
                           WHERE r.commodity_id = cm.commodity_id AND d.status = 'confirmed' AND d.acceptance = 'conditional'
                             AND extract(year FROM r.delivery_from) = $1), 0) AS conditional_tons,
                COALESCE((SELECT SUM(d.quantity) FROM procurement.sourcing_delivery d JOIN procurement.sourcing_round r ON r.round_id = d.round_id
                           WHERE r.commodity_id = cm.commodity_id AND d.status = 'rejected' AND extract(year FROM r.delivery_from) = $1), 0) AS rejected_tons,
                (SELECT round(SUM(d.quantity * d.quality_deduction_percent) / NULLIF(SUM(d.quantity), 0), 2)
                   FROM procurement.sourcing_delivery d JOIN procurement.sourcing_round r ON r.round_id = d.round_id
                  WHERE r.commodity_id = cm.commodity_id AND d.status = 'confirmed' AND extract(year FROM r.delivery_from) = $1) AS avg_deduction_percent
           FROM procurement.commodity cm WHERE cm.active ORDER BY cm.sort_order`, [y],
      )).rows;
      const counts = (await c.query(
        `SELECT (SELECT count(DISTINCT f.buyer_org_id) FROM procurement.demand_forecast f WHERE f.status IN ('approved', 'published')) AS buyers,
                (SELECT count(*) FROM procurement.buyer_factory) AS factories,
                (SELECT count(DISTINCT l.org_id) FROM procurement.supply_listing l WHERE l.status = 'active') AS suppliers,
                (SELECT count(*) FROM identity.organization_role r WHERE r.role_type = 'FeedSupplier' AND r.status = 'Verified') AS feed_suppliers,
                (SELECT count(*) FROM identity.organization_role r WHERE r.role_type = 'InputSupplier' AND r.status = 'Verified') AS input_suppliers`,
      )).rows[0];
      return { year: y, counts, by_month: byMonth, by_commodity: byCommodity };
    });
    return res.json(out);
  } catch (err) { return next(err); }
});

/**
 * GET /admin/rice-control-tower — National Rice Control Tower (ระบบรวบรวมข้าว ระยะ 3)
 * ตัวเลขจากธุรกรรมจริงทั้งหมด: ความต้องการ · จับคู่ · ส่งมอบ · สต็อก/คุณภาพ · สินเชื่อ · ใบแจ้งหนี้ค่าข้าว/ค่าขนส่ง + รายการที่ต้องติดตาม
 * AgroLink เห็นเพื่อกำกับและติดตาม — ไม่อนุมัติสินเชื่อหรือยืนยันการชำระแทนคู่สัญญา
 */
router.get('/rice-control-tower', async (req, res, next) => {
  try {
    const out = await withSessionContext('platform', req.subject.subjectId, async (c) => {
      const one = async (sql) => {
        const r = (await c.query(sql)).rows[0];
        return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null ? 0 : Number(v)]));
      };
      const TODAY = "(now() AT TIME ZONE 'Asia/Bangkok')::date";
      const demand = await one(`SELECT count(*) FILTER (WHERE status IN ('pending_exporter', 'open', 'allocating', 'awaiting_mills')) AS rounds_active,
          COALESCE(SUM(quantity) FILTER (WHERE status <> 'cancelled'), 0) AS demand_qty,
          COALESCE(SUM(quantity) FILTER (WHERE status IN ('pending_exporter', 'open', 'allocating', 'awaiting_mills')), 0) AS demand_open_qty
        FROM procurement.sourcing_round`);
      const matched = await one(`SELECT COALESCE(SUM(a.quantity), 0) AS accepted_qty, COALESCE(SUM(a.quantity * a.unit_price), 0) AS po_value,
          COALESCE(SUM(a.quantity * a.transport_per_unit) FILTER (WHERE a.price_basis = 'ex_mill'), 0) AS freight_value,
          count(DISTINCT a.mill_org_id) AS suppliers, count(DISTINCT r.exporter_org_id) AS buyers
        FROM procurement.sourcing_allocation a JOIN procurement.sourcing_round r ON r.round_id = a.round_id WHERE a.state = 'accepted'`);
      const delivery = await one(`SELECT COALESCE(SUM(d.quantity) FILTER (WHERE d.status = 'confirmed'), 0) AS confirmed_qty,
          COALESCE(SUM(d.quantity) FILTER (WHERE d.status = 'recorded'), 0) AS in_transit_qty,
          COALESCE(SUM(d.quantity) FILTER (WHERE d.status = 'disputed'), 0) AS disputed_qty,
          COALESCE(SUM(d.quantity) FILTER (WHERE d.status = 'rejected'), 0) AS rejected_qty,
          COALESCE(SUM(d.quantity) FILTER (WHERE d.status = 'rejected' AND d.returned_at IS NULL), 0) AS rejected_unreturned_qty,
          COALESCE(SUM(d.quantity) FILTER (WHERE d.status = 'confirmed' AND d.acceptance = 'conditional'), 0) AS conditional_qty,
          count(*) FILTER (WHERE d.status = 'recorded' AND d.conditional_percent IS NOT NULL) AS conditional_pending,
          count(*) FILTER (WHERE d.status = 'confirmed') AS confirmed_trips,
          count(*) FILTER (WHERE d.status = 'confirmed' AND d.delivered_on <= r.delivery_to) AS on_time_trips,
          count(*) FILTER (WHERE d.weight_flag AND d.weight_reviewed_at IS NULL) AS weight_flags,
          count(*) FILTER (WHERE d.status = 'recorded') AS awaiting_receipt
        FROM procurement.sourcing_delivery d JOIN procurement.sourcing_round r ON r.round_id = d.round_id`);
      delivery.delivered_pct = matched.accepted_qty ? Math.round((delivery.confirmed_qty / matched.accepted_qty) * 1000) / 10 : 0;
      delivery.on_time_pct = delivery.confirmed_trips ? Math.round((delivery.on_time_trips / delivery.confirmed_trips) * 1000) / 10 : 0;
      const stock = await one(`SELECT COALESCE(SUM(on_hand) FILTER (WHERE product_form = 'paddy'), 0) AS paddy,
          COALESCE(SUM(on_hand) FILTER (WHERE product_form = 'milled'), 0) AS milled,
          COALESCE(SUM(on_hand - reserved - blocked), 0) AS free_stock, COALESCE(SUM(reserved), 0) AS reserved,
          count(*) AS lots, count(*) FILTER (WHERE quality_status = 'failed') AS lots_failed,
          count(*) FILTER (WHERE verification = 'verified') AS lots_verified
        FROM procurement.rice_lot WHERE status = 'active'`);
      const centers = await one(`SELECT count(*) AS centers, COALESCE(SUM(capacity_tons), 0) AS capacity,
          COALESCE(SUM((SELECT SUM(l.on_hand) FROM procurement.rice_lot l WHERE l.center_id = cc.center_id AND l.status = 'active')), 0) AS center_stock
        FROM procurement.rice_collection_center cc WHERE cc.active`);
      const finance = await one(`SELECT count(*) FILTER (WHERE f.status = 'submitted') AS submitted,
          count(*) FILTER (WHERE f.status = 'approved') AS active_loans,
          COALESCE(SUM(f.approved_amount) FILTER (WHERE f.status IN ('approved', 'closed')), 0) AS approved_amount,
          COALESCE((SELECT SUM(d.amount) FROM procurement.rice_finance_disbursement d WHERE d.status = 'disbursed'), 0) AS disbursed,
          COALESCE((SELECT SUM(d.amount) FROM procurement.rice_finance_disbursement d WHERE d.status = 'requested'), 0) AS pending_disbursement,
          COALESCE((SELECT SUM(x.amount) FROM procurement.rice_finance_repayment x), 0) AS repaid,
          count(*) FILTER (WHERE f.status = 'approved' AND f.repayment_due < ${TODAY}) AS past_due
        FROM procurement.rice_finance_application f`);
      finance.outstanding = Math.round((finance.disbursed - finance.repaid) * 100) / 100;
      const inv = async (kind) => one(`SELECT COALESCE(SUM(i.net_amount), 0) AS invoiced,
          COALESCE(SUM((SELECT SUM(p.amount) FROM procurement.rice_payment p WHERE p.invoice_id = i.invoice_id AND p.status = 'received')), 0) AS received,
          COALESCE(SUM((SELECT SUM(p.amount) FROM procurement.rice_payment p WHERE p.invoice_id = i.invoice_id AND p.status = 'recorded')), 0) AS awaiting_confirmation,
          count(*) FILTER (WHERE i.status = 'issued' AND i.due_date < ${TODAY}) AS overdue
        FROM procurement.rice_invoice i WHERE i.kind = '${kind}' AND i.status <> 'cancelled'`);
      const settlement = { rice: await inv('rice'), freight: await inv('freight') };
      for (const k of ['rice', 'freight']) settlement[k].outstanding = Math.round((settlement[k].invoiced - settlement[k].received) * 100) / 100;
      const byProvince = (await c.query(`SELECT o.origin_province AS province, SUM(a.quantity) AS accepted_qty, count(DISTINCT a.mill_org_id) AS suppliers,
          COALESCE(SUM((SELECT SUM(d.quantity) FROM procurement.sourcing_delivery d WHERE d.allocation_id = a.allocation_id AND d.status = 'confirmed')), 0) AS delivered_qty
        FROM procurement.sourcing_allocation a JOIN procurement.sourcing_offer o ON o.offer_id = a.offer_id
        WHERE a.state = 'accepted' GROUP BY o.origin_province ORDER BY SUM(a.quantity) DESC LIMIT 20`)).rows;
      const shortfall = (await c.query(`SELECT r.round_no, r.product_description, e.org_name AS buyer_name, r.quantity, to_char(r.delivery_to, 'YYYY-MM-DD') AS delivery_to,
          COALESCE((SELECT SUM(a.quantity) FROM procurement.sourcing_allocation a WHERE a.round_id = r.round_id AND a.state = 'accepted'), 0) AS accepted_qty,
          COALESCE((SELECT SUM(d.quantity) FROM procurement.sourcing_delivery d WHERE d.round_id = r.round_id AND d.status = 'confirmed'), 0) AS delivered_qty
        FROM procurement.sourcing_round r JOIN identity.organization e ON e.org_id = r.exporter_org_id
        WHERE r.status IN ('awaiting_mills', 'completed') AND r.delivery_to >= ${TODAY} - 30
          AND COALESCE((SELECT SUM(d.quantity) FROM procurement.sourcing_delivery d WHERE d.round_id = r.round_id AND d.status = 'confirmed'), 0) < r.quantity
        ORDER BY r.delivery_to LIMIT 20`)).rows;
      const overdue = (await c.query(`SELECT i.invoice_no, i.kind, iss.org_name AS issuer_name, pay.org_name AS payer_name, i.net_amount,
          to_char(i.due_date, 'YYYY-MM-DD') AS due_date, ln.org_name AS lender_name
        FROM procurement.rice_invoice i JOIN identity.organization iss ON iss.org_id = i.issuer_org_id
        JOIN identity.organization pay ON pay.org_id = i.payer_org_id LEFT JOIN identity.organization ln ON ln.org_id = i.pay_to_lender_org_id
        WHERE i.status = 'issued' AND i.due_date < ${TODAY} ORDER BY i.due_date LIMIT 50`)).rows;
      const loans = (await c.query(`SELECT f.app_no, s.org_name AS supplier_name, l.org_name AS lender_name, f.status, f.requested_amount, f.approved_amount,
          to_char(f.repayment_due, 'YYYY-MM-DD') AS repayment_due,
          COALESCE((SELECT SUM(d.amount) FROM procurement.rice_finance_disbursement d WHERE d.app_id = f.app_id AND d.status = 'disbursed'), 0) AS disbursed,
          COALESCE((SELECT SUM(x.amount) FROM procurement.rice_finance_repayment x WHERE x.app_id = f.app_id), 0) AS repaid
        FROM procurement.rice_finance_application f JOIN identity.organization s ON s.org_id = f.supplier_org_id
        JOIN identity.organization l ON l.org_id = f.lender_org_id
        WHERE f.status IN ('submitted', 'approved') ORDER BY f.created_at DESC LIMIT 50`)).rows;
      // P3: สัญญาระยะยาว — ใช้งานอยู่ · เพดานรวม · สั่งงวดแล้ว
      const frameworks = await one(`SELECT count(*) FILTER (WHERE f.status = 'active' AND f.valid_to >= (now() AT TIME ZONE 'Asia/Bangkok')::date) AS active,
          count(*) FILTER (WHERE f.status = 'proposed') AS proposed,
          COALESCE(SUM(f.max_tons) FILTER (WHERE f.status = 'active'), 0) AS max_tons,
          COALESCE(SUM((SELECT COALESCE(SUM(r.quantity), 0) FROM procurement.sourcing_round r WHERE r.framework_id = f.fa_id AND r.status <> 'cancelled'))
            FILTER (WHERE f.status = 'active'), 0) AS called_tons
        FROM procurement.framework_agreement f`);
      // L1: ขนส่งกลาง — คำสั่งขนส่งเปิดรับข้อเสนอ/มอบงานแล้ว · เที่ยวรถระหว่างทาง/รอกำหนดรถ
      const transport = await one(`SELECT count(*) FILTER (WHERE t.status = 'open') AS open_orders, count(*) FILTER (WHERE t.status = 'awarded') AS awarded_orders,
          (SELECT count(*) FROM procurement.transport_trip x JOIN procurement.transport_order o ON o.order_id = x.order_id
            WHERE o.status = 'awarded' AND x.status = 'in_transit') AS trips_in_transit,
          (SELECT count(*) FROM procurement.transport_trip x JOIN procurement.transport_order o ON o.order_id = x.order_id
            WHERE o.status = 'awarded' AND x.status = 'planned') AS trips_unassigned,
          -- L2: เที่ยวระหว่างทางที่ไม่มีตำแหน่งใหม่เกิน 45 นาที · คิวลงสินค้าวันนี้ · ไม่มาตามนัด 7 วัน
          (SELECT count(*) FROM procurement.transport_trip x WHERE x.status = 'in_transit'
             AND COALESCE((SELECT max(recorded_at) FROM procurement.trip_position p WHERE p.trip_id = x.trip_id), x.departed_at) < now() - interval '45 minutes') AS trips_no_signal,
          (SELECT count(*) FROM procurement.dock_booking b WHERE b.status IN ('booked', 'checked_in', 'completed')
             AND (b.slot_start AT TIME ZONE 'Asia/Bangkok')::date = (now() AT TIME ZONE 'Asia/Bangkok')::date) AS dock_today,
          (SELECT count(*) FROM procurement.dock_booking b WHERE b.status = 'no_show' AND b.slot_start > now() - interval '7 days') AS dock_no_show_7d,
          -- L3: ค่าขนส่งราคาส่งถึงที่ออกใบแล้วยังไม่ชำระครบ (ผู้ขายจ่ายผู้ขนส่ง) · ค่ารอลงสินค้าที่เรียกเก็บ 30 วัน
          (SELECT COALESCE(SUM(i.net_amount), 0) FROM procurement.rice_invoice i JOIN procurement.transport_order o ON o.order_id = i.transport_order_id
            WHERE i.status = 'issued' AND o.shipper_role = 'supplier') AS freight_supplier_outstanding,
          (SELECT COALESCE(SUM(i.surcharge_amount), 0) FROM procurement.rice_invoice i WHERE i.status <> 'cancelled' AND i.issued_at > now() - interval '30 days') AS detention_30d
        FROM procurement.transport_order t`);
      return { demand, matched, delivery, stock: { ...stock, ...centers }, finance, settlement, by_province: byProvince, shortfall, overdue_invoices: overdue, loans, frameworks, transport };
    });
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

router.put('/rice-deliveries/:id/weight-review', async (req, res, next) => {
  const note = String((req.body && req.body.note) || '').trim().slice(0, 500);
  if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) return res.status(404).json({ error: 'delivery_not_found' });
  if (note.length < 2) return res.status(400).json({ error: 'note_required' });
  try {
    const row = await withSessionContext('platform', req.subject.subjectId, async (client) => {
      const r = (await client.query(
        `UPDATE procurement.sourcing_delivery SET weight_review_note = $2, weight_reviewed_at = now()
          WHERE delivery_id = $1 AND weight_flag RETURNING delivery_id, weight_reviewed_at`, [req.params.id, note],
      )).rows[0];
      if (r) await logAccess(client, 'write', 'procurement.sourcing_delivery', r.delivery_id);
      return r;
    });
    if (!row) return res.status(404).json({ error: 'flagged_delivery_not_found' });
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});


// ============================================================================
// ระบบเติมทุนหมุนเวียนสหกรณ์ (Cooperative Working Capital Top-Up) — 2026-08-27
// ฝั่งแอดมิน: อนุมัติ/ปฏิเสธคำขอวงเงินจากแหล่งทุนภายนอก + ประเมินธรรมาภิบาล +
// จัดการไดเรกทอรีแหล่งทุน — ตั้งใจแยกจากฝั่งสหกรณ์ (coopcollection.js) เพื่อไม่
// ให้สหกรณ์รับรองวงเงิน/ธรรมาภิบาลของตัวเองได้ฝ่ายเดียว (ดูหมายเหตุขอบเขตใน
// backend/db/grant_cooperative_working_capital_topup.sql)
// ============================================================================

/**
 * GET /admin/capital-topup/applications?status=Submitted — คิวคำขอวงเงินจาก
 * ทุกสหกรณ์ (ค่าเริ่มต้นไม่กรอง แสดงทุกสถานะ)
 */
router.get('/capital-topup/applications', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status } = req.query;
  const VALID = ['Submitted', 'UnderReview', 'Approved', 'Rejected', 'Withdrawn'];
  if (status && !VALID.includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: VALID });
  }
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const params = [];
      let filter = '';
      if (status) { params.push(status); filter = 'WHERE a.status = $1'; }
      const result = await client.query(
        `SELECT a.application_id, a.org_id, o.org_name, a.purpose, a.amount_requested, a.term_months,
                a.purpose_note, a.status, a.approved_amount, a.approved_interest_rate_daily_bps,
                a.approved_tenor_months, a.decision_note, a.submitted_at, a.decided_at,
                s.source_name, s.source_type,
                sc.score AS score_at_submission, sc.grade AS grade_at_submission, sc.reasons AS score_reasons
           FROM credit.cooperative_funding_application a
           JOIN identity.organization o ON o.org_id = a.org_id
           JOIN credit.external_funding_source s ON s.funding_source_id = a.funding_source_id
           LEFT JOIN credit.cooperative_credit_score_snapshot sc ON sc.snapshot_id = a.score_snapshot_id
           ${filter}
          ORDER BY a.submitted_at DESC`,
        params,
      );
      await logAccess(client, 'read', 'credit.cooperative_funding_application', null);
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/capital-topup/applications/:id/decide
 * Body: { decision: 'Approved'|'Rejected', approved_amount?, interest_rate_daily_bps?, approved_tenor_months?, decision_note? }
 *
 * บันทึกผลการเจรจากับแหล่งทุนภายนอกที่เกิดขึ้นนอกระบบ (ดูหมายเหตุขอบเขตหัวไฟล์
 * migration) — เมื่ออนุมัติ ระบบสร้างวงเงินใช้งานจริงให้ทันทีผ่าน
 * credit.decide_funding_application()
 */
router.post('/capital-topup/applications/:id/decide', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { decision, approved_amount: approvedAmount, interest_rate_daily_bps: interestRateDailyBps,
    approved_tenor_months: approvedTenorMonths, decision_note: decisionNote } = req.body || {};

  if (!['Approved', 'Rejected'].includes(decision)) {
    return res.status(400).json({ error: 'invalid_decision' });
  }
  if (decision === 'Approved' && !(Number(approvedAmount) > 0)) {
    return res.status(400).json({ error: 'approved_amount_required' });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const { rows } = await client.query(
        'SELECT credit.decide_funding_application($1, $2, $3, $4, $5, $6, $7) AS facility_id',
        [id, decision, decision === 'Approved' ? approvedAmount : null,
          interestRateDailyBps || 0, approvedTenorMonths || null, decisionNote || null, subjectId],
      );
      await logAccess(client, 'write', 'credit.cooperative_funding_application', id);
      return rows[0];
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/capital-topup/funding-sources — ไดเรกทอรีแหล่งทุนภายนอกทั้งหมด
 * (รวมที่ปิดใช้งานแล้ว เพื่อให้แอดมินจัดการได้ครบ)
 */
router.get('/capital-topup/funding-sources', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const result = await client.query(
        'SELECT funding_source_id, source_name, source_type, contact_note, is_active, created_at FROM credit.external_funding_source ORDER BY source_type, source_name',
      );
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/capital-topup/funding-sources — เพิ่มแหล่งทุนภายนอกรายใหม่
 * (เมื่อมีการเจรจาจริงกับสถาบันการเงินรายใดรายหนึ่ง)
 */
router.post('/capital-topup/funding-sources', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { source_name: sourceName, source_type: sourceType, contact_note: contactNote } = req.body || {};
  const VALID_TYPES = ['BAAC', 'CommercialBank', 'SavingsCoop', 'CreditUnion', 'Fintech', 'ImpactFund', 'Other'];
  if (!sourceName || !VALID_TYPES.includes(sourceType)) {
    return res.status(400).json({ error: 'invalid_funding_source_input', valid_types: VALID_TYPES });
  }
  try {
    const row = await withSessionContext('platform', subjectId, async (client) => {
      const { rows } = await client.query(
        'INSERT INTO credit.external_funding_source (source_name, source_type, contact_note) VALUES ($1, $2, $3) RETURNING funding_source_id',
        [sourceName, sourceType, contactNote || null],
      );
      return rows[0];
    });
    return res.status(201).json(row);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/cooperatives/:id/governance-assessment
 * POST /admin/cooperatives/:id/governance-assessment  Body: { no_material_findings, notes? }
 *
 * ผลประเมินธรรมาภิบาลที่แอดมิน/เจ้าหน้าที่ AgroLink บันทึกด้วยมือ ใช้เป็นปัจจัย
 * หนึ่งใน AgroLink Cooperative Credit Score (ดูหมายเหตุขอบเขตหัวไฟล์ migration
 * ว่าทำไมยังไม่เชื่อมข้อมูลจริงจากกรมส่งเสริมสหกรณ์)
 */
router.get('/cooperatives/:id/governance-assessment', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  try {
    const row = await withSessionContext('platform', subjectId, async (client) => {
      const { rows } = await client.query(
        'SELECT no_material_findings, notes, assessed_by, assessed_at FROM credit.cooperative_governance_assessment WHERE org_id = $1',
        [id],
      );
      return rows[0] || null;
    });
    return res.json(row);
  } catch (err) {
    return next(err);
  }
});

router.post('/cooperatives/:id/governance-assessment', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { no_material_findings: noMaterialFindings, notes } = req.body || {};
  if (typeof noMaterialFindings !== 'boolean') {
    return res.status(400).json({ error: 'no_material_findings_required_boolean' });
  }
  try {
    await withSessionContext('platform', subjectId, async (client) => {
      await client.query('SELECT credit.upsert_governance_assessment($1, $2, $3, $4)', [id, noMaterialFindings, notes || null, subjectId]);
      await logAccess(client, 'write', 'credit.cooperative_governance_assessment', id);
    });
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/traffic-summary -- website visitor counter for the "ภาพรวม"
 * overview area of the admin portal (see grant_web_traffic.sql / POST
 * /traffic/track in traffic.js for where the underlying rows come from).
 * Unrelated to the `analytics` schema used elsewhere in this file --
 * that's cooperative business-data BI; this is raw public marketing-site
 * HTTP traffic. All date-window boundaries use Asia/Bangkok, consistent
 * with traffic.v_pageviews_daily and the visitor_hash's own daily rotation.
 */
router.get('/traffic-summary', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const totals = await client.query(`
        SELECT
          COUNT(*) FILTER (WHERE (viewed_at AT TIME ZONE 'Asia/Bangkok')::date = (now() AT TIME ZONE 'Asia/Bangkok')::date)::int AS today_pageviews,
          COUNT(DISTINCT visitor_hash) FILTER (WHERE (viewed_at AT TIME ZONE 'Asia/Bangkok')::date = (now() AT TIME ZONE 'Asia/Bangkok')::date)::int AS today_unique_visitors,
          COUNT(*) FILTER (WHERE viewed_at >= now() - interval '7 days')::int AS last7_pageviews,
          COUNT(DISTINCT visitor_hash) FILTER (WHERE viewed_at >= now() - interval '7 days')::int AS last7_unique_visitors,
          COUNT(*) FILTER (WHERE viewed_at >= now() - interval '30 days')::int AS last30_pageviews,
          COUNT(DISTINCT visitor_hash) FILTER (WHERE viewed_at >= now() - interval '30 days')::int AS last30_unique_visitors,
          COUNT(*)::int AS alltime_pageviews,
          COUNT(DISTINCT visitor_hash)::int AS alltime_unique_visitors
        FROM traffic.page_view
      `);

      const topPages = await client.query(`
        SELECT path, COUNT(*)::int AS pageviews
          FROM traffic.page_view
         WHERE viewed_at >= now() - interval '30 days'
         GROUP BY path
         ORDER BY pageviews DESC
         LIMIT 10
      `);

      const daily = await client.query(`
        SELECT view_date, pageviews, unique_visitors
          FROM traffic.v_pageviews_daily
         LIMIT 30
      `);

      await logAccess(client, 'read', 'traffic.page_view', null);

      const t = totals.rows[0];
      return {
        totals: {
          today: { pageviews: t.today_pageviews, unique_visitors: t.today_unique_visitors },
          last_7_days: { pageviews: t.last7_pageviews, unique_visitors: t.last7_unique_visitors },
          last_30_days: { pageviews: t.last30_pageviews, unique_visitors: t.last30_unique_visitors },
          all_time: { pageviews: t.alltime_pageviews, unique_visitors: t.alltime_unique_visitors },
        },
        top_pages_30d: topPages.rows,
        daily_30d: daily.rows,
      };
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * ============================================================
 * P2 (RAP-T readiness roadmap) — "พันธมิตรเพื่อการผลิต" (Productive
 * Alliance). See grant_productive_alliance.sql's header comment for the
 * full design (schema alliance.agreement / alliance.contribution /
 * alliance.commitment) and the 3 decisions confirmed with the user.
 * Platform Ops is the only actor here (requirePlatform gate above already
 * covers this whole file) — there is no buyer/cooperative/government-
 * officer-facing route for this feature yet, by deliberate scope decision.
 * ============================================================
 */

/**
 * GET /admin/productive-alliances — list, optionally filtered by status.
 * Includes a quick contribution/commitment progress rollup per agreement so
 * the list view doesn't need a second round-trip per card.
 */
router.get('/productive-alliances', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { status } = req.query;
  if (status && !ALLIANCE_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: ALLIANCE_STATUSES });
  }

  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const result = await client.query(
        `SELECT a.agreement_id, a.title, a.commodity_code, a.status,
                a.total_project_value, a.target_quantity, a.quantity_unit,
                a.start_date, a.end_date, a.underlying_contract_id, a.created_at,
                bo.org_name AS buyer_org_name,
                fo.org_name AS farmer_institution_org_name,
                g.full_name AS government_officer_name, g.department_code, dept.department_name_th,
                COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'pledged'), 0) AS pledged_amount,
                COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'disbursed'), 0) AS disbursed_amount,
                COUNT(*) FILTER (WHERE m.status = 'pending')::int AS commitments_pending,
                COUNT(*) FILTER (WHERE m.status = 'done')::int AS commitments_done,
                COUNT(DISTINCT m.commitment_id)::int AS commitments_total
           FROM alliance.agreement a
           JOIN identity.organization bo ON bo.org_id = a.buyer_org_id
           JOIN identity.organization fo ON fo.org_id = a.farmer_institution_org_id
           JOIN identity.government_officer g ON g.officer_id = a.government_officer_id
           LEFT JOIN registry.department dept ON dept.department_code = g.department_code
           LEFT JOIN alliance.contribution c ON c.agreement_id = a.agreement_id
           LEFT JOIN alliance.commitment m ON m.agreement_id = a.agreement_id
          WHERE ($1::text IS NULL OR a.status = $1)
          GROUP BY a.agreement_id, bo.org_name, fo.org_name, g.full_name, g.department_code, dept.department_name_th
          ORDER BY a.created_at DESC`,
        [status || null],
      );
      await logAccess(client, 'read', 'alliance.agreement', null);
      return result.rows;
    });
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /admin/productive-alliances/:id — full detail: the agreement row plus
 * every contribution and commitment row recorded against it.
 */
router.get('/productive-alliances/:id', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const { rows: agreementRows } = await client.query(
        `SELECT a.*,
                bo.org_name AS buyer_org_name,
                fo.org_name AS farmer_institution_org_name,
                g.full_name AS government_officer_name, g.department_code, dept.department_name_th,
                g.scope_type AS government_scope_type, g.province_code AS government_province_code
           FROM alliance.agreement a
           JOIN identity.organization bo ON bo.org_id = a.buyer_org_id
           JOIN identity.organization fo ON fo.org_id = a.farmer_institution_org_id
           JOIN identity.government_officer g ON g.officer_id = a.government_officer_id
           LEFT JOIN registry.department dept ON dept.department_code = g.department_code
          WHERE a.agreement_id = $1`,
        [id],
      );
      if (agreementRows.length === 0) return { notFound: true };

      const { rows: contributions } = await client.query(
        `SELECT * FROM alliance.contribution WHERE agreement_id = $1 ORDER BY created_at ASC`,
        [id],
      );
      const { rows: commitments } = await client.query(
        `SELECT * FROM alliance.commitment WHERE agreement_id = $1 ORDER BY due_date ASC NULLS LAST, created_at ASC`,
        [id],
      );
      await logAccess(client, 'read', 'alliance.agreement', id);
      return { agreement: agreementRows[0], contributions, commitments };
    });

    if (result.notFound) return res.status(404).json({ error: 'agreement_not_found' });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/productive-alliances — create a new alliance agreement.
 * Body: { title, buyer_org_id, farmer_institution_org_id,
 *         government_officer_id, commodity_code?, government_support_note?,
 *         underlying_contract_id?, business_plan_summary?,
 *         total_project_value?, target_quantity?, quantity_unit?,
 *         start_date?, end_date? }
 */
router.post('/productive-alliances', async (req, res, next) => {
  const { subjectId } = req.subject;
  const {
    title, buyer_org_id: buyerOrgId, farmer_institution_org_id: farmerInstitutionOrgId,
    government_officer_id: governmentOfficerId, commodity_code: commodityCode,
    government_support_note: governmentSupportNote, underlying_contract_id: underlyingContractId,
    business_plan_summary: businessPlanSummary, total_project_value: totalProjectValue,
    target_quantity: targetQuantity, quantity_unit: quantityUnit,
    start_date: startDate, end_date: endDate,
  } = req.body || {};

  if (!title || !String(title).trim()) return res.status(400).json({ error: 'title_required' });
  if (!buyerOrgId) return res.status(400).json({ error: 'buyer_org_id_required' });
  if (!farmerInstitutionOrgId) return res.status(400).json({ error: 'farmer_institution_org_id_required' });
  if (!governmentOfficerId) return res.status(400).json({ error: 'government_officer_id_required' });
  if (buyerOrgId === farmerInstitutionOrgId) {
    return res.status(400).json({ error: 'buyer_and_farmer_institution_must_differ' });
  }

  try {
    const agreement = await withSessionContext('platform', subjectId, async (client) => {
      const orgCheck = await client.query(
        `SELECT org_id FROM identity.organization WHERE org_id IN ($1, $2)`,
        [buyerOrgId, farmerInstitutionOrgId],
      );
      if (orgCheck.rows.length < 2) {
        throw Object.assign(new Error('องค์กรผู้ซื้อหรือสถาบันเกษตรกรไม่ถูกต้อง'), { statusCode: 400, errorCode: 'invalid_organization' });
      }
      const officerCheck = await client.query(
        `SELECT officer_id FROM identity.government_officer WHERE officer_id = $1 AND status = 'Active'`,
        [governmentOfficerId],
      );
      if (officerCheck.rows.length === 0) {
        throw Object.assign(new Error('ไม่พบเจ้าหน้าที่ภาครัฐ หรือบัญชีถูกปิดใช้งานแล้ว'), { statusCode: 400, errorCode: 'invalid_government_officer' });
      }

      const result = await client.query(
        `INSERT INTO alliance.agreement
           (title, commodity_code, buyer_org_id, farmer_institution_org_id, government_officer_id,
            government_support_note, underlying_contract_id, business_plan_summary,
            total_project_value, target_quantity, quantity_unit, start_date, end_date,
            created_by_subject_type, created_by_subject_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'platform', $14)
         RETURNING *`,
        [
          String(title).trim(), commodityCode || null, buyerOrgId, farmerInstitutionOrgId, governmentOfficerId,
          governmentSupportNote || null, underlyingContractId || null, businessPlanSummary || null,
          totalProjectValue || null, targetQuantity || null, quantityUnit || null,
          startDate || null, endDate || null, subjectId,
        ],
      );
      await logAccess(client, 'write', 'alliance.agreement', result.rows[0].agreement_id);
      return result.rows[0];
    });
    return res.status(201).json(agreement);
  } catch (err) {
    if (err.errorCode) return res.status(err.statusCode).json({ error: err.errorCode });
    if (err.code === '23514') return res.status(400).json({ error: 'invalid_agreement_fields' });
    return next(err);
  }
});

/**
 * PATCH /admin/productive-alliances/:id/status — body: { status }.
 * Deliberately a plain manual transition (no automatic state machine, see
 * grant_productive_alliance.sql's header note on MVP scope).
 */
router.patch('/productive-alliances/:id/status', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { status } = req.body || {};
  if (!status || !ALLIANCE_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: ALLIANCE_STATUSES });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const updateRes = await client.query(
        `UPDATE alliance.agreement SET status = $1, updated_at = now() WHERE agreement_id = $2 RETURNING agreement_id`,
        [status, id],
      );
      if (updateRes.rows.length === 0) return { notFound: true };
      await logAccess(client, 'write', 'alliance.agreement', id);
      return { ok: true };
    });
    if (result.notFound) return res.status(404).json({ error: 'agreement_not_found' });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/productive-alliances/:id/contributions — record a new
 * pledge from one of the 3 parties. Body: { party_role, contribution_type,
 * description, amount? }.
 */
router.post('/productive-alliances/:id/contributions', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const {
    party_role: partyRole, contribution_type: contributionType, description, amount,
  } = req.body || {};

  if (!ALLIANCE_PARTY_ROLES.includes(partyRole)) {
    return res.status(400).json({ error: 'invalid_party_role', valid: ALLIANCE_PARTY_ROLES });
  }
  if (!ALLIANCE_CONTRIBUTION_TYPES.includes(contributionType)) {
    return res.status(400).json({ error: 'invalid_contribution_type', valid: ALLIANCE_CONTRIBUTION_TYPES });
  }
  if (!description || !String(description).trim()) return res.status(400).json({ error: 'description_required' });
  if (amount !== undefined && amount !== null && Number(amount) < 0) {
    return res.status(400).json({ error: 'invalid_amount' });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const agreementRes = await client.query(`SELECT agreement_id FROM alliance.agreement WHERE agreement_id = $1`, [id]);
      if (agreementRes.rows.length === 0) return { notFound: true };

      const insertRes = await client.query(
        `INSERT INTO alliance.contribution
           (agreement_id, party_role, contribution_type, description, amount, recorded_by_subject_type, recorded_by_subject_id)
         VALUES ($1, $2, $3, $4, $5, 'platform', $6)
         RETURNING *`,
        [id, partyRole, contributionType, String(description).trim(), amount ?? null, subjectId],
      );
      await logAccess(client, 'write', 'alliance.contribution', insertRes.rows[0].contribution_id);
      return { contribution: insertRes.rows[0] };
    });
    if (result.notFound) return res.status(404).json({ error: 'agreement_not_found' });
    return res.status(201).json(result.contribution);
  } catch (err) {
    return next(err);
  }
});

/**
 * PATCH /admin/productive-alliances/:id/contributions/:contributionId —
 * body: { status }. Moving to 'disbursed' stamps disbursed_at; this never
 * touches ledger.* — see header note on scope.
 */
router.patch('/productive-alliances/:id/contributions/:contributionId', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id, contributionId } = req.params;
  const { status } = req.body || {};
  if (!ALLIANCE_CONTRIBUTION_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: ALLIANCE_CONTRIBUTION_STATUSES });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const updateRes = await client.query(
        `UPDATE alliance.contribution
            SET status = $1, disbursed_at = CASE WHEN $1 = 'disbursed' THEN now() ELSE disbursed_at END
          WHERE contribution_id = $2 AND agreement_id = $3
          RETURNING contribution_id`,
        [status, contributionId, id],
      );
      if (updateRes.rows.length === 0) return { notFound: true };
      await logAccess(client, 'write', 'alliance.contribution', contributionId);
      return { ok: true };
    });
    if (result.notFound) return res.status(404).json({ error: 'contribution_not_found' });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/productive-alliances/:id/commitments — add a milestone from
 * the agreed business plan. Body: { party_role, description, due_date? }.
 */
router.post('/productive-alliances/:id/commitments', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const { party_role: partyRole, description, due_date: dueDate } = req.body || {};

  if (!ALLIANCE_PARTY_ROLES.includes(partyRole)) {
    return res.status(400).json({ error: 'invalid_party_role', valid: ALLIANCE_PARTY_ROLES });
  }
  if (!description || !String(description).trim()) return res.status(400).json({ error: 'description_required' });

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const agreementRes = await client.query(`SELECT agreement_id FROM alliance.agreement WHERE agreement_id = $1`, [id]);
      if (agreementRes.rows.length === 0) return { notFound: true };

      const insertRes = await client.query(
        `INSERT INTO alliance.commitment
           (agreement_id, party_role, description, due_date, recorded_by_subject_type, recorded_by_subject_id)
         VALUES ($1, $2, $3, $4, 'platform', $5)
         RETURNING *`,
        [id, partyRole, String(description).trim(), dueDate || null, subjectId],
      );
      await logAccess(client, 'write', 'alliance.commitment', insertRes.rows[0].commitment_id);
      return { commitment: insertRes.rows[0] };
    });
    if (result.notFound) return res.status(404).json({ error: 'agreement_not_found' });
    return res.status(201).json(result.commitment);
  } catch (err) {
    return next(err);
  }
});

/**
 * PATCH /admin/productive-alliances/:id/commitments/:commitmentId —
 * body: { status, evidence_note? }. Moving to 'done' stamps completed_at.
 * "เลยกำหนด" (overdue) is a display-only derivation in the frontend
 * (due_date < today AND status = 'pending'), never written here — see
 * grant_productive_alliance.sql's COMMENT ON TABLE alliance.commitment.
 */
router.patch('/productive-alliances/:id/commitments/:commitmentId', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id, commitmentId } = req.params;
  const { status, evidence_note: evidenceNote } = req.body || {};
  if (!ALLIANCE_COMMITMENT_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'invalid_status', valid: ALLIANCE_COMMITMENT_STATUSES });
  }

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const updateRes = await client.query(
        `UPDATE alliance.commitment
            SET status = $1, evidence_note = COALESCE($2, evidence_note), updated_at = now(),
                completed_at = CASE WHEN $1 = 'done' THEN now() ELSE completed_at END
          WHERE commitment_id = $3 AND agreement_id = $4
          RETURNING commitment_id`,
        [status, evidenceNote || null, commitmentId, id],
      );
      if (updateRes.rows.length === 0) return { notFound: true };
      await logAccess(client, 'write', 'alliance.commitment', commitmentId);
      return { ok: true };
    });
    if (result.notFound) return res.status(404).json({ error: 'commitment_not_found' });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});


// ---------- คะแนนเครดิตด้วยโมเดลที่เรียนรู้จากข้อมูลจริง ----------
// Restored again 2026-11-17 — dropped a second time by commit 36f0a79
// ("Carbon Module3"), which was built on a stale copy of this file; the
// same commit also dropped the support inbox routes and the
// ORG_TYPE_ROLE_BUNDLE handling above, all restored verbatim from 36f0a79^.
// Earlier history: Restored 2026-08-27 — this exact route pair (POST /credit-model/retrain,
// GET /credit-model) was originally added in commit 70760bc ("AI Maching
// Scoring") together with grant_credit_model.sql, then accidentally
// dropped in a later large refactor commit (c1ed7ec) that never touched
// the SQL side — risk.credit_model / the ML branch inside risk.
// compute_credit_score() have been sitting in the database schema this
// whole time with no way to ever populate or activate them. Restoring
// verbatim (re-verified against the current schema — production.
// stage_calendar / contract.contract / contract.contract_party / credit.
// loan_repayment / produce.delivery / registry.production_unit / identity.
// farmer are all unchanged in shape since that commit) closes that gap:
// this is what actually lets risk.compute_credit_score() ever take its
// 'ml_logistic_regression' branch instead of always falling back to
// 'rule_based_fallback'. See grant_credit_model.sql's own doc comment for
// the full design rationale (why logistic regression, why gated on a
// minimum sample size, why the rule-based formula in 02_full_schema.sql's
// risk.compute_credit_score() is never removed — only optionally
// overridden when a sufficiently-trained model exists).
//
// MIN_TRAINING_SAMPLES / MIN_PER_CLASS are deliberately conservative for
// an early-stage pilot: below these, POST /admin/credit-model/retrain
// refuses to activate a new model and reports why, leaving whatever was
// previously active (or the rule-based formula, if nothing ever trained
// successfully) untouched.
const MIN_TRAINING_SAMPLES = 20;
const MIN_PER_CLASS = 5;
// 'plot_health' (grant_plot_ai.sql): share of the farmer's plots the
// satellite AI found nothing wrong with. risk.compute_credit_score() reads
// its weight only if the active model has one, so models trained before
// this key existed keep scoring exactly as before.
const CREDIT_MODEL_FEATURE_KEYS = ['production', 'contract', 'repayment', 'delivery', 'plot_health'];

/**
 * Computes the mean of an array of numbers, or `fallback` if the array is
 * empty (e.g. a factor no farmer in the training set has any history for).
 */
function mean(values, fallback) {
  if (values.length === 0) return fallback;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/**
 * Population standard deviation, with a floor of 1e-6 to avoid a
 * div-by-zero (or a wildly unstable z-score) when every training example
 * happens to share the exact same value for a feature.
 */
function stdDev(values, meanValue) {
  if (values.length === 0) return 1;
  const variance = values.reduce((s, v) => s + (v - meanValue) ** 2, 0) / values.length;
  return Math.max(Math.sqrt(variance), 1e-6);
}

function sigmoid(z) {
  return 1 / (1 + Math.exp(-z));
}

/**
 * Hand-written gradient-descent logistic regression — deliberately not a
 * library dependency (this stack has never had one; see
 * grant_credit_model.sql's doc comment) — over the 4 already-computed
 * rule-based factor ratios as features, L2-regularized to reduce
 * overfitting on what is likely still a small pilot-stage sample.
 * Returns fitted weights (object keyed by CREDIT_MODEL_FEATURE_KEYS),
 * bias, and training accuracy (fraction of training rows the fitted
 * model classifies correctly at a 0.5 threshold).
 */
function trainLogisticRegression(featureRows, labels, { epochs = 800, learningRate = 0.15, l2 = 0.02 } = {}) {
  const n = featureRows.length;
  const d = CREDIT_MODEL_FEATURE_KEYS.length;
  let weights = new Array(d).fill(0);
  let bias = 0;

  for (let epoch = 0; epoch < epochs; epoch += 1) {
    const gradW = new Array(d).fill(0);
    let gradB = 0;
    for (let i = 0; i < n; i += 1) {
      let z = bias;
      for (let j = 0; j < d; j += 1) z += featureRows[i][j] * weights[j];
      const pred = sigmoid(z);
      const error = pred - labels[i];
      for (let j = 0; j < d; j += 1) gradW[j] += error * featureRows[i][j];
      gradB += error;
    }
    for (let j = 0; j < d; j += 1) {
      weights[j] -= learningRate * (gradW[j] / n + l2 * weights[j]);
    }
    bias -= learningRate * (gradB / n);
  }

  let correct = 0;
  for (let i = 0; i < n; i += 1) {
    let z = bias;
    for (let j = 0; j < d; j += 1) z += featureRows[i][j] * weights[j];
    const predictedLabel = sigmoid(z) >= 0.5 ? 1 : 0;
    if (predictedLabel === labels[i]) correct += 1;
  }

  const weightsObj = {};
  CREDIT_MODEL_FEATURE_KEYS.forEach((key, idx) => { weightsObj[key] = weights[idx]; });

  return { weights: weightsObj, bias, accuracy: n > 0 ? correct / n : null };
}

/**
 * GET /admin/credit-model — current active model's metadata, or a flag
 * saying nothing has ever been activated (every farmer is still scored by
 * the original rule-based formula in that case). Never returns the raw
 * weights to the frontend beyond what's needed to show training
 * diagnostics — there's nothing sensitive in them, but there's also no UI
 * need to show the actual coefficients.
 */
router.get('/credit-model', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const active = await client.query(
        `SELECT model_id, trained_at, sample_size, positive_count, negative_count, training_accuracy, is_active
           FROM risk.credit_model
          WHERE is_active = true
          LIMIT 1`,
      );
      const history = await client.query(
        `SELECT model_id, trained_at, sample_size, positive_count, negative_count, training_accuracy, is_active, notes
           FROM risk.credit_model
          ORDER BY trained_at DESC
          LIMIT 20`,
      );
      return { active: active.rows[0] || null, history: history.rows };
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /admin/credit-model/retrain
 *
 * Pulls the SAME 4 factor ratios risk.compute_credit_score() already
 * computes per farmer (production-verification-on-time rate, contract-
 * completion rate, on-time-repayment rate, delivery-settlement rate),
 * fits a logistic regression against a label built from actual contract/
 * repayment outcomes (label = 1 "good" if every terminal contract this
 * farmer has ever had was 'completed' — none 'terminated'/'breached' — AND
 * every recorded repayment was 'paid_on_time'; label = 0 "risky" if either
 * had at least one bad outcome), and — ONLY if the result clears
 * MIN_TRAINING_SAMPLES/MIN_PER_CLASS — deactivates whatever model was
 * previously active and activates this new one.
 *
 * Farmers with NEITHER a terminal contract NOR a repayment record are
 * excluded entirely: there is no credit-relevant outcome to learn from for
 * them (matches risk.compute_credit_score()'s own "no signal → neutral
 * 50.00" treatment — this training step simply never sees them as
 * training examples, same underlying reasoning).
 *
 * Below the minimum thresholds, this is a NO-OP on risk.credit_model
 * (nothing is written) — the response explains why, and every farmer
 * keeps being scored however they were before this call (rule-based, or
 * whatever model was already active).
 */
router.post('/credit-model/retrain', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const { rows } = await client.query(`
        WITH per_farmer AS (
          SELECT
            f.farmer_id,
            (SELECT CASE WHEN count(*) = 0 THEN NULL
                         ELSE 100.0 * count(*) FILTER (WHERE sc.actual_date <= sc.planned_date) / count(*) END
               FROM production.stage_calendar sc
               JOIN production.crop_cycle cc ON cc.cycle_id = sc.cycle_id
               JOIN registry.production_unit pu ON pu.unit_id = cc.unit_id
              WHERE pu.owner_farmer_id = f.farmer_id AND sc.status = 'verified') AS production_factor,
            (SELECT count(DISTINCT c.contract_id) FILTER (WHERE c.status IN ('completed','terminated','breached'))
               FROM contract.contract c
               JOIN contract.contract_party cp ON cp.contract_id = c.contract_id
              WHERE cp.party_type = 'farmer' AND cp.party_id = f.farmer_id) AS contract_total,
            (SELECT count(DISTINCT c.contract_id) FILTER (WHERE c.status = 'completed')
               FROM contract.contract c
               JOIN contract.contract_party cp ON cp.contract_id = c.contract_id
              WHERE cp.party_type = 'farmer' AND cp.party_id = f.farmer_id) AS contract_completed,
            (SELECT count(r.repayment_id)
               FROM credit.loan_repayment r
               JOIN contract.contract c ON c.contract_id = r.contract_id
               JOIN contract.contract_party cp ON cp.contract_id = c.contract_id
              WHERE cp.party_type = 'farmer' AND cp.party_id = f.farmer_id) AS repayment_total,
            (SELECT count(r.repayment_id) FILTER (WHERE r.status = 'paid_on_time')
               FROM credit.loan_repayment r
               JOIN contract.contract c ON c.contract_id = r.contract_id
               JOIN contract.contract_party cp ON cp.contract_id = c.contract_id
              WHERE cp.party_type = 'farmer' AND cp.party_id = f.farmer_id) AS repayment_on_time,
            (SELECT CASE WHEN count(*) FILTER (WHERE d.status IN ('settled','rejected')) = 0 THEN NULL
                         ELSE 100.0 * count(*) FILTER (WHERE d.status = 'settled')
                              / count(*) FILTER (WHERE d.status IN ('settled','rejected')) END
               FROM produce.delivery d
               JOIN registry.production_unit pu ON pu.unit_id = d.unit_id
              WHERE pu.owner_farmer_id = f.farmer_id) AS delivery_factor
          FROM identity.farmer f
        )
        SELECT farmer_id, production_factor, delivery_factor,
               contract_total, contract_completed, repayment_total, repayment_on_time,
               CASE WHEN contract_total > 0 THEN 100.0 * contract_completed / contract_total ELSE NULL END AS contract_factor,
               CASE WHEN repayment_total > 0 THEN 100.0 * repayment_on_time / repayment_total ELSE NULL END AS repayment_factor
          FROM per_farmer
         WHERE COALESCE(contract_total, 0) > 0 OR COALESCE(repayment_total, 0) > 0
      `);

      // AI 4 (grant_plot_ai.sql): satellite plot-health factor per farmer.
      // Read separately so retraining still works on a database where that
      // migration has not been run yet (the factor is then simply absent).
      const plotHealth = new Map();
      try {
        const ph = await client.query(`
          SELECT pu.owner_farmer_id AS farmer_id,
                 100.0 * count(*) FILTER (WHERE a.risk_level = 'low')
                       / NULLIF(count(*) FILTER (WHERE a.risk_level IN ('low','medium','high')), 0) AS factor
            FROM ai.v_latest_assessment a
            JOIN registry.production_unit pu ON pu.unit_id = a.unit_id
           GROUP BY pu.owner_farmer_id`);
        ph.rows.forEach((r) => { if (r.factor !== null) plotHealth.set(r.farmer_id, Number(r.factor)); });
      } catch (phErr) {
        if (phErr.code !== '42P01') throw phErr; // this route runs in autocommit, so nothing to roll back
      }

      const trainingRows = rows.map((r) => ({
        plot_health: plotHealth.has(r.farmer_id) ? plotHealth.get(r.farmer_id) : null,
        production: r.production_factor === null ? null : Number(r.production_factor),
        contract: r.contract_factor === null ? null : Number(r.contract_factor),
        repayment: r.repayment_factor === null ? null : Number(r.repayment_factor),
        delivery: r.delivery_factor === null ? null : Number(r.delivery_factor),
        label: (
          (Number(r.contract_total) === 0 || Number(r.contract_completed) === Number(r.contract_total))
          && (Number(r.repayment_total) === 0 || Number(r.repayment_on_time) === Number(r.repayment_total))
        ) ? 1 : 0,
      }));

      const sampleSize = trainingRows.length;
      const positiveCount = trainingRows.filter((r) => r.label === 1).length;
      const negativeCount = sampleSize - positiveCount;

      if (sampleSize < MIN_TRAINING_SAMPLES || positiveCount < MIN_PER_CLASS || negativeCount < MIN_PER_CLASS) {
        return {
          activated: false,
          sample_size: sampleSize,
          positive_count: positiveCount,
          negative_count: negativeCount,
          min_training_samples: MIN_TRAINING_SAMPLES,
          min_per_class: MIN_PER_CLASS,
          reason: 'insufficient_data',
        };
      }

      // Per-feature mean/std — imputation mean is over only the farmers
      // who actually have that factor (production/delivery can be null
      // even for farmers included via contract/repayment history alone).
      const featureMeans = {};
      const featureStds = {};
      CREDIT_MODEL_FEATURE_KEYS.forEach((key) => {
        const observed = trainingRows.map((r) => r[key]).filter((v) => v !== null);
        const m = mean(observed, 50);
        featureMeans[key] = m;
        featureStds[key] = stdDev(observed, m);
      });

      const featureRows = trainingRows.map((r) => CREDIT_MODEL_FEATURE_KEYS.map((key) => {
        const raw = r[key] === null ? featureMeans[key] : r[key];
        return (raw - featureMeans[key]) / featureStds[key];
      }));
      const labels = trainingRows.map((r) => r.label);

      const { weights, bias, accuracy } = trainLogisticRegression(featureRows, labels);

      // Same `client` this whole route already has open (from the outer
      // withSessionContext call) — deliberately NOT a second nested
      // withSessionContext (that would open a wasted extra pool
      // connection for no benefit, since ROLE/session context are already
      // set on this one).
      await client.query('UPDATE risk.credit_model SET is_active = false WHERE is_active = true');
      const { rows: inserted } = await client.query(
        `INSERT INTO risk.credit_model
           (sample_size, positive_count, negative_count, feature_means, feature_stds, weights, bias, training_accuracy, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
         RETURNING model_id, trained_at, sample_size, positive_count, negative_count, training_accuracy`,
        // jsonb columns — explicit JSON.stringify rather than relying on
        // pg's implicit object->JSON serialization, since no other route
        // in this codebase writes a jsonb column from a JS-side parameter
        // (every other jsonb write in this project builds the JSON at the
        // SQL level via jsonb_build_object) — nothing to match here, so
        // being explicit removes any ambiguity.
        [sampleSize, positiveCount, negativeCount, JSON.stringify(featureMeans), JSON.stringify(featureStds), JSON.stringify(weights), bias, accuracy],
      );
      const model = inserted[0];
      await logAccess(client, 'write', 'risk.credit_model', model.model_id);

      return { activated: true, ...model };
    });

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});


// ============================================================
// Support Chat — admin (platform) side. See grant_support_chat.sql for
// the schema and support.js for the widget-side (every non-platform
// subject) half of this feature. Kept here rather than its own file,
// same convention as every other platform-only slice in this project
// (e.g. the /admin/product-listings* / /admin/service-listings* featured-
// listings routes above) — requirePlatform is already applied to this
// whole router via the router.use() at the top of this file.
// ============================================================

/**
 * GET /admin/support/conversations — every support conversation, newest
 * activity first. Resolves a human-readable subject_label the same
 * COALESCE(...)-over-LEFT-JOINs way procurement.js resolves
 * requester_name for its own polymorphic subject_type/subject_id pair —
 * extended to all four eligible subject types here (procurement.js only
 * ever needed farmer/organization).
 */
router.get('/support/conversations', async (req, res, next) => {
  const { subjectId } = req.subject;
  try {
    const rows = await withSessionContext('platform', subjectId, async (client) => {
      const result = await client.query(`
        SELECT c.conversation_id, c.subject_type, c.subject_id, c.status,
               c.unread_by_admin, c.last_message_at,
               COALESCE(f.full_name, o.org_name, om.full_name, g.full_name) AS subject_label,
               org2.org_name AS member_org_name
          FROM support.conversation c
          LEFT JOIN identity.farmer f
            ON c.subject_type = 'farmer' AND f.farmer_id = c.subject_id
          LEFT JOIN identity.organization o
            ON c.subject_type = 'organization' AND o.org_id = c.subject_id
          LEFT JOIN identity.organization_member om
            ON c.subject_type = 'organization_member' AND om.member_id = c.subject_id
          LEFT JOIN identity.organization org2
            ON om.org_id = org2.org_id
          LEFT JOIN identity.government_officer g
            ON c.subject_type = 'government_officer' AND g.officer_id = c.subject_id
         ORDER BY c.last_message_at DESC
      `);
      return result.rows;
    });
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /admin/support/conversations/:id/messages — full thread, oldest
 * first. Marks it read BY THE ADMIN (unread_by_admin -> false) as a side
 * effect — same "GET marks read" convention as GET /support/messages on
 * the widget side in support.js.
 */
router.get('/support/conversations/:id/messages', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  try {
    const messages = await withSessionContext('platform', subjectId, async (client) => {
      const result = await client.query(
        `SELECT message_id, sender_role, body, created_at
           FROM support.message
          WHERE conversation_id = $1
          ORDER BY created_at ASC`,
        [id],
      );
      await client.query(
        `UPDATE support.conversation SET unread_by_admin = false WHERE conversation_id = $1`,
        [id],
      );
      return result.rows;
    });
    res.json(messages);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /admin/support/conversations/:id/reply — body { message } →
 * appends a sender_role='admin' message and flips unread_by_user=true so
 * it surfaces back on the original subject's own widget the next time it
 * polls GET /support/messages. 404s if the conversation_id doesn't exist
 * (e.g. a stale tab after the conversation somehow disappeared) rather
 * than silently inserting an orphaned message.
 */
router.post('/support/conversations/:id/reply', async (req, res, next) => {
  const { subjectId } = req.subject;
  const { id } = req.params;
  const body = typeof req.body.message === 'string' ? req.body.message.trim() : '';
  if (!body) return res.status(400).json({ error: 'message_required' });
  if (body.length > 4000) return res.status(400).json({ error: 'message_too_long', max_length: 4000 });

  try {
    const result = await withSessionContext('platform', subjectId, async (client) => {
      const conv = await client.query(
        'SELECT conversation_id FROM support.conversation WHERE conversation_id = $1',
        [id],
      );
      if (conv.rows.length === 0) return { notFound: true };

      const msgResult = await client.query(
        `INSERT INTO support.message (conversation_id, sender_role, body)
              VALUES ($1, 'admin', $2)
         RETURNING message_id, sender_role, body, created_at`,
        [id, body],
      );
      await client.query(
        `UPDATE support.conversation
            SET unread_by_user = true, unread_by_admin = false, last_message_at = now(),
                updated_at = now(), status = 'open'
          WHERE conversation_id = $1`,
        [id],
      );
      return { message: msgResult.rows[0] };
    });
    if (result.notFound) return res.status(404).json({ error: 'conversation_not_found' });
    res.status(201).json(result.message);
  } catch (err) {
    next(err);
  }
});


module.exports = router;
