/**
 * มหาชัย ช่วง 2 (db/grant_queue_notice_mh2.sql) — ใช้คู่กับ lib/queueBill.js
 *   note()    เรียกในธุรกรรมเดียวกับเหตุการณ์ของใบ → เก็บว่าต้องแจ้งใคร · flush() ส่งทุก 15 วินาที
 *             ผู้รับ: LINE ที่กดรับแจ้งเตือนจากหน้าติดตาม (เฉพาะใบนั้น) และ LINE ของสมาชิกที่ยืนยันเบอร์เดียวกับในใบ · ผู้ส่งที่เป็นสมาชิก: ส่งถึงและส่งไม่ได้
 *             SMS: เฉพาะคิวที่ส่วนกลางเปิด ส่งครั้งเดียวตอนรถออก และเฉพาะเมื่อผู้รับไม่มี LINE
 *   watch     หน้าติดตามขอรหัส → ผู้รับส่งรหัสในแชท LINE OA → routes/line.js เรียก start()
 *   joined()  สมัครจาก QR หรือหน้าติดตามของคิว: บันทึกที่มาและตั้งเป็นคิวประจำ (เปลี่ยนเองได้) · ไม่เกี่ยวกับ CEO ที่ดูแลและส่วนแบ่ง
 * ไม่ได้ตั้ง LINE หรือ SMS ใน Render = ไม่เก็บและไม่ส่งทางนั้น อย่างอื่นทำงานเหมือนเดิม
 */
const crypto = require('crypto');
const M = require('./marketCore');
const A = require('./authn');
const LN = require('./dairyNotify');
const SMS = require('./sms');
const PP = require('./promptpay');

const { fail, bad, str, isUuid } = M; const DAY = 864e5;
const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, '');
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
let on = false;
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('logistics.queue_bill_notice') IS NOT NULL AS ok`)).rows[0].ok; return on; };

// ------------------------------------------------------------------ ใครต้องได้รับ
/** LINE ของบัญชีที่ยืนยันเบอร์นี้แล้วเท่านั้น (ไม่ใช้เบอร์ที่กรอกไว้เฉย ๆ) */
const lineOf = async (c, phone) => { const p = A.normalizePhone(phone); return p ? (await c.query(`SELECT DISTINCT l.value FROM authn.login_identity p JOIN authn.login_identity l ON l.subject_type = p.subject_type AND l.subject_id = p.subject_id AND l.kind = 'line' AND l.revoked_at IS NULL WHERE p.kind = 'phone' AND p.value = $1 AND p.revoked_at IS NULL LIMIT 5`, [p])).rows.map((r) => r.value) : []; };
async function note(c, b, event) {
  if (!b.trip_id || !(await ready(c))) return; const line = LN.lineConfigured(); const sms = event === 'out' && SMS.configured(); if (!line && !sms) return;
  const q = (await c.query('SELECT procurement.is_demo_org(q.owner_org_id) AS demo, a.sms FROM logistics.truck_queue q JOIN logistics.queue_bill_access a USING (queue_id) WHERE q.queue_id = $1', [b.queue_id])).rows[0]; if (!q || q.demo) return;
  const add = (side, channel, target) => c.query('INSERT INTO logistics.queue_bill_notice (bill_id, trip_id, event, side, channel, target) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING', [b.bill_id, b.trip_id, event, side, channel, target]);
  const to = line ? new Set([...(await c.query('SELECT line_user_id FROM logistics.queue_bill_watch WHERE bill_id = $1 AND stopped_at IS NULL', [b.bill_id])).rows.map((r) => r.line_user_id), ...await lineOf(c, b.receiver_phone)]) : new Set();
  for (const x of to) await add('receiver', 'line', x); // eslint-disable-line no-await-in-loop
  if (line && ['delivered', 'failed'].includes(event)) for (const x of await lineOf(c, b.sender_phone)) if (!to.has(x)) await add('sender', 'line', x); // eslint-disable-line no-await-in-loop
  const phone = A.normalizePhone(b.receiver_phone); if (!to.size && sms && q.sms && phone) await add('receiver', 'sms', phone);
}
/** จุดก่อนหน้าเสร็จแล้ว ใบถัดไปในเที่ยวเตรียมรับของ */
async function next(c, tripId) {
  if (!tripId || !(await ready(c))) return; const b = (await c.query(`SELECT * FROM logistics.queue_bill WHERE trip_id = $1 AND status = 'out' ORDER BY seq LIMIT 1`, [tripId])).rows[0]; if (b) await note(c, b, 'next');
}

// ------------------------------------------------------------------ ส่งข้อความ
/** ลิงก์ในข้อความ: คำนวณจากเลขข้อความ จึงได้ลิงก์เดิมเมื่อส่งซ้ำ และฐานข้อมูลเก็บเฉพาะค่าแฮชเหมือนลิงก์อื่น */
async function linkFor(c, n) {
  const token = crypto.createHmac('sha256', String(process.env.JWT_SECRET)).update(`queue-notice:${n.notice_id}`).digest().subarray(0, 24).toString('base64url'); const end = new Date(Math.min(Date.now() + 30 * DAY, n.delivered_at ? new Date(n.delivered_at).getTime() + 7 * DAY : Infinity));
  await c.query(`INSERT INTO logistics.queue_bill_link (bill_id, token_hash, via, expires_at, created_by) VALUES ($1, $2, $3, $4, 'system') ON CONFLICT (token_hash) DO NOTHING`, [n.bill_id, hash(token), n.channel, end]); return `${site()}/queue-track.html#t=${token}`;
}
const TITLE = { out: 'รถออกแล้ว', next: 'รถกำลังไปหาคุณ เตรียมรับของ', delivered: 'ส่งถึงแล้ว', failed: 'ยังส่งไม่ได้' };
function words(n, url) {
  const box = `${n.boxes} กล่อง`; const at = (v) => new Date(v).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  if (n.channel === 'sms') return `${n.queue_name}: ของ ${n.bill_no} ${box} รถออกแล้ว ดูรถที่ ${url}`;
  const out = [`${n.queue_name}: ${TITLE[n.event]}`, `ใบส่งของ ${n.bill_no} ${n.goods} ${box}`]; if (n.event === 'out' && n.due_to) out.push(`นัดส่งก่อน ${at(n.due_to)} น.`); if (n.event === 'delivered') out.push(`ผู้รับ ${n.delivered_to} ${n.boxes_delivered} จาก ${n.boxes} กล่อง`); if (n.event === 'failed') out.push(n.side === 'sender' ? `เหตุผล: ${n.problem}` : 'โทรหาคิวเพื่อนัดส่งใหม่');
  if (url) out.push(url); if (n.queue_phone) out.push(`โทรคิว ${n.queue_phone}`); return out.join('\n');
}
async function flush(c) {
  if (!(await ready(c))) return 0; if (!LN.lineConfigured() && !SMS.configured()) return 0;
  // จองรายการก่อนส่ง: ส่งไม่สำเร็จจะกลับมาอีกครั้งหลัง 1, 4, 16 นาที · ค้างเกิน 2 ชั่วโมงไม่ส่งย้อนหลัง
  const rows = (await c.query(`UPDATE logistics.queue_bill_notice n SET tries = n.tries + 1, next_at = now() + make_interval(mins => (4 ^ n.tries)::int) WHERE n.notice_id IN (SELECT notice_id FROM logistics.queue_bill_notice WHERE state = 'queued' AND next_at <= now() ORDER BY next_at LIMIT 50 FOR UPDATE SKIP LOCKED) RETURNING n.*, now() - n.created_at > interval '2 hours' AS stale`)).rows; let sent = 0;
  for (const r of rows) { /* eslint-disable no-await-in-loop */
    const n = { ...(await c.query(`SELECT b.bill_no, b.goods, b.boxes, b.due_to, b.delivered_to, b.boxes_delivered, b.delivered_at, b.problem, q.name AS queue_name, q.contact_phone AS queue_phone FROM logistics.queue_bill b JOIN logistics.truck_queue q USING (queue_id) WHERE b.bill_id = $1`, [r.bill_id])).rows[0], ...r }; let err = null; let last = false;
    if (r.stale) { err = 'stale'; last = true; } else {
      try { const text = words(n, n.side === 'receiver' ? await linkFor(c, n) : null); if (n.channel === 'sms') await SMS.send(n.target, text); else { const x = await LN.pushText(n.target, text, n.notice_id); if (!x.ok) { last = x.status >= 400 && x.status < 500 && x.status !== 429; throw new Error(x.error); } } } catch (e) { err = String((e && e.message) || e).slice(0, 200); }
    }
    if (!err) { sent += 1; await c.query(`UPDATE logistics.queue_bill_notice SET state = 'sent', done_at = now(), error = NULL WHERE notice_id = $1`, [r.notice_id]); await log(c, r.bill_id, 'notice', `${n.channel === 'sms' ? 'SMS' : 'LINE'} ${n.side === 'sender' ? 'ผู้ส่ง' : 'ผู้รับ'}: ${TITLE[n.event]}`); continue; } // eslint-disable-line no-continue
    const over = last || n.channel === 'sms' || r.tries >= 4; await c.query(`UPDATE logistics.queue_bill_notice SET state = CASE WHEN $2 THEN 'failed' ELSE state END, done_at = CASE WHEN $2 THEN now() END, error = $3 WHERE notice_id = $1`, [r.notice_id, over, err]); if (over && !r.stale) await log(c, r.bill_id, 'notice_failed', `${n.channel === 'sms' ? 'SMS' : 'LINE'} ${n.side === 'sender' ? 'ผู้ส่ง' : 'ผู้รับ'}: ${TITLE[n.event]}`);
  } /* eslint-enable no-await-in-loop */
  return sent;
}
const log = (c, id, kind, text) => c.query(`INSERT INTO logistics.queue_bill_event (bill_id, kind, note, actor) VALUES ($1, $2, $3, 'system')`, [id, kind, text]);

// ------------------------------------------------------------------ รับแจ้งเตือนทาง LINE จากหน้าติดตาม
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const oa = () => str(process.env.LINE_OA_ID); const canWatch = async (c) => Boolean(oa() && LN.lineConfigured() && LN.webhookConfigured() && await ready(c));
async function watchCode(c, billId) {
  if (!(await canWatch(c))) fail(503, 'line_not_configured'); if ((await c.query(`SELECT count(*)::int AS n FROM logistics.queue_bill_watch_code WHERE bill_id = $1 AND created_at > now() - interval '1 hour'`, [billId])).rows[0].n >= 20) fail(429, 'too_many_codes');
  const code = Array.from(crypto.randomBytes(8), (x) => LETTERS[x % 32]).join(''); await c.query(`INSERT INTO logistics.queue_bill_watch_code (code_hash, bill_id, expires_at) VALUES ($1, $2, now() + interval '30 minutes')`, [hash(`watch:${code}`), billId]); const text = `ติดตาม ${code}`; return { text, url: `https://line.me/R/oaMessage/${encodeURIComponent(oa())}/?${encodeURIComponent(text)}` };
}
/** ข้อความจากแชท LINE ที่ผ่านการตรวจลายเซ็นแล้ว · null = ไม่ใช่รหัสของระบบนี้ */
async function start(c, lineUserId, said) {
  const m = /^ติดตาม([A-HJ-NP-Z2-9]{8})$/i.exec(said); if (!m || !(await ready(c))) return null;
  const r = (await c.query(`UPDATE logistics.queue_bill_watch_code SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING bill_id`, [hash(`watch:${m[1].toUpperCase()}`)])).rows[0]; if (!r) return { ok: false, text: 'รหัสนี้ใช้ไม่ได้หรือหมดอายุ กลับไปกด "รับแจ้งเตือนทาง LINE" ในหน้าติดตามสินค้าอีกครั้ง' };
  await c.query('INSERT INTO logistics.queue_bill_watch (bill_id, line_user_id) VALUES ($1, $2) ON CONFLICT (bill_id, line_user_id) DO UPDATE SET stopped_at = NULL, started_at = now()', [r.bill_id, lineUserId]); const b = (await c.query('SELECT bill_no FROM logistics.queue_bill WHERE bill_id = $1', [r.bill_id])).rows[0]; await log(c, r.bill_id, 'watch', null);
  return { ok: true, text: `รับแจ้งเตือนใบส่งของ ${b.bill_no} แล้ว\nจะแจ้งเมื่อรถออก เมื่อคุณเป็นจุดถัดไป และเมื่อส่งถึง\nพิมพ์ "หยุด" เมื่อไม่ต้องการรับแล้ว` };
}
const stop = async (c, lineUserId) => ((await ready(c)) ? (await c.query('UPDATE logistics.queue_bill_watch SET stopped_at = now() WHERE line_user_id = $1 AND stopped_at IS NULL', [lineUserId])).rowCount : 0);
const stopBill = async (c, billId) => { if (await ready(c)) { await c.query('UPDATE logistics.queue_bill_watch SET stopped_at = now() WHERE bill_id = $1 AND stopped_at IS NULL', [billId]); await c.query('UPDATE logistics.queue_bill_watch_code SET used_at = now() WHERE bill_id = $1 AND used_at IS NULL', [billId]); } };

// ------------------------------------------------------------------ ลูกค้าของคิว
const NO_RE = /^[A-Za-z0-9-]{3,40}$/;
const byNo = async (c, no) => (NO_RE.test(str(no)) ? (await c.query(`SELECT q.queue_id, q.queue_no, q.name, q.hub_name, q.province FROM logistics.truck_queue q JOIN identity.organization o ON o.org_id = q.owner_org_id JOIN logistics.queue_bill_access a ON a.queue_id = q.queue_id AND a.open WHERE q.queue_no = $1 AND q.status = 'active' AND o.kyb_status = 'Verified'`, [str(no)])).rows[0] : null) || null;
async function publicQueue(c, no) { const q = (await ready(c)) ? await byNo(c, no) : null; if (!q) fail(404, 'queue_not_found'); return { name: q.name, hub: q.hub_name, province: q.province }; }
const setPrefer = async (c, member, queueId, actor) => { await c.query('INSERT INTO logistics.queue_prefer (member_id, queue_id) VALUES ($1, $2) ON CONFLICT (member_id) DO UPDATE SET queue_id = EXCLUDED.queue_id, updated_at = now()', [member, queueId]); await c.query('INSERT INTO logistics.queue_prefer_log (member_id, queue_id, actor) VALUES ($1, $2, $3)', [member, queueId, actor]); };
/** หลังสมัครสมาชิก (lib/memberSignup.js) · รหัสคิวไม่ถูกหรือคิวปิดแล้ว = สมัครได้ตามปกติ */
async function joined(c, memberId, no, via) {
  if (!str(no) || !(await ready(c))) return; const q = await byNo(c, no); if (!q) return;
  await c.query('INSERT INTO logistics.queue_customer (member_id, queue_id, via) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [memberId, q.queue_id, via === 'track' ? 'track' : 'qr']); await setPrefer(c, memberId, q.queue_id, 'signup');
}
const memberOf = async (c, who) => (who.type === 'member' ? who.id : ((await c.query(`SELECT member_id FROM membership.member_account WHERE subject_type = $1 AND subject_id = $2 AND relation = 'self' AND ended_at IS NULL LIMIT 1`, [who.type, who.id])).rows[0] || {}).member_id || null);
async function preferOf(c, who) { if (!(await ready(c))) return null; const m = await memberOf(c, who); return m ? ((await c.query(`SELECT p.queue_id FROM logistics.queue_prefer p JOIN logistics.truck_queue q USING (queue_id) WHERE p.member_id = $1 AND q.status = 'active'`, [m])).rows[0] || {}).queue_id || null : null; }
async function choose(c, who, id) {
  if (!(await ready(c))) fail(503, 'queue_notice_not_ready'); const m = await memberOf(c, who); if (!m) fail(409, 'member_needed'); const v = id === null || str(id) === '' ? null : str(id); if (v !== null && (!isUuid(v) || !(await c.query(`SELECT 1 FROM logistics.truck_queue WHERE queue_id = $1 AND status = 'active'`, [v])).rowCount)) bad('queue_id');
  await setPrefer(c, m, v, `${who.type}:${who.id}`); return { prefer: v };
}
/** รายการคิวให้ผู้ซื้อเลือก: คิวประจำขึ้นก่อน ไม่ตัดคิวอื่นออก */
async function mark(c, who, d) { if (!d.queues || !d.queues.length) return d; const id = await preferOf(c, who); return { ...d, prefer: id, can_prefer: await ready(c), queues: id ? [...d.queues.filter((q) => q.queue_id === id), ...d.queues.filter((q) => q.queue_id !== id)] : d.queues }; }
/** หน้า QR ของคิว: เห็นเฉพาะจำนวน ไม่บอกชื่อสมาชิก */
async function customers(c, q) {
  if (!(await ready(c))) return { ready: false }; const no = (await c.query('SELECT queue_no FROM logistics.truck_queue WHERE queue_id = $1', [q.queue_id])).rows[0].queue_no; const url = `${site()}/signup.html?queue=${encodeURIComponent(no)}`;
  const n = (await c.query(`SELECT (SELECT count(*)::int FROM logistics.queue_customer WHERE queue_id = $1) AS joined, (SELECT count(*)::int FROM logistics.queue_customer WHERE queue_id = $1 AND via = 'track') AS from_track, (SELECT count(*)::int FROM logistics.queue_prefer WHERE queue_id = $1) AS prefer`, [q.queue_id])).rows[0];
  return { ready: true, name: q.name, url, svg: PP.svg(url), ...n, line: LN.lineConfigured(), watch: await canWatch(c), sms: SMS.configured() && Boolean((await c.query('SELECT sms FROM logistics.queue_bill_access WHERE queue_id = $1', [q.queue_id])).rows[0].sms) };
}
const purge = async (c) => { if (!(await ready(c))) return; await c.query(`DELETE FROM logistics.queue_bill_notice WHERE state <> 'queued' AND created_at < now() - interval '30 days'`); await c.query(`DELETE FROM logistics.queue_bill_watch_code WHERE created_at < now() - interval '1 day'`); };
let started = false;
function run() { if (started || process.env.NODE_ENV === 'test') return; started = true; const { withServiceRole } = require('../db/pool'); const J = require('./jobs'); J.schedule('queue-bill-notice', 15e3, () => withServiceRole((c) => flush(c))); J.schedule('queue-notice-purge', 12 * 3600e3, () => withServiceRole((c) => purge(c))); } // eslint-disable-line global-require
module.exports = { ready, note, next, flush, canWatch, watchCode, start, stop, stopBill, publicQueue, joined, preferOf, choose, mark, customers, purge, run };
