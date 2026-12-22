// Rice Procurement SDS R7 — หน้า "🧪 ธุรกรรมตัวอย่าง (DEMO)" ของทีมงาน (backend/src/routes/riceDemo.js · lib/riceDemo.js)
// เดินธุรกรรมข้าวหอมมะลิ 5,000 ตันทีละขั้นผ่าน API จริงของระบบในนามองค์กรตัวอย่าง [DEMO] — ไม่แก้ฐานข้อมูลตรง
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkAdminAPI, escapeHtml, toast)
(function procurementDemo() {
  const el = document.getElementById("procDemo");
  if (!el) return;
  const esc = escapeHtml;
  const dt = (d) => (d ? new Date(d).toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "-");
  const ERR = { demo_not_set_up: "ยังไม่ได้สร้างองค์กรตัวอย่าง — กด \"สร้างองค์กรตัวอย่าง\" ก่อน", step_in_progress: "ขั้นนี้กำลังทำงานอยู่ — รอสักครู่", run_not_running: "ธุรกรรมนี้จบแล้ว", run_not_found: "ไม่พบธุรกรรม", database_not_ready: "ฐานข้อมูลยังไม่พร้อม — รันไฟล์ SQL ที่แจ้งด้านบนก่อน", run_not_failed: "ธุรกรรมนี้ไม่ได้ค้างที่ขั้นไม่สำเร็จ" };
  const errTh = (e) => ERR[e && e.message] || (e && e.message) || "";
  const ROLE = { Buyer: "ผู้ซื้อ", Mill: "โรงสี (ผู้ขาย)", Cooperative: "สหกรณ์ (ผู้ขาย)", QualityInspector: "ผู้ตรวจคุณภาพ", Logistics: "ขนส่ง", Lender: "สถาบันการเงิน" };
  let DATA = null; let RUN = null; let TIMER = null; let BUSY = false;

  async function load() {
    try {
      DATA = await AgroLinkAdminAPI.get("/admin/procurement-demo");
      RUN = (RUN && DATA.runs.find((r) => r.run_id === RUN.run_id)) || DATA.runs[0] || null;
      render();
    } catch (e) { el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${esc(errTh(e))}</div>`; }
  }
  function stepper() {
    if (!RUN) return '<div class="empty-state">ยังไม่มีธุรกรรมตัวอย่าง — กด "เริ่มธุรกรรมตัวอย่างใหม่"</div>';
    const done = RUN.status === "completed" ? DATA.steps.length : RUN.step; // ขั้นที่ไม่สำเร็จไม่นับว่าเสร็จ
    const blocked = (DATA.missing_sql || []).length > 0;
    const waitMs = RUN.wait_until ? new Date(RUN.wait_until).getTime() - Date.now() : 0;
    return `
      <div class="panel">
        <div style="display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap; align-items:center;">
          <div><strong style="font-size:16px;">${esc(RUN.run_no)}</strong> ${RUN.round_no ? `· ความต้องการ ${esc(RUN.round_no)}` : ""}${RUN.master_no ? ` · ใบสั่งซื้อหลัก ${esc(RUN.master_no)}` : ""}
            <span class="badge ${RUN.status === "completed" ? "status-approved" : RUN.status === "failed" ? "status-declined" : "status-pending"}">${RUN.status === "completed" ? "ครบทุกขั้น" : RUN.status === "failed" ? "ไม่สำเร็จ" : `ขั้น ${RUN.step + 1}/${RUN.total_steps}`}</span></div>
          ${RUN.status === "running" ? `<button type="button" class="btn btn-primary btn-sm" data-dm-next="1" ${BUSY || waitMs > 0 ? "disabled" : ""}>${BUSY ? "กำลังทำงาน…" : waitMs > 0 ? `รอปิดรับข้อเสนอ ${Math.ceil(waitMs / 1000)} วินาที` : `▶ ทำขั้นถัดไป: ${esc(RUN.next.title)}`}</button>` : ""}
          ${RUN.status === "failed" ? `<button type="button" class="btn btn-primary btn-sm" data-dm-retry="1" ${BUSY || blocked ? "disabled" : ""}>${BUSY ? "กำลังทำงาน…" : `↻ ลองขั้นที่ ${RUN.step + 1} อีกครั้ง`}</button>` : ""}
        </div>
        ${RUN.error ? `<div class="detail-line" style="color:#b42318; margin-top:8px;">ข้อผิดพลาด: ${esc(RUN.error)}<br><span class="muted">แก้สาเหตุแล้วกด "ลองขั้นที่ ${RUN.step + 1} อีกครั้ง" ได้เลย — รายการที่สำเร็จแล้วไม่ทำซ้ำ</span></div>` : ""}
        ${RUN.wait_until && waitMs > 0 ? `<div class="detail-line muted" style="margin-top:6px;">กติกาจริงของระบบ: เปิดรับข้อเสนออย่างน้อย 5 นาที — ปิดรับเวลา ${dt(RUN.wait_until)}</div>` : ""}
        <ol style="margin:12px 0 0; padding-left:22px; display:flex; flex-direction:column; gap:8px;">
          ${DATA.steps.map((s, i) => {
            const entry = RUN.log.find((x) => x.step === i);
            const cur = i === RUN.step && RUN.status === "running"; const bad = i === RUN.step && RUN.status === "failed";
            return `<li style="${i < done ? "" : cur || bad ? "font-weight:600;" : "color:#8a948d;"}">${i < done ? "✅" : bad ? "❌" : cur ? "▶" : "○"} ${esc(s.title)}
              ${s.tcs.length ? `<span class="muted" style="font-size:12px;">(${s.tcs.join(", ")})</span>` : ""}
              ${entry ? `<ul style="margin:4px 0 0; padding-left:18px; font-weight:400; color:#3d4a42; font-size:13px;">${entry.lines.map((l) => `<li>${esc(l)}</li>`).join("")}${entry.error ? `<li style="color:#b42318;">${esc(entry.error)}</li>` : ""}</ul>` : ""}</li>`;
          }).join("")}
        </ol>
        ${RUN.status === "completed" ? `<div class="detail-line" style="margin-top:12px;">✔ ครบทุกขั้นโดยไม่แก้ฐานข้อมูลตรง · ดูภาพรวมทั้งธุรกรรมที่เมนู <strong>📊 รายงาน &amp; KPI ระบบจัดซื้อ</strong> (เลือกผู้ซื้อ [DEMO] หรือติ๊ก "รวมข้อมูลตัวอย่าง") และ <strong>🧑‍💼 เจ้าหน้าที่จัดซื้อ</strong></div>` : ""}
      </div>`;
  }
  function render() {
    const ready = DATA && DATA.ready;
    const missing = (DATA && DATA.missing_sql) || [];
    el.innerHTML = `
      ${missing.length ? `<div class="panel" style="border-left:4px solid #b42318;">
        <div class="detail-line" style="font-weight:700; color:#b42318;">ฐานข้อมูลยังไม่พร้อม — รันไฟล์นี้ก่อนเริ่ม</div>
        <ul style="margin:6px 0 0; padding-left:18px;">${missing.map((m) => `<li><code style="user-select:all;">tools\\run-render-sql.bat backend\\db\\${esc(m.file)}</code> <span class="muted">(${esc(m.what)})</span></li>`).join("")}</ul></div>` : ""}
      <div class="panel">
        <div class="detail-line" style="font-weight:700;">องค์กรตัวอย่าง (SDS Part 11)</div>
        ${ready ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>องค์กร</th><th>บทบาท</th><th>รหัสเข้าพอร์ทัลระบบจัดซื้อ</th></tr></thead><tbody>
          ${DATA.orgs.map((o) => `<tr><td>${esc(o.name)}</td><td>${esc(ROLE[o.role] || o.role)}</td><td><code style="user-select:all;">${esc(o.login_code || "")}</code></td></tr>`).join("")}
          <tr><td>AgroLink — ผู้ดูแลแพลตฟอร์ม</td><td>เจ้าหน้าที่จัดซื้อ / ทีมงาน</td><td class="muted">บัญชีแอดมินของท่าน</td></tr></tbody></table></div>
          <div class="detail-line muted">เปิดพอร์ทัลระบบจัดซื้อ (ricetrade) แล้วกรอกรหัสด้านบนเพื่อดูธุรกรรมในมุมของแต่ละองค์กร · ทุกชื่อขึ้นต้น [DEMO] · ไม่มีจังหวัดของบัญชี</div>`
        : `<div class="detail-line">ยังไม่มีองค์กรตัวอย่าง — กดปุ่มด้านล่างเพื่อสร้าง 9 องค์กร (ผู้ซื้อ · โรงสี A/B/C · สหกรณ์ A/B · ผู้ตรวจคุณภาพ · ขนส่ง · สถาบันการเงิน) และข้อตกลงค่าธรรมเนียมของผู้ซื้อตัวอย่าง (0.25%)</div>`}
        <div class="action-row" style="margin-top:10px;">
          ${ready ? "" : '<button type="button" class="btn btn-primary btn-sm" data-dm-setup="1">สร้างองค์กรตัวอย่าง</button>'}
          ${ready ? `<button type="button" class="btn ${RUN && RUN.status === "running" ? "btn-ghost" : "btn-primary"} btn-sm" data-dm-start="1" ${missing.length ? "disabled" : ""}>เริ่มธุรกรรมตัวอย่างใหม่</button>` : ""}
          ${DATA && DATA.runs.length > 1 ? `<select data-dm-pick="1" style="padding:6px 8px; border-radius:8px; border:1px solid #cfd8d2;">${DATA.runs.map((r) => `<option value="${esc(r.run_id)}"${RUN && RUN.run_id === r.run_id ? " selected" : ""}>${esc(r.run_no)} — ${r.status === "completed" ? "ครบ" : r.status === "failed" ? "ไม่สำเร็จ" : `ขั้น ${r.step + 1}`}</option>`).join("")}</select>` : ""}
        </div>
      </div>
      ${ready ? stepper() : ""}`;
    clearTimeout(TIMER);
    if (RUN && RUN.status === "running" && RUN.wait_until && new Date(RUN.wait_until).getTime() > Date.now()) TIMER = setTimeout(render, 1000);
  }
  el.addEventListener("click", async (e) => {
    const t = e.target;
    if (t.closest("[data-dm-setup]")) {
      t.disabled = true;
      try { await AgroLinkAdminAPI.post("/admin/procurement-demo/setup", {}); toast("สร้างองค์กรตัวอย่างแล้ว"); await load(); } catch (err) { toast(`ไม่สำเร็จ: ${errTh(err)}`, true); t.disabled = false; }
    } else if (t.closest("[data-dm-start]")) {
      if (RUN && RUN.status === "running" && !confirm("ธุรกรรมปัจจุบันยังไม่ครบ — เริ่มธุรกรรมใหม่?")) return;
      try { RUN = await AgroLinkAdminAPI.post("/admin/procurement-demo/runs", {}); toast(`เริ่ม ${RUN.run_no} แล้ว`); await load(); } catch (err) { toast(`ไม่สำเร็จ: ${errTh(err)}`, true); }
    } else if (t.closest("[data-dm-next]") || t.closest("[data-dm-retry]")) {
      const retry = !!t.closest("[data-dm-retry]");
      BUSY = true; render();
      try {
        if (retry) await AgroLinkAdminAPI.post(`/admin/procurement-demo/runs/${RUN.run_id}/retry`, {});
        RUN = await AgroLinkAdminAPI.post(`/admin/procurement-demo/runs/${RUN.run_id}/next`, {});
        if (RUN.status === "failed") toast("ขั้นนี้ไม่สำเร็จ — ดูรายละเอียดในรายการ", true);
        else if (RUN.wait_until && new Date(RUN.wait_until).getTime() > Date.now()) toast("ยังไม่ครบเวลาปิดรับข้อเสนอ");
        else toast(RUN.status === "completed" ? "ธุรกรรมตัวอย่างครบทุกขั้นแล้ว" : "ทำขั้นนี้แล้ว");
      } catch (err) { toast(`ไม่สำเร็จ: ${errTh(err)}`, true); }
      BUSY = false; await load();
    }
  });
  el.addEventListener("change", (e) => {
    const s = e.target.closest("[data-dm-pick]");
    if (s) { RUN = DATA.runs.find((r) => r.run_id === s.value) || RUN; render(); }
  });
  document.querySelectorAll('[data-page="procurement-demo"]').forEach((b) => b.addEventListener("click", load));
}());
