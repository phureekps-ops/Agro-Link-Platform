/**
 * ใบแปะกล่องที่ผู้ขายทำเอง — มหาชัย ช่วง 5 (db/grant_queue_slip_mh5.sql) · คู่กับ lib/queueBill.js
 *   ผู้ขายเปิดลิงก์ของคิว กรอกครั้งเดียว ไม่ต้องมีบัญชี → พิมพ์ป้ายครบทุกกล่อง → คิวสแกน QR หรือพิมพ์รหัส ข้อมูลเข้าใบส่งของ คิวนับกล่องแล้วใส่ค่าส่ง
 *   ใบ  open → used (มีใบส่งของแล้ว แก้ไม่ได้) · refused (คิวไม่รับ พร้อมเหตุผล) · cancelled (ผู้ขายยกเลิก)
 *   token = สิทธิ์ของผู้ขายคนที่ทำใบ (สร้างในเครื่องผู้ขาย ฐานข้อมูลเก็บเฉพาะค่าแฮช) · code = รหัสบนกล่อง ใช้ได้เฉพาะเจ้าของคิวที่เข้าสู่ระบบ คนอื่นสแกนแล้วไม่เห็นชื่อหรือเบอร์
 * ผู้ขายไม่เห็นค่าส่ง ลูกค้า หรือใบของคนอื่น · ลบเองเมื่อไม่มีการเปลี่ยนแปลงครบ 30 วัน
 */
const crypto = require('crypto');
const M = require('./marketCore');
const PP = require('./promptpay');

const { fail, bad, str, isUuid, text } = M;
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/; const CODE_RE = /^[2-9A-HJKMNP-Z]{8}$/; const ABC = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; const MAX_BOXES = 300; const MAX_SENDER = 60; const MAX_QUEUE = 1000;
const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, '');
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex'); const token = (t) => { const v = str(t); if (!TOKEN_RE.test(v)) fail(404, 'slip_not_found'); return hash(v); };
const newCode = () => Array.from({ length: 8 }, () => ABC[crypto.randomInt(ABC.length)]).join('');
const COLS = ['sender_name', 'sender_phone', 'receiver_name', 'receiver_phone', 'receiver_address', 'province', 'goods', 'boxes', 'kg', 'temp', 'due_from', 'due_to', 'payer', 'note'];
const LIST = `slip_id, code, queue_id, ${COLS.map((k) => (k === 'kg' ? 'kg::float8 AS kg' : k)).join(', ')}, created_at, updated_at`;
let on = false;
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('logistics.queue_slip') IS NOT NULL AS ok`)).rows[0].ok; return on; };
const need = async (c) => { if (!(await ready(c))) fail(503, 'queue_slip_not_ready'); };

// ------------------------------------------------------------------ ผู้ขาย (ไม่ต้องมีบัญชี)
const QUEUE = `SELECT q.queue_id, q.queue_no, q.name, q.hub_name, q.province, q.contact_phone, q.dest_provinces FROM logistics.truck_queue q JOIN identity.organization o ON o.org_id = q.owner_org_id JOIN logistics.queue_bill_access a ON a.queue_id = q.queue_id AND a.open AND a.slips WHERE q.status = 'active' AND o.kyb_status = 'Verified'`;
const face = (q) => ({ no: q.queue_no, name: q.name, hub: q.hub_name, province: q.province, phone: q.contact_phone, provinces: q.dest_provinces });
async function openQueue(c, no) { await need(c); const q = /^[A-Za-z0-9-]{3,40}$/.test(str(no)) ? (await c.query(`${QUEUE} AND q.queue_no = $1`, [str(no)])).rows[0] : null; if (!q) fail(404, 'queue_not_found'); return q; }
const publicQueue = async (c, no) => face(await openQueue(c, no));
const urlOf = (code) => `${site()}/queue-slip.html?c=${code}`;
async function view(c, t) {
  await need(c); const s = (await c.query(`SELECT s.*, s.kg::float8 AS kg, q.queue_no, q.name, q.hub_name, q.province AS queue_province, q.contact_phone, q.dest_provinces, b.bill_no, b.boxes AS counted FROM logistics.queue_slip s JOIN logistics.truck_queue q USING (queue_id) LEFT JOIN logistics.queue_bill b USING (bill_id) WHERE s.token_hash = $1`, [token(t)])).rows[0]; if (!s) fail(404, 'slip_not_found');
  return { code: s.code, status: s.status === 'open' && s.expires_at <= new Date() ? 'expired' : s.status, version: s.version, ...Object.fromEntries(COLS.map((k) => [k, s[k]])), reason: s.reason, bill_no: s.bill_no, counted: s.counted, expires_at: s.expires_at, url: urlOf(s.code), svg: PP.svg(urlOf(s.code)), queue: face({ ...s, province: s.queue_province }) };
}
/** ทำใบใหม่หรือแก้ใบเดิมด้วย token เดิม · กดซ้ำเพราะสัญญาณหลุดได้ใบเดียว */
async function save(c, t, b) {
  await need(c); const h = token(t); const read = (q) => { const v = require('./queueBill').readBill({ ...b, freight: '', lat: '', lng: '' }, q); if (v.boxes > MAX_BOXES) bad('boxes'); return v; }; // eslint-disable-line global-require
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`slip:${h}`]); const s = (await c.query('SELECT * FROM logistics.queue_slip WHERE token_hash = $1 FOR UPDATE', [h])).rows[0];
  if (s) {
    if (s.status !== 'open' || s.expires_at <= new Date()) fail(409, 'slip_closed', { status: s.status }); if (b.version === undefined) return view(c, t); if (Number(b.version) !== s.version) fail(409, 'changed_by_other');
    const q = (await c.query(`${QUEUE} AND q.queue_id = $1`, [s.queue_id])).rows[0]; if (!q) fail(404, 'queue_not_found'); const v = read(q);
    await c.query(`UPDATE logistics.queue_slip SET ${COLS.map((k, i) => `${k} = $${i + 2}`).join(', ')}, version = version + 1, updated_at = now() WHERE slip_id = $1`, [s.slip_id, ...COLS.map((k) => v[k])]); return view(c, t);
  }
  const q = await openQueue(c, b.no); const v = read(q); await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`slipq:${q.queue_id}`]);
  const n = (await c.query(`SELECT count(*)::int AS all, count(*) FILTER (WHERE sender_phone = $2)::int AS mine FROM logistics.queue_slip WHERE queue_id = $1 AND status = 'open' AND expires_at > now()`, [q.queue_id, v.sender_phone])).rows[0]; if (n.mine >= MAX_SENDER || n.all >= MAX_QUEUE) fail(409, 'too_many_slips', { max: MAX_SENDER });
  for (let i = 0; i < 5; i += 1) { // eslint-disable-next-line no-await-in-loop
    const r = await c.query(`INSERT INTO logistics.queue_slip (code, queue_id, token_hash, ${COLS.join(', ')}) VALUES ($1, $2, $3, ${COLS.map((_, k) => `$${k + 4}`).join(', ')}) ON CONFLICT (code) DO NOTHING`, [newCode(), q.queue_id, h, ...COLS.map((k) => v[k])]); if (r.rowCount) return view(c, t);
  }
  return fail(503, 'try_again');
}
async function cancel(c, t) { await need(c); const r = await c.query(`UPDATE logistics.queue_slip SET status = 'cancelled', version = version + 1, updated_at = now() WHERE token_hash = $1 AND status = 'open'`, [token(t)]); if (!r.rowCount) { const s = await view(c, t); if (s.status !== 'cancelled') fail(409, 'slip_closed', { status: s.status }); } return view(c, t); }

// ------------------------------------------------------------------ คิว
/** คิวที่เปิดใบแปะกล่อง และใบที่ผู้ขายทำไว้รอของเข้า */
async function waiting(c, queues) {
  if (!(await ready(c))) return []; const on1 = (await c.query('SELECT queue_id FROM logistics.queue_bill_access WHERE slips AND queue_id = ANY($1::uuid[])', [queues.map((q) => q.queue_id)])).rows.map((r) => r.queue_id); queues.forEach((q) => { q.slips = on1.includes(q.queue_id); }); if (!on1.length) return []; // eslint-disable-line no-param-reassign
  return (await c.query(`SELECT ${LIST} FROM logistics.queue_slip WHERE queue_id = ANY($1::uuid[]) AND status = 'open' AND expires_at > now() ORDER BY created_at DESC LIMIT 300`, [on1])).rows;
}
/** สแกนหรือพิมพ์รหัส · ใบของคิวอื่น = ไม่พบ */
async function byCode(c, me, raw) {
  await need(c); const code = str(raw).toUpperCase().replace(/[\s-]/g, ''); if (!CODE_RE.test(code)) fail(404, 'slip_not_found');
  const s = (await c.query(`SELECT ${LIST}, status, expires_at, bill_id FROM logistics.queue_slip s WHERE s.code = $1 AND EXISTS (SELECT 1 FROM logistics.truck_queue q WHERE q.queue_id = s.queue_id AND q.owner_org_id = $2)`, [code, me])).rows[0];
  if (!s) fail(404, 'slip_not_found'); if (s.status === 'used') fail(409, 'slip_used', { bill_id: s.bill_id, bill_no: (await c.query('SELECT bill_no FROM logistics.queue_bill WHERE bill_id = $1', [s.bill_id])).rows[0].bill_no }); if (s.status !== 'open' || s.expires_at <= new Date()) fail(409, 'slip_closed', { status: s.status === 'open' ? 'expired' : s.status }); return s;
}
async function refuse(c, me, id, b) {
  await need(c); const why = text(b.reason, 'reason', 3, 300); const r = isUuid(id) ? await c.query(`UPDATE logistics.queue_slip s SET status = 'refused', reason = $3, version = version + 1, updated_at = now() FROM logistics.truck_queue q WHERE q.queue_id = s.queue_id AND s.slip_id = $1 AND q.owner_org_id = $2 AND s.status = 'open'`, [id, me, why]) : { rowCount: 0 }; if (!r.rowCount) fail(409, 'slip_closed'); return { ok: true };
}
/** บันทึกใบส่งของจากใบแปะกล่อง: ใบหนึ่งใช้ได้ครั้งเดียว · คืนจำนวนที่ผู้ขายแจ้ง */
async function claim(c, queueId, id, billId) {
  await need(c); const s = isUuid(id) ? (await c.query(`UPDATE logistics.queue_slip SET status = 'used', bill_id = $3, version = version + 1, updated_at = now() WHERE slip_id = $1 AND queue_id = $2 AND status = 'open' RETURNING code, boxes`, [id, queueId, billId])).rows[0] : null; if (s) return s;
  const x = isUuid(id) ? (await c.query('SELECT s.status, b.bill_no FROM logistics.queue_slip s LEFT JOIN logistics.queue_bill b USING (bill_id) WHERE s.slip_id = $1 AND s.queue_id = $2', [id, queueId])).rows[0] : null; return x && x.status === 'used' ? fail(409, 'slip_used', { bill_no: x.bill_no }) : fail(409, 'slip_closed', { status: x ? x.status : null });
}
async function link(c, queueId) { if (!(await ready(c))) return null; const q = (await c.query(`${QUEUE} AND q.queue_id = $1`, [queueId])).rows[0]; if (!q) return null; const url = `${site()}/queue-slip.html?q=${encodeURIComponent(q.queue_no)}`; return { url, svg: PP.svg(url) }; }
const setOpen = async (c, id, v) => { await need(c); await c.query('UPDATE logistics.queue_bill_access SET slips = $2 WHERE queue_id = $1', [id, v]); };
const purge = async (c) => ((await ready(c)) ? (await c.query(`DELETE FROM logistics.queue_slip WHERE updated_at < now() - interval '30 days'`)).rowCount : 0);
/** ป้ายของคำสั่งซื้อในตลาดที่ร้านนำไปส่งที่คิว: QR มีเฉพาะเลขที่คำสั่งซื้อ คิวสแกนแล้วเปิดรายการรับเข้า */
const saleLabel = (s) => { const x = s.ship_quote || {}; const url = x.queue_id ? `${site()}/queue-slip.html?o=${encodeURIComponent(s.sale_no)}` : null; return { sale_no: s.sale_no, svg: url ? PP.svg(url) : null }; };
module.exports = { ready, publicQueue, view, save, cancel, waiting, byCode, refuse, claim, link, setOpen, purge, saleLabel };
