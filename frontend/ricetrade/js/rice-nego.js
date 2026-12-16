// Rice Procurement SDS R1 — ศูนย์ต่อรอง (grant_rice_negotiation_n1.sql · backend/src/routes/riceNegotiation.js)
// โหลดหลัง rice-score.js ก่อน dashboard.js — เรียกตัวช่วยของ dashboard.js (API, ME, esc, num, money, dOnly, dt, toast, errText, showPage, badge)
// และ rice-ops.js (uploadFiles, data-file-open) ตอนถูกเรียกเท่านั้น

const NG_ERR = {
  round_not_allocating: "ต่อรองได้เฉพาะช่วงหลังปิดรับข้อเสนอและก่อนผู้ซื้อยืนยันผลจัดสรร", offer_not_active: "ข้อเสนอนี้ถูกถอนแล้ว",
  message_required: "พิมพ์ข้อความ", invalid_message: "ข้อความยาวเกินไป (ไม่เกิน 2,000 ตัวอักษร)", no_change: "ไม่มีเงื่อนไขที่ต่างจากปัจจุบัน",
  invalid_change_field: "เงื่อนไขไม่ถูกต้อง", invalid_delivery_window: "ช่วงส่งมอบไม่ถูกต้อง (วันเริ่มต้องไม่หลังวันสิ้นสุด)",
  delivery_date_in_past: "วันส่งมอบต้องไม่ใช่วันที่ผ่านมาแล้ว", invalid_delivery_date: "วันที่ไม่ถูกต้อง",
  invalid_packaging: "บรรจุภัณฑ์ 2–300 ตัวอักษร", invalid_transport_terms: "เงื่อนไขขนส่ง 2–500 ตัวอักษร", invalid_quality_terms: "ข้อกำหนดคุณภาพ 2–1,000 ตัวอักษร",
  proposal_already_pending: "ท่านมีข้อเสนอที่รออีกฝ่ายตอบอยู่ — ถอนก่อนถ้าต้องการเสนอใหม่", respond_to_pending_first: "อีกฝ่ายมีข้อเสนอรอท่านตอบ — ยอมรับ ปฏิเสธ หรือโต้กลับก่อน",
  cannot_respond_own_proposal: "ตอบข้อเสนอของตนเองไม่ได้", only_author_can_withdraw: "ถอนได้เฉพาะผู้เสนอ", proposal_not_pending: "ข้อเสนอนี้ปิดไปแล้ว",
  terms_changed_since_proposal: "เงื่อนไขเปลี่ยนไปหลังจากมีข้อเสนอนี้ — ปฏิเสธแล้วให้อีกฝ่ายเสนอใหม่", invalid_file_ids: "แนบไฟล์ได้ไม่เกิน 5 ไฟล์",
  file_already_attached: "ไฟล์นี้แนบที่อื่นไปแล้ว", entry_not_found: "ไม่พบข้อเสนอ", offer_not_found: "ไม่พบข้อเสนอขาย",
};
const NG_FIELD = {
  unit_price: "ราคาต่อหน่วย (บาท)", quantity: "ปริมาณ", delivery_from: "ส่งมอบตั้งแต่", delivery_to: "ส่งมอบถึง",
  packaging: "บรรจุภัณฑ์", transport_terms: "เงื่อนไขขนส่ง", quality_terms: "ข้อกำหนดคุณภาพที่ตกลง",
};
const NG_ORDER = ["unit_price", "quantity", "delivery_from", "delivery_to", "packaging", "transport_terms", "quality_terms"];
const NG_STATUS = {
  pending: ["⏳ รอตอบ", "status-pending"], accepted: ["✅ ยอมรับแล้ว — มีผล", "status-approved"], rejected: ["ปฏิเสธ", "status-declined"],
  countered: ["มีข้อเสนอโต้กลับ", "status-pending"], withdrawn: ["ถอนแล้ว", "status-declined"], expired: ["หมดอายุ (ปิดขั้นจัดสรรแล้ว)", "status-declined"],
};
const NG_SIDE = { buyer: "ฝั่งผู้ซื้อ", supplier: "ฝั่งผู้ขาย" };
let NG_CUR = null; // ห้องที่เปิดอยู่
let NG_DRAFT = null; // { mode: 'propose'|'counter'|'accept', entryId?, changes, message, files }

function ngVal(k, v, unit) {
  if (v === null || v === undefined || v === "") return '<span class="muted">—</span>';
  if (k === "unit_price") return `${money(v)} บาท/${esc(unit || "ตัน")}`;
  if (k === "quantity") return `${num(v)} ${esc(unit || "ตัน")}`;
  if (k === "delivery_from" || k === "delivery_to") return dOnly(v);
  return esc(v);
}

// ---------------------------------------------------------------- รายการ
async function loadNegotiations() {
  const el = document.getElementById("ngList");
  if (!el) return;
  try {
    const rows = await API.get("/ricetrade/negotiations");
    const waiting = rows.filter((x) => x.awaiting_me).length;
    const b = document.getElementById("ngBadge");
    if (b) { b.textContent = waiting ? String(waiting) : ""; b.style.display = waiting ? "" : "none"; }
    if (!rows.length) {
      el.innerHTML = '<div class="empty-state">ยังไม่มีข้อเสนอที่ต่อรองได้ — ต่อรองได้หลังรอบปิดรับข้อเสนอและก่อนผู้ซื้อยืนยันผลจัดสรร</div>';
      return;
    }
    const sorted = rows.slice().sort((a, b2) => Number(b2.awaiting_me) - Number(a.awaiting_me));
    el.innerHTML = sorted.map((x) => {
      const who = x.my_side === "buyer" ? `ผู้ขาย: <strong>${esc(x.supplier_name)}</strong>` : "ข้อเสนอของท่าน";
      const pend = x.pending ? (x.awaiting_me ? '<span class="badge status-pending">⏳ รอท่านตอบ</span>' : '<span class="badge" style="background:#eef1ee; color:#55605a;">รออีกฝ่ายตอบ</span>') : "";
      return `<div class="item-card" style="${x.awaiting_me ? "border-color:#e6c96b;" : ""}">
        <div class="row"><span class="title">${esc(x.round_no)} — ${esc(x.product_description)}</span>${x.can_propose ? '<span class="badge status-active">ต่อรองได้</span>' : '<span class="badge" style="background:#eef1ee; color:#55605a;">อ่านอย่างเดียว</span>'}</div>
        <div class="detail-line">${who} · ${money(x.unit_price)} บาท/${esc(x.quantity_unit)} (${x.price_basis === "delivered" ? "ราคาส่งถึง" : "หน้าคลัง"}) · เสนอขาย ${num(x.max_qty)} ${esc(x.quantity_unit)}${Number(x.allocated_qty) ? ` · จัดสรร ${num(x.allocated_qty)}` : ""}</div>
        <div class="detail-line muted">${x.entry_count ? `${x.entry_count} รายการ · ล่าสุด ${dt(x.last_at)}` : "ยังไม่มีการต่อรอง"} ${pend}</div>
        <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-ng-open="${esc(x.offer_id)}">💬 เปิดห้องต่อรอง</button></div>
      </div>`;
    }).join("");
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}

// ---------------------------------------------------------------- ห้องต่อรอง
async function openNegotiation(offerId) {
  const box = document.getElementById("ngThread");
  if (!box) return;
  NG_DRAFT = null;
  box.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
  box.scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    NG_CUR = await API.get(`/ricetrade/offers/${offerId}/negotiation`);
    renderThread();
  } catch (err) { box.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}

function changesTable(e, unit) {
  const keys = NG_ORDER.filter((k) => e.proposed && k in e.proposed);
  return `<table class="rt-table" style="max-width:640px;"><thead><tr><th>เงื่อนไข</th><th>ค่าเดิม</th><th>ค่าที่เสนอ</th></tr></thead><tbody>${keys.map((k) => `
    <tr><td>${esc(NG_FIELD[k])}</td><td class="muted">${ngVal(k, e.previous[k], unit)}</td><td><strong>${ngVal(k, e.proposed[k], unit)}</strong></td></tr>`).join("")}</tbody></table>`;
}

function filesBtns(ids) {
  if (!ids || !ids.length) return "";
  return `<div class="detail-line rt-files">📎 ${ids.map((id, i) => `<button type="button" class="btn btn-ghost btn-sm" data-file-open="${esc(id)}">ไฟล์ ${i + 1}</button>`).join("")}</div>`;
}

function entryHtml(e, d) {
  const mine = e.author_side === d.my_side;
  const unit = d.round.quantity_unit;
  const head = `<div class="muted" style="font-size:12px;">${esc(NG_SIDE[e.author_side])} · ${esc(e.author_label || "")} · ${dt(e.created_at)}</div>`;
  const style = `max-width:760px; ${mine ? "margin-left:auto; background:#eef6ea; border-color:#cfe3c4;" : "background:#fff;"}`;
  if (e.kind === "message") {
    return `<div class="rt-sub" style="${style}">${head}<div style="white-space:pre-wrap; margin-top:4px;">${esc(e.message)}</div>${filesBtns(e.file_ids)}</div>`;
  }
  const [lbl, cls] = NG_STATUS[e.status] || [e.status, "status-pending"];
  const actions = e.status !== "pending" || !d.can_propose ? "" : (mine
    ? `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-ng-withdraw="${esc(e.entry_id)}">ถอนข้อเสนอ</button></div>`
    : `<div class="action-row">
        <button type="button" class="btn btn-primary btn-sm" data-ng-accept="${esc(e.entry_id)}">ยอมรับ…</button>
        <button type="button" class="btn btn-ghost btn-sm" data-ng-counter="${esc(e.entry_id)}">โต้กลับ…</button>
        <button type="button" class="btn btn-ghost btn-sm" data-ng-reject="${esc(e.entry_id)}">ปฏิเสธ</button>
        <input type="text" maxlength="1000" placeholder="หมายเหตุถึงอีกฝ่าย (ไม่บังคับ)" data-ng-note="${esc(e.entry_id)}" style="flex:1; min-width:200px;">
      </div>`);
  return `<div class="rt-sub" style="${style} border-left:4px solid ${e.status === "accepted" ? "#1f6b38" : e.status === "pending" ? "#e0a800" : "#c9cfca"};">
    <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;"><strong>📝 ข้อเสนอเปลี่ยนเงื่อนไข${e.reply_to ? " (โต้กลับ)" : ""}</strong><span class="badge ${cls}">${esc(lbl)}</span></div>
    ${head}
    ${e.message ? `<div style="white-space:pre-wrap; margin:4px 0;">${esc(e.message)}</div>` : ""}
    ${changesTable(e, unit)}
    ${filesBtns(e.file_ids)}
    ${e.responded_at && e.status !== "expired" ? `<div class="detail-line muted">${esc(lbl)} โดย ${esc(e.responded_label || "")} · ${dt(e.responded_at)}${e.response_note ? ` — “${esc(e.response_note)}”` : ""}</div>` : ""}
    ${actions}
    <div data-ng-confirm="${esc(e.entry_id)}"></div>
  </div>`;
}

function termsForm(prefix, base, unit) {
  const f = (k, input) => `<div class="field${["packaging", "transport_terms", "quality_terms"].includes(k) ? " full" : ""}"><label>${esc(NG_FIELD[k])}${k === "unit_price" ? ` /${esc(unit)}` : k === "quantity" ? ` (${esc(unit)})` : ""}</label>${input}</div>`;
  const v = (k) => (base && base[k] != null ? esc(base[k]) : "");
  return `<div class="form-grid">
    ${f("unit_price", `<input type="number" min="0.01" step="0.01" data-${prefix}="unit_price" value="${v("unit_price")}">`)}
    ${f("quantity", `<input type="number" min="0.01" step="0.01" data-${prefix}="quantity" value="${v("quantity")}">`)}
    ${f("delivery_from", `<input type="date" data-${prefix}="delivery_from" value="${v("delivery_from")}">`)}
    ${f("delivery_to", `<input type="date" data-${prefix}="delivery_to" value="${v("delivery_to")}">`)}
    ${f("packaging", `<input type="text" maxlength="300" data-${prefix}="packaging" value="${v("packaging")}">`)}
    ${f("transport_terms", `<input type="text" maxlength="500" data-${prefix}="transport_terms" value="${v("transport_terms")}" placeholder="เช่น ผู้ขายขึ้นรถที่โกดัง · ผู้ซื้อจัดรถ">`)}
    ${f("quality_terms", `<input type="text" maxlength="1000" data-${prefix}="quality_terms" value="${v("quality_terms")}" placeholder="เช่น ข้าวหักไม่เกิน 4% ความชื้นไม่เกิน 14%">`)}
  </div>`;
}

function renderThread() {
  const d = NG_CUR;
  const box = document.getElementById("ngThread");
  if (!d || !box) return;
  const unit = d.round.quantity_unit;
  const pending = d.entries.find((e) => e.status === "pending");
  const who = d.my_side === "buyer" ? `ผู้ขาย <strong>${esc(d.supplier_name)}</strong>` : `ผู้ซื้อ ${d.counterpart ? `<strong>${esc(d.counterpart)}</strong>` : '<span class="muted">(แสดงชื่อเมื่อได้รับจัดสรร)</span>'}`;
  box.innerHTML = `<div class="panel" style="margin-top:14px;">
    <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">
      <div class="section-title" style="margin:0;">💬 ${esc(d.round.round_no)} — ${esc(d.round.product_description)}</div>
      <button type="button" class="btn btn-ghost btn-sm" data-ng-close="1">ปิดห้อง</button></div>
    <div class="detail-line">คู่ต่อรอง: ${who} · ท่านอยู่${esc(NG_SIDE[d.my_side])} · ความต้องการ ${num(d.round.quantity)} ${esc(unit)}${d.allocation ? ` · ผลจัดสรรปัจจุบัน ${num(d.allocation.quantity)} ${esc(unit)} (ต้นทุนถึงจุดรับ ${money(d.allocation.landed_per_unit)})` : ""}</div>
    ${d.can_propose ? "" : '<div class="detail-line" style="color:#9a5b00;">🔒 อ่านอย่างเดียว — ต่อรองได้เฉพาะช่วงหลังปิดรับข้อเสนอและก่อนผู้ซื้อยืนยันผลจัดสรร (การแก้หลังออกใบสั่งซื้อทำผ่านการแก้ไขใบสั่งซื้อ)</div>'}
    <h4 style="margin:12px 0 4px; font-size:14px;">เงื่อนไขปัจจุบัน</h4>
    <table class="rt-table" style="max-width:640px;"><tbody>${NG_ORDER.map((k) => `<tr><td style="width:220px;">${esc(NG_FIELD[k])}</td><td>${ngVal(k, d.terms[k], unit)}</td></tr>`).join("")}</tbody></table>
    <h4 style="margin:16px 0 4px; font-size:14px;">ประวัติการต่อรอง (${d.entries.length})</h4>
    <div class="muted" style="font-size:12px;">ทุกรายการบันทึกผู้บันทึก เวลา ค่าเดิม และค่าที่เสนอ — แก้ไขหรือลบย้อนหลังไม่ได้ · เงื่อนไขใหม่มีผลเมื่ออีกฝ่ายยอมรับเท่านั้น</div>
    <div id="ngEntries">${d.entries.length ? d.entries.map((e) => entryHtml(e, d)).join("") : '<div class="detail-line muted">ยังไม่มีรายการ</div>'}</div>
    ${d.can_propose ? `
      <div class="rt-sub" style="margin-top:14px;">
        <h4>✉️ ส่งข้อความ</h4>
        <div class="field"><textarea rows="2" maxlength="2000" id="ngMsg" placeholder="พิมพ์ข้อความถึงอีกฝ่าย"></textarea></div>
        <div class="field"><label>แนบไฟล์ (ภาพ/PDF ไม่เกิน 5 ไฟล์)</label><input type="file" id="ngFiles" multiple accept="image/*,application/pdf"></div>
        <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" id="ngSendMsg">ส่งข้อความ</button></div>
      </div>
      <div class="rt-sub" style="margin-top:10px;">
        <h4>📝 เสนอเปลี่ยนเงื่อนไข</h4>
        ${pending ? `<div class="detail-line muted">${pending.author_side === d.my_side ? "ท่านมีข้อเสนอที่รออีกฝ่ายตอบอยู่ — ถอนก่อนถ้าต้องการเสนอใหม่" : "อีกฝ่ายมีข้อเสนอรอท่านตอบด้านบน — ยอมรับ ปฏิเสธ หรือโต้กลับ"}</div>` : `
          <div class="muted" style="font-size:12px; margin-bottom:6px;">แก้เฉพาะช่องที่ต้องการเปลี่ยน — ช่องที่เท่าเดิมจะไม่ถูกส่ง</div>
          ${termsForm("ngp", d.terms, unit)}
          <div class="field" style="margin-top:6px;"><input type="text" maxlength="2000" id="ngPropMsg" placeholder="เหตุผล/คำอธิบาย (ไม่บังคับ)"></div>
          <div class="action-row"><button type="button" class="btn btn-primary btn-sm" id="ngReview">ตรวจสอบข้อเสนอ…</button></div>
          <div id="ngProposeConfirm"></div>`}
      </div>` : ""}
  </div>`;
}

function collect(prefix, base) {
  const out = {};
  document.querySelectorAll(`[data-${prefix}]`).forEach((inp) => {
    const k = inp.getAttribute(`data-${prefix}`);
    const raw = inp.value.trim();
    if (raw === "") return;
    const v = ["unit_price", "quantity"].includes(k) ? Number(raw) : raw;
    const cur = base ? base[k] : undefined;
    const same = typeof v === "number" ? cur != null && Math.abs(Number(cur) - v) < 1e-9 : cur === v;
    if (!same) out[k] = v;
  });
  return out;
}

function confirmBox(title, changes, prev, unit, okAttr, okLabel) {
  const keys = NG_ORDER.filter((k) => k in changes);
  return `<div class="rt-sub" style="border-color:#e6c96b; background:#fffaf0; margin-top:8px;">
    <strong>${esc(title)}</strong>
    <table class="rt-table" style="max-width:640px;"><thead><tr><th>เงื่อนไข</th><th>ปัจจุบัน</th><th>ใหม่</th></tr></thead><tbody>${keys.map((k) => `
      <tr><td>${esc(NG_FIELD[k])}</td><td class="muted">${ngVal(k, prev[k], unit)}</td><td><strong>${ngVal(k, changes[k], unit)}</strong></td></tr>`).join("")}</tbody></table>
    <div class="action-row"><button type="button" class="btn btn-primary btn-sm" ${okAttr}>${esc(okLabel)}</button>
      <button type="button" class="btn btn-ghost btn-sm" data-ng-cancel="1">แก้ไข/ยกเลิก</button></div>
  </div>`;
}

document.addEventListener("click", async (ev) => {
  const t = ev.target;
  const open = t.closest("[data-ng-open]");
  if (open) {
    if (typeof showPage === "function") showPage("negotiation");
    loadNegotiations();
    await openNegotiation(open.dataset.ngOpen);
    return;
  }
  // ปุ่มยกเลิกในกล่องยืนยัน/ฟอร์ม ใช้ร่วมกับหน้าใบสั่งซื้อหลัก (rice-mpo.js)
  if (t.closest("[data-ng-cancel]")) { NG_DRAFT = null; const sub = t.closest(".rt-sub"); if (sub) sub.remove(); return; }
  if (!NG_CUR) return;
  const d = NG_CUR;
  const unit = d.round.quantity_unit;
  const reload = async () => { await openNegotiation(d.offer_id); loadNegotiations(); };
  if (t.closest("[data-ng-close]")) { NG_CUR = null; document.getElementById("ngThread").innerHTML = ""; return; }
  if (t.id === "ngSendMsg") {
    const msg = document.getElementById("ngMsg").value.trim();
    await run(t, async () => {
      const files = await uploadFiles(document.getElementById("ngFiles"), "rice_evidence");
      return API.post(`/ricetrade/offers/${d.offer_id}/negotiation`, { kind: "message", message: msg, file_ids: files });
    }, "ส่งข้อความแล้ว", reload);
    return;
  }
  if (t.id === "ngReview") {
    const changes = collect("ngp", d.terms);
    if (!Object.keys(changes).length) { toast(NG_ERR.no_change, true); return; }
    NG_DRAFT = { mode: "propose", changes, message: document.getElementById("ngPropMsg").value.trim() };
    document.getElementById("ngProposeConfirm").innerHTML = confirmBox("ยืนยันส่งข้อเสนอนี้? อีกฝ่ายต้องยอมรับก่อนจึงมีผล", changes, d.terms, unit, 'data-ng-send="1"', "ยืนยันส่งข้อเสนอ");
    return;
  }
  if (t.closest("[data-ng-send]") && NG_DRAFT && NG_DRAFT.mode === "propose") {
    await run(t, () => API.post(`/ricetrade/offers/${d.offer_id}/negotiation`, { kind: "proposal", message: NG_DRAFT.message, changes: NG_DRAFT.changes }), "ส่งข้อเสนอแล้ว — รออีกฝ่ายตอบ", reload);
    return;
  }
  const acc = t.closest("[data-ng-accept]");
  if (acc) {
    const e = d.entries.find((x) => x.entry_id === acc.dataset.ngAccept);
    NG_DRAFT = { mode: "accept", entryId: e.entry_id };
    document.querySelector(`[data-ng-confirm="${CSS.escape(e.entry_id)}"]`).innerHTML = confirmBox("ยืนยันยอมรับ? เงื่อนไขใหม่มีผลทันทีกับข้อเสนอขายและผลจัดสรรที่ยังไม่ยืนยัน", e.proposed, d.terms, unit, `data-ng-accept-ok="${esc(e.entry_id)}"`, "ยืนยันยอมรับ");
    return;
  }
  const accOk = t.closest("[data-ng-accept-ok]");
  if (accOk) {
    const id = accOk.dataset.ngAcceptOk;
    const note = (document.querySelector(`[data-ng-note="${CSS.escape(id)}"]`) || {}).value || "";
    await run(accOk, () => API.post(`/ricetrade/negotiation/${id}/respond`, { action: "accept", note: note.trim() }), (r) => `ยอมรับแล้ว — เงื่อนไขใหม่มีผล${r.allocations_adjusted ? " (ปรับผลจัดสรรแล้ว)" : ""}`, reload);
    return;
  }
  const rej = t.closest("[data-ng-reject]");
  if (rej) {
    const id = rej.dataset.ngReject;
    const note = (document.querySelector(`[data-ng-note="${CSS.escape(id)}"]`) || {}).value || "";
    await run(rej, () => API.post(`/ricetrade/negotiation/${id}/respond`, { action: "reject", note: note.trim() }), "ปฏิเสธแล้ว", reload);
    return;
  }
  const ctr = t.closest("[data-ng-counter]");
  if (ctr) {
    const e = d.entries.find((x) => x.entry_id === ctr.dataset.ngCounter);
    const base = { ...d.terms, ...e.proposed };
    document.querySelector(`[data-ng-confirm="${CSS.escape(e.entry_id)}"]`).innerHTML = `<div class="rt-sub" style="margin-top:8px;">
      <h4>↩️ โต้กลับ — เริ่มจากค่าที่อีกฝ่ายเสนอ แก้ตามที่ท่านต้องการ</h4>${termsForm("ngc", base, unit)}
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-ng-counter-review="${esc(e.entry_id)}">ตรวจสอบข้อเสนอโต้กลับ…</button>
        <button type="button" class="btn btn-ghost btn-sm" data-ng-cancel="1">ยกเลิก</button></div><div data-ng-counter-confirm="${esc(e.entry_id)}"></div></div>`;
    return;
  }
  const cr = t.closest("[data-ng-counter-review]");
  if (cr) {
    const id = cr.dataset.ngCounterReview;
    const changes = collect("ngc", d.terms);
    if (!Object.keys(changes).length) { toast(NG_ERR.no_change, true); return; }
    NG_DRAFT = { mode: "counter", entryId: id, changes };
    document.querySelector(`[data-ng-counter-confirm="${CSS.escape(id)}"]`).innerHTML = confirmBox("ยืนยันส่งข้อเสนอโต้กลับ? ข้อเสนอเดิมจะปิด และอีกฝ่ายต้องยอมรับข้อเสนอใหม่ก่อนจึงมีผล", changes, d.terms, unit, `data-ng-counter-ok="${esc(id)}"`, "ยืนยันโต้กลับ");
    return;
  }
  const cok = t.closest("[data-ng-counter-ok]");
  if (cok && NG_DRAFT && NG_DRAFT.mode === "counter") {
    const id = cok.dataset.ngCounterOk;
    const note = (document.querySelector(`[data-ng-note="${CSS.escape(id)}"]`) || {}).value || "";
    await run(cok, () => API.post(`/ricetrade/negotiation/${id}/respond`, { action: "counter", note: note.trim(), changes: NG_DRAFT.changes }), "ส่งข้อเสนอโต้กลับแล้ว", reload);
    return;
  }
  const wd = t.closest("[data-ng-withdraw]");
  if (wd) await run(wd, () => API.post(`/ricetrade/negotiation/${wd.dataset.ngWithdraw}/withdraw`, {}), "ถอนข้อเสนอแล้ว", reload);
});
