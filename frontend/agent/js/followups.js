// แท็บ "สมาชิกใหม่" ของพอร์ทัลพันธมิตรจังหวัด (backend /agent/followups · grant_national_member_m3.sql) · รายการใช้ ../../js/followup-queue.js
// โหลดก่อน js/dashboard.js — ใช้ content, province, me, toast, esc ตอนเรียก
async function followupBadge() {
  const b = document.getElementById("followupCount");
  try {
    const s = await AgroLinkAgentAPI.get("/agent/followups/summary"); const n = s.new + s.due;
    b.textContent = n > 99 ? "99+" : n; b.style.display = n ? "" : "none"; b.title = `ยังไม่ติดต่อ ${s.new} · นัดถึงกำหนด ${s.due}`;
  } catch (e) { b.style.display = "none"; }
}
let fqInvite = null; // มาจากปุ่ม "ดูรายชื่อ" ของลิงก์แนะนำ (เมนูลิงก์ชวนสมัคร)
async function followups() {
  const owner = me.me.kind === "owner"; let mail = null;
  if (owner) { try { mail = (await AgroLinkAgentAPI.get("/organization/notify-email")).notify_email || ""; } catch (e) { mail = null; } }
  content.innerHTML = `<div class="muted" style="font-size:13px; margin-bottom:10px;">สมาชิกที่สมัครใหม่ในจังหวัด แสดงเฉพาะผู้ที่ยินยอมให้ CEO จังหวัดติดต่อ</div><div id="fqBox"></div>
    ${mail === null ? "" : `<details class="panel" style="margin-top:14px;" ${mail ? "" : "open"}><summary>อีเมลแจ้งสมาชิกใหม่${mail ? `: ${esc(mail)}` : " (ยังไม่ได้ตั้ง)"}</summary>
      <div class="field" style="max-width:380px; margin-top:10px;"><label for="fqMail">อีเมล</label><input id="fqMail" type="email" maxlength="254" value="${esc(mail)}"></div>
      <div class="detail-line muted">แจ้งจำนวนสมาชิกใหม่ ไม่เกินชั่วโมงละฉบับ อีเมลนี้ใช้รับแจ้งเตือนอื่นของบัญชีด้วย เว้นว่างถ้าไม่ต้องการรับ</div>
      <button type="button" class="btn btn-primary btn-sm" id="fqMailSave">บันทึกอีเมล</button></details>`}`;
  if (mail !== null) document.getElementById("fqMailSave").addEventListener("click", async () => {
    try { await AgroLinkAgentAPI.put("/organization/notify-email", { notify_email: document.getElementById("fqMail").value.trim() }); toast("บันทึกอีเมลแล้ว"); } catch (e) { toast(e.message === "invalid_email" ? "รูปแบบอีเมลไม่ถูกต้อง" : AgroLinkFollowups.errText(e), true); }
  });
  // ช่วง 8: ขอไฟล์รายชื่อ (เจ้าของและผู้จัดการ) — ส่วนกลางอนุมัติก่อนดาวน์โหลด
  if (me.me.perms.includes("export")) {
    const dx = document.createElement("details"); dx.className = "panel"; dx.style.marginTop = "14px"; dx.innerHTML = '<summary>ขอไฟล์รายชื่อสมาชิก (Excel)</summary><div id="dxBox" style="margin-top:10px;"></div>'; content.appendChild(dx);
    dx.addEventListener("toggle", () => { if (dx.open && !dx.dataset.on) { dx.dataset.on = "1"; AgroLinkExports.mount(document.getElementById("dxBox"), { api: AgroLinkAgentAPI, base: "/agent/data-exports", hq: false, toast, regions: me.territories.filter((t) => ["pilot", "active"].includes(t.status)).map((t) => ({ iso: t.iso_code, name: t.province_name_th })) }); } });
  }
  await AgroLinkFollowups.create({ el: document.getElementById("fqBox"), api: AgroLinkAgentAPI, base: "/agent/followups", params: () => ({ province }), hq: false, toast, onCount: followupBadge, invite: fqInvite }).load();
}

// แท็บ "อบรมสมาชิก" (backend /agent/trainings · grant_national_member_m4.sql) · หน้าจอใช้ ../../js/training-admin.js
async function trainings() {
  content.innerHTML = '<div class="muted" style="font-size:13px; margin-bottom:10px;">การอบรมช่วยให้สมาชิกเริ่มใช้งานได้เร็วขึ้น ไม่บังคับ สมาชิกที่ใช้งานเองได้เปิดบริการและซื้อขายได้ทันที</div><div id="trBox"><div class="loading-line">กำลังโหลด…</div></div>';
  const at = province;
  await AgroLinkTraining.create({ el: document.getElementById("trBox"), api: AgroLinkAgentAPI, base: "/agent/trainings", province: () => at, hq: false, toast }).load();
}
