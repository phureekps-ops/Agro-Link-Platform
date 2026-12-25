// ใบสมัครรถรายบุคคลแบบทีละขั้น (backend /transport-join · grant_transport_universal_ut1.sql)
// บัญชีและพอร์ทัลเดียวกับผู้ขนส่ง · ทุกขั้นบันทึกร่างไว้ที่ระบบ กลับมากรอกต่อเครื่องอื่นได้ · ?q=Q-0001 = มาจาก QR ของคิว
(function driverJoin() {
  const el = document.getElementById("app"); const KEY = "agrolink_logistics_session"; const Q = new URLSearchParams(location.search);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const day = (v) => (v ? new Date(`${v}T00:00:00+07:00`).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "numeric" }) : "–"); const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const STEPS = ["ผู้สมัคร", "รถ", "คนขับ", "เอกสาร", "พื้นที่และงาน", "ตรวจและส่ง"];
  const BODY = [["", "ไม่ระบุ"], ["open", "กระบะเปิด"], ["cage", "รถคอก"], ["box", "ตู้ทึบ/กล่อง"], ["reefer", "ตู้เย็น"], ["flatbed", "พื้นเรียบ"], ["other", "อื่น ๆ"]];
  const BLOCK = { province_closed: "จังหวัดของท่านยังไม่เปิดบริการนี้", class_not_open: "ประเภทรถนี้ยังรอยืนยันข้อกฎหมายก่อนเปิดรับงาน", vehicle_not_verified: "รถรอทีมงานตรวจ", hire_not_checked: "รอทีมงานตรวจสิทธิรับจ้างของรถ", hire_not_allowed: "รถคันนี้ยังไม่ผ่านสิทธิรับจ้าง ติดต่อทีมงาน", hire_expired: "ผลตรวจสิทธิรับจ้างหมดอายุ ติดต่อทีมงาน",
    dates_missing: "กรอกวันหมดประกันและภาษีในทะเบียนรถ", insurance_expired: "ประกันภัยหมดอายุ", registration_expired: "ภาษีรถหมดอายุ", permit_expired: "ใบอนุญาตขนส่งหมดอายุ", driver_not_verified: "คนขับรอทีมงานตรวจ", driver_license_expired: "ใบขับขี่หมดอายุ", driver_inactive: "ปิดใช้งานคนขับอยู่", vehicle_inactive: "ปิดใช้งานรถอยู่", membership_required: "ยังไม่ได้ชำระค่าสมาชิกรถ", fee_overdue: "มีค่าธรรมเนียมค้างชำระ" };
  const FIELD = { name: "ชื่อ", id_no: "เลขประจำตัว 13 หลักไม่ถูกต้อง", region_code: "เลือกจังหวัด", district_code: "เลือกอำเภอ", email: "อีเมลไม่ถูกต้อง", "vehicle.wheel_class": "เลือกประเภทรถ", "vehicle.license_plate": "กรอกทะเบียนรถ", "vehicle.plate_province": "เลือกจังหวัดของทะเบียน", "vehicle.capacity_kg": "กรอกน้ำหนักบรรทุก (กิโลกรัม)", "vehicle.volume_cbm": "ปริมาตรไม่ถูกต้อง", "vehicle.cargo_length_m": "ความยาวไม่ถูกต้อง", "vehicle.temp_min_c": "กรอกอุณหภูมิต่ำสุดและสูงสุดให้ครบ",
    "vehicle.insurance_expires_on": "วันหมดประกันต้องไม่ใช่วันที่ผ่านมาแล้ว", "vehicle.registration_expires_on": "วันหมดภาษีต้องไม่ใช่วันที่ผ่านมาแล้ว", "vehicle.permit_expires_on": "กรอกวันหมดอายุใบอนุญาตขนส่ง", "driver.full_name": "กรอกชื่อคนขับ", "driver.phone": "กรอกเบอร์คนขับ", "driver.license_no": "กรอกเลขใบขับขี่", "driver.license_expires_on": "ใบขับขี่ต้องยังไม่หมดอายุ", services: "เลือกงานที่รับอย่างน้อย 1 แบบ", radius_km: "เลือกระยะที่รับงาน" };
  const STEP_OF = (f) => (/^vehicle/.test(f) ? 2 : /^driver/.test(f) ? 3 : 5);
  const ERR = { tax_id_already_registered: "เลขนี้สมัครไว้แล้ว เข้าสู่ระบบด้วยบัญชีเดิมแล้วกรอกต่อได้เลย", join_closed: "ยังไม่เปิดรับสมัครในขณะนี้", already_member: "บัญชีนี้ผ่านการตรวจแล้ว จัดการรถได้ในพอร์ทัลผู้ขนส่ง", invalid_phone: "เบอร์โทรไม่ถูกต้อง", consent_required: "ต้องยอมรับครบทั้งสามข้อก่อนส่ง", not_editable: "ใบสมัครถูกส่งแล้ว แก้ไขไม่ได้", file_too_large: "ไฟล์ใหญ่เกินไป", unsupported_content_type: "ใช้ไฟล์รูปหรือ PDF", content_type_mismatch: "ไฟล์นี้เปิดไม่ได้ ลองถ่ายใหม่", file_not_found: "ไฟล์หาย แนบใหม่อีกครั้ง", rate_limited: "ลองบ่อยเกินไป รอสักครู่แล้วลองใหม่" };
  const say = (e) => { const b = (e && e.body) || {}; if (b.error === "documents_missing") return `ยังขาดเอกสาร: ${b.missing_th.join(", ")}`; if (b.field) return FIELD[b.field] || `ตรวจช่อง ${b.field}`; return ERR[b.error] || (e && e.offline ? "เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง" : "ทำรายการไม่สำเร็จ ลองใหม่อีกครั้ง"); };
  let O = null; let A = null; let D = null; let step = 1; let err = ""; let fresh = null; let member = false; let who = { person_type: "individual" };
  const sess = () => { try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch (e) { return null; } };
  async function call(method, path, body) {
    const s = sess(); let r; try { r = await fetch(`${API_BASE}${path}`, { method, headers: { "Content-Type": "application/json", ...(s && s.access_token ? { Authorization: `Bearer ${s.access_token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); } catch (x) { throw Object.assign(new Error("offline"), { offline: true }); }
    const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || r.status), { status: r.status, body: j }); return j;
  }
  function toast(m, bad) { const t = document.getElementById("toast"); t.textContent = m; t.className = `toast show${bad ? " error" : ""}`; setTimeout(() => { t.className = "toast"; }, 3200); }

  const f = (k, l, attr = "", v = "") => `<label for="f-${k}">${l}</label><input id="f-${k}" name="${k}" value="${esc(v ?? "")}" ${attr}>`;
  const s = (k, l, opts, v = "", attr = "") => `<label for="f-${k}">${l}</label><select id="f-${k}" name="${k}" ${attr}>${opts.map(([x, t]) => `<option value="${esc(x)}"${String(x) === String(v ?? "") ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
  const cls = (k) => O.classes.find((c) => c.code === k) || { required_docs: [], name: "" };
  const head = () => `<ol class="dj-steps" aria-hidden="true">${STEPS.map((_, i) => `<li class="${i < step ? "on" : ""}"></li>`).join("")}</ol><div class="dj-h">ขั้นที่ ${step} จาก ${STEPS.length}</div>`;
  const foot = (t = "บันทึกและไปต่อ") => `${err ? `<div class="dj-err" role="alert">${esc(err)}</div>` : ""}<button class="dj-btn">${t}</button>${step > 2 || (step === 2 && A) ? (step > 2 ? '<button type="button" class="dj-btn sub" data-back>ย้อนกลับ</button>' : "") : ""}`;

  const VIEW = {
    1: () => `<h2>ท่านสมัครในนามใคร</h2>${O.queue ? `<div class="dj-note">สมัครผ่านคิว <strong>${esc(O.queue.name)}</strong> จ.${esc(O.queue.province)} เจ้าของคิวเป็นผู้อนุมัติเข้าคิวอีกครั้ง</div>` : ""}
      <div class="dj-pick" role="radiogroup" aria-label="สมัครในนาม">${[["individual", "เจ้าของรถรายบุคคล"], ["company", "บริษัท/ห้างหุ้นส่วน"]].map(([k, l]) => `<label><input type="radio" name="person_type" value="${k}"${who.person_type === k ? " checked" : ""}><span>${l}</span></label>`).join("")}</div>
      ${f("name", who.person_type === "company" ? "ชื่อกิจการ" : "ชื่อ–นามสกุล ตามบัตรประชาชน", 'required maxlength="150" autocomplete="name"', who.name)}
      ${f("id_no", who.person_type === "company" ? "เลขทะเบียนนิติบุคคล 13 หลัก" : "เลขบัตรประชาชน 13 หลัก", 'required inputmode="numeric" maxlength="17" autocomplete="off"', who.id_no)}${who.person_type === "company" ? "" : '<div class="dj-h" style="margin-top:4px;">ใช้กันสมัครซ้ำเท่านั้น ระบบไม่เก็บเลขจริง</div>'}
      <div class="dj-two"><div>${s("region_code", "จังหวัดที่อยู่", [["", "เลือกจังหวัด"], ...TH_PROVINCES], who.region_code, "required")}</div><div>${s("district_code", "อำเภอ", [["", who.region_code ? "เลือกอำเภอ" : "เลือกจังหวัดก่อน"], ...TH_DISTRICTS.filter((d) => d[2] === who.region_code).map((d) => [d[0], d[1]])], who.district_code, "required")}</div></div>
      ${f("email", "อีเมลรับแจ้งเตือน (ไม่บังคับ)", 'type="email" maxlength="254" autocomplete="email"', who.email)}${foot("สร้างบัญชีและไปต่อ")}
      <a class="dj-btn sub" href="logistics/index.html">เคยสมัครแล้ว เข้าสู่ระบบ</a>`,
    2: () => { const v = D.vehicle; const c = cls(v.wheel_class); return `<h2>รถที่ใช้รับงาน</h2><div class="dj-pick" role="radiogroup" aria-label="ประเภทรถ">${O.classes.map((x) => `<label><input type="radio" name="wheel_class" value="${x.code}"${v.wheel_class === x.code ? " checked" : ""}><span>${esc(x.name)}${x.open ? "" : "<small>รอยืนยันข้อกฎหมาย</small>"}</span></label>`).join("")}</div>
      ${v.wheel_class && !c.open ? `<div class="dj-note">${esc(c.name)}สมัครไว้ก่อนได้ แต่ยังรับงานไม่ได้จนกว่า AgroLink ยืนยันว่ารถประเภทนี้ใช้รับจ้างขนส่งได้ตามกฎหมาย</div>` : ""}
      <div class="dj-two"><div>${f("license_plate", "ทะเบียนรถ", 'required maxlength="40" placeholder="เช่น 1กก 1234"', v.license_plate)}</div><div>${s("plate_province", "จังหวัดของทะเบียน", [["", "เลือกจังหวัด"], ...TH_PROVINCES.map((p) => [p[1], p[1]])], v.plate_province, "required")}</div>
      <div>${f("brand", "ยี่ห้อ รุ่น (ไม่บังคับ)", 'maxlength="80"', v.brand)}</div><div>${s("body_type", "ลักษณะที่บรรทุก", BODY, v.body_type)}</div>
      <div>${f("capacity_kg", "บรรทุกได้ (กิโลกรัม)", 'required type="number" min="1" max="60000" step="any" inputmode="decimal" placeholder="ตามที่กฎหมายและรถกำหนด"', v.capacity_kg)}</div><div>${f("volume_cbm", "พื้นที่บรรทุก (ลบ.ม. ไม่บังคับ)", 'type="number" min="0.01" max="200" step="any" inputmode="decimal" placeholder="กว้าง × ยาว × สูง"', v.volume_cbm)}</div></div>
      <label class="dj-check" style="margin-top:14px;"><input type="checkbox" name="is_refrigerated"${v.is_refrigerated ? " checked" : ""}><span>มีตู้เย็นหรือกล่องควบคุมอุณหภูมิ</span></label>
      ${v.is_refrigerated ? `<div class="dj-two"><div>${f("temp_min_c", "ทำได้ต่ำสุด (°C)", 'type="number" min="-40" max="40" step="0.5"', v.temp_min_c)}</div><div>${f("temp_max_c", "ทำได้สูงสุด (°C)", 'type="number" min="-40" max="40" step="0.5"', v.temp_max_c)}</div></div>` : ""}
      ${f("equipment", "อุปกรณ์ยึดหรือยกของ (ไม่บังคับ)", 'maxlength="200" placeholder="เช่น กล่องท้าย สายรัด รถเข็น"', v.equipment)}
      <div class="dj-two"><div>${f("insurance_expires_on", "ประกันภัยหมดอายุ", `required type="date" min="${today()}"`, v.insurance_expires_on)}</div><div>${f("registration_expires_on", "ภาษีรถหมดอายุ", `required type="date" min="${today()}"`, v.registration_expires_on)}</div>
      <div>${f("permit_expires_on", `ใบอนุญาตประกอบการขนส่งหมดอายุ${c.required_docs.includes("transport_permit") ? "" : " (ถ้ามี)"}`, `type="date" min="${today()}"${c.required_docs.includes("transport_permit") ? " required" : ""}`, v.permit_expires_on)}</div></div>${foot()}`; },
    3: () => { const d = D.driver; return `<h2>คนขับ</h2><div class="dj-h">ขับเองกรอกข้อมูลของท่าน เพิ่มคนขับอื่นได้ภายหลังในพอร์ทัลผู้ขนส่ง</div>${f("full_name", "ชื่อ–นามสกุล ตามใบขับขี่", 'required maxlength="120"', d.full_name)}
      <div class="dj-two"><div>${f("phone", "เบอร์มือถือ", 'required type="tel" inputmode="tel" maxlength="20" autocomplete="tel"', d.phone)}</div><div>${f("license_no", "เลขใบขับขี่", 'required maxlength="30"', d.license_no)}</div>
      <div>${f("license_class", "ชนิดใบขับขี่", 'maxlength="20" placeholder="เช่น ท.2 จยย.สาธารณะ"', d.license_class)}</div><div>${f("license_expires_on", "ใบขับขี่หมดอายุ", `required type="date" min="${today()}"`, d.license_expires_on)}</div></div>${foot()}`; },
    4: () => { const need = cls(D.vehicle.wheel_class).required_docs; const all = [...need, ...["transport_permit"].filter((k) => !need.includes(k))]; return `<h2>เอกสาร</h2><div class="dj-h">ถ่ายให้เห็นครบทั้งใบ อ่านตัวหนังสือได้ ใช้รูปหรือ PDF</div>
      ${all.map((k) => { const g = D.files.filter((x) => x.doc_type === k); return `<div class="dj-file"><div><strong>${esc(O.docs[k])}</strong>${need.includes(k) ? "" : ' <span class="dj-h">(ถ้ามี)</span>'}<div class="dj-h">${g.length ? `✔ แนบแล้ว ${esc(g[g.length - 1].name || "")}` : "ยังไม่แนบ"}</div></div><button type="button" data-doc="${k}">${g.length ? "เปลี่ยน" : "แนบ"}</button></div>`; }).join("")}<input type="file" id="pick" accept="image/*,application/pdf" hidden>${foot()}`; },
    5: () => `<h2>พื้นที่และงานที่รับ</h2><fieldset style="border:0; padding:0; margin:0;"><legend style="font-weight:600; margin-bottom:8px;">รับงานแบบไหน</legend>${Object.entries(O.services).map(([k, l]) => `<label class="dj-check"><input type="checkbox" name="services" value="${k}"${D.services.includes(k) ? " checked" : ""}><span>${esc(l)}</span></label>`).join("")}</fieldset>
      <fieldset style="border:0; padding:0; margin:16px 0 0;"><legend style="font-weight:600; margin-bottom:8px;">รับงานไกลจากตัวท่านไม่เกิน</legend><div class="dj-pick">${O.radius_options.map((k) => `<label><input type="radio" name="radius_km" value="${k}"${D.radius_km === k ? " checked" : ""}><span>${k} กม.</span></label>`).join("")}</div></fieldset><div class="dj-h" style="margin-top:8px;">เปลี่ยนได้ทุกครั้งที่เปิดรับงาน</div>${foot()}`,
    6: () => { const v = D.vehicle; const d = D.driver; const row = (a, b) => `<dt>${a}</dt><dd>${b}</dd>`; return `<h2>ตรวจและส่ง</h2><dl class="dj-sum">${row("ผู้สมัคร", esc(A.org_name))}${A.queue_name ? row("เข้าคิว", `${esc(A.queue_name)} (รอเจ้าของคิวอนุมัติ)`) : ""}${row("รถ", `${esc(cls(v.wheel_class).name)} ${esc(v.license_plate)} ${esc(v.plate_province)}<br>บรรทุก ${esc(v.capacity_kg ?? "–")} กก.${v.volume_cbm ? ` ${esc(v.volume_cbm)} ลบ.ม.` : ""}`)}${row("ประกันถึง", day(v.insurance_expires_on))}${row("ภาษีถึง", day(v.registration_expires_on))}${row("คนขับ", `${esc(d.full_name)}<br>${esc(d.phone)} ใบขับขี่ ${esc(d.license_no)} ถึง ${day(d.license_expires_on)}`)}${row("เอกสาร", [...new Set(D.files.map((x) => O.docs[x.doc_type]))].map(esc).join(", ") || "ยังไม่แนบ")}${row("งานที่รับ", D.services.map((k) => esc(O.services[k])).join("<br>") || "–")}${row("ระยะ", D.radius_km ? `${D.radius_km} กม.` : "–")}</dl>
      <div style="margin-top:18px;">${[["terms", "ข้อมูลที่กรอกเป็นความจริง และยอมรับข้อกำหนดการใช้งาน AgroLink"], ["location", "ยินยอมให้ใช้ตำแหน่งเฉพาะตอนกดเปิดรับงานและระหว่างทำงาน ปิดรับงานแล้วระบบลบตำแหน่งที่รออยู่"], ["hire", "เข้าใจว่ารถต้องผ่านการตรวจสิทธิรับจ้างขนส่งก่อนจึงได้รับงาน การสมัครไม่ได้รับประกันว่าจะมีงาน"]].map(([k, l]) => `<label class="dj-check"><input type="checkbox" name="${k}"><span>${l}</span></label>`).join("")}</div>${foot("ส่งใบสมัคร")}`; },
  };
  function done() {
    const st = A.status; const back = '<a class="dj-btn sub" href="logistics/dashboard.html">ไปพอร์ทัลผู้ขนส่ง</a>';
    if (st === "submitted") return `<div class="dj-card"><h2>ส่งใบสมัครแล้ว</h2><div class="dj-h">ทีมงานกำลังตรวจรถและเอกสารของท่าน กลับมาดูผลที่หน้านี้ได้ทุกเมื่อ${A.queue_name ? ` หลังผ่านแล้วระบบยื่นเข้าคิว ${esc(A.queue_name)} ให้` : ""}</div><button class="dj-btn sub" data-reload>ดูผลล่าสุด</button></div>`;
    if (st === "rejected") return `<div class="dj-card"><h2>ใบสมัครไม่ผ่าน</h2><div class="dj-note">${esc(A.note || "")}</div></div>`;
    return `<div class="dj-card"><h2>ใบสมัครผ่านแล้ว</h2>${A.block ? `<div class="dj-note">ยังเปิดรับงานในพื้นที่ไม่ได้: ${esc(BLOCK[A.block] || A.block)}</div>` : '<div class="dj-h">รถและคนขับพร้อมรับงาน กดปุ่มด้านล่างบนมือถือเครื่องที่ใช้ขับ แล้วเปิดรับงานได้เลย</div>'}<button class="dj-btn" data-work>เปิดหน้าคนขับ</button>${back}</div>`;
  }
  function render() {
    const intro = `<h1>สมัครรับงานขนส่ง</h1><div class="dj-h">สมัครครั้งเดียว ไม่ต้องสังกัดคิว บันทึกไว้แล้วกลับมากรอกต่อได้</div>`;
    if (!A && !O.join_open) { el.innerHTML = `${intro}<div class="dj-card" style="margin-top:14px;"><h2>ยังไม่เปิดรับสมัคร</h2><div class="dj-h">AgroLink กำลังยืนยันข้อกฎหมายและประกันภัยของรถรับจ้างขนส่งก่อนเปิดรับสมัคร</div><a class="dj-btn sub" href="logistics/index.html">เข้าสู่ระบบผู้ขนส่ง</a></div>`; return; }
    if (!A && member) { el.innerHTML = `${intro}<div class="dj-card" style="margin-top:14px;"><h2>ท่านเข้าสู่ระบบเป็นผู้ขนส่งอยู่แล้ว</h2><div class="dj-h">เพิ่มรถ คนขับ และเอกสารได้ในพอร์ทัล ไม่ต้องสมัครใหม่</div><a class="dj-btn" href="logistics/dashboard.html?page=fleet">ไปทะเบียนรถ</a><button class="dj-btn sub" data-out>สมัครเป็นคนอื่น</button></div>`; return; }
    if (A && !["draft", "needs_fix"].includes(A.status)) { el.innerHTML = `${intro}<div style="height:14px;"></div>${done()}`; return; }
    el.innerHTML = `${intro}${head()}${fresh && step === 2 ? `<div class="dj-card"><strong>เก็บรหัสนี้ไว้เข้าสู่ระบบครั้งหน้า</strong><div class="dj-code" style="margin:8px 0;">${esc(fresh)}</div><button type="button" class="dj-btn sub" data-copy style="margin-top:0;">คัดลอกรหัส</button></div>` : ""}${A && A.status === "needs_fix" ? `<div class="dj-note"><strong>ทีมงานขอให้แก้:</strong> ${esc(A.note || "")}</div>` : ""}<form class="dj-card" id="f" novalidate>${VIEW[step]()}</form>`;
  }
  const go = (n) => { step = n; err = ""; render(); window.scrollTo(0, 0); const h = el.querySelector("h2"); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } };
  const num = (v) => (String(v).trim() === "" ? null : Number(v));
  /** อ่านค่าบนหน้าจอเก็บเข้าร่าง (ก่อนวาดใหม่ทุกครั้ง ค่าที่พิมพ์ไว้ไม่หาย) */
  function take(form) {
    const g = new FormData(form); const x = (k) => String(g.get(k) || "").trim();
    if (step === 1) who = { person_type: x("person_type"), name: x("name"), id_no: x("id_no"), region_code: x("region_code"), district_code: x("district_code"), email: x("email") };
    if (step === 2) Object.assign(D.vehicle, { wheel_class: x("wheel_class"), license_plate: x("license_plate"), plate_province: x("plate_province"), brand: x("brand"), body_type: x("body_type"), capacity_kg: num(x("capacity_kg")), volume_cbm: num(x("volume_cbm")), is_refrigerated: g.get("is_refrigerated") === "on", temp_min_c: num(x("temp_min_c")), temp_max_c: num(x("temp_max_c")), equipment: x("equipment"), insurance_expires_on: x("insurance_expires_on"), registration_expires_on: x("registration_expires_on"), permit_expires_on: x("permit_expires_on") });
    if (step === 3) Object.assign(D.driver, { full_name: x("full_name"), phone: x("phone"), license_no: x("license_no"), license_class: x("license_class"), license_expires_on: x("license_expires_on") });
    if (step === 5) { D.services = g.getAll("services"); D.radius_km = num(x("radius_km")); }
  }
  async function save(next) { D.step = next; const r = await call("PUT", "/transport-join/me", { data: D }); A = r.application; D = A.data; }
  function mark(form) { let first = null; form.querySelectorAll("input, select").forEach((i) => { const bad = !i.checkValidity(); i.setAttribute("aria-invalid", bad ? "true" : "false"); if (bad && !first) first = i; }); if (first) first.focus(); return !first; }
  /** ย่อรูปก่อนส่ง (ด้านยาว 1800) ให้ส่งได้แม้สัญญาณอ่อน */
  const shrink = (file) => new Promise((ok, no) => {
    const raw = () => { const r = new FileReader(); r.onload = () => ok({ type: file.type, data: String(r.result).split(",")[1] }); r.onerror = () => no(new Error("read")); r.readAsDataURL(file); };
    if (!/^image\//.test(file.type)) { raw(); return; } const img = new Image(); img.onload = () => { const k = Math.min(1, 1800 / Math.max(img.width, img.height)); const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(img.src); ok({ type: "image/jpeg", data: c.toDataURL("image/jpeg", 0.85).split(",")[1] }); }; img.onerror = () => raw(); img.src = URL.createObjectURL(file);
  });
  let docKind = "";
  el.addEventListener("submit", async (e) => {
    e.preventDefault(); const form = e.target; take(form); if (!mark(form)) { err = "กรอกช่องที่มีกรอบแดงให้ครบ"; const n = form.querySelector(".dj-err") || form.querySelector(".dj-btn").insertAdjacentElement("beforebegin", Object.assign(document.createElement("div"), { className: "dj-err" })); n.setAttribute("role", "alert"); n.textContent = err; return; }
    const b = form.querySelector(".dj-btn"); b.disabled = true; err = "";
    try {
      if (step === 1) {
        let ref = ""; try { ref = sessionStorage.getItem("agrolink_ref") || ""; } catch (x) { /* โหมดส่วนตัว */ } const r = await call("POST", "/transport-join/register", { ...who, queue: Q.get("q") || undefined, referral_code: Q.get("ref") || ref || undefined });
        localStorage.setItem(KEY, JSON.stringify(r)); fresh = r.external_subject_claim; who = { person_type: "individual" }; await me(); go(2); return;
      }
      if (step === 2 && !D.vehicle.wheel_class) { err = FIELD["vehicle.wheel_class"]; render(); return; }
      if (step === 4) { const miss = cls(D.vehicle.wheel_class).required_docs.filter((k) => !D.files.some((x) => x.doc_type === k)); if (miss.length) { err = `ยังขาดเอกสาร: ${miss.map((k) => O.docs[k]).join(", ")}`; render(); return; } }
      if (step === 5 && (!D.services.length || !D.radius_km)) { err = FIELD[D.services.length ? "radius_km" : "services"]; render(); return; }
      if (step < 6) { await save(step + 1); go(step + 1); return; }
      const g = new FormData(form); const r = await call("POST", "/transport-join/me/submit", { consent: { terms: g.get("terms") === "on", location: g.get("location") === "on", hire: g.get("hire") === "on" } }); A = r.application; fresh = null; render(); window.scrollTo(0, 0);
    } catch (x) { err = say(x); const k = x.body && x.body.field; if (step === 6 && k) { const m = err; go(STEP_OF(k)); err = m; } else if (step === 6 && x.body && x.body.error === "documents_missing") { const m = err; go(4); err = m; } render(); }
  });
  el.addEventListener("change", (e) => { const t = e.target; if (t.id === "pick") { attach(t.files[0]); return; } const form = t.closest("#f"); if (form && ["wheel_class", "is_refrigerated", "person_type", "region_code"].includes(t.name)) { take(form); if (t.name === "region_code") who.district_code = ""; const id = t.id; const v = t.value; err = ""; render(); const n = id ? document.getElementById(id) : el.querySelector(`[name="${t.name}"]${t.type === "radio" ? `[value="${v}"]` : ""}`); if (n) n.focus({ preventScroll: true }); } });
  async function attach(file) {
    if (!file) return; const b = el.querySelector(`[data-doc="${docKind}"]`); b.disabled = true; b.textContent = "กำลังส่ง…";
    try { const x = await shrink(file); const r = await call("POST", "/storage/upload", { purpose: "fleet_document", filename: file.name.slice(0, 120) || "photo.jpg", content_type: x.type, file_base64: x.data, uploaded_by: "driver-join" }); D.files = [...D.files.filter((q) => q.doc_type !== docKind), { doc_type: docKind, file_id: r.file_id, name: file.name }]; await save(4); err = ""; toast("แนบแล้ว"); } catch (x) { err = say(x); }
    render();
  }
  el.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
    if (d.back !== undefined) { const form = el.querySelector("#f"); take(form); go(step - 1); }
    if (d.doc) { docKind = d.doc; const p = document.getElementById("pick"); p.value = ""; p.click(); }
    if (d.out !== undefined) { localStorage.removeItem(KEY); member = false; step = 1; render(); }
    if (d.reload !== undefined) { b.disabled = true; await me().catch((x) => toast(say(x), true)); render(); }
    if (d.copy !== undefined) { try { await navigator.clipboard.writeText(fresh); b.textContent = "คัดลอกแล้ว"; } catch (x) { b.textContent = "คัดลอกไม่ได้ กดค้างที่รหัสเพื่อคัดลอก"; } }
    if (d.work !== undefined) { b.disabled = true; try { const r = await call("POST", `/logistics/drivers/${A.driver_id}/work-link`, { days: 90 }); location.href = `driver-work.html#t=${encodeURIComponent(r.token)}`; } catch (x) { toast(say(x), true); b.disabled = false; } }
  });
  async function me() { const r = await call("GET", "/transport-join/me"); A = r.application; if (A) { D = A.data; D.vehicle = D.vehicle || {}; D.driver = D.driver || {}; D.files = D.files || []; D.services = D.services || []; } return A; }
  (async () => {
    try { O = await call("GET", `/transport-join/options${Q.get("q") ? `?queue=${encodeURIComponent(Q.get("q"))}` : ""}`); } catch (x) { el.innerHTML = `<div class="dj-card">${x.offline ? "เชื่อมต่อไม่ได้" : "หน้านี้ยังไม่พร้อมใช้งาน"}<button class="dj-btn sub" onclick="location.reload()">ลองใหม่</button></div>`; return; }
    if (sess()) { try { await me(); if (!A) { D = { phone: "", step: 2, vehicle: {}, driver: {}, services: [], radius_km: null, files: [] }; const w = sess(); if (w.kyb_status === "Pending" && w.org_type === "Logistics" && O.join_open) { await save(2); } else { D = null; member = true; } } } catch (x) { if (x.status === 401) localStorage.removeItem(KEY); } }
    step = A ? Math.min(6, Math.max(2, D.step || 2)) : 1; render();
  })();
}());
