/**
 * แกนการจองกลาง ช่วง 8–9 (grant_market_stay_mk8.sql · grant_market_rental_mk9.sql) — ใช้ร่วมกันทั้งผู้จอง ผู้ให้บริการ และทีมงาน
 *   ส่วนที่ต่างกันตามชนิดอยู่ที่ lib/stay.js (ห้องรายคืน) และ lib/rental.js (รถรายคัน) เรียกผ่าน X(b)
 *   create()   ใบเสนอราคา → การจอง กันครบทุกคืนพร้อมกันหรือไม่กันเลย เรียกซ้ำได้ผลเดิม · จ่ายก่อน = held จนผู้ให้บริการยืนยันว่าได้รับเงิน
 *   approve() → begin() เช็กอิน → finish() เช็กเอาต์ · cancel() / noShow() ใช้เงื่อนไขที่บันทึกตอนจอง · expireDue() คืนสิทธิ์เมื่อหมดเวลา
 *   plan() / ask() / answer()  เปลี่ยนวัน: ผู้จองเปลี่ยนเองได้ขณะยังยกเลิกได้เงินคืนเต็ม นอกนั้นต้องให้ผู้ให้บริการตกลง · ผู้ให้บริการเสนอห้องหรือวันแทนได้แต่ราคาไม่เพิ่ม
 *   pay() / decide()  บันทึกเงินที่โอนตรงระหว่างกัน ผู้รับเป็นผู้ยืนยัน · เงินที่แจ้งหลังหมดสิทธิ์ไม่ทำให้การจองกลับมา ต้องคืนผู้จอง
 *   openCase() / answerCase() / judge()  หักเงินประกันหรือขอเงินคืน: ผู้เสนออนุมัติเองไม่ได้ ตกลงกันไม่ได้ส่งให้ทีมงาน
 * สามเรื่องแยกกัน: สถานะการจอง (booking.status) · การชำระ (booking_pay) · เงินประกัน (deposit / deposit_kept) — ยอดคำนวณที่ v_booking_money
 * b = แถว market.booking ที่ล็อกแล้ว · side = 'buyer' | 'seller' | 'team' · ลำดับการล็อก: การจอง → ประเภทห้อง → ห้องรายคืน
 */
const M = require('./marketCore');
const S = require('./marketSale');
const Y = require('./stay');
const C = require('./rental');
const PP = require('./promptpay');
const WN = require('./workNotify');
const { txn } = require('./logisticsCommon');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, num, text, isUuid } = M; const { cents, today, addDays } = Y;
const X = (b) => (b.kind === 'rental' ? C : Y); const rental = (b) => b.kind === 'rental';
const baht = (n) => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const thDay = (d) => new Date(`${d}T12:00:00+07:00`).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'Asia/Bangkok' });
const say = (c, b, action, actor, detail = {}) => M.log(c, { org: b.org_id, branch: b.branch_id, subject: 'booking', id: b.booking_id, action, detail: { name: b.booking_no, ...detail }, actor });
const notify = (c, b, to, title, body) => WN.add(c, to === 'seller' ? { org: b.org_id } : { [b.buyer_type === 'farmer' ? 'farmer' : 'org']: b.buyer_id }, { kind: 'market_booking', id: b.booking_id }, title, body, to === 'seller' ? `/${rental(b) ? 'rental' : 'booking'}/dashboard.html#booking=${b.booking_id}` : `/${rental(b) ? 'rent' : 'stay'}.html#booking=${b.booking_id}`);
const thTime = (t) => new Date(t).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });
/** ช่วงเวลาสั้น ๆ ในข้อความแจ้ง · x = การจองหรือข้อเสนอเปลี่ยน */
const span = (x) => (x.start_at ? `${thTime(x.start_at)}–${thTime(x.end_at)}` : `${thDay(x.from)}–${thDay(x.to)}`);
const host = (b) => (rental(b) ? 'ผู้ให้เช่า' : 'ที่พัก'); const guest = (b) => (rental(b) ? 'ผู้เช่า' : 'ผู้จอง');
const other = (side) => (side === 'buyer' ? 'seller' : 'buyer');
const set = async (c, b, sql = '', args = []) => { const r = (await c.query(`UPDATE market.booking SET version = version + 1, updated_at = now()${sql ? `, ${sql}` : ''} WHERE booking_id = $1 RETURNING *`, [b.booking_id, ...args])).rows[0]; Object.assign(b, r); };
const COLS = `*, to_char(start_on, 'YYYY-MM-DD') AS from_date, to_char(end_on, 'YYYY-MM-DD') AS to_date`;
const dates = async (c, b) => (await c.query(`SELECT to_char(start_on, 'YYYY-MM-DD') AS f, to_char(end_on, 'YYYY-MM-DD') AS t FROM market.booking WHERE booking_id = $1`, [b.booking_id])).rows[0];
const money = async (c, b) => (await c.query('SELECT due::float8 AS due, hold::float8 AS hold, total::float8 AS total, paid::float8 AS paid, pending::float8 AS pending, pending_refund::float8 AS pending_refund, balance::float8 AS balance FROM market.v_booking_money WHERE booking_id = $1', [b.booking_id])).rows[0];
const need = (b, ...st) => { if (!st.includes(b.status)) fail(409, 'wrong_status', { status: b.status }); };
const at = (date, hhmm) => `${date}T${hhmm}:00+07:00`;
const MAX_OPEN = 10;

// ------------------------------------------------------------------ จอง
async function create(c, me, body) {
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('market_booking:' || $1::text))`, [me.id]);
  const q = isUuid(body.quote_id) ? (await c.query('SELECT * FROM market.booking_quote WHERE quote_id = $1 AND buyer_type = $2 AND buyer_id = $3 FOR UPDATE', [body.quote_id, me.type, me.id])).rows[0] : null; if (!q) fail(404, 'quote_not_found');
  if (q.used_at) return (await c.query(`SELECT ${COLS} FROM market.booking WHERE quote_id = $1`, [q.quote_id])).rows[0]; if (q.expires_at < new Date()) fail(409, 'quote_expired');
  const d = q.data; const A = X(d); const r = await A.row(c, d); const p = r.place;
  const name = text(body.guest_name, 'guest_name', 2, 120); const phone = str(body.guest_phone).replace(/[\s-]/g, ''); if (!/^\+?[0-9]{9,12}$/.test(phone)) bad('guest_phone'); const note = text(body.note, 'note', 0, 500);
  if ((await c.query(`SELECT count(*)::int AS n FROM market.booking b JOIN market.v_booking_money m USING (booking_id) WHERE b.buyer_type = $1 AND b.buyer_id = $2 AND (b.status = 'held' OR (b.status = 'confirmed' AND m.paid <= 0 AND b.deposit + b.charge > 0))`, [me.type, me.id])).rows[0].n >= MAX_OPEN) fail(409, 'too_many_waiting', { max: MAX_OPEN });
  const now = d.pay_when === 'arrival'; const state = now ? 'confirmed' : 'held';
  const b = (await c.query(`INSERT INTO market.booking (quote_id, kind, buyer_type, buyer_id, buyer_name, org_id, branch_id, region_code, category_code, room_type_id, item_name, start_at, end_at, start_on, end_on, qty, guests, guest_name, guest_phone, note, status, hold_until, pay_when, price, policy, base_amount, extra_amount, charge, deposit, fee_percent, car_type_id, return_branch_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, CASE WHEN $21 = 'held' THEN now() + make_interval(hours => $22::int) END, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32) RETURNING ${COLS}`,
  [q.quote_id, d.kind, me.type, me.id, me.name, p.org_id, p.branch_id, p.province_code, r.category, r.room, r.name, r.start, r.end, d.from, d.to, r.qty, r.guests, name, phone, note, state, d.hold_hours, d.pay_when,
    r.price, d.policy, r.base, r.extra, d.total, d.deposit, d.fee_percent, r.car, r.back])).rows[0];
  await A.take(c, b, d, state); await c.query('UPDATE market.booking_quote SET used_at = now() WHERE quote_id = $1', [q.quote_id]);
  await say(c, b, now ? 'booked' : 'held', `buyer:${me.type}:${me.id}`, { amount: d.total }); await notify(c, b, 'seller', rental(b) ? (now ? 'มีการจองรถใหม่ จ่ายวันรับรถ' : 'มีการจองรถใหม่ รอผู้เช่าโอนเงิน') : now ? 'มีการจองห้องใหม่ จ่ายวันเข้าพัก' : 'มีการจองห้องใหม่ รอผู้จองโอนเงิน', `${b.booking_no} ${r.name} ${r.qty} ${rental(b) ? 'คัน' : 'ห้อง'} ${span(d)}`);
  return b;
}
async function confirmNow(c, b, actor, action) {
  await X(b).firm(c, b); await set(c, b, `status = 'confirmed', hold_until = NULL`); await say(c, b, action, actor); await notify(c, b, 'buyer', 'ยืนยันการจองแล้ว', `${b.booking_no} ${b.item_name}`);
}
/** ผู้ให้บริการยอมให้จ่ายวันเข้าพัก */
async function approve(c, b, actor) { need(b, 'held'); await c.query(`UPDATE market.booking SET pay_when = 'arrival' WHERE booking_id = $1`, [b.booking_id]); await confirmNow(c, b, actor, 'approved'); }

// ------------------------------------------------------------------ ยกเลิก ไม่มา หมดเวลา
/** % ที่ได้คืนถ้ายกเลิกวันนี้ ตามเงื่อนไขที่บันทึกตอนจอง */
function backPct(b, from, day = today()) {
  if (b.status === 'held') return 100; const left = Y.nightsOf(day, from); const r = [...(b.policy.cancel || [])].sort((x, y) => y.days - x.days).find((x) => left >= x.days); return left < 0 || !r ? 0 : r.pct;
}
async function preview(c, b, side = 'buyer') {
  const { f } = await dates(c, b); const pct = side === 'seller' ? 100 : backPct(b, f); const m = await money(c, b); const charge = cents(Number(b.charge) * (1 - pct / 100)); const got = m.paid + m.pending;
  return { pct, keep: Math.min(charge, got), refund: cents(got - Math.min(charge, got)), pending: m.pending };
}
async function cancel(c, b, side, body, actor) {
  need(b, 'held', 'confirmed'); const p = await preview(c, b, side); if (side === 'buyer' && b.status === 'confirmed' && (body.expected_refund === undefined || Math.abs(Number(body.expected_refund) - p.refund) > 0.004)) fail(409, 'refund_changed', { preview: p });
  const reason = text(body.reason, 'reason', side === 'seller' ? 5 : 0, 500); await X(b).release(c, b); await c.query(`UPDATE market.booking_change SET status = 'withdrawn', decided_at = now() WHERE booking_id = $1 AND status = 'open'`, [b.booking_id]);
  await set(c, b, `status = 'cancelled', hold_until = NULL, charge = $2, closed_reason = $3, closed_by = $4, closed_at = now()`, [b.status === 'held' ? 0 : cents(Number(b.charge) * (1 - p.pct / 100)), reason, side]);
  await say(c, b, side === 'seller' ? 'cancelled_by_seller' : 'cancelled', actor, { reason, amount: p.refund }); await notify(c, b, other(side), side === 'seller' ? `${host(b)}ยกเลิกการจอง` : `${guest(b)}ยกเลิก`, `${b.booking_no}${reason ? ` — ${reason}` : ''}${p.refund > 0 ? ` · ${host(b)}ต้องคืน ${baht(p.refund)} บาท` : ''}`);
}
const noShowFrom = (b) => new Date(+new Date(b.start_at) + b.policy.noshow_hours * 3600e3);
async function noShow(c, b, body, actor) {
  need(b, 'confirmed'); if (Date.now() < noShowFrom(b)) fail(409, 'too_early', { from: noShowFrom(b) }); const reason = text(body.reason, 'reason', 5, 500);
  await X(b).release(c, b, today()); await c.query(`UPDATE market.booking_change SET status = 'withdrawn', decided_at = now() WHERE booking_id = $1 AND status = 'open'`, [b.booking_id]);
  await set(c, b, `status = 'no_show', charge = $2, closed_reason = $3, closed_by = 'seller', closed_at = now()`, [cents(Number(b.charge) * (1 - b.policy.noshow_pct / 100)), reason]); await say(c, b, 'no_show', actor, { reason }); await notify(c, b, 'buyer', rental(b) ? 'ผู้ให้เช่าบันทึกว่าไม่ได้มารับรถ' : 'ที่พักบันทึกว่าไม่ได้มาเข้าพัก', `${b.booking_no} — ถ้าไม่ถูกต้องเปิดการจองแล้วขอเงินคืนได้`);
}
async function expireOne(c) {
  const b = (await c.query(`SELECT * FROM market.booking b WHERE b.status = 'held' AND ((b.hold_until < now() AND NOT EXISTS (SELECT 1 FROM market.booking_pay y WHERE y.booking_id = b.booking_id AND y.status = 'reported')) OR CASE WHEN b.kind = 'rental' THEN (CASE WHEN EXISTS (SELECT 1 FROM market.booking_pay y WHERE y.booking_id = b.booking_id AND y.status = 'reported') THEN b.end_at ELSE b.start_at END) < now() ELSE b.start_on < $1 END) ORDER BY b.hold_until LIMIT 1 FOR UPDATE SKIP LOCKED`, [today()])).rows[0]; if (!b) return false;
  await X(b).release(c, b); await set(c, b, `status = 'expired', hold_until = NULL, charge = 0, closed_reason = 'ไม่ได้ชำระภายในเวลา', closed_by = 'system', closed_at = now()`); await say(c, b, 'expired', 'system'); await notify(c, b, 'buyer', 'การจองหมดเวลาแล้ว', `${b.booking_no} — ถ้าโอนเงินไปแล้ว เปิดการจองแล้วแจ้งการโอนเพื่อขอเงินคืน`); return true;
}
async function expireDue(c) { let n = 0; while (n < 200 && await txn(c, () => expireOne(c))) n += 1; return n; } // eslint-disable-line no-await-in-loop

// ------------------------------------------------------------------ เช็กอินและเช็กเอาต์
async function begin(c, b, body, actor) {
  need(b, 'confirmed'); if (rental(b)) { if ((await c.query(`SELECT 1 FROM market.booking_change WHERE booking_id = $1 AND status = 'open'`, [b.booking_id])).rowCount) fail(409, 'change_open'); return C.begin(c, b, body, actor); } const { f } = await dates(c, b); if (today() < f) fail(409, 'too_early', { from: b.start_at }); if ((await c.query(`SELECT 1 FROM market.booking_change WHERE booking_id = $1 AND status = 'open'`, [b.booking_id])).rowCount) fail(409, 'change_open');
  const units = (Array.isArray(body.units) ? body.units : []).map((u) => str(u).toUpperCase()).filter(Boolean); if (units.length !== b.qty || new Set(units).size !== units.length || units.some((u) => u.length > 20)) bad('units', { need: b.qty });
  const busy = (await c.query(`SELECT DISTINCT u FROM market.booking x, unnest(x.unit_names) u WHERE x.branch_id = $1 AND x.status = 'in_service' AND u = ANY($2::text[])`, [b.branch_id, units])).rows.map((r) => r.u); if (busy.length) fail(409, 'unit_busy', { units: busy });
  await set(c, b, `status = 'in_service', unit_names = $2, started_at = now()`, [units]); await say(c, b, 'started', actor, { units: units.join(', ') }); return b.booking_id;
}
async function finish(c, b, body, actor) {
  need(b, 'in_service'); if (rental(b)) return C.finish(c, b, body, actor); const { f, t } = await dates(c, b); const day = today() < f ? f : today(); const all = Y.nightsOf(f, t); const cut = day <= f ? addDays(f, 1) : day > t ? t : day; const used = Y.nightsOf(f, cut); // ออกวันเดียวกับที่เข้า = ใช้หนึ่งคืน
  const left = used < all ? await Y.release(c, b, cut) : []; const unused = cents(left.reduce((n, x) => n + x.price * x.qty, 0)); const give = body.refund_unused === true && unused > 0; await c.query(`UPDATE market.booking_change SET status = 'withdrawn', decided_at = now() WHERE booking_id = $1 AND status = 'open'`, [b.booking_id]);
  await set(c, b, `status = 'completed', finished_at = now(), used_nights = $2, charge = charge - $3, closed_at = now()`, [used, give ? unused : 0]); await say(c, b, 'finished', actor, { nights: used, amount: give ? unused : undefined });
  await notify(c, b, 'buyer', 'เช็กเอาต์แล้ว', `${b.booking_no}${give ? ` · ที่พักคืนค่าห้องของคืนที่ไม่ได้พัก ${baht(unused)} บาท` : ''}`); await feeSync(c, b); return b.booking_id;
}

// ------------------------------------------------------------------ เปลี่ยนวันหรือห้อง
/** คิดราคาและห้องว่างของวันใหม่ — คืนเดิมใช้ราคาเดิม · nights ที่ใช้ไปแล้วเปลี่ยนไม่ได้ */
async function plan(c, b, side, body) {
  need(b, 'confirmed', 'in_service'); if (rental(b)) return C.plan(c, b, side, body); const { f, t } = await dates(c, b); const inn = b.status === 'in_service'; const d = Y.readDates(body, { past: inn || str(body.from) === f }); if (inn && (d.from !== f || d.to <= today())) bad('to');
  const room = side === 'seller' && str(body.room_type_id) ? str(body.room_type_id) : b.room_type_id; if (inn && room !== b.room_type_id) bad('room_type_id'); const r = isUuid(room) ? (await c.query(`SELECT ${Y.ROOM} FROM market.room_type r WHERE r.room_type_id = $1 AND r.branch_id = $2 AND r.status <> 'archived'`, [room, b.branch_id])).rows[0] : null; if (!r) fail(404, 'room_not_found');
  if (d.from === f && d.to === t && room === b.room_type_id) fail(409, 'nothing_changed'); const old = (await Y.rowsOf(c, b.booking_id)).filter((n) => n.state !== 'released'); const same = room === b.room_type_id; const mine = new Set(same ? old.map((n) => n.date) : []);
  const x = await Y.price(c, room, d, b.qty, b.price.extras.map(({ amount: _a, ...e }) => e), same ? Object.fromEntries(old.map((n) => [n.date, n.price])) : {});
  const full = x.full_on.filter((z) => !mine.has(z)); let total = cents(x.base + x.extra); let base = x.base; let nights = x.nights; const now = cents(Number(b.base_amount) + Number(b.extra_amount));
  // ผู้ให้บริการเป็นฝ่ายขอเปลี่ยน: ราคารวมต้องไม่เกินเดิม ส่วนที่เกินลดออกจากค่าห้องตามสัดส่วน
  if (side === 'seller' && total > now) { base = Math.max(cents(now - x.extra), 0); const rate = base / x.base; nights = nights.map((n) => ({ ...n, price: Math.floor(n.price * rate * 100) / 100 })); total = cents(base + x.extra); }
  return { room_type_id: room, room_name: r.name, from: d.from, to: d.to, nights, extras: x.extras, base, extra: x.extra, total, before: now, diff: cents(total - now), full_on: full, free: !full.length, instant: side === 'buyer' && b.status === 'confirmed' && backPct(b, f) === 100, before_room: b.item_name, before_from: f, before_to: t };
}
async function apply(c, b, x, actor) {
  if (rental(b)) { await C.apply(c, b, x, actor); return; }
  await Y.swap(c, b, x.room_type_id, x.nights); const gap = cents(Number(b.base_amount) + Number(b.extra_amount) - Number(b.charge)); // ส่วนที่เคยตกลงคืนไว้ยังนับต่อ
  await set(c, b, `room_type_id = $2, item_name = $3, start_on = $4, end_on = $5, start_at = $6, end_at = $7, price = $8, base_amount = $9, extra_amount = $10, charge = $11`, [x.room_type_id, x.room_name, x.from, x.to, at(x.from, b.policy.checkin_from), at(x.to, b.policy.checkout_by), { nights: x.nights, extras: x.extras }, x.base, x.extra, Math.max(cents(x.total - gap), 0)]);
  await say(c, b, 'moved', actor, { from: x.from, to: x.to, room: x.room_name, amount: x.diff });
}
async function ask(c, b, side, body, actor) {
  if ((await c.query(`SELECT 1 FROM market.booking_change WHERE booking_id = $1 AND status = 'open'`, [b.booking_id])).rowCount) fail(409, 'change_open'); const x = await plan(c, b, side, body); if (!x.free) fail(409, rental(b) ? 'cars_full' : 'rooms_full', { dates: x.full_on, free: x.free_cars, latest: x.latest });
  if (body.expected_total === undefined || Math.abs(Number(body.expected_total) - x.total) > 0.004) fail(409, 'price_changed', { plan: x }); const reason = text(body.reason, 'reason', side === 'seller' ? 5 : 0, 500);
  const id = (await c.query(`INSERT INTO market.booking_change (booking_id, side, data, reason, status, created_by, decided_at) VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $5 = 'accepted' THEN now() END) RETURNING change_id`, [b.booking_id, side, x, reason, x.instant ? 'accepted' : 'open', actor])).rows[0].change_id;
  const label = `${b.booking_no} ${x.room_name} ${span(x)}`; if (x.instant) { await apply(c, b, x, actor); await notify(c, b, 'seller', rental(b) ? 'ผู้เช่าเปลี่ยนเวลาเช่า' : 'ผู้จองเปลี่ยนวันเข้าพัก', label); } else { await set(c, b); await say(c, b, 'change_asked', actor, { ...(x.start_at ? { start: x.start_at, end: x.end_at } : { from: x.from, to: x.to }), room: x.room_name, reason }); await notify(c, b, other(side), rental(b) ? (side === 'buyer' ? 'ผู้เช่าขอเปลี่ยนเวลาเช่า รอคุณตอบ' : 'ผู้ให้เช่าเสนอเปลี่ยนรถหรือเวลา รอคุณตอบ') : side === 'buyer' ? 'ผู้จองขอเปลี่ยนวัน รอคุณตอบ' : 'ที่พักเสนอเปลี่ยนห้องหรือวัน รอคุณตอบ', `${label}${reason ? ` — ${reason}` : ''}`); }
  return id;
}
async function answer(c, b, side, id, act, body, actor) {
  const h = isUuid(id) ? (await c.query('SELECT * FROM market.booking_change WHERE change_id = $1 AND booking_id = $2 FOR UPDATE', [id, b.booking_id])).rows[0] : null; if (!h) fail(404, 'change_not_found'); if (h.status !== 'open') fail(409, 'change_closed', { status: h.status }); if ((act === 'withdraw') !== (h.side === side)) fail(403, 'not_your_request');
  const note = text(body.answer, 'answer', act === 'decline' ? 3 : 0, 500);
  if (act === 'accept') { need(b, 'confirmed', 'in_service'); if (rental(b) ? new Date(b.status === 'in_service' ? h.data.end_at : h.data.start_at) < new Date() : b.status === 'in_service' ? h.data.to <= today() : h.data.from < today()) fail(409, 'change_too_late'); await apply(c, b, h.data, actor); }
  await c.query('UPDATE market.booking_change SET status = $2, answer = $3, decided_at = now() WHERE change_id = $1', [id, { accept: 'accepted', decline: 'declined', withdraw: 'withdrawn' }[act], note]);
  if (act !== 'accept') { await set(c, b); await say(c, b, `change_${act}`, actor, { reason: note }); } if (act !== 'withdraw') await notify(c, b, h.side, act === 'accept' ? 'อีกฝ่ายตกลงเปลี่ยนแล้ว' : 'อีกฝ่ายไม่ตกลง การจองเดิมยังอยู่', `${b.booking_no}${note ? ` — ${note}` : ''}`);
}

// ------------------------------------------------------------------ เงิน
/** ยอดที่บันทึกได้ตอนนี้ · การจองที่หมดสิทธิ์แล้วรับแจ้งได้เฉพาะเงินที่โอนไปก่อน เพื่อให้ได้คืน */
const dead = (b) => ['expired', 'cancelled'].includes(b.status);
const canPay = (b, m) => cents(Math.max(dead(b) ? Number(b.base_amount) + Number(b.extra_amount) + Number(b.deposit) - m.paid - m.pending : m.balance - m.pending, 0));
const canRefund = (m) => cents(Math.max(-m.balance - m.pending_refund, 0));
async function pay(c, b, side, body, actor) {
  const kind = str(body.kind) || 'pay'; if (!['pay', 'refund'].includes(kind)) bad('kind'); const m = await money(c, b); const max = kind === 'pay' ? canPay(b, m) : canRefund(m); const method = str(body.method) || 'transfer'; if (!['transfer', 'cash'].includes(method)) bad('method');
  const ref = text(body.bank_ref, 'bank_ref', method === 'cash' ? 0 : 3, 80); const amount = num(body.amount, 'amount', { dp: 2, above: true }); const on = str(body.paid_on) || today(); if (!M.isDate(on) || on > today()) bad('paid_on');
  if (ref && (await c.query(`SELECT 1 FROM market.booking_pay WHERE booking_id = $1 AND kind = $2 AND bank_ref = $3 AND status <> 'rejected'`, [b.booking_id, kind, ref])).rowCount) fail(409, 'payment_repeated'); if (b.status === 'held' && kind === 'pay' && m.pending > 0) fail(409, 'payment_waiting');
  if (amount > max) fail(409, 'more_than_due', { due: max }); if (b.status === 'held' && amount !== max) fail(409, 'pay_in_full', { due: max });
  const got = (kind === 'pay') === (side === 'seller');
  const id = (await c.query(`INSERT INTO market.booking_pay (booking_id, kind, amount, method, paid_on, bank_ref, late, status, created_by, decided_by, decided_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $8 = 'confirmed' THEN now() END) RETURNING pay_id`, [b.booking_id, kind, amount, method, on, ref, kind === 'pay' && dead(b), got ? 'confirmed' : 'reported', actor, got ? actor : null])).rows[0].pay_id;
  await set(c, b); await say(c, b, got ? (kind === 'pay' ? 'money_in' : 'refund_got') : kind === 'pay' ? 'pay_reported' : 'refund_reported', actor, { amount });
  if (got) await after(c, b, actor); else await notify(c, b, other(side), kind === 'pay' ? (dead(b) ? `${guest(b)}แจ้งว่าโอนเงินหลังหมดสิทธิ์ ตรวจแล้วคืนเงิน` : `${guest(b)}แจ้งโอนเงิน`) : `${host(b)}แจ้งคืนเงิน`, `${b.booking_no} ${baht(amount)} บาท — ตรวจบัญชีแล้วยืนยัน`); return id;
}
async function decide(c, b, side, id, ok, body, actor) {
  const p = isUuid(id) ? (await c.query('SELECT * FROM market.booking_pay WHERE pay_id = $1 AND booking_id = $2 FOR UPDATE', [id, b.booking_id])).rows[0] : null; if (!p) fail(404, 'payment_not_found'); if ((p.kind === 'pay') !== (side === 'seller')) fail(403, 'receiver_only');
  if (p.status !== 'reported') { if (ok && p.status === 'confirmed') return; fail(409, 'payment_decided', { status: p.status }); }
  const reason = ok ? null : text(body.reason, 'reason', 3, 300); await c.query('UPDATE market.booking_pay SET status = $2, reason = $3, decided_by = $4, decided_at = now() WHERE pay_id = $1', [id, ok ? 'confirmed' : 'rejected', reason, actor]);
  // ไม่พบยอด: ให้เวลาผู้จองแจ้งใหม่อีกอย่างน้อย 1 ชั่วโมง
  await set(c, b, !ok && b.status === 'held' ? `hold_until = GREATEST(hold_until, now() + interval '1 hour')` : ''); await say(c, b, ok ? (p.kind === 'pay' ? 'money_in' : 'refund_got') : 'money_not_found', actor, { amount: Number(p.amount), reason }); await notify(c, b, other(side), ok ? 'ผู้รับยืนยันว่าได้รับเงินแล้ว' : 'ผู้รับไม่พบยอดโอน', `${b.booking_no} ${baht(p.amount)} บาท${reason ? ` — ${reason}` : ''}`); if (ok) await after(c, b, actor);
}
/** หลังเงินเปลี่ยน: จ่ายครบขณะยังกันห้องอยู่ = ยืนยันการจอง */
async function after(c, b, actor) { if (b.status === 'held') { const m = await money(c, b); if (m.balance < 0.005) await confirmNow(c, b, actor, 'confirmed'); } await feeSync(c, b); }

// ------------------------------------------------------------------ หักเงินประกันและขอเงินคืน
const inTime = (b, days) => !b.closed_at || Date.now() - new Date(b.closed_at) < days * 864e5;
/** ยอดสูงสุดที่ขอได้: เงินประกันที่รับไว้จริง / ค่าบริการที่จ่ายแล้ว */
async function room(c, b, kind) { const m = await money(c, b); if (kind === 'refund') return cents(Math.max(Math.min(m.due, m.paid), 0)); return b.status === 'completed' ? cents(Math.max(Math.min(Number(b.deposit), m.paid - m.due), 0)) : 0; }
async function openCase(c, b, side, body, actor) {
  const kind = side === 'seller' ? 'deduct' : 'refund'; if (kind === 'deduct') need(b, 'completed'); else need(b, 'completed', 'no_show', 'cancelled'); const st = await S.setting(c); if (!inTime(b, st.dispute_days)) fail(409, 'too_late', { days: st.dispute_days });
  const old = (await c.query(`SELECT status FROM market.booking_case WHERE booking_id = $1 AND kind = $2 AND status <> 'withdrawn'`, [b.booking_id, kind])).rows; if (old.length) fail(409, 'case_exists'); const max = await room(c, b, kind); const amount = num(body.amount, 'amount', { dp: 2, above: true }); if (amount > max) fail(409, 'more_than_held', { max });
  const id = (await c.query('INSERT INTO market.booking_case (booking_id, kind, amount, reason, created_by, items) VALUES ($1, $2, $3, $4, $5, $6) RETURNING case_id', [b.booking_id, kind, amount, text(body.reason, 'reason', 5, 500), actor, side === 'seller' && body.items ? JSON.stringify(body.items) : null])).rows[0].case_id;
  await set(c, b); await say(c, b, `${kind}_asked`, actor, { amount, reason: str(body.reason) }); await notify(c, b, other(side), kind === 'deduct' ? `${host(b)}ขอหักเงินประกัน รอคุณตอบ` : `${guest(b)}ขอเงินคืน รอคุณตอบ`, `${b.booking_no} ${baht(amount)} บาท — ${str(body.reason)}`); return id;
}
/** ยอดของรายการที่ผู้เช่ายอมรับแล้ว (หักได้แน่นอน ส่วนที่เหลือยังโต้แย้ง) */
const okSum = (k) => cents(Math.min((k.items || []).filter((i) => i.ok).reduce((n, i) => n + i.amount, 0), Number(k.amount)));
const caseOf = async (c, b, id) => (isUuid(id) ? (await c.query('SELECT * FROM market.booking_case WHERE case_id = $1 AND booking_id = $2 FOR UPDATE', [id, b.booking_id])).rows[0] : null) || fail(404, 'case_not_found');
async function close(c, b, k, agreed, status, by, note, actor) {
  await c.query('UPDATE market.booking_case SET status = $2, agreed = $3, decided_by = $4, answer = $5, decided_at = now() WHERE case_id = $1', [k.case_id, status, agreed, by, note]);
  if (k.kind === 'deduct') await set(c, b, 'deposit_kept = $2', [agreed]); else { const m = await money(c, b); await set(c, b, 'charge = $2, returned = returned + $3', [cents(Math.max(m.due - agreed, 0)), agreed]); }
  await say(c, b, `${k.kind}_closed`, actor, { amount: agreed, reason: note }); await feeSync(c, b);
}
async function answerCase(c, b, side, id, act, body, actor) {
  const k = await caseOf(c, b, id); const asker = k.kind === 'deduct' ? 'seller' : 'buyer'; const note = text(body.answer, 'answer', act === 'decline' ? 3 : 0, 500);
  if (act === 'escalate') { const st = await S.setting(c); if (!(k.status === 'declined' || (k.status === 'open' && side === asker && Date.now() - k.created_at >= st.answer_days * 864e5))) fail(409, 'case_closed', { status: k.status }); await c.query(`UPDATE market.booking_case SET status = 'escalated', escalated_at = now() WHERE case_id = $1`, [id]); await set(c, b); await say(c, b, 'escalated', actor); await notify(c, b, other(side), 'ส่งเรื่องให้ทีมงาน AgroLink พิจารณา', b.booking_no); return; }
  if (act === 'withdraw') { if (side !== asker) fail(403, 'not_your_request'); if (!['open', 'declined'].includes(k.status)) fail(409, 'case_closed', { status: k.status }); if (okSum(k) > 0) { await close(c, b, k, okSum(k), 'accepted', side, 'หักเฉพาะรายการที่ตกลงกันแล้ว', actor); await notify(c, b, other(side), 'หักเฉพาะรายการที่คุณตกลง', `${b.booking_no} ${baht(okSum(k))} บาท`); return; } await c.query(`UPDATE market.booking_case SET status = 'withdrawn', decided_by = $2, decided_at = now() WHERE case_id = $1`, [id, side]); await set(c, b); await say(c, b, `${k.kind}_withdrawn`, actor); await notify(c, b, other(side), 'อีกฝ่ายถอนเรื่องแล้ว', b.booking_no); return; }
  if (side === asker) fail(403, 'not_your_request'); if (!['open', 'declined'].includes(k.status) || (act === 'decline' && k.status !== 'open')) fail(409, 'case_closed', { status: k.status });
  if (act === 'accept') { await close(c, b, k, Number(k.amount), 'accepted', side, note, actor); await notify(c, b, asker, 'อีกฝ่ายตกลงแล้ว', `${b.booking_no} ${baht(k.amount)} บาท`); return; }
  const yes = Array.isArray(body.ok_items) ? body.ok_items.map(Number) : []; const items = k.items && k.items.map((i, n) => ({ ...i, ok: yes.includes(n) })); if (items && items.every((i) => i.ok)) bad('ok_items');
  await c.query(`UPDATE market.booking_case SET status = 'declined', answer = $2, decided_by = $3, items = $4, decided_at = now() WHERE case_id = $1`, [id, note, side, items ? JSON.stringify(items) : null]); await set(c, b); await say(c, b, `${k.kind}_declined`, actor, { reason: note }); await notify(c, b, asker, 'อีกฝ่ายไม่ตกลง ส่งให้ทีมงานตัดสินได้', `${b.booking_no} — ${note}`);
}
/** ทีมงานตัดสินยอดที่ให้ 0 ถึงที่ขอ */
async function judge(c, b, id, body, actor) {
  const k = await caseOf(c, b, id); if (k.status !== 'escalated') fail(409, 'case_closed', { status: k.status }); const agreed = num(body.amount, 'amount', { dp: 2, min: okSum(k), max: Number(k.amount) }); const note = text(body.answer, 'answer', 5, 500);
  await close(c, b, k, agreed, 'decided', actor, note, actor); for (const side of ['buyer', 'seller']) await notify(c, b, side, 'ทีมงาน AgroLink ตัดสินแล้ว', `${b.booking_no} ให้ ${baht(agreed)} บาท — ${note}`); // eslint-disable-line no-await-in-loop
}

// ------------------------------------------------------------------ ค่าธรรมเนียม
/** คิดจากค่าห้องของคืนที่พักจริงหลังหักส่วนที่คืน เมื่อเช็กเอาต์และรับค่าห้องครบแล้ว · ไม่รวมค่าเสริม เงินประกัน ค่าปรับ และค่าเสียหาย · เรียกกี่ครั้งก็ได้ผลเดิม */
async function feeSync(c, b) {
  if (b.status !== 'completed') return; const m = await money(c, b); const x = (await c.query(`SELECT *, fee_amount::float8 AS fee, base_amount::float8 AS base FROM market.fee_charge WHERE booking_id = $1 AND status <> 'reversed' FOR UPDATE`, [b.booking_id])).rows[0]; if (!x && m.paid + 0.004 < m.due) return;
  const used = rental(b) ? Number(b.used_amount) : Number((await c.query(`SELECT COALESCE(sum(price * qty), 0) AS n FROM market.booking_night WHERE booking_id = $1 AND state = 'confirmed'`, [b.booking_id])).rows[0].n); const base = cents(Math.max(Math.min(used, Number(b.base_amount)) - Number(b.returned), 0)); const fee = cents((base * Number(b.fee_percent)) / 100); if (x ? x.fee === fee : fee <= 0) return;
  const add = (status) => c.query(`INSERT INTO market.fee_charge (booking_id, seller_org_id, base_amount, fee_amount, status, due_date, decided_at, decided_by, decision_note) SELECT $1, $2, $3, $4, $5, (now() AT TIME ZONE 'Asia/Bangkok')::date + fee_due_days, CASE WHEN $5 = 'paid' THEN now() END, CASE WHEN $5 = 'paid' THEN 'system' END, CASE WHEN $5 = 'paid' THEN 'แทนใบเดิมหลังคืนเงินผู้จอง' END FROM market.setting WHERE id = 1`, [b.booking_id, b.org_id, base, fee, status]);
  if (!x) { await add('due'); return; } const less = cents(x.fee - fee);
  if (x.status === 'paid') { await c.query(`UPDATE market.fee_charge SET status = 'reversed', credit_amount = $2, decision_note = 'กลับรายการเพราะคืนเงินผู้จอง' WHERE charge_id = $1`, [x.charge_id, less]); if (fee > 0) await add('paid'); return; }
  if (x.status === 'waived') return; const told = x.status === 'reported';
  if (fee > 0) await c.query('UPDATE market.fee_charge SET base_amount = $2, fee_amount = $3, decision_note = COALESCE($4, decision_note) WHERE charge_id = $1', [x.charge_id, base, fee, told ? `ยอดลดจาก ${x.fee} บาทหลังแจ้งโอน ตรวจยอดโอนจริง` : null]);
  else await c.query(`UPDATE market.fee_charge SET status = 'reversed', credit_amount = $2, decision_note = 'กลับรายการเพราะคืนเงินผู้จอง' WHERE charge_id = $1`, [x.charge_id, told ? x.fee : null]);
}

// ------------------------------------------------------------------ ไฟล์และมุมมอง
async function attach(c, b, purpose, refId, ids, owners) {
  const list = Array.isArray(ids) ? [...new Set(ids.map(str))].filter(Boolean) : []; if (!list.length) return; if (list.length > (['start', 'finish'].includes(purpose) ? 12 : 5) || list.some((i) => !isUuid(i))) bad('file_ids');
  const ok = (await c.query('SELECT file_id FROM storage.file_object WHERE file_id = ANY($1::uuid[]) AND (owner_subject_type, owner_subject_id) IN (SELECT * FROM unnest($2::text[], $3::uuid[]))', [list, owners.map((o) => o.type), owners.map((o) => o.id)])).rows; if (ok.length !== list.length) bad('file_ids');
  for (const i of list) await c.query('INSERT INTO market.booking_file (booking_id, file_id, purpose, ref_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [b.booking_id, i, purpose, refId]); // eslint-disable-line no-await-in-loop
}
const fileOf = async (c, b, id) => (isUuid(id) ? (await c.query('SELECT o.original_filename, o.content_type, o.storage_path FROM market.booking_file x JOIN storage.file_object o USING (file_id) WHERE x.booking_id = $1 AND x.file_id = $2', [b.booking_id, id])).rows[0] : null) || fail(404, 'file_not_found');
const TD = `(now() AT TIME ZONE 'Asia/Bangkok')::date`; const has = (t, cond) => `EXISTS (SELECT 1 FROM market.${t} z WHERE z.booking_id = b.booking_id AND ${cond})`;
const LIST_FROM = 'market.booking b JOIN market.branch h USING (branch_id) JOIN identity.organization o ON o.org_id = b.org_id JOIN market.v_booking_money m ON m.booking_id = b.booking_id';
const LIST_COLS = `b.booking_id, b.booking_no, b.kind, b.status, b.item_name, b.qty, b.guests, b.guest_name, b.buyer_name, b.unit_names, to_char(b.start_on, 'YYYY-MM-DD') AS "from", to_char(b.end_on, 'YYYY-MM-DD') AS "to", b.start_at, b.end_at, b.hold_until, b.pay_when, b.branch_id, h.name AS place_name, h.province_code, o.org_name AS host, m.total::float8 AS total, m.balance::float8 AS balance, m.pending::float8 AS pending, m.pending_refund::float8 AS pending_refund, b.created_at,
  (SELECT json_build_object('side', z.side) FROM market.booking_change z WHERE z.booking_id = b.booking_id AND z.status = 'open') AS change, (SELECT json_agg(json_build_object('kind', z.kind, 'status', z.status)) FROM market.booking_case z WHERE z.booking_id = b.booking_id AND z.status IN ('open', 'declined', 'escalated')) AS cases`;
/** รอฝ่ายนี้ทำอะไรอยู่ */
const TODO = {
  seller: `(m.pending > 0 OR (b.status <> 'held' AND -m.balance - m.pending_refund > 0.004) OR (b.status = 'confirmed' AND b.start_on <= ${TD}) OR (b.status = 'in_service' AND b.end_on <= ${TD}) OR ${has('car_handover', 'z.buyer_note IS NOT NULL AND b.status = \'in_service\'')} OR ${has('booking_change', `z.status = 'open' AND z.side = 'buyer'`)} OR ${has('booking_case', `((z.kind = 'refund' AND z.status = 'open') OR (z.kind = 'deduct' AND z.status = 'declined'))`)})`,
  buyer: `(m.pending_refund > 0 OR (b.status = 'held' AND m.pending = 0) OR (b.status = 'confirmed' AND b.pay_when = 'before' AND m.balance - m.pending > 0.004) OR (b.status IN ('in_service', 'completed') AND ${has('car_handover', `z.buyer_ok_at IS NULL AND ((z.side = 'back' AND b.closed_at > now() - interval '7 days') OR b.status = 'in_service')`)}) OR ${has('booking_change', `z.status = 'open' AND z.side = 'seller'`)} OR ${has('booking_case', `((z.kind = 'deduct' AND z.status = 'open') OR (z.kind = 'refund' AND z.status = 'declined'))`)})`,
};
const TABS = (side) => ({ todo: TODO[side], arriving: `b.status = 'confirmed' AND b.start_on <= ${TD}`, inhouse: `b.status = 'in_service'`, open: `b.status IN ('held', 'confirmed', 'in_service')`, done: `b.status IN ('completed', 'cancelled', 'no_show', 'expired')` });
async function view(c, b0, side) {
  const b = (await c.query(`SELECT b.*, to_char(b.start_on, 'YYYY-MM-DD') AS "from", to_char(b.end_on, 'YYYY-MM-DD') AS "to", h.name AS place_name, h.address, h.province_code, h.lat::float8 AS lat, h.lng::float8 AS lng, h.contact_name, h.contact_phone, o.org_name AS host FROM market.booking b JOIN market.branch h USING (branch_id) JOIN identity.organization o ON o.org_id = b.org_id WHERE b.booking_id = $1`, [b0.booking_id])).rows[0];
  const m = await money(c, b); const st = await S.setting(c); const today_ = today(); const files = (await c.query('SELECT x.file_id, x.ref_id, o.original_filename AS name, o.content_type FROM market.booking_file x JOIN storage.file_object o USING (file_id) WHERE x.booking_id = $1 ORDER BY x.created_at', [b.booking_id])).rows; const of = (id) => files.filter((f) => f.ref_id === id).map(({ ref_id: _r, ...f }) => f);
  const pays = (await c.query(`SELECT p.pay_id, p.kind, p.amount::float8 AS amount, p.method, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on, p.bank_ref, p.late, p.status, p.reason, p.created_at, p.decided_at, p.bank_ref IS NOT NULL AND EXISTS (SELECT 1 FROM market.booking_pay z JOIN market.booking q USING (booking_id) WHERE z.bank_ref = p.bank_ref AND z.booking_id <> p.booking_id AND z.status <> 'rejected' AND q.org_id = $2) AS ref_used_elsewhere FROM market.booking_pay p WHERE p.booking_id = $1 ORDER BY p.created_at DESC`, [b.booking_id, b.org_id])).rows;
  const changes = (await c.query('SELECT change_id, side, data, reason, status, answer, created_at, decided_at FROM market.booking_change WHERE booking_id = $1 ORDER BY created_at DESC', [b.booking_id])).rows; const open = changes.find((h) => h.status === 'open') || null;
  const cases = (await c.query('SELECT case_id, kind, items, amount::float8 AS amount, agreed::float8 AS agreed, reason, status, answer, decided_by, created_at, decided_at FROM market.booking_case WHERE booking_id = $1 ORDER BY created_at DESC', [b.booking_id])).rows; const live = (k) => cases.some((x) => x.kind === k && x.status !== 'withdrawn');
  const log = (await c.query(`SELECT l.action, l.detail, l.created_at, l.actor, e.full_name FROM market.log l LEFT JOIN identity.organization_member e ON l.actor = 'staff:' || e.member_id::text WHERE l.subject = 'booking' AND l.subject_id = $1 ORDER BY l.log_id`, [b.booking_id])).rows.map((l) => ({ action: l.action, amount: l.detail.amount, reason: l.detail.reason, from: l.detail.from, to: l.detail.to, start: l.detail.start, end: l.detail.end, from_plate: l.detail.from_plate, to_plate: l.detail.to_plate, room: l.detail.room, units: l.detail.units, nights: l.detail.nights, at: l.created_at, by: l.actor.startsWith('buyer:') ? guest(b) : l.actor.startsWith('team:') ? 'ทีมงาน AgroLink' : l.actor === 'system' ? 'ระบบ' : side === 'buyer' || !l.full_name ? host(b) : l.full_name })); const car = rental(b) ? await C.detail(c, b, side, of) : null;
  const due = canPay(b, m); const back = b.status === 'held' ? 0 : canRefund(m); const timely = inTime(b, st.dispute_days); const nights = await Y.rowsOf(c, b.booking_id);
  const can = side === 'team' ? {} : side === 'buyer' ? { pay: dead(b) ? 0 : due > 0 && !(b.status === 'held' && m.pending > 0) ? due : 0, late_pay: dead(b) && timely ? due : 0, cancel: ['held', 'confirmed'].includes(b.status), change: ['confirmed', 'in_service'].includes(b.status) && !open, refund_case: ['completed', 'no_show', 'cancelled'].includes(b.status) && timely && !live('refund') ? await room(c, b, 'refund') : 0 }
    : { approve: b.status === 'held', got_money: due > 0 && !dead(b) ? due : 0, late_money: dead(b) && timely ? due : 0, refund: back, cancel: ['held', 'confirmed'].includes(b.status), change: ['confirmed', 'in_service'].includes(b.status) && !open, begin: b.status === 'confirmed' && (rental(b) ? Date.now() >= new Date(b.start_at) - 3 * 3600e3 : b.from <= today_) && !open, swap_car: rental(b) && b.status === 'confirmed', finish: b.status === 'in_service', no_show: b.status === 'confirmed' && Date.now() >= noShowFrom(b), deduct: b.status === 'completed' && timely && !live('deduct') ? await room(c, b, 'deduct') : 0 };
  let account = null; if (side === 'buyer' && can.pay > 0) { const a = (await c.query('SELECT promptpay_id, bank_name, account_no, account_name FROM market.seller_account WHERE org_id = $1', [b.org_id])).rows[0]; if (a) account = { ...a, promptpay_id: a.promptpay_id && PP.mask(a.promptpay_id), qr: a.promptpay_id ? PP.svg(PP.payload(a.promptpay_id, can.pay)) : null, qr_amount: can.pay }; }
  const fee = side === 'buyer' ? undefined : (await c.query('SELECT charge_no, base_amount::float8 AS base_amount, fee_amount::float8 AS fee_amount, status FROM market.fee_charge WHERE booking_id = $1 ORDER BY created_at DESC LIMIT 1', [b.booking_id])).rows[0] || null;
  const sure = ['confirmed', 'in_service', 'completed'].includes(b.status); const old = b.closed_at && Date.now() - new Date(b.closed_at) > 90 * 864e5; // เบอร์ผู้เข้าพักแสดงเฉพาะช่วงที่ต้องใช้ติดต่อ
  const usedEnd = b.used_nights ? addDays(b.from, b.used_nights) : null; const early = b.status === 'in_service' && today_ < b.to ? nights.filter((n) => n.state === 'confirmed' && n.date >= (today_ <= b.from ? addDays(b.from, 1) : today_)) : [];
  return { booking_id: b.booking_id, booking_no: b.booking_no, kind: b.kind, side, status: b.status, version: b.version, place: { branch_id: b.branch_id, name: b.place_name, host: b.host, address: b.address, province: TH_PROVINCE_NAME[b.province_code], lat: b.lat, lng: b.lng, contact_name: sure || side !== 'buyer' ? b.contact_name : null, contact_phone: sure || side !== 'buyer' ? b.contact_phone : null },
    rental: car, room_type_id: b.room_type_id, car_type_id: b.car_type_id, room_name: b.item_name, from: b.from, to: b.to, nights: b.price.nights, extras: b.price.extras, rooms: b.qty, guests: b.guests, guest_name: b.guest_name, guest_phone: side !== 'buyer' && old ? null : b.guest_phone, buyer_name: b.buyer_name, note: b.note, units: b.unit_names, hold_until: b.hold_until, pay_when: b.pay_when, policy: b.policy, start_at: b.start_at, end_at: b.end_at, started_at: b.started_at, finished_at: b.finished_at, used_nights: b.used_nights, left_early: usedEnd !== null && usedEnd < b.to,
    base: Number(b.base_amount), extra: Number(b.extra_amount), deposit: Number(b.deposit), deposit_kept: Number(b.deposit_kept), returned: Number(b.returned), charge: Number(b.charge), closed_reason: b.closed_reason, closed_by: b.closed_by, closed_at: b.closed_at, created_at: b.created_at, money: m, can, account, fee, no_show_from: noShowFrom(b), unused_amount: cents(early.reduce((n, x) => n + x.price * x.qty, 0)), unused_nights: early.length,
    cancel_preview: can.cancel ? await preview(c, b, side) : null, deposit_late: b.status === 'completed' && m.hold === 0 && m.balance < -0.004 && Date.now() - new Date(b.finished_at) > st.deposit_days * 864e5, deposit_days: st.deposit_days, dispute_days: st.dispute_days, answer_days: st.answer_days,
    payments: pays.map((p) => ({ ...p, files: of(p.pay_id), ref_used_elsewhere: side === 'buyer' ? undefined : p.ref_used_elsewhere })), changes, open_change: open, cases: cases.map((k) => ({ ...k, ok_amount: k.items ? okSum(k) : 0, decided_by: String(k.decided_by || '').startsWith('team:') ? 'team' : k.decided_by, files: of(k.case_id), can_escalate: side !== 'team' && (k.status === 'declined' || (k.status === 'open' && (k.kind === 'deduct') === (side === 'seller') && Date.now() - k.created_at >= st.answer_days * 864e5)) })), log };
}

let started = false;
function start() {
  if (started || process.env.NODE_ENV === 'test') return; started = true;
  const { withSessionContext } = require('../db/pool'); // eslint-disable-line global-require
  require('./jobs').schedule('market-booking-expiry', 60e3, () => withSessionContext('platform', null, async (c) => { if (!(await c.query(`SELECT to_regclass('market.car_slot') IS NOT NULL AS ok`)).rows[0].ok) return; await expireDue(c); await C.tellLate(c); }), { firstDelayMs: 50e3 }); // eslint-disable-line global-require
}
module.exports = { set, say, notify, backPct, X, COLS, create, approve, preview, cancel, noShow, expireDue, begin, finish, plan, ask, answer, pay, decide, openCase, answerCase, judge, feeSync, attach, fileOf, view, money, start, LIST_FROM, LIST_COLS, TODO, TABS };
