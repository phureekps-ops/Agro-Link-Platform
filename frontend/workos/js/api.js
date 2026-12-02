/**
 * AgroLink WorkOS — API client (backend/src/routes/workos.js)
 * token ของ WorkOS เก็บแยกจากพอร์ทัลอื่น (agrolink_workos_session) และใช้กับ API ของแพลตฟอร์มไม่ได้
 */
const WO_API_BASE = (["localhost", "127.0.0.1"].includes(window.location.hostname))
  ? "http://localhost:4000"
  : "https://agrolink-backend-vhv6.onrender.com";
const WO_KEY = "agrolink_workos_session";

const WO = (() => {
  const session = () => { try { return JSON.parse(localStorage.getItem(WO_KEY)); } catch (e) { return null; } };
  const setSession = (s) => localStorage.setItem(WO_KEY, JSON.stringify(s));
  const logout = () => { localStorage.removeItem(WO_KEY); window.location.href = "index.html"; };
  async function req(method, path, body) {
    const s = session();
    const headers = {};
    if (s && s.access_token) headers.Authorization = `Bearer ${s.access_token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res;
    try {
      res = await fetch(WO_API_BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      const err = new Error("network"); err.body = { error: "network" }; throw err;
    }
    if (res.status === 401 && !path.startsWith("/workos/auth/")) {
      localStorage.removeItem(WO_KEY);
      window.location.href = "index.html?reason=session_expired";
      throw new Error("session_expired");
    }
    const data = (res.headers.get("content-type") || "").includes("json") ? await res.json().catch(() => ({})) : await res.text();
    if (!res.ok) { const err = new Error((data && data.error) || `http_${res.status}`); err.status = res.status; err.body = data; throw err; }
    return data;
  }
  async function download(path, filename) {
    const s = session();
    const res = await fetch(WO_API_BASE + path, { headers: { Authorization: `Bearer ${s.access_token}` } });
    if (!res.ok) throw new Error(`http_${res.status}`);
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url; if (filename) a.download = filename; a.target = "_blank"; a.rel = "noopener";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  return {
    session, setSession, logout, download,
    get: (p) => req("GET", p), post: (p, b) => req("POST", p, b || {}), patch: (p, b) => req("PATCH", p, b || {}),
    put: (p, b) => req("PUT", p, b || {}), del: (p) => req("DELETE", p),
  };
})();
