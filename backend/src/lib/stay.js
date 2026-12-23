/**
 * ที่พัก ช่วง 8 (grant_market_stay_mk8.sql): ค้นหา ราคารายคืน และจำนวนห้องรายคืน — ขั้นตอนการจองและเงินอยู่ที่ lib/booking.js
 *   search() / place()   ที่พักที่เปิดจองได้จริง: อนุมัติแล้ว เอกสารยังไม่หมดอายุ หมวดเปิดในพื้นที่ และมีบัญชีรับเงินเมื่อให้โอนก่อน
 *   price()              ราคาแยกแต่ละคืน (ราคาเฉพาะวัน → ศุกร์เสาร์ → ปกติ) + ค่าเสริม · quote() เก็บราคาและเงื่อนไขที่ผู้จองเห็นพร้อมเวลาหมด
 *   shift()              ย้ายยอดห้องรายคืน ล็อกตามประเภทห้องและวันที่ คืนใดไม่พอ = ยกเลิกทั้งชุด (นับวันเข้า ไม่นับวันออก)
 */
const M = require('./marketCore');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, num, text, isUuid, isDate } = M;
const MAX_NIGHTS = 30; const AHEAD = 365;
const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const nightsOf = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);
const datesOf = (from, to) => Array.from({ length: nightsOf(from, to) }, (_, i) => addDays(from, i));
/** วันเข้าและวันออก · past = ยอมให้วันเข้าผ่านไปแล้ว (อยู่ต่อระหว่างเข้าพัก) */
function readDates(b, { past = false } = {}) {
  const from = str(b.from); const to = str(b.to); if (!isDate(from) || (!past && from < today()) || from > addDays(today(), AHEAD)) bad('from'); if (!isDate(to) || to <= from) bad('to'); if (nightsOf(from, to) > MAX_NIGHTS) bad('to', { max_nights: MAX_NIGHTS });
  return { from, to };
}

/** เหตุผลที่ที่พักยังเปิดจองไม่ได้ (b = branch · p = stay_place) — หน้าผู้ให้บริการใช้ชุดเดียวกับตอนจอง */
const WHY_SQL = `array_remove(ARRAY[
  CASE WHEN p.status <> 'approved' THEN 'place_' || p.status END,
  CASE WHEN p.status = 'approved' AND p.license_until < (now() AT TIME ZONE 'Asia/Bangkok')::date THEN 'license_expired' END,
  CASE WHEN b.status <> 'active' THEN 'branch_' || b.status END,
  CASE WHEN NOT EXISTS (SELECT 1 FROM market.room_type r WHERE r.branch_id = b.branch_id AND r.status = 'active' AND r.rooms > 0) THEN 'no_rooms' END,
  CASE WHEN p.pay_when = 'before' AND NOT EXISTS (SELECT 1 FROM market.seller_account a WHERE a.org_id = p.org_id) THEN 'no_account' END,
  CASE WHEN NOT EXISTS (SELECT 1 FROM identity.organization v JOIN identity.organization_role vr ON vr.org_id = v.org_id AND vr.role_type = 'BookingProvider' AND vr.status = 'Verified' WHERE v.org_id = p.org_id AND v.kyb_status = 'Verified') THEN 'seller_not_verified' END,
  CASE WHEN NOT market.is_open(p.category_code, b.branch_id) THEN 'category_closed' END], NULL)`;
const FROM = 'market.stay_place p JOIN market.branch b USING (branch_id) JOIN market.category k ON k.category_code = p.category_code JOIN identity.organization o ON o.org_id = p.org_id';
const CARD = `p.branch_id, p.category_code, k.name_th AS category_name, b.name, b.address, b.province_code, b.lat::float8 AS lat, b.lng::float8 AS lng, o.org_name AS host, p.photos, p.amenities, p.pay_when, to_char(p.checkin_from, 'HH24:MI') AS checkin_from, to_char(p.checkout_by, 'HH24:MI') AS checkout_by`;

const readPeople = (b) => ({ rooms: num(b.rooms ?? 1, 'rooms', { min: 1, max: 100, dp: 0 }), guests: num(b.guests ?? 1, 'guests', { min: 1, max: 30, dp: 0 }) }); // guests = ผู้เข้าพักต่อห้อง
/** ค้นที่พัก: ใส่วันแล้วแสดงเฉพาะที่ว่างครบทุกคืน · ไม่ใส่วัน = ราคาเริ่มต้น */
async function search(c, me, f) {
  const prov = str(f.province) || null; if (prov && !TH_PROVINCE_NAME[prov]) bad('province'); const dated = Boolean(str(f.from) || str(f.to)); const d = dated ? readDates(f) : null; const n = readPeople(f); const cat = str(f.category) || null;
  const q = str(f.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'); const size = 24; const page = Math.min(Math.max(Number.parseInt(f.page, 10) || 1, 1), 500);
  const rows = (await c.query(`SELECT ${CARD}, x.room_name, x.price::float8 AS price, x.total::float8 AS total, x.free, count(*) OVER ()::int AS n FROM ${FROM}
     CROSS JOIN LATERAL (SELECT r.name AS room_name, r.price, s.total, s.free FROM market.room_type r
         LEFT JOIN LATERAL (SELECT sum(z.price) * $5 AS total, min(z.free) AS free FROM market.stay_nights(r.room_type_id, COALESCE($3::date, CURRENT_DATE), COALESCE($4::date, CURRENT_DATE + 1)) z) s ON true
        WHERE r.branch_id = p.branch_id AND r.status = 'active' AND r.rooms > 0 AND r.max_guests >= $6 AND ($3::date IS NULL OR s.free >= $5) ORDER BY COALESCE(CASE WHEN $3::date IS NULL THEN r.price ELSE s.total END, r.price) LIMIT 1) x
     WHERE cardinality(${WHY_SQL}) = 0 AND ($1::text IS NULL OR b.province_code = $1) AND ($2 = '' OR b.name ILIKE '%' || $2 || '%' OR b.address ILIKE '%' || $2 || '%') AND ($7::text IS NULL OR p.category_code = $7)
     ORDER BY CASE WHEN $3::date IS NULL THEN x.price ELSE x.total END, b.name, p.branch_id LIMIT ${size} OFFSET $8`, [prov, q, d && d.from, d && d.to, n.rooms, n.guests, cat, (page - 1) * size])).rows;
  return { places: rows.map(({ n: _n, address: _a, photos, ...r }) => ({ ...r, photo: photos[0] || null, total: dated ? r.total : null, province: TH_PROVINCE_NAME[r.province_code] })), total: rows.length ? rows[0].n : 0, page, size, nights: d ? nightsOf(d.from, d.to) : null };
}
const policyOf = (p) => ({ cancel: p.cancel_rules, noshow_pct: p.noshow_pct, noshow_hours: p.noshow_hours, checkin_from: p.checkin_from.slice(0, 5), checkout_by: p.checkout_by.slice(0, 5), house_rules: p.house_rules });
async function openPlace(c, id) {
  const p = isUuid(id) ? (await c.query(`SELECT ${CARD}, p.org_id, p.description, p.house_rules, p.hold_hours, p.deposit::float8 AS deposit, p.cancel_rules, p.noshow_pct, p.noshow_hours FROM ${FROM} WHERE p.branch_id = $1 AND cardinality(${WHY_SQL}) = 0`, [id])).rows[0] : null;
  return p || fail(404, 'place_not_found');
}
const ROOM = 'r.room_type_id, r.name, r.description, r.includes, r.max_guests, r.rooms, r.price::float8 AS price, r.weekend_price::float8 AS weekend_price, r.extras, r.photo_url';
/** หน้าที่พัก + ห้องว่างของช่วงวันที่เลือก */
async function place(c, me, id, f) {
  const p = await openPlace(c, id); const dated = Boolean(str(f.from) || str(f.to)); const d = dated ? readDates(f) : null; const n = readPeople(f);
  const rooms = (await c.query(`SELECT ${ROOM} FROM market.room_type r WHERE r.branch_id = $1 AND r.status = 'active' AND r.rooms > 0 ORDER BY r.price, r.name`, [id])).rows;
  for (const r of rooms) if (d) { const x = await nightly(c, r.room_type_id, d.from, d.to); r.nights = x; r.free = Math.max(Math.min(...x.map((z) => z.free)), 0); r.total = cents(x.reduce((s, z) => s + z.price, 0) * n.rooms); r.full_on = x.filter((z) => z.free < n.rooms).map((z) => z.date); } // eslint-disable-line no-await-in-loop
  const { org_id: orgId, cancel_rules: _r, ...pub } = p; return { ...pub, province: TH_PROVINCE_NAME[p.province_code], policy: policyOf(p), rooms: rooms.map(({ rooms: _n, ...r }) => r), own: me.type === 'organization' && orgId === me.id, nights: d ? nightsOf(d.from, d.to) : null };
}
const nightly = async (c, room, from, to) => (await c.query(`SELECT to_char(stay_date, 'YYYY-MM-DD') AS date, price::float8 AS price, free FROM market.stay_nights($1, $2, $3)`, [room, from, to])).rows;
const extraSum = (list, nights) => cents(list.reduce((s, e) => s + e.price * e.qty * (e.per === 'night' ? nights : 1), 0));
/** ราคาของห้องประเภทหนึ่งในช่วงวัน · keep = { วันที่: ราคาเดิม } คืนที่จองไว้แล้วใช้ราคาเดิม */
async function price(c, room, d, rooms, extras, keep = {}) {
  const x = await nightly(c, room, d.from, d.to); const nights = x.map((z) => ({ date: z.date, price: keep[z.date] ?? z.price })); const list = extras.map((e) => ({ ...e, amount: cents(e.price * e.qty * (e.per === 'night' ? nights.length : 1)) }));
  return { nights, extras: list, base: cents(nights.reduce((s, z) => s + z.price, 0) * rooms), extra: extraSum(extras, nights.length), free: Math.min(...x.map((z) => z.free)), full_on: x.filter((z) => z.free < rooms).map((z) => z.date) };
}
function pickExtras(room, v) {
  if (v === undefined || v === null) return []; if (typeof v !== 'object' || Array.isArray(v)) bad('extras');
  return Object.entries(v).map(([key, n]) => { const e = room.extras.find((z) => z.key === key); if (!e) bad('extras'); const qty = num(n, 'extras', { max: 50, dp: 0 }); return { key, name: e.name, price: e.price, per: e.per, qty }; }).filter((e) => e.qty > 0);
}
async function quote(c, me, b) {
  const p = await openPlace(c, str(b.place_id)); if (me.type === 'organization' && p.org_id === me.id) fail(409, 'own_place'); const d = readDates(b); const n = readPeople(b);
  const r = isUuid(b.room_type_id) ? (await c.query(`SELECT ${ROOM} FROM market.room_type r WHERE r.room_type_id = $1 AND r.branch_id = $2 AND r.status = 'active'`, [b.room_type_id, p.branch_id])).rows[0] : null; if (!r) fail(404, 'room_not_found');
  if (n.guests > r.max_guests) fail(409, 'too_many_guests', { max: r.max_guests }); const x = await price(c, r.room_type_id, d, n.rooms, pickExtras(r, b.extras)); if (x.full_on.length) fail(409, 'rooms_full', { dates: x.full_on });
  const data = { kind: 'stay', place_id: p.branch_id, place_name: p.name, host: p.host, province: TH_PROVINCE_NAME[p.province_code], room_type_id: r.room_type_id, room_name: r.name, includes: r.includes, ...d, rooms: n.rooms, guests: n.guests, nights: x.nights, extras: x.extras, base: x.base, extra: x.extra, deposit: p.deposit, total: cents(x.base + x.extra), pay_when: p.pay_when, hold_hours: p.hold_hours, policy: policyOf(p),
    fee_percent: Number((await c.query('SELECT market.fee_now($1) AS n', [p.category_code])).rows[0].n) };
  return saveQuote(c, me, data);
}
async function saveQuote(c, me, data) {
  await c.query(`DELETE FROM market.booking_quote WHERE buyer_type = $1 AND buyer_id = $2 AND used_at IS NULL AND expires_at < now() - interval '1 day'`, [me.type, me.id]);
  const id = (await c.query('INSERT INTO market.booking_quote (buyer_type, buyer_id, data, expires_at) SELECT $1, $2, $3, now() + make_interval(mins => quote_minutes) FROM market.setting WHERE id = 1 RETURNING quote_id', [me.type, me.id, data])).rows[0].quote_id;
  return quoteView(c, me, id);
}
async function quoteView(c, me, id) {
  const q = isUuid(id) ? (await c.query('SELECT quote_id, data, expires_at, used_at FROM market.booking_quote WHERE quote_id = $1 AND buyer_type = $2 AND buyer_id = $3', [id, me.type, me.id])).rows[0] : null; if (!q) fail(404, 'quote_not_found');
  const { fee_percent: _f, ...pub } = q.data; const bk = q.used_at ? (await c.query('SELECT booking_id FROM market.booking WHERE quote_id = $1', [id])).rows[0] : null; return { quote_id: q.quote_id, ...pub, expires_at: q.expires_at, expired: q.expires_at < new Date(), booking_id: bk ? bk.booking_id : null };
}

/** ใบเสนอราคา → ช่องของตาราง booking (คู่กับ lib/rental.js) */
async function row(c, d) {
  const p = await openPlace(c, d.place_id); if (d.from < today()) fail(409, 'quote_expired'); const at = (x, hhmm) => `${x}T${hhmm}:00+07:00`;
  return { place: p, category: p.category_code, room: d.room_type_id, car: null, back: null, name: d.room_name, start: at(d.from, d.policy.checkin_from), end: at(d.to, d.policy.checkout_by), qty: d.rooms, guests: d.rooms * d.guests, price: { nights: d.nights, extras: d.extras }, base: d.base, extra: d.extra };
}
/**
 * ปรับยอดห้องรายคืนทั้งชุดในธุรกรรมเดียว · moves = [{ room, date, held, confirmed }] ส่วนต่างของแต่ละยอด (คืนเดียวกันรวมให้ก่อน)
 * ล็อกประเภทห้อง (กันแก้จำนวนห้องพร้อมกัน) แล้วล็อกแถวรายคืนเรียงตามห้องและวันที่ — จองหลายคืนพร้อมกันจึงไม่ค้างรอกันเอง
 */
async function shift(c, moves) {
  const by = new Map(); for (const m of moves) { const k = `${m.room}|${m.date}`; const x = by.get(k) || { room: m.room, date: m.date, held: 0, confirmed: 0 }; x.held += m.held || 0; x.confirmed += m.confirmed || 0; by.set(k, x); }
  const list = [...by.values()].filter((x) => x.held || x.confirmed).sort((a, b) => (a.room + a.date < b.room + b.date ? -1 : 1)); if (!list.length) return;
  await c.query('SELECT 1 FROM market.room_type WHERE room_type_id = ANY($1::uuid[]) ORDER BY room_type_id FOR SHARE', [[...new Set(list.map((x) => x.room))]]);
  const args = [list.map((x) => x.room), list.map((x) => x.date)];
  await c.query('INSERT INTO market.room_night (room_type_id, stay_date, capacity) SELECT x.r, x.d, t.rooms FROM unnest($1::uuid[], $2::date[]) x(r, d) JOIN market.room_type t ON t.room_type_id = x.r ORDER BY x.r, x.d ON CONFLICT DO NOTHING', args);
  const rows = (await c.query(`SELECT n.room_type_id, to_char(n.stay_date, 'YYYY-MM-DD') AS date, n.capacity, n.blocked, n.held, n.confirmed FROM market.room_night n JOIN unnest($1::uuid[], $2::date[]) x(r, d) ON n.room_type_id = x.r AND n.stay_date = x.d ORDER BY n.room_type_id, n.stay_date FOR UPDATE OF n`, args)).rows;
  const now = new Map(rows.map((r) => [`${r.room_type_id}|${r.date}`, r]));
  const full = list.filter((x) => { const r = now.get(`${x.room}|${x.date}`); return x.held + x.confirmed > 0 && r.blocked + r.held + x.held + r.confirmed + x.confirmed > r.capacity; }); if (full.length) fail(409, 'rooms_full', { dates: full.map((x) => x.date) });
  await c.query('UPDATE market.room_night n SET held = n.held + x.h, confirmed = n.confirmed + x.c, updated_at = now() FROM unnest($1::uuid[], $2::date[], $3::int[], $4::int[]) x(r, d, h, c) WHERE n.room_type_id = x.r AND n.stay_date = x.d', [...args, list.map((x) => x.held), list.map((x) => x.confirmed)]);
}
const rowsOf = async (c, id) => (await c.query(`SELECT to_char(stay_date, 'YYYY-MM-DD') AS date, room_type_id AS room, qty, price::float8 AS price, state FROM market.booking_night WHERE booking_id = $1 ORDER BY stay_date`, [id])).rows;
/** กันห้องของการจองใหม่ */
async function take(c, bk, d, state) {
  const { nights } = d;
  await shift(c, nights.map((n) => ({ room: bk.room_type_id, date: n.date, [state]: bk.qty })));
  await c.query('INSERT INTO market.booking_night (booking_id, stay_date, room_type_id, qty, price, state) SELECT $1, d, $2, $3, p, $4 FROM unnest($5::date[], $6::numeric[]) x(d, p)', [bk.booking_id, bk.room_type_id, bk.qty, state, nights.map((n) => n.date), nights.map((n) => n.price)]);
}
/** ยืนยันแล้ว: ยอดกันไว้ → ยอดยืนยัน */
async function firm(c, bk) {
  const rows = (await rowsOf(c, bk.booking_id)).filter((n) => n.state === 'held'); await shift(c, rows.map((n) => ({ room: n.room, date: n.date, held: -n.qty, confirmed: n.qty }))); await c.query(`UPDATE market.booking_night SET state = 'confirmed' WHERE booking_id = $1 AND state = 'held'`, [bk.booking_id]);
}
/** คืนห้องตั้งแต่คืนวันที่ from (ไม่ระบุ = ทุกคืน) · เรียกซ้ำไม่คืนซ้ำ เพราะคืนที่คืนแล้วเป็น released */
async function release(c, bk, from = '0001-01-01') {
  const rows = (await rowsOf(c, bk.booking_id)).filter((n) => n.state !== 'released' && n.date >= from); await shift(c, rows.map((n) => ({ room: n.room, date: n.date, [n.state]: -n.qty }))); await c.query(`UPDATE market.booking_night SET state = 'released' WHERE booking_id = $1 AND stay_date >= $2 AND state <> 'released'`, [bk.booking_id, from]); return rows;
}
/** ย้ายไปวันหรือห้องใหม่: คืนที่ตรงกันไม่นับซ้ำ ห้องใหม่ไม่พอ = ใบจองเดิมอยู่ครบ */
async function swap(c, bk, room, nights) {
  const old = (await rowsOf(c, bk.booking_id)).filter((n) => n.state !== 'released'); const state = 'confirmed';
  await shift(c, [...old.map((n) => ({ room: n.room, date: n.date, [n.state]: -n.qty })), ...nights.map((n) => ({ room, date: n.date, [state]: bk.qty }))]); await c.query('DELETE FROM market.booking_night WHERE booking_id = $1', [bk.booking_id]);
  await c.query('INSERT INTO market.booking_night (booking_id, stay_date, room_type_id, qty, price, state) SELECT $1, d, $2, $3, p, $4 FROM unnest($5::date[], $6::numeric[]) x(d, p)', [bk.booking_id, room, bk.qty, state, nights.map((n) => n.date), nights.map((n) => n.price)]);
}

/** ค่าเสริมที่ผู้ให้บริการตั้ง (ห้องและรถใช้รูปแบบเดียวกัน) */
function readExtras(v) { const ex = Array.isArray(v) ? v : []; if (ex.length > 10) bad('extras'); return ex.map((e, i) => ({ key: `x${i + 1}`, name: text(e && e.name, 'extras', 2, 80), price: num(e && e.price, 'extras', { dp: 2, max: 1e5 }), per: str(e && e.per) === 'night' ? 'night' : 'stay' })); }
/** ผู้ให้บริการตั้งจำนวนห้องใหม่: คืนต่อจากวันนี้ปรับตาม ต่ำกว่าที่จองหรือปิดไว้แล้วไม่ได้ */
async function resize(c, room, rooms) {
  const over = (await c.query(`SELECT to_char(stay_date, 'YYYY-MM-DD') AS date FROM (SELECT * FROM market.room_night WHERE room_type_id = $1 AND stay_date >= $2 ORDER BY stay_date FOR UPDATE) n WHERE blocked + held + confirmed > $3 ORDER BY 1 LIMIT 10`, [room, today(), rooms])).rows; if (over.length) fail(409, 'rooms_in_use', { dates: over.map((x) => x.date) });
  await c.query('UPDATE market.room_night SET capacity = $3, updated_at = now() WHERE room_type_id = $1 AND stay_date >= $2', [room, today(), rooms]);
}
/** ปฏิทินของผู้ให้บริการ: ปิดห้องหรือตั้งราคาเฉพาะวัน · blocked/price ที่ไม่ส่งมา = ไม่เปลี่ยน · price ว่าง = กลับไปใช้ราคาปกติ */
async function setNights(c, room, b) {
  const from = str(b.from); const to = str(b.to) || from; if (!isDate(from) || from < today()) bad('from'); if (!isDate(to) || to < from || nightsOf(from, to) > AHEAD) bad('to'); const dow = Array.isArray(b.days) && b.days.length ? b.days.map(Number) : null; if (dow && dow.some((x) => !Number.isInteger(x) || x < 0 || x > 6)) bad('days');
  const dates = datesOf(from, addDays(to, 1)).filter((x) => !dow || dow.includes(new Date(`${x}T00:00:00Z`).getUTCDay())); if (!dates.length) bad('days');
  const t = (await c.query('SELECT rooms FROM market.room_type WHERE room_type_id = $1 FOR SHARE', [room])).rows[0]; const block = b.blocked === undefined ? null : num(b.blocked, 'blocked', { max: t.rooms, dp: 0 }); const setPrice = b.price !== undefined; const p = setPrice ? num(b.price, 'price', { above: true, dp: 2, max: 1e6, required: false }) : null; if (block === null && !setPrice) bad('blocked');
  await c.query('INSERT INTO market.room_night (room_type_id, stay_date, capacity) SELECT $1, d, $3 FROM unnest($2::date[]) d ORDER BY d ON CONFLICT DO NOTHING', [room, dates, t.rooms]);
  const rows = (await c.query(`SELECT to_char(stay_date, 'YYYY-MM-DD') AS date, capacity, held + confirmed AS used FROM market.room_night WHERE room_type_id = $1 AND stay_date = ANY($2::date[]) ORDER BY stay_date FOR UPDATE`, [room, dates])).rows;
  if (block !== null) { const over = rows.filter((r) => r.used + block > r.capacity); if (over.length) fail(409, 'rooms_in_use', { dates: over.slice(0, 10).map((r) => r.date) }); await c.query('UPDATE market.room_night SET blocked = $3, updated_at = now() WHERE room_type_id = $1 AND stay_date = ANY($2::date[])', [room, dates, block]); }
  if (setPrice) await c.query('UPDATE market.room_night SET price = $3, updated_at = now() WHERE room_type_id = $1 AND stay_date = ANY($2::date[])', [room, dates, p]);
  return dates.length;
}

module.exports = { MAX_NIGHTS, WHY_SQL, FROM, ROOM, cents, today, addDays, nightsOf, datesOf, readDates, readPeople, search, place, openPlace, price, extraSum, quote, quoteView, saveQuote, pickExtras, readExtras, row, policyOf, shift, rowsOf, take, firm, release, swap, resize, setNights, text };
