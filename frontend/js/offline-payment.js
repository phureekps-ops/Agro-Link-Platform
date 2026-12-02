/**
 * บันทึกการจ่ายเงินนอกระบบ (โอนจริงผ่านธนาคาร + หลักฐาน → ผู้รับเงินยืนยัน)
 * ใช้ร่วมกันในแดชบอร์ดสหกรณ์ / ผู้ขายปัจจัยการผลิต / ผู้ซื้อ — backend/src/routes/offlinePayment.js
 *
 *   AgroLinkOfflinePay.load(api)                       → โหลดรายการแจ้งโอนของฉัน (เรียกก่อน render)
 *   AgroLinkOfflinePay.invoiceHtml(invoice, isIssuer)  → ส่วนแจ้งโอน/ยืนยันใต้ใบแจ้งหนี้
 *   AgroLinkOfflinePay.settlementHtml(gbId, data, unit)    → ตารางส่วนแบ่งต้นทุนรวมออเดอร์ (data = GET /settlement)
 *   AgroLinkOfflinePay.bind(container, { api, toast, reload })  → ผูกปุ่มทั้งหมดใน container
 *
 * api = AgroLinkCoopAPI / AgroLinkInputSupplierAPI / AgroLinkBuyerAPI (มี get, post, getSession)
 */
window.AgroLinkOfflinePay = (() => {
  const MAX_FILE = 3.5 * 1024 * 1024; // base64 แล้วยังต่ำกว่า body limit 5MB ของ backend
  let byInvoice = {};
  let byId = {};

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (n) => Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dateTh = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" }) : "-");
  const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

  const STATUS = {
    reported: ["รอผู้รับเงินยืนยัน", "status-pending"],
    confirmed: ["ผู้รับเงินยืนยันแล้ว", "status-approved"],
    rejected: ["ผู้รับเงินแจ้งว่าไม่พบยอดโอน", "status-declined"],
  };
  const LINE_STATUS = {
    pending: ["รอโอน", "status-pending"],
    failed: ["ตัดบัญชีในระบบไม่สำเร็จ — โอนนอกระบบได้", "status-declined"],
    paid: ["จ่ายแล้ว", "status-approved"],
  };
  const ERR = {
    evidence_required: "ต้องแนบลิงก์หลักฐานหรือไฟล์สลิปอย่างน้อย 1 อย่าง",
    invalid_evidence_url: "ลิงก์หลักฐานต้องขึ้นต้นด้วย https://",
    invalid_paid_on: "วันที่โอนไม่ถูกต้อง",
    paid_on_in_future: "วันที่โอนต้องไม่เกินวันนี้",
    paid_on_too_old: "วันที่โอนเก่าเกิน 1 ปี",
    invalid_bank_ref: "กรอกเลขอ้างอิงการโอน (2–120 ตัวอักษร)",
    unsupported_content_type: "ไฟล์ต้องเป็น JPG, PNG, WEBP หรือ PDF",
    content_type_mismatch: "ชนิดไฟล์ไม่ตรงกับเนื้อไฟล์",
    file_too_large: "ไฟล์ใหญ่เกินไป",
    empty_file: "ไฟล์ว่างเปล่า",
    offline_payment_already_reported: "มีการแจ้งโอนรายการนี้อยู่แล้ว (รอยืนยัน/ยืนยันแล้ว)",
    invoice_not_payable: "ใบแจ้งหนี้นี้ไม่อยู่ในสถานะรอชำระแล้ว",
    settlement_line_not_payable: "ส่วนแบ่งนี้จ่ายแล้ว",
    offline_payment_already_decided: "รายการนี้ถูกตรวจไปแล้ว",
    reason_required: "กรุณาระบุเหตุผล",
  };
  const errText = (err) => {
    const b = err && err.body;
    if (b && b.detail) return b.detail;
    const code = (b && b.error) || (err && err.message);
    return ERR[code] || code || "เกิดข้อผิดพลาด";
  };

  async function load(api) {
    try {
      const rows = await api.get("/procurement/offline-payments/mine");
      byInvoice = {};
      byId = {};
      (rows || []).forEach((p) => {
        byId[p.payment_id] = p;
        // แถวเรียงล่าสุดก่อน → เก็บรายการแรกของแต่ละใบแจ้งหนี้
        if (p.invoice_id && !byInvoice[p.invoice_id]) byInvoice[p.invoice_id] = p;
      });
    } catch (e) {
      // ยังไม่รัน migration หรือโหลดไม่สำเร็จ → ซ่อนส่วนนี้ ไม่ให้ทั้งหน้าพัง
      byInvoice = {};
      byId = {};
    }
  }

  function evidenceHtml(p) {
    const parts = [];
    if (p.evidence_url) parts.push(`<a href="${esc(p.evidence_url)}" target="_blank" rel="noopener noreferrer">เปิดลิงก์หลักฐาน</a>`);
    if (p.has_file) parts.push(`<a href="#" data-op-evidence="${esc(p.payment_id)}">ดูไฟล์สลิป${p.evidence_file_name ? ` (${esc(p.evidence_file_name)})` : ""}</a>`);
    return parts.join(" · ");
  }

  /** p = แถวแจ้งโอน (ฟิลด์จาก /offline-payments/mine หรือ offline_* จาก /settlement) */
  function statusHtml(p, canDecide) {
    const [label, cls] = STATUS[p.status] || [p.status, "status-pending"];
    return `
      <div class="detail-line" style="margin-top:6px;">
        💵 แจ้งโอนนอกระบบ <span class="badge ${cls}">${esc(label)}</span>
        — โอนวันที่ ${dateTh(p.paid_on)} · อ้างอิง ${esc(p.bank_ref)}${p.amount ? ` · ${money(p.amount)} บาท` : ""}
      </div>
      ${evidenceHtml(p) ? `<div class="detail-line muted">${evidenceHtml(p)}</div>` : ""}
      ${p.note ? `<div class="detail-line muted">หมายเหตุผู้โอน: ${esc(p.note)}</div>` : ""}
      ${p.decision_note ? `<div class="detail-line muted">${p.status === "rejected" ? "เหตุผลจากผู้รับเงิน" : "หมายเหตุผู้รับเงิน"}: ${esc(p.decision_note)}</div>` : ""}
      ${canDecide && p.status === "reported" ? `
        <div class="action-row">
          <button type="button" class="btn btn-approve btn-sm" data-op-confirm="${esc(p.payment_id)}">ยืนยันได้รับเงินแล้ว</button>
          <button type="button" class="btn btn-decline btn-sm" data-op-reject="${esc(p.payment_id)}">ไม่พบยอดโอน</button>
        </div>
        <p style="font-size:12px; color:var(--gray-500); margin:4px 0 0;">ตรวจยอดเข้าบัญชีธนาคารของท่านก่อนกดยืนยัน — ยืนยันแล้วระบบจะปิดรายการนี้เป็น "ชำระแล้ว" และย้อนกลับไม่ได้</p>
      ` : ""}
    `;
  }

  /** ปุ่ม + ฟอร์มแจ้งโอน — target: "invoice:<id>" หรือ "line:<groupBuyId>:<lineId>" */
  function reportFormHtml(target, amount, buttonLabel) {
    const key = esc(target);
    return `
      <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-op-toggle="${key}">${esc(buttonLabel || "แจ้งโอนนอกระบบ (โอนผ่านธนาคารแล้ว)")}</button></div>
      <div class="sub-panel" data-op-form="${key}" hidden style="margin-top:8px; padding:10px; border:1px dashed var(--gray-300); border-radius:8px;">
        <div class="detail-line" style="font-weight:700;">แจ้งโอนเงินนอกระบบ — ยอด ${money(amount)} บาท</div>
        <p style="font-size:12px; color:var(--gray-500); margin:2px 0 8px;">โอนเงินจริงผ่านธนาคารก่อน แล้วกรอกข้อมูลการโอนพร้อมแนบหลักฐาน ผู้รับเงินจะตรวจยอดและกดยืนยัน</p>
        <div class="form-grid">
          <div class="field"><label>วันที่โอน</label><input type="date" data-op-paid-on max="${todayBkk()}" value="${todayBkk()}" /></div>
          <div class="field"><label>เลขอ้างอิงการโอน / ธนาคาร</label><input type="text" data-op-bank-ref maxlength="120" placeholder="เช่น KTB 0012345678" /></div>
          <div class="field full"><label>ลิงก์หลักฐาน (https://) — ถ้ามี</label><input type="url" data-op-url maxlength="500" placeholder="https://..." /></div>
          <div class="field full"><label>หรือแนบไฟล์สลิป (JPG, PNG, WEBP, PDF ไม่เกิน 3.5 MB)</label><input type="file" data-op-file accept="image/jpeg,image/png,image/webp,application/pdf" /></div>
          <div class="field full"><label>หมายเหตุ (ถ้ามี)</label><input type="text" data-op-note maxlength="1000" /></div>
        </div>
        <div class="action-row"><button type="button" class="btn btn-approve btn-sm" data-op-submit="${key}">ส่งแจ้งโอน</button></div>
      </div>
    `;
  }

  function invoiceHtml(invoice, isIssuer) {
    if (!invoice) return "";
    const p = byInvoice[invoice.invoice_id];
    if (invoice.status === "paid") {
      return p && p.status === "confirmed"
        ? `<div class="detail-line muted" style="margin-top:4px;">ชำระนอกระบบ (โอนผ่านธนาคาร) · ${dateTh(p.paid_on)} · อ้างอิง ${esc(p.bank_ref)}${evidenceHtml(p) ? ` · ${evidenceHtml(p)}` : ""}</div>`
        : "";
    }
    if (invoice.status !== "issued") return "";
    const parts = [];
    if (p) parts.push(statusHtml(p, !isIssuer && p.is_payee));
    if (isIssuer && (!p || p.status === "rejected")) {
      parts.push(reportFormHtml(`invoice:${invoice.invoice_id}`, invoice.amount, p ? "แจ้งโอนใหม่พร้อมหลักฐาน" : null));
    }
    return parts.join("");
  }

  function settlementHtml(groupBuyId, data, unit) {
    if (!data || !data.plan) return "";
    const { plan, lines, isLead } = data;
    const modeLabel = plan.settlement_mode === "offline" ? "โอนนอกระบบ (ผ่านธนาคาร)" : "ตัดบัญชีในระบบ";
    const head = `
      <div class="detail-line" style="font-weight:700; margin-top:6px;">
        ส่วนแบ่งต้นทุน — ${modeLabel} · ยอดใบแจ้งหนี้ ${money(plan.total_amount)} บาท
        <span class="badge ${plan.status === "distributed" ? "status-approved" : "status-pending"}">${plan.status === "distributed" ? "ครบทุกรายแล้ว" : "รอจ่ายส่วนแบ่ง"}</span>
      </div>
      ${isLead && plan.status !== "distributed" ? `<div class="detail-line muted">สหกรณ์ผู้ร่วมรอบโอนส่วนแบ่งเข้าบัญชีธนาคารของท่าน แล้วแจ้งโอนในระบบ — ท่านตรวจยอดและกดยืนยันทีละราย</div>` : ""}
    `;
    if (!lines || lines.length === 0) return `${head}<div class="detail-line muted">ไม่มีสหกรณ์อื่นที่ต้องจ่ายส่วนแบ่ง</div>`;
    const rows = lines.map((l) => {
      const [label, cls] = LINE_STATUS[l.status] || [l.status, "status-pending"];
      const op = l.offline_payment_id ? {
        payment_id: l.offline_payment_id, status: l.offline_status, paid_on: l.offline_paid_on, bank_ref: l.offline_bank_ref,
        evidence_url: l.offline_evidence_url, has_file: l.offline_has_file, decision_note: l.offline_decision_note,
      } : null;
      const payable = ["pending", "failed"].includes(l.status);
      const canReport = !isLead && payable && (!op || op.status === "rejected");
      return `
        <div style="border-top:1px solid var(--gray-200); padding:8px 0;">
          <div class="detail-line">
            <strong>${esc(l.org_name)}</strong> — ${Number(l.requested_qty).toLocaleString("th-TH")} ${esc(unit || "หน่วย")} (${Number(l.share_percent).toLocaleString("th-TH")}%)
            · <strong>${money(l.amount)} บาท</strong> <span class="badge ${cls}">${esc(label)}</span>
            ${l.status === "paid" ? `<span class="muted">${l.settled_via === "offline" ? "· โอนนอกระบบ" : "· ตัดบัญชีในระบบ"}</span>` : ""}
          </div>
          ${op && (payable || op.status === "confirmed") ? statusHtml(op, isLead && payable) : ""}
          ${canReport ? reportFormHtml(`line:${groupBuyId}:${l.line_id}`, l.amount, op ? "แจ้งโอนใหม่พร้อมหลักฐาน" : "แจ้งโอนส่วนแบ่งให้หัวขบวน") : ""}
        </div>
      `;
    }).join("");
    return head + rows;
  }

  function readFile(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(new Error("อ่านไฟล์ไม่สำเร็จ"));
      fr.readAsDataURL(file);
    });
  }

  async function openEvidence(api, paymentId) {
    const session = api.getSession();
    // API_BASE เป็นค่าคงที่ระดับ global ใน js/api.js ของแต่ละพอร์ทัล
    // eslint-disable-next-line no-undef
    const res = await fetch(`${API_BASE}/procurement/offline-payments/${encodeURIComponent(paymentId)}/evidence`, {
      headers: session && session.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
    });
    if (!res.ok) throw new Error(`เปิดไฟล์ไม่สำเร็จ (${res.status})`);
    const url = URL.createObjectURL(await res.blob());
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function bind(container, { api, toast, reload }) {
    if (!container || container.dataset.opBound) return;
    container.dataset.opBound = "1";
    const say = (msg, isErr) => (toast ? toast(msg, isErr) : alert(msg));

    container.addEventListener("click", async (e) => {
      const toggle = e.target.closest("[data-op-toggle]");
      const submit = e.target.closest("[data-op-submit]");
      const confirmBtn = e.target.closest("[data-op-confirm]");
      const rejectBtn = e.target.closest("[data-op-reject]");
      const evidence = e.target.closest("[data-op-evidence]");

      if (toggle) {
        const form = container.querySelector(`[data-op-form="${CSS.escape(toggle.dataset.opToggle)}"]`);
        if (form) form.hidden = !form.hidden;
        return;
      }

      if (evidence) {
        e.preventDefault();
        try { await openEvidence(api, evidence.dataset.opEvidence); } catch (err) { say(err.message, true); }
        return;
      }

      if (submit) {
        const target = submit.dataset.opSubmit;
        const form = container.querySelector(`[data-op-form="${CSS.escape(target)}"]`);
        const body = {
          paid_on: form.querySelector("[data-op-paid-on]").value,
          bank_ref: form.querySelector("[data-op-bank-ref]").value.trim(),
          evidence_url: form.querySelector("[data-op-url]").value.trim() || undefined,
          note: form.querySelector("[data-op-note]").value.trim() || undefined,
        };
        const file = form.querySelector("[data-op-file]").files[0];
        if (!body.bank_ref) { say(ERR.invalid_bank_ref, true); return; }
        if (!body.evidence_url && !file) { say(ERR.evidence_required, true); return; }
        if (file && file.size > MAX_FILE) { say("ไฟล์ใหญ่เกิน 3.5 MB — ย่อรูปหรือใช้ลิงก์แทน", true); return; }
        submit.disabled = true;
        try {
          if (file) {
            body.file_base64 = await readFile(file);
            body.content_type = file.type;
            body.file_name = file.name;
          }
          const [kind, a, b] = target.split(":");
          const path = kind === "invoice"
            ? `/procurement/invoices/${a}/offline-payments`
            : `/procurement/group-buys/${a}/settlement/lines/${b}/offline-payments`;
          await api.post(path, body);
          say("ส่งแจ้งโอนแล้ว — รอผู้รับเงินตรวจยอดและยืนยัน");
          if (reload) await reload();
        } catch (err) {
          say(`แจ้งโอนไม่สำเร็จ: ${errText(err)}`, true);
          submit.disabled = false;
        }
        return;
      }

      if (confirmBtn) {
        if (!confirm("ยืนยันว่าตรวจพบยอดเงินเข้าบัญชีธนาคารของท่านครบถ้วนแล้ว? (ย้อนกลับไม่ได้)")) return;
        confirmBtn.disabled = true;
        try {
          await api.post(`/procurement/offline-payments/${confirmBtn.dataset.opConfirm}/confirm`, {});
          say("ยืนยันรับเงินแล้ว");
          if (reload) await reload();
        } catch (err) {
          say(`ยืนยันไม่สำเร็จ: ${errText(err)}`, true);
          confirmBtn.disabled = false;
        }
        return;
      }

      if (rejectBtn) {
        const reason = prompt("ระบุเหตุผล (เช่น ยังไม่พบยอดเข้าบัญชี / ยอดไม่ตรง) — ผู้โอนจะเห็นข้อความนี้และแจ้งโอนใหม่ได้");
        if (reason === null) return;
        if (reason.trim().length < 2) { say(ERR.reason_required, true); return; }
        rejectBtn.disabled = true;
        try {
          await api.post(`/procurement/offline-payments/${rejectBtn.dataset.opReject}/reject`, { reason: reason.trim() });
          say("แจ้งผู้โอนแล้วว่าไม่พบยอดโอน");
          if (reload) await reload();
        } catch (err) {
          say(`ดำเนินการไม่สำเร็จ: ${errText(err)}`, true);
          rejectBtn.disabled = false;
        }
      }
    });
  }

  return { load, invoiceHtml, settlementHtml, bind, errText };
})();
