/**
 * เตือนเอกสารรถและใบขับขี่ใกล้หมดอายุ (db/grant_transport_membership_tm1.sql)
 *   scan(c)     รถ/คนขับที่ใช้งานอยู่ เอกสารหมดภายใน 30 วัน → 7 วัน → หมดแล้ว · เตือนครั้งเดียวต่อช่วงต่อเอกสาร รวมเป็นข้อความเดียวต่อบริษัท
 *               ส่งทาง LINE/อีเมลขององค์กร (lib/workNotify.js) · เปลี่ยนวันหมดอายุ = เริ่มนับใหม่ · หมดไปนานกว่า 30 วันไม่เตือน
 *   startJob()  ตรวจทุก 6 ชั่วโมง
 */
const NT = require('./workNotify');

const DOC_TH = { insurance: 'ประกันภัย', registration: 'ภาษี/ทะเบียนรถ', permit: 'ใบอนุญาตขนส่ง', license: 'ใบขับขี่' };
const TODAY = `(now() AT TIME ZONE 'Asia/Bangkok')::date`;
const STAGE = { 30: 1, 7: 2, expired: 3 };
const thai = (d) => new Date(`${d}T00:00:00+07:00`).toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric' });

async function scan(c) {
  const rows = (await c.query(
    `WITH d AS (
       SELECT 'vehicle' AS resource_type, v.carrier_vehicle_id AS resource_id, v.org_id, v.license_plate AS name, x.doc, x.expires_on
         FROM logistics.carrier_vehicle v CROSS JOIN LATERAL (VALUES ('insurance', v.insurance_expires_on), ('registration', v.registration_expires_on), ('permit', v.permit_expires_on)) x(doc, expires_on) WHERE v.status = 'active'
       UNION ALL SELECT 'driver', r.driver_id, r.org_id, r.full_name, 'license', r.license_expires_on FROM logistics.carrier_driver r WHERE r.status = 'active'),
     n AS (INSERT INTO logistics.expiry_notice (resource_type, resource_id, doc, expires_on, stage, org_id)
           SELECT resource_type, resource_id, doc, expires_on, CASE WHEN expires_on < ${TODAY} THEN 'expired' WHEN expires_on <= ${TODAY} + 7 THEN '7' ELSE '30' END, org_id FROM d
            WHERE expires_on BETWEEN ${TODAY} - 30 AND ${TODAY} + 30 AND NOT procurement.is_demo_org(org_id)
           ON CONFLICT DO NOTHING RETURNING resource_type, resource_id, doc, expires_on, stage, org_id)
     SELECT n.org_id, n.doc, to_char(n.expires_on, 'YYYY-MM-DD') AS expires_on, n.stage, d.name FROM n JOIN d USING (resource_type, resource_id, doc) ORDER BY n.org_id, n.expires_on, d.name`,
  )).rows;
  const by = new Map(); rows.forEach((r) => { if (!by.has(r.org_id)) by.set(r.org_id, []); by.get(r.org_id).push(r); });
  for (const [org, list] of by) {
    const worst = list.reduce((a, r) => (STAGE[r.stage] > STAGE[a] ? r.stage : a), '30');
    const title = worst === 'expired' ? 'เอกสารรถหรือใบขับขี่หมดอายุแล้ว' : `เอกสารรถหรือใบขับขี่จะหมดอายุใน ${worst} วัน`;
    const lines = list.slice(0, 15).map((r) => `• ${r.name}: ${DOC_TH[r.doc]} ${r.stage === 'expired' ? 'หมดอายุแล้ว' : 'ถึง'} ${thai(r.expires_on)}`);
    if (list.length > 15) lines.push(`และอีก ${list.length - 15} รายการ`);
    // eslint-disable-next-line no-await-in-loop
    await NT.add(c, { org }, { kind: 'fleet_expiry', id: org }, title, `${lines.join('\n')}\nเอกสารหมดอายุแล้วจะไม่ได้รับงานใหม่ แก้วันที่ในทะเบียนรถได้เลย`, '/logistics/dashboard.html?page=fleet');
  }
  return { notices: by.size, items: rows.length };
}

let started = false;
function startJob() {
  if (started || process.env.NODE_ENV === 'test') return;
  started = true;
  const { withSessionContext } = require('../db/pool'); // eslint-disable-line global-require
  // eslint-disable-next-line global-require
  require('./jobs').schedule('fleet-expiry', 6 * 3600e3, () => withSessionContext('platform', null, async (c) => {
    if (!(await c.query(`SELECT to_regclass('logistics.expiry_notice') IS NOT NULL AS ok`)).rows[0].ok) return;
    await c.query('BEGIN');
    try { await scan(c); await c.query('COMMIT'); } catch (e) { await c.query('ROLLBACK'); throw e; }
  }), { firstDelayMs: 3 * 60e3 });
}

module.exports = { scan, startJob, DOC_TH };
