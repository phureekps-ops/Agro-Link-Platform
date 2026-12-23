const express = require('express');

const { withSessionContext, logAccess } = require('../db/pool');
const { requireAuth, requireOrganizationOrStaff, requirePlatform } = require('../middleware/auth');
const PV = require('../lib/provincial');
const AC = require('../lib/provincialAccess');
const PB = require('../lib/partnerPlaybook');

/**
 * คู่มือ 90 วันของพันธมิตรจังหวัด + ข้อสอบคู่มือ (db/grant_partner_playbook_pb1.sql · lib/partnerPlaybook.js)
 *   agent (mount ที่ /agent) — เจ้าของบัญชีพันธมิตรและทีมทุกบทบาทอ่านและสอบได้ · ติ๊กเช็กลิสต์ได้ยกเว้นบทบาทดูอย่างเดียว
 *     GET  /agent/playbook?province=           เนื้อหา + เช็กลิสต์ของจังหวัด + ผลสอบของตน (ยังไม่รัน SQL = อ่านเนื้อหาได้ ready: false)
 *     POST /agent/playbook/check               { province, item, done }
 *     POST /agent/playbook/start               { province, started_on: YYYY-MM-DD }
 *     GET  /agent/playbook/exam                ข้อสอบ (ไม่มีเฉลย) + ผลของตน
 *     POST /agent/playbook/exam                { answers: { [เลขข้อ]: 0–3 } } → คะแนน + หัวข้อที่ควรทบทวน
 *   admin (mount ที่ /admin)
 *     GET  /admin/provincial/playbook          ความคืบหน้ารายจังหวัด ผลสอบ และเฉลย
 */
const { fail, db, route, agent: agentOf, scope } = AC;
const agent = express.Router();
agent.use('/playbook', requireAuth, requireOrganizationOrStaff);

const isReady = async (c) => (await c.query(`SELECT to_regclass('provincial.playbook_exam') IS NOT NULL AS ok`)).rows[0].ok;
const mustReady = async (c) => { if (!(await isReady(c))) fail(409, 'playbook_not_ready'); };
const canEdit = (me) => me.perms.includes('invite');
const EXAM_COLS = 'attempts, best_score, last_score, total, passed_at';
const myExam = async (c, req) => (await c.query(`SELECT ${EXAM_COLS} FROM provincial.playbook_exam WHERE subject_type = $1 AND subject_id = $2`,
  [req.subject.subjectType, req.subject.subjectId])).rows[0] || null;

async function progress(c, orgId, province) {
  const checks = (await c.query(
    `SELECT item_key, done_at, done_by_name FROM provincial.playbook_check WHERE agent_org_id = $1 AND province_code = $2`, [orgId, province],
  )).rows.filter((x) => PB.ITEM_KEYS.includes(x.item_key));
  const plan = (await c.query(
    `SELECT to_char(started_on, 'YYYY-MM-DD') AS started_on, (now() AT TIME ZONE 'Asia/Bangkok')::date - started_on + 1 AS day_no
       FROM provincial.playbook_plan WHERE agent_org_id = $1 AND province_code = $2`, [orgId, province],
  )).rows[0] || { started_on: null, day_no: null };
  return { checks, started_on: plan.started_on, day_no: plan.day_no, total: PB.ITEM_KEYS.length };
}

agent.get('/playbook', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req);
  const ready = await isReady(c);
  return { province: t, ready, can_edit: ready && canEdit(org.me), guide: PB.guide(),
    progress: ready ? await progress(c, org.org_id, t.province_code) : { checks: [], started_on: null, day_no: null, total: PB.ITEM_KEYS.length },
    exam: ready ? await myExam(c, req) : null };
})));

agent.post('/playbook/check', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req, 'invite');
  await mustReady(c);
  const { item, done } = req.body || {};
  if (!PB.ITEM_KEYS.includes(item)) fail(400, 'invalid_input', { field: 'item' });
  if (typeof done !== 'boolean') fail(400, 'invalid_input', { field: 'done' });
  if (done) {
    await c.query(
      `INSERT INTO provincial.playbook_check (agent_org_id, province_code, item_key, done_by, done_by_name) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [org.org_id, t.province_code, item, org.me.label, org.me.name || org.org_name],
    );
  } else {
    await c.query('DELETE FROM provincial.playbook_check WHERE agent_org_id = $1 AND province_code = $2 AND item_key = $3', [org.org_id, t.province_code, item]);
  }
  await logAccess(c, 'write', 'provincial.playbook_check', t.territory_id);
  return progress(c, org.org_id, t.province_code);
})));

agent.post('/playbook/start', route((req) => db(req, async (c) => {
  const { org, t } = await scope(c, req, 'invite');
  await mustReady(c);
  const v = PV.str(req.body && req.body.started_on);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v || Math.abs(d.getTime() - Date.now()) > 366 * 864e5) fail(400, 'invalid_input', { field: 'started_on' });
  await c.query(
    `INSERT INTO provincial.playbook_plan (agent_org_id, province_code, started_on, set_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (agent_org_id, province_code) DO UPDATE SET started_on = EXCLUDED.started_on, set_by = EXCLUDED.set_by, updated_at = now()`,
    [org.org_id, t.province_code, v, org.me.label],
  );
  await logAccess(c, 'write', 'provincial.playbook_plan', t.territory_id);
  return progress(c, org.org_id, t.province_code);
})));

agent.get('/playbook/exam', route((req) => db(req, async (c) => {
  const org = await agentOf(c, req);
  const ready = await isReady(c);
  return { ready, learner: org.me.name || org.org_name, ...PB.paper(), result: ready ? await myExam(c, req) : null };
})));

agent.post('/playbook/exam', route((req) => db(req, async (c) => {
  const org = await agentOf(c, req);
  await mustReady(c);
  const g = PB.grade(req.body && req.body.answers);
  if (!g) fail(400, 'invalid_input', { field: 'answers' });
  // สอบซ้ำได้ เก็บคะแนนสูงสุดและวันที่ผ่านครั้งแรก · จำนวนข้อเปลี่ยน (เปิดข้อที่พักไว้) = เริ่มนับคะแนนสูงสุดใหม่ แต่ผลที่ผ่านแล้วยังอยู่
  const result = (await c.query(
    `INSERT INTO provincial.playbook_exam AS e (subject_type, subject_id, agent_org_id, learner, best_score, last_score, total, passed_at)
     VALUES ($1, $2, $3, $4, $5, $5, $6, CASE WHEN $7 THEN now() END)
     ON CONFLICT (subject_type, subject_id) DO UPDATE SET agent_org_id = EXCLUDED.agent_org_id, learner = EXCLUDED.learner, attempts = e.attempts + 1,
       last_score = EXCLUDED.last_score, best_score = CASE WHEN e.total = EXCLUDED.total THEN GREATEST(e.best_score, EXCLUDED.last_score) ELSE EXCLUDED.last_score END,
       total = EXCLUDED.total, passed_at = COALESCE(e.passed_at, EXCLUDED.passed_at), updated_at = now()
     RETURNING ${EXAM_COLS}`,
    [req.subject.subjectType, req.subject.subjectId, org.org_id, org.me.name || org.org_name, g.score, g.total, g.pass],
  )).rows[0];
  await logAccess(c, 'write', 'provincial.playbook_exam', org.org_id);
  return { ...g, result };
})));

/* ---------------------------------------------------------------- ส่วนกลาง */
const admin = express.Router();
admin.get('/provincial/playbook', requireAuth, requirePlatform, route((req) => withSessionContext('platform', req.subject.subjectId, async (c) => {
  const answers = PB.answerSheet();
  if (!(await isReady(c))) return { ready: false, provinces: [], exams: [], answers };
  const provinces = (await c.query(
    `SELECT p.province_code, p.province_name_th, o.org_name, to_char(pl.started_on, 'YYYY-MM-DD') AS started_on,
            (now() AT TIME ZONE 'Asia/Bangkok')::date - pl.started_on + 1 AS day_no,
            (SELECT count(*)::int FROM provincial.playbook_check k WHERE k.agent_org_id = t.agent_org_id AND k.province_code = t.province_code AND k.item_key = ANY($1::text[])) AS done,
            (SELECT max(k.done_at) FROM provincial.playbook_check k WHERE k.agent_org_id = t.agent_org_id AND k.province_code = t.province_code) AS last_at
       FROM provincial.territory t JOIN registry.province p ON p.province_code = t.province_code JOIN identity.organization o ON o.org_id = t.agent_org_id
       LEFT JOIN provincial.playbook_plan pl ON pl.agent_org_id = t.agent_org_id AND pl.province_code = t.province_code
      WHERE t.status = ANY($2::text[]) ORDER BY p.province_name_th`, [PB.ITEM_KEYS, PV.LIVE],
  )).rows;
  const exams = (await c.query(
    `SELECT e.learner, o.org_name, e.subject_type, e.attempts, e.best_score, e.last_score, e.total, e.passed_at, e.updated_at
       FROM provincial.playbook_exam e JOIN identity.organization o ON o.org_id = e.agent_org_id ORDER BY e.updated_at DESC LIMIT 200`,
  )).rows;
  await logAccess(c, 'read', 'provincial.playbook_exam', null);
  return { ready: true, items: PB.ITEM_KEYS.length, provinces, exams, answers };
})));

module.exports = { agent, admin };
