// ระบบขนส่งกลาง L4 (grant_logistics_l4.sql) — คะแนนผู้ขนส่ง: ป้ายเกรดในตารางข้อเสนอ/รายชื่อเชิญ · ให้คะแนนเที่ยว · หน้าคะแนนของผู้ขนส่ง
// โหลดหลัง rice-tracking.js ก่อน dashboard.js — เรียกตัวช่วยของ dashboard.js (API, ME, esc, num, dOnly, dt, toast, run, errText) ตอนถูกเรียกเท่านั้น

const SC_ERR = {
  invalid_stars: "เลือกคะแนน 1–5 ดาว", invalid_tags: "ป้ายไม่ถูกต้อง", invalid_comment: "ความเห็นยาวเกินไป (ไม่เกิน 500 ตัวอักษร)",
  rating_reason_required: "คะแนน 1–2 ดาว ต้องเลือกป้ายหรือเขียนเหตุผล (ผู้ขนส่งจะได้ปรับปรุง/ชี้แจง)", trip_not_arrived: "ให้คะแนนได้เมื่อเที่ยวถึงปลายทางแล้ว",
  rating_locked: "แก้คะแนนได้ภายใน 30 วันหลังให้คะแนน", rating_not_found: "ไม่พบความเห็น", invalid_reply: "คำตอบ 2–500 ตัวอักษร",
};
const SC_TAG = {
  on_time: "ตรงเวลา", late: "มาช้า", good_driver: "คนขับสุภาพ/มืออาชีพ", rude_driver: "คนขับไม่สุภาพ", clean_truck: "รถสะอาด", dirty_truck: "รถไม่สะอาด",
  cargo_damage: "สินค้าเสียหาย", shortage: "น้ำหนักขาด", no_cover: "ไม่คลุมผ้าใบ", good_communication: "ติดต่อสะดวก", poor_communication: "ติดต่อยาก/ไม่แจ้ง",
};
const SC_COMP = {
  dock_on_time: "เข้าตรงคิวลงสินค้า", pickup_on_time: "ออกรับสินค้าภายในช่วงรับ", assignment: "จัดรถทันก่อนหมดช่วงรับ",
  weight: "น้ำหนักไม่ขาดเกินเกณฑ์", gps: "มีตำแหน่ง GPS ระหว่างขนส่ง", rating: "ความพึงพอใจของลูกค้า",
};
const SC_ISSUE = {
  no_show: () => "ไม่มาตามคิว", late_dock: (i) => `เข้าช้ากว่าคิว ${num(i.value, 0)} นาที`, late_pickup: (i) => `ออกรับช้ากว่าช่วงรับ ${num(i.value, 0)} วัน`,
  unassigned: () => "หมดช่วงรับสินค้าแล้วยังไม่จัดรถ", shortage: (i) => `น้ำหนักปลายทางขาด ${num(i.value, 2)}%`,
};
const SC_GRADE = { A: "#1f6b38", B: "#1a5fb4", C: "#8a5a00", D: "#a1261d" };
const SC_GRADE_BG = { A: "#ddf3e4", B: "#e3f0fd", C: "#fff4d6", D: "#fde8e6" };

/** ป้ายเกรด (แบบย่อจาก API) */
function scoreBadge(s) {
  if (!s) return "";
  if (!s.enough_data || !s.grade) return `<span class="badge" style="background:#eef1ee; color:#55605a;" title="ต้องมีเที่ยวที่ถึงปลายทางอย่างน้อย 3 เที่ยวจึงให้เกรด">ใหม่ · ${num(s.trips_done, 0)} เที่ยว</span>`;
  const tip = [`คะแนน ${s.score}/100 จาก ${s.trips_done} เที่ยว (180 วัน)`, s.dock_on_time_pct != null ? `เข้าตรงคิว ${s.dock_on_time_pct}%` : "",
    s.no_show ? `ไม่มาตามนัด ${s.no_show}` : "", s.shortage ? `น้ำหนักขาด ${s.shortage}` : "", s.rating_avg != null ? `ความพึงพอใจ ${s.rating_avg}/5 (${s.rating_count})` : ""]
    .filter(Boolean).join(" · ");
  return `<span class="badge" style="background:${SC_GRADE_BG[s.grade]}; color:${SC_GRADE[s.grade]}; font-weight:700;" title="${esc(tip)}">เกรด ${s.grade} · ${s.score}</span>
    <span class="muted" style="font-size:12px;">${num(s.trips_done, 0)} เที่ยว${s.rating_avg != null ? ` · ⭐ ${s.rating_avg}` : ""}${s.no_show ? ` · ไม่มา ${s.no_show}` : ""}</span>`;
}

// ---------------------------------------------------------------- ให้คะแนนเที่ยว (ผู้จ่ายค่าขนส่ง / ผู้รับสินค้า)
const SC_OPEN = {};
async function openRating(host, tripId) {
  const box = document.querySelector(`[data-rate-host="${CSS.escape(host)}"]`);
  if (!box) return;
  if (SC_OPEN[host] === tripId && box.innerHTML) { SC_OPEN[host] = null; box.innerHTML = ""; return; }
  SC_OPEN[host] = tripId;
  box.innerHTML = '<div class="loading-line">กำลังโหลด…</div>';
  try {
    const r = await API.get(`/ricetrade/transport/trips/${tripId}/rating`);
    const m = r.mine || { stars: 0, tags: [], comment: "" };
    const k = esc(tripId);
    box.innerHTML = `<div class="rt-sub" style="margin-top:10px; border-color:#e6c96b;">
      <div class="row" style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;"><strong>⭐ ให้คะแนน ${esc(r.carrier_name || "")} · ${esc(r.order_no)} เที่ยว #${r.trip_seq}</strong>
        <span class="muted" style="font-size:12px;">ในฐานะ${r.role === "shipper" ? "ผู้จ่ายค่าขนส่ง" : "ผู้รับสินค้า"} <button type="button" class="btn btn-ghost btn-sm" data-rate-close="${esc(host)}">ปิด</button></span></div>
      ${r.can_rate ? `
        <div role="radiogroup" aria-label="คะแนน" style="display:flex; gap:4px; margin:8px 0;">${[1, 2, 3, 4, 5].map((n) => `
          <label style="cursor:pointer; font-size:26px; line-height:1;" title="${n} ดาว"><input type="radio" name="sc-${k}" value="${n}" style="position:absolute; opacity:0; width:1px;" data-rate-star="${k}"${m.stars === n ? " checked" : ""}><span data-star="${n}" style="color:${n <= m.stars ? "#e0a800" : "#c9cfca"};">★</span></label>`).join("")}</div>
        <div style="display:flex; flex-wrap:wrap; gap:6px 14px; font-size:13px;">${r.tags.map((t) => `<label style="display:inline-flex; gap:4px; align-items:center;">
          <input type="checkbox" style="width:auto;" data-rate-tag="${k}" value="${t}"${m.tags.includes(t) ? " checked" : ""}> ${esc(SC_TAG[t] || t)}</label>`).join("")}</div>
        <div class="field" style="margin-top:6px;"><input type="text" maxlength="500" placeholder="ความเห็นเพิ่มเติม (ผู้ขนส่งเห็นและตอบกลับได้ · ผู้ซื้อรายอื่นไม่เห็น)" data-rate-comment="${k}" value="${esc(m.comment || "")}"></div>
        <div class="action-row"><button type="button" class="btn btn-primary btn-sm" data-rate-save="${k}" data-h="${esc(host)}">${r.mine ? "แก้คะแนน" : "บันทึกคะแนน"}</button>
          <span class="muted" style="font-size:12px;">คะแนน 1–2 ดาวต้องเลือกป้ายหรือเขียนเหตุผล · แก้ได้ภายใน 30 วัน</span></div>`
    : `<div class="detail-line muted">${r.status !== "arrived" ? "ให้คะแนนได้เมื่อเที่ยวถึงปลายทางแล้ว" : "เลยกำหนดแก้คะแนนแล้ว"}</div>`}
      ${r.mine && r.mine.carrier_reply ? `<div class="detail-line">💬 ผู้ขนส่งตอบ: ${esc(r.mine.carrier_reply)}</div>` : ""}
    </div>`;
  } catch (err) { box.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}
function paintStars(tripId, n) {
  document.querySelectorAll(`[data-rate-star="${CSS.escape(tripId)}"]`).forEach((inp) => {
    inp.nextElementSibling.style.color = Number(inp.value) <= n ? "#e0a800" : "#c9cfca";
  });
}

// ---------------------------------------------------------------- ผู้ขนส่ง: คะแนนของท่าน
async function loadMyScore() {
  const el = document.getElementById("trScore");
  if (!el) return;
  try {
    const x = await API.get("/ricetrade/transport/scorecard/me");
    const c = x.card;
    const head = c.grade ? `<div style="display:flex; align-items:center; gap:14px; flex-wrap:wrap;">
        <div style="width:72px; height:72px; border-radius:16px; background:${SC_GRADE_BG[c.grade]}; color:${SC_GRADE[c.grade]}; display:flex; flex-direction:column; align-items:center; justify-content:center;">
          <div style="font-size:30px; font-weight:800; line-height:1;">${c.grade}</div><div style="font-size:13px; font-weight:700;">${c.score}/100</div></div>
        <div><div style="font-weight:700;">คะแนนผู้ขนส่ง ${c.days} วันล่าสุด</div>
          <div class="muted" style="font-size:13px;">จาก ${num(c.trips_done, 0)} เที่ยวที่ถึงปลายทาง · ผู้จ่ายค่าขนส่งเห็นเกรดนี้ในตารางข้อเสนอและรายชื่อเชิญ</div></div></div>`
      : `<div class="detail-line">ยังไม่มีเกรด — ต้องมีเที่ยวที่ถึงปลายทางอย่างน้อย ${c.min_trips} เที่ยว (ตอนนี้ ${num(c.trips_done, 0)}) · ผู้จ่ายเห็นป้าย "ใหม่"</div>`;
    // องค์ประกอบ: แถบแนวนอนสีเดียว · ไม่มีข้อมูล = แถบว่างพร้อมข้อความ
    const cnt = c.counts;
    const detail = {
      dock_on_time: `${cnt.dock_on_time}/${cnt.dock_checked + cnt.no_show} คิว · ไม่มาตามนัด ${cnt.no_show}`, pickup_on_time: `${cnt.pickup_on_time}/${cnt.departed} เที่ยว`,
      assignment: `${cnt.window_passed - cnt.unassigned_late}/${cnt.window_passed} เที่ยว`, weight: `ขาด ${cnt.shortage} จาก ${cnt.weighed} เที่ยวที่ชั่งสองฝั่ง`,
      gps: `${cnt.gps_trips}/${cnt.moved} เที่ยว`, rating: c.rating.count ? `เฉลี่ย ${c.rating.avg}/5 จาก ${c.rating.count} ความเห็น` : "",
    };
    const bars = Object.entries(c.components).map(([k, v]) => `
      <div style="display:grid; grid-template-columns:minmax(170px, 230px) 1fr 70px; gap:10px; align-items:center; font-size:13px; margin:5px 0;">
        <div>${esc(SC_COMP[k])} <span class="muted">(${v.weight}%)</span></div>
        <div style="height:10px; background:var(--gray-200, #e5e7eb); border-radius:4px; overflow:hidden;" title="${esc(detail[k] || "")}">
          ${v.pct != null ? `<span style="display:block; height:100%; width:${Math.max(0, Math.min(100, v.pct))}%; background:var(--green-700, #2e7d32); border-radius:0 4px 4px 0;"></span>` : ""}</div>
        <div style="text-align:right;">${v.pct != null ? `<strong>${v.pct}%</strong>` : '<span class="muted">ไม่มีข้อมูล</span>'}</div>
      </div>${v.pct != null && detail[k] ? `<div class="muted" style="font-size:12px; margin:-4px 0 4px;">${esc(detail[k])}</div>` : ""}`).join("");
    const tags = Object.entries(c.rating.tags || {}).sort((a, b) => b[1] - a[1]).map(([t, n]) => `<span class="rt-chip">${esc(SC_TAG[t] || t)} ${n}</span>`).join("");
    const issues = x.issues.length ? x.issues.map((i) => `<div class="detail-line">⚠ ${esc(i.order_no)} เที่ยว #${i.trip_seq} — ${esc(SC_ISSUE[i.kind] ? SC_ISSUE[i.kind](i) : i.kind)}${i.at ? ` · ${dOnly(i.at)}` : ""}</div>`).join("")
      : '<div class="muted" style="font-size:13px;">ไม่มีเที่ยวที่ทำให้คะแนนลด</div>';
    const ratings = x.ratings.length ? x.ratings.map((r) => `
      <div class="rt-sub"><div><strong style="color:#e0a800;">${"★".repeat(r.stars)}</strong><span style="color:#c9cfca;">${"★".repeat(5 - r.stars)}</span>
        · ${esc(r.order_no)} เที่ยว #${r.trip_seq} · ${r.rater_role === "shipper" ? "ผู้จ่ายค่าขนส่ง" : "ผู้รับสินค้า"} · ${dOnly(r.created_at)}</div>
        ${r.tags.length ? `<div>${r.tags.map((t) => `<span class="rt-chip">${esc(SC_TAG[t] || t)}</span>`).join("")}</div>` : ""}
        ${r.comment ? `<div class="detail-line">“${esc(r.comment)}”</div>` : ""}
        ${r.carrier_reply ? `<div class="detail-line muted">💬 ท่านตอบ: ${esc(r.carrier_reply)}</div>`
    : (r.comment || r.stars <= 3 ? `<div class="action-row"><input type="text" maxlength="500" placeholder="ตอบ/ชี้แจง (ผู้ให้คะแนนและทีมงานเห็น)" data-sc-reply="${esc(r.rating_id)}" style="max-width:420px;">
          <button type="button" class="btn btn-ghost btn-sm" data-sc-reply-save="${esc(r.rating_id)}">ส่งคำตอบ</button></div>` : "")}
      </div>`).join("") : '<div class="muted" style="font-size:13px;">ยังไม่มีความเห็น</div>';
    el.innerHTML = `<div class="item-card" style="grid-column:1/-1;">
      ${head}
      <div style="margin-top:10px;">${bars}</div>
      ${tags ? `<div style="margin-top:6px;">${tags}</div>` : ""}
      <details style="margin-top:8px;"><summary style="cursor:pointer; font-weight:600;">เที่ยวที่ทำให้คะแนนลด (${x.issues.length})</summary>${issues}</details>
      <details style="margin-top:6px;"${x.ratings.some((r) => !r.carrier_reply && r.stars <= 2) ? " open" : ""}><summary style="cursor:pointer; font-weight:600;">ความเห็นจากลูกค้า (${x.ratings.length})</summary>${ratings}</details>
      <div class="muted" style="font-size:12px; margin-top:6px;">คิดจากข้อมูลในระบบ: คิวลงสินค้า · วันออกรับเทียบช่วงรับ · ใบชั่งต้นทาง/ปลายทาง · ตำแหน่ง GPS · ความเห็นของลูกค้า — องค์ประกอบที่ไม่มีข้อมูลไม่นับ</div>
    </div>`;
  } catch (err) { el.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`; }
}

async function scClick(e) {
  const g = (s) => e.target.closest(s);
  let b;
  if ((b = g("[data-rate-open]"))) { openRating(b.dataset.h, b.dataset.rateOpen); return; }
  if ((b = g("[data-rate-close]"))) { const h = b.dataset.rateClose; SC_OPEN[h] = null; document.querySelector(`[data-rate-host="${CSS.escape(h)}"]`).innerHTML = ""; return; }
  if ((b = g("[data-rate-save]"))) {
    const t = b.dataset.rateSave;
    const star = document.querySelector(`[data-rate-star="${CSS.escape(t)}"]:checked`);
    const tags = [...document.querySelectorAll(`[data-rate-tag="${CSS.escape(t)}"]:checked`)].map((x) => x.value);
    const h = b.dataset.h;
    await run(b, () => API.post(`/ricetrade/transport/trips/${t}/rating`, {
      stars: star ? Number(star.value) : 0, tags, comment: document.querySelector(`[data-rate-comment="${CSS.escape(t)}"]`).value.trim(),
    }), (r) => (r.updated ? "แก้คะแนนแล้ว" : "บันทึกคะแนนแล้ว — ขอบคุณที่ช่วยให้ข้อมูลผู้ขนส่ง"), async () => { SC_OPEN[h] = null; await openRating(h, t); });
  } else if ((b = g("[data-sc-reply-save]"))) {
    const id = b.dataset.scReplySave;
    await run(b, () => API.post(`/ricetrade/transport/ratings/${id}/reply`, { reply: document.querySelector(`[data-sc-reply="${CSS.escape(id)}"]`).value.trim() }),
      "ส่งคำตอบแล้ว", loadMyScore);
  }
}
(function wireScore() {
  document.addEventListener("click", scClick);
  document.addEventListener("change", (e) => { const s = e.target.closest("[data-rate-star]"); if (s) paintStars(s.dataset.rateStar, Number(s.value)); });
}());
