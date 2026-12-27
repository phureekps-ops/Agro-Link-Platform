/**
 * ราคาค่าขนส่งอัตโนมัติ + ค่าธรรมเนียมขนส่ง (db/grant_transport_network_p1.sql)
 *
 * ราคาค่าขนส่ง = ราคาตั้งต้นของช่วงระยะทาง + ราคาต่อ กม. × (ระยะทาง − ต้นช่วง) + ค่าบริการเพิ่มเติม
 *   ช่วงระยะทาง: ต้นช่วง < ระยะทาง ≤ ปลายช่วง (ช่วงแรก 0 รวม 0 กม.) · ปลายช่วงว่าง = ไม่จำกัด
 * ค่าธรรมเนียม AgroLink = ราคาค่าขนส่ง × อัตรา % แล้วปรับให้อยู่ในขั้นต่ำ/สูงสุด (ถ้าตั้งไว้)
 *   เลือกอัตราที่เฉพาะที่สุด: ผู้ขนส่งรายนี้ + ประเภทงานนี้ → ผู้ขนส่งรายนี้ทุกงาน → ประเภทงานนี้ → ทุกงาน · ในชั้นเดียวกัน อัตราของรถประจำ/รถทั่วไปก่อนอัตราทุกคัน
 *   ไม่ระบุรถ = ดูจากรถขององค์กร (grant_truck_tier_tq1.sql) · ไม่ระบุทั้งคู่ = รถทั่วไป
 *   ผู้ขนส่งได้รับสุทธิ = ราคาค่าขนส่ง − ค่าธรรมเนียม (ผู้ว่าจ้างจ่ายผู้ขนส่งเต็มจำนวน · ผู้ขนส่งชำระค่าธรรมเนียมให้ AgroLink)
 */
const VEHICLE_CLASSES = ['pickup', 'pickup_reefer', '6w', '6w_reefer', '10w', '10w_reefer', 'trailer'];
const VEHICLE_TH = {
  pickup: 'รถกระบะ/รถคอก', pickup_reefer: 'รถกระบะตู้เย็น', '6w': 'รถ 6 ล้อ', '6w_reefer': 'รถ 6 ล้อตู้เย็น',
  '10w': 'รถ 10 ล้อ', '10w_reefer': 'รถ 10 ล้อตู้เย็น', trailer: 'รถพ่วง/เทรลเลอร์',
  motorcycle: 'มอเตอร์ไซค์', car: 'รถเก๋ง', suv: 'SUV/MPV',   // เฉพาะงานเรียกรถในพื้นที่ (lib/localDelivery.js)
};
const JOB_TYPES = ['all', 'direct', 'multi_stop', 'cross_border', 'heavy', 'procurement', 'group_buy', 'local'];   // แยกตามประเภทงาน (ช่วง 9)
const FEE_BASES = ['freight', 'trip'];   // freight = ทั้งยอดค่าขนส่ง · trip = เฉพาะค่าเที่ยว ไม่รวมค่าบริการเพิ่มเติม
const UNITS = ['per_trip', 'per_hour', 'per_ton', 'per_stop'];
const TODAY = `(now() AT TIME ZONE 'Asia/Bangkok')::date`;
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const num = (v) => (v === null || v === undefined ? null : Number(v));

const httpErr = (status, error, extra = {}) => Object.assign(new Error(error), { status, body: { error, ...extra } });

/** ช่วงราคาที่ใช้กับระยะทางนี้ (ใช้งานอยู่ + อยู่ในช่วงวันที่มีผล) */
async function findRule(c, vehicleClass, km) {
  return (await c.query(
    `SELECT rule_id, vehicle_class, min_km, max_km, base_price, price_per_km FROM procurement.freight_pricing_rule
      WHERE active AND vehicle_class = $1 AND effective_from <= ${TODAY} AND (effective_to IS NULL OR effective_to >= ${TODAY})
        AND ($2 > min_km OR (min_km = 0 AND $2 >= 0)) AND (max_km IS NULL OR $2 <= max_km)
      ORDER BY min_km DESC LIMIT 1`, [vehicleClass, km],
  )).rows[0] || null;
}

/** อัตราค่าธรรมเนียมที่ใช้ (เฉพาะที่สุดก่อน) */
async function findFeeRule(c, { jobType = 'all', carrierOrgId = null, truckTier = null } = {}) {
  return (await c.query(
    `SELECT rule_id, job_type, carrier_org_id, fee_percent, min_fee, max_fee, fee_basis, truck_tier FROM procurement.transport_fee_rule
      WHERE active AND effective_from <= ${TODAY} AND (effective_to IS NULL OR effective_to >= ${TODAY})
        AND job_type = ANY($1::text[] || 'all'::text) AND (carrier_org_id IS NULL OR carrier_org_id = $2::uuid)
        AND truck_tier IN ('all', COALESCE($3, CASE WHEN $2::uuid IS NULL THEN 'general' ELSE logistics.org_truck_tier($2::uuid) END))
      ORDER BY (carrier_org_id IS NOT NULL) DESC, array_position($1::text[] || 'all'::text, job_type), (truck_tier = 'all'), created_at DESC LIMIT 1`,
    [[].concat(jobType), carrierOrgId, truckTier],
  )).rows[0] || null;
}

function feeFor(rule, amount) {
  if (!rule) return { rule_id: null, fee_percent: 0, fee_amount: 0 };
  let fee = r2((Number(amount) * Number(rule.fee_percent)) / 100);
  if (rule.min_fee !== null && rule.min_fee !== undefined && fee < Number(rule.min_fee)) fee = Number(rule.min_fee);
  if (rule.max_fee !== null && rule.max_fee !== undefined && fee > Number(rule.max_fee)) fee = Number(rule.max_fee);
  fee = Math.min(r2(fee), r2(amount));
  return {
    rule_id: rule.rule_id, fee_percent: Number(rule.fee_percent), min_fee: num(rule.min_fee), max_fee: num(rule.max_fee), fee_amount: fee,
  };
}

/** ค่าธรรมเนียมของงานที่ราคาตกลงแล้ว (ใช้ตอนยืนยันงาน — บันทึกผลไว้กับงาน) */
async function resolveFee(c, { amount, jobType = 'all', carrierOrgId = null, truckTier = null }) {
  if (!(Number(amount) > 0)) return { rule_id: null, fee_percent: 0, fee_amount: 0 };
  return feeFor(await findFeeRule(c, { jobType, carrierOrgId, truckTier }), amount);
}

/** ประเภทของงานเรียกรถ เฉพาะที่สุดก่อน: หัวลาก → ข้ามแดน → หลายจุด → งานทั่วไป */
async function jobTypes(c, jobId) {
  const x = (await c.query(`SELECT EXISTS (SELECT 1 FROM logistics.work_rig WHERE job_id = $1) AS heavy, EXISTS (SELECT 1 FROM logistics.work_border WHERE job_id = $1) AS cross_border, (SELECT count(*) FROM logistics.work_stop WHERE job_id = $1) > 2 AS multi_stop`, [jobId])).rows[0];
  return [...['heavy', 'cross_border', 'multi_stop'].filter((k) => x[k]), 'direct'];
}
// Transport Network tariff. Only server-side route matching sets returnTrip.
// The agreed freight excludes separately issued insurance premiums.
const farmCargo = new Set(['chicken','pork','seafood','vegetable_fruit','rice_produce','fertilizer_input']);
function transportFee(j, amount, bodyType = null) {
  const vc = j.vehicle_class;
  const returning = j.returnTrip === true || Boolean(j.quote?.insuredReturn);
  const cage = vc === 'pickup' && farmCargo.has(j.cargo_type);
  let rate;
  if (returning || ['6w','6w_reefer','10w','10w_reefer','trailer'].includes(vc)) rate = 5;
  else if (['pickup','pickup_reefer'].includes(vc)) rate = cage && bodyType === 'cage' ? 5 : 8;
  else if (['car','suv','motorcycle'].includes(vc)) rate = 10;
  else return null;
  const base = r2(Math.max(0,Number(amount)));
  if (!Number.isFinite(base)) throw httpErr(400,'invalid_freight_amount');
  const cents = Math.round(base*100);
  return {rule_id:null,fee_percent:rate,min_fee:null,max_fee:null,fee_amount:Math.round(cents*rate/100)/100,
    fee_base:base,fee_basis:'freight',job_type:j.source_type==='local'?'local':'direct',
    tariff:'vehicle-v1',return_trip:returning};
}
async function feeOfJob(c, j, amount, carrierOrgId, truckTier = null, bodyType = null) {
  const applied = transportFee(j,amount,bodyType);
  if (applied) return applied;
  const total = Number(amount); const rule = total > 0 ? await findFeeRule(c, { jobType: j.source_type === 'local' ? ['local', 'direct'] : await jobTypes(c, j.job_id), carrierOrgId, truckTier }) : null; const extra = rule && rule.fee_basis === 'trip' && total === Number(j.system_price) ? Number((j.quote && j.quote.surcharge_total) || 0) : 0;
  const base = r2(Math.max(0, total - extra)); return { ...feeFor(rule, base), fee_base: base, fee_basis: rule ? rule.fee_basis : 'freight', job_type: rule ? rule.job_type : null };
}
/** ค่าบริหารของรถทั้งสองแบบ + แบบที่ใช้ก่อนรู้ว่าเป็นรถคันใด · same = เท่ากัน */
async function feeBoth(c, j, amount, carrierOrgId) {
  const regular = await feeOfJob(c, j, amount, carrierOrgId, 'regular'); const general = await feeOfJob(c, j, amount, carrierOrgId, 'general');
  const tier = (await c.query('SELECT logistics.org_truck_tier($1) AS t', [carrierOrgId])).rows[0].t;
  // Snapshot both body options at award. Later vehicle changes use only these stored amounts.
  const cage = transportFee(j,amount,'cage');
  const alternatives = cage && cage.fee_percent !== general.fee_percent ? {cage} : {};
  return { regular, general, alternatives, tier, fee: { regular, general }[tier], same: regular.fee_amount === general.fee_amount && regular.fee_percent === general.fee_percent };
}

/** คำนวณราคาค่าขนส่ง { vehicle_class, distance_km, surcharges: [{ code, qty }], tons?, job_type?, carrier_org_id? } */
async function quote(c, input) {
  const vc = String(input.vehicle_class || '');
  if (!VEHICLE_CLASSES.includes(vc)) throw httpErr(400, 'invalid_vehicle_class', { allowed: VEHICLE_CLASSES });
  const km = Number(input.distance_km);
  if (!Number.isFinite(km) || km < 0 || km > 3000) throw httpErr(400, 'invalid_distance');
  const rule = await findRule(c, vc, km);
  if (!rule) throw httpErr(409, 'no_pricing_rule', { vehicle_class: vc, distance_km: km });
  const base = Number(rule.base_price);
  const distanceCharge = r2(Number(rule.price_per_km) * Math.max(0, km - Number(rule.min_km)));

  const want = Array.isArray(input.surcharges) ? input.surcharges : [];
  if (want.length > 20) throw httpErr(400, 'invalid_surcharges');
  const lines = [];
  if (want.length) {
    const codes = want.map((s) => String(s && s.code || ''));
    const rows = (await c.query(
      `SELECT DISTINCT ON (code) surcharge_id, code, name_th, unit, amount FROM procurement.freight_surcharge
        WHERE active AND code = ANY($1::text[]) AND (vehicle_class IS NULL OR vehicle_class = $2)
        ORDER BY code, (vehicle_class IS NOT NULL) DESC`, [codes, vc],
    )).rows;
    const byCode = new Map(rows.map((r) => [r.code, r]));
    for (const s of want) {
      const row = byCode.get(String(s && s.code || ''));
      if (!row) throw httpErr(400, 'unknown_surcharge', { code: s && s.code });
      let qty = s.qty === undefined || s.qty === null || s.qty === '' ? 1 : Number(s.qty);
      if (row.unit === 'per_ton' && (s.qty === undefined || s.qty === null || s.qty === '') && Number(input.tons) > 0) qty = Number(input.tons);
      if (!Number.isFinite(qty) || qty < 0 || qty > 1000) throw httpErr(400, 'invalid_surcharge_qty', { code: row.code });
      if (row.unit === 'per_trip') qty = Math.min(qty, 1) || 0;
      lines.push({ code: row.code, name_th: row.name_th, unit: row.unit, rate: Number(row.amount), qty, amount: r2(Number(row.amount) * qty) });
    }
  }
  const surchargeTotal = r2(lines.reduce((s, l) => s + l.amount, 0));
  const freight = r2(base + distanceCharge + surchargeTotal);
  const by = async (truckTier) => feeFor(await findFeeRule(c, { jobType: input.job_type || 'direct', carrierOrgId: input.carrier_org_id || null, truckTier }), freight);
  const fee = await by('general'); const reg = await by('regular');
  return {
    vehicle_class: vc,
    vehicle_name: VEHICLE_TH[vc],
    distance_km: r2(km),
    rule: { rule_id: rule.rule_id, min_km: Number(rule.min_km), max_km: num(rule.max_km), base_price: base, price_per_km: Number(rule.price_per_km) },
    base_price: base,
    distance_charge: distanceCharge,
    surcharges: lines,
    surcharge_total: surchargeTotal,
    freight_price: freight,
    fee,
    fee_regular: reg.fee_amount !== fee.fee_amount || reg.fee_percent !== fee.fee_percent ? reg : null,   // รถประจำใช้อัตราต่างจากรถทั่วไป
    provider_net: r2(freight - fee.fee_amount),
  };
}

module.exports = {
  transportFee, VEHICLE_CLASSES, VEHICLE_TH, JOB_TYPES, UNITS, httpErr, findRule, findFeeRule, feeFor, resolveFee, quote, jobTypes, feeOfJob, feeBoth, FEE_BASES,
};
