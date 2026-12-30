/**
 * สัญญาแต่งตั้งตัวแทนจังหวัด (db/grant_provincial_contract_ct1.sql)
 *   ผู้สมัครเห็นหน้าสัญญาเมื่อส่วนกลางบันทึกผลคัดเลือกแล้วเท่านั้น (มีแถวใน provincial.contract ของตน)
 *   ข้อความสัญญาเป็นรุ่น ส่วนกลางแก้ได้เอง และออกให้ผู้สมัครได้เมื่อบันทึกว่าทนายตรวจแล้ว
 *   ลงนามบนกระดาษ: อ่านและกรอก → พิมพ์ → เซ็น → อัปโหลด → ส่วนกลางยืนยัน → มอบเขต (routes/adminProvincial.js)
 */
const crypto = require('crypto');
const PV = require('./provincial');
const CEO = require('./provincialCeo');
const DEFAULT_BODY = require('./provincialContractText');

const { str } = PV;
const fail = (status, error, extra) => { throw PV.httpErr(status, error, extra); };
const STATUS_TH = { offered: 'รออ่านและลงนาม', submitted: 'ส่งฉบับเซ็นแล้ว รอส่วนกลางตรวจ', signed: 'ลงนามครบแล้ว', declined: 'ผู้ได้รับคัดเลือกไม่รับ', cancelled: 'ส่วนกลางยกเลิก' };
const RESPOND_DAYS = 15; const MAX_FILES = 20; const MAX_FILE = 3.5 * 1024 * 1024;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/; const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/; const PHONE_RE = /^\+?[0-9\s-]{9,20}$/;

/** ช่องที่ส่วนกลางกรอกในแบบสัญญา: ข้อมูลบริษัท · ตัวเลขในข้อสัญญา · อัตราในเอกสารแนบ 2 */
const COMPANY = { made_at: ['ทำสัญญาที่', 120], company_reg_no: ['ทะเบียนนิติบุคคลเลขที่', 30], company_address: ['ที่ตั้งสำนักงานบริษัท', 300], company_signer: ['ผู้มีอำนาจลงนามของบริษัท', 120], company_email: ['อีเมลบริษัทสำหรับหนังสือแจ้ง', 120] };
const NUMS = {
  term_years: ['อายุสัญญา (ปี) ข้อ 3.2', 1, 5, 1], reply_days: ['ตอบคำขอของตัวแทน (วัน) ข้อ 5', 1, 90, 15], dispute_days: ['โต้แย้งใบแจ้งยอด (วัน) ข้อ 6.3', 1, 90, 15], pay_days: ['โอนส่วนแบ่ง (วัน) ข้อ 6.4', 1, 90, 15],
  breach_hours: ['แจ้งข้อมูลรั่วไหล (ชั่วโมง) ข้อ 11.2', 1, 72, 24], secret_years: ['รักษาความลับหลังสิ้นสุด (ปี) ข้อ 11.3', 1, 10, 2], explain_days: ['เวลาชี้แจงเมื่อถูกระงับ (วัน) ข้อ 14.2', 1, 60, 7],
  decide_days: ['แจ้งผลหลังชี้แจง (วัน) ข้อ 14.2', 1, 60, 15], notice_days: ['แจ้งเลิกสัญญาล่วงหน้า (วัน) ข้อ 15.1', 1, 365, 60], cure_days: ['เวลาแก้ไขเมื่อผิดสัญญา (วัน) ข้อ 15.2', 1, 180, 30],
  return_days: ['คืนหรือลบข้อมูลสมาชิก (วัน) ข้อ 16', 1, 90, 15], talk_days: ['เจรจาก่อนฟ้อง (วัน) ข้อ 18.5', 1, 180, 30],
};
const PCTS = { pct_buyer: ['ฝั่งผู้ซื้อ %', 35], pct_seller: ['ฝั่งผู้ขาย %', 20], pct_both: ['ทั้งสองฝั่งในจังหวัดเดียวกัน %', 55], pct_reward: ['Reward Pool %', 5], pct_marketing: ['Marketing Pool %', 5], pct_company: ['บริษัท %', 35] };
/** ช่องที่ผู้ได้รับคัดเลือกกรอก [ชื่อช่อง, ยาวสุด, บังคับ] */
const PARTY = {
  agent_address: ['ที่อยู่ตามทะเบียน', 300, true], agent_signer: ['ชื่อผู้ลงนาม', 120, true], agent_signer_position: ['ตำแหน่งผู้ลงนาม', 80, false],
  contact_name: ['ผู้รับผิดชอบหลัก', 120, true], contact_position: ['ตำแหน่งผู้รับผิดชอบหลัก', 80, false], contact_phone: ['โทรศัพท์', 20, true], office_address: ['ที่ตั้งสำนักงานในจังหวัด', 300, true], agent_email: ['อีเมลสำหรับหนังสือแจ้ง', 120, true],
};
const ISSUED = ['contract_no', 'province', 'scope', 'agent_name', 'agent_reg_no', 'starts_on', 'ends_on', 'target_members', 'target_gmv'];
const FIELDS = new Set([...Object.keys(COMPANY), ...Object.keys(NUMS), ...Object.keys(PCTS), ...Object.keys(PARTY), ...ISSUED, 'pct_fund']); // pct_fund = ชื่อเดิมก่อนแยก Reward/Marketing (ยังใช้ในข้อความที่บันทึกไว้ก่อน)
const MUST = ['contract_no', 'province', 'agent_name', 'agent_signer', 'starts_on', 'ends_on', 'pct_buyer', 'pct_seller', 'pct_both']; // ช่องที่ห้ามหายจากข้อความ

const isReady = async (c) => (await c.query(`SELECT to_regclass('provincial.contract') IS NOT NULL AS ok`)).rows[0].ok;
const ready = async (c) => { if (!(await isReady(c))) fail(503, 'contract_not_ready'); };
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const isDate = (d) => DATE_RE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
/** วันสุดท้ายของสัญญา n ปีนับจากวันเริ่ม */
const endOf = (start, years) => { const d = new Date(`${start}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() + years); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
const thDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('th-TH', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

/* ---------------- ข้อความสัญญา → บล็อกที่หน้าเว็บวาดได้ (แยกโครงสร้างก่อนเติมค่า ค่าที่กรอกจึงเปลี่ยนรูปแบบสัญญาไม่ได้) ---------------- */
function runs(s, vals) {
  const out = [];
  s.split('**').forEach((part, i) => part.split(/(\{\{\w+\}\})/).forEach((x) => {
    if (!x) return; const b = i % 2 === 1; const m = /^\{\{(\w+)\}\}$/.exec(x); if (!m) { out.push({ text: x, ...(b ? { b } : {}) }); return; }
    const v = vals[m[1]]; const empty = v === undefined || v === null || v === '';
    if (empty && PARTY[m[1]] && !PARTY[m[1]][2]) return; // ช่องไม่บังคับ ไม่กรอก = เว้นไป
    out.push(empty ? { text: '________________', miss: m[1], ...(b ? { b } : {}) } : { text: String(v), f: m[1], ...(b ? { b } : {}) });
  }));
  return out;
}
function render(body, vals = {}) {
  const out = []; let list = null; let table = null;
  for (const line of String(body).replace(/\r/g, '').split('\n')) {
    const l = line.trim(); let m;
    if (/^\|.*\|$/.test(l)) { list = null; if (!table) { table = { t: 'table', rows: [] }; out.push(table); } table.rows.push(l.slice(1, -1).split('|').map((x) => runs(x.trim(), vals))); continue; }
    table = null;
    if ((m = /^(-|\d+\.)\s+(.*)$/.exec(l))) { const t = m[1] === '-' ? 'ul' : 'ol'; if (!list || list.t !== t) { list = { t, items: [] }; out.push(list); } list.items.push(runs(m[2], vals)); continue; }
    list = null; if (!l) continue;
    if ((m = /^(#{1,2})\s+(.*)$/.exec(l))) out.push({ t: m[1].length === 1 ? 'h1' : 'h2', runs: runs(m[2], vals) }); else out.push({ t: 'p', runs: runs(l, vals) });
  }
  return out;
}
const join = (r) => r.map((x) => x.text).join('');
/** แบบที่บันทึกก่อนแยกกองทุน: ครึ่งหนึ่งเป็น Reward อีกครึ่งเป็น Marketing */
const norm = (v) => { const old = v.pct_reward === undefined ? Number(v.pct_fund ?? 10) : null; const o = old === null ? v : { ...v, pct_reward: Math.round(old * 50) / 100, pct_marketing: Math.round(old * 50) / 100 }; return { ...o, pct_fund: Math.round((o.pct_reward + o.pct_marketing) * 100) / 100 }; };
const plain = (blocks) => blocks.map((b) => (b.items ? b.items.map((x, i) => `${b.t === 'ul' ? '-' : `${i + 1}.`} ${join(x)}`).join('\n') : b.rows ? b.rows.map((r) => r.map(join).join(' | ')).join('\n') : join(b.runs))).join('\n');
const docCode = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 8).toUpperCase();

/* ---------------- แบบสัญญา (ส่วนกลาง) ---------------- */
const defaults = () => ({ ...Object.fromEntries(Object.keys(COMPANY).map((k) => [k, ''])), ...Object.fromEntries(Object.entries(NUMS).map(([k, v]) => [k, v[3]])), ...Object.fromEntries(Object.entries(PCTS).map(([k, v]) => [k, v[1]])) });
function checkBody(body) {
  const names = [...body.matchAll(/\{\{([^}]*)\}\}/g)].map((m) => m[1]); const out = [];
  const bad = [...new Set(names.filter((n) => !FIELDS.has(n)))]; const gone = MUST.filter((n) => !names.includes(n));
  if (bad.length) out.push({ code: 'unknown_field', names: bad }); if (gone.length) out.push({ code: 'field_removed', names: gone });
  if (/\[[^\]\n]*\]/.test(body)) out.push({ code: 'bracket_left' });
  return out;
}
/** สิ่งที่ยังขาดก่อนยืนยันใช้ */
function problems(f) {
  const out = checkBody(f.body); const v = f.vals; const empty = Object.keys(COMPANY).filter((k) => !str(v[k]));
  if (empty.length) out.push({ code: 'company_missing', names: empty });
  if (v.pct_buyer + v.pct_seller !== v.pct_both) out.push({ code: 'pct_both' }); if (Math.round((v.pct_both + v.pct_reward + v.pct_marketing + v.pct_company) * 100) !== 10000) out.push({ code: 'pct_total' });
  return out;
}
function cleanVals(b, prev) {
  const out = { ...prev }; const src = b || {};
  for (const [k, [, max]] of Object.entries(COMPANY)) if (src[k] !== undefined) { const v = str(src[k]).replace(/\s+/g, ' '); if (v.length > max || (k === 'company_email' && v && !EMAIL_RE.test(v))) fail(400, 'invalid_input', { field: k }); out[k] = v; }
  for (const [k, [, min, max]] of Object.entries(NUMS)) if (src[k] !== undefined) { const n = Number(src[k]); if (src[k] === '' || !Number.isInteger(n) || n < min || n > max) fail(400, 'invalid_input', { field: k, min, max }); out[k] = n; }
  for (const k of Object.keys(PCTS)) if (src[k] !== undefined) { const n = Number(src[k]); if (src[k] === '' || !Number.isFinite(n) || n < 0 || n > 100 || Math.round(n * 100) !== +(n * 100).toFixed(6)) fail(400, 'invalid_input', { field: k }); out[k] = n; }
  return out;
}
const FORM = `form_id, version_no, status, body, vals, lawyer_name, to_char(lawyer_checked_on, 'YYYY-MM-DD') AS lawyer_checked_on, updated_at, approved_at`;
const readyForm = async (c) => (await c.query(`SELECT ${FORM} FROM provincial.contract_form WHERE status = 'ready'`)).rows[0] || null;
/** ขอบเขตของ CEO รายแรก: ดูแลทั้งจังหวัดระหว่างที่ยังไม่มีรายอื่น */
const WHOLE = 'ทั้งจังหวัด จนกว่าบริษัทแต่งตั้งรายอื่นเพิ่ม';
const SAMPLE = { contract_no: 'MSK-CONTRACT-001', province: 'ตัวอย่าง', scope: `${WHOLE} (จังหวัดนี้มีตัวแทนจังหวัดได้หลายราย)` };
const scopeText = (k) => (k.shared ? `${k.scope_label || 'เฉพาะสมาชิกที่บริษัทยืนยันให้'} (จังหวัดนี้มีตัวแทนจังหวัดได้หลายราย)` : 'ทั้งจังหวัด มีตัวแทนจังหวัดรายเดียว');
async function form(c) {
  const live = await readyForm(c); const draft = (await c.query(`SELECT ${FORM} FROM provincial.contract_form WHERE status = 'draft'`)).rows[0] || null;
  const f = { ...(draft || live || { form_id: null, version_no: 0, status: 'default', body: DEFAULT_BODY, vals: defaults() }) }; f.vals = norm(f.vals);
  return { edit: { ...f, problems: problems(f), blocks: render(f.body, { ...f.vals, ...SAMPLE }) }, live: live ? { version_no: live.version_no, lawyer_name: live.lawyer_name, lawyer_checked_on: live.lawyer_checked_on, approved_at: live.approved_at } : null,
    fields: { company: COMPANY, nums: NUMS, pcts: PCTS, party: PARTY, issued: ISSUED } };
}
async function saveForm(c, b, actor) {
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('provincial.contract_form', 0))`); const cur = (await form(c)).edit;
  const body = b.body === undefined ? cur.body : String(b.body).replace(/\r/g, '').trim(); if (body.length < 200 || body.length > 80000) fail(400, 'invalid_input', { field: 'body' });
  const vals = cleanVals(b.vals, cur.vals);
  if (cur.status === 'draft') await c.query(`UPDATE provincial.contract_form SET body = $2, vals = $3, updated_at = now() WHERE form_id = $1`, [cur.form_id, body, vals]);
  else await c.query(`INSERT INTO provincial.contract_form (version_no, body, vals, created_by) SELECT COALESCE(max(version_no), 0) + 1, $1, $2, $3 FROM provincial.contract_form`, [body, vals, actor]);
  return form(c);
}
async function approveForm(c, b, actor) {
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('provincial.contract_form', 0))`); const f = (await form(c)).edit; if (f.status !== 'draft') fail(409, 'nothing_to_approve');
  if (f.problems.length) fail(409, 'form_incomplete', { problems: f.problems });
  const who = str(b.lawyer_name).slice(0, 120); if (who.length < 2) fail(400, 'invalid_input', { field: 'lawyer_name' });
  const on = str(b.lawyer_checked_on); if (!isDate(on) || on > today()) fail(400, 'invalid_input', { field: 'lawyer_checked_on' }); if (b.ack !== true) fail(400, 'ack_required');
  await c.query(`UPDATE provincial.contract_form SET status = 'retired', updated_at = now() WHERE status = 'ready'`);
  await c.query(`UPDATE provincial.contract_form SET status = 'ready', lawyer_name = $2, lawyer_checked_on = $3, approved_by = $4, approved_at = now(), updated_at = now() WHERE form_id = $1`, [f.form_id, who, on, actor]);
  return form(c);
}

/* ---------------- สัญญารายราย ---------------- */
const COLS = `k.contract_id, k.contract_no, k.province_code, p.province_name_th, p.iso_code, k.agent_org_id, o.org_name AS agent_name, o.tax_id AS agent_reg_no, k.form_id, k.status, to_char(k.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(k.ends_on, 'YYYY-MM-DD') AS ends_on,
  k.target_members, to_jsonb(k) ->> 'scope_label' AS scope_label, COALESCE((to_jsonb(k) ->> 'shared')::boolean, false) AS shared, k.target_gmv::float AS target_gmv, to_char(k.respond_by, 'YYYY-MM-DD') AS respond_by, k.party, k.doc_code, to_char(k.signed_on, 'YYYY-MM-DD') AS signed_on, k.status_note, k.territory_id, k.created_at, k.submitted_at, k.confirmed_at,
  (SELECT count(*)::int FROM provincial.contract_file x WHERE x.contract_id = k.contract_id AND x.removed_at IS NULL) AS files`;
const FROM = 'FROM provincial.contract k JOIN registry.province p ON p.province_code = k.province_code JOIN identity.organization o ON o.org_id = k.agent_org_id';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** บันทึกประวัติ และแจ้งใบสมัคร CEO ที่เป็นต้นทางของสัญญานี้ (lib/ceoAppointment.js) */
const say = async (c, id, kind, actor, note = null) => { await c.query('INSERT INTO provincial.contract_event (contract_id, kind, note, actor) VALUES ($1, $2, $3, $4)', [id, kind, note, actor]); await require('./ceoAppointment').onContract(c, id, kind, actor, note); }; // eslint-disable-line global-require
const brief = ({ form_id, party, agent_reg_no, iso_code, ...k }) => ({ ...k, status_th: STATUS_TH[k.status], overdue: k.status === 'offered' && k.respond_by < today() }); // eslint-disable-line no-unused-vars
async function list(c, { agentOrgId = null } = {}) {
  return (await c.query(`SELECT ${COLS} ${FROM} WHERE ($1::uuid IS NULL OR k.agent_org_id = $1) ORDER BY k.status IN ('declined', 'cancelled'), k.created_at DESC LIMIT 500`, [agentOrgId])).rows.map(brief);
}
/** lock = ล็อกแถวเพื่อแก้ · agentOrgId = ต้องเป็นของผู้นี้ (ของคนอื่น = ไม่พบ) */
async function find(c, id, { agentOrgId = null, lock = false } = {}) {
  if (!UUID_RE.test(str(id))) fail(404, 'contract_not_found'); if (lock) await c.query('SELECT 1 FROM provincial.contract WHERE contract_id = $1 FOR UPDATE', [id]);
  const k = (await c.query(`SELECT ${COLS} ${FROM} WHERE k.contract_id = $1 AND ($2::uuid IS NULL OR k.agent_org_id = $2)`, [id, agentOrgId])).rows[0]; if (!k) fail(404, 'contract_not_found'); return k;
}
async function text(c, k) {
  const f = (await c.query(`SELECT ${FORM} FROM provincial.contract_form WHERE form_id = $1`, [k.form_id])).rows[0];
  const blocks = render(f.body, { ...norm(f.vals), ...k.party, contract_no: k.contract_no, province: k.province_name_th, scope: scopeText(k), agent_name: k.agent_name, agent_reg_no: k.agent_reg_no, starts_on: thDate(k.starts_on), ends_on: thDate(k.ends_on),
    target_members: Number(k.target_members).toLocaleString('th-TH'), target_gmv: Number(k.target_gmv).toLocaleString('th-TH') });
  const t = plain(blocks); return { blocks, plain: t, code: docCode(t), missing: Object.entries(PARTY).filter(([p, d]) => d[2] && !str(k.party[p])).map(([p]) => p) };
}
const files = async (c, id) => (await c.query(`SELECT f.file_id, o.original_filename AS name, o.content_type, o.byte_size::int AS bytes, f.created_at FROM provincial.contract_file f JOIN storage.file_object o ON o.file_id = f.file_id WHERE f.contract_id = $1 AND f.removed_at IS NULL ORDER BY f.position`, [id])).rows;
const PARTY_FORM = Object.entries(PARTY).map(([key, [label, max, required]]) => ({ key, label, max, required }));
async function view(c, k, { events = false } = {}) {
  const open = !['declined', 'cancelled'].includes(k.status); const out = brief(k); if (!open && !events) return out; // ปิดแล้ว = ผู้สมัครไม่เห็นข้อความสัญญา
  const t = await text(c, k); Object.assign(out, { blocks: t.blocks, code: k.doc_code || t.code, missing: t.missing, party: k.party, party_form: PARTY_FORM, file_list: await files(c, k.contract_id), max_files: MAX_FILES });
  if (events) out.events = (await c.query('SELECT kind, note, actor, created_at FROM provincial.contract_event WHERE contract_id = $1 ORDER BY event_id', [k.contract_id])).rows;
  return out;
}

/** ส่วนกลาง: บันทึกผู้ผ่านการคัดเลือก = เปิดหน้าสัญญาให้ผู้นั้น */
async function select(c, b, actor) {
  const f = await readyForm(c); if (!f) fail(409, 'form_not_ready');
  const p = await PV.province(c, str(b.province_code)); if (!p) fail(400, 'invalid_input', { field: 'province_code' });
  const agent = str(b.agent_org_id); if (!UUID_RE.test(agent)) fail(400, 'invalid_input', { field: 'agent_org_id' });
  const ok = (await c.query(`SELECT 1 FROM identity.organization o JOIN identity.organization_role r ON r.org_id = o.org_id AND r.role_type = 'ProvincialAgent' AND r.status = 'Verified' WHERE o.org_id = $1 AND o.kyb_status = 'Verified'`, [agent])).rows[0]; if (!ok) fail(409, 'agent_not_verified');
  const starts = str(b.starts_on); if (!isDate(starts) || starts < addDays(today(), -31)) fail(400, 'invalid_input', { field: 'starts_on' });
  const members = Number(b.target_members); if (str(b.target_members) === '' || !Number.isInteger(members) || members < 0 || members > 1e6) fail(400, 'invalid_input', { field: 'target_members' });
  const gmv = Number(b.target_gmv); if (str(b.target_gmv) === '' || !Number.isFinite(gmv) || gmv < 0 || gmv >= 1e12) fail(400, 'invalid_input', { field: 'target_gmv' });
  const by = str(b.respond_by) || addDays(today(), RESPOND_DAYS); if (!isDate(by) || by < today()) fail(400, 'invalid_input', { field: 'respond_by' });
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`contract:${p.province_code}`]);
  // ทุกจังหวัดมี CEO ได้หลายราย: มีรายอื่นอยู่แล้วต้องระบุขอบเขต · รายแรกดูแลทั้งจังหวัดจนกว่าจะมีรายอื่น
  const can = await CEO.ready(c); const live = await CEO.live(c, p.province_code); if (live.some((x) => x.agent_org_id === agent)) fail(409, 'agent_has_province'); if (live.length && !can) fail(409, 'province_taken');
  const crowd = can && (live.length > 0 || await CEO.multi(c, p.province_code) || (await c.query(`SELECT 1 FROM provincial.contract WHERE province_code = $1 AND agent_org_id <> $2 AND (status IN ('offered', 'submitted') OR (status = 'signed' AND territory_id IS NULL)) LIMIT 1`, [p.province_code, agent])).rowCount > 0);
  const slot = f.body.includes('{{scope}}'); const shared = can && slot; let scope = can ? CEO.label(b.scope_label) : null; if (crowd && !scope) fail(400, 'invalid_input', { field: 'scope_label' }); if (crowd && !slot) fail(409, 'form_needs_scope'); if (!shared) scope = null; else if (!scope) scope = WHOLE;
  const said = crowd ? await CEO.askExclusive(c, p.province_code, agent, b) : null;
  const abbr = (await c.query('SELECT COALESCE(abbr, iso_code, province_code) AS a FROM registry.province WHERE province_code = $1', [p.province_code])).rows[0].a;
  const n = (await c.query('SELECT count(*)::int AS n FROM provincial.contract WHERE province_code = $1', [p.province_code])).rows[0].n + 1;
  let id;
  try {
    id = (await c.query(`INSERT INTO provincial.contract (contract_no, province_code, agent_org_id, form_id, starts_on, ends_on, target_members, target_gmv, respond_by, created_by${shared ? ', shared, scope_label' : ''}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10${shared ? ', true, $11' : ''}) RETURNING contract_id`,
      [`${abbr}-CONTRACT-${String(n).padStart(3, '0')}`, p.province_code, agent, f.form_id, starts, endOf(starts, f.vals.term_years), members, gmv, by, actor, ...(shared ? [scope] : [])])).rows[0].contract_id;
  } catch (e) { if (e.code === '23505') fail(409, 'contract_open'); throw e; }
  await say(c, id, 'selected', actor, said); return view(c, await find(c, id), { events: true });
}
async function admin(c, id, act, b, actor) {
  const k = await find(c, id, { lock: true }); const note = str(b.reason).slice(0, 500); const need = () => { if (note.length < 2) fail(400, 'invalid_input', { field: 'reason' }); };
  const from = (...s) => { if (!s.includes(k.status) || k.territory_id) fail(409, 'contract_status_conflict', { status: k.status }); };
  if (act === 'confirm') {
    from('submitted'); const on = str(b.signed_on); if (!isDate(on) || on > today() || on < addDays(k.starts_on, -365)) fail(400, 'invalid_input', { field: 'signed_on' }); if (b.ack !== true) fail(400, 'ack_required');
    await c.query(`UPDATE provincial.contract SET status = 'signed', signed_on = $2, confirmed_by = $3, confirmed_at = now(), status_note = NULL, updated_at = now() WHERE contract_id = $1`, [id, on, actor]); await say(c, id, 'signed', actor);
  } else if (act === 'return') {
    from('submitted'); need(); await c.query(`UPDATE provincial.contract SET status = 'offered', doc_code = NULL, signed_text = NULL, submitted_at = NULL, status_note = $2, respond_by = GREATEST(respond_by, $3::date), updated_at = now() WHERE contract_id = $1`, [id, note, addDays(today(), 7)]); await say(c, id, 'returned', actor, note);
  } else if (act === 'cancel') {
    from('offered', 'submitted', 'signed'); need(); await c.query(`UPDATE provincial.contract SET status = 'cancelled', status_note = $2, updated_at = now() WHERE contract_id = $1`, [id, note]); await say(c, id, 'cancelled', actor, note);
  } else {
    from('offered'); const by = str(b.respond_by); if (!isDate(by) || by < today()) fail(400, 'invalid_input', { field: 'respond_by' }); await c.query('UPDATE provincial.contract SET respond_by = $2, updated_at = now() WHERE contract_id = $1', [id, by]); await say(c, id, 'extended', actor, by);
  }
  return view(c, await find(c, id), { events: true });
}

/* ---------------- ผู้ได้รับคัดเลือก ---------------- */
async function mine(c, id, org) {
  const k = await find(c, id, { agentOrgId: org.org_id, lock: true }); if (k.status !== 'offered') fail(409, 'contract_status_conflict', { status: k.status });
  if (k.respond_by < today()) fail(409, 'contract_overdue'); return k;
}
async function saveParty(c, id, org, b) {
  const k = await mine(c, id, org); const out = {};
  for (const [key, [, max, req]] of Object.entries(PARTY)) {
    const v = str(b[key]).replace(/\s+/g, ' '); if ((req && v.length < 2) || v.length > max || (key === 'agent_email' && !EMAIL_RE.test(v)) || (key === 'contact_phone' && !PHONE_RE.test(v))) fail(400, 'invalid_input', { field: key });
    if (v) out[key] = v;
  }
  if (JSON.stringify(Object.entries(out).sort()) !== JSON.stringify(Object.entries(k.party).sort())) { await c.query('UPDATE provincial.contract SET party = $2, updated_at = now() WHERE contract_id = $1', [id, out]); await say(c, id, 'party_saved', org.me.label); }
  return view(c, await find(c, id));
}
const MAGIC = { 'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8, 'image/png': (b) => b.subarray(0, 4).toString('hex') === '89504e47', 'application/pdf': (b) => b.subarray(0, 4).toString() === '%PDF' };
async function addFile(c, id, org, b, subject) {
  const S = require('./storage'); // eslint-disable-line global-require
  const k = await mine(c, id, org); if (k.files >= MAX_FILES) fail(409, 'too_many_files', { max: MAX_FILES });
  const ct = str(b.content_type); if (!MAGIC[ct]) fail(400, 'invalid_file'); let buf; try { buf = S.decodeBase64Payload(str(b.file_base64), ct); } catch (e) { fail(400, 'invalid_file'); }
  if (!MAGIC[ct](buf)) fail(400, 'invalid_file'); if (buf.length > MAX_FILE) fail(413, 'file_too_large');
  const name = str(b.filename).replace(/[\\/\r\n]/g, '_').slice(0, 120) || 'signed-contract'; const s = await S.saveFile(buf, { originalFilename: name, contentType: ct });
  const f = (await c.query(`INSERT INTO storage.file_object (owner_subject_type, owner_subject_id, purpose, original_filename, content_type, byte_size, sha256_hash, storage_path, uploaded_by) VALUES ($1, $2, 'provincial_contract', $3, $4, $5, $6, $7, $8) RETURNING file_id`,
    [subject.subjectType, subject.subjectId, name, ct, s.byteSize, s.sha256Hash, s.storagePath, `${subject.subjectType}:${subject.subjectId}`])).rows[0].file_id;
  await c.query('INSERT INTO provincial.contract_file (contract_id, file_id, position) SELECT $1, $2, COALESCE(max(position), 0) + 1 FROM provincial.contract_file WHERE contract_id = $1', [id, f]);
  return { files: await files(c, id) };
}
async function removeFile(c, id, org, fileId) {
  await mine(c, id, org); if (!UUID_RE.test(str(fileId))) fail(404, 'file_not_found');
  if (!(await c.query('UPDATE provincial.contract_file SET removed_at = now() WHERE contract_id = $1 AND file_id = $2 AND removed_at IS NULL', [id, fileId])).rowCount) fail(404, 'file_not_found'); return { files: await files(c, id) };
}
/** code = รหัสฉบับท้ายกระดาษที่เซ็น — ถ้าแก้ข้อมูลหลังพิมพ์ รหัสจะไม่ตรง ต้องพิมพ์และเซ็นใหม่ */
async function submit(c, id, org, b) {
  const k = await mine(c, id, org); const t = await text(c, k); if (t.missing.length) fail(409, 'party_incomplete', { fields: t.missing });
  if (str(b.code).toUpperCase() !== t.code) fail(409, 'code_mismatch'); if (!k.files) fail(409, 'file_required'); if (b.ack !== true) fail(400, 'ack_required');
  await c.query(`UPDATE provincial.contract SET status = 'submitted', doc_code = $2, signed_text = $3, submitted_at = now(), status_note = NULL, updated_at = now() WHERE contract_id = $1`, [id, t.code, t.plain]); await say(c, id, 'submitted', org.me.label, t.code);
  return view(c, await find(c, id));
}
async function decline(c, id, org, b) {
  const k = await find(c, id, { agentOrgId: org.org_id, lock: true }); if (k.status !== 'offered') fail(409, 'contract_status_conflict', { status: k.status });
  const note = str(b.reason).slice(0, 500) || null; await c.query(`UPDATE provincial.contract SET status = 'declined', status_note = $2, updated_at = now() WHERE contract_id = $1`, [id, note]); await say(c, id, 'declined', org.me.label, note); return view(c, await find(c, id));
}
/** ไฟล์ฉบับเซ็นของสัญญานี้เท่านั้น */
async function readFile(c, id, fileId, opt = {}) {
  await find(c, id, opt); if (!UUID_RE.test(str(fileId))) fail(404, 'file_not_found');
  const f = (await c.query(`SELECT o.content_type, o.storage_path FROM provincial.contract_file f JOIN storage.file_object o ON o.file_id = f.file_id WHERE f.contract_id = $1 AND f.file_id = $2 AND f.removed_at IS NULL`, [id, fileId])).rows[0]; if (!f) fail(404, 'file_not_found');
  return { type: f.content_type, buf: await require('./storage').readFile(f.storage_path) }; // eslint-disable-line global-require
}

/** มอบเขต: ต้องมีสัญญาที่ลงนามครบและยังไม่ถูกใช้ · null = ยังไม่รัน ct1 (มอบเขตแบบเดิม) */
async function signedFor(c, provinceCode, agentOrgId) {
  if (!(await isReady(c))) return null;
  const k = (await c.query(`SELECT contract_id, contract_no, to_jsonb(contract) ->> 'scope_label' AS scope_label, COALESCE((to_jsonb(contract) ->> 'shared')::boolean, false) AS shared, to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on FROM provincial.contract WHERE province_code = $1 AND agent_org_id = $2 AND status = 'signed' AND territory_id IS NULL FOR UPDATE`, [provinceCode, agentOrgId])).rows[0];
  if (!k) fail(409, 'contract_required'); return k;
}
async function useFor(c, contractId, territoryId, actor) {
  await c.query('UPDATE provincial.contract SET territory_id = $2, updated_at = now() WHERE contract_id = $1', [contractId, territoryId]); await say(c, contractId, 'territory_opened', actor);
}

module.exports = { WHOLE, DEFAULT_BODY, FIELDS, STATUS_TH, isReady, ready, render, plain, docCode, defaults, problems, form, saveForm, approveForm, list, find, view, select, admin, saveParty, addFile, removeFile, submit, decline, readFile, signedFor, useFor, say, today, endOf };
