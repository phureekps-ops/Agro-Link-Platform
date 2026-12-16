// Rice Procurement SDS R2 — ใบสั่งซื้อหลัก (Master PO) · การแก้ไขแบบมีเวอร์ชัน · การจองสต็อก (backend/src/routes/riceMasterPo.js)
// โหลดหลัง rice-nego.js ก่อน dashboard.js — ใช้ตัวช่วยของ dashboard.js และ rice-nego.js (ngVal, NG_FIELD, NG_ORDER, termsForm, collect, confirmBox) ตอนถูกเรียกเท่านั้น

const MPO_ERR = {
  master_po_not_found: "ไม่พบใบสั่งซื้อหลัก", master_po_not_active: "ใบสั่งซื้อหลักนี้ถูกยกเลิกแล้ว", allocation_not_found: "ไม่พบรายการ",
  reason_required: "ระบุเหตุผลการขอแก้ไข (5–1,000 ตัวอักษร)", amendment_already_pending: "รายการนี้มีคำขอแก้ไขที่รออนุมัติอยู่แล้ว",
  cannot_respond_own_amendment: "อนุมัติคำขอของตนเองไม่ได้ — อีกฝ่ายต้องเป็นผู้อนุมัติ", only_proposer_can_withdraw: "ถอนได้เฉพาะผู้ขอ",
  amendment_not_pending: "คำขอนี้ปิดไปแล้ว", reject_reason_required: "ระบุเหตุผลที่ไม่อนุมัติ",
  quantity_below_shipped: "ลดปริมาณต่ำกว่าที่ส่งไปแล้วไม่ได้", price_locked_invoiced: "ออกใบแจ้งหนี้ค่าสินค้าแล้ว แก้ราคาไม่ได้ (ยกเลิกใบแจ้งหนี้ก่อน)",
  cannot_cancel_shipped: "รายการที่ส่งแล้วยกเลิกไม่ได้ — ลดปริมาณให้เท่าที่ส่งแทน", cannot_cancel_invoiced: "มีใบแจ้งหนี้แล้ว ยกเลิกรายการไม่ได้",
  po_cancelled: "รายการนี้ถูกยกเลิกแล้ว", terms_changed_since_request: "รายการเปลี่ยนไปหลังจากมีคำขอนี้ — ไม่อนุมัติแล้วให้ขอใหม่",
  version_not_found: "ไม่พบเวอร์ชันนี้", allocation_required: "เลือกรายการ",
};
const MPO_AST = {
  pending: ["⏳ รออนุมัติ", "status-pending"], approved: ["✅ อนุมัติแล้ว", "status-approved"], rejected: ["ไม่อนุมัติ", "status-declined"],
  withdrawn: ["ถอนแล้ว", "status-declined"], void: ["ยกเลิก", "status-declined"],
};
let MPO_CUR = null;
let MPO_DRAFT = null;

async function loadMasterPos() {
  const el = document.getElementById("mpoList");
  if (!el) return;
  try {
    const rows = await API.get("/ricetrade/master-pos");
    const waiting = rows.reduce((s, x) => s + Number(x.awaiting_me || 0), 0);
    const b = document.getElementById("mpoBadge");
    if (b) { b.textContent = waiting ? String(waiting) : ""; b.style.display = waiting ? "" : "none"; }
    if (!rows.length) { el.innerHTML = '<div class="empty-state">ยังไม่มีใบสั่งซื้อหลัก — ออกอัตโนมัติเมื่อผู้ขายยืนยันปริมาณครบทุกราย</div>'; return; }
    el.innerHTML = rows.map((x) => `<div class="item-card" style="${x.awaiting_me ? "border-color:#e6c96b;" : ""}">
      <div class="row"><span class="title">${esc(x.master_no)} · v${x.version}</span>${x.status === "active" ? '<span class="badge status-active">ใช้งาน</span>' : '<span class="badge status-declined">ยกเลิก</span>'}</div>
      <div class="detail-line">${esc(x.round_no)} — ${esc(x.product_description)}${x.my_side === "supplier" ? ` · ผู้ซื้อ ${esc(x.buyer_name)}` : ""}</div>
      <div class="detail-line">${x.my_side === "buyer" ? `${x.line_count} ผู้ขาย` : "รายการของท่าน"} · ${num(x.ordered_qty)} ${esc(x.quantity_unit)} · ${money(x.ordered_amount)} บาท</div>
      ${x.awaiting_me ? `<div class="detail-line"><span class="badge status-pending">⏳ คำขอแก้ไขรอท่านอนุมัติ ${x.awaiting_me}</span></div>` : ""}
      <div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-mpo-open="${esc(x.master_id)}">📑 เปิด</button></div>
    </div>`).join("");
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}

async function openMasterPo(id) {
  const box = document.getElementById("mpoDetail");
  if (!box) return;
  MPO_DRAFT = null;
  box.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
  box.scrollIntoView({ behavior: "smooth", block: "start" });
  try { MPO_CUR = await API.get(`/ricetrade/master-pos/${id}`); renderMasterPo(); } catch (err) { box.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}

function mpoChanges(x, unit) {
  if (x.kind === "cancel") return '<div class="detail-line rt-flag">ขอยกเลิกรายการนี้ทั้งหมด</div>';
  const keys = NG_ORDER.filter((k) => k in x.changes);
  return `<table class="rt-table" style="max-width:620px;"><thead><tr><th>รายการ</th><th>เดิม</th><th>ขอแก้เป็น</th></tr></thead><tbody>${keys.map((k) => `
    <tr><td>${esc(NG_FIELD[k])}</td><td class="muted">${ngVal(k, x.previous[k], unit)}</td><td><strong>${ngVal(k, x.changes[k], unit)}</strong></td></tr>`).join("")}</tbody></table>`;
}

function renderMasterPo() {
  const d = MPO_CUR;
  const box = document.getElementById("mpoDetail");
  if (!d || !box) return;
  const unit = d.round.quantity_unit;
  const pendingFor = new Set(d.amendments.filter((x) => x.status === "pending").map((x) => x.allocation_id));
  const rows = d.lines.map((l) => {
    const t = l.terms;
    const cancelled = l.po_status === "cancelled";
    const rs = l.reservation;
    const resv = !rs ? '<span class="muted">ไม่ผูกล็อต</span>'
      : rs.expired ? `<span class="rt-flag">หมดอายุแล้ว</span><br><span class="muted">ปล่อยคืนสต็อก ${dt(rs.released_at)}</span>`
        : `${num(rs.reserved_qty)} ${esc(unit)}<br><span class="muted">ถึง ${dOnly(rs.reserved_until)}</span>`;
    const canAmend = d.status === "active" && !cancelled && (d.my_side === "buyer" || l.mine) && !pendingFor.has(l.allocation_id);
    return [
      `<strong>${esc(l.po_number)}</strong>${cancelled ? ' <span class="badge status-declined">ยกเลิก</span>' : ""}<br><span class="muted">${esc(l.supplier_name)}${l.lot_no ? ` · ${esc(l.lot_no)}` : ""}</span>`,
      `${num(l.quantity)}<br><span class="muted">ส่งแล้ว ${num(l.shipped_qty)} · รับแล้ว ${num(l.received_qty)}</span>`,
      `${money(l.unit_price)}<br><span class="muted">${l.price_basis === "delivered" ? "ราคาส่งถึง" : "หน้าคลัง"}</span>`,
      `<strong>${money(l.amount)}</strong>`,
      `<span style="font-size:12.5px;">ส่ง ${dOnly(t.delivery_from)} – ${dOnly(t.delivery_to)}${t.packaging ? `<br>บรรจุ: ${esc(t.packaging)}` : ""}${t.quality_terms ? `<br>คุณภาพ: ${esc(t.quality_terms)}` : ""}${t.transport_terms ? `<br>ขนส่ง: ${esc(t.transport_terms)}` : ""}</span>`,
      resv,
      canAmend ? `<button type="button" class="btn btn-ghost btn-sm" data-mpo-amend="${esc(l.allocation_id)}">✏️ ขอแก้ไข</button>` : (pendingFor.has(l.allocation_id) ? '<span class="muted">มีคำขอรออนุมัติ</span>' : ""),
    ];
  });
  const amd = d.amendments.map((x) => {
    const [lbl, cls] = MPO_AST[x.status] || [x.status, "status-pending"];
    const acts = x.status !== "pending" ? "" : (x.mine
      ? `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-mpo-withdraw="${esc(x.amendment_id)}">ถอนคำขอ</button></div>`
      : `<div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-mpo-approve="${esc(x.amendment_id)}">อนุมัติ…</button>
          <button type="button" class="btn btn-ghost btn-sm" data-mpo-reject="${esc(x.amendment_id)}">ไม่อนุมัติ</button>
          <input type="text" maxlength="1000" placeholder="หมายเหตุ (จำเป็นเมื่อไม่อนุมัติ)" data-mpo-note="${esc(x.amendment_id)}" style="flex:1; min-width:200px;"></div>`);
    return `<div class="rt-sub" style="border-left:4px solid ${x.status === "pending" ? "#e0a800" : x.status === "approved" ? "#1f6b38" : "#c9cfca"};">
      <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;"><strong>${esc(x.amendment_no)} · ${esc(x.po_number)} (${esc(x.supplier_name)})</strong><span class="badge ${cls}">${esc(lbl)}${x.result_version ? ` → v${x.result_version}` : ""}</span></div>
      <div class="muted" style="font-size:12px;">ขอโดย${x.proposer_side === "buyer" ? "ฝั่งผู้ซื้อ" : "ฝั่งผู้ขาย"} · ${esc(x.proposer_label || "")} · ${dt(x.created_at)}</div>
      <div class="detail-line">เหตุผล: ${esc(x.reason)}</div>
      ${mpoChanges(x, unit)}
      ${x.responded_at ? `<div class="detail-line muted">${esc(lbl)} โดย ${esc(x.responded_label || "")} · ${dt(x.responded_at)}${x.response_note ? ` — “${esc(x.response_note)}”` : ""}</div>` : ""}
      ${acts}<div data-mpo-confirm="${esc(x.amendment_id)}"></div></div>`;
  }).join("");
  box.innerHTML = `<div class="panel" style="margin-top:14px;">
    <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">
      <div class="section-title" style="margin:0;">📑 ${esc(d.master_no)} · เวอร์ชัน ${d.version}</div>
      <div><button type="button" class="btn btn-ghost btn-sm" data-st-master="${esc(d.master_id)}">🧮 สรุปยอดชำระ</button>
        <a class="btn btn-ghost btn-sm" href="po.html?id=${encodeURIComponent(d.master_id)}" target="_blank" rel="noopener">🖨️ พิมพ์ / ดาวน์โหลด PDF</a>
        <button type="button" class="btn btn-ghost btn-sm" data-mpo-close="1">ปิด</button></div></div>
    <div class="detail-line">${esc(d.round.round_no)} — ${esc(d.round.product_description)} · ผู้ซื้อ <strong>${esc(d.buyer_name)}</strong> · ความต้องการ ${num(d.round.quantity)} ${esc(unit)}</div>
    ${d.round.delivery_province ? `<div class="detail-line muted">📍 ส่งที่ ${esc(d.round.delivery_address || "")} จ.${esc(d.round.delivery_province)}${d.round.payment_terms ? ` · ชำระเงิน: ${esc(d.round.payment_terms)}` : ""}</div>` : ""}
    <div class="detail-line">${d.totals.own_only ? "รายการของท่าน" : `สั่งจาก ${d.totals.suppliers} ผู้ขาย`}: <strong>${num(d.totals.quantity)} ${esc(unit)}</strong> · มูลค่า <strong>${money(d.totals.amount)} บาท</strong>${d.status !== "active" ? ' · <span class="badge status-declined">ยกเลิกทั้งใบ</span>' : ""}</div>
    <h4 style="margin:12px 0 4px; font-size:14px;">รายการ (ใบสั่งซื้อรายผู้ขาย)</h4>
    ${table(["ใบสั่งซื้อ / ผู้ขาย", `ปริมาณ (${esc(unit)})`, "ราคา (บาท)", "มูลค่า (บาท)", "เงื่อนไขที่ตกลง", "การจองสต็อก", ""], rows)}
    <div class="muted" style="font-size:12px;">จองสต็อกล็อตถึงวันสิ้นสุดส่งมอบ + ${d.reservation_grace_days} วัน · เลยกำหนดยังส่งไม่ครบ = ปล่อยยอดจองคืนสต็อก (ยังส่งได้ถ้ามีสต็อก) · ขยายช่วงส่งมอบผ่านคำขอแก้ไข = จองใหม่</div>
    <div id="mpoAmendForm"></div>
    <h4 style="margin:16px 0 4px; font-size:14px;">คำขอแก้ไขใบสั่งซื้อ (${d.amendments.length})</h4>
    <div class="muted" style="font-size:12px;">ฝ่ายหนึ่งขอ อีกฝ่ายอนุมัติ — ไม่มีการอนุมัติอัตโนมัติ · อนุมัติแล้วได้เวอร์ชันใหม่ของใบสั่งซื้อหลัก</div>
    ${amd || '<div class="detail-line muted">ยังไม่มีคำขอแก้ไข</div>'}
    <h4 style="margin:16px 0 4px; font-size:14px;">ประวัติเวอร์ชัน</h4>
    ${table(["เวอร์ชัน", "การเปลี่ยนแปลง", "เมื่อ", ""], d.versions.map((v) => [`<strong>v${v.version}</strong>`, esc(v.change_note || ""), dt(v.created_at),
    `<a class="btn btn-ghost btn-sm" href="po.html?id=${encodeURIComponent(d.master_id)}&v=${v.version}" target="_blank" rel="noopener">ดูสำเนา</a>`]))}
  </div>`;
}

document.addEventListener("click", async (ev) => {
  const t = ev.target;
  const open = t.closest("[data-mpo-open]");
  if (open) { await openMasterPo(open.dataset.mpoOpen); return; }
  if (!MPO_CUR) return;
  const d = MPO_CUR;
  const unit = d.round.quantity_unit;
  const reload = async () => { await openMasterPo(d.master_id); loadMasterPos(); };
  if (t.closest("[data-mpo-close]")) { MPO_CUR = null; document.getElementById("mpoDetail").innerHTML = ""; return; }
  const am = t.closest("[data-mpo-amend]");
  if (am) {
    const l = d.lines.find((x) => x.allocation_id === am.dataset.mpoAmend);
    const base = { quantity: l.quantity, unit_price: l.unit_price, ...l.terms };
    MPO_DRAFT = { allocationId: l.allocation_id, base };
    const box = document.getElementById("mpoAmendForm");
    box.innerHTML = `<div class="rt-sub" style="margin-top:10px;">
      <h4>✏️ ขอแก้ไข ${esc(l.po_number)} (${esc(l.supplier_name)}) — แก้เฉพาะช่องที่ต้องการ</h4>
      ${termsForm("mpa", base, unit)}
      <div class="field" style="margin-top:6px;"><label><input type="checkbox" id="mpaCancel" style="width:auto;"> ขอยกเลิกรายการนี้ทั้งหมด (ได้เฉพาะรายการที่ยังไม่ส่งและไม่มีใบแจ้งหนี้)</label></div>
      <div class="field"><input type="text" maxlength="1000" id="mpaReason" placeholder="เหตุผลการขอแก้ไข (จำเป็น)"></div>
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" id="mpaReview">ตรวจสอบคำขอ…</button><button type="button" class="btn btn-ghost btn-sm" data-ng-cancel="1">ยกเลิก</button></div>
      <div id="mpaConfirm"></div></div>`;
    box.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  if (t.id === "mpaReview" && MPO_DRAFT) {
    const cancel = document.getElementById("mpaCancel").checked;
    const reason = document.getElementById("mpaReason").value.trim();
    if (reason.length < 5) { toast(MPO_ERR.reason_required, true); return; }
    const changes = cancel ? {} : collect("mpa", MPO_DRAFT.base);
    if (!cancel && !Object.keys(changes).length) { toast(NG_ERR.no_change, true); return; }
    Object.assign(MPO_DRAFT, { cancel, reason, changes });
    document.getElementById("mpaConfirm").innerHTML = cancel
      ? `<div class="rt-sub" style="border-color:#e6c96b; background:#fffaf0; margin-top:8px;"><strong>ยืนยันขอยกเลิกรายการนี้? อีกฝ่ายต้องอนุมัติก่อนจึงมีผล</strong>
          <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-mpa-send="1">ยืนยันส่งคำขอ</button><button type="button" class="btn btn-ghost btn-sm" data-ng-cancel="1">แก้ไข</button></div></div>`
      : confirmBox("ยืนยันส่งคำขอแก้ไข? อีกฝ่ายต้องอนุมัติก่อนจึงมีผล", changes, MPO_DRAFT.base, unit, 'data-mpa-send="1"', "ยืนยันส่งคำขอ");
    return;
  }
  if (t.closest("[data-mpa-send]") && MPO_DRAFT && MPO_DRAFT.reason) {
    const body = MPO_DRAFT.cancel ? { allocation_id: MPO_DRAFT.allocationId, kind: "cancel", reason: MPO_DRAFT.reason }
      : { allocation_id: MPO_DRAFT.allocationId, kind: "change", changes: MPO_DRAFT.changes, reason: MPO_DRAFT.reason };
    await run(t, () => API.post(`/ricetrade/master-pos/${d.master_id}/amendments`, body), (r) => `ส่งคำขอ ${r.amendment_no} แล้ว — รออีกฝ่ายอนุมัติ`, reload);
    return;
  }
  const ap = t.closest("[data-mpo-approve]");
  if (ap) {
    const x = d.amendments.find((y) => y.amendment_id === ap.dataset.mpoApprove);
    const box = document.querySelector(`[data-mpo-confirm="${CSS.escape(x.amendment_id)}"]`);
    box.innerHTML = x.kind === "cancel"
      ? `<div class="rt-sub" style="border-color:#e6c96b; background:#fffaf0; margin-top:8px;"><strong>ยืนยันอนุมัติยกเลิก ${esc(x.po_number)}? ยอดจองสต็อกจะคืน และรายการนี้ส่งมอบไม่ได้อีก</strong>
          <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-mpo-approve-ok="${esc(x.amendment_id)}">ยืนยันอนุมัติ</button><button type="button" class="btn btn-ghost btn-sm" data-ng-cancel="1">ยกเลิก</button></div></div>`
      : confirmBox("ยืนยันอนุมัติ? ใบสั่งซื้อรายผู้ขายจะเปลี่ยนทันทีและได้เวอร์ชันใหม่", x.changes, x.previous, unit, `data-mpo-approve-ok="${esc(x.amendment_id)}"`, "ยืนยันอนุมัติ");
    return;
  }
  const ok = t.closest("[data-mpo-approve-ok]");
  if (ok) {
    const id = ok.dataset.mpoApproveOk;
    const note = (document.querySelector(`[data-mpo-note="${CSS.escape(id)}"]`) || {}).value || "";
    await run(ok, () => API.post(`/ricetrade/po-amendments/${id}/respond`, { action: "approve", note: note.trim() }), (r) => `อนุมัติแล้ว — ใบสั่งซื้อหลักเวอร์ชัน ${r.version}`, reload);
    return;
  }
  const rj = t.closest("[data-mpo-reject]");
  if (rj) {
    const id = rj.dataset.mpoReject;
    const note = (document.querySelector(`[data-mpo-note="${CSS.escape(id)}"]`) || {}).value || "";
    await run(rj, () => API.post(`/ricetrade/po-amendments/${id}/respond`, { action: "reject", note: note.trim() }), "บันทึกไม่อนุมัติแล้ว", reload);
    return;
  }
  const wd = t.closest("[data-mpo-withdraw]");
  if (wd) await run(wd, () => API.post(`/ricetrade/po-amendments/${wd.dataset.mpoWithdraw}/withdraw`, {}), "ถอนคำขอแล้ว", reload);
});
