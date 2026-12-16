/**
 * ศูนย์ต่อรอง (Rice Procurement SDS R1 — db/grant_rice_negotiation_n1.sql) — ฟังก์ชันล้วน (ไม่แตะฐานข้อมูล)
 *
 *   FIELDS                เรื่องที่ต่อรองได้
 *   readChanges(body)     ตรวจค่าที่เสนอ → { changes } หรือโยน NegotiationError
 *   currentTerms(o, r)    เงื่อนไขปัจจุบันของข้อเสนอขาย (ราคา/ปริมาณจากข้อเสนอ · ที่เหลือจาก negotiated_terms หรือค่าของรอบ)
 *   diffTerms(cur, ch)    เฉพาะค่าที่ต่างจากปัจจุบัน → { proposed, previous } (ไม่มีค่าที่ต่าง = no_change)
 *   checkMerged(cur, p)   เงื่อนไขหลังรวมต้องสมเหตุผล (ช่วงส่งมอบ)
 *   applyTerms(o, p)      ค่าที่ต้องเขียนกลับข้อเสนอขาย { unitPrice, maxQty, minQty, negotiatedTerms }
 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n) => Math.round(Number(n) * 100) / 100;

const FIELDS = ['unit_price', 'quantity', 'delivery_from', 'delivery_to', 'packaging', 'transport_terms', 'quality_terms'];
const TEXT_MAX = { packaging: 300, transport_terms: 500, quality_terms: 1000 };
/** เงื่อนไขที่เก็บใน negotiated_terms (ราคา/ปริมาณเก็บที่ข้อเสนอขายโดยตรง) */
const TERM_KEYS = ['delivery_from', 'delivery_to', 'packaging', 'transport_terms', 'quality_terms'];

class NegotiationError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}
const fail = (status, error, extra) => { throw new NegotiationError(status, error, extra); };

const dateStr = (d) => {
  if (!d) return null;
  if (d instanceof Date) return new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 10);
  return String(d).slice(0, 10);
};

function readChanges(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const unknown = Object.keys(b).find((k) => !FIELDS.includes(k));
  if (unknown) fail(400, 'invalid_change_field', { field: unknown });
  const out = {};
  if (b.unit_price !== undefined && b.unit_price !== null && b.unit_price !== '') {
    const v = Number(b.unit_price);
    if (!Number.isFinite(v) || v <= 0 || v > 1e9) fail(400, 'invalid_unit_price');
    out.unit_price = r2(v);
  }
  if (b.quantity !== undefined && b.quantity !== null && b.quantity !== '') {
    const v = Number(b.quantity);
    if (!Number.isFinite(v) || v <= 0 || v > 1e9) fail(400, 'invalid_quantity');
    out.quantity = r2(v);
  }
  ['delivery_from', 'delivery_to'].forEach((k) => {
    if (b[k] === undefined || b[k] === null || b[k] === '') return;
    const v = String(b[k]).trim();
    if (!DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) fail(400, 'invalid_delivery_date', { field: k });
    out[k] = v;
  });
  Object.keys(TEXT_MAX).forEach((k) => {
    if (b[k] === undefined || b[k] === null) return;
    const v = String(b[k]).trim();
    if (!v) return;
    if (v.length < 2 || v.length > TEXT_MAX[k]) fail(400, `invalid_${k}`, { max: TEXT_MAX[k] });
    out[k] = v;
  });
  return out;
}

function currentTerms(o, r) {
  const nt = o.negotiated_terms || {};
  return {
    unit_price: r2(o.unit_price),
    quantity: r2(o.max_qty),
    delivery_from: nt.delivery_from || dateStr(r.delivery_from),
    delivery_to: nt.delivery_to || dateStr(r.delivery_to),
    packaging: nt.packaging || r.packaging || null,
    transport_terms: nt.transport_terms || null,
    quality_terms: nt.quality_terms || null,
  };
}

function diffTerms(cur, changes) {
  const proposed = {};
  const previous = {};
  Object.keys(changes).forEach((k) => {
    const same = typeof changes[k] === 'number' ? Math.abs(Number(cur[k]) - changes[k]) < 1e-9 : cur[k] === changes[k];
    if (!same) { proposed[k] = changes[k]; previous[k] = cur[k] === undefined ? null : cur[k]; }
  });
  if (!Object.keys(proposed).length) fail(400, 'no_change');
  return { proposed, previous };
}

function checkMerged(cur, proposed, today) {
  const m = { ...cur, ...proposed };
  if (m.delivery_from && m.delivery_to && m.delivery_from > m.delivery_to) fail(400, 'invalid_delivery_window');
  if ((proposed.delivery_from && proposed.delivery_from < today) || (proposed.delivery_to && proposed.delivery_to < today)) {
    fail(400, 'delivery_date_in_past');
  }
  return m;
}

function applyTerms(o, proposed) {
  const maxQty = proposed.quantity !== undefined ? proposed.quantity : r2(o.max_qty);
  const nt = { ...(o.negotiated_terms || {}) };
  TERM_KEYS.forEach((k) => { if (proposed[k] !== undefined) nt[k] = proposed[k]; });
  return {
    unitPrice: proposed.unit_price !== undefined ? proposed.unit_price : r2(o.unit_price),
    maxQty,
    minQty: Math.min(r2(o.min_qty), maxQty),
    negotiatedTerms: nt,
  };
}

module.exports = { FIELDS, TERM_KEYS, NegotiationError, readChanges, currentTerms, diffTerms, checkMerged, applyTerms, dateStr, r2 };
