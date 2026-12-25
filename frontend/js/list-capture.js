// ถ่ายรูปหรือพูดเป็นรายการซื้อ (backend POST /market/lists/read · lib/listReader.js) — ใช้ใน js/market-list.js
// เตรียมไฟล์ในเครื่อง: รูปย่อเหลือด้านยาว 1600 · เสียงแปลงเป็น WAV 16 kHz ช่องเดียว ไม่เกิน 60 วินาที
window.AgroLinkListCapture = (() => {
  const b64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.onerror = no; r.readAsDataURL(blob); });
  async function image(file) {
    const im = await createImageBitmap(file); const s = Math.min(1, 1600 / Math.max(im.width, im.height)); const c = document.createElement("canvas"); c.width = Math.round(im.width * s); c.height = Math.round(im.height * s); c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
    return { content_type: "image/jpeg", file_base64: await b64(await new Promise((ok) => { c.toBlob(ok, "image/jpeg", 0.85); })) };
  }
  function wav(x, rate) {
    const v = new DataView(new ArrayBuffer(44 + x.length * 2)); const w = (at, t) => [...t].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
    w(0, "RIFF"); v.setUint32(4, 36 + x.length * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, x.length * 2, true);
    for (let i = 0; i < x.length; i += 1) { const a = Math.max(-1, Math.min(1, x[i])); v.setInt16(44 + i * 2, a < 0 ? a * 0x8000 : a * 0x7fff, true); } return new Blob([v.buffer], { type: "audio/wav" });
  }
  async function toWav(blob) {
    const A = window.AudioContext || window.webkitAudioContext; const a = new A(); try { const d = await a.decodeAudioData(await blob.arrayBuffer()); const secs = Math.min(d.duration, 60); const o = new OfflineAudioContext(1, Math.max(1, Math.round(secs * 16000)), 16000); const s = o.createBufferSource(); s.buffer = d; s.connect(o.destination); s.start(); return wav((await o.startRendering()).getChannelData(0), 16000); } finally { a.close(); }
  }
  const canRecord = () => Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  /** เริ่มอัด · คืน { stop() → ไฟล์พร้อมส่ง } · onTick(วินาที) */
  async function record(onTick, onLimit) {
    const m = await navigator.mediaDevices.getUserMedia({ audio: true }); const r = new MediaRecorder(m); const parts = []; r.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); }; const end = new Promise((ok) => { r.onstop = ok; }); r.start(); const t0 = Date.now(); let over = false;
    const timer = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); onTick(s); if (s >= 60 && !over) { over = true; onLimit(); } }, 250); const off = () => { clearInterval(timer); if (r.state !== "inactive") r.stop(); m.getTracks().forEach((k) => k.stop()); };
    return { cancel: off, stop: async () => { off(); await end; return { content_type: "audio/wav", file_base64: await b64(await toWav(new Blob(parts, { type: r.mimeType }))) }; } };
  }
  return { image, record, canRecord };
})();
