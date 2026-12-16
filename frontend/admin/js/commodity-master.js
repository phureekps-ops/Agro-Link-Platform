// ทะเบียนสินค้า + ภาพรวมพยากรณ์ความต้องการวัตถุดิบ (ระบบจัดซื้อสินค้าเกษตร F1, grant_feed_procurement_f1.sql)
// GET/POST/PUT /admin/commodities · POST /admin/commodities/:id/units · GET /admin/feed-demand — โหลดหลัง js/dashboard.js
(function commodityMaster() {
  const listEl = document.getElementById("commodityList");
  if (!listEl) return;
  const CAT_TH = { grain: "ธัญพืช", energy: "พลังงาน", protein: "โปรตีน", protein_energy: "โปรตีน/พลังงาน", by_product: "ผลพลอยได้", fat: "ไขมัน", mineral: "แร่ธาตุ", chemical_fertilizer: "ปุ๋ยเคมี", organic_fertilizer: "ปุ๋ยอินทรีย์", other: "อื่น ๆ" };
  const DOMAIN_TH = { rice: "ข้าว", feed: "วัตถุดิบอาหารสัตว์", fertilizer: "ปุ๋ย", other: "อื่น ๆ" };
  const ERR = {
    invalid_code: "รหัสใช้ตัวพิมพ์ใหญ่ ตัวเลข และ - (2–40 ตัว)", code_exists: "รหัสนี้มีอยู่แล้ว", invalid_name_th: "กรอกชื่อไทย", invalid_category: "เลือกหมวด",
    spec_not_found: "ไม่พบแม่แบบคุณภาพ", invalid_unit_code: "รหัสหน่วยใช้ a-z 0-9 _", invalid_unit_name: "กรอกชื่อหน่วย", invalid_tons_per_unit: "ค่าแปลงเป็นตันต้องมากกว่า 0",
  };
  const n = (v, d = 2) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: d });
  const errOf = (err) => { const c = (err.body && err.body.error) || err.message; return ERR[c] || c; };
  const th = (h) => `<th style="text-align:left; padding:6px; border-bottom:1px solid var(--gray-300); white-space:nowrap;">${h}</th>`;
  const td = (c) => `<td style="padding:6px; border-bottom:1px solid var(--gray-200); vertical-align:top;">${c}</td>`;
  const tbl = (head, rows) => `<div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13px;"><thead><tr>${head.map(th).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map(td).join("")}</tr>`).join("")}</tbody></table></div>`;
  let ITEMS = [];
  document.getElementById("cmCategory").innerHTML = Object.entries(CAT_TH).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
  const yr = new Date(Date.now() + 7 * 3600e3).getUTCFullYear();
  const nm = new Date(Date.now() + 7 * 3600e3); nm.setUTCDate(1); nm.setUTCMonth(nm.getUTCMonth() + 1); // ค่าเริ่มต้น = ปีของเดือนหน้า
  document.getElementById("fdYear").innerHTML = [yr, yr + 1].map((y) => `<option value="${y}"${y === nm.getUTCFullYear() ? " selected" : ""}>${y + 543}</option>`).join("");

  async function loadSpecs() {
    const specs = await AgroLinkAdminAPI.get("/admin/product-specs").catch(() => []);
    document.getElementById("cmSpec").innerHTML = '<option value="">— ไม่ผูก —</option>' + specs
      .filter((s) => s.status === "active" && ["feed_material", "input_product", "produce", "processed_good"].includes(s.category))
      .map((s) => `<option value="${escapeHtml(s.spec_id)}">${escapeHtml(s.spec_code)} v${s.version} — ${escapeHtml(s.name)}</option>`).join("");
  }
  async function load() {
    try {
      ITEMS = await AgroLinkAdminAPI.get("/admin/commodities");
      listEl.innerHTML = tbl(["รหัส", "สินค้า", "กลุ่ม / หมวด", "แม่แบบคุณภาพ", "หน่วย (ค่าแปลงเป็นตัน)", "สถานะ", ""], ITEMS.map((c) => [
        `<strong>${escapeHtml(c.code)}</strong>`,
        `${escapeHtml(c.name_th)}${c.name_en ? `<br><span style="color:var(--gray-500);">${escapeHtml(c.name_en)}</span>` : ""}${c.grades.length ? `<br><span style="color:var(--gray-500);">เกรด: ${c.grades.map(escapeHtml).join(", ")}</span>` : ""}`,
        `${DOMAIN_TH[c.domain]}<br><span style="color:var(--gray-500);">${CAT_TH[c.category] || c.category}</span>`,
        c.spec ? `${escapeHtml(c.spec.spec_code)}<br><span style="color:var(--gray-500);">${c.spec.parameters.length} ค่าตรวจ</span>` : (c.code === "RICE" ? '<span style="color:var(--gray-500);">ใช้ค่าตรวจข้าวของระบบเดิม</span>' : "-"),
        `${c.units.filter((u) => u.active).map((u) => `${escapeHtml(u.name_th)} <span style="color:var(--gray-500);">${n(u.tons_per_unit, 6)}</span>`).join("<br>")}
          <div style="display:flex; gap:4px; margin-top:4px;"><input type="text" placeholder="รหัส เช่น bag40" data-un="code" data-k="${escapeHtml(c.commodity_id)}" style="max-width:110px;">
          <input type="text" placeholder="ชื่อ" data-un="name" data-k="${escapeHtml(c.commodity_id)}" style="max-width:120px;">
          <input type="number" step="any" min="0" placeholder="ตัน/หน่วย" data-un="factor" data-k="${escapeHtml(c.commodity_id)}" style="max-width:100px;">
          <button type="button" class="btn btn-ghost btn-sm" data-un-save="${escapeHtml(c.commodity_id)}">เพิ่ม/แก้หน่วย</button></div>`,
        `${c.active ? '<span class="badge status-approved">เปิดใช้</span>' : '<span class="badge status-declined">ปิด</span>'}${c.compliance_required ? '<br><span class="badge status-pending">ต้องมีทะเบียน/ใบอนุญาต</span>' : ""}`,
        `<button type="button" class="btn btn-ghost btn-sm" data-cm-edit="${escapeHtml(c.commodity_id)}">แก้ไข</button>`,
      ]));
    } catch (err) {
      listEl.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(errOf(err))}</div>`;
    }
  }
  async function loadDemand() {
    const el = document.getElementById("feedDemand");
    try {
      const d = await AgroLinkAdminAPI.get(`/admin/feed-demand?year=${document.getElementById("fdYear").value}`);
      const months = [...new Set(d.by_month.map((r) => r.month))];
      const coms = [...new Set(d.by_month.map((r) => r.commodity_name))];
      const cell = (m, c) => { const r = d.by_month.find((x) => x.month === m && x.commodity_name === c); return r ? n(r.est_tons, 0) : ""; };
      const mth = (ym) => new Date(`${ym}-01T00:00:00`).toLocaleDateString("th-TH", { month: "short", year: "2-digit" });
      el.innerHTML = `
        <div class="summary-grid" style="margin-bottom:10px;">
          <div class="stat-card"><div class="label">ผู้ซื้อที่ส่งพยากรณ์</div><div class="value" style="font-size:20px;">${d.counts.buyers}</div><div class="sub">โรงงานที่กรอกข้อมูล ${d.counts.factories} แห่ง</div></div>
          <div class="stat-card"><div class="label">ผู้ขายที่ประกาศสินค้า</div><div class="value" style="font-size:20px;">${d.counts.suppliers}</div><div class="sub">ผู้ขายวัตถุดิบอาหารสัตว์ที่ยืนยันแล้ว ${d.counts.feed_suppliers} ราย · ผู้จำหน่ายสินค้า/ปัจจัยการผลิต ${d.counts.input_suppliers || 0} ราย</div></div>
        </div>
        ${tbl(["สินค้า", "พยากรณ์ทั้งปี", "ผู้ซื้อ", "ประกาศซื้อ", "ทำสัญญา", "ส่งมอบจริง", "คุณภาพการรับ", "พร้อมขายตอนนี้", "คาดว่าจะมีเพิ่ม", "ผู้ขาย", "ส่วนต่าง (พร้อมขาย + คาดว่าจะมี − พยากรณ์)"], d.by_commodity
    .filter((c) => Number(c.forecast_tons) || Number(c.available_tons) || Number(c.expected_tons) || Number(c.published_tons))
    .map((c) => {
      const gap = Number(c.available_tons) + Number(c.expected_tons) - Number(c.forecast_tons);
      return [escapeHtml(c.commodity_name), n(c.forecast_tons, 0), c.buyers, n(c.published_tons, 0), n(c.contracted_tons, 0), n(c.delivered_tons, 0),
        Number(c.conditional_tons) || Number(c.rejected_tons)
          ? `มีเงื่อนไข ${n(c.conditional_tons, 0)} · ปฏิเสธ ${n(c.rejected_tons, 0)}${c.avg_deduction_percent ? `<br><span style="font-size:12px; color:var(--gray-500);">หักเฉลี่ย ${n(c.avg_deduction_percent, 2)}%</span>` : ""}` : "-",
        n(c.available_tons, 0), n(c.expected_tons, 0), c.suppliers,
        `<span style="color:${gap < 0 ? "#b42318" : "var(--green-700)"};">${gap < 0 ? "ขาด " : "เกิน "}${n(Math.abs(gap), 0)}</span>`];
    }))}
        <div style="font-size:12px; color:var(--gray-500); margin-top:4px;">หน่วยเป็นตัน · พยากรณ์ / ประกาศซื้อ / ทำสัญญา / ส่งมอบจริง แยกกัน ไม่รวมเป็นยอดเดียว · คุณภาพการรับ = ตันที่รับแบบมีเงื่อนไข (หักราคา) / ถูกปฏิเสธ</div>
        ${months.length ? `<div style="font-weight:700; margin:12px 0 4px;">พยากรณ์รายเดือน (ตัน)</div>${tbl(["สินค้า", ...months.map(mth)], coms.map((c) => [escapeHtml(c), ...months.map((m) => cell(m, c))]))}` : '<div class="empty-state" style="margin-top:8px;">ยังไม่มีพยากรณ์ที่อนุมัติในปีนี้</div>'}`;
    } catch (err) {
      el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(errOf(err))}</div>`;
    }
  }
  function resetForm() {
    document.getElementById("commodityForm").reset();
    document.getElementById("cmId").value = "";
    document.getElementById("cmSubmit").textContent = "เพิ่มสินค้า";
    document.getElementById("cmCancel").hidden = true;
  }
  document.getElementById("cmCancel").addEventListener("click", resetForm);
  document.getElementById("fdYear").addEventListener("change", loadDemand);
  document.getElementById("commodityForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = (id) => document.getElementById(id).value.trim();
    const id = v("cmId");
    const cur = ITEMS.find((x) => x.commodity_id === id);
    const body = {
      code: v("cmCode"), name_th: v("cmNameTh"), name_en: v("cmNameEn"), domain: v("cmDomain"), category: v("cmCategory"), spec_id: v("cmSpec") || null,
      grades: v("cmGrades").split(",").map((x) => x.trim()).filter(Boolean), standard_packaging: v("cmPack"), storage_requirements: v("cmStorage"),
      shelf_life_days: v("cmShelf") === "" ? null : Number(v("cmShelf")), sort_order: Number(v("cmSort") || 100), active: document.getElementById("cmActive").checked,
      compliance_required: document.getElementById("cmCompliance").checked,
      forms: cur ? cur.forms : [],
    };
    const btn = document.getElementById("cmSubmit");
    btn.disabled = true;
    try {
      await (id ? AgroLinkAdminAPI.put(`/admin/commodities/${id}`, body) : AgroLinkAdminAPI.post("/admin/commodities", body));
      toast(id ? "บันทึกการแก้ไขแล้ว" : "เพิ่มสินค้าแล้ว");
      resetForm();
      await load();
    } catch (err) { toast(`บันทึกไม่สำเร็จ: ${errOf(err)}`, true); }
    btn.disabled = false;
  });
  listEl.addEventListener("click", async (e) => {
    const ed = e.target.closest("[data-cm-edit]");
    const un = e.target.closest("[data-un-save]");
    if (ed) {
      const c = ITEMS.find((x) => x.commodity_id === ed.dataset.cmEdit);
      const set = (id, val) => { document.getElementById(id).value = val == null ? "" : val; };
      set("cmId", c.commodity_id); set("cmCode", c.code); set("cmNameTh", c.name_th); set("cmNameEn", c.name_en); set("cmDomain", c.domain);
      set("cmCategory", c.category); set("cmSpec", c.spec_id || ""); set("cmGrades", c.grades.join(", ")); set("cmPack", c.standard_packaging);
      set("cmShelf", c.shelf_life_days); set("cmSort", c.sort_order); set("cmStorage", c.storage_requirements);
      document.getElementById("cmActive").checked = c.active;
      document.getElementById("cmCompliance").checked = !!c.compliance_required;
      document.getElementById("cmSubmit").textContent = "บันทึกการแก้ไข";
      document.getElementById("cmCancel").hidden = false;
      document.getElementById("commodityForm").scrollIntoView({ behavior: "smooth" });
    } else if (un) {
      const k = un.dataset.unSave;
      const f = (x) => document.querySelector(`[data-un="${x}"][data-k="${CSS.escape(k)}"]`).value.trim();
      un.disabled = true;
      try {
        await AgroLinkAdminAPI.post(`/admin/commodities/${k}/units`, { unit_code: f("code"), name_th: f("name"), tons_per_unit: Number(f("factor")) });
        toast("บันทึกหน่วยแล้ว");
        await load();
      } catch (err) { toast(`บันทึกไม่สำเร็จ: ${errOf(err)}`, true); un.disabled = false; }
    }
  });
  const all = () => Promise.all([loadSpecs(), load(), loadDemand()]);
  document.querySelectorAll('[data-page="commodities"]').forEach((b) => b.addEventListener("click", all));
  all();
}());
