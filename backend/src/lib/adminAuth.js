/**
 * สถานะบัญชีผู้ดูแลระบบรายบุคคล (authn.platform_admin) สำหรับ middleware requirePlatform
 *
 *   - ยังไม่รัน grant_auth_login.sql หรือยังไม่มีผู้ดูแลสักคน → ทำงานแบบเดิม (รหัสกลาง ADMIN_PASSCODE)
 *   - มีผู้ดูแลอย่างน้อย 1 คนแล้ว → token ต้องมี adminId ของบัญชีที่ยังใช้งานอยู่ · token รหัสกลางเดิมใช้ไม่ได้
 *   - ทุกคำขอที่เปลี่ยนข้อมูล (ไม่ใช่ GET) ถูกบันทึกลง authn.admin_action_log พร้อม admin_id
 *
 * cache สั้น ๆ ในหน่วยความจำเพื่อไม่ให้ทุกคำขอต้องถามฐานข้อมูล · ปิดบัญชี/ล้าง MFA แล้วเรียก invalidate()
 */
const { withServiceRole } = require('../db/pool');
const A = require('./authn');

const TTL_MS = 30000;
let countCache = null; // { at, value: { migrated, count } }
const adminCache = new Map(); // adminId → { at, row }

function isMissingSchema(e) {
  return ['42P01', '3F000', '42703'].includes(e && e.code);
}

async function adminState() {
  if (countCache && Date.now() - countCache.at < TTL_MS) return countCache.value;
  let value;
  try {
    const n = await withServiceRole(async (c) => (await c.query('SELECT count(*)::int AS n FROM authn.platform_admin')).rows[0].n);
    value = { migrated: true, count: n };
  } catch (e) {
    if (!isMissingSchema(e)) throw e;
    value = { migrated: false, count: 0 };
  }
  countCache = { at: Date.now(), value };
  return value;
}

async function getAdmin(adminId) {
  const hit = adminCache.get(adminId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.row;
  // to_jsonb: ฐานข้อมูลที่ยังไม่รัน grant_national_member_m8.sql ไม่มีคอลัมน์ duties → null = สิทธิ์เต็มเหมือนเดิม
  const row = await withServiceRole(async (c) => (await c.query(
    `SELECT admin_id, email, display_name, active, must_change_password, mfa_enabled_at, to_jsonb(p)->'duties' AS duties
       FROM authn.platform_admin p WHERE admin_id = $1`, [adminId],
  )).rows[0] || null);
  adminCache.set(adminId, { at: Date.now(), row });
  return row;
}

function invalidate(adminId) {
  countCache = null;
  if (adminId) adminCache.delete(adminId);
  else adminCache.clear();
}

async function logAction(adminId, method, path, status, req) {
  try {
    await withServiceRole((c) => c.query(
      'INSERT INTO authn.admin_action_log (admin_id, method, path, status, ip_hash) VALUES ($1, $2, $3, $4, $5)',
      [adminId || null, method, String(path).slice(0, 300), status || null, req ? A.hmacHex('ip', A.clientIp(req)) : null],
    ));
  } catch (e) {
    if (!isMissingSchema(e)) console.error('[admin-audit] failed to write admin_action_log', e.message);
  }
}

module.exports = { adminState, getAdmin, invalidate, logAction, isMissingSchema };
