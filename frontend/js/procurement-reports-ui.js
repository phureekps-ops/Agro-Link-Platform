/**
 * AgroLink — หน้ารายงานระบบจัดซื้อ (Rice Procurement SDS R5) ใช้ร่วมกันระหว่างพอร์ทัลระบบจัดซื้อและพอร์ทัลแอดมิน
 *   AgroLinkProcReports.mount(el, { base, get(path) → Promise<json>, getBlob(path) → Promise<Blob>, toast(msg, isErr), admin })
 *     base: '/ricetrade/reports' (สมาชิก) หรือ '/admin/procurement-reports' (ทีมงาน)
 *   KPI 17 ตัว (แยกปริมาณแต่ละขั้น) + งานค้าง · กราฟปริมาณตามสินค้า + ความคืบหน้าการรับสินค้า · รายงาน 10 ชุด · ส่งออก CSV / Excel
 */
(function () {
  "use strict";
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v, d = 2) => (v == null ? "–" : Number(v).toLocaleString("th-TH", { maximumFractionDigits: d }));
  const money = (v) => (v == null ? "–" : Number(v).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const ERR = {
    invalid_date: "วันที่ไม่ถูกต้อง", invalid_date_range: "วันเริ่มต้องไม่หลังวันสิ้นสุด", invalid_rice_type: "ชนิดข้าวไม่ถูกต้อง", invalid_party: "คู่ค้าไม่ถูกต้อง",
    no_report_role: "บทบาทของท่านยังไม่มีรายงานในระบบจัดซื้อ (ต้องเป็นผู้ซื้อ หยง หรือผู้ขายที่ผ่าน KYB)", side_not_allowed: "มุมมองนี้ไม่ตรงกับบทบาทของท่าน",
    staff_permission_denied: "บทบาทพนักงานของท่านเปิดรายงานไม่ได้", report_not_found: "ไม่พบรายงาน",
  };
  const errText = (e) => { const b = (e && e.body) || {}; return ERR[b.error] || ERR[e && e.message] || b.error || (e && e.message) || "เกิดข้อผิดพลาด"; };
  // สีชุดข้อมูลตามลำดับคงที่ (ผ่านตัวตรวจ CVD ของชุดสีอ้างอิง): ต้องการ · ทำสัญญา · รับแล้ว
  const SERIES = [["required", "ต้องการ", "#257de0"], ["contracted", "ทำสัญญา", "#f47230"], ["accepted", "รับแล้ว", "#00b894"]];
  const CSS = `
    .pr-wrap { display:flex; flex-direction:column; gap:14px; }
    .pr-filters { display:flex; flex-wrap:wrap; gap:10px; align-items:flex-end; }
    .pr-filters .field { display:flex; flex-direction:column; gap:4px; min-width:130px; }
    .pr-filters label { font-size:12px; color:#5d6a62; }
    .pr-filters select, .pr-filters input { font:inherit; font-size:13.5px; padding:7px 9px; border:1px solid #cfd8d2; border-radius:8px; background:#fff; }
    .pr-group h4 { margin:4px 0 8px; font-size:13.5px; color:#3d4a42; }
    .pr-cards { display:grid; grid-template-columns:repeat(auto-fill, minmax(190px, 1fr)); gap:10px; }
    .pr-card { background:#fff; border:1px solid #e1e7e3; border-radius:10px; padding:10px 12px; }
    .pr-card .v { font-size:19px; font-weight:700; color:#1d2a22; font-variant-numeric:tabular-nums; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .pr-card .l { font-size:12px; color:#5d6a62; margin-top:2px; line-height:1.35; }
    .pr-card .u { font-size:12px; font-weight:400; color:#5d6a62; margin-left:3px; }
    .pr-card.warn .v { color:#9a5b00; }
    .pr-charts { display:grid; grid-template-columns:repeat(auto-fit, minmax(340px, 1fr)); gap:12px; }
    .pr-chart { background:#fff; border:1px solid #e1e7e3; border-radius:10px; padding:12px; }
    .pr-chart h4 { margin:0 0 6px; font-size:13.5px; }
    .pr-legend { display:flex; gap:14px; font-size:12px; color:#3d4a42; margin-bottom:6px; flex-wrap:wrap; }
    .pr-legend i { display:inline-block; width:10px; height:10px; border-radius:2px; margin-right:5px; vertical-align:-1px; }
    .pr-chart svg { width:100%; height:auto; display:block; }
    .pr-chart svg text { font-family:inherit; }
    .pr-tip { position:fixed; pointer-events:none; background:#1d2a22; color:#fff; font-size:12px; padding:6px 8px; border-radius:6px; z-index:50; display:none; white-space:nowrap; }
    .pr-rep { background:#fff; border:1px solid #e1e7e3; border-radius:10px; padding:12px; }
    .pr-table-wrap { overflow:auto; max-height:560px; border:1px solid #e1e7e3; border-radius:8px; margin-top:10px; }
    .pr-table { border-collapse:collapse; font-size:12.5px; width:100%; }
    .pr-table th { position:sticky; top:0; background:#eef4ea; text-align:left; padding:6px 8px; border-bottom:1px solid #d5ddd7; white-space:nowrap; }
    .pr-table td { padding:5px 8px; border-bottom:1px solid #eef1ef; vertical-align:top; white-space:nowrap; }
    .pr-table td.n { text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }
    .pr-table tr.tot td { font-weight:700; background:#f7faf5; position:sticky; bottom:0; }
    .pr-muted { color:#5d6a62; font-size:12.5px; }
    .pr-actions { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }`;

  function mount(el, opt) {
    if (!document.getElementById("prCss")) { const s = document.createElement("style"); s.id = "prCss"; s.textContent = CSS; document.head.appendChild(s); }
    let tip = document.querySelector(".pr-tip");
    if (!tip) { tip = document.createElement("div"); tip.className = "pr-tip"; document.body.appendChild(tip); }
    let OPT = null;
    let REPORT = "procurement";
    let SEQ = 0;

    const q = () => {
      const v = (id) => { const x = el.querySelector(`[data-pr="${id}"]`); return x ? x.value.trim() : ""; };
      const p = new URLSearchParams();
      if (v("side")) p.set("side", v("side"));
      ["from", "to", "rice_type", "province"].forEach((k) => { if (v(k)) p.set(k, v(k)); });
      const demo = el.querySelector('[data-pr="include_demo"]');
      if (demo && demo.checked) p.set("include_demo", "1");
      const party = v("party");
      if (party) { const [k, id] = party.split(":"); p.set(k === "b" ? "buyer_id" : "supplier_id", id); }
      return p;
    };
    const qs = (extra = {}) => { const p = q(); Object.entries(extra).forEach(([k, v]) => p.set(k, v)); const s = p.toString(); return s ? `?${s}` : ""; };

    async function init() {
      el.innerHTML = '<div class="pr-muted">กำลังโหลด…</div>';
      try { OPT = await opt.get(`${opt.base}/options`); } catch (e) { el.innerHTML = `<div class="empty-state">${esc(errText(e))}</div>`; return; }
      renderShell();
      await refresh();
    }
    function partyOptions(side) {
      const b = side === "buyer" ? [] : OPT.buyers || [];
      const s = side === "supplier" ? [] : OPT.suppliers || [];
      return `<option value="">ทั้งหมด</option>${b.length ? `<optgroup label="ผู้ซื้อ">${b.map((x) => `<option value="b:${esc(x.org_id)}">${esc(x.org_name)}</option>`).join("")}</optgroup>` : ""}${s.length ? `<optgroup label="ผู้ขาย">${s.map((x) => `<option value="s:${esc(x.org_id)}">${esc(x.org_name)}</option>`).join("")}</optgroup>` : ""}`;
    }
    function renderShell() {
      const sides = OPT.sides || [];
      const regions = {};
      (OPT.provinces || []).forEach((p) => { (regions[p.region] = regions[p.region] || []).push(p.name); });
      el.innerHTML = `
        <div class="pr-wrap">
          <div class="panel pr-filters">
            ${sides.length > 1 ? `<div class="field"><label>มุมมอง</label><select data-pr="side">${sides.map((s) => `<option value="${s}"${s === OPT.side ? " selected" : ""}>${s === "buyer" ? "ผู้ซื้อ" : "ผู้ขาย"}</option>`).join("")}</select></div>` : ""}
            <div class="field"><label>ตั้งแต่วันที่</label><input type="date" data-pr="from"></div>
            <div class="field"><label>ถึงวันที่</label><input type="date" data-pr="to"></div>
            <div class="field" data-pr-rice><label>ชนิดข้าว</label><select data-pr="rice_type"><option value="">ทั้งหมด</option>${OPT.rice_types.map((r) => `<option value="${esc(r.key)}">${esc(r.label)}</option>`).join("")}</select></div>
            <div class="field"><label>จังหวัดต้นทางสินค้า</label><select data-pr="province"><option value="">ทั้งหมด</option>${Object.entries(regions).map(([rg, ps]) => `<optgroup label="${esc(rg)}">${ps.map((p) => `<option>${esc(p)}</option>`).join("")}</optgroup>`).join("")}</select></div>
            <div class="field" style="min-width:220px;"><label>${opt.admin ? "ผู้ซื้อ / ผู้ขาย" : "คู่ค้า"}</label><select data-pr="party">${partyOptions(OPT.side)}</select></div>
            ${opt.admin ? '<label class="pr-muted" style="display:flex; gap:6px; align-items:center; padding-bottom:8px;"><input type="checkbox" data-pr="include_demo" style="width:auto;"> รวมข้อมูลตัวอย่าง (DEMO)</label>' : ""}
            <button type="button" class="btn btn-primary btn-sm" data-pr-go="1">แสดง</button>
            <button type="button" class="btn btn-ghost btn-sm" data-pr-clear="1">ล้างตัวกรอง</button>
          </div>
          <div class="pr-muted">KPI ใช้ช่วง "วันที่ประกาศความต้องการ" · ปริมาณแต่ละขั้นนับแยกกัน (ตัน) · ข้อมูลจากรายการจริงในระบบ${opt.admin ? " ทุกองค์กร" : " ที่ท่านเกี่ยวข้องเท่านั้น"}</div>
          <div data-pr-kpi></div>
          <div class="pr-charts"><div class="pr-chart" data-pr-ch1></div><div class="pr-chart" data-pr-ch2></div></div>
          <div class="pr-rep">
            <div class="pr-actions">
              <select data-pr="report" style="font:inherit; padding:7px 9px; border:1px solid #cfd8d2; border-radius:8px; min-width:280px;">${OPT.reports.map((r, i) => `<option value="${esc(r.key)}"${r.key === REPORT ? " selected" : ""}>${i + 1}. ${esc(r.title)}</option>`).join("")}</select>
              <button type="button" class="btn btn-primary btn-sm" data-pr-view="1">ดูรายงาน</button>
              <button type="button" class="btn btn-ghost btn-sm" data-pr-dl="csv">⬇ CSV</button>
              <button type="button" class="btn btn-ghost btn-sm" data-pr-dl="xlsx">⬇ Excel</button>
            </div>
            <div data-pr-table><div class="pr-muted" style="margin-top:8px;">เลือกรายงานแล้วกด "ดูรายงาน"</div></div>
          </div>
        </div>`;
    }

    const card = (v, label, unit = "", cls = "") => `<div class="pr-card ${cls}"><div class="v">${v}<span class="u">${unit}</span></div><div class="l">${label}</div></div>`;
    function renderKpi(x) {
      const k = x.kpi;
      const sup = x.side === "supplier";
      const groups = [
        ["ความต้องการและการจับคู่", [
          card(num(k.requirements, 0), sup ? "ความต้องการที่ท่านเสนอขาย" : "ความต้องการซื้อ", "รายการ"), card(num(k.required_qty), sup ? "ปริมาณที่ผู้ซื้อต้องการ (รอบที่ท่านเสนอ)" : "ปริมาณที่ต้องการ", "ตัน"),
          card(num(k.quotations, 0), "ข้อเสนอขาย", "รายการ"), card(num(k.quoted_qty), "ปริมาณที่เสนอขาย", "ตัน"),
          card(num(k.matched_qty), "จับคู่แล้ว (ผู้ซื้อยืนยัน)", "ตัน"), card(num(k.contracted_qty), "ทำสัญญาแล้ว (ผู้ขายยืนยัน)", "ตัน"),
          ...(k.shortage_qty == null ? [] : [card(num(k.shortage_qty), "ขาดจากที่ต้องการ", "ตัน", k.shortage_qty > 0 ? "warn" : "")]),
          card(money(k.po_value), "มูลค่าใบสั่งซื้อ", "บาท"), card(num(k.active_pos, 0), "ใบสั่งซื้อที่ยังส่งไม่ครบ", "ใบ"),
        ]],
        ...(k.available_qty == null ? [] : [["สต็อก (ยอด ณ ปัจจุบัน)", [card(num(k.available_qty), "ขายได้ (Free)", "ตัน"), card(num(k.reserved_qty), "จองแล้ว", "ตัน")]]]),
        ["คุณภาพและการส่งมอบ", [
          card(num(k.inspected_qty), "ผ่านการตรวจคุณภาพแล้ว", "ตัน"), card(num(k.quality_approved_qty), "คุณภาพผ่าน (ชั้น A–C / ผู้ตรวจให้ผ่าน)", "ตัน"),
          card(num(k.dispatched_qty), "ส่งออกจากต้นทาง", "ตัน"), card(num(k.delivered_qty), "ถึงปลายทาง", "ตัน"), card(num(k.accepted_qty), "ผู้ซื้อรับแล้ว", "ตัน"),
          card(num(k.rejected_qty), "ปฏิเสธ", "ตัน", k.rejected_qty > 0 ? "warn" : ""), card(num(k.pending_deliveries, 0), "เที่ยวรอผู้ซื้อตรวจรับ", "เที่ยว", k.pending_deliveries ? "warn" : ""),
          card(num(k.pending_inspections, 0), "คำขอตรวจที่ยังไม่เสร็จ", "รายการ"),
        ]],
        ["การเงิน", [
          card(money(k.outstanding_settlement), "ยอดค้างตามใบสรุปยอด", "บาท", k.outstanding_settlement > 0 ? "warn" : ""), card(num(k.pending_settlements, 0), "ใบสรุปยอดรอดำเนินการ", "ใบ"),
          card(money(k.completed_value), "มูลค่าธุรกรรมที่ปิดยอดแล้ว", "บาท"),
          card(money(k.agrolink_fees), opt.admin ? "รายได้ค่าธรรมเนียม AgroLink" : "ค่าธรรมเนียม AgroLink ที่ท่านต้องจ่าย", "บาท"),
          card(money(k.agrolink_fees_paid), "ค่าธรรมเนียมที่ชำระแล้ว", "บาท"),
        ]],
      ];
      el.querySelector("[data-pr-kpi]").innerHTML = `<div class="pr-muted" style="margin-bottom:6px;">ตัวกรอง: ${esc(x.filters)}</div>${groups.map(([h, cards]) => `<div class="pr-group"><h4>${h}</h4><div class="pr-cards">${cards.join("")}</div></div>`).join("")}`;
      renderByProduct(x.by_product, x.side);
      renderFunnel(k);
    }
    const hover = (svg) => {
      svg.addEventListener("mousemove", (e) => { const t = e.target.closest("[data-tip]"); if (!t) { tip.style.display = "none"; return; } tip.textContent = t.dataset.tip; tip.style.display = "block"; tip.style.left = `${e.clientX + 12}px`; tip.style.top = `${e.clientY + 12}px`; });
      svg.addEventListener("mouseleave", () => { tip.style.display = "none"; });
    };
    function renderByProduct(rows, side) {
      const box = el.querySelector("[data-pr-ch1]");
      const series = side === "supplier" ? SERIES.slice(1) : SERIES;
      if (!rows.length) { box.innerHTML = '<h4>ปริมาณตามชนิดสินค้า</h4><div class="pr-muted">ยังไม่มีข้อมูล</div>'; return; }
      const W = 560; const rowH = 16 * series.length + 16; const L = 120; const R = 70; const H = rows.length * rowH + 24;
      const max = Math.max(1, ...rows.flatMap((r) => series.map(([k]) => r[k] || 0)));
      const sx = (v) => ((W - L - R) * v) / max;
      const bars = rows.map((r, i) => {
        const y0 = 8 + i * rowH;
        return `<text x="${L - 8}" y="${y0 + (rowH - 16) / 2 + 4}" text-anchor="end" font-size="12" fill="#3d4a42">${esc(r.label)}</text>${series.map(([k, lab, color], j) => {
          const y = y0 + j * 16; const w = Math.max(sx(r[k] || 0), r[k] ? 2 : 0);
          return `<g data-tip="${esc(`${r.label} · ${lab} ${num(r[k])} ตัน`)}"><rect x="${L}" y="${y}" width="${W - L - R}" height="14" fill="transparent"/><rect x="${L}" y="${y + 1}" width="${w}" height="12" rx="3" fill="${color}"/>
            <text x="${L + w + 6}" y="${y + 11}" font-size="11" fill="#5d6a62">${num(r[k], 0)}</text></g>`;
        }).join("")}`;
      }).join("");
      box.innerHTML = `<h4>ปริมาณตามชนิดสินค้า (ตัน)</h4>
        <div class="pr-legend">${series.map(([, lab, c]) => `<span><i style="background:${c}"></i>${lab}</span>`).join("")}</div>
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="ปริมาณที่ต้องการ ทำสัญญา และรับแล้ว แยกตามชนิดสินค้า">
          <line x1="${L}" y1="4" x2="${L}" y2="${H - 12}" stroke="#d5ddd7"/>${bars}</svg>`;
      hover(box.querySelector("svg"));
    }
    function renderFunnel(k) {
      const box = el.querySelector("[data-pr-ch2]");
      const st = [["ทำสัญญา", k.contracted_qty], ["ส่งออกจากต้นทาง", k.dispatched_qty], ["ถึงปลายทาง", k.delivered_qty], ["ผู้ซื้อรับแล้ว", k.accepted_qty], ["ปฏิเสธ", k.rejected_qty]];
      const base = Math.max(1, ...st.map(([, v]) => v || 0));
      const W = 560; const L = 120; const R = 110; const H = st.length * 30 + 10;
      box.innerHTML = `<h4>ความคืบหน้าการรับสินค้า (ตัน)</h4><div class="pr-muted" style="margin-bottom:6px;">เทียบกับปริมาณที่ทำสัญญา</div>
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="ปริมาณแต่ละขั้น: ทำสัญญา ส่งออกจากต้นทาง ถึงปลายทาง รับแล้ว ปฏิเสธ">
          <line x1="${L}" y1="2" x2="${L}" y2="${H - 4}" stroke="#d5ddd7"/>
          ${st.map(([lab, v], i) => {
            const y = 6 + i * 30; const w = Math.max(((W - L - R) * (v || 0)) / base, v ? 2 : 0);
            const pct = k.contracted_qty ? ` (${num(((v || 0) / k.contracted_qty) * 100, 1)}%)` : "";
            return `<g data-tip="${esc(`${lab} ${num(v)} ตัน${pct}`)}"><rect x="${L}" y="${y}" width="${W - L - R}" height="22" fill="transparent"/>
              <text x="${L - 8}" y="${y + 15}" text-anchor="end" font-size="12" fill="#3d4a42">${lab}</text>
              <rect x="${L}" y="${y + 3}" width="${w}" height="16" rx="4" fill="${i === 4 ? "#ec4647" : "#257de0"}"/>
              <text x="${L + w + 6}" y="${y + 15}" font-size="11.5" fill="#3d4a42">${num(v, 0)}${i ? `<tspan fill="#5d6a62">${pct}</tspan>` : ""}</text></g>`;
          }).join("")}</svg>`;
      hover(box.querySelector("svg"));
    }

    async function refresh() {
      const my = ++SEQ;
      const box = el.querySelector("[data-pr-kpi]");
      box.innerHTML = '<div class="pr-muted">กำลังคำนวณ…</div>';
      try {
        const x = await opt.get(`${opt.base}/kpi${qs()}`);
        if (my !== SEQ) return;
        renderKpi(x);
      } catch (e) { box.innerHTML = `<div class="empty-state">${esc(errText(e))}</div>`; }
      if (el.querySelector("[data-pr-table] table")) view();
    }
    async function view() {
      REPORT = el.querySelector('[data-pr="report"]').value;
      const box = el.querySelector("[data-pr-table]");
      box.innerHTML = '<div class="pr-muted" style="margin-top:8px;">กำลังโหลด…</div>';
      try {
        const r = await opt.get(`${opt.base}/${REPORT}${qs()}`);
        const SHOW = 300;
        const cell = (c, v) => (["number", "money"].includes(c.type) ? `<td class="n">${c.type === "money" ? money(v) : num(v)}</td>` : `<td>${esc(v)}</td>`);
        const hasTot = Object.keys(r.totals).length > 0;
        box.innerHTML = `
          <div class="pr-muted" style="margin-top:8px;"><strong>${esc(r.title)}</strong> · ${r.rows.length.toLocaleString("th-TH")} แถว${r.truncated ? ` (แสดงสูงสุด ${r.max_rows.toLocaleString("th-TH")} แถว — กรองให้แคบลงเพื่อดูทั้งหมด)` : ""} · ช่วงวันที่อิง: ${esc(r.date_basis)} · ตัวกรอง: ${esc(r.filters)}</div>
          ${r.rows.length ? `<div class="pr-table-wrap"><table class="pr-table"><thead><tr>${r.columns.map((c) => `<th>${esc(c.header)}</th>`).join("")}</tr></thead>
            <tbody>${r.rows.slice(0, SHOW).map((row) => `<tr>${r.columns.map((c) => cell(c, row[c.key])).join("")}</tr>`).join("")}
            ${hasTot ? `<tr class="tot">${r.columns.map((c, i) => (i === 0 ? "<td>รวมทุกแถว</td>" : r.totals[c.key] === undefined ? "<td></td>" : cell(c, r.totals[c.key]))).join("")}</tr>` : ""}</tbody></table></div>
            ${r.rows.length > SHOW ? `<div class="pr-muted" style="margin-top:6px;">แสดง ${SHOW} แถวแรกบนหน้าจอ — ดาวน์โหลด CSV/Excel เพื่อดูครบทุกแถว</div>` : ""}` : '<div class="empty-state" style="margin-top:8px;">ไม่มีข้อมูลตามตัวกรอง</div>'}`;
      } catch (e) { box.innerHTML = `<div class="empty-state">${esc(errText(e))}</div>`; }
    }
    async function download(fmt, btn) {
      const key = el.querySelector('[data-pr="report"]').value;
      btn.disabled = true;
      try {
        const blob = await opt.getBlob(`${opt.base}/${key}${qs({ format: fmt })}`);
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `agrolink-${key}-${new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)}.${fmt}`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        if (opt.toast) opt.toast(`ดาวน์โหลด ${fmt === "xlsx" ? "Excel" : "CSV"} แล้ว`);
      } catch (e) { if (opt.toast) opt.toast(errText(e), true); }
      btn.disabled = false;
    }

    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-pr-go]")) refresh();
      else if (e.target.closest("[data-pr-clear]")) { el.querySelectorAll(".pr-filters input, .pr-filters select:not([data-pr=side])").forEach((i) => { i.value = ""; }); refresh(); }
      else if (e.target.closest("[data-pr-view]")) view();
      else { const d = e.target.closest("[data-pr-dl]"); if (d) download(d.dataset.prDl, d); }
    });
    el.addEventListener("change", (e) => {
      if (e.target.matches('[data-pr="side"]')) {
        const side = e.target.value;
        opt.get(`${opt.base}/options?side=${encodeURIComponent(side)}`).then((o) => { OPT.buyers = o.buyers; OPT.suppliers = o.suppliers; el.querySelector('[data-pr="party"]').innerHTML = partyOptions(side); })
          .catch(() => { el.querySelector('[data-pr="party"]').innerHTML = partyOptions(side); });
        el.querySelector('[data-pr="party"]').value = "";
        refresh();
      }
    });
    return { init, refresh };
  }
  window.AgroLinkProcReports = { mount };
}());
