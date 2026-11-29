/**
 * ติดตามตำแหน่ง (GPS) และอุณหภูมิระหว่างขนส่ง — db/grant_logistics_tracking.sql
 *
 *   ตรวจค่าที่รับเข้า (พิกัด อุณหภูมิ เวลา) · อ่านไฟล์ CSV จาก data logger · สรุปเที่ยว
 *   (ระยะทาง ตำแหน่งล่าสุด ช่วงอุณหภูมิ เวลาที่อยู่นอกเกณฑ์ ช่วงที่ไม่มีข้อมูล) · บันทึกและเปิดข้อยกเว้นอุณหภูมิอัตโนมัติ
 *
 * ฟังก์ชันที่รับ client ต้องถูกเรียกหลังจากผู้เรียกตรวจสิทธิ์ต่อเที่ยวนั้นแล้ว (route layer คือขอบเขตความปลอดภัย)
 */
const crypto = require('crypto');

const KEY_RE = /^lk_[0-9a-f]{48}$/;
const GAP_MIN = 30;            // ช่องว่างระหว่างค่าที่วัดเกินนี้ = ช่วงไม่มีข้อมูล ไม่นับเป็นเวลานอกเกณฑ์
const LIVE_FUTURE_MS = 5 * 60000;
const FILE_MARGIN_MS = 6 * 3600000; // ไฟล์ logger มักเริ่มบันทึกก่อนขึ้นรถ — รับค่าได้ก่อน/หลังเที่ยว 6 ชั่วโมง
const MAX_TRACK_POINTS = 400;
const SYSTEM_ACTOR = 'ระบบ AgroLink';

const bad = (code, extra) => Object.assign(new Error(code), { status: 400, code, extra });
const conflict = (code, extra) => Object.assign(new Error(code), { status: 409, code, extra });

const newKey = () => `lk_${crypto.randomBytes(24).toString('hex')}`;
const hashKey = (k) => crypto.createHash('sha256').update(k).digest('hex');
const isKey = (k) => typeof k === 'string' && KEY_RE.test(k);

function num(v, { min, max } = {}) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return NaN;
  if ((min !== undefined && n < min) || (max !== undefined && n > max)) return NaN;
  return n;
}

function when(v, now = Date.now()) {
  if (v === undefined || v === null || v === '') return new Date(now);
  const t = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  if (!Number.isFinite(t)) return null;
  return new Date(t);
}

/** { lat, lng, accuracy_m?, speed_kmh?, recorded_at? } → แถวที่ตรวจแล้ว หรือ throw */
function cleanPosition(p, now = Date.now()) {
  const lat = num(p && p.lat, { min: -90, max: 90 });
  const lng = num(p && p.lng, { min: -180, max: 180 });
  if (lat === null || lng === null || Number.isNaN(lat) || Number.isNaN(lng)) throw bad('invalid_position');
  if (lat === 0 && lng === 0) throw bad('invalid_position');
  const acc = num(p.accuracy_m, { min: 0, max: 100000 });
  const spd = num(p.speed_kmh, { min: 0, max: 300 });
  if (Number.isNaN(acc) || Number.isNaN(spd)) throw bad('invalid_position');
  const at = when(p.recorded_at, now);
  if (!at) throw bad('invalid_recorded_at');
  if (at.getTime() > now + LIVE_FUTURE_MS) throw bad('recorded_at_in_future');
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, accuracy_m: acc, speed_kmh: spd, at };
}

function cleanTemp(t, now = Date.now()) {
  const v = num(t && t.temp_c, { min: -60, max: 80 });
  if (v === null || Number.isNaN(v)) throw bad('invalid_temperature');
  const at = when(t.recorded_at, now);
  if (!at) throw bad('invalid_recorded_at');
  if (at.getTime() > now + LIVE_FUTURE_MS) throw bad('recorded_at_in_future');
  return { temp_c: Math.round(v * 100) / 100, at };
}

// ---------------------------------------------------------------------- CSV
const TIME_HEAD = /^(time|timestamp|date ?time|datetime|recorded_at|date|เวลา|วันเวลา|วันที่)/i;
const TEMP_HEAD = /(temp|°c|celsius|อุณหภูมิ)/i;

function splitCsvLine(line, sep) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true; else if (ch === sep) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** dd/mm/yyyy hh:mm(:ss) (ค.ศ. หรือ พ.ศ.) หรือ ISO — ไม่มีเขตเวลา = เวลาไทย (+07:00) */
function parseLoggerTime(s) {
  const v = String(s || '').trim();
  if (!v) return null;
  let m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    let y = Number(m[3]); if (y > 2400) y -= 543;
    const iso = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}T${m[4].padStart(2, '0')}:${m[5]}:${m[6] || '00'}+07:00`;
    const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t) : null;
  }
  m = v.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/);
  if (m) {
    let y = Number(m[1]); if (y > 2400) y -= 543;
    const tz = m[8] ? (m[8] === 'Z' ? 'Z' : m[8].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')) : '+07:00';
    const t = Date.parse(`${y}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}${m[7] || ''}${tz}`);
    return Number.isFinite(t) ? new Date(t) : null;
  }
  if (/^\d{10,13}$/.test(v)) { const n = Number(v); return new Date(n < 1e12 ? n * 1000 : n); }
  return null;
}

/** อ่าน CSV จาก data logger: หาคอลัมน์เวลา/อุณหภูมิจากหัวตาราง (ไม่มีหัว = คอลัมน์ 1 เวลา คอลัมน์ 2 อุณหภูมิ) */
function parseLoggerCsv(text, { maxRows = 20000 } = {}) {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) throw bad('empty_file');
  const sep = [',', ';', '\t'].map((s) => [s, (lines[0].match(new RegExp(s === '\t' ? '\t' : `\\${s}`, 'g')) || []).length]).sort((a, b) => b[1] - a[1])[0][0];
  let head = splitCsvLine(lines[0], sep);
  let ti = head.findIndex((x) => TIME_HEAD.test(x));
  let vi = head.findIndex((x) => TEMP_HEAD.test(x));
  let start = 1;
  if (ti < 0 || vi < 0) {
    if (parseLoggerTime(head[0]) && Number.isFinite(Number(head[1]))) { ti = 0; vi = 1; start = 0; head = null; } else throw bad('csv_columns_not_found', { hint: 'ต้องมีคอลัมน์เวลา และคอลัมน์อุณหภูมิ (°C)' });
  }
  const rows = []; let skipped = 0;
  const body = lines.slice(start);
  if (body.length > maxRows) throw bad('too_many_rows', { max: maxRows });
  for (const line of body) {
    const cols = splitCsvLine(line, sep);
    const at = parseLoggerTime(cols[ti]);
    const t = num(String(cols[vi] || '').replace(',', '.'), { min: -60, max: 80 });
    if (!at || t === null || Number.isNaN(t)) { skipped += 1; continue; }
    rows.push({ at, temp_c: Math.round(t * 100) / 100 });
  }
  return { rows, skipped, total: body.length, columns: head ? { time: head[ti], temp: head[vi] } : null };
}

// ---------------------------------------------------------------------- สรุป
const RAD = Math.PI / 180;
function haversineKm(a, b) {
  const dLat = (b.lat - a.lat) * RAD; const dLng = (b.lng - a.lng) * RAD;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(s));
}

function downsample(arr, max) {
  if (arr.length <= max) return arr;
  const step = (arr.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => arr[Math.round(i * step)]);
}

/** positions/temps: แถวเรียงตามเวลา · window: { from, to } · range: { min, max } (null ได้) */
function summarize({ positions = [], temps = [], window = {}, range = {} } = {}) {
  const from = window.from ? new Date(window.from).getTime() : -Infinity;
  const to = window.to ? new Date(window.to).getTime() : Infinity;
  const inWin = (r) => { const t = new Date(r.recorded_at).getTime(); return t >= from && t <= to; };

  const pos = positions.map((p) => ({ lat: Number(p.lat), lng: Number(p.lng), at: new Date(p.recorded_at), acc: p.accuracy_m == null ? null : Number(p.accuracy_m), speed: p.speed_kmh == null ? null : Number(p.speed_kmh), source: p.source }));
  let km = 0; let prev = null;
  for (const p of pos) {
    if (p.acc !== null && p.acc > 200) continue;
    if (prev) {
      const d = haversineKm(prev, p); const hrs = (p.at - prev.at) / 3600000;
      if (hrs > 0 && d / hrs > 200) continue; // จุดกระโดด (เร็วเกิน 200 กม./ชม.) = จุดผิดพลาด ไม่นับและไม่ใช้เป็นจุดอ้างอิง
      km += d;
    }
    prev = p;
  }
  const last = pos.length ? pos[pos.length - 1] : null;

  const tw = temps.filter(inWin).map((t) => ({ at: new Date(t.recorded_at), v: Number(t.temp_c), source: t.source }));
  const min = range.min == null ? null : Number(range.min);
  const max = range.max == null ? null : Number(range.max);
  const out = (v) => (min !== null && v < min) || (max !== null && v > max);
  let outMin = 0; let gaps = 0; let coveredMin = 0;
  const excursions = []; let cur = null;
  for (let i = 0; i < tw.length; i += 1) {
    const r = tw[i]; const next = tw[i + 1];
    const dt = next ? (next.at - r.at) / 60000 : 0;
    const counted = next && dt <= GAP_MIN ? dt : 0;
    if (next && dt > GAP_MIN) gaps += 1;
    coveredMin += counted;
    if (out(r.v)) {
      outMin += counted;
      if (!cur) { cur = { from: r.at, to: r.at, peak: r.v, kind: max !== null && r.v > max ? 'high' : 'low', readings: 0 }; excursions.push(cur); }
      cur.to = next && dt <= GAP_MIN ? next.at : r.at; cur.readings += 1;
      if ((cur.kind === 'high' && r.v > cur.peak) || (cur.kind === 'low' && r.v < cur.peak)) cur.peak = r.v;
    } else cur = null;
  }
  const vals = tw.map((t) => t.v);
  const hasRange = min !== null || max !== null;
  let verdict = 'no_data';
  if (vals.length) verdict = !hasRange ? 'no_range' : (excursions.length ? 'excursion' : 'ok');
  const r2 = (x) => Math.round(x * 100) / 100;
  return {
    gps: {
      points: pos.length,
      distance_km: Math.round(km * 10) / 10,
      last: last ? { lat: last.lat, lng: last.lng, at: last.at, speed_kmh: last.speed, source: last.source } : null,
      sources: [...new Set(pos.map((p) => p.source))],
    },
    temperature: {
      readings: vals.length,
      min: vals.length ? r2(Math.min(...vals)) : null,
      max: vals.length ? r2(Math.max(...vals)) : null,
      avg: vals.length ? r2(vals.reduce((a, b) => a + b, 0) / vals.length) : null,
      first_at: tw.length ? tw[0].at : null,
      last_at: tw.length ? tw[tw.length - 1].at : null,
      range: hasRange ? { min, max } : null,
      minutes_out_of_range: Math.round(outMin),
      minutes_covered: Math.round(coveredMin),
      data_gaps: gaps,
      excursions: excursions.map((e) => ({ ...e, minutes: Math.round((e.to - e.from) / 60000) })),
      sources: [...new Set(tw.map((t) => t.source))],
      verdict,
    },
  };
}

// ---------------------------------------------------------------------- บันทึก
async function shipmentWindow(c, shipmentId) {
  return (await c.query(
    `SELECT shipment_id, org_id, status, dispatched_at, delivered_at, temp_min_c, temp_max_c FROM logistics.shipment WHERE shipment_id = $1`,
    [shipmentId],
  )).rows[0] || null;
}

async function insertPositions(c, s, list, { source, deviceId = null, by = null }) {
  let n = 0;
  for (const p of list) {
    const r = await c.query(
      `INSERT INTO logistics.position (shipment_id, recorded_at, lat, lng, accuracy_m, speed_kmh, source, device_id, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
      [s.shipment_id, p.at, p.lat, p.lng, p.accuracy_m, p.speed_kmh, source, deviceId, by],
    );
    n += r.rowCount;
  }
  return n;
}

/** บันทึกอุณหภูมิแล้วเปิดข้อยกเว้นถ้ามีค่านอกเกณฑ์ระหว่างเดินทาง (ไม่ซ้ำถ้ายังมีเรื่องอุณหภูมิค้างอยู่) */
async function insertTemps(c, s, list, { source, deviceId = null, uploadId = null, by = null, note = null, deviceName = null }) {
  let n = 0;
  for (const t of list) {
    const r = await c.query(
      `INSERT INTO logistics.temperature_reading (shipment_id, recorded_at, temp_c, source, device_id, upload_id, recorded_by, note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
      [s.shipment_id, t.at, t.temp_c, source, deviceId, uploadId, by, note],
    );
    n += r.rowCount;
  }
  const exception = await checkExcursion(c, s, list, { source, deviceName });
  return { inserted: n, exception };
}

async function checkExcursion(c, s, list, { source, deviceName }) {
  const min = s.temp_min_c == null ? null : Number(s.temp_min_c);
  const max = s.temp_max_c == null ? null : Number(s.temp_max_c);
  if ((min === null && max === null) || !s.dispatched_at || !['InTransit', 'Delivered'].includes(s.status)) return null;
  const from = new Date(s.dispatched_at).getTime();
  const to = s.delivered_at ? new Date(s.delivered_at).getTime() : Infinity;
  const dev = (v) => (max !== null && v > max ? v - max : (min !== null && v < min ? min - v : 0));
  const hit = list.filter((t) => t.at.getTime() >= from && t.at.getTime() <= to && dev(t.temp_c) > 0)
    .sort((a, b) => dev(b.temp_c) - dev(a.temp_c))[0];
  if (!hit) return null;
  const open = await c.query(`SELECT 1 FROM logistics.shipment_exception WHERE shipment_id = $1 AND exception_type = 'Temperature' AND NOT resolved`, [s.shipment_id]);
  if (open.rows.length) return null;
  const rangeTxt = min !== null && max !== null ? `${min}–${max}°C` : (min !== null ? `ไม่ต่ำกว่า ${min}°C` : `ไม่เกิน ${max}°C`);
  const src = { device: `อุปกรณ์${deviceName ? ` ${deviceName}` : ''}`, manual: 'ค่าที่กรอก', file: 'ไฟล์ data logger' }[source] || source;
  const at = hit.at.toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short' });
  const { rows } = await c.query('SELECT logistics.report_exception($1, $2, $3, $4) AS exception_id', [
    s.shipment_id, 'Temperature', `อุณหภูมิ ${hit.temp_c}°C นอกเกณฑ์ ${rangeTxt} เมื่อ ${at} (ที่มา: ${src})`, SYSTEM_ACTOR,
  ]);
  return rows[0].exception_id;
}

/** ข้อมูลหน้าติดตาม: สรุป + เส้นทาง (ย่อจุด) + อุณหภูมิ + อุปกรณ์ + ไฟล์ */
async function loadTracking(c, shipmentId) {
  const s = await shipmentWindow(c, shipmentId);
  if (!s) return null;
  const positions = (await c.query(
    `SELECT recorded_at, lat, lng, accuracy_m, speed_kmh, source FROM logistics.position WHERE shipment_id = $1 ORDER BY recorded_at`, [shipmentId],
  )).rows;
  const temps = (await c.query(
    `SELECT recorded_at, temp_c, source, recorded_by, note FROM logistics.temperature_reading WHERE shipment_id = $1 ORDER BY recorded_at`, [shipmentId],
  )).rows;
  const devices = (await c.query(
    `SELECT d.device_id, d.name, d.device_kind, d.serial_no, d.last_seen_at, d.owner_org_id, sd.attached_by, sd.attached_at, sd.detached_at
       FROM logistics.shipment_device sd JOIN logistics.tracking_device d ON d.device_id = sd.device_id
      WHERE sd.shipment_id = $1 ORDER BY sd.attached_at`, [shipmentId],
  )).rows;
  const uploads = (await c.query(
    `SELECT upload_id, file_name, row_count, accepted_count, skipped_count, uploaded_by, uploaded_at FROM logistics.temperature_upload WHERE shipment_id = $1 ORDER BY uploaded_at DESC`, [shipmentId],
  )).rows;
  const window = { from: s.dispatched_at, to: s.delivered_at };
  const summary = summarize({ positions, temps, window: s.dispatched_at ? window : {}, range: { min: s.temp_min_c, max: s.temp_max_c } });
  return {
    shipment: { shipment_id: s.shipment_id, status: s.status, dispatched_at: s.dispatched_at, delivered_at: s.delivered_at, temp_min_c: s.temp_min_c, temp_max_c: s.temp_max_c },
    summary,
    track: downsample(positions.map((p) => [Number(p.lat), Number(p.lng), p.recorded_at]), MAX_TRACK_POINTS),
    temperatures: downsample(temps.map((t) => [t.recorded_at, Number(t.temp_c), t.source]), 1500),
    manual_temperatures: temps.filter((t) => t.source === 'manual').slice(-20).reverse(),
    devices,
    uploads,
  };
}

module.exports = {
  KEY_RE, GAP_MIN, FILE_MARGIN_MS, SYSTEM_ACTOR,
  bad, conflict, newKey, hashKey, isKey, num, cleanPosition, cleanTemp,
  splitCsvLine, parseLoggerTime, parseLoggerCsv, haversineKm, downsample, summarize,
  shipmentWindow, insertPositions, insertTemps, checkExcursion, loadTracking,
};
