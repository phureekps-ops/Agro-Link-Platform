// หน้าร้านและ QR ของแผง (backend /market-seller/stall · lib/smartStall.js · grant_market_smart_stall_ss1.sql) — โหลดก่อน js/market.js
window.AgroLinkMarketStall = function marketStall(x) {
  const { esc, num } = window.AgroLinkMarketOrder; const { main, api, toast } = x; let d = null; const btn = (a, t, k = "ghost") => `<button type="button" class="btn btn-${k} btn-sm" ${a}>${t}</button>`;
  const placeText = (b) => (b.place ? [b.place.market, b.place.building, b.place.stall_no && `แผง ${b.place.stall_no}`].filter(Boolean).join(" · ") : "");
  const ERR = { stall_place_missing: "กรอกตลาดและเลขแผงที่เมนูร้านค้าและแผงก่อน", branch_not_active: "สาขานี้พักขายอยู่ เปิดขายก่อน", stall_blocked: "ส่วนกลางระงับหน้าร้านนี้อยู่ ติดต่อส่วนกลาง", stall_not_ready: "ยังไม่เปิดใช้หน้าร้าน QR", staff_permission_denied: "บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้" };
  const say = (e) => ERR[(e.body || {}).error] || "ทำรายการไม่สำเร็จ ลองใหม่อีกครั้ง"; const own = () => x.owner();
  function box(b) {
    const place = placeText(b); const head = `<div class="mo-top"><div><h3 style="margin:0;">${esc(b.name)}</h3><div class="mk-sub">${esc(place || b.address)} ${esc(b.province)}</div></div>`;
    if (!b.status || b.status === "returned") {
      return `<div class="panel mk-p">${head}</div>${b.status ? `<div class="mk-note" style="margin-top:12px;"><b>ส่วนกลางส่งกลับให้แก้</b><div>${esc(b.reason)}</div></div>` : ""}
        ${b.place ? `<p>ผู้ซื้อที่สแกน QR จะเห็นชื่อแผง ที่ตั้ง เบอร์ ${esc(b.contact_phone)} เวลาเปิด สินค้า จำนวนที่เหลือ และราคาทั่วไป</p>${own() ? `<div class="mk-acts">${btn(`data-stask="${b.branch_id}"`, b.status ? "ส่งตรวจอีกครั้ง" : "ขอเปิดหน้าร้าน", "primary")}${btn('data-tab="branches"', "แก้ข้อมูลแผง")}</div>` : ""}` : `<p>กรอกชื่อตลาดและเลขแผงก่อน จึงขอเปิดหน้าร้านได้</p><div class="mk-acts">${btn('data-tab="branches"', "กรอกข้อมูลแผง", "primary")}</div>`}</div>`;
    }
    if (b.status === "waiting") return `<div class="panel mk-p">${head}<span class="mk-chip no">รอตรวจ</span></div><p>ส่วนกลางกำลังตรวจที่ตั้งแผง เปิดแล้วจะแจ้งเตือนและพิมพ์ QR ได้ที่นี่</p></div>`;
    if (b.status === "blocked") return `<div class="panel mk-p">${head}<span class="mk-chip bad">ถูกระงับ</span></div><p>${esc(b.reason)}</p><p class="mk-sub">ผู้ซื้อที่สแกน QR เห็นว่าร้านหยุดรับคำสั่งซื้อ คำสั่งซื้อเดิมทำต่อได้ตามปกติ</p></div>`;
    return `<div class="panel mk-p">${head}<span class="mk-chip ${b.visible ? "ok" : "no"}">${b.visible ? "เปิดอยู่" : "ซ่อนอยู่"}</span></div><div class="sq"><div class="sq-c">${b.qr}</div><div><div class="mk-sub">ผู้ติดตาม</div><b style="font-size:24px;">${num(b.followers)}</b><div class="mk-sub">รับแจ้งเตือน ${num(b.notified)} ราย</div><p style="margin:10px 0 0;overflow-wrap:anywhere;"><a href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.url.replace(/^https?:\/\//, ""))}</a></p></div></div>
      <div class="mk-acts">${btn(`data-stprint="${b.branch_id}"`, "พิมพ์ป้าย QR", "primary")}${btn(`data-stcopy="${b.branch_id}"`, "คัดลอกลิงก์")}${own() ? btn(`data-stshow="${b.branch_id}"`, b.visible ? "ซ่อนหน้าร้าน" : "แสดงหน้าร้าน") : ""}</div>${b.open_from ? "" : '<div class="hint" style="margin-top:10px;">ยังไม่ได้ตั้งเวลาเปิดปิด หน้าร้านจึงแสดงว่าเปิดตลอด ตั้งได้ที่ร้านค้าและแผง</div>'}</div>`;
  }
  const css = "<style>.sq{display:flex;flex-wrap:wrap;gap:18px;align-items:center;margin:14px 0}.sq-c{width:168px;flex:none}.sq-c svg{display:block;width:100%;height:auto}.sq>div:last-child{flex:1;min-width:180px}</style>";
  function draw() { if (!d.ready || !d.open) { main.innerHTML = '<div class="empty-state">ยังไม่เปิดใช้หน้าร้าน QR</div>'; return; } main.innerHTML = `${css}${d.branches.length ? d.branches.map(box).join("") : `<div class="mk-note">เพิ่มแผงก่อน ${btn('data-tab="branches"', "เพิ่มแผง", "primary")}</div>`}`; }
  /** ป้าย A5 ติดหน้าแผง · ถ้าย้ายแผงพิมพ์ใหม่ได้ รหัสใน QR ไม่เปลี่ยน */
  function poster(b) {
    const w = window.open("", "_blank"); if (!w) { toast("เบราว์เซอร์กันหน้าต่างพิมพ์ อนุญาตป๊อปอัปแล้วลองใหม่", true); return; }
    w.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>QR ${esc(b.name)}</title><style>@page{size:A5;margin:10mm}*{box-sizing:border-box}body{margin:0;color:#111;font-family:"Noto Sans Thai",Sarabun,sans-serif;text-align:center}h1{margin:0 0 4px;font-size:34px;line-height:1.3;overflow-wrap:anywhere}p{margin:0;font-size:19px;line-height:1.5}.q{width:92mm;margin:8mm auto 6mm}.q svg{display:block;width:100%;height:auto}b{display:block;font-size:26px;line-height:1.4}small{display:block;margin-top:6mm;font-size:14px;color:#444}</style></head><body><h1>${esc(b.name)}</h1><p>${esc(placeText(b))}</p><div class="q">${b.qr}</div><b>สแกนดูของวันนี้และราคา</b><p>สั่งซื้อและติดตามแผงได้</p><small>${esc(b.url.replace(/^https?:\/\//, ""))}</small></body></html>`); w.document.close(); setTimeout(() => w.print(), 400);
  }
  async function page() { d = await api("GET", "/stall"); if (!x.active("stall")) return; window.history.replaceState(null, "", "#stall"); draw(); }
  main.addEventListener("click", async (e) => {
    if (!x.active("stall")) return; const t = e.target.closest("button"); if (!t) return; const s = t.dataset; const b = d && d.branches.find((z) => z.branch_id === (s.stask || s.stprint || s.stcopy || s.stshow)); if (!b) return;
    if (s.stprint) { poster(b); return; } if (s.stcopy) { try { await navigator.clipboard.writeText(b.url); toast("คัดลอกลิงก์แล้ว"); } catch (er) { window.prompt("คัดลอกลิงก์นี้", b.url); } return; } // eslint-disable-line no-alert
    if (s.stshow && b.visible && !window.confirm("ซ่อนหน้าร้าน? ผู้ที่สแกน QR จะไม่เห็นสินค้าจนกว่าจะแสดงอีกครั้ง")) return; // eslint-disable-line no-alert
    t.disabled = true; try { d = s.stask ? await api("POST", `/stall/${b.branch_id}/ask`, {}) : await api("PUT", `/stall/${b.branch_id}`, { visible: !b.visible }); toast(s.stask ? "ส่งตรวจแล้ว" : "บันทึกแล้ว"); draw(); } catch (er) { if (er.message !== "session") toast(say(er), true); if (t.isConnected) t.disabled = false; }
  });
  return { page };
};
