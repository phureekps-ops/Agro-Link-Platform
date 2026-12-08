/**
 * คุณภาพรายเที่ยวตามข้อกำหนดของผู้ซื้อ (F3 — db/grant_feed_procurement_f3.sql) — ตรวจ/คำนวณผลตรวจ
 *
 * ข้อกำหนดอยู่ใน sourcing_round.quality_requirements (ผู้ซื้อประกาศตั้งแต่เปิดความต้องการซื้อ ผู้ขายเห็นก่อนเสนอราคา):
 *   [{ key, name, unit, min, max, target, method, required, deduct_percent?, reject_deviation? }]
 *   deduct_percent     หักราคา % ต่อ 1 หน่วยที่ต่ำกว่า min / สูงกว่า max
 *   reject_deviation   ส่วนต่างจากเกณฑ์เกินค่านี้ = แนะนำปฏิเสธ
 * ใช้สูตรเดียวกับการตรวจรับของซื้อรวม (lib/groupBuyQuality.evaluate) · addEvent() เขียนประวัติลงฐานข้อมูล (นอกนั้นคำนวณล้วน)
 *
 * ข้อแนะนำ (ผู้ซื้อตัดสินเอง): accept = อยู่ในเกณฑ์ทุกค่า · conditional = หักตามสูตร หรือนอกเกณฑ์ในค่าที่ไม่มีสูตร (ผู้ซื้อกำหนด %) ·
 * reject = เกินเกณฑ์ปฏิเสธ · incomplete = ยังไม่ได้ตรวจค่าบังคับ
 */
const GQ = require('./groupBuyQuality');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const r4 = (n) => Math.round(Number(n) * 10000) / 10000;

class QualityError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new QualityError(status, error, extra); };

function evaluate(reqs, measured) {
  const spec = {
    price_adjustment: {},
    parameters: (Array.isArray(reqs) ? reqs : []).map((q) => ({
      key: q.key, name: q.name, unit: q.unit, min: q.min, max: q.max, required: q.required !== false,
      deduct_percent: q.deduct_percent ?? null, reject_deviation: q.reject_deviation ?? null,
    })),
  };
  // ค่าบังคับที่ไม่ได้ตรวจ (รวมค่าที่ไม่มีเกณฑ์) = ยังสรุปไม่ได้
  const missing = spec.parameters.filter((p) => p.required && (measured[p.key] === undefined || measured[p.key] === null)).map((p) => p.key);
  const ev = GQ.evaluate(spec, measured);
  let suggestion = 'accept';
  if (missing.length) suggestion = 'incomplete';
  else if (ev.lines.some((l) => l.status === 'reject')) suggestion = 'reject';
  else if (ev.lines.some((l) => l.status === 'negotiate' || l.status === 'deduct')) suggestion = 'conditional';
  return {
    lines: ev.lines.map((l) => ({ key: l.key, name: l.name, unit: l.unit, value: l.value, min: l.min, max: l.max, deviation: l.deviation, deduct: l.deduct, status: l.status })),
    quality_class: ev.lines.some((l) => l.value !== null) ? ev.quality_class : null,
    deduction_percent: r4(Math.min(99.99, ev.deduction_percent)),
    suggestion,
    missing,
  };
}

const fileIds = (v) => {
  const a = Array.isArray(v) ? [...new Set(v.map(String))] : [];
  if (a.length > 8 || !a.every((f) => UUID_RE.test(f))) fail(400, 'invalid_files');
  return a;
};
const when = (v, error) => {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime()) || d.getTime() > Date.now() + 5 * 60e3) fail(400, error);
  return d;
};

/** ผลตรวจ: { sample_id, lot_ref?, measured: { KEY: number }, inspector_name, lab_name?, sampled_at?, tested_at?, note?, photo_file_ids?, lab_report_file_ids? } */
function readInspection(b, reqs) {
  const keys = new Set((reqs || []).map((q) => q.key));
  const v = {
    sampleId: str(b.sample_id), lotRef: str(b.lot_ref) || null, name: str(b.inspector_name), lab: str(b.lab_name) || null,
    note: str(b.note) || null, measured: {},
  };
  if (!v.sampleId || v.sampleId.length > 60) fail(400, 'sample_id_required');
  if (v.lotRef && v.lotRef.length > 80) fail(400, 'invalid_lot_ref');
  if (v.name.length < 2 || v.name.length > 200) fail(400, 'inspector_name_required');
  if (v.lab && v.lab.length > 200) fail(400, 'invalid_lab_name');
  if (v.note && v.note.length > 500) fail(400, 'invalid_note');
  const m = b.measured && typeof b.measured === 'object' && !Array.isArray(b.measured) ? b.measured : null;
  if (!m) fail(400, 'measurement_required');
  for (const [k, raw] of Object.entries(m)) {
    if (raw === null || raw === undefined || raw === '') continue; // eslint-disable-line no-continue
    if (!keys.has(k)) fail(400, 'invalid_measurement', { key: k });
    const n = Number(raw);
    if (!Number.isFinite(n) || Math.abs(n) > 1e9) fail(400, 'invalid_measurement', { key: k });
    v.measured[k] = n;
  }
  if (!Object.keys(v.measured).length) fail(400, 'measurement_required');
  v.testedAt = when(b.tested_at, 'invalid_tested_at') || new Date();
  v.sampledAt = when(b.sampled_at, 'invalid_sampled_at');
  if (v.sampledAt && v.sampledAt > v.testedAt) fail(400, 'invalid_sampled_at');
  v.photos = fileIds(b.photo_file_ids);
  v.labFiles = fileIds(b.lab_report_file_ids);
  return v;
}

/** ตรวจสูตรหัก/ปฏิเสธในข้อกำหนดที่ผู้ซื้อส่งมา (ต้องมีเกณฑ์ min หรือ max ก่อน) */
function readDeductionRule(q, key, min, max) {
  const num = (x) => (x === undefined || x === null || x === '' ? null : Number(x));
  const per = num(q.deduct_percent);
  const rej = num(q.reject_deviation);
  if (per !== null && (!Number.isFinite(per) || per <= 0 || per > 100)) fail(400, 'invalid_deduct_percent', { key });
  if (rej !== null && (!Number.isFinite(rej) || rej < 0)) fail(400, 'invalid_reject_deviation', { key });
  if ((per !== null || rej !== null) && min === null && max === null) fail(400, 'deduction_requires_range', { key });
  return { deduct_percent: per, reject_deviation: rej };
}

module.exports = { evaluate, readInspection, readDeductionRule, QualityError };

/** ประวัติการตรวจ/อนุมัติรายเที่ยว (เพิ่มอย่างเดียว) */
async function addEvent(c, deliveryId, kind, { orgId = null, name = null, detail = {} } = {}) {
  await c.query(
    `INSERT INTO procurement.delivery_quality_event (delivery_id, kind, actor_org_id, actor_name, detail) VALUES ($1, $2, $3, $4, $5)`,
    [deliveryId, kind, orgId, name ? String(name).slice(0, 200) : null, JSON.stringify(detail || {})],
  );
}
module.exports.addEvent = addEvent;
