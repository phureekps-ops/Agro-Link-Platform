/**
 * ค่าปรับและค่าชดเชยรถสำรอง (ระบบขนส่งรวม ช่วง 5) — ตั้งยอดตามสัญญา ใช้ได้เมื่อมีหลักฐานและผู้อนุมัติ
 *   propose → คู่กรณีชี้แจง (accept/dispute) หรือครบเวลา → ทีมงานตัดสิน (คนละคนกับผู้เสนอ)
 *   penalty    ค่าปรับรถเดิม: ต้องอ้างกติกาที่เปิดใช้ (มีเลขสัญญา) ตรงผู้ว่าจ้าง/สินค้า/เหตุ · ยอดตามกติกา แบ่งให้รถสำรองตามร้อยละ
 *   backup_pay ค่าตอบแทนรถสำรอง: งานเร่งด่วน รถเปล่า เสียเวลา ระยะทางเพิ่ม · prior_leg ค่าช่วงที่รถเดิมวิ่งไปแล้ว
 * ระบบไม่คิดเองและไม่ตัดเงิน — ยอดที่อนุมัติใช้สรุปยอดในช่วง 9
 */
const WP = require('./workProof');
const NT = require('./workNotify');
const { httpErr } = require('./fleetBooking');

const KIND_TH = { penalty: 'ค่าปรับ', backup_pay: 'ค่าตอบแทนรถสำรอง', prior_leg: 'ค่าขนส่งช่วงรถเดิม' };
const ITEMS = { urgent: 'ค่ารับงานเร่งด่วน', empty_run: 'ค่าเดินรถเปล่า', waiting: 'ค่าเสียเวลา', extra_distance: 'ค่าใช้จ่ายตามระยะทาง', other: 'อื่น ๆ' };
const str = (v) => String(v ?? '').trim();
const r2 = (x) => Math.round(x * 100) / 100;
const side = (s, k) => (s.type === 'farmer' ? { [`${k}_farmer_id`]: s.id, [`${k}_org_id`]: null } : { [`${k}_org_id`]: s.id, [`${k}_farmer_id`]: null });
const isSide = (x, k, s) => (s.type === 'farmer' ? x[`${k}_farmer_id`] === s.id : s.type === 'organization' && x[`${k}_org_id`] === s.id);
/** ผู้ใช้ปัจจุบัน { type, id, actor } */

async function propose(c, { incident: i, job: j, me, body: b }) {
  const kind = str(b.kind); if (!['penalty', 'backup_pay'].includes(kind)) throw httpErr(400, 'invalid_kind');
  const reason = str(b.reason); if (reason.length < 3 || reason.length > 1000) throw httpErr(400, 'reason_required');
  const bk = (await c.query(`SELECT * FROM logistics.backup_request WHERE job_id = $1 AND incident_id = $2 AND status = 'confirmed'`, [j.job_id, i.incident_id])).rows[0] || null;
  const requester = j.requester_org_id ? { type: 'organization', id: j.requester_org_id } : { type: 'farmer', id: j.requester_farmer_id };
  const isRequester = me.type === requester.type && me.id === requester.id;
  const files = WP.readFiles(b.files, { pdf: true });
  let row;
  if (kind === 'penalty') {
    if (!isRequester && me.type !== 'platform') throw httpErr(403, 'requester_only');
    const rule = (await c.query('SELECT * FROM logistics.compensation_rule WHERE rule_id = $1 AND active', [/^[0-9a-f-]{36}$/i.test(str(b.rule_id)) ? b.rule_id : null])).rows[0];
    if (!rule) throw httpErr(409, 'contract_rule_required');
    if ((rule.requester_org_id && rule.requester_org_id !== j.requester_org_id) || (rule.cargo_types.length && !rule.cargo_types.includes(j.cargo_type)) || !rule.incident_codes.includes(i.code)) throw httpErr(409, 'rule_not_applicable');
    const total = Number(rule.penalty_amount); const share = bk ? r2(total * Number(rule.backup_share_percent) / 100) : 0;
    row = { rule_id: rule.rule_id, ...side({ type: 'organization', id: i.carrier_org_id }, 'payer'), ...side(requester, 'payee'), items: [{ code: 'penalty', amount: total, note: `${rule.name} · ${rule.contract_ref}` }], amount: total, backup_org_id: share ? bk.new_org_id : null, backup_amount: share };
  } else {
    if (!bk) throw httpErr(409, 'backup_not_confirmed');
    if (!isRequester && !(me.type === 'organization' && me.id === bk.new_org_id) && me.type !== 'platform') throw httpErr(403, 'not_a_party');
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 10).map((x) => ({ code: str(x && x.code), amount: r2(Number(x && x.amount)), note: str(x && x.note).slice(0, 200) || null }));
    if (!items.length || items.some((x) => !ITEMS[x.code] || !(x.amount > 0 && x.amount <= 1e6))) throw httpErr(400, 'invalid_items');
    row = { rule_id: null, ...side(requester, 'payer'), ...side({ type: 'organization', id: bk.new_org_id }, 'payee'), items, amount: r2(items.reduce((a, x) => a + x.amount, 0)), backup_org_id: null, backup_amount: 0 };
  }
  // หลักฐานที่ใช้พิจารณา: ไฟล์ที่แนบครั้งนี้ หรือรูปในเหตุ/หลักฐานรับ-ส่งของงาน
  const have = files.length || (await c.query(
    `SELECT 1 FROM logistics.work_file f WHERE (f.owner_kind = 'incident' AND f.owner_id = $1) OR (f.owner_kind = 'proof' AND f.owner_id IN (SELECT proof_id FROM logistics.work_proof WHERE work_kind = 'transport_job' AND work_id = $2)) LIMIT 1`, [i.incident_id, j.job_id],
  )).rowCount;
  if (!have) throw httpErr(409, 'evidence_required');
  const role = me.type === 'platform' ? 'platform' : isSide(row, 'payer', me) ? 'payer' : 'payee';
  let x;
  try {
    x = (await c.query(
      `INSERT INTO logistics.compensation_case (job_id, incident_id, backup_id, kind, rule_id, payer_org_id, payer_farmer_id, payee_org_id, payee_farmer_id, items, amount, backup_org_id, backup_amount, reason, proposed_by, proposed_role, respond_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, now() + make_interval(hours => (SELECT response_hours FROM logistics.transport_settings)::int)) RETURNING *`,
      [j.job_id, i.incident_id, bk ? bk.backup_id : null, kind, row.rule_id, row.payer_org_id, row.payer_farmer_id, row.payee_org_id, row.payee_farmer_id, JSON.stringify(row.items), row.amount, row.backup_org_id, row.backup_amount, reason, me.actor, role],
    )).rows[0];
  } catch (e) { if (e.code === '23505') throw httpErr(409, 'case_exists'); throw e; }
  await WP.saveFiles(c, 'case', x.case_id, files, me.actor);
  const other = role === 'payer' ? 'payee' : 'payer';
  await NT.add(c, { org: x[`${other}_org_id`], farmer: x[`${other}_farmer_id`] }, { kind: 'transport_job', id: j.job_id }, `${j.job_no}: ${KIND_TH[kind]} ${Number(x.amount).toLocaleString('th-TH')} บาท — ขอให้ชี้แจง`, `${reason}\nตอบภายใน ${new Date(x.respond_by).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short' })}`);
  return { case_id: x.case_id, case_no: x.case_no, amount: Number(x.amount), backup_amount: Number(x.backup_amount) };
}
const lock = async (c, id) => (await c.query('SELECT * FROM logistics.compensation_case WHERE case_id = $1 FOR UPDATE', [id])).rows[0] || (() => { throw httpErr(404, 'case_not_found'); })();
/** ฝ่ายที่ต้องตอบ: อีกฝั่งของผู้เสนอ · ทีมงานเสนอ = ผู้จ่าย */
const respondent = (x) => (x.proposed_role === 'payer' ? 'payee' : 'payer');
async function respond(c, id, me, b) {
  const x = await lock(c, id);
  if (!isSide(x, respondent(x), me)) throw httpErr(isSide(x, x.proposed_role, me) ? 409 : 403, isSide(x, x.proposed_role, me) ? 'waiting_other_party' : 'not_a_party');
  if (x.status !== 'proposed') throw httpErr(409, 'case_answered', { status: x.status });
  if (typeof b.accept !== 'boolean') throw httpErr(400, 'accept_required');
  const st = str(b.statement); if (!b.accept && st.length < 3) throw httpErr(400, 'statement_required');
  await WP.saveFiles(c, 'case', id, WP.readFiles(b.files, { pdf: true }), me.actor);
  await c.query('UPDATE logistics.compensation_case SET status = $2, statement = $3, responded_by = $4, responded_at = now(), updated_at = now() WHERE case_id = $1', [id, b.accept ? 'accepted' : 'disputed', st.slice(0, 1000) || null, me.actor]);
  return { ok: true, status: b.accept ? 'accepted' : 'disputed' };
}
async function withdraw(c, id, me) {
  const x = await lock(c, id);
  if (x.proposed_by !== me.actor && !isSide(x, x.proposed_role, me)) throw httpErr(403, 'not_a_party');
  if (!['proposed', 'accepted', 'disputed'].includes(x.status)) throw httpErr(409, 'case_decided');
  await c.query(`UPDATE logistics.compensation_case SET status = 'withdrawn', updated_at = now() WHERE case_id = $1`, [id]);
  return { ok: true };
}
async function decide(c, id, actor, b) {
  const x = await lock(c, id);
  if (!['proposed', 'accepted', 'disputed'].includes(x.status)) throw httpErr(409, 'case_decided', { status: x.status });
  if (x.status === 'proposed' && new Date(x.respond_by).getTime() > Date.now()) throw httpErr(409, 'waiting_statement', { respond_by: x.respond_by });
  const note = str(b.note); if (note.length < 3) throw httpErr(400, 'note_required');
  if (typeof b.approve !== 'boolean') throw httpErr(400, 'approve_required');
  if (b.approve && x.proposed_by === actor) throw httpErr(409, 'approver_must_differ');
  const amt = b.approve ? (b.amount === undefined || b.amount === '' || b.amount === null ? Number(x.amount) : r2(Number(b.amount))) : null;
  if (b.approve && !(amt > 0 && amt <= Number(x.amount))) throw httpErr(400, 'invalid_amount', { max: Number(x.amount) });
  await c.query(`UPDATE logistics.compensation_case SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4, approved_amount = $5::numeric, backup_amount = CASE WHEN $5::numeric IS NULL THEN 0 ELSE round(backup_amount * $5::numeric / amount, 2) END, updated_at = now() WHERE case_id = $1`,
    [id, b.approve ? 'approved' : 'rejected', actor, note.slice(0, 1000), amt]);
  const j = (await c.query('SELECT job_no FROM procurement.transport_job WHERE job_id = $1', [x.job_id])).rows[0];
  for (const k of ['payer', 'payee']) await NT.add(c, { org: x[`${k}_org_id`], farmer: x[`${k}_farmer_id`] }, { kind: 'transport_job', id: x.job_id }, `${j.job_no}: ผลพิจารณา${KIND_TH[x.kind]} — ${b.approve ? `อนุมัติ ${amt.toLocaleString('th-TH')} บาท` : 'ไม่อนุมัติ'}`, note); // eslint-disable-line no-await-in-loop
  return { ok: true, status: b.approve ? 'approved' : 'rejected', approved_amount: amt };
}
/** รายการของงานหนึ่งงาน (ตามสิทธิ์ผู้ดู) หรือทุกงาน (ทีมงาน) */
async function list(c, { kind = 'transport_job', id = null, who = { role: 'platform' }, open = false }) {
  if (kind !== 'transport_job' || who.role === 'buyer') return [];
  const rows = (await c.query(
    `SELECT x.*, j.job_no, i.code AS incident_code, r.name AS rule_name, r.contract_ref, COALESCE(po.org_name, pf.full_name) AS payer_name, COALESCE(eo.org_name, ef.full_name) AS payee_name, bo.org_name AS backup_name
       FROM logistics.compensation_case x JOIN procurement.transport_job j ON j.job_id = x.job_id JOIN logistics.work_incident i ON i.incident_id = x.incident_id LEFT JOIN logistics.compensation_rule r ON r.rule_id = x.rule_id
       LEFT JOIN identity.organization po ON po.org_id = x.payer_org_id LEFT JOIN identity.farmer pf ON pf.farmer_id = x.payer_farmer_id LEFT JOIN identity.organization eo ON eo.org_id = x.payee_org_id LEFT JOIN identity.farmer ef ON ef.farmer_id = x.payee_farmer_id
       LEFT JOIN identity.organization bo ON bo.org_id = x.backup_org_id
      WHERE ($1::uuid IS NULL OR x.job_id = $1) AND ($2::uuid IS NULL OR $2 IN (x.payer_org_id, x.payee_org_id, x.backup_org_id)) AND (NOT $3 OR x.status IN ('proposed', 'accepted', 'disputed')) ORDER BY x.created_at DESC LIMIT 200`,
    [id, ['carrier', 'prior_carrier'].includes(who.role) ? who.org : null, open],
  )).rows;
  const f = await WP.filesOf(c, 'case', rows.map((x) => x.case_id));
  return rows.map((x) => ({ case_id: x.case_id, case_no: x.case_no, job_id: x.job_id, job_no: x.job_no, incident_id: x.incident_id, incident_code: x.incident_code, kind: x.kind, kind_th: KIND_TH[x.kind], rule_name: x.rule_name, contract_ref: x.contract_ref, payer_name: x.payer_name, payee_name: x.payee_name, items: x.items.map((y) => ({ ...y, code_th: ITEMS[y.code] || KIND_TH[y.code] })),
    amount: Number(x.amount), backup_name: x.backup_name, backup_amount: Number(x.backup_amount), reason: x.reason, status: x.status, respond_by: x.respond_by, statement: x.statement, responded_at: x.responded_at, decision_note: x.decision_note, decided_at: x.decided_at, approved_amount: x.approved_amount === null ? null : Number(x.approved_amount),
    created_at: x.created_at, files: f(x.case_id), can_respond: x.status === 'proposed' && (who.role === 'requester' ? respondent(x) === (x.kind === 'penalty' ? 'payee' : 'payer') : Boolean(who.org) && x[`${respondent(x)}_org_id`] === who.org),
    ready: x.status !== 'proposed' || new Date(x.respond_by).getTime() <= Date.now() }));
}
module.exports = { KIND_TH, ITEMS, propose, respond, withdraw, decide, list };
