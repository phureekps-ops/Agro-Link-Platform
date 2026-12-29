/**
 * ส่วนประกอบและสารก่อภูมิแพ้ของสินค้า เทียบกับอาหารที่ผู้รับแพ้หรือไม่กิน (AgroLink Longevity ช่วง 1 · db/grant_longevity_food_lv2.sql)
 *   market.product_food  ร้านเป็นผู้แจ้ง · ไม่มีแถว = ยังไม่ได้แจ้ง → ผู้ซื้อเห็นว่า "ร้านยังไม่ได้แจ้ง" ระบบไม่เดาว่าไม่มี
 *   judge()  no มีของที่ผู้รับแพ้หรือไม่กิน สั่งให้คนนี้ไม่ได้ · ask อาจปนเปื้อนหรือร้านยังไม่แจ้ง ผู้ซื้อต้องยืนยันเอง · ok
 * ช่วยเตือนเท่านั้น ไม่ใช่คำแนะนำทางการแพทย์
 */
const M = require('./marketCore');

const { fail, bad, str, text } = M;
/** รหัส ชื่อ และกลุ่ม (allergy = สารก่อภูมิแพ้ · avoid = ของที่บางคนไม่กิน) */
const TAGS = [
  ['wheat', 'แป้งสาลีและกลูเตน', 'allergy'], ['shellfish', 'กุ้ง ปู กั้ง', 'allergy'], ['mollusc', 'หอย หมึก', 'allergy'], ['fish', 'ปลา', 'allergy'], ['egg', 'ไข่', 'allergy'], ['milk', 'นม', 'allergy'],
  ['peanut', 'ถั่วลิสง', 'allergy'], ['soy', 'ถั่วเหลือง', 'allergy'], ['treenut', 'ถั่วเปลือกแข็ง เช่น เม็ดมะม่วงหิมพานต์', 'allergy'], ['sesame', 'งา', 'allergy'], ['sulfite', 'ซัลไฟต์', 'allergy'],
  ['pork', 'หมู', 'avoid'], ['beef', 'เนื้อวัว', 'avoid'], ['alcohol', 'แอลกอฮอล์', 'avoid'], ['msg', 'ผงชูรส', 'avoid'],
];
const NAME = Object.fromEntries(TAGS.map(([k, t]) => [k, t]));
const names = (l) => l.map((k) => NAME[k] || k);
/** หมวดที่ชื่อบอกอยู่แล้วว่ามีอะไร ไม่ต้องรอร้านแจ้ง */
const KNOWN = { fresh_pork: ['pork'], fresh_fish: ['fish'], food_egg: ['egg'], food_dairy: ['milk'] };

let there = false;
async function ready(c) { if (!there) there = (await c.query(`SELECT to_regclass('market.product_food') IS NOT NULL AS ok`)).rows[0].ok; return there; }
function readTags(v, field) { const l = Array.isArray(v) ? [...new Set(v.map(str))].sort() : []; if (l.some((k) => !NAME[k])) bad(field); return l; }

/** Map(product_id → { mode, category, info }) */
async function of(c, ids) {
  if (!ids.length || !(await ready(c))) return new Map();
  return new Map((await c.query(`SELECT p.product_id, p.name, p.category_code, k.food_info AS mode, f.ingredients, f.contains, f.may_contain, f.storage, f.updated_at FROM market.product p JOIN market.category k USING (category_code) LEFT JOIN market.product_food f USING (product_id) WHERE p.product_id = ANY($1::uuid[])`, [ids])).rows.map((r) => [r.product_id, r]));
}
/** สิ่งที่ผู้ซื้อเห็น · null = ไม่ใช่อาหาร หรือยังไม่เปิดใช้ส่วนนี้ */
function view(r) {
  if (!r || r.mode === 'none') return null; const told = Boolean(r.ingredients); const has = [...new Set([...(KNOWN[r.category_code] || []), ...(r.contains || [])])];
  return { told, ingredients: r.ingredients || null, contains: names(has), may_contain: names((r.may_contain || []).filter((k) => !has.includes(k))), storage: r.storage || null, updated_at: r.updated_at || null };
}
function judge(r, tags) {
  if (!r || r.mode === 'none' || !tags.length) return { state: 'ok', hits: [], may: [], unknown: false };
  const has = [...(KNOWN[r.category_code] || []), ...(r.contains || [])]; const hits = tags.filter((k) => has.includes(k)); if (hits.length) return { state: 'no', hits: names(hits), may: [], unknown: false };
  const may = tags.filter((k) => (r.may_contain || []).includes(k)); const unknown = !r.ingredients; if (!may.length && !unknown) return { state: 'ok', hits: [], may: [], unknown: false };
  return { state: 'ask', hits: [], may: names(may), unknown, key: `${r.product_id}:${unknown ? 'unknown' : may.join('+')}` };
}
/** ผลของหลายสินค้าในครั้งเดียว เฉพาะที่ไม่ผ่าน */
async function check(c, ids, tags) {
  if (!tags.length) return []; const F = await of(c, ids); return [...F.values()].map((r) => ({ product_id: r.product_id, name: r.name, ...judge(r, tags) })).filter((x) => x.state !== 'ok');
}

// ---------------------------------------------------------------- ฝั่งร้าน
const seller = async (c, id) => { const r = (await of(c, [id])).get(id); return r ? { mode: r.mode, info: r.ingredients ? { ingredients: r.ingredients, contains: r.contains, may_contain: r.may_contain, storage: r.storage, updated_at: r.updated_at } : null, known: KNOWN[r.category_code] || [], tags: TAGS } : null; };
async function save(c, me, p, b, actor) {
  const now = await seller(c, p.product_id); if (!now) fail(503, 'not_ready'); if (now.mode === 'none') fail(409, 'not_food');
  const contains = readTags(b.contains, 'contains'); const may = readTags(b.may_contain, 'may_contain'); if (may.some((k) => contains.includes(k))) bad('may_contain'); const lost = now.known.filter((k) => !contains.includes(k)); if (lost.length) fail(400, 'food_known', { names: names(lost) });
  if (!contains.length && b.none !== true) fail(400, 'food_none_required');   // ไม่มีสักอย่าง ร้านต้องยืนยันเอง ไม่ใช่ลืมเลือก
  const v = [p.product_id, text(b.ingredients, 'ingredients', 2, 1000), contains, may, text(b.storage, 'storage', 0, 300), actor];
  await c.query(`INSERT INTO market.product_food (product_id, ingredients, contains, may_contain, storage, updated_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (product_id) DO UPDATE SET ingredients = EXCLUDED.ingredients, contains = EXCLUDED.contains, may_contain = EXCLUDED.may_contain, storage = EXCLUDED.storage, updated_by = EXCLUDED.updated_by, updated_at = now()`, v);
  await M.log(c, { org: me, subject: 'product', id: p.product_id, action: 'food_info', detail: { sku: p.sku, name: p.name, contains, may_contain: may }, actor });
}
/** ก่อนเปิดขาย: หมวดที่กำหนดไว้ต้องแจ้งส่วนประกอบก่อน */
async function beforeSell(c, id) { const f = await seller(c, id); if (f && f.mode === 'required' && !f.info) fail(422, 'food_info_missing'); }

module.exports = { TAGS, names, ready, readTags, of, view, judge, check, seller, save, beforeSell };
