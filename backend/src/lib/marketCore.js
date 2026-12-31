/**
 * แกนของตลาดกลางหลายหมวดสินค้า ช่วง 1 (grant_market_core_mk1.sql)
 *   readFields / checkSpec   แบบฟอร์มของหมวด (ทีมงานกำหนดเอง) และการตรวจข้อมูลสินค้าตามแบบฟอร์มรุ่นนั้น
 *   blockers()               เหตุผลที่ยังขายไม่ได้ของสินค้าที่สาขาหนึ่ง — ใช้ชุดเดียวกันทั้งหน้าผู้ขายและตอนสั่งซื้อ
 *   priceFor()               ราคาต่อหน่วย: ราคาตามสัญญา → ราคากลุ่มผู้ซื้อ → ราคาทั่วไป แล้วเลือกขั้นตามจำนวน (ใช้ราคาชุดเดียว ไม่ลดซ้อน)
 *   activatePrice()          เริ่มใช้ราคาชุดใหม่ — ตัดชุดเดิมที่เวลาทับกันให้จบพอดี และต่อชุดเดิมให้หลังราคาพิเศษหมด
 *   receive() / move()       สต๊อก: ล็อกแถวล็อต ปรับยอด และลงบัญชีเคลื่อนไหวทุกครั้ง · request_id ซ้ำ = ไม่ทำซ้ำ
 */
const { httpErr } = require('./fleetBooking');
const { VALID_SQL } = require('./supplierCompliance');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (status, error, extra) => { throw httpErr(status, error, extra); };
const bad = (field, extra) => fail(400, 'invalid_input', { field, ...extra });
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const isUuid = (v) => UUID_RE.test(str(v));
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
/** จำนวน (ทศนิยม 3) / เงิน (ทศนิยม 2) · คืน null เมื่อว่าง */
/** ล็อต l ยังไม่เลยเวลาหยุดขาย (grant_market_smart_stall_ss2.sql) · ยังไม่มีช่องนี้ = ขายได้ตามเดิม */
const ON_SALE = (l) => `COALESCE((to_jsonb(${l})->>'sell_until')::timestamptz > now(), true)`;
function num(v, field, { min = 0, max = 1e12, dp = 3, required = true, above = false } = {}) {
  const s = str(v).replace(/,/g, ''); if (!s) { if (required) bad(field); return null; }
  const n = Number(s); if (!/^-?\d+(\.\d+)?$/.test(s) || (above ? n <= min : n < min) || n > max || (s.split('.')[1] || '').replace(/0+$/, '').length > dp) bad(field);
  return n;
}
const text = (v, field, min, max) => { const t = str(v).replace(/[ \t]+/g, ' '); if (!t && !min) return null; if (t.length < min || t.length > max) bad(field); return t; };

const GROUPS = [['water', 'น้ำดื่ม'], ['ice', 'น้ำแข็ง'], ['fresh', 'อาหารสดและแปรรูป'], ['build', 'วัสดุก่อสร้าง'], ['appliance', 'เครื่องใช้ไฟฟ้า'], ['stay', 'ที่พัก'], ['rental', 'รถเช่า'], ['fuel', 'เชื้อเพลิง'], ['general', 'สินค้าทั่วไป']];
const DOC_TH = { sales_license: 'ใบอนุญาตขาย', production_license: 'ใบอนุญาตผลิต', import_license: 'ใบอนุญาตนำเข้า' };
const BUYER_GROUPS = [['farmer', 'เกษตรกร'], ['cooperative', 'สหกรณ์'], ['community_enterprise', 'วิสาหกิจชุมชน']];
const TYPES = ['text', 'number', 'select', 'yesno', 'date'];

/** แบบฟอร์มจากหน้าผู้ดูแล → รายการช่องที่สะอาด */
function readFields(v) {
  if (!Array.isArray(v) || v.length > 40) bad('fields');
  const keys = new Set();
  return v.map((f, i) => {
    const at = (x) => `fields.${i + 1}.${x}`; const o = f && typeof f === 'object' ? f : {};
    const key = str(o.key).toLowerCase(); if (!/^[a-z][a-z0-9_]{1,39}$/.test(key) || keys.has(key)) bad(at('key')); keys.add(key);
    const type = str(o.type); if (!TYPES.includes(type)) bad(at('type'));
    const r = { key, label: text(o.label, at('label'), 1, 80), type, required: o.required === true };
    const help = text(o.help, at('help'), 0, 200); if (help) r.help = help;
    if (type === 'select') { const op = Array.isArray(o.options) ? [...new Set(o.options.map(str).filter(Boolean))] : []; if (op.length < 2 || op.length > 40 || op.some((x) => x.length > 80)) bad(at('options')); r.options = op; }
    if (type === 'number') {
      const unit = text(o.unit, at('unit'), 0, 20); if (unit) r.unit = unit;
      for (const k of ['min', 'max']) { const n = num(o[k], at(k), { min: -1e9, max: 1e9, required: false }); if (n !== null) r[k] = n; }
      if (r.min !== undefined && r.max !== undefined && r.max < r.min) bad(at('max'));
    }
    if (type === 'text') { const n = num(o.max, at('max'), { min: 1, max: 500, dp: 0, required: false }); if (n) r.max = n; }
    return r;
  });
}
function readUnits(v) { const u = Array.isArray(v) ? [...new Set(v.map(str).filter(Boolean))] : []; if (!u.length || u.length > 20 || u.some((x) => x.length > 30)) bad('units'); return u; }

/** ตรวจข้อมูลเฉพาะหมวด → { spec, errors: [{ key, label, code }] } · ช่องที่ไม่มีในแบบฟอร์มตัดทิ้ง */
function checkSpec(fields, input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {}; const spec = {}; const errors = [];
  for (const f of fields) {
    const raw = src[f.key]; const s = str(raw); const err = (code) => errors.push({ key: f.key, label: f.label, code });
    if (!s) { if (f.required) err('required'); continue; } // eslint-disable-line no-continue
    if (f.type === 'number') {
      const n = Number(s.replace(/,/g, '')); if (!Number.isFinite(n) || (f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) err('number'); else spec[f.key] = n;
    } else if (f.type === 'select') { if (!f.options.includes(s)) err('option'); else spec[f.key] = s; } else if (f.type === 'yesno') {
      const y = /^(true|ใช่|มี|y|yes|1)$/i.test(s); if (!y && !/^(false|ไม่ใช่|ไม่มี|ไม่|n|no|0)$/i.test(s)) err('yesno'); else spec[f.key] = y;
    } else if (f.type === 'date') { if (!isDate(s)) err('date'); else spec[f.key] = s; } else if (s.length > (f.max || 300)) err('too_long'); else spec[f.key] = s;
  }
  return { spec, errors };
}

/** ใบอนุญาตที่หมวดต้องการแต่ร้านยังไม่มีฉบับที่ใช้ได้ */
async function missingDocs(c, orgId, required) {
  if (!required || !required.length) return [];
  const ok = new Set((await c.query(`SELECT DISTINCT d.kind FROM procurement.supplier_compliance_doc d WHERE d.org_id = $1 AND d.kind = ANY($2::text[]) AND ${VALID_SQL}`, [orgId, required])).rows.map((r) => r.kind));
  return required.filter((k) => !ok.has(k));
}
/** SQL เหตุผลที่ยังขายไม่ได้ (alias p = product, b = branch, pb = product_branch, k = category) */
const BLOCK_SQL = `array_remove(ARRAY[
  CASE WHEN p.status <> 'active' THEN 'product_' || p.status END,
  CASE WHEN b.status <> 'active' THEN 'branch_' || b.status END,
  CASE WHEN NOT pb.selling THEN 'not_sold_here' END,
  CASE WHEN EXISTS (SELECT 1 FROM unnest(k.required_docs) x(kind) WHERE NOT EXISTS (SELECT 1 FROM procurement.supplier_compliance_doc d WHERE d.org_id = p.org_id AND d.kind = x.kind AND ${VALID_SQL})) THEN 'docs_missing' END,
  CASE WHEN NOT EXISTS (SELECT 1 FROM market.price_set s WHERE s.product_id = p.product_id AND s.status = 'active' AND s.valid @> now() AND (s.branch_id IS NULL OR s.branch_id = b.branch_id)) THEN 'no_price' END,
  CASE WHEN market.available(p.product_id, b.branch_id) <= 0 THEN 'out_of_stock' END,
  CASE WHEN NOT EXISTS (SELECT 1 FROM identity.organization v JOIN identity.organization_role vr ON vr.org_id = v.org_id AND vr.role_type = 'InputSupplier' AND vr.status = 'Verified' WHERE v.org_id = p.org_id AND v.kyb_status = 'Verified') THEN 'seller_not_verified' END,
  CASE WHEN k.group_code = 'fuel' AND (p.fuel_type IS NULL OR NOT EXISTS (SELECT 1 FROM market.fuel_type ft WHERE ft.type_code = p.fuel_type AND ft.active)) THEN 'fuel_type_closed' END,
  CASE WHEN p.fuel_type IS NOT NULL AND NOT market.fuel_permitted(p.fuel_type, b.branch_id) THEN 'no_permit' END,
  CASE WHEN p.fuel_type IS NOT NULL AND p.tank_type_id IS NULL AND p.spec->>'deal' LIKE 'แลกถัง%' THEN 'no_cylinder' END,
  CASE WHEN NOT market.is_open(p.category_code, b.branch_id) THEN 'category_closed' END], NULL)`;
async function blockers(c, productId, branchId) {
  const r = (await c.query(`SELECT ${BLOCK_SQL} AS why FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code
     WHERE pb.product_id = $1 AND pb.branch_id = $2`, [productId, branchId])).rows[0];
  return r ? r.why : ['not_sold_here'];
}

/** กลุ่มราคาของผู้ซื้อ · buyer = { type: 'farmer' } | { type: 'organization', id } | null (ผู้ซื้อทั่วไป) */
async function buyerGroups(c, buyer) {
  if (!buyer) return []; const own = await require('./store').groupsOf(c, buyer); if (buyer.type === 'farmer') return ['farmer', ...own]; // กลุ่มราคาของร้านสมาชิก (lib/store.js) // eslint-disable-line global-require
  const roles = (await c.query(`SELECT role_type FROM identity.organization_role WHERE org_id = $1 AND status = 'Verified'`, [buyer.id])).rows.map((r) => r.role_type);
  return [...[['Cooperative', 'cooperative'], ['AgriCommunityEnterprise', 'community_enterprise']].filter(([r]) => roles.includes(r)).map(([, g]) => g), ...own];
}
/** กลุ่มราคาที่ร้านนี้ใช้ได้: กลุ่มสมาชิกของร้านก่อน แล้วกลุ่มกลาง → [[รหัส, ชื่อ]] */
async function groupList(c, org) { return [...(await require('./store').ready(c) ? (await c.query('SELECT group_id, name FROM market.store_group WHERE org_id = $1 AND active ORDER BY created_at', [org])).rows.map((g) => [`m:${g.group_id}`, g.name]) : []), ...BUYER_GROUPS]; } // eslint-disable-line global-require
async function priceFor(c, { productId, branchId, qty, buyer = null, groups = null, at = null }) {
  const g = groups || await buyerGroups(c, buyer); const org = buyer && buyer.type === 'organization' ? buyer.id : null;
  // ชุดราคาที่ใช้ได้ เรียงสิทธิ์: สัญญา > กลุ่ม > ทั่วไป · ในสิทธิ์เดียวกันราคาเฉพาะสาขามาก่อน · ข้ามชุดที่จำนวนยังไม่ถึงขั้นแรก
  const r = (await c.query(
    `SELECT s.price_set_id, s.audience, s.group_code, s.contract_ref, s.branch_id, upper(s.valid) AS until, t.min_qty, t.unit_price,
            (SELECT min(n.min_qty) FROM market.price_tier n WHERE n.price_set_id = s.price_set_id AND n.min_qty > $3) AS next_min
       FROM market.price_set s JOIN LATERAL (SELECT min_qty, unit_price FROM market.price_tier x WHERE x.price_set_id = s.price_set_id AND x.min_qty <= $3 ORDER BY min_qty DESC LIMIT 1) t ON true
      WHERE s.product_id = $1 AND (s.branch_id IS NULL OR s.branch_id = $2) AND s.status = 'active' AND s.valid @> COALESCE($6::timestamptz, now())
        AND (s.audience = 'general' OR (s.audience = 'group' AND s.group_code = ANY($4::text[])) OR (s.audience = 'contract' AND s.buyer_org_id = $5))
      ORDER BY array_position(ARRAY['contract', 'group', 'general'], s.audience), (s.branch_id IS NULL), t.unit_price LIMIT 1`, [productId, branchId, qty, g, org, at],
  )).rows[0];
  if (!r) return null;
  const unit = Number(r.unit_price);
  return { price_set_id: r.price_set_id, source: r.audience, group_code: r.group_code, contract_ref: r.contract_ref, branch_price: Boolean(r.branch_id), until: r.until, tier_min_qty: Number(r.min_qty), next_tier_min_qty: r.next_min === null ? null : Number(r.next_min),
    unit_price: unit, amount: Math.round((unit * qty + Number.EPSILON) * 100) / 100 };
}

/** ขั้นราคา [{ min_qty, unit_price }] */
function readTiers(v) {
  if (!Array.isArray(v) || !v.length || v.length > 10) bad('tiers');
  const t = v.map((x, i) => ({ min_qty: num(x && x.min_qty, `tiers.${i + 1}.min_qty`, { above: true }), unit_price: num(x && x.unit_price, `tiers.${i + 1}.unit_price`, { above: true, dp: 2, max: 1e9 }) })).sort((a, b) => a.min_qty - b.min_qty);
  if (new Set(t.map((x) => x.min_qty)).size !== t.length) bad('tiers', { reason: 'same_qty' });
  return t;
}
async function insertPrice(c, s, tiers) {
  const id = (await c.query(
    `INSERT INTO market.price_set (product_id, branch_id, audience, group_code, buyer_org_id, contract_ref, valid, status, note, created_by, decided_by, decided_at)
     VALUES ($1, $2, $3, $4, $5, $6, tstzrange($7, $8), $9, $10, $11, $12, CASE WHEN $12::text IS NULL THEN NULL ELSE now() END) RETURNING price_set_id`,
    [s.product_id, s.branch_id, s.audience, s.group_code, s.buyer_org_id, s.contract_ref, s.from, s.until, s.status, s.note, s.created_by, s.decided_by || null],
  )).rows[0].price_set_id;
  for (const t of tiers) await c.query('INSERT INTO market.price_tier (price_set_id, min_qty, unit_price) VALUES ($1, $2, $3)', [id, t.min_qty, t.unit_price]); // eslint-disable-line no-await-in-loop
  return id;
}
/** เรียกในธุรกรรมหลังล็อกแถวสินค้า */
async function activatePrice(c, id, by) {
  // เวลาเริ่มที่ผ่านไปแล้ว (รออนุมัติอยู่) = เริ่มตอนอนุมัติ — ไม่เปลี่ยนราคาย้อนหลัง
  // ไม่กำหนดวันสิ้นสุดและมีราคาชุดใหม่กว่าตั้งเวลาไว้แล้ว = ใช้ถึงก่อนชุดนั้นเริ่ม (ราคาที่ตั้งล่วงหน้าไม่หาย)
  const p = (await c.query(
    `UPDATE market.price_set s SET valid = tstzrange(x.f, COALESCE(upper(s.valid), (SELECT min(lower(n.valid)) FROM market.price_set n WHERE n.product_id = s.product_id AND n.branch_key = s.branch_key AND n.audience_key = s.audience_key AND n.status = 'active' AND lower(n.valid) > x.f)))
       FROM (SELECT date_trunc('milliseconds', GREATEST(lower(valid), now())) AS f FROM market.price_set WHERE price_set_id = $1) x
      WHERE s.price_set_id = $1 AND (upper(s.valid) IS NULL OR upper(s.valid) > x.f) RETURNING s.*, lower(s.valid) AS f, upper(s.valid) AS u`, [id])).rows[0];
  if (!p) fail(409, 'price_expired');
  const old = (await c.query(`SELECT *, lower(valid) AS f, upper(valid) AS u FROM market.price_set WHERE product_id = $1 AND branch_key = $2 AND audience_key = $3 AND status = 'active' AND valid && tstzrange($4, $5) FOR UPDATE`, [p.product_id, p.branch_key, p.audience_key, p.f, p.u])).rows;
  for (const o of old) {
    /* eslint-disable no-await-in-loop */
    const tail = p.u && (!o.u || o.u > p.u) ? { from: p.u, until: o.u } : null; // ราคาพิเศษจบแล้วกลับไปใช้ชุดเดิม
    if (o.f < p.f) await c.query('UPDATE market.price_set SET valid = tstzrange(lower(valid), $2) WHERE price_set_id = $1', [o.price_set_id, p.f]);
    else await c.query(`UPDATE market.price_set SET status = 'replaced' WHERE price_set_id = $1`, [o.price_set_id]);
    if (tail) await insertPrice(c, { ...o, ...tail, status: 'active', decided_by: o.decided_by }, (await c.query('SELECT min_qty, unit_price FROM market.price_tier WHERE price_set_id = $1', [o.price_set_id])).rows);
    /* eslint-enable no-await-in-loop */
  }
  await c.query(`UPDATE market.price_set SET status = 'active', decided_by = $2, decided_at = now() WHERE price_set_id = $1`, [id, by]);
}

/** ปรับยอดล็อต · hand/res = ส่วนต่างของยอดในมือและยอดจอง · คืนแถวล็อตหลังปรับ (repeat = true เมื่อเป็นคำขอซ้ำ) */
async function move(c, lotId, { kind, hand = 0, res = 0, reason = null, ref = null, requestId = null, actor }) {
  const l = (await c.query('SELECT * FROM market.lot WHERE lot_id = $1 FOR UPDATE', [lotId])).rows[0]; if (!l) fail(404, 'lot_not_found');
  if (requestId && (await c.query('SELECT 1 FROM market.stock_move WHERE lot_id = $1 AND kind = $2 AND request_id = $3', [lotId, kind, requestId])).rowCount) return { ...l, repeat: true };
  const onHand = Math.round((Number(l.on_hand) + hand) * 1000) / 1000; const reserved = Math.round((Number(l.reserved) + res) * 1000) / 1000;
  if (onHand < 0 || reserved < 0 || reserved > onHand) fail(409, 'stock_not_enough', { on_hand: Number(l.on_hand), reserved: Number(l.reserved) });
  const row = (await c.query('UPDATE market.lot SET on_hand = $2, reserved = $3, updated_at = now() WHERE lot_id = $1 RETURNING *', [lotId, onHand, reserved])).rows[0];
  await c.query('INSERT INTO market.stock_move (lot_id, kind, qty, on_hand_after, reserved_after, reason, ref, request_id, actor) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [lotId, kind, hand, onHand, reserved, reason, ref, requestId, actor]);
  return row;
}
/** รับของเข้า: ล็อตเดิมเพิ่มยอด (วันผลิต/หมดอายุต้องตรงกับที่บันทึกไว้) ล็อตใหม่สร้างให้ */
async function receive(c, { productId, branchId, lotNo, origin, producedOn, expiresOn, qty, reason, requestId, actor, kind = 'receive' }) {
  // หมวดที่ต้องตรวจก่อนขาย (เกณฑ์ตรวจของหมวด before_sale): ล็อตใหม่กักไว้จนกว่าตรวจผ่าน
  const made = (await c.query(`INSERT INTO market.lot (product_id, branch_id, lot_no, origin, produced_on, expires_on) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (product_id, branch_id, lot_no) DO NOTHING RETURNING lot_id`, [productId, branchId, lotNo, origin, producedOn, expiresOn])).rows[0];
  const l = (await c.query(`SELECT lot_id, tail_id, to_char(produced_on, 'YYYY-MM-DD') AS produced_on, to_char(expires_on, 'YYYY-MM-DD') AS expires_on FROM market.lot WHERE product_id = $1 AND branch_id = $2 AND lot_no = $3 FOR UPDATE`, [productId, branchId, lotNo])).rows[0];
  if (l.tail_id) fail(409, 'tail_lot'); // ของในตู้ปรับยอดผ่านรอบขายหน้าตู้เท่านั้น
  if ((producedOn && l.produced_on !== producedOn) || (expiresOn && l.expires_on !== expiresOn)) fail(409, 'lot_dates_differ', { produced_on: l.produced_on, expires_on: l.expires_on });
  const row = await move(c, l.lot_id, { kind, hand: qty, reason, requestId, actor });
  if (made && (await c.query('SELECT 1 FROM market.qc_profile q JOIN market.product p USING (category_code) WHERE p.product_id = $1 AND q.active AND q.before_sale', [productId])).rowCount) { const why = 'รอตรวจคุณภาพก่อนขาย'; await c.query(`UPDATE market.lot SET status = 'hold', hold_by = 'qc', hold_reason = $2 WHERE lot_id = $1`, [l.lot_id, why]); return move(c, l.lot_id, { kind: 'hold', reason: why, actor }); }
  return row;
}

const log = (c, { org = null, branch = null, subject, id, action, detail = {}, actor }) => c.query('INSERT INTO market.log (org_id, branch_id, subject, subject_id, action, detail, actor) VALUES ($1, $2, $3, $4, $5, $6, $7)', [org, branch, subject, String(id), action, detail, actor]);

module.exports = { ON_SALE, groupList, UUID_RE, fail, bad, str, isUuid, isDate, num, text, GROUPS, DOC_TH, BUYER_GROUPS, readFields, readUnits, checkSpec, missingDocs, BLOCK_SQL, blockers, buyerGroups, priceFor, readTiers, insertPrice, activatePrice, move, receive, log };
