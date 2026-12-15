// งานเรียกรถจากสมาชิก (Transport Network ระยะ 1 ส่วนที่ 2 · backend /transport-network/carrier/* · grant_transport_network_p2.sql)
// งานที่เปิดรับ: ราคาระบบ = กดรับงาน (รายแรกได้) · เปิดเสนอราคา = ใส่ราคาของตน · เห็นค่าธรรมเนียม AgroLink และยอดสุทธิก่อนรับ
// งานของฉัน: กำหนดรถ + คนขับ (ทะเบียนเดิม) → รับสินค้า → ออกเดินทาง → ส่งถึง · บันทึกว่าได้รับค่าขนส่งแล้ว
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkLogisticsAPI, escapeHtml, toast)
(function transportJobs() {
  const el = document.getElementById("tnJobsPage");
  if (!el) return;
  const CARGO = { seafood: "อาหารทะเล", chicken: "ไก่สด", pork: "เนื้อหมู", vegetable_fruit: "ผักผลไม้", frozen: "อาหารแช่แข็ง",
    rice_produce: "ข้าว/สินค้าเกษตร", fertilizer_input: "ปุ๋ย/วัสดุการเกษตร", other: "อื่น ๆ" };
  const STATUS = { assigned: ["ได้งานแล้ว — กำหนดรถ/คนขับ", "status-pending"], picked_up: ["รับสินค้าแล้ว", "status-active"], in_transit: ["กำลังขนส่ง", "status-active"],
    delivered: ["ส่งถึงแล้ว", "status-approved"], completed: ["ผู้รับยืนยันแล้ว", "status-approved"], cancelled: ["ผู้เรียกรถยกเลิก", "status-declined"] };
  const NEXT = { assigned: ["picked_up", "✅ รับสินค้าแล้ว"], picked_up: ["in_transit", "🚚 ออกเดินทาง"], in_transit: ["delivered", "📍 ส่งถึงแล้ว"] };
  const ERR = { job_taken: "มีผู้ขนส่งรายอื่นรับงานนี้ไปแล้ว", transport_membership_required: "ต้องเป็นสมาชิกผู้ขนส่งที่ใช้งานอยู่ก่อนรับงานใหม่",
    not_transport_member: "บัญชีนี้ยังไม่ผ่านการยืนยันบทบาทผู้ขนส่ง", driver_license_expired: "ใบขับขี่ของคนขับหมดอายุ",
    vehicle_not_assigned: "กำหนดรถและคนขับก่อน", invalid_transition: "ทำตามลำดับ: รับสินค้า → ออกเดินทาง → ส่งถึง", job_not_open: "งานนี้ปิดรับแล้ว",
    vehicle_not_found: "ไม่พบรถ", driver_not_found: "ไม่พบคนขับ", invalid_input: "ข้อมูลไม่ถูกต้อง" };
  const W = { overweight: (w) => `น้ำหนักสินค้า ${w.weight_tons} ตัน เกินความจุรถ ${w.capacity_ton} ตัน`, not_refrigerated: () => "งานนี้ต้องใช้รถตู้เย็น แต่รถที่เลือกไม่ใช่รถตู้เย็น" };
  const money = (v) => (v === null || v === undefined ? "–" : Number(v).toLocaleString("th-TH", { maximumFractionDigits: 2 }));
  const dt = (v) => (v ? new Date(v).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" }) : "–");
  const errText = (e) => ERR[(e && e.body && e.body.error) || (e && e.message)] || (e && e.message) || "ไม่สำเร็จ";
  let fleet = { vehicles: [], drivers: [] };

  const when = (j) => `${escapeHtml(j.pickup_date)}${j.pickup_time_from ? ` ${escapeHtml(j.pickup_time_from)}${j.pickup_time_to ? `–${escapeHtml(j.pickup_time_to)}` : ""}` : ""}`;
  const temp = (j) => (j.temp_min_c !== null && j.temp_min_c !== undefined ? ` · ❄️ ${j.temp_min_c}–${j.temp_max_c}°C` : "");
  function openCard(j) {
    const bidding = j.pricing_mode === "bidding";
    return `<div class="item-card" data-open="${j.job_id}">
      <div class="row"><span class="title">${escapeHtml(j.job_no)} · ${escapeHtml(j.cargo_desc)}</span>
        <span class="badge ${bidding ? "status-pending" : "status-active"}">${bidding ? "เปิดเสนอราคา" : "ราคาระบบ"}</span></div>
      <div class="detail-line">${escapeHtml(j.origin_province)} → ${escapeHtml(j.dest_province)} · ${money(j.distance_km)} กม. · ${money(j.weight_tons)} ตัน · ${escapeHtml(CARGO[j.cargo_type] || j.cargo_type)}${temp(j)}</div>
      <div class="detail-line">รถ ${escapeHtml(j.vehicle_name)} · รับสินค้า ${when(j)} · ผู้เรียกรถ ${escapeHtml(j.requester_name || "")}</div>
      ${j.requirements ? `<div class="detail-line muted">ข้อกำหนด: ${escapeHtml(j.requirements)}</div>` : ""}
      <div class="detail-line" style="font-weight:700;">${bidding ? "ราคาอ้างอิง" : "ค่าขนส่ง"} ${money(j.system_price)} บาท
        <span style="font-weight:400;">· ค่าธรรมเนียม AgroLink ${money(j.fee_estimate.fee_percent)}% = ${money(j.fee_estimate.fee_amount)} · สุทธิ ${money(j.net_estimate)} บาท
        · ${j.payer === "receiver" ? "ผู้รับสินค้าจ่าย" : "ผู้เรียกรถจ่าย"} (${j.payment_method === "cash" ? "เงินสดเมื่อส่งถึง" : "โอน"})</span></div>
      <div class="action-row">${bidding
    ? `<input type="number" min="1" step="1" data-bid-price="${j.job_id}" placeholder="ราคาของท่าน (บาท)" value="${j.my_bid && j.my_bid.status === "active" ? j.my_bid.price : ""}" style="max-width:180px;">
           <input data-bid-note="${j.job_id}" maxlength="300" placeholder="หมายเหตุ (ไม่บังคับ)" style="max-width:260px;">
           <button type="button" class="btn btn-primary btn-sm" data-bid="${j.job_id}">${j.my_bid && j.my_bid.status === "active" ? "แก้ราคาเสนอ" : "เสนอราคา"}</button>
           ${j.my_bid && j.my_bid.status === "active" ? `<button type="button" class="btn btn-ghost btn-sm" data-withdraw="${j.job_id}">ถอนข้อเสนอ</button>` : ""}
           ${j.bid_closes_at ? `<span class="detail-line muted">ปิดรับ ${dt(j.bid_closes_at)}</span>` : ""}`
    : `<button type="button" class="btn btn-approve btn-sm" data-accept="${j.job_id}">รับงานนี้</button>`}</div></div>`;
  }
  function mineCard(j) {
    const [label, cls] = STATUS[j.status] || [j.status, "status-pending"];
    const canAssign = ["assigned", "picked_up"].includes(j.status);
    const next = NEXT[j.status];
    const vOpts = fleet.vehicles.filter((v) => v.status === "active").map((v) => `<option value="${v.carrier_vehicle_id}"${j.vehicle && j.vehicle.license_plate === v.license_plate ? " selected" : ""}>${escapeHtml(v.license_plate)}${v.is_refrigerated ? " ❄️" : ""}${v.capacity_ton ? ` (${money(v.capacity_ton)} ตัน)` : ""}</option>`).join("");
    const dOpts = fleet.drivers.filter((d) => d.status === "active").map((d) => `<option value="${d.driver_id}"${j.driver && j.driver.name === d.full_name ? " selected" : ""}>${escapeHtml(d.full_name)}</option>`).join("");
    return `<div class="item-card" data-mine="${j.job_id}">
      <div class="row"><span class="title">${escapeHtml(j.job_no)} · ${escapeHtml(j.cargo_desc)}</span><span class="badge ${cls}">${escapeHtml(label)}</span></div>
      <div class="detail-line">ค่าขนส่ง <strong>${money(j.agreed_price)} บาท</strong> · ค่าธรรมเนียม AgroLink ${money(j.fee_percent)}% = ${money(j.fee_amount)} · สุทธิ ${money(j.net_amount)} บาท
        · ${j.payer === "receiver" ? "ผู้รับสินค้าจ่าย" : "ผู้เรียกรถจ่าย"} (${j.payment_method === "cash" ? "เก็บเงินสดเมื่อส่งถึง" : "โอน"})</div>
      <div class="detail-line">📍 รับ: ${escapeHtml(j.origin.name || "")} ${escapeHtml(j.origin.address)} จ.${escapeHtml(j.origin.province)} ·
        <a href="https://www.google.com/maps/dir/?api=1&destination=${j.origin.lat},${j.origin.lng}" target="_blank" rel="noopener">นำทาง</a> ·
        ติดต่อ ${escapeHtml(j.origin.contact_name)} <a href="tel:${escapeHtml(j.origin.contact_phone)}">${escapeHtml(j.origin.contact_phone)}</a></div>
      <div class="detail-line">🏁 ส่ง: ${escapeHtml(j.destination.name || "")} ${escapeHtml(j.destination.address)} จ.${escapeHtml(j.destination.province)} ·
        <a href="https://www.google.com/maps/dir/?api=1&destination=${j.destination.lat},${j.destination.lng}" target="_blank" rel="noopener">นำทาง</a> ·
        ผู้รับ ${escapeHtml(j.destination.receiver_name)} <a href="tel:${escapeHtml(j.destination.receiver_phone)}">${escapeHtml(j.destination.receiver_phone)}</a></div>
      <div class="detail-line">รับสินค้า ${when(j)} · ${money(j.distance_km)} กม. · ${money(j.weight_tons)} ตัน · ${escapeHtml(j.vehicle_name)}${temp(j)}</div>
      ${j.vehicle ? `<div class="detail-line">รถ ${escapeHtml(j.vehicle.license_plate)}${j.vehicle.refrigerated ? " ❄️" : ""} · คนขับ ${escapeHtml(j.driver ? j.driver.name : "")}</div>` : ""}
      ${(j.warnings || []).map((w) => `<div class="detail-line" style="color:#9a5b00;">⚠️ ${escapeHtml((W[w.code] || (() => w.code))(w))}</div>`).join("")}
      ${j.eta_at && j.status === "in_transit" ? `<div class="detail-line">ถึงโดยประมาณ ${dt(j.eta_at)}</div>` : ""}
      ${j.cancel_reason ? `<div class="detail-line muted">เหตุผลที่ยกเลิก: ${escapeHtml(j.cancel_reason)}</div>` : ""}
      <div class="action-row">
        ${canAssign ? `<select data-veh="${j.job_id}" style="max-width:200px;"><option value="">— เลือกรถ —</option>${vOpts}</select>
          <select data-drv="${j.job_id}" style="max-width:200px;"><option value="">— เลือกคนขับ —</option>${dOpts}</select>
          <button type="button" class="btn btn-ghost btn-sm" data-assign="${j.job_id}">${j.vehicle ? "เปลี่ยนรถ/คนขับ" : "กำหนดรถและคนขับ"}</button>` : ""}
        ${next && j.vehicle ? `<button type="button" class="btn btn-primary btn-sm" data-step="${j.job_id}" data-to="${next[0]}">${next[1]}</button>` : ""}
        ${!["open", "cancelled"].includes(j.status) && !j.payment_received_at ? `<button type="button" class="btn btn-ghost btn-sm" data-paid="${j.job_id}">💵 ได้รับค่าขนส่งแล้ว</button>` : ""}
        ${j.payment_received_at ? '<span class="badge status-approved">ได้รับค่าขนส่งแล้ว</span>' : ""}
      </div></div>`;
  }

  async function load() {
    try {
      const [data, vehicles, drivers] = await Promise.all([
        AgroLinkLogisticsAPI.get("/transport-network/carrier/jobs"),
        AgroLinkLogisticsAPI.get("/logistics/vehicles").catch(() => []),
        AgroLinkLogisticsAPI.get("/logistics/drivers").catch(() => []),
      ]);
      fleet = { vehicles, drivers };
      const active = data.mine.filter((j) => ["assigned", "picked_up", "in_transit"].includes(j.status));
      const past = data.mine.filter((j) => !["assigned", "picked_up", "in_transit"].includes(j.status));
      const badge = document.getElementById("tnJobsBadge");
      if (badge) { badge.textContent = data.open.length; badge.style.display = data.open.length ? "" : "none"; }
      el.innerHTML = `
        ${data.member ? "" : '<div class="empty-state">บัญชียังรับงานใหม่ไม่ได้ (ต้องเป็นสมาชิกผู้ขนส่งที่ใช้งานอยู่) — งานที่ได้รับแล้วยังทำต่อได้</div>'}
        <div class="section-title" style="font-size:16px;">📢 งานที่เปิดรับ (${data.open.length})</div>
        ${data.open.map(openCard).join("") || '<div class="empty-state">ยังไม่มีงานเปิดรับ</div>'}
        <div class="section-title" style="font-size:16px; margin-top:18px;">🚚 งานที่กำลังทำ (${active.length})</div>
        ${fleet.vehicles.length && fleet.drivers.length ? "" : '<div class="detail-line muted">เพิ่มรถและคนขับที่หน้า "ทะเบียนรถบรรทุก/รถพ่วง" ก่อนกำหนดรถให้งาน</div>'}
        ${active.map(mineCard).join("") || '<div class="empty-state">ไม่มีงานที่กำลังทำ</div>'}
        <div class="section-title" style="font-size:16px; margin-top:18px;">📁 งานที่ผ่านมา</div>
        ${past.map(mineCard).join("") || '<div class="empty-state">–</div>'}`;
    } catch (err) { el.innerHTML = `<div class="empty-state">${escapeHtml(errText(err))}</div>`; }
  }

  el.addEventListener("click", async (e) => {
    const t = e.target;
    const a = t.closest("[data-accept], [data-bid], [data-withdraw], [data-assign], [data-step], [data-paid]");
    if (!a) return;
    const P = "/transport-network/carrier/jobs";
    try {
      if (a.dataset.accept) {
        if (!confirm("รับงานนี้? (ราคาระบบ — รับแล้วต้องให้บริการตามวันเวลาที่กำหนด)")) return; // eslint-disable-line no-alert
        await AgroLinkLogisticsAPI.post(`${P}/${a.dataset.accept}/accept`, {});
        toast("ได้งานแล้ว — กำหนดรถและคนขับในหัวข้องานที่กำลังทำ");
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
        const r = await AgroLinkLogisticsAPI.post(`${P}/${a.dataset.assign}/assign`, { carrier_vehicle_id: v, driver_id: d });
        toast(r.warnings && r.warnings.length ? `บันทึกแล้ว — ${r.warnings.map((w) => (W[w.code] || (() => w.code))(w)).join(" · ")}` : "บันทึกรถและคนขับแล้ว — ผู้รับสินค้าเห็นทะเบียนรถและคนขับ", r.warnings && r.warnings.length > 0);
      } else if (a.dataset.step) {
        await AgroLinkLogisticsAPI.post(`${P}/${a.dataset.step}/status`, { status: a.dataset.to });
        toast("อัปเดตสถานะแล้ว");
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
