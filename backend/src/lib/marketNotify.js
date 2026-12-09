/**
 * อีเมลแจ้งเปิดตลาดประมูล (db/grant_market_open_schedule.sql)
 *   เมื่อทีมงานอนุมัติ/ตั้งตลาด (lib/marketApproval.approve) → enqueue ในธุรกรรมเดียวกัน:
 *     ผู้ซื้อ (สหกรณ์ผู้ขอ) 1 ฉบับ + ผู้ขายทุกราย — เชิญเฉพาะราย = ผู้ที่ถูกเชิญ · เปิดทั่วไป = ผู้ขายที่ยืนยันแล้วและมีบทบาทตรงกับตลาด
 *     องค์กรที่ยังไม่ได้ตั้งอีเมล (identity.organization.notify_email) บันทึกเป็น no_email ให้ทีมงานเห็นจำนวน
 *   ส่งทีละชุด (สูงสุด 50 ฉบับ/นาที) เมื่อตั้ง SMTP_HOST ชุดเดียวกับ WorkOS (lib/workosNotify.sendMail) · ส่งไม่สำเร็จลองใหม่ได้ 3 ครั้ง ·
 *   ตลาดปิดแล้วยังไม่ได้ส่ง = expired
 *   ผู้ขายในตลาดข้าว/วัตถุดิบไม่เห็นชื่อผู้ซื้อ (เหมือนหน้าเว็บ) · ประกาศ RFQ แสดงชื่อผู้ประกาศได้ (หน้าเว็บแสดงอยู่แล้ว)
 *   แนบเอกสารประกอบตลาด (grant_market_terms.sql): PDF ข้อกำหนดสินค้า มาตรฐาน และเงื่อนไขของผู้ซื้อ + ไฟล์มาตรฐาน + ไฟล์ที่ผู้ซื้อแนบ
 *   (รวมไม่เกิน 15 MB ต่อฉบับ — เกินแล้วให้ดาวน์โหลดในพอร์ทัล) · สรุปสเปค/มาตรฐาน/เงื่อนไขไว้ในเนื้ออีเมลด้วย
 */
const mail = require('./workosNotify');

const BATCH = 50;
const MAX_ATTACH = 15 * 1024 * 1024;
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
function termsLines(v) {
  if (!v) return [];
  const out = ['', '— ข้อกำหนดสินค้า มาตรฐาน และเงื่อนไขของผู้ซื้อ —'];
  const sp = v.spec || {};
  out.push(`สเปค: ${sp.name || '-'}${sp.grade ? ` · เกรด ${sp.grade}` : ''}${sp.packaging ? ` · บรรจุ ${sp.packaging}` : ''}`);
  (sp.parameters || []).slice(0, 12).forEach((p) => {
    const u = p.unit ? ` ${p.unit}` : '';
    const r = p.min !== null && p.max !== null ? `${p.min}–${p.max}${u}` : p.min !== null ? `≥ ${p.min}${u}` : p.max !== null ? `≤ ${p.max}${u}` : 'ระบุผลตรวจ';
    out.push(`  • ${p.name}: ${r}${p.method ? ` (${p.method})` : ''}`);
  });
  if ((sp.parameters || []).length > 12) out.push(`  • … อีก ${sp.parameters.length - 12} รายการ (ดูในเอกสารแนบ)`);
  if (v.standards.length) {
    out.push('มาตรฐานที่ใช้:');
    v.standards.forEach((x) => out.push(`  • ${x.code} — ${x.title}${x.url ? ` (${x.url})` : ''}`));
  } else if (sp.standard_reference) out.push(`มาตรฐานอ้างอิง: ${sp.standard_reference}`);
  const stdDocs = (v.attachments || []).filter((a) => a.is_standard);
  if (stdDocs.length) out.push(`เอกสารมาตรฐานที่ผู้ซื้อแนบ: ${stdDocs.map((a) => a.label || a.name).join(', ')} (แนบมากับอีเมลนี้)`);
  if (v.conditions.length) {
    out.push('เงื่อนไขเพิ่มเติม:');
    v.conditions.forEach((x) => out.push(`  • ${x.topic_th}: ${x.text.length > 300 ? `${x.text.slice(0, 300)}…` : x.text}`));
  }
  return out;
}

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
    ...termsLines(n.terms),
    n.attach_note || '',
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
    `SELECT n.notice_id, n.request_id, n.recipient, n.email, n.attempts, o.org_name, q.kind, q.opened_starts_at, q.opened_closes_at, b.org_name AS buyer_name,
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
  const cache = new Map();
  for (const n of rows) {
    // eslint-disable-next-line no-await-in-loop
    const pack = await packFor(c, cache, n.request_id, n.recipient === 'buyer' ? 'buyer' : 'seller');
    const msg = compose({ ...n, terms: pack.view, attach_note: pack.note });
    try {
      // eslint-disable-next-line no-await-in-loop
      await mail.sendMail({ to: n.email, subject: msg.subject, text: msg.text, attachments: pack.attachments });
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

/** เอกสารแนบต่อคำขอ+บทบาท (สร้างครั้งเดียวต่อรอบการส่ง) */
async function packFor(c, cache, requestId, role) {
  const key = `${requestId}:${role}`;
  if (cache.has(key)) return cache.get(key);
  // eslint-disable-next-line global-require
  const MT = require('./marketTerms');
  let out = { view: null, attachments: [], note: '' };
  try {
    const q = (await c.query('SELECT * FROM procurement.market_open_request WHERE request_id = $1', [requestId])).rows[0];
    const v = await MT.view(c, q, role);
    // eslint-disable-next-line global-require
    const pdf = await require('./marketTermsPdf').render(v);
    const attachments = [{ filename: 'ข้อกำหนดสินค้าและเงื่อนไขตลาด.pdf', content: pdf, contentType: 'application/pdf' }];
    let size = pdf.length; const skipped = [];
    const files = [
      ...v.standards.filter((x) => x.file_id).map((x) => ({ file_id: x.file_id, name: x.file_name || `${x.code}.pdf` })),
      ...v.attachments.map((a) => ({ file_id: a.file_id, name: a.name })),
    ];
    for (const f of files) {
      // eslint-disable-next-line no-await-in-loop
      const meta = (await c.query('SELECT content_type, storage_path, byte_size FROM storage.file_object WHERE file_id = $1', [f.file_id])).rows[0];
      if (!meta || size + meta.byte_size > MAX_ATTACH) { skipped.push(f.name); continue; }
      // eslint-disable-next-line global-require, no-await-in-loop
      const buf = await require('./storage').readFile(meta.storage_path).catch(() => null);
      if (!buf) { skipped.push(f.name); continue; }
      attachments.push({ filename: f.name, content: buf, contentType: meta.content_type });
      size += buf.length;
    }
    out = {
      view: v, attachments,
      note: `เอกสารแนบ: ข้อกำหนดสินค้าและเงื่อนไขตลาด (PDF)${attachments.length > 1 ? ` + ไฟล์มาตรฐาน/เอกสารของผู้ซื้อ ${attachments.length - 1} ไฟล์` : ''}${skipped.length ? ` · ดาวน์โหลดในพอร์ทัลอีก ${skipped.length} ไฟล์ (${skipped.join(', ')})` : ''}`,
    };
  } catch (e) {
    console.error('[market-open-email] attachments', e.message);
  }
  cache.set(key, out);
  return out;
}

function start() {
  // eslint-disable-next-line global-require
  const { withServiceRole } = require('../db/pool');
  require('./jobs').schedule('market-open-email', 60e3, () => withServiceRole((c) => flush(c)), { firstDelayMs: 20e3 }); // eslint-disable-line global-require
}

module.exports = { enqueue, summary, flush, compose, start };
