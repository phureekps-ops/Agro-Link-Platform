// แผน 30/60/90 วันของ CEO จังหวัดเทียบผลจริง (backend GET /ceo/plans) — ใช้ในหน้าใบสมัครและคู่มือ 90 วันของพอร์ทัล CEO
(function ceoPlan() {
  const e = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); const num = (v) => (v === null || v === undefined ? "–" : Number(v).toLocaleString("th-TH")); const day = (v) => new Date(`${v}T00:00:00Z`).toLocaleDateString("th-TH", { timeZone: "UTC", dateStyle: "medium" });
  const td = "padding:8px 0 8px 10px;text-align:right;"; const table = (rows) => `<table style="width:100%;border-collapse:collapse;font-size:15px;line-height:1.5;"><thead><tr><th style="text-align:left;">ตัวชี้วัด</th><th style="${td}">เป้าสะสม</th><th style="${td}">ผลจริง</th></tr></thead><tbody>${rows.map((x) => `<tr style="border-top:1px solid #e8eeea;"><td style="padding:8px 0;overflow-wrap:anywhere;">${e(x.label)}${x.unit ? ` (${e(x.unit)})` : ""}</td><td style="${td}">${num(x.target)}</td><td style="${td}"><strong>${x.actual === null ? "ส่วนกลางบันทึก" : num(x.actual)}</strong></td></tr>`).join("")}</tbody></table>`;
  /** p = หนึ่งแผนจาก /ceo/plans */
  function html(p, foot = "") {
    const n = p.now; const done = p.reviews.filter((r) => r.status === "done");
    return `<h2 style="font-size:18px;margin:0 0 6px;">ผลตามแผน 90 วัน จังหวัด${e(p.province)}</h2><p style="margin:0 0 10px;font-size:14.5px;line-height:1.7;color:#4a5a50;">${p.status === "ended" ? "สิทธิ์สิ้นสุดแล้ว" : `วันที่ ${num(p.day)} นับจากวันเปิดสิทธิ์`}${n ? ` · ช่วงนี้ถึงวันที่ ${n.milestone} (${day(n.due_on)})` : ""}</p>${n ? (n.rows.length ? table(n.rows) : "") : ""}
      ${done.map((r) => `<div style="margin-top:16px;padding-top:12px;border-top:1px solid #dde5df;"><strong>ผลทบทวนวันที่ ${r.milestone}: ${e(r.result_th)}</strong><p style="margin:4px 0 8px;line-height:1.7;overflow-wrap:anywhere;">${e(r.next_step)}</p><details><summary style="cursor:pointer;">ดูตัวเลขที่ใช้ทบทวน</summary>${table(r.actuals)}</details></div>`).join("")}<p style="margin:12px 0 0;font-size:14px;line-height:1.7;color:#4a5a50;">นับบัญชีหรือรถไม่ซ้ำที่มีรายการสำเร็จในขอบเขตตั้งแต่วันเปิดสิทธิ์ ต่ำกว่าเป้าไม่ตัดสิทธิ์เอง${foot ? `<br>${e(foot)}` : ""}</p>`;
  }
  window.CeoPlan = { html };
}());
