/**
 * ห้องเย็นและร้านสมาชิก รอบ 1 (Smart Cold Storage LINE Commerce SDS v1.0 · CS01 CS02 CS04 · db/grant_market_store_cs1.sql)
 *   ร้าน       ask() เจ้าของขอเปิด → decide() ส่วนกลางเปิด ส่งกลับ หรือระงับ · รูปแบบมีผลเมื่อเปิดแล้ว
 *     private สมาชิกเท่านั้น · hybrid คนทั่วไปเห็นเฉพาะสินค้าที่เปิดสาธารณะ · public เห็นเหมือนตลาดเดิม
 *   การซ่อน    ทำที่ฐานข้อมูล: ราคา (market.price_set) อ่านได้เฉพาะผู้มีสิทธิ์ market.may_see() · สินค้าที่ไม่มีราคาไม่ขึ้นขาย ทุกหน้าและทุก API จึงซ่อนเหมือนกัน
 *     งานเบื้องหลังที่ทำแทนผู้ซื้อ (รอบส่งประจำ) ตรวจซ้ำด้วย gate()
 *   สมาชิก     join() ขอเข้าร่วม (มีหรือไม่มีลิงก์เชิญก็ได้) → รอร้านอนุมัติเสมอ → member() อนุมัติพร้อมกลุ่มราคาและที่มา · ระงับ = หยุดเห็นราคาทันที คำสั่งซื้อเดิมยังดูได้
 *   ลิงก์เชิญ  เก็บเฉพาะแฮช แสดงลิงก์เต็มครั้งเดียว มีวันหมดอายุ จำนวนใช้ และเพิกถอนได้ · ลิงก์ร้านและลิงก์สินค้าแยกจากลิงก์เชิญ
 *   ไม่อ่านแชต ไม่ดึงรายชื่อ และไม่ส่งข้อความเข้ากลุ่ม LINE · ร้านคัดลอกข้อความไปโพสต์เอง
 */
const crypto = require('crypto');
const M = require('./marketCore');
const WN = require('./workNotify');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, text, num, isUuid } = M;
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const newSlug = () => Array.from({ length: 8 }, () => ABC[crypto.randomInt(ABC.length)]).join(''); const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, ''); const urlOf = (slug) => `${site()}/store.html?s=${slug}`;
const MODES = ['private', 'hybrid', 'public']; const SOURCES = ['store_existing', 'store_direct'];
const CLOSED = `s.mode <> 'public' AND s.status NOT IN ('waiting', 'returned')`;
let on = false;
async function ready(c) { if (!on) on = (await c.query(`SELECT to_regclass('market.store_member') IS NOT NULL AS ok`)).rows[0].ok; return on; }
const isOpen = async (c) => (await ready(c)) && (await c.query('SELECT store_open AS ok FROM market.setting WHERE id = 1')).rows[0].ok;
const storeOf = async (c, org, lock = '') => ((await ready(c)) ? (await c.query(`SELECT * FROM market.store WHERE org_id = $1 ${lock}`, [org])).rows[0] : null) || null;
/** ร้านนี้ซ่อนราคาจากคนทั่วไปอยู่ไหม */
async function closed(c, org) { const s = await storeOf(c, org); return s && s.mode !== 'public' && !['waiting', 'returned'].includes(s.status) ? s : null; }

// ------------------------------------------------------------------ สิทธิ์ (ใช้จากส่วนอื่นของตลาด)
/** กลุ่มราคาที่ผู้ซื้อได้จากการเป็นสมาชิกร้าน → รหัสกลุ่มของชุดราคา */
async function groupsOf(c, buyer) {
  if (!buyer || !buyer.id || !(await ready(c))) return [];
  return (await c.query(`SELECT 'm:' || m.group_id AS g FROM market.store_member m JOIN market.store_group g USING (group_id) WHERE m.buyer_type = $1 AND m.buyer_id = $2 AND m.status = 'approved' AND g.active`, [buyer.type, buyer.id])).rows.map((r) => r.g);
}
/** สินค้าที่ผู้ซื้อรายนี้ไม่มีสิทธิ์ซื้อ · ตรวจด้วยตัวผู้ซื้อ ไม่ใช่ผู้เรียก เพราะงานเบื้องหลังเรียกในนามระบบ */
async function hidden(c, buyer, ids) {
  if (!ids.length || !(await ready(c))) return []; return (await c.query('SELECT x.id FROM unnest($1::uuid[]) x(id) WHERE NOT market.may_see(x.id, $2, $3)', [ids, buyer.type, buyer.id])).rows.map((r) => r.id);
}
/** ร้านสมาชิกแจ้งข่าวสินค้าได้เฉพาะสมาชิกที่เห็นสินค้านั้น · who = [{ type, id }] */
async function onlyAllowed(c, org, who, productId) { if (!who.length || !(await closed(c, org))) return who; const out = []; for (const w of who) if (!(await hidden(c, w, [productId])).length) out.push(w); return out; } // eslint-disable-line no-await-in-loop
/** ประกาศตู้ใช้ราคาหน้าตู้ซึ่งทุกคนเห็น ร้านสมาชิกยังใช้ไม่ได้ */
async function noTail(c, org) { if (await closed(c, org)) fail(409, 'store_no_tail'); }

// ------------------------------------------------------------------ ฝั่งร้าน
const BUYER = `CASE m.buyer_type WHEN 'organization' THEN (SELECT o.org_name FROM identity.organization o WHERE o.org_id = m.buyer_id) WHEN 'farmer' THEN (SELECT f.full_name FROM identity.farmer f WHERE f.farmer_id = m.buyer_id) ELSE (SELECT z.display_name FROM membership.member z WHERE z.member_id = m.buyer_id) END`;
const invites = async (c, me) => (await c.query(`SELECT i.invite_id, i.label, i.group_id, i.max_uses, i.uses, i.expires_at, i.revoked_at, i.created_at, i.revoked_at IS NULL AND i.expires_at > now() AND i.uses < i.max_uses AS live FROM market.store_invite i WHERE i.org_id = $1 ORDER BY i.created_at DESC LIMIT 50`, [me])).rows;
async function forSeller(c, me) {
  if (!(await ready(c))) return { ready: false, open: false }; const open = await isOpen(c); const s = await storeOf(c, me); if (!s) return { ready: true, open, store: null };
  const n = (await c.query(`SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE status = 'approved')::int AS approved, count(*) FILTER (WHERE status = 'suspended')::int AS suspended FROM market.store_member WHERE org_id = $1`, [me])).rows[0];
  const groups = (await c.query(`SELECT g.group_id, g.name, g.active, (SELECT count(*)::int FROM market.store_member m WHERE m.group_id = g.group_id AND m.status = 'approved') AS members, (SELECT count(DISTINCT q.product_id)::int FROM market.price_set q WHERE q.group_code = 'm:' || g.group_id AND q.status = 'active' AND q.valid @> now()) AS priced FROM market.store_group g WHERE g.org_id = $1 AND g.active ORDER BY g.created_at`, [me])).rows;
  const { requested_by: _r, decided_by: _d, ...pub } = s; return { ready: true, open, store: { ...pub, url: s.status === 'open' ? urlOf(s.slug) : null }, counts: n, groups, invites: await invites(c, me) };
}
const waiting = async (c, me) => ((await isOpen(c)) ? (await c.query(`SELECT count(*)::int AS n FROM market.store_member WHERE org_id = $1 AND status = 'pending'`, [me])).rows[0].n : 0);
async function ask(c, me, b, actor) {
  if (!(await isOpen(c))) fail(503, 'store_not_ready'); const mode = str(b.mode); if (!MODES.includes(mode)) bad('mode'); const intro = text(b.intro, 'intro', 0, 300); const s = await storeOf(c, me, 'FOR UPDATE'); if (s && s.status === 'blocked') fail(409, 'store_blocked', { reason: s.reason });
  if (mode !== 'public' && (await c.query(`SELECT 1 FROM market.tail WHERE org_id = $1 AND status IN ('open', 'arrived', 'selling') LIMIT 1`, [me])).rowCount) fail(409, 'store_tail_live');
  if (!s) for (let i = 0; ; i += 1) { const r = await c.query('INSERT INTO market.store (org_id, slug, mode, intro, requested_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (slug) DO NOTHING', [me, newSlug(), mode, intro, actor]); if (r.rowCount) break; if (i > 5) throw new Error('store_slug'); } // eslint-disable-line no-await-in-loop
  // ร้านที่เปิดแล้วเปลี่ยนรูปแบบเองได้ · ส่งกลับมาแก้ = ส่งตรวจใหม่
  else await c.query(`UPDATE market.store SET mode = $2, intro = $3, updated_at = now()${s.status === 'returned' ? `, status = 'waiting', reason = NULL, requested_at = now(), requested_by = $4` : ''} WHERE org_id = $1`, s.status === 'returned' ? [me, mode, intro, actor] : [me, mode, intro]);
  await M.log(c, { org: me, subject: 'shop', id: me, action: s ? 'store_saved' : 'store_asked', detail: { mode }, actor });
}
const mine = async (c, me) => (await storeOf(c, me, 'FOR UPDATE')) || fail(409, 'store_missing');
const groupOf = async (c, me, id, field = 'group_id') => (isUuid(id) ? (await c.query('SELECT * FROM market.store_group WHERE group_id = $1 AND org_id = $2 AND active', [id, me])).rows[0] : null) || bad(field);
async function addGroup(c, me, b, actor) {
  await mine(c, me); const name = text(b.name, 'name', 1, 60); if ((await c.query('SELECT count(*)::int AS n FROM market.store_group WHERE org_id = $1 AND active', [me])).rows[0].n >= 20) fail(409, 'group_limit', { max: 20 }); if ((await c.query('SELECT 1 FROM market.store_group WHERE org_id = $1 AND active AND lower(name) = lower($2)', [me, name])).rowCount) fail(409, 'group_exists');
  await c.query('INSERT INTO market.store_group (org_id, name) VALUES ($1, $2)', [me, name]); await M.log(c, { org: me, subject: 'shop', id: me, action: 'store_group', detail: { name }, actor });
}
async function editGroup(c, me, id, b, actor) {
  await mine(c, me); const g = await groupOf(c, me, id); if (b.close === true) { if ((await c.query(`SELECT 1 FROM market.store_member WHERE group_id = $1 AND status IN ('approved', 'suspended') LIMIT 1`, [id])).rowCount) fail(409, 'group_has_members'); if ((await c.query('SELECT 1 FROM market.product WHERE org_id = $1 AND $2 = ANY (shelf_groups) LIMIT 1', [me, id])).rowCount) fail(409, 'group_has_products'); await c.query('UPDATE market.store_group SET active = false WHERE group_id = $1', [id]); await c.query(`UPDATE market.price_set SET status = 'cancelled' WHERE group_code = $1 AND status = 'active'`, [`m:${id}`]); } else {
    const name = text(b.name, 'name', 1, 60); if ((await c.query('SELECT 1 FROM market.store_group WHERE org_id = $1 AND active AND lower(name) = lower($2) AND group_id <> $3', [me, name, id])).rowCount) fail(409, 'group_exists'); await c.query('UPDATE market.store_group SET name = $2 WHERE group_id = $1', [id, name]); }
  await M.log(c, { org: me, subject: 'shop', id: me, action: b.close === true ? 'store_group_off' : 'store_group', detail: { name: g.name }, actor });
}
async function invite(c, me, b, actor) {
  const s = await mine(c, me); if (s.status !== 'open') fail(409, 'store_not_open'); const days = num(b.days ?? 7, 'days', { min: 1, max: 90, dp: 0 }); const uses = num(b.max_uses ?? 100, 'max_uses', { min: 1, max: 5000, dp: 0 }); const g = str(b.group_id) ? await groupOf(c, me, str(b.group_id)) : null; if ((await invites(c, me)).filter((i) => i.live).length >= 20) fail(409, 'invite_limit', { max: 20 });
  const token = crypto.randomBytes(18).toString('base64url'); await c.query('INSERT INTO market.store_invite (org_id, token_hash, label, group_id, max_uses, expires_at, created_by) VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6), $7)', [me, hash(token), text(b.label, 'label', 0, 80), g && g.group_id, uses, days, actor]);
  await M.log(c, { org: me, subject: 'shop', id: me, action: 'store_invite', detail: { days, uses }, actor }); return `${urlOf(s.slug)}&i=${token}`;
}
async function revoke(c, me, id, actor) { if (!isUuid(id) || !(await c.query('UPDATE market.store_invite SET revoked_at = now() WHERE invite_id = $1 AND org_id = $2 AND revoked_at IS NULL', [id, me])).rowCount) fail(404, 'invite_not_found'); await M.log(c, { org: me, subject: 'shop', id: me, action: 'store_invite_off', actor }); }
async function members(c, me, q) {
  if (!(await storeOf(c, me))) return { members: [], total: 0 }; const st = str(q.status); const w = str(q.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'); const page = Math.min(Math.max(Number.parseInt(q.page, 10) || 1, 1), 1000);
  const rows = (await c.query(`SELECT * FROM (SELECT m.member_id, m.buyer_type, ${BUYER} AS name, m.status, m.group_id, m.customer_code, m.note, m.source, m.source_note, m.reason, to_jsonb(m)->'min_days' AS min_days, m.version, m.requested_at, m.decided_at, m.invite_id IS NOT NULL AS invited, i.label AS invite_label, i.group_id AS invite_group, z.n AS orders, z.first_at, z.last_at FROM market.store_member m LEFT JOIN market.store_invite i USING (invite_id)
       LEFT JOIN LATERAL (SELECT count(*)::int AS n, min(s.created_at) AS first_at, max(s.created_at) AS last_at FROM market.sale s WHERE s.seller_org_id = m.org_id AND s.buyer_type = m.buyer_type AND s.buyer_id = m.buyer_id AND s.status IN ('confirmed', 'completed')) z ON true WHERE m.org_id = $1 AND ($2 = '' OR m.status = $2)) x
     WHERE $3 = '' OR name ILIKE '%' || $3 || '%' OR customer_code ILIKE '%' || $3 || '%' ORDER BY (status <> 'pending'), requested_at DESC LIMIT 50 OFFSET $4`, [me, st, w, (page - 1) * 50])).rows;
  return { members: rows, page, size: 50 };
}
const TOLD = { approve: ['ร้านอนุมัติแล้ว เห็นราคาสมาชิกได้เลย', 'เปิดร้านดูสินค้าและสั่งซื้อได้'], reject: ['ร้านยังไม่อนุมัติคำขอเข้าร่วม', ''], suspend: ['ร้านระงับสิทธิ์ราคาสมาชิก', 'คำสั่งซื้อเดิมยังดูได้ตามปกติ'], restore: ['ร้านคืนสิทธิ์ราคาสมาชิกแล้ว', ''] };
/** ร้านตัดสินคำขอ · action: approve { group_id?, customer_code?, source } | reject { reason } | suspend { reason } | restore | edit { group_id?, customer_code? } · version กันสองคนแก้ทับกัน */
async function member(c, me, id, b, actor) {
  const s = await mine(c, me); const m = isUuid(id) ? (await c.query('SELECT * FROM market.store_member WHERE member_id = $1 AND org_id = $2 FOR UPDATE', [id, me])).rows[0] : null; if (!m) fail(404, 'member_not_found'); if (Number(b.version) !== m.version) fail(409, 'version_changed', { version: m.version }); const act = str(b.action);
  const from = { approve: ['pending', 'rejected'], reject: ['pending'], suspend: ['approved'], restore: ['suspended'], edit: ['approved', 'suspended'] }[act] || bad('action'); if (!from.includes(m.status)) fail(409, 'wrong_status', { status: m.status });
  const group = b.group_id === undefined ? m.group_id : str(b.group_id) ? (await groupOf(c, me, str(b.group_id))).group_id : null; const code = b.customer_code === undefined ? m.customer_code : text(b.customer_code, 'customer_code', 0, 40); const reason = ['reject', 'suspend'].includes(act) ? text(b.reason, 'reason', 3, 300) : null;
  // ที่มาบันทึกครั้งแรกครั้งเดียว คลิกลิงก์ใหม่หรือย้ายกลุ่มไม่เปลี่ยน
  let source = m.source; if (act === 'approve' && !source) { source = str(b.source); if (!SOURCES.includes(source)) bad('source'); if (source === 'store_existing' && !code && !(await c.query(`SELECT 1 FROM market.sale WHERE seller_org_id = $1 AND buyer_type = $2 AND buyer_id = $3 AND status IN ('confirmed', 'completed') AND created_at < $4 LIMIT 1`, [me, m.buyer_type, m.buyer_id, s.requested_at])).rowCount) fail(400, 'source_proof'); }
  const days = b.min_days === undefined || !(await require('./storePick').ready(c)) ? undefined : num(b.min_days, 'min_days', { min: 1, max: 730, dp: 0, required: false }); if (days !== undefined) await c.query('UPDATE market.store_member SET min_days = $2 WHERE member_id = $1', [id, days]); // อายุคงเหลือขั้นต่ำ ณ วันส่ง // eslint-disable-line global-require
  const to = { approve: 'approved', reject: 'rejected', suspend: 'suspended', restore: 'approved' }[act] || m.status;
  await c.query('UPDATE market.store_member SET status = $2, group_id = $3, customer_code = $4, reason = $5, source = $6, version = version + 1, decided_by = $7, decided_at = now(), updated_at = now(), want = CASE WHEN $8 THEN NULL ELSE want END WHERE member_id = $1', [id, to, group, code, act === 'edit' ? m.reason : reason, source, actor, act === 'approve']);
  await M.log(c, { org: me, subject: 'shop', id: me, action: `member_${act}`, detail: { member: id, ...(reason ? { reason } : {}), group: group || undefined, source: act === 'approve' ? source : undefined }, actor });
  if (TOLD[act]) await WN.add(c, WN.who(m.buyer_type, m.buyer_id), { kind: 'store_member', id }, `${TOLD[act][0]}`, `${(await c.query('SELECT org_name FROM identity.organization WHERE org_id = $1', [me])).rows[0].org_name}${reason ? ` — ${reason}` : TOLD[act][1] ? ` ${TOLD[act][1]}` : ''}`.slice(0, 500), act === 'approve' && m.want ? `/market.html#p=${m.want}` : `/market.html#store=${s.slug}`);
}
/** เลือกว่าสินค้าไหนเปิดสาธารณะ และกลุ่มไหนเห็น (ใช้กับร้านแบบผสม · กลุ่มใช้ได้ทั้งส่วนตัวและผสม) */
async function shelf(c, me, b, actor) {
  await mine(c, me); const ids = Array.isArray(b.product_ids) ? [...new Set(b.product_ids.map(str))] : []; if (!ids.length || ids.length > 300 || ids.some((i) => !isUuid(i))) bad('product_ids'); const to = str(b.shelf); if (!['all', 'members'].includes(to)) bad('shelf'); const gs = Array.isArray(b.group_ids) ? [...new Set(b.group_ids.map(str))] : []; for (const g of gs) await groupOf(c, me, g, 'group_ids'); // eslint-disable-line no-await-in-loop
  const n = (await c.query(`UPDATE market.product SET shelf = $3, shelf_groups = $4, updated_at = now() WHERE product_id = ANY($1::uuid[]) AND org_id = $2 AND status <> 'archived'`, [ids, me, to, to === 'members' && gs.length ? gs : null])).rowCount; if (n !== ids.length) bad('product_ids'); await M.log(c, { org: me, subject: 'shop', id: me, action: 'store_shelf', detail: { count: n, shelf: to }, actor });
}
const products = async (c, me) => (await c.query(`SELECT p.product_id, p.sku, p.name, p.unit, p.photo_url, p.status, p.shelf, p.shelf_groups, (SELECT json_object_agg(x.k, x.v) FROM (SELECT COALESCE(q.group_code, 'general') AS k, min(t.unit_price)::float8 AS v FROM market.price_set q JOIN LATERAL (SELECT unit_price FROM market.price_tier z WHERE z.price_set_id = q.price_set_id ORDER BY min_qty LIMIT 1) t ON true WHERE q.product_id = p.product_id AND q.status = 'active' AND q.valid @> now() AND q.audience IN ('general', 'group') GROUP BY 1) x) AS prices
   FROM market.product p WHERE p.org_id = $1 AND p.status IN ('active', 'paused') ORDER BY p.name LIMIT 500`, [me])).rows;

// ------------------------------------------------------------------ ฝั่งผู้ซื้อ
const slugOf = (v) => { const s = str(v).toUpperCase(); if (!/^[A-HJ-NP-Z2-9]{8}$/.test(s)) fail(404, 'store_not_found'); return s; };
const HEAD = `SELECT s.org_id, s.slug, s.mode, s.intro, s.status, o.org_name AS name, o.region_code, (SELECT z.kind FROM market.shop_profile z WHERE z.org_id = s.org_id) AS kind, (SELECT json_agg(json_build_object('name', b.name, 'address', b.address, 'province_code', b.province_code, 'phone', b.contact_phone, 'open_from', to_char(b.open_from, 'HH24:MI'), 'open_to', to_char(b.open_to, 'HH24:MI'), 'lat', b.lat::float8, 'lng', b.lng::float8) ORDER BY b.branch_code) FROM market.branch b WHERE b.org_id = s.org_id AND b.kind = 'shop' AND b.status = 'active') AS branches
   FROM market.store s JOIN identity.organization o USING (org_id) WHERE s.slug = $1 AND o.kyb_status = 'Verified'`;
async function find(c, slug) { const key = slugOf(slug); const s = (await isOpen(c)) ? (await c.query(HEAD, [key])).rows[0] : null; if (!s || ['waiting', 'returned'].includes(s.status)) fail(404, 'store_not_found'); return s; }
/** ข้อมูลที่ใครเปิดลิงก์ก็เห็น · ร้านส่วนตัวเห็นชื่อร้านกับปุ่มขอเข้าร่วมเท่านั้น */
const head = (s) => ({ slug: s.slug, name: s.name, mode: s.mode, state: s.status === 'blocked' ? 'blocked' : 'open', ...(s.mode === 'private' ? {} : { intro: s.intro, branches: (s.branches || []).map(({ province_code: p, ...b }) => ({ ...b, province: TH_PROVINCE_NAME[p] })) }) });
async function inviteOf(c, s, token, lock = '') { const t = str(token); return /^[\w-]{24}$/.test(t) ? (await c.query(`SELECT * FROM market.store_invite WHERE token_hash = $1 AND org_id = $2 AND revoked_at IS NULL AND expires_at > now() AND uses < max_uses ${lock}`, [hash(t), s.org_id])).rows[0] || null : null; }
/** สินค้าที่คนทั่วไปเห็น พร้อมราคาทั่วไป · เรียกโดยไม่มีตัวตน ฐานข้อมูลจึงซ่อนของสมาชิกให้เอง */
async function openGoods(c, org) {
  const rows = (await c.query(`SELECT p.product_id, b.branch_id, p.name, p.unit, p.photo_url, pb.min_qty::float8 AS min_qty, market.available(p.product_id, b.branch_id)::float8 AS available FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = p.org_id
     WHERE p.org_id = $1 AND p.fuel_type IS NULL AND NOT procurement.is_demo_org(o.org_id) AND market.may_see(p.product_id, NULL, NULL) AND (SELECT count(*) FROM unnest(${M.BLOCK_SQL}) w WHERE w <> 'out_of_stock') = 0 ORDER BY (market.available(p.product_id, b.branch_id) <= 0), p.name LIMIT 80`, [org])).rows; const out = [];
  for (const r of rows) { const n = await M.priceFor(c, { productId: r.product_id, branchId: r.branch_id, qty: r.min_qty }); if (n) out.push({ ...r, price: n.unit_price }); } return out; // eslint-disable-line no-await-in-loop
}
async function page(c, slug, token) { const s = await find(c, slug); return { ...head(s), invite: str(token) ? Boolean(await inviteOf(c, s, token)) : null, ...(s.mode !== 'private' && s.status === 'open' ? { products: await openGoods(c, s.org_id) } : {}) }; }
const mineAt = async (c, me, org) => (await c.query('SELECT member_id, status, reason, requested_at, group_id FROM market.store_member WHERE org_id = $1 AND buyer_type = $2 AND buyer_id = $3', [org, me.type, me.id])).rows[0] || null;
async function state(c, me, slug) {
  const s = await find(c, slug); const own = me.type === 'organization' && me.id === s.org_id; const m = own ? null : await mineAt(c, me, s.org_id); const inside = own || (m && m.status === 'approved') || s.mode !== 'private';
  return { ...head(inside ? { ...s, mode: s.mode === 'private' ? 'open' : s.mode } : s), mode: s.mode, own, member: m && { status: m.status, reason: m.reason, requested_at: m.requested_at }, inside: Boolean(inside) };
}
async function join(c, me, slug, b) {
  const s = await find(c, slug); if (s.status !== 'open') fail(409, 'store_blocked'); if (me.type === 'organization' && me.id === s.org_id) fail(409, 'own_store'); const old = (await c.query('SELECT * FROM market.store_member WHERE org_id = $1 AND buyer_type = $2 AND buyer_id = $3 FOR UPDATE', [s.org_id, me.type, me.id])).rows[0]; if (old && ['approved', 'pending'].includes(old.status)) return state(c, me, slug); if (old && old.status === 'suspended') fail(409, 'member_suspended');
  const code = text(b.customer_code, 'customer_code', 0, 40); const note = text(b.note, 'note', 0, 300); const want = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(str(b.want)) ? str(b.want) : null; if (old && Date.now() - new Date(old.decided_at) < 24 * 3600e3) fail(409, 'join_wait', { hours: 24 });
  const i = str(b.token) ? (await inviteOf(c, s, b.token, 'FOR UPDATE')) || fail(409, 'invite_expired') : null; if (i) await c.query('UPDATE market.store_invite SET uses = uses + 1 WHERE invite_id = $1', [i.invite_id]);
  if ((await c.query(`SELECT count(*)::int AS n FROM market.store_member WHERE buyer_type = $1 AND buyer_id = $2 AND status = 'pending'`, [me.type, me.id])).rows[0].n >= 20) fail(409, 'join_limit', { max: 20 });
  await c.query(`INSERT INTO market.store_member (org_id, buyer_type, buyer_id, customer_code, note, want, invite_id) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (org_id, buyer_type, buyer_id) DO UPDATE SET status = 'pending', customer_code = COALESCE(excluded.customer_code, market.store_member.customer_code), note = excluded.note, want = excluded.want, invite_id = COALESCE(market.store_member.invite_id, excluded.invite_id), reason = NULL, requested_at = now(), version = market.store_member.version + 1, updated_at = now()`, [s.org_id, me.type, me.id, code, note, want, i && i.invite_id]);
  await WN.add(c, { org: s.org_id }, { kind: 'store_member', id: (await mineAt(c, me, s.org_id)).member_id }, 'มีลูกค้าขอเข้าร้าน', `${me.name}${code ? ` แจ้งรหัสลูกค้า ${code}` : ''}`.slice(0, 500), '/inputsupplier/market.html#store'); return state(c, me, slug);
}
/** ร้านที่ฉันเป็นสมาชิกหรือขอไว้ */
async function myStores(c, me) { if (!(await isOpen(c))) return []; return (await c.query(`SELECT s.slug, o.org_name AS name, m.status, s.mode FROM market.store_member m JOIN market.store s USING (org_id) JOIN identity.organization o USING (org_id) WHERE m.buyer_type = $1 AND m.buyer_id = $2 AND m.status IN ('approved', 'pending') AND s.status = 'open' ORDER BY (m.status <> 'approved'), o.org_name LIMIT 100`, [me.type, me.id])).rows; }
/** org ของร้านสำหรับกรองรายการสินค้า */
const orgOf = async (c, slug) => (await find(c, slug)).org_id;

// ------------------------------------------------------------------ ส่วนกลาง (เห็นจำนวน ไม่เห็นรายชื่อลูกค้าของร้าน)
async function board(c) {
  if (!(await ready(c))) return { ready: false };
  const rows = (await c.query(`SELECT s.org_id, s.slug, s.mode, s.intro, s.status, s.reason, s.requested_at, s.decided_by, s.decided_at, o.org_name AS name, o.region_code, o.kyb_status = 'Verified' AS sells, (SELECT z.kind FROM market.shop_profile z WHERE z.org_id = s.org_id) AS kind, (SELECT count(*)::int FROM market.store_member m WHERE m.org_id = s.org_id AND m.status = 'approved') AS members, (SELECT count(*)::int FROM market.product p WHERE p.org_id = s.org_id AND p.status = 'active') AS products,
     (SELECT json_agg(json_build_object('name', b.name, 'address', b.address, 'phone', b.contact_phone, 'lat', b.lat, 'lng', b.lng) ORDER BY b.branch_code) FROM market.branch b WHERE b.org_id = s.org_id AND b.kind = 'shop' AND b.status <> 'closed') AS branches FROM market.store s JOIN identity.organization o USING (org_id) ORDER BY (s.status <> 'waiting'), s.requested_at DESC LIMIT 500`)).rows;
  return { ready: true, open: await isOpen(c), rows: rows.map((r) => ({ ...r, province: TH_PROVINCE_NAME[r.region_code] || '' })) };
}
async function saveSetting(c, b) { if (!(await ready(c))) fail(503, 'store_not_ready'); if (typeof b.open !== 'boolean') bad('open'); await c.query('UPDATE market.setting SET store_open = $1 WHERE id = 1', [b.open]); }
async function decide(c, id, b, actor) {
  const to = str(b.status); if (!['open', 'returned', 'blocked'].includes(to)) bad('status'); const s = isUuid(str(id)) ? await storeOf(c, id, 'FOR UPDATE') : null; if (!s) fail(404, 'store_not_found'); if (!{ open: ['waiting', 'blocked'], returned: ['waiting'], blocked: ['waiting', 'open', 'returned'] }[to].includes(s.status)) fail(409, 'wrong_status', { status: s.status }); const reason = to === 'open' ? null : text(b.reason, 'reason', 3, 300);
  if (to === 'open' && s.mode !== 'public' && (await c.query(`SELECT 1 FROM market.tail WHERE org_id = $1 AND status IN ('open', 'arrived', 'selling') LIMIT 1`, [id])).rowCount) fail(409, 'store_tail_live');
  await c.query('UPDATE market.store SET status = $2, reason = $3, decided_by = $4, decided_at = now(), updated_at = now() WHERE org_id = $1', [id, to, reason, actor]); await M.log(c, { org: id, subject: 'shop', id, action: `store_${to}`, detail: reason ? { reason } : {}, actor });
  await WN.add(c, { org: id }, { kind: 'store_page', id }, { open: 'ร้านสมาชิกเปิดแล้ว', returned: 'ร้านสมาชิกต้องแก้ไข', blocked: 'ร้านสมาชิกถูกระงับ' }[to], to === 'open' ? 'คัดลอกลิงก์ร้านไปโพสต์ในกลุ่ม LINE ได้เลย' : reason, '/inputsupplier/market.html#store');
}
module.exports = { waiting, ready, isOpen, closed, groupsOf, hidden, onlyAllowed, noTail, forSeller, ask, addGroup, editGroup, invite, revoke, members, member, shelf, products, page, state, join, myStores, orgOf, board, saveSetting, decide, CLOSED, urlOf };
