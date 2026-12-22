/**
 * สร้างบัญชีเกษตรกร/องค์กรในธุรกรรมของผู้เรียก — ใช้ร่วมกันระหว่างฟอร์มสมัครเดิม (routes/auth.js) และการเปิดบริการของสมาชิก (lib/memberSignup.js)
 * เลขสมาชิกออกให้โดยทริกเกอร์ (grant_national_member_m1.sql) · ตั้ง membership.attach ก่อนเรียก = ผูกกับสมาชิกที่มีอยู่ (m2)
 */
const crypto = require('crypto');

const { logAccess } = require('../db/pool');
const nationalIdLib = require('./nationalId');
const membership = require('./membershipClaim');
const provincial = require('./provincial');
const { TH_PROVINCE_NAME } = require('./thProvinces');

/** เลขทะเบียนสหกรณ์สำหรับเทียบซ้ำ: ตัดช่องว่าง/จุด ตัวพิมพ์เล็ก */
const coopRegKey = (v) => String(v || '').replace(/[\s.]/g, '').toLowerCase();
const httpError = (error, httpStatus) => Object.assign(new Error(error), { httpStatus });

/** ข้อผิดพลาดข้อมูลซ้ำ → รหัสที่หน้าเว็บรู้จัก (null = ไม่ใช่ข้อมูลซ้ำ) */
const DUPLICATE = {
  uq_farmer_phone: 'phone_already_registered',
  uq_farmer_national_id_hash: 'national_id_already_registered',
  farmer_auth_subject_id_key: 'subject_claim_collision',
  uq_organization_tax_id: 'tax_id_already_registered',
  organization_auth_subject_id_key: 'subject_claim_collision',
  uq_vendor_business_registration_no: 'tax_id_already_registered',
};
const duplicateOf = (err) => (err && err.code === '23505' ? DUPLICATE[err.constraint] || 'duplicate_value' : null);

/** @returns {{ id: string, claim: string }} */
async function createFarmer(client, { fullName, phone, nationalId, regionCode, districtCode, claims = [], referralCode }) {
  const nid = nationalIdLib.hash(nationalId);
  // Real OIDC signup would come back from the IdP with a `sub` claim already assigned; no IdP is connected, so we mint one.
  const claim = `oidc|farmer-${crypto.randomUUID()}`;
  // ช่วงที่ยังแปลงค่าแฮชเลขบัตรไม่ครบ ตรวจซ้ำทั้งรุ่นเก่าและใหม่
  const dup = await client.query('SELECT 1 FROM identity.farmer WHERE national_id_hash = ANY($1::text[]) LIMIT 1', [nationalIdLib.candidates(nationalId)]);
  if (dup.rows.length) throw Object.assign(new Error('duplicate national id'), { code: '23505', constraint: 'uq_farmer_national_id_hash' });
  const id = (await client.query(
    `INSERT INTO identity.farmer (full_name, phone, national_id_hash, region_code, district_code, auth_subject_id, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'pending_kyc') RETURNING farmer_id`,
    [fullName, phone, nid.hash, regionCode, districtCode, claim],
  )).rows[0].farmer_id;
  await nationalIdLib.markVersion(client, 'identity.farmer', id, nid.v);
  // Every subject needs a role grant before set_session_context() (and therefore RLS) will recognize it at all.
  await client.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('farmer', $1, 'farmer.self')`, [id]);
  await client.query('SELECT security.set_session_context($1, $2)', ['farmer', id]);
  await logAccess(client, 'write', 'identity.farmer', id);
  for (const c of claims) {
    // eslint-disable-next-line no-await-in-loop
    const row = await membership.createClaim(client, id, c, 'registration');
    // eslint-disable-next-line no-await-in-loop
    await logAccess(client, 'write', 'identity.membership_claim', row.claim_id);
  }
  await provincial.recordReferral(client, 'farmer', id, referralCode, regionCode);
  return { id, claim };
}

/** สหกรณ์: เลขทะเบียน (บังคับ) จำนวนสมาชิก (ไม่บังคับ) จังหวัดในทะเบียน — คืนข้อผิดพลาดหรือ null */
function checkCooperative({ regNo, memberCount, regionCode }) {
  if (regNo.length < 2 || regNo.length > 60) return { error: 'missing_required_fields', required: ['cooperative_registration_no'] };
  if (memberCount !== null && !(Number.isInteger(memberCount) && memberCount >= 0 && memberCount <= 1000000)) return { error: 'invalid_member_count' };
  if (!TH_PROVINCE_NAME[regionCode]) return { error: 'invalid_province_code' };
  return null;
}

/** extraRoles = บทบาทเพิ่มที่ขอพร้อมสมัคร (รออนุมัติแยกจากบทบาทหลัก) · @returns {{ id: string, claim: string }} */
async function createOrganization(client, { orgName, taxId, orgType, regionCode, districtCode, notifyEmail, cooperative = {}, extraRoles = [], referralCode }) {
  const claim = `oidc|org-${crypto.randomUUID()}`;
  if (orgType === 'Cooperative') {
    // สหกรณ์เดียวกันสมัครซ้ำ/สวมรอย: เลขทะเบียนนี้มีบัญชีสหกรณ์อยู่แล้ว
    const dup = (await client.query(
      `SELECT 1 FROM registry.cooperative_profile WHERE lower(regexp_replace(coalesce(cooperative_registration_no, ''), '[\\s.]', '', 'g')) = $1`, [coopRegKey(cooperative.regNo)],
    )).rows[0];
    if (dup) throw httpError('coop_registration_no_taken', 409);
  }
  const id = (await client.query(
    `INSERT INTO identity.organization (org_type, org_name, tax_id, kyb_status, auth_subject_id, region_code, district_code)
     VALUES ($1, $2, $3, 'Pending', $4, $5, $6) RETURNING org_id`,
    [orgType, orgName, taxId, claim, regionCode || null, districtCode || null],
  )).rows[0].org_id;
  if (notifyEmail) await client.query('UPDATE identity.organization SET notify_email = $2 WHERE org_id = $1', [id, notifyEmail]);
  // Same role-grant requirement as farmers — 'org.admin' matches every other seeded organization.
  await client.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'org.admin')`, [id]);
  await client.query('INSERT INTO partner.vendor_profile (org_id, business_registration_no) VALUES ($1, $2)', [id, taxId]);
  // The PRIMARY role (grant_organization_roles.sql) is kept in lockstep with kyb_status by POST /admin/organizations/:id/kyb-status;
  // any additional role gets its own row and its own approval.
  for (const role of [orgType, ...extraRoles.filter((r) => r !== orgType)]) {
    // eslint-disable-next-line no-await-in-loop
    await client.query(`INSERT INTO identity.organization_role (org_id, role_type, status) VALUES ($1, $2, 'Pending')`, [id, role]);
  }
  if (orgType === 'Cooperative') {
    // เหมือนสหกรณ์ที่ทีมงานจัดตั้ง (POST /admin/cooperatives): บทบาท coop.admin + ข้อมูลสหกรณ์ (จังหวัด/เลขทะเบียน)
    await client.query(`INSERT INTO identity.subject_role (subject_type, subject_id, role_code) VALUES ('organization', $1, 'coop.admin')`, [id]);
    const prov = (await client.query('SELECT province_code FROM registry.province WHERE province_name_th = $1', [TH_PROVINCE_NAME[regionCode]])).rows[0];
    if (!prov) throw httpError('invalid_province_code', 400);
    await client.query(
      `INSERT INTO registry.cooperative_profile (org_id, province_code, cooperative_registration_no, member_count_reported, notes)
       VALUES ($1, $2, $3, $4, 'สมัครเองผ่านหน้าเว็บ — รอทีมงานตรวจ KYB')`, [id, prov.province_code, cooperative.regNo, cooperative.memberCount],
    );
  }
  await client.query('SELECT security.set_session_context($1, $2)', ['organization', id]);
  await logAccess(client, 'write', 'identity.organization', id);
  // ลิงก์ชวนสมัครของตัวแทนจังหวัด (ไม่บังคับ · ตัวแทนชวนตัวแทนด้วยกันไม่นับ)
  if (orgType !== 'ProvincialAgent') await provincial.recordReferral(client, 'organization', id, referralCode, regionCode);
  return { id, claim };
}

module.exports = { createFarmer, createOrganization, checkCooperative, duplicateOf };
