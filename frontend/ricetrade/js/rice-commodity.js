// ระบบจัดซื้อสินค้าเกษตร F1 (grant_feed_procurement_f1.sql) — ทะเบียนสินค้า · โรงงานผู้ซื้อ · พยากรณ์ความต้องการรายเดือน ·
// สินค้าพร้อมขายของผู้ขาย · ค้นหาแหล่งสินค้า
// โหลดก่อน dashboard.js — เรียกตัวช่วยของ dashboard.js (API, ME, POINTS, esc, num, money, dt, dOnly, toast, run, errText, table, badge) ตอนถูกเรียกเท่านั้น

const COM_ERR = {
  commodity_not_found: "เลือกสินค้า", unit_not_supported: "สินค้านี้ไม่รองรับหน่วยที่เลือก", invalid_subtypes: "ประเภทผู้ขายไม่ถูกต้อง",
  invalid_factory_type: "เลือกประเภทโรงงาน", production_exceeds_capacity: "ปริมาณผลิตต่อเดือนต้องไม่เกินกำลังการผลิต",
  invalid_production_capacity_tpm: "กำลังการผลิตไม่ถูกต้อง", invalid_storage_capacity_t: "ความจุคลังไม่ถูกต้อง", invalid_monthly_production_t: "ปริมาณผลิตไม่ถูกต้อง",
  receiving_point_not_found: "ไม่พบโรงงาน/จุดรับสินค้า", invalid_available_qty: "กรอกปริมาณพร้อมขาย", invalid_expected_qty: "ปริมาณคาดการณ์ไม่ถูกต้อง",
  invalid_moq_qty: "ปริมาณขั้นต่ำไม่ถูกต้อง", invalid_warehouse_location: "กรอกคลัง/ที่ตั้งสินค้า", invalid_price_indication: "ราคาชี้นำไม่ถูกต้อง",
  listing_not_found: "ไม่พบประกาศ (หรือปิดแล้ว)", invalid_forecast_month: "เลือกเดือน", forecast_month_in_past: "เลือกเดือนปัจจุบันหรืออนาคต",
  factory_required: "เลือกโรงงาน (เพิ่มที่เมนูโรงงาน / จุดรับสินค้า)", invalid_est_qty: "กรอกปริมาณที่คาดว่าจะใช้",
  invalid_min_qty: "ขั้นต่ำต้องไม่เกินปริมาณที่คาดว่าจะใช้", invalid_max_qty: "สูงสุดต้องไม่น้อยกว่าปริมาณที่คาดว่าจะใช้",
  invalid_target_price: "ราคาเป้าหมายไม่ถูกต้อง", invalid_required_by: "วันที่ต้องการรับต้องอยู่ในหรือหลังเดือนที่พยากรณ์",
  forecast_exists: "มีพยากรณ์ของโรงงาน/สินค้า/เกรด/เดือนนี้แล้ว — แก้ไขรายการเดิมแทน", forecast_not_found: "ไม่พบพยากรณ์",
  forecast_locked: "พยากรณ์นี้เผยแพร่หรือปิดแล้ว แก้ไม่ได้", invalid_forecast_status: "สถานะไม่อนุญาตให้ทำรายการนี้",
};
const SUBTYPE_TH = { importer: "ผู้นำเข้า", wholesaler: "ผู้ค้าส่ง", processor: "โรงงานแปรรูป", farmer_group: "กลุ่มเกษตรกร", collector: "ผู้รวบรวม", trader: "ผู้ค้า/เทรดเดอร์", other: "อื่น ๆ" };
const FACTORY_TH = { feed_mill: "โรงงานอาหารสัตว์", integrated_livestock: "ปศุสัตว์ครบวงจร", farm_feed: "ฟาร์มผลิตอาหารสัตว์ใช้เอง", rice_packing: "โรงงานบรรจุข้าว", processing_plant: "โรงงานแปรรูป", export_warehouse: "คลังส่งออก", other: "อื่น ๆ" };
const FCSTATE = { draft: ["ร่าง", "status-pending"], approved: ["อนุมัติแล้ว", "status-approved"], published: ["เผยแพร่แล้ว", "status-active"], closed: ["ปิดแล้ว", "status-declined"] };
const LSTATE = { active: ["เปิดอยู่", "status-approved"], paused: ["พักไว้", "status-pending"], closed: ["ปิดแล้ว", "status-declined"] };
const SUPROLE_TH = { Mill: "โรงสี", Cooperative: "สหกรณ์", RiceCollector: "ลานรับซื้อพืชผล", FeedSupplier: "ผู้ขายวัตถุดิบอาหารสัตว์", InputSupplier: "ผู้จำหน่ายสินค้า/ปัจจัยการผลิต" };
// กลุ่มสินค้า (ทะเบียนสินค้า F1 · ปุ๋ย P1) — ใช้ต่อท้ายชื่อในรายการเลือกสินค้า
const DOMAIN_SUFFIX = { rice: " (ข้าว)", feed: " (วัตถุดิบอาหารสัตว์)", fertilizer: " (ปุ๋ย)", other: "" };
const tons = (n) => `${num(n, 3)} ตัน`;
const monthTh = (ym) => new Date(`${ym}-01T00:00:00`).toLocaleDateString("th-TH", { month: "short", year: "2-digit" });
let COMMODITIES = [];
const comById = (id) => COMMODITIES.find((c) => c.commodity_id === id);
const unitOptions = (c, sel) => (c ? c.units.map((u) => `<option value="${esc(u.unit_code)}"${u.unit_code === sel ? " selected" : ""}>${esc(u.name_th)}${u.unit_code === "ton" ? "" : ` (= ${num(u.tons_per_unit, 6)} ตัน)`}</option>`).join("") : "");
const commodityOptions = (withAll) => (withAll ? '<option value="">— ทุกสินค้า —</option>' : "") + COMMODITIES.map((c) => `<option value="${esc(c.commodity_id)}">${esc(c.name_th)}${DOMAIN_SUFFIX[c.domain] || ""}</option>`).join("");
// Use only active feed commodities from the server, never labels supplied in a link.
function feedChoice(page) {
  const q = new URLSearchParams(location.search);
  if (q.get('feedPage') !== page && !(q.has('feedPage') && ['produce','starch','palm'].includes(q.get('factory')))) return null;
  const items = COMMODITIES.filter(c => q.get('factory') === 'palm' ? c.code === 'PRODUCE-PALM-FFB' : q.get('factory') === 'produce' ? ['PRODUCE-VEG','PRODUCE-FRUIT'].includes(c.code) : q.get('factory') === 'starch' ? c.code === 'CASSAVA-FRESH' : c.domain === 'feed');
  return q.has('material') ? items.find(c => c.commodity_id === q.get('material')) || null : items[0] || null;
}
async function loadCommodities() {
  if (COMMODITIES.length) return;
  COMMODITIES = await API.get("/ricetrade/commodities");
  // ข้าวมีหน้าความต้องการซื้อ/ล็อตเฉพาะของตนอยู่แล้ว — ฟอร์มใหม่เรียงวัตถุดิบอาหารสัตว์ก่อน
  COMMODITIES.sort((a, b) => (a.domain === "rice") - (b.domain === "rice") || a.sort_order - b.sort_order);
}

// ---------------------------------------------------------------- ผู้ซื้อ: ข้อมูลโรงงาน
async function loadFactories() {
  const el = document.getElementById("factoryList");
  try {
    const list = await API.get("/ricetrade/factories");
    el.innerHTML = list.filter((p) => p.active).length ? list.filter((p) => p.active).map((p) => {
      const k = esc(p.point_id);
      return `
      <div class="rt-sub">
        <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;"><strong>${esc(p.name)} — จ.${esc(p.province)}</strong>
          <span>${p.factory_type ? `<span class="rt-chip">${esc(FACTORY_TH[p.factory_type])}</span>` : '<span class="badge status-pending">ยังไม่กรอกข้อมูลโรงงาน</span>'}</span></div>
        ${p.factory_type ? `<div class="detail-line muted">กำลังผลิต ${p.production_capacity_tpm ? tons(p.production_capacity_tpm) : "-"}/เดือน · ผลิตจริง ${p.monthly_production_t ? tons(p.monthly_production_t) : "-"}/เดือน · ความจุคลัง ${p.storage_capacity_t ? tons(p.storage_capacity_t) : "-"} · รับเข้า ${p.unload_tons_per_day ? tons(p.unload_tons_per_day) : "-"}/วัน${p.procurement_contact ? ` · จัดซื้อ: ${esc(p.procurement_contact)}` : ""}</div>` : ""}
        <div class="form-grid">
          <div class="field"><label>ประเภทโรงงาน</label><select data-fa="type" data-k="${k}">${Object.entries(FACTORY_TH).map(([v, l]) => `<option value="${v}"${(p.factory_type || (["starch","produce","palm"].includes(new URLSearchParams(location.search).get("factory")) ? "processing_plant" : "")) === v ? " selected" : ""}>${l}</option>`).join("")}</select></div>
          <div class="field"><label>กำลังการผลิต (ตัน/เดือน)</label><input type="number" min="1" step="0.01" value="${p.production_capacity_tpm == null ? "" : Number(p.production_capacity_tpm)}" data-fa="cap" data-k="${k}"></div>
          <div class="field"><label>ผลิตจริง (ตัน/เดือน)</label><input type="number" min="0" step="0.01" value="${p.monthly_production_t == null ? "" : Number(p.monthly_production_t)}" data-fa="prod" data-k="${k}"></div>
          <div class="field"><label>ความจุคลังวัตถุดิบ (ตัน)</label><input type="number" min="1" step="0.01" value="${p.storage_capacity_t == null ? "" : Number(p.storage_capacity_t)}" data-fa="storage" data-k="${k}"></div>
          <div class="field"><label>ผู้ติดต่อฝ่ายจัดซื้อ</label><input type="text" maxlength="200" value="${esc(p.procurement_contact || "")}" data-fa="contact" data-k="${k}"></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-fa-save="${k}">บันทึกข้อมูลโรงงาน</button></div>
      </div>`;
    }).join("") : '<div class="empty-state">เพิ่มโรงงาน/จุดรับสินค้าด้านล่างก่อน</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
document.getElementById("factoryList").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-fa-save]");
  if (!b) return;
  const k = b.dataset.faSave;
  const f = (n) => document.querySelector(`[data-fa="${n}"][data-k="${CSS.escape(k)}"]`).value.trim();
  const n = (v) => (v === "" ? null : Number(v));
  await run(b, () => API.put(`/ricetrade/factories/${k}`, {
    factory_type: f("type"), production_capacity_tpm: n(f("cap")), monthly_production_t: n(f("prod")), storage_capacity_t: n(f("storage")), procurement_contact: f("contact"),
  }), "บันทึกข้อมูลโรงงานแล้ว", loadFactories);
});

// ---------------------------------------------------------------- ผู้ซื้อ: พยากรณ์ความต้องการ
let FORECASTS = [];
function fcCommodityChanged(unitSel) {
  const c = comById(document.getElementById("fcCommodity").value);
  document.getElementById("fcUnit").innerHTML = unitOptions(c, unitSel || "ton");
  document.getElementById("fcSpec").innerHTML = c && c.spec ? `แม่แบบคุณภาพ ${esc(c.spec.spec_code)}: ${c.spec.parameters.map((p) => `${esc(p.name)} (${esc(p.unit)})`).join(" · ")}` : "";
}
async function initForecast() {
  await loadCommodities();
  const y = Number(new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 4));
  // ค่าเริ่มต้น = ปีของเดือนหน้า (ธันวาคมจะพยากรณ์ปีถัดไปเป็นหลัก)
  const nextMonth = new Date(Date.now() + 7 * 3600e3); nextMonth.setUTCDate(1); nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  document.getElementById("fcYear").innerHTML = [y, y + 1].map((v) => `<option value="${v}"${v === nextMonth.getUTCFullYear() ? " selected" : ""}>${v + 543}</option>`).join("");
  document.getElementById("fcCommodity").innerHTML = commodityOptions(false);
  const material = feedChoice('forecast') || ExportPortal.material('forecast', COMMODITIES);
  if (material) {
    document.getElementById('fcCommodity').value = material.commodity_id;
    document.getElementById('fcMonth').value = nextMonth.toISOString().slice(0,7);
  }
  document.getElementById("fcMonth").min = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 7);
  fcCommodityChanged();
  await loadForecasts();
}
function fcPoints() {
  document.getElementById("fcPoint").innerHTML = (POINTS || []).length ? POINTS.map((p) => `<option value="${esc(p.point_id)}">${esc(p.name)} — จ.${esc(p.province)}</option>`).join("")
    : '<option value="">— เพิ่มโรงงานที่เมนู "🏭 โรงงาน / จุดรับสินค้า" ก่อน —</option>';
}
async function loadForecasts() {
  fcPoints();
  const year = document.getElementById("fcYear").value;
  const el = document.getElementById("fcList");
  try {
    const [list, sum] = await Promise.all([API.get(`/ricetrade/forecasts?year=${year}`), API.get(`/ricetrade/forecasts/summary?year=${year}`)]);
    FORECASTS = list;
    // สรุป: แถว = สินค้า · คอลัมน์ = เดือน (ตัน)
    const months = [...new Set(sum.by_month.map((r) => r.month))];
    const coms = [...new Set(sum.by_month.map((r) => r.commodity_name))];
    const cell = (m, c) => { const r = sum.by_month.find((x) => x.month === m && x.commodity_name === c); return r ? num(r.est_tons, 0) : ""; };
    const totalValue = sum.by_month.reduce((s, r) => s + Number(r.est_value || 0), 0);
    document.getElementById("fcSummary").innerHTML = months.length ? `
      <div class="detail-line" style="font-weight:700; margin-top:8px;">สรุปปริมาณที่คาดว่าจะใช้ (ตัน) — ทุกโรงงาน · มูลค่าตามราคาเป้าหมาย ${money(totalValue)} บาท</div>
      ${table(["วัตถุดิบ", ...months.map(monthTh), "รวม"], coms.map((c) => [esc(c), ...months.map((m) => cell(m, c)),
    `<strong>${num(sum.by_month.filter((r) => r.commodity_name === c).reduce((s, r) => s + Number(r.est_tons), 0), 0)}</strong>`]))}
      ${sum.by_factory.length > 1 ? `<div class="detail-line" style="font-weight:700; margin-top:8px;">รายโรงงาน</div>${table(["โรงงาน", "วัตถุดิบ", "ตันรวม", "จำนวนเดือน", "มูลค่าเป้าหมาย"], sum.by_factory.map((r) => [esc(r.factory_name), esc(r.commodity_name), num(r.est_tons, 0), r.months, r.est_value ? money(r.est_value) : "-"]))}` : ""}` : "";
    el.innerHTML = list.length ? `<div class="detail-line" style="font-weight:700; margin-top:10px;">รายการพยากรณ์</div>${table(["เดือน", "โรงงาน", "วัตถุดิบ", "ปริมาณ", "ช่วง (ตัน)", "ราคาเป้าหมาย", "สถานะ", "ประกาศซื้อ / สัญญา / ส่งแล้ว (ตัน)", ""], list.map((f) => [
      monthTh(f.forecast_month), esc(f.factory_name), `${esc(f.commodity_name)}${f.grade ? `<br><span class="muted">${esc(f.grade)}</span>` : ""}`,
      `${num(f.est_qty, 3)} ${esc((comById(f.commodity_id) || { units: [] }).units.find((u) => u.unit_code === f.unit_code)?.name_th || f.unit_code)}${f.unit_code !== "ton" ? `<br><span class="muted">= ${tons(f.est_tons)}</span>` : ""}`,
      f.min_tons || f.max_tons ? `${f.min_tons ? num(f.min_tons, 0) : "-"} – ${f.max_tons ? num(f.max_tons, 0) : "-"}` : "-",
      f.target_price ? `${money(f.target_price)}<br><span class="muted">มูลค่า ${money(f.est_value)}</span>` : "-",
      `${badge(FCSTATE, f.status)}${f.revision > 1 ? `<br><span class="muted">ฉบับที่ ${f.revision}</span>` : ""}`,
      f.published_round_no ? `${esc(f.published_round_no)}${f.published_round_status === "cancelled" ? ' <span class="rt-flag">(ยกเลิก)</span>' : ""}<br>${num(f.published_tons, 0)} / ${num(f.contracted_tons, 0)} / ${num(f.delivered_tons, 0)}` : "-",
      ["draft", "approved"].includes(f.status) || (f.status === "published" && f.published_round_status === "cancelled") ? `${f.status === "approved" || f.status === "published" ? `<button type="button" class="btn btn-primary btn-sm" data-fc-publish="${esc(f.forecast_id)}">เผยแพร่เป็นความต้องการซื้อ</button>` : ""}
        ${f.status === "published" ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-fc-edit="${esc(f.forecast_id)}">แก้ไข</button>`}
        ${f.status === "draft" ? `<button type="button" class="btn btn-approve btn-sm" data-fc-approve="${esc(f.forecast_id)}">อนุมัติ</button>` : ""}
        <button type="button" class="btn btn-decline btn-sm" data-fc-close="${esc(f.forecast_id)}">ปิด</button>` : "",
    ]))}` : '<div class="empty-state">ยังไม่มีพยากรณ์ในปีนี้</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
function fcReset() {
  document.getElementById("fcForm").reset();
  document.getElementById("fcId").value = "";
  document.getElementById("fcSubmit").textContent = "บันทึกพยากรณ์ (ร่าง)";
  document.getElementById("fcCancel").hidden = true;
  fcPoints();
  fcCommodityChanged();
}
document.getElementById("fcCommodity").addEventListener("change", () => fcCommodityChanged());
document.getElementById("fcYear").addEventListener("change", loadForecasts);
document.getElementById("fcCancel").addEventListener("click", fcReset);
document.getElementById("fcForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  const n = (id) => (v(id) === "" ? null : Number(v(id)));
  const id = v("fcId");
  const body = {
    point_id: v("fcPoint"), commodity_id: v("fcCommodity"), grade: v("fcGrade"), forecast_month: v("fcMonth"), unit_code: v("fcUnit"),
    est_qty: n("fcEst"), min_qty: n("fcMin"), max_qty: n("fcMax"), target_price: n("fcPrice"), required_by: v("fcBy") || null, quality_note: v("fcQuality"), note: v("fcNote"),
  };
  // แสดงปีของรายการที่บันทึก
  if (body.forecast_month && document.querySelector(`#fcYear option[value="${body.forecast_month.slice(0, 4)}"]`)) document.getElementById("fcYear").value = body.forecast_month.slice(0, 4);
  const r = await run(e.submitter, () => (id ? API.put(`/ricetrade/forecasts/${id}`, body) : API.post("/ricetrade/forecasts", body)),
    (x) => (id ? `แก้ไขแล้ว (ฉบับที่ ${x.revision}) — กดอนุมัติอีกครั้ง` : "บันทึกพยากรณ์แล้ว (ร่าง)"), loadForecasts);
  if (r) fcReset();
  if (e.submitter) e.submitter.disabled = false;
});
document.getElementById("fcList").addEventListener("click", async (e) => {
  let b;
  if ((b = e.target.closest("[data-fc-edit]"))) {
    const f = FORECASTS.find((x) => x.forecast_id === b.dataset.fcEdit);
    const set = (id, val) => { document.getElementById(id).value = val == null ? "" : val; };
    set("fcId", f.forecast_id); set("fcPoint", f.point_id); set("fcCommodity", f.commodity_id); fcCommodityChanged(f.unit_code);
    set("fcGrade", f.grade); set("fcMonth", f.forecast_month); set("fcEst", Number(f.est_qty)); set("fcMin", f.min_qty == null ? "" : Number(f.min_qty));
    set("fcMax", f.max_qty == null ? "" : Number(f.max_qty)); set("fcPrice", f.target_price == null ? "" : Number(f.target_price)); set("fcBy", f.required_by);
    set("fcQuality", f.quality_note); set("fcNote", f.note);
    document.getElementById("fcSubmit").textContent = f.status === "approved" ? "บันทึกเป็นฉบับแก้ไขใหม่ (กลับเป็นร่าง)" : "บันทึกการแก้ไข";
    document.getElementById("fcCancel").hidden = false;
    document.getElementById("fcForm").scrollIntoView({ behavior: "smooth" });
  } else if ((b = e.target.closest("[data-fc-approve]"))) {
    await run(b, () => API.post(`/ricetrade/forecasts/${b.dataset.fcApprove}/approve`, {}), "อนุมัติพยากรณ์แล้ว", loadForecasts);
  } else if ((b = e.target.closest("[data-fc-close]"))) {
    if (!confirm("ปิดพยากรณ์นี้? (ไม่นับในยอดรวมอีก)")) return;
    await run(b, () => API.post(`/ricetrade/forecasts/${b.dataset.fcClose}/close`, {}), "ปิดพยากรณ์แล้ว", loadForecasts);
  }
});

// ---------------------------------------------------------------- ผู้ซื้อ: ค้นหาแหล่งสินค้า
async function initSources() {
  await loadCommodities();
  document.getElementById("srcCommodity").innerHTML = commodityOptions(true);
  const material = feedChoice('sources') || ExportPortal.material('sources', COMMODITIES);
  if (material) document.getElementById('srcCommodity').value = material.commodity_id;
  await searchSources();
}
async function searchSources() {
  const el = document.getElementById("srcList");
  const q = new URLSearchParams({ commodity_id: document.getElementById("srcCommodity").value, province: document.getElementById("srcProvince").value.trim() });
  try {
    const list = await API.get(`/ricetrade/supply?${q}`);
    SRC_LIST = list;
    el.innerHTML = list.length ? cardTable(["สินค้า", "ผู้ขาย", "พร้อมขาย", "คาดว่าจะมี", "ขั้นต่ำ", "ราคาชี้นำ (บาท/ตัน)", "ที่ตั้ง", "คุณภาพ / แหล่งผลิต", ""], list.map((l) => [
      `<strong>${esc(l.commodity_name)}</strong>${l.grade ? `<br><span class="muted">${esc(l.grade)}</span>` : ""}`,
      `${esc(l.supplier_name)}<br><span class="muted">${[...(l.supplier_roles || []).map((r) => SUPROLE_TH[r] || r), ...(l.supplier_subtypes || []).map((s) => SUBTYPE_TH[s] || s)].join(" · ")}</span>`,
      tons(l.available_tons), l.expected_tons ? tons(l.expected_tons) : "-", l.moq_tons ? tons(l.moq_tons) : "-",
      l.price_indication ? `${money(l.price_indication)}<br><span class="muted">${l.price_basis === "delivered" ? "ส่งถึง" : "หน้าคลัง"}</span>` : "-",
      `${esc(l.warehouse_location)}<br><span class="muted">จ.${esc(l.province)}${l.available_from ? ` · ตั้งแต่ ${dOnly(l.available_from)}` : ""}</span>`,
      `${esc(l.quality_certificate || "-")}${l.production_source ? `<br><span class="muted">${esc(l.production_source)}</span>` : ""}`,
      `<button type="button" class="btn btn-primary btn-sm" data-dp-open="${esc(l.listing_id)}">ซื้อตรง</button>`,
    ])) : '<div class="empty-state">ยังไม่พบสินค้าตามเงื่อนไข</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
document.getElementById("srcSearch").addEventListener("click", searchSources);

// ---------------------------------------------------------------- ผู้ขาย: ประเภทผู้ขาย + สินค้าพร้อมขาย
let LISTINGS = [];
function supCommodityChanged(unitSel) {
  const item = comById(document.getElementById('supCommodity').value);
  const example = new Map([['PRODUCE-PALM-OIL','น้ำมันปาล์มดิบ ระบุเกรดและวิธีส่งมอบ'],['PRODUCE-PALM-MEAL','กากปาล์ม ระบุชนิด ความชื้น และขนาดบรรจุ'],['PRODUCE-CANNED','สับปะรดกระป๋อง 565 กรัม'],['PRODUCE-FROZEN','ทุเรียนหมอนทองแช่แข็ง 1 กก.'],['PRODUCE-PICKLED','แตงกวาดอง 500 กรัม'],['PRODUCE-DRIED','มะม่วงอบแห้ง 100 กรัม']]).get(item?.code);
  document.querySelector('label[for="supGrade"]').textContent=example?'ชื่อสินค้า เกรด และขนาดบรรจุ':'เกรด';
  document.getElementById('supGrade').required=!!example;
  document.getElementById('supGrade').placeholder = example || (item?.code==='CASSAVA-PULP' ? 'กากมันสดหรือแห้ง และความชื้น' :
    item?.code==='CASSAVA-STARCH' ? 'เกรดแป้งและความชื้น' : '');
  document.getElementById("supUnit").innerHTML = unitOptions(item, unitSel || (example ? "kg" : "ton"));
}
const palmSaleCode = new Map([['oil','PRODUCE-PALM-OIL'],['meal','PRODUCE-PALM-MEAL']]).get(new URLSearchParams(location.search).get('palmSale'));
const starchSaleCode = new Map([['pulp','CASSAVA-PULP'],['starch','CASSAVA-STARCH']]).get(new URLSearchParams(location.search).get('starchSale'));
const produceSaleCode = new Map([['canned','PRODUCE-CANNED'],['frozen','PRODUCE-FROZEN'],['pickled','PRODUCE-PICKLED'],['dried','PRODUCE-DRIED']]).get(new URLSearchParams(location.search).get('produceSale'));
function presetFactorySale() {
  if (!palmSaleCode && !starchSaleCode && !produceSaleCode) return;
  const product = COMMODITIES.find(c=>c.code===(palmSaleCode || produceSaleCode || starchSaleCode));
  const select = document.getElementById('supCommodity');
  select.required=true;
  if (!product) {
    select.selectedIndex=-1;
    toast('ยังไม่พบสินค้าที่เลือกในรายการ กรุณาตรวจสอบก่อนลงประกาศ',true);
    return;
  }
  select.value=product.commodity_id;
}
async function initSupply() {
  await loadCommodities();
  document.getElementById("supCommodity").innerHTML = commodityOptions(false);
  presetFactorySale();
  supCommodityChanged();
  const prof = await API.get("/ricetrade/supplier-profile").catch(() => ({ subtypes: [] }));
  document.getElementById("profileTypes").innerHTML = Object.entries(SUBTYPE_TH).map(([k, l]) => `<label style="display:inline-flex; gap:6px; align-items:center;"><input type="checkbox" data-subtype="${k}" style="width:auto;"${prof.subtypes.includes(k) ? " checked" : ""}> ${l}</label>`).join("");
  document.getElementById("profileDesc").value = prof.description || "";
  await loadListings();
}
async function loadListings() {
  const el = document.getElementById("supList");
  try {
    LISTINGS = await API.get("/ricetrade/supply/mine");
    FEED_LISTINGS = LISTINGS; // ใช้เลือกตอนเสนอขาย (rice-feed.js)
    el.innerHTML = LISTINGS.length ? table(["สินค้า", "พร้อมขาย", "คาดว่าจะมี", "ขั้นต่ำ", "ราคาชี้นำ", "ที่ตั้ง", "สถานะ", ""], LISTINGS.map((l) => [
      `<strong>${esc(l.commodity_name)}</strong>${l.grade ? `<br><span class="muted">${esc(l.grade)}</span>` : ""}`,
      `${num(l.available_qty, 3)} ${esc(l.unit_code === "ton" ? "ตัน" : l.unit_code)}${l.unit_code !== "ton" ? `<br><span class="muted">= ${tons(l.available_tons)}</span>` : ""}`,
      l.expected_tons ? tons(l.expected_tons) : "-", l.moq_tons ? tons(l.moq_tons) : "-",
      l.price_indication ? `${money(l.price_indication)} ${l.price_basis === "delivered" ? "(ส่งถึง)" : "(หน้าคลัง)"}` : "-",
      `${esc(l.warehouse_location)}<br><span class="muted">จ.${esc(l.province)}</span>`, badge(LSTATE, l.status),
      l.status === "closed" ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-sl-edit="${esc(l.listing_id)}">แก้ไข</button>
        <button type="button" class="btn btn-ghost btn-sm" data-sl-status="${l.status === "active" ? "paused" : "active"}" data-k="${esc(l.listing_id)}">${l.status === "active" ? "พัก" : "เปิด"}</button>
        <button type="button" class="btn btn-decline btn-sm" data-sl-status="closed" data-k="${esc(l.listing_id)}">ปิด</button>`,
    ])) : '<div class="empty-state">ยังไม่มีประกาศ — เพิ่มด้านบน</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
function supReset() {
  document.getElementById("supForm").reset();
  document.getElementById("supId").value = "";
  document.getElementById("supSubmit").textContent = "ประกาศสินค้า";
  document.getElementById("supCancel").hidden = true;
  presetFactorySale();
  supCommodityChanged();
}
document.getElementById("supCommodity").addEventListener("change", () => supCommodityChanged());
document.getElementById("supCancel").addEventListener("click", supReset);
document.getElementById("profileSave").addEventListener("click", async (e) => {
  const b = e.currentTarget;
  await run(b, () => API.put("/ricetrade/supplier-profile", {
    subtypes: Array.from(document.querySelectorAll("[data-subtype]")).filter((c) => c.checked).map((c) => c.dataset.subtype), description: document.getElementById("profileDesc").value.trim(),
  }), "บันทึกประเภทผู้ขายแล้ว");
  b.disabled = false;
});
document.getElementById("supForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = (id) => document.getElementById(id).value.trim();
  const n = (id) => (v(id) === "" ? null : Number(v(id)));
  const id = v("supId");
  const body = {
    commodity_id: v("supCommodity"), grade: v("supGrade"), unit_code: v("supUnit"), available_qty: n("supAvail"), expected_qty: n("supExpected"), moq_qty: n("supMoq"),
    price_indication: n("supPrice"), price_basis: v("supBasis"), available_from: v("supFrom") || null, warehouse_location: v("supLocation"), province: v("supProvince"),
    quality_certificate: v("supCert"), production_source: v("supSource"), note: v("supNote"),
  };
  const r = await run(e.submitter, () => (id ? API.put(`/ricetrade/supply/${id}`, body) : API.post("/ricetrade/supply", body)),
    (x) => `${id ? "แก้ไข" : "ประกาศ"}แล้ว — ${x.commodity_name} พร้อมขาย ${tons(x.available_tons)}`, loadListings);
  if (r) supReset();
  if (e.submitter) e.submitter.disabled = false;
});
document.getElementById("supList").addEventListener("click", async (e) => {
  let b;
  if ((b = e.target.closest("[data-sl-edit]"))) {
    const l = LISTINGS.find((x) => x.listing_id === b.dataset.slEdit);
    const set = (id, val) => { document.getElementById(id).value = val == null ? "" : val; };
    set("supId", l.listing_id); set("supCommodity", l.commodity_id); supCommodityChanged(l.unit_code); set("supGrade", l.grade);
    set("supAvail", Number(l.available_qty)); set("supExpected", l.expected_qty == null ? "" : Number(l.expected_qty)); set("supMoq", l.moq_qty == null ? "" : Number(l.moq_qty));
    set("supPrice", l.price_indication == null ? "" : Number(l.price_indication)); set("supBasis", l.price_basis); set("supFrom", l.available_from);
    set("supLocation", l.warehouse_location); set("supProvince", l.province); set("supCert", l.quality_certificate); set("supSource", l.production_source); set("supNote", l.note);
    document.getElementById("supSubmit").textContent = "บันทึกการแก้ไข";
    document.getElementById("supCancel").hidden = false;
    document.getElementById("supForm").scrollIntoView({ behavior: "smooth" });
  } else if ((b = e.target.closest("[data-sl-status]"))) {
    const st = b.dataset.slStatus;
    if (st === "closed" && !confirm("ปิดประกาศนี้? (เปิดใหม่ไม่ได้ ต้องประกาศใหม่)")) return;
    await run(b, () => API.post(`/ricetrade/supply/${b.dataset.k}/status`, { status: st }), { active: "เปิดประกาศแล้ว", paused: "พักประกาศแล้ว", closed: "ปิดประกาศแล้ว" }[st], loadListings);
  }
});
