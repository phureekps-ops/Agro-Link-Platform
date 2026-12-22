// ระบบขนส่งรวม ช่วง 5 — ผลงานของบริษัทแยกเส้นทาง (backend: GET /logistics/performance · lib/workScore.js) · โหลดหลัง js/dashboard.js และ ../js/truck-queue-ui.js
(function workPerformance() {
  const el = document.getElementById("workPerformance"); if (!el) return; const { esc, num, errText } = window.AgroLinkTruckQueue;
  const P = { on_time: "ถึงตรงเวลา", reliable: "ทำงานจนจบ ไม่ต้องใช้รถแทน", response: "ตอบข้อเสนองาน", proof: "มีหลักฐานส่งมอบ" }; const pct = (v) => (v === null ? "–" : `${v}%`); const td = 'style="padding:8px; border-top:1px solid var(--gray-300);"';
  async function load() {
    try {
      const d = await AgroLinkLogisticsAPI.get("/logistics/performance"); const t = d.total;
      el.innerHTML = `<div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:10px;"><div class="panel" style="margin:0;"><div style="font-size:26px; font-weight:700;">${t.score === null ? "–" : t.score}</div><div class="muted" style="font-size:13px;">คะแนนรวม${t.score === null ? ` (ครบ ${d.min_works} งานจึงมีคะแนน)` : " / 100"}</div></div>${Object.entries(P).map(([k, l]) => `<div class="panel" style="margin:0;"><div style="font-size:22px; font-weight:700;">${pct(t.parts[k])}</div><div class="muted" style="font-size:13px;">${l} (น้ำหนัก ${d.weights[k]})</div></div>`).join("")}</div>
        ${d.lanes.length ? `<div style="overflow-x:auto; margin-top:14px;"><table style="width:100%; border-collapse:collapse; background:#fff; font-size:13px;"><thead><tr>${["เส้นทาง", "งานที่เสร็จ", "ใช้รถแทน", "ตรงเวลา", "มีหลักฐาน", "คะแนน"].map((h) => `<th style="text-align:left; padding:8px; background:var(--gray-100);">${h}</th>`).join("")}</tr></thead><tbody>${d.lanes.map((l) => `<tr><td ${td}>${esc(l.origin || "หลายจุด")} → ${esc(l.dest || "หลายจุด")}</td><td ${td}>${num(l.done)}</td><td ${td}>${num(l.replaced)}</td><td ${td}>${pct(l.parts.on_time)}</td><td ${td}>${pct(l.parts.proof)}</td><td ${td}><strong>${l.score === null ? "–" : l.score}</strong></td></tr>`).join("")}</tbody></table></div>` : '<div class="empty-state" style="margin-top:12px;">ยังไม่มีงานที่ส่งถึงใน 180 วัน</div>'}`;
    } catch (e) { el.innerHTML = `<div class="empty-state">${esc(errText(e))}</div>`; }
  }
  document.querySelectorAll('[data-page="performance"]').forEach((b) => b.addEventListener("click", load));
}());
