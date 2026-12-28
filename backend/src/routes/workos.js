/**
 * AgroLink WorkOS API — mount ที่ /workos (grant_workos.sql, src/lib/workos.js)
 *
 * เข้าสู่ระบบ: Google (@agrolinkthai.com เท่านั้น) — ต้องมีชื่อในระบบก่อน (ผู้ดูแลเพิ่มในหน้า Administration)
 *   อีเมลใน WORKOS_ADMIN_EMAILS เข้าครั้งแรกได้เลยและเป็นผู้ดูแลระบบ (ไว้ตั้งค่าครั้งแรก)
 *   token ของ WorkOS เซ็นด้วยคีย์แยก (typ 'workos') ใช้กับ API ของแพลตฟอร์มไม่ได้ และกลับกัน
 *
 *   GET  /workos/auth/config · POST /workos/auth/google/start · GET /workos/auth/google/callback · POST /workos/auth/exchange
 *   GET  /workos/me
 *   /workos/dashboard/{executive,pmo,department/:id,me}?period=YYYY-MM
 *   /workos/projects · /workos/milestones · /workos/tasks (+status/review/updates/evidence/dependencies, tasks.csv)
 *   /workos/kpis (+results/:period, review) · /workos/risks · /workos/decisions (+decide)
 *   /workos/admin/{users,departments} · /workos/audit
 *   Phase 2 (แจ้งเตือน · OKR · Finance · Pipeline): routes/workosPhase2.js
 */
const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');

const { withServiceRole } = require('../db/pool');
const A = require('../lib/authn');
const W = require('../lib/workos');
const H = require('../lib/httpSecurity');
const storage = require('../lib/storage');
const N = require('../lib/workosNotify');
const MET = require('../lib/workosMetrics');

const router = express.Router();
const { fail } = A;
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

function db(fn) { return withServiceRole(fn); }
/** วันที่จาก pg (Date ที่เที่ยงคืนเวลาเครื่อง) → 'YYYY-MM-DD' */
const ds = (d) => {
  if (!d) return null;
  if (!(d instanceof Date)) return String(d).slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
function tx(fn) {
  return withServiceRole(async (c) => {
    await c.query('BEGIN');
    try { const out = await fn(c); await c.query('COMMIT'); return out; } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
  });
}
async function audit(c, actorId, action, type, id, before, after) {
  await c.query(
    'INSERT INTO workos.audit_log (actor_id, action, entity_type, entity_id, before_value, after_value) VALUES ($1, $2, $3, $4, $5, $6)',
    [actorId, action, type, id == null ? null : String(id), before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after)],
  );
}

// ---------------------------------------------------------------------------
// ตรวจข้อมูลที่ส่งมา
// ---------------------------------------------------------------------------
function str(v, field, { min = 0, max = 2000, required = false } = {}) {
  if (v == null || v === '') { if (required) fail(400, 'missing_field', { field }); return null; }
  if (typeof v !== 'string') fail(400, 'invalid_field', { field });
  const s = v.trim();
  if (s.length < min || s.length > max) fail(400, 'invalid_field', { field });
  return s || null;
}
function uuidOrNull(v, field) {
  if (v == null || v === '') return null;
  if (!isUuid(v)) fail(400, 'invalid_field', { field });
  return v;
}
function dateOrNull(v, field) {
  if (v == null || v === '') return null;
  if (!isDate(v)) fail(400, 'invalid_field', { field });
  return v;
}
function oneOf(v, list, field, dflt) {
  if (v == null || v === '') return dflt;
  if (!list.includes(v)) fail(400, 'invalid_field', { field, valid: list });
  return v;
}
function num(v, field) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > 1e14) fail(400, 'invalid_field', { field });
  return n;
}
function periodOf(req) {
  const p = req.query.period || W.currentPeriod();
  if (!W.periodRange(p)) fail(400, 'invalid_period');
  return p;
}

// ===========================================================================
// เข้าสู่ระบบด้วย Google
// ===========================================================================
const SESSION_KEY = () => A.subKey('workos-session');
const allowedDomain = () => String(process.env.WORKOS_ALLOWED_DOMAIN || 'agrolinkthai.com').toLowerCase();
const googleConfigured = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
const devLoginEnabled = () => process.env.NODE_ENV !== 'production' && process.env.WORKOS_DEV_LOGIN === '1';
const adminEmails = () => String(process.env.WORKOS_ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
function callbackUrl(req) {
  if (process.env.AUTH_CALLBACK_BASE) return `${process.env.AUTH_CALLBACK_BASE.replace(/\/+$/, '')}/workos/auth/google/callback`;
  const proto = String(req.get('x-forwarded-proto') || req.protocol).split(',')[0].trim();
  return `${proto}://${req.get('host')}/workos/auth/google/callback`;
}
function issueSession(user) {
  const ttl = process.env.WORKOS_SESSION_TTL || '12h';
  return {
    access_token: jwt.sign({ typ: 'workos', uid: user.user_id }, SESSION_KEY(), { expiresIn: ttl }),
    token_type: 'Bearer', expires_in: ttl, user_id: user.user_id, display_name: user.display_name, email: user.email,
  };
}

/** หา/รับรองผู้ใช้จากอีเมลบริษัท · คืน user หรือโยน error */
async function resolveLogin(c, { email, sub = null, name = null }) {
  const e = String(email || '').toLowerCase();
  if (!e.endsWith(`@${allowedDomain()}`)) fail(403, 'domain_not_allowed', { domain: allowedDomain() });
  let u = (await c.query(
    'SELECT * FROM workos.app_user WHERE ($1::text IS NOT NULL AND google_sub = $1) OR email = $2 ORDER BY (google_sub = $1) DESC NULLS LAST LIMIT 1', [sub, e],
  )).rows[0];
  if (!u && adminEmails().includes(e)) {
    u = (await c.query(
      `INSERT INTO workos.app_user (email, display_name, role, is_admin, google_sub) VALUES ($1, $2, 'employee', true, $3) RETURNING *`,
      [e, String(name || e.split('@')[0]).slice(0, 160).padEnd(2, '_'), sub],
    )).rows[0];
    await audit(c, u.user_id, 'user.bootstrap_admin', 'app_user', u.user_id, null, { email: e });
  }
  if (!u) fail(403, 'not_registered');
  if (!u.active) fail(403, 'account_inactive');
  if (sub && u.google_sub && u.google_sub !== sub) fail(403, 'google_account_mismatch');
  await c.query('UPDATE workos.app_user SET last_login_at = now(), google_sub = coalesce(google_sub, $2) WHERE user_id = $1', [u.user_id, sub]);
  return u;
}

router.get('/auth/config', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ google: googleConfigured(), dev_login: devLoginEnabled(), domain: allowedDomain() });
});

router.post('/auth/google/start', wrap(async (req, res) => {
  if (!googleConfigured()) fail(503, 'google_login_not_configured');
  const returnTo = String((req.body || {}).return_to || '');
  let ok = false;
  try { ok = H.isAllowedOrigin(new URL(returnTo).origin); } catch (e) { ok = false; }
  const origin = req.get('origin');
  if (ok && origin) ok = new URL(returnTo).origin === origin;
  if (!ok) fail(400, 'return_to_not_allowed');
  const nonce = A.randomToken(16);
  const state = A.signAux('wo_state', { r: returnTo, n: nonce }, '10m');
  const q = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: callbackUrl(req), response_type: 'code', scope: 'openid email profile',
    state, nonce, hd: allowedDomain(), prompt: 'select_account',
  });
  res.json({ url: `${process.env.GOOGLE_OAUTH_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth'}?${q}` });
}));

function decodeJwtPayload(token) {
  const part = String(token || '').split('.')[1];
  if (!part) throw new Error('bad_id_token');
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}
function backTo(returnTo, frag) { const u = new URL(returnTo); u.hash = frag; return u.toString(); }

router.get('/auth/google/callback', async (req, res) => {
  const st = A.verifyAux(String(req.query.state || ''), 'wo_state');
  if (!st) return res.status(400).type('html').send('<!doctype html><meta charset="utf-8"><p style="font-family:sans-serif">ลิงก์เข้าสู่ระบบหมดอายุ กรุณากลับไปหน้าเข้าสู่ระบบ AgroLink WorkOS แล้วลองใหม่</p>');
  if (req.query.error || !req.query.code) return res.redirect(302, backTo(st.r, 'wo_error=cancelled'));
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    let tok;
    try {
      const r = await fetch(process.env.GOOGLE_OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctrl.signal,
        body: new URLSearchParams({
          code: String(req.query.code), client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
          redirect_uri: callbackUrl(req), grant_type: 'authorization_code',
        }).toString(),
      });
      tok = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`google_token_${r.status}_${tok.error || ''}`);
    } finally { clearTimeout(timer); }
    // id_token มาจาก token endpoint ของ Google โดยตรงผ่าน TLS ด้วย client secret (OIDC Core §3.1.3.7) — ตรวจ claim ตามนี้
    const p = decodeJwtPayload(tok.id_token);
    const now = Math.floor(Date.now() / 1000);
    if (!['https://accounts.google.com', 'accounts.google.com'].includes(p.iss)) throw new Error('bad_iss');
    if (p.aud !== process.env.GOOGLE_CLIENT_ID) throw new Error('bad_aud');
    if (!p.exp || p.exp < now) throw new Error('expired');
    if (p.nonce !== st.n) throw new Error('bad_nonce');
    if (p.email_verified !== true && p.email_verified !== 'true') throw new Error('email_not_verified');
    if (String(p.hd || '').toLowerCase() !== allowedDomain()) {
      return res.redirect(302, backTo(st.r, 'wo_error=domain_not_allowed'));
    }
    const user = await tx((c) => resolveLogin(c, { email: p.email, sub: String(p.sub), name: p.name }));
    const code = A.randomToken(24);
    await db((c) => c.query(
      `INSERT INTO authn.exchange_code (code_hmac, payload, expires_at) VALUES ($1, $2, now() + interval '2 minutes')`,
      [A.hmacHex('xchg', code), { kind: 'workos', uid: user.user_id }],
    ));
    return res.redirect(302, backTo(st.r, `wo_code=${code}`));
  } catch (e) {
    const known = e.expose && e.expose.error;
    if (!known) console.error('[workos] google callback failed:', e.message);
    return res.redirect(302, backTo(st.r, `wo_error=${known || 'login_failed'}`));
  }
});

router.post('/auth/exchange', wrap(async (req, res) => {
  const code = String((req.body || {}).code || '');
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(code)) fail(400, 'exchange_invalid');
  const user = await tx(async (c) => {
    const h = A.hmacHex('xchg', code);
    const row = (await c.query(`SELECT payload, used_at, expires_at < now() AS expired FROM authn.exchange_code WHERE code_hmac = $1 FOR UPDATE`, [h])).rows[0];
    if (!row || row.used_at || row.expired || row.payload.kind !== 'workos') fail(400, 'exchange_invalid');
    await c.query('UPDATE authn.exchange_code SET used_at = now() WHERE code_hmac = $1', [h]);
    const u = (await c.query('SELECT * FROM workos.app_user WHERE user_id = $1', [row.payload.uid])).rows[0];
    if (!u || !u.active) fail(403, 'account_inactive');
    return u;
  });
  res.json(issueSession(user));
}));

// ทดสอบในเครื่องเท่านั้น (NODE_ENV ไม่ใช่ production และตั้ง WORKOS_DEV_LOGIN=1)
router.post('/auth/dev-login', wrap(async (req, res) => {
  if (!devLoginEnabled()) fail(404, 'not_found');
  const user = await tx((c) => resolveLogin(c, { email: (req.body || {}).email }));
  res.json(issueSession(user));
}));

// ---------------------------------------------------------------------------
async function requireWorkos(req, res, next) {
  const [scheme, token] = String(req.get('authorization') || '').split(' ');
  if (scheme !== 'Bearer' || !token) return res.status(401).json({ error: 'missing_bearer_token' });
  let p;
  try { p = jwt.verify(token, SESSION_KEY()); } catch (e) {
    return res.status(401).json({ error: e.name === 'TokenExpiredError' ? 'token_expired' : 'invalid_token' });
  }
  if (p.typ !== 'workos' || !isUuid(p.uid)) return res.status(401).json({ error: 'invalid_token' });
  try {
    const u = await db(async (c) => (await c.query(
      `SELECT u.*, d.code AS department_code, d.name AS department_name FROM workos.app_user u
         LEFT JOIN workos.department d ON d.department_id = u.department_id WHERE u.user_id = $1`, [p.uid],
    )).rows[0]);
    if (!u || !u.active) return res.status(401).json({ error: 'account_inactive' });
    req.wu = u;
    return next();
  } catch (e) { return next(e); }
}
router.use((req, res, next) => (req.path.startsWith('/auth/') ? next() : requireWorkos(req, res, next)));
router.use('/cost',require('./ceoCost').hq);
router.use('/feedback',require('./feedback').central);
const needAdmin = (req, _res, next) => (req.wu.is_admin ? next() : next(Object.assign(new Error('admin_required'), { status: 403, expose: { error: 'admin_required' } })));

// ===========================================================================
// ผู้ใช้ปัจจุบัน + รายชื่อที่ใช้ในฟอร์ม
// ===========================================================================
router.get('/member-groups',wrap(async(req,res)=>{
  if(!W.seesAll(req.wu))return res.status(403).json({error:'forbidden'});
  res.json(await db(c=>require('../lib/workosGroups').summary(c,req.query.region||'')));
}));
router.get('/me', wrap(async (req, res) => {
  const u = req.wu;
  const out = await db(async (c) => ({
    departments: (await c.query(
      `SELECT d.department_id, d.code, d.name, d.name_en, d.director_user_id, x.display_name AS director_name
         FROM workos.department d LEFT JOIN workos.app_user x ON x.user_id = d.director_user_id WHERE d.active ORDER BY d.sort_order, d.name`,
    )).rows,
    people: (await c.query(
      `SELECT user_id, display_name, position, role, department_id FROM workos.app_user WHERE active ORDER BY display_name`,
    )).rows,
  }));
  res.json({
    member_groups: require('../lib/workosGroups').labels,
    user: {
      user_id: u.user_id, email: u.email, display_name: u.display_name, position: u.position, role: u.role, role_th: W.ROLE_TH[u.role],
      is_admin: u.is_admin, department_id: u.department_id, department_name: u.department_name,
    },
    can: {
      see_all: W.seesAll(u), manage_all: W.managesAll(u), director: u.role === 'director',
      decide: u.role === 'ceo', audit: u.is_admin || ['ceo', 'pmo'].includes(u.role),
      finance: W.isFinance(u), finance_all: W.financeSeesAll(u), finance_view: W.financeSeesAll(u) || u.role === 'director',
      pipeline: W.dealSeesAll(u) || !W.dealCreateDenied(u), deal_create: !W.dealCreateDenied(u), budget_approve: u.role === 'ceo',
      doa_edit: u.role === 'ceo' || u.is_admin,
    },
    preferences: { email_notifications: u.email_notifications !== false },
    ...out,
    period: W.currentPeriod(),
  });
}));

// ===========================================================================
// งาน: ขอบเขตที่มองเห็น (SQL) — ตรงกับ W.canViewTask
// ===========================================================================
function taskScopeSql(u, alias = 't', paramStart = 1) {
  if (W.seesAll(u)) return { sql: 'true', params: [] };
  const n = paramStart;
  if (u.role === 'director' && u.department_id) {
    return {
      sql: `(${alias}.assignee_id = $${n} OR ${alias}.reviewer_id = $${n} OR ${alias}.created_by = $${n} OR ${alias}.department_id = $${n + 1}
             OR ${alias}.project_id IN (SELECT project_id FROM workos.project WHERE department_id = $${n + 1}))`,
      params: [u.user_id, u.department_id],
    };
  }
  return { sql: `(${alias}.assignee_id = $${n} OR ${alias}.reviewer_id = $${n} OR ${alias}.created_by = $${n})`, params: [u.user_id] };
}
const TASK_SELECT = `
  SELECT t.*, d.name AS department_name, d.code AS department_code, p.name AS project_name, p.code AS project_code,
         a.display_name AS assignee_name, r.display_name AS reviewer_name, cb.display_name AS created_by_name,
         (SELECT count(*)::int FROM workos.evidence e WHERE e.entity_type = 'task' AND e.entity_id = t.task_id) AS evidence_count,
         (SELECT count(*)::int FROM workos.task_dependency td JOIN workos.task dt ON dt.task_id = td.depends_on_id
            WHERE td.task_id = t.task_id AND dt.status NOT IN ('completed', 'cancelled')) AS open_dependencies,
         (t.due_date IS NOT NULL AND t.status NOT IN ('completed', 'cancelled') AND t.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS overdue
    FROM workos.task t
    JOIN workos.department d ON d.department_id = t.department_id
    LEFT JOIN workos.project p ON p.project_id = t.project_id
    LEFT JOIN workos.app_user a ON a.user_id = t.assignee_id
    LEFT JOIN workos.app_user r ON r.user_id = t.reviewer_id
    LEFT JOIN workos.app_user cb ON cb.user_id = t.created_by`;

async function loadTask(c, u, id, { lock = false } = {}) {
  if (!isUuid(id)) fail(404, 'task_not_found');
  if (lock) await c.query('SELECT 1 FROM workos.task WHERE task_id = $1 FOR UPDATE', [id]);
  const t = (await c.query(`${TASK_SELECT} WHERE t.task_id = $1`, [id])).rows[0];
  if (!t) fail(404, 'task_not_found');
  const projDept = t.project_id ? (await c.query('SELECT department_id FROM workos.project WHERE project_id = $1', [t.project_id])).rows[0].department_id : null;
  if (!W.canViewTask(u, t, projDept)) fail(404, 'task_not_found');
  return t;
}

async function defaultReviewer(c, deptId, assigneeId) {
  const d = (await c.query('SELECT director_user_id FROM workos.department WHERE department_id = $1', [deptId])).rows[0];
  if (d && d.director_user_id && d.director_user_id !== assigneeId) return d.director_user_id;
  const alt = (await c.query(
    `SELECT user_id FROM workos.app_user WHERE active AND role IN ('pmo', 'ceo') AND user_id <> $1 ORDER BY (role = 'pmo') DESC, created_at LIMIT 1`,
    [assigneeId || '00000000-0000-0000-0000-000000000000'],
  )).rows[0];
  return alt ? alt.user_id : null;
}
async function assertActiveUser(c, id, field) {
  if (!id) return;
  const ok = (await c.query('SELECT 1 FROM workos.app_user WHERE user_id = $1 AND active', [id])).rows[0];
  if (!ok) fail(400, 'invalid_field', { field });
}

router.get('/tasks', wrap(async (req, res) => {
  const u = req.wu;
  const scope = taskScopeSql(u);
  const params = [...scope.params];
  const where = [scope.sql];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('$?', `$${params.length}`)); };
  if (req.query.view === 'mine') add('t.assignee_id = $?', u.user_id);
  if (req.query.view === 'review') { add('t.reviewer_id = $?', u.user_id); where.push(`t.status = 'pending_review'`); }
  if (isUuid(req.query.department_id)) add('t.department_id = $?', req.query.department_id);
  if (isUuid(req.query.project_id)) add('t.project_id = $?', req.query.project_id);
  if (isUuid(req.query.assignee_id)) add('t.assignee_id = $?', req.query.assignee_id);
  if (W.TASK_STATUSES.includes(req.query.status)) add('t.status = $?', req.query.status);
  if (req.query.open === '1') where.push(`t.status NOT IN ('completed', 'cancelled')`);
  if (req.query.overdue === '1') where.push(`t.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date AND t.status NOT IN ('completed', 'cancelled')`);
  if (req.query.q) { params.push(`%${String(req.query.q).slice(0, 80)}%`); where.push(`(t.title ILIKE $${params.length} OR t.code ILIKE $${params.length})`); }
  const rows = await db(async (c) => (await c.query(
    `${TASK_SELECT} WHERE ${where.join(' AND ')}
      ORDER BY (t.status IN ('completed', 'cancelled')), t.due_date NULLS LAST, t.priority = 'critical' DESC, t.created_at DESC LIMIT 500`, params,
  )).rows);
  res.json(rows);
}));

const csvCell = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const STATUS_TH = {
  not_started: 'ยังไม่เริ่ม', in_progress: 'กำลังทำ', pending_review: 'รอตรวจรับ', changes_requested: 'ให้แก้ไข',
  completed: 'เสร็จแล้ว', on_hold: 'พักไว้', cancelled: 'ยกเลิก',
};
router.get('/tasks.csv', wrap(async (req, res) => {
  const scope = taskScopeSql(req.wu);
  const rows = await db(async (c) => (await c.query(`${TASK_SELECT} WHERE ${scope.sql} ORDER BY t.department_id, t.due_date NULLS LAST`, scope.params)).rows);
  const head = ['รหัสงาน', 'ชื่องาน', 'ฝ่าย', 'โครงการ', 'ผู้รับผิดชอบ', 'ผู้ตรวจรับ', 'วันเริ่ม', 'กำหนดส่ง', 'ความสำคัญ', 'สถานะ', 'เกินกำหนด', 'ความคืบหน้า %', 'หลักฐาน'];
  const lines = [head.join(',')].concat(rows.map((t) => [
    t.code, t.title, t.department_name, t.project_name, t.assignee_name, t.reviewer_name, ds(t.start_date),
    ds(t.due_date), t.priority, STATUS_TH[t.status], t.overdue ? 'ใช่' : '', t.progress_pct, t.evidence_count,
  ].map(csvCell).join(',')));
  await db((c) => audit(c, req.wu.user_id, 'task.export_csv', 'task', null, null, { rows: rows.length }));
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="workos-tasks-${W.bangkokToday()}.csv"`, 'Cache-Control': 'no-store' });
  res.send(`﻿${lines.join('\r\n')}\r\n`);
}));

router.get('/tasks/:id', wrap(async (req, res) => {
  res.json(await db(async (c) => {
    const t = await loadTask(c, req.wu, req.params.id);
    const updates = (await c.query(
      `SELECT x.*, u.display_name AS author_name FROM workos.task_update x JOIN workos.app_user u ON u.user_id = x.author_id
        WHERE x.task_id = $1 ORDER BY x.update_id DESC LIMIT 200`, [t.task_id],
    )).rows;
    const evidence = (await c.query(
      `SELECT e.evidence_id, e.kind, e.url, e.file_name, e.content_type, e.byte_size, e.description, e.created_at, u.display_name AS uploaded_by_name
         FROM workos.evidence e JOIN workos.app_user u ON u.user_id = e.uploaded_by WHERE e.entity_type = 'task' AND e.entity_id = $1 ORDER BY e.created_at`, [t.task_id],
    )).rows;
    const dependencies = (await c.query(
      `SELECT dt.task_id, dt.code, dt.title, dt.status, dt.due_date FROM workos.task_dependency td JOIN workos.task dt ON dt.task_id = td.depends_on_id WHERE td.task_id = $1`, [t.task_id],
    )).rows;
    const u = req.wu;
    return {
      ...t, updates, evidence, dependencies,
      can: {
        edit: W.canEditTask(u, t), review: !W.reviewDenied(u, t, 'approve'),
        submit: !W.statusChangeDenied(u, t, 'pending_review', { evidenceCount: t.evidence_count, openDependencies: t.open_dependencies }),
        assignee: t.assignee_id === u.user_id,
      },
    };
  }));
}));

function taskFields(b, partial) {
  const f = {};
  const set = (k, v) => { if (!partial || b[k] !== undefined) f[k] = v; };
  set('title', str(b.title, 'title', { min: 2, max: 300, required: !partial }));
  set('description', str(b.description, 'description', { max: 8000 }));
  set('acceptance_criteria', str(b.acceptance_criteria, 'acceptance_criteria', { max: 4000 }));
  set('project_id', uuidOrNull(b.project_id, 'project_id'));
  set('milestone_id', uuidOrNull(b.milestone_id, 'milestone_id'));
  set('department_id', uuidOrNull(b.department_id, 'department_id'));
  set('assignee_id', uuidOrNull(b.assignee_id, 'assignee_id'));
  set('reviewer_id', uuidOrNull(b.reviewer_id, 'reviewer_id'));
  set('kpi_id', uuidOrNull(b.kpi_id, 'kpi_id'));
  set('start_date', dateOrNull(b.start_date, 'start_date'));
  set('due_date', dateOrNull(b.due_date, 'due_date'));
  set('priority', oneOf(b.priority, W.PRIORITIES, 'priority', 'medium'));
  set('evidence_required', b.evidence_required === undefined ? true : Boolean(b.evidence_required));
  set('blocked_reason', str(b.blocked_reason, 'blocked_reason', { max: 1000 }));
  if (partial && f.title === null) fail(400, 'missing_field', { field: 'title' });
  if (partial && b.priority === undefined) delete f.priority;
  if (partial && b.evidence_required === undefined) delete f.evidence_required;
  return f;
}

router.post('/tasks', wrap(async (req, res) => {
  const u = req.wu;
  const b = req.body || {};
  const f = taskFields(b, false);
  f.department_id = f.department_id || u.department_id;
  if (!f.department_id) fail(400, 'missing_field', { field: 'department_id' });
  if (!f.assignee_id && ['employee', 'finance'].includes(u.role)) f.assignee_id = u.user_id;
  const denied = W.createTaskDenied(u, f);
  if (denied) fail(403, denied);
  const out = await tx(async (c) => {
    await assertActiveUser(c, f.assignee_id, 'assignee_id');
    await assertActiveUser(c, f.reviewer_id, 'reviewer_id');
    if (!f.reviewer_id) f.reviewer_id = await defaultReviewer(c, f.department_id, f.assignee_id);
    if (f.reviewer_id && f.reviewer_id === f.assignee_id) fail(400, 'reviewer_cannot_be_assignee');
    const source = u.role === 'ceo_assistant' || u.role === 'ceo' ? 'directive' : (f.assignee_id === u.user_id ? 'self' : 'assignment');
    const cols = Object.keys(f);
    const row = (await c.query(
      `INSERT INTO workos.task (${cols.join(', ')}, source, created_by) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}, $${cols.length + 2}) RETURNING task_id`,
      [...cols.map((k) => f[k]), source, u.user_id],
    )).rows[0];
    await audit(c, u.user_id, 'task.create', 'task', row.task_id, null, { ...f, source });
    const t = await loadTask(c, u, row.task_id);
    await N.notify(c, t.assignee_id, {
      kind: 'task.assigned', title: `งานใหม่: ${t.code} ${t.title}`, body: t.due_date ? `กำหนดส่ง ${ds(t.due_date)} · มอบหมายโดย ${u.display_name}` : `มอบหมายโดย ${u.display_name}`,
      link: `#task/${t.task_id}`, entity_type: 'task', entity_id: t.task_id, exclude: u.user_id,
    });
    return t;
  });
  res.status(201).json(out);
}));

router.patch('/tasks/:id', wrap(async (req, res) => {
  const u = req.wu;
  const f = taskFields(req.body || {}, true);
  const out = await tx(async (c) => {
    const t = await loadTask(c, u, req.params.id, { lock: true });
    if (!W.canEditTask(u, t)) fail(403, 'forbidden');
    if (W.CLOSED.has(t.status)) fail(409, 'task_closed');
    if (f.department_id === null) delete f.department_id;
    if (f.department_id && f.department_id !== t.department_id && !W.managesAll(u)) fail(403, 'cannot_move_department');
    await assertActiveUser(c, f.assignee_id, 'assignee_id');
    await assertActiveUser(c, f.reviewer_id, 'reviewer_id');
    const assignee = f.assignee_id !== undefined ? f.assignee_id : t.assignee_id;
    const reviewer = f.reviewer_id !== undefined ? f.reviewer_id : t.reviewer_id;
    if (assignee && reviewer && assignee === reviewer) fail(400, 'reviewer_cannot_be_assignee');
    const cols = Object.keys(f);
    if (!cols.length) return t;
    const before = {}; cols.forEach((k) => { before[k] = t[k]; });
    await c.query(
      `UPDATE workos.task SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE task_id = $1`,
      [t.task_id, ...cols.map((k) => f[k])],
    );
    await audit(c, u.user_id, 'task.update', 'task', t.task_id, before, f);
    if (f.assignee_id && f.assignee_id !== t.assignee_id) {
      await N.notify(c, f.assignee_id, {
        kind: 'task.assigned', title: `งานใหม่: ${t.code} ${f.title || t.title}`, body: `มอบหมายโดย ${u.display_name}`,
        link: `#task/${t.task_id}`, entity_type: 'task', entity_id: t.task_id, exclude: u.user_id,
      });
    }
    if (f.reviewer_id && f.reviewer_id !== t.reviewer_id && t.status === 'pending_review') {
      await N.notify(c, f.reviewer_id, {
        kind: 'task.review_request', title: `รอท่านตรวจรับ: ${t.code} ${t.title}`, link: `#task/${t.task_id}`, entity_type: 'task', entity_id: t.task_id, exclude: u.user_id,
      });
    }
    return loadTask(c, u, t.task_id);
  });
  res.json(out);
}));

router.post('/tasks/:id/status', wrap(async (req, res) => {
  const u = req.wu;
  const b = req.body || {};
  const note = str(b.note, 'note', { max: 4000 });
  const out = await tx(async (c) => {
    const t = await loadTask(c, u, req.params.id, { lock: true });
    const denied = W.statusChangeDenied(u, t, b.to, { evidenceCount: t.evidence_count, openDependencies: t.open_dependencies });
    if (denied) fail(denied === 'forbidden' ? 403 : 409, denied);
    await c.query(
      `UPDATE workos.task SET status = $2, completed_at = NULL, updated_at = now(),
              progress_pct = CASE WHEN $2 = 'pending_review' THEN greatest(progress_pct, 90) ELSE progress_pct END WHERE task_id = $1`,
      [t.task_id, b.to],
    );
    await c.query(
      `INSERT INTO workos.task_update (task_id, author_id, kind, status_from, status_to, note) VALUES ($1, $2, 'status', $3, $4, $5)`,
      [t.task_id, u.user_id, t.status, b.to, note],
    );
    await audit(c, u.user_id, 'task.status', 'task', t.task_id, { status: t.status }, { status: b.to, note });
    if (b.to === 'pending_review') {
      await N.notify(c, t.reviewer_id, {
        kind: 'task.review_request', title: `รอท่านตรวจรับ: ${t.code} ${t.title}`, body: note || `ส่งโดย ${u.display_name}`,
        link: `#task/${t.task_id}`, entity_type: 'task', entity_id: t.task_id, exclude: u.user_id,
      });
    } else if (b.to === 'cancelled') {
      await N.notify(c, t.assignee_id, {
        kind: 'task.cancelled', severity: 'warning', title: `ยกเลิกงาน: ${t.code} ${t.title}`, body: note, link: `#task/${t.task_id}`, entity_type: 'task', entity_id: t.task_id, exclude: u.user_id,
      });
    }
    return loadTask(c, u, t.task_id);
  });
  res.json(out);
}));

router.post('/tasks/:id/review', wrap(async (req, res) => {
  const u = req.wu;
  const b = req.body || {};
  const note = str(b.note, 'note', { max: 4000 });
  const out = await tx(async (c) => {
    const t = await loadTask(c, u, req.params.id, { lock: true });
    const denied = W.reviewDenied(u, t, b.decision, note);
    if (denied) fail(['not_reviewer', 'cannot_review_own_task'].includes(denied) ? 403 : 409, denied);
    const [to, result] = W.REVIEW_RESULT[b.decision];
    await c.query(
      `UPDATE workos.task SET status = $2, updated_at = now(), completed_at = CASE WHEN $2 = 'completed' THEN now() END,
              progress_pct = CASE WHEN $2 = 'completed' THEN 100 ELSE progress_pct END WHERE task_id = $1`, [t.task_id, to],
    );
    await c.query(
      `INSERT INTO workos.task_update (task_id, author_id, kind, status_from, status_to, review_result, note) VALUES ($1, $2, 'review', $3, $4, $5, $6)`,
      [t.task_id, u.user_id, t.status, to, result, note],
    );
    await audit(c, u.user_id, `task.review.${result}`, 'task', t.task_id, { status: t.status }, { status: to, note });
    await N.notify(c, t.assignee_id, {
      kind: `task.${result}`, severity: result === 'approved' ? 'info' : 'warning',
      title: `${{ approved: 'ผ่านการตรวจรับ', changes_requested: 'ให้แก้ไข', rejected: 'ไม่รับงาน' }[result]}: ${t.code} ${t.title}`, body: note,
      link: `#task/${t.task_id}`, entity_type: 'task', entity_id: t.task_id, exclude: u.user_id,
    });
    return loadTask(c, u, t.task_id);
  });
  res.json(out);
}));

router.post('/tasks/:id/updates', wrap(async (req, res) => {
  const u = req.wu;
  const b = req.body || {};
  const note = str(b.note, 'note', { min: 1, max: 4000, required: true });
  const pct = b.progress_pct == null || b.progress_pct === '' ? null : Math.round(num(b.progress_pct, 'progress_pct'));
  if (pct != null && (pct < 0 || pct > 100)) fail(400, 'invalid_field', { field: 'progress_pct' });
  const hours = num(b.hours, 'hours');
  if (hours != null && (hours < 0 || hours > 1000)) fail(400, 'invalid_field', { field: 'hours' });
  const out = await tx(async (c) => {
    const t = await loadTask(c, u, req.params.id, { lock: true });
    const involved = [t.assignee_id, t.reviewer_id, t.created_by].includes(u.user_id) || W.canEditTask(u, t);
    if (!involved || u.role === 'board') fail(403, 'forbidden');
    const kind = pct != null || hours != null ? 'progress' : 'comment';
    if (pct != null && t.assignee_id !== u.user_id && !W.canEditTask(u, t)) fail(403, 'forbidden');
    await c.query(
      `INSERT INTO workos.task_update (task_id, author_id, kind, progress_pct, hours, note) VALUES ($1, $2, $3, $4, $5, $6)`,
      [t.task_id, u.user_id, kind, pct, hours, note],
    );
    if (pct != null && !W.CLOSED.has(t.status)) {
      await c.query(
        `UPDATE workos.task SET progress_pct = $2::int, updated_at = now(), status = CASE WHEN status = 'not_started' AND $2::int > 0 THEN 'in_progress' ELSE status END WHERE task_id = $1`,
        [t.task_id, Math.min(pct, 99)],
      );
    }
    await audit(c, u.user_id, `task.${kind}`, 'task', t.task_id, null, { note, progress_pct: pct, hours });
    return loadTask(c, u, t.task_id);
  });
  res.status(201).json(out);
}));

// ---------------------------------------------------------------------------
// หลักฐานผลงาน: ลิงก์ (เช่น Google Drive) หรือไฟล์ (เก็บใน object storage เดียวกับแพลตฟอร์ม)
// ---------------------------------------------------------------------------
async function addEvidence(c, u, entityType, entityId, b) {
  const description = str(b.description, 'description', { max: 1000 });
  let row;
  if (b.url) {
    const url = str(b.url, 'url', { min: 9, max: 1000 });
    if (!/^https:\/\/[^\s]+$/.test(url)) fail(400, 'invalid_field', { field: 'url' });
    row = (await c.query(
      `INSERT INTO workos.evidence (entity_type, entity_id, kind, url, description, uploaded_by) VALUES ($1, $2, 'link', $3, $4, $5) RETURNING evidence_id`,
      [entityType, entityId, url, description, u.user_id],
    )).rows[0];
  } else if (b.file_base64) {
    const contentType = String(b.content_type || '');
    let buffer;
    try { buffer = storage.decodeBase64Payload(String(b.file_base64), contentType); } catch (e) { fail(400, e.message); }
    const name = str(b.filename, 'filename', { min: 1, max: 200, required: true });
    const saved = await storage.saveFile(buffer, { originalFilename: name, contentType });
    row = (await c.query(
      `INSERT INTO workos.evidence (entity_type, entity_id, kind, storage_path, file_name, content_type, byte_size, sha256_hash, description, uploaded_by)
       VALUES ($1, $2, 'file', $3, $4, $5, $6, $7, $8, $9) RETURNING evidence_id`,
      [entityType, entityId, saved.storagePath, name, contentType, saved.byteSize, saved.sha256Hash, description, u.user_id],
    )).rows[0];
  } else fail(400, 'url_or_file_required');
  await audit(c, u.user_id, 'evidence.add', entityType, entityId, null, { evidence_id: row.evidence_id, url: b.url || null, file: b.filename || null });
  return row.evidence_id;
}

router.post('/tasks/:id/evidence', wrap(async (req, res) => {
  const u = req.wu;
  const out = await tx(async (c) => {
    const t = await loadTask(c, u, req.params.id, { lock: true });
    if (t.assignee_id !== u.user_id && !W.canEditTask(u, t)) fail(403, 'forbidden');
    if (W.CLOSED.has(t.status)) fail(409, 'task_closed');
    await addEvidence(c, u, 'task', t.task_id, req.body || {});
    return loadTask(c, u, t.task_id);
  });
  res.status(201).json(out);
}));

router.get('/evidence/:id/file', wrap(async (req, res) => {
  if (!isUuid(req.params.id)) fail(404, 'not_found');
  const out = await db(async (c) => {
    const e = (await c.query('SELECT * FROM workos.evidence WHERE evidence_id = $1', [req.params.id])).rows[0];
    if (!e || e.kind !== 'file') fail(404, 'not_found');
    if (e.entity_type === 'task') await loadTask(c, req.wu, e.entity_id);
    else if (e.entity_type === 'kpi_result') {
      const k = (await c.query('SELECT k.* FROM workos.kpi_result r JOIN workos.kpi k ON k.kpi_id = r.kpi_id WHERE r.result_id = $1', [e.entity_id])).rows[0];
      if (!k || !W.canViewKpi(req.wu, k)) fail(404, 'not_found');
    } else {
      const ok = await PHASE2.evidenceAccess(c, req.wu, e);
      if (ok === false || (ok === null && !W.seesAll(req.wu))) fail(404, 'not_found');
    }
    return { e, buf: await storage.readFile(e.storage_path) };
  });
  res.set({
    'Content-Type': out.e.content_type || 'application/octet-stream', 'Cache-Control': 'private, no-store',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(out.e.file_name || 'evidence')}`,
  });
  res.send(out.buf);
}));

router.post('/tasks/:id/dependencies', wrap(async (req, res) => {
  const u = req.wu;
  const dep = uuidOrNull((req.body || {}).depends_on_id, 'depends_on_id');
  if (!dep) fail(400, 'missing_field', { field: 'depends_on_id' });
  const out = await tx(async (c) => {
    const t = await loadTask(c, u, req.params.id, { lock: true });
    if (!W.canEditTask(u, t)) fail(403, 'forbidden');
    await loadTask(c, u, dep);
    const cycle = (await c.query(
      `WITH RECURSIVE up(id) AS (SELECT $1::uuid UNION SELECT td.depends_on_id FROM workos.task_dependency td JOIN up ON td.task_id = up.id)
       SELECT 1 FROM up WHERE id = $2`, [dep, t.task_id],
    )).rows[0];
    if (cycle || dep === t.task_id) fail(409, 'dependency_cycle');
    await c.query('INSERT INTO workos.task_dependency (task_id, depends_on_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [t.task_id, dep]);
    await audit(c, u.user_id, 'task.dependency.add', 'task', t.task_id, null, { depends_on_id: dep });
    return loadTask(c, u, t.task_id);
  });
  res.status(201).json(out);
}));
router.delete('/tasks/:id/dependencies/:dep', wrap(async (req, res) => {
  const u = req.wu;
  const out = await tx(async (c) => {
    const t = await loadTask(c, u, req.params.id, { lock: true });
    if (!W.canEditTask(u, t)) fail(403, 'forbidden');
    if (!isUuid(req.params.dep)) fail(404, 'not_found');
    await c.query('DELETE FROM workos.task_dependency WHERE task_id = $1 AND depends_on_id = $2', [t.task_id, req.params.dep]);
    await audit(c, u.user_id, 'task.dependency.remove', 'task', t.task_id, { depends_on_id: req.params.dep }, null);
    return loadTask(c, u, t.task_id);
  });
  res.json(out);
}));

// ===========================================================================
// โครงการและหลักไมล์
// ===========================================================================
function projectScopeSql(u) {
  if (W.seesAll(u)) return { sql: 'true', params: [] };
  return {
    sql: `(p.manager_id = $1 OR p.sponsor_id = $1 OR p.department_id = $2
           OR p.project_id IN (SELECT project_id FROM workos.task WHERE project_id IS NOT NULL AND (assignee_id = $1 OR reviewer_id = $1)))`,
    params: [u.user_id, u.role === 'director' ? u.department_id : null],
  };
}
const PROJECT_SELECT = `
  SELECT p.*, d.name AS department_name, m.display_name AS manager_name, s.display_name AS sponsor_name,
         (SELECT count(*)::int FROM workos.task t WHERE t.project_id = p.project_id AND t.status NOT IN ('completed', 'cancelled')) AS open_tasks,
         (SELECT count(*)::int FROM workos.task t WHERE t.project_id = p.project_id AND t.status = 'completed') AS done_tasks,
         (SELECT count(*)::int FROM workos.task t WHERE t.project_id = p.project_id AND t.status NOT IN ('completed', 'cancelled')
             AND t.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date) AS overdue_tasks,
         (SELECT count(*)::int FROM workos.milestone x WHERE x.project_id = p.project_id AND x.status NOT IN ('done', 'cancelled')
             AND coalesce(x.forecast_date, x.planned_date) > x.planned_date) AS slipping_milestones,
         (SELECT min(x.planned_date) FROM workos.milestone x WHERE x.project_id = p.project_id AND x.status NOT IN ('done', 'cancelled')) AS next_milestone_date
    FROM workos.project p
    LEFT JOIN workos.department d ON d.department_id = p.department_id
    LEFT JOIN workos.app_user m ON m.user_id = p.manager_id
    LEFT JOIN workos.app_user s ON s.user_id = p.sponsor_id`;
function canEditProject(u, p) {
  return u.role !== 'board' && (W.managesAll(u) || W.isDirectorOf(u, p.department_id) || p.manager_id === u.user_id);
}
async function loadProject(c, u, id) {
  if (!isUuid(id)) fail(404, 'project_not_found');
  const scope = projectScopeSql(u);
  const p = (await c.query(`${PROJECT_SELECT} WHERE p.project_id = $${scope.params.length + 1} AND ${scope.sql}`, [...scope.params, id])).rows[0];
  if (!p) fail(404, 'project_not_found');
  return p;
}

router.get('/projects', wrap(async (req, res) => {
  const scope = projectScopeSql(req.wu);
  res.json(await db(async (c) => (await c.query(`${PROJECT_SELECT} WHERE ${scope.sql} ORDER BY (p.status IN ('completed', 'cancelled')), p.code`, scope.params)).rows));
}));

function projectFields(b, partial) {
  const f = {};
  const set = (k, v) => { if (!partial || b[k] !== undefined) f[k] = v; };
  set('code', b.code == null || b.code === '' ? (partial ? undefined : fail(400, 'missing_field', { field: 'code' })) : String(b.code).trim().toUpperCase());
  if (f.code !== undefined && !/^[A-Z0-9-]{2,24}$/.test(f.code)) fail(400, 'invalid_field', { field: 'code' });
  if (f.code === undefined) delete f.code;
  set('name', str(b.name, 'name', { min: 2, max: 200, required: !partial }));
  set('description', str(b.description, 'description', { max: 4000 }));
  set('department_id', uuidOrNull(b.department_id, 'department_id'));
  set('sponsor_id', uuidOrNull(b.sponsor_id, 'sponsor_id'));
  set('manager_id', uuidOrNull(b.manager_id, 'manager_id'));
  set('start_date', dateOrNull(b.start_date, 'start_date'));
  set('end_date', dateOrNull(b.end_date, 'end_date'));
  set('status', oneOf(b.status, W.PROJECT_STATUSES, 'status', 'planning'));
  set('status_note', str(b.status_note, 'status_note', { max: 1000 }));
  if (partial && b.status === undefined) delete f.status;
  return f;
}

router.post('/projects', wrap(async (req, res) => {
  const u = req.wu;
  const f = projectFields(req.body || {}, false);
  if (!(W.managesAll(u) || (u.role === 'director' && f.department_id === u.department_id))) fail(403, 'forbidden');
  try {
    const out = await tx(async (c) => {
      await assertActiveUser(c, f.manager_id, 'manager_id');
      await assertActiveUser(c, f.sponsor_id, 'sponsor_id');
      const cols = Object.keys(f);
      const row = (await c.query(
        `INSERT INTO workos.project (${cols.join(', ')}, created_by) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}) RETURNING project_id`,
        [...cols.map((k) => f[k]), u.user_id],
      )).rows[0];
      await audit(c, u.user_id, 'project.create', 'project', row.project_id, null, f);
      return loadProject(c, u, row.project_id);
    });
    res.status(201).json(out);
  } catch (e) { if (e.code === '23505') fail(409, 'code_already_exists'); throw e; }
}));

router.patch('/projects/:id', wrap(async (req, res) => {
  const u = req.wu;
  const f = projectFields(req.body || {}, true);
  try {
    const out = await tx(async (c) => {
      const p = await loadProject(c, u, req.params.id);
      if (!canEditProject(u, p)) fail(403, 'forbidden');
      if (f.department_id !== undefined && f.department_id !== p.department_id && !W.managesAll(u)) fail(403, 'cannot_move_department');
      const cols = Object.keys(f);
      if (!cols.length) return p;
      const before = {}; cols.forEach((k) => { before[k] = p[k]; });
      await c.query(`UPDATE workos.project SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE project_id = $1`, [p.project_id, ...cols.map((k) => f[k])]);
      await audit(c, u.user_id, 'project.update', 'project', p.project_id, before, f);
      return loadProject(c, u, p.project_id);
    });
    res.json(out);
  } catch (e) { if (e.code === '23505') fail(409, 'code_already_exists'); throw e; }
}));

router.get('/projects/:id', wrap(async (req, res) => {
  res.json(await db(async (c) => {
    const p = await loadProject(c, req.wu, req.params.id);
    const milestones = (await c.query(
      `SELECT x.*, o.display_name AS owner_name FROM workos.milestone x LEFT JOIN workos.app_user o ON o.user_id = x.owner_id WHERE x.project_id = $1 ORDER BY x.planned_date`, [p.project_id],
    )).rows;
    const risks = (await c.query(`${RISK_SELECT} WHERE r.project_id = $1 AND r.status <> 'closed' ORDER BY ${SEV_ORDER}, r.created_at DESC`, [p.project_id])).rows;
    return { ...p, milestones, risks, can: { edit: canEditProject(req.wu, p) } };
  }));
}));

function milestoneFields(b, partial) {
  const f = {};
  const set = (k, v) => { if (!partial || b[k] !== undefined) f[k] = v; };
  set('name', str(b.name, 'name', { min: 2, max: 200, required: !partial }));
  set('owner_id', uuidOrNull(b.owner_id, 'owner_id'));
  set('planned_date', dateOrNull(b.planned_date, 'planned_date'));
  set('forecast_date', dateOrNull(b.forecast_date, 'forecast_date'));
  set('actual_date', dateOrNull(b.actual_date, 'actual_date'));
  set('status', oneOf(b.status, ['planned', 'in_progress', 'done', 'cancelled'], 'status', 'planned'));
  if (!partial && !f.planned_date) fail(400, 'missing_field', { field: 'planned_date' });
  if (partial && b.status === undefined) delete f.status;
  if (f.status === 'done' && f.actual_date === undefined) f.actual_date = W.bangkokToday();
  return f;
}
router.post('/projects/:id/milestones', wrap(async (req, res) => {
  const u = req.wu;
  const f = milestoneFields(req.body || {}, false);
  const out = await tx(async (c) => {
    const p = await loadProject(c, u, req.params.id);
    if (!canEditProject(u, p)) fail(403, 'forbidden');
    const cols = Object.keys(f);
    const row = (await c.query(
      `INSERT INTO workos.milestone (project_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING *`, [p.project_id, ...cols.map((k) => f[k])],
    )).rows[0];
    await audit(c, u.user_id, 'milestone.create', 'milestone', row.milestone_id, null, { project_id: p.project_id, ...f });
    return row;
  });
  res.status(201).json(out);
}));
router.patch('/milestones/:id', wrap(async (req, res) => {
  const u = req.wu;
  if (!isUuid(req.params.id)) fail(404, 'not_found');
  const f = milestoneFields(req.body || {}, true);
  const out = await tx(async (c) => {
    const m = (await c.query('SELECT * FROM workos.milestone WHERE milestone_id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!m) fail(404, 'not_found');
    const p = await loadProject(c, u, m.project_id);
    if (!canEditProject(u, p) && m.owner_id !== u.user_id) fail(403, 'forbidden');
    const cols = Object.keys(f);
    if (!cols.length) return m;
    const before = {}; cols.forEach((k) => { before[k] = m[k]; });
    const row = (await c.query(`UPDATE workos.milestone SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE milestone_id = $1 RETURNING *`, [m.milestone_id, ...cols.map((k) => f[k])])).rows[0];
    await audit(c, u.user_id, 'milestone.update', 'milestone', m.milestone_id, before, f);
    return row;
  });
  res.json(out);
}));

// ===========================================================================
// KPI & ผลรายรอบ
// ===========================================================================
const KPI_SELECT = `
  SELECT k.*, d.name AS department_name, o.display_name AS owner_name, ap.display_name AS approver_name
    FROM workos.kpi k LEFT JOIN workos.department d ON d.department_id = k.department_id
    LEFT JOIN workos.app_user o ON o.user_id = k.owner_id LEFT JOIN workos.app_user ap ON ap.user_id = k.approver_id`;
async function loadKpi(c, u, id) {
  if (!isUuid(id)) fail(404, 'kpi_not_found');
  const k = (await c.query(`${KPI_SELECT} WHERE k.kpi_id = $1`, [id])).rows[0];
  if (!k || !W.canViewKpi(u, k)) fail(404, 'kpi_not_found');
  return k;
}
async function kpiResult(c, kpiId, period) {
  return (await c.query(
    `SELECT r.*, sb.display_name AS submitted_by_name, ab.display_name AS approved_by_name,
            (SELECT count(*)::int FROM workos.evidence e WHERE e.entity_type = 'kpi_result' AND e.entity_id = r.result_id) AS evidence_count
       FROM workos.kpi_result r LEFT JOIN workos.app_user sb ON sb.user_id = r.submitted_by LEFT JOIN workos.app_user ab ON ab.user_id = r.approved_by
      WHERE r.kpi_id = $1 AND r.period = $2`, [kpiId, period],
  )).rows[0] || null;
}

router.get('/kpis', wrap(async (req, res) => {
  const u = req.wu;
  const period = periodOf(req);
  const rows = await db(async (c) => {
    const params = [period];
    let where = 'k.active';
    if (isUuid(req.query.department_id)) { params.push(req.query.department_id); where += ` AND k.department_id = $${params.length}`; }
    if (req.query.mine === '1') { params.push(u.user_id); where += ` AND k.owner_id = $${params.length}`; }
    const list = (await c.query(
      `SELECT k.*, d.name AS department_name, o.display_name AS owner_name,
              r.result_id, r.target, r.actual, r.achievement, r.status AS result_status, r.note, r.review_note, r.submitted_at, r.approved_at,
              to_jsonb(r) -> 'actual_source' AS actual_source, to_jsonb(r) -> 'computed_at' AS computed_at, to_jsonb(r) -> 'compute_detail' AS compute_detail,
              (SELECT count(*)::int FROM workos.evidence e WHERE e.entity_type = 'kpi_result' AND e.entity_id = r.result_id) AS evidence_count
         FROM workos.kpi k LEFT JOIN workos.department d ON d.department_id = k.department_id
         LEFT JOIN workos.app_user o ON o.user_id = k.owner_id
         LEFT JOIN workos.kpi_result r ON r.kpi_id = k.kpi_id AND r.period = $1
        WHERE ${where} ORDER BY k.level = 'company' DESC, d.name NULLS FIRST, k.code`, params,
    )).rows;
    return list.filter((k) => W.canViewKpi(u, k)).map((k) => ({
      ...k,
      can: { submit: !W.kpiSubmitDenied(u, k), approve: !W.kpiApproveDenied(u, k, { status: k.result_status, submitted_by: null }), define: !W.kpiDefineDenied(u, k) },
    }));
  });
  res.json({ period, kpis: rows });
}));

function kpiFields(b, partial) {
  const f = {};
  const set = (k, v) => { if (!partial || b[k] !== undefined) f[k] = v; };
  if (!partial || b.code !== undefined) {
    f.code = String(b.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9-]{2,24}$/.test(f.code)) fail(400, 'invalid_field', { field: 'code' });
  }
  set('name', str(b.name, 'name', { min: 2, max: 200, required: !partial }));
  set('description', str(b.description, 'description', { max: 2000 }));
  set('level', oneOf(b.level, ['company', 'department', 'individual'], 'level', 'department'));
  set('department_id', uuidOrNull(b.department_id, 'department_id'));
  set('owner_id', uuidOrNull(b.owner_id, 'owner_id'));
  set('approver_id', uuidOrNull(b.approver_id, 'approver_id'));
  set('unit', str(b.unit, 'unit', { min: 1, max: 40, required: !partial }));
  set('direction', oneOf(b.direction, ['higher', 'lower'], 'direction', 'higher'));
  set('formula', str(b.formula, 'formula', { min: 2, max: 1000, required: !partial }));
  set('source', str(b.source, 'source', { max: 300 }));
  set('frequency', oneOf(b.frequency, ['monthly', 'quarterly'], 'frequency', 'monthly'));
  set('evidence_required', b.evidence_required === undefined ? true : Boolean(b.evidence_required));
  set('weight', b.weight == null || b.weight === '' ? 1 : num(b.weight, 'weight'));
  if (b.auto_metric !== undefined) {
    if (b.auto_metric && !MET.METRICS[b.auto_metric]) fail(400, 'invalid_field', { field: 'auto_metric' });
    f.auto_metric = b.auto_metric || null;
  }
  if (partial) ['level', 'direction', 'frequency', 'evidence_required', 'weight'].forEach((k) => { if (b[k] === undefined) delete f[k]; });
  if (f.weight !== undefined && !(f.weight > 0 && f.weight <= 100)) fail(400, 'invalid_field', { field: 'weight' });
  return f;
}
/** KPI ที่ระบบคำนวณ: เติมสูตร/หน่วย/ทิศทางตั้งต้นจากนิยามตัวชี้วัด ถ้าผู้ใช้ไม่ได้กรอก */
function withMetricDefaults(b) {
  const m = b && b.auto_metric && MET.METRICS[b.auto_metric];
  if (!m) return b || {};
  return { ...b, formula: b.formula || m.definition.slice(0, 1000), unit: b.unit || m.unit, direction: b.direction || m.direction, source: b.source || 'คำนวณอัตโนมัติจากระบบ' };
}
router.post('/kpis', wrap(async (req, res) => {
  const u = req.wu;
  const f = kpiFields(withMetricDefaults(req.body), false);
  if (f.level === 'company') f.department_id = f.department_id || null;
  const denied = W.kpiDefineDenied(u, f);
  if (denied) fail(403, denied);
  if (f.level !== 'company' && !f.department_id) fail(400, 'missing_field', { field: 'department_id' });
  if (f.level === 'individual' && !f.owner_id) fail(400, 'missing_field', { field: 'owner_id' });
  try {
    const out = await tx(async (c) => {
      const cols = Object.keys(f);
      const row = (await c.query(
        `INSERT INTO workos.kpi (${cols.join(', ')}, created_by) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}) RETURNING kpi_id`,
        [...cols.map((k) => f[k]), u.user_id],
      )).rows[0];
      await audit(c, u.user_id, 'kpi.create', 'kpi', row.kpi_id, null, f);
      return loadKpi(c, u, row.kpi_id);
    });
    if (out.auto_metric) await db((c) => MET.refreshAutoKpis(c, { kpiId: out.kpi_id }));
    res.status(201).json(out);
  } catch (e) { if (e.code === '23505') fail(409, 'code_already_exists'); if (e.code === '23514') fail(400, 'invalid_kpi_level'); throw e; }
}));
router.patch('/kpis/:id', wrap(async (req, res) => {
  const u = req.wu;
  const f = kpiFields(req.body || {}, true);
  const active = req.body && req.body.active !== undefined ? Boolean(req.body.active) : undefined;
  const out = await tx(async (c) => {
    const k = await loadKpi(c, u, req.params.id);
    if (W.kpiDefineDenied(u, k) || W.kpiDefineDenied(u, { ...k, ...f })) fail(403, 'forbidden');
    if (active !== undefined) f.active = active;
    const cols = Object.keys(f);
    if (!cols.length) return k;
    // สูตร/หน่วย/ทิศทางเปลี่ยน = version ใหม่ (ผลรอบเก่าเก็บ version ที่ใช้คำนวณไว้)
    const bump = ['formula', 'unit', 'direction'].some((x) => f[x] !== undefined && f[x] !== k[x]);
    const before = {}; cols.forEach((x) => { before[x] = k[x]; });
    await c.query(
      `UPDATE workos.kpi SET ${cols.map((x, i) => `${x} = $${i + 2}`).join(', ')}, version = version + $${cols.length + 2}, updated_at = now() WHERE kpi_id = $1`,
      [k.kpi_id, ...cols.map((x) => f[x]), bump ? 1 : 0],
    );
    await audit(c, u.user_id, bump ? 'kpi.update.new_version' : 'kpi.update', 'kpi', k.kpi_id, before, f);
    return loadKpi(c, u, k.kpi_id);
  });
  if (out.auto_metric) await db((c) => MET.refreshAutoKpis(c, { kpiId: out.kpi_id }));
  res.json(out);
}));

router.put('/kpis/:id/results/:period', wrap(async (req, res) => {
  const u = req.wu;
  const { period } = req.params;
  if (!W.periodRange(period)) fail(400, 'invalid_period');
  const b = req.body || {};
  const target = num(b.target, 'target');
  let actual = num(b.actual, 'actual');
  const note = str(b.note, 'note', { max: 2000 });
  // KPI ที่ระบบคำนวณ: ผลจริงมาจากระบบเสมอ (ผู้ใช้แก้ไม่ได้ · Spec §13)
  let auto = null;
  if (isUuid(req.params.id)) {
    const pre = await db(async (c) => {
      const k0 = (await c.query('SELECT to_jsonb(k) AS j FROM workos.kpi k WHERE kpi_id = $1', [req.params.id])).rows[0];
      const metric = k0 && k0.j.auto_metric;
      return metric ? { metric, m: await MET.computeMetric(c, metric, period, k0.j) } : null;
    });
    if (pre) {
      if (pre.m.status !== 'ok') fail(503, 'metric_unavailable', { detail: pre.m.error });
      auto = pre; actual = pre.m.value;
    }
  }
  const out = await tx(async (c) => {
    const k = await loadKpi(c, u, req.params.id);
    const denied = W.kpiSubmitDenied(u, k);
    if (denied) fail(403, denied);
    const prev = await kpiResult(c, k.kpi_id, period);
    if (prev && prev.status === 'approved' && !W.managesAll(u)) fail(409, 'result_already_approved');
    const ach = W.achievement(k.direction, target, actual);
    const submit = Boolean(b.submit);
    if (submit && (target == null || actual == null)) fail(400, 'target_and_actual_required');
    if (submit && k.evidence_required && (!prev || prev.evidence_count < 1) && !b.url) fail(409, 'evidence_required');
    const row = (await c.query(
      `INSERT INTO workos.kpi_result (kpi_id, period, target, actual, achievement, kpi_version, status, note, submitted_by, submitted_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $7 = 'submitted' THEN $9::uuid END, CASE WHEN $7 = 'submitted' THEN now() END)
       ON CONFLICT (kpi_id, period) DO UPDATE SET target = EXCLUDED.target, actual = EXCLUDED.actual, achievement = EXCLUDED.achievement,
         kpi_version = EXCLUDED.kpi_version, status = EXCLUDED.status, note = EXCLUDED.note, review_note = NULL,
         submitted_by = EXCLUDED.submitted_by, submitted_at = EXCLUDED.submitted_at, approved_by = NULL, approved_at = NULL, updated_at = now()
       RETURNING result_id`,
      [k.kpi_id, period, target, actual, ach ? ach.raw : null, k.version, submit ? 'submitted' : 'draft', note, u.user_id],
    )).rows[0];
    if (auto) {
      await c.query(`UPDATE workos.kpi_result SET actual_source = 'auto', computed_at = now(), compute_detail = $2 WHERE result_id = $1`,
        [row.result_id, JSON.stringify({ metric: auto.metric, ...(auto.m.detail || {}) })]);
    }
    if (b.url) await addEvidence(c, u, 'kpi_result', row.result_id, { url: b.url, description: b.evidence_description });
    await audit(c, u.user_id, submit ? 'kpi_result.submit' : 'kpi_result.save', 'kpi_result', row.result_id,
      prev ? { target: prev.target, actual: prev.actual, status: prev.status } : null, { period, target, actual, achievement: ach && ach.raw });
    if (submit) {
      await N.notify(c, await N.kpiApprovers(c, k), {
        kind: 'kpi.submitted', title: `ผล KPI รออนุมัติ: ${k.code} (${period})`, body: `${k.name} · ส่งโดย ${u.display_name}`, link: '#kpi',
        entity_type: 'kpi', entity_id: k.kpi_id, exclude: u.user_id,
      });
    }
    return kpiResult(c, k.kpi_id, period);
  });
  res.json(out);
}));

router.post('/kpis/:id/results/:period/evidence', wrap(async (req, res) => {
  const u = req.wu;
  const out = await tx(async (c) => {
    const k = await loadKpi(c, u, req.params.id);
    if (W.kpiSubmitDenied(u, k)) fail(403, 'forbidden');
    let r = await kpiResult(c, k.kpi_id, req.params.period);
    if (!r) {
      if (!W.periodRange(req.params.period)) fail(400, 'invalid_period');
      await c.query(`INSERT INTO workos.kpi_result (kpi_id, period, kpi_version) VALUES ($1, $2, $3)`, [k.kpi_id, req.params.period, k.version]);
      r = await kpiResult(c, k.kpi_id, req.params.period);
    }
    await addEvidence(c, u, 'kpi_result', r.result_id, req.body || {});
    return kpiResult(c, k.kpi_id, req.params.period);
  });
  res.status(201).json(out);
}));

router.post('/kpis/:id/results/:period/review', wrap(async (req, res) => {
  const u = req.wu;
  const b = req.body || {};
  const note = str(b.note, 'note', { max: 2000 });
  if (!['approve', 'reject'].includes(b.decision)) fail(400, 'invalid_decision');
  if (b.decision === 'reject' && (!note || note.length < 3)) fail(400, 'reason_required');
  const out = await tx(async (c) => {
    const k = await loadKpi(c, u, req.params.id);
    const r = await kpiResult(c, k.kpi_id, req.params.period);
    const denied = W.kpiApproveDenied(u, k, r);
    if (denied) fail(denied === 'not_submitted' ? 409 : 403, denied);
    const status = b.decision === 'approve' ? 'approved' : 'rejected';
    await c.query(
      `UPDATE workos.kpi_result SET status = $2, review_note = $3, approved_by = CASE WHEN $2 = 'approved' THEN $4::uuid END,
              approved_at = CASE WHEN $2 = 'approved' THEN now() END, updated_at = now() WHERE result_id = $1`, [r.result_id, status, note, u.user_id],
    );
    await audit(c, u.user_id, `kpi_result.${status}`, 'kpi_result', r.result_id, { status: r.status }, { status, note });
    await N.notify(c, r.submitted_by, {
      kind: `kpi.${status}`, severity: status === 'approved' ? 'info' : 'warning',
      title: `${status === 'approved' ? 'อนุมัติ' : 'ตีกลับ'}ผล KPI ${k.code} (${req.params.period})`, body: note, link: '#kpi', entity_type: 'kpi', entity_id: k.kpi_id, exclude: u.user_id,
    });
    return kpiResult(c, k.kpi_id, req.params.period);
  });
  res.json(out);
}));

// ===========================================================================
// ความเสี่ยง/ประเด็น และเรื่องรอตัดสินใจ
// ===========================================================================
function riskScope(u) {
  if (W.seesAll(u)) return { sql: 'true', params: [] };
  return { sql: '(r.owner_id = $1 OR r.created_by = $1 OR r.department_id = $2)', params: [u.user_id, u.role === 'director' ? u.department_id : null] };
}
const RISK_SELECT = `SELECT r.*, d.name AS department_name, p.name AS project_name, o.display_name AS owner_name
  FROM workos.risk r LEFT JOIN workos.department d ON d.department_id = r.department_id
  LEFT JOIN workos.project p ON p.project_id = r.project_id LEFT JOIN workos.app_user o ON o.user_id = r.owner_id`;
const SEV_ORDER = `CASE r.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`;

router.get('/risks', wrap(async (req, res) => {
  const s = riskScope(req.wu);
  const open = req.query.all === '1' ? 'true' : `r.status <> 'closed'`;
  res.json(await db(async (c) => (await c.query(`${RISK_SELECT} WHERE ${s.sql} AND ${open} ORDER BY ${SEV_ORDER}, r.due_date NULLS LAST`, s.params)).rows));
}));
function riskFields(b, partial) {
  const f = {};
  const set = (k, v) => { if (!partial || b[k] !== undefined) f[k] = v; };
  set('type', oneOf(b.type, ['risk', 'issue'], 'type', 'risk'));
  set('title', str(b.title, 'title', { min: 2, max: 300, required: !partial }));
  set('project_id', uuidOrNull(b.project_id, 'project_id'));
  set('department_id', uuidOrNull(b.department_id, 'department_id'));
  set('severity', oneOf(b.severity, ['critical', 'high', 'medium', 'low'], 'severity', 'medium'));
  set('impact', str(b.impact, 'impact', { max: 2000 }));
  set('mitigation', str(b.mitigation, 'mitigation', { max: 2000 }));
  set('owner_id', uuidOrNull(b.owner_id, 'owner_id'));
  set('due_date', dateOrNull(b.due_date, 'due_date'));
  set('status', oneOf(b.status, ['open', 'mitigating', 'escalated', 'closed'], 'status', 'open'));
  if (partial) ['type', 'severity', 'status'].forEach((k) => { if (b[k] === undefined) delete f[k]; });
  return f;
}
router.post('/risks', wrap(async (req, res) => {
  const u = req.wu;
  if (u.role === 'board') fail(403, 'forbidden');
  const f = riskFields(req.body || {}, false);
  f.department_id = f.department_id || u.department_id;
  const out = await tx(async (c) => {
    const cols = Object.keys(f);
    const row = (await c.query(
      `INSERT INTO workos.risk (${cols.join(', ')}, created_by) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}) RETURNING record_id`,
      [...cols.map((k) => f[k]), u.user_id],
    )).rows[0];
    await audit(c, u.user_id, 'risk.create', 'risk', row.record_id, null, f);
    if (f.severity === 'critical') {
      await N.notify(c, await N.usersByRole(c, ['ceo']), {
        kind: 'risk.critical', severity: 'critical', title: `Critical Risk: ${f.title}`, body: f.impact, link: '#overview',
        entity_type: 'risk', entity_id: row.record_id, dedupe_key: `risk.critical:${row.record_id}`, exclude: u.user_id,
      });
    }
    return (await c.query(`${RISK_SELECT} WHERE r.record_id = $1`, [row.record_id])).rows[0];
  });
  res.status(201).json(out);
}));
router.patch('/risks/:id', wrap(async (req, res) => {
  const u = req.wu;
  if (!isUuid(req.params.id)) fail(404, 'not_found');
  const f = riskFields(req.body || {}, true);
  const out = await tx(async (c) => {
    const r = (await c.query('SELECT * FROM workos.risk WHERE record_id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!r) fail(404, 'not_found');
    const can = W.managesAll(u) || W.isDirectorOf(u, r.department_id) || r.owner_id === u.user_id || r.created_by === u.user_id;
    if (!can || u.role === 'board') fail(403, 'forbidden');
    const cols = Object.keys(f);
    if (!cols.length) return r;
    const before = {}; cols.forEach((k) => { before[k] = r[k]; });
    await c.query(`UPDATE workos.risk SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE record_id = $1`, [r.record_id, ...cols.map((k) => f[k])]);
    await audit(c, u.user_id, 'risk.update', 'risk', r.record_id, before, f);
    return (await c.query(`${RISK_SELECT} WHERE r.record_id = $1`, [r.record_id])).rows[0];
  });
  res.json(out);
}));

const DECISION_SELECT = `SELECT x.*, pb.display_name AS proposed_by_name, d.name AS department_name, ao.display_name AS action_owner_name,
    db_.display_name AS decided_by_name, p.name AS project_name
  FROM workos.decision x JOIN workos.app_user pb ON pb.user_id = x.proposed_by
  LEFT JOIN workos.department d ON d.department_id = x.department_id LEFT JOIN workos.app_user ao ON ao.user_id = x.action_owner_id
  LEFT JOIN workos.app_user db_ ON db_.user_id = x.decided_by LEFT JOIN workos.project p ON p.project_id = x.project_id`;
router.get('/decisions', wrap(async (req, res) => {
  const u = req.wu;
  const params = [];
  let where = req.query.all === '1' ? 'true' : `x.status = 'pending'`;
  if (!W.seesAll(u)) { params.push(u.user_id, u.role === 'director' ? u.department_id : null); where += ' AND (x.proposed_by = $1 OR x.action_owner_id = $1 OR x.department_id = $2)'; }
  res.json(await db(async (c) => (await c.query(`${DECISION_SELECT} WHERE ${where} ORDER BY x.status = 'pending' DESC, x.due_date NULLS LAST, x.created_at`, params)).rows));
}));
router.post('/decisions', wrap(async (req, res) => {
  const u = req.wu;
  if (['board', 'employee'].includes(u.role) && !u.is_admin) fail(403, 'forbidden');
  const b = req.body || {};
  const f = {
    title: str(b.title, 'title', { min: 2, max: 300, required: true }), context: str(b.context, 'context', { max: 4000 }),
    impact: str(b.impact, 'impact', { max: 2000 }), options: str(b.options, 'options', { max: 4000 }),
    department_id: uuidOrNull(b.department_id, 'department_id') || u.department_id, project_id: uuidOrNull(b.project_id, 'project_id'),
    due_date: dateOrNull(b.due_date, 'due_date'),
  };
  const out = await tx(async (c) => {
    const cols = Object.keys(f);
    const row = (await c.query(
      `INSERT INTO workos.decision (${cols.join(', ')}, proposed_by) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}) RETURNING decision_id`,
      [...cols.map((k) => f[k]), u.user_id],
    )).rows[0];
    await audit(c, u.user_id, 'decision.propose', 'decision', row.decision_id, null, f);
    await N.notify(c, await N.usersByRole(c, ['ceo']), {
      kind: 'decision.proposed', title: `เรื่องเสนอให้ตัดสินใจ: ${f.title}`, body: f.due_date ? `ต้องการคำตอบภายใน ${f.due_date} · เสนอโดย ${u.display_name}` : `เสนอโดย ${u.display_name}`,
      link: '#overview', entity_type: 'decision', entity_id: row.decision_id, exclude: u.user_id,
    });
    return (await c.query(`${DECISION_SELECT} WHERE x.decision_id = $1`, [row.decision_id])).rows[0];
  });
  res.status(201).json(out);
}));
// CEO ตัดสินใจ (ตาม Delegation of Authority) · ถ้ากำหนดผู้รับผิดชอบ → สร้างงาน "ข้อสั่งการ" ให้อัตโนมัติ
router.post('/decisions/:id/decide', wrap(async (req, res) => {
  const u = req.wu;
  if (u.role !== 'ceo') fail(403, 'ceo_only');
  if (!isUuid(req.params.id)) fail(404, 'not_found');
  const b = req.body || {};
  const status = oneOf(b.status, ['decided', 'deferred', 'cancelled'], 'status', 'decided');
  const note = str(b.decision_note, 'decision_note', { min: 2, max: 4000, required: true });
  const owner = uuidOrNull(b.action_owner_id, 'action_owner_id');
  const due = dateOrNull(b.action_due, 'action_due');
  const out = await tx(async (c) => {
    const x = (await c.query('SELECT * FROM workos.decision WHERE decision_id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!x) fail(404, 'not_found');
    if (x.status !== 'pending') fail(409, 'already_decided');
    await assertActiveUser(c, owner, 'action_owner_id');
    await c.query(
      `UPDATE workos.decision SET status = $2, decision_note = $3, decided_by = $4, decided_at = now(), action_owner_id = $5, action_due = $6 WHERE decision_id = $1`,
      [x.decision_id, status, note, u.user_id, owner, due],
    );
    let taskId = null;
    if (status === 'decided' && owner) {
      const ownerRow = (await c.query('SELECT department_id FROM workos.app_user WHERE user_id = $1', [owner])).rows[0];
      const dept = x.department_id || ownerRow.department_id;
      if (dept) {
        const reviewer = owner === u.user_id ? await defaultReviewer(c, dept, owner) : u.user_id;
        taskId = (await c.query(
          `INSERT INTO workos.task (title, description, department_id, project_id, assignee_id, reviewer_id, due_date, priority, source, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'high', 'directive', $8) RETURNING task_id`,
          [`ข้อสั่งการ: ${x.title}`.slice(0, 300), note, dept, x.project_id, owner, reviewer, due, u.user_id],
        )).rows[0].task_id;
        await audit(c, u.user_id, 'task.create', 'task', taskId, null, { from_decision: x.decision_id });
      }
    }
    await audit(c, u.user_id, `decision.${status}`, 'decision', x.decision_id, { status: x.status }, { status, note, action_owner_id: owner, action_due: due, task_id: taskId });
    await N.notify(c, x.proposed_by, {
      kind: `decision.${status}`, title: `${{ decided: 'ตัดสินใจแล้ว', deferred: 'เลื่อนการตัดสินใจ', cancelled: 'ไม่ดำเนินการ' }[status]}: ${x.title}`, body: note,
      link: '#overview', entity_type: 'decision', entity_id: x.decision_id, exclude: u.user_id,
    });
    if (taskId) {
      await N.notify(c, owner, {
        kind: 'task.assigned', severity: 'warning', title: `ข้อสั่งการ: ${x.title}`, body: due ? `กำหนดเสร็จ ${due}` : note,
        link: `#task/${taskId}`, entity_type: 'task', entity_id: taskId, exclude: u.user_id,
      });
    }
    return { ...(await c.query(`${DECISION_SELECT} WHERE x.decision_id = $1`, [x.decision_id])).rows[0], task_id: taskId };
  });
  res.json(out);
}));

// ===========================================================================
// Dashboards
// ===========================================================================
async function platformMetrics(c) {
  // ข้อมูลจากแพลตฟอร์ม AgroLink ในฐานข้อมูลเดียวกัน — นิยาม "Active" ต้องยืนยันก่อน จึงแสดงเฉพาะที่นับได้ตรง ๆ
  try {
    const r = (await c.query(
      `SELECT count(*) FILTER (WHERE org_type = 'Cooperative' AND kyb_status = 'Verified')::int AS coops_verified,
              (SELECT count(*)::int FROM identity.farmer WHERE status <> 'closed') AS farmers_registered
         FROM identity.organization`,
    )).rows[0];
    return { ...r, updated_at: new Date().toISOString() };
  } catch (e) { return { coops_verified: null, farmers_registered: null, updated_at: null }; }
}

async function kpiByDepartment(c, period) {
  const rows = (await c.query(
    `SELECT d.department_id, d.code, d.name, k.weight, r.achievement, r.status
       FROM workos.department d
       LEFT JOIN workos.kpi k ON k.department_id = d.department_id AND k.active AND k.level = 'department'
       LEFT JOIN workos.kpi_result r ON r.kpi_id = k.kpi_id AND r.period = $1
      WHERE d.active ORDER BY d.sort_order`, [period],
  )).rows;
  const by = new Map();
  rows.forEach((r) => {
    if (!by.has(r.department_id)) by.set(r.department_id, { department_id: r.department_id, code: r.code, name: r.name, kpis: 0, approved: [], submitted: 0, missing: 0, draft: 0 });
    const d = by.get(r.department_id);
    if (r.weight == null) return;
    d.kpis += 1;
    if (r.status === 'approved') d.approved.push({ achievement: r.achievement, weight: r.weight });
    else if (r.status === 'submitted') d.submitted += 1;
    else if (r.status === 'draft' || r.status === 'rejected') d.draft += 1;
    else d.missing += 1;
  });
  return [...by.values()].map((d) => ({ ...d, approved_count: d.approved.length, achievement: W.weightedAchievement(d.approved), approved: undefined }));
}

router.get('/dashboard/executive', wrap(async (req, res) => {
  const u = req.wu;
  if (!W.seesAll(u)) fail(403, 'forbidden');
  const period = periodOf(req);
  res.json(await db(async (c) => {
    const portfolio = (await c.query(
      `SELECT status, count(*)::int AS n FROM workos.project WHERE status NOT IN ('completed', 'cancelled') GROUP BY status`,
    )).rows;
    const decisions = (await c.query(`${DECISION_SELECT} WHERE x.status = 'pending' ORDER BY x.due_date NULLS LAST, x.created_at LIMIT 8`)).rows;
    const risks = (await c.query(
      `${RISK_SELECT} WHERE r.status <> 'closed' AND r.severity IN ('critical', 'high') ORDER BY ${SEV_ORDER}, r.due_date NULLS LAST LIMIT 8`,
    )).rows;
    const overdueByDept = (await c.query(
      `SELECT d.code, count(t.*)::int AS overdue FROM workos.department d LEFT JOIN workos.task t ON t.department_id = d.department_id
          AND t.status NOT IN ('completed', 'cancelled') AND t.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date
        WHERE d.active GROUP BY d.code, d.sort_order ORDER BY d.sort_order`,
    )).rows;
    const slipping = (await c.query(
      `SELECT x.name, x.planned_date, x.forecast_date, p.name AS project_name FROM workos.milestone x JOIN workos.project p ON p.project_id = x.project_id
        WHERE x.status NOT IN ('done', 'cancelled') AND (coalesce(x.forecast_date, x.planned_date) > x.planned_date
              OR x.planned_date < (now() AT TIME ZONE 'Asia/Bangkok')::date) ORDER BY x.planned_date LIMIT 6`,
    )).rows;
    const pm = await platformMetrics(c);
    const fin = await PHASE2.executiveFinance(c, period);
    // ตัวชี้วัดแพลตฟอร์มตามนิยามตั้งต้น (Phase 3 · workosMetrics) — ยังไม่รัน migration = ใช้ค่าเดิม
    const cfg = await MET.metricConfig(c);
    const met = {};
    for (const k of ['platform.gmv', 'platform.coops_active', 'platform.farmers_active']) met[k] = await MET.computeMetric(c, k, period, null, cfg);
    const active = portfolio.reduce((a, r) => a + r.n, 0);
    const onTrack = (portfolio.find((r) => r.status === 'on_track') || { n: 0 }).n;
    return {
      period,
      cards: {
        revenue: fin ? fin.revenue : { value: null, status: 'not_connected', note: 'ยังไม่ได้รัน grant_workos_phase2.sql' },
        expense: fin ? fin.expense : { value: null, status: 'not_connected', note: 'ยังไม่ได้รัน grant_workos_phase2.sql' },
        cooperatives: { value: pm.coops_verified, status: pm.coops_verified == null ? 'error' : 'live', note: 'สหกรณ์ที่ผ่าน KYB ในแพลตฟอร์ม (สะสม)', updated_at: pm.updated_at },
        farmers: { value: pm.farmers_registered, status: pm.farmers_registered == null ? 'error' : 'live', note: 'เกษตรกรที่ลงทะเบียน (สะสม)', updated_at: pm.updated_at },
        coops_active: { value: met['platform.coops_active'].value, status: met['platform.coops_active'].status === 'ok' ? 'definition_default' : 'error', note: 'มีธุรกรรมสำเร็จในเดือน · นิยามตั้งต้น' },
        farmers_active: { value: met['platform.farmers_active'].value, status: met['platform.farmers_active'].status === 'ok' ? 'definition_default' : 'error', note: 'มีธุรกรรมสำเร็จในเดือน · นิยามตั้งต้น' },
        gmv: { value: met['platform.gmv'].value, detail: met['platform.gmv'].detail, status: met['platform.gmv'].status === 'ok' ? 'definition_default' : 'error', note: 'ธุรกรรมสำเร็จในเดือน · นิยามตั้งต้น (ยืนยันที่ Administration)' },
        projects: { on_track: onTrack, active, status: 'live' },
      },
      departments: await kpiByDepartment(c, period),
      portfolio, decisions, risks, overdue_by_department: overdueByDept, slipping_milestones: slipping,
      revenue_trend: fin ? fin.revenue_trend : null, revenue_sources: fin ? fin.revenue_sources : null,
    };
  }));
}));

router.get('/dashboard/pmo', wrap(async (req, res) => {
  const u = req.wu;
  if (!W.seesAll(u)) fail(403, 'forbidden');
  const period = periodOf(req);
  const range = W.periodRange(period);
  res.json(await db(async (c) => {
    const projects = (await c.query(`${PROJECT_SELECT} WHERE p.status NOT IN ('completed', 'cancelled') ORDER BY p.code`)).rows;
    const milestones = (await c.query(
      `SELECT x.*, p.code AS project_code, p.name AS project_name, o.display_name AS owner_name,
              (coalesce(x.actual_date, x.forecast_date, x.planned_date) - x.planned_date) AS variance_days
         FROM workos.milestone x JOIN workos.project p ON p.project_id = x.project_id LEFT JOIN workos.app_user o ON o.user_id = x.owner_id
        WHERE x.status <> 'cancelled' AND p.status NOT IN ('completed', 'cancelled')
        ORDER BY p.code, x.planned_date`,
    )).rows;
    const overdue = (await c.query(
      `${TASK_SELECT} WHERE t.status NOT IN ('completed', 'cancelled') AND (t.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date OR t.blocked_reason IS NOT NULL
         OR EXISTS (SELECT 1 FROM workos.task_dependency td JOIN workos.task dt ON dt.task_id = td.depends_on_id WHERE td.task_id = t.task_id AND dt.status NOT IN ('completed', 'cancelled')))
        ORDER BY t.due_date NULLS LAST LIMIT 50`,
    )).rows;
    const unassigned = (await c.query(`SELECT count(*)::int AS n FROM workos.task WHERE assignee_id IS NULL AND status NOT IN ('completed', 'cancelled')`)).rows[0].n;
    const pendingReview = (await c.query(`SELECT count(*)::int AS n FROM workos.task WHERE status = 'pending_review'`)).rows[0].n;
    const risks = (await c.query(`${RISK_SELECT} WHERE r.status <> 'closed' ORDER BY ${SEV_ORDER}, r.due_date NULLS LAST LIMIT 30`)).rows;
    const due = milestones.filter((m) => m.status !== 'done' && ds(m.planned_date) >= range.start && ds(m.planned_date) <= range.end).length;
    return {
      period,
      cards: { active_projects: projects.length, milestones_due: due, overdue_tasks: overdue.filter((t) => t.overdue).length, open_risks: risks.length, unassigned, pending_review: pendingReview },
      projects, milestones, attention: overdue, risks, kpi_submission: await kpiByDepartment(c, period),
    };
  }));
}));

router.get('/dashboard/department/:id', wrap(async (req, res) => {
  const u = req.wu;
  const deptId = req.params.id;
  if (!isUuid(deptId)) fail(404, 'not_found');
  if (!W.canViewDepartment(u, deptId)) fail(403, 'forbidden');
  const period = periodOf(req);
  const range = W.periodRange(period);
  res.json(await db(async (c) => {
    const dept = (await c.query(
      `SELECT d.*, x.display_name AS director_name FROM workos.department d LEFT JOIN workos.app_user x ON x.user_id = d.director_user_id WHERE d.department_id = $1`, [deptId],
    )).rows[0];
    if (!dept) fail(404, 'not_found');
    const kpis = (await c.query(
      `SELECT k.kpi_id, k.code, k.name, k.unit, k.direction, k.weight, k.level, o.display_name AS owner_name, r.target, r.actual, r.achievement, r.status AS result_status
         FROM workos.kpi k LEFT JOIN workos.app_user o ON o.user_id = k.owner_id
         LEFT JOIN workos.kpi_result r ON r.kpi_id = k.kpi_id AND r.period = $2
        WHERE k.department_id = $1 AND k.active ORDER BY k.level, k.code`, [deptId, period],
    )).rows;
    const tasks = (await c.query(`${TASK_SELECT} WHERE t.department_id = $1 AND (t.status NOT IN ('completed', 'cancelled') OR t.completed_at >= $2::date) ORDER BY t.due_date NULLS LAST LIMIT 200`, [deptId, range.start])).rows;
    const workload = (await c.query(
      `SELECT a.user_id, a.display_name, a.position,
              -- สามกลุ่มไม่ซ้อนกัน (รวมกัน = งานค้างทั้งหมด): เกินกำหนดนับก่อน
              count(t.*) FILTER (WHERE t.status IN ('not_started', 'in_progress', 'changes_requested', 'on_hold') AND NOT COALESCE(t.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date, false))::int AS active,
              count(t.*) FILTER (WHERE t.status = 'pending_review' AND NOT COALESCE(t.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date, false))::int AS in_review,
              count(t.*) FILTER (WHERE t.status NOT IN ('completed', 'cancelled') AND t.due_date < (now() AT TIME ZONE 'Asia/Bangkok')::date)::int AS overdue,
              count(t.*) FILTER (WHERE t.status = 'completed' AND t.completed_at >= $2::date AND t.completed_at < ($3::date + 1))::int AS completed
         FROM workos.app_user a LEFT JOIN workos.task t ON t.assignee_id = a.user_id
        WHERE a.active AND a.department_id = $1 GROUP BY a.user_id ORDER BY a.display_name`, [deptId, range.start, range.end],
    )).rows;
    const issues = (await c.query(`${RISK_SELECT} WHERE r.department_id = $1 AND r.status <> 'closed' ORDER BY ${SEV_ORDER}`, [deptId])).rows;
    const decisions = (await c.query(`${DECISION_SELECT} WHERE x.department_id = $1 AND x.status = 'pending' ORDER BY x.due_date NULLS LAST`, [deptId])).rows;
    const done = tasks.filter((t) => t.status === 'completed' && t.completed_at && ds(t.completed_at) <= range.end);
    const approved = kpis.filter((k) => k.result_status === 'approved' && k.level === 'department');
    return {
      period, department: dept,
      cards: {
        kpi_achievement: W.weightedAchievement(approved), kpis_total: kpis.length, kpis_approved: approved.length,
        tasks_completed: done.length, overdue: tasks.filter((t) => t.overdue).length, open_issues: issues.length,
      },
      kpis, tasks, workload, issues, decisions,
    };
  }));
}));

router.get('/dashboard/me', wrap(async (req, res) => {
  const u = req.wu;
  const period = periodOf(req);
  res.json(await db(async (c) => {
    const tasks = (await c.query(`${TASK_SELECT} WHERE t.assignee_id = $1 AND (t.status NOT IN ('completed', 'cancelled') OR t.completed_at > now() - interval '30 days') ORDER BY t.due_date NULLS LAST`, [u.user_id])).rows;
    const toReview = (await c.query(`${TASK_SELECT} WHERE t.reviewer_id = $1 AND t.status = 'pending_review' ORDER BY t.due_date NULLS LAST`, [u.user_id])).rows;
    const kpis = (await c.query(
      `SELECT k.kpi_id, k.code, k.name, k.unit, k.direction, k.weight, k.evidence_required, r.target, r.actual, r.achievement, r.status AS result_status, r.review_note
         FROM workos.kpi k LEFT JOIN workos.kpi_result r ON r.kpi_id = k.kpi_id AND r.period = $2
        WHERE k.active AND k.owner_id = $1 ORDER BY k.code`, [u.user_id, period],
    )).rows;
    const feedback = (await c.query(
      `SELECT x.note, x.review_result, x.created_at, a.display_name AS author_name, t.code, t.title, t.task_id
         FROM workos.task_update x JOIN workos.task t ON t.task_id = x.task_id JOIN workos.app_user a ON a.user_id = x.author_id
        WHERE t.assignee_id = $1 AND x.author_id <> $1 AND x.kind IN ('review', 'comment') ORDER BY x.update_id DESC LIMIT 10`, [u.user_id],
    )).rows;
    const today = W.bangkokToday();
    const weekEnd = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86400e3).toISOString().slice(0, 10);
    const open = tasks.filter((t) => !W.CLOSED.has(t.status));
    const approved = kpis.filter((k) => k.result_status === 'approved');
    return {
      period,
      cards: {
        kpi_progress: W.weightedAchievement(approved), assigned: open.length,
        due_this_week: open.filter((t) => t.due_date && ds(t.due_date) >= today && ds(t.due_date) <= weekEnd).length,
        overdue: open.filter((t) => t.overdue).length, to_review: toReview.length,
      },
      tasks, to_review: toReview, kpis, feedback,
    };
  }));
}));

// ===========================================================================
// ผู้ดูแลระบบ: บุคลากร โครงสร้างองค์กร ประวัติการแก้ไข
// ===========================================================================
router.get('/admin/users', needAdmin, wrap(async (_req, res) => {
  res.json(await db(async (c) => (await c.query(
    `SELECT u.user_id, u.email, u.display_name, u.employee_id, u.position, u.department_id, d.name AS department_name, u.role, u.is_admin, u.active,
            u.last_login_at, (u.google_sub IS NOT NULL) AS google_linked
       FROM workos.app_user u LEFT JOIN workos.department d ON d.department_id = u.department_id ORDER BY u.active DESC, d.sort_order, u.display_name`,
  )).rows));
}));
function userFields(b, partial) {
  const f = {};
  const set = (k, v) => { if (!partial || b[k] !== undefined) f[k] = v; };
  if (!partial || b.email !== undefined) {
    f.email = String(b.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email)) fail(400, 'invalid_field', { field: 'email' });
    if (!f.email.endsWith(`@${allowedDomain()}`)) fail(400, 'domain_not_allowed', { domain: allowedDomain() });
  }
  set('display_name', str(b.display_name, 'display_name', { min: 2, max: 160, required: !partial }));
  set('employee_id', str(b.employee_id, 'employee_id', { max: 40 }));
  set('position', str(b.position, 'position', { max: 200 }));
  set('department_id', uuidOrNull(b.department_id, 'department_id'));
  set('role', oneOf(b.role, W.ROLES, 'role', 'employee'));
  if (b.is_admin !== undefined || !partial) f.is_admin = Boolean(b.is_admin);
  if (b.active !== undefined) f.active = Boolean(b.active);
  if (partial && b.role === undefined) delete f.role;
  return f;
}
router.post('/admin/users', needAdmin, wrap(async (req, res) => {
  const f = userFields(req.body || {}, false);
  try {
    const out = await tx(async (c) => {
      const cols = Object.keys(f);
      const row = (await c.query(`INSERT INTO workos.app_user (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, cols.map((k) => f[k]))).rows[0];
      await audit(c, req.wu.user_id, 'user.create', 'app_user', row.user_id, null, f);
      return row;
    });
    res.status(201).json(out);
  } catch (e) { if (e.code === '23505') fail(409, 'email_already_exists'); throw e; }
}));
router.patch('/admin/users/:id', needAdmin, wrap(async (req, res) => {
  if (!isUuid(req.params.id)) fail(404, 'not_found');
  const f = userFields(req.body || {}, true);
  try {
    const out = await tx(async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('workos.admins'))`);
      const u = (await c.query('SELECT * FROM workos.app_user WHERE user_id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!u) fail(404, 'not_found');
      if ((f.is_admin === false || f.active === false) && u.is_admin) {
        const others = (await c.query('SELECT count(*)::int AS n FROM workos.app_user WHERE is_admin AND active AND user_id <> $1', [u.user_id])).rows[0].n;
        if (others < 1) fail(409, 'last_admin');
      }
      if (f.email && f.email !== u.email) f.google_sub = null; // เปลี่ยนอีเมล = ผูกบัญชี Google ใหม่
      const cols = Object.keys(f);
      if (!cols.length) return u;
      const before = {}; cols.forEach((k) => { before[k] = u[k]; });
      const row = (await c.query(`UPDATE workos.app_user SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE user_id = $1 RETURNING *`, [u.user_id, ...cols.map((k) => f[k])])).rows[0];
      await audit(c, req.wu.user_id, 'user.update', 'app_user', u.user_id, before, f);
      return row;
    });
    res.json(out);
  } catch (e) { if (e.code === '23505') fail(409, 'email_already_exists'); throw e; }
}));
router.patch('/admin/departments/:id', needAdmin, wrap(async (req, res) => {
  if (!isUuid(req.params.id)) fail(404, 'not_found');
  const b = req.body || {};
  const f = {};
  if (b.name !== undefined) f.name = str(b.name, 'name', { min: 2, max: 160, required: true });
  if (b.name_en !== undefined) f.name_en = str(b.name_en, 'name_en', { max: 160 });
  if (b.director_user_id !== undefined) f.director_user_id = uuidOrNull(b.director_user_id, 'director_user_id');
  if (b.active !== undefined) f.active = Boolean(b.active);
  const out = await tx(async (c) => {
    const d = (await c.query('SELECT * FROM workos.department WHERE department_id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!d) fail(404, 'not_found');
    await assertActiveUser(c, f.director_user_id, 'director_user_id');
    const cols = Object.keys(f);
    if (!cols.length) return d;
    const before = {}; cols.forEach((k) => { before[k] = d[k]; });
    const row = (await c.query(`UPDATE workos.department SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE department_id = $1 RETURNING *`, [d.department_id, ...cols.map((k) => f[k])])).rows[0];
    await audit(c, req.wu.user_id, 'department.update', 'department', d.department_id, before, f);
    return row;
  });
  res.json(out);
}));

router.get('/audit', wrap(async (req, res) => {
  const u = req.wu;
  if (!(u.is_admin || ['ceo', 'pmo'].includes(u.role))) fail(403, 'forbidden');
  const params = [];
  let where = 'true';
  if (req.query.entity_type) { params.push(String(req.query.entity_type)); where += ` AND l.entity_type = $${params.length}`; }
  if (req.query.entity_id) { params.push(String(req.query.entity_id)); where += ` AND l.entity_id = $${params.length}`; }
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  res.json(await db(async (c) => (await c.query(
    `SELECT l.*, a.display_name AS actor_name FROM workos.audit_log l LEFT JOIN workos.app_user a ON a.user_id = l.actor_id
      WHERE ${where} ORDER BY l.audit_id DESC LIMIT ${limit}`, params,
  )).rows));
}));

// ===========================================================================
// Phase 2: แจ้งเตือน · OKR · Finance basic · Business Pipeline (routes/workosPhase2.js)
// ===========================================================================
const PHASE2 = require('./workosPhase2').install(router, {
  db, tx, audit, str, uuidOrNull, dateOrNull, oneOf, num, isUuid, ds, addEvidence, wrap, needAdmin, assertActiveUser,
});
// Phase 3: KPI อัตโนมัติจากแพลตฟอร์ม · Management Brief · Analytics · รายงาน PDF/Excel (routes/workosPhase3.js)
require('./workosPhase3').install(router, { db, tx, audit, isUuid, wrap, needAdmin });

// ---------------------------------------------------------------------------
router.use((err, _req, res, next) => {
  if (err && err.expose) return res.status(err.status).json(err.expose);
  if (err && ['42P01', '3F000'].includes(err.code)) return res.status(503).json({ error: 'workos_migration_not_applied' });
  if (err && err.code === '23503') return res.status(400).json({ error: 'invalid_reference' });
  if (err && err.code === '23514') return res.status(400).json({ error: 'invalid_value' });
  if (err && err.code === '23505') return res.status(409).json({ error: 'duplicate' });
  return next(err);
});

module.exports = router;
module.exports._test = { taskScopeSql, resolveLogin };
