/**
 * ขนส่งหลายรูปแบบ ช่วง 1: Forwarder · งานขนส่ง · ขอราคา · เทียบราคาหลายสกุลเงิน (db/grant_multimodal_quote_mm1.sql)
 *   ผู้ขอราคา   สร้างงาน (ร่าง) → ส่งคำขอราคาให้ Forwarder ที่อนุมัติในเส้นทางนั้น → เทียบ → เลือก = BOOKING_PENDING (รอเลขยืนยันระวาง ช่วง 2)
 *   Forwarder   บทบาทเพิ่มในบัญชีองค์กรเดิม ส่วนกลางตรวจเอกสารก่อน · เห็นเฉพาะคำขอที่ส่งถึงตน ไม่เห็นราคารายอื่น ชื่อผู้ขอ ที่อยู่ และเบอร์ จนกว่าจะถูกเลือก
 *   ราคา        แยกรายการ แต่ละรายการมีสกุลเงินและผู้จ่าย · รายการมาตรฐานทุกข้อต้องบอกว่า รวม / ยังไม่รวม / ไม่เกี่ยวข้อง
 *   เทียบราคา   แปลงด้วยอัตราที่ส่วนกลางกรอก พร้อมที่มาและเวลา · อัตราเก่าเกินกำหนดหรือไม่มี = ไม่แปลงและไม่จัดอันดับ
 * AgroLink ไม่ถือเงิน ผู้ว่าจ้างจ่าย Forwarder โดยตรง · ช่วงนี้ยังไม่เรียกรถ ไม่จองระวาง และไม่เก็บค่าบริการ
 */
const crypto = require('node:crypto');
const M = require('./marketCore');
const WN = require('./workNotify');

const { fail, bad, str, num, text, isUuid, isDate } = M;
const MODES = { road: 'ถนน', rail: 'ราง', ocean: 'เรือ', air: 'อากาศ' };
const INCOTERMS = ['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP']; const SEA_ONLY = ['FAS', 'FOB', 'CFR', 'CIF'];
const EQUIPMENT = { '20GP': 'ตู้แห้ง 20 ฟุต', '40GP': 'ตู้แห้ง 40 ฟุต', '40HC': 'ตู้สูง 40 ฟุต', '45HC': 'ตู้สูง 45 ฟุต', '20RF': 'ตู้เย็น 20 ฟุต', '40RH': 'ตู้เย็นสูง 40 ฟุต', '20OT': 'ตู้เปิดหลังคา 20 ฟุต', '40OT': 'ตู้เปิดหลังคา 40 ฟุต', '20FR': 'ตู้แฟลตแร็ก 20 ฟุต', '40FR': 'ตู้แฟลตแร็ก 40 ฟุต' };
const LOADS = { fcl: 'เต็มตู้ (FCL)', lcl: 'รวมตู้ / รวมเที่ยว (LCL)', bulk: 'เทกองหรือสินค้าทั่วไป' };
/** รายการมาตรฐานที่ข้อเสนอต้องระบุให้ครบทุกข้อ · other = เพิ่มเองได้หลายแถว ไม่บังคับ */
const CHARGES = [['main_freight', 'ค่าระวางช่วงหลัก (เรือ ราง หรืออากาศ)'], ['inland_origin', 'ขนส่งในประเทศต้นทาง'], ['thc_origin', 'ค่ายกขนที่ท่า/สถานีต้นทาง (THC)'], ['customs_export', 'พิธีการขาออก'], ['documentation', 'ค่าเอกสาร'], ['fuel', 'ค่าน้ำมันส่วนเพิ่ม'],
  ['thc_dest', 'ค่ายกขนที่ท่า/สถานีปลายทาง (THC)'], ['customs_import', 'พิธีการขาเข้า'], ['duty_tax', 'อากรและภาษี'], ['inland_dest', 'ขนส่งในประเทศปลายทาง'], ['insurance', 'ประกันสินค้า']];
const CHARGE_TH = { ...Object.fromEntries(CHARGES), other: 'อื่น ๆ' }; const STANDARD = CHARGES.map(([k]) => k);
const DOCS = { company_cert: 'หนังสือรับรองบริษัท', license: 'ใบอนุญาตหรือหลักฐานการเป็น Forwarder', insurance: 'กรมธรรม์ความรับผิดผู้ขนส่ง', broker_license: 'ใบอนุญาตตัวแทนออกของ', other: 'เอกสารอื่น' };
const FILES = { invoice: 'ใบกำกับสินค้า (Invoice)', packing_list: 'รายการบรรจุ (Packing list)', product_spec: 'สเปกสินค้า', certificate: 'ใบรับรองสินค้า', photo: 'รูปสินค้า', other: 'เอกสารอื่น' };
const ACCESS = { owner: 'เฉพาะฉัน', bidders: 'Forwarder ที่ได้รับคำขอ', chosen: 'เฉพาะ Forwarder ที่ฉันเลือก' };
const CURRENCIES = ['THB', 'USD', 'EUR', 'CNY', 'JPY', 'SGD', 'HKD', 'MYR', 'VND', 'KRW', 'AUD', 'GBP', 'AED', 'LAK', 'MMK', 'KHR', 'IDR', 'INR']; const WHOLE = ['JPY', 'KRW', 'VND', 'LAK', 'MMK', 'KHR', 'IDR'];
const STATUS_TH = { DRAFT: 'ร่าง', RFQ: 'รอข้อเสนอ', QUOTED: 'มีข้อเสนอแล้ว', BOOKING_PENDING: 'เลือกแล้ว รอยืนยันระวาง', CONFIRMED: 'ยืนยันระวางแล้ว', IN_TRANSIT: 'กำลังขนส่ง', DELIVERED: 'ส่งถึงแล้ว', CLOSED: 'ปิดงาน', CANCELLED: 'ยกเลิก', EXCEPTION: 'มีเหตุขัดข้อง', DISPUTED: 'มีข้อพิพาท' };
const LINK = '/multimodal.html'; const W = (id) => ({ kind: 'multimodal', id });
const TODAY = `(now() AT TIME ZONE 'Asia/Bangkok')::date`; const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const region = new Intl.DisplayNames(['th'], { type: 'region', fallback: 'none' });
const countryTh = (k) => region.of(k); const isCountry = (k) => /^[A-Z]{2}$/.test(k) && !['ZZ', 'EU', 'UN', 'EZ', 'QO', 'XA', 'XB'].includes(k) && Boolean(countryTh(k));
const round = (n, cur) => { const k = WHOLE.includes(cur) ? 1 : 100; return Math.round((n + Number.EPSILON) * k) / k; };
const picks = (v, field, ok, min = 0) => { const a = [...new Set(Array.isArray(v) ? v.map(str) : [])]; if (a.length < min || a.some((k) => !ok.includes(k))) bad(field); return a; };
let on = false;
const ready = async (c) => { if (!on) on = (await c.query(`SELECT to_regclass('multimodal.request_key') IS NOT NULL AS ok`)).rows[0].ok; return on; };
const need = async (c) => { if (!(await ready(c))) fail(503, 'multimodal_not_ready'); };
const setting = async (c) => (await c.query('SELECT * FROM multimodal.setting WHERE id = 1')).rows[0];
const meTo = (s) => ({ [s.requester_type === 'farmer' ? 'farmer' : 'org']: s.requester_id });

// ================================================================= สิทธิ์
/** บัญชีนี้ขอราคาได้หรือไม่ · งานที่สร้างไว้แล้วยังเปิดดูและทำต่อได้แม้ปิดภายหลัง */
async function canAsk(c, me, s = null) {
  const x = s || await setting(c); if (!x.is_open) return false; const a = (await c.query('SELECT active FROM multimodal.member_access WHERE subject_type = $1 AND subject_id = $2', [me.type, me.id])).rows[0];
  return a ? a.active : x.audience === 'all';
}
const ACTIVE_FW = `f.status = 'approved' AND (f.valid_until IS NULL OR f.valid_until >= ${TODAY})`;
const forwarderOf = async (c, org) => (await c.query(`SELECT f.*, to_char(f.valid_until, 'YYYY-MM-DD') AS valid_until, (${ACTIVE_FW}) AS working FROM multimodal.forwarder f WHERE f.org_id = $1`, [org])).rows[0] || null;
async function status(c, me) {
  if (!(await ready(c))) return { ready: false, show: false }; const s = await setting(c); const ask = await canAsk(c, me, s); const mine = (await c.query('SELECT count(*)::int AS n FROM multimodal.shipment WHERE requester_type = $1 AND requester_id = $2', [me.type, me.id])).rows[0].n;
  const f = me.type === 'organization' ? await forwarderOf(c, me.id) : null; const inbox = f && f.working ? (await c.query(`SELECT count(*)::int AS n FROM multimodal.rfq_invite i JOIN multimodal.rfq r USING (rfq_id) WHERE i.org_id = $1 AND i.declined_at IS NULL AND r.status = 'open' AND r.expires_at > now() AND NOT EXISTS (SELECT 1 FROM multimodal.quote q WHERE q.rfq_id = r.rfq_id AND q.org_id = $1)`, [me.id])).rows[0].n : 0;
  const join = s.join_open && me.type === 'organization'; return { close_ready: 'close_days' in s, ready: true, open: s.is_open, can_ask: ask, shipments: mine, join_open: join, forwarder: f ? { status: f.status, working: f.working } : null, inbox, show: ask || mine > 0 || Boolean(f) || join };
}
const LANE = `l.lane_id, l.name, l.origin_country, l.dest_country, l.modes, l.note, l.active`; const laneOut = (l) => ({ ...l, origin_th: countryTh(l.origin_country), dest_th: countryTh(l.dest_country) });
const lanes = async (c, all = false) => (await c.query(`SELECT ${LANE} FROM multimodal.lane l WHERE $1 OR l.active ORDER BY l.active DESC, l.name`, [all])).rows.map(laneOut);
async function options(c) {
  const s = await setting(c); return { lanes: await lanes(c), modes: MODES, incoterms: INCOTERMS, sea_only: SEA_ONLY, equipment: EQUIPMENT, loads: LOADS, charges: CHARGES, currencies: CURRENCIES, whole: WHOLE, docs: DOCS, need_docs: s.need_docs, files: FILES, access: ACCESS, status: STATUS_TH };
}

// ================================================================= ไฟล์
const MAGIC = { 'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, 'image/png': (b) => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', 'application/pdf': (b) => b.subarray(0, 5).toString() === '%PDF-' }; const MAX_FILE = 3.5 * 1024 * 1024;
/** ตรวจชนิดจากเนื้อไฟล์จริง และไม่รับ PDF ที่มีสคริปต์ เปิดโปรแกรม ไฟล์แนบ หรือล็อกรหัส */
async function keepFile(c, me, purpose, b) {
  const S = require('./storage'); const ct = str(b.content_type); let buf; // eslint-disable-line global-require
  try { buf = S.decodeBase64Payload(str(b.file_base64), ct); } catch (e) { fail(e.message === 'file_too_large' ? 413 : 400, e.message === 'file_too_large' ? 'file_too_large' : 'invalid_file'); }
  if (!MAGIC[ct] || !MAGIC[ct](buf)) fail(400, 'invalid_file'); if (buf.length > MAX_FILE) fail(413, 'file_too_large'); if (ct === 'application/pdf' && /\/(JavaScript|JS|Launch|EmbeddedFile|RichMedia|Encrypt)\b/.test(buf.toString('latin1'))) fail(400, 'unsafe_file');
  const name = str(b.filename).replace(/[\\/\r\n]/g, '_').slice(0, 120) || 'file'; const s = await S.saveFile(buf, { originalFilename: name, contentType: ct });
  return (await c.query(`INSERT INTO storage.file_object (owner_subject_type, owner_subject_id, purpose, original_filename, content_type, byte_size, sha256_hash, storage_path, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING file_id`, [me.type, me.id, purpose, name, ct, s.byteSize, s.sha256Hash, s.storagePath, me.actor])).rows[0].file_id;
}
const openFile = async (row) => { if (!row) fail(404, 'file_not_found'); return { type: row.content_type, buf: await require('./storage').readFile(row.storage_path) }; }; // eslint-disable-line global-require

// ================================================================= Forwarder
const fwLog = (c, org, action, actor, detail = null) => c.query('INSERT INTO multimodal.forwarder_event (org_id, action, detail, actor) VALUES ($1, $2, $3, $4)', [org, action, detail ? JSON.stringify(detail) : null, actor]);
const fwFiles = async (c, org) => (await c.query(`SELECT d.doc_id, d.kind, d.created_at, o.original_filename AS name, o.content_type, o.byte_size::int AS bytes FROM multimodal.forwarder_file d JOIN storage.file_object o USING (file_id) WHERE d.org_id = $1 AND d.live ORDER BY d.created_at`, [org])).rows;
const FW_NEED = ['contact', 'phone', 'email', 'about', 'license_no', 'modes', 'lanes'];
const fwMissing = (d, files, needDocs) => [...FW_NEED.filter((k) => (Array.isArray(d[k]) ? !d[k].length : !d[k])), ...needDocs.filter((k) => !files.some((f) => f.kind === k)).map((k) => `file:${k}`)];
async function forwarder(c, me) {
  const s = await setting(c); const f = await forwarderOf(c, me.id); const o = (await c.query('SELECT org_name, kyb_status FROM identity.organization WHERE org_id = $1', [me.id])).rows[0]; const files = f ? await fwFiles(c, me.id) : [];
  return { join_open: s.join_open, org_name: o.org_name, kyb_ok: o.kyb_status === 'Verified', need_docs: s.need_docs, status: f ? f.status : null, working: f ? f.working : false, data: f ? f.data : {}, files, missing: fwMissing(f ? f.data : {}, files, s.need_docs), approved: f ? { lanes: f.lanes, modes: f.modes, valid_until: f.valid_until } : null, message: f && ['returned', 'suspended'].includes(f.status) ? f.message : null };
}
/** ขอแก้ได้ตอนร่างหรือถูกส่งกลับ · อนุมัติแล้วแก้ = ส่งตรวจใหม่ แต่ระหว่างตรวจยังใช้สิทธิ์เดิมไม่ได้ จึงให้ติดต่อส่วนกลางก่อน */
async function fwEdit(c, me) {
  if (!(await setting(c)).join_open) fail(409, 'join_closed'); if ((await c.query('SELECT kyb_status FROM identity.organization WHERE org_id = $1', [me.id])).rows[0].kyb_status !== 'Verified') fail(409, 'kyb_required');
  await c.query('INSERT INTO multimodal.forwarder (org_id) VALUES ($1) ON CONFLICT DO NOTHING', [me.id]); const f = (await c.query('SELECT * FROM multimodal.forwarder WHERE org_id = $1 FOR UPDATE', [me.id])).rows[0]; if (!['draft', 'returned'].includes(f.status)) fail(422, 'invalid_transition', { status: f.status }); return f;
}
const phone = (v, field) => { const s = str(v); if (!s) return null; if (!/^[0-9+\-() ]{8,20}$/.test(s)) bad(field); return s; };
async function saveForwarder(c, me, b) {
  await fwEdit(c, me); const live = (await lanes(c)).map((l) => l.lane_id); const email = str(b.email).toLowerCase(); if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) bad('email');
  const d = { contact: text(b.contact, 'contact', 0, 120), phone: phone(b.phone, 'phone'), email: email || null, about: text(b.about, 'about', 0, 1000), license_no: text(b.license_no, 'license_no', 0, 80), modes: picks(b.modes, 'modes', Object.keys(MODES)), lanes: picks(b.lanes, 'lanes', live) };
  await c.query('UPDATE multimodal.forwarder SET data = $2, updated_at = now() WHERE org_id = $1', [me.id, JSON.stringify(d)]); return forwarder(c, me);
}
async function addForwarderFile(c, me, b) {
  await fwEdit(c, me); const kind = str(b.kind); if (!Object.hasOwn(DOCS, kind)) bad('kind'); if ((await c.query('SELECT count(*)::int AS n FROM multimodal.forwarder_file WHERE org_id = $1', [me.id])).rows[0].n >= 40) fail(409, 'too_many_files');
  const id = await keepFile(c, me, 'multimodal_forwarder', b); if (kind !== 'other') await c.query('UPDATE multimodal.forwarder_file SET live = false WHERE org_id = $1 AND kind = $2', [me.id, kind]); await c.query('INSERT INTO multimodal.forwarder_file (org_id, kind, file_id) VALUES ($1, $2, $3)', [me.id, kind, id]); return forwarder(c, me);
}
async function dropForwarderFile(c, me, doc) { await fwEdit(c, me); if (!isUuid(doc) || !(await c.query('UPDATE multimodal.forwarder_file SET live = false WHERE org_id = $1 AND doc_id = $2 AND live', [me.id, doc])).rowCount) fail(404, 'file_not_found'); return forwarder(c, me); }
const readForwarderFile = async (c, org, doc) => openFile(isUuid(org) && isUuid(doc) ? (await c.query('SELECT o.content_type, o.storage_path FROM multimodal.forwarder_file d JOIN storage.file_object o USING (file_id) WHERE d.org_id = $1 AND d.doc_id = $2', [org, doc])).rows[0] : null);
async function submitForwarder(c, me) {
  const f = await fwEdit(c, me); const s = await setting(c); const miss = fwMissing(f.data, await fwFiles(c, me.id), s.need_docs); if (miss.length) fail(422, 'incomplete', { missing: miss });
  await c.query(`UPDATE multimodal.forwarder SET status = 'pending', submitted_at = now(), message = NULL, updated_at = now() WHERE org_id = $1`, [me.id]); await fwLog(c, me.id, 'submitted', me.actor, f.data); return forwarder(c, me);
}
async function decide(c, org, b, actor) {
  const f = isUuid(org) ? (await c.query('SELECT * FROM multimodal.forwarder WHERE org_id = $1 FOR UPDATE', [org])).rows[0] : null; if (!f) fail(404, 'forwarder_not_found'); const act = str(b.action); const msg = text(b.message, 'message', act === 'approve' || act === 'resume' ? 0 : 5, 500);
  const from = { approve: ['pending', 'approved'], return: ['pending', 'approved', 'suspended'], suspend: ['approved'], resume: ['suspended'] }[act]; if (!from) bad('action'); if (!from.includes(f.status)) fail(422, 'invalid_transition', { status: f.status });
  if (act === 'approve') {
    if ((await c.query('SELECT kyb_status FROM identity.organization WHERE org_id = $1', [org])).rows[0].kyb_status !== 'Verified') fail(409, 'kyb_required');
    const ls = picks(b.lanes, 'lanes', (await lanes(c, true)).map((l) => l.lane_id), 1); const ms = picks(b.modes, 'modes', Object.keys(MODES), 1); const until = str(b.valid_until) || null; if (until && (!isDate(until) || until < today())) bad('valid_until');
    const need1 = (await setting(c)).need_docs; const have = (await fwFiles(c, org)).map((x) => x.kind); const lack = need1.filter((k) => !have.includes(k)); if (lack.length) fail(409, 'documents_missing', { missing: lack });
    await c.query(`UPDATE multimodal.forwarder SET status = 'approved', lanes = $2, modes = $3, valid_until = $4, message = $5, reviewed_by = $6, reviewed_at = now(), updated_at = now() WHERE org_id = $1`, [org, ls, ms, until, msg, actor]);
  } else await c.query('UPDATE multimodal.forwarder SET status = $2, message = $3, reviewed_by = $4, reviewed_at = now(), updated_at = now() WHERE org_id = $1', [org, { return: 'returned', suspend: 'suspended', resume: 'approved' }[act], msg, actor]);
  await fwLog(c, org, act, actor, { message: msg, lanes: b.lanes, modes: b.modes, valid_until: b.valid_until }); const T = { approve: 'อนุมัติเป็นผู้ให้บริการ Forwarder แล้ว', return: 'ใบสมัคร Forwarder ต้องแก้ไข', suspend: 'พักสิทธิ์ Forwarder ชั่วคราว', resume: 'คืนสิทธิ์ Forwarder แล้ว' };
  await WN.add(c, { org }, W(org), T[act], msg || 'รับคำขอราคาในเส้นทางที่อนุมัติได้แล้ว', `${LINK}#forwarder`); return adminForwarder(c, org);
}

// ================================================================= งานขนส่ง
const evt = (c, s, action, actor, { to = null, detail = null } = {}) => c.query('INSERT INTO multimodal.shipment_event (shipment_id, action, from_status, to_status, detail, actor) VALUES ($1, $2, $3, $4, $5, $6)', [s.shipment_id, action, to ? s.status : null, to, detail ? JSON.stringify(detail) : null, actor]);
async function mine(c, me, id, { lock = false } = {}) {
  const s = isUuid(id) ? (await c.query(`SELECT s.*, to_char(s.ready_on, 'YYYY-MM-DD') AS ready_on, to_char(s.deliver_by, 'YYYY-MM-DD') AS deliver_by FROM multimodal.shipment s WHERE s.shipment_id = $1 AND s.requester_type = $2 AND s.requester_id = $3${lock ? ' FOR UPDATE' : ''}`, [id, me.type, me.id])).rows[0] : null; if (!s) fail(404, 'shipment_not_found'); return s;
}
const at = (s, ...ok) => { if (!ok.includes(s.status)) fail(422, 'invalid_transition', { status: s.status, allowed: ok }); };
const sameVersion = (s, b) => { if (Number(b.version) !== s.version) fail(409, 'version_changed', { version: s.version }); };
const move = async (c, s, to, action, actor, detail) => { await evt(c, s, action, actor, { to, detail }); await c.query('UPDATE multimodal.shipment SET status = $2, version = version + 1, updated_at = now() WHERE shipment_id = $1', [s.shipment_id, to]); };
/** กันคำสั่งซ้ำ: คีย์เดิม + ข้อมูลเดิม = รายการเดิม · ข้อมูลต่าง = 409 · อยู่ในธุรกรรมเดียวกับงาน */
async function once(c, me, key, body, fn) {
  const k = str(key); if (!/^[\x21-\x7e]{8,128}$/.test(k)) fail(400, 'idempotency_key_required'); const h = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
  if (!(await c.query('INSERT INTO multimodal.request_key (subject_type, subject_id, key, body_hash) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [me.type, me.id, k, h])).rowCount) {
    const r = (await c.query('SELECT * FROM multimodal.request_key WHERE subject_type = $1 AND subject_id = $2 AND key = $3', [me.type, me.id, k])).rows[0]; if (r.body_hash !== h) fail(409, 'idempotency_key_reused'); return { id: r.result_id, again: true };
  }
  const id = await fn(); await c.query('UPDATE multimodal.request_key SET result_id = $4 WHERE subject_type = $1 AND subject_id = $2 AND key = $3', [me.type, me.id, k, id]); return { id, again: false };
}
function cleanPlace(v, field, country) {
  const o = v && typeof v === 'object' ? v : {}; const code = str(o.unlocode).toUpperCase().replace(/\s/g, ''); if (code && (!/^[A-Z]{2}[A-Z2-9]{3}$/.test(code) || code.slice(0, 2) !== country)) bad(`${field}.unlocode`);
  return { place: text(o.place, `${field}.place`, 0, 160), unlocode: code || null, address: text(o.address, `${field}.address`, 0, 300), contact: text(o.contact, `${field}.contact`, 0, 120), phone: phone(o.phone, `${field}.phone`) };
}
function cleanItems(v) {
  if (v === undefined) return []; if (!Array.isArray(v) || v.length > 50) bad('items');
  return v.map((i, n) => {
    const f = (k) => `items.${n + 1}.${k}`; const o = i && typeof i === 'object' ? i : {}; const hs = str(o.hs_code).replace(/[.\s]/g, ''); if (hs && !/^\d{6,12}$/.test(hs)) bad(f('hs_code'));
    const lo = num(o.temp_min, f('temp_min'), { min: -60, max: 60, dp: 1, required: false }); const hi = num(o.temp_max, f('temp_max'), { min: -60, max: 60, dp: 1, required: false }); if ((lo === null) !== (hi === null) || (lo !== null && lo > hi)) bad(f('temp_max'));
    return { name: text(o.name, f('name'), 2, 200), hs_code: hs || null, qty: num(o.qty, f('qty'), { above: true, max: 1e9, required: false }), unit: text(o.unit, f('unit'), 0, 30), weight_kg: num(o.weight_kg, f('weight_kg'), { above: true, max: 1e9 }), volume_m3: num(o.volume_m3, f('volume_m3'), { above: true, max: 1e6, required: false }), temp_min: lo, temp_max: hi, dangerous: o.dangerous === true };
  });
}
async function cleanShipment(c, b, was = null) {
  const lane = isUuid(b.lane_id) ? (await c.query(`SELECT ${LANE} FROM multimodal.lane l WHERE l.lane_id = $1`, [b.lane_id])).rows[0] : null; if (!lane || (!lane.active && !(was && was.lane_id === lane.lane_id))) bad('lane_id');
  const opt1 = (k, ok) => { const v = str(b[k]); if (v && !ok.includes(v)) bad(k); return v || null; }; const day = (k) => { const v = str(b[k]); if (v && !isDate(v)) bad(k); return v || null; };
  const x = { lane_id: lane.lane_id, side: opt1('side', ['shipper', 'consignee']), incoterm: opt1('incoterm', INCOTERMS), incoterm_place: text(b.incoterm_place, 'incoterm_place', 0, 120), currency: opt1('currency', CURRENCIES) || 'THB', modes: picks(b.modes, 'modes', lane.modes), origin: cleanPlace(b.origin, 'origin', lane.origin_country), destination: cleanPlace(b.destination, 'destination', lane.dest_country),
    load_type: opt1('load_type', Object.keys(LOADS)), equipment: [], ready_on: day('ready_on'), deliver_by: day('deliver_by'), note: text(b.note, 'note', 0, 1000) };
  if (x.load_type === 'fcl') { const seen = new Set(); if (b.equipment !== undefined && (!Array.isArray(b.equipment) || b.equipment.length > 10)) bad('equipment'); x.equipment = (b.equipment || []).map((e, i) => { const type = str(e && e.type); if (!Object.hasOwn(EQUIPMENT, type) || seen.has(type)) bad(`equipment.${i + 1}.type`); seen.add(type); return { type, qty: num(e.qty, `equipment.${i + 1}.qty`, { min: 1, max: 500, dp: 0 }) }; }); }
  const use = x.modes.length ? x.modes : lane.modes; if (x.incoterm && SEA_ONLY.includes(x.incoterm) && !use.includes('ocean')) bad('incoterm'); if (x.ready_on && x.deliver_by && x.deliver_by < x.ready_on) bad('deliver_by');
  return { x, items: cleanItems(b.items) };
}
const COLS = ['lane_id', 'side', 'incoterm', 'incoterm_place', 'currency', 'modes', 'origin', 'destination', 'load_type', 'equipment', 'ready_on', 'deliver_by', 'note']; const asJson = ['origin', 'destination', 'equipment']; const vals = (x) => COLS.map((k) => (asJson.includes(k) ? JSON.stringify(x[k]) : x[k]));
async function putItems(c, id, items) {
  await c.query('DELETE FROM multimodal.cargo_item WHERE shipment_id = $1', [id]); if (!items.length) return;
  await c.query(`INSERT INTO multimodal.cargo_item (shipment_id, seq, name, hs_code, qty, unit, weight_kg, volume_m3, temp_min, temp_max, dangerous) SELECT $1, n, x.name, x.hs_code, x.qty, x.unit, x.weight_kg, x.volume_m3, x.temp_min, x.temp_max, x.dangerous FROM jsonb_to_recordset($2::jsonb) AS x(n int, name text, hs_code text, qty numeric, unit text, weight_kg numeric, volume_m3 numeric, temp_min numeric, temp_max numeric, dangerous boolean)`, [id, JSON.stringify(items.map((i, n) => ({ ...i, n: n + 1 })))]);
}
const itemsOf = async (c, id) => (await c.query('SELECT name, hs_code, qty::float8 AS qty, unit, weight_kg::float8 AS weight_kg, volume_m3::float8 AS volume_m3, temp_min::float8 AS temp_min, temp_max::float8 AS temp_max, dangerous FROM multimodal.cargo_item WHERE shipment_id = $1 ORDER BY seq', [id])).rows;
/** ช่องที่ต้องครบก่อนส่งคำขอราคา */
function missing(s, items, lane) {
  const cross = lane.origin_country !== lane.dest_country; const m = []; if (!s.side) m.push('side'); if (cross && !s.incoterm) m.push('incoterm'); if (s.incoterm && !s.incoterm_place) m.push('incoterm_place'); if (!s.origin.place) m.push('origin.place'); if (!s.destination.place) m.push('destination.place');
  if (!s.load_type) m.push('load_type'); if (s.load_type === 'fcl' && !s.equipment.length) m.push('equipment'); if (!s.ready_on || s.ready_on < today()) m.push('ready_on'); if (!items.length) m.push('items');
  if (s.load_type === 'fcl' && items.some((i) => i.temp_min !== null) && !s.equipment.some((e) => /R[FH]$/.test(e.type))) m.push('equipment.reefer'); return m;
}
async function create(c, me, key, b) {
  if (!(await canAsk(c, me))) fail(403, 'not_open_for_you');
  const r = await once(c, me, key, b, async () => {
    const { x, items } = await cleanShipment(c, b); const who = me.type === 'farmer' ? (await c.query('SELECT full_name AS name, region_code AS region FROM identity.farmer WHERE farmer_id = $1', [me.id])).rows[0] : (await c.query('SELECT org_name AS name, region_code AS region FROM identity.organization WHERE org_id = $1', [me.id])).rows[0]; if (!who) fail(403, 'account_not_found');
    const id = (await c.query(`INSERT INTO multimodal.shipment (requester_type, requester_id, requester_name, requester_region, created_by, ${COLS.join(', ')}) VALUES ($1, $2, $3, $4, $5, ${COLS.map((_, i) => `$${i + 6}`).join(', ')}) RETURNING shipment_id`, [me.type, me.id, who.name, who.region, me.actor, ...vals(x)])).rows[0].shipment_id;
    await putItems(c, id, items); await evt(c, { shipment_id: id, status: null }, 'created', me.actor, { to: 'DRAFT' }); return id;
  }); return { ...(await view(c, me, r.id)), again: r.again };
}
async function save(c, me, id, b) {
  const s = await mine(c, me, id, { lock: true }); at(s, 'DRAFT'); sameVersion(s, b); const { x, items } = await cleanShipment(c, b, s);
  await c.query(`UPDATE multimodal.shipment SET ${COLS.map((k, i) => `${k} = $${i + 2}`).join(', ')}, version = version + 1, updated_at = now() WHERE shipment_id = $1`, [id, ...vals(x)]); await putItems(c, id, items); return view(c, me, id);
}
const list = async (c, me) => (await c.query(`SELECT s.shipment_id, s.shipment_no, s.status, s.origin->>'place' AS origin, s.destination->>'place' AS destination, l.name AS lane, to_char(s.ready_on, 'YYYY-MM-DD') AS ready_on, s.created_at, r.expires_at, r.status = 'open' AND r.expires_at > now() AS asking,
    (SELECT count(*)::int FROM multimodal.quote q WHERE q.rfq_id = r.rfq_id AND q.status IN ('active', 'chosen')) AS quotes, (SELECT string_agg(i.name, ' · ' ORDER BY i.seq) FROM multimodal.cargo_item i WHERE i.shipment_id = s.shipment_id) AS cargo
    FROM multimodal.shipment s JOIN multimodal.lane l USING (lane_id) LEFT JOIN LATERAL (SELECT * FROM multimodal.rfq r WHERE r.shipment_id = s.shipment_id ORDER BY r.round DESC LIMIT 1) r ON true WHERE s.requester_type = $1 AND s.requester_id = $2 ORDER BY s.created_at DESC LIMIT 200`, [me.type, me.id])).rows;
const filesOf = async (c, id, access, me) => (await c.query(`SELECT d.doc_id, d.kind, d.version_no, d.access, d.created_at, d.created_by, o.original_filename AS name, o.content_type, o.byte_size::int AS bytes FROM multimodal.shipment_file d JOIN storage.file_object o USING (file_id) WHERE d.shipment_id = $1 AND d.live AND ($2::text[] IS NULL OR d.access = ANY ($2)) ORDER BY d.created_at`, [id, access])).rows.map(({ created_by: by, ...f }) => ({ ...f, can_drop: droppable(f.kind, by, me) }));
/** ลบได้เฉพาะเอกสารที่ตนแนบเอง หลักฐานระหว่างเดินงาน (ใบจอง ส่งมอบ พิธีการ คืนตู้) ลบไม่ได้ */
const droppable = (kind, by, me) => Object.hasOwn(FILES, kind) && by === me.actor;
const laneOf = async (c, id) => laneOut((await c.query(`SELECT ${LANE} FROM multimodal.lane l WHERE l.lane_id = $1`, [id])).rows[0]);
const lastRfq = async (c, id) => (await c.query(`SELECT r.*, r.status = 'open' AND r.expires_at > now() AS asking FROM multimodal.rfq r WHERE r.shipment_id = $1 ORDER BY r.round DESC LIMIT 1`, [id])).rows[0] || null;
async function view(c, me, id) {
  const s = await mine(c, me, id); const items = await itemsOf(c, id); const lane = await laneOf(c, s.lane_id); const r = await lastRfq(c, id); const events = (await c.query(`SELECT action, from_status, to_status, detail, created_at FROM multimodal.shipment_event WHERE shipment_id = $1 ORDER BY event_id DESC LIMIT 60`, [id])).rows;
  const invited = r ? (await c.query(`SELECT i.org_id, o.org_name, i.seen_at, i.declined_at, i.reason, q.status AS quote FROM multimodal.rfq_invite i JOIN identity.organization o USING (org_id) LEFT JOIN multimodal.quote q ON q.rfq_id = i.rfq_id AND q.org_id = i.org_id WHERE i.rfq_id = $1 ORDER BY o.org_name`, [r.rfq_id])).rows : [];
  const { requester_type: _t, requester_id: _i, created_by: _b, ...pub } = s; return { ...pub, status_th: STATUS_TH[s.status], lane, items, files: await filesOf(c, id, null, me), missing: s.status === 'DRAFT' ? missing(s, items, lane) : [], rfq: r ? { rfq_id: r.rfq_id, round: r.round, status: r.status, asking: r.asking, expires_at: r.expires_at } : null, invited, events };
}
async function addFile(c, me, id, b) {
  const s = await mine(c, me, id, { lock: true }); if (['CANCELLED', 'CLOSED'].includes(s.status)) at(s, 'DRAFT', 'RFQ', 'QUOTED', 'BOOKING_PENDING'); const kind = str(b.kind); if (!Object.hasOwn(FILES, kind)) bad('kind'); const access = str(b.access) || 'owner'; if (!Object.hasOwn(ACCESS, access)) bad('access');
  const n = (await c.query('SELECT count(*)::int AS n, COALESCE(max(version_no) FILTER (WHERE kind = $2), 0) AS v FROM multimodal.shipment_file WHERE shipment_id = $1', [id, kind])).rows[0]; if (n.n >= 60) fail(409, 'too_many_files'); const f = await keepFile(c, me, 'multimodal_shipment', b);
  await c.query('INSERT INTO multimodal.shipment_file (shipment_id, kind, version_no, access, file_id, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [id, kind, n.v + 1, access, f, me.actor]); await evt(c, s, 'file_added', me.actor, { detail: { kind, version_no: n.v + 1, access } }); return view(c, me, id);
}
async function dropFile(c, me, id, doc) { const s = await mine(c, me, id, { lock: true }); const d = isUuid(doc) ? (await c.query('SELECT kind, created_by FROM multimodal.shipment_file WHERE shipment_id = $1 AND doc_id = $2 AND live', [id, doc])).rows[0] : null; if (d && !droppable(d.kind, d.created_by, me)) fail(403, 'file_locked'); const r = isUuid(doc) ? (await c.query('UPDATE multimodal.shipment_file SET live = false WHERE shipment_id = $1 AND doc_id = $2 AND live RETURNING kind, version_no', [id, doc])).rows[0] : null; if (!r) fail(404, 'file_not_found'); await evt(c, s, 'file_removed', me.actor, { detail: r }); return view(c, me, id); }
/** เจ้าของงาน = ทุกไฟล์ที่ยังใช้ · Forwarder = เฉพาะไฟล์ที่เปิดให้ ขณะคำขอยังไม่ปิดหรือเมื่อถูกเลือก · ที่เหลือ 404 */
async function readFile(c, me, id, doc) {
  if (!isUuid(id) || !isUuid(doc)) fail(404, 'file_not_found');
  return openFile((await c.query(`SELECT o.content_type, o.storage_path FROM multimodal.shipment_file d JOIN storage.file_object o USING (file_id) JOIN multimodal.shipment s USING (shipment_id) WHERE d.shipment_id = $1 AND d.doc_id = $2 AND d.live AND ((s.requester_type = $3 AND s.requester_id = $4)
     OR ($3 = 'organization' AND ((d.access IN ('bidders', 'chosen') AND EXISTS (SELECT 1 FROM multimodal.quote q WHERE q.quote_id = s.chosen_quote_id AND q.org_id = $4 AND q.status = 'chosen'))
       OR (d.access = 'bidders' AND EXISTS (SELECT 1 FROM multimodal.forwarder f WHERE f.org_id = $4 AND ${ACTIVE_FW}) AND EXISTS (SELECT 1 FROM multimodal.rfq r JOIN multimodal.rfq_invite i USING (rfq_id) WHERE r.shipment_id = s.shipment_id AND r.status = 'open' AND i.org_id = $4 AND i.declined_at IS NULL)))))`, [id, doc, me.type, me.id])).rows[0]);
}

// ================================================================= ขอราคา
/** Forwarder ที่อนุมัติในเส้นทางนี้ และทำรูปแบบที่ต้องการได้ · ไม่รวมตัวผู้ขอเอง · บัญชีตัวอย่างอยู่กับบัญชีตัวอย่าง */
const eligible = async (c, s) => (await c.query(`SELECT f.org_id, o.org_name, f.modes, f.data->>'about' AS about FROM multimodal.forwarder f JOIN identity.organization o USING (org_id) WHERE ${ACTIVE_FW} AND o.kyb_status = 'Verified' AND $1 = ANY (f.lanes) AND (cardinality($2::text[]) = 0 OR f.modes && $2) AND f.org_id <> $3 AND procurement.is_demo_org(f.org_id) = procurement.is_demo_org($4) ORDER BY o.org_name`, [s.lane_id, s.modes, s.requester_id, s.requester_type === 'organization' ? s.requester_id : null])).rows;
const deadline = (v, field, maxDays) => { const d = new Date(str(v)); if (!str(v) || Number.isNaN(d.getTime()) || d < new Date(Date.now() + 3600e3) || d > new Date(Date.now() + maxDays * 864e5)) bad(field); return d; };
/** สิ่งที่ผู้เสนอราคาเห็น: ไม่มีชื่อผู้ขอ ที่อยู่ ผู้ติดต่อ และเบอร์ */
function snapshot(s, items, lane) { const p = ({ place, unlocode }) => ({ place, unlocode }); return { no: s.shipment_no, lane: { name: lane.name, origin_th: lane.origin_th, dest_th: lane.dest_th, note: lane.note }, side: s.side, incoterm: s.incoterm, incoterm_place: s.incoterm_place, modes: s.modes.length ? s.modes : lane.modes, origin: p(s.origin), destination: p(s.destination), load_type: s.load_type, equipment: s.equipment, ready_on: s.ready_on, deliver_by: s.deliver_by, note: s.note, currency: s.currency, items }; }
async function ask(c, me, id, key, b) {
  const s = await mine(c, me, id, { lock: true });
  await once(c, me, key, { id, ...b }, async () => {
    at(s, 'DRAFT'); sameVersion(s, b); if (!(await canAsk(c, me))) fail(403, 'not_open_for_you'); const items = await itemsOf(c, id); const lane = await laneOf(c, s.lane_id); if (!lane.active) fail(409, 'lane_closed'); const miss = missing(s, items, lane); if (miss.length) fail(422, 'incomplete', { missing: miss });
    const until = deadline(b.expires_at, 'expires_at', 30); const ok = await eligible(c, s); if (!ok.length) fail(409, 'no_forwarder'); const orgs = b.org_ids === undefined ? ok.map((x) => x.org_id) : picks(b.org_ids, 'org_ids', ok.map((x) => x.org_id), 1); const last = await lastRfq(c, id);
    const r = (await c.query('INSERT INTO multimodal.rfq (shipment_id, round, expires_at, snapshot, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING rfq_id', [id, last ? last.round + 1 : 1, until, JSON.stringify(snapshot(s, items, lane)), me.actor])).rows[0].rfq_id; await c.query('INSERT INTO multimodal.rfq_invite (rfq_id, org_id) SELECT $1, unnest($2::uuid[])', [r, orgs]);
    await move(c, s, 'RFQ', 'rfq_sent', me.actor, { invited: orgs.length, expires_at: until }); for (const org of orgs) await WN.add(c, { org }, W(id), 'มีคำขอราคาขนส่งใหม่', `${lane.name} · ${s.origin.place} → ${s.destination.place}`, `${LINK}#rfq/${r}`); return r; // eslint-disable-line no-await-in-loop
  }); return view(c, me, id);
}
async function extend(c, me, id, b) {
  const s = await mine(c, me, id, { lock: true }); at(s, 'RFQ', 'QUOTED'); const r = await lastRfq(c, id); const until = deadline(b.expires_at, 'expires_at', 30); if (until <= new Date(r.expires_at)) bad('expires_at'); await c.query('UPDATE multimodal.rfq SET expires_at = $2 WHERE rfq_id = $1', [r.rfq_id, until]); await evt(c, s, 'rfq_extended', me.actor, { detail: { expires_at: until } }); return view(c, me, id);
}
const tellBidders = async (c, rfq, title, body, not = null) => { for (const x of (await c.query('SELECT org_id FROM multimodal.rfq_invite WHERE rfq_id = $1 AND declined_at IS NULL AND org_id IS DISTINCT FROM $2', [rfq.rfq_id, not])).rows) await WN.add(c, { org: x.org_id }, W(rfq.shipment_id), title, body, `${LINK}#rfq/${rfq.rfq_id}`); }; // eslint-disable-line no-await-in-loop
/** กลับไปแก้รายละเอียด = คำขอเดิมปิด ราคาเดิมใช้ไม่ได้ ต้องส่งขอใหม่ */
async function reopen(c, me, id, b) {
  const s = await mine(c, me, id, { lock: true }); at(s, 'RFQ', 'QUOTED'); sameVersion(s, b); const r = await lastRfq(c, id); await c.query(`UPDATE multimodal.rfq SET status = 'closed' WHERE rfq_id = $1`, [r.rfq_id]); await c.query(`UPDATE multimodal.quote SET status = 'lost', reason = 'ผู้ขอแก้รายละเอียดงาน', updated_at = now() WHERE rfq_id = $1 AND status = 'active'`, [r.rfq_id]);
  await tellBidders(c, r, 'คำขอราคาถูกปิดเพื่อแก้รายละเอียด', `${s.shipment_no} ราคาเดิมใช้ไม่ได้แล้ว หากผู้ขอส่งใหม่ท่านจะได้รับแจ้ง`); await move(c, s, 'DRAFT', 'reopened', me.actor); return view(c, me, id);
}
async function cancel(c, me, id, b) {
  const s = await mine(c, me, id, { lock: true }); at(s, 'DRAFT', 'RFQ', 'QUOTED', 'BOOKING_PENDING'); const why = text(b.reason, 'reason', 3, 300); const r = await lastRfq(c, id);
  if (r && r.status !== 'cancelled') { await c.query(`UPDATE multimodal.rfq SET status = 'cancelled' WHERE rfq_id = $1`, [r.rfq_id]); await c.query(`UPDATE multimodal.quote SET status = 'lost', reason = 'ผู้ขอยกเลิกงาน', updated_at = now() WHERE rfq_id = $1 AND status IN ('active', 'chosen')`, [r.rfq_id]); }
  if (s.status === 'BOOKING_PENDING') { const w = (await c.query('SELECT org_id FROM multimodal.quote WHERE quote_id = $1', [s.chosen_quote_id])).rows[0]; await WN.add(c, { org: w.org_id }, W(id), 'ผู้ว่าจ้างยกเลิกงานขนส่ง', `${s.shipment_no} · ${why}`, `${LINK}#rfq/${r.rfq_id}`); } else if (r && s.status !== 'DRAFT') await tellBidders(c, r, 'ผู้ขอยกเลิกงานขนส่ง', `${s.shipment_no} · ${why}`);
  await c.query('UPDATE multimodal.shipment SET cancel_reason = $2 WHERE shipment_id = $1', [id, why]); await move(c, s, 'CANCELLED', 'cancelled', me.actor, { reason: why }); return view(c, me, id);
}

// ================================================================= ฝั่ง Forwarder: กล่องคำขอและเสนอราคา
async function worker(c, me) { const f = me.type === 'organization' ? await forwarderOf(c, me.id) : null; if (!f || !f.working) fail(403, 'forwarder_required', { status: f ? f.status : null }); return f; }
const REV = `v.quote_id, v.revision, v.valid_until, v.valid_until > now() AS live, v.modes, v.transit_min, v.transit_max, v.transshipments, to_char(v.depart_on, 'YYYY-MM-DD') AS depart_on, v.route_note, v.free_port_days, v.free_out_days, v.after_free, v.excluded, v.not_needed, v.note, v.created_at`;
const linesOf = async (c, ids) => (await c.query(`SELECT quote_id, revision, charge_code, label, payer, currency, qty::float8 AS qty, unit_price::float8 AS unit_price, amount::float8 AS amount FROM multimodal.quote_line WHERE quote_id = ANY ($1::uuid[]) ORDER BY seq`, [ids])).rows;
const pubLine = ({ quote_id: _q, revision: _r, ...l }) => ({ ...l, name: l.label || CHARGE_TH[l.charge_code] });
const totalsOf = (ls) => ls.reduce((t, l) => { t[l.currency] = round((t[l.currency] || 0) + l.amount, l.currency); return t; }, {});
/** สินค้าโดยย่อในรายการงาน: ชื่อไม่เกินสองรายการ น้ำหนักรวม ช่วงอุณหภูมิ และตู้ — ข้อมูลเดียวกับที่ผู้รับคำขอเห็นในหน้าคำขอ */
function cargoOf(items, equipment) {
  const list = Array.isArray(items) ? items : []; const cold = list.filter((i) => i.temp_min !== null && i.temp_min !== undefined);
  return { names: list.slice(0, 2).map((i) => i.name), more: Math.max(0, list.length - 2), weight_kg: Math.round(list.reduce((n, i) => n + (Number(i.weight_kg) || 0), 0) * 100) / 100, temp: !cold.length ? null : cold.length === list.length && cold.every((i) => i.temp_min === cold[0].temp_min && i.temp_max === cold[0].temp_max) ? [cold[0].temp_min, cold[0].temp_max] : [], boxes: (Array.isArray(equipment) ? equipment : []).map((e) => `${EQUIPMENT[e.type] || e.type} ${e.qty} ตู้`) };
}
const inbox = async (c, me) => { await worker(c, me); return (await c.query(`SELECT r.rfq_id, r.shipment_id, r.expires_at, r.status = 'open' AND r.expires_at > now() AS asking, r.status AS rfq_status, r.snapshot->>'no' AS no, r.snapshot->'lane'->>'name' AS lane, r.snapshot->'origin'->>'place' AS origin, r.snapshot->'destination'->>'place' AS destination, r.snapshot->>'ready_on' AS ready_on, r.snapshot->'items' AS items, r.snapshot->'equipment' AS equipment, i.seen_at, i.declined_at, i.created_at, q.quote_id, q.status AS quote, q.revision, (SELECT v.valid_until FROM multimodal.quote_revision v WHERE v.quote_id = q.quote_id AND v.revision = q.revision) AS valid_until, CASE WHEN q.status = 'chosen' THEN s.status END AS job
    FROM multimodal.rfq_invite i JOIN multimodal.rfq r USING (rfq_id) JOIN multimodal.shipment s USING (shipment_id) LEFT JOIN multimodal.quote q ON q.rfq_id = r.rfq_id AND q.org_id = i.org_id WHERE i.org_id = $1 ORDER BY (q.status = 'chosen' AND s.status NOT IN ('CLOSED', 'CANCELLED')) DESC NULLS LAST, (r.status = 'open' AND r.expires_at > now()) DESC, r.expires_at LIMIT 200`, [me.id])).rows.map(({ items, equipment, ...r }) => ({ ...r, cargo: cargoOf(items, equipment) })); };
async function invited(c, me, id) { const r = isUuid(id) ? (await c.query(`SELECT r.*, r.status = 'open' AND r.expires_at > now() AS asking, i.seen_at, i.declined_at, i.reason AS declined_reason FROM multimodal.rfq r JOIN multimodal.rfq_invite i USING (rfq_id) WHERE r.rfq_id = $1 AND i.org_id = $2`, [id, me.id])).rows[0] : null; if (!r) fail(404, 'rfq_not_found'); return r; }
async function rfqView(c, me, id) {
  await worker(c, me); const r = await invited(c, me, id); if (!r.seen_at) await c.query('UPDATE multimodal.rfq_invite SET seen_at = now() WHERE rfq_id = $1 AND org_id = $2 AND seen_at IS NULL', [id, me.id]); const q = (await c.query('SELECT * FROM multimodal.quote WHERE rfq_id = $1 AND org_id = $2', [id, me.id])).rows[0] || null; const won = Boolean(q && q.status === 'chosen');
  const revs = q ? (await c.query(`SELECT ${REV} FROM multimodal.quote_revision v WHERE v.quote_id = $1 ORDER BY v.revision DESC`, [q.quote_id])).rows : []; const ls = q ? await linesOf(c, [q.quote_id]) : []; const s = won ? (await c.query('SELECT requester_name, origin, destination FROM multimodal.shipment WHERE shipment_id = $1', [r.shipment_id])).rows[0] : null;
  return { fee_rates: await require('./multimodalSettle').ratesNow(c), rfq_id: r.rfq_id, shipment_id: r.shipment_id, round: r.round, // eslint-disable-line global-require
    expires_at: r.expires_at, status: r.status, asking: r.asking, declined_at: r.declined_at, request: r.snapshot, files: r.status === 'open' && !r.declined_at || won ? await filesOf(c, r.shipment_id, won ? ['bidders', 'chosen'] : ['bidders'], me) : [], contact: s,
    quote: q ? { quote_id: q.quote_id, status: q.status, revision: q.revision, reason: q.reason, revisions: revs.map((v) => { const l = ls.filter((x) => x.revision === v.revision); return { ...v, lines: l.map(pubLine), totals: totalsOf(l) }; }) } : null };
}
function cleanQuote(b, r) {
  const n = (k, o) => num(b[k], k, { dp: 0, max: 200, ...o }); const lo = n('transit_min'); const hi = n('transit_max'); if (hi < lo) bad('transit_max'); const modes = picks(b.modes, 'modes', r.snapshot.modes, 1); const depart = str(b.depart_on) || null; if (depart && (!isDate(depart) || depart < today())) bad('depart_on');
  const fcl = r.snapshot.load_type === 'fcl'; const days = (k) => num(b[k], k, { dp: 0, max: 90, required: fcl });   // เต็มตู้: ต้องบอกวันใช้ตู้ฟรีทั้งในท่าและนอกท่า
  const free = { free_port_days: days('free_port_days'), free_out_days: days('free_out_days'), after_free: text(b.after_free, 'after_free', fcl ? 2 : 0, 300) };
  if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 60) bad('lines');
  const lines = b.lines.map((l, i) => {
    const f = (k) => `lines.${i + 1}.${k}`; const o = l && typeof l === 'object' ? l : {}; const code = str(o.charge_code); if (!Object.hasOwn(CHARGE_TH, code)) bad(f('charge_code')); const cur = str(o.currency).toUpperCase(); if (!CURRENCIES.includes(cur)) bad(f('currency')); const payer = str(o.payer) || 'requester'; if (!['requester', 'other_side'].includes(payer)) bad(f('payer'));
    const qty = o.qty === undefined || str(o.qty) === '' ? 1 : num(o.qty, f('qty'), { above: true, max: 1e6 }); const price = num(o.unit_price, f('unit_price'), { max: 1e10, dp: WHOLE.includes(cur) ? 0 : 2 }); return { charge_code: code, label: text(o.label, f('label'), code === 'other' ? 2 : 0, 120), payer, currency: cur, qty, unit_price: price, amount: round(qty * price, cur) };
  });
  const have = new Set(lines.map((l) => l.charge_code)); const ex = (Array.isArray(b.excluded) ? b.excluded : []).map((e, i) => { const code = str(e && e.code); if (!STANDARD.includes(code)) bad(`excluded.${i + 1}.code`); return { code, note: text(e.note, `excluded.${i + 1}.note`, 0, 200) }; }); const no = picks(b.not_needed, 'not_needed', STANDARD);
  const count = {}; for (const k of [...have].filter((x) => x !== 'other').concat(ex.map((e) => e.code), no)) count[k] = (count[k] || 0) + 1; const twice = STANDARD.filter((k) => count[k] > 1); if (twice.length) fail(400, 'charge_twice', { codes: twice }); const lack = STANDARD.filter((k) => !count[k]); if (lack.length) fail(422, 'charge_not_declared', { codes: lack }); if (no.includes('main_freight') || ex.some((e) => e.code === 'main_freight')) bad('lines');
  return { v: { valid_until: deadline(b.valid_until, 'valid_until', 120), modes, transit_min: lo, transit_max: hi, transshipments: num(b.transshipments, 'transshipments', { dp: 0, max: 10, required: false }) || 0, depart_on: depart, route_note: text(b.route_note, 'route_note', 0, 500), ...free, excluded: ex, not_needed: no, note: text(b.note, 'note', 0, 1000) }, lines };
}
async function offer(c, me, id, key, b) {
  const fw = await worker(c, me); const r0 = await invited(c, me, id); const s = (await c.query('SELECT * FROM multimodal.shipment WHERE shipment_id = $1 FOR UPDATE', [r0.shipment_id])).rows[0]; const r = await invited(c, me, id);
  const x = await once(c, me, key, { id, ...b }, async () => {
    if (!r.asking) fail(409, 'rfq_closed'); if (!fw.lanes.includes(s.lane_id)) fail(409, 'lane_not_allowed'); const { v, lines } = cleanQuote(b, r); if (v.modes.some((m) => m !== 'road' && !fw.modes.includes(m))) bad('modes'); const old = (await c.query('SELECT * FROM multimodal.quote WHERE rfq_id = $1 AND org_id = $2 FOR UPDATE', [id, me.id])).rows[0]; if (old && !['active', 'withdrawn'].includes(old.status)) fail(422, 'invalid_transition', { status: old.status }); if (old && Number(b.revision) !== old.revision) fail(409, 'version_changed', { revision: old.revision });
    const q = old ? (await c.query(`UPDATE multimodal.quote SET revision = revision + 1, status = 'active', reason = NULL, updated_at = now() WHERE quote_id = $1 RETURNING quote_id, revision`, [old.quote_id])).rows[0] : (await c.query('INSERT INTO multimodal.quote (rfq_id, org_id) VALUES ($1, $2) RETURNING quote_id, revision', [id, me.id])).rows[0];
    const K = Object.keys(v); await c.query(`INSERT INTO multimodal.quote_revision (quote_id, revision, created_by, ${K.join(', ')}) VALUES ($1, $2, $3, ${K.map((_, i) => `$${i + 4}`).join(', ')})`, [q.quote_id, q.revision, me.actor, ...K.map((k) => (k === 'excluded' ? JSON.stringify(v[k]) : v[k]))]);
    await c.query('INSERT INTO multimodal.quote_line (quote_id, revision, seq, charge_code, label, payer, currency, qty, unit_price, amount) SELECT $1, $2, x.n, x.charge_code, x.label, x.payer, x.currency, x.qty, x.unit_price, x.amount FROM jsonb_to_recordset($3::jsonb) AS x(n int, charge_code text, label text, payer text, currency text, qty numeric, unit_price numeric, amount numeric)', [q.quote_id, q.revision, JSON.stringify(lines.map((l, i) => ({ ...l, n: i + 1 })))]);
    await c.query('UPDATE multimodal.rfq_invite SET declined_at = NULL, reason = NULL WHERE rfq_id = $1 AND org_id = $2', [id, me.id]); if (s.status === 'RFQ') await move(c, s, 'QUOTED', 'quoted', me.actor, { revision: q.revision }); else await evt(c, s, q.revision > 1 ? 'quote_revised' : 'quoted', me.actor, { detail: { revision: q.revision } });
    await WN.add(c, meTo(s), W(s.shipment_id), q.revision > 1 ? 'มีการแก้ข้อเสนอราคาขนส่ง' : 'ได้รับข้อเสนอราคาขนส่ง', s.shipment_no, `${LINK}#shipment/${s.shipment_id}`); return q.quote_id;
  }); return { ...(await rfqView(c, me, id)), again: x.again };
}
/** ถอนข้อเสนอ · ถ้าถูกเลือกแล้วแต่หาระวางไม่ได้ = งานกลับไปให้ผู้ขอเลือกรายอื่น */
async function withdraw(c, me, quoteId, b) {
  await worker(c, me); const q0 = isUuid(quoteId) ? (await c.query('SELECT q.*, r.shipment_id FROM multimodal.quote q JOIN multimodal.rfq r USING (rfq_id) WHERE q.quote_id = $1 AND q.org_id = $2', [quoteId, me.id])).rows[0] : null; if (!q0) fail(404, 'quote_not_found'); const s = (await c.query('SELECT * FROM multimodal.shipment WHERE shipment_id = $1 FOR UPDATE', [q0.shipment_id])).rows[0]; const q = (await c.query('SELECT * FROM multimodal.quote WHERE quote_id = $1 FOR UPDATE', [quoteId])).rows[0]; if (!['active', 'chosen'].includes(q.status) || (q.status === 'chosen' && s.status !== 'BOOKING_PENDING')) fail(422, 'invalid_transition', { status: q.status }); const why = text(b.reason, 'reason', 3, 300);
  await c.query(`UPDATE multimodal.quote SET status = 'withdrawn', reason = $2, updated_at = now() WHERE quote_id = $1`, [quoteId, why]); const won = q.status === 'chosen'; if (won) { await c.query(`UPDATE multimodal.quote SET status = 'active', reason = NULL, updated_at = now() WHERE rfq_id = $1 AND status = 'lost'`, [q.rfq_id]); await c.query(`UPDATE multimodal.rfq SET status = 'open' WHERE rfq_id = $1`, [q.rfq_id]); }
  const left = (await c.query(`SELECT 1 FROM multimodal.quote WHERE rfq_id = $1 AND status = 'active'`, [q.rfq_id])).rowCount; const to = left ? 'QUOTED' : 'RFQ'; if (won || s.status !== to) { await c.query('UPDATE multimodal.shipment SET chosen_quote_id = NULL, chosen = NULL, status = $2 WHERE shipment_id = $1', [s.shipment_id, to]); await evt(c, s, won ? 'chosen_withdrawn' : 'quote_withdrawn', me.actor, { to, detail: { reason: why } }); await c.query('UPDATE multimodal.shipment SET version = version + 1, updated_at = now() WHERE shipment_id = $1', [s.shipment_id]); } else await evt(c, s, 'quote_withdrawn', me.actor, { detail: { reason: why } });
  await WN.add(c, meTo(s), W(s.shipment_id), won ? 'Forwarder ที่เลือกไว้ทำงานนี้ไม่ได้' : 'Forwarder ถอนข้อเสนอ', `${s.shipment_no} · ${why}${won ? ' กรุณาเลือกรายอื่น' : ''}`, `${LINK}#shipment/${s.shipment_id}`); return rfqView(c, me, q.rfq_id);
}
async function declineRfq(c, me, id, b) { await worker(c, me); const r = await invited(c, me, id); if (!r.asking) fail(409, 'rfq_closed'); if ((await c.query(`SELECT 1 FROM multimodal.quote WHERE rfq_id = $1 AND org_id = $2 AND status = 'active'`, [id, me.id])).rowCount) fail(409, 'withdraw_first'); await c.query('UPDATE multimodal.rfq_invite SET declined_at = now(), reason = $3 WHERE rfq_id = $1 AND org_id = $2', [id, me.id, text(b.reason, 'reason', 0, 300)]); return rfqView(c, me, id); }

// ================================================================= เทียบราคาและเลือก
/** อัตราล่าสุดของแต่ละสกุล · old = เก่าเกินกำหนด ไม่ใช้แปลง */
async function rates(c) {
  const max = (await setting(c)).fx_max_days; const rows = (await c.query('SELECT DISTINCT ON (currency) currency, thb::float8 AS thb, source, as_of FROM multimodal.fx_rate WHERE as_of <= now() ORDER BY currency, as_of DESC, created_at DESC')).rows;
  return { max_days: max, map: new Map([['THB', { currency: 'THB', thb: 1, source: null, as_of: null, old: false }], ...rows.map((r) => [r.currency, { ...r, old: Date.now() - new Date(r.as_of).getTime() > max * 864e5 }])]) };
}
/** รวมหลายสกุลเป็นสกุลเดียว · lack = สกุลที่แปลงไม่ได้ (ยอดเป็น null ไม่เดา) */
function convert(totals, to, map) {
  const lack = []; let sum = 0; const target = map.get(to); if (!target || target.old) { const only = Object.keys(totals); return only.every((k) => k === to) ? { total: round(totals[to] || 0, to), lack: [] } : { total: null, lack: [to] }; }
  for (const [k, v] of Object.entries(totals)) { const r = map.get(k); if (k === to) sum += v; else if (!r || r.old) lack.push(k); else sum += v * r.thb / target.thb; } return { total: lack.length ? null : round(sum, to), lack };
}
async function compare(c, me, id, want) {
  const s = await mine(c, me, id); const cur = str(want).toUpperCase() || s.currency; if (!CURRENCIES.includes(cur)) bad('currency'); const r = await lastRfq(c, id); if (!r) return { currency: cur, rates: [], quotes: [] }; const { map, max_days: max } = await rates(c);
  const rows = (await c.query(`SELECT q.quote_id, q.org_id, q.status, o.org_name, ${REV} FROM multimodal.quote q JOIN identity.organization o USING (org_id) JOIN multimodal.quote_revision v ON v.quote_id = q.quote_id AND v.revision = q.revision WHERE q.rfq_id = $1 AND q.status IN ('active', 'chosen', 'lost') ORDER BY q.created_at`, [r.rfq_id])).rows; const ls = await linesOf(c, rows.map((q) => q.quote_id)); const used = new Set([cur]);
  const quotes = rows.map((q) => {
    const l = ls.filter((x) => x.quote_id === q.quote_id && x.revision === q.revision); l.forEach((x) => used.add(x.currency)); const own = totalsOf(l.filter((x) => x.payer === 'requester')); const all = totalsOf(l); const a = convert(own, cur, map); const z = convert(all, cur, map);
    return { ...q, selectable: q.status === 'active' && q.live && r.status === 'open', lines: l.map(pubLine), totals: all, my_totals: own, my_total: a.total, all_total: z.total, no_rate: [...new Set([...a.lack, ...z.lack])], excluded: q.excluded.map((e) => ({ ...e, name: CHARGE_TH[e.code] })), not_needed: q.not_needed.map((k) => CHARGE_TH[k]), tags: [] };
  });
  // ป้ายช่วยดู ไม่ใช่คำแนะนำ: คิดจากข้อเสนอที่ยังเลือกได้และแปลงสกุลเงินได้เท่านั้น
  const live = quotes.filter((q) => q.selectable); const tag = (list1, val, name) => { if (list1.length < 2) return; const best = Math.min(...list1.map(val)); const hit = list1.filter((q) => val(q) === best); if (hit.length < list1.length) hit.forEach((q) => q.tags.push(name)); };
  tag(live.filter((q) => q.my_total !== null), (q) => q.my_total, 'lowest'); tag(live, (q) => q.transit_max, 'fastest'); tag(live, (q) => q.excluded.length, 'most_complete');
  quotes.sort((a, z) => (z.status === 'chosen') - (a.status === 'chosen') || z.selectable - a.selectable || (a.my_total === null) - (z.my_total === null) || (a.my_total || 0) - (z.my_total || 0));
  return { currency: cur, fx_max_days: max, rates: [...used].filter((k) => k !== 'THB').map((k) => map.get(k) || { currency: k, thb: null }), quotes };
}
async function choose(c, me, quoteId, key, b) {
  const q0 = isUuid(quoteId) ? (await c.query('SELECT r.shipment_id FROM multimodal.quote q JOIN multimodal.rfq r USING (rfq_id) WHERE q.quote_id = $1', [quoteId])).rows[0] : null; if (!q0) fail(404, 'quote_not_found'); const s = await mine(c, me, q0.shipment_id, { lock: true }).catch(() => fail(404, 'quote_not_found'));
  const x = await once(c, me, key, { quoteId, ...b }, async () => {
    at(s, 'QUOTED'); const list1 = await compare(c, me, s.shipment_id, s.currency); const q = list1.quotes.find((k) => k.quote_id === quoteId); if (!q) fail(409, 'quote_not_selectable'); if (Number(b.revision) !== q.revision) fail(409, 'quote_changed', { revision: q.revision }); if (!q.live) fail(409, 'quote_expired'); if (!q.selectable) fail(409, 'quote_not_selectable'); if (!(await forwarderOf(c, q.org_id)).working) fail(409, 'forwarder_not_active');
    const seen = { quote_id: quoteId, revision: q.revision, forwarder: q.org_name, currency: list1.currency, totals: q.totals, my_totals: q.my_totals, my_total: q.my_total, excluded: q.excluded.map((e) => e.code), rates: list1.rates, at: new Date().toISOString() }; await c.query(`UPDATE multimodal.quote SET status = 'lost', reason = 'ผู้ขอเลือกรายอื่น', updated_at = now() WHERE rfq_id = (SELECT rfq_id FROM multimodal.quote WHERE quote_id = $1) AND status = 'active' AND quote_id <> $1`, [quoteId]); await c.query(`UPDATE multimodal.quote SET status = 'chosen', updated_at = now() WHERE quote_id = $1`, [quoteId]);
    const r = await lastRfq(c, s.shipment_id); await c.query(`UPDATE multimodal.rfq SET status = 'closed' WHERE rfq_id = $1`, [r.rfq_id]); await c.query('UPDATE multimodal.shipment SET chosen_quote_id = $2, chosen = $3 WHERE shipment_id = $1', [s.shipment_id, quoteId, JSON.stringify(seen)]); await move(c, s, 'BOOKING_PENDING', 'quote_chosen', me.actor, { forwarder: q.org_name, revision: q.revision });
    await WN.add(c, { org: q.org_id }, W(s.shipment_id), 'ข้อเสนอของท่านถูกเลือก', `${s.shipment_no} กรุณาติดต่อผู้ว่าจ้างและจองระวาง`, `${LINK}#rfq/${r.rfq_id}`); await tellBidders(c, r, 'ผู้ขอราคาเลือกรายอื่นแล้ว', s.shipment_no, q.org_id); return s.shipment_id;
  }); return { ...(await view(c, me, s.shipment_id)), again: x.again };
}

// ================================================================= ส่วนกลาง
const adminForwarder = async (c, org) => { const f = isUuid(org) ? await forwarderOf(c, org) : null; if (!f) fail(404, 'forwarder_not_found'); return { ...f, ...(await c.query('SELECT org_name, tax_id, kyb_status, region_code FROM identity.organization WHERE org_id = $1', [org])).rows[0], files: await fwFiles(c, org), events: (await c.query('SELECT action, detail, actor, created_at FROM multimodal.forwarder_event WHERE org_id = $1 ORDER BY event_id DESC LIMIT 40', [org])).rows }; };
async function overview(c) {
  const f = await rates(c); const claims = await require('./multimodalTrack').ready(c) ? await require('./multimodalSettle').claims(c) : null; return { ...(claims ? { claims } : {}), // eslint-disable-line global-require
    setting: await setting(c), lanes: await lanes(c, true), modes: MODES, docs: DOCS, currencies: CURRENCIES.filter((k) => k !== 'THB'), status: STATUS_TH, rates: [...f.map.values()].filter((r) => r.currency !== 'THB'), rate_history: (await c.query('SELECT currency, thb::float8 AS thb, source, as_of, created_by, created_at FROM multimodal.fx_rate ORDER BY created_at DESC LIMIT 40')).rows,
    access: (await c.query(`SELECT a.subject_type, a.subject_id, a.active, a.note, a.changed_at, COALESCE(o.org_name, p.full_name) AS name FROM multimodal.member_access a LEFT JOIN identity.organization o ON a.subject_type = 'organization' AND o.org_id = a.subject_id LEFT JOIN identity.farmer p ON a.subject_type = 'farmer' AND p.farmer_id = a.subject_id ORDER BY a.active DESC, a.changed_at DESC LIMIT 300`)).rows,
    forwarders: (await c.query(`SELECT f.org_id, o.org_name, f.status, (${ACTIVE_FW}) AS working, to_char(f.valid_until, 'YYYY-MM-DD') AS valid_until, f.submitted_at FROM multimodal.forwarder f JOIN identity.organization o USING (org_id) WHERE f.status <> 'draft' ORDER BY (f.status = 'pending') DESC, f.submitted_at DESC LIMIT 300`)).rows,
    shipments: (await c.query(`SELECT s.shipment_no, s.status, s.requester_name, s.requester_region, l.name AS lane, s.created_at, (SELECT count(*)::int FROM multimodal.quote q JOIN multimodal.rfq r USING (rfq_id) WHERE r.shipment_id = s.shipment_id AND q.status <> 'withdrawn') AS quotes, s.chosen->>'forwarder' AS forwarder FROM multimodal.shipment s JOIN multimodal.lane l USING (lane_id) ORDER BY s.created_at DESC LIMIT 100`)).rows };
}
async function saveSetting(c, b, actor) {
  const s = await setting(c); const v = (k) => (b[k] === undefined ? s[k] : b[k] === true); const extra = ['temp_gap_hours', 'close_days', 'fee_due_days'].filter((k) => k in s && b[k] !== undefined).map((k) => [k, num(b[k], k, { dp: 0, min: 1, max: k === 'temp_gap_hours' ? 72 : 60 })]); const aud = b.audience === undefined ? s.audience : str(b.audience); if (!['listed', 'all'].includes(aud)) bad('audience'); const isOpen = v('is_open'); if (isOpen && !(await c.query('SELECT 1 FROM multimodal.lane WHERE active')).rowCount) fail(409, 'lane_required');
  await c.query('UPDATE multimodal.setting SET is_open = $1, audience = $2, join_open = $3, need_docs = $4, fx_max_days = $5, updated_by = $6, updated_at = now() WHERE id = 1', [isOpen, aud, v('join_open'), b.need_docs === undefined ? s.need_docs : picks(b.need_docs, 'need_docs', Object.keys(DOCS), 1), b.fx_max_days === undefined ? s.fx_max_days : num(b.fx_max_days, 'fx_max_days', { min: 1, max: 60, dp: 0 }), actor]);
  for (const [k, n] of extra) await c.query(`UPDATE multimodal.setting SET ${k} = $1 WHERE id = 1`, [n]); return overview(c); // eslint-disable-line no-await-in-loop
}
async function saveLane(c, id, b, actor) {
  const from = str(b.origin_country).toUpperCase(); const to = str(b.dest_country).toUpperCase(); if (!isCountry(from)) bad('origin_country'); if (!isCountry(to)) bad('dest_country'); const v = [text(b.name, 'name', 3, 120), from, to, picks(b.modes, 'modes', Object.keys(MODES), 1), text(b.note, 'note', 0, 500), b.active === true];
  if (!id) await c.query('INSERT INTO multimodal.lane (name, origin_country, dest_country, modes, note, active, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [...v, actor]);
  else { const l = isUuid(id) ? (await c.query('SELECT * FROM multimodal.lane WHERE lane_id = $1 FOR UPDATE', [id])).rows[0] : null; if (!l) fail(404, 'lane_not_found'); if ((l.origin_country !== from || l.dest_country !== to) && (await c.query('SELECT 1 FROM multimodal.shipment WHERE lane_id = $1 LIMIT 1', [id])).rowCount) fail(409, 'lane_in_use'); await c.query('UPDATE multimodal.lane SET name = $2, origin_country = $3, dest_country = $4, modes = $5, note = $6, active = $7, updated_at = now() WHERE lane_id = $1', [id, ...v]); }
  return overview(c);
}
async function setAccess(c, b, actor) {
  const type = str(b.subject_type); if (!['farmer', 'organization'].includes(type)) bad('subject_type'); const ok = isUuid(b.subject_id) && (await c.query(type === 'farmer' ? 'SELECT 1 FROM identity.farmer WHERE farmer_id = $1' : 'SELECT 1 FROM identity.organization WHERE org_id = $1', [b.subject_id])).rowCount; if (!ok) fail(404, 'account_not_found');
  await c.query('INSERT INTO multimodal.member_access (subject_type, subject_id, active, note, changed_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (subject_type, subject_id) DO UPDATE SET active = EXCLUDED.active, note = EXCLUDED.note, changed_by = EXCLUDED.changed_by, changed_at = now()', [type, b.subject_id, b.active !== false, text(b.note, 'note', 0, 300), actor]); return overview(c);
}
async function findAccount(c, q) { const k = str(q); if (k.length < 2) return []; const like = `%${k.slice(0, 80).replace(/[\\%_]/g, '\\$&')}%`; return (await c.query(`(SELECT 'organization' AS subject_type, org_id AS subject_id, org_name AS name, tax_id AS ref FROM identity.organization WHERE org_name ILIKE $1 OR tax_id = $2 ORDER BY org_name LIMIT 10) UNION ALL (SELECT 'farmer', farmer_id, full_name, farmer_code FROM identity.farmer WHERE full_name ILIKE $1 OR farmer_code = $2 ORDER BY full_name LIMIT 10)`, [like, k])).rows; }
async function addRate(c, b, actor) {
  const cur = str(b.currency).toUpperCase(); if (cur === 'THB' || !CURRENCIES.includes(cur)) bad('currency'); const d = new Date(str(b.as_of)); if (!str(b.as_of) || Number.isNaN(d.getTime()) || d > new Date(Date.now() + 60e3) || d < new Date(Date.now() - 60 * 864e5)) bad('as_of');
  await c.query('INSERT INTO multimodal.fx_rate (currency, thb, source, as_of, created_by) VALUES ($1, $2, $3, $4, $5)', [cur, num(b.thb, 'thb', { above: true, max: 1e6, dp: 6 }), text(b.source, 'source', 2, 160), d, actor]); return overview(c);
}

module.exports = { canAsk, rates, openFile, FILES, CURRENCIES, WHOLE, once, evt, move, keepFile, itemsOf, MODES, CHARGES, STANDARD, STATUS_TH, isCountry, round, convert, ready, need, status, options, forwarder, saveForwarder, addForwarderFile, dropForwarderFile, readForwarderFile, submitForwarder, decide, create, save, list, view, addFile, dropFile, readFile, eligible, mine, ask, extend, reopen, cancel, inbox, rfqView, offer, withdraw, declineRfq, compare, choose, overview, adminForwarder, saveSetting, saveLane, setAccess, findAccount, addRate };
