// เมนู "ตลาดหลายหมวด" ในพอร์ทัลผู้ซื้อ: <a data-market-link="coop" hidden> แสดงเมื่อตลาดเปิดแล้วหรือเคยมีคำสั่งซื้อ (backend /market/status · grant_market_order_mk2.sql)
(async function marketLink() { // ใช้ API_BASE จาก js/api.js ของพอร์ทัล
  const a = document.querySelector("a[data-market-link]"); if (!a) return; const as = a.dataset.marketLink; let s = null; try { s = JSON.parse(localStorage.getItem(`agrolink_${as}_session`) || "null"); } catch (e) { return; } if (!s || !s.access_token) return;
  const root = new URL("../market.html", document.currentScript.src);
  try { const r = await fetch(`${API_BASE}/market/status`, { headers: { Authorization: `Bearer ${s.access_token}` } }); if (!r.ok) return; const m = await r.json(); const shop = m.my_shop && (m.my_shop.open || m.my_shop.used); if (!m.open && !m.orders && !m.stays && !m.rentals && !shop) return; root.searchParams.set("as", as); a.href = root.href + (m.todo ? "#orders" : !m.open && !m.orders && shop ? "#myshops" : ""); if (m.todo) a.append(` (${m.todo})`); a.hidden = false; a.style.display = ""; } catch (e) { /* เมนูไม่แสดง */ }
}());
