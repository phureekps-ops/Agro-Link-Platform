// คลังมาตรฐานสินค้า (backend: /admin/market-standards · grant_market_terms.sql)
// ทีมงานเพิ่ม/แก้ มอก. มกษ. ประกาศกระทรวง กฎหมาย + แนบไฟล์ PDF · กำหนดว่าใช้กับสินค้าใด (รหัสสินค้า/กลุ่ม/หมวด RFQ/คำค้น) → แนบให้ตลาดที่ตรงกันอัตโนมัติ
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function marketStandards() {
  const el = document.getElementById("marketStandardsAdmin");
  if (!el) return;
  const KIND = { industrial: "มาตรฐานอุตสาหกรรม (มอก.)", agricultural: "มาตรฐานสินค้าเกษตร (มกษ.)", commercial: "มาตรฐานสินค้า (กระทรวงพาณิชย์)", legal: "กฎหมาย/ประกาศที่เกี่ยวข้อง", other: "มาตรฐานอื่น" };
  const DOMAIN = { fertilizer: "ปุ๋ย", rice: "ข้าว", feed: "วัตถุดิบอาหารสัตว์", other: "อื่น ๆ" };
  const CAT = { input_product: "ปัจจัยการผลิต", produce: "ผลผลิตทางการเกษตร", processed_good: "สินค้าแปรรูป", machinery_service: "บริการเครื่องจักร", logistics_transport: "ขนส่ง", other: "อื่น ๆ" };
  const ERR = { standard_code_taken: "รหัสมาตรฐานนี้มีอยู่แล้ว", invalid_standard: "ข้อมูลไม่ถูกต้อง (รหัส 2–80 ตัวอักษร · ชื่อ 2–300 · ลิงก์ต้องขึ้นต้น https:// · รหัสสินค้าเป็นตัวพิมพ์ใหญ่ เช่น FERT-46-0-0)",
    unsupported_content_type: "รองรับเฉพาะไฟล์ PDF/JPG/PNG/WEBP", file_too_large: "ไฟล์ต้องไม่เกิน 5 MB" };
  let rows = [];
  let editing = null;
  const list = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
  const checks = (name, map, sel) => Object.entries(map).map(([k, l]) => `<label style="margin-right:10px;"><input type="checkbox" data-${name}="${k}" ${sel.includes(k) ? "checked" : ""}> ${l}</label>`).join("");

  async function load() {
    try {
      rows = await AgroLinkAdminAPI.get("/admin/market-standards?all=1");
      render();
    } catch (err) { el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${escapeHtml(err.message || "")}</div>`; }
  }
  function form(s) {
    const x = s || { code: "", title: "", issuer: "", kind: "industrial", summary: "", url: "", commodity_codes: [], domains: [], rfq_categories: [], keywords: [], active: true };
    return `
      <div style="border:1px solid #d0d7de; border-radius:10px; padding:10px; background:#f8faf9; margin:8px 0;" data-std-form>
        <div class="detail-line"><strong>${s ? "แก้ไขมาตรฐาน" : "เพิ่มมาตรฐาน"}</strong></div>
        <div class="form-grid">
          <div class="field"><label>รหัส/เลขที่ เช่น มอก. ....-....</label><input data-f="code" maxlength="80" value="${escapeHtml(x.code)}"></div>
          <div class="field"><label>ประเภท</label><select data-f="kind">${Object.entries(KIND).map(([k, l]) => `<option value="${k}"${k === x.kind ? " selected" : ""}>${l}</option>`).join("")}</select></div>
          <div class="field full"><label>ชื่อมาตรฐาน</label><input data-f="title" maxlength="300" value="${escapeHtml(x.title)}"></div>
          <div class="field"><label>หน่วยงานที่ออก</label><input data-f="issuer" maxlength="200" value="${escapeHtml(x.issuer || "")}"></div>
          <div class="field"><label>ลิงก์หน่วยงาน (https://)</label><input data-f="url" maxlength="1000" value="${escapeHtml(x.url || "")}"></div>
          <div class="field full"><label>สาระสำคัญ (แสดงในเอกสารตลาด/อีเมล)</label><textarea data-f="summary" rows="3" maxlength="4000">${escapeHtml(x.summary || "")}</textarea></div>
          <div class="field full"><label>ใช้กับกลุ่มสินค้า (ตลาดข้าว/วัตถุดิบ/ปุ๋ย)</label><div>${checks("dom", DOMAIN, x.domains)}</div></div>
          <div class="field full"><label>ใช้กับหมวด RFQ</label><div>${checks("cat", CAT, x.rfq_categories)}</div></div>
          <div class="field"><label>รหัสสินค้าเฉพาะ (คั่นด้วย ,) เช่น FERT-46-0-0</label><input data-f="commodity_codes" value="${escapeHtml(x.commodity_codes.join(", "))}"></div>
          <div class="field"><label>คำค้นในชื่อสินค้า (คั่นด้วย ,) เช่น ยูเรีย</label><input data-f="keywords" value="${escapeHtml(x.keywords.join(", "))}"></div>
          <div class="field"><label><input type="checkbox" data-f="active" ${x.active ? "checked" : ""}> ใช้งาน</label></div>
        </div>
        <div class="muted" style="font-size:12.5px;">ระบบแนบให้อัตโนมัติเมื่อ: รหัสสินค้าตรง หรือ (กลุ่มสินค้า/หมวด RFQ ตรง และชื่อสินค้ามีคำค้น — เว้นคำค้นว่าง = ทุกสินค้าในกลุ่ม) · ผู้ซื้อ/ทีมงานเลือกเพิ่ม-ลดเองได้ในแต่ละตลาด</div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-std-save>บันทึก</button><button type="button" class="btn btn-ghost btn-sm" data-std-cancel>ยกเลิก</button></div>
      </div>`;
  }
  function render() {
    el.innerHTML = `
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-std-new>+ เพิ่มมาตรฐาน</button>
        <span class="muted" style="font-size:12.5px;">แนบไฟล์มาตรฐานฉบับทางการ (PDF) เพื่อส่งแนบอีเมลถึงผู้ซื้อ/ผู้ขาย · ตรวจเลขที่และฉบับที่มีผลบังคับใช้ก่อนเผยแพร่</span></div>
      ${editing === "new" ? form(null) : ""}
      <div class="card-list">${rows.map((s) => editing === s.standard_id ? form(s) : `
        <div class="item-card" data-std="${escapeHtml(s.standard_id)}" style="grid-column:1/-1;${s.active ? "" : "opacity:.6;"}">
          <div class="row"><span class="title">${escapeHtml(s.code)} — ${escapeHtml(s.title)}</span><span class="badge ${s.active ? "status-approved" : "status-declined"}">${s.active ? "ใช้งาน" : "ปิด"}</span></div>
          <div class="detail-line muted">${escapeHtml(KIND[s.kind] || s.kind)}${s.issuer ? ` · ${escapeHtml(s.issuer)}` : ""}</div>
          ${s.summary ? `<div class="detail-line" style="font-size:13px;">${escapeHtml(s.summary)}</div>` : ""}
          <div class="detail-line muted" style="font-size:12.5px;">ใช้กับ: ${[...s.domains.map((d) => DOMAIN[d] || d), ...s.rfq_categories.map((c) => `RFQ ${CAT[c] || c}`), ...s.commodity_codes].map(escapeHtml).join(", ") || "เลือกเองเท่านั้น"}${s.keywords.length ? ` · คำค้น: ${s.keywords.map(escapeHtml).join(", ")}` : ""}</div>
          <div class="action-row" style="flex-wrap:wrap;">
            ${s.file_id ? `<button type="button" class="btn btn-ghost btn-sm" data-std-dl>📄 ${escapeHtml(s.file_name || "ไฟล์")}</button><button type="button" class="btn btn-ghost btn-sm" data-std-rmfile>ลบไฟล์</button>` : '<span class="muted" style="font-size:12.5px;">ยังไม่มีไฟล์</span>'}
            <input type="file" data-std-file accept="application/pdf,image/png,image/jpeg,image/webp" style="max-width:220px;"><button type="button" class="btn btn-ghost btn-sm" data-std-up>แนบไฟล์</button>
            <button type="button" class="btn btn-ghost btn-sm" data-std-edit>แก้ไข</button>
          </div>
        </div>`).join("") || '<div class="empty-state">ยังไม่มีมาตรฐาน</div>'}</div>`;
  }
  function read(box) {
    const g = (k) => box.querySelector(`[data-f="${k}"]`);
    return {
      code: g("code").value.trim(), title: g("title").value.trim(), kind: g("kind").value, issuer: g("issuer").value.trim(), url: g("url").value.trim(),
      summary: g("summary").value.trim(), commodity_codes: list(g("commodity_codes").value).map((x) => x.toUpperCase()), keywords: list(g("keywords").value), active: g("active").checked,
      domains: [...box.querySelectorAll("[data-dom]:checked")].map((x) => x.dataset.dom), rfq_categories: [...box.querySelectorAll("[data-cat]:checked")].map((x) => x.dataset.cat),
    };
  }
  el.addEventListener("click", async (e) => {
    const t = e.target;
    const card = t.closest("[data-std]");
    try {
      if (t.closest("[data-std-new]")) { editing = "new"; render(); return; }
      if (t.closest("[data-std-cancel]")) { editing = null; render(); return; }
      if (t.closest("[data-std-edit]")) { editing = card.dataset.std; render(); return; }
      if (t.closest("[data-std-save]")) {
        const body = read(t.closest("[data-std-form]"));
        if (editing === "new") await AgroLinkAdminAPI.post("/admin/market-standards", body);
        else await AgroLinkAdminAPI.put(`/admin/market-standards/${editing}`, body);
        editing = null; toast("บันทึกมาตรฐานแล้ว"); await load(); return;
      }
      if (t.closest("[data-std-up]")) {
        const f = card.querySelector("[data-std-file]").files[0];
        if (!f) { toast("เลือกไฟล์ก่อน", true); return; }
        if (f.size > 5 * 1024 * 1024) { toast(ERR.file_too_large, true); return; }
        const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
        await AgroLinkAdminAPI.post(`/admin/market-standards/${card.dataset.std}/file`, { filename: f.name, content_type: f.type, file_base64: b64 });
        toast("แนบไฟล์แล้ว — ตลาดที่ตั้งหลังจากนี้จะแนบไฟล์นี้ในอีเมล"); await load(); return;
      }
      if (t.closest("[data-std-rmfile]")) {
        if (!confirm("ลบไฟล์ออกจากมาตรฐานนี้? (ตลาดที่ประกาศแล้วยังใช้ไฟล์เดิม)")) return;
        await AgroLinkAdminAPI.post(`/admin/market-standards/${card.dataset.std}/file`, { remove: true });
        await load(); return;
      }
      if (t.closest("[data-std-dl]")) {
        const s = JSON.parse(localStorage.getItem("agrolink_admin_session") || "{}");
        const base = ["localhost", "127.0.0.1"].includes(window.location.hostname) ? "http://localhost:4000" : "https://agrolink-backend-vhv6.onrender.com";
        const res = await fetch(`${base}/admin/market-standards/${card.dataset.std}/file`, { headers: { Authorization: `Bearer ${s.access_token}` } });
        if (!res.ok) throw new Error(`download_failed_${res.status}`);
        const u = URL.createObjectURL(await res.blob());
        const a = document.createElement("a"); a.href = u; a.download = (rows.find((x) => x.standard_id === card.dataset.std) || {}).file_name || "standard.pdf"; a.click();
        setTimeout(() => URL.revokeObjectURL(u), 4000);
      }
    } catch (err) { toast(ERR[err.message] || err.message, true); }
  });
  document.getElementById("marketStandardsBox").addEventListener("toggle", (e) => { if (e.target.open && !rows.length) load(); });
}());
