// ============================================================
// การนำทางแบบแถบข้าง (Sidebar) — UI-only, ไม่แตะตรรกะโหลดข้อมูลเดิมด้านล่าง
// นี้เลย เหมือนกับ coop/js/dashboard.js ทุกประการ: ทุก section เดิมยังคง
// ถูกโหลดข้อมูลตามปกติตอนเปิดหน้าเหมือนเดิมทั้งหมด (ดู init() ท้ายไฟล์)
// ปุ่มด้านข้างแค่ show/hide ว่าจะให้ page ไหนแสดงอยู่บนจอเท่านั้น
// ============================================================
const FARMER_PAGE_BREADCRUMB_TH = {
  overview: "ภาพรวมบัญชี",
  memberships: "สมาชิกภาพของฉัน",
  "credit-score": "คะแนนความน่าเชื่อถือ",
  units: "แปลง / หน่วยผลิต",
  contracts: "สัญญา",
  loans: "คำขอสินเชื่อ",
  notifications: "แจ้งเตือนที่ยังไม่อ่าน",
  "group-order": "รวมออเดอร์ซื้อสินค้าเกษตร",
  oae: "ข้อมูลเศรษฐกิจการเกษตร (สศก.)",
  fertilizer: "ปุ๋ยสั่งตัด (ข้อมูลดิน กพด.)",
  agrimap: "เตือนภัยน้ำ/ภูมิอากาศ (Agri-Map)",
  plan: "แพ็กเกจของฉัน",
};

function showFarmerPage(pageKey) {
  document.querySelectorAll("[data-page-content]").forEach((el) => {
    el.style.display = el.dataset.pageContent === pageKey ? "" : "none";
  });
  document.querySelectorAll("[data-page]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.page === pageKey);
  });
  const crumb = document.getElementById("farmerBreadcrumbCurrent");
  if (crumb) crumb.textContent = FARMER_PAGE_BREADCRUMB_TH[pageKey] || pageKey;
  window.scrollTo(0, 0);
}

document.querySelectorAll("[data-page]").forEach((btn) => {
  btn.addEventListener("click", () => showFarmerPage(btn.dataset.page));
});

// 🧪 ปุ๋ยสั่งตัด (ข้อมูลดิน กพด.) — js/farmer-fertilizer.js, mounted on first open
let farmerFertilizerMounted = false;
document.querySelectorAll('[data-page="fertilizer"]').forEach((btn) => btn.addEventListener("click", () => {
  if (farmerFertilizerMounted || !window.AgroLinkFarmerFertilizer) return;
  farmerFertilizerMounted = true;
  window.AgroLinkFarmerFertilizer.mount(document.getElementById("farmerFertilizerHost"));
}));

const toastEl = document.getElementById("toast");
function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.className = "toast show" + (isError ? " error" : "");
  setTimeout(() => { toastEl.className = "toast"; }, 3200);
}

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function thaiDate(iso) {
  if (!iso) return "-";
  return new Date(iso).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function thb(n) {
  return Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2 });
}

// Lookup maps filled in once /farmer/lenders and /farmer/production-units
// have loaded, so loan-application cards (which only carry raw
// lender_org_id / related_unit_id from the backend) can still show a
// human-readable name instead of a bare UUID.
let lenderNameById = {};
let unitLabelById = {};

// ---------- ภาพรวมบัญชี (reporting.v_farmer_360) ----------
function renderSummary(d) {
  document.getElementById("farmerName").textContent = d.full_name || "-";
  document.getElementById("summarySection").innerHTML = `
    <div class="stat-card"><div class="label">แปลง / หน่วยผลิต</div><div class="value">${d.production_units_count || 0}</div></div>
    <div class="stat-card"><div class="label">สัญญาทั้งหมด</div><div class="value">${d.contracts_total || 0}</div><div class="sub">เสร็จสิ้นแล้ว ${d.contracts_completed || 0} สัญญา</div></div>
    <div class="stat-card"><div class="label">คะแนนสินเชื่อล่าสุด</div><div class="value">${d.latest_credit_score !== null && d.latest_credit_score !== undefined ? d.latest_credit_score : "-"} ${d.latest_risk_tier ? `<span class="badge tier-${escapeHtml(d.latest_risk_tier)}">${escapeHtml(d.latest_risk_tier)}</span>` : ""}</div></div>
    <div class="stat-card"><div class="label">ยอดชำระคืนเงินกู้สะสม</div><div class="value" style="font-size:16px;">${thb(d.total_loan_repaid)}</div></div>
    <div class="stat-card"><div class="label">ใบรับรองที่ได้รับ</div><div class="value">${d.certificates_count || 0}</div></div>
    <div class="stat-card"><div class="label">การส่งมอบที่ชำระเงินแล้ว</div><div class="value">${d.deliveries_settled_count || 0}</div></div>
  `;
}

async function refreshSummary() {
  try {
    const d = await AgroLinkAPI.get("/farmer/dashboard");
    renderSummary(d);
  } catch (err) {
    // Dashboard already loaded once successfully to get this far — a
    // transient failure on refresh isn't worth interrupting the user.
  }
}

// ---------- กลุ่มเกษตรกร & ชนิดผลผลิต (self-declared, optional) ----------
// See grant_farmer_group_self_declaration.sql — plain self-declaration,
// not a verified certification; both fields independent and optional
// ("หรือไม่เลือกก็ได้").
async function loadFarmerProfile() {
  try {
    const d = await AgroLinkAPI.get("/farmer/profile");
    document.getElementById("farmerGroupSelect").value = d.farmer_group || "";
    document.getElementById("farmerProduceTypesInput").value = d.produce_types || "";
  } catch (err) {
    // Non-critical section — leave the form at its blank defaults rather
    // than blocking the rest of the overview page on this one field.
  }
}

document.getElementById("farmerProfileSaveBtn").addEventListener("click", async () => {
  const btn = document.getElementById("farmerProfileSaveBtn");
  const resultEl = document.getElementById("farmerProfileResult");
  const farmerGroup = document.getElementById("farmerGroupSelect").value || null;
  const produceTypes = document.getElementById("farmerProduceTypesInput").value.trim() || null;

  btn.disabled = true;
  resultEl.textContent = "";
  try {
    await AgroLinkAPI.put("/farmer/profile", { farmer_group: farmerGroup, produce_types: produceTypes });
    resultEl.textContent = "บันทึกแล้ว";
    resultEl.className = "detail-line";
    toast("บันทึกข้อมูลกลุ่มเกษตรกรแล้ว");
  } catch (err) {
    resultEl.textContent = `บันทึกไม่สำเร็จ: ${escapeHtml(err.message)}`;
    resultEl.className = "detail-line error";
  } finally {
    btn.disabled = false;
  }
});

// ---------- สมาชิกภาพของฉัน (identity.farmer_org_relationship) ----------
// Farmer-facing counterpart to the Farmer 360° View built for organization
// staff (see FARMER_360_ARCHITECTURE.md) — this is deliberately a plain
// read-only list this pass (name + type + joined date), not a consent
// management screen. GET /farmer/memberships only ever returns the
// farmer's OWN active relationships (see farmer.js), so no additional
// filtering is needed here.
const RELATIONSHIP_TYPE_LABEL_TH = {
  CooperativeMember: "สมาชิกสหกรณ์",
  VillageFundMember: "สมาชิกกองทุนหมู่บ้าน",
  LoanCustomer: "ลูกค้าสินเชื่อ",
  Other: "อื่น ๆ",
};
const ORG_TYPE_ICON = {
  Cooperative: "🏢", VillageFund: "🏘️", Lender: "🏦", Bank: "🏦",
};

function membershipCard(m) {
  const icon = ORG_TYPE_ICON[m.org_type] || "🏷️";
  const relLabel = RELATIONSHIP_TYPE_LABEL_TH[m.relationship_type] || m.relationship_type || "-";
  return `
    <div class="item-card" data-org-id="${m.org_id}">
      <div class="row">
        <span class="title">${icon} ${escapeHtml(m.org_name)}</span>
        <span class="badge">${escapeHtml(relLabel)}</span>
      </div>
      <div class="detail-line muted">เป็นสมาชิกตั้งแต่ ${thaiDate(m.joined_at)}${m.member_no ? ` · เลขสมาชิก ${escapeHtml(m.member_no)}` : ""}</div>
    </div>
  `;
}

async function loadMemberships() {
  const el = document.getElementById("membershipsSection");
  try {
    const memberships = await AgroLinkAPI.get("/farmer/memberships");
    if (memberships.length === 0) {
      el.innerHTML = `<div class="empty-state">ยังไม่มีหน่วยงานใดเพิ่มท่านเป็นสมาชิก — เมื่อสหกรณ์ ผู้ปล่อยกู้ หรือกองทุนหมู่บ้านเพิ่มท่านเป็นสมาชิก/ลูกค้า รายชื่อจะแสดงที่นี่</div>`;
      return;
    }
    activeOrgIds = memberships.map((m) => m.org_id);
    el.innerHTML = memberships.map(membershipCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดข้อมูลสมาชิกภาพไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

// ---------- แจ้งการเป็นสมาชิกสหกรณ์/หน่วยงาน (identity.membership_claim) ----------
// เกษตรกรแจ้ง → หน่วยงานยืนยันในพอร์ทัลของตน → ย้ายไปอยู่ใน "สมาชิกภาพของฉัน" ด้านบน
const CLAIM_STATUS_TH = { Pending: ["รอหน่วยงานยืนยัน", "status-pending"], Rejected: ["หน่วยงานไม่ยืนยัน", "status-declined"], Withdrawn: ["ถอนแล้ว", ""] };
const CLAIM_ERR_TH = {
  already_member: "ท่านเป็นสมาชิกหน่วยงานนี้อยู่แล้ว", claim_pending: "มีคำแจ้งถึงหน่วยงานนี้ที่รอยืนยันอยู่แล้ว",
  invalid_organization: "หน่วยงานนี้ใช้ไม่ได้", field_too_long: "เลขสมาชิกยาวเกินไป",
};
let farmerPicker = null;
let activeOrgIds = [];

function claimCard(c) {
  const [label, cls] = CLAIM_STATUS_TH[c.status] || [c.status, ""];
  return `
    <div class="item-card">
      <div class="row"><span class="title">📨 ${escapeHtml(c.org_name)}</span><span class="badge ${cls}">${escapeHtml(label)}</span></div>
      <div class="detail-line muted">แจ้งเมื่อ ${thaiDate(c.created_at)}${c.member_no ? ` · เลขสมาชิกที่แจ้ง ${escapeHtml(c.member_no)}` : ""}</div>
      ${c.status === "Rejected" && c.reject_reason ? `<div class="detail-line">เหตุผล: ${escapeHtml(c.reject_reason)}</div>` : ""}
      ${c.status === "Pending" ? `<div class="action-row"><button type="button" class="btn btn-ghost btn-sm" data-withdraw-claim="${c.claim_id}">ถอนคำแจ้ง</button></div>` : ""}
    </div>`;
}

async function loadMembershipClaims() {
  const el = document.getElementById("membershipClaimsSection");
  if (!el) return;
  try {
    const claims = (await AgroLinkAPI.get("/farmer/membership-claims")).filter((c) => c.status === "Pending" || c.status === "Rejected");
    el.innerHTML = claims.map(claimCard).join("");
    document.getElementById("membershipClaimsWrap").hidden = claims.length === 0;
  } catch (err) {
    el.innerHTML = "";
    document.getElementById("membershipClaimsWrap").hidden = true;
  }
}

if (document.getElementById("farmerMembershipPicker")) {
  farmerPicker = MembershipPicker.mount(document.getElementById("farmerMembershipPicker"), { exclude: () => activeOrgIds });
  document.getElementById("membershipClaimBtn").addEventListener("click", async () => {
    const list = farmerPicker.value();
    if (!list.length) { toast("เลือกหน่วยงานก่อน", true); return; }
    const btn = document.getElementById("membershipClaimBtn");
    btn.disabled = true;
    let ok = 0;
    for (const item of list) {
      try {
        await AgroLinkAPI.post("/farmer/membership-claims", item);
        ok += 1;
      } catch (err) {
        toast(CLAIM_ERR_TH[err.message] || `ส่งคำแจ้งไม่สำเร็จ: ${err.message}`, true);
      }
    }
    btn.disabled = false;
    if (ok) { toast(`ส่งคำแจ้ง ${ok} หน่วยงานแล้ว — รอหน่วยงานยืนยัน`); farmerPicker.clear(); }
    loadMembershipClaims();
  });
  document.getElementById("membershipClaimsSection").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-withdraw-claim]");
    if (!b) return;
    b.disabled = true;
    try {
      await AgroLinkAPI.post(`/farmer/membership-claims/${b.dataset.withdrawClaim}/withdraw`, {});
      toast("ถอนคำแจ้งแล้ว");
    } catch (err) {
      toast(`ถอนไม่สำเร็จ: ${err.message}`, true);
    }
    loadMembershipClaims();
  });
}

// ---------- คะแนนความน่าเชื่อถือทางสินเชื่อ (risk.v_farmer_latest_score) ----------
const FACTOR_META = {
  production_reliability: { label: "ความสม่ำเสมอของการผลิต (ส่งมอบตรงเวลา)", numKey: "on_time" },
  contract_fulfillment: { label: "การปฏิบัติตามสัญญา (สัญญาที่เสร็จสมบูรณ์)", numKey: "completed" },
  loan_repayment: { label: "การชำระคืนเงินกู้ตรงเวลา", numKey: "on_time" },
  delivery_quality: { label: "คุณภาพการส่งมอบผลผลิต (ชำระเงินแล้ว)", numKey: "settled" },
};

function renderFactors(factors) {
  if (!factors) return "";
  const rows = Object.keys(FACTOR_META)
    .filter((key) => factors[key])
    .map((key) => {
      const meta = FACTOR_META[key];
      const f = factors[key];
      const score = Math.round(Number(f.factor_score || 0));
      return `
        <div class="factor-row">
          <div class="factor-label"><span>${escapeHtml(meta.label)}</span><span>${score}%</span></div>
          <div class="factor-bar-track"><div class="factor-bar-fill" style="width:${score}%;"></div></div>
          <div class="detail-line muted">${f[meta.numKey] || 0} จาก ${f.total || 0} รายการ</div>
        </div>
      `;
    })
    .join("");
  const note = factors.insufficient_data
    ? `<div class="detail-line muted">หมายเหตุ: ยังไม่มีข้อมูลกิจกรรมเพียงพอสำหรับบางปัจจัย คะแนนเริ่มต้นจึงถูกตั้งเป็นค่ากลาง</div>`
    : "";
  return rows + note;
}

function renderScoreLatest(latest) {
  const el = document.getElementById("scoreLatestPanel");
  if (!latest) {
    el.innerHTML = `<div class="empty-state">ยังไม่มีคะแนนสินเชื่อ — ระบบจะคำนวณคะแนนเมื่อมีข้อมูลกิจกรรม (แปลง/สัญญา/การชำระเงิน) เพียงพอ</div>`;
    return;
  }
  el.innerHTML = `
    <div style="display:flex; align-items:baseline; gap:10px; margin-bottom:6px;">
      <div style="font-size:32px; font-weight:700; color:var(--green-900);">${latest.score_value}</div>
      <span class="badge tier-${escapeHtml(latest.risk_tier)}">ระดับความเสี่ยง ${escapeHtml(latest.risk_tier)}</span>
    </div>
    <div class="detail-line muted" style="margin-bottom:14px;">คำนวณล่าสุดเมื่อ ${thaiDate(latest.computed_at)}</div>
    ${renderFactors(latest.factors)}
  `;
}

function renderScoreHistory(history) {
  const el = document.getElementById("scoreHistoryPanel");
  if (!history || history.length === 0) {
    el.innerHTML = `<div class="empty-state">ยังไม่มีประวัติคะแนนสินเชื่อ</div>`;
    return;
  }
  el.innerHTML = history
    .map(
      (h) => `
        <div class="item-card">
          <div class="row">
            <span class="title">คะแนน ${h.score_value}</span>
            <span class="badge tier-${escapeHtml(h.risk_tier)}">${escapeHtml(h.risk_tier)}</span>
          </div>
          <div class="detail-line muted">คำนวณเมื่อ ${thaiDate(h.computed_at)}${h.model_version ? ` · รุ่นโมเดล ${escapeHtml(h.model_version)}` : ""}</div>
        </div>
      `
    )
    .join("");
}

async function loadCreditScore() {
  try {
    const { latest, history } = await AgroLinkAPI.get("/farmer/credit-score");
    renderScoreLatest(latest);
    renderScoreHistory(history);
  } catch (err) {
    document.getElementById("scoreLatestPanel").innerHTML = `<div class="empty-state">โหลดคะแนนสินเชื่อไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
    document.getElementById("scoreHistoryPanel").innerHTML = "";
  }
}

// ---------- แปลง / หน่วยผลิต (registry.production_unit) ----------
const UNIT_TYPE_LABEL_TH = { Plot: "แปลงนา/ไร่นา", Pen: "คอกเลี้ยงสัตว์", Pond: "บ่อเลี้ยง", Orchard: "สวนผลไม้" };
const UNIT_STATUS_LABEL_TH = { active: "ใช้งานอยู่", inactive: "ไม่ได้ใช้งาน", under_review: "อยู่ระหว่างตรวจสอบ" };
// under_review has no dedicated badge color in style.css's status- palette —
// falls back to the plain default badge look, which is fine (neutral, not
// alarming, for a state that isn't success or failure).

function unitCard(u) {
  return `
    <div class="item-card" data-unit-id="${u.unit_id}">
      <div class="row">
        <span class="title">${escapeHtml(UNIT_TYPE_LABEL_TH[u.unit_type] || u.unit_type)} — ${escapeHtml(u.commodity_code || "ไม่ระบุพืช/สัตว์")}</span>
        <span class="badge status-${escapeHtml(u.status)}">${escapeHtml(UNIT_STATUS_LABEL_TH[u.status] || u.status)}</span>
      </div>
      <div class="detail-line">พื้นที่ ${Number(u.area_rai || 0).toLocaleString("th-TH")} ไร่</div>
      <div class="detail-line muted">ขึ้นทะเบียนเมื่อ ${thaiDate(u.registration_date)}</div>
    </div>
  `;
}

let farmerUnits = [];

function populateLoanUnitSelect() {
  const select = document.getElementById("loanUnit");
  if (farmerUnits.length === 0) {
    select.innerHTML = `<option value="">-- ยังไม่มีแปลง/หน่วยผลิตที่ลงทะเบียนไว้ --</option>`;
    select.disabled = true;
    return;
  }
  select.disabled = false;
  select.innerHTML =
    `<option value="">-- เลือกแปลง/หน่วยผลิต --</option>` +
    farmerUnits
      .map(
        (u) =>
          `<option value="${u.unit_id}">${escapeHtml(UNIT_TYPE_LABEL_TH[u.unit_type] || u.unit_type)} — ${escapeHtml(u.commodity_code || "ไม่ระบุพืช/สัตว์")} (${Number(u.area_rai || 0).toLocaleString("th-TH")} ไร่)</option>`
      )
      .join("");
}

async function loadUnits() {
  const el = document.getElementById("unitsSection");
  try {
    farmerUnits = await AgroLinkAPI.get("/farmer/production-units");
    unitLabelById = Object.fromEntries(
      farmerUnits.map((u) => [u.unit_id, `${UNIT_TYPE_LABEL_TH[u.unit_type] || u.unit_type} — ${u.commodity_code || "ไม่ระบุพืช/สัตว์"}`])
    );
    if (farmerUnits.length === 0) {
      el.innerHTML = `<div class="empty-state">ยังไม่มีแปลง/หน่วยผลิตที่ลงทะเบียนไว้</div>`;
    } else {
      el.innerHTML = farmerUnits.map(unitCard).join("");
    }
    populateLoanUnitSelect();
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดข้อมูลแปลง/หน่วยผลิตไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

// ---------- สัญญา (contract.contract) ----------
const CONTRACT_STATUS_LABEL_TH = {
  draft: "ร่าง", pending_signature: "รอลงนาม", active: "ดำเนินอยู่",
  completed: "เสร็จสิ้น", terminated: "ยกเลิก", breached: "ผิดสัญญา",
};

function contractCard(c) {
  const money = c.principal_amount !== null && c.principal_amount !== undefined
    ? `เงินต้น ${thb(c.principal_amount)} ${escapeHtml(c.currency || "THB")}`
    : c.agreed_quantity !== null && c.agreed_quantity !== undefined
    ? `ปริมาณ ${Number(c.agreed_quantity).toLocaleString("th-TH")} ${escapeHtml(c.quantity_unit || "")} @ ${thb(c.agreed_unit_price)} ${escapeHtml(c.currency || "THB")}`
    : "";
  return `
    <div class="item-card" data-contract-id="${c.contract_id}">
      <div class="row">
        <span class="title">สัญญา ${escapeHtml(c.contract_type || "-")}</span>
        <span class="badge status-${escapeHtml(c.status)}">${escapeHtml(CONTRACT_STATUS_LABEL_TH[c.status] || c.status)}</span>
      </div>
      ${money ? `<div class="detail-line">${money}</div>` : ""}
      <div class="detail-line muted">มีผล ${thaiDate(c.effective_date)} ถึง ${thaiDate(c.expiry_date)}</div>
      ${c.terms_summary ? `<div class="detail-line muted">${escapeHtml(c.terms_summary)}</div>` : ""}
      <div class="detail-line muted">สร้างเมื่อ ${thaiDate(c.created_at)}</div>
    </div>
  `;
}

async function loadContracts() {
  const el = document.getElementById("contractsSection");
  try {
    const contracts = await AgroLinkAPI.get("/farmer/contracts");
    if (contracts.length === 0) {
      el.innerHTML = `<div class="empty-state">ยังไม่มีสัญญา</div>`;
      return;
    }
    el.innerHTML = contracts.map(contractCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดสัญญาไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

// ---------- คำขอสินเชื่อ (underwriting.loan_application) ----------
const APPLICATION_STATUS_LABEL_TH = {
  pending: "รอการประเมินอัตโนมัติ",
  manual_review: "รอตรวจสอบโดยผู้ปล่อยกู้",
  approved: "อนุมัติเบื้องต้นแล้ว (รอแปลงเป็นสัญญา)",
  declined: "ปฏิเสธแล้ว",
  converted: "แปลงเป็นสัญญาแล้ว",
};

function applicationCard(a) {
  const lenderName = lenderNameById[a.lender_org_id] || a.lender_org_id;
  const unitLabel = unitLabelById[a.related_unit_id] || a.related_unit_id;
  return `
    <div class="item-card" data-application-id="${a.application_id}">
      <div class="row">
        <span class="title">${escapeHtml(lenderName)} — ${escapeHtml(a.purpose || "ไม่ระบุวัตถุประสงค์")}</span>
        <span class="badge status-${escapeHtml(a.status)}">${escapeHtml(APPLICATION_STATUS_LABEL_TH[a.status] || a.status)}</span>
      </div>
      <div class="detail-line">ขอสินเชื่อ ${thb(a.requested_amount)} บาท${a.approved_amount ? ` · อนุมัติจริง ${thb(a.approved_amount)} บาท` : ""}</div>
      <div class="detail-line muted">สำหรับ: ${escapeHtml(unitLabel)}</div>
      ${a.risk_tier_at_decision ? `<div class="detail-line">ระดับความเสี่ยง ณ วันตัดสินใจ: <span class="badge tier-${escapeHtml(a.risk_tier_at_decision)}">${escapeHtml(a.risk_tier_at_decision)}</span></div>` : ""}
      ${a.decision_reason ? `<div class="detail-line muted">เหตุผล: ${escapeHtml(a.decision_reason)}</div>` : ""}
      ${a.contract_id ? `<div class="detail-line muted">แปลงเป็นสัญญาแล้ว (ดูรายละเอียดในส่วน "สัญญา" ด้านบน)</div>` : ""}
      <div class="detail-line muted">ยื่นคำขอเมื่อ ${thaiDate(a.created_at)}${a.decided_at ? " · ตัดสินใจเมื่อ " + thaiDate(a.decided_at) : ""}</div>
    </div>
  `;
}

async function loadLoanApplications() {
  const el = document.getElementById("loansSection");
  try {
    const apps = await AgroLinkAPI.get("/farmer/loan-applications");
    if (apps.length === 0) {
      el.innerHTML = `<div class="empty-state">ยังไม่มีคำขอสินเชื่อ</div>`;
      return;
    }
    el.innerHTML = apps.map(applicationCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดคำขอสินเชื่อไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

async function loadLenders() {
  const select = document.getElementById("loanLender");
  try {
    const lenders = await AgroLinkAPI.get("/farmer/lenders");
    lenderNameById = Object.fromEntries(lenders.map((l) => [l.org_id, l.org_name]));
    if (lenders.length === 0) {
      select.innerHTML = `<option value="">-- ยังไม่มีผู้ให้สินเชื่อในระบบ --</option>`;
      select.disabled = true;
      return;
    }
    select.disabled = false;
    select.innerHTML =
      `<option value="">-- เลือกผู้ให้สินเชื่อ --</option>` +
      lenders.map((l) => `<option value="${l.org_id}">${escapeHtml(l.org_name)}</option>`).join("");
  } catch (err) {
    select.innerHTML = `<option value="">-- โหลดรายชื่อผู้ให้สินเชื่อไม่สำเร็จ --</option>`;
    select.disabled = true;
  }
}

const loanForm = document.getElementById("loanForm");
const loanUnitSelect = document.getElementById("loanUnit");
const loanLenderSelect = document.getElementById("loanLender");
const loanAmountInput = document.getElementById("loanAmount");
const loanPurposeInput = document.getElementById("loanPurpose");
const loanSubmitBtn = document.getElementById("loanSubmitBtn");

const LOAN_SUBMIT_ERROR_TH = {
  missing_required_fields: "กรุณาเลือกแปลง/หน่วยผลิต ผู้ให้สินเชื่อ และระบุวงเงินที่ขอ",
};

loanForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const relatedUnitId = loanUnitSelect.value;
  const lenderOrgId = loanLenderSelect.value;
  const requestedAmount = Number(loanAmountInput.value);
  const purpose = loanPurposeInput.value.trim();

  if (!relatedUnitId || !lenderOrgId || !requestedAmount || requestedAmount <= 0) {
    toast("กรุณาเลือกแปลง/หน่วยผลิต ผู้ให้สินเชื่อ และระบุวงเงินที่ขอให้ครบถ้วน", true);
    return;
  }

  loanSubmitBtn.disabled = true;
  try {
    const decision = await AgroLinkAPI.post("/farmer/loan-applications", {
      lender_org_id: lenderOrgId,
      related_unit_id: relatedUnitId,
      requested_amount: requestedAmount,
      purpose: purpose || undefined,
    });
    const statusLabel = APPLICATION_STATUS_LABEL_TH[decision.status] || decision.status;
    toast(`ส่งคำขอสินเชื่อเรียบร้อยแล้ว — สถานะ: ${statusLabel}`);
    loanForm.reset();
    await Promise.all([loadLoanApplications(), refreshSummary()]);
  } catch (err) {
    toast(LOAN_SUBMIT_ERROR_TH[err.message] || "ส่งคำขอสินเชื่อไม่สำเร็จ: " + err.message, true);
  } finally {
    loanSubmitBtn.disabled = false;
  }
});

// ---------- การแจ้งเตือนที่ยังไม่อ่าน (notification.v_unread_notifications) ----------
const SEVERITY_LABEL_TH = { critical: "วิกฤต", warning: "คำเตือน", info: "แจ้งเพื่อทราบ" };

function notificationCard(n) {
  return `
    <div class="item-card">
      <div class="row">
        <span class="title">${escapeHtml(n.event_type)}</span>
        <span class="badge sev-${escapeHtml(n.severity || "info")}">${escapeHtml(SEVERITY_LABEL_TH[n.severity] || n.severity || "-")}</span>
      </div>
      <div class="detail-line">${escapeHtml(n.message)}</div>
      <div class="detail-line muted">${thaiDate(n.created_at)}</div>
    </div>
  `;
}

async function loadNotifications() {
  const el = document.getElementById("notificationsSection");
  try {
    const notifications = await AgroLinkAPI.get("/farmer/notifications");
    if (notifications.length === 0) {
      el.innerHTML = `<div class="empty-state">ไม่มีการแจ้งเตือนที่ยังไม่อ่าน</div>`;
      return;
    }
    el.innerHTML = notifications.map(notificationCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดการแจ้งเตือนไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

// ---------- ข้อมูลเศรษฐกิจการเกษตร (สศก.) — GET /farmer/oae/datasets, read-only ----------
// Mirrors coop/js/dashboard.js's own loadOaeDatasets() exactly — see
// grant_oae_data_portal.sql / src/routes/oae.js for the full oae.* schema.
function oaeDatasetCard(d) {
  const pricesHtml = (d.recent_prices || []).length === 0
    ? `<div class="detail-line muted">ยังไม่มีข้อมูลราคาที่เจ้าหน้าที่ สศก. บันทึกไว้</div>`
    : d.recent_prices.map((p) => `
        <div class="detail-line">${escapeHtml(p.commodity_name_th)}: ${Number(p.price_value).toLocaleString("th-TH", { minimumFractionDigits: 2 })} ${escapeHtml(p.unit)} <span class="muted">(ณ ${thaiDate(p.price_date)})</span></div>
      `).join("");
  return `
    <div class="item-card">
      <div class="row"><span class="title">${escapeHtml(d.dataset_name_th)}</span></div>
      ${d.description ? `<div class="detail-line muted">${escapeHtml(d.description)}</div>` : ""}
      <div class="detail-line muted">ความถี่ในการอัปเดต: ${escapeHtml(d.update_frequency_th || "-")}</div>
      <div style="margin-top:8px;">${pricesHtml}</div>
    </div>
  `;
}

async function loadOaeDatasets() {
  const el = document.getElementById("oaeDatasetsSection");
  try {
    const datasets = await AgroLinkAPI.get("/farmer/oae/datasets");
    el.innerHTML = datasets.length === 0
      ? `<div class="empty-state">ขณะนี้ สศก. ยังไม่ได้เปิดแบ่งปันข้อมูลให้พอร์ทัลเกษตรกร</div>`
      : datasets.map(oaeDatasetCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดข้อมูลจาก สศก. ไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

// ---------- เตือนภัยน้ำ/ภูมิอากาศ (Agri-Map) — GET /farmer/agrimap/alerts, read-only ----------
// P3 ของ RAP-T readiness roadmap — ดู backend/db/grant_agrimap_water_
// climate_adapter.sql สำหรับที่มา/ข้อจำกัด (ป้อนด้วยมือโดย Platform Ops
// จนกว่าจะมี API จริงจาก LDD/กรมชลประทาน). ไม่มีคำเตือน (แปลว่า farmer ยัง
// ไม่ได้ลงทะเบียน region_code หรือพื้นที่ของตนไม่มีคำเตือน) ไม่ใช่ error —
// backend คืนลิสต์ว่างในทั้งสองกรณี.
const AGRIMAP_SEVERITY_LABEL_TH = { critical: "วิกฤต", high: "สูง", medium: "กลาง", low: "ต่ำ", info: "ทราบไว้" };
const AGRIMAP_SEVERITY_SEV_CLASS = {
  critical: "sev-critical", high: "sev-warning", medium: "sev-warning", low: "sev-info", info: "sev-info",
};
const AGRIMAP_RISK_TYPE_LABEL_TH = {
  water_level: "ระดับน้ำ", flood_risk: "เสี่ยงน้ำท่วม", drought_risk: "เสี่ยงภัยแล้ง",
  rainfall_forecast: "พยากรณ์ฝน", irrigation_schedule: "แผนส่งน้ำชลประทาน",
  soil_water_suitability: "ความเหมาะสมดิน-น้ำ (Agri-Map)", other: "อื่นๆ",
};

function agrimapAlertAreaLabel(a) {
  const province = TH_PROVINCES.find(([code]) => code === a.province_code);
  const provinceName = province ? province[1] : a.province_code;
  if (!a.district_code) return `${provinceName} (ทั้งจังหวัด)`;
  const district = TH_DISTRICTS.find(([code]) => code === a.district_code);
  const districtName = district ? district[1] : a.district_code;
  return `${districtName}, ${provinceName}`;
}

function agrimapAlertCard(a) {
  const sevClass = AGRIMAP_SEVERITY_SEV_CLASS[a.severity_level] || "sev-info";
  const sevLabel = a.severity_level ? (AGRIMAP_SEVERITY_LABEL_TH[a.severity_level] || a.severity_level) : null;
  const valueLine = a.value_numeric !== null && a.value_numeric !== undefined
    ? `ค่า: ${Number(a.value_numeric).toLocaleString("th-TH", { maximumFractionDigits: 2 })}`
    : (a.value_label ? `ค่า: ${escapeHtml(a.value_label)}` : "");
  return `
    <div class="item-card">
      <div class="row">
        <span class="title">${escapeHtml(a.headline_th)}</span>
        ${sevLabel ? `<span class="badge ${sevClass}">${escapeHtml(sevLabel)}</span>` : ""}
      </div>
      <div class="detail-line">${escapeHtml(AGRIMAP_RISK_TYPE_LABEL_TH[a.risk_type] || a.risk_type)} · ${escapeHtml(agrimapAlertAreaLabel(a))}</div>
      ${valueLine ? `<div class="detail-line">${valueLine}</div>` : ""}
      ${a.detail_th ? `<div class="detail-line muted">${escapeHtml(a.detail_th)}</div>` : ""}
      <div class="detail-line muted">
        มีผลตั้งแต่ ${thaiDate(a.valid_from)}${a.valid_until ? ` ถึง ${thaiDate(a.valid_until)}` : " (ต่อเนื่อง)"}
      </div>
    </div>
  `;
}

async function loadAgrimapAlerts() {
  const el = document.getElementById("agrimapAlertsSection");
  try {
    const alerts = await AgroLinkAPI.get("/farmer/agrimap/alerts");
    el.innerHTML = alerts.length === 0
      ? `<div class="empty-state">ไม่มีคำเตือนสำหรับพื้นที่ของท่านในขณะนี้</div>`
      : alerts.map(agrimapAlertCard).join("");
  } catch (err) {
    el.innerHTML = `<div class="empty-state">โหลดคำเตือนไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("logoutBtn").addEventListener("click", () => AgroLinkAPI.logout());

/**
 * GET /farmer/dashboard doubles as the session/existence gate check here —
 * same init() pattern as every other portal, though a farmer session never
 * has a KYB/role-pending state the way an organization session does (a
 * farmer's own account is either there or it isn't).
 */
async function init() {
  const session = AgroLinkAPI.requireSessionOrRedirect();
  if (!session) return;

  try {
    const d = await AgroLinkAPI.get("/farmer/dashboard");
    renderSummary(d);
  } catch (err) {
    document.getElementById("summarySection").innerHTML = `<div class="empty-state">โหลดข้อมูลภาพรวมไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
    return;
  }

  loadFarmerProfile();
  loadMemberships();
  loadMembershipClaims();
  loadCreditScore();
  loadContracts();
  loadNotifications();
  loadOaeDatasets();
  loadAgrimapAlerts();

  // Units and lenders both feed the loan-application form's dropdowns AND
  // the name lookups applicationCard() needs, so load them before the
  // applications list to avoid a flash of raw UUIDs.
  await Promise.all([loadUnits(), loadLenders()]);
  loadLoanApplications();
}

init();
