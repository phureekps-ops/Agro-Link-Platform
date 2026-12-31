// ความปลอดภัยข้อมูลสมาชิก — ส่วนกลาง (backend routes/adminCommand.js · grant_national_member_m8.sql) · โหลดหลัง js/dashboard.js และ ../js/data-export-ui.js
(function dataSecurity() {
  const el = document.getElementById("dataSecurity");
  if (!el) return;
  const esc = escapeHtml; const API = AgroLinkAdminAPI; const num = (v) => Number(v || 0).toLocaleString("th-TH");
  const at = (v) => (v ? new Date(v).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" }) : "–");
  const ERR = { no_request: "ไม่พบคำขอนี้ โหลดหน้าใหม่", already_closed: "คำขอนี้ปิดไปแล้ว โหลดหน้าใหม่", open_work: "ยังมีเรื่องที่ไม่จบ ติ๊กว่าตรวจแล้วก่อนลบ", security_not_ready: "หน้านี้จะเปิดหลังรัน grant_national_member_m8.sql", named_admin_needed: "ต้องเข้าด้วยบัญชีผู้ดูแลรายบุคคลก่อน (เมนูบัญชีผู้ดูแล & ความปลอดภัย)", retention_disabled: "เปิดใช้ข้อนี้ก่อนจึงลบได้", drill_required: "ต้องมีบันทึกการซ้อมกู้คืนที่ผ่านก่อน" };
  const FIELD = { keep_days: "จำนวนวัน", drilled_on: "วันที่ซ้อม", restored_to: "เวลาที่เลือกกู้คืน", minutes: "ใช้เวลา (นาที)", note: "ข้อความหรือบันทึก", passed: "ผล" };
  const msg = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง${FIELD[b.field] || b.field}${b.min ? ` (อย่างน้อย ${num(b.min)} วัน)` : ""}` : ERR[b.error || e.message] || e.message; };
  const TABS = [["exports", "คำขอรายชื่อ"], ["deletes", "คำขอลบบัญชี"], ["access", "ใครเปิดดูข้อมูล"], ["retention", "อายุการเก็บบันทึก"], ["restore", "ซ้อมกู้คืน"], ["acceptance", "ตรวจรับ 15 ข้อ"]];
  let tab = "exports"; let days = 30; const badge = document.getElementById("dataExportCount");
  const setBadge = (n) => { badge.textContent = n; badge.style.display = n ? "" : "none"; };
  const CSS = `<style>#dataSecurity table{width:100%;border-collapse:collapse;font-size:13.5px}#dataSecurity th{text-align:left;color:#5b6b63;font-weight:600;padding:6px 10px 6px 0}#dataSecurity td{padding:8px 10px 8px 0;border-top:1px solid #eef0ee;vertical-align:baseline}#dataSecurity .n{text-align:right;white-space:nowrap}
    #dataSecurity .ds-scroll{overflow-x:auto}#dataSecurity .ds-scroll table{min-width:620px}#dataSecurity .ds-tabs{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 14px}#dataSecurity .ds-item{border-top:1px solid #eef0ee;padding:12px 0}#dataSecurity .ds-item:first-child{border-top:0}#dataSecurity .ds-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}#dataSecurity .ds-row input[type=text]{flex:1;min-width:200px;max-width:460px}#dataSecurity .ds-row input,#dataSecurity .ds-row select{padding:7px 9px;border:1px solid #cfd8d3;border-radius:8px;font:inherit;font-size:13.5px;box-sizing:border-box}#dataSecurity ol{margin:8px 0;padding-left:22px;font-size:14px;line-height:1.7}#dataSecurity code{background:#eef4f0;padding:1px 6px;border-radius:5px;word-break:break-all}</style>`;
  const box = () => document.getElementById("dsBox");
  const table = (head, rows, none) => (rows.length ? `<div class="ds-scroll"><table><thead><tr>${head.map(([h, n]) => `<th${n ? ' class="n"' : ""}>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((v, i) => `<td${head[i][1] ? ' class="n"' : ""}>${v}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : `<div class="detail-line muted">${none}</div>`);

  const VIEW = {
    /** คำขอลบบัญชีจากเจ้าของบัญชี (backend routes/accountDelete.js · grant_account_delete_ad1.sql) */
    async deletes() {
      const d = await API.get("/admin/account-deletions"); if (!d.ready) { box().innerHTML = '<div class="empty-state">หน้านี้จะเปิดหลังรัน grant_account_delete_ad1.sql</div>'; return; } const dd = (v) => new Date(v).toLocaleDateString("th-TH", { dateStyle: "medium", timeZone: "Asia/Bangkok" });
      box().innerHTML = `<div class="panel"><strong>รอลบ (${num(d.waiting.length)})</strong>${d.waiting.map((r) => `<div class="ds-item" data-del="${esc(r.request_id)}"><b>${r.accounts.map(esc).join(", ")}</b> <span class="badge ${r.late ? "status-declined" : "status-pending"}">${r.late ? "เลยกำหนด" : "ภายใน"} ${dd(r.due_at)}</span>
        <div class="detail-line muted">${esc(r.request_no)} ส่งเมื่อ ${at(r.requested_at)}${r.reason ? ` · ${esc(r.reason)}` : ""}</div>${r.open_work.length ? `<div class="detail-line" style="color:#8a5a00;">ยังไม่จบ: ${r.open_work.map((w) => `${esc(w.what)} ${num(w.count)}`).join(" · ")}</div>` : '<div class="detail-line muted">ไม่มีคำสั่งซื้อ งานขนส่ง หรือสัญญาที่ค้าง</div>'}
        <div class="ds-row"><input type="text" maxlength="300" aria-label="ข้อความถึงเจ้าของบัญชี" placeholder="บอกเจ้าของบัญชีว่าต้องจบเรื่องใดก่อน" value="${esc(r.hold_note || "")}"><button type="button" class="btn btn-ghost btn-sm" data-dl="hold">ส่งข้อความ</button></div>
        <div class="ds-row">${r.open_work.length ? '<label><input type="checkbox" data-k="checked"> ตรวจเรื่องค้างแล้ว ลบได้</label>' : ""}${r.has_org ? '<label><input type="checkbox" data-k="keep"> เป็นนิติบุคคล เก็บชื่อกิจการไว้กับเอกสารบัญชี</label>' : ""}<button type="button" class="btn btn-danger btn-sm" data-dl="erase">ลบบัญชี</button></div></div>`).join("") || '<div class="detail-line muted">ไม่มีคำขอที่รออยู่</div>'}</div>
        <div class="panel" style="margin-top:12px;"><strong>ปิดแล้ว</strong>${table([["เลขคำขอ"], ["ผล"], ["บัญชี", 1], ["ปิดเมื่อ"], ["โดย"]], d.done.map((r) => [esc(r.request_no), r.status === "done" ? "ลบแล้ว" : "เจ้าของยกเลิก", num(r.n), at(r.closed_at), esc(r.closed_by === "owner" ? "เจ้าของบัญชี" : r.closed_by)]), "ยังไม่มี")}</div>`;
    },
    async exports() {
      const p = await API.get("/admin/provinces");
      AgroLinkExports.mount(box(), { api: API, base: "/admin/data-exports", hq: true, toast, onPending: setBadge, regions: p.filter((x) => x.iso_code).map((x) => ({ iso: x.iso_code, name: x.province_name_th })) });
    },
    async access() {
      const d = await API.get(`/admin/access-review?days=${days}`);
      box().innerHTML = `<div class="ds-row" style="margin:0 0 10px;"><label class="muted" style="font-size:13px;">ย้อนหลัง <select id="dsDays">${[7, 30, 90].map((n) => `<option value="${n}"${n === days ? " selected" : ""}>${n} วัน</option>`).join("")}</select></label></div>
        <div class="panel"><strong>เปิดดูเบอร์โทรสมาชิก</strong>${table([["ผู้เปิดดู"], ["หน่วยงาน"], ["ครั้ง", 1], ["ล่าสุด"]], d.phones.map((r) => [esc(r.name), esc(r.office), num(r.n), at(r.last_at)]), "ไม่มีการเปิดดูเบอร์ในช่วงนี้")}</div>
        <div class="panel" style="margin-top:12px;"><strong>ผู้ดูแลที่เปิดดูข้อมูลส่วนบุคคล</strong>${table([["ผู้ดูแล"], ["ครั้ง", 1], ["ส่วนงาน", 1], ["ล่าสุด"]], d.admins.map((r) => [esc(r.name), num(r.reads), num(r.areas), at(r.last_at)]), "ยังไม่มีบันทึก (เริ่มบันทึกหลังอัปเดตช่วง 8)")}</div>
        <div class="panel" style="margin-top:12px;"><strong>พันธมิตรและองค์กร</strong>${table([["บัญชี"], ["ข้อมูลที่เปิด"], ["ครั้ง", 1], ["ล่าสุด"]], d.orgs.map((r) => [`${esc(r.name)}${r.partner ? ' <span class="badge status-active">พันธมิตร</span>' : ""}`, esc(r.what), num(r.reads), at(r.last_at)]), "ไม่มีบันทึกในช่วงนี้")}</div>`;
    },
    async retention() {
      const d = await API.get("/admin/retention");
      box().innerHTML = `<div class="panel"><div class="detail-line muted">ทุกข้อปิดอยู่จนกว่าจะเปิดเอง เมื่อเปิดแล้วระบบลบบันทึกที่เกินอายุวันละครั้ง <b>ลบแล้วกู้คืนไม่ได้</b> · ไม่เกี่ยวกับข้อมูลสมาชิก ธุรกรรม และการเงิน ซึ่งไม่ถูกลบ</div>
        ${d.policies.map((p) => `<div class="ds-item" data-key="${p.key}"><strong>${esc(p.title)}</strong> <span class="badge ${p.enabled ? "status-approved" : "status-pending"}">${p.enabled ? "เปิดอยู่" : "ปิดอยู่"}</span><div class="detail-line muted">${esc(p.detail)}</div>
          <div class="detail-line">เกินอายุตอนนี้ <b>${num(p.expired)}</b> รายการ${p.last_run_at ? ` · ลบล่าสุด ${at(p.last_run_at)} (${num(p.last_deleted)} รายการ)` : ""}${p.updated_name ? ` · ตั้งโดย ${esc(p.updated_name)}` : ""}</div>
          <div class="ds-row"><label class="muted" style="font-size:13px;">เก็บไว้ <input type="number" data-days min="${p.min_days}" max="3650" value="${p.keep_days}" style="width:96px;"> วัน (อย่างน้อย ${num(p.min_days)})</label><button type="button" class="btn btn-ghost btn-sm" data-ret="save">บันทึกจำนวนวัน</button>
            <button type="button" class="btn btn-sm ${p.enabled ? "btn-decline" : "btn-primary"}" data-ret="toggle" data-on="${p.enabled ? 1 : 0}" data-n="${p.expired}" data-title="${esc(p.title)}">${p.enabled ? "ปิดการลบอัตโนมัติ" : "เปิดการลบอัตโนมัติ"}</button></div></div>`).join("")}</div>`;
    },
    async restore() {
      const d = await API.get("/admin/restore-drills"); const today = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
      box().innerHTML = `<div class="panel"><strong>ขั้นตอนซ้อมบน Render</strong><ol>
          <li>คัดลอก External Database URL ของ agrolink-db แล้วพิมพ์ <code>tools\\run-render-sql.bat backend\\db\\check_restore.sql</code> เก็บภาพผลไว้เป็นตัวเทียบ (อ่านอย่างเดียว)</li>
          <li>ใน Render เปิด agrolink-db › Recovery › Restore database แล้วเลือกเวลาย้อนหลัง จะได้ฐานข้อมูลตัวใหม่ ของเดิมไม่ถูกแตะ (คิดค่าบริการตามเวลาที่ตัวใหม่เปิดอยู่)</li>
          <li>คัดลอก External Database URL ของตัวใหม่ แล้วรันไฟล์เดิมอีกครั้ง ช่องที่ 3 ต้องเป็น ok ทุกแถว และจำนวนในช่องที่ 2 ใกล้เคียงกับภาพแรก</li>
          <li>บันทึกผลด้านล่าง แล้วลบฐานข้อมูลตัวใหม่ใน Render <b>ตรวจชื่อให้แน่ใจว่าไม่ใช่ agrolink-db ตัวจริง</b></li></ol>
          <div class="detail-line muted">อย่าเปลี่ยน DATABASE_URL ระหว่างซ้อม และอย่าใช้ pg_dump แทน เพราะบัญชีของแอปอ่านตารางที่ป้องกันรายแถวได้ไม่ครบ</div></div>
        <div class="panel" style="margin-top:12px;"><strong>บันทึกผลการซ้อม</strong><div class="form-grid" style="margin-top:8px;"><div class="field"><label for="rdOn">วันที่ซ้อม</label><input id="rdOn" type="date" max="${today}" value="${today}"></div><div class="field"><label for="rdTo">เวลาที่เลือกกู้คืน</label><input id="rdTo" type="datetime-local"></div>
          <div class="field"><label for="rdMin">ใช้เวลาจนตรวจเสร็จ (นาที)</label><input id="rdMin" type="number" min="1" max="10080"></div><div class="field"><label for="rdPass">ผล</label><select id="rdPass"><option value="1">ผ่าน ทุกแถวเป็น ok</option><option value="0">ไม่ผ่าน</option></select></div></div>
          <div class="field"><label for="rdNote">บันทึก</label><input id="rdNote" maxlength="500"></div><button type="button" class="btn btn-primary btn-sm" id="rdSave" style="margin-top:8px;">บันทึกผล</button></div>
        <div class="panel" style="margin-top:12px;"><strong>ประวัติ</strong>${table([["วันที่"], ["กู้คืนถึงเวลา"], ["นาที", 1], ["ผล"], ["ผู้บันทึก"], ["บันทึก"]], d.drills.map((r) => [esc(r.drilled_on), at(r.restored_to), num(r.minutes), r.passed ? '<span class="badge status-approved">ผ่าน</span>' : '<span class="badge status-declined">ไม่ผ่าน</span>', esc(r.recorded_name), esc(r.note || "")]), "ยังไม่เคยซ้อม")}</div>`;
    },
    async acceptance() {
      const d = await API.get("/admin/acceptance");
      box().innerHTML = `<div class="panel"><strong>ผ่านแล้ว ${d.passed} / ${d.total} ข้อ</strong><div class="detail-line muted">ตัวเลขมาจากระบบจริงตอนนี้ ผู้ตรวจลองตามวิธีตรวจแล้วบันทึกผลด้วยชื่อของตน</div>
        ${d.items.map((x) => `<div class="ds-item" data-no="${x.no}"><strong>${x.no}. ${esc(x.title)}</strong> ${x.result ? `<span class="badge ${x.result.passed ? "status-approved" : "status-declined"}">${x.result.passed ? "ผ่าน" : "ไม่ผ่าน"}</span>` : '<span class="badge status-pending">ยังไม่ตรวจ</span>'}
          <div class="detail-line">วิธีตรวจ: ${esc(x.how)}</div><div class="detail-line muted">ในระบบ: ${esc(x.evidence)}</div>${x.result ? `<div class="detail-line muted">${esc(x.result.actor_name)} ${at(x.result.created_at)} — ${esc(x.result.note)}</div>` : ""}
          <div class="ds-row"><input type="text" maxlength="500" placeholder="ผลที่เห็น" aria-label="ผลที่เห็นของข้อ ${x.no}"><button type="button" class="btn btn-approve btn-sm" data-uat="1">ผ่าน</button><button type="button" class="btn btn-decline btn-sm" data-uat="0">ไม่ผ่าน</button></div></div>`).join("")}</div>`;
    },
  };
  async function load() {
    el.innerHTML = `${CSS}<div class="ds-tabs" role="tablist">${TABS.map(([k, th]) => `<button type="button" role="tab" class="btn btn-sm ${tab === k ? "btn-primary" : "btn-ghost"}" data-ds="${k}" aria-selected="${tab === k}">${th}</button>`).join("")}</div><div id="dsBox"><div class="loading-line">กำลังโหลด…</div></div>`;
    try { await VIEW[tab](); } catch (e) { box().innerHTML = `<div class="empty-state">${esc(msg(e))}</div>`; }
  }
  const act = async (fn, done) => { try { await fn(); toast(done); await load(); } catch (e) { toast(msg(e), true); } };
  el.addEventListener("click", (e) => {
    const t = e.target; const v = (id) => document.getElementById(id).value;
    if (t.dataset.dl) {
      const it = t.closest("[data-del]"); const U = `/admin/account-deletions/${it.dataset.del}`; const on = (k) => Boolean((it.querySelector(`[data-k="${k}"]`) || {}).checked);
      if (t.dataset.dl === "hold") { act(() => API.post(`${U}/hold`, { note: it.querySelector("input[type=text]").value.trim() }), "ส่งข้อความแล้ว เจ้าของบัญชีเห็นในหน้าลบบัญชี"); return; }
      if (!window.confirm(`ลบบัญชี ${it.querySelector("b").textContent}\n\nลบชื่อ เบอร์ และช่องทางเข้าสู่ระบบถาวร กู้คืนไม่ได้\nดำเนินการต่อ?`)) return; // eslint-disable-line no-alert
      act(() => API.post(`${U}/erase`, { confirm: true, checked: on("checked"), keep_name: on("keep") }), "ลบบัญชีแล้ว"); return;
    }
    if (t.dataset.ds) { tab = t.dataset.ds; load(); } else if (t.dataset.ret) {
      const it = t.closest("[data-key]"); const keep = Number(it.querySelector("[data-days]").value); const sw = it.querySelector('[data-ret="toggle"]'); const on = sw.dataset.on === "1"; const next = t.dataset.ret === "toggle" ? !on : on;
      if (next && !window.confirm(`${sw.dataset.title}\n\nระบบจะลบบันทึกที่เก่ากว่า ${keep} วันโดยอัตโนมัติวันละครั้ง ลบแล้วกู้คืนไม่ได้\nดำเนินการต่อ?`)) return; // eslint-disable-line no-alert
      act(() => API.put(`/admin/retention/${it.dataset.key}`, { keep_days: keep, enabled: next }), next ? "บันทึกแล้ว การลบอัตโนมัติเปิดอยู่" : "บันทึกแล้ว การลบอัตโนมัติปิดอยู่");
    } else if (t.id === "rdSave") act(() => API.post("/admin/restore-drills", { drilled_on: v("rdOn"), restored_to: v("rdTo"), minutes: Number(v("rdMin")), passed: v("rdPass") === "1", note: v("rdNote") }), "บันทึกผลแล้ว");
    else if (t.dataset.uat) { const it = t.closest("[data-no]"); const note = it.querySelector("input").value.trim(); if (note.length < 3) { toast("กรอกผลที่เห็นก่อน", true); it.querySelector("input").focus(); return; } act(() => API.post(`/admin/acceptance/${it.dataset.no}`, { passed: t.dataset.uat === "1", note }), "บันทึกผลตรวจแล้ว"); }
  });
  el.addEventListener("change", (e) => { if (e.target.id === "dsDays") { days = Number(e.target.value); load(); } });
  document.querySelectorAll('[data-page="data-security"]').forEach((b) => b.addEventListener("click", load));
  window.AgroLinkDataSecurityBadge = async () => { try { setBadge((await API.get("/admin/data-exports")).pending); } catch (e) { setBadge(0); } };
}());
