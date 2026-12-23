/**
 * ส่วนที่ใช้ร่วมกันของคิวรถ (routes/truckQueue.js) และเส้นทางประจำ (routes/transportRoutes.js)
 */
const { withSessionContext } = require('../db/pool');
const { TH_PROVINCE_NAME } = require('./thProvinces');
const { httpErr } = require('./fleetBooking');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const CARGO = ['chicken', 'pork', 'seafood', 'vegetable_fruit', 'frozen', 'rice_produce', 'fertilizer_input', 'drinking_water', 'ice', 'building', 'other'];
const CLASSES = ['pickup', '6w', '10w', 'trailer'];
const PROVINCES = Object.values(TH_PROVINCE_NAME);
const DAYS = [0, 1, 2, 3, 4, 5, 6];
const OWNER_ROLES = ['Logistics', 'Cooperative']; // องค์กรที่ดูแลคิว/เส้นทางได้

const fail = (status, error, extra) => { throw httpErr(status, error, extra); };
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const n = (v) => (v === null || v === undefined ? null : Number(v));
const needUuid = (v, error) => { if (!UUID_RE.test(str(v))) fail(404, error); };
const isDate = (v) => DATE_RE.test(v) && !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime()) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
/** รายการจากค่าที่กำหนดเท่านั้น (ไม่ซ้ำ) */
const list = (v, valid, error) => { const x = v === undefined || v === null ? [] : v; if (!Array.isArray(x) || x.some((i) => !valid.includes(i))) fail(400, error); return [...new Set(x)]; };
const phone = (v) => { const p = str(v).replace(/[\s-]/g, '') || null; if (p && !/^\+?[0-9]{9,12}$/.test(p)) fail(400, 'invalid_phone'); return p; };
/** ช่วงวันที่ { from, until } (เว้นได้) */
const period = (b) => {
  const from = str(b.effective_from) || null; const until = str(b.effective_until) || null;
  if ((from && !isDate(from)) || (until && !isDate(until)) || (from && until && until < from)) fail(400, 'invalid_period');
  return { from, until };
};
const wrap = (fn, code = 200) => async (req, res, next) => {
  try { res.status(code).json(await fn(req)); } catch (err) {
    if (err && err.body && Number.isInteger(err.status)) return res.status(err.status).json(err.body);
    return next(err);
  }
  return undefined;
};
async function txn(c, fn) {
  await c.query('BEGIN');
  try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
}

/** ผู้ขนส่งที่ยืนยันแล้ว: fn(c, orgId) */
const carrierDb = (req, fn) => withSessionContext('organization', req.subject.subjectId, async (c) => {
  if (!(await c.query('SELECT procurement.is_transport_provider($1) AS ok', [req.subject.subjectId])).rows[0].ok) fail(403, 'not_transport_member');
  return fn(c, req.subject.subjectId);
});
/** เจ้าของคิว/ผู้ดูแลเส้นทาง: fn(c, orgId) · ทีมงาน: fn(c, null) = เห็นทุกรายการ */
const ownerDb = (isAdmin) => (req, fn) => withSessionContext(isAdmin ? 'platform' : 'organization', req.subject.subjectId, async (c) => {
  if (isAdmin) return fn(c, null);
  const me = req.subject.subjectId;
  const o = (await c.query('SELECT org_name, kyb_status FROM identity.organization WHERE org_id = $1', [me])).rows[0];
  if (!o || o.kyb_status !== 'Verified') fail(403, 'kyb_not_verified', { org_name: o && o.org_name, kyb_status: o && o.kyb_status });
  const ok = (await c.query(`SELECT 1 FROM identity.organization_role WHERE org_id = $1 AND role_type = ANY($2::text[]) AND status = 'Verified'`, [me, OWNER_ROLES])).rowCount;
  if (!ok) fail(403, 'role_not_verified', { org_name: o.org_name, role_type: 'Logistics' });
  return fn(c, me);
});
async function ownerOrg(c, id) {
  needUuid(id, 'owner_not_found');
  const ok = (await c.query(
    `SELECT 1 FROM identity.organization o WHERE o.org_id = $1 AND o.kyb_status = 'Verified'
        AND EXISTS (SELECT 1 FROM identity.organization_role x WHERE x.org_id = o.org_id AND x.role_type = ANY($2::text[]) AND x.status = 'Verified')`, [id, OWNER_ROLES],
  )).rowCount;
  if (!ok) fail(409, 'owner_not_eligible');
  return id;
}
const findOwners = async (c, q) => (await c.query(
  `SELECT o.org_id, o.org_name, o.org_type FROM identity.organization o WHERE o.kyb_status = 'Verified'
      AND EXISTS (SELECT 1 FROM identity.organization_role x WHERE x.org_id = o.org_id AND x.role_type = ANY($1::text[]) AND x.status = 'Verified')
      AND ($2 = '' OR o.org_name ILIKE '%' || replace(replace($2, '%', ''), '_', '\\_') || '%') ORDER BY o.org_name LIMIT 50`, [OWNER_ROLES, str(q).slice(0, 80)],
)).rows;
/** ชื่อผู้ทำรายการในประวัติ (คอลัมน์ actor) */
const ACTOR_NAME = `CASE WHEN l.actor = 'driver_link' OR l.actor LIKE 'driver:%' THEN 'คนขับ' WHEN l.actor LIKE 'api:%' THEN (SELECT o.org_name || ' (ระบบเชื่อมต่อ)' FROM logistics.api_key k JOIN identity.organization o ON o.org_id = k.act_org_id WHERE k.key_id::text = substr(l.actor, 5)) WHEN l.actor LIKE 'org:%' THEN (SELECT org_name FROM identity.organization WHERE org_id::text = substr(l.actor, 5))
  WHEN l.actor LIKE 'staff:%' THEN (SELECT s.full_name || ' (' || o.org_name || ')' FROM identity.organization_member s JOIN identity.organization o ON o.org_id = s.org_id WHERE s.member_id::text = substr(l.actor, 7))
  WHEN l.actor = 'system' THEN 'ระบบ' ELSE 'ทีมงาน AgroLink' END`;
/** ฟิลด์ที่เปลี่ยนจริง (เวลา HH:MM · ตัวเลขจากฐานข้อมูลเป็นข้อความ) */
const changedFields = (row, v) => {
  const old = (x, now) => (x instanceof Date ? x.toISOString() : typeof x === 'string' && /^\d{2}:\d{2}:\d{2}$/.test(x) ? x.slice(0, 5) : typeof now === 'number' && typeof x === 'string' ? Number(x) : x);
  return Object.keys(v).filter((k) => JSON.stringify(old(row[k], v[k])) !== JSON.stringify(v[k]));
};

module.exports = {
  UUID_RE, TIME_RE, CARGO, CLASSES, PROVINCES, DAYS, OWNER_ROLES, fail, str, n, needUuid, isDate, list, phone, period, wrap, txn, carrierDb, ownerDb, ownerOrg, findOwners, ACTOR_NAME, changedFields,
};
