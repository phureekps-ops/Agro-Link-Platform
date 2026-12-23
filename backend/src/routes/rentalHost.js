const express = require('express');

const { requireAuth, requireOrganization } = require('../middleware/auth');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const { cleanPoint } = require('../lib/roadDistance');
const media = require('../lib/media');
const M = require('../lib/marketCore');
const Y = require('../lib/stay');
const C = require('../lib/rental');
const K = require('../lib/booking');
const { readRules } = require('./stayHost');

const { needOwner, read, write, branchOf } = require('../lib/marketSession').session('BookingProvider', 'rental');
/**
 * พอร์ทัลผู้ให้เช่ารถ ช่วง 9 (grant_market_rental_mk9.sql) · mount ที่ /stay-host ต่อจาก routes/stayHost.js (การจอง เงิน ทีม และเอกสารใช้ชุดเดียวกับที่พัก)
 *   GET  /rental                                   จุดรับรถ รุ่นรถ และรถรายคัน
 *   POST /rental-places · PUT /rental-places/:id · POST /car-types · PUT /car-types/:id · POST /car-types/:id/photo   (เจ้าของ)
 *   POST /cars · PUT /cars/:id                     รถรายคัน (เจ้าของ ผู้จัดการ) · POST /cars/:id/ready { ok, note } ตรวจรถหลังคืน
 *   GET  /car-calendar?from=&days= · POST /cars/:id/repairs { from, to, note } · POST /cars/:id/repairs/:slot/cancel
 *   POST /bookings/:id/finish/plan · POST /bookings/:id/cars { car_id, new_id? }   ดูส่วนต่างก่อนคืนรถ · เปลี่ยนคันก่อนส่งมอบ
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);
const { fail, bad, str, num, text, isUuid } = M; const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const PLACE = `b.branch_id, b.kind, b.branch_code, b.name, b.address, b.province_code, b.lat::float8 AS lat, b.lng::float8 AS lng, b.contact_name, b.contact_phone, b.status AS open_status, b.open_days, to_char(b.open_from, 'HH24:MI') AS open_from, to_char(b.open_to, 'HH24:MI') AS open_to, p.description, p.photos, p.house_rules, p.driver_rules, p.pay_when, p.hold_hours, p.cancel_rules, p.noshow_pct, p.noshow_hours, p.prep_minutes, p.grace_minutes, p.returns,
  p.status, p.license_kind, p.license_no, to_char(p.license_until, 'YYYY-MM-DD') AS license_until, p.ask, p.asked_at, p.decided_note, p.version, ${C.WHY_SQL} AS why`;
const places = async (c, me, x, id = null) => (await c.query(`SELECT ${PLACE}, (SELECT count(*)::int FROM market.car z WHERE z.branch_id = b.branch_id AND z.status <> 'off') AS cars FROM ${C.FROM} WHERE p.org_id = $1 AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) AND ($3::uuid IS NULL OR b.branch_id = $3) ORDER BY (b.status = 'closed'), b.branch_code`, [me, x.branches, id])).rows.map((p) => ({ ...p, province: TH_PROVINCE_NAME[p.province_code] }));
const types = async (c, me) => (await c.query(`SELECT ${C.TCOLS}, t.status, t.version, k.name_th AS category_name, (SELECT count(*)::int FROM market.car z WHERE z.car_type_id = t.car_type_id AND z.status <> 'off') AS cars FROM market.car_type t JOIN market.category k USING (category_code) WHERE t.org_id = $1 ORDER BY (t.status = 'archived'), t.day_price, t.name`, [me])).rows;
const CAR = `c.car_id, c.car_type_id, c.branch_id, c.plate, c.color, c.odometer, c.fuel_level, to_char(c.tax_until, 'YYYY-MM-DD') AS tax_until, to_char(c.act_until, 'YYYY-MM-DD') AS act_until, to_char(c.insured_until, 'YYYY-MM-DD') AS insured_until, c.status, c.note, c.version, t.name AS type_name, b.name AS place_name, LEAST(c.tax_until, c.act_until, COALESCE(c.insured_until, c.act_until)) < (now() AT TIME ZONE 'Asia/Bangkok')::date + 30 AS docs_soon, LEAST(c.tax_until, c.act_until, COALESCE(c.insured_until, c.act_until)) < (now() AT TIME ZONE 'Asia/Bangkok')::date AS docs_over`;
const cars = async (c, me, x) => (await c.query(`SELECT ${CAR} FROM market.car c JOIN market.car_type t USING (car_type_id) JOIN market.branch b ON b.branch_id = c.branch_id WHERE c.org_id = $1 AND ($2::uuid[] IS NULL OR c.branch_id = ANY($2::uuid[])) ORDER BY (c.status = 'off'), (c.status = 'check') DESC, t.name, c.plate`, [me, x.branches])).rows;
const all = async (c, me, x) => ({ places: await places(c, me, x), types: await types(c, me), cars: await cars(c, me, x), bodies: Object.entries(C.BODY), categories: (await c.query(`SELECT category_code, name_th FROM market.category WHERE group_code = 'rental' ORDER BY sort_order`)).rows });
router.get('/rental', read((c, me, x) => all(c, me, x)));

// ------------------------------------------------------------------ จุดรับรถ
async function readPlace(c, me, b, id = null) {
  const code = str(b.branch_code).toUpperCase(); if (!/^[A-Z0-9][A-Z0-9-]{0,19}$/.test(code)) bad('branch_code'); const province = str(b.province_code); if (!TH_PROVINCE_NAME[province]) bad('province_code'); const pt = cleanPoint(b); if (!pt) bad('lat'); const phone = str(b.contact_phone).replace(/[\s-]/g, ''); if (!/^\+?[0-9]{9,12}$/.test(phone)) bad('contact_phone'); const status = str(b.open_status) || 'active'; if (!['active', 'paused', 'closed'].includes(status)) bad('open_status');
  const days = b.open_days === undefined ? [0, 1, 2, 3, 4, 5, 6] : (Array.isArray(b.open_days) ? [...new Set(b.open_days.map(Number))].sort() : []); if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) bad('open_days'); const t = (k) => { const v = str(b[k]); if (v && !HHMM.test(v)) bad(k); return v || null; }; const from = t('open_from'); const to = t('open_to'); if (Boolean(from) !== Boolean(to) || (from && from >= to)) bad('open_to');
  const pay = str(b.pay_when) || 'before'; if (!['before', 'arrival'].includes(pay)) bad('pay_when'); const int = (k, d, min, max) => { const n = num(b[k] ?? d, k, { dp: 0, max }); if (n < min) bad(k); return n; };
  const ret = (Array.isArray(b.returns) ? b.returns : []).map((r) => ({ branch_id: str(r && r.branch_id), fee: num(r && r.fee, 'returns', { dp: 2, max: 1e5 }) })); if (ret.some((r) => !isUuid(r.branch_id) || r.branch_id === id) || new Set(ret.map((r) => r.branch_id)).size !== ret.length) bad('returns'); if (ret.length && (await c.query(`SELECT count(*)::int AS n FROM market.branch WHERE org_id = $1 AND kind = 'rental' AND branch_id = ANY($2::uuid[])`, [me, ret.map((r) => r.branch_id)])).rows[0].n !== ret.length) bad('returns');
  return { branch: [code, text(b.name, 'name', 2, 120), text(b.address, 'address', 5, 500), province, pt.lat, pt.lng, text(b.contact_name, 'contact_name', 2, 120), phone, status, days, from, to],
    place: [text(b.description, 'description', 0, 2000), text(b.house_rules, 'house_rules', 0, 1000), text(b.driver_rules, 'driver_rules', 5, 500), pay, int('hold_hours', 12, 1, 72), JSON.stringify(readRules(b.cancel_rules ?? [{ days: 3, pct: 100 }])), int('noshow_pct', 0, 0, 100), int('noshow_hours', 3, 1, 48), int('prep_minutes', 60, 0, 1440), int('grace_minutes', 30, 0, 720), JSON.stringify(ret)] };
}
const dup = (e) => { if (e.code === '23505') fail(409, 'branch_code_used'); throw e; };
router.post('/rental-places', write(async (c, me, x, req, b) => {
  needOwner(req); const v = await readPlace(c, me, b); await c.query(`SELECT pg_advisory_xact_lock(hashtext('market_branch:' || $1::text))`, [me]); if ((await c.query(`SELECT count(*)::int AS n FROM market.branch WHERE org_id = $1 AND kind = 'rental'`, [me])).rows[0].n >= 100) fail(409, 'branch_limit', { max: 100 });
  const id = (await c.query(`INSERT INTO market.branch (org_id, kind, branch_code, name, address, province_code, lat, lng, contact_name, contact_phone, status, open_days, open_from, open_to) VALUES ($1, 'rental', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING branch_id`, [me, ...v.branch]).catch(dup)).rows[0].branch_id;
  await c.query('INSERT INTO market.stay_place (branch_id, org_id, description, house_rules, driver_rules, pay_when, hold_hours, cancel_rules, noshow_pct, noshow_hours, prep_minutes, grace_minutes, returns) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)', [id, me, ...v.place]); await M.log(c, { org: me, branch: id, subject: 'place', id, action: 'created', detail: { name: v.branch[1] }, actor: x.actor }); return all(c, me, x);
}, 201));
router.put('/rental-places/:id', write(async (c, me, x, req, b) => {
  needOwner(req); const was = await branchOf(c, me, x, req.params.id, { lock: 'FOR UPDATE' }); const p = (await c.query('SELECT * FROM market.stay_place WHERE branch_id = $1 FOR UPDATE', [was.branch_id])).rows[0]; if (b.expected_version !== undefined && Number(b.expected_version) !== p.version) fail(409, 'version_conflict', { version: p.version }); const v = await readPlace(c, me, b, was.branch_id);
  await c.query('UPDATE market.branch SET branch_code = $2, name = $3, address = $4, province_code = $5, lat = $6, lng = $7, contact_name = $8, contact_phone = $9, status = $10, open_days = $11, open_from = $12, open_to = $13, version = version + 1, updated_at = now() WHERE branch_id = $1', [was.branch_id, ...v.branch]).catch(dup);
  await c.query('UPDATE market.stay_place SET description = $2, house_rules = $3, driver_rules = $4, pay_when = $5, hold_hours = $6, cancel_rules = $7, noshow_pct = $8, noshow_hours = $9, prep_minutes = $10, grace_minutes = $11, returns = $12, version = version + 1, updated_at = now() WHERE branch_id = $1', [was.branch_id, ...v.place]);
  const moved = [['name', 1], ['address', 2], ['province_code', 3]].filter(([k, i]) => was[k] !== v.branch[i]).map(([k]) => k); if (moved.length && p.status === 'approved') await c.query(`UPDATE market.stay_place SET ask = COALESCE(ask, '{}'::jsonb) || jsonb_build_object('changed', $2::jsonb, 'before', $3::jsonb), asked_at = COALESCE(asked_at, now()) WHERE branch_id = $1`, [was.branch_id, JSON.stringify(moved), JSON.stringify({ name: was.name, address: was.address, province_code: was.province_code })]);
  await M.log(c, { org: me, branch: was.branch_id, subject: 'place', id: was.branch_id, action: 'updated', detail: { name: v.branch[1], changed: moved }, actor: x.actor }); return all(c, me, x);
}));

// ------------------------------------------------------------------ รุ่นรถ (เจ้าของ)
async function readType(c, b) {
  const cat = str(b.category_code); if (!(await c.query(`SELECT 1 FROM market.category WHERE category_code = $1 AND group_code = 'rental'`, [cat])).rowCount) bad('category_code'); const one = (k, list) => { const v = str(b[k]); if (!list.includes(v)) bad(k); return v; }; const body = one('body', Object.keys(C.BODY)); if ((body === 'motorcycle') !== (cat === 'rental_motorcycle') && body !== 'other') bad('body');
  const day = num(b.day_price, 'day_price', { above: true, dp: 2, max: 1e6 }); const hour = num(b.hour_price, 'hour_price', { above: true, dp: 2, max: 1e6 }); if (hour > day) bad('hour_price'); const seats = num(b.seats, 'seats', { min: 1, max: 30, dp: 0 }); const km = num(b.km_per_day, 'km_per_day', { min: 1, max: 5000, dp: 0, required: false });
  return [cat, text(b.name, 'name', 2, 120), body, seats, one('gear', ['auto', 'manual']), one('fuel', ['gasoline', 'diesel', 'hybrid', 'ev']), text(b.description, 'description', 0, 1000), day, hour, km, num(b.km_price ?? 0, 'km_price', { dp: 2, max: 1000 }), num(b.fuel_price ?? 0, 'fuel_price', { dp: 2, max: 10000 }), text(b.coverage, 'coverage', 5, 1000), text(b.exclusions, 'exclusions', 0, 1000), num(b.excess ?? 0, 'excess', { dp: 2, max: 1e6 }), num(b.deposit ?? 0, 'deposit', { dp: 2, max: 1e6 }), JSON.stringify(Y.readExtras(b.extras)), one('status', ['active', 'paused', 'archived'])];
}
router.post('/car-types', write(async (c, me, x, req, b) => {
  needOwner(req); const v = await readType(c, { status: 'active', ...b }); const id = (await c.query('INSERT INTO market.car_type (org_id, category_code, name, body, seats, gear, fuel, description, day_price, hour_price, km_per_day, km_price, fuel_price, coverage, exclusions, excess, deposit, extras, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING car_type_id', [me, ...v])).rows[0].car_type_id;
  await M.log(c, { org: me, subject: 'car_type', id, action: 'created', detail: { name: v[1], price: v[7] }, actor: x.actor }); return { car_type_id: id, ...(await all(c, me, x)) };
}, 201));
const typeOf = async (c, me, id, lock = '') => (isUuid(id) ? (await c.query(`SELECT * FROM market.car_type WHERE car_type_id = $1 AND org_id = $2 ${lock}`, [id, me])).rows[0] : null) || fail(404, 'car_not_found');
router.put('/car-types/:id', write(async (c, me, x, req, b) => {
  needOwner(req); const t = await typeOf(c, me, req.params.id, 'FOR UPDATE'); if (b.expected_version !== undefined && Number(b.expected_version) !== t.version) fail(409, 'version_conflict', { version: t.version }); const v = await readType(c, { status: t.status, ...b });
  await c.query('UPDATE market.car_type SET category_code = $2, name = $3, body = $4, seats = $5, gear = $6, fuel = $7, description = $8, day_price = $9, hour_price = $10, km_per_day = $11, km_price = $12, fuel_price = $13, coverage = $14, exclusions = $15, excess = $16, deposit = $17, extras = $18, status = $19, version = version + 1, updated_at = now() WHERE car_type_id = $1', [t.car_type_id, ...v]);
  await M.log(c, { org: me, subject: 'car_type', id: t.car_type_id, action: 'updated', detail: { name: v[1], price: v[7], from: { price: Number(t.day_price) } }, actor: x.actor }); return all(c, me, x);
}));
router.post('/car-types/:id/photo', write(async (c, me, x, req, b) => {
  needOwner(req); const t = await typeOf(c, me, req.params.id, 'FOR UPDATE'); let url; try { url = await media.acceptImage(c, b.photo, { ownerOrgId: me, source: 'market.car', req }); } catch (e) { if (e.expose) fail(400, e.expose.error); throw e; } if (url && url.length > 1500000) fail(400, 'photo_too_large'); await c.query('UPDATE market.car_type SET photo_url = $2, updated_at = now() WHERE car_type_id = $1', [t.car_type_id, url]); return all(c, me, x);
}));

// ------------------------------------------------------------------ รถรายคัน
async function readCar(c, me, x, b) {
  const t = await typeOf(c, me, b.car_type_id); const p = await branchOf(c, me, x, b.branch_id); const d = (k, need) => { const v = str(b[k]) || null; if ((need && !v) || (v && !M.isDate(v))) bad(k); return v; }; return [t.car_type_id, p.branch_id, text(b.plate, 'plate', 2, 40), text(b.color, 'color', 0, 40), num(b.odometer ?? 0, 'odometer', { dp: 0, max: 9999999 }), num(b.fuel_level ?? 8, 'fuel_level', { dp: 0, max: 8 }), d('tax_until', true), d('act_until', true), d('insured_until', false), text(b.note, 'note', 0, 300)];
}
const dupCar = (e) => { if (e.code === '23505') fail(409, 'plate_used'); throw e; };
router.post('/cars', write(async (c, me, x, req, b) => {
  const v = await readCar(c, me, x, b); if ((await c.query('SELECT count(*)::int AS n FROM market.car WHERE org_id = $1', [me])).rows[0].n >= 1000) fail(409, 'car_limit', { max: 1000 });
  const id = (await c.query('INSERT INTO market.car (org_id, car_type_id, branch_id, plate, color, odometer, fuel_level, tax_until, act_until, insured_until, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING car_id', [me, ...v]).catch(dupCar)).rows[0].car_id; await M.log(c, { org: me, branch: v[1], subject: 'car', id, action: 'created', detail: { name: v[2] }, actor: x.actor }); return all(c, me, x);
}, 201));
const carOf = async (c, me, x, id) => {
  const a = isUuid(id) ? (await c.query('SELECT car_type_id FROM market.car WHERE car_id = $1 AND org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[]))', [id, me, x.branches])).rows[0] : null; if (!a) fail(404, 'car_not_found'); await C.lockType(c, a.car_type_id); return (await c.query('SELECT * FROM market.car WHERE car_id = $1 FOR UPDATE', [id])).rows[0]; // ลำดับล็อกเดียวกับตอนจอง: รุ่นรถก่อนรถ
};
const ahead = async (c, id) => (await c.query(`SELECT k.booking_no, k.start_at FROM market.car_slot s JOIN market.booking k USING (booking_id) WHERE s.car_id = $1 AND s.state IN ('held', 'confirmed') AND upper(s.busy) > now() AND k.status IN ('held', 'confirmed', 'in_service') ORDER BY k.start_at LIMIT 5`, [id])).rows;
router.put('/cars/:id', write(async (c, me, x, req, b) => {
  const r = await carOf(c, me, x, req.params.id); if (b.expected_version !== undefined && Number(b.expected_version) !== r.version) fail(409, 'version_conflict', { version: r.version }); const v = await readCar(c, me, x, b); const status = str(b.status) || r.status; if (!['ready', 'repair', 'off', r.status].includes(status) || (r.status === 'out' && status !== 'out')) fail(409, 'car_out');
  // ย้ายจุด เปลี่ยนรุ่น หรือหยุดใช้: ต้องไม่มีการจองค้างอยู่กับคันนี้
  if (v[0] !== r.car_type_id || v[1] !== r.branch_id || (status !== r.status && ['repair', 'off'].includes(status))) { const l = await ahead(c, r.car_id); if (l.length) fail(409, 'car_booked', { bookings: l }); }
  await c.query('UPDATE market.car SET car_type_id = $2, branch_id = $3, plate = $4, color = $5, odometer = $6, fuel_level = $7, tax_until = $8, act_until = $9, insured_until = $10, note = $11, status = $12, version = version + 1, updated_at = now() WHERE car_id = $1', [r.car_id, ...v, status]).catch(dupCar);
  await M.log(c, { org: me, branch: v[1], subject: 'car', id: r.car_id, action: 'updated', detail: { name: v[2], status, odometer: v[4] }, actor: x.actor }); return all(c, me, x);
}));
router.post('/cars/:id/ready', write(async (c, me, x, req, b) => {
  const r = await carOf(c, me, x, req.params.id); if (r.status !== 'check') fail(409, 'wrong_status', { status: r.status }); const note = text(b.note, 'note', b.ok === true ? 0 : 3, 300); await c.query('UPDATE market.car SET status = $2, note = $3, version = version + 1, updated_at = now() WHERE car_id = $1', [r.car_id, b.ok === true ? 'ready' : 'repair', note]);
  await M.log(c, { org: me, branch: r.branch_id, subject: 'car', id: r.car_id, action: b.ok === true ? 'checked_ok' : 'checked_bad', detail: { name: r.plate, reason: note }, actor: x.actor }); return { ...(await all(c, me, x)), booked: b.ok === true ? [] : await ahead(c, r.car_id) };
}));

// ------------------------------------------------------------------ ตารางรถและช่วงซ่อม
async function calendar(c, me, x, q) {
  const from = str(q.from) || Y.today(); if (!M.isDate(from)) bad('from'); const days = Math.min(Math.max(Number.parseInt(q.days, 10) || 14, 1), 62); const a = `${from}T00:00:00+07:00`; const list = (await cars(c, me, x)).filter((r) => r.status !== 'off');
  const slots = (await c.query(`SELECT s.slot_id, s.car_id, s.state, lower(s.busy) AS start_at, s.ends_at, upper(s.busy) AS free_at, s.note, k.booking_id, k.booking_no, k.guest_name, k.status FROM market.car_slot s LEFT JOIN market.booking k USING (booking_id) WHERE s.car_id = ANY($1::uuid[]) AND s.state <> 'released' AND s.busy && tstzrange($2::timestamptz, $2::timestamptz + make_interval(days => $3::int)) ORDER BY lower(s.busy)`, [list.map((r) => r.car_id), a, days])).rows;
  return { from, days, dates: Array.from({ length: days }, (_, i) => Y.addDays(from, i)), cars: list.map((r) => ({ car_id: r.car_id, plate: r.plate, type_name: r.type_name, place_name: r.place_name, status: r.status, slots: slots.filter((s) => s.car_id === r.car_id) })) };
}
router.get('/car-calendar', read((c, me, x, req) => calendar(c, me, x, req.query)));
router.post('/cars/:id/repairs', write(async (c, me, x, req, b) => {
  const r = await carOf(c, me, x, req.params.id); const s = C.readTime(b.from, 'from'); const e = C.readTime(b.to, 'to'); if (e <= s || e < new Date() || e - s > 180 * 864e5) bad('to');
  try { await c.query('SAVEPOINT r'); await c.query(`INSERT INTO market.car_slot (car_id, busy, ends_at, to_branch, state, note, created_by) VALUES ($1, tstzrange($2, $3), $3, $4, 'repair', $5, $6)`, [r.car_id, s, e, r.branch_id, text(b.note, 'note', 2, 300), x.actor]); } catch (z) { if (z.code !== '23P01') throw z; await c.query('ROLLBACK TO SAVEPOINT r'); fail(409, 'car_booked', { bookings: await ahead(c, r.car_id) }); }
  await M.log(c, { org: me, branch: r.branch_id, subject: 'car', id: r.car_id, action: 'repair', detail: { name: r.plate, reason: str(b.note) }, actor: x.actor }); return calendar(c, me, x, b.view || {});
}));
router.post('/cars/:id/repairs/:slot/cancel', write(async (c, me, x, req, b) => {
  const r = await carOf(c, me, x, req.params.id); const n = isUuid(req.params.slot) ? (await c.query(`UPDATE market.car_slot SET state = 'released' WHERE slot_id = $1 AND car_id = $2 AND state = 'repair'`, [req.params.slot, r.car_id])).rowCount : 0; if (!n) fail(404, 'slot_not_found'); await M.log(c, { org: me, branch: r.branch_id, subject: 'car', id: r.car_id, action: 'repair_cancel', detail: { name: r.plate }, actor: x.actor }); return calendar(c, me, x, b.view || {});
}));

// ------------------------------------------------------------------ เฉพาะการจองรถ
const bookingOf = async (c, me, x, id, lock) => (isUuid(id) ? (await c.query(`SELECT * FROM market.booking WHERE booking_id = $1 AND org_id = $2 AND kind = 'rental' AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) ${lock ? 'FOR UPDATE' : ''}`, [id, me, x.branches])).rows[0] : null) || fail(404, 'booking_not_found');
router.post('/bookings/:id/finish/plan', read(async (c, me, x, req) => { const { cars: _c, ...r } = await C.settlePlan(c, await bookingOf(c, me, x, req.params.id), req.body || {}); return r; }));
router.post('/bookings/:id/cars', write(async (c, me, x, req, b) => { const k = await bookingOf(c, me, x, req.params.id, true); const r = await C.swapCar(c, k, b, x.actor); if (r) return r; const v = await K.view(c, k, 'seller'); if (x.branches) delete v.fee; return v; }));
module.exports = router;
