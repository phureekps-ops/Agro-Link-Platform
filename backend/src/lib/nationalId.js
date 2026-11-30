/**
 * แฮชเลขบัตรประชาชน — ไม่เก็บเลขจริงในฐานข้อมูล
 *
 *   รุ่น 1 (เดิม) : SHA-256(เลขบัตร)                     — เดาย้อนกลับได้ถ้าข้อมูลหลุด (เลขบัตรมีแค่ ~10^12 แบบ)
 *   รุ่น 2 (ใหม่) : HMAC-SHA256(NATIONAL_ID_PEPPER, SHA-256(เลขบัตร))
 *                  ข้อมูลในฐานข้อมูลหลุดอย่างเดียวเดาไม่ได้ ต้องได้ pepper (อยู่ใน Render env เท่านั้น) ด้วย
 *
 * รุ่น 2 คำนวณต่อจากค่ารุ่น 1 ได้เลย จึงแปลงข้อมูลเก่าได้โดยไม่ต้องรู้เลขบัตรจริง:
 * init() รันตอน backend เริ่มทำงาน (เมื่อมี pepper และรัน grant_auth_login.sql แล้ว)
 *
 * ห้ามเปลี่ยน NATIONAL_ID_PEPPER หลังตั้งแล้ว — ค่าที่เก็บไว้จะเทียบกันไม่ได้อีก
 * ไม่ตั้ง pepper = ใช้รุ่น 1 แบบเดิม (production จะเตือนใน log)
 */
const crypto = require('crypto');

const TABLES = [
  { table: 'identity.farmer', key: 'farmer_id' },
  { table: 'identity.organization_member', key: 'member_id' },
  { table: 'identity.government_officer', key: 'officer_id' },
];

// รุ่น 2 ใช้ได้เมื่อมี pepper และรัน grant_auth_login.sql แล้ว (มีคอลัมน์ national_id_hash_v) — init() ตรวจตอนเริ่มระบบ
// ถ้ายังไม่พร้อมจะเขียนรุ่น 1 ต่อไป (กันเขียนค่ารุ่น 2 ลงแถวที่ระบบยังเข้าใจว่าเป็นรุ่น 1)
const state = { schemaReady: false };

function pepper(env = process.env) {
  const p = env.NATIONAL_ID_PEPPER;
  return p && p.length >= 16 ? p : null;
}
function v2Active(env = process.env) {
  return Boolean(state.schemaReady && pepper(env));
}
function v1(nationalId) {
  return crypto.createHash('sha256').update(String(nationalId).trim()).digest('hex');
}
function v2FromV1(v1hex, p) {
  return crypto.createHmac('sha256', p).update(v1hex).digest('hex');
}
/** { hash, v } สำหรับเขียนลงฐานข้อมูล */
function hash(nationalId, env = process.env) {
  const h1 = v1(nationalId);
  return v2Active(env) ? { hash: v2FromV1(h1, pepper(env)), v: 2 } : { hash: h1, v: 1 };
}
/** ค่าที่อาจเก็บอยู่สำหรับเลขนี้ (ทั้งรุ่นใหม่และเก่า) — ใช้ตรวจซ้ำช่วงที่ข้อมูลยังแปลงไม่ครบ */
function candidates(nationalId, env = process.env) {
  const h1 = v1(nationalId);
  return pepper(env) ? [v2FromV1(h1, pepper(env)), h1] : [h1];
}

/**
 * ตรวจว่า migration พร้อมไหม แล้วแปลงค่ารุ่น 1 ที่เก็บไว้เป็นรุ่น 2 (ทำซ้ำได้ ทีละ 500 แถวต่อ transaction)
 * runAsApp(fn) = withServiceRole (SET ROLE agrolink_app) · คืนจำนวนแถวที่แปลงต่อตาราง หรือ null ถ้าไม่ได้ทำ
 */
async function init(runAsApp, env = process.env, log = console) {
  const p = pepper(env);
  const cols = await runAsApp(async (client) => (await client.query(
    `SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_schema = 'identity' AND column_name = 'national_id_hash_v'
        AND table_name IN ('farmer', 'organization_member', 'government_officer')`,
  )).rows[0].n);
  state.schemaReady = cols === 3;
  if (!p) {
    if (env.NODE_ENV === 'production') log.warn('[national-id] NATIONAL_ID_PEPPER not set (or shorter than 16 chars) — national ID hashes stay plain SHA-256 (v1)');
    return null;
  }
  if (!state.schemaReady) {
    log.warn('[national-id] grant_auth_login.sql not applied yet — national ID hashes stay v1 until it is');
    return null;
  }
  const done = {};
  for (const { table, key } of TABLES) {
    // eslint-disable-next-line no-await-in-loop
    done[table] = await runAsApp(async (client) => {
      let n = 0;
      for (;;) {
        // eslint-disable-next-line no-await-in-loop
        await client.query('BEGIN');
        try {
          // eslint-disable-next-line no-await-in-loop
          const { rows } = await client.query(
            `SELECT ${key} AS id, national_id_hash AS h FROM ${table}
              WHERE national_id_hash_v = 1 AND national_id_hash ~ '^[0-9a-f]{64}$' LIMIT 500 FOR UPDATE SKIP LOCKED`,
          );
          for (const r of rows) {
            // eslint-disable-next-line no-await-in-loop
            await client.query('SAVEPOINT nid');
            try {
              // eslint-disable-next-line no-await-in-loop
              await client.query(`UPDATE ${table} SET national_id_hash = $2, national_id_hash_v = 2 WHERE ${key} = $1 AND national_id_hash_v = 1`, [r.id, v2FromV1(r.h, p)]);
              // eslint-disable-next-line no-await-in-loop
              await client.query('RELEASE SAVEPOINT nid');
              n += 1;
            } catch (e) {
              // eslint-disable-next-line no-await-in-loop
              await client.query('ROLLBACK TO SAVEPOINT nid');
              if (e.code !== '23505') throw e;
              // คนเดียวกันลงทะเบียนซ้ำด้วยค่ารุ่น 2 แล้ว — ทำเครื่องหมาย 9 ไว้ให้ผู้ดูแลตรวจ ไม่ทับข้อมูล
              // eslint-disable-next-line no-await-in-loop
              await client.query(`UPDATE ${table} SET national_id_hash_v = 9 WHERE ${key} = $1`, [r.id]);
              log.warn(`[national-id] duplicate person in ${table} (${r.id}) — marked v9 for review`);
            }
          }
          // eslint-disable-next-line no-await-in-loop
          await client.query('COMMIT');
          if (rows.length < 500) break;
        } catch (e) {
          // eslint-disable-next-line no-await-in-loop
          await client.query('ROLLBACK').catch(() => {});
          throw e;
        }
      }
      return n;
    });
  }
  const total = Object.values(done).reduce((a, b) => a + b, 0);
  if (total) log.log(`[national-id] upgraded ${total} national ID hash(es) to v2 (HMAC)`, done);
  return done;
}

/** เขียนรุ่นของค่าแฮชหลังจากฟังก์ชันใน DB (register_staff_member ฯลฯ) สร้างแถวแล้ว */
async function markVersion(client, table, id, v) {
  if (v === 1) return;
  const t = TABLES.find((x) => x.table === table);
  if (!t) throw new Error('unknown_table');
  await client.query(`UPDATE ${t.table} SET national_id_hash_v = $2 WHERE ${t.key} = $1`, [id, v]);
}

module.exports = { hash, candidates, v1, v2FromV1, pepper, v2Active, init, markVersion, TABLES, _state: state };
