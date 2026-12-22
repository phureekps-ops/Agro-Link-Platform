// ระบบขนส่งกลาง L1 (grant_logistics_l1.sql) — คำสั่งขนส่งจากใบสั่งซื้อ · ประกวดราคาค่าขนส่ง · เที่ยวรถ (รถ + คนขับ) · ผูกการส่งมอบกับเที่ยวรถ
// ผู้จ่ายค่าขนส่ง (ราคาหน้าคลัง = ผู้ซื้อ · ราคาส่งถึง = ผู้ขาย) ใช้หน้า "🚛 คำสั่งขนส่ง" · ผู้ขนส่งใช้หน้า "🚚 งานขนส่ง / เสนอค่าขนส่ง"
// โหลดก่อน dashboard.js — เรียกตัวช่วยของ dashboard.js (API, ME, esc, num, money, dOnly, dt, toast, run, errText, table, badge) ตอนถูกเรียกเท่านั้น

const TR_ERR = {
  invalid_truck_capacity: "ความจุรถต่อเที่ยว 1–60 ตัน", invalid_pickup_window: "ช่วงวันรับสินค้าไม่ถูกต้อง (เริ่มวันนี้หรือหลังจากนี้)",
  invalid_vehicle_class: "เลือกประเภทรถ", invalid_cargo_form: "เลือกลักษณะสินค้า", invalid_requirements: "ข้อกำหนดยาวเกินไป",
  invalid_method: "เลือกวิธีหาผู้ขนส่ง", invalid_tender_hours: "ระยะเวลารับข้อเสนอ 1–168 ชั่วโมง",
  nothing_to_ship: "ใบสั่งซื้อนี้ส่งครบแล้ว", transport_order_exists: (e) => `ใบสั่งซื้อนี้มีคำสั่งขนส่ง ${e.order_no} อยู่แล้ว`,
  freight_already_agreed: (e) => `ตกลงค่าขนส่งไว้ตอนจัดหาแล้ว${e.carrier ? ` (${e.carrier})` : ""} — เลือกวิธี "ใช้ผู้ขนส่งที่ตกลงไว้"`,
  no_agreed_carrier: "ยังไม่มีผู้ขนส่งที่ตกลงไว้ตอนจัดหา", invited_carriers_required: "เลือกผู้ขนส่งที่จะเชิญอย่างน้อย 1 ราย",
  invalid_invited_carrier: "ผู้ขนส่งที่เลือกไม่ใช่สมาชิกขนส่งที่ผ่านการยืนยัน", transport_order_not_found: "ไม่พบคำสั่งขนส่ง",
  bid_not_found: "ไม่พบข้อเสนอนี้ (อาจถูกถอนแล้ว)", carrier_not_member: "ผู้ขนส่งรายนี้สมาชิกภาพขนส่งหมดอายุ",
  transport_order_not_open: "คำสั่งขนส่งนี้ปิดรับข้อเสนอแล้ว", transport_order_cancelled: "คำสั่งขนส่งนี้ถูกยกเลิกแล้ว",
  transport_order_not_awarded: "คำสั่งขนส่งนี้ยังไม่ได้มอบงาน", reason_required: "กรอกเหตุผล",
  trips_in_progress: (e) => `ยกเลิกไม่ได้ — มี ${num(e.trips, 0)} เที่ยวที่ออกเดินทาง/ส่งมอบแล้ว`,
  cannot_bid_own_order: "เสนอราคาคำสั่งขนส่งขององค์กรตนเองไม่ได้", not_invited: "คำสั่งขนส่งนี้เชิญเฉพาะราย",
  vehicle_class_mismatch: (e) => `ผู้จ่ายต้องการรถประเภท ${TR_VCLASS[e.required] || e.required}`,
  invalid_price_per_ton: "กรอกค่าขนส่ง (บาท/ตัน)", invalid_trucks_per_day: "จำนวนรถต่อวัน 1–200 คัน", invalid_available_from: "วันพร้อมรับงานไม่ถูกต้อง",
  invalid_note: "หมายเหตุยาวเกินไป", trip_not_found: "ไม่พบเที่ยวรถ", vehicle_not_found: "เลือกรถของท่าน (ที่ใช้งานอยู่)", driver_not_found: "เลือกคนขับของท่าน",
  invalid_planned_date: "เลือกวันที่วิ่ง", driver_license_expired: (e) => `ใบขับขี่หมดอายุ ${dOnly(e.license_expires_on)} — ก่อนวันวิ่ง`,
  trip_already_started: "เที่ยวนี้ออกเดินทางแล้ว เปลี่ยนรถ/คนขับไม่ได้", trip_status_conflict: "สถานะเที่ยวเปลี่ยนไปแล้ว — โหลดใหม่",
  invalid_planned_tons: "กรอกปริมาณเที่ยว (ตัน)", exceeds_remaining: (e) => `เกินปริมาณที่ยังไม่ได้จัดเที่ยว — เพิ่มได้อีก ${num(e.room)} ตัน`,
  trip_not_available: "เที่ยวรถนี้ใช้ไม่ได้ (ยังไม่กำหนดรถ/คนขับ หรือผูกการส่งมอบไปแล้ว)",
  invalid_location: "พิกัดไม่ถูกต้อง (กรอกทั้งละติจูดและลองจิจูด)",
  invalid_detention_free_minutes: "เวลารอฟรี 0–1,440 นาที", invalid_detention_rate: "ค่ารอลงสินค้า 0–100,000 บาท/ชั่วโมง",
};
const TR_VCLASS = { any: "ไม่ระบุ", "6w": "6 ล้อ", "10w": "10 ล้อ", trailer: "พ่วง / เทรลเลอร์" };
const TR_CARGO = { bulk: "เทกอง", bag: "กระสอบ", bigbag: "บิ๊กแบ็ก", tank: "แท็งก์", other: "อื่น ๆ" };
const TR_METHOD = { open: "เปิดให้ผู้ขนส่งสมาชิกทุกราย", invited: "เชิญเฉพาะราย", agreed: "ใช้ผู้ขนส่งที่ตกลงไว้ตอนจัดหา" };
const TR_STATUS = { open: ["เปิดรับข้อเสนอ", "status-active"], awarded: ["มอบงานแล้ว", "status-approved"], cancelled: ["ยกเลิก", "status-declined"] };
const TRIP_STATUS = {
  planned: ["รอกำหนดรถ", "status-pending"], assigned: ["กำหนดรถแล้ว", "status-active"], in_transit: ["กำลังขนส่ง", "status-active"],
  arrived: ["ถึงปลายทาง", "status-approved"], cancelled: ["ยกเลิก", "status-declined"],
};
const TRIP_WARN = {
  over_capacity: (w) => `บรรทุก ${num(w.planned_tons)} ตัน เกินความจุรถ ${num(w.capacity_ton)} ตัน`, capacity_unknown: () => "รถคันนี้ยังไม่ได้ระบุความจุ",
  vehicle_membership_unpaid: () => "ค่าสมาชิกรถคันนี้ยังไม่ชำระ", after_pickup_window: (w) => `วันวิ่งเลยช่วงรับสินค้า (ถึง ${dOnly(w.pickup_to)})`,
  same_day_other_trip: (w) => `รถ/คนขับมีงานอื่นวันเดียวกันอีก ${num(w.trips, 0)} เที่ยว`,
};
/** เวลาจบก่อนเวลาเริ่ม = จบวันถัดไป (งานข้ามคืน) */
function trPlan(id) {
  const d = trEl("date", id).value; const a = trEl("ts", id).value; const b = trEl("te", id).value;
  if (!d || !a || !b) return {};
  const end = b > a ? d : new Date(new Date(`${d}T00:00:00Z`).getTime() + 864e5).toISOString().slice(0, 10);
  return { plan_start_at: `${d}T${a}:00+07:00`, plan_end_at: `${end}T${b}:00+07:00` };
}
const trToday = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const trEl = (n, k) => document.querySelector(`[data-tr="${n}"][data-k="${CSS.escape(k)}"]`);
const trWarn = (ws) => (ws || []).map((w) => `<div style="color:#b54708; font-size:12.5px;">⚠ ${esc(TRIP_WARN[w.code] ? TRIP_WARN[w.code](w) : AgroLinkFleet.warningText(w) || w.code)}</div>`).join("");
const trVehicle = (v) => (v ? `${esc(v.plate)}${v.province ? ` ${esc(v.province)}` : ""}<br><span class="muted">${esc(TR_VCLASS[v.wheel_class] || v.wheel_class || "")}${v.capacity_ton ? ` · ${num(v.capacity_ton)} ตัน` : ""}</span>` : '<span class="muted">-</span>');
const trDriver = (d) => (d ? `${esc(d.name)}<br><span class="muted">${esc(d.phone || "")}</span>` : '<span class="muted">-</span>');
const trRoute = (t) => `<div class="detail-line">📍 ${esc(t.origin_address)} จ.${esc(t.origin_province)} → ${esc(t.destination_address)}${t.destination_address && t.destination_address.includes(t.destination_province) ? "" : ` จ.${esc(t.destination_province)}`}</div>`;
const trInfo = (t) => `${trRoute(t)}
  <div class="detail-line">📦 ${esc(t.commodity_name || t.product_description || "")} · ${num(t.total_tons)} ตัน · ${TR_CARGO[t.cargo_form] || t.cargo_form} · รถ ${TR_VCLASS[t.vehicle_class]} · ความจุต่อเที่ยว ${num(t.truck_capacity_tons)} ตัน</div>
  <div class="detail-line">🗓️ รับสินค้า ${dOnly(t.pickup_from)} – ${dOnly(t.pickup_to)}${t.status === "open" && t.closes_at ? ` · ปิดรับข้อเสนอ ${dt(t.closes_at)}` : ""}</div>
  ${t.requirements ? `<div class="detail-line">📋 ข้อกำหนด: ${esc(t.requirements)}</div>` : ""}
  ${Number(t.detention_per_hour) > 0 ? `<div class="detail-line">⏱️ ค่ารอลงสินค้า ${money(t.detention_per_hour)} บาท/ชม. หลังจากอยู่ในโรงงานเกิน ${num(t.detention_free_minutes, 0)} นาที (คิดจากคิวลงสินค้า)</div>` : ""}`;
let TR_CARRIERS = null;
const TR_INV_CTX = {}; // allocation_id → query ต้นทาง/ช่วงรับสินค้า (L3: นับรถเที่ยวกลับ)
const TR_INV = {}; // allocation_id → Map(org_id → ชื่อ) ผู้ขนส่งที่เลือกเชิญ (คงไว้ระหว่างค้นหา)
let TR_INV_T = null;
/** รายชื่อผู้ขนส่งให้ติ๊กเชิญ — รายที่เลือกแล้วอยู่บนสุดเสมอ แม้ไม่อยู่ในผลค้นหา */
function trInvList(k, carriers) {
  const sel = TR_INV[k] || new Map();
  const list = [...[...sel.entries()].filter(([id]) => !carriers.some((x) => x.org_id === id)).map(([id, n]) => ({ org_id: id, org_name: n, picked: true })),
    ...carriers.filter((x) => x.org_id !== ME.org.org_id)];
  if (!list.length) return '<div class="detail-line muted">ไม่พบผู้ขนส่งสมาชิก</div>';
  return `<div style="display:flex; flex-wrap:wrap; gap:6px 16px; font-size:13px; max-height:220px; overflow-y:auto; padding:6px; border:1px solid var(--gray-200, #e5e7eb); border-radius:8px;">${list.map((x) => `<label style="display:inline-flex; gap:4px; align-items:center;">
    <input type="checkbox" style="width:auto;" data-tr-inv="${esc(k)}" data-n="${esc(x.org_name)}" value="${esc(x.org_id)}"${sel.has(x.org_id) ? " checked" : ""}> ${esc(x.org_name)}${x.picked ? "" : ` <span class="muted">(รถ ${num(x.vehicles, 0)} คัน${x.ten_wheel ? ` · 10 ล้อ ${x.ten_wheel}` : ""}${x.trailers ? ` · พ่วง ${x.trailers}` : ""})</span>`}${x.backhaul_trips ? ` <span class="badge status-active" title="มีเที่ยวรถที่จบที่จังหวัดต้นทางในช่วงรับสินค้า">🔁 เที่ยวกลับ ${x.backhaul_trips}</span>` : ""}${typeof scoreBadge === "function" && x.score && x.score.grade ? ` ${scoreBadge(x.score)}` : ""}</label>`).join("")}</div>`;
}
let TR_FLEET = null;
let TR_OPEN_FORM = null;

// ---------------------------------------------------------------- ผู้จ่ายค่าขนส่ง
async function loadShipping() {
  const el = document.getElementById("trEligible");
  const ol = document.getElementById("trOrders");
  if (!el) return;
  try {
    const [elig, mine] = await Promise.all([API.get("/ricetrade/transport/eligible"), API.get("/ricetrade/transport/orders/mine")]);
    el.innerHTML = elig.length ? elig.map((a) => `
      <div class="item-card" style="grid-column:1/-1;">
        <div class="row"><span class="title">${esc(a.po_number || a.round_no)} — ${esc(a.product_description)}</span>
          <span class="badge status-pending">${a.shipper_role === "buyer" ? "ราคาหน้าคลัง · ผู้ซื้อจ่ายค่าขนส่ง" : "ราคาส่งถึง · ผู้ขายจ่ายค่าขนส่ง"}</span></div>
        <div class="detail-line">${a.shipper_role === "buyer" ? `ผู้ขาย ${esc(a.supplier_name)}` : `ผู้ซื้อ ${esc(a.buyer_name)}`} · ยังต้องส่ง <strong>${num(a.remaining_tons)}</strong> จาก ${num(a.quantity)} ตัน · ส่งมอบ ${dOnly(a.delivery_from)} – ${dOnly(a.delivery_to)}</div>
        <div class="detail-line">📍 ${esc(a.origin_address)} จ.${esc(a.origin_province)} → ${esc(a.delivery_address || "")} จ.${esc(a.delivery_province)}</div>
        ${a.agreed_carrier_name ? `<div class="detail-line">🤝 ตกลงค่าขนส่งไว้ตอนจัดหาแล้ว: <strong>${esc(a.agreed_carrier_name)}</strong> ${money(a.transport_per_unit)} บาท/ตัน</div>` : ""}
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-tr-new="${esc(a.allocation_id)}">🚛 เปิดคำสั่งขนส่ง</button></div>
        <div data-tr="form" data-k="${esc(a.allocation_id)}" hidden></div>
      </div>`).join("") : '<div class="empty-state">ไม่มีใบสั่งซื้อที่ต้องจัดขนส่ง (ใบสั่งซื้อที่ท่านเป็นผู้จ่ายค่าขนส่ง และยังส่งไม่ครบ)</div>';
    el._elig = elig;
    const open = elig.find((a) => a.allocation_id === TR_OPEN_FORM);
    if (open) { const box = trEl("form", open.allocation_id); box.innerHTML = await trOrderForm(open); box.hidden = false; } else TR_OPEN_FORM = null;
    ol.innerHTML = mine.length ? mine.map(shipperOrderCard).join("") : '<div class="empty-state">ยังไม่มีคำสั่งขนส่ง</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
async function trOrderForm(a) {
  const k = esc(a.allocation_id);
  const today = trToday();
  const from = a.delivery_from && a.delivery_from > today ? a.delivery_from : today;
  const to = a.delivery_to && a.delivery_to >= from ? a.delivery_to : from;
  // L3: ผู้ขนส่งที่มีรถเที่ยวกลับผ่านจังหวัดต้นทางในช่วงรับสินค้า ขึ้นก่อน
  TR_INV_CTX[a.allocation_id] = `origin_province=${encodeURIComponent(a.origin_province)}&from=${from}&to=${to}`;
  TR_CARRIERS = await API.get(`/ricetrade/transport/carriers?${TR_INV_CTX[a.allocation_id]}`).catch(() => []);
  TR_INV[a.allocation_id] = new Map();
  const carriers = TR_CARRIERS.filter((x) => x.org_id !== ME.org.org_id);
  const nBack = carriers.filter((x) => x.backhaul_trips > 0).length;
  const methods = a.agreed_carrier_id ? ["agreed"] : ["open", "invited"];
  return `
    <div class="form-grid" style="margin-top:6px;">
      <div class="field"><label>ความจุรถต่อเที่ยว (ตัน)</label><input type="number" min="1" max="60" step="0.5" value="21" data-tr="cap" data-k="${k}"></div>
      <div class="field"><label>รับสินค้าตั้งแต่</label><input type="date" min="${today}" value="${from}" data-tr="from" data-k="${k}"></div>
      <div class="field"><label>ถึงวันที่</label><input type="date" min="${today}" value="${to}" data-tr="to" data-k="${k}"></div>
      <div class="field"><label>ประเภทรถ</label><select data-tr="vclass" data-k="${k}">${Object.entries(TR_VCLASS).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
      <div class="field"><label>ลักษณะสินค้า</label><select data-tr="cargo" data-k="${k}">${Object.entries(TR_CARGO).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
      <div class="field"><label>วิธีหาผู้ขนส่ง</label><select data-tr="method" data-k="${k}">${methods.map((m) => `<option value="${m}">${TR_METHOD[m]}</option>`).join("")}</select></div>
      <div class="field"${a.agreed_carrier_id ? " hidden" : ""}><label>รับข้อเสนอ (ชั่วโมง)</label><input type="number" min="1" max="168" value="24" data-tr="hours" data-k="${k}"></div>
      <div class="field"><label>อยู่ในโรงงานฟรี (นาที) ก่อนคิดค่ารอ</label><input type="number" min="0" max="1440" step="15" value="120" data-tr="dfree" data-k="${k}"></div>
      <div class="field"><label>ค่ารอลงสินค้า (บาท/ชั่วโมง · 0 = ไม่คิด)</label><input type="number" min="0" step="50" value="0" data-tr="drate" data-k="${k}"></div>
      <div class="field" style="grid-column:1/-1;"><label>ข้อกำหนดเพิ่มเติม (เช่น ผ้าใบคลุม · ทำความสะอาดกระบะ · เวลาเข้าโรงงาน)</label><input type="text" maxlength="500" data-tr="reqs" data-k="${k}"></div>
    </div>
    <div data-tr="invite" data-k="${k}" hidden>
      <div class="detail-line"><strong>เลือกผู้ขนส่งที่จะเชิญ</strong> <span class="muted">(${nBack ? `🔁 ${nBack} รายมีรถเที่ยวกลับผ่านต้นทาง — อยู่บนสุด · ` : ""}เรียงตามจำนวนรถ · พิมพ์ชื่อเพื่อค้นหาทั้งหมด)</span>
        <input type="search" placeholder="ค้นหาชื่อผู้ขนส่ง" data-tr="invq" data-k="${k}" style="max-width:240px; margin-left:8px;"></div>
      <div data-tr="invsel" data-k="${k}" class="muted" style="font-size:12.5px; margin:4px 0;"></div>
      <div data-tr="invlist" data-k="${k}">${trInvList(k, carriers)}</div>
    </div>
    <div class="detail-line muted">ระบบแบ่งเที่ยวตามความจุรถจากปริมาณที่ยังต้องส่ง (${num(a.remaining_tons)} ตัน → ${Math.ceil(Number(a.remaining_tons) / 21 - 1e-9)} เที่ยวที่ 21 ตัน) · ผู้ขนส่งไม่เห็นราคาของกันและกัน · ท่านเลือกผู้ชนะเอง</div>
    <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-tr-create="${k}">ยืนยันเปิดคำสั่งขนส่ง</button></div>`;
}
function shipperOrderCard(t) {
  const k = esc(t.order_id);
  const bids = t.status === "open" || t.bids.length ? (t.bids.length ? table(["ผู้ขนส่ง", "บาท/ตัน", "รวมโดยประมาณ", "รถ", "พร้อมรับงาน", "หมายเหตุ", ""], t.bids.map((b) => [
    `<strong>${esc(b.carrier_name)}</strong><br><span class="muted">รถในทะเบียน ${num(b.vehicles, 0)} คัน</span>${b.backhaul_trips ? '<br><span class="badge status-active" title="รถจะว่างที่จังหวัดต้นทางจากเที่ยวเดิม">🔁 รถเที่ยวกลับ</span>' : ""}${typeof scoreBadge === "function" && b.score ? `<br>${scoreBadge(b.score)}` : ""}`,
    money(b.price_per_ton), `${money(Number(b.price_per_ton) * Number(t.total_tons))} บาท`,
    `${TR_VCLASS[b.vehicle_class]}${b.trucks_per_day ? ` · ${b.trucks_per_day} คัน/วัน` : ""}`, b.available_from ? dOnly(b.available_from) : "-", esc(b.note || ""),
    t.status === "open" ? `<button type="button" class="btn btn-primary btn-sm" data-tr-award="${esc(b.bid_id)}" data-o="${k}">มอบงาน</button>`
      : (t.awarded_bid_id === b.bid_id ? '<span class="badge status-approved">ผู้ได้งาน</span>' : ""),
  ])) : '<div class="detail-line muted">ยังไม่มีข้อเสนอค่าขนส่ง</div>') : "";
  const inv = t.method === "invited" && t.invited.length ? `<div class="detail-line">✉️ เชิญ: ${t.invited.map((x) => esc(x.org_name)).join(" · ")}</div>` : "";
  return `
    <div class="item-card" style="grid-column:1/-1;">
      <div class="row"><span class="title">${esc(t.order_no)} — ${esc(t.po_number || t.round_no)}</span>${badge(TR_STATUS, t.status)}</div>
      ${trInfo(t)}
      <div class="detail-line">วิธีหาผู้ขนส่ง: ${TR_METHOD[t.method]}${t.status === "open" ? ` · ข้อเสนอ ${num(t.bid_count, 0)} ราย` : ""}</div>
      ${inv}
      ${t.status === "awarded" ? `<div class="detail-line">🚚 ผู้ขนส่ง <strong>${esc(t.carrier_name)}</strong>${typeof scoreBadge === "function" && t.carrier_score ? ` ${scoreBadge(t.carrier_score)}` : ""} · ${money(t.price_per_ton)} บาท/ตัน${t.shipper_role === "buyer" ? " · ผู้ขนส่งออกใบแจ้งหนี้ค่าขนส่งให้ท่านในระบบ" : " · ค่าขนส่งชำระระหว่างท่านกับผู้ขนส่ง (ราคาส่งถึง)"}</div>` : ""}
      ${t.status === "cancelled" ? `<div class="detail-line muted">ยกเลิก ${dt(t.cancelled_at)} — ${esc(t.cancel_reason || "")}</div>` : ""}
      ${t.status !== "cancelled" ? bids : ""}
      ${t.status !== "cancelled" ? `<div class="detail-line" style="margin-top:6px;"><strong>เที่ยวรถ</strong></div>${tripTable(t, false)}` : ""}
      ${t.status !== "cancelled" ? `<div class="action-row">${t.status === "awarded" ? addTripBox(t) : ""}<button type="button" class="btn btn-decline btn-sm" data-tr-cancel="${k}">ยกเลิกคำสั่งขนส่ง</button></div>` : ""}
    </div>`;
}
function addTripBox(t) {
  const k = esc(t.order_id);
  return `<input type="number" min="0.01" step="0.01" placeholder="ตัน" style="max-width:100px;" data-tr="addq" data-k="${k}">
    <button type="button" class="btn btn-ghost btn-sm" data-tr-addtrip="${k}">+ เพิ่มเที่ยว</button>`;
}
/** ตารางเที่ยวรถ — carrier = แสดงฟอร์มกำหนดรถ/คนขับ + ปุ่มสถานะ */
function tripTable(t, carrier) {
  if (!t.trips.length) return '<div class="detail-line muted">ยังไม่มีเที่ยวรถ</div>';
  // L2 (rice-tracking.js): คิว/ตำแหน่งล่าสุด + ปุ่มเปิดแผงติดตาม/จองคิว ใต้ตาราง
  const l2 = (x) => `${typeof tripL2Line === "function" ? tripL2Line(x) : ""}${typeof openTracking === "function" && t.status === "awarded"
    ? `<button type="button" class="btn btn-ghost btn-sm" style="margin-top:4px;" data-trk-open="${esc(x.trip_id)}" data-h="${esc(t.order_id)}">📍 ติดตาม / คิว</button>` : ""}${window.AgroLinkWorkFile && t.status === "awarded" ? ` <button type="button" class="btn btn-ghost btn-sm" style="margin-top:4px;" data-tr-file="${esc(x.trip_id)}">📁 หลักฐาน / แจ้งเหตุ</button>` : ""}${
    // L4: ผู้จ่ายค่าขนส่งให้คะแนนเที่ยวที่ถึงปลายทาง
    !carrier && typeof openRating === "function" && x.status === "arrived"
      ? ` <button type="button" class="btn btn-ghost btn-sm" style="margin-top:4px;" data-rate-open="${esc(x.trip_id)}" data-h="r-${esc(t.order_id)}">⭐ ให้คะแนน</button>` : ""}`;
  return table(["เที่ยว", "ตัน", "วันวิ่ง", "รถ", "คนขับ", "สถานะ", carrier ? "" : "การส่งมอบ"], t.trips.map((x) => {
    const id = esc(x.trip_id);
    const dlv = x.delivery_id ? `${badge(DSTATE, x.delivery_status)}${x.delivered_tons != null ? `<br><span class="muted">${num(x.delivered_tons)} ตัน</span>` : ""}` : '<span class="muted">-</span>';
    if (!carrier) {
      return [`#${x.trip_seq}`, num(x.planned_tons), x.planned_date ? dOnly(x.planned_date) : "-", trVehicle(x.vehicle), trDriver(x.driver),
        `${badge(TRIP_STATUS, x.status)}${x.departed_at ? `<br><span class="muted">ออก ${dt(x.departed_at)}</span>` : ""}${x.arrived_at ? `<br><span class="muted">ถึง ${dt(x.arrived_at)}</span>` : ""}${trWarn(x.warnings)}${l2(x)}`, dlv];
    }
    const editable = ["planned", "assigned"].includes(x.status);
    const fleet = TR_FLEET || { vehicles: [], drivers: [] };
    const vSel = `<select data-tr="veh" data-k="${id}" style="min-width:150px;"><option value="">— เลือกรถ —</option>${fleet.vehicles.map((v) => `<option value="${esc(v.carrier_vehicle_id)}"${v.carrier_vehicle_id === x.carrier_vehicle_id ? " selected" : ""}>${esc(v.license_plate)} · ${esc(TR_VCLASS[v.wheel_class] || v.wheel_class || v.vehicle_type)}${v.capacity_ton ? ` · ${num(v.capacity_ton)} ต.` : ""}${v.membership_ok ? "" : " (ค่าสมาชิกค้าง)"}</option>`).join("")}</select>`;
    const dSel = `<select data-tr="drv" data-k="${id}" style="min-width:150px;"><option value="">— เลือกคนขับ —</option>${fleet.drivers.map((d) => `<option value="${esc(d.driver_id)}"${d.driver_id === x.driver_id ? " selected" : ""}${d.license_valid ? "" : " disabled"}>${esc(d.full_name)}${d.license_valid ? "" : " (ใบขับขี่หมดอายุ)"}</option>`).join("")}</select>`;
    const hm = (d, def) => (d ? AgroLinkFleet.toInput(d).slice(11) : def);
    const date = `<input type="date" data-tr="date" data-k="${id}" value="${esc(x.planned_date || t.pickup_from)}" style="max-width:150px;">
      <div style="display:flex; gap:4px; align-items:center; margin-top:4px;"><input type="time" data-tr="ts" data-k="${id}" aria-label="เวลาเริ่มใช้รถ" value="${hm(x.plan_start_at, "08:00")}" style="max-width:105px;">–<input type="time" data-tr="te" data-k="${id}" aria-label="เวลาจบ" value="${hm(x.plan_end_at, "17:00")}" style="max-width:105px;"></div>`;
    const acts = [
      editable ? `<button type="button" class="btn btn-primary btn-sm" data-tr-assign="${id}">${x.status === "assigned" ? "แก้ไข" : "กำหนดรถ"}</button>` : "",
      x.status === "assigned" ? `<button type="button" class="btn btn-ghost btn-sm" data-tr-move="depart" data-t="${id}">🚚 ออกเดินทาง</button>` : "",
      x.status === "in_transit" ? `<button type="button" class="btn btn-ghost btn-sm" data-tr-move="arrive" data-t="${id}">📍 ถึงปลายทาง</button>` : "",
    ].join(" ");
    return [`#${x.trip_seq}`, num(x.planned_tons), editable ? date : dOnly(x.planned_date), editable ? vSel : trVehicle(x.vehicle), editable ? dSel : trDriver(x.driver),
      `${badge(TRIP_STATUS, x.status)}${x.delivery_id ? `<br>${badge(DSTATE, x.delivery_status)}` : ""}${trWarn(x.warnings)}${acts ? `<div style="margin-top:4px; display:flex; gap:4px; flex-wrap:wrap;">${acts}</div>` : ""}${l2(x)}`];
  })) + `<div data-trk-host="${esc(t.order_id)}"></div><div data-rate-host="r-${esc(t.order_id)}"></div>`;
}
function trShipperClick(e) {
  const nb = e.target.closest("[data-tr-new]");
  const cb = e.target.closest("[data-tr-create]");
  const aw = e.target.closest("[data-tr-award]");
  const cn = e.target.closest("[data-tr-cancel]");
  const ad = e.target.closest("[data-tr-addtrip]");
  if (nb) {
    const id = nb.dataset.trNew;
    TR_OPEN_FORM = TR_OPEN_FORM === id ? null : id;
    const box = trEl("form", id);
    if (!TR_OPEN_FORM) { box.hidden = true; return; }
    const a = (document.getElementById("trEligible")._elig || []).find((x) => x.allocation_id === id);
    trOrderForm(a).then((h) => { box.innerHTML = h; box.hidden = false; });
  } else if (cb) {
    const id = cb.dataset.trCreate;
    const v = (n) => trEl(n, id).value.trim();
    const method = v("method");
    const invited = [...(TR_INV[id] || new Map()).keys()];
    run(cb, () => API.post("/ricetrade/transport/orders", {
      allocation_id: id, truck_capacity_tons: Number(v("cap")), pickup_from: v("from"), pickup_to: v("to"), vehicle_class: v("vclass"), cargo_form: v("cargo"),
      requirements: v("reqs"), method, detention_free_minutes: Number(v("dfree") || 0), detention_per_hour: Number(v("drate") || 0), invited_carrier_ids: method === "invited" ? invited : undefined, tender_hours: method === "agreed" ? undefined : Number(v("hours")),
    }), (r) => `เปิดคำสั่งขนส่ง ${r.order_no} แล้ว — ${r.trips.length} เที่ยว${r.status === "awarded" ? " · มอบงานให้ผู้ขนส่งที่ตกลงไว้แล้ว" : ""}`, () => { TR_OPEN_FORM = null; return loadShipping(); });
  } else if (aw) {
    if (!confirm("มอบงานขนส่งให้ผู้ขนส่งรายนี้? (ปิดรับข้อเสนออื่นทันที)")) return;
    run(aw, () => API.post(`/ricetrade/transport/orders/${aw.dataset.o}/award`, { bid_id: aw.dataset.trAward }), "มอบงานแล้ว — ผู้ขนส่งกำหนดรถ/คนขับรายเที่ยวต่อ", loadShipping);
  } else if (cn) {
    const reason = prompt("เหตุผลที่ยกเลิกคำสั่งขนส่ง (ผู้ขนส่งจะเห็น)");
    if (!reason || !reason.trim()) return;
    run(cn, () => API.post(`/ricetrade/transport/orders/${cn.dataset.trCancel}/cancel`, { reason }), "ยกเลิกแล้ว — เปิดคำสั่งใหม่จากใบสั่งซื้อได้", loadShipping);
  } else if (ad) {
    const id = ad.dataset.trAddtrip;
    run(ad, () => API.post(`/ricetrade/transport/orders/${id}/trips`, { planned_tons: Number(trEl("addq", id).value) }), "เพิ่มเที่ยวแล้ว", loadShipping);
  }
}
function trInviteFilter(e) {
  const q = e.target.closest('[data-tr="invq"]');
  if (!q) return;
  const k = q.dataset.k;
  clearTimeout(TR_INV_T);
  // ค้นหาที่เซิร์ฟเวอร์ (รายชื่อเริ่มต้นแสดงสูงสุด 300 ราย)
  TR_INV_T = setTimeout(async () => {
    const v = q.value.trim();
    try {
      const list = v ? await API.get(`/ricetrade/transport/carriers?q=${encodeURIComponent(v)}&${TR_INV_CTX[k] || ""}`) : TR_CARRIERS || [];
      trEl("invlist", k).innerHTML = trInvList(k, list);
    } catch (err) { toast(errText(err), true); }
  }, 300);
}
function trInviteSelSummary(k) {
  const sel = TR_INV[k] || new Map();
  trEl("invsel", k).textContent = sel.size ? `เลือกแล้ว ${sel.size} ราย: ${[...sel.values()].join(" · ")}` : "";
}
function trShipperChange(e) {
  const cb = e.target.closest("[data-tr-inv]");
  if (cb) {
    const k = cb.dataset.trInv;
    if (!TR_INV[k]) TR_INV[k] = new Map();
    if (cb.checked) TR_INV[k].set(cb.value, cb.dataset.n); else TR_INV[k].delete(cb.value);
    trInviteSelSummary(k);
    return;
  }
  const m = e.target.closest('[data-tr="method"]');
  if (m) trEl("invite", m.dataset.k).hidden = m.value !== "invited";
}

// ---------------------------------------------------------------- ผู้ขนส่ง
async function loadCarrierJobs() {
  const ob = document.getElementById("trMarket");
  const mb = document.getElementById("trMine");
  if (!ob) return;
  try {
    const [m, fleet, bh] = await Promise.all([API.get("/ricetrade/transport/market"), API.get("/ricetrade/transport/fleet"),
      API.get("/ricetrade/transport/backhaul").catch(() => null)]);
    TR_FLEET = fleet;
    if (typeof loadMyScore === "function") loadMyScore();
    const bb = document.getElementById("trBackhaul");
    if (bb && bh) bb.innerHTML = backhaulHtml(bh);
    ob.innerHTML = m.open.length ? m.open.map(carrierOpenCard).join("") : '<div class="empty-state">ไม่มีงานขนส่งที่เปิดรับข้อเสนอ</div>';
    mb.innerHTML = (!fleet.vehicles.length || !fleet.drivers.length ? `<div class="detail-line" style="color:#b54708; grid-column:1/-1;">⚠ ยังไม่มี${!fleet.vehicles.length ? "รถ" : ""}${!fleet.vehicles.length && !fleet.drivers.length ? "และ" : ""}${!fleet.drivers.length ? "คนขับ" : ""}ในทะเบียน — เพิ่มที่พอร์ทัลโลจิสติกส์ก่อนกำหนดรถรายเที่ยว</div>` : "")
      + (m.mine.length ? m.mine.map((t) => `
      <div class="item-card" style="grid-column:1/-1;">
        <div class="row"><span class="title">${esc(t.order_no)} — ${esc(t.commodity_name || t.product_description || "")}</span>${badge(TR_STATUS, t.status)}</div>
        ${trInfo(t)}
        <div class="detail-line">ผู้จ่าย <strong>${esc(t.shipper_name)}</strong> (${t.shipper_role === "buyer" ? "ผู้ซื้อ — ออกใบแจ้งหนี้ค่าขนส่งในระบบได้" : "ผู้ขาย"}) · ค่าขนส่ง <strong>${money(t.price_per_ton)}</strong> บาท/ตัน</div>
        ${tripTable(t, true)}
        <div class="action-row">${addTripBox(t)}</div>
      </div>`).join("") : '<div class="empty-state">ยังไม่มีงานที่ได้รับ</div>');
  } catch (err) { ob.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
/** L3: งานเที่ยวกลับ — งานที่ต้นทางตรงกับจังหวัด/ภาคที่รถของท่านจะว่าง */
const BH_LEVEL = { same_province: ["จังหวัดเดียวกัน", "status-approved"], same_region: ["ภาคเดียวกัน", "status-pending"] };
function backhaulHtml(bh) {
  if (!bh.matches.length) {
    return `<div class="empty-state">ยังไม่มีงานที่ตรงกับรถว่างของท่าน (รถที่จะว่างจากเที่ยวเดิม ${num(bh.free_trucks, 0)} เที่ยว · รถเที่ยวเปล่าที่ประกาศ ${num(bh.empty_legs, 0)} รายการ)</div>`;
  }
  return bh.matches.map((m) => {
    const o = m.order;
    return `<div class="item-card" style="grid-column:1/-1;">
      <div class="row"><span class="title">🔁 ${esc(o.order_no)} — ${esc(o.commodity_name || "")} · ${num(o.total_tons)} ตัน</span>${badge(BH_LEVEL, m.best)}</div>
      <div class="detail-line">📍 รับที่ ${esc(o.origin_address)} จ.${esc(o.origin_province)} → ${esc(o.destination_address)} · รับสินค้า ${dOnly(o.pickup_from)} – ${dOnly(o.pickup_to)} · ผู้จ่าย ${esc(o.shipper_name)}</div>
      ${m.via.map((v) => `<div class="detail-line muted">🚚 ${esc(v.label)} — ว่างที่ จ.${esc(v.province || "")} ${dOnly(v.free_date)} (${BH_LEVEL[v.level][0]})</div>`).join("")}
      <div class="action-row">${o.my_price != null ? `<span class="badge status-approved">เสนอแล้ว ${money(o.my_price)} บาท/ตัน</span>` : ""}
        <button type="button" class="btn btn-primary btn-sm" data-bh-go="${esc(o.order_id)}">${o.my_price != null ? "ดู/แก้ข้อเสนอ" : "เสนอค่าขนส่ง"}</button></div>
    </div>`;
  }).join("");
}
function carrierOpenCard(t) {
  const k = esc(t.order_id);
  const has = t.my_bid_status === "active";
  const vcls = t.vehicle_class === "any" ? ["6w", "10w", "trailer"] : [t.vehicle_class];
  return `
    <div class="item-card" style="grid-column:1/-1;">
      <div class="row"><span class="title">${esc(t.order_no)} — ${esc(t.commodity_name || "")}</span>
        <span>${t.method === "invited" ? '<span class="badge status-active">เชิญท่าน</span> ' : ""}${has ? '<span class="badge status-approved">เสนอแล้ว</span>' : badge(TR_STATUS, t.status)}</span></div>
      <div class="detail-line">ผู้จ่าย ${esc(t.shipper_name)} · ${num(t.trip_count, 0)} เที่ยว · ข้อเสนอ ${num(t.bid_count, 0)} ราย</div>
      ${trInfo(t)}
      <div class="form-grid" style="margin-top:6px;">
        <div class="field"><label>ค่าขนส่ง (บาท/ตัน)</label><input type="number" min="1" step="0.01" data-tr="price" data-k="${k}" value="${has ? Number(t.my_price) : ""}"></div>
        <div class="field"><label>ประเภทรถ</label><select data-tr="bvc" data-k="${k}">${vcls.map((v) => `<option value="${v}"${v === (t.my_vehicle_class || "10w") ? " selected" : ""}>${TR_VCLASS[v]}</option>`).join("")}</select></div>
        <div class="field"><label>รถต่อวัน (คัน)</label><input type="number" min="1" max="200" data-tr="tpd" data-k="${k}" value="${t.my_trucks_per_day || ""}"></div>
        <div class="field"><label>พร้อมรับงานตั้งแต่</label><input type="date" data-tr="avail" data-k="${k}" value="${esc(t.my_available_from || "")}"></div>
        <div class="field"><label>หมายเหตุ</label><input type="text" maxlength="500" data-tr="bnote" data-k="${k}" value="${esc(t.my_note || "")}"></div>
      </div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-tr-bid="${k}">${has ? "แก้ไขข้อเสนอ" : "เสนอค่าขนส่ง"}</button>
        ${has ? `<button type="button" class="btn btn-decline btn-sm" data-tr-withdraw="${k}">ถอน</button>` : ""}</div>
      <div class="detail-line muted">ผู้จ่ายเห็นราคาทุกราย ผู้ขนส่งไม่เห็นราคาของกันและกัน · แก้/ถอนได้จนปิดรับข้อเสนอหรือมอบงาน</div>
    </div>`;
}
// ช่วง 5: แฟ้มงานของเที่ยว (หลักฐาน เหตุขัดข้อง ประวัติรถ)
document.addEventListener("click", (e) => { const f = e.target.closest("[data-tr-file]"); if (f && window.AgroLinkWorkFile) window.AgroLinkWorkFile.open({ api: API, kind: "procurement_trip", id: f.dataset.trFile, toast }); });
function trCarrierClick(e) {
  const go = e.target.closest("[data-bh-go]");
  if (go) {
    const inp = trEl("price", go.dataset.bhGo);
    if (inp) { inp.scrollIntoView({ behavior: "smooth", block: "center" }); inp.focus(); }
    return;
  }
  const bb = e.target.closest("[data-tr-bid]");
  const wb = e.target.closest("[data-tr-withdraw]");
  const as = e.target.closest("[data-tr-assign]");
  const mv = e.target.closest("[data-tr-move]");
  const ad = e.target.closest("[data-tr-addtrip]");
  if (bb) {
    const id = bb.dataset.trBid;
    const v = (n) => trEl(n, id).value.trim();
    run(bb, () => API.put(`/ricetrade/transport/orders/${id}/bid`, {
      price_per_ton: Number(v("price")), vehicle_class: v("bvc"), trucks_per_day: v("tpd") ? Number(v("tpd")) : null, available_from: v("avail") || null, note: v("bnote"),
    }), "บันทึกข้อเสนอค่าขนส่งแล้ว", loadCarrierJobs);
  } else if (wb) {
    run(wb, () => API.post(`/ricetrade/transport/orders/${wb.dataset.trWithdraw}/bid/withdraw`, {}), "ถอนข้อเสนอแล้ว", loadCarrierJobs);
  } else if (as) {
    const id = as.dataset.trAssign;
    run(as, () => AgroLinkFleet.withReservation((x) => API.post(`/ricetrade/transport/trips/${id}/assign`, {
      carrier_vehicle_id: trEl("veh", id).value, driver_id: trEl("drv", id).value, planned_date: trEl("date", id).value, ...trPlan(id), ...x,
    })), (r) => (r.warnings.length ? `กำหนดรถแล้ว — ⚠ ${r.warnings.map((w) => (TRIP_WARN[w.code] ? TRIP_WARN[w.code](w) : AgroLinkFleet.warningText(w) || w.code)).join(" · ")}` : "กำหนดรถและคนขับแล้ว"), loadCarrierJobs);
  } else if (mv) {
    const act = mv.dataset.trMove;
    run(mv, () => API.post(`/ricetrade/transport/trips/${mv.dataset.t}/${act}`, {}), act === "depart" ? "บันทึกออกเดินทางแล้ว" : "บันทึกถึงปลายทางแล้ว", loadCarrierJobs);
  } else if (ad) {
    const id = ad.dataset.trAddtrip;
    run(ad, () => API.post(`/ricetrade/transport/orders/${id}/trips`, { planned_tons: Number(trEl("addq", id).value) }), "เพิ่มเที่ยวแล้ว", loadCarrierJobs);
  }
}

// ---------------------------------------------------------------- ผู้ขาย: อ้างเที่ยวรถตอนบันทึกการส่งมอบ / แสดงเที่ยวรถในการ์ดส่งมอบ
function tripSelect(a) {
  const t = a.transport;
  if (!t) return "";
  if (t.status !== "awarded") return `<div class="detail-line muted" style="grid-column:1/-1;">🚛 คำสั่งขนส่ง ${esc(t.order_no)} — ${badge(TR_STATUS, t.status)} ยังไม่ได้มอบงาน</div>`;
  const ok = t.trips.filter((x) => ["assigned", "in_transit", "arrived"].includes(x.status) && !x.delivery_id);
  return `<div class="field"><label>เที่ยวรถ (${esc(t.order_no)} · ${esc(t.carrier_name || "")})</label><select data-dv="trip" data-a="${esc(a.allocation_id)}">
      <option value="">— ไม่อ้างเที่ยวรถ —</option>${ok.map((x) => `<option value="${esc(x.trip_id)}" data-tons="${Number(x.planned_tons)}" data-plate="${esc((x.vehicle && x.vehicle.plate) || "")}">เที่ยว #${x.trip_seq} · ${num(x.planned_tons)} ตัน · ${esc((x.vehicle && x.vehicle.plate) || "")} · ${esc((x.driver && x.driver.name) || "")}</option>`).join("")}
    </select>${ok.length ? "" : '<span class="muted" style="font-size:12px;">ยังไม่มีเที่ยวที่ผู้ขนส่งกำหนดรถแล้ว</span>'}</div>`;
}
function tripLine(x) {
  const t = x.trip;
  if (!t) return "";
  return `<div class="detail-line">🚛 ${esc(t.order_no)} เที่ยว #${t.trip_seq} · ${esc(t.carrier_name || "")}${t.vehicle ? ` · รถ ${esc(t.vehicle.plate)}${t.vehicle.province ? ` ${esc(t.vehicle.province)}` : ""}` : ""}${t.driver ? ` · คนขับ ${esc(t.driver.name)}${t.driver.phone ? ` (${esc(t.driver.phone)})` : ""}` : ""} · ${badge(TRIP_STATUS, t.status)}</div>`;
}
function tripPicked(e) {
  const s = e.target.closest('[data-dv="trip"]');
  if (!s) return;
  const o = s.selectedOptions[0];
  const k = s.dataset.a;
  const q = document.querySelector(`[data-dv="qty"][data-a="${CSS.escape(k)}"]`);
  const p = document.querySelector(`[data-dv="plate"][data-a="${CSS.escape(k)}"]`);
  if (o && o.value) { if (q && !q.value) q.value = Math.min(Number(o.dataset.tons), Number(q.max || Infinity)); if (p && !p.value) p.value = o.dataset.plate; }
}

(function wireTransport() {
  const sh = document.getElementById("shippingPage");
  if (sh) { sh.addEventListener("click", trShipperClick); sh.addEventListener("change", trShipperChange); sh.addEventListener("input", trInviteFilter); }
  const cj = document.getElementById("carrierJobs");
  if (cj) cj.addEventListener("click", trCarrierClick);
  const al = document.getElementById("allocList");
  if (al) al.addEventListener("change", tripPicked);
}());
