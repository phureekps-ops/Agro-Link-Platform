#!/usr/bin/env node
/**
 * สร้างเอกสาร OpenAPI 3.0 ของระบบจัดซื้อ (Rice Procurement SDS R7) จากเส้นทางจริงในโค้ด
 *   node tools/gen-rice-openapi.js  →  backend/openapi/rice-procurement.openapi.json
 * ทุกเส้นทางมาจาก router.get/post/... ของไฟล์ในรายการ FILES (ไม่ต้องดูแลรายการ path ด้วยมือ)
 * คำอธิบายมาจากความเห็นเหนือเส้นทาง · เส้นทางหลักของ SDS มี request body ละเอียดใน CORE ด้านล่าง
 * เปิดดูด้วย Swagger UI / Swagger Editor (https://editor.swagger.io) หรือ Redoc ได้
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'backend', 'src', 'routes');
const FILES = [
  ['ricetrade', 'Sourcing core — requirements, offers, allocation, PO, delivery'], ['riceNegotiation', 'Negotiation center'], ['riceMasterPo', 'Master PO & amendments'],
  ['riceSettlement', 'Settlement & AgroLink fees'], ['riceRoles', 'Team, procurement desk, third-party inspection, Quality Passport'], ['riceReports', 'Reports & KPI'],
  ['riceDemo', 'Demo transaction (SDS acceptance)'], ['ricequality', 'Quality inspection & weigh tickets'], ['ricetransport', 'Transport orders'], ['ricetracking', 'Tracking & unloading queue'],
  ['ricefinance', 'Procurement financing & invoices'], ['ricefa', 'Framework agreements'], ['ricecommodity', 'Commodities, forecasts, supply listings'],
  ['ricecompliance', 'Supplier registrations/licenses'], ['riceprices', 'Market prices'], ['ricescore', 'Carrier scores'],
];
const ROUTE_RE = /^(router|admin)\.(get|post|put|patch|delete)\(\s*'([^']+)'/;

function summaryAbove(lines, i) {
  for (let k = i - 1; k >= Math.max(0, i - 12); k -= 1) {
    const l = lines[k].trim();
    if (!l) break;
    if (/^(router|admin)\./.test(l) || /^\}\)\);?$/.test(l)) break;
    const m = l.match(/^(?:\/\*\*|\*|\/\/)\s*(.+?)\s*(?:\*\/)?$/);
    if (m && m[1] && !/^eslint/.test(m[1]) && m[1] !== '/') {
      // หาบรรทัดแรกของก้อนความเห็น
      let first = m[1];
      for (let j = k - 1; j >= Math.max(0, k - 8); j -= 1) {
        const p = lines[j].trim();
        const mm = p.match(/^(?:\/\*\*|\*|\/\/)\s*(.+?)\s*$/);
        if (!mm || /^(router|admin)\./.test(p)) break;
        first = mm[1];
      }
      return first.replace(/^\/\*\*\s*/, '').slice(0, 300);
    }
  }
  return null;
}

const str = { type: 'string' }; const num = { type: 'number' }; const int = { type: 'integer' }; const bool = { type: 'boolean' }; const uuid = { type: 'string', format: 'uuid' };
const date = { type: 'string', format: 'date' }; const obj = (properties, required) => ({ type: 'object', properties, ...(required ? { required } : {}) });
// เส้นทางหลักตามขั้นของ SDS (Final Acceptance) — request body ละเอียด
const CORE = {
  'POST /ricetrade/lots': obj({ product_form: { type: 'string', enum: ['milled', 'paddy'] }, rice_type: { type: 'string', enum: ['hom_mali', 'pathum_thani', 'white', 'glutinous', 'parboiled', 'brown', 'colored', 'other'] }, variety: str, harvest_season: str, on_hand: num, moisture_percent: num, quality: { type: 'object', additionalProperties: num }, asking_price: num, warehouse_name: str, warehouse_address: str, province: str, center_id: uuid }, ['product_form', 'rice_type', 'on_hand', 'warehouse_name', 'warehouse_address', 'province']),
  'POST /ricetrade/requirements': obj({ buyer_type: { type: 'string', enum: ['export', 'domestic'] }, product_form: str, rice_type: str, variety: str, commodity_id: uuid, product_description: str, quantity: num, unit_code: str, delivery_from: date, delivery_to: date, supplier_types: { type: 'array', items: str }, contract_kind: { type: 'string', enum: ['spot', 'standing'] }, duration_minutes: { type: 'integer', minimum: 5 }, mill_confirm_hours: int, receiving_point_id: uuid, procurement_method: { type: 'string', enum: ['open', 'invited', 'reverse_auction'] }, invited_org_ids: { type: 'array', items: uuid }, quality_requirements: { type: 'array', items: { type: 'object' } }, weight_tolerance_percent: num, target_price: num, packaging: str, payment_terms: str }, ['quantity', 'delivery_from', 'delivery_to', 'duration_minutes', 'receiving_point_id']),
  'PUT /ricetrade/rounds/{id}/offer': obj({ price_basis: { type: 'string', enum: ['delivered', 'ex_mill'] }, unit_price: num, max_qty: num, min_qty: num, origin_address: str, origin_province: str, lot_id: uuid, note: str }, ['price_basis', 'unit_price', 'max_qty', 'origin_address', 'origin_province']),
  'POST /ricetrade/offers/{id}/negotiation': obj({ kind: { type: 'string', enum: ['message', 'proposal'] }, message: str, changes: obj({ unit_price: num, quantity: num, delivery_from: date, delivery_to: date, packaging: str, transport_terms: str, quality_terms: str }), file_ids: { type: 'array', items: uuid } }, ['kind']),
  'POST /ricetrade/negotiation/{entryId}/respond': obj({ action: { type: 'string', enum: ['accept', 'reject', 'counter'] }, note: str, changes: { type: 'object' } }, ['action']),
  'POST /ricetrade/allocations/{id}/decision': obj({ accept: bool, note: str }, ['accept']),
  'POST /ricetrade/allocations/{id}/deliveries': obj({ delivered_on: date, quantity: num, vehicle_plate: str, ticket_ref: str, lot_no: str, manufactured_on: date, photo_file_ids: { type: 'array', items: uuid } }, ['delivered_on', 'quantity']),
  'POST /ricetrade/deliveries/{id}/tickets': obj({ side: { type: 'string', enum: ['origin', 'destination'] }, ticket_no: str, weighbridge: str, gross_kg: num, tare_kg: num, weighed_at: { type: 'string', format: 'date-time' }, data_source: str }, ['side', 'ticket_no', 'gross_kg', 'tare_kg']),
  'POST /ricetrade/deliveries/{id}/decision': obj({ decision: { type: 'string', enum: ['accept', 'conditional', 'reject', 'dispute'] }, deduction_percent: num, note: str, received_by: str }, ['decision']),
  'POST /ricetrade/inspection-requests': obj({ inspector_org_id: uuid, lot_id: uuid, delivery_id: uuid, scope: str, inspection_location: str }, ['inspector_org_id', 'scope']),
  'POST /ricetrade/inspection-requests/{id}/result': obj({ result: { type: 'string', enum: ['PASS', 'CONDITIONAL_PASS', 'FAIL', 'RETEST_REQUIRED'] }, measurements: { type: 'object', additionalProperties: num }, equipment: str, calibration: str, sample_ref: str, sample_qty: str, lab_name: str, inspector_name: str, inspected_at: { type: 'string', format: 'date-time' }, note: str, file_ids: { type: 'array', items: uuid } }, ['result', 'measurements', 'equipment', 'calibration', 'sample_ref', 'inspector_name', 'inspected_at']),
  'POST /ricetrade/settlements': obj({ allocation_id: uuid, vat_percent: { type: 'number', enum: [0, 7] }, wht_percent: { type: 'number', enum: [0, 1, 2, 3, 5] }, adjustments: { type: 'array', items: obj({ label: str, amount: num, reason: str }) }, note: str }, ['allocation_id']),
  'POST /ricetrade/settlements/{id}/decision': obj({ action: { type: 'string', enum: ['approve', 'return'] }, note: str }, ['action']),
  'POST /ricetrade/settlements/{id}/payment': obj({ paid_on: date, ref: str, amount: num }, ['paid_on', 'ref', 'amount']),
  'POST /ricetrade/settlements/{id}/acknowledge': obj({ received: bool, note: str }, ['received']),
  'POST /admin/procurement-fees/agreements': obj({ name: str, buyer_org_id: uuid, supplier_org_id: uuid, master_id: uuid, fee_type: { type: 'string', enum: ['percent', 'per_unit', 'fixed'] }, rate: num, payer: { type: 'string', enum: ['buyer', 'supplier'] }, valid_from: date, valid_to: date }, ['name', 'fee_type', 'rate', 'payer']),
  'POST /admin/procurement-desk/rounds/{id}/recommendation': obj({ lines: { type: 'array', items: obj({ offer_id: uuid, quantity: num }) }, note: str }, ['lines']),
};
const REPORT_PARAMS = ['from', 'to', 'rice_type', 'province', 'buyer_id', 'supplier_id', 'side', 'format', 'include_demo'];

/** คำอธิบายจากรายการเส้นทางในหัวไฟล์/ความเห็น เช่น " *   POST /rounds/:id/accept — ..." (path แบบมีหรือไม่มี prefix) */
function headerDocs(text) {
  const out = {};
  const re = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[A-Za-z0-9_/:.\-]+)([^\n]*)/g;
  let m;
  while ((m = re.exec(text))) {
    const rest = m[3].split(/\s(?:GET|POST|PUT|PATCH|DELETE)\s+\//)[0].replace(/^[\s—–:·-]+/, '').replace(/\s*\*\/\s*$/, '').trim();
    const p = m[2].replace(/^\/(ricetrade|admin)(?=\/)/, '');
    const k = `${m[1].toLowerCase()} ${p}`;
    if (rest && !out[k]) out[k] = rest.slice(0, 300);
  }
  return out;
}

// เส้นทางที่ไม่มีคำอธิบายในโค้ด
const SUMMARY = {
  'post /ricetrade/rounds/{id}/decline': 'Exporter declines a broker sourcing round (reason required)',
  'get /ricetrade/receiving-points': 'Buyer receiving points / plants', 'put /ricetrade/receiving-points/{id}': 'Update a receiving point', 'post /ricetrade/receiving-points/{id}/deactivate': 'Retire a receiving point',
  'put /ricetrade/rounds/{id}/offer': 'Supplier submits or updates an offer (max quantity ≤ lot free stock)', 'post /ricetrade/rounds/{id}/offer/withdraw': 'Supplier withdraws its offer while open',
  'get /ricetrade/allocations/mine': 'Supplier allocations, POs and deliveries', 'post /ricetrade/allocations/{id}/decision': 'Supplier confirms/declines an allocated quantity (confirm reserves lot stock)',
  'get /ricetrade/lots': 'Supplier rice lots with on hand / reserved / blocked / free stock', 'get /ricetrade/lots/{id}/movements': 'Lot stock movement ledger',
  'get /ricetrade/centers': 'Collection centers / warehouses', 'put /ricetrade/centers/{id}': 'Update collection center capacity', 'post /ricetrade/centers/{id}/deactivate': 'Retire a collection center',
  'get /ricetrade/transport/rounds': 'Rounds needing freight quotes (carriers)', 'put /ricetrade/offers/{id}/transport-quote': 'Carrier quotes freight per origin', 'post /ricetrade/offers/{id}/transport-quote/withdraw': 'Withdraw freight quote',
  'get /ricetrade/procurement-fees': 'AgroLink procurement fees payable by the caller', 'post /ricetrade/procurement-fees/{id}/report': 'Payer reports a fee transfer',
  'get /admin/procurement-fees/agreements': 'List fee agreements', 'post /admin/procurement-fees/agreements': 'Create a configurable fee agreement (percent / per unit / fixed; buyer or supplier pays)',
  'put /admin/procurement-fees/agreements/{id}': 'Update rate / active flag of a fee agreement', 'post /admin/procurement-fees/charges/{id}/decision': 'Team confirms paid / rejects / waives a fee charge',
  'get /ricetrade/team': 'Organization staff (owner only)', 'post /ricetrade/team': 'Add staff (rice.warehouse / rice.viewer) — returns a one-time login code', 'post /ricetrade/team/{id}/deactivate': 'Close a staff account',
  'post /ricetrade/rounds/{id}/recommendation/{recId}/{action}': 'Buyer applies or dismisses the procurement officer recommendation (action = apply | dismiss)',
  'get /ricetrade/inspection-targets': 'Lots / delivery trips the caller may request inspection for', 'get /ricetrade/inspection-requests': 'Inspection requests (mine, to me as inspector, on my lots)',
  'get /admin/procurement-desk/rounds/{id}': 'Procurement desk: round detail (offers, negotiations, allocations, recommendations, master PO)',
  'get /admin/procurement-reports/kpi': 'Platform-wide 17 KPIs (demo data excluded unless include_demo=1)', 'get /admin/procurement-reports/{key}': 'Platform-wide report (json / csv / xlsx)',
  'get /admin/procurement-demo/runs/{id}': 'Demo run status and step log',
  'post /admin/procurement-demo/runs/{id}/retry': 'Resume a failed demo run at the same step (completed calls are not repeated)',
  'post /ricetrade/transport/orders/{id}/bid/withdraw': 'Carrier withdraws a transport bid', 'post /ricetrade/transport/trips/{id}/arrive': 'Record truck arrival at destination',
  'post /ricetrade/transport/trips/{id}/driver-link/revoke': 'Revoke the driver link', 'post /ricetrade/transport/trips/{id}/devices/{did}/detach': 'Detach a GPS device from a trip',
  'put /ricetrade/dock/points/{id}/config': 'Configure unloading queue for a receiving point', 'post /ricetrade/dock/bookings/{id}/complete': 'Mark unloading completed', 'post /ricetrade/dock/bookings/{id}/no-show': 'Mark a no-show',
  'get /ricetrade/finance/applications': 'Procurement loan applications', 'get /ricetrade/finance/applications/{id}': 'Loan application detail',
  'post /ricetrade/invoices': 'Issue an invoice (goods or freight) from buyer-accepted trips', 'post /ricetrade/invoices/{id}/cancel': 'Cancel an invoice without payments',
  'put /ricetrade/factories/{pointId}': 'Plant profile for demand forecasting', 'get /ricetrade/supply/mine': 'My supply listings', 'post /ricetrade/supply': 'Create a supply listing',
  'put /ricetrade/supply/{id}': 'Update a supply listing', 'post /ricetrade/supply/{id}/status': 'Pause / reopen / close a supply listing', 'post /ricetrade/forecasts': 'Create a demand forecast (draft)',
};

const paths = {};
for (const [file, tag] of FILES) {
  const text = fs.readFileSync(path.join(ROOT, `${file}.js`), 'utf8');
  const hdr = headerDocs(text);
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const m = line.trim().match(ROUTE_RE);
    if (!m) return;
    const prefix = m[1] === 'admin' ? '/admin' : '/ricetrade';
    const method = m[2];
    const p = prefix + m[3].replace(/:([A-Za-z_]+)/g, '{$1}');
    const params = [...p.matchAll(/\{([A-Za-z_]+)\}/g)].map((x) => ({ name: x[1], in: 'path', required: true, schema: /id$/i.test(x[1]) ? uuid : str }));
    if (/\/reports\b|procurement-reports/.test(p) && method === 'get') {
      REPORT_PARAMS.forEach((q) => params.push({ name: q, in: 'query', required: false, schema: q === 'format' ? { type: 'string', enum: ['json', 'csv', 'xlsx'] } : str }));
    }
    const key = `${method.toUpperCase()} ${p}`;
    const op = {
      tags: [prefix === '/admin' ? `${tag} (platform)` : tag], summary: hdr[`${method} ${m[3]}`] || summaryAbove(lines, i) || SUMMARY[`${method} ${p}`] || key, operationId: `${method}_${p.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
      security: [{ bearer: [] }], parameters: params.length ? params : undefined,
      responses: { 200: { description: 'OK' }, 201: method === 'get' ? undefined : { description: 'Created' }, 400: { $ref: '#/components/responses/Error' }, 401: { description: 'Missing/invalid token' }, 403: { $ref: '#/components/responses/Error' }, 404: { $ref: '#/components/responses/Error' }, 409: { $ref: '#/components/responses/Error' } },
    };
    if (CORE[key]) op.requestBody = { required: true, content: { 'application/json': { schema: CORE[key] } } };
    else if (method !== 'get' && method !== 'delete') op.requestBody = { required: false, content: { 'application/json': { schema: { type: 'object' } } } };
    Object.keys(op.responses).forEach((k) => op.responses[k] === undefined && delete op.responses[k]);
    if (!op.parameters) delete op.parameters;
    paths[p] = paths[p] || {};
    paths[p][method] = op;
  });
}
const doc = {
  openapi: '3.0.3',
  info: {
    title: 'AgroLink Procurement API — Rice / Animal Feed / Fertilizer',
    version: '1.0.0-sds',
    description: 'สร้างจากโค้ดจริงด้วย tools/gen-rice-openapi.js · เอกสารประกอบ RICE_PROCUREMENT_SDS.md\n\n'
      + 'ทุกเส้นทางต้องมี Bearer token: บัญชีองค์กร (subjectType organization), พนักงานในทีม (organization_member — สิทธิ์ตามบทบาท rice.warehouse/rice.viewer) หรือทีมงาน (platform) สำหรับ /admin\n'
      + 'ข้อผิดพลาดคืน JSON { error: "<code>", ...รายละเอียด } · ไม่มีการอนุมัติอัตโนมัติ — ทุกขั้นสำคัญต้องให้ฝ่ายที่เกี่ยวข้องยืนยัน',
  },
  servers: [{ url: 'https://agrolink-backend-vhv6.onrender.com', description: 'Production' }, { url: 'http://localhost:4000', description: 'Local' }],
  tags: FILES.map(([, t]) => ({ name: t })),
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    responses: { Error: { description: 'Error code', content: { 'application/json': { schema: obj({ error: str }, ['error']) } } } },
  },
  paths,
};
const out = path.join(__dirname, '..', 'backend', 'openapi', 'rice-procurement.openapi.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${JSON.stringify(doc, null, 1)}\n`);
console.log(`${Object.values(paths).reduce((n, m) => n + Object.keys(m).length, 0)} operations · ${Object.keys(paths).length} paths → ${path.relative(process.cwd(), out)}`);
