/**
 * AgroLink Farmer Portal — shared API client.
 *
 * Talks to the Backend API Gateway built earlier (Node/Express + PostgreSQL,
 * see ../backend). Change API_BASE if the gateway runs somewhere other than
 * localhost:4000 (e.g. once deployed).
 */
const API_BASE = (["localhost", "127.0.0.1"].includes(window.location.hostname) || window.location.hostname.endsWith(".localhost"))
  ? "http://localhost:4000"
  : "https://agrolink-backend-vhv6.onrender.com";
// Local dev talks to the backend on localhost:4000. Any other hostname
// (i.e. once this file is served from a Render Static Site) talks to the
// deployed backend instead. Render appends a random suffix to every
// *.onrender.com URL regardless of service name (e.g. "-vhv6" here) --
// if the backend gets redeployed under a new URL, update it above to
// match exactly what's shown on the service's page in the Render
// Dashboard, not just the service name.

const AUTH_STORAGE_KEY = "agrolink_farmer_session";

const AgroLinkAPI = (() => {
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
      window.location.href = "farmer-login.html";
      return null;
    }
    return session;
  }

  /**
   * Login against POST /auth/login.
   * `externalSubjectClaim` simulates the already-verified `sub` claim of an
   * OIDC token — see the backend README for why this is a mock in this
   * environment (no real IdP connected).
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

  /**
   * Register against POST /auth/register. On success the backend
   * auto-issues a session token (same shape as login), so a new farmer
   * lands straight in the dashboard without a separate login step.
   */
  async function register({ fullName, phone, nationalId, regionCode, districtCode, memberships, referralCode }) {
    const res = await fetch(`${API_BASE}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: fullName,
        phone,
        national_id: nationalId,
        region_code: regionCode,
        district_code: districtCode,
        // สมาชิกภาพที่เกษตรกรแจ้ง [{ org_id, member_no }] — รอหน่วยงานยืนยัน (ไม่บังคับ)
        memberships: memberships && memberships.length ? memberships : undefined,
        // รหัสลิงก์ชวนสมัครของตัวแทนจังหวัด (?ref= · grant_provincial_agent_p1.sql) — ไม่บังคับ
        referral_code: referralCode || undefined,
      }),
    });

    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(body.error || `register_failed_${res.status}`);
      err.status = res.status;
      throw err;
    }
    setSession(body);
    return body;
  }

  function logout() {
    clearSession();
    window.location.href = "farmer-login.html";
  }

  /**
   * Authenticated GET/POST helper. On 401 (expired/invalid token), clears
   * the session and bounces back to login — mirrors how a real SPA should
   * react to a dead session rather than showing a confusing error screen.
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
      window.location.href = "farmer-login.html?reason=session_expired";
      throw new Error("session_expired");
    }

    const isJson = (res.headers.get("content-type") || "").includes("application/json");
    const body = isJson ? await res.json().catch(() => null) : null;

    if (!res.ok) {
      // 402 = เมนูอยู่ในแพ็กเกจที่สูงกว่า (grant_farmer_plans.sql) — ข้อความภาษาไทยให้ทุกหน้าที่แสดง err.message
      if (res.status === 402 && body && /^plan_/.test(body.error || "")) {
        const tierTh = { free: "ฟรี", pro: "Pro", max: "Max" }[body.required_tier] || body.required_tier;
        const err = new Error(body.error === "plan_read_only"
          ? `${body.feature_label || "เมนูนี้"} ดูข้อมูลเดิมได้อย่างเดียว — ต่ออายุแพ็กเกจ ${tierTh} ได้ที่ "แพ็กเกจของฉัน" ในหน้าหลักเกษตรกร`
          : `${body.feature_label || "เมนูนี้"} ใช้ได้ในแพ็กเกจ ${tierTh} ขึ้นไป — อัปเกรดได้ที่ "แพ็กเกจของฉัน" ในหน้าหลักเกษตรกร`);
        err.status = 402;
        err.body = body;
        throw err;
      }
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

  return {
    getSession,
    requireSessionOrRedirect,
    login,
    register,
    logout,
    get,
    post,
    put,
  };
})();
