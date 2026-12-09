// เอกสารประกอบตลาดประมูล: สเปค มาตรฐานสินค้า เงื่อนไขเพิ่มเติมของผู้ซื้อ ภาพสินค้า (backend/src/routes/marketTerms.js · grant_market_terms.sql)
// ใช้ร่วมกันทุกพอร์ทัล: <script src="../js/market-terms.js" data-session="agrolink_coop_session"></script>
//   ปุ่มใด ๆ ที่มี data-mt-open="<request_id>" เปิดหน้าต่างนี้ · ผู้ซื้อ/ทีมงานแก้ได้จนทีมงานตั้งตลาด · ผู้ขายที่เชิญเห็นแบบอ่านอย่างเดียว
//   AgroLinkMarketTerms.open(requestId, { onChange }) · AgroLinkMarketTerms.checklist(requestId) → { spec, standards, conditions, product_image }
(function marketTerms() {
  const script = document.currentScript;
  const SESSION = (script && script.dataset.session) || "agrolink_coop_session";
  const API = ["localhost", "127.0.0.1"].includes(window.location.hostname) ? "http://localhost:4000" : "https://agrolink-backend-vhv6.onrender.com";
  const TOPICS = { quality: "คุณภาพและการตรวจรับ", packaging: "บรรจุภัณฑ์และฉลาก", delivery: "การส่งมอบ", payment: "การชำระเงิน", documents: "เอกสารที่ผู้ขายต้องแนบ", penalty: "การหักเงิน/ค่าปรับ", warranty: "การรับประกันและการเปลี่ยนคืน", other: "อื่น ๆ" };
  const CHECK = { spec: "สเปคสินค้า", standards: "มาตรฐานสินค้า", conditions: "เงื่อนไขเพิ่มเติมของผู้ซื้อ", product_image: "ภาพสินค้า" };
  const ERR = {
    invalid_spec: "สเปคไม่ถูกต้อง (ชื่อสินค้า 2–200 ตัวอักษร · ค่าต่ำสุดต้องไม่เกินค่าสูงสุด)", invalid_conditions: "เงื่อนไขแต่ละข้อต้องมีข้อความ (ไม่เกิน 20 ข้อ)",
    invalid_standard_ids: "เลือกมาตรฐานได้ไม่เกิน 20 รายการ", market_terms_locked: "ตั้งตลาดแล้ว — แก้ไขเอกสารไม่ได้", too_many_files: "แนบไฟล์ได้ไม่เกิน 10 ไฟล์",
    unsupported_content_type: "รองรับเฉพาะ PDF, JPG, PNG, WEBP", file_too_large: "ไฟล์ต้องไม่เกิน 5 MB", missing_filename: "ไม่มีชื่อไฟล์",
  };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const token = () => { try { return (JSON.parse(localStorage.getItem(SESSION) || "null") || {}).access_token || ""; } catch (e) { return ""; } };
  async function req(method, path, body) {
    const res = await fetch(API + path, { method, headers: { Authorization: `Bearer ${token()}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(j.error || `request_failed_${res.status}`); e.body = j; throw e; }
    return j;
  }
  async function blob(path) {
    const res = await fetch(API + path, { headers: { Authorization: `Bearer ${token()}` } });
    if (!res.ok) throw new Error(`download_failed_${res.status}`);
    return res.blob();
  }
  async function download(path, name) {
    const b = await blob(path);
    const u = URL.createObjectURL(b);
    const a = document.createElement("a"); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 4000);
  }
  const num = (v) => (v === null || v === undefined || v === "" ? "" : String(v));
  const range = (p) => {
    const u = p.unit ? ` ${esc(p.unit)}` : "";
    if (p.min !== null && p.max !== null) return `${p.min} – ${p.max}${u}`;
    if (p.min !== null) return `ไม่ต่ำกว่า ${p.min}${u}`;
    if (p.max !== null) return `ไม่เกิน ${p.max}${u}`;
    return "ระบุผลตรวจตามจริง";
  };

  const css = `
  .mt-back{position:fixed;inset:0;background:rgba(15,30,20,.45);z-index:9000;display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:24px 10px;}
  .mt-box{background:#fff;border-radius:14px;max-width:920px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.25);font-size:14px;color:#1d2a20;}
  .mt-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start;padding:16px 18px;border-bottom:1px solid #e5ece6;}
  .mt-head h3{margin:0;font-size:18px;color:#1b3a1f}.mt-body{padding:14px 18px;}
  .mt-sec{margin:14px 0 6px;font-weight:700;color:#1b3a1f;font-size:15px}
  .mt-chip{display:inline-block;border-radius:999px;padding:2px 10px;margin:2px 4px 2px 0;font-size:12px;border:1px solid}
  .mt-ok{background:#ecf7ee;border-color:#9fd0a8;color:#1f6b38}.mt-no{background:#fff4e5;border-color:#f0c27a;color:#8a5300}
  .mt-tbl{width:100%;border-collapse:collapse;font-size:13px}.mt-tbl th,.mt-tbl td{border-bottom:1px solid #eef2ef;padding:5px 6px;text-align:left;vertical-align:top}
  .mt-tbl input,.mt-tbl select{width:100%;box-sizing:border-box;padding:4px 6px;font-size:13px}
  .mt-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:4px 0}.mt-row label{font-size:13px}
  .mt-in{padding:6px 8px;border:1px solid #cfd8d2;border-radius:8px;font-size:13px;box-sizing:border-box}
  .mt-muted{color:#66736b;font-size:12.5px}.mt-btn{border:1px solid #cfd8d2;background:#fff;border-radius:8px;padding:6px 12px;cursor:pointer;font-size:13px}
  .mt-pri{background:#1f6b38;color:#fff;border-color:#1f6b38}.mt-del{color:#b42318}
  .mt-imgs{display:flex;gap:10px;flex-wrap:wrap}.mt-img{width:150px}.mt-img img{width:150px;height:112px;object-fit:cover;border-radius:8px;border:1px solid #e5ece6;background:#f6f8f6}
  .mt-std{border:1px solid #e5ece6;border-radius:10px;padding:8px 10px;margin:6px 0}.mt-foot{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;padding:12px 18px;border-top:1px solid #e5ece6}
  .mt-msg{min-height:18px;font-size:13px}`;
  function ensureCss() {
    if (document.getElementById("mt-css")) return;
    const st = document.createElement("style"); st.id = "mt-css"; st.textContent = css; document.head.appendChild(st);
  }

  function chips(ck) {
    return Object.keys(CHECK).map((k) => `<span class="mt-chip ${ck[k] ? "mt-ok" : "mt-no"}">${ck[k] ? "✓" : "✗"} ${CHECK[k]}</span>`).join("");
  }

  async function open(requestId, opts = {}) {
    ensureCss();
    const back = document.createElement("div");
    back.className = "mt-back";
    back.innerHTML = `<div class="mt-box" role="dialog" aria-modal="true"><div class="mt-body">กำลังโหลด…</div></div>`;
    document.body.appendChild(back);
    const close = () => { back.remove(); if (opts.onChange) opts.onChange(); };
    back.addEventListener("click", (e) => { if (e.target === back) close(); });
    let v; let lib = [];
    const urls = [];
    try {
      v = await req("GET", `/market-terms/${requestId}`);
      if (v.editable) lib = await req("GET", `/market-terms/standards?request_id=${requestId}`);
    } catch (err) {
      back.querySelector(".mt-box").innerHTML = `<div class="mt-body">เปิดเอกสารไม่ได้: ${esc(err.message)} <button class="mt-btn" data-x>ปิด</button></div>`;
      back.querySelector("[data-x]").onclick = close;
      return;
    }
    const m = v.market || {};
    const title = m.kind === "rfq_auction" ? m.title : `${m.product_description || ""} (${m.round_no || ""})`;
    let spec = JSON.parse(JSON.stringify(v.spec || {})); spec.parameters = spec.parameters || [];
    let conds = (v.conditions || []).map((x) => ({ topic: x.topic, text: x.text }));
    const picked = new Set((v.standards || []).map((s) => s.standard_id));

    function specView() {
      return `
        <div class="mt-row"><strong>${esc(spec.name || "-")}</strong>${spec.grade ? ` · เกรด ${esc(spec.grade)}` : ""}${spec.packaging ? ` · บรรจุ ${esc(spec.packaging)}` : ""}</div>
        ${spec.standard_reference ? `<div class="mt-muted">อ้างอิงมาตรฐาน: ${esc(spec.standard_reference)}</div>` : ""}
        ${spec.description ? `<div style="white-space:pre-wrap">${esc(spec.description)}</div>` : ""}
        ${spec.parameters.length ? `<table class="mt-tbl" style="margin-top:6px"><tr><th>ค่าคุณภาพ</th><th>เกณฑ์</th><th>วิธีทดสอบ</th></tr>
          ${spec.parameters.map((p) => `<tr><td>${esc(p.name)}${p.required === false ? ' <span class="mt-muted">(ข้อมูลประกอบ)</span>' : ""}</td><td>${range(p)}</td><td>${esc(p.method || "-")}</td></tr>`).join("")}</table>` : ""}`;
    }
    function specEdit() {
      return `
        <div class="mt-row"><label style="flex:2">ชื่อสินค้า* <input class="mt-in" data-s="name" value="${esc(spec.name || "")}" maxlength="200" style="width:100%"></label>
          <label style="flex:1">เกรด/ชั้นคุณภาพ <input class="mt-in" data-s="grade" value="${esc(spec.grade || "")}" maxlength="100" style="width:100%"></label></div>
        <div class="mt-row"><label style="flex:1">บรรจุภัณฑ์ <input class="mt-in" data-s="packaging" value="${esc(spec.packaging || "")}" maxlength="300" style="width:100%"></label>
          <label style="flex:1">อ้างอิงมาตรฐาน/เลขทะเบียน <input class="mt-in" data-s="standard_reference" value="${esc(spec.standard_reference || "")}" maxlength="300" style="width:100%"></label></div>
        <label class="mt-muted">รายละเอียดสินค้า</label><textarea class="mt-in" data-s="description" rows="2" maxlength="4000" style="width:100%">${esc(spec.description || "")}</textarea>
        <table class="mt-tbl" style="margin-top:6px"><tr><th style="width:30%">ค่าคุณภาพ</th><th>หน่วย</th><th>ต่ำสุด</th><th>สูงสุด</th><th style="width:24%">วิธีทดสอบ</th><th>บังคับ</th><th></th></tr>
          ${spec.parameters.map((p, i) => `<tr data-p="${i}"><td><input data-pk="name" value="${esc(p.name)}" maxlength="120"></td><td><input data-pk="unit" value="${esc(p.unit || "")}" maxlength="30"></td>
            <td><input data-pk="min" type="number" step="any" value="${num(p.min)}"></td><td><input data-pk="max" type="number" step="any" value="${num(p.max)}"></td>
            <td><input data-pk="method" value="${esc(p.method || "")}" maxlength="200"></td><td><input data-pk="required" type="checkbox" ${p.required === false ? "" : "checked"} style="width:auto"></td>
            <td><button class="mt-btn mt-del" data-pdel="${i}" title="ลบ">✕</button></td></tr>`).join("")}</table>
        <button class="mt-btn" data-padd style="margin-top:6px">+ เพิ่มค่าคุณภาพ</button>`;
    }
    const stdDocs = () => v.attachments.filter((a) => a.is_standard);
    const stdDocsHtml = () => stdDocs().map((a) => `<div class="mt-std"><strong>📄 ${esc(a.label || a.name)}</strong> <span class="mt-muted">· เอกสารมาตรฐานที่ผู้ซื้อแนบ</span>
        <div class="mt-row"><button class="mt-btn" data-dl="${esc(a.file_id)}" data-name="${esc(a.name)}">ดาวน์โหลด ${esc(a.name)}</button>${v.editable ? `<a href="#" class="mt-del" data-fdel="${esc(a.file_id)}">ลบ</a>` : ""}</div></div>`).join("");
    function stdView(list) {
      if (!list.length && !stdDocs().length) return `<div class="mt-muted">ยังไม่มีมาตรฐานสินค้า</div>`;
      return stdDocsHtml() + list.map((s) => `<div class="mt-std"><strong>${esc(s.code)}</strong> — ${esc(s.title)}
        <div class="mt-muted">${esc(s.kind_th || "")}${s.issuer ? ` · ${esc(s.issuer)}` : ""}</div>
        ${s.summary ? `<div style="white-space:pre-wrap;font-size:13px">${esc(s.summary)}</div>` : ""}
        <div class="mt-row">${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">ข้อมูลจากหน่วยงาน ↗</a>` : ""}
        ${s.file_id ? `<button class="mt-btn" data-dl="${esc(s.file_id)}" data-name="${esc(s.file_name || `${s.code}.pdf`)}">📄 ${esc(s.file_name || "เอกสารมาตรฐาน")}</button>` : ""}</div></div>`).join("");
    }
    function stdEdit() {
      const rows = lib.slice().sort((a, b) => (picked.has(b.standard_id) - picked.has(a.standard_id)) || (b.suggested - a.suggested));
      return `${stdDocsHtml()}<div class="mt-muted">⭐ = ระบบแนะนำ (ตรงกับสินค้านี้) · ไม่มีในรายการ? แนบไฟล์มาตรฐานของท่านในข้อ 4 (ประเภท "เอกสารมาตรฐานสินค้า") หรือแจ้งทีมงานเพิ่มในคลัง</div>
        <div style="max-height:220px;overflow:auto;border:1px solid #e5ece6;border-radius:8px;margin-top:4px">
        ${rows.map((s) => `<label style="display:flex;gap:8px;padding:6px 8px;border-bottom:1px solid #f1f4f2"><input type="checkbox" data-std="${esc(s.standard_id)}" ${picked.has(s.standard_id) ? "checked" : ""}>
          <span>${s.suggested ? "⭐ " : ""}<strong>${esc(s.code)}</strong> — ${esc(s.title)}<br><span class="mt-muted">${esc(s.kind_th || "")}${s.issuer ? ` · ${esc(s.issuer)}` : ""}${s.file_id ? " · 📄 มีไฟล์" : ""}</span></span></label>`).join("") || '<div class="mt-muted" style="padding:8px">คลังมาตรฐานยังว่าง</div>'}</div>`;
    }
    function condView() {
      if (!conds.length) return `<div class="mt-muted">ไม่มี</div>`;
      return `<ol style="margin:4px 0 0 18px;padding:0">${conds.map((c) => `<li><strong>${esc(TOPICS[c.topic] || c.topic)}</strong>: <span style="white-space:pre-wrap">${esc(c.text)}</span></li>`).join("")}</ol>`;
    }
    function condEdit() {
      return `${conds.map((c, i) => `<div class="mt-row" data-c="${i}" style="align-items:flex-start">
          <select class="mt-in" data-ck="topic" style="width:200px">${Object.entries(TOPICS).map(([k, l]) => `<option value="${k}"${k === c.topic ? " selected" : ""}>${l}</option>`).join("")}</select>
          <textarea class="mt-in" data-ck="text" rows="2" maxlength="2000" style="flex:1;min-width:240px">${esc(c.text)}</textarea>
          <button class="mt-btn mt-del" data-cdel="${i}" title="ลบ">✕</button></div>`).join("")}
        <button class="mt-btn" data-cadd>+ เพิ่มเงื่อนไข</button>`;
    }
    function attView() {
      const imgs = v.attachments.filter((a) => a.is_image); const docs = v.attachments.filter((a) => !a.is_image && !a.is_standard);
      return `${imgs.length ? `<div class="mt-imgs">${imgs.map((a) => `<div class="mt-img"><img data-thumb="${esc(a.file_id)}" alt="${esc(a.label || a.name)}"><div class="mt-muted">${esc(a.label || a.name)}${v.editable ? ` <a href="#" class="mt-del" data-fdel="${esc(a.file_id)}">ลบ</a>` : ""}</div></div>`).join("")}</div>` : `<div class="mt-muted">ยังไม่มีภาพสินค้า</div>`}
        ${docs.length ? `<div style="margin-top:6px">${docs.map((a) => `<div class="mt-row"><button class="mt-btn" data-dl="${esc(a.file_id)}" data-name="${esc(a.name)}">📄 ${esc(a.label || a.name)}</button>${v.editable ? `<a href="#" class="mt-del" data-fdel="${esc(a.file_id)}">ลบ</a>` : ""}</div>`).join("")}</div>` : ""}
        ${v.editable ? `<div class="mt-row" style="margin-top:8px"><select class="mt-in" data-fkind><option value="image">ภาพสินค้า</option><option value="standard">เอกสารมาตรฐานสินค้า</option><option value="other">เอกสารอื่น</option></select>
          <input type="file" data-file accept="image/png,image/jpeg,image/webp,application/pdf">
          <input class="mt-in" data-flabel placeholder="คำอธิบาย เช่น ภาพกระสอบด้านหน้า" maxlength="200" style="flex:1;min-width:200px"><button class="mt-btn" data-fup>อัปโหลด</button></div>
          <div class="mt-muted">ภาพสินค้า (JPG/PNG/WEBP) อย่างน้อย 1 ภาพ · เอกสารมาตรฐานสินค้า เช่น มอก./สเปคโรงงาน (PDF) · เอกสารอื่น · ไฟล์ละไม่เกิน 5 MB · สูงสุด 10 ไฟล์</div>` : ""}`;
    }

    function render() {
      const ed = v.editable;
      back.querySelector(".mt-box").innerHTML = `
        <div class="mt-head"><div><h3>📋 สเปค มาตรฐานสินค้า และเงื่อนไขตลาด</h3>
          <div class="mt-muted">${esc(title)}${m.buyer_name ? ` · ผู้ซื้อ ${esc(m.buyer_name)}` : ""}${v.finalized_at ? " · ประกาศแล้ว (แก้ไขไม่ได้)" : ed ? " · แก้ไขได้จนกว่าทีมงานจะตั้งตลาด" : ""}</div>
          ${v.role !== "seller" ? `<div style="margin-top:6px">${chips(v.checklist)}</div>` : ""}</div>
          <button class="mt-btn" data-x aria-label="ปิด">✕</button></div>
        <div class="mt-body">
          <div class="mt-sec">1) สเปคสินค้า</div>${ed ? specEdit() : specView()}
          <div class="mt-sec">2) มาตรฐานสินค้าที่ใช้</div>${ed ? stdEdit() : stdView(v.standards)}
          <div class="mt-sec">3) เงื่อนไขเพิ่มเติมของผู้ซื้อ</div>${ed ? condEdit() : condView()}
          <div class="mt-sec">4) ภาพสินค้าและเอกสารแนบ</div>${attView()}
          ${v.role === "seller" ? `<div class="mt-muted" style="margin-top:10px">การเสนอราคาถือว่ารับทราบและยอมรับสเปค มาตรฐาน และเงื่อนไขข้างต้น</div>` : ""}
        </div>
        <div class="mt-foot"><span class="mt-msg" data-msg style="margin-right:auto"></span>
          <button class="mt-btn" data-pdf>⬇ ดาวน์โหลด PDF</button>
          ${ed ? `<button class="mt-btn mt-pri" data-save>บันทึก</button>` : ""}
          <button class="mt-btn" data-x>ปิด</button></div>`;
      back.querySelectorAll("[data-thumb]").forEach(async (img) => {
        try { const u = URL.createObjectURL(await blob(`/market-terms/${requestId}/files/${img.dataset.thumb}`)); urls.push(u); img.src = u; } catch (e) { img.alt = "โหลดภาพไม่ได้"; }
      });
    }
    function collect() {
      const box = back.querySelector(".mt-box");
      if (!box.querySelector("[data-s]")) return;
      box.querySelectorAll("[data-s]").forEach((x) => { spec[x.dataset.s] = x.value.trim() || null; });
      spec.parameters = [...box.querySelectorAll("[data-p]")].map((tr) => {
        const g = (k) => tr.querySelector(`[data-pk="${k}"]`);
        const n = (k) => (g(k).value === "" ? null : Number(g(k).value));
        return { name: g("name").value.trim(), unit: g("unit").value.trim() || null, min: n("min"), max: n("max"), method: g("method").value.trim() || null, required: g("required").checked };
      });
      conds = [...box.querySelectorAll("[data-c]")].map((d) => ({ topic: d.querySelector('[data-ck="topic"]').value, text: d.querySelector('[data-ck="text"]').value.trim() }));
      box.querySelectorAll("[data-std]").forEach((x) => { if (x.checked) picked.add(x.dataset.std); else picked.delete(x.dataset.std); });
    }
    const msg = (t, bad) => { const el = back.querySelector("[data-msg]"); if (el) { el.textContent = t; el.style.color = bad ? "#b42318" : "#1f6b38"; } };
    const errText = (err) => ERR[err.message] || err.message;
    async function save(quiet) {
      collect();
      spec.parameters = spec.parameters.filter((p) => p.name);
      conds = conds.filter((c) => c.text);
      v = await req("PUT", `/market-terms/${requestId}`, { spec, conditions: conds, standard_ids: [...picked] });
      spec = JSON.parse(JSON.stringify(v.spec)); spec.parameters = spec.parameters || [];
      conds = v.conditions.map((x) => ({ topic: x.topic, text: x.text }));
      render();
      if (!quiet) msg("บันทึกแล้ว");
    }

    back.addEventListener("click", async (e) => {
      const t = e.target;
      try {
        if (t.closest("[data-x]")) { urls.forEach((u) => URL.revokeObjectURL(u)); close(); return; }
        if (t.closest("[data-padd]")) { collect(); spec.parameters.push({ name: "", unit: "", min: null, max: null, method: "", required: true }); render(); return; }
        if (t.closest("[data-pdel]")) { collect(); spec.parameters.splice(Number(t.closest("[data-pdel]").dataset.pdel), 1); render(); return; }
        if (t.closest("[data-cadd]")) { collect(); conds.push({ topic: "quality", text: "" }); render(); return; }
        if (t.closest("[data-cdel]")) { collect(); conds.splice(Number(t.closest("[data-cdel]").dataset.cdel), 1); render(); return; }
        if (t.closest("[data-save]")) { t.disabled = true; await save(); return; }
        if (t.closest("[data-pdf]")) { await download(`/market-terms/${requestId}/pdf`, "ข้อกำหนดสินค้าและเงื่อนไขตลาด.pdf"); return; }
        if (t.closest("[data-dl]")) { const b = t.closest("[data-dl]"); await download(`/market-terms/${requestId}/files/${b.dataset.dl}`, b.dataset.name); return; }
        if (t.closest("[data-fdel]")) {
          e.preventDefault();
          if (!confirm("ลบไฟล์นี้?")) return;
          collect();
          v = await req("DELETE", `/market-terms/${requestId}/files/${t.closest("[data-fdel]").dataset.fdel}`);
          render(); msg("ลบไฟล์แล้ว"); return;
        }
        if (t.closest("[data-fup]")) {
          const f = back.querySelector("[data-file]").files[0];
          if (!f) { msg("เลือกไฟล์ก่อน", true); return; }
          if (f.size > 5 * 1024 * 1024) { msg(ERR.file_too_large, true); return; }
          const label = back.querySelector("[data-flabel]").value.trim();
          const kind = back.querySelector("[data-fkind]").value;
          t.disabled = true; msg("กำลังอัปโหลด…");
          const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
          await save(true); // เก็บสิ่งที่แก้ไว้ก่อน
          v = await req("POST", `/market-terms/${requestId}/files`, { filename: f.name, content_type: f.type, file_base64: b64, label: label || undefined, kind });
          render(); msg("อัปโหลดแล้ว");
        }
      } catch (err) { msg(errText(err), true); if (t.disabled !== undefined) t.disabled = false; }
    });
    render();
  }

  // ---------- ตัวเลือก "แนบมาตรฐานสินค้า" ในฟอร์มขอเปิดตลาดของผู้ซื้อ (บังคับ) ----------
  // query: "rfq_id=..." หรือ "commodity_id=...&text=...&buyer_type=..." · ที่ระบบแนะนำ (⭐) ติ๊กไว้ให้
  async function standardsPicker(el, query) {
    ensureCss();
    el.innerHTML = '<div class="mt-muted">กำลังโหลดมาตรฐานสินค้า…</div>';
    let list = [];
    try { list = await req("GET", `/market-terms/standards?${query}`); } catch (e) { list = []; }
    list.sort((a, b) => (b.suggested - a.suggested) || String(a.code).localeCompare(String(b.code), "th"));
    const sug = list.filter((x) => x.suggested).length;
    el.innerHTML = `
      <div class="mt-muted" style="margin-bottom:4px">${sug ? `⭐ ระบบแนะนำ ${sug} รายการตามสินค้านี้ (ติ๊กไว้ให้แล้ว) — เพิ่ม/ลดได้` : "ไม่พบมาตรฐานที่ตรงกับสินค้านี้ในคลัง — เลือกจากรายการหรือแนบไฟล์มาตรฐานของท่าน"}</div>
      <div style="max-height:180px;overflow:auto;border:1px solid #e5ece6;border-radius:8px;background:#fff">
        ${list.map((x) => `<label style="display:flex;gap:8px;padding:5px 8px;border-bottom:1px solid #f1f4f2;font-size:13px"><input type="checkbox" data-pk-std="${esc(x.standard_id)}" ${x.suggested ? "checked" : ""}>
          <span>${x.suggested ? "⭐ " : ""}<strong>${esc(x.code)}</strong> — ${esc(x.title)}<br><span class="mt-muted">${esc(x.kind_th || "")}${x.issuer ? ` · ${esc(x.issuer)}` : ""}</span></span></label>`).join("") || '<div class="mt-muted" style="padding:8px">คลังมาตรฐานยังว่าง</div>'}
      </div>
      <div class="mt-row" style="margin-top:6px"><span class="mt-muted">หรือแนบไฟล์มาตรฐานของท่าน (PDF/ภาพ ≤ 5 MB สูงสุด 3 ไฟล์ เช่น มอก. สเปคโรงงาน):</span>
        <input type="file" data-pk-file multiple accept="application/pdf,image/png,image/jpeg,image/webp"></div>`;
  }
  /** อ่านค่าที่เลือก → { market_standard_ids, market_standard_files } · ไม่มีเลย = Error("market_standard_required") */
  async function readPicker(el) {
    const ids = [...el.querySelectorAll("[data-pk-std]:checked")].map((x) => x.dataset.pkStd);
    const files = [...((el.querySelector("[data-pk-file]") || {}).files || [])].slice(0, 3);
    for (const f of files) if (f.size > 5 * 1024 * 1024) throw new Error("file_too_large");
    const enc = await Promise.all(files.map((f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res({ filename: f.name, content_type: f.type, file_base64: r.result }); r.onerror = rej; r.readAsDataURL(f); })));
    if (!ids.length && !enc.length) throw new Error("market_standard_required");
    return { market_standard_ids: ids, market_standard_files: enc.length ? enc : undefined };
  }

  async function checklist(requestId) {
    const v = await req("GET", `/market-terms/${requestId}`);
    return v.checklist;
  }

  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-mt-open]");
    if (!b) return;
    e.preventDefault();
    open(b.dataset.mtOpen, { onChange: () => b.dispatchEvent(new CustomEvent("mt-changed", { bubbles: true, detail: { requestId: b.dataset.mtOpen } })) });
  });
  window.AgroLinkMarketTerms = { open, checklist, CHECK, standardsPicker, readPicker, ERR_STANDARD: "ต้องแนบมาตรฐานสินค้า — เลือกจากรายการมาตรฐาน หรือแนบไฟล์มาตรฐานของท่าน" };
}());
