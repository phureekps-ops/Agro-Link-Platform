/**
 * AgroLink Platform Ops / Admin Portal — shared API client.
 *
 * Same shape as ../../js/api.js (Farmer Portal), ../../lender/js/api.js
 * (Lender Portal), and ../../buyer/js/api.js (Buyer Portal) — its own
 * localStorage key so an admin session never collides with a farmer/
 * lender/buyer session open in the same browser.
 *
 * The one real difference from the other three: login here is
 * passcode-based (POST /auth/admin-login), NOT claim-based
 * (POST /auth/login) — there is no per-admin identity table in this
 * sandbox, only a single shared ADMIN_PASSCODE. See index.html / login.js
 * for the full note on why.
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

const AUTH_STORAGE_KEY = "agrolink_admin_session";

const AgroLinkAdminAPI = (() => {
  function getSession() {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function setSession(session) {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  }

  function clearSession() {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  }

  function requireSessionOrRedirect() {
    const session = getSession();
    if (!session || !session.access_token) {
      window.location.href = "index.html";
      return null;
    }
    return session;
  }

  /**
   * Login against POST /auth/admin-login — a passcode, not an external
   * subject claim. subject_id is always null for a platform session (see
   * that endpoint's own comments for why).
   */
  async function login(passcode) {
    const res = await fetch(`${API_BASE}/auth/admin-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode }),
    });

    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(body.error || `login_failed_${res.status}`);
      err.status = res.status;
      throw err;
    }
    setSession(body);
    return body;
  }

  function logout() {
    clearSession();
    window.location.href = "index.html";
  }

  /**
   * Authenticated GET/POST helper. On 401 (expired/invalid token) OR 403
   * (valid token, but not a platform subject — e.g. a farmer or
   * organization token), clears the session and bounces back to login
   * rather than rendering a confusing broken dashboard.
   */
  async function request(path, options = {}) {
    const session = getSession();
    const headers = Object.assign({}, options.headers || {});
    if (session && session.access_token) {
      headers["Authorization"] = `Bearer ${session.access_token}`;
    }
    if (options.body && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }

    const res = await fetch(`${API_BASE}${path}`, Object.assign({}, options, { headers }));

    if (res.status === 401) {
      clearSession();
      window.location.href = "index.html?reason=session_expired";
      throw new Error("session_expired");
    }
    if (res.status === 403) {
      // ผู้ดูแลที่ยังเข้าระบบอยู่แต่ไม่มีหน้าที่ในส่วนนี้ (backend lib/adminDuty.js) — ไม่ออกจากระบบ
      const b = await res.clone().json().catch(() => null);
      if (b && b.error === "duty_required") {
        const err = new Error("บัญชีของคุณไม่มีหน้าที่ในส่วนนี้ ขอสิทธิ์จากเจ้าของระบบ");
        err.status = 403; err.body = b;
        throw err;
      }
      clearSession();
      window.location.href = "index.html?reason=not_an_admin";
      throw new Error("not_an_admin");
    }

    if (options.blob && res.ok) return res.blob();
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

  const get = (path) => request(path, { method: "GET" });
  const post = (path, data) => request(path, { method: "POST", body: JSON.stringify(data) });
  const put = (path, data) => request(path, { method: "PUT", body: JSON.stringify(data) });
  // Added for PATCH /admin/agrimap-observations/:id/close (grant_agrimap_
  // water_climate_adapter.sql) — the first PATCH endpoint in this codebase;
  // same shape as put(), just a different HTTP verb for a partial update
  // (closing a warning early) rather than a full replace.
  const patch = (path, data) => request(path, { method: "PATCH", body: JSON.stringify(data) });
  const postBlob = (path, data) => request(path, { method: "POST", body: JSON.stringify(data), blob: true }); // ไฟล์ดาวน์โหลด (.xlsx)
  const del = (path) => request(path, { method: "DELETE" });

  return {
    getSession,
    setSession,
    requireSessionOrRedirect,
    login,
    logout,
    get,
    post,
    put,
    patch,
    postBlob,
    del,
  };
})();
