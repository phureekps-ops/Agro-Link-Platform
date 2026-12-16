const express = require('express');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const { pool, withSessionContext, withServiceRole, logAccess } = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const membership = require('../lib/membershipClaim');
const A = require('../lib/authn');
const nationalIdLib = require('../lib/nationalId');
const adminAuth = require('../lib/adminAuth');

const router = express.Router();

const UNIQUE_VIOLATION = '23505';
const REGISTER_CONSTRAINT_ERRORS = {
  uq_farmer_phone: 'phone_already_registered',
  uq_farmer_national_id_hash: 'national_id_already_registered',
  farmer_auth_subject_id_key: 'subject_claim_collision',
};

// Organization types a service provider can self-register as through
// POST /auth/org-register. Deliberately excludes 'Bank' from
// identity.organization's full org_type list — that reads as a large
// regulated institution that wouldn't plausibly sign up through a public
// web form in a real deployment, unlike the genuine private-business
// categories below (all of which a real company could reasonably
// self-serve register as). 'Cooperative' and 'Mill' were also removed
// from this list per an explicit product decision (2026-07-24) — both
// values still exist in identity.organization's org_type domain (an org
// of either type could still be created directly, e.g. seeded), they just
// aren't offered on the public self-registration form anymore.
// 'VillageFund' was ADDED here 2026-08-17 (Farmer 360° View, see
// FARMER_360_ARCHITECTURE.md §6) — it was originally grouped with 'Bank'
// as "institutional," but in practice a village fund is a village-level
// committee, not a regulated institution, and there is no admin-side
// "create an organization" endpoint anywhere in this codebase to give it
// an alternative onboarding path (checked: admin.js only has
// KYB/role-status endpoints, no org-creation one) — self-registration
// (still gated behind Admin KYB approval same as every other type here)
// is the only path that costs a one-line change instead of new
// infrastructure.
// 'TractorService'/'DroneService'/'HarvesterService'/'TruckService' were
// CONSOLIDATED into a single 'MachineryService' entry on 2026-08-17 (see
// MULTI_ROLE_ORGANIZATION_ARCHITECTURE.md §5.1 + grant_machinery_service_
// consolidation.sql) — src/routes/machinery.js already treats all four (plus
// DryingYardService) as one unified portal with no per-type access
// difference, so offering four separate self-registration options never
// bought any real distinction. Same additive pattern as 'Cooperative'/
// 'Mill' above: the four individual values are NOT removed from the DB
// domain, only from this list — an org already registered as one of them
// keeps working unchanged. 'DryingYardService' is intentionally left as
// its own separate entry (not folded into 'MachineryService') — see that
// migration's own comment for why.
const ORG_SELF_REGISTER_TYPES = [
  'InputSupplier', 'Lender', 'Logistics', 'Buyer', 'VillageFund',
  'MachineryService', 'DryingYardService',
  // Added 2026-09-13 — two 'bundle' org_types that each cover several
  // business functions from day one (lending + machinery service + input
  // sales + produce buying, per the user's own request), rather than one
  // function like every org_type above. See
  // grant_farmer_aid_fund_community_enterprise.sql for the widened
  // org_type/role_type domain, and admin.js's POST /organizations/:id/kyb-
  // status for the bundle-grant logic that verifies all four underlying
  // business roles (Lender/MachineryService/InputSupplier/Buyer) the same
  // moment KYB is approved for one of these two types.
  'FarmerAidFund', 'AgriCommunityEnterprise',
  // Added 2026-11-25 — สหกรณ์ออมทรัพย์ (ผู้ให้กู้ในโมดูลสินเชื่อระหว่างสหกรณ์, grant_coop_lending.sql)
  'SavingsCooperative',
  'CreditUnion',
  // Added 2026-12-04 — หยงดิจิทัล (grant_rice_sourcing.sql, routes/ricetrade.js): หยง (RiceBroker) และโรงสี (Mill)
  // สมัครเองได้อีกครั้ง — 'Mill' เคยถูกนำออกจากรายการนี้ 2026-07-24 เพราะยังไม่มีพอร์ทัลรองรับ ตอนนี้มีพอร์ทัล frontend/ricetrade/ แล้ว
  'RiceBroker',
  'Mill',
  // Added 2026-12 — ระบบรวบรวมข้าว ระยะ 1 (grant_rice_procurement.sql): ผู้รวบรวมข้าว/ลานรับซื้อ
  'RiceCollector',
  // Added 2026-12 — ระบบจัดซื้อวัตถุดิบอาหารสัตว์ F1 (grant_feed_procurement_f1.sql): ผู้ขายวัตถุดิบอาหารสัตว์ (บทบาทรวม)
  'FeedSupplier',
  // 2026-12 ระบบจัดซื้อข้าว R4 (grant_rice_roles_r4.sql) — ผู้ตรวจคุณภาพภายนอก (รับงานตรวจล็อต/เที่ยวส่งมอบ ออกผลเข้า Quality Passport)
  'QualityInspector',
  // Added 2026-12-09 — สหกรณ์การเกษตรสมัครเองได้อีกครั้ง (กลับคำตัดสินใจ 2026-07-24 ตามที่ผู้ใช้ขอ):
  //   ต้องแจ้งเลขทะเบียนสหกรณ์ · รอทีมงานอนุมัติ KYB เหมือนประเภทอื่น (หน้า KYB แสดงผลจับคู่กับทะเบียนสหกรณ์ล่วงหน้า) ·
  //   อนุมัติแล้วเข้าพอร์ทัลสหกรณ์ครั้งแรก = เริ่มทดลองตามแพ็กเกจ T1 · POST /admin/cooperatives (ทีมงานจัดตั้งเอง) ยังใช้ได้ตามเดิม
  'Cooperative',
  // Added 2026-12-15 — ตัวแทน AgroLink ประจำจังหวัด (grant_provincial_agent_p1.sql, routes/provincialAgent.js):
  //   สมัครและผ่าน KYB แบบองค์กรอื่น · ทีมงานมอบเขตจังหวัดในหน้าแอดมินก่อนใช้พอร์ทัลตัวแทน
  'ProvincialAgent',
  // Added 2026-12-15 — 12 กลุ่มธุรกิจของ Provincial Portal SDS (grant_provincial_agent_p7.sql):
  //   ผู้จำหน่ายอาหารทะเล / เนื้อสัตว์ / ผักผลไม้ (อนุมัติแล้วได้บทบาทผู้รับซื้อด้วย — ดู admin.js ORG_TYPE_ROLE_BUNDLE) · บริษัทประกันภัย
  'SeafoodSupplier', 'MeatSupplier', 'ProduceSupplier', 'InsuranceCompany',
];

// Added 2026-09-06, three explicit requests in sequence: first Buyer,
// MachineryService, Logistics, and InputSupplier had to declare their
// จังหวัด/อำเภอ at registration; a follow-up message ("ส่วนผู้ปล่อยกู้/
// กองทุนหมู่บ้าน/บริการลานตากข้าวให้แจ้งจังหวัดและอำเภอด้วย") extended the
// same requirement to the 3 remaining self-registerable org_types (Lender,
// VillageFund, DryingYardService) — so this is now simply EVERY
// self-registerable org_type, with no exceptions. Kept as its own alias
// (rather than inlining ORG_SELF_REGISTER_TYPES everywhere below) so the
// two concepts stay readable as separate rules even though they happen to
// currently be the same list — a future org_type added to
// ORG_SELF_REGISTER_TYPES without a location requirement would just need
// this line changed to name only the types that still need it.
const ORG_TYPES_REQUIRING_LOCATION = ORG_SELF_REGISTER_TYPES;
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const provincial = require('../lib/provincial');
/** เลขทะเบียนสหกรณ์สำหรับเทียบซ้ำ: ตัดช่องว่าง/จุด ตัวพิมพ์เล็ก */
const coopRegKey = (v) => String(v || '').replace(/[\s.]/g, '').toLowerCase();
const ORG_REGISTER_CONSTRAINT_ERRORS = {
  uq_organization_tax_id: 'tax_id_already_registered',
  organization_auth_subject_id_key: 'subject_claim_collision',
  uq_vendor_business_registration_no: 'tax_id_already_registered',
};

// national_id_hash exists specifically so the raw national ID is never
// stored — only a one-way hash of it: HMAC(NATIONAL_ID_PEPPER, SHA-256) when
// the pepper is set, plain SHA-256 otherwise — see src/lib/nationalId.js.

// Real OIDC signup would come back from the IdP with a `sub` claim already
// assigned. Since no IdP is connected here (same mock as /auth/login), we
// mint one ourselves so this new farmer has something to log in with next
// time — and so this request can auto-issue a session token immediately.
function generateAuthSubjectId() {
  return `oidc|farmer-${crypto.randomUUID()}`;
}

function generateOrgAuthSubjectId() {
  return `oidc|org-${crypto.randomUUID()}`;
}

/**
 * POST /auth/login
 * Body: { external_subject_claim: string }
 *
 * SIMPLIFICATION / MOCK, called out explicitly in the README:
 * In a real deployment, `external_subject_claim` would be the `sub` claim of
 * an already-verified OIDC token (verified against the IdP's JWKS by an
 * upstream gateway or by this service). This sandbox has no IdP connected,
 * so the caller passes the claim value directly and we trust it as-is, then
 * resolve it to an internal (subjectType, subjectId) via the same
 * security.resolve_subject_from_external_claim() function Layer 8 designed
 * for exactly this purpose. Everything downstream of login (JWT issuance,
 * RLS, audit) is real.
 *
 * This query runs on the raw pool (agrolink_backend), NOT through
 * withSessionContext — there is no identity to set session context for yet;
 * that's precisely what this call resolves. agrolink_backend was granted a
 * direct EXECUTE on this one function for exactly this pre-identity step.
 */
router.post('/login', async (req, res, next) => {
  const { external_subject_claim } = req.body || {};

  if (!external_subject_claim || typeof external_subject_claim !== 'string') {
    return res.status(400).json({ error: 'external_subject_claim_required' });
  }

  try {
    const result = await pool.query(
      'SELECT subject_type, subject_id FROM security.resolve_subject_from_external_claim($1)',
      [external_subject_claim],
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'unrecognized_subject_claim' });
    }

    const { subject_type: subjectType, subject_id: subjectId } = result.rows[0];

    // เข้าสู่ระบบจริง (grant_auth_login.sql, routes/authn.js): เมื่อเปิด OTP/LINE แล้ว รหัสเดิมนี้
    // ใช้ได้เพื่อ "ผูกเบอร์มือถือ/LINE ครั้งแรก" เท่านั้น — ได้ bind_token (30 นาที) แทน session
    // ผูกสำเร็จ (หรือเข้าด้วยเบอร์ที่สมัครไว้) แล้วรหัสนี้ถูกปลดระวาง ใช้อีกไม่ได้
    // AUTH_LEGACY_CLAIM_LOGIN=allow = ทางหนีไฟ ให้รหัสเดิมเข้าได้เหมือนเดิม
    const m = A.methods();
    if (m.binding_required && A.SUBJECT_TYPES.includes(subjectType)) {
      let legacy = null;
      try {
        legacy = await withServiceRole(async (c) => {
          const r = (await c.query('SELECT retired_at FROM authn.legacy_claim WHERE subject_type = $1 AND subject_id = $2', [subjectType, subjectId])).rows[0];
          if (r && r.retired_at) return { retired: true };
          await c.query(
            `INSERT INTO authn.legacy_claim (subject_type, subject_id) VALUES ($1, $2) ON CONFLICT (subject_type, subject_id) DO NOTHING`,
            [subjectType, subjectId],
          );
          const d = (await require('./authn').helpers.describe(c, [{ type: subjectType, id: subjectId }]))[0];
          return { retired: false, displayName: d ? d.display_name : null };
        });
      } catch (e) {
        if (!adminAuth.isMissingSchema(e)) throw e;
        console.warn('[auth] OTP/LINE configured but grant_auth_login.sql not applied — legacy claim login still allowed');
      }
      if (legacy && legacy.retired) {
        return res.status(401).json({ error: 'legacy_claim_retired' });
      }
      if (legacy) {
        return res.status(403).json({
          error: 'binding_required',
          bind_token: A.signAux('bind', { st: subjectType, sid: subjectId }, '30m'),
          display_name: legacy.displayName,
          methods: { phone_otp: m.phone_otp, line: m.line },
        });
      }
    }

    const token = jwt.sign(
      { subjectType, subjectId, typ: 'access', amr: ['legacy'] },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '8h' },
    );

    return res.json({
      access_token: token,
      token_type: 'Bearer',
      expires_in: process.env.JWT_EXPIRES_IN || '8h',
      subject_type: subjectType,
      subject_id: subjectId,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /auth/register
 * Body: { full_name, phone, national_id, region_code, district_code }
 *
 * Creates a new farmer (identity.farmer, status='pending_kyc') and
 * immediately signs them in — matches how most real signup flows behave,
 * and avoids a confusing extra step where the farmer has to somehow know
 * to go log in with a claim they never saw.
 *
 * identity.farmer has no RLS policies (verified: no forced-RLS on this
 * table), so this only needs SET ROLE agrolink_app, via withServiceRole() —
 * there is no existing subject to set session context to until the INSERT
 * below returns a farmer_id. Once it has one, it sets session context to
 * that brand-new farmer just long enough to log the registration itself via
 * audit.log_access(), on the same client, before releasing.
 *
 * `district_code` (added 2026-09-06, grant_farmer_district.sql) is required
 * here the same way region_code already is, even though the underlying
 * column is nullable — see that migration's own doc comment for why the
 * column itself stays nullable while this endpoint still requires it for
 * every new registration. Same free-text convention as region_code: no
 * FK/lookup table, validated client-side only against TH_DISTRICTS
 * (frontend/js/districts.js).
 */
/**
 * GET /auth/member-organizations?q=&province=&type= — ค้นหาหน่วยงาน (ไม่ต้อง login) สำหรับช่อง
 * "เป็นสมาชิกสหกรณ์/หน่วยงาน" ในฟอร์มสมัคร: สหกรณ์ วิสาหกิจชุมชน กองทุนหมู่บ้าน กองทุนช่วยเหลือเกษตรกร
 * ธนาคาร/ผู้ให้สินเชื่อ ที่ผ่าน KYB แล้ว. คืนเฉพาะชื่อ ประเภท จังหวัด (ต้องมี q ≥ 2 ตัวอักษร หรือ province/province_name)
 * ดู src/lib/membershipClaim.js / grant_membership_claim.sql
 */
router.get('/member-organizations', async (req, res, next) => {
  try {
    const rows = await withServiceRole((client) => membership.searchOrganizations(client, {
      q: req.query.q, province: req.query.province, provinceName: req.query.province_name, type: req.query.type,
    }));
    // ผลเกินที่แสดง (ชื่อ 50 / ทั้งจังหวัด 200) → หน้าเว็บบอกให้พิมพ์ชื่อเพื่อค้นหาให้แคบลง (ไม่ตัดรายการเงียบ ๆ)
    res.set('X-Has-More', rows.hasMore ? '1' : '0');
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.post('/register', async (req, res, next) => {
  const {
    full_name: fullName,
    phone,
    national_id: nationalId,
    region_code: regionCode,
    district_code: districtCode,
    // ไม่บังคับ: [{ org_id, member_no?, farmer_note? }] สูงสุด 5 — เกษตรกรแจ้งว่าเป็นสมาชิกสหกรณ์/หน่วยงาน
    // (สถานะ "รอหน่วยงานยืนยัน" — ดู grant_membership_claim.sql)
    memberships,
    // ไม่บังคับ: รหัสลิงก์ชวนสมัครของตัวแทนจังหวัด (grant_provincial_agent_p1.sql) — รหัสผิด/ปิดแล้ว = ข้าม ไม่ทำให้การสมัครล้ม
    referral_code: referralCode,
  } = req.body || {};

  if (!fullName || !phone || !nationalId || !regionCode || !districtCode) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['full_name', 'phone', 'national_id', 'region_code', 'district_code'],
    });
  }

  const nid = nationalIdLib.hash(nationalId);
  const authSubjectId = generateAuthSubjectId();

  try {
    const farmerId = await withServiceRole(async (client) => {
      // ตรวจหน่วยงานที่แจ้งก่อนสร้างบัญชี (หน่วยงานผิด = ไม่สร้างบัญชีครึ่ง ๆ กลาง ๆ)
      let claims = await membership.validateClaims(client, memberships);
      if (claims.length && !(await client.query(`SELECT to_regclass('identity.membership_claim') IS NOT NULL AS ok`)).rows[0].ok) {
        console.warn('[register] grant_membership_claim.sql not applied — membership claims skipped');
        claims = [];
      }
      await client.query('BEGIN');
      try {
      // ช่วงที่ยังแปลงค่าแฮชเลขบัตรไม่ครบ ตรวจซ้ำทั้งรุ่นเก่าและใหม่
      const dup = await client.query('SELECT 1 FROM identity.farmer WHERE national_id_hash = ANY($1::text[]) LIMIT 1', [nationalIdLib.candidates(nationalId)]);
      if (dup.rows.length) {
        const e = new Error('duplicate national id');
        e.code = UNIQUE_VIOLATION;
        e.constraint = 'uq_farmer_national_id_hash';
        throw e;
      }
      const { rows } = await client.query(
        `INSERT INTO identity.farmer (full_name, phone, national_id_hash, region_code, district_code, auth_subject_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending_kyc')
         RETURNING farmer_id`,
        [fullName, phone, nid.hash, regionCode, districtCode, authSubjectId],
      );
      const newFarmerId = rows[0].farmer_id;
      await nationalIdLib.markVersion(client, 'identity.farmer', newFarmerId, nid.v);

      // Every subject needs a role grant before set_session_context() (and
      // therefore RLS) will recognize them at all — every previously-seeded
      // farmer already had one; a brand-new registration needs it created
      // here. 'farmer.self' matches the role already used for every other
      // seeded farmer.
      await client.query(
        `INSERT INTO identity.subject_role (subject_type, subject_id, role_code)
         VALUES ('farmer', $1, 'farmer.self')`,
        [newFarmerId],
      );

      await client.query('SELECT security.set_session_context($1, $2)', ['farmer', newFarmerId]);
      await logAccess(client, 'write', 'identity.farmer', newFarmerId);
      for (const claim of claims) {
        const row = await membership.createClaim(client, newFarmerId, claim, 'registration');
        await logAccess(client, 'write', 'identity.membership_claim', row.claim_id);
      }
      await provincial.recordReferral(client, 'farmer', newFarmerId, referralCode, regionCode);
      await client.query('COMMIT');
      return newFarmerId;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      }
    });

    const token = jwt.sign(
      { subjectType: 'farmer', subjectId: farmerId },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '8h' },
    );

    return res.status(201).json({
      access_token: token,
      token_type: 'Bearer',
      expires_in: process.env.JWT_EXPIRES_IN || '8h',
      subject_type: 'farmer',
      subject_id: farmerId,
      status: 'pending_kyc',
      // ช่องทางเข้าสู่ระบบครั้งต่อไป: เปิด OTP แล้วใช้เบอร์ที่สมัครได้เลย · มีแค่ LINE ให้หน้าเว็บชวนผูก LINE
      login_methods: A.methods(),
    });
  } catch (err) {
    if (membership.sendClaimError(res, err)) return undefined;
    if (err.code === UNIQUE_VIOLATION) {
      const reason = REGISTER_CONSTRAINT_ERRORS[err.constraint] || 'duplicate_value';
      return res.status(409).json({ error: reason });
    }
    return next(err);
  }
});

/**
 * POST /auth/org-register
 * Body: { org_name, tax_id, org_type, region_code?, district_code? }
 *
 * region_code/district_code (added 2026-09-06, grant_org_district.sql)
 * are required for every self-registerable org_type (see
 * ORG_TYPES_REQUIRING_LOCATION, currently == ORG_SELF_REGISTER_TYPES —
 * this started scoped to just 4 types and was widened to all of them by a
 * same-day follow-up request). Same free-text convention as
 * identity.farmer.region_code/district_code: no FK/lookup table,
 * validated only client-side.
 *
 * Self-service sign-up for service-provider organizations (lenders, buyers,
 * cooperatives, mills, input suppliers, and farm-machinery/mechanization
 * services — see ORG_SELF_REGISTER_TYPES above). Before this endpoint,
 * every organization in the system was inserted directly via a superuser
 * connection during seeding; there was no way for a new business to apply
 * to join AgroLink through the API at all — this was a documented gap in
 * both READMEs. This closes the *submission* half of the KYB loop; the
 * Platform Ops admin slice (`src/routes/admin.js`) already covers the
 * *approval* half.
 *
 * The new organization always lands at kyb_status = 'Pending' — nothing
 * here auto-approves. A brand-new `partner.vendor_profile` row is also
 * created (using `tax_id` as `business_registration_no`, a real
 * simplification: a real deployment would collect these as two distinct
 * numbers, not assume they're the same value) so that once Platform Ops
 * approves the KYB application, `partner.activate_vendor()` — which
 * requires an existing `vendor_profile` row before it will do anything —
 * finds one immediately, matching the flow already verified for seeded
 * organizations.
 *
 * Like farmer registration, this mints a fresh mock OIDC claim
 * (`oidc|org-<uuid>`) since no real IdP is connected, and auto-issues a
 * session JWT. Unlike farmer registration, logging in immediately does NOT
 * guarantee full portal access: `GET /lender/dashboard`, `GET /buyer/dashboard`,
 * `GET /machinery/dashboard`, and `GET /inputsupplier/dashboard` all now
 * require `kyb_status = 'Verified'` (see the `requireLenderOrg`/
 * `requireBuyerOrg`/`requireMachineryOrg`/`requireInputSupplierOrg` update
 * in their own route files) — a newly self-registered org sees a "your
 * application is under review" state in that portal instead of live data
 * until Platform Ops approves it. Organization types with no dedicated
 * portal at all yet (Logistics — the only remaining self-registerable type
 * without one, now that Cooperative and Mill were removed from
 * self-registration entirely) simply get a registration-received
 * confirmation on the frontend — there's nowhere else to log into yet.
 * TractorService, DroneService,
 * HarvesterService, TruckService, and DryingYardService all share ONE
 * portal (`frontend/machinery/`) — see `src/routes/machinery.js`. InputSupplier
 * has its own dedicated portal (`frontend/inputsupplier/`) — a product
 * catalog, not a rate card — see `src/routes/inputsupplier.js`.
 */
router.post('/org-register', async (req, res, next) => {
  const {
    org_name: orgName,
    tax_id: taxId,
    org_type: orgType,
    region_code: regionCode,
    district_code: districtCode,
    cooperative_registration_no: coopRegNoRaw,
    member_count_reported: memberCountRaw,
    notify_email: notifyEmailRaw,
    referral_code: referralCode,
  } = req.body || {};
  // อีเมลรับแจ้งเตือน (ไม่บังคับ) เช่น แจ้งเปิดตลาดประมูล — grant_market_open_schedule.sql
  const notifyEmail = String(notifyEmailRaw || '').trim().toLowerCase() || null;
  if (notifyEmail && (notifyEmail.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(notifyEmail))) {
    return res.status(400).json({ error: 'invalid_email' });
  }
  const coopRegNo = String(coopRegNoRaw || '').trim();
  const memberCount = memberCountRaw === undefined || memberCountRaw === null || memberCountRaw === '' ? null : Number(memberCountRaw);

  if (!orgName || !taxId || !orgType) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['org_name', 'tax_id', 'org_type'],
    });
  }
  if (!ORG_SELF_REGISTER_TYPES.includes(orgType)) {
    return res.status(400).json({ error: 'invalid_org_type', valid: ORG_SELF_REGISTER_TYPES });
  }
  if (ORG_TYPES_REQUIRING_LOCATION.includes(orgType) && (!regionCode || !districtCode)) {
    return res.status(400).json({
      error: 'missing_required_fields',
      required: ['region_code', 'district_code'],
      detail: `org_type '${orgType}' requires region_code and district_code`,
    });
  }

  // สหกรณ์การเกษตร: เลขทะเบียนสหกรณ์ (บังคับ) · จำนวนสมาชิก (ไม่บังคับ) · จังหวัดต้องอยู่ในทะเบียนจังหวัด
  if (orgType === 'Cooperative') {
    if (coopRegNo.length < 2 || coopRegNo.length > 60) {
      return res.status(400).json({ error: 'missing_required_fields', required: ['cooperative_registration_no'] });
    }
    if (memberCount !== null && !(Number.isInteger(memberCount) && memberCount >= 0 && memberCount <= 1000000)) {
      return res.status(400).json({ error: 'invalid_member_count' });
    }
    if (!TH_PROVINCE_NAME[regionCode]) return res.status(400).json({ error: 'invalid_province_code' });
  }

  const authSubjectId = generateOrgAuthSubjectId();

  try {
    const orgId = await withServiceRole(async (client) => {
      // ทั้งหมดในธุรกรรมเดียว — สร้างไม่ครบ (เช่น ข้อมูลสหกรณ์ไม่ผ่าน) = ไม่เหลือบัญชีค้าง
      await client.query('BEGIN');
      try {
        if (orgType === 'Cooperative') {
          // สหกรณ์เดียวกันสมัครซ้ำ/สวมรอย: เลขทะเบียนนี้มีบัญชีสหกรณ์อยู่แล้ว
          const dup = (await client.query(
            `SELECT 1 FROM registry.cooperative_profile WHERE lower(regexp_replace(coalesce(cooperative_registration_no, ''), '[\\s.]', '', 'g')) = $1`,
            [coopRegKey(coopRegNo)],
          )).rows[0];
          if (dup) throw Object.assign(new Error('coop_registration_no_taken'), { httpStatus: 409 });
        }
        const { rows } = await client.query(
          `INSERT INTO identity.organization (org_type, org_name, tax_id, kyb_status, auth_subject_id, region_code, district_code)
           VALUES ($1, $2, $3, 'Pending', $4, $5, $6)
           RETURNING org_id`,
          [orgType, orgName, taxId, authSubjectId, regionCode || null, districtCode || null],
        );
        const newOrgId = rows[0].org_id;
        if (notifyEmail) await client.query('UPDATE identity.organization SET notify_email = $2 WHERE org_id = $1', [newOrgId, notifyEmail]);

        // Every subject needs a role grant before set_session_context() (and
        // therefore RLS) will recognize them — 'org.admin' matches the role
        // already used for every other seeded organization.
        await client.query(
          `INSERT INTO identity.subject_role (subject_type, subject_id, role_code)
           VALUES ('organization', $1, 'org.admin')`,
          [newOrgId],
        );

        await client.query(
          `INSERT INTO partner.vendor_profile (org_id, business_registration_no)
           VALUES ($1, $2)`,
          [newOrgId, taxId],
        );

        // This org's PRIMARY role — see grant_organization_roles.sql. Kept in
        // lockstep with identity.organization.kyb_status by the admin
        // kyb-status endpoint (src/routes/admin.js), so this row starts
        // 'Pending' exactly like kyb_status does and both flip to
        // 'Verified'/'Rejected' together in that one existing admin action —
        // a brand-new org's first role needs no extra approval step beyond
        // what already existed before multi-role support. Any ADDITIONAL
        // role requested later (POST /organization/roles) gets its own,
        // separate row and separate approval.
        await client.query(
          `INSERT INTO identity.organization_role (org_id, role_type, status)
           VALUES ($1, $2, 'Pending')`,
          [newOrgId, orgType],
        );

        if (orgType === 'Cooperative') {
          // เหมือนสหกรณ์ที่ทีมงานจัดตั้ง (POST /admin/cooperatives): บทบาท coop.admin + ข้อมูลสหกรณ์ (จังหวัด/เลขทะเบียน)
          await client.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'coop.admin')`, [newOrgId]);
          const prov = (await client.query('SELECT province_code FROM registry.province WHERE province_name_th = $1', [TH_PROVINCE_NAME[regionCode]])).rows[0];
          if (!prov) throw Object.assign(new Error('invalid_province_code'), { httpStatus: 400 });
          await client.query(
            `INSERT INTO registry.cooperative_profile (org_id, province_code, cooperative_registration_no, member_count_reported, notes)
             VALUES ($1, $2, $3, $4, 'สมัครเองผ่านหน้าเว็บ — รอทีมงานตรวจ KYB')`,
            [newOrgId, prov.province_code, coopRegNo, memberCount],
          );
        }

        await client.query('SELECT security.set_session_context($1, $2)', ['organization', newOrgId]);
        await logAccess(client, 'write', 'identity.organization', newOrgId);
        // ลิงก์ชวนสมัครของตัวแทนจังหวัด (ไม่บังคับ · ตัวแทนชวนตัวแทนด้วยกันไม่นับ)
        if (orgType !== 'ProvincialAgent') await provincial.recordReferral(client, 'organization', newOrgId, referralCode, regionCode);

        await client.query('COMMIT');
        return newOrgId;
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      }
    });

    const token = jwt.sign(
      { subjectType: 'organization', subjectId: orgId },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '8h' },
    );

    return res.status(201).json({
      access_token: token,
      token_type: 'Bearer',
      expires_in: process.env.JWT_EXPIRES_IN || '8h',
      subject_type: 'organization',
      subject_id: orgId,
      org_type: orgType,
      kyb_status: 'Pending',
      // Added 2026-08-23: previously this mock OIDC "sub claim" was minted
      // and stored (see generateOrgAuthSubjectId() above) but never once
      // returned to the caller — the frontend silently stashed the session
      // JWT in localStorage and moved on. That JWT expires (JWT_EXPIRES_IN,
      // default 8h), and the org has no real password — POST /auth/login
      // (see below) requires re-presenting this EXACT claim string to sign
      // in again. With no way to see it, an org that logs out, switches
      // browsers, or just waits out the session was permanently locked out
      // of an account Platform Ops had already approved. Returning it here
      // lets the frontend show it once, right after registration, with an
      // explicit "save this" prompt (see frontend/js/register-provider.js).
      // This is still not a real credential (no hashing, no rotation,
      // whoever holds the string gets in) — just closing the "there is
      // literally no way back in" gap while the mock-OIDC design stands.
      external_subject_claim: authSubjectId,
      // เมื่อเปิด OTP/LINE แล้ว รหัสข้างบนใช้ได้เพื่อผูกเบอร์/LINE ครั้งแรกเท่านั้น (routes/authn.js)
      login_methods: A.methods(),
    });
  } catch (err) {
    if (err.httpStatus) return res.status(err.httpStatus).json({ error: err.message });
    if (err.code === UNIQUE_VIOLATION) {
      const reason = ORG_REGISTER_CONSTRAINT_ERRORS[err.constraint] || 'duplicate_value';
      return res.status(409).json({ error: reason });
    }
    return next(err);
  }
});

/**
 * POST /auth/admin-login
 * Body: { passcode: string }
 *
 * SIMPLIFICATION / MOCK, called out explicitly in the README and in .env:
 * there is no per-admin identity table in this sandbox — no individual ops
 * accounts, no MFA, no real SSO — so a single shared passcode (from
 * ADMIN_PASSCODE in .env) stands in for "is this an authorized platform
 * operator at all". Every successful admin login is issued the SAME
 * subject_id-less 'platform' identity; audit.access_log therefore cannot
 * distinguish WHICH ops staff member performed a given action, only that
 * *a* platform operator did. A real deployment needs real per-admin
 * accounts precisely so that audit trail exists.
 *
 * subject_id is intentionally omitted from the token: security.
 * set_session_context() already treats subject_type='platform' as the one
 * case that needs no subject_id and no identity.subject_role row at all
 * (see that function's definition) — this was designed into Layer 8
 * specifically for platform-level operations, just never had an API path
 * exercising it until now.
 */
router.post('/admin-login', async (req, res, next) => {
  const { passcode } = req.body || {};

  if (!passcode || typeof passcode !== 'string') {
    return res.status(400).json({ error: 'passcode_required' });
  }

  try {
    // บัญชีผู้ดูแลรายบุคคล (grant_auth_login.sql): เมื่อมีผู้ดูแลคนแรกแล้ว ปิดการเข้าด้วยรหัสกลาง
    // ใช้ POST /auth/admin/login (อีเมล + รหัสผ่าน + รหัส 6 หลักจากแอป Authenticator) แทน
    const st = await adminAuth.adminState();
    if (st.migrated && st.count > 0) {
      return res.status(410).json({ error: 'passcode_login_disabled' });
    }
    const want = process.env.ADMIN_PASSCODE || '';
    const same = want.length > 0 && crypto.timingSafeEqual(
      crypto.createHash('sha256').update(passcode).digest(), crypto.createHash('sha256').update(want).digest(),
    );
    if (!same) {
      return res.status(401).json({ error: 'invalid_passcode' });
    }

    const token = jwt.sign(
      { subjectType: 'platform', typ: 'access', amr: ['passcode'] },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '8h' },
    );

    return res.json({
      access_token: token,
      token_type: 'Bearer',
      expires_in: process.env.JWT_EXPIRES_IN || '8h',
      subject_type: 'platform',
      subject_id: null,
      bootstrap_required: st.migrated,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /auth/session/current
 * Requires a valid Bearer token. Mirrors the intent of the
 * g14_rls_rbac_enforcement.yaml "who am I" endpoint from Layer 8 — echoes
 * back the resolved identity plus a friendly display name where available,
 * proving the token → session-context path actually works end to end.
 */
router.get('/session/current', requireAuth, async (req, res, next) => {
  const { subjectType, subjectId } = req.subject;

  try {
    const displayName = await withSessionContext(subjectType, subjectId, async (client) => {
      if (subjectType === 'farmer') {
        const { rows } = await client.query(
          'SELECT full_name FROM identity.farmer WHERE farmer_id = $1',
          [subjectId],
        );
        return rows[0] ? rows[0].full_name : null;
      }
      return null;
    });

    return res.json({ subject_type: subjectType, subject_id: subjectId, display_name: displayName });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
