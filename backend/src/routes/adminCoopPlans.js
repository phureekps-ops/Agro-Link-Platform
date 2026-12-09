const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const CP = require('../lib/coopPlan');

/**
 * แพ็กเกจพอร์ทัลสหกรณ์ T1 — ทีมงาน · mount ที่ /admin
 *   GET  /admin/coop-plans?q=&tier=&status=         รายสหกรณ์: แพ็กเกจ · วันหมดอายุ · การใช้โควตา · คำขอที่รอ
 *   GET  /admin/coop-plans/settings · PUT            ราคา/เดือน · เห็ดฟาง/เดือน · จำนวนเจ้าหน้าที่ · โควตาล็อตแพ็กเกจฟรี · ทดลองใช้ · ช่องทางชำระ
 *   PUT  /admin/coop-plans/:orgId                    { tier, expires_at? | months?, mushroom_addon, mushroom_expires_at? | mushroom_months?, note, request_id? }
 *   GET  /admin/coop-plans/:orgId/history
 *   GET  /admin/coop-plan-requests?status=pending · POST /admin/coop-plan-requests/:id/reject { admin_note }
 */
const router = express.Router();
router.use(['/coop-plans', '/coop-plan-requests'], requireAuth, requirePlatform);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const db = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;
const send = (res, next, err) => (err instanceof CP.PlanError ? res.status(err.status).json(err.body) : next(err));
const bad = (code) => { throw new CP.PlanError(400, code); };
/** วันหมดอายุ: วันที่ (สิ้นวันเวลาไทย) หรือจำนวนเดือนต่อจากวันหมดอายุเดิม/วันนี้ · ว่างทั้งคู่ = ไม่มีวันหมดอายุ */
function expiry(date, months, from) {
  if (str(date)) {
    if (!DATE_RE.test(str(date))) bad('invalid_expires_at');
    const t = new Date(`${str(date)}T23:59:59+07:00`);
    if (t.getTime() < Date.now()) bad('invalid_expires_at');
    return t.toISOString();
  }
  if (months !== undefined && months !== null && months !== '') {
    const m = Number(months);
    if (!(Number.isInteger(m) && m >= 1 && m <= 36)) bad('invalid_months');
    const base = from && new Date(from).getTime() > Date.now() ? new Date(from) : new Date();
    base.setUTCMonth(base.getUTCMonth() + m);
    return base.toISOString();
  }
  return null;
}

router.get('/coop-plans', async (req, res, next) => {
  try {
    const q = str(req.query.q).slice(0, 100);
    const out = await db(req, async (c) => {
      const s = await CP.settings(c);
      const rows = (await c.query(
        `SELECT o.org_id, o.org_name, o.region_code, p.tier, p.expires_at, p.is_trial, p.readonly_tier, p.mushroom_addon, p.mushroom_expires_at, p.mushroom_ever,
                p.note, p.updated_at, p.updated_by, p.created_at, COALESCE(d.enabled, false) AS dairy_enabled,
                (SELECT count(*)::int FROM identity.organization_member m WHERE m.org_id = o.org_id AND m.status = 'Active') AS staff_used,
                (SELECT count(*)::int FROM produce.lot l WHERE l.buyer_org_id = o.org_id AND l.created_at >= $2) AS lots_month,
                (SELECT row_to_json(r) FROM (SELECT request_id, requested_tier, months, mushroom_addon, contact_name, contact_phone, note, created_at
                   FROM saas.coop_plan_request x WHERE x.org_id = o.org_id AND x.status = 'pending') r) AS pending_request
           FROM saas.coop_plan p JOIN identity.organization o ON o.org_id = p.org_id
           LEFT JOIN saas.coop_dairy d ON d.org_id = p.org_id
          WHERE ($1 = '' OR o.org_name ILIKE '%' || $1 || '%')
          ORDER BY (SELECT 1 FROM saas.coop_plan_request x WHERE x.org_id = o.org_id AND x.status = 'pending') NULLS LAST, p.expires_at NULLS LAST, o.org_name
          LIMIT 500`, [q, CP.bkkMonthStart()],
      )).rows.map((r) => {
        const eff = CP.effective(r);
        return { ...r, effective_tier: eff.tier, active: eff.active, days_left: eff.days_left, mushroom_active: eff.mushroom.active,
          staff_limit: Number(s.staff_limit[eff.tier]), lot_limit: eff.tier === 'free' ? s.free_lot_quota : null };
      });
      const tier = str(req.query.tier);
      const filtered = CP.TIERS.includes(tier) ? rows.filter((r) => r.effective_tier === tier) : rows;
      await logAccess(c, 'read', 'saas.coop_plan', null);
      return {
        coops: filtered,
        counts: Object.fromEntries(CP.TIERS.map((t) => [t, rows.filter((r) => r.effective_tier === t).length])),
        trials: rows.filter((r) => r.is_trial && r.active).length,
        expiring_14d: rows.filter((r) => r.active && r.days_left != null && r.days_left <= 14).length,
        pending_requests: rows.filter((r) => r.pending_request).length,
      };
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

router.get('/coop-plans/settings', async (req, res, next) => {
  try { res.json(await db(req, (c) => CP.settings(c))); } catch (err) { send(res, next, err); }
});
router.put('/coop-plans/settings', async (req, res, next) => {
  const b = req.body || {};
  try {
    const money = (v) => { const n = Number(v); if (!(n >= 0 && n <= 10000000)) bad('invalid_price'); return Math.round(n * 100) / 100; };
    const lim = (v) => { const n = Number(v); if (!(Number.isInteger(n) && n >= 1 && n <= 1000)) bad('invalid_staff_limit'); return n; };
    const p = b.price_monthly || {}; const l = b.staff_limit || {};
    const v = {
      price: { free: 0, pro: money(p.pro), max: money(p.max) }, mushroom: money(b.mushroom_price_monthly),
      staff: { free: lim(l.free), pro: lim(l.pro), max: lim(l.max) }, lots: Number(b.free_lot_quota), trialTier: str(b.trial_tier) || 'pro',
      trialDays: Number(b.trial_days), note: str(b.payment_note) || null,
    };
    if (!(Number.isInteger(v.lots) && v.lots >= 0 && v.lots <= 100000)) bad('invalid_free_lot_quota');
    if (!CP.TIERS.includes(v.trialTier)) bad('invalid_trial_tier');
    if (!(Number.isInteger(v.trialDays) && v.trialDays >= 0 && v.trialDays <= 365)) bad('invalid_trial_days');
    if (v.note && v.note.length > 1000) bad('invalid_payment_note');
    const out = await db(req, async (c) => {
      const r = (await c.query(
        `UPDATE saas.plan_setting SET price_monthly = $1, mushroom_price_monthly = $2, staff_limit = $3, free_lot_quota = $4, trial_tier = $5, trial_days = $6,
                payment_note = $7, updated_by = $8, updated_at = now() WHERE id = 1 RETURNING *`,
        [JSON.stringify(v.price), v.mushroom, JSON.stringify(v.staff), v.lots, v.trialTier, v.trialDays, v.note, by(req)],
      )).rows[0];
      await logAccess(c, 'write', 'saas.plan_setting', null);
      return r;
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

// สหกรณ์โคนม: เปิด/ปิดเมนูแพลตฟอร์มบริหารโคนม (grant_coop_dairy_flag.sql) — ปิดแล้วข้อมูลเดิมไม่หาย
router.put('/coop-plans/:orgId/dairy', async (req, res, next) => {
  const b = req.body || {};
  try {
    if (!UUID_RE.test(str(req.params.orgId))) throw new CP.PlanError(404, 'cooperative_not_found');
    if (typeof b.enabled !== 'boolean') bad('invalid_enabled');
    const note = str(b.note) || null;
    if (note && note.length > 500) bad('invalid_note');
    const out = await db(req, async (c) => {
      if (!(await CP.isCooperative(c, req.params.orgId))) throw new CP.PlanError(404, 'cooperative_not_found');
      const r = (await c.query(
        `INSERT INTO saas.coop_dairy (org_id, enabled, note, updated_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (org_id) DO UPDATE SET enabled = $2, note = $3, updated_by = $4, updated_at = now() RETURNING org_id, enabled, note, updated_by, updated_at`,
        [req.params.orgId, b.enabled, note, by(req)],
      )).rows[0];
      await logAccess(c, 'write', 'saas.coop_dairy', req.params.orgId);
      return r;
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

router.put('/coop-plans/:orgId', async (req, res, next) => {
  const b = req.body || {};
  try {
    if (!UUID_RE.test(str(req.params.orgId))) throw new CP.PlanError(404, 'cooperative_not_found');
    const tier = str(b.tier);
    if (!CP.TIERS.includes(tier)) bad('invalid_tier');
    const note = str(b.note) || null;
    if (note && note.length > 500) bad('invalid_note');
    const out = await db(req, async (c) => {
      await c.query('BEGIN');
      try {
        const old = (await c.query('SELECT * FROM saas.coop_plan WHERE org_id = $1 FOR UPDATE', [req.params.orgId])).rows[0];
        if (!old && !(await CP.isCooperative(c, req.params.orgId))) throw new CP.PlanError(404, 'cooperative_not_found');
        const v = {
          tier, expiresAt: tier === 'free' ? null : expiry(b.expires_at, b.months, old && old.tier === tier ? old.expires_at : null),
          mushroom: b.mushroom_addon === true, note,
        };
        v.mushroomExpiresAt = v.mushroom ? expiry(b.mushroom_expires_at, b.mushroom_months, old && old.mushroom_addon ? old.mushroom_expires_at : null) : null;
        let reqRow = null;
        if (b.request_id) {
          if (!UUID_RE.test(str(b.request_id))) throw new CP.PlanError(404, 'request_not_found');
          reqRow = (await c.query(`SELECT * FROM saas.coop_plan_request WHERE request_id = $1 AND org_id = $2 AND status = 'pending' FOR UPDATE`,
            [b.request_id, req.params.orgId])).rows[0];
          if (!reqRow) throw new CP.PlanError(404, 'request_not_found');
        }
        const row = await CP.setPlan(c, req.params.orgId, v, by(req));
        if (reqRow) {
          await c.query(`UPDATE saas.coop_plan_request SET status = 'approved', admin_note = $2, decided_at = now() WHERE request_id = $1`, [reqRow.request_id, note]);
        }
        await logAccess(c, 'write', 'saas.coop_plan', req.params.orgId);
        await c.query('COMMIT');
        return { ...row, effective: CP.effective(row) };
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

router.get('/coop-plans/:orgId/history', async (req, res, next) => {
  try {
    if (!UUID_RE.test(str(req.params.orgId))) throw new CP.PlanError(404, 'cooperative_not_found');
    res.json(await db(req, async (c) => (await c.query(
      'SELECT * FROM saas.coop_plan_history WHERE org_id = $1 ORDER BY changed_at DESC, history_id DESC LIMIT 100', [req.params.orgId])).rows));
  } catch (err) { send(res, next, err); }
});

router.get('/coop-plan-requests', async (req, res, next) => {
  try {
    const st = ['pending', 'approved', 'rejected', 'cancelled'].includes(str(req.query.status)) ? str(req.query.status) : 'pending';
    res.json(await db(req, async (c) => (await c.query(
      `SELECT r.*, o.org_name FROM saas.coop_plan_request r JOIN identity.organization o ON o.org_id = r.org_id WHERE r.status = $1 ORDER BY r.created_at DESC LIMIT 200`,
      [st])).rows));
  } catch (err) { send(res, next, err); }
});
router.post('/coop-plan-requests/:id/reject', async (req, res, next) => {
  try {
    const note = str(req.body && req.body.admin_note);
    if (note.length < 2 || note.length > 500) bad('admin_note_required');
    if (!UUID_RE.test(str(req.params.id))) throw new CP.PlanError(404, 'request_not_found');
    const out = await db(req, async (c) => {
      const r = (await c.query(
        `UPDATE saas.coop_plan_request SET status = 'rejected', admin_note = $2, decided_at = now() WHERE request_id = $1 AND status = 'pending' RETURNING *`,
        [req.params.id, note])).rows[0];
      if (!r) throw new CP.PlanError(404, 'request_not_found');
      await logAccess(c, 'write', 'saas.coop_plan_request', r.request_id);
      return r;
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

module.exports = router;
