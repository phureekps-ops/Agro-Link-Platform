/**
 * ระบบขนส่งรวม ช่วง 3 — เส้นทางประจำ (backend/src/routes/transportRoutes.js · grant_logistics_route_lg3.sql)
 *   AgroLinkRoute.L / .errText / .codeText / .routeInfo / .price   ข้อความที่ใช้ร่วมกัน
 *   AgroLinkRoute.mountOwner(el, { api, base, admin, toast, readOnly })   หน้าผู้ดูแลเส้นทาง — พอร์ทัลขนส่ง สหกรณ์ และแอดมิน
 * ต้องโหลด js/provinces.js, js/fleet-ui.js และ js/truck-queue-ui.js ก่อน
 */
window.AgroLinkRoute = (() => {
  const Q = window.AgroLinkTruckQueue; const F = window.AgroLinkFleet; const { esc, num, badge, dt } = Q;
  const L = {
    type: { fixed: "ประจำจุดต่อจุด", corridor: "หลายจุดตามแนวทาง", regional: "กระจายระหว่างจังหวัด", scheduled: "ตามตารางเวลา", on_demand: "เปิดเมื่อมีคำสั่งซื้อ" },
    role: { primary: "รถหลัก", secondary: "รถประจำเพิ่ม", backup: "รถสำรอง" },
    route: { ...Q.L.q, active: ["เปิดบริการ", "status-approved"], paused: ["ปิดชั่วคราว", "status-pending"] },
    truck: { pending: ["รออนุมัติ", "status-pending"], active: ["ประจำเส้นทาง", "status-approved"], suspended: ["ถูกระงับ", "status-declined"], rejected: ["ไม่ผ่าน", "status-declined"], left: ["ออกแล้ว", "status-declined"], removed: ["ถูกนำออก", "status-declined"] },
    res: { requested: ["รอตอบรับ", "status-pending"], reserved: ["จองรถแล้ว", "status-approved"], confirmed: ["ยืนยันมีงาน", "status-approved"], used: ["ใช้กับงานแล้ว", "status-approved"], declined: ["ไม่รับ", "status-declined"], expired: ["ไม่ตอบในเวลา", "status-declined"], released: ["ไม่มีงาน คืนรถแล้ว", "status-pending"], cancelled: ["ยกเลิก", "status-declined"] },
    reason: { out_of_period: "ไม่อยู่ในช่วงวันที่ประจำ", day_off: "ไม่วิ่งวันนี้", vehicle_inactive: "รถปิดใช้งาน", vehicle_suspended: "รถถูกระงับ", vehicle_not_verified: "ยังไม่ผ่านการตรวจเอกสาร", busy: "ติดงานอื่น", asked_other_round: "รอตอบรับรอบอื่นที่เวลาทับกัน", in_round: "อยู่ในรอบนี้แล้ว" },
  };
  const ERR = {
    invalid_name: "ชื่อเส้นทาง 3–120 ตัวอักษร", invalid_route_type: "เลือกประเภทเส้นทาง", invalid_place: "กรอกชื่อจุดต้นทางและปลายทาง", stops_required: "เส้นทางหลายจุดต้องมีจุดส่งระหว่างทางอย่างน้อย 1 จุด", service_area_required: "เส้นทางระหว่างจังหวัดต้องเลือกพื้นที่บริการอย่างน้อย 1 จังหวัด",
    invalid_stops: "กรอกชื่อและจังหวัดของจุดส่งให้ครบ", too_many_stops: (b) => `จุดส่งเกินจำนวนสูงสุด ${b.max} จุด`, invalid_cutoff: "เวลาตัดรอบ 0–168 ชั่วโมงก่อนรับสินค้า", invalid_price: "กรอกราคาให้ถูกต้อง", invalid_distance: "ระยะทางไม่ถูกต้อง", invalid_capacity: "ตัวเลขความจุไม่ถูกต้อง",
    invalid_times: "เวลาไม่ถูกต้อง — รับสินค้า ≤ ออกรถ < ถึงปลายทาง", invalid_days: "เลือกวันอย่างน้อย 1 วัน", invalid_trucks: "จำนวนรถ 1–100 คัน", invalid_date: "วันที่ต้องอยู่ในอนาคต ไม่เกิน 60 วัน", invalid_forecast: "ปริมาณคาดการณ์ไม่ถูกต้อง", invalid_rank: "ลำดับ 1–99", invalid_role: "เลือกบทบาทรถ",
    route_not_found: "ไม่พบเส้นทางนี้ หรือยังไม่เปิดใช้", route_paused: "เส้นทางนี้ปิดชั่วคราว", route_closed: "เส้นทางนี้ปิดถาวรแล้ว", route_not_active: "เส้นทางยังไม่เปิดบริการ", route_daily_limit: (b) => `เกินจำนวนเที่ยวต่อวันของเส้นทาง (${b.max} เที่ยว)`, on_demand_no_schedule: "เส้นทางแบบเปิดเมื่อมีคำสั่งซื้อ ใช้ “เพิ่มรอบพิเศษ” แทนตาราง",
    on_demand_has_schedule: "เลิกตารางเวลาทั้งหมดก่อนเปลี่ยนเป็นแบบเปิดเมื่อมีคำสั่งซื้อ", trucks_schedule_conflict: (b) => `เวลาทับกับเส้นทางอื่นที่รถประจำอยู่: ${(b.plates || []).join(", ")} — ปรับเป็นรถสำรองหรือเปลี่ยนเวลา`, schedule_conflict: (b) => `รถคันนี้ประจำเส้นทางอื่นในเวลาทับกัน${(b.routes || []).length ? ` (${b.routes.join(", ")})` : ""} — เป็นรถสำรองได้`,
    already_in_route: "รถคันนี้อยู่ในเส้นทางนี้แล้ว", truck_not_active: "รถคันนี้ไม่ได้ประจำเส้นทางแล้ว", truck_not_found: "ไม่พบรถ", round_not_found: "ไม่พบรอบรถ", round_closed: "รอบนี้ปิดหรือผ่านไปแล้ว", round_past_cutoff: "เลยเวลาตัดรอบแล้ว", round_full: (b) => `รอบนี้ขออีกได้ ${b.missing} คัน`, round_has_work: "รอบนี้มีงานใช้รถแล้ว ยกเลิกไม่ได้",
    trucks_below_reserved: (b) => `ขอหรือจองไว้แล้ว ${b.reserved} คัน — ลดต่ำกว่านี้ไม่ได้`, truck_not_available: (b) => `${b.license_plate || "รถ"}: ${L.reason[b.reason] || "ไม่ว่าง"}`, route_over_capacity: (b) => `เกินน้ำหนักสูงสุดของรอบ ${num(b.max_tons)} ตัน`, reservation_not_open: "คำขอนี้ตอบไปแล้วหรือหมดเวลา", reservation_not_active: "การจองนี้จบหรือยกเลิกแล้ว",
    reservation_not_found: "ไม่พบการจอง", too_many_pending_routes: "มีเส้นทางรออนุมัติครบ 10 เส้นทางแล้ว", paused_by_platform: "ทีมงาน AgroLink ปิดเส้นทางนี้ไว้ — ติดต่อทีมงานเพื่อเปิด", invalid_respond_hours: "เวลาตอบรับ 1–168 ชั่วโมง", role_not_verified: "ดูแลเส้นทางได้เมื่อองค์กรมีบทบาทผู้ขนส่งหรือสหกรณ์ที่ยืนยันแล้ว",
  };
  const bodyText = (b) => { const m = ERR[b.error]; return m ? (typeof m === "function" ? m(b) : m) : (F.errorText(b) || Q.codeText(b.error)); };
  const errText = (e) => (e && e.body && e.body.error ? bodyText(e.body) : Q.errText(e));
  const price = (r) => (r.price_type === "system" ? "ตามตารางราคา AgroLink" : `${num(r.price_amount)} บาท/${r.price_type === "per_trip" ? "เที่ยว" : "ตัน"}`);
  const days = (d) => (d.length === 7 ? "ทุกวัน" : d.map((x) => Q.L.day[x]).join(" "));
  const schedText = (s) => `${days(s.days)} · รับ ${s.pickup_time} · ออก ${s.depart_time} · ถึง ${s.arrive_time}${s.arrive_day ? ` (+${s.arrive_day} วัน)` : ""} · ${s.trucks} คัน/รอบ`;
  const dayTh = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("th-TH", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
  function routeInfo(r) {
    const via = r.stops.length ? ` → ${r.stops.map((s) => esc(s.name)).join(" → ")}` : "";
    return `<div class="detail-line">📍 ${esc(r.origin_name)} (${esc(r.origin_province)})${via} → ${esc(r.dest_name)} (${esc(r.dest_province)})${r.distance_km ? ` · ${num(r.distance_km)} กม.` : ""}</div>
      ${r.service_provinces.length ? `<div class="detail-line">พื้นที่บริการ: ${r.service_provinces.map(esc).join(", ")}</div>` : ""}
      <div class="detail-line">${esc(L.type[r.route_type])} · รับ${r.vehicle_classes.length ? `รถ ${r.vehicle_classes.map((c) => esc(Q.L.cls[c])).join(", ")}` : "รถทุกขนาด"}${r.cargo_types.length ? ` · ${r.cargo_types.map((c) => esc(Q.L.cargo[c])).join(", ")}` : ""} · ค่าขนส่ง <strong>${esc(price(r))}</strong></div>
      <div class="detail-line muted">ตัดรอบ ${num(r.cutoff_minutes / 60)} ชม. ก่อนรับสินค้า${r.max_tons ? ` · ไม่เกิน ${num(r.max_tons)} ตัน/รอบ` : ""}${r.max_cbm ? ` · ${num(r.max_cbm)} ลบ.ม./รอบ` : ""}${r.max_stops ? ` · ${r.max_stops} จุดส่ง/รอบ` : ""}${r.max_trips_per_day ? ` · ${r.max_trips_per_day} เที่ยว/วัน` : ""}</div>
      ${r.schedules.map((s) => `<div class="detail-line">🕒 ${esc(schedText(s))}${s.effective_until ? ` · ถึง ${esc(s.effective_until)}` : ""}</div>`).join("") || `<div class="detail-line muted">${r.route_type === "on_demand" ? "ไม่มีตารางประจำ — ผู้ดูแลเปิดรอบเมื่อมีคำสั่งซื้อ" : "ยังไม่มีตารางเวลา"}</div>`}`;
  }
  const stack = (html) => `<div style="display:grid; grid-template-columns:minmax(0,1fr); gap:12px;">${html}</div>`;
  const checks = (name, map, on) => `<div style="display:flex; flex-wrap:wrap; gap:6px 14px;">${map.map(([k, l]) => `<label style="font-weight:400; display:inline-flex; gap:5px; align-items:center;"><input type="checkbox" name="${name}" value="${k}" ${on.includes(k) ? "checked" : ""} style="width:auto; margin:0;"> ${esc(l)}</label>`).join("")}</div>`;
  const dayMap = Q.L.day.map((l, i) => [String(i), l]);

  function mountOwner(el, opt) {
    const { api, base, admin = false, toast, readOnly = false } = opt;
    let view = { page: "list" }; let LIST = []; let canCreate = false; let seq = 0; let filter = { status: "", q: "" }; let pickRound = null; let CAND = null;
    const provinces = () => TH_PROVINCES.map((p) => p[1]).sort((a, b) => a.localeCompare(b, "th"));
    const provSel = (name, val, blank = "เลือกจังหวัด") => `<select name="${name}" aria-label="${blank}"><option value="">${blank}</option>${provinces().map((p) => `<option${val === p ? " selected" : ""}>${esc(p)}</option>`).join("")}</select>`;
    const load = async () => { const my = ++seq; try { const h = await ({ list, form, detail }[view.page])(); if (my === seq) el.innerHTML = h; } catch (e) { if (my === seq) el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${esc(errText(e))}</div>`; } };
    const go = (v) => { view = v; pickRound = null; return load(); };
    const btn = (label, attrs, cls = "btn-ghost") => `<button type="button" class="btn ${cls} btn-sm" ${attrs}>${label}</button>`;
    const fetchList = async () => { const d = await api.get(`${base}/routes?${new URLSearchParams(filter)}`); LIST = d.routes; canCreate = d.can_create && !readOnly; };

    async function list() {
      await fetchList();
      const pend = LIST.filter((q) => q.status === "pending").length;
      return `${canCreate ? `<div class="action-row" style="margin-bottom:12px;">${btn(`+ ${admin ? "เพิ่มเส้นทาง" : "ขอเปิดเส้นทาง"}`, "data-rt-new", "btn-primary")}</div>` : ""}
        <form data-rt-filter class="action-row" style="flex-wrap:wrap; margin-bottom:12px;"><select name="status" aria-label="สถานะเส้นทาง" style="max-width:180px;"><option value="">ทุกสถานะ</option>${Object.entries(L.route).map(([k, [t]]) => `<option value="${k}"${filter.status === k ? " selected" : ""}>${t}</option>`).join("")}</select>
          <input name="q" aria-label="ค้นหาเส้นทาง" value="${esc(filter.q)}" placeholder="เลขเส้นทาง ชื่อ จังหวัด" style="max-width:240px;"><button class="btn btn-primary btn-sm" style="width:auto;">ค้นหา</button>${admin && pend ? `<span class="badge status-pending">รออนุมัติ ${pend} เส้นทาง</span>` : ""}</form>
        ${LIST.length ? stack(LIST.map(card).join("")) : `<div class="empty-state">${filter.q || filter.status || admin ? "ไม่มีเส้นทางตามเงื่อนไข" : `ยังไม่มีเส้นทางของท่าน${canCreate ? " — กด “ขอเปิดเส้นทาง” ทีมงานจะตรวจก่อนเปิดให้รถสมัคร" : ""}`}</div>`}`;
    }
    function card(r) {
      const step = (s, l, c) => btn(l, `data-rt-step="${s}" data-id="${r.route_id}"`, c); const short = r.need - r.booked;
      const acts = readOnly ? [] : [r.status !== "closed" && btn(r.status === "rejected" && !admin ? "แก้ไขและส่งใหม่" : "แก้ไข", `data-rt-edit="${r.route_id}"`),
        admin && ["pending", "rejected"].includes(r.status) && step("approve", "✔ อนุมัติ", "btn-approve"), admin && r.status === "pending" && step("reject", "ไม่ผ่าน", "btn-decline"), r.status === "active" && step("pause", "ปิดชั่วคราว"),
        r.status === "paused" && step("resume", "เปิดบริการ", "btn-approve"), admin && r.status === "closed" && step("reopen", "เปิดอีกครั้ง"), canCreate && r.status !== "closed" && step("close", "ปิดถาวร", "btn-decline")].filter(Boolean);
      return `<div class="item-card"><div class="row"><span class="title">${esc(r.name)} <span class="muted">${esc(r.route_no)}</span></span>${badge(L.route, r.status)}</div>${admin ? `<div class="detail-line">ผู้ดูแลเส้นทาง: <strong>${esc(r.owner_name)}</strong></div>` : ""}${routeInfo(r)}
        <div class="detail-line">🚛 รถหลัก <strong>${r.primaries}</strong> · รถประจำเพิ่ม <strong>${r.secondaries}</strong> · รถสำรอง <strong>${r.backups}</strong>${r.pending ? ` · <span class="badge status-pending">รออนุมัติ ${r.pending} คัน</span>` : ""}</div>
        ${r.status === "active" ? `<div class="detail-line">7 วันข้างหน้า ${r.rounds} รอบ · จองรถแล้ว ${r.booked}/${r.need} คัน ${r.rounds ? (short > 0 ? `<span class="badge status-pending">ยังขาด ${short} คัน</span>` : '<span class="badge status-approved">รถครบ</span>') : ""}</div>` : ""}
        ${r.status_note ? `<div class="detail-line muted">หมายเหตุ: ${esc(r.status_note)}</div>` : ""}<div class="action-row" style="flex-wrap:wrap;">${btn("จัดการรอบและรถ", `data-rt-open="${r.route_id}"`, "btn-primary")}${acts.join("")}</div></div>`;
    }

    // ---------------------------------------------------------------- ฟอร์มเส้นทาง
    const chips = () => view.area.map((p) => `<button type="button" class="badge status-active" data-rt-chip="${esc(p)}" style="border:0; cursor:pointer; margin:0 6px 6px 0;" aria-label="เอา ${esc(p)} ออก">${esc(p)} ✕</button>`).join("");
    const stopRow = (s) => `<div data-rt-stop style="display:flex; gap:8px; margin-bottom:6px;"><input data-k="name" aria-label="ชื่อจุดส่ง" maxlength="200" value="${esc(s.name)}" placeholder="ชื่อจุดส่ง" style="flex:2;"><div style="flex:1;">${provSel("stop_province", s.province, "จังหวัด")}</div><button type="button" class="btn btn-ghost btn-sm" data-rt-stop-rm aria-label="ลบจุดส่ง">✕</button></div>`;
    async function form() {
      const r = view.r || { name: "", route_type: "fixed", origin_name: "", dest_name: "", stops: [], service_provinces: [], cargo_types: [], vehicle_classes: [], cutoff_minutes: 720, price_type: "system", owner_org_id: null };
      view.area = [...r.service_provinces];
      const f = (l, h, full) => `<div class="field${full ? " full" : ""}"><label>${l}</label>${h}</div>`; const inp = (n, l, x = "") => `<input name="${n}" aria-label="${l}" value="${esc(r[n])}" ${x}>`; const numb = (n, l, step = 1) => `<input type="number" name="${n}" aria-label="${l}" min="0" step="${step}" value="${esc(r[n])}">`;
      return `<form data-rt-form class="panel"><div class="section-title" style="font-size:16px;">${view.r ? `แก้ไข ${esc(r.name)}` : admin ? "เพิ่มเส้นทางประจำ" : "ขอเปิดเส้นทางประจำ"}</div><div class="form-grid">
        ${f("ชื่อเส้นทาง", inp("name", "ชื่อเส้นทาง", 'maxlength="120" required placeholder="เช่น ตลาดไท – อยุธยา"'))}
        ${f("ประเภทเส้นทาง", `<select name="route_type" aria-label="ประเภทเส้นทาง">${Object.entries(L.type).map(([k, l]) => `<option value="${k}"${r.route_type === k ? " selected" : ""}>${l}</option>`).join("")}</select>`)}
        ${f("จุดต้นทาง", inp("origin_name", "จุดต้นทาง", 'maxlength="200" required placeholder="เช่น ตลาดไท ลาน 5"'))}${f("จังหวัดต้นทาง", provSel("origin_province", r.origin_province))}
        ${f("จุดปลายทาง", inp("dest_name", "จุดปลายทาง", 'maxlength="200" required'))}${f("จังหวัดปลายทาง", provSel("dest_province", r.dest_province))}
        ${f("จุดส่งระหว่างทาง (ตามลำดับ)", `<div data-rt-stops>${r.stops.map(stopRow).join("")}</div>${btn("+ เพิ่มจุดส่ง", "data-rt-stop-add")}`, true)}
        ${f("พื้นที่บริการเพิ่ม (เส้นทางระหว่างจังหวัด)", `${provSel("area_add", "", "+ เพิ่มจังหวัด")}<div data-rt-chips style="margin-top:6px;">${chips()}</div>`, true)}
        ${f("ระยะทาง (กม.)", numb("distance_km", "ระยะทาง", 0.1))}${f("ตัดรอบก่อนรับสินค้า (ชั่วโมง)", `<input type="number" name="cutoff_hours" aria-label="เวลาตัดรอบ" min="0" max="168" step="0.5" value="${r.cutoff_minutes / 60}" required>`)}
        ${f("น้ำหนักรวมสูงสุดต่อรอบ (ตัน)", numb("max_tons", "น้ำหนักสูงสุด", 0.1))}${f("ปริมาตรสูงสุดต่อรอบ (ลบ.ม.)", numb("max_cbm", "ปริมาตรสูงสุด", 0.1))}
        ${f("จุดส่งสูงสุดต่อรอบ", numb("max_stops", "จุดส่งสูงสุด"))}${f("เที่ยวสูงสุดต่อวัน", numb("max_trips_per_day", "เที่ยวสูงสุดต่อวัน"))}
        ${f("ค่าขนส่ง", `<select name="price_type" aria-label="วิธีคิดค่าขนส่ง"><option value="system">ตามตารางราคา AgroLink</option><option value="per_trip"${r.price_type === "per_trip" ? " selected" : ""}>กำหนดราคาต่อเที่ยว</option><option value="per_ton"${r.price_type === "per_ton" ? " selected" : ""}>กำหนดราคาต่อตัน</option></select>`)}
        ${f("ราคา (บาท — เมื่อกำหนดเอง)", numb("price_amount", "ราคา", 0.01))}${f("ให้รถประจำตอบรับงานภายใน (นาที — เว้นว่าง = ค่ากลาง)", numb("offer_minutes", "เวลาตอบรับงาน"))}
        ${f("ขนาดรถที่รับ (ไม่เลือก = ทุกขนาด)", checks("vehicle_classes", Object.entries(Q.L.cls), r.vehicle_classes), true)}${f("ประเภทสินค้า (ไม่เลือก = ทุกประเภท)", checks("cargo_types", Object.entries(Q.L.cargo), r.cargo_types), true)}
        ${f("ผู้ประสานงาน", inp("contact_name", "ผู้ประสานงาน", 'maxlength="120"'))}${f("เบอร์ติดต่อ", inp("contact_phone", "เบอร์ติดต่อ", 'maxlength="20"'))}
        ${admin ? f("ผู้ดูแลเส้นทาง", `<select name="owner_org_id" aria-label="ผู้ดูแลเส้นทาง">${ownerOpts(await owners(r, ""), r.owner_org_id)}</select><input type="search" data-rt-owner aria-label="ค้นหาผู้ดูแลเส้นทาง" placeholder="พิมพ์ชื่อเพื่อค้นหาผู้ขนส่ง/สหกรณ์" style="margin-top:6px;">`, true) : ""}
        ${f("ระดับบริการที่ตกลง (SLA)", `<textarea name="sla" aria-label="SLA" rows="2" maxlength="1000" placeholder="เช่น ถึงปลายทางก่อน 09:00 น. แจ้งเหตุล่าช้าภายใน 30 นาที">${esc(r.sla)}</textarea>`, true)}${f("เงื่อนไขอื่น", `<textarea name="rules" aria-label="เงื่อนไข" rows="3" maxlength="2000">${esc(r.rules)}</textarea>`, true)}</div>
        <div class="detail-line muted">รถประจำได้รับข้อเสนอก่อน ไม่ใช่การรับประกันปริมาณงานหรือรายได้</div><div class="action-row"><button class="btn btn-primary btn-sm" style="width:auto;">${view.r ? "บันทึก" : admin ? "เพิ่มเส้นทาง" : "ส่งให้ทีมงานตรวจ"}</button>${btn("ยกเลิก", "data-rt-back")}</div></form>`;
    }
    const ownerOpts = (x, sel) => `<option value="">AgroLink ดูแลเอง</option>${x.map((o) => `<option value="${o.org_id}"${o.org_id === sel ? " selected" : ""}>${esc(o.org_name)}</option>`).join("")}`;
    async function owners(r, text) { const o = (await api.get(`${base}/owners?${new URLSearchParams({ q: text })}`)).owners; return r.owner_org_id && !o.some((x) => x.org_id === r.owner_org_id) ? [{ org_id: r.owner_org_id, org_name: r.owner_name }, ...o] : o; }

    // ---------------------------------------------------------------- รายละเอียดเส้นทาง
    async function detail() {
      if (!LIST.some((x) => x.route_id === view.id) || view.fresh) { await fetchList(); view.fresh = false; }
      const r = LIST.find((x) => x.route_id === view.id); if (!r) return `<div class="empty-state">ไม่พบเส้นทาง</div>`;
      const tab = view.tab || "rounds";
      const head = `<div class="action-row" style="margin-bottom:10px; flex-wrap:wrap;">${btn("← ทุกเส้นทาง", "data-rt-back")}${[["rounds", "รอบรถ"], ["trucks", `รถประจำ${r.pending ? ` (${r.pending})` : ""}`], ["schedules", "ตารางเวลา"], ["offers", "งานที่เสนอ"], ["log", "ประวัติ"]].map(([k, l]) => btn(l, `data-rt-tab="${k}"`, tab === k ? "btn-primary" : "btn-ghost")).join("")}</div>
        <div class="section-title" style="font-size:16px;">${esc(r.name)} <span class="muted" style="font-size:13px;">${esc(r.route_no)}</span> ${badge(L.route, r.status)}</div>`;
      return head + await ({ rounds, trucks, schedules, log, offers: async () => Q.offersTable(await api.get(`${base}/routes/${r.route_id}/offers`)) }[tab])(r);
    }
    const timeInputs = (o = {}) => `<label style="font-size:13px;">รับสินค้า <input type="time" name="pickup_time" value="${o.p || "04:00"}" required style="width:auto;"></label><label style="font-size:13px;">ออกรถ <input type="time" name="depart_time" value="${o.d || "05:00"}" required style="width:auto;"></label>
        <label style="font-size:13px;">ถึงปลายทาง <input type="time" name="arrive_time" value="${o.a || "08:00"}" required style="width:auto;"></label><select name="arrive_day" aria-label="ถึงวันไหน" style="width:auto;"><option value="0">วันเดียวกัน</option><option value="1">วันถัดไป</option><option value="2">+2 วัน</option><option value="3">+3 วัน</option></select>
        <label style="font-size:13px;">รถ <input type="number" name="trucks" min="1" max="100" value="1" required style="width:70px;"> คัน</label>`;
    async function rounds(r) {
      const from = view.from || F.toInput(new Date()).slice(0, 10); view.from = from;
      const d = await api.get(`${base}/routes/${r.route_id}/rounds?from=${from}&days=7`);
      const can = !readOnly && r.status === "active";
      return `${can ? `<form data-rt-auto class="panel" style="padding:12px; margin-bottom:12px;"><strong>ขอรถเข้ารอบล่วงหน้า</strong> <span class="muted" style="font-size:13px;">ระบบเลือกตามสิทธิ์: รถหลัก → รถประจำเพิ่ม → รถสำรอง ข้ามคันที่ไม่ว่าง</span>
          <div class="action-row" style="flex-wrap:wrap; margin-top:6px;"><select name="days" aria-label="ล่วงหน้า" style="width:auto;"><option value="3">3 วันข้างหน้า</option><option value="7" selected>7 วันข้างหน้า</option><option value="14">14 วันข้างหน้า</option></select><label style="font-size:13px;">ให้ตอบภายใน <input type="number" name="hours" min="1" max="168" value="24" required style="width:70px;"> ชม.</label><button class="btn btn-primary btn-sm" style="width:auto;">ส่งคำขอ</button></div></form>` : ""}
        <div class="action-row" style="flex-wrap:wrap; margin-bottom:10px;">${btn("◀", 'data-rt-nav="-7" aria-label="สัปดาห์ก่อน"')}${btn("วันนี้", 'data-rt-nav="0"')}${btn("▶", 'data-rt-nav="7" aria-label="สัปดาห์ถัดไป"')}<span>${esc(dayTh(d.from))} – ${esc(dayTh(d.to))}</span></div>
        ${d.rounds.length ? stack(d.rounds.map((o) => round(o, can)).join("")) : `<div class="empty-state">ไม่มีรอบรถในช่วงนี้${r.route_type === "on_demand" ? " — เพิ่มรอบเมื่อมีคำสั่งซื้อ" : r.schedules.length ? "" : " — เพิ่มที่แท็บตารางเวลา"}</div>`}
        ${can ? `<details class="panel" style="margin-top:12px;"><summary style="cursor:pointer; font-weight:700;">➕ เพิ่มรอบพิเศษ</summary><form data-rt-extra class="action-row" style="flex-wrap:wrap; margin-top:8px;"><label style="font-size:13px;">วันที่ <input type="date" name="service_date" required style="width:auto;"></label>${timeInputs()}<label style="font-size:13px;">คาดว่า <input type="number" name="forecast_tons" min="0" step="0.1" style="width:80px;"> ตัน</label><button class="btn btn-primary btn-sm">เพิ่มรอบ</button></form></details>` : ""}`;
    }
    const LIVE = ["requested", "reserved", "confirmed", "used"];
    function round(o, can) {
      const live = o.reservations.filter((v) => LIVE.includes(v.status)); const got = live.filter((v) => v.status !== "requested").length; const open = o.status === "open" && new Date(o.pickup_at) > new Date(); const left = o.trucks - live.length;
      const state = o.status === "cancelled" ? '<span class="badge status-declined">ยกเลิกรอบ</span>' : `<span class="badge ${got >= o.trucks ? "status-approved" : "status-pending"}">รถ ${got}/${o.trucks} คัน</span>`;
      return `<div class="item-card" ${o.status === "cancelled" ? 'style="opacity:.65;"' : ""}><div class="row"><span class="title">${esc(dayTh(o.service_day))} · รับ ${F.tm(o.pickup_at)} → ถึง ${esc(F.dt(o.arrive_at))}${o.schedule_id ? "" : ' <span class="badge status-active">รอบพิเศษ</span>'}</span>${state}</div>
        <div class="detail-line muted">${o.past_cutoff ? "ตัดรอบแล้ว" : `ตัดรอบ ${esc(dt(o.cutoff_at))}`}${o.forecast_tons !== null ? ` · คาดว่า ${num(o.forecast_tons)} ตัน` : ""}${o.note ? ` · ${esc(o.note)}` : ""}</div>
        ${o.reservations.map((v) => `<div class="detail-line" style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; border-top:1px solid var(--gray-300); padding-top:6px;"><strong>${esc(v.license_plate)}</strong> <span class="muted">${L.role[v.role]} · ${esc(v.carrier_name)}${v.driver_name ? ` · 🧑‍✈️ ${esc(v.driver_name)} ${esc(v.driver_phone)}` : ""}</span> ${badge(L.res, v.status)}
          <span class="muted">${v.status === "requested" ? `ตอบภายใน ${esc(dt(v.respond_by))}` : v.status === "reserved" ? `คืนรถ ${esc(dt(v.release_at))} หากไม่มีงาน` : v.status === "used" ? `${esc(v.work_no || "")} ${num(v.work_tons)} ตัน` : esc(v.reason || "")}</span>
          ${can && v.status === "reserved" ? btn("ยืนยันมีงาน", `data-rt-res="confirm" data-id="${v.reservation_id}"`, "btn-approve") : ""}${can && ["requested", "reserved", "confirmed"].includes(v.status) ? btn("ยกเลิก", `data-rt-res="cancel" data-id="${v.reservation_id}"`) : ""}</div>`).join("")}
        ${can && open ? (pickRound === o.round_id && CAND ? picker(o) : `<div class="action-row" style="flex-wrap:wrap;">${left > 0 && !o.past_cutoff ? btn(`เลือกรถเอง (ขาด ${left} คัน)`, `data-rt-pick="${o.round_id}"`, "btn-primary") : ""}${btn("แก้จำนวน/ปริมาณ", `data-rt-redit="${o.round_id}"`)}${live.some((v) => v.status === "used") ? "" : btn("ยกเลิกรอบ", `data-rt-rcancel="${o.round_id}"`, "btn-decline")}</div>
          <form data-rt-round="${o.round_id}" class="action-row" style="display:none; flex-wrap:wrap;"><label style="font-size:13px;">รถ <input type="number" name="trucks" min="1" max="100" value="${o.trucks}" style="width:70px;"> คัน</label><label style="font-size:13px;">คาดว่า <input type="number" name="forecast_tons" min="0" step="0.1" value="${esc(o.forecast_tons)}" style="width:80px;"> ตัน</label><input name="note" aria-label="หมายเหตุ" maxlength="300" value="${esc(o.note)}" placeholder="หมายเหตุถึงผู้ขนส่ง" style="max-width:220px;"><button class="btn btn-primary btn-sm">บันทึก</button></form>`) : ""}</div>`;
    }
    const picker = (o) => `<form data-rt-ask="${o.round_id}" style="background:var(--gray-100); padding:10px; border-radius:8px; margin-top:8px;"><strong>เลือกรถ (อีกไม่เกิน ${CAND.missing} คัน)</strong>
      ${CAND.trucks.map((t) => `<label style="display:flex; gap:6px; align-items:center; font-weight:400; padding:3px 0; ${t.reason ? "opacity:.6;" : ""}"><input type="checkbox" name="t" value="${t.route_truck_id}" ${t.reason ? "disabled" : ""} style="width:auto; margin:0;"> ${L.role[t.role]} ${t.rank} · ${esc(t.license_plate)} · ${esc(t.carrier_name)}${t.reason ? ` <span class="muted">(${L.reason[t.reason]})</span>` : ["declined", "expired"].includes(t.asked) ? ` <span class="muted">(${L.res[t.asked][0]}ก่อนหน้านี้)</span>` : ""}</label>`).join("") || '<div class="muted">เส้นทางนี้ยังไม่มีรถประจำ</div>'}
      <div class="action-row"><button class="btn btn-primary btn-sm">ส่งคำขอ</button>${btn("ปิด", "data-rt-unpick")}</div></form>`;
    async function trucks(r) {
      const d = await api.get(`${base}/routes/${r.route_id}/trucks`);
      return d.trucks.length ? stack(d.trucks.map((t) => {
        const act = (a, l, c) => btn(l, `data-rt-act="${a}" data-id="${t.route_truck_id}"`, c); const warn = [t.insurance_expired && "ประกันภัยหมดอายุ", t.registration_expired && "ภาษี/ทะเบียนหมดอายุ", t.vehicle_status !== "active" && "ผู้ขนส่งปิดใช้งานรถ"].filter(Boolean);
        return `<div class="item-card" data-rt-truck="${t.route_truck_id}"><div class="row"><span class="title">${t.status === "pending" ? "" : `<span class="badge status-active">${L.role[t.role]} ${t.rank}</span> `}${esc(t.license_plate)} <span class="muted">${esc(t.plate_province || "")}</span></span>${badge(L.truck, t.status)}</div>
          <div class="detail-line">${esc(t.carrier_name)}${t.contact_phone ? ` · โทร ${esc(t.contact_phone)}` : ""} · ${esc(Q.L.cls[t.wheel_class] || "ไม่ระบุขนาด")}${t.capacity_ton ? ` · ${num(t.capacity_ton)} ตัน` : ""}${t.is_refrigerated ? " · ตู้เย็น" : ""} · ${t.review_status === "verified" ? "ตรวจเอกสารแล้ว" : "ยังไม่ผ่านการตรวจเอกสาร"}${warn.length ? ` · <span style="color:#b42318;">⚠ ${warn.join(" · ")}</span>` : ""}</div>
          <div class="detail-line muted">ขอเป็น${L.role[t.requested_role]} · วิ่ง ${esc(days(t.days))}${t.offer_price ? ` · เสนอราคา ${num(t.offer_price)} บาท` : ""}${t.accepted + t.not_accepted ? ` · รับรอบ ${t.accepted} ไม่รับ/ไม่ตอบ ${t.not_accepted}` : ""}${t.note ? ` · “${esc(t.note)}”` : ""}${t.decision_note ? ` · ${esc(t.decision_note)}` : ""}</div>
          ${readOnly ? "" : `<div class="action-row" style="flex-wrap:wrap; align-items:center;"><select data-k="role" aria-label="บทบาทรถ" style="width:auto;">${Object.entries(L.role).map(([k, l]) => `<option value="${k}"${t.role === k ? " selected" : ""}>${l}</option>`).join("")}</select><label style="font-size:13px;">ลำดับ <input type="number" data-k="rank" min="1" max="99" value="${t.status === "pending" ? "" : t.rank}" placeholder="ต่อท้าย" style="width:80px;"></label>
              <label style="font-size:13px;">ถึงวันที่ <input type="date" data-k="until" value="${esc(t.effective_until)}" style="width:auto;"></label>${t.status === "pending" ? "" : btn("บันทึก", `data-rt-save="${t.route_truck_id}" data-from="${esc(t.effective_from)}"`)}</div>
            <div class="action-row" style="flex-wrap:wrap;"><input data-k="note" aria-label="เหตุผล" maxlength="300" placeholder="เหตุผล (จำเป็นเมื่อไม่รับ ระงับ หรือนำออก)" style="flex:1 1 260px; max-width:420px;">${t.status === "pending" ? act("approve", "✔ รับเป็นรถประจำ", "btn-approve") + act("reject", "ไม่รับ", "btn-decline") : t.status === "suspended" ? act("restore", "ยกเลิกการระงับ", "btn-approve") + act("remove", "นำออก", "btn-decline") : act("suspend", "ระงับ", "btn-decline") + act("remove", "นำออก", "btn-decline")}</div>`}</div>`;
      }).join("")) : '<div class="empty-state">ยังไม่มีรถสมัครเข้าเส้นทางนี้</div>';
    }
    async function schedules(r) {
      return `${r.schedules.length ? stack(r.schedules.map((s) => `<div class="item-card"><div class="row"><span>🕒 ${esc(schedText(s))}</span>${readOnly ? "" : btn("เลิกตารางนี้", `data-rt-end="${s.schedule_id}"`, "btn-decline")}</div><div class="detail-line muted">เริ่ม ${esc(s.effective_from)}${s.effective_until ? ` ถึง ${esc(s.effective_until)}` : ""}</div></div>`).join("")) : `<div class="empty-state">${r.route_type === "on_demand" ? "เส้นทางแบบเปิดเมื่อมีคำสั่งซื้อ ไม่ใช้ตารางประจำ — เพิ่มรอบที่แท็บรอบรถ" : "ยังไม่มีตารางเวลา"}</div>`}
        ${readOnly || r.route_type === "on_demand" || r.status === "closed" ? "" : `<form data-rt-sched class="panel" style="margin-top:12px;"><strong>เพิ่มตารางเวลา</strong><div style="margin:8px 0;">${checks("days", dayMap, dayMap.map((x) => x[0]))}</div><div class="action-row" style="flex-wrap:wrap;">${timeInputs()}</div>
          <div class="action-row" style="flex-wrap:wrap;"><label style="font-size:13px;">เริ่มวันที่ <input type="date" name="effective_from" style="width:auto;"></label><label style="font-size:13px;">ถึงวันที่ (เว้นว่าง = ไม่มีกำหนด) <input type="date" name="effective_until" style="width:auto;"></label><button class="btn btn-primary btn-sm">เพิ่มตาราง</button></div><div class="detail-line muted">รอบรถเกิดเองตามตาราง · แก้เวลา = เพิ่มตารางใหม่แล้วเลิกตารางเดิม (รถที่จองไว้ในตารางเดิมจะถูกคืน)</div></form>`}`;
    }
    async function log(r) {
      const A = { created: "สร้างเส้นทาง", edited: "แก้ไขเส้นทาง", resubmitted: "แก้ไขและส่งตรวจใหม่", route_approve: "อนุมัติเส้นทาง", route_reject: "ไม่อนุมัติเส้นทาง", route_pause: "ปิดชั่วคราว", route_resume: "เปิดบริการ", route_close: "ปิดถาวร", route_reopen: "เปิดอีกครั้ง", schedule_added: "เพิ่มตารางเวลา", schedule_ended: "เลิกตารางเวลา",
        round_added: "เพิ่มรอบพิเศษ", round_edited: "แก้ไขรอบ", round_cancelled: "ยกเลิกรอบ", truck_applied: "สมัครรถประจำ", truck_added: "เพิ่มรถของผู้ดูแลเส้นทาง", truck_approve: "รับรถประจำ", truck_reject: "ไม่รับรถ", truck_suspend: "ระงับรถ", truck_restore: "ยกเลิกการระงับ", truck_remove: "นำรถออก", truck_edited: "ปรับบทบาท/ลำดับรถ", truck_left: "ผู้ขนส่งออกจากเส้นทาง", plate_changed: "เปลี่ยนทะเบียนรถ",
        reservation_requested: "ขอรถเข้ารอบ", reservation_accepted: "ผู้ขนส่งตอบรับ", reservation_declined: "ผู้ขนส่งไม่รับ", reservation_expired: "ไม่ตอบในเวลา", reservation_released: "ไม่มีงาน คืนรถ", reservation_confirmed: "ยืนยันมีงาน", reservation_used: "ใช้รถกับงานจริง", reservation_cancelled: "ยกเลิกการจอง", reservation_cancelled_by_carrier: "ผู้ขนส่งยกเลิกการจอง" };
      const d = await api.get(`${base}/routes/${r.route_id}/log`);
      return d.log.length ? `<div class="panel">${d.log.map((x) => `<div class="detail-line" style="padding:6px 0; border-bottom:1px solid var(--gray-300);"><span class="muted">${esc(dt(x.created_at))}</span> · <strong>${esc(A[x.action] || x.action)}</strong>${x.license_plate ? ` ${esc(x.license_plate)}` : ""}${x.pickup_at ? ` · รอบ ${esc(dt(x.pickup_at))}` : ""}${x.detail && x.detail.note ? ` — ${esc(x.detail.note)}` : ""} <span class="muted">โดย ${esc(x.actor_name || "-")}</span></div>`).join("")}</div>` : '<div class="empty-state">ยังไม่มีประวัติ</div>';
    }

    const run = async (b, fn, ok) => { if (b) b.disabled = true; try { const r = await fn(); toast(typeof ok === "function" ? ok(r) : ok); view.fresh = true; pickRound = null; await load(); } catch (e) { toast(errText(e), true); if (b) b.disabled = false; } };
    const ask = (q, need) => { const n = window.prompt(q); if (n === null) return null; if (need && !n.trim()) { toast("กรอกเหตุผล", true); return null; } return n.trim(); };
    el.addEventListener("click", async (e) => {
      const b = e.target.closest("button"); if (!b) return undefined; const d = b.dataset;
      if (d.rtNew !== undefined) return go({ page: "form" });
      if (d.rtBack !== undefined) return go({ page: "list" });
      if (d.rtEdit) return go({ page: "form", r: LIST.find((x) => x.route_id === d.rtEdit) });
      if (d.rtOpen) return go({ page: "detail", id: d.rtOpen });
      if (d.rtTab) return go({ ...view, tab: d.rtTab });
      if (d.rtNav !== undefined) return go({ ...view, from: d.rtNav === "0" ? null : new Date(new Date(`${view.from}T00:00:00Z`).getTime() + Number(d.rtNav) * 864e5).toISOString().slice(0, 10) });
      if (d.rtStopAdd !== undefined) { el.querySelector("[data-rt-stops]").insertAdjacentHTML("beforeend", stopRow({ name: "", province: "" })); return undefined; }
      if (d.rtStopRm !== undefined) { b.closest("[data-rt-stop]").remove(); return undefined; }
      if (d.rtChip) { view.area = view.area.filter((p) => p !== d.rtChip); el.querySelector("[data-rt-chips]").innerHTML = chips(); return undefined; }
      if (d.rtPick) { b.disabled = true; try { CAND = await api.get(`${base}/rounds/${d.rtPick}/candidates`); pickRound = d.rtPick; await load(); } catch (err) { toast(errText(err), true); b.disabled = false; } return undefined; }
      if (d.rtUnpick !== undefined) { pickRound = null; return load(); }
      if (d.rtRedit) { const f = el.querySelector(`[data-rt-round="${d.rtRedit}"]`); f.style.display = f.style.display === "none" ? "flex" : "none"; return undefined; }
      if (d.rtRcancel) { const note = ask("เหตุผลที่ยกเลิกรอบ (ผู้ขนส่งเห็น)", true); return note ? run(b, () => api.post(`${base}/rounds/${d.rtRcancel}/cancel`, { note }), "ยกเลิกรอบแล้ว") : undefined; }
      if (d.rtRes === "confirm") return run(b, () => api.post(`${base}/reservations/${d.id}/confirm`, {}), "ยืนยันแล้ว — ระบบจะไม่คืนรถอัตโนมัติ");
      if (d.rtRes === "cancel") { const note = ask("เหตุผลที่ยกเลิก (ผู้ขนส่งเห็น)", true); return note ? run(b, () => api.post(`${base}/reservations/${d.id}/cancel`, { note }), "ยกเลิกแล้ว") : undefined; }
      if (d.rtEnd) return window.confirm("เลิกตารางนี้? รอบที่ยังไม่วิ่งจะถูกยกเลิกและคืนรถที่จองไว้") ? run(b, () => api.post(`${base}/schedules/${d.rtEnd}/end`, {}), (r) => `เลิกตารางแล้ว${r.cancelled_reservations ? ` · คืนรถ ${r.cancelled_reservations} รายการ` : ""}`) : undefined;
      if (d.rtStep) {
        let note = "";
        if (["reject", "pause"].includes(d.rtStep)) { note = ask(d.rtStep === "reject" ? "เหตุผลที่ไม่อนุมัติ (ผู้ขอเห็น)" : "เหตุผลที่ปิดชั่วคราว (ผู้ขนส่งเห็น · ไม่บังคับ) — รถที่จองล่วงหน้าจะถูกคืนทั้งหมด", d.rtStep === "reject"); if (note === null) return undefined; }
        if (d.rtStep === "close" && !window.confirm("ปิดเส้นทางนี้ถาวร? รถที่จองล่วงหน้าจะถูกคืนทั้งหมด")) return undefined;
        return run(b, () => api.post(`${base}/routes/${d.id}/${d.rtStep}`, { note }), (r) => `บันทึกแล้ว${r.cancelled_reservations ? ` · คืนรถ ${r.cancelled_reservations} รายการ` : ""}`);
      }
      const card1 = b.closest("[data-rt-truck]"); const v = (k) => card1.querySelector(`[data-k="${k}"]`).value;
      if (d.rtAct) return run(b, () => api.post(`${base}/trucks/${d.id}/decision`, { action: d.rtAct, note: v("note").trim(), ...(d.rtAct === "approve" ? { role: v("role"), rank: v("rank") } : {}) }), "บันทึกแล้ว");
      if (d.rtSave) return run(b, () => api.put(`${base}/trucks/${d.rtSave}`, { role: v("role"), rank: Number(v("rank")), effective_from: d.from || null, effective_until: v("until") || null }), "บันทึกแล้ว");
      return undefined;
    });
    el.addEventListener("change", (e) => {
      if (e.target.name !== "area_add" || !e.target.value) return;
      if (!view.area.includes(e.target.value)) view.area.push(e.target.value);
      e.target.value = ""; el.querySelector("[data-rt-chips]").innerHTML = chips();
    });
    let ownerTimer = null; let ownerSeq = 0;
    el.addEventListener("input", (e) => {
      if (!e.target.matches("[data-rt-owner]")) return;
      clearTimeout(ownerTimer); const text = e.target.value.trim(); const sel = e.target.form.elements.owner_org_id;
      ownerTimer = setTimeout(async () => { const my = ++ownerSeq; const keep = sel.value ? { owner_org_id: sel.value, owner_name: sel.selectedOptions[0].textContent } : {}; try { const x = await owners(keep, text); if (my === ownerSeq) sel.innerHTML = ownerOpts(x, sel.value); } catch (err) { toast(errText(err), true); } }, 300);
    });
    el.addEventListener("submit", async (e) => {
      e.preventDefault(); const t = e.target; const f = new FormData(t); const b = e.submitter; const g = (k) => f.get(k);
      const times = () => ({ pickup_time: g("pickup_time"), depart_time: g("depart_time"), arrive_time: g("arrive_time"), arrive_day: Number(g("arrive_day")), trucks: Number(g("trucks")) });
      if (t.matches("[data-rt-filter]")) { filter = { status: g("status"), q: g("q").trim() }; load(); return; }
      if (t.matches("[data-rt-auto]")) { run(b, () => api.post(`${base}/routes/${view.id}/request-upcoming`, { days: Number(g("days")), respond_hours: Number(g("hours")) }), (r) => (r.requested ? `ส่งคำขอแล้ว ${r.requested} คัน` : r.short.length ? "ไม่มีรถประจำที่ขอได้" : "ทุกรอบมีรถครบหรือขอไว้แล้ว") + (r.short.length ? ` · ยังขาดรถ ${r.short.length} รอบ` : "")); return; }
      if (t.matches("[data-rt-extra]")) { run(b, () => api.post(`${base}/routes/${view.id}/rounds`, { service_date: g("service_date"), forecast_tons: g("forecast_tons"), ...times() }), "เพิ่มรอบแล้ว"); return; }
      if (t.dataset.rtRound) { run(b, () => api.put(`${base}/rounds/${t.dataset.rtRound}`, { trucks: Number(g("trucks")), forecast_tons: g("forecast_tons"), note: g("note") }), "บันทึกแล้ว"); return; }
      if (t.dataset.rtAsk) { run(b, () => api.post(`${base}/rounds/${t.dataset.rtAsk}/request`, { route_truck_ids: f.getAll("t") }), (r) => `ส่งคำขอแล้ว ${r.requested} คัน`); return; }
      if (t.matches("[data-rt-sched]")) { run(b, () => api.post(`${base}/routes/${view.id}/schedules`, { days: f.getAll("days").map(Number), effective_from: g("effective_from"), effective_until: g("effective_until"), ...times() }), "เพิ่มตารางแล้ว"); return; }
      if (t.matches("[data-rt-form]")) {
        const body = Object.fromEntries(["name", "route_type", "origin_name", "origin_province", "dest_name", "dest_province", "distance_km", "max_tons", "max_cbm", "max_stops", "max_trips_per_day", "price_type", "price_amount", "offer_minutes", "contact_name", "contact_phone", "sla", "rules", ...(admin ? ["owner_org_id"] : [])].map((k) => [k, g(k)]));
        Object.assign(body, { cutoff_minutes: Math.round(Number(g("cutoff_hours")) * 60), service_provinces: view.area, vehicle_classes: f.getAll("vehicle_classes"), cargo_types: f.getAll("cargo_types"), stops: [...t.querySelectorAll("[data-rt-stop]")].map((x) => ({ name: x.querySelector('[data-k="name"]').value.trim(), province: x.querySelector("select").value })) });
        if (b) b.disabled = true;
        try { if (view.r) await api.put(`${base}/routes/${view.r.route_id}`, body); else await api.post(`${base}/routes`, body); toast(view.r ? "บันทึกแล้ว" : admin ? "เพิ่มเส้นทางแล้ว — เพิ่มตารางเวลาต่อได้" : "ส่งคำขอแล้ว — ทีมงานจะตรวจก่อนเปิดเส้นทาง"); go({ page: "list" }); } catch (err) { toast(errText(err), true); if (b) b.disabled = false; }
      }
    });
    return { load, home: () => go({ page: "list" }) };
  }
  return { L, errText, bodyText, routeInfo, price, days, dayTh, stack, checks, dayMap, mountOwner };
})();
