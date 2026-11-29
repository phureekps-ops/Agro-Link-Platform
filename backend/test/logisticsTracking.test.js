const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/lib/logisticsTracking');

test('cleanPosition / cleanTemp validate ranges and future timestamps', () => {
  const now = Date.parse('2026-11-29T10:00:00Z');
  const p = T.cleanPosition({ lat: 14.8812345678, lng: '103.49', speed_kmh: 62.5, recorded_at: '2026-11-29T09:59:00Z' }, now);
  assert.equal(p.lat, 14.881235);
  assert.equal(p.speed_kmh, 62.5);
  assert.throws(() => T.cleanPosition({ lat: 91, lng: 100 }, now), /invalid_position/);
  assert.throws(() => T.cleanPosition({ lat: 0, lng: 0 }, now), /invalid_position/);
  assert.throws(() => T.cleanPosition({ lat: 14, lng: 100, recorded_at: '2026-11-29T10:30:00Z' }, now), /recorded_at_in_future/);
  assert.equal(T.cleanPosition({ lat: 14, lng: 100, recorded_at: 1795860000 }, now).at.toISOString(), new Date(1795860000 * 1000).toISOString());
  assert.equal(T.cleanTemp({ temp_c: '4.567' }, now).temp_c, 4.57);
  assert.throws(() => T.cleanTemp({ temp_c: 95 }, now), /invalid_temperature/);
  assert.throws(() => T.cleanTemp({}, now), /invalid_temperature/);
});

test('parseLoggerTime: Thai BE dates default to Bangkok time; ISO and epoch work', () => {
  assert.equal(T.parseLoggerTime('29/11/2569 08:30').toISOString(), '2026-11-29T01:30:00.000Z');
  assert.equal(T.parseLoggerTime('29-11-2026 08:30:15').toISOString(), '2026-11-29T01:30:15.000Z');
  assert.equal(T.parseLoggerTime('2026-11-29 08:30').toISOString(), '2026-11-29T01:30:00.000Z');
  assert.equal(T.parseLoggerTime('2026-11-29T08:30:00Z').toISOString(), '2026-11-29T08:30:00.000Z');
  assert.equal(T.parseLoggerTime('2026-11-29T08:30:00+0700').toISOString(), '2026-11-29T01:30:00.000Z');
  assert.equal(T.parseLoggerTime('1795860000').getTime(), 1795860000 * 1000);
  assert.equal(T.parseLoggerTime('yesterday'), null);
});

test('parseLoggerCsv finds columns by header (Thai/English, ; separator, quotes) or falls back to time,temp', () => {
  const a = T.parseLoggerCsv('﻿No,Date Time,Temperature (°C),RH\n1,29/11/2569 08:00,4.1,80\n2,29/11/2569 08:05,"4,6",81\n3,bad,4.0,80\n');
  assert.equal(a.total, 3);
  assert.equal(a.rows.length, 2);
  assert.equal(a.skipped, 1);
  assert.equal(a.rows[1].temp_c, 4.6);
  assert.deepEqual(a.columns, { time: 'Date Time', temp: 'Temperature (°C)' });
  const b = T.parseLoggerCsv('วันเวลา;อุณหภูมิ\n2026-11-29 08:00;-18.5\n');
  assert.equal(b.rows[0].temp_c, -18.5);
  const c = T.parseLoggerCsv('2026-11-29 08:00,3.9\n2026-11-29 08:10,4.2\n');
  assert.equal(c.rows.length, 2);
  assert.throws(() => T.parseLoggerCsv('a,b\n1,2\n'), /csv_columns_not_found/);
  assert.throws(() => T.parseLoggerCsv(''), /empty_file/);
});

test('summarize: distance ignores inaccurate fixes and jumps; temperature excursions, gaps and verdicts', () => {
  const at = (m) => new Date(Date.parse('2026-11-29T01:00:00Z') + m * 60000).toISOString();
  const positions = [
    { lat: 14.0, lng: 100.0, recorded_at: at(0), source: 'device' },
    { lat: 14.1, lng: 100.0, recorded_at: at(10), source: 'device' },           // ~11.1 km
    { lat: 15.5, lng: 101.0, recorded_at: at(11), accuracy_m: 5000, source: 'driver_app' }, // inaccurate → skipped
    { lat: 18.0, lng: 100.0, recorded_at: at(12), source: 'device' },           // impossible jump → not counted
    { lat: 14.2, lng: 100.0, recorded_at: at(20), source: 'device' },
  ];
  const temps = [0, 5, 10, 15, 20, 25, 80, 90].map((m, i) => ({ recorded_at: at(m), temp_c: [4, 5, 9, 9.5, 6, 5, 7, 2][i], source: 'device' }));
  const s = T.summarize({ positions, temps, window: { from: at(0), to: at(90) }, range: { min: 2, max: 8 } });
  assert.equal(s.gps.points, 5);
  assert.ok(s.gps.distance_km > 20 && s.gps.distance_km < 25, String(s.gps.distance_km));
  assert.equal(s.gps.last.lat, 14.2);
  assert.equal(s.temperature.readings, 8);
  assert.equal(s.temperature.max, 9.5);
  assert.equal(s.temperature.verdict, 'excursion');
  assert.equal(s.temperature.excursions.length, 1);
  assert.equal(s.temperature.excursions[0].kind, 'high');
  assert.equal(s.temperature.excursions[0].peak, 9.5);
  assert.equal(s.temperature.minutes_out_of_range, 10); // 10→15→20 นอกเกณฑ์ 2 ช่วง × 5 นาที
  assert.equal(s.temperature.data_gaps, 1);              // 25 → 80 นาที
  assert.equal(T.summarize({ temps: temps.slice(0, 2), range: { min: 2, max: 8 } }).temperature.verdict, 'ok');
  assert.equal(T.summarize({ temps: temps.slice(0, 2) }).temperature.verdict, 'no_range');
  assert.equal(T.summarize({}).temperature.verdict, 'no_data');
  // อยู่นอกช่วงเวลาเที่ยว = ไม่นับ
  assert.equal(T.summarize({ temps, window: { from: at(30), to: at(85) }, range: { max: 8 } }).temperature.readings, 1);
});

test('device keys: format, hashing and downsample', () => {
  const k = T.newKey();
  assert.ok(T.isKey(k));
  assert.ok(!T.isKey('mk_' + k.slice(3)));
  assert.equal(T.hashKey(k).length, 64);
  assert.equal(T.downsample([1, 2, 3], 5).length, 3);
  const d = T.downsample(Array.from({ length: 1000 }, (_, i) => i), 400);
  assert.equal(d.length, 400);
  assert.equal(d[0], 0);
  assert.equal(d[399], 999);
});
