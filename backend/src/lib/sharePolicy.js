/**
 * วิธีแบ่งรายได้ต่อบริการ: รุ่นของกติกา สัดส่วนสองฝั่ง และเพดานรวม (grant_national_member_m7.sql)
 *   sideAmount() เป็นสูตรเดียวที่ใช้ทั้งใบแจ้งยอดจริงและเครื่องมือจำลอง
 *     ฐานของฝั่ง = ค่าธรรมเนียม × สัดส่วนฝั่ง (สองฝั่งบวกกัน = ค่าธรรมเนียมเต็มพอดี เศษสตางค์อยู่ฝั่งผู้ขาย)
 *     ส่วนแบ่ง = ฐานของฝั่ง × อัตราของพันธมิตรฝั่งนั้น แต่ไม่เกิน (เพดาน − ส่วนแบ่งขนส่งที่จองไว้) × สัดส่วนฝั่ง
 *     สองฝั่งปัดเศษลง ผลรวมทุกผู้รับจึงไม่เกินเพดาน
 *
 * แบบแยกขา 'legs' (grant_provincial_multi_ceo_mc1.sql): ร้อยละคิดจากค่าธรรมเนียมเต็มหลังหักส่วนแบ่งขนส่ง เช่น ผู้ซื้อ 35 ผู้ขาย 20 Reward 5 Marketing 5 ที่เหลือเป็นของส่วนกลาง
 *   ฝั่งที่ไม่มี CEO ส่วนของฝั่งนั้นเป็นของส่วนกลาง กองทุนทั้งสองคงเท่าเดิม · ทุกส่วนรวมกันเท่ากับค่าธรรมเนียมพอดี (เศษสตางค์อยู่กับส่วนกลาง)
 */
const PV = require('./provincial');

const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };
const r2 = (n) => Math.round(Number(n) * 100) / 100;
/** บาท → สตางค์จำนวนเต็ม และร้อยละ → หนึ่งในหมื่น เพื่อไม่ให้ทศนิยมฐานสองเพี้ยน */
const satang = (n) => Math.round(Number(n || 0) * 100);
const bp = (n) => Math.round(Number(n || 0) * 100);

const LEGS = ['buyer', 'seller', 'reward', 'marketing'];
const LEG_DEFAULT = { buyer_percent: 35, seller_percent: 20, reward_percent: 5, marketing_percent: 5 };
/** แบ่งค่าธรรมเนียมหนึ่งรายการแบบแยกขา · buyerOk/sellerOk = ฝั่งนั้นมี CEO ที่มีสิทธิ์ · buyerHold/sellerHold = พักส่วนของฝั่งนั้นไว้รอตัดสิน (lib/ceoRight.js) */
function splitLegs({ fee, other = 0, pct, buyerOk, sellerOk, buyerHold = false, sellerHold = false }) {
  const F = satang(fee); const o = Math.min(satang(other), F); const N = F - o; const part = (k) => Math.floor((N * bp(pct[`${k}_percent`])) / 10000);
  const b = buyerOk ? part('buyer') : 0; const s = sellerOk ? part('seller') : 0; const bh = buyerHold ? part('buyer') : 0; const sh = sellerHold ? part('seller') : 0; const r = part('reward'); const m = part('marketing');
  return { fee: F / 100, logistics: o / 100, base: N / 100, buyer: b / 100, seller: s / 100, reward: r / 100, marketing: m / 100, buyer_held: bh / 100, seller_held: sh / 100, hq: (N - b - s - bh - sh - r - m) / 100 };
}

let readyCache = false; let legsCache = false;
async function legsReady(c) {
  if (!legsCache) legsCache = (await c.query(`SELECT to_regclass('provincial.fee_split') IS NOT NULL AS ok`)).rows[0].ok;
  return legsCache;
}
async function ready(c) {
  if (!readyCache) readyCache = (await c.query(`SELECT to_regclass('provincial.share_policy') IS NOT NULL AS ok`)).rows[0].ok;
  return readyCache;
}
const needReady = async (c) => { if (!(await ready(c))) fail(503, 'not_ready'); };

/** รุ่นที่มีผล ณ ต้นเดือน */
const policyLateral = (typeParam, monthExpr) => `LEFT JOIN LATERAL (
    SELECT x.* FROM provincial.share_policy x
     WHERE x.active AND x.revenue_type = ${typeParam} AND x.effective_from <= ${monthExpr} ORDER BY x.effective_from DESC LIMIT 1) pol ON true`;

/** ส่วนแบ่งอื่นที่หักจากค่าธรรมเนียมรายการเดียวกันแล้ว (คิว/เส้นทาง/ศูนย์ ของค่าธรรมเนียมขนส่ง) */
async function otherSharesSql(c, type) {
  // ค่าสมาชิกรถ: ส่วนของเจ้าของคิว (grant_truck_tier_tq1.sql)
  if (type === 'carrier_membership' && (await c.query(`SELECT to_regclass('logistics.member_share') IS NOT NULL AS ok`)).rows[0].ok) return 'COALESCE((SELECT sum(z.amount) FROM logistics.member_share z WHERE z.payment_id = src.source_id), 0)';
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
  (to_jsonb(p) ->> 'buyer_percent')::float AS buyer_percent, (to_jsonb(p) ->> 'seller_percent')::float AS seller_percent, (to_jsonb(p) ->> 'reward_percent')::float AS reward_percent, (to_jsonb(p) ->> 'marketing_percent')::float AS marketing_percent,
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
  if (!['payer', 'two_sided', 'legs'].includes(mode)) fail(400, 'invalid_input', { field: 'mode' });
  if (mode !== 'payer' && !T.parties) fail(409, 'one_sided_service');
  if (mode === 'legs' && !(await legsReady(c))) fail(503, 'multi_ceo_not_ready');
  const legs = mode === 'legs' ? LEGS.map((k) => pct(b[`${k}_percent`], `${k}_percent`)) : null;
  if (legs && legs.reduce((a, x) => a + bp(x), 0) > 10000) fail(400, 'invalid_input', { field: 'legs_total' });
  const portion = mode === 'two_sided' ? pct(b.buyer_portion, 'buyer_portion') : null;
  const cap = legs ? 100 : pct(b.cap_percent, 'cap_percent');
  const from = PV.str(b.effective_from).slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(from)) fail(400, 'invalid_input', { field: 'effective_from' });
  if (from < month) fail(409, 'policy_backdated');
  const note = PV.str(b.note) || null;
  if (note && note.length > 300) fail(400, 'invalid_input', { field: 'note' });
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`share_policy:${type}`]);
  const old = (await c.query(`SELECT ${COLS}, ${USED('p.policy_id')} AS in_use FROM provincial.share_policy p WHERE p.active AND p.revenue_type = $1 AND p.effective_from = ($2 || '-01')::date`, [type, from])).rows[0];
  if (old) {
    if (old.mode === mode && old.buyer_portion === portion && old.cap_percent === cap && LEGS.every((k, i) => old[`${k}_percent`] === (legs ? legs[i] : null))) return { policy: old, unchanged: true };
    if (old.in_use) fail(409, 'policy_in_use');
    await c.query('UPDATE provincial.share_policy SET active = false WHERE policy_id = $1', [old.policy_id]);
  }
  const p = (await c.query(
    `INSERT INTO provincial.share_policy AS p (revenue_type, version_no, mode, buyer_portion, cap_percent, effective_from, note, created_by${legs ? ', buyer_percent, seller_percent, reward_percent, marketing_percent' : ''})
     SELECT $1, COALESCE(max(x.version_no), 0) + 1, $2, $3, $4, ($5 || '-01')::date, $6, $7${legs ? ', $8, $9, $10, $11' : ''} FROM provincial.share_policy x WHERE x.revenue_type = $1 RETURNING ${COLS}`,
    [type, mode, portion, cap, from, note, by, ...(legs || [])],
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

module.exports = { LEGS, LEG_DEFAULT, splitLegs, legsReady, ready, needReady, policyLateral, otherSharesSql, sideAmount, split, list, create, cancel, pct };
