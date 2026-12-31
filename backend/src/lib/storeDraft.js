/**
 * พนักงานทำรายการแทนลูกค้าที่สั่งในแชต (Smart Cold Storage SDS v1.0 · CS02 · db/grant_market_store_cs2.sql)
 *   create() เลือกสมาชิกของร้านและสินค้า → ลิงก์ market.html#draft=… ให้ลูกค้าคนนั้น → ลูกค้าเปิดด้วยบัญชีของตัวเอง ตรวจราคาและยืนยันเอง
 *   ยังไม่กันของและไม่ล็อกราคาจนกว่าลูกค้ายืนยัน ใช้ใบเสนอราคาและคำสั่งซื้อเดิม (lib/marketSale.js) · เก็บทั้งผู้ซื้อและผู้ทำรายการ ไม่สวมบัญชีลูกค้า
 *   ตรวจรายการที่คล้ายกันของลูกค้าคนเดียวกันภายใน 24 ชั่วโมงก่อนบันทึก กันสั่งซ้ำระหว่างแชตกับเว็บ
 */
const M = require('./marketCore');
const WN = require('./workNotify');
const ST = require('./store');
const SI = require('./storeImport');

const { fail, bad, str, text, num, isUuid } = M;
const HOURS = 24; const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, ''); const urlOf = (d) => `${site()}/market.html#draft=${d.draft_id}`;
const NAME = `CASE d.buyer_type WHEN 'organization' THEN (SELECT o.org_name FROM identity.organization o WHERE o.org_id = d.buyer_id) WHEN 'farmer' THEN (SELECT f.full_name FROM identity.farmer f WHERE f.farmer_id = d.buyer_id) ELSE (SELECT z.display_name FROM membership.member z WHERE z.member_id = d.buyer_id) END`;
const need = async (c, me) => { if (!(await SI.ready(c)) || !(await ST.isOpen(c)) || !(await shown(c, me))) fail(503, 'draft_not_ready'); };
const BY = `COALESCE((SELECT e.full_name FROM identity.organization_member e WHERE d.created_by = 'staff:' || e.member_id::text), 'เจ้าของร้าน')`;

// ------------------------------------------------------------------ ฝั่งร้าน (เจ้าของและผู้จัดการสาขา)
/** สมาชิกที่อนุมัติแล้ว พร้อมที่อยู่ส่งที่เคยใช้กับร้านนี้ */
async function people(c, me, q) {
  await need(c, me); const w = str(q).slice(0, 80).replace(/[\\%_]/g, '\\$&');
  return (await c.query(`SELECT * FROM (SELECT d.member_id, d.buyer_type, d.buyer_id, d.customer_code, ${NAME} AS name, (SELECT g.name FROM market.store_group g WHERE g.group_id = d.group_id) AS group_name, (SELECT s.deliver_to FROM market.sale s WHERE s.seller_org_id = d.org_id AND s.buyer_type = d.buyer_type AND s.buyer_id = d.buyer_id AND s.deliver_to IS NOT NULL ORDER BY s.created_at DESC LIMIT 1) AS place FROM market.store_member d WHERE d.org_id = $1 AND d.status = 'approved') x WHERE $2 = '' OR name ILIKE '%' || $2 || '%' OR customer_code ILIKE '%' || $2 || '%' ORDER BY name LIMIT 20`, [me, w])).rows.map(({ buyer_id: _b, buyer_type: _t, place: p, ...r }) => ({ ...r, place: p && [p.name, p.address, p.province].filter(Boolean).join(' ') }));
}
const memberOf = async (c, me, id) => (isUuid(id) ? (await c.query(`SELECT * FROM market.store_member WHERE member_id = $1 AND org_id = $2 AND status = 'approved'`, [id, me])).rows[0] : null) || fail(404, 'member_not_found');
/** สินค้าที่ลูกค้าคนนี้ซื้อได้ที่สาขา พร้อมราคาของเขา */
async function goods(c, me, branch, memberId, q) {
  await need(c, me); const m = await memberOf(c, me, memberId); const buyer = { type: m.buyer_type, id: m.buyer_id }; const w = str(q).slice(0, 80).replace(/[\\%_]/g, '\\$&');
  const rows = (await c.query(`SELECT p.product_id, p.sku, p.name, p.unit, pb.min_qty::float8 AS min_qty, pb.step_qty::float8 AS step_qty, market.available(p.product_id, b.branch_id)::float8 AS available FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code WHERE pb.branch_id = $1 AND p.org_id = $2 AND p.fuel_type IS NULL AND cardinality(${M.BLOCK_SQL}) = 0 AND market.may_see(p.product_id, $3, $4) AND ($5 = '' OR p.name ILIKE '%' || $5 || '%' OR p.sku ILIKE '%' || $5 || '%') ORDER BY p.name LIMIT 30`, [branch.branch_id, me, buyer.type, buyer.id, w])).rows;
  for (const r of rows) { const p = await M.priceFor(c, { productId: r.product_id, branchId: branch.branch_id, qty: r.min_qty, buyer }); r.price = p && p.unit_price; r.tiers = p ? (await c.query('SELECT min_qty::float8 AS min_qty, unit_price::float8 AS unit_price FROM market.price_tier WHERE price_set_id = $1 ORDER BY min_qty', [p.price_set_id])).rows : []; } return rows.filter((r) => r.price); // eslint-disable-line no-await-in-loop
}
/** คำสั่งซื้อหรือรายการรอยืนยันของลูกค้าคนเดียวกันที่มีสินค้าซ้ำกันใน 24 ชั่วโมง */
async function similar(c, me, buyer, ids, except = null) {
  return (await c.query(`SELECT 'sale' AS kind, s.sale_no AS no, s.created_at, (SELECT string_agg(l.name || ' ' || trim_scale(l.qty) || ' ' || l.unit, ', ' ORDER BY l.name) FROM market.sale_line l WHERE l.sale_id = s.sale_id) AS items FROM market.sale s WHERE s.seller_org_id = $1 AND s.buyer_type = $2 AND s.buyer_id = $3 AND s.status IN ('placed', 'priced', 'confirmed', 'completed') AND s.created_at > now() - make_interval(hours => $5) AND EXISTS (SELECT 1 FROM market.sale_line l WHERE l.sale_id = s.sale_id AND l.product_id = ANY($4::uuid[]))
     UNION ALL SELECT 'draft', NULL, d.created_at, (SELECT string_agg(p.name || ' ' || (z->>'qty') || ' ' || p.unit, ', ' ORDER BY p.name) FROM jsonb_array_elements(d.lines) z JOIN market.product p ON p.product_id = (z->>'product_id')::uuid) FROM market.store_draft d WHERE d.org_id = $1 AND d.buyer_type = $2 AND d.buyer_id = $3 AND d.status = 'open' AND d.expires_at > now() AND d.draft_id IS DISTINCT FROM $6 AND EXISTS (SELECT 1 FROM jsonb_array_elements(d.lines) z WHERE (z->>'product_id')::uuid = ANY($4::uuid[])) ORDER BY 3 DESC LIMIT 5`, [me, buyer.type, buyer.id, ids, HOURS, except])).rows;
}
async function create(c, me, x, b, branch) {
  await need(c, me); const m = await memberOf(c, me, str(b.member_id)); const buyer = { type: m.buyer_type, id: m.buyer_id }; const list = Array.isArray(b.lines) ? b.lines : []; if (!list.length || list.length > 50) bad('lines'); const seen = new Set(); const lines = [];
  for (const [i, l] of list.entries()) {
    /* eslint-disable no-await-in-loop */
    const id = str(l && l.product_id); if (!isUuid(id) || seen.has(id)) bad(`lines.${i + 1}`); seen.add(id); const qty = num(l.qty, `lines.${i + 1}.qty`, { above: true }); const p = (await c.query(`SELECT p.name, pb.min_qty::float8 AS min, pb.step_qty::float8 AS step, pb.max_qty::float8 AS max, market.may_see(p.product_id, $4, $5) AS seen FROM market.product p JOIN market.product_branch pb USING (product_id) WHERE p.product_id = $1 AND pb.branch_id = $2 AND p.org_id = $3 AND p.status = 'active' AND p.fuel_type IS NULL`, [id, branch.branch_id, me, buyer.type, buyer.id])).rows[0];
    if (!p) bad(`lines.${i + 1}`); if (!p.seen) fail(409, 'draft_not_visible', { name: p.name }); const n = (qty - p.min) / p.step; if (qty < p.min || (p.max !== null && qty > p.max) || Math.abs(n - Math.round(n)) > 1e-6) bad(`lines.${i + 1}.qty`, { name: p.name, min: p.min, step: p.step, max: p.max }); lines.push({ product_id: id, qty });
    /* eslint-enable no-await-in-loop */
  }
  const mode = str(b.mode) || 'pickup'; if (!['pickup', 'seller_delivers'].includes(mode)) bad('mode'); if (b.sure !== true) { const s = await similar(c, me, buyer, [...seen]); if (s.length) fail(409, 'draft_similar', { similar: s }); }
  // ส่งให้: ใช้ที่อยู่ที่ลูกค้าเคยใช้กับร้านนี้ได้ ไม่มีหรือไม่แน่ใจ = ลูกค้าเลือกเอง
  const place = mode === 'seller_delivers' && b.last_place === true ? ((await c.query('SELECT deliver_to FROM market.sale WHERE seller_org_id = $1 AND buyer_type = $2 AND buyer_id = $3 AND deliver_to IS NOT NULL ORDER BY created_at DESC LIMIT 1', [me, buyer.type, buyer.id])).rows[0] || {}).deliver_to || null : null;
  const d = (await c.query(`INSERT INTO market.store_draft (org_id, branch_id, buyer_type, buyer_id, lines, mode, deliver_to, note, expires_at, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(hours => $9), $10) RETURNING *`, [me, branch.branch_id, buyer.type, buyer.id, JSON.stringify(lines), mode, place, text(b.note, 'note', 0, 300), HOURS, x.actor])).rows[0];
  await M.log(c, { org: me, branch: branch.branch_id, subject: 'shop', id: me, action: 'draft_made', detail: { draft: d.draft_id, count: lines.length }, actor: x.actor }); await WN.add(c, WN.who(buyer.type, buyer.id), { kind: 'store_draft', id: d.draft_id }, 'ร้านทำรายการสั่งซื้อให้แล้ว รอคุณยืนยัน', `${x.orgName} ${lines.length} รายการ ตรวจราคาแล้วยืนยันภายใน ${HOURS} ชั่วโมง`, `/market.html#draft=${d.draft_id}`); return { draft_id: d.draft_id, url: urlOf(d) };
}
const LINES = `(SELECT json_agg(json_build_object('product_id', p.product_id, 'name', p.name, 'unit', p.unit, 'qty', (z->>'qty')::float8) ORDER BY p.name) FROM jsonb_array_elements(d.lines) z JOIN market.product p ON p.product_id = (z->>'product_id')::uuid)`; const STATE = `CASE WHEN d.status = 'open' AND d.expires_at <= now() THEN 'expired' ELSE d.status END`;
async function list(c, me, x) { if (!(await SI.ready(c))) return []; return (await c.query(`SELECT d.draft_id, ${NAME} AS name, ${LINES} AS lines, d.mode, d.note, ${STATE} AS status, d.expires_at, d.created_at, ${BY} AS by, d.sale_id, (SELECT s.sale_no FROM market.sale s WHERE s.sale_id = d.sale_id) AS sale_no FROM market.store_draft d WHERE d.org_id = $1 AND ($2::uuid[] IS NULL OR d.branch_id = ANY($2::uuid[])) AND d.created_at > now() - interval '30 days' ORDER BY (${STATE} <> 'open'), d.created_at DESC LIMIT 60`, [me, x.branches])).rows.map((d) => ({ ...d, url: d.status === 'open' ? urlOf(d) : null })); }
async function cancel(c, me, x, id) { if (!isUuid(id) || !(await SI.ready(c)) || !(await c.query(`UPDATE market.store_draft SET status = 'cancelled', updated_at = now() WHERE draft_id = $1 AND org_id = $2 AND status = 'open' AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[]))`, [id, me, x.branches])).rowCount) fail(409, 'draft_closed'); }

// ------------------------------------------------------------------ ฝั่งลูกค้า
const mine = async (c, me, id, lock = '') => (isUuid(id) && (await SI.ready(c)) ? (await c.query(`SELECT * FROM market.store_draft WHERE draft_id = $1 AND buyer_type = $2 AND buyer_id = $3 ${lock}`, [id, me.type, me.id])).rows[0] : null) || fail(404, 'draft_not_found');
async function view(c, me, id) {
  const d0 = await mine(c, me, id); const d = (await c.query(`SELECT d.draft_id, o.org_name AS seller, b.name AS branch_name, d.branch_id, ${LINES} AS lines, d.mode, d.deliver_to, d.note, ${STATE} AS status, d.expires_at, d.created_at, ${BY} AS by, d.sale_id FROM market.store_draft d JOIN identity.organization o ON o.org_id = d.org_id JOIN market.branch b ON b.branch_id = d.branch_id WHERE d.draft_id = $1`, [id])).rows[0]; const no = new Set(await ST.hidden(c, me, (d.lines || []).map((l) => l.product_id)));
  for (const l of d.lines) { const p = no.has(l.product_id) ? null : await M.priceFor(c, { productId: l.product_id, branchId: d.branch_id, qty: l.qty, buyer: me }); Object.assign(l, { unit_price: p && p.unit_price, amount: p && p.amount, available: no.has(l.product_id) ? 0 : (await c.query('SELECT market.available($1, $2)::float8 AS n', [l.product_id, d.branch_id])).rows[0].n }); } // eslint-disable-line no-await-in-loop
  return { ...d, similar: d.status === 'open' ? await similar(c, d0.org_id, me, d.lines.map((l) => l.product_id), id) : [] };
}
const waiting = async (c, me) => ((await SI.ready(c)) ? (await c.query(`SELECT d.draft_id, o.org_name AS seller, ${LINES} AS lines, d.expires_at FROM market.store_draft d JOIN identity.organization o ON o.org_id = d.org_id WHERE d.buyer_type = $1 AND d.buyer_id = $2 AND d.status = 'open' AND d.expires_at > now() ORDER BY d.created_at DESC LIMIT 20`, [me.type, me.id])).rows : []);
async function decline(c, me, id) { const d = await mine(c, me, id, 'FOR UPDATE'); if (d.status !== 'open') fail(409, 'draft_closed'); await c.query(`UPDATE market.store_draft SET status = 'declined', updated_at = now() WHERE draft_id = $1`, [id]); await WN.add(c, { org: d.org_id }, { kind: 'store_draft', id }, 'ลูกค้าไม่ยืนยันรายการที่ทำให้', `${me.name}`, '/inputsupplier/market.html#store'); }
/** ใบเสนอราคาที่มาจากรายการนี้ · ผู้ซื้อแก้จำนวนหรือวิธีรับก่อนยืนยันได้ */
async function link(c, me, id, quoteId) { const d = await mine(c, me, id, 'FOR UPDATE'); if (d.status !== 'open' || d.expires_at <= new Date()) fail(409, 'draft_closed'); await c.query('UPDATE market.store_draft SET quote_ids = quote_ids || $2::uuid, updated_at = now() WHERE draft_id = $1', [id, quoteId]); }
/** สั่งซื้อสำเร็จ: ปิดรายการและบันทึกว่าใครทำให้ */
async function used(c, quoteId, sales) {
  if (!(await SI.ready(c))) return; const d = (await c.query(`SELECT d.*, ${BY} AS by FROM market.store_draft d WHERE d.quote_ids @> ARRAY[$1::uuid] FOR UPDATE OF d`, [quoteId])).rows[0]; if (!d) return; if (d.status !== 'open') fail(409, 'draft_closed', { status: d.status, sale_id: d.sale_id }); const s = sales.find((z) => z.seller_org_id === d.org_id); if (!s) return;
  await c.query(`UPDATE market.store_draft SET status = 'used', sale_id = $2, updated_at = now() WHERE draft_id = $1`, [d.draft_id, s.sale_id]); await M.log(c, { org: d.org_id, branch: s.branch_id, subject: 'sale', id: s.sale_id, action: 'drafted', detail: { name: s.sale_no, draft: d.draft_id }, actor: d.created_by });
}
/** แสดงเมนูเมื่อร้านสมาชิกของร้านนี้เปิดแล้ว */
const shown = async (c, me) => Boolean((await SI.ready(c)) && (await ST.isOpen(c)) && (await c.query(`SELECT 1 FROM market.store WHERE org_id = $1 AND status = 'open'`, [me])).rowCount);
module.exports = { shown, people, goods, create, list, cancel, view, waiting, decline, link, used };
