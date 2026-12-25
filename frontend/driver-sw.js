// หน้าคนขับเปิดได้เมื่อไม่มีสัญญาณ (ระบบขนส่งรวม ช่วง 5) — เก็บเฉพาะไฟล์หน้าเว็บนี้ ไม่เก็บข้อมูลงาน (ข้อมูลอยู่ใน IndexedDB ของเครื่อง)
const CACHE = "agrolink-driver-v5";
const FILES = ["driver-work.html", "css/style.css", "js/api.js", "js/driver-work.js"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x.startsWith("agrolink-driver-") && x !== CACHE).map((x) => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url); const base = new URL("./", self.location).pathname;
  if (e.request.method !== "GET" || u.origin !== self.location.origin || !FILES.includes(u.pathname.slice(base.length))) return;
  // มีสัญญาณ = ใช้ไฟล์ล่าสุด · ไม่มีสัญญาณ = ใช้ไฟล์ที่เก็บไว้
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then((x) => x.put(u.pathname, c)); } return r; }).catch(() => caches.match(u.pathname).then((r) => r || Response.error())));
});
