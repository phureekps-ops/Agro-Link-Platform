// บริหารธุรกิจจังหวัด: งานวันนี้ ออเดอร์ คิวรถ รถประจำและสำรอง ตรวจรับ (backend /agent/business · grant_ceo_business_cb1.sql) โหลดหลัง landing.js ก่อน dashboard.js
// เมนู "ผลไม้เปิดท้ายตู้" และ "รายได้ธุรกิจ" เปิดหน้าลงสินค้าและส่วนแบ่งรายได้เดิม · ข้อมูลที่ได้รับไม่มีราคา
let bzCtx = null; let bzSeq = 0; let bzScroll = null; let bzAsk = null; const bzF = { site: "", date: "", status: "", state: "", queue: "" };
const bzReset = () => { bzCtx = null; bzAsk = null; bzScroll = null; Object.assign(bzF, { site: "", date: "", status: "", state: "", queue: "" }); };
const BZ_ERR = { business_not_enabled: "ส่วนกลางยังไม่เปิดเมนูนี้ให้องค์กรของท่าน", business_not_ready: "ยังใช้ไม่ได้ ทีมงาน AgroLink กำลังเตรียมฐานข้อมูล", site_not_found: "ไม่พบจุดลงสินค้านี้ หรือท่านไม่ได้ดูแลแล้ว", already_allowed: "องค์กรของท่านขายสินค้าได้แล้ว", queue_not_found: "คิวนี้ไม่ใช่คิวขององค์กรท่าน", request_not_found: "คำขอนี้ปิดไปแล้ว" };
const bzErr = (e) => { const b = (e && e.body) || {}; return b.field === "reason" ? "กรอกเหตุผลอย่างน้อย 3 ตัวอักษร" : BZ_ERR[b.error] || (e instanceof TypeError ? "เชื่อมต่อระบบไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง" : errText(e)); };
const bzTime = (v) => new Date(v).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const bzQs = (o = {}) => { const p = new URLSearchParams(Object.entries({ province: can("view") ? province : "", site_id: bzF.site, ...o }).filter(([, v]) => v)); return p.size ? `?${p}` : ""; };
const bzGet = (u, o) => AgroLinkAgentAPI.get(`/agent/business/${u}${bzQs(o)}`);
const bzB = (label, attrs, cls = "btn-ghost") => `<button type="button" class="btn ${cls} btn-sm" ${attrs}>${label}</button>`;
const BZ_NEXT = {
  accept: ["ผู้ขายขอให้ทีมช่วยลงสินค้า", "ตอบรับงาน"], paused: ["หยุดชั่วคราว รอผู้ขายกดขายต่อ", "ดูรายละเอียด"], open: ["ถึงแล้ว รอเปิดท้ายนับของ", "เปิดท้ายนับของ"], late: ["เลยเวลาถึงแล้ว", "เช็กอินหรือโทรคนขับ"], wait: ["กำลังมา", "ดูรายละเอียด"],
  short: ["ของไม่พอ รอผู้ซื้อยืนยันยอดใหม่", "ดูยอดขาด"], hand: ["มีของพร้อมส่งมอบ", "ส่งมอบ"], dispatch: ["มีออเดอร์พร้อมจัดรถ", "ดูออเดอร์"], confirm: ["รอผู้ซื้อยืนยันยอด", "ดูออเดอร์"], pay: ["รอผู้ซื้อจ่ายเงินให้ผู้ขาย", "ดูออเดอร์"], truck: ["เรียกรถแล้ว", "ดูออเดอร์"], watch: ["ไม่มีงานค้าง", "ดูรายละเอียด"],
};
const BZ_ST = { short: ["ของขาด", "status-declined"], confirm: ["รอผู้ซื้อยืนยัน", "status-pending"], dispatch: ["พร้อมจัดรถ", "status-approved"], pickup: ["พร้อมให้มารับ", "status-approved"], pay: ["รอจ่ายเงิน", "status-pending"], truck: ["เรียกรถแล้ว", "status-active"], hold: ["หยุดไว้ก่อน", "status-declined"], checking: ["รอตรวจคุณภาพ", "status-pending"], coming: ["ของยังไม่นับ", "status-pending"], handed: ["ส่งมอบครบ", "status-approved"] };
const BZ_WHY = { landing_not_accepted: "ทีมยังไม่ได้รับงานรถคันนี้", not_opened: "ยังไม่เปิดท้ายนับของ", paused: "รถคันนี้หยุดชั่วคราว รอผู้ขายกดขายต่อ", change_open: "มีเรื่องขอแก้ไขคำสั่งซื้อค้างอยู่", seller_not_confirmed: "รอผู้ขายยืนยันคำสั่งซื้อ", checking: "สินค้าบางรายการรอตรวจคุณภาพ", buyer_not_confirmed: "รอผู้ซื้อยืนยันยอด", not_paid: "ผู้ซื้อยังจ่ายเงินให้ผู้ขายไม่ครบ จึงยังส่งมอบไม่ได้" };
const BZ_MODE = { pickup: "ผู้ซื้อมารับเอง", buyer_arranges: "ผู้ซื้อเรียกรถเอง", seller_delivers: "ผู้ขายจัดส่ง" };

async function bzLoad() { const c = await bzGet("context"); if (!c.enabled) throw Object.assign(new Error("business_not_enabled"), { body: { error: "business_not_enabled" } }); if (bzF.site && !c.sites.some((s) => s.site_id === bzF.site)) bzF.site = ""; bzCtx = c; return c; }
const bzBar = (extra = "", now = null) => `<div class="filter-bar bz-bar">${bzCtx.sites.length ? `<div class="field"><label for="bzSite">จุดลงสินค้า</label><select id="bzSite"><option value="">ทุกจุดที่ดูแล</option>${bzCtx.sites.map((s) => `<option value="${s.site_id}"${s.site_id === bzF.site ? " selected" : ""}>${esc(s.name)}${s.status === "closed" ? " (ปิดรับ)" : ""}</option>`).join("")}</select></div>` : ""}${extra}<div class="field bz-now"><span class="ld-s">${now ? `อัปเดต ${bzTime(now)}` : ""}</span> ${bzB("โหลดใหม่", "data-bzre")}</div></div>`;
const bzDate = (label, v) => `<div class="field"><label for="bzDate">${label}</label><input type="date" id="bzDate" value="${v}"></div>`;

/** เปิดหน้าลงสินค้าของคันนี้ แล้วปุ่มกลับพามาที่รายการเดิม ตัวกรองและตำแหน่งเดิม */
async function bzOpen(id) { const from = tab; const y = window.scrollY; ldCur = await AgroLinkAgentAPI.get(`/agent/landing/${id}`); ldForm = null; ldReturn = () => { bzScroll = y; bzGo(from); }; bzTab("landing"); window.history.replaceState(null, "", `#landing=${id}`); ldDraw(); window.scrollTo(0, 0); }
const bzTab = (t) => { tab = t; let on = false; document.querySelectorAll(".ag-tab").forEach((x) => { const m = !on && x.dataset.tab === t && x.style.display !== "none"; x.classList.toggle("active", m); on = on || m; }); };
const bzGo = (t) => { bzTab(t); render(); };

async function business() {
  const my = ++bzSeq; const y = bzScroll; bzScroll = null;
  try {
    await bzLoad(); const h = await { biz: bzHome, "biz-orders": bzOrders, "biz-qc": bzChecks, "biz-queue": bzQueue, "biz-trucks": bzTrucks }[tab](); if (my !== bzSeq || !tab.startsWith("biz")) return;
    content.innerHTML = h; if (y !== null) window.scrollTo(0, y); if (tab === "biz-queue" && bzCtx.can.queue) AgroLinkTruckQueue.mountOwner(document.getElementById("bzOwn"), { api: AgroLinkAgentAPI, base: "/queue-owner", toast }).load();
  } catch (e) { if (my === bzSeq && tab.startsWith("biz")) content.innerHTML = `<div class="empty-state"><strong>โหลดไม่ได้</strong><br>${esc(bzErr(e))}<div style="margin-top:12px;">${bzB("ลองอีกครั้ง", "data-bzre", "btn-primary")}</div></div>`; }
}

// ---------------------------------------------------------------- งานวันนี้
function bzSteps() {
  const c = bzCtx; const s = c.steps; const L = [];
  if (c.can.site) L.push([s.site, "เปิดจุดลงสินค้า", "เช่น ตลาดไท ผู้ขายจะค้นหาชื่อจุดนี้ตอนลงประกาศ", bzB("เปิดจุด", 'data-bzgo="landing"', "btn-primary")], [s.team, "กำหนดผู้ประสานงานตลาด", "เพิ่มคนในเมนูทีม แล้วเลือกชื่อที่จุดลงสินค้า", bzB("ไปที่จุดลงสินค้า", 'data-bzgo="landing"')]);
  if (c.can.invite) L.push([s.invite, "ชวนผู้ขาย ผู้ซื้อ และรถ", "ใช้ลิงก์แนะนำของท่าน ลิงก์ไม่เปิดให้เห็นข้อมูลออเดอร์ของผู้สมัคร", bzB("ไปที่ลิงก์แนะนำ", 'data-bzgo="invites"')]);
  if (c.can.ask) L.push([s.queue, "มีคิวรถในจังหวัด", "ตรวจรับสินค้าได้แม้ยังไม่มีคิว", bzB("ดูคิวรถ", 'data-bzgo="biz-queue"')]);
  const left = L.filter(([ok]) => !ok); return left.length ? `<div class="panel bz-steps"><strong>เริ่มงานในจังหวัดนี้</strong> <span class="ld-s">เสร็จแล้ว ${num(L.length - left.length)} จาก ${num(L.length)} ขั้น</span>${left.map(([, t, d, b]) => `<div class="ld-row"><div><b>${t}</b><div class="ld-s">${d}</div></div>${b}</div>`).join("")}</div>` : "";
}
async function bzHome() {
  if (!bzCtx.can.orders) return `${bzSteps()}<div class="empty-state">บทบาทของท่านไม่ได้ดูแลงานหน้าลานและออเดอร์ ดูคิวรถในจังหวัดได้ที่เมนูบริหารคิวรถ</div>`;
  const d = await bzGet("today", { date: bzF.date }); const c = d.counts; const N = [["accept", "รอตอบรับงาน", "คัน", "landing"], ["coming", "กำลังมา", "คัน", "biz-qc"], ["open", "รอเปิดท้าย", "คัน", "biz-qc"], ["short", "ของขาด", "ออเดอร์", "biz-orders"], ["confirm", "รอผู้ซื้อยืนยัน", "ออเดอร์", "biz-orders"], ["dispatch", "พร้อมจัดรถ", "ออเดอร์", "biz-orders"], ["pickup", "พร้อมให้มารับ", "ออเดอร์", "biz-orders"]];
  const row = (j) => { const [t, b] = BZ_NEXT[j.next]; const say = j.next === "short" ? j.short.map((s) => `ขาด ${esc(s.name)} ${ldQty(s.qty)} ${esc(s.unit)}`).join(" · ") : j.count[j.next] ? `${t} ${num(j.count[j.next])} ราย` : t; const list = ["short", "dispatch", "confirm", "pay", "truck"].includes(j.next);
    return `<div class="item-card bz-job"><div class="row"><span class="title">${j.arrived ? "ถึงแล้ว" : bzTime(j.at)} · ${esc(j.spot || j.site)}</span><span class="badge ${["short", "paused", "late"].includes(j.next) ? "status-declined" : ["accept", "open", "confirm", "pay"].includes(j.next) ? "status-pending" : "status-active"}">${say}</span></div>
      <div class="detail-line">${esc(j.title)} · ${esc(j.truck_no)} · จอง ${num(j.orders)} ราย</div><div class="detail-line muted">${esc(j.site)}${j.member ? ` · ผู้รับผิดชอบ ${esc(j.member)}` : ""} · ผู้ขาย ${esc(j.seller)}</div><div class="action-row">${bzB(b, list ? `data-bzst="${j.next}"` : `data-bzopen="${j.tail_id}"`, ["wait", "watch"].includes(j.next) ? "btn-ghost" : "btn-primary")}</div></div>`; };
  return `${bzBar(bzDate("งานถึงวันที่", d.date), d.now)}${bzSteps()}<div class="bz-nums">${N.map(([k, t, u, to]) => `<button type="button" class="bz-num${c[k] ? "" : " zero"}" data-bzto="${to}" data-k="${k}"><span>${t}</span><b>${num(c[k])}</b><span>${u}</span></button>`).join("")}</div>
    <h3 class="ld-h">งานที่ต้องทำ</h3>${d.jobs.length ? `<div class="bz-list">${d.jobs.map(row).join("")}</div>` : `<div class="empty-state">${bzCtx.sites.length ? "ไม่มีรถหรือออเดอร์ที่ต้องทำถึงวันที่เลือก" : "ยังไม่มีจุดลงสินค้าที่ท่านดูแล"}</div>`}${d.later ? `<p class="ld-s">มีรถที่จะมาหลังวันที่เลือกอีก ${num(d.later)} คัน เปลี่ยนวันที่เพื่อดู</p>` : ""}`;
}

// ---------------------------------------------------------------- ออเดอร์สินค้า
async function bzOrders() {
  const d = await bzGet("orders", { date: bzF.date, status: bzF.status, cursor: bzF.cursor }); const c = d.counts; const sum = Object.entries(c).reduce((s, [k, v]) => s + (k === "handed" ? 0 : v), 0);
  const chip = (k, t, n) => `<button type="button" class="btn btn-sm ${k === bzF.status ? "btn-primary" : "btn-ghost"}" aria-pressed="${k === bzF.status}" data-bzst="${k}">${t} (${num(n)})</button>`;
  const line = (l) => `<tr><td>${esc(l.name)}</td><td class="ag-num">${ldQty(l.booked)}</td><td class="ag-num">${l.ready === null ? "–" : ldQty(l.ready)}</td><td class="ag-num${l.short ? " ag-neg" : ""}">${l.ready === null ? "–" : l.short ? `<b>ขาด ${ldQty(l.short)}</b>` : "ครบ"}</td><td>${esc(l.unit)}</td></tr>`;
  const card = (o) => { const why = (o.state === "dispatch" ? [`ของครบแล้ว ${o.paid ? (o.mode === "buyer_arranges" ? "ผู้ซื้อเรียกรถได้" : "ผู้ขายจัดรถส่งได้") : "รอผู้ซื้อจ่ายเงินให้ผู้ขายก่อนส่งมอบ"}`] : o.blockers.filter((b) => BZ_WHY[b]).slice(0, 1).map((b) => BZ_WHY[b]));
    return `<div class="item-card"><div class="row"><span class="title">${esc(o.buyer_name)}</span><span class="badge ${BZ_ST[o.state][1]}">${BZ_ST[o.state][0]}</span></div><div class="detail-line">${esc(o.sale_no)} · ${BZ_MODE[o.mode]}${o.to_province ? ` · ส่ง${esc(o.to_province)}` : ""}${o.kg ? ` · ${ldQty(o.kg)} กก.` : ""}</div>
      <div class="pb-scroll bz-lines"><table class="ag-tbl"><thead><tr><th>สินค้า</th><th class="ag-num">${o.counted && !o.ask ? "ยืนยัน" : "จอง"}</th><th class="ag-num">ตรวจผ่าน</th><th class="ag-num">สถานะ</th><th>หน่วย</th></tr></thead><tbody>${o.lines.map(line).join("")}</tbody></table></div>
      ${why.map((w) => `<div class="detail-line">${w}</div>`).join("")}${o.truck ? `<div class="detail-line">งานรถ ${esc(o.truck.job_no)}</div>` : ""}<div class="detail-line muted">${esc(o.title)} · ${esc(o.truck_no)} · ${esc(o.site)}${o.spot ? ` ${esc(o.spot)}` : ""} · ผู้ขาย ${esc(o.seller)}</div>
      <div class="action-row">${bzB(o.allowed_actions.includes("hand") ? "ไปส่งมอบ" : "เปิดงานลงสินค้า", `data-bzopen="${o.tail_id}"`, o.allowed_actions.includes("hand") ? "btn-primary" : "btn-ghost")}${o.state === "short" && o.seller_phone ? ldTel(o.seller_phone, "ผู้ขาย") : ""}</div></div>`; };
  return `${bzBar(bzDate("วันที่รถถึง (ไม่เลือก = ทุกวัน)", bzF.date), d.now)}<div class="ld-tabs" role="group" aria-label="สถานะออเดอร์">${chip("", "ที่ยังไม่จบ", sum)}${Object.keys(BZ_ST).filter((k) => c[k] || k === bzF.status).map((k) => chip(k, BZ_ST[k][0], c[k])).join("")}</div>
    ${d.orders.length ? `<div class="bz-list">${d.orders.map(card).join("")}</div>` : `<div class="empty-state">${bzF.status || bzF.date || bzF.site ? "ไม่มีออเดอร์ตามที่เลือก" : "ยังไม่มีออเดอร์ เมื่อผู้ซื้อจองของจากรถที่ลงที่จุดของท่าน จะขึ้นที่นี่"}</div>`}<div class="action-row" style="margin-top:12px;">${bzF.cursor ? bzB("← หน้าแรก", 'data-bzpage=""') : ""}${d.next_cursor ? bzB("ดูต่อ →", `data-bzpage="${d.next_cursor}"`) : ""}</div>`;
}

// ---------------------------------------------------------------- ตรวจรับ
async function bzChecks() {
  const d = await bzGet("checks", { state: bzF.state }); const G = [["mismatch", "ยอดไม่ตรง รอผู้ซื้อยืนยัน"], ["paused", "หยุดชั่วคราว"], ["open", "รอเปิดท้ายนับของ"], ["coming", "กำลังมา"], ["ready", "นับแล้ว พร้อมส่งมอบ"], ["done", "จบแล้ว"]]; const ACT = { opened: "เปิดท้ายนับของ", recounted: "นับใหม่", paused: "หยุดชั่วคราว", resumed: "ผู้ขายเปิดต่อ" }; const DO = { mismatch: "ดูหรือนับใหม่", paused: "ดูรายละเอียด", open: "เปิดท้ายนับของ", coming: "เช็กอินเมื่อถึง", ready: "ส่งมอบ", done: "ดูใบลงสินค้า" };
  const card = (t) => `<div class="item-card"><div class="row"><span class="title">${esc(t.title)}</span><span class="ld-s">${t.arrived_at ? `ถึง ${bzTime(t.arrived_at)}` : `${t.late ? "เลยเวลา " : "ราว "}${bzTime(t.eta)}`}</span></div><div class="detail-line">${esc(t.landing_no)} · ${esc(t.truck_no)} · ${esc(t.site)}${t.spot ? ` ${esc(t.spot)}` : ""}${t.member ? ` · ${esc(t.member)}` : ""}</div>${t.paused_reason ? `<div class="detail-line"><b>${esc(t.paused_reason)}</b></div>` : ""}
      ${t.opened_at ? `<div class="pb-scroll bz-lines"><table class="ag-tbl"><thead><tr><th>สินค้า</th><th class="ag-num">แจ้ง</th><th class="ag-num">นับได้</th><th class="ag-num">เสีย</th><th class="ag-num" title="ของดีเทียบกับที่แจ้ง">ต่าง</th></tr></thead><tbody>${t.lines.map((l) => `<tr><td>${esc(l.name)} (${esc(l.unit)})${l.grades ? `<div class="ld-s">${l.grades.map((g) => `${esc(g.name)} ${ldQty(g.qty)}`).join(" · ")}</div>` : ""}</td><td class="ag-num">${ldQty(l.declared)}</td><td class="ag-num">${ldQty(l.actual)}</td><td class="ag-num">${ldQty(l.damaged)}</td><td class="ag-num${l.diff < 0 ? " ag-neg" : ""}">${l.diff > 0 ? "+" : ""}${ldQty(l.diff)}</td></tr>`).join("")}</tbody></table></div>` : ""}
      ${t.short_orders ? `<div class="detail-line">ของไม่พอ ${num(t.short_orders)} ออเดอร์ ระบบแจ้งผู้ขายและผู้ซื้อแล้ว</div>` : ""}${t.history.length ? `<details><summary>ประวัติการนับ ${num(t.history.length)} รายการ${t.photos ? ` · รูป ${num(t.photos)}` : ""}</summary>${t.history.map((h) => `<div class="ld-s">${bzTime(h.created_at)} ${ACT[h.action]}${h.product ? ` ${esc(h.product)}: นับได้ ${ldQty(h.actual)} เสีย ${ldQty(h.damaged)}` : ""}${h.reason ? ` — ${esc(h.reason)}` : ""} โดย ${esc(h.by)}</div>`).join("")}</details>` : ""}
      <div class="action-row">${bzB(DO[t.step], `data-bzopen="${t.tail_id}"`, ["mismatch", "open", "ready"].includes(t.step) ? "btn-primary" : "btn-ghost")}</div></div>`;
  const seg = [["", "กำลังดำเนินการ"], ["done", "จบแล้ว"]].map(([k, t]) => `<button type="button" class="btn btn-sm ${k === bzF.state ? "btn-primary" : "btn-ghost"}" aria-pressed="${k === bzF.state}" data-bzseg="${k}">${t}</button>`).join("");
  return `${bzBar("", d.now)}<div class="ld-tabs">${seg}</div>${d.landings.length ? G.map(([k, t]) => { const l = d.landings.filter((x) => x.step === k); return l.length ? `<h3 class="ld-h">${t} (${num(l.length)})</h3><div class="bz-list">${l.map(card).join("")}</div>` : ""; }).join("") : `<div class="empty-state">${bzF.state ? "ยังไม่มีรถที่ตรวจรับจบแล้ว" : "ยังไม่มีรถที่รับงานไว้ ตอบรับงานได้ที่เมนูผลไม้เปิดท้ายตู้"}</div>`}`;
}

// ---------------------------------------------------------------- คิวรถ
const BZ_RQ = { pending: ["รอทีมงานตรวจ", "status-pending"], approved: ["อนุมัติแล้ว", "status-approved"], rejected: ["ไม่อนุมัติ", "status-declined"], cancelled: ["ยกเลิกแล้ว", "status-declined"] };
/** คำขอเรื่องนี้ + ฟอร์มขอ · อนุมัติแล้วทีมงานเป็นผู้เปิดให้ ไม่ได้เปิดเอง */
function bzAskBox(cap, title, hint) {
  if (!bzCtx || !bzCtx.can.ask) return ""; const mine = bzCtx.requests.filter((r) => r.capability === cap).slice(0, 3); const wait = mine.some((r) => r.status === "pending" && !r.site_id);
  return `<div class="panel bz-ask"><strong>${title}</strong><div class="ld-s">${hint}</div>${mine.map((r) => `<div class="ld-row"><div><b>${esc(r.request_no)}</b> <span class="badge ${BZ_RQ[r.status][1]}">${BZ_RQ[r.status][0]}</span><div class="ld-s">${r.site ? `${esc(r.site)} · ` : ""}${esc(r.reason)}${r.note ? ` · ทีมงานตอบ: ${esc(r.note)}` : ""}</div></div>${r.status === "pending" ? bzB("ยกเลิกคำขอ", `data-bzcancel="${r.request_id}"`) : ""}</div>`).join("")}
    ${bzAsk === cap ? `<form data-bzaskf="${cap}" class="bz-form">${cap === "queue" && bzCtx.sites.length ? `<div class="field"><label for="bzAt">สำหรับจุดลงสินค้า</label><select id="bzAt"><option value="">ทั้งจังหวัด</option>${bzCtx.sites.map((s) => `<option value="${s.site_id}">${esc(s.name)}</option>`).join("")}</select></div>` : ""}<div class="field"><label for="bzWhy">${cap === "queue" ? "ต้องการรถแบบไหน ไปที่ไหน" : "จะขายอะไร"}</label><input id="bzWhy" maxlength="500" placeholder="${cap === "queue" ? "เช่น กระบะตู้เย็น 5 คัน ไปโคราชทุกเช้า" : "เช่น มะม่วงและทุเรียนของกลุ่มสวน"}"></div><div class="action-row"><button class="btn btn-primary btn-sm">ส่งคำขอ</button>${bzB("ปิด", "data-bzaskx")}</div></form>` : wait ? "" : `<div class="action-row" style="margin-top:10px;">${bzB(cap === "queue" ? "ส่งคำขอ" : "ขอสิทธิ์ขายสินค้า", `data-bzask="${cap}"`)}</div>`}</div>`;
}
const bzQInfo = (q) => `<div class="detail-line">${q.hub_name ? `${esc(q.hub_name)} · ` : ""}${esc(q.province)} → ${q.dest_provinces.length ? esc(q.dest_provinces.slice(0, 8).join(", ")) + (q.dest_provinces.length > 8 ? ` และอีก ${q.dest_provinces.length - 8} จังหวัด` : "") : "ทุกจังหวัด"}</div><div class="detail-line">รถ${q.vehicle_classes.length ? ` ${q.vehicle_classes.map((v) => esc(AgroLinkTruckQueue.L.cls[v] || v)).join(", ")}` : "ทุกขนาด"} · ${q.open_from ? `${q.open_from}–${q.open_to} น.` : "ตลอดเวลา"}</div>`;
const bzQName = (q) => `<div class="row"><span class="title">${esc(q.name)} <span class="muted">${esc(q.queue_no)}</span></span>${AgroLinkTruckQueue.badge(AgroLinkTruckQueue.L.q, q.status)}</div>`;
async function bzQueue() {
  const c = bzCtx; const list = c.queues.filter((q) => !q.mine || !c.can.queue);
  return `${c.can.queue ? '<h3 class="ld-h">คิวขององค์กรท่าน</h3><div id="bzOwn"></div>' : c.can.queue_role ? '<p class="ld-s">เปิดและแก้คิวขององค์กรได้ที่บัญชีเจ้าขององค์กร</p>' : ""}
    <h3 class="ld-h" style="margin-top:18px;">${c.can.queue ? "คิวอื่นในจังหวัด" : "คิวรถในจังหวัด"} (${num(list.length)})</h3>${list.length ? `<div class="bz-list">${list.map((q) => `<div class="item-card">${bzQName(q)}${bzQInfo(q)}<div class="detail-line">รถประจำพร้อม <b>${num(q.regular_ready)}</b> จาก ${num(q.regular)} คัน · รถสำรองพร้อม <b>${num(q.backup_ready)}</b> จาก ${num(q.backup)} คัน</div><div class="detail-line muted">ดูแลโดย ${esc(q.owner_name)}</div></div>`).join("")}</div>` : '<div class="empty-state">ยังไม่มีคิวรถที่เปิดใช้ในจังหวัดนี้</div>'}
    ${c.can.queue_role ? "" : bzAskBox("queue", "ให้ส่วนกลางจัดคิวให้", "องค์กรของท่านยังไม่มีบทบาทผู้ขนส่งหรือสหกรณ์ จึงเปิดคิวเองไม่ได้ ส่วนกลางหาคิวหรือเปิดคิวให้ได้")}`;
}
async function bzTrucks() {
  const c = bzCtx; if (!c.queues.length) return '<div class="empty-state">ยังไม่มีคิวรถที่เปิดใช้ในจังหวัดนี้ ขอให้ส่วนกลางจัดคิวได้ที่เมนูบริหารคิวรถ</div>'; if (!c.queues.some((q) => q.queue_id === bzF.queue)) bzF.queue = ""; const cur = c.queues.find((q) => q.queue_id === bzF.queue && q.mine); const d = cur ? await bzGet("trucks", { queue_id: cur.queue_id }) : null; const T = AgroLinkTruckQueue; let n = 0;
  const car = (t) => { n += 1; return `<div class="ld-row"><div><b>${n}. ${esc(t.license_plate)}</b> ${esc(t.plate_province || "")}<div class="ld-s">${esc(T.L.cls[t.wheel_class] || "ไม่ระบุขนาด")}${t.capacity_ton ? ` ${ldQty(t.capacity_ton)} ตัน` : ""}${t.is_refrigerated ? " · ห้องเย็น" : ""} · ${esc(t.carrier)}${t.review_status === "verified" ? " · ตรวจเอกสารแล้ว" : ""}</div></div><span class="badge ${t.ready_now ? "status-approved" : "status-pending"}">${t.ready_now ? "พร้อมรับงาน" : t.busy_now ? `ติดงาน${t.busy_until ? `ถึง ${bzTime(t.busy_until)}` : ""}` : esc((T.L.state[t.state] || [t.state])[0])}</span></div>`; };
  return `<p class="ld-s">ระบบเสนองานให้รถประจำที่พร้อมตามลำดับก่อน แล้วจึงเสนอรถสำรองในคิวเดียวกัน</p>${cur ? `${bzB("← ทุกคิว", 'data-bzq=""')}<div class="panel" style="margin-top:10px;">${bzQName(cur)}${[["รถประจำ", (t) => t.member_type !== "backup"], ["รถสำรอง", (t) => t.member_type === "backup"]].map(([h, f]) => { const l = d.trucks.filter(f); n = 0; return `<h3 class="ld-h" style="margin-top:14px;">${h} (${num(l.length)})</h3>${l.map(car).join("") || '<div class="ld-s">ยังไม่มี</div>'}`; }).join("")}</div>`
    : `<div class="bz-list">${c.queues.map((q) => `<div class="item-card">${bzQName(q)}${bzQInfo(q)}<div class="bz-two"><div><span>รถประจำพร้อม</span><b>${num(q.regular_ready)} / ${num(q.regular)}</b></div><div><span>รถสำรองพร้อม</span><b>${num(q.backup_ready)} / ${num(q.backup)}</b></div></div>${q.mine ? `<div class="action-row">${bzB("ดูรถตามลำดับ", `data-bzq="${q.queue_id}"`, "btn-primary")}</div>` : `<div class="detail-line muted">ทะเบียนรถและลำดับเห็นเฉพาะเจ้าของคิว (${esc(q.owner_name)})</div>`}</div>`).join("")}</div>`}`;
}

/** แถบบนหน้าลงสินค้า: ทางไปขายสินค้าและชวนผู้ขาย (แสดงเมื่อเปิดเมนูบริหารธุรกิจแล้ว) */
async function bzSell() {
  if (!me.business || !can("dock_manage")) return ""; try { if (!bzCtx) await bzLoad(); } catch (e) { return ""; }
  if (bzCtx.can.sell) return `<div class="panel bz-ask"><strong>ขายสินค้าที่จุดนี้</strong><div class="ld-s">องค์กรของท่านมีบัญชีร้านค้าแล้ว ประกาศตู้หรือรถและเลือกจุดลงสินค้าได้ที่หน้าร้านค้า ครั้งแรกระบบจะให้เข้าสู่ระบบอีกครั้ง</div><div class="action-row" style="margin-top:10px;"><a class="btn btn-primary btn-sm" href="../inputsupplier/market.html" target="_blank" rel="noopener">เปิดหน้าร้านค้า</a>${bzB("ชวนผู้ขายรายอื่น", 'data-bzgo="invites"')}</div></div>`;
  return bzAskBox("sell", "ใครขายที่จุดนี้ได้", `ร้านค้าที่ยืนยันแล้วเลือกจุดของท่านได้ตอนประกาศตู้หรือรถ ชวนได้ที่เมนูลิงก์แนะนำและแคมเปญ ถ้าองค์กรของท่านจะขายเอง ต้องมีบัญชีร้านค้าก่อน`);
}

(function bzEvents() {
  const el = document.getElementById("content"); const again = () => (tab === "landing" ? landing() : business());
  el.addEventListener("change", (e) => { if (e.target.id === "bzSite") { bzF.site = e.target.value; bzF.cursor = ""; } else if (e.target.id === "bzDate") { bzF.date = e.target.value; bzF.cursor = ""; } else return; content.innerHTML = '<div class="loading-line">กำลังโหลด…</div>'; business(); });
  el.addEventListener("submit", async (e) => {
    const cap = e.target.dataset.bzaskf; if (!cap) return; e.preventDefault(); const b = e.target.querySelector("button"); b.disabled = true;
    try { const r = await AgroLinkAgentAPI.post("/agent/business/access-requests", { capability: cap, site_id: (document.getElementById("bzAt") || {}).value || undefined, reason: document.getElementById("bzWhy").value }); bzCtx.requests = r.requests; bzAsk = null; toast(r.repeated ? "มีคำขอนี้รอทีมงานตรวจอยู่แล้ว" : "ส่งคำขอแล้ว รอทีมงานตรวจ"); again(); } catch (x) { b.disabled = false; toast(bzErr(x), true); }
  });
  el.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
    try {
      if (d.bzre !== undefined) { b.disabled = true; await business(); } else if (d.bzopen) { b.disabled = true; await bzOpen(d.bzopen); } else if (d.bzgo) bzGo(d.bzgo);
      else if (d.bzto) { bzF.cursor = ""; if (d.bzto === "biz-orders") { bzF.status = d.k; bzF.date = ""; } if (d.bzto === "biz-qc") bzF.state = ""; bzGo(d.bzto); } else if (d.bzst !== undefined) { bzF.status = d.bzst; bzF.cursor = ""; if (tab !== "biz-orders") bzF.date = ""; bzGo("biz-orders"); }
      else if (d.bzpage !== undefined) { bzF.cursor = d.bzpage; await business(); window.scrollTo(0, 0); } else if (d.bzseg !== undefined) { bzF.state = d.bzseg; await business(); } else if (d.bzq !== undefined) { bzF.queue = d.bzq; await business(); }
      else if (d.bzask) { bzAsk = d.bzask; await again(); const i = document.getElementById("bzWhy"); if (i) i.focus(); } else if (d.bzaskx !== undefined) { bzAsk = null; await again(); }
      else if (d.bzcancel) { b.disabled = true; bzCtx.requests = (await AgroLinkAgentAPI.post(`/agent/business/access-requests/${d.bzcancel}/cancel`, {})).requests; toast("ยกเลิกคำขอแล้ว"); await again(); }
    } catch (x) { b.disabled = false; toast(x.body && x.body.error === "landing_not_found" ? ldErr(x) : bzErr(x), true); }
  });
}());
