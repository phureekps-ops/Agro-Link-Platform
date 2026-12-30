/**
 * มอบเขตและเปลี่ยนสถานะเขตของ CEO จังหวัด — ใช้ร่วมกันโดยเมนู CEO จังหวัด (routes/adminProvincial.js) และคำสั่งแต่งตั้ง (lib/ceoAppointment.js)
 * ทุกคำสั่งต้องอยู่ในธุรกรรมของผู้เรียก
 */
const PV = require('./provincial');
const CEO = require('./provincialCeo');
const K = require('./provincialContract');

const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const NEXT = { pilot: ['active', 'suspended', 'ended'], active: ['suspended', 'ended'], suspended: ['pilot', 'active', 'ended'] };
const A = () => require('./ceoAppointment'); // eslint-disable-line global-require

const verified = async (c, id) => (await c.query(`SELECT 1 FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'ProvincialAgent' AND r.status = 'Verified' WHERE o.org_id = $1 AND o.kyb_status = 'Verified'`, [id])).rowCount > 0;

/** b = { province_code, agent_org_id, status, starts_on, ends_on, contract_no, note, scope_label } · order = มาจากคำสั่งแต่งตั้ง ใช้วันมีผลตามคำสั่ง */
async function open(c, b, by, { order = false } = {}) {
  const p = await PV.province(c, PV.str(b.province_code)); if (!p) fail(400, 'invalid_input', { field: 'province_code' });
  const agentId = PV.str(b.agent_org_id); if (!UUID_RE.test(agentId)) fail(400, 'invalid_input', { field: 'agent_org_id' });
  const status = PV.str(b.status) || 'pilot'; if (!['pilot', 'active'].includes(status)) fail(400, 'invalid_input', { field: 'status' });
  if (!(await verified(c, agentId))) fail(409, 'agent_not_verified');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`territory:${p.province_code}`]); let many = await CEO.multi(c, p.province_code); const others = await CEO.live(c, p.province_code);
  if (others.some((x) => x.agent_org_id === agentId)) fail(409, 'agent_has_province'); if (others.length && !(await CEO.ready(c))) fail(409, 'province_taken');
  const deal = await K.signedFor(c, p.province_code, agentId); if (deal && !order && await A().linked(c, deal.contract_id)) fail(409, 'use_appointment_order');
  const starts = deal && !order ? deal.starts_on : PV.str(b.starts_on); if (!DATE_RE.test(starts)) fail(400, 'invalid_input', { field: 'starts_on' });
  const ends = deal ? deal.ends_on : PV.str(b.ends_on) || null; if (ends && (!DATE_RE.test(ends) || ends < starts)) fail(400, 'invalid_input', { field: 'ends_on' });
  const contract = deal ? deal.contract_no : PV.str(b.contract_no).slice(0, 60) || null; let note = PV.str(b.note).slice(0, 500) || null; let t; let kept = null;
  const own = deal && deal.scope_label && deal.scope_label !== K.WHOLE ? deal.scope_label : null; // ขอบเขตเฉพาะในสัญญา
  if (others.length && !order && !(deal && deal.shared)) { const said = await CEO.askExclusive(c, p.province_code, agentId, b); if (said) note = [note, said].filter(Boolean).join(' · ').slice(0, 500); }
  // เพิ่มรายที่สอง หรือสัญญาให้ดูแลเฉพาะบางพื้นที่ = จังหวัดแบ่งเป็นหลาย CEO ตั้งแต่ตอนนี้
  if (!many && (others.length || (own && deal.shared))) { kept = (await CEO.open(c, p.province_code, by)).kept; many = true; }
  try {
    t = (await c.query(`INSERT INTO provincial.territory (province_code, agent_org_id, status, contract_no, starts_on, ends_on, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`, [p.province_code, agentId, status, contract, starts, ends, note, by])).rows[0];
  } catch (err) { if (err.code === '23505') fail(409, 'province_taken'); throw err; }
  const scope = CEO.label(own || b.scope_label); if (many && scope) t = (await c.query('UPDATE provincial.territory SET scope_label = $2 WHERE territory_id = $1 RETURNING *', [t.territory_id, scope])).rows[0];
  await c.query('INSERT INTO provincial.territory_event (territory_id, status, note, actor) VALUES ($1, $2, $3, $4)', [t.territory_id, status, note || 'มอบเขต', by]);
  if (deal) await K.useFor(c, deal.contract_id, t.territory_id, by); await PV.defaultInvite(c, agentId, p.province_code, by); return kept === null ? t : { ...t, kept };
}

async function setStatus(c, id, to, noteText, by) {
  if (!UUID_RE.test(PV.str(id))) fail(404, 'territory_not_found');
  const t = (await c.query('SELECT * FROM provincial.territory WHERE territory_id = $1 FOR UPDATE', [id])).rows[0]; if (!t) fail(404, 'territory_not_found');
  if (!(NEXT[t.status] || []).includes(to)) fail(409, 'invalid_transition', { from: t.status, to });
  const note = PV.str(noteText).slice(0, 500) || null; const editor = await CEO.pageEditor(c, t.province_code); if (to === 'ended' && !note) fail(400, 'invalid_input', { field: 'note' });
  if (t.status === 'suspended' && to !== 'ended') await A().recheck(c, id); // คืนสิทธิ์: เขตที่มาจากคำสั่งแต่งตั้งต้องผ่านการตรวจซ้ำ
  await c.query(
    `UPDATE provincial.territory SET status = $2, ended_at = CASE WHEN $2 = 'ended' THEN now() ELSE NULL END,
            ends_on = CASE WHEN $2 = 'ended' THEN GREATEST(starts_on, LEAST(COALESCE(ends_on, (now() AT TIME ZONE 'Asia/Bangkok')::date), (now() AT TIME ZONE 'Asia/Bangkok')::date)) ELSE ends_on END,
            updated_at = now() WHERE territory_id = $1`, [id, to],
  );
  // ตัวแทนพ้นสภาพ = ลิงก์ชวนของจังหวัดนั้นปิด (การผูกสมาชิกสิ้นสุดตามข้อตัดสินใจข้อ 6)
  if (to === 'ended') {
    await c.query('UPDATE provincial.invite SET active = false WHERE agent_org_id = $1 AND province_code = $2', [t.agent_org_id, t.province_code]);
    // หน้าเว็บจังหวัดมีชื่อและช่องทางติดต่อของตัวแทนเดิม — ปิดและล้างร่าง ให้ตัวแทนรายใหม่เขียนใหม่
    if (!editor || editor.territory_id === id) await c.query(`UPDATE provincial.page SET published = NULL, draft = '{}'::jsonb, status = 'draft', submitted_at = NULL, review_note = NULL,
                    published_at = NULL, updated_at = now() WHERE province_code = $1`, [t.province_code]);
  }
  await c.query('INSERT INTO provincial.territory_event (territory_id, status, note, actor) VALUES ($1, $2, $3, $4)', [id, to, note, by]);
  await A().onStatus(c, id, t.status, to, note, by); return { ok: true, status: to };
}

module.exports = { NEXT, open, setStatus, verified };
