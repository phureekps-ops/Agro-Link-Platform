/**
 * จัดรอบอบรมสมาชิก — ใช้ร่วมกันในพอร์ทัลพันธมิตรจังหวัด (backend /agent/trainings) และผู้ดูแลระบบ (/admin/trainings) · grant_national_member_m4.sql
 * AgroLinkTraining.create({ el, api, base, province: () => รหัสจังหวัด, hq, toast }) → { load }
 */
window.AgroLinkTraining = (function () {
  const esc = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v) => Number(v || 0).toLocaleString("th-TH");
  const dt = (v) => new Date(v).toLocaleString("th-TH", { weekday: "short", day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" });
  const hm = (v) => new Date(v).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" });
  const ymd = (v) => new Date(v).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
  const span = (t) => (ymd(t.starts_at) === ymd(t.ends_at) ? `${dt(t.starts_at)}–${hm(t.ends_at)}` : `${dt(t.starts_at)} ถึง ${dt(t.ends_at)}`);
  const local = (v) => (v ? new Date(new Date(v).getTime() + 7 * 36e5).toISOString().slice(0, 16) : ""); const iso = (v) => (v ? new Date(`${v}:00+07:00`).toISOString() : null);
  const ST = { upcoming: ["เปิดรับลงทะเบียน", "status-approved"], running: ["กำลังอบรม", "sev-info"], past: ["จบแล้ว", "status-pending"], cancelled: ["ยกเลิก", "status-declined"] };
  const FIELD = { title: "ชื่อรอบอบรม", detail: "รายละเอียด", topics: "หัวข้อ (เลือกอย่างน้อย 1)", mode: "รูปแบบ", venue: "สถานที่", online_url: "ลิงก์ห้องประชุม (ขึ้นต้น https://)", trainer: "วิทยากร", starts_at: "เวลาเริ่ม", ends_at: "เวลาจบ (หลังเวลาเริ่ม และยังไม่ผ่านไป)", capacity: "จำนวนที่นั่ง (1–5,000)", reason: "เหตุผลที่ยกเลิก", member_code: "เลขสมาชิก (AGL-xxxx-xxxx-x)", note: "บันทึก", region: "จังหวัด", province: "จังหวัด" };
  const ERR = {
    membership_not_ready: "ระบบอบรมยังไม่พร้อมใช้ ต้องรัน grant_national_member_m4.sql ก่อน", training_not_found: "ไม่พบรอบอบรมนี้", training_cancelled: "รอบนี้ยกเลิกแล้ว", training_ended: "การอบรมรอบนี้จบแล้ว", training_started: "มีผู้เช็กชื่อแล้ว ยกเลิกหรือเปลี่ยนเวลาเริ่มไม่ได้", training_not_started: "เช็กชื่อได้ตั้งแต่ 2 ชั่วโมงก่อนเริ่ม",
    training_full: "ที่นั่งเต็มแล้ว เพิ่มจำนวนที่นั่งก่อน", capacity_below_registered: "จำนวนที่นั่งน้อยกว่าผู้ที่ลงทะเบียนแล้ว", not_organizer: "แก้ได้เฉพาะผู้จัดรอบนี้", member_must_join_self: "เพิ่มแทนได้เฉพาะสมาชิกใหม่ในคิวของท่าน รายอื่นให้สมาชิกลงทะเบียนเองจากลิงก์หรือ QR", not_attended: "เช็กชื่อก่อนบันทึกผล", already_attended: "เช็กชื่อแล้ว เอาออกจากรายชื่อไม่ได้", entry_not_found: "ไม่พบชื่อนี้ในรายชื่อแล้ว", province_not_assigned: "จังหวัดนี้ไม่อยู่ในเขตของท่าน", agent_permission_denied: "บทบาทของท่านใช้ส่วนนี้ไม่ได้",
  };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `กรุณาตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error || e.message] || e.message || "ไม่สำเร็จ"; };
  const opts = (list, cur) => list.map(([v, t]) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(t)}</option>`).join("");
  const IN = "padding:9px 12px; border:1px solid var(--gray-300, #d1d5db); border-radius:10px; background:#fff; font:inherit; font-size:14px;";
  const btn = (t, a, c = "btn-ghost") => `<button type="button" class="btn ${c} btn-sm" ${a}>${t}</button>`;

  function create({ el, api, base, province, hq, toast }) {
    el.style.fontSize = "14px";
    let when = "upcoming"; let page = 1; let mine = false; let d = null; let cur = null; let seq = 0; let find = "";
    const provs = typeof TH_PROVINCES !== "undefined" ? TH_PROVINCES : []; const districts = typeof TH_DISTRICTS !== "undefined" ? TH_DISTRICTS : []; const districtTh = (k) => { const x = districts.find((r) => r[0] === k); return x ? x[1] : ""; };
    const place = (t) => [t.mode === "online" ? "ออนไลน์" : t.venue, hq ? t.province || "ทั่วประเทศ" : ""].filter(Boolean).join(" · ");
    const show = async (fn) => { const my = seq += 1; try { const h = await fn(); if (my === seq) el.innerHTML = h; } catch (e) { if (my === seq) el.innerHTML = `<div class="empty-state">${esc(errText(e))}</div>${cur ? `<div class="action-row">${btn("กลับไปรายการ", "data-tr-back")}</div>` : ""}`; } };

    async function listHtml() {
      const p = new URLSearchParams({ when, page }); if (!hq) p.set("province", province()); if (hq && mine) p.set("mine", "1"); d = await api.get(`${base}?${p}`);
      let need = ""; if (!hq) { const n = await api.get(`${base}/demand?province=${province()}`); const top = (l) => l.slice(0, 5).map((x) => `${esc(x.th)} ${num(x.n)}`).join(" · ") || "ยังไม่มีข้อมูล";
        need = `<div class="panel" style="margin-bottom:12px;"><strong>สมาชิกใหม่ในจังหวัด ${num(n.members)} ราย</strong><div class="detail-line">อยากอบรมหรือต้องช่วยเพิ่ม <strong>${num(n.wants_training)}</strong> ราย · ยังไม่เปิดบริการ ${num(n.not_activated)} ราย</div><div class="detail-line">สนใจมากที่สุด: ${top(n.interests)}</div><div class="detail-line">ธุรกิจมากที่สุด: ${top(n.businesses)}</div></div>`; }
      const pages = Math.max(1, Math.ceil(d.total / d.page_size));
      return `${need}<div class="action-row" style="flex-wrap:wrap; margin-bottom:12px;">${btn("กำลังจะถึง", `data-tr-when="upcoming" aria-pressed="${when === "upcoming"}"`, when === "upcoming" ? "btn-primary" : "btn-ghost")}${btn("ผ่านมาแล้ว", `data-tr-when="past" aria-pressed="${when === "past"}"`, when === "past" ? "btn-primary" : "btn-ghost")}
          ${hq ? `<label style="display:inline-flex; gap:6px; align-items:center; font-size:14px;"><input type="checkbox" data-tr-mine ${mine ? "checked" : ""}> เฉพาะรอบของส่วนกลาง</label>` : ""}${d.can_manage ? btn("+ สร้างรอบอบรม", "data-tr-new", "btn-primary") : ""}</div>
        <div style="display:grid; gap:10px;">${d.trainings.map((t) => `<div class="item-card"><div class="row"><span class="title">${esc(t.title)}</span><span class="badge ${ST[t.status][1]}">${ST[t.status][0]}</span></div>
          <div class="detail-line">${span(t)} · ${esc(place(t))}</div>${hq ? `<div class="detail-line muted">จัดโดย ${esc(t.organizer)}</div>` : ""}<div class="detail-line muted">${esc(t.topics.map((x) => x.th).join(", "))}</div>
          <div class="detail-line">ลงทะเบียน <strong>${num(t.registered)}</strong>${t.capacity ? ` / ${num(t.capacity)}` : ""} · เข้าอบรม ${num(t.attended)}${t.attended ? ` · ผ่าน ${num(t.passed)} · ต้องช่วยเพิ่ม ${num(t.needs_help)}` : ""}${t.cancel_reason ? ` · เหตุผล: ${esc(t.cancel_reason)}` : ""}</div>
          <div class="action-row">${btn("รายชื่อและเช็กชื่อ", `data-tr-open="${t.training_id}"`)}</div></div>`).join("") || `<div class="empty-state">${when === "past" ? "ยังไม่มีรอบที่ผ่านมา" : "ยังไม่มีรอบอบรมที่กำลังจะถึง"}</div>`}</div>
        ${pages > 1 ? `<div class="action-row" style="align-items:center;">${btn("ก่อนหน้า", `data-tr-page="${page - 1}" ${page <= 1 ? "disabled" : ""}`)}<span>หน้า ${num(page)} / ${num(pages)}</span>${btn("ถัดไป", `data-tr-page="${page + 1}" ${page >= pages ? "disabled" : ""}`)}</div>` : ""}`;
    }
    function formHtml(t) {
      const v = t || { topics: [{ code: "BASIC" }], mode: "onsite" }; const has = new Set(v.topics.map((x) => x.code)); const on = v.mode === "online";
      const f = (k, label, extra = "", val = v[k]) => `<div class="field"><label for="tr_${k}">${label}</label><input id="tr_${k}" data-t="${k}" value="${esc(val)}" ${extra}></div>`;
      return `<div class="panel" data-tr-form="${t ? t.training_id : ""}"><div class="section-title" style="font-size:16px; margin-top:0;">${t ? "แก้รอบอบรม" : "สร้างรอบอบรม"}</div><div class="form-grid">
        <div class="field full"><label for="tr_title">ชื่อรอบอบรม</label><input id="tr_title" data-t="title" maxlength="150" value="${esc(v.title)}" placeholder="เช่น เริ่มขายสินค้าในตลาด AgroLink"></div>
        <fieldset class="field full" style="border:0; padding:0; margin:0;"><legend style="font-weight:600; font-size:14px; padding:0;">หัวข้อ</legend><div style="display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,230px),1fr)); gap:4px;">${d.topics.map((x) => `<label style="display:flex; gap:8px; align-items:center; font-weight:400; margin:0;"><input type="checkbox" data-topic="${x.code}" style="width:auto;" ${has.has(x.code) ? "checked" : ""}>${esc(x.th)}</label>`).join("")}</div></fieldset>
        ${f("starts_at", "เริ่ม", 'type="datetime-local"', local(v.starts_at))}${f("ends_at", "จบ", 'type="datetime-local"', local(v.ends_at))}
        <div class="field"><label for="tr_mode">รูปแบบ</label><select id="tr_mode" data-t="mode">${opts([["onsite", "อบรมที่สถานที่"], ["online", "ออนไลน์"]], v.mode)}</select></div>
        <div class="field" data-for="onsite" ${on ? "hidden" : ""}><label for="tr_venue">สถานที่</label><input id="tr_venue" data-t="venue" maxlength="300" value="${esc(v.venue)}"></div><div class="field" data-for="online" ${on ? "" : "hidden"}><label for="tr_online_url">ลิงก์ห้องประชุม (เห็นเฉพาะผู้ลงทะเบียน)</label><input id="tr_online_url" data-t="online_url" maxlength="500" value="${esc(v.online_url)}" placeholder="https://meet.google.com/xxx-xxxx-xxx">${hq ? '<small>รอบส่วนกลางที่ไม่ระบุจังหวัดและใส่ลิงก์ Google Meet จะประกาศใน <a href="/training-room.html" target="_blank" rel="noopener">ห้องอบรม</a> สาธารณะ ผู้ลงทะเบียนเปิดลิงก์ได้ก่อนเริ่ม 15 นาที</small>' : ''}</div>
        ${f("trainer", "วิทยากร (ไม่บังคับ)", 'maxlength="120"')}${f("capacity", "จำนวนที่นั่ง (เว้นว่าง = ไม่จำกัด)", 'inputmode="numeric" maxlength="4"')}
        ${hq && !t ? `<div class="field"><label for="tr_region">จังหวัด</label><select id="tr_region" data-t="region">${opts([["", "ทั่วประเทศ"], ...provs.map((p) => [p[0], p[1]])], "")}</select></div>` : ""}
        <div class="field full"><label for="tr_detail">รายละเอียด (ไม่บังคับ)</label><textarea id="tr_detail" data-t="detail" rows="2" maxlength="1000">${esc(v.detail)}</textarea></div></div>
        <div class="action-row">${btn("บันทึก", "data-tr-save", "btn-primary")}${btn("ยกเลิก", t ? `data-tr-open="${t.training_id}"` : "data-tr-back")}</div></div>`;
    }
    const RESULT = [["", "ยังไม่ประเมิน"], ["passed", "ใช้งานได้แล้ว"], ["needs_help", "ต้องช่วยเพิ่ม"]];
    function entry(e) {
      const m = cur.can_manage && cur.training.status !== "cancelled";
      return `<div class="item-card" data-tr-entry="${e.member_id}"><div class="row"><span class="title">${esc(e.name)}</span><span class="badge ${e.attended_at ? "status-approved" : "status-pending"}">${e.attended_at ? `มาแล้ว ${hm(e.attended_at)}` : "ยังไม่เช็กชื่อ"}</span></div>
        <div class="detail-line muted">${esc([e.member_code, e.province, districtTh(e.district_code), e.businesses.join(", "), e.source === "checkin" ? "มาหน้างานโดยไม่ได้ลงทะเบียน" : e.source === "staff" ? "พนักงานเพิ่มให้" : ""].filter(Boolean).join(" · "))}</div>
        ${e.result ? `<div class="detail-line">ผล: ${esc(RESULT.find((x) => x[0] === e.result)[1])}${e.result_note ? ` · ${esc(e.result_note)}` : ""}</div>` : ""}
        ${m ? `<div class="action-row" style="flex-wrap:wrap;">${e.attended_at ? `<select data-tr-result aria-label="ผลอบรมของ ${esc(e.name)}" style="${IN} width:auto;">${opts(RESULT, e.result || "")}</select><input data-tr-note aria-label="บันทึกผลของ ${esc(e.name)}" maxlength="500" placeholder="บันทึก (ไม่บังคับ)" value="${esc(e.result_note)}" style="${IN} flex:1 1 180px; min-width:0;">${btn("บันทึกผล", "data-tr-setresult")}${btn("ยกเลิกเช็กชื่อ", "data-tr-unattend")}` : `${btn("เช็กชื่อ", "data-tr-attend", "btn-primary")}${btn("เอาออก", "data-tr-remove")}`}</div>` : ""}</div>`;
    }
    const entries = () => { const k = find.toLowerCase(); const l = cur.entries.filter((e) => !k || `${e.name} ${e.member_code}`.toLowerCase().includes(k)); return l.map(entry).join("") || `<div class="empty-state">${cur.entries.length ? "ไม่พบชื่อที่ค้นหา" : "ยังไม่มีผู้ลงทะเบียน"}</div>`; };
    const qr = (title, x, note) => `<div style="flex:1 1 240px; min-width:0;"><strong>${title}</strong><div class="ag-qr" data-qrbox style="width:170px; margin:8px 0;">${x.svg}</div><div class="detail-line muted">${note}</div><div class="action-row">${btn("คัดลอกลิงก์", `data-tr-copy="${esc(x.url)}"`)}${btn("เปิดเต็มจอ", `data-tr-full="${title}"`)}</div></div>`;
    function detailHtml() {
      const t = cur.training; const live = t.status !== "cancelled"; const edit = cur.can_manage && live && t.status !== "past";
      return `<div class="action-row" style="margin-bottom:12px;">${btn("← กลับไปรายการ", "data-tr-back")}</div>
        <div class="panel"><div class="row" style="display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap;"><strong style="font-size:17px;">${esc(t.title)}</strong><span class="badge ${ST[t.status][1]}">${ST[t.status][0]}</span></div>
          <div class="detail-line">${span(t)} · ${esc(place(t))}${t.trainer ? ` · วิทยากร ${esc(t.trainer)}` : ""}</div><div class="detail-line muted">${esc(t.topics.map((x) => x.th).join(", "))}${hq ? ` · จัดโดย ${esc(t.organizer)}` : ""}</div>${t.detail ? `<div class="detail-line">${esc(t.detail)}</div>` : ""}${t.online_url ? `<div class="detail-line">ห้องประชุม: <a href="${esc(t.online_url)}" target="_blank" rel="noopener" style="overflow-wrap:anywhere;">${esc(t.online_url)}</a></div>` : ""}${t.cancel_reason ? `<div class="detail-line">เหตุผลที่ยกเลิก: ${esc(t.cancel_reason)}</div>` : ""}
          <div class="detail-line">ลงทะเบียน <strong>${num(t.registered)}</strong>${t.capacity ? ` / ${num(t.capacity)}` : ""} · เข้าอบรม <strong>${num(t.attended)}</strong> · ใช้งานได้แล้ว ${num(t.passed)} · ต้องช่วยเพิ่ม ${num(t.needs_help)}</div>
          ${edit ? `<div class="action-row">${btn("แก้ไข", "data-tr-edit")}${t.attended ? "" : `<details><summary>ยกเลิกรอบนี้</summary><div class="action-row" style="flex-wrap:wrap;"><input data-tr-why style="${IN} flex:1 1 220px; min-width:0;" maxlength="300" aria-label="เหตุผลที่ยกเลิก" placeholder="เหตุผล สมาชิกที่ลงทะเบียนจะเห็น">${btn("ยืนยันยกเลิกรอบ", "data-tr-cancel", "btn-decline")}</div></details>`}</div>` : ""}</div>
        ${live && t.status !== "past" || cur.checkin && Date.now() < new Date(cur.checkin.to) ? `<div class="panel" style="margin-top:12px; display:flex; gap:20px; flex-wrap:wrap;">${qr("QR ลงทะเบียน", cur.join, "แจกล่วงหน้าหรือติดประกาศได้")}${cur.checkin ? qr("QR เช็กชื่อ", cur.checkin, `แสดงที่หน้างานเท่านั้น ใช้ได้ ${dt(cur.checkin.from)} ถึง ${dt(cur.checkin.to)}`) : ""}</div>` : ""}
        <div class="section-title" style="font-size:16px;">รายชื่อ</div>
        ${cur.can_manage && live ? `<div class="action-row" style="flex-wrap:wrap; margin-bottom:10px;"><input data-tr-find type="search" aria-label="ค้นหาในรายชื่อ" placeholder="ค้นหาชื่อหรือเลขสมาชิก" value="${esc(find)}" style="${IN} flex:1 1 200px; min-width:0;">${btn("รีเฟรชรายชื่อ", `data-tr-open="${t.training_id}"`)}${t.status === "past" ? "" : `<input data-tr-code aria-label="เลขสมาชิกที่จะเพิ่ม" maxlength="16" placeholder="AGL-xxxx-xxxx-x" style="${IN} flex:1 1 160px; min-width:0;">${btn("เพิ่มสมาชิก", "data-tr-add")}`}</div>` : ""}
        <div style="display:grid; gap:10px;" data-tr-entries>${entries()}</div>`;
    }
    const load = () => { cur = null; return show(listHtml); };
    const open = (id) => show(async () => { cur = { training: {} }; cur = await api.get(`${base}/${id}`); return detailHtml(); });
    const redraw = (r) => { cur = r; seq += 1; el.innerHTML = detailHtml(); };
    function full(title) {
      const x = title === "QR เช็กชื่อ" ? cur.checkin : cur.join; const w = document.createElement("dialog"); w.style.cssText = "border:0; border-radius:16px; padding:24px; text-align:center; max-width:min(94vw,620px); width:100%;";
      w.innerHTML = `<h2 style="margin:0 0 4px; font-size:22px;">${esc(cur.training.title)}</h2><div style="font-size:18px; margin-bottom:12px;">${title === "QR เช็กชื่อ" ? "สแกนเพื่อเช็กชื่อเข้าอบรม" : "สแกนเพื่อลงทะเบียนอบรม"}</div><div style="max-width:min(70vh,480px); margin:0 auto;">${x.svg}</div><div class="action-row" style="justify-content:center; margin-top:14px;"><button type="button" class="btn btn-ghost btn-sm">ปิด</button></div>`;
      const s = w.querySelector("svg"); s.setAttribute("width", "100%"); s.setAttribute("height", "100%"); w.querySelector("button").addEventListener("click", () => w.close()); w.addEventListener("close", () => w.remove()); document.body.appendChild(w); w.showModal();
    }
    el.addEventListener("input", (e) => { if (e.target.matches("[data-tr-find]")) { find = e.target.value.trim(); el.querySelector("[data-tr-entries]").innerHTML = entries(); } });
    el.addEventListener("change", (e) => { if (e.target.matches("[data-tr-mine]")) { mine = e.target.checked; page = 1; load(); } else if (e.target.id === "tr_mode") el.querySelectorAll("[data-for]").forEach((x) => { x.hidden = x.dataset.for !== e.target.value; }); });
    el.addEventListener("click", async (e) => {
      const b = e.target.closest("button"); if (!b) return; const has = (k) => b.hasAttribute(`data-tr-${k}`); const v = (k) => b.getAttribute(`data-tr-${k}`);
      if (has("when")) { when = v("when"); page = 1; load(); return; } if (has("page")) { page = Number(v("page")); load(); return; } if (has("back")) { find = ""; load(); return; } if (has("open")) { open(v("open")); return; } if (has("full")) { full(v("full")); return; }
      if (has("new")) { cur = null; seq += 1; el.innerHTML = formHtml(null); return; } if (has("edit")) { seq += 1; if (!d) d = { topics: [] }; el.innerHTML = formHtml(cur.training); return; }
      if (has("copy")) { try { await navigator.clipboard.writeText(v("copy")); toast("คัดลอกลิงก์แล้ว"); } catch (x) { window.prompt("คัดลอกลิงก์นี้", v("copy")); } return; } // eslint-disable-line no-alert
      b.disabled = true;
      try {
        if (has("save")) {
          const form = b.closest("[data-tr-form]"); const id = form.dataset.trForm; const o = Object.fromEntries([...form.querySelectorAll("[data-t]")].map((i) => [i.dataset.t, i.value.trim()])); o.topics = [...form.querySelectorAll("[data-topic]:checked")].map((i) => i.dataset.topic); o.starts_at = iso(o.starts_at); o.ends_at = iso(o.ends_at); if (!hq) o.province = province();
          const r = await (id ? api.put(`${base}/${id}`, o) : api.post(base, o)); toast(id ? "บันทึกแล้ว" : "สร้างรอบอบรมแล้ว"); redraw(r); el.scrollIntoView({ block: "start" }); return;
        }
        const u = `${base}/${cur.training.training_id}`; const box = b.closest("[data-tr-entry]"); const eu = box && `${u}/entries/${box.dataset.trEntry}`;
        if (has("cancel")) { redraw(await api.post(`${u}/cancel`, { reason: el.querySelector("[data-tr-why]").value.trim() })); toast("ยกเลิกรอบแล้ว"); } else if (has("add")) { redraw(await api.post(`${u}/entries`, { member_code: el.querySelector("[data-tr-code]").value.trim() })); toast("เพิ่มสมาชิกแล้ว"); } else if (has("attend")) { redraw(await api.post(eu, { attended: true })); toast("เช็กชื่อแล้ว"); } else if (has("unattend")) { redraw(await api.post(eu, { attended: false })); toast("ยกเลิกเช็กชื่อแล้ว"); } else if (has("remove")) { redraw(await api.post(eu, { removed: true })); toast("เอาออกจากรายชื่อแล้ว"); } else if (has("setresult")) { redraw(await api.post(eu, { result: box.querySelector("[data-tr-result]").value || null, note: box.querySelector("[data-tr-note]").value.trim() })); toast("บันทึกผลแล้ว"); }
      } catch (x) { toast(errText(x), true); }
      if (b.isConnected) b.disabled = false;
    });
    return { load };
  }
  return { create, errText };
}());
