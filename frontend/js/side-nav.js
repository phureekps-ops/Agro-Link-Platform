// เมนูด้านข้างที่ทุกพอร์ทัลใช้ร่วมกัน (css/side-nav.css) โหลดก่อนสคริปต์ของหน้า ใช้ได้ 3 แบบ
//   1. หน้าที่สร้างเมนูเอง: เรียก AgroLinkSideNav.draw / at (ร้านในตลาดใหม่ พอร์ทัลผู้จำหน่าย ที่พักและรถเช่า)
//   2. <nav class="sl-nav" data-static>: ปุ่มเมนูเขียนไว้ใน HTML และสคริปต์ของหน้าสลับ class active เหมือนเดิม ไฟล์นี้ดูแลหัวกลุ่ม ชื่อหน้า และจำนวนงานรอ
//      ปุ่มที่มี data-sp="x" เปิด <section class="sl-page" data-sl-page="x"> ทีละหน้า ให้หน้ายาวที่ไม่มีเมนูมาก่อน
//   3. พอร์ทัลที่มีแถบข้างเดิม (แอดมิน สหกรณ์ ผู้รับซื้อ ฯลฯ): เพิ่มปุ่มเมนูบนมือถือเท่านั้น
// พับ/กางกลุ่มแล้วจำไว้ในเบราว์เซอร์นี้ แยกตามพอร์ทัล · มือถือเลือกเมนูแล้วพับเอง
window.AgroLinkSideNav = (() => {
  const esc = (v) => String(v === null || v === undefined ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const badge = (n) => (n ? `<span class="sl-count">${n}</span>` : "");
  /** ปุ่มเมนูบนมือถือ: เปิด/ปิด กด Escape หรือเลือกเมนูแล้วพับ */
  function drawer(side, toggle, pick) {
    const set = (open) => { side.classList.toggle("open", open); toggle.setAttribute("aria-expanded", String(open)); };
    toggle.addEventListener("click", () => set(!side.classList.contains("open")));
    side.addEventListener("click", (e) => { if (e.target.closest(pick) && !e.target.closest(".sm-toggle")) set(false); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && side.classList.contains("open")) { set(false); toggle.focus(); } });
  }

  // ---------------------------------------------------------------- แบบที่ 3
  const side = document.getElementById("slSide");
  if (!side) {
    const old = document.querySelector(".admin-sidebar, .coop-sidebar, .mh-side, .buyer-sidebar, .bbuyer-sidebar, .hub-sidebar, .logistics-sidebar, .rt-sidebar, .wo-side"); const menu = old && old.querySelector("nav");
    if (menu) {
      const b = document.createElement("button"); b.type = "button"; b.className = "sm-toggle"; b.textContent = "☰ เมนู"; b.setAttribute("aria-expanded", "false"); if (!menu.id) menu.id = "smNav"; b.setAttribute("aria-controls", menu.id);
      old.classList.add("sm-side"); old.firstElementChild.classList.add("sm-brand"); old.firstElementChild.appendChild(b); drawer(old, b, "nav a, nav button:not([aria-controls])");
    }
    return null;
  }

  // ---------------------------------------------------------------- แบบที่ 1 และ 2
  const KEY = `agrolink_nav_${window.location.pathname.split("/").slice(-2, -1)[0] || "main"}`; const toggle = document.getElementById("slToggle"); const nav = side.querySelector(".sl-nav");
  let state = {}; try { state = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* ไม่จำก็ใช้งานได้ */ }
  let framed = false; try { framed = window.self !== window.top; } catch { framed = true; } if (framed) document.documentElement.classList.add("sl-embed");
  /** เลื่อนเฉพาะรายการเมนูให้เห็นส่วนที่ต้องการ ไม่เลื่อนทั้งหน้า */
  const see = (x) => { if (!x || !x.offsetParent) return; const a = nav.getBoundingClientRect(); const b = x.getBoundingClientRect(); if (b.bottom > a.bottom) nav.scrollTop += Math.min(b.bottom - a.bottom, b.top - a.top); else if (b.top < a.top) nav.scrollTop += b.top - a.top; };
  /** groups = [{ key, name, items: [html ของปุ่ม class sl-item], closed: เริ่มแบบพับ, count: งานรอ แสดงที่หัวกลุ่มตอนพับ }] */
  function draw(groups) {
    const f = nav.contains(document.activeElement) ? document.activeElement.dataset : null; const sel = f && (f.tab ? `[data-tab="${f.tab}"]` : f.go ? `[data-go="${f.go}"]` : "");
    nav.innerHTML = groups.filter((g) => g.items.length).map((g) => { const on = g.items.join("").includes("sl-item on"); const open = on || (g.key in state ? state[g.key] : !g.closed);
      return `<div class="sl-group${on ? " has-on" : ""}" data-sg="${g.key}"><button type="button" class="sl-title" aria-expanded="${open}" aria-controls="sl-${g.key}"><span>${esc(g.name)}</span>${open ? "" : badge(g.count)}</button><div class="sl-list" id="sl-${g.key}"${open ? "" : " hidden"}>${g.items.join("")}</div></div>`; }).join("");
    toggle.hidden = !groups.some((g) => g.items.length); const back = sel && nav.querySelector(sel); if (back) back.focus({ preventScroll: true }); see(nav.querySelector(".sl-item.on"));
  }
  side.addEventListener("click", (e) => {
    const t = e.target.closest(".sl-title"); if (!t) return; const list = t.nextElementSibling; list.hidden = !list.hidden; t.setAttribute("aria-expanded", String(!list.hidden)); if (!list.hidden) see(t.parentElement);
    state[t.parentElement.dataset.sg] = !list.hidden; try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ไม่จำก็ใช้งานได้ */ }
  });
  drawer(side, toggle, ".sl-item"); toggle.hidden = !nav.children.length; // ยังไม่มีเมนู (กำลังโหลด หรือบัญชีรออนุมัติ) = ไม่แสดงปุ่ม
  /** ชื่อหน้าที่เปิดอยู่: หัวหน้าเว็บบนจอใหญ่ และใต้ชื่อพอร์ทัลบนมือถือ · todo = จำนวนงานรอทั้งหมด แสดงที่ปุ่มเมนู */
  let gated = false; const at = (label, todo) => { if (gated) return; document.getElementById("slCrumb").textContent = label; document.getElementById("slNow").textContent = label; toggle.innerHTML = `☰ เมนู${badge(todo)}`; };
  /** บัญชียังไม่ผ่านการอนุมัติ: ซ่อนเมนู */
  const gate = () => { at(side.querySelector(".sl-sub").textContent, 0); gated = true; side.classList.add("sl-gate"); };

  if ("static" in nav.dataset) {
    const items = () => [...nav.querySelectorAll(".sl-item")]; const seen = (x) => !x.hidden && x.style.display !== "none"; const put = (x, k, v) => { if (x[k] !== v) x[k] = v; }; // เขียนเฉพาะเมื่อเปลี่ยน ไม่ให้ตัวเฝ้าดูทำงานวน
    nav.querySelectorAll(".sl-group").forEach((g) => { if (g.dataset.sg in state && !state[g.dataset.sg]) { g.lastElementChild.hidden = true; g.firstElementChild.setAttribute("aria-expanded", "false"); } });
    let last = null;
    const sync = () => {
      const on = items().find((x) => x.classList.contains("active") && seen(x)); let todo = 0; nav.querySelectorAll(".cnt, .cl-count, [id$='Count']").forEach((x) => { if (seen(x) && seen(x.closest(".sl-item"))) todo += Number(x.textContent.replace(/\D/g, "")) || 0; });
      nav.querySelectorAll(".sl-group").forEach((g) => { put(g, "hidden", ![...g.querySelectorAll(".sl-item")].some(seen)); g.classList.contains("has-on") !== g.contains(on || null) && g.classList.toggle("has-on"); }); // eslint-disable-line no-unused-expressions
      items().forEach((x) => { if (x === on) { if (!x.hasAttribute("aria-current")) x.setAttribute("aria-current", "page"); } else if (x.hasAttribute("aria-current")) x.removeAttribute("aria-current"); });
      if (on) { const c = on.cloneNode(true); c.querySelectorAll(".cnt, .cl-count, [id$='Count']").forEach((x) => x.remove()); at(c.textContent.trim().replace(/^[^\p{L}\p{N}]+/u, ""), todo); if (on !== last) { last = on; see(on); } }
      toggle.hidden = nav.style.display === "none" || !items().some(seen);
    };
    new MutationObserver(sync).observe(nav, { attributes: true, attributeFilter: ["class", "style", "hidden"], childList: true, characterData: true, subtree: true });
    // หน้ายาวแบ่งเป็นหน้าย่อย: จำหน้าไว้ใน # ของที่อยู่ เปิดซ้ำหรือกดย้อนกลับได้
    const pages = () => [...document.querySelectorAll(".sl-page")];
    if (pages().length) {
      const box = pages()[0].parentElement; const first = pages()[0].dataset.slPage;
      const open = () => { const want = window.location.hash.slice(1); const key = pages().some((p) => p.dataset.slPage === want) ? want : first; pages().forEach((p) => { p.hidden = p.dataset.slPage !== key; }); nav.querySelectorAll("[data-sp]").forEach((x) => x.classList.toggle("active", x.dataset.sp === key)); };
      nav.addEventListener("click", (e) => { const x = e.target.closest("[data-sp]"); if (!x) return; if (window.location.hash.slice(1) !== x.dataset.sp) window.history.pushState(null, "", `#${x.dataset.sp}`); open(); window.scrollTo(0, 0); });
      window.addEventListener("popstate", open); window.addEventListener("hashchange", open); open();
      new MutationObserver((_, o) => { if (!pages().length) { o.disconnect(); gate(); } }).observe(box, { childList: true });
    }
    sync();
  }
  return { draw, badge, at, gate };
})();
