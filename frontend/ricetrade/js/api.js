/**
 * AgroLink ตลาดข้าวสารส่งออก (หยงดิจิทัล) — shared API client (backend/src/routes/ricetrade.js).
 * พอร์ทัลเดียวใช้ร่วม หยง / ผู้ส่งออก / โรงสี / ผู้ขนส่ง — 403 ทุกกรณีคงเซสชันไว้ (เป็นสิทธิ์ตามบทบาท ไม่ใช่บัญชีผิดประเภท)
 *
 * Same shape as ../../js/api.js (Farmer Portal) and ../../lender/js/api.js
 * (Lender Portal), kept as its own copy for the same reason: a distinct
 * localStorage key so a farmer/lender/buyer session in the same browser
 * never collide, and redirect targets that point at this folder's own
 * pages.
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

const AUTH_STORAGE_KEY = "agrolink_ricetrade_session";

const AgroLinkRiceAPI = (() => {
  // ผู้ส่งออก (พอร์ทัลผู้รับซื้อ) ผู้ขนส่ง (พอร์ทัลโลจิสติกส์) ผู้ให้กู้ (พอร์ทัลผู้ให้กู้) และผู้จำหน่ายสินค้า/ปัจจัยการผลิต (ขายปุ๋ย) กดลิงก์เข้ามาได้โดยไม่ต้องเข้าสู่ระบบซ้ำ —
  // JWT ขององค์กรเป็นตัวเดียวกันทุกพอร์ทัล (ดู js/manage-roles.js) จึงคัดลอกมาใช้เมื่อยังไม่มีเซสชันของหน้านี้
  const HANDOFF_KEYS = ["agrolink_buyer_session", "agrolink_logistics_session", "agrolink_lender_session", "agrolink_inputsupplier_session"];
  function parse(raw) {
    if (!raw) return null;
    try {
      const s = JSON.parse(raw);
      return s && s.access_token ? s : null;
    } catch (e) {
      return null;
    }
  }
  function getSession() {
    const own = parse(localStorage.getItem(AUTH_STORAGE_KEY));
    if (own) return own;
    for (const key of HANDOFF_KEYS) {
      const s = parse(localStorage.getItem(key));
      if (s) { localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(s)); return s; }
    }
    return null;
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
      window.location.href = "signin.html";
      return null;
    }
    return session;
  }

  /**
   * Login against POST /auth/login — the SAME endpoint the Farmer and
   * Lender Portals both use. security.resolve_subject_from_external_claim()
   * already resolves a claim to either a farmer or an organization
   * (regardless of org_type), so no separate buyer-login endpoint exists.
   */
  async function login(externalSubjectClaim) {
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ external_subject_claim: externalSubjectClaim }),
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
    const other = 'agrolink_buyer_session';
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (raw && raw === localStorage.getItem(other)) localStorage.removeItem(other);
    clearSession();
    window.location.href = "index.html";
  }

  /**
   * Authenticated GET/POST helper. On 401 (expired/invalid token), clears
   * the session and bounces back to login. On 403, there are two distinct
   * cases the backend now tells apart:
   *   - 'kyb_not_verified': a REAL Buyer-org token, just not yet approved
   *     (e.g. freshly self-registered via register-provider.html). The
   *     session is kept and a normal (non-redirecting) error is thrown so
   *     dashboard.js can render a "your application is under review" state.
   *   - anything else (a farmer or a different kind of organization):
   *     clears the session and bounces back to login rather than rendering
   *     a confusing broken dashboard.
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
      window.location.href = location.pathname.endsWith("/palm-mill.html") ? "../login.html?next=palm-mill" : location.pathname.endsWith("/produce-plant.html") ? "../login.html?next=produce-plant" : location.pathname.endsWith("/starch-mill.html") ? "../login.html?next=starch-mill" : location.pathname.endsWith("/feed-mill.html") ? "../login.html?next=feed-mill" : location.pathname.endsWith("/mill.html") ? "../login.html?next=mill" : location.pathname.endsWith('/index.html') || location.pathname.endsWith('/ricetrade/') ? '../login.html?next=exporter' : 'signin.html?reason=session_expired';
      throw new Error("session_expired");
    }
    if (res.status === 403) {
      const body = await res.json().catch(() => ({}));
      const err = new Error(body.error || "forbidden");
      err.status = 403;
      err.body = body;
      throw err;
    }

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
  // Added for PUT /buyer/price-quotes (daily rice-buying-price
  // announcement) — every prior Buyer Portal route only ever needed
  // GET/POST, so this client never had a put() helper until now.
  const put = (path, data) => request(path, { method: "PUT", body: JSON.stringify(data) });
  // ไฟล์หลักฐาน (ภาพ/PDF) ต้องแนบ token จึงเปิดด้วย <a href> ตรง ๆ ไม่ได้ — ดึงเป็น blob แล้วเปิดในแท็บใหม่
  async function getBlob(path) {
    const session = getSession();
    const res = await fetch(`${API_BASE}${path}`, { headers: session && session.access_token ? { Authorization: `Bearer ${session.access_token}` } : {} });
    if (!res.ok) { const err = new Error(`request_failed_${res.status}`); err.status = res.status; err.body = await res.json().catch(() => ({})); throw err; }
    return res.blob();
  }

  return {
    getSession,
    requireSessionOrRedirect,
    login,
    logout,
    get,
    post,
    put,
    getBlob,
  };
})();
