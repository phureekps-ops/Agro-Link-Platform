/**
 * แพ็กเกจพอร์ทัลเกษตรกร ฟรี / Pro / Max (db/grant_farmer_plans.sql)
 *
 *   FEATURES       เมนูของพอร์ทัลเกษตรกร + แพ็กเกจเริ่มต้น + path หลังบ้านที่ล็อก (ทีมงานย้ายแพ็กเกจได้ — saas.farmer_plan_setting.feature_tiers)
 *   effective      แพ็กเกจที่มีผล (ไม่มีแถว/หมดอายุ = ฟรี) + สิทธิ์รายเมนู 'full' | 'read' | 'none'
 *                  'read' = เมนูของแพ็กเกจที่เคยใช้ (readonly_tier) — ดูข้อมูลเดิมได้ แก้/ยื่นใหม่ไม่ได้
 *   gate           middleware ล็อกหลังบ้านตาม path — mount ก่อน router ของ /farmer และ /insure ใน server.js
 *                  ตอบ 402 (ต้องอัปเกรด) แทน 403 เพื่อไม่ให้พอร์ทัลออกจากระบบ · ใช้กับบัญชีเกษตรกรเท่านั้น
 */
const jwt = require('jsonwebtoken');
const { withSessionContext } = require('../db/pool');

const TIERS = ['free', 'pro', 'max'];
const RANK = { free: 0, pro: 1, max: 2 };
const TIER_TH = { free: 'ฟรี', pro: 'Pro', max: 'Max' };
/** page = data-page ในพอร์ทัล · paths = path ใต้ mount ที่ล็อก (ไม่มี = ล็อกเฉพาะหน้าจอ) */
const FEATURES = {
  memberships: { tier: 'free', label: 'สมาชิกภาพของฉัน', page: 'memberships', mount: '/farmer', paths: ['/memberships', '/membership-claims'] },
  units: { tier: 'free', label: 'แปลง / หน่วยผลิต', page: 'units', mount: '/farmer', paths: ['/production-units'] },
  contracts: { tier: 'free', label: 'สัญญา', page: 'contracts', mount: '/farmer', paths: ['/contracts'] },
  notifications: { tier: 'free', label: 'แจ้งเตือน', page: 'notifications', mount: '/farmer', paths: ['/notifications'] },
  group_order: { tier: 'free', label: 'รวมออเดอร์ซื้อสินค้าเกษตร', page: 'group-order', mount: null, paths: [] },
  insurance: { tier: 'free', label: 'ประกันภัยเกษตร', page: 'insurance', mount: '/insure', paths: ['/'] },
  oae: { tier: 'free', label: 'ข้อมูลเศรษฐกิจการเกษตร (สศก.)', page: 'oae', mount: '/farmer', paths: ['/oae'] },
  credit_score: { tier: 'pro', label: 'คะแนนความน่าเชื่อถือ', page: 'credit-score', mount: '/farmer', paths: ['/credit-score'] },
  loans: { tier: 'pro', label: 'คำขอสินเชื่อ', page: 'loans', mount: '/farmer', paths: ['/loan-applications', '/lenders'] },
  fertilizer: { tier: 'free', label: 'ปุ๋ยสั่งตัด (ข้อมูลดิน กพด.)', page: 'fertilizer', mount: '/farmer',
    paths: ['/soil-tests', '/ldd', '/fertilizer-formula', '/fertilizer-mixing-providers', '/fertilizer-mixing-orders', '/fertilizer-mixing-groups'] },
  agrimap: { tier: 'max', label: 'เตือนภัยน้ำ/ภูมิอากาศ (Agri-Map)', page: 'agrimap', mount: '/farmer', paths: ['/agrimap'] },
};
const FEATURE_KEYS = Object.keys(FEATURES);

class PlanError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}

async function settings(c) {
  const s = (await c.query('SELECT * FROM saas.farmer_plan_setting WHERE id = 1')).rows[0];
  const tiers = Object.fromEntries(FEATURE_KEYS.map((k) => [k, TIERS.includes((s.feature_tiers || {})[k]) ? s.feature_tiers[k] : FEATURES[k].tier]));
  return { ...s, tiers };
}

async function loadPlan(c, farmerId) {
  return (await c.query('SELECT * FROM saas.farmer_plan WHERE farmer_id = $1', [farmerId])).rows[0] || null;
}

/** แพ็กเกจที่มีผล + สิทธิ์รายเมนู (tiers = การจัดเมนูปัจจุบัน) */
function effective(p, tiers, now = Date.now()) {
  const row = p || { tier: 'free', expires_at: null, readonly_tier: 'free' };
  const active = !row.expires_at || new Date(row.expires_at).getTime() > now;
  const tier = active ? row.tier : 'free';
  const read = [row.readonly_tier, active ? 'free' : row.tier].reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'free');
  const features = {};
  for (const k of FEATURE_KEYS) {
    const need = tiers[k];
    features[k] = RANK[tier] >= RANK[need] ? 'full' : (RANK[read] >= RANK[need] ? 'read' : 'none');
  }
  const daysLeft = row.expires_at && active ? Math.ceil((new Date(row.expires_at).getTime() - now) / 864e5) : null;
  return { tier, tier_th: TIER_TH[tier], plan_tier: row.tier, active, expires_at: row.expires_at, days_left: daysLeft, readonly_tier: read, features };
}

/** เมนูที่ path นี้เป็นของ (mount = '/farmer' หรือ '/insure') */
function featureOf(mount, path) {
  for (const k of FEATURE_KEYS) {
    const f = FEATURES[k];
    if (f.mount !== mount) continue;
    if (f.paths.some((p) => p === '/' || path === p || path.startsWith(`${p}/`) || path.startsWith(`${p}?`))) return k;
  }
  return null;
}

/** middleware: ล็อกหลังบ้านตามแพ็กเกจ (ไม่มี/ผิด token หรือไม่ใช่บัญชีเกษตรกร = ปล่อยให้ router ตอบตามเดิม) */
function gate(mount) {
  return async (req, res, next) => {
    try {
      const feature = featureOf(mount, req.path);
      if (!feature) return next();
      const [scheme, token] = (req.get('authorization') || '').split(' ');
      if (scheme !== 'Bearer' || !token) return next();
      let payload;
      try { payload = jwt.verify(token, process.env.JWT_SECRET); } catch (e) { return next(); }
      if (payload.subjectType !== 'farmer' || !payload.subjectId) return next();
      const eff = await withSessionContext('farmer', payload.subjectId, async (c) => {
        if ((await c.query(`SELECT to_regclass('saas.farmer_plan_setting') IS NOT NULL AS ok`)).rows[0].ok === false) return null; // ยังไม่รัน SQL
        return effective(await loadPlan(c, payload.subjectId), (await settings(c)).tiers);
      });
      if (!eff) return next();
      const access = eff.features[feature];
      if (access === 'full') return next();
      if (access === 'read' && ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
      const s = await withSessionContext('farmer', payload.subjectId, settings);
      return res.status(402).json({
        error: access === 'read' ? 'plan_read_only' : 'plan_required', feature, feature_label: FEATURES[feature].label,
        required_tier: s.tiers[feature], tier: eff.tier, expires_at: eff.expires_at,
      });
    } catch (err) { return next(err); }
  };
}

/** ตั้งแพ็กเกจ (ทีมงานอนุมัติคำขอ / ตั้งตรง) — ลดแพ็กเกจ = เมนูเดิมยังดูได้ */
async function setPlan(c, farmerId, { tier, expiresAt, note }, by) {
  const old = await loadPlan(c, farmerId);
  const s = await settings(c);
  const was = effective(old, s.tiers);
  const readonly = [old ? old.readonly_tier : 'free', was.tier, tier].reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'free');
  const row = (await c.query(
    `INSERT INTO saas.farmer_plan (farmer_id, tier, expires_at, readonly_tier, note, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (farmer_id) DO UPDATE SET tier = EXCLUDED.tier, expires_at = EXCLUDED.expires_at, readonly_tier = EXCLUDED.readonly_tier,
            note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()
     RETURNING *`, [farmerId, tier, expiresAt, readonly, note, by],
  )).rows[0];
  await c.query(
    `INSERT INTO saas.farmer_plan_history (farmer_id, from_tier, to_tier, expires_at, reason, changed_by) VALUES ($1, $2, $3, $4, $5, $6)`,
    [farmerId, was.tier, tier, expiresAt, note, by],
  );
  return row;
}

/** วันหมดอายุใหม่เมื่อซื้อ/ต่อ n เดือน: แพ็กเกจเดิมยังใช้ได้และเป็นระดับเดียวกัน = ต่อจากวันหมดอายุเดิม */
function extendFrom(old, tier, months, now = Date.now()) {
  const base = old && old.tier === tier && old.expires_at && new Date(old.expires_at).getTime() > now ? new Date(old.expires_at) : new Date(now);
  const d = new Date(base);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString();
}

module.exports = { TIERS, RANK, TIER_TH, FEATURES, FEATURE_KEYS, PlanError, settings, loadPlan, effective, featureOf, gate, setPlan, extendFrom };
