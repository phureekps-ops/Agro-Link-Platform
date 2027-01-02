/**
 * แผงค้าอัจฉริยะ รอบ 1 (Smart Stall SDS v1.0 · db/grant_market_smart_stall_ss1.sql)
 *   หน้าร้านจาก QR   ask() ร้านส่งตรวจ → decide() ส่วนกลางเปิด ส่งกลับ หรือระงับ → page(slug) ใครก็เปิดดูได้โดยไม่ต้องเข้าสู่ระบบ · รหัสใน QR ไม่เปลี่ยนตลอดอายุแผง
 *     ร้านปิดหรือถูกระงับ = ดูได้แต่สั่งใหม่ไม่ได้ คำสั่งซื้อเดิมติดตามได้ตามปกติ · ราคาบนหน้านี้คือราคาทั่วไป ราคาของแต่ละบัญชีคิดตอนสั่งซื้อเหมือนเดิม
 *   ของเข้าใหม่      NEW_IN = เวลาที่รับของเข้าล่าสุด (แก้ชื่อ รูป หรือราคาไม่เริ่มนับใหม่) · สินค้าใหม่ของร้าน = วันที่เพิ่มสินค้าครั้งแรก
 *   ติดตามแผง        follow() · tellNew() แจ้งครั้งเดียวต่อคนต่อล็อต เฉพาะผู้ที่กดรับแจ้ง · tellFlash() นาทีทองที่เปิดให้ผู้ซื้อทุกคน
 *   สวิตช์           market.setting.stall_open เริ่มที่ปิด · ยังไม่รัน SQL = ทุกอย่างเหมือนเดิม
 */
const crypto = require('crypto');
const M = require('./marketCore');
const SH = require('./marketShow');
const PP = require('./promptpay');
const WN = require('./workNotify');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, text, num, isUuid } = M;
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const newSlug = () => Array.from({ length: 7 }, () => ABC[crypto.randomInt(ABC.length)]).join('');
const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, ''); const baht = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const ST = () => require('./store'); // eslint-disable-line global-require
const SO = () => require('./stallOrder'); // eslint-disable-line global-require
const PR = () => require('./stallPromo'); // eslint-disable-line global-require
const LV = () => require('./stallLive'); // eslint-disable-line global-require
const TELL = { stall: 3, person: 5, each: 300 }; const DAY = `(date_trunc('day', now() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok')`;
let on = false;
async function ready(c) { if (!on) on = (await c.query(`SELECT to_regclass('market.stall_told') IS NOT NULL AS ok`)).rows[0].ok; return on; }
const setting = async (c) => (await c.query('SELECT stall_open AS open, stall_new_hours::int AS new_hours FROM market.setting WHERE id = 1')).rows[0];
let five = false;
/** รัน ss5 แล้ว = ร้านเลือกขึ้นแผนที่ตลาด และผู้ติดตามเลือกรับแจ้งคูปองได้ (ความยินยอมแยกจากของเข้าใหม่และนาทีทอง) */
async function mapReady(c) { if (!five) five = (await c.query(`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'market' AND table_name = 'stall_page' AND column_name = 'on_map') AND to_regclass('provincial.wholesale_stall') IS NOT NULL AS ok`)).rows[0].ok; return five; }
const couponsOn = async (c) => (await mapReady(c)) && (await PR().isOpen(c));
const isOpen = async (c) => (await ready(c)) && (await setting(c)).open;
const clock = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** เวลาที่รับของเข้าล่าสุดของสินค้า p ที่สาขา b ซึ่งยังมีของขาย */
const NEW_IN = `(SELECT max(v.created_at) FROM market.stock_move v JOIN market.lot l USING (lot_id) WHERE l.product_id = p.product_id AND l.branch_id = b.branch_id AND v.kind IN ('receive', 'tail_in') AND l.on_hand > 0 AND l.status <> 'hold')`;
/** ช่องป้ายสำหรับรายการสินค้า · ปิดสวิตช์ = ไม่มีป้าย */
async function badge(c) { if (!(await isOpen(c))) return null; const h = (await setting(c)).new_hours; return { hours: h, sql: `(market.available(p.product_id, b.branch_id) > 0 AND ${NEW_IN} > now() - interval '${h} hours')`, first: `(p.created_at > now() - interval '${h} hours')` }; }

// ------------------------------------------------------------------ เวลาเปิดร้าน
/** เปิดอยู่ไหม และเปิดครั้งถัดไปเมื่อไร · ร้านที่เปิดข้ามคืน (22:00–06:00) นับวันเปิดเป็นวันที่เริ่ม */
function hours(b, offs, now = new Date()) {
  const th = new Date(now.getTime() + 7 * 3600e3); const iso = (d) => d.toISOString().slice(0, 10); const day = (n) => new Date(Date.UTC(th.getUTCFullYear(), th.getUTCMonth(), th.getUTCDate() + n)); const works = (n) => b.open_days.includes(day(n).getUTCDay()) && !offs.includes(iso(day(n))); if (b.status !== 'active') return { open: false, next: null }; if (!b.open_from) { if (works(0)) return { open: true, next: null }; }
  const at = (n, hm) => new Date(`${iso(day(n))}T${hm}:00+07:00`); const from = b.open_from || '00:00'; const to = b.open_to || '24:00'; const span = (n) => [at(n, from), b.open_from ? new Date(+at(n, to) + (to <= from ? 864e5 : 0)) : at(n + 1, '00:00')];
  for (const n of [-1, 0]) if (works(n)) { const [s, e] = span(n); if (now >= s && now < e) return { open: true, until: e, next: null }; } for (let n = 0; n < 15; n += 1) if (works(n)) { const [s] = span(n); if (s > now) return { open: false, next: s }; } return { open: false, next: null };
}

// ------------------------------------------------------------------ ฝั่งร้าน
const PLACE = `(SELECT jsonb_build_object('market', w.market_name, 'building', w.building, 'stall_no', w.stall_no, 'group', w.product_group) FROM provincial.wholesale_stall w WHERE w.branch_id = b.branch_id)`;
const urlOf = (slug) => `${site()}/stall.html?s=${slug}`;
async function forSeller(c, me, x) {
  if (!(await ready(c))) return { ready: false, branches: [] };
  const rows = (await c.query(`SELECT b.branch_id, b.name, b.address, b.province_code, b.contact_phone, b.status AS branch_status, to_char(b.open_from, 'HH24:MI') AS open_from, to_char(b.open_to, 'HH24:MI') AS open_to, ${PLACE} AS place, g.slug, g.status, g.visible, (to_jsonb(g)->>'on_map')::boolean AS on_map, g.reason, g.requested_at, (SELECT count(*)::int FROM market.stall_follow f WHERE f.branch_id = b.branch_id) AS followers, (SELECT count(*)::int FROM market.stall_follow f WHERE f.branch_id = b.branch_id AND f.notify) AS notified
     FROM market.branch b LEFT JOIN market.stall_page g USING (branch_id) WHERE b.org_id = $1 AND b.kind = 'shop' AND b.status <> 'closed' AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) ORDER BY b.branch_code`, [me, x.branches])).rows;
  const plus = (await SO().ready(c)) ? await SO().setting(c) : null; if (plus && plus.open) for (const r of rows) r.rule = await SO().ruleOf(c, r.branch_id); // eslint-disable-line no-await-in-loop
  return { ready: true, open: (await setting(c)).open, order: plus && plus.open ? plus : null, branches: rows.map((r) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code], url: r.slug && r.status === 'open' ? urlOf(r.slug) : null, qr: r.slug && r.status === 'open' ? PP.svg(urlOf(r.slug)) : null })) };
}
async function ask(c, me, branch, actor) {
  if (!(await isOpen(c))) fail(503, 'stall_not_ready'); if (branch.status !== 'active') fail(409, 'branch_not_active'); const place = (await c.query(`SELECT market_name, stall_no FROM provincial.wholesale_stall WHERE branch_id = $1`, [branch.branch_id])).rows[0]; if (!place) fail(409, 'stall_place_missing');
  const g = (await c.query('SELECT * FROM market.stall_page WHERE branch_id = $1 FOR UPDATE', [branch.branch_id])).rows[0]; if (g && g.status === 'blocked') fail(409, 'stall_blocked', { reason: g.reason }); if (g && g.status !== 'returned') return;
  if (g) await c.query(`UPDATE market.stall_page SET status = 'waiting', reason = NULL, requested_by = $2, requested_at = now(), decided_by = NULL, decided_at = NULL, updated_at = now() WHERE branch_id = $1`, [branch.branch_id, actor]);
  else for (let i = 0; ; i += 1) { const r = await c.query(`INSERT INTO market.stall_page (branch_id, org_id, slug, requested_by) VALUES ($1, $2, $3, $4) ON CONFLICT (slug) DO NOTHING`, [branch.branch_id, me, newSlug(), actor]); if (r.rowCount) break; if (i > 5) throw new Error('stall_slug'); } // eslint-disable-line no-await-in-loop
  await M.log(c, { org: me, branch: branch.branch_id, subject: 'branch', id: branch.branch_id, action: 'stall_asked', detail: { name: branch.name }, actor });
}
async function show(c, me, branch, visible, actor) {
  if (typeof visible !== 'boolean') bad('visible'); if (!(await ready(c)) || !(await c.query(`UPDATE market.stall_page SET visible = $2, updated_at = now() WHERE branch_id = $1 AND status = 'open'`, [branch.branch_id, visible])).rowCount) fail(409, 'stall_not_open'); await M.log(c, { org: me, branch: branch.branch_id, subject: 'branch', id: branch.branch_id, action: visible ? 'stall_shown' : 'stall_hidden', detail: { name: branch.name }, actor });
}
/** ร้านยอมหรือเลิกให้ลูกค้าเจอแผงในแผนที่ตลาด (lib/stallMap.js) */
async function putOnMap(c, me, branch, yes, actor) {
  if (typeof yes !== 'boolean') bad('on_map'); if (!(await mapReady(c))) fail(503, 'stall_not_ready'); if (!(await c.query(`UPDATE market.stall_page SET on_map = $2, updated_at = now() WHERE branch_id = $1 AND status = 'open'`, [branch.branch_id, yes])).rowCount) fail(409, 'stall_not_open'); await M.log(c, { org: me, branch: branch.branch_id, subject: 'branch', id: branch.branch_id, action: yes ? 'stall_map_on' : 'stall_map_off', detail: { name: branch.name }, actor });
}

// ------------------------------------------------------------------ หน้าสาธารณะ
const slugOf = (v) => { const s = str(v).toUpperCase(); if (!/^[A-HJ-NP-Z2-9]{7}$/.test(s)) fail(404, 'stall_not_found'); return s; };
const FROM = `market.stall_page g JOIN market.branch b USING (branch_id) JOIN identity.organization o ON o.org_id = b.org_id`;
/** ร้านยังขายได้ในระบบ: ยืนยันกิจการแล้ว · บัญชีตัวอย่างไม่ขึ้นหน้าสาธารณะ */
const SELLS = `o.kyb_status = 'Verified' AND EXISTS (SELECT 1 FROM identity.organization_role r WHERE r.org_id = o.org_id AND r.role_type = 'InputSupplier' AND r.status = 'Verified') AND NOT procurement.is_demo_org(o.org_id)`;
async function page(c, slug) {
  const key = slugOf(slug); if (!(await isOpen(c))) fail(404, 'stall_not_found');
  const b = (await c.query(`SELECT g.status AS page_status, g.visible, (to_jsonb(g)->>'on_map')::boolean AS on_map, g.slug, b.branch_id, b.org_id, b.name, b.address, b.province_code, b.contact_phone, b.status, b.open_days, to_char(b.open_from, 'HH24:MI') AS open_from, to_char(b.open_to, 'HH24:MI') AS open_to, b.lat::float8 AS lat, b.lng::float8 AS lng, ${PLACE} AS place, o.org_name AS seller, ${SELLS} AS sells, (SELECT array_agg(d.off_date::text) FROM market.day_off d WHERE d.branch_id = b.branch_id AND d.off_date >= (now() AT TIME ZONE 'Asia/Bangkok')::date - 1) AS offs FROM ${FROM} WHERE g.slug = $1`, [key])).rows[0];
  if (!b || ['waiting', 'returned'].includes(b.page_status)) fail(404, 'stall_not_found'); const head = { slug: b.slug, name: b.name, seller: b.seller, place: b.place, province: TH_PROVINCE_NAME[b.province_code], server_time: new Date() };
  if (b.page_status === 'blocked' || !b.sells) return { ...head, state: 'blocked', products: [] }; if (!b.visible || b.status !== 'active') return { ...head, state: 'hidden', products: [] };
  const shop = await ST().closed(c, b.org_id); if (shop && shop.mode === 'private') return { ...head, state: 'members', store: shop.slug, products: [] };
  const t = hours(b, b.offs || []); const s = await setting(c); const rows = (await c.query(`SELECT p.product_id, b.branch_id, p.name, p.unit, p.photo_url, p.category_code, k.name_th AS category_name, pb.min_qty::float8 AS min_qty, pb.step_qty::float8 AS step_qty, p.weight_kg::float8 AS weight_kg, p.net_kg::float8 AS net_kg, market.available(p.product_id, b.branch_id)::float8 AS available, ${NEW_IN} AS came_at, ${await SO().stopCol(c)} AS sell_until, p.created_at > now() - make_interval(hours => $2) AS first_time
     FROM market.product_branch pb JOIN market.product p USING (product_id) JOIN market.branch b ON b.branch_id = pb.branch_id JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = p.org_id
    WHERE pb.branch_id = $1 AND p.fuel_type IS NULL AND (SELECT count(*) FROM unnest(${M.BLOCK_SQL}) w WHERE w <> 'out_of_stock') = 0 ORDER BY (market.available(p.product_id, b.branch_id) <= 0), came_at DESC NULLS LAST, p.name LIMIT 80`, [b.branch_id, s.new_hours])).rows;
  const flash = new Map((await require('./marketFlash').forStall(c, b.branch_id)).map((f) => [f.product_id, f])); const products = []; const PR = require('./stallPromo'); const cut = await PR.downs(c, rows); // eslint-disable-line global-require
  for (const r of rows) {
    /* eslint-disable no-await-in-loop */
    const n = await M.priceFor(c, { productId: r.product_id, branchId: r.branch_id, qty: r.min_qty }); if (!n) continue; // eslint-disable-line no-continue
    const more = n.next_tier_min_qty ? await M.priceFor(c, { productId: r.product_id, branchId: r.branch_id, qty: n.next_tier_min_qty }) : null; const facts = await SH.factsOf(c, r.product_id, r.branch_id); const kg = (facts && facts.net_kg) || r.net_kg || null; const f = flash.get(r.product_id) || null;
    const { came_at: came, first_time: first, weight_kg: _w, net_kg: _n, ...out } = r; products.push({ ...out, price: n.unit_price, bulk: more && more.unit_price < n.unit_price ? { min_qty: n.next_tier_min_qty, unit_price: more.unit_price } : null, per_kg: r.unit !== 'กก.' && kg > 0 ? Math.round((n.unit_price / kg) * 100) / 100 : null, facts, flash: f, down: PR.view(cut.get(`${r.product_id}|${r.branch_id}`), n.unit_price), came_at: came, tag: r.available > 0 && first ? 'first' : r.available > 0 && came && Date.now() - new Date(came) < s.new_hours * 3600e3 ? 'new' : null });
    /* eslint-enable no-await-in-loop */
  }
  return { ...head, state: 'ok', on_map: Boolean(b.on_map), province_code: b.province_code, branch_id: b.branch_id, address: b.address, phone: b.contact_phone, lat: b.lat, lng: b.lng, open_from: b.open_from, open_to: b.open_to, open_now: t.open, next_open: t.next, offers: await PR.forStall(c, b.branch_id), live: await LV().forPage(c, b.branch_id), products };
}

// ------------------------------------------------------------------ ติดตามแผง
const pageOf = async (c, slug) => { const key = slugOf(slug); const b = (await isOpen(c)) ? (await c.query(`SELECT b.branch_id, b.org_id FROM ${FROM} WHERE g.slug = $1 AND g.status = 'open' AND ${SELLS}`, [key])).rows[0] : null; return b || fail(404, 'stall_not_found'); };
const mine = async (c, me, branch) => (await c.query('SELECT * FROM market.stall_follow WHERE branch_id = $1 AND follower_type = $2 AND follower_id = $3', [branch, me.type, me.id])).rows[0];
async function state(c, me, slug) { const b = await pageOf(c, slug); const f = await mine(c, me, b.branch_id); return { own: me.type === 'organization' && me.id === b.org_id, following: Boolean(f), notify: Boolean(f && f.notify), ...((await couponsOn(c)) ? { coupons: Boolean(f && f.coupons) } : {}), ...((await LV().isOpen(c)) ? { lives: Boolean(f && f.lives) } : {}) }; }
async function follow(c, me, slug, b) {
  const p = await pageOf(c, slug); if (me.type === 'organization' && me.id === p.org_id) fail(409, 'own_stall'); if (typeof b.follow !== 'boolean' || (b.notify !== undefined && typeof b.notify !== 'boolean') || (b.coupons !== undefined && typeof b.coupons !== 'boolean') || (b.lives !== undefined && typeof b.lives !== 'boolean')) bad('follow');
  if (!b.follow) await c.query('DELETE FROM market.stall_follow WHERE branch_id = $1 AND follower_type = $2 AND follower_id = $3', [p.branch_id, me.type, me.id]);
  else { if ((await c.query('SELECT count(*)::int AS n FROM market.stall_follow WHERE follower_type = $1 AND follower_id = $2', [me.type, me.id])).rows[0].n >= 200 && !(await mine(c, me, p.branch_id))) fail(409, 'follow_limit', { max: 200 }); await c.query(`INSERT INTO market.stall_follow (branch_id, follower_type, follower_id, notify) VALUES ($1, $2, $3, $4) ON CONFLICT (branch_id, follower_type, follower_id) DO UPDATE SET notify = excluded.notify, updated_at = now()`, [p.branch_id, me.type, me.id, b.notify === true]); if (b.coupons !== undefined && await couponsOn(c)) await c.query('UPDATE market.stall_follow SET coupons = $4, coupons_at = CASE WHEN $4 THEN now() ELSE coupons_at END WHERE branch_id = $1 AND follower_type = $2 AND follower_id = $3', [p.branch_id, me.type, me.id, b.coupons]); if (b.lives !== undefined && await LV().isOpen(c)) await c.query('UPDATE market.stall_follow SET lives = $4, lives_at = CASE WHEN $4 THEN now() ELSE lives_at END WHERE branch_id = $1 AND follower_type = $2 AND follower_id = $3', [p.branch_id, me.type, me.id, b.lives]); }
  return state(c, me, slug);
}
/** แผงที่ฉันติดตาม · มีของเข้าใหม่ขึ้นก่อน */
async function following(c, me) {
  if (!(await isOpen(c))) return []; const s = await setting(c);
  return (await c.query(`SELECT g.slug, b.name, o.org_name AS seller, b.province_code, ${PLACE} AS place, f.notify, z.came_at, COALESCE(z.n, 0)::int AS fresh FROM market.stall_follow f JOIN market.stall_page g USING (branch_id) JOIN market.branch b USING (branch_id) JOIN identity.organization o ON o.org_id = b.org_id
     LEFT JOIN LATERAL (SELECT max(v.created_at) AS came_at, count(DISTINCT l.product_id) AS n FROM market.stock_move v JOIN market.lot l USING (lot_id) WHERE l.branch_id = b.branch_id AND v.kind IN ('receive', 'tail_in') AND l.on_hand > 0 AND l.status <> 'hold' AND v.created_at > now() - make_interval(hours => $3)) z ON true
    WHERE f.follower_type = $1 AND f.follower_id = $2 AND g.status = 'open' AND g.visible AND b.status = 'active' AND ${SELLS} ORDER BY z.came_at DESC NULLS LAST, b.name LIMIT 200`, [me.type, me.id, s.new_hours])).rows.map((r) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] }));
}
/** ผู้ติดตามที่รับแจ้งได้อีกวันนี้ · ร้านหนึ่งแจ้งได้วันละ 3 ครั้ง คนหนึ่งได้รับวันละ 5 ข้อความ */
async function people(c, branch, want = 'notify') {
  const page0 = (await isOpen(c)) ? (await c.query(`SELECT g.slug, b.name FROM ${FROM} WHERE g.branch_id = $1 AND g.status = 'open' AND g.visible AND ${SELLS}`, [branch])).rows[0] : null; if (!page0) return null; if ((await c.query(`SELECT count(DISTINCT work_id)::int AS n FROM logistics.work_notice WHERE work_kind = 'stall_new' AND path = $1 AND created_at >= ${DAY}`, [`/stall.html?s=${page0.slug}`])).rows[0].n >= TELL.stall) return null;
  const who = (await c.query(`SELECT f.follower_type AS type, f.follower_id AS id FROM market.stall_follow f WHERE f.branch_id = $1 AND f.${['coupons', 'lives'].includes(want) ? want : 'notify'} AND (SELECT count(*) FROM logistics.work_notice n WHERE n.work_kind = 'stall_new' AND n.created_at >= ${DAY} AND CASE f.follower_type WHEN 'organization' THEN n.org_id = f.follower_id WHEN 'farmer' THEN n.farmer_id = f.follower_id ELSE n.member_id = f.follower_id END) < ${TELL.person} ORDER BY f.created_at LIMIT ${TELL.each}`, [branch])).rows; return { ...page0, who, path: `/stall.html?s=${page0.slug}` };
}
/** หลังประกาศของเข้า: lots = ล็อตที่ขายได้แล้วของรอบนี้ [{ lot_id, product_id, name, unit, qty }] */
async function tellNew(c, branch, lots) {
  if (!lots.length || !(await ready(c))) return 0; const p = await people(c, branch.branch_id); if (!p || !p.who.length) return 0; const shut = await ST().closed(c, branch.org_id); let n = 0; const event = crypto.randomUUID();
  for (const l of lots) { const price = await M.priceFor(c, { productId: l.product_id, branchId: branch.branch_id, qty: 1 }) || await M.priceFor(c, { productId: l.product_id, branchId: branch.branch_id, qty: l.min_qty || 1 }); l.price = shut ? null : price && price.unit_price; } // eslint-disable-line no-await-in-loop, no-param-reassign
  for (const w of p.who) {
    /* eslint-disable no-await-in-loop */
    const fresh = []; const no = shut ? await ST().hidden(c, w, lots.map((l) => l.product_id)) : []; for (const l of lots) if (!no.includes(l.product_id) && (await c.query('INSERT INTO market.stall_told (lot_id, follower_type, follower_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [l.lot_id, w.type, w.id])).rowCount) fresh.push(l); if (!fresh.length) continue; // eslint-disable-line no-continue
    await WN.add(c, WN.who(w.type, w.id), { kind: 'stall_new', id: event }, `ของเข้าใหม่ ${p.name}`.slice(0, 120), `${fresh.slice(0, 4).map((l) => `${l.name}${l.price ? ` ${l.unit}ละ ${baht(l.price)} บาท` : ''}`).join(' · ')}${fresh.length > 4 ? ` และอีก ${fresh.length - 4} ชนิด` : ''}`.slice(0, 500), p.path); n += 1;
    /* eslint-enable no-await-in-loop */
  }
  return n;
}
async function tellFlash(c, me, branch, f) {
  const p = await people(c, branch.branch_id); if (!p) return 0;
  const who = await ST().onlyAllowed(c, me, p.who, f.product_id); for (const w of who) if (!(w.type === 'organization' && w.id === me)) await WN.add(c, WN.who(w.type, w.id), { kind: 'stall_new', id: f.flash_id }, `⚡ นาทีทอง ${f.name}`.slice(0, 120), `${p.name} ${f.unit}ละ ${baht(f.price)} บาท จาก ${baht(f.was)}${f.from ? ` เริ่ม ${clock(f.from)}` : ''} ถึง ${clock(f.until)}`, p.path); // eslint-disable-line no-await-in-loop
  return who.length;
}

/** แผงเริ่ม Live: เฉพาะผู้ที่กดรับแจ้ง Live เอง ครั้งเดียวต่อรอบ (lib/stallLive.js) */
async function tellLive(c, me, branch, v) {
  const p = await people(c, branch.branch_id, 'lives'); if (!p) return 0; let n = 0;
  for (const w of p.who) if (!(w.type === 'organization' && w.id === me)) { await WN.add(c, WN.who(w.type, w.id), { kind: 'stall_new', id: v.live_id }, `🔴 กำลัง Live ${p.name}`.slice(0, 120), `${v.title} · เลิกรับได้ที่หน้าแผง`.slice(0, 500), p.path); n += 1; } // eslint-disable-line no-await-in-loop
  return n;
}
/** คูปองใหม่: เฉพาะผู้ที่กดรับแจ้งคูปองเอง และใช้คูปองนี้ได้จริง · k = แถว market.coupon · ร้านเลือกแจ้งเองทีละใบ */
async function tellCoupon(c, me, k, branches) {
  if (!(await couponsOn(c))) return 0; const seen = new Set([`organization|${me}`]); const terms = `${k.code} ${k.kind === 'percent' ? `ลด ${baht(k.value)}% ไม่เกิน ${baht(k.max_off)} บาท` : `ลด ${baht(k.value)} บาท`}${Number(k.min_goods) > 0 ? ` เมื่อซื้อ ${baht(k.min_goods)} บาทขึ้นไป` : ''}${new Date(k.starts_at) > new Date() ? ` เริ่ม ${clock(k.starts_at)}` : ''} ใช้ถึง ${clock(k.ends_at)}`; let n = 0;
  for (const id of branches) {
    /* eslint-disable no-await-in-loop, no-continue */
    const p = await people(c, id, 'coupons'); if (!p) continue;
    for (const w of p.who) { const key = `${w.type}|${w.id}`; if (seen.has(key)) continue; seen.add(key); if (k.audience === 'past' && !(await c.query(`SELECT 1 FROM market.sale WHERE seller_org_id = $1 AND buyer_type = $2 AND buyer_id = $3 AND status = 'completed' LIMIT 1`, [me, w.type, w.id])).rowCount) continue; await WN.add(c, WN.who(w.type, w.id), { kind: 'stall_new', id: k.coupon_id }, `คูปองใหม่ ${p.name}`.slice(0, 120), `${terms} · เลิกรับได้ที่หน้าแผง`.slice(0, 500), p.path); n += 1; }
    /* eslint-enable no-await-in-loop, no-continue */
  }
  return n;
}
/** จำนวนผู้ติดตามที่รับแจ้งคูปอง ให้ร้านเห็นก่อนกดแจ้ง */
const listeners = async (c, me) => ((await couponsOn(c)) ? (await c.query('SELECT count(DISTINCT (f.follower_type, f.follower_id))::int AS n FROM market.stall_follow f JOIN market.branch b USING (branch_id) WHERE b.org_id = $1 AND f.coupons', [me])).rows[0].n : null);

// ------------------------------------------------------------------ ส่วนกลาง
async function board(c) {
  if (!(await ready(c))) return { ready: false }; const rows = (await c.query(`SELECT g.branch_id, g.slug, g.status, g.visible, g.reason, g.requested_at, g.decided_by, g.decided_at, b.name, b.address, b.province_code, b.contact_name, b.contact_phone, b.lat::float8 AS lat, b.lng::float8 AS lng, b.status AS branch_status, ${PLACE} AS place, o.org_name AS seller, ${SELLS} AS sells, (SELECT count(*)::int FROM market.stall_follow f WHERE f.branch_id = g.branch_id) AS followers,
     (SELECT count(*)::int FROM market.product_branch pb JOIN market.product p USING (product_id) WHERE pb.branch_id = g.branch_id AND pb.selling AND p.status = 'active' AND market.available(p.product_id, pb.branch_id) > 0) AS on_sale FROM ${FROM} ORDER BY (g.status <> 'waiting'), g.requested_at DESC LIMIT 500`)).rows;
  return { ready: true, bundle: await require('./stallBundle').board(c), promo: await require('./stallPromo').admin(c), live: await LV().admin(c), setting: await setting(c), order: (await SO().ready(c)) ? await SO().setting(c) : null, rows: rows.map((r) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] })) };
}
async function decide(c, id, b, actor) {
  const to = str(b.status); if (!['open', 'returned', 'blocked'].includes(to)) bad('status'); const g = isUuid(str(id)) && (await ready(c)) ? (await c.query('SELECT g.*, b.name FROM market.stall_page g JOIN market.branch b USING (branch_id) WHERE g.branch_id = $1 FOR UPDATE OF g', [id])).rows[0] : null; if (!g) fail(404, 'stall_not_found');
  if (!{ open: ['waiting', 'blocked'], returned: ['waiting'], blocked: ['waiting', 'open', 'returned'] }[to].includes(g.status)) fail(409, 'wrong_status', { status: g.status }); const reason = to === 'open' ? null : text(b.reason, 'reason', 3, 300);
  await c.query(`UPDATE market.stall_page SET status = $2, reason = $3, decided_by = $4, decided_at = now(), updated_at = now() WHERE branch_id = $1`, [id, to, reason, actor]); await M.log(c, { org: g.org_id, branch: id, subject: 'branch', id, action: `stall_${to}`, detail: { name: g.name, ...(reason ? { reason } : {}) }, actor });
  await WN.add(c, { org: g.org_id }, { kind: 'stall_page', id }, { open: 'หน้าร้านเปิดแล้ว', returned: 'หน้าร้านต้องแก้ไข', blocked: 'หน้าร้านถูกระงับ' }[to], to === 'open' ? `${g.name} พิมพ์ QR ไปติดที่แผงได้เลย` : `${g.name}: ${reason}`, '/inputsupplier/market.html#stall');
}
async function saveSetting(c, b) {
  if (!(await ready(c))) fail(503, 'stall_not_ready'); if (typeof b.open !== 'boolean') bad('open'); await c.query('UPDATE market.setting SET stall_open = $1, stall_new_hours = $2 WHERE id = 1', [b.open, num(b.new_hours, 'new_hours', { min: 1, max: 168, dp: 0 })]);
}
module.exports = { SELLS, FROM, PLACE, urlOf, tellLive, mapReady, putOnMap, couponsOn, tellCoupon, listeners, ready, isOpen, badge, clock, hours, forSeller, ask, show, page, state, follow, following, tellNew, tellFlash, board, decide, saveSetting };
