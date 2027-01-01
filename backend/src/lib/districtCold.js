/**
 * กติกาส่งของเย็นและแยกของดิบของตลาดสดอำเภอ (District Fresh Market SDS v1.0 · FR-07, UAT-05)
 *   ใช้กับร้านในตลาดสดของอำเภอที่ส่วนกลางเปิดสินค้าเพื่อสุขภาพแล้วเท่านั้น (market.healthy_area) พื้นที่อื่นทำงานเหมือนเดิม
 *   ของแช่เย็นหรือแช่แข็ง = ต้องรถที่ทำความเย็น · กล่องเก็บความเย็นของร้านใช้แทนได้เฉพาะของแช่เย็น และเมื่อส่วนกลางอนุญาต (market.setting.district_box_ok)
 *   ของดิบกับอาหารพร้อมกินไปคันเดียวกันได้เมื่อร้านยืนยันว่าแยกภาชนะปิดสนิท
 *   คนขับวัดอุณหภูมิตอนรับของและตอนส่งทุกจุด · ตอนรับร้อนเกินกำหนด = รับขึ้นรถไม่ได้ · ตอนส่งร้อนเกิน = บันทึกและแจ้งเหตุ
 */
const M = require('./marketCore');
const DF = require('./districtFee');
const PF = require('./productProof');

const { fail } = M; const RAW = ['fresh_chicken', 'fresh_pork', 'fresh_fish', 'fresh_seafood']; const READY = ['food_ready'];
const names = (l) => [...new Set(l.map((x) => x.name))].slice(0, 5);
/** lines = [{ name, category_code, lo, hi }] · null = พื้นที่นี้ไม่ใช้กติกา */
async function rule(c, branch, lines) {
  if (!(await DF.ready(c))) return null; const d = await DF.ofBranch(c, branch); if (!d || !(await PF.areaOpen(c, d))) return null;
  const chill = lines.filter((l) => l.hi !== null && l.hi !== undefined && l.hi <= 10); const frozen = chill.filter((l) => l.hi <= -10); const raw = lines.filter((l) => RAW.includes(l.category_code)); const eat = lines.filter((l) => READY.includes(l.category_code));
  const lo = chill.length ? Math.max(...chill.map((l) => l.lo)) : null; const hi = chill.length ? Math.min(...chill.map((l) => l.hi)) : null;
  return { chill: names(chill), lo, hi, clash: chill.length > 0 && lo > hi, mix: raw.length && eat.length ? { raw: names(raw), ready: names(eat) } : null, box_ok: chill.length > 0 && !frozen.length && (await c.query('SELECT district_box_ok AS ok FROM market.setting WHERE id = 1')).rows[0].ok };
}
/** how = { cold: รถทำความเย็น, box: ใช้กล่องของร้าน, apart: แยกภาชนะแล้ว } → { cold, notes } ที่เก็บไว้กับงานขนส่ง */
function check(r, how) {
  if (!r) return { cold: null, notes: [] }; const notes = [];
  if (r.chill.length) {
    if (r.clash) fail(409, 'truck_temp_clash'); const box = !how.cold && how.box === true && r.box_ok; if (!how.cold && !box) fail(409, 'truck_cold_needed', { names: r.chill, box_ok: r.box_ok }); if (box) notes.push('ของเย็นอยู่ในกล่องเก็บความเย็นของร้าน ไม่เปิดระหว่างทาง'); notes.push(`วัดอุณหภูมิตอนรับและตอนส่ง ต้องไม่เกิน ${r.hi} °C`);
  }
  if (r.mix) { if (how.apart !== true) fail(409, 'truck_raw_mix', r.mix); notes.push('แยกของดิบกับอาหารพร้อมกิน วางของดิบไว้ล่างสุด'); }
  return { cold: r.chill.length ? { lo: r.lo, hi: r.hi, box: !how.cold } : null, notes };
}
/** ตรวจอุณหภูมิที่คนขับบันทึก · คืน true เมื่อร้อนเกินตอนส่ง */
function reading(j, stage, temp) {
  const k = (j.quote || {}).cold; if (!k) return false; if (temp === null || temp === undefined) fail(409, 'temp_required', { max: k.hi });
  if (temp <= k.hi) return false; if (stage === 'picked_up') fail(409, 'temp_too_warm', { max: k.hi, value: temp }); return true;
}
module.exports = { rule, check, reading };
