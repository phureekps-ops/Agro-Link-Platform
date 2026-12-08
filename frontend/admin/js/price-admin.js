// ข้อมูลราคาตลาด (มุมทีมงาน) + ราคาอ้างอิงภายนอก + Control Tower รายสินค้า (ระบบจัดซื้อ F4, grant_price_intelligence_f4.sql)
// GET /admin/price-intelligence · GET/POST /admin/price-references · POST /admin/price-references/:id/delete · GET /admin/commodity-tower — โหลดหลัง js/dashboard.js
(function priceAdmin() {
  const towerEl = document.getElementById("commodityTower");
  const apEl = document.getElementById("apResult");
  if (!towerEl || !apEl) return;
  const n = (v, d = 2) => Number(v || 0).toLocaleString("th-TH", { maximumFractionDigits: d });
  const baht = (v) => (v == null ? "-" : Number(v).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const mb = (v) => (Math.abs(Number(v || 0)) >= 1e6 ? `${n(Number(v) / 1e6, 2)} ล้าน` : baht(v));
  const th = (h) => `<th style="text-align:left; padding:6px; border-bottom:1px solid var(--gray-300); white-space:nowrap;">${h}</th>`;
  const td = (c) => `<td style="padding:6px; border-bottom:1px solid var(--gray-200); vertical-align:top;">${c}</td>`;
  const tbl = (head, rows, empty) => (rows.length ? `<div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13px;"><thead><tr>${head.map(th).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map(td).join("")}</tr>`).join("")}</tbody></table></div>` : `<div class="empty-state">${empty}</div>`);
  const DOMAIN = { rice: "ข้าว", feed: "วัตถุดิบอาหารสัตว์", fertilizer: "ปุ๋ย", other: "อื่น ๆ" };
  const KIND = { traded: "ซื้อขายสำเร็จ", offer: "เสนอขาย (ปิดรับแล้ว)", bid: "เป้าหมายผู้ซื้อ", listing: "ราคาชี้นำ", freight: "ค่าขนส่ง" };
  const BASIS = { delivered: "ส่งถึง", ex_source: "หน้าแหล่ง" };
  const TYPE = { import: "ราคานำเข้า", market: "ราคาตลาด", farm_gate: "หน้าแหล่งผลิต", factory: "หน้าโรงงาน", export: "ส่งออก", other: "อื่น ๆ" };
  const TERMS = { delivered: "ส่งถึง", ex_source: "หน้าแหล่ง", cif: "CIF", fob: "FOB" };
  const ERR = { source_required: "กรอกแหล่งที่มา", invalid_original_price: "ระบุสกุลเงินและราคาต้นทางคู่กัน", invalid_price_date: "วันที่ของราคาไม่ถูกต้อง", invalid_unit_price: "กรอกราคา" };
  const errOf = (err) => { const c = (err.body && err.body.error) || err.message; return ERR[c] || c; };
  let COMS = [];

  async function loadTower() {
    try {
      const x = await AgroLinkAdminAPI.get(`/admin/commodity-tower?days=${document.getElementById("ctDays").value}`);
      towerEl.innerHTML = tbl(["สินค้า", "รอบเปิดรับ", "ประกาศซื้อ", "ทำสัญญา", "มูลค่าสัญญา (บาท)", "ราคาเฉลี่ยส่งถึง", "ส่งมอบรับแล้ว", "ระหว่างขนส่ง", "คุณภาพการรับ", "สัญญาระยะยาว", "ผู้ซื้อ / ผู้ขาย", "พร้อมขายตอนนี้"],
        x.commodities.map((c) => [
          `<div style="min-width:170px;"><strong>${escapeHtml(c.name_th)}</strong><br><span style="color:var(--gray-500);">${DOMAIN[c.domain] || ""}</span></div>`, c.open_rounds, n(c.published_tons, 0), n(c.contracted_tons, 0), mb(c.contracted_value),
          baht(c.avg_delivered_price), n(c.delivered_tons, 0), n(c.in_transit_tons, 0),
          Number(c.conditional_tons) || Number(c.rejected_tons) ? `มีเงื่อนไข ${n(c.conditional_tons, 0)}<br>ปฏิเสธ <span style="color:${Number(c.rejected_tons) ? "#b42318" : "inherit"};">${n(c.rejected_tons, 0)}</span>` : "-",
          c.active_frameworks, `${c.buyers} / ${c.suppliers}`, n(c.available_tons, 0),
        ]), "ยังไม่มีธุรกรรมในช่วงนี้")
        + `<div style="font-size:12px; color:var(--gray-500); margin-top:4px;">หน่วยตัน · ${x.days} วันล่าสุด (ระหว่างขนส่ง/รอบเปิดรับ/สัญญาระยะยาว/พร้อมขาย = ณ ตอนนี้) · ราคาเฉลี่ยถ่วงปริมาณ บาท/ตัน (ราคาหน้าคลังรวมค่าขนส่งที่ตกลง)</div>`;
    } catch (err) { towerEl.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(errOf(err))}</div>`; }
  }

  async function loadCommodities() {
    if (COMS.length) return;
    COMS = await AgroLinkAdminAPI.get("/admin/commodities");
    const opts = COMS.filter((c) => c.active).map((c) => `<option value="${escapeHtml(c.commodity_id)}">${escapeHtml(c.name_th)} (${DOMAIN[c.domain] || ""})</option>`).join("");
    document.getElementById("apCommodity").innerHTML = `<option value="">— เลือกสินค้า —</option>${opts}`;
    document.getElementById("prCommodity").innerHTML = opts;
  }
  async function loadAp() {
    const cid = document.getElementById("apCommodity").value;
    if (!cid) { apEl.innerHTML = ""; return; }
    try {
      const x = await AgroLinkAdminAPI.get(`/admin/price-intelligence?commodity_id=${cid}&days=${document.getElementById("apDays").value}`);
      const rows = [];
      Object.keys(KIND).forEach((k) => ["delivered", "ex_source"].forEach((b) => {
        const s = x.summary[k] && x.summary[k][b];
        if (!s) return;
        rows.push([`${KIND[k]} · ${BASIS[b]}`, baht(s.avg), baht(s.median), `${baht(s.p25)} – ${baht(s.p75)}`, s.net_avg != null ? baht(s.net_avg) : "-", n(s.qty, 0),
          `${s.n} รายการ · ผู้ขาย ${s.sellers} · ผู้ซื้อ ${s.buyers}`, s.below_threshold ? '<span style="color:#b42318;">ยังไม่เปิดเผยแก่สมาชิก</span>' : "เปิดเผยแล้ว"]);
      }));
      apEl.innerHTML = tbl(["ชนิดราคา", "เฉลี่ย", "มัธยฐาน", "ช่วงกลาง 50%", "สุทธิหลังหักคุณภาพ", "ปริมาณ (ตัน)", "แหล่งข้อมูล", "สมาชิก"], rows, "ยังไม่มีข้อมูลราคา");
    } catch (err) { apEl.innerHTML = `<div class="empty-state">${escapeHtml(errOf(err))}</div>`; }
  }
  async function loadRefs() {
    const el = document.getElementById("prList");
    try {
      const list = await AgroLinkAdminAPI.get("/admin/price-references");
      el.innerHTML = tbl(["วันที่", "สินค้า", "ชนิด / เงื่อนไข", "พื้นที่ / เกรด", "บาท/ตัน", "ต้นทาง", "แหล่งที่มา", ""], list.map((r) => [
        escapeHtml(r.price_date), escapeHtml(r.commodity_name), `${TYPE[r.price_type] || r.price_type} · ${TERMS[r.delivery_terms] || r.delivery_terms}`,
        `${escapeHtml(r.province || "ทั่วประเทศ")}${r.grade ? ` · ${escapeHtml(r.grade)}` : ""}`, baht(r.unit_price),
        r.original_price ? `${n(r.original_price, 4)} ${escapeHtml(r.original_currency)}${r.original_unit ? ` (${escapeHtml(r.original_unit)})` : ""}` : "-",
        `${escapeHtml(r.source)}${r.note ? `<br><span style="color:var(--gray-500);">${escapeHtml(r.note)}</span>` : ""}`,
        `<button type="button" class="btn btn-decline btn-sm" data-pr-del="${escapeHtml(r.ref_id)}">ลบ</button>`,
      ]), "ยังไม่มีราคาอ้างอิง");
    } catch (err) { el.innerHTML = `<div class="empty-state">${escapeHtml(errOf(err))}</div>`; }
  }
  document.getElementById("prForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = (id) => document.getElementById(id).value.trim();
    try {
      await AgroLinkAdminAPI.post("/admin/price-references", {
        commodity_id: v("prCommodity"), price_type: v("prType"), delivery_terms: v("prTerms"), unit_price: Number(v("prPrice")), price_date: v("prDate"), source: v("prSource"),
        grade: v("prGrade"), province: v("prProvince"), original_currency: v("prCur").toUpperCase() || null, original_price: v("prOrig") === "" ? null : Number(v("prOrig")),
        original_unit: v("prOrigUnit"), note: v("prNote"),
      });
      toast("บันทึกราคาอ้างอิงแล้ว");
      document.getElementById("prForm").reset();
      await loadRefs();
    } catch (err) { toast(`บันทึกไม่สำเร็จ: ${errOf(err)}`, true); }
  });
  document.getElementById("prList").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-pr-del]");
    if (!b || !confirm("ลบราคาอ้างอิงนี้?")) return;
    try { await AgroLinkAdminAPI.post(`/admin/price-references/${b.dataset.prDel}/delete`, {}); toast("ลบแล้ว"); await loadRefs(); } catch (err) { toast(errOf(err), true); }
  });
  document.getElementById("apCommodity").addEventListener("change", loadAp);
  document.getElementById("apDays").addEventListener("change", loadAp);
  document.getElementById("ctDays").addEventListener("change", loadTower);
  document.querySelectorAll('[data-page="rice-control"]').forEach((b) => b.addEventListener("click", loadTower));
  document.getElementById("rctRefresh").addEventListener("click", loadTower);
  document.querySelectorAll('[data-page="commodities"]').forEach((b) => b.addEventListener("click", async () => {
    try { await loadCommodities(); } catch (e) { /* แสดงผิดพลาดในรายการแทน */ }
    loadRefs(); loadAp();
  }));
  loadTower();
}());
