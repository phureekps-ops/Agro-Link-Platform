/**
 * แพ็กเกจพอร์ทัลสหกรณ์ T2 (db/grant_coop_machinery_t2.sql) — ค่าธรรมเนียมการใช้บริการเครื่องจักรกล + ส่วนแบ่งสหกรณ์
 *   ค่าธรรมเนียม = ค่าบริการที่เก็บจริง × fee_percent (ผู้ให้บริการจ่าย) · ส่วนแบ่งสหกรณ์ = ค่าธรรมเนียม × coop_share_percent
 *   สถานะส่วนแบ่งของสหกรณ์ (คำนวณ): accrued (รอผู้ให้บริการจ่าย) → payable (จ่ายแล้ว รอทีมงานโอนให้สหกรณ์) → paid · void (ยกเว้นค่าธรรมเนียม)
 */
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const httpErr = (status, error, extra = {}) => Object.assign(new Error(error), { status, body: { error, ...extra } });

async function settings(c) {
  return (await c.query('SELECT * FROM procurement.machinery_fee_setting WHERE id = 1')).rows[0];
}

/** สมาชิกสหกรณ์ที่ยังเป็นสมาชิกอยู่ */
async function isMember(c, coopId, farmerId) {
  return !!(await c.query(
    `SELECT 1 FROM identity.farmer_org_relationship WHERE org_id = $1 AND farmer_id = $2 AND relationship_type = 'CooperativeMember' AND status = 'active'`,
    [coopId, farmerId],
  )).rows[0];
}
async function memberCoops(c, farmerId) {
  return (await c.query(
    `SELECT r.org_id, o.org_name FROM identity.farmer_org_relationship r JOIN identity.organization o ON o.org_id = r.org_id
      WHERE r.farmer_id = $1 AND r.relationship_type = 'CooperativeMember' AND r.status = 'active'
        AND EXISTS (SELECT 1 FROM identity.organization_role x WHERE x.org_id = r.org_id AND x.role_type = 'Cooperative' AND x.status = 'Verified')
      ORDER BY o.org_name`, [farmerId],
  )).rows;
}

/** ผู้ให้บริการบันทึกงานเสร็จ → ยอดค่าธรรมเนียม (ไม่สร้างเมื่ออัตรา 0%) */
async function createCharge(c, booking, amount) {
  const s = await settings(c);
  const pct = Number(s.fee_percent);
  if (!(pct > 0)) return null;
  const fee = r2((amount * pct) / 100);
  const share = booking.coop_org_id ? Number(s.coop_share_percent) : null;
  return (await c.query(
    `INSERT INTO procurement.machinery_fee_charge (charge_no, booking_id, provider_org_id, base_amount, fee_percent, fee_amount, due_date,
       coop_org_id, coop_share_percent, coop_share_amount)
     VALUES ('AGL-MCH-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYY') || '-' || lpad(nextval('procurement.machinery_fee_seq')::text, 6, '0'),
             $1, $2, $3, $4, $5, (now() AT TIME ZONE 'Asia/Bangkok')::date + $6::int, $7, $8, $9)
     RETURNING *`,
    [booking.booking_id, booking.org_id, amount, pct, fee, s.due_days, booking.coop_org_id || null, share, share == null ? 0 : r2((fee * share) / 100)],
  )).rows[0];
}

/** สถานะส่วนแบ่งของสหกรณ์ */
const shareStatus = (ch) => {
  if (!ch || !ch.coop_org_id) return null;
  if (ch.status === 'waived') return 'void';
  if (ch.coop_payout_id) return 'paid';
  return ch.status === 'paid' ? 'payable' : 'accrued';
};

module.exports = { settings, isMember, memberCoops, createCharge, shareStatus, r2, todayBkk, httpErr };
