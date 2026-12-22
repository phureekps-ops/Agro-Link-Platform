/**
 * เมนูด้านข้างของพอร์ทัลผู้ดูแลระบบ: เปิดทีละกลุ่ม จำกลุ่มล่าสุดไว้ในเบราว์เซอร์นี้ ค้นหาเมนู และรวมตัวเลขรอดำเนินการไว้ที่หัวกลุ่มเมื่อพับ
 * แค่ซ่อน/แสดงปุ่มใน dashboard.html — ปุ่ม data-page และการโหลดข้อมูลของแต่ละหน้าทำงานเหมือนเดิม · โหลดหลัง js/dashboard.js
 */
(function () {
  const KEY = "agrolink_admin_nav_open"; const nav = document.querySelector(".admin-nav"); const search = document.getElementById("adminNavSearch"); const groups = [...nav.querySelectorAll(".admin-nav-group")];
  const head = (g) => g.querySelector(".admin-nav-group-title"); const items = (g) => [...g.querySelectorAll(".admin-nav-item")];
  let open = "overview";   // "" = พับทุกกลุ่ม
  try { const v = localStorage.getItem(KEY); if (v !== null) open = v; } catch { /* เบราว์เซอร์ไม่ให้เก็บค่า: ใช้ค่าเริ่มต้น */ }
  const save = () => { try { localStorage.setItem(KEY, open); } catch { /* ไม่จำก็ใช้งานได้ */ } };

  function draw() {
    const q = search.value.trim().toLowerCase(); let found = 0;
    groups.forEach((g) => {
      let hit = 0; const whole = q && head(g).firstElementChild.textContent.toLowerCase().includes(q);
      items(g).forEach((b) => { const show = !b.dataset.off && (!q || whole || b.textContent.toLowerCase().includes(q)); b.hidden = !show; if (show) hit += 1; });
      const on = q ? hit > 0 : g.dataset.group === open;
      g.hidden = hit === 0; found += hit; head(g).setAttribute("aria-expanded", String(on)); g.querySelector(".admin-nav-list").hidden = !on;
      g.classList.toggle("has-active", items(g).some((b) => b.classList.contains("active")));
      // ตัวเลขรอดำเนินการของเมนูในกลุ่ม แสดงที่หัวกลุ่มเฉพาะตอนพับ
      const n = [...g.querySelectorAll(".admin-nav-item [id$='Count']")].reduce((a, x) => a + (x.style.display === "none" ? 0 : Number(x.textContent.replace(/\D/g, "")) || 0), 0);
      const c = g.querySelector(".admin-nav-group-count"); c.hidden = on || n === 0; if (c.textContent !== String(n)) c.textContent = n;
    });
    document.getElementById("adminNavEmpty").hidden = found > 0;
  }

  nav.addEventListener("click", (e) => {
    const h = e.target.closest(".admin-nav-group-title"); const g = e.target.closest(".admin-nav-group"); if (!g) return;
    if (h) { if (search.value) return; open = open === g.dataset.group ? "" : g.dataset.group; save(); draw(); return; }
    if (e.target.closest(".admin-nav-item")) { open = g.dataset.group; search.value = ""; save(); setTimeout(draw, 0); }
  });
  search.addEventListener("input", draw);
  search.addEventListener("keydown", (e) => { if (e.key === "Escape") { search.value = ""; draw(); } else if (e.key === "Enter") { const first = nav.querySelector(".admin-nav-group:not([hidden]) .admin-nav-item:not([hidden])"); if (search.value.trim() && first) first.click(); } });
  nav.querySelectorAll(".admin-nav-item [id$='Count']").forEach((x) => new MutationObserver(draw).observe(x, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["style"] }));
  draw();
}());
