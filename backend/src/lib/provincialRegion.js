/**
 * Provincial Portal ระยะ 4 ส่วนที่ 1 — จังหวัดของสมาชิกตามช่วงเวลา (db/grant_provincial_agent_p5.sql)
 *   เปลี่ยนจังหวัด = ปิดช่วงเดิม + เปิดช่วงใหม่ ณ เวลาอนุมัติ (ไม่ย้อนหลัง) และแก้ region_code/district_code ปัจจุบัน
 *   ส่วนแบ่งรายได้ / KPI ใช้ provincial.region_at(ประเภท, รหัส, เวลาที่เกิดรายการ)
 */
const PV = require('./provincial');

const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };
const TABLE = {
  organization: { table: 'identity.organization', key: 'org_id', name: 'org_name' },
  farmer: { table: 'identity.farmer', key: 'farmer_id', name: 'full_name' },
};

let fnCache = null;
/** มีฟังก์ชัน region_at แล้วหรือยัง (ยังไม่รัน p5 = ใช้จังหวัดปัจจุบัน) */
async function hasRegionAt(c) {
  if (fnCache === true) return true;
  fnCache = (await c.query(`SELECT to_regprocedure('provincial.region_at(text,uuid,timestamptz)') IS NOT NULL AS ok`)).rows[0].ok;
  return fnCache;
}
/** SQL ของจังหวัด (TH-xx) ณ เวลา · fallback = คอลัมน์ปัจจุบัน */
const regionSql = (has, type, idCol, atCol, currentCol) => (has ? `provincial.region_at('${type}', ${idCol}, ${atCol})` : currentCol);

async function subject(c, type, id, lock = false) {
  const t = TABLE[type];
  if (!t || !/^[0-9a-f-]{36}$/i.test(String(id || ''))) return null;
  return (await c.query(
    `SELECT ${t.key} AS id, ${t.name} AS name, region_code, district_code FROM ${t.table} WHERE ${t.key} = $1 ${lock ? 'FOR UPDATE' : ''}`, [id],
  )).rows[0] || null;
}

/** ตรวจจังหวัด/อำเภอปลายทาง · คืน { region, district, province } */
async function target(c, toRegion, toDistrict) {
  const region = PV.str(toRegion).toUpperCase();
  if (!/^TH-\d{2}$/.test(region)) fail(400, 'invalid_input', { field: 'to_region' });
  const p = (await c.query('SELECT province_code, province_name_th, iso_code FROM registry.province WHERE iso_code = $1', [region])).rows[0];
  if (!p) fail(400, 'invalid_input', { field: 'to_region' });
  const district = PV.str(toDistrict).toUpperCase() || null;
  if (district && (!/^TH-\d{2}-\d{2}$/.test(district) || !district.startsWith(`${region}-`))) fail(400, 'invalid_input', { field: 'to_district' });
  return { region, district, province: p };
}

/**
 * เปลี่ยนจังหวัดของสมาชิก + บันทึกประวัติ (เรียกในธุรกรรม)
 * ครั้งแรก: บันทึกจังหวัดเดิมเป็นช่วงแรก (ตั้งแต่ต้น) ก่อน แล้วจึงเปิดช่วงใหม่
 */
async function applyChange(c, { type, id, region, district, source, requestId = null, note = null, by }) {
  const s = await subject(c, type, id, true);
  if (!s) fail(404, 'subject_not_found');
  if (s.region_code === region && (s.district_code || null) === (district || null)) fail(409, 'no_change');
  const t = TABLE[type];
  const any = (await c.query('SELECT 1 FROM provincial.region_history WHERE subject_type = $1 AND subject_id = $2 LIMIT 1', [type, id])).rows[0];
  if (!any) {
    await c.query(
      `INSERT INTO provincial.region_history (subject_type, subject_id, region_code, district_code, valid_from, source, created_by)
       VALUES ($1, $2, $3, $4, '-infinity', 'initial', $5)`, [type, id, s.region_code, s.district_code, by],
    );
  }
  const at = (await c.query('SELECT clock_timestamp() AS at')).rows[0].at;
  await c.query('UPDATE provincial.region_history SET valid_to = $3 WHERE subject_type = $1 AND subject_id = $2 AND valid_to IS NULL', [type, id, at]);
  await c.query(
    `INSERT INTO provincial.region_history (subject_type, subject_id, region_code, district_code, valid_from, source, request_id, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [type, id, region, district, at, source, requestId, note, by],
  );
  await c.query(`UPDATE ${t.table} SET region_code = $2, district_code = $3, updated_at = now() WHERE ${t.key} = $1`, [id, region, district]);
  if (s.region_code !== region) await require('./provincialCeo').afterMove(c, type, id, by); // eslint-disable-line global-require
  return { from_region: s.region_code, from_district: s.district_code, to_region: region, to_district: district, effective_at: at };
}

async function history(c, type, id) {
  return (await c.query(
    `SELECT h.region_code, p.province_name_th, h.district_code, h.valid_from, h.valid_to, h.source, h.note
       FROM provincial.region_history h LEFT JOIN registry.province p ON p.iso_code = h.region_code
      WHERE h.subject_type = $1 AND h.subject_id = $2 ORDER BY h.valid_from DESC`, [type, id],
  )).rows.map((r) => ({ ...r, valid_from: r.valid_from === -Infinity || String(r.valid_from) === '-infinity' ? null : r.valid_from }));
}

module.exports = { TABLE, hasRegionAt, regionSql, subject, target, applyChange, history };
