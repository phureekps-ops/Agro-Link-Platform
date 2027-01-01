/**
 * หลักฐานและตลาดสินค้าเพื่อสุขภาพของตลาดสดอำเภอ (District Fresh Market SDS v1.0 · FR-01 FR-03 · db/grant_market_healthy_hp1.sql)
 *   submit() / withdraw()   ร้านส่งหลักฐานและไฟล์ · decide() ส่วนกลางตรวจ → ตราขึ้นเมื่อตรวจแล้วเท่านั้น
 *   LIVE(z)                 หลักฐานที่ใช้ได้ตอนนี้ คิดตอนอ่านทุกครั้ง หมดอายุ ถูกเพิกถอน หรือรุ่นที่ตรวจขายหมดแล้ว ตราหายเอง
 *   HEALTHY(p, b)           อยู่ในรายการสุขภาพและของดีประจำถิ่นได้หรือไม่ · เป็นตัวกรองข้ามหมวด ไม่ใช่สินค้าใหม่ ไม่สร้าง SKU ซ้ำ
 *   CLAIMS(p)               คำในชื่อหรือรายละเอียดที่ยังไม่มีหลักฐานรองรับ (อินทรีย์ ปลอดสาร GAP วิธีเลี้ยงไก่ รักษาโรค) → ไม่ขึ้นรายการสุขภาพ
 * สินค้าพื้นเมืองเป็นข้อมูลที่ร้านแจ้งเอง ไม่นับเป็นอินทรีย์และไม่มีตรา · นมต้องมีหลักฐานสถานที่ผลิตก่อนขึ้นรายการนี้
 * ไม่ส่งไฟล์หลักฐานให้ผู้ซื้อ บอกเฉพาะผู้ออก เลขที่ ขอบข่าย และวันหมดอายุ
 */
const M = require('./marketCore');
const WN = require('./workNotify');
const Areas = require('./pickupAreas');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, text, isUuid, isDate } = M;
/** ชื่ออำเภอและจังหวัดจากรหัส TH-44-01 */
const placeOf = (d) => { const pv = d.slice(0, 5); const n = (Areas.districts[pv] || {})[d] || ''; return `${n && pv !== 'TH-10' && !/^(อ\.|อำเภอ)/.test(n) ? `อ.${n}` : n} ${TH_PROVINCE_NAME[pv] || ''}`.trim(); };
const TODAY = `(now() AT TIME ZONE 'Asia/Bangkok')::date`; const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
/** badge = ข้อความบนตรา · note = คำอธิบายที่ผู้ซื้อเห็นคู่กันเสมอ · shop = สิ่งที่ร้านต้องเตรียม */
const KINDS = {
  organic: { th: 'อินทรีย์', badge: 'อินทรีย์', note: 'รับรองเฉพาะขอบข่ายในใบรับรอง', shop: 'ใบรับรองอินทรีย์ที่ยังไม่หมดอายุ และขอบข่ายครอบคลุมสินค้านี้', issuer: 'ผู้ออกใบรับรอง', scope: 'ขอบข่ายที่รับรอง' },
  gap: { th: 'GAP / เกษตรปลอดภัย', badge: 'GAP', note: 'ผลิตตามมาตรฐานที่ระบุ ไม่ได้หมายความว่าปลอดสารทั้งหมด', shop: 'ใบรับรอง GAP หรือมาตรฐานเกษตรปลอดภัย', issuer: 'ผู้ออกใบรับรอง', scope: 'มาตรฐานและขอบข่าย' },
  residue: { th: 'ผลตรวจสารตกค้าง', badge: 'มีผลตรวจสารตกค้าง', note: 'ผลตรวจใช้ได้กับรุ่นที่ระบุเท่านั้น', shop: 'ผลตรวจจากห้องปฏิบัติการของรุ่นที่ขายอยู่', issuer: 'ห้องปฏิบัติการ', scope: 'ตรวจอะไร ผลเป็นอย่างไร' },
  happy_egg: { th: 'ไข่ไก่อารมณ์ดี', badge: 'ไข่ไก่อารมณ์ดี', note: 'บอกวิธีเลี้ยง ไม่ใช่ใบรับรองอินทรีย์', shop: 'รูปหรือเอกสารที่แสดงวิธีเลี้ยง', issuer: 'ผู้ตรวจหรือฟาร์ม', scope: 'วิธีเลี้ยง', cats: ['food_egg'] },
  food_permit: { th: 'สถานที่ผลิตและเลข อย.', badge: 'สถานที่ผลิตได้รับอนุญาต', note: 'ผลิตจากสถานที่ที่ได้รับอนุญาต ไม่ใช่การรับรองสรรพคุณ', shop: 'ใบอนุญาตสถานที่ผลิตหรือใบสำคัญเลข อย. นมพร้อมดื่มต้องมี ไม่รับน้ำนมดิบ', issuer: 'หน่วยงานที่ออก', scope: 'ผลิตภัณฑ์และกระบวนการที่อนุญาต' },
};
const GOOD = ['organic', 'gap', 'residue', 'happy_egg']; const NEED_PERMIT = ['food_dairy'];
/** ตัวกรองของผู้ซื้อ · local = ร้านแจ้งว่าเป็นของพื้นเมือง */
const FILTERS = [...GOOD.map((k) => [k, KINDS[k].th]), ['local', 'สินค้าพื้นเมือง']];

let there = false;
const ready = async (c) => { if (!there) there = (await c.query(`SELECT to_regclass('market.healthy_area') IS NOT NULL AS ok`)).rows[0].ok; return there; };
const need = async (c) => { if (!(await ready(c))) fail(503, 'not_ready'); };
const isOpen = async (c) => (await ready(c)) && (await c.query('SELECT healthy_open FROM market.setting WHERE id = 1')).rows[0].healthy_open;
const areaOpen = async (c, district) => (await isOpen(c)) && (await c.query('SELECT 1 FROM market.healthy_area WHERE district = $1 AND open', [district])).rowCount > 0;

// ------------------------------------------------------------------ SQL ที่ใช้ร่วมกัน
const LIVE = (z, branch) => `(${z}.status = 'verified' AND (${z}.valid_until IS NULL OR ${z}.valid_until >= ${TODAY}) AND (${z}.lot_id IS NULL OR EXISTS (SELECT 1 FROM market.lot l9 WHERE l9.lot_id = ${z}.lot_id${branch ? ` AND l9.branch_id = ${branch}` : ''} AND l9.status = 'ok' AND l9.on_hand > l9.reserved AND (l9.expires_on IS NULL OR l9.expires_on >= ${TODAY}) AND ${M.ON_SALE('l9')})))`;
const HAS = (p, b, kinds) => `EXISTS (SELECT 1 FROM market.proof z9 JOIN market.proof_product y9 USING (proof_id) WHERE y9.product_id = ${p}.product_id AND z9.kind IN (${kinds.map((k) => `'${k}'`).join(', ')}) AND ${LIVE('z9', b)})`;
const WORDS = (p) => `concat_ws(' ', ${p}.name, ${p}.description)`;
const CLAIMS = (p, b) => `array_remove(ARRAY[CASE WHEN ${WORDS(p)} ~* 'อินทรีย์|ออร์แกนิ|ออแกนิ|organic' AND NOT ${HAS(p, b, ['organic'])} THEN 'organic' END,
  CASE WHEN ${WORDS(p)} ~* 'ปลอดสาร|ไร้สาร|ไม่มีสารพิษ' AND NOT ${HAS(p, b, ['organic', 'residue'])} THEN 'clean' END,
  CASE WHEN ${WORDS(p)} ~* 'รักษา *(โรค|มะเร็ง|เบาหวาน|ความดัน)|(แก้|ต้าน|ป้องกัน|บำบัด) *(โรค|มะเร็ง|เบาหวาน|ความดัน)' THEN 'medical' END,
  CASE WHEN ${WORDS(p)} ~* '\\mGAP\\M|จีเอพี' AND NOT ${HAS(p, b, ['gap'])} THEN 'gap' END,
  CASE WHEN ${p}.category_code = 'food_egg' AND ${WORDS(p)} ~* 'อารมณ์ดี|ไม่ขังกรง|ปล่อยอิสระ' AND NOT ${HAS(p, b, ['happy_egg'])} THEN 'egg' END], NULL)`;
const CLAIM_TH = { organic: 'อินทรีย์ แต่ยังไม่มีใบรับรองที่ตรวจแล้ว', clean: 'ปลอดสาร แต่ยังไม่มีผลตรวจหรือใบรับรองที่ตรวจแล้ว', medical: 'สรรพคุณรักษาโรค ซึ่งใช้กับอาหารไม่ได้', gap: ' GAP แต่ยังไม่มีใบรับรองที่ตรวจแล้ว', egg: 'อารมณ์ดีหรือวิธีเลี้ยง แต่ยังไม่มีหลักฐานที่ตรวจแล้ว' };
const LOCAL = (p) => `EXISTS (SELECT 1 FROM market.product_origin x9 WHERE x9.product_id = ${p}.product_id AND x9.local)`;
const HEALTHY = (p, b) => `((${HAS(p, b, GOOD)} OR ${LOCAL(p)}) AND cardinality(${CLAIMS(p, b)}) = 0 AND (${p}.category_code <> ALL (ARRAY['${NEED_PERMIT.join("','")}']) OR ${HAS(p, b, ['food_permit'])}))`;
const FILTER = (p, b, k) => (k === 'local' ? LOCAL(p) : GOOD.includes(k) ? HAS(p, b, [k]) : bad('std'));

// ------------------------------------------------------------------ สิ่งที่ผู้ซื้อเห็น
/** pairs = [{ product_id, branch_id }] → Map(`product|branch` → { proofs, origin, warn }) · ยังไม่เปิด = ว่าง */
async function shown(c, pairs) {
  const out = new Map(); if (!pairs.length || !(await isOpen(c))) return out; const A = [pairs.map((x) => x.product_id), pairs.map((x) => x.branch_id)];
  const rows = (await c.query(`SELECT p.product_id, t.branch_id, p.category_code, ${CLAIMS('p', 't.branch_id')} AS claims,
      (SELECT json_agg(json_build_object('kind', z.kind, 'issuer', z.issuer, 'doc_no', z.doc_no, 'scope', z.scope, 'tested_on', to_char(z.tested_on, 'YYYY-MM-DD'), 'valid_until', to_char(z.valid_until, 'YYYY-MM-DD'), 'lot_no', (SELECT l.lot_no FROM market.lot l WHERE l.lot_id = z.lot_id)) ORDER BY array_position(ARRAY['organic', 'gap', 'residue', 'happy_egg', 'food_permit'], z.kind), z.reviewed_at DESC) FROM market.proof z JOIN market.proof_product y USING (proof_id) WHERE y.product_id = p.product_id AND ${LIVE('z', 't.branch_id')}) AS proofs,
      (SELECT json_build_object('maker', x.maker, 'subdistrict', x.subdistrict, 'district', x.district, 'local', x.local, 'story', x.story) FROM market.product_origin x WHERE x.product_id = p.product_id) AS origin
    FROM unnest($1::uuid[], $2::uuid[]) t(product_id, branch_id) JOIN market.product p USING (product_id)`, A)).rows;
  for (const r of rows) {
    const proofs = (r.proofs || []).map((z) => ({ ...z, label: KINDS[z.kind].badge, note: KINDS[z.kind].note })); const o = r.origin;
    out.set(`${r.product_id}|${r.branch_id}`, { proofs, origin: o ? { maker: o.maker, place: [o.subdistrict && `ต.${o.subdistrict.replace(/^(ต\.|ตำบล|แขวง)\s*/, '')}`, placeOf(o.district)].filter(Boolean).join(' '), local: o.local, story: o.story } : null, warn: [...r.claims.map((k) => (k === 'medical' ? 'AgroLink ไม่รับรองสรรพคุณรักษาโรคของสินค้านี้' : `ร้านใช้คำว่า${CLAIM_TH[k]}`)), ...(NEED_PERMIT.includes(r.category_code) && !proofs.some((z) => z.kind === 'food_permit') ? ['ร้านยังไม่ได้ส่งหลักฐานสถานที่ผลิตนม'] : [])] });
  }
  return out;
}

// ------------------------------------------------------------------ ฝั่งร้าน
const ROW = `z.proof_id, z.kind, z.issuer, z.doc_no, z.scope, to_char(z.tested_on, 'YYYY-MM-DD') AS tested_on, to_char(z.valid_until, 'YYYY-MM-DD') AS valid_until, z.lot_id, (SELECT l.lot_no FROM market.lot l WHERE l.lot_id = z.lot_id) AS lot_no, z.status, z.review_note, z.reviewed_at, z.created_at, (z.valid_until < ${TODAY}) IS TRUE AS over, (z.valid_until < ${TODAY} + 30) IS TRUE AS soon, ${LIVE('z')} AS live,
  (SELECT json_agg(json_build_object('product_id', p.product_id, 'name', p.name) ORDER BY p.name) FROM market.proof_product y JOIN market.product p USING (product_id) WHERE y.proof_id = z.proof_id) AS products, (SELECT array_agg(f.file_id) FROM market.proof_file f WHERE f.proof_id = z.proof_id) AS files`;
const kindsOut = Object.entries(KINDS).map(([k, v]) => ({ kind: k, name: v.th, need: v.shop, issuer: v.issuer, scope: v.scope, cats: v.cats || null, note: v.note }));
async function forSeller(c, me) {
  if (!(await ready(c))) return { ready: false };
  const proofs = (await c.query(`SELECT ${ROW} FROM market.proof z WHERE z.org_id = $1 AND z.status <> 'withdrawn' ORDER BY (z.status = 'pending') DESC, z.created_at DESC LIMIT 200`, [me])).rows;
  const products = (await c.query(`SELECT p.product_id, p.name, p.sku, p.category_code, k.name_th AS category, ${CLAIMS('p')} AS claims, (SELECT row_to_json(x) FROM (SELECT o.maker, o.subdistrict, o.district, o.local, o.story FROM market.product_origin o WHERE o.product_id = p.product_id) x) AS origin, ${HEALTHY('p')} AS healthy,
      (SELECT json_agg(json_build_object('lot_id', l.lot_id, 'lot_no', l.lot_no, 'branch', b.name) ORDER BY l.created_at DESC) FROM market.lot l JOIN market.branch b USING (branch_id) WHERE l.product_id = p.product_id AND l.on_hand > 0) AS lots
    FROM market.product p JOIN market.category k USING (category_code) WHERE p.org_id = $1 AND k.group_code = 'fresh' AND p.status <> 'archived' ORDER BY p.name LIMIT 500`, [me])).rows;
  const permit = new Set(proofs.filter((z) => z.kind === 'food_permit' && z.live).flatMap((z) => (z.products || []).map((p) => p.product_id)));
  return { ready: true, open: await isOpen(c), kinds: kindsOut, proofs, products: products.map((p) => ({ ...p, lots: p.lots || [], claims: p.claims.map((k) => ({ code: k, text: CLAIM_TH[k] })), permit_missing: NEED_PERMIT.includes(p.category_code) && !permit.has(p.product_id) })) };
}
/** b = { kind, product_ids, issuer, doc_no, scope, tested_on, valid_until, lot_id, file_ids } */
async function submit(c, me, b, actor) {
  await need(c); const kind = str(b.kind); const K = KINDS[kind] || bad('kind'); const lab = kind === 'residue';
  const ids = Array.isArray(b.product_ids) ? [...new Set(b.product_ids.map(str))] : []; if (!ids.length || ids.length > 50 || !ids.every(isUuid)) bad('product_ids'); if (lab && ids.length !== 1) bad('product_ids', { reason: 'one_lot' });
  const P = (await c.query(`SELECT p.product_id, p.name, p.category_code FROM market.product p JOIN market.category k USING (category_code) WHERE p.org_id = $1 AND p.product_id = ANY($2::uuid[]) AND p.status <> 'archived' AND k.group_code = 'fresh'`, [me, ids])).rows; if (P.length !== ids.length) fail(404, 'product_not_found'); if (K.cats && P.some((p) => !K.cats.includes(p.category_code))) fail(409, 'proof_category', { names: P.filter((p) => !K.cats.includes(p.category_code)).map((p) => p.name) });
  const issuer = text(b.issuer, 'issuer', 2, 200); const scope = text(b.scope, 'scope', 2, 500); const no = text(b.doc_no, 'doc_no', kind === 'happy_egg' ? 0 : 2, 80);
  const until = str(b.valid_until) || null; if (until ? !isDate(until) || until < today() : !lab) bad('valid_until'); if (kind === 'happy_egg' && until > new Date(Date.now() + 7 * 3600e3 + 366 * 864e5).toISOString().slice(0, 10)) bad('valid_until', { reason: 'one_year' });
  const tested = lab ? str(b.tested_on) : null; if (lab && (!isDate(tested) || tested > today())) bad('tested_on'); const lot = lab ? str(b.lot_id) : null; if (lab && (!isUuid(lot) || !(await c.query('SELECT 1 FROM market.lot WHERE lot_id = $1 AND product_id = $2', [lot, ids[0]])).rowCount)) bad('lot_id');
  const files = Array.isArray(b.file_ids) ? [...new Set(b.file_ids.map(str))] : []; if (!files.length || files.length > 5 || !files.every(isUuid)) bad('file_ids'); if ((await c.query(`SELECT 1 FROM storage.file_object WHERE file_id = ANY($1::uuid[]) AND owner_subject_type = 'organization' AND owner_subject_id = $2`, [files, me])).rowCount !== files.length) bad('file_ids');
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('market.proof:' || $1))`, [me]); if ((await c.query(`SELECT count(*)::int AS n FROM market.proof WHERE org_id = $1 AND status = 'pending'`, [me])).rows[0].n >= 50) fail(409, 'proof_limit', { max: 50 });
  const id = (await c.query('INSERT INTO market.proof (org_id, kind, issuer, doc_no, scope, tested_on, valid_until, lot_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING proof_id', [me, kind, issuer, no, scope, tested, until, lot, actor])).rows[0].proof_id;
  await c.query('INSERT INTO market.proof_product (proof_id, product_id) SELECT $1, unnest($2::uuid[])', [id, ids]); await c.query('INSERT INTO market.proof_file (proof_id, file_id) SELECT $1, unnest($2::uuid[])', [id, files]);
  await M.log(c, { org: me, subject: 'proof', id, action: 'submitted', detail: { name: K.th, products: P.map((p) => p.name) }, actor });
}
async function withdraw(c, me, id, actor) {
  await need(c); const r = isUuid(id) ? (await c.query(`UPDATE market.proof SET status = 'withdrawn' WHERE proof_id = $1 AND org_id = $2 AND status <> 'withdrawn' RETURNING kind`, [id, me])).rows[0] : null; if (!r) fail(404, 'proof_not_found');
  await M.log(c, { org: me, subject: 'proof', id, action: 'withdrawn', detail: { name: KINDS[r.kind].th }, actor });
}
/** ที่มาของสินค้า · maker ว่าง = ลบ */
async function saveOrigin(c, me, productId, b, actor) {
  await need(c); const p = isUuid(productId) ? (await c.query(`SELECT p.product_id, p.name, k.group_code FROM market.product p JOIN market.category k USING (category_code) WHERE p.product_id = $1 AND p.org_id = $2 AND p.status <> 'archived' FOR UPDATE OF p`, [productId, me])).rows[0] : null; if (!p || p.group_code !== 'fresh') fail(404, 'product_not_found');
  if (!str(b.maker)) { await c.query('DELETE FROM market.product_origin WHERE product_id = $1', [p.product_id]); } else {
    const d = str(b.district); if (!Areas.valid(d.slice(0, 5), d)) bad('district'); const v = [p.product_id, text(b.maker, 'maker', 2, 120), text(b.subdistrict, 'subdistrict', 0, 80), d, b.local === true, text(b.story, 'story', 0, 300), actor];
    await c.query(`INSERT INTO market.product_origin (product_id, maker, subdistrict, district, local, story, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (product_id) DO UPDATE SET maker = EXCLUDED.maker, subdistrict = EXCLUDED.subdistrict, district = EXCLUDED.district, local = EXCLUDED.local, story = EXCLUDED.story, updated_by = EXCLUDED.updated_by, updated_at = now()`, v);
  }
  await M.log(c, { org: me, subject: 'product', id: p.product_id, action: 'origin', detail: { name: p.name, maker: str(b.maker) || null, local: b.local === true }, actor });
}

// ------------------------------------------------------------------ ส่วนกลาง
const TABS = { pending: `z.status = 'pending'`, live: `z.status = 'verified' AND NOT (z.valid_until < ${TODAY}) IS TRUE`, soon: `z.status = 'verified' AND z.valid_until < ${TODAY} + 30`, other: `z.status IN ('rejected', 'revoked', 'withdrawn')` };
async function teamView(c, tab = 'pending', q = '') {
  if (!(await ready(c))) return { ready: false }; const t = TABS[tab] ? tab : 'pending';
  const rows = (await c.query(`SELECT ${ROW}, z.reviewed_by, o.org_name AS seller FROM market.proof z JOIN identity.organization o USING (org_id) WHERE ${TABS[t]} AND ($1 = '' OR o.org_name ILIKE '%' || $1 || '%' OR z.doc_no ILIKE '%' || $1 || '%' OR z.issuer ILIKE '%' || $1 || '%') ORDER BY ${t === 'pending' ? 'z.created_at' : t === 'soon' ? 'z.valid_until' : 'z.reviewed_at DESC NULLS LAST'} LIMIT 100`, [q])).rows.map((r) => ({ ...r, name: KINDS[r.kind].th, need: KINDS[r.kind].shop, issuer_label: KINDS[r.kind].issuer, scope_label: KINDS[r.kind].scope }));
  const n = (await c.query(`SELECT ${Object.entries(TABS).map(([k, w]) => `count(*) FILTER (WHERE ${w})::int AS ${k}`).join(', ')} FROM market.proof z`)).rows[0];
  const areas = (await c.query(`SELECT COALESCE(n.district, a.district) AS district, COALESCE(a.open, false) AS open, COALESCE(n.live, false) AS live, COALESCE(n.shops, 0) AS shops FROM market.healthy_area a FULL JOIN (SELECT n.district, bool_or(n.state = 'live') AS live, (SELECT count(DISTINCT x.resource)::int FROM provincial.district_participant x JOIN provincial.district_market m ON m.id = x.market_id WHERE m.district = n.district AND m.state <> 'paused' AND x.kind = 'shop' AND x.state = 'approved') AS shops FROM provincial.district_market n GROUP BY n.district) n USING (district) ORDER BY 2 DESC, 3 DESC, 1`)).rows.map((r) => ({ ...r, name: placeOf(r.district) }));
  const cats = (await c.query(`SELECT k.category_code, k.name_th, EXISTS (SELECT 1 FROM market.switch s WHERE s.category_code = k.category_code AND s.enabled) AS on FROM market.category k WHERE k.group_code = 'fresh' ORDER BY k.sort_order`)).rows;
  return { ready: true, open: (await c.query('SELECT healthy_open FROM market.setting WHERE id = 1')).rows[0].healthy_open, tab: t, counts: n, rows, areas, categories: cats };
}
async function setOpen(c, on, by) { await need(c); await c.query('UPDATE market.setting SET healthy_open = $1, updated_by = $2, updated_at = now() WHERE id = 1', [on === true, by]); await M.log(c, { subject: 'setting', id: 'healthy', action: on === true ? 'opened' : 'closed', detail: {}, actor: `team:${by}` }); }
async function setArea(c, district, on, by) {
  await need(c); const d = str(district); if (!Areas.valid(d.slice(0, 5), d)) bad('district');
  await c.query('INSERT INTO market.healthy_area (district, open, updated_by) VALUES ($1, $2, $3) ON CONFLICT (district) DO UPDATE SET open = EXCLUDED.open, updated_by = EXCLUDED.updated_by, updated_at = now()', [d, on === true, by]); await M.log(c, { subject: 'setting', id: `healthy:${d}`, action: on === true ? 'opened' : 'closed', detail: { district: d }, actor: `team:${by}` });
}
const MOVE = { approve: [['pending', 'revoked'], 'verified', 0], reject: [['pending'], 'rejected', 3], revoke: [['verified'], 'revoked', 3] };
async function decide(c, id, act, b, by) {
  await need(c); const mv = MOVE[act] || bad('action'); const z = isUuid(id) ? (await c.query(`SELECT z.*, to_char(z.valid_until, 'YYYY-MM-DD') AS until FROM market.proof z WHERE z.proof_id = $1 FOR UPDATE`, [id])).rows[0] : null; if (!z) fail(404, 'proof_not_found'); const [from, to, min] = mv; if (!from.includes(z.status)) fail(409, 'wrong_status', { status: z.status });
  if (to === 'verified' && z.until && z.until < today()) fail(409, 'proof_expired'); const note = text(b.note, 'note', min, 500);
  await c.query('UPDATE market.proof SET status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now(), warned = NULL WHERE proof_id = $1', [id, to, note, by]); const K = KINDS[z.kind];
  const names = (await c.query('SELECT string_agg(p.name, \', \' ORDER BY p.name) AS n FROM market.proof_product y JOIN market.product p USING (product_id) WHERE y.proof_id = $1', [id])).rows[0].n; const say = { verified: [`หลักฐาน${K.th}ผ่านแล้ว`, `${names} ขึ้นตราแล้ว${z.until ? ` จนถึงวันหมดอายุ` : ''}`], rejected: [`หลักฐาน${K.th}ยังไม่ผ่าน`, `${names} — ${note}`], revoked: [`ถอดตรา${K.th}แล้ว`, `${names} — ${note}`] }[to];
  await WN.add(c, { org: z.org_id }, { kind: 'market_proof', id }, say[0], say[1].slice(0, 500), '/inputsupplier/market.html#proof');
  await M.log(c, { org: z.org_id, subject: 'proof', id, action: `team_${act}`, detail: { name: K.th, reason: note }, actor: `team:${by}` });
}
/** เตือนก่อนหมดอายุ 30 และ 7 วัน และวันที่หมดแล้ว */
async function warn(c) {
  if (!(await ready(c))) return 0; let n = 0;
  for (const d of [0, 7, 30]) {
    const rows = (await c.query(`UPDATE market.proof z SET warned = $1 WHERE z.status = 'verified' AND z.valid_until < ${TODAY} + $1::int AND (z.warned IS NULL OR z.warned > $1) RETURNING z.proof_id, z.org_id, z.kind, to_char(z.valid_until, 'DD/MM/') || (extract(year FROM z.valid_until) + 543)::int AS until`, [d])).rows; n += rows.length; // eslint-disable-line no-await-in-loop
    for (const r of rows) await WN.add(c, { org: r.org_id }, { kind: 'market_proof', id: r.proof_id }, d ? `หลักฐาน${KINDS[r.kind].th}จะหมดอายุภายใน ${d} วัน` : `หลักฐาน${KINDS[r.kind].th}หมดอายุแล้ว ตราถูกถอดอัตโนมัติ`, `ใช้ได้ถึง ${r.until} ส่งเอกสารใหม่ให้ตรวจได้ที่เมนูตรารับรองและที่มา`, '/inputsupplier/market.html#proof'); // eslint-disable-line no-await-in-loop
  }
  return n;
}
function start() { const { withSessionContext } = require('../db/pool'); require('./jobs').schedule('market-proof', 6 * 3600e3, () => withSessionContext('platform', null, warn), { firstDelayMs: 105e3 }); } // eslint-disable-line global-require

module.exports = { placeOf, KINDS, FILTERS, NEED_PERMIT, ready, isOpen, areaOpen, LIVE, HAS, CLAIMS, HEALTHY, FILTER, shown, forSeller, submit, withdraw, saveOrigin, teamView, setOpen, setArea, MOVE, decide, warn, start };
