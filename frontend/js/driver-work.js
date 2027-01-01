// หน้าคนขับเดียวทุกงาน (ระบบขนส่งรวม ช่วง 5 · backend /driver-work) — งานเรียกรถ ระบบจัดซื้อ และประมูลรวมออเดอร์
// ทุกการกดเก็บลงเครื่องก่อน (IndexedDB) แล้วจึงส่ง: ไม่มีสัญญาณก็ทำงานต่อได้ ส่งเองเมื่อมีสัญญาณ · รหัสรายการกันการบันทึกซ้ำ
(function driverWork() {
  const el = document.getElementById("app"); const net = document.getElementById("net");
  const KEY = "agrolink_driver_token"; const q = new URLSearchParams(location.search).get("t"); const h = new URLSearchParams(location.hash.slice(1)).get("t");
  let token = h || q || ""; try { if (token) localStorage.setItem(KEY, token); else token = localStorage.getItem(KEY) || ""; } catch (e) { /* โหมดส่วนตัว */ }
  if (h || q) history.replaceState(null, "", location.pathname);   // ไม่ทิ้งรหัสไว้ในแถบที่อยู่
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const dt = (v) => (v ? new Date(v).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "–");
  const num = (v) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: 2 });
  const ST = { assigned: ["รอรับสินค้า", "wait"], planned: ["รอขึ้นของ", "wait"], loading: ["กำลังขึ้นของ", "go"], picked_up: ["รับสินค้าแล้ว", "go"], in_transit: ["กำลังขนส่ง", "go"], loaded: ["รับแล้ว", ""], returned: ["ตีกลับ", "bad"], delivered: ["ส่งถึงแล้ว", ""], arrived: ["ถึงปลายทางแล้ว", ""], completed: ["เสร็จสิ้น", ""], cancelled: ["ยกเลิก", "bad"], pending: ["รอส่ง", "wait"], failed: ["ส่งไม่สำเร็จ", "bad"] };
  const ACT = { picked_up: "✅ รับสินค้าขึ้นรถแล้ว", loading: "📦 เริ่มขึ้นของ", in_transit: "🚚 ออกเดินทาง", drop: "🅿️ ฝากหาง/ตู้ที่ลาน", delivered: "📍 ส่งถึงแล้ว", arrived: "📍 ถึงปลายทางแล้ว", loaded: "📦 รับสินค้าที่จุดนี้", failed: "⛔ ส่งไม่ได้" };
  const STAGE = { pickup: "รับสินค้า", delivery: "ส่งสินค้า", handover: "ถ่ายของให้รถอีกคัน" };
  const ERR = { invalid_driver_link: "ลิงก์นี้ใช้ไม่ได้แล้ว — ขอลิงก์ใหม่จากบริษัทขนส่ง", invalid_transition: "สถานะงานเปลี่ยนไปแล้ว", work_not_assigned: "งานนี้ไม่ได้มอบหมายให้ท่านแล้ว", work_handed_over: "งานนี้ส่งต่อให้รถคันอื่นแล้ว", event_too_old: "เก็บไว้เกิน 48 ชั่วโมง ส่งไม่ได้", delivery_proof_required: "ต้องถ่ายรูปหรือลงลายเซ็นตอนส่งก่อน",
    return_check_required: "งานเที่ยวกลับ: ตรวจเอกสารและอุณหภูมิของสินค้าก่อน จากลิงก์คนขับของคิว", return_clean_required: "งานเที่ยวกลับ: ล้างรถและบันทึกรูปก่อนรับของ",
    dock_booking_required: "ต้องจองคิวลงสินค้าก่อนออกเดินทาง — แจ้งบริษัทขนส่ง", received_by_required: "กรอกชื่อผู้รับ", reason_required: "กรอกเหตุผล", photo_or_signature_required: "ถ่ายรูปหรือลงลายเซ็นอย่างน้อย 1 อย่าง", file_too_large: "รูปใหญ่เกินไป", invalid_quantity: "จำนวนไม่ถูกต้อง", vehicle_not_assigned: "บริษัทยังไม่ได้กำหนดรถ", driver_not_assigned: "บริษัทยังไม่ได้กำหนดคนขับ", work_not_active: "งานนี้จบแล้ว", detail_required: "กรอกรายละเอียด", temp_c: "อุณหภูมิไม่ถูกต้อง", over_lot_quantity: "จำนวนเกินยอดของล็อต", lot_quantity_mismatch: "ยอดรวมไม่เท่ากับแผน", over_on_board: "จำนวนมากกว่าของที่อยู่บนรถ", depart_first: "ต้องกดออกเดินทางก่อน", stops_remaining: "ยังมีจุดที่ยังไม่ส่ง", stop_not_found: "ไม่พบจุดนี้แล้ว", nothing_loaded: "ต้องขึ้นสินค้าอย่างน้อย 1 รายการ", job_not_active: "งานยังไม่ออกเดินทางหรือจบแล้ว",
    equipment_mismatch: "เลขหัว/หาง/ตู้ไม่ตรงใบงาน — หยุดก่อน แจ้งบริษัทขนส่งแล้ว", seal_mismatch: "เลขซีลไม่ตรงใบงาน — หยุดก่อน แจ้งบริษัทขนส่งแล้ว", rig_not_ready: "บริษัทยังไม่ได้ระบุหางหรือตู้", scan_required: "กรอกเลขหางและเลขตู้", seal_required: "กรอกเลขซีล", temp_required: "กรอกอุณหภูมิในตู้", release_required: "ลานยังไม่ได้ตรวจปล่อย — แจ้งเจ้าหน้าที่ลาน", transfer_pending: "ส่งคำขอฝากไปแล้ว รอลานยืนยัน", custody_required: "งานนี้จบเมื่อลานยืนยันรับฝาก", slot_not_found: "ไม่พบช่องจอดนี้ในลาน",
    not_released: "ด่านยังไม่ปล่อยสินค้า — ยังรับสินค้าไม่ได้", handover_name_required: "กรอกชื่อคนขับ/ผู้แทนฝั่งลาว", both_signatures_required: "ต้องลงลายเซ็นครบทั้งสองฝ่าย" };
  // รับงานในพื้นที่ (UT1): เปิด/ปิดรับงาน เลือกรถและรัศมี · ตำแหน่งส่งเฉพาะตอนเปิด
  const WHY = { class_not_open: "รถประเภทนี้ยังรอยืนยันข้อกฎหมาย", vehicle_not_verified: "รถรอทีมงานตรวจ", hire_not_checked: "รอทีมงานตรวจสิทธิรับจ้าง", hire_not_allowed: "รถคันนี้ยังไม่ผ่านสิทธิรับจ้าง", hire_expired: "ผลตรวจสิทธิรับจ้างหมดอายุ", dates_missing: "ยังไม่กรอกวันหมดประกันหรือภาษี", insurance_expired: "ประกันภัยหมดอายุ", registration_expired: "ภาษีรถหมดอายุ", permit_expired: "ใบอนุญาตขนส่งหมดอายุ", driver_not_verified: "ใบขับขี่ของท่านรอทีมงานตรวจ", driver_license_expired: "ใบขับขี่หมดอายุ", driver_inactive: "บริษัทปิดใช้งานท่านอยู่", vehicle_inactive: "ปิดใช้งานรถอยู่", membership_required: "ยังไม่ได้ชำระค่าสมาชิกรถ", fee_overdue: "มีค่าธรรมเนียมค้างชำระ", province_closed: "จังหวัดนี้ปิดบริการแล้ว" };
  const CLS = { motorcycle: "มอเตอร์ไซค์", car: "รถเก๋ง", suv: "SUV/MPV", pickup: "ปิกอัพ", "6w": "6 ล้อ", "10w": "10 ล้อ", trailer: "รถพ่วง" };
  // เรียกรถในพื้นที่ (UT2): ข้อเสนอ งานจองล่วงหน้า รายได้ รหัสรับของ
  Object.assign(ERR, { pin_wrong: "รหัสรับของไม่ถูกต้อง ขอให้ผู้รับดูอีกครั้ง", pin_locked: "ใส่รหัสผิดเกิน 5 ครั้ง ถ่ายรูปตอนส่งแทน", temp_required: "กรอกอุณหภูมิของก่อน", temp_too_warm: "ของร้อนเกินกำหนด อย่ารับขึ้นรถ แจ้งร้านทันที", pin_or_photo_required: "ใส่รหัสรับของ หรือถ่ายรูปตอนส่ง", offer_expired: "หมดเวลาตอบแล้ว", offer_closed: "มีคนรับงานนี้แล้ว", job_taken: "มีคนรับงานนี้แล้ว", offer_not_found: "งานนี้ไม่อยู่แล้ว", time_conflict: "เวลานี้ท่านมีงานอยู่แล้ว", vehicle_not_eligible: "รถรับงานนี้ไม่ได้ อาจชนกับงานที่มีอยู่", offline: "เปิดรับงานก่อน", not_ready: "รถหรือคนขับยังไม่พร้อม", within_free_wait: "ยังไม่เกินเวลารอฟรี", evidence_required: "แนบรูปหลักฐาน", no_wait_fee: "งานนี้ไม่มีค่ารอ", route_changed: "รับงานนี้เพิ่มไม่ได้แล้ว อ้อมเกิน น้ำหนักเกิน หรือทำให้งานเดิมช้า", route_closed: "ยังไม่เปิดให้รับงานตามเส้นทาง" });
  let fastTimer = null; let seen = new Set(); let gotAt = 0; let ask = ""; let upOpen = false;
  let onlineTimer = null; let presMsg = ""; let pick = { vehicle: "", radius: 0, ok: false };
  let D = null; let OUT = []; let FAILED = []; let openId = null; let form = null; let sending = false; let dead = false; let files = []; let sign = null; let watchId = null; let points = []; let gps = ""; let lastPt = 0; let wake = null;

  // ---------------------------------------------------------------- ที่เก็บในเครื่อง
  let dbp = null; const mem = { out: new Map(), kv: new Map() };
  const open = () => { dbp = dbp || new Promise((ok) => { let r; try { r = indexedDB.open("agrolink-driver", 1); } catch (e) { ok(null); return; } r.onupgradeneeded = () => { r.result.createObjectStore("out", { keyPath: "seq", autoIncrement: true }); r.result.createObjectStore("kv"); }; r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); }); return dbp; };
  const store = async (name, mode, fn) => { const d = await open(); if (!d) return null; return new Promise((ok, no) => { const t = d.transaction(name, mode); const r = fn(t.objectStore(name)); t.oncomplete = () => ok(r && r.result); t.onerror = () => no(t.error); t.onabort = () => no(t.error); }); };
  let mseq = 0;
  async function put(ev) { const row = { token, ev }; const id = await store("out", "readwrite", (s) => s.add(row)); if (id === null) { mseq += 1; mem.out.set(mseq, { ...row, seq: mseq }); } }
  const all = async () => ((await store("out", "readonly", (s) => s.getAll())) || [...mem.out.values()]).filter((r) => r.token === token);
  const drop = async (seq) => { await store("out", "readwrite", (s) => s.delete(seq)); mem.out.delete(seq); };
  const save = async (k, v) => { await store("kv", "readwrite", (s) => s.put(v, k)); mem.kv.set(k, v); };
  const read = async (k) => (await store("kv", "readonly", (s) => s.get(k))) || mem.kv.get(k) || null;

  function toast(m, bad) { const t = document.getElementById("toast"); t.textContent = m; t.className = `toast show${bad ? " error" : ""}`; setTimeout(() => { t.className = "toast"; }, 3500); }
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
  async function call(method, path, body) {
    const r = await fetch(`${API_BASE}/driver-work${path}`, { method, headers: { "Content-Type": "application/json", "X-Driver-Token": token }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || r.status); e.status = r.status; throw e; } return j;
  }
  async function add(w, kind, data) { await put({ event_id: uuid(), work_kind: w.kind, work_id: w.id, kind, recorded_at: new Date().toISOString(), data }); OUT = await all(); }
  /** ส่งตามลำดับที่กด · ส่งไม่ได้เพราะสัญญาณ = เก็บไว้ · เซิร์ฟเวอร์ไม่รับ = แสดงให้คนขับเห็น */
  async function flush() {
    if (sending || dead || !token) return; sending = true; const seen = FAILED.length;
    try {
      for (;;) {
        OUT = await all(); if (!OUT.length) break;
        const batch = []; let size = 0;
        for (const r of OUT) { const n = JSON.stringify(r.ev).length; if (batch.length && (size + n > 3.5e6 || batch.length >= 20)) break; batch.push(r); size += n; }
        const { results } = await call("POST", "/events", { events: batch.map((r) => r.ev) });
        for (let i = 0; i < batch.length; i += 1) {
          const x = results[i]; const ev = batch[i].ev; await drop(batch[i].seq);
          if (!x.ok && ev.kind !== "position") FAILED.push({ text: `${label(ev)}: ${ERR[x.error] || ERR[x.field] || x.error}`, at: ev.recorded_at });
          if (x.ok && ev.kind === "position" && x.eta_min != null) gps = `ส่งตำแหน่งแล้ว · อีกประมาณ ${x.eta_min} นาที`;
        }
      }
      OUT = []; await load(true);
    } catch (e) { if (e.status === 401) { dead = true; } else if (e.status && e.status < 500 && e.status !== 429) { FAILED.push({ text: `ส่งไม่ได้ (${ERR[e.message] || e.message})`, at: new Date() }); } }
    sending = false; status(); if (!form) render(); if (FAILED.length > seen) { toast("ยังไม่ได้บันทึก ดูเหตุผลด้านบน", true); window.scrollTo(0, 0); }
  }
  const label = (ev) => (ev.kind === "status" ? (ACT[ev.data.status] || ev.data.status).replace(/^\S+ /, "") : ev.kind === "proof" ? `หลักฐาน${STAGE[ev.data.stage]}` : ev.kind === "incident" ? "แจ้งเหตุ" : ev.kind === "drop" ? "ขอฝากหาง/ตู้ที่ลาน" : "ตำแหน่ง");
  function status() {
    const n = OUT.filter((r) => r.ev.kind !== "position").length; const off = !navigator.onLine;
    net.style.display = off || n ? "" : "none"; net.textContent = off ? `ไม่มีสัญญาณ — ทำงานต่อได้ ระบบเก็บไว้ในเครื่อง${n ? ` (รอส่ง ${n} รายการ)` : ""}` : `กำลังส่ง ${n} รายการ…`;
  }
  async function load(quiet) {
    try { D = await call("GET", ""); gotAt = Date.now(); alertNew(); await save(`works:${token}`, D); } catch (e) {
      if (e.status === 401) { dead = true; stopGps(); el.innerHTML = `<div class="dw-card">${esc(ERR.invalid_driver_link)}</div>`; return; }
      D = D || await read(`works:${token}`);
      if (!D && !quiet) { el.innerHTML = '<div class="dw-card">เชื่อมต่อไม่ได้ — เปิดหน้านี้ตอนมีสัญญาณหนึ่งครั้งก่อนออกเดินทาง<button class="dw-act sub" data-reload>ลองใหม่</button></div>'; return; }
    }
    if (!form) render();
  }
  /** ยอดบนรถหลังรับ/ส่งที่จุดหนึ่ง (งานหลายจุด ช่วง 6) */
  function moveLots(w, s, d) {
    for (const l of s.lots || []) { const g = (d.lots || []).find((x) => x.lot_id === l.lot_id) || { good: l.planned }; const m = w.multi.lots.find((x) => x.lot_id === l.lot_id); if (!m || !["picked_up", "loaded", "delivered"].includes(d.status)) continue; const q = s.kind === "pickup" ? Number(g.good || 0) : -(Number(g.good || 0) + Number(g.damaged || 0) + Number(g.missing || 0)); m.on_board = Math.round((m.on_board + q) * 1000) / 1000; w.multi.on_board = Math.round((w.multi.on_board + q) * 1000) / 1000; }
  }
  /** แสดงผลของรายการที่ยังไม่ได้ส่งบนข้อมูลล่าสุด */
  function view(w0) {
    const w = JSON.parse(JSON.stringify(w0));
    for (const { ev } of OUT.filter((r) => r.ev.work_id === w.id)) {
      if (ev.data.mismatch) { w.wait = true; continue; }   // เลขไม่ตรง: งานไม่เดินต่อจนกว่าบริษัทแก้
      if (ev.kind === "status" && ev.data.stop_id) { const s = w.stops.find((x) => x.stop_id === ev.data.stop_id); if (s) { s.status = ev.data.status; s.next = ev.data.status === "arrived" ? (s.kind === "pickup" ? ["loaded"] : ["delivered", "failed"]) : ev.data.status === "failed" && w.multi ? ["delivered"] : []; s.wait = true; if (w.multi) { moveLots(w, s, ev.data); if (w.stops.every((x) => ["loaded", "delivered", "returned"].includes(x.status))) w.status = "delivered"; } } } else if (ev.kind === "status") {
        if (w.multi && ev.data.status === "picked_up") { const p = w.stops.find((x) => x.first); if (p) { p.status = "loaded"; moveLots(w, p, ev.data); } }
        w.status = ev.data.status; w.wait = true; const n = { transport_job: { picked_up: "in_transit", in_transit: "delivered" }, procurement_trip: { in_transit: "arrived" }, group_buy_trip: { loading: "in_transit" } }[w.kind][ev.data.status]; const park = w.rig && w.rig.mode === "drop"; w.next = n && !((w.multi || park) && n === "delivered") ? [{ status: n }] : []; if (park && ev.data.status === "in_transit") w.rig.can_drop = !w.multi;
        if (w.multi && ev.data.status === "in_transit") w.stops.forEach((s) => { if (s.status === "pending" && !s.first) s.next = s.kind === "pickup" ? ["arrived", "loaded"] : ["arrived", "delivered", "failed"]; });
        if (w.kind === "group_buy_trip" && ev.data.status === "in_transit") w.stops.forEach((s) => { if (!s.next.length && s.status === "pending") s.next = ["arrived", "delivered", "failed"]; });
      }
      if (ev.kind === "drop") { w.wait = true; w.rig.can_drop = false; w.rig.transfer = { kind: "drop", status: "pending", wait: true }; }
      if (ev.kind === "proof") w.proofs.push({ stage: ev.data.stage, stop_id: ev.data.stop_id, person_name: ev.data.person_name, recorded_at: ev.recorded_at, count: ev.data.files.length, wait: true });
    }
    return w;
  }

  // ---------------------------------------------------------------- หน้าจอ
  const pill = (s) => `<span class="dw-pill ${(ST[s] || ["", ""])[1]}">${esc((ST[s] || [s])[0])}</span>`;
  const nav = (p) => (p.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}` : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${p.name || ""} ${p.address || ""} ${p.province || ""}`)}`);
  const place = (p) => `<div><strong>${esc(p.name || "")}</strong>${p.address ? ` ${esc(p.address)}` : ""}${p.province ? ` จ.${esc(p.province)}` : ""}</div>${p.contact_name ? `<div class="dw-h">ติดต่อ ${esc(p.contact_name)} ${esc(p.contact_phone || "")}</div>` : ""}
      ${p.address || p.lat != null ? `<div class="dw-row"><a class="dw-btn" href="${esc(nav(p))}" target="_blank" rel="noopener noreferrer">🧭 นำทาง</a>${p.contact_phone ? `<a class="dw-btn" href="tel:${esc(p.contact_phone)}">📞 โทร</a>` : ""}</div>` : ""}`;
  const works = () => D.works.map(view);
  function card(w) {
    const done = ["delivered", "arrived", "completed", "cancelled"].includes(w.status); const on = openId === w.id;
    return `<div class="dw-card"><div data-open="${w.id}" role="button" tabindex="0" aria-expanded="${on}" style="cursor:pointer;"><div style="display:flex; justify-content:space-between; gap:8px;"><span class="dw-h">${esc(w.ref_no)} · ${esc(w.plate || "")}</span>${pill(w.status)}</div>
      <div class="dw-big">${esc(w.origin.province || w.origin.name || "")} → ${w.multi ? `${w.stops.filter((s) => s.kind === "delivery").length} จุดส่ง` : w.stops.length > 1 ? `${w.stops.length} จุดส่ง` : esc(w.stops[0] ? w.stops[0].province || w.stops[0].name : "")}</div><div>${esc(w.cargo || "")}${w.tons ? ` · ${w.local ? `${num(w.tons * 1000)} กก.` : `${num(w.tons)} ตัน`}` : ""}</div><div class="dw-h">🕒 ${esc(dt(w.plan_start_at))}${w.eta_at ? ` · ถึงประมาณ ${esc(dt(w.eta_at))}` : ""}${w.wait ? " · รอส่งข้อมูล" : ""}</div></div>
      ${on ? body(w, done) : ""}</div>`;
  }
  // ของเย็นจากตลาดสดอำเภอ (backend lib/districtCold.js): วัดอุณหภูมิตอนรับและตอนส่งทุกจุด
  const tempIn = (w) => (w.cold ? `<label for="tempv">🌡 อุณหภูมิของที่วัดได้ (°C)</label><input id="tempv" name="temp_c" type="number" step="0.1"${w.cold.hi > 0 ? ' inputmode="decimal"' : ""} required style="font-size:24px;text-align:center;"><div class="dw-h" style="margin-top:6px;">ต้องไม่เกิน ${num(w.cold.hi)} °C</div>` : "");
  function body(w, done) {
    const has = (stage, stop) => w.proofs.find((p) => p.stage === stage && (!stop || p.stop_id === stop));
    const p1 = has("pickup"); const start = ["assigned", "planned", "loading"].includes(w.status); const single = w.kind !== "group_buy_trip" && !w.multi;
    return `${w.backup_open ? `<div class="dw-pill wait" style="white-space:normal; margin-top:8px;">กำลังหารถสำรอง (${esc(w.backup_open)}) — ถ้าไปต่อได้ กดขั้นถัดไปตามปกติ</div>` : ""}
      ${deliveryPromise(w.local)}${w.local ? `<div class="dw-h" style="margin-top:8px;">ค่าขนส่ง ${num(w.local.price)} บาท ท่านได้ ${num(w.local.net)} บาท${w.local.wait_per_15 ? ` · รอฟรี ${w.local.wait_free_min} นาที` : ""}</div>${w.local.photos.length ? `<div class="dw-pics">${w.local.photos.map((x) => `<a href="${esc(API_BASE + x.url)}" target="_blank" rel="noopener"><img src="${esc(API_BASE + x.url)}" alt="รูปของที่จะส่ง"></a>`).join("")}</div>` : ""}` : ""}
      ${w.requirements ? `<div style="margin-top:8px;">📝 ${esc(w.requirements)}</div>` : ""}${w.temp_min_c != null ? `<div style="color:#0369a1; font-weight:600;">❄️ คุมอุณหภูมิ ${w.temp_min_c}–${w.temp_max_c}°C</div>` : w.cold ? `<div style="color:#0369a1; font-weight:600;">❄️ ของเย็นในกล่องของร้าน ต้องไม่เกิน ${num(w.cold.hi)}°C</div>` : ""}
      ${w.booking ? `<div>🅿️ คิวลงสินค้า ${esc(dt(w.booking.slot_start))}</div>` : w.booking_required && start ? '<div style="color:#b42318;">ต้องจองคิวลงสินค้าก่อนออกเดินทาง — แจ้งบริษัทขนส่ง</div>' : ""}
      ${w.cash && !done ? `<div class="dw-pill wait" style="margin-top:8px; white-space:normal;">💵 เก็บเงินสด ${num(w.cash.amount)} บาท ${w.cash.from === "receiver" ? "จากผู้รับ เมื่อส่งถึง" : w.origin.handover ? "จากผู้เรียกรถ — สอบถามบริษัทขนส่งก่อนออกเดินทาง" : "จากผู้ส่ง เมื่อรับสินค้า"}</div>` : ""}
      ${done || (w.multi && !w.origin.handover && w.status !== "assigned") || (w.multi && w.status === "in_transit") ? "" : `<div style="margin-top:12px;"><div class="dw-h">📍 ${w.origin.handover ? "จุดนัดถ่ายสินค้าจากรถเดิม" : "จุดรับสินค้า"}</div>${place(w.origin)}</div>`}
      ${w.multi ? `${w.multi.on_board ? `<div class="dw-pill go" style="white-space:normal; margin-top:8px;">🚛 อยู่บนรถ ${num(w.multi.on_board)} ${esc(w.multi.unit || "")}</div>${w.multi.lots.length > 1 ? `<div class="dw-h">${w.multi.lots.map((l) => `${esc(l.product)} ${num(l.on_board)}`).join(" · ")}</div>` : ""}` : ""}${w.stops.map((s) => multiStop(w, s, done)).join("")}` : single ? `<div style="margin-top:12px;"><div class="dw-h">🏁 จุดส่งสินค้า</div>${done ? esc(w.stops[0].name || w.stops[0].province || "") : place(w.stops[0])}</div>` : w.stops.map((s) => `<div class="dw-stop"><div style="display:flex; justify-content:space-between;"><strong>จุดที่ ${s.seq} · ${num(s.quantity)} ${esc(s.quantity_unit || "")}</strong>${pill(s.status)}</div>${place(s)}<div class="dw-h">นัด ${esc(dt(s.planned_arrival_at))}${s.received_by ? ` · ผู้รับ ${esc(s.received_by)}` : ""}</div>
          <div class="dw-row">${s.next.includes("arrived") ? `<button class="dw-btn" data-go="arrived" data-w="${w.id}" data-s="${s.stop_id}">ถึงจุดนี้แล้ว</button>` : ""}${s.next.includes("delivered") ? `<button class="dw-btn" data-form="delivery" data-w="${w.id}" data-s="${s.stop_id}">📷 ส่งของที่จุดนี้</button>` : ""}${s.next.includes("failed") ? `<button class="dw-btn" data-form="failed" data-w="${w.id}" data-s="${s.stop_id}">ส่งไม่ได้</button>` : ""}</div></div>`).join("")}
      ${borderInfo(w, done)}${rigInfo(w, done)}
      ${start && !p1 ? `<button class="dw-act sub" data-form="pickup" data-w="${w.id}">📷 ถ่ายรูปตอนรับสินค้า</button>` : ""}
      ${w.multi && w.next.some((n) => n.status === "picked_up") && !w.origin.handover && !w.border && !w.rig ? `<button class="dw-act sub" data-form="short" data-w="${w.id}" data-s="${esc((w.stops.find((s) => s.first) || {}).stop_id || "")}">ขึ้นของไม่ครบตามแผน</button>` : ""}
      ${w.next.map((n) => (single && ["delivered", "arrived"].includes(n.status) ? `<button class="dw-act" data-form="delivery" data-w="${w.id}">${w.kind === "transport_job" ? "📷 ส่งสินค้า + หลักฐาน" : "📷 ถึงปลายทาง + หลักฐาน"}</button>` : waiting(w) && n.status === "picked_up" ? '<button class="dw-act" disabled style="opacity:.55;">⏳ รอด่านปล่อยสินค้าก่อนจึงรับได้</button>' : !w.rig && n.status === "picked_up" && needSign(w, "import") ? `<button class="dw-act" data-form="border" data-w="${w.id}">✍️ รับสินค้าจากรถฝั่งลาว</button>` : w.rig && n.status === "picked_up" ? `<button class="dw-act" data-form="hook" data-w="${w.id}">✅ ${w.rig.returning ? "รับหาง/ตู้ขึ้นหัวลาก" : "รับชุดรถ + ตรวจซีล"}</button>` : w.cold && n.status === "picked_up" ? `<button class="dw-act" data-form="cold" data-w="${w.id}">✅ วัดอุณหภูมิ + รับขึ้นรถ</button>` : `<button class="dw-act" data-go="${n.status}" data-w="${w.id}">${ACT[n.status]}</button>`)).join("")}
      ${w.proofs.length ? `<div class="dw-h" style="margin-top:10px;">หลักฐานที่บันทึก: ${w.proofs.map((p) => `${STAGE[p.stage]} ${p.count} ไฟล์${p.wait ? " (รอส่ง)" : ""}`).join(" · ")}</div>` : ""}
      ${w.local && ["picked_up", "in_transit", "delivered"].includes(w.status) ? `<button class="dw-act sub" data-form="extra" data-w="${w.id}">ขอค่าใช้จ่ายเพิ่ม</button>` : ""}
      ${done ? "" : `<button class="dw-act warn" data-form="incident" data-w="${w.id}">⚠️ แจ้งเหตุขัดข้อง</button>`}${w.backup_open ? `<button class="dw-act sub" data-form="handover" data-w="${w.id}">📷 ถ่ายรูปตอนถ่ายของให้รถอีกคัน</button>` : ""}`;
  }
  /** หัวลาก หาง ตู้ (ช่วง 7) */
  function rigInfo(w, done) {
    const r = w.rig; if (!r) return ""; const t = r.transfer; const p = r.drop;
    return `<div class="dw-stop"><strong>🚛 ชุดหัวลาก</strong><div>หาง <strong>${esc(r.trailer ? r.trailer.no : "ยังไม่ระบุ")}</strong>${r.container_size || r.container ? ` · ตู้ <strong>${esc(r.container ? r.container.no : "ยังไม่ระบุ")}</strong>` : ""}${r.seal_no ? ` · ซีล ${esc(r.seal_no)}` : ""}${r.reefer ? " · ❄️ ตู้เย็น" : ""}</div>${r.no_open ? '<div style="color:#b42318; font-weight:600;">ห้ามเปิดซีลระหว่างทาง</div>' : ""}
      ${p ? `<div class="dw-h">🅿️ ปลดหัวที่ ${esc(p.name)}${p.slot ? ` ช่อง ${esc(p.slot)}` : ""}</div>` : ""}${t && t.kind === "drop" && t.status === "pending" ? `<div class="dw-pill wait" style="white-space:normal; margin-top:6px;">${t.wait ? "รอส่งข้อมูล" : "รอเจ้าหน้าที่ลานยืนยัน"} — ยังห้ามออกจากลาน ท่านยังรับผิดชอบหาง/ตู้</div>` : ""}${t && t.kind === "drop" && t.status === "cancelled" && !done ? `<div class="dw-pill bad" style="white-space:normal; margin-top:6px;">ลานไม่รับฝาก: ${esc(t.closed_reason || "")}</div>` : ""}${r.dropped_at ? '<div class="dw-pill go" style="white-space:normal; margin-top:6px;">ลานรับฝากแล้ว — ปลดหัวไปรับงานต่อได้</div>' : ""}
      ${r.can_drop ? `<button class="dw-act" data-form="drop" data-w="${w.id}">${ACT.drop}</button>` : ""}</div>`;
  }
  const plateCore = (v) => String(v || "").toUpperCase().replace(/[^0-9A-Zก-๙]/g, "").replace(/^(.*[0-9])[ก-๙]+$/, "$1");
  /** เทียบเลขกับใบงานในเครื่อง (ใช้ได้เมื่อไม่มีสัญญาณ) → ข้อความเมื่อไม่ตรง */
  function rigWrong(r, v) {
    const bad = [["หาง", r.trailer && r.trailer.no, v.trailer], ["ตู้", r.container && r.container.no, v.container], ["ซีล", r.returning ? null : r.seal_no, v.seal_no]].filter(([, want, got]) => want && got !== undefined && plateCore(want) !== plateCore(got)); return bad.length ? bad.map(([t, , got]) => `เลข${t} ${got || "(ว่าง)"} ไม่ตรงใบงาน`).join(" · ") : null;
  }
  const lotLine = (l) => `${esc(l.product)} <strong>${num(l.planned)}</strong> ${esc(l.unit)}${l.good != null && l.good !== l.planned ? ` <span style="color:#b42318;">(ดี ${num(l.good)})</span>` : ""}`;
  function multiStop(w, s, done) {
    const top = (w.stops.find((x) => x.next.length && x.status !== "failed") || {}).stop_id === s.stop_id; const b = (attr, t, main) => `<button class="dw-btn"${main && top ? ' style="background:#1f7a3a; color:#fff; flex-basis:100%; padding:14px;"' : ""} ${attr} data-w="${w.id}" data-s="${s.stop_id}">${t}</button>`; const fin = ["loaded", "delivered", "returned"].includes(s.status);
    return `<div class="dw-stop"${fin ? ' style="opacity:.75;"' : ""}><div style="display:flex; justify-content:space-between; gap:8px;"><strong>${s.seq}. ${s.kind === "pickup" ? "📦 รับของ" : "🏁 ส่งของ"}${s.hub ? " (ศูนย์)" : ""}</strong>${s.kind === "pickup" && s.status === "pending" ? '<span class="dw-pill wait">รอรับ</span>' : pill(s.status)}</div><div>${s.lots.map(lotLine).join("<br>")}</div>${s.first && !done && !fin ? "" : fin || done ? `<div class="dw-h">${esc(s.name || s.province || "")}</div>` : place(s)}
      <div class="dw-h">${s.received_by ? `ผู้รับ ${esc(s.received_by)}` : fin ? "" : `ถึงประมาณ ${esc(dt(s.planned_arrival_at))}${s.due_to ? ` · ต้องถึงภายใน ${esc(dt(s.due_to))}` : ""}`}${s.kind === "delivery" && !fin ? ` · ส่งแล้วเหลือบนรถ ${num(s.left_plan)}` : ""}${s.wait ? " · รอส่งข้อมูล" : ""}</div>
      ${done || !s.next.length ? "" : `<div class="dw-row">${s.next.includes("arrived") ? b('data-go="arrived"', "ถึงจุดนี้แล้ว") : ""}${s.next.includes("loaded") ? b('data-form="load"', "📦 รับของขึ้นรถ", true) : ""}${s.next.includes("delivered") ? b('data-form="delivery"', "📷 ส่งของที่จุดนี้", true) : ""}${s.next.includes("failed") ? b('data-form="failed"', "ส่งไม่ได้") : ""}</div>`}</div>`;
  }
  /** ช่องกรอกยอดจริงรายล็อต */
  /** งานข้ามแดน (ช่วง 8): สถานะด่าน และช่องส่งมอบสองฝ่าย */
  function borderInfo(w, done) {
    const b = w.border; if (!b) return ""; const l = b.foreign_leg || {}; const ST2 = { pending: ["wait", "⏳ รอด่านปล่อยสินค้า"], held: ["bad", "⛔ ถูกกักที่ด่าน"], released: ["go", "🟢 ด่านปล่อยแล้ว"] }[b.release_status];
    return `<div class="dw-stop"><strong>🛃 ${esc(b.direction_th)} ${esc(b.name)}</strong>${b.direction === "import" ? `<div class="dw-pill ${ST2[0]}" style="white-space:normal; margin-top:6px;">${ST2[1]}${b.release_status === "released" ? ` เลข ${esc(b.release_ref || "")}` : b.expected_at ? ` คาดว่า ${esc(dt(b.expected_at))}` : ""}${b.hold_reason ? ` — ${esc(b.hold_reason)}` : ""}</div>` : `<div>ต้องถึงด่านภายใน <strong>${esc(dt(b.cutoff_at))}</strong></div>`}${b.doc_ref ? `<div class="dw-h">เอกสาร ${esc(b.doc_ref)}</div>` : ""}${l.driver_name || l.plate || l.phone ? `<div class="dw-h">รถฝั่งลาว: ${[l.carrier_name, l.driver_name, l.plate].filter(Boolean).map(esc).join(" · ")}${l.phone ? ` <a href="tel:${esc(l.phone)}">${esc(l.phone)}</a>` : ""}</div>` : ""}${b.handed && !done ? '<div class="dw-pill go" style="margin-top:6px;">✍️ ส่งมอบที่ด่านแล้ว</div>' : ""}</div>`;
  }
  const needSign = (w, dir) => Boolean(w.border && w.border.need_handover && w.border.direction === dir);
  const waiting = (w) => Boolean(w.border && w.border.direction === "import" && w.border.release_status !== "released");
  const signBox = (id, t) => `<label>ลายเซ็น${t}</label><canvas class="dw-sign" data-bsign="${id}" aria-label="ช่องลงลายเซ็น${t}"></canvas><button type="button" class="dw-btn" data-bclr="${id}" style="margin-top:6px;">ล้าง</button>`;
  const borderBlock = (w, seal) => { const imp = w.border.direction === "import"; const l = w.border.foreign_leg || {}; return `<div style="border-top:1px solid #e5e7eb; margin-top:14px; padding-top:8px;"><strong>${imp ? "รับสินค้าจากรถฝั่งลาว" : "ส่งมอบให้รถฝั่งลาว"}</strong><label>ชื่อคนขับ/ผู้แทนฝั่งลาว</label><input name="b_name" required maxlength="120" value="${esc(l.driver_name || "")}"><label>ทะเบียนรถฝั่งลาว</label><input name="b_plate" maxlength="40" value="${esc(l.plate || "")}">${seal ? `<label>เลขซีลที่เห็นจริง${w.border.has_seal ? "" : " (ถ้ามี)"}</label><input name="b_seal" maxlength="60" autocomplete="off"${w.border.has_seal ? " required" : ""}>` : ""}${signBox("from", imp ? "ผู้ส่ง (ฝั่งลาว)" : "ผู้ส่ง (ท่าน)")}${signBox("to", imp ? "ผู้รับ (ท่าน)" : "ผู้รับ (ฝั่งลาว)")}</div>`; };
  let bsign = {};
  function armPads() { bsign = {}; el.querySelectorAll("[data-bsign]").forEach((c) => { signature(c, el.querySelector(`[data-bclr="${c.dataset.bsign}"]`), (x) => { bsign[c.dataset.bsign] = x; }); }); }
  /** ข้อมูลส่งมอบจากฟอร์ม · null = ยังลงนามไม่ครบ */
  const handoverOf = (v) => (bsign.from && bsign.to ? { name: v.b_name, plate: v.b_plate, seal_no: v.b_seal || v.seal_no, sign_from: bsign.from.toDataURL("image/png"), sign_to: bsign.to.toDataURL("image/png") } : null);
  const lotInputs = (s, load) => s.lots.map((l) => `<div style="border-top:1px solid #e5e7eb; margin-top:10px; padding-top:6px;"><strong>${esc(l.product)}</strong> <span class="dw-h">${esc(l.lot_no)}${l.owner_name ? ` · ${esc(l.owner_name)}` : ""} · แผน ${num(l.planned)} ${esc(l.unit)}</span><div class="dw-row">${numIn(`g_${l.lot_id}`, load ? "ขึ้นรถจริง" : "รับดี", l.planned)}${load ? "" : numIn(`d_${l.lot_id}`, "เสียหาย") + numIn(`r_${l.lot_id}`, "ปฏิเสธรับ") + numIn(`m_${l.lot_id}`, "ขาด")}</div></div>`).join("");
  /** ตรวจยอดก่อนบันทึก (ใช้ได้เมื่อไม่มีสัญญาณ) · คืนข้อความเมื่อไม่ผ่าน */
  function readLots(s, v, load) {
    const lots = s.lots.map((l) => ({ lot_id: l.lot_id, good: Number(v[`g_${l.lot_id}`] || 0), damaged: Number(v[`d_${l.lot_id}`] || 0), rejected: Number(v[`r_${l.lot_id}`] || 0), missing: Number(v[`m_${l.lot_id}`] || 0) }));
    for (const [i, x] of lots.entries()) { const l = s.lots[i]; const sum = Math.round((x.good + x.damaged + x.rejected + x.missing) * 1000) / 1000; if (sum > l.planned) return { error: `${l.product}: กรอก ${num(sum)} เกินแผน ${num(l.planned)}` }; if (!load && sum < l.planned) return { error: `${l.product}: รวมได้ ${num(sum)} จากแผน ${num(l.planned)} — ใส่ส่วนที่เหลือเป็น เสียหาย ปฏิเสธรับ หรือขาด` }; }
    if (load && !lots.some((x) => x.good > 0)) return { error: ERR.nothing_loaded };
    return { lots };
  }
  // Keep draft choices by vehicle across GPS updates and view refreshes.
  const areaDraft = new Map();
  function coverage(v) {
    const provinces=D.presence.pickup_provinces || [];
    const allowed=TH_DISTRICTS.filter(d=>provinces.some(([code])=>code===d[2]));
    const previous=areaDraft.get(v.vehicle_id);
    const saved=previous ? previous.codes : new Set(v.pickup_districts || []);
    const codes=new Set(allowed.filter(([code])=>saved.has(code)).map(([code])=>code));
    const province=previous?.province || [...codes][0]?.slice(0,5) || provinces[0]?.[0];
    const draft={codes,province};
    areaDraft.set(v.vehicle_id,draft);
    const summary=provinces.map(([code,name])=>{
      const rows=allowed.filter(d=>d[2]===code);
      const selected=rows.filter(d=>codes.has(d[0]));
      return selected.length ? esc(name)+' · '+(selected.length===rows.length?'ทุกอำเภอ/เขต':selected.map(d=>esc(d[1])).join(', ')) : '';
    }).filter(Boolean).join(' / ');
    if(D.presence.now?.online)return summary;
    const rows=allowed.filter(d=>d[2]===province);
    return `<div id="zones" data-vehicle="${esc(v.vehicle_id)}" style="background:#f3f8f5;padding:12px;border-radius:12px;margin-top:12px">
      <strong>พื้นที่รับของของรถคันนี้</strong>
      <div class="dw-h">เลือกได้หลายจังหวัดและหลายอำเภอ ระบบจะหางานในพื้นที่ที่เลือกตามรัศมีรับงาน</div>
      <label for="pickupProvince">จังหวัด</label><select id="pickupProvince">${provinces.map(([k,n])=>`<option value="${k}"${k===province?' selected':''}>${esc(n)}</option>`).join('')}</select>
      <label><input type="checkbox" id="allZones" style="width:18px;height:18px" ${rows.length && rows.every(d=>codes.has(d[0]))?'checked':''}> ทุกอำเภอ/เขตในจังหวัดนี้</label>
      <div style="max-height:200px;overflow:auto;background:white;padding:0 10px 10px">${rows.map(([k,n])=>`<label style="display:block"><input style="width:18px;height:18px" type="checkbox" data-zone="${k}" ${codes.has(k)?'checked':''}> ${esc(n)}</label>`).join('')}</div>
      <div class="dw-h" aria-live="polite" style="margin-top:8px">${summary||'เลือกอย่างน้อย 1 อำเภอหรือเขตก่อนเปิดรับงาน'}</div></div>`;
  }
  el.addEventListener('change',e=>{
    const t=e.target;
    if(t.id==='pv'){pick={vehicle:t.value,radius:0,ok:false};presMsg='';render();return;}
    const box=t.closest('#zones');if(!box)return;
    const v=D.presence.vehicles.find(x=>x.vehicle_id===box.dataset.vehicle);
    const draft=areaDraft.get(v.vehicle_id);
    if(t.id==='pickupProvince')draft.province=t.value;
    else for(const [k,,p] of TH_DISTRICTS){
      if(p===draft.province && (t.id==='allZones'||t.dataset.zone===k)){
        if(t.checked)draft.codes.add(k);else draft.codes.delete(k);
      }
    }
    const scroll=box.querySelector('div[style*="overflow"]').scrollTop;
    const selector=t.dataset.zone?`[data-zone="${t.dataset.zone}"]`:'#'+t.id;
    box.outerHTML=coverage(v);
    document.querySelector('#zones div[style*="overflow"]').scrollTop=t.id==='pickupProvince'?0:scroll;
    document.querySelector(selector)?.focus({preventScroll:true});
  });
  function presenceCard() {
    const p = D.presence; if (!p) return ""; const on = p.now && p.now.online; const ready = p.vehicles.filter((v) => !v.block); const v = p.vehicles.find((x) => x.vehicle_id === (on ? p.now.vehicle_id : pick.vehicle)) || ready[0] || p.vehicles[0];
    if (!v) return `<div class="dw-card"><strong>รับงานในพื้นที่</strong><div class="dw-h">ยังไม่มีรถในทะเบียน</div></div>`;
    if (on) return `<div class="dw-card" style="border-left:5px solid #1f7a3a;"><div style="display:flex; justify-content:space-between; gap:10px; align-items:center;"><div class="dw-big">เปิดรับงานอยู่</div><span class="dw-pill ${p.now.fresh ? "go" : "wait"}">${p.now.fresh ? "พร้อม" : "รอตำแหน่ง"}</span></div><div class="dw-h">${esc(v.license_plate)} · ${coverage(v)} · รับงานในระยะ ${p.now.radius_km} กม. · ส่งตำแหน่งล่าสุด ${esc(dt(p.now.located_at))}</div>${presMsg ? `<div style="color:#8a5a00; margin-top:6px;">${esc(presMsg)}</div>` : ""}<div class="dw-h" style="margin-top:6px;">เปิดหน้านี้ค้างไว้ระหว่างรองาน ถ้าไม่มีตำแหน่งใหม่นานเกินไประบบปิดรับงานให้${p.jobs_open ? "" : " · ตอนนี้ยังไม่เปิดให้ลูกค้าเรียกรถในพื้นที่ จึงยังไม่มีงานเข้ามา"}</div><button class="dw-act warn" data-offline>ปิดรับงาน</button></div>`;
    const km = pick.radius || (p.now && p.now.radius_km) || p.radius_options[0];
    return `<div class="dw-card"><div class="dw-big">รับงานในพื้นที่</div>${presMsg ? `<div role="alert" style="color:#b42318; font-weight:600; margin-top:6px;">${esc(presMsg)}</div>` : ""}
      ${p.vehicles.length > 1 ? `<label for="pv">รถที่ใช้</label><select id="pv">${p.vehicles.map((x) => `<option value="${x.vehicle_id}"${x === v ? " selected" : ""}>${esc(x.license_plate)} ${esc(CLS[x.wheel_class] || "")}${x.block ? " (ยังไม่พร้อม)" : ""}</option>`).join("")}</select>` : `<div style="margin-top:4px;">${esc(v.license_plate)} ${esc(CLS[v.wheel_class] || "")}</div>`}
      ${v.block ? `<div style="margin-top:8px; color:#8a5a00;">ยังเปิดรับงานไม่ได้: ${esc(WHY[v.block] || v.block)}</div>` : `${coverage(v)}<label for="pr">รับงานไกลจากท่านไม่เกิน</label><select id="pr">${p.radius_options.map((k) => `<option value="${k}"${k === km ? " selected" : ""}>${k} กม.</option>`).join("")}</select>
      <label style="display:flex; gap:9px; align-items:flex-start; margin-top:12px;"><input type="checkbox" id="pc"${pick.ok ? " checked" : ""} style="width:18px; height:18px; flex:none; margin:2px 0 0;"><span>ยินยอมให้ใช้ตำแหน่งระหว่างเปิดรับงาน ปิดเมื่อใดระบบลบตำแหน่งทันที</span></label><button class="dw-act" data-online>เปิดรับงาน</button>`}</div>`;
  }
  const locate = () => new Promise((ok, no) => { if (!navigator.geolocation) { no(new Error("gps")); return; } navigator.geolocation.getCurrentPosition((x) => ok({ lat: x.coords.latitude, lng: x.coords.longitude, accuracy_m: Math.round(x.coords.accuracy || 0) }), () => no(new Error("gps")), { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 }); });
  // ---------------------------------------------------------------- งานในพื้นที่
  const left = (o) => Math.max(0, Math.round(o.seconds_left - (Date.now() - gotAt) / 1000));
  const area = (p, t) => `<a href="https://www.google.com/maps?q=${p.lat},${p.lng}" target="_blank" rel="noopener">${t} ${esc(p.district || "")} ${esc(p.province)}</a>`;
  const extra = (o) => (o.extra_km == null ? "" : ` · ${o.extra_km ? `อ้อมเพิ่ม ${num(o.extra_km)} กม.` : "ผ่านทางพอดี ไม่ต้องอ้อม"}`);
  function orderCard() {
    const l = D.local && D.local.order; if (!l) return "";
    return `<div class="dw-card"><strong>ลำดับแวะของเที่ยวนี้</strong><ol style="margin:8px 0 0; padding-left:22px;">${l.map((x) => `<li style="margin-bottom:8px;"><strong>${x.kind === "pickup" ? "รับของ" : "ส่งของ"}</strong> ${esc(x.address)} จ.${esc(x.province)} <a href="${esc(nav(x))}" target="_blank" rel="noopener noreferrer">นำทาง</a><div class="dw-h">${esc(x.job_no)}</div></li>`).join("")}</ol></div>`;
  }
  function routeCard() {
    const r = D.local && D.local.route; const on = D.presence && D.presence.now && D.presence.now.online; if (!r || !on) return "";
    if (r.active) return `<div class="dw-card"><strong>กำลังไป ${esc(r.active.label)}</strong><div class="dw-h">เห็นเฉพาะงานตามทาง อ้อมไม่เกิน ${num(r.active.max_detour_km)} กม.${r.active.arrive_by ? ` ต้องถึงภายใน ${esc(dt(r.active.arrive_by))}` : ""} · รับพร้อมกันได้ ${num(r.max_jobs)} งาน</div><button class="dw-act sub" data-rend>เลิกใช้เส้นทาง รับงานทุกทิศ</button></div>`;
    return `<div class="dw-card"><strong>กำลังจะไปไหนอยู่แล้วหรือเปล่า</strong><div class="dw-h">บอกปลายทาง ระบบจะหางานที่ผ่านทางให้ ไม่ต้องวิ่งรถเปล่า</div><button class="dw-act sub" data-rnew>บอกเส้นทาง</button></div>`;
  }
  let rmap = null; let rpt = null; let rpin = null;
  function routeForm() {
    const r = D.local.route; const jobs = works().filter((w) => w.local && w.tracking && w.stops[w.stops.length - 1].lat != null); form = { kind: "route" }; rpt = null; rpin = null; rmap = null;
    el.innerHTML = `<form class="dw-card" id="f"><div class="dw-big">จะไปไหน</div>${jobs.length || r.recent.length ? `<div class="dw-row">${jobs.map((w) => { const s = w.stops[w.stops.length - 1]; return `<button type="button" class="dw-btn" data-rset="${s.lat},${s.lng}" data-name="จุดส่ง ${esc(w.ref_no)}">จุดส่งงาน ${esc(w.ref_no)}</button>`; }).join("")}${r.recent.map((x) => `<button type="button" class="dw-btn" data-rset="${x.lat},${x.lng}" data-name="${esc(x.label)}">${esc(x.label)}</button>`).join("")}</div>` : ""}
      <label for="rl">ชื่อปลายทาง</label><input id="rl" name="label" maxlength="80" required placeholder="เช่น บ้าน หรือ ตลาดเมืองใหม่"><div id="rmap" style="height:230px; border-radius:10px; border:1px solid #d1d5db; margin-top:10px; isolation:isolate; display:flex; align-items:center; justify-content:center;" class="dw-h">กำลังโหลดแผนที่…</div><label for="rp">แตะแผนที่ หรือวางพิกัดจาก Google Maps</label><input id="rp" name="pt" required autocomplete="off" placeholder="7.55940, 99.61140">
      <label for="rk">ยอมอ้อมได้ไม่เกิน</label><select id="rk" name="km">${[3, 5, 10, 20].map((k) => `<option value="${k}"${k === 5 ? " selected" : ""}>${k} กม.</option>`).join("")}</select><label for="rb">ต้องถึงภายใน (ไม่บังคับ)</label><input id="rb" name="by" type="time"><div role="alert" id="rerr" style="color:#b42318; font-weight:600; margin-top:8px;"></div>
      <button class="dw-act">เริ่มหางานตามทาง</button><button type="button" class="dw-act sub" data-cancel>ยกเลิก</button></form>`; window.scrollTo(0, 0); drawMap();
  }
  async function drawMap() {
    const h = document.getElementById("rmap");
    try {
      if (!window.L) await new Promise((ok, no) => { const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; document.head.appendChild(css); const s = document.createElement("script"); s.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
      if (!h.isConnected) return; h.textContent = ""; h.style.display = "block"; rmap = window.L.map(h).setView([13.2, 100.9], 6); window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(rmap); rmap.on("click", (e) => setRoute(e.latlng.lat, e.latlng.lng)); locate().then((p) => { if (rmap && !rpt) rmap.setView([p.lat, p.lng], 12); }).catch(() => {});
    } catch (e) { h.textContent = "โหลดแผนที่ไม่ได้ วางพิกัดแทนได้"; h.style.height = "50px"; }
  }
  function setRoute(lat, lng) { rpt = { lat, lng }; document.getElementById("rp").value = `${lat.toFixed(5)}, ${lng.toFixed(5)}`; if (rmap) { if (rpin) rpin.setLatLng([lat, lng]); else rpin = window.L.marker([lat, lng]).addTo(rmap); rmap.setView([lat, lng], Math.max(12, rmap.getZoom())); } }
  async function saveRoute(f) {
    const v = Object.fromEntries(new FormData(f)); const [a, b] = v.pt.split(",").map((x) => Number(x.trim())); const err = (m) => { document.getElementById("rerr").textContent = m; }; if (!(a > 5 && a < 21 && b > 97 && b < 106)) { err("พิกัดไม่ถูกต้อง ใช้แบบ ละติจูด, ลองจิจูด"); return; }
    let by = null; if (v.by) { const day = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10); by = new Date(`${day}T${v.by}:00+07:00`); if (by < new Date()) by = new Date(by.getTime() + 864e5); }
    const go = f.querySelector("button.dw-act:not(.sub)"); go.disabled = true; try { await call("PUT", "/local/route", { label: v.label, lat: a, lng: b, max_detour_km: Number(v.km), arrive_by: by }); form = null; await load(true); toast("เริ่มหางานตามทางแล้ว"); } catch (e) { go.disabled = false; err(ERR[e.message] || (e.status ? "บันทึกไม่ได้ ตรวจข้อมูลอีกครั้ง" : "ไม่มีสัญญาณ ลองใหม่")); }
  }
  const deliveryPromise=o=>o?.delivery_window?`<div style="margin:8px 0;padding:10px;background:#e9f6ec;color:#14532d;border-radius:10px"><strong>ส่งรวมเที่ยว · ต้องส่งถึง ${esc(dt(o.delivery_window.from))} – ${esc(dt(o.delivery_window.to))} น.</strong> (เวลาไทย)</div>`:o?.delivery_mode==="urgent"?"<b>ส่งด่วน · ห้ามรวมเที่ยว</b>":"";
  const jobFacts = (o) => `${deliveryPromise(o)}<div style="margin-top:8px;">${esc(o.cargo)}</div><div class="dw-h">${num(o.weight_kg)} กก.${o.pieces ? ` · ${num(o.pieces)} ชิ้น` : ""}${o.longest_cm ? ` · ยาว ${num(o.longest_cm)} ซม.` : ""}${o.drops > 1 ? ` · ส่ง ${num(o.drops)} จุด` : ""}${o.help_load ? " · ต้องช่วยยก" : ""}${o.temp_min_c != null ? ` · คุมอุณหภูมิ ${o.temp_min_c}–${o.temp_max_c}°C` : ""}</div>${o.requirements ? `<div class="dw-h">${esc(o.requirements)}</div>` : ""}
    <div style="margin-top:6px;">${area(o.origin, "บริเวณที่รับ")} → ${area(o.destination, "บริเวณที่ส่ง")}</div><div class="dw-h">${o.payment_method === "cash" ? `เก็บเงินสด ${num(o.price)} บาทจาก${o.payer === "receiver" ? "ผู้รับ" : "ผู้ส่ง"}` : "ลูกค้าโอนให้หลังส่ง"} · ค่าธรรมเนียม AgroLink ${num(o.fee_amount)} บาท (${num(o.fee_percent)}%)${o.wait_per_15 ? ` · รอเกิน ${o.wait_free_min} นาที ได้ ${num(o.wait_per_15)} บาทต่อ 15 นาที` : ""}</div>`;
  function localCards() {
    const L = D.local; if (!L) return ""; const live = L.offers.filter((o) => left(o) > 0); const on = D.presence && D.presence.now && D.presence.now.online;
    return `${live.map((o) => `<div class="dw-card dw-offer" data-offer="${o.offer_id}"><div style="display:flex; justify-content:space-between; gap:10px;"><strong>${o.joins ? "งานเพิ่มในเที่ยวนี้" : o.kind === "now" ? "งานใหม่ รับทันที" : `งานจอง ${esc(dt(o.pickup_at))}`}</strong><span class="dw-cd" data-cd="${o.offer_id}">เหลือ ${left(o)} วิ</span></div>
        <div class="dw-money">${num(o.net)} บาท</div><div class="dw-h">ท่านได้หลังหักค่าธรรมเนียม จากค่าขนส่ง ${num(o.price)} บาท</div><div class="dw-grid" style="grid-template-columns:1fr 1fr;"><div><strong>${num(o.pickup_km)} กม.</strong><span class="dw-h">ไปรับ ประมาณ ${num(o.eta_min)} นาที</span></div><div><strong>${num(o.trip_km)} กม.</strong><span class="dw-h">ระยะส่ง ประมาณ ${num(o.trip_min)} นาที</span></div></div>${o.extra_km == null ? "" : `<div style="margin-top:8px; font-weight:700; color:#14532d;">${o.extra_km ? `อ้อมจากเส้นทางเดิมเพิ่ม ${num(o.extra_km)} กม.` : "ผ่านทางพอดี ไม่ต้องอ้อม"}</div>`}${jobFacts(o)}
        <button class="dw-act" data-take="${o.offer_id}">${o.delivery_window?"รับงานและยืนยันช่วงส่ง":"รับงานนี้"}</button><button class="dw-act sub" data-no="${o.offer_id}">ไม่รับ</button></div>`).join("")}
      ${on && L.upcoming.length ? `<details class="dw-card" data-up${upOpen ? " open" : ""}><summary style="cursor:pointer; font-weight:700;">งานจองล่วงหน้าใกล้ท่าน ${L.upcoming.length} งาน</summary>${L.upcoming.map((o) => `<div class="dw-stop"><div style="display:flex; justify-content:space-between; gap:10px;"><strong>${esc(dt(o.pickup_at))}</strong><strong style="white-space:nowrap;">ได้ ${num(o.net)} บาท</strong></div><div class="dw-h">ห่างท่าน ${num(o.pickup_km)} กม. · ระยะส่ง ${num(o.trip_km)} กม.${extra(o)}</div>${jobFacts(o)}<button class="dw-act${ask === o.job_id ? "" : " sub"}" data-book="${o.job_id}">${ask === o.job_id ? "แตะอีกครั้งเพื่อยืนยันรับงาน" : o.delivery_window?"รับงานและยืนยันช่วงส่ง":"รับงานนี้"}</button></div>`).join("")}</details>` : ""}`;
  }
  function incomeCard() {
    const L = D.local; if (!L) return ""; const e = L.income; const on = D.presence && D.presence.now && D.presence.now.online;
    return `${on || e.month_jobs ? `<div class="dw-card"><strong>รายได้จากงานในพื้นที่</strong><div class="dw-grid"><div><strong>${num(e.today_net)}</strong><span class="dw-h">วันนี้ ${num(e.today_jobs)} งาน</span></div><div><strong>${num(e.month_net)}</strong><span class="dw-h">เดือนนี้ ${num(e.month_jobs)} งาน</span></div><div><strong>${num(e.month_fee)}</strong><span class="dw-h">ค่าธรรมเนียมเดือนนี้</span></div></div></div>` : ""}`;
  }
  /** ข้อเสนอใหม่: สั่นและส่งเสียงสั้น */
  function alertNew() {
    const now = ((D.local && D.local.offers) || []).map((o) => o.offer_id); const fresh = now.some((k) => !seen.has(k)); seen = new Set(now); if (!fresh) return; if (navigator.vibrate) navigator.vibrate([300, 120, 300]); document.title = "🔔 มีงานใหม่ — AgroLink"; setTimeout(() => { document.title = "AgroLink — งานของคนขับ"; }, 20000);
    try { const A = window.AudioContext || window.webkitAudioContext; const a = new A(); [0, 0.25].forEach((t) => { const o = a.createOscillator(); const g = a.createGain(); o.frequency.value = 880; g.gain.value = 0.15; o.connect(g); g.connect(a.destination); o.start(a.currentTime + t); o.stop(a.currentTime + t + 0.15); }); setTimeout(() => a.close(), 1500); } catch (e) { /* เครื่องไม่ให้เล่นเสียง */ }
  }
  function armFast() {
    const on = D && D.presence && D.presence.jobs_open && D.presence.now && D.presence.now.online; if (!on) { clearInterval(fastTimer); fastTimer = null; return; } if (fastTimer) return; let n = 0;
    fastTimer = setInterval(() => { n += 1; if (D.local) D.local.offers.forEach((o) => { const s = el.querySelector(`[data-cd="${o.offer_id}"]`); if (!s) return; const k = left(o); if (k > 0) s.textContent = `เหลือ ${k} วิ`; else { s.closest(".dw-card").remove(); n = 8; } }); if (n >= 8) { n = 0; if (!dead && navigator.onLine && !document.hidden && !form) load(true); } }, 1000);
  }
  async function answer(b, path, ok) { b.disabled = true; try { const r = await call("POST", path, {}); ask = ""; if (r.job_id) openId = r.job_id; toast(ok); } catch (e) { toast(ERR[e.message] || (e.status ? "ทำรายการไม่สำเร็จ" : "ไม่มีสัญญาณ ลองใหม่"), true); } await load(true); }
  function armPresence() {
    armFast();
    const on = D && D.presence && D.presence.now && D.presence.now.online; if (!on) { clearInterval(onlineTimer); onlineTimer = null; return; } if (onlineTimer) return;
    onlineTimer = setInterval(async () => {
      if (dead || !navigator.onLine) return; let p; try { p = await locate(); } catch (e) { presMsg = "ไม่ได้รับตำแหน่ง เปิด GPS ของเครื่อง"; if (!form) render(); return; }
      try { const r = await call("POST", "/presence/ping", p); presMsg = r.online ? "" : `ระบบปิดรับงานแล้ว${r.reason ? `: ${WHY[r.reason] || r.reason}` : ""}`; await load(true); } catch (e) { /* รอบหน้าลองใหม่ */ }
    }, 60000);
  }
  async function online(b) {
    const v = D.presence.vehicles.find((x) => x.vehicle_id === ((document.getElementById("pv") || {}).value || pick.vehicle)) || D.presence.vehicles.find((x) => !x.block); pick = { vehicle: v.vehicle_id, radius: Number(document.getElementById("pr").value), ok: document.getElementById("pc").checked };
    const pickup_districts=[...(areaDraft.get(v.vehicle_id)?.codes||[])];
    if(!pickup_districts.length){presMsg="เลือกจังหวัดและอำเภอที่รับของก่อน";render();return;}
    if (!pick.ok) { presMsg = "ติ๊กยินยอมให้ใช้ตำแหน่งก่อน"; render(); return; } b.disabled = true; b.textContent = "กำลังหาตำแหน่ง…"; let p;
    try { p = await locate(); } catch (e) { presMsg = "หาตำแหน่งไม่ได้ เปิด GPS และอนุญาตให้เว็บนี้ใช้ตำแหน่ง"; render(); return; }
    try { const r = await call("PUT", "/presence", { online: true, pickup_districts, vehicle_id: pick.vehicle, radius_km: pick.radius, consent: true, ...p }); D.presence = r.presence; presMsg = ""; toast("เปิดรับงานแล้ว"); } catch (e) { presMsg = e.message === "vehicle_in_use" ? "รถคันนี้มีคนขับอีกคนเปิดรับงานอยู่" : e.message === "not_ready" ? "รถหรือคนขับยังไม่พร้อม" : e.status ? "เปิดรับงานไม่สำเร็จ ลองใหม่อีกครั้ง" : "เชื่อมต่อไม่ได้ ลองใหม่เมื่อมีสัญญาณ"; await load(true); }
    render();
  }
  function render() {
    if (dead || !D) return; armPresence(); const l = works(); const live = l.filter((w) => w.tracking && !["delivered", "arrived", "completed"].includes(w.status));
    if (!openId && l[0]) openId = l[0].id;
    el.innerHTML = `${D.driver ? `<div style="margin:2px 4px 10px;"><strong>${esc(D.driver.full_name)}</strong> <span class="dw-h">${esc(D.driver.org_name)}</span></div>` : ""}${presenceCard()}${localCards()}${orderCard()}${routeCard()}
      ${FAILED.map((f, i) => `<div class="dw-card" style="border-left:4px solid #b42318;">❗ ${esc(f.text)} <span class="dw-h">${esc(dt(f.at))}</span><button class="dw-btn" data-ack="${i}" style="margin-top:8px;">รับทราบ</button></div>`).join("")}
      ${live.length ? `<div class="dw-card" style="display:flex; gap:10px; align-items:center;"><div style="flex:1;"><strong>แชร์ตำแหน่งรถ</strong><div class="dw-h" id="gps">${esc(gps || "ผู้ว่าจ้างเห็นรถบนแผนที่ระหว่างขนส่ง · เปิดหน้านี้ค้างไว้ระหว่างขับ")}</div></div><button class="dw-btn" data-gps>${watchId === null ? "เริ่มแชร์" : "หยุด"}</button></div>` : ""}
      ${l.map(card).join("") || '<div class="dw-card">ยังไม่มีงาน — งานใหม่ขึ้นที่นี่เองเมื่อบริษัทจัดรถให้ท่าน</div>'}${incomeCard()}<div class="dw-h" style="text-align:center;">อัปเดต ${esc(dt(D.now))}</div>`;
  }
  const numIn = (n, l, v = "") => `<div><label>${l}</label><input name="${n}" type="number" min="0" step="0.001" inputmode="decimal" value="${esc(v)}"></div>`;
  function showForm() {
    const w = works().find((x) => x.id === form.w); if (!w) { form = null; render(); return; } const s = form.s && w.stops.find((x) => x.stop_id === form.s); const k = form.kind; const inc = k === "incident"; const deliver = k === "delivery"; const out = deliver && needSign(w, "export") && (!s || !w.multi || s.seq === w.stops[w.stops.length - 1].seq);
    if (k === "border") { el.innerHTML = `<form class="dw-card" id="f"><div class="dw-big">รับสินค้าที่ด่าน</div><div class="dw-h">${esc(w.ref_no)}</div>${borderBlock(w, true)}<button class="dw-act">ตรวจครบแล้ว — รับสินค้า</button><button type="button" class="dw-act sub" data-cancel>ยกเลิก</button></form>`; files = []; sign = null; window.scrollTo(0, 0); armPads(); return; }
    if (["hook", "drop"].includes(k)) {
      const r = w.rig; const seal = r.container && !r.returning; el.innerHTML = `<form class="dw-card" id="f"><div class="dw-big">${k === "drop" ? "ฝากหาง/ตู้ที่ลาน" : "รับชุดรถ"}</div><div class="dw-h">${esc(w.ref_no)} · หัวลาก ${esc(w.plate || "")}${k === "drop" && r.drop ? ` · ${esc(r.drop.name)}` : ""}</div><div style="margin-top:8px;">อ่านเลขจากของจริงแล้วกรอก ระบบเทียบกับใบงานให้</div>
        <label>ทะเบียนหาง</label><input name="trailer" required maxlength="40" autocomplete="off">${r.container ? '<label>เลขตู้</label><input name="container" required maxlength="20" autocomplete="off" autocapitalize="characters" placeholder="ABCU1234567">' : ""}${seal ? '<label>เลขซีล</label><input name="seal_no" required maxlength="60" autocomplete="off">' : ""}${r.reefer && !r.returning ? '<label>🌡 อุณหภูมิในตู้ (°C)</label><input name="temp_c" type="number" step="0.1" inputmode="decimal" required>' : ""}
        ${k === "drop" ? `<label>ช่องจอด (ถ้าทราบ)</label><input name="slot" maxlength="20" value="${esc((r.drop && r.drop.slot) || "")}"><label>สภาพหาง/ตู้</label><input name="condition" maxlength="300" placeholder="เช่น ปกติ ไม่มีรอย"><label>รูปหาง ตู้ และซีล</label><label class="dw-act sub" style="text-align:center; margin:0;">📷 ถ่ายรูป<input type="file" accept="image/*" capture="environment" multiple id="pic" style="display:none;"></label><div class="dw-pics" id="pics"></div>` : ""}
        ${k === "hook" && needSign(w, "import") ? borderBlock(w, false) : ""}
        <div role="alert" id="wrong" style="color:#b42318; font-weight:600; margin-top:8px;"></div><button class="dw-act">${k === "drop" ? "ขอให้ลานยืนยัน" : "ตรงแล้ว — รับขึ้นรถ"}</button><button type="button" class="dw-act sub" data-cancel>ยกเลิก</button></form>`;
      files = []; sign = null; window.scrollTo(0, 0); armPads(); return;
    }
    if (k === "extra") {
      const L = w.local; el.innerHTML = `<form class="dw-card" id="f"><div class="dw-big">ขอค่าใช้จ่ายเพิ่ม</div><div class="dw-h">${esc(w.ref_no)} · ลูกค้าต้องอนุมัติก่อนจึงเก็บได้</div><label for="xc">เรื่อง</label><select name="code" id="xc">${L.wait_per_15 ? '<option value="waiting">รอนานเกินเวลาฟรี</option>' : ""}<option value="toll">ค่าทางด่วน</option><option value="other">อื่น ๆ</option></select>
        <div id="xw" style="${L.wait_per_15 ? "" : "display:none;"}"><label for="xm">รอทั้งหมดกี่นาที</label><input id="xm" name="minutes" type="number" min="1" inputmode="numeric"><div class="dw-h">ฟรี ${L.wait_free_min} นาทีแรก จากนั้น ${num(L.wait_per_15)} บาทต่อ 15 นาที</div></div><div id="xa" style="${L.wait_per_15 ? "display:none;" : ""}"><label for="xn">จำนวนเงิน (บาท)</label><input id="xn" name="amount" type="number" min="1" step="0.01" inputmode="decimal"></div><label for="xd">รายละเอียด</label><input id="xd" name="detail" maxlength="300">
        <label>รูปหลักฐาน เช่น ใบเสร็จ หรือจุดที่รอ</label><label class="dw-act sub" style="text-align:center; margin:0;">📷 ถ่ายรูป<input type="file" accept="image/*" capture="environment" multiple id="pic" style="display:none;"></label><div class="dw-pics" id="pics"></div><button class="dw-act">ส่งให้ลูกค้าอนุมัติ</button><button type="button" class="dw-act sub" data-cancel>ยกเลิก</button></form>`;
      files = []; sign = null; window.scrollTo(0, 0); return;
    }
    if (k === "cold") {
      el.innerHTML = `<form class="dw-card" id="f"><div class="dw-big">วัดอุณหภูมิก่อนรับ</div><div class="dw-h">${esc(w.ref_no)}</div>${tempIn(w)}<div class="dw-h" style="margin-top:10px;">ร้อนเกินกว่านี้ อย่ารับขึ้นรถ ให้ร้านเปลี่ยนของหรือเติมความเย็นก่อน</div><button class="dw-act">บันทึก + รับขึ้นรถ</button><button type="button" class="dw-act sub" data-cancel>ยกเลิก</button></form>`;
      files = []; sign = null; window.scrollTo(0, 0); document.getElementById("tempv").focus(); return;
    }
    if (["load", "short"].includes(k)) {
      el.innerHTML = `<form class="dw-card" id="f"><div class="dw-big">รับของขึ้นรถ</div><div class="dw-h">${esc(w.ref_no)} · จุดที่ ${s.seq} ${esc(s.name || "")}</div>${lotInputs(s, true)}${k === "short" ? tempIn(w) : ""}<button class="dw-act">บันทึก + รับสินค้าแล้ว</button><button type="button" class="dw-act sub" data-cancel>ยกเลิก</button></form>`;
      files = []; sign = null; window.scrollTo(0, 0); return;
    }
    el.innerHTML = `<form class="dw-card" id="f"><div class="dw-big">${inc ? "แจ้งเหตุขัดข้อง" : k === "failed" ? "ส่งไม่ได้ที่จุดนี้" : `หลักฐาน${STAGE[k]}`}</div><div class="dw-h">${esc(w.ref_no)}${s ? ` · จุดที่ ${s.seq} ${esc(s.name)}` : ""}</div>
      ${inc ? `<label>เกิดอะไรขึ้น</label><select name="code" required><option value="">— เลือก —</option>${Object.entries(D.incident_codes).map(([c, t]) => `<option value="${c}">${esc(t)}</option>`).join("")}</select><label>รายละเอียด</label><textarea name="detail" rows="3" maxlength="1000" placeholder="เช่น ยางแตก กม. 84 รอช่าง 1 ชั่วโมง"></textarea>` : ""}
      ${k === "failed" ? '<label>เหตุผล</label><textarea name="note" rows="3" maxlength="500" required placeholder="เช่น ร้านปิด โทรไม่ติด"></textarea>' : ""}
      ${deliver && w.local ? '<label for="pinv">รหัสรับของ 4 หลัก ขอจากผู้รับ</label><input id="pinv" name="pin" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" autocomplete="off" style="font-size:26px; letter-spacing:10px; text-align:center;"><div class="dw-h" style="margin-top:6px;">ผู้รับไม่มีรหัส ให้ถ่ายรูปหรือลงลายเซ็นด้านล่างแทน</div>' : ""}
      ${k !== "failed" ? `<label>${inc ? "รูปถ่าย (ไม่บังคับ)" : "รูปสินค้า/ใบส่งของ"}</label><label class="dw-act sub" style="text-align:center; margin:0;">📷 ถ่ายรูป<input type="file" accept="image/*" capture="environment" multiple id="pic" style="display:none;"></label><div class="dw-pics" id="pics"></div>` : ""}
      ${!inc && k !== "failed" ? `<label>${k === "pickup" ? "ชื่อผู้ส่งมอบ" : k === "handover" ? "ชื่อคนขับรถใหม่" : "ชื่อผู้รับสินค้า"}</label><input name="person_name" maxlength="120" ${s ? "required" : ""}>
        ${deliver && s && s.lots ? `<details style="margin-top:10px;" open><summary>จำนวนที่ส่งจริง</summary>${lotInputs(s, false)}</details>${w.local ? "" : '<details style="margin-top:10px;"><summary>เลขซีล (ถ้ามีการเปิดตู้)</summary><div class="dw-row"><div><label>ซีลเดิม</label><input name="seal_open" maxlength="60"></div><div><label>ซีลใหม่</label><input name="seal_close" maxlength="60"></div></div></details>'}` : deliver ? `<details style="margin-top:10px;" ${s ? "open" : ""}><summary>จำนวนไม่ครบ/เสียหาย</summary><div class="dw-row">${numIn("qty_good", "รับดี", s ? s.quantity : "")}${numIn("qty_damaged", "เสียหาย")}${numIn("qty_rejected", "ปฏิเสธรับ")}${numIn("qty_missing", "ขาด")}</div></details>` : ""}
        ${w.cold && deliver ? tempIn(w) : w.reefer ? '<label>🌡 อุณหภูมิในตู้ (°C)</label><input name="temp_c" type="number" step="0.1" inputmode="decimal">' : ""}<label>หมายเหตุ</label><input name="note" maxlength="300">
        ${out ? borderBlock(w, true) : `<label>ลายเซ็น${k === "pickup" ? "ผู้ส่งมอบ" : "ผู้รับ"}</label><canvas class="dw-sign" id="sign" aria-label="ช่องลงลายเซ็น"></canvas><button type="button" class="dw-btn" id="clr" style="margin-top:6px;">ล้างลายเซ็น</button>`}` : ""}
      <button class="dw-act">${inc ? "ส่งแจ้งเหตุ" : deliver ? (w.kind === "procurement_trip" ? "บันทึก + ถึงปลายทาง" : "บันทึก + ส่งถึงแล้ว") : "บันทึก"}</button>${deliver && !D.require_delivery_proof && !w.local && !s && !out ? '<button type="button" class="dw-act sub" data-skip>แจ้งส่งถึงโดยไม่แนบหลักฐาน</button>' : ""}<button type="button" class="dw-act sub" data-cancel>ยกเลิก</button></form>`;
    files = []; sign = null; window.scrollTo(0, 0); const c = document.getElementById("sign"); if (c) signature(c); armPads();
  }
  function signature(c, clr = document.getElementById("clr"), set = (x) => { sign = x; }) {
    const r = c.getBoundingClientRect(); c.width = Math.round(r.width * 2); c.height = Math.round(r.height * 2); const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.lineWidth = 5; g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = "#111"; let on = false;
    const at = (e) => { const b = c.getBoundingClientRect(); return [(e.clientX - b.left) * 2, (e.clientY - b.top) * 2]; };
    c.onpointerdown = (e) => { on = true; c.setPointerCapture(e.pointerId); g.beginPath(); g.moveTo(...at(e)); }; c.onpointermove = (e) => { if (on) { g.lineTo(...at(e)); g.stroke(); set(c); } }; c.onpointerup = c.onpointercancel = () => { on = false; };
    clr.onclick = () => { g.fillRect(0, 0, c.width, c.height); set(null); };
  }
  /** ย่อรูปให้ด้านยาวไม่เกิน 1280 พิกเซล */
  async function shrink(file) {
    const url = URL.createObjectURL(file);
    try { const i = await new Promise((ok, no) => { const x = new Image(); x.onload = () => ok(x); x.onerror = no; x.src = url; }); const k = Math.min(1, 1280 / Math.max(i.naturalWidth, i.naturalHeight)); const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(i.naturalWidth * k)); c.height = Math.max(1, Math.round(i.naturalHeight * k)); c.getContext("2d").drawImage(i, 0, 0, c.width, c.height); return c.toDataURL("image/jpeg", 0.72); } finally { URL.revokeObjectURL(url); }
  }
  const here = () => new Promise((ok) => { if (!navigator.geolocation) { ok({}); return; } const t = setTimeout(() => ok({}), 4000); navigator.geolocation.getCurrentPosition((p) => { clearTimeout(t); ok({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: Math.round(p.coords.accuracy || 0) }); }, () => { clearTimeout(t); ok({}); }, { maximumAge: 60000, timeout: 3500 }); });
  async function finish(msg) { form = null; render(); status(); toast(navigator.onLine ? msg : "เก็บไว้ในเครื่องแล้ว — ส่งเองเมื่อมีสัญญาณ"); flush(); }
  async function submit(f, skip) {
    const w = works().find((x) => x.id === form.w); const v = Object.fromEntries(new FormData(f)); const k = form.kind; const s = form.s && w.stops.find((x) => x.stop_id === form.s); const pics = files.map((data) => ({ kind: "photo", data })); if (sign) pics.push({ kind: "signature", data: sign.toDataURL("image/png") });
    const hand = el.querySelector("[data-bsign]") ? handoverOf(v) : undefined; if (hand === null) { toast(ERR.both_signatures_required, true); return; }
    if (k === "border") { f.querySelectorAll("button").forEach((b) => { b.disabled = true; }); await add(w, "status", { status: "picked_up", handover: hand }); await finish("บันทึกแล้ว"); return; }
    if (k === "extra") {
      if (!pics.length) { toast(ERR.evidence_required, true); return; } const b = f.querySelector("button"); b.disabled = true;
      try { const r = await call("POST", `/local/jobs/${w.id}/extra`, { code: v.code, minutes: Number(v.minutes), amount: v.amount, detail: v.detail, files: pics }); form = null; await load(true); toast(`ส่งแล้ว ${num(r.amount)} บาท รอลูกค้าอนุมัติ`); } catch (e) { b.disabled = false; toast(ERR[e.message] || (e.status ? "ตรวจข้อมูลอีกครั้ง" : "ไม่มีสัญญาณ ลองใหม่"), true); } return;
    }
    if (w.cold && ["cold", "short"].includes(k) && Number(v.temp_c) > w.cold.hi) { toast(ERR.temp_too_warm, true); return; }
    if (k === "cold") { f.querySelectorAll("button").forEach((b) => { b.disabled = true; }); await add(w, "status", { status: "picked_up", temp_c: v.temp_c }); await finish("บันทึกแล้ว"); return; }
    const pin = k === "delivery" && w.local ? String(v.pin || "").trim() : ""; if (pin && !/^\d{4}$/.test(pin)) { toast("รหัสรับของมี 4 หลัก", true); return; }
    if (k === "delivery" && w.local && !pin && !pics.length) { toast(ERR.pin_or_photo_required, true); return; }
    if (["pickup", "delivery", "handover"].includes(k) && !skip && !pics.length && !hand && !pin) { toast(ERR.photo_or_signature_required, true); return; }
    if (["hook", "drop"].includes(k)) {
      const bad = rigWrong(w.rig, v); if (bad && !form.sure) { form.sure = true; document.getElementById("wrong").textContent = `${bad} — ตรวจอีกครั้ง ถ้าของจริงเป็นเลขนี้ กดปุ่มอีกครั้งเพื่อแจ้งว่าเลขไม่ตรง (งานจะหยุดรอบริษัท)`; return; }
      if (k === "drop" && !pics.length) { toast("ถ่ายรูปหาง ตู้ และซีลก่อน", true); return; }
      f.querySelectorAll("button").forEach((b) => { b.disabled = true; });
      if (k === "drop") { await add(w, "drop", { ...v, tractor: w.plate, files: pics }); await finish("ส่งคำขอแล้ว — รอเจ้าหน้าที่ลานยืนยันก่อนปลดหัว"); } else { await add(w, "status", { status: "picked_up", rig: { ...v, tractor: w.plate }, handover: hand, ...(bad ? { mismatch: true } : {}) }); await finish(bad ? "แจ้งเลขไม่ตรงแล้ว" : "บันทึกแล้ว"); } return;
    }
    if (k === "incident" && v.code === "other" && v.detail.trim().length < 3) { toast(ERR.detail_required, true); return; }
    let real = null; if (s && s.lots && ["load", "short", "delivery"].includes(k)) { real = readLots(s, v, k !== "delivery"); if (real.error) { toast(real.error, true); return; } }
    f.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    if (k === "load") { await add(w, "status", { status: "loaded", stop_id: s.stop_id, lots: real.lots }); await finish("บันทึกแล้ว"); return; }
    if (k === "short") { await add(w, "status", { status: "picked_up", lots: real.lots, temp_c: v.temp_c }); await finish("บันทึกแล้ว"); return; }
    const pt = skip ? {} : await here();
    if (k === "incident") { await add(w, "incident", { code: v.code, detail: v.detail, files: pics, ...pt }); await finish("แจ้งเหตุแล้ว — ผู้ว่าจ้างและบริษัทขนส่งได้รับข้อความ"); return; }
    if (k === "failed") { await add(w, "status", { status: "failed", stop_id: form.s, note: v.note }); await finish("บันทึกแล้ว"); return; }
    if (hand && !pics.length) pics.push({ kind: "signature", data: hand.sign_to });
    if (!skip && !(pin && !pics.length)) await add(w, "proof", { stage: k, stop_id: k === "delivery" && s ? s.stop_id : undefined, person_name: v.person_name, qty_good: v.qty_good, qty_damaged: v.qty_damaged, qty_rejected: v.qty_rejected, qty_missing: v.qty_missing, note: [v.temp_c ? `อุณหภูมิ ${v.temp_c}°C` : "", v.note].filter(Boolean).join(" · "), files: pics, ...pt });
    if (k === "delivery") {
      const bad = ["qty_damaged", "qty_rejected", "qty_missing"].reduce((a, x) => a + Number(v[x] || 0), 0);
      if (real) await add(w, "status", { status: "delivered", stop_id: s.stop_id, received_by: v.person_name, lots: real.lots, note: v.note, temp_c: v.temp_c, seal_open: v.seal_open, seal_close: v.seal_close, handover: hand, pin: pin || undefined });
      else if (s) await add(w, "status", { status: "delivered", stop_id: s.stop_id, received_by: v.person_name, delivered_qty: v.qty_good === "" ? Math.max(0, s.quantity - bad) : Math.min(s.quantity, Number(v.qty_good)), note: v.note });
      else await add(w, "status", { status: w.kind === "procurement_trip" ? "arrived" : "delivered", note: v.note, temp_c: v.temp_c, handover: hand, pin: pin || undefined });
    }
    await finish(k === "delivery" ? "บันทึกส่งถึงแล้ว — ขอบคุณครับ" : "บันทึกหลักฐานแล้ว");
  }

  // ---------------------------------------------------------------- ตำแหน่ง
  function setGps(t) { gps = t; const g = document.getElementById("gps"); if (g) g.textContent = t; }
  async function sendPoints() {
    if (!points.length || !D) return; const live = works().filter((w) => w.tracking && ["in_transit", "picked_up", "loading"].includes(w.status)); const to = live.length ? live : works().filter((w) => w.tracking && w.id === openId);
    if (!to.length) { stopGps(); setGps("หยุดแชร์แล้ว (ไม่มีงานที่กำลังทำ)"); return; }
    const p = points.splice(0, 200); for (const w of to) await add(w, "position", { points: p }); setGps(navigator.onLine ? `ส่งตำแหน่งล่าสุด ${new Date().toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}` : "ไม่มีสัญญาณ — เก็บเส้นทางไว้ส่งภายหลัง"); flush();
  }
  function startGps() {
    if (!navigator.geolocation) { setGps("มือถือนี้ไม่รองรับการแชร์ตำแหน่ง"); return; }
    watchId = navigator.geolocation.watchPosition((x) => { if (Date.now() - lastPt < 25000 || (x.coords.accuracy || 0) > 500) return; lastPt = Date.now(); points.push({ lat: x.coords.latitude, lng: x.coords.longitude, accuracy_m: Math.round(x.coords.accuracy || 0), speed_kmh: x.coords.speed >= 0 && x.coords.speed !== null ? Math.round(x.coords.speed * 36) / 10 : null, recorded_at: new Date(x.timestamp || Date.now()).toISOString() }); sendPoints(); },
      (e) => { setGps(e.code === 1 ? "ไม่ได้อนุญาตตำแหน่ง — เปิดสิทธิ์ให้เบราว์เซอร์ในการตั้งค่ามือถือ แล้วกดเริ่มแชร์อีกครั้ง" : "หาตำแหน่งไม่ได้ — ลองออกที่โล่ง"); if (e.code === 1) stopGps(); }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
    setGps("กำลังหาตำแหน่ง…"); if (navigator.wakeLock) navigator.wakeLock.request("screen").then((w) => { wake = w; }).catch(() => {}); if (!form) render();
  }
  function stopGps() { if (watchId !== null) navigator.geolocation.clearWatch(watchId); watchId = null; if (wake) { wake.release().catch(() => {}); wake = null; } if (D && !form && !dead) render(); }

  el.addEventListener("click", async (e) => {
    const o = e.target.closest("[data-open]"); const b = e.target.closest("button"); const d = b ? b.dataset : {};
    if (!b && o) { openId = openId === o.dataset.open ? "-" : o.dataset.open; render(); return; }
    if (d.online !== undefined) { online(b); return; } if (d.offline !== undefined) { b.disabled = true; try { D.presence = (await call("PUT", "/presence", { online: false })).presence; presMsg = ""; toast("ปิดรับงานแล้ว"); } catch (x) { presMsg = "ปิดไม่สำเร็จ ลองใหม่เมื่อมีสัญญาณ"; } render(); return; }
    if (d.take) { answer(b, `/local/offers/${d.take}/accept`, "รับงานแล้ว เห็นที่อยู่ด้านล่าง"); return; } if (d.no) { answer(b, `/local/offers/${d.no}/decline`, "ไม่รับงานนี้"); return; } if (d.book) { if (ask !== d.book) { ask = d.book; render(); return; } answer(b, `/local/jobs/${d.book}/take`, "รับงานจองแล้ว"); return; }
    if (d.rnew !== undefined) { routeForm(); return; } if (d.rend !== undefined) { b.disabled = true; try { await call("DELETE", "/local/route"); toast("รับงานทุกทิศแล้ว"); } catch (x) { toast("ไม่มีสัญญาณ ลองใหม่", true); } await load(true); return; } if (d.rset) { const [a, c] = d.rset.split(",").map(Number); document.getElementById("rl").value = d.name; setRoute(a, c); return; }
    if (d.reload !== undefined) load(); if (d.gps !== undefined) { if (watchId === null) startGps(); else { stopGps(); setGps("หยุดแชร์ตำแหน่งแล้ว"); } }
    if (d.ack) { FAILED.splice(Number(d.ack), 1); render(); }
    if (d.form) { form = { kind: d.form, w: d.w, s: d.s }; showForm(); } if (d.cancel !== undefined) { form = null; render(); } if (d.skip !== undefined) submit(b.form, true);
    // กันกดพลาด: แตะครั้งแรกเตรียม แตะอีกครั้งภายใน 4 วินาทียืนยัน
    if (d.go) {
      if (!d.arm) { const t = b.textContent; b.dataset.arm = "1"; b.textContent = "แตะอีกครั้งเพื่อยืนยัน"; b.style.background = "#b45309"; b.style.color = "#fff"; setTimeout(() => { if (b.isConnected) { delete b.dataset.arm; b.textContent = t; b.style.background = ""; b.style.color = ""; } }, 4000); return; }
      const w = works().find((x) => x.id === d.w); b.disabled = true; await add(w, "status", { status: d.go, stop_id: d.s || undefined }); if (d.go === "in_transit" && watchId === null) startGps(); await finish("บันทึกแล้ว");
    }
  });
  el.addEventListener("keydown", (e) => { const o = e.target.closest("[data-open]"); if (o && ["Enter", " "].includes(e.key)) { e.preventDefault(); o.click(); } });
  el.addEventListener("change", async (e) => { if (e.target.id === "xc") { const wt = e.target.value === "waiting"; document.getElementById("xw").style.display = wt ? "" : "none"; document.getElementById("xa").style.display = wt ? "none" : ""; } if (e.target.id !== "pic") return; for (const f of [...e.target.files].slice(0, 4 - files.length)) { try { files.push(await shrink(f)); } catch (x) { toast("เปิดรูปนี้ไม่ได้", true); } } e.target.value = ""; const p = document.getElementById("pics"); if (p) p.innerHTML = files.map((x) => `<img src="${x}" alt="รูปที่ถ่าย">`).join(""); });
  el.addEventListener("toggle", (e) => { if (e.target.dataset && e.target.dataset.up !== undefined) upOpen = e.target.open; }, true);
  el.addEventListener("submit", (e) => { e.preventDefault(); if (form && form.kind === "route") { saveRoute(e.target); return; } submit(e.target, false); });
  window.addEventListener("online", () => { status(); flush(); }); window.addEventListener("offline", status);
  document.addEventListener("visibilitychange", () => { if (document.hidden) return; flush(); if (watchId !== null && navigator.wakeLock && (!wake || wake.released)) navigator.wakeLock.request("screen").then((w) => { wake = w; }).catch(() => {}); });
  window.addEventListener("hashchange", () => { if (new URLSearchParams(location.hash.slice(1)).get("t")) location.reload(); });
  setInterval(() => { if (dead) return; if (OUT.length) flush(); else if (!form && !document.hidden) load(true); }, 45000);
  (async () => {
    if (!token) { el.innerHTML = '<div class="dw-card">ลิงก์ไม่ครบ — เปิดจากข้อความที่บริษัทขนส่งส่งให้</div>'; return; }
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("driver-sw.js", { scope: "driver-work.html" }).catch(() => {});
    OUT = await all(); status(); await load(); if (OUT.length) flush();
  })();
}());
