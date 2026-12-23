/**
 * งานตั้งเวลา (สแกนน้ำนมส่วนเกิน, ส่งแจ้งเตือน LINE ซ้ำ, ตรวจอุปกรณ์ IoT, ติดตามสินเชื่อสหกรณ์ ฯลฯ)
 *
 * ทุกรอบถือ PostgreSQL advisory lock ตามชื่องาน: ถ้า backend มีหลาย instance (ขยายเครื่อง) หรือ deploy ซ้อนกัน
 * ช่วงสั้น ๆ งานเดียวกันจะรันที่เครื่องเดียวเท่านั้น ไม่ส่งแจ้งเตือนซ้ำ/คิดดอกเบี้ยซ้ำ
 * แต่ละงานใช้ connection 2 เส้น (เส้นที่ถือ lock + เส้นที่ทำงาน) จึงรันพร้อมกันได้ไม่เกิน MAX_PARALLEL งาน ที่เหลือต่อคิว
 * ไม่อย่างนั้นเมื่องานหลายตัวถึงรอบพร้อมกัน ทุกงานถือเส้นแรกจนหมด pool แล้วรอเส้นที่สองจากกันเอง ทั้งระบบค้าง
 * รอบที่ยังทำไม่เสร็จจะไม่เริ่มรอบใหม่ทับ · สถานะล่าสุดดูได้ที่ GET /health/jobs (ใช้ตั้ง uptime monitor)
 *
 *   RUN_SCHEDULED_JOBS=false  ปิดงานตั้งเวลาบนบริการนี้ (เช่นถ้าแยกไปรันที่ Background Worker ภายหลัง)
 * ต้องใช้ backend แผนที่ไม่หลับ (Starter ขึ้นไป) — แผนฟรีหลับหลังไม่มีคนใช้ 15 นาที งานจะหยุดตาม
 */
const { pool } = require('../db/pool');

const jobs = new Map();
const MAX_PARALLEL = Math.max(1, Math.min(4, Math.floor(((pool.options && pool.options.max) || 10) / 3)));
let active = 0; const waiting = [];
const enter = () => (active < MAX_PARALLEL ? ((active += 1), Promise.resolve()) : new Promise((r) => { waiting.push(r); }));
const leave = () => { const next = waiting.shift(); if (next) next(); else active -= 1; }; // ส่งที่ว่างให้งานถัดไปในคิวโดยตรง
const IGNORABLE = new Set(['42P01', '42703', '3F000']); // ยังไม่ได้รัน migration ของงานนั้น

function enabled(env = process.env) {
  if (env.NODE_ENV === 'test') return false;
  return String(env.RUN_SCHEDULED_JOBS || 'true').toLowerCase() !== 'false';
}

/** รัน fn() หนึ่งรอบภายใต้ advisory lock · คืน 'ran' | 'skipped_locked' | 'skipped_running' */
async function runOnce(name, fn) {
  const job = jobs.get(name) || { name };
  jobs.set(name, job);
  if (job.running) return 'skipped_running';
  job.running = true;
  let client = null;
  await enter();
  try {
    client = await pool.connect();
    const got = (await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [`agrolink-job:${name}`])).rows[0].ok;
    if (!got) { job.lastSkippedAt = new Date(); return 'skipped_locked'; }
    const t0 = Date.now();
    try {
      await fn();
      job.lastOkAt = new Date();
      job.lastError = null;
    } catch (e) {
      if (!IGNORABLE.has(e && e.code)) {
        job.lastError = { at: new Date(), message: String(e && e.message).slice(0, 200) };
        console.error(`[jobs] ${name} failed:`, e && e.message);
      }
    } finally {
      job.lastRunMs = Date.now() - t0;
      job.runs = (job.runs || 0) + 1;
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [`agrolink-job:${name}`]).catch(() => {});
    }
    return 'ran';
  } catch (e) {
    job.lastError = { at: new Date(), message: String(e && e.message).slice(0, 200) };
    console.error(`[jobs] ${name} could not start:`, e && e.message);
    return 'error';
  } finally {
    job.running = false;
    if (client) client.release();
    leave();
  }
}

/** ตั้งงานให้รันทุก everyMs (เริ่มรอบแรกหลัง firstDelayMs) — ไม่ทำอะไรใน NODE_ENV=test หรือ RUN_SCHEDULED_JOBS=false */
function schedule(name, everyMs, fn, { firstDelayMs = null } = {}) {
  if (!enabled() || jobs.has(name)) return false;
  const job = { name, everyMs };
  jobs.set(name, job);
  const tick = () => { runOnce(name, fn); };
  if (firstDelayMs != null) {
    const t = setTimeout(tick, firstDelayMs);
    if (t.unref) t.unref();
  }
  job.timer = setInterval(tick, everyMs);
  if (job.timer.unref) job.timer.unref();
  return true;
}

function status() {
  return [...jobs.values()].map((j) => ({
    name: j.name,
    every_seconds: j.everyMs ? Math.round(j.everyMs / 1000) : null,
    running: Boolean(j.running),
    runs: j.runs || 0,
    last_ok_at: j.lastOkAt || null,
    last_skipped_at: j.lastSkippedAt || null,
    last_run_ms: j.lastRunMs == null ? null : j.lastRunMs,
    last_error: j.lastError || null,
  }));
}

module.exports = { MAX_PARALLEL, schedule, runOnce, status, enabled, _jobs: jobs };
