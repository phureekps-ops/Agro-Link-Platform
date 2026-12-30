const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const CP = require('../lib/coopPlan');
const MF = require('../lib/machineryFee');
const MC = require('../lib/machineryCall');

/**
 * แพ็กเกจพอร์ทัลสหกรณ์ T2 (db/grant_coop_machinery_t2.sql) — เมนู "เรียกใช้เครื่องจักรกลเกษตร" ของสหกรณ์ · ใช้ได้ทุกแพ็กเกจ · mount ที่ /coop-machinery
 *   GET  /coop-machinery/providers?service_type=&province_code=   รายการบริการ (ราคาตามประกาศของผู้ให้บริการ — สมาชิกจ่ายเท่านี้ ไม่มีบวกเพิ่ม)
 *   GET  /coop-machinery/members?q=                               สมาชิกสหกรณ์ (ค้นชื่อ/เบอร์)
 *   POST /coop-machinery/bookings                                 { listing_id, farmer_id, preferred_date, quantity_note?, note?, staff_name? } — จองแทนสมาชิก
 *   GET  /coop-machinery/bookings?status=                         งานของสมาชิกที่ผูกกับสหกรณ์ (จองโดยสหกรณ์หรือสมาชิกจองเอง) + ส่วนแบ่ง
 *   POST /coop-machinery/bookings/:id/cancel                      ยกเลิกงานที่สหกรณ์จองและยังรอผู้ให้บริการตอบ
 *   GET  /coop-machinery/revenue                                  ส่วนแบ่งค่าธรรมเนียม: สะสม (รอผู้ให้บริการจ่าย) · รอโอน · โอนแล้ว + ประวัติการโอน
 * ค่าธรรมเนียม fee_percent% ของค่าบริการจริงเก็บจากผู้ให้บริการเมื่องานเสร็จ · สหกรณ์ได้ coop_share_percent% ของค่าธรรมเนียม
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const send = (res, next, err) => (err && err.body && Number.isInteger(err.status) ? res.status(err.status).json(err.body) : next(err));
const MACHINERY_ORG_TYPES = ['MachineryService', 'TractorService', 'DroneService', 'HarvesterService', 'TruckService', 'DryingYardService'];
const SERVICE_TYPES = ['land_preparation', 'harvesting', 'pest_control', 'transport', 'drying_storage', 'straw_processing', 'other'];

/** สหกรณ์เท่านั้น (ทุกแพ็กเกจ) */
async function coop(req, fn) {
  const me = req.subject.subjectId;
  return withSessionContext('organization', me, async (c) => {
    if (!(await CP.isCooperative(c, me))) throw MF.httpErr(403, 'cooperative_subject_required');
    return fn(c, me);
  });
}

router.get('/providers', async (req, res, next) => {
  const type = str(req.query.service_type);
  const prov = str(req.query.province_code);
  try {
    if (type && !SERVICE_TYPES.includes(type)) throw MF.httpErr(400, 'invalid_service_type');
    if (prov && !/^[0-9]{2}$/.test(prov)) throw MF.httpErr(400, 'invalid_province_code');
    const out = await coop(req, async (c) => {
      const params = [MACHINERY_ORG_TYPES, type || null, prov || null];
      const rows = (await c.query(
        `SELECT sl.listing_id, sl.org_id, o.org_name, sl.service_key, sl.service_type, sl.description AS label_th, sl.unit_price, sl.price_unit,
                (sl.is_featured AND (sl.featured_until IS NULL OR sl.featured_until > now())) AS featured
           FROM marketplace.service_listing sl
           JOIN identity.organization o ON o.org_id = sl.org_id
           LEFT JOIN partner.vendor_profile vp ON vp.org_id = sl.org_id
          WHERE sl.is_active = true AND sl.service_key IS NOT NULL AND o.kyb_status = 'Verified'
            AND EXISTS (SELECT 1 FROM identity.organization_role r WHERE r.org_id = sl.org_id AND r.role_type = ANY($1) AND r.status = 'Verified')
            AND ($2::text IS NULL OR sl.service_type = $2)
            AND ($3::text IS NULL OR COALESCE(cardinality(vp.service_regions), 0) = 0 OR $3 = ANY(vp.service_regions)
                 OR EXISTS (SELECT 1 FROM unnest(vp.service_regions) x WHERE x LIKE $3 || '-%'))
          ORDER BY featured DESC, o.org_name, sl.service_type LIMIT 300`, params,
      )).rows;
      const s = await MF.settings(c);
      return { fee_percent: Number(s.fee_percent), coop_share_percent: Number(s.coop_share_percent), providers: rows };
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

router.get('/members', async (req, res, next) => {
  const q = str(req.query.q).slice(0, 60);
  try {
    const rows = await coop(req, async (c, me) => (await c.query(
      `SELECT f.farmer_id, f.full_name, f.phone
         FROM identity.farmer_org_relationship r JOIN identity.farmer f ON f.farmer_id = r.farmer_id
        WHERE r.org_id = $1 AND r.relationship_type = 'CooperativeMember' AND r.status = 'active'
          AND ($2 = '' OR f.full_name ILIKE '%' || $2 || '%' OR f.phone LIKE '%' || $2 || '%')
        ORDER BY f.full_name LIMIT 50`, [me, q],
    )).rows);
    res.json(rows);
  } catch (err) { send(res, next, err); }
});

router.post('/bookings', async (req, res, next) => {
  const b = req.body || {};
  const v = {
    listing: str(b.listing_id), farmer: str(b.farmer_id), date: str(b.preferred_date),
    qty: str(b.quantity_note) || null, note: str(b.note) || null, staff: str(b.staff_name) || null,
  };
  try {
    if (!UUID_RE.test(v.listing)) throw MF.httpErr(404, 'machinery_listing_not_found');
    if (!UUID_RE.test(v.farmer)) throw MF.httpErr(400, 'not_coop_member');
    if (!DATE_RE.test(v.date) || v.date < MF.todayBkk()) throw MF.httpErr(400, 'invalid_preferred_date');
    if ((v.qty && v.qty.length > 200) || (v.note && v.note.length > 500) || (v.staff && v.staff.length > 120)) throw MF.httpErr(400, 'invalid_note');
    const out = await coop(req, async (c, me) => {
      if (!(await MF.isMember(c, me, v.farmer))) throw MF.httpErr(400, 'not_coop_member');
      const l = (await c.query(
        `SELECT listing_id, org_id, service_key, service_type, description AS label_th, unit_price, price_unit
           FROM marketplace.service_listing WHERE listing_id = $1 AND is_active = true AND service_key IS NOT NULL`, [v.listing],
      )).rows[0];
      if (!l) throw MF.httpErr(404, 'machinery_listing_not_found');
      const r = (await c.query(
        `INSERT INTO marketplace.machinery_booking
           (listing_id, org_id, farmer_id, service_key, label_th, service_type, unit_price, price_unit, quantity_note, preferred_date, farmer_note,
            coop_org_id, booked_by, coop_booked_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'coop', $13)
         RETURNING booking_id, listing_id, org_id, label_th, service_type, unit_price, price_unit, quantity_note,
                   to_char(preferred_date, 'YYYY-MM-DD') AS preferred_date, farmer_note, status, requested_at, coop_org_id, booked_by`,
        [l.listing_id, l.org_id, v.farmer, l.service_key, l.label_th, l.service_type, l.unit_price, l.price_unit, v.qty, v.date, v.note, me, v.staff],
      )).rows[0];
      await MC.tell(c, r.booking_id, 'asked');
      await logAccess(c, 'write', 'marketplace.machinery_booking', r.booking_id);
      return r;
    });
    res.status(201).json(out);
  } catch (err) { send(res, next, err); }
});

const BOOKING_SQL = `
  SELECT b.booking_id, b.label_th, b.service_type, b.unit_price, b.price_unit, b.quantity_note, to_char(b.preferred_date, 'YYYY-MM-DD') AS preferred_date,
         b.farmer_note, b.status, b.decided_reason, b.requested_at, b.decided_at, b.booked_by, b.coop_booked_by,
         b.completed_amount, to_char(b.completed_on, 'YYYY-MM-DD') AS completed_on,
         b.farmer_id, f.full_name AS farmer_name, f.phone AS farmer_phone, b.org_id AS provider_org_id, o.org_name AS provider_name,
         c.charge_no, c.status AS fee_status, c.fee_percent, c.fee_amount, c.coop_share_percent, c.coop_share_amount, c.coop_org_id, c.coop_payout_id,
         p.payout_no, to_char(p.paid_on, 'YYYY-MM-DD') AS payout_paid_on
    FROM marketplace.machinery_booking b
    JOIN identity.farmer f ON f.farmer_id = b.farmer_id
    JOIN identity.organization o ON o.org_id = b.org_id
    LEFT JOIN procurement.machinery_fee_charge c ON c.booking_id = b.booking_id
    LEFT JOIN procurement.coop_fee_payout p ON p.payout_id = c.coop_payout_id`;

router.get('/bookings', async (req, res, next) => {
  const status = str(req.query.status);
  try {
    if (status && !['Requested', 'Accepted', 'Declined', 'Cancelled', 'Completed'].includes(status)) throw MF.httpErr(400, 'invalid_status');
    const rows = await coop(req, async (c, me) => {
      const r = (await c.query(`${BOOKING_SQL} WHERE b.coop_org_id = $1 AND ($2 = '' OR b.status = $2) ORDER BY b.requested_at DESC LIMIT 300`, [me, status])).rows;
      await logAccess(c, 'read', 'marketplace.machinery_booking', me);
      return r.map((x) => ({ ...x, share_status: x.charge_no ? MF.shareStatus({ status: x.fee_status, coop_org_id: x.coop_org_id, coop_payout_id: x.coop_payout_id }) : null }));
    });
    res.json(rows);
  } catch (err) { send(res, next, err); }
});

router.post('/bookings/:id/cancel', async (req, res, next) => {
  try {
    if (!UUID_RE.test(str(req.params.id))) throw MF.httpErr(404, 'booking_not_found');
    const out = await coop(req, async (c, me) => {
      const bk = (await c.query('SELECT status, booked_by FROM marketplace.machinery_booking WHERE booking_id = $1 AND coop_org_id = $2 FOR UPDATE', [req.params.id, me])).rows[0];
      if (!bk) throw MF.httpErr(404, 'booking_not_found');
      if (bk.booked_by !== 'coop') throw MF.httpErr(409, 'booked_by_member');
      if (bk.status !== 'Requested') throw MF.httpErr(409, 'booking_not_cancellable', { current_status: bk.status });
      const r = (await c.query(
        `UPDATE marketplace.machinery_booking SET status = 'Cancelled', updated_at = now() WHERE booking_id = $1 RETURNING booking_id, status`, [req.params.id],
      )).rows[0];
      await MC.tell(c, r.booking_id, 'cancelled');
      await logAccess(c, 'write', 'marketplace.machinery_booking', r.booking_id);
      return r;
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

router.get('/revenue', async (req, res, next) => {
  try {
    const out = await coop(req, async (c, me) => {
      const s = await MF.settings(c);
      const t = (await c.query(
        `SELECT COALESCE(sum(coop_share_amount) FILTER (WHERE status IN ('due', 'reported')), 0) AS accrued,
                COALESCE(sum(coop_share_amount) FILTER (WHERE status = 'paid' AND coop_payout_id IS NULL), 0) AS payable,
                COALESCE(sum(coop_share_amount) FILTER (WHERE coop_payout_id IS NOT NULL), 0) AS paid,
                count(*) FILTER (WHERE status <> 'waived')::int AS jobs,
                COALESCE(sum(base_amount) FILTER (WHERE status <> 'waived'), 0) AS service_total
           FROM procurement.machinery_fee_charge WHERE coop_org_id = $1`, [me],
      )).rows[0];
      const payouts = (await c.query(
        `SELECT payout_id, payout_no, amount, charges, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, bank_ref, note, created_at
           FROM procurement.coop_fee_payout WHERE coop_org_id = $1 ORDER BY paid_on DESC, created_at DESC LIMIT 100`, [me],
      )).rows;
      await logAccess(c, 'read', 'procurement.coop_fee_payout', me);
      return {
        fee_percent: Number(s.fee_percent), coop_share_percent: Number(s.coop_share_percent),
        accrued: Number(t.accrued), payable: Number(t.payable), paid: Number(t.paid), jobs: t.jobs, service_total: Number(t.service_total), payouts,
      };
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

module.exports = router;
