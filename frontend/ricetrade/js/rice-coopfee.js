// แพ็กเกจพอร์ทัลสหกรณ์ T3 — ค่าธรรมเนียมการขายข้าวของสหกรณ์ (GET /coop-fees · POST /coop-fees/charges/:id/report)
// แสดงในหน้า "ใบแจ้งหนี้ / ชำระเงิน" เฉพาะผู้ขายที่เป็นสหกรณ์ · ยอดเกิดเมื่อใบแจ้งหนี้ค่าข้าวสาร/ข้าวเปลือกชำระครบ ตามอัตราของแพ็กเกจ
// โหลดหลัง js/rice-finance.js (ห่อ loadBilling) · ใช้ API, esc, money, toast จาก js/dashboard.js ตอนเรียกใช้
(function riceCoopFee() {
  const TIER_TH = { free: "ฟรี", pro: "Pro", max: "Max" };
  const ST = { due: ["รอชำระ", "#fff4e0", "#9a5b00"], reported: ["แจ้งโอนแล้ว รอทีมงานยืนยัน", "#e3f0fd", "#1a5fb4"], paid: ["ชำระแล้ว", "#e6f6ea", "#1f7a3a"], waived: ["ยกเว้น", "#eef1ee", "#55615a"] };
  const FORM_TH = { milled: "ข้าวสาร", paddy: "ข้าวเปลือก" };
  const ERR = { invalid_paid_on: "วันที่โอนต้องไม่เกินวันนี้", invalid_bank_ref: "กรอกเลขอ้างอิงการโอน", charge_not_due: "ยอดนี้แจ้งโอนไปแล้ว" };
  const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const pill = (s) => { const x = ST[s] || [s, "#eee", "#333"]; return `<span style="display:inline-block;padding:2px 9px;border-radius:99px;font-size:12px;font-weight:700;background:${x[1]};color:${x[2]};">${esc(x[0])}</span>`; };

  function box() {
    let el = document.getElementById("billCoopFees");
    if (!el) {
      const lists = document.getElementById("billLists");
      if (!lists) return null;
      el = document.createElement("div");
      el.id = "billCoopFees";
      lists.parentNode.insertBefore(el, lists);
      el.addEventListener("click", onClick);
    }
    return el;
  }

  async function load() {
    const el = box();
    if (!el) return;
    let f;
    try { f = await API.get("/coop-fees"); } catch (e) { el.innerHTML = ""; return; } // ไม่ใช่สหกรณ์ = ไม่แสดง
    const r = f.rates;
    el.innerHTML = `
      <div class="rt-sub" style="margin:8px 0 12px;">
        <h4>🌾 ค่าธรรมเนียมการขายข้าวของสหกรณ์ — แพ็กเกจ ${esc(TIER_TH[f.tier] || f.tier)}: <strong>${Number(f.my_rate)}%</strong> ของยอดใบแจ้งหนี้ค่าข้าวที่ชำระครบ</h4>
        <div class="detail-line muted">อัตราตามแพ็กเกจ: ฟรี ${Number(r.free)}% · Pro ${Number(r.pro)}% · Max ${Number(r.max)}% — เสนอขายได้ทุกแพ็กเกจ · ยอดเกิดเมื่อผู้ซื้อชำระครบและท่านยืนยันรับเงิน ·
          ชำระภายใน ${f.due_days} วัน${f.payment_note ? ` · ${esc(f.payment_note)}` : ""}</div>
        <div class="detail-line" style="margin-top:4px;">ยอดค้างชำระ <strong>${money(f.outstanding)} บาท</strong></div>
        ${f.charges.length ? f.charges.map((c) => `
          <div class="rt-sub" data-cf-charge="${esc(c.charge_id)}">
            <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;"><strong>${esc(c.charge_no)} · ใบแจ้งหนี้ ${esc(c.invoice_no)}</strong>${pill(c.status)}</div>
            <div class="detail-line">${esc(FORM_TH[c.product_form] || "")} · ผู้ซื้อ ${esc(c.buyer_name)} · ${money(c.base_amount)} × ${Number(c.fee_percent)}% (แพ็กเกจ ${esc(TIER_TH[c.tier] || c.tier)}) = <strong>${money(c.fee_amount)} บาท</strong> · ครบกำหนด ${esc(c.due_date)}</div>
            ${c.bank_ref ? `<div class="detail-line muted">แจ้งโอน ${esc(c.paid_on || "")} อ้างอิง ${esc(c.bank_ref)}</div>` : ""}
            ${c.decision_note ? `<div class="detail-line muted">ทีมงาน: ${esc(c.decision_note)}</div>` : ""}
            ${c.status === "due" ? `<div class="form-grid">
              <div class="field"><label>วันที่โอน</label><input type="date" max="${today()}" value="${today()}" data-cf="on"></div>
              <div class="field"><label>เลขอ้างอิงการโอน</label><input type="text" maxlength="120" data-cf="ref"></div>
              <div class="field" style="align-self:end;"><button type="button" class="btn btn-primary btn-sm" data-cf-report>แจ้งโอน</button></div>
            </div>` : ""}
          </div>`).join("") : '<div class="detail-line muted">ยังไม่มียอดค่าธรรมเนียม</div>'}
      </div>`;
  }

  async function onClick(e) {
    const b = e.target.closest("[data-cf-report]");
    if (!b) return;
    const card = b.closest("[data-cf-charge]");
    b.disabled = true;
    try {
      await API.post(`/coop-fees/charges/${card.dataset.cfCharge}/report`, { paid_on: card.querySelector('[data-cf="on"]').value, bank_ref: card.querySelector('[data-cf="ref"]').value.trim() });
      toast("แจ้งโอนค่าธรรมเนียมแล้ว — รอทีมงานยืนยัน");
      await load();
    } catch (err) { toast(ERR[err.message] || err.message, true); b.disabled = false; }
  }

  if (typeof loadBilling === "function") {
    const orig = loadBilling;
    // eslint-disable-next-line no-global-assign
    loadBilling = async function loadBillingWithCoopFees(...a) { const r = await orig(...a); await load(); return r; };
  }
}());
