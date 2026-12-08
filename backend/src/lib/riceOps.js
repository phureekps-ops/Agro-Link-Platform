/**
 * ระบบรวบรวมข้าว ระยะ 2 (db/grant_rice_procurement_phase2.sql) — ใบชั่ง · ผลตรวจคุณภาพ 2 ระดับ · รวม/ผสม/สีล็อต ·
 * จุดรวบรวม · ไฟล์หลักฐาน
 *
 *   weightCheck(originNetKg, destNetKg, tolerancePct)   → { diffPercent, flag } — ฟังก์ชันล้วน ไม่ปรับยอดเอง
 *   readTicket(body) · readQualityTest(body) · readCenter(body) · readProcess(body)   ตรวจข้อมูลเข้า → { value } | { error }
 *   attachFiles(c, me, fileIds, target)                  ผูกไฟล์ที่ผู้เรียกอัปโหลดเอง (storage.file_object) กับรอบ/ล็อต
 *   processLots(c, me, v)                                สร้างล็อตใหม่จากล็อตต้นทาง (รวม/ผสม/สี/ปรับปรุง) + ตัดต้นทาง
 *   trace(c, lotId)                                      ล็อตต้นทางทั้งหมด (ย้อนกลับ) และล็อตปลายทาง (ไปข้างหน้า)
 *   centerStock(c, centerId)                             สต็อกปัจจุบัน / พื้นที่ว่างของจุดรวบรวม
 */
const RL = require('./riceLots');

const r2 = (n) => Math.round(Number(n) * 100) / 100;
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ค่าที่ตรวจได้ต่อระดับ (หน่วย % ทั้งหมด) */
const QUALITY_PARAMS = {
  paddy: ['moisture', 'foreign_matter', 'shrunken', 'damaged', 'red_kernel', 'purity'],
  milled: ['moisture', 'broken', 'whole', 'yellow', 'foreign_matter', 'chalky', 'damaged', 'purity'],
};
const CENTER_KINDS = ['coop_point', 'mill', 'warehouse', 'silo', 'milled_store', 'provincial_hub', 'export_staging'];
const PROCESSES = ['merge', 'blend', 'mill', 'clean'];

function weightCheck(originNetKg, destNetKg, tolerancePct) {
  const o = Number(originNetKg);
  const d = Number(destNetKg);
  if (!(o > 0) || !(d > 0)) return { diffPercent: null, flag: false };
  const diffPercent = Math.round((Math.abs(o - d) / o) * 100 * 1000) / 1000;
  return { diffPercent, flag: diffPercent > Number(tolerancePct) + 1e-9 };
}

const fileIdsOf = (v) => (Array.isArray(v) ? [...new Set(v.map(String))] : []);

function readTicket(b) {
  const v = {
    side: str(b.side), no: str(b.ticket_no), bridge: str(b.weighbridge) || null, gross: Number(b.gross_kg), tare: Number(b.tare_kg),
    at: b.weighed_at ? new Date(b.weighed_at) : new Date(), source: str(b.data_source) || 'manual', files: fileIdsOf(b.photo_file_ids),
  };
  if (!['origin', 'destination'].includes(v.side)) return { error: 'invalid_side' };
  if (v.no.length < 1 || v.no.length > 100) return { error: 'invalid_ticket_no' };
  if (v.bridge && v.bridge.length > 200) return { error: 'invalid_weighbridge' };
  if (!(v.gross > 0) || v.gross > 200000 || !(v.tare > 0) || v.tare >= v.gross) return { error: 'invalid_weights' };
  if (Number.isNaN(v.at.getTime()) || v.at.getTime() > Date.now() + 10 * 60e3) return { error: 'invalid_weighed_at' };
  if (!['manual', 'excel', 'api', 'serial'].includes(v.source)) return { error: 'invalid_data_source' };
  if (v.files.length > 8 || !v.files.every((f) => UUID_RE.test(f))) return { error: 'invalid_files' };
  return { value: v };
}

function readQualityTest(b, { levelDefault } = {}) {
  const v = {
    level: str(b.level) || levelDefault, result: str(b.result), name: str(b.inspector_name), instrument: str(b.instrument) || null,
    lab: str(b.lab_name) || null, at: b.tested_at ? new Date(b.tested_at) : new Date(), note: str(b.note) || null,
    files: fileIdsOf(b.photo_file_ids), labFiles: fileIdsOf(b.lab_report_file_ids), params: {},
  };
  if (!QUALITY_PARAMS[v.level]) return { error: 'invalid_level' };
  if (!['pass', 'fail'].includes(v.result)) return { error: 'invalid_result' };
  if (v.name.length < 2 || v.name.length > 200) return { error: 'inspector_name_required' };
  if (v.instrument && v.instrument.length > 200) return { error: 'invalid_instrument' };
  if (v.lab && v.lab.length > 200) return { error: 'invalid_lab_name' };
  if (Number.isNaN(v.at.getTime()) || v.at.getTime() > Date.now() + 10 * 60e3) return { error: 'invalid_tested_at' };
  if (v.note && v.note.length > 500) return { error: 'invalid_note' };
  const p = b.parameters && typeof b.parameters === 'object' && !Array.isArray(b.parameters) ? b.parameters : null;
  if (!p) return { error: 'parameters_required' };
  for (const [k, raw] of Object.entries(p)) {
    if (raw === null || raw === '') continue; // eslint-disable-line no-continue
    if (!QUALITY_PARAMS[v.level].includes(k)) return { error: 'invalid_parameter', parameter: k, allowed: QUALITY_PARAMS[v.level] };
    const n = Number(raw);
    if (!(n >= 0 && n <= 100)) return { error: 'invalid_parameter_value', parameter: k };
    v.params[k] = r2(n);
  }
  if (!Object.keys(v.params).length) return { error: 'parameters_required' };
  if (v.files.length + v.labFiles.length > 8 || ![...v.files, ...v.labFiles].every((f) => UUID_RE.test(f))) return { error: 'invalid_files' };
  return { value: v };
}

function readCenter(b) {
  const days = Array.isArray(b.receiving_days) ? b.receiving_days.map(Number) : [1, 2, 3, 4, 5, 6];
  const v = {
    name: str(b.name), kind: str(b.kind), address: str(b.address), province: str(b.province), capacity: Number(b.capacity_tons),
    unload: b.unload_tons_per_day === undefined || b.unload_tons_per_day === null || b.unload_tons_per_day === '' ? null : Number(b.unload_tons_per_day),
    days, open: str(b.open_time) || '08:00', close: str(b.close_time) || '17:00', weighbridge: b.has_weighbridge === true,
    dryer: b.has_dryer === true, cleaner: b.has_cleaner === true, crossDock: b.cross_docking === true, note: str(b.note) || null,
  };
  if (v.name.length < 2 || v.name.length > 200) return { error: 'invalid_center_name' };
  if (!CENTER_KINDS.includes(v.kind)) return { error: 'invalid_center_kind' };
  if (v.address.length < 5 || v.address.length > 500) return { error: 'invalid_address' };
  if (v.province.length < 2 || v.province.length > 100) return { error: 'invalid_province' };
  if (!(v.capacity > 0) || v.capacity > 1e7) return { error: 'invalid_capacity' };
  if (v.unload !== null && !(v.unload > 0 && v.unload <= 1e6)) return { error: 'invalid_unload_rate' };
  if (!days.length || !days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7)) return { error: 'invalid_receiving_days' };
  if (!/^\d{2}:\d{2}$/.test(v.open) || !/^\d{2}:\d{2}$/.test(v.close) || v.open >= v.close) return { error: 'invalid_receiving_hours' };
  if (v.note && v.note.length > 500) return { error: 'invalid_note' };
  return { value: v };
}

function readProcess(b) {
  const v = {
    process: str(b.process), sources: Array.isArray(b.sources) ? b.sources : [], output: Number(b.output_qty),
    at: b.processed_at ? new Date(b.processed_at) : new Date(), place: str(b.place), responsible: str(b.responsible),
    note: str(b.note) || null, centerId: str(b.center_id) || null,
  };
  if (!PROCESSES.includes(v.process)) return { error: 'invalid_process' };
  if (!v.sources.length || v.sources.length > 30) return { error: 'sources_required' };
  const seen = new Set();
  v.sources = v.sources.map((s) => ({ lotId: str(s && s.lot_id), qty: Number(s && s.qty) }));
  for (const s of v.sources) {
    if (!UUID_RE.test(s.lotId) || seen.has(s.lotId)) return { error: 'invalid_sources' };
    seen.add(s.lotId);
    if (!(s.qty > 0)) return { error: 'invalid_source_qty' };
  }
  v.input = r2(v.sources.reduce((t, s) => t + s.qty, 0));
  if (!(v.output > 0) || v.output > v.input + 1e-9) return { error: 'invalid_output_qty', input: v.input };
  if (Number.isNaN(v.at.getTime()) || v.at.getTime() > Date.now() + 10 * 60e3) return { error: 'invalid_processed_at' };
  if (v.place.length < 2 || v.place.length > 300) return { error: 'place_required' };
  if (v.responsible.length < 2 || v.responsible.length > 200) return { error: 'responsible_required' };
  if (v.centerId && !UUID_RE.test(v.centerId)) return { error: 'center_not_found' };
  return { value: v };
}

class OpsError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}

/** ผูกไฟล์ (ต้องเป็นไฟล์ที่องค์กรนี้อัปโหลดเอง และยังไม่เคยผูกที่อื่น) */
async function attachFiles(c, me, fileIds, { roundId = null, lotId = null, kind }) {
  for (const id of fileIds) {
    // eslint-disable-next-line no-await-in-loop
    const f = (await c.query(
      `SELECT f.file_id, a.file_id AS attached FROM storage.file_object f LEFT JOIN procurement.rice_attachment a ON a.file_id = f.file_id
        WHERE f.file_id = $1 AND ((f.owner_subject_type = 'organization' AND f.owner_subject_id = $2::uuid)
                                  OR ($2::uuid IS NULL AND f.owner_subject_type = 'platform'))`,
      [id, me],
    )).rows[0];
    if (!f) throw new OpsError(400, 'file_not_found', { file_id: id });
    if (f.attached) throw new OpsError(409, 'file_already_attached', { file_id: id });
    // eslint-disable-next-line no-await-in-loop
    await c.query(
      'INSERT INTO procurement.rice_attachment (file_id, round_id, lot_id, kind, attached_by) VALUES ($1, $2, $3, $4, $5)',
      [id, roundId, lotId, kind, me || '00000000-0000-0000-0000-000000000000'],
    );
  }
}

async function centerStock(c, centerId) {
  const r = (await c.query(
    `SELECT cc.capacity_tons, COALESCE(SUM(l.on_hand) FILTER (WHERE l.status = 'active'), 0) AS stock
       FROM procurement.rice_collection_center cc LEFT JOIN procurement.rice_lot l ON l.center_id = cc.center_id
      WHERE cc.center_id = $1 GROUP BY cc.capacity_tons`, [centerId],
  )).rows[0];
  if (!r) return null;
  return { capacity: Number(r.capacity_tons), stock: Number(r.stock), free: r2(Number(r.capacity_tons) - Number(r.stock)) };
}

/** ล็อตต้องอยู่ในจุดรวบรวมของเจ้าของ และไม่เกินความจุ (addTons = ปริมาณที่จะเพิ่มเข้าจุดนี้) */
async function checkCenter(c, me, centerId, addTons) {
  const cc = (await c.query(
    'SELECT center_id FROM procurement.rice_collection_center WHERE center_id = $1 AND org_id = $2 AND active', [centerId, me],
  )).rows[0];
  if (!cc) throw new OpsError(400, 'center_not_found');
  const s = await centerStock(c, centerId);
  if (s.stock + Number(addTons) > s.capacity + 1e-9) throw new OpsError(409, 'center_over_capacity', { free: s.free, capacity: s.capacity });
}

/**
 * รวม/ผสม/สี/ปรับปรุง → ล็อตใหม่ (ต้องตรวจคุณภาพใหม่) · ตัดล็อตต้นทางตามปริมาณที่ใช้ (ใช้ได้เฉพาะส่วนที่ขายได้)
 *   merge  ชนิด/พันธุ์/รูปแบบเดียวกันทุกล็อต (รวมกองเดียว)
 *   blend  รูปแบบเดียวกัน ต่างชนิด/พันธุ์ได้ — ต้องบอกชนิดของล็อตใหม่
 *   mill   ข้าวเปลือกทั้งหมด → ข้าวสาร
 *   clean  ปรับปรุงคุณภาพ (ล็อตเดียวหรือหลายล็อตชนิดเดียวกัน) รูปแบบ/ชนิดเดิม
 */
async function processLots(c, me, v, out) {
  const lots = [];
  for (const s of v.sources) {
    // eslint-disable-next-line no-await-in-loop
    const l = (await c.query('SELECT * FROM procurement.rice_lot WHERE lot_id = $1 AND supplier_org_id = $2 FOR UPDATE', [s.lotId, me])).rows[0];
    if (!l) throw new OpsError(400, 'lot_not_found', { lot_id: s.lotId });
    if (l.status !== 'active') throw new OpsError(409, 'lot_closed', { lot_no: l.lot_no });
    if (l.quality_status === 'failed' && v.process !== 'clean') throw new OpsError(409, 'lot_quality_failed', { lot_no: l.lot_no });
    if (s.qty > RL.freeOf(l) + 1e-9) throw new OpsError(409, 'insufficient_free_stock', { lot_no: l.lot_no, free_stock: RL.freeOf(l) });
    lots.push(l);
  }
  const forms = new Set(lots.map((l) => l.product_form));
  const types = new Set(lots.map((l) => l.rice_type));
  const varieties = new Set(lots.map((l) => l.variety || ''));
  let form = lots[0].product_form;
  let riceType = lots[0].rice_type;
  let variety = lots[0].variety;
  if (v.process === 'merge' || v.process === 'clean') {
    if (forms.size > 1 || types.size > 1 || varieties.size > 1) throw new OpsError(409, 'mixed_lots_need_blend');
  } else if (v.process === 'blend') {
    if (forms.size > 1) throw new OpsError(409, 'blend_forms_differ');
    if (!RL.RICE_TYPES.includes(out.riceType)) throw new OpsError(400, 'invalid_rice_type');
    riceType = out.riceType;
    variety = out.variety || null;
  } else if (v.process === 'mill') {
    if (forms.size > 1 || form !== 'paddy') throw new OpsError(409, 'mill_needs_paddy');
    if (types.size > 1 && !RL.RICE_TYPES.includes(out.riceType)) throw new OpsError(409, 'mixed_lots_need_blend');
    form = 'milled';
    if (out.riceType && RL.RICE_TYPES.includes(out.riceType)) riceType = out.riceType;
  }
  if (v.centerId) await checkCenter(c, me, v.centerId, v.output);
  const child = await RL.createLot(c, me, {
    form, riceType, variety, season: out.season || lots[0].harvest_season, warehouse: out.warehouse, address: out.address,
    province: out.province, onHand: v.output, moisture: out.moisture, quality: out.quality || {}, asking: out.asking,
    availableFrom: out.availableFrom, note: out.note,
  }, { reason: `สร้างจาก${{ merge: 'การรวมล็อต', blend: 'การผสมล็อต', mill: 'การสีข้าวเปลือก', clean: 'การปรับปรุงคุณภาพ' }[v.process]} ${lots.map((l) => l.lot_no).join(', ')}` });
  await c.query('UPDATE procurement.rice_lot SET origin_kind = $2, center_id = $3 WHERE lot_id = $1', [child.lot_id, v.process, v.centerId]);
  for (let i = 0; i < lots.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await RL.move(c, lots[i].lot_id, 'consume', { qty: v.sources[i].qty, refType: 'rice_lot', refId: child.lot_id, actorId: me, reason: `ใช้ผลิตล็อต ${child.lot_no}` });
    // eslint-disable-next-line no-await-in-loop
    await c.query('INSERT INTO procurement.rice_lot_source (child_lot_id, parent_lot_id, qty_used) VALUES ($1, $2, $3)', [child.lot_id, lots[i].lot_id, v.sources[i].qty]);
  }
  const loss = r2(((v.input - v.output) / v.input) * 100);
  await c.query(
    `INSERT INTO procurement.rice_lot_process (child_lot_id, process, input_qty, output_qty, loss_percent, processed_at, place, responsible, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [child.lot_id, v.process, v.input, v.output, loss, v.at.toISOString(), v.place, v.responsible, v.note],
  );
  return { child, loss_percent: loss };
}

/** สายล็อต: ต้นทางทั้งหมด (ancestors) และปลายทาง (descendants) พร้อมปริมาณที่ใช้ — จำกัด 10 ชั้น */
async function trace(c, lotId) {
  const cols = `l.lot_id, l.lot_no, l.supplier_org_id, l.product_form, l.rice_type, l.variety, l.origin_kind, l.quality_status, l.verification`;
  const up = (await c.query(
    `WITH RECURSIVE t(child, parent, qty, depth) AS (
       SELECT child_lot_id, parent_lot_id, qty_used, 1 FROM procurement.rice_lot_source WHERE child_lot_id = $1
       UNION ALL
       SELECT s.child_lot_id, s.parent_lot_id, s.qty_used, t.depth + 1 FROM procurement.rice_lot_source s JOIN t ON s.child_lot_id = t.parent WHERE t.depth < 10)
     SELECT t.child, t.parent, t.qty, t.depth, ${cols}, o.org_name AS supplier_name FROM t
       JOIN procurement.rice_lot l ON l.lot_id = t.parent JOIN identity.organization o ON o.org_id = l.supplier_org_id
      ORDER BY t.depth, l.lot_no`, [lotId],
  )).rows;
  const down = (await c.query(
    `WITH RECURSIVE t(child, parent, qty, depth) AS (
       SELECT child_lot_id, parent_lot_id, qty_used, 1 FROM procurement.rice_lot_source WHERE parent_lot_id = $1
       UNION ALL
       SELECT s.child_lot_id, s.parent_lot_id, s.qty_used, t.depth + 1 FROM procurement.rice_lot_source s JOIN t ON s.parent_lot_id = t.child WHERE t.depth < 10)
     SELECT t.child, t.parent, t.qty, t.depth, ${cols} FROM t JOIN procurement.rice_lot l ON l.lot_id = t.child ORDER BY t.depth, l.lot_no`, [lotId],
  )).rows;
  const proc = (await c.query(
    `SELECT p.child_lot_id, p.process, p.input_qty, p.output_qty, p.loss_percent, p.processed_at, p.place, p.responsible, p.note
       FROM procurement.rice_lot_process p WHERE p.child_lot_id = ANY($1::uuid[])`,
    [[lotId, ...up.map((x) => x.child), ...down.map((x) => x.child)]],
  )).rows;
  return { sources: up, products: down, processes: proc };
}

module.exports = {
  QUALITY_PARAMS, CENTER_KINDS, PROCESSES, OpsError, weightCheck, readTicket, readQualityTest, readCenter, readProcess,
  attachFiles, centerStock, checkCenter, processLots, trace,
};
