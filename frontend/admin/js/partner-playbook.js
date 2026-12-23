// คู่มือ 90 วันของพันธมิตรจังหวัด — ส่วนกลาง: ความคืบหน้ารายจังหวัด ผลสอบ และเฉลย (backend /admin/provincial/playbook)
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml)
(function partnerPlaybook() {
  const el = document.getElementById("partnerPlaybook");
  if (!el) return;
  const e = escapeHtml;
  const n = (v) => Number(v || 0).toLocaleString("th-TH");
  const day = (v) => (v ? new Date(v).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" }) : "–");
  const TD = 'style="padding:6px; border-bottom:1px solid #eef0ee; vertical-align:top;"';
  const table = (heads, rows, empty) => `<div class="panel" style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse; font-size:13.5px;"><thead><tr>${heads.map((h) => `<th style="text-align:left; padding:6px;">${h}</th>`).join("")}</tr></thead>
    <tbody>${rows.length ? rows.map((r) => `<tr>${r.map((c) => `<td ${TD}>${c}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${heads.length}" class="muted" style="padding:8px;">${empty}</td></tr>`}</tbody></table></div>`;
  async function load() {
    try {
      const d = await AgroLinkAdminAPI.get("/admin/provincial/playbook");
      el.innerHTML = `<div class="section-title" style="font-size:16px; margin-top:22px;">📘 คู่มือ 90 วันของ CEO จังหวัด</div>
        ${d.ready ? "" : '<div class="panel" style="border:1px solid #e3ae36;">ยังไม่ได้รัน grant_partner_playbook_pb1.sql CEO จังหวัดอ่านคู่มือได้ แต่ยังบันทึกเช็กลิสต์และสอบไม่ได้</div>'}
        ${d.ready ? table(["จังหวัด", "CEO จังหวัด", "วันของแผน", "เช็กลิสต์", "อัปเดตล่าสุด"], d.provinces.map((p) => [e(p.province_name_th), e(p.org_name),
    p.day_no === null ? "ยังไม่ตั้งวันเริ่ม" : p.day_no < 1 ? `เริ่ม ${day(p.started_on)}` : `วันที่ ${n(p.day_no)}`, `${n(p.done)}/${n(d.items)} ข้อ`, day(p.last_at)]), "ยังไม่มีจังหวัดที่มี CEO") : ""}
        ${d.ready ? table(["ผู้สอบ", "CEO จังหวัด", "คะแนนสูงสุด", "ครั้งที่สอบ", "ผล"], d.exams.map((x) => [e(x.learner), e(x.org_name), `${n(x.best_score)}/${n(x.total)}`, n(x.attempts), x.passed_at ? `ผ่าน ${day(x.passed_at)}` : "ยังไม่ผ่าน"]), "ยังไม่มีผู้สอบ") : ""}
        <details class="panel" id="pbAnswers"><summary style="cursor:pointer; font-weight:700;">เฉลยข้อสอบคู่มือ (เฉพาะส่วนกลาง)</summary>
          <ol style="padding-left:22px;">${d.answers.map((a) => `<li style="margin:10px 0;">${e(a.q)}${a.hold ? ' <span class="badge status-pending">พักไว้ รอตรวจข้อกฎหมาย</span>' : ""}<br><strong>${e(a.answer)}</strong><div class="muted" style="font-size:12.5px;">${e(a.why)}</div></li>`).join("")}</ol></details>`;
    } catch (err) { el.innerHTML = `<div class="detail-line muted">โหลดคู่มือ 90 วันไม่สำเร็จ: ${e(err.message)}</div>`; }
  }
  document.querySelectorAll('[data-page="provincial-agents"]').forEach((b) => b.addEventListener("click", load));
}());
