// สัญญาแต่งตั้งตัวแทนจังหวัด — ส่วนกลาง (backend /admin/provincial/contracts · /contract-form · grant_provincial_contract_ct1.sql)
// แบบสัญญา (ทนายตรวจก่อน) → บันทึกผู้ผ่านการคัดเลือก = เปิดหน้าสัญญาให้ผู้นั้น → ตรวจฉบับเซ็น → ยืนยัน → มอบเขต
// โหลดหลัง js/dashboard.js และ ../js/contract-doc.js
(function provincialContracts() {
  const el = document.getElementById("provincialContracts"); if (!el) return;
  const A = AgroLinkAdminAPI; const e = escapeHtml; const D = window.AgroLinkContractDoc; const $ = (id) => document.getElementById(id); const P = "/admin/provincial";
  const n = (v) => Number(v || 0).toLocaleString("th-TH"); const iso = (add = 0) => new Date(Date.now() + 7 * 3600e3 + add * 864e5).toISOString().slice(0, 10);
  const day = (v) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00Z`).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : "–");
  const time = (v) => new Date(v).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Bangkok" });
  const BADGE = { offered: "status-pending", submitted: "status-active", signed: "status-approved", declined: "status-declined", cancelled: "status-declined" };
  const EV = { selected: "ผ่านการคัดเลือก เปิดหน้าสัญญา", party_saved: "กรอกข้อมูลฝ่ายตัวแทน", submitted: "ส่งฉบับเซ็น รหัสฉบับ", returned: "ส่งกลับให้แก้", signed: "ยืนยันลงนามครบ", cancelled: "ส่วนกลางยกเลิก", declined: "ผู้ได้รับคัดเลือกไม่รับ", extended: "ขยายกำหนดถึง", territory_opened: "มอบเขตแล้ว" };
  const ERR = { form_not_ready: "ยังไม่มีแบบสัญญาที่ทนายตรวจแล้ว", contract_open: "จังหวัดนี้มีผู้ผ่านการคัดเลือกอยู่แล้ว ยกเลิกรายเดิมก่อน", province_taken: "จังหวัดนี้มี CEO แล้ว", agent_has_province: "รายนี้ดูแลจังหวัดนี้อยู่แล้ว", form_needs_scope: "แบบสัญญารุ่นนี้ยังไม่มีข้อความเรื่องหลาย CEO แก้ร่างให้มีช่อง {{scope}} แล้วให้ทนายตรวจก่อน", agent_not_verified: "ผู้สมัครยังไม่ผ่านการตรวจเอกสารหรือบทบาท", contract_status_conflict: "สถานะเปลี่ยนไปแล้ว โหลดใหม่", ack_required: "ติ๊กยืนยันก่อน", nothing_to_approve: "ไม่มีฉบับร่างให้ยืนยัน",
    form_incomplete: "แบบสัญญายังไม่ครบ ดูรายการที่ต้องแก้", duty_required: "บัญชีของท่านไม่มีหน้าที่ทำรายการนี้", contract_not_ready: "ยังไม่ได้รัน grant_provincial_contract_ct1.sql" };
  const FIELD = { province_code: "จังหวัด", agent_org_id: "ผู้สมัคร", starts_on: "วันเริ่มสัญญา", target_members: "เป้าหมายสมาชิก", target_gmv: "เป้าหมายมูลค่าซื้อขาย", respond_by: "กำหนดส่งฉบับเซ็น", reason: "เหตุผล", signed_on: "วันที่ลงนาม", lawyer_name: "ชื่อทนาย", lawyer_checked_on: "วันที่ตรวจ", body: "ข้อความสัญญา", scope_label: "ขอบเขตที่ดูแล" };
  let form = null; let data = null; let open = null; let editing = false; let preset = "";
  const label = (k) => { const f = form && form.fields; return FIELD[k] || (f && ((f.company[k] || f.nums[k] || f.pcts[k] || f.party[k] || [])[0])) || k; };
  const errText = (x) => { const b = (x && x.body) || {}; return b.field ? `ตรวจช่อง${label(b.field)}` : ERR[b.error || x.message] || x.message; };
  const PROB = { unknown_field: (p) => `มีช่องที่ระบบไม่รู้จัก: ${p.names.map((x) => `{{${x}}}`).join(" ")}`, field_removed: (p) => `ช่องที่ต้องมีหายไปจากข้อความ: ${p.names.map((x) => `{{${x}}} (${label(x)})`).join(" ")}`, bracket_left: () => "ยังมีข้อความในวงเล็บ [ ] ค้างอยู่", company_missing: (p) => `กรอกข้อมูลบริษัท: ${p.names.map(label).join(", ")}`,
    pct_both: () => "อัตราทั้งสองฝั่งต้องเท่ากับฝั่งผู้ซื้อรวมฝั่งผู้ขาย", pct_total: () => "ทั้งสองฝั่ง กองทุน และบริษัท รวมกันต้องได้ 100%" };
  const LBL = { contract_no: "เลขที่สัญญา", province: "จังหวัด", agent_name: "ชื่อตัวแทน", agent_reg_no: "เลขประจำตัวหรือทะเบียน", starts_on: "วันเริ่ม", ends_on: "วันสิ้นสุด", target_members: "เป้าหมายสมาชิก", target_gmv: "เป้าหมายมูลค่า" };
  const fld = (id, t, v, x = "") => `<div class="field"><label for="${id}">${t}</label><input id="${id}" value="${e(v === undefined || v === null ? "" : String(v))}" ${x}></div>`;

  function formView() {
    const f = form.edit; const live = form.live; const F = form.fields;
    const line = live ? `ใช้แบบสัญญารุ่น ${live.version_no} ตรวจโดย ${e(live.lawyer_name)} เมื่อ ${day(live.lawyer_checked_on)}${f.status === "draft" ? " · มีร่างใหม่ที่ยังไม่ยืนยัน" : ""}` : "ยังไม่มีแบบสัญญาที่ทนายตรวจแล้ว จึงยังบันทึกผู้ผ่านการคัดเลือกไม่ได้";
    if (!editing) return `<div class="panel" style="margin-bottom:12px; ${live ? "" : "border:1px solid #e3ae36;"}"><strong>แบบสัญญา</strong><div style="margin:4px 0 8px;">${line}</div><button type="button" class="btn btn-ghost btn-sm" data-do="edit">${live ? "ดูหรือแก้แบบสัญญา" : "เตรียมแบบสัญญา"}</button></div>`;
    const names = [...Object.keys(F.company), ...Object.keys(F.nums), ...Object.keys(F.pcts), ...Object.keys(F.party), ...F.issued];
    return `<div class="panel" style="margin-bottom:12px;"><strong>แบบสัญญา</strong><div style="margin:4px 0 10px;">${line}</div>
      <h4 style="margin:12px 0 6px;">ข้อมูลบริษัท</h4><div class="form-grid">${Object.entries(F.company).map(([k, d]) => fld(`cf_${k}`, d[0], f.vals[k], `maxlength="${d[1]}" data-cf="${k}"`)).join("")}</div>
      <h4 style="margin:14px 0 6px;">ส่วนแบ่งในเอกสารแนบ 2</h4><div class="form-grid">${Object.entries(F.pcts).map(([k, d]) => fld(`cf_${k}`, d[0], f.vals[k], `type="number" min="0" max="100" step="0.01" data-cf="${k}"`)).join("")}</div>
      <details style="margin-top:14px;"><summary>กำหนดเวลาในข้อสัญญา</summary><div class="form-grid" style="margin-top:8px;">${Object.entries(F.nums).map(([k, d]) => fld(`cf_${k}`, d[0], f.vals[k], `type="number" min="${d[1]}" max="${d[2]}" data-cf="${k}"`)).join("")}</div></details>
      <details style="margin-top:10px;"><summary>แก้ข้อความสัญญาตามที่ทนายแนะนำ</summary><p class="muted" style="font-size:13.5px; line-height:1.7;"># หัวข้อใหญ่ · ## ข้อ · - รายการ · 1. รายการลำดับ · | ตาราง | · **ตัวหนา** · {{ชื่อช่อง}} ระบบเติมค่าให้</p>
        <textarea id="cfBody" aria-label="ข้อความสัญญา" spellcheck="false" style="width:100%; min-height:420px; box-sizing:border-box; padding:12px; border:1px solid #cfd8d2; border-radius:8px; font:14px/1.7 'Noto Sans Thai', sans-serif;">${e(f.body)}</textarea>
        <details><summary>ชื่อช่องทั้งหมด</summary><div style="font-size:13.5px; line-height:1.9;">${names.map((x) => `<code>{{${x}}}</code> ${e(LBL[x] || label(x))}`).join(" · ")}</div></details></details>
      <div class="action-row" style="margin-top:12px;"><button type="button" class="btn btn-primary btn-sm" data-do="save-form">บันทึกร่าง</button><button type="button" class="btn btn-ghost btn-sm" data-do="close-form">ปิด</button></div>
      ${f.status === "draft" ? (f.problems.length ? `<div style="margin-top:12px; padding:10px 12px; background:#fff7e0; border-radius:8px;"><strong>ต้องแก้ก่อนยืนยันใช้</strong><ul style="margin:4px 0 0; padding-left:20px; line-height:1.7;">${f.problems.map((p) => `<li>${e(PROB[p.code](p))}</li>`).join("")}</ul></div>`
    : `<div style="margin-top:14px; padding:12px 14px; background:#f3f8f4; border-radius:8px;"><strong>ยืนยันใช้ร่างรุ่น ${f.version_no}</strong><div class="form-grid" style="margin-top:8px;">${fld("cfLaw", "ชื่อทนายที่ตรวจ", "", 'maxlength="120"')}${fld("cfOn", "วันที่ตรวจ", iso(), `type="date" max="${iso()}"`)}</div>
        <label style="display:flex; gap:8px; align-items:flex-start; margin:8px 0;"><input type="checkbox" id="cfAck" style="width:auto; margin-top:4px;"> ทนายตรวจข้อความและตัวเลขทั้งฉบับของร่างนี้แล้ว</label><button type="button" class="btn btn-approve btn-sm" data-do="approve-form">ยืนยันใช้แบบสัญญานี้</button><div class="muted" style="font-size:13.5px; margin-top:6px;">สัญญาที่ออกไปแล้วยังใช้รุ่นเดิม</div></div>`) : ""}
      <details style="margin-top:12px;"><summary>ดูตัวอย่างสัญญา</summary><div class="cd" style="max-width:820px; margin-top:10px; padding:20px; border:1px solid #dde5df; border-radius:10px;">${D.html(f.blocks)}</div></details></div>`;
  }
  function selectView(pv, agents) {
    const busy = new Set(data.contracts.filter((k) => ["offered", "submitted"].includes(k.status) || (k.status === "signed" && !k.territory_id)).map((k) => k.province_code));
    const free = pv.filter((p) => p.multi_ceo || (!p.territory_id && !busy.has(p.province_code))); const many = pv.filter((p) => p.multi_ceo).map((p) => p.province_code); const ready = agents.filter((a) => a.ready);
    return `<details class="panel" style="margin-bottom:12px;" id="ctNew" ${preset ? "open" : ""}><summary><strong>+ บันทึกผู้ผ่านการคัดเลือก</strong></summary>${!data.form_ready ? '<p>ยืนยันแบบสัญญาก่อน</p>' : !ready.length ? "<p>ยังไม่มีผู้สมัครที่ผ่านการตรวจเอกสารและบทบาท CEO จังหวัด</p>" : `<p class="muted" style="font-size:14px; line-height:1.7;">เมื่อบันทึกแล้ว เฉพาะผู้ที่เลือกจะเห็นหน้าสัญญาของจังหวัดนี้ในพอร์ทัลของตน ผู้สมัครรายอื่นไม่เห็น</p>
      <div class="form-grid"><div class="field"><label for="ctP">จังหวัด</label><select id="ctP"><option value="">เลือกจังหวัด</option>${free.map((p) => `<option value="${p.province_code}" ${p.province_code === preset ? "selected" : ""}>${e(p.province_name_th)}</option>`).join("")}</select></div>
        <div class="field"><label for="ctA">ผู้สมัครที่ผ่านการคัดเลือก</label><select id="ctA"><option value="">เลือกผู้สมัคร</option>${ready.map((a) => `<option value="${a.org_id}">${e(a.org_name)}${a.territories.length ? ` (ถืออยู่ ${a.territories.length} จังหวัด)` : ""}</option>`).join("")}</select></div>
        ${fld("ctS", "วันเริ่มสัญญา", iso(30), `type="date" min="${iso()}"`)}${fld("ctR", "กำหนดส่งฉบับเซ็น", iso(15), `type="date" min="${iso()}"`)}${fld("ctM", "เป้าหมายสมาชิกใหม่ปีแรก (ราย)", "", 'type="number" min="0"')}${fld("ctG", "เป้าหมายมูลค่าซื้อขายปีแรก (บาท)", "", 'type="number" min="0"')}
        <div id="ctScBox" data-many="${many.join(",")}" ${many.includes(preset) ? "" : "hidden"}>${fld("ctSc", "ขอบเขตที่ดูแล (จังหวัดนี้มี CEO ได้หลายราย)", "", 'maxlength="200" placeholder="เช่น ตลาดไทและผู้ค้าในตลาด"')}</div></div>
      <button type="button" class="btn btn-primary btn-sm" data-do="select">บันทึกและเปิดหน้าสัญญาให้ผู้นี้</button>`}</details>`;
  }
  function detail(k) {
    const act = k.status === "submitted" ? `<div style="margin-top:12px; padding:12px 14px; background:#f3f8f4; border-radius:8px;"><strong>ตรวจฉบับเซ็น</strong><div>รหัสฉบับท้ายกระดาษต้องเป็น <code style="font-size:16px; font-weight:700;">${e(k.code)}</code></div><div class="form-grid" style="margin-top:8px;">${fld("ctOn", "วันที่ทั้งสองฝ่ายลงนามครบ", iso(), `type="date" max="${iso()}"`)}</div>
        <label style="display:flex; gap:8px; align-items:flex-start; margin:8px 0;"><input type="checkbox" id="ctOk" style="width:auto; margin-top:4px;"> ได้รับตัวจริงแล้ว รหัสฉบับตรง ลายเซ็นและพยานครบทั้งสองฝ่าย</label><button type="button" class="btn btn-approve btn-sm" data-do="confirm">ยืนยันลงนามครบ</button></div>` : "";
    const why = !k.territory_id && ["offered", "submitted", "signed"].includes(k.status) ? `<div class="form-grid" style="margin-top:12px;">${fld("ctWhy", "เหตุผล (ผู้ได้รับคัดเลือกจะเห็น)", "", 'maxlength="500"')}${k.status === "offered" ? fld("ctBy", "กำหนดส่งใหม่", k.respond_by, `type="date" min="${iso()}"`) : ""}</div><div class="action-row">${k.status === "submitted" ? '<button type="button" class="btn btn-ghost btn-sm" data-do="return">ส่งกลับให้แก้</button>' : ""}${k.status === "offered" ? '<button type="button" class="btn btn-ghost btn-sm" data-do="extend">เปลี่ยนกำหนดส่ง</button>' : ""}<button type="button" class="btn btn-decline btn-sm" data-do="cancel">ยกเลิกผลคัดเลือก</button></div>` : "";
    return `<div class="panel" style="margin-bottom:12px;" id="ctOne"><div class="row" style="display:flex; justify-content:space-between; gap:10px;"><strong style="font-size:16px;">${e(k.contract_no)} · ${e(k.province_name_th)}</strong><button type="button" class="btn btn-ghost btn-sm" data-do="shut">ปิด</button></div><div>${e(k.agent_name)} · ${day(k.starts_on)} ถึง ${day(k.ends_on)} · เป้าหมาย ${n(k.target_members)} ราย ${n(k.target_gmv)} บาท</div>
      ${k.status === "signed" && !k.territory_id ? `<div style="margin-top:8px;">${k.from_application ? "ลงนามครบแล้ว สัญญานี้มาจากใบสมัคร ออกคำสั่งแต่งตั้งต่อที่เมนูคัดเลือก CEO จังหวัด" : `ลงนามครบแล้ว กด "มอบเขต" ที่จังหวัด${e(k.province_name_th)}ในตาราง 77 จังหวัดด้านล่าง`}${data.shares_set ? "" : '<div style="margin-top:6px; padding:8px 12px; background:#fff7e0; border-radius:8px;">อัตราส่วนแบ่งในระบบยังเป็น 0% ทุกประเภท ตั้งในหน้าส่วนแบ่งรายได้ให้ตรงกับเอกสารแนบ 2 ก่อนวันเริ่มสัญญา</div>'}</div>` : ""}
      ${k.file_list.length ? `<div style="margin-top:10px;"><strong>ฉบับเซ็น</strong> ${k.file_list.map((f, i) => `<button type="button" class="btn btn-ghost btn-sm" data-file="${f.file_id}">${i + 1}. ${e(f.name)}</button>`).join(" ")}</div>` : ""}${act}${why}
      <details style="margin-top:12px;"><summary>ข้อความสัญญา</summary><div class="cd" style="max-width:820px; margin-top:10px; padding:20px; border:1px solid #dde5df; border-radius:10px;">${D.html(k.blocks)}</div></details>
      <details style="margin-top:8px;"><summary>ประวัติ</summary><ul style="line-height:1.8; padding-left:20px;">${k.events.map((x) => `<li>${time(x.created_at)} ${EV[x.kind] || e(x.kind)}${x.note ? ` ${e(x.kind === "extended" ? day(x.note) : x.note)}` : ""}</li>`).join("")}</ul></details></div>`;
  }
  async function load() {
    try {
      data = await A.get(`${P}/contracts`); const head = '<div class="section-title" style="font-size:16px;">📄 คัดเลือกและทำสัญญา</div>';
      if (!data.ready) { el.innerHTML = `${head}<div class="panel" style="border:1px solid #e3ae36;">ยังไม่ได้รัน grant_provincial_contract_ct1.sql จึงยังใช้หน้าสัญญาไม่ได้ การมอบเขตยังทำแบบเดิม</div>`; return; }
      const [f, pv, ag] = await Promise.all([A.get(`${P}/contract-form`), A.get(`${P}/provinces`), A.get(`${P}/agents`)]); form = f; if (open) { try { open = (await A.get(`${P}/contracts/${open.contract_id}`)).contract; } catch (x) { open = null; } }
      const TD = 'style="padding:8px 6px; border-bottom:1px solid #eef0ee; vertical-align:top;"';
      el.innerHTML = `${head}<p class="muted" style="font-size:14px; margin:-4px 0 10px;">คัดเลือก → ผู้ได้รับคัดเลือกเห็นหน้าสัญญาและลงนาม → ส่วนกลางยืนยัน → มอบเขต</p>${formView()}${selectView(pv.provinces, ag.agents)}
        ${data.contracts.length ? `<div class="panel" style="overflow-x:auto; margin-bottom:12px;"><table style="width:100%; min-width:720px; border-collapse:collapse; font-size:14px;"><thead><tr style="text-align:left;"><th style="padding:6px;">สัญญา</th><th style="padding:6px;">ผู้ผ่านการคัดเลือก</th><th style="padding:6px;">สถานะ</th><th style="padding:6px;">อายุสัญญา</th><th></th></tr></thead><tbody>${data.contracts.map((k) => `<tr><td ${TD}>${e(k.province_name_th)}<div class="muted" style="font-size:13px;">${e(k.contract_no)}</div></td><td ${TD}>${e(k.agent_name)}</td>
          <td ${TD}><span class="badge ${BADGE[k.status]}">${k.territory_id ? "มอบเขตแล้ว" : k.overdue ? "เลยกำหนดส่ง" : e(k.status_th)}</span>${k.status === "offered" ? `<div class="muted" style="font-size:13px;">ส่งภายใน ${day(k.respond_by)}</div>` : k.status_note ? `<div class="muted" style="font-size:13px;">${e(k.status_note)}</div>` : ""}</td><td ${TD}>${day(k.starts_on)} ถึง ${day(k.ends_on)}</td><td ${TD}><button type="button" class="btn btn-ghost btn-sm" data-k="${k.contract_id}">${k.status === "submitted" ? "ตรวจ" : "ดู"}</button></td></tr>`).join("")}</tbody></table></div>` : ""}<div id="ctDetail">${open ? detail(open) : ""}</div>`;
    } catch (x) { el.innerHTML = `<div class="detail-line muted">โหลดสัญญาไม่สำเร็จ: ${e(errText(x))}</div>`; }
  }
  const val = (id) => ($(id) ? $(id).value.trim() : ""); const again = () => { load(); document.dispatchEvent(new CustomEvent("agrolink:contracts-changed")); };
  const DO = {
    edit: async () => { editing = true; }, "close-form": async () => { editing = false; }, shut: async () => { open = null; },
    "save-form": async () => { const vals = {}; el.querySelectorAll("[data-cf]").forEach((i) => { vals[i.dataset.cf] = i.value.trim(); }); await A.put(`${P}/contract-form`, { vals, body: $("cfBody").value }); toast("บันทึกร่างแล้ว"); },
    "approve-form": async () => { await A.post(`${P}/contract-form/approve`, { lawyer_name: val("cfLaw"), lawyer_checked_on: val("cfOn"), ack: $("cfAck").checked }); editing = false; toast("ใช้แบบสัญญานี้แล้ว"); },
    select: async () => { open = (await A.post(`${P}/contracts`, { province_code: val("ctP"), agent_org_id: val("ctA"), starts_on: val("ctS"), respond_by: val("ctR"), target_members: val("ctM"), target_gmv: val("ctG"), scope_label: val("ctSc") })).contract; preset = ""; toast("บันทึกแล้ว ผู้ได้รับคัดเลือกเปิดหน้าสัญญาได้แล้ว"); },
    confirm: async () => { await A.post(`${P}/contracts/${open.contract_id}/confirm`, { signed_on: val("ctOn"), ack: $("ctOk").checked }); toast(open.from_application ? "ลงนามครบแล้ว ออกคำสั่งแต่งตั้งต่อได้" : "ลงนามครบแล้ว มอบเขตได้"); },
    return: async () => { await A.post(`${P}/contracts/${open.contract_id}/return`, { reason: val("ctWhy") }); toast("ส่งกลับให้แก้แล้ว"); }, extend: async () => { await A.post(`${P}/contracts/${open.contract_id}/extend`, { respond_by: val("ctBy") }); toast("เปลี่ยนกำหนดแล้ว"); },
    cancel: async () => { await A.post(`${P}/contracts/${open.contract_id}/cancel`, { reason: val("ctWhy") }); toast("ยกเลิกแล้ว"); },
  };
  el.addEventListener("click", async (ev) => {
    const b = ev.target.closest("button"); if (!b) return; b.disabled = true;
    try {
      if (b.dataset.k) { open = { contract_id: b.dataset.k }; await load(); if ($("ctOne")) $("ctOne").scrollIntoView({ block: "nearest" }); return; }
      if (b.dataset.file) { const w = window.open("", "_blank"); const r = await fetch(`${API_BASE}${P}/contracts/${open.contract_id}/files/${b.dataset.file}`, { headers: { Authorization: `Bearer ${A.getSession().access_token}` } }); if (!r.ok) { if (w) w.close(); throw new Error("เปิดไฟล์ไม่สำเร็จ"); } const u = URL.createObjectURL(await r.blob()); if (w) w.location = u; b.disabled = false; return; }
      if (DO[b.dataset.do]) { await DO[b.dataset.do](); if (["edit", "close-form", "shut", "save-form", "approve-form"].includes(b.dataset.do)) await load(); else again(); return; }
    } catch (x) { toast(errText(x), true); } b.disabled = false;
  });
  el.addEventListener("change", (ev) => { if (ev.target.id === "ctP") $("ctScBox").hidden = !$("ctScBox").dataset.many.split(",").includes(ev.target.value); });
  /** ปุ่ม "คัดเลือกผู้สมัคร" ในตาราง 77 จังหวัด */
  document.addEventListener("agrolink:select-agent", async (ev) => { preset = ev.detail; await load(); const x = $("ctNew"); if (x) x.scrollIntoView({ behavior: "smooth", block: "start" }); });
  document.addEventListener("agrolink:territory-changed", load);
  document.querySelectorAll('[data-page="provincial-agents"]').forEach((b) => b.addEventListener("click", load));
}());
