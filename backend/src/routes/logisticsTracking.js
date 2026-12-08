/**
 * ติดตามตำแหน่ง (GPS) และอุณหภูมิระหว่างขนส่ง — db/grant_logistics_tracking.sql · lib/logisticsTracking.js
 *
 *   tracking('coop')    ติดใต้ /coop/logistics      สหกรณ์เจ้าของเที่ยว (shipment.org_id)
 *   tracking('carrier') ติดใต้ /logistics           บริษัทขนส่งที่ผูกกับผู้ขนส่งของเที่ยว (carrier.linked_org_id)
 *     GET  /shipments/:id/tracking                       สรุป + เส้นทาง + อุณหภูมิ + อุปกรณ์ + ไฟล์
 *     POST /shipments/:id/positions                      มือถือคนขับส่งตำแหน่ง (เดี่ยว หรือ { positions: [...] } ≤ 200)
 *     POST /shipments/:id/temperatures                   กรอกอุณหภูมิที่อ่านได้
 *     POST /shipments/:id/temperatures/upload            ไฟล์ CSV จาก data logger { file_name, csv, uploaded_by }
 *     POST /shipments/:id/cold-chain                     (สหกรณ์เท่านั้น) ตั้งช่วงอุณหภูมิที่ต้องรักษาไว้
 *     POST /shipments/:id/devices · /devices/:did/detach ผูก/ถอดอุปกรณ์ขององค์กรตนกับเที่ยว
 *     GET/POST /tracking-devices · /:did/rotate-key · /:did/deactivate   ทะเบียนอุปกรณ์ขององค์กร (รหัสแสดงครั้งเดียว)
 *
 *   iot  ติดที่ /logistics-iot  — อุปกรณ์ไม่มี JWT ใช้ header X-Device-Key
 *     POST /readings   { lat?, lng?, speed_kmh?, accuracy_m?, temp_c?, recorded_at? } หรือ { readings: [...] } ≤ 500
 */
const express = require('express');
const crypto = require('crypto');
const { withSessionContext, withServiceRole, logAccess } = require('../db/pool');
const T = require('../lib/logisticsTracking');
const TT = require('../lib/tripTracking');

const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const notFound = (code) => Object.assign(new Error(code), { status: 404, code });
const text = (v, max) => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null);
const KINDS = ['gps', 'temperature', 'gps_temperature'];
const MAX_CSV_BYTES = 2 * 1024 * 1024;

function send(res, err, next) {
  if (err && err.status) return res.status(err.status).json({ error: err.code, ...(err.extra || {}) });
  return next(err);
}

function tracking(scope) {
  const r = express.Router();
  const orgOf = (req) => req.subject.subjectId;
  const run = (fn) => async (req, res, next) => {
    try {
      const out = await withSessionContext('organization', orgOf(req), (c) => fn(c, req, res));
      if (!res.headersSent) res.status(out && out.$status ? out.$status : 200).json(out && out.$status ? out.body : out);
    } catch (err) { send(res, err, next); }
  };
  const created = (body) => ({ $status: 201, body });

  async function shipment(c, req) {
    const id = req.params.id;
    if (!isUuid(id)) throw notFound('shipment_not_found');
    const sql = scope === 'coop'
      ? 'SELECT s.shipment_id FROM logistics.shipment s WHERE s.shipment_id = $1 AND s.org_id = $2'
      : 'SELECT s.shipment_id FROM logistics.shipment s JOIN logistics.carrier ca ON ca.carrier_id = s.carrier_id WHERE s.shipment_id = $1 AND ca.linked_org_id = $2';
    if (!(await c.query(sql, [id, orgOf(req)])).rows.length) throw notFound('shipment_not_found');
    return T.shipmentWindow(c, id);
  }

  async function ownDevice(c, req, id) {
    if (!isUuid(id)) throw notFound('device_not_found');
    const d = (await c.query('SELECT * FROM logistics.tracking_device WHERE device_id = $1 AND owner_org_id = $2', [id, orgOf(req)])).rows[0];
    if (!d) throw notFound('device_not_found');
    return d;
  }

  // ---------------------------------------------------------------- ดูข้อมูลติดตาม
  r.get('/shipments/:id/tracking', run(async (c, req) => {
    await shipment(c, req);
    const out = await T.loadTracking(c, req.params.id);
    const mine = (await c.query('SELECT device_id, name, device_kind, serial_no, active, last_seen_at FROM logistics.tracking_device WHERE owner_org_id = $1 AND active ORDER BY name', [orgOf(req)])).rows;
    const busy = new Set((await c.query('SELECT device_id FROM logistics.shipment_device WHERE detached_at IS NULL AND device_id = ANY($1)', [mine.map((d) => d.device_id)])).rows.map((x) => x.device_id));
    await logAccess(c, 'read', 'logistics.position', req.params.id);
    return { ...out, my_devices: mine.map((d) => ({ ...d, in_use: busy.has(d.device_id) })), scope };
  }));

  // ---------------------------------------------------------------- ตำแหน่งจากมือถือคนขับ
  r.post('/shipments/:id/positions', run(async (c, req) => {
    const s = await shipment(c, req);
    if (s.status !== 'InTransit') throw T.conflict('shipment_not_in_transit', { status: s.status });
    const b = req.body || {};
    const list = Array.isArray(b.positions) ? b.positions : [b];
    if (!list.length || list.length > 200) throw T.bad('invalid_positions_count', { max: 200 });
    const now = Date.now();
    const from = new Date(s.dispatched_at).getTime() - 10 * 60000;
    const rows = list.map((p) => T.cleanPosition(p, now)).filter((p) => p.at.getTime() >= from);
    const inserted = await T.insertPositions(c, s, rows, { source: 'driver_app', by: text(b.recorded_by, 120) });
    return created({ accepted: inserted, skipped: list.length - inserted });
  }));

  // ---------------------------------------------------------------- กรอกอุณหภูมิ
  r.post('/shipments/:id/temperatures', run(async (c, req) => {
    const s = await shipment(c, req);
    if (!['InTransit', 'Delivered'].includes(s.status)) throw T.conflict('shipment_not_dispatched', { status: s.status });
    const b = req.body || {};
    const by = text(b.recorded_by, 120);
    if (!by) throw T.bad('missing_required_fields', { required: ['temp_c', 'recorded_by'] });
    const t = T.cleanTemp(b);
    const lo = new Date(s.dispatched_at).getTime() - T.FILE_MARGIN_MS;
    const hi = (s.delivered_at ? new Date(s.delivered_at).getTime() : Date.now()) + T.FILE_MARGIN_MS;
    if (t.at.getTime() < lo || t.at.getTime() > hi) throw T.bad('recorded_at_outside_shipment');
    const out = await T.insertTemps(c, s, [t], { source: 'manual', by, note: text(b.note, 300) });
    await logAccess(c, 'write', 'logistics.temperature_reading', s.shipment_id);
    return created({ accepted: out.inserted, exception_id: out.exception });
  }));

  // ---------------------------------------------------------------- อัปโหลดไฟล์ data logger
  r.post('/shipments/:id/temperatures/upload', run(async (c, req) => {
    const s = await shipment(c, req);
    if (!['InTransit', 'Delivered'].includes(s.status)) throw T.conflict('shipment_not_dispatched', { status: s.status });
    const b = req.body || {};
    const by = text(b.uploaded_by, 120);
    if (!by || typeof b.csv !== 'string' || !b.csv.trim()) throw T.bad('missing_required_fields', { required: ['csv', 'uploaded_by'] });
    if (Buffer.byteLength(b.csv, 'utf8') > MAX_CSV_BYTES) throw T.bad('file_too_large', { max_bytes: MAX_CSV_BYTES });
    const sha = crypto.createHash('sha256').update(b.csv).digest('hex');
    if ((await c.query('SELECT 1 FROM logistics.temperature_upload WHERE shipment_id = $1 AND file_sha256 = $2', [s.shipment_id, sha])).rows.length) {
      throw T.conflict('duplicate_file');
    }
    const parsed = T.parseLoggerCsv(b.csv);
    const lo = new Date(s.dispatched_at).getTime() - T.FILE_MARGIN_MS;
    const hi = (s.delivered_at ? new Date(s.delivered_at).getTime() : Date.now()) + T.FILE_MARGIN_MS;
    const rows = parsed.rows.filter((x) => x.at.getTime() >= lo && x.at.getTime() <= hi);
    if (!rows.length) throw T.bad('no_readings_in_shipment_window', { total: parsed.total, parsed: parsed.rows.length });
    const up = (await c.query(
      `INSERT INTO logistics.temperature_upload (shipment_id, file_name, file_sha256, row_count, accepted_count, skipped_count, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING upload_id`,
      [s.shipment_id, text(b.file_name, 200), sha, parsed.total, rows.length, parsed.total - rows.length, by],
    )).rows[0];
    const out = await T.insertTemps(c, s, rows, { source: 'file', uploadId: up.upload_id, by });
    await logAccess(c, 'write', 'logistics.temperature_upload', up.upload_id);
    return created({
      upload_id: up.upload_id, total_rows: parsed.total, accepted: rows.length, skipped: parsed.total - rows.length,
      outside_window: parsed.rows.length - rows.length, columns: parsed.columns, exception_id: out.exception,
    });
  }));

  // ---------------------------------------------------------------- เกณฑ์อุณหภูมิ (สหกรณ์)
  if (scope === 'coop') {
    r.post('/shipments/:id/cold-chain', run(async (c, req) => {
      const s = await shipment(c, req);
      if (!['Pending', 'InTransit'].includes(s.status)) throw T.conflict('cold_chain_locked', { status: s.status });
      const b = req.body || {};
      const by = text(b.set_by, 120);
      const min = T.num(b.temp_min_c, { min: -40, max: 60 });
      const max = T.num(b.temp_max_c, { min: -40, max: 60 });
      if (!by) throw T.bad('missing_required_fields', { required: ['set_by'] });
      if (Number.isNaN(min) || Number.isNaN(max)) throw T.bad('invalid_temperature_range');
      if (min !== null && max !== null && min >= max) throw T.bad('invalid_temperature_range');
      if (s.status === 'InTransit' && min === null && max === null) throw T.conflict('cold_chain_locked', { status: s.status });
      await c.query(
        'UPDATE logistics.shipment SET temp_min_c = $2, temp_max_c = $3, cold_chain_set_by = $4, cold_chain_set_at = now() WHERE shipment_id = $1',
        [s.shipment_id, min, max, by],
      );
      await logAccess(c, 'write', 'logistics.shipment', s.shipment_id);
      return { temp_min_c: min, temp_max_c: max };
    }));
  }

  // ---------------------------------------------------------------- ผูก/ถอดอุปกรณ์
  r.post('/shipments/:id/devices', run(async (c, req) => {
    const s = await shipment(c, req);
    if (!['Pending', 'InTransit'].includes(s.status)) throw T.conflict('shipment_closed', { status: s.status });
    const b = req.body || {};
    const by = text(b.attached_by, 120);
    if (!by) throw T.bad('missing_required_fields', { required: ['device_id', 'attached_by'] });
    const d = await ownDevice(c, req, b.device_id);
    if (!d.active) throw T.conflict('device_inactive');
    const busy = (await c.query('SELECT shipment_id FROM logistics.shipment_device WHERE device_id = $1 AND detached_at IS NULL', [d.device_id])).rows[0];
    if (busy) throw T.conflict(busy.shipment_id === s.shipment_id ? 'device_already_attached' : 'device_in_use');
    await c.query(
      `INSERT INTO logistics.shipment_device (shipment_id, device_id, attached_by) VALUES ($1,$2,$3)
       ON CONFLICT (shipment_id, device_id) DO UPDATE SET detached_at = NULL, attached_by = EXCLUDED.attached_by, attached_at = now()`,
      [s.shipment_id, d.device_id, by],
    );
    await logAccess(c, 'write', 'logistics.shipment_device', s.shipment_id);
    return created({ shipment_id: s.shipment_id, device_id: d.device_id });
  }));

  r.post('/shipments/:id/devices/:did/detach', run(async (c, req) => {
    const s = await shipment(c, req);
    const d = await ownDevice(c, req, req.params.did);
    const u = await c.query('UPDATE logistics.shipment_device SET detached_at = now() WHERE shipment_id = $1 AND device_id = $2 AND detached_at IS NULL', [s.shipment_id, d.device_id]);
    if (!u.rowCount) throw notFound('device_not_attached');
    return { detached: true };
  }));

  // ---------------------------------------------------------------- ทะเบียนอุปกรณ์ขององค์กร
  r.get('/tracking-devices', run(async (c, req) => (await c.query(
    `SELECT d.device_id, d.name, d.device_kind, d.serial_no, d.active, d.last_seen_at, d.created_at,
            sd.shipment_id AS attached_shipment_id, s.destination_name AS attached_destination, s.status AS attached_status
       FROM logistics.tracking_device d
       LEFT JOIN logistics.shipment_device sd ON sd.device_id = d.device_id AND sd.detached_at IS NULL
       LEFT JOIN logistics.shipment s ON s.shipment_id = sd.shipment_id
      WHERE d.owner_org_id = $1 ORDER BY d.active DESC, d.created_at DESC`, [orgOf(req)],
  )).rows));

  r.post('/tracking-devices', run(async (c, req) => {
    const b = req.body || {};
    const name = text(b.name, 120); const by = text(b.created_by, 120);
    if (!name || !by || !KINDS.includes(b.device_kind)) throw T.bad('missing_required_fields', { required: ['name', 'device_kind', 'created_by'], device_kinds: KINDS });
    const key = T.newKey();
    const d = (await c.query(
      `INSERT INTO logistics.tracking_device (owner_org_id, name, device_kind, serial_no, api_key_hash, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING device_id, name, device_kind, serial_no, active, created_at`,
      [orgOf(req), name, b.device_kind, text(b.serial_no, 80), T.hashKey(key), by],
    )).rows[0];
    await logAccess(c, 'write', 'logistics.tracking_device', d.device_id);
    return created({ ...d, api_key: key, api_key_note: 'แสดงครั้งเดียว — ใส่ในอุปกรณ์เป็น header X-Device-Key แล้วส่งข้อมูลไปที่ POST /logistics-iot/readings' });
  }));

  r.post('/tracking-devices/:did/rotate-key', run(async (c, req) => {
    const d = await ownDevice(c, req, req.params.did);
    const key = T.newKey();
    await c.query('UPDATE logistics.tracking_device SET api_key_hash = $2 WHERE device_id = $1', [d.device_id, T.hashKey(key)]);
    await logAccess(c, 'write', 'logistics.tracking_device', d.device_id);
    return { device_id: d.device_id, api_key: key, api_key_note: 'แสดงครั้งเดียว — รหัสเดิมใช้ไม่ได้แล้ว' };
  }));

  r.post('/tracking-devices/:did/deactivate', run(async (c, req) => {
    const d = await ownDevice(c, req, req.params.did);
    await c.query('UPDATE logistics.tracking_device SET active = false WHERE device_id = $1', [d.device_id]);
    await c.query('UPDATE logistics.shipment_device SET detached_at = now() WHERE device_id = $1 AND detached_at IS NULL', [d.device_id]);
    return { device_id: d.device_id, active: false };
  }));

  return r;
}

// =================================================================== อุปกรณ์ (X-Device-Key)
const iot = express.Router();
iot.post('/readings', async (req, res, next) => {
  try {
    const out = await withServiceRole(async (c) => {
      const key = req.get('x-device-key') || '';
      if (!T.isKey(key)) return { $status: 401, body: { error: 'invalid_device_key' } };
      const d = (await c.query('SELECT * FROM logistics.tracking_device WHERE api_key_hash = $1 AND active', [T.hashKey(key)])).rows[0];
      if (!d) return { $status: 401, body: { error: 'invalid_device_key' } };
      await c.query('UPDATE logistics.tracking_device SET last_seen_at = now() WHERE device_id = $1', [d.device_id]);

      const link = (await c.query('SELECT shipment_id FROM logistics.shipment_device WHERE device_id = $1 AND detached_at IS NULL', [d.device_id])).rows[0];
      if (!link) return tripReadings(c, d, req.body || {});
      const s = await T.shipmentWindow(c, link.shipment_id);
      if (s.status === 'Delivered' || s.status === 'Cancelled') {
        await c.query('UPDATE logistics.shipment_device SET detached_at = COALESCE($2, now()) WHERE shipment_id = $1 AND device_id = $3 AND detached_at IS NULL',
          [s.shipment_id, s.delivered_at || null, d.device_id]);
        return { $status: 409, body: { error: 'no_active_shipment' } };
      }
      if (s.status !== 'InTransit') return { $status: 409, body: { error: 'shipment_not_in_transit', status: s.status } };

      const b = req.body || {};
      const list = Array.isArray(b.readings) ? b.readings : [b];
      if (!list.length || list.length > 500) throw T.bad('invalid_readings_count', { max: 500 });
      const now = Date.now();
      const from = new Date(s.dispatched_at).getTime() - 10 * 60000;
      const gps = d.device_kind !== 'temperature';
      const temp = d.device_kind !== 'gps';
      const positions = []; const temps = []; let skipped = 0;
      for (const x of list) {
        let used = false;
        if (gps && x && x.lat !== undefined && x.lng !== undefined) {
          const p = T.cleanPosition(x, now);
          if (p.at.getTime() >= from) { positions.push(p); used = true; }
        }
        if (temp && x && x.temp_c !== undefined && x.temp_c !== null) {
          const t = T.cleanTemp(x, now);
          if (t.at.getTime() >= from) { temps.push(t); used = true; }
        }
        if (!used) skipped += 1;
      }
      const np = await T.insertPositions(c, s, positions, { source: 'device', deviceId: d.device_id, by: d.name });
      const tr = temps.length ? await T.insertTemps(c, s, temps, { source: 'device', deviceId: d.device_id, by: d.name, deviceName: d.name }) : { inserted: 0, exception: null };
      return { positions: np, temperatures: tr.inserted, skipped, exception_id: tr.exception };
    });
    if (out && out.$status) return res.status(out.$status).json(out.body);
    return res.json(out);
  } catch (err) { return send(res, err, next); }
});

/**
 * ระบบขนส่งกลาง L2: อุปกรณ์ที่ผูกกับเที่ยวรถของคำสั่งขนส่ง (procurement.trip_device) — รับเฉพาะตำแหน่ง
 * เที่ยวจบ/ยกเลิกแล้ว = ถอดอุปกรณ์ให้อัตโนมัติ · เข้าในรัศมีจุดรับ = ถึงปลายทางอัตโนมัติ (lib/tripTracking.js)
 */
async function tripReadings(c, d, b) {
  const link = (await c.query('SELECT trip_id FROM procurement.trip_device WHERE device_id = $1 AND detached_at IS NULL', [d.device_id])).rows[0];
  if (!link) return { $status: 409, body: { error: 'no_active_shipment' } };
  await c.query('BEGIN');
  try {
    const x = await TT.loadTrip(c, link.trip_id, { lock: true });
    if (!['assigned', 'in_transit'].includes(x.status) || x.order_status !== 'awarded') {
      await c.query('UPDATE procurement.trip_device SET detached_at = now() WHERE trip_id = $1 AND device_id = $2 AND detached_at IS NULL', [x.trip_id, d.device_id]);
      await c.query('COMMIT');
      return { $status: 409, body: { error: 'no_active_shipment' } };
    }
    const list = (Array.isArray(b.readings) ? b.readings : [b]).filter((r) => r && r.lat !== undefined && r.lng !== undefined);
    const out = list.length ? await TT.insertPositions(c, x, list.slice(0, 200), { source: 'device', deviceId: d.device_id }) : { inserted: 0, skipped: 0, arrived: false };
    await c.query('COMMIT');
    return { positions: out.inserted, temperatures: 0, skipped: (Array.isArray(b.readings) ? b.readings.length : 1) - out.inserted, trip_arrived: out.arrived };
  } catch (err) {
    await c.query('ROLLBACK');
    if (err && err.body) return { $status: err.status, body: err.body };
    throw err;
  }
}

module.exports = { tracking, iot };
