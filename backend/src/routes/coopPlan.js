const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const CP = require('../lib/coopPlan');
const CF = require('../lib/coopFees');

/**
 * แพ็กเกจพอร์ทัลสหกรณ์ T1 (db/grant_coop_plans_t1.sql) — ฝั่งสหกรณ์ · mount ที่ /coop-plan
 *   GET  /coop-plan                         แพ็กเกจที่มีผล · สิทธิ์รายเมนู · โควตาเจ้าหน้าที่/ล็อต · ราคา · คำขอที่รอดำเนินการ
 *   POST /coop-plan/requests                { tier, months, mushroom_addon?, contact_name, contact_phone, note? } — ขออัปเกรด/ต่ออายุ (ค้างได้ครั้งละ 1)
 *   POST /coop-plan/requests/:id/cancel
 * การชำระค่าแพ็กเกจเกิดนอกระบบ — ทีมงานเปิดแพ็กเกจให้หลังได้รับเงิน (routes/adminCoopPlans.js)
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const db = (req, fn) => withSessionContext('organization', req.subject.subjectId, fn);
const send = (res, next, err) => (err instanceof CP.PlanError ? res.status(err.status).json(err.body) : next(err));
const REQ_COLS = `request_id, requested_tier, months, mushroom_addon, contact_name, contact_phone, note, status, admin_note, created_at, decided_at`;

router.get('/', async (req, res, next) => {
  try {
    const out = await db(req, async (c) => {
      const me = req.subject.subjectId;
      const p = await CP.loadPlan(c, me);
      if (!p) {
        // สหกรณ์ที่สมัครเองและยังรอทีมงานอนุมัติ: ตอบรหัสเดียวกับพอร์ทัล (หน้าเว็บแสดง "รอตรวจสอบ" ไม่ออกจากระบบ)
        const o = (await c.query(`SELECT org_name, org_type, kyb_status FROM identity.organization WHERE org_id = $1`, [me])).rows[0];
        if (o && o.org_type === 'Cooperative' && o.kyb_status !== 'Verified') throw new CP.PlanError(403, 'kyb_not_verified', { kyb_status: o.kyb_status, org_name: o.org_name });
        if (o && o.org_type === 'Cooperative') throw new CP.PlanError(403, 'role_not_verified', { role_status: 'Pending', org_name: o.org_name });
        throw new CP.PlanError(403, 'cooperative_subject_required');
      }
      const eff = CP.effective(p);
      const s = await CP.settings(c);
      const q = await CP.quotas(c, me, eff, s);
      const request = (await c.query(`SELECT ${REQ_COLS} FROM saas.coop_plan_request WHERE org_id = $1 ORDER BY created_at DESC LIMIT 1`, [me])).rows[0] || null;
      await logAccess(c, 'read', 'saas.coop_plan', me);
      return {
        ...eff, quotas: q, dairy_enabled: await CP.dairyEnabled(c, me), catalog: Object.fromEntries(Object.entries(CP.FEATURES).map(([k, f]) => [k, f])),
        pricing: { monthly: s.price_monthly, mushroom_monthly: Number(s.mushroom_price_monthly), staff_limit: s.staff_limit, free_lot_quota: s.free_lot_quota,
          trial_tier: s.trial_tier, trial_days: s.trial_days, payment_note: s.payment_note,
          // T3: ค่าธรรมเนียมการขายข้าวตามแพ็กเกจ · ส่วนแบ่งรายได้คาร์บอน (Max)
          rice_sale_fee_percent: CF.rates(s), carbon_share_percent: Number(s.carbon_share_percent) },
        request,
      };
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

router.post('/requests', async (req, res, next) => {
  const b = req.body || {};
  const v = {
    tier: str(b.tier), months: Number(b.months), mushroom: b.mushroom_addon === true, name: str(b.contact_name), phone: str(b.contact_phone).replace(/[-\s]/g, ''),
    note: str(b.note) || null,
  };
  try {
    if (!CP.TIERS.includes(v.tier)) throw new CP.PlanError(400, 'invalid_tier');
    if (!(Number.isInteger(v.months) && v.months >= 1 && v.months <= 36)) throw new CP.PlanError(400, 'invalid_months');
    if (v.name.length < 2 || v.name.length > 120) throw new CP.PlanError(400, 'invalid_contact_name');
    if (!/^\+?[0-9]{9,12}$/.test(v.phone)) throw new CP.PlanError(400, 'invalid_contact_phone');
    if (v.note && v.note.length > 500) throw new CP.PlanError(400, 'invalid_note');
    if (v.tier === 'free' && !v.mushroom) throw new CP.PlanError(400, 'nothing_to_request');
    const out = await db(req, async (c) => {
      const me = req.subject.subjectId;
      if (!(await CP.loadPlan(c, me))) throw new CP.PlanError(403, 'cooperative_subject_required');
      if ((await c.query(`SELECT 1 FROM saas.coop_plan_request WHERE org_id = $1 AND status = 'pending'`, [me])).rows[0]) {
        throw new CP.PlanError(409, 'request_pending');
      }
      const r = (await c.query(
        `INSERT INTO saas.coop_plan_request (org_id, requested_tier, months, mushroom_addon, contact_name, contact_phone, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${REQ_COLS}`, [me, v.tier, v.months, v.mushroom, v.name, v.phone, v.note],
      )).rows[0];
      await logAccess(c, 'write', 'saas.coop_plan_request', r.request_id);
      return r;
    });
    res.status(201).json(out);
  } catch (err) { send(res, next, err); }
});

router.post('/requests/:id/cancel', async (req, res, next) => {
  try {
    if (!UUID_RE.test(str(req.params.id))) throw new CP.PlanError(404, 'request_not_found');
    const out = await db(req, async (c) => {
      const r = (await c.query(
        `UPDATE saas.coop_plan_request SET status = 'cancelled', decided_at = now() WHERE request_id = $1 AND org_id = $2 AND status = 'pending' RETURNING ${REQ_COLS}`,
        [req.params.id, req.subject.subjectId],
      )).rows[0];
      if (!r) throw new CP.PlanError(404, 'request_not_found');
      return r;
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

module.exports = router;
