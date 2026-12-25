/**
 * เอกสาร OpenAPI 3.0 ของ /api/v1/logistics (ช่วง 10) — แหล่งเดียวของรายการคำสั่ง
 * เปิดที่ GET /api/v1/logistics/openapi.json · หน้าคู่มือ frontend/logistics-api.html อ่านจากที่นี่
 * test/partnerApi.db.test.js ตรวจว่าทุกเส้นทางใน routes/partnerApi.js มีในเอกสาร และไม่มีเส้นทางเกิน
 */
const P = require('./partnerApi');

const S = { str: { type: 'string' }, num: { type: 'number' }, int: { type: 'integer' }, bool: { type: 'boolean' }, uuid: { type: 'string', format: 'uuid' }, time: { type: 'string', format: 'date-time' }, date: { type: 'string', format: 'date' } };
const d = (x, description) => ({ ...x, description }); const en = (list, description) => ({ type: 'string', enum: list, ...(description ? { description } : {}) }); const arr = (items, x = {}) => ({ type: 'array', items, ...x });
const obj = (properties, required = [], example) => ({ type: 'object', properties, ...(required.length ? { required } : {}), ...(example ? { example } : {}) });
const place = (who) => obj({ name: S.str, address: S.str, province: d(S.str, 'ชื่อจังหวัดภาษาไทย'), lat: S.num, lng: S.num, ...(who ? { [`${who}_name`]: S.str, [`${who}_phone`]: S.str } : {}) }, ['address', 'province', 'lat', 'lng', ...(who ? [`${who}_name`, `${who}_phone`] : [])]);
const FROM = { name: 'ตลาดปฐมมงคล', address: 'อ.เมือง', province: 'นครปฐม', lat: 13.8199, lng: 100.0621, contact_name: 'คุณสมชาย', contact_phone: '0812345678' }; const TO = { name: 'ตลาดศรีเมือง', address: 'อ.เมือง', province: 'ราชบุรี', lat: 13.5501, lng: 99.8199, receiver_name: 'คุณสมหญิง', receiver_phone: '0898765432' };
const files = arr(obj({ kind: en(['photo', 'signature']), data: d(S.str, 'data:image/jpeg;base64,… (JPEG PNG WebP ไฟล์ละไม่เกิน 1.5 MB)') }, ['data']), { maxItems: 6 }); const at = d(S.time, 'เวลาที่เกิดจริง ย้อนหลังได้ 48 ชั่วโมง เว้นว่าง = ตอนนี้'); const ref = d(S.str, 'เลขงานในระบบของท่าน ไม่ซ้ำกัน ยาวไม่เกิน 100 ตัว');
const vehicle = { carrier_vehicle_id: S.uuid, license_plate: d(S.str, 'ใช้แทน carrier_vehicle_id ได้'), driver_id: S.uuid, driver_phone: d(S.str, 'ใช้แทน driver_id ได้'), plan_start_at: S.time, plan_end_at: S.time };
const point = { lat: S.num, lng: S.num, recorded_at: at, speed_kmh: S.num, accuracy_m: d(S.num, 'คลาดเคลื่อนเกิน 500 ม. ไม่บันทึก') };
const VC = ['pickup', 'pickup_reefer', '6w', '6w_reefer', '10w', '10w_reefer', 'trailer'];

/** [method, path, หมวด, scope, สรุป, รายละเอียด, body, query[]] */
const OPS = [
  ['post', '/partners/register', 'เริ่มต้น', null, 'ส่งคำขอเชื่อมระบบ', 'สำหรับบริษัทที่ยังไม่มีบัญชี AgroLink ไม่ต้องใช้กุญแจ', obj({ company_name: S.str, tax_id: d(S.str, '13 หลัก'), contact_name: S.str, contact_email: S.str, contact_phone: S.str, system_name: S.str, service_note: S.str }, ['company_name', 'tax_id', 'contact_name', 'contact_email', 'contact_phone'])],
  ['post', '/oauth/token', 'เริ่มต้น', null, 'ขอ access token (OAuth 2.0 client_credentials)', 'client_id = ส่วนหน้าของกุญแจ (agl_live_xxxxxxxxxxxx) · client_secret = กุญแจเต็ม · ส่งแบบฟอร์มหรือ Basic · อายุ 1 ชั่วโมง ใช้แทนกุญแจได้ทุกคำสั่ง', obj({ grant_type: en(['client_credentials']), client_id: S.str, client_secret: S.str }, ['grant_type', 'client_id', 'client_secret'])],
  ['get', '/me', 'เริ่มต้น', null, 'ข้อมูลของกุญแจที่ใช้', 'ใช้ตรวจว่าเชื่อมต่อสำเร็จ อยู่โหมดทดสอบหรือจริง และมีสิทธิ์ใดบ้าง'],
  ['get', '/partners/services', 'เริ่มต้น', null, 'รายการบริการและรหัสที่ใช้', 'ประเภทรถ สินค้า บริการเพิ่ม สถานะ เหตุขัดข้อง และเหตุการณ์ webhook'],
  ['get', '/openapi.json', 'เริ่มต้น', null, 'เอกสาร OpenAPI ฉบับนี้', 'ไม่ต้องใช้กุญแจ'],
  ['post', '/quotes', 'ผู้เรียกรถ', 'quotes', 'ขอราคาค่าขนส่ง', 'ราคาจากระยะทางถนนและตารางราคากลาง ใช้ได้ 24 ชั่วโมง', obj({ vehicle_class: en(VC), weight_tons: S.num, origin: obj({ lat: S.num, lng: S.num }), destination: obj({ lat: S.num, lng: S.num }), surcharges: arr(obj({ code: S.str, qty: S.num })) }, ['vehicle_class', 'weight_tons', 'origin', 'destination'], { vehicle_class: '10w', weight_tons: 8, origin: { lat: 13.8199, lng: 100.0621 }, destination: { lat: 13.5501, lng: 99.8199 } })],
  ['get', '/quotes/{id}', 'ผู้เรียกรถ', 'quotes', 'ดูใบเสนอราคา'],
  ['post', '/shipments', 'ผู้เรียกรถ', 'shipments.create', 'เรียกรถ', 'ใส่ quote_id = ยืนยันราคาเดิม ราคาเปลี่ยนแล้วระบบตอบ 409 quote_price_changed ไม่สร้างงาน · งานหลายจุดส่ง stops และ lots แทน origin/destination',
    obj({ external_ref: ref, quote_id: S.uuid, cargo_type: en(['chicken', 'pork', 'seafood', 'vegetable_fruit', 'frozen', 'rice_produce', 'fertilizer_input', 'other']), cargo_desc: S.str, quantity: S.num, quantity_unit: S.str, weight_tons: S.num, volume_cbm: d(S.num, 'ปริมาตรสินค้า ลูกบาศก์เมตร (ไม่บังคับ) ใช้ตรวจว่าใส่รถได้'), temp_min_c: S.num, temp_max_c: S.num, vehicle_class: en(VC), origin: place('contact'), destination: place('receiver'), pickup_date: S.date, pickup_time_from: d(S.str, 'HH:MM'), pickup_time_to: d(S.str, 'HH:MM'), requirements: S.str, payer: en(['requester', 'receiver']), payment_method: en(['transfer', 'cash']), pricing_mode: en(['fixed', 'bidding'], 'fixed = ราคาระบบ · bidding = เปิดให้เสนอราคา'), bid_hours: S.int, contract_id: d(S.uuid, 'ราคาตามสัญญา') },
      ['cargo_type', 'cargo_desc', 'weight_tons', 'vehicle_class', 'origin', 'destination', 'pickup_date', 'payer', 'payment_method', 'pricing_mode'], { external_ref: 'SO-10025', cargo_type: 'vegetable_fruit', cargo_desc: 'ผักรวม 400 ลัง', weight_tons: 8, vehicle_class: '10w', origin: FROM, destination: TO, pickup_date: '2027-01-15', pickup_time_from: '08:00', payer: 'requester', payment_method: 'transfer', pricing_mode: 'fixed' })],
  ['post', '/shipments/{id}/award', 'ผู้เรียกรถ', 'shipments.create', 'เลือกผู้ขนส่งจากราคาที่เสนอ', null, obj({ bid_id: S.uuid }, ['bid_id'])],
  ['post', '/shipments/{id}/cancel', 'ผู้เรียกรถ', 'shipments.create', 'ยกเลิกงานก่อนรับสินค้า', null, obj({ reason: S.str }, ['reason'])],
  ['post', '/shipments/{id}/confirm-received', 'ผู้เรียกรถ', 'shipments.create', 'ยืนยันรับสินค้า', 'ยอดเงินเกิดหลังยืนยัน', obj({ received_by: S.str })],
  ['get', '/offers', 'รับงาน', 'jobs.respond', 'งานที่เสนอถึงท่าน', 'ตอบภายใน expires_at · ก่อนรับงานเห็นเฉพาะจังหวัด สินค้า และราคา'],
  ['get', '/shipments/available', 'รับงาน', 'jobs.respond', 'งานที่เปิดรับทั่วไป'],
  ['post', '/shipments/{id}/accept', 'รับงาน', 'jobs.respond', 'รับงาน', 'ระบุรถและคนขับมาพร้อมกันได้ · ได้งานแต่จัดรถไม่ได้ คำตอบมี assignment_error ให้เรียก /assign ใหม่', obj({ offer_id: d(S.uuid, 'เว้นได้เมื่อมีข้อเสนอเดียว'), external_ref: ref, ...vehicle }, [], { license_plate: '70-1234', driver_phone: '0812345678', external_ref: 'TMS-889' })],
  ['post', '/shipments/{id}/decline', 'รับงาน', 'jobs.respond', 'ไม่รับงาน', 'ระบบเสนอรถคันถัดไปทันที', obj({ offer_id: S.uuid, reason: S.str })],
  ['post', '/shipments/{id}/bid', 'รับงาน', 'jobs.respond', 'เสนอราคา แก้ราคา หรือถอนราคา', null, obj({ price: S.num, note: S.str, withdraw: S.bool }, [], { price: 7800 })],
  ['post', '/shipments/{id}/assign', 'รับงาน', 'jobs.respond', 'กำหนดหรือเปลี่ยนรถและคนขับ', 'รถหรือคนขับที่ติดงานช่วงเดียวกัน ระบบตอบ 409 time_conflict · เปลี่ยนระหว่างทางต้องใส่ reason', obj({ ...vehicle, reason: S.str, rig: d({ type: 'object' }, 'งานหัวลาก: { trailer_id, container_id | container_no }') }, [], { license_plate: '70-1234', driver_phone: '0812345678' })],
  ['post', '/shipments/{id}/status', 'ระหว่างขนส่ง', 'jobs.update', 'ส่งสถานะ', 'picked_up → in_transit → delivered หรือรหัสของท่านที่ตั้งในตารางเทียบสถานะ · สถานะเก่ามาช้าไม่ย้อนงาน · งานหลายจุดใส่ stop_id และ status เป็น arrived loaded delivered failed', obj({ status: S.str, recorded_at: at, note: S.str, temp_c: S.num, stop_id: S.uuid, lots: arr(obj({ lot_id: S.uuid, good: S.num, damaged: S.num, rejected: S.num, missing: S.num })), rig: { type: 'object' }, handover: { type: 'object' } }, ['status'], { status: 'picked_up' })],
  ['post', '/shipments/{id}/tracking', 'ระหว่างขนส่ง', 'jobs.update', 'ส่งพิกัดของงานเดียว', 'จุดเดียว หรือ points ไม่เกิน 200 จุด · ห่างกันไม่ถึง 20 วินาทีนับเป็นจุดซ้ำ · ส่งถึงแล้วหยุดรับ (tracking: stopped)', obj({ ...point, points: arr(obj(point, ['lat', 'lng'])) }, [], { lat: 13.75, lng: 100.02, speed_kmh: 62 })],
  ['post', '/tracking', 'ระหว่างขนส่ง', 'jobs.update', 'ส่งพิกัดหลายงานในคำขอเดียว', 'ไม่เกิน 500 งาน แนะนำสำหรับบริษัทที่มีรถจำนวนมาก · ผลแยกรายงาน งานที่ผิดไม่กระทบงานอื่น', obj({ items: arr(obj({ shipment_id: S.uuid, external_ref: ref, ...point }, ['lat', 'lng']), { maxItems: 500 }) }, ['items'], { items: [{ external_ref: 'TMS-889', lat: 13.75, lng: 100.02 }] })],
  ['post', '/shipments/{id}/pod', 'ระหว่างขนส่ง', 'jobs.update', 'ส่งหลักฐานส่งมอบ', 'ปิดงานเป็น delivered ในคำสั่งเดียวกัน · mark_delivered: false = เก็บหลักฐานอย่างเดียว · ของเสียหายหรือขาดแจ้งผู้เรียกรถทันที', obj({ received_by: S.str, files, qty_good: S.num, qty_damaged: S.num, qty_rejected: S.num, qty_missing: S.num, note: S.str, lat: S.num, lng: S.num, recorded_at: at, stage: en(['delivery', 'pickup']), stop_id: S.uuid, lots: arr({ type: 'object' }), mark_delivered: S.bool }, ['files'], { received_by: 'คุณสมหญิง', qty_good: 398, qty_damaged: 2, files: [{ kind: 'photo', data: 'data:image/jpeg;base64,...' }] })],
  ['post', '/shipments/{id}/incidents', 'ระหว่างขนส่ง', 'jobs.update', 'แจ้งล่าช้าหรือเหตุขัดข้อง', 'รหัสดูที่ /partners/services', obj({ code: S.str, detail: S.str, occurred_at: at, lat: S.num, lng: S.num, files }, ['code'], { code: 'late', detail: 'รถติดหน้าด่าน' })],
  ['get', '/shipments', 'ดูงาน', 'shipments.read', 'รายการงาน', 'ใหม่ไปเก่า · หน้าถัดไปใช้ next_cursor', null, [['role', 'carrier | shipper'], ['status', 'สถานะมาตรฐานหรือรหัสของท่าน'], ['external_ref', 'ค้นด้วยเลขของท่าน'], ['limit', 'ไม่เกิน 200'], ['cursor', '']]],
  ['get', '/shipments/{id}', 'ดูงาน', 'shipments.read', 'รายละเอียดงาน', 'ที่อยู่ เบอร์ติดต่อ และหลักฐาน เห็นเฉพาะคู่งาน'],
  ['get', '/vehicles', 'ดูงาน', 'shipments.read', 'รถในทะเบียนของท่าน'],
  ['get', '/drivers', 'ดูงาน', 'shipments.read', 'คนขับในทะเบียนของท่าน'],
  ['get', '/settlements', 'การเงิน', 'settlements.read', 'ยอดค้างจ่ายและค้างรับ', 'การแจ้งโอนและยืนยันรับเงินทำในพอร์ทัลโดยคน', null, [['side', 'payer | payee'], ['state', 'open due overdue held paid refund_due'], ['month', 'YYYY-MM']]],
  ['post', '/webhooks/register', 'Webhook', 'webhooks', 'ลงทะเบียนปลายทาง', 'คำตอบมี secret ครั้งเดียว · ระบบส่ง webhook.ping ทันที ตอบ 2xx แล้วจึงเริ่มส่งเหตุการณ์', obj({ url: d(S.str, 'https โดเมนสาธารณะ พอร์ต 443 หรือ 8443'), events: arr(en(Object.keys(P.EVENTS)), { description: 'เว้นว่าง = ทุกเหตุการณ์' }) }, ['url'], { url: 'https://tms.example.co.th/agrolink', events: ['offer.created', 'shipment.cancelled'] })],
  ['get', '/webhooks', 'Webhook', 'webhooks', 'ปลายทางทั้งหมด'],
  ['delete', '/webhooks/{id}', 'Webhook', 'webhooks', 'ลบปลายทาง'],
  ['get', '/events', 'Webhook', 'webhooks', 'ไล่อ่านเหตุการณ์ย้อนหลัง 30 วัน', 'ใช้ตามเหตุการณ์ที่พลาด ส่ง after = next_after ของครั้งก่อน', null, [['after', 'sequence ล่าสุดที่ได้รับ'], ['limit', 'ไม่เกิน 500']]],
];
/** ใช้ Idempotency-Key: บังคับทุก POST ที่เปลี่ยนข้อมูล ยกเว้นรายการนี้ */
const NO_IDEM = new Set(['/partners/register', '/oauth/token', '/quotes', '/shipments/{id}/tracking', '/tracking']);

function build(base) {
  const paths = {};
  for (const [method, path, tag, scope, summary, description, body, query] of OPS) {
    const open = tag === 'เริ่มต้น' && ['/partners/register', '/oauth/token', '/openapi.json'].includes(path); const idem = method === 'post' && !NO_IDEM.has(path); const code = ['/shipments', '/quotes', '/shipments/{id}/pod', '/shipments/{id}/incidents', '/webhooks/register'].includes(path) && method === 'post' ? 201 : path === '/partners/register' ? 202 : 200;
    const parameters = [...(path.includes('{id}') ? [{ name: 'id', in: 'path', required: true, schema: S.uuid }] : []), ...(idem ? [{ $ref: '#/components/parameters/IdempotencyKey' }] : []), ...(query || []).map(([name, q]) => ({ name, in: 'query', required: false, ...(q ? { description: q } : {}), schema: S.str }))];
    paths[path] = { ...paths[path], [method]: { tags: [tag], summary, ...(description ? { description } : {}), operationId: `${method}_${path.replace(/[{}]/g, '').split(/[/.-]/).filter(Boolean).join('_')}`, ...(scope ? { 'x-scope': scope } : {}), security: open ? [] : [{ apiKey: [] }], ...(parameters.length ? { parameters } : {}),
      ...(body ? { requestBody: { required: (body.required || []).length > 0, content: { [path === '/oauth/token' ? 'application/x-www-form-urlencoded' : 'application/json']: { schema: body } } } } : {}), responses: { [code]: { description: 'สำเร็จ' }, ...(open ? {} : { default: { $ref: '#/components/responses/Error' } }) } } };
  }
  return { openapi: '3.0.3', info: { title: 'AgroLink Logistics API', version: '1.0.0', description: 'เชื่อมระบบของบริษัทขนส่งและผู้เรียกรถกับ AgroLink — กติกาเดียวกับหน้าเว็บทุกข้อ' }, servers: [{ url: base }], tags: [...new Set(OPS.map((o) => o[2]))].map((name) => ({ name })), paths,
    'x-webhook-events': P.EVENTS, 'x-scopes': P.SCOPES,
    components: { securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'กุญแจ agl_live_… / agl_test_… หรือ access token จาก /oauth/token' } }, parameters: { IdempotencyKey: { name: 'Idempotency-Key', in: 'header', required: true, description: 'ข้อความ 8–128 ตัว ใหม่ทุกคำสั่ง · ส่งซ้ำเมื่อไม่ได้คำตอบให้ใช้ค่าเดิม', schema: { type: 'string', minLength: 8, maxLength: 128 } } },
      responses: { Error: { description: 'ไม่สำเร็จ', content: { 'application/json': { schema: obj({ error: obj({ code: S.str, message: S.str, field: S.str, trace_id: S.uuid, details: { type: 'object' } }, ['code', 'message', 'trace_id']) }, ['error']) } } } } } };
}
module.exports = { build, OPS };
