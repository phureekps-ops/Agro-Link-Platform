/**
 * คิวส่งต่อและติดตามสมาชิกใหม่ — ใช้ร่วมกันในพอร์ทัลพันธมิตรจังหวัด (backend /agent/followups) และผู้ดูแลระบบ (/admin/member-queue)
 * AgroLinkFollowups.create({ el, api, base, params, hq, toast, onCount }) → { load }
 *   เบอร์โทรไม่มากับรายการ ต้องกด "แสดงเบอร์โทร" ทีละราย และระบบบันทึกทุกครั้ง
 */
window.AgroLinkFollowups = (function () {
  const esc = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v) => Number(v || 0).toLocaleString("th-TH");
  const dt = (v) => (v ? new Date(v).toLocaleString("th-TH", { day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" }) : "");
  const iso = (v) => (v ? new Date(`${v}:00+07:00`).toISOString() : null);
  const nameOf = (list, code) => { const x = (list || []).find((r) => r[0] === code); return x ? x[1] : ""; };
  const BADGE = { new: "status-pending", contacted: "sev-info", introduced: "status-active", ready: "status-approved", closed: "status-declined" };
  const SVC = { ready: "ใช้ได้แล้ว", review: "รอตรวจสอบ", not_activated: "ยังไม่เปิดบริการ", contact: "ทีมงานติดต่อกลับ", rejected: "ไม่ผ่านการตรวจสอบ" };
  const KINDS = [["call", "โทร"], ["visit", "เยี่ยม"], ["line", "LINE"], ["meeting", "นัดพบ"], ["note", "บันทึกอย่างเดียว"]];
  const FIELD = { kind: "วิธีติดต่อ", note: "ผลการติดต่อ (อย่างน้อย 2 ตัวอักษร)", next_action: "นัดครั้งถัดไป", next_action_at: "วันเวลานัด", reason: "เหตุผลที่หยุดติดตาม (อย่างน้อย 2 ตัวอักษร)", staff_id: "ผู้รับผิดชอบ", happened_at: "วันเวลาที่ติดต่อ" };
  const ERR = {
    invite_not_found: "ไม่พบลิงก์นี้",
    membership_not_ready: "ระบบติดตามสมาชิกยังไม่พร้อมใช้ ต้องรัน grant_national_member_m3.sql ก่อน", member_not_found: "ไม่พบสมาชิกรายนี้ในคิวของท่าน อาจย้ายจังหวัดหรือถอนความยินยอมแล้ว", already_claimed: "มีผู้รับเรื่องนี้ไปแล้ว", claim_first: "กดรับเรื่องก่อน",
    contact_not_consented: "สมาชิกไม่ได้ยินยอมให้ CEO จังหวัดติดต่อ", no_phone: "ไม่มีเบอร์โทรในระบบ", follow_up_closed: "หยุดติดตามไปแล้ว", follow_up_open: "กำลังติดตามอยู่แล้ว", cannot_assign: "มอบหมายได้เฉพาะเจ้าของบัญชีหรือผู้จัดการ",
    province_not_assigned: "จังหวัดนี้ไม่อยู่ในเขตของท่าน", territory_suspended: "เขตนี้ถูกระงับชั่วคราว ติดต่อทีมงาน AgroLink", agent_permission_denied: "บทบาทของท่านใช้ส่วนนี้ไม่ได้",
  };
  const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `กรุณาตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error || e.message] || e.message || "ไม่สำเร็จ"; };

  function create(o) {
    const { el, api, base, hq } = o; const f = { stage: o.invite ? "all" : "open", owner: "", reason: o.invite && o.hq ? "all" : "", region: "", q: "", page: 1, invite: o.invite ? o.invite.id : "" }; let d = null; let seq = 0;
    const districts = typeof TH_DISTRICTS !== "undefined" ? TH_DISTRICTS : []; const provs = typeof TH_PROVINCES !== "undefined" ? TH_PROVINCES : [];
    const query = () => { const p = { ...(o.params ? o.params() : {}), ...f }; return new URLSearchParams(Object.entries(p).filter(([, v]) => v !== "" && v !== null && v !== undefined)); };
    const openTotal = () => d.counts.new + d.counts.contacted + d.counts.introduced;
    const chips = () => [...(f.invite ? [["all", "ทุกขั้น", d.stages.reduce((a, s) => a + d.counts[s.stage], 0)]] : []), ["open", "กำลังติดตาม", openTotal()], ["due", "นัดถึงกำหนด", d.due], ...(d.wants_training === null ? [] : [["training", "รออบรม", d.wants_training]]), ...d.stages.map((s) => [s.stage, s.stage_th, d.counts[s.stage]])]
      .map(([k, th, n]) => `<button type="button" class="btn btn-sm ${f.stage === k ? "btn-primary" : "btn-ghost"}" data-fq-stage="${k}" aria-pressed="${f.stage === k}">${esc(th)} ${num(n)}</button>`).join("");
    const opts = (list, cur) => list.map(([v, t]) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(t)}</option>`).join("");

    function card(m) {
      const late = m.next_action_at && m.stage !== "closed" && new Date(m.next_action_at).getTime() < Date.now();
      return `<div class="item-card" data-fq="${m.member_id}">
        <div class="row"><span class="title">${esc(m.name)}${m.contact_name ? ` <span class="muted">ผู้ติดต่อ ${esc(m.contact_name)}</span>` : ""}</span><span class="badge ${BADGE[m.stage]}">${esc(m.stage_th)}</span></div>
        <div class="detail-line">${esc([hq ? m.province || "ยังไม่ระบุจังหวัด" : "", nameOf(districts, m.district_code), (m.businesses || []).join(", ")].filter(Boolean).join(" · "))}</div>
        ${hq && m.reason_th ? `<div class="detail-line"><strong>${esc(m.reason_th)}</strong>${m.partner_name ? ` <span class="muted">${esc(m.partner_name)}</span>` : ""}</div>` : ""}
        <div class="detail-line muted">${esc(m.member_code)} · สมัคร ${dt(m.created_at)} · ${m.activated ? "เปิดบริการแล้ว" : "ยังไม่เปิดบริการ"} · ${m.owner ? `ผู้รับผิดชอบ ${esc(m.owner.me ? "ท่าน" : m.owner.name)}` : "ยังไม่มีผู้รับผิดชอบ"}</div>
        ${m.next_action_at ? `<div class="detail-line" ${late ? 'style="color:#b42318; font-weight:600;"' : ""}>${late ? "เลยนัดแล้ว: " : "นัดถัดไป: "}${esc(m.next_action || "ติดต่ออีกครั้ง")} ${dt(m.next_action_at)}</div>` : ""}
        <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-fq-open aria-expanded="false">ติดตามและประวัติ</button>
          ${(hq || d.can_claim) && !m.owner && m.stage !== "closed" ? '<button type="button" class="btn btn-primary btn-sm" data-fq-claim>รับเรื่อง</button>' : ""}</div><div data-fq-detail></div></div>`;
    }
    function detailHtml(x) {
      const m = x.member; const closed = m.stage === "closed"; const id = m.member_id;
      return `<div class="panel" style="margin-top:8px;">
        ${m.interests.length ? `<div class="detail-line">สนใจ: ${esc(m.interests.join(", "))}</div>` : ""}
        ${m.services && m.services.length ? `<div class="detail-line">บริการที่ควรแนะนำ: ${m.services.map((s) => `${esc(s.th)} <span class="muted">(${SVC[s.status]})</span>`).join(" · ")}</div>` : ""}
        ${d.wants_training === null ? "" : `<div class="detail-line">อบรม: ${m.training.need === "self" ? "สมาชิกใช้งานเองได้" : m.training.wants ? "อยากอบรม" : m.training.trained_at ? "เข้าอบรมแล้ว" : "ยังไม่ได้ตอบ"}${m.can_work ? ` ${m.training.wants ? "" : '<button type="button" class="btn btn-ghost btn-sm" data-fq-need="want">อยากอบรม</button>'} ${m.training.need === "self" ? "" : '<button type="button" class="btn btn-ghost btn-sm" data-fq-need="self">ใช้งานเองได้</button>'}` : ""}</div>`}
        ${(x.trainings || []).map((t) => `<div class="detail-line muted">${dt(t.starts_at)} ${esc(t.title)}: ${t.attended_at ? { passed: "ใช้งานได้แล้ว", needs_help: "ต้องช่วยเพิ่ม" }[t.result] || "เข้าอบรมแล้ว" : new Date(t.starts_at) > new Date() ? "ลงทะเบียนไว้" : "ไม่ได้เข้าอบรม"}${t.result_note ? ` (${esc(t.result_note)})` : ""}</div>`).join("")}
        ${m.can_call ? '<div class="detail-line" data-fq-phonebox><button type="button" class="btn btn-ghost btn-sm" data-fq-phone>แสดงเบอร์โทร</button> <span class="muted">ระบบบันทึกทุกครั้งที่เปิดดู</span></div>' : m.can_work && !m.consented ? '<div class="detail-line muted">สมาชิกไม่ได้ยินยอมให้ CEO จังหวัดติดต่อ จึงไม่แสดงผู้ติดต่อและเบอร์ ส่วนกลางดูแลแทน</div>' : ""}
        ${!hq && d.can_assign ? `<div class="field" style="max-width:340px; margin-top:10px;"><label for="fqS${id}">ผู้รับผิดชอบ</label><select id="fqS${id}" data-fq-assign><option value="">ยังไม่มอบหมาย</option>${opts(d.staff.map((s) => [s.member_id, s.full_name]), m.owner ? m.owner.id : "")}</select></div>` : ""}
        ${hq && m.owner && !m.owner.me ? '<div class="detail-line"><button type="button" class="btn btn-ghost btn-sm" data-fq-claim>รับเรื่องต่อ</button></div>' : ""}
        ${!m.can_work ? (d.can_claim ? '<div class="detail-line muted">กดรับเรื่องก่อนจึงดูเบอร์และบันทึกการติดต่อได้</div>' : "") : closed ? `<div class="detail-line">หยุดติดตาม: ${esc(m.closed_reason)}</div><button type="button" class="btn btn-ghost btn-sm" data-fq-reopen>กลับมาติดตาม</button>` : `
        <strong style="display:block; margin:12px 0 8px;">บันทึกการติดต่อ</strong><div class="form-grid" data-fq-form>
          <div class="field"><label for="fqK${id}">วิธีติดต่อ</label><select id="fqK${id}" data-k="kind">${opts(KINDS, "call")}</select></div>
          <div class="field" style="align-self:end;"><label style="font-weight:400;"><input type="checkbox" data-k="introduced" style="width:auto;" ${m.stage === "introduced" || m.stage === "ready" ? "checked disabled" : ""}> แนะนำบริการแล้ว</label></div>
          <div class="field full"><label for="fqN${id}">ผลการติดต่อ</label><textarea id="fqN${id}" data-k="note" rows="2" maxlength="1000"></textarea></div>
          <div class="field"><label for="fqA${id}">นัดครั้งถัดไป</label><input id="fqA${id}" data-k="next_action" maxlength="200" placeholder="เช่น นัดเข้าพบที่ศูนย์"></div>
          <div class="field"><label for="fqT${id}">วันเวลานัด</label><input id="fqT${id}" type="datetime-local" data-k="next_action_at"></div></div>
        ${m.next_action_at ? '<div class="detail-line muted">บันทึกการติดต่อใหม่จะปิดนัดเดิม ถ้ายังมีนัดต่อให้ใส่วันเวลาใหม่</div>' : ""}
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-fq-save>บันทึก</button></div>
        <details style="margin:10px 0;"><summary>หยุดติดตามรายนี้</summary><div class="field" style="margin-top:8px;"><label for="fqR${id}">เหตุผล</label><input id="fqR${id}" data-fq-why maxlength="300" placeholder="เช่น เบอร์ผิด หรือไม่สนใจ"></div><button type="button" class="btn btn-ghost btn-sm" data-fq-close>หยุดติดตาม</button></details>`}
        <strong>ประวัติ</strong>${x.contacts.map((c) => `<div class="detail-line"><span class="muted">${dt(c.happened_at)}</span> ${esc(c.kind_th)}${c.note ? `: ${esc(c.note)}` : ""} <span class="muted">${esc([c.by, c.office].filter(Boolean).join(" · "))}</span></div>`).join("") || '<div class="detail-line muted">ยังไม่มีการติดต่อ</div>'}</div>`;
    }
    function draw() {
      const pages = Math.max(1, Math.ceil(d.total / d.page_size)); const owners = [["", "ทุกคน"], ["none", "ยังไม่มีผู้รับผิดชอบ"], ...(hq || d.can_claim ? [["me", "ของฉัน"]] : []), ...(hq ? [] : d.staff.map((s) => [s.member_id, s.full_name]))];
      el.innerHTML = `${f.invite ? `<div class="panel" style="margin-bottom:12px;">สมาชิกที่มาจากลิงก์ <strong>${esc(o.invite.label)}</strong>${hq ? "" : ' ในจังหวัดนี้ที่ยินยอมให้ติดต่อ <span class="muted">ผู้สมัครที่อยู่จังหวัดอื่นนับในผลของลิงก์ แต่ไม่แสดงชื่อ</span>'} <button type="button" class="btn btn-ghost btn-sm" data-fq-clear>แสดงทุกคน</button></div>` : ""}<div class="action-row" style="flex-wrap:wrap; margin-bottom:12px;" data-fq-chips>${chips()}</div>
        <div class="filter-bar"><div class="field"><label for="fqQ">ค้นหา</label><input id="fqQ" type="search" maxlength="80" placeholder="ชื่อหรือเลขสมาชิก" value="${esc(f.q)}"></div>
          <div class="field"><label for="fqOwner">ผู้รับผิดชอบ</label><select id="fqOwner">${opts(owners, f.owner)}</select></div>
          ${hq ? `<div class="field"><label for="fqReason">เหตุผลที่อยู่ในคิว</label><select id="fqReason">${opts([["", "ทุกเหตุผล"], ...d.reasons.map((r) => [r.reason, r.th]), ["all", "สมาชิกใหม่ทั้งหมด (รวมที่ CEO จังหวัดดูแล)"]], f.reason)}</select></div>
          <div class="field"><label for="fqRegion">จังหวัด</label><select id="fqRegion">${opts([["", "ทุกจังหวัด"], ["none", "ยังไม่ระบุ"], ...provs.map((p) => [p[0], p[1]])], f.region)}</select></div>` : ""}</div>
        ${d.hidden && !f.invite ? `<div class="muted" style="font-size:13px; margin:4px 0 10px;">อีก ${num(d.hidden)} รายในจังหวัดไม่ได้ยินยอมให้ CEO จังหวัดติดต่อ จึงแสดงเป็นจำนวน ส่วนกลางดูแลแทน</div>` : ""}
        <div data-fq-list style="display:grid; gap:10px;">${d.members.map(card).join("") || `<div class="empty-state">${f.stage === "open" && !f.q && !f.owner && !f.reason && !f.region ? "ไม่มีสมาชิกใหม่ที่ต้องติดต่อ" : "ไม่พบสมาชิกตามเงื่อนไข"}</div>`}</div>
        ${pages > 1 ? `<div class="action-row" style="align-items:center;"><button type="button" class="btn btn-ghost btn-sm" data-fq-page="${d.page - 1}" ${d.page <= 1 ? "disabled" : ""}>ก่อนหน้า</button><span>หน้า ${num(d.page)} / ${num(pages)}</span><button type="button" class="btn btn-ghost btn-sm" data-fq-page="${d.page + 1}" ${d.page >= pages ? "disabled" : ""}>ถัดไป</button></div>` : ""}`;
    }
    async function load() {
      const mine = seq += 1; const typing = document.activeElement && document.activeElement.id === "fqQ"; if (!d) el.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
      try { const r = await api.get(`${base}?${query()}`); if (mine !== seq) return; d = r; draw(); if (typing) { const i = document.getElementById("fqQ"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); } } catch (e) { if (mine === seq) { d = null; el.innerHTML = `<div class="empty-state">${esc(errText(e))}</div>`; } }
      if (o.onCount) o.onCount();
    }
    /** ทำรายการแล้ว: แทนที่การ์ดนั้นและตัวเลข โดยไม่ปิดรายละเอียดที่เปิดอยู่ */
    async function refresh(box, x) {
      const t = document.createElement("div"); t.innerHTML = card(x.member); const n = t.firstElementChild; n.querySelector("[data-fq-detail]").innerHTML = detailHtml(x); const b = n.querySelector("[data-fq-open]"); b.setAttribute("aria-expanded", "true"); b.textContent = "ปิด"; box.replaceWith(n);
      try { const r = await api.get(`${base}?${query()}`); Object.assign(d, { counts: r.counts, due: r.due, wants_training: r.wants_training }); const c = el.querySelector("[data-fq-chips]"); if (c) c.innerHTML = chips(); } catch (e) { /* ตัวเลขปรับรอบถัดไป */ }
      if (o.onCount) o.onCount();
    }
    let timer; const refilter = () => { f.page = 1; load(); };
    el.addEventListener("input", (e) => { if (e.target.id === "fqQ") { f.q = e.target.value.trim(); clearTimeout(timer); timer = setTimeout(refilter, 300); } });
    el.addEventListener("change", async (e) => {
      const k = { fqOwner: "owner", fqReason: "reason", fqRegion: "region" }[e.target.id]; if (k) { f[k] = e.target.value; refilter(); return; }
      if (!e.target.matches("[data-fq-assign]")) return; const box = e.target.closest("[data-fq]");
      try { const x = await api.post(`${base}/${box.dataset.fq}/assign`, { staff_id: e.target.value || null }); o.toast("มอบหมายแล้ว"); refresh(box, x); } catch (err) { o.toast(errText(err), true); load(); }
    });
    el.addEventListener("click", async (e) => {
      const b = e.target.closest("button"); if (!b) return; const has = (n) => b.hasAttribute(`data-fq-${n}`);
      if (has("clear")) { f.invite = ""; f.reason = ""; f.stage = "open"; refilter(); return; } if (has("stage")) { f.stage = b.dataset.fqStage; refilter(); return; } if (has("page")) { f.page = Number(b.dataset.fqPage); load(); return; }
      const box = b.closest("[data-fq]"); if (!box) return; const url = `${base}/${box.dataset.fq}`; const slot = box.querySelector("[data-fq-detail]");
      if (has("open") && b.getAttribute("aria-expanded") === "true") { b.setAttribute("aria-expanded", "false"); b.textContent = "ติดตามและประวัติ"; slot.innerHTML = ""; return; }
      b.disabled = true;
      try {
        if (has("open")) { slot.innerHTML = detailHtml(await api.get(url)); b.setAttribute("aria-expanded", "true"); b.textContent = "ปิด"; } else if (has("claim")) { const x = await api.post(`${url}/claim`, {}); o.toast("รับเรื่องแล้ว"); await refresh(box, x); } else if (has("phone")) {
          const r = await api.post(`${url}/phone`, {}); box.querySelector("[data-fq-phonebox]").innerHTML = `<a class="btn btn-ghost btn-sm" href="tel:${esc(r.phone)}">โทร ${esc(r.phone)}</a>`; return;
        } else if (has("need")) { const x = await api.post(`${url}/training-need`, { need: b.dataset.fqNeed }); o.toast("บันทึกแล้ว"); await refresh(box, x);
        } else if (has("save")) {
          const v = {}; box.querySelectorAll("[data-k]").forEach((i) => { v[i.dataset.k] = i.type === "checkbox" ? i.checked && !i.disabled : i.value.trim(); }); v.next_action_at = iso(v.next_action_at);
          if (v.kind === "note" && !v.next_action && !v.next_action_at) { delete v.next_action; delete v.next_action_at; }
          const x = await api.post(`${url}/contacts`, v); o.toast("บันทึกแล้ว"); await refresh(box, x);
        } else if (has("close")) { const x = await api.post(`${url}/close`, { closed: true, reason: box.querySelector("[data-fq-why]").value.trim() }); o.toast("หยุดติดตามแล้ว"); await refresh(box, x); } else if (has("reopen")) { const x = await api.post(`${url}/close`, { closed: false }); o.toast("กลับมาติดตามแล้ว"); await refresh(box, x); }
      } catch (err) { o.toast(errText(err), true); if (["member_not_found", "already_claimed"].includes(((err && err.body) || {}).error)) load(); }
      b.disabled = false;
    });
    return { load };
  }
  return { create, errText };
}());
