/**
 * แพ็กเกจพอร์ทัลผู้จำหน่ายสินค้า/ปัจจัยการผลิต ฟรี / Pro / Max (db/grant_supplier_plans.sql)
 *
 *   ใช้กับองค์กรประเภท SUPPLIER_TYPES เท่านั้น (พอร์ทัลหลักคือ inputsupplier/) — องค์กรประเภทอื่นที่มีบทบาทผู้จำหน่ายเพิ่ม
 *   (สหกรณ์ กองทุน วิสาหกิจชุมชน โรงสี ฯลฯ) ใช้ตลาดเดียวกันจากพอร์ทัลของตน จึงไม่ถูกจำกัด
 *   FEATURES  เมนู + แพ็กเกจเริ่มต้น (ทีมงานย้ายได้) + การล็อกหลังบ้าน:
 *             view  = path ที่เปิดดู (GET) — ล็อกเมื่อไม่เคยมีสิทธิ์ ('none') · ดูได้เมื่อแพ็กเกจหมดอายุ ('read')
 *             write = [method, regex] งานใหม่ (ประกาศ/เสนอราคา/ประมูล/ออกใบสั่งซื้อ) — ต้องมีสิทธิ์เต็ม ('full')
 *             งานต่อเนื่องของเอกสารที่มีอยู่แล้ว (รับใบสั่งซื้อ วางบิล ส่งสินค้า) ไม่ล็อก — ไม่ให้ค้างภาระกับคู่ค้า
 *   product_limit  จำนวนสินค้าที่เปิดขายในแค็ตตาล็อกตามแพ็กเกจ (null = ไม่จำกัด)
 *   ทดลองใช้  ผู้จำหน่ายที่ผ่าน KYB และยังไม่มีแพ็กเกจ ได้ trial_tier ตาม trial_days ครั้งแรกที่ใช้พอร์ทัล (ตั้งในหน้าแอดมิน · 0 = ไม่มี)
 */
const jwt = require('jsonwebtoken');
const { withSessionContext } = require('../db/pool');

const SUPPLIER_TYPES = ['InputSupplier', 'SeafoodSupplier', 'MeatSupplier', 'ProduceSupplier'];
const TIERS = ['free', 'pro', 'max'];
const RANK = { free: 0, pro: 1, max: 2 };
const TIER_TH = { free: 'ฟรี', pro: 'Pro', max: 'Max' };
const FEATURES = {
  catalog: { tier: 'free', label: 'แค็ตตาล็อกสินค้า', page: 'catalog', mount: '/inputsupplier', view: ['/products'], write: [['POST', /^\/products$/]] },
  orders: { tier: 'free', label: 'คำสั่งซื้อจากเกษตรกร/สหกรณ์', page: 'orders', mount: '/inputsupplier', view: ['/orders'], write: [] },
  rfq: { tier: 'pro', label: 'ตลาดขอใบเสนอราคา (RFQ)', page: 'rfq', mount: '/procurement', view: ['/rfqs', '/quotes', '/rfq-products'],
    write: [['POST', /^\/rfqs$/], ['POST', /^\/rfqs\/[^/]+\/quotes$/]] },
  auction: { tier: 'pro', label: 'e-Auction (ประมูลราคา)', page: 'auction', mount: '/procurement', view: ['/auctions', '/auction-requests'],
    write: [['POST', /^\/auctions$/], ['POST', /^\/auctions\/[^/]+\/bids$/]] },
  contracts: { tier: 'pro', label: 'สัญญาและใบสั่งซื้อ', page: 'contracts', mount: '/procurement', view: ['/contracts', '/purchase-orders', '/goods-receipts', '/invoices'],
    write: [['POST', /^\/purchase-orders$/]] },
  group_buy: { tier: 'max', label: 'ประมูลรวมออเดอร์ (ผลประมูล/ใบส่งสินค้า)', page: 'group_buy', mount: '/procurement',
    view: ['/group-buy-awards', '/delivery-notes', '/group-buy-auctions'], write: [['PUT', /^\/group-buy-auctions\/[^/]+\/supply-offers$/]] },
};
const FEATURE_KEYS = Object.keys(FEATURES);
const BID_RE = /^\/auctions\/([^/]+)\/bids$/;

class PlanError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}

async function settings(c) {
  const s = (await c.query('SELECT * FROM saas.supplier_plan_setting WHERE id = 1')).rows[0];
  const tiers = Object.fromEntries(FEATURE_KEYS.map((k) => [k, TIERS.includes((s.feature_tiers || {})[k]) ? s.feature_tiers[k] : FEATURES[k].tier]));
  const limits = Object.fromEntries(TIERS.map((t) => {
    const v = (s.product_limit || {})[t];
    return [t, v === null || v === undefined ? null : Number(v)];
  }));
  return { ...s, tiers, limits };
}

/** แพ็กเกจขององค์กร · ยังไม่มีแถว + ผ่าน KYB + ตั้งช่วงทดลองไว้ = เริ่มทดลองใช้ (ครั้งแรกที่ใช้พอร์ทัล) */
async function loadPlan(c, orgId) {
  const p = (await c.query('SELECT * FROM saas.supplier_plan WHERE org_id = $1', [orgId])).rows[0];
  if (p) return p;
  const o = (await c.query('SELECT org_type, kyb_status FROM identity.organization WHERE org_id = $1', [orgId])).rows[0];
  if (!o || !SUPPLIER_TYPES.includes(o.org_type) || o.kyb_status !== 'Verified') return null;
  const s = (await c.query('SELECT trial_tier, trial_days FROM saas.supplier_plan_setting WHERE id = 1')).rows[0];
  if (!s || !s.trial_days || s.trial_tier === 'free') return null;
  const row = (await c.query(
    `INSERT INTO saas.supplier_plan (org_id, tier, expires_at, is_trial, note, updated_by)
     VALUES ($1, $2, now() + make_interval(days => $3), true, $4, 'system') ON CONFLICT (org_id) DO NOTHING RETURNING *`,
    [orgId, s.trial_tier, s.trial_days, `ทดลองใช้ ${TIER_TH[s.trial_tier]} ${s.trial_days} วัน`],
  )).rows[0];
  if (!row) return (await c.query('SELECT * FROM saas.supplier_plan WHERE org_id = $1', [orgId])).rows[0] || null;
  await c.query('INSERT INTO saas.supplier_plan_history (org_id, from_tier, to_tier, expires_at, reason, changed_by) VALUES ($1, NULL, $2, $3, $4, $5)',
    [orgId, row.tier, row.expires_at, row.note, 'system']);
  return row;
}

/** องค์กรนี้อยู่ภายใต้แพ็กเกจผู้จำหน่ายหรือไม่ */
async function applies(c, orgId) {
  const o = (await c.query('SELECT org_type FROM identity.organization WHERE org_id = $1', [orgId])).rows[0];
  return Boolean(o && SUPPLIER_TYPES.includes(o.org_type));
}

function effective(p, s, now = Date.now()) {
  const row = p || { tier: 'free', expires_at: null, readonly_tier: 'free' };
  const active = !row.expires_at || new Date(row.expires_at).getTime() > now;
  const tier = active ? row.tier : 'free';
  const read = [row.readonly_tier, active ? 'free' : row.tier].reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'free');
  const features = {};
  for (const k of FEATURE_KEYS) {
    const need = s.tiers[k];
    features[k] = RANK[tier] >= RANK[need] ? 'full' : (RANK[read] >= RANK[need] ? 'read' : 'none');
  }
  const daysLeft = row.expires_at && active ? Math.ceil((new Date(row.expires_at).getTime() - now) / 864e5) : null;
  return { tier, tier_th: TIER_TH[tier], plan_tier: row.tier, active, is_trial: Boolean(row.is_trial && active), expires_at: row.expires_at, days_left: daysLeft,
    readonly_tier: read, product_limit: s.limits[tier], features };
}

/** สินค้าที่เปิดขายอยู่ — แค็ตตาล็อกเดิม + ตลาดหลายหมวด (grant_market_core_mk1.sql) */
const activeProducts = async (c, orgId) => {
  const mk = (await c.query(`SELECT to_regclass('market.product') IS NOT NULL AS ok`)).rows[0].ok;
  return Number((await c.query(`SELECT (SELECT count(*) FROM marketplace.product_listing WHERE org_id = $1 AND is_active)${mk ? ` + (SELECT count(*) FROM market.product WHERE org_id = $1 AND status = 'active')` : ''} AS n`, [orgId])).rows[0].n);
};

/** ตรวจโควตาก่อนเพิ่ม/เปิดขายสินค้า (ไม่ใช่ประเภทผู้จำหน่าย = ไม่จำกัด) */
async function assertProductQuota(c, orgId, adding = 1) {
  if (!(await applies(c, orgId))) return;
  if ((await c.query(`SELECT to_regclass('saas.supplier_plan_setting') IS NOT NULL AS ok`)).rows[0].ok === false) return;
  const s = await settings(c);
  const eff = effective(await loadPlan(c, orgId), s);
  if (eff.product_limit === null) return;
  const used = await activeProducts(c, orgId);
  if (used + adding > eff.product_limit) throw new PlanError(402, 'plan_product_limit', { tier: eff.tier, used, limit: eff.product_limit });
}

/** องค์กรของผู้เรียก: บัญชีองค์กร หรือบัญชีเจ้าหน้าที่ (organization_member) */
async function orgOf(payload) {
  if (payload.subjectType === 'organization') return payload.subjectId;
  if (payload.subjectType !== 'organization_member') return null;
  return withSessionContext('organization_member', payload.subjectId, async (c) => (
    (await c.query('SELECT org_id FROM identity.organization_member WHERE member_id = $1', [payload.subjectId])).rows[0] || {}).org_id || null);
}

/** เมนูและชนิดคำขอ ('view' | 'write') ของ path นี้ · null = ไม่ล็อก */
async function match(c, mount, method, path) {
  for (const k of FEATURE_KEYS) {
    const f = FEATURES[k];
    if (f.mount !== mount) continue;
    const w = f.write.find(([m, re]) => m === method && re.test(path));
    if (w) {
      // เสนอราคาในประมูลรวมออเดอร์ = เมนูประมูลรวมออเดอร์ (ไม่ใช่ e-Auction)
      const bid = k === 'auction' && path.match(BID_RE);
      if (bid && /^[0-9a-f-]{36}$/i.test(bid[1]) && (await c.query(
        'SELECT 1 FROM procurement.auction a JOIN procurement.group_buy g ON g.converted_rfq_id = a.rfq_id WHERE a.auction_id = $1', [bid[1]],
      )).rowCount) return { feature: 'group_buy', kind: 'write' };
      return { feature: k, kind: 'write' };
    }
  }
  if (method !== 'GET' && method !== 'HEAD') return null;
  for (const k of FEATURE_KEYS) {
    const f = FEATURES[k];
    if (f.mount === mount && f.view.some((p) => path === p || path.startsWith(`${p}/`))) return { feature: k, kind: 'view' };
  }
  return null;
}

/** middleware: ล็อกตามแพ็กเกจ (ไม่มี/ผิด token · ไม่ใช่ผู้จำหน่าย = ปล่อยให้ router ตอบตามเดิม) */
function gate(mount) {
  return async (req, res, next) => {
    try {
      const [scheme, token] = (req.get('authorization') || '').split(' ');
      if (scheme !== 'Bearer' || !token) return next();
      let payload;
      try { payload = jwt.verify(token, process.env.JWT_SECRET); } catch (e) { return next(); }
      if (!['organization', 'organization_member'].includes(payload.subjectType)) return next();
      const orgId = await orgOf(payload);
      if (!orgId) return next();
      const out = await withSessionContext('organization', orgId, async (c) => {
        if ((await c.query(`SELECT to_regclass('saas.supplier_plan_setting') IS NOT NULL AS ok`)).rows[0].ok === false) return null;
        if (!(await applies(c, orgId))) return null;
        const m = await match(c, mount, req.method, req.path);
        if (!m) return null;
        const s = await settings(c);
        const eff = effective(await loadPlan(c, orgId), s);
        const access = eff.features[m.feature];
        if (access === 'full' || (access === 'read' && m.kind === 'view')) return null;
        return { error: access === 'read' ? 'plan_read_only' : 'plan_required', feature: m.feature, feature_label: FEATURES[m.feature].label,
          required_tier: s.tiers[m.feature], tier: eff.tier, expires_at: eff.expires_at };
      });
      if (!out) return next();
      return res.status(402).json(out);
    } catch (err) { return next(err); }
  };
}

async function setPlan(c, orgId, { tier, expiresAt, note }, by) {
  const old = await loadPlan(c, orgId);
  const s = await settings(c);
  const was = effective(old, s);
  const readonly = [old ? old.readonly_tier : 'free', was.tier, tier].reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'free');
  const row = (await c.query(
    `INSERT INTO saas.supplier_plan (org_id, tier, expires_at, readonly_tier, note, updated_by) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier, expires_at = EXCLUDED.expires_at, readonly_tier = EXCLUDED.readonly_tier, is_trial = false,
            note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()
     RETURNING *`, [orgId, tier, expiresAt, readonly, note, by],
  )).rows[0];
  await c.query('INSERT INTO saas.supplier_plan_history (org_id, from_tier, to_tier, expires_at, reason, changed_by) VALUES ($1, $2, $3, $4, $5, $6)',
    [orgId, was.tier, tier, expiresAt, note, by]);
  return row;
}

function extendFrom(old, tier, months, now = Date.now()) {
  const base = old && old.tier === tier && old.expires_at && new Date(old.expires_at).getTime() > now ? new Date(old.expires_at) : new Date(now);
  const d = new Date(base);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString();
}

module.exports = {
  SUPPLIER_TYPES, TIERS, RANK, TIER_TH, FEATURES, FEATURE_KEYS, PlanError, settings, loadPlan, applies, effective, activeProducts,
  assertProductQuota, orgOf, match, gate, setPlan, extendFrom,
};
