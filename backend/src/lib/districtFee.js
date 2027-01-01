/**
 * ค่าธรรมเนียมเฉพาะตลาดสดอำเภอ (District Fresh Market SDS v1.0 · db/grant_market_healthy_hp2.sql) ส่วนกลางปรับเองได้ทุกเมื่อ
 *   sale     ค่าธรรมเนียมขาย คิดจากค่าสินค้าที่รับจริง ไม่รวมค่าส่ง · ร้านเป็นผู้จ่าย · ใช้กับอาหารสดของร้านที่ CEO อนุมัติในตลาดที่เปิดขาย
 *   freight  ค่าบริหารขนส่ง คิดจากค่าขนส่ง · เจ้าของรถเป็นผู้จ่าย · ใช้กับงานที่รับของจากร้านเหล่านั้นและส่งในจังหวัดเดียวกัน
 *   ลำดับ    อัตราของอำเภอ → อัตราทุกอำเภอ → ไม่ได้ตั้ง = อัตราตามหมวด (market.fee_now) และอัตราตามบริการขนส่งเดิม
 *   แก้แล้วมีผลกับใบเสนอราคาและงานที่รับหลังจากนั้นเท่านั้น ใบเดิมใช้อัตราเดิม · ไม่มีตัวเลขตั้งต้นในโปรแกรม
 */
const M = require('./marketCore');
const Areas = require('./pickupAreas');

const { bad, str, text, num } = M; const family = () => require('./family'); // eslint-disable-line global-require
const KINDS = { sale: 'ค่าธรรมเนียมขาย', freight: 'ค่าบริหารขนส่ง' }; const NEAR_M = 100; const CARGO = ['other', 'rice_produce', 'vegetable_fruit', 'chicken', 'pork', 'seafood', 'frozen'];
const { placeOf } = require('./productProof');
let on = false;
async function ready(c) { if (!on && c) on = (await c.query(`SELECT to_regclass('market.district_fee') IS NOT NULL AS ok`)).rows[0]?.ok === true && await family().netReady(c); return on && Boolean(c); }
const rows = async (c, kind) => (await c.query('SELECT DISTINCT ON (district) fee_id, version::int AS version, district, fee_percent::float8 AS fee_percent FROM market.district_fee WHERE kind = $1 ORDER BY district, version DESC', [kind])).rows.filter((r) => r.fee_percent !== null);
const pick = (list, d) => list.find((r) => r.district === d) || list.find((r) => r.district === null) || null;
/** อัตราที่ใช้กับอำเภอนี้ตอนนี้ · null = ไม่ได้ตั้ง */
async function now(c, kind, district) { return (await ready(c)) ? pick(await rows(c, kind), district) : null; }
const both = async (c, d) => { const out = {}; for (const k of Object.keys(KINDS)) { const r = await now(c, k, d); if (r) out[k] = r.fee_percent; } return out; }; // eslint-disable-line no-await-in-loop

const SHOP = `market.branch b JOIN provincial.wholesale_stall w USING (branch_id)`;
/** อัตราขายของสินค้าหนึ่งรายการ · null = ใช้อัตราตามหมวด */
async function forLine(c, { branch_id: branch, category_code: cat }) {
  if (!(await ready(c))) return null; const list = await rows(c, 'sale'); if (!list.length) return null;
  const d = (await c.query(`SELECT w.district_code AS d FROM ${SHOP} WHERE b.branch_id = $1 AND ${family().NET} AND EXISTS (SELECT 1 FROM market.category k WHERE k.category_code = $2 AND k.group_code = 'fresh')`, [branch, cat])).rows[0];
  return d ? pick(list, d.d) : null;
}
/** อำเภอของงานขนส่ง: จุดรับอยู่ที่ร้านในตลาดสดอำเภอ · j = แถวของ procurement.transport_job หรือค่าเดียวกันก่อนบันทึก */
async function districtOf(c, j) {
  const type = j.source_kind || j.source_type; if (!['local', 'market'].includes(type) || !Number(j.origin_lat) || j.origin_province !== j.dest_province || !CARGO.includes(j.cargo_type)) return null; if (type === 'local' && !['food', 'farm'].includes((j.quote || {}).cargo_kind)) return null;
  const r = (await c.query(`SELECT w.district_code AS d, b.lat::float8 AS lat, b.lng::float8 AS lng FROM ${SHOP} WHERE b.status = 'active' AND b.lat BETWEEN $1::float8 - 0.0015 AND $1::float8 + 0.0015 AND b.lng BETWEEN $2::float8 - 0.0015 AND $2::float8 + 0.0015 AND ${family().NET} LIMIT 20`, [Number(j.origin_lat), Number(j.origin_lng)])).rows;
  const m = (b) => Math.hypot((b.lat - Number(j.origin_lat)) * 110540, (b.lng - Number(j.origin_lng)) * 111320 * Math.cos((b.lat * Math.PI) / 180)); const hit = r.map((b) => ({ ...b, m: m(b) })).filter((b) => b.m <= NEAR_M).sort((a, b) => a.m - b.m)[0];
  return hit ? hit.d : null;
}
/** อำเภอของสาขาที่อยู่ในตลาดสดที่เปิดขาย */
async function ofBranch(c, branch) { return ((await ready(c)) && ((await c.query(`SELECT w.district_code AS d FROM ${SHOP} WHERE b.branch_id = $1 AND ${family().NET}`, [branch])).rows[0] || {}).d) || null; }
async function forJob(c, j) {
  if (!(await ready(c))) return null; const list = await rows(c, 'freight'); if (!list.length) return null; const d = await districtOf(c, j); const r = d && pick(list, d); return r ? { ...r, area: d } : null;
}
/** บันทึกว่าแต่ละรายการใช้อัตรารุ่นไหน (ใบเสนอราคา → คำสั่งซื้อ) */
const keepQuote = async (c, quoteId, lines) => { for (const l of lines) if (l.district_fee_id) await c.query('UPDATE market.quote_line SET district_fee_id = $4 WHERE quote_id = $1 AND product_id = $2 AND branch_id = $3', [quoteId, l.product_id, l.branch_id, l.district_fee_id]); }; // eslint-disable-line no-await-in-loop
const keepSale = async (c, quoteId, sale) => { if (await ready(c)) await c.query('UPDATE market.sale_line l SET district_fee_id = q.district_fee_id FROM market.quote_line q WHERE l.sale_id = $1 AND q.quote_id = $2 AND q.branch_id = $3 AND q.product_id = l.product_id AND q.district_fee_id IS NOT NULL', [sale.sale_id, quoteId, sale.branch_id]); };

// ------------------------------------------------------------------ ส่วนกลาง (หน้าที่การเงิน)
async function view(c) {
  if (!(await ready(c))) return { ready: false };
  const all = (await c.query(`SELECT version::int AS version, kind, district, fee_percent::float8 AS fee_percent, note, created_by, effective_from FROM market.district_fee ORDER BY version DESC LIMIT 200`)).rows; const live = { sale: await rows(c, 'sale'), freight: await rows(c, 'freight') };
  const shops = (await c.query(`SELECT n.district, bool_or(n.state = 'live') AS live, count(DISTINCT x.resource) FILTER (WHERE x.kind = 'shop' AND x.state = 'approved' AND n.state = 'live')::int AS shops FROM provincial.district_market n LEFT JOIN provincial.district_participant x ON x.market_id = n.id GROUP BY 1`)).rows;
  const ids = [...new Set([...shops.map((s) => s.district), ...live.sale.map((r) => r.district), ...live.freight.map((r) => r.district)].filter(Boolean))]; const at = (k, d) => (live[k].find((r) => r.district === d) || {}).fee_percent ?? null;
  return { ready: true, all: { sale: at('sale', null), freight: at('freight', null) },
    districts: ids.map((d) => ({ district: d, name: placeOf(d), live: false, shops: 0, ...shops.find((s) => s.district === d), sale: at('sale', d), freight: at('freight', d) })).sort((a, b) => Number(b.live) - Number(a.live) || a.name.localeCompare(b.name, 'th')),
    history: all.slice(0, 30).map((r) => ({ ...r, kind_th: KINDS[r.kind], name: r.district ? placeOf(r.district) : 'ทุกอำเภอ' })), box_ok: (await c.query('SELECT district_box_ok AS ok FROM market.setting WHERE id = 1')).rows[0].ok };
}
/** บันทึกอัตรา · district ว่าง = ทุกอำเภอ · sale/freight ว่าง = เลิกใช้อัตราเฉพาะ · เพิ่มแถวเฉพาะค่าที่เปลี่ยน */
async function save(c, b, by) {
  if (!(await ready(c))) M.fail(503, 'not_ready'); const d = str(b.district) || null; if (d && !Areas.valid(d.slice(0, 5), d)) bad('district'); const note = text(b.note, 'note', 0, 300); await c.query(`SELECT pg_advisory_xact_lock(hashtext('market.district_fee'))`); let n = 0;
  for (const k of Object.keys(KINDS)) {
    if (b[k] === undefined) continue; const pct = num(b[k], k, { dp: 2, max: 20, required: false }); const old = (await rows(c, k)).find((r) => r.district === d); if ((old ? old.fee_percent : null) === pct) continue; // eslint-disable-line no-continue, no-await-in-loop
    await c.query('INSERT INTO market.district_fee (kind, district, fee_percent, note, created_by) VALUES ($1, $2, $3, $4, $5)', [k, d, pct, note, by]); await M.log(c, { subject: 'district_fee', id: d || 'all', action: 'district_fee', detail: { kind: k, fee_percent: pct, name: d ? placeOf(d) : 'ทุกอำเภอ' }, actor: by }); n += 1; // eslint-disable-line no-await-in-loop
  }
  return n;
}
async function setBox(c, v, by) { if (!(await ready(c))) M.fail(503, 'not_ready'); if (typeof v !== 'boolean') bad('box_ok'); await c.query('UPDATE market.setting SET district_box_ok = $1 WHERE id = 1', [v]); await M.log(c, { subject: 'district_fee', id: 'box', action: 'district_box', detail: { open: v }, actor: by }); }
/** อัตราของร้านแต่ละสาขาที่อยู่ในตลาดสดอำเภอ (หน้าเงินของร้าน) */
async function ofSeller(c, me) {
  if (!(await ready(c))) return []; const list = await rows(c, 'sale'); if (!list.length) return [];
  return (await c.query(`SELECT b.name, w.district_code AS d FROM ${SHOP} WHERE b.org_id = $1 AND b.status = 'active' AND ${family().NET} ORDER BY b.branch_code`, [me])).rows.map((b) => ({ branch: b.name, place: placeOf(b.d), r: pick(list, b.d) })).filter((b) => b.r).map(({ r, ...b }) => ({ ...b, fee_percent: r.fee_percent }));
}
module.exports = { KINDS, ready, now, both, forLine, forJob, districtOf, ofBranch, keepQuote, keepSale, view, save, setBox, ofSeller, placeOf };
