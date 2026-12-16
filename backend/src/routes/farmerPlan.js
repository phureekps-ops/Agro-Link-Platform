const express = require('express');

const { withSessionContext } = require('../db/pool');
const { requireAuth, requireFarmer, requirePlatform } = require('../middleware/auth');
const FP = require('../lib/farmerPlan');

/**
 * แพ็กเกจพอร์ทัลเกษตรกร ฟรี / Pro / Max (db/grant_farmer_plans.sql)
 * farmer · mount ที่ /farmer/plan
 *   GET  /farmer/plan                         แพ็กเกจที่มีผล · สิทธิ์รายเมนู · การจัดเมนูเข้าแพ็กเกจ · ราคา · วิธีชำระ · คำขอของฉัน
 *   POST /farmer/plan/requests                { tier: pro|max, months, paid_on?, bank_ref?, note? }   ขออัปเกรด/ต่ออายุ (รอทีมงานตรวจรับเงิน)
 *   POST /farmer/plan/requests/:id/cancel
 * admin · mount ที่ /admin
 *   GET  /admin/farmer-plans/settings · PUT { price_monthly: {pro, max}, payment_note, feature_tiers: { feature: tier } }
 *   GET  /admin/farmer-plans/requests?status=pending|approved|rejected|cancelled|all
 *   POST /admin/farmer-plans/requests/:id/approve { note? } · /reject { note }
 *   GET  /admin/farmer-plans/farmers?q=       แพ็กเกจรายเกษตรกร (ค้นชื่อ/เบอร์/รหัส · ไม่ใส่ = ที่ไม่ใช่ฟรี)
 *   PUT  /admin/farmer-plans/farmers/:id      { tier, months?, note }   ตั้งตรง (months ว่าง = ไม่มีวันหมดอายุ)
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const fail = (status, error, extra) => { throw new FP.PlanError(status, error, extra); };
const route = (fn, code = 200) => async (req, res, next) => {
  try { res.status(code).json(await fn(req)); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
};
const bkkToday = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const price = (s, tier) => Number((s.price_monthly || {})[tier] || 0);
const REQ_COLS = `r.request_id, r.requested_tier, r.months, r.amount::float AS amount, to_char(r.paid_on, 'YYYY-MM-DD') AS paid_on, r.bank_ref, r.note,
  r.status, r.admin_note, r.created_at, r.decided_at`;

function planOut(s, plan) {
  const eff = FP.effective(plan, s.tiers);
  return {
    plan: eff,
    tiers: FP.TIERS.map((t) => ({ tier: t, tier_th: FP.TIER_TH[t], price_monthly: price(s, t) })),
    features: FP.FEATURE_KEYS.map((k) => ({ key: k, label: FP.FEATURES[k].label, page: FP.FEATURES[k].page, tier: s.tiers[k], access: eff.features[k] })),
    payment_note: s.payment_note,
  };
}

// ---------- เกษตรกร ----------
const farmer = express.Router();
farmer.use(requireAuth, requireFarmer);
const fdb = (req, fn) => withSessionContext('farmer', req.subject.subjectId, fn);

farmer.get('/', route((req) => fdb(req, async (c) => {
  const s = await FP.settings(c);
  const out = planOut(s, await FP.loadPlan(c, req.subject.subjectId));
  out.requests = (await c.query(`SELECT ${REQ_COLS} FROM saas.farmer_plan_request r WHERE r.farmer_id = $1 ORDER BY r.created_at DESC LIMIT 20`, [req.subject.subjectId])).rows;
  return out;
})));

farmer.post('/requests', route((req) => fdb(req, async (c) => {
  const b = req.body || {};
  const tier = str(b.tier);
  if (!['pro', 'max'].includes(tier)) fail(400, 'invalid_input', { field: 'tier' });
  const months = Number(b.months);
  if (!Number.isInteger(months) || months < 1 || months > 36) fail(400, 'invalid_input', { field: 'months' });
  const paidOn = str(b.paid_on) || null;
  if (paidOn && (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || Number.isNaN(Date.parse(paidOn)) || paidOn > bkkToday())) fail(400, 'invalid_input', { field: 'paid_on' });
  const ref = str(b.bank_ref) || null;
  if (ref && (ref.length < 3 || ref.length > 80)) fail(400, 'invalid_input', { field: 'bank_ref' });
  const note = str(b.note).slice(0, 500) || null;
  const s = await FP.settings(c);
  if ((await c.query(`SELECT 1 FROM saas.farmer_plan_request WHERE farmer_id = $1 AND status = 'pending'`, [req.subject.subjectId])).rowCount) fail(409, 'request_pending');
  const r = (await c.query(
    `INSERT INTO saas.farmer_plan_request (farmer_id, requested_tier, months, amount, paid_on, bank_ref, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING request_id, amount::float AS amount`,
    [req.subject.subjectId, tier, months, price(s, tier) * months, paidOn, ref, note],
  )).rows[0];
  return { request_id: r.request_id, amount: r.amount, status: 'pending' };
}), 201));

farmer.post('/requests/:id/cancel', route((req) => fdb(req, async (c) => {
  const id = str(req.params.id);
  if (!UUID_RE.test(id)) fail(404, 'request_not_found');
  const r = (await c.query(`SELECT status FROM saas.farmer_plan_request WHERE request_id = $1 AND farmer_id = $2 FOR UPDATE`, [id, req.subject.subjectId])).rows[0];
  if (!r) fail(404, 'request_not_found');
  if (r.status !== 'pending') fail(409, 'request_not_pending');
  await c.query(`UPDATE saas.farmer_plan_request SET status = 'cancelled', decided_at = now() WHERE request_id = $1`, [id]);
  return { status: 'cancelled' };
})));

// ---------- ทีมงาน ----------
const admin = express.Router();
admin.use('/farmer-plans', requireAuth, requirePlatform);
const pdb = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;

admin.get('/farmer-plans/settings', route((req) => pdb(req, async (c) => {
  const s = await FP.settings(c);
  return { price_monthly: s.price_monthly, payment_note: s.payment_note, updated_at: s.updated_at, updated_by: s.updated_by,
    features: FP.FEATURE_KEYS.map((k) => ({ key: k, label: FP.FEATURES[k].label, tier: s.tiers[k], default_tier: FP.FEATURES[k].tier })) };
})));

admin.put('/farmer-plans/settings', route((req) => pdb(req, async (c) => {
  const b = req.body || {};
  const pm = { free: 0 };
  for (const t of ['pro', 'max']) {
    const v = Number(b.price_monthly && b.price_monthly[t]);
    if (!Number.isFinite(v) || v < 0 || v > 1e6) fail(400, 'invalid_input', { field: `price_monthly.${t}` });
    pm[t] = Math.round(v * 100) / 100;
  }
  const ft = {};
  for (const [k, t] of Object.entries(b.feature_tiers || {})) {
    if (!FP.FEATURES[k] || !FP.TIERS.includes(t)) fail(400, 'invalid_input', { field: 'feature_tiers', feature: k });
    ft[k] = t;
  }
  const note = str(b.payment_note).slice(0, 1000) || null;
  await c.query('UPDATE saas.farmer_plan_setting SET price_monthly = $1, feature_tiers = $2, payment_note = $3, updated_by = $4, updated_at = now() WHERE id = 1',
    [JSON.stringify(pm), JSON.stringify(ft), note, by(req)]);
  const s = await FP.settings(c);
  return { price_monthly: s.price_monthly, payment_note: s.payment_note, features: FP.FEATURE_KEYS.map((k) => ({ key: k, tier: s.tiers[k] })) };
})));

admin.get('/farmer-plans/requests', route((req) => pdb(req, async (c) => {
  const st = str(req.query.status) || 'pending';
  if (!['pending', 'approved', 'rejected', 'cancelled', 'all'].includes(st)) fail(400, 'invalid_input', { field: 'status' });
  const rows = (await c.query(
    `SELECT ${REQ_COLS}, r.farmer_id, f.full_name, f.phone, f.farmer_code, pv.province_name_th, p.tier AS current_tier, p.expires_at AS current_expires_at
       FROM saas.farmer_plan_request r JOIN identity.farmer f ON f.farmer_id = r.farmer_id
       LEFT JOIN registry.province pv ON pv.iso_code = f.region_code LEFT JOIN saas.farmer_plan p ON p.farmer_id = r.farmer_id
      WHERE ($1 = 'all' OR r.status = $1) ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 500`, [st],
  )).rows;
  return { requests: rows };
})));

admin.post('/farmer-plans/requests/:id/:action', route((req) => pdb(req, async (c) => {
  if (!['approve', 'reject'].includes(req.params.action)) fail(404, 'not_found');
  const id = str(req.params.id);
  if (!UUID_RE.test(id)) fail(404, 'request_not_found');
  const note = str(req.body && req.body.note).slice(0, 500) || null;
  const r = (await c.query('SELECT * FROM saas.farmer_plan_request WHERE request_id = $1 FOR UPDATE', [id])).rows[0];
  if (!r) fail(404, 'request_not_found');
  if (r.status !== 'pending') fail(409, 'request_not_pending', { current_status: r.status });
  if (req.params.action === 'reject') {
    if (!note) fail(400, 'note_required');
    await c.query(`UPDATE saas.farmer_plan_request SET status = 'rejected', admin_note = $2, decided_by = $3, decided_at = now() WHERE request_id = $1`, [id, note, by(req)]);
    return { status: 'rejected' };
  }
  const old = await FP.loadPlan(c, r.farmer_id);
  const expiresAt = FP.extendFrom(old, r.requested_tier, r.months);
  const plan = await FP.setPlan(c, r.farmer_id, { tier: r.requested_tier, expiresAt, note: `อนุมัติคำขอ ${FP.TIER_TH[r.requested_tier]} ${r.months} เดือน${note ? ` · ${note}` : ''}` }, by(req));
  await c.query(`UPDATE saas.farmer_plan_request SET status = 'approved', admin_note = $2, decided_by = $3, decided_at = now() WHERE request_id = $1`, [id, note, by(req)]);
  return { status: 'approved', tier: plan.tier, expires_at: plan.expires_at };
})));

admin.get('/farmer-plans/farmers', route((req) => pdb(req, async (c) => {
  const q = str(req.query.q).slice(0, 60);
  const s = await FP.settings(c);
  const rows = (await c.query(
    q ? `SELECT f.farmer_id, f.full_name, f.phone, f.farmer_code, pv.province_name_th, p.tier, p.expires_at, p.readonly_tier, p.note, p.updated_at
           FROM identity.farmer f LEFT JOIN saas.farmer_plan p ON p.farmer_id = f.farmer_id LEFT JOIN registry.province pv ON pv.iso_code = f.region_code
          WHERE f.full_name ILIKE $1 OR f.phone LIKE $1 OR f.farmer_code ILIKE $1 ORDER BY f.full_name LIMIT 50`
      : `SELECT f.farmer_id, f.full_name, f.phone, f.farmer_code, pv.province_name_th, p.tier, p.expires_at, p.readonly_tier, p.note, p.updated_at
           FROM saas.farmer_plan p JOIN identity.farmer f ON f.farmer_id = p.farmer_id LEFT JOIN registry.province pv ON pv.iso_code = f.region_code
          WHERE p.tier <> 'free' ORDER BY p.expires_at NULLS LAST LIMIT 500`,
    q ? [`%${q.replace(/[%_\\]/g, '\\$&')}%`] : [],
  )).rows.map((r) => ({ ...r, effective: FP.effective(r.tier ? r : null, s.tiers).tier }));
  return { farmers: rows };
})));

admin.put('/farmer-plans/farmers/:id', route((req) => pdb(req, async (c) => {
  const id = str(req.params.id);
  if (!UUID_RE.test(id)) fail(404, 'farmer_not_found');
  if (!(await c.query('SELECT 1 FROM identity.farmer WHERE farmer_id = $1', [id])).rowCount) fail(404, 'farmer_not_found');
  const b = req.body || {};
  const tier = str(b.tier);
  if (!FP.TIERS.includes(tier)) fail(400, 'invalid_input', { field: 'tier' });
  let expiresAt = null;
  if (b.months !== undefined && b.months !== null && b.months !== '') {
    const m = Number(b.months);
    if (!Number.isInteger(m) || m < 1 || m > 60) fail(400, 'invalid_input', { field: 'months' });
    expiresAt = FP.extendFrom(null, tier, m);
  }
  const note = str(b.note).slice(0, 500);
  if (note.length < 3) fail(400, 'invalid_input', { field: 'note' });
  const plan = await FP.setPlan(c, id, { tier, expiresAt: tier === 'free' ? null : expiresAt, note }, by(req));
  return { tier: plan.tier, expires_at: plan.expires_at };
})));

module.exports = { farmer, admin };
