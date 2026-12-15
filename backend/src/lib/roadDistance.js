/**
 * ระยะทางถนนจริงจากเซิร์ฟเวอร์ OSRM ของ AgroLink (db/grant_transport_network_p1.sql)
 *
 *   OSRM_URL  = ที่อยู่เซิร์ฟเวอร์ OSRM ที่ติดตั้งเอง เช่น https://osrm.example.com (ไม่ต้องมี / ท้าย)
 *               ไม่ตั้งค่า หรือเซิร์ฟเวอร์ไม่ตอบ → ใช้ระยะเส้นตรง × 1.3 (source = 'estimate') และแจ้งผู้ใช้ว่าเป็นค่าประมาณ
 *   ห้ามใช้เซิร์ฟเวอร์สาธิตของ OSRM (router.project-osrm.org) กับระบบจริง — มีข้อจำกัดการใช้งาน
 *
 * route(c, from, to)  → { distance_km, duration_min, source: 'osrm' | 'osrm_cache' | 'estimate' }
 * table(points)       → { km: [[...]], min: [[...]], source } ตารางระยะทางทุกคู่ (ใช้กับตัวจัดเส้นทางระยะถัดไป)
 * พิกัด { lat, lng } ปัด 5 ตำแหน่ง (~1 ม.) ก่อนเก็บแคช
 */
const { haversineKm } = require('./logisticsTracking');

const ROAD_FACTOR = 1.3;          // เท่ากับ lib/tripTracking.js
const EST_KMH = 50;               // ความเร็วเฉลี่ยรถบรรทุกสำหรับค่าประมาณเวลา
const TIMEOUT_MS = Number(process.env.OSRM_TIMEOUT_MS || 4000);
const CACHE_DAYS = 90;            // ข้อมูลถนนเปลี่ยนช้า — แคชได้นาน

const r5 = (n) => Math.round(Number(n) * 1e5) / 1e5;
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const r1 = (n) => Math.round(Number(n) * 10) / 10;

function cleanPoint(p) {
  const lat = Number(p && p.lat);
  const lng = Number(p && p.lng);
  // ขอบเขตประเทศไทยและเพื่อนบ้านโดยประมาณ — กันพิกัดสลับ lat/lng
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 4 || lat > 22 || lng < 96 || lng > 107) return null;
  return { lat: r5(lat), lng: r5(lng) };
}
const baseUrl = () => String(process.env.OSRM_URL || '').trim().replace(/\/+$/, '');

function estimate(a, b) {
  const km = r2(haversineKm(a, b) * ROAD_FACTOR);
  return { distance_km: km, duration_min: r1((km / EST_KMH) * 60), source: 'estimate' };
}

async function osrmGet(path) {
  const url = baseUrl();
  if (!url) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${url}${path}`, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const j = await res.json();
    return j && j.code === 'Ok' ? j : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** ระยะทางถนนระหว่าง 2 จุด (c = pg client สำหรับแคช — ส่ง null ได้) */
async function route(c, from, to) {
  const a = cleanPoint(from);
  const b = cleanPoint(to);
  if (!a || !b) {
    const err = new Error('invalid_coordinates');
    err.status = 400; err.body = { error: 'invalid_coordinates' };
    throw err;
  }
  if (a.lat === b.lat && a.lng === b.lng) return { distance_km: 0, duration_min: 0, source: 'osrm_cache' };
  if (c && baseUrl()) {
    const hit = (await c.query(
      `SELECT distance_km, duration_min FROM procurement.road_distance_cache
        WHERE from_lat = $1 AND from_lng = $2 AND to_lat = $3 AND to_lng = $4 AND fetched_at > now() - make_interval(days => $5)`,
      [a.lat, a.lng, b.lat, b.lng, CACHE_DAYS],
    )).rows[0];
    if (hit) return { distance_km: Number(hit.distance_km), duration_min: Number(hit.duration_min), source: 'osrm_cache' };
  }
  const j = await osrmGet(`/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false&alternatives=false&steps=false`);
  const rt = j && Array.isArray(j.routes) && j.routes[0];
  if (!rt || !Number.isFinite(rt.distance)) return estimate(a, b);
  const out = { distance_km: r2(rt.distance / 1000), duration_min: r1((rt.duration || 0) / 60), source: 'osrm' };
  if (c) {
    await c.query(
      `INSERT INTO procurement.road_distance_cache (from_lat, from_lng, to_lat, to_lng, distance_km, duration_min)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (from_lat, from_lng, to_lat, to_lng) DO UPDATE SET distance_km = EXCLUDED.distance_km,
         duration_min = EXCLUDED.duration_min, fetched_at = now()`,
      [a.lat, a.lng, b.lat, b.lng, out.distance_km, out.duration_min],
    );
  }
  return out;
}

/** ตารางระยะทางทุกคู่ (สูงสุด 100 จุด) — OSRM table service · ไม่มี OSRM = ค่าประมาณ */
async function table(points) {
  const pts = (points || []).map(cleanPoint);
  if (!pts.length || pts.length > 100 || pts.some((p) => !p)) {
    const err = new Error('invalid_coordinates');
    err.status = 400; err.body = { error: 'invalid_coordinates' };
    throw err;
  }
  const coords = pts.map((p) => `${p.lng},${p.lat}`).join(';');
  const j = await osrmGet(`/table/v1/driving/${coords}?annotations=distance,duration`);
  if (j && Array.isArray(j.distances) && Array.isArray(j.durations)) {
    return {
      km: j.distances.map((row) => row.map((m) => (m === null ? null : r2(m / 1000)))),
      min: j.durations.map((row) => row.map((s) => (s === null ? null : r1(s / 60)))),
      source: 'osrm',
    };
  }
  const km = pts.map((a) => pts.map((b) => estimate(a, b).distance_km));
  return { km, min: km.map((row) => row.map((d) => r1((d / EST_KMH) * 60))), source: 'estimate' };
}

module.exports = { route, table, cleanPoint, estimate, ROAD_FACTOR, enabled: () => Boolean(baseUrl()) };
