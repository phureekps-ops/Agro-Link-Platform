/**
 * แจ้งข้อเสนองานถึงผู้ขนส่ง (ระบบขนส่งรวม ช่วง 4) — LINE ที่ผูกไว้กับบัญชี (เมื่อตั้ง LINE_CHANNEL_ACCESS_TOKEN) และอีเมลรับแจ้งเตือน (เมื่อตั้ง SMTP_HOST)
 * ส่งถึงบัญชีองค์กรและพนักงานบทบาทผู้รับงานและจัดรถ · ข้อเสนอละครั้งเดียว (ไม่ส่งซ้ำ) · หมดเวลาแล้วไม่ส่ง
 * ไม่ได้ตั้งช่องทางใดเลย = ข้อเสนอแสดงในพอร์ทัลขนส่งอย่างเดียว
 */
const mail = require('./workosNotify');
const line = require('./dairyNotify');

const site = () => String(process.env.PUBLIC_SITE_URL || 'https://www.agrolinkthai.com').replace(/\/+$/, '');
const th = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const text = (o) => [`🚚 มีงานขนส่งเสนอถึงท่าน ${o.job_no}`, `${o.origin_province} → ${o.dest_province} · ${o.cargo_desc} ${Number(o.weight_tons)} ตัน`, `รับสินค้า ${th(o.plan_start_at)} · รถ ${o.license_plate}`,
  `ค่าขนส่ง ${Number(o.price).toLocaleString('th-TH')} บาท`, `ตอบภายใน ${th(o.expires_at)} น.`, `${site()}/logistics/dashboard.html?page=job-offers`].join('\n');

async function flush(c) {
  const useLine = line.lineConfigured(); const useMail = mail.mailConfigured();
  if (!useLine && !useMail) return 0;
  const rows = (await c.query(
    `UPDATE logistics.dispatch_offer o SET notified_at = now() FROM procurement.transport_job j, logistics.dispatch_run r, logistics.carrier_vehicle v, identity.organization g
      WHERE o.offer_id IN (SELECT offer_id FROM logistics.dispatch_offer WHERE status = 'offered' AND notified_at IS NULL AND expires_at > now() ORDER BY offered_at LIMIT 50 FOR UPDATE SKIP LOCKED)
        AND j.job_id = o.job_id AND r.job_id = o.job_id AND v.carrier_vehicle_id = o.carrier_vehicle_id AND g.org_id = o.org_id
      RETURNING o.offer_id, o.org_id, o.price, o.expires_at, j.job_no, j.origin_province, j.dest_province, j.cargo_desc, j.weight_tons, r.plan_start_at, v.license_plate, g.notify_email, procurement.is_demo_org(o.org_id) AS demo`,
  )).rows.filter((o) => !o.demo);
  let sent = 0;
  for (const o of rows) {
    const jobs = [];
    if (useLine) {
      // eslint-disable-next-line no-await-in-loop
      const ids = (await c.query(
        `SELECT DISTINCT i.value FROM authn.login_identity i WHERE i.kind = 'line' AND i.revoked_at IS NULL AND ((i.subject_type = 'organization' AND i.subject_id = $1)
            OR (i.subject_type = 'organization_member' AND i.subject_id IN (SELECT m.member_id FROM identity.organization_member m JOIN identity.subject_role s ON s.subject_type = 'organization_member' AND s.subject_id = m.member_id AND s.role_code = 'logistics.dispatcher'
                WHERE m.org_id = $1 AND m.status = 'Active')))`, [o.org_id],
      )).rows;
      ids.forEach((i) => jobs.push(line.pushText(i.value, text(o)).then((r) => { if (!r.ok) throw new Error(r.error); })));
    }
    if (useMail && o.notify_email) jobs.push(mail.sendMail({ to: o.notify_email, subject: `[AgroLink] งานขนส่งเสนอถึงท่าน ${o.job_no} — ตอบภายใน ${th(o.expires_at)}`, text: text(o) }));
    // eslint-disable-next-line no-await-in-loop
    for (const r of await Promise.allSettled(jobs)) { if (r.status === 'fulfilled') sent += 1; else console.error('[dispatch] notify failed', o.job_no, r.reason && r.reason.message); }
  }
  return sent;
}
module.exports = { flush, text };
