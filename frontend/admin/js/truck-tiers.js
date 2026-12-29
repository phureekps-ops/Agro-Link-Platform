// รถประจำและรถทั่วไป (backend: /admin/truck-tiers · grant_truck_tier_tq1.sql)
// ที่เดียวสำหรับกำหนด: ค่าสมาชิกรถ ค่าบริหารเที่ยว เวลาที่รถประจำเสนอราคาก่อน และส่วนแบ่งให้เจ้าของคิว · โหลดหลัง js/dashboard.js
(function truckTiers() {
  const el = document.getElementById("truckTiersAdmin");
  if (!el) return;
  const API = AgroLinkAdminAPI; const esc = escapeHtml;
  const WHEEL = { motorcycle: "มอเตอร์ไซค์", car: "รถเก๋ง", suv: "SUV/MPV", pickup: "ปิกอัพ", "6w": "6 ล้อ", "10w": "10 ล้อ", trailer: "รถพ่วง" };
  const TIER = { regular: ["รถประจำ", "status-approved"], general: ["รถทั่วไป", "status-pending"] };
  const JOB = { all: "ทุกประเภทงาน", direct: "เรียกรถทั่วไป", local: "เรียกรถในพื้นที่", multi_stop: "หลายจุดรับ-ส่ง", cross_border: "งานข้ามแดน", heavy: "รถหัวลาก", procurement: "ระบบจัดซื้อ", group_buy: "รวมออเดอร์" };
  const FIELD = { bid_regular_minutes: "เวลาที่รถประจำเสนอก่อน (0–1440 นาที จำนวนเต็ม)", fee_regular: "ค่าบริหารรถประจำ (0–20%)", fee_general: "ค่าบริหารรถทั่วไป (0–20%)", monthly_fee: "ค่าสมาชิกรถทั่วไปรายเดือน", yearly_fee: "ค่าสมาชิกรถทั่วไปรายปี", regular_monthly_fee: "ค่าสมาชิกรถประจำรายเดือน", regular_yearly_fee: "ค่าสมาชิกรถประจำรายปี", entry_fee: "ค่าแรกเข้ารถทั่วไป", regular_entry_fee: "ค่าแรกเข้ารถประจำ", share_fee: "ส่วนแบ่งค่าบริหาร (0–100%)", share_member: "ส่วนแบ่งค่าสมาชิก (0–100%)" };
  const errText = (e) => { const b = (e && e.body) || {}; if (b.field) return `ค่าไม่ถูกต้อง: ${FIELD[b.field] || b.field}`; return { entry_fee_required: "เปิดเก็บค่าแรกเข้าอยู่ ต้องมีอัตราอย่างน้อย 1 ช่อง", membership_fee_required: "เปิดบังคับเก็บค่าสมาชิกอยู่ ต้องมีอัตราอย่างน้อย 1 ช่อง", reason_required: "ใส่เหตุผลอย่างน้อย 3 ตัวอักษร", duty_required: "บัญชีนี้ไม่มีหน้าที่แก้อัตราเงิน", forbidden: "บัญชีนี้ไม่มีหน้าที่แก้อัตราเงิน" }[b.error] || (e && e.message) || "ไม่สำเร็จ"; };
  const v = (x) => (x === null || x === undefined ? "" : x); const pct = (x) => `${Number(x).toLocaleString("th-TH", { maximumFractionDigits: 2 })}%`;
  let D = null; let q = ""; let tier = ""; let list = null;
  const inp = (k, val, ph = "", max = "") => `<input type="number" min="0" step="0.01"${max ? ` max="${max}"` : ""} data-tt="${k}" value="${v(val)}" placeholder="${esc(ph)}">`;

  function render() {
    const f = D.fee; const lead = D.special.filter((r) => r.before_service); const RATE = [["regular_entry_fee", "รถประจำ แรกเข้า", "เท่ารถทั่วไป"], ["regular_monthly_fee", "รถประจำ ต่อเดือน", "เท่ารถทั่วไป"], ["regular_yearly_fee", "รถประจำ ต่อปี", "เท่ารถทั่วไป"], ["entry_fee", "รถทั่วไป แรกเข้า", ""], ["monthly_fee", "รถทั่วไป ต่อเดือน", ""], ["yearly_fee", "รถทั่วไป ต่อปี", ""]];
    const rows = D.rates.map((r) => `<fieldset style="border:0; border-top:1px solid #e5e7eb; margin:0; padding:10px 0 4px;"><legend style="font-weight:700; float:left; width:100%; margin-bottom:4px;">${WHEEL[r.wheel_class]}</legend>
      <div style="clear:both; display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:4px 12px;">${RATE.map(([k, l, ph]) => `<div class="field" style="margin-bottom:6px;"><label for="tt-${r.wheel_class}-${k}">${l}</label>${inp(`${r.wheel_class}.${k}`, r[k], ph).replace("<input", `<input id="tt-${r.wheel_class}-${k}"`)}</div>`).join("")}</div></fieldset>`).join("");
    el.innerHTML = `
      <div class="panel"><div class="detail-line"><strong>แยกอย่างไร</strong> — <strong>รถประจำ</strong> คือรถที่อยู่ในคิวหรือเส้นทางประจำที่เปิดใช้อยู่ · <strong>รถทั่วไป</strong> (รถจร รถเที่ยวกลับ) คือรถอื่นทั้งหมด</div>
        <div class="detail-line muted">ตอนนี้: รถประจำ ${D.counts.regular} คัน · รถทั่วไป ${D.counts.general} คัน${D.counts.manual ? ` · ทีมงานกำหนดเอง ${D.counts.manual} คัน` : ""}</div></div>
      <form id="ttForm">
        <div class="section-title" style="font-size:16px; margin-top:16px;">🪪 ค่าแรกเข้าและค่าสมาชิกรถ (บาทต่อคัน)</div>
        <p style="font-size:13px; color:var(--gray-500); margin:-6px 0 8px;">ใส่ 0 = ฟรี · ช่องรถประจำเว้นว่าง = ใช้อัตราเดียวกับรถทั่วไป · รถที่จ่ายแล้วใช้ได้จนหมดอายุ อัตราใหม่ใช้ตอนต่ออายุ · ค่าแรกเข้าเก็บครั้งเดียวต่อคัน</p>
        ${rows}
        <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-tt-copy>ใช้อัตราของปิกอัพกับรถที่ใหญ่กว่า</button></div>
        <div class="detail-line">${D.membership.required ? '<span class="badge status-approved">เปิดเก็บค่าสมาชิกแล้ว</span>' : '<span class="badge status-pending">ยังไม่เก็บค่าสมาชิก</span>'} ${D.membership.entry_required ? `<span class="badge status-approved">เก็บค่าแรกเข้า รถที่เพิ่มตั้งแต่ ${esc(D.membership.entry_from || "")}</span>` : '<span class="badge status-pending">ยังไม่เก็บค่าแรกเข้า</span>'} เปิดหรือปิดได้ที่ <button type="button" class="btn btn-ghost btn-sm" data-tt-go="seller-fees">💳 ค่าธรรมเนียม &amp; ค่าสมาชิก</button></div>
        <div class="section-title" style="font-size:16px; margin-top:16px;">🚚 ค่าบริหารเที่ยว (% ของค่าขนส่ง ผู้ขนส่งชำระให้ AgroLink)</div>
        <div class="form-grid">
          <div class="field"><label for="ttFr">รถประจำ (%)</label>${inp("fee.regular", f.regular, "อัตราตามบริการ", 20).replace("<input", '<input id="ttFr"')}</div>
          <div class="field"><label for="ttFg">รถทั่วไป (%)</label>${inp("fee.general", f.general, "อัตราตามบริการ", 20).replace("<input", '<input id="ttFg"')}</div>
        </div>
        ${f.service_ready ? `<label style="display:flex; gap:8px; align-items:flex-start; font-weight:400; margin:0 0 6px;"><input type="checkbox" data-tt-first ${f.first ? "checked" : ""} style="width:auto; margin:3px 0 0;"> ใช้อัตรา 2 ช่องนี้แทนอัตราตามบริการในงานเรียกรถทุกประเภท</label>` : ""}
        <p style="font-size:13px; color:var(--gray-500); margin:0 0 8px;">${f.first ? "" : "<strong>ตอนนี้งานเรียกรถคิดตามบริการ</strong> 2 ช่องนี้ยังไม่มีผล · "}อัตราตามบริการ: ${f.service.map((r) => `${esc(r.name_th)} ${pct(r.fee_percent)}`).join(" · ")} <button type="button" class="btn btn-ghost btn-sm" data-tt-go="transport-pricing">แก้อัตราตามบริการ</button><br>ช่องว่าง = ใช้อัตราตามบริการ · งานที่ได้ผู้ขนส่งแล้วใช้อัตราเดิม · คิดตามรถที่วิ่งจริง</p>
        ${lead.length ? `<div class="detail-line" style="color:#9a5b00;">⚠️ มีอัตราเฉพาะ ${lead.length} รายการที่ใช้ก่อนอัตราข้างบน: ${lead.slice(0, 4).map((r) => `${esc(r.carrier_name || JOB[r.job_type] || r.job_type)} ${pct(r.fee_percent)}`).join(" · ")}${lead.length > 4 ? " …" : ""} <button type="button" class="btn btn-ghost btn-sm" data-tt-go="transport-pricing">ดูและแก้</button></div>` : ""}
        <div class="section-title" style="font-size:16px; margin-top:16px;">⏱ งานเสนอราคา</div>
        <div class="form-grid"><div class="field"><label for="ttMin">ให้รถประจำเสนอราคาก่อน (นาที · 0 = เปิดพร้อมกัน)</label><input id="ttMin" type="number" min="0" max="1440" step="1" data-tt="bid_regular_minutes" value="${D.bid_regular_minutes}"></div></div>
        <p style="font-size:13px; color:var(--gray-500); margin:0 0 8px;">ถ้าไม่มีรถประจำที่รับงานนั้นได้ ระบบเปิดให้ทุกรายทันที · ผู้เรียกรถกดเปิดให้ทุกรายก่อนเวลาได้ · งานราคาระบบเสนอรถประจำก่อนอยู่แล้ว</p>
        <div class="section-title" style="font-size:16px; margin-top:16px;">🪙 ส่วนแบ่งให้เจ้าของคิว (%)</div>
        <div class="form-grid">
          <div class="field"><label for="ttSm">จากค่าสมาชิกรถ</label>${inp("share.member", D.share.member, "", 100).replace("<input", '<input id="ttSm"')}</div>
          <div class="field"><label for="ttSf">จากค่าบริหารเที่ยวของรถในคิว</label>${inp("share.fee", D.share.fee, "", 100).replace("<input", '<input id="ttSf"')}</div>
        </div>
        <p style="font-size:13px; color:var(--gray-500); margin:0 0 8px;">หักจากส่วนของ AgroLink ผู้ขนส่งไม่จ่ายเพิ่ม · รถอยู่หลายคิว ค่าสมาชิกแบ่งให้คิวแรกที่รับรถคันนั้น · ตั้งแยกรายคิวและจ่ายส่วนแบ่งที่ <button type="button" class="btn btn-ghost btn-sm" data-tt-go="transport-finance">💰 การเงินขนส่ง</button></p>
        <div class="action-row"><button type="submit" class="btn btn-primary">บันทึกทั้งหมด</button></div>
      </form>
      <div class="section-title" style="font-size:16px; margin-top:20px;">🚛 รายชื่อรถ</div>
      <form id="ttFind" class="form-grid" style="align-items:end;"><div class="field"><label for="ttQ">ทะเบียนหรือชื่อบริษัท</label><input id="ttQ" value="${esc(q)}" maxlength="80"></div>
        <div class="field"><label for="ttT">แบบรถ</label><select id="ttT">${[["", "ทุกแบบ"], ["regular", "รถประจำ"], ["general", "รถทั่วไป"], ["manual", "ทีมงานกำหนดเอง"]].map(([k, l]) => `<option value="${k}"${k === tier ? " selected" : ""}>${l}</option>`).join("")}</select></div><div class="field"><button class="btn btn-ghost btn-sm">ค้นหา</button></div></form>
      <div id="ttList"></div>`;
    rows2();
  }
  function rows2() {
    const box = el.querySelector("#ttList"); if (!box) return;
    if (!list) { box.innerHTML = '<div class="loading-line">กำลังโหลด…</div>'; return; }
    box.innerHTML = list.map((r) => `<div class="item-card"><div class="row"><span class="title">${esc(r.license_plate)} ${esc(r.plate_province || "")}</span><span class="badge ${TIER[r.tier][1]}">${TIER[r.tier][0]}</span></div>
      <div class="detail-line">${esc(r.org_name)} · ${esc(WHEEL[r.wheel_class] || "ยังไม่ระบุขนาด")}${r.paid_until ? ` · ค่าสมาชิกถึง ${esc(r.paid_until)}` : ""}</div>
      <div class="detail-line muted">${r.manual ? `ทีมงานกำหนด: ${esc(r.reason)}` : r.places ? `อยู่ใน ${esc(r.places)}` : "ไม่ได้อยู่ในคิวหรือเส้นทางประจำ"}</div>
      <div class="action-row">${r.tier === "regular" ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-tt-set="regular" data-id="${r.carrier_vehicle_id}">กำหนดเป็นรถประจำ</button>`}${r.tier === "general" ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-tt-set="general" data-id="${r.carrier_vehicle_id}">กำหนดเป็นรถทั่วไป</button>`}${r.manual ? `<button type="button" class="btn btn-ghost btn-sm" data-tt-set="auto" data-id="${r.carrier_vehicle_id}">ให้ระบบดูจากคิว</button>` : ""}</div></div>`).join("") || '<div class="empty-state">ไม่พบรถ</div>';
  }
  async function find() { list = null; rows2(); try { list = (await API.get(`/admin/truck-tiers/vehicles?q=${encodeURIComponent(q)}&tier=${tier}`)).vehicles; } catch (e) { list = []; toast(errText(e), true); } rows2(); }
  async function load() { try { D = await API.get("/admin/truck-tiers"); render(); await find(); } catch (e) { el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${esc(errText(e))}</div>`; } }

  el.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (e.target.id === "ttFind") { q = el.querySelector("#ttQ").value.trim(); tier = el.querySelector("#ttT").value; find(); return; }
    const g = (k) => el.querySelector(`[data-tt="${CSS.escape(k)}"]`).value.trim(); const rates = {};
    D.rates.forEach((r) => { rates[r.wheel_class] = Object.fromEntries(["monthly_fee", "yearly_fee", "regular_monthly_fee", "regular_yearly_fee", "entry_fee", "regular_entry_fee"].map((k) => [k, g(`${r.wheel_class}.${k}`)])); ["monthly_fee", "yearly_fee", "entry_fee"].forEach((k) => { if (rates[r.wheel_class][k] === "") rates[r.wheel_class][k] = 0; }); });
    const b = e.submitter; if (b) b.disabled = true;
    try {
      D = await API.put("/admin/truck-tiers/settings", { bid_regular_minutes: g("bid_regular_minutes"), fee: { regular: g("fee.regular"), general: g("fee.general") }, ...(el.querySelector("[data-tt-first]") ? { fee_first: el.querySelector("[data-tt-first]").checked } : {}), rates, share: { member: g("share.member") || 0, fee: g("share.fee") || 0 } });
      toast("บันทึกแล้ว — ใช้กับงานใหม่และการแจ้งโอนครั้งต่อไป"); render(); if (typeof loadCarrierMembershipAdmin === "function") loadCarrierMembershipAdmin();
    } catch (err) { toast(errText(err), true); if (b) b.disabled = false; }
  });
  el.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
    if (d.ttGo) { document.querySelector(`.admin-nav-item[data-page="${d.ttGo}"]`).click(); return; }
    if (d.ttCopy !== undefined) { const first = "pickup"; D.rates.filter((r) => ["6w", "10w", "trailer"].includes(r.wheel_class)).forEach((r) => ["regular_entry_fee", "regular_monthly_fee", "regular_yearly_fee", "entry_fee", "monthly_fee", "yearly_fee"].forEach((k) => { el.querySelector(`[data-tt="${r.wheel_class}.${k}"]`).value = el.querySelector(`[data-tt="${first}.${k}"]`).value; })); toast("คัดลอกแล้ว กดบันทึกเพื่อใช้จริง"); return; }
    if (d.ttSet) {
      let reason = null; if (d.ttSet !== "auto") { reason = prompt("เหตุผล"); if (!reason || !reason.trim()) return; }
      try { await API.put(`/admin/truck-tiers/vehicles/${d.id}`, { tier: d.ttSet, reason }); toast("บันทึกแล้ว"); await find(); } catch (err) { toast(errText(err), true); }
    }
  });
  document.querySelectorAll('[data-page="truck-tiers"]').forEach((b) => b.addEventListener("click", load));
}());
