// เมนู "รวมของหลายแผง" ในพอร์ทัล: <a data-bundler-link="logistics" hidden> แสดงเมื่อส่วนกลางเปิดบริการหรือเคยตั้งบริการไว้แล้ว (backend /bundler · grant_market_smart_stall_ss3.sql)
(async function bundlerLink() {
  const a = document.querySelector("a[data-bundler-link]"); if (!a) return; const as = a.dataset.bundlerLink; let s = null; try { s = JSON.parse(localStorage.getItem(`agrolink_${as}_session`) || "null"); } catch (e) { return; } if (!s || !s.access_token) return;
  try { const r = await fetch(`${API_BASE}/bundler`, { headers: { Authorization: `Bearer ${s.access_token}` } }); if (!r.ok) return; const m = await r.json(); if (!m.open && !m.profile) return; const n = m.jobs.filter((j) => j.status === "open").length; if (n) a.append(` (${n})`); a.hidden = false; a.style.display = ""; } catch (e) { /* เมนูไม่แสดง */ }
}());
