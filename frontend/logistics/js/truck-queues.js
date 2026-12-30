// ระบบขนส่งรวม ช่วง 2 — ผู้ขนส่ง: รถของฉันในคิว (เปิด/ปิดรับงานแยกคิว) · หาคิวและสมัคร · คิวที่ฉันดูแล (backend/src/routes/truckQueue.js)
// โหลดหลัง js/dashboard.js (ใช้ AgroLinkLogisticsAPI, toast) ../js/fleet-ui.js และ ../js/truck-queue-ui.js
(function truckQueues() {
  const el = document.getElementById("truckQueues");
  if (!el) return;
  const Q = window.AgroLinkTruckQueue; const F = window.AgroLinkFleet; const API = AgroLinkLogisticsAPI; const { esc, num, L } = Q;
  let tab = "mine"; let seq = 0; let filter = { province: "", q: "" }; let FOUND = []; let FLEET = []; let MINE = []; let openId = null; let pausing = null;
  const readOnly = () => (window.LOGISTICS_STAFF_ROLE || "") === "logistics.viewer";
  const tabs = () => `<div class="action-row" style="margin-bottom:12px; flex-wrap:wrap;">${[["mine", "รถของฉันในคิว"], ["find", "หาคิวและสมัคร"]].map(([k, l]) => `<button type="button" class="btn ${tab === k ? "btn-primary" : "btn-ghost"} btn-sm" data-qt="${k}">${l}</button>`).join("")}</div>`;
  async function load() {
    const my = ++seq;
    try {
      const m = await API.get("/logistics/queues/mine"); FLEET = m.vehicles; MINE = m.members;
      if (tab === "find") FOUND = (await API.get(`/logistics/queues?${new URLSearchParams(filter)}`)).queues;
      if (my === seq) render();
    } catch (e) { if (my === seq) el.innerHTML = `<div class="empty-state">โหลดไม่สำเร็จ: ${esc(Q.errText(e))}</div>`; }
  }
  const render = () => { el.innerHTML = tabs() + (tab === "mine" ? mine() : find()); };

  // ---------------------------------------------------------------- รถของฉัน × คิว
  const pauseForm = (key, all) => `<form data-q-pause="${key}" ${all ? 'data-all="1"' : ""} class="action-row" style="flex-wrap:wrap; background:var(--gray-100); padding:8px; border-radius:8px;">
      <label style="font-size:13px;">ปิดรับถึง <select name="until" style="width:auto;"><option value="">จนกว่าจะเปิดเอง</option><option value="2">2 ชั่วโมง</option><option value="6">6 ชั่วโมง</option><option value="tomorrow">พรุ่งนี้ 05:00 น.</option><option value="custom">กำหนดเวลา</option></select></label>
      <input type="datetime-local" name="custom" aria-label="เปิดอีกครั้งเมื่อ" style="width:auto; display:none;"><input name="reason" aria-label="เหตุผล" maxlength="200" placeholder="เหตุผล (ไม่บังคับ)" style="max-width:220px;">
      <button class="btn btn-decline btn-sm">ยืนยันปิดรับงาน</button><button type="button" class="btn btn-ghost btn-sm" data-q-cancel>ยกเลิก</button></form>`;
  function row(m) {
    const live = m.state === "active" || m.state === "unavailable";
    return `<div style="border-top:1px solid var(--gray-300); padding:8px 0; margin-top:6px;"><div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;"><span><strong>${esc(m.queue_name)}</strong> <span class="muted">${esc(m.queue_no)} · ${esc(m.province)} · ${esc(m.owner_name)}</span></span>
        <span>${m.state === "active" ? `<span class="badge status-active">ลำดับที่ ${m.position}</span> ` : ""}${m.state === "active" && m.busy_now ? '<span class="badge status-pending">ติดงานอยู่</span> ' : ""}${Q.badge(L.state, m.state)}</span></div>
      <div class="detail-line muted">${esc(L.member[m.member_type])}${m.driver_name ? ` · คนขับ ${esc(m.driver_name)}` : ""}${m.effective_until ? ` · ถึง ${esc(m.effective_until)}` : ""}${m.queue_status !== "active" ? ` · คิวนี้พักอยู่${m.queue_note ? `: ${esc(m.queue_note)}` : ""}` : ""}${!m.accepting && live ? ` · ปิดรับ${m.paused_until ? `ถึง ${esc(Q.dt(m.paused_until))}` : "จนกว่าจะเปิด"}${m.pause_reason ? ` (${esc(m.pause_reason)})` : ""}` : ""}${m.decision_note ? ` · ${esc(m.decision_note)}` : ""}${m.queue_phone ? ` · ติดต่อคิว ${esc(m.queue_phone)}` : ""}</div>
      ${readOnly() ? "" : pausing === m.member_id ? pauseForm(m.member_id) : `<div class="action-row" style="flex-wrap:wrap;">${live ? (m.accepting ? `<button type="button" class="btn btn-ghost btn-sm" data-q-off="${m.member_id}">ปิดรับงานคิวนี้</button>` : `<button type="button" class="btn btn-approve btn-sm" data-q-on="${m.member_id}">เปิดรับงานคิวนี้</button>`) : ""}
        ${["pending", "active", "unavailable"].includes(m.state) && m.owner_can_be_allowed && !window.LOGISTICS_STAFF_ROLE ? `<label style="display:inline-flex; gap:6px; align-items:center; font-size:13px; font-weight:400;"><input type="checkbox" data-q-oaccept="${m.member_id}" ${m.owner_can_accept ? "checked" : ""} style="width:auto; margin:0;"> ให้เจ้าของคิวรับงานแทนได้</label>` : ""}${["pending", "active", "unavailable", "expired"].includes(m.state) ? `<button type="button" class="btn btn-ghost btn-sm" data-q-leave="${m.member_id}">${m.state === "pending" ? "ยกเลิกคำขอ" : "ออกจากคิว"}</button>` : ""}</div>`}</div>`;
  }
  function mine() {
    const active = FLEET.filter((v) => v.status === "active" || MINE.some((m) => m.carrier_vehicle_id === v.carrier_vehicle_id));
    if (!active.length) return '<div class="empty-state">ยังไม่มีรถ — เพิ่มที่เมนู “ทะเบียนรถบรรทุก/รถพ่วง” ก่อน</div>';
    return `<div style="display:grid; grid-template-columns:minmax(0,1fr); gap:12px;">${active.map((v) => {
      const ms = MINE.filter((m) => m.carrier_vehicle_id === v.carrier_vehicle_id); const on = ms.filter((m) => m.state === "active").length; const live = ms.filter((m) => ["active", "unavailable"].includes(m.state));
      return `<div class="item-card"><div class="row"><span class="title">🚛 ${esc(v.license_plate)} <span class="muted">${esc(L.cls[v.wheel_class] || "ไม่ระบุขนาด")}${v.capacity_ton ? ` · ${num(v.capacity_ton)} ตัน` : ""}</span></span><span class="badge ${on ? "status-approved" : "status-pending"}">${live.length ? `รับงาน ${on} จาก ${live.length} คิว` : "ไม่ได้อยู่ในคิว"}</span></div>
        ${ms.map(row).join("")}
        ${readOnly() ? "" : pausing === `v:${v.carrier_vehicle_id}` ? pauseForm(v.carrier_vehicle_id, true) : `<div class="action-row" style="flex-wrap:wrap;">${live.length > 1 ? `<button type="button" class="btn btn-ghost btn-sm" data-qv-off="${v.carrier_vehicle_id}">ปิดรับงานทุกคิว</button><button type="button" class="btn btn-ghost btn-sm" data-qv-on="${v.carrier_vehicle_id}">เปิดรับงานทุกคิว</button>` : ""}${v.status === "active" ? '<button type="button" class="btn btn-ghost btn-sm" data-qt="find">+ สมัครคิวเพิ่ม</button>' : '<span class="muted">รถปิดใช้งานอยู่</span>'}</div>`}</div>`;
    }).join("")}</div>`;
  }

  // ---------------------------------------------------------------- หาคิว
  function applyForm(q) {
    const used = MINE.filter((m) => m.queue_id === q.queue_id && !["rejected", "removed", "left"].includes(m.state)).map((m) => m.carrier_vehicle_id);
    const list = FLEET.filter((v) => v.status === "active");
    return `<form data-q-apply="${q.queue_id}" style="background:var(--gray-100); padding:10px; border-radius:8px; margin-top:8px;">
      ${q.rules ? `<div class="detail-line" style="white-space:pre-wrap;"><strong>กติกาของคิว:</strong> ${esc(q.rules)}</div>` : ""}<div class="detail-line"><strong>เลือกรถที่จะสมัคร</strong></div>
      ${list.map((v) => { const no = used.includes(v.carrier_vehicle_id) ? "อยู่ในคิวนี้แล้ว" : q.vehicle_classes.length && !q.vehicle_classes.includes(v.wheel_class) ? (v.wheel_class ? "คิวนี้ไม่รับขนาดนี้" : "ยังไม่ระบุขนาดรถ") : q.require_verified && v.review_status !== "verified" ? "ยังไม่ผ่านการตรวจเอกสาร" : "";
    return `<label style="display:flex; gap:6px; align-items:center; font-weight:400; padding:3px 0; ${no ? "opacity:.6;" : ""}"><input type="checkbox" name="v" value="${v.carrier_vehicle_id}" ${no ? "disabled" : ""} style="width:auto; margin:0;"> ${esc(v.license_plate)} · ${esc(L.cls[v.wheel_class] || "ไม่ระบุขนาด")}${no ? ` <span class="muted">(${no})</span>` : ""}</label>`; }).join("") || '<div class="muted">ยังไม่มีรถที่ใช้งานอยู่</div>'}
      <div class="action-row" style="flex-wrap:wrap;"><input name="phone" aria-label="เบอร์ติดต่อ" maxlength="20" placeholder="เบอร์ให้เจ้าของคิวติดต่อ" style="max-width:200px;"><input name="note" aria-label="ข้อความ" maxlength="300" placeholder="ข้อความถึงเจ้าของคิว (ไม่บังคับ)" style="max-width:280px;">
        <button class="btn btn-primary btn-sm">ส่งใบสมัคร</button><button type="button" class="btn btn-ghost btn-sm" data-q-close>ปิด</button></div>
      <div class="detail-line muted">เจ้าของคิวเห็นทะเบียน ขนาดรถ ชื่อบริษัท เบอร์ที่กรอก และสถานะว่าง/ไม่ว่าง — ไม่เห็นรายละเอียดงานของท่าน</div></form>`;
  }
  function find() {
    return `<form id="qFind" class="action-row" style="flex-wrap:wrap; margin-bottom:12px;"><select name="province" aria-label="จังหวัด" style="max-width:200px;"><option value="">ทุกจังหวัด</option>${TH_PROVINCES.map((p) => p[1]).sort((a, b) => a.localeCompare(b, "th")).map((p) => `<option${filter.province === p ? " selected" : ""}>${esc(p)}</option>`).join("")}</select>
        <input name="q" aria-label="ค้นหาคิว" value="${esc(filter.q)}" placeholder="ชื่อคิว จุดจอด เจ้าของคิว" style="max-width:240px;"><button class="btn btn-primary btn-sm">ค้นหา</button></form>
      ${FOUND.length ? `<div style="display:grid; grid-template-columns:minmax(0,1fr); gap:12px;">${FOUND.map((q) => `<div class="item-card"><div class="row"><span class="title">${esc(q.name)} <span class="muted">${esc(q.queue_no)}</span></span>${q.mine ? `<span class="badge status-active">รถของท่าน ${q.mine} คัน</span>` : ""}</div>
        <div class="detail-line">ดูแลโดย ${esc(q.owner_name)}${q.priority_level === "contract" ? ' · <span class="badge status-active">คิวตามสัญญา</span>' : ""}</div>${Q.queueInfo(q)}
        <div class="detail-line">รถในคิว ${num(q.members)}${q.member_limit ? ` / ${num(q.member_limit)}` : ""} คัน · พร้อมรับงาน ${num(q.ready)} คัน${q.require_verified ? " · รับเฉพาะรถที่ตรวจเอกสารแล้ว" : ""}</div>
        ${readOnly() ? "" : openId === q.queue_id ? applyForm(q) : `<div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-q-open="${q.queue_id}">สมัครเข้าคิว</button></div>`}</div>`).join("")}</div>` : '<div class="empty-state">ยังไม่มีคิวที่เปิดรับตามเงื่อนไข</div>'}`;
  }

  const run = async (b, fn, ok) => { if (b) b.disabled = true; try { const r = await fn(); toast(typeof ok === "function" ? ok(r) : ok); pausing = null; await load(); } catch (e) { toast(Q.errText(e), true); if (b) b.disabled = false; } };
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return undefined; const d = b.dataset;
    if (d.qt) { tab = d.qt; pausing = null; return load(); }
    if (d.qOpen) { openId = d.qOpen; return render(); }
    if (d.qClose !== undefined) { openId = null; return render(); }
    if (d.qCancel !== undefined) { pausing = null; return render(); }
    if (d.qOff) { pausing = d.qOff; return render(); }
    if (d.qvOff) { pausing = `v:${d.qvOff}`; return render(); }
    if (d.qOn) return run(b, () => API.post(`/logistics/queues/members/${d.qOn}/availability`, { accepting: true }), "เปิดรับงานแล้ว — ต่อท้ายแถวของคิว");
    if (d.qvOn) return run(b, () => API.post(`/logistics/queues/vehicles/${d.qvOn}/availability`, { accepting: true }), (r) => `เปิดรับงานแล้ว ${r.updated} คิว`);
    if (d.qLeave) return window.confirm("ออกจากคิวนี้? ต้องสมัครใหม่หากต้องการกลับเข้าคิว") ? run(b, () => API.post(`/logistics/queues/members/${d.qLeave}/leave`, {}), "ออกจากคิวแล้ว") : undefined;
    return undefined;
  });
  el.addEventListener("change", (e) => {
    const c = e.target; if (!c.dataset.qOaccept) return;
    if (c.checked && !window.confirm("ให้เจ้าของคิวกดรับงานแทนบริษัทท่านได้? เจ้าของคิวจะเห็นค่าขนส่งของงานที่เสนอถึงรถคันนี้ และงานที่รับถือเป็นงานของท่าน — ปิดได้ทุกเมื่อ")) { c.checked = false; return; }
    run(null, () => API.post(`/logistics/queues/members/${c.dataset.qOaccept}/owner-accept`, { allowed: c.checked }), c.checked ? "เจ้าของคิวรับงานแทนได้แล้ว" : "ปิดการรับงานแทนแล้ว");
  });
  el.addEventListener("change", (e) => { if (e.target.name === "until") e.target.form.elements.custom.style.display = e.target.value === "custom" ? "" : "none"; });
  el.addEventListener("submit", (e) => {
    e.preventDefault(); const f = new FormData(e.target); const d = e.target.dataset;
    if (e.target.id === "qFind") { filter = { province: f.get("province"), q: f.get("q").trim() }; load(); return; }
    if (d.qPause) {
      const u = f.get("until"); const tomorrow = new Date(new Date(`${F.toInput(new Date()).slice(0, 10)}T05:00:00+07:00`).getTime() + 864e5);
      if (u === "custom" && !f.get("custom")) { toast("กรอกเวลาที่จะเปิดอีกครั้ง", true); return; }
      const until = !u ? null : u === "custom" ? F.fromInput(f.get("custom")) : u === "tomorrow" ? tomorrow.toISOString() : new Date(Date.now() + Number(u) * 3600e3).toISOString();
      run(e.submitter, () => API.post(`/logistics/queues/${d.all ? "vehicles" : "members"}/${d.qPause}/availability`, { accepting: false, until, reason: f.get("reason") }), (r) => (d.all ? `ปิดรับงานแล้ว ${r.updated} คิว` : "ปิดรับงานคิวนี้แล้ว — คิวอื่นไม่เปลี่ยน"));
    }
    if (d.qApply) {
      run(e.submitter, async () => {
        const r = await API.post(`/logistics/queues/${d.qApply}/apply`, { vehicle_ids: f.getAll("v"), contact_phone: f.get("phone"), note: f.get("note") });
        const bad = r.results.filter((x) => !x.ok);
        if (!r.applied) throw new Error(bad.map((x) => `${x.license_plate || ""} ${Q.codeText(x.error)}`).join(" · "));
        openId = null; return { r, bad };
      }, ({ r, bad }) => `${r.results.some((x) => x.status === "active") ? "เพิ่มเข้าคิวแล้ว" : "ส่งใบสมัครแล้ว"} ${r.applied} คัน${bad.length ? ` · ไม่สำเร็จ ${bad.map((x) => `${x.license_plate || ""} (${Q.codeText(x.error)})`).join(", ")}` : ""}`);
    }
  });
  document.querySelectorAll('[data-page="truck-queues"]').forEach((b) => b.addEventListener("click", load));

  // คิวที่ฉันดูแล
  const own = document.getElementById("queueOwner"); let mounted = null;
  document.querySelectorAll('[data-page="queue-owner"]').forEach((b) => b.addEventListener("click", () => {
    if (!mounted) mounted = Q.mountOwner(own, { api: API, base: "/queue-owner", toast, readOnly: readOnly() });
    const id = window.AgroLinkQueueOpen; window.AgroLinkQueueOpen = null; if (id) mounted.open(id); else mounted.home();   // เปิดจากหน้าคิววันนี้
  }));

  // คำขอราคาขนส่งจากผู้ซื้อ (จัดซื้ออัจฉริยะ ช่วง 2)
  const fa = document.getElementById("freightAsks"); let asks = null; const badge = (n) => { const b = document.getElementById("freightAskBadge"); b.textContent = n; b.style.display = n ? "" : "none"; };
  document.querySelectorAll('[data-page="freight-asks"]').forEach((b) => b.addEventListener("click", () => {
    if (!asks) asks = window.AgroLinkFreightAsk.mount(fa, { api: API, base: "/queue-owner/freight-asks", toast, readOnly: () => Boolean(window.LOGISTICS_STAFF_ROLE) && !["logistics.dispatcher", "logistics.queue"].includes(window.LOGISTICS_STAFF_ROLE), noTariff: () => Boolean(window.LOGISTICS_STAFF_ROLE), badge });
    const id = window.AgroLinkFreightAskOpen; window.AgroLinkFreightAskOpen = null; asks.load(id);
  }));
  document.addEventListener("logistics-staff", () => { if (asks) asks.load(); });   // รู้บทบาทพนักงานแล้ว (team.js)
  API.get("/queue-owner/freight-asks/todo").then((x) => badge(x.todo)).catch(() => {});
}());
