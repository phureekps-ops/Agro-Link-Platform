// พอร์ทัลบริษัทประกันภัย ระยะ 1 (backend /insurance · grant_insurance_i1.sql)
// ภาพรวม · แบบประกัน (ร่าง/เผยแพร่/ปิดรับ) · ใบสมัคร (ข้อมูลแปลง+ดาวเทียมเมื่อผู้ยื่นยินยอม → ขอข้อมูล/เสนอเบี้ย/ไม่อนุมัติ → ยืนยันรับเบี้ย = ออกกรมธรรม์)
// กรมธรรม์ · เคลม (หลักฐาน → ขอข้อมูล/อนุมัติ/ไม่อนุมัติ → บันทึกจ่าย) · ค่าธรรมเนียม AgroLink (% ของเบี้ย → แจ้งโอน)
const API = AgroLinkInsuranceAPI;
const toastEl = document.getElementById("toast");
function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.className = "toast show" + (isError ? " error" : "");
  setTimeout(() => { toastEl.className = "toast"; }, 3200);
}
const esc = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const baht = (v) => (v === null || v === undefined ? "–" : Number(v).toLocaleString("th-TH", { maximumFractionDigits: 2 }));
const day = (v) => (v ? new Date(String(v).length === 10 ? `${v}T00:00:00` : v).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" }) : "–");
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const ERR = {
  status_conflict: "สถานะเปลี่ยนไปแล้ว — โหลดใหม่", policy_no_taken: "เลขกรมธรรม์นี้ใช้แล้ว", invalid_input: "ข้อมูลไม่ถูกต้อง", note_required: "กรอกเหตุผล",
  product_not_found: "ไม่พบแบบประกัน", application_not_found: "ไม่พบใบสมัคร", claim_not_found: "ไม่พบเคลม",
};
const FIELD = { name: "ชื่อแบบประกัน", category: "หมวด", perils: "ความคุ้มครอง (อย่างน้อย 5 ตัวอักษร)", sum_insured_min: "ทุนประกันต่ำสุด", sum_insured_max: "ทุนประกันสูงสุด",
  term_months: "ระยะเวลาคุ้มครอง (1–60 เดือน)", applicant_types: "ผู้ยื่นที่รับ", provinces: "จังหวัด", message: "ข้อความ (อย่างน้อย 5 ตัวอักษร)", premium: "เบี้ยประกัน (ต้องน้อยกว่าทุนประกัน)",
  note: "เหตุผล (อย่างน้อย 5 ตัวอักษร)", policy_no: "เลขกรมธรรม์", starts_on: "วันเริ่มคุ้มครอง", premium_paid_on: "วันที่รับเบี้ย (ไม่เกินวันนี้)", premium_ref: "เลขอ้างอิงการรับเบี้ย",
  amount: "จำนวนเงินอนุมัติ (ไม่เกินทุนประกัน)", paid_on: "วันที่โอน (ไม่เกินวันนี้)", payment_ref: "เลขอ้างอิงการโอน", bank_ref: "เลขอ้างอิงการโอน", evidence_url: "ลิงก์หลักฐาน (https://)" };
const errText = (e) => { const b = (e && e.body) || {}; return b.field ? `ตรวจช่อง${FIELD[b.field] || b.field}` : ERR[b.error || e.message] || e.message || "ไม่สำเร็จ"; };
const APP_CLS = { submitted: "status-pending", info_requested: "status-active", approved: "status-approved", issued: "status-approved", rejected: "status-declined", cancelled: "status-declined" };
const CLAIM_CLS = { submitted: "status-pending", info_requested: "status-active", approved: "status-approved", paid: "status-approved", rejected: "status-declined", withdrawn: "status-declined" };
const FEE_CLS = { due: "status-pending", reported: "status-active", paid: "status-approved", waived: "status-declined" };
const badge = (cls, txt) => `<span class="badge ${cls || ""}">${esc(txt)}</span>`;
const ACTION_TH = { submitted: "ยื่นใบสมัคร/เคลม", info_requested: "บริษัทขอข้อมูลเพิ่ม", replied: "ผู้ยื่นตอบ", approved: "อนุมัติ", rejected: "ไม่อนุมัติ", cancelled: "ยกเลิก",
  issued: "ออกกรมธรรม์", consent_given: "ผู้ยื่นให้ความยินยอมเปิดข้อมูลแปลง", consent_withdrawn: "ผู้ยื่นถอนความยินยอม", file_added: "แนบไฟล์", paid: "จ่ายสินไหม", withdrawn: "ถอนเรื่อง" };

let me = null;
let tab = "overview";
const content = document.getElementById("content");

function showGate(title, body) {
  document.getElementById("mainContainer").innerHTML = `<div class="empty-state" style="padding:60px 24px;"><div style="font-size:40px; margin-bottom:14px;">⏳</div>
    <div style="font-size:17px; font-weight:700; color:var(--green-900); margin-bottom:8px;">${esc(title)}</div><div style="font-size:14px;">${body}</div></div>`;
}

async function init() {
  API.requireSessionOrRedirect();
  document.getElementById("logoutBtn").addEventListener("click", () => API.logout());
  try {
    me = await API.get("/insurance/me");
  } catch (err) {
    const b = err.body || {};
    document.getElementById("orgName").textContent = b.org_name || "-";
    if (err.message === "kyb_not_verified") return showGate(`ใบสมัครอยู่ในสถานะ: ${b.kyb_status === "Rejected" ? "ถูกปฏิเสธ" : "รอตรวจสอบ (KYB)"}`, "ทีมงาน AgroLink กำลังตรวจข้อมูลบริษัทของท่าน — ใช้พอร์ทัลได้เมื่อผ่านการตรวจสอบ");
    if (err.message === "role_not_verified") return showGate("บทบาทบริษัทประกันภัยยังไม่ได้รับอนุมัติ", "ทีมงาน AgroLink จะอนุมัติบทบาทของท่าน");
    content.innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ: ${esc(err.message)}</div>`;
    return null;
  }
  document.getElementById("orgName").textContent = me.org.org_name;
  document.getElementById("tabs").style.display = "";
  document.querySelectorAll(".in-tab").forEach((b) => b.addEventListener("click", () => {
    tab = b.dataset.tab;
    document.querySelectorAll(".in-tab").forEach((x) => x.classList.toggle("active", x === b));
    show();
  }));
  return show();
}

async function show() {
  content.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
  try { await ({ overview, products, applications, policies, claims, fees, cargo })[tab](); } catch (err) { content.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
const stat = (label, value, sub = "") => `<div class="stat-card"><div class="label">${esc(label)}</div><div class="value">${value}</div><div class="sub">${esc(sub)}</div></div>`;

async function cargo() {
  const rows=await API.get("/insurance/cargo-trips");
  if(tab!=="cargo")return;
  const states={pending:"รอตรวจ",verified:"ยืนยันแล้ว",declined:"ไม่ผ่าน",revoked:"ถอนการยืนยันแล้ว"};
  content.innerHTML=`<div class="section-title">ประกันสินค้ารถผ่านทาง</div>
    <p>ตรวจกรมธรรม์จริงก่อนยืนยัน ใช้สำหรับความคุ้มครองรายเที่ยวที่ไม่จำกัดทะเบียนรถเท่านั้น การยืนยันนี้ไม่ได้ออกกรมธรรม์ใหม่</p>
    <button type="button" class="btn btn-ghost" data-reload>อัปเดตรายการ</button>
    ${rows.map(j=>{
      const c=j.cover;
      return `<form class="panel" style="margin:12px 0" data-trip="${esc(j.job_id)}">
        <strong>${esc(j.job_no)} · ${esc(j.origin_province)} → ${esc(j.dest_province)}</strong>
        <p>${esc(j.cargo_desc)} · ${baht(j.weight_tons)} ตัน · มูลค่า ${baht(c.value)} บาท</p>
        <p>รับ ${esc(j.day)} เวลา ${esc(j.pickup_time_from)} – ${esc(j.pickup_time_to)} · เดินทางประมาณ ${baht(j.duration_min)} นาที · ${states[c.status]}</p>
        ${c.incident?`<p role="alert"><strong>แจ้ง${c.incident.kind==="loss"?"สูญหาย":"เสียหาย"}</strong> · ${esc(new Date(c.incident.at).toLocaleString("th-TH"))} กรุณาตรวจสอบตามเลขอ้างอิง</p>`:""}
        ${c.status==="pending"?`<div class="form-grid">
          <label class="field">เลขอ้างอิงใบรับรองรายเที่ยว (ไม่ระบุข้อมูลส่วนตัว)<input name="reference" required minlength="3" maxlength="45" pattern="[A-Za-z0-9._/\\-]+"></label>
          <label class="field">วงเงินต่อเที่ยว (บาท)<input name="limit" type="number" step="0.01" min="${Number(c.value)}" required></label>
          <label class="field">เริ่มคุ้มครอง (เวลาไทย)<input name="from" type="datetime-local" required></label>
          <label class="field">สิ้นสุด (เวลาไทย)<input name="until" type="datetime-local" required></label></div>
          <p><label><input type="checkbox" name="damage" required> สินค้าเสียหาย</label> <label><input type="checkbox" name="loss" required> สินค้าสูญหาย</label>
          <label><input type="checkbox" name="all_carriers" required> ตรวจกรมธรรม์แล้ว ครอบคลุมสินค้าตามมูลค่าและเส้นทางนี้สำหรับรถที่ได้รับมอบหมายทุกคัน</label></p>
          <button class="btn btn-primary" value="verify">ยืนยันกรมธรรม์</button>
          <button class="btn btn-ghost" formnovalidate value="decline">ไม่ผ่าน</button>`:
          c.reference?`<p>อ้างอิง ${esc(c.reference)} · ${baht(c.limit)} บาท · ${esc(c.from)} ถึง ${esc(c.until)}</p>${c.status==="verified"?'<button class="btn btn-ghost" value="revoke">ถอนการยืนยัน</button>':""}`:""}
      </form>`;
    }).join("")||'<div class="empty-state">ไม่มีรายการ</div>'}`;
  content.querySelector("[data-reload]").onclick=()=>show();
  content.querySelectorAll("[data-trip]").forEach(form=>{
    form.onsubmit=async e=>{
      e.preventDefault();
      const button=e.submitter;
      if(!button||!window.confirm(button.textContent+" สำหรับ "+form.querySelector("strong").textContent+"?"))return;
      const data=new FormData(form);
      button.disabled=true;
      try {
        await API.post("/insurance/cargo-trips/"+form.dataset.trip,{action:button.value,reference:data.get("reference"),limit:Number(data.get("limit")),
          from:data.get("from")+":00+07:00",until:data.get("until")+":00+07:00",damage:data.has("damage"),loss:data.has("loss"),all_carriers:data.has("all_carriers")});
        toast("บันทึกแล้ว");await show();
      }catch(err){button.disabled=false;toast("บันทึกไม่ได้ ตรวจวงเงิน ช่วงเวลาทั้งเที่ยว และสถานะล่าสุด",true);}
    };
  });
}

async function overview() {
  const o = await API.get("/insurance/overview");
  content.innerHTML = `<div class="section-title">📊 ภาพรวม</div>
    <div class="summary-grid">
      ${stat("แบบประกันที่เปิดรับ", o.products.published, `ทั้งหมด ${o.products.total} แบบ`)}
      ${stat("ใบสมัครรอพิจารณา", o.applications.to_review, `ขอข้อมูลเพิ่ม ${o.applications.info_requested} · รอรับเบี้ย ${o.applications.awaiting_premium}`)}
      ${stat("กรมธรรม์ที่คุ้มครองอยู่", o.policies.active, `ทุนประกันรวม ${baht(o.policies.sum_insured_active)} บาท`)}
      ${stat("เบี้ยประกันรวม (บาท)", baht(o.policies.premium_total))}
      ${stat("เคลมรอพิจารณา", o.claims.open, `รอจ่าย ${o.claims.to_pay} · จ่ายแล้ว ${baht(o.claims.paid_total)} บาท`)}
      ${stat("ค่าธรรมเนียม AgroLink ค้างชำระ (บาท)", baht(o.fees.due), `${o.fees.due_count} รายการ${o.fees.overdue ? ` · เกินกำหนด ${o.fees.overdue}` : ""}`)}
    </div>
    <div class="section-title" style="font-size:16px; margin-top:20px;">กรมธรรม์ตามจังหวัดของผู้เอาประกัน</div>
    <div class="panel">${o.by_province.length ? `<table class="in-tbl"><thead><tr><th>จังหวัด</th><th class="in-num">กรมธรรม์</th><th class="in-num">เบี้ย (บาท)</th></tr></thead><tbody>
      ${o.by_province.map((r) => `<tr><td>${esc(r.province_name_th || "ไม่ระบุ")}</td><td class="in-num">${r.policies}</td><td class="in-num">${baht(r.premium)}</td></tr>`).join("")}</tbody></table>`
    : '<div class="empty-state">ยังไม่มีกรมธรรม์</div>'}</div>
    <p class="muted" style="font-size:13px; margin-top:10px;">ค่าธรรมเนียม AgroLink ปัจจุบัน ${baht(me.fee_percent)}% ของเบี้ยประกัน — คิดเมื่อท่านยืนยันรับเบี้ยและออกกรมธรรม์</p>`;
}

// ---------- แบบประกัน ----------
const ST_PROD = { draft: ["ร่าง", "status-pending"], published: ["เปิดรับ", "status-approved"], closed: ["ปิดรับ", "status-declined"] };
async function products() {
  const { products: list } = await API.get("/insurance/products");
  content.innerHTML = `<div class="section-title">📦 แบบประกัน <button class="btn btn-primary btn-sm" id="newProd" style="margin-left:10px;">+ เพิ่มแบบประกัน</button></div>
    <div id="prodForm"></div>
    <div class="panel">${list.length ? `<table class="in-tbl"><thead><tr><th>แบบประกัน</th><th>หมวด</th><th>ทุนประกัน (บาท)</th><th>พื้นที่</th><th class="in-num">ใบสมัคร/กรมธรรม์</th><th>สถานะ</th><th></th></tr></thead><tbody>
      ${list.map((p) => `<tr><td><b>${esc(p.name)}</b><div class="muted" style="font-size:12.5px;">${esc(p.perils)}</div></td><td>${esc(p.category_th)}<div class="muted" style="font-size:12.5px;">${p.term_months} เดือน</div></td>
        <td>${p.sum_insured_min ? baht(p.sum_insured_min) : "–"} – ${p.sum_insured_max ? baht(p.sum_insured_max) : "ไม่จำกัด"}</td>
        <td style="font-size:13px;">${p.provinces.length ? esc(p.provinces.map(provName).join(", ")) : "ทั่วประเทศ"}<div class="muted">${p.applicant_types.map((x) => (x === "coop" ? "สหกรณ์" : "เกษตรกร")).join(" · ")}</div></td>
        <td class="in-num">${p.applications} / ${p.policies}</td><td>${badge(ST_PROD[p.status][1], ST_PROD[p.status][0])}</td>
        <td style="white-space:nowrap;"><button class="btn btn-ghost btn-sm" data-edit="${p.product_id}">แก้ไข</button>
          ${p.status !== "published" ? `<button class="btn btn-primary btn-sm" data-st="${p.product_id}" data-to="published">เปิดรับ</button>` : `<button class="btn btn-ghost btn-sm" data-st="${p.product_id}" data-to="closed">ปิดรับ</button>`}</td></tr>`).join("")}
      </tbody></table>` : '<div class="empty-state">ยังไม่มีแบบประกัน — กด "เพิ่มแบบประกัน"</div>'}</div>`;
  document.getElementById("newProd").addEventListener("click", () => productForm(null));
  content.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => productForm(list.find((p) => p.product_id === b.dataset.edit))));
  content.querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", async () => {
    try { await API.post(`/insurance/products/${b.dataset.st}/status`, { status: b.dataset.to }); toast(b.dataset.to === "published" ? "เปิดรับแล้ว — เกษตรกร/สหกรณ์เห็นแบบประกันนี้" : "ปิดรับแล้ว"); products(); } catch (err) { toast(errText(err), true); }
  }));
}
const provName = (code) => ((me.provinces || []).find((p) => p.province_code === code) || {}).province_name_th || code;

function productForm(p) {
  const box = document.getElementById("prodForm");
  const v = p || { category: "crop", term_months: 12, applicant_types: ["farmer", "coop"], provinces: [] };
  box.innerHTML = `<div class="in-detail"><h3>${p ? "แก้ไขแบบประกัน" : "เพิ่มแบบประกัน"}</h3>
    <div class="form-grid">
      <div class="field"><label>ชื่อแบบประกัน</label><input id="pName" maxlength="120" value="${esc(v.name || "")}"></div>
      <div class="field"><label>หมวด</label><select id="pCat">${Object.entries(me.categories).map(([k, t]) => `<option value="${k}"${v.category === k ? " selected" : ""}>${esc(t)}</option>`).join("")}</select></div>
      <div class="field"><label>พืช/สัตว์ที่รับประกัน</label><input id="pCom" maxlength="200" value="${esc(v.commodity_note || "")}" placeholder="เช่น ข้าวนาปี มันสำปะหลัง"></div>
      <div class="field"><label>ระยะเวลาคุ้มครอง (เดือน)</label><input id="pTerm" type="number" min="1" max="60" value="${v.term_months}"></div>
      <div class="field"><label>ทุนประกันต่ำสุด (บาท)</label><input id="pMin" type="number" min="0" value="${v.sum_insured_min || ""}"></div>
      <div class="field"><label>ทุนประกันสูงสุด (บาท)</label><input id="pMax" type="number" min="0" value="${v.sum_insured_max || ""}"></div>
      <div class="field"><label>เบี้ยโดยประมาณ (แสดงให้ผู้ยื่นเห็น)</label><input id="pPrem" maxlength="300" value="${esc(v.premium_note || "")}" placeholder="เช่น ประมาณ 100 บาท/ไร่"></div>
    </div>
    <div class="field"><label>ความคุ้มครอง</label><textarea id="pPerils" rows="2" maxlength="1000">${esc(v.perils || "")}</textarea></div>
    <div class="field"><label>รายละเอียด/เงื่อนไข (ไม่บังคับ)</label><textarea id="pDesc" rows="3" maxlength="2000">${esc(v.description || "")}</textarea></div>
    <div class="field"><label>ผู้ยื่นที่รับ</label>
      <label style="display:inline-flex;gap:6px;margin-right:14px;"><input type="checkbox" id="pAtF" style="width:auto;"${v.applicant_types.includes("farmer") ? " checked" : ""}> เกษตรกร</label>
      <label style="display:inline-flex;gap:6px;"><input type="checkbox" id="pAtC" style="width:auto;"${v.applicant_types.includes("coop") ? " checked" : ""}> สหกรณ์ (แบบกลุ่ม)</label></div>
    <div class="field"><label>จังหวัดที่รับประกัน (ไม่เลือก = ทั่วประเทศ)</label><div class="in-pv">${(me.provinces || []).map((x) => `<label><input type="checkbox" data-pv="${x.province_code}"${v.provinces.includes(x.province_code) ? " checked" : ""}>${esc(x.province_name_th)}</label>`).join("")}</div></div>
    <div class="in-actions"><button class="btn btn-primary" id="pSave">บันทึก${p ? "" : " (เป็นร่าง)"}</button><button class="btn btn-ghost" id="pCancel">ปิด</button></div></div>`;
  document.getElementById("pCancel").addEventListener("click", () => { box.innerHTML = ""; });
  document.getElementById("pSave").addEventListener("click", async () => {
    const g = (id) => document.getElementById(id).value.trim();
    const body = { name: g("pName"), category: g("pCat"), commodity_note: g("pCom") || null, term_months: Number(g("pTerm")), sum_insured_min: Number(g("pMin")) || null,
      sum_insured_max: Number(g("pMax")) || null, premium_note: g("pPrem") || null, perils: g("pPerils"), description: g("pDesc") || null,
      applicant_types: [document.getElementById("pAtF").checked && "farmer", document.getElementById("pAtC").checked && "coop"].filter(Boolean),
      provinces: Array.from(box.querySelectorAll("[data-pv]:checked")).map((x) => x.dataset.pv) };
    try {
      if (p) await API.put(`/insurance/products/${p.product_id}`, body); else await API.post("/insurance/products", body);
      toast(p ? "บันทึกแล้ว" : "เพิ่มแบบประกันแล้ว (ร่าง) — กด \"เปิดรับ\" เพื่อให้ผู้ยื่นเห็น");
      products();
    } catch (err) { toast(errText(err), true); }
  });
}

// ---------- ใบสมัคร ----------
async function applications(status = "") {
  const { applications: list } = await API.get(`/insurance/applications${status ? `?status=${status}` : ""}`);
  content.innerHTML = `<div class="section-title">📝 ใบสมัคร</div>
    <div class="filter-bar"><div class="field"><label>สถานะ</label><select id="aSt"><option value="">ทั้งหมด</option>${["submitted", "info_requested", "approved", "issued", "rejected", "cancelled"]
      .map((k) => `<option value="${k}"${k === status ? " selected" : ""}>${esc({ submitted: "รอพิจารณา", info_requested: "ขอข้อมูลเพิ่ม", approved: "อนุมัติ — รอชำระเบี้ย", issued: "ออกกรมธรรม์แล้ว", rejected: "ไม่อนุมัติ", cancelled: "ยกเลิก" }[k])}</option>`).join("")}</select></div></div>
    <div id="appDetail"></div>
    <div class="panel">${list.length ? `<table class="in-tbl"><thead><tr><th>เลขที่</th><th>ผู้ยื่น</th><th>แบบประกัน</th><th class="in-num">ทุนประกัน</th><th>ข้อมูลแปลง</th><th>สถานะ</th></tr></thead><tbody>
      ${list.map((a) => `<tr class="click" data-id="${a.application_id}"><td>${esc(a.application_no)}<div class="muted" style="font-size:12px;">${day(a.created_at)}</div></td>
        <td>${esc(a.applicant_name)}<div class="muted" style="font-size:12px;">${a.applicant_type === "farmer" ? "เกษตรกร" : `สหกรณ์ · สมาชิก ${a.members} ราย`} · ${esc(a.province_name_th || "")}</div></td>
        <td>${esc(a.product_name)}</td><td class="in-num">${baht(a.sum_insured)}</td><td style="font-size:13px;">${a.units} แปลง${a.consent_active ? " · ✅ ยินยอม" : " · ไม่เปิดข้อมูล"}</td>
        <td>${badge(APP_CLS[a.status], a.status_th)}</td></tr>`).join("")}</tbody></table>` : '<div class="empty-state">ยังไม่มีใบสมัคร</div>'}</div>`;
  document.getElementById("aSt").addEventListener("change", (e) => applications(e.target.value));
  content.querySelectorAll("tr[data-id]").forEach((r) => r.addEventListener("click", () => appDetail(r.dataset.id)));
}

const riskCls = (r) => (["high", "medium", "low"].includes(r) ? `in-risk-${r}` : "");
const RISK_TH = { high: "สูง", medium: "ปานกลาง", low: "ต่ำ", unknown: "ไม่ทราบ" };
function unitsHtml(units, shared) {
  if (!units.length) return '<div class="muted">ไม่ได้ระบุแปลง</div>';
  return `<table class="in-tbl"><thead><tr><th>แปลง</th><th class="in-num">ไร่</th>${shared ? "<th>พิกัด (จุดกึ่งกลาง)</th><th>ผลประเมินดาวเทียม/AI ล่าสุด</th>" : ""}</tr></thead><tbody>
    ${units.map((u) => {
    let c = "";
    if (shared && u.gps_boundary && u.gps_boundary.coordinates) {
      const pts = u.gps_boundary.coordinates[0];
      const lng = pts.reduce((s, p) => s + p[0], 0) / pts.length; const lat = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      c = `<a href="https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}" target="_blank" rel="noopener">${lat.toFixed(5)}, ${lng.toFixed(5)}</a>`;
    }
    const s = u.satellite;
    const sat = s ? `<span class="${riskCls(s.risk_level)}">ความเสี่ยง${RISK_TH[s.risk_level] || s.risk_level}</span> · ${day(s.as_of)}${s.predicted_crop ? ` · พืชที่ตรวจพบ ${esc(s.predicted_crop)}` : ""}${s.flags && s.flags.length ? ` · ${esc(s.flags.join(", "))}` : ""}${s.expected_harvest_date ? ` · คาดเก็บเกี่ยว ${day(s.expected_harvest_date)}` : ""}` : '<span class="muted">ยังไม่มีผลประเมิน</span>';
    return `<tr><td>${esc(u.commodity_th || u.commodity_code)} · ${esc(u.unit_type)} · ฤดู ${esc(u.season_id)}</td><td class="in-num">${u.area_rai}</td>${shared ? `<td>${c}</td><td style="font-size:13px;">${sat}</td>` : ""}</tr>`;
  }).join("")}</tbody></table>${shared ? "" : '<div class="muted" style="font-size:12.5px;">ผู้ยื่นไม่ได้ยินยอม (หรือถอนความยินยอม) ให้เห็นพิกัดแปลงและผลประเมินดาวเทียม — เห็นเฉพาะข้อมูลในใบสมัคร</div>'}`;
}
const timeline = (events) => `<div class="in-tl">${events.map((e) => `<div>${day(e.created_at)} · <b>${esc(ACTION_TH[e.action] || e.action)}</b>${e.note ? ` — ${esc(e.note)}` : ""}</div>`).join("")}</div>`;

async function appDetail(id) {
  const box = document.getElementById("appDetail");
  box.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
  let d;
  try { d = await API.get(`/insurance/applications/${id}`); } catch (err) { box.innerHTML = `<div class="in-detail">${esc(errText(err))}</div>`; return; }
  const a = d.application; const ap = d.applicant || {};
  let act = "";
  if (["submitted", "info_requested"].includes(a.status)) {
    act = `<div class="in-actions">
      <div class="field"><label>เบี้ยประกันที่เสนอ (บาท)</label><input type="number" min="1" id="xPrem" style="width:150px;"></div>
      <div class="field" style="flex:1; min-width:220px;"><label>เงื่อนไข/ช่องทางชำระเบี้ย (แสดงให้ผู้ยื่น)</label><input id="xTerms" maxlength="1000" placeholder="เช่น โอนเข้าบัญชีบริษัท ธ.… เลขที่ … ภายใน 7 วัน"></div>
      <button class="btn btn-primary btn-sm" data-x="approve">อนุมัติและเสนอเบี้ย</button></div>
      <div class="in-actions"><div class="field" style="flex:1; min-width:220px;"><label>ข้อความถึงผู้ยื่น / เหตุผล</label><input id="xMsg" maxlength="1000"></div>
      <button class="btn btn-ghost btn-sm" data-x="request-info">ขอข้อมูลเพิ่ม</button><button class="btn btn-ghost btn-sm" data-x="reject">ไม่อนุมัติ</button></div>`;
  } else if (a.status === "approved") {
    act = `<div class="in-ok">เสนอเบี้ย ${baht(a.premium)} บาท แล้ว — เมื่อได้รับเบี้ยจากผู้ยื่น บันทึกเพื่อออกกรมธรรม์ (AgroLink คิดค่าธรรมเนียม ${baht(me.fee_percent)}% ของเบี้ย)</div>
      <div class="in-actions"><div class="field"><label>เลขกรมธรรม์</label><input id="xNo" maxlength="40" style="width:150px;"></div>
      <div class="field"><label>เริ่มคุ้มครอง</label><input type="date" id="xStart" value="${a.desired_start || today()}"></div>
      <div class="field"><label>วันที่รับเบี้ย</label><input type="date" id="xPaid" value="${today()}" max="${today()}"></div>
      <div class="field"><label>เลขอ้างอิงการรับเบี้ย</label><input id="xRef" maxlength="80" style="width:150px;"></div>
      <button class="btn btn-primary btn-sm" data-x="issue">ยืนยันรับเบี้ย → ออกกรมธรรม์</button></div>
      <div class="in-actions"><div class="field" style="flex:1;"><label>เหตุผลที่ยกเลิกข้อเสนอ</label><input id="xMsg" maxlength="1000"></div><button class="btn btn-ghost btn-sm" data-x="reject">ไม่อนุมัติ</button></div>`;
  }
  box.innerHTML = `<div class="in-detail"><h3>${esc(a.application_no)} · ${esc(d.product.name)} ${badge(APP_CLS[a.status], a.status_th)}</h3>
    <div class="in-grid">
      <div class="in-box"><div class="k">ผู้ยื่น</div><b>${esc(ap.name || "-")}</b> (${esc(ap.kind_th || "")})<div>${ap.phone ? `โทร ${esc(ap.phone)} · ` : ""}จ.${esc(ap.province_name_th || "-")}</div></div>
      <div class="in-box"><div class="k">ทุนประกัน / พื้นที่</div><b>${baht(a.sum_insured)} บาท</b>${a.area_rai ? ` · ${a.area_rai} ไร่` : ""}<div>เริ่มคุ้มครองที่ต้องการ ${day(a.desired_start)}</div></div>
      <div class="in-box"><div class="k">ความยินยอมเปิดข้อมูลแปลง</div>${d.data_shared ? "✅ ยินยอม" : "ไม่ได้ยินยอม"}${a.consent_withdrawn_at ? ` · ถอนเมื่อ ${day(a.consent_withdrawn_at)}` : ""}</div>
    </div>
    ${a.note ? `<div style="margin-top:8px;">หมายเหตุผู้ยื่น: ${esc(a.note)}</div>` : ""}
    ${a.info_request ? `<div class="in-ask">ขอข้อมูลเพิ่ม: ${esc(a.info_request)}${a.applicant_reply ? `<br><b>ผู้ยื่นตอบ:</b> ${esc(a.applicant_reply)}` : ""}</div>` : ""}
    ${d.members.length ? `<div class="section-title" style="font-size:14.5px; margin-top:12px;">สมาชิกในใบสมัครกลุ่ม (${d.members.length} ราย)</div><table class="in-tbl"><tbody>${d.members.map((m) => `<tr><td>${esc(m.full_name)}${m.member_no ? ` <span class="muted">(${esc(m.member_no)})</span>` : ""}</td><td class="in-num">${m.sum_insured ? `${baht(m.sum_insured)} บาท` : "–"}</td></tr>`).join("")}</tbody></table>` : ""}
    <div class="section-title" style="font-size:14.5px; margin-top:12px;">แปลงที่ขอเอาประกัน</div>${unitsHtml(d.units, d.data_shared)}
    ${d.policy ? `<div class="in-ok">กรมธรรม์ ${esc(d.policy.policy_no)} · ${esc(d.policy.shown_status_th)} · ${day(d.policy.starts_on)} – ${day(d.policy.ends_on)}</div>` : ""}
    ${act}
    <div class="section-title" style="font-size:14.5px; margin-top:12px;">ประวัติ</div>${timeline(d.events)}</div>`;
  box.scrollIntoView({ behavior: "smooth", block: "start" });
  box.querySelectorAll("[data-x]").forEach((b) => b.addEventListener("click", async () => {
    const g = (k) => (document.getElementById(k) ? document.getElementById(k).value.trim() : "");
    const x = b.dataset.x;
    const body = x === "approve" ? { premium: Number(g("xPrem")) || null, offer_terms: g("xTerms") || null }
      : x === "issue" ? { policy_no: g("xNo"), starts_on: g("xStart"), premium_paid_on: g("xPaid"), premium_ref: g("xRef") }
        : x === "request-info" ? { message: g("xMsg") } : { note: g("xMsg") };
    try {
      const r = await API.post(`/insurance/applications/${id}/${x}`, body);
      toast(x === "issue" ? `ออกกรมธรรม์ ${r.policy_no} แล้ว${r.fee ? ` · ค่าธรรมเนียม AgroLink ${baht(r.fee.fee_amount)} บาท ครบกำหนด ${day(r.fee.due_date)}` : ""}` : "บันทึกแล้ว");
      appDetail(id);
    } catch (err) { toast(errText(err), true); }
  }));
}

// ---------- กรมธรรม์ ----------
const POL_CLS = { active: "status-approved", upcoming: "status-pending", expired: "status-declined", cancelled: "status-declined" };
async function policies() {
  const { policies: list } = await API.get("/insurance/policies");
  content.innerHTML = `<div class="section-title">📄 กรมธรรม์</div><div class="panel">${list.length ? `<table class="in-tbl"><thead><tr><th>เลขกรมธรรม์</th><th>ผู้เอาประกัน</th><th>แบบประกัน</th><th>คุ้มครอง</th><th class="in-num">ทุนประกัน</th><th class="in-num">เบี้ย</th><th class="in-num">เคลม</th><th>สถานะ</th><th></th></tr></thead><tbody>
    ${list.map((p) => `<tr><td><b>${esc(p.policy_no)}</b><div class="muted" style="font-size:12px;">${esc(p.application_no)}</div></td><td>${esc(p.holder_name)}<div class="muted" style="font-size:12px;">${p.holder_type === "farmer" ? "เกษตรกร" : "สหกรณ์"} · ${esc(p.province_name_th || "")}</div></td>
      <td>${esc(p.product_name)}</td><td style="font-size:13px;">${day(p.starts_on)} – ${day(p.ends_on)}</td><td class="in-num">${baht(p.sum_insured)}</td><td class="in-num">${baht(p.premium)}</td><td class="in-num">${p.claims}</td>
      <td>${badge(POL_CLS[p.shown_status], p.shown_status_th)}</td><td>${p.status === "active" ? `<button class="btn btn-ghost btn-sm" data-cancel="${p.policy_id}">ยกเลิก</button>` : ""}</td></tr>`).join("")}</tbody></table>` : '<div class="empty-state">ยังไม่มีกรมธรรม์</div>'}</div>`;
  content.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", async () => {
    const note = window.prompt("เหตุผลที่ยกเลิกกรมธรรม์"); // eslint-disable-line no-alert
    if (!note) return;
    try { await API.post(`/insurance/policies/${b.dataset.cancel}/cancel`, { note }); toast("ยกเลิกกรมธรรม์แล้ว"); policies(); } catch (err) { toast(errText(err), true); }
  }));
}

// ---------- เคลม ----------
async function claims(status = "") {
  const { claims: list } = await API.get(`/insurance/claims${status ? `?status=${status}` : ""}`);
  content.innerHTML = `<div class="section-title">🧾 เคลม</div>
    <div class="filter-bar"><div class="field"><label>สถานะ</label><select id="cSt"><option value="">ทั้งหมด</option>${Object.entries({ submitted: "รอพิจารณา", info_requested: "ขอข้อมูลเพิ่ม", approved: "อนุมัติ — รอจ่าย", paid: "จ่ายแล้ว", rejected: "ไม่อนุมัติ", withdrawn: "ถอนเรื่อง" })
    .map(([k, t]) => `<option value="${k}"${k === status ? " selected" : ""}>${t}</option>`).join("")}</select></div></div>
    <div id="claimDetail"></div>
    <div class="panel">${list.length ? `<table class="in-tbl"><thead><tr><th>เลขที่</th><th>ผู้เอาประกัน</th><th>กรมธรรม์</th><th>ความเสียหาย</th><th class="in-num">ประเมิน/อนุมัติ</th><th>สถานะ</th></tr></thead><tbody>
      ${list.map((c) => `<tr class="click" data-id="${c.claim_id}"><td>${esc(c.claim_no)}<div class="muted" style="font-size:12px;">${day(c.created_at)}</div></td>
        <td>${esc(c.holder_name)}${c.member_name ? `<div class="muted" style="font-size:12px;">สมาชิก ${esc(c.member_name)}</div>` : ""}</td><td>${esc(c.policy_no)}</td>
        <td>${esc(c.loss_type_th)} · ${day(c.loss_date)}<div class="muted" style="font-size:12px;">หลักฐาน ${c.files} ไฟล์</div></td>
        <td class="in-num">${baht(c.estimated_loss)} / ${baht(c.approved_amount)}</td><td>${badge(CLAIM_CLS[c.status], c.status_th)}</td></tr>`).join("")}</tbody></table>` : '<div class="empty-state">ยังไม่มีเคลม</div>'}</div>`;
  document.getElementById("cSt").addEventListener("change", (e) => claims(e.target.value));
  content.querySelectorAll("tr[data-id]").forEach((r) => r.addEventListener("click", () => claimDetail(r.dataset.id)));
}

async function openFile(claimId, f) {
  try {
    const s = API.getSession();
    const res = await fetch(`${API_BASE}/insurance/claims/${claimId}/files/${f.file_id}`, { headers: { Authorization: `Bearer ${s.access_token}` } });
    if (!res.ok) throw new Error("file_not_found");
    window.open(URL.createObjectURL(await res.blob()), "_blank", "noopener");
  } catch (err) { toast("เปิดไฟล์ไม่สำเร็จ", true); }
}

async function claimDetail(id) {
  const box = document.getElementById("claimDetail");
  box.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
  let d;
  try { d = await API.get(`/insurance/claims/${id}`); } catch (err) { box.innerHTML = `<div class="in-detail">${esc(errText(err))}</div>`; return; }
  const c = d.claim; const h = d.holder || {};
  let act = "";
  if (["submitted", "info_requested"].includes(c.status)) {
    act = `<div class="in-actions"><div class="field"><label>จำนวนเงินอนุมัติ (บาท)</label><input type="number" min="1" id="yAmt" style="width:150px;" value="${c.estimated_loss || ""}"></div>
      <div class="field" style="flex:1; min-width:220px;"><label>ข้อความ/เหตุผล</label><input id="yMsg" maxlength="1000"></div>
      <button class="btn btn-primary btn-sm" data-y="approve">อนุมัติ</button><button class="btn btn-ghost btn-sm" data-y="request-info">ขอข้อมูลเพิ่ม</button><button class="btn btn-ghost btn-sm" data-y="reject">ไม่อนุมัติ</button></div>`;
  } else if (c.status === "approved") {
    act = `<div class="in-actions"><div class="field"><label>วันที่โอนสินไหม</label><input type="date" id="yPaid" value="${today()}" max="${today()}"></div>
      <div class="field"><label>เลขอ้างอิงการโอน</label><input id="yRef" maxlength="80"></div><button class="btn btn-primary btn-sm" data-y="paid">บันทึกการจ่ายสินไหม</button></div>`;
  }
  box.innerHTML = `<div class="in-detail"><h3>${esc(c.claim_no)} · ${esc(c.loss_type_th)} ${badge(CLAIM_CLS[c.status], c.status_th)}</h3>
    <div class="in-grid">
      <div class="in-box"><div class="k">ผู้เอาประกัน</div><b>${esc(h.name || "-")}</b>${c.member_name ? `<div>สมาชิกที่เสียหาย: ${esc(c.member_name)}</div>` : ""}<div>${h.phone ? `โทร ${esc(h.phone)} · ` : ""}จ.${esc(h.province_name_th || "-")}</div></div>
      <div class="in-box"><div class="k">กรมธรรม์</div><b>${esc(d.policy.policy_no)}</b><div>ทุนประกัน ${baht(d.policy.sum_insured)} บาท · ${day(d.policy.starts_on)} – ${day(d.policy.ends_on)}</div></div>
      <div class="in-box"><div class="k">ความเสียหาย</div>${day(c.loss_date)} · ประเมิน ${baht(c.estimated_loss)} บาท${c.approved_amount ? `<div>อนุมัติ ${baht(c.approved_amount)} บาท</div>` : ""}${c.paid_on ? `<div>จ่ายแล้ว ${day(c.paid_on)} (${esc(c.payment_ref)})</div>` : ""}</div>
    </div>
    <div style="margin-top:8px;">${esc(c.description)}</div>
    ${c.info_request ? `<div class="in-ask">ขอข้อมูลเพิ่ม: ${esc(c.info_request)}${c.holder_reply ? `<br><b>ผู้เอาประกันตอบ:</b> ${esc(c.holder_reply)}` : ""}</div>` : ""}
    <div class="section-title" style="font-size:14.5px; margin-top:12px;">หลักฐาน (${d.files.length})</div>
    ${d.files.length ? d.files.map((f, i) => `<button class="btn btn-ghost btn-sm" data-file="${i}">📎 ${esc(f.original_filename)}</button>`).join(" ") : '<div class="muted">ยังไม่มีไฟล์</div>'}
    <div class="section-title" style="font-size:14.5px; margin-top:12px;">แปลงในกรมธรรม์</div>${unitsHtml(d.units, d.data_shared)}
    ${d.other_claims.length ? `<div class="muted" style="margin-top:8px;">เคลมอื่นของกรมธรรม์นี้: ${d.other_claims.map((o) => `${esc(o.claim_no)} (${esc(o.status)}${o.approved_amount ? ` ${baht(o.approved_amount)}` : ""})`).join(", ")}</div>` : ""}
    ${act}
    <div class="section-title" style="font-size:14.5px; margin-top:12px;">ประวัติ</div>${timeline(d.events)}</div>`;
  box.scrollIntoView({ behavior: "smooth", block: "start" });
  box.querySelectorAll("[data-file]").forEach((b) => b.addEventListener("click", () => openFile(id, d.files[Number(b.dataset.file)])));
  box.querySelectorAll("[data-y]").forEach((b) => b.addEventListener("click", async () => {
    const g = (k) => (document.getElementById(k) ? document.getElementById(k).value.trim() : "");
    const y = b.dataset.y;
    const body = y === "approve" ? { amount: Number(g("yAmt")) || null, note: g("yMsg") || null } : y === "paid" ? { paid_on: g("yPaid"), payment_ref: g("yRef") }
      : y === "request-info" ? { message: g("yMsg") } : { note: g("yMsg") };
    try { await API.post(`/insurance/claims/${id}/${y}`, body); toast("บันทึกแล้ว"); claimDetail(id); } catch (err) { toast(errText(err), true); }
  }));
}

// ---------- ค่าธรรมเนียม AgroLink ----------
async function fees() {
  const d = await API.get("/insurance/fees");
  content.innerHTML = `<div class="section-title">💳 ค่าธรรมเนียม AgroLink</div>
    <p class="muted" style="font-size:13.5px;">AgroLink คิดค่าธรรมเนียม ${baht(d.fee_percent)}% ของเบี้ยประกัน สำหรับกรมธรรม์ที่ออกผ่านแพลตฟอร์ม — โอนแล้วแจ้งในหน้านี้ ทีมงานตรวจและยืนยัน
      ${d.payment_instructions ? `<br><b>วิธีชำระ:</b> ${esc(d.payment_instructions)}` : ""}</p>
    <div class="panel">${d.fees.length ? `<table class="in-tbl"><thead><tr><th>เลขที่</th><th>กรมธรรม์</th><th class="in-num">เบี้ย</th><th class="in-num">ค่าธรรมเนียม</th><th>ครบกำหนด</th><th>สถานะ</th><th></th></tr></thead><tbody>
      ${d.fees.map((f) => `<tr><td>${esc(f.charge_no)}</td><td>${esc(f.policy_no)}</td><td class="in-num">${baht(f.base_amount)}</td><td class="in-num"><b>${baht(f.fee_amount)}</b> <span class="muted">(${baht(f.fee_percent)}%)</span></td>
        <td>${day(f.due_date)}</td><td>${badge(FEE_CLS[f.status], f.status_th)}${f.decision_note && f.status === "due" ? `<div class="muted" style="font-size:12px;">ทีมงาน: ${esc(f.decision_note)}</div>` : ""}${f.bank_ref ? `<div class="muted" style="font-size:12px;">อ้างอิง ${esc(f.bank_ref)}</div>` : ""}</td>
        <td>${f.status === "due" ? `<button class="btn btn-primary btn-sm" data-pay="${f.charge_id}">แจ้งโอน</button>` : ""}</td></tr>
        <tr id="pay-${f.charge_id}" style="display:none;"><td colspan="7"><div class="in-actions"><div class="field"><label>วันที่โอน</label><input type="date" data-k="paid_on" value="${today()}" max="${today()}"></div>
          <div class="field"><label>เลขอ้างอิงการโอน</label><input data-k="bank_ref" maxlength="80"></div><div class="field" style="flex:1;"><label>ลิงก์สลิป (https:// ไม่บังคับ)</label><input data-k="evidence_url" maxlength="500"></div>
          <button class="btn btn-primary btn-sm" data-send="${f.charge_id}">ส่งแจ้งโอน</button></div></td></tr>`).join("")}</tbody></table>` : '<div class="empty-state">ยังไม่มีค่าธรรมเนียม</div>'}</div>`;
  content.querySelectorAll("[data-pay]").forEach((b) => b.addEventListener("click", () => { const r = document.getElementById(`pay-${b.dataset.pay}`); r.style.display = r.style.display === "none" ? "" : "none"; }));
  content.querySelectorAll("[data-send]").forEach((b) => b.addEventListener("click", async () => {
    const row = document.getElementById(`pay-${b.dataset.send}`);
    const g = (k) => row.querySelector(`[data-k="${k}"]`).value.trim();
    try { await API.post(`/insurance/fees/${b.dataset.send}/report`, { paid_on: g("paid_on"), bank_ref: g("bank_ref"), evidence_url: g("evidence_url") || null }); toast("แจ้งโอนแล้ว รอทีมงานตรวจ"); fees(); } catch (err) { toast(errText(err), true); }
  }));
}

init();
