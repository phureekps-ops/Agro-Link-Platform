/**
 * ประมูลรวมออเดอร์แบบ "ส่งถึงผู้ซื้อแต่ละราย" — UI ร่วม (backend/src/routes/groupBuyFulfillment.js)
 * ใช้ในแดชบอร์ดสหกรณ์ (ผู้ซื้อ), ผู้ขายปัจจัยการผลิต (ผู้เสนอราคา/ผู้ชนะ) และผู้ให้บริการขนส่ง
 *
 *   AgroLinkGroupBuyUI.fillAnnouncements(root, api)      เติมประกาศ (ผู้ซื้อทุกราย + ข้อเสนอขนส่ง) ใน [data-gba="<auctionId>"]
 *   AgroLinkGroupBuyUI.deliveryNotesHtml(notes)          ใบส่งสินค้า (ผู้ขาย: ส่งของ/เรียกผู้ขนส่ง · ผู้ซื้อ: พิมพ์)
 *   AgroLinkGroupBuyUI.setNotes(notes)                   เก็บใบส่งสินค้าไว้ให้ปุ่ม [data-gb-print-dn] ใช้ (เมื่อ render เอง)
 *   AgroLinkGroupBuyUI.carrierAnnouncementsHtml(list) / carrierBookingsHtml(list)
 *   AgroLinkGroupBuyUI.bind(container, { api, toast, reload })   ผูกปุ่มทั้งหมด
 *   AgroLinkGroupBuyUI.receivingText(snapshot) / specHtml(spec)   เงื่อนไขจุดรับของ / สเปกกลาง (grant_collective_master_data.sql)
 *   AgroLinkGroupBuyUI.trackingHtml(note)                         สถานะการจัดส่ง (เที่ยวรถ/รถ/คนขับ/เวลาถึง) — grant_group_buy_shipment.sql
 *   AgroLinkGroupBuyUI.qualityButtonHtml(noteId, note)            ปุ่ม + แผงตรวจรับ (ชั่ง/ซีล/ผลตรวจ/Class A–D) — grant_group_buy_quality.sql
 *   AgroLinkGroupBuyUI.sellerFeesHtml(data)                       ผู้ขาย: ค่าธรรมเนียมการขายที่ต้องจ่าย AgroLink + แจ้งโอน — grant_seller_fee.sql
 *   AgroLinkGroupBuyUI.carrierMembershipHtml(data)                ผู้ขนส่ง: สถานะสมาชิก + แจ้งโอนค่าสมาชิก — grant_carrier_membership.sql
 *   AgroLinkGroupBuyUI.transportFeesHtml(data)                    ผู้ขนส่ง: ค่าธรรมเนียมขนส่ง 5% + แจ้งโอน (หักอัตโนมัติเมื่อจ่ายผ่าน ledger) — grant_platform_fee_auto.sql
 */
window.AgroLinkGroupBuyUI = (() => {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (n) => Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const qty = (n) => Number(n || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const dt = (d) => (d ? new Date(d).toLocaleString("th-TH", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-");
  // ช่วงเวลาเปิดรับราคา (นาที) ที่ผู้ตั้งตลาดเลือก
  const span = (a, b) => {
    const m = Math.round((Date.parse(b) - Date.parse(a)) / 60e3);
    if (!(m > 0)) return "";
    if (m % 1440 === 0) return `${m / 1440} วัน`;
    if (m % 60 === 0) return `${m / 60} ชั่วโมง`;
    return m > 60 ? `${Math.floor(m / 60)} ชั่วโมง ${m % 60} นาที` : `${m} นาที`;
  };
  const dateOnly = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" }) : "-");
  const cache = { announcements: {}, notes: [] };

  // ------------------------------------------------------------ จุดรับของ + สเปกกลาง
  const VEHICLE_TH = { pickup: "รถกระบะ", "6w": "รถ 6 ล้อ", "10w": "รถ 10 ล้อ", trailer: "รถพ่วง/เทรลเลอร์", any: "ไม่จำกัดขนาดรถ" };
  const DAY_TH = ["", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส.", "อา."];
  /** สรุปเงื่อนไขการรับของจากสำเนาจุดรับของ (receiving_snapshot) — คืนข้อความล้วน (ยังไม่ escape) */
  function receivingText(r) {
    if (!r) return "";
    const days = (r.receiving_days || []).map((d) => DAY_TH[d] || "").join(" ");
    const parts = [
      `รับของ ${days} ${r.open_time || ""}–${r.close_time || ""} น.`,
      r.max_vehicle === "any" ? VEHICLE_TH.any : `รถใหญ่สุด ${VEHICLE_TH[r.max_vehicle] || r.max_vehicle}`,
      r.max_gross_tons ? `น้ำหนักรถรวมไม่เกิน ${qty(r.max_gross_tons)} ตัน` : "",
      r.has_weighbridge ? "มีเครื่องชั่งรถ" : "ไม่มีเครื่องชั่งรถ",
      r.has_forklift ? "มีรถยก" : "",
      r.unload_tons_per_day ? `ลงของได้ ${qty(r.unload_tons_per_day)} ตัน/วัน` : "",
      r.notes || "",
    ];
    return parts.filter(Boolean).join(" · ");
  }
  const range = (p) => {
    const u = p.unit ? ` ${p.unit}` : "";
    if (p.min != null && p.max != null) return `${qty(p.min)}–${qty(p.max)}${u}`;
    if (p.min != null) return `ไม่ต่ำกว่า ${qty(p.min)}${u}`;
    if (p.max != null) return `ไม่เกิน ${qty(p.max)}${u}`;
    return "ต้องระบุ/แนบหลักฐาน";
  };
  /** สเปกจากคลังสเปกกลาง (ใช้ในประกาศ ใบส่งสินค้า และหน้าสหกรณ์) */
  /** สูตรปรับราคาของสเปก (grant_group_buy_quality.sql) — null ถ้าไม่มี */
  function formulaOf(spec) {
    const ps = (spec && spec.parameters) || [];
    const pa = (spec && spec.price_adjustment) || {};
    const has = ps.some((p) => p.deduct_percent != null || p.reject_deviation != null) || Object.keys(pa).length > 0;
    if (!has) return null;
    const d = (v, x) => (v == null || v === "" ? x : Number(v));
    return { b: d(pa.class_b_max_percent, 2), c: d(pa.class_c_max_percent, 5), w: d(pa.weight_tolerance_percent, 0.5) };
  }
  function specHtml(spec, { compact } = {}) {
    if (!spec) return "";
    const head = `📐 สเปกกลาง <strong>${esc(spec.spec_code)} v${esc(spec.version)}</strong> — ${esc(spec.name)}${spec.pack_size ? ` · บรรจุ ${esc(spec.pack_size)}` : ""}${spec.status === "retired" ? ' <span class="badge status-pending">มีเวอร์ชันใหม่แล้ว</span>' : ""}`;
    if (compact) return `<div class="detail-line">${head}</div>`;
    return `
      <div class="detail-line" style="margin-top:6px;">${head}</div>
      ${formulaOf(spec) ? table(["คุณสมบัติ", "เกณฑ์", "บังคับ", "หักราคา %/หน่วยที่นอกเกณฑ์", "ปฏิเสธเมื่อเกิน"], (spec.parameters || []).map((p) => [
        esc(p.name), esc(range(p)), p.required === false ? "-" : "✓", p.deduct_percent == null ? '<span class="muted">เจรจา</span>' : qty(p.deduct_percent),
        p.reject_deviation == null ? "-" : qty(p.reject_deviation)]))
        : table(["คุณสมบัติ", "เกณฑ์", "บังคับ"], (spec.parameters || []).map((p) => [esc(p.name), esc(range(p)), p.required === false ? "-" : "✓"]))}
      ${formulaOf(spec) ? `<div class="detail-line muted">ตรวจรับ: หักรวม 0% = Class A · ≤ ${qty(formulaOf(spec).b)}% = B · ≤ ${qty(formulaOf(spec).c)}% = C · เกิน/เกินเกณฑ์ปฏิเสธ = D (เจรจาก่อน) · น้ำหนักปลายทางขาดไม่เกิน ${qty(formulaOf(spec).w)}% จ่ายตามต้นทาง</div>` : ""}
      ${spec.standard_reference ? `<div class="detail-line muted">อ้างอิง: ${esc(spec.standard_reference)}</div>` : ""}`;
  }

  const ERR = {
    invalid_warehouse_name: "ใส่ชื่อคลัง", invalid_warehouse_province: "ใส่จังหวัดของคลัง", invalid_capacity_qty: "ใส่ปริมาณที่ส่งได้สูงสุด",
    invalid_min_qty: "ขั้นต่ำต้องไม่เกินปริมาณที่ส่งได้", warehouse_already_offered: "มีข้อเสนอของคลังชื่อนี้แล้ว — กด \"แก้\" ที่คลังนั้น",
    buyer_cannot_offer: "ผู้ซื้อในรอบเสนอขายไม่ได้", multi_seller_round_use_supply_offers: "รอบนี้เป็นผู้ขายหลายราย — เสนอเป็นรายคลัง",
    entry_not_due: "มีรถที่ไม่ต้องจ่ายค่าแรกเข้าแล้ว — โหลดหน้าใหม่แล้วเลือกรถอีกครั้ง", membership_payment_pending: "มีรายการแจ้งโอนค่าสมาชิกรอตรวจอยู่แล้ว", membership_fee_not_set: "แผนนี้ยังไม่มีอัตราสำหรับประเภทรถที่เลือก",
    vehicle_class_required: "รถบางคันยังไม่ระบุประเภท (ปิกอัพ/6 ล้อ/10 ล้อ/รถพ่วง) — แก้ที่ทะเบียนรถก่อน", vehicles_required: "เลือกรถอย่างน้อย 1 คัน",
    invalid_periods: "จำนวนงวด 1–12", invalid_plan: "เลือกแผนค่าสมาชิก",
    transport_membership_required: "ต้องเป็นสมาชิกผู้ขนส่ง (ชำระค่าสมาชิก) ก่อนเสนองานใหม่",
    transport_fee_overdue: "มีค่าธรรมเนียม AgroLink ค้างชำระเกินกำหนด — แจ้งโอนค่าธรรมเนียมก่อนจึงเสนองานใหม่ได้",
    booking_not_delivered: "จ่ายผ่านบัญชี AgroLink ได้เมื่องานขนส่งส่งถึงแล้ว", booking_already_paid: "งานนี้บันทึกการจ่ายค่าขนส่งแล้ว",
    insufficient_balance: "ยอดเงินในบัญชี AgroLink ไม่พอ — โอนนอกระบบแล้วกด \"บันทึกว่าโอนค่าขนส่งนอกระบบแล้ว\"",
    settlement_account_missing: "ยังไม่มีบัญชี AgroLink ของผู้ขาย/ผู้ขนส่ง", booking_not_payable: "งานนี้ยังบันทึกการจ่ายไม่ได้",
    invalid_product_unit_price: "ใส่ราคาสินค้ากลาง (มากกว่า 0)", invalid_transport_unit_price: "ใส่ค่าขนส่งต่อหน่วยให้ครบทุกผู้ซื้อ (0 ได้)",
    transport_prices_required: "ใส่ค่าขนส่งให้ครบทุกผู้ซื้อ", split_pricing_requires_product_and_transport: "รอบนี้เป็นราคากลาง + ค่าขนส่งแยก — ใส่ราคาสินค้าและค่าขนส่ง",
    product_price_only_for_split_pricing: "รอบนี้เป็นราคาส่งถึง — ใส่ราคาส่งถึงรายปลายทาง",
    no_dispute: "ยังไม่มีห้องเจรจา", dispute_resolved: "ข้อพิพาทยุติแล้ว", dispute_escalated: "ส่งทีมงานชี้ขาดแล้ว — เสนอข้อตกลงใหม่ไม่ได้",
    invalid_unit_price: "ราคาไม่ถูกต้อง (ไม่เกินราคาในใบสั่งซื้อ)", invalid_quantity: "ปริมาณไม่ถูกต้อง", invalid_return_quantity: "ปริมาณคืนไม่ถูกต้อง",
    lab_already_agreed: "ตกลงแล็บแล้ว", proposal_not_open: "ข้อเสนอนี้ปิดแล้ว", cannot_respond_own_proposal: "ตอบข้อเสนอของตนเองไม่ได้",
    message_required: "พิมพ์ข้อความ", no_agreed_lab: "ยังไม่ได้ตกลงแล็บอิสระ", claim_window_closed: "เลย 30 วันหลังตรวจรับแล้ว",
    invalid_claim_amount: "จำนวนเงินเคลมไม่ถูกต้อง", claim_already_open: "มีเคลมที่ยังไม่ปิดอยู่แล้ว", claim_not_open: "เคลมนี้ตอบแล้ว",
    claim_not_escalatable: "ส่งทีมงานได้เมื่อผู้ขายปฏิเสธหรือยอมรับบางส่วน", claim_not_closable: "ยังปิดเคลมนี้ไม่ได้",
    origin_weighing_by_seller: "น้ำหนักต้นทางบันทึกโดยผู้ขาย", destination_weighing_by_buyer: "น้ำหนักปลายทางบันทึกโดยผู้ซื้อ",
    origin_sample_by_seller: "ตัวอย่างต้นทางเก็บโดยผู้ขาย", destination_sample_by_buyer: "ตัวอย่างปลายทางเก็บโดยผู้ซื้อ",
    invalid_net_quantity: "ปริมาณไม่ถูกต้อง", invalid_seal_no: "กรอกเลขซีล (2–60 ตัวอักษร)", seal_no_exists: "เลขซีลนี้บันทึกแล้ว",
    quality_settled: "ตรวจรับแล้ว แก้ไม่ได้", values_required: "กรอกค่าที่วัดอย่างน้อย 1 ค่า", lab_name_required: "กรอกชื่อแล็บ",
    invalid_report_url: "ลิงก์รายงานต้องขึ้นต้นด้วย https://", round_has_no_spec: "รอบนี้ไม่ผูกสเปก — บันทึกเฉพาะน้ำหนัก",
    reason_required: "กรุณาระบุเหตุผล", quality_not_proposed: "ยังไม่มีผลการตรวจรับ", seller_only: "เฉพาะผู้ขาย", buyer_only: "เฉพาะผู้ซื้อ",
    quality_not_awaiting_seller: "อยู่ระหว่างเจรจาแล้ว", cannot_acknowledge_own_sample: "รับทราบตัวอย่างของตนเองไม่ได้",
    sample_already_acknowledged: "รับทราบแล้ว", quality_not_settled: "ยังตรวจรับไม่เสร็จ — วางบิลหลังผลการตรวจรับเป็น \"ตรวจรับแล้ว\"",
    quality_inspection_required: "รอบนี้ต้องตรวจรับคุณภาพ/น้ำหนักก่อนวางบิล",
    invalid_bank_ref: "กรอกเลขอ้างอิงการโอน", invalid_paid_on: "วันที่โอนต้องไม่ใช่วันในอนาคต",
    invalid_evidence_url: "ลิงก์หลักฐานต้องขึ้นต้นด้วย https://", charge_not_due: "รายการนี้แจ้งโอนแล้วหรือปิดแล้ว",
    auction_not_started: "ยังไม่ถึงเวลาเริ่มรับราคา",
    auction_closed: "ประกาศนี้ปิดรับแล้ว",
    not_transport_member: "บัญชีของท่านยังไม่เป็นสมาชิกผู้ให้บริการขนส่งที่ยืนยันแล้ว",
    price_required_for_every_destination: "ต้องเสนอค่าขนส่งให้ครบทุกปลายทาง",
    invalid_origin_province: "กรอกจังหวัดต้นทาง",
    invalid_price_line: "ค่าขนส่งต้องมากกว่า 0",
    transport_already_booked: "เรียกใช้ผู้ขนส่งสำหรับรอบนี้แล้ว",
    offer_id_required: "ยังไม่ได้เลือกผู้ขนส่ง — เลือกจากข้อเสนอขนส่งก่อน",
    transport_offer_not_found: "ข้อเสนอขนส่งนี้ถูกถอนแล้ว",
    carrier_no_longer_member: "ผู้ขนส่งรายนี้ไม่ได้เป็นสมาชิกแล้ว — เลือกรายอื่น",
    invalid_status_transition: "สถานะงานเปลี่ยนไปแล้ว — โหลดหน้าใหม่",
    delivery_note_not_dispatchable: "ใบส่งสินค้านี้ส่งออกไปแล้ว",
    transport_booking_not_cancellable: "ยกเลิกไม่ได้แล้ว (ผู้ขนส่งออกเดินทางแล้ว)",
    cannot_select_own_offer: "เลือกข้อเสนอของตนเองไม่ได้",
    price_required_for_every_buyer: "ต้องใส่ราคาส่งถึงให้ครบทุกผู้ซื้อ",
    invalid_destination_price: "ราคาส่งถึงต้องมากกว่า 0",
    auction_not_open: "การประมูลนี้ปิดรับราคาแล้ว",
    bid_not_competitive: "ต้นทุนรวมที่เสนอต้องต่ำกว่าข้อเสนอต่ำสุดปัจจุบัน",
    kyb_not_verified: "องค์กรของท่านยังไม่ผ่านการยืนยัน KYB",
    approval_closed: "ช่วงอนุมัติปิดแล้ว",
    already_decided: "ท่านตัดสินใจรายการนี้ไปแล้ว",
    reason_required: "กรุณาระบุเหตุผล",
    delivery_note_already_booked: "ใบส่งสินค้านี้เรียกใช้ผู้ขนส่งไปแล้ว",
    delivery_note_already_dispatched: "ใบส่งสินค้านี้ส่งออกไปแล้ว",
    delivery_note_booked_with_carrier: "ใบนี้อยู่ในงานของผู้ขนส่งแล้ว — ผู้ขนส่งเป็นผู้บันทึกออกเดินทาง",
    invalid_driver_phone: "เบอร์โทรคนขับไม่ถูกต้อง (9–12 หลัก)",
    invalid_eta: "เวลาถึงโดยประมาณไม่ถูกต้อง",
    booking_managed_by_trips: "งานนี้มีแผนเที่ยวรถแล้ว — บันทึกออกเดินทาง/ส่งมอบที่เที่ยวรถแต่ละเที่ยว",
    nothing_to_book: "ไม่มีใบส่งสินค้าที่รอเรียกใช้ผู้ขนส่ง",
  };
  const errText = (err) => {
    const b = err && err.body;
    if (b && b.error === "price_required_for_every_destination" && b.missing && b.missing.length) return `${ERR[b.error]} (ขาด: ${b.missing.join(", ")})`;
    if (b && b.error === "transport_commitment_not_met") {
      return `ต้องเรียกใช้ผู้ขนส่งที่ตกลงไว้ไม่น้อยกว่า ${qty(b.required_qty)} (80% ของ ${qty(b.total_qty)}) ก่อน — ตอนนี้ ${qty(b.committed_qty)}${b.this_qty ? ` + รายการที่เลือก ${qty(b.this_qty)}` : ""} · ส่วนที่เหลือจึงหารถเที่ยวเปล่า/ส่งเองได้`;
    }
    const code = (b && b.error) || (err && err.message);
    return ERR[code] || (b && b.detail) || code || "เกิดข้อผิดพลาด";
  };

  const DN_STATUS = {
    issued: ["รอส่งของ", "status-pending"],
    dispatched: ["กำลังจัดส่ง", "status-active"],
    delivered: ["ผู้ซื้อรับของแล้ว", "status-approved"],
    cancelled: ["ยกเลิก", "status-declined"],
  };
  const BK_STATUS = {
    requested: ["รอผู้ขนส่งตอบรับ", "status-pending"],
    accepted: ["ผู้ขนส่งรับงานแล้ว", "status-active"],
    declined: ["ผู้ขนส่งปฏิเสธ", "status-declined"],
    in_transit: ["กำลังขนส่ง", "status-active"],
    delivered: ["ขนส่งเสร็จแล้ว", "status-approved"],
    cancelled: ["ยกเลิก", "status-declined"],
  };
  const badge = (map, s) => { const [l, c] = map[s] || [s, "status-pending"]; return `<span class="badge ${c}">${esc(l)}</span>`; };
  const table = (head, rows) => `
    <div style="overflow-x:auto; margin-top:6px;">
      <table style="width:100%; border-collapse:collapse; font-size:13px;">
        <thead><tr>${head.map((h) => `<th style="text-align:left; padding:6px; border-bottom:1px solid var(--gray-300); white-space:nowrap;">${h}</th>`).join("")}</tr></thead>
        <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td style="padding:6px; border-bottom:1px solid var(--gray-200); vertical-align:top;">${c}</td>`).join("")}</tr>`).join("")}</tbody>
      </table>
    </div>`;

  // ------------------------------------------------------------ สถานะการจัดส่ง (ผู้ขาย/ผู้ซื้อ)
  const STOP_TH = { pending: "รอส่ง", arrived: "รถถึงแล้ว", delivered: "ส่งมอบแล้ว", failed: "ส่งไม่สำเร็จ" };
  const TRIP_TH = { planned: "วางแผนแล้ว", loading: "กำลังขึ้นของ", in_transit: "กำลังเดินทาง", completed: "จบเที่ยว" };
  const WHEEL_TH = { motorcycle: "มอเตอร์ไซค์", car: "รถเก๋ง", suv: "SUV/MPV", pickup: "รถกระบะ", "6w": "รถ 6 ล้อ", "10w": "รถ 10 ล้อ", trailer: "รถพ่วง" };
  /** เที่ยวรถของใบส่งสินค้า (แผนของผู้ขนส่ง) หรือข้อมูลรถที่ผู้ขายบันทึกตอนส่งเอง — คืน HTML */
  function trackingHtml(n) {
    if (!n) return "";
    const lines = (n.shipments || []).map((x) => {
      const v = x.vehicle_snapshot || {};
      const d = x.driver_snapshot || {};
      const state = x.stop_status === "pending" ? (TRIP_TH[x.trip_status] || x.trip_status) : STOP_TH[x.stop_status];
      const when = x.stop_status === "delivered" ? `ส่งมอบ ${dt(x.delivered_at)}${x.received_by ? ` · ผู้รับ ${esc(x.received_by)}` : ""}${Number(x.delivered_qty) !== Number(x.quantity) ? ` · ส่งจริง ${qty(x.delivered_qty)}` : ""}`
        : x.stop_status === "failed" ? esc(x.note || "")
          : x.stop_status === "arrived" ? `ถึง ${dt(x.arrived_at)}` : `ถึงโดยประมาณ ${dt(x.planned_arrival_at)}`;
      return `<div class="detail-line">🚛 ${esc(x.trip_no)} · <strong>${esc(state)}</strong> · ${qty(x.quantity)} ${esc(n.quantity_unit || "")} · ${when}
        <br><span class="muted">รถ ${esc(v.license_plate || "")} ${esc(v.plate_province || "")}${v.wheel_class ? ` (${esc(WHEEL_TH[v.wheel_class] || v.wheel_class)})` : ""} · คนขับ ${esc(d.full_name || "")} โทร ${esc(d.phone || "")} · ${esc(x.carrier_name || "")}</span>${x.trip_id && window.AgroLinkWorkFile ? ` <button type="button" class="btn btn-ghost btn-sm" style="width:auto;" data-gb-file="${esc(x.trip_id)}">📁 หลักฐานส่งสินค้า</button>` : ""}</div>`;
    });
    if (n.dispatch_vehicle_plate || n.dispatch_driver_name || n.dispatch_eta) {
      lines.push(`<div class="detail-line">🚚 ผู้ขายส่งเอง${n.dispatch_eta ? ` · ถึงโดยประมาณ ${dt(n.dispatch_eta)}` : ""}
        <br><span class="muted">${n.dispatch_vehicle_plate ? `รถ ${esc(n.dispatch_vehicle_plate)}` : ""}${n.dispatch_driver_name ? ` · คนขับ ${esc(n.dispatch_driver_name)}` : ""}${n.dispatch_driver_phone ? ` โทร ${esc(n.dispatch_driver_phone)}` : ""}</span></div>`);
    }
    return lines.join("");
  }
  const noteById = (id) => cache.notes.find((x) => x.delivery_note_id === id) || null;

  // ------------------------------------------------------------ ประกาศ (ผู้ขาย)
  function announcementHtml(a) {
    const unit = esc(a.target_unit || "หน่วย");
    const showFair = a.buyers.some((b) => b.fairness !== undefined);
    const fairCell = (f) => (!f || !f.n ? '<span class="muted">ยังไม่มีข้อมูล</span>' : `<span class="badge ${f.score >= 80 ? "status-approved" : (f.score >= 60 ? "status-pending" : "status-declined")}">${esc(f.score)}</span> <span class="muted">(${esc(f.n)})</span>`);
    const buyers = table(["ผู้ซื้อ", "ที่อยู่จัดส่ง", "จังหวัด", "ปริมาณ", "เงื่อนไขการรับของ"].concat(showFair ? ["คะแนนความเป็นธรรม"] : []), a.buyers.map((b) => [
      esc(b.org_name), esc(b.delivery_address), esc(b.delivery_province), `${qty(b.quantity)} ${unit}`,
      b.receiving_snapshot ? `<span class="muted">${esc(receivingText(b.receiving_snapshot))}</span>` : '<span class="muted">-</span>',
    ].concat(showFair ? [fairCell(b.fairness)] : [])));
    const canSelect = !a.is_carrier && a.accepting_offers;
    const offers = a.transport_offers.length === 0
      ? `<div class="detail-line muted">ยังไม่มีผู้ให้บริการขนส่งเสนอราคา</div>`
      : table(["ผู้ขนส่ง", "ต้นทาง / รถ", ...a.buyers.map((b) => `ถึง ${esc(b.org_name)}`), "รวม", ""],
        a.transport_offers.map((o) => {
          const lines = new Map(o.lines.map((l) => [l.participant_id, l.price]));
          const chosen = a.my_transport_offer_id === o.offer_id;
          return [
            `<strong>${esc(o.carrier_name)}</strong>${o.note ? `<br><span class="muted">${esc(o.note)}</span>` : ""}`,
            `${esc(o.origin_province)}${o.vehicle_type ? ` · ${esc(o.vehicle_type)}` : ""}${o.available_from ? `<br><span class="muted">พร้อม ${dateOnly(o.available_from)}</span>` : ""}`,
            ...a.buyers.map((b) => (lines.has(b.participant_id) ? `${money(lines.get(b.participant_id))}` : "-")),
            `<strong>${money(o.total_price)}</strong>`,
            canSelect
              ? (chosen
                ? `<span class="badge status-approved">เลือกไว้</span> <button type="button" class="btn btn-ghost btn-sm" data-gb-select-offer="${esc(a.auction_id)}" data-offer-id="">ยกเลิก</button>`
                : `<button type="button" class="btn btn-ghost btn-sm" data-gb-select-offer="${esc(a.auction_id)}" data-offer-id="${esc(o.offer_id)}">เลือกผู้ขนส่งนี้</button>`)
              : (chosen ? `<span class="badge status-approved">เลือกไว้</span>` : ""),
          ];
        }));
    return `
      <div class="sub-panel" style="margin-top:8px; padding:10px; border:1px solid var(--gray-200); border-radius:8px;">
        <div class="detail-line" style="font-weight:700;">📦 ประมูลรวมออเดอร์ — ${esc(a.price_terms)}</div>
        <div class="detail-line muted">${a.is_scheduled ? `ประกาศล่วงหน้า · เริ่มรับราคา ${dt(a.starts_at)}` : `เปิดรับราคาตั้งแต่ ${dt(a.starts_at)}`} · ปิดรับราคา ${dt(a.closes_at)} (เปิดให้เสนอราคา ${span(a.starts_at, a.closes_at)}) · ต้องเสนอขายครบ ${qty(a.total_quantity)} ${unit}</div>
        ${specHtml(a.spec)}
        ${a.seller_fee_percent != null && !a.is_carrier ? `<div class="detail-line">💳 ค่าธรรมเนียมการขาย AgroLink <strong>${qty(a.seller_fee_percent)}%</strong> ของยอดที่ได้รับเงินจริง — ผู้ขายจ่ายหลังผู้ซื้อชำระ (ไม่แสดงให้ผู้ซื้อเห็น · คิดรวมในราคาที่เสนอเอง)</div>` : ""}
        <div class="detail-line" style="margin-top:6px; font-weight:700;">ผู้ซื้อ ${a.buyers.length} ราย</div>
        ${buyers}
        <div class="detail-line" style="margin-top:10px; font-weight:700;">🚚 ข้อเสนอค่าขนส่งจากผู้ให้บริการขนส่ง (บาท ต่อปลายทาง)</div>
        <div class="detail-line muted">เลือกผู้ขนส่งไว้ล่วงหน้าเพื่อใช้คิดราคาส่งถึง — ถ้าท่านชนะการประมูล ผู้ขนส่งที่เลือกไว้ตอนปิดประมูลถือเป็นผู้ขนส่งที่ตกลงกันไว้:
          ท่านรับประกันเรียกใช้ไม่น้อยกว่า ${qty(a.transport_min_share_percent || 80)}% ของปริมาณที่ประมูลได้ ส่วนที่เหลือหารถเที่ยวเปล่าหรือขนส่งเองได้</div>
        ${offers}
        ${!a.is_carrier && a.accepting_offers && !a.is_scheduled
          ? (a.award_strategy === "multi" ? (a.my_supply_offers ? supplyOffersHtml(a) : "") : bidFormHtml(a)) : ""}
      </div>`;
  }

  /**
   * ผู้ขายหลายราย หลายคลัง (grant_group_buy_multi_seller.sql): ข้อเสนอรายคลัง — กำลังจัดส่ง ขั้นต่ำ
   * และราคาเฉพาะปลายทางที่ส่งได้ (เว้นว่าง = ไม่ส่งปลายทางนั้น) · Mode A = ราคาสินค้าของคลัง + ค่าขนส่งต่อหน่วย
   */
  function supplyOffersHtml(a) {
    const unit = esc(a.target_unit || "หน่วย");
    const key = esc(a.auction_id);
    const split = a.pricing_mode === "split";
    const names = new Map(a.buyers.map((b) => [b.participant_id, `${b.org_name} (จ.${b.delivery_province})`]));
    const mine = a.my_supply_offers || [];
    const list = mine.length ? mine.map((o) => `
      <div class="detail-line" style="margin-top:4px;">🏭 <strong>${esc(o.warehouse_name)}</strong> จ.${esc(o.warehouse_province)} · ส่งได้สูงสุด ${qty(o.capacity_qty)} ${unit}${o.min_qty ? ` · ขั้นต่ำ ${qty(o.min_qty)}` : ""}${split ? ` · ราคาสินค้า ${money(o.product_unit_price)}` : ""}
        <button type="button" class="btn btn-ghost btn-sm" data-gb-supply-edit="${key}" data-offer="${esc(o.offer_id)}">แก้</button>
        <button type="button" class="btn btn-decline btn-sm" data-gb-supply-withdraw="${key}" data-offer="${esc(o.offer_id)}">ถอน</button></div>
      <div class="detail-line muted">${o.lines.map((l) => `${esc(names.get(l.participant_id) || "-")}: ${split ? `ขนส่ง ${money(l.transport_unit_price)} → ` : ""}${money(l.delivered_unit_price)}`).join(" · ")}</div>`).join("")
      : '<div class="detail-line muted">ยังไม่มีข้อเสนอ — เพิ่มได้หลายคลัง</div>';
    return `
      <div style="margin-top:12px; padding-top:10px; border-top:1px solid var(--gray-200);" data-gb-supply-box="${key}">
        <div class="detail-line" style="font-weight:700;">🏭 ข้อเสนอรายคลังของท่าน (ผู้ขายหลายราย)</div>
        <div class="detail-line muted">ระบบรวมข้อเสนอทุกคลังของผู้ขายทุกราย แล้วคำนวณแผนต้นทุนรวมถึงปลายทางต่ำสุด — ผู้ขายรายเดียวต่อปลายทาง
          (แบ่งเฉพาะเมื่อกำลังจัดส่งไม่พอ และแบ่งให้น้อยที่สุด) · ได้รับจัดสรรต่ำกว่าขั้นต่ำของคลัง = ไม่ใช้คลังนั้น · ประมูลแบบปิด แก้/ถอนได้จนหมดเวลา</div>
        ${list}
        <input type="hidden" data-gb-supply-offer-id="${key}" value="">
        <div class="form-grid" style="margin-top:8px; grid-template-columns:repeat(auto-fit,minmax(170px,1fr));">
          <div class="field"><label>ชื่อคลัง</label><input type="text" maxlength="120" data-gb-supply="name" data-key="${key}"></div>
          <div class="field"><label>จังหวัดของคลัง</label><input type="text" maxlength="100" data-gb-supply="province" data-key="${key}"></div>
          <div class="field"><label>ส่งได้สูงสุด (${unit})</label><input type="number" min="0.01" step="0.01" data-gb-supply="capacity" data-key="${key}"></div>
          <div class="field"><label>ขั้นต่ำที่รับ (${unit}, ไม่บังคับ)</label><input type="number" min="0" step="0.01" data-gb-supply="min" data-key="${key}"></div>
          ${split ? `<div class="field"><label>ราคาสินค้าของคลังนี้ (บาท/${unit})</label><input type="number" min="0.01" step="0.01" data-gb-supply="product" data-key="${key}"></div>` : ""}
        </div>
        ${table(["ผู้ซื้อ", "จังหวัด", "ปริมาณ", split ? `ค่าขนส่ง (บาท/${unit}) — ว่าง = ไม่ส่ง` : `ราคาส่งถึง (บาท/${unit}) — ว่าง = ไม่ส่ง`], a.buyers.map((b) => [
          esc(b.org_name), esc(b.delivery_province), `${qty(b.quantity)} ${unit}`,
          `<input type="number" min="0" step="0.01" style="max-width:140px;" data-gb-supply-price="${key}" data-participant="${esc(b.participant_id)}">`,
        ]))}
        <div class="action-row">
          <button type="button" class="btn btn-primary btn-sm" data-gb-supply-submit="${key}">บันทึกข้อเสนอคลังนี้</button>
          <button type="button" class="btn btn-ghost btn-sm" data-gb-supply-reset="${key}">ล้างฟอร์ม (เพิ่มคลังใหม่)</button>
        </div>
      </div>`;
  }

  /** ราคาส่งถึงรายปลายทาง (Mode B): ราคาต่อหน่วยแยกต่อผู้ซื้อ ระบบรวมเป็นต้นทุนรวมถึงปลายทาง */
  function bidFormHtml(a) {
    if (a.pricing_mode === "split") return splitBidFormHtml(a);
    const unit = esc(a.target_unit || "หน่วย");
    const key = esc(a.auction_id);
    return `
      <div style="margin-top:12px; padding-top:10px; border-top:1px solid var(--gray-200);">
        <div class="detail-line" style="font-weight:700;">💰 เสนอราคาส่งถึงผู้ซื้อแต่ละราย (บาท/${unit})</div>
        <div class="detail-line muted">ใส่ราคาเดียวกันทุกปลายทาง หรือแยกตามระยะทางก็ได้ · ระบบจัดอันดับจากต้นทุนรวมถึงปลายทาง${a.bid_visibility === "sealed" ? " · ประมูลแบบปิด ไม่มีใครเห็นราคาจนปิดตลาด เสนอใหม่ได้จนหมดเวลา" : ""}</div>
        <div class="action-row" style="display:flex; gap:8px; align-items:center;">
          <input type="number" min="0.01" step="0.01" placeholder="ราคาเดียวทุกปลายทาง" data-gb-fill-all="${key}" style="max-width:200px;" />
        </div>
        ${table(["ผู้ซื้อ", "จังหวัด", "ปริมาณ", `ราคาส่งถึง (บาท/${unit})`, "รวม (บาท)"], a.buyers.map((b) => [
          esc(b.org_name), esc(b.delivery_province), `${qty(b.quantity)} ${unit}`,
          `<input type="number" min="0.01" step="0.01" style="max-width:140px;" data-gb-bid-price="${key}" data-participant="${esc(b.participant_id)}" data-qty="${esc(b.quantity)}">`,
          `<span data-gb-bid-line="${key}" data-participant="${esc(b.participant_id)}">-</span>`,
        ]))}
        <div class="detail-line" style="margin-top:6px;" data-gb-bid-total="${key}">ต้นทุนรวมถึงปลายทาง: -</div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-gb-submit-bid="${key}">ส่งราคาเสนอ</button></div>
      </div>`;
  }

  /**
   * Mode A ราคากลาง + ค่าขนส่งแยก: ราคาสินค้าราคาเดียวทุกผู้ซื้อ + ค่าขนส่งต่อหน่วยรายปลายทาง (0 ได้)
   * ช่วยกรอก: ค่าขนส่งจากข้อเสนอผู้ขนส่งที่เลือกไว้ (บาทต่อปลายทาง ÷ ปริมาณ)
   */
  function splitBidFormHtml(a) {
    const unit = esc(a.target_unit || "หน่วย");
    const key = esc(a.auction_id);
    const chosen = (a.transport_offers || []).find((o) => o.offer_id === a.my_transport_offer_id);
    const quote = new Map(chosen ? chosen.lines.map((l) => [l.participant_id, Number(l.price)]) : []);
    return `
      <div style="margin-top:12px; padding-top:10px; border-top:1px solid var(--gray-200);">
        <div class="detail-line" style="font-weight:700;">💰 เสนอราคา — ราคากลาง + ค่าขนส่งแยก (Mode A)</div>
        <div class="detail-line muted">ราคาสินค้าราคาเดียวทุกผู้ซื้อ (ไม่รวมค่าขนส่ง) + ค่าขนส่งต่อหน่วยแยกตามปลายทาง · ใส่ 0 ได้ถ้าไม่คิดค่าขนส่ง ·
          ผู้ซื้อเห็นสองรายการแยกกัน การหักราคาตามผลตรวจคุณภาพคิดจากราคาสินค้าเท่านั้น · ระบบจัดอันดับจากต้นทุนรวมถึงปลายทาง${a.bid_visibility === "sealed" ? " · ประมูลแบบปิด เสนอใหม่ได้จนหมดเวลา" : ""}</div>
        <div class="action-row" style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          <label style="font-weight:600;">ราคาสินค้ากลาง (บาท/${unit})</label>
          <input type="number" min="0.01" step="0.01" data-gb-product-price="${key}" style="max-width:180px;" />
          ${chosen ? `<button type="button" class="btn btn-ghost btn-sm" data-gb-fill-quote="${key}">ใส่ค่าขนส่งตามผู้ขนส่งที่เลือก (${esc(chosen.carrier_name)})</button>` : ""}
        </div>
        ${table(["ผู้ซื้อ", "จังหวัด", "ปริมาณ", `ค่าขนส่ง (บาท/${unit})`, "ส่งถึง (บาท/หน่วย)", "รวม (บาท)"], a.buyers.map((b) => {
          const q = quote.get(b.participant_id);
          const perUnit = q && Number(b.quantity) > 0 ? Math.ceil((q / Number(b.quantity)) * 100) / 100 : null;
          return [
            esc(b.org_name), esc(b.delivery_province), `${qty(b.quantity)} ${unit}`,
            `<input type="number" min="0" step="0.01" style="max-width:120px;" data-gb-bid-transport="${key}" data-participant="${esc(b.participant_id)}" data-qty="${esc(b.quantity)}"${perUnit !== null ? ` data-quote="${perUnit}"` : ""}>${perUnit !== null ? `<br><span class="muted">ผู้ขนส่ง ≈ ${money(perUnit)}</span>` : ""}`,
            `<span data-gb-bid-unit="${key}" data-participant="${esc(b.participant_id)}">-</span>`,
            `<span data-gb-bid-line="${key}" data-participant="${esc(b.participant_id)}">-</span>`,
          ];
        }))}
        <div class="detail-line" style="margin-top:6px;" data-gb-bid-total="${key}">ต้นทุนรวมถึงปลายทาง: -</div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-gb-submit-split-bid="${key}">ส่งราคาเสนอ</button></div>
      </div>`;
  }

  function refreshSplitTotals(container, key) {
    const product = Number((container.querySelector(`[data-gb-product-price="${CSS.escape(key)}"]`) || {}).value);
    let goods = 0;
    let freight = 0;
    let q = 0;
    let complete = product > 0;
    container.querySelectorAll(`[data-gb-bid-transport="${CSS.escape(key)}"]`).forEach((i) => {
      const t = i.value === "" ? NaN : Number(i.value);
      const qn = Number(i.dataset.qty);
      const p = i.dataset.participant;
      const unitEl = container.querySelector(`[data-gb-bid-unit="${CSS.escape(key)}"][data-participant="${CSS.escape(p)}"]`);
      const lineEl = container.querySelector(`[data-gb-bid-line="${CSS.escape(key)}"][data-participant="${CSS.escape(p)}"]`);
      if (product > 0 && t >= 0) {
        const g = Math.round(qn * product * 100) / 100;
        const f = Math.round(qn * t * 100) / 100;
        goods += g; freight += f; q += qn;
        if (unitEl) unitEl.textContent = money(product + t);
        if (lineEl) lineEl.textContent = `${money(g + f)} (ขนส่ง ${money(f)})`;
      } else {
        complete = false;
        if (unitEl) unitEl.textContent = "-";
        if (lineEl) lineEl.textContent = "-";
      }
    });
    const el = container.querySelector(`[data-gb-bid-total="${CSS.escape(key)}"]`);
    if (el) {
      el.textContent = complete && q
        ? `ต้นทุนรวมถึงปลายทาง ${money(goods + freight)} บาท (สินค้า ${money(goods)} + ค่าขนส่ง ${money(freight)}) · เฉลี่ย ${money((goods + freight) / q)} บาท/หน่วย`
        : "ต้นทุนรวมถึงปลายทาง: ใส่ราคาสินค้าและค่าขนส่งให้ครบทุกผู้ซื้อ (0 ได้)";
    }
  }

  function refreshBidTotals(container, key) {
    let total = 0;
    let q = 0;
    let complete = true;
    container.querySelectorAll(`[data-gb-bid-price="${CSS.escape(key)}"]`).forEach((i) => {
      const price = Number(i.value);
      const line = container.querySelector(`[data-gb-bid-line="${CSS.escape(key)}"][data-participant="${CSS.escape(i.dataset.participant)}"]`);
      if (price > 0) {
        total += price * Number(i.dataset.qty);
        q += Number(i.dataset.qty);
        if (line) line.textContent = money(price * Number(i.dataset.qty));
      } else {
        complete = false;
        if (line) line.textContent = "-";
      }
    });
    const el = container.querySelector(`[data-gb-bid-total="${CSS.escape(key)}"]`);
    if (el) el.textContent = complete && q ? `ต้นทุนรวมถึงปลายทาง ${money(total)} บาท · เฉลี่ย ${money(total / q)} บาท/หน่วย` : "ต้นทุนรวมถึงปลายทาง: ใส่ราคาให้ครบทุกผู้ซื้อ";
  }

  // ------------------------------------------------------------ ผลประมูล: ใบแจ้งต้นทุน อนุมัติ ยืนยันกลุ่ม
  const AWARD_STATUS = {
    pending_approval: ["รอผู้ซื้ออนุมัติ", "status-pending"],
    seller_reconfirm: ["รอผู้ขายยืนยันปริมาณที่เหลือ", "status-pending"],
    ready: ["พร้อมให้หัวขบวนยืนยันแผนกลุ่ม", "status-active"],
    confirmed: ["ยืนยันแผนแล้ว — ออกเอกสารแล้ว", "status-approved"],
    cancelled: ["ยกเลิก", "status-declined"],
  };
  const LINE_DECISION = {
    pending: ["รออนุมัติ", "status-pending"],
    approved: ["อนุมัติแล้ว", "status-approved"],
    declined: ["ไม่อนุมัติ", "status-declined"],
    expired: ["ไม่ตอบภายในเวลา", "status-declined"],
  };
  const cacheAwards = {};

  const SELLER_STATUS = {
    awaiting: ["รอผู้ซื้ออนุมัติ", "status-pending"], pending: ["รอผู้ขายยืนยันปริมาณที่เหลือ", "status-pending"],
    accepted: ["ยืนยันแล้ว", "status-approved"], declined: ["ไม่ยืนยัน", "status-declined"], dropped: ["ไม่มีผู้ซื้ออนุมัติ", "status-declined"],
  };
  const LINE_DECISION_X = { ...LINE_DECISION, seller_declined: ["ผู้ขายไม่ยืนยัน", "status-declined"] };

  /** ผลจัดสรรผู้ขายหลายราย — ผู้ซื้อเห็นของตน + ราคาเฉลี่ย · ผู้ขายเห็นส่วนของตน · หัวขบวนเห็นแผนเทียบทางเลือก */
  function awardMultiHtml(aw) {
    const unit = esc(aw.target_unit || "หน่วย");
    const id = esc(aw.group_buy_id);
    const fairOf = new Map((aw.sellers || []).map((s) => [s.seller_org_id, s.fairness]));
    const where = (l) => `${esc(l.line_seller_name || "-")} · ${esc(l.warehouse_name || "")} จ.${esc(l.warehouse_province || "")}${l.split ? " (แบ่งส่ง)" : ""}`;
    const pp = aw.public_plan || {};
    const parts = [`
      <div class="detail-line" style="font-weight:700; margin-top:6px;">🧾 ผลจัดสรร — ผู้ขายหลายราย ${badge(AWARD_STATUS, aw.status)}</div>
      ${aw.status === "pending_approval" ? `<div class="detail-line muted">อนุมัติได้ถึง ${dt(aw.approval_deadline)} · ไม่ตอบภายในเวลาถือว่าไม่อนุมัติ</div>` : ""}
      ${aw.cancelled_reason ? `<div class="detail-line muted">เหตุผล: ${esc(aw.cancelled_reason)}</div>` : ""}
      ${pp.avg_landed_price ? `<div class="detail-line muted">ราคาเฉลี่ยของรอบ (ถึงปลายทาง) ${money(pp.avg_landed_price)} บาท/${unit}${pp.avg_product_price ? ` · ราคาสินค้าเฉลี่ย ${money(pp.avg_product_price)}` : ""} · ผู้ขาย ${esc(pp.sellers_count || "-")} ราย</div>` : ""}`];
    const mine = aw.my_lines || [];
    if (mine.length) {
      parts.push(mine.map((l) => `
        <div class="detail-line">ต้นทุนของท่าน: ${costText(l, unit)} ${badge(LINE_DECISION_X, l.decision)}</div>
        <div class="detail-line muted">ผู้ขาย: ${where(l)}${fairOf.get(l.line_seller_org_id) ? ` · ${fairText(fairOf.get(l.line_seller_org_id), "")}` : ""}</div>`).join(""));
      parts.push(`
        <div class="action-row">
          <button type="button" class="btn btn-ghost btn-sm" data-gb-print-statement="${id}">พิมพ์ใบแจ้งต้นทุน</button>
          ${aw.status === "pending_approval" && mine.some((l) => l.decision === "pending") ? `
            <button type="button" class="btn btn-approve btn-sm" data-gb-award-approve="${id}">อนุมัติต้นทุนนี้</button>
            <button type="button" class="btn btn-decline btn-sm" data-gb-award-decline="${id}">ไม่อนุมัติ</button>` : ""}
        </div>`);
    }
    const ms = aw.my_seller;
    if (aw.is_seller && ms) {
      parts.push(`
        <div class="detail-line">ส่วนของท่าน (${esc(ms.seller_name)}): จัดสรร ${qty(ms.allocated_qty)} ${unit} = ${money(ms.allocated_amount)} บาท · ผู้ซื้ออนุมัติ ${qty(ms.approved_qty)} ${unit} ${badge(SELLER_STATUS, ms.status)}${ms.committed_carrier_name ? ` · ผู้ขนส่งที่ตกลงไว้: ${esc(ms.committed_carrier_name)}` : ""}</div>
        ${aw.seller_fee_percent ? `<div class="detail-line muted">💳 ค่าธรรมเนียมการขาย ${qty(aw.seller_fee_percent)}% ของยอดที่ได้รับเงิน</div>` : ""}
        ${table(["ผู้ซื้อ", "คลัง", "ปริมาณ", "ราคา", "ยอด (บาท)", "สถานะ"], aw.lines.filter((l) => l.line_seller_org_id === ms.seller_org_id).map((l) => [
          `${esc(l.buyer_name)}<br><span class="muted">จ.${esc(l.delivery_province)}</span>`, esc(l.warehouse_name || "-"), `${qty(l.quantity)} ${unit}`,
          l.product_unit_price != null ? `${money(l.product_unit_price)} + ${money(l.transport_unit_price)}` : money(l.delivered_unit_price),
          money(l.amount), badge(LINE_DECISION_X, l.decision),
        ]))}
        ${aw.status === "seller_reconfirm" && ms.status === "pending" ? `
          <div class="detail-line">ผู้ซื้อบางรายไม่อนุมัติ — ปริมาณของท่านเหลือ ${qty(ms.approved_qty)} ${unit} ยังขายตามราคาเดิมหรือไม่?</div>
          <div class="action-row">
            <button type="button" class="btn btn-approve btn-sm" data-gb-seller-accept="${id}">ยืนยันขายตามปริมาณที่เหลือ</button>
            <button type="button" class="btn btn-decline btn-sm" data-gb-seller-decline="${id}">ไม่ขาย (เฉพาะส่วนของท่าน)</button>
          </div>` : ""}`);
    }
    if (aw.is_lead && aw.plan) {
      const p = aw.plan;
      const alt = p.alternatives && p.alternatives.best_single_seller;
      parts.push(`
        <div class="sub-panel" style="margin-top:8px; padding:10px; border:1px solid var(--gray-200); border-radius:8px;">
          <div class="detail-line" style="font-weight:700;">📊 แผนจัดซื้อที่ระบบคำนวณ — ต้นทุนรวมถึงปลายทาง ${money(p.total_cost)} บาท (${qty(p.total_qty)} ${unit} · เฉลี่ย ${money(p.avg_landed_price)})</div>
          <div class="detail-line muted">ข้อเสนอ ${esc(p.offers_count)} คลัง · ใช้ผู้ขาย ${esc(p.sellers_count)} ราย${p.split_destinations ? ` · แบ่งส่ง ${esc(p.split_destinations)} ปลายทาง` : ""}</div>
          <div class="detail-line">${alt ? `เทียบผู้ขายรายเดียวที่ดีที่สุด (${esc(alt.seller_name)}): ${money(alt.total_cost)} บาท${alt.extra_cost != null ? ` — แผนนี้ประหยัดกว่า <strong>${money(alt.extra_cost)} บาท</strong>` : ""}` : "ไม่มีผู้ขายรายเดียวที่ส่งได้ครบทุกปลายทาง"}</div>
          ${p.baseline ? `<div class="detail-line">เทียบราคาที่สหกรณ์เคยซื้อเอง (${qty(p.baseline.covered_qty)} ${unit} ที่แจ้งราคาเดิม): ${money(p.baseline.baseline_cost)} → ${money(p.baseline.plan_cost)} บาท ประหยัด <strong>${money(p.baseline.savings)} บาท (${qty(p.baseline.savings_percent)}%)</strong></div>` : '<div class="detail-line muted">ยังไม่มีสหกรณ์แจ้งราคาที่เคยซื้อเอง — แจ้งตอนเข้าร่วมรอบเพื่อวัดผลประหยัด</div>'}
          ${(p.shortfall || []).length ? `<div class="detail-line" style="color:#b42318;">⚠️ ปริมาณที่ไม่มีผู้ขายรับ: ${p.shortfall.map((x) => `${esc(x.buyer_name)} ${qty(x.qty)} ${unit}`).join(" · ")}</div>` : ""}
          ${(p.excluded_offers || []).length ? `<div class="detail-line muted">ไม่ใช้คลัง (ได้ต่ำกว่าขั้นต่ำ): ${p.excluded_offers.map((x) => `${esc(x.seller_name)} ${esc(x.warehouse_name)}`).join(" · ")}</div>` : ""}
        </div>
        ${table(["ผู้ขาย", "จัดสรร", "ผู้ซื้ออนุมัติ", "สถานะ", "ผู้ขนส่งที่ตกลงไว้"], (aw.sellers || []).map((s) => [
          `${esc(s.seller_name)}${s.fairness ? `<br><span class="muted">${fairText(s.fairness, "")}</span>` : ""}`, `${qty(s.allocated_qty)} ${unit}<br><span class="muted">${money(s.allocated_amount)} บาท</span>`,
          `${qty(s.approved_qty)} ${unit}`, badge(SELLER_STATUS, s.status), esc(s.committed_carrier_name || "-"),
        ]))}
        ${table(["ผู้ซื้อ", "ผู้ขาย / คลัง", "ปริมาณ", "ราคา", "ยอด (บาท)", "สถานะ"], aw.lines.map((l) => [
          `${esc(l.buyer_name)}<br><span class="muted">จ.${esc(l.delivery_province)}</span>`, where(l), `${qty(l.quantity)} ${unit}`,
          l.product_unit_price != null ? `${money(l.product_unit_price)} + ${money(l.transport_unit_price)}` : money(l.delivered_unit_price),
          money(l.amount), `${badge(LINE_DECISION_X, l.decision)}${l.decision_note ? `<br><span class="muted">${esc(l.decision_note)}</span>` : ""}`,
        ]))}
        ${aw.status === "ready" ? `
          <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-gb-award-confirm="${id}">ยืนยันแผนกลุ่ม — ออกใบสั่งซื้อและใบส่งสินค้ารายคู่ผู้ซื้อ-ผู้ขาย</button></div>` : ""}`);
    }
    return parts.join("");
  }

  function awardHtml(aw) {
    cacheAwards[aw.group_buy_id] = aw;
    if (aw.strategy === "multi") return awardMultiHtml(aw);
    const unit = esc(aw.target_unit || "หน่วย");
    const id = esc(aw.group_buy_id);
    const mine = aw.my_line;
    const parts = [`
      <div class="detail-line" style="font-weight:700; margin-top:6px;">🧾 ผลประมูล — ผู้ขาย ${esc(aw.seller_name)} ${badge(AWARD_STATUS, aw.status)}</div>
      ${aw.status === "pending_approval" ? `<div class="detail-line muted">อนุมัติได้ถึง ${dt(aw.approval_deadline)} · ไม่ตอบภายในเวลาถือว่าไม่อนุมัติ</div>` : ""}
      ${aw.cancelled_reason ? `<div class="detail-line muted">เหตุผล: ${esc(aw.cancelled_reason)}</div>` : ""}
      ${!aw.is_seller && aw.seller_fairness ? `<div class="detail-line">${fairText(aw.seller_fairness, "ของผู้ขาย")}</div>` : ""}
      ${aw.is_seller && aw.seller_fee_percent ? `<div class="detail-line muted">💳 ค่าธรรมเนียมการขาย ${qty(aw.seller_fee_percent)}% ของยอดที่ได้รับเงิน — ระบบแจ้งยอดเมื่อผู้ซื้อแต่ละรายชำระ</div>` : ""}`];
    if (mine) {
      parts.push(`
        <div class="detail-line">ต้นทุนของท่าน: ${costText(mine, unit)} ${badge(LINE_DECISION, mine.decision)}</div>
        <div class="action-row">
          <button type="button" class="btn btn-ghost btn-sm" data-gb-print-statement="${id}">พิมพ์ใบแจ้งต้นทุน</button>
          ${aw.status === "pending_approval" && mine.decision === "pending" ? `
            <button type="button" class="btn btn-approve btn-sm" data-gb-award-approve="${id}">อนุมัติต้นทุนนี้</button>
            <button type="button" class="btn btn-decline btn-sm" data-gb-award-decline="${id}">ไม่อนุมัติ</button>` : ""}
        </div>`);
    }
    if (aw.is_lead || aw.is_seller) {
      parts.push(`
        <div class="detail-line muted">อนุมัติแล้ว ${aw.summary.approved}/${aw.summary.buyers} ราย · ${qty(aw.summary.approved_quantity)}/${qty(aw.summary.total_quantity)} ${unit}${aw.committed_carrier_name ? ` · ผู้ขนส่งที่ตกลงไว้: ${esc(aw.committed_carrier_name)}` : ""}</div>
        ${table(["ผู้ซื้อ", "ปริมาณ", aw.pricing_mode === "split" ? "สินค้า + ขนส่ง (บาท/หน่วย)" : "ราคาส่งถึง", "ยอด (บาท)", "สถานะ"], aw.lines.map((l) => [
          `${esc(l.buyer_name)}<br><span class="muted">จ.${esc(l.delivery_province)}</span>`, `${qty(l.quantity)} ${unit}`,
          l.product_unit_price != null ? `${money(l.product_unit_price)} + ${money(l.transport_unit_price)}` : money(l.delivered_unit_price),
          l.transport_amount != null ? `${money(l.amount)}<br><span class="muted">ขนส่ง ${money(l.transport_amount)}</span>` : money(l.amount),
          `${badge(LINE_DECISION, l.decision)}${l.decision_note ? `<br><span class="muted">${esc(l.decision_note)}</span>` : ""}`,
        ]))}`);
    }
    if (aw.is_seller && aw.status === "seller_reconfirm") {
      parts.push(`
        <div class="detail-line">มีผู้ซื้อไม่อนุมัติ — ปริมาณเหลือ ${qty(aw.summary.approved_quantity)} ${unit} ท่านยังขายตามราคาเดิมหรือไม่?</div>
        <div class="action-row">
          <button type="button" class="btn btn-approve btn-sm" data-gb-seller-accept="${id}">ยืนยันขายตามปริมาณที่เหลือ</button>
          <button type="button" class="btn btn-decline btn-sm" data-gb-seller-decline="${id}">ไม่ขาย (ยกเลิกผลประมูล)</button>
        </div>`);
    }
    if (aw.is_lead && aw.status === "ready") {
      parts.push(`
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-gb-award-confirm="${id}">ยืนยันแผนกลุ่ม — ออกใบสั่งซื้อและใบส่งสินค้า</button></div>
        <p style="font-size:12px; color:var(--gray-500); margin:4px 0 0;">ระบบออกสัญญา ใบสั่งซื้อ และใบส่งสินค้าให้ผู้ซื้อที่อนุมัติแต่ละราย ตามราคาส่งถึงของแต่ละราย</p>`);
    }
    return parts.join("");
  }

  /** ต้นทุนรายผู้ซื้อ: Mode A แยกสินค้า + ค่าขนส่ง · Mode B ราคาส่งถึง */
  function costText(l, unit) {
    if (l.product_unit_price != null) {
      const goods = Number(l.amount) - Number(l.transport_amount);
      return `สินค้า ${qty(l.quantity)} ${unit} × ${money(l.product_unit_price)} = ${money(goods)} + ค่าขนส่งถึง จ.${esc(l.delivery_province)} ${qty(l.quantity)} × ${money(l.transport_unit_price)} = ${money(l.transport_amount)} · รวม <strong>${money(l.amount)} บาท</strong>`;
    }
    return `${qty(l.quantity)} ${unit} × ${money(l.delivered_unit_price)} = <strong>${money(l.amount)} บาท</strong> (ราคาส่งถึง ${esc(l.delivery_province)})`;
  }

  function awardsSellerHtml(list) {
    const open = (list || []).filter((aw) => aw.status !== "confirmed");
    if (!open.length) return `<div class="empty-state">ไม่มีผลประมูลที่รอดำเนินการ</div>`;
    return open.map((aw) => `<div class="item-card" style="grid-column:1/-1;"><div class="row"><span class="title">${esc(aw.product_description)}</span></div>${awardHtml(aw)}</div>`).join("");
  }

  // ------------------------------------------------------------ ค่าธรรมเนียมการขาย (ผู้ขาย)
  const FEE_STATUS = { due: ["รอชำระ", "status-pending"], reported: ["แจ้งโอนแล้ว รอทีมงานตรวจ", "status-pending"], paid: ["ชำระแล้ว", "status-approved"], waived: ["ยกเว้น", "status-declined"] };
  function sellerFeesHtml(data) { return feesHtml(data, "seller"); }

  // ------------------------------------------------------------ ค่าสมาชิกผู้ขนส่ง (grant_carrier_membership.sql)
  const MP_STATUS = { reported: ["แจ้งโอนแล้ว รอทีมงานตรวจ", "status-pending"], confirmed: ["ยืนยันแล้ว", "status-approved"], rejected: ["ไม่พบยอด", "status-declined"] };
  const MP_WHEEL_TH = { motorcycle: "มอเตอร์ไซค์", car: "รถเก๋ง", suv: "SUV/MPV", pickup: "ปิกอัพ", "6w": "6 ล้อ", "10w": "10 ล้อ", trailer: "รถพ่วง" };
  /** ค่าสมาชิกรายคัน แยกประเภทรถ — เลือกรถ + แผน + งวด ระบบคำนวณยอดให้ */
  function carrierMembershipHtml(d) {
    if (!d) return "";
    const rates = d.rates || {};
    const pending = (d.payments || []).some((p) => p.status === "reported");
    const rateText = Object.keys(MP_WHEEL_TH).map((k) => {
      const r = rates[k] || {};
      const say1 = (x) => (!(x.monthly > 0) && !(x.yearly > 0) && !(d.entry_required && x.entry > 0) ? "ฟรี" : [d.entry_required && x.entry > 0 ? `แรกเข้า ${money(x.entry)}` : "", x.monthly > 0 ? `${money(x.monthly)}/เดือน` : "", x.yearly > 0 ? `${money(x.yearly)}/ปี` : ""].filter(Boolean).join(" · "));
      const g = say1(r); const p = say1(r.regular || r);
      return `${MP_WHEEL_TH[k]}: ${g === p ? g : `รถประจำ ${p} รถทั่วไป ${g}`}`;
    }).join(" | ");
    const rateOf = (v) => { const r = rates[v.wheel_class] || {}; return v.truck_tier === "regular" ? r.regular || r : r; };
    const anyRate = Object.values(rates).some((r) => [r, r.regular || r].some((x) => x.monthly > 0 || x.yearly > 0));
    let state;
    if (d.suspended) state = `<span class="badge status-declined">ถูกระงับ</span> ${esc(d.suspend_note || "")} — ติดต่อทีมงาน AgroLink`;
    else if (!d.required && !d.entry_required) state = `<span class="badge status-approved">สมาชิก (ยังไม่เก็บค่าสมาชิก)</span>`;
    else if (d.waived) state = `<span class="badge status-approved">สมาชิก (ยกเว้นค่าสมาชิก)</span>`;
    else if (d.is_member) state = `<span class="badge status-approved">สมาชิก</span> — รับงานใหม่ได้ · รถที่ยังไม่ชำระใช้ได้แต่ระบบจะเตือนตอนวางแผนเที่ยวรถ`;
    else state = `<span class="badge status-declined">ยังไม่ได้เป็นสมาชิก/หมดอายุ</span> — ชำระค่าสมาชิกรถอย่างน้อย 1 คัน เพื่อเห็นประกาศและเสนอค่าขนส่งงานใหม่ (งานที่ได้รับแล้วทำต่อได้)`;
    const vehicles = d.vehicles || [];
    const owe = vehicles.some((v) => v.entry_due > 0); const canPay = (anyRate || owe) && !pending && !d.waived;
    // เลือกไว้ก่อน: รถที่ยังไม่ชำระ/หมดอายุ และประเภทนั้นมีอัตรา (ประเภทฟรีไม่ต้องจ่าย)
    const preselect = (v) => v.entry_due > 0 || (d.required || !owe) && (!v.paid_until || v.paid_until < d.today) && (rateOf(v).monthly > 0 || rateOf(v).yearly > 0);
    const vrow = (v) => [
      canPay && v.wheel_class ? `<input type="checkbox" data-mp-vehicle value="${esc(v.carrier_vehicle_id)}" data-class="${esc(v.wheel_class)}" data-tier="${esc(v.truck_tier || "general")}" data-entry="${Number(v.entry_due) || 0}" ${preselect(v) ? "checked" : ""}>` : "",
      `${esc(v.license_plate)} ${esc(v.plate_province || "")}`,
      v.wheel_class ? `${esc(MP_WHEEL_TH[v.wheel_class])}<br><span class="muted">${v.truck_tier === "regular" ? "รถประจำ" : "รถทั่วไป"}</span>` : '<span class="muted">ยังไม่ระบุประเภท — แก้ที่ทะเบียนรถ</span>',
      `${v.paid_until ? esc(v.paid_until) : "-"}${v.entry_due > 0 ? `<br><span class="muted">ค้างค่าแรกเข้า ${money(v.entry_due)}</span>` : v.entry_paid_on ? '<br><span class="muted">จ่ายแรกเข้าแล้ว</span>' : ""}`,
      v.covered ? '<span class="badge status-approved">ใช้รับงานได้</span>' : '<span class="badge status-pending">ยังไม่ชำระ/หมดอายุ</span>',
    ];
    return `
      <div class="item-card" style="grid-column:1/-1;" data-mp-card data-rates='${esc(JSON.stringify(rates))}'>
        <div class="row"><span class="title">🪪 สมาชิกผู้ให้บริการขนส่ง AgroLink — ค่าสมาชิกรายคัน</span></div>
        <div class="detail-line">${state}</div>
        <div class="detail-line muted">อัตรา ${rateText}${d.required ? ` · ผ่อนผันหลังหมดอายุ ${esc(d.grace_days)} วัน` : d.entry_required ? " · เก็บเฉพาะค่าแรกเข้า ครั้งเดียวต่อคัน" : " · ยังไม่บังคับ — ชำระล่วงหน้าได้"}</div>
        ${d.payment_instructions ? `<div class="detail-line muted">วิธีชำระ: ${esc(d.payment_instructions)}</div>` : ""}
        ${vehicles.length ? table(["", "ทะเบียน", "ประเภท", "ชำระถึง", "สถานะ"], vehicles.map(vrow)) : '<div class="detail-line muted">ยังไม่มีรถในทะเบียน — เพิ่มรถพร้อมประเภท (ปิกอัพ/6 ล้อ/10 ล้อ/รถพ่วง) ก่อน</div>'}
        ${canPay && vehicles.some((v) => v.wheel_class) ? `
          <div class="form-grid" style="margin-top:6px; grid-template-columns:repeat(auto-fit,minmax(160px,1fr));">
            <div class="field"><label>แผน</label><select data-mp="plan">${owe ? `<option value="entry"${d.required ? "" : " selected"}>เฉพาะค่าแรกเข้า</option>` : ""}${anyRate ? `<option value="monthly"${d.required || !owe ? " selected" : ""}>รายเดือน</option><option value="yearly">รายปี</option>` : ""}</select></div>
            <div class="field"><label>จำนวนงวด</label><input type="number" min="1" max="12" value="1" data-mp="periods"></div>
            <div class="field"><label>วันที่โอน</label><input type="date" max="${esc(d.today)}" value="${esc(d.today)}" data-mp="paid_on"></div>
            <div class="field"><label>เลขอ้างอิงการโอน</label><input type="text" maxlength="120" data-mp="bank_ref"></div>
            <div class="field"><label>ลิงก์หลักฐาน (https:// ถ้ามี)</label><input type="url" data-mp="evidence_url"></div>
          </div>
          <div class="detail-line" data-mp-total style="font-weight:700;">ยอดที่ต้องโอน: -</div>
          <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-gb-membership-pay="1">แจ้งโอนค่าสมาชิกรถที่เลือก (☑)</button></div>` : ""}
        ${pending ? `<div class="detail-line muted">มีรายการแจ้งโอนรอทีมงานตรวจ — แจ้งรายการใหม่ได้หลังทีมงานตรวจแล้ว</div>` : ""}
        ${(d.payments || []).length ? table(["เลขที่", "แผน", "รถ", "ยอด", "โอน", "สถานะ"], d.payments.slice(0, 6).map((p) => [
          esc(p.payment_no), p.plan === "entry" ? "ค่าแรกเข้า" : `${p.plan === "yearly" ? "รายปี" : "รายเดือน"} × ${esc(p.periods)}`,
          (p.vehicles || []).map((v) => `${esc(v.license_plate)} (${esc(MP_WHEEL_TH[v.wheel_class] || v.wheel_class)})${v.period_to ? ` ถึง ${esc(v.period_to)}` : ""}`).join("<br>"),
          money(p.amount), `${esc(p.paid_on)}<br><span class="muted">${esc(p.bank_ref)}</span>`,
          `${badge(MP_STATUS, p.status)}${p.decision_note ? `<br><span class="muted">${esc(p.decision_note)}</span>` : ""}`,
        ])) : ""}
      </div>`;
  }
  function refreshMembershipTotal(card) {
    const rates = JSON.parse(card.dataset.rates || "{}");
    const plan = (card.querySelector('[data-mp="plan"]') || {}).value || "monthly";
    const periods = Number((card.querySelector('[data-mp="periods"]') || {}).value) || 0;
    const picked = Array.from(card.querySelectorAll("[data-mp-vehicle]:checked"));
    const entry = (i) => Number(i.dataset.entry) || 0;
    const unit = (i) => { if (plan === "entry") return entry(i); const r = rates[i.dataset.class] || {}; return (i.dataset.tier === "regular" ? r.regular || r : r)[plan] || 0; };
    const unpriced = picked.filter((i) => !(unit(i) > 0));
    const total = picked.reduce((t, i) => t + (plan === "entry" ? entry(i) : unit(i) * periods + entry(i)), 0); const first = plan === "entry" ? 0 : picked.reduce((t, i) => t + entry(i), 0);
    const per = card.querySelector('[data-mp="periods"]'); if (per) per.closest(".field").style.display = plan === "entry" ? "none" : "";
    const el = card.querySelector("[data-mp-total]");
    if (!el) return;
    el.textContent = !picked.length ? "ยอดที่ต้องโอน: เลือกรถอย่างน้อย 1 คัน"
      : unpriced.length && plan === "entry" ? "มีรถที่ไม่ต้องจ่ายค่าแรกเข้าแล้ว — เอารถคันนั้นออก"
      : unpriced.length ? `แผนนี้ยังไม่มีอัตราสำหรับ ${[...new Set(unpriced.map((i) => MP_WHEEL_TH[i.dataset.class]))].join(", ")} — เลือกแผนอื่นหรือเอารถออก`
        : plan === "entry" ? `ยอดที่ต้องโอน: ${money(total)} บาท (ค่าแรกเข้า ${picked.length} คัน)` : `ยอดที่ต้องโอน: ${money(total)} บาท (${picked.length} คัน × ${periods} ${plan === "yearly" ? "ปี" : "เดือน"}${first ? ` + ค่าแรกเข้า ${money(first)}` : ""})`;
  }

  /** ผู้ขนส่ง: ค่าธรรมเนียมขนส่ง 5% (grant_platform_fee_auto.sql) */
  function transportFeesHtml(data) { return feesHtml(data, "transport"); }
  function feesHtml(data, kind) {
    const list = (data && data.charges) || [];
    if (!list.length) {
      return kind === "transport"
        ? `<div class="empty-state">ยังไม่มีค่าธรรมเนียมขนส่ง — ระบบแจ้งยอดเมื่องานขนส่งส่งถึงแล้ว (ถ้าผู้ว่าจ้างจ่ายผ่านบัญชี AgroLink ระบบหักให้อัตโนมัติ)</div>`
        : `<div class="empty-state">ยังไม่มีค่าธรรมเนียมที่ต้องชำระ — ระบบแจ้งยอดเมื่อผู้ซื้อชำระใบแจ้งหนี้ของรอบประมูลรวมออเดอร์</div>`;
    }
    const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
    const head = `
      <div class="item-card" style="grid-column:1/-1;">
        <div class="detail-line">ค้างชำระ <strong>${money(data.outstanding)} บาท</strong> · ชำระภายใน ${esc(data.due_days)} วัน${kind === "transport" ? "หลังส่งถึง" : "หลังได้รับเงินจากผู้ซื้อ"}</div>
        <div class="detail-line muted">เงินที่ผ่านบัญชี AgroLink ระบบหักค่าธรรมเนียมให้อัตโนมัติ ไม่ต้องแจ้งโอน · โอนกันนอกระบบ = แจ้งโอนค่าธรรมเนียมที่นี่</div>
        ${data.payment_instructions ? `<div class="detail-line muted">วิธีชำระ: ${esc(data.payment_instructions)}</div>` : '<div class="detail-line muted">วิธีชำระ: ติดต่อทีมงาน AgroLink</div>'}
      </div>`;
    return head + list.map((c) => {
      const k = esc(c.charge_id);
      const late = c.status === "due" && c.due_date < today;
      return `
      <div class="item-card" style="grid-column:1/-1;">
        <div class="row"><span class="title">${esc(c.charge_no)} — ${esc(c.product_description)}</span>${badge(FEE_STATUS, c.status)}</div>
        <div class="detail-line"><strong>${money(c.fee_amount)} บาท</strong> = ${money(c.base_amount)} × ${qty(c.fee_percent)}% · ${kind === "transport" ? `ค่าขนส่งจาก ${esc(c.seller_name)}` : `ใบแจ้งหนี้ ${esc(c.invoice_no)}`}</div>
        ${c.settled_via === "ledger_auto" ? '<div class="detail-line" style="color:var(--green-800);">✅ หักอัตโนมัติจากบัญชี AgroLink แล้ว</div>' : ""}
        <div class="detail-line ${late ? "" : "muted"}" ${late ? 'style="color:#b42318;"' : ""}>ครบกำหนด ${esc(c.due_date)}${late ? " (เลยกำหนด)" : ""}${c.reported_at ? ` · แจ้งโอน ${esc(c.paid_on || "")} อ้างอิง ${esc(c.bank_ref || "")}` : ""}</div>
        ${c.decision_note ? `<div class="detail-line muted">ทีมงาน: ${esc(c.decision_note)}</div>` : ""}
        ${c.status === "due" ? `
          <div class="form-grid" style="margin-top:6px; grid-template-columns:repeat(auto-fit,minmax(170px,1fr));">
            <div class="field"><label>วันที่โอน</label><input type="date" max="${today}" value="${today}" data-fee-f="paid_on" data-fee="${k}"></div>
            <div class="field"><label>เลขอ้างอิงการโอน</label><input type="text" maxlength="120" data-fee-f="bank_ref" data-fee="${k}"></div>
            <div class="field"><label>ลิงก์หลักฐาน (https:// ถ้ามี)</label><input type="url" data-fee-f="evidence_url" data-fee="${k}"></div>
            <div class="field"><label>หมายเหตุ</label><input type="text" maxlength="500" data-fee-f="note" data-fee="${k}"></div>
          </div>
          <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-gb-fee-report="${k}" data-fee-kind="${kind}">แจ้งโอนค่าธรรมเนียม</button></div>` : ""}
      </div>`;
    }).join("");
  }

  function printStatementMulti(aw) {
    const ls = aw.my_lines;
    const w = window.open("", "_blank");
    if (!w) return;
    const total = ls.reduce((t, l) => t + Number(l.amount), 0);
    w.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>ใบแจ้งต้นทุน</title>
      <style>body{font-family:Sarabun,Tahoma,sans-serif;margin:32px;color:#222}h1{font-size:22px;margin:0 0 4px}
      table{width:100%;border-collapse:collapse;margin-top:16px}td,th{border:1px solid #999;padding:8px;text-align:left}.muted{color:#666;font-size:13px}
      @media print{button{display:none}}</style></head><body>
      <button onclick="window.print()" style="float:right">พิมพ์</button>
      <h1>ใบแจ้งต้นทุน — ประมูลรวมออเดอร์ (ผู้ขายหลายราย)</h1>
      <div>ผู้ซื้อ <strong>${esc(ls[0].buyer_name)}</strong> · สหกรณ์หัวขบวน ${esc(aw.lead_org_name || "-")}</div>
      <div class="muted">สถานที่ส่งมอบ ${esc(ls[0].delivery_address)} จ.${esc(ls[0].delivery_province)}</div>
      <table><thead><tr><th>ผู้ขาย / คลัง</th><th>ปริมาณ</th><th>บาท/หน่วย</th><th>จำนวนเงิน (บาท)</th></tr></thead><tbody>
      ${ls.map((l) => `<tr><td>${esc(l.line_seller_name)}<br><span class="muted">${esc(l.warehouse_name || "")} จ.${esc(l.warehouse_province || "")}</span></td>
        <td>${qty(l.quantity)} ${esc(l.quantity_unit || "")}</td>
        <td>${l.product_unit_price != null ? `สินค้า ${money(l.product_unit_price)} + ขนส่ง ${money(l.transport_unit_price)}` : `ส่งถึง ${money(l.delivered_unit_price)}`}</td>
        <td>${money(l.amount)}</td></tr>`).join("")}
      <tr><th colspan="3">รวม</th><th>${money(total)}</th></tr></tbody></table>
      <p class="muted">จ่ายตามราคาของผู้ขายแต่ละราย · ราคาเฉลี่ยของรอบ ${money((aw.public_plan || {}).avg_landed_price)} บาท/หน่วย${aw.status === "pending_approval" ? ` · อนุมัติได้ถึง ${dt(aw.approval_deadline)}` : ""}</p>
      </body></html>`);
    w.document.close();
  }

  function printStatement(aw) {
    if (aw.strategy === "multi" && (aw.my_lines || []).length) { printStatementMulti(aw); return; }
    const l = aw.my_line;
    if (!l) return;
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>ใบแจ้งต้นทุน</title>
      <style>body{font-family:Sarabun,Tahoma,sans-serif;margin:32px;color:#222}h1{font-size:22px;margin:0 0 4px}
      table{width:100%;border-collapse:collapse;margin-top:16px}td,th{border:1px solid #999;padding:8px;text-align:left}.muted{color:#666;font-size:13px}
      @media print{button{display:none}}</style></head><body>
      <button onclick="window.print()" style="float:right">พิมพ์</button>
      <h1>ใบแจ้งต้นทุน — ประมูลรวมออเดอร์</h1>
      <div>ผู้ซื้อ <strong>${esc(l.buyer_name)}</strong> · ผู้ขาย ${esc(aw.seller_name)} · สหกรณ์หัวขบวน ${esc(aw.lead_org_name || "-")}</div>
      <div class="muted">สถานที่ส่งมอบ ${esc(l.delivery_address)} จ.${esc(l.delivery_province)}</div>
      ${l.product_unit_price != null ? `
      <table><thead><tr><th>รายการ</th><th>ปริมาณ</th><th>บาท/หน่วย</th><th>จำนวนเงิน (บาท)</th></tr></thead>
      <tbody><tr><td>${esc(aw.product_description)} (ราคาสินค้ากลาง)</td><td>${qty(l.quantity)} ${esc(l.quantity_unit || "")}</td><td>${money(l.product_unit_price)}</td><td>${money(Number(l.amount) - Number(l.transport_amount))}</td></tr>
      <tr><td>ค่าขนส่งถึง จ.${esc(l.delivery_province)}</td><td>${qty(l.quantity)} ${esc(l.quantity_unit || "")}</td><td>${money(l.transport_unit_price)}</td><td>${money(l.transport_amount)}</td></tr>
      <tr><th colspan="3">รวม</th><th>${money(l.amount)}</th></tr></tbody></table>
      <p class="muted">ราคากลาง + ค่าขนส่งแยก (Mode A) — การปรับราคาตามผลตรวจคุณภาพคิดจากราคาสินค้าเท่านั้น · ผลการตัดสินใจ` : `
      <table><thead><tr><th>รายการ</th><th>ปริมาณ</th><th>ราคาส่งถึง (บาท/หน่วย)</th><th>จำนวนเงิน (บาท)</th></tr></thead>
      <tbody><tr><td>${esc(aw.product_description)}</td><td>${qty(l.quantity)} ${esc(l.quantity_unit || "")}</td><td>${money(l.delivered_unit_price)}</td><td>${money(l.amount)}</td></tr></tbody></table>
      <p class="muted">ราคารวมค่าขนส่งถึงสถานที่ส่งมอบแล้ว · ผลการตัดสินใจ`}: ${esc((LINE_DECISION[l.decision] || [l.decision])[0])}${aw.status === "pending_approval" ? ` · อนุมัติได้ถึง ${dt(aw.approval_deadline)}` : ""}</p>
      </body></html>`);
    w.document.close();
  }

  async function fillAnnouncements(root, api) {
    const slots = Array.from((root || document).querySelectorAll("[data-gba]"));
    await Promise.all(slots.map(async (slot) => {
      try {
        const a = await api.get(`/procurement/group-buy-auctions/${slot.dataset.gba}`);
        cache.announcements[a.auction_id] = a;
        slot.innerHTML = announcementHtml(a);
      } catch (err) {
        slot.innerHTML = `<div class="detail-line muted">โหลดรายละเอียดผู้ซื้อไม่สำเร็จ: ${esc(errText(err))}</div>`;
      }
    }));
  }

  // ------------------------------------------------------------ ใบส่งสินค้า
  function deliveryNotesHtml(notes) {
    cache.notes = notes || [];
    if (!cache.notes.length) return `<div class="empty-state">ยังไม่มีใบส่งสินค้า</div>`;
    const groups = new Map();
    cache.notes.forEach((n) => { if (!groups.has(n.group_buy_id)) groups.set(n.group_buy_id, []); groups.get(n.group_buy_id).push(n); });
    return Array.from(groups.entries()).map(([gbId, list]) => {
      const first = list[0];
      const isSeller = first.is_seller;
      const ACTIVE = ["requested", "accepted", "in_transit", "delivered"];
      const live = list.filter((n) => n.status !== "cancelled");
      const totalQty = live.reduce((s2, n) => s2 + Number(n.quantity), 0);
      const minPct = Number(first.transport_min_share_percent || 80);
      const minQty = Math.round(totalQty * minPct) / 100;
      const committedQty = live.filter((n) => n.committed_offer_id && n.booking_offer_id === n.committed_offer_id && ACTIVE.includes(n.booking_status))
        .reduce((s2, n) => s2 + Number(n.quantity), 0);
      const commitmentActive = !!first.committed_offer_id && !first.commitment_void;
      const selfShipAllowed = !commitmentActive || committedQty + 1e-9 >= minQty;
      const bookable = live.filter((n) => n.status === "issued" && !ACTIVE.includes(n.booking_status));
      const bookings = new Map();
      list.filter((n) => n.booking_id).forEach((n) => bookings.set(n.booking_id, n));
      const total = list.reduce((s, n) => s + Number(n.amount) + Number(n.transport_charge || 0), 0);
      const rows = list.map((n) => `
        <div style="border-top:1px solid var(--gray-200); padding:8px 0;">
          <div class="detail-line">${isSeller && bookable.includes(n) ? `<input type="checkbox" data-gb-book-pick="${esc(gbId)}" value="${esc(n.delivery_note_id)}" checked style="margin-right:6px;">` : ""}<strong>${esc(n.delivery_note_no)}</strong> ${badge(DN_STATUS, n.status)} · PO ${esc(n.po_number)}</div>
          <div class="detail-line">${isSeller ? `ส่งถึง <strong>${esc(n.buyer_name)}</strong> — ` : `จาก <strong>${esc(n.seller_name)}</strong> — `}${n.pricing_mode === "split"
            ? `สินค้า ${qty(n.quantity)} ${esc(n.quantity_unit || "")} × ${money(n.unit_price)} = ${money(n.amount)} + ค่าขนส่ง ${money(n.transport_charge)} = <strong>${money(Number(n.amount) + Number(n.transport_charge))} บาท</strong> (ราคากลาง + ค่าขนส่งแยก)`
            : `${qty(n.quantity)} ${esc(n.quantity_unit || "")} × ${money(n.unit_price)} = <strong>${money(n.amount)} บาท</strong> (ราคาส่งถึง)`}</div>
          <div class="detail-line muted">${esc(n.delivery_address)} จ.${esc(n.delivery_province)} · ผู้ติดต่อ ${esc(n.contact_name || "-")} ${esc(n.contact_phone || "")}</div>
          ${n.receiving_snapshot ? `<div class="detail-line muted">⏰ ${esc(receivingText(n.receiving_snapshot))}</div>` : ""}
          ${n.booking_id && ACTIVE.includes(n.booking_status) && n.transport_price ? `<div class="detail-line muted">🚚 ${esc(n.carrier_name || "")} ${badge(BK_STATUS, n.booking_status)} · ค่าขนส่งปลายทางนี้ ${money(n.transport_price)} บาท</div>` : ""}
          ${!ACTIVE.includes(n.booking_status) && n.transport_price && n.status === "issued" ? `<div class="detail-line muted">ค่าขนส่งตามข้อเสนอที่ตกลงไว้ ${money(n.transport_price)} บาท</div>` : ""}
          ${n.transport_note ? `<div class="detail-line muted">ขนส่งโดย: ${esc(n.transport_note)}</div>` : ""}
          ${trackingHtml(n)}
          <div class="action-row">
            <button type="button" class="btn btn-ghost btn-sm" data-gb-print-dn="${esc(n.delivery_note_id)}">พิมพ์ใบส่งสินค้า</button>
            ${n.status !== "cancelled" ? qualityButtonHtml(n.delivery_note_id, n) : ""}
            ${isSeller && bookable.includes(n) && selfShipAllowed ? `<button type="button" class="btn btn-primary btn-sm" data-gb-dispatch="${esc(n.delivery_note_id)}">ส่งเอง/รถเที่ยวเปล่า — บันทึกส่งของออกแล้ว</button>` : ""}
          </div>
          ${isSeller && bookable.includes(n) && selfShipAllowed ? `
          <div data-gb-dispatch-form="${esc(n.delivery_note_id)}" style="display:none; margin-top:6px;">
            <div class="form-grid">
              <div class="field"><label>ขนส่งโดย</label><input type="text" maxlength="500" data-df="note" value="รถเที่ยวเปล่า " placeholder="เช่น รถเที่ยวเปล่า บริษัท… / รถของบริษัทเอง"></div>
              <div class="field"><label>ทะเบียนรถ</label><input type="text" maxlength="40" data-df="plate" placeholder="เช่น 70-1234 ขอนแก่น"></div>
              <div class="field"><label>คนขับ</label><input type="text" maxlength="120" data-df="driver"></div>
              <div class="field"><label>เบอร์โทรคนขับ</label><input type="tel" maxlength="20" data-df="phone"></div>
              <div class="field"><label>ถึงผู้ซื้อโดยประมาณ</label><input type="datetime-local" data-df="eta"></div>
            </div>
            <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-gb-dispatch-submit="${esc(n.delivery_note_id)}">ยืนยันส่งของออกแล้ว</button></div>
            <p style="font-size:12px; color:var(--gray-500); margin:2px 0 0;">ผู้ซื้อจะเห็นทะเบียนรถ คนขับ และเวลาถึงโดยประมาณ เพื่อเตรียมรับของ</p>
          </div>` : ""}
        </div>`).join("");
      return `
        <div class="item-card" style="grid-column:1/-1;">
          <div class="row"><span class="title">${esc(first.product_description)}</span><span class="badge status-active">${list.length} ปลายทาง</span></div>
          <div class="detail-line" style="font-weight:700; color:var(--green-900);">มูลค่ารวม ${money(total)} บาท</div>
          ${first.spec_code ? `<div class="detail-line">📐 สเปกกลาง <strong>${esc(first.spec_code)} v${esc(first.spec_version)}</strong> — ${esc(first.spec_name)}</div>` : ""}
          ${isSeller && commitmentActive ? `
            <div class="detail-line" style="margin-top:4px;">🤝 ผู้ขนส่งที่ตกลงไว้: <strong>${esc(first.committed_carrier_name || "-")}</strong> —
              เรียกใช้แล้ว ${qty(committedQty)} / ขั้นต่ำ ${qty(minQty)} ${esc(first.quantity_unit || "")} (${qty(minPct)}% ของ ${qty(totalQty)})
              ${selfShipAllowed ? '<span class="badge status-approved">ครบเงื่อนไขแล้ว</span>' : '<span class="badge status-pending">ยังไม่ครบ</span>'}</div>
            <div class="detail-line muted">${selfShipAllowed ? "ใบที่เหลือ หารถเที่ยวเปล่าหรือขนส่งเองได้ — กด \"ส่งเอง/รถเที่ยวเปล่า\" ที่ใบนั้น" : "เลือกใบส่งสินค้า (☑) ให้ปริมาณรวมกับผู้ขนส่งที่ตกลงไว้ไม่น้อยกว่าขั้นต่ำ แล้วกดเรียกใช้ — ส่วนที่เหลือจึงหารถเที่ยวเปล่าได้"}</div>` : ""}
          ${isSeller && first.commitment_void ? `<div class="detail-line muted">ผู้ขนส่งที่ตกลงไว้ปฏิเสธงาน — เงื่อนไข ${qty(minPct)}% สิ้นผล เลือกผู้ขนส่งรายอื่นหรือขนส่งเองได้</div>` : ""}
          ${Array.from(bookings.values()).map((bk) => `
            <div class="detail-line">🚚 งานขนส่ง: ${esc(bk.carrier_name || "-")} ${badge(BK_STATUS, bk.booking_status)}${bk.booking_total_price ? ` · ค่าขนส่ง ${money(bk.booking_total_price)} บาท` : ""}
              ${bk.booking_paid_at ? `<span class="badge status-approved">${bk.booking_payment_method === "ledger" ? "จ่ายผ่านบัญชี AgroLink แล้ว" : "บันทึกว่าโอนแล้ว"}</span>` : ""}
              ${isSeller && ["requested", "accepted"].includes(bk.booking_status) ? `<button type="button" class="btn btn-decline btn-sm" data-gb-cancel-booking="${esc(bk.booking_id)}">ยกเลิกการเรียกใช้</button>` : ""}</div>
            ${isSeller && !bk.booking_paid_at && ["accepted", "in_transit", "delivered"].includes(bk.booking_status) ? `
              <div class="action-row">
                ${bk.booking_status === "delivered" ? `<button type="button" class="btn btn-approve btn-sm" data-gb-pay-booking="${esc(bk.booking_id)}" data-method="ledger">จ่ายค่าขนส่งผ่านบัญชี AgroLink</button>` : ""}
                <button type="button" class="btn btn-ghost btn-sm" data-gb-pay-booking="${esc(bk.booking_id)}" data-method="offline">บันทึกว่าโอนค่าขนส่งนอกระบบแล้ว</button>
              </div>` : ""}`).join("")}
          ${isSeller && bookable.length ? `
            <div class="action-row">
              <button type="button" class="btn btn-approve btn-sm" data-gb-book="${esc(gbId)}">เรียกใช้ผู้ขนส่งที่ตกลงไว้ สำหรับใบที่เลือก (☑)</button>
            </div>
            <p style="font-size:12px; color:var(--gray-500); margin:4px 0 0;">ผู้ขนส่งจะเห็นรายการปลายทางและผู้ติดต่อทันที · ค่าขนส่งตามข้อเสนอที่ตกลงไว้ต่อปลายทาง</p>` : ""}
          ${rows}
        </div>`;
    }).join("");
  }

  // ------------------------------------------------------------ ตรวจรับคุณภาพ + ปรับราคาตามสูตร (grant_group_buy_quality.sql)
  const QS_STATUS = {
    awaiting_seller: ["รอผู้ขายยอมรับผลหักราคา", "status-pending"], negotiation: ["อยู่ระหว่างเจรจา", "status-pending"],
    accepted: ["ตรวจรับแล้ว", "status-approved"],
  };
  const CLASS_TH = { A: "A — ตามสเปก", B: "B — หักราคาเล็กน้อย", C: "C — หักราคา", D: "D — ต้องเจรจา/ปฏิเสธได้" };
  const LINE_TH = { ok: "ผ่าน", deduct: "หักราคา", reject: "เกินเกณฑ์ปฏิเสธ", negotiate: "นอกสเปก (ไม่มีสูตร)", not_measured: "ไม่ได้วัด" };
  const HOW_TH = { auto: "ผ่านตามสเปก (อัตโนมัติ)", seller: "ผู้ขายยอมรับ", deemed: "ผู้ขายไม่ตอบในเวลา = ยอมรับ", buyer_waived: "ผู้ซื้อยกเว้นการหักคุณภาพ" };

  /** ปุ่มเปิดแผงตรวจรับของใบส่งสินค้า (ใส่ในการ์ดใบส่งสินค้า) */
  function qualityButtonHtml(noteId, n) {
    const st = n && n.quality_status;
    const tag = st ? ` ${badge(QS_STATUS, st)}${n.quality_class ? ` <span class="badge status-active">Class ${esc(n.quality_class)}</span>` : ""}` : "";
    return `<button type="button" class="btn btn-ghost btn-sm" data-gb-quality="${esc(noteId)}">🔬 ชั่ง / ตัวอย่าง / ผลตรวจ</button>${tag}
      <div data-gb-quality-box="${esc(noteId)}"></div>`;
  }

  function qualityHtml(v) {
    const k = esc(v.delivery_note_id);
    const side = v.my_side;
    const unit = esc(v.quantity_unit || "");
    const s = v.settlement;
    const open = !s || s.status !== "accepted";
    const stage = side === "seller" ? "origin" : "destination";
    const stageTh = side === "seller" ? "ต้นทาง (ตอนขึ้นของ)" : "ปลายทาง (ตอนรับของ)";
    const params = (v.spec && v.spec.parameters) || [];
    const R = (v.spec && v.spec.rules) || null;
    const rulesLine = v.spec ? `<div class="detail-line muted">สูตรที่ล็อกกับรอบ: หักรวม 0% = A · ≤ ${qty(R.class_b_max_percent)}% = B · ≤ ${qty(R.class_c_max_percent)}% = C · เกิน = D
      · น้ำหนักขาดไม่เกิน ${qty(R.weight_tolerance_percent)}% จ่ายตามต้นทาง · ผู้ขายตอบผลหักราคาภายใน ${qty(R.seller_response_hours)} ชม.</div>
      ${table(["คุณสมบัติ", "เกณฑ์", "หัก %/หน่วย", "ปฏิเสธเมื่อเกิน"], params.map((p) => [esc(p.name), esc(range(p)),
        p.deduct_percent == null ? '<span class="muted">ไม่มีสูตร (เจรจา)</span>' : qty(p.deduct_percent), p.reject_deviation == null ? "-" : qty(p.reject_deviation)]))}` : '<div class="detail-line muted">รอบนี้ไม่ผูกสเปก — ตรวจรับเฉพาะน้ำหนัก/ปริมาณ</div>';
    const weighRows = v.weighings.length ? table(["จุด", "ปริมาณสุทธิ", "วิธี", "บัตรชั่ง/เครื่องชั่ง", "ผู้บันทึก"], v.weighings.map((w) => [
      w.stage === "origin" ? "ต้นทาง" : "ปลายทาง", `${qty(w.net_quantity)} ${unit}${w.supersedes_id ? ' <span class="muted">(แก้ไข)</span>' : ""}`,
      { weighbridge: "เครื่องชั่งรถ", count: "นับ", other: "อื่น ๆ" }[w.method] || esc(w.method),
      `${esc(w.ticket_no || "-")}${w.weighbridge ? `<br><span class="muted">${esc(w.weighbridge)}</span>` : ""}${w.evidence_url ? ` · <a href="${esc(w.evidence_url)}" target="_blank" rel="noopener noreferrer">หลักฐาน</a>` : ""}`,
      `${esc(w.recorded_by)}<br><span class="muted">${dt(w.recorded_at)}</span>`])) : '<div class="detail-line muted">ยังไม่มีการชั่ง</div>';
    const sampleRows = v.samples.length ? table(["เลขซีล", "จุด", "เก็บไว้ที่", "ผู้เก็บ", "อีกฝ่ายรับทราบ"], v.samples.map((sm) => [
      `<strong>${esc(sm.seal_no)}</strong>`, sm.stage === "origin" ? "ต้นทาง" : "ปลายทาง",
      { buyer: "ผู้ซื้อ", seller: "ผู้ขาย", carrier: "ผู้ขนส่ง", lab: "แล็บ" }[sm.kept_by] || esc(sm.kept_by),
      `${esc(sm.taken_by)}${sm.witness_name ? `<br><span class="muted">พยาน ${esc(sm.witness_name)}</span>` : ""}`,
      sm.acknowledged_at ? `✓ ${dt(sm.acknowledged_at)}` : (sm.mine ? '<span class="muted">รออีกฝ่าย</span>'
        : `<button type="button" class="btn btn-ghost btn-sm" data-gb-seal-ack="${esc(sm.sample_id)}" data-note="${k}">รับทราบเลขซีล</button>`)])) : '<div class="detail-line muted">ยังไม่มีตัวอย่าง</div>';
    const resultRows = v.results.length ? table(["ผลตรวจ", "ค่าที่วัด", "Class / หัก", "เวลา"], v.results.map((r) => [
      `${r.tested_by === "lab" ? `แล็บ: ${esc(r.lab_name)}` : (r.by_buyer ? "ผู้ซื้อ" : "ผู้ขาย (ใช้เทียบ)")}${r.seal_no ? `<br><span class="muted">ซีล ${esc(r.seal_no)}</span>` : ""}${r.report_url ? `<br><a href="${esc(r.report_url)}" target="_blank" rel="noopener noreferrer">รายงานผล</a>` : ""}`,
      (r.evaluation || []).filter((l) => l.value != null).map((l) => `${esc(l.name)} ${qty(l.value)}${esc(l.unit || "")} <span class="muted">(${esc(LINE_TH[l.status] || l.status)}${l.deduct ? ` −${qty(l.deduct)}%` : ""})</span>`).join("<br>"),
      r.quality_class ? `<strong>${esc(r.quality_class)}</strong> · หัก ${qty(r.deduction_percent)}%` : '<span class="muted">วัดไม่ครบ</span>',
      `${esc(r.recorded_by)}<br><span class="muted">${dt(r.recorded_at)}</span>`])) : '<div class="detail-line muted">ยังไม่มีผลตรวจ</div>';
    const settle = s ? `
      <div class="detail-line" style="margin-top:8px; font-weight:700;">ผลการตรวจรับ ${badge(QS_STATUS, s.status)}${s.quality_class ? ` <span class="badge status-active">Class ${esc(s.quality_class)}</span>` : ""}</div>
      <div class="detail-line">จ่ายตามปริมาณ <strong>${qty(s.payable_quantity)} ${unit}</strong> (${{ origin: "ตามน้ำหนักต้นทาง", destination: "ตามน้ำหนักปลายทาง", ordered: "ตามใบสั่งซื้อ" }[s.quantity_basis] || esc(s.quantity_basis)})
        × ${money(s.adjusted_unit_price)} บาท${Number(s.deduction_percent) ? ` (หักคุณภาพ ${qty(s.deduction_percent)}% จาก ${money(s.unit_price)})` : ""} = <strong>${money(s.adjusted_amount)} บาท</strong>
        <span class="muted">· ยอดเต็มตามใบสั่งซื้อ ${money(Number(s.ordered_quantity) * Number(s.unit_price))}</span></div>
      ${s.status === "awaiting_seller" ? `<div class="detail-line" style="color:#b54708;">ผู้ขายตอบภายใน ${dt(s.seller_response_due)} — ไม่ตอบถือว่ายอมรับ</div>` : ""}
      ${s.status === "negotiation" ? `<div class="detail-line" style="color:#b54708;">${s.quality_class === "D" ? "Class D: ต้องเจรจาก่อน — ห้ามปฏิเสธสินค้าทันที" : "ผู้ขายขอเจรจา"}${s.dispute_note ? ` · ${esc(s.dispute_note)}` : ""} — ส่งตัวอย่างซีลเดิมให้แล็บแล้วบันทึกผลใหม่ หรือตกลงกัน</div>` : ""}
      ${s.accepted_how ? `<div class="detail-line muted">${esc(HOW_TH[s.accepted_how] || s.accepted_how)} · ${dt(s.accepted_at)} — ผู้ขายวางบิลตามยอดนี้</div>` : ""}
      ${open && side === "seller" ? `<div class="action-row">
        <button type="button" class="btn btn-approve btn-sm" data-gb-q-decide="accept" data-note="${k}">ยอมรับผลการตรวจรับ</button>
        ${s.status === "awaiting_seller" ? `<button type="button" class="btn btn-decline btn-sm" data-gb-q-decide="dispute" data-note="${k}">ขอเจรจา</button>` : ""}</div>` : ""}
      ${open && side === "buyer" && (Number(s.deduction_percent) > 0 || s.status === "negotiation") ? `<div class="action-row">
        <button type="button" class="btn btn-ghost btn-sm" data-gb-q-decide="waive" data-note="${k}">ยอมรับโดยไม่หักราคาคุณภาพ</button></div>` : ""}`
      : `<div class="detail-line muted" style="margin-top:8px;">ผลการตรวจรับจะคำนวณเมื่อผู้ซื้อบันทึกน้ำหนักปลายทาง${params.length ? " และผลตรวจครบทุกค่าที่บังคับ" : ""}${v.spec && v.spec.has_price_rules ? " · รอบนี้ต้องตรวจรับก่อนผู้ขายวางบิล" : ""}</div>`;
    const forms = open ? `
      <div style="margin-top:10px; padding-top:8px; border-top:1px dashed var(--gray-300);">
        <div class="detail-line" style="font-weight:700;">⚖️ บันทึกน้ำหนัก${stageTh}</div>
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
          <div class="field"><label>ปริมาณสุทธิ (${unit || "หน่วย"})</label><input type="number" min="0" step="0.001" data-qw="qty" data-note="${k}"></div>
          <div class="field"><label>วิธี</label><select data-qw="method" data-note="${k}"><option value="weighbridge">เครื่องชั่งรถ</option><option value="count">นับกระสอบ/หน่วย</option><option value="other">อื่น ๆ</option></select></div>
          <div class="field"><label>เลขบัตรชั่ง</label><input type="text" maxlength="60" data-qw="ticket" data-note="${k}"></div>
          <div class="field"><label>เครื่องชั่ง/สถานที่</label><input type="text" maxlength="120" data-qw="bridge" data-note="${k}"></div>
          <div class="field"><label>ลิงก์รูปบัตรชั่ง (https://)</label><input type="url" data-qw="url" data-note="${k}"></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-gb-q-weigh="${stage}" data-note="${k}">บันทึกน้ำหนัก</button></div>
        <div class="detail-line" style="font-weight:700; margin-top:6px;">🔒 เก็บตัวอย่างพร้อมเลขซีล${stageTh}</div>
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
          <div class="field"><label>เลขซีล</label><input type="text" maxlength="60" data-qs="seal" data-note="${k}"></div>
          <div class="field"><label>เก็บตัวอย่างไว้ที่</label><select data-qs="kept" data-note="${k}"><option value="buyer">ผู้ซื้อ</option><option value="seller">ผู้ขาย</option><option value="carrier">ผู้ขนส่ง</option><option value="lab">แล็บ</option></select></div>
          <div class="field"><label>พยาน (เช่น คนขับรถ)</label><input type="text" maxlength="120" data-qs="witness" data-note="${k}"></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-gb-q-sample="${stage}" data-note="${k}">บันทึกตัวอย่าง</button></div>
        ${params.length ? `
        <div class="detail-line" style="font-weight:700; margin-top:6px;">🧪 บันทึกผลตรวจ${side === "seller" ? " (ของผู้ขาย — ใช้เทียบ ไม่ใช้คำนวณ)" : " (ใช้คำนวณผลการตรวจรับ)"}</div>
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
          ${params.map((p) => `<div class="field"><label>${esc(p.name)} (${esc(range(p))})</label><input type="number" step="any" data-qr="${esc(p.key)}" data-note="${k}"></div>`).join("")}
          <div class="field"><label>ผู้ตรวจ</label><select data-qr-by data-note="${k}"><option value="self">ตรวจเอง</option><option value="lab">แล็บ</option></select></div>
          <div class="field"><label>ชื่อแล็บ (ถ้าแล็บตรวจ)</label><input type="text" maxlength="200" data-qr-lab data-note="${k}"></div>
          <div class="field"><label>ตัวอย่าง (เลขซีล)</label><select data-qr-sample data-note="${k}"><option value="">—</option>${v.samples.map((sm) => `<option value="${esc(sm.sample_id)}">${esc(sm.seal_no)}</option>`).join("")}</select></div>
          <div class="field"><label>ลิงก์รายงานผล (https://)</label><input type="url" data-qr-url data-note="${k}"></div>
          ${v.dispute && v.dispute.status === "lab_pending" ? `<div class="field"><label style="display:inline-flex; gap:6px; align-items:center;"><input type="checkbox" data-qr-agreed data-note="${k}" style="width:auto;" checked> ผลจากแล็บอิสระที่ตกลงกัน (${esc(v.dispute.lab_name)}) — ผูกพัน</label></div>` : ""}
        </div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-gb-q-result data-note="${k}">บันทึกผลตรวจ</button></div>` : ""}
      </div>` : "";
    return `
      <div style="margin-top:8px; padding:10px; border:1px solid var(--gray-200); border-radius:8px;">
        <div class="detail-line">${fairText(v.counterpart_fairness, side === "buyer" ? "ของผู้ขาย" : "ของผู้ซื้อ")}</div>
        ${rulesLine}
        <div class="detail-line" style="font-weight:700; margin-top:6px;">⚖️ น้ำหนัก/ปริมาณ</div>${weighRows}
        <div class="detail-line" style="font-weight:700; margin-top:6px;">🔒 ตัวอย่าง</div>${sampleRows}
        <div class="detail-line" style="font-weight:700; margin-top:6px;">🧪 ผลตรวจ</div>${resultRows}
        ${settle}
        ${disputeHtml(v)}
        ${claimsHtml(v)}
        ${forms}
      </div>`;
  }

  // ------------------------------------------------------------ ห้องเจรจา · แล็บอิสระ · คืนสินค้า · เคลม · คะแนน (grant_group_buy_dispute.sql)
  const DP_STATUS = {
    open: ["กำลังเจรจา", "status-pending"], lab_pending: ["รอผลแล็บอิสระ", "status-active"],
    escalated: ["ส่งทีมงาน AgroLink ชี้ขาด", "status-pending"], resolved: ["ยุติแล้ว", "status-approved"],
  };
  const DP_RESOLUTION = {
    negotiated: "ตกลงกันได้", lab: "ตามผลแล็บอิสระ", returned: "คืนสินค้า", seller_accepted: "ผู้ขายยอมรับ",
    buyer_waived: "ผู้ซื้อยกเว้นการหัก", admin_decision: "ทีมงาน AgroLink ชี้ขาด",
  };
  const SIDE_TH = { buyer: "ผู้ซื้อ", seller: "ผู้ขาย", admin: "ทีมงาน AgroLink", system: "ระบบ" };
  const CLAIM_STATUS = {
    open: ["รอผู้ขายตอบ", "status-pending"], accepted: ["ผู้ขายยอมรับ", "status-approved"], partially_accepted: ["ยอมรับบางส่วน", "status-pending"],
    rejected: ["ผู้ขายปฏิเสธ", "status-declined"], escalated: ["ส่งทีมงานชี้ขาด", "status-pending"], decided: ["ทีมงานชี้ขาดแล้ว", "status-approved"],
    closed: ["ปิดแล้ว", "status-approved"],
  };
  const CLAIM_TYPE = { hidden_defect: "ตำหนิที่พบภายหลัง", shortage: "ปริมาณขาด", damage: "เสียหาย", other: "อื่น ๆ" };

  /** คะแนนความเป็นธรรม (0–100) ของคู่ค้า */
  function fairText(f, role) {
    if (!f || !f.n) return `<span class="muted">คะแนนความเป็นธรรม${role}: ยังไม่มีข้อมูล</span>`;
    const tone = f.score >= 80 ? "status-approved" : (f.score >= 60 ? "status-pending" : "status-declined");
    return `คะแนนความเป็นธรรม${role} <span class="badge ${tone}">${esc(f.score)}/100</span> <span class="muted">จาก ${esc(f.n)} รายการ</span>`;
  }

  function eventLine(e, v) {
    const who = `<strong>${esc(SIDE_TH[e.side] || e.side)}</strong>${e.org_name ? ` <span class="muted">${esc(e.org_name)}</span>` : ""}`;
    const unit = esc(v.quantity_unit || "");
    let body = esc(e.message || "");
    if (e.kind === "price_proposal") body = `เสนอ <strong>${qty(e.quantity)} ${unit} × ${money(e.unit_price)} บาท = ${money(Number(e.quantity) * Number(e.unit_price))} บาท</strong>${e.message ? ` — ${esc(e.message)}` : ""}`;
    if (e.kind === "return_proposal") body = `เสนอคืนสินค้า <strong>${qty(e.return_quantity)} ${unit}</strong> ที่เหลือ ${qty(e.quantity)} × ${money(e.unit_price)} บาท${e.message ? ` — ${esc(e.message)}` : ""}`;
    if (e.kind === "lab_proposal") body = `เสนอแล็บอิสระ <strong>${esc(e.lab_name)}</strong>${e.lab_contact ? ` (${esc(e.lab_contact)})` : ""}${e.message ? ` — ${esc(e.message)}` : ""}`;
    if (e.kind === "escalate") body = `ส่งทีมงานชี้ขาด — ${esc(e.message || "")}`;
    if (e.kind === "admin_decision") body = `ชี้ขาด ${qty(e.quantity)} ${unit} × ${money(e.unit_price)} บาท — ${esc(e.message || "")}`;
    const PS = { open: ["รอตอบ", "status-pending"], accepted: ["ยอมรับ", "status-approved"], rejected: ["ไม่ยอมรับ", "status-declined"], superseded: ["มีข้อเสนอใหม่แทน", "status-pending"] };
    const canAnswer = e.proposal_status === "open" && e.side !== v.my_side && ["buyer", "seller"].includes(e.side) && v.dispute.status !== "escalated";
    return `<div class="detail-line" style="padding:4px 0; border-bottom:1px dotted var(--gray-200);"><span class="muted">${dt(e.created_at)}</span> · ${who}: ${body}
      ${e.proposal_status ? badge(PS, e.proposal_status) : ""}
      ${canAnswer ? `<button type="button" class="btn btn-approve btn-sm" data-gb-dp-respond="${esc(e.event_id)}" data-accept="1" data-note="${esc(v.delivery_note_id)}">ยอมรับ</button>
        <button type="button" class="btn btn-decline btn-sm" data-gb-dp-respond="${esc(e.event_id)}" data-note="${esc(v.delivery_note_id)}">ไม่ยอมรับ</button>` : ""}</div>`;
  }

  function disputeHtml(v) {
    const d = v.dispute;
    if (!d) return "";
    const k = esc(v.delivery_note_id);
    const s = v.settlement || {};
    const live = d.status === "open" || d.status === "lab_pending";
    const unit = esc(v.quantity_unit || "หน่วย");
    return `
      <div style="margin-top:10px; padding:10px; border:1px solid var(--gray-300); border-radius:8px; background:var(--gray-50, #fafafa);">
        <div class="detail-line" style="font-weight:700;">💬 ห้องเจรจา ${badge(DP_STATUS, d.status)}${d.resolution ? ` · ${esc(DP_RESOLUTION[d.resolution] || d.resolution)}` : ""}</div>
        ${live ? `<div class="detail-line muted">ต้องยุติภายใน ${dt(d.due_at)} — เลยกำหนดระบบส่งทีมงาน AgroLink ชี้ขาด · ข้อเสนอใหม่แทนข้อเสนอที่ค้างอยู่ · ยอมรับแล้วผลการตรวจรับสิ้นสุดทันที</div>` : ""}
        ${d.status === "lab_pending" ? `<div class="detail-line" style="color:#1d4ed8;">🔬 ตกลงใช้แล็บอิสระ <strong>${esc(d.lab_name)}</strong>${d.lab_contact ? ` (${esc(d.lab_contact)})` : ""} — ส่งตัวอย่างซีลเดิม แล้วบันทึกผลโดยติ๊ก "ผลจากแล็บอิสระที่ตกลงกัน" ในฟอร์มผลตรวจด้านล่าง (ใครบันทึกก็ได้ ผลผูกพันตามสูตร)</div>` : ""}
        ${d.status === "escalated" ? `<div class="detail-line" style="color:#b54708;">ทีมงาน AgroLink กำลังพิจารณา — ส่งข้อความ/หลักฐานเพิ่มได้ แต่เสนอข้อตกลงใหม่ไม่ได้</div>` : ""}
        ${d.admin_note ? `<div class="detail-line">ทีมงาน: ${esc(d.admin_note)}</div>` : ""}
        <div style="margin-top:6px;">${(d.events || []).map((e) => eventLine(e, v)).join("")}</div>
        ${d.status !== "resolved" ? `
        <div class="form-grid" style="margin-top:8px; grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
          <div class="field" style="grid-column:1/-1;"><label>ข้อความ / เหตุผลประกอบข้อเสนอ</label><input type="text" maxlength="1000" data-dp="msg" data-note="${k}"></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-gb-dp-send="message" data-note="${k}">ส่งข้อความ</button></div>
        ${live ? `
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
          <div class="field"><label>เสนอราคา (บาท/${unit}) ไม่เกิน ${money(s.unit_price)}</label><input type="number" min="0" step="0.01" data-dp="price" data-note="${k}" value="${esc(s.adjusted_unit_price || "")}"></div>
          <div class="field"><label>ปริมาณที่จ่าย (${unit})</label><input type="number" min="0" step="0.001" data-dp="qty" data-note="${k}" value="${esc(s.payable_quantity || "")}"></div>
          <div class="field"><label>หรือ คืนสินค้า (${unit})</label><input type="number" min="0" step="0.001" data-dp="ret" data-note="${k}"></div>
        </div>
        <div class="action-row">
          <button type="button" class="btn btn-primary btn-sm" data-gb-dp-send="price_proposal" data-note="${k}">เสนอราคา + ปริมาณ</button>
          <button type="button" class="btn btn-primary btn-sm" data-gb-dp-send="return_proposal" data-note="${k}">เสนอคืนสินค้า (ที่เหลือจ่ายราคาที่กรอก)</button>
        </div>
        ${d.status === "open" ? `
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
          <div class="field"><label>แล็บอิสระที่เสนอ</label><input type="text" maxlength="200" data-dp="lab" data-note="${k}" placeholder="เช่น ศูนย์วิเคราะห์ของรัฐ/เอกชน"></div>
          <div class="field"><label>ติดต่อแล็บ</label><input type="text" maxlength="300" data-dp="labc" data-note="${k}"></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-gb-dp-send="lab_proposal" data-note="${k}">เสนอใช้แล็บอิสระ (อีกฝ่ายต้องยอมรับ)</button></div>` : ""}
        <div class="action-row"><button type="button" class="btn btn-decline btn-sm" data-gb-dp-escalate="${k}">ส่งทีมงาน AgroLink ชี้ขาด</button></div>` : ""}` : ""}
      </div>`;
  }

  function claimsHtml(v) {
    const s = v.settlement;
    if (!s || s.status !== "accepted") return "";
    const k = esc(v.delivery_note_id);
    const openClaim = (v.claims || []).some((c) => ["open", "escalated"].includes(c.status));
    const within = Date.now() - Date.parse(s.accepted_at) <= 30 * 864e5;
    const rows = (v.claims || []).map((c) => {
      const ck = esc(c.claim_id);
      return `<div class="detail-line" style="padding:6px 0; border-bottom:1px dotted var(--gray-200);">
        <strong>${esc(c.claim_no)}</strong> ${badge(CLAIM_STATUS, c.status)} · ${esc(CLAIM_TYPE[c.claim_type] || c.claim_type)} · ขอ ${money(c.amount_requested)} บาท${c.amount_agreed != null ? ` · ตกลง/ชี้ขาด <strong>${money(c.amount_agreed)} บาท</strong>` : ""}
        <br><span class="muted">${esc(c.reason)}${c.evidence_url ? ` · <a href="${esc(c.evidence_url)}" target="_blank" rel="noopener noreferrer">หลักฐาน</a>` : ""}${c.seller_note ? ` · ผู้ขาย: ${esc(c.seller_note)}` : ""}${c.admin_note ? ` · ทีมงาน: ${esc(c.admin_note)}` : ""}${c.status === "open" ? ` · ผู้ขายตอบภายใน ${dt(c.respond_due_at)}` : ""}</span>
        ${v.my_side === "seller" && c.status === "open" ? `<div class="action-row">
          <button type="button" class="btn btn-approve btn-sm" data-gb-claim-act="accept" data-claim="${ck}" data-note="${k}">ยอมรับเต็มจำนวน</button>
          <button type="button" class="btn btn-ghost btn-sm" data-gb-claim-act="partial" data-claim="${ck}" data-note="${k}">ยอมรับบางส่วน</button>
          <button type="button" class="btn btn-decline btn-sm" data-gb-claim-act="reject" data-claim="${ck}" data-note="${k}">ปฏิเสธ</button></div>` : ""}
        ${v.my_side === "buyer" && ["rejected", "partially_accepted"].includes(c.status) ? `<button type="button" class="btn btn-ghost btn-sm" data-gb-claim-act="escalate" data-claim="${ck}" data-note="${k}">ส่งทีมงานชี้ขาด</button>` : ""}
        ${v.my_side === "buyer" && ["accepted", "partially_accepted", "decided", "rejected"].includes(c.status) ? `<button type="button" class="btn btn-ghost btn-sm" data-gb-claim-act="close" data-claim="${ck}" data-note="${k}">ปิดเคลม (ได้รับเงินคืน/ลดหนี้แล้ว หรือไม่ดำเนินการต่อ)</button>` : ""}
      </div>`;
    }).join("");
    const form = v.my_side === "buyer" && !openClaim && within ? `
      <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));">
        <div class="field"><label>ประเภท</label><select data-cl="type" data-note="${k}">${Object.entries(CLAIM_TYPE).map(([x, l]) => `<option value="${x}">${l}</option>`).join("")}</select></div>
        <div class="field"><label>จำนวนเงินที่ขอ (บาท)</label><input type="number" min="1" step="0.01" data-cl="amount" data-note="${k}"></div>
        <div class="field"><label>ลิงก์หลักฐาน (https://)</label><input type="url" data-cl="url" data-note="${k}"></div>
        <div class="field" style="grid-column:1/-1;"><label>รายละเอียด</label><input type="text" maxlength="1000" data-cl="reason" data-note="${k}"></div>
      </div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-gb-claim-new="${k}">ยื่นเคลม</button></div>
      <p style="font-size:12px; color:var(--gray-500); margin:0;">เคลมได้ภายใน 30 วันหลังตรวจรับ · ผู้ขายตอบภายใน 7 วัน (ไม่ตอบ = ส่งทีมงานชี้ขาด) · ชำระคืน/ลดหนี้นอกระบบ</p>` : "";
    if (!rows && !form) return "";
    return `<div style="margin-top:10px; padding-top:8px; border-top:1px dashed var(--gray-300);">
      <div class="detail-line" style="font-weight:700;">🧾 เคลมหลังตรวจรับ</div>${rows}${form}</div>`;
  }

  async function renderQuality(container, api, noteId) {
    const box = container.querySelector(`[data-gb-quality-box="${CSS.escape(noteId)}"]`);
    if (!box) return;
    box.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
    try {
      box.innerHTML = qualityHtml(await api.get(`/procurement/delivery-notes/${noteId}/quality`));
    } catch (err) {
      box.innerHTML = `<div class="detail-line muted">${esc(errText(err))}</div>`;
    }
  }

  function printDeliveryNote(n) {
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>${esc(n.delivery_note_no)}</title>
      <style>body{font-family:Sarabun,Tahoma,sans-serif;margin:32px;color:#222}h1{font-size:22px;margin:0 0 4px}
      table{width:100%;border-collapse:collapse;margin-top:16px}td,th{border:1px solid #999;padding:8px;text-align:left}
      .grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px}.box{border:1px solid #ccc;padding:10px;border-radius:6px}
      .sign{display:grid;grid-template-columns:1fr 1fr 1fr;gap:24px;margin-top:56px;text-align:center}.muted{color:#666;font-size:13px}
      @media print{button{display:none}}</style></head><body>
      <button onclick="window.print()" style="float:right">พิมพ์</button>
      <h1>ใบส่งสินค้า</h1><div>เลขที่ <strong>${esc(n.delivery_note_no)}</strong> · อ้างอิงใบสั่งซื้อ ${esc(n.po_number)} · วันที่ออก ${dateOnly(n.issued_at)}</div>
      <div class="grid">
        <div class="box"><strong>ผู้ขาย / ผู้ส่ง</strong><br>${esc(n.seller_name)}<br><span class="muted">เลขประจำตัวผู้เสียภาษี ${esc(n.seller_tax_id || "-")}</span></div>
        <div class="box"><strong>ผู้ซื้อ / สถานที่ส่งมอบ</strong><br>${esc(n.buyer_name)}<br>${esc(n.delivery_address)} จ.${esc(n.delivery_province)}<br>
          <span class="muted">ผู้ติดต่อ ${esc(n.contact_name || "-")} โทร ${esc(n.contact_phone || "-")}</span>
          ${n.receiving_snapshot ? `<br><span class="muted">${esc(n.receiving_snapshot.name || "จุดรับของ")}: ${esc(receivingText(n.receiving_snapshot))}</span>` : ""}</div>
      </div>
      <table><thead><tr><th>รายการ</th><th>จำนวน</th><th>ราคาต่อหน่วย${n.pricing_mode === "split" ? "" : " (ส่งถึง)"}</th><th>จำนวนเงิน (บาท)</th></tr></thead>
        <tbody><tr><td>${esc(n.product_description)}${n.spec_code ? `<br><span class="muted">สเปกกลาง ${esc(n.spec_code)} v${esc(n.spec_version)} — ${esc(n.spec_name)}</span>` : ""}</td><td>${qty(n.quantity)} ${esc(n.quantity_unit || "")}</td><td>${money(n.unit_price)}</td><td>${money(n.amount)}</td></tr>
        ${n.pricing_mode === "split" ? `<tr><td>ค่าขนส่งถึง จ.${esc(n.delivery_province)}</td><td>${qty(n.quantity)} ${esc(n.quantity_unit || "")}</td><td>${money(n.transport_unit_charge)}</td><td>${money(n.transport_charge)}</td></tr>
        <tr><th colspan="3">รวม</th><th>${money(Number(n.amount) + Number(n.transport_charge))}</th></tr>` : ""}</tbody></table>
      ${n.spec_code && Array.isArray(n.spec_parameters) && n.spec_parameters.length ? `
        <table><thead><tr><th>คุณสมบัติตามสเปก (ตรวจรับ)</th><th>เกณฑ์</th><th>ผลตรวจรับ</th></tr></thead>
          <tbody>${n.spec_parameters.map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(range(p))}</td><td>☐ ผ่าน ☐ ไม่ผ่าน</td></tr>`).join("")}</tbody></table>
        ${n.spec_standard_reference ? `<p class="muted">อ้างอิง: ${esc(n.spec_standard_reference)}</p>` : ""}` : ""}
      <p class="muted">${n.pricing_mode === "split" ? "ราคากลาง + ค่าขนส่งแยก (Mode A) ตามผลการประมูลรวมออเดอร์ในระบบ AgroLink" : "ราคาเป็นราคาส่งถึงสถานที่ส่งมอบของผู้ซื้อ (รวมค่าขนส่ง) ตามผลการประมูลรวมออเดอร์ในระบบ AgroLink"}${n.carrier_name ? ` · ผู้ขนส่ง: ${esc(n.carrier_name)}` : ""}</p>
      ${(n.shipments || []).filter((x) => x.stop_status !== "failed").map((x) => `<p class="muted">เที่ยวรถ ${esc(x.trip_no)} · รถ ${esc((x.vehicle_snapshot || {}).license_plate || "")} ${esc((x.vehicle_snapshot || {}).plate_province || "")} · คนขับ ${esc((x.driver_snapshot || {}).full_name || "")} โทร ${esc((x.driver_snapshot || {}).phone || "")} · ${qty(x.quantity)} ${esc(n.quantity_unit || "")}</p>`).join("")}
      ${n.dispatch_vehicle_plate || n.dispatch_driver_name ? `<p class="muted">รถ ${esc(n.dispatch_vehicle_plate || "-")} · คนขับ ${esc(n.dispatch_driver_name || "-")} ${n.dispatch_driver_phone ? `โทร ${esc(n.dispatch_driver_phone)}` : ""}</p>` : ""}
      <div class="sign"><div>______________________<br>ผู้ส่งสินค้า</div><div>______________________<br>ผู้ขนส่ง</div><div>______________________<br>ผู้รับสินค้า / วันที่</div></div>
      </body></html>`);
    w.document.close();
  }

  // ------------------------------------------------------------ ผู้ขนส่ง
  function carrierAnnouncementsHtml(list) {
    if (!list.length) return `<div class="empty-state">ยังไม่มีประกาศประมูลรวมออเดอร์ที่เปิดรับข้อเสนอขนส่ง</div>`;
    return list.map((a) => {
      const unit = esc(a.target_unit || "หน่วย");
      const my = a.my_offer && a.my_offer.status === "active" ? a.my_offer : null;
      const myLines = new Map(((a.my_offer && a.my_offer.lines) || []).map((l) => [l.participant_id, l.price]));
      const rows = a.buyers.map((b) => [
        esc(b.org_name),
        `${esc(b.delivery_address)} จ.${esc(b.delivery_province)}${b.receiving_snapshot ? `<br><span class="muted">${esc(receivingText(b.receiving_snapshot))}</span>` : ""}`,
        `${qty(b.quantity)} ${unit}`,
        `<input type="number" min="1" step="0.01" style="max-width:140px;" data-gb-price="${esc(a.auction_id)}" data-participant="${esc(b.participant_id)}" value="${myLines.has(b.participant_id) ? esc(myLines.get(b.participant_id)) : ""}" placeholder="บาท">`,
      ]);
      const o = a.my_offer || {};
      return `
        <div class="item-card" style="grid-column:1/-1;" data-gb-carrier-card="${esc(a.auction_id)}">
          <div class="row"><span class="title">${esc(a.product_description)}</span>
            <span class="badge ${a.is_scheduled ? "status-pending" : "status-active"}">${a.is_scheduled ? "ประกาศล่วงหน้า" : "กำลังประมูล"}</span></div>
          <div class="detail-line">ปริมาณรวม ${qty(a.total_quantity)} ${unit} · ${a.buyers.length} ปลายทาง · สหกรณ์หัวขบวน ${esc(a.lead_org_name || "-")}</div>
          ${specHtml(a.spec, { compact: true })}
          <div class="detail-line muted">ประมูลเริ่ม ${dt(a.starts_at)} · ปิด ${dt(a.closes_at)} (เปิดรับราคา ${span(a.starts_at, a.closes_at)}) — เสนอ/แก้ค่าขนส่งได้จนปิดประมูล</div>
          <div class="detail-line muted">ผู้ขายที่ชนะและเลือกท่านไว้ รับประกันเรียกใช้ไม่น้อยกว่า ${qty(a.transport_min_share_percent || 80)}% ของปริมาณ · ค่าธรรมเนียมแพลตฟอร์ม ${qty(a.platform_fee_percent || 5)}% ของค่าขนส่งที่เรียกเก็บ</div>
          ${my ? `<div class="detail-line" style="font-weight:700; color:var(--green-900);">ข้อเสนอของท่าน: รวม ${money(my.total_price)} บาท (แก้ไขด้านล่างได้)</div>` : ""}
          ${table(["ผู้ซื้อ (ปลายทาง)", "ที่อยู่จัดส่ง", "ปริมาณ", "ค่าขนส่งถึงปลายทาง"], rows)}
          <div class="form-grid" style="margin-top:8px;">
            <div class="field"><label>จังหวัดต้นทาง (รับสินค้า)</label><input type="text" data-gb-origin="${esc(a.auction_id)}" value="${esc(o.origin_province || "")}" maxlength="100"></div>
            <div class="field"><label>ประเภทรถ</label><input type="text" data-gb-vehicle="${esc(a.auction_id)}" value="${esc(o.vehicle_type || "")}" maxlength="100" placeholder="เช่น รถพ่วง 22 ตัน"></div>
            <div class="field"><label>พร้อมรับงานตั้งแต่</label><input type="date" data-gb-from="${esc(a.auction_id)}" value="${esc(o.available_from ? String(o.available_from).slice(0, 10) : "")}"></div>
            <div class="field"><label>หมายเหตุ</label><input type="text" data-gb-note="${esc(a.auction_id)}" value="${esc(o.note || "")}" maxlength="1000"></div>
          </div>
          <div class="action-row">
            <button type="button" class="btn btn-primary btn-sm" data-gb-submit-offer="${esc(a.auction_id)}">${my ? "บันทึกการแก้ไขข้อเสนอ" : "ส่งข้อเสนอค่าขนส่ง"}</button>
            ${my ? `<button type="button" class="btn btn-decline btn-sm" data-gb-withdraw-offer="${esc(a.auction_id)}">ถอนข้อเสนอ</button>` : ""}
          </div>
        </div>`;
    }).join("");
  }

  const CARRIER_ACTIONS = {
    requested: [["accepted", "รับงาน", "btn-approve"], ["declined", "ปฏิเสธ", "btn-decline"]],
    accepted: [["in_transit", "ออกเดินทางแล้ว", "btn-primary"]],
    in_transit: [["delivered", "ส่งครบทุกปลายทางแล้ว", "btn-approve"]],
  };
  // มีแผนเที่ยวรถแล้ว → ออกเดินทาง/ส่งถึง บันทึกที่เที่ยวรถ (ปุ่มระดับงานเหลือเฉพาะรับงาน/ปฏิเสธ)
  const bookingActions = (b) => ((b.trips || []).some((x) => x.status !== "cancelled")
    ? (CARRIER_ACTIONS[b.status] || []).filter(([st]) => !["in_transit", "delivered"].includes(st))
    : (CARRIER_ACTIONS[b.status] || []));
  function carrierBookingsHtml(list) {
    if (!list.length) return `<div class="empty-state">ยังไม่มีงานที่ถูกเรียกใช้</div>`;
    return list.map((b) => `
      <div class="item-card" style="grid-column:1/-1;">
        <div class="row"><span class="title">${esc(b.product_description)}</span>${badge(BK_STATUS, b.status)}</div>
        <div class="detail-line">ผู้ว่าจ้าง: <strong>${esc(b.seller_name)}</strong> · ต้นทาง ${esc(b.origin_province)} · ${qty(b.quantity)} ${esc(b.target_unit || "")} · ค่าขนส่งรวม <strong>${money(b.total_price)} บาท</strong></div>
        <div class="detail-line muted">ค่าธรรมเนียม AgroLink ${qty(b.platform_fee_percent)}% = ${money(b.platform_fee_amount)} บาท · ท่านได้รับสุทธิ ${money(b.carrier_net_amount)} บาท</div>
        ${b.paid_at ? `<div class="detail-line">💰 ${b.payment_method === "ledger"
          ? `ผู้ว่าจ้างจ่ายค่าขนส่งผ่านบัญชี AgroLink แล้ว${b.fee_settled_via === "ledger_auto" ? " — หักค่าธรรมเนียมให้อัตโนมัติแล้ว" : ""}`
          : `ผู้ว่าจ้างบันทึกว่าโอนค่าขนส่งแล้ว ${b.paid_on ? `(${esc(b.paid_on)}${b.payment_ref ? ` อ้างอิง ${esc(b.payment_ref)}` : ""})` : ""} — แจ้งโอนค่าธรรมเนียมที่ส่วนค่าธรรมเนียมด้านล่าง`}</div>` : ""}
        ${b.pickup_note ? `<div class="detail-line muted">นัดรับสินค้า: ${esc(b.pickup_note)}</div>` : ""}
        <div class="detail-line muted">เรียกใช้เมื่อ ${dt(b.requested_at)}</div>
        ${table(["ใบส่งสินค้า", "ผู้รับ", "ที่อยู่", "ผู้ติดต่อ", "ปริมาณ", "ค่าขนส่ง"], b.stops.map((s) => [
          esc(s.delivery_note_no), esc(s.buyer_name),
          `${esc(s.delivery_address)} จ.${esc(s.delivery_province)}${s.receiving_snapshot ? `<br><span class="muted">${esc(receivingText(s.receiving_snapshot))}</span>` : ""}`,
          `${esc(s.contact_name || "-")}<br>${esc(s.contact_phone || "")}`, `${qty(s.quantity)} ${esc(s.quantity_unit || "")}`, money(s.transport_price),
        ]))}
        ${bookingActions(b).length ? `<div class="action-row">${bookingActions(b).map(([st, label, cls]) => `<button type="button" class="btn ${cls} btn-sm" data-gb-booking-status="${esc(b.booking_id)}" data-status="${st}">${label}</button>`).join("")}</div>` : ""}
        ${window.AgroLinkShipmentUI ? AgroLinkShipmentUI.bookingTripsHtml(b) : ""}
      </div>`).join("");
  }

  // ------------------------------------------------------------ ปุ่ม
  function bind(container, { api, toast, reload }) {
    if (!container || container.dataset.gbBound) return;
    container.dataset.gbBound = "1";
    const say = (m, e) => (toast ? toast(m, e) : alert(m));
    const run = async (btn, fn, okMsg) => {
      btn.disabled = true;
      try { await fn(); if (okMsg) say(okMsg); if (reload) await reload(); } catch (err) { say(errText(err), true); btn.disabled = false; }
    };
    container.addEventListener("click", (e) => { const f = e.target.closest("[data-gb-file]"); if (f) window.AgroLinkWorkFile.open({ api, kind: "group_buy_trip", id: f.dataset.gbFile, toast: say, readOnly: true }); });
    container.addEventListener("input", (e) => {
      const fill = e.target.closest("[data-gb-fill-all]");
      const one = e.target.closest("[data-gb-bid-price]");
      const mpCard = e.target.closest("[data-mp-card]");
      if (mpCard) { refreshMembershipTotal(mpCard); return; }
      const split = e.target.closest("[data-gb-product-price], [data-gb-bid-transport]");
      if (split) { refreshSplitTotals(container, split.dataset.gbProductPrice || split.dataset.gbBidTransport); return; }
      if (fill) {
        container.querySelectorAll(`[data-gb-bid-price="${CSS.escape(fill.dataset.gbFillAll)}"]`).forEach((i) => { i.value = fill.value; });
        refreshBidTotals(container, fill.dataset.gbFillAll);
      } else if (one) {
        refreshBidTotals(container, one.dataset.gbBidPrice);
      }
    });
    container.addEventListener("click", async (e) => {
      const t = (sel) => e.target.closest(sel);
      let b;
      if ((b = t("[data-gb-select-offer]"))) {
        const aid = b.dataset.gbSelectOffer;
        await run(b, () => api.post(`/procurement/group-buy-auctions/${aid}/transport-selection`, { offer_id: b.dataset.offerId || null }),
          b.dataset.offerId ? "เลือกผู้ขนส่งไว้แล้ว" : "ยกเลิกการเลือกแล้ว");
      } else if ((b = t("[data-gb-print-dn]"))) {
        const n = cache.notes.find((x) => x.delivery_note_id === b.dataset.gbPrintDn);
        if (n) printDeliveryNote(n);
      } else if ((b = t("[data-gb-dispatch]"))) {
        const f = container.querySelector(`[data-gb-dispatch-form="${CSS.escape(b.dataset.gbDispatch)}"]`);
        if (f) f.style.display = f.style.display === "none" ? "" : "none";
      } else if ((b = t("[data-gb-dispatch-submit]"))) {
        const f = container.querySelector(`[data-gb-dispatch-form="${CSS.escape(b.dataset.gbDispatchSubmit)}"]`);
        const v = (k) => f.querySelector(`[data-df="${k}"]`).value.trim();
        const body = {
          transport_note: v("note") || undefined, vehicle_plate: v("plate") || undefined, driver_name: v("driver") || undefined,
          driver_phone: v("phone") || undefined, eta: v("eta") ? new Date(v("eta")).toISOString() : undefined,
        };
        await run(b, () => api.post(`/procurement/delivery-notes/${b.dataset.gbDispatchSubmit}/dispatch`, body), "บันทึกส่งของออกแล้ว");
      } else if ((b = t("[data-gb-book]"))) {
        const note = prompt("นัดรับสินค้า (สถานที่/วันเวลา) สำหรับผู้ขนส่ง — เว้นว่างได้", "");
        if (note === null) return;
        const ids = Array.from(container.querySelectorAll(`[data-gb-book-pick="${CSS.escape(b.dataset.gbBook)}"]:checked`)).map((i) => i.value);
        if (!ids.length) { say("เลือกใบส่งสินค้าที่จะเรียกใช้ผู้ขนส่งก่อน", true); return; }
        await run(b, () => api.post(`/procurement/group-buys/${b.dataset.gbBook}/transport-booking`, { delivery_note_ids: ids, pickup_note: note || undefined }), "เรียกใช้ผู้ขนส่งแล้ว — รอผู้ขนส่งตอบรับ");
      } else if ((b = t("[data-gb-cancel-booking]"))) {
        if (!confirm("ยกเลิกการเรียกใช้ผู้ขนส่งรายนี้?")) return;
        await run(b, () => api.post(`/procurement/transport-bookings/${b.dataset.gbCancelBooking}/cancel`, {}), "ยกเลิกแล้ว");
      } else if ((b = t("[data-gb-submit-offer]"))) {
        const aid = b.dataset.gbSubmitOffer;
        const q = (attr) => container.querySelector(`[${attr}="${CSS.escape(aid)}"]`);
        const prices = Array.from(container.querySelectorAll(`[data-gb-price="${CSS.escape(aid)}"]`))
          .map((i) => ({ participant_id: i.dataset.participant, price: Number(i.value) }));
        if (prices.some((p) => !(p.price > 0))) { say(ERR.price_required_for_every_destination, true); return; }
        const body = {
          origin_province: q("data-gb-origin").value.trim(), vehicle_type: q("data-gb-vehicle").value.trim() || undefined,
          available_from: q("data-gb-from").value || undefined, note: q("data-gb-note").value.trim() || undefined, prices,
        };
        if (!body.origin_province) { say(ERR.invalid_origin_province, true); return; }
        await run(b, () => api.put(`/procurement/transport/announcements/${aid}/offer`, body), "ส่งข้อเสนอค่าขนส่งแล้ว — ผู้ขายที่เข้าประมูลจะเห็นข้อเสนอนี้");
      } else if ((b = t("[data-gb-withdraw-offer]"))) {
        if (!confirm("ถอนข้อเสนอค่าขนส่งนี้?")) return;
        await run(b, () => api.post(`/procurement/transport/announcements/${b.dataset.gbWithdrawOffer}/offer/withdraw`, {}), "ถอนข้อเสนอแล้ว");
      } else if ((b = t("[data-gb-submit-bid]"))) {
        const key = b.dataset.gbSubmitBid;
        const prices = Array.from(container.querySelectorAll(`[data-gb-bid-price="${CSS.escape(key)}"]`))
          .map((i) => ({ participant_id: i.dataset.participant, delivered_unit_price: Number(i.value) }));
        if (prices.some((p) => !(p.delivered_unit_price > 0))) { say("ใส่ราคาส่งถึงให้ครบทุกผู้ซื้อ", true); return; }
        const total = Array.from(container.querySelectorAll(`[data-gb-bid-price="${CSS.escape(key)}"]`)).reduce((t2, i) => t2 + Number(i.dataset.qty), 0);
        b.disabled = true;
        try {
          const r = await api.post(`/procurement/auctions/${key}/bids`, { destination_prices: prices, bid_quantity: total });
          say(r.is_leading === undefined ? "ส่งราคาเสนอแล้ว" : (r.is_leading ? "ส่งราคาแล้ว — ขณะนี้ท่านเสนอต้นทุนรวมต่ำสุด" : "ส่งราคาแล้ว — ยังมีผู้เสนอต้นทุนรวมต่ำกว่า"));
          if (reload) await reload();
        } catch (err) { say(errText(err), true); b.disabled = false; }
      } else if ((b = t("[data-gb-supply-submit]"))) {
        const key = b.dataset.gbSupplySubmit;
        const a = cache.announcements[key] || {};
        const split = a.pricing_mode === "split";
        const f = (k) => (container.querySelector(`[data-gb-supply="${k}"][data-key="${CSS.escape(key)}"]`) || {}).value;
        const lines = Array.from(container.querySelectorAll(`[data-gb-supply-price="${CSS.escape(key)}"]`))
          .filter((i) => i.value !== "")
          .map((i) => (split ? { participant_id: i.dataset.participant, transport_unit_price: Number(i.value) }
            : { participant_id: i.dataset.participant, delivered_unit_price: Number(i.value) }));
        if (!lines.length) { say("ใส่ราคาอย่างน้อย 1 ปลายทางที่คลังนี้ส่งได้", true); return; }
        const offerId = (container.querySelector(`[data-gb-supply-offer-id="${CSS.escape(key)}"]`) || {}).value || undefined;
        await run(b, () => api.put(`/procurement/group-buy-auctions/${key}/supply-offers`, {
          offer_id: offerId, warehouse_name: (f("name") || "").trim(), warehouse_province: (f("province") || "").trim(),
          capacity_qty: Number(f("capacity")), min_qty: f("min") ? Number(f("min")) : null,
          product_unit_price: split ? Number(f("product")) : undefined, lines,
        }), offerId ? "แก้ข้อเสนอคลังแล้ว" : "บันทึกข้อเสนอคลังแล้ว — เพิ่มคลังอื่นได้");
      } else if ((b = t("[data-gb-supply-edit]"))) {
        const key = b.dataset.gbSupplyEdit;
        const o = ((cache.announcements[key] || {}).my_supply_offers || []).find((x) => x.offer_id === b.dataset.offer);
        if (!o) return;
        const set = (k, v) => { const el = container.querySelector(`[data-gb-supply="${k}"][data-key="${CSS.escape(key)}"]`); if (el) el.value = v ?? ""; };
        set("name", o.warehouse_name); set("province", o.warehouse_province); set("capacity", o.capacity_qty); set("min", o.min_qty); set("product", o.product_unit_price);
        const byP = new Map(o.lines.map((l) => [l.participant_id, l]));
        container.querySelectorAll(`[data-gb-supply-price="${CSS.escape(key)}"]`).forEach((i) => {
          const l = byP.get(i.dataset.participant);
          i.value = l ? (o.product_unit_price != null ? l.transport_unit_price : l.delivered_unit_price) : "";
        });
        container.querySelector(`[data-gb-supply-offer-id="${CSS.escape(key)}"]`).value = o.offer_id;
        say(`กำลังแก้ ${o.warehouse_name} — กด "บันทึกข้อเสนอคลังนี้"`);
      } else if ((b = t("[data-gb-supply-reset]"))) {
        const box = container.querySelector(`[data-gb-supply-box="${CSS.escape(b.dataset.gbSupplyReset)}"]`);
        box.querySelectorAll("input").forEach((i) => { i.value = ""; });
      } else if ((b = t("[data-gb-supply-withdraw]"))) {
        if (!confirm("ถอนข้อเสนอคลังนี้?")) return;
        await run(b, () => api.post(`/procurement/group-buy-auctions/${b.dataset.gbSupplyWithdraw}/supply-offers/${b.dataset.offer}/withdraw`, {}), "ถอนข้อเสนอแล้ว");
      } else if ((b = t("[data-gb-fill-quote]"))) {
        const key = b.dataset.gbFillQuote;
        container.querySelectorAll(`[data-gb-bid-transport="${CSS.escape(key)}"]`).forEach((i) => { if (i.dataset.quote) i.value = i.dataset.quote; });
        refreshSplitTotals(container, key);
      } else if ((b = t("[data-gb-submit-split-bid]"))) {
        const key = b.dataset.gbSubmitSplitBid;
        const product = Number(container.querySelector(`[data-gb-product-price="${CSS.escape(key)}"]`).value);
        const inputs = Array.from(container.querySelectorAll(`[data-gb-bid-transport="${CSS.escape(key)}"]`));
        if (!(product > 0)) { say(ERR.invalid_product_unit_price, true); return; }
        if (inputs.some((i) => i.value === "" || !(Number(i.value) >= 0))) { say(ERR.invalid_transport_unit_price, true); return; }
        const total = inputs.reduce((t2, i) => t2 + Number(i.dataset.qty), 0);
        b.disabled = true;
        try {
          const r = await api.post(`/procurement/auctions/${key}/bids`, {
            product_unit_price: product, bid_quantity: total,
            destination_prices: inputs.map((i) => ({ participant_id: i.dataset.participant, transport_unit_price: Number(i.value) })),
          });
          say(r.is_leading === undefined ? "ส่งราคาเสนอแล้ว" : (r.is_leading ? "ส่งราคาแล้ว — ขณะนี้ท่านเสนอต้นทุนรวมต่ำสุด" : "ส่งราคาแล้ว — ยังมีผู้เสนอต้นทุนรวมต่ำกว่า"));
          if (reload) await reload();
        } catch (err) { say(errText(err), true); b.disabled = false; }
      } else if ((b = t("[data-gb-award-approve]"))) {
        if (!confirm("อนุมัติต้นทุนนี้? เมื่อหัวขบวนยืนยันแผนกลุ่ม ระบบจะออกใบสั่งซื้อในนามสหกรณ์ของท่าน")) return;
        await run(b, () => api.post(`/procurement/group-buys/${b.dataset.gbAwardApprove}/award/decision`, { decision: "approve" }), "อนุมัติแล้ว");
      } else if ((b = t("[data-gb-award-decline]"))) {
        const note = prompt("เหตุผลที่ไม่อนุมัติ (หัวขบวนและผู้ขายจะเห็น)");
        if (!note || !note.trim()) return;
        await run(b, () => api.post(`/procurement/group-buys/${b.dataset.gbAwardDecline}/award/decision`, { decision: "decline", note: note.trim() }), "บันทึกว่าไม่อนุมัติแล้ว");
      } else if ((b = t("[data-gb-seller-accept]"))) {
        if (!confirm("ยืนยันขายตามปริมาณที่เหลือในราคาเดิม?")) return;
        await run(b, () => api.post(`/procurement/group-buys/${b.dataset.gbSellerAccept}/award/seller-decision`, { accept: true }), "ยืนยันแล้ว — รอหัวขบวนยืนยันแผนกลุ่ม");
      } else if ((b = t("[data-gb-seller-decline]"))) {
        const note = prompt("เหตุผลที่ไม่ขายตามปริมาณที่เหลือ (ผลประมูลจะถูกยกเลิก)");
        if (note === null) return;
        await run(b, () => api.post(`/procurement/group-buys/${b.dataset.gbSellerDecline}/award/seller-decision`, { accept: false, note: note.trim() || undefined }), "ยกเลิกผลประมูลแล้ว");
      } else if ((b = t("[data-gb-award-confirm]"))) {
        if (!confirm("ยืนยันแผนกลุ่ม? ระบบจะออกสัญญา ใบสั่งซื้อ และใบส่งสินค้าให้ผู้ซื้อที่อนุมัติทุกราย")) return;
        await run(b, () => api.post(`/procurement/group-buys/${b.dataset.gbAwardConfirm}/award/confirm`, {}), "ยืนยันแผนกลุ่มแล้ว — ออกเอกสารให้ผู้ซื้อแต่ละรายแล้ว");
      } else if ((b = t("[data-gb-print-statement]"))) {
        const aw = cacheAwards[b.dataset.gbPrintStatement];
        if (aw) printStatement(aw);
      } else if ((b = t("[data-gb-quality]"))) {
        const id = b.dataset.gbQuality;
        const box = container.querySelector(`[data-gb-quality-box="${CSS.escape(id)}"]`);
        if (box && box.innerHTML.trim()) { box.innerHTML = ""; return; }
        await renderQuality(container, api, id);
      } else if ((b = t("[data-gb-q-weigh]")) || (b = t("[data-gb-q-sample]")) || (b = t("[data-gb-q-result]"))
        || (b = t("[data-gb-seal-ack]")) || (b = t("[data-gb-q-decide]"))) {
        const id = b.dataset.note;
        const q = (sel) => container.querySelector(`${sel}[data-note="${CSS.escape(id)}"]`);
        const val = (sel) => { const el = q(sel); return el ? el.value.trim() : ""; };
        let call; let ok;
        if (b.dataset.gbQWeigh) {
          if (val('[data-qw="qty"]') === "") { say("กรอกปริมาณสุทธิ", true); return; }
          call = () => api.post(`/procurement/delivery-notes/${id}/weighings`, {
            stage: b.dataset.gbQWeigh, net_quantity: Number(val('[data-qw="qty"]')), method: val('[data-qw="method"]'),
            ticket_no: val('[data-qw="ticket"]') || null, weighbridge: val('[data-qw="bridge"]') || null, evidence_url: val('[data-qw="url"]') || null,
          });
          ok = "บันทึกน้ำหนักแล้ว";
        } else if (b.dataset.gbQSample) {
          call = () => api.post(`/procurement/delivery-notes/${id}/samples`, {
            stage: b.dataset.gbQSample, seal_no: val('[data-qs="seal"]'), kept_by: val('[data-qs="kept"]'), witness_name: val('[data-qs="witness"]') || null,
          });
          ok = "บันทึกตัวอย่างแล้ว — ให้อีกฝ่ายกดรับทราบเลขซีล";
        } else if (b.hasAttribute("data-gb-q-result")) {
          const values = {};
          container.querySelectorAll(`[data-qr][data-note="${CSS.escape(id)}"]`).forEach((i) => { if (i.value.trim() !== "") values[i.dataset.qr] = Number(i.value); });
          const agreed = !!(q("[data-qr-agreed]") && q("[data-qr-agreed]").checked);
          call = () => api.post(`/procurement/delivery-notes/${id}/quality-results`, {
            values, tested_by: agreed ? "lab" : val("[data-qr-by]"), lab_name: val("[data-qr-lab]") || null, sample_id: val("[data-qr-sample]") || null,
            report_url: val("[data-qr-url]") || null, agreed_lab: agreed,
          });
          ok = "บันทึกผลตรวจแล้ว";
        } else if (b.dataset.gbSealAck) {
          call = () => api.post(`/procurement/quality-samples/${b.dataset.gbSealAck}/acknowledge`, {});
          ok = "รับทราบเลขซีลแล้ว";
        } else {
          const action = b.dataset.gbQDecide;
          let note = null;
          if (action === "dispute") { note = prompt("เหตุผลที่ขอเจรจา (ผู้ซื้อจะเห็น เช่น ผลของเราต่างกัน ขอส่งแล็บกลาง)"); if (!note || !note.trim()) return; }
          if (action === "accept" && !confirm("ยอมรับผลการตรวจรับ? ยอมรับแล้วแก้ไม่ได้ และวางบิลตามยอดนี้")) return;
          if (action === "waive") { if (!confirm("ยอมรับสินค้าโดยไม่หักราคาคุณภาพ? (ปริมาณที่จ่ายยังเป็นไปตามน้ำหนัก) แก้ไม่ได้")) return; note = prompt("หมายเหตุ (ถ้ามี)") || null; }
          call = () => api.post(`/procurement/delivery-notes/${id}/quality-decision`, { action, note });
          ok = { accept: "ยอมรับผลการตรวจรับแล้ว", dispute: "ส่งคำขอเจรจาแล้ว", waive: "ยอมรับโดยไม่หักราคาคุณภาพแล้ว" }[action];
        }
        b.disabled = true;
        try { await call(); say(ok); await renderQuality(container, api, id); } catch (err) { say(errText(err), true); b.disabled = false; }
      } else if ((b = t("[data-gb-dp-send]")) || (b = t("[data-gb-dp-respond]")) || (b = t("[data-gb-dp-escalate]"))
        || (b = t("[data-gb-claim-new]")) || (b = t("[data-gb-claim-act]"))) {
        const id = b.dataset.note || b.dataset.gbDpEscalate || b.dataset.gbClaimNew;
        const q = (sel) => container.querySelector(`${sel}[data-note="${CSS.escape(id)}"]`);
        const val = (sel) => { const el = q(sel); return el ? el.value.trim() : ""; };
        let call; let ok;
        if (b.dataset.gbDpSend) {
          const kind = b.dataset.gbDpSend;
          const body = { kind, message: val('[data-dp="msg"]') || null };
          if (kind === "message" && !body.message) { say("พิมพ์ข้อความก่อน", true); return; }
          if (kind === "price_proposal") { body.unit_price = Number(val('[data-dp="price"]')); body.quantity = Number(val('[data-dp="qty"]')); }
          if (kind === "return_proposal") {
            if (!val('[data-dp="ret"]')) { say("กรอกปริมาณที่จะคืน", true); return; }
            body.return_quantity = Number(val('[data-dp="ret"]'));
            if (val('[data-dp="price"]')) body.unit_price = Number(val('[data-dp="price"]'));
          }
          if (kind === "lab_proposal") { body.lab_name = val('[data-dp="lab"]'); body.lab_contact = val('[data-dp="labc"]') || null; }
          call = () => api.post(`/procurement/delivery-notes/${id}/dispute/events`, body);
          ok = kind === "message" ? "ส่งข้อความแล้ว" : "ส่งข้อเสนอแล้ว — รออีกฝ่ายตอบ";
        } else if (b.dataset.gbDpRespond) {
          const accept = b.dataset.accept === "1";
          let note = null;
          if (accept) { if (!confirm("ยอมรับข้อเสนอนี้? ถ้าเป็นราคา/คืนสินค้า ผลการตรวจรับจะสิ้นสุดทันทีและแก้ไม่ได้")) return; } else {
            note = prompt("เหตุผลที่ไม่ยอมรับ (อีกฝ่ายจะเห็น)"); if (!note || !note.trim()) return;
          }
          call = () => api.post(`/procurement/dispute-events/${b.dataset.gbDpRespond}/respond`, { accept, note });
          ok = accept ? "ยอมรับข้อเสนอแล้ว" : "ตอบไม่ยอมรับแล้ว";
        } else if (b.dataset.gbDpEscalate) {
          const note = prompt("เหตุผลที่ส่งทีมงาน AgroLink ชี้ขาด (อย่างน้อย 5 ตัวอักษร)");
          if (!note || note.trim().length < 5) return;
          call = () => api.post(`/procurement/delivery-notes/${id}/dispute/escalate`, { note });
          ok = "ส่งทีมงานชี้ขาดแล้ว";
        } else if (b.dataset.gbClaimNew) {
          call = () => api.post(`/procurement/delivery-notes/${id}/claims`, {
            claim_type: val('[data-cl="type"]'), amount: Number(val('[data-cl="amount"]')), evidence_url: val('[data-cl="url"]') || null, reason: val('[data-cl="reason"]'),
          });
          ok = "ยื่นเคลมแล้ว — ผู้ขายตอบภายใน 7 วัน";
        } else {
          const act = b.dataset.gbClaimAct;
          const cid = b.dataset.claim;
          if (act === "escalate") {
            const note = prompt("เหตุผลที่ส่งทีมงานชี้ขาด"); if (!note || note.trim().length < 5) return;
            call = () => api.post(`/procurement/quality-claims/${cid}/escalate`, { note });
          } else if (act === "close") {
            if (!confirm("ปิดเคลมนี้?")) return;
            call = () => api.post(`/procurement/quality-claims/${cid}/close`, {});
          } else {
            let amount; let note = null;
            if (act === "partial") { amount = Number(prompt("จำนวนเงินที่ยอมรับ (บาท)")); if (!(amount > 0)) return; }
            if (act !== "accept") { note = prompt("เหตุผล (ผู้ซื้อจะเห็น)"); if (!note || !note.trim()) return; }
            call = () => api.post(`/procurement/quality-claims/${cid}/respond`, { action: act, amount, note });
          }
          ok = { accept: "ยอมรับเคลมแล้ว", partial: "ยอมรับบางส่วนแล้ว", reject: "ปฏิเสธเคลมแล้ว", escalate: "ส่งทีมงานชี้ขาดแล้ว", close: "ปิดเคลมแล้ว" }[act];
        }
        b.disabled = true;
        try { await call(); say(ok); await renderQuality(container, api, id); } catch (err) { say(errText(err), true); b.disabled = false; }
      } else if ((b = t("[data-gb-fee-report]"))) {
        const id = b.dataset.gbFeeReport;
        const f = (k) => (container.querySelector(`[data-fee-f="${k}"][data-fee="${CSS.escape(id)}"]`).value || "").trim();
        await run(b, () => api.post(`/procurement/${b.dataset.feeKind === "transport" ? "transport-fees" : "seller-fees"}/${id}/report`, {
          paid_on: f("paid_on"), bank_ref: f("bank_ref"), evidence_url: f("evidence_url") || null, note: f("note") || null,
        }), "แจ้งโอนแล้ว — รอทีมงาน AgroLink ตรวจยอด");
      } else if ((b = t("[data-gb-membership-pay]"))) {
        const card = b.closest("[data-mp-card]");
        const v = (k) => (card.querySelector(`[data-mp="${k}"]`).value || "").trim();
        const ids = Array.from(card.querySelectorAll("[data-mp-vehicle]:checked")).map((i) => i.value);
        if (!ids.length) { say("เลือกรถที่จะชำระค่าสมาชิกก่อน", true); return; }
        await run(b, () => api.post("/procurement/carrier-membership/payments", {
          plan: v("plan"), periods: Number(v("periods")), vehicle_ids: ids, paid_on: v("paid_on"), bank_ref: v("bank_ref"), evidence_url: v("evidence_url") || null,
        }), "แจ้งโอนค่าสมาชิกแล้ว — รอทีมงาน AgroLink ตรวจยอด");
      } else if ((b = t("[data-gb-pay-booking]"))) {
        const id = b.dataset.gbPayBooking;
        if (b.dataset.method === "ledger") {
          if (!confirm("จ่ายค่าขนส่งจากบัญชี AgroLink ของท่านให้ผู้ขนส่งเต็มจำนวน? (ระบบหักค่าธรรมเนียมขนส่งจากฝั่งผู้ขนส่งเอง)")) return;
          await run(b, () => api.post(`/procurement/transport/bookings/${id}/pay`, { method: "ledger" }), "จ่ายค่าขนส่งแล้ว");
        } else {
          const ref = prompt("เลขอ้างอิงการโอนค่าขนส่ง (เช่น เลขที่รายการธนาคาร)");
          if (!ref || !ref.trim()) return;
          const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
          await run(b, () => api.post(`/procurement/transport/bookings/${id}/pay`, { method: "offline", bank_ref: ref.trim(), paid_on: today }), "บันทึกการโอนค่าขนส่งแล้ว");
        }
      } else if ((b = t("[data-gb-booking-status]"))) {
        const st = b.dataset.status;
        if (st === "declined" && !confirm("ปฏิเสธงานนี้?")) return;
        await run(b, () => api.post(`/procurement/transport/bookings/${b.dataset.gbBookingStatus}/status`, { status: st }), "อัปเดตสถานะงานแล้ว");
      }
    });
  }

  const setNotes = (notes) => { cache.notes = notes || []; };

  return {
    awardHtml, awardsSellerHtml, setNotes, fillAnnouncements, announcementHtml, deliveryNotesHtml, carrierAnnouncementsHtml,
    carrierBookingsHtml, printDeliveryNote, bind, errText, receivingText, specHtml, VEHICLE_TH, trackingHtml, noteById, sellerFeesHtml, transportFeesHtml, carrierMembershipHtml, refreshMembershipTotal, qualityButtonHtml,
  };
})();
