// เมนูด้านข้างของพอร์ทัลผู้ขาย (css/seller-side.css) ใช้ร่วมกันสองหน้า: dashboard.html (js/supplier-plan.js) และ market.html (js/market.js)
// พับ/กางกลุ่มแล้วจำไว้ในเบราว์เซอร์นี้ · มือถือกดปุ่มเมนูเพื่อกาง เลือกแล้วพับเอง · โหลดก่อนสคริปต์ของหน้า
window.AgroLinkSideNav = (() => {
  const KEY = "agrolink_seller_nav"; const side = document.getElementById("slSide"); const toggle = document.getElementById("slToggle"); const nav = side.querySelector(".sl-nav");
  let state = {}; try { state = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* ไม่จำก็ใช้งานได้ */ }
  let framed = false; try { framed = window.self !== window.top; } catch { framed = true; } if (framed) document.documentElement.classList.add("sl-embed");
  const esc = (v) => String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const badge = (n) => (n ? `<span class="sl-count">${n}</span>` : "");
  /** เลื่อนเฉพาะรายการเมนูให้เห็นส่วนที่ต้องการ ไม่เลื่อนทั้งหน้า */
  const see = (x) => { if (!x || !x.offsetParent) return; const a = nav.getBoundingClientRect(); const b = x.getBoundingClientRect(); if (b.bottom > a.bottom) nav.scrollTop += Math.min(b.bottom - a.bottom, b.top - a.top); else if (b.top < a.top) nav.scrollTop += b.top - a.top; };
  /** groups = [{ key, name, items: [html ของปุ่ม class sl-item], closed: เริ่มแบบพับ, count: งานรอ แสดงที่หัวกลุ่มตอนพับ }] */
  function draw(groups) {
    const f = nav.contains(document.activeElement) ? document.activeElement.dataset : null; const sel = f && (f.tab ? `[data-tab="${f.tab}"]` : f.go ? `[data-go="${f.go}"]` : "");
    nav.innerHTML = groups.filter((g) => g.items.length).map((g) => { const on = g.items.join("").includes("sl-item on"); const open = on || (g.key in state ? state[g.key] : !g.closed);
      return `<div class="sl-group${on ? " has-on" : ""}" data-sg="${g.key}"><button type="button" class="sl-title" aria-expanded="${open}" aria-controls="sl-${g.key}"><span>${esc(g.name)}</span>${open ? "" : badge(g.count)}</button><div class="sl-list" id="sl-${g.key}"${open ? "" : " hidden"}>${g.items.join("")}</div></div>`; }).join("");
    const back = sel && nav.querySelector(sel); if (back) back.focus({ preventScroll: true }); see(nav.querySelector(".sl-item.on"));
  }
  const mobile = (open) => { side.classList.toggle("open", open); toggle.setAttribute("aria-expanded", String(open)); };
  toggle.addEventListener("click", () => mobile(!side.classList.contains("open")));
  side.addEventListener("click", (e) => {
    const t = e.target.closest(".sl-title"); if (t) { const list = t.nextElementSibling; list.hidden = !list.hidden; t.setAttribute("aria-expanded", String(!list.hidden)); if (!list.hidden) see(t.parentElement); state[t.parentElement.dataset.sg] = !list.hidden; try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ไม่จำก็ใช้งานได้ */ } return; }
    if (e.target.closest(".sl-item")) mobile(false);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && side.classList.contains("open")) { mobile(false); toggle.focus(); } });
  /** ชื่อหน้าที่เปิดอยู่: หัวหน้าเว็บบนจอใหญ่ และใต้ชื่อพอร์ทัลบนมือถือ · todo = จำนวนงานรอทั้งหมด แสดงที่ปุ่มเมนู */
  let gated = false; const at = (label, todo) => { if (gated) return; document.getElementById("slCrumb").textContent = label; document.getElementById("slNow").textContent = label; toggle.innerHTML = `☰ เมนู${badge(todo)}`; };
  return { draw, badge, at, gate: () => { at("พอร์ทัลผู้จำหน่าย", 0); gated = true; side.classList.add("sl-gate"); } };
})();
