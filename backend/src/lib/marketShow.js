/**
 * รูปและคลิปสินค้าของร้าน (db/grant_market_offer_media_om1.sql) — ถ่ายของล็อตที่เข้าวันนี้ให้ผู้ซื้อดู
 *   รูปใช้ lib/media.js เดิม · คลิปส่งเป็นไฟล์ตรง ไม่เกิน 25 MB และ 60 วินาที เก็บใน bucket เท่านั้น (ดิสก์ของ Render ถูกล้างทุก deploy)
 *   รูปและคลิปเปิดดูได้ด้วยลิงก์ที่เดาไม่ได้ เหมือนรูปสินค้าเดิม · ลบแล้วไฟล์ถูกลบจาก bucket ด้วย
 *   ยังไม่รัน SQL = ไม่มีส่วนนี้ หน้าอื่นทำงานตามปกติ
 */
const M = require('./marketCore');
const media = require('./media');
const storage = require('./storage');

const { fail, bad, isUuid } = M;
const MAX = 12; const MAX_CLIP = 25 * 1024 * 1024;
let on = false;
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('market.product_media') IS NOT NULL AS ok`)).rows[0].ok; return on; };
const clipsOk = () => storage.driverName() === 's3' || process.env.NODE_ENV !== 'production';

/** ดูชนิดจากเนื้อไฟล์จริง ไม่เชื่อที่เบราว์เซอร์บอก */
const typeOf = (b) => (b.length > 64 && b.toString('latin1', 4, 8) === 'ftyp' ? ['video/mp4', 'mp4'] : b.length > 64 && b.readUInt32BE(0) === 0x1a45dfa3 ? ['video/webm', 'webm'] : null);
/** ข้อมูลของรอบนั้นที่ร้านแจ้ง: gross_kg รวมกล่อง · net_kg เฉพาะเนื้อ (ต่อหน่วยขาย) · grown_country, grown_city แหล่งปลูก · size_no ขนาดหรือเบอร์ · grade A B C และ cond_note สภาพของรอบนั้น · made_at โรงเชือด (db/grant_market_meat_ck1.sql) — เก็บที่ล็อตและรายการในตู้ */
const FACTS = ['gross_kg', 'net_kg', 'grown_country', 'grown_city', 'size_no', 'grade', 'cond_note', 'made_at'];
const MEAT = ['fresh_chicken', 'fresh_pork'];
let meat = false;
/** รัน grant_market_meat_ck1.sql แล้วหรือยัง · ยังไม่รัน = ไม่บันทึกโรงเชือด ส่วนอื่นทำงานตามปกติ */
const meatReady = async (c) => { if (!meat) meat = (await c.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'market' AND table_name IN ('lot', 'tail_line') AND column_name = 'made_at'`)).rows[0].n === 2; return meat; };
const cols = async (c) => (await meatReady(c) ? FACTS : FACTS.filter((k) => k !== 'made_at'));
function facts(x, at = (k) => k) {
  const kg = (k) => M.num(x && x[k], at(k), { above: true, max: 100000, required: false }); const say = (k, max, min = 2) => (M.str(x && x[k]) ? M.text(x[k], at(k), min, max) : null);
  const f = { gross_kg: kg('gross_kg'), net_kg: kg('net_kg'), grown_country: say('grown_country', 60), grown_city: say('grown_city', 100), size_no: say('size_no', 60, 1), grade: M.str(x && x.grade) || null, cond_note: say('cond_note', 300), made_at: say('made_at', 120) }; if (f.grade !== null && !['A', 'B', 'C'].includes(f.grade)) bad(at('grade')); if (f.gross_kg !== null && f.net_kg !== null && f.net_kg > f.gross_kg) bad(at('net_kg'), { reason: 'over_gross' }); return f;
}
const sent = (x) => FACTS.some((k) => x && x[k] !== undefined);
const pick = (r) => { if (!r) return null; const f = Object.fromEntries(FACTS.map((k) => [k, r[k] === undefined || r[k] === '' ? null : r[k]])); return FACTS.some((k) => f[k] !== null) ? f : null; };
const setLot = async (c, lot, f) => { const F = await cols(c); return c.query(`UPDATE market.lot SET ${F.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE lot_id = $1`, [lot, ...F.map((k) => f[k])]); };
async function setLine(c, tail, product, f) { const F = await cols(c); for (const t of ['tail_line', 'lot']) await c.query(`UPDATE market.${t} SET ${F.map((k, i) => `${k} = $${i + 3}`).join(', ')} WHERE tail_id = $1 AND product_id = $2`, [tail, product, ...F.map((k) => f[k])]); } // eslint-disable-line no-await-in-loop
/** ส่วนของ SELECT: ใช้ได้ทั้งก่อนและหลังรัน SQL · a = ชื่อย่อของตารางล็อตหรือรายการในตู้ */
const SQL = (a) => `(to_jsonb(${a})->>'gross_kg')::float8 AS gross_kg, (to_jsonb(${a})->>'net_kg')::float8 AS net_kg, to_jsonb(${a})->>'grown_country' AS grown_country, to_jsonb(${a})->>'grown_city' AS grown_city, to_jsonb(${a})->>'size_no' AS size_no, to_jsonb(${a})->>'grade' AS grade, to_jsonb(${a})->>'cond_note' AS cond_note, to_jsonb(${a})->>'made_at' AS made_at`;
/** ข้อมูลของที่ผู้ซื้อจะได้: ของในตู้ใช้ของรายการนั้น · ของหน้าแผงใช้ล็อตที่ขายก่อน */
async function factsOf(c, product, branch, tail = null) {
  if (!await ready(c)) return null; const r = (await c.query(tail ? `SELECT ${SQL('l')} FROM market.tail_line l WHERE l.tail_id = $2 AND l.product_id = $1` : `SELECT ${SQL('l')}, CASE WHEN p.category_code = ANY($3::text[]) THEN to_char(l.produced_on, 'YYYY-MM-DD') END AS made_on FROM market.lot l JOIN market.product p USING (product_id) WHERE l.product_id = $1 AND l.branch_id = $2 AND l.tail_id IS NULL AND l.status = 'ok' AND l.on_hand > l.reserved AND (l.expires_on IS NULL OR l.expires_on >= (now() AT TIME ZONE 'Asia/Bangkok')::date) ORDER BY l.expires_on NULLS LAST, l.created_at LIMIT 1`, tail ? [product, tail] : [product, branch, MEAT])).rows[0]; const f = pick(r); return r && r.made_on ? { ...(f || {}), made_on: r.made_on } : f;
}
/** ข้อมูลของรอบนี้แทนข้อมูลเดิมของสินค้าในเรื่องเดียวกัน ผู้ซื้อจึงไม่เห็นสองค่าที่ขัดกัน */
const SAME = { grade: 'grade', size: 'size_no', net_kg: 'net_kg', country: 'grown_country' };
const hides = (f) => (key) => Boolean(f && SAME[key] && f[SAME[key]]);
const thDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('th-TH', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
/** บันทึกติดไปกับคำสั่งซื้อ ใช้อ้างอิงเมื่อของไม่ตรง */
const asSpec = (f, unit, fruit) => (f ? [['gross_kg', `น้ำหนักรวมกล่องต่อ${unit}`, 'กก.'], ['net_kg', `${fruit ? 'น้ำหนักเนื้อผลไม้' : 'น้ำหนักสุทธิ'}ต่อ${unit}`, 'กก.'], ['made_on', 'วันเชือด', null], ['made_at', 'โรงเชือด', null], ['grown_country', 'ประเทศที่ปลูกหรือผลิต', null], ['grown_city', f.made_on || f.made_at ? 'จังหวัดที่เลี้ยง' : 'เมืองหรือจังหวัดที่ปลูก', null], ['size_no', 'ขนาดหรือเบอร์', null], ['grade', 'เกรดที่ร้านแจ้ง', null], ['cond_note', 'สภาพที่ร้านแจ้ง', null]].filter(([k]) => f[k]).map(([k, label, u]) => ({ label, unit: u, value: k === 'made_on' ? thDay(f[k]) : f[k] })) : []);
const list = async (c, ids, limit = MAX) => {
  const out = new Map(ids.map((i) => [i, []])); if (!ids.length || !await ready(c)) return out;
  for (const r of (await c.query('SELECT media_id, product_id, kind, url, seconds, created_at FROM market.product_media WHERE product_id = ANY($1::uuid[]) AND removed_at IS NULL ORDER BY created_at DESC, media_id', [ids])).rows) { const { product_id: p, ...m } = r; if (out.get(p).length < limit) out.get(p).push(m); } return out;
};
const room = async (c, id) => { if (!await ready(c)) fail(409, 'media_not_ready'); if ((await c.query('SELECT count(*)::int AS n FROM market.product_media WHERE product_id = $1 AND removed_at IS NULL', [id])).rows[0].n >= MAX) fail(409, 'media_limit', { limit: MAX }); };
const add = async (c, p, kind, url, seconds, actor) => {
  const r = (await c.query('INSERT INTO market.product_media (product_id, org_id, kind, url, seconds, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING media_id, kind, url, seconds, created_at', [p.product_id, p.org_id, kind, url, seconds, actor])).rows[0];
  if (kind === 'photo') await c.query('UPDATE market.product SET photo_url = COALESCE(photo_url, $2), updated_at = now() WHERE product_id = $1', [p.product_id, url]); return r;   // สินค้าที่ยังไม่มีรูปหลักใช้รูปแรก
};
async function photo(c, p, value, actor, req) {
  await room(c, p.product_id); let url; try { url = await media.acceptImage(c, value, { ownerOrgId: p.org_id, source: 'market.product_media', req, required: true }); } catch (e) { if (e.expose) fail(400, e.expose.error); throw e; }
  if (url.length > 1500000) fail(400, 'photo_too_large'); return add(c, p, 'photo', url, null, actor);
}
/** ตรวจคลิปก่อนเปิดธุรกรรม · คืน { buffer, type, ext, seconds } */
function readClip(buffer, seconds) {
  if (!clipsOk()) fail(409, 'clip_storage_missing'); if (!Buffer.isBuffer(buffer) || !buffer.length) bad('clip'); if (buffer.length > MAX_CLIP) fail(413, 'clip_too_large', { mb: MAX_CLIP / 1048576 });
  const t = typeOf(buffer); if (!t) fail(400, 'clip_type'); const s = Math.round(Number(seconds)); if (!(s >= 1 && s <= 60)) fail(400, 'clip_too_long', { seconds: 60 }); return { buffer, type: t[0], ext: t[1], seconds: s };
}
/** f = ไฟล์ที่บันทึกแล้ว (storage.saveFile) */
async function clip(c, p, k, f, actor, req) { await room(c, p.product_id); return add(c, p, 'clip', await media.register(c, f, k.type, k.ext, { ownerOrgId: p.org_id, source: 'market.product_media', req }), k.seconds, actor); }
/** คืน path ของไฟล์ที่ต้องลบหลังธุรกรรมสำเร็จ */
async function remove(c, p, id) {
  const m = isUuid(id) && await ready(c) ? (await c.query('UPDATE market.product_media SET removed_at = now() WHERE media_id = $1 AND product_id = $2 AND removed_at IS NULL RETURNING url', [id, p.product_id])).rows[0] : null; if (!m) fail(404, 'media_not_found');
  await c.query(`UPDATE market.product SET photo_url = (SELECT z.url FROM market.product_media z WHERE z.product_id = $1 AND z.kind = 'photo' AND z.removed_at IS NULL ORDER BY z.created_at DESC LIMIT 1), updated_at = now() WHERE product_id = $1 AND photo_url = $2`, [p.product_id, m.url]);
  return media.pathOf(c, m.url);
}
module.exports = { MEAT, meatReady, facts, sent, pick, setLot, setLine, factsOf, hides, asSpec, SQL, MAX_CLIP, ready, clipsOk, list, photo, readClip, clip, remove };
