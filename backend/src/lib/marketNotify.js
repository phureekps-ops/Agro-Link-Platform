/**
 * อีเมลแจ้งเปิดตลาดประมูล (db/grant_market_open_schedule.sql)
 *   เมื่อทีมงานอนุมัติ/ตั้งตลาด (lib/marketApproval.approve) → enqueue ในธุรกรรมเดียวกัน:
 *     ผู้ซื้อ (สหกรณ์ผู้ขอ) 1 ฉบับ + ผู้ขายทุกราย — เชิญเฉพาะราย = ผู้ที่ถูกเชิญ · เปิดทั่วไป = ผู้ขายที่ยืนยันแล้วและมีบทบาทตรงกับตลาด
 *     องค์กรที่ยังไม่ได้ตั้งอีเมล (identity.organization.notify_email) บันทึกเป็น no_email ให้ทีมงานเห็นจำนวน
 *   ส่งทีละชุด (สูงสุด 50 ฉบับ/นาที) เมื่อตั้ง SMTP_HOST ชุดเดียวกับ WorkOS (lib/workosNotify.sendMail) · ส่งไม่สำเร็จลองใหม่ได้ 3 ครั้ง ·
 *   ตลาดปิดแล้วยังไม่ได้ส่ง = expired
 *   ผู้ขายในตลาดข้าว/วัตถุดิบไม่เห็นชื่อผู้ซื้อ (เหมือนหน้าเว็บ) · ประกาศ RFQ แสดงชื่อผู้ประกาศได้ (หน้าเว็บแสดงอยู่แล้ว)
 */
const mail = require('./workosNotify');

const BATCH = 50;
const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, '');
const thDT = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const num = (n) => Number(n || 0).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const UNIT = { bag50: 'กระสอบ 50 กก.', bag25: 'กระสอบ 25 กก.', bigbag: 'ถุงจัมโบ้ 1 ตัน', ton: 'ตัน', kg: 'กก.' };

/** ผู้ขายที่จะได้รับแจ้ง: invites (ถ้ามี) หรือผู้ขายที่ยืนยันแล้วตามบทบาท (roles null = ทุกองค์กรที่ยืนยันแล้ว) ยกเว้นผู้ซื้อ */
async function sellerIds(c, q, invites, roles) {
  if (invites && invites.length) return invites;
  if (q.kind === 'sourcing_round') {
    const r = (await c.query('SELECT procurement_method, invite_only FROM procurement.sourcing_round WHERE round_id = $1', [q.round_id])).rows[0];
    if (r.invite_only || ['invited', 'direct', 'framework'].includes(r.procurement_method)) {
      return (await c.query('SELECT supplier_org_id FROM procurement.sourcing_round_invite WHERE round_id = $1', [q.round_id])).rows.map((x) => x.supplier_org_id);
    }
  }
  return (await c.query(
    `SELECT DISTINCT o.org_id FROM identity.organization o JOIN identity.organization_role x ON x.org_id = o.org_id AND x.status = 'Verified'
      WHERE o.kyb_status = 'Verified' AND o.org_id <> $1 AND ($2::text[] IS NULL OR x.role_type = ANY($2::text[]))`, [q.org_id, roles],
  )).rows.map((x) => x.org_id);
}

/** ใส่คิวอีเมล (ธุรกรรมเดียวกับการตั้งตลาด) · คืนสรุปจำนวน */
async function enqueue(c, q, { invites, roles, closesAt }) {
  const sellers = await sellerIds(c, q, invites, roles);
  const ins = (orgIds, recipient) => c.query(
    `INSERT INTO procurement.market_notice (request_id, org_id, recipient, email, status, expires_at)
     SELECT $1, o.org_id, $3, o.notify_email, CASE WHEN o.notify_email IS NULL THEN 'no_email' ELSE 'pending' END, $4
       FROM identity.organization o WHERE o.org_id = ANY($2::uuid[])
     ON CONFLICT (request_id, org_id) DO NOTHING`, [q.request_id, orgIds, recipient, new Date(closesAt).toISOString()],
  );
  await ins([q.org_id], 'buyer');
  if (sellers.length) await ins(sellers, 'seller');
  return summary(c, q.request_id);
}

async function summary(c, requestId) {
  const rows = (await c.query(
    `SELECT recipient, status, count(*)::int AS n FROM procurement.market_notice WHERE request_id = $1 GROUP BY recipient, status`, [requestId],
  )).rows;
  const out = { buyer: 0, sellers: 0, with_email: 0, no_email: 0, sent: 0, pending: 0, failed: 0, expired: 0 };
  rows.forEach((r) => {
    if (r.recipient === 'buyer') out.buyer += r.n; else out.sellers += r.n;
    if (r.status === 'no_email') out.no_email += r.n; else out.with_email += r.n;
    if (out[r.status] !== undefined) out[r.status] += r.n;
  });
  return out;
}

/** เนื้อหาอีเมลจากข้อมูลตลาดตอนส่ง */
function compose(n) {
  const when = `เปิดรับราคา ${thDT(n.opened_starts_at)} — ปิด ${thDT(n.opened_closes_at)}`;
  let what; let where = ''; let link; let buyerLine = '';
  if (n.kind === 'rfq_auction') {
    what = `${n.title}${n.rfq_quantity ? ` จำนวน ${num(n.rfq_quantity)} ${n.quantity_unit || ''}` : ''}`;
    where = n.delivery_location ? `ส่งที่: ${n.delivery_location}` : '';
    buyerLine = `ผู้ประกาศ: ${n.buyer_name}`;
    link = n.recipient === 'buyer' ? `${site()}/coop/dashboard.html` : `${site()}/login.html`;
  } else {
    const qty = n.original_quantity && n.original_unit && n.original_unit !== 'ton' ? `${num(n.original_quantity)} ${UNIT[n.original_unit] || n.original_unit} (${num(n.round_tons)} ตัน)` : `${num(n.round_tons)} ตัน`;
    what = `${n.product_description} จำนวน ${qty} (${n.round_no})`;
    where = `ส่งมอบ ${n.delivery_from} ถึง ${n.delivery_to}${n.delivery_province ? ` จ.${n.delivery_province}` : ''}`;
    buyerLine = n.recipient === 'buyer' ? `ผู้ซื้อ: ${n.buyer_name}` : '';
    link = `${site()}/ricetrade/dashboard.html`;
  }
  const invited = n.invite_only ? (n.recipient === 'buyer' ? `ตลาดนี้เปิดเฉพาะผู้ขายที่ทีมงานเลือก ${n.invited_count} ราย` : 'ท่านเป็นผู้ขายที่ได้รับเชิญให้เสนอราคาในตลาดนี้') : 'ตลาดเปิดให้ผู้ขายที่มีคุณสมบัติทุกรายเสนอราคา';
  const subject = n.recipient === 'buyer'
    ? `[AgroLink] ตลาดประมูลของท่านเปิดแล้ว: ${n.kind === 'rfq_auction' ? n.title : n.product_description}`
    : `[AgroLink] เชิญเสนอราคา: ${n.kind === 'rfq_auction' ? n.title : n.product_description} — ปิดรับ ${thDT(n.opened_closes_at)}`;
  const lines = [
    `เรียน ${n.org_name}`,
    '',
    n.recipient === 'buyer' ? 'ทีมงาน AgroLink อนุมัติและตั้งตลาดประมูลตามคำขอของท่านแล้ว' : 'มีตลาดประมูลใหม่ที่ท่านเสนอราคาได้บน AgroLink',
    '',
    `สินค้า/บริการ: ${what}`,
    buyerLine,
    where,
    when,
    invited,
    '',
    `${n.recipient === 'buyer' ? 'ติดตามราคาที่ผู้ขายเสนอ' : 'เข้าสู่ระบบเพื่อเสนอราคา'}: ${link}`,
    '',
    'อีเมลนี้ส่งอัตโนมัติจาก AgroLink — เปลี่ยนหรือยกเลิกอีเมลรับแจ้งเตือนได้ที่หน้า "จัดการบทบาทธุรกิจ" ในพอร์ทัลของท่าน',
  ].filter((x, i, a) => x !== '' || a[i - 1] !== '');
  return { subject: subject.slice(0, 250), text: lines.join('\n') };
}

/** ส่งชุดถัดไป · คืนจำนวนที่ส่งสำเร็จ */
async function flush(c, { force = false } = {}) {
  await c.query(`UPDATE procurement.market_notice SET status = 'expired' WHERE status = 'pending' AND expires_at <= now()`);
  if (!force && !mail.mailConfigured()) return 0;
  const rows = (await c.query(
    `SELECT n.notice_id, n.recipient, n.email, n.attempts, o.org_name, q.kind, q.opened_starts_at, q.opened_closes_at, b.org_name AS buyer_name,
            cardinality(q.invited_org_ids) AS invited_count, cardinality(q.invited_org_ids) > 0 OR COALESCE(r.invite_only, false) AS invite_only,
            f.title, f.quantity AS rfq_quantity, f.quantity_unit, f.delivery_location,
            r.round_no, r.product_description, r.quantity AS round_tons, r.original_unit, r.original_quantity,
            to_char(r.delivery_from, 'YYYY-MM-DD') AS delivery_from, to_char(r.delivery_to, 'YYYY-MM-DD') AS delivery_to, r.delivery_province
       FROM procurement.market_notice n
       JOIN procurement.market_open_request q ON q.request_id = n.request_id
       JOIN identity.organization o ON o.org_id = n.org_id
       JOIN identity.organization b ON b.org_id = q.org_id
       LEFT JOIN procurement.rfq f ON f.rfq_id = q.rfq_id
       LEFT JOIN procurement.sourcing_round r ON r.round_id = q.round_id
      WHERE n.status = 'pending' ORDER BY n.recipient, n.created_at LIMIT ${BATCH}`,
  )).rows;
  let sent = 0;
  for (const n of rows) {
    const msg = compose(n);
    try {
      // eslint-disable-next-line no-await-in-loop
      await mail.sendMail({ to: n.email, subject: msg.subject, text: msg.text });
      // eslint-disable-next-line no-await-in-loop
      await c.query(`UPDATE procurement.market_notice SET status = 'sent', sent_at = now(), attempts = attempts + 1, last_error = NULL WHERE notice_id = $1`, [n.notice_id]);
      sent += 1;
    } catch (e) {
      // eslint-disable-next-line no-await-in-loop
      await c.query(
        `UPDATE procurement.market_notice SET attempts = attempts + 1, last_error = $2, status = CASE WHEN attempts + 1 >= 3 THEN 'failed' ELSE 'pending' END WHERE notice_id = $1`,
        [n.notice_id, String(e && e.message).slice(0, 300)],
      );
    }
  }
  return sent;
}

function start() {
  // eslint-disable-next-line global-require
  const { withServiceRole } = require('../db/pool');
  require('./jobs').schedule('market-open-email', 60e3, () => withServiceRole((c) => flush(c)), { firstDelayMs: 20e3 }); // eslint-disable-line global-require
}

module.exports = { enqueue, summary, flush, compose, start };
