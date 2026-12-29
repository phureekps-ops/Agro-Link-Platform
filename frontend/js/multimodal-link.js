// เมนู "ขนส่งหลายรูปแบบ" ในพอร์ทัลเดิม: <a data-mm-link="buyer" hidden> แสดงเมื่อบัญชีนี้ใช้ได้ มีงาน หรือสมัคร Forwarder ได้ (backend /api/v1/multimodal/status · grant_multimodal_quote_mm1.sql)
(async function multimodalLink() {
  const a = document.querySelector("a[data-mm-link]"); if (!a) return; const as = a.dataset.mmLink; let s = null; try { s = JSON.parse(localStorage.getItem(`agrolink_${as}_session`) || "null"); } catch (e) { return; } if (!s || !s.access_token) return;
  const url = new URL("../multimodal.html", document.currentScript ? document.currentScript.src : document.querySelector('script[src*="multimodal-link.js"]').src);
  try { const r = await fetch(`${API_BASE}/api/v1/multimodal/status`, { headers: { Authorization: `Bearer ${s.access_token}` } }); if (!r.ok) return; const m = await r.json(); if (!m.show) return; url.searchParams.set("as", as); a.href = url.href + (m.inbox ? "#rfqs" : ""); if (m.inbox) a.append(` (${m.inbox})`); a.hidden = false; a.style.display = ""; } catch (e) { /* เมนูไม่แสดง */ }
}());
