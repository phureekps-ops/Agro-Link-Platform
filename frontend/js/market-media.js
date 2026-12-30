// รูปและคลิปสินค้าในตลาดหลายหมวด (backend lib/marketShow.js) ใช้ทั้งฝั่งร้านและผู้ซื้อ
// ร้าน: pick() เลือกหรือถ่าย → ย่อในเครื่อง → ส่ง · ผู้ซื้อ: gallery() ดูรูปเต็มจอและเล่นคลิปในหน้าเดิม
window.AgroLinkMarketMedia = (function marketMedia() {
  const esc = (v) => String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const when = (v) => new Date(v).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const ERR = { photo_open: "เปิดรูปนี้ไม่ได้ ใช้รูป JPG หรือ PNG", clip_open: "เปิดคลิปนี้ไม่ได้ ถ่ายใหม่ด้วยกล้องของมือถือ", clip_too_long: "คลิปยาวเกิน 60 วินาที ตัดให้สั้นลง", clip_too_large: "คลิปใหญ่เกิน 25 MB ถ่ายให้สั้นลงหรือลดความละเอียด", clip_type: "ใช้คลิป MP4 หรือ WebM", clip_storage_missing: "ระบบยังไม่ได้ตั้งที่เก็บคลิป ตอนนี้ใช้รูปได้", clip_busy: "มีคนส่งคลิปพร้อมกันหลายคน รอสักครู่แล้วลองใหม่", media_limit: "ใส่ได้ไม่เกิน 12 รูปหรือคลิปต่อสินค้า ลบของเก่าก่อน", media_not_ready: "ส่วนนี้ยังไม่เปิดใช้", photo_too_large: "รูปใหญ่เกินไป", staff_permission_denied: "บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้" };
  const fail = (code) => { throw Object.assign(new Error(code), { body: { error: code } }); }; const errText = (e) => ERR[(e && e.body && e.body.error) || (e && e.message)] || "ส่งไม่สำเร็จ ลองใหม่อีกครั้ง";

  async function shrinkPhoto(file) {
    let b; try { b = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch (e) { fail("photo_open"); } const k = Math.min(1, 1280 / Math.max(b.width, b.height)); const c = document.createElement("canvas"); c.width = Math.round(b.width * k); c.height = Math.round(b.height * k); const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(b, 0, 0, c.width, c.height); return c.toDataURL("image/jpeg", 0.8);
  }
  const once = (el, ok, no = "error", ms = 15000) => new Promise((yes, stop) => { const t = setTimeout(() => stop(new Error("timeout")), ms); el.addEventListener(ok, () => { clearTimeout(t); yes(); }, { once: true }); el.addEventListener(no, () => { clearTimeout(t); stop(new Error("media")); }, { once: true }); });
  /** คลิปใหญ่ย่อเหลือด้านยาว 960 px โดยเล่นซ้ำหนึ่งรอบในเครื่อง · เบราว์เซอร์ย่อไม่ได้ = ส่งไฟล์เดิมถ้าไม่เกินขนาด */
  async function prepareClip(file, say) {
    const v = document.createElement("video"); v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = URL.createObjectURL(file);
    try {
      try { await once(v, "loadedmetadata"); } catch (e) { fail("clip_open"); } if (!Number.isFinite(v.duration)) { v.currentTime = 1e7; await once(v, "timeupdate").catch(() => {}); v.currentTime = 0; } const sec = v.duration; if (!(sec > 0) || !Number.isFinite(sec)) fail("clip_open"); if (sec > 60.9) fail("clip_too_long"); const seconds = Math.min(60, Math.max(1, Math.round(sec)));
      const big = file.size > 8e6 || /quicktime/.test(file.type); const type = window.MediaRecorder ? ["video/mp4;codecs=avc1.42E01E", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find((t) => MediaRecorder.isTypeSupported(t)) : null; const canvas = document.createElement("canvas");
      if (big && type && canvas.captureStream && v.videoWidth) {
        try {
          const k = Math.min(1, 960 / Math.max(v.videoWidth, v.videoHeight)); canvas.width = Math.round((v.videoWidth * k) / 2) * 2; canvas.height = Math.round((v.videoHeight * k) / 2) * 2; const g = canvas.getContext("2d"); const rec = new MediaRecorder(canvas.captureStream(24), { mimeType: type, videoBitsPerSecond: 1800000 }); const parts = []; rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); }; const stopped = new Promise((ok) => { rec.onstop = ok; }); let run = true;
          const paint = () => { if (!run) return; g.drawImage(v, 0, 0, canvas.width, canvas.height); say(`กำลังย่อคลิป ${Math.min(99, Math.round((v.currentTime / sec) * 100))}% เปิดหน้านี้ค้างไว้`); requestAnimationFrame(paint); }; const ended = once(v, "ended", "error", sec * 1000 + 20000); await v.play(); rec.start(1000); paint(); await ended; run = false; rec.stop(); await stopped; const out = new Blob(parts, { type: type.split(";")[0] }); if (out.size > 10000 && out.size < file.size) return { blob: out, seconds };
        } catch (e) { /* ย่อไม่ได้ ใช้ไฟล์เดิม */ }
      }
      if (file.size > 25 * 1024 * 1024) fail("clip_too_large"); return { blob: file, seconds };
    } finally { URL.revokeObjectURL(v.src); }
  }
  /** เลือกหรือถ่ายแล้วส่ง · o = { base, token(), product, clips, say(text), added(m) } */
  function pick(o) {
    const i = document.createElement("input"); i.type = "file"; i.accept = o.clips === false ? "image/*" : "image/*,video/*"; i.multiple = true; i.hidden = true; document.body.appendChild(i); i.addEventListener("cancel", () => i.remove());
    i.addEventListener("change", async () => {
      const files = [...i.files].slice(0, 12); i.remove(); let n = 0;
      for (const f of files) {
        /* eslint-disable no-await-in-loop */
        try {
          const post = async (path, body, type) => { const r = await fetch(`${o.base}/market-seller/products/${o.product}/${path}`, { method: "POST", headers: { Authorization: `Bearer ${o.token()}`, "Content-Type": type }, body }); const b = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(b.error || "failed"), { body: b }); return b; }; const nth = files.length > 1 ? ` ${n + 1}/${files.length}` : ""; let m;
          if (/^video\//.test(f.type) || /\.(mp4|mov|webm|m4v)$/i.test(f.name)) { o.say(`กำลังเตรียมคลิป${nth}`); const c = await prepareClip(f, o.say); o.say(`กำลังส่งคลิป${nth}`); m = await post(`clip?seconds=${c.seconds}`, c.blob, c.blob.type || "video/mp4"); } else { o.say(`กำลังส่งรูป${nth}`); m = await post("media", JSON.stringify({ photo: await shrinkPhoto(f) }), "application/json"); }
          n += 1; o.added(m);
        } catch (e) { o.say(errText(e), true); return; }
        /* eslint-enable no-await-in-loop */
      } o.say(n ? `เพิ่มแล้ว ${n} รายการ ผู้ซื้อเห็นทันที` : "");
    }); i.click();
  }
  /** แถบรูปและคลิป · remove = แสดงปุ่มลบ (ฝั่งร้าน) */
  function gallery(list, { remove = false, name = "" } = {}) {
    if (!list || !list.length) return ""; return `<div class="mm-strip" role="group" aria-label="รูปและคลิป${esc(name)}">${list.map((m) => `<figure class="mm-item">${m.kind === "clip" ? `<video src="${esc(m.url)}#t=0.1" controls playsinline preload="metadata" aria-label="คลิป ${m.seconds} วินาที"></video>` : `<button type="button" data-mmview aria-label="ดูรูปเต็ม"><img src="${esc(m.url)}" alt="${esc(name)}" loading="lazy"></button>`}<figcaption>${m.kind === "clip" ? "🎬 " : ""}${when(m.created_at)}${remove ? `<button type="button" data-mmdel="${m.media_id}">ลบ</button>` : ""}</figcaption></figure>`).join("")}</div>`;
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-mmview]"); if (!b) return; const v = document.createElement("button"); v.type = "button"; v.className = "mm-full"; v.setAttribute("aria-label", "ปิดรูป"); const i = document.createElement("img"); i.src = b.querySelector("img").src; i.alt = b.querySelector("img").alt; v.appendChild(i); const shut = () => { v.remove(); b.focus(); }; v.addEventListener("click", shut); v.addEventListener("keydown", (k) => { if (k.key === "Escape") shut(); }); document.body.appendChild(v); v.focus();
  });
  const css = document.createElement("style"); css.textContent = ".mm-strip{display:flex;gap:10px;overflow-x:auto;padding:4px 2px 8px;scroll-snap-type:x proximity}.mm-item{margin:0;flex:0 0 auto;scroll-snap-align:start}.mm-item img,.mm-item video{display:block;height:170px;max-width:78vw;border-radius:10px;background:#111;object-fit:cover}.mm-item img{width:170px;background:#eef1ee}.mm-item video{width:auto;min-width:130px;object-fit:contain}.mm-item>button{padding:0;border:0;background:none;cursor:zoom-in;display:block}.mm-item figcaption{font-size:13px;color:#4a524a;margin-top:4px;display:flex;justify-content:space-between;gap:8px;align-items:center}.mm-item figcaption button{border:0;background:none;color:#c0392b;font:inherit;font-weight:600;min-height:36px;padding:0 6px;cursor:pointer}.mm-facts{margin:10px 0;display:grid;gap:6px}.mm-facts>div{display:grid;grid-template-columns:128px minmax(0,1fr);gap:10px;font-size:15px}.mm-facts dt{color:#4a524a}.mm-facts dd{margin:0}.mm-grade{display:inline-block;padding:1px 10px;border-radius:7px;font-weight:700;background:#e8f5e9;color:#1b5e20}.mm-grade.gB{background:#fff4de;color:#7a4e00}.mm-grade.gC{background:#fdecea;color:#a02c20}.mm-full{position:fixed;inset:0;z-index:1000;border:0;background:rgba(0,0,0,.9);display:flex;align-items:center;justify-content:center;padding:12px;cursor:zoom-out}.mm-full img{max-width:100%;max-height:100%}"; document.head.appendChild(css);
  const num = (v) => Number(v).toLocaleString("th-TH", { maximumFractionDigits: 3 }); const COND = { A: "สวยสมบูรณ์", B: "มีตำหนิเล็กน้อย", C: "มีตำหนิชัดเจน" };
  const netWord = (x) => (x.category_code === "fresh_fruit" ? "น้ำหนักเนื้อผลไม้" : "น้ำหนักสุทธิ"); const thDay = (v) => new Date(`${v}T00:00:00Z`).toLocaleDateString("th-TH", { timeZone: "UTC", day: "numeric", month: "short", year: "2-digit" }); const meat = (x) => ["fresh_chicken", "fresh_pork"].includes(x.category_code); const temp = (x) => (x.temp_min_c !== null && x.temp_min_c !== undefined && x.temp_max_c !== null && x.temp_max_c !== undefined ? `${num(x.temp_min_c)} ถึง ${num(x.temp_max_c)} °C` : "");
  const grown = (x) => [x.grown_city, x.grown_country].filter(Boolean).join(" ");
  /** ข้อมูลของรอบนี้ที่ร้านแจ้ง: เกรดและสภาพ น้ำหนัก แหล่งปลูก · x มี unit และ unit_price */
  function facts(x) {
    const byKg = /^(กก\.|กิโลกรัม|ตัน)$/.test(x.unit);   // ขายเป็นกิโลกรัมอยู่แล้ว ไม่ต้องบอกน้ำหนักต่อหน่วย
    const r = []; if (x.made_on) r.push(["วันเชือด", `<b>${thDay(x.made_on)}</b>`]); if (x.made_at) r.push(["โรงเชือด", esc(x.made_at)]); if (temp(x)) r.push(["เก็บและขนส่งที่", temp(x)]); if (x.size_no) r.push(["ขนาดหรือเบอร์", esc(x.size_no)]); if (x.grade || x.cond_note) r.push(["สภาพสินค้า", `${x.grade ? `<span class="mm-grade g${x.grade}">เกรด ${x.grade}</span> ` : ""}${esc(x.cond_note || COND[x.grade] || "")}`]); if (x.gross_kg && !byKg && x.unit !== "ตัว") r.push(["น้ำหนักรวมกล่อง", `${num(x.gross_kg)} กก. ต่อ${esc(x.unit)}`]);
    if (x.net_kg && !byKg) r.push([x.unit === "ตัว" ? "น้ำหนักเฉลี่ย" : netWord(x), `<b>${num(x.net_kg)} กก. ต่อ${esc(x.unit)}</b>${x.unit_price ? ` ตกกิโลละ ${(Math.round((x.unit_price / x.net_kg) * 100) / 100).toLocaleString("th-TH")} บาท` : ""}`]); if (grown(x)) r.push([meat(x) ? "แหล่งเลี้ยง" : ["fresh_seafood", "fresh_fish"].includes(x.category_code) ? "แหล่งที่มา" : "แหล่งปลูก", esc(grown(x))]);
    return r.length ? `<dl class="mm-facts">${r.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>` : "";
  }
  return { pick, gallery, errText, facts, grown, netWord, COND };
}());
