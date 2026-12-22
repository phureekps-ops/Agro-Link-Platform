// ระบบขนส่งรวม ช่วง 3 — ผู้ขนส่ง: ตารางรอบล่วงหน้าและตอบรับคำขอรถ · เส้นทางของฉัน · หาเส้นทาง · เส้นทางที่ฉันดูแล (backend/src/routes/transportRoutes.js)
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkLogisticsAPI, toast) และ ../js/transport-route-ui.js
(function transportRoutes() {
  const el = document.getElementById("transportRoutes");
  if (!el) return;
  const R = window.AgroLinkRoute; const Q = window.AgroLinkTruckQueue; const F = window.AgroLinkFleet; const API = AgroLinkLogisticsAPI; const { esc, num, badge, dt } = Q; const { L } = R;
  let tab = "schedule"; let seq = 0; let D = null; let from = null; let filter = { province: "", q: "" }; let openId = null;
  const readOnly = () => (window.LOGISTICS_STAFF_ROLE || "") === "logistics.viewer";
  const today = () => F.toInput(new Date()).slice(0, 10);
  // จำนวนคำขอรถที่รอตอบ บนเมนู
  const setBadge = (rs) => { const b = document.getElementById("routeAskBadge"); const k = rs.filter((v) => v.status === "requested").length; b.textContent = k ? `รอตอบ ${k}` : ""; b.style.display = k ? "" : "none"; };
  const countAsks = () => API.get("/logistics/routes/schedule?days=31").then((d) => setBadge(d.reservations)).catch(() => {});
  async function load() {
    const my = ++seq; from = from || today();
    try {
      const d = tab === "schedule" ? await API.get(`/logistics/routes/schedule?from=${from}&days=14`) : tab === "mine" ? await API.get("/logistics/routes/mine")
        : { ...(await API.get("/logistics/routes/mine")), found: (await API.get(`/logistics/routes?${new URLSearchParams(filter)}`)).routes };
      if (my === seq) { D = d; render(); }
    } catch (e) { if (my === seq) el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${esc(R.errText(e))}</div>`; }
  }
  const render = () => { el.innerHTML = `<div class="action-row" style="margin-bottom:12px; flex-wrap:wrap;">${[["schedule", "ตารางรอบล่วงหน้า"], ["mine", "เส้นทางของฉัน"], ["find", "หาเส้นทางและสมัคร"]].map(([k, l]) => `<button type="button" class="btn ${tab === k ? "btn-primary" : "btn-ghost"} btn-sm" data-r-tab="${k}">${l}</button>`).join("")}</div>${({ schedule, mine, find }[tab])()}`; };

  function schedule() {
    const roundOf = (id) => D.rounds.find((o) => o.round_id === id); const ask = D.reservations.filter((v) => v.status === "requested");
    const line = (o) => `${esc(o.route_name)} · ${esc(o.origin_name)} → ${esc(o.dest_name)}`; const pr = (v) => R.price(v);
    const byDay = [...new Set(D.rounds.map((o) => o.service_day))];
    return `${ask.length ? `<form id="rtRespond" class="panel" style="border-left:4px solid #f59e0b; margin-bottom:14px;"><strong>📨 คำขอรถที่รอท่านตอบ ${ask.length} รายการ</strong>
        ${ask.map((v) => { const o = roundOf(v.round_id); return `<label style="display:flex; gap:8px; align-items:flex-start; font-weight:400; border-top:1px solid var(--gray-300); padding:8px 0; margin-top:6px;"><input type="checkbox" name="v" value="${v.reservation_id}" ${readOnly() ? "disabled" : "checked"} style="width:auto; margin:3px 0 0;"><span><strong>${esc(v.license_plate)}</strong> · ${esc(R.dayTh(o.service_day))} รับ ${F.tm(o.pickup_at)} → ถึง ${esc(F.dt(o.arrive_at))}<br>${line(o)} · <strong>${esc(pr(v))}</strong><br><span class="muted">ท่านเป็น${L.role[v.role]}${o.forecast_tons !== null ? ` · คาดว่า ${num(o.forecast_tons)} ตัน` : ""}${o.note ? ` · ${esc(o.note)}` : ""} · ตอบภายใน ${esc(dt(v.respond_by))}</span></span></label>`; }).join("")}
        ${readOnly() ? "" : `<div class="action-row" style="flex-wrap:wrap; margin-top:6px;"><select name="driver" aria-label="คนขับ" style="width:auto;"><option value="">ยังไม่ระบุคนขับ</option>${D.drivers.map((d) => `<option value="${d.driver_id}">${esc(d.full_name)}</option>`).join("")}</select><button class="btn btn-approve btn-sm" value="1">✔ รับรอบที่เลือก</button><button class="btn btn-decline btn-sm" value="0">ไม่รับ</button></div>
        <div class="detail-line muted">รับแล้วระบบล็อกเวลารถในปฏิทิน · ถึงเวลาตัดรอบแล้วไม่มีงาน ระบบคืนรถให้เอง</div>`}</form>` : ""}
      <div class="action-row" style="flex-wrap:wrap; margin-bottom:10px;"><button type="button" class="btn btn-ghost btn-sm" data-r-nav="-14" aria-label="ก่อนหน้า">◀</button><button type="button" class="btn btn-ghost btn-sm" data-r-nav="0">วันนี้</button><button type="button" class="btn btn-ghost btn-sm" data-r-nav="14" aria-label="ถัดไป">▶</button><span>${esc(R.dayTh(D.from))} – ${esc(R.dayTh(D.to))}</span></div>
      ${byDay.length ? byDay.map((day) => `<div class="section-title" style="font-size:15px; margin:14px 0 8px;">${esc(R.dayTh(day))}</div>${R.stack(D.rounds.filter((o) => o.service_day === day).map((o) => {
    const vs = D.reservations.filter((v) => v.round_id === o.round_id);
    return `<div class="item-card"><div class="row"><span class="title">${F.tm(o.pickup_at)} ${esc(o.route_name)} <span class="muted">${esc(o.route_no)}</span></span><span class="badge ${o.booked >= o.trucks ? "status-approved" : "status-pending"}">รถในรอบ ${o.booked}/${o.trucks}</span></div>
          <div class="detail-line">${esc(o.origin_name)} (${esc(o.origin_province)}) → ${esc(o.dest_name)} (${esc(o.dest_province)}) · ออก ${F.tm(o.depart_at)} · ถึง ${esc(F.dt(o.arrive_at))}</div><div class="detail-line muted">${o.past_cutoff ? "ตัดรอบแล้ว" : `ตัดรอบ ${esc(dt(o.cutoff_at))}`}${o.forecast_tons !== null ? ` · คาดว่า ${num(o.forecast_tons)} ตัน` : ""}${o.note ? ` · ${esc(o.note)}` : ""}</div>
          ${vs.map((v) => `<div class="detail-line" style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;"><strong>🚛 ${esc(v.license_plate)}</strong>${v.driver_name ? ` 🧑‍✈️ ${esc(v.driver_name)}` : ""} ${badge(L.res, v.status)} <span class="muted">${v.status === "reserved" ? `คืนรถ ${esc(dt(v.release_at))} หากไม่มีงาน` : esc(v.work_no || v.reason || "")}</span>${!readOnly() && ["reserved", "confirmed"].includes(v.status) && !o.past_cutoff ? `<button type="button" class="btn btn-ghost btn-sm" data-r-cancel="${v.reservation_id}">ยกเลิกการจอง</button>` : ""}</div>`).join("")}</div>`;
  }).join(""))}`).join("") : '<div class="empty-state">ไม่มีรอบรถในช่วงนี้ — รอบจะแสดงเมื่อรถของท่านได้รับอนุมัติเป็นรถประจำเส้นทาง</div>'}`;
  }
  function mine() {
    if (!D.routes.length) return '<div class="empty-state">รถของท่านยังไม่ได้ประจำเส้นทางใด — เริ่มที่ “หาเส้นทางและสมัคร”</div>';
    return R.stack(D.routes.map((r) => `<div class="item-card"><div class="row"><span class="title">${esc(r.name)} <span class="muted">${esc(r.route_no)}</span></span>${badge(L.route, r.status)}</div><div class="detail-line">ดูแลโดย ${esc(r.owner_name)}${r.contact_phone ? ` · โทร ${esc(r.contact_phone)}` : ""}</div>${R.routeInfo(r)}${r.sla ? `<div class="detail-line">ระดับบริการ: ${esc(r.sla)}</div>` : ""}
      ${D.trucks.filter((t) => t.route_id === r.route_id).map((t) => `<div class="detail-line" style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; border-top:1px solid var(--gray-300); padding-top:8px;"><strong>🚛 ${esc(t.license_plate)}</strong> ${t.status === "active" ? `<span class="badge status-active">${L.role[t.role]} ลำดับ ${t.rank}</span>` : `<span class="muted">ขอเป็น${L.role[t.requested_role]}</span>`} ${badge(L.truck, t.status)} <span class="muted">วิ่ง ${esc(R.days(t.days))}${t.offer_price ? ` · เสนอ ${num(t.offer_price)} บาท` : ""}${t.effective_until ? ` · ถึง ${esc(t.effective_until)}` : ""}${t.decision_note ? ` · ${esc(t.decision_note)}` : ""}</span>
        ${!readOnly() && ["pending", "active"].includes(t.status) ? `<button type="button" class="btn btn-ghost btn-sm" data-r-leave="${t.route_truck_id}">${t.status === "pending" ? "ยกเลิกคำขอ" : "ออกจากเส้นทาง"}</button>` : ""}</div>`).join("")}</div>`).join(""));
  }
  function applyForm(r) {
    const used = D.trucks.filter((t) => t.route_id === r.route_id && ["pending", "active", "suspended"].includes(t.status)).map((t) => t.carrier_vehicle_id);
    return `<form data-r-apply="${r.route_id}" style="background:var(--gray-100); padding:10px; border-radius:8px; margin-top:8px;">${r.sla ? `<div class="detail-line"><strong>ระดับบริการที่ตกลง:</strong> ${esc(r.sla)}</div>` : ""}${r.rules ? `<div class="detail-line" style="white-space:pre-wrap;"><strong>เงื่อนไข:</strong> ${esc(r.rules)}</div>` : ""}<div class="detail-line"><strong>เลือกรถ</strong></div>
      ${D.vehicles.filter((v) => v.status === "active").map((v) => { const no = used.includes(v.carrier_vehicle_id) ? "อยู่ในเส้นทางนี้แล้ว" : r.vehicle_classes.length && !r.vehicle_classes.includes(v.wheel_class) ? (v.wheel_class ? "เส้นทางนี้ไม่รับขนาดนี้" : "ยังไม่ระบุขนาดรถ") : "";
    return `<label style="display:flex; gap:6px; align-items:center; font-weight:400; padding:3px 0; ${no ? "opacity:.6;" : ""}"><input type="checkbox" name="v" value="${v.carrier_vehicle_id}" ${no ? "disabled" : ""} style="width:auto; margin:0;"> ${esc(v.license_plate)} · ${esc(Q.L.cls[v.wheel_class] || "ไม่ระบุขนาด")}${v.capacity_ton ? ` · ${num(v.capacity_ton)} ตัน` : ""}${no ? ` <span class="muted">(${no})</span>` : ""}</label>`; }).join("") || '<div class="muted">ยังไม่มีรถที่ใช้งานอยู่</div>'}
      <div class="detail-line"><strong>วันที่รถวิ่งได้</strong></div>${R.checks("days", R.dayMap, R.dayMap.map((x) => x[0]))}
      <div class="action-row" style="flex-wrap:wrap; margin-top:8px;"><select name="role" aria-label="บทบาทที่ขอ" style="width:auto;"><option value="primary">ขอเป็นรถหลัก</option><option value="secondary" selected>ขอเป็นรถประจำเพิ่ม</option><option value="backup">ขอเป็นรถสำรอง</option></select><input type="number" name="price" min="0" step="0.01" aria-label="ราคาที่เสนอ" placeholder="ราคาที่เสนอ (ไม่บังคับ)" style="max-width:180px;"><input name="phone" aria-label="เบอร์ติดต่อ" maxlength="20" placeholder="เบอร์ติดต่อ" style="max-width:150px;"><input name="note" aria-label="ข้อความ" maxlength="300" placeholder="ข้อความ (ไม่บังคับ)" style="max-width:220px;">
        <button class="btn btn-primary btn-sm">ส่งใบสมัคร</button><button type="button" class="btn btn-ghost btn-sm" data-r-close>ปิด</button></div><div class="detail-line muted">รถประจำได้รับข้อเสนอก่อนรถทั่วไป ไม่ใช่การรับประกันปริมาณงาน · รถหลัก/รถประจำเพิ่มต้องไม่ประจำเส้นทางอื่นในเวลาทับกัน</div></form>`;
  }
  function find() {
    return `<form id="rtFind" class="action-row" style="flex-wrap:wrap; margin-bottom:12px;"><select name="province" aria-label="จังหวัด" style="max-width:200px;"><option value="">ทุกจังหวัด</option>${TH_PROVINCES.map((p) => p[1]).sort((a, b) => a.localeCompare(b, "th")).map((p) => `<option${filter.province === p ? " selected" : ""}>${esc(p)}</option>`).join("")}</select><input name="q" aria-label="ค้นหาเส้นทาง" value="${esc(filter.q)}" placeholder="ชื่อเส้นทาง จุดต้นทาง ปลายทาง" style="max-width:240px;"><button class="btn btn-primary btn-sm">ค้นหา</button></form>
      ${D.found.length ? R.stack(D.found.map((r) => `<div class="item-card"><div class="row"><span class="title">${esc(r.name)} <span class="muted">${esc(r.route_no)}</span></span>${r.mine ? `<span class="badge status-active">รถของท่าน ${r.mine} คัน</span>` : ""}</div><div class="detail-line">ดูแลโดย ${esc(r.owner_name)} · รถหลัก ${r.primaries} คัน · รถประจำเพิ่ม/สำรอง ${r.others} คัน</div>${R.routeInfo(r)}
        ${readOnly() ? "" : openId === r.route_id ? applyForm(r) : `<div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-r-open="${r.route_id}">สมัครรถประจำ</button></div>`}</div>`).join("")) : '<div class="empty-state">ยังไม่มีเส้นทางที่เปิดรับตามเงื่อนไข</div>'}`;
  }

  const run = async (b, fn, ok) => { if (b) b.disabled = true; try { const r = await fn(); const m = typeof ok === "function" ? ok(r) : [ok]; toast(m[0], m[1]); countAsks(); await load(); } catch (e) { toast(R.errText(e), true); if (b) b.disabled = false; } };
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return undefined; const d = b.dataset;
    if (d.rTab) { tab = d.rTab; return load(); }
    if (d.rNav !== undefined) { from = d.rNav === "0" ? today() : new Date(new Date(`${from}T00:00:00Z`).getTime() + Number(d.rNav) * 864e5).toISOString().slice(0, 10); return load(); }
    if (d.rOpen) { openId = d.rOpen; return render(); }
    if (d.rClose !== undefined) { openId = null; return render(); }
    if (d.rLeave) return window.confirm("ออกจากเส้นทางนี้? การจองรอบที่ยังไม่วิ่งของรถคันนี้จะถูกยกเลิก") ? run(b, () => API.post(`/logistics/routes/trucks/${d.rLeave}/leave`, {}), "ออกจากเส้นทางแล้ว") : undefined;
    if (d.rCancel) { const note = window.prompt("เหตุผลที่ยกเลิก (ผู้ดูแลเส้นทางเห็น)"); if (note === null) return undefined; return run(b, () => API.post(`/logistics/routes/reservations/${d.rCancel}/cancel`, { note }), "ยกเลิกการจองแล้ว"); }
    return undefined;
  });
  el.addEventListener("submit", (e) => {
    e.preventDefault(); const t = e.target; const f = new FormData(t); const b = e.submitter;
    if (t.id === "rtFind") { filter = { province: f.get("province"), q: f.get("q").trim() }; load(); return; }
    if (t.id === "rtRespond") {
      const accept = b.value === "1"; const ids = f.getAll("v"); if (!ids.length) { toast("เลือกอย่างน้อย 1 รายการ", true); return; }
      let note = ""; if (!accept) { note = window.prompt("เหตุผลที่ไม่รับ (ไม่บังคับ)"); if (note === null) return; }
      run(b, () => API.post("/logistics/routes/reservations/respond", { ids, accept, driver_id: accept ? f.get("driver") : "", note }), (r) => { const bad = r.results.filter((x) => !x.ok); return [`${accept ? "รับรอบแล้ว" : "ตอบไม่รับแล้ว"} ${r.done} รายการ${bad.length ? ` · ไม่สำเร็จ ${bad.length}: ${R.bodyText(bad[0])}` : ""}`, bad.length > 0]; });
      return;
    }
    if (t.dataset.rApply) {
      run(b, async () => {
        const r = await API.post(`/logistics/routes/${t.dataset.rApply}/apply`, { vehicle_ids: f.getAll("v"), role: f.get("role"), days: f.getAll("days").map(Number), offer_price: f.get("price"), contact_phone: f.get("phone"), note: f.get("note") });
        const bad = r.results.filter((x) => !x.ok).map((x) => `${x.license_plate || ""} ${R.bodyText(x)}`); if (!r.applied) throw new Error(bad.join(" · ")); openId = null; return { r, bad };
      }, ({ r, bad }) => [`${r.results.some((x) => x.status === "active") ? "เพิ่มรถประจำแล้ว" : "ส่งใบสมัครแล้ว"} ${r.applied} คัน${bad.length ? ` · ไม่สำเร็จ ${bad.join(", ")}` : ""}`, bad.length > 0]);
    }
  });
  document.querySelectorAll('[data-page="transport-routes"]').forEach((b) => b.addEventListener("click", load));
  countAsks();
  const own = document.getElementById("routeOwner"); let mounted = null;
  document.querySelectorAll('[data-page="route-owner"]').forEach((b) => b.addEventListener("click", () => { if (!mounted) mounted = R.mountOwner(own, { api: API, base: "/route-owner", toast, readOnly: readOnly() }); mounted.home(); }));
}());
