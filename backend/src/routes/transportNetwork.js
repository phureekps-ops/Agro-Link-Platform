const express = require('express');

const { withSessionContext } = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const RD = require('../lib/roadDistance');
const FP = require('../lib/freightPricing');

/**
 * AgroLink Transport Network ระยะ 1 (db/grant_transport_network_p1.sql) · mount ที่ /transport-network
 * ใช้ได้ทุกบัญชีที่เข้าสู่ระบบ (เกษตรกร องค์กร ทีมงาน)
 *   GET  /transport-network/pricing-options        ประเภทรถ + ค่าบริการเพิ่มเติมที่ใช้งาน + ระบบระยะทางถนนพร้อมหรือไม่
 *   POST /transport-network/freight/calculate      { origin:{lat,lng}, destination:{lat,lng}, vehicle_class, surcharges?:[{code,qty?}], tons? }
 *        → ระยะทางถนน (OSRM · ไม่พร้อม = ค่าประมาณ) + ราคาค่าขนส่ง + ค่าธรรมเนียม AgroLink + ยอดสุทธิผู้ขนส่ง
 */
const router = express.Router();
router.use(requireAuth);

const db = (req, fn) => withSessionContext(req.subject.subjectType, req.subject.subjectId, fn);
const send = (res, next, err) => (err && err.body && Number.isInteger(err.status) ? res.status(err.status).json(err.body) : next(err));

router.get('/pricing-options', async (req, res, next) => {
  try {
    const out = await db(req, async (c) => {
      const surcharges = (await c.query(
        `SELECT code, name_th, unit, amount, vehicle_class FROM procurement.freight_surcharge WHERE active ORDER BY name_th`,
      )).rows.map((r) => ({ ...r, amount: Number(r.amount) }));
      const priced = new Set((await c.query(
        `SELECT DISTINCT vehicle_class FROM procurement.freight_pricing_rule
          WHERE active AND effective_from <= (now() AT TIME ZONE 'Asia/Bangkok')::date
            AND (effective_to IS NULL OR effective_to >= (now() AT TIME ZONE 'Asia/Bangkok')::date)`,
      )).rows.map((r) => r.vehicle_class));
      return {
        vehicle_classes: FP.VEHICLE_CLASSES.map((code) => ({ code, name_th: FP.VEHICLE_TH[code], priced: priced.has(code) })),
        surcharges,
        road_distance: RD.enabled() ? 'osrm' : 'estimate',
        service_fees: Object.entries(await FP.serviceFees(c)).map(([key, fee_percent]) => ({ key, name_th: FP.SERVICE_TH[key], fee_percent })),   // ค่าธรรมเนียมผู้ขนส่งตามบริการ (แอดมินตั้ง)
      };
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

router.post('/freight/calculate', async (req, res, next) => {
  const b = req.body || {};
  try {
    const out = await db(req, async (c) => {
      const road = await RD.route(c, b.origin, b.destination);
      const q = await FP.quote(c, {
        vehicle_class: b.vehicle_class, distance_km: road.distance_km, surcharges: b.surcharges, tons: b.tons, job_type: 'direct',
      });
      return { route: road, estimate: road.source === 'estimate', ...q };
    });
    res.json(out);
  } catch (err) { send(res, next, err); }
});

module.exports = router;
