// หน้าสัญญาแต่งตั้งตัวแทนจังหวัด — เห็นได้เฉพาะผู้ที่ส่วนกลางบันทึกว่าผ่านการคัดเลือก (backend /agent/contracts)
// อ่าน → กรอกข้อมูล → พิมพ์และเซ็น → อัปโหลดฉบับเซ็น → ส่วนกลางตรวจ แล้วจึงมอบเขต
(function contractPage() {
  const D = window.AgroLinkContractDoc; const e = D.esc; const A = AgroLinkAgentAPI; const root = document.getElementById("ct"); const $ = (id) => document.getElementById(id);
  const day = (v) => new Date(`${String(v).slice(0, 10)}T00:00:00Z`).toLocaleDateString("th-TH", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
  const ERR = { party_incomplete: "กรอกข้อมูลในขั้นที่ 2 ให้ครบก่อน", code_mismatch: "รหัสฉบับไม่ตรงกับข้อมูลล่าสุด ข้อมูลถูกแก้หลังพิมพ์ กรุณาพิมพ์และเซ็นใหม่", file_required: "เลือกไฟล์ฉบับที่เซ็นแล้วก่อน", ack_required: "ติ๊กยืนยันก่อนส่ง", contract_overdue: "เลยกำหนดส่งแล้ว ติดต่อทีมงาน AgroLink เพื่อขยายเวลา",
    invalid_file: "ใช้ไฟล์ PDF หรือรูป JPG, PNG เท่านั้น", file_too_large: "ไฟล์ใหญ่เกิน 3.5 MB แบ่งไฟล์หรือถ่ายเป็นรูปทีละหน้า", too_many_files: "แนบได้ไม่เกิน 20 ไฟล์", contract_status_conflict: "สถานะสัญญาเปลี่ยนไปแล้ว โหลดหน้านี้ใหม่", contract_not_ready: "ระบบกำลังเตรียมฐานข้อมูล ลองใหม่ภายหลัง", agent_permission_denied: "เฉพาะเจ้าของบัญชี CEO จังหวัดเท่านั้นที่เปิดหน้าสัญญาได้" };
  let k = null; let step = 1; let many = [];
  const errText = (x) => { const b = (x && x.body) || {}; if (b.field) { const f = k && (k.party_form || []).find((p) => p.key === b.field); return `ตรวจช่อง${f ? f.label : b.field}`; } return ERR[b.error || x.message] || "ทำรายการไม่สำเร็จ ลองใหม่อีกครั้ง"; };
  const url = (p = "") => `/agent/contracts/${k.contract_id}${p}`;
  const gate = (t, b) => { root.innerHTML = `<div class="ct-card" style="margin-top:20px;"><h1>${t}</h1><p class="sub">${b}</p><div class="ct-row"><a class="btn btn-primary" href="dashboard.html">กลับพอร์ทัล CEO จังหวัด</a></div></div>`; };

  function head() {
    const st = k.status === "signed" ? `<div class="ct-note ct-ok">ลงนามครบแล้วเมื่อ ${day(k.signed_on)}${k.territory_id ? " และเปิดเขตจังหวัดให้แล้ว" : " ทีมงาน AgroLink จะเปิดเขตจังหวัดให้ท่าน"}</div>`
      : k.status === "submitted" ? '<div class="ct-note ct-ok">ได้รับฉบับเซ็นแล้ว ทีมงาน AgroLink กำลังตรวจ ระหว่างนี้แก้ข้อมูลไม่ได้</div>'
        : k.overdue ? `<div class="ct-note">เลยกำหนดส่งวันที่ ${day(k.respond_by)} แล้ว ติดต่อทีมงาน AgroLink เพื่อขยายเวลา</div>` : k.status_note ? `<div class="ct-note"><strong>ทีมงานขอให้แก้:</strong> ${e(k.status_note)}</div>` : "";
    const pick = many.length > 1 ? `<div class="ct-row"><label for="ctPick">สัญญาของจังหวัด</label><select id="ctPick">${many.map((x) => `<option value="${x.contract_id}" ${x.contract_id === k.contract_id ? "selected" : ""}>${e(x.province_name_th)} · ${e(x.contract_no)}</option>`).join("")}</select></div>` : "";
    return `<h1>${k.status === "offered" ? "ท่านผ่านการคัดเลือกเป็นตัวแทนจังหวัด" : "สัญญาตัวแทนจังหวัด"}${e(k.province_name_th)}</h1>
      <div class="sub">สัญญาเลขที่ ${e(k.contract_no)} · อายุสัญญา ${day(k.starts_on)} ถึง ${day(k.ends_on)}${k.status === "offered" && !k.overdue ? ` · ส่งฉบับเซ็นภายใน ${day(k.respond_by)}` : ""}</div>${pick}${st}`;
  }
  const fileList = (edit) => k.file_list.length ? `<ul class="ct-files">${k.file_list.map((f, i) => `<li><span class="nm">${i + 1}. ${e(f.name)}</span><span><button type="button" data-open="${f.file_id}">เปิดดู</button>${edit ? ` <button type="button" data-del="${f.file_id}">เอาออก</button>` : ""}</span></li>`).join("")}</ul>` : "";
  const docCard = () => `<div class="ct-card cd">${D.html(k.blocks)}</div>`;
  const STEPS = [["อ่านสัญญา", () => step > 1 || k.missing.length === 0], ["กรอกข้อมูล", () => !k.missing.length], ["พิมพ์และเซ็น", () => k.file_list.length > 0], ["ส่งฉบับเซ็น", () => false]];

  function body() {
    if (step === 1) return `${docCard()}<div class="ct-row"><button type="button" class="btn btn-primary" data-step="2">อ่านแล้ว ไปกรอกข้อมูล</button></div>`;
    if (step === 2) return `<form class="ct-card" id="ctForm" novalidate><h2 class="st">ข้อมูลฝ่ายตัวแทนจังหวัด</h2><div class="sub">ข้อมูลนี้จะเติมลงในสัญญา ชื่อ ${e(k.agent_name)} และเลขประจำตัวมาจากเอกสารที่ท่านยื่นตอนสมัคร ส่วนเลขบัญชีธนาคารให้เขียนลงบนฉบับพิมพ์</div>
      <div class="ct-form">${k.party_form.map((f) => `<div><label for="p_${f.key}">${e(f.label)}${f.required ? "" : " (ไม่บังคับ)"}</label><input id="p_${f.key}" name="${f.key}" maxlength="${f.max}" value="${e(k.party[f.key] || "")}" ${f.key === "contact_phone" ? 'type="tel"' : f.key === "agent_email" ? 'type="email"' : ""}></div>`).join("")}</div>
      <div class="ct-err" id="ctErr" role="alert"></div><button type="submit" class="btn btn-primary">บันทึกและไปขั้นพิมพ์</button></form>`;
    if (step === 3) return `<div class="ct-card"><h2 class="st">พิมพ์ 2 ฉบับ แล้วเซ็น</h2>${k.missing.length ? '<div class="ct-note">กรอกข้อมูลในขั้นที่ 2 ให้ครบก่อนจึงพิมพ์ได้</div><button type="button" class="btn btn-primary" data-step="2">ไปกรอกข้อมูล</button>' : `
      <ol class="ct-list"><li>พิมพ์สัญญา 2 ฉบับ ท้ายกระดาษต้องมีรหัสฉบับ <span class="ct-code">${e(k.code)}</span></li><li>เขียนวันที่และเลขบัญชีรับส่วนแบ่งในเอกสารแนบ 1</li><li>ผู้ลงนามเซ็นช่องตัวแทนจังหวัด พร้อมพยาน 1 คน และเซ็นกำกับทุกหน้า</li><li>ส่งตัวจริงทั้ง 2 ฉบับให้บริษัทลงนาม บริษัทจะส่งคืนให้ท่าน 1 ฉบับ</li></ol>
      <div class="sub" style="margin-top:10px;">หนังสือแต่งตั้งที่ปรึกษา (เอกสารแนบ 3) เป็นแบบเปล่า ยังไม่ต้องเซ็นตอนนี้ ถ้าแก้ข้อมูลหลังพิมพ์ รหัสฉบับจะเปลี่ยนและต้องพิมพ์ใหม่</div>
      <div class="ct-row"><button type="button" class="btn btn-primary" id="ctPrint">พิมพ์สัญญา</button><button type="button" class="btn btn-ghost" data-step="4">เซ็นแล้ว ไปอัปโหลด</button></div>`}</div>`;
    return `<div class="ct-card"><h2 class="st">อัปโหลดฉบับที่เซ็นแล้ว</h2>${k.missing.length ? '<div class="ct-note">กรอกข้อมูลในขั้นที่ 2 ให้ครบก่อน</div>' : `<div class="sub">สแกนเป็น PDF หรือถ่ายรูปทีละหน้าให้เห็นลายเซ็นและรหัสฉบับชัดเจน แนบได้ไม่เกิน ${k.max_files} ไฟล์</div>
      <div class="ct-row"><label class="btn btn-ghost" for="ctFile" tabindex="0">เลือกไฟล์</label><input type="file" id="ctFile" accept="application/pdf,image/jpeg,image/png" multiple style="position:absolute; width:1px; height:1px; opacity:0;"><span class="sub" id="ctUp" role="status"></span></div>${fileList(true)}
      <div class="ct-form"><div><label for="ctCode">รหัสฉบับที่พิมพ์อยู่ท้ายกระดาษที่เซ็น</label><input id="ctCode" maxlength="8" autocapitalize="characters" autocomplete="off"></div></div>
      <label class="ct-ack"><input type="checkbox" id="ctAck"> ข้าพเจ้าอ่านและเข้าใจสัญญาทั้งฉบับแล้ว ไฟล์ที่ส่งเป็นฉบับที่ข้าพเจ้าลงนามเอง</label>
      <div class="ct-err" id="ctErr" role="alert"></div><button type="button" class="btn btn-primary" id="ctSend">ส่งให้ AgroLink ตรวจ</button>`}</div>`;
  }
  function draw() {
    if (!k.blocks) { gate(`สัญญาของจังหวัด${e(k.province_name_th)}ปิดแล้ว`, `${e(k.status_th)}${k.status_note ? `: ${e(k.status_note)}` : ""}`); return; }
    const edit = k.status === "offered" && !k.overdue;
    root.innerHTML = head() + (edit ? `<nav class="ct-steps" aria-label="ขั้นตอนลงนาม">${STEPS.map(([t, ok], i) => `<button type="button" data-step="${i + 1}" ${step === i + 1 ? 'aria-current="step"' : ""} class="${ok() ? "done" : ""}">${i + 1}. ${t}</button>`).join("")}</nav>${body()}
      <details class="ct-end"><summary>ไม่ประสงค์รับตำแหน่งนี้</summary><label for="ctWhy">เหตุผล (ไม่บังคับ) เมื่อยืนยันแล้วหน้าสัญญานี้จะปิด</label><textarea id="ctWhy" rows="2" maxlength="500"></textarea><button type="button" class="btn btn-decline btn-sm" id="ctNo">ยืนยันไม่รับตำแหน่ง</button></details>`
      : `${k.file_list.length ? `<div class="ct-card" style="margin:14px 0;"><h2 class="st">ฉบับเซ็นที่ส่งแล้ว</h2>${fileList(false)}</div>` : ""}${k.status === "signed" ? '<div class="ct-row" style="margin-bottom:14px;"><button type="button" class="btn btn-ghost" id="ctPrint">พิมพ์สัญญา</button></div>' : ""}${docCard()}`);
    $("print").innerHTML = `${D.html(k.blocks)}<p class="ct-codeline">สัญญาเลขที่ ${e(k.contract_no)} · รหัสฉบับ ${e(k.code)}</p>`;
    let st = $("ctPage"); if (!st) { st = document.createElement("style"); st.id = "ctPage"; document.head.appendChild(st); }
    st.textContent = `@page { size:A4; margin:18mm 17mm 20mm; @bottom-left { content:"${k.contract_no.replace(/[^\w-]/g, "")}  รหัสฉบับ ${k.code.replace(/\W/g, "")}"; font:11px "Noto Sans Thai", sans-serif; } @bottom-right { content:"หน้า " counter(page) "/" counter(pages); font:11px "Noto Sans Thai", sans-serif; } }`;
  }
  const show = (x) => { const el = $("ctErr"); if (el) el.textContent = x; };
  async function open(id) { k = (await A.get(`/agent/contracts/${id}`)).contract; step = k.missing && k.missing.length === 0 ? (k.file_list.length ? 4 : 3) : 1; draw(); }

  /** รูปจากกล้องมักใหญ่เกิน: ย่อด้านยาวเหลือ 2200px ยังอ่านตัวหนังสือได้ */
  async function pack(f) {
    let blob = f;
    if (/^image\//.test(f.type) && f.size > 1.2e6) { const im = await createImageBitmap(f); const s = Math.min(1, 2200 / Math.max(im.width, im.height)); const c = document.createElement("canvas"); c.width = Math.round(im.width * s); c.height = Math.round(im.height * s); c.getContext("2d").drawImage(im, 0, 0, c.width, c.height); blob = await new Promise((r) => { c.toBlob(r, "image/jpeg", 0.85); }); }
    if (blob.size > 3.5 * 1024 * 1024) { const x = new Error("file_too_large"); throw x; }
    const b64 = await new Promise((r, j) => { const rd = new FileReader(); rd.onload = () => r(String(rd.result).split(",")[1]); rd.onerror = j; rd.readAsDataURL(blob); }); return { content_type: blob.type, file_base64: b64, filename: f.name };
  }
  root.addEventListener("change", async (ev) => {
    if (ev.target.id === "ctPick") { await open(ev.target.value); return; } if (ev.target.id !== "ctFile") return; const list = [...ev.target.files]; let fail = "";
    for (let i = 0; i < list.length; i += 1) { $("ctUp").textContent = `กำลังอัปโหลด ${i + 1}/${list.length}`; try { k.file_list = (await A.post(url("/files"), await pack(list[i]))).files; } catch (x) { fail = `${list[i].name}: ${errText(x)}`; break; } } // eslint-disable-line no-await-in-loop
    draw(); show(fail);
  });
  root.addEventListener("submit", async (ev) => {
    ev.preventDefault(); const f = ev.target; const b = f.querySelector("[type=submit]"); b.disabled = true; f.querySelectorAll("[aria-invalid]").forEach((x) => x.removeAttribute("aria-invalid"));
    try { k = (await A.put(url("/party"), Object.fromEntries(new FormData(f)))).contract; step = 3; draw(); window.scrollTo(0, 0); } catch (x) { show(errText(x)); const i = x.body && x.body.field && f.elements[x.body.field]; if (i) { i.setAttribute("aria-invalid", "true"); i.focus(); } b.disabled = false; }
  });
  root.addEventListener("keydown", (ev) => { if (ev.target.htmlFor === "ctFile" && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); $("ctFile").click(); } });
  root.addEventListener("click", async (ev) => {
    const b = ev.target.closest("button"); if (!b) return;
    if (b.dataset.step) { step = Number(b.dataset.step); draw(); window.scrollTo(0, 0); return; } if (b.id === "ctPrint") { window.print(); return; }
    if (!(b.dataset.open || b.dataset.del || b.id === "ctSend" || b.id === "ctNo")) return; b.disabled = true;
    try {
      if (b.dataset.open) { const w = window.open("", "_blank"); const r = await fetch(`${API_BASE}${url(`/files/${b.dataset.open}`)}`, { headers: { Authorization: `Bearer ${A.getSession().access_token}` } }); if (!r.ok) { if (w) w.close(); throw new Error("file"); } const u = URL.createObjectURL(await r.blob()); if (w) w.location = u; else window.location.href = u; }
      else if (b.dataset.del) { k.file_list = (await A.post(url(`/files/${b.dataset.del}/remove`), {})).files; draw(); return; }
      else if (b.id === "ctSend") { k = (await A.post(url("/submit"), { code: $("ctCode").value.trim(), ack: $("ctAck").checked })).contract; draw(); window.scrollTo(0, 0); return; }
      else { k = (await A.post(url("/decline"), { reason: $("ctWhy").value.trim() })).contract; draw(); return; }
    } catch (x) { if ($("ctErr")) show(errText(x)); else window.alert(errText(x)); } // eslint-disable-line no-alert
    b.disabled = false;
  });
  (async function start() {
    if (!A.requireSessionOrRedirect()) return;
    try {
      const all = (await A.get("/agent/contracts")).contracts; many = all.filter((x) => !["declined", "cancelled"].includes(x.status)); if (!many.length) { gate("ยังไม่มีสัญญาให้ลงนาม", all.length ? "สัญญาก่อนหน้านี้ปิดแล้ว ติดต่อทีมงาน AgroLink หากต้องการสอบถาม" : "หน้าสัญญาจะเปิดให้เมื่อทีมงาน AgroLink คัดเลือกท่านเป็นตัวแทนจังหวัดแล้ว"); return; }
      const want = new URLSearchParams(window.location.search).get("id"); await open((many.find((x) => x.contract_id === want) || many.find((x) => x.status === "offered") || many[0]).contract_id);
    } catch (x) { if (/session_expired|not_an_agent/.test(x.message)) return; gate("ยังเปิดหน้าสัญญาไม่ได้", x.message === "kyb_not_verified" || x.message === "role_not_verified" ? "ใบสมัครของท่านอยู่ระหว่างตรวจเอกสาร" : e(errText(x))); }
  }());
}());
