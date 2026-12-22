/**
 * หลักฐานรับ/ส่งสินค้าและไฟล์แนบ (ระบบขนส่งรวม ช่วง 5 — db/grant_logistics_backup_lg5.sql)
 *   party(c, kind, workId, subject)   บทบาทของผู้เปิดดูต่องาน — ไม่เกี่ยวข้อง = null (ผู้เรียกตอบ 403)
 *   saveFiles / saveProof             รูปและลายเซ็นแก้/ลบไม่ได้ · event_id ซ้ำ = คืนรายการเดิม
 *   link(fileId)                      ลิงก์ไฟล์มีลายเซ็น หมดอายุใน 15 นาที
 * ไฟล์: ตั้ง S3_* แล้ว = เก็บใน bucket · ยังไม่ตั้ง = เก็บในฐานข้อมูล (ดิสก์ของ Render ถูกล้างทุก deploy)
 */
const crypto = require('crypto');
const storage = require('./storage');
const TT = require('./tripTracking');
const { httpErr } = require('./fleetBooking');

const KINDS = ['transport_job', 'procurement_trip', 'group_buy_trip'];
const TTL_S = 15 * 60;
const MAX_FILES = 6;
const MAX_FILE = 1.5 * 1024 * 1024;   // มือถือย่อรูปก่อนส่ง
const secret = () => process.env.FILE_LINK_SECRET || process.env.JWT_SECRET;
const sign = (id, exp) => crypto.createHmac('sha256', String(secret())).update(`work-file:${id}:${exp}`).digest('base64url');
const link = (id, now = Date.now()) => { const e = Math.ceil(now / 1000 / 300) * 300 + TTL_S; return `/transport-network/files/${id}?e=${e}&s=${sign(id, e)}`; };
function checkLink(id, e, s) {
  const a = Buffer.from(sign(id, Number(e))); const b = Buffer.from(String(s || ''));
  return Number(e) * 1000 > Date.now() && a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** { role, org: ขอบเขตหลักฐานที่เห็น } · prior_carrier เห็นเฉพาะช่วงที่ตนรับผิดชอบ · ผู้ซื้อในเที่ยวรวมเห็นเฉพาะจุดส่งของตน */
async function party(c, kind, id, s) {
  if (!KINDS.includes(kind) || !/^[0-9a-f-]{36}$/i.test(String(id))) throw httpErr(404, 'work_not_found');
  const org = s.subjectType === 'organization' ? s.subjectId : null; const farmer = s.subjectType === 'farmer' ? s.subjectId : null;
  if (kind === 'transport_job') {
    const j = (await c.query('SELECT requester_org_id, requester_farmer_id, carrier_org_id FROM procurement.transport_job WHERE job_id = $1', [id])).rows[0];
    if (!j) throw httpErr(404, 'work_not_found');
    if (s.subjectType === 'platform') return { role: 'platform' };
    if ((org && j.requester_org_id === org) || (farmer && j.requester_farmer_id === farmer)) return { role: 'requester' };
    if (org && j.carrier_org_id === org) return { role: 'carrier', org };
    if (org && (await c.query(`SELECT 1 FROM logistics.work_leg WHERE work_kind = $1 AND work_id = $2 AND carrier_org_id = $3`, [kind, id, org])).rowCount) return { role: 'prior_carrier', org };
    // ศูนย์ที่งานนี้มาลงของ (ช่วง 6): เห็นเฉพาะจุดของตน
    const hub = org ? (await c.query('SELECT s.stop_id FROM logistics.work_stop s JOIN logistics.hub h ON h.hub_id = s.hub_id WHERE s.job_id = $1 AND h.owner_org_id = $2', [id, org])).rows.map((r) => r.stop_id) : [];
    return hub.length ? { role: 'buyer', stops: hub } : null;
  }
  if (kind === 'procurement_trip') {
    const x = await TT.loadTrip(c, id); if (!x) throw httpErr(404, 'work_not_found');
    if (s.subjectType === 'platform') return { role: 'platform' };
    const r = org ? TT.rolesOf(x, org) : {};
    return r.carrier ? { role: 'carrier', org } : r.shipper || r.buyer || r.supplier || r.dock ? { role: 'requester' } : null;
  }
  const t = (await c.query(
    `SELECT t.carrier_org_id, b.seller_org_id, g.initiator_org_id, g.lead_org_id FROM procurement.shipment_trip t JOIN procurement.transport_booking b ON b.booking_id = t.booking_id JOIN procurement.group_buy g ON g.group_buy_id = t.group_buy_id WHERE t.trip_id = $1`, [id],
  )).rows[0];
  if (!t) throw httpErr(404, 'work_not_found');
  if (s.subjectType === 'platform') return { role: 'platform' };
  if (org && t.carrier_org_id === org) return { role: 'carrier', org };
  if (org && [t.seller_org_id, t.initiator_org_id, t.lead_org_id].includes(org)) return { role: 'requester' };
  const stops = org ? (await c.query(`SELECT p.stop_id FROM procurement.shipment_stop p JOIN procurement.group_buy_delivery_note d ON d.delivery_note_id = p.delivery_note_id WHERE p.trip_id = $1 AND d.buyer_org_id = $2`, [id, org])).rows.map((r) => r.stop_id) : [];
  return stops.length ? { role: 'buyer', stops } : null;
}

const DATA_URL = /^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=\s]+)$/;
const MAGIC = { 'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8, 'image/png': (b) => b.subarray(0, 4).toString('hex') === '89504e47', 'image/webp': (b) => b.subarray(8, 12).toString() === 'WEBP', 'application/pdf': (b) => b.subarray(0, 4).toString() === '%PDF' };
/** [{ kind, data: dataURL }] → ตรวจแล้ว */
function readFiles(list, { pdf = false } = {}) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > MAX_FILES) throw httpErr(400, 'too_many_files', { max: MAX_FILES });
  return list.map((f) => {
    const m = DATA_URL.exec(String((f && f.data) || ''));
    if (!m || (m[1] === 'application/pdf' && !pdf)) throw httpErr(400, 'invalid_file');
    const buffer = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
    if (!buffer.length || !MAGIC[m[1]](buffer)) throw httpErr(400, 'invalid_file');
    if (buffer.length > MAX_FILE) throw httpErr(400, 'file_too_large', { max_mb: 1.5 });
    return { kind: m[1] === 'application/pdf' ? 'document' : f.kind === 'signature' ? 'signature' : 'photo', contentType: m[1], buffer };
  });
}
async function saveFiles(c, ownerKind, ownerId, files, by) {
  for (const f of files) {
    let path = null;
    // eslint-disable-next-line no-await-in-loop
    if (storage.driverName() === 's3') path = (await storage.saveFile(f.buffer, { originalFilename: `f.${f.contentType.split('/')[1]}`, contentType: f.contentType })).storagePath;
    // eslint-disable-next-line no-await-in-loop
    await c.query('INSERT INTO logistics.work_file (owner_kind, owner_id, kind, content_type, byte_size, sha256, storage_path, data, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [ownerKind, ownerId, f.kind, f.contentType, f.buffer.length, crypto.createHash('sha256').update(f.buffer).digest('hex'), path, path ? null : f.buffer, by]);
  }
}
async function readFile(c, id) {
  const f = (await c.query('SELECT content_type, storage_path, data FROM logistics.work_file WHERE file_id = $1', [id])).rows[0];
  if (!f) throw httpErr(404, 'file_not_found');
  return { contentType: f.content_type, buffer: f.data || await storage.readFile(f.storage_path) };
}
async function filesOf(c, ownerKind, ids) {
  const rows = ids.length ? (await c.query('SELECT file_id, owner_id, kind, content_type FROM logistics.work_file WHERE owner_kind = $1 AND owner_id = ANY($2::uuid[]) ORDER BY created_at, file_id', [ownerKind, ids])).rows : [];
  return (id) => rows.filter((f) => f.owner_id === id).map((f) => ({ kind: f.kind, content_type: f.content_type, url: link(f.file_id) }));
}

const text = (v, max) => { const t = String(v ?? '').trim(); if (t.length > max) throw httpErr(400, 'text_too_long'); return t || null; };
const qty = (v) => { if (v === undefined || v === null || v === '') return null; const x = Number(v); if (!(x >= 0 && x < 1e9)) throw httpErr(400, 'invalid_quantity'); return Math.round(x * 1000) / 1000; };
function readPoint(b) {
  if (b.lat === undefined || b.lat === null || b.lat === '') return { lat: null, lng: null, acc: null };
  const lat = Number(b.lat); const lng = Number(b.lng);
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180) || (lat === 0 && lng === 0)) throw httpErr(400, 'invalid_position');
  return { lat, lng, acc: b.accuracy_m >= 0 && b.accuracy_m !== null && b.accuracy_m !== '' ? Math.min(99999, Number(b.accuracy_m)) : null };
}
/** w = { kind, id, stop_id?, carrier_org_id, license_plate, driver_name } */
async function saveProof(c, w, b, { eventId, at, actor }) {
  const dup = (await c.query('SELECT proof_id FROM logistics.work_proof WHERE event_id = $1', [eventId])).rows[0];
  if (dup) return { proof_id: dup.proof_id, duplicate: true };
  if (!['pickup', 'delivery', 'handover'].includes(b.stage)) throw httpErr(400, 'invalid_stage');
  const files = readFiles(b.files); const p = readPoint(b);
  if (!files.length) throw httpErr(400, 'photo_or_signature_required');
  const id = (await c.query(
    `INSERT INTO logistics.work_proof (event_id, work_kind, work_id, stop_id, stage, person_name, qty_good, qty_damaged, qty_rejected, qty_missing, note, lat, lng, accuracy_m, carrier_org_id, license_plate, driver_name, recorded_by, recorded_at, job_stop_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) RETURNING proof_id`,
    [eventId, w.kind, w.id, w.kind === 'group_buy_trip' && b.stage === 'delivery' ? w.stop_id || null : null, b.stage, text(b.person_name, 120), qty(b.qty_good), qty(b.qty_damaged), qty(b.qty_rejected), qty(b.qty_missing), text(b.note, 500), p.lat, p.lng, p.acc,
      w.carrier_org_id, w.license_plate, w.driver_name, actor, at, w.kind === 'transport_job' ? w.stop_id || null : null],
  )).rows[0].proof_id;
  await saveFiles(c, 'proof', id, files, actor);
  return { proof_id: id, problem: ['qty_damaged', 'qty_rejected', 'qty_missing'].some((k) => qty(b[k]) > 0) };
}
const n = (v) => (v === null ? null : Number(v));
async function proofs(c, kind, id, who = {}) {
  const rows = (await c.query(
    `SELECT * FROM logistics.work_proof WHERE work_kind = $1 AND work_id = $2 AND ($3::uuid IS NULL OR carrier_org_id = $3) AND ($4::uuid[] IS NULL OR COALESCE(stop_id, job_stop_id) = ANY($4)) ORDER BY recorded_at`,
    [kind, id, who.role === 'prior_carrier' ? who.org : null, who.stops || null],
  )).rows;
  const f = await filesOf(c, 'proof', rows.map((r) => r.proof_id));
  return rows.map((r) => ({ proof_id: r.proof_id, stage: r.stage, stop_id: r.stop_id || r.job_stop_id, person_name: r.person_name, qty_good: n(r.qty_good), qty_damaged: n(r.qty_damaged), qty_rejected: n(r.qty_rejected), qty_missing: n(r.qty_missing),
    note: r.note, lat: n(r.lat), lng: n(r.lng), license_plate: r.license_plate, driver_name: r.driver_name, recorded_at: r.recorded_at, sent_late: r.created_at - r.recorded_at > 10 * 60e3, files: f(r.proof_id) }));
}

module.exports = { KINDS, party, link, checkLink, readFiles, saveFiles, readFile, filesOf, saveProof, proofs, readPoint, text };
