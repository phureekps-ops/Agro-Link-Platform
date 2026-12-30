// ระบบขนส่งรวม ช่วง 4 — งานที่เสนอถึงบริษัทตามลำดับสิทธิ์ (backend: /transport-network/carrier/offers · lib/dispatch.js)
// นับถอยหลังตามเวลาของเซิร์ฟเวอร์ · ตรวจงานใหม่ทุก 15 วินาที · มีงานใหม่ = เสียงเตือน + แถบด้านบนทุกหน้า · เปิดจากลิงก์แจ้งเตือน: dashboard.html?page=job-offers
// โหลดหลัง js/dashboard.js (AgroLinkLogisticsAPI, toast) ../js/fleet-ui.js และ ../js/truck-queue-ui.js
(function jobOffers() {
  const el = document.getElementById("jobOffers"); if (!el) return;
  const API = AgroLinkLogisticsAPI; const Q = window.AgroLinkTruckQueue; const { esc, L, dt } = Q; const F = window.AgroLinkFleet;
  const money = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const ERR = { offer_expired: "หมดเวลาตอบรับแล้ว — ระบบเสนองานให้รายถัดไป", offer_closed: "ข้อเสนอนี้ปิดแล้ว", offer_not_found: "ไม่พบข้อเสนอ", job_taken: "งานนี้มีผู้รับแล้วหรือถูกยกเลิก", transport_membership_required: "ต้องเป็นสมาชิกผู้ขนส่งที่ใช้งานอยู่ก่อนรับงานใหม่",
    transport_fee_overdue: "มีค่าธรรมเนียม AgroLink ค้างชำระเกินกำหนด — ชำระก่อนจึงรับงานใหม่ได้", staff_permission_denied: "บทบาทของท่านรับงานแทนบริษัทไม่ได้" };
  const errText = (e) => ERR[(e.body && e.body.error) || e.message] || Q.errText(e);
  const ST = { accepted: ["ได้งาน", "status-approved"], declined: ["ไม่รับ", "status-declined"], expired: ["ไม่ได้ตอบในเวลา", "status-declined"], withdrawn: ["ปิดไปก่อนตอบ", "status-pending"] };
  const canAnswer = () => !window.LOGISTICS_STAFF_ROLE || window.LOGISTICS_STAFF_ROLE === "logistics.dispatcher";
  const REASONS = ["รถไม่พร้อม", "ไม่มีคนขับ", "ราคาไม่คุ้ม", "เส้นทางไม่สะดวก", "อื่น ๆ"];
  let D = null; let skew = 0; let known = null; let declining = null; let busy = false; let dead = false;
  const bar = document.createElement("div"); bar.id = "offerBar"; bar.style.cssText = "display:none; margin-bottom:14px;"; document.getElementById("mainContainer").prepend(bar);
  const live = () => (D ? D.offers.filter((o) => o.status === "offered" && new Date(o.expires_at).getTime() > Date.now() + skew) : []);
  const visible = () => document.querySelector('[data-page-content="job-offers"]').style.display !== "none";
  const left = (o) => { const s = Math.max(0, Math.round((new Date(o.expires_at).getTime() - Date.now() - skew) / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)} ชม. ${Math.floor((s % 3600) / 60)} นาที` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  function beep() {
    try { const A = window.AudioContext || window.webkitAudioContext; const a = new A(); [0, 0.25].forEach((t) => { const o = a.createOscillator(); const g = a.createGain(); o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(a.destination); o.start(a.currentTime + t); o.stop(a.currentTime + t + 0.15); }); setTimeout(() => a.close(), 900); } catch (e) { /* เบราว์เซอร์ยังไม่อนุญาตเสียง */ }
  }
  const place = (j) => `${esc(j.origin_province)} → ${esc(j.dest_province)}`;
  function offer(o) {
    const j = o.job;
    return `<div class="item-card" data-offer="${o.offer_id}" style="border-left:4px solid var(--green-700, #15803d);">
      ${o.backup ? `<div style="margin-bottom:6px;"><span class="badge status-pending">🚚 งานรถสำรอง${o.backup.after_pickup ? " — ถ่ายสินค้าจากรถเดิมที่จุดนัด" : ""}</span></div>` : ""}<div class="row"><span class="title" style="font-size:17px;">${place(j)}</span><span class="badge status-pending" style="font-size:14px;">เหลือ <strong data-left="${o.offer_id}">${left(o)}</strong></span></div>
      <div class="detail-line">${esc(j.job_no)} · ${esc(j.cargo_desc)} (${esc(L.cargo[j.cargo_type] || j.cargo_type)}) · <strong>${money(j.weight_tons)} ตัน</strong>${j.volume_cbm ? ` ${money(j.volume_cbm)} ลบ.ม.` : ""} · ${money(j.distance_km)} กม.${j.temp_min_c !== null && j.temp_min_c !== undefined ? ` · ❄️ ${j.temp_min_c}–${j.temp_max_c}°C` : ""}</div>${j.multi && window.AgroLinkMultiStop ? window.AgroLinkMultiStop.summary(j.multi) : ""}${window.AgroLinkRig ? window.AgroLinkRig.board(j.rig) : ""}${window.AgroLinkBorder ? window.AgroLinkBorder.board(j.border) : ""}
      <div class="detail-line">🕒 ใช้รถ ${esc(F.range(o.plan_start_at, o.plan_end_at))} · 🚛 <strong>${esc(o.license_plate)}</strong>${o.uses_reservation ? ' · <span class="badge status-active">ใช้รอบที่จองไว้</span>' : ""}</div>
      ${j.requirements ? `<div class="detail-line muted">ข้อกำหนด: ${esc(j.requirements)}</div>` : ""}
      ${j.gather ? `<div class="detail-line">${j.gather.amount ? `รวมค่ารวบรวมสินค้า ${money(j.gather.amount)} บาทแล้ว` : ""}${j.gather.sales.some((s) => s.self) ? ` · นำมาส่งที่คิวรถเอง: ${escapeHtml(j.gather.sales.filter((s) => s.self).map((s) => s.seller).join(", "))}` : ""}</div>` : ""}<div class="detail-line" style="font-size:16px;">ค่าขนส่ง <strong>${money(o.price)} บาท</strong> <span class="muted" style="font-size:13px;">· ค่าธรรมเนียม AgroLink ${money(o.fee_percent)}%${o.truck_tier === "regular" ? " (รถประจำ)" : o.truck_tier ? " (รถทั่วไป)" : ""} = ${money(o.fee_amount)} · สุทธิ <strong>${money(o.net)}</strong> บาท · ${j.payer === "receiver" ? "ผู้รับสินค้าจ่าย" : "ผู้เรียกรถจ่าย"} (${j.payment_method === "cash" ? "เงินสด" : "โอน"})</span></div>
      <div class="detail-line muted">ได้รับข้อเสนอเพราะ: ${esc(o.reason)} · ผู้เรียกรถ ${esc(j.requester_name || "-")} · ที่อยู่และเบอร์เห็นหลังรับงาน</div>
      ${!canAnswer() ? '<div class="detail-line muted">ตอบรับได้ที่บัญชีองค์กร หรือพนักงานบทบาท “ผู้รับงานและจัดรถ”</div>' : declining === o.offer_id
    ? `<div class="action-row" style="flex-wrap:wrap;">${REASONS.map((r) => `<button type="button" class="btn btn-ghost btn-sm" data-jo-no="${o.offer_id}" data-reason="${r}">${r}</button>`).join("")}<button type="button" class="btn btn-ghost btn-sm" data-jo-back>← กลับ</button></div>`
    : `<div class="action-row" style="flex-wrap:wrap;"><select data-jo-driver aria-label="คนขับ" style="width:auto; max-width:240px; padding:10px; font-size:14px; border:1px solid var(--gray-300); border-radius:8px; background:#fff;"><option value="">${o.default_driver_id ? "คนขับประจำรถ (ถ้าว่าง)" : "เลือกคนขับทีหลัง"}</option>${D.drivers.map((d) => `<option value="${d.driver_id}"${d.driver_id === o.default_driver_id ? " selected" : ""}>${esc(d.full_name)}</option>`).join("")}</select>
        <button type="button" class="btn btn-approve" data-jo-yes="${o.offer_id}" style="min-width:130px;">✔ รับงาน</button><button type="button" class="btn btn-decline btn-sm" data-jo-decline="${o.offer_id}">ไม่รับ</button></div>`}</div>`;
  }
  function render() {
    if (!D) return;
    const l = live(); const old = D.offers.filter((o) => o.status !== "offered");
    // ไม่วาดทับขณะผู้ใช้กำลังเลือกคนขับ
    if (!(document.activeElement && document.activeElement.matches && document.activeElement.matches("[data-jo-driver]") && l.some((o) => el.querySelector(`[data-offer="${o.offer_id}"]`)))) {
      const chosen = Object.fromEntries([...el.querySelectorAll("[data-offer]")].map((x) => [x.dataset.offer, (x.querySelector("[data-jo-driver]") || {}).value]));
      el.innerHTML = `${l.length ? `<div style="display:grid; grid-template-columns:minmax(0,1fr); gap:12px;">${l.map(offer).join("")}</div>` : '<div class="empty-state">ยังไม่มีงานเสนอถึงท่านตอนนี้ — หน้านี้ตรวจงานใหม่ให้ทุก 15 วินาที<br><span class="muted">รถที่อยู่ในเส้นทางประจำหรือคิวรถ และเปิดรับงานอยู่ จะได้รับข้อเสนอก่อนเปิดให้ทุกราย</span></div>'}
        ${old.length ? `<div class="section-title" style="font-size:15px; margin-top:18px;">7 วันที่ผ่านมา</div>${old.slice(0, 40).map((o) => `<div class="item-card" style="padding:10px 14px;"><div class="row"><span>${esc(o.job.job_no)} · ${place(o.job)} · ${esc(o.license_plate)} · ${money(o.price)} บาท</span>${Q.badge(ST, o.status)}</div><div class="detail-line muted">${esc(dt(o.offered_at))}${o.decline_reason ? ` · ${esc(o.decline_reason)}` : ""}</div></div>`).join("")}` : ""}`;
      for (const [id, v] of Object.entries(chosen)) { const s = v && el.querySelector(`[data-offer="${id}"] [data-jo-driver]`); if (s) s.value = v; }
    }
    const b = document.getElementById("offerBadge"); b.textContent = l.length; b.style.display = l.length ? "" : "none"; tickBar();
  }
  function tickBar() {
    const l = live(); const show = l.length && !visible(); bar.style.display = show ? "" : "none";
    if (show) { const h = `<div class="panel" style="border:2px solid var(--green-700, #15803d); display:flex; justify-content:space-between; gap:10px; align-items:center; flex-wrap:wrap; padding:12px 14px;"><span>🔔 <strong>มีงานเสนอถึงท่าน ${l.length} งาน</strong> · ${place(l[0].job)} · เหลือเวลาตอบ <strong>${left(l[0])}</strong></span><button type="button" class="btn btn-primary btn-sm" style="width:auto;" data-jo-go>ดูและตอบรับ</button></div>`; if (bar.dataset.h !== h) { bar.innerHTML = h; bar.dataset.h = h; } }
    document.title = l.length ? `(${l.length}) งานเสนอถึงท่าน — AgroLink` : title;
  }
  const title = document.title;
  async function load() {
    if (dead) return;
    try {
      const x = await API.get("/transport-network/carrier/offers"); skew = new Date(x.now).getTime() - Date.now(); D = x;
      const ids = live().map((o) => o.offer_id);
      if (known && ids.some((i) => !known.has(i))) { beep(); if (!visible()) toast("มีงานขนส่งใหม่เสนอถึงท่าน"); }
      known = new Set([...(known || []), ...ids]); render();
    } catch (e) {
      const code = e.body && e.body.error;
      if (["not_transport_member", "staff_permission_denied"].includes(code)) dead = true;
      if (!D) el.innerHTML = `<div class="empty-state">${esc(code === "not_transport_member" ? "บัญชีนี้ยังไม่ผ่านการยืนยันบทบาทผู้ขนส่ง" : errText(e))}</div>`;
    }
  }
  const act = async (fn, ok) => { if (busy) return; busy = true; el.querySelectorAll("button").forEach((b) => { b.disabled = true; }); try { const r = await fn(); toast(ok(r)); } catch (e) { toast(errText(e), true); } busy = false; declining = null; await load(); };
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
    if (d.joYes) { const drv = b.closest("[data-offer]").querySelector("[data-jo-driver]").value; act(() => API.post(`/transport-network/carrier/offers/${d.joYes}/accept`, drv ? { driver_id: drv } : {}), (r) => `ได้งาน ${r.job_no} แล้ว — ${r.needs_driver ? "กำหนดคนขับต่อที่เมนูงานเรียกรถ" : `คนขับ ${r.driver.name} · ส่งลิงก์คนขับได้ที่เมนูงานเรียกรถ`}`); }
    if (d.joDecline) { declining = d.joDecline; render(); }
    if (d.joBack !== undefined) { declining = null; render(); }
    if (d.joNo) act(() => API.post(`/transport-network/carrier/offers/${d.joNo}/decline`, { reason: d.reason }), () => "แจ้งไม่รับงานแล้ว");
  });
  bar.addEventListener("click", (e) => { if (e.target.closest("[data-jo-go]")) { document.querySelector('.logistics-nav-item[data-page="job-offers"]').click(); show(); } });
  document.querySelectorAll('[data-page="job-offers"]').forEach((b) => b.addEventListener("click", () => { tickBar(); load(); }));
  function show() { const s = document.querySelector('[data-page-content="job-offers"]'); if (visible() && window.innerWidth < 900) window.scrollTo(0, s.getBoundingClientRect().top + window.scrollY - 12); }
  let shown = 0;
  setInterval(() => {
    const l = live(); if (l.length !== shown) { shown = l.length; render(); }
    l.forEach((o) => { const t = el.querySelector(`[data-left="${o.offer_id}"]`); if (t) t.textContent = left(o); }); tickBar();
  }, 1000);
  setInterval(() => { if (!busy) load(); }, 15000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
  document.addEventListener("logistics-staff", render);   // รู้บทบาทพนักงานแล้ว (team.js)
  load();
  const want = new URLSearchParams(window.location.search).get("page"); const nav = want && [...document.querySelectorAll(".logistics-nav-item[data-page]")].find((b) => b.dataset.page === want);
  if (nav) { nav.click(); setTimeout(show, 900); }   // จอเล็ก: เมนูอยู่ด้านบน จึงเลื่อนลงมาที่หน้าที่เปิด
}());
