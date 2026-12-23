/**
 * รถเช่าขับเอง ช่วง 9 (grant_market_rental_mk9.sql): รุ่นรถ ราคา รถรายคัน และการรับคืน — ขั้นตอนการจองและเงินใช้แกนเดียวกับที่พัก (lib/booking.js)
 *   rent()       วิธีนับวัน: รอบละ 24 ชั่วโมง ชั่วโมงที่เกินคิดรายชั่วโมงแต่รวมแล้วไม่เกินราคาหนึ่งวัน
 *   pick()       เลือกรถว่างครบทุกคัน: ไม่ซ้อนกับการจองอื่นหรือช่วงซ่อม (รวมเวลาเตรียมรถ) จอดอยู่ที่จุดรับ ณ เวลานั้น และภาษี พ.ร.บ. ประกัน ไม่หมดก่อนคืน
 *   take()       กันรถ ล็อกที่รุ่นรถก่อนเลือกคัน · ฐานข้อมูลกันเวลาซ้อนอีกชั้น (car_no_overlap) คันใดไม่ว่าง = ไม่กันเลยทั้งชุด
 *   begin()      ส่งมอบ: ตรวจผู้ขับ เลขไมล์ น้ำมัน รูป — ส่งมอบได้เฉพาะรถที่ตรวจพร้อมแล้ว
 *   settlePlan() / finish()  คืนรถ: เทียบกับตอนรับแล้วคิดเกินเวลา ระยะทาง และน้ำมันตามอัตราที่ตกลง เป็นรายการขอหักเงินประกัน ผู้เช่าหรือทีมงานเท่านั้นที่อนุมัติ
 * แยกจากรถขนส่งสินค้าทั้งหมด · ลำดับการล็อก: การจอง → รุ่นรถ → รถ (เรียงตาม car_id)
 */
const M = require('./marketCore');
const Y = require('./stay');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const K = () => require('./booking'); // eslint-disable-line global-require
const { fail, bad, str, num, text, isUuid } = M; const { cents, addDays } = Y;
const BODY = { sedan: 'รถเก๋ง', suv: 'SUV', pickup: 'รถกระบะ', van: 'รถตู้', motorcycle: 'รถจักรยานยนต์', other: 'อื่น ๆ' };
const MAX_DAYS = 60; const AHEAD = 365;
const bkk = (t) => new Date(+new Date(t) + 7 * 3600e3).toISOString(); const dayOf = (t) => bkk(t).slice(0, 10); const clock = (t) => bkk(t).slice(11, 16);
const hoursOf = (a, b) => (new Date(b) - new Date(a)) / 3600e3;
/** 'YYYY-MM-DDTHH:MM' เวลาไทย → Date · ลงตัวทุก 30 นาที */
function readTime(v, field) { const m = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):(00|30)$/.exec(str(v)); if (!m || !M.isDate(m[1])) bad(field); return new Date(`${m[1]}T${m[2]}:${m[3]}:00+07:00`); }
function readTimes(b) {
  const start = readTime(b.from, 'from'); const end = readTime(b.to, 'to'); if (start < new Date()) bad('from'); if (start > Date.now() + AHEAD * 864e5) bad('from'); if (hoursOf(start, end) < 1) bad('to'); if (hoursOf(start, end) > MAX_DAYS * 24) bad('to', { max_days: MAX_DAYS }); return { start, end };
}
const readCars = (b) => num(b.cars ?? 1, 'cars', { min: 1, max: 20, dp: 0 });
/** ค่าเช่าต่อคัน { days รอบเต็ม, hours ชั่วโมงที่เกิน, amount, rounds จำนวนวันที่ใช้คิดระยะทางและค่าเสริมรายวัน } */
function rent(rate, start, end) {
  const h = Math.max(hoursOf(start, end), 0); let days = Math.floor(h / 24 + 1e-9); let hours = Math.ceil(h - days * 24 - 1e-9); if (hours * rate.hour >= rate.day) { days += 1; hours = 0; } return { days, hours, amount: cents(days * rate.day + hours * rate.hour), rounds: Math.max(Math.ceil(h / 24 - 1e-9), 1) };
}
const rateOf = (t) => ({ day: Number(t.day_price), hour: Number(t.hour_price), km_per_day: t.km_per_day, km: Number(t.km_price), fuel: Number(t.fuel_price) });
const spell = (r) => [r.days ? `${r.days} วัน` : '', r.hours ? `${r.hours} ชั่วโมง` : ''].filter(Boolean).join(' ');

// ------------------------------------------------------------------ จุดรับรถและรุ่นรถที่เปิดจองได้
/** เหตุผลที่จุดรับรถยังเปิดจองไม่ได้ (b = branch · p = stay_place) */
const WHY_SQL = `array_remove(ARRAY[
  CASE WHEN p.status <> 'approved' THEN 'place_' || p.status END,
  CASE WHEN p.status = 'approved' AND p.license_until < (now() AT TIME ZONE 'Asia/Bangkok')::date THEN 'license_expired' END,
  CASE WHEN b.status <> 'active' THEN 'branch_' || b.status END,
  CASE WHEN NOT EXISTS (SELECT 1 FROM market.car c JOIN market.car_type t USING (car_type_id) WHERE c.branch_id = b.branch_id AND c.status NOT IN ('off', 'repair') AND t.status = 'active') THEN 'no_cars' END,
  CASE WHEN p.pay_when = 'before' AND NOT EXISTS (SELECT 1 FROM market.seller_account a WHERE a.org_id = p.org_id) THEN 'no_account' END,
  CASE WHEN NOT EXISTS (SELECT 1 FROM identity.organization v JOIN identity.organization_role vr ON vr.org_id = v.org_id AND vr.role_type = 'BookingProvider' AND vr.status = 'Verified' WHERE v.org_id = p.org_id AND v.kyb_status = 'Verified') THEN 'seller_not_verified' END,
  CASE WHEN NOT EXISTS (SELECT 1 FROM market.category k WHERE k.group_code = 'rental' AND market.is_open(k.category_code, b.branch_id)) THEN 'category_closed' END], NULL)`;
const FROM = `market.stay_place p JOIN market.branch b ON b.branch_id = p.branch_id AND b.kind = 'rental' JOIN identity.organization o ON o.org_id = p.org_id`;
/** จุดรับรถเปิดอยู่โดยไม่ดูจำนวนรถ (รถอาจกำลังมาจากจุดอื่น) */
const OPEN = `cardinality(array_remove(${WHY_SQL}, 'no_cars')) = 0`;
const PCOLS = `p.branch_id, p.org_id, b.name AS place_name, b.address, b.province_code, b.lat::float8 AS lat, b.lng::float8 AS lng, o.org_name AS host, p.description, p.house_rules, p.driver_rules, p.photos, p.pay_when, p.hold_hours, p.cancel_rules, p.noshow_pct, p.noshow_hours, p.prep_minutes, p.grace_minutes, p.returns, b.open_days, to_char(b.open_from, 'HH24:MI') AS open_from, to_char(b.open_to, 'HH24:MI') AS open_to`;
const TCOLS = `t.car_type_id, t.category_code, t.name, t.body, t.seats, t.gear, t.fuel, t.description AS car_description, t.day_price::float8 AS day_price, t.hour_price::float8 AS hour_price, t.km_per_day, t.km_price::float8 AS km_price, t.fuel_price::float8 AS fuel_price, t.coverage, t.exclusions, t.excess::float8 AS excess, t.deposit::float8 AS deposit, t.extras, t.photo_url`;
/** รถที่ใช้ได้ในช่วงนั้น: $1 รุ่น · $2 จุดรับ · $3 เริ่ม · $4 คืน · $5 นาทีเตรียมรถ · $6 จุดคืน · $7 การจองที่ไม่นับ */
const FREE = `c.car_type_id = $1 AND c.status NOT IN ('repair', 'off') AND LEAST(c.tax_until, c.act_until, COALESCE(c.insured_until, c.act_until)) >= ($4::timestamptz AT TIME ZONE 'Asia/Bangkok')::date AND market.car_at(c.car_id, $3::timestamptz, $7::uuid) = $2
  AND NOT EXISTS (SELECT 1 FROM market.car_slot s WHERE s.car_id = c.car_id AND s.state <> 'released' AND ($7::uuid IS NULL OR s.booking_id IS DISTINCT FROM $7::uuid) AND s.busy && tstzrange($3::timestamptz, $4::timestamptz + make_interval(mins => $5::int)))
  AND NOT EXISTS (SELECT 1 FROM market.car_slot s JOIN market.booking k USING (booking_id) WHERE s.car_id = c.car_id AND s.state = 'confirmed' AND k.status = 'in_service' AND k.end_at < now() AND k.booking_id IS DISTINCT FROM $7::uuid)
  AND ($6::uuid = $2 OR NOT EXISTS (SELECT 1 FROM market.car_slot s WHERE s.car_id = c.car_id AND s.state IN ('held', 'confirmed') AND s.booking_id IS DISTINCT FROM $7::uuid AND lower(s.busy) > $3::timestamptz))`;
const freeArgs = (type, from, w, prep, to, skip = null) => [type, from, w.start, w.end, prep, to || from, skip];
const countFree = async (c, ...a) => (await c.query(`SELECT count(*)::int AS n FROM market.car c WHERE ${FREE}`, freeArgs(...a))).rows[0].n;
/** เลือกคันที่ช่วงว่างก่อนหน้าสั้นที่สุดก่อน เพื่อไม่ทำให้คันอื่นเหลือช่องว่างเล็ก ๆ · keep = คันเดิมมาก่อน */
async function pick(c, n, type, from, w, prep, to, skip = null, keep = []) {
  const rows = (await c.query(`SELECT c.car_id, c.plate FROM market.car c WHERE ${FREE} ORDER BY c.car_id = ANY($8::uuid[]) DESC, (SELECT max(upper(s.busy)) FROM market.car_slot s WHERE s.car_id = c.car_id AND s.state <> 'released' AND s.booking_id IS DISTINCT FROM $7::uuid AND upper(s.busy) <= $3) DESC NULLS LAST, c.plate LIMIT $9`, [...freeArgs(type, from, w, prep, to, skip), keep, n])).rows;
  if (rows.length < n) fail(409, 'cars_full', { free: rows.length }); return rows;
}
const lockType = (c, id) => c.query('SELECT 1 FROM market.car_type WHERE car_type_id = $1 FOR UPDATE', [id]);
/** เวลาทำการของจุดรับและจุดคืน */
function inHours(p, t, field) { const d = new Date(`${dayOf(t)}T00:00:00Z`).getUTCDay(); if (!p.open_days.includes(d) || (p.open_from && (clock(t) < p.open_from || clock(t) > p.open_to))) fail(409, 'place_closed', { field, open_from: p.open_from, open_to: p.open_to, open_days: p.open_days, place: p.place_name }); }
async function openPlace(c, id) { const p = isUuid(id) ? (await c.query(`SELECT ${PCOLS} FROM ${FROM} WHERE p.branch_id = $1 AND ${OPEN}`, [id])).rows[0] : null; return p || fail(404, 'place_not_found'); }
async function returnPlace(c, p, id) {
  if (!str(id) || str(id) === p.branch_id) return { ...p, fee: 0 }; const x = p.returns.find((r) => r.branch_id === str(id)); if (!x) fail(409, 'return_not_allowed'); const q = (await c.query(`SELECT ${PCOLS} FROM ${FROM} WHERE p.branch_id = $1 AND p.org_id = $2 AND b.status = 'active'`, [x.branch_id, p.org_id])).rows[0]; if (!q) fail(409, 'return_not_allowed'); return { ...q, fee: Number(x.fee) };
}
async function typeOf(c, id, p) { const t = isUuid(id) ? (await c.query(`SELECT ${TCOLS} FROM market.car_type t WHERE t.car_type_id = $1 AND t.org_id = $2 AND t.status = 'active' AND market.is_open(t.category_code, $3)`, [id, p.org_id, p.branch_id])).rows[0] : null; return t || fail(404, 'car_not_found'); }

async function search(c, me, f) {
  const prov = str(f.province) || null; if (prov && !TH_PROVINCE_NAME[prov]) bad('province'); const w = str(f.from) || str(f.to) ? readTimes(f) : null; const n = readCars(f); const body = str(f.body) || null; if (body && !BODY[body]) bad('body'); const q = str(f.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'); const size = 24; const page = Math.min(Math.max(Number.parseInt(f.page, 10) || 1, 1), 500);
  const rows = (await c.query(`SELECT ${PCOLS}, ${TCOLS}, (SELECT count(*)::int FROM market.car x WHERE x.car_type_id = t.car_type_id AND x.branch_id = p.branch_id AND x.status NOT IN ('off', 'repair')) AS here FROM ${FROM} JOIN market.car_type t ON t.org_id = p.org_id AND t.status = 'active' AND market.is_open(t.category_code, b.branch_id)
     WHERE ${OPEN} AND ($1::text IS NULL OR b.province_code = $1) AND ($2::text IS NULL OR t.body = $2) AND ($3 = '' OR t.name ILIKE '%' || $3 || '%' OR b.name ILIKE '%' || $3 || '%' OR b.address ILIKE '%' || $3 || '%')
       AND EXISTS (SELECT 1 FROM market.car x WHERE x.car_type_id = t.car_type_id AND x.status NOT IN ('off', 'repair') AND (x.branch_id = p.branch_id OR EXISTS (SELECT 1 FROM market.car_slot s WHERE s.car_id = x.car_id AND s.to_branch = p.branch_id AND s.state IN ('held', 'confirmed') AND upper(s.busy) > now()))) ORDER BY t.day_price, t.name, b.name, t.car_type_id, b.branch_id LIMIT 500`, [prov, body, q])).rows;
  const out = []; for (const r of rows) { // eslint-disable-line no-restricted-syntax
    if (w) { let shut = false; try { inHours(r, w.start, 'from'); inHours(r, w.end, 'to'); } catch (e) { shut = true; } if (shut) continue; } const free = w ? await countFree(c, r.car_type_id, r.branch_id, w, r.prep_minutes) : r.here; if (free < (w ? n : 1)) continue; // eslint-disable-line no-continue, no-await-in-loop
    out.push({ car_type_id: r.car_type_id, branch_id: r.branch_id, name: r.name, body: r.body, body_th: BODY[r.body], seats: r.seats, gear: r.gear, fuel: r.fuel, photo: r.photo_url || r.photos[0] || null, place_name: r.place_name, host: r.host, province: TH_PROVINCE_NAME[r.province_code], day_price: r.day_price, km_per_day: r.km_per_day, free, total: w ? cents(rent(rateOf(r), w.start, w.end).amount * n) : null });
  }
  return { cars: out.slice((page - 1) * size, page * size), total: out.length, page, size, span: w ? spell(rent({ day: 24, hour: 1 }, w.start, w.end)) : null };
}
const extraDays = (list, rounds) => list.map((e) => ({ ...e, amount: cents(e.price * e.qty * (e.per === 'night' ? rounds : 1)) }));
/** ราคาทั้งใบ: ค่าเช่า (ฐานค่าธรรมเนียม) แยกจากค่าเสริมและค่าคืนต่างจุด */
function price(rate, w, n, extras, oneway) {
  const r = rent(rate, w.start, w.end); const ex = extraDays(extras, r.rounds); const lines = []; if (r.days) lines.push({ name: `ค่าเช่า ${r.days} วัน`, price: rate.day, count: r.days, unit: 'วัน', amount: cents(r.days * rate.day * n) }); if (r.hours) lines.push({ name: `ค่าเช่า ${r.hours} ชั่วโมง`, price: rate.hour, count: r.hours, unit: 'ชั่วโมง', amount: cents(r.hours * rate.hour * n) });
  return { span: spell(r), rounds: r.rounds, lines, extras: [...ex, ...(oneway ? [{ key: 'oneway', name: 'คืนรถต่างจุด', price: oneway, per: 'stay', qty: n, amount: cents(oneway * n) }] : [])], base: cents(r.amount * n), extra: cents(ex.reduce((s, e) => s + e.amount, 0) + oneway * n) };
}
const policyOf = (p, t, w) => ({ cancel: p.cancel_rules, noshow_pct: p.noshow_pct, noshow_hours: p.noshow_hours, checkin_from: clock(w.start), checkout_by: clock(w.end), house_rules: p.house_rules, driver_rules: p.driver_rules, grace_minutes: p.grace_minutes, prep_minutes: p.prep_minutes, coverage: t.coverage, exclusions: t.exclusions, excess: t.excess, rate: rateOf(t) });
/** หน้ารถหนึ่งรุ่นที่จุดรับหนึ่งแห่ง */
async function offer(c, me, place, type, f) {
  const p = await openPlace(c, place); const t = await typeOf(c, type, p); const back = await returnPlace(c, p, f.return_id); const n = readCars(f); let w = null; let state = {};
  const names = p.returns.length ? (await c.query(`SELECT b.branch_id, b.name, b.province_code FROM market.branch b WHERE b.branch_id = ANY($1::uuid[]) AND b.status = 'active'`, [p.returns.map((r) => r.branch_id)])).rows : [];
  if (str(f.from) || str(f.to)) { w = readTimes(f); let shut = null; try { inHours(p, w.start, 'from'); inHours(back, w.end, 'to'); } catch (e) { shut = e.body; } const x = price(rateOf(t), w, n, [], back.fee); state = { free: shut ? 0 : await countFree(c, t.car_type_id, p.branch_id, w, p.prep_minutes, back.branch_id), shut, span: x.span, rounds: x.rounds, base: x.base, extra: x.extra, total: cents(x.base + x.extra), lines: x.lines }; }
  const { org_id: orgId, cancel_rules: _r, returns, ...pub } = p;
  return { ...pub, ...t, body_th: BODY[t.body], province: TH_PROVINCE_NAME[p.province_code], policy: { cancel: p.cancel_rules, noshow_pct: p.noshow_pct }, returns: returns.map((r) => { const b = names.find((z) => z.branch_id === r.branch_id); return b && { branch_id: r.branch_id, name: b.name, province: TH_PROVINCE_NAME[b.province_code], fee: Number(r.fee) }; }).filter(Boolean), own: me.type === 'organization' && orgId === me.id, ...state };
}
async function quote(c, me, b) {
  const p = await openPlace(c, str(b.place_id)); if (me.type === 'organization' && p.org_id === me.id) fail(409, 'own_place'); const t = await typeOf(c, b.car_type_id, p); const w = readTimes(b); const n = readCars(b); const back = await returnPlace(c, p, b.return_id); inHours(p, w.start, 'from'); inHours(back, w.end, 'to');
  const free = await countFree(c, t.car_type_id, p.branch_id, w, p.prep_minutes, back.branch_id); if (free < n) fail(409, 'cars_full', { free }); const x = price(rateOf(t), w, n, Y.pickExtras(t, b.extras), back.fee);
  const data = { kind: 'rental', place_id: p.branch_id, place_name: p.place_name, host: p.host, province: TH_PROVINCE_NAME[p.province_code], return_id: back.branch_id, return_name: back.place_name, car_type_id: t.car_type_id, car_name: t.name, category_code: t.category_code, start_at: w.start, end_at: w.end, from: dayOf(w.start), to: dayOf(w.end), cars: n, ...x, deposit: cents(t.deposit * n), total: cents(x.base + x.extra), pay_when: p.pay_when, hold_hours: p.hold_hours, policy: policyOf(p, t, w),
    fee_percent: Number((await c.query('SELECT market.fee_now($1) AS n', [t.category_code])).rows[0].n) };
  return Y.saveQuote(c, me, data);
}

// ------------------------------------------------------------------ กันรถ (ตัวต่อของ lib/booking.js)
/** ใบเสนอราคา → ช่องของตาราง booking ที่ต่างจากที่พัก */
async function row(c, d) { const p = await openPlace(c, d.place_id); if (new Date(d.start_at) < new Date()) fail(409, 'quote_expired'); return { place: p, category: d.category_code, room: null, car: d.car_type_id, back: d.return_id, name: d.car_name, start: d.start_at, end: d.end_at, qty: d.cars, guests: d.cars, price: { lines: d.lines, extras: d.extras, span: d.span, rounds: d.rounds }, base: d.base, extra: d.extra }; }
const carsOf = async (c, id) => (await c.query(`SELECT s.slot_id, s.car_id, s.state, c.plate, c.status, c.odometer, c.fuel_level, c.color FROM market.car_slot s JOIN market.car c USING (car_id) WHERE s.booking_id = $1 AND s.state <> 'released' ORDER BY c.plate`, [id])).rows;
const namePlates = (c, bk) => c.query(`UPDATE market.booking SET unit_names = ARRAY(SELECT c.plate FROM market.car_slot s JOIN market.car c USING (car_id) WHERE s.booking_id = $1 AND s.state <> 'released' ORDER BY c.plate) WHERE booking_id = $1`, [bk.booking_id]);
const addSlots = async (c, bk, cars, w, prep, to, state, actor) => {
  try { await c.query(`INSERT INTO market.car_slot (car_id, booking_id, busy, ends_at, to_branch, state, created_by) SELECT x, $2, tstzrange($3::timestamptz, $4::timestamptz + make_interval(mins => $5::int)), $4, $6, $7, $8 FROM unnest($1::uuid[]) x`, [cars.map((x) => x.car_id), bk.booking_id, w.start, w.end, prep, to, state, actor]); } catch (e) { if (e.code === '23P01') fail(409, 'cars_full', { free: 0 }); throw e; }
};
async function take(c, bk, d, state) {
  await lockType(c, bk.car_type_id); const w = { start: bk.start_at, end: bk.end_at }; const cars = await pick(c, bk.qty, bk.car_type_id, bk.branch_id, w, bk.policy.prep_minutes, bk.return_branch_id);
  await addSlots(c, bk, cars, w, bk.policy.prep_minutes, bk.return_branch_id, state, 'system'); await namePlates(c, bk);
}
const firm = (c, bk) => c.query(`UPDATE market.car_slot SET state = 'confirmed' WHERE booking_id = $1 AND state = 'held'`, [bk.booking_id]);
const release = (c, bk) => c.query(`UPDATE market.car_slot SET state = 'released' WHERE booking_id = $1 AND state <> 'released'`, [bk.booking_id]);

/** เปลี่ยนเวลา ต่อเวลา หรือรถแทน: อัตราเดิมที่ตกลงไว้ใช้ต่อเมื่อเป็นรุ่นเดิม · ระหว่างเช่าขยายได้เฉพาะเวลาคืนและต้องเป็นรถคันเดิม */
async function plan(c, b, side, body) {
  const inn = b.status === 'in_service'; const w = inn ? { start: new Date(b.start_at), end: readTime(body.to, 'to') } : readTimes(body); if (inn && hoursOf(w.start, w.end) > MAX_DAYS * 24) bad('to', { max_days: MAX_DAYS }); if (inn && w.end <= Math.max(Date.now(), +new Date(b.end_at))) bad('to');
  const type = side === 'seller' && str(body.car_type_id) ? str(body.car_type_id) : b.car_type_id; if (inn && type !== b.car_type_id) bad('car_type_id'); const p = (await c.query(`SELECT ${PCOLS} FROM ${FROM} WHERE p.branch_id = $1`, [b.branch_id])).rows[0]; const t = isUuid(type) ? (await c.query(`SELECT ${TCOLS} FROM market.car_type t WHERE t.car_type_id = $1 AND t.org_id = $2 AND t.status <> 'archived'`, [type, b.org_id])).rows[0] : null; if (!t) fail(404, 'car_not_found');
  const back = (await c.query(`SELECT ${PCOLS} FROM ${FROM} WHERE p.branch_id = $1`, [b.return_branch_id])).rows[0]; if (+w.start === +new Date(b.start_at) && +w.end === +new Date(b.end_at) && type === b.car_type_id) fail(409, 'nothing_changed'); if (!inn) inHours(p, w.start, 'from'); inHours(back, w.end, 'to');
  const same = type === b.car_type_id; const mine = (await carsOf(c, b.booking_id)).map((x) => x.car_id); const args = [type, b.branch_id, w, b.policy.prep_minutes, b.return_branch_id, b.booking_id];
  let free = await countFree(c, ...args); let stuck = null;
  if (inn) { const hit = (await c.query(`SELECT min(lower(s.busy)) AS at FROM market.car_slot s WHERE s.car_id = ANY($1::uuid[]) AND s.state <> 'released' AND s.booking_id IS DISTINCT FROM $2 AND s.busy && tstzrange($3::timestamptz, $4::timestamptz + make_interval(mins => $5::int))`, [mine, b.booking_id, w.start, w.end, b.policy.prep_minutes])).rows[0].at; const docs = (await c.query(`SELECT 1 FROM market.car WHERE car_id = ANY($1::uuid[]) AND LEAST(tax_until, act_until, COALESCE(insured_until, act_until)) < $2`, [mine, dayOf(w.end)])).rowCount; free = hit || docs ? 0 : b.qty; stuck = hit ? new Date(+hit - b.policy.prep_minutes * 6e4) : null; }
  const oneway = (b.price.extras.find((e) => e.key === 'oneway') || {}).price || 0; const x = price(same ? b.policy.rate : rateOf(t), w, b.qty, b.price.extras.filter((e) => e.key !== 'oneway').map(({ amount: _a, ...e }) => e), oneway); const now = cents(Number(b.base_amount) + Number(b.extra_amount)); let { base, lines } = x; let total = cents(x.base + x.extra);
  if (side === 'seller' && total > now) { base = Math.max(cents(now - x.extra), 0); lines = [{ name: `ค่าเช่า ${x.span} ราคาเดิม`, price: null, amount: base }]; total = cents(base + x.extra); } // ผู้ให้เช่าขอเปลี่ยน: ผู้เช่าไม่จ่ายเพิ่ม
  const dep = same ? Number(b.deposit) : Math.min(cents(t.deposit * b.qty), Number(b.deposit));
  return { car_type_id: type, item: t.name, room_name: t.name, start_at: w.start, end_at: w.end, from: dayOf(w.start), to: dayOf(w.end), lines, extras: x.extras, span: x.span, rounds: x.rounds, base, extra: x.extra, total, before: now, diff: cents(total - now), deposit: dep, policy: same ? undefined : { coverage: t.coverage, exclusions: t.exclusions, excess: t.excess, rate: rateOf(t) }, free: free >= b.qty, free_cars: free, latest: stuck, full_on: [], instant: side === 'buyer' && !inn && K().backPct(b, dayOf(b.start_at)) === 100, before_room: b.item_name, before_start: b.start_at, before_end: b.end_at };
}
async function apply(c, b, x, actor) {
  await lockType(c, x.car_type_id); const w = { start: new Date(x.start_at), end: new Date(x.end_at) }; const mine = (await carsOf(c, b.booking_id)).map((r) => r.car_id);
  if (b.status === 'in_service') { try { await c.query(`UPDATE market.car_slot SET busy = tstzrange(lower(busy), $2::timestamptz + make_interval(mins => $3::int)), ends_at = $2 WHERE booking_id = $1 AND state = 'confirmed'`, [b.booking_id, w.end, b.policy.prep_minutes]); } catch (e) { if (e.code === '23P01') fail(409, 'cars_full', { free: 0 }); throw e; } } else {
    const cars = await pick(c, b.qty, x.car_type_id, b.branch_id, w, b.policy.prep_minutes, b.return_branch_id, b.booking_id, mine); await release(c, b); await addSlots(c, b, cars, w, b.policy.prep_minutes, b.return_branch_id, 'confirmed', actor);
  }
  const gap = cents(Number(b.base_amount) + Number(b.extra_amount) - Number(b.charge)); const policy = { ...b.policy, ...(x.policy || {}), checkin_from: clock(w.start), checkout_by: clock(w.end) };
  await K().set(c, b, `car_type_id = $2, item_name = $3, start_on = $4, end_on = $5, start_at = $6, end_at = $7, price = $8, base_amount = $9, extra_amount = $10, charge = $11, deposit = $12, policy = $13, late_told_at = NULL`, [x.car_type_id, x.item, x.from, x.to, w.start, w.end, { lines: x.lines, extras: x.extras, span: x.span, rounds: x.rounds }, x.base, x.extra, Math.max(cents(x.total - gap), 0), x.deposit, policy]);
  await namePlates(c, b); await K().say(c, b, 'moved', actor, { start: x.start_at, end: x.end_at, room: x.item, amount: x.diff });
}
/** เปลี่ยนคันในรุ่นเดียวกันก่อนส่งมอบ เช่น คันเดิมเสียหรือยังไม่คืน */
async function swapCar(c, b, body, actor) {
  if (b.status !== 'confirmed') fail(409, 'wrong_status', { status: b.status }); await lockType(c, b.car_type_id); const old = (await carsOf(c, b.booking_id)).find((x) => x.car_id === str(body.car_id)); if (!old) fail(404, 'car_not_found'); const mine = (await carsOf(c, b.booking_id)).map((x) => x.car_id);
  const free = (await c.query(`SELECT c.car_id, c.plate FROM market.car c WHERE ${FREE} AND NOT c.car_id = ANY($8::uuid[]) ORDER BY c.plate`, [...freeArgs(b.car_type_id, b.branch_id, { start: b.start_at, end: b.end_at }, b.policy.prep_minutes, b.return_branch_id, b.booking_id), mine])).rows; if (!str(body.new_id)) return { free };
  const to = free.find((x) => x.car_id === str(body.new_id)); if (!to) fail(409, 'cars_full', { free: free.length }); await c.query(`UPDATE market.car_slot SET state = 'released' WHERE slot_id = $1`, [old.slot_id]); await addSlots(c, b, [to], { start: b.start_at, end: b.end_at }, b.policy.prep_minutes, b.return_branch_id, 'confirmed', actor); await namePlates(c, b); await K().set(c, b); await K().say(c, b, 'car_swapped', actor, { from_plate: old.plate, to_plate: to.plate }); return null;
}

// ------------------------------------------------------------------ รับรถและคืนรถ
async function readCarsState(c, b, body) {
  const cars = await carsOf(c, b.booking_id); const list = Array.isArray(body.cars) ? body.cars : []; return cars.map((x) => { const v = list.find((z) => z && str(z.car_id) === x.car_id); if (!v) bad('cars'); return { ...x, km: num(v.odometer, 'odometer', { dp: 0, max: 9999999 }), level: num(v.fuel_level, 'fuel_level', { dp: 0, max: 8 }), memo: text(v.note, 'note', 0, 500), driver: v.driver }; });
}
async function begin(c, b, body, actor) {
  if (Date.now() < new Date(b.start_at) - 3 * 3600e3) fail(409, 'too_early', { from: new Date(new Date(b.start_at) - 3 * 3600e3) }); const cars = await readCarsState(c, b, body); const files = Array.isArray(body.file_ids) ? body.file_ids.filter(Boolean) : []; if (!files.length) bad('file_ids');
  await c.query('SELECT 1 FROM market.car WHERE car_id = ANY($1::uuid[]) ORDER BY car_id FOR UPDATE', [cars.map((x) => x.car_id)]); const not = (await c.query(`SELECT plate, status FROM market.car WHERE car_id = ANY($1::uuid[]) AND status <> 'ready'`, [cars.map((x) => x.car_id)])).rows; if (not.length) fail(409, 'car_not_ready', { cars: not }); let first = null;
  for (const x of cars) { // eslint-disable-line no-restricted-syntax
    if (x.km < x.odometer) fail(409, 'odometer_back', { plate: x.plate, last: x.odometer }); const v = x.driver || {}; const until = str(v.license_until); if (!M.isDate(until) || until < dayOf(b.end_at)) bad('license_until', { need: dayOf(b.end_at) }); if (!/^\d{4}$/.test(str(v.license_last4))) bad('license_last4'); if (v.checked !== true) bad('driver_checked');
    const driver = { name: text(v.name, 'driver_name', 2, 120), license_last4: str(v.license_last4), license_until: until };
    const id = (await c.query(`INSERT INTO market.car_handover (booking_id, car_id, side, odometer, fuel_level, note, driver, created_by) VALUES ($1, $2, 'out', $3, $4, $5, $6, $7) RETURNING handover_id`, [b.booking_id, x.car_id, x.km, x.level, x.memo, driver, actor])).rows[0].handover_id; first = first || id; // eslint-disable-line no-await-in-loop
    await c.query(`UPDATE market.car SET status = 'out', odometer = $2, fuel_level = $3, updated_at = now() WHERE car_id = $1`, [x.car_id, x.km, x.level]); // eslint-disable-line no-await-in-loop
  }
  await K().set(c, b, `status = 'in_service', started_at = now()`); await K().say(c, b, 'car_out', actor, { units: cars.map((x) => x.plate).join(', ') }); await K().notify(c, b, 'buyer', 'รับรถแล้ว ตรวจสภาพที่บันทึกไว้', `${b.booking_no} — เปิดการจองแล้วยืนยันเลขไมล์ น้ำมัน และรูปสภาพรถ`); return first;
}
const STEP = 'ใน 8 ส่วน';
/** รายการส่วนต่างตามอัตราที่ตกลงตอนจอง (ยังไม่หักอะไร) */
async function settlePlan(c, b, body) {
  if (b.status !== 'in_service') fail(409, 'wrong_status', { status: b.status }); const cars = await readCarsState(c, b, body); const at = str(body.returned_at) ? readTimeAny(body.returned_at) : new Date(); if (at > Date.now() + 6e4 || at < new Date(b.started_at) - 6e4) bad('returned_at'); const out = (await c.query(`SELECT * FROM market.car_handover WHERE booking_id = $1 AND side = 'out'`, [b.booking_id])).rows; const { rate } = b.policy; const items = [];
  const late = hoursOf(b.end_at, at) * 60; const lateCar = late > b.policy.grace_minutes ? rent(rate, b.end_at, at) : null; if (lateCar) items.push({ kind: 'late', label: `คืนช้า ${spell(lateCar)}`, amount: cents(lateCar.amount * cars.length) });
  const rounds = Math.max(rent(rate, b.start_at, at).rounds, b.price.rounds || 1);
  for (const x of cars) { const o = out.find((z) => z.car_id === x.car_id); if (x.km < o.odometer) fail(409, 'odometer_back', { plate: x.plate, last: o.odometer }); const over = rate.km_per_day ? x.km - o.odometer - rate.km_per_day * rounds : 0; if (over > 0 && rate.km > 0) items.push({ kind: 'km', label: `${x.plate} ระยะทางเกิน ${over.toLocaleString('th-TH')} กม.`, amount: cents(over * rate.km) }); const low = o.fuel_level - x.level; if (low > 0 && rate.fuel > 0) items.push({ kind: 'fuel', label: `${x.plate} น้ำมันขาด ${low} ${STEP}`, amount: cents(low * rate.fuel) }); }
  const whole = rent(rate, b.start_at, b.end_at).amount * b.qty; const used = at < new Date(b.end_at) ? Math.min(rent(rate, b.start_at, at).amount * b.qty, whole) : whole; const unused = whole > 0 ? cents(Number(b.base_amount) * Math.max(1 - used / whole, 0)) : 0;
  const m = await K().money(c, b); const held = cents(Math.max(Math.min(Number(b.deposit), m.paid - m.due), 0));
  return { at, cars, items, unused, held, summary: cars.map((x) => { const o = out.find((z) => z.car_id === x.car_id); return { car_id: x.car_id, plate: x.plate, km_out: o.odometer, km_back: x.km, km: x.km - o.odometer, fuel_out: o.fuel_level, fuel_back: x.level }; }), allowed_km: rate.km_per_day ? rate.km_per_day * rounds : null, late_minutes: Math.max(Math.round(late), 0), grace_minutes: b.policy.grace_minutes };
}
const readTimeAny = (v) => { const m = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(str(v)); if (!m) bad('returned_at'); const d = new Date(`${str(v)}:00+07:00`); if (Number.isNaN(+d)) bad('returned_at'); return d; };
/** items = รายการที่ผู้ให้เช่าขอหัก (ลดหรือเอาออกได้ เกินอัตราที่ตกลงไม่ได้) + ความเสียหาย */
async function finish(c, b, body, actor) {
  const x = await settlePlan(c, b, body); const files = Array.isArray(body.file_ids) ? body.file_ids.filter(Boolean) : []; if (!files.length) bad('file_ids'); const ask = []; const wants = Array.isArray(body.items) ? body.items : []; if (wants.length > 40) bad('items');
  for (const w of wants) { const amount = num(w && w.amount, 'items', { dp: 2, max: 1e7 }); if (!amount) continue; if (str(w.kind) === 'damage') { ask.push({ kind: 'damage', label: text(w.label, 'items', 3, 200), amount }); continue; } const i = x.items.find((z) => z.kind === str(w.kind) && z.label === str(w.label)); if (!i || amount > i.amount + 0.004) bad('items', { reason: 'over_rate' }); ask.push({ ...i, amount }); } // eslint-disable-line no-restricted-syntax, no-continue
  let first = null; for (const r of x.cars) { const id = (await c.query(`INSERT INTO market.car_handover (booking_id, car_id, side, odometer, fuel_level, note, at, created_by) VALUES ($1, $2, 'back', $3, $4, $5, $6, $7) RETURNING handover_id`, [b.booking_id, r.car_id, r.km, r.level, r.memo, x.at, actor])).rows[0].handover_id; first = first || id; await c.query(`UPDATE market.car SET status = 'check', odometer = $2, fuel_level = $3, branch_id = $4, updated_at = now() WHERE car_id = $1`, [r.car_id, r.km, r.level, b.return_branch_id]); } // eslint-disable-line no-await-in-loop, no-restricted-syntax
  await c.query(`UPDATE market.car_slot SET busy = tstzrange(lower(busy), GREATEST(LEAST(upper(busy), now() + make_interval(mins => $2::int)), lower(busy) + interval '1 minute')) WHERE booking_id = $1 AND state = 'confirmed'`, [b.booking_id, b.policy.prep_minutes]);
  const give = body.refund_unused === true && x.unused > 0; await c.query(`UPDATE market.booking_change SET status = 'withdrawn', decided_at = now() WHERE booking_id = $1 AND status = 'open'`, [b.booking_id]);
  await K().set(c, b, `status = 'completed', finished_at = $2, used_amount = $3, charge = charge - $4, closed_at = now()`, [x.at, cents(Math.max(Number(b.base_amount) - x.unused, 0)), give ? Math.min(x.unused, Number(b.charge)) : 0]); await K().say(c, b, 'car_back', actor, { units: x.cars.map((r) => r.plate).join(', '), amount: give ? x.unused : undefined });
  await K().notify(c, b, 'buyer', 'คืนรถแล้ว', `${b.booking_no}${give ? ` · คืนค่าเช่าของเวลาที่ไม่ได้ใช้ ${x.unused.toLocaleString('th-TH')} บาท` : ''}`); await K().feeSync(c, b);
  const sum = cents(ask.reduce((n, i) => n + i.amount, 0)); if (sum > 0 && x.held > 0) await K().openCase(c, b, 'seller', { amount: Math.min(sum, x.held), reason: `${ask.map((i) => i.label).join(' · ')}${sum > x.held ? ' (รวมเกินเงินประกัน ขอหักเท่าที่ถือไว้)' : ''}`.slice(0, 500), items: ask }, actor);
  return first;
}
/** ผู้เช่ายืนยันสภาพรถที่บันทึก หรือบอกจุดที่ไม่ตรง */
async function agree(c, b, body, actor) {
  const side = ['back', 'out'].includes(str(body.side)) ? str(body.side) : bad('side'); const note = text(body.note, 'note', 0, 500); const r = await c.query('UPDATE market.car_handover SET buyer_ok_at = now(), buyer_note = $3 WHERE booking_id = $1 AND side = $2 AND buyer_ok_at IS NULL', [b.booking_id, side, note]); if (!r.rowCount) fail(409, 'already_agreed');
  await K().set(c, b); await K().say(c, b, note ? 'state_differs' : 'state_ok', actor, { reason: note }); if (note) await K().notify(c, b, 'seller', 'ผู้เช่าบอกว่าสภาพรถไม่ตรงกับที่บันทึก', `${b.booking_no} — ${note}`);
}
/** ข้อมูลรถเช่าที่เพิ่มในมุมมองการจอง */
async function detail(c, b, side, files) {
  const h = (await c.query(`SELECT h.handover_id, h.car_id, h.side, h.odometer, h.fuel_level, h.note, h.driver, h.at, h.buyer_ok_at, h.buyer_note, c.plate FROM market.car_handover h JOIN market.car c USING (car_id) WHERE h.booking_id = $1 ORDER BY h.side DESC, c.plate`, [b.booking_id])).rows; const back = (await c.query('SELECT name, address, province_code, lat::float8 AS lat, lng::float8 AS lng FROM market.branch WHERE branch_id = $1', [b.return_branch_id])).rows[0]; const cars = await carsOf(c, b.booking_id); const t = (await c.query('SELECT body, seats, gear, fuel, photo_url FROM market.car_type WHERE car_type_id = $1', [b.car_type_id])).rows[0];
  const next = side === 'seller' && b.status === 'in_service' && cars.length ? (await c.query(`SELECT min(lower(s.busy)) AS at FROM market.car_slot s WHERE s.car_id = ANY($1::uuid[]) AND s.state IN ('held', 'confirmed') AND s.booking_id <> $2 AND lower(s.busy) > $3`, [cars.map((x) => x.car_id), b.booking_id, b.start_at])).rows[0].at : null;
  return { span: b.price.span, rounds: b.price.rounds, lines: b.price.lines, car: { ...t, body_th: BODY[t.body] }, cars: cars.map((x) => ({ car_id: x.car_id, plate: x.plate, color: x.color, status: side === 'buyer' ? undefined : x.status, odometer: side === 'buyer' ? undefined : x.odometer, fuel_level: side === 'buyer' ? undefined : x.fuel_level })), next_booking_at: next, overdue: b.status === 'in_service' && Date.now() > +new Date(b.end_at) + b.policy.grace_minutes * 6e4,
    return_place: b.return_branch_id === b.branch_id ? null : { ...back, province: TH_PROVINCE_NAME[back.province_code] }, handovers: h.map((x) => ({ ...x, files: files(x.handover_id) })), ask_ok: side === 'buyer' ? (h.find((x) => x.side === 'back' && !x.buyer_ok_at) ? 'back' : b.status === 'in_service' && h.some((x) => x.side === 'out' && !x.buyer_ok_at) ? 'out' : null) : null };
}
/** เลยเวลาคืน: แจ้งสองฝ่ายครั้งเดียว และบอกผู้ให้เช่าถ้ากระทบรอบถัดไป */
async function tellLate(c) {
  const rows = (await c.query(`UPDATE market.booking SET late_told_at = now() WHERE booking_id IN (SELECT booking_id FROM market.booking WHERE kind = 'rental' AND status = 'in_service' AND late_told_at IS NULL AND end_at + make_interval(mins => (policy->>'grace_minutes')::int) < now() ORDER BY end_at LIMIT 50 FOR UPDATE SKIP LOCKED) RETURNING *`)).rows;
  for (const b of rows) { const hit = (await c.query(`SELECT k.booking_no FROM market.car_slot s JOIN market.car_slot n ON n.car_id = s.car_id AND n.booking_id <> s.booking_id AND n.state IN ('held', 'confirmed') AND lower(n.busy) >= s.ends_at JOIN market.booking k ON k.booking_id = n.booking_id WHERE s.booking_id = $1 AND s.state = 'confirmed' ORDER BY lower(n.busy) LIMIT 1`, [b.booking_id])).rows[0]; await K().notify(c, b, 'buyer', 'เลยเวลาคืนรถแล้ว', `${b.booking_no} — ติดต่อผู้ให้เช่า หรือขอต่อเวลาในหน้าการจอง`); await K().notify(c, b, 'seller', 'รถยังไม่คืนตามกำหนด', `${b.booking_no} ${b.unit_names.join(', ')}${hit ? ` — กระทบการจองถัดไป ${hit.booking_no} เปลี่ยนคันให้ลูกค้ารายนั้นได้` : ''}`); } // eslint-disable-line no-await-in-loop, no-restricted-syntax
  return rows.length;
}
module.exports = { BODY, WHY_SQL, FROM, OPEN, TCOLS, rent, price, search, offer, quote, row, openPlace, take, firm, release, plan, apply, swapCar, begin, settlePlan, finish, agree, detail, tellLate, carsOf, lockType, dayOf, bkk, readTime, addDays };
