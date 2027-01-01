// งานเรียกรถจากสมาชิก (Transport Network ระยะ 1 ส่วนที่ 2 · backend /transport-network/carrier/* · grant_transport_network_p2.sql)
// งานที่เปิดรับ: ราคาระบบ = กดรับงาน (รายแรกได้) · เปิดเสนอราคา = ใส่ราคาของตน · เห็นค่าธรรมเนียม AgroLink และยอดสุทธิก่อนรับ
// งานของฉัน: กำหนดรถ + คนขับ (ทะเบียนเดิม) → รับสินค้า → ออกเดินทาง → ส่งถึง · บันทึกว่าได้รับค่าขนส่งแล้ว
// ลิงก์คนขับรายเที่ยว (grant_transport_network_p4.sql): ส่งให้คนขับทาง LINE/SMS → คนขับอัปเดตสถานะ อุณหภูมิ และแชร์ตำแหน่งเอง
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkLogisticsAPI, escapeHtml, toast)
(function transportJobs() {
  const el = document.getElementById("tnJobsPage");
  if (!el) return;
  const CARGO = { seafood: "อาหารทะเล", chicken: "ไก่สด", pork: "เนื้อหมู", vegetable_fruit: "ผักผลไม้", frozen: "อาหารแช่แข็ง",
    rice_produce: "ข้าว/สินค้าเกษตร", fertilizer_input: "ปุ๋ย/วัสดุการเกษตร", drinking_water: "น้ำดื่ม", ice: "น้ำแข็ง", building: "วัสดุก่อสร้าง", other: "อื่น ๆ" };
  const STATUS = { assigned: ["ได้งานแล้ว — กำหนดรถ/คนขับ", "status-pending"], picked_up: ["รับสินค้าแล้ว", "status-active"], in_transit: ["กำลังขนส่ง", "status-active"],
    delivered: ["ส่งถึงแล้ว", "status-approved"], completed: ["ผู้รับยืนยันแล้ว", "status-approved"], cancelled: ["ผู้เรียกรถยกเลิก", "status-declined"] };
  const NEXT = { assigned: ["picked_up", "✅ รับสินค้าแล้ว"], picked_up: ["in_transit", "🚚 ออกเดินทาง"], in_transit: ["delivered", "📍 ส่งถึงแล้ว"] };
  const ERR = { temp_required: "งานนี้มีของเย็น ให้คนขับวัดอุณหภูมิและบันทึกผ่านลิงก์งานของคนขับ", staff_permission_denied: "บทบาทของท่านทำรายการนี้ไม่ได้ — ติดต่อผู้ดูแลบัญชีองค์กร", job_taken: "มีผู้ขนส่งรายอื่นรับงานนี้ไปแล้ว", regular_first: "ช่วงนี้รถประจำของพื้นที่เสนอราคาก่อน ลองใหม่เมื่อครบเวลา", transport_membership_required: "ต้องเป็นสมาชิกผู้ขนส่งที่ใช้งานอยู่ก่อนรับงานใหม่",
    not_transport_member: "บัญชีนี้ยังไม่ผ่านการยืนยันบทบาทผู้ขนส่ง", driver_license_expired: "ใบขับขี่ของคนขับหมดอายุ",
    return_check_required: "งานเที่ยวกลับ: ตรวจเอกสารและอุณหภูมิของสินค้าก่อน จากลิงก์คนขับของคิว", return_clean_required: "งานเที่ยวกลับ: ล้างรถและบันทึกรูปก่อนรับของ", return_truck_locked: "งานเที่ยวกลับผูกกับรถคันนี้ที่ผ่านการตรวจแล้ว เปลี่ยนคันได้ทางแจ้งเหตุขัดข้องและรถสำรอง",
    vehicle_not_assigned: "กำหนดรถและคนขับก่อน", driver_not_assigned: "กำหนดคนขับก่อนรับสินค้า", delivery_proof_required: "ต้องมีหลักฐานส่งมอบก่อน — ให้คนขับถ่ายรูปหรือให้ผู้รับลงลายเซ็นจากลิงก์คนขับ", vehicle_required: "เลือกรถที่จะไปแทน", vehicle_not_eligible: "รถคันนี้ไม่ผ่านเงื่อนไขของงาน (ขนาด ความจุ เอกสาร หรือเป็นรถเดิม)", change_reason_required: "กรอกเหตุผลที่เปลี่ยนรถ", job_not_assignable: "งานนี้จบแล้ว", job_reserved: "งานนี้กำลังเสนอให้ผู้มีสิทธิ์ก่อนอยู่ — จะขึ้นที่นี่เมื่อไม่มีผู้รับ", invalid_transition: "ทำตามลำดับ: รับสินค้า → ออกเดินทาง → ส่งถึง", job_not_open: "งานนี้ปิดรับแล้ว",
    vehicle_not_found: "ไม่พบรถ", driver_not_found: "ไม่พบคนขับ", invalid_input: "ข้อมูลไม่ถูกต้อง", job_not_active: "งานนี้จบหรือยกเลิกแล้ว",
    transport_fee_overdue: "มีค่าธรรมเนียม AgroLink ค้างชำระเกินกำหนด — ชำระก่อนจึงรับงานใหม่ได้", charge_not_due: "มีรายการที่แจ้งโอน/ชำระไปแล้ว" };
  const FEE_ST = { due: ["รอชำระ", "status-pending"], reported: ["แจ้งโอนแล้ว รอตรวจ", "status-active"], paid: ["ชำระแล้ว", "status-approved"], waived: ["ยกเว้น", "status-declined"] };
  const thMonth = (m) => { const [y, mo] = m.split("-").map(Number); return new Date(y, mo - 1, 1).toLocaleDateString("th-TH", { month: "long", year: "numeric" }); };
  let feeMonth = "";
  const W = { overweight: (w) => `น้ำหนักสินค้า ${w.weight_tons} ตัน เกินความจุรถ ${w.capacity_ton} ตัน` };   // งานเก่าที่บันทึกคำเตือนไว้
  const money = (v) => (v === null || v === undefined ? "–" : Number(v).toLocaleString("th-TH", { maximumFractionDigits: 2 }));
  const dt = (v) => (v ? new Date(v).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" }) : "–");
  const F = window.AgroLinkFleet;
  const MS = window.AgroLinkMultiStop;
  const FI = window.AgroLinkFinance;   // การเงินขนส่ง (ช่วง 9)
  const BD = window.AgroLinkBorder;   // งานข้ามแดน (ช่วง 8)
  const RG = window.AgroLinkRig;   // หัวลาก หาง ตู้ (ช่วง 7)
  const errText = (e) => MS.errText(e) || (F && F.errorText(e && e.body)) || ERR[(e && e.body && e.body.error) || (e && e.message)] || (e && e.message) || "ไม่สำเร็จ";
  const warnText = (w) => (W[w.code] ? W[w.code](w) : (F && F.warningText(w)) || w.code);
  let fleet = { vehicles: [], drivers: [], equipment: [] };
  const fits = (j) => (v) => v.status === "active" && (j.rig ? v.body_type === "tractor" : v.body_type !== "tractor");   // งานหัวลากใช้เฉพาะหัวลาก
  const driverUrl = (tok) => new URL(`../driver-work.html#t=${encodeURIComponent(tok)}`, window.location.href).href;
  const tm = (v) => new Date(v).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
  function driverLine(j) {
    if (!j.driver_token) return "";
    const url = driverUrl(j.driver_token);
    const msg = `งานขนส่ง ${j.job_no} (${j.cargo_desc}) — เปิดลิงก์นี้เพื่อดูที่อยู่ นำทาง อัปเดตสถานะ และแชร์ตำแหน่ง: ${url}`;
    return `<div class="detail-line" style="margin-top:6px;">📱 <strong>ลิงก์คนขับ</strong> ${j.driver_opened_at ? `<span class="badge status-approved">คนขับเปิดแล้ว ${tm(j.driver_opened_at)}</span>` : '<span class="badge status-pending">คนขับยังไม่เปิด</span>'}
        <button type="button" class="btn btn-ghost btn-sm" data-dcopy="${escapeHtml(url)}">คัดลอก</button>
        <a class="btn btn-ghost btn-sm" href="https://line.me/R/msg/text/?${encodeURIComponent(msg)}" target="_blank" rel="noopener">ส่งทาง LINE</a>
        <a class="btn btn-ghost btn-sm" href="sms:${escapeHtml(j.driver ? j.driver.phone : "")}?body=${encodeURIComponent(msg)}">SMS</a>
        <button type="button" class="btn btn-ghost btn-sm" data-dreset="${j.job_id}">ออกลิงก์ใหม่</button></div>`;
  }
  function trailLine(j) {
    const temps = (j.events || []).filter((e) => e.temp_c !== null && e.temp_c !== undefined);
    const T = { picked_up: "รับสินค้า", in_transit: "ออกเดินทาง", delivered: "ส่งถึง" };
    return `${j.location ? `<div class="detail-line">📍 ตำแหน่งล่าสุด ${tm(j.location.at)} ·
        <a href="https://www.google.com/maps?q=${j.location.lat},${j.location.lng}" target="_blank" rel="noopener">ดูบนแผนที่</a></div>` : ""}
      ${temps.length ? `<div class="detail-line">🌡 อุณหภูมิที่คนขับบันทึก: ${temps.map((e) => `${escapeHtml(T[e.status] || e.status)} ${e.temp_c}°C`).join(" · ")}</div>` : ""}`;
  }

  const when = (j) => `${escapeHtml(j.pickup_date)}${j.pickup_time_from ? ` ${escapeHtml(j.pickup_time_from)}${j.pickup_time_to ? `–${escapeHtml(j.pickup_time_to)}` : ""}` : ""}`;
  const temp = (j) => (j.volume_cbm ? ` · ${money(j.volume_cbm)} ลบ.ม.` : "") + (j.temp_min_c !== null && j.temp_min_c !== undefined ? ` · ❄️ ${j.temp_min_c}–${j.temp_max_c}°C` : "");
  /** ค่ารวบรวมสินค้าเป็นรายได้ของผู้ขนส่ง รวมในค่าขนส่งแล้ว (งานแข่งราคาบวกให้ตอนได้งาน) · ร้านที่นำมาส่งที่คิวรถเองไม่คิด */
  const gather = (j, bidding = false) => { const g = j.gather; if (!g) return ""; const self = g.sales.filter((s) => s.self); return `${g.amount ? `<div class="detail-line">${bidding ? `บวกค่ารวบรวมสินค้าให้อีก <strong>${money(g.amount)} บาท</strong> เมื่อได้งาน เสนอราคาเฉพาะค่าขนส่ง` : `รวมค่ารวบรวมสินค้า ${money(g.amount)} บาทแล้ว`}</div>` : ""}${self.map((s) => `<div class="detail-line">📦 ${escapeHtml(s.seller)} นำของมาส่งที่คิวรถเอง ไม่คิดค่ารวบรวม${s.can_undo && j.status === "assigned" ? ` <button type="button" class="btn btn-ghost btn-sm" data-gather="${j.job_id}" data-sale="${s.sale_id}">ร้านไม่ได้นำมา ไปรับเอง</button>` : ""}</div>`).join("")}`; };
  function openCard(j) {
    const bidding = j.pricing_mode === "bidding";
    return `<div class="item-card" data-open="${j.job_id}">
      <div class="row"><span class="title">${escapeHtml(j.job_no)} · ${escapeHtml(j.cargo_desc)}</span>
        <span class="badge ${j.backup || bidding ? "status-pending" : "status-active"}">${j.backup ? "🚚 ต้องการรถสำรอง" : bidding ? "เปิดเสนอราคา" : j.contract_no ? "ราคาตามสัญญา" : "ราคาระบบ"}</span></div>
      ${j.backup ? `<div class="detail-line"><strong>รถใหม่ต้องถึง${j.backup.after_pickup ? "จุดนัดถ่ายสินค้า" : "จุดรับ"}ภายใน ${dt(j.backup.pickup_at)}</strong></div>` : ""}
      <div class="detail-line">${escapeHtml(j.origin_province)} → ${escapeHtml(j.dest_province)} · ${money(j.distance_km)} กม. · ${money(j.weight_tons)} ตัน · ${escapeHtml(CARGO[j.cargo_type] || j.cargo_type)}${temp(j)}</div>
      ${MS.summary(j.multi)}${RG.board(j.rig)}${BD.board(j.border)}
      <div class="detail-line">รถ ${escapeHtml(j.vehicle_name)} · รับสินค้า ${when(j)} · ผู้เรียกรถ ${escapeHtml(j.requester_name || "")}</div>
      ${j.requirements ? `<div class="detail-line muted">ข้อกำหนด: ${escapeHtml(j.requirements)}</div>` : ""}
      <div class="detail-line" style="font-weight:700;">${bidding ? "ราคาอ้างอิง" : "ค่าขนส่ง"} ${money(j.system_price)} บาท
        <span style="font-weight:400;">· ค่าธรรมเนียม AgroLink ${money(j.fee_estimate.fee_percent)}% = ${money(j.fee_estimate.fee_amount)} · สุทธิ ${money(j.net_estimate)} บาท${j.fee_cage ? ` · ถ้าใช้รถคอกขนสินค้าเกษตร คิด ${money(j.fee_cage.fee_percent)}% สุทธิ ${money(j.system_price-j.fee_cage.fee_amount)} บาท` : ""}${j.fee_other ? ` (${j.truck_tier === "regular" ? "ใช้รถประจำ · ถ้าใช้รถทั่วไป" : "ใช้รถทั่วไป · ถ้าใช้รถประจำ"} ${money(j.fee_other.fee_percent)}%)` : ""}
        · ${j.payer === "receiver" ? "ผู้รับสินค้าจ่าย" : "ผู้เรียกรถจ่าย"} (${j.payment_method === "cash" ? "เงินสดเมื่อส่งถึง" : "โอน"})</span></div>
      ${gather(j, bidding)}${FI.jobLine(j)}
      ${j.regular_until ? `<div class="detail-line">⏱ ${j.can_bid ? `<span class="badge status-approved">รถประจำเสนอราคาได้ก่อน</span> ถึง ${dt(j.regular_until)}` : `<span class="badge status-pending">รถประจำของพื้นที่เสนอก่อน</span> ท่านเสนอราคาได้ตั้งแต่ ${dt(j.regular_until)}`}</div>` : ""}
      <div class="action-row">${bidding && !j.can_bid ? "" : bidding
    ? `<input type="number" min="1" step="1" data-bid-price="${j.job_id}" placeholder="ราคาของท่าน (บาท)" value="${j.my_bid && j.my_bid.status === "active" ? j.my_bid.price : ""}" style="max-width:180px;">
           <input data-bid-note="${j.job_id}" maxlength="300" placeholder="หมายเหตุ (ไม่บังคับ)" style="max-width:260px;">
           <button type="button" class="btn btn-primary btn-sm" data-bid="${j.job_id}">${j.my_bid && j.my_bid.status === "active" ? "แก้ราคาเสนอ" : "เสนอราคา"}</button>
           ${j.my_bid && j.my_bid.status === "active" ? `<button type="button" class="btn btn-ghost btn-sm" data-withdraw="${j.job_id}">ถอนข้อเสนอ</button>` : ""}
           ${j.bid_closes_at ? `<span class="detail-line muted">ปิดรับ ${dt(j.bid_closes_at)}</span>` : ""}`
    : `${j.backup ? `<select data-bveh="${j.job_id}" aria-label="รถที่จะไปแทน" style="max-width:220px;"><option value="">— เลือกรถที่จะไปแทน —</option>${fleet.vehicles.filter(fits(j)).map((v) => `<option value="${v.carrier_vehicle_id}">${escapeHtml(v.license_plate)}${v.capacity_ton ? ` (${money(v.capacity_ton)} ตัน)` : ""}</option>`).join("")}</select>` : ""}<button type="button" class="btn btn-approve btn-sm" data-accept="${j.job_id}">${j.backup ? "ยืนยันไปแทน" : "รับงานนี้"}</button>`}</div></div>`;
  }
  let MINE = [];
  /** ปุ่มรายจุดของงานหลายจุด (คนขับกดจากมือถือได้เหมือนกัน) */
  function stopActs(j, s) {
    const b = (to, t, c = "btn-ghost") => `<button type="button" class="btn ${c} btn-sm" data-stopgo="${to}" data-j="${j.job_id}" data-s="${s.stop_id}">${t}</button>`;
    const where = `<div class="detail-line">${escapeHtml(s.address)} · <a href="https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}" target="_blank" rel="noopener">นำทาง</a> · ${escapeHtml(s.contact_name)} <a href="tel:${escapeHtml(s.contact_phone)}">${escapeHtml(s.contact_phone)}</a></div>`;
    if (["loaded", "delivered", "returned"].includes(s.status) || !["assigned", "picked_up", "in_transit"].includes(j.status)) return "";
    if (j.status !== "in_transit" || s.seq === 1) return where;
    return `${where}<div class="action-row">${s.status === "pending" ? b("arrived", "ถึงจุดแล้ว") : ""}${s.kind === "pickup" ? b("loaded", "📦 รับสินค้าที่จุดนี้", "btn-primary") : b("delivered", "📍 ส่งแล้ว", "btn-primary") + (s.status === "failed" ? "" : b("failed", "ส่งไม่ได้", "btn-decline"))}</div>`;
  }
  function mineCard(j) {
    const [label, cls] = STATUS[j.status] || [j.status, "status-pending"];
    const canAssign = ["assigned", "picked_up", "in_transit"].includes(j.status);
    const drop = j.rig && j.rig.mode === "drop" && !j.rig.dropped_at; const pend = drop && j.rig.transfer && j.rig.transfer.status === "pending"; const next = drop && j.status === "in_transit" ? null : NEXT[j.status];
    // ค่าประมาณ: เวลารับ + ขึ้นสินค้า 60 นาที + ขับตามระยะถนน + ลงสินค้า 60 นาที (แก้ได้)
    const st0 = new Date(`${j.pickup_date}T${j.pickup_time_from || "08:00"}:00+07:00`);
    const est = { start: st0, end: new Date(st0.getTime() + (120 + (Number(j.duration_min) || 120)) * 60e3) };
    const vOpts = fleet.vehicles.filter(fits(j)).map((v) => `<option value="${v.carrier_vehicle_id}"${j.vehicle && j.vehicle.license_plate === v.license_plate ? " selected" : ""}>${escapeHtml(v.license_plate)}${v.is_refrigerated ? " ❄️" : ""}${v.capacity_ton ? ` (${money(v.capacity_ton)} ตัน${v.volume_cbm ? ` ${money(v.volume_cbm)} ลบ.ม.` : ""})` : ""}</option>`).join("");
    const dOpts = fleet.drivers.filter((d) => d.status === "active").map((d) => `<option value="${d.driver_id}"${j.driver && j.driver.name === d.full_name ? " selected" : ""}>${escapeHtml(d.full_name)}</option>`).join("");
    return `<div class="item-card" data-mine="${j.job_id}">
      <div class="row"><span class="title">${escapeHtml(j.job_no)} · ${escapeHtml(j.cargo_desc)}</span><span class="badge ${cls}">${escapeHtml(label)}</span></div>
      <div class="detail-line">ค่าขนส่ง <strong>${money(j.agreed_price)} บาท</strong> · ค่าธรรมเนียม AgroLink ${money(j.fee_percent)}%${j.truck_tier ? (j.truck_tier === "regular" ? " (รถประจำ)" : " (รถทั่วไป)") : ""} = ${money(j.fee_amount)} · สุทธิ ${money(j.net_amount)} บาท
        · ${j.payer === "receiver" ? "ผู้รับสินค้าจ่าย" : "ผู้เรียกรถจ่าย"} (${j.payment_method === "cash" ? "เก็บเงินสดเมื่อส่งถึง" : "โอน"})</div>
      ${gather(j)}
      <div class="detail-line">📍 รับ: ${escapeHtml(j.origin.name || "")} ${escapeHtml(j.origin.address)} จ.${escapeHtml(j.origin.province)} ·
        <a href="https://www.google.com/maps/dir/?api=1&destination=${j.origin.lat},${j.origin.lng}" target="_blank" rel="noopener">นำทาง</a>${j.origin.handover ? ' · <span class="badge status-pending">จุดนัดถ่ายสินค้าจากรถเดิม</span>' : ""} ·
        ติดต่อ ${escapeHtml(j.origin.contact_name)} <a href="tel:${escapeHtml(j.origin.contact_phone)}">${escapeHtml(j.origin.contact_phone)}</a></div>
      ${j.multi ? `<div style="margin:6px 0;"><strong>🗺️ ${j.multi.stops.length} จุด · ${j.multi.lots.length} ล็อต</strong>${MS.onBoard(j.multi)}${MS.stops(j.multi, (s) => stopActs(j, s))}</div>` : `<div class="detail-line">🏁 ส่ง: ${escapeHtml(j.destination.name || "")} ${escapeHtml(j.destination.address)} จ.${escapeHtml(j.destination.province)} ·
        <a href="https://www.google.com/maps/dir/?api=1&destination=${j.destination.lat},${j.destination.lng}" target="_blank" rel="noopener">นำทาง</a> ·
        ผู้รับ ${escapeHtml(j.destination.receiver_name)} <a href="tel:${escapeHtml(j.destination.receiver_phone)}">${escapeHtml(j.destination.receiver_phone)}</a></div>`}
      <div class="detail-line">รับสินค้า ${when(j)} · ${money(j.distance_km)} กม. · ${money(j.weight_tons)} ตัน · ${escapeHtml(j.vehicle_name)}${temp(j)}</div>
      ${j.plan_start_at && j.plan_end_at && !["cancelled"].includes(j.status) ? `<div class="detail-line">🕒 จองรถไว้ ${escapeHtml(F.range(j.plan_start_at, j.plan_end_at))}</div>` : ""}
      ${j.vehicle ? `<div class="detail-line">รถ ${escapeHtml(j.vehicle.license_plate)}${j.vehicle.refrigerated ? " ❄️" : ""} · ${j.driver ? `คนขับ ${escapeHtml(j.driver.name)}` : '<strong style="color:#9a5b00;">ยังไม่กำหนดคนขับ</strong>'}</div>` : ""}
      ${FI.jobLine(j)}${BD.card(j.border, { job: j })}${RG.card(j.rig, { job: j })}
      ${(j.warnings || []).map((w) => `<div class="detail-line" style="color:#9a5b00;">⚠️ ${escapeHtml(warnText(w))}</div>`).join("")}
      ${j.eta_at && j.status === "in_transit" ? `<div class="detail-line">ถึงโดยประมาณ ${dt(j.eta_at)}</div>` : ""}
      ${trailLine(j)}
      ${driverLine(j)}
      ${(j.incidents || []).map((i) => `<div class="detail-line" style="color:#9a5b00;">⚠️ ${escapeHtml(i.code_th)}${i.detail ? ` — ${escapeHtml(i.detail)}` : ""}</div>`).join("")}
      ${j.backup ? `<div class="detail-line"><span class="badge status-pending">${j.backup.status === "pending" ? "รอผู้เรียกรถอนุมัติรถสำรอง" : "กำลังหารถสำรอง"} ${escapeHtml(j.backup.backup_no)}</span> ท่านยังรับผิดชอบงานจนกว่ารถใหม่ยืนยัน</div>` : ""}
      ${j.cancel_reason ? `<div class="detail-line muted">เหตุผลที่ยกเลิก: ${escapeHtml(j.cancel_reason)}</div>` : ""}
      <div class="action-row">
        ${canAssign ? `<select data-veh="${j.job_id}" style="max-width:200px;"><option value="">— เลือกรถ —</option>${vOpts}</select>
          <select data-drv="${j.job_id}" style="max-width:200px;"><option value="">— เลือกคนขับ —</option>${dOpts}</select>
          ${RG.pick(j, fleet.equipment)}
          <label style="font-size:13px;">ใช้รถตั้งแต่ <input type="datetime-local" data-ps="${j.job_id}" value="${F.toInput(j.plan_start_at || est.start)}" style="max-width:190px;"></label>
          <label style="font-size:13px;">ถึง <input type="datetime-local" data-pe="${j.job_id}" value="${F.toInput(j.plan_end_at || est.end)}" style="max-width:190px;"></label>
          <button type="button" class="btn btn-ghost btn-sm" data-assign="${j.job_id}">${j.vehicle ? "เปลี่ยนรถ/คนขับ" : "กำหนดรถและคนขับ"}</button>` : ""}
        ${j.status !== "cancelled" ? `<button type="button" class="btn btn-ghost btn-sm" data-wfile="${j.job_id}">📁 แฟ้มงาน${j.proofs ? ` · หลักฐาน ${j.proofs}` : ""}${j.legs > 1 ? ` · เปลี่ยนรถ ${j.legs - 1} ครั้ง` : ""}</button>` : ""}
        ${next && j.multi && j.status === "assigned" && j.vehicle && j.driver && !j.origin.handover ? `<button type="button" class="btn btn-ghost btn-sm" data-short="${j.job_id}">ขึ้นของไม่ครบ</button>` : ""}
        ${next && !(j.multi && next[0] === "delivered") && j.vehicle && j.driver ? `<button type="button" class="btn btn-primary btn-sm" data-step="${j.job_id}" data-to="${next[0]}">${next[1]}</button>` : ""}
        ${drop && j.status === "in_transit" && !pend && !(j.multi && j.multi.stops.slice(0, -1).some((s) => !["loaded", "delivered", "returned"].includes(s.status))) ? `<button type="button" class="btn btn-primary btn-sm" data-rdrop="${j.job_id}">🅿️ ฝากหาง/ตู้ที่ลาน</button>` : ""}
        ${!["open", "cancelled"].includes(j.status) && !j.payment_received_at ? `<button type="button" class="btn btn-ghost btn-sm" data-paid="${j.job_id}">💵 ได้รับค่าขนส่งแล้ว</button>` : ""}
        ${FI.jobButtons(j, "carrier")}
        ${j.payment_received_at ? '<span class="badge status-approved">ได้รับค่าขนส่งแล้ว</span>' : ""}
      </div></div>`;
  }

  async function load() {
    try {
      const [data, vehicles, drivers, eq] = await Promise.all([
        AgroLinkLogisticsAPI.get("/transport-network/carrier/jobs"),
        AgroLinkLogisticsAPI.get("/logistics/vehicles").catch(() => []),
        AgroLinkLogisticsAPI.get("/logistics/drivers").catch(() => []),
        AgroLinkLogisticsAPI.get("/transport-network/equipment").catch(() => ({ equipment: [] })),
      ]);
      fleet = { vehicles, drivers, equipment: eq.equipment }; MINE = data.mine;
      const active = data.mine.filter((j) => ["assigned", "picked_up", "in_transit"].includes(j.status));
      const past = data.mine.filter((j) => !["assigned", "picked_up", "in_transit"].includes(j.status));
      // อัตราตามบริการที่แอดมินตั้ง: รวมบริการที่อัตราเท่ากันไว้ด้วยกัน
      const groups = new Map(); (data.service_fees || []).forEach((f) => groups.set(f.fee_percent, [...(groups.get(f.fee_percent) || []), f.name_th]));
      const rateBox = document.getElementById("tnFeeRates"); if (rateBox && groups.size) rateBox.innerHTML = [...groups].sort((a, z) => a[0] - z[0]).map(([p, names]) => `<strong>${money(p)}%</strong> ${names.map(escapeHtml).join(" ")}`).join(" · ");
      const back = (data.service_fees || []).find((f) => f.key === "return_trip"); document.querySelectorAll("[data-fee-return]").forEach((x) => { x.textContent = back ? ` ${money(back.fee_percent)}%` : ""; });
      const badge = document.getElementById("tnJobsBadge");
      if (badge) { badge.textContent = data.open.length; badge.style.display = data.open.length ? "" : "none"; }
      el.innerHTML = `
        ${data.fee_blocked ? `<div class="empty-state" style="color:#b42318;">⛔ ค่าธรรมเนียม AgroLink ค้างชำระเกินกำหนด ${money(data.overdue_amount)} บาท — รับงานใหม่ไม่ได้จนกว่าจะชำระ (งานที่ได้รับแล้วทำต่อได้) · ดูหัวข้อค่าธรรมเนียมด้านล่าง</div>` : ""}
        ${data.member ? "" : '<div class="empty-state">บัญชียังรับงานใหม่ไม่ได้ (ต้องเป็นสมาชิกผู้ขนส่งที่ใช้งานอยู่) — งานที่ได้รับแล้วยังทำต่อได้</div>'}
        <div class="section-title" style="font-size:16px;">📢 งานที่เปิดรับ (${data.open.length})</div>
        ${data.open.map(openCard).join("") || '<div class="empty-state">ยังไม่มีงานเปิดรับ</div>'}
        <div class="section-title" style="font-size:16px; margin-top:18px;">🚚 งานที่กำลังทำ (${active.length})</div>
        ${fleet.vehicles.length && fleet.drivers.length ? "" : '<div class="detail-line muted">เพิ่มรถและคนขับที่หน้า "ทะเบียนรถบรรทุก/รถพ่วง" ก่อนกำหนดรถให้งาน</div>'}
        ${active.map(mineCard).join("") || '<div class="empty-state">ไม่มีงานที่กำลังทำ</div>'}
        ${(data.handed_over || []).length ? `<div class="section-title" style="font-size:16px; margin-top:18px;">🔁 งานที่ส่งต่อให้รถสำรองแล้ว</div>${data.handed_over.map((h) => `<div class="item-card"><div class="row"><span class="title">${escapeHtml(h.job_no)} · ${escapeHtml(h.cargo_desc)}</span><span class="badge status-declined">ส่งต่อแล้ว</span></div><div class="detail-line">${escapeHtml(h.origin_province)} → ${escapeHtml(h.dest_province)} · รถ ${escapeHtml(h.license_plate || "-")} · ${escapeHtml(h.code_th || "")} · ${dt(h.ended_at)}${h.price ? ` · ค่าช่วงของท่าน ${money(h.price)} บาท` : ""}</div><div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-wfile="${h.job_id}">📁 แฟ้มงาน</button></div></div>`).join("")}` : ""}
        <div class="section-title" style="font-size:16px; margin-top:18px;">📁 งานที่ผ่านมา</div>
        ${past.map(mineCard).join("") || '<div class="empty-state">–</div>'}
        <div class="section-title" style="font-size:16px; margin-top:18px;">💰 ค่าธรรมเนียม AgroLink</div>
        <div id="tnFees"><div class="loading-line">กำลังโหลด…</div></div>`;
      loadFees();
    } catch (err) { el.innerHTML = `<div class="empty-state">${escapeHtml(errText(err))}</div>`; }
  }

  async function loadFees() {
    const box = document.getElementById("tnFees");
    if (!box) return;
    try {
      const f = await AgroLinkLogisticsAPI.get(`/transport-network/carrier/fees${feeMonth ? `?month=${feeMonth}` : ""}`);
      const monthOpts = f.months.map((m) => `<option value="${m.month}"${m.month === feeMonth ? " selected" : ""}>${thMonth(m.month)} · ${money(m.total)} บาท${m.due ? ` (ค้าง ${money(m.due)})` : ""}</option>`).join("");
      const rows = f.charges.map((c) => { const [l, cls] = FEE_ST[c.status] || [c.status, ""]; return `<tr>
          <td style="padding:6px 8px;">${c.status === "due" ? `<input type="checkbox" data-fee="${c.charge_id}" data-amt="${c.fee_amount}" checked style="width:auto; margin:0;">` : ""}</td>
          <td style="padding:6px 8px;">${escapeHtml(c.charge_no)}<div class="detail-line muted" style="margin:0;">${escapeHtml(c.description || "")}</div></td>
          <td style="padding:6px 8px; text-align:right;">${money(c.base_amount)}</td><td style="padding:6px 8px; text-align:right;">${money(c.fee_percent)}%</td>
          <td style="padding:6px 8px; text-align:right;"><strong>${money(c.fee_amount)}</strong></td>
          <td style="padding:6px 8px;">${escapeHtml(c.due_date)}${c.past_due ? ' <span style="color:#b42318;">เกินกำหนด</span>' : ""}</td>
          <td style="padding:6px 8px;"><span class="badge ${cls}">${l}</span>${c.decision_note ? `<div class="detail-line muted" style="margin:0;">${escapeHtml(c.decision_note)}</div>` : ""}</td></tr>`; }).join("");
      box.innerHTML = `
        <div class="detail-line">ค้างชำระ <strong>${money(f.outstanding_due)} บาท</strong> · แจ้งโอนแล้วรอตรวจ ${money(f.reported)} บาท
          ${f.overdue ? ` · <strong style="color:#b42318;">เกินกำหนด ${money(f.overdue)} บาท</strong>` : ""} · ผ่อนผันหลังครบกำหนด ${escapeHtml(f.grace_days)} วัน
          ${f.block_on_overdue ? "แล้วระงับการรับงานใหม่" : ""}</div>
        <div class="action-row" style="margin:6px 0;"><label style="font-weight:400;">ใบแจ้งยอดเดือน</label>
          <select id="tnFeeMonth" style="max-width:320px;"><option value="">ทุกเดือน</option>${monthOpts}</select></div>
        <div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13px;">
          <thead><tr><th></th><th style="text-align:left; padding:6px 8px;">รายการ</th><th style="text-align:right; padding:6px 8px;">ค่าขนส่ง</th>
            <th style="text-align:right; padding:6px 8px;">อัตรา</th><th style="text-align:right; padding:6px 8px;">ค่าธรรมเนียม</th>
            <th style="text-align:left; padding:6px 8px;">ครบกำหนด</th><th style="text-align:left; padding:6px 8px;">สถานะ</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="7" style="padding:8px; color:#6b7280;">ยังไม่มีค่าธรรมเนียม</td></tr>'}</tbody></table></div>
        ${f.outstanding_due > 0 ? `<div class="panel" style="margin-top:10px; display:flex; gap:18px; flex-wrap:wrap; align-items:flex-start;">
          ${f.promptpay ? `<div style="text-align:center;"><div style="width:190px;">${f.promptpay.qr_svg}</div>
            <div class="detail-line" style="margin:0;"><strong>พร้อมเพย์ ${escapeHtml(f.promptpay.id_masked)}</strong></div>
            <div class="detail-line muted" style="margin:0;">${escapeHtml(f.promptpay.name || "")}</div>
            <div class="detail-line" style="margin:0;">ยอดค้างทั้งหมด ${money(f.promptpay.amount)} บาท</div></div>`
    : `<div class="detail-line">${escapeHtml(f.payment_instructions || "ติดต่อทีมงาน AgroLink เพื่อรับช่องทางชำระ")}</div>`}
          <div style="flex:1; min-width:260px;">
            <div class="detail-line"><strong>แจ้งโอนรายการที่เลือก</strong> — รวม <span id="tnFeeSel">0</span> บาท</div>
            <div class="form-grid">
              <div class="field"><label>วันที่โอน</label><input type="date" id="tnFeePaidOn" value="${new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)}"></div>
              <div class="field"><label>เลขอ้างอิงการโอน</label><input id="tnFeeRef" maxlength="120" placeholder="เช่น เลขที่รายการจากสลิป"></div>
              <div class="field full"><label>ลิงก์สลิป (https:// ไม่บังคับ)</label><input id="tnFeeUrl" maxlength="500"></div>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="tnFeeReport">แจ้งโอน</button>
          </div></div>` : ""}`;
      const sel = () => { const s2 = Array.from(box.querySelectorAll("[data-fee]:checked")).reduce((t, c) => t + Number(c.dataset.amt), 0); const o = document.getElementById("tnFeeSel"); if (o) o.textContent = money(s2); };
      sel();
      if (!box.dataset.bound) {
        box.dataset.bound = "1";
        box.addEventListener("change", (e) => {
          if (e.target.id === "tnFeeMonth") { feeMonth = e.target.value; loadFees(); }
          if (e.target.matches("[data-fee]")) sel();
        });
      }
      const btn = document.getElementById("tnFeeReport");
      if (btn) btn.addEventListener("click", async () => {
        const ids = Array.from(box.querySelectorAll("[data-fee]:checked")).map((c) => c.dataset.fee);
        if (!ids.length) { toast("เลือกรายการที่โอนแล้ว", true); return; }
        const ref = document.getElementById("tnFeeRef").value.trim();
        if (ref.length < 2) { toast("กรอกเลขอ้างอิงการโอน", true); return; }
        try {
          const r = await AgroLinkLogisticsAPI.post("/transport-network/carrier/fees/report", { charge_ids: ids, paid_on: document.getElementById("tnFeePaidOn").value,
            bank_ref: ref, evidence_url: document.getElementById("tnFeeUrl").value.trim() || undefined });
          toast(`แจ้งโอน ${r.reported} รายการ รวม ${money(r.total)} บาทแล้ว — ทีมงานจะตรวจและยืนยัน`);
          load();
        } catch (err) { toast(errText(err), true); }
      });
    } catch (err) { box.innerHTML = `<div class="empty-state">${escapeHtml(errText(err))}</div>`; }
  }

  el.addEventListener("click", async (e) => {
    const t = e.target;
    const cp = t.closest("[data-dcopy]");
    if (cp) {
      try { await navigator.clipboard.writeText(cp.dataset.dcopy); toast("คัดลอกลิงก์คนขับแล้ว — ส่งให้คนขับทาง LINE/SMS"); } catch (err) { window.prompt("คัดลอกลิงก์นี้", cp.dataset.dcopy); } // eslint-disable-line no-alert
      return;
    }
    const rd = t.closest("[data-rdrop]"); if (rd) { const j = MINE.find((x) => x.job_id === rd.dataset.rdrop); RG.drop({ job: j, save: async (b) => { await AgroLinkLogisticsAPI.post(`/transport-network/carrier/jobs/${j.job_id}/drop`, b); toast("ส่งคำขอฝากแล้ว — รอลานยืนยัน"); await load(); } }); return; }
    if (FI.click(t, { api: AgroLinkLogisticsAPI, jobs: MINE, toast, reload: load })) return;
    if (BD.click(t, { api: AgroLinkLogisticsAPI, jobs: MINE, toast, reload: load })) return;
    const wf = t.closest("[data-wfile]"); if (wf) { AgroLinkWorkFile.open({ api: AgroLinkLogisticsAPI, kind: "transport_job", id: wf.dataset.wfile, toast, onChange: load, readOnly: window.LOGISTICS_STAFF_ROLE === "logistics.viewer" }); return; }
    const sg = t.closest("[data-stopgo], [data-short]");
    if (sg) {
      const id = sg.dataset.short || sg.dataset.j; const j = MINE.find((x) => x.job_id === id); const s = sg.dataset.short ? j.multi.stops[0] : j.multi.stops.find((x) => x.stop_id === sg.dataset.s); const to = sg.dataset.stopgo;
      const post = async (b) => { if (sg.dataset.short) await AgroLinkLogisticsAPI.post(`/transport-network/carrier/jobs/${id}/status`, { status: "picked_up", ...b }); else await AgroLinkLogisticsAPI.post(`/transport-network/carrier/jobs/${id}/stops/${s.stop_id}/status`, { status: to, ...b }); toast("บันทึกแล้ว"); await load(); };
      if (sg.dataset.short || to === "loaded" || to === "delivered") { MS.quantities({ title: `${s.kind === "pickup" ? "รับสินค้า" : "ส่งสินค้า"} · จุดที่ ${s.seq} ${s.name || s.province}`, stop: s, kind: s.kind === "pickup" ? "load" : "drop", onSave: post }); return; }
      const b = {}; if (to === "failed") { b.note = window.prompt("ส่งไม่ได้เพราะอะไร"); if (!b.note) return; }
      sg.disabled = true; try { await post(b); } catch (err) { sg.disabled = false; toast(errText(err), true); } return;
    }
    const a = t.closest("[data-accept], [data-bid], [data-withdraw], [data-assign], [data-step], [data-gather], [data-paid], [data-dreset]");
    if (!a) return;
    const P = "/transport-network/carrier/jobs";
    try {
      if (a.dataset.accept) {
        if (!confirm("รับงานนี้? (ราคาที่แสดง — รับแล้วต้องให้บริการตามวันเวลาที่กำหนด)")) return; // eslint-disable-line no-alert
        const bv = el.querySelector(`[data-bveh="${a.dataset.accept}"]`); if (bv && !bv.value) { toast(ERR.vehicle_required, true); return; }
        await AgroLinkLogisticsAPI.post(`${P}/${a.dataset.accept}/accept`, bv ? { carrier_vehicle_id: bv.value } : {});
        toast(bv ? "ได้งานแทนแล้ว — กำหนดคนขับในหัวข้องานที่กำลังทำ" : "ได้งานแล้ว — กำหนดรถและคนขับในหัวข้องานที่กำลังทำ");
      } else if (a.dataset.bid) {
        const price = Number(el.querySelector(`[data-bid-price="${a.dataset.bid}"]`).value);
        if (!(price > 0)) { toast("กรอกราคาที่เสนอ", true); return; }
        await AgroLinkLogisticsAPI.put(`${P}/${a.dataset.bid}/bid`, { price, note: el.querySelector(`[data-bid-note="${a.dataset.bid}"]`).value.trim() });
        toast("ส่งราคาเสนอแล้ว");
      } else if (a.dataset.withdraw) {
        await AgroLinkLogisticsAPI.post(`${P}/${a.dataset.withdraw}/bid/withdraw`, {});
        toast("ถอนข้อเสนอแล้ว");
      } else if (a.dataset.assign) {
        const v = el.querySelector(`[data-veh="${a.dataset.assign}"]`).value;
        const d = el.querySelector(`[data-drv="${a.dataset.assign}"]`).value;
        if (!v || !d) { toast("เลือกรถและคนขับ", true); return; }
        const send = (reason) => F.withReservation((x) => AgroLinkLogisticsAPI.post(`${P}/${a.dataset.assign}/assign`, { carrier_vehicle_id: v, driver_id: d, reason, ...x, rig: RG.chosen(el, MINE.find((k) => k.job_id === a.dataset.assign)),
          plan_start_at: F.fromInput(el.querySelector(`[data-ps="${a.dataset.assign}"]`).value), plan_end_at: F.fromInput(el.querySelector(`[data-pe="${a.dataset.assign}"]`).value) }));
        let r;
        try { r = await send(); } catch (e2) {
          if (!e2.body || e2.body.error !== "change_reason_required") throw e2;
          const why = window.prompt("รับสินค้าแล้ว — เหตุผลที่เปลี่ยนรถ (ผู้เรียกรถเห็น)"); if (!why) return; // eslint-disable-line no-alert
          r = await send(why);
        }
        toast(r.warnings && r.warnings.length ? `บันทึกแล้ว — ${r.warnings.map((w) => warnText(w)).join(" · ")}` : "บันทึกรถและคนขับแล้ว — ส่งลิงก์คนขับให้คนขับได้เลย", r.warnings && r.warnings.length > 0);
      } else if (a.dataset.dreset) {
        if (!confirm("ออกลิงก์คนขับใหม่? ลิงก์เดิมจะใช้ไม่ได้ทันที")) return; // eslint-disable-line no-alert
        await AgroLinkLogisticsAPI.post(`${P}/${a.dataset.dreset}/driver-link`, {});
        toast("ออกลิงก์ใหม่แล้ว — ส่งลิงก์ใหม่ให้คนขับ");
      } else if (a.dataset.step) {
        const j = MINE.find((x) => x.job_id === a.dataset.step);
        const hand = j.border && j.border.scope === "th_only" && !j.border.handover && !j.origin.handover && a.dataset.to === (j.border.direction === "import" ? "picked_up" : "delivered");
        if (hand && j.border.direction === "import" && j.border.release_status !== "released") { toast("ด่านยังไม่ปล่อยสินค้า จึงรับสินค้าไม่ได้", true); return; }
        if (hand) { BD.sign({ job: j, save: async (b) => { await AgroLinkLogisticsAPI.post(`${P}/${j.job_id}/status`, { status: a.dataset.to, ...b }); toast("บันทึกส่งมอบที่ด่านแล้ว"); await load(); } }); return; }
        if (j.rig && a.dataset.to === "picked_up") { RG.hook({ job: j, save: async (b) => { await AgroLinkLogisticsAPI.post(`${P}/${j.job_id}/status`, { status: "picked_up", ...b }); toast("รับชุดรถแล้ว"); await load(); } }); return; }
        await AgroLinkLogisticsAPI.post(`${P}/${a.dataset.step}/status`, { status: a.dataset.to });
        toast("อัปเดตสถานะแล้ว");
      } else if (a.dataset.gather) {
        if (!confirm("ร้านไม่ได้นำของมาส่งที่คิวรถ และรถไปรับที่ร้านเอง?\nค่ารวบรวมสินค้าของร้านนี้จะกลับมารวมในค่าขนส่ง")) return; // eslint-disable-line no-alert
        await AgroLinkLogisticsAPI.post(`${P}/${a.dataset.gather}/gather`, { sale_id: a.dataset.sale }); toast("บันทึกแล้ว แจ้งผู้ซื้อและร้านแล้ว");
      } else if (a.dataset.paid) {
        if (!confirm("ยืนยันว่าได้รับค่าขนส่งจากผู้จ่ายครบแล้ว?")) return; // eslint-disable-line no-alert
        await AgroLinkLogisticsAPI.post(`${P}/${a.dataset.paid}/payment-received`, {});
        toast("บันทึกแล้ว");
      }
      await load();
    } catch (err) { toast(errText(err), true); }
  });

  document.querySelectorAll('[data-page="transport-jobs"]').forEach((b) => b.addEventListener("click", load));
  load();
}());
