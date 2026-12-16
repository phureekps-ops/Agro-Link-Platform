const express = require('express');

const { withSessionContext } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const SP = require('../lib/supplierPlan');

/**
 * แพ็กเกจพอร์ทัลผู้จำหน่ายสินค้า/ปัจจัยการผลิต ฟรี / Pro / Max (db/grant_supplier_plans.sql)
 * supplier · mount ที่ /supplier-plan (บัญชีองค์กร หรือเจ้าหน้าที่ขององค์กร — ยื่น/ยกเลิกคำขอได้เฉพาะบัญชีองค์กร)
 *   GET  /supplier-plan                      applies (องค์กรนี้อยู่ใต้แพ็กเกจหรือไม่) · แพ็กเกจที่มีผล · สิทธิ์รายเมนู · โควตาสินค้า · ราคา · คำขอ
 *   POST /supplier-plan/requests             { tier: pro|max, months, paid_on?, bank_ref?, note? }
 *   POST /supplier-plan/requests/:id/cancel
 * admin · mount ที่ /admin
 *   GET  /admin/supplier-plans/settings · PUT { price_monthly: {pro, max}, product_limit: {free, pro, max(null=ไม่จำกัด)}, payment_note, feature_tiers,
 *                                             trial_tier, trial_days (0 = ไม่มีช่วงทดลองสำหรับผู้จำหน่ายใหม่) }
 *   GET  /admin/supplier-plans/requests?status= · POST /admin/supplier-plans/requests/:id/approve { note? } | /reject { note }
 *   GET  /admin/supplier-plans/orgs?q=      ค้นผู้จำหน่าย (ไม่ใส่ = ที่ไม่ใช่ฟรี) · PUT /admin/supplier-plans/orgs/:id { tier, months?, note }
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const fail = (status, error, extra) => { throw new SP.PlanError(status, error, extra); };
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

// ---------- ผู้จำหน่าย ----------
const supplier = express.Router();
supplier.use(requireAuth);
async function me(req) {
  if (!['organization', 'organization_member'].includes(req.subject.subjectType)) fail(403, 'organization_subject_required');
  const orgId = await SP.orgOf(req.subject);
  if (!orgId) fail(403, 'organization_subject_required');
  return { orgId, owner: req.subject.subjectType === 'organization' };
}
const odb = (orgId, fn) => withSessionContext('organization', orgId, fn);

supplier.get('/', route(async (req) => {
  const { orgId, owner } = await me(req);
  return odb(orgId, async (c) => {
    const s = await SP.settings(c);
    const applies = await SP.applies(c, orgId);
    const eff = SP.effective(applies ? await SP.loadPlan(c, orgId) : { tier: 'max', expires_at: null, readonly_tier: 'max' }, s);
    if (!applies) eff.product_limit = null;
    return {
      applies, can_request: owner && applies, plan: eff,
      products: { active: await SP.activeProducts(c, orgId), limit: eff.product_limit },
      tiers: SP.TIERS.map((t) => ({ tier: t, tier_th: SP.TIER_TH[t], price_monthly: price(s, t), product_limit: s.limits[t] })),
      features: SP.FEATURE_KEYS.map((k) => ({ key: k, label: SP.FEATURES[k].label, page: SP.FEATURES[k].page, tier: s.tiers[k], access: eff.features[k] })),
      payment_note: s.payment_note,
      requests: applies ? (await c.query(`SELECT ${REQ_COLS} FROM saas.supplier_plan_request r WHERE r.org_id = $1 ORDER BY r.created_at DESC LIMIT 20`, [orgId])).rows : [],
    };
  });
}));

supplier.post('/requests', route(async (req) => {
  const { orgId, owner } = await me(req);
  if (!owner) fail(403, 'owner_only');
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
  return odb(orgId, async (c) => {
    if (!(await SP.applies(c, orgId))) fail(409, 'plan_not_applicable');
    if ((await c.query(`SELECT 1 FROM saas.supplier_plan_request WHERE org_id = $1 AND status = 'pending'`, [orgId])).rowCount) fail(409, 'request_pending');
    const s = await SP.settings(c);
    const r = (await c.query(
      `INSERT INTO saas.supplier_plan_request (org_id, requested_tier, months, amount, paid_on, bank_ref, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING request_id, amount::float AS amount`,
      [orgId, tier, months, price(s, tier) * months, paidOn, ref, note],
    )).rows[0];
    return { request_id: r.request_id, amount: r.amount, status: 'pending' };
  });
}, 201));

supplier.post('/requests/:id/cancel', route(async (req) => {
  const { orgId, owner } = await me(req);
  if (!owner) fail(403, 'owner_only');
  const id = str(req.params.id);
  if (!UUID_RE.test(id)) fail(404, 'request_not_found');
  return odb(orgId, async (c) => {
    const r = (await c.query('SELECT status FROM saas.supplier_plan_request WHERE request_id = $1 AND org_id = $2 FOR UPDATE', [id, orgId])).rows[0];
    if (!r) fail(404, 'request_not_found');
    if (r.status !== 'pending') fail(409, 'request_not_pending');
    await c.query(`UPDATE saas.supplier_plan_request SET status = 'cancelled', decided_at = now() WHERE request_id = $1`, [id]);
    return { status: 'cancelled' };
  });
}));

// ---------- ทีมงาน ----------
const admin = express.Router();
admin.use('/supplier-plans', requireAuth, requirePlatform);
const pdb = (req, fn) => withSessionContext('platform', req.subject.subjectId, fn);
const by = (req) => `admin:${req.subject.adminId || 'platform'}`;

admin.get('/supplier-plans/settings', route((req) => pdb(req, async (c) => {
  const s = await SP.settings(c);
  return { price_monthly: s.price_monthly, product_limit: s.limits, payment_note: s.payment_note, trial_tier: s.trial_tier, trial_days: s.trial_days,
    updated_at: s.updated_at, updated_by: s.updated_by,
    features: SP.FEATURE_KEYS.map((k) => ({ key: k, label: SP.FEATURES[k].label, tier: s.tiers[k], default_tier: SP.FEATURES[k].tier })) };
})));

admin.put('/supplier-plans/settings', route((req) => pdb(req, async (c) => {
  const b = req.body || {};
  const pm = { free: 0 };
  for (const t of ['pro', 'max']) {
    const v = Number(b.price_monthly && b.price_monthly[t]);
    if (!Number.isFinite(v) || v < 0 || v > 1e6) fail(400, 'invalid_input', { field: `price_monthly.${t}` });
    pm[t] = Math.round(v * 100) / 100;
  }
  const pl = {};
  for (const t of SP.TIERS) {
    const raw = b.product_limit ? b.product_limit[t] : undefined;
    if (raw === null || raw === '' || raw === undefined) { pl[t] = null; continue; }
    const v = Number(raw);
    if (!Number.isInteger(v) || v < 0 || v > 100000) fail(400, 'invalid_input', { field: `product_limit.${t}` });
    pl[t] = v;
  }
  const ft = {};
  for (const [k, t] of Object.entries(b.feature_tiers || {})) {
    if (!SP.FEATURES[k] || !SP.TIERS.includes(t)) fail(400, 'invalid_input', { field: 'feature_tiers', feature: k });
    ft[k] = t;
  }
  const note = str(b.payment_note).slice(0, 1000) || null;
  const cur = await SP.settings(c);
  const trialTier = b.trial_tier === undefined ? cur.trial_tier : str(b.trial_tier);
  if (!SP.TIERS.includes(trialTier)) fail(400, 'invalid_input', { field: 'trial_tier' });
  const trialDays = b.trial_days === undefined ? cur.trial_days : Number(b.trial_days);
  if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > 365) fail(400, 'invalid_input', { field: 'trial_days' });
  await c.query(`UPDATE saas.supplier_plan_setting SET price_monthly = $1, product_limit = $2, feature_tiers = $3, payment_note = $4, trial_tier = $5, trial_days = $6,
                         updated_by = $7, updated_at = now() WHERE id = 1`,
    [JSON.stringify(pm), JSON.stringify(pl), JSON.stringify(ft), note, trialTier, trialDays, by(req)]);
  const s = await SP.settings(c);
  return { price_monthly: s.price_monthly, product_limit: s.limits, payment_note: s.payment_note, trial_tier: s.trial_tier, trial_days: s.trial_days,
    features: SP.FEATURE_KEYS.map((k) => ({ key: k, tier: s.tiers[k] })) };
})));

admin.get('/supplier-plans/requests', route((req) => pdb(req, async (c) => {
  const st = str(req.query.status) || 'pending';
  if (!['pending', 'approved', 'rejected', 'cancelled', 'all'].includes(st)) fail(400, 'invalid_input', { field: 'status' });
  return { requests: (await c.query(
    `SELECT ${REQ_COLS}, r.org_id, o.org_name, o.org_type, pv.province_name_th, p.tier AS current_tier, p.expires_at AS current_expires_at
       FROM saas.supplier_plan_request r JOIN identity.organization o ON o.org_id = r.org_id
       LEFT JOIN registry.province pv ON pv.iso_code = o.region_code LEFT JOIN saas.supplier_plan p ON p.org_id = r.org_id
      WHERE ($1 = 'all' OR r.status = $1) ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 500`, [st],
  )).rows };
})));

admin.post('/supplier-plans/requests/:id/:action', route((req) => pdb(req, async (c) => {
  if (!['approve', 'reject'].includes(req.params.action)) fail(404, 'not_found');
  const id = str(req.params.id);
  if (!UUID_RE.test(id)) fail(404, 'request_not_found');
  const note = str(req.body && req.body.note).slice(0, 500) || null;
  const r = (await c.query('SELECT * FROM saas.supplier_plan_request WHERE request_id = $1 FOR UPDATE', [id])).rows[0];
  if (!r) fail(404, 'request_not_found');
  if (r.status !== 'pending') fail(409, 'request_not_pending', { current_status: r.status });
  if (req.params.action === 'reject') {
    if (!note) fail(400, 'note_required');
    await c.query(`UPDATE saas.supplier_plan_request SET status = 'rejected', admin_note = $2, decided_by = $3, decided_at = now() WHERE request_id = $1`, [id, note, by(req)]);
    return { status: 'rejected' };
  }
  const old = await SP.loadPlan(c, r.org_id);
  const plan = await SP.setPlan(c, r.org_id, { tier: r.requested_tier, expiresAt: SP.extendFrom(old, r.requested_tier, r.months),
    note: `อนุมัติคำขอ ${SP.TIER_TH[r.requested_tier]} ${r.months} เดือน${note ? ` · ${note}` : ''}` }, by(req));
  await c.query(`UPDATE saas.supplier_plan_request SET status = 'approved', admin_note = $2, decided_by = $3, decided_at = now() WHERE request_id = $1`, [id, note, by(req)]);
  return { status: 'approved', tier: plan.tier, expires_at: plan.expires_at };
})));

admin.get('/supplier-plans/orgs', route((req) => pdb(req, async (c) => {
  const q = str(req.query.q).slice(0, 60);
  const s = await SP.settings(c);
  const cols = `o.org_id, o.org_name, o.org_type, o.tax_id, pv.province_name_th, p.tier, p.expires_at, p.readonly_tier, p.note,
    (SELECT count(*)::int FROM marketplace.product_listing l WHERE l.org_id = o.org_id AND l.is_active) AS active_products`;
  const rows = (await c.query(
    q ? `SELECT ${cols} FROM identity.organization o LEFT JOIN saas.supplier_plan p ON p.org_id = o.org_id LEFT JOIN registry.province pv ON pv.iso_code = o.region_code
          WHERE o.org_type = ANY($2::text[]) AND (o.org_name ILIKE $1 OR o.tax_id LIKE $1) ORDER BY o.org_name LIMIT 50`
      : `SELECT ${cols} FROM saas.supplier_plan p JOIN identity.organization o ON o.org_id = p.org_id LEFT JOIN registry.province pv ON pv.iso_code = o.region_code
          WHERE p.tier <> 'free' AND o.org_type = ANY($1::text[]) ORDER BY p.expires_at NULLS LAST LIMIT 500`,
    q ? [`%${q.replace(/[%_\\]/g, '\\$&')}%`, SP.SUPPLIER_TYPES] : [SP.SUPPLIER_TYPES],
  )).rows.map((r) => {
    const eff = SP.effective(r.tier ? r : null, s);
    return { ...r, effective: eff.tier, product_limit: eff.product_limit };
  });
  return { orgs: rows };
})));

admin.put('/supplier-plans/orgs/:id', route((req) => pdb(req, async (c) => {
  const id = str(req.params.id);
  if (!UUID_RE.test(id) || !(await SP.applies(c, id))) fail(404, 'supplier_not_found');
  const b = req.body || {};
  const tier = str(b.tier);
  if (!SP.TIERS.includes(tier)) fail(400, 'invalid_input', { field: 'tier' });
  let expiresAt = null;
  if (b.months !== undefined && b.months !== null && b.months !== '') {
    const m = Number(b.months);
    if (!Number.isInteger(m) || m < 1 || m > 60) fail(400, 'invalid_input', { field: 'months' });
    expiresAt = SP.extendFrom(null, tier, m);
  }
  const note = str(b.note).slice(0, 500);
  if (note.length < 3) fail(400, 'invalid_input', { field: 'note' });
  const plan = await SP.setPlan(c, id, { tier, expiresAt: tier === 'free' ? null : expiresAt, note }, by(req));
  return { tier: plan.tier, expires_at: plan.expires_at };
})));

module.exports = { supplier, admin };
