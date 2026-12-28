// ระบบจัดซื้อ F4 (grant_price_intelligence_f4.sql) — ข้อมูลราคาตลาดสำหรับสมาชิกที่ผ่าน KYB
// ค่าสรุปเท่านั้น · ซ่อนเมื่อแหล่งข้อมูลไม่ถึง 3 องค์กร · ส่งถึง vs หน้าแหล่ง · แนวโน้มรายเดือน (กราฟเส้น + ตาราง) · ราคาอ้างอิงภายนอก
// โหลดก่อน dashboard.js — เรียกตัวช่วยของ dashboard.js / rice-commodity.js (API, ME, COMMODITIES, loadCommodities, esc, num, money, dOnly, errText, table) ตอนถูกเรียกเท่านั้น

const PRICE_KIND = {
  traded: "ราคาซื้อขายสำเร็จ", offer: "ราคาเสนอขาย (รอบที่ปิดรับแล้ว)", bid: "ราคาเป้าหมายของผู้ซื้อ", listing: "ราคาชี้นำของสินค้าพร้อมขาย", freight: "ค่าขนส่งที่ตกลง",
};
const BASIS_TH = { delivered: "ส่งถึงโรงงาน/จุดรับ", ex_source: "หน้าคลัง/แหล่ง" };
const REF_TYPE = { import: "ราคานำเข้า", market: "ราคาตลาด", farm_gate: "ราคาหน้าแหล่งผลิต", factory: "ราคาหน้าโรงงาน", export: "ราคาส่งออก", other: "อื่น ๆ" };
const REF_TERMS = { delivered: "ส่งถึง", ex_source: "หน้าแหล่ง", cif: "CIF", fob: "FOB" };
// ชุดสีกราฟ (ลำดับ 3 สีแรกของชุดสีอ้างอิงที่ผ่านการตรวจตาบอดสี) — ชนิดราคาเดิมใช้สีเดิมเสมอ
const SERIES_COLOR = { traded: "#257de0", offer: "#f47230", bid: "#00b894", listing: "#00b894" };
const TREND_KINDS = { delivered: ["traded", "offer", "bid"], ex_source: ["traded", "offer", "listing"] };
const MONTH_TH = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const monthLabel = (m) => `${MONTH_TH[Number(m.slice(5, 7)) - 1]} ${String(Number(m.slice(0, 4)) + 543).slice(2)}`;
let PRICE_DATA = null;
let PRICE_OVERVIEW = null;

function statBox(kind, basis, s) {
  if (!s) return "";
  const title = `${PRICE_KIND[kind]} · ${BASIS_TH[basis]}`;
  if (s.suppressed) return `<div class="stat-card"><div class="label">${esc(title)}</div><div class="value" style="font-size:15px; color:var(--gray-500);">ข้อมูลไม่พอ</div><div class="sub">ต้องมีอย่างน้อย 3 องค์กรจึงแสดง</div></div>`;
  return `<div class="stat-card"><div class="label">${esc(title)}</div><div class="value" style="font-size:20px;">${money(s.avg)}</div>
    <div class="sub">บาท/ตัน (เฉลี่ยถ่วงปริมาณ) · มัธยฐาน ${money(s.median)}<br>ช่วงกลาง 50%: ${money(s.p25)} – ${money(s.p75)}${s.qty ? ` · ${num(s.qty, 0)} ตัน` : ""}
    ${s.net_avg != null && s.net_avg !== s.avg ? `<br>สุทธิหลังหักคุณภาพ <strong>${money(s.net_avg)}</strong>` : ""}</div></div>`;
}

/** กราฟเส้นแนวโน้มรายเดือน (SVG ในหน้า) — เส้น 2px · จุด ≥ 8px · ป้ายชื่อท้ายเส้น · tooltip ที่จุด · ช่วงที่ข้อมูลไม่พอเว้นว่าง */
function trendChart(trend, basis) {
  const kinds = TREND_KINDS[basis];
  const series = kinds.map((k) => ({ k, pts: trend.map((m, i) => ({ i, m: m.month, v: m[k] && m[k][basis] && !m[k][basis].suppressed ? m[k][basis].avg : null })) }))
    .filter((s) => s.pts.some((p) => p.v != null));
  if (!series.length) return '<div class="empty-state">ยังไม่มีข้อมูลรายเดือนที่เปิดเผยได้</div>';
  const vals = series.flatMap((s) => s.pts.filter((p) => p.v != null).map((p) => p.v));
  // แกน y แบบค่ากลม (ขั้น 1/2/5 × 10^n)
  const rawLo = Math.min(...vals); const rawHi = Math.max(...vals);
  const span = Math.max(rawHi - rawLo, rawHi * 0.04, 1);
  const mag = 10 ** Math.floor(Math.log10(span / 3));
  const step = [1, 2, 5, 10].map((f) => f * mag).find((st) => span / st <= 4);
  const lo = Math.floor(rawLo / step) * step - (rawLo % step === 0 ? step : 0);
  const hi = Math.ceil(rawHi / step) * step + (rawHi % step === 0 ? step : 0);
  const W = 760; const H = 260; const L = 64; const R = 150; const T = 14; const B = 34;
  const x = (i) => L + (trend.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (trend.length - 1));
  const y = (v) => T + ((hi - v) * (H - T - B)) / (hi - lo);
  const ticks = [];
  for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(v);
  const grid = ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="currentColor" stroke-opacity="0.12"/>
    <text x="${L - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="currentColor" fill-opacity="0.65">${Math.round(v).toLocaleString("th-TH")}</text>`).join("");
  const xl = trend.map((m, i) => (trend.length <= 12 || i % 2 === 0 ? `<text x="${x(i).toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="11" fill="currentColor" fill-opacity="0.65">${monthLabel(m.month)}</text>` : "")).join("");
  // ป้ายชื่อท้ายเส้น: เลื่อนขึ้น/ลงไม่ให้ทับกัน (ห่างอย่างน้อย 14px)
  const lastOf = (s) => [...s.pts].reverse().find((p) => p.v != null);
  const labelY = new Map();
  series.map((s) => ({ k: s.k, y: y(lastOf(s).v) })).sort((a, b) => a.y - b.y).forEach((l, i, arr) => {
    const prev = i ? labelY.get(arr[i - 1].k) : -Infinity;
    labelY.set(l.k, Math.max(l.y, prev + 14));
  });
  const lines = series.map((s) => {
    const c = SERIES_COLOR[s.k];
    // เส้นขาดเมื่อเดือนใดข้อมูลไม่พอ (ไม่ลากเส้นข้ามช่วงว่าง)
    let d = ""; let pen = false;
    s.pts.forEach((p) => { if (p.v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`; pen = true; });
    const dots = s.pts.filter((p) => p.v != null).map((p) => `<circle cx="${x(p.i).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="4" fill="${c}" stroke="var(--white, #fff)" stroke-width="2">
        <title>${PRICE_KIND[s.k]} · ${monthLabel(p.m)}: ${money(p.v)} บาท/ตัน</title></circle>
        <circle cx="${x(p.i).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="11" fill="transparent"><title>${PRICE_KIND[s.k]} · ${monthLabel(p.m)}: ${money(p.v)} บาท/ตัน</title></circle>`).join("");
    const last = lastOf(s);
    return `<path d="${d}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${dots}
      <text x="${(x(last.i) + 10).toFixed(1)}" y="${(labelY.get(s.k) + 4).toFixed(1)}" font-size="11.5" fill="currentColor">${esc(PRICE_KIND[s.k].replace(/ \(.*\)$/, ""))}</text>`;
  }).join("");
  const legend = series.map((s) => `<span style="display:inline-flex; align-items:center; gap:6px; margin-right:14px;"><span style="width:14px; height:3px; border-radius:2px; background:${SERIES_COLOR[s.k]};"></span>${esc(PRICE_KIND[s.k])}</span>`).join("");
  return `<figure style="margin:0;">
      <div style="font-size:12.5px; margin-bottom:4px;">${legend}</div>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="แนวโน้มราคาเฉลี่ยรายเดือน (${BASIS_TH[basis]}) บาท/ตัน" style="width:100%; max-width:${W}px; height:auto; color:var(--gray-800, #1f2937);">${grid}${xl}${lines}</svg>
      <figcaption class="muted" style="font-size:12px;">ราคาเฉลี่ยถ่วงปริมาณรายเดือน (บาท/ตัน · ${BASIS_TH[basis]}) — เดือนที่มีแหล่งข้อมูลไม่ถึง 3 องค์กรเว้นว่าง · ชี้ที่จุดเพื่อดูค่า</figcaption>
    </figure>`;
}
function trendTable(trend, basis) {
  const kinds = TREND_KINDS[basis];
  const cell = (m, k) => { const s = m[k] && m[k][basis]; return !s ? "-" : (s.suppressed ? '<span class="muted">ไม่พอ</span>' : money(s.avg)); };
  return table(["เดือน", ...kinds.map((k) => PRICE_KIND[k])], trend.map((m) => [monthLabel(m.month), ...kinds.map((k) => cell(m, k))]));
}

async function loadPriceOverview() {
  const el = document.getElementById("pxOverview");
  try {
    PRICE_OVERVIEW = await API.get(`/ricetrade/prices/overview?days=${document.getElementById("pxDays").value}`);
    const pick = (c, key) => c.cur[key];
    const chg = (c, key) => {
      const a = c.cur[key]; const b = c.prev[key];
      if (!a || a.suppressed || !b || b.suppressed || !b.avg) return "";
      const p = ((a.avg - b.avg) / b.avg) * 100;
      return ` <span style="font-size:12px; color:${p > 0 ? "#b42318" : "var(--green-700)"};">${p > 0 ? "▲" : "▼"} ${num(Math.abs(p), 1)}%</span>`;
    };
    const v = (c, key) => { const s = pick(c, key); return !s ? "-" : (s.suppressed ? '<span class="muted">ไม่พอ</span>' : `${money(s.avg)}${chg(c, key)}`); };
    el.innerHTML = PRICE_OVERVIEW.commodities.length ? table(["สินค้า", "ซื้อขายสำเร็จ (ส่งถึง)", "ซื้อขายสำเร็จ (หน้าแหล่ง)", "เสนอขาย (ส่งถึง)", "ราคาชี้นำ (หน้าแหล่ง)", ""],
      PRICE_OVERVIEW.commodities.map((c) => [esc(c.name_th), v(c, "traded_delivered"), v(c, "traded_ex_source"), v(c, "offer_delivered"), v(c, "listing_ex_source"),
        `<button type="button" class="btn btn-ghost btn-sm" data-px-pick="${esc(c.commodity_id)}">ดูรายละเอียด</button>`]))
      + `<div class="detail-line muted" style="font-size:12px;">บาท/ตัน · ${PRICE_OVERVIEW.days} วันล่าสุด · ▲▼ เทียบกับ ${PRICE_OVERVIEW.days} วันก่อนหน้า</div>`
      : '<div class="empty-state">ยังไม่มีข้อมูลราคาในช่วงนี้</div>';
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
async function loadPriceDetail() {
  const el = document.getElementById("pxDetail");
  const cid = document.getElementById("pxCommodity").value;
  if (!cid) { el.innerHTML = ""; return; }
  const q = new URLSearchParams({ commodity_id: cid, days: document.getElementById("pxDays").value, months: "12" });
  const prov = document.getElementById("pxProvince").value;
  const grade = document.getElementById("pxGrade").value;
  if (prov) q.set("province", prov);
  if (grade) q.set("grade", grade);
  el.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
  try {
    PRICE_DATA = await API.get(`/ricetrade/prices?${q}`);
    const keep = (id, list) => {
      const s = document.getElementById(id); const cur = s.value;
      s.innerHTML = `<option value="">${id === "pxProvince" ? "ทั่วประเทศ" : "ทุกเกรด"}</option>${list.map((x) => `<option value="${esc(x)}">${esc(x)}</option>`).join("")}`;
      s.value = list.includes(cur) ? cur : "";
    };
    keep("pxProvince", PRICE_DATA.provinces);
    keep("pxGrade", PRICE_DATA.grades);
    const basis = document.querySelector('input[name="pxBasis"]:checked').value;
    const boxes = Object.keys(PRICE_KIND).flatMap((k) => ["delivered", "ex_source"].map((b) => statBox(k, b, PRICE_DATA.summary[k][b]))).filter(Boolean);
    el.innerHTML = `
      <div class="summary-grid">${boxes.join("") || '<div class="empty-state">ยังไม่มีข้อมูลราคาของสินค้านี้ในช่วงที่เลือก</div>'}</div>
      <div class="section-title" style="margin-top:16px;">📈 แนวโน้ม 12 เดือน</div>
      ${trendChart(PRICE_DATA.trend, basis)}
      <details style="margin-top:6px;"><summary style="cursor:pointer; font-size:13px;">ดูเป็นตาราง</summary>${trendTable(PRICE_DATA.trend, basis)}</details>
      ${PRICE_DATA.references.length ? `<div class="section-title" style="margin-top:16px;">🔖 ราคาอ้างอิงจากแหล่งภายนอก (ทีมงานบันทึก)</div>
        ${table(["วันที่", "ชนิดราคา", "เงื่อนไข", "พื้นที่ / เกรด", "บาท/ตัน", "ราคาต้นทาง", "แหล่งที่มา"], PRICE_DATA.references.map((r) => [
    dOnly(r.price_date), esc(REF_TYPE[r.price_type] || r.price_type), esc(REF_TERMS[r.delivery_terms] || r.delivery_terms), `${esc(r.province || "ทั่วประเทศ")}${r.grade ? ` · ${esc(r.grade)}` : ""}`,
    money(r.unit_price), r.original_price ? `${num(r.original_price, 4)} ${esc(r.original_currency)}${r.original_unit ? ` (${esc(r.original_unit)})` : ""}` : "-", `${esc(r.source)}${r.note ? `<br><span class="muted">${esc(r.note)}</span>` : ""}`,
  ]))}` : ""}`;
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
async function initPrices() {
  await loadCommodities();
  const sel = document.getElementById("pxCommodity");
  if (!sel.options.length) {
    sel.innerHTML = `<option value="">— เลือกสินค้า —</option>${COMMODITIES.map((c) => `<option value="${esc(c.commodity_id)}">${esc(c.name_th)}${DOMAIN_SUFFIX[c.domain] || ""}</option>`).join("")}`;
    const material = feedChoice('prices') || ExportPortal.material('prices', COMMODITIES);
    if (material) sel.value = material.commodity_id;
    sel.addEventListener("change", () => { document.getElementById("pxProvince").value = ""; document.getElementById("pxGrade").value = ""; loadPriceDetail(); });
    ["pxProvince", "pxGrade"].forEach((id) => document.getElementById(id).addEventListener("change", loadPriceDetail));
    document.getElementById("pxDays").addEventListener("change", () => { loadPriceOverview(); loadPriceDetail(); });
    document.querySelectorAll('input[name="pxBasis"]').forEach((r) => r.addEventListener("change", loadPriceDetail));
  }
  await loadPriceOverview();
  if (sel.value) await loadPriceDetail();
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-px-pick]");
  if (!b) return;
  document.getElementById("pxCommodity").value = b.dataset.pxPick;
  loadPriceDetail();
  document.getElementById("pxDetail").scrollIntoView({ behavior: "smooth" });
});

/** ผู้ซื้อ: แนะนำราคาตลาดใต้ช่องราคาเป้าหมายตอนเปิดความต้องการซื้อ */
async function priceHint(commodityId, elId) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.textContent = "";
  if (!commodityId || !ME || !ME.kyb_verified) return;
  try {
    if (!PRICE_OVERVIEW || PRICE_OVERVIEW.days !== 90) PRICE_OVERVIEW = await API.get("/ricetrade/prices/overview?days=90");
    const c = PRICE_OVERVIEW.commodities.find((x) => x.commodity_id === commodityId);
    const s = c && c.cur.traded_delivered;
    const o = c && c.cur.offer_delivered;
    const parts = [];
    if (s && !s.suppressed) parts.push(`ซื้อขายสำเร็จเฉลี่ย ${money(s.avg)}`);
    if (o && !o.suppressed) parts.push(`เสนอขายเฉลี่ย ${money(o.avg)}`);
    el.textContent = parts.length ? `ราคาตลาด 90 วัน (ส่งถึง): ${parts.join(" · ")} บาท/ตัน` : "";
  } catch (e) { el.textContent = ""; }
}
