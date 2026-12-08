/**
 * สต็อกข้าวรายล็อตของผู้ขาย (db/grant_rice_procurement.sql)
 *
 *   Free Stock = คงเหลือ (on_hand) − จอง (reserved) − ระงับ (blocked)  — ฐานข้อมูลบังคับ reserved + blocked <= on_hand
 *   ทุกการเปลี่ยนยอดทำผ่าน move() ซึ่งอัปเดตแบบมีเงื่อนไข (atomic) แล้วบันทึก rice_lot_movement ทุกครั้ง — ไม่เขียนทับประวัติ
 *
 *   readLot(body)                         ตรวจข้อมูลล็อตใหม่ → { value } หรือ { error }
 *   createLot(c, orgId, v)                สร้างล็อต AGL-RICE-ปปปป-000001 + รายการ 'open'
 *   move(c, lotId, kind, opts)            adjust / block / unblock / reserve / release / ship / consume / close
 *                                         (ship / reserve ไม่ได้ถ้าล็อตไม่ผ่านคุณภาพ — BR-006 สินค้าไม่ผ่านเกณฑ์ห้ามส่ง)
 *   freeOf(lot)                           Free Stock ของแถวล็อต
 *
 * ผู้เรียกต้องตรวจสิทธิ์ (เจ้าของล็อต / ทีมงาน) ก่อนเรียก และอยู่ในธุรกรรมเดียวกับงานที่อ้างถึง
 */
const RICE_TYPES = ['hom_mali', 'pathum_thani', 'white', 'glutinous', 'parboiled', 'brown', 'colored', 'other'];
const RICE_TYPE_TH = {
  hom_mali: 'ข้าวหอมมะลิ', pathum_thani: 'ข้าวหอมปทุมธานี', white: 'ข้าวขาว', glutinous: 'ข้าวเหนียว',
  parboiled: 'ข้าวนึ่ง', brown: 'ข้าวกล้อง', colored: 'ข้าวสี', other: 'ข้าวอื่น ๆ',
};
const FORMS = ['milled', 'paddy'];
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const freeOf = (l) => r2(Number(l.on_hand) - Number(l.reserved) - Number(l.blocked));
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());

class LotError extends Error {
  constructor(status, error, extra = {}) { super(error); this.status = status; this.body = { error, ...extra }; }
}

/** คุณภาพที่ผู้ขายแจ้ง: ตัวเลข 0–100 ไม่เกิน 12 รายการ (เช่น broken, whole, yellow, chalky, damaged, purity) */
function readQuality(q) {
  if (q === undefined || q === null) return {};
  if (typeof q !== 'object' || Array.isArray(q)) return null;
  const out = {};
  const keys = Object.keys(q);
  if (keys.length > 12) return null;
  for (const k of keys) {
    if (!/^[a-z_]{2,20}$/.test(k)) return null;
    const v = q[k];
    if (v === null || v === '') continue; // eslint-disable-line no-continue
    const n = Number(v);
    if (!(n >= 0 && n <= 100)) return null;
    out[k] = r2(n);
  }
  return out;
}

function readLot(b) {
  const v = {
    form: str(b.product_form), riceType: str(b.rice_type), variety: str(b.variety) || null, season: str(b.harvest_season) || null,
    warehouse: str(b.warehouse_name), address: str(b.warehouse_address), province: str(b.province),
    onHand: Number(b.on_hand), moisture: b.moisture_percent === undefined || b.moisture_percent === null || b.moisture_percent === ''
      ? null : Number(b.moisture_percent),
    quality: readQuality(b.quality), asking: b.asking_price === undefined || b.asking_price === null || b.asking_price === ''
      ? null : Number(b.asking_price),
    availableFrom: str(b.available_from) || null, note: str(b.note) || null,
  };
  if (!FORMS.includes(v.form)) return { error: 'invalid_product_form' };
  if (!RICE_TYPES.includes(v.riceType)) return { error: 'invalid_rice_type' };
  if (v.variety && v.variety.length > 120) return { error: 'invalid_variety' };
  if (v.season && v.season.length > 20) return { error: 'invalid_harvest_season' };
  if (v.warehouse.length < 2 || v.warehouse.length > 200) return { error: 'invalid_warehouse_name' };
  if (v.address.length < 5 || v.address.length > 500) return { error: 'invalid_warehouse_address' };
  if (v.province.length < 2 || v.province.length > 100) return { error: 'invalid_province' };
  if (!(v.onHand > 0) || v.onHand > 1e6) return { error: 'invalid_on_hand' };
  if (v.moisture !== null && !(v.moisture >= 0 && v.moisture <= 40)) return { error: 'invalid_moisture_percent' };
  if (v.quality === null) return { error: 'invalid_quality' };
  if (v.asking !== null && !(v.asking > 0 && v.asking <= 1e7)) return { error: 'invalid_asking_price' };
  if (v.availableFrom && !/^\d{4}-\d{2}-\d{2}$/.test(v.availableFrom)) return { error: 'invalid_available_from' };
  if (v.note && v.note.length > 500) return { error: 'invalid_note' };
  return { value: v };
}

const LOT_COLS = `l.lot_id, l.lot_no, l.supplier_org_id, l.product_form, l.rice_type, l.variety, l.harvest_season, l.warehouse_name,
  l.warehouse_address, l.province, l.quantity_unit, l.on_hand, l.reserved, l.blocked,
  (l.on_hand - l.reserved - l.blocked) AS free_stock, l.moisture_percent, l.quality, l.quality_status, l.verification,
  l.verified_at, l.verified_note, l.asking_price, to_char(l.available_from, 'YYYY-MM-DD') AS available_from, l.status, l.note,
  l.created_at, l.updated_at, l.center_id, l.origin_kind`;

async function record(c, lot, kind, delta, opts) {
  await c.query(
    `INSERT INTO procurement.rice_lot_movement
       (lot_id, kind, qty_delta, on_hand_after, reserved_after, blocked_after, ref_type, ref_id, reason, actor_type, actor_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [lot.lot_id, kind, delta, lot.on_hand, lot.reserved, lot.blocked, opts.refType || null, opts.refId || null,
      opts.reason || null, opts.actorType || 'organization', opts.actorId || null],
  );
}

async function createLot(c, orgId, v, opts = {}) {
  const lot = (await c.query(
    `INSERT INTO procurement.rice_lot
       (lot_no, supplier_org_id, product_form, rice_type, variety, harvest_season, warehouse_name, warehouse_address, province,
        on_hand, moisture_percent, quality, asking_price, available_from, note)
     VALUES ('AGL-RICE-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYY') || '-' || lpad(nextval('procurement.rice_lot_seq')::text, 6, '0'),
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING *`,
    [orgId, v.form, v.riceType, v.variety, v.season, v.warehouse, v.address, v.province, v.onHand, v.moisture,
      JSON.stringify(v.quality), v.asking, v.availableFrom, v.note],
  )).rows[0];
  await record(c, lot, 'open', v.onHand, { actorId: orgId, reason: opts.reason || 'เปิดล็อต (ผู้ขายแจ้งเอง)' });
  return lot;
}

/**
 * เปลี่ยนยอดแบบมีเงื่อนไข — ถ้าเงื่อนไขไม่ผ่านจะไม่มีแถวถูกแก้ แล้วโยน LotError
 *   adjust   qty = +/− คงเหลือ (ต้องไม่ต่ำกว่า จอง+ระงับ)
 *   block    qty > 0 ย้าย Free → ระงับ · unblock คืน
 *   reserve  qty > 0 ย้าย Free → จอง (ล็อตต้อง active และไม่ fail คุณภาพ) · release คืน
 *   ship     qty > 0 ส่งออกจากคลัง: คงเหลือ −qty และจอง −min(qty, fromReserved)
 */
async function move(c, lotId, kind, opts = {}) {
  const q = r2(opts.qty || 0);
  let sql;
  let params = [lotId, q];
  switch (kind) {
    case 'adjust':
      sql = `UPDATE procurement.rice_lot SET on_hand = on_hand + $2, updated_at = now()
              WHERE lot_id = $1 AND status = 'active' AND on_hand + $2 >= reserved + blocked AND on_hand + $2 >= 0 RETURNING *`;
      break;
    case 'block':
      sql = `UPDATE procurement.rice_lot SET blocked = blocked + $2, updated_at = now()
              WHERE lot_id = $1 AND status = 'active' AND $2 > 0 AND on_hand - reserved - blocked >= $2 RETURNING *`;
      break;
    case 'unblock':
      sql = `UPDATE procurement.rice_lot SET blocked = blocked - $2, updated_at = now()
              WHERE lot_id = $1 AND $2 > 0 AND blocked >= $2 RETURNING *`;
      break;
    case 'reserve':
      sql = `UPDATE procurement.rice_lot SET reserved = reserved + $2, updated_at = now()
              WHERE lot_id = $1 AND status = 'active' AND quality_status <> 'failed' AND $2 > 0
                AND on_hand - reserved - blocked >= $2 RETURNING *`;
      break;
    case 'release':
      sql = `UPDATE procurement.rice_lot SET reserved = reserved - $2, updated_at = now()
              WHERE lot_id = $1 AND $2 > 0 AND reserved >= $2 RETURNING *`;
      break;
    case 'ship': {
      const fromReserved = r2(Math.min(q, Number(opts.fromReserved || 0)));
      params = [lotId, q, fromReserved];
      sql = `UPDATE procurement.rice_lot SET on_hand = on_hand - $2, reserved = reserved - $3, updated_at = now()
              WHERE lot_id = $1 AND $2 > 0 AND reserved >= $3 AND quality_status <> 'failed'
                AND on_hand - $2 >= (reserved - $3) + blocked RETURNING *`;
      break;
    }
    case 'consume':
      sql = `UPDATE procurement.rice_lot SET on_hand = on_hand - $2, updated_at = now()
              WHERE lot_id = $1 AND status = 'active' AND $2 > 0 AND on_hand - $2 >= reserved + blocked RETURNING *`;
      break;
    case 'close':
      sql = `UPDATE procurement.rice_lot SET status = 'closed', updated_at = now()
              WHERE lot_id = $1 AND status = 'active' AND reserved = 0 RETURNING *`;
      params = [lotId];
      break;
    default:
      throw new Error(`unknown lot move ${kind}`);
  }
  const lot = (await c.query(sql, params)).rows[0];
  if (!lot) {
    const cur = (await c.query('SELECT * FROM procurement.rice_lot WHERE lot_id = $1', [lotId])).rows[0];
    if (!cur) throw new LotError(404, 'lot_not_found');
    if (kind === 'close') throw new LotError(409, 'lot_has_reservations', { reserved: Number(cur.reserved) });
    if (cur.status !== 'active' && ['adjust', 'block', 'reserve'].includes(kind)) throw new LotError(409, 'lot_closed');
    if (['reserve', 'ship'].includes(kind) && cur.quality_status === 'failed') throw new LotError(409, 'lot_quality_failed');
    throw new LotError(409, 'insufficient_free_stock', {
      free_stock: freeOf(cur), on_hand: Number(cur.on_hand), reserved: Number(cur.reserved), blocked: Number(cur.blocked), requested: q,
    });
  }
  const delta = { adjust: q, ship: -q, consume: -q, close: 0 }[kind] ?? q;
  await record(c, lot, kind, delta, opts);
  return lot;
}

module.exports = {
  RICE_TYPES, RICE_TYPE_TH, FORMS, LOT_COLS, LotError, freeOf, readLot, readQuality, createLot, move, record,
};
