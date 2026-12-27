/**
 * การเงินขนส่ง (ระบบขนส่งรวม ช่วง 9 — db/grant_logistics_finance_lg9.sql) — คำนวณและบันทึกผล เงินจ่ายตรงระหว่างคู่สัญญา
 *   สัญญาราคา   contracts / proposeContract / answerContract / endContract · priceFor (ใช้ตอนเรียกรถ)
 *   ค่าใช้จ่ายเพิ่ม proposeExtra → decideExtra (ผู้ว่าจ้าง)          ต้องมีหลักฐาน ผู้ขอกับผู้อนุมัติคนละฝ่าย
 *   เคลมสินค้า   claimable / openClaim → respondClaim → decideClaim   พักเฉพาะยอดที่เคลม
 *   ยอดค้างจ่าย  settlements / detail · pay → confirm / reject · received   เลขอ้างอิงซ้ำ = รายการเดิม
 *   ทีมงาน      prepare (ปรับปรุงยอด · จ่ายส่วนแบ่ง) → decideRequest ผู้เตรียมกับผู้อนุมัติต้องคนละคน
 * ยอดรวมคิดจากบรรทัดใน settlement_line ที่ฐานข้อมูลสร้าง (logistics.settle_sync) เท่านั้น — โค้ดนี้ไม่เขียนยอดเอง
 */
const WP = require('./workProof');
const NT = require('./workNotify');
const BK = require('./backup');
const FP = require('./freightPricing');
const { fail, str, n, needUuid, isDate, CARGO, PROVINCES } = require('./logisticsCommon');

const EXTRA = { waiting: 'ค่ารอเกินเวลา', toll: 'ค่าทางด่วน', extra_stop: 'ค่าจุดเพิ่ม', power: 'ค่าไฟตู้เย็น', yard: 'ค่าลาน', equipment_return: 'ค่าคืนตู้/หาง', handling: 'ค่าขึ้น-ลงสินค้า', other: 'ค่าใช้จ่ายอื่น' };
const KIND_TH = { freight: 'ค่าขนส่ง', extra: 'ค่าใช้จ่ายเพิ่ม', backup_pay: 'ค่าตอบแทนรถสำรอง', prior_leg: 'ค่าขนส่งช่วงรถเดิม', penalty: 'ค่าปรับตามสัญญา', penalty_share: 'ส่วนของรถสำรองจากค่าปรับ', claim: 'ชดใช้สินค้าเสียหาย' };
const STATE_TH = { due: 'รอจ่าย', overdue: 'เกินกำหนด', held: 'พักยอดระหว่างเคลม', paid: 'จ่ายครบ', refund_due: 'ต้องคืนเงิน' };
const SHARE_TH = { queue: 'คิวรถ', route: 'เส้นทางประจำ', hub: 'ศูนย์รับส่งสินค้า', member: 'ค่าสมาชิกรถ (เจ้าของคิว)' };
const BKK = `(now() AT TIME ZONE 'Asia/Bangkok')::date`;
const bad = (field) => fail(400, 'invalid_input', { field });
/** จำนวนเงิน 2 ตำแหน่ง — ปัดครึ่งขึ้นที่สตางค์จากข้อความทศนิยม ไม่ใช้เลขฐานสอง */
function money(v, field = 'amount', { max = 1e8, zero = false } = {}) {
  const x = str(v); if (!/^\d{1,9}(\.\d{1,6})?$/.test(x)) bad(field);
  const [a, b = ''] = x.split('.'); const d = b.padEnd(3, '0'); const s = Number(a) * 100 + Number(d.slice(0, 2)) + (Number(d[2]) >= 5 ? 1 : 0);
  if (!(zero ? s >= 0 : s > 0) || s / 100 > max) bad(field); return s / 100;
}
const text = (v, field, lo, hi) => { const x = str(v); if (x.length < lo || x.length > hi) (field === 'reason' && x.length < lo ? fail(400, 'reason_required') : bad(field)); return x || null; };
const baht = (x) => Number(x).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const settings = async (c) => (await c.query('SELECT default_pay_days, claim_days, response_hours FROM logistics.transport_settings')).rows[0];
/** me = { type: organization|farmer|platform, id, actor } */
const isMe = (me, org, farmer) => (me.type === 'organization' ? org === me.id : me.type === 'farmer' && farmer === me.id);
const requesterCol = (me) => (me.type === 'farmer' ? 'requester_farmer_id' : 'requester_org_id');
async function jobOf(c, id, me, lock = true) {
  needUuid(id, 'job_not_found'); const j = (await c.query(`SELECT * FROM procurement.transport_job WHERE job_id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0]; if (!j) fail(404, 'job_not_found');
  const role = me.type === 'platform' ? 'platform' : isMe(me, j.requester_org_id, j.requester_farmer_id) ? 'requester' : me.type === 'organization' && j.carrier_org_id === me.id ? 'carrier' : null; if (!role) fail(404, 'job_not_found'); return { j, role };
}
const W = (j) => ({ kind: 'transport_job', id: j.job_id });
const REQ = (j) => ({ org: j.requester_org_id, farmer: j.requester_farmer_id });

// ---------------------------------------------------------------- สัญญาราคา
const CONTRACT = `SELECT r.contract_id, r.contract_no, r.ref_no, r.requester_org_id, q.org_name AS requester_name, r.carrier_org_id, k.org_name AS carrier_name, r.origin_province, r.dest_province, r.vehicle_class, r.cargo_types, r.price_type, r.price::float8 AS price, r.min_price::float8 AS min_price, r.pay_days,
    to_char(r.valid_from, 'YYYY-MM-DD') AS valid_from, to_char(r.valid_until, 'YYYY-MM-DD') AS valid_until, r.note, r.status, r.proposed_side, r.answered_at, r.created_at, (r.status = 'active' AND r.valid_until < ${BKK}) AS expired, (SELECT count(*)::int FROM procurement.transport_job j WHERE j.contract_id = r.contract_id AND j.status <> 'cancelled') AS jobs
  FROM logistics.rate_contract r JOIN identity.organization q ON q.org_id = r.requester_org_id JOIN identity.organization k ON k.org_id = r.carrier_org_id`;
const contractRow = (r) => ({ ...r, vehicle_name: FP.VEHICLE_TH[r.vehicle_class] });
const contracts = async (c, org) => (await c.query(`${CONTRACT} WHERE $1::uuid IS NULL OR $1 IN (r.requester_org_id, r.carrier_org_id) ORDER BY (r.status = 'proposed') DESC, r.created_at DESC LIMIT 300`, [org])).rows.map((r) => ({ ...contractRow(r), my_side: org ? (r.requester_org_id === org ? 'requester' : 'carrier') : null }));
async function proposeContract(c, me, b) {
  if (me.type !== 'organization') fail(403, 'organization_required'); const side = str(b.side); if (!['requester', 'carrier'].includes(side)) bad('side');
  // คู่สัญญาต้องเคยทำงานหรือเสนอราคากันมาก่อน หรือระบุรหัสองค์กรตรง — ไม่เปิดรายชื่อผู้ใช้ทั้งระบบ
  needUuid(b.other_org_id, 'partner_not_found'); const other = (await c.query(`SELECT org_id, procurement.is_transport_provider(org_id) AS provider, procurement.is_demo_org(org_id) = procurement.is_demo_org($2) AS same FROM identity.organization WHERE org_id = $1 AND kyb_status = 'Verified'`, [b.other_org_id, me.id])).rows[0];
  if (!other || !other.same || other.org_id === me.id) fail(404, 'partner_not_found'); const [req, car] = side === 'requester' ? [me.id, other.org_id] : [other.org_id, me.id]; if (!(await c.query('SELECT procurement.is_transport_provider($1) AS ok', [car])).rows[0].ok) fail(409, 'carrier_not_eligible');
  const v = { origin_province: str(b.origin_province), dest_province: str(b.dest_province), vehicle_class: str(b.vehicle_class), price_type: str(b.price_type) }; for (const k of ['origin_province', 'dest_province']) if (!PROVINCES.includes(v[k])) bad(k); if (!FP.VEHICLE_CLASSES.includes(v.vehicle_class)) bad('vehicle_class'); if (!['per_trip', 'per_ton'].includes(v.price_type)) bad('price_type');
  const cargo = Array.isArray(b.cargo_types) ? [...new Set(b.cargo_types)] : []; if (cargo.some((x) => !CARGO.includes(x))) bad('cargo_types'); const days = Number(b.pay_days); if (str(b.pay_days) === '' || !Number.isInteger(days) || days < 0 || days > 120) bad('pay_days');
  const from = str(b.valid_from); const until = str(b.valid_until); if (!isDate(from)) bad('valid_from'); if (!isDate(until) || until < from || until < new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10)) bad('valid_until');
  const r = (await c.query(`INSERT INTO logistics.rate_contract (requester_org_id, carrier_org_id, ref_no, origin_province, dest_province, vehicle_class, cargo_types, price_type, price, min_price, pay_days, valid_from, valid_until, note, proposed_side, proposed_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING contract_id, contract_no, status`,
    [req, car, text(b.ref_no, 'ref_no', 0, 100), v.origin_province, v.dest_province, v.vehicle_class, cargo, v.price_type, money(b.price, 'price', { max: 1e7 }), str(b.min_price) ? money(b.min_price, 'min_price', { max: 1e7 }) : null, days, from, until, text(b.note, 'note', 0, 500), side, me.actor])).rows[0];
  await NT.add(c, { org: other.org_id }, { kind: 'transport_job', id: r.contract_id }, `สัญญาราคาขนส่ง ${r.contract_no}: ขอให้ตรวจและตอบรับ`, `${v.origin_province} → ${v.dest_province}`); return r;
}
const lockContract = async (c, id, me) => { needUuid(id, 'contract_not_found'); const r = (await c.query('SELECT * FROM logistics.rate_contract WHERE contract_id = $1 FOR UPDATE', [id])).rows[0]; if (!r || me.type !== 'organization' || ![r.requester_org_id, r.carrier_org_id].includes(me.id)) fail(404, 'contract_not_found'); return r; };
async function answerContract(c, id, me, accept) {
  const r = await lockContract(c, id, me); if (r.status !== 'proposed') fail(409, 'contract_answered', { status: r.status }); if (r[`${r.proposed_side}_org_id`] === me.id) fail(409, 'waiting_other_party');
  await c.query('UPDATE logistics.rate_contract SET status = $2, answered_by = $3, answered_at = now() WHERE contract_id = $1', [id, accept ? 'active' : 'rejected', me.actor]); return { ok: true, status: accept ? 'active' : 'rejected' };
}
async function endContract(c, id, me) {
  const r = await lockContract(c, id, me); if (!['proposed', 'active'].includes(r.status)) fail(409, 'contract_ended'); await c.query(`UPDATE logistics.rate_contract SET status = 'ended', ended_by = $2, ended_at = now() WHERE contract_id = $1`, [id, me.actor]); return { ok: true };   // งานที่เรียกไว้แล้วใช้ราคาเดิมต่อ
}
/** สัญญาที่ใช้กับงานนี้ได้ หรือเหตุผลที่ใช้ไม่ได้ */
async function contractFor(c, id, me, p) {
  if (!str(id)) return null; needUuid(id, 'contract_not_found'); const r = (await c.query('SELECT *, to_char(valid_from, \'YYYY-MM-DD\') AS vf, to_char(valid_until, \'YYYY-MM-DD\') AS vu FROM logistics.rate_contract WHERE contract_id = $1', [id])).rows[0]; if (!r || me.type !== 'organization' || r.requester_org_id !== me.id) fail(404, 'contract_not_found');
  if (r.status !== 'active') fail(409, 'contract_not_active'); const why = p.mode !== 'fixed' ? 'pricing_mode' : p.day < r.vf || p.day > r.vu ? 'pickup_date' : p.o.province !== r.origin_province ? 'origin_province' : p.d.province !== r.dest_province ? 'dest_province' : p.vc !== r.vehicle_class ? 'vehicle_class' : r.cargo_types.length && !r.cargo_types.includes(p.cargoType) ? 'cargo_type' : null;
  if (why) fail(409, 'contract_not_applicable', { field: why }); return r;
}
/** ใบเสนอราคาตามสัญญา: ค่าเที่ยวตามสัญญา + ค่าบริการเพิ่มที่เลือก */
function contractQuote(q, r, tons) {
  const cents = r.price_type === 'per_ton' ? Math.round(Math.round(Number(r.price) * 100) * Math.round(tons * 1000) / 1000) : Math.round(Number(r.price) * 100); const trip = Math.max(cents, Math.round(Number(r.min_price || 0) * 100)) / 100;
  return { ...q, base_price: trip, distance_charge: 0, freight_price: Math.round((trip + q.surcharge_total) * 100) / 100, contract: { contract_id: r.contract_id, contract_no: r.contract_no, ref_no: r.ref_no, price_type: r.price_type, price: Number(r.price), min_price: n(r.min_price), pay_days: r.pay_days } };
}

// ---------------------------------------------------------------- ค่าใช้จ่ายเพิ่ม
async function extras(c, jobIds) {
  const rows = (await c.query(`SELECT e.*, j.job_no, o.org_name AS carrier_name FROM logistics.work_extra e JOIN procurement.transport_job j ON j.job_id = e.job_id JOIN identity.organization o ON o.org_id = e.carrier_org_id WHERE e.job_id = ANY($1::uuid[]) ORDER BY e.created_at DESC`, [jobIds])).rows; const f = await WP.filesOf(c, 'extra', rows.map((r) => r.extra_id));
  return rows.map((r) => ({ extra_id: r.extra_id, job_id: r.job_id, job_no: r.job_no, carrier_name: r.carrier_name, code: r.code, code_th: EXTRA[r.code], detail: r.detail, qty: n(r.qty), rate: n(r.rate), amount: n(r.amount), status: r.status, approved_amount: n(r.approved_amount), decision_note: r.decision_note, decided_at: r.decided_at, created_at: r.created_at, files: f(r.extra_id) }));
}
async function proposeExtra(c, id, me, b) {
  const { j, role } = await jobOf(c, id, me); if (role !== 'carrier') fail(403, 'carrier_only'); if (!['picked_up', 'in_transit', 'delivered', 'completed'].includes(j.status)) fail(409, 'job_not_active');
  if (j.completed_at && Date.now() - new Date(j.completed_at).getTime() > (await settings(c)).claim_days * 864e5) fail(409, 'extra_window_closed'); const code = str(b.code); if (!EXTRA[code]) bad('code');
  if(j.source_type==='local' && j.quote?.local_goods && ['waiting','extra_stop'].includes(code)){
    const price=code==='waiting'?j.quote.wait_per_15:j.quote.extra_stop_rate;
    if(!(Number(price)>0)||Number(b.rate)!==Number(price))bad('rate');
    if(!Number.isInteger(Number(b.qty||1)))bad('qty');
  }
  const files = WP.readFiles(b.files, { pdf: true }); if (!files.length) fail(400, 'evidence_required'); const detail = text(b.detail, 'detail', code === 'other' ? 3 : 0, 500);
  const e = (await c.query('INSERT INTO logistics.work_extra (job_id, carrier_org_id, code, detail, qty, rate, proposed_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING extra_id, amount::float8 AS amount, status', [j.job_id, me.id, code, detail, money(b.qty === undefined || b.qty === '' ? 1 : b.qty, 'qty', { max: 9999 }), money(b.rate, 'rate', { max: 1e6 }), me.actor])).rows[0];
  await WP.saveFiles(c, 'extra', e.extra_id, files, me.actor); await NT.add(c, REQ(j), W(j), `${j.job_no}: ผู้ขนส่งขอ${EXTRA[code]} ${baht(e.amount)} บาท`, `${detail || ''}\nตรวจหลักฐานแล้วอนุมัติหรือไม่อนุมัติในหน้าการเงินขนส่ง`.trim()); return e;
}
async function decideExtra(c, id, me, b) {
  needUuid(id, 'extra_not_found'); const j0 = (await c.query('SELECT job_id FROM logistics.work_extra WHERE extra_id = $1', [id])).rows[0]; if (!j0) fail(404, 'extra_not_found'); const { j, role } = await jobOf(c, j0.job_id, me); const e = (await c.query('SELECT * FROM logistics.work_extra WHERE extra_id = $1 FOR UPDATE', [id])).rows[0];
  if (b.withdraw === true) { if (role !== 'carrier' || e.carrier_org_id !== me.id) fail(403, 'carrier_only'); if (e.status !== 'proposed') fail(409, 'extra_decided', { status: e.status }); await c.query(`UPDATE logistics.work_extra SET status = 'withdrawn', decided_at = now() WHERE extra_id = $1`, [id]); return { ok: true, status: 'withdrawn' }; }
  if (role !== 'requester') fail(403, 'requester_only'); if (e.status !== 'proposed') fail(409, 'extra_decided', { status: e.status }); if (typeof b.approve !== 'boolean') bad('approve'); if (e.proposed_by === me.actor) fail(409, 'approver_must_differ');
  const amt = b.approve ? (str(b.amount) ? money(b.amount) : Number(e.amount)) : null; if (amt > Number(e.amount)) fail(400, 'invalid_amount', { max: Number(e.amount) }); const note = text(b.note, b.approve && amt === Number(e.amount) ? 'note' : 'reason', b.approve && amt === Number(e.amount) ? 0 : 3, 500);
  await c.query('UPDATE logistics.work_extra SET status = $2, approved_amount = $3, decided_by = $4, decided_at = now(), decision_note = $5 WHERE extra_id = $1', [id, b.approve ? 'approved' : 'rejected', amt, me.actor, note]);
  await NT.add(c, { org: e.carrier_org_id }, W(j), `${j.job_no}: ${EXTRA[e.code]} — ${b.approve ? `อนุมัติ ${baht(amt)} บาท` : 'ไม่อนุมัติ'}`, note || ''); return { ok: true, status: b.approve ? 'approved' : 'rejected', approved_amount: amt };
}

// ---------------------------------------------------------------- เคลมสินค้าเสียหายรายล็อต
/** ล็อตของงานพร้อมยอดที่บันทึกตอนส่ง และยอดที่เคลมไปแล้ว */
async function claimable(c, j) {
  const lots = (await c.query(`SELECT l.lot_id, l.lot_no, l.product, l.unit, l.quantity::float8 AS quantity, COALESCE(sum(x.qty_damaged), 0)::float8 AS damaged, COALESCE(sum(x.qty_rejected), 0)::float8 AS rejected, COALESCE(sum(x.qty_missing), 0)::float8 AS missing FROM logistics.work_lot l LEFT JOIN logistics.work_stop_lot x ON x.lot_id = l.lot_id AND EXISTS (SELECT 1 FROM logistics.work_stop s WHERE s.stop_id = x.stop_id AND s.kind = 'delivery') WHERE l.job_id = $1 GROUP BY l.lot_id ORDER BY l.lot_no`, [j.job_id])).rows;
  if (!lots.length) { const p = (await c.query(`SELECT COALESCE(sum(qty_damaged), 0)::float8 AS damaged, COALESCE(sum(qty_rejected), 0)::float8 AS rejected, COALESCE(sum(qty_missing), 0)::float8 AS missing FROM logistics.work_proof WHERE work_kind = 'transport_job' AND work_id = $1 AND stage = 'delivery'`, [j.job_id])).rows[0]; lots.push({ lot_id: null, lot_no: '-', product: j.cargo_desc, unit: j.quantity ? j.quantity_unit || 'หน่วย' : 'ตัน', quantity: Number(j.quantity || j.weight_tons), ...p }); }
  const used = new Map(); for (const r of (await c.query(`SELECT lines FROM logistics.cargo_claim WHERE job_id = $1 AND status IN ('open', 'disputed', 'approved')`, [j.job_id])).rows) for (const l of r.lines) used.set(l.lot_no, (used.get(l.lot_no) || 0) + l.qty);
  return lots.map((l) => ({ ...l, claimed: used.get(l.lot_no) || 0 }));
}
async function openClaim(c, id, me, b) {
  const { j, role } = await jobOf(c, id, me); if (role !== 'requester') fail(403, 'requester_only'); if (!['delivered', 'completed'].includes(j.status)) fail(409, 'not_delivered'); const cfg = await settings(c); if (Date.now() - new Date(j.delivered_at).getTime() > cfg.claim_days * 864e5) fail(409, 'claim_window_closed', { days: cfg.claim_days });
  const reason = text(b.reason, 'reason', 3, 1000); const files = WP.readFiles(b.files, { pdf: true }); const lots = await claimable(c, j); const list = Array.isArray(b.lines) ? b.lines : []; if (!list.length || list.length > 100) bad('lines'); const seen = new Set();
  const lines = list.map((x) => {
    const l = lots.find((y) => y.lot_no === str(x && x.lot_no) || (lots.length === 1 && !str(x && x.lot_no))) || fail(404, 'lot_not_found', { lot_no: str(x && x.lot_no) }); if (seen.has(l.lot_no)) bad('lines'); seen.add(l.lot_no); const kind = str(x.kind) || 'damaged'; if (!['damaged', 'missing', 'rejected'].includes(kind)) bad('kind');
    const q = Math.round(Number(x.qty) * 1000) / 1000; if (!(q > 0)) bad('qty'); if (l.claimed + q > l.quantity + 1e-6) fail(409, 'over_lot_quantity', { lot_no: l.lot_no, max: Math.round((l.quantity - l.claimed) * 1000) / 1000 });
    const price = money(x.unit_price, 'unit_price', { max: 1e6 }); return { lot_no: l.lot_no, lot_id: l.lot_id, product: l.product, unit: l.unit, kind, qty: q, unit_price: price, amount: Math.round(Math.round(price * 100) * Math.round(q * 1000) / 1000) / 100 };
  });
  const amount = Math.round(lines.reduce((a, l) => a + l.amount * 100, 0)) / 100; if (!(amount > 0)) bad('unit_price');
  if (!files.length && !(await c.query(`SELECT 1 FROM logistics.work_file f JOIN logistics.work_proof p ON f.owner_kind = 'proof' AND f.owner_id = p.proof_id WHERE p.work_kind = 'transport_job' AND p.work_id = $1 AND p.stage = 'delivery' LIMIT 1`, [j.job_id])).rowCount) fail(409, 'evidence_required');
  const i = await BK.report(c, await BK.work(c, 'transport_job', j.job_id), { code: 'cargo_damaged', detail: `${lines.map((l) => `${l.product} ${l.lot_no === '-' ? '' : `(${l.lot_no}) `}${l.qty} ${l.unit}`).join(' · ')} — ${reason}`.slice(0, 1000), source: 'requester', actor: me.actor, quiet: true });
  const k = (await c.query(`INSERT INTO logistics.cargo_claim (job_id, incident_id, carrier_org_id, lines, amount, reason, claimed_by, respond_by) VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(hours => $8::int)) RETURNING claim_id, claim_no, respond_by`, [j.job_id, i.incident_id, j.carrier_org_id, JSON.stringify(lines), amount, reason, me.actor, cfg.response_hours])).rows[0];
  await WP.saveFiles(c, 'claim', k.claim_id, files, me.actor); await NT.add(c, { org: j.carrier_org_id }, W(j), `${j.job_no}: เคลมสินค้าเสียหาย ${baht(amount)} บาท — ขอให้ชี้แจง`, `${reason}\nพักเฉพาะยอดนี้ไว้ ค่าขนส่งส่วนที่เหลือจ่ายตามกำหนด`); return { ...k, amount, lines };
}
const lockClaim = async (c, id, me) => { needUuid(id, 'claim_not_found'); const k = (await c.query('SELECT job_id FROM logistics.cargo_claim WHERE claim_id = $1', [id])).rows[0]; if (!k) fail(404, 'claim_not_found'); const { j } = await jobOf(c, k.job_id, me).catch(() => fail(404, 'claim_not_found')); return { j, k: (await c.query('SELECT * FROM logistics.cargo_claim WHERE claim_id = $1 FOR UPDATE', [id])).rows[0] }; };
async function closeClaim(c, { j, k }, status, amt, actor, note) {
  await c.query('UPDATE logistics.cargo_claim SET status = $2, approved_amount = $3, decided_by = $4, decided_at = now(), decision_note = $5 WHERE claim_id = $1', [k.claim_id, status, amt, actor, note]);
  await c.query(`UPDATE logistics.work_incident SET status = 'resolved', resolution = $2, resolved_by = $3, resolved_at = now() WHERE incident_id = $1 AND status = 'open'`, [k.incident_id, status === 'approved' ? `อนุมัติเคลม ${k.claim_no} ${baht(amt)} บาท` : status === 'withdrawn' ? `ถอนเคลม ${k.claim_no}` : `ไม่อนุมัติเคลม ${k.claim_no}`, actor]);
  for (const to of [REQ(j), { org: k.carrier_org_id }]) await NT.add(c, to, W(j), `${j.job_no}: ผลเคลม ${k.claim_no} — ${status === 'approved' ? `หักค่าขนส่ง ${baht(amt)} บาท` : status === 'withdrawn' ? 'ผู้เคลมถอนเรื่อง' : 'ไม่อนุมัติ ปล่อยยอดที่พักไว้'}`, note || ''); // eslint-disable-line no-await-in-loop
  return { ok: true, status, approved_amount: amt };
}
async function respondClaim(c, id, me, b) {
  const x = await lockClaim(c, id, me); if (x.k.carrier_org_id !== me.id || me.type !== 'organization') fail(403, 'carrier_only'); if (x.k.status !== 'open') fail(409, 'claim_answered', { status: x.k.status }); if (typeof b.accept !== 'boolean') bad('accept'); const st = text(b.statement, b.accept ? 'note' : 'reason', b.accept ? 0 : 3, 1000); const files = WP.readFiles(b.files, { pdf: true });
  await WP.saveFiles(c, 'claim', id, files, me.actor); await c.query('UPDATE logistics.cargo_claim SET status = $2, statement = $3, responded_by = $4, responded_at = now() WHERE claim_id = $1', [id, b.accept ? 'open' : 'disputed', st, me.actor]);
  if (b.accept) return closeClaim(c, x, 'approved', Number(x.k.amount), me.actor, st || 'ผู้ขนส่งยอมรับ'); await NT.add(c, REQ(x.j), W(x.j), `${x.j.job_no}: ผู้ขนส่งโต้แย้งเคลม ${x.k.claim_no}`, `${st}\nทีมงานจะพิจารณาหลักฐานทั้งสองฝ่าย`); return { ok: true, status: 'disputed' };
}
async function withdrawClaim(c, id, me) { const x = await lockClaim(c, id, me); if (!isMe(me, x.j.requester_org_id, x.j.requester_farmer_id)) fail(403, 'requester_only'); if (!['open', 'disputed'].includes(x.k.status)) fail(409, 'claim_decided', { status: x.k.status }); return closeClaim(c, x, 'withdrawn', null, me.actor, null); }
async function decideClaim(c, id, me, b) {
  const x = await lockClaim(c, id, me); if (!['open', 'disputed'].includes(x.k.status)) fail(409, 'claim_decided', { status: x.k.status }); if (x.k.status === 'open' && new Date(x.k.respond_by).getTime() > Date.now()) fail(409, 'waiting_statement', { respond_by: x.k.respond_by });
  if (typeof b.approve !== 'boolean') bad('approve'); const note = text(b.note, 'reason', 3, 1000); const amt = b.approve ? (str(b.amount) ? money(b.amount) : Number(x.k.amount)) : null; if (amt > Number(x.k.amount)) fail(400, 'invalid_amount', { max: Number(x.k.amount) }); return closeClaim(c, x, b.approve ? 'approved' : 'rejected', amt, me.actor, note);
}
async function claims(c, { jobIds = null, open = false, demo = null }) {
  const rows = (await c.query(`SELECT k.*, j.job_no, j.requester_org_id, j.requester_farmer_id, COALESCE(q.org_name, f.full_name) AS requester_name, o.org_name AS carrier_name FROM logistics.cargo_claim k JOIN procurement.transport_job j ON j.job_id = k.job_id LEFT JOIN identity.organization q ON q.org_id = j.requester_org_id LEFT JOIN identity.farmer f ON f.farmer_id = j.requester_farmer_id JOIN identity.organization o ON o.org_id = k.carrier_org_id
    WHERE ($1::uuid[] IS NULL OR k.job_id = ANY($1)) AND (NOT $2 OR k.status IN ('open', 'disputed')) AND ($3::boolean IS NULL OR procurement.is_demo_org(j.requester_org_id) = $3) ORDER BY k.created_at DESC LIMIT 200`, [jobIds, open, demo])).rows; const f = await WP.filesOf(c, 'claim', rows.map((r) => r.claim_id));
  return rows.map((r) => ({ claim_id: r.claim_id, claim_no: r.claim_no, job_id: r.job_id, job_no: r.job_no, requester_name: r.requester_name, carrier_name: r.carrier_name, lines: r.lines.map(({ lot_id: _x, ...l }) => l), amount: n(r.amount), reason: r.reason, status: r.status, respond_by: r.respond_by, ready: r.status !== 'open' || new Date(r.respond_by).getTime() <= Date.now(), statement: r.statement, responded_at: r.responded_at, approved_amount: n(r.approved_amount), decision_note: r.decision_note, decided_at: r.decided_at, created_at: r.created_at, files: f(r.claim_id) }));
}

// ---------------------------------------------------------------- ยอดค้างจ่าย
const ST = `SELECT v.settlement_id, v.settlement_no, v.job_id, v.kind, v.payer_kind, v.payer_org_id, v.payer_farmer_id, v.payer_name, v.payee_org_id, v.payee_farmer_id, COALESCE(e.org_name, ef.full_name) AS payee_name, to_char(v.due_on, 'YYYY-MM-DD') AS due_on, v.created_at, v.total::float8 AS total, v.paid::float8 AS paid, v.reported::float8 AS reported, v.held::float8 AS held, v.payable::float8 AS payable, v.refund_due::float8 AS refund_due, v.state,
    j.job_no, j.cargo_desc, j.origin_province, j.dest_province, j.completed_at, j.payment_method, j.vehicle_snapshot->>'license_plate' AS plate, r.contract_no, CASE WHEN v.kind = 'freight' THEN j.fee_amount::float8 END AS fee_amount, CASE WHEN v.kind = 'freight' THEN j.fee_percent::float8 END AS fee_percent, CASE WHEN v.kind = 'freight' THEN COALESCE(j.fee_base_amount, j.agreed_price)::float8 END AS fee_base, t.status AS fee_status, t.charge_no
  FROM logistics.v_settlement v JOIN procurement.transport_job j ON j.job_id = v.job_id LEFT JOIN identity.organization e ON e.org_id = v.payee_org_id LEFT JOIN identity.farmer ef ON ef.farmer_id = v.payee_farmer_id LEFT JOIN logistics.rate_contract r ON r.contract_id = j.contract_id LEFT JOIN procurement.transport_fee_charge t ON t.job_id = v.job_id AND v.kind = 'freight'`;
/** ผู้จ่ายไม่เห็นค่าธรรมเนียมของผู้ขนส่ง */
function stView(s, me) {
  const side = me.type === 'platform' ? 'platform' : isMe(me, s.payer_org_id, s.payer_farmer_id) ? 'payer' : 'payee'; const { payer_org_id: _a, payer_farmer_id: _b, payee_org_id: _c, payee_farmer_id: _d, fee_amount: fee, fee_percent: pct, fee_base: fb, fee_status: fs, charge_no: cn, ...x } = s;
  return { ...x, side, kind_th: KIND_TH[s.kind], state_th: STATE_TH[s.state], ...(side === 'payer' ? {} : { fee_amount: fee, fee_percent: pct, fee_base: fb, fee_status: fs, charge_no: cn, net: Math.round((s.total - (fee || 0)) * 100) / 100 }) };
}
const mineSql = (me, p) => (me.type === 'platform' ? 'true' : me.type === 'farmer' ? `${p} IN (v.payer_farmer_id, v.payee_farmer_id)` : `${p} IN (v.payer_org_id, v.payee_org_id)`);
async function settlements(c, me, { side = '', state = '', month = '', demo = null, limit = 300 } = {}) {
  const rows = (await c.query(`${ST} WHERE ${mineSql(me, '$1::uuid')} AND ($1::uuid IS NULL OR true) AND ($2 = '' OR ($2 = 'open' AND v.state <> 'paid') OR v.state = $2) AND ($3 = '' OR to_char(v.created_at AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM') = $3) AND ($4::boolean IS NULL OR procurement.is_demo_org(j.requester_org_id) = $4) ORDER BY (v.state = 'paid'), v.due_on, v.created_at DESC LIMIT $5`, [me.type === 'platform' ? null : me.id, state, month, demo, limit])).rows.map((s) => stView(s, me));
  return side ? rows.filter((s) => s.side === side) : rows;
}
async function lockSettlement(c, id, me) {
  needUuid(id, 'settlement_not_found'); const k = (await c.query('SELECT settlement_id FROM logistics.settlement WHERE settlement_id = $1', [id])).rowCount; if (!k) fail(404, 'settlement_not_found');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 9))', [id]);   // ยืนยันพร้อมกันสองทาง: ทีละรายการ
  const s = (await c.query(`${ST} WHERE v.settlement_id = $1`, [id])).rows[0]; const side = me.type === 'platform' ? 'platform' : isMe(me, s.payer_org_id, s.payer_farmer_id) ? 'payer' : isMe(me, s.payee_org_id, s.payee_farmer_id) ? 'payee' : null; if (!side) fail(404, 'settlement_not_found'); return { s, side };
}
async function detail(c, id, me) {
  needUuid(id, 'settlement_not_found'); const s = (await c.query(`${ST} WHERE v.settlement_id = $1 AND ${mineSql(me, '$2::uuid')} AND ($2::uuid IS NULL OR true)`, [id, me.type === 'platform' ? null : me.id])).rows[0]; if (!s) fail(404, 'settlement_not_found');
  const pay = (await c.query(`SELECT payment_id, direction, amount::float8 AS amount, method, txn_ref, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, status, confirmed_at, reject_reason, created_at FROM logistics.settlement_payment WHERE settlement_id = $1 ORDER BY created_at`, [id])).rows; const f = await WP.filesOf(c, 'payment', pay.map((p) => p.payment_id));
  return { ...stView(s, me), lines: (await c.query('SELECT line_id, kind, label, amount::float8 AS amount, created_at FROM logistics.settlement_line WHERE settlement_id = $1 ORDER BY line_id', [id])).rows, payments: pay.map((p) => ({ ...p, files: f(p.payment_id) })), claims: s.kind === 'freight' ? await claims(c, { jobIds: [s.job_id] }) : [], extras: s.kind === 'freight' || s.kind === 'extra' ? await extras(c, [s.job_id]) : [] };
}
const REF = `upper(regexp_replace(txn_ref, '[\\s-]', '', 'g'))`;
const today = () => new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
/** บันทึกการจ่าย: ผู้จ่ายแจ้ง (reported) หรือผู้รับบันทึกว่าได้รับแล้ว (confirmed) */
async function pay(c, id, me, b, { received = false } = {}) {
  const { s, side } = await lockSettlement(c, id, me); const refund = s.state === 'refund_due'; const giver = refund ? 'payee' : 'payer'; const taker = refund ? 'payer' : 'payee'; if (side !== (received ? taker : giver)) fail(403, received ? 'payee_only' : 'payer_only'); const dir = refund ? 'refund' : 'pay';
  const method = str(b.method) || (s.payment_method === 'cash' ? 'cash' : 'transfer'); if (!['transfer', 'cash', 'other'].includes(method)) bad('method'); const ref = str(b.txn_ref) || (received ? `รับเงิน ${s.settlement_no} ${today()}` : ''); if (ref.length < 2 || ref.length > 100) bad('txn_ref'); const on = str(b.paid_on) || today(); if (!isDate(on) || on > today()) bad('paid_on');
  const dup = (await c.query(`SELECT payment_id, amount::float8 AS amount, status FROM logistics.settlement_payment WHERE settlement_id = $1 AND direction = $2 AND status <> 'rejected' AND ${REF} = upper(regexp_replace($3, '[\\s-]', '', 'g'))`, [id, dir, ref])).rows[0];
  if (dup && (!str(b.amount) || money(b.amount) === dup.amount)) { if (received && dup.status === 'reported') return confirm(c, dup.payment_id, me); return { ...dup, already: true }; } if (dup) fail(409, 'txn_ref_used', { amount: dup.amount });
  const open = Math.round(((refund ? s.refund_due : s.payable) - s.reported) * 100) / 100; if (!(open > 0)) fail(409, s.reported > 0 ? 'payment_waiting_confirm' : s.state === 'held' ? 'settlement_held' : 'settlement_paid', { reported: s.reported, held: s.held }); const amt = str(b.amount) ? money(b.amount) : open; if (amt > open) fail(409, 'over_payable', { max: open, held: s.held });
  const files = WP.readFiles(b.files, { pdf: true }); const p = (await c.query(`INSERT INTO logistics.settlement_payment (settlement_id, direction, amount, method, txn_ref, paid_on, status, reported_by, confirmed_by, confirmed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $9::text IS NULL THEN NULL ELSE now() END) RETURNING payment_id, amount::float8 AS amount, status`, [id, dir, amt, method, ref, on, received ? 'confirmed' : 'reported', me.actor, received ? me.actor : null])).rows[0];
  await WP.saveFiles(c, 'payment', p.payment_id, files, me.actor); if (received) await settled(c, id); else await NT.add(c, refund ? { org: s.payer_org_id, farmer: s.payer_farmer_id } : { org: s.payee_org_id, farmer: s.payee_farmer_id }, { kind: 'transport_job', id: s.job_id }, `${s.job_no}: แจ้ง${refund ? 'คืนเงิน' : 'จ่าย'} ${baht(amt)} บาท — ขอให้ตรวจและยืนยันรับ`, `เลขอ้างอิง ${ref}`); return p;
}
/** งานเดิมมีเครื่องหมาย "ได้รับค่าขนส่งแล้ว" — ตั้งเมื่อยอดค่าขนส่งครบ */
const settled = (c, id) => c.query(`UPDATE procurement.transport_job j SET payment_received_at = now(), updated_at = now() FROM logistics.v_settlement v WHERE v.settlement_id = $1 AND v.job_id = j.job_id AND v.kind = 'freight' AND v.state IN ('paid', 'refund_due') AND j.payment_received_at IS NULL`, [id]);
async function lockPayment(c, id, me) { needUuid(id, 'payment_not_found'); const p0 = (await c.query('SELECT settlement_id FROM logistics.settlement_payment WHERE payment_id = $1', [id])).rows[0]; if (!p0) fail(404, 'payment_not_found'); const { s, side } = await lockSettlement(c, p0.settlement_id, me).catch(() => fail(404, 'payment_not_found')); const p = (await c.query('SELECT * FROM logistics.settlement_payment WHERE payment_id = $1 FOR UPDATE', [id])).rows[0]; if (side !== (p.direction === 'pay' ? 'payee' : 'payer')) fail(403, 'payee_only'); return { s, p }; }
/** ยืนยันซ้ำได้ — มีรายการจ่ายสำเร็จเพียงครั้งเดียว */
async function confirm(c, id, me) {
  const { s, p } = await lockPayment(c, id, me); if (p.status === 'confirmed') return { payment_id: id, amount: Number(p.amount), status: 'confirmed', already: true }; if (p.status !== 'reported') fail(409, 'payment_rejected');
  await c.query(`UPDATE logistics.settlement_payment SET status = 'confirmed', confirmed_by = $2, confirmed_at = now() WHERE payment_id = $1`, [id, me.actor]); await settled(c, s.settlement_id); return { payment_id: id, amount: Number(p.amount), status: 'confirmed' };
}
async function reject(c, id, me, b) {
  const { s, p } = await lockPayment(c, id, me); if (p.status !== 'reported') fail(409, 'payment_answered', { status: p.status }); const why = text(b.reason, 'reason', 3, 500); await c.query(`UPDATE logistics.settlement_payment SET status = 'rejected', reject_reason = $2 WHERE payment_id = $1`, [id, why]);
  await NT.add(c, p.direction === 'pay' ? { org: s.payer_org_id, farmer: s.payer_farmer_id } : { org: s.payee_org_id, farmer: s.payee_farmer_id }, { kind: 'transport_job', id: s.job_id }, `${s.job_no}: ผู้รับไม่พบยอด ${baht(p.amount)} บาท`, why); return { ok: true, status: 'rejected' };
}
/** ปุ่ม "ได้รับค่าขนส่งแล้ว" ของงานเดิม → ปิดยอดค่าขนส่งที่เหลือ (null = ยังไม่มียอด ใช้พฤติกรรมเดิม) */
async function receivedByJob(c, jobId, me) { const s = (await c.query(`SELECT settlement_id, reported FROM logistics.v_settlement WHERE job_id = $1 AND kind = 'freight' AND payee_org_id = $2 AND state <> 'paid'`, [jobId, me.id])).rows[0]; if (!s) return null; for (const p of (await c.query(`SELECT payment_id FROM logistics.settlement_payment WHERE settlement_id = $1 AND status = 'reported' AND direction = 'pay'`, [s.settlement_id])).rows) await confirm(c, p.payment_id, me); /* eslint-disable-line no-await-in-loop */ const v = (await c.query('SELECT payable::float8 AS payable FROM logistics.v_settlement WHERE settlement_id = $1', [s.settlement_id])).rows[0]; if (v.payable > 0) await pay(c, s.settlement_id, me, {}, { received: true }); return s.settlement_id; }

// ---------------------------------------------------------------- ส่วนแบ่ง และรายการที่ต้องมีผู้อนุมัติคนที่สอง
const SHARE = `SELECT h.share_id, h.kind, h.target_name, h.org_id, o.org_name, j.job_no, t.charge_no, t.fee_amount::float8 AS fee_amount, h.percent::float8 AS percent, h.amount::float8 AS amount, h.created_at, r.request_no, r.bank_ref, r.decided_at AS paid_at,
    CASE WHEN r.status = 'approved' THEN 'paid' WHEN t.status = 'waived' THEN 'void' WHEN r.status = 'pending' THEN 'preparing' WHEN t.status = 'paid' THEN 'payable' ELSE 'waiting_fee' END AS state
  FROM logistics.fee_share h JOIN procurement.transport_fee_charge t ON t.charge_id = h.charge_id JOIN procurement.transport_job j ON j.job_id = h.job_id JOIN identity.organization o ON o.org_id = h.org_id LEFT JOIN logistics.finance_request r ON r.request_id = h.request_id
  WHERE $1::uuid IS NULL OR h.org_id = $1
  UNION ALL SELECT h.share_id, 'member', h.queue_name, h.org_id, o.org_name, 'ค่าสมาชิกรถ ' || h.license_plate, t.payment_no, h.base_amount::float8, h.percent::float8, h.amount::float8, h.created_at, r.request_no, r.bank_ref, r.decided_at,
    CASE WHEN r.status = 'approved' THEN 'paid' WHEN r.status = 'pending' THEN 'preparing' ELSE 'payable' END
  FROM logistics.member_share h JOIN procurement.carrier_membership_payment t ON t.payment_id = h.payment_id JOIN identity.organization o ON o.org_id = h.org_id LEFT JOIN logistics.finance_request r ON r.request_id = h.request_id
  WHERE $1::uuid IS NULL OR h.org_id = $1`;
const SHARE_STATE = { paid: 'จ่ายแล้ว', void: 'ยกเลิก (ยกเว้นค่าธรรมเนียม)', preparing: 'รอผู้อนุมัติจ่าย', payable: 'รอจ่าย', waiting_fee: 'รอผู้ขนส่งชำระค่าธรรมเนียม' };
const shares = async (c, org = null) => (await c.query(`${SHARE} ORDER BY created_at DESC LIMIT 500`, [org])).rows.map((r) => ({ ...r, kind_th: SHARE_TH[r.kind], state_th: SHARE_STATE[r.state] }));
const shareRules = async (c) => (await c.query(`SELECT s.rule_id, s.kind, s.target_id, s.percent::float8 AS percent, s.note, s.created_at, COALESCE(q.name, r.name, h.name) AS target_name FROM logistics.share_rule s LEFT JOIN logistics.truck_queue q ON s.kind IN ('queue', 'member') AND q.queue_id = s.target_id LEFT JOIN logistics.transport_route r ON s.kind = 'route' AND r.route_id = s.target_id LEFT JOIN logistics.hub h ON s.kind = 'hub' AND h.hub_id = s.target_id WHERE s.active ORDER BY s.kind, s.target_id NULLS FIRST`)).rows.map((r) => ({ ...r, kind_th: SHARE_TH[r.kind] }));
/** ตั้งอัตราใหม่ = ปิดแถวเดิม (เก็บประวัติ) · มีผลกับค่าธรรมเนียมที่เกิดหลังจากนี้ */
async function setShareRule(c, me, b) {
  const kind = str(b.kind); if (!SHARE_TH[kind]) bad('kind'); const target = str(b.target_id) || null; if (target) { needUuid(target, 'target_not_found'); const [t, k] = { queue: ['truck_queue', 'queue_id'], route: ['transport_route', 'route_id'], hub: ['hub', 'hub_id'], member: ['truck_queue', 'queue_id'] }[kind]; if (!(await c.query(`SELECT 1 FROM logistics.${t} WHERE ${k} = $1`, [target])).rowCount) fail(404, 'target_not_found'); }
  const pct = b.remove === true && target ? null : money(b.percent, 'percent', { max: 100, zero: true }); await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`share_rule:${kind}`]); await c.query('UPDATE logistics.share_rule SET active = false, ended_at = now() WHERE active AND kind = $1 AND target_id IS NOT DISTINCT FROM $2::uuid', [kind, target]);
  if (pct !== null) await c.query('INSERT INTO logistics.share_rule (kind, target_id, percent, note, created_by) VALUES ($1, $2, $3, $4, $5)', [kind, target, pct, text(b.note, 'note', 0, 500), me.actor]); return { ok: true, rules: await shareRules(c) };
}
async function prepareAdjustment(c, id, me, b) {
  const { s } = await lockSettlement(c, id, me); const neg = b.direction === 'decrease'; if (!neg && b.direction !== 'increase') bad('direction'); const amt = money(b.amount, 'amount', { max: 1e7 }); if (neg && amt > s.total) fail(400, 'invalid_amount', { max: s.total });
  if ((await c.query(`SELECT 1 FROM logistics.finance_request WHERE settlement_id = $1 AND status = 'pending'`, [id])).rowCount) fail(409, 'request_pending'); return (await c.query(`INSERT INTO logistics.finance_request (kind, settlement_id, amount, reason, prepared_by) VALUES ('adjustment', $1, $2, $3, $4) RETURNING request_id, request_no, status`, [id, neg ? -amt : amt, text(b.reason, 'reason', 3, 500), me.actor])).rows[0];
}
async function preparePayout(c, me, b) {
  needUuid(b.org_id, 'org_not_found'); const ref = text(b.bank_ref, 'bank_ref', 2, 100); const rows = (await c.query(`SELECT h.share_id, h.amount FROM logistics.fee_share h JOIN procurement.transport_fee_charge t ON t.charge_id = h.charge_id WHERE h.org_id = $1 AND h.request_id IS NULL AND t.status = 'paid' FOR UPDATE OF h`, [b.org_id])).rows; const member = (await c.query('SELECT share_id, amount FROM logistics.member_share WHERE org_id = $1 AND request_id IS NULL FOR UPDATE', [b.org_id])).rows; if (!rows.length && !member.length) fail(409, 'nothing_payable'); const all = [...rows, ...member];
  const total = Math.round(all.reduce((a, r) => a + Math.round(Number(r.amount) * 100), 0)) / 100; const r = (await c.query(`INSERT INTO logistics.finance_request (kind, org_id, amount, reason, bank_ref, prepared_by) VALUES ('share_payout', $1, $2, $3, $4, $5) RETURNING request_id, request_no, status`, [b.org_id, total, `ส่วนแบ่งค่าธรรมเนียม ${rows.length} งาน${member.length ? ` · ค่าสมาชิกรถ ${member.length} คัน` : ''}`, ref, me.actor])).rows[0];
  await c.query('UPDATE logistics.fee_share SET request_id = $2 WHERE share_id = ANY($1::uuid[])', [rows.map((x) => x.share_id), r.request_id]); await c.query('UPDATE logistics.member_share SET request_id = $2 WHERE share_id = ANY($1::uuid[])', [member.map((x) => x.share_id), r.request_id]); return { ...r, amount: total, jobs: all.length };
}
async function decideRequest(c, id, me, b) {
  needUuid(id, 'request_not_found'); const r = (await c.query('SELECT * FROM logistics.finance_request WHERE request_id = $1 FOR UPDATE', [id])).rows[0]; if (!r) fail(404, 'request_not_found'); if (typeof b.approve !== 'boolean') bad('approve');
  if (r.status !== 'pending') { if (r.status === (b.approve ? 'approved' : 'rejected')) return { ok: true, status: r.status, already: true }; fail(409, 'request_decided', { status: r.status }); } if (b.approve && r.prepared_by === me.actor) fail(409, 'approver_must_differ'); const note = text(b.note, b.approve ? 'note' : 'reason', b.approve ? 0 : 3, 500);
  await c.query('UPDATE logistics.finance_request SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE request_id = $1', [id, b.approve ? 'approved' : 'rejected', me.actor, note]);
  if (r.kind === 'adjustment') { if (b.approve) { await c.query('SELECT logistics.apply_adjustment($1)', [id]); const s = (await c.query('SELECT s.*, j.job_no FROM logistics.settlement s JOIN procurement.transport_job j ON j.job_id = s.job_id WHERE settlement_id = $1', [r.settlement_id])).rows[0]; for (const to of [{ org: s.payer_org_id, farmer: s.payer_farmer_id }, { org: s.payee_org_id, farmer: s.payee_farmer_id }]) await NT.add(c, to, { kind: 'transport_job', id: s.job_id }, `${s.job_no}: ปรับปรุงยอด ${s.settlement_no} ${Number(r.amount) > 0 ? '+' : ''}${baht(r.amount)} บาท`, r.reason); } } // eslint-disable-line no-await-in-loop
  else if (!b.approve) for (const t of ['fee_share', 'member_share']) await c.query(`UPDATE logistics.${t} SET request_id = NULL WHERE request_id = $1`, [id]); // eslint-disable-line no-await-in-loop
  return { ok: true, status: b.approve ? 'approved' : 'rejected' };
}
const adminName = (k) => `CASE WHEN ${k} LIKE 'admin:%' THEN COALESCE((SELECT a.display_name FROM authn.platform_admin a WHERE a.admin_id::text = substr(${k}, 7)), 'ทีมงาน') ELSE 'ทีมงาน (บัญชีกลาง)' END`;
const requests = async (c, { pending = false, demo = false } = {}) => (await c.query(`SELECT r.request_id, r.request_no, r.kind, r.amount::float8 AS amount, r.reason, r.bank_ref, r.status, ${adminName('r.prepared_by')} AS prepared_name, r.prepared_by, ${adminName('r.decided_by')} AS decided_name, r.decided_at, r.decision_note, r.created_at, o.org_name, s.settlement_no, j.job_no FROM logistics.finance_request r LEFT JOIN identity.organization o ON o.org_id = r.org_id LEFT JOIN logistics.settlement s ON s.settlement_id = r.settlement_id LEFT JOIN procurement.transport_job j ON j.job_id = s.job_id
    WHERE (NOT $1 OR r.status = 'pending') AND procurement.is_demo_org(COALESCE(r.org_id, j.requester_org_id)) = $2 ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 100`, [pending, demo])).rows;
/** ยอดรวมของฝ่ายหนึ่ง */
function totals(rows) { const t = {}; for (const k of ['payer', 'payee']) { const l = rows.filter((s) => s.side === k); const add = (f) => Math.round(l.reduce((a, s) => a + f(s), 0) * 100) / 100; t[k] = { payable: add((s) => s.payable), overdue: add((s) => (s.state === 'overdue' ? s.payable : 0)), held: add((s) => s.held), reported: add((s) => s.reported), paid: add((s) => s.paid), refund_due: add((s) => s.refund_due), count: l.filter((s) => s.state !== 'paid').length }; } return t; }

module.exports = { EXTRA, KIND_TH, STATE_TH, SHARE_TH, money, settings, jobOf, contracts, proposeContract, answerContract, endContract, contractFor, contractQuote, extras, proposeExtra, decideExtra, claimable, openClaim, respondClaim, withdrawClaim, decideClaim, claims, settlements, detail, pay, confirm, reject, receivedByJob, shares, shareRules, setShareRule, prepareAdjustment, preparePayout, decideRequest, requests, totals, requesterCol };
