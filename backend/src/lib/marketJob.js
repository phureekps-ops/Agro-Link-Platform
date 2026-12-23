/**
 * งานช่าง ช่วง 7 (grant_market_appliance_mk7.sql) — ติดตั้งและซ่อมตามประกัน แยกสถานะจากการส่งของ
 *   make()       คำสั่งซื้อยืนยันแล้ว → งานติดตั้งของบรรทัดที่ผู้ซื้อเลือก (เกิน 8 ชั่วโมงแบ่งเป็นหลายงาน)
 *   board()/book()  เวลาว่างจากทีมช่างที่มีทักษะและรับพื้นที่นั้น เผื่อเดินทาง · เวลาซ้อนฐานข้อมูลปฏิเสธเอง
 *   start → ask (ค่าใช้จ่ายเพิ่ม งานพักรอผู้ซื้อ) → submit (รูปก่อนและหลัง ผลทดสอบ เลขเครื่อง) → accept | rework · stop/resume · cancel
 *   ค่าติดตั้งและค่าใช้จ่ายเพิ่มที่ตกลงแล้ว เข้ายอดชำระเมื่อ accept เท่านั้น · ประกันเริ่มนับเมื่อ accept (lib/marketUnit.js)
 *   ช่างใช้ลิงก์ส่วนตัว (/market-tech) เห็นเฉพาะงานของตน อนุมัติเงินหรือปิดเรื่องไม่ได้
 * ลำดับการล็อก: คำสั่งซื้อ → งานช่าง
 */
const crypto = require('crypto');
const M = require('./marketCore');
const WP = require('./workProof');
const { TH_PROVINCE_NAME } = require('./thProvinces');

const { fail, bad, str, num, text, isUuid } = M;
const sale = () => require('./marketSale'); // eslint-disable-line global-require
const units = () => require('./marketUnit'); // eslint-disable-line global-require
const SKILLS = { aircon: 'แอร์', cooling: 'ตู้เย็นและตู้แช่', washer: 'เครื่องซักผ้า', electric: 'ไฟฟ้าทั่วไป', pump: 'ปั๊มน้ำและประปา', tv: 'ทีวีและจานรับสัญญาณ' };
const HOLDS = ['booked', 'working', 'hold']; const DONE = ['accepted', 'cancelled']; const MAX_MIN = 480; const DAYS = 14;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/; const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)); const hhmm = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
const at = (day, t) => new Date(`${day}T${t}:00+07:00`); const plus = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10); const dow = (day) => new Date(`${day}T00:00:00Z`).getUTCDay();
const thTime = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const hashOf = (t) => crypto.createHash('sha256').update(t).digest('hex');

// ------------------------------------------------------------------ ทีมช่าง
const TECH = `SELECT t.tech_id, t.name, t.phone, t.skills, t.provinces, t.travel_min, t.work_days, to_char(t.work_from, 'HH24:MI') AS work_from, to_char(t.work_to, 'HH24:MI') AS work_to, t.active, t.link_at, ARRAY(SELECT to_char(f.day, 'YYYY-MM-DD') FROM market.tech_off f WHERE f.tech_id = t.tech_id AND f.day >= (now() AT TIME ZONE 'Asia/Bangkok')::date ORDER BY f.day) AS off FROM market.tech t`;
const techs = async (c, org) => (await c.query(`${TECH} WHERE t.org_id = $1 ORDER BY t.active DESC, t.name`, [org])).rows;
const techOf = async (c, org, id) => (isUuid(id) ? (await c.query('SELECT * FROM market.tech WHERE tech_id = $1 AND org_id = $2 FOR UPDATE', [id, org])).rows[0] : null) || fail(404, 'tech_not_found');
async function saveTech(c, org, id, b, actor) {
  const skills = Array.isArray(b.skills) ? [...new Set(b.skills.map(str))] : []; if (!skills.length || skills.some((k) => !SKILLS[k])) bad('skills'); const pv = Array.isArray(b.provinces) ? [...new Set(b.provinces.map(str))] : []; if (!pv.length || pv.some((p) => !TH_PROVINCE_NAME[p])) bad('provinces'); const days = Array.isArray(b.work_days) ? [...new Set(b.work_days.map(Number))].sort() : []; if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) bad('work_days');
  const phone = str(b.phone).replace(/[\s-]/g, ''); if (!/^\+?[0-9]{9,12}$/.test(phone)) bad('phone'); const from = str(b.work_from); const to = str(b.work_to); if (!HHMM.test(from)) bad('work_from'); if (!HHMM.test(to) || to <= from) bad('work_to'); const off = Array.isArray(b.off) ? [...new Set(b.off.map(str))] : []; if (off.length > 100 || off.some((d) => !M.isDate(d))) bad('off');
  const v = [text(b.name, 'name', 2, 120), phone, skills, pv, num(b.travel_min ?? 30, 'travel_min', { dp: 0, max: 240 }), days, from, to, b.active !== false]; let t = id;
  if (id) { const old = await techOf(c, org, id); if (!v[8] && (await c.query(`SELECT 1 FROM market.job WHERE tech_id = $1 AND status = ANY($2)`, [id, HOLDS])).rowCount) fail(409, 'tech_has_jobs', { name: old.name }); await c.query('UPDATE market.tech SET name = $2, phone = $3, skills = $4, provinces = $5, travel_min = $6, work_days = $7, work_from = $8, work_to = $9, active = $10, updated_at = now() WHERE tech_id = $1', [id, ...v]); if (!v[8]) await c.query('UPDATE market.tech SET link_hash = NULL, link_at = NULL WHERE tech_id = $1', [id]); } else { if ((await c.query('SELECT count(*)::int AS n FROM market.tech WHERE org_id = $1', [org])).rows[0].n >= 100) fail(409, 'team_limit', { max: 100 }); t = (await c.query('INSERT INTO market.tech (org_id, name, phone, skills, provinces, travel_min, work_days, work_from, work_to, active) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING tech_id', [org, ...v])).rows[0].tech_id; }
  await c.query('DELETE FROM market.tech_off WHERE tech_id = $1', [t]); if (off.length) await c.query('INSERT INTO market.tech_off (tech_id, day) SELECT $1, unnest($2::date[])', [t, off]); await M.log(c, { org, subject: 'tech', id: t, action: id ? 'updated' : 'added', detail: { name: v[0] }, actor }); return t;
}
/** ลิงก์งานของช่าง: ออกใหม่แทนลิงก์เดิม · เก็บเฉพาะค่าแฮช */
async function newLink(c, org, id, actor) { const t = await techOf(c, org, id); if (!t.active) fail(409, 'tech_inactive'); const token = `mt_${crypto.randomBytes(32).toString('base64url')}`; await c.query('UPDATE market.tech SET link_hash = $2, link_at = now() WHERE tech_id = $1', [id, hashOf(token)]); await M.log(c, { org, subject: 'tech', id, action: 'link', detail: { name: t.name }, actor }); return token; }
const byToken = async (c, token) => (/^mt_[A-Za-z0-9_-]{43}$/.test(token) ? (await c.query('SELECT * FROM market.tech WHERE link_hash = $1 AND active', [hashOf(token)])).rows[0] : null) || fail(401, 'invalid_tech_link');
/** ร้านมีช่างรับงานแบบนี้ในจังหวัดนี้หรือไม่ */
const covers = async (c, org, skill, province) => (await c.query('SELECT 1 FROM market.tech WHERE org_id = $1 AND active AND $2 = ANY(skills) AND $3 = ANY(provinces) LIMIT 1', [org, skill, province])).rowCount > 0;

// ------------------------------------------------------------------ สร้างงาน
async function make(c, s) {
  for (const l of (await c.query('SELECT line_id, service, (qty - dropped_qty)::int AS qty FROM market.sale_line WHERE sale_id = $1 AND service IS NOT NULL ORDER BY name', [s.sale_id])).rows) {
    /* eslint-disable no-await-in-loop */
    if ((await c.query('SELECT 1 FROM market.job WHERE line_id = $1 LIMIT 1', [l.line_id])).rowCount) continue; // eslint-disable-line no-continue
    const per = Math.max(1, Math.floor(MAX_MIN / l.service.minutes)); for (let left = l.qty; left > 0; left -= per) { const n = Math.min(left, per); await c.query(`INSERT INTO market.job (org_id, sale_id, line_id, kind, skill, qty, minutes, fee, incl) VALUES ($1, $2, $3, 'install', $4, $5, $6, $7, $8)`, [s.seller_org_id, s.sale_id, l.line_id, l.service.skill, n, l.service.minutes * n, Math.round(l.service.fee * n * 100) / 100, l.service.incl]); }
    /* eslint-enable no-await-in-loop */
  }
}
async function repair(c, s, k, u, b) {
  const line = (await c.query('SELECT service FROM market.sale_line WHERE line_id = $1', [u.line_id])).rows[0]; const skill = str(b.skill) || (line.service || {}).skill || ((await c.query('SELECT service FROM market.product WHERE product_id = $1', [u.product_id])).rows[0].service || {}).skill || ''; if (!SKILLS[skill]) bad('skill'); if (!s.deliver_to) fail(409, 'no_address'); if (!await covers(c, s.seller_org_id, skill, s.deliver_to.province_code)) fail(409, 'no_tech_here', { skill: SKILLS[skill], province: s.deliver_to.province });
  await c.query(`INSERT INTO market.job (org_id, sale_id, line_id, claim_id, kind, skill, qty, minutes, fee, unit_ids) VALUES ($1, $2, $3, $4, 'repair', $5, 1, $6, 0, $7)`, [s.seller_org_id, s.sale_id, u.line_id, k.claim_id, skill, num(b.minutes ?? 120, 'minutes', { dp: 0, min: 15, max: 720 }), [u.unit_id]]);
}
async function dropRepair(c, s, k, actor) { for (const j of (await c.query(`SELECT * FROM market.job WHERE claim_id = $1 AND status <> ALL($2) FOR UPDATE`, [k.claim_id, DONE])).rows) await cancel(c, s, j, 'seller', 'ส่งเรื่องให้ทีมงานพิจารณา', actor, { quiet: true }); } // eslint-disable-line no-await-in-loop
/** จำนวนเครื่องลดลง (ไม่ส่ง · คืน · ยกเลิก): ลดหรือยกเลิกงานติดตั้งที่ยังไม่เริ่ม */
async function fit(c, s) {
  const rows = (await c.query(`SELECT l.line_id, (l.qty - l.dropped_qty - l.returned_qty)::int - (SELECT count(*)::int FROM market.unit u WHERE u.line_id = l.line_id AND u.status = 'owned' AND EXISTS (SELECT 1 FROM market.job a WHERE a.line_id = l.line_id AND a.kind = 'install' AND a.status = 'accepted' AND u.unit_id = ANY(a.unit_ids))) AS keep, COALESCE((SELECT sum(j.qty) FROM market.job j WHERE j.line_id = l.line_id AND j.kind = 'install' AND j.status NOT IN ('accepted', 'cancelled')), 0)::int AS jobs FROM market.sale_line l WHERE l.sale_id = $1 AND l.service IS NOT NULL`, [s.sale_id])).rows;
  /* eslint-disable no-await-in-loop */
  for (const l of rows) { let over = l.jobs - l.keep; if (over <= 0) continue; for (const j of (await c.query(`SELECT * FROM market.job WHERE line_id = $1 AND kind = 'install' AND status IN ('waiting', 'booked', 'rework', 'hold', 'working', 'review') ORDER BY array_position(ARRAY['waiting', 'rework', 'booked', 'hold', 'working', 'review'], status), created_at DESC FOR UPDATE`, [l.line_id])).rows) { if (over <= 0) break; if (j.qty <= over) { over -= j.qty; await cancel(c, s, j, 'seller', 'จำนวนเครื่องในคำสั่งซื้อลดลง', 'system', { quiet: true }); } else { await c.query('UPDATE market.job SET qty = qty - $2::int, fee = round(fee * (qty - $2::int) / qty, 2), updated_at = now() WHERE job_id = $1', [j.job_id, over]); over = 0; } } } // eslint-disable-line no-continue
  /* eslint-enable no-await-in-loop */
}

// ------------------------------------------------------------------ เวลาว่างและการนัด
const jobOf = async (c, s, id) => (isUuid(id) ? (await c.query('SELECT * FROM market.job WHERE job_id = $1 AND sale_id = $2 FOR UPDATE', [id, s.sale_id])).rows[0] : null) || fail(404, 'job_not_found');
const need = (j, ...st) => { if (!st.includes(j.status)) fail(409, 'job_status', { status: j.status }); };
/** ช่างที่ทำงานนี้ได้ พร้อมช่วงที่ไม่ว่าง */
async function pool(c, j, s, from, to, only = null) {
  const pv = s.deliver_to && s.deliver_to.province_code; const list = (await c.query(`${TECH} WHERE t.org_id = $1 AND t.active AND $2 = ANY(t.skills) AND $3 = ANY(t.provinces) AND ($4::uuid IS NULL OR t.tech_id = $4) ORDER BY t.name`, [j.org_id, j.skill, pv, only])).rows;
  const taken = (await c.query(`SELECT tech_id, lower(busy) AS a, upper(busy) AS b, starts_at FROM market.job WHERE tech_id = ANY($1::uuid[]) AND status = ANY($2) AND busy && tstzrange($3, $4) AND job_id <> $5`, [list.map((t) => t.tech_id), HOLDS, from, to, j.job_id])).rows; return list.map((t) => ({ ...t, taken: taken.filter((x) => x.tech_id === t.tech_id) }));
}
const free = (t, a, minutes) => { const b = new Date(+a + (minutes + t.travel_min) * 60e3); return !t.taken.some((x) => x.a < b && x.b > a); };
/** เวลาเริ่มของช่างในวันนั้น ทุก 1 ชั่วโมงจากเวลาเริ่มงาน และจบไม่เกินเวลาเลิกงาน (งานยาวกว่าวันทำงานเริ่มได้ตอนเช้าเท่านั้น) */
const starts = (t, minutes) => { const a = mins(t.work_from); const z = mins(t.work_to); const out = []; for (let x = a; x === a || x + minutes <= z; x += 60) out.push(x); return out; };
const works = (t, day) => t.work_days.includes(dow(day)) && !t.off.includes(day);
async function board(c, s, j, { side = 'buyer', techId = null, days = DAYS } = {}) {
  const S = sale(); const first = S.today(); const list = await pool(c, j, s, at(first, '00:00'), at(plus(first, days + 1), '00:00'), techId); const soon = Date.now() + (side === 'seller' ? 0 : 2 * 3600e3); const out = [];
  for (let i = 0; i <= days; i += 1) { const day = plus(first, i); const by = new Map(); for (const t of list) if (works(t, day)) for (const m of starts(t, j.minutes)) { const a = at(day, hhmm(m)); if (+a >= soon && free(t, a, j.minutes)) by.set(hhmm(m), (by.get(hhmm(m)) || 0) + 1); } if (by.size) out.push({ date: day, label: `วัน${require('./marketPlan').thDay(day)}`, times: [...by].sort().map(([time, n]) => ({ time, techs: n })) }); } // eslint-disable-line global-require
  return { job_id: j.job_id, minutes: j.minutes, days: out, techs: side === 'seller' ? list.map((t) => ({ tech_id: t.tech_id, name: t.name, phone: t.phone })) : undefined, no_team: !list.length };
}
/** นัดหรือเลื่อนนัด · ผู้ซื้อเลือกจากเวลาว่าง ระบบจัดช่างที่งานน้อยที่สุดของวันนั้น · ร้านระบุช่างและเวลานอกตารางได้ แต่เวลาซ้อนไม่ได้ */
async function book(c, s, j, side, b, actor) {
  need(j, 'waiting', 'booked', 'hold', 'rework'); if (j.status === 'hold' && j.hold_why === 'extra') fail(409, 'extra_waiting'); const S = sale(); const day = str(b.date); const time = str(b.time); if (!M.isDate(day)) bad('job_date'); if (!HHMM.test(time)) bad('job_time'); const a = at(day, time); if (+a > Date.now() + 90 * 864e5) bad('job_date'); if (+a < Date.now() + (side === 'buyer' ? 2 * 3600e3 : -5 * 60e3)) fail(409, 'job_too_soon'); if (side === 'buyer' && j.status === 'booked' && j.starts_at - Date.now() < 2 * 3600e3) fail(409, 'job_too_soon');
  const pick = side === 'seller' && str(b.tech_id) ? str(b.tech_id) : null; if (pick) await techOf(c, j.org_id, pick); let list = await pool(c, j, s, at(day, '00:00'), at(plus(day, 1), '23:59'), pick); if (!list.length) fail(409, 'no_tech_here', { skill: SKILLS[j.skill], province: s.deliver_to && s.deliver_to.province });
  if (!pick) list = list.filter((t) => works(t, day) && starts(t, j.minutes).includes(mins(time))); list = list.filter((t) => free(t, a, j.minutes)).sort((x, y) => x.taken.filter((z) => +z.starts_at >= +at(day, '00:00') && +z.starts_at < +at(plus(day, 1), '00:00')).length - y.taken.filter((z) => +z.starts_at >= +at(day, '00:00') && +z.starts_at < +at(plus(day, 1), '00:00')).length); const e = new Date(+a + j.minutes * 60e3); const was = j.starts_at;
  for (const t of list) {
    await c.query('SAVEPOINT book'); // eslint-disable-line no-await-in-loop
    try { await c.query(`UPDATE market.job SET status = 'booked', tech_id = $2, starts_at = $3, ends_at = $4, busy = tstzrange($3, $5), started_at = NULL, hold_why = NULL, hold_note = NULL, updated_at = now() WHERE job_id = $1`, [j.job_id, t.tech_id, a, e, new Date(+e + t.travel_min * 60e3)]); } catch (x) { if (x.code !== '23P01') throw x; await c.query('ROLLBACK TO SAVEPOINT book'); continue; } // eslint-disable-line no-await-in-loop, no-continue
    await S.bump(c, s); await S.say(c, s, was && j.status !== 'rework' ? 'job_moved' : 'job_booked', actor, { reason: `${j.job_no} ${thTime(a)}` }); await S.notify(c, s, side === 'buyer' ? 'seller' : 'buyer', was ? 'เปลี่ยนเวลานัดช่าง' : 'นัดช่างแล้ว', `${s.sale_no} ${thTime(a)} ช่าง${t.name}`); return; // eslint-disable-line no-await-in-loop
  }
  fail(409, 'tech_busy', { date: day, time });
}

// ------------------------------------------------------------------ ทำงาน
const step = (c, j, set, args = []) => c.query(`UPDATE market.job SET updated_at = now(), ${set} WHERE job_id = $1`, [j.job_id, ...args]);
const told = async (c, s, j, action, actor, reason, title, body) => { const S = sale(); await S.bump(c, s); await S.say(c, s, action, actor, { reason: `${j.job_no}${reason ? ` ${reason}` : ''}`.slice(0, 300) }); if (title) await S.notify(c, s, 'buyer', title, `${s.sale_no} ${body || j.job_no}`.slice(0, 480)); };
async function start(c, s, j, actor) {
  if (j.status === 'working') return; need(j, 'booked'); if (j.kind === 'install' && (await c.query(`SELECT count(*)::int AS n FROM market.unit WHERE line_id = $1 AND status IN ('sent', 'owned')`, [j.line_id])).rows[0].n < j.qty) fail(409, 'goods_not_there'); if (j.starts_at - Date.now() > 12 * 3600e3) fail(409, 'job_not_today', { starts_at: j.starts_at });
  await step(c, j, `status = 'working', started_at = now()`); await told(c, s, j, 'job_started', actor, '', 'ช่างเริ่มงานแล้ว');
}
/** ค่าใช้จ่ายเพิ่ม: งานพักจนผู้ซื้อตอบ · ตกลงแล้วทำต่อได้ ไม่ตกลงร้านเลือกทำเท่าเดิม นัดใหม่ หรือยกเลิกงาน */
async function ask(c, s, j, b, actor) {
  if (!(j.status === 'hold' && j.hold_why === 'extra')) need(j, 'booked', 'working', 'hold'); if (j.kind === 'repair' && j.fee > 0) bad('kind'); if ((await c.query(`SELECT count(*)::int AS n FROM market.sale_extra WHERE job_id = $1 AND status = 'open'`, [j.job_id])).rows[0].n >= 5) fail(409, 'extra_limit', { max: 5 });
  const what = text(b.label, 'label', 2, 70); const qty = num(b.qty ?? 1, 'qty', { above: true }); const unit = text(b.unit, 'unit', 0, 20); const price = num(b.unit_price, 'unit_price', { above: true, dp: 2, max: 1e7 }); const reason = text(b.reason, 'reason', 3, 500); const amount = Math.round(qty * price * 100) / 100; const label = `${what} ${qty.toLocaleString('th-TH')}${unit ? ` ${unit}` : ''} (@ ${price.toLocaleString('th-TH')})`.slice(0, 120);
  await c.query(`INSERT INTO market.sale_extra (sale_id, kind, label, reason, amount, qty, job_id, created_by) VALUES ($1, 'extra', $2, $3, $4, $5, $6, $7)`, [s.sale_id, label, reason, amount, qty, j.job_id, actor]); await step(c, j, `status = 'hold', hold_why = 'extra', hold_note = NULL`); await told(c, s, j, 'extra_asked', actor, label, 'ช่างขอเก็บค่าใช้จ่ายเพิ่ม รอคุณยืนยัน', `${label} รวม ${amount.toLocaleString('th-TH')} บาท — ${reason}`);
}
/** ผลตอบค่าใช้จ่ายเพิ่ม (เรียกจาก marketLoad.decide) */
async function extraDone(c, x, to) {
  const j = (await c.query('SELECT * FROM market.job WHERE job_id = $1 FOR UPDATE', [x.job_id])).rows[0]; if (j.status !== 'hold') return; if (to === 'declined') { await step(c, j, `hold_why = 'declined'`); return; } if (j.hold_why !== 'extra' || (await c.query(`SELECT 1 FROM market.sale_extra WHERE job_id = $1 AND status = 'open'`, [j.job_id])).rowCount) return;
  await step(c, j, `status = CASE WHEN started_at IS NULL THEN 'booked' ELSE 'working' END, hold_why = NULL`);
}
async function stop(c, s, j, b, actor) { need(j, 'booked', 'working'); const why = text(b.reason, 'reason', 3, 300); await step(c, j, `status = 'hold', hold_why = 'stopped', hold_note = $2`, [why]); await told(c, s, j, 'job_stopped', actor, why, 'งานช่างพักไว้ก่อน', `${j.job_no} — ${why}`); }
async function resume(c, s, j, actor) { need(j, 'hold'); if (j.hold_why === 'extra') fail(409, 'extra_waiting'); await step(c, j, `status = CASE WHEN started_at IS NULL THEN 'booked' ELSE 'working' END, hold_why = NULL, hold_note = NULL`); await told(c, s, j, 'job_resumed', actor); }
const STAGE = { before: 'market_job_before', after: 'market_job_after' };
async function photo(c, j, b, by) { need(j, 'booked', 'working', 'hold'); const kind = STAGE[str(b.stage)]; if (!kind) bad('stage'); const n = (await c.query('SELECT count(*)::int AS n FROM logistics.work_file WHERE owner_kind = $1 AND owner_id = $2', [kind, j.job_id])).rows[0].n; const f = WP.readFiles(b.files); if (!f.length) bad('files'); if (n + f.length > 20) fail(409, 'too_many_files', { max: 20 }); await WP.saveFiles(c, kind, j.job_id, f, by); }
/** เครื่องที่งานนี้ติดตั้งได้: ถึงมือผู้ซื้อแล้ว และยังไม่อยู่ในงานอื่นที่ส่งตรวจหรือตรวจรับแล้ว */
const candidates = async (c, j) => (await c.query(`SELECT u.unit_id, u.serial_no, u.status FROM market.unit u WHERE u.line_id = $1 AND u.status IN ('sent', 'owned') AND NOT EXISTS (SELECT 1 FROM market.job z WHERE z.line_id = u.line_id AND z.kind = 'install' AND z.job_id <> $2 AND z.status IN ('review', 'accepted') AND u.unit_id = ANY(z.unit_ids)) ORDER BY u.serial_no`, [j.line_id, j.job_id])).rows;
async function submit(c, s, j, b, actor) {
  if (j.status === 'review') return; need(j, 'working'); const note = text(b.test_note, 'test_note', 3, 500); let ids = j.unit_ids;
  if (j.kind === 'install') { const can = await candidates(c, j); ids = Array.isArray(b.unit_ids) ? [...new Set(b.unit_ids.map(str))] : []; if (!ids.length && can.length === j.qty) ids = can.map((u) => u.unit_id); if (ids.length !== j.qty || ids.some((i) => !can.some((u) => u.unit_id === i))) fail(400, 'job_units_required', { need: j.qty }); }
  for (const [stage, kind] of Object.entries(STAGE)) if (!(await c.query(`SELECT 1 FROM logistics.work_file WHERE owner_kind = $1 AND owner_id = $2 AND created_at >= $3 LIMIT 1`, [kind, j.job_id, stage === 'after' ? j.started_at : new Date(0)])).rowCount) fail(409, 'photo_required', { stage }); // eslint-disable-line no-await-in-loop
  await step(c, j, `status = 'review', test_note = $2, unit_ids = $3, submitted_at = now()`, [note, ids]); await told(c, s, j, 'job_submitted', actor, '', 'งานช่างเสร็จแล้ว รอคุณตรวจรับ', `${j.job_no} — ${note}`);
}
/** ตรวจรับงาน: ค่าติดตั้งและค่าใช้จ่ายเพิ่มที่ตกลงแล้วเข้ายอดชำระ ประกันเริ่มนับ */
async function accept(c, s, j, side, actor) {
  const S = sale(); if (j.status === 'accepted') return; need(j, 'review'); if (side === 'seller') { const st = await S.setting(c); if (Date.now() - j.submitted_at < st.accept_days * 864e5) fail(409, 'too_early', { days: st.accept_days }); }
  if (j.kind === 'install' && (await c.query(`SELECT 1 FROM market.unit WHERE unit_id = ANY($1::uuid[]) AND status = 'sent'`, [j.unit_ids])).rowCount) fail(409, 'receive_first'); const extras = (await c.query(`SELECT * FROM market.sale_extra WHERE job_id = $1 AND status = 'accepted'`, [j.job_id])).rows;
  if (Number(j.fee) > 0) await c.query(`INSERT INTO market.sale_charge (sale_id, kind, label, amount, job_id) VALUES ($1, 'install', $2, $3, $4) ON CONFLICT DO NOTHING`, [s.sale_id, `ค่าติดตั้ง ${j.job_no}`, j.fee, j.job_id]); for (const x of extras) await c.query(`INSERT INTO market.sale_charge (sale_id, kind, label, amount, job_id) VALUES ($1, 'extra', $2, $3, $4)`, [s.sale_id, x.label, x.amount, j.job_id]); // eslint-disable-line no-await-in-loop
  await step(c, j, `status = 'accepted', accepted_at = now(), accepted_by = $2`, [side]); await c.query(`UPDATE market.sale_extra SET status = 'withdrawn', decided_at = now(), decided_by = 'system' WHERE job_id = $1 AND status = 'open'`, [j.job_id]);
  if (j.kind === 'install') { const line = (await c.query('SELECT service FROM market.sale_line WHERE line_id = $1', [j.line_id])).rows[0]; await units().installed(c, s, j.unit_ids, line, (await c.query('SELECT org_name FROM identity.organization WHERE org_id = $1', [s.seller_org_id])).rows[0].org_name); }
  await S.bump(c, s); await S.say(c, s, 'job_accepted', actor, { reason: j.job_no }); await S.notify(c, s, side === 'buyer' ? 'seller' : 'buyer', side === 'buyer' ? 'ผู้ซื้อตรวจรับงานช่างแล้ว' : 'ร้านปิดงานช่างแล้ว', `${s.sale_no} ${j.job_no}`);
  if (j.claim_id) { const k = (await c.query('SELECT * FROM market.claim WHERE claim_id = $1 FOR UPDATE', [j.claim_id])).rows[0]; if (k.status === 'approved') await units().close(c, s, k, actor); } await S.settle(c, s, actor);
}
async function rework(c, s, j, b, actor) { need(j, 'review'); const why = text(b.reason, 'reason', 3, 500); await step(c, j, `status = 'rework', reworks = reworks + 1, rework_note = $2, tech_id = NULL, starts_at = NULL, ends_at = NULL, busy = NULL, started_at = NULL, submitted_at = NULL`, [why]); const S = sale(); await S.bump(c, s); await S.say(c, s, 'job_rework', actor, { reason: `${j.job_no} ${why}`.slice(0, 300) }); await S.notify(c, s, 'seller', 'ผู้ซื้อขอให้แก้งานช่าง', `${s.sale_no} ${j.job_no} — ${why}`); }
/** ยกเลิกงาน: ไม่คิดค่าติดตั้งและค่าใช้จ่ายเพิ่มของงานนี้ · งานซ่อมตามเคลมยกเลิกได้ผ่านเรื่องเคลมเท่านั้น */
async function cancel(c, s, j, side, reason, actor, { quiet = false } = {}) {
  if (j.status === 'cancelled') return; if (!quiet) { if (j.kind === 'repair') fail(409, 'job_of_claim'); if (side === 'buyer') need(j, 'waiting', 'booked', 'hold', 'rework'); else need(j, 'waiting', 'booked', 'hold', 'rework', 'working'); }
  await step(c, j, `status = 'cancelled', hold_why = NULL, closed_note = $2`, [reason]); await c.query(`UPDATE market.sale_extra SET status = 'withdrawn', decided_at = now(), decided_by = 'system' WHERE job_id = $1 AND status = 'open'`, [j.job_id]); const S = sale(); await S.say(c, s, 'job_cancelled', actor, { reason: `${j.job_no} ${reason}`.slice(0, 300) });
  if (!quiet) { await S.bump(c, s); await S.notify(c, s, side === 'buyer' ? 'seller' : 'buyer', side === 'buyer' ? 'ผู้ซื้อยกเลิกงานช่าง' : 'ร้านยกเลิกงานช่าง', `${s.sale_no} ${j.job_no} — ${reason}`); await S.settle(c, s, actor); }
}
const openJobs = async (c, s) => (await c.query(`SELECT 1 FROM market.job WHERE sale_id = $1 AND kind = 'install' AND status <> ALL($2) LIMIT 1`, [s.sale_id, DONE])).rowCount > 0;

// ------------------------------------------------------------------ มุมมอง
const JOB = `SELECT j.job_id, j.job_no, j.sale_id, j.line_id, j.claim_id, j.kind, j.skill, j.qty, j.minutes, j.fee::float8 AS fee, j.incl, j.status, j.starts_at, j.ends_at, j.started_at, j.hold_why, j.hold_note, j.test_note, j.unit_ids, j.submitted_at, j.reworks, j.rework_note, j.accepted_at, j.accepted_by, j.closed_note, t.tech_id, t.name AS tech_name, t.phone AS tech_phone, l.name AS item, l.brand, l.model, l.unit, s.sale_no, s.buyer_name, s.deliver_to, s.branch_id, k.claim_no, k.problem,
    COALESCE((SELECT json_agg(json_build_object('extra_id', x.extra_id, 'label', x.label, 'reason', x.reason, 'amount', x.amount, 'status', x.status) ORDER BY x.created_at) FROM market.sale_extra x WHERE x.job_id = j.job_id), '[]') AS extras,
    COALESCE((SELECT json_agg(u.serial_no ORDER BY u.serial_no) FROM market.unit u WHERE u.unit_id = ANY(j.unit_ids)), '[]') AS serials
  FROM market.job j JOIN market.sale s USING (sale_id) JOIN market.sale_line l ON l.line_id = j.line_id LEFT JOIN market.tech t ON t.tech_id = j.tech_id LEFT JOIN market.claim k ON k.claim_id = j.claim_id`;
async function withPhotos(c, rows) { const ids = rows.map((j) => j.job_id); const before = await WP.filesOf(c, STAGE.before, ids); const after = await WP.filesOf(c, STAGE.after, ids); return rows.map((j) => ({ ...j, skill_th: SKILLS[j.skill], before: before(j.job_id), after: after(j.job_id), due: Math.round((j.fee + j.extras.filter((x) => x.status === 'accepted').reduce((n, x) => n + x.amount, 0)) * 100) / 100 })); }
/** ส่วนในหน้าคำสั่งซื้อ */
async function ofSale(c, s, side, st) {
  const rows = await withPhotos(c, (await c.query(`${JOB} WHERE j.sale_id = $1 ORDER BY j.created_at, j.job_no`, [s.sale_id])).rows);
  return rows.map((j) => { const plan = ['waiting', 'booked', 'rework'].includes(j.status) || (j.status === 'hold' && j.hold_why !== 'extra'); return { ...j, deliver_to: undefined, buyer_name: undefined, can: side === 'buyer' ? { book: plan && !(j.status === 'booked' && new Date(j.starts_at) - Date.now() < 2 * 3600e3), accept: j.status === 'review', cancel: j.kind === 'install' && (plan || j.status === 'hold') } : side === 'seller' ? { ...workCan(j), book: plan, cancel: j.kind === 'install' && (plan || ['hold', 'working'].includes(j.status)), close: j.status === 'review' && Date.now() - j.submitted_at >= st.accept_days * 864e5 } : {} }; });
}
const workCan = (j) => ({ start: j.status === 'booked', ask: ['booked', 'working', 'hold'].includes(j.status), photo: ['booked', 'working', 'hold'].includes(j.status), submit: j.status === 'working', stop: ['booked', 'working'].includes(j.status), resume: j.status === 'hold' && j.hold_why !== 'extra' });
/** หน้าของช่าง: งานของตนตั้งแต่เมื่อวานถึงอีก 14 วัน · เห็นเบอร์ผู้ซื้อเฉพาะงานที่ยังไม่จบ */
async function forTech(c, t) {
  const rows = await withPhotos(c, (await c.query(`${JOB} WHERE j.tech_id = $1 AND (j.status IN ('booked', 'working', 'hold') OR (j.status IN ('review', 'accepted') AND j.submitted_at > now() - interval '2 days')) AND j.starts_at < now() + interval '14 days' ORDER BY (j.status IN ('review', 'accepted')), j.starts_at`, [t.tech_id])).rows); const out = [];
  for (const j of rows) { const live = HOLDS.includes(j.status); const d = j.deliver_to || {}; out.push({ ...j, buyer_name: undefined, sale_id: undefined, branch_id: undefined, unit_ids: undefined, deliver_to: undefined, place: live ? { name: d.name, address: d.address, province: d.province, lat: d.lat, lng: d.lng, contact_name: d.contact_name, contact_phone: d.contact_phone, note: d.note } : { province: d.province }, units: j.kind === 'install' && live ? await candidates(c, j) : [], can: workCan(j) }); } // eslint-disable-line no-await-in-loop
  return { name: t.name, jobs: out };
}
module.exports = { SKILLS, HOLDS, DONE, techs, techOf, saveTech, newLink, byToken, covers, make, repair, dropRepair, fit, jobOf, board, book, start, ask, extraDone, stop, resume, photo, candidates, submit, accept, rework, cancel, openJobs, ofSale, forTech, withPhotos, JOB, TECH };
