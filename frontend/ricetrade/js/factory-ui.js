/**
 * หน้าทำงานของโรงงาน (dashboard.html?feedPage=…) — โหลดก่อน dashboard.js
 *   หน้าเปิดรับซื้อแบ่งเป็น 2 แท็บ: เปิดรับซื้อใหม่ / รอบจัดซื้อ · ช่องที่ไม่ค่อยใช้พับไว้ใน "ตั้งค่าเพิ่มเติม"
 *   ?round=<id> เปิดรายละเอียดรอบนั้น · ?view=rounds เปิดแท็บรอบจัดซื้อ
 * ผู้ส่งออก โรงสี และหยงที่ไม่ได้มาจากหน้าโรงงานเห็นหน้าเดิม
 */
window.FactoryUI = (() => {
  "use strict";
  const q = new URLSearchParams(location.search);
  const round = /^[0-9a-f-]{36}$/i.test(q.get("round") || "") ? q.get("round") : null;
  const $ = (id) => document.getElementById(id);
  const MORE = ["rqSpec", "rqKind", "rqMethod", "rqPack", "rqDeduct", "rqTol", "rqMinLot", "rqMaxMills", "rqConfirm", "rqFinance", "rqNotes"];
  let on = false;
  function show(view) {
    document.querySelectorAll("[data-fx-view]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.fxView === view)));
    document.querySelectorAll('[data-page-content="exporter"] > [data-fx]').forEach((x) => { x.classList.toggle("fx-off", x.dataset.fx !== view); });
  }
  function summary() {
    const el = $("fxSum"); if (!el) return;
    const sup = [...document.querySelectorAll("#reqForm [data-sup]:checked")].map((c) => c.parentNode.textContent.trim().replace(/\s*\(.*\)$/, ""));
    el.textContent = `${sup.length ? `รับข้อเสนอจาก ${sup.join(", ")}` : "ยังไม่เลือกผู้ขาย"} · ${$("rqKind").value === "standing" ? "แบ่งงวดส่ง" : "ซื้อครั้งเดียว"}`;
  }
  /** เรียกจาก loadMe() เมื่อเข้าจากหน้าโรงงาน */
  function init() {
    if (on) return; on = true;
    document.body.classList.add("factory");
    ["exportHome", "millHome"].forEach((id) => { if ($(id)) $(id).style.display = "none"; });
    const page = document.querySelector('[data-page-content="exporter"]'); const form = $("reqForm");
    let part = "new"; // ทุกอย่างถึงแบบฟอร์ม = แท็บใหม่ · หลังจากนั้น = รอบจัดซื้อ
    [...page.children].forEach((x) => { x.dataset.fx = part; if (x === form) part = "rounds"; });
    page.querySelector(".section-title").textContent = "เปิดรับซื้อวัตถุดิบ";
    page.querySelector("p").textContent = "ผู้ขายเสนอราคาเข้ามา ปิดรับแล้วระบบแนะนำว่าควรซื้อจากรายไหนเท่าไร คุณปรับและยืนยันก่อนส่งให้ผู้ขาย";
    const tabs = document.createElement("div"); tabs.className = "fx-tabs"; tabs.setAttribute("role", "tablist");
    tabs.innerHTML = '<button type="button" role="tab" data-fx-view="new">เปิดรับซื้อใหม่</button><button type="button" role="tab" data-fx-view="rounds">รอบจัดซื้อ</button>';
    tabs.addEventListener("click", (e) => { const b = e.target.closest("[data-fx-view]"); if (b) show(b.dataset.fxView); });
    page.prepend(tabs);
    const more = document.createElement("details"); more.className = "fx-more";
    more.innerHTML = '<summary><b>ตั้งค่าเพิ่มเติม</b><span id="fxSum"></span></summary><div class="form-grid"></div>';
    const grid = more.querySelector(".form-grid"); const field = (el) => el && el.closest(".field");
    [field(document.querySelector("#reqForm [data-sup]")), field($("rqSchedule")), ...MORE.map((id) => field($(id)))].forEach((f) => { if (f) grid.append(f); });
    form.querySelector(".form-grid").after(more);
    form.addEventListener("change", summary);
    new MutationObserver(() => setTimeout(summary)).observe($("rqProc"), { childList: true });
    summary(); show(round || q.get("view") === "rounds" ? "rounds" : "new");
  }
  /** เปิดรอบที่กดมาจากหน้าโรงงานวันนี้ */
  function reveal() {
    if (!on || !round) return;
    const card = document.querySelector(`[data-round="${CSS.escape(round)}"]`);
    if (card) card.scrollIntoView({ block: "start" }); else toast("ไม่พบรอบนี้ในรายการล่าสุดของคุณ", true);
  }
  return { init, reveal, round, opened: () => { if (on) show("rounds"); }, get on() { return on; }, get feed() { return on && !q.get("factory"); } };
})();
