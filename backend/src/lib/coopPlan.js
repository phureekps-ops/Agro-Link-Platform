/**
 * แพ็กเกจพอร์ทัลสหกรณ์ T1 (db/grant_coop_plans_t1.sql) — ฟรี / Pro / Max
 *
 *   FEATURES       เมนูที่ต้องใช้แพ็กเกจ (เมนูที่ไม่อยู่ในรายการนี้ใช้ได้ทุกแพ็กเกจ)
 *   effectivePlan  แพ็กเกจที่มีผลตอนนี้ (หมดอายุ = ฟรี · เมนูของแพ็กเกจเดิมยังดูได้แบบอ่านอย่างเดียว)
 *   accessFor      'full' | 'read' | 'none' ต่อเมนู
 *   gate(feature)  middleware ล็อกหลังบ้าน — mount ก่อน router ของเมนูนั้นใน server.js
 *                  ใช้รหัส 402 (ต้องชำระ/อัปเกรด) แทน 403 เพื่อไม่ให้พอร์ทัลออกจากระบบ (api.js ของพอร์ทัลสหกรณ์ออกจากระบบเมื่อได้ 403)
 * ใช้เฉพาะองค์กรที่มีบทบาทสหกรณ์ (Cooperative ที่ยืนยันแล้ว) — องค์กรประเภทอื่น/เกษตรกร/ทีมงานผ่านไปตามเดิม
 */
const jwt = require('jsonwebtoken');
const { withSessionContext } = require('../db/pool');

const TIERS = ['free', 'pro', 'max'];
const RANK = { free: 0, pro: 1, max: 2 };
const TIER_TH = { free: 'ฟรี', pro: 'Pro', max: 'Max' };
const FEATURES = {
  warehouse: { tier: 'pro', label: 'คลังสินค้า/ลานตาก' },
  processing: { tier: 'pro', label: 'การแปรรูปผลผลิต' },
  logistics: { tier: 'pro', label: 'การขนส่ง' },
  trace: { tier: 'pro', label: 'ตรวจสอบย้อนกลับ & QR' },
  farmer360: { tier: 'pro', label: 'ข้อมูลเกษตรกร (Farmer 360°)' },
  finance: { tier: 'pro', label: 'การเงิน & เติมทุนหมุนเวียน' },
  satellite: { tier: 'max', label: 'ดาวเทียมแปลงสมาชิก' },
  plot_ai: { tier: 'max', label: 'AI ติดตามแปลง & พยากรณ์ผลผลิต' },
  carbon: { tier: 'max', label: 'คาร์บอนเครดิต' },
  mushroom: { tier: 'addon', label: 'เห็ดฟางครบวงจร (โมดูลเสริม)' },
};
const bkkMonthStart = (now = Date.now()) => {
  const d = new Date(now + 7 * 3600e3);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - 7 * 3600e3).toISOString();
};

async function settings(c) {
  return (await c.query('SELECT * FROM saas.plan_setting WHERE id = 1')).rows[0];
}
async function isCooperative(c, orgId) {
  return !!(await c.query(`SELECT 1 FROM identity.organization_role WHERE org_id = $1 AND role_type = 'Cooperative' AND status = 'Verified'`, [orgId])).rows[0];
}

/** แพ็กเกจของสหกรณ์ (สร้างช่วงทดลองให้อัตโนมัติถ้ายังไม่มี) · null = ไม่ใช่สหกรณ์ */
async function loadPlan(c, orgId) {
  let p = (await c.query('SELECT * FROM saas.coop_plan WHERE org_id = $1', [orgId])).rows[0];
  if (!p) {
    if (!(await isCooperative(c, orgId))) return null;
    const s = await settings(c);
    p = (await c.query(
      `INSERT INTO saas.coop_plan (org_id, tier, expires_at, is_trial, updated_by)
       VALUES ($1, $2, CASE WHEN $3 > 0 THEN now() + make_interval(days => $3) END, $3 > 0 AND $2 <> 'free', 'system')
       ON CONFLICT (org_id) DO NOTHING RETURNING *`, [orgId, s.trial_days > 0 ? s.trial_tier : 'free', s.trial_days],
    )).rows[0] || (await c.query('SELECT * FROM saas.coop_plan WHERE org_id = $1', [orgId])).rows[0];
    await c.query(
      `INSERT INTO saas.coop_plan_history (org_id, from_tier, to_tier, expires_at, is_trial, reason, changed_by)
       VALUES ($1, NULL, $2, $3, $4, $5, 'system')`,
      [orgId, p.tier, p.expires_at, p.is_trial, p.is_trial ? `ทดลองใช้ ${TIER_TH[p.tier]} ${s.trial_days} วัน` : 'เริ่มใช้แพ็กเกจฟรี'],
    );
  }
  return p;
}

/** แพ็กเกจที่มีผล + สิทธิ์รายเมนู */
function effective(p, now = Date.now()) {
  const active = !p.expires_at || new Date(p.expires_at).getTime() > now;
  const tier = active ? p.tier : 'free';
  // อ่านอย่างเดียว: เมนูของแพ็กเกจที่หมดอายุ/เคยลดลง
  const read = [p.readonly_tier, active ? 'free' : p.tier].reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'free');
  const mushroomActive = p.mushroom_addon && (!p.mushroom_expires_at || new Date(p.mushroom_expires_at).getTime() > now);
  const features = {};
  for (const [k, f] of Object.entries(FEATURES)) {
    if (f.tier === 'addon') features[k] = mushroomActive ? 'full' : (p.mushroom_ever ? 'read' : 'none');
    else features[k] = RANK[tier] >= RANK[f.tier] ? 'full' : (RANK[read] >= RANK[f.tier] ? 'read' : 'none');
  }
  const daysLeft = p.expires_at && active ? Math.ceil((new Date(p.expires_at).getTime() - now) / 864e5) : null;
  return { tier, active, plan_tier: p.tier, expires_at: p.expires_at, is_trial: p.is_trial && active, days_left: daysLeft, readonly_tier: read,
    mushroom: { active: mushroomActive, expires_at: p.mushroom_expires_at, ever: p.mushroom_ever }, features };
}
const accessFor = (eff, feature) => (eff.features[feature] || 'full');

/** โควตา: เจ้าหน้าที่ (บัญชีที่ใช้งานอยู่) · ล็อตรับซื้อเดือนนี้ (เฉพาะแพ็กเกจฟรี) */
async function quotas(c, orgId, eff, s) {
  const staffUsed = Number((await c.query(`SELECT count(*) AS n FROM identity.organization_member WHERE org_id = $1 AND status = 'Active'`, [orgId])).rows[0].n);
  const lotsUsed = Number((await c.query('SELECT count(*) AS n FROM produce.lot WHERE buyer_org_id = $1 AND created_at >= $2', [orgId, bkkMonthStart()])).rows[0].n);
  return {
    staff: { used: staffUsed, limit: Number(s.staff_limit[eff.tier]) },
    lots: { used: lotsUsed, limit: eff.tier === 'free' ? Number(s.free_lot_quota) : null, month_start: bkkMonthStart() },
  };
}

class PlanError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
/** ตรวจโควตาก่อนเพิ่มเจ้าหน้าที่/ล็อต — client ต้องอยู่ใน session ของสหกรณ์นั้น · ไม่ใช่สหกรณ์ = ไม่จำกัด */
async function assertQuota(c, orgId, kind) {
  const p = await loadPlan(c, orgId);
  if (!p) return;
  const eff = effective(p);
  const q = await quotas(c, orgId, eff, await settings(c));
  const x = q[kind];
  if (x.limit != null && x.used >= x.limit) {
    throw new PlanError(402, kind === 'staff' ? 'plan_staff_limit' : 'plan_lot_quota', { tier: eff.tier, used: x.used, limit: x.limit });
  }
}

/** องค์กรของผู้เรียก: บัญชีองค์กร หรือบัญชีเจ้าหน้าที่ (organization_member) */
async function orgOf(subject) {
  if (subject.subjectType === 'organization') return subject.subjectId;
  if (subject.subjectType !== 'organization_member') return null;
  return withSessionContext('organization_member', subject.subjectId, async (c) => (
    (await c.query('SELECT org_id FROM identity.organization_member WHERE member_id = $1', [subject.subjectId])).rows[0] || {}).org_id || null);
}

/** middleware: ล็อกเมนูตามแพ็กเกจ (ไม่มี/ผิด token = ปล่อยให้ router ของเมนูตอบ 401 ตามเดิม) */
function gate(feature) {
  const f = FEATURES[feature];
  if (!f) throw new Error(`unknown_plan_feature ${feature}`);
  return async (req, res, next) => {
    try {
      const [scheme, token] = (req.get('authorization') || '').split(' ');
      if (scheme !== 'Bearer' || !token) return next();
      let payload;
      try { payload = jwt.verify(token, process.env.JWT_SECRET); } catch (e) { return next(); }
      const orgId = await orgOf({ subjectType: payload.subjectType, subjectId: payload.subjectId });
      if (!orgId) return next();
      const eff = await withSessionContext('organization', orgId, async (c) => {
        const p = await loadPlan(c, orgId);
        return p ? effective(p) : null;
      });
      if (!eff) return next();
      const access = accessFor(eff, feature);
      if (access === 'full') return next();
      const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
      if (access === 'read' && readOnly) return next();
      return res.status(402).json({
        error: access === 'read' ? 'plan_read_only' : 'plan_required', feature, feature_label: f.label,
        required_tier: f.tier, tier: eff.tier, expires_at: eff.expires_at,
      });
    } catch (err) { return next(err); }
  };
}

/** สหกรณ์โคนม (grant_coop_dairy_flag.sql) — ทีมงานเป็นผู้เปิด · ไม่มีแถว = ปิด */
async function dairyEnabled(c, orgId) {
  return !!(await c.query('SELECT 1 FROM saas.coop_dairy WHERE org_id = $1 AND enabled', [orgId])).rows[0];
}

/** middleware: /dairy ของสหกรณ์ใช้ได้เฉพาะสหกรณ์โคนม → 402 dairy_not_enabled (องค์กรอื่น/ไม่มี token ปล่อยให้ router ตอบตามเดิม) */
function gateDairy() {
  return async (req, res, next) => {
    try {
      const [scheme, token] = (req.get('authorization') || '').split(' ');
      if (scheme !== 'Bearer' || !token) return next();
      let payload;
      try { payload = jwt.verify(token, process.env.JWT_SECRET); } catch (e) { return next(); }
      const orgId = await orgOf({ subjectType: payload.subjectType, subjectId: payload.subjectId });
      if (!orgId) return next();
      const blocked = await withSessionContext('organization', orgId, async (c) => (await isCooperative(c, orgId)) && !(await dairyEnabled(c, orgId)));
      if (!blocked) return next();
      return res.status(402).json({ error: 'dairy_not_enabled', feature_label: 'แพลตฟอร์มบริหารโคนมแห่งชาติ' });
    } catch (err) { return next(err); }
  };
}

/** ทีมงานตั้งแพ็กเกจ — ลดแพ็กเกจ = เมนูเดิมยังดูได้ (readonly_tier) */
async function setPlan(c, orgId, v, by) {
  const old = await loadPlan(c, orgId);
  if (!old) throw new PlanError(404, 'cooperative_not_found');
  const was = effective(old);
  const readonly = [old.readonly_tier, was.tier, v.tier].reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'free');
  const row = (await c.query(
    `UPDATE saas.coop_plan SET tier = $2, expires_at = $3, is_trial = false, readonly_tier = $4, mushroom_addon = $5, mushroom_expires_at = $6,
            mushroom_ever = mushroom_ever OR $5, note = $7, updated_by = $8, updated_at = now() WHERE org_id = $1 RETURNING *`,
    [orgId, v.tier, v.expiresAt, readonly, v.mushroom, v.mushroomExpiresAt, v.note, by],
  )).rows[0];
  await c.query(
    `INSERT INTO saas.coop_plan_history (org_id, from_tier, to_tier, expires_at, is_trial, mushroom_addon, mushroom_expires_at, reason, changed_by)
     VALUES ($1, $2, $3, $4, false, $5, $6, $7, $8)`, [orgId, was.tier, v.tier, v.expiresAt, v.mushroom, v.mushroomExpiresAt, v.note, by],
  );
  return row;
}

module.exports = {
  TIERS, RANK, TIER_TH, FEATURES, settings, loadPlan, effective, accessFor, quotas, assertQuota, gate, setPlan, PlanError, bkkMonthStart, isCooperative, dairyEnabled, gateDairy,
};
