/**
 * คำขอไฟล์รายชื่อสมาชิก — ใช้ร่วมกันในพอร์ทัลพันธมิตรจังหวัด (/agent/data-exports) และแอดมิน (/admin/data-exports)
 *   AgroLinkExports.mount(el, { api, base, regions: [{ iso, name }], hq, toast, onPending })
 *   ไฟล์ดาวน์โหลดได้หลังผู้อนุมัติอีกคนอนุมัติแล้วเท่านั้น
 */
window.AgroLinkExports = (function () {
  const esc = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); const num = (v) => Number(v || 0).toLocaleString("th-TH");
  const at = (v) => (v ? new Date(v).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" }) : "–");
  const ERR = { export_empty: "ไม่มีสมาชิกที่ยินยอมตามเงื่อนไขนี้", export_too_large: "รายชื่อเกิน 20,000 ราย กรุณาแยกตามจังหวัด", export_duplicate: "มีคำขอแบบเดียวกันรออนุมัติอยู่แล้ว", export_not_approved: "คำขอนี้ยังไม่ได้รับอนุมัติ", export_expired: "คำขอนี้หมดอายุแล้ว กรุณาขอใหม่", export_used: "ดาวน์โหลดครบจำนวนครั้งแล้ว กรุณาขอใหม่",
    export_same_person: "อนุมัติคำขอของตัวเองไม่ได้ ต้องให้ผู้ดูแลอีกคนอนุมัติ", export_decided: "คำขอนี้ตัดสินแล้ว", territory_changed: "เขตจังหวัดเปลี่ยนหลังอนุมัติ ดาวน์โหลดไม่ได้", named_admin_needed: "ต้องเข้าด้วยบัญชีผู้ดูแลรายบุคคลก่อน", export_not_ready: "ระบบขอไฟล์รายชื่อจะเปิดหลังรัน grant_national_member_m8.sql", province_not_assigned: "จังหวัดนี้ไม่อยู่ในเขตของท่าน" };
  const FIELD = { purpose: "วัตถุประสงค์", regions: "จังหวัด", fields: "ข้อมูลที่ต้องใช้", detail: "เหตุผล (อย่างน้อย 10 ตัวอักษร)", note: "เหตุผลที่ไม่อนุมัติ", days: "จำนวนวัน", max_downloads: "จำนวนครั้ง" };
  const msg = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error || e.message] || e.message; };
  const BADGE = { pending: "status-pending", approved: "status-approved", rejected: "status-declined", cancelled: "status-declined", expired: "status-declined", used: "status-active" };
  const CSS = `<style>.dx-fields{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:13.5px}.dx-fields label{display:flex;gap:6px;align-items:center}.dx-fields input{width:auto}.dx-item{border-top:1px solid #eef0ee;padding:12px 0}.dx-item:first-child{border-top:0;padding-top:0}.dx-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}.dx-row input,.dx-row select{max-width:240px;padding:7px 9px;border:1px solid #cfd8d3;border-radius:8px;font:inherit;font-size:13.5px;box-sizing:border-box}</style>`;

  function mount(el, o) {
    let d = null; let busy = false;
    const form = () => ({ purpose: el.querySelector("#dxPurpose").value, detail: el.querySelector("#dxDetail").value, regions: el.querySelector("#dxRegion").value ? [el.querySelector("#dxRegion").value] : [], fields: [...el.querySelectorAll("[data-dxf]:checked")].map((x) => x.dataset.dxf) });
    const item = (x) => `<div class="dx-item"><strong>${esc(x.export_no)}</strong> <span class="badge ${BADGE[x.status]}">${esc(x.status_th)}</span> <span class="muted" style="font-size:12.5px;">${at(x.created_at)}</span>
      <div class="detail-line"><b>${esc(x.purpose_th)}</b> · ${x.all_provinces ? "ทุกจังหวัด" : esc(x.provinces.join(", "))} · ประมาณ ${num(x.estimate)} ราย</div><div class="detail-line">${esc(x.detail)}</div>
      <div class="detail-line muted">ผู้ขอ: ${esc(x.requested_name)}${x.requested_name === x.from ? "" : ` (${esc(x.from)})`} · ข้อมูล: ${x.fields.map((f) => (f.sensitive ? `<b>${esc(f.th)}</b>` : esc(f.th))).join(", ")}</div>
      ${x.decided_at ? `<div class="detail-line muted">${x.status === "rejected" ? "ไม่อนุมัติ" : "อนุมัติ"}โดย ${esc(x.decided_name)} ${at(x.decided_at)}${x.decision_note ? ` — ${esc(x.decision_note)}` : ""}${x.expires_at ? ` · ใช้ได้ถึง ${at(x.expires_at)} · ดาวน์โหลดแล้ว ${x.downloads}/${x.max_downloads} ครั้ง` : ""}</div>` : ""}
      ${x.can_download ? `<div class="dx-row"><button type="button" class="btn btn-primary btn-sm" data-dxget="${x.export_id}" data-no="${esc(x.export_no)}">ดาวน์โหลด Excel</button><span class="muted" style="font-size:12.5px;">เหลือ ${x.max_downloads - x.downloads} ครั้ง</span></div>` : ""}
      ${x.can_cancel ? `<div class="dx-row"><button type="button" class="btn btn-ghost btn-sm" data-dxcancel="${x.export_id}">ยกเลิกคำขอ</button></div>` : ""}
      ${x.can_decide ? `<div class="dx-row" data-dxbox="${x.export_id}"><label class="muted" style="font-size:13px;">ใช้ได้ <select data-k="days">${[1, 3, 7, 14].map((n) => `<option value="${n}"${n === 7 ? " selected" : ""}>${n} วัน</option>`).join("")}</select></label><label class="muted" style="font-size:13px;">โหลดได้ <select data-k="max">${[1, 2, 3, 5].map((n) => `<option value="${n}"${n === 3 ? " selected" : ""}>${n} ครั้ง</option>`).join("")}</select></label>
        <input data-k="note" maxlength="300" placeholder="หมายเหตุ (จำเป็นเมื่อไม่อนุมัติ)" aria-label="หมายเหตุ"><button type="button" class="btn btn-approve btn-sm" data-dxok="1">อนุมัติ</button><button type="button" class="btn btn-decline btn-sm" data-dxok="0">ไม่อนุมัติ</button></div>` : ""}</div>`;
    function render() {
      const wait = d.exports.filter((x) => x.can_decide); const rest = d.exports.filter((x) => !x.can_decide);
      el.innerHTML = `${CSS}${wait.length ? `<div class="section-title" style="font-size:16px;">รอคุณอนุมัติ (${wait.length})</div><div class="panel" id="dxWait">${wait.map(item).join("")}</div>` : ""}
        <div class="panel" style="margin-top:12px;"><strong>ขอไฟล์รายชื่อสมาชิก</strong><div class="detail-line muted">${o.hq ? "ต้องให้ผู้ดูแลอีกคนที่มีหน้าที่ข้อมูลส่วนบุคคลหรือเจ้าของระบบอนุมัติ" : "ได้เฉพาะสมาชิกในจังหวัดที่ยินยอมให้ CEO จังหวัดติดต่อ และต้องให้ส่วนกลางอนุมัติ"} · ไม่มีเลขบัตรประชาชนหรือข้อมูลการเงิน</div>
          <div class="form-grid" style="margin-top:10px;"><div class="field"><label for="dxPurpose">วัตถุประสงค์</label><select id="dxPurpose">${d.purposes.map((p) => `<option value="${p.key}">${esc(p.th)}</option>`).join("")}</select></div>
            <div class="field"><label for="dxRegion">จังหวัด</label><select id="dxRegion">${o.hq ? '<option value="">ทุกจังหวัด</option>' : ""}${o.regions.map((r) => `<option value="${r.iso}">${esc(r.name)}</option>`).join("")}</select></div></div>
          <div class="field"><label for="dxDetail">เหตุผลและวิธีใช้</label><textarea id="dxDetail" rows="2" maxlength="500" placeholder="เช่น โทรเชิญเข้าอบรมวันที่ 15 ม.ค. ที่ศาลากลางจังหวัด"></textarea></div>
          <div class="muted" style="font-size:13px; margin:8px 0 4px;">เลือกเฉพาะข้อมูลที่ต้องใช้</div><div class="dx-fields">${d.fields.map((f) => `<label><input type="checkbox" data-dxf="${f.key}" ${["code", "name"].includes(f.key) ? "checked" : ""}> ${esc(f.th)}${f.sensitive ? " 🔒" : ""}</label>`).join("")}</div>
          <div class="dx-row"><button type="button" class="btn btn-primary btn-sm" id="dxSend">ส่งคำขอ</button><button type="button" class="btn btn-ghost btn-sm" id="dxCount">นับจำนวนก่อน</button><span id="dxN" class="muted" style="font-size:13px;" aria-live="polite"></span></div></div>
        <div class="section-title" style="font-size:16px; margin-top:16px;">คำขอที่ผ่านมา</div><div class="panel" id="dxList">${rest.length ? rest.map(item).join("") : '<div class="detail-line muted">ยังไม่มีคำขอ</div>'}</div>`;
      if (o.onPending) o.onPending(d.pending);
    }
    async function load() { try { d = await o.api.get(o.base); render(); } catch (e) { el.innerHTML = `<div class="panel detail-line muted">${esc(msg(e))}</div>`; } }
    const act = async (fn, done) => { if (busy) return; busy = true; try { await fn(); if (done) o.toast(done); await load(); } catch (e) { o.toast(msg(e), true); } finally { busy = false; } };
    el.onclick = async (e) => {
      const t = e.target;
      if (t.id === "dxSend") act(() => o.api.post(o.base, form()), "ส่งคำขอแล้ว รออนุมัติ");
      else if (t.id === "dxCount") { const n = el.querySelector("#dxN"); try { n.textContent = `ตรงเงื่อนไข ${num((await o.api.post(`${o.base}/preview`, form())).rows)} ราย`; } catch (err) { n.textContent = msg(err); } } else if (t.dataset.dxcancel) act(() => o.api.post(`${o.base}/${t.dataset.dxcancel}/cancel`, {}), "ยกเลิกคำขอแล้ว");
      else if (t.dataset.dxget) act(async () => { const b = await o.api.postBlob(`${o.base}/${t.dataset.dxget}/download`, {}); const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = `agrolink-${t.dataset.no}.xlsx`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }, "ดาวน์โหลดแล้ว");
      else if (t.dataset.dxok) { const b = t.closest("[data-dxbox]"); const v = (k) => b.querySelector(`[data-k="${k}"]`).value; act(() => o.api.post(`${o.base}/requests/${b.dataset.dxbox}/decision`, { approve: t.dataset.dxok === "1", note: v("note"), days: Number(v("days")), max_downloads: Number(v("max")) }), t.dataset.dxok === "1" ? "อนุมัติแล้ว" : "บันทึกว่าไม่อนุมัติแล้ว"); }
    };
    load(); return { load };
  }
  return { mount };
}());
