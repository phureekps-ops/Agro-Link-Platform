// ระบบขนส่งรวม ช่วง 1 — ทีมงาน: ภาพรวมงานขนส่งทุกระบบ · ตรวจรถ/คนขับ · ค่าตั้ง (backend/src/routes/fleetCalendar.js .admin)
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast) และ ../js/fleet-ui.js
(function transportOverview() {
  const el = document.getElementById("transportOverview");
  if (!el) return;
  const F = window.AgroLinkFleet;
  const esc = (s) => escapeHtml(s).replace(/"/g, "&quot;");
  const num = (n) => Number(n || 0).toLocaleString("th-TH", { maximumFractionDigits: 1 });
  const KIND = { transport_job: "งานเรียกรถ", procurement_trip: "ระบบจัดซื้อ", group_buy_trip: "ประมูลรวมออเดอร์", coop_shipment: "เที่ยวรถสหกรณ์" };
  const ST = { open: ["หาผู้ขนส่ง", "status-pending"], awarded: ["รอจัดรถ", "status-pending"], assigned: ["จัดรถแล้ว", "status-active"], loading: ["ขึ้นสินค้า", "status-active"], in_transit: ["กำลังขนส่ง", "status-active"],
    delivered: ["ส่งถึงแล้ว", "status-approved"], completed: ["จบงาน", "status-approved"], cancelled: ["ยกเลิก", "status-declined"] };
  const REVIEW = { unverified: ["ยังไม่ส่งตรวจ", "status-pending"], pending: ["รอตรวจ", "status-active"], verified: ["ผ่านการตรวจ", "status-approved"], rejected: ["ไม่ผ่าน", "status-declined"], suspended: ["ถูกระงับ", "status-declined"] };
  const DOC = { registration: "เล่มทะเบียน", tax: "ป้ายภาษี", insurance: "ประกันภัย", transport_permit: "ใบอนุญาตขนส่ง", driver_license: "ใบขับขี่", photo: "ภาพถ่าย", other: "อื่น ๆ" };
  const BODY = { open: "กระบะเปิด", cage: "รถคอก", box: "ตู้ทึบ", reefer: "ตู้เย็น", flatbed: "พื้นเรียบ", tank: "ถังของเหลว", dump: "ดัมพ์", container: "หางบรรทุกตู้", tractor: "หัวลาก", other: "อื่น ๆ" };
  const WHEEL = { motorcycle: "มอเตอร์ไซค์", car: "รถเก๋ง", suv: "SUV/MPV", pickup: "กระบะ", "6w": "6 ล้อ", "10w": "10 ล้อ", trailer: "พ่วง/เทรลเลอร์" };
  const ERR = { reason_required: "กรอกเหตุผล", invalid_period: "ช่วงวันที่ไม่ถูกต้อง", invalid_transition: "สถานะเปลี่ยนไปแล้ว — โหลดใหม่", invalid_load_minutes: "เวลาขึ้นสินค้า 0–720 นาที", invalid_unload_minutes: "เวลาลงสินค้า 0–720 นาที", invalid_coop_default_hours: "เวลาเที่ยวรถสหกรณ์ 1–72 ชั่วโมง" };
  const errText = (e) => (e && e.body && e.body.error === "plate_verified_elsewhere" ? `ทะเบียนนี้ผ่านตรวจกับ ${e.body.org_name} แล้ว — ถ้าใช้รถร่วมกันจริง ใส่เหตุผลแล้วกดผ่านอีกครั้ง` : "") || ERR[e && e.message] || (e && e.message) || "ไม่สำเร็จ";
  const badge = (m, s) => { const [l, c] = m[s] || [s, ""]; return `<span class="badge ${c}">${esc(l)}</span>`; };
  const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
  const table = (h, rows) => `<div class="table-wrap"><table class="data-table"><thead><tr>${h.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  let tab = "work"; const W = { from: day(-14), to: day(14), kind: "", status: "", q: "" }; const R = { type: "vehicle", status: "pending", q: "" }; let seq = 0;

  function tabs(p) {
    return `<div class="action-row" style="margin-bottom:12px; flex-wrap:wrap;">${[["work", "งานขนส่งทุกระบบ"], ["fleet", `ตรวจรถและคนขับ${p ? ` (${p})` : ""}`], ["settings", "ค่าตั้ง"]].map(([k, l]) => `<button type="button" class="btn ${tab === k ? "btn-primary" : "btn-ghost"} btn-sm" data-to-tab="${k}" style="width:auto;">${l}</button>`).join("")}</div>`;
  }
  async function load() {
    const my = ++seq;
    try {
      const html = await ({ work: work, fleet: fleet, settings: settings }[tab])();
      if (my === seq) el.innerHTML = html;
    } catch (err) { if (my === seq) el.innerHTML = `${tabs()}<div class="empty-state">โหลดไม่สำเร็จ: ${esc(errText(err))}</div>`; }
  }
  async function work() {
    const d = await AgroLinkAdminAPI.get(`/admin/transport-network/overview?${new URLSearchParams(W)}`);
    const sum = (f) => d.counts.filter(f).reduce((t, c) => t + c.jobs, 0); const late = d.counts.reduce((t, c) => t + c.late, 0);
    const card = (l, v, sub, s) => `<button type="button" class="stat-card" data-to-status="${s === undefined ? "" : s}" style="text-align:left; cursor:pointer; ${s !== undefined && W.status === s && s ? "outline:2px solid #2e7d32;" : ""}"><div class="label">${l}</div><div class="value">${v}</div>${sub ? `<div class="muted" style="font-size:12px;">${sub}</div>` : ""}</button>`;
    const kinds = Object.keys(KIND).filter((k) => !W.kind || k === W.kind);
    const f = d.fleet;
    return `${tabs(f.vehicles_pending + f.drivers_pending)}
      <div class="stat-grid" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:10px; margin-bottom:12px;">
        ${card("รอหาผู้ขนส่ง", num(sum((c) => c.std_status === "open")), "", "open")}${card("รอจัดรถ", num(sum((c) => c.std_status === "awarded")), "", "awarded")}${card("จัดรถแล้ว", num(sum((c) => c.std_status === "assigned")), "", "assigned")}
        ${card("กำลังขนส่ง", num(sum((c) => ["loading", "in_transit"].includes(c.std_status))), "รวมกำลังขึ้นสินค้า", "in_transit")}${card("ล่าช้ากว่าแผน", num(late), "ยังไม่ออกรถ หรือเลยเวลาจบ", "late")}
        <div class="stat-card"><div class="label">รถในเครือข่าย</div><div class="value">${num(f.vehicles)}</div><div class="muted" style="font-size:12px;">${num(f.carriers)} บริษัท · ติดงานตอนนี้ ${num(f.vehicles_busy)} · ผ่านตรวจ ${num(f.vehicles_verified)}</div></div></div>
      ${table(["ระบบ", ...Object.keys(ST).map((s) => ST[s][0]), "รวมงาน", "รวมปริมาณ"], kinds.map((k) => { const c = d.counts.filter((x) => x.source_kind === k);
    return [esc(KIND[k]), ...Object.keys(ST).map((s) => num(c.filter((x) => x.std_status === s).reduce((t, x) => t + x.jobs, 0))), `<strong>${num(c.reduce((t, x) => t + x.jobs, 0))}</strong>`, num(c.reduce((t, x) => t + x.tons, 0))]; }))}
      <form id="toFilter" class="action-row" style="flex-wrap:wrap; margin:12px 0;"><input type="date" name="from" aria-label="ตั้งแต่" value="${W.from}" style="max-width:150px;"><input type="date" name="to" aria-label="ถึง" value="${W.to}" style="max-width:150px;">
        <select name="kind" aria-label="ระบบ" style="max-width:180px;"><option value="">ทุกระบบ</option>${Object.entries(KIND).map(([k, l]) => `<option value="${k}"${W.kind === k ? " selected" : ""}>${l}</option>`).join("")}</select>
        <select name="status" aria-label="สถานะ" style="max-width:170px;"><option value="">ทุกสถานะ</option><option value="late"${W.status === "late" ? " selected" : ""}>ล่าช้ากว่าแผน</option>${Object.entries(ST).map(([k, [l]]) => `<option value="${k}"${W.status === k ? " selected" : ""}>${l}</option>`).join("")}</select>
        <input name="q" aria-label="ค้นหา" value="${esc(W.q)}" placeholder="เลขงาน บริษัท ทะเบียน คนขับ สินค้า" style="max-width:240px;"><button class="btn btn-primary btn-sm" style="width:auto;">ค้นหา</button></form>
      ${d.rows.length ? table(["งาน", "ผู้ว่าจ้าง / สินค้า", "เส้นทาง", "ผู้ขนส่ง", "รถ / คนขับ", "เวลา", "สถานะ"], d.rows.map((r) => [
    `<strong>${esc(r.ref_no)}</strong><br><span class="muted">${esc(KIND[r.source_kind])}</span>`, `${esc(r.shipper_name || "-")}<br><span class="muted">${esc(r.cargo || "")}${r.tons ? ` · ${num(r.tons)}` : ""}</span>`,
    r.origin_province || r.dest_province ? `${esc(r.origin_province || "-")} → ${esc(r.dest_province || "-")}` : "-", esc(r.carrier_name || "-"), r.plate || r.driver_name ? `${esc(r.plate || "-")}<br><span class="muted">${esc(r.driver_name || "")}</span>` : "-",
    r.plan_start_at && r.plan_end_at ? esc(F.range(r.plan_start_at, r.plan_end_at)) : `${esc(r.work_date || "-")}<br><span class="muted">ยังไม่กำหนดเวลา</span>`, `${badge(ST, r.std_status)}${r.late ? '<br><span class="badge status-declined">ล่าช้า</span>' : ""}`]))
    + (d.rows.length === 300 ? '<div class="detail-line muted">แสดง 300 งานล่าสุด — กรองเพื่อดูเพิ่ม</div>' : "") : '<div class="empty-state">ไม่มีงานตามเงื่อนไข</div>'}`;
  }
  async function fleet() {
    const d = await AgroLinkAdminAPI.get(`/admin/transport-network/fleet?${new URLSearchParams(R)}`);
    const exp = (l, v) => (v ? `${l} ${v < day(0) ? `<strong style="color:#b42318;">${v} หมดอายุ</strong>` : v}` : `${l} <span class="muted">ไม่ระบุ</span>`);
    const act = (r) => [["approve", "✔ ผ่าน", "btn-approve", ["pending", "unverified", "rejected"]], ["reject", "ไม่ผ่าน", "btn-decline", ["pending"]], ["suspend", "ระงับ", "btn-decline", ["unverified", "pending", "verified", "rejected"]], ["restore", "ยกเลิกการระงับ", "btn-ghost", ["suspended"]]]
      .filter((a) => a[3].includes(r.review_status)).map(([k, l, c]) => `<button type="button" class="btn ${c} btn-sm" data-to-act="${k}" data-id="${esc(r.id)}">${l}</button>`).join(" ");
    return `${tabs()}<form id="toFleet" class="action-row" style="flex-wrap:wrap; margin-bottom:12px;">
        <select name="type" aria-label="ประเภท" style="max-width:130px;"><option value="vehicle">รถ</option><option value="driver"${R.type === "driver" ? " selected" : ""}>คนขับ</option></select>
        <select name="status" aria-label="สถานะ" style="max-width:220px;">${[...Object.entries(REVIEW).map(([k, [l]]) => [k, l]), ["duplicate", "ทะเบียนซ้ำ"], ["all", "ทั้งหมด"]].map(([k, l]) => `<option value="${k}"${R.status === k ? " selected" : ""}>${l}</option>`).join("")}</select>
        <input name="q" aria-label="ค้นหา" value="${esc(R.q)}" placeholder="ทะเบียน ชื่อ หรือบริษัท" style="max-width:220px;"><button class="btn btn-primary btn-sm" style="width:auto;">ค้นหา</button></form>
      ${d.rows.length ? d.rows.map((r) => `<div class="item-card"><div class="row"><span class="title">${esc(r.license_plate || r.full_name)}${r.plate_province ? ` ${esc(r.plate_province)}` : ""}</span>${badge(REVIEW, r.review_status)}</div>
        <div class="detail-line">${esc(r.org_name)}${r.status === "inactive" ? " · ปิดใช้งาน" : ""}</div>
        ${R.type === "vehicle" ? `<div class="detail-line">${esc(WHEEL[r.wheel_class] || "ไม่ระบุขนาด")}${r.body_type ? ` · ${esc(BODY[r.body_type])}` : ""}${r.is_refrigerated ? ` · ตู้เย็น${r.temp_min_c != null ? ` ${r.temp_min_c} ถึง ${r.temp_max_c}°C` : ""}` : ""}${r.capacity_ton ? ` · บรรทุก ${num(r.capacity_ton)} ตัน` : ""}${r.volume_cbm ? ` · ${num(r.volume_cbm)} ลบ.ม.` : ""}</div>
          <div class="detail-line">${exp("ประกันถึง", r.insurance_expires_on)} · ${exp("ภาษี/ทะเบียนถึง", r.registration_expires_on)}${r.permit_expires_on ? ` · ${exp("ใบอนุญาตขนส่งถึง", r.permit_expires_on)}` : ""}</div>` : `<div class="detail-line">โทร ${esc(r.phone)} · ใบขับขี่ ${esc(r.license_no)} ${esc(r.license_class || "")} · ${exp("หมดอายุ", r.license_expires_on)}</div>`}
        ${(r.also_in || []).length ? `<div class="detail-line" style="color:#b54708;">⚠ ขึ้นทะเบียนไว้กับ ${r.also_in.map(esc).join(", ")} ด้วย — ระบบใช้ปฏิทินจองเดียวกัน</div>` : ""}
        ${r.same_org ? '<div class="detail-line" style="color:#b42318;">⚠ บริษัทนี้ใส่ทะเบียนเดียวกันไว้มากกว่า 1 รายการ — ให้ผู้ขนส่งปิดใช้งานรายการที่ซ้ำ</div>' : ""}
        <div class="detail-line">เอกสาร: ${r.documents.length ? r.documents.map((x) => `<button type="button" class="btn btn-ghost btn-sm" data-to-file="${esc(x.file_id)}">${esc(DOC[x.doc_type])}</button>`).join(" ") : '<span class="muted">ไม่มี</span>'}</div>
        ${r.review_note ? `<div class="detail-line muted">หมายเหตุ: ${esc(r.review_note)}</div>` : ""}
        <div class="action-row" style="flex-wrap:wrap;"><input data-to-note="${esc(r.id)}" aria-label="เหตุผล" maxlength="300" placeholder="เหตุผล (จำเป็นเมื่อไม่ผ่านหรือระงับ)" style="max-width:300px;">${act(r)}</div></div>`).join("") : '<div class="empty-state">ไม่มีรายการ</div>'}`;
  }
  async function settings() {
    const s = await AgroLinkAdminAPI.get("/admin/transport-network/settings");
    const f = (n, l, v, lo, hi) => `<div class="field"><label for="to_${n}">${l}</label><input type="number" id="to_${n}" name="${n}" min="${lo}" max="${hi}" step="1" value="${v}"></div>`;
    return `${tabs()}<form id="toSettings" class="panel"><div class="form-grid">${f("load_minutes", "เผื่อเวลาขึ้นสินค้า (นาที)", s.load_minutes, 0, 720)}${f("unload_minutes", "เผื่อเวลาลงสินค้า (นาที)", s.unload_minutes, 0, 720)}${f("coop_default_hours", "เวลาต่อเที่ยวรถสหกรณ์ที่ไม่ระบุเวลาจบ (ชั่วโมง)", s.coop_default_hours, 1, 72)}</div>
      <label style="display:flex; gap:8px; align-items:flex-start; font-weight:400; margin:8px 0;"><input type="checkbox" name="require_verified" ${s.require_verified ? "checked" : ""} style="width:auto; margin-top:3px;"> <span>ต้องผ่านการตรวจเอกสารก่อนจึงจัดรถ/คนขับให้งานได้<br><span class="muted" style="font-size:12.5px;">เปิดเมื่อตรวจรถเดิมครบแล้ว — รถที่ยังไม่ผ่านตรวจ หรือประกัน/ภาษีหมดอายุ จะรับงานไม่ได้ทันที</span></span></label>
      <label style="display:flex; gap:8px; align-items:flex-start; font-weight:400; margin:8px 0;"><input type="checkbox" name="require_doc_dates" ${s.require_doc_dates ? "checked" : ""} style="width:auto; margin-top:3px;"> <span>รถต้องกรอกวันหมดประกันและวันหมดภาษีก่อนรับงาน<br><span class="muted" style="font-size:12.5px;">ตอนนี้ยังไม่กรอก ${num(s.undated)} จาก ${num(s.trucks)} คัน — เปิดแล้วรถเหล่านี้รับงานใหม่ไม่ได้จนกว่าจะกรอก</span></span></label>
      <button class="btn btn-primary btn-sm" style="width:auto;">บันทึก</button> <span class="muted" style="font-size:12.5px;">เวลาที่เผื่อใช้เป็นค่าประมาณเมื่อผู้ขนส่งไม่ระบุเวลาเอง · มีผลกับงานที่จัดรถใหม่</span></form>`;
  }
  el.addEventListener("click", async (e) => {
    const t = e.target.closest("button"); if (!t) return; const d = t.dataset;
    if (d.toTab) { tab = d.toTab; load(); return; }
    if (d.toStatus !== undefined) { W.status = W.status === d.toStatus ? "" : d.toStatus; load(); return; }
    if (d.toFile) {
      const w = window.open("", "_blank");
      try { const s = AgroLinkAdminAPI.getSession(); const r = await fetch(`${API_BASE}/storage/${d.toFile}`, { headers: { Authorization: `Bearer ${s.access_token}` } }); if (!r.ok) throw new Error("เปิดไฟล์ไม่ได้"); const u = URL.createObjectURL(await r.blob()); if (w) w.location = u; else window.location = u; } catch (err) { if (w) w.close(); toast(errText(err), true); }
      return;
    }
    if (d.toAct) {
      const note = el.querySelector(`[data-to-note="${CSS.escape(d.id)}"]`).value.trim();
      t.disabled = true;
      try { await AgroLinkAdminAPI.post(`/admin/transport-network/fleet/${R.type}/${d.id}/decision`, { action: d.toAct, note }); toast("บันทึกแล้ว"); await load(); } catch (err) { toast(errText(err), true); t.disabled = false; }
    }
  });
  el.addEventListener("submit", async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    if (e.target.id === "toFilter") { Object.keys(W).forEach((k) => { W[k] = String(f.get(k) || "").trim(); }); load(); }
    if (e.target.id === "toFleet") { Object.keys(R).forEach((k) => { R[k] = String(f.get(k) || "").trim(); }); load(); }
    if (e.target.id === "toSettings") {
      try { await AgroLinkAdminAPI.put("/admin/transport-network/settings", { load_minutes: f.get("load_minutes"), unload_minutes: f.get("unload_minutes"), coop_default_hours: f.get("coop_default_hours"), require_verified: f.get("require_verified") === "on", require_doc_dates: f.get("require_doc_dates") === "on" }); toast("บันทึกค่าตั้งแล้ว"); load(); } catch (err) { toast(errText(err), true); }
    }
  });
  document.querySelectorAll('[data-page="transport-overview"]').forEach((b) => b.addEventListener("click", load));
}());
