/**
 * ระบบขนส่งรวม ช่วง 2 — คิวรถ (backend/src/routes/truckQueue.js · grant_logistics_queue_lg2.sql)
 *   AgroLinkTruckQueue.L / .esc / .errText / .queueInfo   ข้อความที่ใช้ร่วมกัน
 *   AgroLinkTruckQueue.mountOwner(el, { api, base, admin, toast, readOnly })   หน้าเจ้าของคิว — ใช้ในพอร์ทัลขนส่ง สหกรณ์ และแอดมิน
 * ต้องโหลด js/provinces.js (TH_PROVINCES) และ js/fleet-ui.js ก่อน
 */
window.AgroLinkTruckQueue = (() => {
  const esc = (s) => String(s === null || s === undefined ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const num = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 1 });
  const L = {
    type: { market: "ตลาดต้นทาง", agri: "สินค้าเกษตร", general: "สินค้าทั่วไป", coop: "สหกรณ์", cold: "รถเย็น" },
    cls: { motorcycle: "มอเตอร์ไซค์", car: "รถเก๋ง", suv: "SUV/MPV", pickup: "กระบะ", "6w": "6 ล้อ", "10w": "10 ล้อ", trailer: "พ่วง/เทรลเลอร์" },
    cargo: { seafood: "อาหารทะเล", chicken: "ไก่สด", pork: "เนื้อหมู", vegetable_fruit: "ผักผลไม้", frozen: "อาหารแช่แข็ง", rice_produce: "ข้าว/สินค้าเกษตร", fertilizer_input: "ปุ๋ย/วัสดุการเกษตร", drinking_water: "น้ำดื่ม", ice: "น้ำแข็ง", building: "วัสดุก่อสร้าง", other: "อื่น ๆ" },
    member: { general: "สมาชิกทั่วไป", backup: "รถสำรองของคิว", temporary: "ชั่วคราว" },
    day: ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."],
    q: { pending: ["รอทีมงานอนุมัติ", "status-pending"], active: ["เปิดรับงาน", "status-approved"], paused: ["พักคิว", "status-pending"], rejected: ["ไม่ผ่าน", "status-declined"], closed: ["ปิดถาวร", "status-declined"] },
    state: { pending: ["รออนุมัติ", "status-pending"], active: ["รับงาน", "status-approved"], unavailable: ["ปิดรับชั่วคราว", "status-pending"], expired: ["หมดอายุ", "status-declined"], suspended: ["ถูกระงับ", "status-declined"],
      rejected: ["ไม่ผ่าน", "status-declined"], left: ["ออกแล้ว", "status-declined"], removed: ["ถูกนำออก", "status-declined"] },
  };
  const ERR = {
    invalid_name: "ชื่อคิว 3–120 ตัวอักษร", invalid_queue_type: "เลือกประเภทคิว", invalid_province: "เลือกจังหวัด", invalid_open_days: "เลือกวันเปิดอย่างน้อย 1 วัน", invalid_open_hours: "กรอกเวลาเปิดและปิดให้ครบ และไม่ใช่เวลาเดียวกัน",
    invalid_member_limit: "จำนวนรถสูงสุดเป็นเลข 1–5,000", invalid_phone: "เบอร์โทรไม่ถูกต้อง", text_too_long: "ข้อความยาวเกินกำหนด", too_many_pending_queues: "มีคิวรออนุมัติครบ 5 คิวแล้ว", queue_not_found: "ไม่พบคิวนี้ หรือยังไม่เปิดใช้",
    queue_paused: "คิวนี้พักอยู่ — สมัครได้เมื่อเปิดอีกครั้ง", queue_not_active: "คิวนี้ยังไม่เปิดใช้", queue_closed: "คิวนี้ปิดถาวรแล้ว", queue_full: "คิวเต็มตามจำนวนรถสูงสุดแล้ว", paused_by_platform: "ทีมงาน AgroLink พักคิวนี้ไว้ — ติดต่อทีมงานเพื่อเปิด",
    invalid_transition: "สถานะเปลี่ยนไปแล้ว — โหลดหน้าใหม่", reason_required: "กรอกเหตุผล", vehicle_required: "เลือกรถอย่างน้อย 1 คัน", vehicle_not_found: "ไม่พบรถ หรือรถปิดใช้งาน", vehicle_inactive: "ผู้ขนส่งปิดใช้งานรถคันนี้แล้ว",
    vehicle_class_not_allowed: "คิวนี้ไม่รับรถขนาดนี้", vehicle_class_required: "ระบุขนาดรถในทะเบียนรถก่อน (คิวนี้จำกัดขนาดรถ)", already_in_queue: "รถคันนี้อยู่ในคิวนี้แล้ว", driver_not_found: "ไม่พบคนขับ", driver_single_vehicle: "ระบุคนขับได้เมื่อสมัครครั้งละ 1 คัน",
    member_not_active: "รถคันนี้ไม่ได้อยู่ในคิวแล้ว หรือถูกระงับ", invalid_until: "เวลาเปิดอีกครั้งต้องอยู่ในอนาคต ไม่เกิน 180 วัน", invalid_priority: "ลำดับสิทธิ์ 1–9", invalid_period: "ช่วงวันที่ไม่ถูกต้อง", temporary_needs_until: "สมาชิกชั่วคราวต้องระบุวันสิ้นสุด",
    owner_not_eligible: "องค์กรนี้ต้องผ่าน KYB และมีบทบาทผู้ขนส่งหรือสหกรณ์", staff_permission_denied: "บทบาทของท่านทำรายการนี้ไม่ได้ — ติดต่อผู้ดูแลบัญชีองค์กร", not_transport_member: "บัญชีนี้ยังไม่ผ่านการยืนยันบทบาทผู้ขนส่ง",
    role_not_verified: "เปิดคิวได้เมื่อองค์กรมีบทบาทผู้ขนส่งหรือสหกรณ์ที่ยืนยันแล้ว", kyb_not_verified: "องค์กรยังไม่ผ่านการตรวจสอบ (KYB)", internal_error: "ระบบขัดข้อง — ลองอีกครั้ง", owner_accept_not_allowed: "ผู้ขนส่งยังไม่อนุญาตให้เจ้าของคิวรับงานแทน", offer_expired: "หมดเวลาตอบรับแล้ว", offer_closed: "ข้อเสนอนี้ปิดแล้ว", offer_not_found: "ไม่พบข้อเสนอ", job_taken: "งานนี้มีผู้รับแล้ว",
  };
  const codeText = (c) => ERR[c] || (window.AgroLinkFleet && AgroLinkFleet.errorText({ error: c })) || c;
  const errText = (e) => codeText((e && e.body && e.body.error) || (e && e.message) || "ไม่สำเร็จ");
  const badge = (map, k) => `<span class="badge ${(map[k] || ["", ""])[1]}">${esc((map[k] || [k])[0])}</span>`;
  const dt = (v) => new Date(v).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const daysText = (d) => (d.length === 7 ? "ทุกวัน" : d.map((x) => L.day[x]).join(" "));
  /** ข้อมูลคิว 2 บรรทัด ใช้ทั้งฝั่งผู้ขนส่งและเจ้าของคิว */
  function queueInfo(q) {
    const to = q.dest_provinces.length ? (q.dest_provinces.length > 6 ? `${q.dest_provinces.slice(0, 6).join(", ")} และอีก ${q.dest_provinces.length - 6} จังหวัด` : q.dest_provinces.join(", ")) : "ทุกจังหวัด";
    return `<div class="detail-line">📍 ${esc(q.hub_name ? `${q.hub_name} · ` : "")}${esc(q.province)} → ${esc(to)}</div>
      <div class="detail-line">${esc(L.type[q.queue_type])} · รับ${q.vehicle_classes.length ? `รถ ${q.vehicle_classes.map((c) => esc(L.cls[c])).join(", ")}` : "รถทุกขนาด"}${q.cargo_types.length ? ` · ${q.cargo_types.map((c) => esc(L.cargo[c])).join(", ")}` : ""} · ${daysText(q.open_days)}${q.open_from ? ` ${q.open_from}–${q.open_to} น.` : " ตลอดเวลา"}</div>`;
  }

  /** ตารางงานที่เสนอถึงรถ (ช่วง 4) — ใช้ทั้งเจ้าของคิวและผู้ดูแลเส้นทาง · accept(o) = ปุ่มรับแทน (ไม่บังคับ) */
  const OFFER = { offered: ["รอตอบ", "status-pending"], accepted: ["รับงานแล้ว", "status-approved"], declined: ["ไม่รับ", "status-declined"], expired: ["ไม่ตอบในเวลา", "status-declined"], withdrawn: ["ปิดก่อนตอบ", "status-pending"] };
  function offersTable(d, accept) {
    if (!d.offers.length) return '<div class="empty-state">ยังไม่มีงานเสนอถึงรถในกลุ่มนี้ (30 วันที่ผ่านมา)</div>';
    return `<div style="display:grid; grid-template-columns:minmax(0,1fr); gap:10px;">${d.offers.map((o) => `<div class="item-card" style="padding:10px 14px;"><div class="row"><span><strong>${esc(o.license_plate)}</strong> <span class="muted">${esc(o.carrier_name)}</span></span>${badge(OFFER, o.status)}</div>
      <div class="detail-line">${esc(o.job_no)} · ${esc(o.origin_province)} → ${esc(o.dest_province)} · ${esc(o.cargo_desc)} ${num(o.weight_tons)} ตัน · ใช้รถ ${esc(dt(o.plan_start_at))}${o.price ? ` · <strong>${num(o.price)} บาท</strong>` : ""}</div>
      <div class="detail-line muted">เสนอ ${esc(dt(o.offered_at))}${o.status === "offered" ? ` · ตอบภายใน ${esc(dt(o.expires_at))}` : ""}${o.decline_reason ? ` · เหตุผล: ${esc(o.decline_reason)}` : ""}</div>${o.status === "offered" && accept ? accept(o) : ""}</div>`).join("")}</div>`;
  }

  function mountOwner(el, opt) {
    const { api, base, admin = false, toast, readOnly = false } = opt;
    let view = { page: "list" }; let LIST = []; let canCreate = false; let seq = 0; let filter = { status: "", q: "" };
    const provinces = () => TH_PROVINCES.map((p) => p[1]).sort((a, b) => a.localeCompare(b, "th"));
    const show = async (fn) => { const my = ++seq; try { const h = await fn(); if (my === seq) el.innerHTML = h; } catch (e) { if (my === seq) el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${esc(errText(e))}</div>`; } };
    const load = () => show({ list, form, detail }[view.page]);
    const go = (v) => { view = v; return load(); };

    /** CEO จังหวัดขอใช้คิวกับจุดลงสินค้า (grant_ceo_dispatch_cb2.sql) — ยังไม่เปิดใช้หรือโหลดไม่ได้ = ไม่แสดง */
    let ASKS = []; const asks = async () => { if (admin) return; try { ASKS = (await api.get(`${base}/site-links`)).links; } catch (e) { ASKS = []; } };
    const askCard = (k) => { const ok = k.status === "active"; const note = `<input type="text" data-tq-lnote="${k.link_id}" aria-label="ข้อความถึง CEO จังหวัด" maxlength="500" placeholder="ข้อความถึง CEO จังหวัด (ต้องกรอกเมื่อไม่รับหรือเลิกให้ใช้)" style="flex:1 1 240px; min-width:0; max-width:none;">`; const act = (a, t, c) => btn(t, `data-tq-link="${k.link_id}" data-act="${a}"`, c);
      return `<div class="item-card"><div class="row"><span class="title">${esc(k.agent)} · ${esc(k.site)}</span><span class="badge ${ok ? "status-approved" : "status-pending"}">${ok ? "ใช้อยู่" : k.owner_ok_at ? "รอทีมงาน AgroLink" : "รอท่านตอบ"}</span></div><div class="detail-line">ขอใช้คิว <strong>${esc(k.queue)}</strong> <span class="muted">${esc(k.queue_no)}</span></div>${k.reason ? `<div class="detail-line">${esc(k.reason)}</div>` : ""}${readOnly ? "" : `<div class="action-row" style="flex-wrap:wrap;">${note}${!ok && !k.owner_ok_at ? act("ok", "อนุญาตให้ใช้", "btn-approve") + act("no", "ไม่รับ", "btn-decline") : act("end", "เลิกให้ใช้", "btn-decline")}</div>`}</div>`; };
    const askBox = () => (ASKS.length ? `<div class="section-title" style="font-size:16px;">CEO จังหวัดที่ใช้คิวของท่าน</div><p class="detail-line muted">อนุญาตแล้ว ทีมจุดลงสินค้าเสนองานเข้าคิวนี้ได้ แต่ไม่เห็นและไม่แก้รถในคิว รถของท่านรับหรือไม่รับแต่ละงานได้ตามเดิม</p><div style="display:grid; grid-template-columns:minmax(0,1fr); gap:12px; margin-bottom:18px;">${ASKS.map(askCard).join("")}</div>` : "");
    async function list() {
      const [d] = await Promise.all([api.get(`${base}/queues${admin ? `?${new URLSearchParams(filter)}` : ""}`), asks()]);
      LIST = d.queues; canCreate = d.can_create && !readOnly;
      const pend = LIST.filter((q) => q.status === "pending").length;
      return `${askBox()}${canCreate ? `<div class="action-row" style="margin-bottom:12px;"><button type="button" class="btn btn-primary btn-sm" data-tq-new style="width:auto;">+ ${admin ? "สร้างคิว" : "ขอเปิดคิวรถ"}</button></div>` : ""}
        ${admin ? `<form data-tq-filter class="action-row" style="flex-wrap:wrap; margin-bottom:12px;"><select name="status" aria-label="สถานะคิว" style="max-width:180px;"><option value="">ทุกสถานะ</option>${Object.entries(L.q).map(([k, [t]]) => `<option value="${k}"${filter.status === k ? " selected" : ""}>${t}</option>`).join("")}</select>
          <input name="q" aria-label="ค้นหาคิว" value="${esc(filter.q)}" placeholder="เลขคิว ชื่อ จังหวัด เจ้าของ" style="max-width:240px;"><button class="btn btn-primary btn-sm" style="width:auto;">ค้นหา</button>${pend ? `<span class="badge status-pending">รออนุมัติ ${pend} คิว</span>` : ""}</form>` : ""}
        ${LIST.length ? `<div style="display:grid; grid-template-columns:minmax(0,1fr); gap:12px;">${LIST.map(card).join("")}</div>` : `<div class="empty-state">${admin ? "ไม่มีคิวตามเงื่อนไข" : `ยังไม่มีคิวของท่าน${canCreate ? " — กด “ขอเปิดคิวรถ” ทีมงานจะตรวจก่อนเปิดให้รถสมัคร" : ""}`}</div>`}`;
    }
    const btn = (label, attrs, cls = "btn-ghost") => `<button type="button" class="btn ${cls} btn-sm" ${attrs}>${label}</button>`;
    function card(q) {
      const step = (s, l, c) => btn(l, `data-tq-step="${s}" data-id="${q.queue_id}"`, c);
      const acts = readOnly ? [] : [
        q.status !== "closed" && btn(q.status === "rejected" && !admin ? "แก้ไขและส่งใหม่" : "แก้ไข", `data-tq-edit="${q.queue_id}"`),
        admin && ["pending", "rejected"].includes(q.status) && step("approve", "✔ อนุมัติ", "btn-approve"), admin && q.status === "pending" && step("reject", "ไม่ผ่าน", "btn-decline"),
        q.status === "active" && step("pause", "พักคิว"), q.status === "paused" && step("resume", "เปิดคิว", "btn-approve"), admin && q.status === "closed" && step("reopen", "เปิดอีกครั้ง"),
        !admin && q.status === "active" && btn("QR สมัครเข้าคิว", `data-tq-qr="${q.queue_id}"`),
        canCreate && q.status !== "closed" && step("close", "ปิดถาวร", "btn-decline"),
      ].filter(Boolean);
      return `<div class="item-card"><div class="row"><span class="title">${esc(q.name)} <span class="muted">${esc(q.queue_no)}</span></span>${badge(L.q, q.status)}</div>
        ${admin ? `<div class="detail-line">เจ้าของคิว: <strong>${esc(q.owner_name)}</strong>${q.priority_level === "contract" ? ' · <span class="badge status-active">สิทธิ์ตามสัญญา</span>' : ""}</div>` : ""}${queueInfo(q)}
        <div class="detail-line">🚛 รถในคิว <strong>${num(q.members)}</strong>${q.member_limit ? ` / ${num(q.member_limit)}` : ""} · พร้อมรับงานตอนนี้ <strong>${num(q.ready)}</strong>${q.pending ? ` · <span class="badge status-pending">รออนุมัติ ${num(q.pending)} คัน</span>` : ""}</div>
        ${q.status_note ? `<div class="detail-line muted">หมายเหตุ: ${esc(q.status_note)}</div>` : ""}
        <div class="action-row" style="flex-wrap:wrap;">${btn("ดูรถในคิว", `data-tq-open="${q.queue_id}"`, "btn-primary")}${acts.join("")}</div><div data-tq-qrbox="${q.queue_id}"></div></div>`;
    }

    // ---------------------------------------------------------------- ฟอร์มคิว
    async function form() {
      const q = view.q || { name: "", queue_type: "market", province: "", hub_name: "", dest_provinces: [], cargo_types: [], vehicle_classes: [], open_days: [0, 1, 2, 3, 4, 5, 6], open_from: "", open_to: "", member_limit: "", rules: "", contact_name: "", contact_phone: "", require_verified: false, priority_level: "general", owner_org_id: null };
      view.dest = [...q.dest_provinces];
      const checks = (name, map, on) => `<div style="display:flex; flex-wrap:wrap; gap:6px 14px;">${map.map(([k, l]) => `<label style="font-weight:400; display:inline-flex; gap:5px; align-items:center;"><input type="checkbox" name="${name}" value="${k}" ${on.includes(k) ? "checked" : ""} style="width:auto; margin:0;"> ${esc(l)}</label>`).join("")}</div>`;
      const field = (l, h, full) => `<div class="field${full ? " full" : ""}"><label>${l}</label>${h}</div>`;
      return `<form data-tq-form class="panel"><div class="section-title" style="font-size:16px;">${view.q ? `แก้ไข ${esc(q.name)}` : admin ? "สร้างคิวรถ" : "ขอเปิดคิวรถ"}</div>
        <div class="form-grid">
          ${field("ชื่อคิว", `<input name="name" aria-label="ชื่อคิว" maxlength="120" required value="${esc(q.name)}" placeholder="เช่น คิวตลาดกลางขอนแก่น">`)}
          ${field("ประเภทคิว", `<select name="queue_type" aria-label="ประเภทคิว">${Object.entries(L.type).map(([k, l]) => `<option value="${k}"${q.queue_type === k ? " selected" : ""}>${l}</option>`).join("")}</select>`)}
          ${field("จังหวัดต้นทาง", `<select name="province" aria-label="จังหวัดต้นทาง" required><option value="">เลือกจังหวัด</option>${provinces().map((p) => `<option${q.province === p ? " selected" : ""}>${esc(p)}</option>`).join("")}</select>`)}
          ${field("จุดจอด/ต้นทางของคิว", `<input name="hub_name" aria-label="จุดจอดของคิว" maxlength="200" value="${esc(q.hub_name)}" placeholder="เช่น ลานจอดรถ ตลาดศรีเมืองทอง">`)}
          ${field("จังหวัดปลายทาง (ไม่เลือก = ทุกจังหวัด)", `<select data-tq-dest aria-label="เพิ่มจังหวัดปลายทาง"><option value="">+ เพิ่มจังหวัด</option>${provinces().map((p) => `<option>${esc(p)}</option>`).join("")}</select><div data-tq-chips style="margin-top:6px;">${chips()}</div>`, true)}
          ${field("ขนาดรถที่รับ (ไม่เลือก = ทุกขนาด)", checks("vehicle_classes", Object.entries(L.cls), q.vehicle_classes), true)}
          ${field("ประเภทสินค้า (ไม่เลือก = ทุกประเภท)", checks("cargo_types", Object.entries(L.cargo), q.cargo_types), true)}
          ${field("วันเปิด", checks("open_days", L.day.map((l, i) => [String(i), l]), q.open_days.map(String)), true)}
          ${field("เวลาเปิด (เว้นว่าง = ตลอดเวลา)", `<div style="display:flex; gap:8px; align-items:center;"><input type="time" name="open_from" aria-label="เวลาเปิด" value="${esc(q.open_from)}"> ถึง <input type="time" name="open_to" aria-label="เวลาปิด" value="${esc(q.open_to)}"></div>`)}
          ${field("จำนวนรถสูงสุด (เว้นว่าง = ไม่จำกัด)", `<input type="number" name="member_limit" aria-label="จำนวนรถสูงสุด" min="1" max="5000" step="1" value="${esc(q.member_limit)}">`)}
          ${field("ผู้ประสานงานคิว", `<input name="contact_name" aria-label="ผู้ประสานงาน" maxlength="120" value="${esc(q.contact_name)}">`)}
          ${field("เบอร์ติดต่อ (รถที่อยู่ในคิวและผู้สมัครเห็น)", `<input name="contact_phone" aria-label="เบอร์ติดต่อ" maxlength="20" value="${esc(q.contact_phone)}">`)}
          ${admin ? `${field("เจ้าของคิว", `<select name="owner_org_id" aria-label="เจ้าของคิว">${ownerOpts(await owners(q, ""), q.owner_org_id)}</select><input type="search" data-tq-owner aria-label="ค้นหาเจ้าของคิว" placeholder="พิมพ์ชื่อเพื่อค้นหาผู้ขนส่ง/สหกรณ์" style="margin-top:6px;">`)}
          ${field("ระดับสิทธิ์ของคิว", `<select name="priority_level" aria-label="ระดับสิทธิ์ของคิว"><option value="general">ทั่วไป</option><option value="contract"${q.priority_level === "contract" ? " selected" : ""}>ตามสัญญา (ได้รับข้อเสนอก่อนคิวทั่วไป)</option></select>`)}` : ""}
          ${field("กติกาและเงื่อนไขของคิว", `<textarea name="rules" aria-label="กติกาของคิว" rows="4" maxlength="2000" placeholder="เช่น ลำดับมาก่อนได้ก่อน เวลารายงานตัว ค่าบริการคิว">${esc(q.rules)}</textarea>`, true)}
        </div>
        <label style="display:flex; gap:8px; align-items:center; font-weight:400; margin:10px 0;"><input type="checkbox" name="require_verified" ${q.require_verified ? "checked" : ""} style="width:auto; margin:0;"> รับเฉพาะรถที่ทีมงาน AgroLink ตรวจเอกสารแล้ว</label>
        <div class="action-row"><button class="btn btn-primary btn-sm" style="width:auto;">${view.q ? "บันทึก" : admin ? "สร้างคิว" : "ส่งให้ทีมงานตรวจ"}</button>${btn("ยกเลิก", "data-tq-back")}</div></form>`;
    }
    const ownerOpts = (list, sel) => `<option value="">AgroLink ดูแลเอง</option>${list.map((o) => `<option value="${o.org_id}"${o.org_id === sel ? " selected" : ""}>${esc(o.org_name)}</option>`).join("")}`;
    async function owners(q, text) {
      const o = (await api.get(`${base}/owners?${new URLSearchParams({ q: text })}`)).owners;
      return q.owner_org_id && !o.some((x) => x.org_id === q.owner_org_id) ? [{ org_id: q.owner_org_id, org_name: q.owner_name }, ...o] : o;
    }
    const chips = () => (view.dest || []).map((p) => `<button type="button" class="badge status-active" data-tq-chip="${esc(p)}" style="border:0; cursor:pointer; margin:0 6px 6px 0;" aria-label="เอา ${esc(p)} ออก">${esc(p)} ✕</button>`).join("");

    // ---------------------------------------------------------------- รถในคิว
    const TABS = [["", "รถในคิว"], ["offers", "งานที่เสนอ"], ["left", "ออกแล้ว"], ["removed", "ถูกนำออก"], ["rejected", "ไม่ผ่าน"], ["log", "ประวัติ"]];
    async function detail() {
      let q = LIST.find((x) => x.queue_id === view.id);
      if (!q || view.fresh) { LIST = (await api.get(`${base}/queues${admin ? `?${new URLSearchParams(filter)}` : ""}`)).queues; q = LIST.find((x) => x.queue_id === view.id) || q; view.fresh = false; }
      const head = `<div class="action-row" style="margin-bottom:10px; flex-wrap:wrap;">${btn("← ทุกคิว", "data-tq-back")}${TABS.map(([k, l]) => btn(l, `data-tq-tab="${k}"`, (view.tab || "") === k ? "btn-primary" : "btn-ghost")).join("")}</div>
        <div class="section-title" style="font-size:16px;">${esc(q.name)} <span class="muted" style="font-size:13px;">${esc(q.queue_no)}</span> ${badge(L.q, q.status)}</div>`;
      if (view.tab === "offers") {
        const d = await api.get(`${base}/queues/${view.id}/offers`);
        return `${head}${offersTable(d, (o) => (admin || readOnly ? "" : o.owner_can_accept ? `<div class="action-row">${btn("✔ รับงานแทนผู้ขนส่ง", `data-tq-oaccept="${o.offer_id}" data-plate="${esc(o.license_plate)}"`, "btn-approve")}</div>` : '<div class="detail-line muted">ผู้ขนส่งตอบรับเอง — รับแทนได้เมื่อผู้ขนส่งเปิดสิทธิ์ให้รถคันนี้</div>'))}`;
      }
      if (view.tab === "log") {
        const d = await api.get(`${base}/queues/${view.id}/log`);
        const A = { created: "ขอเปิด/สร้างคิว", edited: "แก้ไขข้อมูลคิว", resubmitted: "แก้ไขและส่งตรวจใหม่", queue_approve: "อนุมัติคิว", queue_reject: "ไม่อนุมัติคิว", queue_pause: "พักคิว", queue_resume: "เปิดคิว", queue_close: "ปิดคิวถาวร", queue_reopen: "เปิดคิวอีกครั้ง",
          applied: "สมัครเข้าคิว", joined_own_queue: "เพิ่มรถของเจ้าของคิว", member_approve: "อนุมัติรถ", member_reject: "ไม่รับรถ", member_suspend: "ระงับรถ", member_restore: "ยกเลิกการระงับ", member_remove: "นำรถออก", member_edited: "ปรับสิทธิ์/ช่วงเวลา", accepting_on: "เปิดรับงาน", accepting_off: "ปิดรับงาน", left: "ออกจากคิว", plate_changed: "เปลี่ยนทะเบียนรถ", owner_accept_on: "ผู้ขนส่งอนุญาตให้รับงานแทน", owner_accept_off: "ผู้ขนส่งปิดการรับงานแทน", accepted_for_carrier: "เจ้าของคิวรับงานแทนผู้ขนส่ง" };
        return `${head}${d.log.length ? `<div class="panel">${d.log.map((x) => `<div class="detail-line" style="padding:6px 0; border-bottom:1px solid var(--gray-300);"><span class="muted">${esc(dt(x.created_at))}</span> · <strong>${esc(A[x.action] || x.action)}</strong>${x.license_plate ? ` ${esc(x.license_plate)}` : ""}${x.detail && (x.detail.note || x.detail.reason) ? ` — ${esc(x.detail.note || x.detail.reason)}` : ""} <span class="muted">โดย ${esc(x.actor_name || "-")}</span></div>`).join("")}</div>` : '<div class="empty-state">ยังไม่มีประวัติ</div>'}`;
      }
      const F = window.AgroLinkFleet;
      const qs = new URLSearchParams({ ...(view.tab ? { state: view.tab } : {}), ...(view.start ? { start: F.fromInput(view.start), end: F.fromInput(view.end) } : {}) });
      const d = await api.get(`${base}/queues/${view.id}/members?${qs}`);
      const pend = d.members.filter((m) => m.state === "pending"); const rest = d.members.filter((m) => m.state !== "pending");
      const shown = view.start && view.freeOnly ? rest.filter((m) => m.free_in_period && m.state === "active") : rest;
      return `${head}${pend.length ? `<div class="section-title" style="font-size:15px; margin-top:6px;">รออนุมัติ ${pend.length} คัน</div><div style="display:grid; grid-template-columns:minmax(0,1fr); gap:12px;">${pend.map(member).join("")}</div><div class="section-title" style="font-size:15px; margin-top:16px;">รถในคิว</div>` : ""}
        ${view.tab ? "" : `<details${view.start ? " open" : ""} class="tq-m" style="padding:0 0 6px;"><summary>หารถว่างตามวันและเวลา</summary><form data-tq-period class="action-row" style="flex-wrap:wrap; margin-bottom:10px;"><label style="font-size:13px;">หารถว่าง ตั้งแต่ <input type="datetime-local" name="start" value="${esc(view.start)}" required></label><label style="font-size:13px;">ถึง <input type="datetime-local" name="end" value="${esc(view.end)}" required></label>
          <label style="font-size:13px; font-weight:400;"><input type="checkbox" name="free" ${view.freeOnly ? "checked" : ""} style="width:auto;"> เฉพาะรถที่ว่าง</label><button class="btn btn-primary btn-sm" style="width:auto;">ค้นหา</button>${view.start ? btn("ล้าง", "data-tq-clear") : ""}</form></details>`}
        ${shown.length ? `<div style="display:grid; grid-template-columns:minmax(0,1fr); gap:12px;">${shown.map(member).join("")}</div>` : '<div class="empty-state">ไม่มีรถตามเงื่อนไข</div>'}`;
    }
    function member(m) {
      const act = (a, l, c) => btn(l, `data-tq-act="${a}" data-id="${m.member_id}"`, c);
      const live = ["pending", "active", "unavailable", "expired", "suspended"].includes(m.state);
      const warn = [m.insurance_expired && "ประกันภัยหมดอายุ", m.registration_expired && "ภาษี/ทะเบียนหมดอายุ", m.vehicle_status !== "active" && "ผู้ขนส่งปิดใช้งานรถ"].filter(Boolean);
      const pend = m.state === "pending"; const fold = (html) => (pend ? html : `<details><summary>${readOnly || !live ? "รายละเอียด" : "จัดการรถคันนี้"}</summary>${html}</details>`);
      return `<div class="item-card tq-m"><div class="row"><span class="title">${m.position ? `<span class="badge status-active" title="ลำดับในคิว">#${m.position}</span> ` : ""}${esc(m.license_plate)}${m.plate_province ? ` <span class="muted">${esc(m.plate_province)}</span>` : ""} <span style="font-weight:400;font-size:14.5px;">${esc(L.cls[m.wheel_class] || "ไม่ระบุขนาด")}${m.capacity_ton ? ` ${num(m.capacity_ton)} ตัน` : ""}${m.is_refrigerated ? " ❄️ ตู้เย็น" : ""}</span></span>
          <span>${m.free_in_period === true ? '<span class="badge status-approved">ว่างในช่วงที่เลือก</span> ' : m.free_in_period === false ? '<span class="badge status-declined">ไม่ว่างในช่วงที่เลือก</span> ' : m.state === "active" && m.busy_now ? '<span class="badge status-pending">ติดงานอยู่</span> ' : ""}${badge(L.state, m.state)}</span></div>
        <div class="detail-line">${esc(m.carrier_name)}${m.contact_phone ? ` · <a href="tel:${esc(m.contact_phone)}">${esc(m.contact_phone)}</a>` : ""}${m.driver_name ? ` · 🧑‍✈️ ${esc(m.driver_name)} ${esc(m.driver_phone || "")}` : ""}${warn.length ? ` · <span style="color:#b42318;">⚠ ${warn.join(" · ")}</span>` : ""}</div>
        ${fold(`<div class="detail-line">${m.review_status === "verified" ? "ตรวจเอกสารแล้ว" : "ยังไม่ผ่านการตรวจเอกสาร"}${m.volume_cbm ? ` · ${num(m.volume_cbm)} ลบ.ม.` : ""}</div>
        <div class="detail-line muted">${esc(L.member[m.member_type])}${m.effective_from ? ` · ตั้งแต่ ${esc(m.effective_from)}` : ""}${m.effective_until ? ` · ถึง ${esc(m.effective_until)}` : ""}${m.state === "active" ? ` · เข้าแถว ${esc(dt(m.accepting_since))}` : ""}${m.state === "unavailable" && !m.accepting ? ` · ปิดรับ${m.paused_until ? `ถึง ${esc(dt(m.paused_until))}` : ""}${m.pause_reason ? ` (${esc(m.pause_reason)})` : ""}` : ""}${m.note ? ` · “${esc(m.note)}”` : ""}${m.decision_note ? ` · ${esc(m.decision_note)}` : ""}</div>
        ${readOnly || !live ? "" : `<div class="action-row" style="flex-wrap:wrap; align-items:center;">
          <label style="font-size:13px;">สิทธิ์ <select data-tq-pri="${m.member_id}" aria-label="ลำดับสิทธิ์" style="width:auto;">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((p) => `<option${m.priority === p ? " selected" : ""}>${p}</option>`).join("")}</select></label>
          <select data-tq-type="${m.member_id}" aria-label="ประเภทสมาชิก" style="width:auto;">${Object.entries(L.member).map(([k, l]) => `<option value="${k}"${m.member_type === k ? " selected" : ""}>${l}</option>`).join("")}</select>
          <label style="font-size:13px;">ถึงวันที่ <input type="date" data-tq-until="${m.member_id}" value="${esc(m.effective_until)}" style="width:auto;"></label>${btn("บันทึกสิทธิ์", `data-tq-save="${m.member_id}" data-from="${esc(m.effective_from)}"`)}</div>
        <div class="action-row" style="flex-wrap:wrap;"><input data-tq-note="${m.member_id}" aria-label="เหตุผล" maxlength="300" placeholder="เหตุผล (จำเป็นเมื่อไม่รับ ระงับ หรือนำออก)" style="flex:1 1 260px; max-width:420px;">
          ${m.state === "pending" ? act("approve", "✔ รับเข้าคิว", "btn-approve") + act("reject", "ไม่รับ", "btn-decline") : m.state === "suspended" ? act("restore", "ยกเลิกการระงับ", "btn-approve") + act("remove", "นำออก", "btn-decline") : act("suspend", "ระงับ", "btn-decline") + act("remove", "นำออก", "btn-decline")}</div>`}`)}</div>`;
    }

    const run = async (b, fn, ok) => { if (b) b.disabled = true; try { const r = await fn(); toast(typeof ok === "function" ? ok(r) : ok); view.fresh = true; await load(); } catch (e) { toast(errText(e), true); if (b) b.disabled = false; } };
    el.addEventListener("click", async (e) => {
      const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
      if (d.tqNew !== undefined) return go({ page: "form" });
      if (d.tqBack !== undefined) return go({ page: "list" });
      if (d.tqEdit) return go({ page: "form", q: LIST.find((q) => q.queue_id === d.tqEdit) });
      if (d.tqOpen) return go({ page: "detail", id: d.tqOpen });
      if (d.tqTab !== undefined) return go({ page: "detail", id: view.id, tab: d.tqTab });
      if (d.tqClear !== undefined) return go({ page: "detail", id: view.id });
      if (d.tqChip) { view.dest = view.dest.filter((p) => p !== d.tqChip); el.querySelector("[data-tq-chips]").innerHTML = chips(); return undefined; }
      if (d.tqQr) {   // ลิงก์และ QR สมัครประจำคิว (UT1)
        const box = el.querySelector(`[data-tq-qrbox="${d.tqQr}"]`); if (box.innerHTML) { box.innerHTML = ""; return undefined; } b.disabled = true;
        try { const r = await api.get(`${base}/queues/${d.tqQr}/join-qr`); box.innerHTML = `<div style="display:flex; gap:16px; flex-wrap:wrap; align-items:center; margin-top:10px;"><div style="width:170px; background:#fff; padding:8px;" role="img" aria-label="QR สมัครเข้าคิว ${esc(r.name)}">${r.svg}</div><div style="flex:1; min-width:200px;"><strong>ให้เจ้าของรถสแกนเพื่อสมัครเข้าคิวนี้</strong><div class="detail-line" style="overflow-wrap:anywhere;">${esc(r.url)}</div><div class="detail-line muted">${r.join_open ? "" : "ตอนนี้ AgroLink ยังไม่เปิดรับใบสมัคร QR ใช้ได้เมื่อเปิด · "}สมัครผ่าน QR แล้ว ${num(r.counts.joined)} ราย รอทีมงานตรวจ ${num(r.counts.waiting)} ผ่านแล้ว ${num(r.counts.approved)} · ท่านยังเป็นผู้อนุมัติเข้าคิวเหมือนเดิม</div></div></div>`; } catch (x) { toast(errText(x), true); } b.disabled = false; return undefined;
      }
      if (d.tqLink) { const note = el.querySelector(`[data-tq-lnote="${d.tqLink}"]`).value.trim(); if (d.act !== "ok" && note.length < 3) { toast("กรอกเหตุผลอย่างน้อย 3 ตัวอักษร", true); return undefined; } if (d.act === "end" && !window.confirm("เลิกให้จุดลงสินค้านี้ใช้คิว? งานที่ยืนยันแล้วยังทำต่อ")) return undefined; return run(b, () => api.post(`${base}/site-links/${d.tqLink}/${d.act === "end" ? "end" : "decision"}`, { ok: d.act === "ok", note }), "บันทึกแล้ว"); }
      if (d.tqStep) {
        let note = "";
        if (d.tqStep === "reject" || d.tqStep === "pause") { note = window.prompt(d.tqStep === "reject" ? "เหตุผลที่ไม่อนุมัติ (ผู้ขอเห็น)" : "เหตุผลที่พักคิว (ผู้ขนส่งเห็น · ไม่บังคับ)"); if (note === null) return undefined; }
        if (d.tqStep === "close" && !window.confirm("ปิดคิวนี้ถาวร? รถทุกคันในคิวจะไม่ได้รับงานจากคิวนี้")) return undefined;
        return run(b, () => api.post(`${base}/queues/${d.id}/${d.tqStep}`, { note }), "บันทึกแล้ว");
      }
      if (d.tqOaccept) return window.confirm(`รับงานนี้ให้รถ ${d.plate} แทนผู้ขนส่ง?`) ? run(b, () => api.post(`${base}/offers/${d.tqOaccept}/accept`, {}), (r) => `รับงาน ${r.job_no} แล้ว${r.needs_driver ? " — ผู้ขนส่งกำหนดคนขับต่อ" : ""}`) : undefined;
      if (d.tqAct) return run(b, () => api.post(`${base}/members/${d.id}/decision`, { action: d.tqAct, note: el.querySelector(`[data-tq-note="${d.id}"]`).value.trim() }), "บันทึกแล้ว");
      if (d.tqSave) {
        const v = (k) => el.querySelector(`[data-tq-${k}="${d.tqSave}"]`).value;
        return run(b, () => api.put(`${base}/members/${d.tqSave}`, { priority: Number(v("pri")), member_type: v("type"), effective_from: d.from || null, effective_until: v("until") || null }), "บันทึกสิทธิ์แล้ว");
      }
      return undefined;
    });
    el.addEventListener("change", (e) => {
      if (!e.target.matches("[data-tq-dest]") || !e.target.value) return;
      if (!view.dest.includes(e.target.value)) view.dest.push(e.target.value);
      e.target.value = ""; el.querySelector("[data-tq-chips]").innerHTML = chips();
    });
    let ownerTimer = null; let ownerSeq = 0;
    el.addEventListener("input", (e) => {
      if (!e.target.matches("[data-tq-owner]")) return;
      clearTimeout(ownerTimer); const text = e.target.value.trim(); const sel = e.target.form.elements.owner_org_id;
      ownerTimer = setTimeout(async () => {
        const my = ++ownerSeq; const keep = sel.value ? { owner_org_id: sel.value, owner_name: sel.selectedOptions[0].textContent } : {};
        try { const list = await owners(keep, text); if (my === ownerSeq) sel.innerHTML = ownerOpts(list, sel.value); } catch (err) { toast(errText(err), true); }
      }, 300);
    });
    el.addEventListener("submit", async (e) => {
      e.preventDefault(); const f = new FormData(e.target);
      if (e.target.matches("[data-tq-filter]")) { filter = { status: f.get("status"), q: f.get("q").trim() }; load(); return; }
      if (e.target.matches("[data-tq-period]")) { view = { ...view, start: f.get("start"), end: f.get("end"), freeOnly: f.get("free") === "on" }; load(); return; }
      if (e.target.matches("[data-tq-form]")) {
        const body = Object.fromEntries(["name", "queue_type", "province", "hub_name", "open_from", "open_to", "member_limit", "contact_name", "contact_phone", "rules", ...(admin ? ["owner_org_id", "priority_level"] : [])].map((k) => [k, f.get(k)]));
        Object.assign(body, { dest_provinces: view.dest, vehicle_classes: f.getAll("vehicle_classes"), cargo_types: f.getAll("cargo_types"), open_days: f.getAll("open_days").map(Number), require_verified: f.get("require_verified") === "on" });
        const b = e.submitter; if (b) b.disabled = true;
        try {
          if (view.q) await api.put(`${base}/queues/${view.q.queue_id}`, body); else await api.post(`${base}/queues`, body);
          toast(view.q ? "บันทึกแล้ว" : admin ? "สร้างคิวแล้ว" : "ส่งคำขอแล้ว — ทีมงานจะตรวจก่อนเปิดคิว"); go({ page: "list" });
        } catch (err) { toast(errText(err), true); if (b) b.disabled = false; }
      }
    });
    return { load, home: () => go({ page: "list" }), open: (id) => go({ page: "detail", id }) };
  }
  return { L, esc, num, dt, badge, errText, codeText, queueInfo, offersTable, mountOwner };
})();
