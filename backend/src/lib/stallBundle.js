/**
 * แผงค้าอัจฉริยะ รอบ 3: ซื้อหลายแผง ผู้รวบรวมเดินรับทีละแผง ส่งเที่ยวเดียว (Smart Stall SDS v1.0 · F09 · db/grant_market_smart_stall_ss3.sql)
 *   ผู้รวบรวม   องค์กรที่ส่วนกลางตรวจแล้ว ตั้งจุดรวม รัศมี ค่ารวบรวม ค่าส่งรายจังหวัด และเวลาตัดรอบเอง · ผู้ซื้อเห็นยอดรวมก่อนสั่ง
 *   คำสั่งซื้อ   แยกใบต่อแผงเหมือนเดิม จ่ายแต่ละร้านตรง · ทุกใบผูกเลขชุดเดียวกัน (MG-) · ค่ารถคิดครั้งเดียวต่อชุด
 *   รับของ       ร้านเปิดรหัสหรือคิวอาร์ในคำสั่งซื้อ คนเดินรับสแกน = ของออกจากร้านจริง (marketSale.send ตัวเดิม) · ยังไม่ยืนยัน ชั่ง หรือจ่าย = รับไม่ได้
 *   แผงขาด      ผู้ซื้อเลือกตอนสั่ง: ถามก่อน หรือส่งเท่าที่ได้ · ยอดคิดใหม่ตามแผงที่เหลือ ไม่เกินยอดที่ตกลงไว้
 *   เปลี่ยนเวลาถึงต้องให้ผู้ซื้อตกลง · ผู้รวบรวมยกเลิกได้ก่อนรับของชิ้นแรก คำสั่งซื้อกลับเป็นแบบผู้ซื้อหารถเอง
 *   เงินค่ารวบรวมและค่าส่งโอนตรงระหว่างผู้ซื้อกับผู้รวบรวม AgroLink ไม่ถือเงินและยังไม่คิดค่าธรรมเนียมส่วนนี้
 * ลำดับการล็อก: คำสั่งซื้อ → ชุด · สวิตช์ market.setting.bundle_open เริ่มที่ปิด · ยังไม่รัน SQL = ทุกอย่างเหมือนเดิม
 */
const crypto = require('crypto');
const M = require('./marketCore');
const RD = require('./roadDistance');
const PP = require('./promptpay');
const WN = require('./workNotify');
const storage = require('./storage');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, text, num, isUuid } = M; const S = () => require('./marketSale'); // eslint-disable-line global-require
const cents = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100; const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000; const baht = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const HM = /^([01]\d|2[0-3]):[0-5]\d$/; const PHONE = /^\+?[0-9]{9,12}$/; const TRIES = 5; const REST = 10; const BEST = 3; const TEMPS = ['normal', 'chilled', 'frozen']; const TEMP_TH = { normal: 'อุณหภูมิปกติ', chilled: 'แช่เย็น', frozen: 'แช่แข็ง' };
const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, ''); const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
let on = false;
async function ready(c) { if (!on) on = (await c.query(`SELECT to_regclass('market.bundle_pay') IS NOT NULL AS ok`)).rows[0].ok; return on; }
const isOpen = async (c) => (await ready(c)) && (await c.query('SELECT bundle_open AS ok FROM market.setting WHERE id = 1')).rows[0].ok;
const need = async (c) => { if (!(await ready(c))) fail(503, 'bundle_not_ready'); };
const code3 = (name) => Object.keys(TH_PROVINCE_NAME).find((k) => TH_PROVINCE_NAME[k] === str(name)) || null;
const when = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); const span = (a, b) => `${when(a)}–${new Date(b).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' })} น.`;
const meters = (a, b) => { const r = Math.PI / 180; const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2; return 12742000 * Math.asin(Math.sqrt(h)); };
/** ของเก็บแบบไหน ดูจากช่วงอุณหภูมิที่ร้านกำหนดในสินค้า */
const tempOf = (l) => (l.hi === null || l.hi === undefined ? 'normal' : Number(l.hi) <= -10 ? 'frozen' : Number(l.hi) <= 10 ? 'chilled' : 'normal');

// ------------------------------------------------------------------ ผู้รวบรวมตั้งบริการ
const PROFILE = `org_id, name, phone, address, province_code, lat::float8 AS lat, lng::float8 AS lng, radius_m, base_fee::float8 AS base_fee, stall_fee::float8 AS stall_fee, temps, pay_when, days, to_char(cutoff, 'HH24:MI') AS cutoff, promptpay_id, bank_name, account_no, account_name, paused, status, reason, requested_at, decided_by, decided_at`;
const AREA = `province_code, price_by, price::float8 AS price, min_charge::float8 AS min_charge, max_kg::float8 AS max_kg, lead_days, to_char(arrive_from, 'HH24:MI') AS arrive_from, to_char(arrive_to, 'HH24:MI') AS arrive_to`;
const areasOf = async (c, org) => (await c.query(`SELECT ${AREA} FROM market.bundler_area WHERE org_id = $1 ORDER BY province_code`, [org])).rows;
async function profile(c, me) {
  if (!(await ready(c))) return { ready: false, open: false }; const p = (await c.query(`SELECT ${PROFILE} FROM market.bundler WHERE org_id = $1`, [me])).rows[0] || null;
  return { ready: true, open: await isOpen(c), profile: p && { ...p, province: TH_PROVINCE_NAME[p.province_code], areas: (await areasOf(c, me)).map((a) => ({ ...a, province: TH_PROVINCE_NAME[a.province_code] })) } };
}
/** จุดรวม รัศมี หรือชื่อเปลี่ยน = ส่วนกลางตรวจใหม่ · ราคาและเวลาเปลี่ยนได้เอง มีผลกับใบเสนอราคาใหม่เท่านั้น */
async function saveProfile(c, me, b, actor) {
  if (!(await isOpen(c))) fail(503, 'bundle_not_ready'); if ((await c.query('SELECT kyb_status FROM identity.organization WHERE org_id = $1', [me])).rows[0].kyb_status !== 'Verified') fail(403, 'kyb_not_verified'); const old = (await c.query(`SELECT ${PROFILE} FROM market.bundler WHERE org_id = $1 FOR UPDATE`, [me])).rows[0]; if (old && old.status === 'blocked') fail(409, 'bundler_blocked', { reason: old.reason });
  const pt = RD.cleanPoint(b); if (!pt) bad('lat'); const prov = code3(b.province) || bad('province'); const phone = str(b.phone).replace(/[\s-]/g, ''); if (!PHONE.test(phone)) bad('phone'); const temps = TEMPS.filter((t) => (Array.isArray(b.temps) ? b.temps : []).includes(t)); if (!temps.length) bad('temps'); const days = [...new Set((Array.isArray(b.days) ? b.days : []).map(Number))].sort(); if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) bad('days'); if (!HM.test(str(b.cutoff))) bad('cutoff'); if (!['before', 'after'].includes(b.pay_when)) bad('pay_when');
  const pid = str(b.promptpay_id).replace(/[\s-]/g, '') || null; if (pid && !/^(0\d{9}|\d{13})$/.test(pid)) bad('promptpay_id'); const accNo = text(b.account_no, 'account_no', 0, 30); const bank = text(b.bank_name, 'bank_name', accNo ? 2 : 0, 60); if (!pid && !accNo) bad('promptpay_id'); const accName = text(b.account_name, 'account_name', 2, 120);
  const areas = (Array.isArray(b.areas) ? b.areas : []).map((a, i) => { const k = (f) => `areas.${i + 1}.${f}`; const p = code3(a.province) || bad(k('province')); if (!['order', 'kg'].includes(a.price_by)) bad(k('price_by')); const lead = num(a.lead_days, k('lead_days'), { min: 0, max: 7, dp: 0 }); if (!HM.test(str(a.arrive_from))) bad(k('arrive_from')); if (!HM.test(str(a.arrive_to)) || a.arrive_to <= a.arrive_from) bad(k('arrive_to')); if (lead === 0 && a.arrive_from <= str(b.cutoff)) bad(k('arrive_from')); return [p, a.price_by, num(a.price, k('price'), { dp: 2, max: 1e6 }), a.price_by === 'kg' ? num(a.min_charge ?? 0, k('min_charge'), { dp: 2, max: 1e6, required: false }) || 0 : 0, num(a.max_kg, k('max_kg'), { above: true, dp: 2, max: 60000, required: false }), lead, a.arrive_from, a.arrive_to]; });
  if (!areas.length || areas.length > 77 || new Set(areas.map((a) => a[0])).size !== areas.length) bad('areas');
  const v = { name: text(b.name, 'name', 2, 120), phone, address: text(b.address, 'address', 2, 300), province_code: prov, lat: pt.lat, lng: pt.lng, radius_m: num(b.radius_m, 'radius_m', { min: 100, max: 5000, dp: 0 }), base_fee: num(b.base_fee, 'base_fee', { dp: 2, max: 1e5 }), stall_fee: num(b.stall_fee, 'stall_fee', { dp: 2, max: 1e5 }), temps, pay_when: b.pay_when, days, cutoff: b.cutoff, promptpay_id: pid, bank_name: bank, account_no: accNo, account_name: accName, paused: b.paused === true };
  const moved = !old || old.name !== v.name || meters(old, v) > 50 || old.radius_m < v.radius_m || old.province_code !== prov || old.address !== v.address; const again = moved || old.status === 'returned'; const cols = Object.keys(v);
  await c.query(`INSERT INTO market.bundler (org_id, updated_by, ${cols.join(', ')}) VALUES ($1, $2, ${cols.map((_, i) => `$${i + 3}`).join(', ')}) ON CONFLICT (org_id) DO UPDATE SET updated_by = EXCLUDED.updated_by, updated_at = now(), ${cols.map((k) => `${k} = EXCLUDED.${k}`).join(', ')}`, [me, actor, ...Object.values(v)]);
  if (old && again) await c.query(`UPDATE market.bundler SET status = 'waiting', reason = NULL, requested_at = now(), decided_by = NULL, decided_at = NULL WHERE org_id = $1`, [me]);
  await c.query('DELETE FROM market.bundler_area WHERE org_id = $1', [me]); for (const a of areas) await c.query('INSERT INTO market.bundler_area (org_id, province_code, price_by, price, min_charge, max_kg, lead_days, arrive_from, arrive_to) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [me, ...a]); // eslint-disable-line no-await-in-loop
  await M.log(c, { org: me, subject: 'bundler', id: me, action: again ? 'asked' : 'updated', detail: { name: v.name }, actor });
}

// ------------------------------------------------------------------ ตัวเลือกในตะกร้าและใบเสนอราคา
/** รอบถัดไปที่ยังทัน: วันให้บริการ ก่อนเวลาตัดรอบ */
function nextRun(p, a, now = new Date()) {
  const th = new Date(+now + 7 * 3600e3); const at = (n, hm) => { const d = new Date(Date.UTC(th.getUTCFullYear(), th.getUTCMonth(), th.getUTCDate() + n)); return { day: d.getUTCDay(), t: new Date(`${d.toISOString().slice(0, 10)}T${hm}:00+07:00`) }; };
  for (let n = 0; n < 15; n += 1) { const k = at(n, p.cutoff); if (p.days.includes(k.day) && +k.t > +now + 15 * 60e3) return { cutoff_at: k.t, arrive_from: at(n + a.lead_days, a.arrive_from).t, arrive_to: at(n + a.lead_days, a.arrive_to).t }; } return null;
}
const priceOf = (t, n, kg) => ({ fee: cents(t.base_fee + t.stall_fee * n), freight: cents(t.price_by === 'kg' ? Math.max(t.price * (kg || 0), t.min_charge) : t.price) });
/** ของในตะกร้าแยกตามแผง · ของที่ต้องใช้วิธีส่งเฉพาะ (เชื้อเพลิง ถัง เลขเครื่อง ชั่งรถ ช่างติดตั้ง) ไปกับผู้รวบรวมไม่ได้ */
async function shopsOf(c, lines) {
  const rows = (await c.query(`SELECT p.product_id, p.name, p.weight_kg::float8 AS kg, p.temp_min_c::float8 AS lo, p.temp_max_c::float8 AS hi, (p.fuel_type IS NOT NULL OR p.tank_type_id IS NOT NULL OR p.weigh_basis IS NOT NULL OR k.serials) AS odd, b.branch_id, b.name AS branch_name, b.lat::float8 AS lat, b.lng::float8 AS lng FROM unnest($1::uuid[], $2::uuid[]) x(product_id, branch_id) JOIN market.product p USING (product_id) JOIN market.category k USING (category_code) JOIN market.branch b ON b.branch_id = x.branch_id AND b.org_id = p.org_id AND b.status = 'active'`, [lines.map((l) => l.product_id), lines.map((l) => l.branch_id)])).rows;
  const by = new Map(); for (const r of rows) { const l = lines.find((x) => x.product_id === r.product_id && x.branch_id === r.branch_id); const g = by.get(r.branch_id) || { branch_id: r.branch_id, name: r.branch_name, lat: r.lat, lng: r.lng, kg: 0, temps: new Set(), odd: false, no_kg: null }; by.set(r.branch_id, g); if (r.odd || l.install) g.odd = true; g.temps.add(tempOf(r)); if (r.kg === null) g.no_kg = g.no_kg || r.name; else g.kg = r3(g.kg + r.kg * l.qty); } return [...by.values()];
}
function fit(p, a, shops) {
  const mine = shops.filter((s) => !s.odd && meters(p, s) <= p.radius_m && [...s.temps].every((t) => p.temps.includes(t))); if (mine.length < 2) return null; const lack = mine.find((s) => s.no_kg); const kg = lack ? null : r3(mine.reduce((n, s) => n + s.kg, 0)); const run = nextRun(p, a);
  const why = kg === null && (a.price_by === 'kg' || a.max_kg !== null) ? 'weight' : a.max_kg !== null && kg > a.max_kg ? 'heavy' : !run ? 'no_run' : null; return { mine, kg, why, item: why === 'weight' ? lack.no_kg : undefined, run, ...(why ? {} : priceOf({ ...p, ...a }, mine.length, kg)) };
}
const OPEN = `SELECT ${PROFILE} FROM market.bundler WHERE status = 'open' AND NOT paused`;
/** ผู้รวบรวมที่รับของในตะกร้านี้และส่งถึงจังหวัดนั้น · จัดอันดับเฉพาะรายที่รู้ยอดรวมครบ ไม่เกิน 3 ราย · ที่เหลือบอกเหตุผล */
async function options(c, b) {
  const none = { best: [], rest: [] }; if (!(await isOpen(c))) return none; const prov = code3(b.province); if (!prov) return none; const lines = (Array.isArray(b.lines) ? b.lines : []).filter((l) => l && isUuid(l.product_id) && isUuid(l.branch_id) && Number(l.qty) > 0).slice(0, 50).map((l) => ({ ...l, qty: Number(l.qty) })); const shops = await shopsOf(c, lines); if (shops.length < 2) return none; const best = []; const rest = [];
  for (const p of (await c.query(OPEN)).rows) {
    const a = (await areasOf(c, p.org_id)).find((x) => x.province_code === prov); const f = a && fit(p, a, shops); if (!f) continue; // eslint-disable-line no-await-in-loop, no-continue
    const o = { org_id: p.org_id, name: p.name, address: p.address, province: TH_PROVINCE_NAME[p.province_code], branches: f.mine.map((s) => s.branch_id), stalls: f.mine.length, of: shops.length, kg: f.kg, temps: p.temps, pay_when: p.pay_when }; if (f.why) rest.push({ ...o, why: f.why, item: f.item, max_kg: a.max_kg }); else best.push({ ...o, fee: f.fee, freight: f.freight, total: cents(f.fee + f.freight), ...f.run });
  }
  best.sort((x, y) => y.stalls - x.stalls || x.total - y.total || x.arrive_from - y.arrive_from); return { best: best.slice(0, BEST), more: Math.max(0, best.length - BEST), rest: rest.slice(0, 5) };
}
/** ใบเสนอราคา: ผู้รวบรวมที่เลือก พร้อมราคาและเวลาที่ล็อกไว้กับใบ · rows = บรรทัดที่ผ่านการตรวจของแล้ว */
async function take(c, v, province, rows) {
  const x = v || {}; if (!(await isOpen(c))) fail(409, 'bundle_closed'); const prov = code3(province); if (!prov) fail(400, 'invalid_delivery', { field: 'province' }); if (!['ask', 'go'].includes(x.short)) bad('bundle.short');
  const p = isUuid(str(x.org_id)) ? (await c.query(`${OPEN} AND org_id = $1`, [str(x.org_id)])).rows[0] : null; const a = p && (await areasOf(c, p.org_id)).find((z) => z.province_code === prov); const f = a && fit(p, a, await shopsOf(c, rows)); if (!f) fail(409, 'bundle_closed'); if (f.why) fail(409, `bundle_${f.why}`, { name: f.item, max_kg: a.max_kg });
  return { org_id: p.org_id, branches: f.mine.map((s) => s.branch_id), kg: f.kg, fee: f.fee, freight: f.freight, total: cents(f.fee + f.freight), short: x.short, ...f.run, terms: { base_fee: p.base_fee, stall_fee: p.stall_fee, price_by: a.price_by, price: a.price, min_charge: a.min_charge, pay_when: p.pay_when, name: p.name, phone: p.phone, address: p.address, lat: p.lat, lng: p.lng } };
}
const forQuote = (q) => (q && q.bundle ? { org_id: q.bundle.org_id, name: q.bundle.terms.name, stalls: q.bundle.branches.length, branches: q.bundle.branches, kg: q.bundle.kg, fee: q.bundle.fee, freight: q.bundle.freight, total: q.bundle.total, short: q.bundle.short, pay_when: q.bundle.terms.pay_when, cutoff_at: q.bundle.cutoff_at, arrive_from: q.bundle.arrive_from, arrive_to: q.bundle.arrive_to } : null);
/** สั่งซื้อแล้ว: เปิดชุดและออกรหัสให้แต่ละแผง · ราคาตามใบเสนอราคา แต่ผู้รวบรวมต้องยังเปิดรับอยู่ */
async function make(c, buyer, q, sales) {
  const b = q.bundle; const p = (await c.query(`SELECT org_id FROM market.bundler WHERE org_id = $1 AND status = 'open' AND NOT paused FOR SHARE`, [b.org_id])).rows[0]; if (!p || new Date(b.cutoff_at) <= new Date()) fail(409, 'bundle_closed'); const mine = sales.filter((s) => b.branches.includes(s.branch_id));
  const r = (await c.query('INSERT INTO market.bundle (org_id, quote_id, buyer_type, buyer_id, buyer_name, deliver_to, terms, agreed, short_rule, cutoff_at, arrive_from, arrive_to) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING bundle_id, bundle_no', [b.org_id, q.quote_id, buyer.type, buyer.id, buyer.name, q.deliver_to, JSON.stringify(b.terms), b.total, b.short, b.cutoff_at, b.arrive_from, b.arrive_to])).rows[0];
  const codes = new Set(); while (codes.size < mine.length) codes.add(String(crypto.randomInt(1e6)).padStart(6, '0')); const list = [...codes]; for (const [i, s] of mine.entries()) { await c.query('INSERT INTO market.bundle_sale (sale_id, bundle_id, code) VALUES ($1, $2, $3)', [s.sale_id, r.bundle_id, list[i]]); await S().say(c, s, 'bundle_in', 'system', { reason: `${b.terms.name} ${r.bundle_no}` }); } // eslint-disable-line no-await-in-loop
  await WN.add(c, { org: b.org_id }, { kind: 'market_bundle', id: r.bundle_id }, 'มีงานรวมของใหม่', `${r.bundle_no} ${mine.length} แผง ส่ง${q.deliver_to.province} ถึง ${span(b.arrive_from, b.arrive_to)} รับของให้ครบก่อน ${when(b.cutoff_at)}`, `/bundler.html#job=${r.bundle_id}`);
}

// ------------------------------------------------------------------ สถานะของชุด
const row = async (c, id, lock = '') => (isUuid(str(id)) && (await ready(c)) ? (await c.query(`SELECT * FROM market.bundle WHERE bundle_id = $1 ${lock}`, [str(id)])).rows[0] : null) || fail(404, 'bundle_not_found');
const LOCK = 'FOR UPDATE';
/** ล็อกคำสั่งซื้อทุกใบก่อนแล้วจึงล็อกชุด */
async function lockAll(c, id) { await row(c, id); await c.query('SELECT 1 FROM market.sale WHERE sale_id IN (SELECT sale_id FROM market.bundle_sale WHERE bundle_id = $1) ORDER BY sale_id FOR UPDATE', [id]); return row(c, id, LOCK); }
async function stallsOf(c, id) {
  const place = (await c.query(`SELECT to_regclass('provincial.wholesale_stall') IS NOT NULL AS ok`)).rows[0].ok ? `(SELECT concat_ws(' ', w.market_name, w.building, CASE WHEN w.stall_no IS NOT NULL THEN 'แผง ' || w.stall_no END) FROM provincial.wholesale_stall w WHERE w.branch_id = b.branch_id)` : 'NULL::text';
  return (await c.query(`SELECT x.sale_id, x.code, x.state, x.left_why, x.boxes, x.issue, x.delivery_id, x.picked_at, s.sale_no, s.status, s.pay_when, s.hold_until, s.weigh_state, s.branch_id, s.seller_org_id, o.org_name AS seller, b.name AS branch_name, ${place} AS place, b.address, b.lat::float8 AS lat, b.lng::float8 AS lng, b.contact_name, b.contact_phone, m.total::float8 AS total, m.balance::float8 AS balance, m.pending::int AS pending, d.status AS trip,
      EXISTS (SELECT 1 FROM market.sale_change h WHERE h.sale_id = s.sale_id AND h.status IN ('open', 'escalated')) AS asking,
      (SELECT json_agg(json_build_object('line_id', l.line_id, 'name', l.name, 'unit', l.unit, 'qty', (l.qty - l.dropped_qty)::float8, 'left', (l.qty - l.moving_qty - l.accepted_qty - l.dropped_qty)::float8, 'kg', l.weight_kg::float8, 'lo', p.temp_min_c::float8, 'hi', p.temp_max_c::float8) ORDER BY l.name) FROM market.sale_line l JOIN market.product p USING (product_id) WHERE l.sale_id = s.sale_id AND l.qty > l.dropped_qty) AS lines
     FROM market.bundle_sale x JOIN market.sale s USING (sale_id) JOIN market.branch b ON b.branch_id = s.branch_id JOIN identity.organization o ON o.org_id = s.seller_org_id JOIN market.v_sale_money m ON m.sale_id = s.sale_id LEFT JOIN market.delivery d ON d.delivery_id = x.delivery_id WHERE x.bundle_id = $1 ORDER BY place NULLS LAST, o.org_name, s.sale_no`, [id])).rows.map((r) => ({ ...r, lines: (r.lines || []).map((l) => ({ ...l, temp: tempOf(l) })) }));
}
/** ยังรับของไม่ได้เพราะอะไร */
const waitOf = (s) => (s.state !== 'waiting' ? null : s.status === 'placed' ? 'shop' : s.weigh_state === 'waiting' ? 'weigh' : s.weigh_state === 'review' ? 'weigh_ok' : s.asking ? 'change' : s.pay_when === 'before' && s.balance > 0 ? 'pay' : s.status !== 'confirmed' ? 'closed' : null);
/** ยอดของชุดตอนนี้: ตามแผงและน้ำหนักที่เหลือ ไม่เกินที่ตกลง · รถออกแล้วใช้ยอดที่ล็อกไว้ */
function dueOf(b, stalls) { if (b.status === 'cancelled') return 0; if (b.final !== null) return Number(b.final); const live = stalls.filter((s) => s.state !== 'left'); if (!live.length) return 0; const p = priceOf(b.terms, live.length, live.reduce((n, s) => n + s.lines.reduce((k, l) => k + (l.kg || 0) * l.qty, 0), 0)); return Math.min(Number(b.agreed), cents(p.fee + p.freight)); }
const paysOf = async (c, id) => (await c.query(`SELECT pay_id, kind, amount::float8 AS amount, method, bank_ref, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, status, reason, created_at FROM market.bundle_pay WHERE bundle_id = $1 ORDER BY created_at DESC`, [id])).rows;
const sumOf = (pays, st) => cents(pays.filter((p) => p.status === st).reduce((n, p) => n + (p.kind === 'pay' ? p.amount : -p.amount), 0));
const say = (c, b, action, actor, detail = {}) => M.log(c, { org: b.org_id, subject: 'bundle', id: b.bundle_id, action, detail: { name: b.bundle_no, ...detail }, actor });
const tell = (c, b, to, title, body) => WN.add(c, to === 'org' ? { org: b.org_id } : WN.who(b.buyer_type, b.buyer_id), { kind: 'market_bundle', id: b.bundle_id }, title, `${b.bundle_no} ${body}`.slice(0, 500), to === 'org' ? `/bundler.html#job=${b.bundle_id}` : `/market.html#bundle=${b.bundle_id}`);
const packs = (stalls) => TEMPS.map((t) => ({ temp: t, name: TEMP_TH[t], items: stalls.filter((s) => s.state !== 'left').flatMap((s) => s.lines.filter((l) => l.temp === t).map((l) => `${l.name} ${baht(l.qty)} ${l.unit}`)) })).filter((p) => p.items.length);
const live = (b) => ['open', 'out'].includes(b.status);

/** side = buyer | org (เจ้าของบริการ) | work (คนเดินรับเปิดจากลิงก์: ไม่เห็นเงิน เห็นที่อยู่ผู้ซื้อเมื่อรับของครบ) */
async function view(c, b0, side) {
  const b = await row(c, b0.bundle_id); const stalls = await stallsOf(c, b.bundle_id); const on1 = stalls.filter((s) => s.state !== 'left'); const all = on1.length > 0 && on1.every((s) => s.state === 'picked'); const pays = await paysOf(c, b.bundle_id); const due = dueOf(b, stalls); const paid = sumOf(pays, 'confirmed'); const wait = sumOf(pays, 'reported'); const balance = cents(due - paid); const settled = on1.every((s) => !['shop', 'weigh', 'weigh_ok', 'change'].includes(waitOf(s)));
  const files = (await c.query('SELECT file_id, sale_id, kind, content_type FROM market.bundle_file WHERE bundle_id = $1 ORDER BY created_at', [b.bundle_id])).rows; const open = b.status === 'open'; const unpaid = b.terms.pay_when === 'before' && balance > 0; const none = stalls.every((s) => s.state !== 'picked');
  const out = { bundle_id: b.bundle_id, bundle_no: b.bundle_no, side, status: b.status, buyer_name: b.buyer_name, name: b.terms.name, phone: b.terms.phone, point: { address: b.terms.address, lat: b.terms.lat, lng: b.terms.lng }, cutoff_at: b.cutoff_at, arrive_from: b.arrive_from, arrive_to: b.arrive_to, ask: b.ask, short_ask: b.short_ask, short_rule: b.short_rule, vehicle: b.vehicle, driver: b.driver, driver_phone: b.driver_phone, temps_out: b.temps_out, out_at: b.out_at, delivered_at: b.delivered_at, receiver_name: b.receiver_name, closed_reason: b.closed_reason, packs: packs(stalls), boxes: on1.reduce((n, s) => n + (s.boxes || 0), 0), created_at: b.created_at, locked_until: b.locked_until && b.locked_until > new Date() ? b.locked_until : null,
    files: files.filter((f) => !f.sale_id).map((f) => ({ file_id: f.file_id, kind: f.kind })),
    stalls: stalls.map((s) => ({ sale_id: s.sale_id, sale_no: s.sale_no, seller: s.seller, branch_name: s.branch_name, place: s.place, address: s.address, lat: s.lat, lng: s.lng, contact_name: s.contact_name, contact_phone: s.contact_phone, state: s.state, left_why: s.left_why, wait: waitOf(s), hold_until: s.status === 'placed' ? s.hold_until : null, boxes: s.boxes, issue: s.issue, picked_at: s.picked_at, trip: s.trip, lines: s.lines.map((l) => ({ name: l.name, unit: l.unit, qty: l.qty, temp: l.temp })), files: files.filter((f) => f.sale_id === s.sale_id).map((f) => ({ file_id: f.file_id, kind: f.kind })), ...(side === 'buyer' ? { total: s.total, balance: s.balance, pending: s.pending, status: s.status } : {}) })) };
  const place = b.deliver_to; if (side !== 'work' || b.status === 'out' || (open && all)) out.deliver_to = { name: place.name, address: place.address, province: place.province, lat: place.lat, lng: place.lng, contact_name: place.contact_name, contact_phone: place.contact_phone, note: place.note }; else out.deliver_to = { province: place.province };
  const can = { pick: open && !b.short_ask && !unpaid, out: open && all && !b.short_ask && !unpaid, deliver: b.status === 'out' }; if (side === 'work') return { ...out, unpaid, can };
  Object.assign(out, { money: { agreed: Number(b.agreed), due, paid, waiting: wait, balance, pay_when: b.terms.pay_when, fee: priceOf(b.terms, on1.length, 0).fee }, pays });
  if (side === 'org') return { ...out, unpaid, worker: b.worker, has_link: Boolean(b.work_hash), can: { ...can, link: live(b), move: live(b) && !b.ask, cancel: open && none, got: b.status !== 'cancelled' && settled && (b.terms.pay_when === 'before' || !open) && cents(balance - wait) > 0 ? cents(balance - wait) : 0, refund: balance - wait < 0 && (b.status !== 'open' || settled) ? cents(wait - balance) : 0 } };
  const owe = b.status !== 'cancelled' && settled && (b.terms.pay_when === 'before' || !open) ? Math.max(0, cents(balance - wait)) : 0; const p = owe > 0 ? (await c.query('SELECT promptpay_id, bank_name, account_no, account_name FROM market.bundler WHERE org_id = $1', [b.org_id])).rows[0] : null;
  out.account = p && { bank_name: p.bank_name, account_no: p.account_no, account_name: p.account_name, promptpay_id: p.promptpay_id && PP.mask(p.promptpay_id), qr: p.promptpay_id ? PP.svg(PP.payload(p.promptpay_id, owe)) : null, qr_amount: owe };
  return { ...out, unpaid, settled, can: { pay: owe, answer_short: open && b.short_ask, answer_time: live(b) && Boolean(b.ask), cancel: open && none, cancel_all: open && none, receive: ['out', 'delivered'].includes(b.status) && stalls.some((s) => ['sent', 'arrived'].includes(s.trip)) } };
}
const LIST = (where) => `SELECT b.bundle_id, b.bundle_no, b.status, b.buyer_name, b.terms->>'name' AS name, b.deliver_to->>'province' AS province, b.cutoff_at, b.arrive_from, b.arrive_to, b.short_ask, b.ask IS NOT NULL AS time_ask, b.created_at, (SELECT count(*)::int FROM market.bundle_sale x WHERE x.bundle_id = b.bundle_id AND x.state <> 'left') AS stalls, (SELECT count(*)::int FROM market.bundle_sale x WHERE x.bundle_id = b.bundle_id AND x.state = 'picked') AS picked, EXISTS (SELECT 1 FROM market.bundle_sale x WHERE x.bundle_id = b.bundle_id AND x.state = 'waiting' AND x.issue IS NOT NULL AND x.issue->>'answer' IS NULL) AS issue, EXISTS (SELECT 1 FROM market.bundle_sale x JOIN market.delivery d USING (delivery_id) WHERE x.bundle_id = b.bundle_id AND d.status <> 'received') AS unreceived, EXISTS (SELECT 1 FROM market.bundle_pay p WHERE p.bundle_id = b.bundle_id AND p.status = 'reported' AND p.kind = 'pay') AS pay_ask, EXISTS (SELECT 1 FROM market.bundle_pay p WHERE p.bundle_id = b.bundle_id AND p.status = 'reported' AND p.kind = 'refund') AS refund_ask, (b.status = 'delivered' AND b.final > COALESCE((SELECT sum(CASE WHEN p.kind = 'pay' THEN p.amount ELSE -p.amount END) FROM market.bundle_pay p WHERE p.bundle_id = b.bundle_id AND p.status <> 'rejected'), 0)) AS owes FROM market.bundle b WHERE ${where} ORDER BY (b.status IN ('open', 'out')) DESC, b.created_at DESC LIMIT 60`;
const ofBuyer = async (c, me) => ((await ready(c)) ? (await c.query(LIST(`b.buyer_type = $1 AND b.buyer_id = $2 AND (b.status IN ('open', 'out') OR b.created_at > now() - interval '30 days')`), [me.type, me.id])).rows : []);
const ofOrg = async (c, org) => ((await ready(c)) ? (await c.query(LIST('b.org_id = $1'), [org])).rows : []);

// ------------------------------------------------------------------ คำสั่งซื้อเปลี่ยน
const activeOf = async (c, saleId, lock = '') => ((await ready(c)) ? (await c.query(`SELECT b.*, x.state, x.code FROM market.bundle_sale x JOIN market.bundle b USING (bundle_id) WHERE x.sale_id = $1 AND x.state <> 'left' AND b.status <> 'cancelled' ${lock}`, [saleId])).rows[0] : null) || null;
/** ใบที่รวมส่งอยู่ ร้านหรือผู้ซื้อส่งทางอื่นเองไม่ได้ (เรียกจาก marketTruck.free และ marketSale.truck) */
async function free(c, s) { const b = await activeOf(c, s.sale_id); if (b && b.state === 'waiting') fail(409, 'in_bundle', { bundle_no: b.bundle_no, sale_no: s.sale_no }); }
/** แผงนี้ไม่ไปกับเที่ยวแล้ว · why = shop ร้านไม่มีของหรือยกเลิก · buyer ผู้ซื้อไม่เอาไปด้วย */
async function leave(c, b, saleId, why, actor) {
  await c.query(`UPDATE market.bundle_sale SET state = 'left', left_why = $3 WHERE sale_id = $1 AND bundle_id = $2 AND state = 'waiting'`, [saleId, b.bundle_id, why]); const left = (await stallsOf(c, b.bundle_id)).filter((s) => s.state !== 'left');
  if (!left.length) { await shut(c, b, 'ไม่มีแผงเหลือให้รับของ', actor); return; } if (why !== 'shop') return; const ask = b.short_rule === 'ask'; if (ask) await c.query('UPDATE market.bundle SET short_ask = true, updated_at = now() WHERE bundle_id = $1', [b.bundle_id]); const total = dueOf(b, await stallsOf(c, b.bundle_id));
  await tell(c, b, 'buyer', ask ? 'มีแผงที่ส่งของไม่ได้ จะส่งเท่าที่มีไหม' : 'มีแผงที่ส่งของไม่ได้ ส่งเท่าที่มีตามที่เลือกไว้', `เหลือ ${left.length} แผง ค่ารวบรวมและค่าส่งใหม่ ${baht(total)} บาท`); await tell(c, b, 'org', 'จำนวนแผงลดลง', `เหลือ ${left.length} แผง ${baht(total)} บาท${ask ? ' รอผู้ซื้อตอบก่อนรับของ' : ''}`);
}
/** ร้านไม่รับ หมดเวลา หรือยกเลิก (เรียกจาก marketSale หลังปิดคำสั่งซื้อ) */
async function lost(c, s) { const b = await activeOf(c, s.sale_id, 'FOR UPDATE OF b'); if (b && b.state === 'waiting') await leave(c, b, s.sale_id, 'shop', 'system'); }
async function shut(c, b, reason, actor) {
  await c.query(`UPDATE market.bundle_sale SET state = 'left', left_why = 'service' WHERE bundle_id = $1 AND state = 'waiting'`, [b.bundle_id]); await c.query(`UPDATE market.bundle SET status = 'cancelled', closed_reason = $2, short_ask = false, ask = NULL, work_hash = NULL, updated_at = now() WHERE bundle_id = $1`, [b.bundle_id, reason]); await say(c, b, 'cancelled', actor, { reason });
}

// ------------------------------------------------------------------ ผู้ซื้อ
const mine = async (c, me, id) => { const b = await row(c, id); if (b.buyer_type !== me.type || b.buyer_id !== me.id) fail(404, 'bundle_not_found'); return b; };
async function byBuyer(c, me, id, act, b, actor) {
  await mine(c, me, id); const z = await lockAll(c, id); const moved = async () => (await c.query(`SELECT 1 FROM market.bundle_sale WHERE bundle_id = $1 AND state = 'picked'`, [id])).rowCount > 0;
  if (act === 'short') { if (z.status !== 'open' || !z.short_ask) fail(409, 'wrong_status'); await c.query('UPDATE market.bundle SET short_ask = false, updated_at = now() WHERE bundle_id = $1', [id]); await say(c, z, 'short_ok', actor); await tell(c, z, 'org', 'ผู้ซื้อให้ส่งเท่าที่มี', 'รับของแผงที่เหลือได้เลย'); return; }
  if (act === 'time') {
    if (!live(z) || !z.ask) fail(409, 'wrong_status'); if (typeof b.ok !== 'boolean') bad('ok'); if (b.ok) await c.query('UPDATE market.bundle SET arrive_from = $2, arrive_to = $3, ask = NULL, updated_at = now() WHERE bundle_id = $1', [id, z.ask.from, z.ask.to]); else await c.query('UPDATE market.bundle SET ask = NULL, updated_at = now() WHERE bundle_id = $1', [id]);
    await say(c, z, b.ok ? 'time_ok' : 'time_no', actor); await tell(c, z, 'org', b.ok ? 'ผู้ซื้อตกลงเวลาใหม่' : 'ผู้ซื้อไม่ตกลงเวลาใหม่', b.ok ? `ถึง ${span(z.ask.from, z.ask.to)}` : `ใช้เวลาเดิม ${span(z.arrive_from, z.arrive_to)}`); return;
  }
  if (act === 'issue') {
    const s = isUuid(b.sale_id) ? (await c.query('SELECT * FROM market.bundle_sale WHERE bundle_id = $1 AND sale_id = $2', [id, b.sale_id])).rows[0] : null; if (!s || s.state !== 'waiting' || !s.issue || s.issue.answer) fail(409, 'wrong_status'); const ans = str(b.answer); if (!['take', 'skip'].includes(ans)) bad('answer');
    await c.query('UPDATE market.bundle_sale SET issue = issue || $3 WHERE bundle_id = $1 AND sale_id = $2', [id, b.sale_id, JSON.stringify({ answer: ans, answered_at: new Date() })]); const sale = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1', [b.sale_id])).rows[0]; await S().say(c, sale, ans === 'take' ? 'bundle_take' : 'bundle_skip', actor);
    await tell(c, z, 'org', ans === 'take' ? 'ผู้ซื้อให้รับของตามสภาพ' : 'ผู้ซื้อไม่รับของแผงนี้ไปกับเที่ยว', sale.sale_no); if (ans === 'skip') await leave(c, z, b.sale_id, 'buyer', actor); return;
  }
  if (act === 'cancel') {
    if (z.status !== 'open') fail(409, 'wrong_status'); if (await moved()) fail(409, 'bundle_moving'); const all = b.orders === true; const sales = (await c.query(`SELECT s.* FROM market.sale s JOIN market.bundle_sale x USING (sale_id) WHERE x.bundle_id = $1 AND x.state = 'waiting' ORDER BY s.sale_id`, [id])).rows; await shut(c, z, all ? 'ผู้ซื้อยกเลิกทั้งชุด' : 'ผู้ซื้อไม่ใช้บริการรวมส่ง', actor); await tell(c, z, 'org', 'ผู้ซื้อยกเลิกงานรวมของ', all ? 'ยกเลิกทั้งชุด' : 'ผู้ซื้อจัดการรับของเอง');
    if (all) for (const s of sales) { if (['placed', 'priced'].includes(s.status)) await S().stop(c, s, 'buyer', 'ยกเลิกทั้งชุดที่รวมส่ง', actor); else if (s.status === 'confirmed' && !(await c.query(`SELECT 1 FROM market.sale_change WHERE sale_id = $1 AND status IN ('open', 'escalated')`, [s.sale_id])).rowCount) await S().change(c, s, 'buyer', { kind: 'cancel', reason: 'ยกเลิกทั้งชุดที่รวมส่ง' }, actor); } return; // eslint-disable-line no-await-in-loop
  }
  if (act === 'receive') {
    const ds = (await c.query(`SELECT x.sale_id, d.delivery_id FROM market.bundle_sale x JOIN market.delivery d USING (delivery_id) WHERE x.bundle_id = $1 AND d.status IN ('sent', 'arrived') ORDER BY x.sale_id`, [id])).rows; if (!['out', 'delivered'].includes(z.status) || !ds.length) fail(409, 'wrong_status');
    for (const d of ds) { const s = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1', [d.sale_id])).rows[0]; const lines = (await c.query('SELECT line_id, sum(qty_sent)::float8 AS n FROM market.delivery_line WHERE delivery_id = $1 GROUP BY 1', [d.delivery_id])).rows; await S().receive(c, s, d.delivery_id, 'buyer', { lines: lines.map((l) => ({ line_id: l.line_id, accepted: l.n, rejected: 0, missing: 0 })) }, actor); } // eslint-disable-line no-await-in-loop
    if (z.status === 'out') await c.query(`UPDATE market.bundle SET status = 'delivered', delivered_at = now(), receiver_name = $2, updated_at = now() WHERE bundle_id = $1`, [id, z.deliver_to.contact_name]); await say(c, z, 'received', actor); return;
  }
  bad('action');
}

// ------------------------------------------------------------------ คนเดินรับและเจ้าของบริการ
const TOKEN = /^[A-Za-z0-9_-]{32}$/;
/** ลิงก์ให้คนเดินรับ เปิดได้ไม่ต้องมีบัญชี · สร้างใหม่ = ลิงก์เดิมใช้ไม่ได้ · หมดอายุ 1 วันหลังส่งถึง */
async function link(c, z, b, actor) { if (!live(z)) fail(409, 'wrong_status'); const t = crypto.randomBytes(24).toString('base64url'); await c.query('UPDATE market.bundle SET work_hash = $2, worker = $3, updated_at = now() WHERE bundle_id = $1', [z.bundle_id, hash(t), text(b.worker, 'worker', 2, 120)]); await say(c, z, 'link', actor); return `${site()}/bundler.html#t=${t}`; }
async function byToken(c, t) { const b = TOKEN.test(str(t)) && (await ready(c)) ? (await c.query(`SELECT bundle_id, worker, org_id FROM market.bundle WHERE work_hash = $1 AND (delivered_at IS NULL OR delivered_at > now() - interval '1 day')`, [hash(str(t))])).rows[0] : null; return b || fail(404, 'link_not_found'); }
async function saveFiles(c, b, saleId, kind, files) {
  for (const f of files) { let path = null; if (storage.driverName() === 's3') path = (await storage.saveFile(f.buffer, { originalFilename: `f.${f.contentType.split('/')[1]}`, contentType: f.contentType })).storagePath; await c.query('INSERT INTO market.bundle_file (bundle_id, sale_id, kind, content_type, sha256, storage_path, data) VALUES ($1, $2, $3, $4, $5, $6, $7)', [b.bundle_id, saleId, kind, f.contentType, crypto.createHash('sha256').update(f.buffer).digest('hex'), path, path ? null : f.buffer]); } // eslint-disable-line no-await-in-loop
}
const photos = (v) => require('./workProof').readFiles(v); // eslint-disable-line global-require
async function fileOf(c, b, id) { const f = isUuid(id) ? (await c.query('SELECT content_type, storage_path, data FROM market.bundle_file WHERE bundle_id = $1 AND file_id = $2', [b.bundle_id, id])).rows[0] : null; if (!f) fail(404, 'file_not_found'); return { content_type: f.content_type, original_filename: 'photo', buffer: f.data || await storage.readFile(f.storage_path) }; }
/** ตรวจรหัสก่อนเปิดธุรกรรมรับของ เพื่อให้จำนวนครั้งที่ผิดถูกบันทึกจริง · คืน null = ผ่าน */
async function tryCode(c, id, v) {
  const b = await row(c, id, LOCK); if (b.status !== 'open') return { error: 'wrong_status' }; if (b.locked_until && b.locked_until > new Date()) return { error: 'code_locked', until: b.locked_until }; const code = str(v).replace(/\D/g, ''); if (!code) return { error: 'code_required' };
  if ((await c.query('SELECT 1 FROM market.bundle_sale WHERE bundle_id = $1 AND code = $2', [id, code])).rowCount) { if (b.tries) await c.query('UPDATE market.bundle SET tries = 0, locked_until = NULL WHERE bundle_id = $1', [id]); return null; }
  const n = b.tries + 1; const lock = n >= TRIES; const r = (await c.query('UPDATE market.bundle SET tries = $2, locked_until = CASE WHEN $3 THEN now() + make_interval(mins => $4) END WHERE bundle_id = $1 RETURNING locked_until', [id, lock ? 0 : n, lock, REST])).rows[0]; return lock ? { error: 'code_locked', until: r.locked_until } : { error: 'code_wrong', left: TRIES - n };
}
function mayPick(z, stalls, pays) { if (z.status !== 'open') fail(409, 'wrong_status'); if (z.short_ask) fail(409, 'short_waiting'); if (z.terms.pay_when === 'before' && dueOf(z, stalls) - sumOf(pays, 'confirmed') > 0) fail(409, 'bundle_unpaid'); }
/** who = { actor, name } */
async function byWorker(c, id, act, b, who) {
  const z = await lockAll(c, id); const stalls = await stallsOf(c, id); const pays = await paysOf(c, id);
  if (act === 'pick') {
    const s = stalls.find((x) => x.code === str(b.code).replace(/\D/g, '')); if (!s) fail(409, 'code_wrong'); if (s.state === 'picked') return { sale_id: s.sale_id, again: true }; if (s.state === 'left') fail(409, 'stall_left', { seller: s.seller }); mayPick(z, stalls, pays); const w = waitOf(s); if (w) fail(409, 'stall_not_ready', { wait: w, seller: s.seller }); if (s.issue && !s.issue.answer) fail(409, 'issue_waiting', { seller: s.seller }); const boxes = num(b.boxes, 'boxes', { min: 1, max: 999, dp: 0 }); const files = photos(b.files);
    const sale = (await c.query('SELECT * FROM market.sale WHERE sale_id = $1', [s.sale_id])).rows[0]; const did = await S().send(c, sale, { lines: s.lines.filter((l) => l.left > 0).map((l) => ({ line_id: l.line_id, qty: l.left })), driver: who.name, driver_phone: z.terms.phone, note: `ผู้รวบรวมรับที่แผง ${boxes} กล่อง ${z.bundle_no}` }, who.actor, { truck: true });
    await c.query(`UPDATE market.bundle_sale SET state = 'picked', boxes = $3, delivery_id = $4, picked_at = now(), picked_by = $5 WHERE bundle_id = $1 AND sale_id = $2`, [id, s.sale_id, boxes, did, who.name]); await saveFiles(c, z, s.sale_id, 'pick', files); await say(c, z, 'picked', who.actor, { sale: s.sale_no, boxes });
    if (stalls.every((x) => x.state !== 'waiting' || x.sale_id === s.sale_id)) await tell(c, z, 'org', 'รับของครบทุกแผงแล้ว', 'แพ็กแยกตามความเย็นแล้วออกรถได้'); return { sale_id: s.sale_id };
  }
  if (act === 'issue') {
    const s = stalls.find((x) => x.sale_id === str(b.sale_id)); if (!s || s.state !== 'waiting' || z.status !== 'open') fail(409, 'wrong_status'); if (s.issue && !s.issue.answer) fail(409, 'issue_waiting', { seller: s.seller }); const note = text(b.note, 'note', 3, 300); const files = photos(b.files); await c.query('UPDATE market.bundle_sale SET issue = $3 WHERE bundle_id = $1 AND sale_id = $2', [id, s.sale_id, JSON.stringify({ note, at: new Date() })]); await saveFiles(c, z, s.sale_id, 'issue', files);
    await say(c, z, 'issue', who.actor, { sale: s.sale_no, reason: note }); await tell(c, z, 'buyer', 'พบปัญหาตอนรับของ รอคุณตอบ', `${s.seller}: ${note}`); return {};
  }
  if (act === 'out') {
    mayPick(z, stalls, pays); const live1 = stalls.filter((s) => s.state !== 'left'); if (!live1.length || live1.some((s) => s.state !== 'picked')) fail(409, 'not_all_picked', { left: live1.filter((s) => s.state !== 'picked').map((s) => s.seller) }); const pk = packs(stalls); if (pk.length > 1 && b.split_ok !== true) fail(400, 'split_needed', { temps: pk.map((p) => p.name) }); const phone = str(b.driver_phone).replace(/[\s-]/g, '') || null; if (phone && !PHONE.test(phone)) bad('driver_phone');
    // วัดแยกตามความเย็น ต้องอยู่ในช่วงที่ร้านกำหนดของทุกอย่างในกล่องแบบนั้น
    const t = {}; for (const k of pk.filter((p) => p.temp !== 'normal').map((p) => p.temp)) { t[k] = num((b.temps || {})[k], `temps.${k}`, { min: -60, max: 60, dp: 1 }); const x = live1.flatMap((s) => s.lines).find((l) => l.temp === k && (t[k] > Number(l.hi) || (k === 'chilled' && l.lo !== null && t[k] < Number(l.lo)))); if (x) fail(409, 'temp_out', { temp: k, name: x.name, temp_c: t[k], lo: x.lo, hi: x.hi }); }
    const driver = text(b.driver, 'driver', 2, 120); const car = text(b.vehicle, 'vehicle', 2, 60); const files = photos(b.files); await c.query(`UPDATE market.bundle SET status = 'out', out_at = now(), final = $2, vehicle = $3, driver = $4, driver_phone = $5, temps_out = $6, updated_at = now() WHERE bundle_id = $1`, [id, dueOf(z, stalls), car, driver, phone, Object.keys(t).length ? JSON.stringify(t) : null]); await c.query('UPDATE market.delivery SET vehicle = $2, driver = $3, driver_phone = COALESCE($4, driver_phone) WHERE delivery_id = ANY($1::uuid[])', [live1.map((s) => s.delivery_id), car, driver, phone]); await saveFiles(c, z, null, 'out', files);
    await say(c, z, 'out', who.actor, { boxes: live1.reduce((n, s) => n + s.boxes, 0) }); await tell(c, z, 'buyer', 'ของครบแล้ว ออกเดินทางในเที่ยวเดียว', `${live1.length} แผง ${live1.reduce((n, s) => n + s.boxes, 0)} กล่อง คาดว่าถึง ${span(z.arrive_from, z.arrive_to)}`); return {};
  }
  if (act === 'deliver') {
    if (z.status === 'delivered') return {}; if (z.status !== 'out') fail(409, 'wrong_status'); const name = text(b.receiver_name, 'receiver_name', 2, 120); const files = photos(b.files); if (!files.length) bad('files'); for (const s of stalls.filter((x) => x.state === 'picked' && x.trip === 'sent')) await S().arrive(c, (await c.query('SELECT * FROM market.sale WHERE sale_id = $1', [s.sale_id])).rows[0], s.delivery_id, { receiver_name: name }, who.actor); // eslint-disable-line no-await-in-loop
    await c.query(`UPDATE market.bundle SET status = 'delivered', delivered_at = now(), receiver_name = $2, ask = NULL, updated_at = now() WHERE bundle_id = $1`, [id, name]); await saveFiles(c, z, null, 'deliver', files); await say(c, z, 'delivered', who.actor); await tell(c, z, 'buyer', 'ของทุกแผงส่งถึงแล้ว', 'ตรวจนับแล้วกดรับของ'); return {};
  }
  return bad('action');
}
const ours = async (c, org, id) => { const b = await row(c, id); if (b.org_id !== org) fail(404, 'bundle_not_found'); return b; };
async function byOrg(c, org, id, act, b, actor) {
  await ours(c, org, id); const z = await lockAll(c, id);
  if (act === 'link') return { url: await link(c, z, b, actor) };
  if (act === 'move') {
    if (!live(z) || z.ask) fail(409, 'wrong_status'); const at = (v, f) => { const m = /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)$/.exec(str(v)); if (!m || !M.isDate(m[1])) bad(f); return new Date(`${m[1]}T${m[2]}:${m[3]}:00+07:00`); }; const from = at(b.arrive_from, 'arrive_from'); const to = at(b.arrive_to, 'arrive_to'); if (from <= new Date()) bad('arrive_from'); if (to <= from || to - from > 864e5) bad('arrive_to'); const reason = text(b.reason, 'reason', 3, 300);
    await c.query('UPDATE market.bundle SET ask = $2, updated_at = now() WHERE bundle_id = $1', [id, JSON.stringify({ from, to, reason })]); await say(c, z, 'time_ask', actor, { reason }); await tell(c, z, 'buyer', 'ผู้รวบรวมขอเปลี่ยนเวลาถึง รอคุณตอบ', `เป็น ${span(from, to)} เพราะ${reason}`); return {};
  }
  if (act === 'cancel') { if (z.status !== 'open') fail(409, 'wrong_status'); if ((await c.query(`SELECT 1 FROM market.bundle_sale WHERE bundle_id = $1 AND state = 'picked'`, [id])).rowCount) fail(409, 'bundle_moving'); const reason = text(b.reason, 'reason', 3, 300); await shut(c, z, reason, actor); await tell(c, z, 'buyer', 'ผู้รวบรวมรับงานนี้ไม่ได้', `${reason} คำสั่งซื้อของแต่ละแผงยังอยู่ เปิดดูเพื่อหารถเองหรือยกเลิก`); return {}; }
  return byWorker(c, id, act, b, { actor, name: z.terms.name });
}

// ------------------------------------------------------------------ เงินค่ารวบรวมและค่าส่ง
/** ผู้รับเงินบันทึกเอง = ได้รับแล้ว · ผู้จ่ายแจ้ง = รอผู้รับยืนยัน (เหมือนการจ่ายค่าสินค้า) */
async function pay(c, z0, side, b, actor) {
  const z = await lockAll(c, z0.bundle_id); const v = await view(c, z, side === 'buyer' ? 'buyer' : 'org'); const kind = side === 'buyer' ? 'pay' : str(b.kind) || 'pay'; if (!['pay', 'refund'].includes(kind)) bad('kind'); const max = side === 'buyer' ? v.can.pay : kind === 'pay' ? v.can.got : v.can.refund;
  const method = str(b.method) || 'transfer'; if (!['transfer', 'cash'].includes(method)) bad('method'); const ref = text(b.bank_ref, 'bank_ref', method === 'cash' ? 0 : 3, 80); const amount = num(b.amount, 'amount', { dp: 2, above: true }); const day = str(b.paid_on) || S().today(); if (!M.isDate(day) || day > S().today()) bad('paid_on'); if (ref && v.pays.some((p) => p.kind === kind && p.status !== 'rejected' && str(p.bank_ref).toUpperCase() === ref.toUpperCase())) fail(409, 'payment_repeated'); if (amount > max) fail(409, 'more_than_due', { due: max });
  const got = side === 'org' && kind === 'pay'; await c.query(`INSERT INTO market.bundle_pay (bundle_id, kind, amount, method, bank_ref, paid_on, status, created_by, decided_by, decided_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $7 = 'confirmed' THEN now() END)`, [z.bundle_id, kind, amount, method, ref, day, got ? 'confirmed' : 'reported', actor, got ? actor : null]); await say(c, z, got ? 'money_in' : `${kind}_reported`, actor, { amount });
  if (!got) await tell(c, z, side === 'buyer' ? 'org' : 'buyer', side === 'buyer' ? 'ผู้ซื้อแจ้งโอนค่ารวบรวมและค่าส่ง' : 'ผู้รวบรวมแจ้งคืนเงิน', `${baht(amount)} บาท ตรวจบัญชีแล้วยืนยัน`);
}
async function decidePay(c, z0, side, payId, ok, b, actor) {
  const z = await lockAll(c, z0.bundle_id); const p = isUuid(payId) ? (await c.query('SELECT * FROM market.bundle_pay WHERE pay_id = $1 AND bundle_id = $2 FOR UPDATE', [payId, z.bundle_id])).rows[0] : null; if (!p) fail(404, 'payment_not_found'); if ((p.kind === 'pay') !== (side === 'org')) fail(403, 'receiver_only'); if (p.status !== 'reported') { if (ok && p.status === 'confirmed') return; fail(409, 'payment_decided'); }
  const reason = ok ? null : text(b.reason, 'reason', 3, 300); await c.query('UPDATE market.bundle_pay SET status = $2, reason = $3, decided_by = $4, decided_at = now() WHERE pay_id = $1', [payId, ok ? 'confirmed' : 'rejected', reason, actor]); await say(c, z, ok ? 'money_in' : 'money_not_found', actor, { amount: Number(p.amount) }); await tell(c, z, side === 'org' ? 'buyer' : 'org', ok ? 'ผู้รับยืนยันว่าได้รับเงินแล้ว' : 'ผู้รับไม่พบยอดโอน', `${baht(p.amount)} บาท${reason ? ` ${reason}` : ''}`);
}

// ------------------------------------------------------------------ ในหน้าคำสั่งซื้อ
async function ofSale(c, s, side, can) {
  if (side === 'team' || !(await ready(c))) return null; const x = (await c.query(`SELECT b.bundle_id, b.bundle_no, b.status, b.terms->>'name' AS name, b.terms->>'phone' AS phone, b.cutoff_at, b.arrive_from, b.arrive_to, b.worker, x.state, x.code, x.boxes, x.picked_at FROM market.bundle_sale x JOIN market.bundle b USING (bundle_id) WHERE x.sale_id = $1`, [s.sale_id])).rows[0]; if (!x) return null; const active = x.state !== 'left' && x.status !== 'cancelled';
  if (active) Object.assign(can, { truck: false, express: false, add_round: false, ...(side === 'seller' ? { send: false } : {}) }); // eslint-disable-line no-param-reassign
  const { code, ...r } = x; return { ...r, active, ...(side === 'seller' && active && x.state === 'waiting' && s.status === 'confirmed' ? { code, qr: PP.svg(code) } : {}) };
}

// ------------------------------------------------------------------ ส่วนกลาง
async function board(c) { if (!(await ready(c))) return null; return { open: await isOpen(c), rows: (await c.query(`SELECT ${PROFILE}, (SELECT org_name FROM identity.organization o WHERE o.org_id = p.org_id) AS org_name, (SELECT count(*)::int FROM market.bundler_area a WHERE a.org_id = p.org_id) AS areas, (SELECT count(*)::int FROM market.branch b WHERE b.status = 'active' AND b.kind = 'shop' AND abs(b.lat - p.lat) < 0.05 AND abs(b.lng - p.lng) < 0.05 AND 111195 * sqrt(power(b.lat - p.lat, 2) + power((b.lng - p.lng) * cos(radians(p.lat)), 2)) <= p.radius_m) AS stalls, (SELECT count(*)::int FROM market.bundle z WHERE z.org_id = p.org_id AND z.status IN ('open', 'out')) AS jobs, (SELECT count(*)::int FROM market.bundle z WHERE z.org_id = p.org_id AND z.status = 'delivered') AS done FROM market.bundler p ORDER BY (status <> 'waiting'), requested_at DESC LIMIT 300`)).rows.map(({ promptpay_id: _p, account_no: _n, account_name: _a, bank_name: _b, ...r }) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] })) }; }
async function saveSetting(c, b) { await need(c); if (typeof b.open !== 'boolean') bad('open'); await c.query('UPDATE market.setting SET bundle_open = $1 WHERE id = 1', [b.open]); }
async function decide(c, org, b, actor) {
  await need(c); const to = str(b.status); if (!['open', 'returned', 'blocked'].includes(to)) bad('status'); const p = isUuid(org) ? (await c.query('SELECT * FROM market.bundler WHERE org_id = $1 FOR UPDATE', [org])).rows[0] : null; if (!p) fail(404, 'bundler_not_found'); if (!{ open: ['waiting', 'blocked'], returned: ['waiting'], blocked: ['waiting', 'open', 'returned'] }[to].includes(p.status)) fail(409, 'wrong_status'); const reason = to === 'open' ? null : text(b.reason, 'reason', 3, 300);
  await c.query('UPDATE market.bundler SET status = $2, reason = $3, decided_by = $4, decided_at = now() WHERE org_id = $1', [org, to, reason, actor]); await M.log(c, { org, subject: 'bundler', id: org, action: to, detail: { name: p.name, ...(reason ? { reason } : {}) }, actor }); await WN.add(c, { org }, { kind: 'market_bundle', id: org }, { open: 'เปิดบริการรวมของแล้ว', returned: 'ส่งกลับให้แก้ข้อมูลบริการรวมของ', blocked: 'บริการรวมของถูกระงับ' }[to], reason || p.name, '/bundler.html');
}
module.exports = { ready, isOpen, profile, saveProfile, options, take, forQuote, make, view, ofBuyer, ofOrg, free, lost, mine, ours, byBuyer, byOrg, byWorker, byToken, tryCode, fileOf, pay, decidePay, ofSale, board, saveSetting, decide, nextRun, priceOf, tempOf };
