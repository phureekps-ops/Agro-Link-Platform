// ระบบขนส่งรวม ช่วง 1 — ปฏิทินรถและคนขับ (backend/src/routes/fleetCalendar.js · grant_logistics_core_lg1.sql)
// รวมงานทุกระบบ (เรียกรถ · จัดซื้อ · ประมูลรวม · สหกรณ์) ในปฏิทินเดียว · เลื่อนเวลา · ช่วงซ่อมบำรุง/ลางาน · เอกสารและส่งตรวจ
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkLogisticsAPI, escapeHtml, toast) และ ../js/fleet-ui.js
(function fleetCalendar() {
  const el = document.getElementById("fleetCalendar");
  if (!el) return;
  const F = window.AgroLinkFleet;
  const esc = (s) => escapeHtml(s).replace(/"/g, "&quot;");
  const API = AgroLinkLogisticsAPI;
  const KIND = {
    transport_job: ["งานเรียกรถ", "#2e7d32"], procurement_trip: ["ระบบจัดซื้อ", "#1d4ed8"], group_buy_trip: ["ประมูลรวมออเดอร์", "#7c3aed"],
    coop_shipment: ["เที่ยวรถสหกรณ์", "#b45309"], route_reservation: ["จองรอบเส้นทางประจำ", "#0e7490"], freight_hold: ["กันรถตามราคาที่เสนอ", "#0f766e"], queue_trip: ["เที่ยวของคิวรถ", "#15803d"], fleet_block: ["ไม่ว่าง (ซ่อม/ลา)", "#6b7280"], other: ["งานของผู้ขนส่งรายอื่น", "#9ca3af"],
  };
  const ST = { open: "หาผู้ขนส่ง", awarded: "รอจัดรถ", assigned: "จัดรถแล้ว", loading: "ขึ้นสินค้า", in_transit: "กำลังขนส่ง", delivered: "ส่งถึงแล้ว", completed: "จบงาน", cancelled: "ยกเลิก" };
  const REVIEW = { unverified: ["ยังไม่ส่งตรวจ", "status-pending"], pending: ["รอทีมงานตรวจ", "status-active"], verified: ["ผ่านการตรวจ", "status-approved"], rejected: ["ไม่ผ่าน", "status-declined"], suspended: ["ถูกระงับ", "status-declined"] };
  const DOC = { registration: "เล่มทะเบียนรถ", tax: "ป้ายภาษี", insurance: "กรมธรรม์ประกันภัย", transport_permit: "ใบอนุญาตประกอบการขนส่ง", driver_license: "ใบขับขี่", photo: "ภาพถ่าย", other: "อื่น ๆ" };
  const ERR = { document_required: (b) => `แนบ${DOC[b.doc_type] || "เอกสาร"}ก่อนส่งตรวจ`, already_submitted: () => "ส่งตรวจแล้ว", work_closed: () => "งานนี้จบหรือยกเลิกแล้ว", reason_required: () => "กรอกเหตุผล",
    vehicle_or_driver_required: () => "เลือกรถหรือคนขับ", resource_suspended: () => "รายการนี้ถูกระงับ — ติดต่อ AgroLink", too_many_documents: () => "แนบเอกสารได้ไม่เกิน 15 ไฟล์", file_too_large: () => "ไฟล์ใหญ่เกิน 5 MB",
    unsupported_content_type: () => "รองรับไฟล์ภาพ JPG/PNG และ PDF", content_type_mismatch: () => "ไฟล์เสียหรือนามสกุลไม่ตรงชนิดไฟล์" };
  const errText = (e) => { const b = (e && e.body) || {}; return F.errorText(b) || (ERR[b.error] && ERR[b.error](b)) || (e && e.message) || "ไม่สำเร็จ"; };
  const today = () => F.toInput(new Date()).slice(0, 10);
  const addDays = (d, n) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);
  let from = today(); let days = 7; let mode = "vehicle"; let DATA = null; let SEL = null; let DOCS = null; let seq = 0;

  async function load() {
    const my = ++seq;
    try {
      const d = await API.get(`/logistics/fleet/calendar?from=${from}&days=${days}`);
      if (my !== seq) return;
      DATA = d; render();
    } catch (err) { if (my === seq) el.innerHTML = `<div class="empty-state">โหลดปฏิทินไม่สำเร็จ: ${esc(errText(err))}</div>`; }
  }

  const t0 = () => new Date(`${from}T00:00:00+07:00`).getTime();
  function bar(b) {
    const span = days * 864e5;
    const a = Math.max(0, (new Date(b.start_at).getTime() - t0()) / span); const z = Math.min(1, (new Date(b.end_at).getTime() - t0()) / span);
    const [name, color] = KIND[b.own && KIND[b.source_kind] ? b.source_kind : "other"];
    const text = b.own ? (b.source_kind === "fleet_block" ? b.label : `${b.dest_province ? `→ ${b.dest_province} · ` : ""}${b.label}`) : "ไม่ว่าง";
    const tip = `${name}: ${text}\n${F.range(b.start_at, b.end_at)}${b.std_status ? `\n${ST[b.std_status] || b.std_status}` : ""}${b.overdue ? "\nเลยเวลาจบตามแผน" : ""}`;
    return `<button type="button" data-fc-bar="${esc(b.booking_id)}" title="${esc(tip)}" aria-label="${esc(tip)}" style="position:absolute; top:5px; height:28px; left:${(a * 100).toFixed(3)}%; width:max(6px, calc(${((z - a) * 100).toFixed(3)}% - 2px));
      background:${color}; opacity:${b.status === "done" ? 0.45 : 1}; color:#fff; border:${b.overdue ? "2px solid #b42318" : "0"}; ${SEL === b.booking_id ? "outline:3px solid #f59e0b;" : ""} border-radius:5px; font-size:11.5px; line-height:1; padding:0 5px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; text-align:left; cursor:pointer;">${esc(text)}</button>`;
  }
  function grid() {
    const rig = mode === "equipment"; const list = rig ? DATA.equipment || [] : mode === "vehicle" ? DATA.vehicles : DATA.drivers;
    const active = list.filter((r) => r.status === "active");
    if (!active.length) return rig ? '<div class="empty-state">ยังไม่มีหางหรือตู้ — เพิ่มที่เมนู "🧰 หาง ตู้ และการคืน"</div>' : `<div class="empty-state">ยังไม่มี${mode === "vehicle" ? "รถ" : "คนขับ"}ที่ใช้งานอยู่ — เพิ่มที่เมนู "🚛 ทะเบียนรถบรรทุก/รถพ่วง"</div>`;
    const cols = Array.from({ length: days }, (_, i) => addDays(from, i));
    const now = (Date.now() - t0()) / (days * 864e5);
    const hours = days === 1 ? [0, 3, 6, 9, 12, 15, 18, 21] : null;
    const head = (hours || cols).map((c) => (hours ? `<div style="flex:1; padding:6px 4px; border-left:1px solid var(--gray-300); font-size:12px;">${String(c).padStart(2, "0")}:00</div>`
      : `<div style="flex:1; padding:6px 4px; border-left:1px solid var(--gray-300); font-size:12px; ${c === today() ? "background:var(--green-100); font-weight:700;" : ""}">${new Date(`${c}T00:00:00Z`).toLocaleDateString("th-TH", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" })}</div>`)).join("");
    const n = (hours || cols).length;
    const rows = active.map((r) => {
      const id = rig ? r.equipment_id : mode === "vehicle" ? r.carrier_vehicle_id : r.driver_id;
      const bs = DATA.bookings.filter((b) => b.resource === (rig ? r.kind : mode) && b.resource_id === id);
      const [rl, rc] = REVIEW[r.review_status] || [r.review_status, ""];
      return `<div style="display:flex; border-top:1px solid var(--gray-300);">
        <div style="width:170px; flex:none; padding:5px 8px; position:sticky; left:0; background:#fff; z-index:2; border-right:1px solid var(--gray-300);">
          <div style="font-weight:700; font-size:13px;">${esc(rig ? r.registry_no : mode === "vehicle" ? r.license_plate : r.full_name)}</div>
          ${rig ? `<span class="muted" style="font-size:12px;">${r.kind === "trailer" ? "หาง" : "ตู้"}${r.size ? ` ${esc(r.size)}` : ""}${r.is_reefer ? " ❄️" : ""}</span>` : `<button type="button" data-fc-docs="${esc(id)}" class="badge ${rc}" style="border:0; cursor:pointer;" title="ดูเอกสารและส่งตรวจ">${esc(rl)}</button>`}</div>
        <div style="flex:1; position:relative; min-height:42px; background:repeating-linear-gradient(90deg, var(--gray-300) 0 1px, transparent 1px calc(100% / ${n}));">
          ${now > 0 && now < 1 ? `<div style="position:absolute; top:0; bottom:0; left:${(now * 100).toFixed(3)}%; width:2px; background:#b42318; opacity:.6;"></div>` : ""}${bs.map(bar).join("")}</div></div>`;
    }).join("");
    return `<div style="overflow-x:auto; border:1px solid var(--gray-300); border-radius:8px; background:#fff;"><div style="min-width:${days === 1 ? 900 : Math.max(760, 170 + days * 105)}px;">
      <div style="display:flex;"><div style="width:170px; flex:none; padding:6px 8px; font-size:12px; font-weight:700; position:sticky; left:0; background:#fff; z-index:2; border-right:1px solid var(--gray-300);">${rig ? "หาง/ตู้" : mode === "vehicle" ? "รถ" : "คนขับ"}</div>${head}</div>${rows}</div></div>`;
  }
  const planInputs = (key, a, b) => `<label style="font-size:13px;">เริ่ม <input type="datetime-local" data-fc-start="${esc(key)}" value="${F.toInput(a)}"></label>
      <label style="font-size:13px;">จบ <input type="datetime-local" data-fc-end="${esc(key)}" value="${F.toInput(b)}"></label>`;
  function detail() {
    const b = DATA.bookings.find((x) => x.booking_id === SEL);
    if (!b) return "";
    if (!b.own) return `<div class="panel" style="margin-top:12px;"><strong>ไม่ว่าง ${esc(F.range(b.start_at, b.end_at))}</strong><div class="detail-line muted">รถหรือคนขับนี้ขึ้นทะเบียนไว้กับผู้ขนส่งรายอื่นด้วย และติดงานของรายนั้น — ระบบไม่แสดงรายละเอียดงาน</div></div>`;
    const block = b.source_kind === "fleet_block";
    const can = !block && b.status === "active" && !["coop_shipment", "route_reservation", "freight_hold", "queue_trip"].includes(b.source_kind);
    return `<div class="panel" style="margin-top:12px;">
      <div class="row"><strong>${esc(KIND[b.source_kind][0])} · ${esc(b.label)}</strong> ${b.std_status ? `<span class="badge status-active">${esc(ST[b.std_status] || b.std_status)}</span>` : ""}${b.overdue ? ' <span class="badge status-declined">เลยเวลาจบตามแผน</span>' : ""}</div>
      <div class="detail-line">🕒 ${esc(F.range(b.start_at, b.end_at))}${b.plate ? ` · 🚛 ${esc(b.plate)}` : ""}${b.driver_name ? ` · 🧑‍✈️ ${esc(b.driver_name)}` : ""}</div>
      ${block ? "" : `<div class="detail-line">${esc(b.shipper_name || "")}${b.cargo ? ` · ${esc(b.cargo)}` : ""}${b.tons ? ` · ${Number(b.tons).toLocaleString("th-TH")} ตัน` : ""}${b.origin_province || b.dest_province ? ` · ${esc(b.origin_province || "-")} → ${esc(b.dest_province || "-")}` : ""}</div>`}
      ${can ? `<div class="action-row" style="flex-wrap:wrap;">${planInputs("sel", b.start_at, b.end_at)}<button type="button" class="btn btn-primary btn-sm" data-fc-plan="sel" data-kind="${esc(b.source_kind)}" data-id="${esc(b.source_id)}">เลื่อนเวลา</button></div>` : ""}
      ${b.source_kind === "route_reservation" ? '<div class="detail-line muted">จองรถไว้ให้รอบเส้นทางประจำ — ถึงเวลาตัดรอบแล้วไม่มีงาน ระบบคืนรถให้เอง <button type="button" class="btn btn-ghost btn-sm" data-fc-go="transport-routes">ไปที่เส้นทางประจำ</button></div>' : ""}
      ${b.source_kind === "freight_hold" ? '<div class="detail-line muted">ผู้ซื้อเลือกราคาที่เสนอไว้ ระบบกันรถคันนี้จนผู้ซื้อเรียกรถ ถ้าผู้ซื้อไม่ยืนยันในเวลา ระบบคืนรถให้เอง</div>' : ""}
      ${b.source_kind === "coop_shipment" ? '<div class="detail-line muted">เวลาของเที่ยวนี้สหกรณ์เป็นผู้กำหนด</div>' : ""}
      ${block && b.status === "active" ? `<button type="button" class="btn btn-decline btn-sm" data-fc-unblock="${esc(b.source_id)}">ยกเลิกช่วงไม่ว่าง</button>` : ""}</div>`;
  }
  const GOTO = { transport_job: ["transport-jobs", "ไปที่งานเรียกรถ"], group_buy_trip: ["gb-transport", "ไปที่ประมูลรวมออเดอร์"], coop_shipment: ["shipments", "ไปที่งานของสหกรณ์"] };
  function todo() {
    if (!DATA.todo.length) return "";
    return `<details class="panel" style="border-left:4px solid #f59e0b; margin-bottom:12px;" ${DATA.todo.length <= 6 ? "open" : ""}><summary style="cursor:pointer; font-weight:700;">⚠️ งานที่ต้องจัดการ ${DATA.todo.length} งาน</summary>
      ${DATA.todo.map((w) => `<div style="border-top:1px solid var(--gray-300); padding:8px 0; margin-top:6px;">
        <div class="detail-line"><span style="display:inline-block; width:10px; height:10px; border-radius:2px; background:${KIND[w.source_kind][1]};"></span> <strong>${esc(w.ref_no)}</strong> · ${esc(KIND[w.source_kind][0])} · ${esc(w.cargo || "")}${w.tons ? ` ${Number(w.tons).toLocaleString("th-TH")} ตัน` : ""}
          ${w.dest_province ? `· ${esc(w.origin_province || "-")} → ${esc(w.dest_province)}` : ""} · วันที่ ${esc(w.work_date || "-")}</div>
        ${w.needs_time ? `<div class="detail-line" style="color:#b54708;">จัดรถแล้ว (${esc(w.plate || "-")} · ${esc(w.driver_name || "-")}) แต่ยังไม่ได้จองเวลา หรือเวลาเดิมชนกับงานอื่น — กำหนดช่วงเวลาให้งานนี้</div>
          <div class="action-row" style="flex-wrap:wrap;">${planInputs(w.source_id, w.plan_start_at || `${w.work_date}T08:00:00+07:00`, w.plan_end_at || `${w.work_date}T12:00:00+07:00`)}
            <button type="button" class="btn btn-primary btn-sm" data-fc-plan="${esc(w.source_id)}" data-kind="${esc(w.source_kind)}" data-id="${esc(w.source_id)}">จองเวลา</button></div>`
    : `<div class="detail-line">ยังไม่ได้กำหนดรถและคนขับ ${GOTO[w.source_kind] ? `<button type="button" class="btn btn-ghost btn-sm" data-fc-go="${GOTO[w.source_kind][0]}">${GOTO[w.source_kind][1]}</button>` : '<a class="btn btn-ghost btn-sm" href="../ricetrade/dashboard.html">ไปที่พอร์ทัลระบบจัดซื้อ</a>'}</div>`}</div>`).join("")}</details>`;
  }
  function docsPanel() {
    if (!DOCS) return "";
    const v = DOCS.type === "vehicle" ? DATA.vehicles.find((x) => x.carrier_vehicle_id === DOCS.id) : DATA.drivers.find((x) => x.driver_id === DOCS.id);
    if (!v) return "";
    const [rl, rc] = REVIEW[DOCS.review_status] || ["", ""];
    const types = DOCS.type === "vehicle" ? ["registration", "tax", "insurance", "transport_permit", "photo", "other"] : ["driver_license", "photo", "other"];
    return `<div class="panel" style="margin-top:12px;" id="fcDocs"><div class="row"><strong>เอกสารของ ${esc(v.license_plate || v.full_name)}</strong> <span class="badge ${rc}">${esc(rl)}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-fc-docs-close="1">ปิด</button></div>
      ${DOCS.review_note ? `<div class="detail-line" style="color:#b54708;">หมายเหตุจากทีมงาน: ${esc(DOCS.review_note)}</div>` : ""}
      ${DOCS.documents.length ? `<ul style="margin:6px 0; padding-left:18px;">${DOCS.documents.map((d) => `<li>${esc(DOC[d.doc_type])} — ${esc(d.original_filename)} <button type="button" class="btn btn-ghost btn-sm" data-fc-doc-rm="${esc(d.document_id)}">ลบ</button></li>`).join("")}</ul>` : '<div class="detail-line muted">ยังไม่มีเอกสาร</div>'}
      <div class="action-row" style="flex-wrap:wrap;"><select id="fcDocType" aria-label="ประเภทเอกสาร" style="max-width:220px;">${types.map((t) => `<option value="${t}">${DOC[t]}</option>`).join("")}</select>
        <input type="file" id="fcDocFile" aria-label="เลือกไฟล์" accept="image/jpeg,image/png,application/pdf" style="max-width:260px;"><button type="button" class="btn btn-ghost btn-sm" data-fc-doc-add="1">แนบไฟล์</button>
        ${["unverified", "rejected"].includes(DOCS.review_status) ? '<button type="button" class="btn btn-primary btn-sm" data-fc-submit="1">ส่งให้ทีมงานตรวจ</button>' : ""}</div>
      <div class="detail-line muted">ไฟล์ภาพหรือ PDF ไม่เกิน 5 MB · เห็นเฉพาะท่านและทีมงาน AgroLink · แก้ทะเบียนหรือเลขใบขับขี่ภายหลังต้องส่งตรวจใหม่${DATA.settings.require_verified ? " · <strong>ขณะนี้ต้องผ่านการตรวจก่อนจึงรับงานได้</strong>" : ""}</div></div>`;
  }
  function render() {
    const V = DATA.vehicles.filter((v) => v.status === "active"); const D = DATA.drivers.filter((d) => d.status === "active");
    const s = `${from}T08:00:00+07:00`; const e = `${from}T17:00:00+07:00`;
    el.innerHTML = `${todo()}
      <div class="action-row" style="flex-wrap:wrap; margin-bottom:10px;">
        <button type="button" class="btn btn-ghost btn-sm" data-fc-nav="-1" aria-label="ก่อนหน้า">◀</button><button type="button" class="btn btn-ghost btn-sm" data-fc-nav="0">วันนี้</button><button type="button" class="btn btn-ghost btn-sm" data-fc-nav="1" aria-label="ถัดไป">▶</button>
        <input type="date" id="fcFrom" aria-label="เริ่มวันที่" value="${from}" style="max-width:160px;">
        <select id="fcDays" aria-label="ช่วงที่แสดง" style="max-width:120px;">${[[1, "1 วัน"], [7, "7 วัน"], [14, "14 วัน"]].map(([v, l]) => `<option value="${v}"${v === days ? " selected" : ""}>${l}</option>`).join("")}</select>
        <select id="fcMode" aria-label="แสดงตาม" style="max-width:150px;"><option value="vehicle"${mode === "vehicle" ? " selected" : ""}>ตามรถ</option><option value="driver"${mode === "driver" ? " selected" : ""}>ตามคนขับ</option><option value="equipment"${mode === "equipment" ? " selected" : ""}>ตามหาง/ตู้</option></select></div>
      <div style="display:flex; gap:12px; flex-wrap:wrap; font-size:12px; margin-bottom:8px;">${Object.values(KIND).map(([l, c]) => `<span><span style="display:inline-block; width:11px; height:11px; border-radius:2px; background:${c}; vertical-align:-1px;"></span> ${l}</span>`).join("")}</div>
      ${grid()}${detail()}${docsPanel()}
      <details class="panel" style="margin-top:12px;"><summary style="cursor:pointer; font-weight:700;">➕ เพิ่มช่วงไม่ว่าง (ซ่อมบำรุง · ลางาน)</summary>
        <div class="action-row" style="flex-wrap:wrap; margin-top:8px;"><select id="fcBlockWho" aria-label="รถหรือคนขับ" style="max-width:240px;"><optgroup label="รถ">${V.map((v) => `<option value="v:${esc(v.carrier_vehicle_id)}">${esc(v.license_plate)}</option>`).join("")}</optgroup>
          <optgroup label="คนขับ">${D.map((d) => `<option value="d:${esc(d.driver_id)}">${esc(d.full_name)}</option>`).join("")}</optgroup></select>${planInputs("block", s, e)}
          <input id="fcBlockReason" maxlength="200" placeholder="เหตุผล เช่น เปลี่ยนยาง" style="max-width:240px;"><button type="button" class="btn btn-primary btn-sm" data-fc-block="1">บันทึก</button></div></details>`;
  }
  const val = (attr, key) => { const x = el.querySelector(`[${attr}="${CSS.escape(key)}"]`); return x ? F.fromInput(x.value) : null; };
  async function openDocs(type, id) { DOCS = { type, id, ...(await API.get(`/logistics/fleet/documents/${type}/${id}`)) }; render(); const p = document.getElementById("fcDocs"); if (p) p.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
  const b64 = (file) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.onerror = no; r.readAsDataURL(file); });

  el.addEventListener("click", async (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    const d = t.dataset;
    if (d.fcNav !== undefined) { from = d.fcNav === "0" ? today() : addDays(from, Number(d.fcNav) * days); SEL = null; load(); return; }
    if (d.fcBar) { SEL = SEL === d.fcBar ? null : d.fcBar; render(); return; }
    if (d.fcGo) { document.querySelector(`[data-page="${d.fcGo}"]`).click(); return; }
    if (d.fcDocsClose) { DOCS = null; render(); return; }
    t.disabled = true;
    try {
      if (d.fcPlan) {
        await API.post(`/logistics/fleet/works/${d.kind}/${d.id}/plan`, { plan_start_at: val("data-fc-start", d.fcPlan), plan_end_at: val("data-fc-end", d.fcPlan) });
        toast("บันทึกเวลาแล้ว"); await load();
      } else if (d.fcBlock) {
        const [k, id] = (document.getElementById("fcBlockWho").value || "").split(":");
        await API.post("/logistics/fleet/blocks", { [k === "d" ? "driver_id" : "vehicle_id"]: id, start_at: val("data-fc-start", "block"), end_at: val("data-fc-end", "block"), reason: document.getElementById("fcBlockReason").value.trim() });
        toast("บันทึกช่วงไม่ว่างแล้ว"); await load();
      } else if (d.fcUnblock) { await API.post(`/logistics/fleet/blocks/${d.fcUnblock}/cancel`, {}); SEL = null; toast("ยกเลิกแล้ว"); await load();
      } else if (d.fcDocs) { await openDocs(mode, d.fcDocs);
      } else if (d.fcDocRm) { await API.post(`/logistics/fleet/documents/${d.fcDocRm}/remove`, {}); await openDocs(DOCS.type, DOCS.id);
      } else if (d.fcDocAdd) {
        const file = document.getElementById("fcDocFile").files[0]; const type = document.getElementById("fcDocType").value;
        if (!file) { toast("เลือกไฟล์ก่อน", true); t.disabled = false; return; }
        if (file.size > 5 * 1024 * 1024) { toast("ไฟล์ใหญ่เกิน 5 MB", true); t.disabled = false; return; }
        const up = await API.post("/storage/upload", { purpose: "fleet_document", filename: file.name, content_type: file.type, file_base64: await b64(file), uploaded_by: "logistics-portal" });
        await API.post("/logistics/fleet/documents", { resource_type: DOCS.type, resource_id: DOCS.id, doc_type: type, file_id: up.file_id });
        toast("แนบไฟล์แล้ว"); await openDocs(DOCS.type, DOCS.id);
      } else if (d.fcSubmit) { await API.post(`/logistics/fleet/${DOCS.type}s/${DOCS.id}/submit`, {}); toast("ส่งให้ทีมงานตรวจแล้ว"); await load(); await openDocs(DOCS.type, DOCS.id); }
    } catch (err) { toast(errText(err), true); t.disabled = false; }
  });
  el.addEventListener("change", (e) => {
    if (e.target.id === "fcFrom" && e.target.value) { from = e.target.value; SEL = null; load(); }
    if (e.target.id === "fcDays") { days = Number(e.target.value); SEL = null; load(); }
    if (e.target.id === "fcMode") { mode = e.target.value; SEL = null; DOCS = null; render(); }
  });
  document.querySelectorAll('[data-page="fleet-calendar"]').forEach((b) => b.addEventListener("click", load));
}());
