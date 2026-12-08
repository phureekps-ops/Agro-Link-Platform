// เอกสารกำกับของผู้ขาย + ค้นย้อนกลับตามเลขล็อต (ระบบจัดซื้อปุ๋ย P2, grant_fertilizer_procurement_p2.sql)
// GET /admin/supplier-compliance · POST /admin/supplier-compliance/:id/review · GET /admin/supplier-compliance/files/:id · GET /admin/delivery-lots — โหลดหลัง js/dashboard.js
(function supplierCompliance() {
  const listEl = document.getElementById("scList");
  if (!listEl) return;
  const KIND = { product_registration: "ทะเบียนผลิตภัณฑ์", sales_license: "ใบอนุญาตขาย", production_license: "ใบอนุญาตผลิต", import_license: "ใบอนุญาตนำเข้า" };
  const ST = { pending: "รอตรวจ", verified: "ตรวจแล้ว", rejected: "ไม่ผ่าน", revoked: "เพิกถอน" };
  const ERR = { reason_required: "ต้องระบุเหตุผล", doc_status_conflict: "สถานะเอกสารเปลี่ยนไปแล้ว — โหลดใหม่", query_too_short: "พิมพ์อย่างน้อย 2 ตัวอักษร" };
  const DSTATE = { recorded: "ระหว่างขนส่ง/รอรับ", confirmed: "รับแล้ว", disputed: "โต้แย้ง", rejected: "ปฏิเสธคุณภาพ" };
  const errOf = (err) => { const c = (err.body && err.body.error) || err.message; return ERR[c] || c; };
  const d8 = (s) => (s ? new Date(`${String(s).slice(0, 10)}T00:00:00`).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" }) : "-");
  const th = (h) => `<th style="text-align:left; padding:6px; border-bottom:1px solid var(--gray-300); white-space:nowrap;">${h}</th>`;
  const td = (c) => `<td style="padding:6px; border-bottom:1px solid var(--gray-200); vertical-align:top;">${c}</td>`;
  const tbl = (head, rows) => `<div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13px;"><thead><tr>${head.map(th).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map(td).join("")}</tr>`).join("")}</tbody></table></div>`;
  let ITEMS = [];

  async function load() {
    try {
      ITEMS = await AgroLinkAdminAPI.get(`/admin/supplier-compliance?status=${document.getElementById("scStatus").value}`);
      listEl.innerHTML = ITEMS.length ? tbl(["ผู้ขาย", "เอกสาร", "เลขที่ / สินค้า", "หน่วยงาน · วันที่ออก – หมดอายุ", "ไฟล์", "สถานะ", "ตรวจ"], ITEMS.map((d) => {
        const k = escapeHtml(d.doc_id);
        const exp = d.expires_on ? `${d8(d.expires_on)}${d.days_to_expiry != null && d.days_to_expiry <= 60 ? ` <span style="color:#b42318;">(${d.days_to_expiry < 0 ? "หมดอายุแล้ว" : `อีก ${d.days_to_expiry} วัน`})</span>` : ""}` : "ไม่ระบุ";
        return [
          `<strong>${escapeHtml(d.org_name)}</strong><br><span style="color:var(--gray-500);">เลขผู้เสียภาษี ${escapeHtml(d.tax_id || "-")}</span>`,
          escapeHtml(KIND[d.kind] || d.kind),
          `<strong>${escapeHtml(d.doc_no)}</strong>${d.commodity_name ? `<br>${escapeHtml(d.commodity_name)}${d.product_name ? ` · ${escapeHtml(d.product_name)}` : ""}` : ""}${d.note ? `<br><span style="color:var(--gray-500);">${escapeHtml(d.note)}</span>` : ""}`,
          `${escapeHtml(d.issuer || "-")}<br>${d.issued_on ? `${d8(d.issued_on)} – ` : "หมดอายุ "}${exp}`,
          (d.files || []).map((f, i) => `<button type="button" class="btn btn-ghost btn-sm" data-sc-file="${escapeHtml(f.file_id)}">ไฟล์ ${i + 1}</button>`).join(" "),
          `${escapeHtml(ST[d.status] || d.status)}${d.review_note ? `<br><span style="color:var(--gray-500);">${escapeHtml(d.review_note)}</span>` : ""}`,
          d.status === "pending" ? `<input type="text" maxlength="500" placeholder="หมายเหตุ (จำเป็นถ้าไม่ผ่าน)" data-sc-note="${k}" style="max-width:200px;"><br>
            <button type="button" class="btn btn-approve btn-sm" data-sc="verify" data-k="${k}">ยืนยัน</button>
            <button type="button" class="btn btn-decline btn-sm" data-sc="reject" data-k="${k}">ไม่ผ่าน</button>`
            : (d.status === "verified" ? `<input type="text" maxlength="500" placeholder="เหตุผลที่เพิกถอน" data-sc-note="${k}" style="max-width:200px;"><br>
            <button type="button" class="btn btn-decline btn-sm" data-sc="revoke" data-k="${k}">เพิกถอน</button>` : ""),
        ];
      })) : '<div class="empty-state">ไม่มีรายการ</div>';
    } catch (err) { listEl.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(errOf(err))}</div>`; }
  }
  listEl.addEventListener("click", async (e) => {
    const f = e.target.closest("[data-sc-file]");
    const b = e.target.closest("[data-sc]");
    if (f) {
      try {
        const session = AgroLinkAdminAPI.getSession();
        const res = await fetch(`${API_BASE}/admin/supplier-compliance/files/${f.dataset.scFile}`, { headers: { Authorization: `Bearer ${session.access_token}` } });
        if (!res.ok) throw new Error(`download_failed_${res.status}`);
        window.open(URL.createObjectURL(await res.blob()), "_blank");
      } catch (err) { toast(`เปิดไฟล์ไม่สำเร็จ: ${err.message}`, true); }
    } else if (b) {
      const note = document.querySelector(`[data-sc-note="${CSS.escape(b.dataset.k)}"]`).value.trim();
      if (b.dataset.sc !== "verify" && !note) { toast("ต้องระบุเหตุผล", true); return; }
      if (b.dataset.sc === "verify" && !confirm("ยืนยันว่าตรวจเอกสารกับต้นฉบับ/หน่วยงานที่ออกแล้ว?")) return;
      b.disabled = true;
      try {
        await AgroLinkAdminAPI.post(`/admin/supplier-compliance/${b.dataset.k}/review`, { decision: b.dataset.sc, note });
        toast({ verify: "ยืนยันเอกสารแล้ว", reject: "บันทึกว่าไม่ผ่านแล้ว — ผู้ขายแก้แล้วส่งใหม่ได้", revoke: "เพิกถอนแล้ว" }[b.dataset.sc]);
        await load();
      } catch (err) { toast(errOf(err), true); b.disabled = false; }
    }
  });
  document.getElementById("scStatus").addEventListener("change", load);

  async function searchLot() {
    const el = document.getElementById("lotResult");
    const q = document.getElementById("lotQ").value.trim();
    try {
      const rows = await AgroLinkAdminAPI.get(`/admin/delivery-lots?q=${encodeURIComponent(q)}`);
      el.innerHTML = rows.length ? tbl(["เลขล็อต", "วันผลิต / วันส่ง", "สินค้า", "ผู้ขาย → ผู้ซื้อ", "ใบสั่งซื้อ / ทะเบียน", "ปริมาณ (ตัน)", "ผลการรับ"], rows.map((x) => [
        `<strong>${escapeHtml(x.lot_no)}</strong>`, `${d8(x.manufactured_on)}<br>${d8(x.delivered_on)}`, escapeHtml(x.commodity_name || "-"),
        `${escapeHtml(x.supplier_name)}<br>→ ${escapeHtml(x.buyer_name)}`, `${escapeHtml(x.po_number || x.round_no)}${x.registration_no ? `<br>ทะเบียน ${escapeHtml(x.registration_no)}` : ""}`,
        Number(x.quantity).toLocaleString("th-TH"),
        `${escapeHtml(DSTATE[x.status] || x.status)}${x.acceptance === "conditional" ? ` (หัก ${Number(x.quality_deduction_percent)}%)` : ""}`,
      ])) : '<div class="empty-state">ไม่พบเที่ยวส่งมอบของเลขล็อตนี้</div>';
    } catch (err) { el.innerHTML = `<div class="empty-state">${escapeHtml(errOf(err))}</div>`; }
  }
  document.getElementById("lotSearch").addEventListener("click", searchLot);
  document.getElementById("lotQ").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); searchLot(); } });
  document.querySelectorAll('[data-page="commodities"]').forEach((b) => b.addEventListener("click", load));
})();
