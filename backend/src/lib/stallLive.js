/**
 * AgroLink Live: แผงค้าแจ้งรอบ Live ที่ถ่ายผ่าน Facebook YouTube หรือ TikTok (db/grant_market_stall_live_sl1.sql)
 *   AgroLink เก็บเฉพาะลิงก์ ไม่ถ่ายทอดภาพเอง · แผงต้องเปิดหน้าร้านจาก QR แล้ว (lib/smartStall.js) และไม่ใช่ร้านเฉพาะสมาชิก
 *   plan() ตั้งรอบไว้ก่อนหรือเริ่มเลย · act() start | end | cancel | edit | pin = สินค้าที่กำลังขายอยู่ตอนนี้ · รอบที่ลืมปิดถือว่าจบเองเมื่อครบ 6 ชั่วโมง
 *   เริ่ม Live แจ้งครั้งเดียวต่อรอบ เฉพาะผู้ติดตามที่กดรับแจ้ง Live เอง
 *   สวิตช์ market.setting.live_open เริ่มที่ปิด · ยังไม่รัน SQL = ทุกอย่างเหมือนเดิม
 */
const M = require('./marketCore');
const WN = require('./workNotify');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, text, isUuid } = M;
const SS = () => require('./smartStall'); // eslint-disable-line global-require
const ST = () => require('./store'); // eslint-disable-line global-require
const HOURS = 6; const LATE = 3; const AHEAD = 30; const MAX = 10;
const NOW = `v.status = 'live' AND v.live_at > now() - interval '${HOURS} hours'`;
const NEXT = `v.status = 'planned' AND v.starts_at > now() - interval '${LATE} hours'`;
let on = false;
async function ready(c) { if (!on) on = (await c.query(`SELECT to_regclass('market.stall_live') IS NOT NULL AS ok`)).rows[0].ok; return on; }
const isOpen = async (c) => (await ready(c)) && (await SS().isOpen(c)) && (await c.query('SELECT live_open AS ok FROM market.setting WHERE id = 1')).rows[0].ok;

/** ลิงก์ที่รับ: เฉพาะหน้า Live หรือวิดีโอของสามเว็บนี้ · embed = เปิดดูในหน้า AgroLink ได้ ไม่มี = ต้องเปิดที่เว็บหรือแอปนั้น */
function link(v) {
  let u; try { u = new URL(str(v)); } catch (e) { return bad('url'); } const h = u.hostname.toLowerCase().replace(/^(www|m|web|mbasic)\./, ''); const p = u.pathname.replace(/\/+$/, '');
  if (u.protocol !== 'https:' || u.username || u.password || u.port || str(v).length > 500) bad('url');
  if (h === 'youtube.com' || h === 'youtu.be') { const id = h === 'youtu.be' ? p.slice(1) : p === '/watch' ? u.searchParams.get('v') : (/^\/live\/([^/]+)$/.exec(p) || [])[1]; if (!/^[\w-]{11}$/.test(id || '')) bad('url'); return { provider: 'youtube', url: `https://www.youtube.com/watch?v=${id}` }; }
  if (h === 'facebook.com') {
    const id = ['/watch', '/watch/live'].includes(p) ? u.searchParams.get('v') : null; if (/^\d{6,25}$/.test(id || '')) return { provider: 'facebook', url: `https://www.facebook.com/watch/?v=${id}` };
    const m = /^\/([\w.-]{1,80})\/videos\/(?:[^/]{1,200}\/)?(\d{6,25})$/.exec(p); if (m) return { provider: 'facebook', url: `https://www.facebook.com/${m[1]}/videos/${m[2]}/` };
    if (/^\/share\/(v\/)?[\w-]{6,40}$/.test(p) || /^\/[\w.-]{1,80}\/live(_videos)?$/.test(p)) return { provider: 'facebook', url: `https://www.facebook.com${p}/` }; bad('url');
  }
  if (h === 'fb.watch' && /^\/[\w-]{4,40}$/.test(p)) return { provider: 'facebook', url: `https://fb.watch${p}/` };
  if (h === 'tiktok.com' && /^\/@[\w.-]{2,40}(\/live)?$/.test(p)) return { provider: 'tiktok', url: `https://www.tiktok.com${p.replace(/\/live$/, '')}/live` };
  if (['vt.tiktok.com', 'vm.tiktok.com'].includes(h) && /^\/[\w-]{5,40}$/.test(p)) return { provider: 'tiktok', url: `https://${h}${p}/` };
  return bad('url');
}
function embed(r) {
  if (r.provider === 'youtube') return `https://www.youtube-nocookie.com/embed/${r.url.slice(-11)}?autoplay=1&playsinline=1&rel=0`;
  if (r.provider === 'facebook' && /\/videos\/\d+\/$|\/watch\/\?v=\d+$/.test(r.url)) return `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(r.url)}&show_text=false&autoplay=true`;
  return null;
}
const view = (r) => ({ live_id: r.live_id, title: r.title, provider: r.provider, url: r.url, embed: embed(r), since: r.live_at, pin: r.pin_product_id });

// ------------------------------------------------------------------ ฝั่งร้าน
const SOLD = `(SELECT json_build_object('orders', count(*)::int, 'amount', COALESCE(sum(m.goods), 0)::float8) FROM market.sale s JOIN market.v_sale_money m USING (sale_id) WHERE s.branch_id = v.branch_id AND s.status NOT IN ('rejected', 'cancelled', 'expired') AND s.created_at >= v.live_at AND s.created_at < COALESCE(v.ended_at, v.live_at + interval '${HOURS} hours'))`;
async function forSeller(c, me, x) {
  if (!(await isOpen(c))) return { ready: false, branches: [], live: [], planned: [], past: [] }; const a = [me, x.branches]; const MINE = 'v.org_id = $1 AND ($2::uuid[] IS NULL OR v.branch_id = ANY($2::uuid[]))';
  const branches = (await c.query(`SELECT b.branch_id, b.name, g.slug, COALESCE(g.status = 'open' AND g.visible, false) AS ok, g.status AS page_status, (SELECT count(*)::int FROM market.stall_follow f WHERE f.branch_id = b.branch_id AND f.lives) AS told_to FROM market.branch b LEFT JOIN market.stall_page g USING (branch_id) WHERE b.org_id = $1 AND b.kind = 'shop' AND b.status = 'active' AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) ORDER BY b.branch_code`, a)).rows;
  const get = async (w, more = '') => (await c.query(`SELECT v.live_id, v.branch_id, b.name AS branch_name, v.title, v.provider, v.url, v.starts_at, v.live_at, COALESCE(v.ended_at, CASE WHEN v.status = 'live' AND v.live_at <= now() - interval '${HOURS} hours' THEN v.live_at + interval '${HOURS} hours' END) AS ended_at, v.status, v.pin_product_id AS pin, v.told, v.reason${more} FROM market.stall_live v JOIN market.branch b USING (branch_id) WHERE ${MINE} AND ${w}`, a)).rows;
  const live = await get(`${NOW} ORDER BY v.live_at`, `, ${SOLD} AS sold`); const shut = await ST().closed(c, me);
  for (const v of live) v.products = (await c.query(`SELECT p.product_id, p.name, p.unit, p.photo_url, p.category_code, market.available(p.product_id, pb.branch_id)::float8 AS available FROM market.product_branch pb JOIN market.product p USING (product_id) WHERE pb.branch_id = $1 AND pb.selling AND p.status = 'active' AND p.fuel_type IS NULL ORDER BY (market.available(p.product_id, pb.branch_id) <= 0), p.name LIMIT 80`, [v.branch_id])).rows; // eslint-disable-line no-await-in-loop
  return { ready: true, private: Boolean(shut && shut.mode === 'private'), hours: HOURS, branches: branches.map(({ slug, ...b }) => ({ ...b, url: slug && b.ok ? SS().urlOf(slug) : null })), live, planned: await get(`${NEXT} ORDER BY v.starts_at`), past: await get(`NOT (${NOW}) AND NOT (${NEXT}) AND v.live_at IS NOT NULL AND v.created_at > now() - interval '60 days' ORDER BY v.live_at DESC LIMIT 20`, `, ${SOLD} AS sold`) };
}
const when = (v) => { const d = new Date(str(v)); if (!str(v) || Number.isNaN(+d) || d < Date.now() - 6e5 || d > Date.now() + AHEAD * 864e5) bad('starts_at'); return d; };
const titleOf = (v) => { const t = text(v, 'title', 3, 120); if (/[<>\u0000-\u001f]/.test(t)) bad('title'); return t; }; // eslint-disable-line no-control-regex
async function can(c, me, branch) {
  if (!(await isOpen(c))) fail(503, 'live_not_ready'); const shut = await ST().closed(c, me); if (shut && shut.mode === 'private') fail(409, 'live_private');
  if (branch.status !== 'active' || !(await c.query(`SELECT 1 FROM market.stall_page WHERE branch_id = $1 AND status = 'open' AND visible`, [branch.branch_id])).rowCount) fail(409, 'stall_not_open');
}
async function start(c, me, branch, v, actor) {
  await c.query(`UPDATE market.stall_live SET status = 'ended', ended_at = LEAST(now(), live_at + interval '${HOURS} hours'), updated_at = now() WHERE branch_id = $1 AND status = 'live'`, [branch.branch_id]);
  await c.query(`UPDATE market.stall_live SET status = 'live', provider = $2, url = $3, live_at = now(), updated_at = now() WHERE live_id = $1`, [v.live_id, v.provider, v.url]);
  const told = await SS().tellLive(c, me, branch, v); await c.query('UPDATE market.stall_live SET told = $2 WHERE live_id = $1', [v.live_id, told]);
  await M.log(c, { org: me, branch: branch.branch_id, subject: 'branch', id: branch.branch_id, action: 'live_start', detail: { name: branch.name, title: v.title, url: v.url }, actor });
}
/** ตั้งรอบ: มี starts_at = ตั้งไว้ก่อน ใส่ลิงก์ทีหลังได้ · ไม่มี = เริ่มเดี๋ยวนี้ ต้องมีลิงก์ */
async function plan(c, me, branch, b, actor) {
  await can(c, me, branch); const title = titleOf(b.title); const l = str(b.url) ? link(b.url) : { provider: null, url: null }; const later = str(b.starts_at) ? when(b.starts_at) : null; if (!later && !l.url) bad('url');
  if (later && (await c.query(`SELECT count(*)::int AS n FROM market.stall_live v WHERE v.branch_id = $1 AND ${NEXT}`, [branch.branch_id])).rows[0].n >= MAX) fail(409, 'live_limit', { max: MAX });
  const v = (await c.query('INSERT INTO market.stall_live (branch_id, org_id, title, provider, url, starts_at, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *', [branch.branch_id, me, title, l.provider, l.url, later || new Date(), actor])).rows[0];
  if (later) await M.log(c, { org: me, branch: branch.branch_id, subject: 'branch', id: branch.branch_id, action: 'live_plan', detail: { name: branch.name, title }, actor }); else await start(c, me, branch, v, actor);
}
async function act(c, me, x, id, what, b, actor, branchOf) {
  const v = isUuid(str(id)) && (await ready(c)) ? (await c.query('SELECT * FROM market.stall_live WHERE live_id = $1 AND org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) FOR UPDATE', [id, me, x.branches])).rows[0] : null; if (!v) fail(404, 'live_not_found');
  const need = (s) => { if (v.status !== s) fail(409, 'wrong_status', { status: v.status }); }; const save = (set, args) => c.query(`UPDATE market.stall_live SET ${set}, updated_at = now() WHERE live_id = $1`, [v.live_id, ...args]);
  if (what === 'start') { need('planned'); const br = await branchOf(v.branch_id); await can(c, me, br); const l = str(b.url) ? link(b.url) : v; if (!l.url) bad('url'); await start(c, me, br, { ...v, provider: l.provider, url: l.url }, actor); return; }
  if (what === 'edit') {
    if (!['planned', 'live'].includes(v.status)) fail(409, 'wrong_status', { status: v.status }); const l = str(b.url) ? link(b.url) : { provider: null, url: null }; if (v.status === 'live' && !l.url) bad('url');
    await save('title = $2, provider = $3, url = $4, starts_at = $5', [titleOf(b.title), l.provider, l.url, v.status === 'live' ? v.starts_at : when(b.starts_at)]); return;
  }
  if (what === 'end') { need('live'); await save(`status = 'ended', ended_at = LEAST(now(), live_at + interval '${HOURS} hours')`, []); await M.log(c, { org: me, branch: v.branch_id, subject: 'branch', id: v.branch_id, action: 'live_end', detail: { title: v.title }, actor }); return; }
  if (what === 'cancel') { need('planned'); await save(`status = 'cancelled'`, []); return; }
  if (what === 'pin') { need('live'); const p = str(b.product_id) || null; if (p && !(isUuid(p) && (await c.query('SELECT 1 FROM market.product_branch pb JOIN market.product p USING (product_id) WHERE p.product_id = $1 AND p.org_id = $2 AND pb.branch_id = $3 AND pb.selling', [p, me, v.branch_id])).rowCount)) fail(404, 'product_not_found'); await save('pin_product_id = $2', [p]); return; }
  bad('action');
}

// ------------------------------------------------------------------ หน้าสาธารณะ
/** Live ของแผงนี้สำหรับหน้าร้าน { now, next } · ปิดสวิตช์ = null */
async function forPage(c, branch) {
  if (!(await isOpen(c))) return null; const a = (await c.query(`SELECT v.* FROM market.stall_live v WHERE v.branch_id = $1 AND ${NOW}`, [branch])).rows[0]; const n = (await c.query(`SELECT v.title, v.provider, v.starts_at FROM market.stall_live v WHERE v.branch_id = $1 AND ${NEXT} ORDER BY v.starts_at LIMIT 1`, [branch])).rows[0];
  return { now: a ? view(a) : null, next: n || null };
}
/** ถามซ้ำระหว่างดู: เบากว่าโหลดทั้งหน้าร้าน */
async function ofSlug(c, slug) { const s = str(slug).toUpperCase(); const g = /^[A-HJ-NP-Z2-9]{7}$/.test(s) && (await isOpen(c)) ? (await c.query(`SELECT b.branch_id, b.org_id FROM ${SS().FROM} WHERE g.slug = $1 AND g.status = 'open' AND g.visible AND b.status = 'active' AND ${SS().SELLS}`, [s])).rows[0] : null; if (!g) fail(404, 'stall_not_found'); const shut = await ST().closed(c, g.org_id); return shut && shut.mode === 'private' ? { now: null, next: null } : forPage(c, g.branch_id); }
/** หน้า AgroLink Live: แผงที่กำลัง Live และรอบถัดไป */
async function list(c) {
  if (!(await isOpen(c))) return { open: false, live: [], next: [] }; const out = { open: true, live: [], next: [] }; const shut = new Map();
  for (const [k, w, n] of [['live', `${NOW} ORDER BY v.live_at DESC`, 60], ['next', `${NEXT} ORDER BY v.starts_at`, 60]]) {
    /* eslint-disable no-await-in-loop, no-continue */
    const rows = (await c.query(`SELECT v.title, v.provider, v.starts_at, v.live_at AS since, b.org_id, b.branch_id, g.slug, b.name, b.province_code, ${SS().PLACE} AS place FROM market.stall_live v JOIN ${SS().FROM} ON b.branch_id = v.branch_id WHERE g.status = 'open' AND g.visible AND b.status = 'active' AND ${SS().SELLS} AND ${w} LIMIT ${n}`)).rows;
    for (const r of rows) {
      if (!shut.has(r.org_id)) { const s = await ST().closed(c, r.org_id); shut.set(r.org_id, Boolean(s && s.mode === 'private')); } if (shut.get(r.org_id)) continue;
      const goods = (await c.query(`SELECT p.name, p.photo_url, p.category_code FROM market.product_branch pb JOIN market.product p USING (product_id) WHERE pb.branch_id = $1 AND pb.selling AND p.status = 'active' AND p.fuel_type IS NULL AND market.available(p.product_id, pb.branch_id) > 0 ORDER BY (p.photo_url IS NULL), p.name LIMIT 4`, [r.branch_id])).rows; const { org_id: _o, branch_id: _b, province_code: pv, ...v } = r; out[k].push({ ...v, province: TH_PROVINCE_NAME[pv], goods });
    }
    /* eslint-enable no-await-in-loop, no-continue */
  }
  return out;
}

// ------------------------------------------------------------------ ส่วนกลาง
async function admin(c) {
  if (!(await ready(c))) return null; const rows = (await c.query(`SELECT v.live_id, v.title, v.provider, v.url, v.starts_at, v.live_at, v.status, v.told, b.name, b.province_code, g.slug, o.org_name AS seller, ${SOLD} AS sold FROM market.stall_live v JOIN market.branch b USING (branch_id) JOIN identity.organization o ON o.org_id = b.org_id LEFT JOIN market.stall_page g ON g.branch_id = b.branch_id WHERE (${NOW}) OR (${NEXT}) ORDER BY (v.status <> 'live'), v.starts_at LIMIT 200`)).rows;
  return { open: (await c.query('SELECT live_open AS ok FROM market.setting WHERE id = 1')).rows[0].ok, rows: rows.map((r) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] })) };
}
async function saveSetting(c, b) { if (!(await ready(c))) fail(503, 'live_not_ready'); if (typeof b.open !== 'boolean') bad('open'); await c.query('UPDATE market.setting SET live_open = $1 WHERE id = 1', [b.open]); }
async function stop(c, id, b, actor) {
  const v = isUuid(str(id)) && (await ready(c)) ? (await c.query('SELECT v.*, b.name FROM market.stall_live v JOIN market.branch b USING (branch_id) WHERE v.live_id = $1 FOR UPDATE OF v', [id])).rows[0] : null; if (!v) fail(404, 'live_not_found'); if (!['planned', 'live'].includes(v.status)) fail(409, 'wrong_status', { status: v.status }); const reason = text(b.reason, 'reason', 3, 300);
  await c.query(`UPDATE market.stall_live SET status = 'stopped', reason = $2, ended_at = CASE WHEN live_at IS NULL THEN NULL ELSE now() END, updated_at = now() WHERE live_id = $1`, [v.live_id, reason]); await M.log(c, { org: v.org_id, branch: v.branch_id, subject: 'branch', id: v.branch_id, action: 'live_stop', detail: { title: v.title, reason }, actor });
  await WN.add(c, { org: v.org_id }, { kind: 'stall_page', id: v.branch_id }, 'ส่วนกลางหยุดรอบ Live', `${v.name} ${v.title}: ${reason}`.slice(0, 500), '/inputsupplier/market.html#live');
}
module.exports = { ready, isOpen, link, embed, forSeller, plan, act, forPage, ofSlug, list, admin, saveSetting, stop };
