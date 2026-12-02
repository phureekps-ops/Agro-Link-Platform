/**
 * AgroLink WorkOS — แจ้งเตือนและการยกระดับ (Spec §11) · grant_workos_phase2.sql
 *
 *   แจ้งทันทีจากเหตุการณ์ (มอบหมายงาน ส่งตรวจ ผลตรวจรับ ส่งผล KPI ขอเบิก ฯลฯ) — notify() ในธุรกรรมเดียวกับการเปลี่ยนแปลง
 *   แจ้งตามเวลา (sweep ทุกชั่วโมง): ใกล้ครบกำหนด · เกินกำหนด (ผู้รับผิดชอบ + หัวหน้า) · รอตรวจรับนาน · milestone ล่าช้า /
 *     dependency ติด (PMO) · Critical Risk และเรื่องรอตัดสินใจเกิน SLA (CEO) · รอบส่ง KPI · ดีลที่เลยนัดถัดไป
 *     dedupe_key กันแจ้งซ้ำ (เช่น งานเกินกำหนดแจ้งวันที่ 1, 3, 7 แล้วทุก 7 วัน)
 *   อีเมล: ส่งเป็นสรุปต่อคนทุก 5 นาที เมื่อตั้ง SMTP_HOST (+ SMTP_USER/SMTP_PASS, MAIL_FROM) · ไม่ตั้ง = แจ้งในระบบอย่างเดียว
 *     ผู้ใช้ปิดอีเมลของตัวเองได้ (app_user.email_notifications)
 */
const { withServiceRole } = require('../db/pool');
const W = require('./workos');

// ---------------------------------------------------------------------------
// บันทึกแจ้งเตือน
// ---------------------------------------------------------------------------
/**
 * notify(c, userIds, { kind, title, body, link, severity, entity_type, entity_id, dedupe_key, exclude })
 * ส่งเฉพาะผู้ใช้ที่ยังใช้งาน · exclude = ไม่แจ้งผู้ที่ทำรายการเอง · คืนจำนวนที่เพิ่มจริง
 */
async function notify(c, userIds, n) {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean))].filter((id) => id !== n.exclude);
  if (!ids.length) return 0;
  const r = await c.query(
    `INSERT INTO workos.notification (user_id, kind, severity, title, body, link, entity_type, entity_id, dedupe_key)
     SELECT u.user_id, $2, $3, $4, $5, $6, $7, $8, $9 FROM workos.app_user u WHERE u.user_id = ANY($1::uuid[]) AND u.active
     ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
    [ids, n.kind, n.severity || 'info', String(n.title).slice(0, 300), n.body ? String(n.body).slice(0, 2000) : null,
      n.link || null, n.entity_type || null, n.entity_id == null ? null : String(n.entity_id), n.dedupe_key || null],
  );
  return r.rowCount;
}

// ผู้รับตามบทบาท
const ids = (rows) => rows.map((r) => r.user_id);
async function usersByRole(c, roles) {
  return ids((await c.query('SELECT user_id FROM workos.app_user WHERE active AND role = ANY($1::text[])', [roles])).rows);
}
async function directorOf(c, deptId) {
  if (!deptId) return [];
  return ids((await c.query(
    `SELECT u.user_id FROM workos.department d JOIN workos.app_user u ON u.user_id = d.director_user_id AND u.active WHERE d.department_id = $1`, [deptId],
  )).rows);
}
async function financeUsers(c) {
  return ids((await c.query(
    `SELECT u.user_id FROM workos.app_user u LEFT JOIN workos.department d ON d.department_id = u.department_id
      WHERE u.active AND u.role <> 'board' AND (u.role = 'finance' OR d.code = 'FIN')`,
  )).rows);
}
/** ผู้อนุมัติ KPI ตามกติกา W.kpiApproveDenied (approver ที่กำหนด / ผอ.ฝ่าย / PMO+CEO / CEO) */
async function kpiApprovers(c, k) {
  if (k.approver_id) return [k.approver_id];
  if (k.level === 'individual') { const d = await directorOf(c, k.department_id); return d.length ? d : usersByRole(c, ['pmo', 'ceo']); }
  if (k.level === 'department') return usersByRole(c, ['pmo', 'ceo']);
  return usersByRole(c, ['ceo']);
}

async function settings(c) {
  const out = { due_soon_days: 2, review_reminder_days: 3, decision_sla_days: 7, deal_stale_days: 14 };
  try {
    (await c.query('SELECT key, value FROM workos.setting')).rows.forEach((r) => { if (typeof r.value === 'number') out[r.key] = r.value; });
  } catch (e) { /* ยังไม่รัน migration */ }
  return out;
}

// ---------------------------------------------------------------------------
// sweep ตามเวลา
// ---------------------------------------------------------------------------
/** แจ้งซ้ำวันที่ 1, 3, 7 แล้วทุก 7 วัน */
const remindDay = (days) => days === 1 || days === 3 || (days >= 7 && days % 7 === 0);
/** สัปดาห์ (จันทร์) ของวันที่ 'YYYY-MM-DD' ใช้เป็น dedupe รายสัปดาห์ */
function weekOf(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
const fmt = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d).slice(0, 10));

async function sweep(c, now = new Date()) {
  const today = W.bangkokToday(now);
  const cfg = await settings(c);
  const out = {};
  const add = (k, n) => { out[k] = (out[k] || 0) + n; };

  // 1) ใกล้ครบกำหนด → ผู้รับผิดชอบ (ครั้งเดียวต่อกำหนดส่ง)
  const soon = (await c.query(
    `SELECT task_id, code, title, assignee_id, due_date FROM workos.task
      WHERE status IN ('not_started', 'in_progress', 'changes_requested', 'on_hold') AND assignee_id IS NOT NULL
        AND due_date BETWEEN $1::date AND $1::date + $2::int`, [today, cfg.due_soon_days],
  )).rows;
  for (const t of soon) {
    add('due_soon', await notify(c, t.assignee_id, {
      kind: 'task.due_soon', severity: 'warning', title: `ใกล้ครบกำหนด: ${t.code} ${t.title}`, body: `กำหนดส่ง ${fmt(t.due_date)}`,
      link: `#task/${t.task_id}`, entity_type: 'task', entity_id: t.task_id, dedupe_key: `task.due_soon:${t.task_id}:${fmt(t.due_date)}`,
    }));
  }

  // 2) เกินกำหนด → ผู้รับผิดชอบ + ผอ.ฝ่าย
  const overdue = (await c.query(
    `SELECT t.task_id, t.code, t.title, t.assignee_id, t.department_id, t.due_date, ($1::date - t.due_date) AS days
       FROM workos.task t WHERE t.status NOT IN ('completed', 'cancelled') AND t.due_date < $1::date`, [today],
  )).rows;
  for (const t of overdue) {
    if (!remindDay(Number(t.days))) continue;
    const to = [t.assignee_id, ...(await directorOf(c, t.department_id))];
    add('overdue', await notify(c, to, {
      kind: 'task.overdue', severity: Number(t.days) >= 7 ? 'critical' : 'warning', title: `เกินกำหนด ${t.days} วัน: ${t.code} ${t.title}`,
      body: `กำหนดส่ง ${fmt(t.due_date)}`, link: `#task/${t.task_id}`, entity_type: 'task', entity_id: t.task_id,
      dedupe_key: `task.overdue:${t.task_id}:${today}`,
    }));
  }

  // 3) รอตรวจรับนาน → ผู้ตรวจรับ
  const waiting = (await c.query(
    `SELECT t.task_id, t.code, t.title, t.reviewer_id, (($1::date) - (max(x.created_at) AT TIME ZONE 'Asia/Bangkok')::date) AS days
       FROM workos.task t JOIN workos.task_update x ON x.task_id = t.task_id AND x.kind = 'status' AND x.status_to = 'pending_review'
      WHERE t.status = 'pending_review' AND t.reviewer_id IS NOT NULL GROUP BY t.task_id`, [today],
  )).rows;
  for (const t of waiting) {
    const d = Number(t.days);
    if (d < cfg.review_reminder_days || (d - cfg.review_reminder_days) % 7 !== 0) continue;
    add('review_waiting', await notify(c, t.reviewer_id, {
      kind: 'task.review_waiting', severity: 'warning', title: `รอท่านตรวจรับ ${d} วัน: ${t.code} ${t.title}`,
      link: `#task/${t.task_id}`, entity_type: 'task', entity_id: t.task_id, dedupe_key: `task.review_waiting:${t.task_id}:${today}`,
    }));
  }

  const pmo = await usersByRole(c, ['pmo']);
  const ceo = await usersByRole(c, ['ceo']);

  // 4) milestone ล่าช้า → PMO + ผู้จัดการโครงการ (ครั้งเดียวต่อวันคาดการณ์)
  const slipping = (await c.query(
    `SELECT x.milestone_id, x.name, x.planned_date, x.forecast_date, p.project_id, p.code, p.manager_id
       FROM workos.milestone x JOIN workos.project p ON p.project_id = x.project_id
      WHERE x.status NOT IN ('done', 'cancelled') AND p.status NOT IN ('completed', 'cancelled')
        AND (coalesce(x.forecast_date, x.planned_date) > x.planned_date OR x.planned_date < $1::date)`, [today],
  )).rows;
  for (const m of slipping) {
    const key = m.forecast_date && fmt(m.forecast_date) > fmt(m.planned_date) ? fmt(m.forecast_date) : `late:${weekOf(today)}`;
    add('milestone', await notify(c, [...pmo, m.manager_id], {
      kind: 'milestone.slipping', severity: 'warning', title: `Milestone ล่าช้า: ${m.code} · ${m.name}`,
      body: `แผน ${fmt(m.planned_date)}${m.forecast_date ? ` → คาดการณ์ ${fmt(m.forecast_date)}` : ' · ยังไม่ปิด'}`,
      link: `#project/${m.project_id}`, entity_type: 'milestone', entity_id: m.milestone_id, dedupe_key: `milestone.slip:${m.milestone_id}:${key}`,
    }));
  }

  // 5) งานติด dependency ที่เกินกำหนด / ระบุสิ่งที่ติดขัด → PMO (สัปดาห์ละครั้ง)
  const blocked = (await c.query(
    `SELECT t.task_id, t.code, t.title, t.blocked_reason FROM workos.task t
      WHERE t.status NOT IN ('completed', 'cancelled') AND (t.blocked_reason IS NOT NULL OR EXISTS (
        SELECT 1 FROM workos.task_dependency td JOIN workos.task dt ON dt.task_id = td.depends_on_id
         WHERE td.task_id = t.task_id AND dt.status NOT IN ('completed', 'cancelled') AND dt.due_date < $1::date))`, [today],
  )).rows;
  for (const t of blocked) {
    add('blocked', await notify(c, pmo, {
      kind: 'task.blocked', severity: 'warning', title: `งานติดขัด: ${t.code} ${t.title}`,
      body: t.blocked_reason || 'รองานที่ต้องเสร็จก่อนซึ่งเกินกำหนด', link: `#task/${t.task_id}`, entity_type: 'task', entity_id: t.task_id,
      dedupe_key: `task.blocked:${t.task_id}:${weekOf(today)}`,
    }));
  }

  // 6) Critical Risk ที่ยังเปิด → CEO (ครั้งเดียวต่อรายการ)
  const crit = (await c.query(`SELECT record_id, title FROM workos.risk WHERE severity = 'critical' AND status <> 'closed'`)).rows;
  for (const r of crit) {
    add('critical_risk', await notify(c, ceo, {
      kind: 'risk.critical', severity: 'critical', title: `Critical Risk: ${r.title}`, link: '#overview',
      entity_type: 'risk', entity_id: r.record_id, dedupe_key: `risk.critical:${r.record_id}`,
    }));
  }

  // 7) เรื่องรอตัดสินใจเกิน SLA (เลยกำหนด หรือค้างเกิน N วันถ้าไม่มีกำหนด) → CEO (สัปดาห์ละครั้ง)
  const late = (await c.query(
    `SELECT decision_id, title, due_date FROM workos.decision WHERE status = 'pending'
        AND (due_date < $1::date OR (due_date IS NULL AND created_at < now() - make_interval(days => $2::int)))`, [today, cfg.decision_sla_days],
  )).rows;
  for (const x of late) {
    add('decision_sla', await notify(c, ceo, {
      kind: 'decision.sla', severity: 'critical', title: `เรื่องรอตัดสินใจเกินกำหนด: ${x.title}`,
      body: x.due_date ? `ต้องการคำตอบภายใน ${fmt(x.due_date)}` : null, link: '#overview', entity_type: 'decision', entity_id: x.decision_id,
      dedupe_key: `decision.sla:${x.decision_id}:${weekOf(today)}`,
    }));
  }

  // 8) รอบส่ง KPI: 3 วันสุดท้ายของเดือน (รอบเดือนนี้) และ 5 วันแรก (รอบเดือนที่แล้ว) → เจ้าของ KPI หรือ ผอ.ฝ่าย
  const day = Number(today.slice(8, 10));
  const range = W.periodRange(today.slice(0, 7));
  let due = null;
  if (W.daysBetween(today, range.end) <= 2) due = today.slice(0, 7);
  else if (day <= 5) { const p = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); p.setUTCMonth(p.getUTCMonth() - 1); due = p.toISOString().slice(0, 7); }
  if (due) {
    const q = `${due.slice(0, 4)}-Q${Math.floor((Number(due.slice(5, 7)) - 1) / 3) + 1}`;
    const quarterEnd = ['03', '06', '09', '12'].includes(due.slice(5, 7));
    const missing = (await c.query(
      `SELECT k.kpi_id, k.code, k.name, k.owner_id, k.department_id, k.frequency FROM workos.kpi k
        WHERE k.active AND (k.frequency = 'monthly' OR $3::boolean) AND (k.created_at AT TIME ZONE 'Asia/Bangkok')::date <= $4::date
          AND NOT EXISTS (SELECT 1 FROM workos.kpi_result r WHERE r.kpi_id = k.kpi_id
                           AND r.period = CASE WHEN k.frequency = 'monthly' THEN $1 ELSE $2 END AND r.status IN ('submitted', 'approved'))`,
      [due, q, quarterEnd, W.periodRange(due).end],
    )).rows;
    for (const k of missing) {
      const p = k.frequency === 'monthly' ? due : q;
      const to = k.owner_id ? [k.owner_id] : await directorOf(c, k.department_id);
      add('kpi_due', await notify(c, to, {
        kind: 'kpi.due', severity: 'warning', title: `ถึงรอบส่งผล KPI ${k.code} (${p})`, body: k.name, link: '#kpi',
        entity_type: 'kpi', entity_id: k.kpi_id, dedupe_key: `kpi.due:${k.kpi_id}:${p}`,
      }));
    }
  }

  // 9) ดีลเลยนัดถัดไป → เจ้าของดีล
  try {
    const deals = (await c.query(
      `SELECT deal_id, code, name, owner_id, next_step, next_step_date FROM workos.deal
        WHERE stage NOT IN ('revenue', 'lost') AND owner_id IS NOT NULL AND next_step_date < $1::date`, [today],
    )).rows;
    for (const d of deals) {
      add('deal_next', await notify(c, d.owner_id, {
        kind: 'deal.next_step', severity: 'warning', title: `เลยนัดถัดไปของดีล ${d.code} ${d.name}`, body: d.next_step,
        link: `#deal/${d.deal_id}`, entity_type: 'deal', entity_id: d.deal_id, dedupe_key: `deal.next:${d.deal_id}:${fmt(d.next_step_date)}`,
      }));
    }
  } catch (e) { if (e.code !== '42P01') throw e; }
  return out;
}

// ---------------------------------------------------------------------------
// อีเมล (สรุปต่อคน)
// ---------------------------------------------------------------------------
function mailConfigured(env = process.env) {
  return Boolean(env.SMTP_HOST && (env.MAIL_FROM || env.SMTP_USER));
}
let transport = null;
let sender = null; // ทดสอบ: setSender(fn)
function setSender(fn) { sender = fn; }
async function sendMail(msg) {
  if (sender) return sender(msg);
  if (!transport) {
    const nodemailer = require('nodemailer'); // eslint-disable-line global-require
    const port = Number(process.env.SMTP_PORT || 465);
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST, port, secure: port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  }
  return transport.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, ...msg });
}
const appUrl = () => String(process.env.WORKOS_APP_URL || 'https://www.agrolinkthai.com/workos/app.html').replace(/#.*$/, '');
const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/** รวมแจ้งเตือนที่ยังไม่ได้ส่งอีเมลเป็นฉบับเดียวต่อคน · คืนจำนวนอีเมลที่ส่ง */
async function flushEmail(c, { force = false } = {}) {
  if (!force && !sender && !mailConfigured()) return 0;
  const rows = (await c.query(
    `SELECT n.notification_id, n.title, n.body, n.link, n.severity, u.user_id, u.email, u.display_name
       FROM workos.notification n JOIN workos.app_user u ON u.user_id = n.user_id
      WHERE n.emailed_at IS NULL AND n.read_at IS NULL AND n.created_at > now() - interval '2 days' AND u.active AND u.email_notifications
      ORDER BY u.user_id, n.notification_id LIMIT 2000`,
  )).rows;
  const byUser = new Map();
  rows.forEach((r) => { if (!byUser.has(r.user_id)) byUser.set(r.user_id, []); byUser.get(r.user_id).push(r); });
  let sent = 0;
  for (const list of byUser.values()) {
    const u = list[0];
    const base = appUrl();
    const subject = list.length === 1 ? `[AgroLink WorkOS] ${list[0].title}` : `[AgroLink WorkOS] มี ${list.length} รายการแจ้งเตือน`;
    const text = [`เรียน ${u.display_name}`, '', ...list.map((n) => `• ${n.title}${n.body ? ` — ${n.body}` : ''}\n  ${base}${n.link || ''}`), '',
      'ปิดการรับอีเมลได้ที่เมนูแจ้งเตือนใน WorkOS'].join('\n');
    const html = `<p>เรียน ${escHtml(u.display_name)}</p><ul>${list.map((n) => `<li><a href="${escHtml(base + (n.link || ''))}">${escHtml(n.title)}</a>${n.body ? `<br><small>${escHtml(n.body)}</small>` : ''}</li>`).join('')}</ul>
      <p style="color:#777;font-size:12px">AgroLink WorkOS · ปิดการรับอีเมลได้ที่เมนูแจ้งเตือน</p>`;
    try {
      await sendMail({ to: u.email, subject: subject.slice(0, 200), text, html });
      await c.query('UPDATE workos.notification SET emailed_at = now() WHERE notification_id = ANY($1::bigint[])', [list.map((n) => n.notification_id)]);
      sent += 1;
    } catch (e) {
      console.error('[workos-email] send failed:', e && e.message);
    }
  }
  return sent;
}

let started = false;
function start() {
  if (started) return;
  started = true;
  const jobs = require('./jobs'); // eslint-disable-line global-require
  jobs.schedule('workos-notify-sweep', 60 * 60 * 1000, () => withServiceRole((c) => sweep(c)), { firstDelayMs: 2 * 60 * 1000 });
  if (mailConfigured()) jobs.schedule('workos-email', 5 * 60 * 1000, () => withServiceRole((c) => flushEmail(c)), { firstDelayMs: 3 * 60 * 1000 });
}

module.exports = {
  notify, usersByRole, directorOf, financeUsers, kpiApprovers, settings, sweep, flushEmail, mailConfigured, setSender, sendMail, start, remindDay, weekOf,
};
