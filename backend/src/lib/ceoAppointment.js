/**
 * คัดเลือก CEO จังหวัด ช่วง 2 (db/grant_ceo_appointment_rc2.sql · SDS CEO Recruitment & Appointment v1.0)
 *   อนุมัติแล้ว → ออกสัญญาตามขอบเขตที่อนุมัติ (lib/provincialContract.js) → ลงนามครบ → คำสั่งแต่งตั้ง → ถึงวันมีผล → เปิดเขต (lib/provincialTerritory.js) → ทบทวนแผนวันที่ 30/60/90
 *   สิทธิ์จริงคือเขตใน provincial.territory เท่านั้น · เปิดไม่สำเร็จ = ยังรอ ลองใหม่ได้ ได้สิทธิ์และลิงก์รับสมาชิกชุดเดียว
 *   ผลงานต่ำกว่าเป้าไม่ตัดสิทธิ์เอง · พัก คืน ยุติสิทธิ์ เฉพาะเจ้าของระบบ
 */
const PV = require('./provincial');
const CEO = require('./provincialCeo');
const K = require('./provincialContract');
const R = require('./ceoRecruit');
const TX = require('./memberTxn');
const RG = require('./provincialRegion');
const WN = require('./workNotify');

const { str } = PV; const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); }; const bad = (field, extra = {}) => fail(400, 'invalid_input', { field, ...extra });
const T = () => require('./provincialTerritory'); // eslint-disable-line global-require
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/; const isDate = (v) => DATE_RE.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v; const { today } = K; const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const thDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('th-TH', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
const STATUS_TH = { pending: 'รอเปิดสิทธิ์', active: 'ปฏิบัติงาน', suspended: 'พักสิทธิ์', ended: 'สิ้นสุดแล้ว' }; const RESULT_TH = { continue: 'ดำเนินงานต่อ', adjust: 'ปรับแผน', rights_review: 'เสนอทบทวนสิทธิ์' };
const isReady = async (c) => (await c.query(`SELECT to_regclass('provincial.ceo_plan_review') IS NOT NULL AS ok`)).rows[0].ok; const need = async (c) => { if (!(await isReady(c))) fail(503, 'appointment_not_ready'); };

const COLS = `z.*, to_char(z.starts_on, 'YYYY-MM-DD') AS starts_on, a.province_code, p.province_name_th AS province, p.iso_code, a.ref, o.org_name AS agent_name, k.contract_no, k.shared AS contract_shared, k.status AS contract_status, to_char(k.starts_on, 'YYYY-MM-DD') AS contract_starts, to_char(k.ends_on, 'YYYY-MM-DD') AS contract_ends, to_char(k.respond_by, 'YYYY-MM-DD') AS respond_by, to_char(k.signed_on, 'YYYY-MM-DD') AS signed_on, t.ceo_code, t.status AS territory_status`;
const FROM = `FROM provincial.ceo_appointment z JOIN provincial.ceo_application a USING (app_id) JOIN registry.province p ON p.province_code = a.province_code JOIN identity.organization o ON o.org_id = z.agent_org_id LEFT JOIN provincial.contract k ON k.contract_id = z.contract_id LEFT JOIN provincial.territory t ON t.territory_id = z.territory_id`;
const get = async (c, where, v) => (await c.query(`SELECT ${COLS} ${FROM} WHERE ${where} = $1`, [v])).rows[0] || null; const byApp = (c, id) => get(c, 'z.app_id', id);
/** แจ้งบัญชีผู้สมัคร และบัญชี CEO เมื่อเป็นคนละบัญชี */
async function tell(c, a, z, title, body) { await R.tell(c, a, title, body); if (z && !(a.subject_type === 'organization' && a.subject_id === z.agent_org_id)) await WN.add(c, { org: z.agent_org_id }, { kind: 'ceo_application', id: a.app_id }, title, body, '/agent/dashboard.html'); }
const owner = (x) => { if (!x.owner) fail(403, 'duty_required'); };

// ------------------------------------------------------------------ สัญญา
/** บัญชี CEO ที่ใช้ทำสัญญาได้: สมัครด้วยบัญชี CEO = บัญชีนั้นเท่านั้น · สมัครด้วยบัญชีอื่น = ส่วนกลางจับคู่กับบัญชี CEO ที่ยืนยันตัวตนแล้ว */
async function agents(c, a) {
  const q = (w, v) => c.query(`SELECT o.org_id, o.org_name AS name, p.province_name_th AS province, right(o.tax_id, 4) AS tax_tail, o.kyb_status = 'Verified' AND r.status = 'Verified' AS ready FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'ProvincialAgent' LEFT JOIN registry.province p ON p.iso_code = o.region_code WHERE ${w} ORDER BY o.org_name LIMIT 300`, v);
  if (a.subject_type === 'organization') { const own = (await q('o.org_id = $1', [a.subject_id])).rows; if (own.length) return { own: true, list: own }; }
  return { own: false, list: (await q(`o.kyb_status = 'Verified' AND r.status = 'Verified'`, [])).rows };
}
const approved = async (c, id) => (await c.query(`SELECT scope FROM provincial.ceo_app_decision WHERE app_id = $1 AND outcome = 'approved' ORDER BY decided_at DESC LIMIT 1`, [id])).rows[0];
async function issueContract(c, id, x, b) {
  await need(c); const a = await R.hq(c, id, x, b); R.mineOnly(a, x); R.at(a, 'approved'); await K.ready(c); const org = str(b.agent_org_id); const g = await agents(c, a); const pick = g.list.find((o) => o.org_id === org); if (!pick) bad('agent_org_id'); if (!pick.ready) fail(409, 'agent_not_verified');
  const { scope } = await approved(c, id); const k = await K.select(c, { province_code: a.province_code, agent_org_id: org, starts_on: b.starts_on, target_members: b.target_members, target_gmv: b.target_gmv, respond_by: b.respond_by, scope_label: scope.label, ack_exclusive: b.ack_exclusive === true }, x.actor);
  await c.query(`INSERT INTO provincial.ceo_appointment (app_id, agent_org_id, contract_id, scope, created_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (app_id) DO UPDATE SET agent_org_id = EXCLUDED.agent_org_id, contract_id = EXCLUDED.contract_id, scope = EXCLUDED.scope, version = ceo_appointment.version + 1, updated_at = now()`, [id, org, k.contract_id, scope, x.actor]);
  await R.move(c, a, { action: 'contract_issued', to: 'contract_pending', message: `สัญญาเลขที่ ${k.contract_no} ส่งฉบับเซ็นภายใน ${thDay(k.respond_by)}`, actor: x.actor, hq: true }); await tell(c, a, await byApp(c, id), 'สัญญา CEO จังหวัดพร้อมให้อ่านและลงนาม', `${a.ref} เปิดหน้าสัญญาในพอร์ทัล CEO จังหวัด ส่งฉบับเซ็นภายใน ${thDay(k.respond_by)}`);
}
/** สัญญานี้มาจากใบสมัครหรือไม่ (มอบเขตต้องผ่านคำสั่งแต่งตั้ง) */
const linked = async (c, contractId) => (await isReady(c)) && (await c.query('SELECT 1 FROM provincial.ceo_appointment WHERE contract_id = $1', [contractId])).rowCount > 0;
const linkedIds = async (c, ids) => new Set((await isReady(c)) ? (await c.query('SELECT contract_id FROM provincial.ceo_appointment WHERE contract_id = ANY($1::uuid[])', [ids])).rows.map((r) => r.contract_id) : []);
/** เรียกทุกครั้งที่สัญญาเปลี่ยน (provincialContract.say) · สัญญาที่ไม่ได้มาจากใบสมัคร = ไม่ทำอะไร */
async function onContract(c, contractId, kind, actor, note) {
  if (!['submitted', 'returned', 'signed', 'cancelled', 'declined'].includes(kind) || !(await isReady(c))) return; const z = (await c.query('SELECT * FROM provincial.ceo_appointment WHERE contract_id = $1 FOR UPDATE', [contractId])).rows[0]; if (!z || z.territory_id) return;
  const a = await R.find(c, z.app_id, { lock: true }); const hq = !['submitted', 'declined'].includes(kind); const put = (to, message) => R.move(c, a, { action: `contract_${kind}`, to, message, actor, hq });
  if (kind === 'submitted' || kind === 'returned') { await put(undefined, kind === 'returned' ? note : null); if (hq) await tell(c, a, z, 'สัญญา CEO จังหวัดต้องแก้ไข', `${a.ref} ${note || ''}`.trim()); return; }
  if (kind === 'signed') { if (a.status !== 'contract_pending') return; await put('signed', 'ลงนามครบทั้งสองฝ่ายแล้ว รอคำสั่งแต่งตั้ง'); await tell(c, a, z, 'สัญญา CEO จังหวัดลงนามครบแล้ว', `${a.ref} รอคำสั่งแต่งตั้งและวันเริ่มงาน`); return; }
  // ยกเลิก = กลับไปรอออกสัญญาใหม่ · ผู้ได้รับคัดเลือกไม่รับ = ถอนใบสมัคร · คำสั่งที่ออกไว้ใช้ไม่ได้
  await c.query('UPDATE provincial.ceo_appointment SET contract_id = NULL, order_no = NULL, issued_at = NULL, issued_by = NULL, starts_on = NULL, signer_name = NULL, signer_title = NULL, last_error = NULL, tries = 0, version = version + 1, updated_at = now() WHERE appointment_id = $1', [z.appointment_id]);
  if (['contract_pending', 'signed'].includes(a.status)) { await put(kind === 'declined' ? 'withdrawn' : 'approved', kind === 'declined' ? 'ไม่รับสัญญา' : 'ส่วนกลางยกเลิกสัญญาฉบับเดิม'); if (hq) await tell(c, a, z, 'สัญญา CEO จังหวัดถูกยกเลิก', `${a.ref} ส่วนกลางจะแจ้งขั้นต่อไป`); }
}
/** ผู้สมัครถอนใบสมัครระหว่างรอลงนาม: ปิดสัญญาที่ค้าง */
async function dropContract(c, a, actor) {
  if (!(await isReady(c))) return; const z = (await c.query('SELECT contract_id FROM provincial.ceo_appointment WHERE app_id = $1 AND contract_id IS NOT NULL AND territory_id IS NULL', [a.app_id])).rows[0]; if (!z) return;
  if ((await c.query(`UPDATE provincial.contract SET status = 'cancelled', status_note = 'ผู้สมัครถอนใบสมัคร', updated_at = now() WHERE contract_id = $1 AND status IN ('offered', 'submitted')`, [z.contract_id])).rowCount) await K.say(c, z.contract_id, 'cancelled', actor, 'ผู้สมัครถอนใบสมัคร');
}

// ------------------------------------------------------------------ คำสั่งแต่งตั้งและการเปิดสิทธิ์
async function issueOrder(c, id, x, b) {
  await need(c); owner(x); const a = await R.hq(c, id, x, b); R.at(a, 'signed'); const z = await byApp(c, id); if (!z || !z.contract_id || z.contract_status !== 'signed') fail(409, 'contract_not_signed'); if (z.order_no) fail(409, 'order_issued');
  const on = str(b.starts_on); if (!isDate(on) || on < today() || on < z.contract_starts || on > z.contract_ends) bad('starts_on', { min: z.contract_starts > today() ? z.contract_starts : today(), max: z.contract_ends }); const name = str(b.signer_name).replace(/\s+/g, ' '); if (name.length < 2 || name.length > 120) bad('signer_name'); const title = str(b.signer_title).replace(/\s+/g, ' '); if (title.length > 120) bad('signer_title');
  const no = (await c.query(`UPDATE provincial.ceo_appointment SET order_no = 'CEO-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('provincial.ceo_order_seq')::text, 4, '0'), starts_on = $2, signer_name = $3, signer_title = $4, issued_by = $5, issued_at = now(), tries = 0, last_error = NULL, version = version + 1, updated_at = now() WHERE app_id = $1 RETURNING order_no`, [id, on, name, title || null, x.actor])).rows[0].order_no;
  await R.move(c, a, { action: 'order_issued', message: `คำสั่งเลขที่ ${no} มีผลวันที่ ${thDay(on)}`, actor: x.actor, hq: true }); await tell(c, a, z, 'ออกคำสั่งแต่งตั้ง CEO จังหวัดแล้ว', `คำสั่งเลขที่ ${no} มีผลวันที่ ${thDay(on)}`);
}
/** ยกเลิกคำสั่งที่ยังไม่เปิดสิทธิ์ (แก้วันมีผลหรือผู้ลงนาม = ยกเลิกแล้วออกใหม่) */
async function cancelOrder(c, id, x, b) {
  await need(c); owner(x); const a = await R.hq(c, id, x, b); const z = await byApp(c, id); if (!z || !z.order_no || z.territory_id) fail(409, 'status_conflict', { status: a.status }); const why = R.say(b.reason, 'reason', 5, 500);
  await c.query('UPDATE provincial.ceo_appointment SET order_no = NULL, issued_at = NULL, issued_by = NULL, starts_on = NULL, signer_name = NULL, signer_title = NULL, tries = 0, last_error = NULL, version = version + 1, updated_at = now() WHERE app_id = $1', [id]);
  await R.move(c, a, { action: 'order_cancelled', message: `ยกเลิกคำสั่งเลขที่ ${z.order_no}`, internal: why, actor: x.actor, hq: true }); await tell(c, a, z, 'ยกเลิกคำสั่งแต่งตั้งเดิม', `คำสั่งเลขที่ ${z.order_no} ส่วนกลางจะแจ้งคำสั่งใหม่`);
}
/** เปิดสิทธิ์: ตรวจทุกเงื่อนไขซ้ำภายใต้ล็อกจังหวัด · เปิดแล้ว = ไม่ทำซ้ำ */
async function activate(c, id, actor) {
  const pre = await R.find(c, id); await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`ceo-scope:${pre.province_code}`]); const a = await R.find(c, id, { lock: true }); await c.query('SELECT 1 FROM provincial.ceo_appointment WHERE app_id = $1 FOR UPDATE', [id]); const z = await byApp(c, id);
  if (!z || !z.order_no) fail(409, 'order_required'); if (z.territory_id) return false; if (a.hold_reason) fail(409, 'on_hold'); if (a.status !== 'signed' || z.contract_status !== 'signed') fail(409, 'contract_not_signed'); if (z.starts_on > today()) fail(409, 'not_due', { on: z.starts_on });
  if (!(await R.certificate(c, { type: a.subject_type, id: a.subject_id })).certificate) fail(409, 'certificate_required'); const crowded = (await CEO.multi(c, a.province_code)) || (await CEO.live(c, a.province_code)).length > 0; const s = z.scope || {}; if (crowded && !s.label && !z.contract_shared) fail(409, 'scope_missing'); const hit = await R.clash(c, a, s); if (hit) { const { error, ...extra } = hit; fail(409, error, extra); }
  const t = await T().open(c, { province_code: a.province_code, agent_org_id: z.agent_org_id, status: 'active', starts_on: z.starts_on, note: `คำสั่งแต่งตั้ง ${z.order_no}` }, actor, { order: true }); if (t.shared_from && s.label) await CEO.setScope(c, t.territory_id, { markets: s.markets, districts: s.districts, businesses: s.businesses, scope_label: s.label }, actor);
  await c.query(`UPDATE provincial.ceo_appointment SET status = 'active', territory_id = $2, activated_at = now(), last_error = NULL, version = version + 1, updated_at = now() WHERE appointment_id = $1`, [z.appointment_id, t.territory_id]);
  for (const m of [30, 60, 90]) await c.query('INSERT INTO provincial.ceo_plan_review (appointment_id, milestone, due_on) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [z.appointment_id, m, addDays(today(), m - 1)]); // eslint-disable-line no-await-in-loop
  await R.move(c, a, { action: 'activated', to: 'appointed', message: `รหัส ${t.ceo_code} เข้าพอร์ทัล CEO จังหวัดได้แล้ว`, actor, hq: true }); await tell(c, a, z, 'เปิดสิทธิ์ CEO จังหวัดแล้ว', `จังหวัด${z.province} รหัส ${t.ceo_code} เข้าพอร์ทัล CEO จังหวัดได้แล้ว`); return true;
}
const txn = async (c, fn) => { await c.query('BEGIN'); try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } };
/** ลองเปิดสิทธิ์ในธุรกรรมของตนเอง · ไม่สำเร็จ = คงสถานะรอ และบอกส่วนกลางว่าติดอะไร */
async function tryActivate(c, id, actor) {
  try { return { ok: true, opened: await txn(c, () => activate(c, id, actor)) }; } catch (e) {
    const code = (e && e.body && e.body.error) || 'internal_error'; if (code === 'internal_error') console.error('[ceo-appointment] activate failed:', e && e.message); if (['not_due', 'order_required'].includes(code)) return { ok: false, error: code };
    await txn(c, async () => { const was = (await c.query('SELECT last_error FROM provincial.ceo_appointment WHERE app_id = $1 AND territory_id IS NULL FOR UPDATE', [id])).rows[0]; if (!was) return; await c.query('UPDATE provincial.ceo_appointment SET tries = tries + 1, last_error = $2, updated_at = now() WHERE app_id = $1', [id, code]); if (was.last_error !== code) await R.move(c, await R.find(c, id, { lock: true }), { action: 'activate_failed', internal: code, actor, hq: true }); }); return { ok: false, error: code };
  }
}
/** คืนสิทธิ์ได้เมื่อสัญญายังไม่หมดอายุ ใบประกาศและบัญชียังใช้ได้ และไม่ได้พักเรื่อง */
async function recheck(c, territoryId) {
  if (!(await isReady(c))) return; const z = await get(c, 'z.territory_id', territoryId); if (!z) return; const a = await R.find(c, z.app_id); const why = [];
  if (z.contract_status !== 'signed' || z.contract_ends < today()) why.push('contract_ended'); if (!(await R.certificate(c, { type: a.subject_type, id: a.subject_id })).certificate) why.push('certificate_required'); if (!(await T().verified(c, z.agent_org_id))) why.push('agent_not_verified'); if (why.length) fail(409, 'recheck_failed', { why });
}
/** เรียกหลังสถานะเขตเปลี่ยน (ทั้งจากเมนู CEO จังหวัดและหน้านี้) */
async function onStatus(c, territoryId, from, to, note, by) {
  if ((PV.LIVE.includes(from) && PV.LIVE.includes(to)) || !(await isReady(c))) return; const z = await get(c, 'z.territory_id', territoryId); if (!z) return; const a = await R.find(c, z.app_id, { lock: true }); const act = to === 'suspended' ? 'suspended' : to === 'ended' ? 'terminated' : 'resumed';
  await R.move(c, a, { action: act, internal: note, actor: by, hq: true }); await tell(c, a, z, { suspended: 'พักสิทธิ์ CEO จังหวัด', terminated: 'สิทธิ์ CEO จังหวัดสิ้นสุด', resumed: 'คืนสิทธิ์ CEO จังหวัดแล้ว' }[act], `จังหวัด${z.province} รหัส ${z.ceo_code}`);
}
const TO = { suspend: 'suspended', resume: 'active', terminate: 'ended' }; const FROM_OK = { suspend: ['active'], resume: ['suspended'], terminate: ['active', 'suspended'] };
/** พัก คืน ยุติสิทธิ์ · on = วันมีผล ว่างหรือวันนี้ = ทันที */
async function change(c, id, x, b) {
  await need(c); owner(x); const a = await R.hq(c, id, x, b); const z = await byApp(c, id); if (!z || !z.territory_id) fail(409, 'status_conflict', { status: a.status }); const act = str(b.action);
  if (act === 'cancel') { if (!z.next_change) fail(409, 'status_conflict', { status: z.status }); await c.query('UPDATE provincial.ceo_appointment SET next_change = NULL, last_error = NULL, version = version + 1, updated_at = now() WHERE app_id = $1', [id]); await R.move(c, a, { action: 'change_cancelled', actor: x.actor, hq: true }); return; }
  if (!TO[act]) bad('action'); if (!FROM_OK[act].includes(z.status)) fail(409, 'status_conflict', { status: z.status }); const reason = R.say(b.reason, 'reason', 5, 500); const on = str(b.on) || today(); if (!isDate(on) || on < today() || on > addDays(today(), 366)) bad('on');
  if (on > today()) { await c.query('UPDATE provincial.ceo_appointment SET next_change = $2, last_error = NULL, version = version + 1, updated_at = now() WHERE app_id = $1', [id, { act, on, reason, by: x.actor }]); await R.move(c, a, { action: 'change_set', internal: `${act} ${on} ${reason}`, actor: x.actor, hq: true }); return; }
  await c.query('UPDATE provincial.ceo_appointment SET next_change = NULL WHERE app_id = $1', [id]); await T().setStatus(c, z.territory_id, TO[act], reason, x.actor);
}

// ------------------------------------------------------------------ แผน 30/60/90 วัน
const AUTO = ['coops', 'buyers', 'trucks', 'members']; const PRODUCT = ['marketplace', 'market', 'produce', 'group_buy', 'dairy_product', 'mushroom', 'aquaculture'];
/** ผลจริงตั้งแต่เปิดสิทธิ์ถึงสิ้นวันที่กำหนด ในขอบเขตของ CEO รายนี้ · รายการที่ยกเลิกไม่นับ · ต้องเรียกใน session ส่วนกลาง */
async function measure(c, z, until) {
  const src = await TX.source(c, 1); const has = await RG.hasRegionAt(c); const shared = await CEO.multi(c, z.province_code); const args = [src.exclude, z.activated_at, `${until}T23:59:59.999+07:00`, z.iso_code, z.province_code, z.territory_id];
  const mine = (type, id, at, now) => `(CASE WHEN ${type} = 'farmer' THEN ${has ? `provincial.region_at('farmer', ${id}, ${at})` : now} ELSE ${has ? `provincial.region_at('organization', ${id}, ${at})` : now} END) = $4${shared ? ` AND ${CEO.ownedAt(type, id, '$5', at, '$6::uuid')}` : ''}`; const tail = shared ? '' : ' AND $5::text IS NOT NULL AND $6::uuid IS NOT NULL';
  return TX.noJit(c, async () => {
    const rows = (await c.query(`WITH ${src.sql}, side AS (SELECT at, flow, true AS buy, buyer_type AS t, buyer_id AS id FROM txn WHERE buyer_id IS NOT NULL UNION ALL SELECT at, flow, false, seller_type, seller_id FROM txn WHERE seller_id IS NOT NULL),
      win AS (SELECT s.t, s.id, bool_or(s.buy AND s.flow = ANY($7::text[])) AS bought FROM side s LEFT JOIN identity.organization o ON s.t = 'organization' AND o.org_id = s.id LEFT JOIN identity.farmer f ON s.t = 'farmer' AND f.farmer_id = s.id WHERE s.at >= $2 AND s.at <= $3::timestamptz AND s.t IN ('farmer', 'organization') AND o.org_type IS DISTINCT FROM 'ProvincialAgent' AND ${mine('s.t', 's.id', 's.at', 'COALESCE(o.region_code, f.region_code)')}${tail} GROUP BY 1, 2)
      SELECT w.t, w.id::text, w.bought, o.org_type, NOT EXISTS (SELECT 1 FROM side e WHERE e.t = w.t AND e.id = w.id AND e.at < $2) AS fresh FROM win w LEFT JOIN identity.organization o ON w.t = 'organization' AND o.org_id = w.id`, [...args, PRODUCT])).rows;
    const trucks = (await c.query(`SELECT DISTINCT COALESCE(j.carrier_vehicle_id::text, j.vehicle_snapshot ->> 'license_plate') AS id FROM procurement.transport_job j JOIN identity.organization o ON o.org_id = j.carrier_org_id WHERE j.status IN ('delivered', 'completed') AND COALESCE(j.completed_at, j.delivered_at) >= $2 AND COALESCE(j.completed_at, j.delivered_at) <= $3::timestamptz AND o.org_id <> ALL($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM procurement.demo_organization d WHERE d.org_id = o.org_id) AND ${mine("'organization'::text", 'o.org_id', 'COALESCE(j.completed_at, j.delivered_at)', 'o.region_code')}${tail}`, args)).rows.map((r) => r.id).filter(Boolean);
    const ids = (f) => rows.filter(f).map((r) => r.id); return { coops: ids((r) => r.fresh && r.org_type === 'Cooperative'), buyers: ids((r) => r.bought && r.t === 'organization' && r.org_type !== 'Cooperative'), trucks, members: ids((r) => r.fresh) };
  });
}
const plan = async (c, z) => ((await c.query('SELECT data -> \'plan\' AS plan FROM provincial.ceo_app_revision WHERE app_id = $1 ORDER BY revision DESC LIMIT 1', [z.app_id])).rows[0] || { plan: {} }).plan || {};
const table = (items, m, milestone, others = {}) => items.map((i, n) => { const auto = AUTO.includes(i.metric); const v = others[n]; return { metric: i.metric, label: i.label, unit: i.unit, base: i.base || 0, target: i[`d${milestone}`], auto, actual: auto ? m[i.metric].length : v === undefined || v === null || str(v) === '' ? null : Number(v) }; });
const reviews = async (c, z) => (await c.query(`SELECT review_id, milestone, to_char(due_on, 'YYYY-MM-DD') AS due_on, status, actuals, result, note, next_step, reviewed_by, reviewed_at, approved_by, approved_at FROM provincial.ceo_plan_review WHERE appointment_id = $1 ORDER BY milestone`, [z.appointment_id])).rows.map((r) => ({ ...r, result_th: RESULT_TH[r.result] || null }));
/** ช่วงที่กำลังทำอยู่ + ผลจริงถึงตอนนี้ · full = ข้อมูลส่วนกลาง */
async function progress(c, z, full) {
  const list = await reviews(c, z); const cur = list.find((r) => ['open', 'proposed'].includes(r.status)) || list.find((r) => r.status === 'waiting') || null; const p = await plan(c, z); let now = null; const day = Math.floor((Date.parse(today()) - Date.parse(new Date(new Date(z.activated_at).getTime() + 7 * 3600e3).toISOString().slice(0, 10))) / 864e5) + 1;
  if (cur && z.status !== 'ended') { const m = await measure(c, z, cur.due_on < today() ? cur.due_on : today()); const old = cur.actuals || []; now = { milestone: cur.milestone, due_on: cur.due_on, rows: table(p.items || [], m, cur.milestone, Object.fromEntries(old.map((o, n) => [n, o.actual]))) }; }
  return { day, now, reviews: full ? list : list.map(({ note, reviewed_by: r1, approved_by: r2, actuals, ...r }) => ({ ...r, ...(r.status === 'done' ? { actuals } : { status: r.status === 'proposed' ? 'open' : r.status, result: null, result_th: null, next_step: null, reviewed_at: null }) })) }; // eslint-disable-line no-unused-vars
}
/** บันทึกผลทบทวน · เจ้าของระบบบันทึก = ยืนยัน · เจ้าหน้าที่บันทึก = เสนอ รอเจ้าของระบบ */
async function review(c, id, x, b) {
  await need(c); const a = await R.hq(c, id, x, b); R.mineOnly(a, x); const z = await byApp(c, id); if (!z || !z.territory_id) fail(409, 'status_conflict', { status: a.status }); const m = Number(b.milestone); const r = (await c.query(`SELECT *, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM provincial.ceo_plan_review WHERE appointment_id = $1 AND milestone = $2 FOR UPDATE`, [z.appointment_id, Number.isInteger(m) ? m : 0])).rows[0]; if (!r) bad('milestone');
  if (r.status === 'done') fail(409, 'review_done'); if (r.status === 'waiting') fail(409, 'review_not_due', { due_on: r.due_on }); if (r.status === 'skipped') fail(409, 'status_conflict', { status: r.status }); if (!RESULT_TH[b.result]) bad('result'); const next = R.say(b.next_step, 'next_step', 5, 1000); const note = R.say(b.note, 'note', 0, 2000);
  const p = await plan(c, z); const got = await measure(c, z, r.due_on); const rows = table(p.items || [], got, m, b.others || {}); rows.forEach((i, n) => { if (!i.auto && (i.actual === null || !Number.isFinite(i.actual) || i.actual < 0 || i.actual > 1e9)) bad(`others.${n}`); }); const ev = Object.fromEntries((p.items || []).filter((i) => AUTO.includes(i.metric)).map((i) => [i.metric, got[i.metric].slice(0, 2000)]));
  await c.query(`UPDATE provincial.ceo_plan_review SET status = $2, actuals = $3, evidence = $4, result = $5, note = $6, next_step = $7, reviewed_by = COALESCE(CASE WHEN $8 THEN reviewed_by END, $9), reviewed_at = COALESCE(CASE WHEN $8 THEN reviewed_at END, now()), approved_by = CASE WHEN $8 THEN $9 END, approved_at = CASE WHEN $8 THEN now() END WHERE review_id = $1`, [r.review_id, x.owner ? 'done' : 'proposed', JSON.stringify(rows), JSON.stringify(ev), b.result, note, next, Boolean(x.owner), x.name]);
  await R.move(c, a, x.owner ? { action: 'review_done', message: `วันที่ ${m}: ${RESULT_TH[b.result]}`, internal: note, actor: x.actor, hq: true } : { action: 'review_proposed', internal: `วันที่ ${m}: ${RESULT_TH[b.result]}`, actor: x.actor, hq: true }); if (x.owner) await tell(c, a, z, `ผลทบทวนแผนวันที่ ${m}`, next);
}

// ------------------------------------------------------------------ ส่วนที่หน้าจอใช้
const pub = (z) => ({ status: z.status, status_th: STATUS_TH[z.status], agent_name: z.agent_name, contract_no: z.contract_no, contract_status: z.contract_status, contract_starts: z.contract_starts, contract_ends: z.contract_ends, respond_by: z.respond_by, order_no: z.order_no, starts_on: z.starts_on, issued_at: z.issued_at, activated_at: z.activated_at, ceo_code: z.ceo_code, scope: z.scope });
async function forApplicant(c, a) { if (!(await isReady(c))) return null; const z = await byApp(c, a.app_id); return z ? { ...pub(z), same_account: a.subject_type === 'organization' && a.subject_id === z.agent_org_id } : null; }
async function forHq(c, a) {
  if (!(await isReady(c))) return { appointment_ready: false }; const z = await byApp(c, a.app_id); const out = { appointment_ready: true, appointment: z ? { ...pub(z), contract_id: z.contract_id, signer_name: z.signer_name, signer_title: z.signer_title, tries: z.tries, last_error: z.last_error, next_change: z.next_change, issued_by: z.issued_by } : null };
  if (a.status === 'approved') { out.agents = await agents(c, a); out.contract_ready = await K.isReady(c) && Boolean((await K.form(c)).live); } if (a.status === 'signed') out.signer = ((await c.query(`SELECT vals ->> 'company_signer' AS s FROM provincial.contract_form WHERE status = 'ready'`)).rows[0] || { s: '' }).s || ''; if (z && z.territory_id) out.reviews = await reviews(c, z); return out;
}
/** งานที่ส่วนกลางต้องทำต่อหลังอนุมัติ */
async function todo(c) {
  if (!(await isReady(c))) return null; const base = `SELECT a.app_id AS id, a.applicant_name, p.province_name_th AS province`;
  return { reviews: (await c.query(`${base}, r.milestone, r.status, to_char(r.due_on, 'YYYY-MM-DD') AS due_on FROM provincial.ceo_plan_review r JOIN provincial.ceo_appointment z USING (appointment_id) JOIN provincial.ceo_application a USING (app_id) JOIN registry.province p USING (province_code) WHERE r.status IN ('open', 'proposed') AND z.status <> 'ended' ORDER BY r.due_on LIMIT 100`)).rows,
    stuck: (await c.query(`${base}, z.last_error FROM provincial.ceo_appointment z JOIN provincial.ceo_application a USING (app_id) JOIN registry.province p USING (province_code) WHERE z.last_error IS NOT NULL AND z.status <> 'ended' ORDER BY z.updated_at LIMIT 100`)).rows };
}
/** แผนของบัญชีนี้ (ทั้งบัญชีผู้สมัครและบัญชี CEO) · ไม่มีเอกสารหรือข้อมูลส่วนตัวของใบสมัคร */
async function plans(c, me) {
  if (!(await isReady(c))) return { plans: [] }; const rows = (await c.query(`SELECT ${COLS} ${FROM} WHERE z.activated_at IS NOT NULL AND ((a.subject_type = $1 AND a.subject_id = $2) OR ($1 = 'organization' AND z.agent_org_id = $2)) ORDER BY z.activated_at DESC LIMIT 10`, [me.type, me.id])).rows; const out = [];
  for (const z of rows) { const { contract_status: s, respond_by: r, ...p } = pub(z); out.push({ id: z.app_id, province: z.province, ...p, ...(await progress(c, z, false)) }); } return { plans: out }; // eslint-disable-line no-await-in-loop, no-unused-vars
}
async function orderPdf(c, id, me = null) { await need(c); const a = await R.find(c, id, { me }); const z = await byApp(c, a.app_id); if (!z || !z.order_no) fail(404, 'order_not_found'); return { type: 'application/pdf', buf: await require('./ceoOrderPdf')(z, thDay) }; } // eslint-disable-line global-require

/** งานตามเวลา: เปิดสิทธิ์ที่ถึงวันมีผล · พักหรือยุติที่ตั้งวันไว้ · เปิดงานทบทวนเมื่อครบช่วง · รันซ้ำไม่เกิดงานซ้อน */
async function tick(c) {
  if (!(await isReady(c))) return; const actor = 'system:ceo-appointment';
  for (const r of (await c.query(`SELECT app_id FROM provincial.ceo_appointment WHERE status = 'pending' AND order_no IS NOT NULL AND starts_on <= $1::date AND (tries = 0 OR updated_at < now() - interval '30 minutes') ORDER BY starts_on LIMIT 50`, [today()])).rows) await tryActivate(c, r.app_id, actor); // eslint-disable-line no-await-in-loop
  for (const r of (await c.query(`SELECT app_id, territory_id, next_change AS n FROM provincial.ceo_appointment WHERE next_change IS NOT NULL AND next_change ->> 'on' <= $1 AND status IN ('active', 'suspended') LIMIT 50`, [today()])).rows) { // eslint-disable-line no-await-in-loop
    // eslint-disable-next-line no-await-in-loop
    try { await txn(c, async () => { await c.query('UPDATE provincial.ceo_appointment SET next_change = NULL, last_error = NULL WHERE app_id = $1', [r.app_id]); await T().setStatus(c, r.territory_id, TO[r.n.act], r.n.reason, r.n.by); }); } catch (e) { if (!e.body) throw e; await c.query('UPDATE provincial.ceo_appointment SET next_change = NULL, last_error = $2, version = version + 1, updated_at = now() WHERE app_id = $1', [r.app_id, `change:${e.body.error}`]); }
  }
  await txn(c, async () => {
    const due = (await c.query(`UPDATE provincial.ceo_plan_review r SET status = 'open' FROM provincial.ceo_appointment z WHERE z.appointment_id = r.appointment_id AND z.status IN ('active', 'suspended') AND r.status = 'waiting' AND r.due_on < $1::date RETURNING z.app_id, r.milestone`, [today()])).rows;
    for (const r of due) { const a = await R.find(c, r.app_id, { lock: true }); await R.move(c, a, { action: 'review_open', message: `ครบวันที่ ${r.milestone} ส่วนกลางจะทบทวนผลตามแผน`, actor, hq: true }); await tell(c, a, await byApp(c, r.app_id), `ครบวันที่ ${r.milestone} ของแผน`, 'ส่วนกลางจะทบทวนผลและแจ้งขั้นต่อไป'); } // eslint-disable-line no-await-in-loop
  });
}
function start() { const { withSessionContext } = require('../db/pool'); require('./jobs').schedule('ceo-appointment', 600e3, () => withSessionContext('platform', null, tick), { firstDelayMs: 120e3 }); } // eslint-disable-line global-require

module.exports = { isReady, need, owner, agents, issueContract, linked, linkedIds, onContract, dropContract, issueOrder, cancelOrder, activate, tryActivate, recheck, onStatus, change, measure, progress, review, byApp, forApplicant, forHq, todo, plans, orderPdf, tick, start, STATUS_TH, RESULT_TH };
