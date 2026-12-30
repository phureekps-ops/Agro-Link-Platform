// ราคาค่าขนส่งและค่าธรรมเนียมขนส่ง (backend: /admin/transport-pricing · /transport-network · grant_transport_network_p1.sql)
// ทีมงานตั้งช่วงราคาตามระยะทางแยกประเภทรถ · ค่าบริการเพิ่มเติม · อัตราค่าธรรมเนียม (% ขั้นต่ำ สูงสุด รายประเภทงาน/รายผู้ขนส่ง)
// แก้ = ปิดแถวเดิมแล้วเพิ่มแถวใหม่ (เก็บประวัติ) · งานที่ยืนยันแล้วใช้อัตรา ณ วันยืนยัน · ทดลองคำนวณราคาได้ที่ท้ายหน้า
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function transportPricing() {
  const el = document.getElementById("transportPricingAdmin");
  if (!el) return;
  const JOB = { all: "ทุกประเภทงาน", direct: "เรียกรถทั่วไป", local: "เรียกรถในพื้นที่", multi_stop: "เรียกรถหลายจุดรับ-ส่ง", cross_border: "งานข้ามแดน", heavy: "รถหัวลาก (แยกหัว หาง ตู้)", procurement: "ขนส่งจากใบสั่งซื้อ (ข้าว/อาหารสัตว์/ปุ๋ย)", group_buy: "ประมูลรวมออเดอร์" };
  const TIER = { all: "ทุกคัน", regular: "รถประจำ", general: "รถทั่วไป" };
  const BASIS = { freight: "ทั้งยอดค่าขนส่ง", trip: "เฉพาะค่าเที่ยว (ไม่รวมค่าบริการเพิ่มเติม)" };
  const UNIT = { per_trip: "ต่อเที่ยว", per_hour: "ต่อชั่วโมง", per_ton: "ต่อตัน", per_stop: "ต่อจุดส่ง" };
  const ERR = {
    pricing_band_overlap: "ช่วงระยะทางซ้อนกับช่วงที่มีอยู่ของรถประเภทนี้",
    surcharge_code_taken: "รหัสค่าบริการนี้มีอยู่แล้ว",
    fee_rule_exists: "มีอัตราของประเภทงาน/ผู้ขนส่งนี้อยู่แล้ว — กด \"แก้\" ที่แถวเดิม",
    default_fee_rule_required: "อัตราทั่วไป (ทุกประเภทงาน) ปิดไม่ได้ — แก้อัตราแทน (ตั้ง 0% ได้)",
    already_inactive: "แถวนี้ถูกปิดไปแล้ว",
    invalid_input: "ข้อมูลไม่ถูกต้อง",
    no_pricing_rule: "ยังไม่มีราคาของรถประเภทนี้ในช่วงระยะทางนี้",
    invalid_coordinates: "พิกัดไม่ถูกต้อง (ละติจูด 4–22 · ลองจิจูด 96–107)",
    unknown_surcharge: "ไม่พบค่าบริการที่เลือก",
    service_fee_not_ready: "ยังแก้ไม่ได้ ต้องรันไฟล์ SQL ของรุ่นนี้ก่อน",
  };
  const FIELD = { vehicle_class: "ประเภทรถ", min_km: "ต้นช่วง", max_km: "ปลายช่วง", base_price: "ราคาตั้งต้น", price_per_km: "ราคาต่อ กม.",
    code: "รหัส", name_th: "ชื่อ", unit: "หน่วย", amount: "ราคา", fee_percent: "อัตรา %", min_fee: "ขั้นต่ำ", max_fee: "สูงสุด",
    effective_from: "วันเริ่มใช้", note: "หมายเหตุ", carrier_org_id: "ผู้ขนส่ง", job_type: "ประเภทงาน", truck_tier: "แบบรถ",
    promptpay_id: "พร้อมเพย์ (เลข 13 หลัก หรือเบอร์มือถือ 10 หลัก)", promptpay_name: "ชื่อบัญชี", overdue_grace_days: "วันผ่อนผัน (0–90)" };
  let data = null;
  let opts = null;
  let feeCfg = {};
  let history = false;
  let editing = null; // { kind, row }
  const money = (v) => (v === null || v === undefined ? "–" : Number(v).toLocaleString("th-TH", { maximumFractionDigits: 2 }));
  const errText = (e) => {
    const b = (e && e.body) || {};
    if (String(b.field || "").startsWith("rates.")) return "อัตราต้องเป็นตัวเลข 0–20";
    const base = ERR[b.error] || ERR[e && e.message] || (e && e.message) || "ไม่สำเร็จ";
    return b.field ? `${base}: ${FIELD[b.field] || b.field}` : base;
  };
  const opt = (map, sel) => Object.entries(map).map(([k, l]) => `<option value="${k}"${k === sel ? " selected" : ""}>${escapeHtml(l)}</option>`).join("");

  async function load() {
    try {
      [data, opts, feeCfg] = await Promise.all([
        AgroLinkAdminAPI.get(`/admin/transport-pricing${history ? "?history=1" : ""}`),
        AgroLinkAdminAPI.get("/transport-network/pricing-options"),
        AgroLinkAdminAPI.get("/admin/transport-fee-config").catch(() => ({})),
      ]);
      render();
    } catch (err) { el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(errText(err))}</div>`; }
  }

  const status = (r) => (r.active ? "" : ` <span class="badge status-declined">ปิดแล้ว${r.effective_to ? ` ${escapeHtml(r.effective_to)}` : ""}</span>`);
  const actions = (kind, r) => (r.active
    ? `<button type="button" class="btn btn-ghost btn-sm" data-edit="${kind}" data-id="${r.rule_id || r.surcharge_id}">แก้</button>
       <button type="button" class="btn btn-decline btn-sm" data-off="${kind}" data-id="${r.rule_id || r.surcharge_id}">ปิด</button>` : "");
  const tbl = (head, rows) => `<div style="overflow-x:auto;"><table class="data-table" style="width:100%; border-collapse:collapse; font-size:13px;">
      <thead><tr>${head.map((h) => `<th style="text-align:left; padding:6px 8px; border-bottom:1px solid #e5e7eb;">${h}</th>`).join("")}</tr></thead>
      <tbody>${rows || `<tr><td colspan="${head.length}" style="padding:8px; color:#6b7280;">ยังไม่มีข้อมูล</td></tr>`}</tbody></table></div>`;
  /** ค่ารวบรวมสินค้าจากผู้ซื้อ: อัตราเดียว ส่วนกลางตั้ง · 0 = ไม่คิด (backend lib/marketGather.js) */
  function gatherBox() {
    const g = data.gather; if (!g) return ""; const when = (t) => new Date(t).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" }); const past = g.history.filter((r) => !r.active);
    return `<div class="panel" id="tpGather"><div class="detail-line"><strong>ค่ารวบรวมสินค้า</strong> ผู้ซื้อจ่ายเป็น % ของค่าสินค้า เมื่อผู้ซื้อหารถเองและรถไปรับของที่ร้านหรือที่ตู้</div>
        ${g.ready ? `<div class="detail-line">ตอนนี้ ${g.percent > 0 ? `<strong>คิด ${money(g.percent)}%</strong> สินค้า 10,000 บาท ผู้ซื้อจ่าย ${money(g.percent * 100)} บาท` : "<strong>ไม่คิด</strong>"}</div>
        <div class="action-row" role="group" aria-label="เลือกอัตรา">${[0, 1, 2, 3, 5].map((p) => `<button type="button" class="btn btn-ghost btn-sm" data-gather-pick="${p}">${p ? `${p}%` : "ไม่คิด"}</button>`).join("")}</div>
        <div class="form-grid" style="margin-top:8px;"><div class="field"><label for="tpGa">อัตรา (%)</label><input id="tpGa" type="number" step="0.01" min="0" max="20" required value="${g.percent}"></div><div class="field"><label for="tpGaNote">เหตุผลที่แก้ (ไม่บังคับ)</label><input id="tpGaNote" maxlength="500"></div></div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-save-gather>บันทึกค่ารวบรวมสินค้า</button></div>` : '<div class="detail-line" style="color:#9a5b00;">ยังตั้งไม่ได้ ต้องรันไฟล์ grant_market_gather_fee_gf1.sql ก่อน ระหว่างนี้ไม่คิด</div>'}
        <div class="detail-line muted">ร้านที่นำของมาส่งที่คิวรถเองไม่คิด · เงินเป็นของรถขนส่ง รวมกับค่าขนส่งแล้วจึงคิดค่าธรรมเนียม AgroLink · ใช้กับรถที่เรียกหลังบันทึก</div>
        ${past.length ? `<details style="margin-top:8px;"><summary style="cursor:pointer; font-size:13px;">อัตราที่เคยใช้ (${past.length})</summary>${past.map((r) => `<div class="detail-line">${money(r.percent)}% · ${when(r.created_at)} ถึง ${when(r.closed_at)}</div>`).join("")}</details>` : ""}</div>`;
  }
  /** อัตราตามบริการ: แก้ได้ที่นี่ · งานที่ได้ผู้ขนส่งแล้วใช้อัตราที่ล็อกไว้ */
  function serviceBox() {
    const s = data.service_fees; const f = (r) => `<div class="field"><label for="tpSf_${r.key}">${escapeHtml(r.name_th)} (%)</label><input id="tpSf_${r.key}" type="number" step="0.01" min="0" max="20" required data-sf="${r.key}" value="${r.fee_percent}"${s.ready ? "" : " disabled"}></div>`;
    const past = s.history.filter((r) => !r.active); const when = (t) => new Date(t).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" });
    return `<div class="panel" id="tpService"><div class="detail-line"><strong>อัตราตามบริการ</strong> คิดเป็น % ของค่าขนส่งที่ตกลง ไม่รวมเบี้ยประกันสินค้า</div>
        ${s.ready ? "" : '<div class="detail-line" style="color:#9a5b00;">ยังแก้ไม่ได้ ต้องรันไฟล์ grant_transport_service_fee_sf1.sql ก่อน ระหว่างนี้ใช้อัตราที่แสดง</div>'}
        <div class="form-grid" style="margin-top:8px;">${s.rates.map(f).join("")}
          <div class="field"><label for="tpSfNote">เหตุผลที่แก้ (ไม่บังคับ)</label><input id="tpSfNote" maxlength="500"${s.ready ? "" : " disabled"}></div></div>
        <div class="detail-line muted">เที่ยวกลับใช้ก่อนอัตราตามรถ · รถคอกได้อัตรานี้เมื่อขนสินค้าเกษตรและจัดรถคอกจริง · ใช้กับงานที่ได้ผู้ขนส่งหลังบันทึก งานเดิมไม่เปลี่ยน</div>
        ${s.ready ? '<div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-save-sf>บันทึกอัตราตามบริการ</button></div>' : ""}
        ${past.length ? `<details style="margin-top:8px;"><summary style="cursor:pointer; font-size:13px;">อัตราที่เคยใช้ (${past.length})</summary>${past.map((r) => `<div class="detail-line">${escapeHtml(r.name_th)} ${money(r.fee_percent)}% · ${when(r.created_at)} ถึง ${when(r.closed_at)}</div>`).join("")}</details>` : ""}</div>`;
  }
  const inTable = (r) => ["procurement", "group_buy"].includes(r.job_type); const isBase = (r) => r.job_type === "all" && !r.carrier_org_id && (r.truck_tier || "all") === "all";
  /** แถวนี้มีผลกับงานเรียกรถหรือไม่ */
  const useOf = (r) => (inTable(r) ? "ใช้กับงานประเภทนี้" : isBase(r) ? "งานซื้อรวม" : r.before_service ? '<span class="badge status-approved">ใช้ก่อนอัตราตามบริการ</span>' : '<span class="badge status-pending">ยังไม่ใช้กับงานเรียกรถ</span>');
  const td = (v) => `<td style="padding:6px 8px; border-bottom:1px solid #f1f5f9; vertical-align:top;">${v}</td>`;

  function feeForm(r) {
    const x = r || { job_type: "direct", carrier_org_id: "", carrier_name: "", fee_percent: "", min_fee: "", max_fee: "", note: "", fee_basis: "freight", truck_tier: "all", before_service: true };
    return `<div class="panel" data-form="fee" style="margin:8px 0;">
      <div class="detail-line"><strong>${r ? "แก้อัตราค่าธรรมเนียม (ระบบปิดแถวเดิมและเก็บประวัติ)" : "เพิ่มอัตราค่าธรรมเนียม"}</strong></div>
      <div class="form-grid">
        <div class="field"><label>ประเภทงาน</label><select data-f="job_type">${opt(JOB, x.job_type)}</select></div>
        <div class="field"><label>ผู้ขนส่ง (อัตราพิเศษตามสัญญา · ว่าง = ทุกราย)</label>
          <input data-f="carrier_q" list="tpCarrierList" placeholder="พิมพ์ชื่อเพื่อค้นหา" value="${escapeHtml(x.carrier_name || "")}">
          <datalist id="tpCarrierList"></datalist><input type="hidden" data-f="carrier_org_id" value="${escapeHtml(x.carrier_org_id || "")}"></div>
        <div class="field"><label>ใช้กับ</label><select data-f="truck_tier">${opt(TIER, x.truck_tier || "all")}</select></div>
        <div class="field"><label>คิดจาก</label><select data-f="fee_basis">${opt(BASIS, x.fee_basis || "freight")}</select></div>
        <div class="field"><label>อัตรา % (0–20)</label><input type="number" step="0.01" min="0" max="20" data-f="fee_percent" value="${x.fee_percent ?? ""}"></div>
        <div class="field"><label>ขั้นต่ำต่องาน (บาท · ว่าง = ไม่มี)</label><input type="number" step="0.01" min="0" data-f="min_fee" value="${x.min_fee ?? ""}"></div>
        <div class="field"><label>สูงสุดต่องาน (บาท · ว่าง = ไม่มี)</label><input type="number" step="0.01" min="0" data-f="max_fee" value="${x.max_fee ?? ""}"></div>
        <div class="field"><label>วันเริ่มใช้ (ว่าง = วันนี้)</label><input type="date" data-f="effective_from"></div>
        <div class="field full"><label>หมายเหตุ</label><input data-f="note" maxlength="500" value="${escapeHtml(x.note || "")}"></div>
        ${data.service_fees.ready && !(r && isBase(r)) ? `<div class="field full"><label style="display:flex; gap:8px; align-items:flex-start; font-weight:400;"><input type="checkbox" data-f-first ${x.before_service ? "checked" : ""} style="width:auto; margin:3px 0 0;"> ใช้ก่อนอัตราตามบริการในงานเรียกรถ (ไม่ติ๊ก = เก็บไว้เฉย ๆ ยังไม่มีผลกับงานเรียกรถ)</label><div class="hint">อัตรานี้จะแทนทุกบริการของกลุ่มที่เลือก รวมเที่ยวกลับและรถคอก · ต้องระบุผู้ขนส่ง ประเภทงาน หรือแบบรถอย่างน้อยหนึ่งอย่าง</div></div>` : ""}
      </div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-save="fee">บันทึก</button>
        <button type="button" class="btn btn-ghost btn-sm" data-cancel>ยกเลิก</button></div></div>`;
  }
  function bandForm(r) {
    const x = r || { vehicle_class: "6w", min_km: "", max_km: "", base_price: "", price_per_km: "", note: "" };
    return `<div class="panel" data-form="band" style="margin:8px 0;">
      <div class="detail-line"><strong>${r ? "แก้ช่วงราคา (ระบบปิดแถวเดิมและเก็บประวัติ)" : "เพิ่มช่วงราคา"}</strong></div>
      <div class="form-grid">
        <div class="field"><label>ประเภทรถ</label><select data-f="vehicle_class">${opt(data.vehicle_classes, x.vehicle_class)}</select></div>
        <div class="field"><label>ระยะทางมากกว่า (กม.)</label><input type="number" step="0.1" min="0" data-f="min_km" value="${x.min_km ?? ""}"></div>
        <div class="field"><label>ถึง (กม. · ว่าง = ไม่จำกัด)</label><input type="number" step="0.1" min="0" data-f="max_km" value="${x.max_km ?? ""}"></div>
        <div class="field"><label>ราคาตั้งต้นของช่วง (บาท)</label><input type="number" step="0.01" min="0" data-f="base_price" value="${x.base_price ?? ""}"></div>
        <div class="field"><label>บวกต่อ กม. ส่วนที่เกินต้นช่วง (บาท)</label><input type="number" step="0.01" min="0" data-f="price_per_km" value="${x.price_per_km ?? ""}"></div>
        <div class="field"><label>วันเริ่มใช้ (ว่าง = วันนี้)</label><input type="date" data-f="effective_from"></div>
        <div class="field full"><label>หมายเหตุ</label><input data-f="note" maxlength="500" value="${escapeHtml(x.note || "")}"></div>
      </div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-save="band">บันทึก</button>
        <button type="button" class="btn btn-ghost btn-sm" data-cancel>ยกเลิก</button></div></div>`;
  }
  function surForm(r) {
    const x = r || { code: "", name_th: "", unit: "per_trip", amount: "", vehicle_class: "" };
    return `<div class="panel" data-form="sur" style="margin:8px 0;">
      <div class="detail-line"><strong>${r ? "แก้ค่าบริการเพิ่มเติม" : "เพิ่มค่าบริการเพิ่มเติม"}</strong></div>
      <div class="form-grid">
        <div class="field"><label>รหัส (a-z 0-9 _)</label><input data-f="code" maxlength="40" value="${escapeHtml(x.code)}"></div>
        <div class="field"><label>ชื่อที่ผู้ใช้เห็น</label><input data-f="name_th" maxlength="120" value="${escapeHtml(x.name_th)}"></div>
        <div class="field"><label>หน่วย</label><select data-f="unit">${opt(UNIT, x.unit)}</select></div>
        <div class="field"><label>ราคาต่อหน่วย (บาท)</label><input type="number" step="0.01" min="0" data-f="amount" value="${x.amount ?? ""}"></div>
        <div class="field"><label>ใช้กับรถ</label><select data-f="vehicle_class"><option value="">ทุกประเภท</option>${opt(data.vehicle_classes, x.vehicle_class || "")}</select></div>
      </div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-save="sur">บันทึก</button>
        <button type="button" class="btn btn-ghost btn-sm" data-cancel>ยกเลิก</button></div></div>`;
  }

  function render() {
    const osrm = opts.road_distance === "osrm";
    const feeRows = data.fee_rules.map((r) => `<tr>${td(escapeHtml(JOB[r.job_type] || r.job_type) + status(r))}${td(r.carrier_name ? escapeHtml(r.carrier_name) : "ทุกราย")}${td(TIER[r.truck_tier] || "ทุกคัน")}
      ${td(`${money(r.fee_percent)}%${r.fee_basis === "trip" ? " ของค่าเที่ยว" : ""}`)}${td(money(r.min_fee))}${td(money(r.max_fee))}${td(r.active ? useOf(r) : "–")}${td(escapeHtml(r.effective_from || ""))}${td(escapeHtml(r.note || ""))}${td(actions("fee", r))}</tr>`).join("");
    const bandRows = data.pricing_rules.map((r) => `<tr>${td(escapeHtml(r.vehicle_name || r.vehicle_class) + status(r))}
      ${td(`${money(r.min_km)} – ${r.max_km === null ? "ไม่จำกัด" : money(r.max_km)} กม.`)}${td(money(r.base_price))}${td(r.price_per_km ? `+${money(r.price_per_km)}/กม.` : "–")}
      ${td(escapeHtml(r.effective_from || ""))}${td(escapeHtml(r.note || ""))}${td(actions("band", r))}</tr>`).join("");
    const surRows = data.surcharges.map((r) => `<tr>${td(escapeHtml(r.name_th) + status(r))}${td(`<code>${escapeHtml(r.code)}</code>`)}
      ${td(`${money(r.amount)} ${UNIT[r.unit] || r.unit}`)}${td(r.vehicle_class ? escapeHtml(data.vehicle_classes[r.vehicle_class] || r.vehicle_class) : "ทุกประเภท")}${td(actions("sur", r))}</tr>`).join("");
    const vOpts = opts.vehicle_classes.map((v) => `<option value="${v.code}"${v.priced ? "" : " disabled"}>${escapeHtml(v.name_th)}${v.priced ? "" : " (ยังไม่มีราคา)"}</option>`).join("");
    el.innerHTML = `
      <div class="detail-line" style="margin-bottom:10px;">ระยะทางถนน: ${osrm
    ? '<span class="badge status-approved">OSRM พร้อมใช้</span>'
    : '<span class="badge status-pending">ยังไม่ได้ตั้ง OSRM_URL — ใช้ระยะเส้นตรง × 1.3 (ค่าประมาณ)</span>'}
        · <label style="display:inline-flex; align-items:center; gap:6px; font-weight:400;"><input type="checkbox" style="width:auto; margin:0;" id="tpHistory" ${history ? "checked" : ""}> แสดงประวัติ (แถวที่ปิดแล้ว)</label></div>
      <div class="section-title" style="font-size:16px;">💰 อัตราค่าธรรมเนียมขนส่ง (ผู้ขนส่งชำระให้ AgroLink)</div>
      ${gatherBox()}${serviceBox()}
      <div class="detail-line" style="margin-top:12px;"><strong>อัตราเฉพาะและอัตราของงานอื่น</strong></div>
      <p style="font-size:13px; color:var(--gray-500); margin:2px 0 8px;">งานเรียกรถใช้อัตราเฉพาะที่ติ๊ก "ใช้ก่อนอัตราตามบริการ" ก่อน ถ้าไม่มีจึงใช้อัตราตามบริการด้านบน · ถ้าตรงหลายแถว ใช้แถวที่เฉพาะที่สุด: ผู้ขนส่งรายนั้น → ประเภทงาน → รถประจำ/รถทั่วไป ·
        งานซื้อรวมใช้ตารางนี้เสมอ · งานที่ยืนยันแล้วล็อกอัตรา ณ วันยืนยัน แก้อัตราไม่กระทบงานเดิม</p>
      ${tbl(["ประเภทงาน", "ผู้ขนส่ง", "ใช้กับ", "อัตรา", "ขั้นต่ำ (บาท)", "สูงสุด (บาท)", "การใช้งาน", "เริ่มใช้", "หมายเหตุ", ""], feeRows)}
      ${editing && editing.kind === "fee" ? feeForm(editing.row) : `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-add="fee">➕ เพิ่มอัตรา</button></div>`}
      <div class="panel" id="tpFeeCfg" style="margin-top:10px;">
        <div class="detail-line"><strong>การชำระค่าธรรมเนียมของผู้ขนส่ง</strong> — QR พร้อมเพย์ในใบแจ้งยอดรายเดือน · ค้างเกินกำหนด + วันผ่อนผัน → ระงับรับงานใหม่ ·
          ยืนยัน/ปฏิเสธ/ยกเว้นยอดที่หน้า "💳 ค่าธรรมเนียม & ค่าสมาชิก"</div>
        <div class="form-grid">
          <div class="field"><label>พร้อมเพย์ของ AgroLink (เลขผู้เสียภาษี 13 หลัก หรือเบอร์มือถือ)</label><input data-g="promptpay_id" maxlength="13" value="${escapeHtml(feeCfg.promptpay_id || "")}"></div>
          <div class="field"><label>ชื่อบัญชีที่แสดงใต้ QR</label><input data-g="promptpay_name" maxlength="200" value="${escapeHtml(feeCfg.promptpay_name || "")}"></div>
          <div class="field"><label>ผ่อนผันหลังครบกำหนด (วัน)</label><input type="number" min="0" max="90" step="1" data-g="overdue_grace_days" value="${feeCfg.overdue_grace_days ?? 7}"></div>
          <div class="field"><label style="display:inline-flex; align-items:center; gap:6px; font-weight:400; margin-top:22px;"><input type="checkbox" style="width:auto; margin:0;" data-g="block_on_overdue" ${feeCfg.block_on_overdue === false ? "" : "checked"}> ระงับการรับงานใหม่เมื่อค้างเกินกำหนด</label></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-save-cfg>บันทึกการตั้งค่าการชำระ</button></div>
      </div>
      <div class="section-title" style="font-size:16px; margin-top:18px;">🚚 ตารางราคาค่าขนส่งตามระยะทาง</div>
      <p style="font-size:13px; color:var(--gray-500); margin:-6px 0 8px;">ราคา = ราคาตั้งต้นของช่วง + ราคาต่อ กม. × (ระยะทาง − ต้นช่วง) + ค่าบริการเพิ่มเติม ·
        ช่วงนับ "มากกว่าต้นช่วง ถึงปลายช่วง" (ช่วงแรกเริ่ม 0 กม.) · ช่วงของรถประเภทเดียวกันห้ามซ้อนกัน</p>
      ${tbl(["ประเภทรถ", "ช่วงระยะทาง", "ราคาตั้งต้น (บาท)", "ส่วนเกิน", "เริ่มใช้", "หมายเหตุ", ""], bandRows)}
      ${editing && editing.kind === "band" ? bandForm(editing.row) : `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-add="band">➕ เพิ่มช่วงราคา</button></div>`}
      <div class="section-title" style="font-size:16px; margin-top:18px;">➕ ค่าบริการเพิ่มเติม</div>
      ${tbl(["ชื่อ", "รหัส", "ราคา", "ใช้กับรถ", ""], surRows)}
      ${editing && editing.kind === "sur" ? surForm(editing.row) : `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-add="sur">➕ เพิ่มค่าบริการ</button></div>`}
      <div class="section-title" style="font-size:16px; margin-top:18px;">🧮 ทดลองคำนวณราคา</div>
      <div class="panel" id="tpCalc">
        <div class="form-grid">
          <div class="field"><label>ต้นทาง ละติจูด, ลองจิจูด</label><input data-c="from" placeholder="เช่น 13.5476, 100.2747" value="13.5476, 100.2747"></div>
          <div class="field"><label>ปลายทาง ละติจูด, ลองจิจูด</label><input data-c="to" placeholder="เช่น 16.4419, 102.8360" value="13.7563, 100.5018"></div>
          <div class="field"><label>ประเภทรถ</label><select data-c="vehicle">${vOpts}</select></div>
          <div class="field"><label>น้ำหนักสินค้า (ตัน)</label><input type="number" step="0.01" min="0" data-c="tons" value="2"></div>
          <div class="field full"><label>ค่าบริการเพิ่มเติม</label><div>${opts.surcharges.map((s) => `<label style="display:inline-flex; align-items:center; gap:6px; margin:0 14px 6px 0; font-weight:400;">
            <input type="checkbox" style="width:auto; margin:0;" data-c-sur="${escapeHtml(s.code)}"> ${escapeHtml(s.name_th)} (${money(s.amount)} ${UNIT[s.unit] || ""})</label>`).join("") || "–"}</div></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-calc>คำนวณ</button></div>
        <div id="tpCalcOut"></div>
      </div>`;
    const firstPriced = opts.vehicle_classes.find((v) => v.priced);
    if (firstPriced) el.querySelector('[data-c="vehicle"]').value = firstPriced.code;
  }

  /** ผลทดลองคำนวณ: อัตราที่ใช้จริงตอนนี้ + กรณีอื่นของรถประเภทเดียวกัน */
  function calcFees(q) {
    const S = Object.fromEntries(data.service_fees.rates.map((r) => [r.key, r])); const net = (f) => `ค่าธรรมเนียม ${money(f)} · สุทธิ ${money(Math.round((q.freight_price - f) * 100) / 100)}`;
    const line = (label, f) => `<tr>${td(label)}${td(net(f))}</tr>`; const fee = (p) => Math.round(Math.round(q.freight_price * 100) * p / 100) / 100;
    const special = !q.fee.service; const out = [line(`${special ? "อัตราเฉพาะที่ตั้งไว้" : escapeHtml(S[q.fee.service].name_th)} ${money(q.fee.fee_percent)}%`, q.fee.fee_amount)];
    if (q.fee_regular) out.push(line(`ถ้าเป็นรถประจำ ${money(q.fee_regular.fee_percent)}%`, q.fee_regular.fee_amount));
    if (!special) [q.vehicle_class === "pickup" ? "farm_cage" : "", "return_trip"].filter(Boolean).forEach((k) => out.push(line(`ถ้าเป็น${escapeHtml(S[k].name_th)} ${money(S[k].fee_percent)}%`, fee(S[k].fee_percent))));
    return out;
  }

  const val = (form, f) => { const i = form.querySelector(`[data-f="${f}"]`); return i ? i.value.trim() : ""; };
  const findRow = (kind, id) => (kind === "fee" ? data.fee_rules.find((r) => r.rule_id === id)
    : kind === "band" ? data.pricing_rules.find((r) => r.rule_id === id) : data.surcharges.find((r) => r.surcharge_id === id));
  const PATH = { fee: "/admin/transport-fee-rules", band: "/admin/freight-pricing-rules", sur: "/admin/freight-surcharges" };

  async function save(kind, form) {
    let body;
    if (kind === "fee") {
      body = { job_type: val(form, "job_type"), fee_basis: val(form, "fee_basis"), truck_tier: val(form, "truck_tier"), carrier_org_id: val(form, "carrier_org_id") || null, fee_percent: val(form, "fee_percent"),
        min_fee: val(form, "min_fee"), max_fee: val(form, "max_fee"), effective_from: val(form, "effective_from"), note: val(form, "note"), before_service: Boolean(form.querySelector("[data-f-first]")?.checked) };
      if (body.before_service && isBase({ ...body, carrier_org_id: body.carrier_org_id })) { toast("เลือกผู้ขนส่ง ประเภทงาน หรือแบบรถก่อน ถ้าต้องการเปลี่ยนทุกงานให้แก้อัตราตามบริการด้านบน", true); return; }
    } else if (kind === "band") {
      body = { vehicle_class: val(form, "vehicle_class"), min_km: val(form, "min_km") || 0, max_km: val(form, "max_km"), base_price: val(form, "base_price") || 0,
        price_per_km: val(form, "price_per_km") || 0, effective_from: val(form, "effective_from"), note: val(form, "note") };
    } else {
      body = { code: val(form, "code"), name_th: val(form, "name_th"), unit: val(form, "unit"), amount: val(form, "amount"), vehicle_class: val(form, "vehicle_class") || null };
    }
    try {
      if (editing && editing.row) await AgroLinkAdminAPI.put(`${PATH[kind]}/${editing.row.rule_id || editing.row.surcharge_id}`, body);
      else await AgroLinkAdminAPI.post(PATH[kind], body);
      toast("บันทึกแล้ว");
      editing = null;
      await load();
    } catch (err) { toast(errText(err), true); }
  }

  let carrierTimer = null;
  el.addEventListener("input", (e) => {
    const q = e.target.closest('[data-f="carrier_q"]');
    if (!q) return;
    const form = q.closest("[data-form]");
    const hidden = form.querySelector('[data-f="carrier_org_id"]');
    const list = form.querySelector("#tpCarrierList");
    const match = Array.from(list.options).find((o) => o.value === q.value);
    hidden.value = match ? match.dataset.id : (q.value.trim() ? hidden.value : "");
    if (!q.value.trim()) hidden.value = "";
    clearTimeout(carrierTimer);
    carrierTimer = setTimeout(async () => {
      try {
        const rows = await AgroLinkAdminAPI.get(`/admin/transport-carriers?q=${encodeURIComponent(q.value.trim())}`);
        list.innerHTML = rows.map((r) => `<option value="${escapeHtml(r.org_name)}" data-id="${r.org_id}"></option>`).join("");
        const m = rows.find((r) => r.org_name === q.value);
        if (m) hidden.value = m.org_id;
      } catch (err) { /* ignore */ }
    }, 250);
  });

  el.addEventListener("change", (e) => {
    if (e.target.id === "tpHistory") { history = e.target.checked; load(); }
  });

  el.addEventListener("click", async (e) => {
    const t = e.target;
    if (t.closest("[data-add]")) { editing = { kind: t.closest("[data-add]").dataset.add, row: null }; render(); return; }
    if (t.closest("[data-cancel]")) { editing = null; render(); return; }
    const ed = t.closest("[data-edit]");
    if (ed) { editing = { kind: ed.dataset.edit, row: findRow(ed.dataset.edit, ed.dataset.id) }; render(); return; }
    const off = t.closest("[data-off]");
    if (off) {
      if (!confirm("ปิดแถวนี้? (ยังดูได้ในประวัติ)")) return;
      try { await AgroLinkAdminAPI.post(`${PATH[off.dataset.off]}/${off.dataset.id}/deactivate`, {}); toast("ปิดแล้ว"); await load(); } catch (err) { toast(errText(err), true); }
      return;
    }
    if (t.closest("[data-save-cfg]")) {
      const g = (k) => el.querySelector(`[data-g="${k}"]`);
      try {
        feeCfg = await AgroLinkAdminAPI.put("/admin/transport-fee-config", { promptpay_id: g("promptpay_id").value.trim(), promptpay_name: g("promptpay_name").value.trim(),
          overdue_grace_days: Number(g("overdue_grace_days").value), block_on_overdue: g("block_on_overdue").checked });
        toast("บันทึกการตั้งค่าการชำระแล้ว");
      } catch (err) { toast(errText(err), true); }
      return;
    }
    const gp = t.closest("[data-gather-pick]"); if (gp) { el.querySelector("#tpGa").value = gp.dataset.gatherPick; return; }
    const gs = t.closest("[data-save-gather]");
    if (gs) {
      const i = el.querySelector("#tpGa"); if (!i.reportValidity()) return; const p = Number(i.value); if (p === data.gather.percent) { toast("ยังไม่ได้เปลี่ยนอัตรา", true); return; }
      if (!confirm(`${p ? `คิดค่ารวบรวมสินค้าจากผู้ซื้อ ${money(p)}% ของค่าสินค้า` : "เลิกคิดค่ารวบรวมสินค้า"}\nใช้กับรถที่เรียกหลังจากนี้`)) return; gs.disabled = true;
      try { data.gather = await AgroLinkAdminAPI.put("/admin/transport-gather-rate", { percent: p, note: el.querySelector("#tpGaNote").value.trim() }); toast("บันทึกค่ารวบรวมสินค้าแล้ว"); render(); } catch (err) { toast(errText(err), true); gs.disabled = false; }
      return;
    }
    const sf = t.closest("[data-save-sf]");
    if (sf) {
      const rates = {}; let ok = true;
      el.querySelectorAll("[data-sf]").forEach((i) => { if (!i.reportValidity()) ok = false; rates[i.dataset.sf] = i.value; }); if (!ok) return;
      const diff = data.service_fees.rates.filter((r) => Number(rates[r.key]) !== r.fee_percent); if (!diff.length) { toast("ยังไม่ได้เปลี่ยนอัตรา", true); return; }
      if (!confirm(`เปลี่ยนอัตราค่าธรรมเนียม\n${diff.map((r) => `${r.name_th}: ${money(r.fee_percent)}% เป็น ${money(rates[r.key])}%`).join("\n")}\nใช้กับงานที่ได้ผู้ขนส่งหลังจากนี้`)) return;
      sf.disabled = true;
      try { data.service_fees = await AgroLinkAdminAPI.put("/admin/transport-service-fees", { rates, note: el.querySelector("#tpSfNote").value.trim() }); toast("บันทึกอัตราตามบริการแล้ว"); render(); } catch (err) { toast(errText(err), true); sf.disabled = false; }
      return;
    }
    const sv = t.closest("[data-save]");
    if (sv) { await save(sv.dataset.save, sv.closest("[data-form]")); return; }
    if (t.closest("[data-calc]")) {
      const box = el.querySelector("#tpCalc");
      const out = el.querySelector("#tpCalcOut");
      const pt = (s) => { const [lat, lng] = String(s).split(",").map((x) => Number(x.trim())); return { lat, lng }; };
      const body = {
        origin: pt(box.querySelector('[data-c="from"]').value), destination: pt(box.querySelector('[data-c="to"]').value),
        vehicle_class: box.querySelector('[data-c="vehicle"]').value, tons: Number(box.querySelector('[data-c="tons"]').value) || undefined,
        surcharges: Array.from(box.querySelectorAll("[data-c-sur]:checked")).map((c) => ({ code: c.dataset.cSur })),
      };
      out.innerHTML = '<div class="loading-line">กำลังคำนวณ…</div>';
      try {
        const q = await AgroLinkAdminAPI.post("/transport-network/freight/calculate", body);
        out.innerHTML = `<div class="detail-line" style="margin-top:8px;">ระยะทางถนน <strong>${money(q.route.distance_km)} กม.</strong> · ประมาณ ${money(q.route.duration_min)} นาที
            ${q.estimate ? '<span class="badge status-pending">ค่าประมาณ (ไม่ได้ใช้ OSRM)</span>' : '<span class="badge status-approved">OSRM</span>'}</div>
          ${tbl(["รายการ", "บาท"], [
    `<tr>${td(`ราคาตั้งต้น (${escapeHtml(q.vehicle_name)} ช่วง ${money(q.rule.min_km)}–${q.rule.max_km === null ? "ไม่จำกัด" : money(q.rule.max_km)} กม.)`)}${td(money(q.base_price))}</tr>`,
    q.distance_charge ? `<tr>${td(`ส่วนเกินต้นช่วง ${money(q.rule.price_per_km)}/กม.`)}${td(money(q.distance_charge))}</tr>` : "",
    ...q.surcharges.map((s) => `<tr>${td(`${escapeHtml(s.name_th)} × ${money(s.qty)}`)}${td(money(s.amount))}</tr>`),
    `<tr>${td("<strong>ค่าขนส่ง (ผู้ว่าจ้างจ่ายผู้ขนส่ง)</strong>")}${td(`<strong>${money(q.freight_price)}</strong>`)}</tr>`,
    ...calcFees(q),
  ].join(""))}`;
      } catch (err) { out.innerHTML = `<div class="empty-state">${escapeHtml(errText(err))}</div>`; }
    }
  });

  document.querySelectorAll('[data-page="transport-pricing"]').forEach((b) => b.addEventListener("click", () => { editing = null; load(); }));
  load();
}());
