// ระบบจัดซื้อสินค้าเกษตร F2 (grant_feed_procurement_f2.sql) — ความต้องการซื้อหลายสินค้า · วิธีจัดซื้อ (เปิดทั่วไป / เชิญเฉพาะราย /
// ประมูลลดราคา / ซื้อตรง) · ข้อกำหนดคุณภาพเฉพาะผู้ซื้อ · ประเมินเทคนิคก่อนราคา · เผยแพร่พยากรณ์
// โหลดก่อน dashboard.js — เรียกตัวช่วยของ dashboard.js / rice-commodity.js (API, ME, POINTS, COMMODITIES, loadCommodities, comById, unitOptions,
// esc, num, money, dt, dOnly, toast, run, errText, table, badge, renderDetail, loadMarket, loadExporter, loadForecasts) ตอนถูกเรียกเท่านั้น

const FEED_ERR = {
  invalid_procurement_method: "เลือกวิธีจัดซื้อ", invited_suppliers_required: "เลือกผู้ขายที่จะเชิญอย่างน้อย 1 ราย", invalid_invited_supplier: "ผู้ขายที่เชิญต้องผ่านการยืนยันและไม่ใช่องค์กรของท่าน",
  invalid_auction_decrement: "กรอกขั้นต่ำการลดราคาต่อครั้ง (บาท/ตัน)", invalid_auction_extend_minutes: "เวลาขยายการประมูล 1–60 นาที",
  invalid_quality_requirements: "ข้อกำหนดคุณภาพไม่ถูกต้อง", invalid_quality_range: "ค่าต่ำสุดต้องไม่มากกว่าค่าสูงสุด", invalid_quality_target: "ค่าเป้าหมายต้องอยู่ในช่วงต่ำสุด–สูงสุด",
  invalid_grade: "เกรดยาวเกินไป", lot_not_for_commodity: "ล็อตข้าวใช้ได้เฉพาะความต้องการซื้อข้าว", listing_commodity_mismatch: "สินค้าที่ประกาศไม่ตรงกับที่ผู้ซื้อต้องการ",
  invalid_quality_declared: "ค่าคุณภาพที่แจ้งไม่ถูกต้อง", not_invited: "ความต้องการนี้เปิดเฉพาะผู้ขายที่ได้รับเชิญ",
  auction_requires_delivered_price: "การประมูลลดราคาใช้ราคาส่งถึงจุดรับเท่านั้น", bid_not_lower: (e) => `ต้องเสนอไม่เกิน ${money(e.max_allowed)} บาท/ตัน (ลดจากราคาเดิมอย่างน้อยตามขั้นต่ำ)`,
  direct_purchase_no_offers: "รายการซื้อตรงไม่รับข้อเสนอ", invalid_technical_result: "เลือกผล ผ่าน/ไม่ผ่าน", round_not_evaluable: "ประเมินเทคนิคได้ระหว่างเปิดรับและขั้นจัดสรร",
  offer_not_found: "ไม่พบข้อเสนอ", exceeds_listing: (e) => `เกินปริมาณที่ผู้ขายประกาศ (พร้อมขาย ${num(e.available_tons)} + คาดว่าจะมี ${num(e.expected_tons)} ตัน)`,
  below_listing_moq: (e) => `ต่ำกว่าปริมาณขั้นต่ำของผู้ขาย ${num(e.moq_tons)} ตัน`, cannot_buy_own_listing: "ซื้อสินค้าของตนเองไม่ได้",
  supplier_not_verified: "ผู้ขายยังไม่มีบทบาทผู้ขายที่ยืนยันแล้ว", forecast_not_approved: "อนุมัติพยากรณ์ก่อนเผยแพร่ (หรือเผยแพร่แล้ว)",
  invalid_deduct_percent: (e) => `สูตรหักราคาของ ${e.key || ""} ต้องมากกว่า 0 และไม่เกิน 100%`, invalid_reject_deviation: (e) => `เกณฑ์ปฏิเสธของ ${e.key || ""} ต้องไม่ติดลบ`,
  deduction_requires_range: (e) => `ใส่ค่าต่ำสุดหรือสูงสุดของ ${e.key || ""} ก่อนกำหนดสูตรหัก/เกณฑ์ปฏิเสธ`,
};
const PMETHOD_TH = { open: "เปิดทั่วไป", invited: "เชิญเฉพาะราย", reverse_auction: "ประมูลลดราคา", direct: "ซื้อตรง", framework: "งวดตามสัญญาระยะยาว" };
const TECH = { pending: ["รอประเมินเทคนิค", "status-pending"], pass: ["ผ่านเทคนิค", "status-approved"], fail: ["ไม่ผ่านเทคนิค", "status-declined"] };
const isRiceRound = (r) => !r.commodity_domain || r.commodity_domain === "rice";
/** ประเภทผู้ขายที่ติ๊กไว้ก่อนตามกลุ่มสินค้า (ผู้ซื้อแก้ได้) — ตรงกับค่าเริ่มต้นฝั่ง backend */
const defaultSupTypes = (com) => (!com || com.domain === "rice" ? ["Mill", "Cooperative"]
  : (com.domain === "fertilizer" || com.code?.startsWith("PRODUCE-") ? ["InputSupplier", "Cooperative"] : ["FeedSupplier", "Cooperative"]));
const DOMAIN_ICON = { feed: "🌽", fertilizer: "🌱", other: "📦" };
const pf = (k, n) => document.querySelector(`[data-pf="${n}"][data-k="${CSS.escape(k)}"]`);

// ---------------------------------------------------------------- ส่วนวิธีจัดซื้อ (ใช้กับฟอร์มเปิดความต้องการ และการเผยแพร่พยากรณ์)
function qualityRows(k, com) {
  const params = (com && com.spec && com.spec.parameters) || [];
  if (!params.length) return "";
  return `<details class="rq-quality"${window.innerWidth > 720 ? " open" : ""}><summary>ข้อกำหนดคุณภาพของท่าน (จากแม่แบบ ${esc(com.spec.spec_code)} — ผู้ขายต้องแจ้งค่าตามรายการที่เลือก)</summary>
    ${cardTable(["ใช้", "ค่าที่ตรวจ", "ต่ำสุด", "สูงสุด", "เป้าหมาย", "บังคับ", "หักราคา %<br>ต่อ 1 หน่วยที่เกิน", "ปฏิเสธเมื่อเกิน<br>เกณฑ์มากกว่า"], params.map((p) => [
    `<input type="checkbox" data-qr="use" data-key="${esc(p.key)}" data-k="${esc(k)}" checked style="width:auto;">`,
    `${esc(p.name)} <span class="muted">(${esc(p.unit)})</span>`,
    `<input type="number" step="any" data-qr="min" data-key="${esc(p.key)}" data-k="${esc(k)}" value="${p.min == null ? "" : p.min}" style="max-width:90px;">`,
    `<input type="number" step="any" data-qr="max" data-key="${esc(p.key)}" data-k="${esc(k)}" value="${p.max == null ? "" : p.max}" style="max-width:90px;">`,
    `<input type="number" step="any" data-qr="target" data-key="${esc(p.key)}" data-k="${esc(k)}" value="${p.target == null ? "" : p.target}" style="max-width:90px;">`,
    `<input type="checkbox" data-qr="req" data-key="${esc(p.key)}" data-k="${esc(k)}"${p.required === false ? "" : " checked"} style="width:auto;">`,
    `<input type="number" step="any" min="0" data-qr="ded" data-key="${esc(p.key)}" data-k="${esc(k)}" style="max-width:80px;">`,
    `<input type="number" step="any" min="0" data-qr="rej" data-key="${esc(p.key)}" data-k="${esc(k)}" style="max-width:80px;">`,
  ]))}
    <div class="detail-line muted" style="font-size:12px;">สูตรหักและเกณฑ์ปฏิเสธใช้ตอนตรวจรับรายเที่ยว (ต้องมีค่าต่ำสุดหรือสูงสุด) — ผู้ขายเห็นก่อนเสนอราคา ·
      เช่น ความชื้นสูงสุด 14.5 หัก 1% ต่อ 1 หน่วย ปฏิเสธเมื่อเกินมากกว่า 2 → ความชื้น 15.5 = หัก 1% · 17 = แนะนำปฏิเสธ</div></details>`;
}
function procFields(k, com) {
  return `
    <div class="rt-sub">
      <h4>⚙️ วิธีจัดซื้อและการประเมิน</h4>
      <div class="form-grid">
        <div class="field"><label>วิธีจัดซื้อ</label><select data-pf="method" data-k="${esc(k)}">
          <option value="open">เปิดทั่วไป (ตามประเภทผู้ขายที่เลือก)</option><option value="invited">เชิญเฉพาะราย</option>
          <option value="reverse_auction">ประมูลลดราคา (เห็นราคาต่ำสุดสด)</option></select></div>
        <div class="field"><label style="display:inline-flex; gap:6px; align-items:center; margin-top:22px;"><input type="checkbox" data-pf="technical" data-k="${esc(k)}" style="width:auto;"> ประเมินเทคนิคก่อน — จัดสรรเฉพาะข้อเสนอที่ท่านกด "ผ่าน"</label></div>
        <div class="field" data-pf-auction="${esc(k)}" hidden><label>ลดราคาครั้งละอย่างน้อย (บาท/ตัน)</label><input type="number" min="1" step="1" value="50" data-pf="dec" data-k="${esc(k)}"></div>
        <div class="field" data-pf-auction="${esc(k)}" hidden><label>เสนอช่วงท้ายกี่นาที = ขยายเวลาเท่านั้น</label><input type="number" min="1" max="60" step="1" value="5" data-pf="ext" data-k="${esc(k)}"></div>
      </div>
      <div data-pf-invite="${esc(k)}" hidden></div>
      ${qualityRows(k, com)}
    </div>`;
}
async function loadInviteList(k, commodityId) {
  const box = document.querySelector(`[data-pf-invite="${CSS.escape(k)}"]`);
  box.innerHTML = '<div class="loading-line">กำลังโหลดรายชื่อผู้ขาย…</div>';
  try {
    const list = await API.get(`/ricetrade/suppliers?commodity_id=${encodeURIComponent(commodityId || "")}`);
    const ROLE = { Mill: "โรงสี", Cooperative: "สหกรณ์", RiceCollector: "ลานรับซื้อพืชผล", FeedSupplier: "ผู้ขายวัตถุดิบ", InputSupplier: "ผู้จำหน่ายสินค้า/ปัจจัยการผลิต" };
    box.innerHTML = `<div class="detail-line" style="font-weight:600;">เลือกผู้ขายที่จะเชิญ (ผู้ที่ประกาศสินค้านี้อยู่แสดงก่อน)</div>
      <div style="max-height:220px; overflow:auto; border:1px solid var(--gray-200); border-radius:8px; padding:6px 10px;">
      ${list.map((x) => `<label style="display:flex; gap:8px; align-items:center; font-size:13px; padding:2px 0;"><input type="checkbox" data-inv="${esc(x.org_id)}" data-k="${esc(k)}" style="width:auto;">
        ${esc(x.org_name)} <span class="muted">${(x.roles || []).map((r) => ROLE[r] || r).join(" · ")}${Number(x.listed_tons) ? ` · ประกาศ ${num(x.listed_tons, 0)} ตัน${x.provinces ? ` (${esc(x.provinces)})` : ""}` : ""}</span></label>`).join("") || '<div class="muted">ยังไม่มีผู้ขายที่ผ่านการยืนยัน</div>'}</div>`;
  } catch (err) { box.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
document.addEventListener("change", (e) => {
  const m = e.target.closest('[data-pf="method"]');
  if (!m) return;
  const k = m.dataset.k;
  document.querySelectorAll(`[data-pf-auction="${CSS.escape(k)}"]`).forEach((x) => { x.hidden = m.value !== "reverse_auction"; });
  const inv = document.querySelector(`[data-pf-invite="${CSS.escape(k)}"]`);
  inv.hidden = m.value !== "invited";
  if (m.value === "invited" && !inv.dataset.loaded) { inv.dataset.loaded = "1"; loadInviteList(k, inv.dataset.commodity); }
});
function readProcFields(k) {
  const method = pf(k, "method").value;
  const n = (el) => (el && el.value.trim() !== "" ? Number(el.value) : null);
  const q = (name, key) => document.querySelector(`[data-qr="${name}"][data-key="${CSS.escape(key)}"][data-k="${CSS.escape(k)}"]`);
  const quality = Array.from(document.querySelectorAll(`[data-qr="use"][data-k="${CSS.escape(k)}"]`)).filter((c) => c.checked).map((c) => ({
    key: c.dataset.key, min: n(q("min", c.dataset.key)), max: n(q("max", c.dataset.key)), target: n(q("target", c.dataset.key)), required: q("req", c.dataset.key).checked,
    deduct_percent: n(q("ded", c.dataset.key)), reject_deviation: n(q("rej", c.dataset.key)),
  }));
  return {
    procurement_method: method, technical_eval: pf(k, "technical").checked,
    auction_min_decrement: method === "reverse_auction" ? n(pf(k, "dec")) : null, auction_extend_minutes: method === "reverse_auction" ? n(pf(k, "ext")) : null,
    invited_org_ids: method === "invited" ? Array.from(document.querySelectorAll(`[data-inv][data-k="${CSS.escape(k)}"]`)).filter((c) => c.checked).map((c) => c.dataset.inv) : [],
    quality_requirements: document.querySelector(`[data-qr="use"][data-k="${CSS.escape(k)}"]`) ? quality : undefined,
  };
}

// ---------------------------------------------------------------- ฟอร์มเปิดความต้องการซื้อ (ผู้ซื้อ)
function reqCommodityChanged() {
  const grade = document.getElementById("rqGrade");
  const com = comById(document.getElementById("rqCommodity").value);
  const fresh = com?.code === 'CASSAVA-FRESH';
  grade.placeholder = fresh ? 'ระบุเปอร์เซ็นต์แป้งที่ต้องการ' : 'เช่น โปรตีน 46%';
  const desc = document.getElementById('rqProduct');
  if (com?.code==='PRODUCE-PALM-FFB') {
    grade.placeholder='เกณฑ์ความสุกและสิ่งเจือปนที่ยอมรับได้';
    desc.placeholder='ระบุปาล์มสด วันตัด และช่วงเวลานำเข้าโรงงาน';
  } else if (['PRODUCE-VEG','PRODUCE-FRUIT'].includes(com?.code)) {
    grade.placeholder='เช่น เกรด ขนาด และระดับความสุก';
    desc.placeholder=com.code==='PRODUCE-VEG'?'เช่น ข้าวโพดหวานสด ระบุพันธุ์และวันเก็บเกี่ยว':'เช่น สับปะรดปัตตาเวีย ระบุขนาดและความหวาน';
    if (desc.value==='มันสำปะหลังสด') desc.value='';
  } else if (fresh) {
    if (!desc.value) desc.value = com.name_th;
    desc.placeholder = 'ระบุเปอร์เซ็นต์แป้ง สิ่งเจือปน และเงื่อนไขรับเข้าโรงงาน';
  } else if (desc.value === 'มันสำปะหลังสด') {
    desc.value = '';
    desc.placeholder = 'ระบุสินค้าและเงื่อนไขส่งมอบ';
  }
  // โรงงาน: เติมชื่อวัตถุดิบให้ เปลี่ยนวัตถุดิบ = เปลี่ยนตาม ถ้ายังไม่ได้พิมพ์เอง
  if (window.FactoryUI && FactoryUI.feed && com && (!desc.value || COMMODITIES.some((c) => c.name_th === desc.value))) desc.value = com.name_th;
  const rice = !com || com.domain === "rice";
  document.querySelectorAll("#reqForm [data-rice-only]").forEach((x) => { x.hidden = !rice; });
  document.querySelectorAll("#reqForm [data-feed-only]").forEach((x) => { x.hidden = rice; });
  document.getElementById("rqUnit").innerHTML = unitOptions(com, com?.code?.startsWith("PRODUCE-")?"kg":"ton");
  document.getElementById("rqQtyLabel").textContent = rice ? "ปริมาณ (ตัน)" : "ปริมาณ";
  document.getElementById("rqProc").innerHTML = procFields("rq", rice ? null : com);
  const inv = document.querySelector('[data-pf-invite="rq"]');
  inv.dataset.commodity = com ? com.commodity_id : "";
  document.querySelectorAll("#reqForm [data-sup]").forEach((c) => { c.checked = defaultSupTypes(com).includes(c.dataset.sup); });
  if (typeof priceHint === "function") priceHint(com && com.commodity_id, "rqPriceHint"); // F4: ราคาตลาด 90 วัน
}
async function initReqFeed() {
  await loadCommodities();
  const sel = document.getElementById("rqCommodity");
  if (!sel.options.length) {
    const rice = COMMODITIES.filter((c) => c.domain === "rice");
    const rest = COMMODITIES.filter((c) => c.domain !== "rice");
    sel.innerHTML = [...rice, ...rest].map((c) => `<option value="${esc(c.commodity_id)}">${esc(c.name_th)}${c.domain === "rice" ? "" : (DOMAIN_SUFFIX[c.domain] || "")}</option>`).join("");
    sel.addEventListener("change", reqCommodityChanged);
  }
  const material = feedChoice('exporter');
  const crop = ExportPortal.material('exporter', COMMODITIES);
  if (crop) {
    sel.value = crop.commodity_id;
    document.getElementById('rqBuyerType').value = 'export';
    if (crop.domain === 'rice') document.getElementById('rqForm').value = ExportPortal.product;
    const desc = document.getElementById('rqProduct');
    if (['EXPORT-MUNG','EXPORT-RED-BEAN'].includes(crop.code) && !desc.value) {
      desc.value = crop.name_th;
      sel.addEventListener('change', () => {
        if (desc.value === crop.name_th && sel.value !== crop.commodity_id) desc.value = '';
      }, { once: true });
    }
    desc.placeholder = crop.code === 'EXPORT-BEANS'
      ? 'ระบุชนิดถั่ว เช่น ถั่วเขียว ถั่วแดง พร้อมเกรดและเงื่อนไขส่งมอบ'
      : ExportPortal.products.get(ExportPortal.product).label + ' · ระบุชนิด เกรด และเงื่อนไขส่งมอบ';
  } else if (ExportPortal.page === 'exporter' && ExportPortal.product) {
    sel.selectedIndex = -1;
    sel.required = true;
    toast('สินค้าที่เลือกยังไม่เปิดใช้งาน กรุณาเลือกสินค้าใหม่', true);
  } else if (material) {
    sel.value = material.commodity_id;
    document.getElementById('rqBuyerType').value = 'domestic';
    const desc = document.getElementById('rqProduct');
    if (['PRODUCE-VEG','PRODUCE-FRUIT'].includes(material.code)) sel.disabled=true;
    if (material.code === 'CASSAVA-FRESH' || material.code === 'PRODUCE-PALM-FFB') {
      sel.disabled = true;
      if (!desc.value) desc.value = material.name_th;
    }
    desc.placeholder = 'ระบุชื่อวัตถุดิบ เกรด และเงื่อนไขการรับสินค้า';
    if (window.FactoryUI && FactoryUI.feed && !desc.value) desc.value = material.name_th;
  } else if (['produce','starch','palm'].includes(new URLSearchParams(location.search).get('factory'))) {
    sel.selectedIndex = -1;
    document.querySelectorAll('#reqForm [type="submit"]').forEach(b => b.disabled = true);
    toast('วัตถุดิบที่เลือกยังไม่พร้อมรับซื้อ กรุณากลับไปอัปเดตข้อมูลโรงงาน', true);
  } else if (new URLSearchParams(location.search).get('feedPage') === 'exporter') {
    sel.selectedIndex = -1;
    sel.required = true;
    toast('กรุณาเลือกวัตถุดิบที่เปิดใช้งานอีกครั้ง', true);
  }
  reqCommodityChanged();
}
function reqFeedBody() {
  const com = comById(document.getElementById("rqCommodity").value);
  const rice = !com || com.domain === "rice";
  return {
    commodity_id: com ? com.commodity_id : null, grade: rice ? null : document.getElementById("rqGrade").value.trim(),
    unit_code: rice ? "ton" : document.getElementById("rqUnit").value, ...readProcFields("rq"),
  };
}

// ---------------------------------------------------------------- การ์ดความต้องการ: สินค้า · วิธีจัดซื้อ
function feedChips(r) {
  const out = [];
  if (!isRiceRound(r)) out.push(`<span class="rt-chip">${DOMAIN_ICON[r.commodity_domain] || "📦"} ${esc(r.commodity_name)}${r.grade ? ` · ${esc(r.grade)}` : ""}</span>`);
  if (r.procurement_method && r.procurement_method !== "open") out.push(`<span class="rt-chip">${esc(PMETHOD_TH[r.procurement_method])}${r.procurement_method === "reverse_auction" ? ` · ลดครั้งละ ≥ ${money(r.auction_min_decrement)}` : ""}</span>`);
  if (r.technical_eval) out.push('<span class="rt-chip">ประเมินเทคนิคก่อนราคา</span>');
  if (r.compliance_required) out.push('<span class="rt-chip">📑 ต้องมีทะเบียน/ใบอนุญาต</span>');
  if (r.original_unit && r.original_unit !== "ton" && r.original_quantity) {
    const c = (typeof COMMODITIES !== "undefined" ? COMMODITIES : []).find((x) => x.code === r.commodity_code);
    const u = c && (c.units || []).find((x) => x.unit_code === r.original_unit);
    out.push(`<span class="muted" style="font-size:12px; margin-right:8px;">(สั่ง ${num(r.original_quantity, 3)} ${esc(u ? u.name_th : r.original_unit)})</span>`);
  }
  return out.join("");
}
function qualityReqText(reqs) {
  if (!reqs || !reqs.length) return "";
  const rng = (q) => [q.min != null ? `≥ ${num(q.min, 3)}` : "", q.max != null ? `≤ ${num(q.max, 3)}` : ""].filter(Boolean).join(" ") || "แจ้งค่า";
  const rule = (q) => [q.deduct_percent != null ? `หัก ${num(q.deduct_percent, 3)}%/หน่วยที่เกิน` : "", q.reject_deviation != null ? `เกินเกณฑ์ > ${num(q.reject_deviation, 3)} = ปฏิเสธ` : ""].filter(Boolean).join(", ");
  return `<div class="detail-line muted">📐 ข้อกำหนดคุณภาพ: ${reqs.map((q) => `${esc(q.name)} ${rng(q)}${q.unit ? ` ${esc(q.unit)}` : ""}${q.required === false ? " (ไม่บังคับ)" : ""}${rule(q) ? ` [${rule(q)}]` : ""}`).join(" · ")}</div>`;
}

// ---------------------------------------------------------------- ผู้ซื้อ: ประเมินเทคนิค
function declaredCell(reqs, o) {
  const d = o.quality_declared || {};
  if (!reqs || !reqs.length) return Object.keys(d).length ? Object.entries(d).map(([k, v]) => `${esc(k)} ${num(v, 3)}`).join(" · ") : '<span class="muted">-</span>';
  const bad = new Set((o.quality_check && o.quality_check.outOfSpec) || []);
  return reqs.map((q) => {
    const v = d[q.key];
    if (v === undefined) return `<span class="muted">${esc(q.name)} -</span>`;
    return `<span${bad.has(q.key) ? ' class="rt-flag"' : ""}>${esc(q.name)} ${num(v, 3)}${bad.has(q.key) ? " ✗" : ""}</span>`;
  }).join("<br>");
}
function feedOffersPanel(d) {
  if (d.my_role !== "exporter" || !d.offers || !d.offers.length) return "";
  const active = d.offers.filter((o) => o.status === "active");
  if (!active.length) return "";
  const can = ["open", "allocating"].includes(d.status);
  const show = (d.quality_requirements || []).length || d.technical_eval || d.procurement_method !== "open" || d.compliance_required;
  if (!show) return "";
  return `
    <div class="detail-line" style="font-weight:700; margin-top:8px;">🔬 ประเมินเทคนิค${d.technical_eval ? " (จัดสรรเฉพาะข้อเสนอที่ผ่าน)" : ""} — ${d.status === "open" && d.procurement_method !== "reverse_auction" ? "ราคายังปิดอยู่ ประเมินจากคุณภาพก่อนได้" : "ไม่ผ่าน = ไม่จัดสรรแม้ราคาต่ำสุด"}</div>
    ${cardTable(["ผู้ขาย", "ค่าคุณภาพที่แจ้ง (เทียบข้อกำหนด)", ...(d.compliance_required ? ["ทะเบียน / ใบอนุญาต"] : []), "ผลประเมิน", can ? "ประเมิน" : ""], active.map((o) => [
    `<strong>${esc(o.mill_name)}</strong><br><span class="muted">จ.${esc(o.origin_province)}${o.listing_id ? " · เสนอจากสินค้าที่ประกาศ" : ""}${o.bid_count > 1 ? ` · เสนอราคา ${o.bid_count} ครั้ง` : ""}</span>`,
    `${declaredCell(d.quality_requirements, o)}${o.quality_check && o.quality_check.outOfSpec && o.quality_check.outOfSpec.length ? '<br><span class="rt-flag">มีค่านอกเกณฑ์</span>' : ""}`,
    ...(d.compliance_required ? [complianceCell(o)] : []),
    `${!can && (o.technical_status || "pending") === "pending" ? '<span class="muted">ไม่ได้ประเมิน</span>' : badge(TECH, o.technical_status || "pending")}${o.technical_note ? `<br><span class="muted">${esc(o.technical_note)}</span>` : ""}`,
    can ? `<input type="text" maxlength="500" placeholder="หมายเหตุ (จำเป็นถ้าไม่ผ่าน)" data-tn="${esc(o.offer_id)}" style="max-width:200px;"><br>
      <button type="button" class="btn btn-approve btn-sm" data-tech="pass" data-o="${esc(o.offer_id)}" data-r="${esc(d.round_id)}">ผ่าน</button>
      <button type="button" class="btn btn-decline btn-sm" data-tech="fail" data-o="${esc(o.offer_id)}" data-r="${esc(d.round_id)}">ไม่ผ่าน</button>` : "",
  ]))}
    ${d.invited && d.invited.length ? `<div class="detail-line muted">ผู้ขายที่เชิญ: ${d.invited.map((x) => esc(x.org_name)).join(", ")}</div>` : ""}`;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-tech]");
  if (!b) return;
  const note = (document.querySelector(`[data-tn="${CSS.escape(b.dataset.o)}"]`) || { value: "" }).value.trim();
  await run(b, () => API.post(`/ricetrade/rounds/${b.dataset.r}/offers/${b.dataset.o}/technical`, { result: b.dataset.tech, note }),
    (x) => `บันทึกผลประเมินแล้ว${x.reallocated ? ` — คำนวณผลจัดสรรใหม่ ${x.reallocated.lines} ราย${x.reallocated.shortfall ? ` (ขาด ${num(x.reallocated.shortfall)} ตัน)` : ""}` : ""}`,
    () => renderDetail(b.dataset.r));
});

// ---------------------------------------------------------------- ผู้ขาย: เสนอจากสินค้าที่ประกาศ + แจ้งค่าคุณภาพ · ประมูลลดราคา
let FEED_LISTINGS = null;
async function ensureFeedListings() {
  if (FEED_LISTINGS) return;
  FEED_LISTINGS = await API.get("/ricetrade/supply/mine").catch(() => []);
}
function feedOfferFields(r, k) {
  const listings = (FEED_LISTINGS || []).filter((l) => l.commodity_id === r.commodity_id && l.status !== "closed");
  const dq = r.my_quality_declared || {};
  return `
    <div class="field full"><label>เสนอจากสินค้าที่ประกาศ (ถ้ามี)</label><select data-of="listing" data-r="${k}"><option value="">— ไม่ระบุ —</option>${listings.map((l) => `<option value="${esc(l.listing_id)}"${r.my_listing_id === l.listing_id ? " selected" : ""}>${esc(l.commodity_name)}${l.grade ? ` ${esc(l.grade)}` : ""} · พร้อมขาย ${num(l.available_tons)} ตัน · จ.${esc(l.province)}</option>`).join("")}</select></div>
    ${(r.quality_requirements || []).map((q) => `<div class="field"><label>${esc(q.name)} (${esc(q.unit)})${q.min != null ? ` ≥ ${num(q.min, 3)}` : ""}${q.max != null ? ` ≤ ${num(q.max, 3)}` : ""}${q.required === false ? "" : " *"}</label>
      <input type="number" step="any" data-oq="${esc(q.key)}" data-r="${k}" value="${dq[q.key] == null ? "" : dq[q.key]}"></div>`).join("")}`;
}
function auctionBox(r) {
  if (r.procurement_method !== "reverse_auction") return "";
  const mine = r.my_offer_status === "active" ? Number(r.my_unit_price) : null;
  return `<div class="rt-sub"><h4>⏱️ ประมูลลดราคา — ปิด ${dt(r.closes_at)}</h4>
    <div class="detail-line">ราคาต่ำสุดตอนนี้ <strong>${r.auction_best == null ? "-" : `${money(r.auction_best)} บาท/ตัน`}</strong> · ผู้เสนอ ${r.auction_bidders || 0} ราย
      ${r.auction_my_rank ? ` · อันดับของท่าน <strong>${r.auction_my_rank}</strong>` : ""}</div>
    <div class="detail-line muted">ใช้ราคาส่งถึงจุดรับเท่านั้น · ${mine ? `ครั้งถัดไปต้องไม่เกิน <strong>${money(mine - Number(r.auction_min_decrement))}</strong> บาท/ตัน · ` : ""}เสนอในช่วง ${r.auction_extend_minutes} นาทีสุดท้าย = ขยายเวลาปิดออกไป ${r.auction_extend_minutes} นาที</div></div>`;
}
function feedOfferBody(id, r) {
  if (!r || isRiceRound(r)) return {};
  const quality = {};
  document.querySelectorAll(`[data-oq][data-r="${CSS.escape(id)}"]`).forEach((i) => { if (i.value.trim() !== "") quality[i.dataset.oq] = Number(i.value); });
  const l = document.querySelector(`[data-of="listing"][data-r="${CSS.escape(id)}"]`);
  return { listing_id: l && l.value ? l.value : null, quality_declared: quality, lot_id: null };
}

// ---------------------------------------------------------------- ผู้ซื้อ: เผยแพร่พยากรณ์ / ซื้อตรง
function publishForm(f) {
  const com = comById(f.commodity_id);
  const k = `pub:${f.forecast_id}`;
  const monthStart = `${f.forecast_month}-01`;
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const end = new Date(`${monthStart}T00:00:00Z`); end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0);
  return `
    <div class="panel" style="margin:10px 0; background:#fffaf0;">
      <div class="detail-line" style="font-weight:700;">📢 เผยแพร่เป็นความต้องการซื้อ: ${esc(f.commodity_name)}${f.grade ? ` ${esc(f.grade)}` : ""} · ${num(f.est_tons, 3)} ตัน · ${esc(f.factory_name)}</div>
      <div class="form-grid">
        <div class="field"><label>ส่งมอบตั้งแต่</label><input type="date" min="${today}" value="${monthStart > today ? monthStart : today}" data-pb="from" data-k="${esc(k)}"></div>
        <div class="field"><label>ส่งมอบถึง</label><input type="date" min="${today}" value="${f.required_by || end.toISOString().slice(0, 10)}" data-pb="to" data-k="${esc(k)}"></div>
        <div class="field"><label>เปิดรับข้อเสนอนาน</label><select data-pb="dur" data-k="${esc(k)}"><option value="240">4 ชั่วโมง</option><option value="1440" selected>1 วัน</option><option value="4320">3 วัน</option><option value="10080">7 วัน</option></select></div>
        <div class="field"><label>วิธีจัดสรร</label><select data-pb="alloc" data-k="${esc(k)}"><option value="score">คะแนนจับคู่</option><option value="landed_cost">ต้นทุนถึงจุดรับต่ำสุด</option></select></div>
        <div class="field"><label>เงื่อนไขชำระเงิน</label><input type="text" maxlength="500" data-pb="pay" data-k="${esc(k)}"></div>
        <div class="field full"><label>รับข้อเสนอจาก</label><div style="display:flex; gap:14px; flex-wrap:wrap; font-size:13.5px;">${[["FeedSupplier", "ผู้ขายวัตถุดิบอาหารสัตว์"], ["InputSupplier", "ผู้จำหน่ายสินค้า/ปัจจัยการผลิต"], ["Cooperative", "สหกรณ์"], ["RiceCollector", "ลานรับซื้อพืชผล"], ["Mill", "โรงสี"]]
    .map(([v, l]) => `<label style="display:inline-flex; gap:6px; align-items:center;"><input type="checkbox" data-pbs="${v}" data-k="${esc(k)}" style="width:auto;"${defaultSupTypes(com).includes(v) ? " checked" : ""}> ${l}</label>`).join("")}</div></div>
      </div>
      ${procFields(k, com && com.domain !== "rice" ? com : null)}
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-pb-save="${esc(f.forecast_id)}">เผยแพร่ — เปิดรับข้อเสนอทันที</button>
        <button type="button" class="btn btn-ghost btn-sm" data-pb-cancel>ยกเลิก</button></div>
    </div>`;
}
document.addEventListener("click", async (e) => {
  let b;
  if ((b = e.target.closest("[data-fc-publish]"))) {
    const f = FORECASTS.find((x) => x.forecast_id === b.dataset.fcPublish);
    const box = document.getElementById("fcPublishBox");
    box.innerHTML = publishForm(f);
    const inv = document.querySelector(`[data-pf-invite="pub:${CSS.escape(f.forecast_id)}"]`);
    if (inv) inv.dataset.commodity = f.commodity_id;
    box.scrollIntoView({ behavior: "smooth" });
  } else if ((b = e.target.closest("[data-pb-cancel]"))) {
    document.getElementById("fcPublishBox").innerHTML = "";
  } else if ((b = e.target.closest("[data-pb-save]"))) {
    const id = b.dataset.pbSave;
    const k = `pub:${id}`;
    const v = (n) => document.querySelector(`[data-pb="${n}"][data-k="${CSS.escape(k)}"]`).value.trim();
    const body = {
      delivery_from: v("from"), delivery_to: v("to"), duration_minutes: Number(v("dur")), allocation_method: v("alloc"), payment_terms: v("pay"),
      supplier_types: Array.from(document.querySelectorAll(`[data-pbs][data-k="${CSS.escape(k)}"]`)).filter((c) => c.checked).map((c) => c.dataset.pbs),
      ...readProcFields(k),
    };
    const r = await run(b, () => API.post(`/ricetrade/forecasts/${id}/publish`, body), (x) => (x.status === "pending_approval" ? `ส่ง ${x.round_no} ให้ทีมงานอนุมัติเปิดตลาดแล้ว — ดูที่เมนู "ความต้องการซื้อ"` : `เผยแพร่แล้ว ${x.round_no} — ดูที่เมนู "ความต้องการซื้อ"`), async () => {
      document.getElementById("fcPublishBox").innerHTML = "";
      await loadForecasts();
      if (typeof loadExporter === "function") await loadExporter();
    });
    if (!r) b.disabled = false;
  }
});

function directForm(l) {
  const k = `dp:${l.listing_id}`;
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  return `
    <div class="panel" style="margin:10px 0; background:#f3f8ef;">
      <div class="detail-line" style="font-weight:700;">🛒 ซื้อตรง: ${esc(l.commodity_name)}${l.grade ? ` ${esc(l.grade)}` : ""} จาก ${esc(l.supplier_name)} (พร้อมขาย ${num(l.available_tons)} ตัน${l.moq_tons ? ` · ขั้นต่ำ ${num(l.moq_tons)} ตัน` : ""})</div>
      <div class="form-grid">
        <div class="field"><label>ปริมาณ (ตัน)</label><input type="number" min="0.01" step="0.01" data-dp="qty" data-k="${esc(k)}"></div>
        <div class="field"><label>ราคา บาท/ตัน</label><input type="number" min="1" step="0.01" value="${l.price_indication ? Number(l.price_indication) : ""}" data-dp="price" data-k="${esc(k)}"></div>
        <div class="field"><label>ราคานี้เป็น</label><select data-dp="basis" data-k="${esc(k)}"><option value="delivered"${l.price_basis === "delivered" ? " selected" : ""}>ส่งถึงโรงงาน</option><option value="ex_mill"${l.price_basis === "delivered" ? "" : " selected"}>หน้าคลังผู้ขาย (ท่านจัดรถเอง)</option></select></div>
        <div class="field"><label>รับที่โรงงาน</label><select data-dp="point" data-k="${esc(k)}">${(POINTS || []).map((p) => `<option value="${esc(p.point_id)}">${esc(p.name)} — จ.${esc(p.province)}</option>`).join("")}</select></div>
        <div class="field"><label>ส่งมอบตั้งแต่</label><input type="date" min="${today}" value="${today}" data-dp="from" data-k="${esc(k)}"></div>
        <div class="field"><label>ถึง</label><input type="date" min="${today}" data-dp="to" data-k="${esc(k)}"></div>
        <div class="field"><label>เวลาให้ผู้ขายยืนยัน</label><select data-dp="hours" data-k="${esc(k)}"><option value="12">12 ชั่วโมง</option><option value="24" selected>24 ชั่วโมง</option><option value="48">48 ชั่วโมง</option></select></div>
        <div class="field"><label>เงื่อนไขชำระเงิน</label><input type="text" maxlength="500" data-dp="pay" data-k="${esc(k)}"></div>
      </div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-dp-save="${esc(l.listing_id)}">ส่งคำสั่งซื้อ — รอผู้ขายยืนยัน</button>
        <button type="button" class="btn btn-ghost btn-sm" data-dp-cancel>ยกเลิก</button></div>
    </div>`;
}
let SRC_LIST = [];
document.addEventListener("click", async (e) => {
  let b;
  if ((b = e.target.closest("[data-dp-open]"))) {
    const l = SRC_LIST.find((x) => x.listing_id === b.dataset.dpOpen);
    document.getElementById("srcBuyBox").innerHTML = directForm(l);
    document.getElementById("srcBuyBox").scrollIntoView({ behavior: "smooth" });
  } else if ((b = e.target.closest("[data-dp-cancel]"))) {
    document.getElementById("srcBuyBox").innerHTML = "";
  } else if ((b = e.target.closest("[data-dp-save]"))) {
    const id = b.dataset.dpSave;
    const k = `dp:${id}`;
    const v = (n) => document.querySelector(`[data-dp="${n}"][data-k="${CSS.escape(k)}"]`).value.trim();
    const r = await run(b, () => API.post("/ricetrade/direct-purchases", {
      listing_id: id, quantity: Number(v("qty")), unit_price: Number(v("price")), price_basis: v("basis"), receiving_point_id: v("point"),
      delivery_from: v("from"), delivery_to: v("to"), mill_confirm_hours: Number(v("hours")), payment_terms: v("pay"),
    }), (x) => `ส่งคำสั่งซื้อ ${x.round_no} แล้ว — ผู้ขายต้องยืนยันภายใน ${dt(x.mill_deadline)}`, async () => {
      document.getElementById("srcBuyBox").innerHTML = "";
      if (typeof loadExporter === "function") await loadExporter();
    });
    if (!r) b.disabled = false;
  }
});
