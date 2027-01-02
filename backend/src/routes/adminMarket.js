const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requirePlatform } = require('../middleware/auth');
const { wrap, txn } = require('../lib/logisticsCommon');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const M = require('../lib/marketCore');
const SS = require('../lib/smartStall');
const ST = require('../lib/store');

/**
 * ทีมงาน: หมวดสินค้า แบบฟอร์ม และสวิตช์ของตลาดหลายหมวด ช่วง 1 (grant_market_core_mk1.sql) · mount ที่ /admin/market · หน้าที่ market
 *   GET  /                       หมวดทั้งหมด แบบฟอร์มทุกรุ่น สวิตช์ และจำนวนร้าน/สาขา/สินค้า
 *   POST /categories · PUT /categories/:code                    ข้อมูลหมวด (รหัสเปลี่ยนไม่ได้)
 *   PUT  /categories/:code/draft { fields, units, track_lots, track_expiry, note } · DELETE …/draft · POST …/publish
 *   PUT  /switches { category_code, province_code? | branch_id?, enabled: true | false | null, note }   null = ลบการตั้งค่าชั้นนั้น
 *   GET  /stalls · PUT /stalls { open, new_hours } · POST /stalls/:branch { status: open | returned | blocked, reason }   หน้าร้านจาก QR (lib/smartStall.js)
 *   GET  /branches?q=&province=  ค้นสาขาเพื่อเปิดปิดรายสาขา · GET /log
 */
const router = express.Router();
router.use(requireAuth, requirePlatform);
const { fail, bad, str, text } = M;
const by = (req) => (req.admin ? req.admin.displayName || req.admin.email : 'platform');
const db = (req, fn, tx) => withSessionContext('platform', req.subject.subjectId, (c) => (tx ? txn(c, () => fn(c)) : fn(c)));
const save = (fn, code = 200) => wrap((req) => db(req, async (c) => { const r = await fn(c, req, req.body || {}); await logAccess(c, 'write', 'market', null); return r; }, true), code);
const BOOKED = ['stay', 'rental']; // หมวดที่จองเป็นคืนหรือเป็นวัน ไม่ใช้แบบฟอร์มสินค้า — ตรวจเอกสารรายแห่งแทน (routes/adminStay.js)
const DOCS = Object.keys(M.DOC_TH); const CARGO = ['chicken', 'pork', 'seafood', 'vegetable_fruit', 'frozen', 'rice_produce', 'fertilizer_input', 'drinking_water', 'ice', 'building', 'other'];

const catOf = async (c, code, lock = '') => (await c.query(`SELECT * FROM market.category WHERE category_code = $1 ${lock}`, [str(code)])).rows[0] || fail(404, 'category_not_found');
async function overview(c) {
  const cats = (await c.query(
    `SELECT k.*, (SELECT json_agg(json_build_object('schema_id', s.schema_id, 'revision', s.revision, 'status', s.status, 'fields', s.fields, 'units', s.units, 'track_lots', s.track_lots, 'track_expiry', s.track_expiry, 'note', s.note, 'published_at', s.published_at,
              'products', (SELECT count(*) FROM market.product p WHERE p.schema_id = s.schema_id AND p.status <> 'archived')) ORDER BY s.revision DESC) FROM market.category_schema s WHERE s.category_code = k.category_code) AS forms,
            (SELECT count(*)::int FROM market.product p WHERE p.category_code = k.category_code AND p.status = 'active') AS active_products,
            (SELECT count(DISTINCT p.org_id)::int FROM market.product p WHERE p.category_code = k.category_code AND p.status = 'active') AS sellers,
            CASE WHEN k.group_code = 'rental' THEN (SELECT count(DISTINCT p.branch_id)::int FROM market.stay_place p JOIN market.car z ON z.branch_id = p.branch_id JOIN market.car_type t USING (car_type_id) WHERE t.category_code = k.category_code AND p.status = 'approved') ELSE (SELECT count(*)::int FROM market.stay_place p WHERE p.category_code = k.category_code AND p.status = 'approved') END AS places,
            (SELECT count(*)::int FROM market.branch b WHERE b.status = 'active' AND b.kind = CASE WHEN k.group_code IN ('stay', 'rental') THEN k.group_code ELSE 'shop' END AND market.is_open(k.category_code, b.branch_id)) AS open_branches
       FROM market.category k ORDER BY k.sort_order, k.name_th`)).rows;
  const sw = (await c.query(`SELECT s.switch_id, s.category_code, s.province_code, s.branch_id, b.name AS branch_name, b.province_code AS branch_province, o.org_name, s.enabled, s.note, s.updated_by, s.updated_at FROM market.switch s
     LEFT JOIN market.branch b USING (branch_id) LEFT JOIN identity.organization o ON o.org_id = b.org_id ORDER BY (s.branch_id IS NOT NULL), s.province_code NULLS FIRST, b.name`)).rows;
  const n = (await c.query(`SELECT (SELECT count(*)::int FROM market.branch WHERE status = 'active' AND kind = 'shop') AS branches, (SELECT count(DISTINCT org_id)::int FROM market.branch WHERE status <> 'closed' AND kind = 'shop') AS sellers, (SELECT count(*)::int FROM market.product WHERE status = 'active') AS products`)).rows[0];
  return { groups: M.GROUPS, docs: M.DOC_TH, cargo: CARGO, totals: n, switches: sw.map((s) => ({ ...s, province: TH_PROVINCE_NAME[s.province_code || s.branch_province] || null })), categories: cats.map((k) => ({ ...k, forms: k.forms || [] })) };
}
router.get('/', wrap((req) => db(req, overview)));

function readCat(b) {
  const group = str(b.group_code); if (!M.GROUPS.some(([g]) => g === group)) bad('group_code');
  const docs = Array.isArray(b.required_docs) ? [...new Set(b.required_docs.map(str))] : []; if (docs.some((d) => !DOCS.includes(d))) bad('required_docs');
  const cargo = str(b.cargo_type) || 'other'; if (!CARGO.includes(cargo)) bad('cargo_type');
  return [group, text(b.name_th, 'name_th', 2, 80), text(b.description, 'description', 0, 500), docs, cargo, M.num(b.sort_order ?? 100, 'sort_order', { dp: 0, max: 9999 }), M.num(b.max_hours, 'max_hours', { min: 1, max: 72, dp: 0, required: false }), b.serials === undefined ? group === 'appliance' : b.serials === true];
}
router.post('/categories', save(async (c, req, b) => {
  const code = str(b.category_code).toLowerCase(); if (!/^[a-z][a-z0-9_]{1,39}$/.test(code)) bad('category_code');
  await c.query('INSERT INTO market.category (category_code, group_code, name_th, description, required_docs, cargo_type, sort_order, max_hours, serials, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [code, ...readCat(b), by(req)]).catch((e) => { if (e.code === '23505') fail(409, 'category_code_used'); throw e; });
  await M.log(c, { subject: 'category', id: code, action: 'created', actor: by(req) }); return overview(c);
}, 201));
router.put('/categories/:code', save(async (c, req, b) => {
  const k = await catOf(c, req.params.code, 'FOR UPDATE'); const v = readCat({ serials: k.serials, ...b }); if (v[0] !== k.group_code && (BOOKED.includes(v[0]) || BOOKED.includes(k.group_code)) && (await c.query(`SELECT 1 FROM market.stay_place WHERE category_code = $1 UNION ALL SELECT 1 FROM market.car_type WHERE category_code = $1 UNION ALL SELECT 1 FROM market.product WHERE category_code = $1 LIMIT 1`, [k.category_code])).rowCount) fail(409, 'category_in_use'); if (v[7] !== k.serials && (await c.query(`SELECT 1 FROM market.product WHERE category_code = $1 AND status <> 'archived' LIMIT 1`, [k.category_code])).rowCount) fail(409, 'category_in_use');
  await c.query('UPDATE market.category SET group_code = $2, name_th = $3, description = $4, required_docs = $5, cargo_type = $6, sort_order = $7, max_hours = $8, serials = $9, updated_at = now() WHERE category_code = $1', [k.category_code, ...v]);
  await M.log(c, { subject: 'category', id: k.category_code, action: 'updated', detail: { required_docs: v[3] }, actor: by(req) }); return overview(c);
}));
const draftOf = async (c, code) => (await c.query(`SELECT * FROM market.category_schema WHERE category_code = $1 AND status = 'draft'`, [code])).rows[0] || null;
router.put('/categories/:code/draft', save(async (c, req, b) => {
  const k = await catOf(c, req.params.code, 'FOR UPDATE'); const v = [JSON.stringify(M.readFields(b.fields)), M.readUnits(b.units), b.track_lots === true || b.track_expiry === true, b.track_expiry === true, text(b.note, 'note', 0, 300)];
  const d = await draftOf(c, k.category_code);
  if (d) await c.query('UPDATE market.category_schema SET fields = $2, units = $3, track_lots = $4, track_expiry = $5, note = $6 WHERE schema_id = $1', [d.schema_id, ...v]);
  else await c.query(`INSERT INTO market.category_schema (category_code, revision, fields, units, track_lots, track_expiry, note, created_by) VALUES ($1, (SELECT COALESCE(max(revision), 0) + 1 FROM market.category_schema WHERE category_code = $1), $2, $3, $4, $5, $6, $7)`, [k.category_code, ...v, by(req)]);
  await M.log(c, { subject: 'category', id: k.category_code, action: 'draft_saved', actor: by(req) }); return overview(c);
}));
router.delete('/categories/:code/draft', save(async (c, req) => {
  const k = await catOf(c, req.params.code, 'FOR UPDATE'); const d = await draftOf(c, k.category_code); if (!d) fail(404, 'draft_not_found');
  await c.query('DELETE FROM market.category_schema WHERE schema_id = $1', [d.schema_id]); await M.log(c, { subject: 'category', id: k.category_code, action: 'draft_deleted', actor: by(req) }); return overview(c);
}));
router.post('/categories/:code/publish', save(async (c, req) => {
  const k = await catOf(c, req.params.code, 'FOR UPDATE'); const d = await draftOf(c, k.category_code); if (!d) fail(404, 'draft_not_found');
  await c.query(`UPDATE market.category_schema SET status = 'retired', retired_at = now() WHERE category_code = $1 AND status = 'published'`, [k.category_code]);
  await c.query(`UPDATE market.category_schema SET status = 'published', published_at = now() WHERE schema_id = $1`, [d.schema_id]);
  await M.log(c, { subject: 'category', id: k.category_code, action: 'published', detail: { revision: d.revision }, actor: by(req) }); return overview(c);
}));
/** ร้านสมาชิกและห้องเย็น (lib/store.js) · ส่วนกลางเห็นจำนวนสมาชิก ไม่เห็นรายชื่อ */
router.get('/stores', wrap((req) => db(req, (c) => ST.board(c))));
router.put('/stores', save(async (c, req, b) => { await ST.saveSetting(c, b); return ST.board(c); }));
router.post('/stores/:id', save(async (c, req, b) => { await ST.decide(c, req.params.id, b, by(req)); return ST.board(c); }));
router.get('/stalls', wrap((req) => db(req, (c) => SS.board(c))));
router.put('/stalls', save(async (c, req, b) => { await SS.saveSetting(c, b); return SS.board(c); }));
router.put('/stalls/orders', save(async (c, req, b) => { await require('../lib/stallOrder').saveSetting(c, b); return SS.board(c); })); // eslint-disable-line global-require
router.put('/stalls/bundle', save(async (c, req, b) => { await require('../lib/stallBundle').saveSetting(c, b); return SS.board(c); })); // eslint-disable-line global-require
/** AgroLink Live (lib/stallLive.js): เปิดปิดทั้งระบบ และหยุดรอบที่มีปัญหา */
router.put('/stalls/live', save(async (c, req, b) => { await require('../lib/stallLive').saveSetting(c, b); return SS.board(c); })); // eslint-disable-line global-require
router.post('/stalls/lives/:id', save(async (c, req, b) => { await require('../lib/stallLive').stop(c, req.params.id, b, by(req)); return SS.board(c); })); // eslint-disable-line global-require
router.put('/stalls/promo', save(async (c, req, b) => { await require('../lib/stallPromo').saveSetting(c, b); return SS.board(c); })); // eslint-disable-line global-require
router.post('/stalls/bundlers/:id', save(async (c, req, b) => { await require('../lib/stallBundle').decide(c, req.params.id, b, by(req)); return SS.board(c); })); // eslint-disable-line global-require
router.post('/stalls/:id', save(async (c, req, b) => { await SS.decide(c, req.params.id, b, by(req)); return SS.board(c); }));
router.put('/switches', save(async (c, req, b) => {
  const k = await catOf(c, b.category_code, 'FOR UPDATE'); const province = str(b.province_code) || null; const branch = str(b.branch_id) || null; if (province && !TH_PROVINCE_NAME[province]) bad('province_code'); if (province && branch) bad('branch_id');
  if (branch && !(M.isUuid(branch) && (await c.query('SELECT 1 FROM market.branch WHERE branch_id = $1', [branch])).rowCount)) fail(404, 'branch_not_found');
  if (![true, false, null].includes(b.enabled)) bad('enabled'); const note = text(b.note, 'note', 0, 300);
  if (b.enabled === true && !BOOKED.includes(k.group_code) && !(await c.query(`SELECT 1 FROM market.category_schema WHERE category_code = $1 AND status = 'published'`, [k.category_code])).rowCount) fail(409, 'no_published_form');
  if (b.enabled === null) await c.query('DELETE FROM market.switch WHERE category_code = $1 AND province_code IS NOT DISTINCT FROM $2 AND branch_id IS NOT DISTINCT FROM $3', [k.category_code, province, branch]);
  else await c.query(`INSERT INTO market.switch (category_code, province_code, branch_id, enabled, note, updated_by) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (category_code, COALESCE(province_code, ''), COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)) DO UPDATE SET enabled = EXCLUDED.enabled, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()`, [k.category_code, province, branch, b.enabled, note, by(req)]);
  await M.log(c, { branch, subject: 'switch', id: k.category_code, action: b.enabled === null ? 'cleared' : b.enabled ? 'opened' : 'closed', detail: { province: province && TH_PROVINCE_NAME[province], note }, actor: by(req) }); return overview(c);
}));
router.get('/branches', wrap((req) => db(req, async (c) => ({ branches: (await c.query(`SELECT b.branch_id, b.name, b.province_code, b.status, o.org_name, (SELECT count(*)::int FROM market.product_branch pb JOIN market.product p USING (product_id) WHERE pb.branch_id = b.branch_id AND pb.selling AND p.status = 'active') AS products
   FROM market.branch b JOIN identity.organization o USING (org_id) WHERE b.status <> 'closed' AND ($1 = '' OR b.name ILIKE '%' || $1 || '%' OR o.org_name ILIKE '%' || $1 || '%') AND ($2 = '' OR b.province_code = $2) ORDER BY o.org_name, b.branch_code LIMIT 50`,
[str(req.query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'), str(req.query.province)])).rows.map((b) => ({ ...b, province: TH_PROVINCE_NAME[b.province_code] })) }))));
router.get('/log', wrap((req) => db(req, async (c) => ({ log: (await c.query(`SELECT l.log_id, l.subject, l.subject_id, k.name_th AS category_name, l.action, l.detail, l.actor, l.created_at, b.name AS branch_name FROM market.log l LEFT JOIN market.category k ON k.category_code = l.subject_id LEFT JOIN market.branch b ON b.branch_id = l.branch_id
   WHERE l.org_id IS NULL ORDER BY l.log_id DESC LIMIT 100`)).rows }))));

module.exports = router;
