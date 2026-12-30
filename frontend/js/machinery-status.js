// แถบสถานะเครื่องจักรกลบนหน้าแรกของเกษตรกร: รถรับงานแล้ว / รอตอบ / รับไม่ได้ (3 วันล่าสุด) — ไม่มีงานค้าง = ไม่แสดง
(async function machineryStatus() {
  const el = document.getElementById("machineryStatus"); if (!el || typeof AgroLinkAPI === "undefined" || !AgroLinkAPI.getSession || !AgroLinkAPI.getSession()) return;
  let rows; try { rows = await AgroLinkAPI.get("/farmer/machinery-bookings"); } catch (e) { return; }
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10); const day = (b) => String(b.preferred_date).slice(0, 10);
  const show = rows.filter((b) => (b.status === "Accepted" && day(b) >= today) || b.status === "Requested" || (b.status === "Declined" && day(b) >= today && b.decided_at && Date.now() - Date.parse(b.decided_at) < 3 * 864e5
    && !rows.some((x) => x.service_key === b.service_key && ["Requested", "Accepted", "Completed"].includes(x.status) && x.requested_at > b.requested_at)));
  if (!show.length) return;
  const SAY = { Accepted: ["#2e7d32", "✅ เจ้าของรถรับงานแล้ว"], Requested: ["#f0a500", "⏳ รอเจ้าของรถตอบ"], Declined: ["#c0392b", "เจ้าของรถรับงานไม่ได้ เลือกรายอื่นได้"] };
  el.textContent = ""; show.slice(0, 3).forEach((b) => {
    const a = document.createElement("a"); a.href = "machinery-marketplace.html"; a.style.cssText = `display:block; background:#fff; border-left:6px solid ${SAY[b.status][0]}; border-radius:12px; box-shadow:0 2px 10px rgba(27,58,31,.08); padding:12px 14px; margin-bottom:10px; text-decoration:none; color:inherit;`;
    const t = document.createElement("strong"); t.style.display = "block"; t.textContent = SAY[b.status][1]; const s = document.createElement("span"); s.style.fontSize = "14px";
    s.textContent = `${b.label_th}${b.quantity_note ? ` ${b.quantity_note}` : ""} · ${new Date(`${day(b)}T12:00:00Z`).toLocaleDateString("th-TH", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" })} · ${b.org_name}`; a.append(t, s); el.append(a);
  });
}());
