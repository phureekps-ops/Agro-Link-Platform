// ระบบรวบรวมข้าว (หยงดิจิทัล + ระยะ 1 grant_rice_procurement.sql) — backend/src/routes/ricetrade.js
// พอร์ทัลเดียว แสดงเมนูตามบทบาทที่องค์กรมี: หยง / ผู้ซื้อ (ส่งออก·ในประเทศ) / ผู้ขาย (โรงสี·สหกรณ์·ผู้รวบรวม) / ผู้ขนส่งสมาชิก
const API = AgroLinkRiceAPI;
API.requireSessionOrRedirect();

const toastEl = document.getElementById("toast");
function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.className = "toast show" + (isError ? " error" : "");
  setTimeout(() => { toastEl.className = "toast"; }, 3500);
}
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (n, d = 2) => Number(n || 0).toLocaleString("th-TH", { maximumFractionDigits: d });
const money = (n) => Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dt = (d) => (d ? new Date(d).toLocaleString("th-TH", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-");
const dOnly = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" }) : "-");
const recv = (r) => (r && window.AgroLinkGroupBuyUI ? AgroLinkGroupBuyUI.receivingText(r) : "");

const ERR = {
  broker_membership_inactive: "สมาชิกภาพหยงยังไม่ใช้งานหรือหมดอายุ — ติดต่อทีม AgroLink เพื่อชำระค่าสมาชิก",
  exporter_required: "เลือกผู้ส่งออก", exporter_not_verified: "ผู้ส่งออกรายนี้ยังไม่ผ่านการยืนยัน",
  invalid_delivery_window: "ช่วงส่งมอบไม่ถูกต้อง (เริ่มต้องไม่ใช่อดีต และไม่หลังวันสิ้นสุด)", invalid_quantity: "ปริมาณไม่ถูกต้อง",
  invalid_commission: "อัตราค่านายหน้าไม่ถูกต้อง (เปอร์เซ็นต์ไม่เกิน 20%)", invalid_min_lot: "ปริมาณขั้นต่ำไม่ถูกต้อง",
  spec_not_active: "สเปกนี้ยังไม่เปิดใช้", receiving_point_required: "เลือกจุดรับสินค้า", receiving_point_not_found: "ไม่พบจุดรับสินค้า",
  round_not_open: "รอบนี้ไม่ได้เปิดรับข้อเสนอ", round_not_started: "ยังไม่ถึงเวลาเริ่มรับข้อเสนอ", round_closed: "ปิดรับแล้ว",
  invalid_unit_price: "ราคาไม่ถูกต้อง", invalid_max_qty: "ปริมาณสูงสุดไม่ถูกต้อง", invalid_min_qty: "ปริมาณขั้นต่ำต้องไม่เกินปริมาณสูงสุด",
  invalid_origin_address: "กรอกที่อยู่ต้นทาง (โรงสี)", invalid_origin_province: "กรอกจังหวัดต้นทาง",
  follow_up_exists: "รอบนี้เปิดรอบเพิ่มไปแล้ว", round_not_follow_up_eligible: "รอบนี้ยังเปิดรอบเพิ่มไม่ได้",
  no_shortfall: "โรงสียืนยันครบแล้ว ไม่มีส่วนที่ขาด", broker_not_available: "หยงของรอบนี้ไม่มีบทบาทหยงแล้ว",
  broker_membership_inactive_for_exporter: "สมาชิกภาพของหยงรอบนี้หมดอายุ — ติดต่อหยงหรือทีม AgroLink",
  allocation_empty: "ยังไม่มีผลจัดสรร", reason_required: "กรุณาระบุเหตุผล", decision_deadline_passed: "เลยเวลายืนยันแล้ว",
  allocation_not_pending: "รายการนี้ตัดสินแล้ว", offer_is_delivered_price: "โรงสีเสนอราคาส่งถึงแล้ว ไม่ต้องเสนอค่าขนส่ง",
  invalid_price_per_unit: "ค่าขนส่งไม่ถูกต้อง", cannot_offer_own_round: "เสนอราคาในรอบของตนเองไม่ได้",
  invalid_point_name: "ชื่อจุดรับสินค้า 2–120 ตัวอักษร", invalid_delivery_address: "ที่อยู่ต้องยาวอย่างน้อย 10 ตัวอักษร",
  invalid_delivery_province: "กรอกจังหวัด", invalid_contact_name: "กรอกชื่อผู้ติดต่อ", invalid_contact_phone: "เบอร์โทรไม่ถูกต้อง",
  invalid_receiving_hours: "เวลารับสินค้าไม่ถูกต้อง (เปิดต้องก่อนปิด)", invalid_product_description: "กรอกชื่อสินค้า (2–300 ตัวอักษร)",
  invalid_duration_minutes: "ระยะเวลารับข้อเสนอ 5 นาที – 30 วัน", invalid_mill_confirm_hours: "เวลาให้โรงสียืนยัน 1–336 ชั่วโมง",
  invalid_max_mills: "จำนวนโรงสีสูงสุด 1–100", invalid_max_share_percent: "สัดส่วนสูงสุดต่อโรงสี 1–100%",
  exporter_must_be_another_org: "ผู้ส่งออกต้องเป็นองค์กรอื่น", lines_required: "ใส่ปริมาณอย่างน้อย 1 โรงสี",
  round_not_pending_approval: "รอบนี้ไม่ได้รอการอนุมัติแล้ว (ทีมงานอาจอนุมัติหรือไม่อนุมัติไปแล้ว)", request_not_pending: "คำขอนี้ไม่ได้รอการอนุมัติแล้ว",
  market_standard_required: "ต้องแนบมาตรฐานสินค้า — เลือกจากรายการมาตรฐาน หรือแนบไฟล์มาตรฐานของท่าน", invalid_standard_ids: "มาตรฐานที่เลือกไม่มีในคลังแล้ว — โหลดหน้าใหม่",
  invalid_standard_files: "แนบไฟล์มาตรฐานได้ไม่เกิน 3 ไฟล์", unsupported_content_type: "ไฟล์รองรับเฉพาะ PDF/JPG/PNG/WEBP", file_too_large: "ไฟล์ต้องไม่เกิน 5 MB",
  round_not_allocating: "รอบนี้ไม่อยู่ในขั้นจัดสรรแล้ว", round_not_pending_exporter: "รอบนี้ตอบรับ/ปฏิเสธไปแล้ว",
  not_broker: "องค์กรนี้ยังไม่มีบทบาทหยงที่ยืนยันแล้ว", not_exporter: "องค์กรนี้ยังไม่มีบทบาทผู้รับซื้อที่ยืนยันแล้ว",
  not_mill: "องค์กรนี้ยังไม่มีบทบาทโรงสีที่ยืนยันแล้ว", not_supplier: "องค์กรนี้ยังไม่มีบทบาทผู้ขายข้าว (โรงสี/สหกรณ์/ผู้รวบรวม) ที่ยืนยันแล้ว",
  supplier_type_not_invited: "ผู้ซื้อไม่ได้เปิดรับข้อเสนอจากผู้ขายประเภทของท่าน", offer_exceeds_free_stock: "เสนอเกินสต็อกที่ขายได้ (Free) ของล็อตนี้",
  lot_quality_failed: "ล็อตนี้ไม่ผ่านการตรวจคุณภาพ เสนอขายไม่ได้", lot_form_mismatch: "รูปแบบข้าวของล็อตไม่ตรงกับที่ผู้ซื้อต้องการ (ข้าวสาร/ข้าวเปลือก)",
  lot_rice_type_mismatch: "ชนิดข้าวของล็อตไม่ตรงกับที่ผู้ซื้อต้องการ", lot_not_found: "ไม่พบล็อต", lot_closed: "ล็อตนี้ปิดแล้ว",
  insufficient_free_stock: "สต็อกที่ขายได้ไม่พอ — ปรับยอดคงเหลือหรือปลดระงับก่อน", lot_has_reservations: "ยังมีปริมาณที่จองไว้ ปิดล็อตไม่ได้",
  lot_verified_quality_locked: "ล็อตที่ทีมงานตรวจแล้ว แก้คุณภาพเองไม่ได้", invalid_on_hand: "ปริมาณไม่ถูกต้อง", invalid_qty: "ปริมาณไม่ถูกต้อง",
  invalid_warehouse_name: "กรอกชื่อคลัง", invalid_warehouse_address: "กรอกที่อยู่คลัง (อย่างน้อย 5 ตัวอักษร)", invalid_province: "กรอกจังหวัด",
  standing_order_needs_schedule: "สัญญาต่อเนื่องต้องมีงวดส่งมอบอย่างน้อย 2 งวด", schedule_exceeds_quantity: "งวดส่งมอบรวมเกินปริมาณที่ต้องการ",
  invalid_schedule_date: "วันที่งวดส่งมอบต้องอยู่ในช่วงส่งมอบ", duplicate_schedule_date: "วันที่งวดส่งมอบซ้ำกัน",
  invalid_supplier_types: "เลือกประเภทผู้ขายอย่างน้อย 1 ประเภท", invalid_target_price: "ราคาเป้าหมายไม่ถูกต้อง",
  allocation_not_ordered: "ยังไม่ได้ออกใบสั่งซื้อสำหรับรายการนี้", delivery_exceeds_order: "ยอดส่งรวมเกินปริมาณในใบสั่งซื้อ",
  invalid_delivered_on: "วันที่ส่งต้องไม่ใช่วันในอนาคต", delivery_already_decided: "รายการส่งนี้ตัดสินแล้ว", not_carrier: "องค์กรนี้ยังไม่เป็นผู้ขนส่งสมาชิก", kyb_not_verified: "องค์กรยังไม่ผ่าน KYB",
};
const ALLOC_ERR = {
  over_offer_max: (e) => `เกินปริมาณที่โรงสีเสนอ (สูงสุด ${num(e.max)})`, below_min: (e) => `ต่ำกว่าขั้นต่ำ ${num(e.need)}`,
  over_share_cap: (e) => `เกินสัดส่วนสูงสุดต่อโรงสี (${num(e.max)})`, over_max_mills: (e) => `เกินจำนวนโรงสีสูงสุด ${e.max} ราย`,
  over_round_quantity: (e) => `รวม ${num(e.total)} เกินปริมาณรอบ ${num(e.quantity)}`, invalid_quantity: () => "ปริมาณไม่ถูกต้อง",
  offer_not_found: () => "ข้อเสนอถอนแล้ว/ไม่อยู่ในรอบ", quality_failed: () => "ล็อตของผู้ขายไม่ผ่านคุณภาพ", technical_failed: () => "ข้อเสนอไม่ผ่านประเมินเทคนิค", technical_pending: () => "ข้อเสนอยังไม่ผ่านประเมินเทคนิค",
};
const errText = (err) => {
  const b = (err && err.body) || {};
  const fleet = b.error !== "driver_license_expired" && typeof AgroLinkFleet !== "undefined" ? AgroLinkFleet.errorText(b) : null; // ปฏิทินจองรถ (LG1)
  if (fleet) return fleet;
  if (b.error === "offer_exceeds_free_stock" || b.error === "insufficient_free_stock") return `${ERR[b.error]} (ขายได้ ${num(b.free_stock)} ตัน)`;
  if (b.error === "delivery_exceeds_order") return `${ERR[b.error]} (ส่งได้อีก ${num(b.remaining)} ตัน)`;
  if (b.error === "invalid_follow_up_quantity") return `ปริมาณรอบเพิ่มต้องมากกว่า 0 และไม่เกินส่วนที่ขาด ${num(b.max)} ตัน`;
  if (b.error === "allocation_invalid") return (b.errors || []).map((e) => (ALLOC_ERR[e.code] ? ALLOC_ERR[e.code](e) : e.code)).join(" · ");
  const ops = (typeof OPS_ERR !== "undefined" && OPS_ERR[b.error]) || (typeof FIN_ERR !== "undefined" && FIN_ERR[b.error])
    || (typeof COM_ERR !== "undefined" && COM_ERR[b.error]) || (typeof FEED_ERR !== "undefined" && FEED_ERR[b.error])
    || (typeof QC_ERR !== "undefined" && QC_ERR[b.error]) || (typeof COMP_ERR !== "undefined" && COMP_ERR[b.error]) || (typeof FA_ERR !== "undefined" && FA_ERR[b.error])
    || (typeof TR_ERR !== "undefined" && TR_ERR[b.error]) || (typeof TRK_ERR !== "undefined" && TRK_ERR[b.error])
    || (typeof SC_ERR !== "undefined" && SC_ERR[b.error]) || (typeof NG_ERR !== "undefined" && NG_ERR[b.error]) || (typeof MPO_ERR !== "undefined" && MPO_ERR[b.error]) || (typeof ST_ERR !== "undefined" && ST_ERR[b.error]) || (typeof RO_ERR !== "undefined" && RO_ERR[b.error]) || null;
  return ERR[b.error] || (typeof ops === "function" ? ops(b) : ops) || b.error || (err && err.message) || "เกิดข้อผิดพลาด";
};
const run = async (btn, fn, ok, reload) => {
  if (btn) btn.disabled = true;
  try { const r = await fn(); if (ok) toast(typeof ok === "function" ? ok(r) : ok); if (reload) await reload(); return r; } catch (err) { toast(errText(err), true); if (btn) btn.disabled = false; return null; }
};

const STATUS = {
  pending_approval: ["⏳ รอทีมงานอนุมัติเปิดตลาด", "status-pending"],
  pending_exporter: ["รอผู้ซื้อตอบรับ", "status-pending"], open: ["เปิดรับข้อเสนอ", "status-active"],
  allocating: ["รอผู้ซื้อยืนยันผลจัดสรร", "status-pending"], awaiting_mills: ["รอผู้ขายยืนยัน", "status-active"],
  completed: ["ออกเอกสารแล้ว", "status-approved"], cancelled: ["ยกเลิก", "status-declined"],
};
const ASTATE = {
  proposed: ["ข้อเสนอ", "status-pending"], pending_mill: ["รอผู้ขายยืนยัน", "status-pending"], accepted: ["ผู้ขายยืนยัน", "status-approved"],
  declined: ["ผู้ขายปฏิเสธ", "status-declined"], expired: ["หมดเวลา", "status-declined"],
};
const badge = (map, s) => { const [l, c] = map[s] || [s, "status-pending"]; return `<span class="badge ${c}">${esc(l)}</span>`; };
const table = (head, rows) => `<div style="overflow-x:auto;"><table class="rt-table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
/** ตารางที่บนมือถือแสดงเป็นการ์ด (ป้ายหน้าแต่ละค่า) · หัวตารางว่าง = เต็มความกว้าง เช่น ปุ่ม */
const cardTable = (head, rows) => `<div style="overflow-x:auto;"><table class="rt-table rt-cards"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${c === "-" ? ' class="nil"' : head[i] ? ` data-l="${esc(head[i].replace(/<[^>]*>/g, " "))}"` : ' class="wide"'}><div>${c}</div></td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const RICE_TYPE = { hom_mali: "ข้าวหอมมะลิ", pathum_thani: "ข้าวหอมปทุมธานี", white: "ข้าวขาว", glutinous: "ข้าวเหนียว", parboiled: "ข้าวนึ่ง", brown: "ข้าวกล้อง", colored: "ข้าวสี", other: "ข้าวอื่น ๆ" };
const FORM_TH = { milled: "ข้าวสาร", paddy: "ข้าวเปลือก" };
const SUP_TH = { Mill: "โรงสี", Cooperative: "สหกรณ์", RiceCollector: "ลานรับซื้อพืชผล", FeedSupplier: "ผู้ขายวัตถุดิบอาหารสัตว์", InputSupplier: "ผู้จำหน่ายสินค้า/ปัจจัยการผลิต" };
const DSTATE = { recorded: ["รอผู้ซื้อยืนยัน", "status-pending"], confirmed: ["ผู้ซื้อรับแล้ว", "status-approved"], disputed: ["โต้แย้ง", "status-declined"], rejected: ["ปฏิเสธคุณภาพ", "status-declined"] };
const commText = (r) => (r.commission_type === "percent" ? `${num(r.commission_value)}% ของมูลค่า` : `${money(r.commission_value)} บาท/ตัน`);

function roundInfo(r) {
  const spec = r.spec_code && isRiceRound(r) ? `<div class="detail-line">📐 สเปกกลาง <strong>${esc(r.spec_code)} v${esc(r.spec_version)}</strong> — ${esc(r.spec_name)}</div>` : "";
  return `
    ${r.parent_round_no ? `<div class="detail-line">↪ รอบเพิ่มต่อจาก <strong>${esc(r.parent_round_no)}</strong>${r.opened_by === "exporter" ? " (ผู้ส่งออกเปิด)" : ""}</div>` : ""}
    <div class="detail-line"><strong>${num(r.quantity)} ${esc(r.quantity_unit)}</strong> · ส่งมอบ ${dOnly(r.delivery_from)} – ${dOnly(r.delivery_to)} · ${r.broker_name ? `หยง ${esc(r.broker_name)}` : "ผู้ซื้อเปิดเอง (ไม่มีหยง)"}${r.exporter_name ? ` · ผู้ซื้อ ${esc(r.exporter_name)}` : ""}</div>
    <div class="detail-line">${isRiceRound(r) ? `<span class="rt-chip">${r.buyer_type === "domestic" ? "ผู้ซื้อในประเทศ" : "ส่งออก"}</span><span class="rt-chip">${FORM_TH[r.product_form] || "ข้าวสาร"}</span>${r.rice_type ? `<span class="rt-chip">${esc(RICE_TYPE[r.rice_type] || r.rice_type)}${r.variety ? ` · ${esc(r.variety)}` : ""}</span>` : ""}` : ""}${feedChips(r)}${r.contract_kind === "standing" ? '<span class="rt-chip">สัญญาต่อเนื่อง</span>' : ""}<span class="muted" style="font-size:12px;">รับข้อเสนอจาก ${(r.supplier_types || ["Mill"]).map((t) => SUP_TH[t] || t).join(" / ")} · จัดสรรด้วย${r.allocation_method === "score" ? "คะแนนจับคู่" : "ต้นทุนถึงจุดรับต่ำสุด"}</span></div>
    ${qualityReqText(r.quality_requirements)}
    ${r.target_price ? `<div class="detail-line muted">ราคาเป้าหมาย (ผู้ขายไม่เห็น) ${money(r.target_price)} บาท/ตัน</div>` : ""}${r.finance_required ? '<div class="detail-line muted">💰 ผู้ขายอาจต้องใช้สินเชื่อเพื่อรับซื้อ</div>' : ""}${r.notes ? `<div class="detail-line muted">${esc(r.notes)}</div>` : ""}
    ${spec}
    ${r.delivery_province ? `<div class="detail-line muted">📍 ส่งที่ ${r.delivery_address ? esc(r.delivery_address) + " " : ""}จ.${esc(r.delivery_province)}${r.receiving_snapshot ? ` · ⏰ ${esc(recv(r.receiving_snapshot))}` : ""}</div>` : ""}
    ${r.vessel_note ? `<div class="detail-line muted">🚢 ${esc(r.vessel_note)}</div>` : ""}
    ${r.packaging || r.payment_terms ? `<div class="detail-line muted">${r.packaging ? `บรรจุ ${esc(r.packaging)}` : ""}${r.packaging && r.payment_terms ? " · " : ""}${r.payment_terms ? `ชำระเงิน: ${esc(r.payment_terms)}` : ""}</div>` : ""}
    ${r.deduction_terms ? `<div class="detail-line muted">หักราคา: ${esc(r.deduction_terms)}</div>` : ""}
    ${r.commission_type ? `<div class="detail-line muted">ค่านายหน้าหยง (โรงสีจ่าย): ${commText(r)}</div>` : ""}
    ${r.status === "open" ? `<div class="detail-line">${r.is_scheduled ? `⏳ เริ่มรับข้อเสนอ ${dt(r.starts_at)} · ` : ""}ปิดรับข้อเสนอ <strong>${dt(r.closes_at)}</strong></div>` : ""}
    ${r.status === "pending_approval" ? `<div class="detail-line" style="color:#9a5b00;">⏳ ทีมงาน AgroLink ตรวจก่อนเปิดตลาด (สหกรณ์รายเดียวต้องได้รับอนุมัติทุกครั้ง) — ผู้ขายยังไม่เห็นรอบนี้ · ทีมงานเป็นผู้กำหนดวัน-เวลาเปิด/ปิดและผู้ขายที่เข้าร่วม (ขอไว้ ${esc(String(r.duration_minutes || ""))} นาที) แล้วแจ้งผู้ขายทางอีเมล</div>` : ""}
    ${r.invite_only && r.status !== "pending_approval" ? `<div class="detail-line muted">🔒 ตลาดเฉพาะผู้ขายที่ทีมงาน AgroLink เชิญ${r.my_role === "mill" ? " — ท่านได้รับเชิญ" : ""}</div>` : ""}
    ${r.market_request_id && r.status !== "cancelled" && r.my_role !== "carrier" ? `<div class="detail-line"><button type="button" class="btn btn-ghost btn-sm" data-mt-open="${esc(r.market_request_id)}">📋 ${r.status === "pending_approval" ? "ใส่/แก้ สเปค มาตรฐาน เงื่อนไข & ภาพสินค้า (ต้องครบก่อนทีมงานเปิดตลาด)" : "สเปค มาตรฐานสินค้า เงื่อนไขผู้ซื้อ & ภาพสินค้า"}</button></div>` : ""}
    ${r.cancel_reason ? `<div class="detail-line muted">เหตุผล: ${esc(r.cancel_reason)}</div>` : ""}`;
}

// ---------------------------------------------------------------- บทบาท + นำทาง
let ME = null;
function showPage(key) {
  document.querySelectorAll("[data-page-content]").forEach((el) => { el.style.display = el.dataset.pageContent === key ? "" : "none"; });
  document.querySelectorAll("[data-page]").forEach((b) => b.classList.toggle("active", b.dataset.page === key));
}
document.querySelectorAll("[data-page]").forEach((b) => b.addEventListener("click", () => {
  showPage(b.dataset.page);
  // ระยะ 3: หน้าที่ตัวเลขเปลี่ยนจากการกระทำของอีกฝ่าย โหลดใหม่ทุกครั้งที่เปิด
  const fresh = {
    overview: () => ME && ME.roles.billing && loadRoleSummary(), finance: () => loadFinance(), lending: () => loadLending(), billing: () => loadBilling(),
    forecast: () => loadForecasts(), supply: () => loadListings(), compliance: () => loadCompliance(), frameworks: () => initFaForm().then(loadFrameworks), prices: () => initPrices(), negotiation: () => loadNegotiations(), masterpo: () => loadMasterPos(), settlement: () => loadSettlements(), reports: () => openReports(), inspection: () => loadInspections(), team: () => loadTeam(), shipping: () => loadShipping(), dock: () => initDock(), transport: () => loadCarrierJobs().then(loadTransport),
  }[b.dataset.page];
  if (fresh && ME) fresh();
}));
document.getElementById("logoutBtn").addEventListener("click", () => API.logout());

async function loadMe() {
  ME = await API.get("/ricetrade/me");
  document.getElementById("orgName").textContent = ME.org.org_name + (ME.staff ? ` · ${ME.staff.name || "พนักงาน"} (${STAFF_ROLE_TH[ME.staff.role_code] || ME.staff.role_code})` : "");
  ME.roles.billing = !!(ME.roles.supplier || ME.roles.carrier || ME.roles.exporter || ME.roles.lender);
  ME.roles.framework = !!(ME.roles.supplier || ME.roles.exporter); // P3: สัญญาระยะยาว (rice-fa.js)
  ME.roles.prices = !!ME.kyb_verified; // F4: ราคาตลาด (rice-prices.js) — สมาชิกที่ผ่าน KYB
  ME.roles.nego = !!(ME.roles.supplier || ME.roles.exporter || ME.roles.broker); // R1: ศูนย์ต่อรอง (rice-nego.js)
  ME.roles.shipping = !!(ME.roles.supplier || ME.roles.exporter); // L1: คำสั่งขนส่ง (rice-transport.js) — ผู้จ่ายค่าขนส่งตามเงื่อนไขราคา
  ME.roles.inspect = !!(ME.roles.supplier || ME.roles.exporter || ME.roles.inspector); // R4: ผู้ตรวจคุณภาพภายนอก (rice-roles.js)
  ME.roles.owner = !ME.staff && !!ME.kyb_verified; // R4: ทีมงาน — บัญชีองค์กรเท่านั้น
  ME.roles.reports = !!(ME.roles.exporter || ME.roles.broker || ME.roles.supplier) && (!ME.staff || ME.staff.role_code === "rice.viewer"); // R5: รายงาน & KPI
  const WH = isWarehouse(); // R4: ผู้ดูแลคลังเห็นเฉพาะงานคลัง
  document.querySelectorAll("#rtNav [data-role]").forEach((b) => { b.hidden = !ME.roles[b.dataset.role] || (WH && !WH_PAGES.includes(b.dataset.page)); });
  if (ME.staff) { const ml = document.getElementById("manageRolesLink"); if (ml) ml.style.display = "none"; }
  const R = { broker: "หยง", exporter: "ผู้ซื้อ (ส่งออก/ในประเทศ)", mill: "โรงสี", cooperative: "สหกรณ์ (ผู้ขาย)", collector: "ลานรับซื้อพืชผล (ขาย)", carrier: "ผู้ขนส่งสมาชิก", lender: "ผู้ให้กู้", inspector: "ผู้ตรวจคุณภาพภายนอก" };
  const held = Object.keys(R).filter((k) => ME.roles[k]);
  const m = ME.membership;
  document.getElementById("overviewSection").innerHTML = `
    <div class="detail-line">บทบาทในตลาดนี้: ${held.length ? held.map((k) => `<span class="rt-chip">${R[k]}</span>`).join("") : "<strong>ยังไม่มีบทบาทที่ใช้ได้</strong>"}</div>
    ${!ME.kyb_verified ? '<div class="detail-line" style="color:#b42318;">องค์กรของท่านยังไม่ผ่านการตรวจสอบ (KYB) — รอทีมงาน AgroLink อนุมัติ</div>' : ""}
    ${ME.roles.broker ? `<div class="detail-line">สมาชิกภาพหยง: ${m && m.active ? `<span class="badge status-approved">ใช้งานได้</span> ถึง ${dOnly(m.paid_until)} · ค่าสมาชิก ${money(m.monthly_fee)} บาท/เดือน` : '<span class="badge status-pending">ยังไม่ใช้งาน/หมดอายุ</span> — ติดต่อทีม AgroLink เพื่อชำระค่าสมาชิก (เปิดรอบได้เมื่อสมาชิกภาพใช้งานได้)'}</div>` : ""}
    <div class="detail-line muted" style="margin-top:8px;">ต้องการบทบาทเพิ่มขอได้ที่ "จัดการบทบาทธุรกิจ" · ผู้ซื้อ (ส่งออกหรือในประเทศ) ใช้บทบาทผู้รับซื้อผลผลิต · ผู้ขายใช้บทบาทโรงสี / สหกรณ์ / ลานรับซื้อพืชผล · ผู้ขนส่งใช้บทบาทโลจิสติกส์ที่ผ่านการยืนยัน · ผู้ให้กู้ใช้บทบาทสถาบันการเงิน (Lender)</div>
    ${ME.staff ? `<div class="detail-line">เข้าระบบในฐานะพนักงาน: <strong>${esc(ME.staff.name || "")}</strong> · บทบาท <span class="rt-chip">${esc(STAFF_ROLE_TH[ME.staff.role_code] || ME.staff.role_code)}</span>${ME.staff.role_code === "rice.viewer" ? " — ดูได้ทุกหน้า แก้ไขไม่ได้" : " — สต็อก จุดรวบรวม ผลตรวจ และการส่งมอบ"}</div>` : ""}
    <div id="roleSummary"></div>`;
  if (WH) { await Promise.all([loadCenters().then(loadLots), loadAllocations(), loadInspections()]); return; }
  const reloads = [];
  if (ME.roles.broker) reloads.push(initBroker());
  if (ME.roles.exporter) reloads.push(loadPoints().then(initReqForm).then(initForecast).then(initReqFeed), loadExporter());
  if (ME.roles.supplier) reloads.push(loadCenters().then(loadLots).then(loadMarket), loadAllocations());
  if (ME.roles.carrier) reloads.push(loadTransport(), loadCarrierJobs());
  if (ME.roles.shipping) reloads.push(loadShipping());
  if (ME.roles.supplier) reloads.push(loadFinance(), initSupply());
  if (ME.roles.exporter) reloads.push(initSources());
  if (ME.roles.lender) reloads.push(loadLending());
  if (ME.roles.billing) reloads.push(loadBilling(), loadRoleSummary());
  if (ME.roles.nego) reloads.push(loadNegotiations(), loadMasterPos(), loadSettlements());
  if (ME.roles.inspect) reloads.push(initInspectionForm(), loadInspections());
  if (ME.roles.owner) reloads.push(loadTeam());
  const exportHome = document.getElementById('exportHome');
  if (exportHome && ME.roles.exporter && !ME.staff) {
    exportHome.hidden = false;
    if (ExportPortal.active) {
      const {product, page, task} = ExportPortal;
      if (product) exportHome.href = 'index.html?product=' + product;
      const target = Array.from(document.querySelectorAll('#rtNav [data-page]')).find(b => b.dataset.page === page && !b.hidden);
      if (target) target.click();
      const hint = document.getElementById('exportTaskInfo');
      const messages = {
        offers:'เปรียบเทียบราคา · เลือกรอบ แล้วเปิดรายละเอียดเพื่อดูข้อเสนอที่เปิดเผยได้ตามสถานะรอบ',
        receive:'ยืนยันการรับสินค้า · เปิดรายละเอียดรอบและตรวจสอบรายการส่งมอบก่อนยืนยัน',
        track:'ติดตามการส่งมอบ · เปิดรายละเอียดรอบเพื่อดูสถานะการขนส่งและยอดรับมอบ',
      };
      if (hint && messages[task]) {
        hint.textContent = messages[task];
        hint.hidden = false;
        hint.scrollIntoView({block:'center'});
      }
    }
  }
  const feedPage = new URLSearchParams(location.search).get('feedPage');
  const feedHome = document.getElementById('feedHome');
  if (feedHome && ME.roles.exporter && !ME.staff) {
    const starch = new URLSearchParams(location.search).get('factory') === 'starch';
    const produce = new URLSearchParams(location.search).get('factory') === 'produce';
    const palm = new URLSearchParams(location.search).get('factory') === 'palm';
    if (palm) {
      feedHome.href='palm-mill.html';
      feedHome.textContent='🌴 โรงงานสกัดน้ำมันปาล์ม';
    } else if (produce) {
      feedHome.href='produce-plant.html';
      feedHome.textContent='🍍 โรงงานแปรรูปผักผลไม้';
    } else if (starch) {
      feedHome.href = 'starch-mill.html';
      feedHome.textContent = '🌿 โรงงานแป้งมัน';
    } else feedHome.textContent = '← โรงงานวันนี้';
    feedHome.hidden = false;
    if (feedPage && ['points','exporter','prices','forecast','sources','frameworks','inspection','shipping','dock','negotiation','masterpo','settlement','billing','reports'].includes(feedPage)) {
      const target = Array.from(document.querySelectorAll('#rtNav [data-page]')).find(b => b.dataset.page === feedPage && !b.hidden);
      if (target) {
        const millLabel = palm ? 'โรงงานสกัดน้ำมันปาล์ม' : produce ? 'โรงงานแปรรูปผักผลไม้' : starch ? 'โรงงานแป้งมัน' : 'โรงงานอาหารสัตว์';
        document.title = millLabel + ' | AgroLink';
        document.querySelectorAll('.rt-brand-sub,.brand span').forEach(el => { el.textContent = millLabel; });
        if (window.FactoryUI) { FactoryUI.init(); if (FactoryUI.round) opened.add(FactoryUI.round); }
        target.click();
      }
    }
  }
  if ((palmSaleCode || starchSaleCode || produceSaleCode) && ME.roles.supplier && !ME.staff) {
    const label = palmSaleCode ? 'โรงงานสกัดน้ำมันปาล์ม' : produceSaleCode ? 'โรงงานแปรรูปผักผลไม้' : 'โรงงานแป้งมัน';
    feedHome.href = palmSaleCode ? 'palm-mill.html' : produceSaleCode ? 'produce-plant.html' : 'starch-mill.html';
    feedHome.textContent = (palmSaleCode?'🌴 ':produceSaleCode?'🍍 ':'🌿 ')+label;
    feedHome.hidden = false;
    document.title = 'ขายสินค้าจาก'+label+' | AgroLink';
    document.querySelectorAll('.rt-brand-sub,.brand span').forEach(el => { el.textContent = label; });
    document.querySelector('#rtNav [data-page="supply"]:not([hidden])')?.click();
  }
  const requested = new URLSearchParams(location.search).get("millPage");
  if (requested && ME.roles.mill && !ME.staff) {
    const button = Array.from(document.querySelectorAll("#rtNav [data-page]")).find(b => !b.hidden && b.dataset.page === requested);
    if (button && requested === 'exporter') {
      document.getElementById('rqForm').value = 'paddy';
      document.getElementById('rqBuyerType').value = 'domestic';
    }
    if (button) button.click();
  }
  const yardPage = new URLSearchParams(location.search).get("yardPage"); // มาจากหน้า "ขายผลผลิต" ของลานรับซื้อ (buyer/js/sell.js)
  if (yardPage && ME.roles.supplier && !ME.staff) {
    if (feedHome) { feedHome.href = "../buyer/dashboard.html?page=sell"; feedHome.textContent = "← กลับลานรับซื้อ"; feedHome.hidden = false; }
    document.title = "ขายผลผลิต · ลานรับซื้อพืชผล | AgroLink";
    document.querySelectorAll(".rt-brand-sub,.brand span").forEach((el) => { el.textContent = "ลานรับซื้อพืชผล · ขายผลผลิต"; });
    const target = Array.from(document.querySelectorAll("#rtNav [data-page]")).find((b) => !b.hidden && b.dataset.page === yardPage);
    if (target) target.click();
    if (yardPage === "lots") document.getElementById("ltForm").value = "paddy"; // ลานซื้อข้าวเปลือกเป็นหลัก
  }
  await Promise.all(reloads);
  if (window.FactoryUI) FactoryUI.reveal();
}

// ---------------------------------------------------------------- รายละเอียดรอบ (หยง/ผู้ส่งออก)
const opened = new Set();
function roundCard(r, role) {
  return `
    <div class="item-card" style="grid-column:1/-1;" data-round="${esc(r.round_id)}">
      <div class="row"><span class="title">${esc(r.round_no)} — ${esc(r.product_description)}</span>${badge(STATUS, r.status)}</div>
      ${roundInfo(r)}
      <div class="detail-line muted">ข้อเสนอผู้ขาย ${r.offer_count || 0} ราย · เปิดรอบเมื่อ ${dt(r.created_at)}</div>
      ${shortfallLine(r)}
      <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-toggle-round="${esc(r.round_id)}" data-role="${role}">${opened.has(r.round_id) ? "ซ่อนรายละเอียด" : "รายละเอียด / ดำเนินการ"}</button></div>
      <div data-follow-form="${esc(r.round_id)}"></div>
      <div data-round-detail="${esc(r.round_id)}"></div>
    </div>`;
}

// ---------------------------------------------------------------- รอบเพิ่มสำหรับส่วนที่ขาด
const ROUNDS = new Map();
function shortfallLine(r) {
  ROUNDS.set(r.round_id, r);
  if (!(Number(r.shortfall) > 0)) return "";
  const next = r.follow_up_round_no ? ` · เปิดรอบเพิ่มแล้ว <strong>${esc(r.follow_up_round_no)}</strong>`
    : (r.my_role === "broker" ? " · ผู้ส่งออกเปิดรอบเพิ่มได้" : "");
  return `
    <div class="detail-line" style="color:#b54708;">⚠ โรงสียืนยัน ${num(r.accepted_qty)} / ${num(r.quantity)} ${esc(r.quantity_unit)} — ขาด <strong>${num(r.shortfall)} ${esc(r.quantity_unit)}</strong>${next}</div>
    ${r.can_follow_up ? `<div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-follow-open="${esc(r.round_id)}">เปิดรอบเพิ่มสำหรับส่วนที่ขาด</button></div>` : ""}`;
}
function followForm(r) {
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const from = String(r.delivery_from).slice(0, 10) < today ? today : String(r.delivery_from).slice(0, 10);
  const to = String(r.delivery_to).slice(0, 10) < from ? from : String(r.delivery_to).slice(0, 10);
  const k = esc(r.round_id);
  return `
    <div class="panel" style="margin-top:8px; background:#fffaf0;">
      <div class="detail-line" style="font-weight:700;">เปิดรอบเพิ่ม — หยงเดิม (${esc(r.broker_name)}) บรรจุ/การชำระ/เกณฑ์หักราคาเดิม · เปิดรับข้อเสนอทันที</div>
      <div class="form-grid">
        <div class="field"><label>ปริมาณ (ตัน) ไม่เกิน ${num(r.shortfall)}</label><input type="number" min="0.01" step="0.01" max="${esc(r.shortfall)}" value="${esc(r.shortfall)}" data-ff="qty" data-r="${k}"></div>
        <div class="field"><label>ส่งมอบตั้งแต่</label><input type="date" min="${today}" value="${from}" data-ff="from" data-r="${k}"></div>
        <div class="field"><label>ถึง</label><input type="date" min="${today}" value="${to}" data-ff="to" data-r="${k}"></div>
        <div class="field"><label>เปิดรับข้อเสนอนาน</label><select data-ff="dur" data-r="${k}"><option value="60">1 ชั่วโมง</option><option value="240">4 ชั่วโมง</option><option value="1440" selected>1 วัน</option><option value="4320">3 วัน</option></select></div>
        <div class="field"><label>เวลาให้โรงสียืนยัน</label><select data-ff="confirm" data-r="${k}">${[12, 24, 48].map((h) => `<option value="${h}"${Number(r.mill_confirm_hours) === h ? " selected" : ""}>${h} ชั่วโมง</option>`).join("")}</select></div>
        <div class="field"><label>จุดรับสินค้า</label><select data-ff="point" data-r="${k}">${POINTS.map((p) => `<option value="${esc(p.point_id)}"${p.point_id === r.receiving_point_id ? " selected" : ""}>${esc(p.name)} — จ.${esc(p.province)}</option>`).join("")}</select></div>
        <div class="field full"><label>เรือ/กำหนดปิดตู้ (ถ้าเปลี่ยน)</label><input type="text" maxlength="500" value="${esc(r.vessel_note || "")}" data-ff="vessel" data-r="${k}"></div>
      </div>
      <div class="action-row">
        <button type="button" class="btn btn-primary btn-sm" data-follow-submit="${k}">เปิดรอบเพิ่ม</button>
        <button type="button" class="btn btn-ghost btn-sm" data-follow-cancel="${k}">ยกเลิก</button>
      </div>
    </div>`;
}

function offersTable(d) {
  if (!d.offers || !d.offers.length) return '<div class="detail-line muted">ยังไม่มีผู้ขายเสนอราคา</div>';
  if (d.offers[0].unit_price === undefined) {
    return `<div class="detail-line muted">ราคาปิดจนปิดรับข้อเสนอ · ผู้ขายที่เสนอแล้ว: ${d.offers.filter((o) => o.status === "active").map((o) => `${esc(o.mill_name)} (${esc(o.origin_province)})`).join(", ") || "-"}</div>`;
  }
  return cardTable(["ผู้ขาย / ต้นทาง", "ราคา (บาท/ตัน)", "เสนอขาย (ตัน)", "ค่าขนส่งต่ำสุด", "ต้นทุนถึงจุดรับ"], d.offers.filter((o) => o.status === "active").map((o) => {
    const t = o.price_basis === "delivered" ? 0 : o.best_transport;
    const landed = o.price_basis === "delivered" ? Number(o.unit_price) : (t == null ? null : Number(o.unit_price) + Number(t));
    return [
      `<strong>${esc(o.mill_name)}</strong><br><span class="muted">${esc(o.origin_address)} จ.${esc(o.origin_province)}</span>${d.status === "allocating" ? `<br><button type="button" class="btn btn-ghost btn-sm" data-ng-open="${esc(o.offer_id)}">💬 ต่อรอง</button>` : ""}`,
      `${money(o.unit_price)}<br><span class="muted">${o.price_basis === "delivered" ? "ราคาส่งถึง" : "หน้าโรงสี/คลัง"}</span>`,
      `${num(o.max_qty)}${Number(o.min_qty) ? `<br><span class="muted">ขั้นต่ำ ${num(o.min_qty)}</span>` : ""}`,
      o.price_basis === "delivered" ? '<span class="muted">รวมในราคาแล้ว</span>' : (t == null ? '<span style="color:#b54708;">ยังไม่มีผู้เสนอ</span>' : `${money(t)}<br><span class="muted">${esc(o.best_carrier || "")} · ${o.transport_quotes} ราย</span>`),
      landed == null ? "-" : `<strong>${money(landed)}</strong>`,
    ];
  }));
}

function allocationView(d, editable) {
  const allocs = d.allocations || [];
  if (d.status === "allocating" && editable) {
    const byOffer = new Map(allocs.filter((a) => a.state === "proposed").map((a) => [a.offer_id, a]));
    const rows = (d.offers || []).filter((o) => o.status === "active").map((o) => {
      const a = byOffer.get(o.offer_id);
      const t = o.price_basis === "delivered" ? 0 : o.best_transport;
      const landed = t == null ? null : Number(o.unit_price) + Number(t);
      return [
        `<strong>${esc(o.mill_name)}</strong><br><span class="muted">จ.${esc(o.origin_province)}</span>`,
        `${money(o.unit_price)} ${o.price_basis === "delivered" ? "(ส่งถึง)" : ""}`,
        t == null ? '<span style="color:#b54708;">ไม่มี</span>' : money(t),
        landed == null ? "-" : money(landed),
        `${num(o.max_qty)}`,
        `<input type="number" min="0" step="0.01" max="${esc(o.max_qty)}" value="${a ? Number(a.quantity) : 0}" style="max-width:110px;" data-alloc-qty="${esc(d.round_id)}" data-offer="${esc(o.offer_id)}" data-landed="${landed == null ? Number(o.unit_price) : landed}">`,
      ];
    });
    return `
      <div class="detail-line" style="font-weight:700; margin-top:8px;">ผลจัดสรร (ระบบเสนอ — ปรับปริมาณได้ก่อนยืนยัน)</div>
      ${cardTable(["ผู้ขาย", "ราคา", "ค่าขนส่ง", "ต้นทุนถึงจุดรับ", "เสนอขายได้", "จัดสรร (ตัน)"], rows)}
      ${d.allocation_method === "score" ? `<div class="detail-line muted">คะแนนจับคู่ของผลที่ระบบเสนอ: ${allocs.filter((a) => a.state === "proposed").map((a) => `${esc(a.mill_name)} ${num(a.score)}`).join(" · ") || "-"} (Q คุณภาพ · P ราคา · D ค่าขนส่ง · A ปริมาณ · R ประวัติส่งมอบ)</div>` : ""}
      <div class="detail-line" data-alloc-sum="${esc(d.round_id)}"></div>
      <div class="action-row">
        <button type="button" class="btn btn-ghost btn-sm" data-alloc-save="${esc(d.round_id)}">บันทึกการปรับ</button>
        <button type="button" class="btn btn-ghost btn-sm" data-alloc-auto="${esc(d.round_id)}">คำนวณอัตโนมัติใหม่</button>
        <button type="button" class="btn btn-primary btn-sm" data-alloc-confirm="${esc(d.round_id)}">ยืนยันผลจัดสรร → ส่งให้ผู้ขายยืนยัน</button>
      </div>
      <p style="font-size:12px; color:var(--gray-500); margin:2px 0 0;">ยืนยันแล้วแก้ไม่ได้ · ผู้ขายที่ปฏิเสธหรือไม่ตอบภายใน ${esc(d.mill_confirm_hours)} ชม. ระบบเลื่อนรายถัดไปขึ้นมาแทน · ครบแล้วออกสัญญาและใบสั่งซื้อรายผู้ขายในนามบริษัทท่าน</p>`;
  }
  if (!allocs.length) return "";
  const total = allocs.filter((a) => ["proposed", "pending_mill", "accepted"].includes(a.state)).reduce((s, a) => s + Number(a.quantity), 0);
  return `
    <div class="detail-line" style="font-weight:700; margin-top:8px;">ผลจัดสรร · รวม ${num(total)} / ${num(d.quantity)} ตัน</div>
    ${cardTable(["ผู้ขาย", "ปริมาณ", "ราคา", "ค่าขนส่ง", "ต้นทุนถึงจุดรับ", "คะแนน", "สถานะ", "เอกสาร / ส่งมอบ"].concat(d.my_role === "broker" ? ["ค่านายหน้า"] : []), allocs.map((a) => [
      `<strong>${esc(a.mill_name)}</strong><br><span class="muted">${esc(SUP_TH[a.supplier_type] || "")} · จ.${esc(a.origin_province)}${a.source === "backfill" ? " · เลื่อนขึ้นแทน" : ""}${a.lot_no ? `<br>ล็อต ${esc(a.lot_no)} ${a.lot_verification === "verified" ? "✔ ตรวจแล้ว" : "(แจ้งเอง)"}` : ""}</span>`,
      num(a.quantity), `${money(a.unit_price)}${a.price_basis === "delivered" ? " (ส่งถึง)" : ""}`,
      a.transport_per_unit == null ? "-" : `${money(a.transport_per_unit)}${a.transport_carrier ? `<br><span class="muted">${esc(a.transport_carrier)}</span>` : ""}`,
      money(a.landed_per_unit),
      scoreText(a),
      `${badge(ASTATE, a.state)}${a.state === "pending_mill" ? `<br><span class="muted">ภายใน ${dt(a.mill_deadline)}</span>` : ""}${a.decision_note ? `<br><span class="muted">${esc(a.decision_note)}</span>` : ""}`,
      a.po_number ? `PO ${esc(a.po_number)}<br><span class="muted">รับแล้ว ${num(a.delivered_confirmed)}${Number(a.delivered_pending) ? ` · รอยืนยัน ${num(a.delivered_pending)}` : ""} / ${num(a.quantity)}</span>
        ${d.my_role === "exporter" && a.state === "accepted" ? `<br><button type="button" class="btn btn-ghost btn-sm" data-fa-from="${esc(a.allocation_id)}" data-fa-label="${esc(`${d.round_no} · ${a.mill_name}`)}" data-fa-price0="${Number(a.unit_price)}">📜 ทำสัญญาระยะยาว</button>` : ""}` : "-",
    ].concat(d.my_role === "broker" ? [["declined", "expired"].includes(a.state) ? "-" : money(a.commission_amount)] : [])))}`;
}

function scoreText(a) {
  if (a.score == null) return "-";
  const x = a.score_detail || {};
  return `<strong>${num(a.score)}</strong><br><span class="muted" style="font-size:11px;">Q${num(x.Q, 0)} P${num(x.P, 0)} D${num(x.D, 0)} A${num(x.A, 0)} R${num(x.R, 0)}</span>`;
}
function scheduleText(d) {
  if (!d.schedule || !d.schedule.length) return "";
  return `<div class="detail-line">📅 งวดส่งมอบ: ${d.schedule.map((l) => `${dOnly(l.due_date)} ${num(l.quantity)} ตัน`).join(" · ")}</div>`;
}
function deliveriesView(d, asBuyer) {
  const list = asBuyer ? d.deliveries : d.my_deliveries;
  if (!list || !list.length) return "";
  const canAct = d.my_role === "exporter";
  return `
    <div class="detail-line" style="font-weight:700; margin-top:8px;">🚚 การส่งมอบรายเที่ยว · ใบชั่งต้นทาง/ปลายทาง · หลักฐาน · e-POD</div>
    ${list.map((x) => deliveryCard(x, canAct ? { buyer: true, roundId: d.round_id, level: isRiceRound(d) ? (d.product_form || "milled") : null, reqs: d.quality_requirements || [] } : { view: true })).join("")}`;
}

async function renderDetail(roundId, role) {
  const box = document.querySelector(`[data-round-detail="${CSS.escape(roundId)}"]`);
  if (!box) return;
  box.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
  try {
    const d = await API.get(`/ricetrade/rounds/${roundId}`);
    let actions = "";
    if (d.my_role === "exporter" && d.status === "pending_exporter") {
      actions = `
        <div class="form-grid" style="margin-top:8px;">
          <div class="field"><label>จุดรับสินค้าของรอบนี้</label><select data-accept-point="${esc(roundId)}">${POINTS.map((p) => `<option value="${esc(p.point_id)}">${esc(p.name)} — จ.${esc(p.province)}</option>`).join("")}</select></div>
        </div>
        ${POINTS.length ? "" : '<div class="detail-line" style="color:#b54708;">ยังไม่มีจุดรับสินค้า — เพิ่มที่เมนู "🏭 โรงงาน / จุดรับสินค้า" ก่อน</div>'}
        <div class="action-row">
          <button type="button" class="btn btn-primary btn-sm" data-accept="${esc(roundId)}">ตอบรับ — เปิดให้โรงสีเสนอราคา</button>
          <button type="button" class="btn btn-decline btn-sm" data-decline="${esc(roundId)}">ปฏิเสธรอบนี้</button>
        </div>`;
    }
    if (d.my_role === "exporter" && d.status === "pending_approval") {
      actions += `<div class="action-row"><button type="button" class="btn btn-decline btn-sm" data-withdraw-round="${esc(roundId)}">ถอนคำขอเปิดตลาด</button></div>`;
    }
    if (d.my_role === "broker" && ["pending_exporter", "open", "allocating"].includes(d.status)) {
      actions += `<div class="action-row">${d.status === "allocating" ? `<button type="button" class="btn btn-ghost btn-sm" data-alloc-auto="${esc(roundId)}">คำนวณผลจัดสรรใหม่</button>` : ""}<button type="button" class="btn btn-decline btn-sm" data-cancel-round="${esc(roundId)}">ยกเลิกรอบ</button></div>`;
    }
    box.innerHTML = `
      <div style="border-top:1px dashed var(--gray-300); margin-top:8px; padding-top:8px;">
        ${isRiceRound(d) && d.spec_parameters && d.spec_parameters.length && window.AgroLinkGroupBuyUI ? AgroLinkGroupBuyUI.specHtml({ spec_code: d.spec_code, version: d.spec_version, name: d.spec_name, parameters: d.spec_parameters }) : ""}
        ${scheduleText(d)}
        <div class="detail-line" style="font-weight:700; margin-top:6px;">ข้อเสนอผู้ขาย</div>
        ${offersTable(d)}
        ${feedOffersPanel(d)}
        ${d.my_role === "exporter" && d.status === "allocating" ? `<div data-rec-box="${esc(roundId)}"></div>` : ""}
        ${allocationView(d, d.my_role === "exporter")}
        ${deliveriesView(d, d.my_role === "exporter" || d.my_role === "broker")}
        ${actions}
      </div>`;
    refreshAllocSum(roundId, d.quantity);
    if (d.my_role === "exporter" && d.status === "allocating") loadRecBox(roundId); // R4: ผลจัดสรรแนะนำจากเจ้าหน้าที่จัดซื้อ
  } catch (err) {
    box.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`;
  }
}
const QTY = {};
function refreshAllocSum(roundId, quantity) {
  if (quantity !== undefined) QTY[roundId] = Number(quantity);
  const el = document.querySelector(`[data-alloc-sum="${CSS.escape(roundId)}"]`);
  if (!el) return;
  let q = 0; let cost = 0;
  document.querySelectorAll(`[data-alloc-qty="${CSS.escape(roundId)}"]`).forEach((i) => { const v = Number(i.value || 0); q += v; cost += v * Number(i.dataset.landed); });
  const need = QTY[roundId] || 0;
  el.innerHTML = `รวม <strong>${num(q)}</strong> / ${num(need)} ตัน${q > need + 1e-9 ? ' <span style="color:#b42318;">(เกินปริมาณรอบ)</span>' : (q + 1e-9 < need ? ` <span style="color:#b54708;">(ขาด ${num(need - q)} ตัน)</span>` : " ✓")} · ต้นทุนถึงจุดรับรวม <strong>${money(cost)} บาท</strong>${q ? ` (เฉลี่ย ${money(cost / q)} บาท/ตัน)` : ""}`;
}

async function reloadRoundLists() {
  const tasks = [];
  if (ME.roles.broker) tasks.push(loadBrokerRounds());
  if (ME.roles.exporter) tasks.push(loadExporter());
  await Promise.all(tasks);
}

document.getElementById("mainContainer").addEventListener("input", (e) => {
  const i = e.target.closest("[data-alloc-qty]");
  if (i) refreshAllocSum(i.dataset.allocQty);
});
document.getElementById("mainContainer").addEventListener("click", async (e) => {
  const t = (sel) => e.target.closest(sel);
  let b;
  if ((b = t("[data-toggle-round]"))) {
    const id = b.dataset.toggleRound;
    if (opened.has(id)) { opened.delete(id); document.querySelector(`[data-round-detail="${CSS.escape(id)}"]`).innerHTML = ""; b.textContent = "รายละเอียด / ดำเนินการ"; return; }
    opened.add(id); b.textContent = "ซ่อนรายละเอียด";
    await renderDetail(id, b.dataset.role);
  } else if ((b = t("[data-accept]"))) {
    const id = b.dataset.accept;
    const sel = document.querySelector(`[data-accept-point="${CSS.escape(id)}"]`);
    await run(b, () => API.post(`/ricetrade/rounds/${id}/accept`, { receiving_point_id: sel ? sel.value : null }), (r) => `ตอบรับแล้ว — เปิดรับข้อเสนอถึง ${dt(r.closes_at)}`, reloadRoundLists);
  } else if ((b = t("[data-withdraw-round]"))) {
    if (!confirm("ถอนคำขอเปิดตลาดของความต้องการซื้อนี้? (รอบจะถูกยกเลิก)")) return;
    await run(b, () => API.post(`/ricetrade/rounds/${b.dataset.withdrawRound}/withdraw`, {}), "ถอนคำขอแล้ว", reloadRoundLists);
  } else if ((b = t("[data-decline]"))) {
    const note = prompt("เหตุผลที่ปฏิเสธรอบนี้ (หยงจะเห็น)");
    if (note === null) return;
    await run(b, () => API.post(`/ricetrade/rounds/${b.dataset.decline}/decline`, { note }), "ปฏิเสธรอบแล้ว", reloadRoundLists);
  } else if ((b = t("[data-follow-open]"))) {
    const r = ROUNDS.get(b.dataset.followOpen);
    if (!POINTS.length) await loadPoints();
    document.querySelector(`[data-follow-form="${CSS.escape(r.round_id)}"]`).innerHTML = followForm(r);
  } else if ((b = t("[data-follow-cancel]"))) {
    document.querySelector(`[data-follow-form="${CSS.escape(b.dataset.followCancel)}"]`).innerHTML = "";
  } else if ((b = t("[data-follow-submit]"))) {
    const id = b.dataset.followSubmit;
    const f = (k) => document.querySelector(`[data-ff="${k}"][data-r="${CSS.escape(id)}"]`).value.trim();
    await run(b, () => API.post(`/ricetrade/rounds/${id}/follow-up`, {
      quantity: Number(f("qty")), delivery_from: f("from"), delivery_to: f("to"), duration_minutes: Number(f("dur")),
      mill_confirm_hours: Number(f("confirm")), receiving_point_id: f("point"), vessel_note: f("vessel"),
    }), (x) => `เปิดรอบเพิ่ม ${x.round_no} แล้ว ${num(x.quantity)} ตัน — โรงสีเสนอราคาได้ถึง ${dt(x.closes_at)}`, reloadRoundLists);
  } else if ((b = t("[data-cancel-round]"))) {
    const note = prompt("เหตุผลที่ยกเลิกรอบ");
    if (note === null) return;
    await run(b, () => API.post(`/ricetrade/rounds/${b.dataset.cancelRound}/cancel`, { note }), "ยกเลิกรอบแล้ว", reloadRoundLists);
  } else if ((b = t("[data-alloc-save]"))) {
    const id = b.dataset.allocSave;
    const lines = Array.from(document.querySelectorAll(`[data-alloc-qty="${CSS.escape(id)}"]`)).map((i) => ({ offer_id: i.dataset.offer, quantity: Number(i.value || 0) })).filter((l) => l.quantity > 0);
    if (!lines.length) { toast("ใส่ปริมาณอย่างน้อย 1 โรงสี", true); return; }
    await run(b, () => API.put(`/ricetrade/rounds/${id}/allocation`, { lines }), (r) => `บันทึกแล้ว รวม ${num(r.total)} ตัน${r.shortfall ? ` (ขาด ${num(r.shortfall)})` : ""}`, () => renderDetail(id));
  } else if ((b = t("[data-alloc-auto]"))) {
    const id = b.dataset.allocAuto;
    await run(b, () => API.post(`/ricetrade/rounds/${id}/allocation/auto`, {}), (r) => `คำนวณใหม่แล้ว ${r.lines} โรงสี${r.shortfall ? ` · ขาด ${num(r.shortfall)} ตัน` : ""}`, () => renderDetail(id));
  } else if ((b = t("[data-dlv-decide]"))) {
    const confirmIt = b.dataset.confirm === "1";
    let note = null;
    if (!confirmIt) { note = prompt("เหตุผลที่โต้แย้ง (เช่น น้ำหนักขาด คุณภาพไม่ตรง) — ผู้ขายจะเห็น"); if (!note || !note.trim()) return; }
    const rid = b.dataset.r;
    await run(b, () => API.post(`/ricetrade/deliveries/${b.dataset.dlvDecide}/decision`, { confirm: confirmIt, note }), confirmIt ? "ยืนยันรับแล้ว" : "บันทึกการโต้แย้งแล้ว", () => renderDetail(rid));
  } else if ((b = t("[data-alloc-confirm]"))) {
    const id = b.dataset.allocConfirm;
    if (!confirm("ยืนยันผลจัดสรรตามที่บันทึกไว้? (ถ้าแก้ตัวเลขแล้ว ให้กด \"บันทึกการปรับ\" ก่อน) — ระบบจะส่งให้ผู้ขายยืนยันปริมาณ")) return;
    await run(b, () => API.post(`/ricetrade/rounds/${id}/allocation/confirm`, {}), (r) => `ส่งให้ผู้ขาย ${r.mills} รายยืนยันแล้ว`, reloadRoundLists);
  }
});

// ---------------------------------------------------------------- หยง
async function initBroker() {
  try {
    const specs = await API.get("/procurement/product-specs?category=processed_good").catch(() => []);
    document.getElementById("rfSpec").innerHTML = '<option value="">— ไม่ผูกสเปก —</option>' + specs.map((s) => `<option value="${esc(s.spec_id)}" data-name="${esc(s.name)}">${esc(s.spec_code)} v${s.version} — ${esc(s.name)}</option>`).join("");
  } catch (e) { /* ไม่มีสเปกที่เปิดใช้ */ }
  await loadBrokerRounds();
}
async function loadBrokerRounds() {
  const el = document.getElementById("brokerRounds");
  try {
    const list = (await API.get("/ricetrade/rounds/mine")).filter((r) => r.my_role === "broker");
    el.innerHTML = list.length ? list.map((r) => roundCard(r, "broker")).join("") : '<div class="empty-state">ยังไม่มีรอบ — เปิดรอบแรกด้านบน</div>';
    await Promise.all(list.filter((r) => opened.has(r.round_id)).map((r) => renderDetail(r.round_id)));
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
let exporterTimer = null;
document.getElementById("rfExporterQ").addEventListener("input", (e) => {
  clearTimeout(exporterTimer);
  const q = e.target.value.trim();
  if (q.length < 2) return;
  exporterTimer = setTimeout(async () => {
    const list = await API.get(`/ricetrade/exporters?q=${encodeURIComponent(q)}`).catch(() => []);
    document.getElementById("rfExporter").innerHTML = (list.length ? "" : '<option value="">— ไม่พบ —</option>') + list.map((x) => `<option value="${esc(x.org_id)}">${esc(x.org_name)}</option>`).join("");
  }, 300);
});
document.getElementById("rfSpec").addEventListener("change", (e) => {
  const o = e.target.selectedOptions[0];
  if (o && o.dataset.name && !document.getElementById("rfProduct").value) document.getElementById("rfProduct").value = o.dataset.name;
});
document.getElementById("roundForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  const starts = v("rfStarts");
  const body = {
    exporter_org_id: v("rfExporter"), spec_id: v("rfSpec") || undefined, product_description: v("rfProduct"), quantity: Number(v("rfQty")),
    delivery_from: v("rfFrom"), delivery_to: v("rfTo"), vessel_note: v("rfVessel"), packaging: v("rfPack"), payment_terms: v("rfPay"),
    deduction_terms: v("rfDeduct"), commission_type: v("rfCommType"), commission_value: Number(v("rfCommVal") || 0),
    min_lot: Number(v("rfMinLot") || 0), max_mills: v("rfMaxMills") ? Number(v("rfMaxMills")) : null,
    max_share_percent: v("rfMaxShare") ? Number(v("rfMaxShare")) : null, starts_at: starts ? new Date(starts).toISOString() : undefined,
    duration_minutes: Number(v("rfDuration")), mill_confirm_hours: Number(v("rfConfirm")),
  };
  // หยงเปิดรอบ: ต้องแนบมาตรฐานสินค้า (grant_market_standard_all_buyers.sql)
  if (window.AgroLinkMarketTerms) {
    try { Object.assign(body, await AgroLinkMarketTerms.readPicker(document.getElementById("rfStandards"))); } catch (e2) {
      toast(e2.message === "file_too_large" ? "ไฟล์มาตรฐานต้องไม่เกิน 5 MB" : AgroLinkMarketTerms.ERR_STANDARD, true);
      return;
    }
  }
  const r = await run(document.getElementById("rfSubmit"), () => API.post("/ricetrade/rounds", body), (x) => `เปิดรอบ ${x.round_no} แล้ว — รอผู้ส่งออกตอบรับ`, loadBrokerRounds);
  if (r) { document.getElementById("roundForm").reset(); document.getElementById("rfSubmit").disabled = false; }
});

// ---------------------------------------------------------------- ผู้ส่งออก
let POINTS = [];
async function loadPoints() {
  const el = document.getElementById("pointList");
  try {
    POINTS = await API.get("/ricetrade/receiving-points");
    el.innerHTML = POINTS.length ? POINTS.map((p) => `
      <div class="item-card"><div class="row"><span class="title">${esc(p.name)}</span>${p.is_default ? '<span class="badge status-approved">จุดหลัก</span>' : ""}</div>
        <div class="detail-line">${esc(p.address)} จ.${esc(p.province)}</div>
        <div class="detail-line muted">⏰ ${esc(recv(p))} · ${esc(p.contact_name)} ${esc(p.contact_phone)}</div>
        <div class="action-row"><button type="button" class="btn btn-decline btn-sm" data-point-off="${esc(p.point_id)}">เลิกใช้</button></div></div>`).join("")
      : '<div class="empty-state">ยังไม่มีโรงงาน / จุดรับสินค้า — เพิ่มด้านล่าง</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
  if (typeof loadFactories === "function") await loadFactories(); // ข้อมูลโรงงาน (rice-commodity.js)
}
document.getElementById("pointList").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-point-off]");
  if (b && confirm("เลิกใช้จุดรับสินค้านี้?")) await run(b, () => API.post(`/ricetrade/receiving-points/${b.dataset.pointOff}/deactivate`, {}), "เลิกใช้แล้ว", loadPoints);
});
document.getElementById("pointForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  const body = {
    name: v("ptName"), address: v("ptAddress"), province: v("ptProvince"), open_time: v("ptOpen"), close_time: v("ptClose"),
    receiving_days: [1, 2, 3, 4, 5, 6], max_vehicle: v("ptVehicle"), max_gross_tons: v("ptGross") ? Number(v("ptGross")) : null,
    contact_name: v("ptContact"), contact_phone: v("ptPhone"), has_weighbridge: document.getElementById("ptWeigh").checked,
    lat: v("ptLat") ? Number(v("ptLat")) : null, lng: v("ptLng") ? Number(v("ptLng")) : null,
  };
  const r = await run(null, () => API.post("/ricetrade/receiving-points", body), "เพิ่มโรงงาน / จุดรับสินค้าแล้ว", async () => { await loadPoints(); await loadExporter(); });
  if (r) document.getElementById("pointForm").reset();
});
async function loadExporter() {
  const el = document.getElementById("exporterRounds");
  loadStockStatus("stockBuy", "buyer"); // F3: สินค้าตามสถานะ (rice-qc.js)
  try {
    let list = (await API.get("/ricetrade/rounds/mine")).filter((r) => r.my_role === "exporter");
    if (ExportPortal.page === 'exporter' && ExportPortal.product && ['offers','receive','track'].includes(ExportPortal.task)) {
      const {code,label} = ExportPortal.products.get(ExportPortal.product);
      const matches = list.filter(r => code === 'RICE'
        ? (!r.commodity_code || r.commodity_code === 'RICE') && r.product_form === ExportPortal.product
        : r.commodity_code === code);
      const hint = document.getElementById('exportTaskInfo');
      if (hint && !hint.querySelector('button')) {
        hint.append(document.createTextNode(' · '+label+' '));
        const all = document.createElement('button');
        all.type = 'button'; all.className = 'btn btn-ghost'; all.textContent = 'ดูทุกสินค้า';
        all.onclick = () => { const q = new URLSearchParams(location.search); q.delete('product'); location.search=q.toString(); };
        hint.append(all);
      }
      list = matches;
    }
    el.innerHTML = list.length ? list.map((r) => roundCard(r, "exporter")).join("") : '<div class="empty-state">ยังไม่มีความต้องการซื้อ — เปิดได้จากแบบฟอร์มด้านบน หรือให้หยงเปิดรอบให้</div>';
    await Promise.all(list.filter((r) => opened.has(r.round_id)).map((r) => renderDetail(r.round_id)));
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}

// ---------------------------------------------------------------- โรงสี
let MARKET = [];
async function loadMarket() {
  const el = document.getElementById("marketList");
  try {
    await Promise.all([ensureFeedListings(), ensureCompliance(true)]);
    const list = await API.get("/ricetrade/market");
    MARKET = list;
    el.innerHTML = list.length ? list.map((r) => {
      const has = r.my_offer_id && r.my_offer_status === "active";
      const k = esc(r.round_id);
      return `
        <div class="item-card" style="grid-column:1/-1;">
          <div class="row"><span class="title">${esc(r.round_no)} — ${esc(r.product_description)}</span>${has ? '<span class="badge status-approved">เสนอแล้ว</span>' : badge(STATUS, r.status)}</div>
          ${roundInfo(r)}
          ${isRiceRound(r) && r.spec_parameters && r.spec_parameters.length && window.AgroLinkGroupBuyUI ? AgroLinkGroupBuyUI.specHtml({ spec_code: r.spec_code, version: r.spec_version, name: r.spec_name, parameters: r.spec_parameters }) : ""}
          ${auctionBox(r)}
          <div class="form-grid" style="margin-top:8px;">
            <div class="field"><label>รูปแบบราคา</label><select data-of="basis" data-r="${k}">${r.procurement_method === "reverse_auction" ? "" : `<option value="ex_mill"${r.my_price_basis === "delivered" ? "" : " selected"}>ราคาหน้าโรงสี/คลัง (ผู้ขนส่งเสนอค่าขนส่งแยก)</option>`}<option value="delivered"${r.my_price_basis === "delivered" ? " selected" : ""}>ราคาส่งถึงจุดรับของผู้ซื้อ (มีรถเอง)</option></select></div>
            <div class="field"><label>ราคา (บาท/ตัน)</label><input type="number" min="1" step="0.01" data-of="price" data-r="${k}" value="${has ? Number(r.my_unit_price) : ""}"></div>
            <div class="field"><label>ขายได้สูงสุด (ตัน)</label><input type="number" min="0.01" step="0.01" data-of="max" data-r="${k}" value="${has ? Number(r.my_max_qty) : ""}"></div>
            <div class="field"><label>รับงานขั้นต่ำ (ตัน)</label><input type="number" min="0" step="0.01" data-of="min" data-r="${k}" value="${has ? Number(r.my_min_qty) : 0}"></div>
            <div class="field full"><label>ที่อยู่ต้นทาง (จุดขึ้นรถ)</label><input type="text" maxlength="500" data-of="origin" data-r="${k}" value="${esc(r.my_origin_address || "")}"></div>
            <div class="field"><label>จังหวัด</label><input type="text" maxlength="100" data-of="province" data-r="${k}" value="${esc(r.my_origin_province || "")}"></div>
            <div class="field"><label>หมายเหตุ</label><input type="text" maxlength="500" data-of="note" data-r="${k}" value="${esc(r.my_note || "")}"></div>
            ${isRiceRound(r) ? `<div class="field full"><label>เสนอจากล็อต (แนะนำ — ห้ามเกินสต็อกที่ขายได้ · ล็อตที่ทีมงานตรวจแล้วได้คะแนนคุณภาพสูงกว่า)</label>${lotSelect(r, k)}</div>` : feedOfferFields(r, k)}
            ${regSelect(r, k)}
          </div>
          <div class="action-row">
            <button type="button" class="btn btn-primary btn-sm" data-offer-save="${k}" ${r.is_scheduled ? "disabled" : ""}>${has ? "บันทึกการแก้ไขข้อเสนอ" : "ส่งข้อเสนอ"}</button>
            ${has ? `<button type="button" class="btn btn-decline btn-sm" data-offer-withdraw="${k}">ถอนข้อเสนอ</button>` : ""}
          </div>
        </div>`;
    }).join("") : '<div class="empty-state">ยังไม่มีรอบที่เปิดรับข้อเสนอ</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
document.getElementById("marketList").addEventListener("click", async (e) => {
  const s = e.target.closest("[data-offer-save]");
  const w = e.target.closest("[data-offer-withdraw]");
  if (s) {
    const id = s.dataset.offerSave;
    const f = (k) => { const el = document.querySelector(`[data-of="${k}"][data-r="${CSS.escape(id)}"]`); return el ? el.value.trim() : ""; };
    const round = MARKET.find((x) => x.round_id === id);
    await run(s, () => API.put(`/ricetrade/rounds/${id}/offer`, {
      price_basis: f("basis"), unit_price: Number(f("price")), max_qty: Number(f("max")), min_qty: Number(f("min") || 0),
      origin_address: f("origin"), origin_province: f("province"), note: f("note"), lot_id: f("lot") || null, ...feedOfferBody(id, round), ...regBody(id),
    }), (x) => (round && round.procurement_method === "reverse_auction" ? `เสนอราคาแล้ว${x.extended ? ` — ขยายเวลาปิดเป็น ${dt(x.closes_at)}` : ""}` : "ส่งข้อเสนอแล้ว — ราคาปิดจนปิดรับ แก้ไขได้จนหมดเวลา"), loadMarket);
  } else if (w && confirm("ถอนข้อเสนอนี้?")) {
    await run(w, () => API.post(`/ricetrade/rounds/${w.dataset.offerWithdraw}/offer/withdraw`, {}), "ถอนข้อเสนอแล้ว", loadMarket);
  }
});
async function loadAllocations() {
  const el = document.getElementById("allocList");
  loadStockStatus("stockSup", "supplier"); // F3: สินค้าตามสถานะ (rice-qc.js)
  try {
    const list = await API.get("/ricetrade/allocations/mine");
    el.innerHTML = list.length ? list.map((a) => `
      <div class="item-card" style="grid-column:1/-1;">
        <div class="row"><span class="title">${esc(a.round_no)} — ${esc(a.product_description)}</span>${badge(ASTATE, a.state)}</div>
        <div class="detail-line">ได้รับจัดสรร <strong>${num(a.quantity)} ${esc(a.quantity_unit)}</strong> × ${money(a.unit_price)} บาท${a.price_basis === "delivered" ? " (ส่งถึง)" : " (หน้าโรงสี)"} = <strong>${money(a.quantity * a.unit_price)} บาท</strong></div>
        <div class="detail-line">ผู้ซื้อ: <strong>${esc(a.exporter_name)}</strong>${a.broker_name ? ` · หยง ${esc(a.broker_name)} · ค่านายหน้าที่ต้องจ่ายหยง ${money(a.commission_amount)} บาท` : " · ผู้ซื้อเปิดเอง (ไม่มีค่านายหน้า)"}${a.lot_id ? ` · จองสต็อกไว้ ${num(a.lot_reserved)} ตัน` : ""}</div>
        <div class="detail-line muted">ส่งมอบ ${dOnly(a.delivery_from)} – ${dOnly(a.delivery_to)} ที่ ${esc(a.delivery_address || "")} จ.${esc(a.delivery_province || "")}${a.receiving_snapshot ? ` · ⏰ ${esc(recv(a.receiving_snapshot))}` : ""}</div>
        ${a.packaging || a.payment_terms ? `<div class="detail-line muted">${esc(a.packaging || "")}${a.packaging && a.payment_terms ? " · " : ""}${esc(a.payment_terms || "")}</div>` : ""}
        ${a.state === "pending_mill" ? `<div class="detail-line" style="color:#b54708;">ยืนยันภายใน ${dt(a.mill_deadline)} — ไม่ตอบถือว่าไม่รับ</div>
          <div class="action-row"><button type="button" class="btn btn-approve btn-sm" data-alloc-decide="${esc(a.allocation_id)}" data-accept="1">ยืนยันรับ ${num(a.quantity)} ตัน</button>
          <button type="button" class="btn btn-decline btn-sm" data-alloc-decide="${esc(a.allocation_id)}">ไม่รับ</button></div>` : ""}
        ${a.po_number ? `<div class="detail-line">📄 ใบสั่งซื้อ ${esc(a.po_number)} (ผู้ซื้อออกให้ท่านแล้ว) · ส่งแล้วผู้ซื้อรับ ${num(a.delivered_confirmed)} · รอยืนยัน ${num(a.delivered_pending)} / ${num(a.quantity)} ตัน</div>
          ${deliveryForm(a)}
          ${(a.deliveries || []).length ? `<div class="detail-line" style="font-weight:700; margin-top:8px;">🚚 เที่ยวที่ส่งแล้ว</div>${a.deliveries.map((x) => deliveryCard(x, { supplier: true, reqs: a.quality_requirements || [], lotId: a.lot_id })).join("")}` : ""}` : ""}
        ${a.decision_note ? `<div class="detail-line muted">หมายเหตุ: ${esc(a.decision_note)}</div>` : ""}
      </div>`).join("") : '<div class="empty-state">ยังไม่มีรายการที่ได้รับจัดสรร</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
document.getElementById("allocList").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-alloc-decide]");
  if (!b) return;
  const accept = b.dataset.accept === "1";
  let note = null;
  if (accept) { if (!confirm("ยืนยันรับปริมาณนี้? ระบบจะออกสัญญาและใบสั่งซื้อเมื่อทุกโรงสีตอบครบ")) return; } else {
    note = prompt("เหตุผลที่ไม่รับ (หยงและผู้ส่งออกจะเห็น)");
    if (!note || !note.trim()) return;
  }
  await run(b, () => API.post(`/ricetrade/allocations/${b.dataset.allocDecide}/decision`, { accept, note }), accept ? "ยืนยันแล้ว" : "บันทึกว่าไม่รับแล้ว — ระบบเลื่อนรายถัดไปขึ้นมาแทน", async () => { await loadAllocations(); await loadLots(); });
});
document.getElementById("allocList").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-dlv-save]");
  if (!b) return;
  const id = b.dataset.dlvSave;
  const f = (k) => document.querySelector(`[data-dv="${k}"][data-a="${CSS.escape(id)}"]`).value.trim();
  const photos = document.querySelector(`[data-dv="photos"][data-k="${CSS.escape(id)}"]`);
  await run(b, async () => API.post(`/ricetrade/allocations/${id}/deliveries`, {
    delivered_on: f("on"), quantity: Number(f("qty")), ticket_ref: f("ticket"), vehicle_plate: f("plate"), note: f("note"), lot_no: f("lotno"), manufactured_on: f("mfg") || null,
    trip_id: (document.querySelector(`[data-dv="trip"][data-a="${CSS.escape(id)}"]`) || { value: "" }).value || null,
    photo_file_ids: await uploadFiles(photos, "rice_loading_photo"),
  }), (r) => `บันทึกการส่งแล้ว — ส่งได้อีก ${num(r.remaining)} ตัน`, async () => { await loadAllocations(); await loadLots(); });
});
function deliveryForm(a) {
  const remaining = Number(a.quantity) - Number(a.delivered_confirmed) - Number(a.delivered_pending);
  if (!(remaining > 0)) return '<div class="detail-line" style="color:var(--green-700);">ส่งครบตามใบสั่งซื้อแล้ว</div>';
  const k = esc(a.allocation_id);
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  return `
    <div class="form-grid" style="margin-top:6px;">
      ${tripSelect(a)}
      <div class="field"><label>วันที่ส่ง</label><input type="date" data-dv="on" data-a="${k}" value="${today}" max="${today}"></div>
      <div class="field"><label>ปริมาณเที่ยวนี้ (ตัน) ส่งได้อีก ${num(remaining)}</label><input type="number" min="0.01" step="0.01" max="${remaining}" data-dv="qty" data-a="${k}"></div>
      <div class="field"><label>เลขใบชั่ง</label><input type="text" maxlength="100" data-dv="ticket" data-a="${k}"></div>
      <div class="field"><label>ทะเบียนรถ</label><input type="text" maxlength="40" data-dv="plate" data-a="${k}"></div>
      <div class="field"><label>เลขล็อต / แบตช์${a.compliance_required ? " *" : ""}</label><input type="text" maxlength="80" data-dv="lotno" data-a="${k}"></div>
      <div class="field"><label>วันผลิต${a.compliance_required ? " *" : ""}</label><input type="date" max="${today}" data-dv="mfg" data-a="${k}"></div>
      <div class="field"><label>หมายเหตุ</label><input type="text" maxlength="500" data-dv="note" data-a="${k}"></div>
      ${fileInput("data-dv", "photos", a.allocation_id, "ภาพขึ้นรถ / สินค้าบนรถ")}
    </div>
    <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-dlv-save="${k}">บันทึกการส่งมอบเที่ยวนี้</button></div>`;
}

// ---------------------------------------------------------------- ผู้ซื้อ: เปิดความต้องการซื้อ
const typeOptions = () => Object.entries(RICE_TYPE).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
document.getElementById("rqRiceType").innerHTML = '<option value="">— ไม่ระบุ —</option>' + typeOptions();
document.getElementById("ltType").innerHTML = typeOptions();
function scheduleInputs(n = 6) {
  document.getElementById("rqSchedule").innerHTML = Array.from({ length: n }, (_, i) => `
    <div><input type="date" data-sc="d" data-i="${i}" aria-label="วันส่งงวดที่ ${i + 1}"><input type="number" min="0.01" step="0.01" placeholder="ตัน" data-sc="q" data-i="${i}" aria-label="ปริมาณงวดที่ ${i + 1} (ตัน)"></div>`).join("");
}
scheduleInputs();
async function initReqForm() {
  document.getElementById("rqPoint").innerHTML = POINTS.length ? POINTS.map((p) => `<option value="${esc(p.point_id)}">${esc(p.name)} — จ.${esc(p.province)}</option>`).join("")
    : '<option value="">— เพิ่มจุดรับสินค้าที่เมนู "🏭 โรงงาน / จุดรับสินค้า" ก่อน —</option>';
  try {
    const specs = await API.get("/procurement/product-specs?category=processed_good").catch(() => []);
    document.getElementById("rqSpec").innerHTML = '<option value="">— ไม่ผูกสเปก —</option>' + specs.map((x) => `<option value="${esc(x.spec_id)}">${esc(x.spec_code)} v${x.version} — ${esc(x.name)}</option>`).join("");
  } catch (e) { /* ไม่มีสเปก */ }
}
document.getElementById("reqForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  if (new URLSearchParams(location.search).get('factory') === 'starch' &&
      comById(v('rqCommodity'))?.code !== 'CASSAVA-FRESH') {
    return toast('กรุณาเลือกมันสำปะหลังสดก่อนเปิดรับซื้อ', true);
  }
  if (new URLSearchParams(location.search).get('factory') === 'palm' &&
      comById(v('rqCommodity'))?.code !== 'PRODUCE-PALM-FFB') {
    return toast('กรุณาเลือกปาล์มสดจากพอร์ทัลโรงงานก่อนเปิดรับซื้อ', true);
  }
  if (new URLSearchParams(location.search).get('factory') === 'produce' &&
      !['PRODUCE-VEG','PRODUCE-FRUIT'].includes(comById(v('rqCommodity'))?.code)) {
    return toast('กรุณาเลือกผักสดหรือผลไม้สดจากพอร์ทัลโรงงานก่อนเปิดรับซื้อ', true);
  }
  const sched = [];
  for (let i = 0; i < 6; i += 1) {
    const d = document.querySelector(`[data-sc="d"][data-i="${i}"]`).value;
    const q = document.querySelector(`[data-sc="q"][data-i="${i}"]`).value;
    if (d && q) sched.push({ due_date: d, quantity: Number(q) });
  }
  const body = {
    buyer_type: v("rqBuyerType"), product_form: v("rqForm"), rice_type: v("rqRiceType") || null, variety: v("rqVariety"),
    product_description: v("rqProduct"), quantity: Number(v("rqQty")), delivery_from: v("rqFrom"), delivery_to: v("rqTo"),
    target_price: v("rqTarget") ? Number(v("rqTarget")) : null, receiving_point_id: v("rqPoint"), spec_id: v("rqSpec") || null,
    supplier_types: Array.from(document.querySelectorAll("[data-sup]")).filter((c) => c.checked).map((c) => c.dataset.sup),
    contract_kind: v("rqKind"), allocation_method: v("rqMethod"), schedule: sched, packaging: v("rqPack"), payment_terms: v("rqPay"),
    deduction_terms: v("rqDeduct"), min_lot: Number(v("rqMinLot") || 0), max_mills: v("rqMaxMills") ? Number(v("rqMaxMills")) : null,
    duration_minutes: Number(v("rqDuration")), mill_confirm_hours: Number(v("rqConfirm")),
    finance_required: document.getElementById("rqFinance").checked, notes: v("rqNotes"),
    weight_tolerance_percent: v("rqTol") === "" ? null : Number(v("rqTol")),
    ...reqFeedBody(),
  };
  // ผู้ซื้อทุกรายต้องแนบมาตรฐานสินค้า — เลือกจากคลัง/ที่ระบบแนะนำ หรือแนบไฟล์เอง (grant_market_standard_all_buyers.sql)
  if (window.AgroLinkMarketTerms && !document.getElementById("rqStandardsBox").hidden) {
    try { Object.assign(body, await AgroLinkMarketTerms.readPicker(document.getElementById("rqStandards"))); } catch (e2) {
      toast(e2.message === "file_too_large" ? "ไฟล์มาตรฐานต้องไม่เกิน 5 MB" : AgroLinkMarketTerms.ERR_STANDARD, true);
      if (e.submitter) e.submitter.disabled = false;
      return;
    }
  }
  const r = await run(e.submitter, () => API.post("/ricetrade/requirements", body), (x) => (x.status === "pending_approval" ? `ส่ง ${x.round_no} ให้ทีมงานอนุมัติเปิดตลาดแล้ว — ผู้ขายจะเห็นเมื่ออนุมัติ` : `เปิด ${x.round_no} แล้ว — ผู้ขายเสนอราคาได้ถึง ${dt(x.closes_at)}`), loadExporter);
  if (r) { document.getElementById("reqForm").reset(); scheduleInputs(); await initReqForm(); await initReqFeed(); if (window.FactoryUI) FactoryUI.opened(); }
  if (e.submitter) e.submitter.disabled = false;
});

// ---------------------------------------------------------------- ผู้ขาย: สต็อกรายล็อต
let LOTS = [];
const MKIND = { open: "เปิดล็อต", adjust: "ปรับยอด", block: "ระงับ", unblock: "ปลดระงับ", reserve: "จอง", release: "คืนการจอง", ship: "ส่งมอบ", verify: "ทีมงานตรวจ", close: "ปิดล็อต", consume: "ใช้แปรรูป", quality: "ผลตรวจคุณภาพ" };
function lotSelect(r, k) {
  const ok = LOTS.filter((l) => l.status === "active" && l.quality_status !== "failed" && l.product_form === (r.product_form || "milled")
    && (!r.rice_type || l.rice_type === r.rice_type) && Number(l.free_stock) > 0);
  return `<select data-of="lot" data-r="${k}"><option value="">— ไม่ระบุล็อต —</option>${ok.map((l) => `<option value="${esc(l.lot_id)}"${r.my_lot_id === l.lot_id ? " selected" : ""}>${esc(l.lot_no)} · ${esc(RICE_TYPE[l.rice_type] || l.rice_type)} · ขายได้ ${num(l.free_stock)} ตัน${l.verification === "verified" ? " · ✔ ตรวจแล้ว" : ""}</option>`).join("")}</select>`;
}
async function loadLots() {
  const el = document.getElementById("lotList");
  try {
    LOTS = await API.get("/ricetrade/lots");
    renderProcSources();
    el.innerHTML = LOTS.length ? LOTS.map((l) => {
      const k = esc(l.lot_id);
      const q = l.quality || {};
      const x = lotExtras(l);
      return `
      <div class="item-card" style="grid-column:1/-1;">
        <div class="row"><span class="title">${esc(l.lot_no)} — ${esc(FORM_TH[l.product_form])} ${esc(RICE_TYPE[l.rice_type] || l.rice_type)}${l.variety ? ` (${esc(l.variety)})` : ""}</span>
          <span>${l.verification === "verified" ? '<span class="badge status-approved">ทีมงานตรวจแล้ว</span>' : '<span class="badge status-pending">แจ้งเอง</span>'} ${l.quality_status === "failed" ? '<span class="badge status-declined">ไม่ผ่านคุณภาพ</span>' : ""} ${l.status === "closed" ? '<span class="badge status-declined">ปิดแล้ว</span>' : ""}</span></div>
        <div class="detail-line">${x.chips}</div>
        <div class="detail-line">คงเหลือ <strong>${num(l.on_hand)}</strong> · จองแล้ว ${num(l.reserved)} · ระงับ ${num(l.blocked)} · <strong style="color:var(--green-700);">ขายได้ ${num(l.free_stock)} ตัน</strong></div>
        <div class="detail-line muted">${esc(l.warehouse_name)} — ${esc(l.warehouse_address)} จ.${esc(l.province)}${l.harvest_season ? ` · ฤดู ${esc(l.harvest_season)}` : ""}${l.moisture_percent != null ? ` · ความชื้น ${num(l.moisture_percent)}%` : ""}${q.broken != null ? ` · ข้าวหัก ${num(q.broken)}%` : ""}${l.asking_price ? ` · เสนอขาย ${money(l.asking_price)} บาท/ตัน` : ""}</div>
        ${l.verified_note ? `<div class="detail-line muted">ผลตรวจ: ${esc(l.verified_note)}</div>` : ""}
        ${l.status === "active" ? `<div class="action-row">
          <input type="number" step="0.01" placeholder="ตัน" data-lq="${k}" style="max-width:100px;">
          <input type="text" maxlength="500" placeholder="เหตุผล" data-lr="${k}" style="max-width:220px;">
          <button type="button" class="btn btn-ghost btn-sm" data-lot-act="adjust" data-l="${k}">ปรับยอด (+/−)</button>
          <button type="button" class="btn btn-ghost btn-sm" data-lot-act="block" data-l="${k}">ระงับ</button>
          <button type="button" class="btn btn-ghost btn-sm" data-lot-act="unblock" data-l="${k}">ปลดระงับ</button>
          <button type="button" class="btn btn-decline btn-sm" data-lot-act="close" data-l="${k}">ปิดล็อต</button>
          <button type="button" class="btn btn-ghost btn-sm" data-lot-hist="${k}">ประวัติ</button>
          ${x.buttons}
        </div>` : `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-lot-hist="${k}">ประวัติ</button>${x.buttons}</div>`}
        <div data-lot-hist-box="${k}"></div>
        ${x.box}
      </div>`;
    }).join("") : '<div class="empty-state">ยังไม่มีล็อต — เพิ่มล็อตแรกด้านบน แล้วเลือกล็อตตอนเสนอราคา</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
document.getElementById("lotForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  const body = {
    product_form: v("ltForm"), rice_type: v("ltType"), variety: v("ltVariety"), harvest_season: v("ltSeason"), on_hand: Number(v("ltQty")),
    moisture_percent: v("ltMoist") === "" ? null : Number(v("ltMoist")), quality: v("ltBroken") === "" ? {} : { broken: Number(v("ltBroken")) },
    asking_price: v("ltPrice") === "" ? null : Number(v("ltPrice")), warehouse_name: v("ltWh"), warehouse_address: v("ltAddr"),
    province: v("ltProv"), available_from: v("ltAvail") || null, center_id: v("ltCenter") || null,
  };
  const r = await run(e.submitter, () => API.post("/ricetrade/lots", body), (x) => `เพิ่มล็อต ${x.lot_no} แล้ว`, async () => { await loadLots(); await loadMarket(); if (body.center_id) await loadCenters(); });
  if (r) document.getElementById("lotForm").reset();
  if (e.submitter) e.submitter.disabled = false;
});
document.getElementById("lotList").addEventListener("click", async (e) => {
  const a = e.target.closest("[data-lot-act]");
  const h = e.target.closest("[data-lot-hist]");
  if (a) {
    const id = a.dataset.l;
    const kind = a.dataset.lotAct;
    const qty = Number(document.querySelector(`[data-lq="${CSS.escape(id)}"]`).value || 0);
    const reason = document.querySelector(`[data-lr="${CSS.escape(id)}"]`).value.trim();
    if (kind === "close" && !confirm("ปิดล็อตนี้? (ต้องไม่มีปริมาณที่จองไว้)")) return;
    await run(a, () => API.post(`/ricetrade/lots/${id}/${kind}`, { qty, reason }), "บันทึกแล้ว", async () => { await loadLots(); await loadMarket(); });
  } else if (h) {
    const id = h.dataset.lotHist;
    const box = document.querySelector(`[data-lot-hist-box="${CSS.escape(id)}"]`);
    if (box.innerHTML) { box.innerHTML = ""; return; }
    try {
      const mv = await API.get(`/ricetrade/lots/${id}/movements`);
      box.innerHTML = table(["เวลา", "รายการ", "เปลี่ยน", "คงเหลือ", "จอง", "ระงับ", "เหตุผล"], mv.map((m) => [
        dt(m.at), esc(MKIND[m.kind] || m.kind), num(m.qty_delta), num(m.on_hand_after), num(m.reserved_after), num(m.blocked_after), esc(m.reason || ""),
      ]));
    } catch (err) { toast(errText(err), true); }
  }
});

// ---------------------------------------------------------------- ผู้ขนส่ง
async function loadTransport() {
  const el = document.getElementById("transportList");
  try {
    const list = await API.get("/ricetrade/transport/rounds");
    el.innerHTML = list.length ? list.map((r) => `
      <div class="item-card" style="grid-column:1/-1;">
        <div class="row"><span class="title">${esc(r.round_no)} — ${esc(r.product_description)}</span>${badge(STATUS, r.status)}</div>
        ${roundInfo(r)}
        ${r.origins.length ? table(["โรงสี (ต้นทาง)", "ปริมาณสูงสุด", "ค่าขนส่ง (บาท/ตัน)", ""], r.origins.map((o) => [
          `<strong>${esc(o.mill_name)}</strong><br><span class="muted">${esc(o.origin_address)} จ.${esc(o.origin_province)}</span>`,
          `${num(o.max_qty)} ตัน`,
          `<input type="number" min="1" step="0.01" style="max-width:120px;" data-tq="${esc(o.offer_id)}" value="${o.my_status === "active" ? Number(o.my_price) : ""}">`,
          `<button type="button" class="btn btn-primary btn-sm" data-tq-save="${esc(o.offer_id)}">${o.my_status === "active" ? "แก้ไข" : "เสนอ"}</button>
           ${o.my_status === "active" ? `<button type="button" class="btn btn-decline btn-sm" data-tq-withdraw="${esc(o.offer_id)}">ถอน</button>` : ""}`,
        ])) : '<div class="detail-line muted">ยังไม่มีโรงสีที่เสนอราคาหน้าโรงสี</div>'}
        <div class="detail-line muted">ระบบใช้ค่าขนส่งต่ำสุดของแต่ละต้นทางคำนวณต้นทุนถึงโกดัง · เสนอ/แก้ได้จนผู้ส่งออกยืนยันผลจัดสรร</div>
      </div>`).join("") : '<div class="empty-state">ยังไม่มีรอบที่ต้องการค่าขนส่ง</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
document.getElementById("transportList").addEventListener("click", async (e) => {
  const s = e.target.closest("[data-tq-save]");
  const w = e.target.closest("[data-tq-withdraw]");
  if (s) {
    const id = s.dataset.tqSave;
    const v = Number(document.querySelector(`[data-tq="${CSS.escape(id)}"]`).value);
    await run(s, () => API.put(`/ricetrade/offers/${id}/transport-quote`, { price_per_unit: v }), "บันทึกค่าขนส่งแล้ว", loadTransport);
  } else if (w) {
    await run(w, () => API.post(`/ricetrade/offers/${w.dataset.tqWithdraw}/transport-quote/withdraw`, {}), "ถอนแล้ว", loadTransport);
  }
});

loadMe().catch((err) => {
  document.getElementById("overviewSection").innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${esc(errText(err))}</div>`;
});

// ---------- มาตรฐานสินค้าในฟอร์มความต้องการซื้อ (สหกรณ์ — grant_market_terms.sql) ----------
let rqStdTimer = null;
function refreshReqStandards() {
  const box = document.getElementById("rqStandardsBox");
  if (!box || !window.AgroLinkMarketTerms || !ME) return;
  box.hidden = false;
  clearTimeout(rqStdTimer);
  rqStdTimer = setTimeout(() => {
    const g = (id) => (document.getElementById(id) ? document.getElementById(id).value : "");
    AgroLinkMarketTerms.standardsPicker(document.getElementById("rqStandards"),
      `${g("rqCommodity") ? `commodity_id=${encodeURIComponent(g("rqCommodity"))}` : "domain=rice"}&text=${encodeURIComponent(`${g("rqProduct")} ${g("rqVariety")} ${g("rqRiceType")}`)}&buyer_type=${encodeURIComponent(g("rqBuyerType"))}`);
  }, 400);
}
["rqCommodity", "rqBuyerType", "rqRiceType"].forEach((id) => { const x = document.getElementById(id); if (x) x.addEventListener("change", refreshReqStandards); });
["rqProduct", "rqVariety"].forEach((id) => { const x = document.getElementById(id); if (x) x.addEventListener("change", refreshReqStandards); });
document.querySelectorAll('[data-page="exporter"]').forEach((x) => x.addEventListener("click", () => setTimeout(refreshReqStandards, 800)));

// ---------- มาตรฐานสินค้าในฟอร์มเปิดรอบของหยง (ข้าว · ส่งออก) ----------
let rfStdTimer = null;
function refreshRoundStandards() {
  const el = document.getElementById("rfStandards");
  if (!el || !window.AgroLinkMarketTerms) return;
  clearTimeout(rfStdTimer);
  rfStdTimer = setTimeout(() => {
    AgroLinkMarketTerms.standardsPicker(el, `domain=rice&buyer_type=export&text=${encodeURIComponent(document.getElementById("rfProduct").value || "")}`);
  }, 400);
}
["rfProduct", "rfSpec"].forEach((id) => { const x = document.getElementById(id); if (x) x.addEventListener("change", refreshRoundStandards); });
document.querySelectorAll('[data-page="broker"]').forEach((x) => x.addEventListener("click", () => setTimeout(refreshRoundStandards, 600)));
setTimeout(refreshRoundStandards, 1500);

// ---------------------------------------------------------------- R5: รายงาน & KPI (../js/procurement-reports-ui.js)
let REPORTS_UI = null;
function openReports() {
  if (!REPORTS_UI) {
    REPORTS_UI = AgroLinkProcReports.mount(document.getElementById("reportsBox"), { base: "/ricetrade/reports", get: (p) => API.get(p), getBlob: (p) => API.getBlob(p), toast });
    return REPORTS_UI.init();
  }
  return REPORTS_UI.refresh();
}
