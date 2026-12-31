/**
 * แจ้งผู้เกี่ยวข้องเรื่องเหตุขัดข้อง/รถสำรอง (ระบบขนส่งรวม ช่วง 5): add() ในธุรกรรมเดียวกับเหตุการณ์ → flush() ส่งทุก 15 วินาที
 * LINE ที่ผูกกับบัญชี (เมื่อตั้ง LINE_CHANNEL_ACCESS_TOKEN) + อีเมลรับแจ้งเตือนขององค์กร (เมื่อตั้ง SMTP_HOST) · องค์กรตัวอย่าง [DEMO] ไม่ส่ง
 */
const mail = require('./workosNotify');
const line = require('./dairyNotify');

const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, '');
/** ผู้รับแจ้งเตือนจากชนิดบัญชี · member = สมาชิกทั่วไปที่ยังไม่เปิดบริการ (lib/family.js) */
const who = (type, id) => ({ [{ farmer: 'farmer', member: 'member' }[type] || 'org']: id });
/** to = { org, farmer, member } */
async function add(c, to, w, title, body, path = null) {
  if (!to || (!to.org && !to.farmer && !to.member)) return;
  if (to.member) { await c.query('INSERT INTO logistics.work_notice (member_id, work_kind, work_id, title, body, path) VALUES ($1, $2, $3, $4, $5, $6)', [to.member, w.kind, w.id, title, body, path && path.replace(/^\/market\.html(?=#|$)/, '/market.html?from=consumer&as=member')]); return; }
  await c.query('INSERT INTO logistics.work_notice (org_id, farmer_id, work_kind, work_id, title, body, path) VALUES ($1, $2, $3, $4, $5, $6, $7)', [to.org || null, to.org ? null : to.farmer, w.kind, w.id, title, body, path]);
}
async function flush(c) {
  const useLine = line.lineConfigured(); const useMail = mail.mailConfigured();
  if (!useLine && !useMail) return 0;
  // ข้อความเก่ากว่า 2 ชั่วโมงไม่ส่งย้อนหลัง (เพิ่งเปิดช่องทาง/ระบบหยุดไปนาน)
  const rows = (await c.query(
    `UPDATE logistics.work_notice n SET sent_at = now() WHERE notice_id IN (SELECT notice_id FROM logistics.work_notice WHERE sent_at IS NULL ORDER BY notice_id LIMIT 50 FOR UPDATE SKIP LOCKED)
     RETURNING n.*, now() - n.created_at > interval '2 hours' AS stale, procurement.is_demo_org(n.org_id) AS demo, (SELECT notify_email FROM identity.organization WHERE org_id = n.org_id) AS email`,
  )).rows.filter((n) => !n.stale && !n.demo);
  let sent = 0;
  for (const n of rows) {
    if (n.member_id) n.email = (await c.query('SELECT email FROM membership.member WHERE member_id = $1', [n.member_id])).rows[0].email; // eslint-disable-line no-await-in-loop
    const text = [n.title, n.body, n.path ? site() + n.path : ''].filter(Boolean).join('\n'); const jobs = [];
    if (useLine) {
      // eslint-disable-next-line no-await-in-loop
      const ids = (await c.query(
        `SELECT DISTINCT i.value FROM authn.login_identity i WHERE i.kind = 'line' AND i.revoked_at IS NULL AND ((i.subject_type = 'organization' AND i.subject_id = $1) OR (i.subject_type = 'farmer' AND i.subject_id = $2) OR (i.subject_type = 'member' AND i.subject_id = $4)
            OR (i.subject_type = 'organization_member' AND i.subject_id IN (SELECT m.member_id FROM identity.organization_member m JOIN identity.subject_role s ON s.subject_type = 'organization_member' AND s.subject_id = m.member_id AND s.role_code = ANY($3::text[])
                WHERE m.org_id = $1 AND m.status = 'Active')))`, [n.org_id, n.farmer_id, ['freight_ask', 'queue_drop', 'queue_return', 'queue_ship'].includes(n.work_kind) ? ['logistics.dispatcher', 'logistics.queue'] : ['logistics.dispatcher'], n.member_id || null],
      )).rows;
      ids.forEach((i) => jobs.push(line.pushText(i.value, text).then((r) => { if (!r.ok) throw new Error(r.error); })));
    }
    if (useMail && n.email) jobs.push(mail.sendMail({ to: n.email, subject: `[AgroLink] ${n.title}`, text }));
    // eslint-disable-next-line no-await-in-loop
    for (const r of await Promise.allSettled(jobs)) { if (r.status === 'fulfilled') sent += 1; else console.error('[work-notice] failed', n.notice_id, r.reason && r.reason.message); }
  }
  return sent;
}
module.exports = { add, who, flush };
