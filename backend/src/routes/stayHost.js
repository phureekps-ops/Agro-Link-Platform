const express = require('express');

const { logAccess } = require('../db/pool');
const { requireAuth, requireOrganization } = require('../middleware/auth');
const { TH_PROVINCE_NAME } = require('../lib/thProvinces');
const { cleanPoint } = require('../lib/roadDistance');
const media = require('../lib/media');
const objectStorage = require('../lib/storage');
const M = require('../lib/marketCore');
const S = require('../lib/marketSale');
const MS = require('../lib/marketStaff');
const SS = require('../lib/stayStaff');
const Y = require('../lib/stay');
const K = require('../lib/booking');
const C = require('../lib/rental');

const session = require('../lib/marketSession').session('BookingProvider', ['stay', 'rental']);

const { needOwner, db, read, write, branchOf } = session;
/**
 * พอร์ทัลผู้ให้บริการที่พัก ช่วง 8 (grant_market_stay_mk8.sql) · mount ที่ /stay-host
 *   ผู้เรียก: องค์กรที่ยืนยันแล้วและมีบทบาท BookingProvider = เจ้าของ · พนักงาน (lib/stayStaff.js) = เฉพาะที่พักที่ดูแล
 *   GET /me · POST /places · PUT /places/:id · POST /places/:id/submit (เอกสาร) · POST /places/:id/photos · DELETE /places/:id/photos/:n
 *   GET /rooms?place= · POST /rooms · PUT /rooms/:id · POST /rooms/:id/photo · GET /calendar?place=&from=&days= · PUT /calendar { room_type_id, from, to, days, blocked, price }
 *   GET /bookings?tab=&place=&q=&kind= · GET /me?kind= (stay = พอร์ทัลที่พัก · rental = พอร์ทัลรถเช่า · ไม่ระบุ = ทั้งหมด) · GET /bookings/:id · POST /bookings/:id/approve|cancel|begin|finish|no-show|payments|changes|cases …
 *   GET/PUT /account · GET /fees · GET/POST /team · GET /log (เจ้าของ)
 */
const router = express.Router();
router.use(requireAuth, requireOrganization);
const { fail, bad, str, num, text, isUuid } = M;
const AMENITIES = [['wifi', 'Wi-Fi'], ['parking', 'ที่จอดรถ'], ['aircon', 'แอร์'], ['fan', 'พัดลม'], ['hot_water', 'น้ำอุ่น'], ['private_bath', 'ห้องน้ำในตัว'], ['breakfast', 'อาหารเช้า'], ['kitchen', 'ครัว'], ['fridge', 'ตู้เย็น'], ['tv', 'โทรทัศน์'], ['pool', 'สระว่ายน้ำ'], ['meeting', 'ห้องประชุม'], ['wheelchair', 'รถเข็นเข้าได้'], ['pets', 'พาสัตว์เลี้ยงมาได้'], ['farm', 'กิจกรรมในฟาร์ม']];
const AM = new Set(AMENITIES.map(([k]) => k)); const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/; const MAX_PLACES = 100;

// ------------------------------------------------------------------ ที่พักและเอกสาร
const PLACE = `b.branch_id, b.branch_code, b.name, b.address, b.province_code, b.lat::float8 AS lat, b.lng::float8 AS lng, b.contact_name, b.contact_phone, b.status AS open_status, p.category_code, k.name_th AS category_name, p.description, p.amenities, p.photos, p.house_rules, to_char(p.checkin_from, 'HH24:MI') AS checkin_from, to_char(p.checkout_by, 'HH24:MI') AS checkout_by,
  p.pay_when, p.hold_hours, p.deposit::float8 AS deposit, p.cancel_rules, p.noshow_pct, p.noshow_hours, p.status, p.license_kind, p.license_no, to_char(p.license_until, 'YYYY-MM-DD') AS license_until, p.ask, p.asked_at, p.decided_note, p.decided_at, p.version, ${Y.WHY_SQL} AS why`;
const places = async (c, me, x, id = null) => (await c.query(`SELECT ${PLACE}, (SELECT count(*)::int FROM market.room_type r WHERE r.branch_id = b.branch_id AND r.status = 'active') AS room_types, (SELECT COALESCE(sum(r.rooms), 0)::int FROM market.room_type r WHERE r.branch_id = b.branch_id AND r.status = 'active') AS rooms
   FROM ${Y.FROM} WHERE p.org_id = $1 AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) AND ($3::uuid IS NULL OR b.branch_id = $3) ORDER BY (b.status = 'closed'), b.branch_code`, [me, x.branches, id])).rows.map((p) => ({ ...p, province: TH_PROVINCE_NAME[p.province_code] }));
/** พอร์ทัลที่พักและพอร์ทัลรถเช่าแยกกัน แต่ใช้บัญชีและบทบาทเดียวกัน */
const kindOf = (req) => { const k = str(req.query.kind) || null; if (k && !['stay', 'rental'].includes(k)) bad('kind'); return k; };
router.get('/me', read(async (c, me, x, req) => {
  const s = req.actingStaff; const n = (await c.query(`SELECT count(*) FILTER (WHERE ${K.TODO.seller})::int AS todo, count(*) FILTER (WHERE b.status = 'confirmed' AND b.start_on <= (now() AT TIME ZONE 'Asia/Bangkok')::date)::int AS arriving, count(*) FILTER (WHERE b.status = 'in_service')::int AS inhouse FROM ${K.LIST_FROM} WHERE b.org_id = $1 AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) AND ($3::text IS NULL OR b.kind = $3)`, [me, x.branches, kindOf(req)])).rows[0];
  return { org_id: me, org_name: x.orgName, staff: s ? { name: s.name, role_code: s.roleCode, role_th: MS.ROLE_TH[s.roleCode] } : null, places: await places(c, me, x), counts: n, amenities: AMENITIES, today: Y.today(), categories: (await c.query(`SELECT category_code, name_th FROM market.category WHERE group_code = 'stay' ORDER BY sort_order`)).rows, rental: { places: (await c.query(`SELECT b.branch_id, b.name, b.status AS open_status, p.status, ${C.WHY_SQL} AS why FROM ${C.FROM} WHERE p.org_id = $1 AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) ORDER BY (b.status = 'closed'), b.branch_code`, [me, x.branches])).rows, to_check: (await c.query(`SELECT count(*)::int AS n FROM market.car z WHERE z.org_id = $1 AND z.status = 'check' AND ($2::uuid[] IS NULL OR z.branch_id = ANY($2::uuid[]))`, [me, x.branches])).rows[0].n }, has_account: (await c.query('SELECT 1 FROM market.seller_account WHERE org_id = $1', [me])).rowCount > 0 };
}));
function readRules(v) {
  if (!Array.isArray(v) || v.length > 5) bad('cancel_rules'); const r = v.map((z) => ({ days: num(z && z.days, 'cancel_rules', { max: 90, dp: 0 }), pct: num(z && z.pct, 'cancel_rules', { max: 100, dp: 0 }) })).sort((a, b) => b.days - a.days);
  if (new Set(r.map((z) => z.days)).size !== r.length || r.some((z, i) => i && z.pct > r[i - 1].pct)) bad('cancel_rules', { reason: 'order' }); return r; // ยิ่งใกล้วันเข้าพักต้องคืนไม่มากกว่าเดิม
}
async function readPlace(c, b) {
  const code = str(b.branch_code).toUpperCase(); if (!/^[A-Z0-9][A-Z0-9-]{0,19}$/.test(code)) bad('branch_code'); const province = str(b.province_code); if (!TH_PROVINCE_NAME[province]) bad('province_code'); const pt = cleanPoint(b); if (!pt) bad('lat');
  const phone = str(b.contact_phone).replace(/[\s-]/g, ''); if (!/^\+?[0-9]{9,12}$/.test(phone)) bad('contact_phone'); const status = str(b.open_status) || 'active'; if (!['active', 'paused', 'closed'].includes(status)) bad('open_status');
  const cat = str(b.category_code); if (!(await c.query(`SELECT 1 FROM market.category WHERE category_code = $1 AND group_code = 'stay'`, [cat])).rowCount) bad('category_code'); const am = Array.isArray(b.amenities) ? [...new Set(b.amenities.map(str))] : []; if (am.some((k) => !AM.has(k))) bad('amenities');
  const t = (k, d) => { const v = str(b[k]) || d; if (!HHMM.test(v)) bad(k); return v; }; const pay = str(b.pay_when) || 'before'; if (!['before', 'arrival'].includes(pay)) bad('pay_when'); const int = (k, d, min, max) => { const n = num(b[k] ?? d, k, { dp: 0, max }); if (n < min) bad(k); return n; };
  return { branch: [code, text(b.name, 'name', 2, 120), text(b.address, 'address', 5, 500), province, pt.lat, pt.lng, text(b.contact_name, 'contact_name', 2, 120), phone, status],
    place: [cat, text(b.description, 'description', 0, 2000), am, text(b.house_rules, 'house_rules', 0, 1000), t('checkin_from', '14:00'), t('checkout_by', '12:00'), pay, int('hold_hours', 12, 1, 72), num(b.deposit ?? 0, 'deposit', { dp: 2, max: 1e6 }), JSON.stringify(readRules(b.cancel_rules ?? [{ days: 3, pct: 100 }])), int('noshow_pct', 0, 0, 100), int('noshow_hours', 12, 1, 48)] };
}
const dup = (e) => { if (e.code === '23505') fail(409, 'branch_code_used'); throw e; };
router.post('/places', write(async (c, me, x, req, b) => {
  needOwner(req); const v = await readPlace(c, b); await c.query(`SELECT pg_advisory_xact_lock(hashtext('market_branch:' || $1::text))`, [me]); if ((await c.query(`SELECT count(*)::int AS n FROM market.branch WHERE org_id = $1 AND kind = 'stay'`, [me])).rows[0].n >= MAX_PLACES) fail(409, 'branch_limit', { max: MAX_PLACES });
  const id = (await c.query(`INSERT INTO market.branch (org_id, kind, branch_code, name, address, province_code, lat, lng, contact_name, contact_phone, status) VALUES ($1, 'stay', $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING branch_id`, [me, ...v.branch]).catch(dup)).rows[0].branch_id;
  await c.query('INSERT INTO market.stay_place (branch_id, org_id, category_code, description, amenities, house_rules, checkin_from, checkout_by, pay_when, hold_hours, deposit, cancel_rules, noshow_pct, noshow_hours) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)', [id, me, ...v.place]);
  await M.log(c, { org: me, branch: id, subject: 'place', id, action: 'created', detail: { name: v.branch[1] }, actor: x.actor }); return (await places(c, me, x, id))[0];
}, 201));
/** submit และรูปใช้ร่วมกับจุดรับรถ แต่ห้องและปฏิทินห้องใช้ได้เฉพาะที่พัก (จุดรับรถไม่มีหมวด) */
const placeOf = async (c, me, x, id, lock = '') => { await branchOf(c, me, x, id, { lock }); return (await c.query(`SELECT * FROM market.stay_place WHERE branch_id = $1 ${lock}`, [id])).rows[0] || fail(404, 'branch_not_found'); };
router.put('/places/:id', write(async (c, me, x, req, b) => {
  needOwner(req); const old = await placeOf(c, me, x, req.params.id, 'FOR UPDATE'); if (!old.category_code) fail(404, 'branch_not_found'); if (b.expected_version !== undefined && Number(b.expected_version) !== old.version) fail(409, 'version_conflict', { version: old.version }); const v = await readPlace(c, b);
  const was = (await c.query('SELECT name, address, province_code FROM market.branch WHERE branch_id = $1', [old.branch_id])).rows[0];
  await c.query('UPDATE market.branch SET branch_code = $2, name = $3, address = $4, province_code = $5, lat = $6, lng = $7, contact_name = $8, contact_phone = $9, status = $10, version = version + 1, updated_at = now() WHERE branch_id = $1', [old.branch_id, ...v.branch]).catch(dup);
  await c.query('UPDATE market.stay_place SET category_code = $2, description = $3, amenities = $4, house_rules = $5, checkin_from = $6, checkout_by = $7, pay_when = $8, hold_hours = $9, deposit = $10, cancel_rules = $11, noshow_pct = $12, noshow_hours = $13, version = version + 1, updated_at = now() WHERE branch_id = $1', [old.branch_id, ...v.place]);
  // อนุมัติแล้วแก้ชื่อ ที่อยู่ จังหวัด หรือหมวด = ส่งให้ทีมงานตรวจอีกครั้ง ระหว่างนั้นยังรับจองได้
  const moved = [['name', 1], ['address', 2], ['province_code', 3]].filter(([k, i]) => was[k] !== v.branch[i]).map(([k]) => k); if (old.category_code !== v.place[0]) moved.push('category_code');
  if (moved.length && old.status === 'approved') await c.query(`UPDATE market.stay_place SET ask = COALESCE(ask, '{}'::jsonb) || jsonb_build_object('changed', $2::jsonb, 'before', $3::jsonb), asked_at = COALESCE(asked_at, now()) WHERE branch_id = $1`, [old.branch_id, JSON.stringify(moved), JSON.stringify(was)]);
  await M.log(c, { org: me, branch: old.branch_id, subject: 'place', id: old.branch_id, action: 'updated', detail: { name: v.branch[1], changed: moved }, actor: x.actor }); return (await places(c, me, x, old.branch_id))[0];
}));
router.post('/places/:id/submit', write(async (c, me, x, req, b) => {
  needOwner(req); const p = await placeOf(c, me, x, req.params.id, 'FOR UPDATE'); if (p.status === 'suspended') fail(409, 'place_suspended'); const kind = str(b.license_kind); if (!(p.category_code ? ['hotel', 'notice'] : ['rental']).includes(kind)) bad('license_kind'); const no = text(b.license_no, 'license_no', 2, 80); const until = str(b.license_until) || null; if (until && (!M.isDate(until) || until < Y.today())) bad('license_until');
  const file = str(b.license_file); if (!isUuid(file) || !(await c.query(`SELECT 1 FROM storage.file_object WHERE file_id = $1 AND owner_subject_type = 'organization' AND owner_subject_id = $2`, [file, me])).rowCount) bad('license_file');
  await c.query(`UPDATE market.stay_place SET ask = COALESCE(ask, '{}'::jsonb) || $2, asked_at = now(), status = CASE WHEN status = 'approved' THEN status ELSE 'asked' END, updated_at = now() WHERE branch_id = $1`, [p.branch_id, { license_kind: kind, license_no: no, license_until: until, license_file: file }]);
  await M.log(c, { org: me, branch: p.branch_id, subject: 'place', id: p.branch_id, action: 'submitted', detail: { license_no: no }, actor: x.actor }); return (await places(c, me, x, p.branch_id))[0] || { branch_id: p.branch_id };
}));
const image = async (c, req, me, v) => { let url; try { url = await media.acceptImage(c, v, { ownerOrgId: me, source: 'market.stay', req }); } catch (e) { if (e.expose) fail(400, e.expose.error); throw e; } if (url && url.length > 1500000) fail(400, 'photo_too_large'); return url; };
router.post('/places/:id/photos', write(async (c, me, x, req, b) => { needOwner(req); const p = await placeOf(c, me, x, req.params.id, 'FOR UPDATE'); if (p.photos.length >= 6) fail(409, 'too_many_photos', { max: 6 }); const u = await image(c, req, me, b.photo); if (!u) bad('photo'); await c.query('UPDATE market.stay_place SET photos = array_append(photos, $2), updated_at = now() WHERE branch_id = $1', [p.branch_id, u]); return (await places(c, me, x, p.branch_id))[0] || { branch_id: p.branch_id }; }));
router.delete('/places/:id/photos/:n', write(async (c, me, x, req) => { needOwner(req); const p = await placeOf(c, me, x, req.params.id, 'FOR UPDATE'); const i = Number(req.params.n); if (!Number.isInteger(i) || !p.photos[i]) fail(404, 'photo_not_found'); await c.query('UPDATE market.stay_place SET photos = $2, updated_at = now() WHERE branch_id = $1', [p.branch_id, p.photos.filter((_, j) => j !== i)]); return (await places(c, me, x, p.branch_id))[0] || { branch_id: p.branch_id }; }));

// ------------------------------------------------------------------ ประเภทห้องและปฏิทิน
const roomOf = async (c, me, x, id, lock = '') => (isUuid(id) ? (await c.query(`SELECT * FROM market.room_type WHERE room_type_id = $1 AND org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) ${lock}`, [id, me, x.branches])).rows[0] : null) || fail(404, 'room_not_found');
const roomList = async (c, place) => (await c.query(`SELECT ${Y.ROOM}, r.status, r.version FROM market.room_type r WHERE r.branch_id = $1 ORDER BY (r.status = 'archived'), r.price, r.name`, [place])).rows;
function readRoom(b) {
  const status = str(b.status) || 'active'; if (!['active', 'paused', 'archived'].includes(status)) bad('status'); const n = (k, min, max) => { const v = num(b[k], k, { dp: 0, max }); if (v < min) bad(k); return v; };
  const extras = Y.readExtras(b.extras);
  return [text(b.name, 'name', 2, 120), text(b.description, 'description', 0, 1000), text(b.includes, 'includes', 0, 300), n('max_guests', 1, 30), n('rooms', 0, 1000), num(b.price, 'price', { above: true, dp: 2, max: 1e6 }), num(b.weekend_price, 'weekend_price', { above: true, dp: 2, max: 1e6, required: false }), JSON.stringify(extras), status];
}
router.get('/rooms', read(async (c, me, x, req) => { const p = await placeOf(c, me, x, req.query.place); return { rooms: await roomList(c, p.branch_id) }; }));
router.post('/rooms', write(async (c, me, x, req, b) => {
  const p = await placeOf(c, me, x, b.place_id); if (!p.category_code) fail(404, 'branch_not_found'); const v = readRoom(b); if ((await c.query('SELECT count(*)::int AS n FROM market.room_type WHERE branch_id = $1', [p.branch_id])).rows[0].n >= 60) fail(409, 'room_limit', { max: 60 });
  const id = (await c.query('INSERT INTO market.room_type (branch_id, org_id, name, description, includes, max_guests, rooms, price, weekend_price, extras, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING room_type_id', [p.branch_id, me, ...v])).rows[0].room_type_id;
  await M.log(c, { org: me, branch: p.branch_id, subject: 'room', id, action: 'created', detail: { name: v[0], price: v[5], rooms: v[4] }, actor: x.actor }); return { room_type_id: id, rooms: await roomList(c, p.branch_id) };
}, 201));
router.put('/rooms/:id', write(async (c, me, x, req, b) => {
  const r = await roomOf(c, me, x, req.params.id, 'FOR UPDATE'); if (b.expected_version !== undefined && Number(b.expected_version) !== r.version) fail(409, 'version_conflict', { version: r.version }); const v = readRoom(b); if (v[4] !== r.rooms) await Y.resize(c, r.room_type_id, v[4]);
  await c.query('UPDATE market.room_type SET name = $2, description = $3, includes = $4, max_guests = $5, rooms = $6, price = $7, weekend_price = $8, extras = $9, status = $10, version = version + 1, updated_at = now() WHERE room_type_id = $1', [r.room_type_id, ...v]);
  await M.log(c, { org: me, branch: r.branch_id, subject: 'room', id: r.room_type_id, action: 'updated', detail: { name: v[0], price: v[5], rooms: v[4], from: { price: Number(r.price), rooms: r.rooms } }, actor: x.actor }); return { room_type_id: r.room_type_id, rooms: await roomList(c, r.branch_id) };
}));
router.post('/rooms/:id/photo', write(async (c, me, x, req, b) => { const r = await roomOf(c, me, x, req.params.id, 'FOR UPDATE'); await c.query('UPDATE market.room_type SET photo_url = $2, updated_at = now() WHERE room_type_id = $1', [r.room_type_id, await image(c, req, me, b.photo)]); return { rooms: await roomList(c, r.branch_id) }; }));
async function calendar(c, place, from, days) {
  const to = Y.addDays(from, days); const out = [];
  for (const r of await roomList(c, place)) if (r.status !== 'archived') { const n = (await c.query(`SELECT to_char(s.stay_date, 'YYYY-MM-DD') AS date, s.price::float8 AS price, s.free, COALESCE(n.capacity, $4)::int AS capacity, COALESCE(n.blocked, 0)::int AS blocked, COALESCE(n.held, 0)::int AS held, COALESCE(n.confirmed, 0)::int AS confirmed, n.price IS NOT NULL AS own_price FROM market.stay_nights($1, $2, $3) s LEFT JOIN market.room_night n ON n.room_type_id = $1 AND n.stay_date = s.stay_date ORDER BY 1`, [r.room_type_id, from, to, r.rooms])).rows; out.push({ room_type_id: r.room_type_id, name: r.name, rooms: r.rooms, status: r.status, nights: n }); } // eslint-disable-line no-await-in-loop
  return { place, from, days, rooms: out };
}
const readCal = (q) => { const from = str(q.from) || Y.today(); if (!M.isDate(from)) bad('from'); return [from, Math.min(Math.max(Number.parseInt(q.days, 10) || 14, 1), 62)]; };
router.get('/calendar', read(async (c, me, x, req) => { const p = await placeOf(c, me, x, req.query.place); return calendar(c, p.branch_id, ...readCal(req.query)); }));
router.put('/calendar', write(async (c, me, x, req, b) => {
  const r = await roomOf(c, me, x, b.room_type_id); if (b.price !== undefined && req.actingStaff && req.actingStaff.roleCode === 'market.desk') fail(403, 'staff_permission_denied'); const n = await Y.setNights(c, r.room_type_id, b);
  await M.log(c, { org: me, branch: r.branch_id, subject: 'room', id: r.room_type_id, action: 'nights', detail: { name: r.name, from: str(b.from), to: str(b.to) || str(b.from), nights: n, ...(b.blocked === undefined ? {} : { blocked: Number(b.blocked) }), ...(b.price === undefined ? {} : { price: str(b.price) || null }) }, actor: x.actor }); return { changed: n, ...(await calendar(c, r.branch_id, ...readCal(b.view || {}))) };
}));

// ------------------------------------------------------------------ การจอง
const bookingOf = async (c, me, x, id, lock) => (isUuid(id) ? (await c.query(`SELECT * FROM market.booking WHERE booking_id = $1 AND org_id = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) ${lock ? 'FOR UPDATE' : ''}`, [id, me, x.branches])).rows[0] : null) || fail(404, 'booking_not_found');
const out = async (c, b, x) => { const v = await K.view(c, b, 'seller'); if (x.branches) delete v.fee; return v; };
router.get('/bookings', read(async (c, me, x, req) => {
  const tab = K.TABS('seller')[str(req.query.tab)]; const place = str(req.query.place) || null; if (place && !isUuid(place)) bad('place'); const q = str(req.query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&'); const page = Math.min(Math.max(Number.parseInt(req.query.page, 10) || 1, 1), 1000);
  const rows = (await c.query(`SELECT ${K.LIST_COLS}, ${K.TODO.seller} AS todo, count(*) OVER ()::int AS n FROM ${K.LIST_FROM} WHERE b.org_id = $1 AND ($2::uuid[] IS NULL OR b.branch_id = ANY($2::uuid[])) AND ($3::uuid IS NULL OR b.branch_id = $3) AND ($4 = '' OR b.booking_no ILIKE '%' || $4 || '%' OR b.guest_name ILIKE '%' || $4 || '%' OR b.buyer_name ILIKE '%' || $4 || '%') AND ($6::text IS NULL OR b.kind = $6) ${tab ? `AND ${tab}` : ''}
     ORDER BY ${K.TODO.seller} DESC, CASE WHEN b.status IN ('held', 'confirmed', 'in_service') THEN b.start_on END, b.created_at DESC, b.booking_no DESC LIMIT 30 OFFSET $5`, [me, x.branches, place, q, (page - 1) * 30, kindOf(req)])).rows;
  await logAccess(c, 'read', 'market.booking', null); return { bookings: rows.map(({ n: _n, ...r }) => ({ ...r, province: TH_PROVINCE_NAME[r.province_code] })), total: rows.length ? rows[0].n : 0, page, size: 30 };
}));
router.get('/bookings/:id', read(async (c, me, x, req) => { const b = await bookingOf(c, me, x, req.params.id); await logAccess(c, 'read', 'market.booking', b.booking_id); return out(c, b, x); }));
router.post('/bookings/:id/changes/plan', read(async (c, me, x, req) => K.plan(c, await bookingOf(c, me, x, req.params.id), 'seller', req.body || {})));
const act = (path, fn) => router.post(`/bookings/:id${path}`, write(async (c, me, x, req, b) => {
  const k = await bookingOf(c, me, x, req.params.id, true); const files = [{ type: 'organization', id: me }, ...(req.actingStaff ? [{ type: 'organization_member', id: req.actingStaff.memberId }] : [])]; await fn(c, k, req, b, x.actor, files); return out(c, k, x);
}));
act('/approve', (c, k, req, b, a) => K.approve(c, k, a));
act('/cancel', (c, k, req, b, a) => K.cancel(c, k, 'seller', b, a));
act('/begin', async (c, k, req, b, a, f) => { const id = await K.begin(c, k, b, a); await K.attach(c, k, 'start', id, b.file_ids, f); });
act('/finish', async (c, k, req, b, a, f) => { const id = await K.finish(c, k, b, a); await K.attach(c, k, 'finish', id, b.file_ids, f); });
act('/agree', () => fail(403, 'not_your_request')); // ผู้เช่าเป็นผู้ยืนยันสภาพรถเท่านั้น
act('/no-show', (c, k, req, b, a) => K.noShow(c, k, b, a));
act('/changes', (c, k, req, b, a) => K.ask(c, k, 'seller', b, a));
for (const v of ['accept', 'decline', 'withdraw']) act(`/changes/:h/${v}`, (c, k, req, b, a) => K.answer(c, k, 'seller', req.params.h, v, b, a));
act('/payments', async (c, k, req, b, a, f) => {
  // พนักงานต้อนรับรับเงินสดหน้าเคาน์เตอร์ได้ แต่เงินโอนและการคืนเงินให้ผู้จัดการหรือเจ้าของบันทึก
  if (req.actingStaff && req.actingStaff.roleCode === 'market.desk' && (str(b.kind) === 'refund' || str(b.method) !== 'cash')) fail(403, 'staff_permission_denied'); const id = await K.pay(c, k, 'seller', b, a); await K.attach(c, k, 'payment', id, b.file_ids, f);
});
for (const v of ['confirm', 'reject']) act(`/payments/:p/${v}`, (c, k, req, b, a) => K.decide(c, k, 'seller', req.params.p, v === 'confirm', b, a));
act('/cases', async (c, k, req, b, a, f) => { const id = await K.openCase(c, k, 'seller', b, a); await K.attach(c, k, 'case', id, b.file_ids, f); });
for (const v of ['accept', 'decline', 'withdraw', 'escalate']) act(`/cases/:k/${v}`, (c, k, req, b, a) => K.answerCase(c, k, 'seller', req.params.k, v, b, a));
router.get('/bookings/:id/files/:file', async (req, res, next) => {
  try { const f = await db(req, async (c, me, x) => K.fileOf(c, await bookingOf(c, me, x, req.params.id), req.params.file)); return S.sendFile(res, f, await objectStorage.readFile(f.storage_path)); } catch (e) { return e && e.body ? res.status(e.status).json(e.body) : next(e); }
});

require('../lib/marketTeam').mount(router, { kind: ['stay', 'rental'], roles: SS.ROLES, needOwner, read, write });
require('../lib/marketMoney').mount(router, { needOwner, read, write });

router.get('/log', read(async (c, me, x, req) => { needOwner(req); return { log: (await c.query(`SELECT l.log_id, l.subject, l.action, l.detail, l.created_at, b.name AS place_name, m.full_name FROM market.log l LEFT JOIN market.branch b ON b.branch_id = l.branch_id LEFT JOIN identity.organization_member m ON l.actor = 'staff:' || m.member_id::text WHERE l.org_id = $1 AND (l.subject IN ('place', 'room', 'booking', 'account', 'car', 'car_type') OR (l.subject = 'staff')) ORDER BY l.log_id DESC LIMIT 200`, [me])).rows }; }));
module.exports = Object.assign(router, { readRules });
