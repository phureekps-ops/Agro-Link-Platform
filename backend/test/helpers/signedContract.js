/**
 * การมอบเขตต้องมีสัญญาที่ลงนามครบ (grant_provincial_contract_ct1.sql) — ชุดทดสอบที่ไม่ได้ทดสอบเรื่องสัญญาใช้ตัวนี้เตรียมสัญญาให้
 *   call(ADMIN, 'POST', '/admin/provincial/territories', await signed({ province_code, agent_org_id, status, starts_on }), 201)
 */
const crypto = require('node:crypto');

module.exports = async function signed(body) {
  const { Client } = require('pg'); // eslint-disable-line global-require
  const db = new Client(); await db.connect();
  try {
    if (!(await db.query(`SELECT to_regclass('provincial.contract') IS NOT NULL AS ok`)).rows[0].ok) return body;
    const f = (await db.query(`INSERT INTO provincial.contract_form (version_no, status, body, lawyer_name, lawyer_checked_on, approved_at, created_by)
      SELECT COALESCE(max(version_no), 0) + 1, 'retired', $1, 'ทดสอบ', current_date, now(), 'test' FROM provincial.contract_form RETURNING form_id`, ['สัญญาทดสอบ '.repeat(30)])).rows[0].form_id;
    if (!body.scope_label) await db.query(`UPDATE provincial.contract SET status = 'cancelled' WHERE province_code = $1 AND territory_id IS NULL AND status IN ('offered', 'submitted', 'signed')`, [body.province_code]);
    await db.query(`INSERT INTO provincial.contract (contract_no, province_code, agent_org_id, form_id, status, starts_on, ends_on, target_members, target_gmv, respond_by, signed_on, confirmed_at, created_by${body.scope_label ? ', shared, scope_label' : ''})
      VALUES ($1, $2, $3, $4, 'signed', $5::date, COALESCE($6::date, $5::date + 365), 0, 0, current_date, current_date, now(), 'test'${body.scope_label ? ', true, $7' : ''})`,
    [body.contract_no || `T-${crypto.randomBytes(5).toString('hex')}`, body.province_code, body.agent_org_id, f, body.starts_on, body.ends_on || null, ...(body.scope_label ? [body.scope_label] : [])]);
    return body;
  } finally { await db.end(); }
};
