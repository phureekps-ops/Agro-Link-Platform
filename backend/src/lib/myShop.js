/**
 * ร้านประจำของฉัน ช่วง 1 (db/grant_market_my_shop_ms1.sql · Mahachai SDS V1.1 FR-10 ส่วน P0)
 *   ผู้ซื้อมีสมุดร้านส่วนตัว → ทำรายการเดียว เลือกหลายร้าน เลือกสินค้าให้แต่ละร้าน → ส่งลิงก์ทาง LINE/SMS จากเครื่องตัวเอง → ร้านตอบราคาจากลิงก์ ไม่ต้องสมัคร → ผู้ซื้อเทียบราคา
 *   คำขอ draft → open (ส่งลิงก์แรก) → closed · ร้านแต่ละรายเห็นเฉพาะสินค้าที่ส่งให้ตน ไม่รู้ว่ามีร้านอื่นและไม่เห็นราคาร้านอื่น
 *   ร้านแก้ราคา = รุ่นใหม่ · ร้านไม่รับคำขอจากผู้ซื้อรายนี้อีกได้ · ราคาเป็นราคาเบื้องต้น ยังไม่ใช่คำสั่งซื้อ (ช่วง 2 จึงยืนยันด้วย OTP)
 * ไม่มีค่าธรรมเนียม · ระบบไม่ส่ง LINE/SMS แทนผู้ซื้อ · "ส่งลิงก์แล้ว" ไม่ได้แปลว่าร้านได้รับ · สมุดร้านเปิดได้เฉพาะเจ้าของ ไม่มีหน้าให้คิวรถ CEO หรือส่วนกลางดูรายชื่อ
 */
const crypto = require('crypto');
const M = require('./marketCore');
const WN = require('./workNotify');
const WP = require('./workProof');
const SO = require('./shopOrder');
const { PROVINCES } = require('./logisticsCommon');

const { fail, bad, str, num, text, isUuid } = M;
const PHONE_RE = /^\+?[0-9]{9,12}$/; const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/; const MAX = { shops: 200, lines: 30, to: 10, drafts: 50, day: 60, links: 20, revs: 10 };
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex'); const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
let on = false;
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('market.shop_quote') IS NOT NULL AS ok`)).rows[0].ok; return on; };
const need = async (c) => { if (!(await ready(c))) fail(503, 'my_shop_not_ready'); };
const isOpen = async (c) => (await c.query('SELECT my_shop_open AS ok FROM market.setting WHERE id = 1')).rows[0].ok;
const needOpen = async (c) => { await need(c); if (!(await isOpen(c))) fail(409, 'my_shop_closed'); };
const phone = (v, f, must = false) => { const p = str(v).replace(/[\s-]/g, ''); if (!p && !must) return null; if (!PHONE_RE.test(p)) bad(f); return p; };
const when = (v, f) => { if (v === undefined || v === null || v === '') return null; const m = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(str(v)); const d = m ? new Date(`${m[0]}:00+07:00`) : null; if (!d || Number.isNaN(d.getTime())) bad(f); return d; };
const OS = () => require('./originSeller'); // eslint-disable-line global-require
const rid = (v) => { const r = str(v); if (r.length < 8 || r.length > 80) bad('request_id'); return r; };
/** สำหรับเมนูของผู้ซื้อ */
async function status(c, me) {
  if (!(await ready(c))) return { open: false, todo: 0, used: false };
  const n = (await c.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM market.shop_ask_to t JOIN market.shop_quote q USING (to_id) WHERE t.ask_id = a.ask_id AND q.created_at > COALESCE(a.seen_at, '-infinity')))::int AS todo FROM market.shop_ask a WHERE a.buyer_type = $1 AND a.buyer_id = $2 AND a.status <> 'cancelled'`, [me.type, me.id])).rows[0]; const w = (await SO.ready(c)) ? (await c.query(`SELECT (SELECT count(*)::int FROM market.shop_order WHERE buyer_type = $1 AND buyer_id = $2 AND status = 'confirmed' AND change IS NOT NULL) + (SELECT count(*)::int FROM market.shop_ship WHERE buyer_type = $1 AND buyer_id = $2 AND status = 'quoted' AND quote_until > now()) AS n`, [me.type, me.id])).rows[0].n : 0; return { open: await isOpen(c), todo: n.todo + w, used: n.n > 0 };
}

// ------------------------------------------------------------------ สมุดร้าน
const SHOP = `SELECT s.shop_id, s.name, s.phone, s.province, s.goods, s.note, s.seller_org_id IS NOT NULL AS member, s.no_ask_at IS NOT NULL AS no_ask, s.archived_at IS NOT NULL AS archived, s.version, to_jsonb(s)->>'relation' AS relation FROM market.my_shop s WHERE s.buyer_type = $1 AND s.buyer_id = $2`;
async function shops(c, me) {
  await need(c); const list = (await c.query(`${SHOP} ORDER BY s.archived_at IS NOT NULL, s.name LIMIT 500`, [me.type, me.id])).rows;
  // ร้านที่เคยซื้อในตลาดและยังไม่อยู่ในสมุด
  const bought = (await c.query(`SELECT DISTINCT ON (s.seller_org_id) s.seller_org_id AS org_id, o.org_name AS name, b.contact_phone AS phone, p.province_name_th AS province FROM market.sale s JOIN identity.organization o ON o.org_id = s.seller_org_id JOIN market.branch b ON b.branch_id = s.branch_id LEFT JOIN registry.province p ON p.iso_code = b.province_code
     WHERE s.buyer_type = $1 AND s.buyer_id = $2 AND s.status IN ('confirmed', 'completed') AND NOT EXISTS (SELECT 1 FROM market.my_shop x WHERE x.buyer_type = $1 AND x.buyer_id = $2 AND x.seller_org_id = s.seller_org_id AND x.archived_at IS NULL) ORDER BY s.seller_org_id, s.created_at DESC LIMIT 50`, [me.type, me.id])).rows;
  return { open: await isOpen(c), orders: await SO.ready(c), refer: await OS().refers(c, me), shops: list, bought };
}
const readShop = (b) => { const province = str(b.province) || null; if (province && !PROVINCES.includes(province)) bad('province'); return [text(b.name, 'name', 2, 120), phone(b.phone, 'phone'), province, text(b.goods, 'goods', 0, 200), text(b.note, 'note', 0, 300)]; };
const twin = async (c, me, p, org, not) => (await c.query(`SELECT name FROM market.my_shop WHERE buyer_type = $1 AND buyer_id = $2 AND archived_at IS NULL AND (phone = $3 OR seller_org_id = $4) AND shop_id IS DISTINCT FROM $5 LIMIT 1`, [me.type, me.id, p, org, not])).rows[0];
async function addShop(c, me, b) {
  await needOpen(c); await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`myshop:${me.type}:${me.id}`]); let org = null; let v;
  if (str(b.org_id)) { const x = (await shops(c, me)).bought.find((s) => s.org_id === str(b.org_id)); if (!x) fail(404, 'shop_not_found'); org = x.org_id; const p = str(x.phone).replace(/[\s-]/g, ''); v = [x.name.slice(0, 120), PHONE_RE.test(p) ? p : null, x.province, null, null]; } else v = readShop(b);
  const t = await twin(c, me, v[1], org, null); if (t) fail(409, 'shop_exists', { name: t.name }); if ((await c.query('SELECT count(*)::int AS n FROM market.my_shop WHERE buyer_type = $1 AND buyer_id = $2 AND archived_at IS NULL', [me.type, me.id])).rows[0].n >= MAX.shops) fail(409, 'shop_limit', { max: MAX.shops });
  const id = (await c.query('INSERT INTO market.my_shop (buyer_type, buyer_id, name, phone, province, goods, note, seller_org_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING shop_id', [me.type, me.id, ...v, org])).rows[0].shop_id; await setRelation(c, id, b.relation); return id;
}
async function shopOf(c, me, id) { const s = isUuid(id) ? (await c.query(`SELECT * FROM market.my_shop WHERE shop_id = $1 AND buyer_type = $2 AND buyer_id = $3 FOR UPDATE`, [id, me.type, me.id])).rows[0] : null; if (!s) fail(404, 'shop_not_found'); return s; }
/** เคยซื้อขายกันมาก่อน หรือเพิ่งรู้จัก (ช่วง 2) ผู้ซื้อบอกเอง */
async function setRelation(c, id, v) { if (v === undefined || v === '' || !(await SO.ready(c))) return; if (!['existing', 'new'].includes(v)) bad('relation'); await c.query('UPDATE market.my_shop SET relation = $2 WHERE shop_id = $1', [id, v]); }
/** ยอมให้ส่วนกลางส่งชื่อและเบอร์ร้านนี้ให้ CEO ไปชวนเข้าระบบ (lib/originSeller.js) */
async function refer(c, me, id, b) { await need(c); const s = await shopOf(c, me, id); if (b.cancel === true) await OS().unrefer(c, me, id); else await OS().refer(c, me, s, b); }
async function editShop(c, me, id, b) {
  await needOpen(c); const s = await shopOf(c, me, id); if (Number(b.version) !== s.version) fail(409, 'changed_by_other'); const v = readShop(b); const t = v[1] && !s.archived_at ? await twin(c, me, v[1], null, id) : null; if (t) fail(409, 'shop_exists', { name: t.name });
  await c.query('UPDATE market.my_shop SET name = $2, phone = $3, province = $4, goods = $5, note = $6, version = version + 1, updated_at = now() WHERE shop_id = $1', [id, ...v]); await setRelation(c, id, b.relation);
}
async function archive(c, me, id, back) {
  await need(c); const s = await shopOf(c, me, id); if (back && s.archived_at) { const t = await twin(c, me, s.phone, s.seller_org_id, id); if (t) fail(409, 'shop_exists', { name: t.name }); }
  await c.query(`UPDATE market.my_shop SET archived_at = CASE WHEN $2 THEN NULL ELSE COALESCE(archived_at, now()) END, version = version + 1, updated_at = now() WHERE shop_id = $1`, [id, back === true]);
}

// ------------------------------------------------------------------ คำขอราคา
const ASK = `SELECT a.*, to_char(a.need_by, 'YYYY-MM-DD') AS need_by FROM market.shop_ask a`;
async function askOf(c, me, id, lock = false) { await need(c); const a = isUuid(id) ? (await c.query(`${ASK} WHERE a.ask_id = $1 AND a.buyer_type = $2 AND a.buyer_id = $3 AND a.status <> 'cancelled'${lock ? ' FOR UPDATE' : ''}`, [id, me.type, me.id])).rows[0] : null; if (!a) fail(404, 'ask_not_found'); return a; }
const linesOf = async (c, id) => (await c.query('SELECT line_id, seq, name, spec, qty::float8 AS qty, unit FROM market.shop_ask_line WHERE ask_id = $1 ORDER BY seq', [id])).rows;
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
function readAsk(b) {
  const rows = Array.isArray(b.items) ? b.items : []; if (!rows.length || rows.length > MAX.lines) bad('items'); const province = str(b.province); if (!PROVINCES.includes(province)) bad('province'); const day = str(b.need_by) || null; if (day && (!M.isDate(day) || day < today())) bad('need_by');
  const items = rows.map((x, i) => { try { const o = x || {}; const unit = str(o.unit); if (!unit || unit.length > 30) bad('unit'); return [text(o.name, 'item_name', 2, 120), text(o.spec, 'spec', 0, 200), num(o.qty, 'qty', { above: true, max: 1e7, dp: 3 }), unit]; } catch (e) { if (e && e.body) e.body.line = i + 1; throw e; } });
  const to = Array.isArray(b.to) ? b.to : []; if (!to.length || to.length > MAX.to || new Set(to.map((t) => str((t || {}).shop_id))).size !== to.length) bad('to');
  const want = to.map((t) => { const s = t.items === undefined || t.items === null ? items.map((_, i) => i) : [...new Set(Array.isArray(t.items) ? t.items.map(Number) : [])]; if (!s.length || s.some((i) => !Number.isInteger(i) || i < 0 || i >= items.length)) bad('to'); return { shop_id: str(t.shop_id), items: s.sort((p, q) => p - q) }; });
  const title = str(b.title) || `${items[0][0]}${items.length > 1 ? ` และอีก ${items.length - 1} อย่าง` : ''}`;
  return { items, want, v: [text(title.slice(0, 120), 'title', 2, 120), province, day, num(b.reply_hours ?? 48, 'reply_hours', { min: 1, max: 168, dp: 0 }), phone(b.contact_phone, 'contact_phone'), text(b.note, 'note', 0, 300)] };
}
async function saveAsk(c, me, id, b) {
  await needOpen(c); const old = id ? await askOf(c, me, id, true) : null; if (old && old.status !== 'draft') fail(409, 'ask_sent'); if (old && Number(b.version) !== old.version) fail(409, 'changed_by_other'); const r = readAsk(b);
  const mine = (await c.query('SELECT shop_id, name, no_ask_at, archived_at FROM market.my_shop WHERE shop_id = ANY($1::uuid[]) AND buyer_type = $2 AND buyer_id = $3', [r.want.map((t) => t.shop_id).filter(isUuid), me.type, me.id])).rows; if (mine.length !== r.want.length || mine.some((s) => s.archived_at)) bad('to'); const no = mine.find((s) => s.no_ask_at); if (no) fail(409, 'shop_opted_out', { name: no.name });
  let ask = id;
  if (old) { await c.query('UPDATE market.shop_ask SET title = $2, province = $3, need_by = $4, reply_hours = $5, contact_phone = $6, note = $7, version = version + 1, updated_at = now() WHERE ask_id = $1', [id, ...r.v]); await c.query('DELETE FROM market.shop_ask_to WHERE ask_id = $1', [id]); await c.query('DELETE FROM market.shop_ask_line WHERE ask_id = $1', [id]); } else {
    const key = rid(b.request_id); await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`shopask:${me.type}:${me.id}`]); const same = (await c.query('SELECT ask_id FROM market.shop_ask WHERE buyer_type = $1 AND buyer_id = $2 AND request_id = $3', [me.type, me.id, key])).rows[0]; if (same) return same.ask_id; // กดซ้ำได้คำขอเดิม
    const n = (await c.query(`SELECT count(*) FILTER (WHERE status = 'draft')::int AS drafts, count(*) FILTER (WHERE created_at > now() - interval '1 day')::int AS day FROM market.shop_ask WHERE buyer_type = $1 AND buyer_id = $2`, [me.type, me.id])).rows[0]; if (n.drafts >= MAX.drafts || n.day >= MAX.day) fail(409, 'ask_limit');
    ask = (await c.query('INSERT INTO market.shop_ask (buyer_type, buyer_id, buyer_name, request_id, title, province, need_by, reply_hours, contact_phone, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ask_id', [me.type, me.id, me.name, key, ...r.v])).rows[0].ask_id;
  }
  const ids = []; for (const [i, x] of r.items.entries()) ids.push((await c.query('INSERT INTO market.shop_ask_line (ask_id, seq, name, spec, qty, unit) VALUES ($1, $2, $3, $4, $5, $6) RETURNING line_id', [ask, i + 1, ...x])).rows[0].line_id); // eslint-disable-line no-await-in-loop
  for (const t of r.want) await c.query('INSERT INTO market.shop_ask_to (ask_id, shop_id, lines) VALUES ($1, $2, $3)', [ask, t.shop_id, t.items.map((i) => ids[i])]); // eslint-disable-line no-await-in-loop
  return ask;
}
async function asks(c, me) {
  await need(c); return { open: await isOpen(c), asks: (await c.query(`SELECT a.ask_id, a.ask_no, a.title, a.province, to_char(a.need_by, 'YYYY-MM-DD') AS need_by, a.status, a.reply_by, a.reply_by <= now() AS over, a.created_at, (SELECT count(*)::int FROM market.shop_ask_line l WHERE l.ask_id = a.ask_id) AS items, t.shops, t.shared, t.viewed, t.quoted, t.answered, t.fresh
      FROM market.shop_ask a CROSS JOIN LATERAL (SELECT count(*)::int AS shops, count(x.shared_at)::int AS shared, count(x.viewed_at)::int AS viewed, count(*) FILTER (WHERE q.kind = 'quote')::int AS quoted, count(q.kind)::int AS answered, COALESCE(bool_or(q.created_at > COALESCE(a.seen_at, '-infinity')), false) AS fresh FROM market.shop_ask_to x LEFT JOIN LATERAL (SELECT kind, created_at FROM market.shop_quote z WHERE z.to_id = x.to_id ORDER BY rev DESC LIMIT 1) q ON true WHERE x.ask_id = a.ask_id) t
     WHERE a.buyer_type = $1 AND a.buyer_id = $2 AND a.status <> 'cancelled' ORDER BY a.created_at DESC LIMIT 100`, [me.type, me.id])).rows };
}
const QUOTE = `SELECT DISTINCT ON (q.to_id) q.quote_id, q.to_id, q.rev, q.kind, q.reply_name, q.deliver, q.place, q.freight::float8 AS freight, q.vat_extra, q.ready_at, q.valid_until, q.note, q.created_at FROM market.shop_quote q WHERE q.to_id = ANY($1::uuid[]) ORDER BY q.to_id, q.rev DESC`;
/** ราคาล่าสุดของแต่ละร้าน พร้อมยอดที่คิดจากเซิร์ฟเวอร์ */
async function quotes(c, ids, lines) {
  const qs = (await c.query(QUOTE, [ids])).rows; const ql = qs.length ? (await c.query('SELECT quote_id, line_id, unit_price::float8 AS unit_price, qty::float8 AS qty, sub_name FROM market.shop_quote_line WHERE quote_id = ANY($1::uuid[])', [qs.map((q) => q.quote_id)])).rows : []; const files = await WP.filesOf(c, 'shop_quote', qs.map((q) => q.quote_id));
  return new Map(qs.map((q) => { const l = ql.filter((x) => x.quote_id === q.quote_id).map(({ quote_id: _q, ...x }) => { const w = lines.find((y) => y.line_id === x.line_id); return { ...x, amount: cents(x.unit_price * Math.min(x.qty, w.qty)), enough: x.qty >= w.qty }; }); const goods = cents(l.reduce((a, x) => a + x.amount, 0)); return [q.to_id, { ...q, quote_id: undefined, to_id: undefined, lines: l, goods, total: cents(goods + (q.freight || 0)), over: q.kind === 'quote' && q.valid_until <= new Date(), files: files(q.quote_id) }]; }));
}
async function view(c, me, id) {
  const a = await askOf(c, me, id); const lines = await linesOf(c, id);
  const to = (await c.query(`SELECT t.to_id, t.shop_id, t.lines, t.shared_at, t.shared_via, t.viewed_at, s.name, s.phone, s.province, s.no_ask_at IS NOT NULL AS no_ask, s.seller_org_id IS NOT NULL AS member, EXISTS (SELECT 1 FROM market.shop_ask_link k WHERE k.to_id = t.to_id AND k.revoked_at IS NULL AND k.expires_at > now()) AS live, (SELECT count(*)::int FROM market.shop_quote z WHERE z.to_id = t.to_id) AS revs FROM market.shop_ask_to t JOIN market.my_shop s USING (shop_id) WHERE t.ask_id = $1 ORDER BY s.name`, [id])).rows; const qs = await quotes(c, to.map((t) => t.to_id), lines); const od = await SO.forAsk(c, id); const over = Boolean(a.reply_by && a.reply_by <= new Date());
  const rows = to.map((t) => { const q = qs.get(t.to_id) || null; const full = Boolean(q && q.kind === 'quote' && t.lines.every((x) => q.lines.some((y) => y.line_id === x && y.enough && !y.sub_name))); return { ...t, order: od ? od.get(t.to_id) || null : undefined, quote: q && { ...q, full }, state: q ? (q.kind === 'decline' ? 'declined' : q.over ? 'price_over' : 'quoted') : !t.shared_at ? 'ready' : !t.live && !over && a.status === 'open' ? 'revoked' : t.viewed_at ? 'viewed' : 'shared' }; });
  // ราคาต่อหน่วยต่ำสุดของสินค้าที่ตรงตามที่ขอ ราคายังไม่หมดอายุ
  const best = Object.fromEntries(lines.map((l) => { const p = rows.filter((r) => r.state === 'quoted').flatMap((r) => r.quote.lines.filter((x) => x.line_id === l.line_id && !x.sub_name).map((x) => x.unit_price)); return [l.line_id, p.length > 1 ? Math.min(...p) : null]; }));
  return { ask_id: a.ask_id, ask_no: a.ask_no, title: a.title, province: a.province, need_by: a.need_by, reply_hours: a.reply_hours, reply_by: a.reply_by, over, contact_phone: a.contact_phone, note: a.note, status: a.status, version: a.version, buyer_name: a.buyer_name, created_at: a.created_at, open: await isOpen(c), orders: Boolean(od), lines: lines.map((l) => ({ ...l, best: best[l.line_id] })), to: rows };
}
const seen = async (c, me, id) => { await askOf(c, me, id); await c.query('UPDATE market.shop_ask SET seen_at = now() WHERE ask_id = $1', [id]); };
/** ออกลิงก์ให้ร้านเดียว ค่าจริงคืนครั้งเดียว · ลิงก์ใช้ได้ถึงเวลาปิดรับราคา */
async function share(c, me, id, b) {
  await needOpen(c); const a = await askOf(c, me, id, true); const via = str(b.via); if (!['line', 'sms', 'copy'].includes(via)) bad('via'); if (!['draft', 'open'].includes(a.status)) fail(409, 'ask_closed'); if (a.reply_by && a.reply_by <= new Date()) fail(409, 'ask_over');
  const t = isUuid(str(b.to_id)) ? (await c.query('SELECT t.to_id, s.name, s.phone, s.no_ask_at FROM market.shop_ask_to t JOIN market.my_shop s USING (shop_id) WHERE t.to_id = $1 AND t.ask_id = $2', [str(b.to_id), id])).rows[0] : null; if (!t) fail(404, 'shop_not_found'); if (t.no_ask_at) fail(409, 'shop_opted_out', { name: t.name }); if ((await c.query('SELECT count(*)::int AS n FROM market.shop_ask_link WHERE to_id = $1', [t.to_id])).rows[0].n >= MAX.links) fail(409, 'too_many_links', { max: MAX.links });
  const by = a.reply_by || new Date(Date.now() + a.reply_hours * 3600e3); if (a.status === 'draft') await c.query(`UPDATE market.shop_ask SET status = 'open', reply_by = $2, version = version + 1, updated_at = now() WHERE ask_id = $1`, [id, by]);
  const token = crypto.randomBytes(24).toString('base64url'); await c.query('INSERT INTO market.shop_ask_link (to_id, token_hash, via, expires_at) VALUES ($1, $2, $3, $4)', [t.to_id, hash(token), via, by]); await c.query('UPDATE market.shop_ask_to SET shared_at = COALESCE(shared_at, now()), shared_via = $2 WHERE to_id = $1', [t.to_id, via]); return { token, reply_by: by, phone: t.phone };
}
async function revoke(c, me, id, b) { await askOf(c, me, id, true); if (!isUuid(str(b.to_id))) fail(404, 'shop_not_found'); await c.query('UPDATE market.shop_ask_link SET revoked_at = now() WHERE revoked_at IS NULL AND to_id IN (SELECT to_id FROM market.shop_ask_to WHERE to_id = $1 AND ask_id = $2)', [str(b.to_id), id]); }
async function close(c, me, id) { const a = await askOf(c, me, id, true); if (a.status === 'closed') return; await c.query(`UPDATE market.shop_ask SET status = CASE WHEN status = 'draft' THEN 'cancelled' ELSE 'closed' END, version = version + 1, updated_at = now() WHERE ask_id = $1`, [id]); }

// ------------------------------------------------------------------ ร้าน (เปิดจากลิงก์ ไม่ต้องมีบัญชี)
async function linked(c, token, lock = false) {
  await need(c); const t = TOKEN_RE.test(str(token)) ? (await c.query(`SELECT t.to_id, t.ask_id, t.shop_id, t.lines, k.expires_at <= now() AS over, a.status, a.reply_by FROM market.shop_ask_link k JOIN market.shop_ask_to t USING (to_id) JOIN market.shop_ask a USING (ask_id) WHERE k.token_hash = $1 AND k.revoked_at IS NULL AND a.status IN ('open', 'closed') AND k.expires_at > now() - interval '14 days'${lock ? ' FOR UPDATE OF t' : ''}`, [hash(str(token))])).rows[0] : null; if (!t) fail(404, 'link_not_found'); return t;
}
/** ช่วง 2: ผู้ซื้อสั่งซื้อแล้ว แก้ราคาไม่ได้ เปิดใบสั่งซื้อจากลิงก์เดิมได้ */
const activeOrder = async (c, toId) => ((await SO.ready(c)) ? (await c.query(`SELECT order_no, status FROM market.shop_order WHERE to_id = $1 AND (status IN ('confirmed', 'done') OR (status = 'placed' AND confirm_by > now()))`, [toId])).rows[0] || null : null);
async function guest(c, token) {
  const t = await linked(c, token); const a = (await c.query(`${ASK} WHERE a.ask_id = $1`, [t.ask_id])).rows[0]; const s = (await c.query('SELECT name, no_ask_at IS NOT NULL AS no_ask FROM market.my_shop WHERE shop_id = $1', [t.shop_id])).rows[0]; const lines = (await linesOf(c, t.ask_id)).filter((l) => t.lines.includes(l.line_id)).map((l, i) => ({ ...l, seq: i + 1 })); const q = (await quotes(c, [t.to_id], lines)).get(t.to_id) || null;
  await c.query('UPDATE market.shop_ask_to SET viewed_at = now() WHERE to_id = $1 AND viewed_at IS NULL', [t.to_id]);
  return { ask_no: a.ask_no, buyer: a.buyer_name, shop: s.name, province: a.province, need_by: a.need_by, note: a.note, phone: a.contact_phone, reply_by: a.reply_by, can: a.status === 'open' && !t.over && !s.no_ask && await isOpen(c), no_ask: s.no_ask, lines, order: await activeOrder(c, t.to_id), quote: q, left: MAX.revs - (q ? q.rev : 0) };
}
async function reply(c, token, b, decline) {
  const t = await linked(c, token, true); const key = rid(b.request_id); if ((await c.query('SELECT 1 FROM market.shop_quote WHERE to_id = $1 AND request_id = $2', [t.to_id, key])).rowCount) return; // กดซ้ำเพราะสัญญาณหลุด
  if (!(await isOpen(c)) || t.status !== 'open' || t.over) fail(409, 'ask_over'); const rev = (await c.query('SELECT COALESCE(max(rev), 0)::int AS n FROM market.shop_quote WHERE to_id = $1', [t.to_id])).rows[0].n; if (Number(b.rev ?? 0) !== rev) fail(409, 'changed_by_other'); if (rev >= MAX.revs) fail(409, 'too_many_changes', { max: MAX.revs }); if (await activeOrder(c, t.to_id)) fail(409, 'already_ordered');
  const lines = (await linesOf(c, t.ask_id)).filter((l) => t.lines.includes(l.line_id)); const a = (await c.query('SELECT buyer_type, buyer_id, ask_no, title FROM market.shop_ask WHERE ask_id = $1', [t.ask_id])).rows[0]; const shop = (await c.query('SELECT name FROM market.my_shop WHERE shop_id = $1', [t.shop_id])).rows[0].name; const tell = (title, body) => WN.add(c, WN.who(a.buyer_type, a.buyer_id), { kind: 'shop_ask', id: t.ask_id }, title, body, `/market.html#ask=${t.ask_id}`);
  if (decline) {
    await c.query(`INSERT INTO market.shop_quote (to_id, rev, request_id, kind, note) VALUES ($1, $2, $3, 'decline', $4)`, [t.to_id, rev + 1, key, text(b.note, 'note', 0, 300)]);
    if (b.stop === true) await c.query('UPDATE market.my_shop SET no_ask_at = COALESCE(no_ask_at, now()), version = version + 1, updated_at = now() WHERE shop_id = $1', [t.shop_id]); await tell('ร้านไม่รับคำขอราคา', `${shop} ไม่เสนอราคา ${a.ask_no} ${a.title}`); return;
  }
  const rows = (Array.isArray(b.lines) ? b.lines : []).filter((x) => x && x.has !== false); if (!rows.length || new Set(rows.map((x) => x.line_id)).size !== rows.length) bad('lines');
  const v = rows.map((x) => { const l = lines.find((y) => y.line_id === x.line_id); if (!l) bad('lines'); try { return [l.line_id, num(x.unit_price, 'unit_price', { above: true, dp: 2, max: 1e8 }), str(x.qty) ? num(x.qty, 'qty', { above: true, dp: 3, max: 1e7 }) : l.qty, text(x.sub_name, 'sub_name', 0, 200)]; } catch (e) { if (e && e.body) e.body.line_id = l.line_id; throw e; } });
  const deliver = str(b.deliver); if (!['pickup', 'queue', 'door'].includes(deliver)) bad('deliver'); const freight = deliver === 'pickup' ? null : num(b.freight, 'freight', { min: 0, dp: 2, max: 1e7, required: false }); const hours = num(b.valid_hours ?? 24, 'valid_hours', { min: 1, max: 168, dp: 0 }); const at = when(b.ready_at, 'ready_at'); if (at && at < Date.now() - 864e5) bad('ready_at'); const files = WP.readFiles(b.files);
  const q = (await c.query(`INSERT INTO market.shop_quote (to_id, rev, request_id, kind, reply_name, deliver, place, freight, vat_extra, ready_at, valid_until, note) VALUES ($1, $2, $3, 'quote', $4, $5, $6, $7, $8, $9, now() + make_interval(hours => $10), $11) RETURNING quote_id`, [t.to_id, rev + 1, key, text(b.reply_name, 'reply_name', 0, 120), deliver, text(b.place, 'place', 0, 200), freight, b.vat_extra === true, at, hours, text(b.note, 'note', 0, 300)])).rows[0].quote_id;
  for (const x of v) await c.query('INSERT INTO market.shop_quote_line (quote_id, line_id, unit_price, qty, sub_name) VALUES ($1, $2, $3, $4, $5)', [q, ...x]); // eslint-disable-line no-await-in-loop
  if (files.length) await WP.saveFiles(c, 'shop_quote', q, files, 'shop_link'); await tell(rev ? 'ร้านแก้ราคา' : 'ร้านตอบราคาแล้ว', `${shop} เสนอราคา ${v.length} จาก ${lines.length} รายการ ${a.ask_no} ${a.title}`);
}

// ------------------------------------------------------------------ ส่วนกลาง: เห็นเฉพาะจำนวนรวม
async function overview(c) {
  if (!(await ready(c))) return null; return { open: await isOpen(c), ...(await c.query(`SELECT (SELECT count(DISTINCT (buyer_type, buyer_id))::int FROM market.my_shop) AS buyers, (SELECT count(*)::int FROM market.my_shop WHERE archived_at IS NULL) AS shops, count(DISTINCT t.ask_id) FILTER (WHERE t.shared_at IS NOT NULL)::int AS asks, count(t.shared_at)::int AS shared, count(t.viewed_at)::int AS viewed, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM market.shop_quote q WHERE q.to_id = t.to_id AND q.kind = 'quote'))::int AS quoted FROM market.shop_ask_to t`)).rows[0], ...((await SO.ready(c)) ? { sms: require('./sms').configured(), ...(await c.query(`SELECT count(*)::int AS orders, count(*) FILTER (WHERE o.confirmed_at IS NOT NULL)::int AS confirmed, COALESCE(sum(v.goods) FILTER (WHERE o.status IN ('confirmed', 'done') AND o.relation = 'existing'), 0)::float8 AS value_old, COALESCE(sum(v.goods) FILTER (WHERE o.status IN ('confirmed', 'done') AND o.relation = 'new'), 0)::float8 AS value_new, (SELECT count(*)::int FROM market.shop_ship WHERE status = 'booked') AS ships, (SELECT count(*)::int FROM market.shop_ship_order WHERE bill_id IS NOT NULL) AS bills FROM market.shop_order o CROSS JOIN LATERAL (SELECT sum(round(l.unit_price * l.qty, 2)) AS goods FROM market.shop_order_line l WHERE l.order_id = o.order_id) v`)).rows[0] } : {}) }; // eslint-disable-line global-require
}
async function setOpen(c, yes, actor) { await need(c); if (typeof yes !== 'boolean') bad('open'); await c.query('UPDATE market.setting SET my_shop_open = $1, updated_by = $2, updated_at = now() WHERE id = 1', [yes, actor]); await M.log(c, { subject: 'setting', id: '1', action: 'my_shop_open', detail: { open: yes }, actor }); }
/** ลบคำขอที่ไม่มีการเปลี่ยนแปลงครบ 12 เดือน พร้อมราคาและลิงก์ */
async function purge(c) { if (!(await ready(c))) return 0; return (await c.query(`DELETE FROM market.shop_ask a WHERE a.updated_at < now() - interval '12 months'${await SO.ready(c) ? ' AND NOT EXISTS (SELECT 1 FROM market.shop_ask_to t JOIN market.shop_order o USING (to_id) WHERE t.ask_id = a.ask_id)' : ''}`)).rowCount; }
let started = false;
function start() { if (started || process.env.NODE_ENV === 'test') return; started = true; const { withServiceRole } = require('../db/pool'); require('./jobs').schedule('my-shop-purge', 24 * 3600e3, () => withServiceRole((c) => purge(c))); } // eslint-disable-line global-require
module.exports = { refer, status, shops, addShop, editShop, archive, asks, saveAsk, view, seen, share, revoke, close, guest, reply, overview, setOpen, purge, start };
