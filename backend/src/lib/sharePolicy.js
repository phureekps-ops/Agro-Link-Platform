/**
 * วิธีแบ่งรายได้ต่อบริการ: รุ่นของกติกา สัดส่วนสองฝั่ง และเพดานรวม (grant_national_member_m7.sql)
 *   sideAmount() เป็นสูตรเดียวที่ใช้ทั้งใบแจ้งยอดจริงและเครื่องมือจำลอง
 *     ฐานของฝั่ง = ค่าธรรมเนียม × สัดส่วนฝั่ง (สองฝั่งบวกกัน = ค่าธรรมเนียมเต็มพอดี เศษสตางค์อยู่ฝั่งผู้ขาย)
 *     ส่วนแบ่ง = ฐานของฝั่ง × อัตราของพันธมิตรฝั่งนั้น แต่ไม่เกิน (เพดาน − ส่วนแบ่งขนส่งที่จองไว้) × สัดส่วนฝั่ง
 *     สองฝั่งปัดเศษลง ผลรวมทุกผู้รับจึงไม่เกินเพดาน
 */
const PV = require('./provincial');

const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };
const r2 = (n) => Math.round(Number(n) * 100) / 100;
/** บาท → สตางค์จำนวนเต็ม และร้อยละ → หนึ่งในหมื่น เพื่อไม่ให้ทศนิยมฐานสองเพี้ยน */
const satang = (n) => Math.round(Number(n || 0) * 100);
const bp = (n) => Math.round(Number(n || 0) * 100);

let readyCache = false;
async function ready(c) {
  if (!readyCache) readyCache = (await c.query(`SELECT to_regclass('provincial.share_policy') IS NOT NULL AS ok`)).rows[0].ok;
  return readyCache;
}
const needReady = async (c) => { if (!(await ready(c))) fail(503, 'not_ready'); };

/** รุ่นที่มีผล ณ ต้นเดือน */
const policyLateral = (typeParam, monthExpr) => `LEFT JOIN LATERAL (
    SELECT x.policy_id, x.version_no, x.mode, x.buyer_portion, x.cap_percent FROM provincial.share_policy x
     WHERE x.active AND x.revenue_type = ${typeParam} AND x.effective_from <= ${monthExpr} ORDER BY x.effective_from DESC LIMIT 1) pol ON true`;

/** ส่วนแบ่งอื่นที่หักจากค่าธรรมเนียมรายการเดียวกันแล้ว (คิว/เส้นทาง/ศูนย์ ของค่าธรรมเนียมขนส่ง) */
async function otherSharesSql(c, type) {
  if (type !== 'transport_fee' || !(await c.query(`SELECT to_regclass('logistics.fee_share') IS NOT NULL AS ok`)).rows[0].ok) return '0::numeric';
  return 'COALESCE((SELECT sum(z.amount) FROM logistics.fee_share z WHERE z.charge_id = src.source_id), 0)';
}

function sideAmount({ fee, side, rate, portion = null, cap = 100, other = 0 }) {
  const F = satang(fee);
  const R = bp(rate);
  const room = Math.max(0, Math.floor((F * bp(cap == null ? 100 : cap)) / 10000) - satang(other));
  if (side === 'payer') {
    const want = Math.round((F * R) / 10000);
    return { base: F / 100, share: Math.min(want, room) / 100, capped: want > room };
  }
  const P = bp(portion);
  const buyerBase = Math.floor((F * P) / 10000);
  const buyerRoom = Math.floor((room * P) / 10000);
  const base = side === 'buyer' ? buyerBase : F - buyerBase;
  const lim = side === 'buyer' ? buyerRoom : room - buyerRoom;
  const want = Math.floor((base * R) / 10000);
  return { base: base / 100, share: Math.min(want, lim) / 100, capped: want > lim };
}

/** แบ่งค่าธรรมเนียมหนึ่งรายการให้ทุกผู้รับ (ใช้ในเครื่องมือจำลอง) · rateBuyer/rateSeller = null คือฝั่งนั้นไม่มีพันธมิตรดูแล */
function split({ fee, mode, rateBuyer, rateSeller, ratePayer, portion, cap, other }) {
  const o = Math.min(satang(other), Math.floor((satang(fee) * bp(cap)) / 10000)) / 100;
  const get = (side, rate) => (rate == null ? { share: 0, capped: false } : sideAmount({ fee, side, rate, portion, cap, other: o }));
  const b = mode === 'two_sided' ? get('buyer', rateBuyer) : { share: 0 };
  const s = mode === 'two_sided' ? get('seller', rateSeller) : { share: 0 };
  const p = mode === 'two_sided' ? { share: 0 } : get('payer', ratePayer);
  const partners = satang(b.share) + satang(s.share) + satang(p.share);
  return { fee: r2(fee), buyer: b.share, seller: s.share, payer: p.share, logistics: o, agrolink: (satang(fee) - satang(o) - partners) / 100, capped: Boolean(b.capped || s.capped || p.capped) };
}

/* ---------------- รุ่นของกติกา (แอดมิน) ---------------- */
const USED = (id) => `EXISTS (SELECT 1 FROM provincial.statement_line l JOIN provincial.statement s ON s.statement_id = l.statement_id
                       WHERE l.policy_id = ${id} AND NOT l.voided AND s.status IN ('approved', 'paid'))`;
const COLS = `p.policy_id, p.revenue_type, p.version_no, p.mode, p.buyer_portion::float AS buyer_portion, p.cap_percent::float AS cap_percent,
  to_char(p.effective_from, 'YYYY-MM') AS effective_from, p.active, p.note, p.created_by, p.created_at`;

const list = async (c) => (await c.query(
  `SELECT ${COLS}, ${USED('p.policy_id')} AS in_use, (SELECT r.version_no FROM provincial.share_policy r WHERE r.policy_id = p.replaced_by) AS replaced_by_version
     FROM provincial.share_policy p ORDER BY p.revenue_type, p.effective_from DESC, p.version_no DESC`,
)).rows;

function pct(v, field) {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n) || n < 0 || n > 100 || Math.abs(Math.round(n * 100) - n * 100) > 1e-6) fail(400, 'invalid_input', { field });
  return n;
}

/**
 * เพิ่มรุ่นใหม่ของบริการ · เริ่มใช้ได้ตั้งแต่เดือนนี้เป็นต้นไป (ไม่ย้อนหลัง) · เดือนเดียวกันซ้ำ = แทนรุ่นที่ยังไม่ถูกใช้ในใบที่อนุมัติ
 * คืน { policy, replaced, unchanged }
 */
async function create(c, b, { types, month, by }) {
  await needReady(c);
  const type = PV.str(b.revenue_type);
  const T = types[type];
  if (!T) fail(400, 'invalid_input', { field: 'revenue_type' });
  const mode = PV.str(b.mode);
  if (!['payer', 'two_sided'].includes(mode)) fail(400, 'invalid_input', { field: 'mode' });
  if (mode === 'two_sided' && !T.parties) fail(409, 'one_sided_service');
  const portion = mode === 'two_sided' ? pct(b.buyer_portion, 'buyer_portion') : null;
  const cap = pct(b.cap_percent, 'cap_percent');
  const from = PV.str(b.effective_from).slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(from)) fail(400, 'invalid_input', { field: 'effective_from' });
  if (from < month) fail(409, 'policy_backdated');
  const note = PV.str(b.note) || null;
  if (note && note.length > 300) fail(400, 'invalid_input', { field: 'note' });
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`share_policy:${type}`]);
  const old = (await c.query(`SELECT ${COLS}, ${USED('p.policy_id')} AS in_use FROM provincial.share_policy p WHERE p.active AND p.revenue_type = $1 AND p.effective_from = ($2 || '-01')::date`, [type, from])).rows[0];
  if (old) {
    if (old.mode === mode && old.buyer_portion === portion && old.cap_percent === cap) return { policy: old, unchanged: true };
    if (old.in_use) fail(409, 'policy_in_use');
    await c.query('UPDATE provincial.share_policy SET active = false WHERE policy_id = $1', [old.policy_id]);
  }
  const p = (await c.query(
    `INSERT INTO provincial.share_policy AS p (revenue_type, version_no, mode, buyer_portion, cap_percent, effective_from, note, created_by)
     SELECT $1, COALESCE(max(x.version_no), 0) + 1, $2, $3, $4, ($5 || '-01')::date, $6, $7 FROM provincial.share_policy x WHERE x.revenue_type = $1 RETURNING ${COLS}`,
    [type, mode, portion, cap, from, note, by],
  )).rows[0];
  if (old) await c.query('UPDATE provincial.share_policy SET replaced_by = $2 WHERE policy_id = $1', [old.policy_id, p.policy_id]);
  return { policy: p, replaced: old ? old.policy_id : null };
}

/** ยกเลิกรุ่นที่ประกาศไว้ (เฉพาะรุ่นที่เริ่มเดือนนี้หรือหลังจากนี้ และยังไม่ถูกใช้ในใบที่อนุมัติ) */
async function cancel(c, id, { month }) {
  await needReady(c);
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) fail(404, 'policy_not_found');
  const p = (await c.query(`SELECT ${COLS}, ${USED('p.policy_id')} AS in_use FROM provincial.share_policy p WHERE p.policy_id = $1 AND p.active FOR UPDATE`, [id])).rows[0];
  if (!p) fail(404, 'policy_not_found');
  if (p.effective_from < month) fail(409, 'policy_backdated');
  if (p.in_use) fail(409, 'policy_in_use');
  await c.query('UPDATE provincial.share_policy SET active = false WHERE policy_id = $1', [id]);
  return p;
}

module.exports = { ready, needReady, policyLateral, otherSharesSql, sideAmount, split, list, create, cancel, pct };
