/**
 * AgroLink — Manage My Business Roles (multi-role organizations).
 *
 * Backs GET/POST /organization/roles. Unlike every other page in this
 * project, this one is deliberately NOT tied to one portal's own
 * localStorage session key — an organization's JWT is the same underlying
 * token regardless of which portal it was issued from (POST /auth/login is
 * shared), so this page tries every known organization-portal session key
 * in a fixed order and uses whichever is present. This lets a Lender who
 * has never opened the Buyer or Machinery portal still reach this page
 * (e.g. via the link on their Lender dashboard) and request a Buyer role
 * without needing to log in again anywhere.
 */
const API_BASE = (["localhost", "127.0.0.1"].includes(window.location.hostname))
  ? "http://localhost:4000"
  : "https://agrolink-backend-vhv6.onrender.com";
// Local dev talks to the backend on localhost:4000. Any other hostname
// (i.e. once this file is served from a Render Static Site) talks to the
// deployed backend instead. Render appends a random suffix to every
// *.onrender.com URL regardless of service name (e.g. "-vhv6" here) --
// if the backend gets redeployed under a new URL, update it above to
// match exactly what's shown on the service's page in the Render
// Dashboard, not just the service name.
// Kept in sync with every organization portal's own AUTH_STORAGE_KEY
// (each portal's js/api.js) — missing an entry here doesn't break that
// portal's own login, but it WOULD silently strand that org on this page
// (findSession() returns null, shown as "not logged in") even though they
// have a perfectly valid session in another tab's localStorage. Added
// inputsupplier/fertilizermixing/marketvenue on 2026-08-04 (เส้นทาง C) so
// an org that only ever logged into one of those three portals can still
// reach this page and self-request FertilizerMixingService (or any other
// role) as an additional business role. Added villagefund on 2026-08-17
// for the same reason, now that VillageFund is both self-registerable
// (auth.js) and self-requestable as an additional role (organization.js)
// — see FARMER_360_ARCHITECTURE.md §6.
const SESSION_KEYS = [
  "agrolink_lender_session", "agrolink_buyer_session", "agrolink_machinery_session",
  "agrolink_inputsupplier_session", "agrolink_fertilizermixing_session", "agrolink_marketvenue_session",
  "agrolink_villagefund_session", "agrolink_ricetrade_session", "agrolink_coop_session",
];

function findSession() {
  for (const key of SESSION_KEYS) {
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    try {
      const session = JSON.parse(raw);
      if (session && session.access_token) return session;
    } catch (e) {
      // ignore malformed entries and keep looking
    }
  }
  return null;
}

const toastEl = document.getElementById("toast");
function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.className = "toast show" + (isError ? " error" : "");
  setTimeout(() => { toastEl.className = "toast"; }, 3200);
}

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function thaiDate(iso) {
  if (!iso) return "-";
  return new Date(iso).toLocaleDateString("th-TH", { year: "numeric", month: "short", day: "numeric" });
}

// Reuses the existing badge.status-* CSS classes (green/gold/red already
// defined in css/style.css for other status vocab) rather than introducing
// a new color set just for role status.
const ROLE_STATUS_BADGE_CLASS = { Verified: "status-active", Pending: "status-pending", Rejected: "status-declined" };
const ROLE_STATUS_LABEL_TH = { Verified: "อนุมัติแล้ว", Pending: "รอตรวจสอบ", Rejected: "ถูกปฏิเสธ" };

let apiToken = null;

async function api(path, options = {}) {
  const headers = Object.assign({}, options.headers || {}, { Authorization: `Bearer ${apiToken}` });
  if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const res = await fetch(`${API_BASE}${path}`, Object.assign({}, options, { headers }));
  const isJson = (res.headers.get("content-type") || "").includes("application/json");
  const body = isJson ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    const err = new Error((body && body.error) || `request_failed_${res.status}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

function roleCard(r) {
  const badgeClass = ROLE_STATUS_BADGE_CLASS[r.status] || "";
  const badgeLabel = ROLE_STATUS_LABEL_TH[r.status] || r.status;
  return `
    <div class="item-card">
      <div class="row"><span class="title">${escapeHtml(r.label_th)}</span><span class="badge ${badgeClass}">${escapeHtml(badgeLabel)}</span></div>
      <div class="detail-line muted">
        ขอเพิ่มเมื่อ ${thaiDate(r.requested_at)}
        ${r.decided_at ? " · ตัดสินใจเมื่อ " + thaiDate(r.decided_at) : ""}
        ${r.decided_reason ? " · เหตุผล: " + escapeHtml(r.decided_reason) : ""}
      </div>
    </div>
  `;
}

async function loadRoles() {
  try {
    const d = await api("/organization/roles");
    document.getElementById("orgName").textContent = d.org_name || "-";
    document.getElementById("orgInfoSection").innerHTML = `
      <div class="stat-card"><div class="label">ชื่อองค์กร</div><div class="value" style="font-size:16px;">${escapeHtml(d.org_name)}</div></div>
      <div class="stat-card"><div class="label">บทบาทหลัก (ตอนสมัคร)</div><div class="value" style="font-size:16px;">${escapeHtml(d.primary_org_type)}</div></div>
      <div class="stat-card"><div class="label">สถานะยืนยันตัวตนธุรกิจ (KYB)</div><div class="value" style="font-size:16px;">${escapeHtml(d.entity_kyb_status)}</div></div>
    `;

    document.getElementById("notifyEmailInput").value = d.notify_email || "";
    const heldEl = document.getElementById("heldRolesSection");
    heldEl.innerHTML = d.roles.length > 0
      ? d.roles.map(roleCard).join("")
      : `<div class="empty-state">ยังไม่มีบทบาทธุรกิจ</div>`;

    const select = document.getElementById("roleTypeSelect");
    if (d.entity_kyb_status !== "Verified") {
      select.innerHTML = `<option value="">ต้องผ่านการยืนยันตัวตนธุรกิจ (KYB) พื้นฐานก่อน จึงจะขอเพิ่มบทบาทได้</option>`;
      document.getElementById("requestRoleBtn").disabled = true;
    } else if (d.requestable_roles.length === 0) {
      select.innerHTML = `<option value="">ท่านมีบทบาทธุรกิจครบทุกประเภทแล้ว</option>`;
      document.getElementById("requestRoleBtn").disabled = true;
    } else {
      select.innerHTML = d.requestable_roles.map((r) => `<option value="${r.role_type}">${escapeHtml(r.label_th)}</option>`).join("");
      document.getElementById("requestRoleBtn").disabled = false;
    }
  } catch (err) {
    document.getElementById("heldRolesSection").innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("requestRoleBtn").addEventListener("click", async () => {
  const btn = document.getElementById("requestRoleBtn");
  const roleType = document.getElementById("roleTypeSelect").value;
  if (!roleType) return;

  btn.disabled = true;
  try {
    await api("/organization/roles", { method: "POST", body: JSON.stringify({ role_type: roleType }) });
    toast("ส่งคำขอเพิ่มบทบาทเรียบร้อยแล้ว รอการอนุมัติจากเจ้าหน้าที่ผู้ดูแลระบบ");
    await loadRoles();
  } catch (err) {
    const messages = {
      entity_kyb_not_verified: "องค์กรของท่านยังไม่ผ่านการยืนยันตัวตนธุรกิจ (KYB) พื้นฐาน",
      role_already_requested: "ท่านเคยขอบทบาทนี้ไปแล้ว",
    };
    toast(messages[err.body && err.body.error] || "ส่งคำขอไม่สำเร็จ: " + err.message, true);
  } finally {
    btn.disabled = false;
  }
});

// อีเมลรับแจ้งเตือน (PUT /organization/notify-email · grant_market_open_schedule.sql)
document.getElementById("saveNotifyEmailBtn").addEventListener("click", async () => {
  const btn = document.getElementById("saveNotifyEmailBtn");
  const v = document.getElementById("notifyEmailInput").value.trim();
  if (v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) { toast("รูปแบบอีเมลไม่ถูกต้อง", true); return; }
  btn.disabled = true;
  try {
    const r = await api("/organization/notify-email", { method: "PUT", body: JSON.stringify({ notify_email: v }) });
    document.getElementById("notifyEmailInput").value = r.notify_email || "";
    toast(r.notify_email ? `บันทึกแล้ว — แจ้งเตือนจะส่งไปที่ ${r.notify_email}` : "ยกเลิกการรับอีเมลแจ้งเตือนแล้ว");
  } catch (err) {
    toast(err.message === "invalid_email" ? "รูปแบบอีเมลไม่ถูกต้อง" : "บันทึกไม่สำเร็จ: " + err.message, true);
  } finally {
    btn.disabled = false;
  }
});

function init() {
  const session = findSession();
  if (!session) {
    document.getElementById("notLoggedInBox").style.display = "block";
    return;
  }
  apiToken = session.access_token;
  document.getElementById("rolesContent").style.display = "block";
  loadRoles();
}

init();
